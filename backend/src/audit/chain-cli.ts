/**
 * Comandi della catena delle impronte (audit-0.10.2):
 *
 *   npm run audit:verify -- --tenant <uuid|all> [--table audit_events|security_events] [--from N] [--to M]
 *     ricalcola la catena e dice il primo punto di rottura; registra l'esito (per organizzazione). Uscita 0 = integra,
 *     2 = rotta, 1 = errore d'uso. `--tenant -` verifica la catena degli eventi di sicurezza senza organizzazione.
 *
 *   npm run audit:head -- --tenant <uuid> [--out file.json] [--sign]
 *     scrive l'impronta di testa delle catene in un file JSON stabile, da firmare o marcare temporalmente FUORI dal
 *     sistema (vedi backend/README.md, «Catena delle impronte»). Con `--sign` (migrazione 0044, facoltativo) il file è
 *     firmato con ML-DSA dalla chiave privata indicata da AUDIT_HEAD_SIGNING_KEY (fuori dal database e dal deposito);
 *     senza la chiave la firma è spenta e il comando lo dice.
 *
 *   npm run audit:verify -- --signature file.json [--public-key chiave.pem] [--max-age-days N]
 *     controlla la firma ML-DSA del file (chiave pubblica da --public-key o AUDIT_HEAD_PUBLIC_KEY) e che la catena
 *     attuale sia integra fino alla testa firmata e abbia ancora quell'impronta in quella posizione. Dice quanti giorni
 *     ha la testa e quante righe sono venute dopo; con --max-age-days (o AUDIT_HEAD_MAX_AGE_DAYS) una testa più vecchia
 *     non vale come prova attuale (uscita 2).
 *
 *   npm run audit:keygen -- --private <file> --public <file> [--alg ml-dsa-44|ml-dsa-65|ml-dsa-87]
 *     genera la coppia di chiavi ML-DSA (predefinito ml-dsa-65). I file non si sovrascrivono e non possono stare dentro
 *     il progetto.
 *
 * L'algoritmo delle impronte delle righe nuove è AUDIT_CHAIN_HASH (0044); la verifica usa quello scritto in ogni riga e
 * lo stampa.
 *
 * Usa DATABASE_URL (le credenziali dell'applicazione bastano: la lettura passa dalla sicurezza per riga del tenant).
 *
 * Giro 19 — limiti di sessione dichiarati (`CHAIN_VERIFY_LIMITS`): statement_timeout 120 s, lock_timeout 2 s,
 * idle_in_transaction_session_timeout 60 s. La verifica completa di un tenant è a segmenti di sola lettura senza lock
 * sul registro, con punto di ripresa: `--resume` riparte da dove una verifica interrotta si era fermata.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { createDb, withTenant } from '../db/client.js';
import { CHAIN_TABLES, CHAIN_VERIFY_LIMITS, chainHeads, headDocument, saveCheck, verifyChain, verifyChainSegmented, type ChainCheck, type ChainTable } from './chain.js';
import { configuredChainHash } from './hash-alg.js';
import { DEFAULT_PQ_SIGN_ALG, generateHeadKeys, isPqSignAlg, pqSignSupport, publicKeyFromEnv, signHead, signingKeyFromEnv, verifySignedHead, writeKeyFile, type SignedHead } from './head-signature.js';

const SESSION_LIMITS = { statementMs: CHAIN_VERIFY_LIMITS.statementMs, lockMs: CHAIN_VERIFY_LIMITS.lockMs, idleInTxMs: CHAIN_VERIFY_LIMITS.idleInTxMs };

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

export async function runVerify(url: string, o: { tenant: string; table?: ChainTable; from?: number; to?: number; resume?: boolean }): Promise<ChainCheck[]> {
  const { db, pool } = createDb(url, SESSION_LIMITS);
  try {
    const tenants =
      o.tenant === 'all' ? ((await db.execute(sql`select id from tenants order by id`)).rows as { id: string }[]).map((r) => r.id) : [o.tenant];
    const out: ChainCheck[] = [];
    for (const t of tenants) {
      if (t === '-') {
        out.push(await verifyChain(db, 'security_events', '-', o));
        continue;
      }
      for (const table of o.table ? [o.table] : CHAIN_TABLES) {
        // un intervallo parziale non è una verifica dell'intera catena: si legge in una transazione di sola lettura e
        // non si registra; la verifica completa è a segmenti senza lock, con punto di ripresa, e si registra
        if (o.from !== undefined || o.to !== undefined) {
          out.push(await withTenant(db, t, async (tx) => {
            await tx.execute(sql`set transaction read only`);
            return verifyChain(tx, table, t, o);
          }));
          continue;
        }
        const c = await verifyChainSegmented(db, t, table, { resume: o.resume });
        await withTenant(db, t, (tx) => saveCheck(tx, t, c));
        out.push(c);
      }
    }
    return out;
  } finally {
    await pool.end();
  }
}

export async function runHead(url: string, tenant: string, at = new Date()) {
  const { db, pool } = createDb(url, SESSION_LIMITS);
  try {
    return await withTenant(db, tenant, async (tx) => headDocument(tenant, await chainHeads(tx, tenant), at));
  } finally {
    await pool.end();
  }
}

/** Riga leggibile degli algoritmi di una verifica: «sha256 120, sha512 4». */
export function algorithmsText(c: Pick<ChainCheck, 'algorithms'>): string {
  const e = Object.entries(c.algorithms ?? {});
  return e.length ? e.map(([k, n]) => `${k} ${n}`).join(', ') : '-';
}

