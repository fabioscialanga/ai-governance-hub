/**
 * audit-0.6.0 / sorv-0.3.2 / auth-0.1.7 — decima riprova: rimedio strutturale (punto unico `policy.ts`, registro dei
 * campi persona, rete `can_assign` del database) e T-196 (verificatore delle azioni), T-197 (restituzione delle
 * attività alla riattivazione), T-198 (invito alla squadra: accetta, rifiuta, vista minima, rimozione motivata),
 * residui (versione del punto solo con approvazione registrata; annullamento solo da persona ammessa).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, SYSTEM, TENANT, TEST_ADMIN_DB, TEST_STORAGE, USER } from './helpers.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { upgradeAssurance } from '../src/seed/assurance-demo.js';
import { OVERSIGHT_IDS as OV } from '../src/seed/oversight.js';
import { setReferenceDate } from '../src/util/dates.js';

let app: FastifyInstance;
let admin: pg.Pool;
const WIN = { windowFrom: '2026-12-10', windowTo: '2026-12-20' };
const R = 'Motivazione di prova sufficientemente lunga per il registro.';
async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
const code = (r: { body: any }) => r.body?.error?.code as string | undefined;
const setActive = (ids: string[], active: boolean) => sql(`update users set active = $2 where id = any($1::uuid[])`, [ids, active]);
async function inTx<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  const { createDb } = await import('../src/db/client.js');
  const { db, pool } = createDb(TEST_ADMIN_DB);
  try {
    return await db.transaction(async (tx) => fn(tx));
  } finally {
    await pool.end();
  }
}
const ACTOR = (userId: string, role: string) => ({ userId, tenantId: TENANT.alfa, role, name: 'Amministratore' }) as any;
async function disable(ids: string[], by = ACTOR(USER.laura, 'compliance')) {
  await setActive(ids, false);
  const { recomputeAssignmentsAfterDisable } = await import('../src/domain/assignments.js');
  return inTx((tx) => recomputeAssignmentsAfterDisable(tx, by));
}
async function reactivate(id: string, by = ACTOR(USER.laura, 'compliance')) {
  await setActive([id], true);
  const { recomputeAfterReactivation } = await import('../src/domain/assignments.js');
  return inTx((tx) => recomputeAfterReactivation(tx, by, id));
}
async function newEng(systemId: string, lead = USER.elena) {
  const r = await call(app, 'POST', '/audit/engagements', lead, { systemId, ...WIN });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.engagement.id as string;
}
/** Un'azione operativa aperta (non nata da un rilievo) su un impiego. */
async function operationalAction() {
  const [a] = await sql(`select id, system_id, owner_id from actions where tenant_id = $1 and origin_type <> 'audit_finding' and status = 'open' and system_id is not null and duty_kind = 'operational' order by code limit 1`, [TENANT.alfa]);
  expect(a, 'serve un’azione operativa aperta nel seed').toBeTruthy();
  return a as { id: string; system_id: string; owner_id: string };
}

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
  await upgradeOversight(TEST_ADMIN_DB, TEST_STORAGE);
  setReferenceDate('2026-12-03');
  await upgradeAssurance(TEST_ADMIN_DB, TEST_STORAGE);
});
afterAll(async () => {
  await admin?.end();
  await app?.close();
});

/* ------------------------------------------------------------------ T-196 */

