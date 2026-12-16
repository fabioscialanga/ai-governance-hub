/**
 * audit-0.10.2 — catena delle impronte del registro (migrazione 0031). Ogni riga di `audit_events` (una catena per
 * organizzazione) e di `security_events` (una per organizzazione e una per gli eventi senza organizzazione, chiave `-`)
 * porta `hash = H(prev_hash || '|' || riga canonica)`: chi altera, toglie o inserisce una riga in mezzo rompe la
 * catena e la verifica dice dove. Il trigger del database calcola l'impronta; qui si ricalcola e si confronta.
 *
 * Migrazione 0044 (agilità crittografica): `H` è l'algoritmo scritto nella riga (`hash_alg`: sha256 per tutte le righe
 * nate prima, poi quello di `AUDIT_CHAIN_HASH`). La verifica ricalcola ogni riga con il SUO algoritmo: una catena
 * «mista» si verifica senza ricalcolare le righe vecchie.
 *
 * Limite dichiarato: chi controlla il database con i privilegi del proprietario può riscrivere l'intera catena in modo
 * coerente. Per questo l'impronta di testa va portata FUORI (file firmabile `npm run audit:head`, archivio WORM o marca
 * temporale): una catena riscritta non ritrova più le impronte già esportate.
 */
import { sql } from 'drizzle-orm';
import { withTenant, type Db, type Executor, type Tx } from '../db/client.js';
import { recordEvent } from './audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { romeDay } from '../util/clock.js';
import type { Fire } from '../jobs/deadlines.js';

export type ChainTable = 'audit_events' | 'security_events';
export const CHAIN_TABLES: ChainTable[] = ['audit_events', 'security_events'];
const SPEC: Record<ChainTable, { key: string; canon: string }> = {
  audit_events: { key: 'tenant_id', canon: 'audit_event_canon(a)' },
  security_events: { key: 'chain_key', canon: 'security_event_canon(a)' },
};

export type ChainCheck = {
  table: ChainTable;
  chainKey: string;
  ok: boolean;
  rowsChecked: number;
  headSeq: number | null;
  headHash: string | null;
  /** prima riga in cui la catena non torna (null se integra) */
  brokenAtSeq: number | null;
  detail: string | null;
  /** 0044: algoritmo dell'impronta della riga di testa */
  headAlg?: string | null;
  /** 0044: righe controllate per algoritmo (es. { sha256: 120, sha512: 4 }) */
  algorithms?: Record<string, number>;
};

const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;

/**
 * Ricalcola la catena `table`/`chainKey` (tra `from` e `to`, estremi compresi) e dice il PRIMO punto di rottura:
 * impronta che non corrisponde al contenuto, anello che non punta alla riga precedente, posizione mancante.
 */
