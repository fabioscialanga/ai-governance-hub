/**
 * Invio delle e-mail: coda d'uscita nella stessa transazione dell'avviso, lavoro d'invio con ritentativi e isolamento
 * degli errori, preferenze, collegamenti d'invito e di reimpostazione alla sola persona interessata, sicurezza dei
 * testi (iniezione di intestazioni, nessun testo delle persone, indirizzo base dalla configurazione), limiti di
 * frequenza, isolamento per tenant, nessun token nei registri, e-mail spenta = comportamento di prima.
 * NESSUNA e-mail esce dalla macchina: solo il trasporto in memoria (MemoryTransport).
 *
 * I test condividono lo stato e girano in ordine.
 */
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, TENANT, USER } from './helpers.js';
import { buildApp } from '../src/app.js';
import { loadConfig, productionProblems } from '../src/config.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { enqueueNotification } from '../src/notifications/index.js';
import { recordFailures } from '../src/jobs/failures.js';
import { now as clockNow, MINUTE } from '../src/util/clock.js';
import { emailConfigFromEnv, type EmailConfig } from '../src/email/config.js';
import { categoryOf, headerSafe, isSecurityEvent, render, renderProblems, type RenderInput } from '../src/email/templates.js';
import { checkMessage, createTransport, MemoryTransport, smtpError } from '../src/email/transport.js';
import { runEmailJob } from '../src/email/worker.js';
import { emailEnabled } from '../src/email/outbox.js';

const BASE = 'https://hub.ente-di-prova.example';
const EMAIL_ON: EmailConfig = {
  transport: 'file', enabled: true, appBaseUrl: BASE, from: 'avvisi@ente-di-prova.example', smtp: null,
  fileDir: TEST_STORAGE + '/mail-mai-usata', maxPerRecipientHour: 100, maxPerTenantHour: 1000, digestHour: 0,
};
const E = { fserra: 'franco.serra@alfa.example', roberto: 'roberto.lombardi@alfa.example' };

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
const mail = new MemoryTransport();
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;
const later = (ms = MINUTE) => new Date(clockNow().getTime() + ms);
/** Il lavoro d'invio con la chiave dei segreti dell'app (serve a decifrare i collegamenti). */
let key: Buffer;
const run = (o: { cfg?: EmailConfig; at?: Date; tenantId?: string } = {}) => runEmailJob(appDb.db, mail, o.cfg ?? EMAIL_ON, key ?? null, { at: o.at ?? later(1000), tenantId: o.tenantId, onError: (_t, e) => console.error('ERRORE DEL GIRO', e) });
const runWithKey = (o: { cfg?: EmailConfig; at?: Date; tenantId?: string } = {}) =>
  runEmailJob(appDb.db, mail, o.cfg ?? EMAIL_ON, key, { at: o.at ?? later(1000), tenantId: o.tenantId, onError: (_t, e) => console.error(e) });