/** Impronta di testa firmata con ML-DSA (0044). Senza chiave privata: errore che dice come accendere la firma. */
export async function runSignedHead(url: string, tenant: string, privatePem: string | null, at = new Date()): Promise<SignedHead> {
  if (!privatePem) throw new Error('Firma spenta: manca AUDIT_HEAD_SIGNING_KEY (percorso della chiave privata ML-DSA, fuori dal database e dal deposito). Generala con «npm run audit:keygen».');
  const s = pqSignSupport();
  if (!s.ok) throw new Error(`Firma non disponibile: ${s.reason}`);
  return signHead(await runHead(url, tenant, at), privatePem);
}

export type SignedCheck = {
  ok: boolean;
  signature: { ok: boolean; reason: string | null; alg: string | null; keyId: string | null };
  tenantId: string | null;
  generatedAt: string | null;
  chains: { table: string; chainSeq: number | null; signedHash: string | null; hashAlg: string | null; currentHash: string | null; matches: boolean; chainOk: boolean; detail: string | null; currentHeadSeq?: number | null; rowsAfter?: number | null }[];
  /**
   * Giro 21 (§0.7): freschezza. La firma copre già data (`generatedAt`) e posizione (`chainSeq`): una testa vecchia
   * resta una prova VERA di uno stato passato, ma non dice nulla delle righe successive. Qui si dice quanti giorni ha e
   * quante righe sono venute dopo; con `maxAgeDays` una testa più vecchia NON vale come prova attuale (ok = false).
   */
  freshness: { ageDays: number | null; maxAgeDays: number | null; fresh: boolean; detail: string | null };
};

/**
 * Controlla un'impronta di testa firmata: firma valida con la chiave pubblica, catena attuale integra fino alla testa
 * firmata, impronta in quella posizione uguale a quella firmata. Sola lettura (non registra esiti).
 */