export async function verifyChain(db: Executor, table: ChainTable, chainKey: string, o: { from?: number; to?: number } = {}): Promise<ChainCheck> {
  const s = SPEC[table];
  const from = o.from ?? 1;
  const to = o.to ?? Number.MAX_SAFE_INTEGER;
  const where = sql`${sql.raw(s.key)} = ${chainKey} and chain_seq between ${from} and ${to}`;
  const [stat] = rows<{ n: number; lo: string | null; hi: string | null }>(
    await db.execute(sql`select count(*)::int as n, min(chain_seq)::text as lo, max(chain_seq)::text as hi from ${sql.raw(table)} a where ${where}`),
  );
  const base = { table, chainKey, rowsChecked: stat.n, headSeq: stat.hi ? Number(stat.hi) : null, headHash: null as string | null, headAlg: null as string | null, algorithms: {} as Record<string, number> };
  if (!stat.n) return { ...base, ok: true, brokenAtSeq: null, detail: null };
  const [head] = rows<{ hash: string; alg: string }>(await db.execute(sql`select hash, hash_alg as alg from ${sql.raw(table)} a where ${sql.raw(s.key)} = ${chainKey} and chain_seq = ${Number(stat.hi)}`));
  base.headHash = head?.hash ?? null;
  base.headAlg = head?.alg ?? null;
  for (const r of rows<{ alg: string; n: number }>(await db.execute(sql`select hash_alg as alg, count(*)::int as n from ${sql.raw(table)} a where ${where} group by hash_alg order by hash_alg`))) {
    base.algorithms[r.alg] = r.n;
  }
  // primo anello: riga 1 senza precedente; altrimenti la riga precedente o l'àncora del segmento chiuso
  const lo = Number(stat.lo);
  const [first] = rows<{ prev: string | null }>(await db.execute(sql`select prev_hash as prev from ${sql.raw(table)} a where ${sql.raw(s.key)} = ${chainKey} and chain_seq = ${lo}`));
  let expectedPrev: string | null = null;
  if (lo > 1) {
    const [p] = rows<{ hash: string }>(await db.execute(sql`select hash from ${sql.raw(table)} a where ${sql.raw(s.key)} = ${chainKey} and chain_seq = ${lo - 1}`));
    const [anc] = p ? [] : rows<{ hash: string }>(await db.execute(sql`select through_hash as hash from event_chain_anchors where chain_table = ${table} and chain_key = ${chainKey} and through_seq = ${lo - 1} order by created_at desc limit 1`));
    if (!p && !anc) return { ...base, ok: false, brokenAtSeq: lo, detail: `manca la riga ${lo - 1} e nessuna àncora di conservazione la sostituisce` };
    expectedPrev = (p ?? anc).hash;
  }
  if ((first?.prev ?? null) !== expectedPrev) return { ...base, ok: false, brokenAtSeq: lo, detail: 'la prima riga non punta alla precedente' };
  const [bad] = rows<{ seq: string; err: string }>(
    await db.execute(sql`
      with r as (
        select chain_seq, prev_hash, hash, agh_chain_hash_alg(hash_alg, prev_hash, ${sql.raw(s.canon)}) as calc,
               lag(hash) over (order by chain_seq) as lh, lag(chain_seq) over (order by chain_seq) as ls
        from ${sql.raw(table)} a where ${where}
      )
      select chain_seq::text as seq,
             case when calc is distinct from hash then 'impronta che non corrisponde al contenuto (riga alterata)'
                  when chain_seq <> ls + 1 then 'posizione mancante (riga tolta)'
                  else 'anello che non punta alla riga precedente' end as err
      from r
      where calc is distinct from hash or (ls is not null and (chain_seq <> ls + 1 or prev_hash is distinct from lh))
      order by chain_seq limit 1`),
  );
  if (bad) return { ...base, ok: false, brokenAtSeq: Number(bad.seq), detail: bad.err };
  return { ...base, ok: true, brokenAtSeq: null, detail: null };
}

/** Registra l'esito (sola aggiunta) per l'organizzazione. */
export async function saveCheck(db: Executor, tenantId: string, c: ChainCheck & { verifiedFrom?: number }, at?: Date): Promise<void> {
  // `at`: istante del giro (stesso orologio con cui il giro decide «una volta al giorno»); senza, l'ora del database.
  // giro 20: `verified_from` > 1 = verifica ripresa a metà, NON registrata come completa (il giro la rifà intera)
  await db.execute(sql`
    insert into event_chain_checks (tenant_id, chain_table, ok, rows_checked, head_seq, head_hash, broken_at_seq, detail, checked_at, verified_from)
    values (${tenantId}, ${c.table}, ${c.ok}, ${c.rowsChecked}, ${c.headSeq}, ${c.headHash}, ${c.brokenAtSeq}, ${c.detail}, coalesce(${at ? at.toISOString() : null}::timestamptz, now()), ${c.verifiedFrom ?? 1})`);
}

/**
 * Giro 19 — limiti di sessione della verifica (dichiarati, validi per il giro, la CLI e `run-deadlines.ts`): ogni
 * segmento è una transazione di SOLA LETTURA con questi limiti locali. Nessun lock sul registro: la verifica non
 * blocca mai le scritture dell'applicazione (prima, dentro la transazione del giro, teneva il lock della catena preso
 * dagli eventi del giro e oltre ~200.000 righe superava `lock_timeout` di chi scriveva).
 */
export const CHAIN_VERIFY_LIMITS = {
  /** righe per segmento */
  segmentRows: Number(process.env.CHAIN_VERIFY_SEGMENT_ROWS ?? 20_000),
  /** durata massima di un'istruzione del segmento */
  statementMs: 120_000,
  /** attesa massima di un lock (la verifica non ne prende; vale per sicurezza) */
  lockMs: 2_000,
  /** inattività massima dentro la transazione del segmento */
  idleInTxMs: 60_000,
};