type Res = { status: number; body: any; headers: Record<string, any>; raw: string };
async function req(method: string, url: string, o: { cookie?: string | null; csrf?: string; body?: unknown; host?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = {};
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers['x-csrf-token'] = o.csrf;
  if (o.host) headers.host = o.host;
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
  expect(line, `cookie di sessione atteso: ${r.raw}`).toBeTruthy();
  return line!.split(';')[0];
};
async function login(email: string, userId: string) {
  await q(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where user_id = $1`, [userId]);
  const r = await req('POST', '/auth/login', { body: { email, password: DEMO_PASSWORD } });
  let cookie: string;
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    const en = await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } });
    expect(en.status, en.raw).toBe(200);
    cookie = cookieOf(en);
  } else {
    expect(r.status, r.raw).toBe(200);
    cookie = cookieOf(r);
  }
  const s = await req('GET', '/auth/session', { cookie });
  return { cookie, csrf: s.body.csrfToken as string };
}
const notify = (tenantId: string, userIds: string[], o: { event?: string; title?: string; urgent?: boolean; link?: { kind: 'task'; id: string } | null } = {}) =>
  withTenant(appDb.db, tenantId, (tx) => enqueueNotification(tx, tenantId, { userIds, event: o.event ?? 'task.assigned', title: o.title ?? 'Avviso di prova', urgent: o.urgent ?? false, link: o.link ?? null }));
const outbox = (where = 'true', params: unknown[] = []) => q(`select * from email_outbox where ${where} order by created_at, id`, params);
/** Indirizzo usato dall'invio: quello dell'account d'accesso, altrimenti quello della persona. */
const addr = async (userId: string) => (await q(`select coalesce(a.email_normalized, lower(u.email)) as e from users u left join auth_accounts a on a.user_id = u.id where u.id = $1`, [userId]))[0].e as string;
const tokenOf = (text: string) => /\/password\/imposta\/([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? null;
/** Nessuna traccia del token in registro, errori dei giri, coda (dopo l'invio). */
async function tokenNowhere(token: string) {
  expect((await q(`select count(*)::int n from audit_events where summary like $1 or coalesce(after::text, '') like $1 or coalesce(before::text, '') like $1`, [`%${token}%`]))[0].n).toBe(0);
  expect((await q(`select count(*)::int n from job_item_failures where message like $1`, [`%${token}%`]))[0].n).toBe(0);
  expect((await q(`select count(*)::int n from email_outbox where coalesce(secret_enc, '') like $1 or params::text like $1 or coalesce(last_error, '') like $1`, [`%${token}%`]))[0].n).toBe(0);
  expect((await q(`select count(*)::int n from notifications where title like $1 or coalesce(body, '') like $1`, [`%${token}%`]))[0].n).toBe(0);
}

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  appDb = createDb(TEST_DB);
});
afterAll(async () => {
  await appDb?.pool.end();
  await admin?.end();
  await app?.close();
});
beforeEach(async () => {
  await q('delete from auth_throttle');
});

describe('configurazione', () => {
  it('senza configurazione l’invio è spento; nei test l’ambiente non lo accende mai (nemmeno con SMTP_HOST)', () => {
    expect(emailConfigFromEnv({}, 'production', 'https://x.example').enabled).toBe(false);
    expect(emailConfigFromEnv({ SMTP_HOST: 'smtp.example', SMTP_FROM: 'a@b.example' }, 'production', 'https://x.example').transport).toBe('smtp');
    expect(emailConfigFromEnv({ SMTP_HOST: 'smtp.example', SMTP_FROM: 'a@b.example', EMAIL_TRANSPORT: 'smtp' }, 'test', 'https://x.example').enabled).toBe(false);
    expect(() => createTransport({ ...EMAIL_ON, transport: 'smtp', smtp: { host: 'smtp.example', port: 587, user: null, password: null, tls: 'starttls' } }, 'test')).toThrow(/vietato nei test/);
  });
  it('mittente con a capo o con nome, host strano, TLS sconosciuto: l’avvio si ferma', () => {
    const base = { SMTP_HOST: 'smtp.example' };
    expect(() => emailConfigFromEnv({ ...base, SMTP_FROM: 'a@b.example\r\nBcc: x@evil.example' }, 'development', 'http://localhost:5173')).toThrow(/SMTP_FROM/);
    expect(() => emailConfigFromEnv({ ...base, SMTP_FROM: 'Avvisi <a@b.example>' }, 'development', 'http://localhost:5173')).toThrow(/SMTP_FROM/);
    expect(() => emailConfigFromEnv({ SMTP_HOST: 'smtp.example\r\nX: y', SMTP_FROM: 'a@b.example' }, 'development', 'http://localhost:5173')).toThrow(/SMTP_HOST/);
    expect(() => emailConfigFromEnv({ ...base, SMTP_FROM: 'a@b.example', SMTP_TLS: 'forse' }, 'development', 'http://localhost:5173')).toThrow(/SMTP_TLS/);
  });
  it('produzione: TLS obbligatorio, niente trasporto su file, indirizzo base https, limiti di frequenza', () => {
    const cfg = loadConfig({ nodeEnv: 'production', databaseUrl: 'postgres://u:p@127.0.0.1:5433/x' });
    const probs = (email: Partial<EmailConfig>) => productionProblems({ ...cfg, email: { ...EMAIL_ON, transport: 'smtp', smtp: { host: 'smtp.example', port: 587, user: null, password: null, tls: 'starttls' }, ...email } as EmailConfig }).filter((p) => /SMTP|EMAIL|APP_BASE/.test(p));
    expect(probs({})).toEqual([]);
    expect(probs({ smtp: { host: 'smtp.example', port: 25, user: null, password: null, tls: 'none' } }).join()).toMatch(/SMTP_TLS=none/);
    expect(probs({ transport: 'file', smtp: null }).join()).toMatch(/EMAIL_TRANSPORT=file/);
    expect(probs({ appBaseUrl: 'http://hub.example' }).join()).toMatch(/APP_BASE_URL/);
    expect(probs({ maxPerRecipientHour: 100000 }).join()).toMatch(/EMAIL_MAX_PER_RECIPIENT_HOUR/);
  });
});

describe('testi delle e-mail', () => {
  const input = (o: Partial<RenderInput>): RenderInput => ({ kind: 'notification', event: 'task.assigned', urgent: false, security: false, linkKind: null, linkId: null, params: {}, pref: 'urgent', ...o });
  it('oggetto chiaro su una riga, «perché ricevi questa e-mail», glossario rispettato, nessun HTML', () => {
    for (const i of [
      input({}), input({ urgent: true, event: 'incident.escalated' }), input({ event: 'role.proposed', security: true }), input({ event: 'audit.chain_broken', security: true, urgent: true }),
      input({ kind: 'digest', event: 'digest.daily', params: { count: 3 } }), input({ kind: 'forgot_ack', event: 'auth.password_reset_requested' }),
      input({ kind: 'access_link', event: 'auth.invite_link', params: { purpose: 'invite', expiresAt: '2026-12-01T10:00:00Z' }, secretLink: `${BASE}/password/imposta/abc` }),
    ]) {
      const r = render(i, BASE);
      expect(r.subject).not.toMatch(/[\r\n]/);
      expect(r.subject.startsWith('[AI Governance Hub] ')).toBe(true);
      expect(r.text).toMatch(/Perché ricevi questa e-mail/);
      expect(r.text).not.toMatch(/<[a-z!/]/i);
      expect(renderProblems(r), `${i.kind}/${i.event}`).toEqual([]);
    }
  });
  it('categorie e avvisi di sicurezza dal solo tipo di evento; collegamenti solo a pagine fisse con identificativi UUID', () => {
    expect(isSecurityEvent('role.proposed')).toBe(true);
    expect(isSecurityEvent('audit.chain_broken')).toBe(true);
    expect(isSecurityEvent('user.governance_reactivated')).toBe(true);
    expect(isSecurityEvent('task.assigned')).toBe(false);
    expect(categoryOf('incident.escalated')).toBe('un incidente');
    const r = render(input({ linkKind: 'task', linkId: '../../evil' }), BASE);
    expect(r.text).toContain(`${BASE}/\r\n`);
    expect(r.text).not.toContain('evil');
  });
  it('iniezione di intestazioni: a capo tolti dall’oggetto; destinatari multipli, nomi e a capo rifiutati', () => {
    expect(headerSafe('Ciao\r\nBcc: x@evil.example')).toBe('Ciao Bcc: x@evil.example');
    expect(headerSafe('a b\u0000c')).toBe('a b c');
    for (const to of ['a@b.example\r\nBcc: x@evil.example', 'a@b.example, x@evil.example', 'a@b.example;x@evil.example', 'Nome <a@b.example>', '"a"@b.example', 'a@b']) {
      expect(() => checkMessage({ to, subject: 'x', text: 'y' }, 'avvisi@ente.example'), to).toThrow();
    }
    expect(checkMessage({ to: 'a@b.example', subject: 'x\r\nBcc: y@evil.example', text: 'y' }, null).subject).toBe('x Bcc: y@evil.example');
  });
  it('gli errori del server SMTP diventano frasi fisse (mai il testo del server, che può contenere l’indirizzo)', () => {
    const e = smtpError({ code: 'EENVELOPE', responseCode: 550, message: '550 5.1.1 <mario.rossi@ente.example>: Recipient address rejected' });
    expect(e.message).not.toContain('mario');
    expect(e.message).toMatch(/destinatario o mittente rifiutato \(risposta 550\)/);
    expect(e.permanent).toBe(true);
  });
});

describe('e-mail spenta: la piattaforma funziona come prima', () => {
  it('GET /auth/config dice emailEnabled: false', async () => {
    const r = await req('GET', '/auth/config');
    expect(r.body.emailEnabled).toBe(false);
    expect(emailEnabled()).toBe(false);
  });
  it('l’invito di un ruolo ordinario restituisce il collegamento a chi invita; nessuna riga in coda', async () => {
    const a = await login(E.fserra, USER.fserra);
    const r = await req('POST', '/users', { ...a, body: { name: 'Ottavio Spento', email: 'ottavio.spento@alfa.example', role: 'security' } });
    expect(r.status, r.raw).toBe(201);
    expect(r.body.deliveredTo).toBe('inviter');
    expect(r.body.link).toMatch(/\/password\/imposta\//);
    await notify(TENANT.alfa, [USER.marco], { urgent: true });
    expect(await outbox()).toEqual([]);
  });
  it('le preferenze si leggono e si scelgono anche a invio spento', async () => {
    const g = await call(app, 'GET', '/me/notification-preferences', USER.marco);
    expect(g.status).toBe(200);
    expect(g.body).toEqual({ email: 'urgent', emailEnabled: false, securityAlwaysSent: true });
  });
});

describe('e-mail accesa', () => {
  beforeAll(async () => {
    await app.close();
    app = await buildApp(
      loadConfig({ nodeEnv: 'test', authMode: 'demo', databaseUrl: TEST_DB, storageDir: TEST_STORAGE, logLevel: 'silent', referenceDate: '2026-11-30', rateLimitMax: 100_000, email: EMAIL_ON }),
    );
    const { resolveMfaKey } = await import('../src/auth/crypto.js');
    key = resolveMfaKey(loadConfig({ nodeEnv: 'test' }));
  });

  it('GET /auth/config dice emailEnabled: true e nient’altro della configurazione', async () => {
    const r = await req('GET', '/auth/config');
    expect(r.body.emailEnabled).toBe(true);
    expect(JSON.stringify(r.body)).not.toMatch(/smtp|avvisi@|ente-di-prova/i);
  });

  let ordinary = '';
  let ordinaryEmail = '';
  it('invito di un ruolo ordinario: il collegamento va per e-mail alla persona e non si mostra a chi invita (Host falsificato ignorato)', async () => {
    const a = await login(E.fserra, USER.fserra);
    ordinaryEmail = 'olga.accesa@alfa.example';
    const r = await req('POST', '/users', { ...a, host: 'evil.example', body: { name: 'Olga Accesa', email: ordinaryEmail, role: 'security' } });
    expect(r.status, r.raw).toBe(201);
    expect(r.body.link).toBeNull();
    expect(r.body.deliveredTo).toBe('email');
    expect(r.body.expiresAt).toBeTruthy();
    expect(r.raw).not.toMatch(/password\/imposta/);
    ordinary = r.body.user.id;
    const rows = await outbox(`user_id = $1`, [ordinary]);
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe('access_link');
    expect(rows[0].secret_enc).toMatch(/^v1\./);
    // origine registrata come prima
    // giro 22 (T-228): l'invito consegnato per e-mail non fa origine di per sé; giro 24 (T-231): finché la persona non
    // conferma l'indirizzo (scelto da chi l'ha creata) il collegamento per e-mail torna a chi l'ha scelto → origine «invite»
    expect((await q(`select kind, ref from account_origins where user_id = $1 and origin_user_id = $2 order by kind`, [ordinary, USER.fserra]))).toEqual([
      { kind: 'create', ref: null },
      { kind: 'invite', ref: 'email_unconfirmed' },
    ]);

    mail.sent.length = 0;
    const res = await runWithKey();
    expect(res.sent).toBeGreaterThanOrEqual(1);
    const m = mail.sent.find((x) => x.to === ordinaryEmail)!;
    expect(m).toBeTruthy();
    expect(m.subject).toBe('[AI Governance Hub] Il tuo invito ad accedere');
    expect(m.text).toContain(`${BASE}/password/imposta/`);
    expect(m.text).not.toContain('evil.example');
    const token = tokenOf(m.text)!;
    // il collegamento funziona (monouso e con scadenza come prima)
    const t = await req('GET', `/auth/password/token/${token}`);
    expect(t.status, t.raw).toBe(200);
    expect(t.body.purpose).toBe('invite');
    const after = (await outbox(`user_id = $1`, [ordinary]))[0];
    expect(after.status).toBe('sent');
    expect(after.secret_enc).toBeNull();
    // traccia dell'invio, senza collegamento né indirizzo
    const ev = await q(`select summary, after::text as after from audit_events where action = 'email.sent' and entity_id = $1`, [ordinary]);
    expect(ev).toHaveLength(1);
    expect(ev[0].summary + ev[0].after).not.toContain(ordinaryEmail);
    await tokenNowhere(token);
  });

  it('nuovo collegamento per una persona ordinaria (POST /users/:id/invite): solo per e-mail; quello vecchio non parte più', async () => {
    const a = await login(E.fserra, USER.fserra);
    const r1 = await req('POST', `/users/${ordinary}/invite`, a);
    expect(r1.status, r1.raw).toBe(200);
    expect(r1.body).toMatchObject({ link: null, deliveredTo: 'email', purpose: 'invite' });
    const r2 = await req('POST', `/users/${ordinary}/invite`, a);
    expect(r2.body.link).toBeNull();
    const rows = await outbox(`user_id = $1 and kind = 'access_link' and status <> 'sent'`, [ordinary]);
    expect(rows.map((x) => x.status).sort()).toEqual(['pending', 'skipped']);
    expect(rows.find((x) => x.status === 'skipped').secret_enc).toBeNull();
    mail.sent.length = 0;
    await runWithKey();
    expect(mail.sent.filter((x) => x.to === ordinaryEmail)).toHaveLength(1);
    await tokenNowhere(tokenOf(mail.sent[0].text)!);
  });

  it('ruolo di governo, indirizzo CONFERMATO: proposta e conferma come prima; il collegamento va solo alla persona, né a chi conferma né a chi propone', async () => {
    const a = await login(E.fserra, USER.fserra);
    await q(`update auth_accounts set email_confirmed_at = now() where user_id = $1`, [USER.laura]);
    const laura = (await q(`select coalesce(a.email_normalized, lower(u.email)) as e from users u left join auth_accounts a on a.user_id = u.id where u.id = $1`, [USER.laura]))[0].e;
    const p = await req('POST', `/users/${USER.laura}/invite`, a);
    expect(p.status, p.raw).toBe(200);
    expect(p.body).toMatchObject({ status: 'pending_confirmation', link: null, deliveredTo: 'email' });
    expect(await outbox(`user_id = $1 and kind = 'access_link'`, [USER.laura])).toEqual([]);
    const b = await login(E.roberto, USER.roberto);
    const c = await req('POST', `/role-proposals/${p.body.proposal.id}/confirm`, b);
    expect(c.status, c.raw).toBe(200);
    expect(c.body.link).toBeNull();
    expect(c.body.deliveredTo).toBe('email');
    expect(c.body.proposal.status).toBe('confirmed');
    expect(c.raw).not.toMatch(/password\/imposta/);
    // giro 22 (T-228): il collegamento spedito per e-mail non torna a chi conferma: nessuna origine
    expect((await q(`select kind from account_origins where user_id = $1 and origin_user_id = $2`, [USER.laura, USER.roberto])).map((x) => x.kind)).not.toContain('link_delivered');
    expect((await q(`select count(*)::int n from audit_events where action = 'auth.access_link_emailed' and entity_id = $1`, [USER.laura]))[0].n).toBe(1);
    mail.sent.length = 0;
    await runWithKey();
    const m = mail.sent.filter((x) => x.to === laura);
    expect(m).toHaveLength(1);
    expect(mail.sent.some((x) => x.to === E.fserra || x.to === E.roberto ? tokenOf(x.text) : false)).toBe(false);
    await tokenNowhere(tokenOf(m[0].text)!);
  });

  it('ruolo di governo, indirizzo NON confermato (giro 28, T-236): collegamento a chi conferma, codice a chi propone; niente e-mail', async () => {
    const a = await login(E.fserra, USER.fserra);
    await q(`update auth_accounts set email_confirmed_at = null where user_id = $1`, [USER.laura]);
    const sentBefore = (await outbox(`user_id = $1 and kind = 'access_link'`, [USER.laura])).length;
    const p = await req('POST', `/users/${USER.laura}/invite`, a);
    expect(p.status, p.raw).toBe(200);
    expect(p.body).toMatchObject({ status: 'pending_confirmation', link: null, deliveredTo: 'confirmer', activationCode: { via: 'proposer' } });
    const b = await login(E.roberto, USER.roberto);
    const c = await req('POST', `/role-proposals/${p.body.proposal.id}/confirm`, b);
    expect(c.status, c.raw).toBe(200);
    expect(c.body.credentialHandover).toMatchObject({ deliveredTo: 'confirmer', activationCode: { required: true, via: 'proposer' } });
    // l'indirizzo l'ha scelto un altro: il collegamento NON parte per e-mail (tornerebbe a chi l'ha scelto)
    expect(await outbox(`user_id = $1 and kind = 'access_link'`, [USER.laura])).toHaveLength(sentBefore);
    const tok = String(c.body.credentialHandover.link).split('/').pop()!;
    const alone = await req('POST', '/auth/password/reset', { body: { token: tok, newPassword: 'Solo-Il-Collegamento-2026!' } });
    expect([alone.status, alone.body.error?.code]).toEqual([400, 'ACTIVATION_CODE_REQUIRED']);
    // si chiude la consegna in sospeso per il test seguente
    await q(`update auth_tokens set revoked_at = now() where user_id = $1 and revoked_at is null and used_at is null`, [USER.laura]);
    await q(`update auth_accounts set credentials_handover_at = null where user_id = $1`, [USER.laura]);
  });

  it('un collegamento usato o annullato prima dell’invio non parte', async () => {
    const a = await login(E.fserra, USER.fserra);
    await req('POST', `/users/${ordinary}/invite`, a);
    await q(`update auth_tokens set revoked_at = now() where user_id = $1 and revoked_at is null and used_at is null`, [ordinary]);
    mail.sent.length = 0;
    const r = await runWithKey();
    expect(mail.sent.filter((x) => x.to === ordinaryEmail)).toHaveLength(0);
    expect(r.skipped).toBeGreaterThanOrEqual(1);
    const last = (await outbox(`user_id = $1 and kind = 'access_link'`, [ordinary])).pop();
    expect(last.status).toBe('skipped');
    expect(last.secret_enc).toBeNull();
  });

  it('avvisi: la coda nasce nella stessa transazione (annullata la transazione, niente e-mail)', async () => {
    await expect(
      withTenant(appDb.db, TENANT.alfa, async (tx) => {
        await enqueueNotification(tx, TENANT.alfa, { userIds: [USER.davide], event: 'task.assigned', title: 'Mai', urgent: true });
        throw new Error('annullata');
      }),
    ).rejects.toThrow('annullata');
    expect(await outbox(`user_id = $1`, [USER.davide])).toEqual([]);
  });

  it('preferenze: urgent (predefinita) solo urgenti; all tutto; none niente salvo la sicurezza; daily nel riepilogo', async () => {
    const before = (await outbox()).length;
    await notify(TENANT.alfa, [USER.marco], { urgent: false });
    expect((await outbox()).length).toBe(before);
    await notify(TENANT.alfa, [USER.marco], { urgent: true });
    expect((await outbox(`user_id = $1`, [USER.marco])).length).toBe(1);

    expect((await call(app, 'PUT', '/me/notification-preferences', USER.davide, { email: 'all' })).body.email).toBe('all');
    await notify(TENANT.alfa, [USER.davide], { urgent: false });
    expect((await outbox(`user_id = $1`, [USER.davide])).length).toBe(1);

    expect((await call(app, 'PUT', '/me/notification-preferences', USER.sara, { email: 'none' })).status).toBe(200);
    await notify(TENANT.alfa, [USER.sara], { urgent: true });
    expect((await outbox(`user_id = $1`, [USER.sara])).length).toBe(0);
    await notify(TENANT.alfa, [USER.sara], { event: 'role.proposed', urgent: false });
    const sec = await outbox(`user_id = $1`, [USER.sara]);
    expect(sec).toHaveLength(1);
    expect(sec[0].security).toBe(true);

    expect((await call(app, 'PUT', '/me/notification-preferences', USER.paolo, { email: 'daily' })).status).toBe(200);
    await notify(TENANT.alfa, [USER.paolo], { urgent: false });
    await notify(TENANT.alfa, [USER.paolo], { urgent: false, event: 'incident.triaged' });
    expect((await outbox(`user_id = $1`, [USER.paolo])).length).toBe(0);
    mail.sent.length = 0;
    const r = await run();
    expect(r.digests).toBe(1);
    const paolo = await addr(USER.paolo);
    const d = mail.sent.filter((x) => x.to === paolo);
    expect(d).toHaveLength(1);
    expect(d[0].subject).toMatch(/Riepilogo del giorno: \d+ nuov[oi] avvis[oi]/);
    // un solo riepilogo al giorno
    expect((await run()).digests).toBe(0);
    // l'avviso mandato per e-mail lo dice
    const n = await call(app, 'GET', '/notifications', USER.davide);
    expect(n.body.items.some((x: any) => x.emailed === true)).toBe(true);
  });

  it('nessun testo scritto dalle persone nell’e-mail: solo la categoria generata dal server', async () => {
    mail.sent.length = 0;
    await notify(TENANT.alfa, [USER.davide], { urgent: true, event: 'incident.escalated', title: 'Segnalato da Mario Rossi: racconto riservato del Wizard SEGRETO-123' });
    await run();
    const giulia = await addr(USER.davide);
    const m = mail.sent.filter((x) => x.to === giulia);
    expect(m).toHaveLength(1);
    expect(m[0].subject).toBe('[AI Governance Hub] Urgente: hai un nuovo avviso su un incidente');
    expect(m[0].text + m[0].subject).not.toMatch(/Mario|Rossi|SEGRETO|racconto/);
  });

  it('preferenze: corpo stretto (nessun campo persona), valore sconosciuto → 400; solo le proprie', async () => {
    expect((await call(app, 'PUT', '/me/notification-preferences', USER.marco, { email: 'sempre' })).status).toBe(400);
    expect((await call(app, 'PUT', '/me/notification-preferences', USER.marco, { email: 'all', userId: USER.davide })).status).toBe(400);
    expect((await call(app, 'GET', '/me/notification-preferences', USER.davide)).body.email).toBe('all');
    expect((await call(app, 'GET', '/me/notification-preferences', USER.marco)).body).toEqual({ email: 'urgent', emailEnabled: true, securityAlwaysSent: true });
  });

  it('attacco: indirizzo con a capo o con più destinatari nel database → la riga si salta, nessun invio', async () => {
    const [u] = await q(`insert into users (tenant_id, name, email, role) values ($1, 'Iniettato', $2, 'security') returning id`, [TENANT.alfa, 'x@alfa.example\r\nBcc: spia@evil.example']);
    const [u2] = await q(`insert into users (tenant_id, name, email, role) values ($1, 'Doppio', $2, 'security') returning id`, [TENANT.alfa, 'y@alfa.example,spia@evil.example']);
    await notify(TENANT.alfa, [u.id, u2.id], { urgent: true });
    mail.sent.length = 0;
    await run();
    expect(mail.sent.filter((x) => /evil/.test(x.to))).toHaveLength(0);
    expect((await outbox(`user_id in ($1, $2)`, [u.id, u2.id])).map((x) => x.status)).toEqual(['skipped', 'skipped']);
  });

  it('raffica: oltre il limite per destinatario le e-mail aspettano (non si perdono)', async () => {
    const cfg = { ...EMAIL_ON, maxPerRecipientHour: 3 };
    const [u] = await q(`insert into users (tenant_id, name, email, role) values ($1, 'Raffica', 'raffica@alfa.example', 'security') returning id`, [TENANT.alfa]);
    for (let i = 0; i < 5; i++) await notify(TENANT.alfa, [u.id], { urgent: true, title: `n${i}` });
    mail.sent.length = 0;
    const r = await run({ cfg });
    expect(mail.sent.filter((x) => x.to === 'raffica@alfa.example')).toHaveLength(3);
    expect(r.postponed).toBe(2);
    const wait = await outbox(`user_id = $1 and status = 'pending'`, [u.id]);
    expect(wait).toHaveLength(2);
    // un'ora e mezza dopo partono
    mail.sent.length = 0;
    await run({ cfg, at: later(90 * MINUTE) });
    expect(mail.sent.filter((x) => x.to === 'raffica@alfa.example')).toHaveLength(2);
  });

  it('raffica per organizzazione: oltre il limite le e-mail aspettano', async () => {
    const cfg = { ...EMAIL_ON, maxPerTenantHour: 1 };
    await notify(TENANT.alfa, [USER.marco, USER.davide], { urgent: true });
    mail.sent.length = 0;
    const r = await run({ cfg, at: later(3 * 60 * MINUTE) });
    expect(mail.sent.length).toBeLessThanOrEqual(1);
    expect(r.postponed).toBeGreaterThanOrEqual(1);
    await run({ at: later(5 * 60 * MINUTE) });
  });

  it('isolamento degli errori: un invio fallito non ferma gli altri, si ritenta con attesa e va in job_item_failures; il giro delle scadenze non lo chiude', async () => {
    await notify(TENANT.alfa, [USER.marco, USER.davide], { urgent: true, title: 'errori' });
    mail.sent.length = 0;
    mail.failNext = 1;
    const at = later(6 * 60 * MINUTE);
    const r = await run({ at });
    expect(r.retried).toBe(1);
    expect(r.sent).toBe(1);
    const failed = (await outbox(`status = 'pending' and attempts = 1 and last_error is not null`))[0];
    // giro 37 (R35-3): solo l'esito generico, lo stesso della prova della posta
    expect(failed.last_error).toBe('[ECONNECTION] server di posta non raggiungibile');
    expect(new Date(failed.next_attempt_at).getTime()).toBe(at.getTime() + MINUTE);
    const open = await q(`select * from job_item_failures where job = 'email.send' and resolved_at is null`);
    expect(open).toHaveLength(1);
    expect(open[0].entity_id).toBe(failed.id);
    // il giro delle scadenze (chiusura predefinita) non chiude gli errori dell'invio
    await withTenant(appDb.db, TENANT.alfa, (tx) => recordFailures(tx, TENANT.alfa, at, []));
    expect(await q(`select 1 from job_item_failures where job = 'email.send' and resolved_at is null`)).toHaveLength(1);
    // al giro dopo parte e l'errore si chiude
    const r2 = await run({ at: new Date(at.getTime() + 2 * MINUTE) });
    expect(r2.sent).toBe(1);
    expect(await q(`select 1 from job_item_failures where job = 'email.send' and resolved_at is null`)).toHaveLength(0);
  });

  it('dopo 5 tentativi l’e-mail è abbandonata con un evento (e il collegamento cifrato cancellato)', async () => {
    await notify(TENANT.alfa, [USER.marco], { urgent: true, title: 'ultimo' });
    const [row] = await outbox(`user_id = $1 and status = 'pending'`, [USER.marco]);
    await q(`update email_outbox set attempts = 4 where id = $1`, [row.id]);
    mail.failNext = 1;
    const r = await run({ at: later(8 * 60 * MINUTE) });
    expect(r.failed).toBe(1);
    expect((await outbox(`id = $1`, [row.id]))[0].status).toBe('failed');
    expect((await q(`select count(*)::int n from audit_events where action = 'email.failed'`))[0].n).toBe(1);
    expect((await q(`select delivery_status from notifications where id = $1`, [row.notification_id]))[0].delivery_status).toBe('failed');
  });

  it('isolamento per tenant: le righe di Beta non si vedono da Alfa e il giro di Alfa non le spedisce', async () => {
    await notify(TENANT.beta, [USER.luca], { urgent: true });
    const seen = await withTenant(appDb.db, TENANT.alfa, async (tx) => (await tx.execute(sql`select count(*)::int n from email_outbox where user_id = ${USER.luca}`)).rows[0] as { n: number });
    expect(seen.n).toBe(0);
    mail.sent.length = 0;
    await run({ tenantId: TENANT.alfa, at: later(9 * 60 * MINUTE) });
    const luca = await addr(USER.luca);
    expect(mail.sent.filter((x) => x.to === luca)).toHaveLength(0);
    await run({ tenantId: TENANT.beta, at: later(9 * 60 * MINUTE) });
    expect(mail.sent.filter((x) => x.to === luca)).toHaveLength(1);
    // la persona di Beta non legge né cambia le preferenze di Alfa: legge le proprie
    expect((await call(app, 'GET', '/me/notification-preferences', USER.anna)).body.email).toBe('urgent');
  });

  it('password dimenticata: stessa risposta per indirizzo esistente o no; conferma (senza collegamento) solo a chi esiste, una all’ora', async () => {
    const before = (await outbox(`kind = 'forgot_ack'`)).length;
    const a = await req('POST', '/auth/password/forgot', { body: { email: E.fserra } });
    const b = await req('POST', '/auth/password/forgot', { body: { email: 'nessuno.mai@alfa.example' } });
    expect(a.status).toBe(204);
    expect(b.status).toBe(204);
    expect(a.raw).toBe(b.raw);
    expect(Object.keys(a.headers).sort()).toEqual(Object.keys(b.headers).sort());
    await req('POST', '/auth/password/forgot', { body: { email: E.fserra } });
    // la coda si scrive dopo la risposta (come l'evento): si aspetta
    let rows: any[] = [];
    for (let i = 0; i < 40 && rows.length - before < 1; i++) {
      rows = await outbox(`kind = 'forgot_ack'`);
      if (rows.length - before < 1) await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 200));
    rows = await outbox(`kind = 'forgot_ack'`);
    expect(rows.length - before).toBe(1);
    expect(rows[rows.length - 1].user_id).toBe(USER.fserra);
    mail.sent.length = 0;
    await run({ at: later(10 * 60 * MINUTE) });
    const m = mail.sent.find((x) => x.to === E.fserra && /nuova password/.test(x.subject))!;
    expect(m).toBeTruthy();
    expect(tokenOf(m.text)).toBeNull();
  });
});
