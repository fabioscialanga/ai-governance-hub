/**
 * Giro 28 — righe nuove della tabella «chi dà potere a chi» (`test/power-matrix.ts`):
 * - T-236: nuovo collegamento per chi governa o amministra a conoscenza divisa; seggio mai attivato (non decide, si
 *   toglie subito);
 * - T-237: riattivazione in due persone (in giro26-matrix, riga «riattivazione»);
 * - T-238: tetto alle richieste di disattivazione;
 * - T-239: «Consegnare le credenziali» non si completa a mano; chi è legato chiede solo se non c'è un amministratore libero;
 * - proposta di chi è poi disattivato: decade.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { freshApp, TEST_ADMIN_DB, TEST_DB, USER } from './helpers.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createDb, type Db } from '../src/db/client.js';
import { pickDecider } from '../src/domain/policy.js';
import { openHandoverTask } from '../src/domain/credential-handover.js';
import { withTenant } from '../src/db/client.js';
import { ACTS, AVAIL, expected, type Act, type Avail } from './power-matrix.js';

const R = 'Motivazione di prova sufficientemente lunga per la nomina.';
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
async function login(email: string, password = DEMO_PASSWORD): Promise<Sess | null> {
  await q('delete from auth_throttle');
  // ogni accesso di prova riparte dall'attivazione del secondo fattore (nessun segreto da conservare tra un accesso e l'altro)
  await q(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where email_normalized = $1`, [email]);
  const r = await req('POST', '/auth/login', { body: { email, password } });
  let c: string | null = null;
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    c = cookieOf(await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } }));
  } else if (r.status === 200 && r.body?.status === 'ok') c = cookieOf(r);
  if (!c) return null;
  return { cookie: c, csrf: (await req('GET', '/auth/session', { cookie: c })).body.csrfToken as string };
}

let seq = 0;
async function tenant(label: string): Promise<string> {
  const [t] = await q(`insert into tenants (name, expected_ai_systems, strict_access_governance) values ($1, 1, true) returning id`, [`Matrice 28 ${label} ${++seq}`]);
  return t.id;
}
type P = { id: string; email: string; name: string };
async function person(t: string, name: string, role: string, o: { admin?: boolean; source?: string | null; handover?: boolean; disabled?: boolean; emailConfirmed?: boolean } = {}): Promise<P> {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${seq}.${Math.random().toString(36).slice(2, 6)}@matrice28.example`;
  const [u] = await q(`insert into users (tenant_id, name, email, role, active) values ($1, $2, $3, $4::user_role, $5) returning id`, [t, name, email, role, !o.disabled]);
  await q(
    `insert into auth_accounts (user_id, tenant_id, email_normalized, password_hash, password_changed_at, is_admin, credentials_source, credentials_handover_at, disabled_at, email_confirmed_at)
     values ($1, $2, $3, $4, now(), $5, $6, case when $7 then now() else null end, case when $8 then now() else null end, case when $9 then now() else null end)`,
    [u.id, t, email, o.handover ? null : HASH, !!o.admin, o.source ?? null, !!o.handover, !!o.disabled, !!o.emailConfirmed],
  );
  return { id: u.id, email, name };
}
const origin = (t: string, user: string, from: string, kind: string, ref: string | null = null) =>
  q(`insert into account_origins (tenant_id, user_id, origin_user_id, kind, ref) values ($1, $2, $3, $4, $5)`, [t, user, from, kind, ref]);

/** Seconde persone secondo la colonna (come in giro26-matrix). */
async function availability(t: string, a: Avail, proposer: P, tg: P): Promise<P | null> {
  if (a === 'N') return null;
  if (a === 'LP') {
    const b = await person(t, 'Bruno Legato', 'board');
    await origin(t, b.id, proposer.id, 'create');
    return b;
  }
  if (a === 'LT') {
    const b = await person(t, 'Bruno Legato', 'board');
    await origin(t, b.id, tg.id, 'create');
    return b;
  }
  if (a === 'F') return person(t, 'Franca Libera', 'board');
  if (a === 'W') return person(t, 'Walter Attesa', 'board', { handover: true });
  if (a === 'R') {
    const r = await person(t, 'Rita Recente', 'board', { disabled: true });
    await q(`update auth_accounts set disabled_at = now() - interval '10 days' where user_id = $1`, [r.id]);
    return r;
  }
  const x = await person(t, 'Xenia Tolta', 'board', { disabled: true });
  await q(`update auth_accounts set disabled_at = now() - interval '120 days' where user_id = $1`, [x.id]);
  await q(`insert into audit_events (tenant_id, actor_id, actor_name, action, entity_type, entity_id, summary, after) values ($1, $2, 'Chi propone', 'auth.user_disabled', 'user', $3, 'Accesso disattivato (prova)', $4)`, [t, proposer.id, x.id, JSON.stringify({ via: 'alone' })]);
  return x;
}

