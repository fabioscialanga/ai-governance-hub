/**
 * Giro 26 — test parametrico della tabella «chi dà potere a chi» (`test/power-matrix.ts`,
 * `docs/sicurezza/09-chi-da-potere-a-chi.md`). Ogni cella si costruisce in un'organizzazione NUOVA (nessun residuo tra
 * celle) e si confronta con l'esito atteso della tabella. Più T-233 con l'invio delle e-mail su file.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { freshApp, TEST_ADMIN_DB, TEST_DB, USER } from './helpers.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createDb, withTenant, type Db } from '../src/db/client.js';
import { pickDecider } from '../src/domain/policy.js';
import { handOverCredentials } from '../src/domain/credential-handover.js';
import { openDeciderMissing } from '../src/domain/decider-missing.js';
import { ACTS, AVAIL, CLEAN, CRED, expected, type Act, type Avail, type Cred } from './power-matrix.js';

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
async function session(cookie: string): Promise<Sess> {
  return { cookie, csrf: (await req('GET', '/auth/session', { cookie })).body.csrfToken as string };
}
async function login(email: string): Promise<Sess | null> {
  await q('delete from auth_throttle');
  await q(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where email_normalized = $1`, [email]);
  const r = await req('POST', '/auth/login', { body: { email, password: DEMO_PASSWORD } });
  if (r.body?.status === 'mfa_setup_required') {
    const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
    const en = await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } });
    const c = cookieOf(en);
    return c ? session(c) : null;
  }
  const c = r.status === 200 && r.body?.status === 'ok' ? cookieOf(r) : null;
  return c ? session(c) : null;
}

let seq = 0;
async function tenant(label: string): Promise<string> {
  const [t] = await q(`insert into tenants (name, expected_ai_systems, strict_access_governance) values ($1, 1, true) returning id`, [`Matrice ${label} ${++seq}`]);
  return t.id;
}
type P = { id: string; email: string };
async function person(t: string, name: string, role: string, o: { admin?: boolean; password?: boolean; source?: string | null; emailConfirmed?: boolean; handover?: boolean; disabled?: boolean; chosenBy?: string; account?: boolean } = {}): Promise<P> {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${seq}.${Math.random().toString(36).slice(2, 6)}@matrice.example`;
  const [u] = await q(`insert into users (tenant_id, name, email, role) values ($1, $2, $3, $4::user_role) returning id`, [t, name, email, role]);
  if (o.account !== false) {
    await q(
      `insert into auth_accounts (user_id, tenant_id, email_normalized, password_hash, password_changed_at, is_admin, credentials_source, email_confirmed_at, credentials_handover_at, disabled_at, email_chosen_by)
       values ($1, $2, $3, $4, case when $4::text is null then null else now() end, $5, $6, case when $7 then now() else null end, case when $8 then now() else null end, case when $9 then now() else null end, $10)`,
      [u.id, t, email, o.password === false || o.handover ? null : HASH, !!o.admin, o.source ?? null, !!o.emailConfirmed, !!o.handover, !!o.disabled, o.chosenBy ?? null],
    );
  }
  return { id: u.id, email };
}
const origin = (t: string, user: string, from: string, kind: string, ref: string | null = null, at = 'now()') =>
  q(`insert into account_origins (tenant_id, user_id, origin_user_id, kind, ref, created_at) values ($1, $2, $3, $4, $5, ${at})`, [t, user, from, kind, ref]);

/** Credenziali della persona toccata secondo la colonna della tabella (chi propone è l'«altro»). */
async function target(t: string, c: Cred, by: P, o: { role?: string; admin?: boolean; disabled?: boolean } = {}): Promise<P> {
  const old = `now() - interval '30 days'`;
  if (c === 'R') {
    const x = await person(t, 'Tina Toccata', o.role ?? 'procurement', { ...o, source: 'returned' });
    await origin(t, x.id, by.id, 'create');
    await origin(t, x.id, by.id, 'invite');
    return x;
  }
  if (c === 'EU') {
    const x = await person(t, 'Tina Toccata', o.role ?? 'procurement', { ...o, source: 'email_unconfirmed', chosenBy: by.id });
    await origin(t, x.id, by.id, 'create');
    await origin(t, x.id, by.id, 'invite', 'email_unconfirmed');
    return x;
  }
  if (c === 'EC') {
    const x = await person(t, 'Tina Toccata', o.role ?? 'procurement', { ...o, source: 'email_confirmed', emailConfirmed: true, chosenBy: by.id });
    await origin(t, x.id, by.id, 'create', null, old);
    return x;
  }
  // H: password impostata con il collegamento di consegna dato da K (persona con ruolo ordinario, non seconda persona)
  const k = await person(t, 'Kevin Consegna', 'security');
  const x = await person(t, 'Tina Toccata', o.role ?? 'procurement', { ...o, source: 'handover' });
  await origin(t, x.id, by.id, 'create', null, old);
  await origin(t, x.id, k.id, 'link_delivered', 'handover:prova', old);
  return x;
}