describe('T-196 il verificatore delle azioni passa dal punto unico', () => {
  it('scenario esatto: PATCH /actions/:id con verifierId di un auditor su un’azione operativa → 400 AUDITOR_NOT_ASSIGNABLE', async () => {
    const a = await operationalAction();
    const r = await call(app, 'PATCH', `/actions/${a.id}`, USER.fserra, { verifierId: USER.elena, rationale: R });
    expect([r.status, code(r)], JSON.stringify(r.body)).toEqual([400, 'AUDITOR_NOT_ASSIGNABLE']);
    expect(r.body.error.details).toMatchObject({ field: 'verifierId', userId: USER.elena, rule: 'SoD-AUD-6', duty: 'verification' });
    expect((await sql(`select verifier_id from actions where id = $1`, [a.id]))[0].verifier_id).not.toBe(USER.elena);
    // la rete del database: nemmeno un UPDATE diretto
    await expect(sql(`update actions set verifier_id = $1 where id = $2`, [USER.elena, a.id])).rejects.toThrow(/SoD-AUD-6/);
    await expect(sql(`update ai_systems set owner_id = $1 where id = $2`, [USER.elena, a.system_id])).rejects.toThrow(/SoD-AUD-6/);
  });

  it('chi è nella squadra di una verifica aperta sull’impiego non diventa verificatore (409, con chi l’ha messo e quando)', async () => {
    const a = await operationalAction();
    const E = await newEng(a.system_id);
    let member: string | null = null;
    for (const u of [USER.paolo, USER.laura, USER.fserra]) {
      if (u === a.owner_id) continue;
      const add = await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: u });
      if (add.status === 201) {
        member = u;
        break;
      }
    }
    expect(member, 'serve una persona con ruolo di verificatore da mettere in squadra').toBeTruthy();
    const r = await call(app, 'PATCH', `/actions/${a.id}`, USER.fserra === member ? USER.laura : USER.fserra, { verifierId: member, rationale: R });
    expect([r.status, code(r)], JSON.stringify(r.body)).toEqual([409, 'AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE']);
    expect(r.body.error.details).toMatchObject({ field: 'verifierId', engagementId: E, rule: 'SoD-AUD-7', membership: { addedById: USER.elena, acceptance: 'pending' } });
    expect(r.body.error.details.howToResolve).toMatch(/rifiuta|toglie/);
  });

  it('l’auditor resta verificatore delle azioni nate dai rilievi; la lista delle persone lo esclude per le altre, con il motivo', async () => {
    const a = await operationalAction();
    const ppl = (await call(app, 'GET', `/people?purpose=action_verifier&actionId=${a.id}`, USER.fserra)).body.items;
    expect(ppl.find((u: any) => u.id === USER.elena)).toMatchObject({ excluded: true });
    const [f] = await sql(`select a.id from actions a where a.tenant_id = $1 and a.origin_type = 'audit_finding' limit 1`, [TENANT.alfa]);
    if (f) {
      const pf = (await call(app, 'GET', `/people?purpose=action_verifier&actionId=${f.id}`, USER.fserra)).body.items;
      expect(pf.find((u: any) => u.id === USER.elena)?.excluded ?? false).toBe(false);
    }
  });
});

/* ------------------------------------------------------------------ T-198 */

