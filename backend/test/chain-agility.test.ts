/**
 * Migrazione 0044 — agilità crittografica della catena delle impronte e firma ML-DSA dell'impronta di testa.
 *
 * 1. La migrazione su una catena GIÀ POPOLATA (database temporaneo migrato fino alla 0043, righe scritte, poi 0044):
 *    nessuna riga riscritta, tutte `sha256`, catena integra con la verifica nuova (anche quella nel database).
 * 2. Algoritmi misti: righe nuove con sha512 / sha384 / sha3-256, verifica integra senza ricalcolare le vecchie;
 *    manomissione rilevata (contenuto e algoritmo dichiarato); valore non ammesso rifiutato.
 * 3. Firma dell'impronta di testa (ML-DSA, `node:crypto`): valida, alterata, chiave sbagliata, spenta senza chiave,
 *    chiave rifiutata dentro il progetto, riga firmata manomessa.
 * 4. Lunghezze dei segreti e confronto a tempo costante; parametri nuovi in CONFIG_REVIEW e PROD_LIMITS.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, TENANT, TEST_ADMIN_DB, TEST_DB, USER } from './helpers.js';

const TEMP_DB = `agh_t44_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
const tempUrl = (base: string) => base.replace(/\/[^/?]+(\?|$)/, `/${TEMP_DB}$1`);
const T = '1f000000-0000-4000-8000-000000000044';

async function migrateFolder(url: string, folder: string) {
  const { drizzle } = await import('drizzle-orm/node-postgres');
  const { migrate } = await import('drizzle-orm/node-postgres/migrator');
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: folder });
  } finally {
    await pool.end();
  }
}

describe('0044 nel giornale delle migrazioni', () => {
  it('ha un «when» maggiore di tutte le migrazioni precedenti (drizzle salta quelle con «when» minore dell’ultima applicata)', async () => {
    const { MIGRATIONS_DIR } = await import('../src/db/migrate.js');
    const j = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8')) as { entries: { idx: number; when: number; tag: string }[] };
    const mine = j.entries.find((e) => e.tag.startsWith('0044'))!;
    const older = j.entries.filter((e) => e.idx < 44 && e.when >= mine.when).map((e) => e.tag);
    expect(older, 'migrazioni precedenti con «when» non minore della 0044').toEqual([]);
  });
});

describe('0044 su una catena già popolata (database temporaneo)', () => {
  let owner: pg.Pool;
  let before: { chain_seq: string; prev_hash: string | null; hash: string }[] = [];
  let beforeSec: { chain_seq: string; hash: string }[] = [];
  const q = async (s: string, p: unknown[] = []) => (await owner.query(s, p)).rows;

  beforeAll(async () => {
    const root = new pg.Client({ connectionString: TEST_ADMIN_DB });
    await root.connect();
    await root.query(`create database ${TEMP_DB}`);
    await root.end();
    // cartella delle migrazioni fino alla 0043 (in una cartella temporanea, mai in src/)
    const { MIGRATIONS_DIR } = await import('../src/db/migrate.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agh-mig43-'));
    fs.cpSync(MIGRATIONS_DIR, dir, { recursive: true });
    const jf = path.join(dir, 'meta', '_journal.json');
    const j = JSON.parse(fs.readFileSync(jf, 'utf8'));
    // database fermo alla 0043: si tolgono la 0044 E le successive (con le sole 0044 tolta, le successive avrebbero un
    // «when» più alto e la 0044 verrebbe poi saltata dal migratore: è proprio ciò che il giornale in ordine impedisce)
    j.entries = j.entries.filter((e: { idx: number }) => e.idx < 44);
    fs.writeFileSync(jf, JSON.stringify(j));
    await migrateFolder(tempUrl(TEST_ADMIN_DB), dir);
    fs.rmSync(dir, { recursive: true, force: true });
    owner = new pg.Pool({ connectionString: tempUrl(TEST_ADMIN_DB), max: 2 });
    // catena popolata PRIMA della 0044 (trigger della 0031: sha256)
    expect((await q(`select count(*)::int as n from information_schema.columns where table_name = 'audit_events' and column_name = 'hash_alg'`))[0].n).toBe(0);
    await q(`insert into tenants (id, name, expected_ai_systems) values ($1, 'Prova 0044', 1)`, [T]);
    for (let i = 1; i <= 25; i++) {
      await q(`insert into audit_events (tenant_id, actor_name, action, entity_type, summary, after) values ($1, 'Sistema', 'prova.evento', 'tenant', $2, $3)`, [T, `Evento di prova ${i}`, JSON.stringify({ i })]);
    }
    for (let i = 1; i <= 3; i++) {
      await q(`insert into security_events (agg_key, bucket_start, kind, tenant_id, source_ip) values ($1, now(), 'auth.prova', $2, '198.51.100.44')`, [crypto.createHash('sha256').update(`t44-${i}`).digest('hex'), T]);
    }
    before = await q(`select chain_seq::text, prev_hash, hash from audit_events where tenant_id = $1 order by chain_seq`, [T]);
    beforeSec = await q(`select chain_seq::text, hash from security_events where chain_key = $1 order by chain_seq`, [T]);
    expect(before.length).toBe(25);
    // ora la 0044 (cartella vera)
    const { MIGRATIONS_DIR: real } = await import('../src/db/migrate.js');
    await migrateFolder(tempUrl(TEST_ADMIN_DB), real);
  }, 240_000);

  afterAll(async () => {
    await owner?.end();
    const root = new pg.Client({ connectionString: TEST_ADMIN_DB });
    await root.connect();
    await root.query(`drop database if exists ${TEMP_DB} with (force)`);
    await root.end();
  });

  it('nessuna riga riscritta: stesse impronte e posizioni, tutte sha256; catena integra con la verifica nuova', async () => {
    expect(await q(`select chain_seq::text, prev_hash, hash from audit_events where tenant_id = $1 order by chain_seq`, [T])).toEqual(before);
    expect(await q(`select chain_seq::text, hash from security_events where chain_key = $1 order by chain_seq`, [T])).toEqual(beforeSec);
    expect(await q(`select distinct hash_alg from audit_events`)).toEqual([{ hash_alg: 'sha256' }]);
    expect(await q(`select distinct hash_alg from security_events`)).toEqual([{ hash_alg: 'sha256' }]);
    // con sha256 la funzione nuova dà esattamente l'impronta della 0031
    expect((await q(`select count(*)::int as n from audit_events a where agh_chain_hash_alg(hash_alg, prev_hash, audit_event_canon(a)) is distinct from agh_chain_hash(prev_hash, audit_event_canon(a))`))[0].n).toBe(0);
    const { runVerify } = await import('../src/audit/chain-cli.js');
    const res = await runVerify(tempUrl(TEST_ADMIN_DB), { tenant: T });
    for (const c of res) expect(c, JSON.stringify(c)).toMatchObject({ ok: true, brokenAtSeq: null });
    expect(res.find((c) => c.table === 'audit_events')).toMatchObject({ rowsChecked: 25, algorithms: { sha256: 25 }, headAlg: 'sha256' });
    // anche la verifica dentro il database (usata dal punto di ripresa)
    expect((await q(`select agh_chain_range_ok('audit_events', $1, 1, 25) as ok`, [T]))[0].ok).toBe(true);
    // la migrazione si può rilanciare (drizzle non la riapplica; le istruzioni sono comunque idempotenti dove possibile)
    const { MIGRATIONS_DIR } = await import('../src/db/migrate.js');
    await migrateFolder(tempUrl(TEST_ADMIN_DB), MIGRATIONS_DIR);
    expect(await q(`select chain_seq::text, prev_hash, hash from audit_events where tenant_id = $1 order by chain_seq`, [T])).toEqual(before);
  });

  /** Inserisce un evento con l'algoritmo indicato per la sessione (come fa il server con AUDIT_CHAIN_HASH). */
  async function insertWith(alg: string, summary: string) {
    const c = await owner.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.chain_hash', $1, true)`, [alg]);
      const r = await c.query(`insert into audit_events (tenant_id, actor_name, action, entity_type, summary) values ($1, 'Sistema', 'prova.evento', 'tenant', $2) returning chain_seq::text, hash, hash_alg`, [T, summary]);
      await c.query('commit');
      return r.rows[0] as { chain_seq: string; hash: string; hash_alg: string };
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  }

  it('algoritmi misti: le righe nuove usano l’algoritmo della sessione, le vecchie restano e la catena è integra', async () => {
    const a = await insertWith('sha512', 'Evento sha512');
    const b = await insertWith('sha3-256', 'Evento sha3-256');
    const c = await insertWith('sha384', 'Evento sha384');
    const d = await insertWith('', 'Evento senza parametro');
    expect([a.hash_alg, a.hash.length, b.hash_alg, b.hash.length, c.hash_alg, c.hash.length, d.hash_alg, d.hash.length]).toEqual(['sha512', 128, 'sha3-256', 64, 'sha384', 96, 'sha256', 64]);
    // sha3-256 calcolata nel database = quella di Node sullo stesso testo
    const [row] = await q(`select prev_hash, audit_event_canon(a) as canon from audit_events a where tenant_id = $1 and chain_seq = $2`, [T, b.chain_seq]);
    expect(crypto.createHash('sha3-256').update(`${row.prev_hash}|${row.canon}`, 'utf8').digest('hex')).toBe(b.hash);
    // le vecchie non sono cambiate
    expect((await q(`select chain_seq::text, prev_hash, hash from audit_events where tenant_id = $1 and chain_seq <= 25 order by chain_seq`, [T]))).toEqual(before);
    const { runVerify, algorithmsText } = await import('../src/audit/chain-cli.js');
    const [res] = await runVerify(tempUrl(TEST_ADMIN_DB), { tenant: T, table: 'audit_events' });
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true, rowsChecked: 29, headAlg: 'sha256', algorithms: { sha256: 26, sha512: 1, 'sha3-256': 1, sha384: 1 } });
    expect(algorithmsText(res)).toContain('sha512 1');
    expect((await q(`select agh_chain_range_ok('audit_events', $1, 20, 29) as ok`, [T]))[0].ok).toBe(true);
    // la stessa cosa con le credenziali dell'applicazione e il parametro di connessione (createDb)
    const { createDb, withTenant } = await import('../src/db/client.js');
    const { recordEvent } = await import('../src/audit/audit.js');
    const { db, pool } = createDb(tempUrl(TEST_DB), undefined, { chainHash: 'sha512' });
    try {
      await withTenant(db, T, (tx) => recordEvent(tx, null, T, { action: 'prova.evento', entityType: 'tenant', summary: 'Evento dall’applicazione' }));
    } finally {
      await pool.end();
    }
    expect((await q(`select hash_alg from audit_events where tenant_id = $1 order by chain_seq desc limit 1`, [T]))[0].hash_alg).toBe('sha512');
    expect((await runVerify(tempUrl(TEST_DB), { tenant: T, table: 'audit_events' }))[0]).toMatchObject({ ok: true, headAlg: 'sha512' });
  });

  it('algoritmo non ammesso: l’inserimento fallisce (nessun ripiego silenzioso)', async () => {
    await expect(insertWith('md5', 'Evento md5')).rejects.toThrow(/algoritmo non ammesso/);
    const { createDb } = await import('../src/db/client.js');
    expect(() => createDb(TEST_DB, undefined, { chainHash: 'md5' as any })).toThrow(/AUDIT_CHAIN_HASH/);
    // la colonna accetta solo gli algoritmi dell'elenco, e una riga non si cambia
    await expect(q(`update audit_events set hash_alg = 'sha512' where tenant_id = $1 and chain_seq = 1`, [T])).rejects.toThrow(/append-only/);
  });

  it('manomissione: contenuto di una riga vecchia e algoritmo dichiarato di una nuova → primo punto di rottura', async () => {
    const tamper = async (sqlText: string, params: unknown[]) => {
      const c = await owner.connect();
      try {
        await c.query('begin');
        await c.query('alter table audit_events disable trigger audit_events_no_update');
        await c.query(sqlText, params);
        await c.query('alter table audit_events enable trigger audit_events_no_update');
        await c.query('commit');
      } finally {
        c.release();
      }
    };
    const { runVerify } = await import('../src/audit/chain-cli.js');
    // l'algoritmo dichiarato di una riga sha512 portato a sha256 (declassamento): l'impronta non torna più
    await tamper(`update audit_events set hash_alg = 'sha256' where tenant_id = $1 and chain_seq = 26`, [T]);
    expect((await runVerify(tempUrl(TEST_ADMIN_DB), { tenant: T, table: 'audit_events' }))[0]).toMatchObject({ ok: false, brokenAtSeq: 26 });
    expect((await q(`select agh_chain_range_ok('audit_events', $1, 26, 29) as ok`, [T]))[0].ok).toBe(false);
    // una riga vecchia (sha256) alterata: la rottura è lì
    await tamper(`update audit_events set summary = summary || ' (alterato)' where tenant_id = $1 and chain_seq = 7`, [T]);
    expect((await runVerify(tempUrl(TEST_ADMIN_DB), { tenant: T, table: 'audit_events' }))[0]).toMatchObject({ ok: false, brokenAtSeq: 7 });
  });

  it('àncore: impronte di 96 e 128 cifre ammesse, testo libero no', async () => {
    await q(`insert into event_chain_anchors (chain_table, chain_key, through_seq, through_hash, deleted_count) values ('security_events', $1, 1, $2, 1)`, [T, 'a'.repeat(128)]);
    await q(`insert into event_chain_anchors (chain_table, chain_key, through_seq, through_hash, deleted_count) values ('security_events', $1, 1, $2, 1)`, [T, 'b'.repeat(96)]);
    await expect(q(`insert into event_chain_anchors (chain_table, chain_key, through_seq, through_hash, deleted_count) values ('security_events', $1, 1, $2, 1)`, [T, 'c'.repeat(100)])).rejects.toThrow(/through_hash/);
  });
});

