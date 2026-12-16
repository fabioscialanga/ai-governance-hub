/**
 * Terza riprova OWASP (docs/sicurezza/06-verifica-owasp.md §0.2): T-170 (rotazioni che rinnovavano l'autenticazione
 * recente e la scadenza assoluta), T-171 (TRUST_PROXY per copertura complessiva e mappati IPv4; minimi di produzione),
 * T-172 (comando di recupero: solo credenziali del proprietario, registro completo).
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { assertSafeStartup, loadConfig, parseTrustProxy } from '../src/config.js';
import { freshApp, TEST_ADMIN_DB, TEST_DB, TENANT, USER } from './helpers.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createAdmin } from '../src/auth/create-admin.js';

const EMAIL = {
  fserra: 'franco.serra@alfa.example',
  chiara: 'chiara.bassi@alfa.example',
  elena: 'elena.marchi@alfa.example',
};
const NEW_PASSWORD = 'Lampione-Verde-Settembre-41';

let app: FastifyInstance;
let admin: pg.Pool;

type Res = { status: number; body: any; headers: Record<string, any>; raw: string };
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
const sessionLine = (r: Res) => {
  const sc = r.headers['set-cookie'];
  const line = (Array.isArray(sc) ? sc : sc ? [sc] : []).map(String).find((x) => /agh_session=/.test(x));
  expect(line, `cookie di sessione atteso: ${r.raw}`).toBeTruthy();
  return line!;
};
const cookieOf = (r: Res) => sessionLine(r).split(';')[0];
async function session(cookie: string) {
  const s = await req('GET', '/auth/session', { cookie });
  expect(s.status, s.raw).toBe(200);
  return { cookie, csrf: s.body.csrfToken as string, body: s.body };
}
async function loginOk(email: string, password = DEMO_PASSWORD) {
  const r = await req('POST', '/auth/login', { body: { email, password } });
  expect(r.status, r.raw).toBe(200);
  return session(cookieOf(r));
}
async function adminLogin() {
  await admin.query(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where user_id = $1`, [USER.fserra]);
  const r = await req('POST', '/auth/login', { body: { email: EMAIL.fserra, password: DEMO_PASSWORD } });
  expect(r.body.status, r.raw).toBe('mfa_setup_required');
  const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
  const en = await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } });
  expect(en.status, en.raw).toBe(200);
  return { ...(await session(cookieOf(en))), secret: setup.body.secret as string };
}
/** Ultima autenticazione di tutte le sessioni dell'utente spostata indietro (dentro o fuori la finestra di 5 minuti). */
async function authenticatedAgo(userId: string, seconds: number) {
  await admin.query(`update auth_sessions set created_at = now() - make_interval(secs => $2), reauthenticated_at = null where user_id = $1 and revoked_at is null`, [
    userId,
    seconds,
  ]);
}
const near = (a: string, b: string, ms = 1500) => Math.abs(Date.parse(a) - Date.parse(b)) <= ms;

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

