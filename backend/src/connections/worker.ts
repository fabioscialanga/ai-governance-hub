/**
 * Collegamenti con altri sistemi — giro d'invio verso la chat (come `email/worker.ts`: tenant per tenant con il tenant
 * esplicito, lock consultivo per tenant, errori isolati per riga e registrati in `job_item_failures`).
 *
 * Tre tempi, perché la rete non stia mai dentro una transazione del database:
 * 1. transazione breve: conservazione (90 giorni), righe in coda da più di 24 ore → `cancelled`, PRENOTAZIONE delle
 *    righe dovute dei soli collegamenti attivi (`sending`, con scadenza della prenotazione), limiti di frequenza (30
 *    all'ora per collegamento: le eccedenti si annullano e parte un solo avviso «Ci sono altre N novità»; per
 *    organizzazione `OUTBOUND_MAX_PER_TENANT_HOUR`: le eccedenti aspettano 15 minuti), lettura del segreto con la
 *    funzione del database (evento `integration.secret_read`) e decifratura in memoria;
 * 2. invio, fuori dal database, riga per riga, RILEGGENDO lo stato del collegamento subito prima (uno scollegamento o
 *    una pausa fermano anche le righe già prenotate);
 * 3. transazione breve: esiti. Riuscito → `sent`; non riuscito → nuovo tentativo dopo 1 e 5 minuti, al terzo `failed`.
 *    Tre invii falliti di fila → collegamento `paused` (evento `integration.paused`, avviso a chi amministra e al CAIO).
 * Nessuna risposta del destinatario si registra: solo la classe d'errore.
 */
import { sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { withTenant } from '../db/client.js';
import { tenants } from '../db/schema.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { activeModules } from '../domain/modules.js';
import { now as clockNow, MINUTE, HOUR } from '../util/clock.js';
import { Isolator, type ItemFailure } from '../jobs/isolate.js';
import { platformWatchers, recordFailures } from '../jobs/failures.js';
import { outboundRuntime, type ChatProvider } from './config.js';
import { connectionAad, openDestination } from './crypto.js';
import { ERROR_CLASS_LABEL, type ChatErrorClass, type ChatTransport, createChatTransport } from './transport.js';
import { overflowText } from './texts.js';

export const MAX_ATTEMPTS = 3;
const BACKOFF_MIN = [1, 5];
const LEASE_MS = 10 * MINUTE;
const RATE_WAIT_MS = 15 * MINUTE;
const STALE_MS = 24 * HOUR;
export const PAUSE_AFTER_FAILURES = 3;
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;

type Claimed = { id: string; connectionId: string; text: string; attempts: number; eventKind: string };
type Outcome = { c: Claimed; result: { ok: true } | { ok: false; errorClass: ChatErrorClass } | { cancelled: true } };

export type ConnectionsJobResult = { tenants: number; sent: number; failed: number; retried: number; postponed: number; cancelled: number; overflow: number; paused: number };

/** Legge il segreto con la funzione del database (registra la lettura) e lo decifra in memoria. */
export async function readDestination(tx: Tx, tenantId: string, connectionId: string, reason: 'invio' | 'prova', key: Buffer): Promise<string | null> {
  const [s] = rows<{ ciphertext: Buffer | null; nonce: Buffer | null; key_version: number }>(await tx.execute(sql`select ciphertext, nonce, key_version from agh_connection_secret(${connectionId}::uuid, ${reason})`));
  if (!s?.ciphertext || !s.nonce) return null;
  const rt = outboundRuntime();
  // una chiave di versione diversa non decifra: il collegamento va in pausa, mai un invio in chiaro (C-12)
  if (!rt || s.key_version !== rt.cfg.keyVersion) return null;
  try {
    return openDestination(key, { ciphertext: Buffer.from(s.ciphertext), nonce: Buffer.from(s.nonce) }, connectionAad(s.key_version, tenantId, connectionId));
  } catch {
    return null;
  }
}

async function claim(
  tx: Tx,
  tenantId: string,
  at: Date,
  batch: number,
  key: Buffer,
  res: ConnectionsJobResult,
): Promise<{ claimed: Claimed[]; secrets: Map<string, { url: string; host: string; provider: ChatProvider } | null> }> {
  const rt = outboundRuntime()!;
  await tx.execute(sql`select agh_outbound_deliveries_purge()`);
  const stale = await tx.execute(sql`
    update outbound_deliveries set status = 'cancelled', lease_until = null
    where tenant_id = ${tenantId} and status = 'queued' and created_at < ${new Date(at.getTime() - STALE_MS)} returning id`);
  res.cancelled += rows(stale).length;
  const secrets = new Map<string, { url: string; host: string; provider: ChatProvider } | null>();
  if (!(await activeModules(tx, tenantId)).has('integrations')) return { claimed: [], secrets };
  const due = rows<{ id: string; connection_id: string; text: string; attempts: number; event_kind: string; provider: ChatProvider }>(
    await tx.execute(sql`
      select d.id, d.connection_id, d.text, d.attempts, d.event_kind, c.provider
      from outbound_deliveries d join integration_connections c on c.id = d.connection_id and c.tenant_id = d.tenant_id
      where d.tenant_id = ${tenantId} and c.status = 'active' and d.event_kind <> 'test'
        and ((d.status = 'queued' and d.next_attempt_at <= ${at}) or (d.status = 'sending' and d.lease_until < ${at}))
      order by (d.event_kind = 'overflow') desc, d.created_at, d.id
      limit ${batch}
      for update of d skip locked`),
  );
  if (!due.length) return { claimed: [], secrets };
  const hourAgo = new Date(at.getTime() - HOUR);
  const [{ n: tenantSent }] = rows<{ n: number }>(await tx.execute(sql`select count(*)::int as n from outbound_deliveries where tenant_id = ${tenantId} and sent_at > ${hourAgo} and event_kind <> 'test'`));
  const perConn = new Map(
    rows<{ connection_id: string; n: number }>(
      await tx.execute(sql`select connection_id, count(*)::int as n from outbound_deliveries where tenant_id = ${tenantId} and sent_at > ${hourAgo} and event_kind not in ('test', 'overflow') group by connection_id`),
    ).map((r) => [r.connection_id, r.n]),
  );
  let tenantCount = tenantSent;
  const overflow = new Map<string, number>();
  const claimed: Claimed[] = [];
  for (const d of due) {
    if (d.event_kind !== 'overflow') {
      const n = perConn.get(d.connection_id) ?? 0;
      if (n >= rt.cfg.maxPerConnectionHour) {
        // oltre 30 all'ora per collegamento: la riga si annulla e conta nell'unico avviso riassuntivo
        await tx.execute(sql`update outbound_deliveries set status = 'cancelled', lease_until = null where id = ${d.id} and tenant_id = ${tenantId}`);
        overflow.set(d.connection_id, (overflow.get(d.connection_id) ?? 0) + 1);
        res.cancelled++;
        continue;
      }
      perConn.set(d.connection_id, n + 1);
    }
    if (tenantCount >= rt.cfg.maxPerTenantHour) {
      await tx.execute(sql`update outbound_deliveries set status = 'queued', lease_until = null, next_attempt_at = ${new Date(at.getTime() + RATE_WAIT_MS)} where id = ${d.id} and tenant_id = ${tenantId}`);
      res.postponed++;
      continue;
    }
    tenantCount++;
    if (!secrets.has(d.connection_id)) {
      const url = await readDestination(tx, tenantId, d.connection_id, 'invio', key);
      secrets.set(d.connection_id, url ? { url, host: new URL(url).hostname, provider: d.provider } : null);
    }
    await tx.execute(sql`update outbound_deliveries set status = 'sending', attempts = attempts + 1, lease_until = ${new Date(at.getTime() + LEASE_MS)} where id = ${d.id} and tenant_id = ${tenantId}`);
    claimed.push({ id: d.id, connectionId: d.connection_id, text: d.text, attempts: d.attempts + 1, eventKind: d.event_kind });
  }
  // un solo avviso riassuntivo per collegamento e per ora (chiave d'idempotenza sull'ora)
  for (const [connectionId, n] of overflow) {
    const hourKey = `overflow:${at.toISOString().slice(0, 13)}`;
    const ins = await tx.execute(sql`
      insert into outbound_deliveries (tenant_id, connection_id, event_kind, text, link_path, dedupe_key, status, next_attempt_at, created_at)
      values (${tenantId}, ${connectionId}, 'overflow', ${overflowText(n, rt.cfg.appBaseUrl)}, '/attivita', ${hourKey}, 'queued', ${new Date(at.getTime() + MINUTE)}, ${at})
      on conflict do nothing returning id`);
    res.overflow += rows(ins).length;
  }
  return { claimed, secrets };
}

/** Pausa automatica (stessa transazione degli esiti): evento e avviso a chi amministra la piattaforma e al CAIO. */
export async function pauseConnection(tx: Tx, tenantId: string, connectionId: string, errorClass: ChatErrorClass): Promise<boolean> {
  const [c] = rows<{ code: string; label: string }>(
    await tx.execute(sql`
      update integration_connections set status = 'paused', paused_reason = ${errorClass}, version = version + 1, last_changed_at = ${clockNow()}
      where tenant_id = ${tenantId} and id = ${connectionId} and status = 'active' returning code, label`),
  );
  if (!c) return false;
  await recordEvent(tx, null, tenantId, {
    action: 'integration.paused',
    entityType: 'integration_connection',
    entityId: connectionId,
    summary: `Collegamento ${c.code} in pausa: tre invii non sono riusciti (${ERROR_CLASS_LABEL[errorClass]})`,
    after: { status: 'paused', errorClass },
  });
  const to = await platformWatchers(tx, tenantId);
  if (to.length) {
    await enqueueNotification(tx, tenantId, {
      userIds: to,
      event: 'integration.paused',
      title: `Il collegamento «${c.label}» è in pausa: tre invii non sono riusciti.`,
      urgent: true,
      link: null,
      dedupeKey: `integration.paused:${connectionId}:${clockNow().toISOString().slice(0, 13)}`,
    });
  }
  return true;
}

async function settle(tx: Tx, tenantId: string, at: Date, outcomes: Outcome[], res: ConnectionsJobResult): Promise<void> {
  const iso = new Isolator(tx);
  const finals: string[] = [];
  for (const o of outcomes) {
    const meta = { job: 'connections.send', entityType: 'integration_connection', entityId: o.c.id, category: o.c.eventKind };
    await iso.item(meta, async () => {
      const r = o.result;
      if ('cancelled' in r) {
        await tx.execute(sql`update outbound_deliveries set status = 'cancelled', lease_until = null where tenant_id = ${tenantId} and id = ${o.c.id} and status = 'sending'`);
        res.cancelled++;
        return;
      }
      if (r.ok) {
        const upd = await tx.execute(sql`update outbound_deliveries set status = 'sent', sent_at = ${at}, lease_until = null, error_class = null where tenant_id = ${tenantId} and id = ${o.c.id} and status = 'sending' returning id`);
        if (rows(upd).length) {
          await tx.execute(sql`update integration_connections set consecutive_failures = 0, last_sent_at = ${at} where tenant_id = ${tenantId} and id = ${o.c.connectionId} and status <> 'revoked'`);
          res.sent++;
        }
        return;
      }
      const final = o.c.attempts >= MAX_ATTEMPTS || r.errorClass === 'secret_unavailable';
      const wait = BACKOFF_MIN[Math.min(o.c.attempts - 1, BACKOFF_MIN.length - 1)] * MINUTE;
      const upd = await tx.execute(sql`
        update outbound_deliveries set status = ${final ? 'failed' : 'queued'}, lease_until = null, error_class = ${r.errorClass}, next_attempt_at = ${new Date(at.getTime() + wait)}
        where tenant_id = ${tenantId} and id = ${o.c.id} and status = 'sending' returning id`);
      if (!rows(upd).length) return;
      if (final) {
        finals.push(o.c.id);
        res.failed++;
      } else res.retried++;
      const [c] = rows<{ n: number }>(
        await tx.execute(sql`
          update integration_connections set consecutive_failures = consecutive_failures + 1
          where tenant_id = ${tenantId} and id = ${o.c.connectionId} and status = 'active' returning consecutive_failures as n`),
      );
      // tre invii falliti di fila (o indirizzo illeggibile con la chiave attuale) → pausa
      if (c && (c.n >= PAUSE_AFTER_FAILURES || r.errorClass === 'secret_unavailable')) {
        if (await pauseConnection(tx, tenantId, o.c.connectionId, r.errorClass)) res.paused++;
      }
      iso.failures.push({ ...meta, label: null, message: `[${r.errorClass}] ${ERROR_CLASS_LABEL[r.errorClass]}` } as ItemFailure);
    });
  }
  // righe chiuse in questo giro o prima: l'errore aperto si chiude
  await tx.execute(sql`
    update job_item_failures f set resolved_at = ${at}
    where f.tenant_id = ${tenantId} and f.resolved_at is null and f.job = 'connections.send'
      and exists (select 1 from outbound_deliveries d where d.tenant_id = f.tenant_id and d.id::text = f.entity_id and d.status in ('sent', 'failed', 'cancelled'))
      and not (f.entity_id = any(string_to_array(${finals.join(',')}::text, ',')))`);
  await recordFailures(tx, tenantId, at, iso.failures, { closeMissing: false });
}

/** Un giro dell'invio su tutti i tenant (o su uno). Con l'uscita spenta non fa niente. */
export async function runConnectionsJob(
  db: Db,
  transport: ChatTransport,
  opts: { at?: Date; tenantId?: string; batch?: number; onError?: (tenantId: string, e: unknown) => void } = {},
): Promise<ConnectionsJobResult> {
  const rt = outboundRuntime();
  const res: ConnectionsJobResult = { tenants: 0, sent: 0, failed: 0, retried: 0, postponed: 0, cancelled: 0, overflow: 0, paused: 0 };
  if (!rt?.cfg.enabled || !rt.key) return res;
  const key = rt.key;
  const at = opts.at ?? clockNow();
  const batch = Math.max(1, Math.min(500, opts.batch ?? 100));
  const list = opts.tenantId ? [{ id: opts.tenantId }] : await db.select({ id: tenants.id }).from(tenants);
  res.tenants = list.length;
  for (const tn of list) {
    try {
      const { claimed, secrets } = await withTenant(db, tn.id, async (tx) => {
        const [{ ok }] = rows<{ ok: boolean }>(await tx.execute(sql`select pg_try_advisory_xact_lock(hashtext(${'agh-chat:' + tn.id})) as ok`));
        if (!ok) return { claimed: [] as Claimed[], secrets: new Map() };
        return claim(tx, tn.id, at, batch, key, res);
      });
      if (!claimed.length) continue;
      const outcomes: Outcome[] = [];
      for (const c of claimed) {
        // stato riletto subito prima dell'invio: uno scollegamento o una pausa fermano anche le righe già prenotate
        const still = await withTenant(db, tn.id, async (tx) =>
          rows<{ s: string }>(await tx.execute(sql`select status as s from integration_connections where tenant_id = ${tn.id} and id = ${c.connectionId}`))[0]?.s,
        );
        if (still !== 'active') {
          outcomes.push({ c, result: { cancelled: true } });
          continue;
        }
        const dest = secrets.get(c.connectionId);
        if (!dest) {
          outcomes.push({ c, result: { ok: false, errorClass: 'secret_unavailable' } });
          continue;
        }
        try {
          const r = await transport.send({ url: dest.url, host: dest.host, provider: dest.provider, text: c.text });
          outcomes.push({ c, result: r.ok ? { ok: true } : { ok: false, errorClass: r.errorClass } });
        } catch {
          outcomes.push({ c, result: { ok: false, errorClass: 'refused' } });
        }
      }
      secrets.clear();
      await withTenant(db, tn.id, (tx) => settle(tx, tn.id, at, outcomes, res));
    } catch (e) {
      opts.onError?.(tn.id, e);
    }
  }
  return res;
}

/** Avvia il giro d'invio ogni minuto nel processo del server. Restituisce la funzione per fermarlo. */
export function startConnectionsWorker(
  db: Db,
  log: { info: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void },
  transportOverride: ChatTransport | null = null,
  everyMs = 60_000,
): (() => void) | null {
  const rt = outboundRuntime();
  if (!rt?.cfg.enabled) return null;
  const transport = transportOverride ?? createChatTransport(rt.cfg);
  if (!transport) return null;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      // mai il messaggio dell'errore (potrebbe contenere dati): solo il tipo
      const r = await runConnectionsJob(db, transport, { onError: (tenantId, e) => log.error({ tenantId, err: { type: (e as Error)?.constructor?.name ?? 'Error' } }, 'avvisi verso la chat: giro non riuscito per un tenant') });
      if (r.sent || r.failed || r.retried || r.paused) log.info({ sent: r.sent, failed: r.failed, retried: r.retried, postponed: r.postponed, paused: r.paused }, 'avvisi verso la chat');
    } catch (e) {
      log.error({ err: { type: (e as Error)?.constructor?.name ?? 'Error' } }, 'avvisi verso la chat: giro non riuscito');
    } finally {
      running = false;
    }
  };
  const first = setTimeout(tick, 15_000);
  const timer = setInterval(tick, everyMs);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