const A = Object.keys(AVAIL) as Avail[];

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


/* ------------------------------------------------------------------ T-236: nuovo collegamento per chi governa */
describe(`tabella: ${ACTS.inviteGovernance}`, () => {
  for (const a of A) {
    const e = expected('inviteGovernance', 'R', a);
    it(`${AVAIL[a]} → ${e.outcome}`, async () => {
      const t = await tenant(`inviteGov-${a}`);
      const p = await person(t, 'Paola Propone', 'security', { admin: true });
      // Laura: Compliance con password e senza consegna in sospeso (il caso della riprova 27)
      const tg = await person(t, 'Laura Compliance', 'compliance');
      const second = await availability(t, a, p, tg);
      const ps = (await login(p.email))!;
      const r = await req('POST', `/users/${tg.id}/invite`, { ...ps, body: {} });
      expect(r.status, r.raw).toBe(200);
      expect(r.body).toMatchObject({ status: 'pending_confirmation', link: null });
      const prop = r.body.proposal;
      expect(prop.kind).toBe('invite');
      expect(prop.credentials).toMatchObject({ newLinkTo: 'confirmer', codeTo: 'proposer' });
      const confirmers = (prop.confirmers as { id: string }[]).map((x) => x.id);
      if (a !== 'F') {
        expect(confirmers).toEqual([]);
        if (a === 'N') expect(prop.releaseAt).toBeTruthy();
        else expect(prop.releaseAt).toBeNull();
        return;
      }
      expect(confirmers).toEqual([second!.id]);
      const cf = await req('POST', `/role-proposals/${prop.id}/confirm`, { ...(await login(second!.email))!, body: {} });
      expect(cf.status, cf.raw).toBe(200);
      expect(cf.body).toMatchObject({ deliveredTo: 'confirmer', purpose: 'reset' });
      expect(cf.body.credentialHandover).toMatchObject({ reset: false, deliveredTo: 'confirmer', activationCode: { required: true, via: 'proposer', holderName: 'Paola Propone' } });
      const tok = String(cf.body.link).split('/').pop()!;
      const alone = await req('POST', '/auth/password/reset', { body: { token: tok, newPassword: 'Chi-Conferma-Da-Solo-2026!' } });
      expect([alone.status, alone.body.error?.code]).toEqual([400, 'ACTIVATION_CODE_REQUIRED']);
      const code = await req('POST', `/role-proposals/${prop.id}/activation-code`, { ...(await login(p.email))!, body: {} });
      expect(code.status, code.raw).toBe(200);
      expect((await req('POST', '/auth/password/reset', { body: { token: tok, newPassword: 'Due-Meta-Insieme-2026!', activationCode: code.body.code } })).status).toBe(204);
      expect(await login(tg.email, 'Due-Meta-Insieme-2026!')).toBeTruthy();
    }, 90_000);
  }
});

