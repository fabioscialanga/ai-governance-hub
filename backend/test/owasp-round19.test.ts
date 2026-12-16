/**
 * Giro 19 — verifica OWASP (docs/sicurezza/06-verifica-owasp.md, T-154…T-164): correzioni del backend.
 * T-154/T-155/T-156 sono provati anche in `auth.test.ts` («limitazione dei tentativi»); qui il resto.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { assertDevelopmentEnv, assertSafeStartup, isDemoAuthEnabled, loadConfig, parseTrustProxy, type AppConfig } from '../src/config.js';
import { call, freshApp, MAX_UPLOAD, multipart, SYSTEM, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, USER, WIPE_SECURITY_EVENTS } from './helpers.js';
import { DEMO_PASSWORD, DEMO_TEMP_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { findControlChars, MAX_JSON_DEPTH, parse } from '../src/http/validation.js';
import { upgradeVendors } from '../src/seed/vendors-demo.js';
import { z } from 'zod';

const EMAIL = {
  fserra: 'franco.serra@alfa.example',
  chiara: 'chiara.bassi@alfa.example',
  paolo: 'paolo.greco@alfa.example',
  roberto: 'roberto.lombardi@alfa.example',
  elena: 'elena.marchi@alfa.example',
};

let app: FastifyInstance;
let admin: pg.Pool;

function testCfg(over: Partial<AppConfig> = {}, auth: Partial<AppConfig['auth']> = {}): AppConfig {
  const base = loadConfig({
    nodeEnv: 'test',
    authMode: 'demo',
    databaseUrl: TEST_DB,
    storageDir: TEST_STORAGE,
    logLevel: 'silent',
    referenceDate: '2026-11-30',
    maxUploadBytes: MAX_UPLOAD,
    rateLimitMax: 100_000,
    ...over,
  });
  return { ...base, auth: { ...base.auth, ...auth } };
}

type Res = { status: number; body: any; headers: Record<string, any>; raw: string };
async function req(
  a: FastifyInstance,
  method: string,
  url: string,
  o: { cookie?: string | null; csrf?: string; body?: unknown; payload?: string; headers?: Record<string, string>; demo?: string } = {},
): Promise<Res> {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers['x-csrf-token'] = o.csrf;
  if (o.demo) headers['x-demo-user'] = o.demo;
  if (o.body !== undefined || o.payload !== undefined) headers['content-type'] = 'application/json';
  const r = await a.inject({ method: method as any, url: `/api/v1${url}`, headers, payload: o.payload ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined) });
  let body: any = null;
  try {
    body = r.body ? JSON.parse(r.body) : null;
  } catch {
    body = r.body;
  }
  return { status: r.statusCode, body, headers: r.headers, raw: r.body };
}
function cookieOf(r: Res): string {
  const sc = r.headers['set-cookie'];
  const line = (Array.isArray(sc) ? sc : [sc]).find((x: string) => /agh_session=/.test(String(x)));
  expect(line, 'cookie di sessione atteso').toBeTruthy();
  return String(line).split(';')[0];
}
async function loginOk(a: FastifyInstance, email: string, password = DEMO_PASSWORD) {
  const r = await req(a, 'POST', '/auth/login', { body: { email, password } });
  expect(r.status, r.raw).toBe(200);
  const cookie = cookieOf(r);
  const s = await req(a, 'GET', '/auth/session', { cookie });
  return { cookie, csrf: s.body.csrfToken as string };
}
async function loginWithSetup(a: FastifyInstance, email: string) {
  const r = await req(a, 'POST', '/auth/login', { body: { email, password: DEMO_PASSWORD } });
  expect(r.body.status, r.raw).toBe('mfa_setup_required');
  const setup = await req(a, 'POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
  const en = await req(a, 'POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep()) } });
  expect(en.status, en.raw).toBe(200);
  const cookie = cookieOf(en);
  const s = await req(a, 'GET', '/auth/session', { cookie });
  return { cookie, csrf: s.body.csrfToken as string };
}
/** Attende che i lavori eseguiti dopo la risposta (eventi di sicurezza) siano scritti. */
async function waitRows(q: string, params: unknown[], min = 1): Promise<any[]> {
  let r: any[] = [];
  for (let i = 0; i < 40; i++) {
    r = (await admin.query(q, params)).rows;
    if (r.length >= min) return r;
    await new Promise((x) => setTimeout(x, 50));
  }
  return r;
}

