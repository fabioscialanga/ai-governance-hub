/**
 * Giro 33 — impostazioni dall'area amministrativa: chiave dell'assistente del Wizard e posta in uscita
 * dell'organizzazione (contratto 0.34.0). Solo valori FINTI; nessuna connessione verso l'esterno (posta: trasporto in
 * memoria e un server SMTP finto su 127.0.0.1 scritto qui).
 * - chi vede e chi cambia: SOLO l'amministratore di sistema (anche `access_admin`); CAIO, Compliance, vertice → 403;
 *   sessione vera, autenticazione recente, token anti-CSRF;
 * - il segreto non compare in nessuna risposta, evento, avviso, log; cifrato a riposo; agh_app non legge il cifrato;
 * - isolamento fra organizzazioni; precedenza organizzazione > server > nessuna;
 * - senza chiave di cifratura della piattaforma: 409 e niente salvato;
 * - posta: difese su host, porta, mittente; password da riscrivere se cambia server; prova solo a chi prova, con limite;
 *   errori ripuliti; il giro d'invio usa la posta dell'organizzazione, mai per i collegamenti d'accesso;
 * - primi passi: booleani e due passi facoltativi per l'amministratore.
 */
import net from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, USER, call } from './helpers.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { resetAndSeed } from '../src/seed/run.js';
import { setReferenceDate } from '../src/util/dates.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { platformSealingKey, setPlatformSealingKeyForTests } from '../src/connections/config.js';
import { resolveAssistantKey, keyShapeProblem } from '../src/wizard/assist/tenant-key.js';
import { checkedAddress, emailEnabledFor, setTenantMailForTests, TenantSmtpTransport } from '../src/email/tenant-mail.js';
import { MemoryTransport } from '../src/email/transport.js';
import { emailOff } from '../src/email/config.js';
import { runEmailJob } from '../src/email/worker.js';
import { enqueueNotification } from '../src/notifications/index.js';
import { SETTINGS_WHO, settingsExpected, type SettingsWho } from './power-matrix.js';

const FAKE_KEY = 'sk-ant-fake-giro33-' + Math.random().toString(36).slice(2, 12);
const FAKE_KEY_2 = 'sk-ant-fake-giro33-bis-' + Math.random().toString(36).slice(2, 12);
const FAKE_PW = 'Pw-finta-SEGRETO-' + Math.random().toString(36).slice(2, 12);
const BANNER_MARK = 'BANNER-SEGRETO-' + Math.random().toString(36).slice(2, 10);

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
let HASH = '';
const logs: string[] = [];
const responses: string[] = [];
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;

type Res = { status: number; body: any; raw: string };
type Sess = { cookie: string; csrf: string };
async function req(method: string, url: string, o: { cookie?: string | null; csrf?: string | null; body?: unknown } = {}): Promise<Res> {
  const headers: Record<string, string> = {};
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers['x-csrf-token'] = o.csrf;
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  const r = await app.inject({ method: method as any, url: `/api/v1${url}`, headers, payload: o.body !== undefined ? JSON.stringify(o.body) : undefined });
  responses.push(r.body);
  let body: any = null;
  try {
    body = r.body ? JSON.parse(r.body) : null;
  } catch {
    body = r.body;
  }
  const sc = r.headers['set-cookie'];
  return Object.assign({ status: r.statusCode, body, raw: r.body }, { setCookie: (Array.isArray(sc) ? sc : sc ? [sc] : []).map(String) });
}
const totp = new Map<string, string>();
async function login(email: string): Promise<Sess> {
  await q('delete from auth_throttle');
  const r: any = await req('POST', '/auth/login', { body: { email, password: DEMO_PASSWORD } });
  let done: any = r;
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    totp.set(email, setup.body.secret);
    done = await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } });
  } else if (r.body?.status === 'mfa_required') {
    // il passo già usato non vale due volte: si azzera l'ultimo passo usato
    await q(`update auth_accounts set mfa_last_step = null where email_normalized = $1`, [email]);
    done = await req('POST', '/auth/mfa/verify', { body: { challengeId: r.body.challengeId, code: totpAt(totp.get(email)!, currentStep()) } });
  }
  const line = (done.setCookie as string[]).find((x) => /agh_session=/.test(x));
  expect(line, `accesso di ${email}: ${done.raw}`).toBeTruthy();
  const cookie = line!.split(';')[0];
  return { cookie, csrf: (await req('GET', '/auth/session', { cookie })).body.csrfToken as string };
}
/** Lettura del cifrato con le credenziali del server: deve fallire per permesso negato (42501). */
async function deniedForApp(t: string, table: string): Promise<string> {
  try {
    await withTenant(appDb.db, t, (tx) => tx.execute(`select secret_ciphertext from ${table}` as any));
    return 'letto';
  } catch (e: any) {
    return e?.cause?.code ?? e?.code ?? String(e?.message);
  }
}
/** Azioni forti: autenticazione recente. */
const fresh = (userId: string) => q(`update auth_sessions set reauthenticated_at = now() where user_id = $1 and revoked_at is null`, [userId]);

