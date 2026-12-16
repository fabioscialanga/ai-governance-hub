/**
 * Accesso vero (contratto auth-0.1.1): password Argon2id, sessioni lato server, CSRF, limitazione dei tentativi,
 * secondo fattore TOTP, collegamenti monouso, amministrazione degli accessi, modalità dimostrativa, assenza di segreti
 * in log e audit, isolamento RLS.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
// giro 20: ROLE_CONFIRM_REQUIRE_MFA è acceso sempre; qui chi conferma (Roberto nei dati di prova) non ha il secondo fattore,
// quindi lo spegniamo esplicitamente. Il caso predefinito (acceso) è provato in giro20-origins.
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { assertSafeStartup, DEMO_CONSENT_PHRASE, loadConfig, type AppConfig } from '../src/config.js';
import { freshApp, TENANT, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, USER, MAX_UPLOAD } from './helpers.js';
import { DEMO_PASSWORD, DEMO_TEMP_PASSWORD, DEV_RECOVERY_CODES, DEV_TOTP_SECRET, DEV_TOKENS } from '../src/seed/auth-demo.js';
import { base32Encode, currentStep, hotp, totpAt } from '../src/auth/totp.js';
import { hashPassword, needsRehash, verifyPassword, sha256hex } from '../src/auth/crypto.js';
import { passwordReasons } from '../src/auth/password-policy.js';

const EMAIL = {
  fserra: 'franco.serra@alfa.example',
  laura: 'laura.conti@alfa.example',
  marco: 'marco.rinaldi@alfa.example',
  giulia: 'giulia.moretti@alfa.example',
  sara: 'sara.vitale@alfa.example',
  paolo: 'paolo.greco@alfa.example',
  chiara: 'chiara.bassi@alfa.example',
  elena: 'elena.marchi@alfa.example',
  roberto: 'roberto.lombardi@alfa.example',
  luca: 'luca.bianchi@beta.example',
  anna: 'anna.ricci@beta.example',
};
const NEW_PASSWORD = 'Torre-di-vetro-sul-lago-77';

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: pg.Pool;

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
  o: { cookie?: string | null; csrf?: string; body?: unknown; headers?: Record<string, string>; demo?: string } = {},
): Promise<Res> {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers['x-csrf-token'] = o.csrf;
  if (o.demo) headers['x-demo-user'] = o.demo;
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

/** Coppia nome=valore del cookie di sessione impostato dalla risposta. */
function cookieOf(r: Res): string {
  const sc = r.headers['set-cookie'];
  const line = (Array.isArray(sc) ? sc : [sc]).find((x: string) => /agh_session=/.test(String(x)));
  expect(line, 'cookie di sessione atteso').toBeTruthy();
  return String(line).split(';')[0];
}

/** Coppia nome=valore del cookie di dispositivo riconosciuto (T-154/T-156), se presente. */
function deviceCookieOf(r: Res): string | null {
  const sc = r.headers['set-cookie'];
  const line = (Array.isArray(sc) ? sc : [sc]).find((x: string) => /agh_device=/.test(String(x)));
  return line ? String(line).split(';')[0] : null;
}

async function session(a: FastifyInstance, cookie: string) {
  const r = await req(a, 'GET', '/auth/session', { cookie });
  expect(r.status, r.raw).toBe(200);
  return r.body as { csrfToken: string; mustChangePassword: boolean; mfa: { enabled: boolean; required: boolean }; user: any; expiresAt: string };
}

async function login(a: FastifyInstance, email: string, password = DEMO_PASSWORD) {
  return req(a, 'POST', '/auth/login', { body: { email, password } });
}

/** Accesso completo per un account senza secondo fattore. */
async function loginOk(a: FastifyInstance, email: string, password = DEMO_PASSWORD) {
  const r = await login(a, email, password);
  expect(r.status, r.raw).toBe(200);
  expect(r.body.status).toBe('ok');
  const cookie = cookieOf(r);
  return { cookie, csrf: (await session(a, cookie)).csrfToken };
}

/** Accesso con attivazione obbligata del secondo fattore: restituisce cookie, csrf e segreto. */
async function loginWithSetup(a: FastifyInstance, email: string) {
  const r = await login(a, email);
  expect(r.body.status, r.raw).toBe('mfa_setup_required');
  const setup = await req(a, 'POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
  expect(setup.status, setup.raw).toBe(200);
  const en = await req(a, 'POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep()) } });
  expect(en.status, en.raw).toBe(200);
  const cookie = cookieOf(en);
  return { cookie, csrf: (await session(a, cookie)).csrfToken, secret: setup.body.secret as string, recoveryCodes: en.body.recoveryCodes as string[] };
}

async function resetThrottle() {
  await admin.query('delete from auth_throttle');
}

const median = (xs: number[]) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
  appDb = new pg.Pool({ connectionString: TEST_DB, max: 2 });
});
afterAll(async () => {
  await admin?.end();
  await appDb?.end();
  await app?.close();
});
beforeEach(resetThrottle);

describe('primitive', () => {
  it('TOTP: vettore di prova RFC 6238 (SHA-1, T=59 s → 94287082, 6 cifre 287082)', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(totpAt(secret, Math.floor(59 / 30))).toBe('287082');
    expect(hotp(Buffer.from('12345678901234567890'), 0)).toBe('755224'); // RFC 4226, appendice D
  });

  it('Argon2id in formato PHC con i parametri OWASP; verifica e richiesta di ricalcolo', async () => {
    const p = { memoryKiB: 19456, passes: 2, parallelism: 1 };
    const h = await hashPassword('una frase abbastanza lunga', p);
    expect(h).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword('una frase abbastanza lunga', h, p)).toBe(true);
    expect(await verifyPassword('una frase abbastanza lungA', h, p)).toBe(false);
    expect(needsRehash(h, p)).toBe(false);
    expect(needsRehash(h, { ...p, passes: 3 })).toBe(true);
    expect(await verifyPassword('x', 'non-un-hash', p)).toBe(false);
  });

  it('regole della password: lunghezza, comuni, e-mail/nome; nessuna regola di composizione', () => {
    const pol = { minLength: 12, maxLength: 128 };
    const ctx = { email: 'laura.conti@alfa.example', name: 'Laura Conti' };
    expect(passwordReasons('corta', ctx, pol)).toContain('TOO_SHORT');
    expect(passwordReasons('a'.repeat(129), ctx, pol)).toEqual(['TOO_LONG']);
    expect(passwordReasons('Password2026!', ctx, pol)).toContain('TOO_COMMON');
    expect(passwordReasons('123456789012', ctx, pol)).toContain('TOO_COMMON');
    expect(passwordReasons('abababababab', ctx, pol)).toContain('TOO_COMMON');
    expect(passwordReasons(DEMO_PASSWORD, ctx, pol)).toContain('TOO_COMMON');
    expect(passwordReasons('conti-mare-e-vento', ctx, pol)).toContain('CONTAINS_EMAIL');
    expect(passwordReasons('xx laura.conti@alfa.example', ctx, pol)).toContain('CONTAINS_EMAIL');
    // solo minuscole, senza cifre né simboli: va bene se lunga e non comune
    expect(passwordReasons('cavalli bianchi sul ponte', ctx, pol)).toEqual([]);
  });
});