async function readOnlySegment<T>(db: Db, tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withTenant(db, tenantId, async (tx) => {
    await tx.execute(sql`set transaction read only`);
    await tx.execute(sql.raw(`set local statement_timeout = ${CHAIN_VERIFY_LIMITS.statementMs}`));
    await tx.execute(sql.raw(`set local lock_timeout = ${CHAIN_VERIFY_LIMITS.lockMs}`));
    await tx.execute(sql.raw(`set local idle_in_transaction_session_timeout = ${CHAIN_VERIFY_LIMITS.idleInTxMs}`));
    return fn(tx);
  });
}

/**
 * Verifica senza lock di scrittura: testa fissata all'avvio (lettura del `chain_seq` più alto), poi segmenti di
 * `segmentRows` righe, ognuno in una sua transazione di sola lettura; dopo ogni segmento integro il punto di ripresa si
 * salva in `event_chain_progress`. Con `resume` riparte dal punto salvato di una verifica interrotta (stessa testa).
 */
export async function verifyChainSegmented(db: Db, tenantId: string, table: ChainTable, o: { resume?: boolean; segmentRows?: number } = {}): Promise<ChainCheck & { verifiedFrom: number }> {
  const seg = Math.max(1, o.segmentRows ?? CHAIN_VERIFY_LIMITS.segmentRows);
  // giro 20: il punto di ripresa lo scrivono solo le funzioni del database (agh_app non scrive `event_chain_progress`):
  // l'avvio fissa la testa, ogni avanzamento RIVERIFICA nel database il tratto dichiarato
  const [b] = await withTenant(db, tenantId, async (tx) =>
    rows<{ from_seq: string; to_seq: string }>(await tx.execute(sql`select from_seq::text, to_seq::text from agh_chain_progress_begin(${table}, ${!!o.resume})`)),
  );
  const from = Number(b.from_seq);
  const to = Number(b.to_seq);
  const finish = () => withTenant(db, tenantId, (tx) => tx.execute(sql`select agh_chain_progress_finish(${table})`));
  let checked = 0;
  const algorithms: Record<string, number> = {};
  let last: ChainCheck = { table, chainKey: tenantId, ok: true, rowsChecked: 0, headSeq: to || null, headHash: null, brokenAtSeq: null, detail: null };
  for (let a = from; a <= to; a += seg) {
    const z = Math.min(to, a + seg - 1);
    const c = await readOnlySegment(db, tenantId, (tx) => verifyChain(tx, table, tenantId, { from: a, to: z }));
    checked += c.rowsChecked;
    for (const [k, n] of Object.entries(c.algorithms ?? {})) algorithms[k] = (algorithms[k] ?? 0) + n;
    if (!c.ok) {
      // una rottura chiude la verifica (nessuna ripresa oltre il punto rotto: la prossima riparte dall'inizio)
      await finish();
      return { ...c, rowsChecked: checked, headSeq: to, algorithms, verifiedFrom: from };
    }
    last = c;
    await withTenant(db, tenantId, (tx) => tx.execute(sql`select agh_chain_progress_advance(${table}, ${z})`));
  }
  await finish();
  return { table, chainKey: tenantId, ok: true, rowsChecked: checked, headSeq: to || null, headHash: last.headHash, headAlg: last.headAlg ?? null, algorithms, brokenAtSeq: null, detail: null, verifiedFrom: from };
}

/**
 * Giro quotidiano (giro 19): eseguito DOPO la transazione del giro del tenant, mai dentro. Una volta al giorno per
 * tenant (si guarda l'ultima verifica registrata); se una verifica di oggi è stata interrotta, riparte dal punto salvato.
 * Esito e, se la catena è rotta, evento e avviso in transazioni brevi a parte.
 */
export async function dailyChainVerification(db: Db, tenantId: string, at: Date): Promise<number> {
  const day = romeDay(at);
  const due = await withTenant(db, tenantId, async (tx) => {
    const [{ ok }] = rows<{ ok: boolean }>(await tx.execute(sql`select pg_try_advisory_xact_lock(hashtext(${'agh-chain-verify:' + tenantId})) as ok`));
    if (!ok) return [] as ChainTable[];
    const done = rows<{ table: string; checkedAt: Date }>(
      await tx.execute(sql`select distinct on (chain_table) chain_table as "table", checked_at as "checkedAt" from event_chain_checks where tenant_id = ${tenantId} and verified_from = 1 order by chain_table, checked_at desc`),
    );
    const running = rows<{ table: string }>(
      await tx.execute(sql`select chain_table as "table" from event_chain_progress where tenant_id = ${tenantId} and finished_at is null and updated_at > now() - interval '10 minutes'`),
    );
    return CHAIN_TABLES.filter((t) => !running.some((r) => r.table === t) && !done.some((d) => d.table === t && romeDay(new Date(d.checkedAt)) === day));
  });
  let n = 0;
  for (const table of due) {
    const c = await verifyChainSegmented(db, tenantId, table, { resume: true });
    await withTenant(db, tenantId, async (tx) => {
      await saveCheck(tx, tenantId, c, at);
      if (!c.ok) await reportBroken(tx, tenantId, c);
    });
    n++;
  }
  return n;
}