/** Variabili d'ambiente temporanee (undefined = assente); ripristinate dopo. */
function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  try {
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
const CLEAN = { AUTH_MODE: undefined, AUTH_DEMO_MODE: undefined, AUTH_DEMO_MODE_CONSENT: undefined, AUTH_COOKIE_SECURE: undefined, AUTH_MFA_ENCRYPTION_KEY: undefined, TRUST_PROXY: undefined,
  // T-179: valori del .env di sviluppo che i limiti di produzione rifiutano
  RATE_LIMIT_MAX: undefined, REFERENCE_DATE: undefined, LOG_LEVEL: undefined, MAX_UPLOAD_BYTES: undefined, SECURITY_EVENTS_RETENTION_DAYS: undefined, SECURITY_EVENTS_MAX_NEW_PER_BUCKET: undefined, CORS_ORIGINS: undefined, AUTH_TRUSTED_ORIGINS: undefined, AUTH_PUBLIC_BASE_URL: undefined, AUTH_MFA_REQUIRED_ROLES: undefined, AUTH_CHALLENGE_TTL_SECONDS: undefined, AUTH_INVITE_TTL_HOURS: undefined, AUTH_RESET_TTL_MINUTES: undefined };
const KEY = Buffer.alloc(32, 9).toString('base64');

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
});
afterAll(async () => {
  await admin?.end();
  await app?.close();
});
beforeEach(async () => {
  await admin.query('delete from auth_throttle');
});

describe('T-160 configurazione sicura per impostazione predefinita', () => {
  it('senza NODE_ENV: produzione (demo spenta, cookie Secure, chiave obbligatoria, avvio rifiutato senza chiave)', () => {
    withEnv({ ...CLEAN, NODE_ENV: undefined }, () => {
      const c = loadConfig();
      expect(c.nodeEnv).toBe('production');
      expect(isDemoAuthEnabled(c)).toBe(false);
      expect(c.auth.cookieSecure).toBe(true);
      expect(() => assertSafeStartup(c)).toThrow(/AUTH_MFA_ENCRYPTION_KEY.*assente/);
    });
  });

  it('staging, Production, « PRODUCTION », prod: tutti produzione con cookie Secure; « Development » normalizzato è sviluppo', () => {
    for (const v of ['staging', 'Production', ' PRODUCTION ', 'prod', 'qualsiasi']) {
      withEnv({ ...CLEAN, NODE_ENV: v, AUTH_MFA_ENCRYPTION_KEY: KEY }, () => {
        const c = loadConfig();
        expect(c.auth.cookieSecure, v).toBe(true);
        expect(isDemoAuthEnabled(c), v).toBe(false);
        expect(() => assertSafeStartup(c), v).not.toThrow();
      });
    }
    withEnv({ ...CLEAN, NODE_ENV: ' Development ' }, () => {
      const c = loadConfig();
      expect(c.nodeEnv).toBe('development');
      expect(isDemoAuthEnabled(c)).toBe(true);
      expect(c.auth.cookieSecure).toBe(false);
    });
  });

  it('la demo fuori dallo sviluppo solo con richiesta esplicita E consenso; AUTH_COOKIE_SECURE=false rifiutato in produzione', () => {
    withEnv({ ...CLEAN, NODE_ENV: undefined, AUTH_DEMO_MODE: 'true', AUTH_MFA_ENCRYPTION_KEY: KEY }, () => {
      const c = loadConfig();
      expect(isDemoAuthEnabled(c)).toBe(false);
      expect(() => assertSafeStartup(c)).toThrow(/consenso/);
    });
    withEnv({ ...CLEAN, NODE_ENV: 'development', AUTH_DEMO_MODE: 'false' }, () => {
      expect(isDemoAuthEnabled(loadConfig())).toBe(false);
    });
    withEnv({ ...CLEAN, NODE_ENV: 'production', AUTH_COOKIE_SECURE: 'false', AUTH_MFA_ENCRYPTION_KEY: KEY }, () => {
      expect(() => assertSafeStartup(loadConfig())).toThrow(/AUTH_COOKIE_SECURE/);
    });
  });

  it('seed e script dimostrativi solo con NODE_ENV=development|test dichiarato', () => {
    withEnv({ NODE_ENV: undefined }, () => expect(() => assertDevelopmentEnv('Il seed')).toThrow(/assente/));
    withEnv({ NODE_ENV: 'staging' }, () => expect(() => assertDevelopmentEnv('Il seed')).toThrow(/development o test/));
    withEnv({ NODE_ENV: 'Test' }, () => expect(() => assertDevelopmentEnv('Il seed')).not.toThrow());
  });
});

