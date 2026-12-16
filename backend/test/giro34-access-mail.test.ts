/**
 * Giro 34 — collegamenti d'accesso con la posta dell'ORGANIZZAZIONE e «password dimenticata» in autonomia.
 * Solo valori FINTI; nessuna connessione verso l'esterno (posta: trasporto in memoria).
 * - modalità PREDEFINITA (governo rigoroso spento): inviti e reimpostazioni partono anche dalla posta
 *   dell'organizzazione; il collegamento non torna a chi lo genera; consegna mai «pulita» (`email_unconfirmed`) e
 *   origine per chi ha scelto il server di posta; `accessLinksByEmail` lo dice;
 * - modalità RIGOROSA: niente collegamenti dalla posta dell'organizzazione (collegamento a chi lo genera come prima);
 *   accenderla scarta i collegamenti ancora in coda per quella posta; il giro d'invio non li spedisce; i codici
 *   d'attivazione mai dalla posta dell'organizzazione;
 * - «password dimenticata»: in modalità predefinita con la posta attiva la persona riceve un collegamento monouso, al più
 *   30 minuti, al più uno ogni 15 minuti; risposta identica per indirizzi esistenti e sconosciuti; in modalità rigorosa
 *   resta la sola conferma senza collegamento.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, USER } from './helpers.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { resetAndSeed } from '../src/seed/run.js';
import { setReferenceDate } from '../src/util/dates.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { createDb, type Db } from '../src/db/client.js';
import { setTenantMailForTests } from '../src/email/tenant-mail.js';
import { MemoryTransport } from '../src/email/transport.js';
import { emailOff } from '../src/email/config.js';
import { configureEmail, emailRuntime } from '../src/email/outbox.js';
import { runEmailJob } from '../src/email/worker.js';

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
  const [t] = await q(`insert into tenants (name, expected_ai_systems) values ($1, 3) returning id`, [`Giro 34 ${label} ${++seq}`]);
  return t.id;
}
type P = { id: string; email: string; name: string; t: string };
async function person(t: string, name: string, role: string, o: { admin?: boolean; confirmed?: boolean } = {}): Promise<P> {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${++seq}@giro34.example`;
  const [u] = await q(`insert into users (tenant_id, name, email, role, active) values ($1, $2, $3, $4::user_role, true) returning id`, [t, name, email, role]);
  await q(`insert into auth_accounts (user_id, tenant_id, email_normalized, password_hash, password_changed_at, is_admin, email_confirmed_at) values ($1, $2, $3, $4, now(), $5, $6)`, [
    u.id, t, email, HASH, !!o.admin, o.confirmed ? new Date() : null,
  ]);
  return { id: u.id, email, name, t };
}

const MAIL = { host: 'smtp.esempio-finto.example', port: 587, security: 'starttls', username: null, password: null, from: 'avvisi@ente-finto.example', replyTo: null };

/** Organizzazione con un amministratore che ha acceso la posta dell'organizzazione (server spento, come nei test). */
async function orgWithMail(label: string) {
  const T = await tenant(label);
  const adm = await person(T, `Ada ${label}`, 'access_admin', { admin: true });
  const S = await login(adm.email);
  await fresh(adm.id);
  expect((await req('PUT', '/mail-settings', { ...S, body: MAIL })).status).toBe(200);
  // giro 38: il database avvisa del cambio anche chi l'ha fatto; si spedisce subito, così le prove contano solo il resto
  const { sent } = await sendRound(T);
  expect(sent.map((m) => m.to)).toEqual([adm.email]);
  return { T, adm, S };
}

/** Giro d'invio con un trasporto in memoria al posto della posta dell'organizzazione. */
async function sendRound(T: string, offsetMs = 60_000) {
  const sent: { to: string; subject: string; text: string; from?: string }[] = [];
  setTenantMailForTests({ factory: () => Object.assign(new MemoryTransport(), { send: async (m: any) => void sent.push(m) }) });
  try {
    const res = await runEmailJob(appDb.db, null, emailOff(), emailRuntime()!.key, { tenantId: T, at: new Date(Date.now() + offsetMs), onError: (_t, e) => console.error(e) });
    return { res, sent };
  } finally {
    setTenantMailForTests({ factory: null });
  }
}

/** «Password dimenticata» lavora dopo la risposta: si aspetta l'evento nel registro. */
async function waitEvent(userId: string, actions: string[]): Promise<string | null> {
  for (let i = 0; i < 60; i++) {
    const [r] = await q(`select action from audit_events where entity_id = $1 and action = any($2::text[]) order by occurred_at desc limit 1`, [userId, actions]);
    if (r) return r.action;
    await new Promise((res) => setTimeout(res, 50));
  }
  return null;
}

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