describe('T-198 invito alla squadra: avviso, accetta o rifiuta, vista minima, rimozione motivata', () => {
  it('chi è aggiunto riceve un’attività, vede solo l’essenziale finché non accetta, e può rifiutare prima del lavoro sul campo', async () => {
    const E = await newEng(SYSTEM.supportoClienti);
    expect((await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: USER.sara })).status).toBe(201);
    const [m] = await sql(`select acceptance, added_by from audit_engagement_members where engagement_id = $1 and user_id = $2`, [E, USER.sara]);
    expect(m).toEqual({ acceptance: 'pending', added_by: USER.elena });
    const [t] = await sql(`select id, assignee_id from tasks where status = 'open' and category = 'audit_team_invitation' and subject_id = $1`, [E]);
    expect(t.assignee_id).toBe(USER.sara);
    const v = (await call(app, 'GET', `/audit/engagements/${E}`, USER.sara)).body;
    expect(v.access).toBe('minimal');
    expect(v.invitation).toMatchObject({ acceptance: 'pending', addedById: USER.elena, addedByName: expect.any(String), declineUntil: WIN.windowFrom });
    expect(v.criteria).toBeUndefined();
    expect(v.history).toBeUndefined();
    expect(v.permissions).toMatchObject({ canAcceptInvitation: true, canDeclineInvitation: true });
    // chi conduce vede l'invito in sospeso nella squadra
    const full = (await call(app, 'GET', `/audit/engagements/${E}`, USER.elena)).body;
    expect(full.access).toBe('full');
    expect(full.team.find((x: any) => x.userId === USER.sara)).toMatchObject({ acceptance: 'pending', addedByName: expect.any(String) });
    // rifiuta: esce dalla squadra e dal blocco SoD-AUD-7
    const d = await call(app, 'POST', `/audit/engagements/${E}/team/decline`, USER.sara, { note: 'Sono assente in quel periodo.' });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect((await sql(`select acceptance from audit_engagement_members where engagement_id = $1 and user_id = $2`, [E, USER.sara]))[0].acceptance).toBe('declined');
    expect((await sql(`select status from tasks where id = $1`, [t.id]))[0].status).not.toBe('open');
    // chi ha rifiutato non vede più la verifica (non ne fa parte): 404
    expect(code(await call(app, 'POST', `/audit/engagements/${E}/team/decline`, USER.sara, {}))).toBe('NOT_FOUND');
    expect((await call(app, 'GET', `/audit/engagements/${E}`, USER.sara)).status).toBe(404);
    // una risposta non si riscrive, nemmeno nel database
    await expect(sql(`update audit_engagement_members set acceptance = 'accepted' where engagement_id = $1 and user_id = $2`, [E, USER.sara])).rejects.toThrow();
  });

  it('accettare (o dichiarare l’indipendenza) apre la vista intera', async () => {
    const E = await newEng(SYSTEM.forecastVendite);
    expect((await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: USER.chiara })).status).toBe(201);
    const a = await call(app, 'POST', `/audit/engagements/${E}/team/accept`, USER.chiara, {});
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.access).toBe('full');
    expect((await sql(`select acceptance from audit_engagement_members where engagement_id = $1 and user_id = $2`, [E, USER.chiara]))[0].acceptance).toBe('accepted');
    expect(code(await call(app, 'POST', `/audit/engagements/${E}/team/accept`, USER.chiara, {}))).toBe('NO_INVITATION');
  });

  it('il CAIO non in conflitto toglie un membro con motivazione; chi conduce no; il database rifiuta chi non è ammesso', async () => {
    const E = await newEng(SYSTEM.forecastVendite);
    expect((await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: USER.davide })).status).toBe(201);
    expect((await call(app, 'POST', `/audit/engagements/${E}/team/${USER.davide}/remove`, USER.elena, { rationale: R })).status).toBe(403);
    expect(code(await call(app, 'POST', `/audit/engagements/${E}/team/${USER.davide}/remove`, USER.fserra, { rationale: 'breve' }))).toBe('VALIDATION_ERROR');
    // database: chi conduce non è ammesso a togliere
    await expect(sql(`update audit_engagement_members set acceptance = 'removed', removed_by = $3, removed_at = now(), removal_reason = $4 where engagement_id = $1 and user_id = $2`, [E, USER.davide, USER.elena, R])).rejects.toThrow(/SoD-AUD-9/);
    const r = await call(app, 'POST', `/audit/engagements/${E}/team/${USER.davide}/remove`, USER.fserra, { rationale: R });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await sql(`select acceptance, removed_by, removal_reason from audit_engagement_members where engagement_id = $1 and user_id = $2`, [E, USER.davide]))[0]).toEqual({ acceptance: 'removed', removed_by: USER.fserra, removal_reason: R });
    expect((await sql(`select count(*)::int as n from audit_events where entity_id = $1 and action = 'audit.team_member_removed'`, [E]))[0].n).toBe(1);
    expect((await sql(`select count(*)::int as n from notifications where user_id = $1 and event = 'audit.team_member_removed'`, [USER.davide]))[0].n).toBeGreaterThan(0);
  });
});

/* ------------------------------------------------------------------ T-197 */