describe('T-154 proxy fidati (TRUST_PROXY)', () => {
  it('solo elenchi espliciti: «true», «*», numeri di salti e valori strani rifiutati', () => {
    for (const bad of ['true', '*', '1', '2', 'proxy.example', '10.0.0.0/33']) expect(() => parseTrustProxy(bad), bad).toThrow(/TRUST_PROXY/);
    expect(parseTrustProxy(' 10.0.0.1, 192.168.0.0/16 ,Loopback, ::1, fd00::/64 ')).toEqual(['10.0.0.1', '192.168.0.0/16', 'loopback', '::1', 'fd00::/64']);
    expect(parseTrustProxy(undefined)).toEqual([]);
  });

  it('con il proxy fidato vale X-Forwarded-For (indirizzo vero negli eventi); senza, l’intestazione è ignorata', async () => {
    const trusted = await buildApp({ ...testCfg(), trustProxy: ['127.0.0.1'] });
    try {
      await req(trusted, 'POST', '/auth/login', { body: { email: 'xff-fidato@nessuno.example', password: 'Errata-xxxxxxxx' }, headers: { 'x-forwarded-for': '203.0.113.77' } });
      await req(app, 'POST', '/auth/login', { body: { email: 'xff-ignorato@nessuno.example', password: 'Errata-xxxxxxxx' }, headers: { 'x-forwarded-for': '203.0.113.78' } });
      const viaProxy = await waitRows(`select source_ip from security_events where source_ip = '203.0.113.77'`, []);
      expect(viaProxy).toHaveLength(1);
      await new Promise((x) => setTimeout(x, 200));
      expect((await admin.query(`select 1 from security_events where source_ip = '203.0.113.78'`)).rows).toHaveLength(0);
    } finally {
      await trusted.close();
    }
  });
});

describe('T-157 riautenticazione per il secondo fattore e chiusura delle altre sessioni', () => {
  it('attivazione dalla sessione: senza password 400, con password errata 400, con la password giusta 200 e TUTTE le altre sessioni chiuse', async () => {
    const a = await loginOk(app, EMAIL.chiara);
    const b = await loginOk(app, EMAIL.chiara);
    const setup = await req(app, 'POST', '/auth/mfa/setup', { cookie: a.cookie, csrf: a.csrf, body: {} });
    expect(setup.status).toBe(200);
    const code = totpAt(setup.body.secret, currentStep());
    const noPw = await req(app, 'POST', '/auth/mfa/enable', { cookie: a.cookie, csrf: a.csrf, body: { code } });
    expect(noPw.status).toBe(400);
    expect(noPw.body.error.code).toBe('VALIDATION_ERROR');
    expect(noPw.body.error.details.issues[0].path).toBe('currentPassword');
    const badPw = await req(app, 'POST', '/auth/mfa/enable', { cookie: a.cookie, csrf: a.csrf, body: { code, currentPassword: 'Non-la-password-1' } });
    expect(badPw.status).toBe(400);
    expect(badPw.body.error.code).toBe('INVALID_CURRENT_PASSWORD');
    // nessun fattore è cambiato: l'altra sessione è ancora aperta
    expect((await req(app, 'GET', '/auth/session', { cookie: b.cookie })).status).toBe(200);
    const ok = await req(app, 'POST', '/auth/mfa/enable', { cookie: a.cookie, csrf: a.csrf, body: { code, currentPassword: DEMO_PASSWORD } });
    expect(ok.status, ok.raw).toBe(200);
    expect((await req(app, 'GET', '/auth/session', { cookie: a.cookie })).status).toBe(401);
    expect((await req(app, 'GET', '/auth/session', { cookie: b.cookie })).status).toBe(401);
    expect((await req(app, 'GET', '/auth/session', { cookie: cookieOf(ok) })).status).toBe(200);
    const ev = (await admin.query(`select after from audit_events where action = 'auth.mfa_enabled' and entity_id = $1 order by seq desc limit 1`, [USER.chiara])).rows[0];
    expect(ev.after).toMatchObject({ sessionsClosed: 1, reauthenticated: true });
    // disattivazione (password e codice): chiude anche le altre sessioni; ripristina Chiara per gli altri test
    const c2 = cookieOf(ok);
    const csrf2 = (await req(app, 'GET', '/auth/session', { cookie: c2 })).body.csrfToken;
    const l = await req(app, 'POST', '/auth/login', { body: { email: EMAIL.chiara, password: DEMO_PASSWORD } });
    expect(l.body.status, l.raw).toBe('mfa_required');
    const v = await req(app, 'POST', '/auth/mfa/verify', { body: { challengeId: l.body.challengeId, code: ok.body.recoveryCodes[0] } });
    expect(v.status, v.raw).toBe(200);
    const other = cookieOf(v);
    const off = await req(app, 'POST', '/auth/mfa/disable', { cookie: c2, csrf: csrf2, body: { password: DEMO_PASSWORD, code: totpAt(setup.body.secret, currentStep() + 1) } });
    expect(off.status, off.raw).toBe(204);
    expect((await req(app, 'GET', '/auth/session', { cookie: other })).status).toBe(401);
    expect((await req(app, 'GET', '/auth/session', { cookie: cookieOf(off) })).status).toBe(200);
  });
});

