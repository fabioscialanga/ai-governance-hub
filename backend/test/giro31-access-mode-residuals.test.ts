/**
 * Giro 31 — difetti Bassi della riprova del giro 30 (docs/sicurezza/06-verifica-owasp.md §0; tabella 09, «Giro 31»).
 * - R30-2: alla riaccensione si revoca anche il collegamento all'account di chi accende coniato da un altro amministratore;
 * - R30-1: (a) attesa contata dall'ora scritta dal database; (b) cambi di `active`/`disabled_at` nel registro;
 *   (c) evento di chiusura con ciò che il database attesta e ciò che gli è dichiarato;
 * - R30-3: conferma e annullo contemporanei su una proposta scaduta → 409 ACCESS_MODE_PROPOSAL_EXPIRED, scadenza salvata;
 * - R30-4: la proposta di un amministratore poi disattivato decade e non blocca le nuove.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { freshApp, TEST_ADMIN_DB, TEST_DB, USER } from './helpers.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
let HASH = '';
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
async function login(email: string, password = DEMO_PASSWORD): Promise<Sess> {
  await q('delete from auth_throttle');
  await q(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where email_normalized = $1`, [email]);
  const r = await req('POST', '/auth/login', { body: { email, password } });
  let c: string | null = null;
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    c = cookieOf(await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } }));
  } else if (r.status === 200 && r.body?.status === 'ok') c = cookieOf(r);
  expect(c, `accesso di ${email}: ${r.raw}`).toBeTruthy();
  return { cookie: c!, csrf: (await req('GET', '/auth/session', { cookie: c })).body.csrfToken as string };
}

let seq = 0;
async function tenant(label: string, strict: boolean): Promise<string> {
  const [t] = await q(`insert into tenants (name, expected_ai_systems, strict_access_governance) values ($1, 3, $2) returning id`, [`Modo 31 ${label} ${++seq}`, strict]);
  return t.id;
}
type P = { id: string; email: string; name: string };
async function person(t: string, name: string, role: string, o: { admin?: boolean } = {}): Promise<P> {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${seq}.${Math.random().toString(36).slice(2, 6)}@modo31.example`;
  const [u] = await q(`insert into users (tenant_id, name, email, role) values ($1, $2, $3, $4::user_role) returning id`, [t, name, email, role]);
  await q(
    `insert into auth_accounts (user_id, tenant_id, email_normalized, password_hash, password_changed_at, is_admin) values ($1, $2, $3, $4, now(), $5)`,
    [u.id, t, email, HASH, !!o.admin],
  );
  return { id: u.id, email, name };
}
const strictOf = async (t: string) => (await q(`select strict_access_governance as s from tenants where id = $1`, [t]))[0].s as boolean;
const auditCount = async (t: string, action: string) => (await q(`select count(*)::int as n from audit_events where tenant_id = $1 and action = $2`, [t, action]))[0].n as number;
const notified = async (userId: string, event: string) => (await q(`select count(*)::int as n from notifications where user_id = $1 and event = $2`, [userId, event]))[0].n as number;
const tokenOf = (link: string) => String(link).split('/').pop()!;
/** Come il server (credenziali applicative `agh_app`), dentro l'organizzazione. */
const asApp = (t: string, stmt: ReturnType<typeof sql>) =>
  withTenant(appDb.db, t, (tx) => tx.execute(stmt)).catch((e: any) => {
    // drizzle avvolge l'errore del database: si rilancia con il messaggio vero (per i confronti dei test)
    throw new Error(`${e?.cause?.message ?? e?.message ?? e}`);
  });

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  appDb = createDb(TEST_DB);
  HASH = (await q(`select password_hash from auth_accounts where user_id = $1`, [USER.fserra]))[0].password_hash;
}, 240_000);
afterAll(async () => {
  await appDb?.pool.end();
  await admin?.end();
  await app?.close();
});

const ev = (t: string, action: string) => q(`select actor_id, auth_method, after from audit_events where tenant_id = $1 and action = $2 order by chain_seq`, [t, action]);

describe('R30-2: riaccensione senza eccezioni', () => {
  it('il collegamento all’account di chi accende, coniato da un altro amministratore a opzione spenta, è revocato', async () => {
    const t = await tenant('propri', false);
    const a = await person(t, 'Ada Accende', 'access_admin', { admin: true });
    const m = await person(t, 'Marco Conia', 'security', { admin: true });
    const link = await req('POST', `/users/${a.id}/invite`, { ...(await login(m.email)), body: {} });
    expect(link.status, link.raw).toBe(200);
    const on = await req('PUT', '/access-governance', { ...(await login(a.email)), body: { strict: true } });
    expect(on.status, on.raw).toBe(200);
    expect((await ev(t, 'access.strict_enabled'))[0].after).toMatchObject({ linksRevoked: 1, ownLinksRevoked: 1 });
    const use = await req('POST', '/auth/password/reset', { body: { token: tokenOf(link.body.link), newPassword: 'Pioggia-Verde-Lenta-8851!' } });
    expect(use.status, use.raw).not.toBe(204);
  });
});