/** Seconde persone disponibili secondo la colonna (membri del vertice). */
async function availability(t: string, a: Avail, proposer: P, tg: P | null, role = 'board', admin = false): Promise<P | null> {
  if (a === 'N') return null;
  if (a === 'LP') {
    const b = await person(t, 'Bruno Legato', role, { admin });
    await origin(t, b.id, proposer.id, 'create');
    return b;
  }
  if (a === 'LT') {
    const b = await person(t, 'Bruno Legato', role, { admin });
    await origin(t, b.id, tg!.id, 'create');
    return b;
  }
  if (a === 'F') return person(t, 'Franca Libera', role, { admin });
  if (a === 'R') {
    // giro 27: nessuna attiva; una seconda persona disattivata 10 giorni fa (da un'altra persona)
    const r = await person(t, 'Rita Recente', role, { admin, disabled: true });
    await q(`update auth_accounts set disabled_at = now() - interval '10 days' where user_id = $1`, [r.id]);
    await q(`update users set active = false where id = $1`, [r.id]);
    return r;
  }
  if (a === 'RX') {
    // giro 27: nessuna attiva; una seconda persona disattivata da chi propone, da sola, 120 giorni fa
    const r = await person(t, 'Xenia Tolta', role, { admin, disabled: true });
    await q(`update auth_accounts set disabled_at = now() - interval '120 days' where user_id = $1`, [r.id]);
    await q(`update users set active = false where id = $1`, [r.id]);
    await q(`insert into audit_events (tenant_id, actor_id, actor_name, action, entity_type, entity_id, summary, after) values ($1, $2, 'Chi propone', 'auth.user_disabled', 'user', $3, 'Accesso disattivato (prova)', $4)`, [t, proposer.id, r.id, JSON.stringify({ via: 'alone' })]);
    return r;
  }
  return person(t, 'Walter Attesa', role, { admin, handover: true });
}

const C = Object.keys(CRED) as Cred[];
const A = Object.keys(AVAIL) as Avail[];
const isDirty = (c: Cred) => !CLEAN.includes(c);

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