let seq = 0;
async function tenant(label: string): Promise<string> {
  const [t] = await q(`insert into tenants (name, expected_ai_systems) values ($1, 3) returning id`, [`Giro 33 ${label} ${++seq}`]);
  return t.id;
}
type P = { id: string; email: string; name: string; t: string };
async function person(t: string, name: string, role: string, o: { admin?: boolean } = {}): Promise<P> {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${++seq}@giro33.example`;
  const [u] = await q(`insert into users (tenant_id, name, email, role, active) values ($1, $2, $3, $4::user_role, true) returning id`, [t, name, email, role]);
  await q(`insert into auth_accounts (user_id, tenant_id, email_normalized, password_hash, password_changed_at, is_admin) values ($1, $2, $3, $4, now(), $5)`, [u.id, t, email, HASH, !!o.admin]);
  return { id: u.id, email, name, t };
}

/** Tutto ciò che non deve mai contenere i segreti. */
async function leaks(secret: string): Promise<string[]> {
  const out: string[] = [];
  if (responses.some((r) => r.includes(secret))) out.push('risposte');
  if (logs.some((l) => l.includes(secret))) out.push('log');
  if ((await q(`select 1 from audit_events where summary like $1 or before::text like $1 or after::text like $1 or coalesce(rationale, '') like $1`, [`%${secret}%`])).length) out.push('registro');
  if ((await q(`select 1 from notifications where title like $1 or coalesce(body, '') like $1`, [`%${secret}%`])).length) out.push('avvisi');
  if ((await q(`select 1 from security_events where coalesce(user_agent, '') like $1`, [`%${secret}%`]).catch(() => [])).length) out.push('eventi di sicurezza');
  return out;
}

beforeAll(async () => {
  setReferenceDate('2026-11-30');
  await resetAndSeed(TEST_ADMIN_DB, TEST_STORAGE);
  app = await buildApp(
    loadConfig({ nodeEnv: 'test', authMode: 'demo', databaseUrl: TEST_DB, storageDir: TEST_STORAGE, logLevel: 'info', referenceDate: '2026-11-30', rateLimitMax: 100_000 }),
    { logStream: { write: (s: string) => void logs.push(s) } as any },
  );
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

/* ================================================================== chiave dell'assistente */

describe('chiave dell’assistente: forma', () => {
  it('controllo di forma senza chiamate al fornitore; il messaggio non ripete la chiave', () => {
    expect(keyShapeProblem('')).toEqual({ problem: 'empty', warning: null });
    expect(keyShapeProblem(' sk-ant-x').problem).toBe('whitespace');
    expect(keyShapeProblem('sk-ant-a b').problem).toBe('whitespace');
    expect(keyShapeProblem('x'.repeat(600)).problem).toBe('too_long');
    expect(keyShapeProblem('sk-ant-"x"').problem).toBe('characters');
    expect(keyShapeProblem(FAKE_KEY)).toEqual({ problem: null, warning: null });
    expect(keyShapeProblem('altro-prefisso-123')).toEqual({ problem: null, warning: 'unusual_prefix' });
  });
});

describe('chiave dell’assistente: chi può, cifratura, isolamento, precedenza', () => {
  let T: string, T2: string, adm: P, caio: P, comp: P, board: P, adm2: P;
  let S: Sess;
  beforeAll(async () => {
    T = await tenant('chiave');
    T2 = await tenant('chiave altra');
    adm = await person(T, 'Ada Installa', 'access_admin', { admin: true });
    caio = await person(T, 'Cesare Caio', 'caio');
    comp = await person(T, 'Carla Compliance', 'compliance');
    board = await person(T, 'Bruno Vertice', 'board');
    adm2 = await person(T2, 'Alda Altra', 'access_admin', { admin: true });
    S = await login(adm.email);
  });

  it('GET: l’amministratore di sistema vede lo stato (mai la chiave); CAIO, Compliance e vertice no (403)', async () => {
    const r = await req('GET', '/wizard/assistant/key', S);
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toMatchObject({ source: expect.stringMatching(/none|server/), organizationKey: false, canStore: true, updatedAt: null, permissions: { canManage: true, canRemove: false } });
    for (const who of [caio, comp, board]) {
      const s = await login(who.email);
      expect((await req('GET', '/wizard/assistant/key', s)).status, who.name).toBe(403);
      await fresh(who.id);
      expect((await req('PUT', '/wizard/assistant/key', { ...s, body: { apiKey: FAKE_KEY } })).status, who.name).toBe(403);
      expect((await req('DELETE', '/wizard/assistant/key', s)).status, who.name).toBe(403);
    }
    // il CAIO dimostrativo che è anche amministratore, con la sola intestazione dimostrativa: serve una sessione vera
    const demo = await call(app, 'PUT', '/wizard/assistant/key', USER.fserra, { apiKey: FAKE_KEY });
    responses.push(demo.raw);
    expect(demo.status).toBe(403);
    expect(demo.body.error.details.reason).toBe('session_required');
    // un ruolo ordinario con l'intestazione dimostrativa: 403
    expect((await call(app, 'GET', '/wizard/assistant/key', USER.marco)).status).toBe(403);
  });

  it('PUT senza token anti-CSRF → 403; senza autenticazione recente → 403 REAUTH_REQUIRED', async () => {
    expect((await req('PUT', '/wizard/assistant/key', { cookie: S.cookie, body: { apiKey: FAKE_KEY } })).body.error.code).toBe('CSRF_INVALID');
    await q(`update auth_sessions set created_at = now() - interval '10 minutes', reauthenticated_at = null where user_id = $1`, [adm.id]);
    const r = await req('PUT', '/wizard/assistant/key', { ...S, body: { apiKey: FAKE_KEY } });
    expect(r.status, r.raw).toBe(403);
    expect(r.body.error.code).toBe('REAUTH_REQUIRED');
    expect((await q(`select 1 from wizard_ai_tenant_keys where tenant_id = $1`, [T])).length).toBe(0);
  });

  it('corpo sbagliato e forma sbagliata: 400 senza ripetere il valore', async () => {
    await fresh(adm.id);
    for (const body of [{ apiKey: FAKE_KEY + ' x' }, { apiKey: FAKE_KEY, altro: 1 }, { key: FAKE_KEY }, { apiKey: 5 }]) {
      const r = await req('PUT', '/wizard/assistant/key', { ...S, body });
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.raw).not.toContain(FAKE_KEY);
    }
  });

  it('PUT salva cifrato: la chiave non torna mai; agh_app non legge il cifrato; registro e avvisi senza chiave', async () => {
    await fresh(adm.id);
    const r = await req('PUT', '/wizard/assistant/key', { ...S, body: { apiKey: FAKE_KEY } });
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toMatchObject({ source: 'organization', organizationKey: true, organizationKeyUnreadable: false, warning: null, updatedBy: { id: adm.id } });
    expect(Object.keys(r.body)).not.toContain('apiKey');
    const [row] = await q(`select secret_ciphertext, secret_nonce, key_version from wizard_ai_tenant_keys where tenant_id = $1`, [T]);
    expect(Buffer.isBuffer(row.secret_ciphertext)).toBe(true);
    expect(row.secret_ciphertext.includes(Buffer.from(FAKE_KEY))).toBe(false);
    expect(row.secret_ciphertext.includes(Buffer.from('sk-ant-'))).toBe(false);
    expect(row.secret_nonce.length).toBe(12);
    // agh_app (credenziali del server) non legge le colonne del cifrato, nemmeno della propria organizzazione
    expect(await deniedForApp(T, 'wizard_ai_tenant_keys')).toBe('42501');
    // evento e avviso a CAIO e Compliance
    const ev = await q(`select action, after from audit_events where tenant_id = $1 and action = 'assistant.key_set'`, [T]);
    expect(ev).toHaveLength(1);
    expect(ev[0].after).toEqual({ organizationKey: true });
    const notified = (await q(`select user_id from notifications where tenant_id = $1 and event = 'assistant.key_changed'`, [T])).map((x) => x.user_id).sort();
    expect(notified).toEqual([caio.id, comp.id].sort());
    expect(await leaks(FAKE_KEY)).toEqual([]);
  });

  it('isolamento e precedenza: organizzazione > server > nessuna; l’altra organizzazione non vede né usa la chiave', async () => {
    const saved = process.env.ANTHROPIC_API_KEY;
    try {
      delete process.env.ANTHROPIC_API_KEY;
      const mine = await withTenant(appDb.db, T, (tx) => resolveAssistantKey(tx, T));
      expect(mine).toEqual({ source: 'organization', apiKey: FAKE_KEY, organizationKeyUnreadable: false });
      const other = await withTenant(appDb.db, T2, (tx) => resolveAssistantKey(tx, T2));
      expect(other).toEqual({ source: 'none', apiKey: null, organizationKeyUnreadable: false });
      process.env.ANTHROPIC_API_KEY = 'sk-ant-fake-server-giro33';
      expect((await withTenant(appDb.db, T2, (tx) => resolveAssistantKey(tx, T2))).source).toBe('server');
      expect((await withTenant(appDb.db, T, (tx) => resolveAssistantKey(tx, T))).source).toBe('organization');
      // con il contesto di un'altra organizzazione la funzione non restituisce il cifrato di T
      expect((await withTenant(appDb.db, T2, (tx) => tx.execute(`select * from agh_assistant_key_secret()` as any))).rows).toHaveLength(0);
      const s2 = await login(adm2.email);
      const g = await req('GET', '/wizard/assistant/key', s2);
      expect(g.body).toMatchObject({ source: 'server', organizationKey: false, serverKey: true });
      // l'amministratore di T2 non tocca la chiave di T
      await fresh(adm2.id);
      expect((await req('DELETE', '/wizard/assistant/key', s2)).body.removed).toBe(false);
      expect((await withTenant(appDb.db, T, (tx) => resolveAssistantKey(tx, T))).source).toBe('organization');
    } finally {
      if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = saved;
    }
  });

  it('chiave con prefisso insolito: salvata con avviso; sostituzione registrata', async () => {
    await fresh(adm.id);
    const r = await req('PUT', '/wizard/assistant/key', { ...S, body: { apiKey: 'prefisso-insolito-finto-123' } });
    expect(r.status, r.raw).toBe(200);
    expect(r.body.warning).toBe('unusual_prefix');
    const r2 = await req('PUT', '/wizard/assistant/key', { ...S, body: { apiKey: FAKE_KEY_2 } });
    expect(r2.status).toBe(200);
    expect((await q(`select before from audit_events where tenant_id = $1 and action = 'assistant.key_set' order by seq desc limit 1`, [T]))[0].before).toEqual({ organizationKey: true });
    expect((await withTenant(appDb.db, T, (tx) => resolveAssistantKey(tx, T))).apiKey).toBe(FAKE_KEY_2);
    expect(await leaks(FAKE_KEY_2)).toEqual([]);
  });

  it('senza chiave di cifratura della piattaforma: 409 chiaro e niente salvato; il cifrato già salvato diventa «illeggibile»', async () => {
    const saved = platformSealingKey();
    setPlatformSealingKeyForTests(null);
    try {
      const T3 = await tenant('senza cifratura');
      const a3 = await person(T3, 'Aldo Senza', 'access_admin', { admin: true });
      const s3 = await login(a3.email);
      await fresh(a3.id);
      const r = await req('PUT', '/wizard/assistant/key', { ...s3, body: { apiKey: FAKE_KEY } });
      expect(r.status, r.raw).toBe(409);
      expect(r.body.error.code).toBe('ASSISTANT_KEY_STORAGE_NOT_CONFIGURED');
      expect((await q(`select 1 from wizard_ai_tenant_keys where tenant_id = $1`, [T3])).length).toBe(0);
      expect((await req('GET', '/wizard/assistant/key', s3)).body).toMatchObject({ canStore: false, permissions: { canManage: false } });
      const g = await req('GET', '/wizard/assistant/key', S);
      expect(g.body).toMatchObject({ organizationKey: true, organizationKeyUnreadable: true });
    } finally {
      setPlatformSealingKeyForTests(saved);
    }
  });

  it('DELETE toglie la chiave (cifrato cancellato, riga con chi e quando), evento senza chiave', async () => {
    await fresh(adm.id);
    const r = await req('DELETE', '/wizard/assistant/key', S);
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toMatchObject({ removed: true, organizationKey: false, updatedBy: { id: adm.id } });
    expect((await q(`select secret_ciphertext from wizard_ai_tenant_keys where tenant_id = $1`, [T]))[0].secret_ciphertext).toBeNull();
    expect((await q(`select count(*)::int as n from audit_events where tenant_id = $1 and action = 'assistant.key_removed'`, [T]))[0].n).toBe(1);
    expect((await req('DELETE', '/wizard/assistant/key', S)).body.removed).toBe(false);
  });

  it('limite: al più 10 cambi all’ora per organizzazione (429)', async () => {
    await fresh(adm.id);
    const done = (await q(`select count(*)::int as n from audit_events where tenant_id = $1 and action in ('assistant.key_set', 'assistant.key_removed')`, [T]))[0].n;
    for (let i = done; i < 10; i++) expect((await req('PUT', '/wizard/assistant/key', { ...S, body: { apiKey: FAKE_KEY } })).status).toBe(200);
    const r = await req('PUT', '/wizard/assistant/key', { ...S, body: { apiKey: FAKE_KEY } });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('RATE_LIMITED');
  });
});

/* ================================================================== posta in uscita */

/** Server SMTP finto: saluta con un segno riconoscibile, NON offre STARTTLS (la connessione va rifiutata dal client). */
function fakeSmtp(): Promise<{ port: number; close: () => Promise<void>; hits: () => number }> {
  let hits = 0;
  const server = net.createServer((sock) => {
    hits++;
    sock.write(`220 finto.example ESMTP ${BANNER_MARK}\r\n`);
    sock.on('data', (d) => {
      const line = d.toString();
      if (/^(EHLO|HELO)/i.test(line)) sock.write(`250-finto.example ${BANNER_MARK}\r\n250 AUTH PLAIN LOGIN\r\n`);
      else if (/^QUIT/i.test(line)) sock.end('221 ciao\r\n');
      else sock.write(`250 ok ${BANNER_MARK}\r\n`);
    });
    sock.on('error', () => undefined);
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as net.AddressInfo).port, close: () => new Promise((r) => server.close(() => r())), hits: () => hits })),
  );
}

const MAIL = { host: 'smtp.esempio-finto.example', port: 587, security: 'starttls', username: 'avvisi@ente-finto.example', password: FAKE_PW, from: 'avvisi@ente-finto.example', replyTo: null };

describe('posta in uscita: chi può, forma, cifratura, isolamento', () => {
  let T: string, T2: string, adm: P, caio: P, worker: P, adm2: P;
  let S: Sess;
  beforeAll(async () => {
    T = await tenant('posta');
    T2 = await tenant('posta altra');
    adm = await person(T, 'Ada Posta', 'access_admin', { admin: true });
    caio = await person(T, 'Cesare Posta', 'caio');
    worker = await person(T, 'Marta Ordinaria', 'system_owner');
    adm2 = await person(T2, 'Alda Posta', 'access_admin', { admin: true });
    S = await login(adm.email);
  });

  it('GET: solo l’amministratore di sistema; stato spento senza segreti', async () => {
    const r = await req('GET', '/mail-settings', S);
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toMatchObject({ enabled: false, source: 'none', serverMail: false, passwordSet: false, accessLinksByEmail: false, canStore: true, allowedPorts: [25, 465, 587, 2525], lastTest: null });
    const sc = await login(caio.email);
    expect((await req('GET', '/mail-settings', sc)).status).toBe(403);
    await fresh(caio.id);
    expect((await req('PUT', '/mail-settings', { ...sc, body: MAIL })).status).toBe(403);
    expect((await req('POST', '/mail-settings/test', { ...sc, body: {} })).status).toBe(403);
  });

  it('forma: host numerico, porta non ammessa, mittente con a capo, campi in più → 400 senza ripetere la password', async () => {
    await fresh(adm.id);
    const bad: [Record<string, unknown>, string][] = [
      [{ ...MAIL, host: '10.0.0.5' }, 'host'],
      [{ ...MAIL, host: 'localhost' }, 'host'],
      [{ ...MAIL, port: 8080 }, 'port'],
      [{ ...MAIL, security: 'none' }, 'security'],
      [{ ...MAIL, from: 'a@ente.example\r\nBcc: x@y.example' }, 'from'],
      [{ ...MAIL, from: 'Nome <a@ente.example>' }, 'from'],
      [{ ...MAIL, replyTo: 'x@y.example, z@w.example' }, 'replyTo'],
      [{ ...MAIL, password: 'riga\r\naltra' }, 'password'],
      [{ ...MAIL, extra: 1 }, 'extra'],
    ];
    for (const [body, field] of bad) {
      const r = await req('PUT', '/mail-settings', { ...S, body });
      expect(r.status, field + ' ' + r.raw).toBe(400);
      expect(r.body.error.details.field).toBe(field);
      expect(r.raw).not.toContain(FAKE_PW);
    }
  });

  it('PUT salva: la password non torna mai, è cifrata, agh_app non la legge; evento e avvisi senza password', async () => {
    await fresh(adm.id);
    const r = await req('PUT', '/mail-settings', { ...S, body: MAIL });
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toMatchObject({ enabled: true, source: 'organization', host: MAIL.host, port: 587, security: 'starttls', username: MAIL.username, from: MAIL.from, passwordSet: true, passwordUnreadable: false });
    expect(JSON.stringify(r.body)).not.toMatch(/"password"/);
    const [row] = await q(`select secret_ciphertext from tenant_mail_settings where tenant_id = $1`, [T]);
    expect(row.secret_ciphertext.includes(Buffer.from(FAKE_PW))).toBe(false);
    expect(await deniedForApp(T, 'tenant_mail_settings')).toBe('42501');
    const [ev] = await q(`select after from audit_events where tenant_id = $1 and action = 'mail.settings_set'`, [T]);
    expect(ev.after).toMatchObject({ host: MAIL.host, passwordSet: true, passwordChanged: true });
    expect((await q(`select count(*)::int as n from notifications where tenant_id = $1 and event = 'mail.settings_changed' and user_id = $2`, [T, caio.id]))[0].n).toBe(1);
    expect(await leaks(FAKE_PW)).toEqual([]);
    // l'altra organizzazione: niente
    const s2 = await login(adm2.email);
    expect((await req('GET', '/mail-settings', s2)).body).toMatchObject({ source: 'none', host: null });
    expect(await withTenant(appDb.db, T2, (tx) => emailEnabledFor(tx, T2))).toBe(false);
    expect(await withTenant(appDb.db, T, (tx) => emailEnabledFor(tx, T))).toBe(true);
  });

  it('password: «lascia quella che c’è» solo verso lo stesso server e utente; altrimenti va riscritta', async () => {
    await fresh(adm.id);
    const { password: _pw, ...noPw } = MAIL;
    const same = await req('PUT', '/mail-settings', { ...S, body: { ...noPw, from: 'altro@ente-finto.example' } });
    expect(same.status, same.raw).toBe(200);
    expect(same.body.passwordSet).toBe(true);
    const moved = await req('PUT', '/mail-settings', { ...S, body: { ...noPw, host: 'smtp.attaccante-finto.example' } });
    expect(moved.status).toBe(400);
    expect(moved.body.error.code).toBe('MAIL_PASSWORD_REQUIRED');
    expect((await req('GET', '/mail-settings', S)).body.host).toBe(MAIL.host);
  });

  it('preferenze della persona: emailEnabled vale per la sua organizzazione; GET /auth/config resta della piattaforma', async () => {
    const sw = await login(worker.email);
    expect((await req('GET', '/me/notification-preferences', sw)).body).toEqual({ email: 'urgent', emailEnabled: true, securityAlwaysSent: true });
    expect((await req('GET', '/auth/config')).body.emailEnabled).toBe(false);
  });

  it('primi passi: booleani per tutti i lettori; due passi FACOLTATIVI solo per l’amministratore, che non bloccano «completati»', async () => {
    const r = await req('GET', '/onboarding', S);
    expect(r.status, r.raw).toBe(200);
    expect(r.body.mail).toEqual({ enabled: true, source: 'organization' });
    expect(r.body.assistant).toEqual({ enabled: false, source: expect.stringMatching(/none|server/) });
    const opt = r.body.steps.filter((s: any) => s.optional);
    expect(opt.map((s: any) => s.key)).toEqual(['mail', 'assistant']);
    expect(opt[0]).toMatchObject({ done: true, text: 'Posta in uscita configurata' });
    expect(opt[1]).toMatchObject({ done: false });
    expect(r.body.nextStep).not.toMatch(/Facoltativo/);
    const c = await req('GET', '/onboarding', await login(caio.email));
    expect(c.body.mail).toEqual({ enabled: true, source: 'organization' });
    expect(c.body.steps.some((s: any) => s.optional)).toBe(false);
    expect(JSON.stringify(r.body) + JSON.stringify(c.body)).not.toContain(FAKE_PW);
  });

  it('prova: UN messaggio all’indirizzo di chi prova (mai un indirizzo scelto), al più 3 ogni 10 minuti', async () => {
    const sent: { to: string; subject: string }[] = [];
    setTenantMailForTests({ factory: () => Object.assign(new MemoryTransport(), { send: async (m: any) => void sent.push(m) }) });
    try {
      await fresh(adm.id);
      expect((await req('POST', '/mail-settings/test', { ...S, body: { to: 'altro@esterno.example' } })).status).toBe(400);
      const r = await req('POST', '/mail-settings/test', { ...S, body: {} });
      expect(r.status, r.raw).toBe(200);
      expect(r.body).toMatchObject({ ok: true, error: null, sentTo: adm.email, settings: { lastTest: { ok: true, error: null } } });
      expect(sent).toHaveLength(1);
      expect(sent[0].to).toBe(adm.email);
      expect((await q(`select after from audit_events where tenant_id = $1 and action = 'mail.settings_tested'`, [T]))[0].after).toEqual({ ok: true, errorCode: null });
      await req('POST', '/mail-settings/test', { ...S, body: {} });
      await req('POST', '/mail-settings/test', { ...S, body: {} });
      const over = await req('POST', '/mail-settings/test', { ...S, body: {} });
      expect(over.status).toBe(429);
      expect(sent).toHaveLength(3);
    } finally {
      setTenantMailForTests({ factory: null });
    }
  });

  it('DELETE: si torna alla posta del server (qui spenta), password cancellata', async () => {
    await fresh(adm.id);
    const r = await req('DELETE', '/mail-settings', S);
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toMatchObject({ removed: true, enabled: false, source: 'none', host: null, passwordSet: false });
    expect((await q(`select enabled, secret_ciphertext, host from tenant_mail_settings where tenant_id = $1`, [T]))[0]).toEqual({ enabled: false, secret_ciphertext: null, host: null });
    expect(await withTenant(appDb.db, T, (tx) => emailEnabledFor(tx, T))).toBe(false);
  });
});

describe('posta in uscita: difese di rete (nessuna connessione verso l’esterno)', () => {
  it('indirizzi interni rifiutati salvo i nomi ammessi dal server; il nome si risolve una volta e si usa l’indirizzo controllato', async () => {
    const map: Record<string, string[]> = {
      'interno.finto.example': ['10.0.0.5'],
      'metadati.finto.example': ['169.254.169.254'],
      'misto.finto.example': ['93.184.216.34', '127.0.0.1'],
      'pubblico.finto.example': ['93.184.216.34'],
      'v6.finto.example': ['::1'],
    };
    setTenantMailForTests({ resolver: async (h) => (map[h] ?? []).map((address) => ({ address, family: address.includes(':') ? 6 : 4 })) });
    try {
      for (const h of ['interno.finto.example', 'metadati.finto.example', 'misto.finto.example', 'v6.finto.example']) {
        await expect(checkedAddress(h), h).rejects.toMatchObject({ code: 'EADDRNOTALLOWED' });
      }
      await expect(checkedAddress('sconosciuto.finto.example')).rejects.toMatchObject({ code: 'EDNS' });
      expect(await checkedAddress('pubblico.finto.example')).toBe('93.184.216.34');
      setTenantMailForTests({ policy: { privateHosts: ['interno.finto.example'] } });
      expect(await checkedAddress('interno.finto.example')).toBe('10.0.0.5');
    } finally {
      setTenantMailForTests({ resolver: null, policy: { privateHosts: [] } });
    }
  });

  it('server SMTP finto senza STARTTLS: invio rifiutato dal client, errore ripulito (niente testo del server)', async () => {
    const smtp = await fakeSmtp();
    try {
      setTenantMailForTests({ resolver: async () => [{ address: '127.0.0.1', family: 4 }], policy: { privateHosts: ['smtp.locale-finto.example'], allowedPorts: [25, 465, 587, 2525, smtp.port] } });
      const t = new TenantSmtpTransport({ host: 'smtp.locale-finto.example', port: smtp.port, security: 'starttls', username: 'u@ente-finto.example', password: FAKE_PW, from: 'avvisi@ente-finto.example', replyTo: null });
      let err: any = null;
      try {
        await t.send({ to: 'x@ente-finto.example', subject: 'prova', text: 'prova' });
      } catch (e) {
        err = e;
      } finally {
        t.close();
      }
      expect(smtp.hits()).toBe(1);
      expect(err).toBeTruthy();
      expect(String(err.message)).not.toContain(BANNER_MARK);
      expect(String(err.message)).not.toContain(FAKE_PW);
      expect(err.code).toMatch(/^E[A-Z_]+$/);
      // stesso nome senza permesso per i server interni: nessuna connessione
      setTenantMailForTests({ policy: { privateHosts: [] } });
      const t2 = new TenantSmtpTransport({ host: 'smtp.locale-finto.example', port: smtp.port, security: 'tls', username: null, password: null, from: 'avvisi@ente-finto.example', replyTo: null });
      await expect(t2.send({ to: 'x@ente-finto.example', subject: 'prova', text: 'prova' })).rejects.toMatchObject({ code: 'EADDRNOTALLOWED' });
      expect(smtp.hits()).toBe(1);
    } finally {
      setTenantMailForTests({ resolver: null, policy: { privateHosts: [], allowedPorts: [25, 465, 587, 2525] } });
      await smtp.close();
    }
  });
});

describe('posta in uscita: il giro d’invio', () => {
  it('avvisi dalla posta dell’organizzazione anche con la posta del server spenta; i codici d’attivazione mai da lì', async () => {
    const T = await tenant('giro');
    const adm = await person(T, 'Ada Giro', 'access_admin', { admin: true });
    const u = await person(T, 'Ugo Avvisato', 'system_owner');
    const S = await login(adm.email);
    await fresh(adm.id);
    expect((await req('PUT', '/mail-settings', { ...S, body: { ...MAIL, username: null, password: null } })).status).toBe(200);
    // avviso urgente → in coda anche se la posta del server è spenta
    await withTenant(appDb.db, T, (tx) => enqueueNotification(tx, T, { userIds: [u.id], event: 'task.assigned', title: 'Avviso di prova', urgent: true, link: null }));
    expect((await q(`select count(*)::int as n from email_outbox where tenant_id = $1 and user_id = $2 and kind = 'notification'`, [T, u.id]))[0].n).toBe(1);
    // un codice d'attivazione in coda (scritto quando la posta del server era accesa): resta in coda (giro 34: i
    // collegamenti d'invito e di reimpostazione possono partire da lì in modalità predefinita, vedi giro34-access-mail)
    await q(`insert into email_outbox (tenant_id, user_id, kind, event, urgent, security, params, next_attempt_at, created_at) values ($1, $2, 'activation_code', 'auth.activation_code', true, true, '{}'::jsonb, now() - interval '1 minute', now())`, [T, u.id]);
    const sent: { to: string; subject: string }[] = [];
    const mem = Object.assign(new MemoryTransport(), { send: async (m: any) => void sent.push(m) });
    setTenantMailForTests({ factory: () => mem });
    try {
      const res = await runEmailJob(appDb.db, null, emailOff(), null, { tenantId: T, at: new Date(Date.now() + 60_000), onError: (_t, e) => console.error(e) });
      // giro 38: parte anche l'avviso del cambio della posta, che il database manda anche a chi l'ha fatto
      expect(res.sent).toBe(2);
      expect(sent.map((m) => m.to).sort()).toEqual([adm.email, u.email].sort());
      expect((await q(`select status from email_outbox where tenant_id = $1 and kind = 'activation_code'`, [T]))[0].status).toBe('pending');
      // posta dell'organizzazione tolta e server spento: le righe nuove restano in coda, nessun invio
      await fresh(adm.id);
      await req('DELETE', '/mail-settings', S);
      const res2 = await runEmailJob(appDb.db, null, emailOff(), null, { tenantId: T, at: new Date(Date.now() + 120_000) });
      expect(res2.sent).toBe(0);
    } finally {
      setTenantMailForTests({ factory: null });
    }
  });
});

/* ================================================================== matrice dei poteri */


describe('matrice dei poteri (giro 33): chi vede e chi cambia le impostazioni dell’area amministrativa', () => {
  for (const w of Object.keys(SETTINGS_WHO) as SettingsWho[]) {
    it(`${SETTINGS_WHO[w].label}: lettura ${settingsExpected(w).read}, modifica ${settingsExpected(w).change}`, async () => {
      const T = await tenant(`matrice ${w}`);
      const who = await person(T, `Persona ${w}`, SETTINGS_WHO[w].role, { admin: SETTINGS_WHO[w].admin });
      const s = await login(who.email);
      await fresh(who.id);
      const exp = settingsExpected(w);
      expect((await req('GET', '/wizard/assistant/key', s)).status).toBe(exp.read);
      expect((await req('GET', '/mail-settings', s)).status).toBe(exp.read);
      expect((await req('PUT', '/wizard/assistant/key', { ...s, body: { apiKey: FAKE_KEY } })).status).toBe(exp.change);
      expect((await req('PUT', '/mail-settings', { ...s, body: { ...MAIL, username: null, password: null } })).status).toBe(exp.change);
      // nessun ruolo di governo blocca o conferma: con il governo rigoroso acceso l'esito non cambia
      await q(`update tenants set strict_access_governance = true where id = $1`, [T]);
      await fresh(who.id);
      expect((await req('DELETE', '/mail-settings', s)).status).toBe(exp.change);
      // il booleano dei primi passi lo vede chi legge /onboarding (amministratori, CAIO, vertice)
      const ob = await req('GET', '/onboarding', s);
      if (ob.status === 200) expect(ob.body.assistant).toHaveProperty('enabled');
    });
  }
});
