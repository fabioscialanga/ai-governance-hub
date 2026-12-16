/**
 * Giro 18 — dati e persone: invito di una persona nuova e cambio di ruolo (voce 1), sollecito (voce 9), testi del server
 * per riga (voce 6), nome breve dell'impiego (voce 14), revisione della gravità in sospeso (voce 20), chi decide il
 * riesame al terzo rinvio (voce 23), segnali del fornitore per chi guarda (voce 18).
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
// giro 20: ROLE_CONFIRM_REQUIRE_MFA è acceso sempre; qui chi conferma (Roberto nei dati di prova) non ha il secondo fattore,
// quindi lo spegniamo esplicitamente. Il caso predefinito (acceso) è provato in giro20-origins.
process.env.ROLE_CONFIRM_REQUIRE_MFA = 'false';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, TEST_ADMIN_DB, TENANT, USER } from './helpers.js';
import { DEMO_PASSWORD, DEV_TOTP_SECRET } from '../src/seed/auth-demo.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { DECISION_RULES } from '../src/domain/policy.js';
import { shortNameOf } from '../src/domain/short-name.js';
import { actionNext } from '../src/domain/task-texts.js';

const EMAIL = { fserra: 'franco.serra@alfa.example', laura: 'laura.conti@alfa.example', elena: 'elena.marchi@alfa.example', luca: 'luca.bianchi@beta.example', roberto: 'roberto.lombardi@alfa.example' };

let app: FastifyInstance;
let admin: pg.Pool;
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
/** giro 19 (T-210): conferma della seconda persona (Roberto, vertice) di una proposta di ruolo di governo. */
async function confirmByBoard(proposalId: string) {
  const r = await loginOk(EMAIL.roberto);
  const c = await req('POST', `/role-proposals/${proposalId}/confirm`, { ...r, body: {} });
  expect(c.status, c.raw).toBe(200);
  return c;
}
async function waitRows(text: string, params: unknown[]) {
  for (let i = 0; i < 60; i++) {
    const r = await q(text, params);
    if (r.length) return r;
    await new Promise((x) => setTimeout(x, 50));
  }
  return [];
}

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
});
afterAll(async () => {
  await admin?.end();
  await app?.close();
});
beforeEach(async () => {
  await q('delete from auth_throttle');
});