/** @deprecated giro 19: la verifica non gira più dentro la transazione del giro (vedi `dailyChainVerification`). */
export async function dailyChainCheck(_tx: Tx, _tenantId: string, _at: Date, _fire: Fire): Promise<number> {
  return 0;
}

export async function reportBroken(tx: Executor, tenantId: string, c: ChainCheck): Promise<void> {
  await recordEvent(tx, null, tenantId, {
    action: 'audit.chain_broken',
    entityType: 'tenant',
    entityId: tenantId,
    systemId: null,
    summary: `Catena delle impronte di ${c.table === 'audit_events' ? 'registro dell’organizzazione' : 'eventi di sicurezza'} rotta alla riga ${c.brokenAtSeq}: ${c.detail}`,
    after: { table: c.table, brokenAtSeq: c.brokenAtSeq, detail: c.detail, rowsChecked: c.rowsChecked },
  });
  const { platformWatchers } = await import('../jobs/failures.js');
  const auditors = rows<{ id: string }>(await tx.execute(sql`select id from users where tenant_id = ${tenantId} and active and role = 'auditor'`)).map((r) => r.id);
  const to = [...new Set([...(await platformWatchers(tx as Tx, tenantId)), ...auditors])];
  if (to.length) {
    await enqueueNotification(tx, tenantId, {
      userIds: to,
      event: 'audit.chain_broken',
      title: `Registro degli eventi: la catena delle impronte non torna (${c.table === 'audit_events' ? 'registro' : 'sicurezza'}, riga ${c.brokenAtSeq}). Confronta con l’impronta esportata.`,
      urgent: true,
      link: null,
      dedupeKey: `chain_broken:${c.table}:${c.brokenAtSeq}`,
    });
  }
}

/** `hashAlg` (0044): algoritmo dell'impronta della riga di testa (campo aggiunto al formato `agh-chain-head/1`). */
export type ChainHead = { table: ChainTable; chainKey: string; chainSeq: number | null; hash: string | null; hashAlg: string | null };

/** Impronte di testa delle catene dell'organizzazione. */
export async function chainHeads(db: Executor, tenantId: string): Promise<ChainHead[]> {
  const out: ChainHead[] = [];
  for (const table of CHAIN_TABLES) {
    const s = SPEC[table];
    const [h] = rows<{ seq: string; hash: string; alg: string }>(
      await db.execute(sql`select chain_seq::text as seq, hash, hash_alg as alg from ${sql.raw(table)} a where ${sql.raw(s.key)} = ${tenantId} order by chain_seq desc limit 1`),
    );
    out.push({ table, chainKey: tenantId, chainSeq: h ? Number(h.seq) : null, hash: h?.hash ?? null, hashAlg: h?.alg ?? null });
  }
  return out;
}

/** Documento da firmare o da marcare temporalmente fuori dal sistema (formato stabile, una riga JSON). */
export function headDocument(tenantId: string, heads: ChainHead[], at: Date): { format: string; tenantId: string; generatedAt: string; chains: ChainHead[] } {
  return { format: 'agh-chain-head/1', tenantId, generatedAt: at.toISOString(), chains: heads };
}

export async function lastChecks(db: Executor, tenantId: string) {
  return rows<{ table: string; checkedAt: Date; ok: boolean; rowsChecked: string; brokenAtSeq: string | null; detail: string | null }>(
    await db.execute(sql`
      select distinct on (chain_table) chain_table as "table", checked_at as "checkedAt", ok, rows_checked::text as "rowsChecked", broken_at_seq::text as "brokenAtSeq", detail
      from event_chain_checks where tenant_id = ${tenantId} order by chain_table, checked_at desc`),
  ).map((r) => ({ table: r.table, checkedAt: new Date(r.checkedAt).toISOString(), ok: r.ok, rowsChecked: Number(r.rowsChecked), brokenAtSeq: r.brokenAtSeq ? Number(r.brokenAtSeq) : null, detail: r.detail }));
}
