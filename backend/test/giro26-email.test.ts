/**
 * Giro 26 — T-233 con l'invio delle e-mail acceso SU FILE (come `-MailToFile` dell'esperto): un collegamento spedito a
 * un indirizzo scelto da un'altra persona non conferma l'indirizzo, non rende pulite le credenziali e non cancella le
 * origini; alla promozione le credenziali si azzerano e chi conferma legge chi ha creato la persona e chi ne ha scelto
 * l'indirizzo.
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { freshApp, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, USER } from './helpers.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createDb, type Db } from '../src/db/client.js';
import type { EmailConfig } from '../src/email/config.js';
import { FileTransport } from '../src/email/transport.js';
import { runEmailJob } from '../src/email/worker.js';
import { now as clockNow, MINUTE } from '../src/util/clock.js';

const BASE = 'https://hub.ente-di-prova.example';
const MAILDIR = path.join(TEST_STORAGE, `mailbox-giro26-${process.pid}`);
const EMAIL_FILE: EmailConfig = { transport: 'file', enabled: true, appBaseUrl: BASE, from: 'avvisi@ente-di-prova.example', smtp: null, fileDir: MAILDIR, maxPerRecipientHour: 100, maxPerTenantHour: 1000, digestHour: 0 };
const E = { fserra: 'franco.serra@alfa.example', roberto: 'roberto.lombardi@alfa.example' };
const R = 'Motivazione di prova sufficientemente lunga per la nomina.';
const PW = 'Scelta-Nella-Casella-Di-Franco-2026!';

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
let key: Buffer;
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;

type Res = { status: number; body: any; headers: Record<string, any>; raw: string };
type Sess = { cookie: string; csrf: string };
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
const cookieOf = (r: Res) => {
  const sc = r.headers['set-cookie'];
  const line = (Array.isArray(sc) ? sc : sc ? [sc] : []).map(String).find((x) => /agh_session=/.test(x));
  return line ? line.split(';')[0] : null;
};
async function login(email: string, password = DEMO_PASSWORD, userId?: string): Promise<Sess | null> {
  if (userId) await q(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where user_id = $1`, [userId]);
  await q('delete from auth_throttle');
  const r = await req('POST', '/auth/login', { body: { email, password } });
  let c: string | null = null;
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    c = cookieOf(await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } }));
  } else if (r.status === 200 && r.body?.status === 'ok') c = cookieOf(r);
  if (!c) return null;
  return { cookie: c, csrf: (await req('GET', '/auth/session', { cookie: c })).body.csrfToken as string };
}
/** Il giro d'invio scrive le e-mail nella cartella: la «casella» scelta da chi ha creato la persona. */
async function mailboxLinkFor(to: string): Promise<string> {
  await runEmailJob(appDb.db, new FileTransport(MAILDIR, EMAIL_FILE.from), EMAIL_FILE, key, { at: new Date(clockNow().getTime() + MINUTE), onError: (_t, e) => console.error(e) });
  const files = fs.readdirSync(MAILDIR).map((f) => fs.readFileSync(path.join(MAILDIR, f), 'utf8')).filter((t) => t.includes(`To: ${to}`));
  const m = files.at(-1)?.match(/\/password\/imposta\/([A-Za-z0-9_-]+)/);
  expect(m, `collegamento nella casella di ${to}`).toBeTruthy();
  return m![1];
}

beforeAll(async () => {
  const seeded = await freshApp();
  await seeded.close();
  app = await buildApp(loadConfig({ nodeEnv: 'test', authMode: 'demo', databaseUrl: TEST_DB, storageDir: TEST_STORAGE, logLevel: 'silent', referenceDate: '2026-11-30', rateLimitMax: 100_000, email: EMAIL_FILE }));
  const { resolveMfaKey } = await import('../src/auth/crypto.js');
  key = resolveMfaKey(loadConfig({ nodeEnv: 'test' }));
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  appDb = createDb(TEST_DB);
  fs.rmSync(MAILDIR, { recursive: true, force: true });
}, 240_000);
afterAll(async () => {
  fs.rmSync(MAILDIR, { recursive: true, force: true });
  await appDb?.pool.end();
  await admin?.end();
  await app?.close();
});

