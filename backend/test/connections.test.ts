/**
 * Collegamenti con altri sistemi (contratto col-0.1.0, migrazione 0046): avvisi IN USCITA verso un canale della chat.
 * NESSUNA richiesta esce dalla macchina: le rotte e il giro usano il trasporto in memoria; la difesa dalle richieste
 * verso indirizzi interni si prova con un risolutore DNS finto e una funzione di richiesta finta.
 *
 * Coperti: indirizzo (https, credenziali, porta, IP in ogni forma, IDN, domini simili), indirizzi risolti (privati, IPv6,
 * IPv4 mappati, cambio di DNS, reindirizzamenti, tempi, risposta limitata), segreto mai in uscita (risposte, errori,
 * registro, log, avvisi, attività; colonna non leggibile da agh_app), chi chiede non approva (SoD-COL-1, con evento),
 * nuovo cambio = nuova approvazione (SoD-COL-2), scollegamento con la coda piena, altro tenant (404), limiti (prove,
 * collegamenti, 30 all'ora), contenuto senza nomi, avvisi di sicurezza e usi non autorizzati mai in uscita, pausa dopo
 * tre invii falliti e ripresa, presidio spento, autenticazione recente, configurazione di produzione.
 *
 * I test condividono lo stato e girano in ordine.
 */
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { call, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, TENANT, USER } from './helpers.js';
import { buildApp } from '../src/app.js';
import { loadConfig, productionProblems } from '../src/config.js';
import { resetAndSeed } from '../src/seed/run.js';
import { setReferenceDate } from '../src/util/dates.js';
import { DEMO_PASSWORD, DEV_TOTP_SECRET } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { enqueueNotification } from '../src/notifications/index.js';
import { now as clockNow, MINUTE } from '../src/util/clock.js';
import { outboundConfigFromEnv, outboundOff, parseAllowedHosts, type OutboundConfig } from '../src/connections/config.js';
import { isPublicAddress, validateDestination, DestinationError } from '../src/connections/destination.js';
import { HttpsChatTransport, MemoryChatTransport, type RequestFn, type Resolver } from '../src/connections/transport.js';
import { runConnectionsJob } from '../src/connections/worker.js';
import { chatText } from '../src/connections/texts.js';

const BASE = 'https://hub.ente-di-prova.example';
/** Segno riconoscibile nel percorso dell'indirizzo: non deve comparire da nessuna parte fuori dal cifrato. */
const SECRET = 'SEGRETO-COL-' + crypto.randomBytes(6).toString('hex');
const SECRET_URL = `https://alfa.webhook.office.com/webhookb2/${SECRET}/IncomingWebhook/abc`;
const SLACK_URL = (n: number) => `https://hooks.slack.com/services/T000/B000/${SECRET}-${n}`;
const OUT: OutboundConfig = { ...outboundOff(BASE), transport: 'simulated', enabled: true, key: crypto.randomBytes(32), appBaseUrl: BASE };
const ALLOWED = parseAllowedHosts('teams=*.webhook.office.com,*.logic.azure.com;slack=hooks.slack.com');

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
const chat = new MemoryChatTransport();
const logs: string[] = [];
const responses: string[] = [];
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;