describe('T-158 azzeramento del proprio secondo fattore', () => {
  it('l’amministratore non azzera il proprio secondo fattore (409 CANNOT_RESET_SELF); su un altro utente sì', async () => {
    const a = await loginWithSetup(app, EMAIL.fserra);
    const self = await req(app, 'POST', `/users/${USER.fserra}/mfa/reset`, { cookie: a.cookie, csrf: a.csrf, body: {} });
    expect(self.status).toBe(409);
    expect(self.body.error.code).toBe('CANNOT_RESET_SELF');
    expect((await req(app, 'GET', '/auth/session', { cookie: a.cookie })).body.mfa).toEqual({ enabled: true, required: true });
    expect((await req(app, 'POST', `/users/${USER.paolo}/mfa/reset`, { cookie: a.cookie, csrf: a.csrf, body: {} })).status).toBe(204);
  });
});

describe('T-161 JSON molto annidato', () => {
  it('100 000 livelli → 400 (nessun 500); 33 livelli → 400; struttura normale invariata', async () => {
    const deep = await req(app, 'POST', '/auth/login', { payload: '['.repeat(100_000) + ']'.repeat(100_000) });
    expect(deep.status, deep.raw.slice(0, 200)).toBe(400);
    expect(deep.body.error.code).toBe('VALIDATION_ERROR');
    let o: any = 'x';
    for (let i = 0; i < MAX_JSON_DEPTH + 1; i++) o = { a: o };
    expect((await req(app, 'POST', '/auth/login', { body: o })).status).toBe(400);
    expect((await req(app, 'POST', '/auth/login', { body: { email: 'nessuno@nessuno.example', password: 'Errata-xxxxxxx' } })).status).toBe(401);
  });

  it('visita iterativa: stesso campo e stesso ordine della versione ricorsiva', () => {
    expect(findControlChars({ a: 'ok', b: [{ c: 'x' }, { d: 'y\u0001' }], e: 'z\u0002' })).toBe('b.1.d');
    expect(findControlChars({ 'k\u0003': 1 })).toBe('(chiave)');
    expect(findControlChars({ a: { 'k\u0003': 1 } })).toBe('a.(chiave)');
    expect(findControlChars('\u0007')).toBe('(corpo)');
    expect(findControlChars({ a: ['ok', 'ok'] })).toBeNull();
    expect(() => parse(z.any(), JSON.parse('['.repeat(5000) + ']'.repeat(5000)))).toThrow(/annidata/);
  });
});

