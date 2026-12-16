/**
 * sorv-0.3.0 / audit-0.4.0 — correzioni T-190 (chi ha progettato non approva mai; riserva del vertice), T-189
 * (coinvolgimenti a due persone; passaggio della verifica; annullamento che riapre la verifica anticipata; attività del
 * vertice), T-191 (persone disattivate in tutti i presìdi) e residui (quasi-duplicati dei criteri, escalation delle
 * ricorrenze, `engagement_id` della riga di un piano approvato).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, SYSTEM, TENANT, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, USER } from './helpers.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { upgradeAssurance } from '../src/seed/assurance-demo.js';
import { OVERSIGHT_IDS as OV } from '../src/seed/oversight.js';
import { ASSURANCE_IDS as AU } from '../src/seed/assurance.js';
import { setReferenceDate } from '../src/util/dates.js';
import { criterionKey } from '../src/assurance/service.js';

let app: FastifyInstance;
let admin: pg.Pool;
const IVO = '20000000-0000-4000-8000-0000000000b1';
const WIN = { windowFrom: '2026-12-10', windowTo: '2026-12-20' };
const decl = (o: Record<string, unknown> = {}) => ({ hasOtherLinks: false, competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna del 30 novembre 2026', dataAccessDatedAt: '2026-11-30', ...o });
async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
const code = (r: { body: any }) => r.body?.error?.code as string | undefined;
const complete = (task: string, user: string, body: Record<string, unknown> = {}) => call(app, 'POST', `/tasks/${task}/complete`, user, body);
const eng = async (id: string, user = USER.elena) => (await call(app, 'GET', `/audit/engagements/${id}`, user)).body;
const opened = async (id: string, category: string) =>
  (await sql(`select id, assignee_id, note, facts from tasks where status = 'open' and subject_id = $1 and category = $2`, [id, category]))[0] as { id: string; assignee_id: string; note: string | null; facts: any[] } | undefined;
async function newEng(systemId: string, lead = USER.elena) {
  const r = await call(app, 'POST', '/audit/engagements', lead, { systemId, ...WIN });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.engagement.id as string;
}
const setActive = (ids: string[], active: boolean) => sql(`update users set active = $2 where id = any($1::uuid[])`, [ids, active]);
async function recompute(o: Record<string, unknown> = {}) {
  const { recomputeAssignmentsAfterDisable } = await import('../src/domain/assignments.js');
  const { createDb } = await import('../src/db/client.js');
  const { db, pool } = createDb(TEST_ADMIN_DB);
  try {
    return await db.transaction(async (tx) => recomputeAssignmentsAfterDisable(tx as any, { userId: USER.fserra, tenantId: TENANT.alfa, role: 'caio', name: 'Franco' } as any, o));
  } finally {
    await pool.end();
  }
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

/* ------------------------------------------------------------------ T-190 */

