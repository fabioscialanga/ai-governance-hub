/**
 * Giro 27 — atti nuovi della tabella «chi dà potere a chi» (`test/power-matrix.ts`) e T-235: consegna a conoscenza
 * divisa (collegamento a chi conferma, codice a chi propone). Ogni cella in un'organizzazione NUOVA. Più il 503
 * «riprova» quando il database è occupato (Bassa).
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, USER } from './helpers.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createDb, type Db } from '../src/db/client.js';
import { dpoStillEntitled } from '../src/workflow/conditions/vendors.js';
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
  const [t] = await q(`insert into tenants (name, expected_ai_systems, strict_access_governance) values ($1, 1, true) returning id`, [`Matrice 27 ${label} ${++seq}`]);
  return t.id;
}
type P = { id: string; email: string; name: string };
async function person(t: string, name: string, role: string, o: { admin?: boolean; source?: string | null; handover?: boolean; disabled?: boolean; emailConfirmed?: boolean } = {}): Promise<P> {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${seq}.${Math.random().toString(36).slice(2, 6)}@matrice27.example`;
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

/* ------------------------------------------------------------------ ritiri, disattivazione, secondo fattore */
for (const act of ['demoteRole', 'revokeAdmin', 'disable', 'mfaReset'] as const) {
  describe(`tabella: ${ACTS[act]}`, () => {
    for (const a of A) {
      const e = expected(act, 'R', a);
      it(`${AVAIL[a]} → ${e.outcome}`, async () => {
        const t = await tenant(`${act}-${a}`);
        const p = await person(t, 'Paola Propone', 'security', { admin: true });
        // ritiro del ruolo e secondo fattore: Compliance (ruolo di governo, non seconda persona); flag: amministratrice;
        // disattivazione: membro del vertice (seconda persona)
        const tg = act === 'demoteRole' || act === 'mfaReset' ? await person(t, 'Tina Toccata', 'compliance') : act === 'revokeAdmin' ? await person(t, 'Tina Toccata', 'procurement', { admin: true }) : await person(t, 'Tina Toccata', 'board');
        const second = await availability(t, a, p, tg);
        const ps = (await login(p.email))!;
        const r =
          act === 'demoteRole' ? await req('POST', `/users/${tg.id}/role`, { ...ps, body: { role: 'procurement', rationale: R } })
          : act === 'revokeAdmin' ? await req('POST', `/users/${tg.id}/admin`, { ...ps, body: { admin: false, rationale: R } })
          : act === 'disable' ? await req('POST', `/users/${tg.id}/disable`, { ...ps, body: { rationale: R } })
          : await req('POST', `/users/${tg.id}/mfa/reset`, { ...ps, body: {} });
        if (e.outcome === 'applica') {
          expect(r.status, r.raw).toBe(200);
          expect(r.body).toMatchObject({ status: 'applied', noSecondPerson: true });
          expect((await q(`select role::text as role from users where id = $1`, [tg.id]))[0].role).toBe('procurement');
          return;
        }
        expect(r.status, r.raw).toBe(202);
        const prop = r.body.proposal;
        expect(prop.kind).toBe(act === 'demoteRole' ? 'role' : act === 'revokeAdmin' ? 'admin' : act === 'disable' ? 'disable' : 'mfa_reset');
        // nulla è applicato prima della conferma
        const [u0] = await q(`select u.role::text as role, u.active, a.is_admin, a.disabled_at from users u join auth_accounts a on a.user_id = u.id where u.id = $1`, [tg.id]);
        expect(u0.active).toBe(true);
        expect(u0.disabled_at).toBeNull();
        if (act === 'demoteRole') expect(u0.role).toBe('compliance');
        if (act === 'revokeAdmin') expect(u0.is_admin).toBe(true);
        if (act === 'disable') expect(await q(`select 1 from audit_events where tenant_id = $1 and action = 'auth.sessions_suspended' and entity_id = $2`, [t, tg.id]), 'sessioni chiuse subito').toHaveLength(1);
        const confirmers = (prop.confirmers as { id: string }[]).map((x) => x.id);
        if (a === 'F') {
          expect(confirmers).toEqual([second!.id]);
          const cf = await req('POST', `/role-proposals/${prop.id}/confirm`, { ...(await login(second!.email))!, body: {} });
          expect(cf.status, cf.raw).toBe(200);
          const [u1] = await q(`select u.role::text as role, u.active, a.is_admin, a.disabled_at from users u join auth_accounts a on a.user_id = u.id where u.id = $1`, [tg.id]);
          if (act === 'demoteRole') expect(u1.role).toBe('procurement');
          if (act === 'revokeAdmin') expect(u1.is_admin).toBe(false);
          if (act === 'disable') {
            expect([u1.active, !!u1.disabled_at]).toEqual([false, true]);
            const [ev] = await q(`select after from audit_events where tenant_id = $1 and action = 'auth.user_disabled' and entity_id = $2`, [t, tg.id]);
            expect(ev.after).toMatchObject({ via: 'two_person', requestedBy: p.id, confirmedBy: second!.id });
          }
          return;
        }
        expect(confirmers).toEqual([]);
        if ((act === 'disable' || act === 'mfaReset') && a === 'N') {
          // nessun'altra persona con titolo: attesa, la persona interessata può annullare
          expect(prop.releaseAt).toBeTruthy();
          return;
        }
        expect(prop.releaseAt).toBeNull();
        expect(prop.waitingFor?.reason).toBeTruthy();
        // chi propone non conferma
        expect((await req('POST', `/role-proposals/${prop.id}/confirm`, { ...ps, body: {} })).status).toBe(403);
      }, 60_000);
    }
  });
}