describe('configurazione e modalità dimostrativa', () => {
  it('GET /auth/config: modalità demo accesa nei test, politica della password; Cache-Control no-store', async () => {
    const r = await req(app, 'GET', '/auth/config');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ demoMode: true, passwordPolicy: { minLength: 12 }, mfa: { available: true } });
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('avvio fail closed: produzione senza chiave MFA o con demo senza consenso non parte', () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    const prod = (o: Partial<AppConfig>, k: string | null) => {
      // T-179: valori validi in produzione al posto di quelli del .env di sviluppo (limite di richieste alto, data simulata)
      const c = loadConfig({ nodeEnv: 'production', host: '0.0.0.0', authMode: '', rateLimitMax: 300, referenceDate: null, logLevel: 'info', ...o });
      return { ...c, auth: { ...c.auth, mfaEncryptionKey: k } };
    };
    expect(() => assertSafeStartup(prod({}, null))).toThrow(/AUTH_MFA_ENCRYPTION_KEY/);
    expect(() => assertSafeStartup(prod({}, key))).not.toThrow();
    expect(() => assertSafeStartup(prod({}, 'corta'))).toThrow(/32 byte/);
    expect(() => assertSafeStartup(prod({ authDemoMode: true }, key))).toThrow(/consenso/);
    expect(() => assertSafeStartup(prod({ authDemoMode: true, authDemoConsent: DEMO_CONSENT_PHRASE }, key))).not.toThrow();
    // in produzione la demo è spenta per impostazione predefinita e il cookie è Secure con prefisso __Host-
    const c = prod({}, key);
    expect(c.auth.cookieSecure).toBe(true);
  });

  it('modalità demo spenta: X-Demo-User rifiutato sempre (401), /demo-users 404, accesso con password funzionante', async () => {
    const off = await buildApp(testCfg({ authDemoMode: false }));
    try {
      expect((await req(off, 'GET', '/me', { demo: USER.fserra })).status).toBe(401);
      expect((await req(off, 'GET', '/systems', { demo: USER.fserra })).status).toBe(401);
      expect((await req(off, 'GET', '/auth/config', { demo: USER.fserra })).status).toBe(401);
      expect((await req(off, 'GET', '/demo-users')).status).toBe(404);
      const cfgRes = await req(off, 'GET', '/auth/config');
      expect(cfgRes.body.demoMode).toBe(false);
      const s = await loginOk(off, EMAIL.chiara);
      const me = await req(off, 'GET', '/me', { cookie: s.cookie });
      expect(me.status).toBe(200);
      expect(me.body.authMethod).toBe('password');
      // anche con una sessione valida l'header demo è rifiutato
      expect((await req(off, 'GET', '/me', { cookie: s.cookie, demo: USER.fserra })).status).toBe(401);
    } finally {
      await off.close();
    }
  });

  it('modalità demo accesa: X-Demo-User funziona come prima; con la sessione vince la sessione', async () => {
    expect((await req(app, 'GET', '/me', { demo: USER.fserra })).body.authMethod).toBe('demo');
    const s = await loginOk(app, EMAIL.chiara);
    const me = await req(app, 'GET', '/me', { cookie: s.cookie, demo: USER.fserra });
    expect(me.body).toMatchObject({ id: USER.chiara, authMethod: 'password' });
  });

  it('cookie in produzione: __Host-, Secure, HttpOnly, SameSite=Lax, Path=/', async () => {
    const sec = await buildApp(testCfg({}, { cookieSecure: true }));
    try {
      const r = await login(sec, EMAIL.chiara);
      const line = String([r.headers['set-cookie']].flat()[0]);
      expect(line).toMatch(/^__Host-agh_session=[A-Za-z0-9_-]{43};/);
      for (const attr of ['Path=/', 'HttpOnly', 'SameSite=Lax', 'Secure']) expect(line).toContain(attr);
      expect(line).not.toMatch(/Domain=/i);
    } finally {
      await sec.close();
    }
  });
});