describe('T-233: e-mail a un indirizzo scelto da un altro', () => {
  let aada = '';
  let handoverLink = '';
  let proposalId = '';
  const email = 'aada.posta@alfa.example';
  it('Franco crea Aada con un indirizzo suo: il collegamento arriva nella «sua» casella; aprirlo NON conferma l’indirizzo né pulisce le credenziali', async () => {
    const r = await req('POST', '/users', { ...(await login(E.fserra, DEMO_PASSWORD, USER.fserra))!, body: { name: 'Aada Posta', email, role: 'security' } });
    expect(r.status, r.raw).toBe(201);
    expect(r.body).toMatchObject({ deliveredTo: 'email', link: null });
    aada = r.body.user.id;
    const token = await mailboxLinkFor(email);
    expect((await q(`select delivery from auth_tokens where user_id = $1 and used_at is null and revoked_at is null`, [aada])).map((x: any) => x.delivery)).toEqual(['email_unconfirmed']);
    expect((await req('POST', '/auth/password/reset', { body: { token, newPassword: PW } })).status).toBe(204);
    const [acc] = await q(`select credentials_source, email_confirmed_at from auth_accounts where user_id = $1`, [aada]);
    expect(acc).toEqual({ credentials_source: 'email_unconfirmed', email_confirmed_at: null });
    // la sessione nata così non conferma l'indirizzo
    const s = (await login(email, PW))!;
    const c = await req('POST', '/me/email/confirm', { ...s, body: {} });
    expect([c.status, c.body.error?.code]).toEqual([409, 'EMAIL_NOT_CONFIRMABLE']);
    // le origini restano: creazione e collegamento per e-mail verso chi ha scelto l'indirizzo
    expect((await q(`select kind, ref from account_origins where user_id = $1 and origin_user_id = $2 order by kind`, [aada, USER.fserra]))).toEqual([
      { kind: 'create', ref: null },
      { kind: 'invite', ref: 'email_unconfirmed' },
    ]);
  });

  it('proposta a CAIO: chi conferma legge chi l’ha creata e chi ha scelto l’indirizzo; credenziali da azzerare, collegamento a chi conferma (non per e-mail)', async () => {
    const p = await req('POST', `/users/${aada}/role`, { ...(await login(E.fserra, DEMO_PASSWORD, USER.fserra))!, body: { role: 'caio', rationale: R } });
    expect(p.status, p.raw).toBe(202);
    const rob = (await login(E.roberto, DEMO_PASSWORD, USER.roberto))!;
    const item = (await req('GET', '/role-proposals', rob)).body.items.find((x: any) => x.id === p.body.proposal.id);
    expect(item.credentials).toMatchObject({ createdByName: 'Franco Serra', emailConfirmed: false, resetOnConfirm: true, newLinkTo: 'confirmer' });
    expect(item.credentials.sentence).toMatch(/^Creata da Franco Serra il /);
    expect(item.credentials.sentence).toMatch(/Indirizzo e-mail scelto da Franco Serra, NON confermato dalla persona/);
    expect(item.credentials.sentence).not.toMatch(/Nessuna creazione registrata/);
    const cf = await req('POST', `/role-proposals/${p.body.proposal.id}/confirm`, { ...rob, body: {} });
    expect(cf.status, cf.raw).toBe(200);
    expect(cf.body.credentialHandover).toMatchObject({ reset: true, deliveredTo: 'confirmer' });
    handoverLink = cf.body.credentialHandover.link;
    proposalId = p.body.proposal.id;
    // giro 27 (T-235): indirizzo NON confermato → il codice di attivazione lo legge chi ha proposto (Franco)
    expect(cf.body.credentialHandover.activationCode).toMatchObject({ required: true, via: 'proposer', holderName: 'Franco Serra' });
    expect(await login(email, PW), 'la password scelta nella casella di Franco non apre più il nuovo CAIO').toBeNull();
  });

  it('con il collegamento di consegna la persona entra e può confermare l’indirizzo; dopo, un collegamento per e-mail è pulito', async () => {
    const PW2 = 'Consegnata-Di-Persona-2026!';
    const code = await req('POST', `/role-proposals/${proposalId}/activation-code`, { ...(await login(E.fserra, DEMO_PASSWORD, USER.fserra))!, body: {} });
    expect(code.status, code.raw).toBe(200);
    expect((await req('POST', '/auth/password/reset', { body: { token: handoverLink.split('/').pop(), newPassword: PW2, activationCode: code.body.code } })).status).toBe(204);
    expect((await q(`select credentials_source from auth_accounts where user_id = $1`, [aada]))[0].credentials_source).toBe('handover');
    const s = (await login(email, PW2))!;
    const c = await req('POST', '/me/email/confirm', { ...s, body: {} });
    expect(c.status, c.raw).toBe(200);
    expect((await q(`select email_confirmed_at from auth_accounts where user_id = $1`, [aada]))[0].email_confirmed_at).toBeTruthy();
    // un nuovo collegamento ora va per e-mail all'indirizzo confermato ed è pulito
    const inv = await req('POST', `/users/${aada}/invite`, { ...(await login(E.fserra, DEMO_PASSWORD, USER.fserra))!, body: {} });
    expect(inv.status, inv.raw).toBe(200);
    const cf = await req('POST', `/role-proposals/${inv.body.proposal.id}/confirm`, { ...(await login(E.roberto, DEMO_PASSWORD, USER.roberto))!, body: {} });
    expect(cf.status, cf.raw).toBe(200);
    expect(cf.body.deliveredTo).toBe('email');
    expect((await q(`select delivery from auth_tokens where user_id = $1 and used_at is null and revoked_at is null`, [aada])).map((x: any) => x.delivery)).toEqual(['email_confirmed']);
  });

  it('giro 27 (T-235): indirizzo confermato e invio acceso → collegamento a chi conferma, codice per e-mail alla persona; con le due metà entra', async () => {
    // una persona con credenziali passate da Franco ma indirizzo confermato (dato preesistente): la promozione le azzera
    const fab = (await login(E.fserra, DEMO_PASSWORD, USER.fserra))!;
    const email2 = 'bice.posta@alfa.example';
    const c = await req('POST', '/users', { ...fab, body: { name: 'Bice Posta', email: email2, role: 'security' } });
    expect(c.status, c.raw).toBe(201);
    const bice = c.body.user.id;
    const t0 = await mailboxLinkFor(email2);
    expect((await req('POST', '/auth/password/reset', { body: { token: t0, newPassword: PW } })).status).toBe(204);
    await q(`update auth_accounts set email_confirmed_at = now() where user_id = $1`, [bice]);
    const p = await req('POST', `/users/${bice}/admin`, { ...(await login(E.fserra, DEMO_PASSWORD, USER.fserra))!, body: { admin: true, rationale: R } });
    expect(p.status, p.raw).toBe(202);
    const cf = await req('POST', `/role-proposals/${p.body.proposal.id}/confirm`, { ...(await login(E.roberto, DEMO_PASSWORD, USER.roberto))!, body: {} });
    expect(cf.status, cf.raw).toBe(200);
    expect(cf.body.credentialHandover).toMatchObject({ reset: true, deliveredTo: 'confirmer', activationCode: { required: true, via: 'email', holderName: null } });
    const token = String(cf.body.credentialHandover.link).split('/').pop()!;
    // Franco (che ha proposto) non ha nessun codice da leggere
    const fc = await req('POST', `/role-proposals/${p.body.proposal.id}/activation-code`, { ...(await login(E.fserra, DEMO_PASSWORD, USER.fserra))!, body: {} });
    expect([fc.status, fc.body.error?.code]).toEqual([404, 'ACTIVATION_CODE_NOT_YOURS']);
    // il codice arriva nella casella confermata dalla persona
    await runEmailJob(appDb.db, new FileTransport(MAILDIR, EMAIL_FILE.from), EMAIL_FILE, key, { at: new Date(clockNow().getTime() + MINUTE), onError: (_t, e) => console.error(e) });
    const mail = fs.readdirSync(MAILDIR).map((f) => fs.readFileSync(path.join(MAILDIR, f), 'utf8')).filter((x) => x.includes(`To: ${email2}`) && /codice di attivazione/i.test(x)).at(-1);
    const code = mail?.match(/\b([A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4})\b/)?.[1];
    expect(code, 'codice nella casella della persona').toBeTruthy();
    expect(mail).not.toMatch(/password\/imposta/);
    expect((await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Casella-Confermata-2026!' } })).body.error?.code).toBe('ACTIVATION_CODE_REQUIRED');
    expect((await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Casella-Confermata-2026!', activationCode: code } })).status).toBe(204);
    expect(await login(email2, 'Casella-Confermata-2026!')).toBeTruthy();
  });
});