describe('voce 1: invitare una persona nuova (POST /users)', () => {
  it('solo l’amministratore, con autenticazione recente', async () => {
    const elena = await loginOk(EMAIL.elena);
    const no = await req('POST', '/users', { ...elena, body: { name: 'Nuova Persona', email: 'nuova.persona@alfa.example', role: 'hr' } });
    expect(no.status, no.raw).toBe(403);
    const a = await adminLogin();
    await q(`update auth_sessions set created_at = now() - interval '10 minutes', reauthenticated_at = null where user_id = $1`, [USER.fserra]);
    const old = await req('POST', '/users', { ...a, body: { name: 'Nuova Persona', email: 'nuova.persona@alfa.example', role: 'hr' } });
    expect(old.status, old.raw).toBe(403);
    expect(old.body.error.code).toBe('REAUTH_REQUIRED');
    expect(await q(`select 1 from users where email = 'nuova.persona@alfa.example'`)).toHaveLength(0);
  });

  it('crea la persona e un invito monouso con scadenza; ruolo con secondo fattore obbligatorio → mfaRequired', async () => {
    const a = await adminLogin();
    // giro 19: ruolo ORDINARIO (Security): invito a chi invita come prima; i ruoli di governo passano da una seconda persona (giro19-roles)
    const r = await req('POST', '/users', { ...a, body: { name: 'Carla Neri', email: 'Carla.Neri@alfa.example', role: 'security', jobTitle: 'Privacy' } });
    expect(r.status, r.raw).toBe(201);
    expect(r.body).toMatchObject({ purpose: 'invite', deliveredTo: 'inviter', user: { name: 'Carla Neri', email: 'carla.neri@alfa.example', roles: ['security'], status: 'invited' } });
    const hours = (new Date(r.body.expiresAt).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(70);
    expect(hours).toBeLessThanOrEqual(72.1);
    const [u] = await q(`select tenant_id, role::text as role, active from users where id = $1`, [r.body.user.id]);
    expect(u).toMatchObject({ tenant_id: TENANT.alfa, role: 'security', active: true });
    expect((await q(`select action from audit_events where entity_id = $1 order by occurred_at`, [r.body.user.id])).map((x) => x.action)).toEqual(['user.created', 'auth.invite_issued']);
    expect(await waitRows(`select 1 from security_events where kind = 'auth.user_invited'`, [])).toHaveLength(1);
    // l'invito si usa una volta sola
    const token = String(r.body.link).split('/').pop();
    const ok = await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Girasole-Blu-Ottobre-83' } });
    expect(ok.status, ok.raw).toBe(204);
    const again = await req('POST', '/auth/password/reset', { body: { token, newPassword: 'Girasole-Blu-Ottobre-84' } });
    expect(again.status, again.raw).not.toBe(204);
    // al primo accesso entra (Security non ha il secondo fattore obbligatorio, salvo configurazione)
    const l = await req('POST', '/auth/login', { body: { email: 'carla.neri@alfa.example', password: 'Girasole-Blu-Ottobre-83' } });
    expect([200], l.raw).toContain(l.status);
  });

  it('indirizzo già usato: stessa risposta se è in questa organizzazione o in un’altra (non si rivela dove)', async () => {
    const a = await adminLogin();
    const other = await req('POST', '/users', { ...a, body: { name: 'Omonimo', email: EMAIL.luca, role: 'hr' } });
    const local = await req('POST', '/users', { ...a, body: { name: 'Omonimo', email: EMAIL.elena, role: 'hr' } });
    expect(other.status).toBe(409);
    expect(local.status).toBe(409);
    expect(other.body).toEqual(local.body);
    expect(other.body.error.code).toBe('EMAIL_NOT_AVAILABLE');
    expect(other.raw).not.toMatch(/Beta|altra organizzazione|tenant/i);
  });
});

describe('voce 1: cambiare il ruolo (POST /users/:id/role)', () => {
  it('mai il proprio ruolo; serve l’autenticazione recente; motivazione obbligatoria', async () => {
    const a = await adminLogin();
    const self = await req('POST', `/users/${USER.fserra}/role`, { ...a, body: { role: 'board', rationale: 'Cambio di prova sul proprio account' } });
    expect(self.status, self.raw).toBe(409);
    expect(self.body.error.code).toBe('CANNOT_CHANGE_OWN_ROLE');
    const noWhy = await req('POST', `/users/${USER.davide}/role`, { ...a, body: { role: 'board' } });
    expect(noWhy.status).toBe(400);
    await q(`update auth_sessions set created_at = now() - interval '10 minutes', reauthenticated_at = null where user_id = $1`, [USER.fserra]);
    const old = await req('POST', `/users/${USER.davide}/role`, { ...a, body: { role: 'board', rationale: 'Riorganizzazione delle funzioni interne' } });
    expect(old.body.error.code, old.raw).toBe('REAUTH_REQUIRED');
    expect((await q(`select role::text as role from users where id = $1`, [USER.davide]))[0].role).toBe('hr');
  });

  it('chi diventa auditor non resta responsabile di impieghi (SoD-AUD-6)', async () => {
    const a = await adminLogin();
    const r = await req('POST', `/users/${USER.marco}/role`, { ...a, body: { role: 'auditor', rationale: 'Passa alla funzione di verifica interna' } });
    expect(r.status, r.raw).toBe(409);
    expect(r.body.error.code).toBe('ROLE_CHANGE_BLOCKED');
    expect(r.body.error.details.systems.length).toBeGreaterThan(0);
  });

  it('l’ultimo CAIO non si toglie (anche da un altro amministratore)', async () => {
    await q(`update auth_accounts set is_admin = true where user_id = $1`, [USER.laura]);
    try {
      const r = await req('POST', '/auth/login', { body: { email: EMAIL.laura, password: DEMO_PASSWORD } });
      const ok = await req('POST', '/auth/mfa/verify', { body: { challengeId: r.body.challengeId, code: totpAt(DEV_TOTP_SECRET, currentStep()) } });
      expect(ok.status, ok.raw).toBe(200);
      const l = await session(cookieOf(ok));
      const x = await req('POST', `/users/${USER.fserra}/role`, { ...l, body: { role: 'board', rationale: 'Prova: togliere l’unico CAIO' } });
      expect(x.status, x.raw).toBe(409);
      expect(x.body.error.code).toBe('LAST_CAIO');
    } finally {
      await q(`update auth_accounts set is_admin = false where user_id = $1`, [USER.laura]);
    }
  });

  it('decisioni in sospeso come alla disattivazione; decider_roles fissati alla nascita; sessioni chiuse; eventi', async () => {
    const cats = Object.keys(DECISION_RULES);
    const [t] = await q(
      `select t.id, t.assignee_id, t.decider_roles, u.role::text as role from tasks t join users u on u.id = t.assignee_id
       where t.tenant_id = $1 and t.status = 'open' and t.category = any($2::text[]) and u.active and t.assignee_id <> $3 and u.role <> 'caio'
       order by t.created_at limit 1`,
      [TENANT.alfa, cats, USER.fserra],
    );
    expect(t, 'serve una decisione del punto unico intestata a una persona che non è il CAIO').toBeTruthy();
    const [who] = await q(`select email from users where id = $1`, [t.assignee_id]);
    // sessione della persona prima del cambio (chi ha il secondo fattore obbligatorio non entra con la sola password: si salta)
    const pre = await req('POST', '/auth/login', { body: { email: who.email, password: DEMO_PASSWORD } });
    const cookie = pre.status === 200 && pre.body?.status !== 'mfa_required' && pre.body?.status !== 'mfa_setup_required' ? cookieOf(pre) : null;
    const a = await adminLogin();
    const to = t.role === 'hr' ? 'procurement' : 'hr';
    const p0 = await req('POST', `/users/${t.assignee_id}/role`, { ...a, body: { role: to, rationale: 'Riorganizzazione: cambia funzione' } });
    // giro 19 (T-210): da un ruolo di governo (es. Compliance) serve la conferma di una seconda persona
    let r = p0;
    if (p0.status === 202) {
      expect(p0.body.proposal).toMatchObject({ status: 'pending', fromRole: t.role, toRole: to });
      expect((await q(`select role::text as role from users where id = $1`, [t.assignee_id]))[0].role).toBe(t.role);
      const c = await confirmByBoard(p0.body.proposal.id);
      r = { ...c, body: { from: t.role, to, ...c.body.roleChange } };
    } else expect(p0.status, p0.raw).toBe(200);
    expect(r.body).toMatchObject({ from: t.role, to });
    const [after] = await q(`select assignee_id, status, outcome, decider_roles, facts from tasks where id = $1`, [t.id]);
    const flagged = (after.facts ?? []).some((f: { raw?: string }) => f.raw === 'assignee_inactive');
    expect(after.assignee_id !== t.assignee_id || after.status !== 'open' || flagged, JSON.stringify(after)).toBe(true);
    expect(after.decider_roles).toEqual(t.decider_roles);
    expect(r.body.decisionsReassigned + r.body.decisionsLapsed + r.body.tasksFlagged).toBeGreaterThan(0);
    expect((await q(`select role::text as role from users where id = $1`, [t.assignee_id]))[0].role).toBe(to);
    expect(await q(`select 1 from audit_events where action = 'user.role_changed' and entity_id = $1`, [t.assignee_id])).toHaveLength(1);
    expect((await waitRows(`select 1 from security_events where kind in ('auth.role_changed', 'auth.role_confirmed')`, [])).length).toBeGreaterThanOrEqual(1);
    // T-214: anche il database ha scritto il cambio nel registro
    expect((await q(`select 1 from audit_events where action = 'db.role_or_admin_changed' and entity_id = $1`, [t.assignee_id])).length).toBeGreaterThanOrEqual(1);
    if (cookie) expect((await req('GET', '/auth/session', { cookie })).status).toBe(401);
    const n = await q(`select title from notifications where user_id = $1 and event = 'user.role_changed'`, [t.assignee_id]);
    expect(n).toHaveLength(1);
    // l'utente applicativo non cambia il ruolo fuori dal punto unico
    const app_ = new pg.Pool({ connectionString: TEST_ADMIN_DB.replace('agh_owner:agh_owner_dev', 'agh_app:agh_app_dev'), max: 1 });
    try {
      const c = await app_.connect();
      try {
        await c.query('begin');
        await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
        await expect(c.query(`update users set role = 'caio' where id = $1`, [USER.davide])).rejects.toThrow(/punto unico/);
        await c.query('rollback');
      } finally {
        c.release();
      }
    } finally {
      await app_.end();
    }
  });

  it('da auditor a un ruolo operativo: esce dalle squadre aperte; chi conduceva passa la verifica o la sospende', async () => {
    const a = await adminLogin();
    // giro 19: è l'ultimo auditor → avviso (409) e conferma esplicita; ruolo di controllo → seconda persona
    const warn = await req('POST', `/users/${USER.elena}/role`, { ...a, body: { role: 'hr', rationale: 'Lascia la funzione di verifica interna' } });
    expect(warn.status, warn.raw).toBe(409);
    expect(warn.body.error.code).toBe('LAST_OF_ROLE_WARNING');
    const r = await req('POST', `/users/${USER.elena}/role`, { ...a, body: { role: 'hr', rationale: 'Lascia la funzione di verifica interna', acknowledgeUncovered: true } });
    expect(r.status, r.raw).toBe(202);
    await confirmByBoard(r.body.proposal.id);
    // T-212: in nessuno stato aperto (anche dopo il rapporto) la verifica resta condotta da chi non è più auditor, salvo sospesa
    const stillLead = await q(`select code from audit_engagements where tenant_id = $1 and lead_auditor_id = $2 and status not in ('closed','cancelled','suspended')`, [TENANT.alfa, USER.elena]);
    expect(stillLead).toEqual([]);
    const stillMember = await q(
      `select m.id from audit_engagement_members m join audit_engagements e on e.id = m.engagement_id
       where m.user_id = $1 and m.role = 'member' and m.acceptance not in ('declined','removed') and e.status not in ('closed','cancelled')`,
      [USER.elena],
    );
    expect(stillMember).toEqual([]);
  });
});

describe('voce 9: sollecito (POST /tasks/:id/nudge)', () => {
  it('chi aspetta sollecita una volta al giorno; chi ha l’attività no; dettaglio e avviso', async () => {
    const [t] = await q(
      `select t.id, t.assignee_id, coalesce(t.requested_by, t.assessed_by) as waiter from tasks t join users a on a.id = t.assignee_id join users w on w.id = coalesce(t.requested_by, t.assessed_by)
       where t.tenant_id = $1 and t.status = 'open' and a.active and w.active and coalesce(t.requested_by, t.assessed_by) <> t.assignee_id order by t.created_at limit 1`,
      [TENANT.alfa],
    );
    expect(t).toBeTruthy();
    const self = await call(app, 'POST', `/tasks/${t.id}/nudge`, t.assignee_id, {});
    expect(self.status, self.raw).toBe(403);
    const free = await call(app, 'POST', `/tasks/${t.id}/nudge`, t.waiter, { message: 'Ci serve entro venerdì' });
    expect(free.status, free.raw).toBe(400);
    const ok = await call(app, 'POST', `/tasks/${t.id}/nudge`, t.waiter, { messageKey: 'deadline_close' });
    expect(ok.status, ok.raw).toBe(201);
    const again = await call(app, 'POST', `/tasks/${t.id}/nudge`, t.waiter, {});
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('NUDGE_TOO_SOON');
    expect(again.body.error.details.nextAllowedAt).toBeTruthy();
    const d = await call(app, 'GET', `/tasks/${t.id}`, t.assignee_id);
    expect(d.body).toMatchObject({ nudgeCount: 1 });
    expect(d.body.lastNudgeAt).toBeTruthy();
    const [n] = await q(`select title, body, link_kind, link_id from notifications where user_id = $1 and event = 'task.nudged'`, [t.assignee_id]);
    expect(n).toMatchObject({ link_kind: 'task', link_id: t.id });
    expect(n.body).toMatch(/La scadenza è vicina/);
    expect(await q(`select 1 from audit_events where action = 'task.nudged' and entity_id = $1`, [t.id])).toHaveLength(1);
  });

  it('tetto giornaliero per chi sollecita', async () => {
    const [t] = await q(
      `select t.id, t.assignee_id from tasks t join users a on a.id = t.assignee_id where t.tenant_id = $1 and t.status = 'open' and a.active and t.assignee_id <> $2
         and not exists (select 1 from task_nudges n where n.task_id = t.id) order by t.created_at desc limit 1`,
      [TENANT.alfa, USER.fserra],
    );
    const [other] = await q(`select id from tasks where tenant_id = $1 and id <> $2 and assignee_id is not null order by created_at limit 1`, [TENANT.alfa, t.id]);
    for (let i = 0; i < 10; i++) await q(`insert into task_nudges (tenant_id, task_id, from_user_id, to_user_id) values ($1, $2, $3, $4)`, [TENANT.alfa, other.id, USER.fserra, USER.davide]);
    const r = await call(app, 'POST', `/tasks/${t.id}/nudge`, USER.fserra, {});
    expect(r.status, r.raw).toBe(409);
    expect(r.body.error.code).toBe('NUDGE_DAILY_CAP');
  });
});

describe('voci 6, 14, 18, 20, 23: dati dal server', () => {
  it('attività aperte: consequenceIfIgnored anche per quelle che non sono decisioni', async () => {
    const r = await call(app, 'GET', '/tasks', USER.fserra);
    const open = (Array.isArray(r.body) ? r.body : r.body.items).filter((x: any) => x.status === 'open');
    expect(open.length).toBeGreaterThan(0);
    expect(open.filter((x: any) => !x.consequenceIfIgnored).map((x: any) => x.category)).toEqual([]);
  });

  it('righe degli elenchi: whatHappensNext per incidenti, azioni, sorveglianza; myBadges per i fornitori', async () => {
    const inc = await call(app, 'GET', '/incidents', USER.fserra);
    const items = inc.body.items ?? inc.body;
    expect(items.some((x: any) => x.status !== 'closed' && typeof x.whatHappensNext === 'string')).toBe(true);
    const act = await call(app, 'GET', '/actions?filter=all', USER.fserra);
    const acts = act.body.items as any[];
    expect(acts.length).toBeGreaterThan(0);
    for (const x of acts) expect(x.whatHappensNext === null || typeof x.whatHappensNext === 'string', JSON.stringify(x)).toBe(true);
    for (const x of acts.filter((y) => ['open', 'declared_done', 'under_review', 'awaiting_decision'].includes(y.status))) expect(typeof x.whatHappensNext).toBe('string');
    expect(actionNext('open', 'Elena Marchi')).toBe('Eseguita l’azione, Elena Marchi controlla che abbia funzionato.');
    expect(actionNext('closed', null)).toBeNull();
    const ven = await call(app, 'GET', '/vendors', USER.roberto);
    for (const v of ven.body.items ?? ven.body) {
      expect(Array.isArray(v.myBadges)).toBe(true);
      expect(v.myBadges.every((b: string) => v.badges.includes(b))).toBe(true);
      expect(v.myBadges).not.toContain('renewal_due');
    }
  });

  it('nome breve dell’impiego: dalla regola, anche per i nomi lunghi', async () => {
    expect(shortNameOf('Selezione CV')).toBe('Selezione CV');
    expect(shortNameOf('Progetto assistente clienti · rispondere alle email dei clienti')).toBe('rispondere alle email dei clienti');
    const long = shortNameOf('Un nome molto lungo che descrive per intero il lavoro svolto dal sistema ogni giorno');
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long.endsWith('…')).toBe(true);
    const r = await call(app, 'GET', '/systems', USER.fserra);
    const list = r.body.items ?? r.body;
    expect(list.every((s: any) => typeof s.shortName === 'string' && s.shortName.length > 0 && s.shortName.length <= 60)).toBe(true);
  });
});