/* ------------------------------------------------------------------ T-236: seggio mai attivato */
describe(`tabella: ${ACTS.disableUnactivated}`, () => {
  it('CAIO creato e confermato, mai entrato: non decide e non riceve attività; un amministratore solo lo disattiva subito (204); riattivarlo vuole due persone', async () => {
    const t = await tenant('unactivated');
    const p = await person(t, 'Paola Propone', 'security', { admin: true });
    const f = await person(t, 'Franca Libera', 'board');
    const ps = (await login(p.email))!;
    const c = await req('POST', '/users', { ...ps, body: { name: 'Fantoccio Prova', email: `fantoccio.${seq}@matrice28.example`, role: 'caio' } });
    expect(c.status, c.raw).toBe(201);
    const fid = c.body.user.id;
    const cf = await req('POST', `/role-proposals/${c.body.proposal.id}/confirm`, { ...(await login(f.email))!, body: {} });
    expect(cf.status, cf.raw).toBe(200);
    // attivo come CAIO, ma il collegamento non è stato usato: non è scelto per decidere
    expect((await q(`select active, role::text as role from users where id = $1`, [fid]))[0]).toEqual({ active: true, role: 'caio' });
    const pick = await withTenant(appDb.db, t, (tx) => pickDecider(tx as any, t, { roles: ['caio'] }));
    expect(pick.userId, 'mai il seggio mai attivato').not.toBe(fid);
    // Paola (che l'ha creato) lo disattiva da sola, subito
    const d = await req('POST', `/users/${fid}/disable`, { ...(await login(p.email))!, body: {} });
    expect(d.status, d.raw).toBe(204);
    const [ev] = await q(`select summary, after from audit_events where tenant_id = $1 and action = 'auth.user_disabled' and entity_id = $2`, [t, fid]);
    expect(ev.after).toMatchObject({ via: 'alone', neverActivated: true });
    expect(ev.summary).toMatch(/seggio mai attivato/);
    // riattivarlo: proposta in due persone
    const en = await req('POST', `/users/${fid}/enable`, { ...(await login(p.email))!, body: {} });
    expect(en.status, en.raw).toBe(202);
    expect(en.body.proposal.kind).toBe('enable');
    expect(expected('disableUnactivated', 'R', 'N').outcome).toBe('applica');
  }, 90_000);
});

/* ------------------------------------------------------------------ T-239: attività «Consegnare le credenziali» */
describe(`tabella: ${ACTS.completeHandoverTask}`, () => {
  it('nessuno la completa a mano (409 COMPLETE_FROM_OBJECT con le istruzioni); chi è legato chiede il collegamento quando non c’è un amministratore libero; la consegna la chiude', async () => {
    const t = await tenant('handover-task');
    const p = await person(t, 'Paola Propone', 'security', { admin: true });
    const f = await person(t, 'Franca Libera', 'board');
    const c = await person(t, 'Carla Compliance', 'compliance');
    const y = await person(t, 'Yuri Attesa', 'procurement', { handover: true });
    await origin(t, y.id, p.id, 'create');
    const task = { id: (await withTenant(appDb.db, t, (tx) => openHandoverTask(tx as any, t, { id: y.id, name: y.name }, { proposerId: p.id, what: 'Prova', who: 'Paola Propone' }))) as string };
    expect(task.id).toBeTruthy();
    {
      let refused = 0;
      for (const who of [c, f]) {
        const r = await req('POST', `/tasks/${task.id}/complete`, { ...(await login(who.email))!, body: { rationale: 'fatto' } });
        if (r.status === 409) refused++;
        expect(r.status === 409 || r.status === 404 || r.status === 403, `${who.name}: ${r.raw}`).toBe(true);
        if (r.status === 409) {
          expect(r.body.error.code).toBe('COMPLETE_FROM_OBJECT');
          expect(r.body.error.message).toMatch(/Nuovo collegamento/);
        }
      }
      expect(refused, 'almeno chi vede l’attività riceve 409').toBeGreaterThan(0);
      expect((await q(`select status from tasks where id = $1`, [task.id]))[0].status).toBe('open');
    }
    // nessun amministratore libero: Paola (legata) chiede; Franca conferma; Paola tiene il codice
    const inv = await req('POST', `/users/${y.id}/invite`, { ...(await login(p.email))!, body: {} });
    expect(inv.status, inv.raw).toBe(200);
    expect(inv.body.proposal.confirmers.map((x: any) => x.id)).toEqual([f.id]);
    const cf = await req('POST', `/role-proposals/${inv.body.proposal.id}/confirm`, { ...(await login(f.email))!, body: {} });
    expect(cf.status, cf.raw).toBe(200);
    const code = await req('POST', `/role-proposals/${inv.body.proposal.id}/activation-code`, { ...(await login(p.email))!, body: {} });
    expect(code.status, code.raw).toBe(200);
    const tok = String(cf.body.credentialHandover.link).split('/').pop()!;
    expect((await req('POST', '/auth/password/reset', { body: { token: tok, newPassword: 'Rientro-Con-Due-Meta-2026!', activationCode: code.body.code } })).status).toBe(204);
    expect((await q(`select status, outcome from tasks where id = $1`, [task.id]))[0]).toEqual({ status: 'cancelled', outcome: 'credentials_restored' });
  }, 90_000);
});

