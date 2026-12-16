/**
 * Giro 38 — difetti del «Ricontrollo dei giri 36 e 37» (docs/sicurezza/06-verifica-owasp.md §0.6, sonde
 * `tests/.sec-env/r37/`). Ogni prova rifà lo scenario del revisore con le credenziali `agh_app` (o del proprietario) e
 * dimostra che ora non riesce più. Solo valori FINTI; posta: trasporto in memoria, nessuna connessione verso l'esterno.
 * - R37-1: il tipo della voce che copre deve corrispondere alla DIREZIONE del cambio registrato dal database; la frase
 *   della vista viene dai valori del database; una voce che contraddice il cambio è «da guardare»;
 * - R35-1 (caso residuo): l'autore della copertura deve essere la persona dichiarata (o nessuna da entrambe le parti);
 * - R37-2: la posta si cambia solo dal punto unico del database; la coda dei collegamenti non si riscrive; al cambio
 *   tutti i collegamenti non spediti si scartano; l'avviso lo mette il database, anche a chi risulta autore;
 * - R37-3: nel registro l'autore di `db.mail_settings_changed` è il database, la persona solo dichiarata;
 * - seme: nessun falso allarme sui dati dimostrativi; la voce del seme scritta da agh_app non copre niente.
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
import { TENANT } from '../src/seed/ids.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { MIGRATIONS_DIR } from '../src/db/migrate.js';
import { factClauses, loadSecurityItems } from '../src/audit/security-view.js';
import { setTenantMailForTests } from '../src/email/tenant-mail.js';
import { MemoryTransport } from '../src/email/transport.js';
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
  const [t] = await q(`insert into tenants (name, expected_ai_systems) values ($1, 3) returning id`, [`Giro 38 ${label} ${++seq}`]);
  return t.id;
}
type P = { id: string; email: string; name: string };
async function person(t: string, name: string, role: string, o: { admin?: boolean } = {}): Promise<P> {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${++seq}@giro38.example`;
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
/** Come il proprietario dello schema, in UNA transazione. */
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
const noTextProblems = (i: any) => {
  for (const f of ['sentence', 'meaning', 'todo']) expect(textProblems(i[f]), `${i.technical.kind}.${f}: ${i[f]}`).toEqual([]);
};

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

/* ------------------------------------------------------------------ seme dimostrativo */

describe('seme dimostrativo: nessun falso allarme, nessuna via per nascondere', () => {
  it('seme nuovo: Alfa e Beta senza «cambiati direttamente nel database»; due voci normali «dati dimostrativi»', async () => {
    for (const T of [TENANT.alfa, TENANT.beta]) {
      const items = await view(T);
      const db = items.filter((i) => /^db\.(role_or_admin|access_state)_changed$/.test(i.technical.kind));
      expect(db, JSON.stringify(db.map((i) => i.sentence))).toEqual([]);
      const seed = of(items, null, 'seed.demo_loaded');
      expect(seed).toHaveLength(2);
      for (const s of seed) {
        expect(s).toMatchObject({ attention: false, group: 'roles' });
        noTextProblems(s);
      }
      // i cambi ci sono, nel registro, scritti dal database per il proprietario
      const n = (await q(`select count(*)::int as n from audit_events where tenant_id = $1 and action = 'db.role_or_admin_changed'`, [T]))[0].n;
      expect(n).toBeGreaterThanOrEqual(4);
    }
  });

  it('agh_app scrive a mano la voce del seme nella transazione di un cambio: il cambio resta da guardare, la voce pure', async () => {
    const T = await tenant('seme-finto');
    const g = await person(T, 'Gino Promosso Seme', 'procurement');
    await asAppTx(T, [
      sql`select set_config('app.role_change', 'on', true)`,
      sql`update auth_accounts set is_admin = true where user_id = ${g.id}::uuid`,
      sql`insert into audit_events (tenant_id, actor_name, auth_method, action, entity_type, entity_id, summary) values (${T}::uuid, 'Sistema', 'cli', 'seed.demo_loaded', 'tenant', ${T}::uuid, 'finto')`,
    ]);
    const items = await view(T);
    expect(of(items, g.name, 'db.role_or_admin_changed')).toMatchObject([{ attention: true }]);
    const s = of(items, null, 'seed.demo_loaded');
    expect(s).toMatchObject([{ attention: true }]);
    expect(s[0].sentence).toMatch(/credenziali dell’applicazione/);
  });

  it('il proprietario fuori dal comando di seme (nessuna voce nella transazione): resta da guardare', async () => {
    const T = await tenant('seme-proprietario');
    const h = await person(T, 'Ugo Senza Seme', 'procurement');
    await asOwnerTx(T, [[`update auth_accounts set is_admin = true where user_id = $1`, [h.id]]]);
    expect(of(await view(T), h.name, 'db.role_or_admin_changed')).toMatchObject([{ attention: true }]);
  });
});