describe('catena mista nel database di test e firma dell’impronta di testa', () => {
  let app: FastifyInstance;
  let admin: pg.Pool;
  const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agh-mldsa-'));
  beforeAll(async () => {
    app = await freshApp();
    admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
  }, 180_000);
  afterAll(async () => {
    await app?.close();
    await admin?.end();
    fs.rmSync(keyDir, { recursive: true, force: true });
  });

  it('il server con AUDIT_CHAIN_HASH=sha384 scrive righe sha384; /audit-chain e la verifica dicono l’algoritmo', async () => {
    const { createDb, withTenant } = await import('../src/db/client.js');
    const { recordEvent } = await import('../src/audit/audit.js');
    const { db, pool } = createDb(TEST_DB, undefined, { chainHash: 'sha384' });
    try {
      await withTenant(db, TENANT.alfa, (tx) => recordEvent(tx, null, TENANT.alfa, { action: 'prova.evento', entityType: 'tenant', summary: 'Evento sha384' }));
    } finally {
      await pool.end();
    }
    const r = await call(app, 'GET', '/audit-chain', USER.fserra);
    expect(r.status).toBe(200);
    const a = r.body.chains.find((c: any) => c.table === 'audit_events');
    expect(a).toMatchObject({ headAlg: 'sha384' });
    expect(a.headHash).toMatch(/^[0-9a-f]{96}$/);
    expect(r.body.newEntriesAlg).toBe('sha256');
    expect(r.body.algorithmNote).toMatch(/sha256/);
    const { runVerify } = await import('../src/audit/chain-cli.js');
    for (const c of await runVerify(TEST_DB, { tenant: 'all' })) expect(c.ok, JSON.stringify(c)).toBe(true);
    const [mine] = await runVerify(TEST_DB, { tenant: TENANT.alfa, table: 'audit_events' });
    expect(mine.algorithms?.sha384).toBe(1);
    expect(mine.algorithms?.sha256).toBeGreaterThan(10);
  });

  it('ML-DSA disponibile davvero in questo Node (prova, non memoria)', async () => {
    const { pqSignSupport } = await import('../src/audit/head-signature.js');
    expect(pqSignSupport('ml-dsa-65'), `${process.version} OpenSSL ${process.versions.openssl}`).toEqual({ ok: true, reason: null });
  });

  it('firma valida; documento alterato, chiave sbagliata, riga firmata manomessa → non valida', async () => {
    const { generateHeadKeys, writeKeyFile } = await import('../src/audit/head-signature.js');
    const { runSignedHead, runSignedVerify } = await import('../src/audit/chain-cli.js');
    const k = generateHeadKeys('ml-dsa-65');
    const privFile = path.join(keyDir, 'testa.key.pem');
    await writeKeyFile(path.join(keyDir, 'testa.pub.pem'), k.publicPem);
    await writeKeyFile(privFile, k.privatePem);
    // mai sopra un file esistente
    await expect(writeKeyFile(privFile, 'altro')).rejects.toThrow(/EEXIST/);
    const signed = await runSignedHead(TEST_DB, TENANT.alfa, fs.readFileSync(privFile, 'utf8'));
    expect(signed).toMatchObject({ format: 'agh-chain-head-signed/1', signature: { alg: 'ml-dsa-65', keyId: k.keyId } });
    expect(JSON.parse(signed.payload)).toMatchObject({ format: 'agh-chain-head/1', tenantId: TENANT.alfa });
    // nessuna chiave privata nel documento firmato
    expect(JSON.stringify(signed)).not.toMatch(/PRIVATE KEY/);
    const ok = await runSignedVerify(TEST_DB, signed, k.publicPem);
    expect(ok, JSON.stringify(ok)).toMatchObject({ ok: true, signature: { ok: true, alg: 'ml-dsa-65' } });
    expect(ok.chains.every((c) => c.matches && c.chainOk)).toBe(true);
    // dopo nuove voci la testa firmata resta valida (nulla prima è cambiato)
    await admin.query(`insert into audit_events (tenant_id, actor_name, action, entity_type, summary) values ($1, 'Sistema', 'prova.evento', 'tenant', 'Evento dopo la firma')`, [TENANT.alfa]);
    expect((await runSignedVerify(TEST_DB, signed, k.publicPem)).ok).toBe(true);
    // documento alterato (un'impronta cambiata nel testo firmato)
    const altered = { ...signed, payload: signed.payload.replace(/"hash":"([0-9a-f])/, (_m, c: string) => `"hash":"${c === 'a' ? 'b' : 'a'}`) };
    expect(altered.payload).not.toBe(signed.payload);
    expect(await runSignedVerify(TEST_DB, altered, k.publicPem)).toMatchObject({ ok: false, signature: { ok: false } });
    // chiave diversa
    const other = generateHeadKeys('ml-dsa-65');
    const wrong = await runSignedVerify(TEST_DB, signed, other.publicPem);
    expect(wrong).toMatchObject({ ok: false, signature: { ok: false } });
    expect(wrong.signature.reason).toMatch(/altra chiave/);
    // la riga firmata manomessa nel database: firma valida, ma la catena non corrisponde più
    const doc = JSON.parse(signed.payload);
    const seq = doc.chains.find((c: any) => c.table === 'audit_events').chainSeq;
    const c = await admin.connect();
    try {
      await c.query('begin');
      await c.query('alter table audit_events disable trigger audit_events_no_update');
      await c.query(`update audit_events set summary = summary || ' (alterato)' where tenant_id = $1 and chain_seq = $2`, [TENANT.alfa, seq]);
      await c.query('alter table audit_events enable trigger audit_events_no_update');
      await c.query('commit');
    } finally {
      c.release();
    }
    const after = await runSignedVerify(TEST_DB, signed, k.publicPem);
    expect(after.signature.ok).toBe(true);
    expect(after.ok).toBe(false);
    expect(after.chains.find((x) => x.table === 'audit_events')).toMatchObject({ chainOk: false });
  });

  it('firma spenta senza chiave; chiavi dentro il progetto rifiutate; chiave non ML-DSA rifiutata', async () => {
    const { runSignedHead } = await import('../src/audit/chain-cli.js');
    const { writeKeyFile, signHead, PROJECT_ROOT, insideProject, signingKeyFromEnv } = await import('../src/audit/head-signature.js');
    await expect(runSignedHead(TEST_DB, TENANT.alfa, null)).rejects.toThrow(/Firma spenta/);
    expect(signingKeyFromEnv({} as NodeJS.ProcessEnv)).toBeNull();
    expect(insideProject(path.join(PROJECT_ROOT, 'backend', 'chiave.pem'))).toBe(true);
    expect(insideProject(path.join(keyDir, 'x.pem'))).toBe(false);
    // il controllo avviene prima di scrivere: nessun file creato
    await expect(writeKeyFile(path.join(PROJECT_ROOT, 'backend', 'agh-prova-chiave-0044.pem'), 'x')).rejects.toThrow(/dentro il progetto/);
    expect(fs.existsSync(path.join(PROJECT_ROOT, 'backend', 'agh-prova-chiave-0044.pem'))).toBe(false);
    expect(() => signingKeyFromEnv({ AUDIT_HEAD_SIGNING_KEY: path.join(PROJECT_ROOT, 'backend', 'qualcosa.pem') } as NodeJS.ProcessEnv)).toThrow(/dentro il progetto/);
    const ed = crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(() => signHead({ a: 1 }, ed)).toThrow(/ML-DSA/);
  });
});

describe('lunghezze dei segreti, confronto a tempo costante, parametri', () => {
  it('token casuali di 256 bit; CSRF di 256 bit; confronto a tempo costante', async () => {
    const { randomToken, csrfTokenFor, safeEqual } = await import('../src/auth/crypto.js');
    expect(Buffer.from(randomToken(), 'base64url').length).toBe(32);
    expect(Buffer.from(csrfTokenFor(randomToken()), 'base64url').length).toBe(32);
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    // le chiamate che creano segreti usano 32 byte (sessioni, sfide, collegamenti, comando dell'amministratore)
    const src = (f: string) => fs.readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    for (const f of ['auth/service.ts', 'auth/create-admin.ts']) {
      for (const m of src(f).matchAll(/randomToken\((\d*)\)/g)) expect(m[1] === '' ? 32 : Number(m[1]), f).toBeGreaterThanOrEqual(32);
    }
  });

  it('AUDIT_CHAIN_HASH: valori ammessi, errore sugli altri; parametri passati in rassegna', async () => {
    const { parseChainHash, CHAIN_HASH_ALGS } = await import('../src/audit/hash-alg.js');
    expect(parseChainHash(undefined)).toBe('sha256');
    expect(parseChainHash(' SHA512 ')).toBe('sha512');
    expect(() => parseChainHash('md5')).toThrow(/AUDIT_CHAIN_HASH/);
    const { CONFIG_REVIEW, PROD_LIMITS, productionProblems, loadConfig } = await import('../src/config.js');
    for (const k of ['AUDIT_CHAIN_HASH', 'AUDIT_HEAD_SIGNING_KEY', 'AUDIT_HEAD_PUBLIC_KEY']) expect(CONFIG_REVIEW[k], k).toBeTruthy();
    expect([...PROD_LIMITS.auditChainHash]).toEqual([...CHAIN_HASH_ALGS]);
    expect([...PROD_LIMITS.auditHeadSignAlgs]).toEqual(['ml-dsa-44', 'ml-dsa-65', 'ml-dsa-87']);
    const cfg = loadConfig({ nodeEnv: 'test' });
    expect(productionProblems(cfg, { ...process.env, AUDIT_CHAIN_HASH: 'md5' }).join(' | ')).toContain('AUDIT_CHAIN_HASH');
    expect(productionProblems(cfg, { ...process.env, AUDIT_CHAIN_HASH: 'sha3-512' }).join(' | ')).not.toContain('AUDIT_CHAIN_HASH');
  });
});
