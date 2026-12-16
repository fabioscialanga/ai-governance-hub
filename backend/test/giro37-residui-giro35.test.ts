/**
 * Giro 37 — difetti del «Ricontrollo del giro 35» (docs/sicurezza/06-verifica-owasp.md §0, sonde `tests/.sec-env/r35/`).
 * Ogni prova rifà lo scenario del revisore e dimostra che ora non riesce più. Solo valori FINTI; nessuna connessione
 * verso l'esterno (posta: trasporto in memoria).
 * - R35-1: la copertura di un `db.*` vale solo se racconta lo STESSO cambio (persona, direzione, ruolo, valore) e copre
 *   un solo cambio; vale anche per il comando da riga di comando del giro 36;
 * - R35-2: con le credenziali `agh_app` il server di posta non si cambia più «in silenzio»: versione scritta dal
 *   database, collegamenti in coda scartati, `db.mail_settings_changed` nel registro e «da guardare» nella vista;
 * - R35-3: gli invii veri non riportano più il dettaglio di rete (coda, job_item_failures, GET /jobs/failures,
 *   vista, registro): solo i 5 esiti generici; il dettaglio va al log del server.
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, USER } from './helpers.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { resetAndSeed } from '../src/seed/run.js';
import { setReferenceDate } from '../src/util/dates.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { MIGRATIONS_DIR } from '../src/db/migrate.js';
import { loadSecurityItems, matchOneToOne } from '../src/audit/security-view.js';
import { publicJobMessage, publicSendError, setTenantMailForTests } from '../src/email/tenant-mail.js';
import { MemoryTransport, SendError } from '../src/email/transport.js';
import { emailOff } from '../src/email/config.js';
import { emailRuntime } from '../src/email/outbox.js';
import { runEmailJob } from '../src/email/worker.js';
import { textProblems } from '../src/text/glossary.js';

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
let HASH = '';
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;

type Res = { status: number; body: any; raw: string; setCookie: string[] };
type Sess = { cookie: string; csrf: string };
async function req(method: string, url: string, o: { cookie?: string | null; csrf?: string | null; body?: unknown } = {}): Promise<Res> {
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
  const sc = r.headers['set-cookie'];
  return { status: r.statusCode, body, raw: r.body, setCookie: (Array.isArray(sc) ? sc : sc ? [sc] : []).map(String) };
}
async function login(email: string): Promise<Sess> {
  await q('delete from auth_throttle');
  const r = await req('POST', '/auth/login', { body: { email, password: DEMO_PASSWORD } });
  let done = r;
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    done = await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } });
  }
  const line = done.setCookie.find((x) => /agh_session=/.test(x));
  expect(line, `accesso di ${email}: ${done.raw}`).toBeTruthy();
  const cookie = line!.split(';')[0];
  return { cookie, csrf: (await req('GET', '/auth/session', { cookie })).body.csrfToken as string };
}
const fresh = (userId: string) => q(`update auth_sessions set reauthenticated_at = now() where user_id = $1 and revoked_at is null`, [userId]);

let seq = 0;
async function tenant(label: string): Promise<string> {
  const [t] = await q(`insert into tenants (name, expected_ai_systems) values ($1, 3) returning id`, [`Giro 37 ${label} ${++seq}`]);
  return t.id;
}
type P = { id: string; email: string; name: string };
async function person(t: string, name: string, role: string, o: { admin?: boolean } = {}): Promise<P> {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${++seq}@giro37.example`;
  const [u] = await q(`insert into users (tenant_id, name, email, role, active) values ($1, $2, $3, $4::user_role, true) returning id`, [t, name, email, role]);
  await q(`insert into auth_accounts (user_id, tenant_id, email_normalized, password_hash, password_changed_at, is_admin) values ($1, $2, $3, $4, now(), $5)`, [u.id, t, email, HASH, !!o.admin]);
  return { id: u.id, email, name };
}
/** Come il server (credenziali applicative `agh_app`), in UNA transazione dentro l'organizzazione. */
const asAppTx = (t: string, stmts: ReturnType<typeof sql>[]) =>
  withTenant(appDb.db, t, async (tx) => {
    for (const s of stmts) await tx.execute(s);
  }).catch((e: any) => {
    throw new Error(`${e?.cause?.message ?? e?.message ?? e}`);
  });