describe('T-197 alla riattivazione tornano le attività non lavorate dal sostituto', () => {
  async function proposeInvolvement(userId: string, label: string) {
    const r = await call(app, 'POST', '/audit/involvements', USER.laura, { systemId: SYSTEM.forecastVendite, userId, kind: 'risk_assessor', label, occurredOn: '2026-10-01' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const [t] = await sql(`select id, assignee_id, subject_id from tasks where status = 'open' and category = 'audit_involvement_confirmation' and subject_id = $1`, [r.body.id ?? r.body.involvement?.id]);
    return t as { id: string; assignee_id: string; subject_id: string };
  }
  it('torna se il sostituto non ci ha lavorato; resta se ci ha lavorato; le decise restano; nessun doppione', async () => {
    const t1 = await proposeInvolvement(USER.paolo, 'Ha valutato il rischio del forecast nel 2026');
    const t2 = await proposeInvolvement(USER.davide, 'Ha fornito i dati HR al forecast nel 2026');
    const holder = t1.assignee_id;
    expect(t2.assignee_id).toBe(holder);
    const others = (await sql(`select id from users where tenant_id = $1 and role = 'caio' and id <> $2`, [TENANT.alfa, holder])).map((x) => x.id);
    try {
      await setActive(others, false);
      await disable([holder]);
      const [n1] = await sql(`select assignee_id from tasks where id = $1`, [t1.id]);
      expect(n1.assignee_id).not.toBe(holder);
      const sub = n1.assignee_id as string;
      expect((await sql(`select count(*)::int as n from task_handoffs where task_id = any($1::uuid[]) and status = 'open'`, [[t1.id, t2.id]]))[0].n).toBe(2);
      // il sostituto lavora sulla seconda (un suo atto registrato sull'oggetto)
      await sql(`insert into audit_events (tenant_id, actor_id, action, entity_type, entity_id, summary) values ($1, $2, 'audit.involvement_noted', 'audit_involvement', $3, 'Il sostituto ha aperto l’istruttoria')`, [TENANT.alfa, sub, t2.subject_id]);
      const out = await reactivate(holder);
      expect(out.tasks).toBeGreaterThanOrEqual(1);
      expect((await sql(`select assignee_id from tasks where id = $1`, [t1.id]))[0].assignee_id).toBe(holder);
      expect((await sql(`select assignee_id from tasks where id = $1`, [t2.id]))[0].assignee_id).toBe(sub);
      const hs = await sql(`select task_id, status, resolution_note from task_handoffs where task_id = any($1::uuid[]) order by created_at`, [[t1.id, t2.id]]);
      expect(hs.find((h) => h.task_id === t1.id)).toMatchObject({ status: 'returned' });
      expect(hs.find((h) => h.task_id === t2.id)).toMatchObject({ status: 'kept', resolution_note: expect.stringMatching(/lavorato/) });
      // nessun doppione: una sola attività aperta per coinvolgimento
      expect((await sql(`select count(*)::int as n from tasks where status = 'open' and subject_id = $1 and category = 'audit_involvement_confirmation'`, [t1.subject_id]))[0].n).toBe(1);
      expect((await sql(`select count(*)::int as n from audit_events where entity_id = $1 and action = 'user.tasks_returned'`, [holder]))[0].n).toBe(1);
      // una seconda riattivazione non cambia nulla
      const again = await reactivate(holder);
      expect((await sql(`select assignee_id from tasks where id = $1`, [t2.id]))[0].assignee_id).toBe(sub);
      void again;
    } finally {
      await setActive([holder, ...others], true);
    }
  });
});

/* ------------------------------------------------------------------ residui */

describe('residui: versione del punto e annullamento solo da persona ammessa', () => {
  it('due UPDATE a mano non fanno avanzare la versione senza un’approvazione registrata', async () => {
    const [p] = await sql(`select id, version, step, status from decision_points where id = $1`, [OV.sc01]);
    await sql(`update decision_points set step = 'approval', status = 'in_approval' where id = $1`, [OV.sc01]).catch(() => undefined);
    await expect(sql(`update decision_points set version = version + 1, step = null, status = 'approved' where id = $1`, [OV.sc01])).rejects.toThrow(/approvazione/);
    expect((await sql(`select version from decision_points where id = $1`, [OV.sc01]))[0].version).toBe(p.version);
  });

  it('il database rifiuta l’annullamento deciso da una persona non ammessa (responsabile dell’impiego, chi conduce)', async () => {
    const E = await newEng(SYSTEM.risposteHr);
    const [s] = await sql(`select owner_id from ai_systems where id = $1`, [SYSTEM.risposteHr]);
    for (const who of [s.owner_id, USER.elena]) {
      await expect(sql(`update audit_engagements set status = 'cancelled', closed_at = now(), cancelled_by = $2, cancellation_reason = $3 where id = $1`, [E, who, R])).rejects.toThrow(/SoD-AUD-8/);
    }
    const ok = await call(app, 'POST', `/audit/engagements/${E}/cancel`, USER.fserra, { rationale: R });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });
});
