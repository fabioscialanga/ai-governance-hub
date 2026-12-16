/**
 * Giro 32 — R31-1 (docs/sicurezza/06-verifica-owasp.md §0): la sola variabile di sessione (`app.access_change`,
 * `app.role_change`) non nasconde più un cambio dalla vista «Sicurezza degli accessi». Un evento `db.*` dichiarato dal
 * punto unico si nasconde solo se nella STESSA transazione (scritta dal database) c'è l'evento della piattaforma
 * corrispondente; altrimenti compare «da guardare». I cambi fatti dalle API restano nascosti come prima.
 * Anche l'inserimento di un account già disattivato con le credenziali applicative lascia l'evento.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { freshApp, TEST_ADMIN_DB, TEST_DB, USER } from './helpers.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { textProblems } from '../src/text/glossary.js';

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
let HASH = '';
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;

type Res = { status: number; body: any; headers: Record<string, any>; raw: string };
type Sess = { cookie: string; csrf: string };
async function req(method: string, url: string, o: { cookie?: string | null; csrf?: string; body?: unknown } = {}): Promise<Res> {
  const headers: Record<string, string> = {};
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers['x-csrf-token'] = o.csrf;
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  const r = await app.inject({ method: method as any, url: `/api/v1${url}`, headers, payload: o.body !== undefined ? JSON.stringify(o.body) : undefined });
  let body: any = null;
  try {
    body = r.body ? JSON.parse(r.body) : null;
  } catch {
    body = r.body;
  }
  return { status: r.statusCode, body, headers: r.headers, raw: r.body };
}
const cookieOf = (r: Res) => {
  const sc = r.headers['set-cookie'];
  const line = (Array.isArray(sc) ? sc : sc ? [sc] : []).map(String).find((x) => /agh_session=/.test(x));
  return line ? line.split(';')[0] : null;
};
async function login(email: string, password = DEMO_PASSWORD): Promise<Sess> {
  await q('delete from auth_throttle');
  await q(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where email_normalized = $1`, [email]);
  const r = await req('POST', '/auth/login', { body: { email, password } });
  let c: string | null = null;
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    c = cookieOf(await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } }));
  } else if (r.status === 200 && r.body?.status === 'ok') c = cookieOf(r);
  expect(c, `accesso di ${email}: ${r.raw}`).toBeTruthy();
  return { cookie: c!, csrf: (await req('GET', '/auth/session', { cookie: c })).body.csrfToken as string };
}

let seq = 0;
async function tenant(label: string, strict: boolean): Promise<string> {
  const [t] = await q(`insert into tenants (name, expected_ai_systems, strict_access_governance) values ($1, 3, $2) returning id`, [`Modo 32 ${label} ${++seq}`, strict]);
  return t.id;
}
type P = { id: string; email: string; name: string };
async function person(t: string, name: string, role: string, o: { admin?: boolean; account?: boolean } = {}): Promise<P> {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${seq}.${Math.random().toString(36).slice(2, 6)}@modo32.example`;
  const [u] = await q(`insert into users (tenant_id, name, email, role) values ($1, $2, $3, $4::user_role) returning id`, [t, name, email, role]);
  if (o.account !== false) {
    await q(
      `insert into auth_accounts (user_id, tenant_id, email_normalized, password_hash, password_changed_at, is_admin) values ($1, $2, $3, $4, now(), $5)`,
      [u.id, t, email, HASH, !!o.admin],
    );
  }
  return { id: u.id, email, name };
}
/** Come il server (credenziali applicative `agh_app`), in UNA transazione dentro l'organizzazione. */
const asAppTx = (t: string, stmts: ReturnType<typeof sql>[]) =>
  withTenant(appDb.db, t, async (tx) => {
    for (const s of stmts) await tx.execute(s);
  }).catch((e: any) => {
    throw new Error(`${e?.cause?.message ?? e?.message ?? e}`);
  });
const view = async (s: Sess) => {
  const r = await req('GET', '/security-events?group=roles&period=30d&limit=100', s);
  expect(r.status, r.raw).toBe(200);
  return r.body.items as any[];
};
const dbItems = (items: any[], name: string, kind: string) => items.filter((i) => i.technical.kind === kind && i.personName === name);

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  appDb = createDb(TEST_DB);
  HASH = (await q(`select password_hash from auth_accounts where user_id = $1`, [USER.fserra]))[0].password_hash;
}, 240_000);
afterAll(async () => {
  await appDb?.pool.end();
  await admin?.end();
  await app?.close();
});

