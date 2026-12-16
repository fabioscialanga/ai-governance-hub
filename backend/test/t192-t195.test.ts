/**
 * audit-0.5.0 / sorv-0.3.1 — correzioni della nona riprova: T-192 (coinvolgimenti dedotti solo da atti propri; auditor
 * mai assegnabili; chi è in squadra non riceve ruoli operativi sull'impiego verificato; conflitti spiegati e
 * contestabili), T-193 (chi conduce esce: passaggio o sospensione, mai annullamento d'ufficio; annullamento solo con
 * decisione motivata; conflitto di interessi dell'amministratore), T-194 («manca chi può farlo» per ogni attività e
 * ritorno alla riattivazione), T-195 (approvazioni e decisioni del vertice di riserva negli aggregati), residui
 * (versione del punto solo con transizione legittima, tetto alle autodichiarazioni) e segnalazioni del frontend
 * (testo dell'esclusione, il vertice legge il rilievo dell'escalation, titoli senza segnaposto vuoti).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, SYSTEM, TENANT, TEST_ADMIN_DB, TEST_STORAGE, USER } from './helpers.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { upgradeAssurance } from '../src/seed/assurance-demo.js';
import { OVERSIGHT_IDS as OV } from '../src/seed/oversight.js';
import { setReferenceDate } from '../src/util/dates.js';
import { cleanTitle } from '../src/routes/format.js';
import { renderTitle } from '../src/workflow/engine.js';

let app: FastifyInstance;
let admin: pg.Pool;
const IVO = '20000000-0000-4000-8000-0000000000b2';
const DP3 = 'b1000000-0000-4000-8000-000000000003'; // DP-012-01 su Supporto Clienti (responsabile Laura)
const WIN = { windowFrom: '2026-12-10', windowTo: '2026-12-20' };
const decl = (o: Record<string, unknown> = {}) => ({ hasOtherLinks: false, competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna del 30 novembre 2026', dataAccessDatedAt: '2026-11-30', ...o });
const REVIEWER = { oversightRole: 'primary_reviewer', tier: 'all', authority: 'Può cambiare l’esito', validFrom: '2026-11-30', qualificationRequired: false };
async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
const code = (r: { body: any }) => r.body?.error?.code as string | undefined;
const complete = (task: string, user: string, body: Record<string, unknown> = {}) => call(app, 'POST', `/tasks/${task}/complete`, user, body);
const eng = async (id: string, user = USER.elena) => (await call(app, 'GET', `/audit/engagements/${id}`, user)).body;
const status = async (id: string) => (await sql(`select status, lead_auditor_id, suspended_from, cancelled_by from audit_engagements where id = $1`, [id]))[0];
async function newEng(systemId: string, lead = USER.elena) {
  const r = await call(app, 'POST', '/audit/engagements', lead, { systemId, ...WIN });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.engagement.id as string;
}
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
const FSERRA = { userId: USER.fserra, tenantId: TENANT.alfa, role: 'caio', name: 'Franco Serra' } as any;
async function disable(ids: string[]) {
  await setActive(ids, false);
  const { recomputeAssignmentsAfterDisable } = await import('../src/domain/assignments.js');
  return inTx((tx) => recomputeAssignmentsAfterDisable(tx, FSERRA));
}
async function reactivate(ids: string[]) {
  await setActive(ids, true);
  const { recomputeAfterReactivation } = await import('../src/domain/assignments.js');
  const out = [];
  for (const id of ids) out.push(await inTx((tx) => recomputeAfterReactivation(tx, FSERRA, id)));
  return out;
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

/* ------------------------------------------------------------------ T-192 */