describe('T-162 eventi di sicurezza con indirizzo e user agent', () => {
  it('tentativi su e-mail inesistenti: aggregati per indirizzo, e-mail solo come HMAC, user agent troncato', async () => {
    await admin.query(WIPE_SECURITY_EVENTS);
    const ua = 'Agente-di-prova/1.0 ' + 'x'.repeat(400);
    for (const e of ['fantasma1@nessuno.example', 'fantasma2@nessuno.example', 'fantasma3@nessuno.example']) {
      await req(app, 'POST', '/auth/login', { body: { email: e, password: 'Errata-xxxxxxxx' }, headers: { 'user-agent': ua } });
    }
    const rows = await waitRows(`select * from security_events where kind = 'auth.login_failed_unknown' and count >= 3`, []);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source_ip: '127.0.0.1', count: 3, tenant_id: null, user_id: null });
    expect(rows[0].user_agent.length).toBe(200);
    expect(rows[0].subject_hash).toMatch(/^[0-9a-f]{64}$/);
    const all = JSON.stringify((await admin.query('select * from security_events')).rows);
    expect(all).not.toContain('fantasma');
  });

  it('rifiuto CSRF e accesso fallito su un account esistente: registrati con indirizzo, tenant e utente', async () => {
    await admin.query(WIPE_SECURITY_EVENTS);
    const s = await loginOk(app, EMAIL.roberto);
    await req(app, 'POST', '/auth/password/change', { cookie: s.cookie, body: { currentPassword: 'x', newPassword: 'y' } });
    await req(app, 'POST', '/auth/login', { body: { email: EMAIL.elena, password: 'Errata-yyyyyyyy' } });
    const csrf = await waitRows(`select * from security_events where kind = 'auth.csrf_rejected'`, []);
    expect(csrf[0]).toMatchObject({ user_id: USER.roberto, source_ip: '127.0.0.1' });
    const failed = await waitRows(`select * from security_events where kind = 'auth.login_failed'`, []);
    expect(failed[0]).toMatchObject({ user_id: USER.elena });
    const ok = await waitRows(`select * from security_events where kind = 'auth.login_succeeded' and user_id = $1`, [USER.roberto]);
    expect(ok).toHaveLength(1);
  });

  it('nessun modo di riempire la tabella: oltre il tetto di righe nuove per quarto d’ora si aggrega in una riga di troppo pieno', async () => {
    const { SecurityEvents } = await import('../src/auth/security-events.js');
    const { createDb } = await import('../src/db/client.js');
    const { db, pool } = createDb(TEST_DB);
    try {
      await admin.query(WIPE_SECURITY_EVENTS);
      const se = new SecurityEvents(db, Buffer.alloc(32, 1), 90, 3);
      for (let i = 0; i < 10; i++) await se.write({ kind: 'auth.prova' }, `198.51.100.${i}`, 'ua');
      const rows = (await admin.query(`select source_ip, count from security_events where kind = 'auth.prova' order by source_ip`)).rows;
      expect(rows).toHaveLength(4);
      expect(rows.find((r: any) => r.source_ip === '(oltre il limite)').count).toBe(7);
    } finally {
      await pool.end();
    }
  });
});