describe('accesso con password', () => {
  it('accesso riuscito: cookie HttpOnly/SameSite=Lax senza Secure in sviluppo; nel database solo l’hash del token', async () => {
    const r = await login(app, '  Chiara.Bassi@ALFA.example ');
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toEqual({ status: 'ok' });
    const line = String([r.headers['set-cookie']].flat()[0]);
    expect(line).toMatch(/^agh_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/);
    const token = cookieOf(r).split('=')[1];
    const rows = (await admin.query('select token_hash from auth_sessions where user_id = $1', [USER.chiara])).rows;
    expect(rows.some((x) => x.token_hash === sha256hex(token))).toBe(true);
    expect(rows.some((x) => x.token_hash === token)).toBe(false);
    const s = await session(app, cookieOf(r));
    expect(s.user).toMatchObject({ id: USER.chiara, email: EMAIL.chiara, roles: ['procurement'], tenantId: TENANT.alfa, tenantName: expect.any(String) });
    expect(s.mfa).toEqual({ enabled: false, required: false });
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('nessuna enumerazione: e-mail inesistente, password sbagliata e account invitato → stessa risposta', async () => {
    const a = await login(app, 'nessuno@alfa.example', 'Una-password-qualsiasi');
    const b = await login(app, EMAIL.elena, 'Una-password-qualsiasi');
    const c = await login(app, EMAIL.sara, 'Una-password-qualsiasi');
    for (const r of [a, b, c]) {
      expect(r.status).toBe(401);
      expect(r.body).toEqual(a.body);
      expect(r.headers['set-cookie']).toBeUndefined();
    }
    expect(a.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('nessuna enumerazione nei tempi: e-mail inesistente e password sbagliata costano lo stesso (hash fittizio)', async () => {
    const known: number[] = [];
    const unknown: number[] = [];
    for (let i = 0; i < 7; i++) {
      await resetThrottle();
      let t = performance.now();
      await login(app, EMAIL.roberto, `Sbagliata-${i}-xxxxxx`);
      known.push(performance.now() - t);
      t = performance.now();
      await login(app, `inesistente${i}@alfa.example`, `Sbagliata-${i}-xxxxxx`);
      unknown.push(performance.now() - t);
    }
    const mk = median(known);
    const mu = median(unknown);
    expect(mu, `noto ${mk.toFixed(1)} ms, ignoto ${mu.toFixed(1)} ms`).toBeGreaterThan(mk * 0.6);
    expect(mu, `noto ${mk.toFixed(1)} ms, ignoto ${mu.toFixed(1)} ms`).toBeLessThan(mk * 1.6);
    // il costo è dominato da Argon2id anche per l'e-mail inesistente
    expect(mu).toBeGreaterThan(10);
  });

  it('account disattivato: 423 solo con la password giusta, altrimenti 401', async () => {
    expect((await login(app, EMAIL.giulia, 'Sbagliatissima-123')).body.error.code).toBe('INVALID_CREDENTIALS');
    const r = await login(app, EMAIL.giulia);
    expect(r.status).toBe(423);
    expect(r.body.error.code).toBe('ACCOUNT_DISABLED');
    expect(r.headers['set-cookie']).toBeUndefined();
  });

  it('corpo non valido → 400', async () => {
    expect((await req(app, 'POST', '/auth/login', { body: { email: 'x' } })).status).toBe(400);
    expect((await req(app, 'POST', '/auth/login', { body: { email: EMAIL.chiara, password: 5 } })).status).toBe(400);
  });
});

describe('limitazione dei tentativi', () => {
  it('5 errori sulla stessa e-mail → 429 con retryAfterSeconds e Retry-After; poi anche la password giusta è bloccata', async () => {
    for (let i = 1; i <= 4; i++) expect((await login(app, EMAIL.elena, `Errata-${i}-aaaaaa`)).status).toBe(401);
    const fifth = await login(app, EMAIL.elena, 'Errata-5-aaaaaa');
    expect(fifth.status).toBe(429);
    expect(fifth.body.error.code).toBe('TOO_MANY_ATTEMPTS');
    expect(fifth.body.error.details.retryAfterSeconds).toBe(60);
    expect(fifth.headers['retry-after']).toBe('60');
    const blocked = await login(app, EMAIL.elena);
    expect(blocked.status).toBe(429);
    expect(blocked.headers['set-cookie']).toBeUndefined();
  });

  it('blocco progressivo (60 s, poi 120 s) e mai permanente: a blocco scaduto si rientra', async () => {
    for (let i = 0; i < 5; i++) await login(app, EMAIL.elena, `Errata-${i}-bbbbbb`);
    await admin.query(`update auth_throttle set locked_until = now() - interval '1 second'`);
    for (let i = 0; i < 4; i++) expect((await login(app, EMAIL.elena, `Errata-${i}-cccccc`)).status).toBe(401);
    const second = await login(app, EMAIL.elena, 'Errata-x-cccccc');
    expect(second.body.error.details.retryAfterSeconds).toBe(120);
    await admin.query(`update auth_throttle set locked_until = now() - interval '1 second'`);
    expect((await login(app, EMAIL.elena)).status).toBe(200);
  });

  it('anche le e-mail inesistenti si bloccano (nessuna differenza)', async () => {
    let last: Res | null = null;
    for (let i = 0; i < 5; i++) last = await login(app, 'fantasma@alfa.example', `Errata-${i}-dddddd`);
    expect(last!.status).toBe(429);
  });

  it('limite per indirizzo IP su e-mail diverse: oltre il limite RALLENTA ma non blocca chi ha la password giusta (T-154)', async () => {
    const strict = await buildApp(testCfg({}, { ipMaxFailures: 3, ipSlowdownBaseMs: 300, ipSlowdownMaxMs: 600 }));
    try {
      for (const e of ['a1', 'a2', 'a3']) expect((await login(strict, `${e}@alfa.example`, 'Errata-aaaaaaaa')).status).toBe(401);
      // oltre il limite: nessun 429 per l'indirizzo, ma un ritardo
      const t0 = performance.now();
      const slowFail = await login(strict, 'a4@alfa.example', 'Errata-aaaaaaaa');
      expect(slowFail.status).toBe(401);
      expect(performance.now() - t0).toBeGreaterThanOrEqual(280);
      // il titolare con la password giusta entra (dopo il ritardo), anche dallo stesso indirizzo
      const t1 = performance.now();
      const owner = await login(strict, EMAIL.chiara);
      expect(owner.status, owner.raw).toBe(200);
      expect(performance.now() - t1).toBeGreaterThanOrEqual(280);
    } finally {
      await strict.close();
    }
  });

  it('rallentamento per indirizzo (T-166): a posti pieni si attende in coda FIFO; 429 solo a coda piena; il dispositivo riconosciuto non è rallentato', async () => {
    const strict = await buildApp(testCfg({}, { ipMaxFailures: 1, ipSlowdownBaseMs: 800, ipSlowdownMaxMs: 800, ipSlowdownConcurrency: 1, ipSlowdownQueue: 1, ipSlowdownQueueWaitMs: 5000 }));
    try {
      const first = await login(strict, EMAIL.roberto);
      const device = deviceCookieOf(first);
      expect(device).toMatch(/^agh_device=v2\./);
      expect((await login(strict, 'b1@alfa.example', 'Errata-bbbbbbbb')).status).toBe(401);
      // un posto e un posto in coda: il secondo attende (non 429), il terzo trova la coda piena → 429
      const burst = await Promise.all(['b2', 'b3', 'b4'].map((e) => login(strict, `${e}@alfa.example`, 'Errata-bbbbbbbb')));
      expect(burst.map((r) => r.status).sort()).toEqual([401, 401, 429]);
      const t0 = performance.now();
      const known = await req(strict, 'POST', '/auth/login', { cookie: device, body: { email: EMAIL.roberto, password: DEMO_PASSWORD } });
      expect(known.status, known.raw).toBe(200);
      expect(performance.now() - t0).toBeLessThan(700);
    } finally {
      await strict.close();
    }
  });

  it('T-166: 10 utenti legittimi diversi entrano dallo stesso indirizzo mentre un attaccante martella con 12 richieste sempre in volo', async () => {
    const strict = await buildApp(testCfg({}, { ipMaxFailures: 1, ipSlowdownBaseMs: 300, ipSlowdownMaxMs: 300, ipSlowdownConcurrency: 4, ipSlowdownQueue: 64, ipSlowdownQueueWaitMs: 15000 }));
    let stop = false;
    let attacks = 0;
    const attacker = async (n: number) => {
      for (let i = 0; !stop; i++) {
        attacks++;
        await login(strict, `attacco-${n}-${i}@nessuno.example`, 'Errata-attacco-1');
      }
    };
    try {
      expect((await login(strict, 'innesco@nessuno.example', 'Errata-attacco-0')).status).toBe(401);
      const loops = Array.from({ length: 12 }, (_, n) => attacker(n));
      await new Promise((r) => setTimeout(r, 400));
      // dieci persone diverse (account non bloccati dagli altri test), nessun cookie di dispositivo
      const people = [EMAIL.chiara, EMAIL.roberto, EMAIL.elena, EMAIL.marco, EMAIL.giulia, EMAIL.paolo, EMAIL.laura, EMAIL.fserra, EMAIL.anna, EMAIL.luca];
      const res = await Promise.all(people.map((e) => login(strict, e, e === EMAIL.paolo ? DEMO_TEMP_PASSWORD : DEMO_PASSWORD)));
      stop = true;
      await Promise.all(loops);
      // nessuna persona respinta per il rallentamento: password accettata (200 «ok», «mfa_required», …) o 423 se disattivata
      for (const [i, r] of res.entries()) expect([200, 423], `${people[i]}: ${r.raw}`).toContain(r.status);
      expect(res.filter((r) => r.status === 429)).toHaveLength(0);
      expect(attacks).toBeGreaterThan(12);
    } finally {
      stop = true;
      await strict.close();
    }
  });

  it('T-155: 16 password in parallelo sulla stessa e-mail → al più 4 valutate (401), le altre 429 senza verifica', async () => {
    const burst = await Promise.all(Array.from({ length: 16 }, (_, i) => login(app, 'parallelo@alfa.example', `Errata-parallela-${i}`)));
    const st = burst.map((r) => r.status);
    expect(st.filter((s) => s === 401).length).toBeLessThanOrEqual(4);
    expect(st.filter((s) => s === 429).length).toBeGreaterThanOrEqual(12);
    expect(st.every((s) => s === 401 || s === 429)).toBe(true);
  });

  it('T-155: 20 codici TOTP in parallelo sulla stessa sfida → al più 4 valutati', async () => {
    const since = (await admin.query('select now() as t')).rows[0].t;
    const r = await login(app, EMAIL.laura);
    expect(r.body.status).toBe('mfa_required');
    const valid = new Set([-1, 0, 1].map((o) => totpAt(DEV_TOTP_SECRET, currentStep() + o)));
    const codes: string[] = [];
    for (let i = 0; codes.length < 20; i++) {
      const c = String((271_829 + i * 7_919) % 1_000_000).padStart(6, '0');
      if (!valid.has(c)) codes.push(c);
    }
    const burst = await Promise.all(codes.map((code) => req(app, 'POST', '/auth/mfa/verify', { body: { challengeId: r.body.challengeId, code } })));
    const invalid = burst.filter((x) => x.body?.error?.code === 'INVALID_CODE').length;
    expect(invalid).toBeLessThanOrEqual(4);
    expect(burst.every((x) => x.status === 401 || x.status === 429)).toBe(true);
    const fails = (await admin.query(`select count(*)::int n from audit_events where action = 'auth.mfa_failed' and entity_id = $1 and occurred_at >= $2`, [USER.laura, since])).rows[0].n;
    expect(fails).toBeLessThanOrEqual(5);
  });

  it('T-156: blocco provocato da un estraneo; il titolare con il cookie di dispositivo (accesso già riuscito) entra; senza cookie resta 429', async () => {
    const first = await login(app, EMAIL.elena);
    expect(first.status).toBe(200);
    const device = deviceCookieOf(first);
    expect(device).toBeTruthy();
    for (let i = 0; i < 5; i++) await login(app, EMAIL.elena, `Estraneo-${i}-xxxxxx`);
    expect((await login(app, EMAIL.elena)).status).toBe(429);
    const owner = await req(app, 'POST', '/auth/login', { cookie: device, body: { email: EMAIL.elena, password: DEMO_PASSWORD } });
    expect(owner.status, owner.raw).toBe(200);
    // il cookie vale solo per l'account con cui l'accesso era riuscito
    const other = await req(app, 'POST', '/auth/login', { cookie: device, body: { email: EMAIL.chiara, password: 'Errata-zzzzzzzz' } });
    expect(other.status).toBe(401);
    // un cookie di dispositivo con troppi errori torna «sconosciuto» (bloccato come gli altri)
    await resetThrottle();
    for (let i = 0; i < 5; i++) await req(app, 'POST', '/auth/login', { cookie: device, body: { email: EMAIL.elena, password: `Errata-dev-${i}-xx` } });
    for (let i = 0; i < 5; i++) await login(app, EMAIL.elena, `Estraneo-bis-${i}-xx`);
    expect((await req(app, 'POST', '/auth/login', { cookie: device, body: { email: EMAIL.elena, password: DEMO_PASSWORD } })).status).toBe(429);
    // un cookie inventato non vale
    expect((await req(app, 'POST', '/auth/login', { cookie: `agh_device=v1.${'A'.repeat(22)}.${'B'.repeat(43)}`, body: { email: EMAIL.elena, password: DEMO_PASSWORD } })).status).toBe(429);
    expect((await req(app, 'POST', '/auth/login', { cookie: `agh_device=v2.tq0000.${'A'.repeat(22)}.${'B'.repeat(43)}`, body: { email: EMAIL.elena, password: DEMO_PASSWORD } })).status).toBe(429);
  });

  it('password dimenticata: sempre 204 (esistente o no), poi 429 contro gli abusi; 400 se non è un’e-mail', async () => {
    expect((await req(app, 'POST', '/auth/password/forgot', { body: { email: 'non-email' } })).status).toBe(400);
    const r1 = await req(app, 'POST', '/auth/password/forgot', { body: { email: EMAIL.roberto } });
    const r2 = await req(app, 'POST', '/auth/password/forgot', { body: { email: 'chi.non.esiste@alfa.example' } });
    expect(r1.status).toBe(204);
    expect(r2.status).toBe(204);
    expect(r1.raw).toBe(r2.raw);
    let last: Res | null = null;
    for (let i = 0; i < 6; i++) last = await req(app, 'POST', '/auth/password/forgot', { body: { email: 'chi.non.esiste@alfa.example' } });
    expect(last!.status).toBe(429);
    expect(last!.body.error.details.retryAfterSeconds).toBeGreaterThan(0);
    // la richiesta per l'account esistente è registrata (dopo la risposta) e nessun collegamento è generato
    let ev: any[] = [];
    for (let i = 0; i < 20 && !ev.length; i++) {
      ev = (await admin.query(`select * from audit_events where action = 'auth.password_reset_requested' and entity_id = $1`, [USER.roberto])).rows;
      if (!ev.length) await new Promise((r) => setTimeout(r, 50));
    }
    expect(ev).toHaveLength(1);
    expect((await admin.query(`select count(*)::int n from auth_tokens where user_id = $1`, [USER.roberto])).rows[0].n).toBe(0);
  });
});

describe('sessione: rotazione, scadenze, uscita', () => {
  it('ogni accesso dà un identificativo nuovo e chiude quello presentato (anti-fixation)', async () => {
    const a = await loginOk(app, EMAIL.chiara);
    const r = await req(app, 'POST', '/auth/login', { cookie: a.cookie, body: { email: EMAIL.chiara, password: DEMO_PASSWORD } });
    const b = cookieOf(r);
    expect(b).not.toBe(a.cookie);
    expect((await req(app, 'GET', '/auth/session', { cookie: a.cookie })).status).toBe(401);
    expect((await req(app, 'GET', '/auth/session', { cookie: b })).status).toBe(200);
  });

  it('inattività: oltre il limite la sessione è chiusa; X-Activity: background non allunga la sessione', async () => {
    const s = await loginOk(app, EMAIL.chiara);
    const hash = sha256hex(s.cookie.split('=')[1]);
    await admin.query(`update auth_sessions set last_activity_at = now() - interval '10 minutes' where token_hash = $1`, [hash]);
    const before = (await admin.query('select last_activity_at from auth_sessions where token_hash = $1', [hash])).rows[0].last_activity_at;
    expect((await req(app, 'GET', '/notifications', { cookie: s.cookie, headers: { 'x-activity': 'background' } })).status).not.toBe(401);
    const after = (await admin.query('select last_activity_at from auth_sessions where token_hash = $1', [hash])).rows[0].last_activity_at;
    expect(after.getTime()).toBe(before.getTime());
    expect((await req(app, 'GET', '/auth/session', { cookie: s.cookie })).status).toBe(200);
    const touched = (await admin.query('select last_activity_at from auth_sessions where token_hash = $1', [hash])).rows[0].last_activity_at;
    expect(touched.getTime()).toBeGreaterThan(before.getTime());
    await admin.query(`update auth_sessions set last_activity_at = now() - interval '31 minutes' where token_hash = $1`, [hash]);
    const r = await req(app, 'GET', '/me', { cookie: s.cookie });
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('UNAUTHENTICATED');
    expect((await admin.query('select revoked_reason from auth_sessions where token_hash = $1', [hash])).rows[0].revoked_reason).toBe('idle');
  });

  it('scadenza assoluta: la sessione non si allunga oltre expiresAt', async () => {
    const s = await loginOk(app, EMAIL.chiara);
    const body = await session(app, s.cookie);
    const exp = new Date(body.expiresAt).getTime();
    expect(exp - Date.now()).toBeGreaterThan(8 * 3600_000 - 120_000);
    await req(app, 'GET', '/auth/session', { cookie: s.cookie });
    expect(new Date((await session(app, s.cookie)).expiresAt).getTime()).toBe(exp);
    await admin.query(`update auth_sessions set expires_at = now() - interval '1 second' where token_hash = $1`, [sha256hex(s.cookie.split('=')[1])]);
    expect((await req(app, 'GET', '/auth/session', { cookie: s.cookie })).status).toBe(401);
  });

  it('uscita: invalida lato server e cancella il cookie; idempotente senza sessione', async () => {
    const s = await loginOk(app, EMAIL.chiara);
    const r = await req(app, 'POST', '/auth/logout', { cookie: s.cookie, csrf: s.csrf });
    expect(r.status).toBe(204);
    expect(String([r.headers['set-cookie']].flat()[0])).toMatch(/agh_session=; .*Max-Age=0/);
    expect((await req(app, 'GET', '/me', { cookie: s.cookie })).status).toBe(401);
    expect((await req(app, 'POST', '/auth/logout')).status).toBe(204);
  });

  it('un token inventato o la sfida usata come cookie non aprono nulla', async () => {
    expect((await req(app, 'GET', '/me', { cookie: 'agh_session=' + 'A'.repeat(43) })).status).toBe(401);
    const r = await login(app, EMAIL.laura);
    expect(r.body.status).toBe('mfa_required');
    expect((await req(app, 'GET', '/me', { cookie: `agh_session=${r.body.challengeId}` })).status).toBe(401);
  });
});

describe('CSRF', () => {
  it('richiesta che modifica con il cookie: senza token o con token errato → 403 CSRF_INVALID', async () => {
    const s = await loginOk(app, EMAIL.chiara);
    const none = await req(app, 'POST', '/auth/logout', { cookie: s.cookie });
    expect(none.status).toBe(403);
    expect(none.body.error.code).toBe('CSRF_INVALID');
    expect((await req(app, 'POST', '/auth/logout', { cookie: s.cookie, csrf: s.csrf.slice(0, -2) + 'xx' })).status).toBe(403);
    const sys = await req(app, 'POST', '/systems', { cookie: s.cookie, body: { name: '[TEST] csrf' } });
    expect(sys.status).toBe(403);
    expect(sys.body.error.code).toBe('CSRF_INVALID');
    // la sessione resta valida
    expect((await req(app, 'GET', '/auth/session', { cookie: s.cookie })).status).toBe(200);
  });

  it('Origin o Sec-Fetch-Site di un altro sito → 403 anche con il token giusto; same-origin passa', async () => {
    const s = await loginOk(app, EMAIL.chiara);
    expect((await req(app, 'POST', '/auth/logout', { cookie: s.cookie, csrf: s.csrf, headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await req(app, 'POST', '/auth/logout', { cookie: s.cookie, csrf: s.csrf, headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await req(app, 'POST', '/auth/login', { body: { email: EMAIL.chiara, password: DEMO_PASSWORD }, headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await req(app, 'POST', '/auth/logout', { cookie: s.cookie, csrf: s.csrf, headers: { origin: 'http://localhost:5173', 'sec-fetch-site': 'same-origin' } })).status).toBe(204);
  });

  it('il token anti-CSRF cambia con la sessione (legato alla sessione)', async () => {
    const a = await loginOk(app, EMAIL.chiara);
    const b = await loginOk(app, EMAIL.chiara);
    expect(a.csrf).not.toBe(b.csrf);
    expect((await req(app, 'POST', '/auth/logout', { cookie: b.cookie, csrf: a.csrf })).status).toBe(403);
  });

  it('le richieste con X-Demo-User (header personalizzato) restano come prima', async () => {
    const r = await req(app, 'POST', '/systems', { demo: USER.fserra, body: { name: '[TEST] demo senza csrf', description: 'x' } });
    expect(r.status).not.toBe(403);
  });
});

describe('secondo fattore (TOTP)', () => {
  it('mfa_required → verify: codice errato 401, codice giusto apre la sessione, lo stesso codice non si riusa', async () => {
    const r = await login(app, EMAIL.laura);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('mfa_required');
    expect(r.headers['set-cookie']).toBeUndefined();
    const bad = await req(app, 'POST', '/auth/mfa/verify', { body: { challengeId: r.body.challengeId, code: '000000' } });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('INVALID_CODE');
    const code = totpAt(DEV_TOTP_SECRET, currentStep());
    const ok = await req(app, 'POST', '/auth/mfa/verify', { body: { challengeId: r.body.challengeId, code } });
    expect(ok.status, ok.raw).toBe(200);
    const s = await session(app, cookieOf(ok));
    expect(s.mfa).toEqual({ enabled: true, required: true });
    // la sfida è monouso
    expect((await req(app, 'POST', '/auth/mfa/verify', { body: { challengeId: r.body.challengeId, code } })).status).toBe(410);
    // riuso dello stesso codice in un nuovo accesso
    const again = await login(app, EMAIL.laura);
    const replay = await req(app, 'POST', '/auth/mfa/verify', { body: { challengeId: again.body.challengeId, code } });
    expect(replay.status).toBe(401);
  });

  it('codice di recupero: vale una volta (spazi, trattini e minuscole ignorati)', async () => {
    const r1 = await login(app, EMAIL.laura);
    const ok = await req(app, 'POST', '/auth/mfa/verify', { body: { challengeId: r1.body.challengeId, code: ' k7qf 2m9x ' } });
    expect(ok.status, ok.raw).toBe(200);
    const r2 = await login(app, EMAIL.laura);
    expect((await req(app, 'POST', '/auth/mfa/verify', { body: { challengeId: r2.body.challengeId, code: DEV_RECOVERY_CODES[0] } })).status).toBe(401);
  });

  it('5 codici errati → 429; sfida scaduta o sconosciuta → 410', async () => {
    const r = await login(app, EMAIL.laura);
    let last: Res | null = null;
    for (let i = 0; i < 5; i++) last = await req(app, 'POST', '/auth/mfa/verify', { body: { challengeId: r.body.challengeId, code: `00000${i}` } });
    expect(last!.status).toBe(429);
    expect(last!.body.error.details.retryAfterSeconds).toBeGreaterThan(0);
    // bloccato anche con una nuova sfida (limite per utente)
    const r2 = await login(app, EMAIL.laura);
    expect((await req(app, 'POST', '/auth/mfa/verify', { body: { challengeId: r2.body.challengeId, code: totpAt(DEV_TOTP_SECRET, currentStep() + 1) } })).status).toBe(429);
    await resetThrottle();
    const r3 = await login(app, EMAIL.laura);
    await admin.query(`update auth_challenges set expires_at = now() - interval '1 second' where id_hash = $1`, [sha256hex(r3.body.challengeId)]);
    expect((await req(app, 'POST', '/auth/mfa/verify', { body: { challengeId: r3.body.challengeId, code: '123456' } })).status).toBe(410);
    expect((await req(app, 'POST', '/auth/mfa/verify', { body: { challengeId: 'x'.repeat(43), code: '123456' } })).status).toBe(410);
  });

  it('obbligatorio per ruolo (CAIO) o per account: mfa_setup_required → setup → enable apre la sessione; segreto cifrato, codici solo hash', async () => {
    const r = await login(app, EMAIL.marco);
    expect(r.body.status).toBe('mfa_setup_required');
    // la sfida di attivazione non vale per verify né apre sessioni
    expect((await req(app, 'POST', '/auth/mfa/verify', { body: { challengeId: r.body.challengeId, code: '123456' } })).status).toBe(410);
    expect((await req(app, 'POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: '123456' } })).body.error.code).toBe('MFA_SETUP_MISSING');
    const setup = await req(app, 'POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    expect(setup.status).toBe(200);
    expect(setup.body.otpauthUri).toMatch(/^otpauth:\/\/totp\/AI%20Governance%20Hub%3Amarco\.rinaldi%40alfa\.example\?secret=[A-Z2-7]{32}&issuer=AI%20Governance%20Hub&algorithm=SHA1&digits=6&period=30$/);
    const wrong = await req(app, 'POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: '000000' } });
    expect(wrong.status).toBe(401);
    const en = await req(app, 'POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep()) } });
    expect(en.status, en.raw).toBe(200);
    expect(en.body.recoveryCodes).toHaveLength(10);
    expect(new Set(en.body.recoveryCodes).size).toBe(10);
    for (const c of en.body.recoveryCodes) expect(c).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect((await session(app, cookieOf(en))).mfa.enabled).toBe(true);
    const acc = (await admin.query('select mfa_secret_enc, mfa_pending_enc from auth_accounts where user_id = $1', [USER.marco])).rows[0];
    expect(acc.mfa_pending_enc).toBeNull();
    expect(acc.mfa_secret_enc).toMatch(/^v1\./);
    expect(acc.mfa_secret_enc).not.toContain(setup.body.secret);
    const codes = (await admin.query('select code_hash from auth_recovery_codes where user_id = $1', [USER.marco])).rows;
    expect(codes).toHaveLength(10);
    for (const c of en.body.recoveryCodes) expect(JSON.stringify(codes)).not.toContain(c.replace('-', ''));
    // CAIO: anche Franco (CAIO e amministratore) deve attivarlo
    expect((await login(app, EMAIL.fserra)).body.status).toBe('mfa_setup_required');
  });

  it('disattivazione: vietata se obbligatorio (403 MFA_REQUIRED); errori 400 su password e codice', async () => {
    const s = await loginWithSetup(app, EMAIL.anna);
    const r = await req(app, 'POST', '/auth/mfa/disable', { cookie: s.cookie, csrf: s.csrf, body: { password: DEMO_PASSWORD, code: '000000' } });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('MFA_REQUIRED');
    // per un ruolo non obbligato: attivazione da «Il mio accesso» e poi disattivazione
    const c = await loginOk(app, EMAIL.chiara);
    const setup = await req(app, 'POST', '/auth/mfa/setup', { cookie: c.cookie, csrf: c.csrf, body: {} });
    expect(setup.status).toBe(200);
    const noCsrf = await req(app, 'POST', '/auth/mfa/setup', { cookie: c.cookie, body: {} });
    expect(noCsrf.status).toBe(403);
    // auth-0.1.2 (T-157): dalla sessione l'attivazione richiede la password attuale
    const en = await req(app, 'POST', '/auth/mfa/enable', { cookie: c.cookie, csrf: c.csrf, body: { code: totpAt(setup.body.secret, currentStep()), currentPassword: DEMO_PASSWORD } });
    expect(en.status, en.raw).toBe(200);
    // rotazione della sessione al cambio del secondo fattore
    const rotated = cookieOf(en);
    expect(rotated).not.toBe(c.cookie);
    expect((await req(app, 'GET', '/auth/session', { cookie: c.cookie })).status).toBe(401);
    const csrf2 = (await session(app, rotated)).csrfToken;
    expect((await req(app, 'POST', '/auth/mfa/setup', { cookie: rotated, csrf: csrf2, body: {} })).body.error.code).toBe('MFA_ALREADY_ENABLED');
    const badPw = await req(app, 'POST', '/auth/mfa/disable', { cookie: rotated, csrf: csrf2, body: { password: 'Sbagliata-12345', code: '000000' } });
    expect(badPw.status).toBe(400);
    expect(badPw.body.error.code).toBe('INVALID_CURRENT_PASSWORD');
    const badCode = await req(app, 'POST', '/auth/mfa/disable', { cookie: rotated, csrf: csrf2, body: { password: DEMO_PASSWORD, code: '000000' } });
    expect(badCode.status).toBe(400);
    expect(badCode.body.error.code).toBe('INVALID_CODE');
    const off = await req(app, 'POST', '/auth/mfa/disable', { cookie: rotated, csrf: csrf2, body: { password: DEMO_PASSWORD, code: totpAt(setup.body.secret, currentStep() + 1) } });
    expect(off.status, off.raw).toBe(204);
    expect((await session(app, cookieOf(off))).mfa.enabled).toBe(false);
  });
});

describe('collegamenti e password', () => {
  it('token: valido (scopo ed e-mail), scaduto 410 con purpose, sconosciuto 404', async () => {
    const ok = await req(app, 'GET', `/auth/password/token/${DEV_TOKENS.inviteValid}`);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ purpose: 'invite', email: EMAIL.sara });
    const exp = await req(app, 'GET', `/auth/password/token/${DEV_TOKENS.inviteExpired}`);
    expect(exp.status).toBe(410);
    expect(exp.body.error).toMatchObject({ code: 'TOKEN_EXPIRED', details: { purpose: 'invite' } });
    expect((await req(app, 'GET', '/auth/password/token/sconosciuto-123456')).status).toBe(404);
    expect(ok.headers['cache-control']).toBe('no-store');
  });

  it('reset: password debole 400 con reasons; valida 204; il collegamento è monouso; l’invitata entra', async () => {
    const weak = await req(app, 'POST', '/auth/password/reset', { body: { token: DEV_TOKENS.inviteValid, newPassword: 'sara.vitale-12345' } });
    expect(weak.status).toBe(400);
    expect(weak.body.error.code).toBe('WEAK_PASSWORD');
    expect(weak.body.error.details.reasons).toContain('CONTAINS_EMAIL');
    const short = await req(app, 'POST', '/auth/password/reset', { body: { token: DEV_TOKENS.inviteValid, newPassword: 'corta' } });
    expect(short.body.error.details.reasons).toContain('TOO_SHORT');
    const ok = await req(app, 'POST', '/auth/password/reset', { body: { token: DEV_TOKENS.inviteValid, newPassword: NEW_PASSWORD } });
    expect(ok.status, ok.raw).toBe(204);
    expect((await req(app, 'POST', '/auth/password/reset', { body: { token: DEV_TOKENS.inviteValid, newPassword: NEW_PASSWORD } })).status).toBe(404);
    expect((await req(app, 'GET', `/auth/password/token/${DEV_TOKENS.inviteValid}`)).status).toBe(404);
    await loginOk(app, EMAIL.sara, NEW_PASSWORD);
  });

  it('reset chiude tutte le sessioni aperte dell’utente; SAME_AS_CURRENT', async () => {
    const s = await loginOk(app, EMAIL.sara, NEW_PASSWORD);
    const a = await loginAdminFranco();
    const inv = await req(app, 'POST', `/users/${USER.sara}/invite`, { cookie: a.cookie, csrf: a.csrf });
    expect(inv.status, inv.raw).toBe(200);
    expect(inv.body.purpose).toBe('reset');
    const token = inv.body.link.split('/password/imposta/')[1];
    const same = await req(app, 'POST', '/auth/password/reset', { body: { token, newPassword: NEW_PASSWORD } });
    expect(same.body.error.details.reasons).toContain('SAME_AS_CURRENT');
    expect((await req(app, 'POST', '/auth/password/reset', { body: { token, newPassword: 'Altra-frase-di-montagna-42' } })).status).toBe(204);
    expect((await req(app, 'GET', '/me', { cookie: s.cookie })).status).toBe(401);
  });

  it('password provvisoria: 403 PASSWORD_CHANGE_REQUIRED finché non si cambia; il cambio ruota la sessione e chiude le altre', async () => {
    const other = await loginOk(app, EMAIL.paolo, DEMO_TEMP_PASSWORD);
    const s = await loginOk(app, EMAIL.paolo, DEMO_TEMP_PASSWORD);
    expect((await session(app, s.cookie)).mustChangePassword).toBe(true);
    const me = await req(app, 'GET', '/me', { cookie: s.cookie });
    expect(me.status).toBe(403);
    expect(me.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const bad = await req(app, 'POST', '/auth/password/change', { cookie: s.cookie, csrf: s.csrf, body: { currentPassword: 'Sbagliata-00000', newPassword: NEW_PASSWORD } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_CURRENT_PASSWORD');
    const same = await req(app, 'POST', '/auth/password/change', { cookie: s.cookie, csrf: s.csrf, body: { currentPassword: DEMO_TEMP_PASSWORD, newPassword: DEMO_TEMP_PASSWORD } });
    expect(same.body.error.details.reasons).toContain('SAME_AS_CURRENT');
    const ok = await req(app, 'POST', '/auth/password/change', { cookie: s.cookie, csrf: s.csrf, body: { currentPassword: DEMO_TEMP_PASSWORD, newPassword: NEW_PASSWORD } });
    expect(ok.status, ok.raw).toBe(204);
    const fresh = cookieOf(ok);
    expect(fresh).not.toBe(s.cookie);
    expect((await req(app, 'GET', '/me', { cookie: s.cookie })).status).toBe(401);
    expect((await req(app, 'GET', '/me', { cookie: other.cookie })).status).toBe(401);
    expect((await req(app, 'GET', '/me', { cookie: fresh })).status).toBe(200);
  });

  it('il cambio password invalida i collegamenti di reimpostazione già emessi', async () => {
    const a = await loginAdminFranco();
    const inv = await req(app, 'POST', `/users/${USER.paolo}/invite`, { cookie: a.cookie, csrf: a.csrf });
    const token = inv.body.link.split('/password/imposta/')[1];
    expect((await req(app, 'GET', `/auth/password/token/${token}`)).status).toBe(200);
    const s = await loginOk(app, EMAIL.paolo, NEW_PASSWORD);
    expect((await req(app, 'POST', '/auth/password/change', { cookie: s.cookie, csrf: s.csrf, body: { currentPassword: NEW_PASSWORD, newPassword: 'Nuvole-basse-sul-colle-31' } })).status).toBe(204);
    expect((await req(app, 'GET', `/auth/password/token/${token}`)).status).toBe(404);
  });

  it('collegamento scaduto anche per reset → 410 con purpose', async () => {
    const a = await loginAdminFranco();
    // giro 19: per un ruolo di governo (Elena, auditor) il collegamento non torna a chi invita: qui una persona con ruolo ordinario
    const inv = await req(app, 'POST', `/users/${USER.marco}/invite`, { cookie: a.cookie, csrf: a.csrf });
    const token = inv.body.link.split('/password/imposta/')[1];
    await admin.query(`update auth_tokens set expires_at = now() - interval '1 second' where token_hash = $1`, [sha256hex(token)]);
    const r = await req(app, 'POST', '/auth/password/reset', { body: { token, newPassword: 'Nuvole-basse-sul-colle-31' } });
    expect(r.status).toBe(410);
    expect(r.body.error.details.purpose).toBe('reset');
  });
});

let fserraAdmin: { cookie: string; csrf: string } | null = null;
/**
 * Sessione dell'amministratore Franco: al primo uso accede attivando il secondo fattore (ruolo CAIO), poi riusa la
 * stessa sessione finché è valida (un codice TOTP non si riusa, quindi niente accessi ripetuti nello stesso passo).
 */
async function loginAdminFranco() {
  if (fserraAdmin && (await req(app, 'GET', '/auth/session', { cookie: fserraAdmin.cookie })).status === 200) return fserraAdmin;
  const s = await loginWithSetup(app, EMAIL.fserra);
  fserraAdmin = { cookie: s.cookie, csrf: s.csrf };
  return fserraAdmin;
}

describe('amministrazione degli accessi', () => {
  it('GET /users: solo gli utenti del proprio tenant, con stato e secondo fattore', async () => {
    const a = await loginAdminFranco();
    const r = await req(app, 'GET', '/users', { cookie: a.cookie });
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toHaveLength(11);
    expect(r.body.every((u: any) => u.email.endsWith('@alfa.example'))).toBe(true);
    const by = (id: string) => r.body.find((u: any) => u.id === id);
    expect(by(USER.fserra)).toMatchObject({ roles: ['caio', 'admin'], status: 'active', mfaEnabled: true });
    expect(by(USER.giulia).status).toBe('disabled');
    expect(by(USER.davide).status).toBe('invited');
    expect(by(USER.laura).mfaEnabled).toBe(true);
    expect(by(USER.fserra).lastLoginAt).toEqual(expect.any(String));
  });

  it('senza ruolo admin → 403; con X-Demo-User → 403; senza identità → 401', async () => {
    const c = await loginOk(app, EMAIL.chiara);
    expect((await req(app, 'GET', '/users', { cookie: c.cookie })).status).toBe(403);
    expect((await req(app, 'POST', `/users/${USER.davide}/invite`, { cookie: c.cookie, csrf: c.csrf })).status).toBe(403);
    expect((await req(app, 'GET', '/users', { demo: USER.fserra })).status).toBe(403);
    expect((await req(app, 'GET', '/users')).status).toBe(401);
  });

  it('isolamento: un utente di un altro tenant è 404 per ogni azione', async () => {
    const a = await loginAdminFranco();
    for (const path of [`/users/${USER.luca}/invite`, `/users/${USER.luca}/disable`, `/users/${USER.luca}/enable`, `/users/${USER.luca}/mfa/reset`]) {
      const r = await req(app, 'POST', path, { cookie: a.cookie, csrf: a.csrf });
      expect(r.status, path).toBe(404);
    }
    expect((await req(app, 'POST', `/users/non-un-id/invite`, { cookie: a.cookie, csrf: a.csrf })).status).toBe(404);
    expect((await loginOk(app, EMAIL.luca)).cookie).toBeTruthy();
  });

  it('invito: collegamento e scadenza; un nuovo invito annulla il precedente; 409 per utente disattivato', async () => {
    const a = await loginAdminFranco();
    const r1 = await req(app, 'POST', `/users/${USER.davide}/invite`, { cookie: a.cookie, csrf: a.csrf });
    expect(r1.status).toBe(200);
    expect(r1.body.link).toMatch(/^http:\/\/localhost:5173\/password\/imposta\/[A-Za-z0-9_-]{43}$/);
    expect(new Date(r1.body.expiresAt).getTime() - Date.now()).toBeGreaterThan(71 * 3600_000);
    const t1 = r1.body.link.split('/password/imposta/')[1];
    const r2 = await req(app, 'POST', `/users/${USER.davide}/invite`, { cookie: a.cookie, csrf: a.csrf });
    const t2 = r2.body.link.split('/password/imposta/')[1];
    expect((await req(app, 'GET', `/auth/password/token/${t1}`)).status).toBe(404);
    expect((await req(app, 'GET', `/auth/password/token/${t2}`)).body.purpose).toBe('invite');
    const dis = await req(app, 'POST', `/users/${USER.giulia}/invite`, { cookie: a.cookie, csrf: a.csrf });
    expect(dis.status).toBe(409);
    expect(dis.body.error.code).toBe('USER_DISABLED');
    expect((await admin.query('select token_hash from auth_tokens where token_hash = $1', [t2])).rows).toHaveLength(0);
  });

  it('disattivazione: non di sé stessi (409); chiude le sessioni e annulla gli inviti; riattivazione', async () => {
    const a = await loginAdminFranco();
    const self = await req(app, 'POST', `/users/${USER.fserra}/disable`, { cookie: a.cookie, csrf: a.csrf });
    expect(self.status).toBe(409);
    expect(self.body.error.code).toBe('CANNOT_DISABLE_SELF');
    const victim = await loginOk(app, EMAIL.chiara);
    const inv = await req(app, 'POST', `/users/${USER.chiara}/invite`, { cookie: a.cookie, csrf: a.csrf });
    const token = inv.body.link.split('/password/imposta/')[1];
    expect((await req(app, 'POST', `/users/${USER.chiara}/disable`, { cookie: a.cookie, csrf: a.csrf })).status).toBe(204);
    expect((await req(app, 'GET', '/me', { cookie: victim.cookie })).status).toBe(401);
    expect((await req(app, 'GET', `/auth/password/token/${token}`)).status).toBe(404);
    expect((await login(app, EMAIL.chiara)).status).toBe(423);
    expect((await req(app, 'POST', `/users/${USER.chiara}/enable`, { cookie: a.cookie, csrf: a.csrf })).status).toBe(204);
    expect((await login(app, EMAIL.chiara)).status).toBe(200);
  });

  it('azzeramento del secondo fattore: al prossimo accesso mfa_setup_required (ruolo obbligato)', async () => {
    const a = await loginAdminFranco();
    // giro 20 (T-218): Laura (Compliance) governa → l'azzeramento è una richiesta che conferma una seconda persona
    const r = await req(app, 'POST', `/users/${USER.laura}/mfa/reset`, { cookie: a.cookie, csrf: a.csrf });
    expect(r.status, r.raw).toBe(202);
    const rob = await loginOk(app, EMAIL.roberto);
    expect((await req(app, 'POST', `/role-proposals/${r.body.proposal.id}/confirm`, { cookie: rob.cookie, csrf: rob.csrf, body: {} })).status).toBe(200);
    expect((await login(app, EMAIL.laura)).body.status).toBe('mfa_setup_required');
    expect((await admin.query('select count(*)::int n from auth_recovery_codes where user_id = $1', [USER.laura])).rows[0].n).toBe(0);
  });

  it('e-mail di accesso unica in tutta l’istanza: invito su un’e-mail già usata da un altro account → 409 EMAIL_IN_USE', async () => {
    // utente del tenant Alfa con la stessa e-mail di un account di Beta (creato dal proprietario dello schema)
    const id = '20000000-0000-4000-8000-000000000999';
    await admin.query(`insert into users (id, tenant_id, name, email, role) values ($1, $2, 'Omonimo Beta', $3, 'board')`, [id, TENANT.alfa, EMAIL.luca]);
    const a = await loginAdminFranco();
    const r = await req(app, 'POST', `/users/${id}/invite`, { cookie: a.cookie, csrf: a.csrf });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('EMAIL_IN_USE');
  });
});

describe('isolamento a livello di database (RLS)', () => {
  it('agh_app vede solo gli account del tenant impostato, o la sola riga della chiave di ricerca', async () => {
    const c = await appDb.connect();
    try {
      await c.query('begin');
      expect((await c.query('select count(*)::int n from auth_accounts')).rows[0].n).toBe(0);
      expect((await c.query('select count(*)::int n from auth_sessions')).rows[0].n).toBe(0);
      await c.query(`select set_config('app.auth_lookup', $1, true)`, [EMAIL.luca]);
      const one = (await c.query('select user_id, tenant_id from auth_accounts')).rows;
      expect(one).toEqual([{ user_id: USER.luca, tenant_id: TENANT.beta }]);
      // con la sola chiave di ricerca non si scrive
      expect((await c.query(`update auth_accounts set is_admin = true where user_id = $1 returning user_id`, [USER.luca])).rows).toHaveLength(0);
      await c.query(`select set_config('app.auth_lookup', '', true)`);
      await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
      const alfa = (await c.query('select distinct tenant_id from auth_accounts')).rows;
      expect(alfa).toEqual([{ tenant_id: TENANT.alfa }]);
      await expect(
        c.query(`insert into auth_sessions (tenant_id, user_id, token_hash, expires_at) values ($1, $2, $3, now())`, [TENANT.beta, USER.luca, 'a'.repeat(64)]),
      ).rejects.toThrow(/row-level security/);
      await c.query('rollback');
      await c.query('begin');
      await expect(c.query('delete from auth_accounts')).rejects.toThrow(/permission denied/);
      await c.query('rollback');
    } finally {
      c.release();
    }
  });

  it('le tabelle dell’accesso hanno RLS FORCE e agh_app non ha BYPASSRLS', async () => {
    for (const t of ['auth_accounts', 'auth_sessions', 'auth_challenges', 'auth_tokens', 'auth_recovery_codes']) {
      const r = (await admin.query('select relrowsecurity, relforcerowsecurity from pg_class where relname = $1', [t])).rows[0];
      expect(r, t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    }
    expect((await admin.query(`select rolbypassrls, rolsuper from pg_roles where rolname = 'agh_app'`)).rows[0]).toEqual({ rolbypassrls: false, rolsuper: false });
  });
});

describe('nessun segreto in log e audit', () => {
  it('log delle richieste e registro: mai password, token, segreti o codici', async () => {
    const lines: string[] = [];
    const logged = await buildApp(testCfg({ logLevel: 'info' }), { logStream: { write: (m: string) => void lines.push(m) } });
    const secrets: string[] = [DEMO_PASSWORD, 'Password-sbagliata-777', NEW_PASSWORD];
    try {
      await login(logged, EMAIL.roberto, 'Password-sbagliata-777');
      const ok = await login(logged, EMAIL.roberto);
      const cookie = cookieOf(ok);
      secrets.push(cookie.split('=')[1]);
      const csrf = (await session(logged, cookie)).csrfToken;
      secrets.push(csrf);
      const st = await req(logged, 'POST', '/auth/mfa/setup', { cookie, csrf, body: {} });
      secrets.push(st.body.secret);
      const code = totpAt(st.body.secret, currentStep());
      const en = await req(logged, 'POST', '/auth/mfa/enable', { cookie, csrf, body: { code, currentPassword: DEMO_PASSWORD } });
      expect(en.status, en.raw).toBe(200);
      secrets.push(...en.body.recoveryCodes, ...en.body.recoveryCodes.map((c: string) => c.replace('-', '')));
      const a = await loginAdminFranco();
      const inv = await req(logged, 'POST', `/users/${USER.davide}/invite`, { cookie: a.cookie, csrf: a.csrf });
      const token = inv.body.link.split('/password/imposta/')[1];
      secrets.push(token);
      await req(logged, 'GET', `/auth/password/token/${token}`);
      await req(logged, 'POST', '/auth/password/reset', { body: { token, newPassword: NEW_PASSWORD } });
      await req(logged, 'POST', '/auth/password/forgot', { body: { email: EMAIL.roberto } });
      await new Promise((r) => setTimeout(r, 300));
    } finally {
      await logged.close();
    }
    const log = lines.join('\n');
    expect(log).toContain('/auth/password/token/[omesso]');
    for (const s of secrets) expect(log.includes(s), `segreto nei log: ${s.slice(0, 4)}…`).toBe(false);
    const audit = JSON.stringify((await admin.query(`select * from audit_events where action like 'auth.%'`)).rows);
    expect(audit).toContain('auth.login_failed');
    expect(audit).toContain('auth.login_succeeded');
    expect(audit).toContain('auth.mfa_enabled');
    expect(audit).toContain('auth.invite_issued');
    expect(audit).toContain('auth.invite_accepted');
    expect(audit).toContain('auth.logout');
    expect(audit).toContain('auth.login_locked');
    expect(audit).toContain('auth.user_disabled');
    expect(audit).toContain('auth.mfa_reset');
    expect(audit).toContain('auth.password_changed');
    expect(audit).toContain('auth.password_reset');
    for (const s of [...secrets, DEV_TOTP_SECRET, DEMO_TEMP_PASSWORD, ...DEV_RECOVERY_CODES, ...Object.values(DEV_TOKENS)]) {
      expect(audit.includes(s), `segreto nell'audit: ${s.slice(0, 4)}…`).toBe(false);
    }
  });

  it('il registro è append-only anche per gli eventi dell’accesso', async () => {
    await expect(admin.query(`update audit_events set summary = 'x' where action like 'auth.%'`)).rejects.toThrow(/append-only/);
  });
});