describe('R30-1: ciò che il database attesta', () => {
  it('(a) retrodatare la proposta non accorcia l’attesa: conta l’ora scritta dal database', async () => {
    const t = await tenant('retro', true);
    const a = await person(t, 'Ada Sola', 'access_admin', { admin: true });
    const [p] = (await asApp(t, sql`insert into access_mode_proposals (tenant_id, proposed_by, release_at, proposed_at, created_at) values (${t}::uuid, ${a.id}::uuid, now() - interval '1 day', now() - interval '4 days', now() - interval '9 days') returning id, created_at`)).rows as { id: string; created_at: Date }[];
    expect(Math.abs(new Date(p.created_at).getTime() - Date.now())).toBeLessThan(120_000);
    await expect(asApp(t, sql`select agh_access_mode_close(${p.id}::uuid, ${a.id}::uuid, 'released', null)`)).rejects.toThrow(/non è ancora finita/);
    await expect(asApp(t, sql`update access_mode_proposals set created_at = now() - interval '9 days' where id = ${p.id}::uuid`)).rejects.toThrow(/permission denied|permesso negato/i);
    expect((await q(`select strict_access_governance as s from tenants where id = $1`, [t]))[0].s).toBe(true);
    // passate davvero 24 ore (simulate dal proprietario dello schema, che può sospendere il trigger): si libera
    const c = await admin.connect();
    try {
      await c.query('begin');
      await c.query('alter table access_mode_proposals disable trigger access_mode_proposals_once');
      await c.query(`update access_mode_proposals set created_at = now() - interval '2 days' where id = $1`, [p.id]);
      await c.query('alter table access_mode_proposals enable trigger access_mode_proposals_once');
      await c.query('commit');
    } finally {
      c.release();
    }
    await asApp(t, sql`select agh_access_mode_close(${p.id}::uuid, ${a.id}::uuid, 'released', null)`);
    expect((await q(`select strict_access_governance as s from tenants where id = $1`, [t]))[0].s).toBe(false);
  });

  it('(b) attivare o disattivare una persona fuori dalla piattaforma lascia l’evento db.access_state_changed', async () => {
    const t = await tenant('stato', true);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const r = await person(t, 'Roberto Vertice', 'board');
    await asApp(t, sql`update users set active = false where id = ${r.id}::uuid`);
    await asApp(t, sql`update auth_accounts set disabled_at = now() where user_id = ${r.id}::uuid`);
    await asApp(t, sql`update users set active = true where id = ${r.id}::uuid`);
    const e = await q(`select summary, after from audit_events where tenant_id = $1 and action = 'db.access_state_changed' and entity_id = $2 order by chain_seq`, [t, r.id]);
    expect(e.map((x: any) => [x.after.active ?? null, x.after.disabled ?? null, x.after.viaAccessPoint])).toEqual([[false, null, false], [null, true, false], [true, null, false]]);
    expect(e[0].summary).toMatch(/fuori dal punto unico/);
    // dalla piattaforma: stesso evento, dichiarato dal punto unico (con l'autore dichiarato)
    const o = await person(t, 'Omar Ordinario', 'procurement');
    expect((await req('POST', `/users/${o.id}/disable`, { ...(await login(a.email)), body: {} })).status).toBe(204);
    const viaApi = await q(`select actor_id, after from audit_events where tenant_id = $1 and action = 'db.access_state_changed' and entity_id = $2`, [t, o.id]);
    expect(viaApi.length).toBe(2);
    expect(viaApi.every((x: any) => x.after.viaAccessPoint === true && x.actor_id === a.id && x.after.actorVerified === false)).toBe(true);
  });

  it('(c) l’evento di chiusura dice che cosa ha controllato il database e che cosa gli è stato dichiarato', async () => {
    const t = await tenant('attesta', true);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const f = await person(t, 'Franca Vertice', 'board');
    const [p] = (await asApp(t, sql`insert into access_mode_proposals (tenant_id, proposed_by) values (${t}::uuid, ${a.id}::uuid) returning id`)).rows as { id: string }[];
    await asApp(t, sql`select agh_access_mode_close(${p.id}::uuid, ${f.id}::uuid, 'confirmed', null)`);
    const [e] = await ev(t, 'access.strict_disabled');
    expect(e.auth_method).toBe('database');
    expect(e.after).toMatchObject({ actorVerified: false, attested: { proposalWasPending: true, deciderActiveWithTitle: true, deciderDifferentFromProposer: true, proposerActiveAdmin: true }, declared: { deciderId: f.id } });
    expect(e.after.attested.dbUser).toBe('agh_app');
  });
});

