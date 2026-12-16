/**
 * Invio delle e-mail — lavoro che svuota la coda d'uscita (come l'orologio delle scadenze: tenant per tenant, lock
 * consultivo per tenant, errori isolati per oggetto e registrati in `job_item_failures`).
 *
 * Tre tempi, perché la rete non stia mai dentro una transazione del database:
 * 1. transazione breve: riepiloghi del giorno, poi PRENOTAZIONE delle righe dovute (`sending`, con scadenza della
 *    prenotazione: se il processo cade, al giro dopo si riprendono), con i limiti per destinatario e per organizzazione
 *    (oltre il limite la riga aspetta 15 minuti, non si perde);
 * 2. invio, fuori dal database, riga per riga: un errore riguarda solo quella riga;
 * 3. transazione breve: esiti. Inviata → evento `email.sent` (mai il collegamento né l'indirizzo); non riuscita →
 *    nuovo tentativo con attesa crescente (1, 5, 15, 60 minuti), dopo 5 tentativi `failed` con evento `email.failed`.
 *    Ogni tentativo non riuscito va in `job_item_failures` (giro `email.send`) e avvisa chi amministra la piattaforma.
 * Il collegamento d'accesso cifrato si cancella dalla coda appena l'e-mail parte o viene abbandonata.
 */
import { sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { withTenant } from '../db/client.js';
import { tenants } from '../db/schema.js';
import { recordEvent } from '../audit/audit.js';
import { decryptSecret, sha256hex } from '../auth/crypto.js';
import { now as clockNow, MINUTE, HOUR, romeDay } from '../util/clock.js';
import { Isolator, safeMessage, type ItemFailure } from '../jobs/isolate.js';
import { recordFailures } from '../jobs/failures.js';
import { isSafeAddress, type EmailConfig } from './config.js';
import { isSecurityEvent, render, type EmailPref, type OutboxKind } from './templates.js';
import { checkMessage, createTransport, SendError, type EmailTransport } from './transport.js';
import { linkAad, uuidList } from './outbox.js';
import { cleanSendError, loadTenantMailRoute, MAIL_STAMP_SQL, publicSendError, tenantTransport, type TenantMailRoute } from './tenant-mail.js';

/** Collegamenti e codici d'accesso: SOLO dalla posta del server (giro 33, tenant-mail.ts). */
const ACCESS_KINDS = new Set<string>(['access_link', 'activation_code']);
const strictOn = async (tx: Tx, tenantId: string) =>
  !!rows<{ s: boolean }>(await tx.execute(sql`select strict_access_governance as s from tenants where id = ${tenantId}`))[0]?.s;

/**
 * Giro 35 (R34-1, R34-3): ultima rilettura prima di spedire un collegamento dalla posta dell'organizzazione, con la riga
 * della coda BLOCCATA (FOR UPDATE): chi accende la modalità rigorosa o cambia la posta scarta la riga nella sua
 * transazione, quindi o aspetta questa rilettura (e allora annulla il collegamento in volo) o la rilettura vede già la
 * riga scartata. null = si può spedire; altrimenti il motivo per non farlo.
 */
async function orgLinkStillOk(tx: Tx, tenantId: string, outboxId: string, route: TenantMailRoute): Promise<string | null> {
  const [r] = rows<{ status: string; strict: boolean; enabled: boolean | null; by: string | null; stamp: string | null; mail_by: string | null; mail_stamp: string | null }>(
    await tx.execute(sql`
      select o.status, t.strict_access_governance as strict, m.enabled, m.updated_by as by, ${MAIL_STAMP_SQL} as stamp,
             o.params->>'mailBy' as mail_by, o.params->>'mailStamp' as mail_stamp
      from email_outbox o join tenants t on t.id = o.tenant_id left join tenant_mail_settings m on m.tenant_id = o.tenant_id
      where o.id = ${outboxId} and o.tenant_id = ${tenantId}
      for update of o`),
  );
  if (!r || r.status !== 'sending') return 'collegamento scartato prima dell’invio';
  if (r.strict) return 'governo rigoroso degli accessi acceso: niente collegamenti dalla posta dell’organizzazione';
  // giro 37 (R35-2): l'impronta è la versione scritta dal database; senza chi l'ha scelta non parte niente
  if (!r.enabled || !r.by || !r.stamp || r.stamp !== route.stamp || r.mail_stamp !== r.stamp || (r.by ?? null) !== (route.chosenBy ?? null) || (r.mail_by ?? null) !== (r.by ?? null)) {
    return 'posta dell’organizzazione cambiata dopo la messa in coda: il collegamento va rigenerato';
  }
  return null;
}

export const MAX_ATTEMPTS = 5;
const BACKOFF_MIN = [1, 5, 15, 60];
const LEASE_MS = 10 * MINUTE;
const RATE_WAIT_MS = 15 * MINUTE;
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;

type Claimed = {
  id: string; userId: string; kind: OutboxKind; event: string; urgent: boolean; security: boolean; linkKind: string | null; linkId: string | null;
  params: Record<string, unknown>; attempts: number; notificationId: string | null; address: string; pref: EmailPref; secretLink: string | null;
  /** giro 35 (R34-2): canale dei collegamenti d'accesso, scritto all'accodamento (`params.via`); null per gli altri messaggi */
  via: 'server' | 'organization' | null;
};
type Outcome =
  | { c: Claimed; ok: true; subject: string; orgBy: string | null }
  | { c: Claimed; ok: false; err: SendError | Error }
  | { c: Claimed; ok: 'skip'; why: string };

/** Giro 35 (R34-2): il canale di un collegamento d'accesso. Le righe di prima del giro 34 (senza `via`) erano del server. */
const linkVia = (params: Record<string, unknown> | null | undefined): 'server' | 'organization' => (params?.via === 'organization' ? 'organization' : 'server');

/** Che cosa può partire in questo giro per questa organizzazione. */
type Lanes = { server: boolean; orgLinks: boolean; route: TenantMailRoute | null };

export type EmailJobResult = { tenants: number; sent: number; failed: number; retried: number; postponed: number; skipped: number; digests: number };

const romeHour = (d: Date) => Number(new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', hourCycle: 'h23' }).format(d));

/** Riepiloghi giornalieri (preferenza `daily`): uno al giorno, dopo l'ora indicata, solo se ci sono avvisi nuovi. */
export async function enqueueDigests(tx: Tx, tenantId: string, at: Date, cfg: EmailConfig): Promise<number> {
  if (romeHour(at) < cfg.digestHour) return 0;
  const day = romeDay(at);
  const people = rows<{ user_id: string; last: Date | null }>(
    await tx.execute(sql`
      select p.user_id, p.last_digest_at as last from notification_preferences p join users u on u.id = p.user_id and u.tenant_id = p.tenant_id
      where p.tenant_id = ${tenantId} and p.email = 'daily' and u.active`),
  );
  let n = 0;
  for (const p of people) {
    if (p.last && romeDay(new Date(p.last)) === day) continue;
    const since = p.last ? new Date(p.last) : new Date(at.getTime() - 24 * HOUR);
    const list = rows<{ event: string; urgent: boolean }>(
      await tx.execute(sql`select event, urgent from notifications where tenant_id = ${tenantId} and user_id = ${p.user_id} and created_at > ${since} and read_at is null`),
    );
    // urgenti e di sicurezza sono già partiti subito
    const count = list.filter((x) => !x.urgent && !isSecurityEvent(x.event)).length;
    if (count > 0) {
      const ins = await tx.execute(sql`
        insert into email_outbox (tenant_id, user_id, kind, event, params, dedupe_key, next_attempt_at, created_at)
        values (${tenantId}, ${p.user_id}, 'digest', 'digest.daily', ${JSON.stringify({ count })}::jsonb, ${`digest:${day}`}, ${at}, ${at})
        on conflict do nothing returning id`);
      n += rows(ins).length;
    }
    await tx.execute(sql`update notification_preferences set last_digest_at = ${at} where tenant_id = ${tenantId} and user_id = ${p.user_id}`);
  }
  return n;
}

async function claim(tx: Tx, tenantId: string, at: Date, cfg: EmailConfig, key: Buffer | null, batch: number, res: EmailJobResult, lanes: Lanes): Promise<Claimed[]> {
  const due = rows<{
    id: string; user_id: string; kind: OutboxKind; event: string; urgent: boolean; security: boolean; link_kind: string | null; link_id: string | null; params: Record<string, unknown>;
    secret_enc: string | null; attempts: number; notification_id: string | null; address: string | null; active: boolean; disabled: boolean; pref: EmailPref | null; read: boolean;
  }>(
    await tx.execute(sql`
      select o.id, o.user_id, o.kind, o.event, o.urgent, o.security, o.link_kind, o.link_id::text as link_id, o.params, o.secret_enc, o.attempts, o.notification_id,
             coalesce(a.email_normalized, lower(u.email)) as address, u.active, (a.disabled_at is not null) as disabled, p.email as pref,
             (n.read_at is not null) as read
      from email_outbox o
      join users u on u.id = o.user_id and u.tenant_id = o.tenant_id
      left join auth_accounts a on a.user_id = o.user_id
      left join notification_preferences p on p.tenant_id = o.tenant_id and p.user_id = o.user_id
      left join notifications n on n.id = o.notification_id and n.tenant_id = o.tenant_id
      where o.tenant_id = ${tenantId}
        and ((o.status = 'pending' and o.next_attempt_at <= ${at}) or (o.status = 'sending' and o.lease_until < ${at}))
        -- codici d'attivazione: solo posta del server. Collegamenti: SOLO dal canale scritto all'accodamento (giro 35,
        -- R34-2); quelli della posta dell'organizzazione solo con la modalità predefinita. Gli altri restano in coda.
        and (o.kind <> 'activation_code' or ${lanes.server}::boolean)
        and (o.kind <> 'access_link'
             or (coalesce(o.params->>'via', 'server') = 'server' and ${lanes.server}::boolean)
             or (o.params->>'via' = 'organization' and ${lanes.orgLinks}::boolean))
      order by o.security desc, o.urgent desc, o.created_at, o.id
      limit ${batch}
      for update of o skip locked`),
  );
  if (!due.length) return [];
  const hourAgo = new Date(at.getTime() - HOUR);
  const [{ n: tenantSent }] = rows<{ n: number }>(await tx.execute(sql`select count(*)::int as n from email_outbox where tenant_id = ${tenantId} and sent_at > ${hourAgo}`));
  const perUser = new Map(
    rows<{ user_id: string; n: number }>(
      await tx.execute(sql`select user_id, count(*)::int as n from email_outbox where tenant_id = ${tenantId} and sent_at > ${hourAgo} and user_id in ${uuidList([...new Set(due.map((d) => d.user_id))])} group by user_id`),
    ).map((r) => [r.user_id, r.n]),
  );
  let tenantCount = tenantSent;
  const out: Claimed[] = [];
  const skip = async (id: string, why: string) => {
    await tx.execute(sql`update email_outbox set status = 'skipped', secret_enc = null, lease_until = null, last_error = ${why} where id = ${id}`);
    res.skipped++;
  };
  for (const d of due) {
    if (!d.active || d.disabled || !isSafeAddress(d.address)) {
      await skip(d.id, 'destinatario non attivo o senza un indirizzo valido');
      continue;
    }
    // avviso già letto nella piattaforma prima dell'invio: non serve più (quelli di sicurezza partono comunque)
    if (d.kind === 'notification' && d.read && !d.security) {
      await skip(d.id, 'avviso già letto nella piattaforma');
      continue;
    }
    let secretLink: string | null = null;
    if (d.kind === 'access_link' && linkVia(d.params) === 'organization') {
      // giro 35 (R34-1): parte solo se la posta dell'organizzazione è ANCORA quella con cui è stato messo in coda
      // (stessa impronta, stessa persona che l'ha scelta). Altrimenti non si spedisce: va rigenerato.
      const p = d.params ?? {};
      const r = lanes.route;
      // giro 37 (R35-2): impronta = versione scritta dal database; senza chi l'ha scelta (`chosenBy` nullo) non parte
      if (!r || !r.chosenBy || typeof p.mailStamp !== 'string' || p.mailStamp !== r.stamp || (p.mailBy ?? null) !== (r.chosenBy ?? null)) {
        await skip(d.id, 'posta dell’organizzazione cambiata dopo la messa in coda: il collegamento va rigenerato');
        continue;
      }
    }
    if (d.kind === 'access_link') {
      let token: string | null = null;
      try {
        token = d.secret_enc && key ? decryptSecret(key, d.secret_enc, linkAad(tenantId, d.user_id)) : null;
      } catch {
        token = null;
      }
      const valid = token
        ? rows(await tx.execute(sql`select 1 from auth_tokens where token_hash = ${sha256hex(token)} and user_id = ${d.user_id} and used_at is null and revoked_at is null and expires_at > now() limit 1`)).length > 0
        : false;
      if (!valid) {
        await skip(d.id, 'collegamento non più valido (usato, annullato o scaduto)');
        continue;
      }
      secretLink = `${cfg.appBaseUrl}/password/imposta/${token}`;
    } else if (d.kind === 'activation_code') {
      // giro 27 (T-235): codice di attivazione della consegna, cifrato fino all'invio; parte solo se il collegamento vale
      let code: string | null = null;
      try {
        code = d.secret_enc && key ? decryptSecret(key, d.secret_enc, `activation-code:${tenantId}:${d.user_id}`) : null;
      } catch {
        code = null;
      }
      const tokenId = String((d.params ?? {}).tokenId ?? '');
      const valid = code && /^[0-9a-f-]{36}$/.test(tokenId)
        ? rows(await tx.execute(sql`select 1 from auth_tokens where id = ${tokenId} and user_id = ${d.user_id} and used_at is null and revoked_at is null and expires_at > now() limit 1`)).length > 0
        : false;
      if (!valid) {
        await skip(d.id, 'codice non più valido (collegamento usato, annullato o scaduto)');
        continue;
      }
      secretLink = code;
    } else {
      // limiti di frequenza (i collegamenti d'accesso hanno già i limiti degli inviti e devono arrivare)
      const u = perUser.get(d.user_id) ?? 0;
      if (u >= cfg.maxPerRecipientHour || tenantCount >= cfg.maxPerTenantHour) {
        await tx.execute(sql`update email_outbox set status = 'pending', lease_until = null, next_attempt_at = ${new Date(at.getTime() + RATE_WAIT_MS)} where id = ${d.id}`);
        res.postponed++;
        continue;
      }
      perUser.set(d.user_id, u + 1);
    }
    tenantCount++;
    await tx.execute(sql`update email_outbox set status = 'sending', attempts = attempts + 1, lease_until = ${new Date(at.getTime() + LEASE_MS)} where id = ${d.id}`);
    out.push({
      id: d.id, userId: d.user_id, kind: d.kind, event: d.event, urgent: d.urgent, security: d.security, linkKind: d.link_kind, linkId: d.link_id, params: d.params ?? {},
      attempts: d.attempts + 1, notificationId: d.notification_id, address: d.address!, pref: d.pref ?? 'urgent', secretLink,
      via: d.kind === 'access_link' ? linkVia(d.params) : d.kind === 'activation_code' ? 'server' : null,
    });
  }
  return out;
}

async function settle(tx: Tx, tenantId: string, at: Date, outcomes: Outcome[], res: EmailJobResult): Promise<void> {
  const iso = new Isolator(tx);
  const finals: string[] = [];
  for (const o of outcomes) {
    const meta = { job: 'email.send', entityType: 'email', entityId: o.c.id, category: o.c.kind };
    await iso.item(meta, async () => {
      if (o.ok === 'skip') {
        // giro 35 (R34-3): riletto subito prima di spedire, non è partito. Mai sopra una riga già chiusa da altri.
        await tx.execute(sql`update email_outbox set status = 'skipped', secret_enc = null, lease_until = null, last_error = ${o.why} where id = ${o.c.id} and status = 'sending'`);
        res.skipped++;
        return;
      }
      if (o.ok) {
        // giro 35 (R34-3): una riga che nel frattempo è stata scartata (`skipped`, es. modalità rigorosa accesa durante
        // l'invio) resta scartata: il collegamento è già stato annullato da chi l'ha scartata
        const changed = rows(await tx.execute(sql`update email_outbox set status = 'sent', sent_at = ${at}, secret_enc = null, lease_until = null, last_error = null where id = ${o.c.id} and status = 'sending' returning id`)).length > 0;
        if (o.c.notificationId) await tx.execute(sql`update notifications set delivery_status = 'sent' where tenant_id = ${tenantId} and id = ${o.c.notificationId}`);
        // giro 35 (R34-1, punto c): l'origine va a chi ha scelto il server di posta EFFETTIVAMENTE usato per questo invio
        if (o.c.kind === 'access_link' && o.c.via === 'organization' && o.orgBy && o.orgBy !== o.c.userId) {
          await tx.execute(sql`select agh_record_origin(${o.c.userId}::uuid, ${o.orgBy}::uuid, ${o.c.params.purpose === 'invite' ? 'invite' : 'credential_reset'}, 'tenant_mail', ${at.toISOString()}::timestamptz)`);
        }
        await recordEvent(tx, null, tenantId, {
          action: 'email.sent', entityType: 'user', entityId: o.c.userId, systemId: null,
          summary: `E-mail inviata: ${o.subject}`.slice(0, 300),
          after: { outboxId: o.c.id, kind: o.c.kind, event: o.c.event, attempts: o.c.attempts, ...(o.c.via ? { via: o.c.via } : {}), ...(changed ? {} : { droppedMeanwhile: true }) },
        });
        res.sent++;
        return;
      }
      // giro 37 (R35-3): in coda, in job_item_failures, nel registro e in ogni risposta solo l'esito generico (lo stesso
      // della prova della posta); il dettaglio di rete l'ha già scritto nel log del server chi ha fatto l'invio
      const pub = publicSendError(o.err);
      const message = `[${pub.code}] ${pub.message}`;
      // «indirizzo interno non ammesso» non chiude subito la riga: anche il numero di tentativi direbbe che cosa c'è dietro
      // a un nome (si ritenta come per un nome inesistente; nessuna connessione verso la rete interna parte comunque)
      const final = (o.err instanceof SendError && o.err.permanent && pub.code !== 'ECONNECTION') || o.c.attempts >= MAX_ATTEMPTS;
      const wait = BACKOFF_MIN[Math.min(o.c.attempts - 1, BACKOFF_MIN.length - 1)] * MINUTE;
      const still = rows(
        await tx.execute(sql`
          update email_outbox set status = ${final ? 'failed' : 'pending'}, lease_until = null, last_error = ${message.slice(0, 300)},
            next_attempt_at = ${new Date(at.getTime() + wait)}, secret_enc = case when ${final} then null else secret_enc end
          where id = ${o.c.id} and status = 'sending' returning id`),
      ).length > 0;
      // giro 35: scartata nel frattempo (posta cambiata, modalità rigorosa): resta scartata, nessun nuovo tentativo
      if (!still) return;
      if (final) {
        finals.push(o.c.id);
        if (o.c.notificationId) await tx.execute(sql`update notifications set delivery_status = 'failed' where tenant_id = ${tenantId} and id = ${o.c.notificationId}`);
        await recordEvent(tx, null, tenantId, {
          action: 'email.failed', entityType: 'user', entityId: o.c.userId, systemId: null,
          summary: `E-mail non inviata dopo ${o.c.attempts} ${o.c.attempts === 1 ? 'tentativo' : 'tentativi'}: ${message}`.slice(0, 300),
          after: { outboxId: o.c.id, kind: o.c.kind, event: o.c.event, attempts: o.c.attempts, message },
        });
        res.failed++;
      } else res.retried++;
      iso.failures.push({ ...meta, label: null, message } as ItemFailure);
    });
  }
  // righe chiuse (inviate, saltate, abbandonate in un giro precedente): l'errore aperto si chiude
  await tx.execute(sql`
    update job_item_failures f set resolved_at = ${at}
    where f.tenant_id = ${tenantId} and f.resolved_at is null and f.job = 'email.send'
      and exists (select 1 from email_outbox o where o.tenant_id = f.tenant_id and o.id::text = f.entity_id and o.status in ('sent', 'skipped', 'failed'))
      and not (f.entity_id = any(string_to_array(${finals.join(',')}::text, ',')))`);
  await recordFailures(tx, tenantId, at, iso.failures, { closeMissing: false });
}

/**
 * Un giro dell'invio su tutti i tenant (o su uno). `transport`: posta del server (null = spenta). Giro 33: per ogni
 * organizzazione con la propria posta (area amministrativa) avvisi e riepiloghi partono da quella; collegamenti e codici
 * d'accesso sempre e solo dalla posta del server (senza, restano in coda). `tenantRoute` si sostituisce solo nei test.
 * Giro 34: i collegamenti d'invito e di reimpostazione anche dalla posta dell'organizzazione, ma solo se al momento
 * dell'invio il governo rigoroso degli accessi è SPENTO (riletto subito prima di spedire); i codici d'attivazione mai.
 * Giro 35: ogni collegamento parte SOLO dal canale scritto all'accodamento (`params.via`); quelli dell'organizzazione solo
 * con la stessa configurazione della messa in coda (`orgLinkStillOk`), e l'origine va a chi ha scelto il server usato.
 * Nessun esito riscrive una riga già chiusa da altri (`skipped`).
 */
export async function runEmailJob(
  db: Db,
  transport: EmailTransport | null,
  cfg: EmailConfig,
  key: Buffer | null,
  opts: {
    at?: Date; tenantId?: string; batch?: number; onError?: (tenantId: string, e: unknown) => void; tenantRoute?: (tx: Tx, tenantId: string) => Promise<TenantMailRoute | null>;
    /** giro 37 (R35-3): il dettaglio di un invio non riuscito, SOLO per il log del server (mai nel database né nelle risposte) */
    onSendError?: (tenantId: string, outboxId: string, detail: { code: string; message: string }) => void;
  } = {},
): Promise<EmailJobResult> {
  const routeOf = opts.tenantRoute ?? loadTenantMailRoute;
  const at = opts.at ?? clockNow();
  const batch = Math.max(1, Math.min(500, opts.batch ?? 100));
  const list = opts.tenantId ? [{ id: opts.tenantId }] : await db.select({ id: tenants.id }).from(tenants);
  const res: EmailJobResult = { tenants: list.length, sent: 0, failed: 0, retried: 0, postponed: 0, skipped: 0, digests: 0 };
  for (const tn of list) {
    try {
      let route: TenantMailRoute | null = null;
      const claimed = await withTenant(db, tn.id, async (tx) => {
        const [{ ok }] = rows<{ ok: boolean }>(await tx.execute(sql`select pg_try_advisory_xact_lock(hashtext(${'agh-email:' + tn.id})) as ok`));
        if (!ok) return [];
        route = await routeOf(tx, tn.id);
        // nessuna posta per questa organizzazione: le righe restano in coda (non si perdono)
        if (!route && !transport) return [];
        res.digests += await enqueueDigests(tx, tn.id, at, cfg);
        // senza posta del server: mai codici d'attivazione; collegamenti SOLO dal canale scelto all'accodamento (giro 35,
        // R34-2): quelli del server aspettano la posta del server, quelli dell'organizzazione partono solo con la sua
        // posta e la modalità predefinita
        const lanes: Lanes = { server: !!transport, orgLinks: !!route && !(await strictOn(tx, tn.id)), route };
        return claim(tx, tn.id, at, cfg, key, batch, res, lanes);
      });
      if (!claimed.length) continue;
      const r0 = route as TenantMailRoute | null;
      const own = r0 ? tenantTransport(r0) : null;
      const outcomes: Outcome[] = [];
      try {
        for (const c of claimed) {
          try {
            // giro 35 (R34-2): collegamenti e codici d'accesso dal SOLO canale scritto all'accodamento
            const viaServer = ACCESS_KINDS.has(c.kind) ? c.via !== 'organization' : !own;
            const t = viaServer ? transport : own;
            if (!t) throw new SendError('ENOTRANSPORT', viaServer ? 'posta del server non disponibile in questo momento' : 'posta dell’organizzazione non disponibile in questo momento');
            if (!viaServer && c.kind === 'access_link') {
              // giro 34/35 (R34-1, R34-3): riletti SUBITO prima di spedire, con la riga bloccata: modalità rigorosa
              // ancora spenta, riga ancora da spedire, posta ancora quella della messa in coda (stessa impronta e persona)
              const why = await withTenant(db, tn.id, (tx) => orgLinkStillOk(tx, tn.id, c.id, r0!));
              if (why) {
                outcomes.push({ c, ok: 'skip', why });
                c.secretLink = null;
                continue;
              }
            }
            const r = render(c, cfg.appBaseUrl);
            await t.send(checkMessage({ to: c.address, subject: r.subject, text: r.text }, viaServer ? cfg.from : r0!.from));
            outcomes.push({ c, ok: true, subject: r.subject, orgBy: !viaServer ? (r0!.chosenBy ?? null) : null });
          } catch (e) {
            opts.onSendError?.(tn.id, c.id, e instanceof SendError ? cleanSendError(e) : { code: 'ESEND', message: safeMessage(e) });
            outcomes.push({ c, ok: false, err: e instanceof SendError ? e : new Error(safeMessage(e)) });
          }
          c.secretLink = null;
        }
      } finally {
        own?.close?.();
      }
      await withTenant(db, tn.id, (tx) => settle(tx, tn.id, at, outcomes, res));
    } catch (e) {
      opts.onError?.(tn.id, e);
    }
  }
  return res;
}

/** Avvia il giro d'invio ogni minuto nel processo del server. Restituisce la funzione per fermarlo. */
export function startEmailWorker(
  db: Db,
  cfg: EmailConfig,
  nodeEnv: string,
  key: Buffer | null,
  log: { info: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void; warn?: (o: unknown, m?: string) => void },
  everyMs = 60_000,
): (() => void) | null {
  // giro 33: il giro parte anche senza posta del server (organizzazioni con la propria posta)
  const transport = createTransport(cfg, nodeEnv);
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await runEmailJob(db, transport, cfg, key, {
        onError: (tenantId, e) => log.error({ tenantId, err: { message: safeMessage(e) } }, 'invio delle e-mail: giro non riuscito per un tenant'),
        // giro 37 (R35-3): il dettaglio di rete resta qui, nel log del server
        onSendError: (tenantId, outboxId, detail) => {
          const o = { tenantId, outboxId, mailError: detail };
          if (log.warn) log.warn(o, 'invio di una e-mail non riuscito');
          else log.info(o, 'invio di una e-mail non riuscito');
        },
      });
      if (r.sent || r.failed || r.retried) log.info({ sent: r.sent, failed: r.failed, retried: r.retried, postponed: r.postponed }, 'invio delle e-mail');
    } catch (e) {
      log.error({ err: { message: safeMessage(e) } }, 'invio delle e-mail: giro non riuscito');
    } finally {
      running = false;
    }
  };
  const first = setTimeout(tick, 10_000);
  const timer = setInterval(tick, everyMs);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
    transport?.close?.();
  };
}