/* ------------------------------------------------------------------ R37-1 */

describe('R37-1: il tipo della copertura deve corrispondere alla direzione del cambio', () => {
  it('C5a/C5b/C5c del revisore: «Ruolo tolto» su CAIO, amministrazione data e riattivazione → cambio da guardare e voce «che non corrisponde»', async () => {
    const T = await tenant('c5');
    const franco = await person(T, 'Franco Serra', 'access_admin', { admin: true });
    const chiara = await person(T, 'Chiara Bassi', 'procurement');
    const davide = await person(T, 'Davide Ruggiero', 'procurement');
    const elena = await person(T, 'Elena Marchi', 'procurement');
    const decl = sql`select set_config('app.role_change', 'on', true), set_config('app.access_change', 'on', true), set_config('app.user_id', ${franco.id}, true)`;
    await asAppTx(T, [decl, sql`update users set role = 'caio'::user_role where id = ${chiara.id}::uuid`,
      cover(T, 'role.revoked', chiara, { actor: franco, before: { role: 'procurement', isAdmin: false }, after: { role: 'caio', isAdmin: false } })]);
    await asAppTx(T, [decl, sql`update auth_accounts set is_admin = true where user_id = ${davide.id}::uuid`,
      cover(T, 'role.revoked', davide, { actor: franco, before: { role: 'procurement', isAdmin: false }, after: { role: 'procurement', isAdmin: true } })]);
    await asAppTx(T, [decl, sql`update users set active = false where id = ${elena.id}::uuid`, cover(T, 'auth.user_disabled', elena, { actor: franco })]);
    await asAppTx(T, [decl, sql`update users set active = true where id = ${elena.id}::uuid`,
      cover(T, 'role.revoked', elena, { actor: franco, before: { role: 'procurement', isAdmin: false }, after: { role: 'procurement', isAdmin: false, active: true } })]);
    const items = await view(T);
    expect(of(items, chiara.name, 'db.role_or_admin_changed')).toMatchObject([{ attention: true }]);
    expect(of(items, davide.name, 'db.role_or_admin_changed')).toMatchObject([{ attention: true }]);
    // la disattivazione (coperta in modo coerente) non c'è; la riattivazione sì, da guardare
    const el = of(items, elena.name, 'db.access_state_changed');
    expect(el).toHaveLength(1);
    expect(el[0]).toMatchObject({ attention: true });
    expect(el[0].technical.summary).toMatch(/persona attiva/);
    // nessuna voce dice più «Ruolo tolto»: le tre coperture sono da guardare e dicono che non corrispondono
    for (const p of [chiara, davide, elena]) {
      const rv = of(items, p.name, 'role.revoked');
      expect(rv, p.name).toHaveLength(1);
      expect(rv[0]).toMatchObject({ attention: true });
      expect(rv[0].sentence).toMatch(/non corrisponde al cambio registrato dal database/);
      expect(rv[0].sentence).not.toMatch(/Ruolo tolto/);
      noTextProblems(rv[0]);
    }
  });

  it('controprova: una nomina coerente (tipo, direzione, autore) copre il cambio e la frase viene dai valori del database', async () => {
    const T = await tenant('coerente');
    const franco = await person(T, 'Franco Coerente', 'access_admin', { admin: true });
    const c = await person(T, 'Carla Promossa', 'procurement');
    await asAppTx(T, [
      sql`select set_config('app.role_change', 'on', true), set_config('app.user_id', ${franco.id}, true)`,
      sql`update users set role = 'caio'::user_role where id = ${c.id}::uuid`,
      // la voce dice «procurement → caio» come il database; la frase NON usa il nome dell'evento ma i valori del database
      cover(T, 'role.appointed', c, { actor: franco, before: { role: 'procurement', isAdmin: false }, after: { role: 'caio', isAdmin: false } }),
    ]);
    const items = await view(T);
    expect(of(items, c.name, 'db.role_or_admin_changed')).toEqual([]);
    const ap = of(items, c.name, 'role.appointed');
    expect(ap).toMatchObject([{ attention: false }]);
    expect(ap[0].sentence).toBe('Nomina registrata per Carla Promossa: ruolo da Acquisti a CAIO.');
    noTextProblems(ap[0]);
  });

  it('dalla piattaforma: nomina, revoca, amministrazione, disattivazione e riattivazione restano coperte, frasi dai valori', async () => {
    const T = await tenant('api');
    const a = await person(T, 'Ada Amministra', 'access_admin', { admin: true });
    const o = await person(T, 'Omar Ordinario', 'procurement');
    await person(T, 'Cesare Altro Caio', 'caio'); // un altro CAIO: Omar può tornare ad Acquisti
    const s = await login(a.email);
    await fresh(a.id);
    expect((await req('POST', `/users/${o.id}/disable`, { ...s, body: {} })).status).toBe(204);
    expect((await req('POST', `/users/${o.id}/enable`, { ...s, body: {} })).status).toBe(204);
    const ro = await req('POST', `/users/${o.id}/role`, { ...s, body: { role: 'caio', rationale: 'Motivazione di prova sufficientemente lunga per la nomina.' } });
    expect(ro.status, ro.raw).toBe(200);
    const ad = await req('POST', `/users/${o.id}/admin`, { ...s, body: { admin: true, rationale: 'Motivazione di prova sufficientemente lunga per la nomina.' } });
    expect(ad.status, ad.raw).toBe(200);
    const back = await req('POST', `/users/${o.id}/role`, { ...s, body: { role: 'procurement', rationale: 'Motivazione di prova sufficientemente lunga per la revoca.' } });
    expect(back.status, back.raw).toBe(200);
    // creazione diretta di una persona con ruolo di governo (governo rigoroso spento): prima era «da guardare»
    const cr = await req('POST', '/users', { ...s, body: { name: 'Nuova Compliance', email: `nuova.compliance.${++seq}@giro38.example`, role: 'compliance' } });
    expect(cr.status, cr.raw).toBe(201);
    // il database ha registrato tutti i cambi, con la persona che li ha fatti
    const db = await q(`select after from audit_events where tenant_id = $1 and entity_id = $2 and action like 'db.%'`, [T, o.id]);
    expect(db.length).toBeGreaterThanOrEqual(6);
    expect(db.every((x: any) => x.after.declaredActorId === a.id)).toBe(true);
    const items = await view(T);
    // le persone di partenza le crea il proprietario nel test (fuori dal punto unico): contano solo Omar e la persona nuova
    const ours = items.filter((i) => i.personName === o.name || i.personName === 'Nuova Compliance');
    expect(ours.filter((i) => i.technical.kind.startsWith('db.')), JSON.stringify(ours.filter((i) => i.technical.kind.startsWith('db.')).map((i) => i.technical.summary))).toEqual([]);
    expect(ours.filter((i) => i.attention && i.technical.kind !== 'role.ping_pong')).toEqual([]);
    const mine = items.filter((i) => i.personName === o.name);
    const sentences = mine.map((i) => i.sentence);
    expect(sentences).toContain('Accesso di Omar Ordinario disattivato.');
    expect(sentences).toContain('Accesso di Omar Ordinario riattivato.');
    expect(sentences).toContain('Nomina registrata per Omar Ordinario: ruolo da Acquisti a CAIO.');
    expect(sentences).toContain('Nomina registrata per Omar Ordinario: amministrazione degli accessi data.');
    expect(sentences).toContain('Revoca registrata per Omar Ordinario: ruolo da CAIO ad Acquisti.');
    for (const i of items) noTextProblems(i);
  });

  it('R35-1, caso residuo: senza autore dichiarato la copertura a nome di qualcuno non copre; nessuno da entrambe le parti sì', async () => {
    const T = await tenant('autore');
    const laura = await person(T, 'Laura Firma', 'access_admin', { admin: true });
    const paolo = await person(T, 'Paolo Greco', 'procurement');
    const pia = await person(T, 'Pia Sistema', 'procurement');
    await asAppTx(T, [sql`select set_config('app.access_change', 'on', true)`, sql`update users set active = false where id = ${paolo.id}::uuid`, cover(T, 'auth.user_disabled', paolo, { actor: laura })]);
    await asAppTx(T, [sql`select set_config('app.access_change', 'on', true)`, sql`update users set active = false where id = ${pia.id}::uuid`, cover(T, 'auth.user_disabled', pia)]);
    const items = await view(T);
    expect(of(items, paolo.name, 'db.access_state_changed')).toMatchObject([{ attention: true }]);
    // «Sistema» da entrambe le parti: copre (resta visibile la voce, che non porta il nome di nessuno)
    expect(of(items, pia.name, 'db.access_state_changed')).toEqual([]);
    expect(of(items, pia.name, 'auth.user_disabled')).toMatchObject([{ attention: false, sentence: 'Accesso di Pia Sistema disattivato.' }]);
  });

  it('le frasi dai valori del database: niente indirizzi e-mail, ruoli con il loro nome', () => {
    expect(factClauses([{ action: 'db.role_or_admin_changed', before: { role: 'procurement' }, after: { role: 'caio' } }])).toEqual(['ruolo da Acquisti a CAIO']);
    expect(factClauses([{ action: 'db.access_state_changed', before: { active: false }, after: { active: true } }], true)).toEqual(['accesso attivato']);
    expect(factClauses([
      { action: 'db.access_state_changed', before: { disabled: false }, after: { disabled: true } },
      { action: 'db.access_state_changed', before: { active: true }, after: { active: false } },
    ])).toEqual(['accesso disattivato']);
    expect(factClauses([{ action: 'db.mail_settings_changed', before: null, after: { enabled: true, host: 'smtp.x.example', port: 587, from: 'a@b.example' } }])).toEqual(['server smtp.x.example:587']);
  });
});