describe('T-170 le rotazioni della sessione senza prova d’identità non rinnovano finestra né scadenza assoluta', () => {
  it('logout-everywhere: la sessione nuova eredita recentAuthUntil e expiresAt; la catena non supera la finestra', async () => {
    const s0 = await loginOk(EMAIL.chiara);
    // accesso di 4 minuti fa (ancora dentro la finestra di 5) e scadenza assoluta vicina
    await authenticatedAgo(USER.chiara, 240);
    await admin.query(`update auth_sessions set expires_at = now() + interval '20 minutes' where user_id = $1 and revoked_at is null`, [USER.chiara]);
    const before = (await session(s0.cookie)).body;
    expect(Date.parse(before.recentAuthUntil)).toBeLessThan(Date.now() + 61_000);

    const le = await req('POST', '/auth/logout-everywhere', { cookie: s0.cookie, csrf: s0.csrf, body: {} });
    expect(le.status, le.raw).toBe(200);
    const maxAge = Number(/Max-Age=(\d+)/.exec(sessionLine(le))![1]);
    expect(maxAge).toBeLessThanOrEqual(20 * 60);
    const s1 = await session(cookieOf(le));
    expect(near(s1.body.recentAuthUntil, before.recentAuthUntil), `${s1.body.recentAuthUntil} vs ${before.recentAuthUntil}`).toBe(true);
    expect(near(s1.body.expiresAt, before.expiresAt), `${s1.body.expiresAt} vs ${before.expiresAt}`).toBe(true);

    // l'ultima autenticazione esce dalla finestra: la sessione nata dalla rotazione non vale più come «recente»
    await admin.query(`update auth_sessions set reauthenticated_at = now() - interval '6 minutes' where user_id = $1 and revoked_at is null`, [USER.chiara]);
    const again = await req('POST', '/auth/logout-everywhere', { cookie: s1.cookie, csrf: s1.csrf, body: {} });
    expect(again.body?.error?.code, again.raw).toBe('REAUTH_REQUIRED');

    // una vera conferma dell'identità riapre la finestra, e la rotazione successiva la eredita (senza estenderla)
    const ok = await req('POST', '/auth/reauthenticate', { cookie: s1.cookie, csrf: s1.csrf, body: { password: DEMO_PASSWORD } });
    expect(ok.status, ok.raw).toBe(200);
    const le2 = await req('POST', '/auth/logout-everywhere', { cookie: s1.cookie, csrf: s1.csrf, body: {} });
    expect(le2.status, le2.raw).toBe(200);
    const s2 = await session(cookieOf(le2));
    expect(near(s2.body.recentAuthUntil, ok.body.recentAuthUntil)).toBe(true);
    expect(near(s2.body.expiresAt, before.expiresAt)).toBe(true);
  });

  it('amministratore: logout-everywhere non consente azioni forti oltre la finestra dell’ultimo accesso', async () => {
    const s = await adminLogin();
    await authenticatedAgo(USER.fserra, 280);
    const le = await req('POST', '/auth/logout-everywhere', { cookie: s.cookie, csrf: s.csrf, body: {} });
    expect(le.status, le.raw).toBe(200);
    const n = await session(cookieOf(le));
    // simulazione del tempo che passa: l'ultima autenticazione (ereditata) esce dalla finestra
    await admin.query(`update auth_sessions set reauthenticated_at = reauthenticated_at - interval '1 minute' where user_id = $1 and revoked_at is null`, [USER.fserra]);
    const inv = await req('POST', `/users/${USER.roberto}/invite`, { cookie: n.cookie, csrf: n.csrf, body: {} });
    expect(inv.body?.error?.code, inv.raw).toBe('REAUTH_REQUIRED');
  });

  it('cambio password senza secondo fattore = prova completa (finestra nuova); con il secondo fattore attivo la sessione eredita', async () => {
    const e = await loginOk(EMAIL.elena);
    await authenticatedAgo(USER.elena, 600);
    const chg = await req('POST', '/auth/password/change', { cookie: e.cookie, csrf: e.csrf, body: { currentPassword: DEMO_PASSWORD, newPassword: NEW_PASSWORD } });
    expect(chg.status, chg.raw).toBe(204);
    const en = await session(cookieOf(chg));
    expect(Date.parse(en.body.recentAuthUntil)).toBeGreaterThan(Date.now() + 200_000);

    const f = await adminLogin();
    await authenticatedAgo(USER.fserra, 600);
    await admin.query(`update auth_sessions set expires_at = now() + interval '30 minutes' where user_id = $1 and revoked_at is null`, [USER.fserra]);
    const before = (await session(f.cookie)).body;
    const chg2 = await req('POST', '/auth/password/change', { cookie: f.cookie, csrf: f.csrf, body: { currentPassword: DEMO_PASSWORD, newPassword: NEW_PASSWORD } });
    expect(chg2.status, chg2.raw).toBe(204);
    const fn = await session(cookieOf(chg2));
    expect(near(fn.body.recentAuthUntil, before.recentAuthUntil)).toBe(true);
    expect(Date.parse(fn.body.recentAuthUntil)).toBeLessThan(Date.now());
    expect(near(fn.body.expiresAt, before.expiresAt)).toBe(true);
    const inv = await req('POST', `/users/${USER.roberto}/invite`, { cookie: fn.cookie, csrf: fn.csrf, body: {} });
    expect(inv.body?.error?.code, inv.raw).toBe('REAUTH_REQUIRED');
  });

  it('un accesso nuovo resta una prova completa: finestra e scadenza assoluta nuove', async () => {
    const s = await loginOk(EMAIL.chiara);
    expect(Date.parse(s.body.recentAuthUntil)).toBeGreaterThan(Date.now() + 200_000);
    expect(Date.parse(s.body.expiresAt)).toBeGreaterThan(Date.now() + 7 * 3600_000);
  });
});

