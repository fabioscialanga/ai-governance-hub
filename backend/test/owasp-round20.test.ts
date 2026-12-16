/**
 * Riprova OWASP (docs/sicurezza/06-verifica-owasp.md §0, T-165…T-169) e richieste collegate (auth-0.1.3, 0.9.4).
 * T-166 (rallentamento con coda) è provato in `auth.test.ts` («10 utenti legittimi … mentre un attaccante martella»).
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { assertSafeStartup, loadConfig, parseTrustProxy } from '../src/config.js';
import { call, freshApp, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, USER, WIPE_SECURITY_EVENTS } from './helpers.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { newDeviceToken, verifyDeviceToken } from '../src/auth/crypto.js';
import { cleanUserAgent, SecurityEvents } from '../src/auth/security-events.js';
import { createDb } from '../src/db/client.js';
import { upgradeVendors } from '../src/seed/vendors-demo.js';

const EMAIL = {
  fserra: 'franco.serra@alfa.example',
  chiara: 'chiara.bassi@alfa.example',
  roberto: 'roberto.lombardi@alfa.example',
  elena: 'elena.marchi@alfa.example',
};
const NEW_PASSWORD = 'Lampione-Verde-Settembre-41';

let app: FastifyInstance;
let admin: pg.Pool;

type Res = { status: number; body: any; headers: Record<string, any>; raw: string };
async function req(a: FastifyInstance, method: string, url: string, o: { cookie?: string | null; csrf?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers['x-csrf-token'] = o.csrf;
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  const r = await a.inject({ method: method as any, url: `/api/v1${url}`, headers, payload: o.body !== undefined ? JSON.stringify(o.body) : undefined });
  let body: any = null;
  try {
    body = r.body ? JSON.parse(r.body) : null;
  } catch {
    body = r.body;
  }
  return { status: r.statusCode, body, headers: r.headers, raw: r.body };
}
const setCookies = (r: Res): string[] => {
  const sc = r.headers['set-cookie'];
  return (Array.isArray(sc) ? sc : sc ? [sc] : []).map(String);
};
const cookieOf = (r: Res) => {
  const line = setCookies(r).find((x) => /agh_session=/.test(x));
  expect(line, `cookie di sessione atteso: ${r.raw}`).toBeTruthy();
  return line!.split(';')[0];
};
const deviceOf = (r: Res) => setCookies(r).find((x) => /agh_device=/.test(x))?.split(';')[0];

async function session(cookie: string) {
  const s = await req(app, 'GET', '/auth/session', { cookie });
  return { cookie, csrf: s.body.csrfToken as string, body: s.body };
}
async function loginOk(email: string, password = DEMO_PASSWORD) {
  const r = await req(app, 'POST', '/auth/login', { body: { email, password } });
  expect(r.status, r.raw).toBe(200);
  return { ...(await session(cookieOf(r))), device: deviceOf(r) };
}
/** Franco (amministratore, secondo fattore obbligatorio): primo accesso con attivazione; restituisce anche il segreto. */
async function adminLogin() {
  await admin.query(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where user_id = $1`, [USER.fserra]);
  const r = await req(app, 'POST', '/auth/login', { body: { email: EMAIL.fserra, password: DEMO_PASSWORD } });
  expect(r.body.status, r.raw).toBe('mfa_setup_required');
  const setup = await req(app, 'POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
  const en = await req(app, 'POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } });
  expect(en.status, en.raw).toBe(200);
  return { ...(await session(cookieOf(en))), secret: setup.body.secret as string };
}
/** Sessioni dell'utente non più «recenti» (accesso di 10 minuti fa, nessuna conferma). */
async function ageSessions(userId: string) {
  await admin.query(`update auth_sessions set created_at = now() - interval '10 minutes', reauthenticated_at = null where user_id = $1`, [userId]);
}
async function lockEmail(email: string) {
  for (let i = 0; i < 5; i++) await req(app, 'POST', '/auth/login', { body: { email, password: `Estraneo-${i}-xxxxxx` } });
}
async function waitRows(q: string, params: unknown[], min = 1): Promise<any[]> {
  let r: any[] = [];
  for (let i = 0; i < 60; i++) {
    r = (await admin.query(q, params)).rows;
    if (r.length >= min) return r;
    await new Promise((x) => setTimeout(x, 50));
  }
  return r;
}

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

describe('T-165 azioni forti dell’amministratore: mai su sé stesso, sempre con autenticazione recente', () => {
  it('collegamento per sé → 409 CANNOT_INVITE_SELF (la propria password si cambia con quella attuale)', async () => {
    const s = await adminLogin();
    const since = (await admin.query('select now() as t')).rows[0].t;
    const self = await req(app, 'POST', `/users/${USER.fserra}/invite`, { cookie: s.cookie, csrf: s.csrf, body: {} });
    expect(self.status, self.raw).toBe(409);
    expect(self.body.error.code).toBe('CANNOT_INVITE_SELF');
    expect((await admin.query(`select count(*)::int n from auth_tokens where user_id = $1 and created_at >= $2`, [USER.fserra, since])).rows[0].n).toBe(0);
  });

  it('accesso appena fatto = autenticazione recente; dopo la finestra invito, disattivazione, riattivazione e azzeramento → 403 REAUTH_REQUIRED', async () => {
    const s = await adminLogin();
    expect(new Date(s.body.recentAuthUntil).getTime()).toBeGreaterThan(Date.now());
    expect((await req(app, 'POST', `/users/${USER.roberto}/invite`, { cookie: s.cookie, csrf: s.csrf, body: {} })).status).toBe(200);
    await ageSessions(USER.fserra);
    const st = await req(app, 'GET', '/auth/session', { cookie: s.cookie });
    expect(new Date(st.body.recentAuthUntil).getTime()).toBeLessThan(Date.now());
    for (const p of [`/users/${USER.roberto}/invite`, `/users/${USER.roberto}/disable`, `/users/${USER.marco}/mfa/reset`]) {
      const r = await req(app, 'POST', p, { cookie: s.cookie, csrf: s.csrf, body: {} });
      expect(r.status, `${p}: ${r.raw}`).toBe(403);
      expect(r.body.error.code).toBe('REAUTH_REQUIRED');
    }
    // riattivazione di un utente disattivato: stessa regola
    await admin.query(`update auth_accounts set disabled_at = now() where user_id = $1`, [USER.elena]);
    const en = await req(app, 'POST', `/users/${USER.elena}/enable`, { cookie: s.cookie, csrf: s.csrf, body: {} });
    expect(en.body?.error?.code, en.raw).toBe('REAUTH_REQUIRED');
    await admin.query(`update auth_accounts set disabled_at = null where user_id = $1`, [USER.elena]);
    // nessuna azione è avvenuta
    expect((await admin.query(`select disabled_at from auth_accounts where user_id = $1`, [USER.roberto])).rows[0].disabled_at).toBeNull();
  });

  it('POST /auth/reauthenticate: password e (con il secondo fattore attivo) codice; poi le azioni forti tornano possibili', async () => {
    const s = await adminLogin();
    await ageSessions(USER.fserra);
    // anti-CSRF come ogni richiesta che modifica
    expect((await req(app, 'POST', '/auth/reauthenticate', { cookie: s.cookie, body: { password: DEMO_PASSWORD } })).status).toBe(403);
    const noCode = await req(app, 'POST', '/auth/reauthenticate', { cookie: s.cookie, csrf: s.csrf, body: { password: DEMO_PASSWORD } });
    expect(noCode.status).toBe(400);
    expect(noCode.body.error.details.issues[0].path).toBe('code');
    const badPw = await req(app, 'POST', '/auth/reauthenticate', { cookie: s.cookie, csrf: s.csrf, body: { password: 'Sbagliata-123456', code: totpAt(s.secret, currentStep()) } });
    expect(badPw.body.error.code).toBe('INVALID_CURRENT_PASSWORD');
    const badCode = await req(app, 'POST', '/auth/reauthenticate', { cookie: s.cookie, csrf: s.csrf, body: { password: DEMO_PASSWORD, code: '000000' } });
    expect(badCode.status).toBe(400);
    expect(badCode.body.error.code).toBe('INVALID_CODE');
    const ok = await req(app, 'POST', '/auth/reauthenticate', { cookie: s.cookie, csrf: s.csrf, body: { password: DEMO_PASSWORD, code: totpAt(s.secret, currentStep()) } });
    expect(ok.status, ok.raw).toBe(200);
    expect(new Date(ok.body.recentAuthUntil).getTime()).toBeGreaterThan(Date.now() + 200_000);
    // sessione e token invariati
    expect(setCookies(ok)).toHaveLength(0);
    expect((await req(app, 'POST', `/users/${USER.paolo}/invite`, { cookie: s.cookie, csrf: s.csrf, body: {} })).status).toBe(200);
    const audit = (await admin.query(`select 1 from audit_events where action = 'auth.reauthenticated' and entity_id = $1`, [USER.fserra])).rows;
    expect(audit).toHaveLength(1);
  });

  it('riautenticazione: 5 errori in parallelo → al più 4 valutati, poi 429 (stesso contatore del cambio password)', async () => {
    const c = await loginOk(EMAIL.chiara);
    const burst = await Promise.all(
      Array.from({ length: 12 }, (_, i) => req(app, 'POST', '/auth/reauthenticate', { cookie: c.cookie, csrf: c.csrf, body: { password: `Sbagliata-${i}-xxxxx` } })),
    );
    expect(burst.filter((r) => r.body?.error?.code === 'INVALID_CURRENT_PASSWORD').length).toBeLessThanOrEqual(4);
    expect(burst.every((r) => r.status === 400 || r.status === 429)).toBe(true);
  });
});

describe('T-167 cookie di dispositivo: scadenza lato server e revoca', () => {
  it('firma legata a utente ed epoca; scaduto, futuro o v1 → non valido', () => {
    const key = Buffer.alloc(32, 7);
    const now = Date.now();
    const t = newDeviceToken(key, 'u1', 3, now);
    expect(verifyDeviceToken(key, t, 'u1', 3, 86400, now)).toBeTruthy();
    expect(verifyDeviceToken(key, t, 'u1', 4, 86400, now)).toBeNull();
    expect(verifyDeviceToken(key, t, 'u2', 3, 86400, now)).toBeNull();
    expect(verifyDeviceToken(key, t, 'u1', 3, 86400, now + 86401_000)).toBeNull();
    expect(verifyDeviceToken(key, newDeviceToken(key, 'u1', 3, now + 3600_000), 'u1', 3, 86400, now)).toBeNull();
    const tampered = t.replace(/^v2\.[0-9a-z]+\./, `v2.${Math.floor(now / 1000 + 10).toString(36)}.`);
    expect(verifyDeviceToken(key, tampered, 'u1', 3, 86400, now)).toBeNull();
    expect(verifyDeviceToken(key, `v1.${'A'.repeat(22)}.${'B'.repeat(43)}`, 'u1', 3, 86400, now)).toBeNull();
  });

  it('il cambio password revoca i cookie emessi prima; il browser che cambia riceve un cookie nuovo', async () => {
    const e = await loginOk(EMAIL.elena);
    expect(e.device).toMatch(/^agh_device=v2\./);
    const chg = await req(app, 'POST', '/auth/password/change', { cookie: e.cookie, csrf: e.csrf, body: { currentPassword: DEMO_PASSWORD, newPassword: NEW_PASSWORD } });
    expect(chg.status, chg.raw).toBe(204);
    const fresh = deviceOf(chg);
    expect(fresh).toMatch(/^agh_device=v2\./);
    await lockEmail(EMAIL.elena);
    const old = await req(app, 'POST', '/auth/login', { cookie: e.device, body: { email: EMAIL.elena, password: NEW_PASSWORD } });
    expect(old.status, old.raw).toBe(429);
    const neu = await req(app, 'POST', '/auth/login', { cookie: fresh, body: { email: EMAIL.elena, password: NEW_PASSWORD } });
    expect(neu.status, neu.raw).toBe(200);
  });

  it('disattivazione (e riattivazione) e azzeramento del secondo fattore revocano i dispositivi', async () => {
    const r = await loginOk(EMAIL.roberto);
    const a = await adminLogin();
    // giro 19: Roberto è l'ultimo del vertice → conferma esplicita di che cosa resta scoperto. Giro 27: la
    // disattivazione di chi governa è in due persone (202), ma sessioni e dispositivi si chiudono subito
    // l'invito del test precedente ha lasciato una proposta in attesa per Roberto: chiusa qui
    await admin.query(`update role_proposals set status = 'cancelled', decided_at = now() where target_user_id = $1 and status = 'pending'`, [USER.roberto]);
    const d = await req(app, 'POST', `/users/${USER.roberto}/disable`, { cookie: a.cookie, csrf: a.csrf, body: { acknowledgeUncovered: true } });
    expect(d.status, JSON.stringify(d.body)).toBe(202);
    expect(d.body.sessionsClosed).toBeGreaterThanOrEqual(1);
    expect((await req(app, 'POST', `/role-proposals/${d.body.proposal.id}/reject`, { cookie: a.cookie, csrf: a.csrf, body: {} })).status).toBe(200);
    await lockEmail(EMAIL.roberto);
    expect((await req(app, 'POST', '/auth/login', { cookie: r.device, body: { email: EMAIL.roberto, password: DEMO_PASSWORD } })).status).toBe(429);
    const before = (await admin.query(`select device_epoch from auth_accounts where user_id = $1`, [USER.marco])).rows[0].device_epoch;
    expect((await req(app, 'POST', `/users/${USER.marco}/mfa/reset`, { cookie: a.cookie, csrf: a.csrf, body: {} })).status).toBe(204);
    const after = (await admin.query(`select device_epoch from auth_accounts where user_id = $1`, [USER.marco])).rows[0].device_epoch;
    expect(after).toBeGreaterThan(before);
  });

  it('«esci da tutti i dispositivi»: altre sessioni e cookie di dispositivo revocati; serve un’autenticazione recente', async () => {
    const one = await loginOk(EMAIL.chiara);
    const two = await loginOk(EMAIL.chiara);
    const out = await req(app, 'POST', '/auth/logout-everywhere', { cookie: one.cookie, csrf: one.csrf, body: {} });
    expect(out.status, out.raw).toBe(200);
    expect(out.body.sessionsClosed).toBeGreaterThanOrEqual(1);
    expect((await req(app, 'GET', '/auth/session', { cookie: two.cookie })).status).toBe(401);
    expect((await req(app, 'GET', '/auth/session', { cookie: one.cookie })).status).toBe(401);
    const now = cookieOf(out);
    expect((await req(app, 'GET', '/auth/session', { cookie: now })).status).toBe(200);
    await lockEmail(EMAIL.chiara);
    expect((await req(app, 'POST', '/auth/login', { cookie: two.device, body: { email: EMAIL.chiara, password: DEMO_PASSWORD } })).status).toBe(429);
    expect((await req(app, 'POST', '/auth/login', { cookie: deviceOf(out), body: { email: EMAIL.chiara, password: DEMO_PASSWORD } })).status).toBe(200);
    await admin.query('delete from auth_throttle');
    const stale = await loginOk(EMAIL.chiara);
    await ageSessions(USER.chiara);
    const denied = await req(app, 'POST', '/auth/logout-everywhere', { cookie: stale.cookie, csrf: stale.csrf, body: {} });
    expect(denied.body?.error?.code, denied.raw).toBe('REAUTH_REQUIRED');
  });
});

describe('T-168 security_events', () => {
  it('user agent senza caratteri di controllo C0/C1, di formato e separatori di riga', () => {
    const ch = (...cps: number[]) => String.fromCharCode(...cps);
    const ua = cleanUserAgent('prova' + ch(0x9b) + '31mROSSO' + ch(0x85) + 'riga' + ch(0xad) + 'x' + ch(0x2028) + 'y' + ch(0x2029) + 'z' + ch(0x202e) + 'abc' + ch(0x2066) + 'd' + ch(0x200b) + 'e' + ch(0xfeff) + 'f' + ch(0x1b) + '[0m' + ch(0xd800) + 'g')!;
    for (const c of ua) { const cp = c.codePointAt(0)!; expect(cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp === 0xad || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x2028 && cp <= 0x202e) || (cp >= 0x2060 && cp <= 0x206f) || cp === 0xfeff || (cp >= 0xd800 && cp <= 0xdfff), 'U+' + cp.toString(16)).toBe(false); }
    expect([...cleanUserAgent('a'.repeat(500))!]).toHaveLength(200);
  });

  it('tetto di righe nuove atomico anche con scritture parallele', async () => {
    const { db, pool } = createDb(TEST_DB);
    try {
      await admin.query(WIPE_SECURITY_EVENTS);
      const se = new SecurityEvents(db, Buffer.alloc(32, 1), 90, 5);
      await Promise.all(Array.from({ length: 40 }, (_, i) => se.write({ kind: 'auth.prova_parallela' }, `198.51.100.${i}`, 'ua')));
      // il tetto vale per finestra su tutti i tipi (eventi differiti di altre prove possono occupare qualche riga)
      const all = (await admin.query(`select kind, source_ip, count from security_events`)).rows;
      expect(all.filter((r: any) => r.source_ip !== '(oltre il limite)')).toHaveLength(5);
      const mine = all.filter((r: any) => r.kind === 'auth.prova_parallela');
      expect(mine.reduce((n: number, r: any) => n + r.count, 0)).toBe(40);
      expect(mine.filter((r: any) => r.source_ip === '(oltre il limite)')).toHaveLength(1);
    } finally {
      await pool.end();
    }
  });
});

describe('T-169 configurazione che spegne le protezioni', () => {
  const KEY = Buffer.alloc(32, 9).toString('base64');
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
  const BASE = { AUTH_MODE: undefined, AUTH_DEMO_MODE: undefined, AUTH_COOKIE_SECURE: undefined, TRUST_PROXY: undefined, /* T-179: valori del .env di sviluppo rifiutati in produzione */ RATE_LIMIT_MAX: undefined, REFERENCE_DATE: undefined, LOG_LEVEL: undefined, MAX_UPLOAD_BYTES: undefined, SECURITY_EVENTS_RETENTION_DAYS: undefined, SECURITY_EVENTS_MAX_NEW_PER_BUCKET: undefined, CORS_ORIGINS: undefined, AUTH_TRUSTED_ORIGINS: undefined, AUTH_PUBLIC_BASE_URL: undefined, AUTH_MFA_REQUIRED_ROLES: undefined, AUTH_CHALLENGE_TTL_SECONDS: undefined, AUTH_INVITE_TTL_HOURS: undefined, AUTH_RESET_TTL_MINUTES: undefined, AUTH_MFA_ENCRYPTION_KEY: KEY };

  it('TRUST_PROXY: reti più ampie di /8 (IPv4) o /32 (IPv6) rifiutate, «tutti» compreso', () => {
    for (const v of ['0.0.0.0/0', '::/0', '10.0.0.0/7', '2001::/16', '127.0.0.1, 0.0.0.0/0']) expect(() => parseTrustProxy(v), v).toThrow(/troppo ampia/);
    expect(parseTrustProxy('10.0.0.0/8, 2001:db8::/32, 192.0.2.10')).toEqual(['10.0.0.0/8', '2001:db8::/32', '192.0.2.10']);
  });

  it('in produzione rallentamento a 0, limiti spenti o enormi → avvio rifiutato; in sviluppo ammessi', () => {
    for (const [k, v] of [
      ['AUTH_IP_SLOWDOWN_MAX_MS', '0'],
      ['AUTH_IP_SLOWDOWN_BASE_MS', '0'],
      ['AUTH_MAX_FAILURES', '0'],
      ['AUTH_IP_MAX_FAILURES', '100000'],
      ['AUTH_LOCK_BASE_SECONDS', '0'],
    ]) {
      withEnv({ ...BASE, NODE_ENV: 'production', [k]: v }, () => {
        expect(() => assertSafeStartup(loadConfig()), `${k}=${v}`).toThrow(/Protezioni dell'accesso/);
      });
      withEnv({ ...BASE, NODE_ENV: 'development', [k]: v }, () => {
        expect(() => assertSafeStartup(loadConfig()), `${k}=${v} in sviluppo`).not.toThrow();
      });
    }
    withEnv({ ...BASE, NODE_ENV: 'production' }, () => expect(() => assertSafeStartup(loadConfig())).not.toThrow());
  });
});

describe('anti-CSRF: l’esenzione con challengeId non vale se c’è una sessione valida', () => {
  it('sessione valida + mfa/setup o mfa/enable con challengeId e senza token → 403 CSRF_INVALID; senza sessione → nessun controllo del token', async () => {
    const c = await loginOk(EMAIL.chiara);
    for (const p of ['/auth/mfa/setup', '/auth/mfa/enable']) {
      const r = await req(app, 'POST', p, { cookie: c.cookie, body: { challengeId: 'A'.repeat(43), code: '123456' } });
      expect(r.status, `${p}: ${r.raw}`).toBe(403);
      expect(r.body.error.code).toBe('CSRF_INVALID');
    }
    const noSession = await req(app, 'POST', '/auth/mfa/setup', { body: { challengeId: 'A'.repeat(43) } });
    expect(noSession.status).toBe(410);
  });
});

describe('0.9.4 storia del fornitore: recordedAt', () => {
  it('ogni elemento ha recordedAt (registrazione) accanto a occurredAt (data del fatto)', async () => {
    await upgradeVendors(TEST_ADMIN_DB, TEST_STORAGE);
    const list = (await call(app, 'GET', '/vendors', USER.fserra)).body as any[];
    const h = await call(app, 'GET', `/vendors/${list[0].id}/history?limit=20`, USER.fserra);
    expect(h.status).toBe(200);
    expect(h.body.items.length).toBeGreaterThan(0);
    for (const it of h.body.items) {
      expect(it.recordedAt).toEqual(expect.any(String));
      expect(Number.isNaN(Date.parse(it.recordedAt))).toBe(false);
      expect(it.occurredAt).toEqual(expect.any(String));
    }
    // un evento nuovo: registrazione = ora del database
    const before = Date.now() - 5000;
    const r = await call(app, 'POST', '/vendor-events', USER.chiara, {
      vendorId: list[0].id,
      occurredAt: '2026-11-20T10:00:00.000Z',
      what: 'Prova di registrazione tardiva',
      changeWithoutNotice: false,
      personalDataInvolved: 'no',
    });
    if (r.status === 201) {
      const h2 = await call(app, 'GET', `/vendors/${list[0].id}/history?limit=5`, USER.fserra);
      expect(Date.parse(h2.body.items[0].recordedAt)).toBeGreaterThanOrEqual(before);
    }
  });
});

void waitRows;