export async function runSignedVerify(url: string, signed: unknown, publicPem: string, o: { maxAgeDays?: number | null; now?: Date } = {}): Promise<SignedCheck> {
  const v = verifySignedHead(signed, publicPem);
  const maxAgeDays = o.maxAgeDays ?? null;
  const out: SignedCheck = { ok: false, signature: { ok: v.ok, reason: v.reason, alg: v.alg, keyId: v.keyId }, tenantId: null, generatedAt: null, chains: [], freshness: { ageDays: null, maxAgeDays, fresh: false, detail: null } };
  if (!v.ok) return out;
  const doc = v.document as { format?: string; tenantId?: string; generatedAt?: string; chains?: { table: string; chainSeq: number | null; hash: string | null; hashAlg?: string | null }[] };
  if (doc?.format !== 'agh-chain-head/1' || typeof doc.tenantId !== 'string' || !Array.isArray(doc.chains)) {
    out.signature = { ...out.signature, ok: false, reason: 'il contenuto firmato non è un’impronta di testa (agh-chain-head/1)' };
    return out;
  }
  out.tenantId = doc.tenantId;
  out.generatedAt = doc.generatedAt ?? null;
  const { db, pool } = createDb(url, SESSION_LIMITS);
  try {
    for (const c of doc.chains) {
      const table = c.table as ChainTable;
      if (!CHAIN_TABLES.includes(table)) {
        out.chains.push({ table: String(c.table).slice(0, 40), chainSeq: null, signedHash: null, hashAlg: null, currentHash: null, matches: false, chainOk: false, detail: 'catena sconosciuta' });
        continue;
      }
      if (c.chainSeq === null || c.chainSeq === undefined) {
        out.chains.push({ table, chainSeq: null, signedHash: null, hashAlg: null, currentHash: null, matches: c.hash === null, chainOk: true, detail: 'catena vuota al momento della firma' });
        continue;
      }
      const seq = Number(c.chainSeq);
      const r = await withTenant(db, doc.tenantId, async (tx) => {
        await tx.execute(sql`set transaction read only`);
        const key = table === 'audit_events' ? sql`tenant_id = ${doc.tenantId}` : sql`chain_key = ${doc.tenantId}`;
        const [row] = (await tx.execute(sql`select hash from ${sql.raw(table)} where ${key} and chain_seq = ${seq}`)).rows as { hash: string }[];
        let current = row?.hash ?? null;
        let detail: string | null = null;
        if (!row) {
          // riga già tolta per conservazione (solo eventi di sicurezza): vale l'àncora che chiude il segmento
          const [anc] = (await tx.execute(sql`select through_hash as hash from event_chain_anchors where chain_table = ${table} and chain_key = ${doc.tenantId} and through_seq = ${seq} order by created_at desc limit 1`)).rows as { hash: string }[];
          current = anc?.hash ?? null;
          detail = anc ? 'riga tolta per conservazione: confronto con l’àncora del segmento' : 'la riga firmata non c’è più e nessuna àncora la sostituisce';
        }
        const chk = row ? await verifyChain(tx, table, doc.tenantId!, { to: seq }) : null;
        const [head] = (await tx.execute(sql`select max(chain_seq)::bigint as seq from ${sql.raw(table)} where ${key}`)).rows as { seq: string | number | null }[];
        return { current, detail, chk, headSeq: head?.seq === null || head?.seq === undefined ? null : Number(head.seq) };
      });
      const matches = r.current !== null && r.current === c.hash;
      const chainOk = r.chk ? r.chk.ok : r.current !== null;
      out.chains.push({
        table, chainSeq: seq, signedHash: c.hash ?? null, hashAlg: c.hashAlg ?? null, currentHash: r.current, matches, chainOk,
        detail: r.chk && !r.chk.ok ? `catena rotta alla riga ${r.chk.brokenAtSeq}: ${r.chk.detail}` : !matches && r.current !== null ? 'l’impronta in quella posizione non è più quella firmata' : r.detail,
        currentHeadSeq: r.headSeq,
        rowsAfter: r.headSeq === null ? null : Math.max(0, r.headSeq - seq),
      });
    }
  } finally {
    await pool.end();
  }
  const gen = out.generatedAt ? new Date(out.generatedAt) : null;
  const ageDays = gen && !Number.isNaN(gen.getTime()) ? Math.floor(((o.now ?? new Date()).getTime() - gen.getTime()) / 86_400_000) : null;
  const fresh = maxAgeDays === null ? true : ageDays !== null && ageDays >= 0 && ageDays <= maxAgeDays;
  out.freshness = {
    ageDays,
    maxAgeDays,
    fresh,
    detail: fresh ? null : ageDays === null ? 'la testa firmata non porta una data leggibile' : ageDays < 0 ? 'la testa firmata porta una data futura' : `la testa firmata ha ${ageDays} giorni, oltre il limite di ${maxAgeDays}: prova di uno stato passato, non dello stato attuale`,
  };
  out.ok = out.signature.ok && out.chains.every((c) => c.matches && c.chainOk) && fresh;
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const mode = process.argv[2];
  const url = process.env.DATABASE_URL;
  const tenant = arg('tenant');
  const signatureFile = arg('signature');
  const usage = () => {
    console.error(
      'Uso: npm run audit:verify -- --tenant <uuid|all|-> [--table audit_events|security_events] [--from N] [--to M]\n' +
        '     npm run audit:verify -- --signature file.json [--public-key chiave-pubblica.pem] [--max-age-days N]\n' +
        '     npm run audit:head -- --tenant <uuid> [--out file.json] [--sign]\n' +
        '     npm run audit:keygen -- --private <file> --public <file> [--alg ml-dsa-44|ml-dsa-65|ml-dsa-87]\n' +
        '     (verify e head: serve DATABASE_URL)',
    );
    process.exit(1);
  };
  if (mode === 'keygen') {
    const priv = arg('private');
    const pub = arg('public');
    const alg = arg('alg') ?? DEFAULT_PQ_SIGN_ALG;
    if (!priv || !pub || !isPqSignAlg(alg)) usage();
    (async () => {
      const k = generateHeadKeys(alg as typeof DEFAULT_PQ_SIGN_ALG);
      await writeKeyFile(pub!, k.publicPem);
      await writeKeyFile(priv!, k.privatePem);
      console.log(`Chiavi ${alg} create. Pubblica: ${pub} · privata: ${priv} (solo per te: non copiarla nel deposito né nel database). Identificativo: ${k.keyId}`);
      console.log('Imposta AUDIT_HEAD_SIGNING_KEY sul percorso della privata (solo dove si firma) e AUDIT_HEAD_PUBLIC_KEY su quello della pubblica.');
      process.exit(0);
    })().catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
  } else {
  // giro 30: senza DATABASE_URL lo si dice in chiaro (uscita 1, mai 0); nell'installazione Docker il servizio `admin` ce l'ha
  if (!url && ['verify', 'head'].includes(mode)) {
    console.error('Manca DATABASE_URL: il comando non può leggere il registro. Nell’installazione Docker: docker compose run --rm admin npm run audit:verify -- --tenant all');
    usage();
  }
  if (!url || !['verify', 'head'].includes(mode) || (!tenant && !(mode === 'verify' && signatureFile))) usage();
  const main = async () => {
    if (mode === 'verify' && signatureFile) {
      const pubPath = arg('public-key');
      const publicPem = pubPath ? fs.readFileSync(pubPath, 'utf8') : publicKeyFromEnv();
      if (!publicPem) throw new Error('Manca la chiave pubblica: --public-key <file> oppure AUDIT_HEAD_PUBLIC_KEY');
      const maxAge = arg('max-age-days') ?? process.env.AUDIT_HEAD_MAX_AGE_DAYS;
      const maxAgeDays = maxAge !== undefined && maxAge !== '' ? Number(maxAge) : null;
      if (maxAgeDays !== null && (!Number.isInteger(maxAgeDays) || maxAgeDays < 0)) throw new Error('--max-age-days deve essere un numero intero di giorni (0 o più)');
      const r = await runSignedVerify(url!, JSON.parse(fs.readFileSync(signatureFile, 'utf8')), publicPem, { maxAgeDays });
      console.log(r.signature.ok ? `FIRMA VALIDA  ${r.signature.alg}, chiave ${r.signature.keyId?.slice(0, 16)}…, impronta del ${r.generatedAt} (${r.freshness.ageDays ?? '?'} giorni fa)` : `FIRMA NON VALIDA  ${r.signature.reason}`);
      for (const c of r.chains) {
        console.log(`${c.matches && c.chainOk ? 'CORRISPONDE' : 'DIVERSA    '}  ${c.table} riga ${c.chainSeq ?? '-'} (${c.hashAlg ?? 'sha256'})${c.rowsAfter ? `, ${c.rowsAfter} righe scritte dopo (testa attuale ${c.currentHeadSeq})` : ''}${c.detail ? `: ${c.detail}` : ''}`);
      }
      if (r.signature.ok && !r.freshness.fresh) console.log(`NON ATTUALE  ${r.freshness.detail}`);
      process.exit(r.ok ? 0 : 2);
    }
    if (mode === 'verify') {
      const table = arg('table') as ChainTable | undefined;
      if (table && !CHAIN_TABLES.includes(table)) throw new Error(`tabella non valida: ${table}`);
      const from = arg('from') ? Number(arg('from')) : undefined;
      const to = arg('to') ? Number(arg('to')) : undefined;
      const res = await runVerify(url!, { tenant: tenant!, table, from, to, resume: process.argv.includes('--resume') });
      console.log(`Algoritmo delle righe nuove (AUDIT_CHAIN_HASH): ${configuredChainHash()}`);
      for (const c of res) {
        console.log(
          c.ok
            ? `INTEGRA  ${c.table} [${c.chainKey}] ${c.rowsChecked} righe, testa ${c.headSeq ?? '-'} ${c.headHash ?? ''}${c.headAlg ? ` (${c.headAlg})` : ''}; algoritmi: ${algorithmsText(c)}`
            : `ROTTA    ${c.table} [${c.chainKey}] alla riga ${c.brokenAtSeq}: ${c.detail}; algoritmi: ${algorithmsText(c)}`,
        );
      }
      process.exit(res.every((c) => c.ok) ? 0 : 2);
    }
    const sign = process.argv.includes('--sign');
    const doc = sign ? await runSignedHead(url!, tenant!, signingKeyFromEnv()) : await runHead(url!, tenant!);
    const text = JSON.stringify(doc) + '\n';
    const out = arg('out');
    if (out) {
      fs.writeFileSync(out, text, { encoding: 'utf8', flag: 'wx' });
      console.log(
        sign
          ? `Impronta di testa firmata (${(doc as SignedHead).signature.alg}) scritta in ${out}: conservala fuori dal sistema; si controlla con «npm run audit:verify -- --signature ${out}».`
          : `Impronta di testa scritta in ${out}: firmala o marcala temporalmente e conservala fuori dal sistema.`,
      );
    } else process.stdout.write(text);
    process.exit(0);
  };
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
  }
}