describe('T-171 configurazione', () => {
  const rejected = (v: string) => {
    try {
      parseTrustProxy(v);
      return false;
    } catch {
      return true;
    }
  };

  it('TRUST_PROXY: IPv4 mappati in IPv6 valgono come IPv4; conta la copertura complessiva dell’elenco', () => {
    const all8 = Array.from({ length: 256 }, (_, i) => `${i}.0.0.0/8`).join(',');
    const v6x3 = '2001:db8::/32,2001:db9::/32,2001:dba::/32';
    expect({
      mapped96: rejected('::ffff:0:0/96'),
      mapped96dotted: rejected('::ffff:0.0.0.0/96'),
      mapped97: rejected('::ffff:0:0/97'),
      v6CoversMapped: rejected('::/32'),
      all8: rejected(all8),
      three8: rejected('10.0.0.0/8,11.0.0.0/8,12.0.0.0/8'),
      v6x3: rejected(v6x3),
      malformed: rejected('1::2::3'),
      malformedPrefix: rejected('10.0.0.0/33'),
      hops: rejected('2'),
    }).toEqual({
      mapped96: true,
      mapped96dotted: true,
      mapped97: true,
      v6CoversMapped: true,
      all8: true,
      three8: true,
      v6x3: true,
      malformed: true,
      malformedPrefix: true,
      hops: true,
    });
    for (const ok of ['::ffff:10.0.0.0/104', '::ffff:192.0.2.10', '10.0.0.0/8, 172.16.0.0/12', '10.0.0.0/8, 2001:db8::/32, 192.0.2.10', 'loopback, linklocal, uniquelocal', '::1', 'fe80::1/64', '2001:db8::/32,2001:db9::/32']) {
      expect(() => parseTrustProxy(ok), ok).not.toThrow();
    }
  });

  it('in produzione coda, attesa, posti, tetto globale e blocco devono avere valori sensati; in sviluppo ammessi', () => {
    const KEY = Buffer.alloc(32, 9).toString('base64');
    const BASE = { AUTH_MODE: undefined, AUTH_DEMO_MODE: undefined, AUTH_COOKIE_SECURE: undefined, TRUST_PROXY: undefined, /* T-179: valori del .env di sviluppo rifiutati in produzione */ RATE_LIMIT_MAX: undefined, REFERENCE_DATE: undefined, LOG_LEVEL: undefined, MAX_UPLOAD_BYTES: undefined, SECURITY_EVENTS_RETENTION_DAYS: undefined, SECURITY_EVENTS_MAX_NEW_PER_BUCKET: undefined, CORS_ORIGINS: undefined, AUTH_TRUSTED_ORIGINS: undefined, AUTH_PUBLIC_BASE_URL: undefined, AUTH_MFA_REQUIRED_ROLES: undefined, AUTH_CHALLENGE_TTL_SECONDS: undefined, AUTH_INVITE_TTL_HOURS: undefined, AUTH_RESET_TTL_MINUTES: undefined, AUTH_MFA_ENCRYPTION_KEY: KEY };
    const withEnv = (vars: Record<string, string | undefined>, fn: () => void) => {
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
    };
    const cases: Array<Record<string, string>> = [
      { AUTH_IP_SLOWDOWN_QUEUE: '0' },
      { AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS: '0' },
      { AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS: '999' },
      { AUTH_IP_SLOWDOWN_CONCURRENCY: '100000' },
      { AUTH_SLOWDOWN_GLOBAL_MAX: '1' },
      { AUTH_SLOWDOWN_GLOBAL_MAX: '99' },
      { AUTH_LOCK_BASE_SECONDS: '1', AUTH_LOCK_MAX_SECONDS: '1' },
      { AUTH_LOCK_MAX_SECONDS: '59' },
    ];
    for (const vars of cases) {
      withEnv({ ...BASE, NODE_ENV: 'production', ...vars }, () => expect(() => assertSafeStartup(loadConfig()), JSON.stringify(vars)).toThrow(/Protezioni dell'accesso/));
      withEnv({ ...BASE, NODE_ENV: 'development', ...vars }, () => expect(() => assertSafeStartup(loadConfig()), `${JSON.stringify(vars)} in sviluppo`).not.toThrow());
    }
    // (T-173: l'attesa minima in coda è salita a 5000 ms)
    withEnv({ ...BASE, NODE_ENV: 'production', AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS: '5000', AUTH_SLOWDOWN_GLOBAL_MAX: '100', AUTH_LOCK_MAX_SECONDS: '60' }, () =>
      expect(() => assertSafeStartup(loadConfig())).not.toThrow(),
    );
  });
});

describe('T-172 comando di recupero dell’amministratore', () => {
  it('con le credenziali applicative si rifiuta e non cambia nulla', async () => {
    const before = (await admin.query(`select device_epoch from auth_accounts where user_id = $1`, [USER.fserra])).rows[0].device_epoch;
    await expect(createAdmin(TEST_DB, { tenant: TENANT.alfa, email: EMAIL.fserra, resetMfa: true })).rejects.toThrow(/proprietario/);
    const after = (await admin.query(`select device_epoch from auth_accounts where user_id = $1`, [USER.fserra])).rows[0].device_epoch;
    expect(after).toBe(before);
  });

  it('con il proprietario: azzera il secondo fattore, annulla le sfide aperte e lo registra con chi lo ha eseguito', async () => {
    // sfida aperta dell'amministratore (accesso a metà)
    await admin.query(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null where user_id = $1`, [USER.fserra]);
    // (la password può essere quella cambiata nel test di T-170)
    let l = await req('POST', '/auth/login', { body: { email: EMAIL.fserra, password: NEW_PASSWORD } });
    if (l.body?.status !== 'mfa_setup_required') l = await req('POST', '/auth/login', { body: { email: EMAIL.fserra, password: DEMO_PASSWORD } });
    expect(l.body.status, l.raw).toBe('mfa_setup_required');
    const r = await createAdmin(TEST_ADMIN_DB, { tenant: TENANT.alfa, email: EMAIL.fserra, resetMfa: true });
    expect(r.purpose).toBe('reset');
    const open = (await admin.query(`select count(*)::int n from auth_challenges where user_id = $1 and consumed_at is null`, [USER.fserra])).rows[0].n;
    expect(open).toBe(0);
    const ev = (await admin.query(`select summary, after from audit_events where action = 'auth.admin_bootstrapped' and entity_id = $1 order by occurred_at desc limit 1`, [USER.fserra]))
      .rows[0];
    expect(ev.after).toMatchObject({ purpose: 'reset', resetMfa: true, dbUser: 'agh_owner', osUser: expect.any(String), host: expect.any(String) });
    expect(ev.summary).toMatch(/secondo fattore azzerato/);
    expect(JSON.stringify(ev.after)).not.toMatch(/imposta\//);
    // la sfida aperta non vale più
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: l.body.challengeId } });
    expect(setup.status, setup.raw).toBe(410);
  });
});