describe('R31-1: la variabile di sessione da sola non nasconde il cambio', () => {
  it('disattivazione lampo «travestita» (app.access_change dichiarata a mano): compare da guardare', async () => {
    const t = await tenant('lampo', true);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const g = await person(t, 'Giulia Travestita', 'board');
    await asAppTx(t, [
      sql`select set_config('app.access_change', 'on', true), set_config('app.user_id', ${a.id}, true)`,
      sql`update users set active = false where id = ${g.id}::uuid`,
      sql`update users set active = true where id = ${g.id}::uuid`,
    ]);
    const e = await q(`select db_txid, after from audit_events where tenant_id = $1 and action = 'db.access_state_changed' and entity_id = $2`, [t, g.id]);
    expect(e.length).toBe(2);
    expect(e.every((x: any) => x.after.viaAccessPoint === true && x.db_txid !== null)).toBe(true);
    const items = dbItems(await view(await login(a.email)), g.name, 'db.access_state_changed');
    expect(items.length).toBe(2);
    for (const i of items) {
      expect(i).toMatchObject({ group: 'roles', attention: true });
      expect(i.meaning).toMatch(/dichiarato di passare dalla piattaforma/);
      for (const f of ['sentence', 'meaning', 'todo']) expect(textProblems(i[f]), `${f}: ${i[f]}`).toEqual([]);
    }
  });

  it('ruolo e amministrazione cambiati con app.role_change dichiarata a mano: compaiono da guardare', async () => {
    const t = await tenant('ruolo', true);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const m = await person(t, 'Mario Spostato', 'procurement', { admin: true });
    await asAppTx(t, [
      sql`select set_config('app.role_change', 'on', true)`,
      sql`update users set role = 'system_owner'::user_role where id = ${m.id}::uuid`,
      sql`update auth_accounts set is_admin = false where user_id = ${m.id}::uuid`,
    ]);
    // (la creazione dell'account amministratore fatta dal test con il proprietario ne lascia un'altra, fuori dal punto unico)
    const items = dbItems(await view(await login(a.email)), m.name, 'db.role_or_admin_changed').filter((i) => /, dal punto unico del cambio di ruolo/.test(i.technical.summary));
    expect(items.length).toBe(2);
    expect(items.every((i) => i.attention === true)).toBe(true);
  });

  it('anche scrivere a mano l’evento della piattaforma in un’ALTRA transazione non basta', async () => {
    const t = await tenant('altra-tx', true);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const d = await person(t, 'Dora Disattivata', 'procurement');
    await asAppTx(t, [sql`select set_config('app.access_change', 'on', true)`, sql`update users set active = false where id = ${d.id}::uuid`]);
    await asAppTx(t, [sql`insert into audit_events (tenant_id, actor_name, action, entity_type, entity_id, summary) values (${t}::uuid, 'Sistema', 'auth.user_disabled', 'user', ${d.id}::uuid, 'Accesso disattivato')`]);
    const items = await view(await login(a.email));
    expect(dbItems(items, d.name, 'db.access_state_changed')).toMatchObject([{ attention: true }]);
  });

  it('db_txid e db_tx_started_at li scrive il database, qualunque valore arrivi', async () => {
    const t = await tenant('timbro', true);
    const x = await person(t, 'Xeno Prova', 'procurement');
    await asAppTx(t, [sql`insert into audit_events (tenant_id, actor_name, action, entity_type, entity_id, summary, db_txid, db_tx_started_at) values (${t}::uuid, 'Sistema', 'auth.user_enabled', 'user', ${x.id}::uuid, 'prova', 42, '2020-01-01T00:00:00Z')`]);
    const [e] = await q(`select db_txid::text as id, db_tx_started_at as at from audit_events where tenant_id = $1 and entity_id = $2 and action = 'auth.user_enabled'`, [t, x.id]);
    expect(e.id).not.toBe('42');
    expect(new Date(e.at).getUTCFullYear()).toBeGreaterThan(2020);
  });

  it('account inserito già disattivato con le credenziali applicative: evento db.access_state_changed, da guardare', async () => {
    const t = await tenant('inserito', true);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const n = await person(t, 'Nina Senza Account', 'board', { account: false });
    await asAppTx(t, [
      sql`select set_config('app.access_change', 'on', true)`,
      sql`insert into auth_accounts (user_id, tenant_id, email_normalized, disabled_at) values (${n.id}::uuid, ${t}::uuid, ${n.email}, now())`,
    ]);
    const [e] = await q(`select summary, after from audit_events where tenant_id = $1 and action = 'db.access_state_changed' and entity_id = $2`, [t, n.id]);
    expect(e.after).toMatchObject({ disabled: true, accountCreated: true, viaAccessPoint: true, dbUser: 'agh_app' });
    expect(e.summary).toMatch(/creato già disattivato/);
    expect(dbItems(await view(await login(a.email)), n.name, 'db.access_state_changed')).toMatchObject([{ attention: true }]);
  });
});