/* ------------------------------------------------------------------ promozione a ruolo di governo e flag di amministratore */
for (const act of ['promoteRole', 'adminFlag'] as const) {
  describe(`tabella: ${ACTS[act]}`, () => {
    for (const c of C)
      for (const a of A) {
        const e = expected(act, c, a);
        it(`${CRED[c]} × ${AVAIL[a]} → ${e.outcome}`, async () => {
          const t = await tenant(`${act}-${c}-${a}`);
          const p = await person(t, 'Paola Propone', 'security', { admin: true });
          const tg = await target(t, c, p);
          const second = await availability(t, a, p, tg);
          const ps = (await login(p.email))!;
          const r = act === 'promoteRole'
            ? await req('POST', `/users/${tg.id}/role`, { ...ps, body: { role: 'compliance', rationale: R } })
            : await req('POST', `/users/${tg.id}/admin`, { ...ps, body: { admin: true, rationale: R } });
          const [acc0] = await q(`select password_hash, credentials_handover_at from auth_accounts where user_id = $1`, [tg.id]);
          if (e.outcome === 'applica') {
            expect(r.status, r.raw).toBe(200);
            expect(r.body).toMatchObject({ status: 'applied', noSecondPerson: true });
            if (isDirty(c)) {
              expect(r.body.credentialHandover).toMatchObject({ reset: true, deliveredTo: 'none' });
              expect(acc0.password_hash).toBeNull();
              expect(await q(`select 1 from tasks where resolves_condition = $1 and status = 'open'`, [`credentials:${tg.id}`])).toHaveLength(1);
            } else {
              expect(r.body.credentialHandover).toBeNull();
              expect(acc0.password_hash).toBeTruthy();
            }
            return;
          }
          // in attesa: mai applicata, credenziali intatte
          expect(r.status, r.raw).toBe(202);
          expect(acc0.password_hash).toBeTruthy();
          expect((await q(`select role::text as role from users where id = $1`, [tg.id]))[0].role).toBe('procurement');
          const confirmers = (r.body.proposal.confirmers as { id: string }[]).map((x) => x.id);
          if (a !== 'F') {
            expect(confirmers).toEqual([]);
            expect(r.body.proposal.waitingFor?.reason, 'motivo in parole').toBeTruthy();
            if (a !== 'R' && a !== 'RX') expect(await q(`select 1 from notifications where tenant_id = $1 and urgent and title like 'Proposta senza chi possa confermarla%'`, [t]), 'avviso ai ruoli di governo').not.toHaveLength(0);
            // chi propone non conferma da sé
            expect((await req('POST', `/role-proposals/${r.body.proposal.id}/confirm`, { ...ps, body: {} })).status).toBe(403);
            return;
          }
          expect(confirmers).toEqual([second!.id]);
          const cf = await req('POST', `/role-proposals/${r.body.proposal.id}/confirm`, { ...(await login(second!.email))!, body: {} });
          expect(cf.status, cf.raw).toBe(200);
          const [acc] = await q(`select password_hash from auth_accounts where user_id = $1`, [tg.id]);
          if (isDirty(c)) {
            // giro 27 (T-235): collegamento a chi conferma, codice a chi propone; il collegamento da solo non apre nulla
            expect(cf.body.credentialHandover).toMatchObject({ reset: true, deliveredTo: 'confirmer', activationCode: { required: true, via: 'proposer', holderName: 'Paola Propone' } });
            expect(cf.body.credentialHandover.link).toBeTruthy();
            expect(JSON.stringify(cf.body)).not.toMatch(/[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}/);
            expect(acc.password_hash).toBeNull();
            const o = await q(`select ref from account_origins where user_id = $1 and origin_user_id = $2 and kind = 'link_delivered'`, [tg.id, second!.id]);
            expect(o.map((x: any) => String(x.ref).startsWith('handover:'))).toEqual([true]);
            const oc = await q(`select ref from account_origins where user_id = $1 and origin_user_id = $2 and kind = 'link_delivered'`, [tg.id, p.id]);
            expect(oc.map((x: any) => String(x.ref))).toEqual([`handover:${r.body.proposal.id}:code`]);
            const token = String(cf.body.credentialHandover.link).split('/').pop();
            const alone = await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Solo-Il-Collegamento-2026!' } });
            expect([alone.status, alone.body.error?.code]).toEqual([400, 'ACTIVATION_CODE_REQUIRED']);
            const code = await req('POST', `/role-proposals/${r.body.proposal.id}/activation-code`, { ...(await login(p.email))!, body: {} });
            expect(code.status, code.raw).toBe(200);
            expect((await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Collegamento-E-Codice-2026!', activationCode: code.body.code } })).status).toBe(204);
            expect((await q(`select credentials_source from auth_accounts where user_id = $1`, [tg.id]))[0].credentials_source).toBe('handover');
          } else {
            expect(cf.body.credentialHandover).toBeNull();
            expect(acc.password_hash).toBeTruthy();
          }
        }, 60_000);
      }
  });
}

/* ------------------------------------------------------------------ riattivazione */
describe(`tabella: ${ACTS.reactivate}`, () => {
  // giro 28 (T-237): riattivare chi governa o amministra è una proposta «enable» (202) con le regole di chi conferma
  for (const c of C) {
    for (const a of A) {
      const e = expected('reactivate', c, a);
      it(`${CRED[c]} · ${AVAIL[a]} → ${e.outcome}${isDirty(c) ? ', credenziali azzerate alla conferma' : ', credenziali invariate'}`, async () => {
        const t = await tenant(`reactivate-${c}-${a}`);
        const p = await person(t, 'Paola Propone', 'security', { admin: true });
        const tg = await target(t, c, p, { admin: true, disabled: true });
        await q(`update users set active = false where id = $1`, [tg.id]);
        const second = await availability(t, a, p, tg);
        const r = await req('POST', `/users/${tg.id}/enable`, { ...(await login(p.email))!, body: {} });
        expect(r.status, r.raw).toBe(202);
        expect(r.body.proposal.kind).toBe('enable');
        expect((await q(`select disabled_at from auth_accounts where user_id = $1`, [tg.id]))[0].disabled_at, 'nulla prima della conferma').not.toBeNull();
        const confirmers = (r.body.proposal.confirmers as { id: string }[]).map((x) => x.id);
        if (a !== 'F') {
          expect(confirmers).toEqual([]);
          if (a === 'N') expect(r.body.proposal.releaseAt).toBeTruthy();
          else expect(r.body.proposal.releaseAt).toBeNull();
          return;
        }
        expect(confirmers).toEqual([second!.id]);
        const cf = await req('POST', `/role-proposals/${r.body.proposal.id}/confirm`, { ...(await login(second!.email))!, body: {} });
        expect(cf.status, cf.raw).toBe(200);
        const [acc] = await q(`select password_hash, disabled_at from auth_accounts where user_id = $1`, [tg.id]);
        expect(acc.disabled_at).toBeNull();
        if (isDirty(c)) expect(acc.password_hash).toBeNull();
        else expect(acc.password_hash).toBeTruthy();
      }, 60_000);
    }
  }
});

/* ------------------------------------------------------------------ creazione con ruolo di governo */
describe(`tabella: ${ACTS.createGovernance}`, () => {
  for (const a of A) {
    const e = expected('createGovernance', 'R', a);
    it(`${AVAIL[a]} → ${e.outcome}`, async () => {
      if (e.outcome === 'n/a') return void expect(a).toBe('LT');
      const t = await tenant(`createGov-${a}`);
      const p = await person(t, 'Paola Propone', 'security', { admin: true });
      const second = await availability(t, a, p, null);
      const ps = (await login(p.email))!;
      const r = await req('POST', '/users', { ...ps, body: { name: 'Nuova Compliance', email: `nuova.${seq}@matrice.example`, role: 'compliance' } });
      expect(r.status, r.raw).toBe(201);
      expect(r.body.link).toBeNull();
      const uid = r.body.user.id;
      if (e.outcome === 'applica') {
        expect(r.body.noSecondPerson).toBe(true);
        expect(r.body.proposal?.kind).toBe('invite');
        expect(r.body.proposal?.releaseAt).toBeTruthy();
        return;
      }
      expect(r.body.user.status).toBe('pending_confirmation');
      const confirmers = (r.body.proposal.confirmers as { id: string }[]).map((x) => x.id);
      if (a !== 'F') return void expect(confirmers).toEqual([]);
      expect(confirmers).toEqual([second!.id]);
      const cf = await req('POST', `/role-proposals/${r.body.proposal.id}/confirm`, { ...(await login(second!.email))!, body: {} });
      expect(cf.status, cf.raw).toBe(200);
      expect(cf.body).toMatchObject({ deliveredTo: 'confirmer' });
      // giro 28 (T-236): consegna a conoscenza divisa anche alla creazione — il collegamento da solo non basta
      expect(cf.body.credentialHandover).toMatchObject({ reset: false, deliveredTo: 'confirmer', activationCode: { required: true, via: 'proposer', holderName: 'Paola Propone' } });
      const tok = String(cf.body.link).split('/').pop()!;
      const alone = await req('POST', '/auth/password/reset', { body: { token: tok, newPassword: 'Chi-Conferma-Da-Solo-2026!' } });
      expect([alone.status, alone.body.error?.code]).toEqual([400, 'ACTIVATION_CODE_REQUIRED']);
      expect((await q(`select ref from account_origins where user_id = $1 and origin_user_id = $2 and kind = 'link_delivered'`, [uid, second!.id])).map((x: any) => x.ref)).toEqual([r.body.proposal.id]);
      expect(await q(`select 1 from account_origins where user_id = $1 and origin_user_id = $2 and kind = 'link_delivered' and ref = $3`, [uid, p.id, `handover:${r.body.proposal.id}:code`])).toHaveLength(1);
      const code = await req('POST', `/role-proposals/${r.body.proposal.id}/activation-code`, { ...ps, body: {} });
      expect(code.status, code.raw).toBe(200);
      expect((await req('POST', '/auth/password/reset', { body: { token: tok, newPassword: 'Due-Meta-Insieme-2026!', activationCode: code.body.code } })).status).toBe(204);
    }, 60_000);
  }
});

/* ------------------------------------------------------------------ creazione ordinaria, invito, reimpostazione */
describe('tabella: creazione con ruolo ordinario, invito, reimpostazione (nessuna conferma)', () => {
  it(`${ACTS.createOrdinary} → applica, collegamento a chi crea, origini create + invite`, async () => {
    const t = await tenant('createOrd');
    const p = await person(t, 'Paola Propone', 'security', { admin: true });
    const r = await req('POST', '/users', { ...(await login(p.email))!, body: { name: 'Ordinaria Nuova', email: `ord.${seq}@matrice.example`, role: 'procurement' } });
    expect(r.status, r.raw).toBe(201);
    expect(r.body).toMatchObject({ deliveredTo: 'inviter' });
    expect((await q(`select kind from account_origins where user_id = $1 and origin_user_id = $2 order by kind`, [r.body.user.id, p.id])).map((x: any) => x.kind)).toEqual(['create', 'invite']);
  });
  for (const act of ['invite', 'reset'] as const) {
    it(`${ACTS[act]} → applica, collegamento a chi lo chiede, origine ${act === 'invite' ? 'invite' : 'credential_reset'}`, async () => {
      const t = await tenant(act);
      const p = await person(t, 'Paola Propone', 'security', { admin: true });
      const x = await person(t, 'Oscar Ordinario', 'procurement', { password: act === 'reset' });
      const r = await req('POST', `/users/${x.id}/invite`, { ...(await login(p.email))!, body: {} });
      expect(r.status, r.raw).toBe(200);
      expect(r.body.purpose).toBe(act);
      expect(r.body.link).toBeTruthy();
      expect((await q(`select kind from account_origins where user_id = $1 and origin_user_id = $2`, [x.id, p.id])).map((y: any) => y.kind)).toEqual([act === 'invite' ? 'invite' : 'credential_reset']);
    });
  }
});

/* ------------------------------------------------------------------ consegna delle credenziali azzerate */
describe(`tabella: ${ACTS.handover}`, () => {
  for (const a of A) {
    const e = expected('handover', 'R', a);
    it(`chi chiede: ${AVAIL[a]} → ${e.outcome}`, async () => {
      const t = await tenant(`handover-${a}`);
      const p = await person(t, 'Paola Propone', 'security', { admin: true });
      const x = await person(t, 'Tina Toccata', 'procurement', { handover: true });
      await origin(t, x.id, p.id, 'create');
      await origin(t, x.id, p.id, 'invite');
      if (e.outcome === 'n/a' && (a === 'R' || a === 'RX')) return;
      const asker = a === 'N' ? p : (await availability(t, a, p, x, 'security', true))!;
      const s = await login(asker.email);
      if (e.outcome === 'n/a') return void expect(s, 'chi aspetta il collegamento non entra').toBeNull();
      const r = await req('POST', `/users/${x.id}/invite`, { ...s!, body: {} });
      if (e.outcome === 'rifiuta') return void expect([r.status, r.body.error?.code], r.raw).toEqual([409, 'HANDOVER_LINK_NOT_YOURS']);
      // giro 27 (T-235): anche la consegna è una richiesta in due persone; a chi la chiede nessun collegamento
      expect(r.status, r.raw).toBe(200);
      expect(r.body).toMatchObject({ status: 'pending_confirmation', link: null });
      expect(r.body.proposal?.kind).toBe('invite');
      expect(await q(`select 1 from auth_tokens where user_id = $1 and used_at is null and revoked_at is null`, [x.id])).toHaveLength(0);
    }, 60_000);
  }
});

/* ------------------------------------------------------------------ qualifica (chi decide; credenziali alla conferma) */
describe(`tabella: ${ACTS.qualifier}`, () => {
  for (const c of C)
    for (const a of A) {
      const e = expected('qualifier', c, a);
      it(`${CRED[c]} × ${AVAIL[a]} → ${e.outcome}`, async () => {
        const t = await tenant(`qual-${c}-${a}`);
        const p = await person(t, 'Carla Propone', 'caio');
        const tg = await target(t, c, p, { role: 'compliance' });
        const second = await availability(t, a, p, tg);
        const pick = await withTenant(appDb.db, t, (tx) => pickDecider(tx, t, { roles: ['board', 'caio'], parties: new Map([[p.id, 'ha proposto la designazione'], [tg.id, 'è la persona designata']]) }));
        if (a === 'F') expect(pick.userId).toBe(second!.id);
        else expect(pick.userId, `nessuno ammesso (${e.note})`).toBeNull();
        // alla conferma (punto unico dell'azzeramento chiamato dal gestore della qualifica)
        const h = await withTenant(appDb.db, t, (tx) => handOverCredentials(tx, { userId: second?.id ?? p.id, tenantId: t, role: 'board', name: 'Chi conferma' } as any, { id: tg.id, name: 'Tina Toccata' }, { proposerId: p.id, confirmerId: null, what: 'Designazione DPO' }));
        expect(h.reset).toBe(isDirty(c));
      }, 60_000);
    }
});

/* ------------------------------------------------------------------ completamento di «manca una persona ammessa» */
describe(`tabella: ${ACTS.deciderMissing}`, () => {
  for (const a of A) {
    const e = expected('deciderMissing', 'R', a);
    it(`CAIO disponibili: ${AVAIL[a]} → ${e.outcome}`, async () => {
      if (e.outcome === 'n/a') return;
      const t = await tenant(`missing-${a}`);
      const p = await person(t, 'Paola Parte', 'security');
      const m = await person(t, 'Mario Completa', 'access_admin', { admin: true });
      const caio = a === 'N' ? null : a === 'LT' ? await (async () => { const x = await person(t, 'Cesare Creatura', 'caio'); await origin(t, x.id, m.id, 'create'); return x; })() : await availability(t, a, p, null, 'caio');
      const [dec] = await q(
        `insert into tasks (tenant_id, kind, category, module, title, status, due_date, allowed_actions, gate, effects)
         values ($1, 'decision', 'module_change', 'registry', '[TEST] decisione della matrice', 'open', '2027-01-30', '["approve","reject"]', '[]', '[]') returning id`,
        [t],
      );
      const missingId = (await withTenant(appDb.db, t, (tx) =>
        openDeciderMissing(tx, t, { id: dec.id, title: '[TEST] decisione della matrice', category: 'module_change' }, { userId: null, mode: 'none', boardFallback: false, need: 'un CAIO', why: 'prova' }, { roles: ['caio'], parties: new Map([[p.id, 'chiede']]), what: 'Prova della matrice' }),
      ))!;
      expect((await q(`select assignee_id from tasks where id = $1`, [missingId]))[0].assignee_id).toBe(m.id);
      const r = await req('POST', `/tasks/${missingId}/complete`, { ...(await login(m.email))!, body: {} });
      expect(r.status, r.raw).toBe(200);
      const [d] = await q(`select assignee_id from tasks where id = $1`, [dec.id]);
      const again = await q(`select assignee_id from tasks where resolves_condition = $1 and status = 'open'`, [`decider:${dec.id}`]);
      if (e.outcome === 'applica') {
        expect(d.assignee_id).toBe(caio!.id);
        expect(again).toHaveLength(0);
      } else {
        expect(d.assignee_id).toBeNull();
        expect(again).toHaveLength(1);
        expect(again[0].assignee_id).not.toBe(m.id);
      }
    }, 60_000);
  }
});

/* ------------------------------------------------------------------ copertura della tabella */
describe('copertura', () => {
  it('ogni atto della tabella ha un blocco in questo file', () => {
    const covered: Act[] = ['promoteRole', 'adminFlag', 'reactivate', 'createGovernance', 'createOrdinary', 'invite', 'reset', 'handover', 'qualifier', 'deciderMissing'];
    // giro 27: gli atti nuovi (ritiri, disattivazione, secondo fattore, cambio e-mail) sono in giro27-matrix.test.ts
    const later: Act[] = ['demoteRole', 'revokeAdmin', 'disable', 'mfaReset', 'emailChange', 'inviteGovernance', 'disableUnactivated', 'completeHandoverTask', 'proposerGone', 'proposerDisablePending'];
    expect(new Set([...covered, ...later])).toEqual(new Set(Object.keys(ACTS)));
  });
});
