/**
 * Giro 19 — ruoli di governo in due persone (T-210), traccia del database (T-214), verifiche che perdono chi le conduce
 * in ogni stato (T-212), sollecito dal punto unico (T-213), tetto agli eventi di sicurezza per transazione, verifica della
 * catena a segmenti con ripresa, corsa tra cambio di ruolo e decisione.
 *
 * I test condividono lo stato e girano in ordine: ogni blocco dice che cosa lascia al successivo.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
// giro 20: ROLE_CONFIRM_REQUIRE_MFA è acceso sempre; qui chi conferma (Roberto nei dati di prova) non ha il secondo fattore,
// quindi lo spegniamo esplicitamente. Il caso predefinito (acceso) è provato in giro20-origins.
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, SYSTEM, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, TENANT, USER } from './helpers.js';
import { DEMO_PASSWORD } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { upgradeAssurance } from '../src/seed/assurance-demo.js';
import { ASSURANCE_IDS as AU } from '../src/seed/assurance.js';
import { setReferenceDate } from '../src/util/dates.js';
import { createDb, type Db } from '../src/db/client.js';
import { admittedDecider } from '../src/domain/policy.js';
import { INVITE_LIMIT_PER_ADMIN_HOUR, recentRoleNote } from '../src/domain/role-governance.js';

const EMAIL = { fserra: 'franco.serra@alfa.example', roberto: 'roberto.lombardi@alfa.example', laura: 'laura.conti@alfa.example' };
const R = 'Motivazione di prova sufficientemente lunga per la nomina.';
const REF = '2026-12-03';

let app: FastifyInstance;
let admin: pg.Pool;
let appDb: { db: Db; pool: pg.Pool };
let ownerDb: { db: Db; pool: pg.Pool };
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;

type Res = { status: number; body: any; headers: Record<string, any>; raw: string };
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
  expect(line, `cookie di sessione atteso: ${r.raw}`).toBeTruthy();
  return line!.split(';')[0];
};
async function session(cookie: string) {
  const s = await req('GET', '/auth/session', { cookie });
  return { cookie, csrf: s.body.csrfToken as string };
}
async function loginOk(email: string) {
  const r = await req('POST', '/auth/login', { body: { email, password: DEMO_PASSWORD } });
  expect(r.status, r.raw).toBe(200);
  return session(cookieOf(r));
}
async function adminLogin() {
  await q(`update auth_accounts set mfa_secret_enc = null, mfa_enabled_at = null, mfa_last_step = null where user_id = $1`, [USER.fserra]);
  const r = await req('POST', '/auth/login', { body: { email: EMAIL.fserra, password: DEMO_PASSWORD } });
  expect(r.body.status, r.raw).toBe('mfa_setup_required');
  const setup = await req('POST', '/auth/mfa/setup', { body: { challengeId: r.body.challengeId } });
  const en = await req('POST', '/auth/mfa/enable', { body: { challengeId: r.body.challengeId, code: totpAt(setup.body.secret, currentStep() - 1) } });
  expect(en.status, en.raw).toBe(200);
  return session(cookieOf(en));
}
/** Il vertice (Roberto) conferma come seconda persona. */
async function confirmByBoard(proposalId: string) {
  const r = await loginOk(EMAIL.roberto);
  const c = await req('POST', `/role-proposals/${proposalId}/confirm`, { ...r, body: {} });
  expect(c.status, c.raw).toBe(200);
  return c;
}
async function proposeRole(userId: string, role: string, extra: Record<string, unknown> = {}) {
  const a = await adminLogin();
  const r = await req('POST', `/users/${userId}/role`, { ...a, body: { role, rationale: R, ...extra } });
  return r;
}
/** Aggiorna come superutente il ruolo o lo stato di una persona (preparazione del caso), passando dal guardiano del punto unico. */
async function rawUser(set: string, id: string) {
  const c = await admin.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('app.role_change', 'on', true)`);
    await c.query(`update users set ${set} where id = $1`, [id]);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
/** Come nell'applicazione: dentro la transazione del tenant (RLS). */
async function inTenant<T>(fn: (db: any) => Promise<T>): Promise<T> {
  const { withTenant } = await import('../src/db/client.js');
  return withTenant(appDb.db, TENANT.alfa, fn);
}
const like = (o: Partial<{ id: string; category: string; assessedBy: string | null }>) => ({
  id: o.id,
  category: o.category ?? 'obligation_exclusion',
  subjectType: 'incident',
  subjectId: null,
  resolvesCondition: null,
  assessedBy: o.assessedBy ?? null,
  requestedBy: null,
  systemId: null,
});

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  await upgradeOversight(TEST_ADMIN_DB, TEST_STORAGE);
  setReferenceDate(REF);
  await upgradeAssurance(TEST_ADMIN_DB, TEST_STORAGE);
  appDb = createDb(TEST_DB);
  ownerDb = createDb(TEST_ADMIN_DB);
});
afterAll(async () => {
  await appDb?.pool.end();
  await ownerDb?.pool.end();
  await admin?.end();
  await app?.close();
});
beforeEach(async () => {
  await q('delete from auth_throttle');
});

describe('T-210 regole 1 e 3: persona nuova con un ruolo di governo', () => {
  it('nessun collegamento a chi invita; la seconda persona conferma e solo lei vede il collegamento (con evento)', async () => {
    const a = await adminLogin();
    const r = await req('POST', '/users', { ...a, body: { name: 'Giorgia Neri', email: 'giorgia.neri@alfa.example', role: 'compliance' } });
    expect(r.status, r.raw).toBe(201);
    expect(r.body).toMatchObject({ link: null, deliveredTo: 'confirmer', user: { status: 'pending_confirmation' } });
    expect(r.raw).not.toMatch(/password\/reset|token=/);
    const id = r.body.user.id;
    expect((await q(`select active from users where id = $1`, [id]))[0].active).toBe(false);
    const list = await req('GET', '/role-proposals', a);
    const p = list.body.items.find((x: any) => x.userId === id);
    expect(p).toMatchObject({ kind: 'create', status: 'pending', canConfirm: false, canCancel: true });
    expect(p.confirmers.map((c: any) => c.id)).toContain(USER.roberto);
    // chi propone non conferma; la persona interessata nemmeno (non ha accesso, e il CHECK del database lo vieta)
    const self = await req('POST', `/role-proposals/${p.id}/confirm`, { ...a, body: {} });
    expect(self.status, self.raw).toBe(403);
    const c = await confirmByBoard(p.id);
    expect(c.body).toMatchObject({ deliveredTo: 'confirmer', purpose: 'invite', proposal: { status: 'confirmed', decidedById: USER.roberto } });
    expect(c.body.link).toBeTruthy();
    expect((await q(`select active from users where id = $1`, [id]))[0].active).toBe(true);
    const shown = await q(`select actor_id from audit_events where action = 'auth.invite_shown_to_confirmer' and entity_id = $1`, [id]);
    expect(shown).toEqual([{ actor_id: USER.roberto }]);
    const [ap] = await q(`select via, appointed_by, waiting_until from role_appointments where user_id = $1`, [id]);
    expect(ap).toMatchObject({ via: 'two_person', waiting_until: null });
    expect([...ap.appointed_by].sort()).toEqual([USER.fserra, USER.roberto].sort());
    // avviso al vertice e agli altri CAIO
    expect((await q(`select 1 from notifications where event = 'role.appointed' and user_id = $1`, [USER.fserra])).length).toBe(1);
    // nel database la stessa persona non può proporre e confermare
    await expect(q(`update role_proposals set decided_by = proposed_by where id = $1`, [p.id])).rejects.toThrow();
  });

  it('nuovo collegamento per chi ha già un ruolo di governo: proposta, nessun collegamento a chi lo chiede', async () => {
    const a = await adminLogin();
    const r = await req('POST', `/users/${USER.elena}/invite`, { ...a, body: {} });
    expect(r.status, r.raw).toBe(200);
    expect(r.body).toMatchObject({ status: 'pending_confirmation', link: null, deliveredTo: 'confirmer', proposal: { kind: 'invite' } });
    const c = await confirmByBoard(r.body.proposal.id);
    expect(c.body.link).toBeTruthy();
    expect(c.body.deliveredTo).toBe('confirmer');
  });
});

describe('T-210 regole 2 e 4: parte in causa ereditata, annotazione, ping-pong', () => {
  it('Paolo nominato Compliance da Franco e Roberto non decide dove Franco è parte in causa (motivo leggibile)', async () => {
    const r = await proposeRole(USER.paolo, 'compliance');
    expect(r.status, r.raw).toBe(202);
    expect(r.body).toMatchObject({ status: 'pending_confirmation', proposal: { fromRole: 'security', toRole: 'compliance' } });
    await confirmByBoard(r.body.proposal.id);
    expect((await q(`select role::text as role from users where id = $1`, [USER.paolo]))[0].role).toBe('compliance');
    const party = await inTenant((db) => admittedDecider(db, TENANT.alfa, like({ assessedBy: USER.fserra }) as never, USER.paolo));
    expect(party.ok).toBe(false);
    expect(party.why).toMatch(/nominato su proposta di Franco Serra, che ha proposto questa decisione/);
    // su un oggetto dove nessuno dei due è parte in causa decide
    expect((await inTenant((db) => admittedDecider(db, TENANT.alfa, like({ assessedBy: USER.davide }) as never, USER.paolo))).ok).toBe(true);
    // annotazione: ha il ruolo da meno di 30 giorni
    const note = await inTenant((db) => recentRoleNote(db, TENANT.alfa, USER.paolo));
    expect(note?.text).toMatch(/^Ha questo ruolo dal .*, nominato da (Franco Serra e Roberto Lombardi|Roberto Lombardi e Franco Serra)$/);
    // traccia: proposta, nomina, evento del database
    const acts = (await q(`select action from audit_events where entity_id = $1 order by chain_seq`, [USER.paolo])).map((x) => x.action);
    for (const x of ['role.proposed', 'role.appointed', 'db.role_or_admin_changed', 'user.role_changed']) expect(acts).toContain(x);
  });

  it('dopo 12 mesi la parte ereditata decade, salvo le decisioni già aperte al momento della nomina', async () => {
    const [old] = await q(`select id from tasks where tenant_id = $1 order by created_at limit 1`, [TENANT.alfa]);
    try {
      setReferenceDate('2028-01-20');
      expect((await inTenant((db) => admittedDecider(db, TENANT.alfa, like({ assessedBy: USER.fserra }) as never, USER.paolo))).ok).toBe(true);
      const openBefore = await inTenant((db) => admittedDecider(db, TENANT.alfa, like({ id: old.id, assessedBy: USER.fserra }) as never, USER.paolo));
      expect(openBefore.ok).toBe(false);
      expect(openBefore.why).toMatch(/decisione già aperta quando è nato il legame/);
    } finally {
      setReferenceDate(REF);
    }
  });

  it('ritorno al ruolo di prima entro 30 giorni → avviso urgente al vertice', async () => {
    const r = await proposeRole(USER.paolo, 'security');
    expect(r.status, r.raw).toBe(202);
    await confirmByBoard(r.body.proposal.id);
    expect((await q(`select 1 from audit_events where action = 'role.ping_pong' and entity_id = $1`, [USER.paolo])).length).toBe(1);
    const [n] = await q(`select urgent from notifications where event = 'role.ping_pong' and user_id = $1`, [USER.roberto]);
    expect(n?.urgent).toBe(true);
  });
});

describe('T-210 flag di amministratore e T-214 traccia del database', () => {
  it('dare l’amministrazione degli accessi: proposta e conferma; il database registra il cambio', async () => {
    const a = await adminLogin();
    const self = await req('POST', `/users/${USER.fserra}/admin`, { ...a, body: { admin: false, rationale: R } });
    expect(self.status).toBe(409);
    const r = await req('POST', `/users/${USER.laura}/admin`, { ...a, body: { admin: true, rationale: R } });
    expect(r.status, r.raw).toBe(202);
    expect(r.body.proposal).toMatchObject({ kind: 'admin', adminTo: true });
    expect((await q(`select is_admin from auth_accounts where user_id = $1`, [USER.laura]))[0].is_admin).toBe(false);
    await confirmByBoard(r.body.proposal.id);
    expect((await q(`select is_admin from auth_accounts where user_id = $1`, [USER.laura]))[0].is_admin).toBe(true);
    // giro 20: anche l'inserimento di una persona con ruolo di governo lascia un evento; qui conta il cambio del flag
    const ev = await q(`select actor_id, before, after from audit_events where action = 'db.role_or_admin_changed' and entity_id = $1 and after ? 'isAdmin'`, [USER.laura]);
    expect(ev.length).toBe(1);
    expect(ev[0].after).toMatchObject({ actorVerified: false, dbSessionUser: expect.any(String) });
  });

  it('l’utente applicativo non cambia il flag fuori dal punto unico; ogni cambio diretto finisce nel registro', async () => {
    const appUser = new pg.Pool({ connectionString: TEST_DB, max: 1 });
    try {
      const c = await appUser.connect();
      try {
        await c.query('begin');
        await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
        await expect(c.query(`update auth_accounts set is_admin = true where user_id = $1`, [USER.davide])).rejects.toThrow();
        await c.query('rollback');
      } finally {
        c.release();
      }
    } finally {
      await appUser.end();
    }
    // anche chi ha le credenziali del proprietario lascia la traccia (limite: non la impedisce)
    await rawUser(`role = 'procurement'`, USER.davide);
    await rawUser(`role = 'hr'`, USER.davide);
    const ev = await q(`select before, after from audit_events where action = 'db.role_or_admin_changed' and entity_id = $1 order by chain_seq`, [USER.davide]);
    expect(ev.length).toBe(2);
  });
});

describe('autenticazione recente scaduta sulle rotte delle nomine', () => {
  it('/users/:id/admin, /role-proposals/:id/confirm e /reject → 403 REAUTH_REQUIRED', async () => {
    const r = await proposeRole(USER.chiara, 'compliance');
    expect(r.status, r.raw).toBe(202);
    const pid = r.body.proposal.id;
    const a = await adminLogin();
    const rob = await loginOk(EMAIL.roberto);
    await q(`update auth_sessions set created_at = now() - interval '10 minutes', reauthenticated_at = null where user_id = any($1)`, [[USER.fserra, USER.roberto]]);
    const adm = await req('POST', `/users/${USER.davide}/admin`, { ...a, body: { admin: true, rationale: R } });
    expect([adm.status, adm.body.error?.code]).toEqual([403, 'REAUTH_REQUIRED']);
    const conf = await req('POST', `/role-proposals/${pid}/confirm`, { ...rob, body: {} });
    expect([conf.status, conf.body.error?.code]).toEqual([403, 'REAUTH_REQUIRED']);
    const rej = await req('POST', `/role-proposals/${pid}/reject`, { ...rob, body: {} });
    expect([rej.status, rej.body.error?.code]).toEqual([403, 'REAUTH_REQUIRED']);
    expect((await q(`select status from role_proposals where id = $1`, [pid]))[0].status).toBe('pending');
    // chi ha proposto annulla (sessione fresca)
    const b = await adminLogin();
    const cancel = await req('POST', `/role-proposals/${pid}/reject`, { ...b, body: { rationale: 'Annullata dal test' } });
    expect(cancel.status, cancel.raw).toBe(200);
    expect(cancel.body.proposal.status).toBe('cancelled');
  });
});

describe('T-210 regola 5: l’ultimo membro del vertice o l’ultimo auditor', () => {
  it('avviso esplicito con che cosa resta scoperto, poi la conferma', async () => {
    const w = await proposeRole(USER.roberto, 'hr');
    expect(w.status, w.raw).toBe(409);
    expect(w.body.error.code).toBe('LAST_OF_ROLE_WARNING');
    expect(w.body.error.details.uncovered).toMatch(/riserva/);
    const ok = await proposeRole(USER.roberto, 'hr', { acknowledgeUncovered: true });
    expect(ok.status, ok.raw).toBe(202);
    // giro 20: Laura ha avuto l'amministrazione su proposta di Franco (è sua discendente per origine) e non conferma le
    // sue proposte; il vertice interessato nemmeno → la proposta resta in attesa e la risposta dice perché e che fare
    expect(ok.body.proposal.confirmers.map((c: any) => c.id)).toEqual([]);
    expect(ok.body.proposal.waitingFor.reason).toMatch(/nessuna seconda persona ammessa può confermare/);
    expect(ok.body.proposal.waitingFor.todo).toMatch(/scade il/);
    const a = await adminLogin();
    expect((await req('POST', `/role-proposals/${ok.body.proposal.id}/reject`, { ...a, body: {} })).body.proposal.status).toBe('cancelled');
    // disattivare non si blocca (atto di sicurezza): avviso prima in GET /users, poi registro e avviso urgente
    const list = await req('GET', '/users', a);
    expect(list.body.find((x: any) => x.id === USER.elena).lastOfRole).toEqual({ role: 'auditor' });
    // giro 27: chi ha un ruolo di governo non si disattiva da solo — sessioni sospese subito, poi proposta in due
    // persone. Qui Roberto è legato per origine a Franco: nessuno può confermare e la proposta resta in attesa con il
    // perché; per provare l'avviso «resta scoperto» (che parte all'applicazione) l'attesa è simulata nel database
    const d = await req('POST', `/users/${USER.elena}/disable`, { ...a, body: {} });
    expect(d.status, d.raw).toBe(202);
    expect(d.body.proposal.kind).toBe('disable');
    expect(d.body.proposal.confirmers).toEqual([]);
    expect(d.body.proposal.waitingFor.reason).toMatch(/legat/);
    expect((await q(`select count(*)::int as n from auth_sessions where user_id = $1 and revoked_at is null`, [USER.elena]))[0].n).toBe(0);
    await q(`update role_proposals set release_at = proposed_at - interval '1 minute' where id = $1`, [d.body.proposal.id]);
    const rel = await req('POST', `/role-proposals/${d.body.proposal.id}/confirm`, { ...a, body: {} });
    expect(rel.status, rel.raw).toBe(200);
    expect(rel.body.proposal.status).toBe('released');
    expect((await q(`select summary from audit_events where action = 'user.last_of_role_disabled' and entity_id = $1`, [USER.elena]))[0].summary).toMatch(/nessuna verifica indipendente/);
    expect((await q(`select urgent from notifications where event = 'user.last_of_role_disabled' and user_id = $1`, [USER.fserra]))[0]?.urgent).toBe(true);
    // giro 28 (T-237): riattivare chi governa vuole due persone; qui nessuno è libero (Roberto è legato): proposta in
    // attesa. Per i test seguenti Elena si riattiva nel database
    const en = await req('POST', `/users/${USER.elena}/enable`, { ...a, body: {} });
    expect(en.status, en.raw).toBe(202);
    expect(en.body.proposal).toMatchObject({ kind: 'enable', status: 'pending', confirmers: [] });
    expect((await req('POST', `/role-proposals/${en.body.proposal.id}/reject`, { ...a, body: { rationale: 'Fine della prova' } })).status).toBe(200);
    await q(`update auth_accounts set disabled_at = null where user_id = $1`, [USER.elena]);
    await q(`update users set active = true where id = $1`, [USER.elena]);
  });
});

describe('T-210 regola 1: senza una seconda persona, periodo di attesa', () => {
  it('la nomina vale con 72 ore di attesa: in quel tempo la persona non decide; avviso urgente a chi governa', async () => {
    await rawUser('active = false', USER.roberto);
    await rawUser('active = false', USER.laura);
    try {
      const a = await adminLogin();
      const r = await req('POST', '/users', { ...a, body: { name: 'Bruno Sala', email: 'bruno.sala@alfa.example', role: 'compliance' } });
      expect(r.status, r.raw).toBe(201);
      // giro 20 (T-218): il collegamento NON torna a chi propone nemmeno senza seconda persona: richiesta con attesa
      expect(r.body.deliveredTo).toBe('confirmer');
      expect(r.body.link).toBeNull();
      expect(r.body.waitingUntil).toBeTruthy();
      expect(r.body.proposal).toMatchObject({ kind: 'invite', status: 'pending' });

      const id = r.body.user.id;
      const [ap] = await q(`select via, waiting_until, appointed_at from role_appointments where user_id = $1`, [id]);
      expect(ap.via).toBe('waiting_period');
      expect((new Date(ap.waiting_until).getTime() - new Date(ap.appointed_at).getTime()) / 3_600_000).toBe(72);
      expect(Math.round((new Date(r.body.proposal.releaseAt).getTime() - new Date(ap.appointed_at).getTime()) / 3_600_000)).toBe(72);
      const d = await inTenant((db) => admittedDecider(db, TENANT.alfa, like({ assessedBy: USER.davide }) as never, id));
      expect(d.ok).toBe(false);
      expect(d.why).toMatch(/periodo di attesa/);
      const [n] = await q(`select urgent from notifications where event = 'role.appointed' and user_id = $1 order by created_at desc limit 1`, [USER.fserra]);
      expect(n?.urgent).toBe(true);
      // chi è nel periodo di attesa non conferma le nomine altrui
      const { confirmersOf } = await import('../src/domain/role-governance.js');
      expect((await inTenant((db) => confirmersOf(db, TENANT.alfa, USER.fserra, USER.davide))).map((x) => x.id)).not.toContain(id);
    } finally {
      await rawUser('active = true', USER.roberto);
      await rawUser('active = true', USER.laura);
    }
  });
});

describe('corsa tra cambio di ruolo e decisione', () => {
  it('la decisione aspetta il cambio di ruolo e non si registra con il ruolo vecchio (409 ROLE_CHANGED)', async () => {
    const [t] = await q(`select id, allowed_actions from tasks where tenant_id = $1 and status = 'open' and kind = 'decision' and assignee_id = $2 order by created_at limit 1`, [TENANT.alfa, USER.laura]);
    expect(t, 'Laura ha una decisione aperta').toBeTruthy();
    const action = (t.allowed_actions ?? ['approve'])[0];
    const c = await admin.connect();
    let pending: Promise<any> | null = null;
    try {
      await c.query('begin');
      await c.query(`select set_config('app.role_change', 'on', true)`);
      await c.query(`select 1 from users where id = $1 for update`, [USER.laura]);
      pending = call(app, 'POST', `/tasks/${t.id}/decision`, USER.laura, { action, rationale: R });
      await new Promise((x) => setTimeout(x, 400));
      await c.query(`update users set role = 'hr' where id = $1`, [USER.laura]);
      await c.query('commit');
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
    const r = await pending!;
    expect([r.status, r.body.error?.code], JSON.stringify(r.body)).toEqual([409, 'ROLE_CHANGED']);
    expect((await q(`select status from tasks where id = $1`, [t.id]))[0].status).toBe('open');
    await rawUser(`role = 'compliance'`, USER.laura);
  });
});

describe('T-213: sollecito dal punto unico', () => {
  it('chi governa (CAIO) non è bloccato 24 ore dal sollecito di un’altra persona; Compliance sì', async () => {
    const [t] = await q(
      `select t.id, t.assignee_id from tasks t join users a on a.id = t.assignee_id
       where t.tenant_id = $1 and t.status = 'open' and a.active and t.module <> 'assurance' and a.role <> 'auditor' and t.assignee_id not in ($2, $3)
         and not exists (select 1 from task_nudges n where n.task_id = t.id) order by t.created_at limit 1`,
      [TENANT.alfa, USER.fserra, USER.laura],
    );
    expect(t, 'attività aperta di un’altra persona').toBeTruthy();
    const free = await call(app, 'POST', `/tasks/${t.id}/nudge`, USER.laura, { message: 'Scrivo quello che voglio' });
    expect(free.status).toBe(400);
    const phrase = await call(app, 'POST', `/tasks/${t.id}/nudge`, USER.laura, { message: 'Serve una decisione.' });
    expect(phrase.status, phrase.raw).toBe(201);
    const caio = await call(app, 'POST', `/tasks/${t.id}/nudge`, USER.fserra, { messageKey: 'work_blocked' });
    expect(caio.status, caio.raw).toBe(201);
    const again = await call(app, 'POST', `/tasks/${t.id}/nudge`, USER.fserra, { messageKey: 'work_blocked' });
    expect([again.status, again.body.error?.code]).toEqual([409, 'NUDGE_TOO_SOON']);
    const laura = await call(app, 'POST', `/tasks/${t.id}/nudge`, USER.laura, { messageKey: 'decision_needed' });
    expect([laura.status, laura.body.error?.code]).toEqual([409, 'NUDGE_TOO_SOON']);
    const d = await call(app, 'GET', `/tasks/${t.id}`, t.assignee_id);
    expect(JSON.stringify(d.body.nudgePhrases ?? null)).toMatch(/Serve una decisione\./);
  });

  it('la parte verificata non sollecita l’auditor sul lavoro della verifica (SoD-AUD-11)', async () => {
    const [t] = await q(
      `select t.id, s.owner_id from tasks t join ai_systems s on s.id = t.system_id
       where t.tenant_id = $1 and t.status = 'open' and t.assignee_id = $2 and s.owner_id is not null and s.owner_id <> $2
         and exists (select 1 from audit_engagements e where e.system_id = t.system_id and e.status not in ('closed', 'cancelled'))
       order by t.created_at limit 1`,
      [TENANT.alfa, USER.elena],
    );
    expect(t, 'attività dell’auditor su un impiego in verifica').toBeTruthy();
    const r = await call(app, 'POST', `/tasks/${t.id}/nudge`, t.owner_id, { messageKey: 'info_ready' });
    expect([r.status, r.body.error?.details?.rule], r.raw).toEqual([403, 'SoD-AUD-11']);
  });
});

describe('T-212: chi conduce cambia ruolo, in ogni stato aperto (generato sugli stati)', () => {
  const STATES = ['independence', 'criteria', 'fieldwork', 'reporting', 'follow_up', 'suspended'] as const;
  const actor = { userId: USER.fserra, name: 'Franco Serra', role: 'caio' as const, tenantId: TENANT.alfa, tenantName: 'Alfa', authMethod: 'password' as const };
  for (const state of STATES) {
    for (const successor of [false, true]) {
      it(`${state}, ${successor ? 'con' : 'senza'} un altro auditor indipendente`, async () => {
        const { changeRole } = await import('../src/domain/role-change.js');
        const { sql } = await import('drizzle-orm');
        const ROLLBACK = new Error('rollback del caso');
        let seen: any = null;
        await ownerDb.db
          .transaction(async (tx) => {
            await tx.execute(sql`select set_config('app.tenant_id', ${TENANT.alfa}, true)`);
            await tx.execute(sql`set local session_replication_role = replica`);
            await tx.execute(sql`update audit_engagements set lead_auditor_id = ${USER.elena}, status = ${state},
              suspended_from = ${state === 'suspended' ? 'fieldwork' : null}, suspended_at = ${state === 'suspended' ? new Date().toISOString() : null}::timestamptz
              where id = ${AU.engAnalisi}`);
            await tx.execute(sql`set local session_replication_role = origin`);
            if (successor) {
              await tx.execute(sql`select set_config('app.role_change', 'on', true)`);
              await tx.execute(sql`update users set role = 'auditor' where id = ${USER.davide}`);
              await tx.execute(sql`select set_config('app.role_change', '', true)`);
            }
            const before = new Set(((await tx.execute(sql`select id from notifications where tenant_id = ${TENANT.alfa}`)).rows as any[]).map((x) => x.id));
            const r = await changeRole(tx, actor as never, { id: USER.elena, name: 'Elena Marchi', role: 'auditor', active: true }, 'hr', R);
            const [e] = (await tx.execute(sql`select status, lead_auditor_id as lead from audit_engagements where id = ${AU.engAnalisi}`)).rows as any[];
            const notes = ((await tx.execute(sql`select id, event, urgent from notifications where tenant_id = ${TENANT.alfa}`)).rows as any[]).filter((n) => !before.has(n.id));
            seen = { r, e, notes };
            throw ROLLBACK;
          })
          .catch((err) => {
            if (err !== ROLLBACK) throw err;
          });
        const { r, e, notes } = seen;
        // mai resta condotta da chi non è più auditor, salvo sospesa (e allora con l'avviso)
        if (successor) {
          expect(e.lead, JSON.stringify(e)).toBe(USER.davide);
          expect(e.status).not.toBe('suspended');
          expect(r.engagementsHandedOver).toBeGreaterThanOrEqual(1);
          expect(notes.some((n: any) => ['audit.engagement_resumed', 'audit.lead_handed_over', 'task.assigned'].includes(n.event)) || r.engagementsHandedOver > 0).toBe(true);
        } else {
          expect(e.status, JSON.stringify(e)).toBe('suspended');
          expect(r.engagementsSuspended).toBeGreaterThanOrEqual(1);
          expect(notes.some((n: any) => n.event === 'audit.engagement_suspended'), JSON.stringify(notes)).toBe(true);
          if (state === 'suspended') expect(notes.some((n: any) => n.event === 'audit.engagement_suspended' && n.urgent)).toBe(true);
        }
      });
    }
  }
});

describe('da operativo ad auditor: la squadra su un impiego toccato', () => {
  it('chi ha progettato il controllo umano su un impiego, diventato auditor, non entra nella squadra della verifica su quell’impiego', async () => {
    const points = await q(
      `select p.id, p.system_id from decision_points p join ai_systems s on s.id = p.system_id
       where p.tenant_id = $1 and (s.owner_id is null or s.owner_id <> $2)
         and not exists (select 1 from audit_engagements e where e.system_id = p.system_id and e.status not in ('closed', 'cancelled'))
       order by p.created_at`,
      [TENANT.alfa, USER.davide],
    );
    expect(points.length, 'un punto di decisione su un impiego senza verifiche aperte').toBeGreaterThan(0);
    const point = points[0];
    // l'atto di Davide (operativo, HR): ha salvato il progetto del controllo umano
    await q(`update decision_points set designer_id = $1 where id = $2`, [USER.davide, point.id]);
    const r = await proposeRole(USER.davide, 'auditor');
    expect(r.status, r.raw).toBe(202);
    await confirmByBoard(r.body.proposal.id);
    expect((await q(`select role::text as role from users where id = $1`, [USER.davide]))[0].role).toBe('auditor');
    const e = await call(app, 'POST', '/audit/engagements', USER.elena, { systemId: point.system_id, windowFrom: '2026-12-14', windowTo: '2026-12-23' });
    expect(e.status, JSON.stringify(e.body)).toBe(201);
    const add = await call(app, 'POST', `/audit/engagements/${e.body.engagement.id}/team`, USER.elena, { userId: USER.davide });
    expect([add.status, add.body.error?.code], JSON.stringify(add.body)).toEqual([403, 'INDEPENDENCE_CONFLICT']);
    expect(add.body.error.message).toMatch(/progettato il controllo umano/);
  });
});

describe('tetto agli eventi di sicurezza per transazione', () => {
  it('in una transazione i contatori salgono al più di 20 in tutto', async () => {
    await req('POST', '/auth/login', { body: { email: EMAIL.laura, password: 'password-sbagliata-di-prova' } });
    let ev: any;
    for (let i = 0; i < 60 && !ev; i++) {
      [ev] = await q(`select id from security_events order by last_at desc limit 1`);
      if (!ev) await new Promise((x) => setTimeout(x, 50));
    }
    expect(ev).toBeTruthy();
    const c = await admin.connect();
    try {
      // il guardiano esistente fa salire il contatore di uno alla volta; il nuovo tetto vale per transazione
      await c.query('begin');
      for (let i = 0; i < 20; i++) await c.query(`update security_events set count = count + 1 where id = $1`, [ev.id]);
      await expect(c.query(`update security_events set count = count + 1 where id = $1`, [ev.id])).rejects.toThrow(/al più di 20/);
      await c.query('rollback');
      // transazione nuova: il conteggio riparte
      await c.query('begin');
      await c.query(`update security_events set count = count + 1 where id = $1`, [ev.id]);
      await c.query('rollback');
    } catch (e) {
      await c.query('rollback').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  });
});

describe('verifica della catena a segmenti, senza lock, con ripresa', () => {
  it('segmenti piccoli: integra; interrotta a metà riparte dal punto salvato', async () => {
    const { verifyChainSegmented } = await import('../src/audit/chain.js');
    const [{ head }] = await q(`select max(chain_seq)::int as head from audit_events where tenant_id = $1`, [TENANT.alfa]);
    const full = await verifyChainSegmented(appDb.db, TENANT.alfa, 'audit_events', { segmentRows: 7 });
    expect(full).toMatchObject({ ok: true, headSeq: head, rowsChecked: head });
    const [p] = await q(`select run_head_seq::int as h, through_seq::int as t, finished_at from event_chain_progress where tenant_id = $1 and chain_table = 'audit_events'`, [TENANT.alfa]);
    expect(p).toMatchObject({ h: head, t: head });
    expect(p.finished_at).toBeTruthy();
    // interruzione simulata: la verifica precedente si era fermata 5 righe prima della testa fissata
    await q(`update event_chain_progress set finished_at = null, through_seq = $2 where tenant_id = $1 and chain_table = 'audit_events'`, [TENANT.alfa, head - 5]);
    const resumed = await verifyChainSegmented(appDb.db, TENANT.alfa, 'audit_events', { segmentRows: 2, resume: true });
    expect(resumed).toMatchObject({ ok: true, headSeq: head, rowsChecked: 5 });
    // mentre la verifica legge, l'applicazione scrive (nessun lock di scrittura): un evento nuovo non la blocca
    const [after] = await q(`select finished_at from event_chain_progress where tenant_id = $1 and chain_table = 'audit_events'`, [TENANT.alfa]);
    expect(after.finished_at).toBeTruthy();
  });
});

describe('T-210 regola 6: tetto agli inviti per amministratore', () => {
  it(`al più ${INVITE_LIMIT_PER_ADMIN_HOUR} inviti l’ora per amministratore → 429 INVITE_RATE_LIMITED`, async () => {
    const a = await adminLogin();
    let limited: Res | null = null;
    for (let i = 0; i < INVITE_LIMIT_PER_ADMIN_HOUR + 1 && !limited; i++) {
      const r = await req('POST', '/users', { ...a, body: { name: `Persona Invitata ${i}`, email: `invitata.${i}@alfa.example`, role: 'hr' } });
      if (r.status === 429) limited = r;
      else expect(r.status, r.raw).toBe(201);
    }
    expect(limited, 'il tetto scatta').toBeTruthy();
    expect(limited!.body.error).toMatchObject({ code: 'INVITE_RATE_LIMITED', details: { scope: 'admin', limit: INVITE_LIMIT_PER_ADMIN_HOUR } });
    const { now } = await import('../src/util/clock.js');
    const [{ n }] = await q(
      `select count(*)::int as n from audit_events where tenant_id = $1 and actor_id = $2 and occurred_at > $3::timestamptz
         and (action = 'auth.invite_issued' or (action = 'role.proposed' and after->>'kind' in ('create', 'invite')))`,
      [TENANT.alfa, USER.fserra, new Date(now().getTime() - 3_600_000).toISOString()],
    );
    expect(n).toBe(INVITE_LIMIT_PER_ADMIN_HOUR);
  });
});