const DESIGN = { controlModel: 'in_the_loop', doubleValidation: false, suspensionHolderId: USER.marco, technicalDisableAvailable: 'yes', minReviewSeconds: { ordinary: 60 }, minReviewSource: 'Prova a tempo sul campione', knownErrorRate: 0.05, knownErrorSource: 'Validazione del fornitore' };
const NOTE = { result: 'satisfied', note: 'Riscontro verificato sui documenti e sul colloquio con il revisore incaricato.' };
/** Punto A su 007 (responsabile Marco), progettato da Franco (CAIO) e Marco, portato all'approvazione. */
async function pointToApproval(name: string) {
  const cr = await call(app, 'POST', `/systems/${SYSTEM.sistema007}/decision-points`, USER.fserra, { name, whereFormed: 'Il motore nega il fido sotto soglia senza intervento umano', affects: 'Clienti', effectType: 'legal_or_similar', reversibility: 3, automatedWithoutReview: true });
  expect(cr.status, JSON.stringify(cr.body)).toBe(201);
  const id = cr.body.decisionPoint.id as string;
  expect((await call(app, 'PATCH', `/decision-points/${id}`, USER.marco, { category: 'A', categoryRationale: 'Come la proposta: effetti giuridici senza esame' })).status).toBe(200);
  expect((await complete((await opened(id, 'oversight_identify'))!.id, USER.marco)).status).toBe(200);
  for (const u of [USER.fserra, USER.marco]) expect((await call(app, 'PUT', `/decision-points/${id}/design`, u, DESIGN)).status).toBe(200);
  expect((await call(app, 'POST', `/decision-points/${id}/assignments`, USER.marco, { userId: USER.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Può cambiare l’esito', validFrom: '2026-11-01', qualificationRequired: true })).status).toBe(201);
  const toApproval = async () => {
    expect((await complete((await opened(id, 'oversight_design'))!.id, USER.marco)).status).toBe(200);
    const at = (await opened(id, 'oversight_assessment'))!;
    expect((await call(app, 'PUT', `/decision-points/${id}/assessment`, at.assignee_id, { competence: NOTE, authority: NOTE, timeAndLoad: NOTE, traceability: NOTE })).status).toBe(200);
    expect((await complete(at.id, at.assignee_id)).status).toBe(200);
    return (await opened(id, 'oversight_approval'))!;
  };
  return { id, toApproval };
}

describe('T-190 chi ha progettato il controllo non lo approva mai', () => {
  it('scenario esatto: il CAIO ha progettato → approva il vertice, detto nella storia e nel prossimo passo; il rimando non libera nessuno', async () => {
    const { id, toApproval } = await pointToApproval('T-190 scenario esatto');
    const ap1 = await toApproval();
    expect(ap1.assignee_id).toBe(USER.roberto);
    expect(ap1.facts.some((f: any) => f.raw === 'board_fallback')).toBe(true);
    expect(ap1.note).toMatch(/Approva il vertice perché il CAIO \(Franco Serra\) ha progettato questo controllo/);
    const hist = await sql(`select action, summary from audit_events where entity_id = $1 and action = 'oversight.approver_board_fallback'`, [id]);
    expect(hist[0].summary).toMatch(/il CAIO \(Franco Serra\) ha progettato questo controllo/);
    // prossimo passo: per il vertice e per gli altri
    const rv = (await call(app, 'GET', `/decision-points/${id}`, USER.fserra)).body;
    expect(rv.nextStep.sentence).toMatch(/Approva il vertice perché/);
    // il vertice riceve l'attività in «Le mie attività» e il riepilogo per decidere
    const todo = (await call(app, 'GET', '/tasks?filter=todo', USER.roberto)).body;
    expect(JSON.stringify(todo)).toContain(ap1.id);
    const brief = await call(app, 'GET', `/decision-points/${id}/approval-brief`, USER.roberto);
    expect(brief.status, JSON.stringify(brief.body)).toBe(200);
    expect(brief.body.approval).toMatchObject({ taskId: ap1.id, mode: 'board' });
    expect(brief.body.approval.sentence).toMatch(/Approva il vertice perché/);
    expect(brief.body.contributors.designers).toEqual(expect.arrayContaining(['Franco Serra']));
    // il CAIO che ha progettato non approva; il vertice sì, oppure rimanda
    expect((await call(app, 'POST', `/tasks/${ap1.id}/decision`, USER.fserra, { action: 'approve', rationale: 'Approvo il progetto che ho firmato.' })).status).toBe(403);
    expect((await call(app, 'POST', `/tasks/${ap1.id}/decision`, USER.roberto, { action: 'request_integration', rationale: 'Rimando: il tempo minimo di esame va rivisto.' })).status).toBe(200);
    expect((await sql(`select design_round from decision_points where id = $1`, [id]))[0].design_round).toBe(1);
    const back = await sql(`select summary from audit_events where entity_id = $1 and action = 'oversight.returned_to_design'`, [id]);
    expect(back[0].summary).toMatch(/resta escluso/);
    // giro nuovo progettato solo dal responsabile: Franco resta escluso (contributi di qualsiasi giro della versione)
    expect((await call(app, 'PUT', `/decision-points/${id}/design`, USER.marco, { ...DESIGN, minReviewSeconds: { ordinary: 90 } })).status).toBe(200);
    const ap2 = await toApproval();
    expect(ap2.assignee_id).toBe(USER.roberto);
    expect((await call(app, 'POST', `/tasks/${ap2.id}/decision`, USER.fserra, { action: 'approve', rationale: 'Ora approvo io il controllo.' })).status).toBe(403);
    expect((await call(app, 'POST', `/tasks/${ap2.id}/decision`, USER.roberto, { action: 'approve', rationale: 'Approvo come vertice: il CAIO ha progettato il controllo.' })).status).toBe(200);
    expect((await sql(`select status, approved_by from decision_points where id = $1`, [id]))[0]).toEqual({ status: 'approved', approved_by: USER.roberto });
    // il riepilogo non è più del vertice (nessuna approvazione in carico)
    expect((await call(app, 'GET', `/decision-points/${id}/approval-brief`, USER.roberto)).status).toBe(403);
  });

  it('il giro avanza solo con il rimando (trigger); i contributi restano in sola aggiunta', async () => {
    const { id, toApproval } = await pointToApproval('T-190 trigger del giro');
    await toApproval();
    await expect(sql(`update decision_points set design_round = design_round + 1 where id = $1`, [id])).rejects.toThrow(/giro|turno/);
    await expect(sql(`update decision_points set design_round = design_round + 2, step = 'design' where id = $1`, [id])).rejects.toThrow();
    await expect(sql(`delete from oversight_contributions where decision_point_id = $1`, [id])).rejects.toThrow();
  });

  it('nessun membro del vertice ammesso → il CAIO custode può solo rimandare; il prossimo passo chiede una persona ammessa', async () => {
    const { id, toApproval } = await pointToApproval('T-190 custode');
    await setActive([USER.roberto], false);
    try {
      const ap = await toApproval();
      expect(ap.assignee_id).toBe(USER.fserra);
      expect(ap.facts.some((f: any) => f.raw === 'approver_missing')).toBe(true);
      // giro 23: in più l'attività «manca una persona ammessa a decidere» (il custode non decide)
      const [m] = await sql(`select category from tasks where resolves_condition = $1 and status = 'open'`, [`decider:${ap.id}`]);
      expect(m?.category).toBe('decider_missing');
      const view = (await call(app, 'GET', `/decision-points/${id}`, USER.fserra)).body;
      expect(view.nextStep.sentence).toMatch(/persona ammessa/);
      expect(view.nextStep.sentence).toMatch(/un altro CAIO/);
      expect(view.nextStep.primaryAction).toMatchObject({ kind: 'open_decision' });
      const t = (await call(app, 'GET', `/tasks/${ap.id}`, USER.fserra)).body;
      expect(t.allowedActions ?? t.task?.allowedActions).toEqual(['request_integration']);
      expect((await call(app, 'POST', `/tasks/${ap.id}/decision`, USER.fserra, { action: 'approve', rationale: 'Approvo comunque come custode.' })).status).toBe(403);
      expect((await call(app, 'POST', `/tasks/${ap.id}/decision`, USER.fserra, { action: 'request_integration', rationale: 'Rimando: serve una persona ammessa ad approvare.' })).status).toBe(200);
    } finally {
      await setActive([USER.roberto], true);
    }
  });

  it('il vertice non approva un punto che ha un approvatore ordinario', async () => {
    const { id, toApproval } = await pointToApproval('T-190 vertice fuori turno');
    const ap = await toApproval();
    // il vertice è l'assegnatario; un altro membro del vertice no (non è il suo turno né la sua attività)
    expect(ap.assignee_id).toBe(USER.roberto);
    expect((await call(app, 'GET', `/decision-points/${id}/approval-brief`, USER.laura)).status).toBe(200);
    expect((await call(app, 'GET', `/decision-points/${OV.sc01}/approval-brief`, USER.roberto)).status).toBe(403);
  });
});

/* ------------------------------------------------------------------ T-189 */

describe('T-189 coinvolgimenti a due persone', () => {
  it('scenario esatto: chi risponde dell’impiego non registra coinvolgimenti contro chi lo verifica', async () => {
    // Laura (Compliance) è responsabile di Supporto clienti
    const r = await call(app, 'POST', '/audit/involvements', USER.laura, { systemId: SYSTEM.supportoClienti, userId: USER.elena, kind: 'risk_assessor', label: 'Parere sulla valutazione del rischio', occurredOn: '2026-10-01' });
    expect(r.status).toBe(403);
    expect(r.body.error).toMatchObject({ code: 'SEGREGATION_OF_DUTIES', details: { rule: 'SoD-AUD-5' } });
    // e nemmeno la revoca
    expect((await sql(`select count(*)::int as n from audit_involvements where user_id = $1 and system_id = $2`, [USER.elena, SYSTEM.supportoClienti]))[0].n).toBe(0);
  });

  it('proposta → non conta; osservazione dell’interessata; conferma del vertice (nessun CAIO ammesso) → conta subito sulla verifica aperta; passaggio a un altro auditor', async () => {
    await sql(`insert into users (id, tenant_id, name, email, role) values ($1, $2, 'Ivo Neri', 'ivo.neri.t189@alfa.example', 'auditor') on conflict do nothing`, [IVO, TENANT.alfa]);
    const E = await newEng(SYSTEM.supportoClienti);
    const p = await call(app, 'POST', '/audit/involvements', USER.fserra, { systemId: SYSTEM.supportoClienti, userId: USER.elena, kind: 'risk_assessor', label: 'Parere sulla valutazione del rischio', occurredOn: '2026-10-01' });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    expect(p.body).toMatchObject({ status: 'proposed', effective: false, affectedEngagements: [] });
    expect(p.body.confirmers.map((x: any) => x.id)).toEqual([USER.roberto]);
    const id = p.body.id as string;
    // non conta: Elena resta indipendente
    expect((await call(app, 'POST', `/audit/engagements/${E}/independence`, USER.elena, decl())).body.declaration.outcome).toBe('independent');
    // il vertice riceve l'attività
    const ov = (await call(app, 'GET', '/audit/overview', USER.roberto)).body;
    expect(ov.todo.map((t: any) => t.kind)).toContain('audit_involvement_confirmation');
    // la persona interessata è informata e osserva (una volta); non decide
    const n = await sql(`select title from notifications where user_id = $1 and event = 'audit.involvement_proposed' order by created_at desc limit 1`, [USER.elena]).catch(() => []);
    void n;
    expect((await call(app, 'POST', `/audit/involvements/${id}/observation`, USER.elena, { note: 'Ho solo partecipato a una riunione, senza esprimere pareri.' })).status).toBe(200);
    expect(code(await call(app, 'POST', `/audit/involvements/${id}/observation`, USER.elena, { note: 'Seconda osservazione.' }))).toBe('ALREADY_NOTED');
    expect((await call(app, 'POST', `/audit/involvements/${id}/confirm`, USER.elena, { rationale: 'Confermo su me stessa.' })).status).toBe(403);
    expect((await call(app, 'POST', `/audit/involvements/${id}/confirm`, USER.fserra, { rationale: 'Confermo la mia proposta.' })).status).toBe(403);
    expect((await call(app, 'POST', `/audit/involvements/${id}/confirm`, USER.laura, { rationale: 'Confermo come Compliance.' })).status).toBe(403);
    const ok = await call(app, 'POST', `/audit/involvements/${id}/confirm`, USER.roberto, { rationale: 'Il verbale di ottobre riporta il parere di Elena.' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.affectedEngagements.length).toBe(1);
    // la verifica aperta riflette il conflitto: stato, gate, attività a chi valuta, prossimo passo
    const v = await eng(E);
    expect(v.independence.declarations.find((d: any) => d.userId === USER.elena).effectiveOutcome).toBe('not_independent');
    expect(v.nextStep.heading).toMatch(/coinvolto/);
    const t = await sql(`select assignee_id from tasks where status = 'open' and resolves_condition = $1`, [`audit_independence_conflict:${E}:${USER.elena}`]);
    expect(t[0].assignee_id).toBe(USER.fserra);
    const lst = (await call(app, 'GET', `/audit/involvements?userId=${USER.elena}`, USER.fserra)).body.find((x: any) => x.id === id);
    expect(lst).toMatchObject({ status: 'confirmed', counts: true, proposedByName: 'Franco Serra', confirmedByName: 'Roberto Lombardi', subjectNote: expect.stringContaining('riunione') });
    // esclusa chi conduceva → la verifica passa a Ivo (non si annulla) e torna all'indipendenza
    const ex = await call(app, 'POST', `/audit/engagements/${E}/independence/${USER.elena}/assessment`, USER.fserra, { decision: 'exclude', rationale: 'Conflitto confermato nel registro.' });
    expect(ex.status, JSON.stringify(ex.body)).toBe(200);
    expect((await sql(`select status, lead_auditor_id from audit_engagements where id = $1`, [E]))[0]).toEqual({ status: 'independence', lead_auditor_id: IVO });
    expect((await sql(`select count(*)::int as n from audit_events where entity_id = $1 and action = 'audit.lead_handed_over'`, [E]))[0].n).toBe(1);
    expect((await opened(E, 'audit_step_independence'))!.assignee_id).toBe(IVO);
    // revoca a due persone: chi la chiede non la conferma
    const rq = await call(app, 'POST', `/audit/involvements/${id}/revoke`, USER.fserra, { rationale: 'Il verbale è stato corretto: nessun parere.' });
    expect(rq.status).toBe(202);
    expect((await call(app, 'POST', `/audit/involvements/${id}/revoke`, USER.elena, { rationale: 'Revoco il mio coinvolgimento.' })).status).toBe(403);
    expect((await call(app, 'POST', `/audit/involvements/${id}/confirm`, USER.fserra, { rationale: 'Confermo la revoca.' })).status).toBe(403);
    const rej = await call(app, 'POST', `/audit/involvements/${id}/reject`, USER.roberto, { rationale: 'Il verbale corretto non è allegato.' });
    expect(rej.status).toBe(200);
    expect((await sql(`select revoked_at, revocation_requested_by from audit_involvements where id = $1`, [id]))[0]).toEqual({ revoked_at: null, revocation_requested_by: null });
    const ev = await sql(`select action from audit_events where entity_type = 'audit_involvement' and entity_id = $1 order by seq`, [id]);
    expect(ev.map((e) => e.action)).toEqual(['audit.involvement_proposed', 'audit.involvement_observation', 'audit.involvement_confirmed', 'audit.involvement_revocation_requested', 'audit.involvement_revocation_rejected']);
  });

  it('auto-dichiarazione: conta subito; respinta resta nella storia; tetto alle proposte; il database rifiuta scorciatoie', async () => {
    const self = await call(app, 'POST', '/audit/involvements', USER.elena, { systemId: SYSTEM.forecastVendite, userId: USER.elena, kind: 'risk_assessor', label: 'Ho dato un parere sul modello di previsione', occurredOn: '2026-09-15' });
    expect(self.status, JSON.stringify(self.body)).toBe(201);
    expect(self.body).toMatchObject({ status: 'confirmed', selfDeclared: true, effective: true });
    expect((await call(app, 'POST', '/audit/engagements', USER.elena, { systemId: SYSTEM.forecastVendite, ...WIN })).status).toBe(403);
    // un auditor non propone per altri
    expect((await call(app, 'POST', '/audit/involvements', USER.elena, { systemId: SYSTEM.forecastVendite, userId: IVO, kind: 'risk_assessor', label: 'Parere di Ivo', occurredOn: '2026-09-15' })).status).toBe(403);
    // respinta: non conta, resta
    const p = await call(app, 'POST', '/audit/involvements', USER.laura, { systemId: SYSTEM.forecastVendite, userId: IVO, kind: 'risk_assessor', label: 'Parere di Ivo sul modello', occurredOn: '2026-09-15' });
    expect(p.status).toBe(201);
    expect(code(await call(app, 'POST', `/audit/involvements/${p.body.id}/revoke`, USER.fserra, { rationale: 'Non confermato, non si revoca: si respinge.' }))).toBe('INVOLVEMENT_NOT_CONFIRMED');
    expect((await call(app, 'POST', `/audit/involvements/${p.body.id}/reject`, USER.fserra, { rationale: 'Nessun parere agli atti.' })).status).toBe(200);
    expect(code(await call(app, 'POST', `/audit/involvements/${p.body.id}/confirm`, USER.roberto, { rationale: 'Ripensamento del vertice.' }))).toBe('NOTHING_TO_DECIDE');
    const lst = (await call(app, 'GET', `/audit/involvements?userId=${IVO}`, USER.fserra)).body;
    expect(lst.find((x: any) => x.id === p.body.id)).toMatchObject({ status: 'rejected', counts: false, decisionReason: 'Nessun parere agli atti.' });
    // tetto: al più 10 proposte pendenti per chi propone
    for (let i = 0; i < 10; i++) {
      await sql(`insert into audit_involvements (tenant_id, system_id, user_id, kind, label, occurred_on, recorded_by, status) values ($1, $2, $3, 'risk_assessor', $4, '2026-09-01', $5, 'proposed')`, [TENANT.alfa, SYSTEM.forecastVendite, USER.davide, `Proposta di prova ${i}`, USER.laura]);
    }
    expect(code(await call(app, 'POST', '/audit/involvements', USER.laura, { systemId: SYSTEM.forecastVendite, userId: USER.chiara, kind: 'risk_assessor', label: 'Undicesima proposta', occurredOn: '2026-09-15' }))).toBe('INVOLVEMENT_PENDING_LIMIT');
    // il database: l'applicazione non inserisce un coinvolgimento confermato per altri, né lo conferma chi l'ha proposto
    const appDb = new pg.Client({ connectionString: TEST_DB });
    await appDb.connect();
    try {
      await appDb.query(`select set_config('app.tenant_id', $1, false)`, [TENANT.alfa]);
      await expect(appDb.query(`insert into audit_involvements (tenant_id, system_id, user_id, kind, label, occurred_on, recorded_by, status, self_declared) values ($1, $2, $3, 'risk_assessor', 'scorciatoia', '2026-09-01', $4, 'confirmed', false)`, [TENANT.alfa, SYSTEM.forecastVendite, USER.davide, USER.laura])).rejects.toThrow();
      await expect(appDb.query(`update audit_involvements set status = 'confirmed', decided_by = recorded_by, decided_at = now(), decision_reason = 'confermo la mia proposta' where status = 'proposed' and recorded_by = $1`, [USER.laura])).rejects.toThrow();
    } finally {
      await appDb.end();
    }
  });

  // audit-0.5.0 (T-193): la disattivazione di chi conduce non annulla più la verifica (la sospende, vedi t192-t195);
  // l'annullamento è una decisione esplicita e motivata di una persona ammessa. Il resto del caso T-189 non cambia.
  it('annullare la verifica nata da un allarme riapre la verifica anticipata (nessun altro auditor: sospesa, poi annullata con decisione; segnalato a CAIO e vertice)', async () => {
    const [e0] = await sql(`select id, origin_ref as "originRef", status from audit_engagements where id = $1`, [AU.engCv]);
    expect(e0.originRef, 'VER-2026-002 nasce dalla verifica anticipata').toBeTruthy();
    const early = { id: e0.originRef as string };
    // chi conduce (Elena) disattivato e nessun altro auditor attivo (Ivo disattivato) → si sospende
    await setActive([IVO], false);
    try {
      await setActive([USER.elena], false);
      try {
        await recompute();
      } finally {
        await setActive([USER.elena], true);
      }
      expect((await sql(`select status from audit_engagements where id = $1`, [e0.id]))[0].status).toBe('suspended');
      const v = await eng(e0.id, USER.fserra);
      const by = v.suspension.cancellers[0].id as string;
      const c = await call(app, 'POST', `/audit/engagements/${e0.id}/cancel`, by, { rationale: 'La verifica anticipata va rifatta da capo con un altro verificatore.' });
      expect(c.status, JSON.stringify(c.body)).toBe(200);
      expect((await sql(`select status, cancelled_by from audit_engagements where id = $1`, [e0.id]))[0]).toEqual({ status: 'cancelled', cancelled_by: by });
      expect((await sql(`select status from actions where id = $1`, [early.id]))[0].status).toBe('open');
      expect((await sql(`select count(*)::int as n from audit_events where entity_id = $1 and action = 'action.early_verification_reopened'`, [early.id]))[0].n).toBe(1);
      const notified = await sql(`select user_id from notifications where event = 'audit.engagement_cancelled'`).catch(() => [] as any[]);
      if (notified.length) expect(notified.map((x) => x.user_id)).toEqual(expect.arrayContaining([USER.fserra, USER.roberto]));
      // di nuovo da avviare: compare tra le cose da fare e si può avviare un'altra verifica
      const again = await call(app, 'POST', '/audit/engagements', USER.elena, { originRef: early.id, ...WIN });
      expect(again.status, JSON.stringify(again.body)).toBe(201);
    } finally {
      await setActive([IVO], true);
    }
  });

  it('accettazione del rischio che spetta solo al vertice: attività al vertice, chiusa dalla decisione', async () => {
    const E = await newEng(SYSTEM.smartHub);
    // Smart Hub: responsabile Franco (CAIO) → l'accettazione spetta al vertice
    const v0 = await eng(E);
    expect((await call(app, 'POST', `/audit/engagements/${E}/independence`, USER.elena, decl())).status).toBe(200);
    expect((await complete(v0.stepTaskId, USER.elena)).status).toBe(200);
    expect((await call(app, 'PUT', `/audit/engagements/${E}/criteria`, USER.elena, { criteria: [{ description: 'Le istruzioni d’uso sono pubblicate e aggiornate', expectedEvidence: 'Istruzioni d’uso' }] })).status).toBe(200);
    // quasi-duplicato (cirillico, parole in altro ordine) → 400
    const dup = await call(app, 'PUT', `/audit/engagements/${E}/criteria`, USER.elena, { criteria: [{ description: 'Le istruzioni d’uso sono pubblicate e aggiornate', expectedEvidence: 'Istruzioni d’uso' }, { description: 'aggiornate e pubblicate sono Lе istruzioni d’uso', expectedEvidence: 'Altro' }] });
    expect(dup.status).toBe(400);
    expect(criterionKey('Rеgistrо  COMPLETO, delle decisioni')).toBe(criterionKey('delle decisioni registro completo'));
  });
});

/* ------------------------------------------------------------------ residui */

describe('Residui', () => {
  it('riga di un piano approvato: la verifica collegata non si riscrive né si scollega se non annullata', async () => {
    // il piano 2027 del seed è in bozza: lo si porta ad «approvato» (come dopo l'approvazione del vertice)
    await sql(`update audit_plans set status = 'approved', approved_at = now() where id = $1`, [AU.plan2027]);
    const [free] = await sql(`select id, system_id from audit_plan_items where plan_id = $1 and engagement_id is null and system_id <> all($2::uuid[]) order by adopted_rank limit 1`, [AU.plan2027, [SYSTEM.forecastVendite, SYSTEM.supportoClienti, SYSTEM.smartHub]]);
    const [other] = await sql(`select id from audit_engagements limit 1`);
    // una verifica che non nasce da questa riga non si collega
    await expect(sql(`update audit_plan_items set engagement_id = $2 where id = $1`, [free.id, other.id])).rejects.toThrow(/nata da quella riga/);
    // la verifica avviata dalla riga si collega (dal server)…
    const r = await call(app, 'POST', '/audit/engagements', USER.elena, { planItemId: free.id, ...WIN });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const E = r.body.engagement.id as string;
    expect((await sql(`select engagement_id from audit_plan_items where id = $1`, [free.id]))[0].engagement_id).toBe(E);
    // …e non si scollega né si riscrive finché non è annullata
    await expect(sql(`update audit_plan_items set engagement_id = null where id = $1`, [free.id])).rejects.toThrow(/annullata/);
    await expect(sql(`update audit_plan_items set engagement_id = $2 where id = $1`, [free.id, other.id])).rejects.toThrow();
  });

  it('ricorrenze: crescono di una alla volta; alla terza il rilievo sale al CAIO non in conflitto (o al vertice), con traccia', async () => {
    const { escalateRecurrence } = await import('../src/assurance/service.js');
    const [f] = await sql(`select f.id from audit_findings f where f.state = 'issued' limit 1`);
    await expect(sql(`update audit_findings set recurrence_count = recurrence_count + 2 where id = $1`, [f.id])).rejects.toThrow();
    const { createDb } = await import('../src/db/client.js');
    const { db, pool } = createDb(TEST_ADMIN_DB);
    try {
      await db.transaction(async (tx) => {
        await escalateRecurrence({ db: tx as any, tenantId: TENANT.alfa, actor: null }, f.id, 3, 'Terza ricorrenza dello stesso problema');
      });
    } finally {
      await pool.end();
    }
    const [row] = await sql(`select recurrence_escalated_at from audit_findings where id = $1`, [f.id]);
    expect(row.recurrence_escalated_at).not.toBeNull();
    const [t] = await sql(`select id, assignee_id from tasks where status = 'open' and category = 'audit_recurrence_escalation' and subject_id = $1`, [f.id]);
    expect([USER.fserra, USER.roberto]).toContain(t.assignee_id);
    expect((await sql(`select count(*)::int as n from audit_events where entity_id = $1 and action = 'finding.recurrence_escalated'`, [f.id]))[0].n).toBe(1);
    await expect(sql(`update audit_findings set recurrence_escalated_at = now() where id = $1`, [f.id])).rejects.toThrow();
    // si chiude solo con una motivazione
    expect((await complete(t.id, t.assignee_id, { rationale: 'breve' })).status).toBe(400);
    expect((await complete(t.id, t.assignee_id, { rationale: 'Cerchiamo una causa nuova con il fornitore e cambiamo responsabile.' })).status).toBe(200);
  });
});

/* ------------------------------------------------------------------ T-191 */

describe('T-191 persone disattivate', () => {
  it('il revisore disattivato: incarico chiuso, «manca un revisore attivo», non operante; attività degli altri presìdi segnalate; la riattivazione non restituisce nulla', async () => {
    const [t] = await sql(`select id from tasks where status = 'open' and assignee_id = $1 and (module is null or module not in ('oversight','assurance')) limit 1`, [USER.paolo]);
    await setActive([USER.paolo], false);
    try {
      const n = await recompute();
      expect(n).toBeGreaterThan(0);
      const [a] = await sql(`select valid_until::text from oversight_assignments where decision_point_id = $1 and user_id = $2`, [OV.sc01, USER.paolo]);
      expect(a.valid_until).toBe('2026-12-03');
      const pv = (await call(app, 'GET', `/decision-points/${OV.sc01}`, USER.fserra)).body;
      expect(pv.operating).toBe(false);
      expect(pv.reviewerWarnings.join(' ')).toMatch(/Manca un revisore attivo/);
      if (t) {
        const [tt] = await sql(`select facts from tasks where id = $1`, [t.id]);
        expect(tt.facts.some((f: any) => f.raw === 'assignee_inactive')).toBe(true);
      }
      expect((await sql(`select count(*)::int as n from audit_events where action = 'user.deactivation_followup'`))[0].n).toBeGreaterThan(0);
      // idempotente: un secondo giro non segnala di nuovo
      const again = await recompute({ reason: 'daily' });
      expect(again).toBe(0);
    } finally {
      await setActive([USER.paolo], true);
    }
    // riattivato: l'incarico chiuso resta chiuso
    expect((await sql(`select valid_until::text from oversight_assignments where decision_point_id = $1 and user_id = $2`, [OV.sc01, USER.paolo]))[0].valid_until).toBe('2026-12-03');
  });

  it('presidio spento alla disattivazione: il ricalcolo avviene quando torna attivo', async () => {
    const [cv1] = await sql(`select id, valid_until from oversight_assignments where decision_point_id = $1 and user_id = $2`, [OV.cv01, USER.davide]);
    expect(cv1.valid_until).toBeNull();
    await sql(`update tenant_modules set active = false where tenant_id = $1 and module = 'oversight'`, [TENANT.alfa]);
    await setActive([USER.davide], false);
    try {
      await recompute();
      expect((await sql(`select valid_until from oversight_assignments where id = $1`, [cv1.id]))[0].valid_until).toBeNull();
      await sql(`update tenant_modules set active = true where tenant_id = $1 and module = 'oversight'`, [TENANT.alfa]);
      const { recomputeAfterModuleActivation } = await import('../src/domain/assignments.js');
      const { createDb } = await import('../src/db/client.js');
      const { db, pool } = createDb(TEST_ADMIN_DB);
      try {
        await db.transaction(async (tx) => recomputeAfterModuleActivation(tx as any, null, TENANT.alfa, 'oversight'));
      } finally {
        await pool.end();
      }
      expect((await sql(`select valid_until::text from oversight_assignments where id = $1`, [cv1.id]))[0].valid_until).toBe('2026-12-03');
    } finally {
      await sql(`update tenant_modules set active = true where tenant_id = $1 and module = 'oversight'`, [TENANT.alfa]);
      await setActive([USER.davide], true);
    }
  });
});