/* ------------------------------------------------------------------ proposta di chi è poi disattivato */
describe(`tabella: ${ACTS.proposerGone}`, () => {
  it('Ugo propone, poi viene disattivato da Paola con la conferma di Franca: la sua proposta decade e non si conferma', async () => {
    const t = await tenant('proposer-gone');
    const p = await person(t, 'Paola Propone', 'security', { admin: true });
    const f = await person(t, 'Franca Libera', 'board');
    const u = await person(t, 'Ugo Uscente', 'procurement', { admin: true });
    const x = await person(t, 'Tina Toccata', 'procurement');
    const pr = await req('POST', `/users/${x.id}/role`, { ...(await login(u.email))!, body: { role: 'caio', rationale: R } });
    expect(pr.status, pr.raw).toBe(202);
    const d = await req('POST', `/users/${u.id}/disable`, { ...(await login(p.email))!, body: {} });
    expect(d.status, d.raw).toBe(202);
    const dc = await req('POST', `/role-proposals/${d.body.proposal.id}/confirm`, { ...(await login(f.email))!, body: {} });
    expect(dc.status, dc.raw).toBe(200);
    const [row] = await q(`select status, decision_rationale from role_proposals where id = $1`, [pr.body.proposal.id]);
    expect(row.status).toBe('cancelled');
    expect(row.decision_rationale).toMatch(/non è più attivo/);
    expect(await q(`select 1 from audit_events where tenant_id = $1 and action = 'role.proposal_lapsed'`, [t])).toHaveLength(1);
    const late = await req('POST', `/role-proposals/${pr.body.proposal.id}/confirm`, { ...(await login(f.email))!, body: {} });
    expect([late.status, late.body.error?.code]).toEqual([409, 'ROLE_PROPOSAL_DECIDED']);
    expect((await q(`select role::text as role from users where id = $1`, [x.id]))[0].role).toBe('procurement');
  }, 90_000);
});

/* ------------------------------------------------------------------ T-238: tetto alle richieste di disattivazione */
describe('T-238: chiedere e annullare la disattivazione non tiene fuori la persona a ripetizione', () => {
  it('sessioni chiuse solo alla prima richiesta delle 24 ore; alla sesta richiesta non confermata per la stessa persona 429 DISABLE_REQUEST_LIMIT con Retry-After ed evento di sicurezza', async () => {
    const t = await tenant('disable-cap');
    const p = await person(t, 'Paola Propone', 'security', { admin: true });
    await person(t, 'Franca Libera', 'board');
    const tg = await person(t, 'Tina Toccata', 'board');
    for (let i = 1; i <= 5; i++) {
      const ts = (await login(tg.email))!;
      const r = await req('POST', `/users/${tg.id}/disable`, { ...(await login(p.email))!, body: {} });
      expect(r.status, r.raw).toBe(202);
      expect(r.body.sessionsAlreadySuspended).toBe(i > 1);
      // la sessione di Tina resta aperta dalla seconda richiesta in poi
      expect((await req('GET', '/auth/session', { cookie: ts.cookie })).status).toBe(i === 1 ? 401 : 200);
      expect((await req('POST', `/role-proposals/${r.body.proposal.id}/cancel`, { ...(await login(p.email))!, body: {} })).status).toBe(200);
    }
    const r6 = await req('POST', `/users/${tg.id}/disable`, { ...(await login(p.email))!, body: {} });
    expect([r6.status, r6.body.error?.code], r6.raw).toEqual([429, 'DISABLE_REQUEST_LIMIT']);
    expect(Number(r6.headers['retry-after'])).toBeGreaterThan(0);
    expect(r6.body.error.details).toMatchObject({ scope: 'target', limit: 5, windowHours: 24 });
    expect(r6.body.error.message).toMatch(/seconda persona/);
    await new Promise((res) => setTimeout(res, 300));
    expect(await q(`select 1 from security_events where tenant_id = $1 and kind = 'auth.disable_request_throttled'`, [t])).not.toHaveLength(0);
    expect(await q(`select 1 from audit_events where tenant_id = $1 and action = 'auth.sessions_suspended' and entity_id = $2`, [t, tg.id])).toHaveLength(1);
  }, 120_000);
});

describe('copertura', () => {
  it('gli atti nuovi del giro 28 sono provati qui (la riattivazione in giro26-matrix)', () => {
    const here: Act[] = ['inviteGovernance', 'disableUnactivated', 'completeHandoverTask', 'proposerGone'];
    for (const a of here) expect(Object.keys(ACTS)).toContain(a);
  });
});