describe(`tabella: ${ACTS.emailChange}`, () => {
  it('nessuna rotta per cambiare l’indirizzo di accesso (404), né per l’amministratore né per la persona', async () => {
    const fab = (await login('franco.serra@alfa.example'))!;
    for (const [m, u] of [['POST', `/users/${USER.laura}/email`], ['PATCH', `/users/${USER.laura}/email`], ['PUT', `/users/${USER.laura}/email`], ['POST', '/me/email'], ['PATCH', '/me/email']] as const) {
      const r = await req(m, u, { ...fab, body: { email: 'altro@alfa.example' } });
      expect([u, r.status]).toEqual([u, 404]);
    }
    expect(expected('emailChange', 'R', 'N').outcome).toBe('n/a');
  });
});

describe('copertura', () => {
  it('gli atti nuovi del giro 27 sono provati qui; gli altri in giro26-matrix', () => {
    const here: Act[] = ['demoteRole', 'revokeAdmin', 'disable', 'mfaReset', 'emailChange'];
    for (const a of here) expect(Object.keys(ACTS)).toContain(a);
  });
});

/* ------------------------------------------------------------------ disattivazione: attesa, liberazione, 90 giorni */
describe('disattivazione senza altre persone con titolo e colonna «disattivata da chi propone»', () => {
  it('Paola chiede di disattivare Tina (unica altra seconda persona): attesa; Tina può annullare; liberata dopo l’attesa vale, e da allora Paola non riapre più la modalità senza seconda persona, nemmeno dopo 90 giorni', async () => {
    const t = await tenant('disable-wait');
    const p = await person(t, 'Paola Propone', 'security', { admin: true });
    const tg = await person(t, 'Tina Toccata', 'board');
    const ps = (await login(p.email))!;
    const r1 = await req('POST', `/users/${tg.id}/disable`, { ...ps, body: {} });
    expect(r1.status, r1.raw).toBe(202);
    expect(r1.body.proposal.releaseAt).toBeTruthy();
    // Tina annulla la propria disattivazione chiesta senza seconda persona
    const ts = (await login(tg.email))!;
    expect((await req('GET', '/me/credential-requests', ts)).body.items.map((x: any) => x.kind)).toEqual(['disable']);
    expect((await req('POST', `/role-proposals/${r1.body.proposal.id}/cancel`, { ...ts, body: {} })).status).toBe(200);
    // seconda richiesta: troppo presto per liberarla
    const r2 = await req('POST', `/users/${tg.id}/disable`, { ...(await login(p.email))!, body: {} });
    expect(r2.status, r2.raw).toBe(202);
    // giro 28 (T-238): le sessioni si chiudono solo alla prima richiesta delle 24 ore
    expect(r2.body).toMatchObject({ sessionsClosed: 0, sessionsAlreadySuspended: true });
    const early = await req('POST', `/role-proposals/${r2.body.proposal.id}/confirm`, { ...(await login(p.email))!, body: {} });
    expect([early.status, early.body.error?.code]).toEqual([403, 'ROLE_RELEASE_NOT_YET']);
    // finita l'attesa (data spostata nel database) Paola la libera: Tina disattivata «dopo l'attesa»
    await q(`update role_proposals set release_at = release_at - interval '73 hours' where id = $1`, [r2.body.proposal.id]);
    const rel = await req('POST', `/role-proposals/${r2.body.proposal.id}/confirm`, { ...(await login(p.email))!, body: {} });
    expect(rel.status, rel.raw).toBe(200);
    expect(rel.body.proposal.status).toBe('released');
    const [ev] = await q(`select after from audit_events where tenant_id = $1 and action = 'auth.user_disabled' and entity_id = $2`, [t, tg.id]);
    expect(ev.after).toMatchObject({ via: 'after_wait', requestedBy: p.id });
    // 120 giorni dopo (disattivazione spostata indietro) Paola propone il flag a un'altra persona: resta in attesa
    await q(`update auth_accounts set disabled_at = now() - interval '120 days' where user_id = $1`, [tg.id]);
    const x = await person(t, 'Ugo Nuovo', 'procurement');
    const pr = await req('POST', `/users/${x.id}/admin`, { ...(await login(p.email))!, body: { admin: true, rationale: R } });
    expect(pr.status, pr.raw).toBe(202);
    expect(pr.body.proposal.confirmers).toEqual([]);
    expect((await q(`select summary from audit_events where tenant_id = $1 and action = 'role.proposed' order by chain_seq desc limit 1`, [t]))[0].summary).toMatch(/disattivata da chi propone senza la conferma/);
    expect((await q(`select is_admin from auth_accounts where user_id = $1`, [x.id]))[0].is_admin).toBe(false);
    // la persona ordinaria si disattiva ancora subito (atto di sicurezza)
    expect((await req('POST', `/users/${x.id}/disable`, { ...(await login(p.email))!, body: {} })).status).toBe(204);
  }, 120_000);
});