describe('i cambi fatti dalle API restano nascosti come prima', () => {
  it('disattivazione, riattivazione, ruolo e amministrazione dalla piattaforma: nessuna voce db.*, restano le voci della piattaforma', async () => {
    const t = await tenant('api', false);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const o = await person(t, 'Omar Ordinario', 'procurement');
    const s = await login(a.email);
    expect((await req('POST', `/users/${o.id}/disable`, { ...s, body: {} })).status).toBe(204);
    const en = await req('POST', `/users/${o.id}/enable`, { ...s, body: {} });
    expect(en.status, en.raw).toBe(204);
    const ro = await req('POST', `/users/${o.id}/role`, { ...s, body: { role: 'caio', rationale: 'Motivazione di prova sufficientemente lunga per la nomina.' } });
    expect(ro.status, ro.raw).toBe(200);
    const ad = await req('POST', `/users/${o.id}/admin`, { ...s, body: { admin: true, rationale: 'Motivazione di prova sufficientemente lunga per la nomina.' } });
    expect(ad.status, ad.raw).toBe(200);
    // il database li ha registrati tutti, dichiarati dal punto unico, nella transazione dell'evento della piattaforma
    const db = await q(`select action, after from audit_events where tenant_id = $1 and entity_id = $2 and action like 'db.%'`, [t, o.id]);
    expect(db.length).toBeGreaterThanOrEqual(5);
    expect(db.every((x: any) => (x.after.viaAccessPoint ?? x.after.viaRoleChange) === true)).toBe(true);
    const items = (await view(s)).filter((i) => i.personName === o.name);
    expect(items.filter((i) => i.technical.kind.startsWith('db.'))).toEqual([]);
    const kinds = items.map((i) => i.technical.kind);
    for (const k of ['auth.user_disabled', 'auth.user_enabled', 'role.appointed']) expect(kinds).toContain(k);
  });

  it('eventi scritti prima della 0062 (senza transazione registrata): regola di prima', async () => {
    const t = await tenant('vecchi', true);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const v = await person(t, 'Vera Vecchia', 'procurement');
    const w = await person(t, 'Walter Vecchio', 'procurement');
    // il proprietario dello schema simula righe di prima (trigger del timbro sospeso solo in questa transazione)
    const c = await admin.connect();
    try {
      await c.query('begin');
      await c.query('alter table audit_events disable trigger audit_events_tx_stamp');
      for (const [u, via] of [[v, true], [w, false]] as const) {
        await c.query(
          `insert into audit_events (tenant_id, actor_name, auth_method, action, entity_type, entity_id, summary, after) values ($1, 'Database (agh_app)', 'database', 'db.access_state_changed', 'user', $2, 'vecchio', $3)`,
          [t, u.id, JSON.stringify({ active: false, viaAccessPoint: via })],
        );
      }
      await c.query('alter table audit_events enable trigger audit_events_tx_stamp');
      await c.query('commit');
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
    expect((await q(`select count(*)::int as n from audit_events where tenant_id = $1 and db_txid is null`, [t]))[0].n).toBe(2);
    const items = await view(await login(a.email));
    expect(dbItems(items, v.name, 'db.access_state_changed')).toEqual([]);
    expect(dbItems(items, w.name, 'db.access_state_changed')).toMatchObject([{ attention: true }]);
  });
});