describe('T-164 intestazioni di sicurezza delle API', () => {
  it('CSP chiusa, Permissions-Policy, COOP/CORP; HSTS solo con il cookie Secure', async () => {
    const r = await req(app, 'GET', '/auth/config');
    expect(r.headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    expect(r.headers['permissions-policy']).toContain('camera=()');
    expect(r.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(r.headers['cross-origin-resource-policy']).toBe('same-site');
    expect(r.headers['strict-transport-security']).toBeUndefined();
    const sec = await buildApp(testCfg({}, { cookieSecure: true }));
    try {
      expect((await req(sec, 'GET', '/auth/config')).headers['strict-transport-security']).toBe('max-age=31536000');
    } finally {
      await sec.close();
    }
  });
});

describe('richieste del frontend (auth-0.1.2)', () => {
  it('GET /users: resetRequestedAt valorizzato dopo «password dimenticata»', async () => {
    expect((await req(app, 'POST', '/auth/password/forgot', { body: { email: EMAIL.elena } })).status).toBe(204);
    await waitRows(`select 1 from auth_accounts where user_id = $1 and reset_requested_at is not null`, [USER.elena]);
    // sessione dell'amministratore (secondo fattore già attivo dal test di T-158: si azzera e si riattiva con la sfida)
    await admin.query(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where user_id = $1`, [USER.fserra]);
    const s = await loginWithSetup(app, EMAIL.fserra);
    const list = await req(app, 'GET', '/users', { cookie: s.cookie });
    expect(list.status).toBe(200);
    const elena = list.body.find((u: any) => u.id === USER.elena);
    expect(elena.resetRequestedAt).toEqual(expect.any(String));
    expect(list.body.find((u: any) => u.id === USER.roberto).resetRequestedAt).toBeNull();
  });

  it('password provvisoria: /demo-users e /auth/config rispondono (niente 403 PASSWORD_CHANGE_REQUIRED); le altre API sì', async () => {
    const r = await req(app, 'POST', '/auth/login', { body: { email: EMAIL.paolo, password: DEMO_TEMP_PASSWORD } });
    expect(r.status, r.raw).toBe(200);
    const cookie = cookieOf(r);
    expect((await req(app, 'GET', '/demo-users', { cookie })).status).toBe(200);
    expect((await req(app, 'GET', '/auth/config', { cookie })).status).toBe(200);
    const sys = await req(app, 'GET', '/systems', { cookie });
    expect(sys.status).toBe(403);
    expect(sys.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });
});

describe('fornitori: T-159 e permessi 0.9.3', () => {
  let shared = '';
  beforeAll(async () => {
    await upgradeVendors(TEST_ADMIN_DB, TEST_STORAGE);
    const list = (await call(app, 'GET', '/vendors', USER.fserra)).body as any[];
    for (const v of list) {
      const d = (await call(app, 'GET', `/vendors/${v.id}`, USER.fserra)).body;
      const sys = new Set(((d.systems ?? []) as any[]).map((s) => s.systemId ?? s.id));
      if (sys.has(SYSTEM.supportoClienti) && sys.has(SYSTEM.analisiDocumenti)) shared = v.id;
    }
    expect(shared, 'fornitore collegato agli impieghi 012 e 013').toBeTruthy();
  });

  async function uploadDoc(vendorId: string, user: string, purpose: string) {
    const mp = multipart({ title: 'Allegato riservato di prova', purpose }, { name: 'segnalazione.pdf', content: Buffer.from('%PDF-1.4\n% prova\n%%EOF\n'), type: 'application/pdf' });
    const res = await app.inject({ method: 'POST', url: `/api/v1/vendors/${vendorId}/documents`, headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
    return { status: res.statusCode, body: JSON.parse(res.body) };
  }

  it('T-159: il responsabile di un altro impiego non scarica per ID l’allegato di una segnalazione non sua (404, come in elenco)', async () => {
    const up = await uploadDoc(shared, USER.chiara, 'event');
    expect(up.status).toBe(201);
    const docId = up.body.documentId;
    const ev = await call(app, 'POST', '/vendor-events', USER.chiara, {
      vendorId: shared,
      systemId: SYSTEM.supportoClienti,
      occurredAt: '2026-11-29T10:00:00.000Z',
      what: 'Disservizio con dati personali (prova T-159)',
      changeWithoutNotice: false,
      personalDataInvolved: 'yes',
      documentIds: [docId],
    });
    expect(ev.status, ev.raw).toBe(201);
    const list = await call(app, 'GET', `/vendors/${shared}/documents`, USER.marco);
    expect(list.body.some((d: any) => d.id === docId)).toBe(false);
    expect((await call(app, 'GET', `/vendor-documents/${docId}/file`, USER.marco)).status).toBe(404);
    // chi ha diritto lo scarica ancora: chi l'ha caricato, il CAIO, la responsabile dell'impiego 012
    expect((await call(app, 'GET', `/vendor-documents/${docId}/file`, USER.chiara)).status).toBe(200);
    expect((await call(app, 'GET', `/vendor-documents/${docId}/file`, USER.fserra)).status).toBe(200);
    expect((await call(app, 'GET', `/vendor-documents/${docId}/file`, USER.laura)).status).toBe(200);
  });

  it('permessi 0.9.3: canDownloadFiles (tutti tranne il board), canUseDpaAsEvidence coerente con la regola del server, canRunOwnTest', async () => {
    const d = (await call(app, 'GET', `/vendors/${shared}`, USER.chiara)).body;
    expect(d.permissions).toMatchObject({ canDownloadFiles: true, canUseDpaAsEvidence: !!d.dpa && d.dpa.status === 'present' });
    const board = (await call(app, 'GET', `/vendors/${shared}`, USER.roberto)).body;
    expect(board.permissions).toMatchObject({ canDownloadFiles: false, canUseDpaAsEvidence: false });
    const contractId = d.contracts[0]?.id;
    if (contractId) {
      const c = (await call(app, 'GET', `/contracts/${contractId}`, USER.chiara)).body;
      expect(c.permissions).toMatchObject({ canManage: true, canUseDpaAsEvidence: !!c.dpa, canDownloadFiles: true });
      const sec = (await call(app, 'GET', `/contracts/${contractId}`, USER.paolo)).body;
      expect(sec.permissions.canUseDpaAsEvidence).toBe(false);
      if (c.dpa) {
        // il flag spento corrisponde a un 403 del server
        const r = await call(app, 'POST', `/contracts/${contractId}/dpa/use-as-evidence`, USER.paolo, { systemIds: [SYSTEM.supportoClienti] });
        expect(r.status).toBe(403);
      }
    }
    const assessmentId = d.systems.find((s: any) => s.assessment)?.assessment?.id;
    if (assessmentId) {
      const a = (await call(app, 'GET', `/vendor-assessments/${assessmentId}`, USER.chiara)).body;
      expect(a.permissions).toEqual({ canRunOwnTest: !['decided', 'superseded'].includes(a.status), canDownloadFiles: true });
    }
  });
});