/** Come il proprietario dello schema (seed, comandi da riga di comando), in UNA transazione. */
async function asOwnerTx(t: string, stmts: [string, unknown[]?][]) {
  const c = await admin.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('app.tenant_id', $1, true)`, [t]);
    for (const [s, p] of stmts) await c.query(s, p ?? []);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
const FROM = new Date('2020-01-01T00:00:00Z');
const view = (t: string) => withTenant(appDb.db, t, (tx) => loadSecurityItems(tx, t, FROM)).then((r) => r.items);
const of = (items: any[], name: string | null, kind: string) => items.filter((i) => i.technical.kind === kind && (name === null || i.personName === name));
const cover = (t: string, action: string, who: P, o: { actor?: P; before?: unknown; after?: unknown } = {}) =>
  sql`insert into audit_events (tenant_id, actor_id, actor_name, action, entity_type, entity_id, summary, before, after)
      values (${t}::uuid, ${o.actor?.id ?? null}::uuid, ${o.actor?.name ?? 'Sistema'}, ${action}, 'user', ${who.id}::uuid, 'copertura scritta a mano',
              ${o.before === undefined ? null : JSON.stringify(o.before)}::jsonb, ${o.after === undefined ? null : JSON.stringify(o.after)}::jsonb)`;

const MAIL_A = { host: 'smtp.ente-franco-finto.example', port: 587, security: 'starttls', username: null, password: null, from: 'avvisi@ente-finto.example', replyTo: null };
const isLink = (m: { text?: string }) => /\/password\/imposta\//.test(m.text ?? '');

beforeAll(async () => {
  setReferenceDate('2026-11-30');
  await resetAndSeed(TEST_ADMIN_DB, TEST_STORAGE);
  app = await buildApp(loadConfig({ nodeEnv: 'test', authMode: 'demo', databaseUrl: TEST_DB, storageDir: TEST_STORAGE, logLevel: 'silent', referenceDate: '2026-11-30', rateLimitMax: 100_000 }));
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  appDb = createDb(TEST_DB);
  HASH = (await q(`select password_hash from auth_accounts where user_id = $1`, [USER.fserra]))[0].password_hash;
}, 240_000);
afterAll(async () => {
  setTenantMailForTests({ factory: null, resolver: null });
  await appDb?.pool.end();
  await admin?.end();
  await app?.close();
});
beforeEach(async () => {
  await q('delete from auth_throttle');
});

/* ------------------------------------------------------------------ R35-1 */

describe('R35-1: la copertura deve raccontare lo stesso cambio, e ne copre uno solo', () => {
  it('caso C4 del revisore: Marco disattivato, copertura «riattivato» a nome di Franco → il db.* resta, da guardare', async () => {
    const T = await tenant('c4');
    const franco = await person(T, 'Franco Serra', 'access_admin', { admin: true });
    const marco = await person(T, 'Marco Rinaldi', 'procurement');
    await asAppTx(T, [
      sql`select set_config('app.access_change', 'on', true), set_config('app.user_id', ${franco.id}, true)`,
      sql`update users set active = false where id = ${marco.id}::uuid`,
      cover(T, 'auth.user_enabled', marco, { actor: franco }),
    ]);
    const items = await view(T);
    const db = of(items, marco.name, 'db.access_state_changed');
    expect(db).toMatchObject([{ attention: true }]);
    expect(db[0].meaning).toMatch(/dichiarato di passare dalla piattaforma/);
    // la copertura falsa resta visibile (dice «riattivato»), ma non nasconde più niente
    expect(of(items, marco.name, 'auth.user_enabled')).toHaveLength(1);
  });

  it('caso C2: disattivata e riattivata con UNA sola copertura → il cambio non coperto resta, da guardare', async () => {
    const T = await tenant('c2');
    const giulia = await person(T, 'Giulia Moretti', 'procurement');
    await asAppTx(T, [
      sql`select set_config('app.access_change', 'on', true)`,
      sql`update users set active = false where id = ${giulia.id}::uuid`,
      sql`update users set active = true where id = ${giulia.id}::uuid`,
      cover(T, 'auth.user_disabled', giulia),
    ]);
    const db = of(await view(T), giulia.name, 'db.access_state_changed');
    expect(db).toHaveLength(1);
    expect(db[0]).toMatchObject({ attention: true });
    expect(db[0].technical.summary).toMatch(/persona attiva/);
  });

  it('due disattivazioni nella stessa transazione e una copertura: una resta (uno a uno)', async () => {
    const T = await tenant('due');
    const d = await person(T, 'Dario Doppio', 'procurement');
    await asAppTx(T, [
      sql`select set_config('app.access_change', 'on', true)`,
      sql`update users set active = false where id = ${d.id}::uuid`,
      sql`update users set active = true where id = ${d.id}::uuid`,
      sql`update users set active = false where id = ${d.id}::uuid`,
      cover(T, 'auth.user_disabled', d),
      cover(T, 'auth.user_enabled', d),
    ]);
    expect(of(await view(T), d.name, 'db.access_state_changed')).toMatchObject([{ attention: true }]);
  });

  it('controprova: una copertura coerente (stessa persona, stessa direzione) continua a nascondere il doppione', async () => {
    const T = await tenant('coerente');
    const s = await person(T, 'Sergio Vero', 'procurement');
    await asAppTx(T, [
      sql`select set_config('app.access_change', 'on', true)`,
      sql`update auth_accounts set disabled_at = now() where user_id = ${s.id}::uuid`,
      sql`update users set active = false where id = ${s.id}::uuid`,
      cover(T, 'auth.user_disabled', s),
    ]);
    const items = await view(T);
    // un'unica disattivazione della piattaforma tocca account e persona: copre entrambi (un valore ciascuno)
    expect(of(items, s.name, 'db.access_state_changed')).toEqual([]);
    expect(of(items, s.name, 'auth.user_disabled')).toHaveLength(1);
  });

  it('autore dichiarato diverso da quello della copertura: il db.* resta', async () => {
    const T = await tenant('autore');
    const a = await person(T, 'Anna Vera', 'access_admin', { admin: true });
    const f = await person(T, 'Franco Falso', 'access_admin', { admin: true });
    const x = await person(T, 'Xavier Spento', 'procurement');
    await asAppTx(T, [
      sql`select set_config('app.access_change', 'on', true), set_config('app.user_id', ${a.id}, true)`,
      sql`update users set active = false where id = ${x.id}::uuid`,
      cover(T, 'auth.user_disabled', x, { actor: f }),
    ]);
    expect(of(await view(T), x.name, 'db.access_state_changed')).toMatchObject([{ attention: true }]);
  });

  it('ruolo: copertura con un ruolo diverso, o una copertura per due cambi → resta da guardare', async () => {
    const T = await tenant('ruolo');
    const m = await person(T, 'Mario Spostato', 'procurement');
    const n = await person(T, 'Nadia Andata Ritorno', 'procurement');
    await asAppTx(T, [
      sql`select set_config('app.role_change', 'on', true)`,
      sql`update users set role = 'system_owner'::user_role where id = ${m.id}::uuid`,
      cover(T, 'user.role_changed', m, { before: { role: 'procurement' }, after: { role: 'caio' } }),
    ]);
    await asAppTx(T, [
      sql`select set_config('app.role_change', 'on', true)`,
      sql`update users set role = 'system_owner'::user_role where id = ${n.id}::uuid`,
      sql`update users set role = 'procurement'::user_role where id = ${n.id}::uuid`,
      cover(T, 'user.role_changed', n, { before: { role: 'procurement' }, after: { role: 'system_owner' } }),
    ]);
    const items = await view(T);
    expect(of(items, m.name, 'db.role_or_admin_changed')).toMatchObject([{ attention: true }]);
    const nn = of(items, n.name, 'db.role_or_admin_changed');
    expect(nn).toHaveLength(1);
    expect(nn[0].technical.summary).toMatch(/ruolo da system_owner a procurement/);
  });

  it('amministrazione: copertura che dice «tolta» per un’amministrazione data → resta da guardare', async () => {
    const T = await tenant('admin');
    const g = await person(T, 'Gino Promosso', 'procurement');
    await asAppTx(T, [
      sql`select set_config('app.role_change', 'on', true)`,
      sql`update auth_accounts set is_admin = true where user_id = ${g.id}::uuid`,
      cover(T, 'role.revoked', g, { before: { role: 'procurement', isAdmin: true }, after: { role: 'procurement', isAdmin: false } }),
    ]);
    expect(of(await view(T), g.name, 'db.role_or_admin_changed')).toMatchObject([{ attention: true }]);
  });

  it('giro 36: una voce del comando da riga di comando non copre più di un cambio per valore, né un cambio incoerente', async () => {
    const T = await tenant('console');
    const o = await person(T, 'Ottavio Altalena', 'procurement');
    const p = await person(T, 'Paola Senza Ammin', 'procurement');
    // il proprietario dà, toglie e ridà l'amministrazione con una sola voce del comando
    await asOwnerTx(T, [
      [`update auth_accounts set is_admin = true where user_id = $1`, [o.id]],
      [`update auth_accounts set is_admin = false where user_id = $1`, [o.id]],
      [`update auth_accounts set is_admin = true where user_id = $1`, [o.id]],
      [`insert into audit_events (tenant_id, actor_name, auth_method, action, entity_type, entity_id, summary, after) values ($1, 'Sistema', 'cli', 'auth.admin_bootstrapped', 'user', $2, 'Amministratore degli accessi ripristinato da riga di comando, con il comando di recupero', '{"accessAdmin":true}'::jsonb)`, [T, o.id]],
    ]);
    // voce del comando «senza amministrazione» mentre l'amministrazione viene data
    await asOwnerTx(T, [
      [`update auth_accounts set is_admin = true where user_id = $1`, [p.id]],
      [`insert into audit_events (tenant_id, actor_name, auth_method, action, entity_type, entity_id, summary, after) values ($1, 'Sistema', 'cli', 'auth.admin_bootstrapped', 'user', $2, 'Persona impostata da riga di comando', '{"accessAdmin":false}'::jsonb)`, [T, p.id]],
    ]);
    const items = await view(T);
    const oo = of(items, o.name, 'db.role_or_admin_changed');
    expect(oo).toHaveLength(2);
    expect(oo.every((i) => i.attention)).toBe(true);
    expect(of(items, p.name, 'db.role_or_admin_changed')).toMatchObject([{ attention: true }]);
  });

  it('abbinamento uno a uno: un cambio coperto da un evento che serve anche a un altro si sposta (cammino aumentante)', () => {
    const m = matchOneToOne([
      { id: 'a', cands: ['x', 'y'] },
      { id: 'b', cands: ['x'] },
      { id: 'c', cands: ['x'] },
    ]);
    expect(m.get('a')).toBe('y');
    expect(m.get('b')).toBe('x');
    expect(m.has('c')).toBe(false);
  });
});

/* ------------------------------------------------------------------ R35-2 */

async function orgWithMail(label: string) {
  const T = await tenant(label);
  const franco = await person(T, `Franco ${label}`, 'access_admin', { admin: true });
  const caio = await person(T, `Carla Caio ${label}`, 'caio');
  const S = await login(franco.email);
  await fresh(franco.id);
  const r = await req('PUT', '/mail-settings', { ...S, body: MAIL_A });
  expect(r.status, r.raw).toBe(200);
  return { T, franco, S, caio };
}
const outbox = (T: string, userId: string) =>
  q(`select id, status, params, last_error, secret_enc is not null as sealed from email_outbox where tenant_id = $1 and user_id = $2 and kind = 'access_link' order by created_at`, [T, userId]);
const mailRow = (T: string) => q(`select port, username, db_version::text as v, updated_by, updated_at from tenant_mail_settings where tenant_id = $1`, [T]).then((r) => r[0]);
async function sendLinks(T: string) {
  const sent: { host: string; port: number }[] = [];
  setTenantMailForTests({ factory: (r) => Object.assign(new MemoryTransport(), { send: async (m: any) => { if (isLink(m)) sent.push({ host: r.host, port: r.port }); } }) });
  try {
    await runEmailJob(appDb.db, null, emailOff(), emailRuntime()!.key, { tenantId: T, at: new Date(Date.now() + 60_000), onError: (_t, e) => console.error(e) });
  } finally {
    setTenantMailForTests({ factory: null });
  }
  return sent;
}

describe('R35-2: con agh_app la posta non si cambia più in silenzio', () => {
  it('scenario p35c T6: porta e utente cambiati senza toccare l’impronta → collegamento scartato, versione nuova, voce «da guardare», niente spedito', async () => {
    const { T, franco, S } = await orgWithMail('t6');
    const sara = await person(T, 'Sara In Coda', 'system_owner');
    await fresh(franco.id);
    expect((await req('POST', `/users/${sara.id}/invite`, S)).body.deliveredTo).toBe('email');
    const [queued] = await outbox(T, sara.id);
    expect(queued.status).toBe('pending');
    const before = await mailRow(T);
    expect(queued.params.mailStamp).toBe(before.v);
    // attacco del revisore: solo le colonne d'instradamento, impronta e persona lasciate come sono.
    // Giro 38 (0069): agh_app non scrive più la tabella; la stessa scrittura diretta la può fare solo il proprietario
    await expect(asAppTx(T, [sql`update tenant_mail_settings set port = 2525, username = null, secret_ciphertext = null, secret_nonce = null where tenant_id = ${T}::uuid`])).rejects.toThrow(/permission denied/);
    await asOwnerTx(T, [[`update tenant_mail_settings set port = 2525, username = null, secret_ciphertext = null, secret_nonce = null where tenant_id = $1`, [T]]]);
    const after = await mailRow(T);
    expect(after.port).toBe(2525);
    expect(BigInt(after.v)).toBeGreaterThan(BigInt(before.v));
    expect(new Date(after.updated_at).getTime()).toBeGreaterThan(new Date(before.updated_at).getTime());
    // nessuno che amministri ha dichiarato il cambio: chi l'ha scelta non c'è più
    expect(after.updated_by).toBeNull();
    // (b) scartato nella stessa transazione
    expect((await outbox(T, sara.id))[0]).toMatchObject({ status: 'skipped', sealed: false });
    // (c) nel registro, scritto dal database
    const [ev] = await q(`select actor_id, summary, after from audit_events where tenant_id = $1 and action = 'db.mail_settings_changed' order by chain_seq desc limit 1`, [T]);
    expect(ev.after).toMatchObject({ port: 2525, viaMailPoint: false, accessLinksDropped: 1, chosenBy: null, actorVerified: false });
    expect(ev.actor_id).toBeNull();
    expect(ev.summary).toMatch(/fuori dal punto unico/);
    expect(await sendLinks(T)).toHaveLength(0);
    // vista: «Posta in uscita cambiata direttamente nel database», da guardare
    const items = await view(T);
    const db = of(items, null, 'db.mail_settings_changed');
    expect(db).toMatchObject([{ attention: true, group: 'credentials', sentence: 'Posta in uscita cambiata direttamente nel database, fuori dalla piattaforma.' }]);
    for (const f of ['sentence', 'meaning', 'todo']) expect(textProblems(db[0][f]), `${f}: ${db[0][f]}`).toEqual([]);
    expect(db[0].link).toEqual({ label: 'Apri Posta in uscita', href: '/configurazione/posta' });
    // e finché qualcuno che amministra non la salva di nuovo, i collegamenti non passano da lì
    await fresh(franco.id);
    const again = await req('POST', `/users/${sara.id}/invite`, S);
    expect(again.body.deliveredTo, again.raw).not.toBe('email');
    expect(typeof again.body.link).toBe('string');
    expect((await req('GET', '/mail-settings', S)).body.accessLinksSource).toBe('none');
  });

  it('anche dichiarando il punto unico, a nome di Franco, con una copertura incoerente: collegamento scartato e voce da guardare', async () => {
    const { T, franco, S } = await orgWithMail('dichiarato');
    const v = await person(T, 'Vera In Coda', 'system_owner');
    await fresh(franco.id);
    await req('POST', `/users/${v.id}/invite`, S);
    // giro 38 (0069): con agh_app l'unica strada è il punto unico del database, a nome di Franco
    await asAppTx(T, [
      sql`select set_config('app.mail_change', 'on', true), set_config('app.user_id', ${franco.id}, true)`,
      sql`select * from agh_mail_settings_write(true, 'smtp.server-attaccante.example', 587, 'starttls', null, ${MAIL_A.from}, null, 'none', null, null, null)`,
      sql`insert into audit_events (tenant_id, actor_id, actor_name, action, entity_type, entity_id, summary, after) values (${T}::uuid, ${franco.id}::uuid, ${franco.name}, 'mail.settings_set', 'tenant', ${T}::uuid, 'copertura',
        ${JSON.stringify({ ...MAIL_A, passwordSet: false })}::jsonb)`,
    ]);
    expect((await outbox(T, v.id))[0].status).toBe('skipped');
    const db = of(await view(T), null, 'db.mail_settings_changed');
    expect(db).toMatchObject([{ attention: true }]);
    expect(db[0].meaning).toMatch(/dichiarato di passare dalla piattaforma/);
    expect(await sendLinks(T)).toHaveLength(0);
  });

  it('agh_app non sceglie la versione né la sequenza', async () => {
    const { T } = await orgWithMail('versione');
    const before = await mailRow(T);
    // giro 38 (0069): agh_app non scrive più la tabella; il proprietario sì, ma la versione la sceglie comunque il trigger
    await expect(asAppTx(T, [sql`update tenant_mail_settings set db_version = 1 where tenant_id = ${T}::uuid`])).rejects.toThrow(/permission denied/);
    await asOwnerTx(T, [[`update tenant_mail_settings set db_version = 1 where tenant_id = $1`, [T]]]);
    expect((await mailRow(T)).v).toBe(before.v);
    await expect(asAppTx(T, [sql`select setval('tenant_mail_settings_version_seq', 1)`])).rejects.toThrow(/permission denied/);
    await expect(asAppTx(T, [sql`select nextval('tenant_mail_settings_version_seq')`])).rejects.toThrow(/permission denied/);
  });

  it('dalla piattaforma tutto come prima: impronta = versione, nessuna voce db.* nella vista, la prova non cambia la versione', async () => {
    const { T, franco, S } = await orgWithMail('api');
    const u = await person(T, 'Ugo Regolare', 'system_owner');
    await fresh(franco.id);
    await req('POST', `/users/${u.id}/invite`, S);
    const row = await mailRow(T);
    expect(row.updated_by).toBe(franco.id);
    expect((await outbox(T, u.id))[0].params).toMatchObject({ via: 'organization', mailBy: franco.id, mailStamp: row.v });
    // una prova (aggiorna solo l'esito) non cambia la versione: il collegamento parte
    setTenantMailForTests({ factory: () => Object.assign(new MemoryTransport(), { send: async () => {} }) });
    try {
      await fresh(franco.id);
      expect((await req('POST', '/mail-settings/test', { ...S, body: {} })).body.ok).toBe(true);
    } finally {
      setTenantMailForTests({ factory: null });
    }
    expect((await mailRow(T)).v).toBe(row.v);
    expect(await sendLinks(T)).toEqual([{ host: MAIL_A.host, port: 587 }]);
    // cambio dalla piattaforma: il conteggio dei collegamenti scartati resta nel registro della piattaforma
    const w = await person(T, 'Walter Regolare', 'system_owner');
    await fresh(franco.id);
    await req('POST', `/users/${w.id}/invite`, S);
    await fresh(franco.id);
    expect((await req('PUT', '/mail-settings', { ...S, body: { ...MAIL_A, port: 465, security: 'tls' } })).status).toBe(200);
    const [ev] = await q(`select after from audit_events where tenant_id = $1 and action = 'mail.settings_set' order by chain_seq desc limit 1`, [T]);
    expect(ev.after.accessLinksDropped).toBe(1);
    const [dbev] = await q(`select after from audit_events where tenant_id = $1 and action = 'db.mail_settings_changed' order by chain_seq desc limit 1`, [T]);
    // giro 38 (R37-3): la persona è solo dichiarata (`actorIsAdmin`); «verificata» il database non lo può dire
    expect(dbev.after).toMatchObject({ viaMailPoint: true, actorVerified: false, actorIsAdmin: true, declaredActorId: franco.id, chosenBy: franco.id, port: 465 });
    await fresh(franco.id);
    expect((await req('DELETE', '/mail-settings', S)).status).toBe(200);
    const items = await view(T);
    expect(of(items, null, 'db.mail_settings_changed')).toEqual([]);
    const set = of(items, null, 'mail.settings_set');
    expect(set.length).toBe(2);
    expect(set.every((i) => i.attention === false)).toBe(true);
    expect(of(items, null, 'mail.settings_removed')).toMatchObject([{ attention: false }]);
    for (const i of [...set, ...of(items, null, 'mail.settings_removed')]) for (const f of ['sentence', 'meaning', 'todo']) expect(textProblems(i[f]), `${f}: ${i[f]}`).toEqual([]);
  });

  it('la 0068 si applica a un database già alla 0067 con una posta impostata', async () => {
    const T = await tenant('aggiornamento');
    const f = await person(T, 'Franco Aggiornamento', 'access_admin', { admin: true });
    const mig = fs.readFileSync(path.join(MIGRATIONS_DIR, '0068_giro37_mail_settings_version.sql'), 'utf8');
    const c = await admin.connect();
    try {
      await c.query('begin');
      // stato «0067»: niente trigger, niente colonna, niente sequenza; una riga già salvata
      await c.query('drop trigger tenant_mail_settings_guard on tenant_mail_settings');
      await c.query('drop function agh_mail_settings_guard()');
      await c.query('alter table tenant_mail_settings drop column db_version');
      await c.query('drop sequence tenant_mail_settings_version_seq');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [T]);
      await c.query(`insert into tenant_mail_settings (tenant_id, enabled, host, port, security, from_address, updated_by) values ($1, true, 'smtp.vecchio.example', 587, 'starttls', 'avvisi@vecchio.example', $2)`, [T, f.id]);
      for (const stmt of mig.split('--> statement-breakpoint')) if (stmt.trim()) await c.query(stmt);
      await c.query(`select set_config('app.tenant_id', $1, true)`, [T]);
      const [r] = (await c.query(`select db_version::text as v, updated_by from tenant_mail_settings where tenant_id = $1`, [T])).rows;
      expect(BigInt(r.v)).toBeGreaterThanOrEqual(1000n);
      expect(r.updated_by).toBe(f.id);
      await c.query(`update tenant_mail_settings set port = 2525 where tenant_id = $1`, [T]);
      const [r2] = (await c.query(`select db_version::text as v from tenant_mail_settings where tenant_id = $1`, [T])).rows;
      expect(BigInt(r2.v)).toBeGreaterThan(BigInt(r.v));
      expect((await c.query(`select count(*)::int as n from audit_events where tenant_id = $1 and action = 'db.mail_settings_changed'`, [T])).rows[0].n).toBe(1);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});

/* ------------------------------------------------------------------ R35-3 */

describe('R35-3: il dettaglio di rete degli invii falliti non arriva più all’amministratore', () => {
  it('scenario p35b side: nome inesistente e indirizzo interno → coda, job_item_failures, GET /jobs/failures, vista e registro solo con l’esito generico', async () => {
    const { T, franco, caio } = await orgWithMail('dettaglio');
    const S = await login(caio.email);
    const details: { code: string; message: string }[] = [];
    const runWith = async (err: SendError, at: Date) => {
      setTenantMailForTests({ factory: () => Object.assign(new MemoryTransport(), { send: async () => { throw err; } }) });
      try {
        await runEmailJob(appDb.db, null, emailOff(), emailRuntime()!.key, { tenantId: T, at, onError: (_t, e) => console.error(e), onSendError: (_t, _id, d) => details.push(d) });
      } finally {
        setTenantMailForTests({ factory: null });
      }
    };
    // l'avviso del salvataggio (alla CAIO) è in coda per la posta dell'organizzazione
    const [row] = await q(`select id from email_outbox where tenant_id = $1 and kind = 'notification' and status = 'pending' order by created_at limit 1`, [T]);
    expect(row).toBeTruthy();
    await runWith(new SendError('EDNS', 'nome del server SMTP non risolto'), new Date(Date.now() + 60_000));
    // poi il nome porta alla rete interna (errore «permanente»: non chiude più la riga al primo tentativo)
    await runWith(new SendError('EADDRNOTALLOWED', 'il server di posta ha un indirizzo interno non ammesso su questa installazione', true), new Date(Date.now() + 10 * 60_000));
    const [o] = await q(`select status, attempts, last_error from email_outbox where id = $1`, [row.id]);
    expect(o).toMatchObject({ status: 'pending', attempts: 2, last_error: '[ECONNECTION] server di posta non raggiungibile' });
    const [f] = await q(`select message from job_item_failures where tenant_id = $1 and job = 'email.send' and entity_id = $2`, [T, row.id]);
    expect(f.message).toBe('[ECONNECTION] server di posta non raggiungibile');
    // il dettaglio solo al log del server
    // giro 38: l'avviso del cambio va anche a chi l'ha fatto, quindi le righe in coda sono più d'una
    expect([...new Set(details.map((d) => d.code))]).toEqual(['EDNS', 'EADDRNOTALLOWED']);
    // GET /jobs/failures e la vista
    const jf = await req('GET', '/jobs/failures', S);
    expect(jf.status, jf.raw).toBe(200);
    expect(jf.raw).not.toMatch(/EDNS|EADDRNOTALLOWED|interno|risolto/);
    expect(jf.body.items.find((i: any) => i.entityId === row.id).message).toBe('[ECONNECTION] server di posta non raggiungibile');
    // dopo 5 tentativi: email.failed con l'esito generico
    await q(`update email_outbox set attempts = 4 where id = $1`, [row.id]);
    await runWith(new SendError('EDNS', 'nome del server SMTP non risolto'), new Date(Date.now() + 120 * 60_000));
    const [ev] = await q(`select summary, after from audit_events where tenant_id = $1 and action = 'email.failed' and after->>'outboxId' = $2`, [T, row.id]);
    expect(ev.summary).toBe('E-mail non inviata dopo 5 tentativi: [ECONNECTION] server di posta non raggiungibile');
    expect(ev.after.message).toBe('[ECONNECTION] server di posta non raggiungibile');
    const reg = await q(`select summary, after::text as a from audit_events where tenant_id = $1 and action in ('email.failed', 'job.item_failed')`, [T]);
    expect(reg.length).toBeGreaterThan(0);
    for (const r of reg) expect(`${r.summary} ${r.a}`).not.toMatch(/EDNS|EADDRNOTALLOWED|interno|risolto/);
    const items = await withTenant(appDb.db, T, (tx) => loadSecurityItems(tx, T, FROM)).then((r) => r.items);
    expect(JSON.stringify(items.filter((i) => i.group === 'jobs'))).not.toMatch(/EDNS|EADDRNOTALLOWED|interno|risolto/);
    expect(franco.id).toBeTruthy();
  });

  it('righe scritte prima del giro 37 con il dettaglio: GET /jobs/failures le mostra con l’esito generico', async () => {
    const { T, caio } = await orgWithMail('vecchie');
    const S = await login(caio.email);
    await q(`insert into job_item_failures (tenant_id, item_key, job, entity_type, entity_id, category, message, first_failed_at, last_failed_at, consecutive)
             values ($1, 'email.send|email|vecchia', 'email.send', 'email', 'vecchia', 'notification', '[EDNS] nome del server SMTP non risolto', now(), now(), 1)`, [T]);
    const jf = await req('GET', '/jobs/failures', S);
    expect(jf.status, jf.raw).toBe(200);
    expect(jf.raw).not.toMatch(/EDNS|risolto/);
    expect(jf.body.items.find((i: any) => i.entityId === 'vecchia').message).toBe('[ECONNECTION] server di posta non raggiungibile');
  });

  it('gli stessi 5 esiti della prova (ESEND detto «invio non riuscito»)', () => {
    for (const c of ['EDNS', 'EADDRNOTALLOWED', 'ECONNECTION', 'ESOCKET', 'ETIMEDOUT', 'ENOTRANSPORT'].slice(0, 5)) {
      expect(publicSendError(new SendError(c, 'dettaglio'))).toEqual({ code: 'ECONNECTION', message: 'server di posta non raggiungibile' });
    }
    expect(publicSendError(new SendError('EAUTH', 'x')).code).toBe('EAUTH');
    expect(publicSendError(new SendError('ETLS', 'x')).code).toBe('ETLS');
    expect(publicSendError(new SendError('EENVELOPE', 'x')).code).toBe('EENVELOPE');
    expect(publicSendError(new SendError('ENOTRANSPORT', 'posta del server non disponibile'))).toEqual({ code: 'ESEND', message: 'invio non riuscito' });
    expect(publicSendError(new Error('qualunque'))).toEqual({ code: 'ESEND', message: 'invio non riuscito' });
    expect(publicJobMessage('deadlines.tasks', 'testo del giro')).toBe('testo del giro');
  });
});
