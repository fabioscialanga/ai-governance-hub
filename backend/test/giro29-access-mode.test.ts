/**
 * Giro 29 — «Governo rigoroso degli accessi» è un'opzione per organizzazione, SPENTA in partenza
 * (`test/power-matrix.ts`, `expectedOff` e `SWITCH`; tabella `docs/sicurezza/09-chi-da-potere-a-chi.md`).
 * - modalità spenta: ogni strada sugli accessi ha effetto immediato (200/201/204, niente proposte né codici);
 * - ciò che resta vietato in entrambe le modalità (proprio account, ultimo amministratore, ultimo CAIO, ruolo);
 * - le origini non limitano chi decide (spenta) e lo fanno di nuovo (accesa);
 * - cambio dell'opzione nei due versi (accendere subito; spegnere con la conferma di una seconda persona o dopo l'attesa;
 *   proposte in corso decadono) e difese del database;
 * - nessuna fuga fra organizzazioni; primi passi e perimetro.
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
import { pickDecider } from '../src/domain/policy.js';
import { ACTS, SWITCH, expectedOff, type Act } from './power-matrix.js';
import { addDays, setReferenceDate, today } from '../src/util/dates.js';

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
async function tenant(label: string, strict = false): Promise<string> {
  // senza indicare l'opzione: vale il predefinito del database (spenta)
  const [t] = strict
    ? await q(`insert into tenants (name, expected_ai_systems, strict_access_governance) values ($1, 3, true) returning id`, [`Modo 29 ${label} ${++seq}`])
    : await q(`insert into tenants (name, expected_ai_systems) values ($1, 3) returning id`, [`Modo 29 ${label} ${++seq}`]);
  return t.id;
}
type P = { id: string; email: string; name: string };
async function person(t: string, name: string, role: string, o: { admin?: boolean; handover?: boolean; disabled?: boolean; noPassword?: boolean } = {}): Promise<P> {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${seq}.${Math.random().toString(36).slice(2, 6)}@modo29.example`;
  const [u] = await q(`insert into users (tenant_id, name, email, role, active) values ($1, $2, $3, $4::user_role, $5) returning id`, [t, name, email, role, !o.disabled]);
  await q(
    `insert into auth_accounts (user_id, tenant_id, email_normalized, password_hash, password_changed_at, is_admin, credentials_handover_at, disabled_at)
     values ($1, $2, $3, $4, case when $4::text is null then null else now() end, $5, case when $6 then now() else null end, case when $7 then now() else null end)`,
    [u.id, t, email, o.handover || o.noPassword ? null : HASH, !!o.admin, !!o.handover, !!o.disabled],
  );
  return { id: u.id, email, name };
}
const origin = (t: string, user: string, from: string, kind: string) => q(`insert into account_origins (tenant_id, user_id, origin_user_id, kind) values ($1, $2, $3, $4)`, [t, user, from, kind]);
const strictOf = async (t: string) => (await q(`select strict_access_governance as s from tenants where id = $1`, [t]))[0].s as boolean;
const tokenOf = (link: string) => String(link).split('/').pop()!;

/** Giro 31 (R30-1 a): l'ora di nascita la scrive il database e non si cambia; per simulare 24 ore reali già passate la
 * retrodata il proprietario dello schema, sospendendo per un istante il trigger (cosa che `agh_app` non può fare). */