describe('collegamenti d’accesso con la posta dell’organizzazione', () => {
  it('modalità predefinita: l’invito parte dalla posta dell’organizzazione, non torna a chi lo genera, consegna mai «pulita»', async () => {
    const { T, adm, S } = await orgWithMail('predefinita');
    const u = await person(T, 'Ugo Invitato', 'system_owner', { confirmed: true });
    const view = await req('GET', '/mail-settings', S);
    expect(view.body).toMatchObject({ accessLinksByEmail: true, accessLinksSource: 'organization', serverMail: false });
    await fresh(adm.id);
    const r = await req('POST', `/users/${u.id}/invite`, S);
    expect(r.status, r.raw).toBe(200);
    expect(r.body.link).toBeNull();
    expect(r.body.deliveredTo).toBe('email');
    expect(r.raw).not.toMatch(/password\/imposta\//);
    const [row] = await q(`select params, status, secret_enc is not null as sealed from email_outbox where tenant_id = $1 and user_id = $2 and kind = 'access_link'`, [T, u.id]);
    expect(row).toMatchObject({ status: 'pending', sealed: true });
    expect(row.params.via).toBe('organization');
    // indirizzo confermato dalla persona, ma il server di posta lo sceglie un amministratore: non pulito
    const [tok] = await q(`select delivery from auth_tokens where user_id = $1 and used_at is null and revoked_at is null`, [u.id]);
    expect(tok.delivery).toBe('email_unconfirmed');
    // origine per chi ha scelto il server di posta
    expect((await q(`select ref from account_origins where user_id = $1 and origin_user_id = $2 and ref = 'tenant_mail'`, [u.id, adm.id])).length).toBe(1);
    // il giro d'invio lo spedisce dalla posta dell'organizzazione, alla sola persona
    const { res, sent } = await sendRound(T);
    expect(res.sent).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(u.email);
    expect(sent[0].text).toMatch(/\/password\/imposta\/[A-Za-z0-9_-]{20,}/);
    const [after] = await q(`select status, secret_enc from email_outbox where tenant_id = $1 and user_id = $2 and kind = 'access_link'`, [T, u.id]);
    expect(after).toMatchObject({ status: 'sent', secret_enc: null });
    // la password scelta con quel collegamento NON è «pulita»
    const token = /\/password\/imposta\/([A-Za-z0-9_-]+)/.exec(sent[0].text)![1];
    const done = await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Una-Password-Nuova-Lunga-34!' } });
    expect(done.status, done.raw).toBe(204);
    expect((await q(`select credentials_source from auth_accounts where user_id = $1`, [u.id]))[0].credentials_source).toBe('email_unconfirmed');
  });

  it('modalità rigorosa: niente collegamenti dalla posta dell’organizzazione; il collegamento torna come prima', async () => {
    const { T, adm, S } = await orgWithMail('rigorosa');
    const u = await person(T, 'Rita Rigorosa', 'system_owner', { confirmed: true });
    await fresh(adm.id);
    expect((await req('PUT', '/access-governance', { ...S, body: { strict: true } })).status).toBe(200);
    expect((await req('GET', '/mail-settings', S)).body).toMatchObject({ accessLinksByEmail: false, accessLinksSource: 'none' });
    await fresh(adm.id);
    const r = await req('POST', `/users/${u.id}/invite`, S);
    expect(r.status, r.raw).toBe(200);
    expect(r.body.deliveredTo).not.toBe('email');
    expect(r.body.link).toMatch(/\/password\/imposta\//);
    expect((await q(`select count(*)::int as n from email_outbox where tenant_id = $1 and kind = 'access_link'`, [T]))[0].n).toBe(0);
  });

  it('accendere la modalità rigorosa scarta i collegamenti ancora in coda per la posta dell’organizzazione', async () => {
    const { T, adm, S } = await orgWithMail('accensione');
    const u = await person(T, 'Ivo In Coda', 'system_owner');
    await fresh(adm.id);
    expect((await req('POST', `/users/${u.id}/invite`, S)).body.deliveredTo).toBe('email');
    expect((await q(`select status from email_outbox where tenant_id = $1 and kind = 'access_link'`, [T]))[0].status).toBe('pending');
    await fresh(adm.id);
    expect((await req('PUT', '/access-governance', { ...S, body: { strict: true } })).status).toBe(200);
    const [row] = await q(`select status, secret_enc, last_error from email_outbox where tenant_id = $1 and kind = 'access_link'`, [T]);
    expect(row.status).toBe('skipped');
    expect(row.secret_enc).toBeNull();
    expect(row.last_error).toMatch(/governo rigoroso/);
    const { sent } = await sendRound(T);
    expect(sent.filter((m) => /imposta/.test(m.text))).toHaveLength(0);
  });

  it('il giro d’invio rilegge la modalità: rigorosa accesa per altra via → il collegamento resta in coda, non parte', async () => {
    const { T, adm, S } = await orgWithMail('giro');
    const u = await person(T, 'Gino Giro', 'system_owner');
    await fresh(adm.id);
    expect((await req('POST', `/users/${u.id}/invite`, S)).body.deliveredTo).toBe('email');
    await q(`update tenants set strict_access_governance = true where id = $1`, [T]);
    const { res, sent } = await sendRound(T);
    expect(res.sent).toBe(0);
    expect(sent).toHaveLength(0);
    expect((await q(`select status from email_outbox where tenant_id = $1 and kind = 'access_link'`, [T]))[0].status).toBe('pending');
  });

  it('i codici d’attivazione non partono mai dalla posta dell’organizzazione', async () => {
    const { T } = await orgWithMail('codici');
    const u = await person(T, 'Carla Codice', 'system_owner', { confirmed: true });
    await q(`insert into email_outbox (tenant_id, user_id, kind, event, urgent, security, params, next_attempt_at, created_at) values ($1, $2, 'activation_code', 'auth.activation_code', true, true, '{}'::jsonb, now() - interval '1 minute', now())`, [T, u.id]);
    const { sent } = await sendRound(T);
    expect(sent).toHaveLength(0);
    expect((await q(`select status from email_outbox where tenant_id = $1 and kind = 'activation_code'`, [T]))[0].status).toBe('pending');
  });

  it('senza posta (né server né organizzazione): tutto come prima, il collegamento torna a chi lo genera', async () => {
    const T = await tenant('senza posta');
    const adm = await person(T, 'Ada Senza', 'access_admin', { admin: true });
    const u = await person(T, 'Ugo Senza', 'system_owner');
    const S = await login(adm.email);
    expect((await req('GET', '/mail-settings', S)).body).toMatchObject({ accessLinksByEmail: false, accessLinksSource: 'none' });
    await fresh(adm.id);
    const r = await req('POST', `/users/${u.id}/invite`, S);
    expect(r.body.link).toMatch(/\/password\/imposta\//);
    expect(r.body.deliveredTo ?? null).not.toBe('email');
    expect((await q(`select count(*)::int as n from email_outbox where tenant_id = $1 and kind = 'access_link'`, [T]))[0].n).toBe(0);
  });
});

describe('«password dimenticata» in autonomia', () => {
  it('modalità predefinita con la posta attiva: collegamento monouso alla persona, breve, risposta identica', async () => {
    const { T } = await orgWithMail('dimenticata');
    const u = await person(T, 'Dora Dimentica', 'system_owner', { confirmed: true });
    const r1 = await req('POST', '/auth/password/forgot', { body: { email: u.email } });
    const r2 = await req('POST', '/auth/password/forgot', { body: { email: `nessuno.${seq}@giro34.example` } });
    expect(r1.status).toBe(204);
    expect(r2.status).toBe(204);
    expect(r1.raw).toBe(r2.raw);
    expect(await waitEvent(u.id, ['auth.reset_link_self_service', 'auth.password_reset_requested'])).toBe('auth.reset_link_self_service');
    const toks = await q(`select purpose, created_by, extract(epoch from (expires_at - created_at))::int as secs from auth_tokens where user_id = $1 and used_at is null and revoked_at is null`, [u.id]);
    expect(toks).toHaveLength(1);
    expect(toks[0]).toMatchObject({ purpose: 'reset', created_by: null });
    expect(toks[0].secs).toBeLessThanOrEqual(30 * 60);
    const { sent } = await sendRound(T);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(u.email);
    expect(sent[0].text).toMatch(/Password dimenticata/);
    const token = /\/password\/imposta\/([A-Za-z0-9_-]+)/.exec(sent[0].text)![1];
    expect((await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Una-Password-Nuova-Lunga-34!' } })).status).toBe(204);
    // monouso
    expect((await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Un-Altra-Password-Lunga-34!' } })).status).not.toBe(204);
    // nessun forgot_ack in più: il collegamento basta
    expect((await q(`select count(*)::int as n from email_outbox where user_id = $1 and kind = 'forgot_ack'`, [u.id]))[0].n).toBe(0);
  });

  it('al più un collegamento in autonomia ogni 15 minuti: chi ripete l’indirizzo di un altro non gli annulla il collegamento', async () => {
    const { T } = await orgWithMail('ripetuta');
    const u = await person(T, 'Rino Ripete', 'system_owner');
    await req('POST', '/auth/password/forgot', { body: { email: u.email } });
    expect(await waitEvent(u.id, ['auth.reset_link_self_service'])).toBe('auth.reset_link_self_service');
    const [first] = await q(`select id from auth_tokens where user_id = $1 and used_at is null and revoked_at is null`, [u.id]);
    await req('POST', '/auth/password/forgot', { body: { email: u.email } });
    // la seconda richiesta finisce come semplice conferma: il primo collegamento resta valido
    for (let i = 0; i < 60; i++) {
      if ((await q(`select count(*)::int as n from email_outbox where user_id = $1 and kind = 'forgot_ack'`, [u.id]))[0].n) break;
      await new Promise((res) => setTimeout(res, 50));
    }
    const open = await q(`select id from auth_tokens where user_id = $1 and used_at is null and revoked_at is null`, [u.id]);
    expect(open.map((o) => o.id)).toEqual([first.id]);
  });

  it('modalità rigorosa: resta la sola conferma senza collegamento', async () => {
    const { T, adm, S } = await orgWithMail('dimenticata rigorosa');
    const u = await person(T, 'Silvia Rigore', 'system_owner', { confirmed: true });
    await fresh(adm.id);
    expect((await req('PUT', '/access-governance', { ...S, body: { strict: true } })).status).toBe(200);
    expect((await req('POST', '/auth/password/forgot', { body: { email: u.email } })).status).toBe(204);
    expect(await waitEvent(u.id, ['auth.reset_link_self_service', 'auth.password_reset_requested'])).toBe('auth.password_reset_requested');
    expect((await q(`select count(*)::int as n from auth_tokens where user_id = $1`, [u.id]))[0].n).toBe(0);
    expect((await q(`select count(*)::int as n from email_outbox where user_id = $1 and kind = 'forgot_ack'`, [u.id]))[0].n).toBe(1);
  });

  it('posta del server: modalità predefinita → collegamento; modalità rigorosa → sola conferma (come prima)', async () => {
    const key = emailRuntime()!.key;
    configureEmail({ ...emailOff(), transport: 'file', enabled: true, from: 'avvisi@ente-di-prova.example' }, key);
    try {
      const T1 = await tenant('server predefinita');
      const a = await person(T1, 'Aldo Server', 'system_owner');
      await req('POST', '/auth/password/forgot', { body: { email: a.email } });
      expect(await waitEvent(a.id, ['auth.reset_link_self_service', 'auth.password_reset_requested'])).toBe('auth.reset_link_self_service');
      const [row] = await q(`select params from email_outbox where user_id = $1 and kind = 'access_link'`, [a.id]);
      expect(row.params).toMatchObject({ via: 'server', selfService: true });
      const T2 = await tenant('server rigorosa');
      await q(`update tenants set strict_access_governance = true where id = $1`, [T2]);
      const b = await person(T2, 'Bice Server', 'system_owner', { confirmed: true });
      await req('POST', '/auth/password/forgot', { body: { email: b.email } });
      expect(await waitEvent(b.id, ['auth.reset_link_self_service', 'auth.password_reset_requested'])).toBe('auth.password_reset_requested');
      expect((await q(`select count(*)::int as n from auth_tokens where user_id = $1`, [b.id]))[0].n).toBe(0);
    } finally {
      configureEmail(emailOff(), key);
    }
  });

  it('senza posta: nessun collegamento (come prima); persona senza password (invito in corso): nessun collegamento in autonomia', async () => {
    const T = await tenant('dimenticata senza posta');
    const u = await person(T, 'Nino Senza', 'system_owner');
    await req('POST', '/auth/password/forgot', { body: { email: u.email } });
    expect(await waitEvent(u.id, ['auth.reset_link_self_service', 'auth.password_reset_requested'])).toBe('auth.password_reset_requested');
    expect((await q(`select count(*)::int as n from auth_tokens where user_id = $1`, [u.id]))[0].n).toBe(0);
    const { T: T2 } = await orgWithMail('dimenticata invito');
    const v = await person(T2, 'Vera Invito', 'system_owner');
    await q(`update auth_accounts set password_hash = null where user_id = $1`, [v.id]);
    await req('POST', '/auth/password/forgot', { body: { email: v.email } });
    // senza password l'account non è utilizzabile: nessun evento, nessun collegamento
    await new Promise((res) => setTimeout(res, 300));
    expect((await q(`select count(*)::int as n from auth_tokens where user_id = $1`, [v.id]))[0].n).toBe(0);
  });
});