describe('R30-3: scadenza e lucchetti', () => {
  it('conferma e annullo insieme su una proposta oltre il termine: 409 ACCESS_MODE_PROPOSAL_EXPIRED, scadenza registrata una volta', async () => {
    const t = await tenant('scaduta', true);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const f = await person(t, 'Franca Vertice', 'board');
    // proposta nata il 10/11/2026 (l'orologio di riferimento dei test è il 30/11: oltre i 14 giorni)
    const [p] = await q(`insert into access_mode_proposals (tenant_id, proposed_by, proposed_at) values ($1, $2, '2026-11-10T09:00:00Z') returning id`, [t, a.id]);
    const [sa, sf] = [await login(a.email), await login(f.email)];
    for (let round = 0; round < 3; round++) {
      const [c, x] = await Promise.all([
        req('POST', `/access-governance/proposals/${p.id}/confirm`, { ...sf, body: {} }),
        req('POST', `/access-governance/proposals/${p.id}/cancel`, { ...sa, body: {} }),
      ]);
      expect([c.status, c.body.error?.code], c.raw).toEqual([409, 'ACCESS_MODE_PROPOSAL_EXPIRED']);
      expect([x.status, x.body.error?.code], x.raw).toEqual([409, 'ACCESS_MODE_PROPOSAL_EXPIRED']);
    }
    expect((await q(`select status from access_mode_proposals where id = $1`, [p.id]))[0].status).toBe('expired');
    expect((await ev(t, 'access.strict_off_expired')).length).toBe(1);
    expect((await q(`select strict_access_governance as s from tenants where id = $1`, [t]))[0].s).toBe(true);
  });
});

describe('R30-4: la proposta di chi non è più amministratore attivo decade', () => {
  it('vista non confermabile; alla disattivazione confermata decade (evento) e non blocca le nuove', async () => {
    const t = await tenant('decade', true);
    const p = await person(t, 'Paola Propone', 'access_admin', { admin: true });
    const b = await person(t, 'Bruno Amministra', 'security', { admin: true });
    const f = await person(t, 'Franca Vertice', 'board');
    const off = await req('PUT', '/access-governance', { ...(await login(p.email)), body: { strict: false } });
    expect(off.status, off.raw).toBe(202);
    // perde l'accesso fuori dalla piattaforma: la vista non dice mai «confermabile»
    await q(`update users set active = false where id = $1`, [p.id]);
    const v = await req('GET', '/access-governance', await login(f.email));
    expect(v.body.pendingOff).toMatchObject({ proposerGone: true, canConfirm: false });
    await q(`update users set active = true where id = $1`, [p.id]);
    // disattivazione con la regola rigorosa: Bruno chiede, Franca conferma
    const d = await req('POST', `/users/${p.id}/disable`, { ...(await login(b.email)), body: { rationale: 'Lascia l’organizzazione' } });
    expect(d.status, d.raw).toBe(202);
    const [dp] = await q(`select id from role_proposals where tenant_id = $1 and kind = 'disable' and status = 'pending' and target_user_id = $2`, [t, p.id]);
    const cf = await req('POST', `/role-proposals/${dp.id}/confirm`, { ...(await login(f.email)), body: {} });
    expect(cf.status, cf.raw).toBe(200);
    expect((await q(`select status, decision_rationale from access_mode_proposals where id = $1`, [off.body.proposal.id]))[0]).toEqual({ status: 'cancelled', decision_rationale: 'Decaduta: chi l’ha proposta non è più un amministratore attivo'.replace('’', "'") });
    expect((await ev(t, 'access.strict_off_lapsed')).length).toBe(1);
    const again = await req('PUT', '/access-governance', { ...(await login(b.email)), body: { strict: false } });
    expect(again.status, again.raw).toBe(202);
  });

  it('chi perde l’amministrazione: la sua proposta decade', async () => {
    const t = await tenant('decade-flag', false);
    const p = await person(t, 'Paola Propone', 'access_admin', { admin: true });
    const b = await person(t, 'Bruno Amministra', 'security', { admin: true });
    await q(`update tenants set strict_access_governance = true where id = $1`, [t]);
    const [prop] = (await asApp(t, sql`insert into access_mode_proposals (tenant_id, proposed_by) values (${t}::uuid, ${p.id}::uuid) returning id`)).rows as { id: string }[];
    // a opzione spenta Bruno toglie l'amministrazione a Paola (effetto immediato)
    await q(`update tenants set strict_access_governance = false where id = $1`, [t]);
    const r = await req('POST', `/users/${p.id}/admin`, { ...(await login(b.email)), body: { admin: false, rationale: 'Motivazione di prova sufficientemente lunga per la nomina.' } });
    expect(r.status, r.raw).toBe(200);
    expect((await q(`select status from access_mode_proposals where id = $1`, [prop.id]))[0].status).toBe('cancelled');
  });
});