/** Atti di gestione che dal giro 21 (T-223) richiedono una SESSIONE vera: la sola intestazione dimostrativa non basta. */
const SESSION_ONLY = /^\/integrations(\/[^/]+\/(destination|events|test|submit|resume|decision))?$|^\/tasks\/[^/]+\/decision$/;
/** Dal giro 22 anche la DECISIONE su un collegamento (da ogni rotta) chiede una sessione vera: Paolo e Laura entrano con e-mail e password. */
const SESSION_EMAIL: Record<string, string> = {
  [USER.fserra]: 'franco.serra@alfa.example',
  [USER.anna]: 'anna.ricci@beta.example',
  [USER.paolo]: 'paolo.greco@alfa.example',
  [USER.laura]: 'laura.conti@alfa.example',
};
const sessions = new Map<string, { cookie: string; csrf: string }>();
const secrets = new Map<string, string>([[USER.laura, DEV_TOTP_SECRET]]);
async function inject(method: string, url: string, o: { cookie?: string; csrf?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers['x-csrf-token'] = o.csrf;
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  const r = await app.inject({ method: method as any, url: `/api/v1${url}`, headers, payload: o.body !== undefined ? JSON.stringify(o.body) : undefined });
  let json: any = null;
  try {
    json = r.body ? JSON.parse(r.body) : null;
  } catch {
    json = r.body;
  }
  return { status: r.statusCode, body: json, headers: r.headers, raw: r.body };
}
/** Sessione vera di un amministratore degli accessi (Franco, Anna), con il secondo fattore; resa «recente» prima di ogni atto. */
async function sessionOf(user: string): Promise<{ cookie: string; csrf: string }> {
  const cur = sessions.get(user);
  if (cur && (await inject('GET', '/auth/session', { cookie: cur.cookie })).status === 200) {
    await q(`update auth_sessions set reauthenticated_at = now() where user_id = $1 and revoked_at is null`, [user]);
    return cur;
  }
  await q('delete from auth_throttle');
  const l = await inject('POST', '/auth/login', { body: { email: SESSION_EMAIL[user], password: DEMO_PASSWORD } });
  let done;
  if (l.body?.status === 'mfa_setup_required') {
    const su = await inject('POST', '/auth/mfa/setup', { body: { challengeId: l.body.challengeId } });
    secrets.set(user, su.body.secret);
    done = await inject('POST', '/auth/mfa/enable', { body: { challengeId: l.body.challengeId, code: totpAt(su.body.secret, currentStep() - 1) } });
  } else if (l.body?.status === 'mfa_required') {
    done = await inject('POST', '/auth/mfa/verify', { body: { challengeId: l.body.challengeId, code: totpAt(secrets.get(user)!, currentStep()) } });
  } else done = l;
  const sc = done.headers['set-cookie'];
  const cookie = (Array.isArray(sc) ? sc : [sc]).map(String).find((x) => /agh_session=/.test(x))!.split(';')[0];
  const s = await inject('GET', '/auth/session', { cookie });
  const out = { cookie, csrf: s.body.csrfToken as string };
  sessions.set(user, out);
  return out;
}
/** Richiesta in modalità dimostrativa (con sessione vera per gli atti di gestione degli amministratori); ogni risposta finisce in `responses`. */
async function api(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, user: string, body?: unknown) {
  const r = method !== 'GET' && SESSION_EMAIL[user] && SESSION_ONLY.test(url) ? await inject(method, url, { ...(await sessionOf(user)), body }) : await call(app, method, url, user, body);
  responses.push(r.raw);
  return r;
}
const job = (at?: Date, tenantId = TENANT.alfa) => runConnectionsJob(appDb.db, chat, { at: at ?? new Date(clockNow().getTime() + 1000), tenantId, onError: (_t, e) => console.error('ERRORE DEL GIRO', e) });
const notify = (tenantId: string, o: { event: string; title: string; link: { kind: 'task' | 'incident'; id: string } | null; userIds?: string[] }) =>
  withTenant(appDb.db, tenantId, (tx) => enqueueNotification(tx, tenantId, { userIds: o.userIds ?? [USER.fserra], event: o.event, title: o.title, urgent: false, link: o.link as any }));
async function newTask(o: { kind?: string; category: string; module: string; title: string; due?: string; escalation?: string | null }) {
  const [t] = await q(
    `insert into tasks (tenant_id, kind, category, module, title, due_date, assignee_id, escalation) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb) returning id`,
    [TENANT.alfa, o.kind ?? 'decision', o.category, o.module, o.title, o.due ?? '2026-12-15', USER.laura, o.escalation === undefined ? null : JSON.stringify(o.escalation)],
  );
  return t.id as string;
}
const deliveries = (connId: string, where = 'true') => q(`select * from outbound_deliveries where connection_id = $1 and ${where} order by created_at, id`, [connId]);

beforeAll(async () => {
  setReferenceDate('2026-11-30');
  await resetAndSeed(TEST_ADMIN_DB, TEST_STORAGE);
  app = await buildApp(
    loadConfig({
      nodeEnv: 'test',
      authMode: 'demo',
      databaseUrl: TEST_DB,
      storageDir: TEST_STORAGE,
      logLevel: 'info',
      referenceDate: '2026-11-30',
      rateLimitMax: 100_000,
      outbound: OUT,
    }),
    { chatTransport: chat, logStream: { write: (s: string) => void logs.push(s) } },
  );
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  appDb = createDb(TEST_DB);
  // Paolo ha nel seme una password provvisoria da cambiare: qui entra con quella dimostrativa, come gli altri.
  await q(`update auth_accounts set password_hash = (select password_hash from auth_accounts where user_id = $1), must_change_password = false where user_id = $2`, [USER.fserra, USER.paolo]);
});
afterAll(async () => {
  await appDb?.pool.end();
  await admin?.end();
  await app?.close();
});
beforeEach(async () => {
  await q('delete from auth_throttle');
});

/* ================================================================== indirizzo scritto */

describe('indirizzo del canale: controllo prima di salvarlo (C-01)', () => {
  const reason = (raw: string, provider: 'teams' | 'slack' = 'slack') => {
    try {
      validateDestination(raw, provider, ALLOWED);
      return 'ok';
    } catch (e) {
      return e instanceof DestinationError ? e.reason : 'altro';
    }
  };
  it('ammessi: host dell’elenco, porta 443 esplicita, punto finale, frammento scartato', () => {
    expect(reason('https://hooks.slack.com/services/T/B/x')).toBe('ok');
    expect(reason('https://hooks.slack.com:443/services/T/B/x')).toBe('ok');
    const d = validateDestination('https://HOOKS.slack.com./services/T/B/x#frammento', 'slack', ALLOWED);
    expect(d).toMatchObject({ host: 'hooks.slack.com', url: 'https://hooks.slack.com/services/T/B/x', hostHint: 'hooks.slack.com' });
    expect(d.fingerprint).toMatch(/^[0-9a-f]{4}$/);
    expect(validateDestination(SECRET_URL, 'teams', ALLOWED).hostHint).toBe('…webhook.office.com');
  });
  it('rifiutati con il solo motivo: http, credenziali, porte, IP in ogni forma, domini simili, IDN, lunghezza', () => {
    expect(reason('http://hooks.slack.com/x')).toBe('not_https');
    expect(reason('https:/hooks.slack.com/x')).toBe('not_https');
    expect(reason('https:\\\\hooks.slack.com/x')).toBe('not_https');
    expect(reason('https://hooks.slack.com@attaccante.example/x')).toBe('userinfo');
    expect(reason('https://utente:pw@hooks.slack.com/x')).toBe('userinfo');
    expect(reason('https://hooks.slack.com:8443/x')).toBe('port');
    expect(reason('https://hooks.slack.com:/x')).toBe('port');
    expect(reason('https://169.254.169.254/latest/meta-data')).toBe('ip_literal');
    expect(reason('https://2130706433/x')).toBe('ip_literal');
    expect(reason('https://0x7f.1/x')).toBe('ip_literal');
    expect(reason('https://017700000001/x')).toBe('ip_literal');
    expect(reason('https://[::ffff:127.0.0.1]/x')).toBe('ip_literal');
    expect(reason('https://[::1]/x')).toBe('ip_literal');
    expect(reason('https://hooks.slack.com.attaccante.example/x')).toBe('host_not_allowed');
    expect(reason('https://attaccantehooks.slack.com/x')).toBe('host_not_allowed');
    expect(reason('https://evilwebhook.office.com/x', 'teams')).toBe('host_not_allowed');
    expect(reason('https://webhook.office.com.attaccante.example/x', 'teams')).toBe('host_not_allowed');
    expect(reason('https://hooks.slаck.com/x')).toBe('host_not_allowed'); // «а» cirillica → punycode
    expect(reason('https://hooks.slack.com%2eattaccante.example/x')).toBe('host_not_allowed');
    expect(reason('https://hooks.slack.com/x', 'teams')).toBe('host_not_allowed'); // host di un altro tipo di chat
    expect(reason('https://hooks.slack.com/x y')).toBe('host_not_allowed');
    expect(reason(`https://hooks.slack.com/${'a'.repeat(2100)}`)).toBe('too_long');
  });
  it('elenco degli host: niente IP, jolly troppo larghi o voci malformate', () => {
    expect(() => parseAllowedHosts('slack=10.0.0.1')).toThrow(/IP/);
    expect(() => parseAllowedHosts('teams=*.com')).toThrow(/jolly/);
    expect(() => parseAllowedHosts('teams=*.office.com')).toThrow(/jolly/);
    expect(() => parseAllowedHosts('posta=smtp.example.com')).toThrow(/OUTBOUND_ALLOWED_HOSTS/);
  });
});

describe('indirizzi risolti: solo pubblici (C-01, C-02)', () => {
  it('IPv4 privati, loopback, link-local, metadati, CGNAT, riservati: no', () => {
    for (const ip of ['10.0.0.5', '127.0.0.1', '169.254.169.254', '100.64.1.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.2.10', '168.63.129.16']) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    for (const ip of ['52.96.10.1', '8.8.8.8', '172.32.0.1', '100.128.0.1']) expect(isPublicAddress(ip), ip).toBe(true);
  });
  it('IPv6 locali, mappati, compatibili, NAT64, 6to4, documentazione, con zona: no', () => {
    for (const ip of ['::1', '::', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '::ffff:7f00:1', '::127.0.0.1', '64:ff9b::a00:5', '2002:a00:5::1', '2001:db8::1', '2001::1', 'fe80::1', 'fe80::1%eth0', 'fc00::1', 'fd12:3456::1', 'ff02::1', '3fff::1', 'zzzz::1']) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
    for (const ip of ['2603:1026:c06::1', '2a01:111:f400::1']) expect(isPublicAddress(ip), ip).toBe(true);
  });
});

describe('trasporto HTTPS con risolutore finto (nessuna rete)', () => {
  type Call = { options: any; body?: string };
  function fakeRequest(b: { status?: number; bytes?: number; error?: string; hang?: boolean }, calls: Call[]): RequestFn {
    return ((options: any, cb: any) => {
      const c: Call = { options };
      calls.push(c);
      const req = new EventEmitter() as any;
      req.destroy = () => {
        req.destroyed = true;
      };
      req.end = (body: Buffer) => {
        c.body = body.toString('utf8');
        if (b.hang) return;
        setImmediate(() => {
          if (b.error) {
            const e: any = new Error('connessione rifiutata con dati interni');
            e.code = b.error;
            req.emit('error', e);
            return;
          }
          const res = new PassThrough() as any;
          res.statusCode = b.status ?? 200;
          cb(res);
          res.end(Buffer.alloc(b.bytes ?? 2, 'x'));
        });
      };
      return req;
    }) as RequestFn;
  }
  const msg = { url: 'https://hooks.slack.com/services/T/B/x', host: 'hooks.slack.com', provider: 'slack' as const, text: 'AI Governance Hub — prova' };

  it('si collega all’indirizzo risolto e controllato, con il nome nel TLS e la verifica del certificato', async () => {
    const calls: Call[] = [];
    const t = new HttpsChatTransport(ALLOWED, async () => [{ address: '52.96.10.1', family: 4 }], fakeRequest({ status: 200 }, calls));
    expect(await t.send(msg)).toEqual({ ok: true, status: 200 });
    expect(calls).toHaveLength(1);
    expect(calls[0].options).toMatchObject({ host: '52.96.10.1', port: 443, servername: 'hooks.slack.com', rejectUnauthorized: true, minVersion: 'TLSv1.2', agent: false, path: '/services/T/B/x' });
    expect(calls[0].options.headers.Host).toBe('hooks.slack.com');
    expect(JSON.parse(calls[0].body!)).toEqual({ text: 'AI Governance Hub — prova' });
  });
  it('nome che risolve a 10.0.0.5, a ::1, a un IPv4 mappato o anche solo UN indirizzo privato tra tanti: nessuna connessione', async () => {
    for (const addrs of [[{ address: '10.0.0.5', family: 4 }], [{ address: '::1', family: 6 }], [{ address: '::ffff:169.254.169.254', family: 6 }], [{ address: '52.96.10.1', family: 4 }, { address: '127.0.0.1', family: 4 }]]) {
      const calls: Call[] = [];
      const t = new HttpsChatTransport(ALLOWED, async () => addrs, fakeRequest({ status: 200 }, calls));
      expect(await t.send(msg)).toEqual({ ok: false, errorClass: 'address_not_allowed' });
      expect(calls).toHaveLength(0);
    }
  });
  it('cambio di DNS tra due invii (rebinding): ogni invio risolve una volta e si collega SOLO all’indirizzo controllato', async () => {
    const calls: Call[] = [];
    let n = 0;
    const answers = [[{ address: '52.96.10.1', family: 4 }], [{ address: '127.0.0.1', family: 4 }]];
    const resolver: Resolver = async () => answers[n++] ?? [];
    const t = new HttpsChatTransport(ALLOWED, resolver, fakeRequest({ status: 200 }, calls));
    expect((await t.send(msg)).ok).toBe(true);
    expect(await t.send(msg)).toEqual({ ok: false, errorClass: 'address_not_allowed' });
    expect(n).toBe(2);
    expect(calls.map((c) => c.options.host)).toEqual(['52.96.10.1']);
  });
  it('302 verso http://localhost: errore «redirect», nessun reindirizzamento seguito', async () => {
    const calls: Call[] = [];
    const t = new HttpsChatTransport(ALLOWED, async () => [{ address: '52.96.10.1', family: 4 }], fakeRequest({ status: 302 }, calls));
    expect(await t.send(msg)).toEqual({ ok: false, errorClass: 'redirect', status: 302 });
    expect(calls).toHaveLength(1);
  });
  it('risposta enorme letta al più per 4 KB; 4xx, 5xx, rifiuto, nome inesistente, tempo scaduto: solo la classe', async () => {
    const calls: Call[] = [];
    const big = new HttpsChatTransport(ALLOWED, async () => [{ address: '52.96.10.1', family: 4 }], fakeRequest({ status: 200, bytes: 5 * 1024 * 1024 }, calls));
    expect(await big.send(msg)).toEqual({ ok: true, status: 200 });
    const res = (s: number) => new HttpsChatTransport(ALLOWED, async () => [{ address: '52.96.10.1', family: 4 }], fakeRequest({ status: s }, []));
    expect(await res(404).send(msg)).toEqual({ ok: false, errorClass: 'http_4xx', status: 404 });
    expect(await res(503).send(msg)).toEqual({ ok: false, errorClass: 'http_5xx', status: 503 });
    const refused = new HttpsChatTransport(ALLOWED, async () => [{ address: '52.96.10.1', family: 4 }], fakeRequest({ error: 'ECONNREFUSED' }, []));
    const r = await refused.send(msg);
    expect(r).toEqual({ ok: false, errorClass: 'refused' });
    expect(JSON.stringify(r)).not.toMatch(/dati interni/);
    const nx = new HttpsChatTransport(ALLOWED, async () => {
      throw Object.assign(new Error('ENOTFOUND hooks.slack.com'), { code: 'ENOTFOUND' });
    }, fakeRequest({}, []));
    expect(await nx.send(msg)).toEqual({ ok: false, errorClass: 'dns_failed' });
    const slow = new HttpsChatTransport(ALLOWED, async () => [{ address: '52.96.10.1', family: 4 }], fakeRequest({ hang: true }, []), { connectMs: 30, totalMs: 60 });
    expect(await slow.send(msg)).toEqual({ ok: false, errorClass: 'timeout' });
  });
  it('ricontrollo al momento dell’invio: host fuori elenco, porta, credenziali o host diverso da quello dichiarato', async () => {
    const calls: Call[] = [];
    const t = new HttpsChatTransport(ALLOWED, async () => [{ address: '52.96.10.1', family: 4 }], fakeRequest({}, calls));
    for (const url of ['https://attaccante.example/x', 'https://hooks.slack.com:8443/x', 'https://a:b@hooks.slack.com/x', 'http://hooks.slack.com/x']) {
      expect((await t.send({ ...msg, url })).ok, url).toBe(false);
    }
    expect((await t.send({ ...msg, host: 'altro.slack.com' })).ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

/* ================================================================== rotte e flusso completo */

let colId = '';
let colVersion = 0;

describe('presidio, configurazione, permessi', () => {
  it('GET /modules: il presidio c’è, con la funzione `outbound_chat` solo se configurata', async () => {
    const r = await api('GET', '/modules', USER.fserra);
    expect(r.status, r.raw).toBe(200);
    const m = (r.body.items ?? r.body).find((x: any) => x.key === 'integrations');
    expect(m).toMatchObject({ key: 'integrations', label: 'Collegamenti con altri sistemi', active: false, features: ['outbound_chat'] });
  });
  it('presidio spento: niente richieste (409 MODULE_INACTIVE)', async () => {
    const r = await api('POST', '/integrations', USER.fserra, { provider: 'teams', label: 'Canale governo AI', destinationUrl: SECRET_URL, events: ['decision_waiting'] });
    expect(r.status, r.raw).toBe(409);
    expect(r.body.error.code).toBe('MODULE_INACTIVE');
    const on = await api('PATCH', '/modules/integrations', USER.fserra, { active: true, rationale: 'Attiviamo gli avvisi verso il canale di governo' });
    expect(on.status, on.raw).toBe(200);
  });
  it('ruoli: auditor, HR, responsabile d’impiego non vedono; Compliance vede la forma ridotta; solo l’amministratore chiede', async () => {
    for (const u of [USER.elena, USER.davide, USER.sara]) expect((await api('GET', '/integrations', u)).status, u).toBe(403);
    const laura = await api('GET', '/integrations', USER.laura);
    expect(laura.status).toBe(200);
    expect(laura.body.permissions.canCreate).toBe(false);
    const paolo = await api('POST', '/integrations', USER.paolo, { provider: 'teams', label: 'Canale governo AI', destinationUrl: SECRET_URL, events: ['decision_waiting'] });
    expect(paolo.status, paolo.raw).toBe(403);
    // giro 23: con la sola intestazione dimostrativa i permessi forti sono false; con la sessione vera l'amministratore chiede
    const demo = await api('GET', '/integrations', USER.fserra);
    expect(demo.body).toMatchObject({ configured: true, moduleActive: true, permissions: { canCreate: false }, status: { nextAction: null } });
    const fserra = await inject('GET', '/integrations', { ...(await sessionOf(USER.fserra)) });
    expect(fserra.body).toMatchObject({ configured: true, moduleActive: true, permissions: { canCreate: true }, status: { nextAction: { key: 'create', label: 'Collega un canale della chat' } } });
    expect(fserra.body.eventOptions.map((e: any) => e.key)).toEqual(['decision_waiting', 'deadline_soon', 'overdue', 'incident_new']);
  });
  it('schema chiuso: un testo del messaggio nel corpo è rifiutato (SoD-COL-3); evento fuori elenco 400', async () => {
    const a = await api('POST', '/integrations', USER.fserra, { provider: 'teams', label: 'Canale governo AI', destinationUrl: SECRET_URL, events: ['decision_waiting'], text: 'Mario Rossi ha un incidente' });
    expect(a.status).toBe(400);
    const b = await api('POST', '/integrations', USER.fserra, { provider: 'teams', label: 'Canale governo AI', destinationUrl: SECRET_URL, events: ['tutto'] });
    expect(b.status).toBe(400);
  });
  it('indirizzo rifiutato: 400 DESTINATION_NOT_ALLOWED con il motivo, MAI l’indirizzo nella risposta', async () => {
    for (const [url, why] of [
      [`http://alfa.webhook.office.com/${SECRET}`, 'not_https'],
      [`https://alfa.webhook.office.com@attaccante.example/${SECRET}`, 'userinfo'],
      [`https://169.254.169.254/${SECRET}`, 'ip_literal'],
      [`https://alfa.webhook.office.com:8443/${SECRET}`, 'port'],
      [`https://alfa.webhook.office.com.attaccante.example/${SECRET}`, 'host_not_allowed'],
    ] as const) {
      const r = await api('POST', '/integrations', USER.fserra, { provider: 'teams', label: 'Canale governo AI', destinationUrl: url, events: ['decision_waiting'] });
      expect(r.status, r.raw).toBe(400);
      expect(r.body.error).toMatchObject({ code: 'DESTINATION_NOT_ALLOWED', details: { reason: why, field: 'destinationUrl' } });
      expect(r.raw).not.toContain(SECRET);
      expect(r.raw).not.toContain('attaccante');
    }
  });
});

describe('richiesta, prova, approvazione di un’altra persona', () => {
  it('l’amministratore chiede il collegamento: bozza, indirizzo mai restituito (solo dominio e impronta)', async () => {
    const r = await api('POST', '/integrations', USER.fserra, { provider: 'teams', label: 'Canale governo AI', destinationUrl: SECRET_URL, events: ['decision_waiting', 'incident_new'] });
    expect(r.status, r.raw).toBe(201);
    expect(r.body).toMatchObject({ code: 'COL-01', status: 'draft', statusLabel: 'Da provare', provider: 'teams', permissions: { canSubmit: true, canTest: true } });
    expect(r.body.destinationHint).toMatch(/^…webhook\.office\.com · …[0-9a-f]{4}$/);
    expect(r.raw).not.toContain(SECRET);
    expect(r.raw).not.toContain('alfa.webhook');
    colId = r.body.id;
    colVersion = r.body.version;
    // l'indirizzo non si rilegge mai
    const read = await api('GET', `/integrations/${colId}/destination`, USER.fserra);
    expect(read.status).toBe(405);
    expect(read.body.error.code).toBe('METHOD_NOT_ALLOWED');
  });
  it('nel database: cifrato (AES-256-GCM), e agh_app non può leggere la colonna del segreto', async () => {
    const [row] = await q(`select secret_ciphertext, secret_nonce, key_version from integration_connections where id = $1`, [colId]);
    expect(Buffer.from(row.secret_ciphertext).toString('latin1')).not.toContain(SECRET);
    expect(row.secret_nonce).toHaveLength(12);
    // drizzle avvolge l'errore del database: il motivo vero è nella causa
    const denied = async (p: Promise<unknown>) => {
      const e: any = await p.then(() => null, (x) => x);
      expect(e, 'la richiesta doveva essere rifiutata').not.toBeNull();
      expect(String(e.cause?.message ?? e.message)).toMatch(/permission denied/i);
    };
    await denied(withTenant(appDb.db, TENANT.alfa, (tx) => tx.execute(sql`select secret_ciphertext from integration_connections`)));
    await denied(withTenant(appDb.db, TENANT.alfa, (tx) => tx.execute(sql`select secret_nonce from integration_connections`)));
    await denied(withTenant(appDb.db, TENANT.alfa, (tx) => tx.execute(sql`delete from outbound_deliveries`)));
    await denied(withTenant(appDb.db, TENANT.alfa, (tx) => tx.execute(sql`delete from integration_connections`)));
  });
  it('senza prova riuscita non si chiede l’approvazione (409 GATE_NOT_SATISFIED)', async () => {
    const r = await api('POST', `/integrations/${colId}/submit`, USER.fserra, { version: colVersion });
    expect(r.status, r.raw).toBe(409);
    expect(r.body.error.details.unmet.map((u: any) => u.key)).toEqual(['test_delivered']);
  });
  it('messaggio di prova: testo fisso, la lettura del segreto è registrata, al più 3 all’ora (429)', async () => {
    const t = await api('POST', `/integrations/${colId}/test`, USER.fserra, {});
    expect(t.status, t.raw).toBe(200);
    expect(t.body).toEqual({ delivered: true, errorClass: null, errorLabel: null, text: 'AI Governance Hub — Messaggio di prova: il collegamento con questo canale funziona.' });
    expect(chat.sent.at(-1)).toMatchObject({ url: SECRET_URL, host: 'alfa.webhook.office.com', provider: 'teams', text: t.body.text });
    const reads = await q(`select actor_id, after from audit_events where action = 'integration.secret_read' and entity_id = $1`, [colId]);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ actor_id: USER.fserra, after: { reason: 'prova' } });
    chat.next.push({ ok: false, errorClass: 'http_4xx', status: 404 });
    const fail = await api('POST', `/integrations/${colId}/test`, USER.fserra, {});
    expect(fail.body).toMatchObject({ delivered: false, errorClass: 'http_4xx' });
    expect((await api('POST', `/integrations/${colId}/test`, USER.fserra, {})).status).toBe(200);
    const fourth = await api('POST', `/integrations/${colId}/test`, USER.fserra, {});
    expect(fourth.status, fourth.raw).toBe(429);
    expect(fourth.body.error.code).toBe('TEST_RATE_LIMITED');
  });
  it('invio all’approvazione: decide Security (Paolo), mai chi ha chiesto; attività e avviso senza indirizzo', async () => {
    const r = await api('POST', `/integrations/${colId}/submit`, USER.fserra, { version: colVersion });
    expect(r.status, r.raw).toBe(202);
    expect(r.body).toMatchObject({ status: 'awaiting_approval', deciderName: 'Paolo Greco' });
    expect(r.body.whatHappensNext).toMatch(/^Paolo Greco \(Security\) decide entro il .+\. Finché non approva non parte nessun avviso\.$/);
    const [task] = await q(`select assignee_id, category, module, decider_roles, assessed_by from tasks where id = $1`, [r.body.taskId]);
    expect(task).toMatchObject({ assignee_id: USER.paolo, category: 'integration_approval', module: 'integrations', decider_roles: ['security', 'caio'], assessed_by: USER.fserra });
    const n = await q(`select title from notifications where user_id = $1 and event = 'integration.decision_needed'`, [USER.paolo]);
    expect(n[0].title).toMatch(/Usciranno solo 2 tipi di avviso, senza nomi\./);
    // giro 23: con la sola intestazione dimostrativa nessuna azione di decisione è proposta (canDecide false)
    const demo = await api('GET', '/integrations', USER.paolo);
    expect([demo.body.status.nextAction, demo.body.items[0].myTurn, demo.body.items[0].permissions.canDecide]).toEqual([null, true, false]);
    const list = await inject('GET', '/integrations', { ...(await sessionOf(USER.paolo)) });
    expect(list.body.status.nextAction).toMatchObject({ key: 'decide', label: 'Decidi il collegamento', connectionId: colId });
    expect(list.body.items[0].myTurn).toBe(true);
    expect(list.body.items[0].permissions.canDecide).toBe(true);
  });
  it('SoD-COL-1: chi ha chiesto non approva (403 con la regola, rifiuto registrato), nemmeno dalla rotta delle attività', async () => {
    const r = await api('POST', `/integrations/${colId}/decision`, USER.fserra, { decision: 'approve', rationale: 'Approvo il mio stesso collegamento' });
    expect(r.status, r.raw).toBe(403);
    expect(r.body.error).toMatchObject({ code: 'SEGREGATION_OF_DUTIES', details: { rule: 'SoD-COL-1' } });
    expect(await q(`select 1 from audit_events where action = 'integration.segregation_refused' and entity_id = $1 and actor_id = $2`, [colId, USER.fserra])).toHaveLength(1);
    const [c] = await q(`select approval_task_id from integration_connections where id = $1`, [colId]);
    const viaTasks = await api('POST', `/tasks/${c.approval_task_id}/decision`, USER.fserra, { action: 'approve', rationale: 'Approvo il mio stesso collegamento' });
    expect(viaTasks.status, viaTasks.raw).toBe(403);
    // né un'altra persona a cui l'attività non è assegnata
    const laura = await api('POST', `/integrations/${colId}/decision`, USER.laura, { decision: 'approve', rationale: 'Approvo senza averla ricevuta' });
    expect(laura.status, laura.raw).toBe(403);
    // rete del database: chi ha chiesto non diventa chi approva
    await expect(q(`update integration_connections set status = 'active', approved_by = requested_by where id = $1`, [colId])).rejects.toThrow(/approva una persona diversa/);
    expect((await q(`select status from integration_connections where id = $1`, [colId]))[0].status).toBe('awaiting_approval');
  });
  it('altro tenant: 404 identico su ogni rotta', async () => {
    const ok404 = (r: { status: number; body: any }) => {
      expect(r.status).toBe(404);
      expect(r.body.error.code).toBe('NOT_FOUND');
    };
    await api('PATCH', '/modules/integrations', USER.anna, { active: true, rationale: 'Attiviamo gli avvisi per la prova' });
    ok404(await api('GET', `/integrations/${colId}`, USER.anna));
    ok404(await api('PUT', `/integrations/${colId}/destination`, USER.anna, { destinationUrl: SLACK_URL(9), version: 1 }));
    ok404(await api('PUT', `/integrations/${colId}/events`, USER.anna, { events: ['overdue'], version: 1 }));
    ok404(await api('POST', `/integrations/${colId}/test`, USER.anna, {}));
    ok404(await api('POST', `/integrations/${colId}/submit`, USER.anna, { version: 1 }));
    ok404(await api('POST', `/integrations/${colId}/decision`, USER.anna, { decision: 'approve', rationale: 'Approvo da un’altra organizzazione' }));
    ok404(await api('POST', `/integrations/${colId}/resume`, USER.anna, { rationale: 'Riprendo da un’altra organizzazione' }));
    ok404(await api('POST', `/integrations/${colId}/revoke`, USER.anna, { rationale: 'Scollego da un’altra organizzazione' }));
    const list = await api('GET', '/integrations', USER.anna);
    expect(list.body.items).toEqual([]);
    expect((await q(`select status from integration_connections where id = $1`, [colId]))[0].status).toBe('awaiting_approval');
  });
  it('Paolo (Security) approva: attivo (con la sola intestazione dimostrativa no, da nessuna rotta)', async () => {
    const [c0] = await q(`select approval_task_id from integration_connections where id = $1`, [colId]);
    for (const demo of [
      await call(app, 'POST', `/integrations/${colId}/decision`, USER.paolo, { decision: 'approve', rationale: 'Approvo senza sessione vera' }),
      await call(app, 'POST', `/tasks/${c0.approval_task_id}/decision`, USER.paolo, { action: 'approve', rationale: 'Approvo senza sessione vera' }),
    ]) {
      expect(demo.status, demo.raw).toBe(403);
      expect(demo.body.error.details.reason).toBe('session_required');
    }
    const r = await api('POST', `/integrations/${colId}/decision`, USER.paolo, { decision: 'approve', rationale: 'Solo frasi fisse senza nomi: approvo il canale' });
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toEqual({ status: 'active', whatHappensNext: 'Gli avvisi scelti partono da soli. Puoi scollegare in qualunque momento.' });
    const [c] = await q(`select status, approved_by, version from integration_connections where id = $1`, [colId]);
    expect(c).toMatchObject({ status: 'active', approved_by: USER.paolo });
    colVersion = c.version;
    expect(await q(`select 1 from audit_events where action = 'integration.approved' and entity_id = $1 and actor_id = $2`, [colId, USER.paolo])).toHaveLength(1);
  });
});

describe('avvisi in uscita: elenco chiuso, testo fisso senza nomi', () => {
  it('nuova decisione e nuovo incidente da classificare: escono col modello; titoli e nomi MAI', async () => {
    chat.sent = [];
    const dec = await newTask({ category: 'policy', module: 'registry', title: 'Decidere su Mario Rossi e l’impiego SmartHub Assist', due: '2026-12-15' });
    await notify(TENANT.alfa, { event: 'task.assigned', title: 'Decidere su Mario Rossi e l’impiego SmartHub Assist', link: { kind: 'task', id: dec } });
    const inc = await newTask({ kind: 'action', category: 'incident_triage', module: 'incidents', title: 'Classificare: Mario Rossi segnala un errore di SmartHub' });
    await notify(TENANT.alfa, { event: 'task.assigned', title: 'Classificare: Mario Rossi segnala un errore di SmartHub', link: { kind: 'task', id: inc }, userIds: [USER.fserra, USER.laura] });
    // stessa decisione notificata a due persone: un solo avviso
    await notify(TENANT.alfa, { event: 'task.assigned', title: 'Decidere', link: { kind: 'task', id: dec }, userIds: [USER.paolo] });
    const r = await job();
    expect(r.sent).toBe(2);
    expect(chat.sent.map((m) => m.text)).toEqual([
      chatText('decision_waiting', { module: 'registry', dueDate: '2026-12-15', appBaseUrl: BASE }).text,
      `AI Governance Hub — È stato segnalato un incidente da classificare. Apri: ${BASE}/incidenti`,
    ]);
    expect(chat.sent[0].text).toMatch(/^AI Governance Hub — C’è una decisione da prendere \(.+\)\. Scadenza: .+\. Apri le tue attività: https:\/\/hub\.ente-di-prova\.example\/attivita$/);
    for (const m of chat.sent) {
      expect(m.text).not.toMatch(/Mario|Rossi|SmartHub|Laura|Franco/);
      expect(m.url).toBe(SECRET_URL);
    }
    const reads = await q(`select actor_id, actor_name, after from audit_events where action = 'integration.secret_read' and entity_id = $1 and after->>'reason' = 'invio'`, [colId]);
    expect(reads.length).toBeGreaterThanOrEqual(1);
    expect(reads[0]).toMatchObject({ actor_id: null, actor_name: 'Sistema' });
  });
  it('avvisi non scelti, di sicurezza, di usi non autorizzati (anche anonimi) o sulle persone: non escono mai', async () => {
    chat.sent = [];
    const before = (await deliveries(colId)).length;
    const dec = await newTask({ category: 'policy', module: 'registry', title: 'Altra decisione' });
    await notify(TENANT.alfa, { event: 'role.proposed', title: 'Nomina proposta', link: { kind: 'task', id: dec } });
    await notify(TENANT.alfa, { event: 'auth.login_failed', title: 'Accesso fallito', link: null });
    await q(`insert into tenant_modules (tenant_id, module, active, changed_at) values ($1, 'shadow_ai', true, now()) on conflict (tenant_id, module) do update set active = true`, [TENANT.alfa]);
    const sh = await newTask({ category: 'shadow_risk', module: 'shadow_ai', title: 'Segnalazione anonima di uno strumento' });
    await notify(TENANT.alfa, { event: 'task.assigned', title: 'Segnalazione anonima', link: { kind: 'task', id: sh } });
    const pe = await newTask({ category: 'qualification_grant', module: 'registry', title: 'Qualificare Mario Rossi' });
    await notify(TENANT.alfa, { event: 'task.assigned', title: 'Qualificare Mario Rossi', link: { kind: 'task', id: pe } });
    // `overdue` non è tra gli avvisi scelti da COL-01
    await notify(TENANT.alfa, { event: 'task.overdue', title: 'In ritardo', link: { kind: 'task', id: dec } });
    expect((await deliveries(colId)).length).toBe(before);
    expect((await job()).sent).toBe(0);
    expect(chat.sent).toEqual([]);
  });
});

describe('SoD-COL-2: un cambio dopo l’approvazione ferma gli invii fino alla nuova approvazione', () => {
  it('un avviso in più: torna in bozza, la coda si annulla, non parte nulla', async () => {
    const dec = await newTask({ category: 'policy', module: 'registry', title: 'Decisione in coda' });
    await notify(TENANT.alfa, { event: 'task.assigned', title: 'x', link: { kind: 'task', id: dec } });
    expect((await deliveries(colId, `status = 'queued'`)).length).toBe(1);
    const r = await api('PUT', `/integrations/${colId}/events`, USER.fserra, { events: ['decision_waiting', 'incident_new', 'overdue'], version: colVersion });
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toMatchObject({ status: 'draft', lastTestOkAt: expect.any(String) });
    colVersion = r.body.version;
    expect((await deliveries(colId, `status = 'queued'`)).length).toBe(0);
    chat.sent = [];
    expect((await job()).sent).toBe(0);
    // versione vecchia: 409
    const stale = await api('PUT', `/integrations/${colId}/events`, USER.fserra, { events: ['overdue'], version: colVersion - 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('CONNECTION_STATE_CHANGED');
  });
  it('indirizzo nuovo: serve una prova nuova; chi ha modificato resta escluso dall’approvazione', async () => {
    const r = await api('PUT', `/integrations/${colId}/destination`, USER.fserra, { destinationUrl: SECRET_URL.replace('/abc', '/def'), version: colVersion });
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toMatchObject({ status: 'draft', lastTestOkAt: null });
    expect(r.raw).not.toContain(SECRET);
    colVersion = r.body.version;
    const ev = await q(`select after from audit_events where action = 'integration.destination_replaced' and entity_id = $1`, [colId]);
    expect(ev[0].after.fingerprint).toMatch(/^[0-9a-f]{4}$/);
    const sub = await api('POST', `/integrations/${colId}/submit`, USER.fserra, { version: colVersion });
    expect(sub.status).toBe(409);
    await q(`delete from outbound_deliveries where connection_id = $1 and event_kind = 'test'`, [colId]);
    expect((await api('POST', `/integrations/${colId}/test`, USER.fserra, {})).body.delivered).toBe(true);
    const ok = await api('POST', `/integrations/${colId}/submit`, USER.fserra, { version: colVersion });
    expect(ok.status, ok.raw).toBe(202);
    const dec = await api('POST', `/integrations/${colId}/decision`, USER.paolo, { decision: 'approve', rationale: 'Nuovo indirizzo verificato: approvo' });
    expect(dec.status, dec.raw).toBe(200);
    colVersion = (await q(`select version from integration_connections where id = $1`, [colId]))[0].version;
  });
});

describe('limiti e raffiche (C-07)', () => {
  it('31 e più avvisi in un’ora: ne partono 30, poi un solo avviso «Ci sono altre N novità»', async () => {
    chat.sent = [];
    const at = new Date(clockNow().getTime() + 2 * 60 * MINUTE);
    for (let i = 0; i < 35; i++) {
      await q(
        `insert into outbound_deliveries (tenant_id, connection_id, event_kind, text, link_path, dedupe_key, status, next_attempt_at, created_at) values ($1, $2, 'overdue', $3, '/attivita', $4, 'queued', $5, $5)`,
        [TENANT.alfa, colId, `AI Governance Hub — Una scadenza è passata (Incidenti). Apri: ${BASE}/attivita`, `burst:${i}`, new Date(at.getTime() - 1000)],
      );
    }
    const r1 = await job(at);
    expect(r1.sent).toBe(30);
    expect(r1.overflow).toBe(1);
    const r2 = await job(new Date(at.getTime() + 2 * MINUTE));
    expect(r2.sent).toBe(1);
    expect(chat.sent.at(-1)!.text).toBe(`AI Governance Hub — Ci sono altre 5 novità: aprile nella piattaforma. ${BASE}/attivita`);
    expect(chat.sent).toHaveLength(31);
  });
  it('al più 5 collegamenti non scollegati (409 CONNECTION_LIMIT)', async () => {
    for (let i = 2; i <= 5; i++) {
      const r = await api('POST', '/integrations', USER.fserra, { provider: 'slack', label: `Canale ${i}`, destinationUrl: SLACK_URL(i), events: ['overdue'] });
      expect(r.status, r.raw).toBe(201);
    }
    const sixth = await api('POST', '/integrations', USER.fserra, { provider: 'slack', label: 'Canale 6', destinationUrl: SLACK_URL(6), events: ['overdue'] });
    expect(sixth.status, sixth.raw).toBe(409);
    expect(sixth.body.error.code).toBe('CONNECTION_LIMIT');
  });
});

describe('pausa automatica e ripresa', () => {
  it('tre invii falliti di fila: in pausa, evento e avviso a chi amministra e al CAIO; la ripresa chiede una prova riuscita', async () => {
    chat.sent = [];
    const at = new Date(clockNow().getTime() + 4 * 60 * MINUTE);
    for (let i = 0; i < 3; i++) {
      await q(
        `insert into outbound_deliveries (tenant_id, connection_id, event_kind, text, link_path, dedupe_key, status, next_attempt_at, created_at) values ($1, $2, 'overdue', 'AI Governance Hub — Una scadenza è passata (Incidenti). Apri: x', '/attivita', $3, 'queued', $4, $4)`,
        [TENANT.alfa, colId, `fail:${i}`, new Date(at.getTime() - 1000)],
      );
    }
    chat.next = [
      { ok: false, errorClass: 'http_5xx', status: 500 },
      { ok: false, errorClass: 'http_5xx', status: 502 },
      { ok: false, errorClass: 'http_5xx', status: 503 },
    ];
    const r = await job(at);
    expect(r).toMatchObject({ retried: 3, paused: 1 });
    const [c] = await q(`select status, paused_reason from integration_connections where id = $1`, [colId]);
    expect(c).toEqual({ status: 'paused', paused_reason: 'http_5xx' });
    expect(await q(`select 1 from notifications where event = 'integration.paused' and user_id = $1`, [USER.fserra])).toHaveLength(1);
    expect(await q(`select 1 from job_item_failures where job = 'connections.send' and resolved_at is null`)).not.toHaveLength(0);
    // in pausa non parte nulla
    expect((await job(new Date(at.getTime() + 10 * MINUTE))).sent).toBe(0);
    // Security non riprende; il CAIO-amministratore sì, con una prova riuscita
    expect((await api('POST', `/integrations/${colId}/resume`, USER.paolo, { rationale: 'Riprendo il collegamento sistemato' })).status).toBe(403);
    await q(`delete from outbound_deliveries where connection_id = $1 and event_kind = 'test'`, [colId]);
    chat.next = [{ ok: false, errorClass: 'timeout' }];
    const bad = await api('POST', `/integrations/${colId}/resume`, USER.fserra, { rationale: 'Riprendo il collegamento sistemato' });
    expect(bad.status, bad.raw).toBe(409);
    expect(bad.body.error).toMatchObject({ code: 'GATE_NOT_SATISFIED', details: { errorClass: 'timeout' } });
    const good = await api('POST', `/integrations/${colId}/resume`, USER.fserra, { rationale: 'Riprendo il collegamento sistemato' });
    expect(good.status, good.raw).toBe(200);
    expect(good.body.status).toBe('active');
  });
});

describe('scollegamento (SoD-COL-4, C-08)', () => {
  it('con 100 avvisi in coda: nessuno parte dopo la risposta; segreto cancellato; definitivo', async () => {
    chat.sent = [];
    const at = new Date(clockNow().getTime() + 6 * 60 * MINUTE);
    for (let i = 0; i < 100; i++) {
      await q(
        `insert into outbound_deliveries (tenant_id, connection_id, event_kind, text, link_path, dedupe_key, status, next_attempt_at, created_at) values ($1, $2, 'overdue', 'AI Governance Hub — Una scadenza è passata (Incidenti). Apri: x', '/attivita', $3, 'queued', $4, $4)`,
        [TENANT.alfa, colId, `revoke:${i}`, new Date(at.getTime() - 1000)],
      );
    }
    // Security scollega senza seconda persona
    const r = await api('POST', `/integrations/${colId}/revoke`, USER.paolo, { rationale: 'Il canale non serve più a nessuno' });
    expect(r.status, r.raw).toBe(200);
    expect(r.body.status).toBe('revoked');
    expect(r.body.cancelledDeliveries).toBeGreaterThanOrEqual(100);
    expect((await job(at)).sent).toBe(0);
    expect(chat.sent).toEqual([]);
    const [c] = await q(`select status, secret_ciphertext, secret_nonce from integration_connections where id = $1`, [colId]);
    expect(c).toEqual({ status: 'revoked', secret_ciphertext: null, secret_nonce: null });
    const again = await api('POST', `/integrations/${colId}/revoke`, USER.fserra, { rationale: 'Scollego di nuovo il canale' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('CONNECTION_REVOKED');
    await expect(q(`update integration_connections set status = 'draft' where id = $1`, [colId])).rejects.toThrow(/definitivo/);
  });
  it('a presidio spento si scollega ancora; le altre azioni no', async () => {
    const off = await api('PATCH', '/modules/integrations', USER.fserra, { active: false, rationale: 'Spegniamo gli avvisi per una verifica' });
    expect(off.status, off.raw).toBe(200);
    const list = await api('GET', '/integrations', USER.fserra);
    const other = list.body.items.find((x: any) => x.status === 'draft');
    expect((await api('POST', `/integrations/${other.id}/test`, USER.fserra, {})).body.error.code).toBe('MODULE_INACTIVE');
    expect((await api('POST', `/integrations/${other.id}/revoke`, USER.fserra, { rationale: 'Scollego anche a presidio spento' })).status).toBe(200);
    await api('PATCH', '/modules/integrations', USER.fserra, { active: true, rationale: 'Riaccendiamo gli avvisi dopo la verifica' });
  });
});

describe('il segreto non esce mai (C-04)', () => {
  it('né nelle risposte, né nel registro, né negli avvisi, nelle attività, negli errori dei giri o nei log', async () => {
    expect(responses.length).toBeGreaterThan(30);
    for (const raw of responses) expect(raw).not.toContain(SECRET);
    const like = `%${SECRET}%`;
    expect((await q(`select count(*)::int n from audit_events where summary like $1 or coalesce(after::text, '') like $1 or coalesce(before::text, '') like $1 or coalesce(rationale, '') like $1`, [like]))[0].n).toBe(0);
    expect((await q(`select count(*)::int n from notifications where title like $1 or coalesce(body, '') like $1`, [like]))[0].n).toBe(0);
    expect((await q(`select count(*)::int n from tasks where title like $1 or facts::text like $1 or coalesce(summary_title, '') like $1`, [like]))[0].n).toBe(0);
    expect((await q(`select count(*)::int n from job_item_failures where message like $1`, [like]))[0].n).toBe(0);
    expect((await q(`select count(*)::int n from outbound_deliveries where text like $1`, [like]))[0].n).toBe(0);
    expect((await q(`select count(*)::int n from integration_connections where destination_host like $1 or label like $1`, [like]))[0].n).toBe(0);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toContain(SECRET);
    expect(logs.join('\n')).not.toContain('alfa.webhook.office.com');
  });
});

describe('autenticazione recente (sessione vera)', () => {
  type Res = { status: number; body: any; headers: Record<string, any>; raw: string };
  async function req(method: string, url: string, o: { cookie?: string; csrf?: string; body?: unknown } = {}): Promise<Res> {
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
  it('l’amministratore con una sessione non recente riceve 403 REAUTH_REQUIRED', async () => {
    await q(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where user_id = $1`, [USER.fserra]);
    const r = await req('POST', '/auth/login', { body: { email: 'franco.serra@alfa.example', password: DEMO_PASSWORD } });
    expect(r.body.status, r.raw).toBe('mfa_setup_required');
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    const en = await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } });
    expect(en.status, en.raw).toBe(200);
    const sc = en.headers['set-cookie'];
    const cookie = (Array.isArray(sc) ? sc : [sc]).map(String).find((x) => /agh_session=/.test(x))!.split(';')[0];
    const s = await req('GET', '/auth/session', { cookie });
    await q(`update auth_sessions set created_at = now() - interval '10 minutes', reauthenticated_at = null where user_id = $1`, [USER.fserra]);
    const old = await req('POST', '/integrations', { cookie, csrf: s.body.csrfToken, body: { provider: 'slack', label: 'Canale nuovo', destinationUrl: SLACK_URL(7), events: ['overdue'] } });
    expect(old.status, old.raw).toBe(403);
    expect(old.body.error.code).toBe('REAUTH_REQUIRED');
    expect(old.raw).not.toContain(SECRET);
  });
});

describe('configurazione', () => {
  it('senza configurazione l’uscita è spenta; nei test l’ambiente non la accende mai', () => {
    expect(outboundConfigFromEnv({}, 'production', BASE).enabled).toBe(false);
    const key = crypto.randomBytes(32).toString('hex');
    expect(outboundConfigFromEnv({ OUTBOUND_ENCRYPTION_KEY: key }, 'production', BASE).transport).toBe('https');
    expect(outboundConfigFromEnv({ OUTBOUND_ENCRYPTION_KEY: key }, 'development', BASE).transport).toBe('simulated');
    expect(outboundConfigFromEnv({ OUTBOUND_ENCRYPTION_KEY: key, OUTBOUND_TRANSPORT: 'https' }, 'test', BASE).enabled).toBe(false);
    expect(() => outboundConfigFromEnv({ OUTBOUND_ENCRYPTION_KEY: 'corta' }, 'production', BASE)).toThrow(/32 byte/);
    expect(() => outboundConfigFromEnv({ OUTBOUND_TRANSPORT: 'piccione' }, 'production', BASE)).toThrow(/OUTBOUND_TRANSPORT/);
  });
  it('produzione: niente simulato, chiave dedicata e diversa da quella dell’accesso, collegamento https, limiti', () => {
    const authKey = crypto.randomBytes(32).toString('hex');
    const base = loadConfig({ nodeEnv: 'production', databaseUrl: 'postgres://u:p@127.0.0.1:5433/x' });
    const pp = (outbound: OutboundConfig, mfa: string | null = authKey) => productionProblems({ ...base, auth: { ...base.auth, mfaEncryptionKey: mfa } as any, outbound }).filter((x) => /OUTBOUND|APP_BASE_URL/.test(x));
    const on: OutboundConfig = { ...outboundOff('https://hub.example.it'), transport: 'https', enabled: true, key: crypto.randomBytes(32) };
    expect(pp(on)).toEqual([]);
    expect(pp({ ...on, transport: 'simulated' }).join(' ')).toMatch(/simulated non ammesso/);
    expect(pp({ ...on, key: null }).join(' ')).toMatch(/OUTBOUND_ENCRYPTION_KEY obbligatoria/);
    expect(pp({ ...on, key: Buffer.from(authKey, 'hex') }).join(' ')).toMatch(/diversa da AUTH_MFA_ENCRYPTION_KEY/);
    expect(pp({ ...on, appBaseUrl: 'http://hub.example.it' }).join(' ')).toMatch(/APP_BASE_URL/);
    expect(pp({ ...on, maxPerTenantHour: 100_000 }).join(' ')).toMatch(/OUTBOUND_MAX_PER_TENANT_HOUR/);
    expect(pp(outboundOff('http://localhost:5173'))).toEqual([]);
  });
});