async function ageProposal(id: string, hours = 48) {
  const c = await admin.connect();
  try {
    await c.query('begin');
    await c.query('alter table access_mode_proposals disable trigger access_mode_proposals_once');
    await c.query(`update access_mode_proposals set created_at = created_at - make_interval(hours => $2) where id = $1`, [id, hours]);
    await c.query('alter table access_mode_proposals enable trigger access_mode_proposals_once');
    await c.query('commit');
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}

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

describe('tabella: ogni atto ha la sua cella nella modalità spenta', () => {
  it('copertura', () => {
    for (const act of Object.keys(ACTS) as Act[]) expect(expectedOff(act).outcome, act).toMatch(/applica|in attesa|rifiuta|n\/a/);
    expect(SWITCH.on.outcome).toBe('applica');
    expect(SWITCH.off.outcome).toBe('in attesa');
  });
  it('organizzazioni nuove: opzione spenta; le dimostrative del seme: accesa', async () => {
    expect(await strictOf(await tenant('predefinito'))).toBe(false);
    expect((await q(`select bool_and(strict_access_governance) as s from tenants where name in ('Alfa S.p.A.', 'Beta S.r.l.')`))[0].s).toBe(true);
  });
});

describe('modalità spenta: effetto immediato di ogni strada', () => {
  it(`${ACTS.createGovernance} → ${expectedOff('createGovernance').outcome} (201, collegamento a chi crea, senza codice; nomina registrata e avviso)`, async () => {
    const t = await tenant('crea');
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const other = await person(t, 'Olga Altra', 'security', { admin: true });
    const s = await login(a.email);
    const r = await req('POST', '/users', { ...s, body: { name: 'Carlo Caio', email: `carlo.caio.${seq}@modo29.example`, role: 'caio' } });
    expect(r.status, r.raw).toBe(201);
    expect(r.body).toMatchObject({ proposal: null, purpose: 'invite', deliveredTo: 'inviter', originWarning: null, user: { status: 'invited' } });
    expect(r.body.link).toMatch(/password\/imposta\//);
    const id = r.body.user.id;
    expect((await q(`select active, role::text as role from users where id = $1`, [id]))[0]).toEqual({ active: true, role: 'caio' });
    expect(await q(`select 1 from role_proposals where target_user_id = $1`, [id])).toHaveLength(0);
    expect((await q(`select via, waiting_until from role_appointments where user_id = $1`, [id]))).toEqual([{ via: 'direct', waiting_until: null }]);
    expect((await q(`select urgent from notifications where user_id = $1 and event = 'role.appointed'`, [other.id]))[0]?.urgent).toBe(true);
    expect((await q(`select summary from audit_events where action = 'role.appointed' and entity_id = $1`, [id]))[0].summary).toMatch(/effetto immediato/);
    // il collegamento da solo basta (nessun codice di attivazione)
    expect((await req('POST', '/auth/password/reset', { body: { token: tokenOf(r.body.link), newPassword: 'Pioggia-Verde-Lenta-8841!' } })).status).toBe(204);
  });

  it(`${ACTS.promoteRole} / ${ACTS.demoteRole} → applica (200), credenziali invariate anche se passate da altri`, async () => {
    const t = await tenant('ruolo');
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    await person(t, 'Cesare Caio', 'caio');
    const x = await person(t, 'Xeno Persona', 'procurement');
    await origin(t, x.id, a.id, 'create');
    await origin(t, x.id, a.id, 'invite');
    const s = await login(a.email);
    const up = await req('POST', `/users/${x.id}/role`, { ...s, body: { role: 'compliance', rationale: R } });
    expect(up.status, up.raw).toBe(200);
    expect(up.body).toMatchObject({ status: 'applied', direct: true, from: 'procurement', to: 'compliance', originWarning: null });
    expect((await q(`select password_hash is not null as p, credentials_handover_at from auth_accounts where user_id = $1`, [x.id]))[0]).toEqual({ p: true, credentials_handover_at: null });
    expect(await q(`select 1 from tasks where tenant_id = $1 and category = 'credentials_handover'`, [t])).toHaveLength(0);
    const down = await req('POST', `/users/${x.id}/role`, { ...(await login(a.email)), body: { role: 'procurement', rationale: R } });
    expect([down.status, down.body.status]).toEqual([200, 'applied']);
    expect((await q(`select via from role_appointments where user_id = $1 order by appointed_at`, [x.id])).map((r: any) => r.via)).toEqual(['direct', 'revocation']);
  });

  it(`${ACTS.adminFlag} / ${ACTS.revokeAdmin} → applica (200); resta sempre almeno un amministratore attivo`, async () => {
    const t = await tenant('flag');
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const x = await person(t, 'Xeno Persona', 'security');
    const s = await login(a.email);
    const g = await req('POST', `/users/${x.id}/admin`, { ...s, body: { admin: true, rationale: R } });
    expect([g.status, g.body.status], g.raw).toEqual([200, 'applied']);
    expect((await q(`select is_admin from auth_accounts where user_id = $1`, [x.id]))[0].is_admin).toBe(true);
    const r = await req('POST', `/users/${x.id}/admin`, { ...(await login(a.email)), body: { admin: false, rationale: R } });
    expect([r.status, r.body.status], r.raw).toEqual([200, 'applied']);
    // Ada è ora l'unica: un'altra amministratrice non può toglierle il flag (LAST_ADMIN), e lei non lo cambia a sé stessa
    const own = await req('POST', `/users/${a.id}/admin`, { ...(await login(a.email)), body: { admin: false, rationale: R } });
    expect([own.status, own.body.error?.code]).toEqual([409, 'CANNOT_CHANGE_OWN_ROLE']);
    const y = await person(t, 'Yara Seconda', 'security', { admin: true });
    await q(`update auth_accounts set is_admin = false where user_id = $1`, [y.id]).catch(() => undefined);
    const z = await person(t, 'Zeno Terzo', 'security', { admin: true });
    await q(`update users set active = false where id = $1`, [y.id]);
    // Zeno toglie il flag ad Ada: resta Zeno; poi nessuno può togliere il flag a Zeno (sarebbe l'ultimo)
    expect((await req('POST', `/users/${a.id}/admin`, { ...(await login(z.email)), body: { admin: false, rationale: R } })).status).toBe(200);
    const last = await req('POST', `/users/${z.id}/admin`, { ...(await login(a.email)), body: { admin: false, rationale: R } });
    expect(last.status).toBe(403); // Ada non è più amministratrice
  });

  it(`${ACTS.inviteGovernance} → applica (200, collegamento a chi chiede, senza codice); anche per chi aspettava una consegna`, async () => {
    const t = await tenant('invito');
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const l = await person(t, 'Laura Compliance', 'compliance');
    const w = await person(t, 'Walter Attesa', 'board', { handover: true });
    const s = await login(a.email);
    const r = await req('POST', `/users/${l.id}/invite`, { ...s, body: {} });
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toMatchObject({ purpose: 'reset' });
    expect(r.body.link).toMatch(/password\/imposta\//);
    expect(r.body.status).toBeUndefined();
    expect((await q(`select delivery, code_via from auth_tokens where user_id = $1 and used_at is null and revoked_at is null`, [l.id]))[0]).toMatchObject({ code_via: null });
    const h = await req('POST', `/users/${w.id}/invite`, { ...(await login(a.email)), body: {} });
    expect([h.status, !!h.body.link], h.raw).toEqual([200, true]);
    const wr = await req('POST', '/auth/password/reset', { body: { token: tokenOf(h.body.link), newPassword: 'Montagna-Blu-Quieta-5512!' } });
    expect(wr.status, wr.raw).toBe(204);
    expect((await q(`select credentials_handover_at from auth_accounts where user_id = $1`, [w.id]))[0].credentials_handover_at).toBeNull();
  });

  it(`${ACTS.mfaReset}, ${ACTS.disable}, ${ACTS.reactivate}, ${ACTS.disableUnactivated} → applica (204)`, async () => {
    const t = await tenant('accessi');
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const b = await person(t, 'Bruno Vertice', 'board');
    const n = await person(t, 'Nina Mai', 'auditor', { noPassword: true });
    await origin(t, n.id, a.id, 'create');
    await q(`update auth_accounts set mfa_secret_enc = 'x', mfa_enabled_at = now() where user_id = $1`, [b.id]);
    const m = await req('POST', `/users/${b.id}/mfa/reset`, { ...(await login(a.email)), body: {} });
    expect(m.status, m.raw).toBe(204);
    expect((await q(`select mfa_enabled_at from auth_accounts where user_id = $1`, [b.id]))[0].mfa_enabled_at).toBeNull();
    const d = await req('POST', `/users/${b.id}/disable`, { ...(await login(a.email)), body: { acknowledgeUncovered: true } });
    expect(d.status, d.raw).toBe(204);
    expect((await q(`select u.active, a.disabled_at is not null as off from users u join auth_accounts a on a.user_id = u.id where u.id = $1`, [b.id]))[0]).toEqual({ active: false, off: true });
    expect(await q(`select 1 from role_proposals where target_user_id = $1`, [b.id])).toHaveLength(0);
    // nessun tetto del T-238 (sei disattivazioni e riattivazioni di fila)
    for (let i = 0; i < 6; i++) {
      const s = await login(a.email);
      expect((await req('POST', `/users/${b.id}/enable`, { ...s, body: {} })).status).toBe(204);
      expect((await req('POST', `/users/${b.id}/disable`, { ...s, body: { acknowledgeUncovered: true } })).status).toBe(204);
    }
    const e = await req('POST', `/users/${b.id}/enable`, { ...(await login(a.email)), body: {} });
    expect(e.status, e.raw).toBe(204);
    expect((await q(`select active from users where id = $1`, [b.id]))[0].active).toBe(true);
    expect((await q(`select after->>'via' as via from audit_events where action = 'auth.user_enabled' and entity_id = $1 order by occurred_at desc limit 1`, [b.id]))[0].via).toBe('direct');
    expect((await req('POST', `/users/${n.id}/disable`, { ...(await login(a.email)), body: {} })).status).toBe(204);
  });

  it('chi era rimasto «in attesa di conferma» (proposta decaduta) si riattiva con un clic', async () => {
    const t = await tenant('attesa');
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const c = await person(t, 'Carla Ferma', 'caio', { disabled: false });
    await q(`update users set active = false where id = $1`, [c.id]);
    const e = await req('POST', `/users/${c.id}/enable`, { ...(await login(a.email)), body: {} });
    expect(e.status, e.raw).toBe(204);
    expect((await q(`select active from users where id = $1`, [c.id]))[0].active).toBe(true);
  });
});

describe('restano vietati in entrambe le modalità', () => {
  for (const strict of [false, true]) {
    it(`${strict ? 'accesa' : 'spenta'}: proprio account, persone non amministratrici, ultimo CAIO`, async () => {
      const t = await tenant(`vietati-${strict}`, strict);
      const a = await person(t, 'Ada Amministra', 'caio', { admin: true });
      const o = await person(t, 'Omar Ordinario', 'procurement');
      const s = await login(a.email);
      expect((await req('POST', `/users/${a.id}/role`, { ...s, body: { role: 'board', rationale: R } })).body.error?.code).toBe('CANNOT_CHANGE_OWN_ROLE');
      expect((await req('POST', `/users/${a.id}/admin`, { ...s, body: { admin: false, rationale: R } })).body.error?.code).toBe('CANNOT_CHANGE_OWN_ROLE');
      expect((await req('POST', `/users/${a.id}/mfa/reset`, { ...s, body: {} })).body.error?.code).toBe('CANNOT_RESET_SELF');
      expect((await req('POST', `/users/${a.id}/disable`, { ...s, body: {} })).body.error?.code).toBe('CANNOT_DISABLE_SELF');
      expect((await req('POST', `/users/${a.id}/invite`, { ...s, body: {} })).body.error?.code).toBe('CANNOT_INVITE_SELF');
      const os = await login(o.email);
      expect((await req('POST', '/users', { ...os, body: { name: 'Nessuno Mai', email: `nessuno.${seq}@modo29.example`, role: 'caio' } })).status).toBe(403);
      expect((await req('PUT', '/access-governance', { ...os, body: { strict: !strict } })).status).toBe(403);
      // l'unico CAIO non si toglie: Bea (amministratrice) prova a portare Ada a un altro ruolo
      const b = await person(t, 'Bea Seconda', 'security', { admin: true });
      const x = await req('POST', `/users/${a.id}/role`, { ...(await login(b.email)), body: { role: 'procurement', rationale: R } });
      expect(x.status, x.raw).toBe(409);
    });
  }
});

describe('le origini non limitano chi decide con l’opzione spenta, e tornano a farlo con l’opzione accesa', () => {
  it('Paola ha creato Carlo (CAIO): spenta → Carlo decide sulle richieste di Paola; accesa → no', async () => {
    const t = await tenant('origini');
    const p = await person(t, 'Paola Chiede', 'compliance', { admin: true });
    const c = await person(t, 'Carlo Caio', 'caio');
    await origin(t, c.id, p.id, 'create');
    const parties = new Map<string, string>([[p.id, 'chiede la decisione']]);
    const off = await withTenant(appDb.db, t, (tx) => pickDecider(tx as any, t, { roles: ['caio'], parties }));
    expect(off.userId).toBe(c.id);
    await q(`update tenants set strict_access_governance = true where id = $1`, [t]);
    const on = await withTenant(appDb.db, t, (tx) => pickDecider(tx as any, t, { roles: ['caio'], parties }));
    expect(on.userId).not.toBe(c.id);
  });
});

describe('cambiare l’opzione', () => {
  it('accendere: un amministratore, subito (200), nel registro; /me e GET /access-governance lo dicono', async () => {
    const t = await tenant('accendi');
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const b = await person(t, 'Bruno Vertice', 'board');
    const s = await login(a.email);
    expect((await req('GET', '/me', s)).body.strictAccessGovernance).toBe(false);
    const r = await req('PUT', '/access-governance', { ...s, body: { strict: true } });
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toMatchObject({ status: 'applied', strictAccessGovernance: true, changedByName: 'Ada Amministra' });
    expect(await strictOf(t)).toBe(true);
    expect((await req('GET', '/me', s)).body.strictAccessGovernance).toBe(true);
    expect((await q(`select count(*)::int as n from audit_events where tenant_id = $1 and action = 'access.strict_enabled'`, [t]))[0].n).toBe(1);
    expect((await q(`select 1 from notifications where user_id = $1 and event = 'access.strict_enabled'`, [b.id]))).toHaveLength(1);
    // il vertice legge lo stato ma non lo cambia
    const bs = await login(b.email);
    expect((await req('GET', '/access-governance', bs)).body.strictAccessGovernance).toBe(true);
    expect((await req('PUT', '/access-governance', { ...bs, body: { strict: false } })).status).toBe(403);
    // ripetere non cambia nulla
    expect((await req('PUT', '/access-governance', { ...s, body: { strict: true } })).body.status).toBe('unchanged');
    // ora una creazione con ruolo di governo torna una proposta
    const c = await req('POST', '/users', { ...(await login(a.email)), body: { name: 'Carla Proposta', email: `carla.p.${seq}@modo29.example`, role: 'caio' } });
    expect([c.status, c.body.user?.status]).toEqual([201, 'pending_confirmation']);
  });

  it('spegnere: proposta (202) che conferma una seconda persona libera; chi propone non conferma; le proposte in corso decadono', async () => {
    const t = await tenant('spegni', true);
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const f = await person(t, 'Franca Libera', 'board');
    const s = await login(a.email);
    // una proposta sugli accessi in corso
    const pend = await req('POST', '/users', { ...s, body: { name: 'Pino Pendente', email: `pino.${seq}@modo29.example`, role: 'compliance' } });
    expect(pend.body.proposal?.status).toBe('pending');
    const r = await req('PUT', '/access-governance', { ...(await login(a.email)), body: { strict: false, rationale: 'Organizzazione piccola: basta un amministratore' } });
    expect(r.status, r.raw).toBe(202);
    expect(r.body.proposal).toMatchObject({ kind: 'strict_off', status: 'pending', confirmers: [{ id: f.id, name: 'Franca Libera' }] });
    expect(await strictOf(t)).toBe(true);
    const self = await req('POST', `/access-governance/proposals/${r.body.proposal.id}/confirm`, { ...(await login(a.email)), body: {} });
    expect(self.status).toBe(403);
    // il database rifiuta lo spegnimento senza una proposta confermata (anche con le credenziali dell'applicazione)
    await expect(withTenant(appDb.db, t, (tx) => tx.execute(sql`select agh_set_strict_access(false, ${a.id}::uuid, ${r.body.proposal.id}::uuid)`))).rejects.toThrow();
    const fs = await login(f.email);
    const st = await req('GET', '/access-governance', fs);
    expect(st.body.pendingOff).toMatchObject({ canConfirm: true, canCancel: false });
    const c = await req('POST', `/access-governance/proposals/${r.body.proposal.id}/confirm`, { ...fs, body: {} });
    expect(c.status, c.raw).toBe(200);
    expect(c.body).toMatchObject({ strictAccessGovernance: false, proposalsLapsed: 1, proposal: { status: 'confirmed' } });
    expect(await strictOf(t)).toBe(false);
    expect((await q(`select status, decision_rationale from role_proposals where id = $1`, [pend.body.proposal.id]))[0]).toEqual({ status: 'cancelled', decision_rationale: 'Decaduta: governo rigoroso degli accessi spento' });
    expect((await q(`select count(*)::int as n from audit_events where tenant_id = $1 and action = 'access.strict_disabled'`, [t]))[0].n).toBe(1);
    // la stessa proposta non si riusa per spegnere di nuovo dopo una riaccensione
    await req('PUT', '/access-governance', { ...(await login(a.email)), body: { strict: true } });
    await expect(withTenant(appDb.db, t, (tx) => tx.execute(sql`select agh_set_strict_access(false, ${a.id}::uuid, ${r.body.proposal.id}::uuid)`))).rejects.toThrow();
  });

  it('spegnere senza nessuno che possa confermare: attesa di 72 ore, poi la applica chi l’ha proposta; respinta e annullata', async () => {
    const t = await tenant('attesa72', true);
    const a = await person(t, 'Ada Sola', 'access_admin', { admin: true });
    const r = await req('PUT', '/access-governance', { ...(await login(a.email)), body: { strict: false } });
    expect(r.status, r.raw).toBe(202);
    expect(r.body.proposal.confirmers).toEqual([]);
    expect(r.body.proposal.releaseAt).toBeTruthy();
    const early = await req('POST', `/access-governance/proposals/${r.body.proposal.id}/confirm`, { ...(await login(a.email)), body: {} });
    expect([early.status, early.body.error?.code]).toEqual([403, 'ROLE_RELEASE_NOT_YET']);
    // giro 30: l'attesa la ricontrolla anche il database con il suo orologio (test/giro30-access-mode-db.test.ts); qui
    // l'orologio di riferimento dei test (30/11/2026) resta indietro rispetto a quello del database, che è già oltre
    // giro 31 (R30-1 a): vale anche l'ora di nascita scritta dal database (più 24 ore), che qui si fa invecchiare
    await ageProposal(r.body.proposal.id);
    const ref = today();
    setReferenceDate(addDays(ref, 4));
    try {
      const rel = await req('POST', `/access-governance/proposals/${r.body.proposal.id}/confirm`, { ...(await login(a.email)), body: {} });
      expect(rel.status, rel.raw).toBe(200);
      expect(rel.body).toMatchObject({ strictAccessGovernance: false, proposal: { status: 'released' } });
    } finally {
      setReferenceDate(ref);
    }
    // annullata da chi l'ha fatta; respinta dalla seconda persona
    await req('PUT', '/access-governance', { ...(await login(a.email)), body: { strict: true } });
    const p2 = await req('PUT', '/access-governance', { ...(await login(a.email)), body: { strict: false } });
    expect((await req('POST', `/access-governance/proposals/${p2.body.proposal.id}/cancel`, { ...(await login(a.email)), body: {} })).body.proposal.status).toBe('cancelled');
    const f = await person(t, 'Franca Libera', 'board');
    const p3 = await req('PUT', '/access-governance', { ...(await login(a.email)), body: { strict: false } });
    expect(p3.body.proposal.confirmers.map((c: any) => c.id)).toEqual([f.id]);
    const rj = await req('POST', `/access-governance/proposals/${p3.body.proposal.id}/reject`, { ...(await login(f.email)), body: { rationale: 'Resta acceso' } });
    expect(rj.body.proposal.status).toBe('rejected');
    expect(await strictOf(t)).toBe(true);
  });

  it('il database accetta la nomina «diretta» solo con l’opzione spenta', async () => {
    const t = await tenant('db', true);
    const x = await person(t, 'Xeno Persona', 'procurement');
    const call = () => withTenant(appDb.db, t, (tx) => tx.execute(sql`select agh_record_appointment(${x.id}::uuid, 'caio', 'procurement', false, false, array[${x.id}::uuid], now(), null, 'direct', null)`));
    await expect(call()).rejects.toThrow();
    await q(`update tenants set strict_access_governance = false where id = $1`, [t]);
    await expect(call()).resolves.toBeTruthy();
  });
});

describe('nessuna fuga fra organizzazioni', () => {
  it('l’opzione e le proposte di un’organizzazione non si vedono né si toccano da un’altra', async () => {
    const t1 = await tenant('iso-1', true);
    const t2 = await tenant('iso-2', true);
    const a1 = await person(t1, 'Ada Uno', 'access_admin', { admin: true });
    await person(t1, 'Franca Uno', 'board');
    const a2 = await person(t2, 'Ada Due', 'access_admin', { admin: true });
    const f2 = await person(t2, 'Franca Due', 'board');
    const p = await req('PUT', '/access-governance', { ...(await login(a1.email)), body: { strict: false } });
    expect(p.status).toBe(202);
    const s2 = await login(f2.email);
    expect((await req('GET', '/access-governance', s2)).body.pendingOff).toBeNull();
    expect((await req('POST', `/access-governance/proposals/${p.body.proposal.id}/confirm`, { ...s2, body: {} })).status).toBe(404);
    expect((await req('POST', `/access-governance/proposals/${p.body.proposal.id}/reject`, { ...s2, body: {} })).status).toBe(404);
    // spegnere/accendere in t2 non tocca t1
    await q(`update tenants set strict_access_governance = false where id = $1`, [t2]);
    expect((await req('PUT', '/access-governance', { ...(await login(a2.email)), body: { strict: true } })).status).toBe(200);
    expect(await strictOf(t1)).toBe(true);
    // con l'opzione spenta in t2, un amministratore di t2 non tocca le persone di t1
    await q(`update tenants set strict_access_governance = false where id = $1`, [t2]);
    expect((await req('POST', `/users/${a1.id}/disable`, { ...(await login(a2.email)), body: {} })).status).toBe(404);
  });
});

describe('primi passi e perimetro', () => {
  it('GET /onboarding: una sola risposta; la leggono amministratori, CAIO e vertice', async () => {
    const t = await tenant('primi');
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const o = await person(t, 'Omar Ordinario', 'procurement');
    const r = await req('GET', '/onboarding', await login(a.email));
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toMatchObject({ strictAccessGovernance: false, governance: { caio: 0, board: 0, compliance: 0, auditor: 0, accessAdmins: 1 }, systems: { total: 0 }, dpo: null, perimeter: { expectedAiSystems: 3 } });
    expect(r.body.nextStep).toMatch(/CAIO/);
    expect((await req('GET', '/onboarding', await login(o.email))).status).toBe(403);
  });
  it('PATCH /organization: il CAIO cambia il perimetro con motivazione, nel registro; l’amministratore degli accessi no', async () => {
    const t = await tenant('perimetro');
    const a = await person(t, 'Ada Amministra', 'access_admin', { admin: true });
    const c = await person(t, 'Cesare Caio', 'caio');
    const b = await person(t, 'Bruno Vertice', 'board');
    expect((await req('PATCH', '/organization', { ...(await login(a.email)), body: { expectedAiSystems: 9, rationale: R } })).status).toBe(403);
    const r = await req('PATCH', '/organization', { ...(await login(c.email)), body: { expectedAiSystems: 9, rationale: R } });
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toEqual({ expectedAiSystems: 9, previous: 3, changed: true });
    expect((await q(`select expected_ai_systems as n from tenants where id = $1`, [t]))[0].n).toBe(9);
    expect((await q(`select before, after from audit_events where tenant_id = $1 and action = 'tenant.perimeter_changed'`, [t]))[0]).toEqual({ before: { expectedAiSystems: 3 }, after: { expectedAiSystems: 9 } });
    expect(await q(`select 1 from notifications where user_id = $1 and event = 'tenant.perimeter_changed'`, [b.id])).toHaveLength(1);
    expect((await req('PATCH', '/organization', { ...(await login(c.email)), body: { expectedAiSystems: 0, rationale: R } })).status).toBe(400);
  });
});