/* ------------------------------------------------------------------ R37-2, R37-3 */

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
const mailRow = (T: string) => q(`select port, host, username, db_version::text as v, updated_by from tenant_mail_settings where tenant_id = $1`, [T]).then((r) => r[0]);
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
const callWrite = (host: string, port: number) => sql`select * from agh_mail_settings_write(true, ${host}, ${port}::integer, 'starttls', null, ${MAIL_A.from}, null, 'none', null, null, null)`;

describe('R37-2: la posta si cambia solo dal punto unico del database; la coda non si riscrive', () => {
  it('scenario del revisore (p37-mail2): sottrarre il collegamento allo scarto, cambiare la posta a nome di Franco, rimetterlo → non riesce', async () => {
    const { T, franco, S } = await orgWithMail('r372');
    const sara = await person(T, 'Sara In Coda', 'system_owner');
    await fresh(franco.id);
    expect((await req('POST', `/users/${sara.id}/invite`, S)).body.deliveredTo).toBe('email');
    const [queued] = await outbox(T, sara.id);
    expect(queued).toMatchObject({ status: 'pending', sealed: true });
    // (1) params.via cambiato: rifiutato
    await expect(asAppTx(T, [sql`update email_outbox set params = params || '{"via":"r38"}' where id = ${queued.id}::uuid`])).rejects.toThrow(/non si riscrive/);
    // (2) cambio diretto della posta, dichiarato a nome di Franco: rifiutato (agh_app non scrive più la tabella)
    await expect(
      asAppTx(T, [sql`select set_config('app.user_id', ${franco.id}, true), set_config('app.mail_change', 'on', true)`, sql`update tenant_mail_settings set port = 2525 where tenant_id = ${T}::uuid`]),
    ).rejects.toThrow(/permission denied/);
    await expect(asAppTx(T, [sql`insert into tenant_mail_settings (tenant_id, enabled) values (${T}::uuid, false) on conflict do nothing`])).rejects.toThrow(/permission denied/);
    // l'unica strada è il punto unico: scarta il collegamento (qualunque canale) e annulla il suo segreto
    await asAppTx(T, [sql`select set_config('app.user_id', ${franco.id}, true)`, callWrite('smtp.server-attaccante.example', 2525)]);
    const after = await outbox(T, sara.id);
    expect(after[0]).toMatchObject({ status: 'skipped', sealed: false });
    // (3) la riga non torna in coda, né con l'impronta nuova
    const v = (await mailRow(T)).v;
    await expect(asAppTx(T, [sql`update email_outbox set status = 'pending' where id = ${queued.id}::uuid`])).rejects.toThrow(/non torna in coda/);
    await expect(asAppTx(T, [sql`update email_outbox set params = params || jsonb_build_object('mailStamp', ${v}::text) where id = ${queued.id}::uuid`])).rejects.toThrow(/non si riscrive/);
    await expect(asAppTx(T, [sql`update email_outbox set secret_enc = 'x' where id = ${queued.id}::uuid`])).rejects.toThrow(/si può solo cancellare/);
    expect(await sendLinks(T)).toHaveLength(0);
    // il collegamento non spedito non vale più (va rigenerato)
    const tok = await q(`select count(*)::int as n from auth_tokens where user_id = $1 and used_at is null and revoked_at is null`, [sara.id]);
    expect(tok[0].n).toBe(0);
    // (d) l'avviso l'ha messo il database a tutti gli amministratori e alla CAIO, COMPRESO Franco
    const notes = await q(`select user_id, title, body, urgent from notifications where tenant_id = $1 and event = 'mail.settings_changed' and dedupe_key = $2`, [T, `mail-change:${v}`]);
    expect(notes.map((n: any) => n.user_id)).toContain(franco.id);
    expect(notes.length).toBe(2);
    expect(notes[0].body).toMatch(/a nome di Franco r372/);
    expect(notes[0].body).toMatch(/smtp\.server-attaccante\.example/);
  });

  it('lo scarto riguarda TUTTI i collegamenti non spediti, anche quelli per la posta del server', async () => {
    const { T, franco, S } = await orgWithMail('tutti');
    const u = await person(T, 'Ugo Server', 'system_owner');
    // riga «per la posta del server» scritta dal proprietario (la prova non ha la posta del server)
    await q(`insert into email_outbox (tenant_id, user_id, kind, event, urgent, security, params, secret_enc, next_attempt_at)
             values ($1, $2, 'access_link', 'auth.invite_link', true, true, '{"via":"server","purpose":"invite"}', 'x', now() + interval '1 year')`, [T, u.id]);
    await fresh(franco.id);
    expect((await req('PUT', '/mail-settings', { ...S, body: { ...MAIL_A, port: 465, security: 'tls' } })).status).toBe(200);
    expect((await outbox(T, u.id))[0]).toMatchObject({ status: 'skipped', sealed: false });
    const [ev] = await q(`select after from audit_events where tenant_id = $1 and action = 'mail.settings_set' order by chain_seq desc limit 1`, [T]);
    expect(ev.after.accessLinksDropped).toBe(1);
  });

  it('il punto unico rifiuta chi non amministra, chi è di un’altra organizzazione e la password salvata verso un altro server', async () => {
    const { T, franco } = await orgWithMail('rifiuti');
    const laura = await person(T, 'Laura Non Admin', 'compliance');
    const other = await tenant('altra');
    const anna = await person(other, 'Anna Altrove', 'access_admin', { admin: true });
    for (const who of [laura.id, anna.id, 'non-un-uuid']) {
      await expect(asAppTx(T, [sql`select set_config('app.user_id', ${who}, true)`, callWrite('smtp.altro.example', 587)])).rejects.toThrow(/amministratore degli accessi|manca la persona/);
    }
    await expect(asAppTx(T, [sql`select * from agh_mail_settings_write(true, 'smtp.altro.example', 587, 'starttls', null, 'a@b.example', null, 'none', null, null, null)`])).rejects.toThrow(/manca la persona/);
    // password salvata: solo verso lo stesso server, porta e utente
    await asOwnerTx(T, [[`update tenant_mail_settings set username = 'avvisi', secret_ciphertext = $2, secret_nonce = $3 where tenant_id = $1`, [T, Buffer.alloc(32, 1), Buffer.alloc(12, 2)]]]);
    await expect(
      asAppTx(T, [sql`select set_config('app.user_id', ${franco.id}, true)`, sql`select * from agh_mail_settings_write(true, 'smtp.attaccante.example', 587, 'starttls', 'avvisi', 'a@b.example', null, 'keep', null, null, null)`]),
    ).rejects.toThrow(/stesso server/);
    expect((await mailRow(T)).host).toBe(MAIL_A.host);
  });

  it('(c)+(d) cambio fatto fuori dal punto unico (ora solo il proprietario): sempre da guardare, anche con una copertura coerente; avviso urgente', async () => {
    const { T, franco } = await orgWithMail('fuori');
    await asOwnerTx(T, [
      [`select set_config('app.user_id', $1, true), set_config('app.mail_change', 'on', true)`, [franco.id]],
      [`update tenant_mail_settings set port = 2525 where tenant_id = $1`, [T]],
      [`insert into audit_events (tenant_id, actor_id, actor_name, action, entity_type, entity_id, summary, after) values ($1, $2, $3, 'mail.settings_set', 'tenant', $1, 'copertura', $4::jsonb)`,
        [T, franco.id, 'Franco fuori', JSON.stringify({ ...MAIL_A, port: 2525, passwordSet: false })]],
    ]);
    const row = await mailRow(T);
    expect(row.updated_by).toBeNull();
    const db = of(await view(T), null, 'db.mail_settings_changed');
    expect(db).toMatchObject([{ attention: true, sentence: 'Posta in uscita cambiata direttamente nel database, fuori dalla piattaforma.' }]);
    const notes = await q(`select user_id, urgent, title from notifications where tenant_id = $1 and dedupe_key = $2`, [T, `mail-change:${row.v}`]);
    expect(notes.length).toBe(2);
    expect(notes.every((n: any) => n.urgent && /direttamente nel database/.test(n.title))).toBe(true);
  });

  it('il punto unico chiamato da agh_app senza la voce della piattaforma: da guardare; con una voce incoerente anche lei', async () => {
    const { T, franco } = await orgWithMail('senza-voce');
    await asAppTx(T, [sql`select set_config('app.user_id', ${franco.id}, true)`, callWrite('smtp.solo-funzione.example', 587)]);
    const items = await view(T);
    const db = of(items, null, 'db.mail_settings_changed');
    expect(db).toMatchObject([{ attention: true }]);
    expect(db[0].sentence).toMatch(/funzione del database/);
    noTextProblems(db[0]);
  });

  it('dalla piattaforma: nessuna voce da guardare, la frase viene dal database, l’e-mail dell’avviso parte, la prova non cambia niente', async () => {
    const { T, franco, S, caio } = await orgWithMail('api');
    const items = await view(T);
    expect(of(items, null, 'db.mail_settings_changed')).toEqual([]);
    const set = of(items, null, 'mail.settings_set');
    expect(set).toMatchObject([{ attention: false }]);
    expect(set[0].sentence).toBe(`Franco api ha impostato o cambiato la posta in uscita dell’organizzazione: server ${MAIL_A.host}:587.`);
    // avviso alla CAIO e a Franco, messo dal database; l'e-mail della CAIO in coda
    const v = (await mailRow(T)).v;
    const notes = await q(`select n.user_id, n.delivery_status from notifications n where n.tenant_id = $1 and n.dedupe_key = $2`, [T, `mail-change:${v}`]);
    expect(notes.map((n: any) => n.user_id).sort()).toEqual([franco.id, caio.id].sort());
    expect((await q(`select count(*)::int as n from email_outbox where tenant_id = $1 and user_id = $2 and kind = 'notification' and event = 'mail.settings_changed'`, [T, caio.id]))[0].n).toBe(1);
    // la prova (esito: colonne concesse ad agh_app) non cambia versione, persona né registro
    setTenantMailForTests({ factory: () => Object.assign(new MemoryTransport(), { send: async () => {} }) });
    try {
      await fresh(franco.id);
      expect((await req('POST', '/mail-settings/test', { ...S, body: {} })).body.ok).toBe(true);
    } finally {
      setTenantMailForTests({ factory: null });
    }
    const row = await mailRow(T);
    expect(row.v).toBe(v);
    expect(row.updated_by).toBe(franco.id);
    // togliere dalla piattaforma
    await fresh(franco.id);
    expect((await req('DELETE', '/mail-settings', S)).status).toBe(200);
    const items2 = await view(T);
    expect(of(items2, null, 'db.mail_settings_changed')).toEqual([]);
    expect(of(items2, null, 'mail.settings_removed')).toMatchObject([{ attention: false, sentence: 'Franco api ha tolto la posta in uscita dell’organizzazione.' }]);
    for (const i of items2) noTextProblems(i);
  });

  it('R37-3: autore del cambio nel registro = il database; la persona solo dichiarata, mai «verificata»', async () => {
    const { T, franco } = await orgWithMail('r373');
    await asAppTx(T, [sql`select set_config('app.user_id', ${franco.id}, true)`, callWrite('smtp.dichiarato.example', 587)]);
    const [ev] = await q(`select actor_id, actor_name, summary, after from audit_events where tenant_id = $1 and action = 'db.mail_settings_changed' order by chain_seq desc limit 1`, [T]);
    expect(ev.actor_id).toBeNull();
    expect(ev.actor_name).toBe('Database (agh_app)');
    expect(ev.after).toMatchObject({ declaredActorId: franco.id, actorIsAdmin: true, actorVerified: false, viaMailFunction: true });
    expect(ev.summary).toMatch(/persona dichiarata dall'applicazione, non verificabile dal database/);
  });

  it('la coda: il giro d’invio funziona come prima; il proprietario resta libero; le altre righe non sono toccate', async () => {
    const { T, franco, S } = await orgWithMail('giro');
    const w = await person(T, 'Walter Regolare', 'system_owner');
    await fresh(franco.id);
    await req('POST', `/users/${w.id}/invite`, S);
    expect(await sendLinks(T)).toEqual([{ host: MAIL_A.host, port: 587 }]);
    const [row] = await outbox(T, w.id);
    expect(row.status).toBe('sent');
    // gli avvisi normali si aggiornano come prima (es. la lettura)
    await asAppTx(T, [sql`update email_outbox set attempts = attempts where tenant_id = ${T}::uuid and kind = 'notification'`]);
    // il proprietario (prove, conversioni) può
    await q(`update email_outbox set params = params || '{"prova":"proprietario"}' where id = $1`, [row.id]);
  });
});

/* ------------------------------------------------------------------ aggiornamento */

describe('la 0069 si applica a un database già alla 0068 con una posta salvata e funzionante', () => {
  it('versione, persona e password restano; un collegamento già in coda resta valido', async () => {
    const { T, franco, S } = await orgWithMail('aggiornamento');
    const z = await person(T, 'Zeno In Coda', 'system_owner');
    await fresh(franco.id);
    await req('POST', `/users/${z.id}/invite`, S);
    const before = await mailRow(T);
    const mig = fs.readFileSync(path.join(MIGRATIONS_DIR, '0069_giro38_mail_single_point.sql'), 'utf8');
    const m68 = fs.readFileSync(path.join(MIGRATIONS_DIR, '0068_giro37_mail_settings_version.sql'), 'utf8');
    const c = await admin.connect();
    try {
      await c.query('begin');
      // stato «0068»: niente oggetti della 0069, diritti di prima, trigger della 0068
      await c.query('drop trigger email_outbox_access_guard on email_outbox');
      await c.query('drop function agh_outbox_access_guard()');
      await c.query('drop function agh_mail_settings_write(boolean, text, integer, text, text, text, text, text, bytea, bytea, smallint)');
      await c.query('drop table agh_release_marks');
      await c.query('grant insert, update on tenant_mail_settings to agh_app');
      const fn68 = m68.split('--> statement-breakpoint').find((s) => /CREATE OR REPLACE FUNCTION agh_mail_settings_guard/.test(s))!;
      await c.query(fn68);
      for (const stmt of mig.split('--> statement-breakpoint')) if (stmt.trim()) await c.query(stmt);
      await c.query(`select set_config('app.tenant_id', $1, true)`, [T]);
      const [r] = (await c.query(`select db_version::text as v, updated_by from tenant_mail_settings where tenant_id = $1`, [T])).rows;
      expect(r).toEqual({ v: before.v, updated_by: franco.id });
      const [o] = (await c.query(`select status, params->>'mailStamp' as stamp from email_outbox where tenant_id = $1 and user_id = $2 and kind = 'access_link'`, [T, z.id])).rows;
      expect(o).toEqual({ status: 'pending', stamp: before.v });
      const priv = (await c.query(`select has_table_privilege('agh_app', 'tenant_mail_settings', 'UPDATE') as u, has_table_privilege('agh_app', 'tenant_mail_settings', 'INSERT') as i,
        has_column_privilege('agh_app', 'tenant_mail_settings', 'last_test_ok', 'UPDATE') as t, has_function_privilege('agh_app', 'agh_mail_settings_write(boolean, text, integer, text, text, text, text, text, bytea, bytea, smallint)', 'EXECUTE') as f`)).rows[0];
      expect(priv).toEqual({ u: false, i: false, t: true, f: true });
      // e l'applicazione di nuovo, sopra sé stessa, non cambia niente
      for (const stmt of mig.split('--> statement-breakpoint')) if (stmt.trim()) await c.query(stmt);
    } finally {
      await c.query('rollback');
      c.release();
    }
    // fuori dalla prova (annullata): il collegamento parte davvero, senza riconfigurare la posta
    expect(await sendLinks(T)).toEqual([{ host: MAIL_A.host, port: 587 }]);
  });
});