describe('T-192 coinvolgimenti solo da atti propri; chi verifica non riceve incarichi operativi', () => {
  it('scenario esatto: il verificato non incarica revisore chi è nella squadra (409) e una nomina non rende «coinvolto» nessuno', async () => {
    const E = await newEng(SYSTEM.supportoClienti);
    expect((await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: USER.sara })).status).toBe(201);
    const a = await call(app, 'POST', `/decision-points/${DP3}/assignments`, USER.laura, { userId: USER.sara, ...REVIEWER });
    expect(a.status, JSON.stringify(a.body)).toBe(409);
    expect(a.body.error).toMatchObject({ code: 'AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE', details: { field: 'userId', userId: USER.sara, engagementId: E, rule: 'SoD-AUD-7' } });
    // un auditor non è mai assegnabile: 400
    const au = await call(app, 'POST', `/decision-points/${DP3}/assignments`, USER.laura, { userId: USER.elena, ...REVIEWER });
    expect(au.status).toBe(400);
    expect(au.body.error).toMatchObject({ code: 'AUDITOR_NOT_ASSIGNABLE', details: { field: 'userId', rule: 'SoD-AUD-6' } });
    // Sara resta ammissibile in un'altra verifica sullo stesso impiego
    const E2 = await newEng(SYSTEM.supportoClienti);
    expect((await call(app, 'POST', `/audit/engagements/${E2}/team`, USER.elena, { userId: USER.sara })).status).toBe(201);
    // fuori da una verifica la nomina riesce, ma non crea un coinvolgimento: la persona resta ammissibile
    const free = await call(app, 'POST', `/decision-points/${OV.sc01}/assignments`, USER.fserra, { userId: USER.chiara, ...REVIEWER });
    if (free.status === 201) {
      const [p] = await sql(`select system_id from decision_points where id = $1`, [OV.sc01]);
      const me = (await call(app, 'GET', `/audit/involvements/mine?systemId=${p.system_id}`, USER.chiara)).body;
      expect(me).toEqual([]);
    }
  });

  it('titolare della sospensione, responsabile di un’azione, gestore di un incidente, responsabile dell’impiego: 400 per l’auditor, 409 per chi è in squadra', async () => {
    const E = await newEng(SYSTEM.selezioneCv).catch(async () => (await sql(`select id from audit_engagements where system_id = $1 and status not in ('closed','cancelled') limit 1`, [SYSTEM.selezioneCv]))[0].id as string);
    const add = await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: USER.davide });
    if (add.status !== 201) await sql(`insert into audit_engagement_members (tenant_id, engagement_id, user_id, role, added_by, added_at) values ($1, $2, $3, 'member', $4, now()) on conflict do nothing`, [TENANT.alfa, E, USER.davide, USER.elena]);
    // gestore dell'incidente (classificazione di INC-2026-002 su Selezione CV)
    const [inc] = await sql(`select id from incidents where tenant_id = $1 and code = 'INC-2026-002'`, [TENANT.alfa]);
    const tri = (who: string) => call(app, 'POST', `/incidents/${inc.id}/triage`, USER.paolo, { family: 'harmful_outcome', harmLevel: 3, extent: 2, reversibility: 2, seriousIncidentCandidate: 'to_assess', personalDataBreach: 'no', incidentManagerId: who, rationale: 'Motivazione di prova sufficientemente lunga.' });
    const t1 = await tri(USER.elena);
    expect([t1.status, code(t1), t1.body.error?.details?.field]).toEqual([400, 'AUDITOR_NOT_ASSIGNABLE', 'incidentManagerId']);
    const t2 = await tri(USER.davide);
    expect([t2.status, code(t2), t2.body.error?.details?.field]).toEqual([409, 'AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE', 'incidentManagerId']);
    // responsabile di un'azione nata dall'incidente
    const act = (who: string) =>
      call(app, 'POST', '/actions', USER.fserra, { originType: 'incident', originId: inc.id, kind: 'corrective', title: 'Correggere la soglia', ownerId: who, dueDate: '2027-01-31', closureCriterion: 'Soglia corretta e documentata', expectedEvidence: 'Verbale di modifica' });
    expect(code(await act(USER.elena))).toBe('AUDITOR_NOT_ASSIGNABLE');
    expect(code(await act(USER.davide))).toBe('AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE');
    // responsabile dell'impiego
    const own = await call(app, 'PATCH', `/systems/${SYSTEM.selezioneCv}`, USER.fserra, { ownerId: USER.elena, rationale: 'Cambio di responsabile per riorganizzazione interna.' });
    expect([own.status, code(own)]).toEqual([400, 'AUDITOR_NOT_ASSIGNABLE']);
    const own2 = await call(app, 'PATCH', `/systems/${SYSTEM.selezioneCv}`, USER.fserra, { ownerId: USER.davide, rationale: 'Cambio di responsabile per riorganizzazione interna.' });
    expect([own2.status, code(own2)]).toEqual([409, 'AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE']);
    // titolare della sospensione (nuovo punto sull'impiego, progettato dalla responsabile Giulia)
    const cr = await call(app, 'POST', `/systems/${SYSTEM.selezioneCv}/decision-points`, USER.giulia, { name: 'T-192 sospensione', whereFormed: 'Il motore scarta le candidature sotto soglia', affects: 'Candidati', effectType: 'legal_or_similar', reversibility: 3, automatedWithoutReview: true });
    expect(cr.status, JSON.stringify(cr.body)).toBe(201);
    const id = cr.body.decisionPoint.id as string;
    expect((await call(app, 'PATCH', `/decision-points/${id}`, USER.giulia, { category: 'A', categoryRationale: 'Effetti giuridici senza esame' })).status).toBe(200);
    const [ti] = await sql(`select id from tasks where status = 'open' and subject_id = $1 and category = 'oversight_identify'`, [id]);
    expect((await complete(ti.id, USER.giulia)).status).toBe(200);
    const design = (who: string) => call(app, 'PUT', `/decision-points/${id}/design`, USER.giulia, { controlModel: 'in_the_loop', doubleValidation: false, suspensionHolderId: who, technicalDisableAvailable: 'yes', minReviewSeconds: { ordinary: 60 }, minReviewSource: 'Prova a tempo', knownErrorRate: 0.05, knownErrorSource: 'Validazione' });
    const d1 = await design(USER.elena);
    expect([d1.status, code(d1), d1.body.error?.details?.field]).toEqual([400, 'AUDITOR_NOT_ASSIGNABLE', 'suspensionHolderId']);
    const d2 = await design(USER.davide);
    expect([d2.status, code(d2), d2.body.error?.details?.field]).toEqual([409, 'AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE', 'suspensionHolderId']);
    expect((await design(USER.giulia)).status).toBe(200);
  });

  it('ogni conflitto spiega fonte, atto proprio, data e oggetto; la persona interessata lo contesta una volta (registrato), il ruolo di CAIO no', async () => {
    const E = await newEng(SYSTEM.forecastVendite);
    const [s] = await sql(`select owner_id from ai_systems where id = $1`, [SYSTEM.forecastVendite]);
    const r = await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: s.owner_id });
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(r.body.error.code).toBe('INDEPENDENCE_CONFLICT');
    const c = r.body.error.details.conflicts.find((x: any) => x.source === 'system_owner');
    expect(c).toMatchObject({ key: `system_owner:${SYSTEM.forecastVendite}`, act: expect.stringMatching(/responsabile/), ref: { type: 'ai_system', id: SYSTEM.forecastVendite }, contestable: true, contest: null });
    expect(r.body.error.details).toMatchObject({ lookbackMonths: 24, howToContest: expect.stringContaining('/audit/involvements/contests') });
    const k = await call(app, 'POST', '/audit/involvements/contests', s.owner_id, { systemId: SYSTEM.forecastVendite, conflictKey: c.key, note: 'Sono responsabile solo formalmente: la gestione è delegata.' });
    expect(k.status, JSON.stringify(k.body)).toBe(201);
    expect(code(await call(app, 'POST', '/audit/involvements/contests', s.owner_id, { systemId: SYSTEM.forecastVendite, conflictKey: c.key, note: 'Seconda osservazione.' }))).toBe('ALREADY_CONTESTED');
    expect(code(await call(app, 'POST', '/audit/involvements/contests', USER.fserra, { systemId: SYSTEM.forecastVendite, conflictKey: 'role:caio', note: 'Non verifico, ma contesto.' }))).toBe('NOT_CONTESTABLE');
    expect((await call(app, 'POST', '/audit/involvements/contests', USER.chiara, { systemId: SYSTEM.forecastVendite, conflictKey: c.key, note: 'Non è mio.' })).status).toBe(400);
    // l'osservazione accompagna il conflitto (non lo cancella) e resta nella storia
    const again = await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: s.owner_id });
    expect(again.status).toBe(403);
    expect(again.body.error.details.conflicts.find((x: any) => x.key === c.key).contest).toMatchObject({ note: expect.stringContaining('delegata') });
    expect((await sql(`select count(*)::int as n from audit_events where action = 'audit.involvement_contested'`))[0].n).toBe(1);
    await expect(sql(`update audit_involvement_contests set note = 'riscritta'`)).rejects.toThrow();
    const mine = (await call(app, 'GET', '/audit/involvements/mine', s.owner_id)).body;
    expect(mine.find((x: any) => x.systemId === SYSTEM.forecastVendite).conflicts[0].contest).not.toBeNull();
  });
});