/* ------------------------------------------------------------------ T-235: consegna a conoscenza divisa */
describe('T-235: chi conferma riceve il collegamento, chi propone il codice; nessuno dei due apre l’account da solo', () => {
  let t = '';
  let p: P, f: P, tg: P;
  let proposalId = '';
  let token = '';
  it('Paola propone Tina amministratrice (credenziali passate da Paola), Franca conferma: collegamento a Franca, codice a Paola; il collegamento da solo non basta', async () => {
    t = await tenant('t235');
    p = await person(t, 'Paola Propone', 'security', { admin: true });
    f = await person(t, 'Franca Libera', 'board');
    const g = await person(t, 'Gino Libero', 'security', { admin: true });
    tg = await person(t, 'Tina Toccata', 'procurement', { source: 'returned' });
    await origin(t, tg.id, p.id, 'create');
    await origin(t, tg.id, p.id, 'invite');
    // Gino è legato a Paola (l'ha creato lei): non conferma le sue proposte
    await origin(t, g.id, p.id, 'create');
    const pr = await req('POST', `/users/${tg.id}/admin`, { ...(await login(p.email))!, body: { admin: true, rationale: R } });
    expect(pr.status, pr.raw).toBe(202);
    proposalId = pr.body.proposal.id;
    expect(pr.body.proposal.confirmers.map((c: any) => c.id)).toEqual([f.id]);
    const fs_ = (await login(f.email))!;
    const cf = await req('POST', `/role-proposals/${proposalId}/confirm`, { ...fs_, body: {} });
    expect(cf.status, cf.raw).toBe(200);
    expect(cf.body.credentialHandover).toMatchObject({ reset: true, deliveredTo: 'confirmer', activationCode: { required: true, via: 'proposer', holderName: 'Paola Propone' } });
    token = String(cf.body.credentialHandover.link).split('/').pop()!;
    // la pagina del collegamento dice che serve il codice e chi lo tiene
    const page = await req('GET', `/auth/password/token/${token}`);
    expect(page.body.activationCode).toEqual({ required: true, via: 'proposer', holderName: 'Paola Propone' });
    const alone = await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Franca-Tiene-Tina-2026!' } });
    expect([alone.status, alone.body.error?.code]).toEqual([400, 'ACTIVATION_CODE_REQUIRED']);
    // chi conferma non legge il codice
    const fc = await req('POST', `/role-proposals/${proposalId}/activation-code`, { ...fs_, body: {} });
    expect([fc.status, fc.body.error?.code]).toEqual([404, 'ACTIVATION_CODE_NOT_YOURS']);
    // Paola, senza il collegamento, non entra: la sua vecchia password è azzerata
    expect(await login(tg.email)).toBeNull();
    // l'avviso a Paola dice dove leggere il codice, senza il codice
    const [n] = await q(`select title, body from notifications where tenant_id = $1 and user_id = $2 and event = 'auth.activation_code_ready'`, [t, p.id]);
    expect(n.title).toMatch(/leggi il codice di attivazione/);
    expect(n.body).not.toMatch(/[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}/);
    // stato nella proposta (per chi guarda)
    const view = (await req('GET', '/role-proposals', fs_)).body.items.find((x: any) => x.id === proposalId);
    expect(view.handover).toMatchObject({ status: 'waiting', linkHolderName: 'Franca Libera', codeVia: 'proposer', codeHolderId: p.id, codeShown: false });
  }, 120_000);

  it('codici sbagliati: tentativi contati, il codice si legge una volta sola e non finisce nel registro; al quinto errore il collegamento si annulla', async () => {
    for (let i = 1; i <= 2; i++) {
      const r = await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Tentativo-Sbagliato-2026!', activationCode: 'AAAA-BBBB-CCCC' } });
      expect([r.status, r.body.error?.code, r.body.error?.details?.attemptsLeft]).toEqual([400, 'ACTIVATION_CODE_INVALID', 5 - i]);
    }
    const ps = (await login(p.email))!;
    const c = await req('POST', `/role-proposals/${proposalId}/activation-code`, { ...ps, body: {} });
    expect(c.status, c.raw).toBe(200);
    expect(c.body.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(c.body.sentence).toMatch(/non a Franca Libera/);
    const again = await req('POST', `/role-proposals/${proposalId}/activation-code`, { ...ps, body: {} });
    expect([again.status, again.body.error?.code]).toEqual([409, 'ACTIVATION_CODE_ALREADY_SHOWN']);
    // il codice non è registrato in chiaro da nessuna parte
    for (const [table, col] of [['audit_events', 'summary'], ['audit_events', 'after::text'], ['notifications', 'body'], ['notifications', 'title'], ['auth_tokens', 'code_hash']] as const) {
      expect(await q(`select 1 from ${table} where ${col} like $1`, [`%${c.body.code}%`]), `${table}.${col}`).toHaveLength(0);
    }
    for (let i = 3; i <= 4; i++) {
      const r = await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Tentativo-Sbagliato-2026!', activationCode: 'DDDD-EEEE-FFFF' } });
      expect([r.status, r.body.error?.code]).toEqual([400, 'ACTIVATION_CODE_INVALID']);
    }
    const last = await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Tentativo-Sbagliato-2026!', activationCode: 'GGGG-HHHH-JJJJ' } });
    expect([last.status, last.body.error?.code]).toEqual([409, 'ACTIVATION_CODE_LOCKED']);
    // ora nemmeno collegamento + codice giusto aprono: serve una nuova consegna
    const late = await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Collegamento-E-Codice-2026!', activationCode: c.body.code } });
    expect(late.status).toBe(404);
    expect(await q(`select 1 from audit_events where tenant_id = $1 and action = 'auth.activation_code_locked' and entity_id = $2`, [t, tg.id])).toHaveLength(1);
    expect(await q(`select 1 from notifications where tenant_id = $1 and event = 'auth.activation_code_locked' and urgent`, [t])).not.toHaveLength(0);
    const view = (await req('GET', '/role-proposals', ps)).body.items.find((x: any) => x.id === proposalId);
    expect(view.handover.status).toBe('locked');
  }, 120_000);

  it('nuova consegna di nuovo in due: chi ha avuto metà non la chiede; Ugo (libero) la chiede, Franca conferma (collegamento), Ugo legge il codice; con le due metà Tina entra', async () => {
    // Franca (aveva il collegamento) e Paola (aveva il codice e le vecchie credenziali) non chiedono la nuova consegna:
    // giro 28 (T-239) — Paola riceve 409 perché c'è un amministratore libero (Ugo), e la risposta lo nomina
    const u = await person(t, 'Ugo Libero', 'security', { admin: true });
    for (const who of [f, p]) {
      const s = (await login(who.email))!;
      const r = await req('POST', `/users/${tg.id}/invite`, { ...s, body: {} });
      if (who === f) expect(r.status, 'Franca non amministra: 403').toBe(403);
      else {
        expect([r.status, r.body.error?.code]).toEqual([409, 'HANDOVER_LINK_NOT_YOURS']);
        expect(r.body.error.details.freeAdmins.map((x: any) => x.name)).toEqual(['Ugo Libero']);
      }
    }
    const us = (await login(u.email))!;
    const inv = await req('POST', `/users/${tg.id}/invite`, { ...us, body: {} });
    expect(inv.status, inv.raw).toBe(200);
    expect(inv.body).toMatchObject({ status: 'pending_confirmation', link: null });
    expect(inv.body.proposal.confirmers.map((c: any) => c.id)).toContain(f.id);
    expect(inv.body.proposal.confirmers.map((c: any) => c.id)).not.toContain(p.id);
    const cf = await req('POST', `/role-proposals/${inv.body.proposal.id}/confirm`, { ...(await login(f.email))!, body: {} });
    expect(cf.status, cf.raw).toBe(200);
    expect(cf.body.credentialHandover).toMatchObject({ deliveredTo: 'confirmer', activationCode: { via: 'proposer', holderName: 'Ugo Libero' } });
    expect(cf.body.link, 'nessun collegamento d’invito «semplice»').toBeUndefined();
    const tok = String(cf.body.credentialHandover.link).split('/').pop()!;
    const code = await req('POST', `/role-proposals/${inv.body.proposal.id}/activation-code`, { ...(await login(u.email))!, body: {} });
    expect(code.status, code.raw).toBe(200);
    expect((await req('POST', '/auth/password/reset', { body: { token: tok, newPassword: 'Seconda-Consegna-Riuscita-2026!', activationCode: code.body.code.toLowerCase().replace(/-/g, ' ') } })).status).toBe(204);
    const ts = await login(tg.email, 'Seconda-Consegna-Riuscita-2026!');
    expect(ts, 'con collegamento e codice Tina entra').toBeTruthy();
    expect((await q(`select credentials_source, credentials_handover_at from auth_accounts where user_id = $1`, [tg.id]))[0]).toEqual({ credentials_source: 'handover', credentials_handover_at: null });
    // le due metà sono origini per le decisioni (rif. handover:)
    const refs = (await q(`select origin_user_id, ref from account_origins where user_id = $1 and kind = 'link_delivered'`, [tg.id])).map((x: any) => `${x.origin_user_id}|${x.ref}`).sort();
    expect(refs).toEqual([`${f.id}|handover:${proposalId}`, `${p.id}|handover:${proposalId}:code`, `${f.id}|handover:${inv.body.proposal.id}`, `${u.id}|handover:${inv.body.proposal.id}:code`].sort());
    // Tina, ora amministratrice vera, propone: Franca (aveva solo metà) può confermare (variante T-234 b)
    const m = await person(t, 'Marco Ordinario', 'procurement');
    const pm = await req('POST', `/users/${m.id}/role`, { ...ts!, body: { role: 'caio', rationale: R } });
    expect(pm.status, pm.raw).toBe(202);
    expect(pm.body.proposal.confirmers.map((c: any) => c.id)).toContain(f.id);
  }, 120_000);

  it('chi propone non è più attivo alla conferma (disattivato fuori dall’applicazione): giro 28 — la proposta non si conferma più (409 ROLE_PROPOSER_GONE), nessun collegamento a nessuno', async () => {
    const t2 = await tenant('t235-gone');
    const p2 = await person(t2, 'Paola Propone', 'security', { admin: true });
    const f2 = await person(t2, 'Franca Libera', 'board');
    const x = await person(t2, 'Tina Toccata', 'procurement', { source: 'returned' });
    await origin(t2, x.id, p2.id, 'create');
    const pr = await req('POST', `/users/${x.id}/admin`, { ...(await login(p2.email))!, body: { admin: true, rationale: R } });
    expect(pr.status, pr.raw).toBe(202);
    await q(`update users set active = false where id = $1`, [p2.id]);
    await q(`update auth_accounts set disabled_at = now() where user_id = $1`, [p2.id]);
    const cf = await req('POST', `/role-proposals/${pr.body.proposal.id}/confirm`, { ...(await login(f2.email))!, body: {} });
    expect([cf.status, cf.body.error?.code], cf.raw).toEqual([409, 'ROLE_PROPOSER_GONE']);
    expect((await q(`select is_admin from auth_accounts where user_id = $1`, [x.id]))[0].is_admin).toBe(false);
    expect(await q(`select 1 from auth_tokens where user_id = $1 and used_at is null and revoked_at is null`, [x.id])).toHaveLength(0);
  }, 120_000);
});

/* ------------------------------------------------------------------ residuo vendors.ts:133 */
describe('parere «del DPO»: vale solo se chi l’ha scritto è OGGI il DPO, attivo e non in attesa del collegamento', () => {
  it('dpoStillEntitled: qualifica attiva sì; in attesa del collegamento, disattivato o qualifica revocata no', async () => {
    const t = await tenant('dpo');
    const d = await person(t, 'Dora Dpo', 'compliance');
    const g1 = await person(t, 'Gianni Concede', 'caio');
    const g2 = await person(t, 'Bice Conferma', 'board');
    await q(`insert into mvp3_user_qualifiers (tenant_id, user_id, qualifier, rationale, granted_by, status, confirmed_by, confirmed_at) values ($1, $2, 'is_dpo', 'Designazione di prova', $3, 'active', $4, now())`, [t, d.id, g1.id, g2.id]);
    const { withTenant } = await import('../src/db/client.js');
    const check = () => withTenant(appDb.db, t, (tx) => dpoStillEntitled({ db: tx as any, tenantId: t }, d.id));
    expect(await check()).toBe(true);
    await q(`update auth_accounts set credentials_handover_at = now() where user_id = $1`, [d.id]);
    expect(await check(), 'in attesa del collegamento').toBe(false);
    await q(`update auth_accounts set credentials_handover_at = null, disabled_at = now() where user_id = $1`, [d.id]);
    expect(await check(), 'disattivata').toBe(false);
    await q(`update auth_accounts set disabled_at = null where user_id = $1`, [d.id]);
    await q(`update mvp3_user_qualifiers set status = 'revoked', revoked_at = now(), revoked_by = $2 where user_id = $1`, [d.id, g1.id]);
    expect(await check(), 'qualifica revocata').toBe(false);
  });
});

/* ------------------------------------------------------------------ Bassa: database occupato → 503 «riprova» */
describe('database occupato: 503 con «riprova» e Retry-After, mai 500', () => {
  it('POST /systems mentre la tabella è bloccata oltre il tempo massimo di attesa del lock', async () => {
    const busy = await buildApp(loadConfig({ nodeEnv: 'test', authMode: 'demo', databaseUrl: TEST_DB, storageDir: TEST_STORAGE, logLevel: 'silent', referenceDate: '2026-11-30', rateLimitMax: 100_000, dbTimeouts: { statementMs: 30_000, lockMs: 500, idleInTxMs: 60_000 } }));
    const c = await admin.connect();
    try {
      await c.query('begin');
      await c.query('lock table ai_systems in access exclusive mode');
      const r = await call(busy, 'POST', '/systems', USER.fserra, { name: '[TEST] occupato' });
      expect(r.status, r.raw).toBe(503);
      expect(r.body.error.code).toBe('BUSY_RETRY');
      expect(r.body.error.message).toMatch(/riprova/);
      expect(String(r.headers["retry-after"])).toBe("5");
    } finally {
      await c.query('rollback');
      c.release();
      await busy.close();
    }
  }, 60_000);
});