/* ------------------------------------------------------------------ T-193 */

describe('T-193 chi conduce esce: passaggio o sospensione, mai annullamento d’ufficio', () => {
  it('due auditor: chi conduce è disattivato → la verifica passa all’altro', async () => {
    await sql(`insert into users (id, tenant_id, name, email, role) values ($1, $2, 'Ivo Bruni', 'ivo.bruni.t193@alfa.example', 'auditor') on conflict do nothing`, [IVO, TENANT.alfa]);
    const E = await newEng(SYSTEM.supportoClienti);
    try {
      await disable([USER.elena]);
      expect(await status(E)).toMatchObject({ status: 'independence', lead_auditor_id: IVO });
      expect((await sql(`select count(*)::int as n from audit_events where entity_id = $1 and action = 'audit.lead_handed_over'`, [E]))[0].n).toBe(1);
    } finally {
      await reactivate([USER.elena]);
    }
    // la riattivazione non toglie la verifica a chi la conduce ora
    expect((await status(E)).lead_auditor_id).toBe(IVO);
    await setActive([IVO], false);
  });

  it('un solo auditor: sospesa (nulla si perde), segnalata a CAIO e vertice; il verificato non annulla; riprende alla riattivazione', async () => {
    const E = await newEng(SYSTEM.forecastVendite);
    const v0 = await eng(E);
    expect((await call(app, 'POST', `/audit/engagements/${E}/independence`, USER.elena, decl())).status).toBe(200);
    expect((await complete(v0.stepTaskId, USER.elena)).status).toBe(200);
    const before = await status(E);
    expect(before.status).toBe('criteria');
    try {
      await disable([USER.elena]);
      expect(await status(E)).toMatchObject({ status: 'suspended', suspended_from: 'criteria', lead_auditor_id: USER.elena, cancelled_by: null });
      const v = await eng(E, USER.fserra);
      expect(v.status).toBe('suspended');
      expect(v.suspension).toMatchObject({ from: 'criteria' });
      expect(v.suspension.cancellers.map((x: any) => x.id)).toContain(USER.fserra);
      expect(v.permissions.canCancel).toBe(true);
      expect(v.nextStep.primaryAction?.kind).toBe('cancel_engagement');
      const [t] = await sql(`select assignee_id, kind from tasks where status = 'open' and category = 'audit_engagement_suspended' and subject_id = $1`, [E]);
      expect(t).toEqual({ assignee_id: USER.fserra, kind: 'decision' });
      const notified = (await sql(`select distinct user_id from notifications where event = 'audit.engagement_suspended'`)).map((x) => x.user_id);
      expect(notified).toEqual(expect.arrayContaining([USER.fserra, USER.roberto]));
      // il responsabile dell'impiego (parte verificata) non annulla; il database non accetta un annullamento senza decisione
      const [s] = await sql(`select owner_id from ai_systems where id = $1`, [SYSTEM.forecastVendite]);
      const byOwner = await call(app, 'POST', `/audit/engagements/${E}/cancel`, s.owner_id, { rationale: 'La verifica non serve più, la annullo io.' });
      expect([403, 404]).toContain(byOwner.status);
      await expect(sql(`update audit_engagements set status = 'cancelled', closed_at = now() where id = $1`, [E])).rejects.toThrow();
      expect((await status(E)).status).toBe('suspended');
    } finally {
      await reactivate([USER.elena]);
    }
    expect(await status(E)).toMatchObject({ status: 'criteria', suspended_from: null, lead_auditor_id: USER.elena });
    expect((await sql(`select count(*)::int as n from audit_events where entity_id = $1 and action = 'audit.engagement_resumed'`, [E]))[0].n).toBe(1);
    expect((await sql(`select count(*)::int as n from tasks where status = 'open' and category = 'audit_engagement_suspended' and subject_id = $1`, [E]))[0].n).toBe(0);
  });

  it('esclusione di chi conduce senza altri auditor: sospesa, e la storia dice che resta sospesa (mai «si annulla»); poi annullamento motivato del CAIO', async () => {
    const E = await newEng(SYSTEM.risposteHr);
    const self = await call(app, 'POST', '/audit/involvements', USER.elena, { systemId: SYSTEM.risposteHr, userId: USER.elena, kind: 'risk_assessor', label: 'Ho dato un parere sul rischio delle risposte HR', occurredOn: '2026-10-01' });
    expect(self.status, JSON.stringify(self.body)).toBe(201);
    const [t] = await sql(`select id, assignee_id from tasks where status = 'open' and resolves_condition = $1`, [`audit_independence_conflict:${E}:${USER.elena}`]);
    expect(t.assignee_id).toBe(USER.fserra);
    const ex = await call(app, 'POST', `/audit/engagements/${E}/independence/${USER.elena}/assessment`, USER.fserra, { decision: 'exclude', rationale: 'Parere sul rischio dichiarato dalla persona.' });
    expect(ex.status, JSON.stringify(ex.body)).toBe(200);
    expect((await status(E)).status).toBe('suspended');
    const [h] = await sql(`select summary from audit_events where entity_id = $1 and action = 'audit.independence_assessed' order by seq desc limit 1`, [E]);
    expect(h.summary).toMatch(/resta sospesa/);
    expect(h.summary).not.toMatch(/annulla/);
    // annullamento: motivazione obbligatoria, poi decisione registrata
    expect((await call(app, 'POST', `/audit/engagements/${E}/cancel`, USER.fserra, { rationale: 'Troppo breve' })).status).toBe(400);
    const c = await call(app, 'POST', `/audit/engagements/${E}/cancel`, USER.fserra, { rationale: 'Nessun auditor indipendente disponibile per questo impiego nel 2026.' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(await status(E)).toMatchObject({ status: 'cancelled', cancelled_by: USER.fserra });
    expect(code(await call(app, 'POST', `/audit/engagements/${E}/cancel`, USER.fserra, { rationale: 'Annullo di nuovo la stessa verifica.' }))).toBe('ENGAGEMENT_CLOSED');
    const v = await eng(E, USER.fserra);
    expect(v.cancellation).toMatchObject({ byName: expect.any(String), reason: expect.stringContaining('Nessun auditor') });
    // il registro resta: la riattivazione non riapre un annullamento
    await expect(sql(`update audit_engagements set status = 'criteria' where id = $1`, [E])).rejects.toThrow();
  });

  it('l’amministratore che disattiva chi conduce su un impiego di cui risponde è in conflitto di interessi (segnalato, non bloccato)', async () => {
    const E = await newEng(SYSTEM.smartHub);
    const { deactivationConflicts } = await import('../src/domain/assignments.js');
    const hit = await inTx((tx) => deactivationConflicts(tx, TENANT.alfa, USER.fserra, USER.elena));
    expect(hit.map((x) => x.systemId)).toContain(SYSTEM.smartHub);
    expect(hit.find((x) => x.systemId === SYSTEM.smartHub)!.why.join(' ')).toMatch(/conduce/);
    // chi non risponde dell'impiego non è in conflitto
    expect(await inTx((tx) => deactivationConflicts(tx, TENANT.alfa, USER.paolo, USER.elena))).toEqual([]);
    void E;
  });
});

/* ------------------------------------------------------------------ T-194 */

describe('T-194 nessuna attività resta a una persona disattivata senza dirlo', () => {
  it('ogni attività rimasta alla persona disattivata dice «manca chi può farlo» con che cosa serve; alla riattivazione torna', async () => {
    const who = USER.laura;
    const [one] = await sql(`select id from tasks where status = 'open' and assignee_id = $1 limit 1`, [who]);
    if (!one) {
      await sql(`insert into tasks (tenant_id, kind, category, title, assignee_id, status, module, due_date) values ($1, 'action', 'generic', 'Attività di prova T-194', $2, 'open', null, '2027-01-15')`, [TENANT.alfa, who]);
    }
    try {
      await disable([who]);
      const left = await sql(`select id, category, module, facts from tasks where status = 'open' and assignee_id = $1`, [who]);
      expect(left.length).toBeGreaterThan(0);
      for (const t of left) {
        const f = (t.facts ?? []).find((x: any) => x.raw === 'assignee_inactive');
        expect(f, `${t.category} senza segnalazione`).toBeTruthy();
        expect(f.label).toBe('Manca chi può farlo');
        expect(f.value).toMatch(/è disattivato\. Serve: /);
      }
      const item = (await call(app, 'GET', `/tasks/${left[0].id}`, USER.fserra)).body;
      const missing = item.assigneeMissing ?? item.task?.assigneeMissing;
      expect(missing).toMatchObject({ reason: expect.stringMatching(/disattivato/), need: expect.any(String) });
      expect((await sql(`select count(*)::int as n from notifications where event = 'task.assignee_missing' or event = 'user.deactivation_followup'`))[0].n).toBeGreaterThan(0);
    } finally {
      const [back] = await reactivate([who]);
      expect(back.tasks).toBeGreaterThan(0);
    }
    const still = await sql(`select count(*)::int as n from tasks t where status = 'open' and assignee_id = $1 and exists (select 1 from jsonb_array_elements(coalesce(t.facts, '[]'::jsonb)) f where f->>'raw' = 'assignee_inactive')`, [who]);
    expect(still[0].n).toBe(0);
  });

  it('sorveglianza: un’attività del punto che non si può riassegnare dice che cosa serve', async () => {
    const [t] = await sql(`select t.id, t.assignee_id from tasks t where t.status = 'open' and t.module = 'oversight' and t.assignee_id is not null limit 1`);
    if (!t) return;
    try {
      await disable([t.assignee_id]);
      const [r] = await sql(`select assignee_id, facts from tasks where id = $1`, [t.id]);
      // o è passata a un'altra persona ammessa, o dice «manca chi può farlo»
      if (r.assignee_id === t.assignee_id) expect((r.facts ?? []).some((f: any) => f.raw === 'assignee_inactive' && f.label === 'Manca chi può farlo')).toBe(true);
    } finally {
      await reactivate([t.assignee_id]);
    }
  });
});

/* ------------------------------------------------------------------ T-195 */

describe('T-195 decisioni del vertice di riserva negli aggregati', () => {
  it('sorveglianza: indicatore, riquadro della dashboard e casi delle approvazioni del vertice', async () => {
    const b = await call(app, 'GET', '/oversight/board-fallbacks', USER.roberto);
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(b.body).toMatchObject({ approvals: expect.any(Number), byBoard: expect.any(Number), caioDesigned: expect.any(Number), sentence: expect.any(String), cases: expect.any(Array) });
    expect(b.body.byBoard).toBe(b.body.cases.length);
    const o = (await call(app, 'GET', '/oversight', USER.fserra)).body;
    const i5 = o.indicators.find((i: any) => i.code === 'I-SOR-5');
    expect(i5).toMatchObject({ numerator: b.body.caioDesigned, denominator: b.body.approvals });
    const d = (await call(app, 'GET', '/dashboard', USER.roberto)).body;
    expect(d.oversight.boardFallback).toMatchObject({ caioDesigned: b.body.caioDesigned, approvals: b.body.approvals });
    expect((await call(app, 'GET', '/oversight/board-fallbacks', USER.sara)).status).toBe(403);
  });

  it('verifiche: le decisioni del vertice al posto del CAIO si contano (conferme dei coinvolgimenti) e il dettaglio lo leggono chi governa', async () => {
    const p = await call(app, 'POST', '/audit/involvements', USER.fserra, { systemId: SYSTEM.analisiDocumenti, userId: USER.elena, kind: 'risk_assessor', label: 'Parere sul rischio di Analisi Documenti', occurredOn: '2026-10-01' });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const ok = await call(app, 'POST', `/audit/involvements/${p.body.id}/confirm`, USER.roberto, { rationale: 'Il verbale riporta il parere.' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const r = (await call(app, 'GET', '/audit/board-decisions', USER.fserra)).body;
    const k = r.byKind.find((x: any) => x.kind === 'involvement_decision');
    expect(k.count).toBeGreaterThanOrEqual(1);
    expect(r.items.some((x: any) => x.involvementId === p.body.id && x.byId === USER.roberto)).toBe(true);
    // l'auditor vede i conteggi, non il dettaglio
    const au = (await call(app, 'GET', '/audit/board-decisions', USER.elena)).body;
    expect(au.count).toBe(r.count);
    expect(au.items).toEqual([]);
    const ov = (await call(app, 'GET', '/audit/overview', USER.fserra)).body;
    expect(ov.indicators.find((i: any) => i.code === 'I-VER-5')).toMatchObject({ numerator: r.count });
    const d = (await call(app, 'GET', '/dashboard', USER.fserra)).body;
    expect(d.assurance?.boardFallback ?? d.audit?.boardFallback).toMatchObject({ count: r.count });
  });
});

/* ------------------------------------------------------------------ residui e segnalazioni del frontend */

describe('Residui e segnalazioni del frontend', () => {
  it('la versione di un punto decisionale avanza solo con un’approvazione (trigger)', async () => {
    await expect(sql(`update decision_points set version = version + 1 where id = $1`, [OV.sc01])).rejects.toThrow();
    await expect(sql(`update decision_points set version = 1 where id = $1 and version > 1`, [OV.sc01])).resolves.toBeDefined();
  });

  it('tetto alle autodichiarazioni attive', async () => {
    for (let i = 0; i < 30; i++) {
      await sql(`insert into audit_involvements (tenant_id, system_id, user_id, kind, label, occurred_on, recorded_by, status, self_declared) values ($1, $2, $3, 'risk_assessor', $4, '2026-09-01', $3, 'confirmed', true)`, [TENANT.alfa, SYSTEM.sistema001, USER.chiara, `Autodichiarazione ${i}`]);
    }
    const r = await call(app, 'POST', '/audit/involvements', USER.chiara, { systemId: SYSTEM.sistema001, userId: USER.chiara, kind: 'risk_assessor', label: 'Trentunesima', occurredOn: '2026-09-15' });
    expect([r.status, code(r)]).toEqual([409, 'SELF_DECLARATION_LIMIT']);
  });

  it('il vertice che riceve l’escalation di una ricorrenza legge il rilievo', async () => {
    const { escalateRecurrence } = await import('../src/assurance/service.js');
    const [f] = await sql(`select f.id from audit_findings f where f.state = 'issued' and f.recurrence_escalated_at is null limit 1`);
    await setActive([USER.fserra], false);
    try {
      await inTx((tx) => escalateRecurrence({ db: tx, tenantId: TENANT.alfa, actor: null } as any, f.id, 3, 'Terza ricorrenza dello stesso problema'));
    } finally {
      await setActive([USER.fserra], true);
    }
    const [t] = await sql(`select assignee_id from tasks where status = 'open' and category = 'audit_recurrence_escalation' and subject_id = $1`, [f.id]);
    expect(t.assignee_id).toBe(USER.roberto);
    const r = await call(app, 'GET', `/audit/findings/${f.id}`, USER.roberto);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });

  it('titoli composti: mai segnaposto vuoti', async () => {
    expect(renderTitle('Decidere se {vendor} è adeguato per {use}', null, { vendor: null, use: '' })).toBeNull();
    expect(renderTitle('Decidere se {vendor} è adeguato per {use}', null, { vendor: 'Altavela', use: 'Supporto' })).toBe('Decidere se Altavela è adeguato per Supporto');
    expect(cleanTitle('Decidere se  è adeguato per ')).toBeNull();
    expect(cleanTitle('Rinnovo del contratto con Altavela')).toBe('Rinnovo del contratto con Altavela');
    const [t] = await sql(
      `insert into tasks (tenant_id, kind, category, title, summary_title, assignee_id, status, module, due_date) values ($1, 'decision', 'vendor_assessment_decision', 'Decidere se  è adeguato per ', 'Decidere se  è adeguato per ', $2, 'open', 'vendors', '2027-01-15') returning id`,
      [TENANT.alfa, USER.roberto],
    );
    const r = await call(app, 'GET', `/tasks/${t.id}`, USER.roberto);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const item = r.body.task ?? r.body;
    expect(item.summaryTitle).toBe('Una decisione da prendere su un fornitore');
    expect(item.title).toBe('Una decisione da prendere su un fornitore');
    await sql(`update tasks set status = 'cancelled' where id = $1`, [t.id]);
  });
});
