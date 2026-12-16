/** MVP 3, tappa 1 (fondamenta): popolazione, verifiche, concessione, riesame, visibilità, soglia, politica, presidio. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { activateRegister, addPerson, call, freshApp, MVP3_DB, RAT, roleId, S, T, U, withPg } from './helpers.js';
import { createDb, withTenant } from '../src/db/client.js';
import { onSystemChanged } from '../src/mvp3/people/service.js';
import { computeQualifiedRoles } from '../src/mvp3/people/population.js';

let app: FastifyInstance;
let OVERSIGHT: string; // Operatore di sorveglianza
let REVIEWER: string; // Revisore delle decisioni
let p1: any; // sorvegliante di Selezione CV
let davideRow: any; // Davide (utente HR) come revisore delle decisioni

beforeAll(async () => {
  app = await freshApp();
  await activateRegister(app);
  OVERSIGHT = await roleId(app, 'Operatore di sorveglianza');
  REVIEWER = await roleId(app, 'Revisore delle decisioni');
});
afterAll(async () => {
  await app?.close();
});

const dec = (task: string, user: string, action = 'approve') => call(app, 'POST', `/tasks/${task}/decision`, user, { action, rationale: RAT });
/** Conferma del testimone (HR assegnatario) e attività di concessione che ne nasce. */
async function witnessThenGrant(confirmationTaskId: string, personRoleId: string): Promise<string> {
  const w = await call(app, 'GET', `/tasks/${confirmationTaskId}`, U.davide);
  expect(w.body.category).toBe('assessment_witness_confirmation');
  expect(w.body.actionLabels).toMatchObject({ approve: 'Confermo la verifica', reject: 'Non la confermo' });
  expect((await dec(confirmationTaskId, w.body.assigneeId)).status).toBe(200);
  const gc = await call(app, 'GET', `/people/person-roles/${personRoleId}/grant-conditions`, U.davide);
  expect(gc.body.taskId).toBeTruthy();
  return gc.body.taskId;
}
const assess = (pr: string, user: string, body: Record<string, unknown>) =>
  call(app, 'POST', `/people/person-roles/${pr}/assessments`, user, {
    method: 'practical',
    assessedOn: '2026-11-20',
    passed: true,
    evidenceKind: 'internal_documented_test',
    documentReference: 'Verbale prova pratica n. 12',
    assessorUserId: U.laura,
    ...body,
  });

describe('ruoli: criticità calcolata e metodi ammessi', () => {
  it('l\'autovalutazione non è mai un metodo; per i sorveglianti solo osservazione o prova pratica', async () => {
    const self = await call(app, 'POST', '/people/role-profiles', U.davide, { name: 'X', family: 'use', isOversight: false, decidesOnPersons: false, ownsHighRisk: false, allowedMethods: ['self_assessment'] });
    expect(self.body.error.code).toBe('SELF_ASSESSMENT_NOT_ADMITTED');
    const test = await call(app, 'POST', '/people/role-profiles', U.davide, { name: 'Y', family: 'use', isOversight: true, decidesOnPersons: false, ownsHighRisk: false, allowedMethods: ['test'] });
    expect(test.body.error.code).toBe('METHOD_NOT_ALLOWED_FOR_ROLE');
    expect((await call(app, 'POST', '/people/role-profiles', U.fserra, { name: 'Z', family: 'use', isOversight: false, decidesOnPersons: false, ownsHighRisk: false })).status).toBe(403);
    const ok = await call(app, 'POST', '/people/role-profiles', U.davide, { name: 'Utente di SmartHub', family: 'use', isOversight: false, decidesOnPersons: false, ownsHighRisk: false });
    expect(ok.status).toBe(201);
    expect(ok.body.isCritical).toBe(false);
    await withPg(true, async (c) => {
      await expect(c.query(`update role_profiles set allowed_methods = '["self_assessment"]' where id = $1`, [ok.body.id])).rejects.toThrow(/check constraint/);
      await expect(c.query(`update role_profiles set is_critical = false where id = $1`, [OVERSIGHT])).rejects.toThrow(/check constraint/);
    });
  });

  it('la criticità calcolata non si toglie e la validità non si allunga fuori dalla politica', async () => {
    expect((await call(app, 'PATCH', `/people/role-profiles/${OVERSIGHT}`, U.davide, { isOversight: false })).body.error.code).toBe('CRITICALITY_COMPUTED');
    expect((await call(app, 'PATCH', `/people/role-profiles/${REVIEWER}`, U.davide, { isCritical: false })).body.error.code).toBe('CRITICALITY_COMPUTED');
    expect((await call(app, 'PATCH', `/people/role-profiles/${REVIEWER}`, U.davide, { validityMonths: 36 })).body.error.code).toBe('VALIDITY_INCREASE_REQUIRES_POLICY');
    expect((await call(app, 'PATCH', `/people/role-profiles/${OVERSIGHT}`, U.davide, { allowedMethods: ['observed_on_job'] })).status).toBe(200);
    await call(app, 'PATCH', `/people/role-profiles/${OVERSIGHT}`, U.davide, { allowedMethods: ['observed_on_job', 'practical'] });
  });
});

describe('popolazione: base per attività, asimmetria, chi propone', () => {
  it('organigramma → 400; duplicato → 409; impiego in bozza → 400', async () => {
    const org = await call(app, 'POST', '/people/person-roles', U.davide, { newPerson: { displayName: 'A', employmentType: 'employee' }, roleProfileId: REVIEWER, basis: 'org_chart', rationale: RAT });
    expect(org.status).toBe(400);
    const r = await addPerson(app, 'Sorvegliante Uno', OVERSIGHT, { systemId: S.selezioneCv, basis: 'oversight' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ priorityClass: 1, membership: 'pending_confirmation', state: 'identified', displayName: 'Sorvegliante Uno' });
    expect(r.body.pseudonym).toMatch(/^P-[0-9A-Z]{6}$/);
    p1 = r.body;
    // identità prima di tutto: nessuna verifica finché HR non chiarisce chi è la persona
    const early = await assess(p1.id, U.laura, {});
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('IDENTITY_NOT_RESOLVED');
    expect((await call(app, 'POST', `/people/persons/${p1.personId}/link-user`, U.davide, { userId: null, rationale: RAT })).body.identity).toBe('declared');
    const dup = await call(app, 'POST', '/people/person-roles', U.davide, { personId: p1.personId, roleProfileId: OVERSIGHT, systemId: S.selezioneCv, basis: 'oversight', rationale: RAT });
    expect(dup.body.error.code).toBe('ALREADY_IN_POPULATION');
    const draft = await withPg(true, (c) => c.query(`select id from ai_systems where tenant_id = $1 and lifecycle_status = 'draft' limit 1`, [T.alfa]));
    if (draft.rows[0]) {
      expect((await addPerson(app, 'B', OVERSIGHT, { systemId: draft.rows[0].id, basis: 'oversight' })).status).toBe(400);
    }
    // campo personale non previsto → 400
    const extra = await call(app, 'POST', '/people/person-roles', U.davide, { newPerson: { displayName: 'C', employmentType: 'employee', birthDate: '1990-01-01' }, roleProfileId: REVIEWER, basis: 'decision', rationale: RAT });
    expect(extra.status).toBe(400);
  });

  it('il system owner indica solo i sorveglianti dei propri impieghi', async () => {
    expect((await addPerson(app, 'Selezionatore Due', OVERSIGHT, { systemId: S.selezioneCv, basis: 'oversight', user: U.giulia })).status).toBe(201);
    expect((await addPerson(app, 'D', OVERSIGHT, { systemId: S.analisiDocumenti, basis: 'oversight', user: U.giulia })).status).toBe(403);
    expect((await addPerson(app, 'E', REVIEWER, { systemId: S.selezioneCv, basis: 'decision', user: U.giulia })).status).toBe(403);
    expect((await addPerson(app, 'F', REVIEWER, { basis: 'decision', user: U.elena })).status).toBe(403);
  });

  it('uscita solo con fine documentata; l\'esclusione per decisione non passa da qui (400 e vincolo nel DB)', async () => {
    const r = await addPerson(app, 'In uscita', REVIEWER, { basis: 'decision' });
    expect((await call(app, 'POST', `/people/person-roles/${r.body.id}/end`, U.davide, { reason: 'excluded_by_decision', endedOn: '2026-11-30', rationale: RAT })).status).toBe(400);
    expect((await call(app, 'POST', `/people/person-roles/${r.body.id}/end`, U.davide, { reason: 'left', endedOn: '2026-12-31', rationale: RAT })).status).toBe(400);
    const ok = await call(app, 'POST', `/people/person-roles/${r.body.id}/end`, U.davide, { reason: 'left', endedOn: '2026-11-30', rationale: RAT });
    expect(ok.status).toBe(200);
    await withPg(true, async (c) => {
      await expect(c.query(`update person_roles set ended_on = null, end_reason = null, end_rationale = null where id = $1`, [r.body.id])).rejects.toThrow(/non si riapre/);
      await expect(c.query(`update person_roles set end_reason = 'excluded_by_decision' where id = $1`, [p1.id])).rejects.toThrow();
    });
  });
});

describe('verifica e concessione', () => {
  let taskId: string;

  it('autovalutazione → 400; data futura → 400; prova documentale senza documento → 400; esito incoerente → 400', async () => {
    expect((await assess(p1.id, U.davide, { method: 'self_assessment' })).body.error.code).toBe('SELF_ASSESSMENT_NOT_ADMITTED');
    expect((await assess(p1.id, U.davide, { assessedOn: '2026-12-15' })).status).toBe(400);
    expect((await assess(p1.id, U.davide, { evidenceKind: 'attestation_after_verification', documentReference: null })).status).toBe(400);
    expect((await assess(p1.id, U.davide, { score: 50, threshold: 70, passed: true })).status).toBe(400);
    expect((await assess(p1.id, U.chiara, {})).status).toBe(403);
  });

  it('metodo non ammesso dal ruolo: superata → 409; non superata → registrata come tentativo', async () => {
    const pass = await assess(p1.id, U.davide, { method: 'test' });
    expect(pass.body.error.code).toBe('METHOD_NOT_ALLOWED_FOR_ROLE');
    const fail = await assess(p1.id, U.davide, { method: 'test', passed: false });
    expect(fail.status).toBe(201);
    expect(fail.body).toMatchObject({ methodAllowed: false, passed: false, grantTaskId: null });
  });

  it('la sola frequenza non vale: la concessione è bloccata dal gate (409)', async () => {
    const a = await assess(p1.id, U.laura, { evidenceKind: 'attendance_only', documentReference: null });
    expect(a.status).toBe(201);
    // persona non utente, verifica condotta e registrata da Laura: conferma di una seconda persona (Davide)
    expect(a.body).toMatchObject({ confirmation: 'pending', confirmationKind: 'witness', grantTaskId: null });
    a.body.grantTaskId = await witnessThenGrant(a.body.confirmationTaskId, p1.id);
    const task = await call(app, 'GET', `/tasks/${a.body.grantTaskId}`, U.davide);
    expect(task.body.assigneeId).toBe(U.davide);
    expect(task.body.allowedActions).toEqual(['approve', 'request_integration']);
    // il titolo dell'attività porta lo pseudonimo, mai il nome
    expect(task.body.title).toContain(p1.pseudonym);
    expect(JSON.stringify(task.body)).not.toContain('Sorvegliante Uno');
    const d = await dec(a.body.grantTaskId, U.davide);
    expect(d.status).toBe(409);
    expect(d.body.error.code).toBe('GATE_NOT_SATISFIED');
    // persona non collegata: anche l'attestazione dell'identità da parte di HR (T-127)
    expect(d.body.error.details.unmet.map((u: any) => u.key)).toEqual(['evidence_admitted']);
    // decisione, attività ed evento nella stessa transazione: il rifiuto non lascia tracce parziali
    const left = await withPg(true, (c) =>
      c.query(`select (select count(*) from decisions where task_id = $1)::int d, (select status from tasks where id = $1) s, (select count(*) from qualifications where person_role_id = $2)::int q`, [a.body.grantTaskId, p1.id]),
    );
    expect(left.rows[0]).toEqual({ d: 0, s: 'open', q: 0 });
    const cond = await call(app, 'GET', `/people/person-roles/${p1.id}/grant-conditions`, U.davide);
    expect(cond.body.conditions.find((c: any) => c.key === 'evidence_admitted').satisfied).toBe(false);
  });

  it('una nuova verifica sostituisce la richiesta precedente; solo l\'assegnatario decide; HR concede', async () => {
    const old = (await call(app, 'GET', `/people/person-roles/${p1.id}/grant-conditions`, U.davide)).body.taskId;
    const a = await assess(p1.id, U.laura, {});
    expect(a.status).toBe(201);
    taskId = await witnessThenGrant(a.body.confirmationTaskId, p1.id);
    expect((await call(app, 'GET', `/tasks/${old}`, U.davide)).body.status).toBe('cancelled');
    expect((await dec(old, U.davide)).status).toBe(409);
    // chi ha verificato (Laura) non è l'assegnatario
    // chi ha verificato non vede l'attività di concessione (T-107): per lei non esiste
    expect((await dec(taskId, U.laura)).status).toBe(404);
    const ok = await dec(taskId, U.davide);
    expect(ok.status).toBe(200);
    const list = await call(app, 'GET', `/people/qualifications`, U.davide);
    const q = list.body.items.find((i: any) => i.id === p1.id).qualification;
    // sorvegliante di un impiego ad alto rischio: validità 12 mesi (non 24) dalla data della verifica
    expect(q).toMatchObject({ status: 'valid', validFrom: '2026-11-20', validUntil: '2027-11-20' });
    const ev = await withPg(true, (c) => c.query(`select count(*)::int n from audit_events where action = 'qualification.granted' and tenant_id = $1`, [T.alfa]));
    expect(ev.rows[0].n).toBe(1);
  });

  it('nessun percorso crea una qualificazione senza decisione: 405 e vincoli nel database', async () => {
    const r = await call(app, 'POST', '/people/qualifications', U.davide, { personRoleId: p1.id });
    expect(r.status).toBe(405);
    await withPg(true, async (c) => {
      const a = await c.query(`select id from learning_assessments where person_role_id = $1 and passed order by recorded_at desc limit 1`, [p1.id]);
      const anyDecision = await c.query(`select id from decisions where tenant_id = $1 limit 1`, [T.alfa]);
      await expect(
        c.query(
          `insert into qualifications (tenant_id, person_role_id, assessment_id, policy_version, valid_from, valid_until, granted_by, decision_id) values ($1,$2,$3,0,'2026-11-20','2027-11-20',$4,$5)`,
          [T.alfa, p1.id, a.rows[0].id, U.fserra, anyDecision.rows[0].id],
        ),
      ).rejects.toThrow();
      // la validità non si proroga
      await expect(c.query(`update qualifications set valid_until = '2030-01-01' where person_role_id = $1 and status = 'valid'`, [p1.id])).rejects.toThrow(/non si proroga/);
      // il verificatore non può essere la persona (trigger)
    });
  });

  it('la persona non verifica sé stessa e non concede a sé stessa (anche se è HR)', async () => {
    const r = await addPerson(app, 'Davide Ruggiero', REVIEWER, { basis: 'decision', userId: U.davide });
    expect(r.status).toBe(201);
    davideRow = r.body;
    const own = await assess(davideRow.id, U.davide, { method: 'case_review' });
    expect(own.status).toBe(403);
    expect(own.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    const asAssessor = await assess(davideRow.id, U.laura, { method: 'case_review', assessorUserId: U.davide });
    expect(asAssessor.status).toBe(403);
    await withPg(true, async (c) => {
      await expect(
        c.query(
          `insert into learning_assessments (tenant_id, person_role_id, method, method_allowed, assessed_on, passed, assessor_user_id, evidence_kind, document_reference, collection_id, recorded_by)
           select $1, $2, 'case_review', true, '2026-11-20', true, $3, 'internal_documented_test', 'x', id, $4 from worker_data_collections where tenant_id = $1 and status = 'active' limit 1`,
          [T.alfa, davideRow.id, U.davide, U.laura],
        ),
      ).rejects.toThrow(/persona verificata/);
    });
    // verifica di Laura: Davide (HR) è la persona → decide l'altra persona HR (giro 23: Teresa, nel seme)
    const a = await assess(davideRow.id, U.laura, { method: 'case_review' });
    const task = await call(app, 'GET', `/tasks/${a.body.grantTaskId}`, U.teresa);
    expect(task.body.assigneeId).toBe(U.teresa);
    expect((await dec(a.body.grantTaskId, U.davide)).status).toBe(403);
    expect((await dec(a.body.grantTaskId, U.teresa)).status).toBe(200);
  });

  it('chi registra l\'esito di una verifica condotta da altri non concede (due persone)', async () => {
    const r = await addPerson(app, 'Registrata da HR', REVIEWER, { basis: 'decision' });
    expect((await call(app, 'POST', `/people/persons/${r.body.personId}/link-user`, U.davide, { userId: null, rationale: RAT })).status).toBe(200);
    // Davide registra una verifica attribuita a Laura (T-114): non conta finché Laura non la conferma
    const a = await assess(r.body.id, U.davide, { method: 'case_review' });
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ confirmation: 'pending', grantTaskId: null });
    const ct = await call(app, 'GET', `/tasks/${a.body.confirmationTaskId}`, U.laura);
    expect(ct.body).toMatchObject({ assigneeId: U.laura, category: 'assessment_confirmation', actionLabels: { approve: 'Sì, l’ho condotta io' } });
    const pre = await call(app, 'GET', `/people/person-roles/${r.body.id}/grant-conditions`, U.davide);
    expect(pre.body.taskId).toBeNull();
    expect((await dec(a.body.confirmationTaskId, U.davide)).status).toBe(403);
    expect((await dec(a.body.confirmationTaskId, U.laura)).status).toBe(200);
    const gc = await call(app, 'GET', `/people/person-roles/${r.body.id}/grant-conditions`, U.davide);
    expect(gc.body.conditions.find((c: any) => c.key === 'assessment_confirmed').satisfied).toBe(true);
    a.body.grantTaskId = gc.body.taskId;
    // la concessione non va né a chi ha registrato (Davide) né a chi ha verificato (Laura) → l'altra persona HR (Teresa)
    const task = await call(app, 'GET', `/tasks/${a.body.grantTaskId}`, U.teresa);
    expect(task.body.assigneeId).toBe(U.teresa);
    expect((await dec(a.body.grantTaskId, U.davide)).status).toBe(403);
    expect((await dec(a.body.grantTaskId, U.teresa)).status).toBe(200);
  });

  it('la partecipazione a un corso non abilita la concessione', async () => {
    const r = await addPerson(app, 'Corsista', REVIEWER, { basis: 'decision' });
    const part = await call(app, 'POST', `/people/person-roles/${r.body.id}/participations`, U.davide, { learningPathLabel: 'Corso AI', enrolledOn: '2026-10-01', attended: true, completedOn: '2026-10-10' });
    expect(part.status).toBe(201);
    expect(part.body.countsAsQualification).toBe(false);
    const c = await call(app, 'GET', `/people/person-roles/${r.body.id}/grant-conditions`, U.davide);
    expect(c.body.taskId).toBeNull();
  });
});

describe('riesame', () => {
  it('cambio di mansione → in riesame, non conta; la persona non chiude il proprio riesame', async () => {
    const before = await call(app, 'GET', '/people/overview', U.davide);
    const ch = await call(app, 'POST', `/people/persons/${davideRow.personId}/role-change`, U.davide, { rationale: RAT });
    expect(ch.body.underReview).toBe(1);
    const after = await call(app, 'GET', '/people/overview', U.davide);
    if (!before.body.criticalCoverage.suppressed) expect(after.body.criticalCoverage.numerator).toBe(before.body.criticalCoverage.numerator - 1);
    const q = (await call(app, 'GET', '/people/qualifications?status=under_review', U.davide)).body.items.find((i: any) => i.id === davideRow.id).qualification;
    expect(q.reviewTrigger).toBe('role_change');
    const self = await call(app, 'POST', `/people/qualifications/${q.id}/review`, U.davide, { outcome: 'confirmed', rationale: RAT });
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SEGREGATION_OF_DUTIES');
  });

  it('modifica dell\'impiego: le qualificazioni dei sorveglianti vanno in riesame (aggancio per il motore)', async () => {
    const { db, pool } = createDb(MVP3_DB);
    try {
      const n = await withTenant(db, T.alfa, (tx) => onSystemChanged(tx, null, T.alfa, S.selezioneCv, 'model_change'));
      expect(n).toBe(1);
    } finally {
      await pool.end();
    }
    const q = (await call(app, 'GET', '/people/qualifications?status=under_review', U.davide)).body.items.find((i: any) => i.id === p1.id).qualification;
    const r = await call(app, 'POST', `/people/qualifications/${q.id}/review`, U.davide, { outcome: 'confirmed', rationale: RAT });
    expect(r.status).toBe(200);
    expect((await call(app, 'POST', `/people/qualifications/${q.id}/review`, U.davide, { outcome: 'confirmed', rationale: RAT })).body.error.code).toBe('NOT_UNDER_REVIEW');
  });
});

describe('visibilità dei dati personali (CC-7)', () => {
  it('HR vede i nomi; l\'owner solo i propri impieghi e il nome solo dei sorveglianti; l\'auditor nessun nome; gli altri 403', async () => {
    const hr = await call(app, 'GET', '/people/person-roles', U.davide);
    expect(hr.body.visibility).toBe('individual');
    expect(hr.body.items.every((i: any) => typeof i.displayName === 'string')).toBe(true);

    const giulia = await call(app, 'GET', '/people/person-roles', U.giulia);
    expect(giulia.body.visibility).toBe('role_limited');
    expect(giulia.body.items.length).toBeGreaterThan(0);
    expect(giulia.body.items.every((i: any) => i.systemId === S.selezioneCv)).toBe(true);
    for (const i of giulia.body.items) {
      if (i.roleName === 'Operatore di sorveglianza') expect(i.displayName).toBeDefined();
      else expect(i.displayName).toBeUndefined();
      if (i.qualification) expect(Object.keys(i.qualification).sort()).toEqual(['status', 'validUntil']);
      expect(i.employmentType).toBeUndefined();
    }
    // filtro su un impiego altrui: nessuna riga
    expect((await call(app, 'GET', `/people/person-roles?systemId=${S.analisiDocumenti}`, U.giulia)).body.items).toEqual([]);
    expect((await call(app, 'GET', '/people/person-roles', U.marco)).body.items).toEqual([]);

    const aud = await call(app, 'GET', '/people/person-roles', U.elena);
    expect(aud.body.visibility).toBe('pseudonymous');
    expect(JSON.stringify(aud.body)).not.toMatch(/Sorvegliante Uno|Davide Ruggiero|displayName/);

    for (const u of [U.fserra, U.laura, U.paolo, U.roberto, U.chiara]) expect((await call(app, 'GET', '/people/person-roles', u)).status).toBe(403);
  });

  it('nessun ordinamento per esito o punteggio: parametri di ordinamento → 400', async () => {
    expect((await call(app, 'GET', '/people/person-roles?sort=score', U.davide)).status).toBe(400);
    expect((await call(app, 'GET', '/people/person-roles?orderBy=qualification', U.davide)).status).toBe(400);
  });

  it('le mie qualificazioni: solo le proprie; un personId in query → 400', async () => {
    const me = await call(app, 'GET', '/me/qualifications', U.davide);
    expect(me.body.person.displayName).toBe('Davide Ruggiero');
    expect(me.body.items).toHaveLength(1);
    expect(me.body.items[0].why).toMatch(/decisioni prese/);
    expect(me.body.notice.noticeReference).toBe('Informativa al personale v1');
    expect(JSON.stringify(me.body)).not.toContain('Sorvegliante Uno');
    expect((await call(app, 'GET', `/me/qualifications?personId=${p1.personId}`, U.davide)).status).toBe(400);
    expect((await call(app, 'GET', '/me/qualifications', U.fserra)).body.person).toBeNull();
  });

  it('il board riceve solo la copertura e l\'alfabetizzazione', async () => {
    const b = await call(app, 'GET', '/people/overview', U.roberto);
    expect(Object.keys(b.body).sort()).toEqual(['criticalCoverage', 'k', 'literacy', 'visibility']);
    expect(b.body.criticalCoverage.inScore).toBe(false);
  });
});

describe('soglia minima negli aggregati (CC-3)', () => {
  it('con meno di k persone nei ruoli critici non si mostra nulla; sopra soglia la soppressione complementare impedisce la sottrazione', async () => {
    const pop = (await call(app, 'GET', '/people/person-roles', U.davide)).body.total as number;
    const ov = await call(app, 'GET', '/people/overview', U.fserra);
    if (pop < 5) {
      expect(ov.body.criticalCoverage.suppressed).toBe(true);
      expect(ov.body.criticalCoverage.numerator).toBeUndefined();
      expect(ov.body.expiringWithin60Days).toBeUndefined();
    }
    // popolazione: 8 revisori (use) + i sorveglianti (use) + 2 amministratori (build) + 3 system owner (operate)
    const ADMIN = await roleId(app, 'Amministratore di sistema');
    const OWNER = await roleId(app, 'System owner');
    for (let i = 0; i < 8; i++) await addPerson(app, `Revisore ${i}`, REVIEWER, { basis: 'decision' });
    for (let i = 0; i < 2; i++) await addPerson(app, `Admin ${i}`, ADMIN, { basis: 'activity' });
    for (let i = 0; i < 3; i++) await addPerson(app, `Owner ${i}`, OWNER, { basis: 'ownership' });
    const o = await call(app, 'GET', '/people/overview', U.fserra);
    expect(o.body.criticalCoverage.suppressed).toBe(false);
    const fam = Object.fromEntries(o.body.byFamily.map((f: any) => [f.family, f]));
    expect(fam.build.suppressed).toBe(true);
    expect(fam.build.denominator).toBeUndefined();
    // totale − celle visibili: 0 oppure almeno k persone (nessun gruppo sotto soglia si ricava)
    // totale − celle visibili: 0 oppure almeno k PERSONE (nessun gruppo sotto soglia si ricava)
    const visible = o.body.byFamily.filter((f: any) => !f.suppressed).reduce((s: number, f: any) => s + f.persons, 0);
    const rest = o.body.criticalCoverage.persons - visible;
    expect(rest === 0 || rest >= o.body.k).toBe(true);
    // la vista di HR usa la stessa funzione: stessa soppressione (HR vede i numeratori esatti, gli altri in fascia sotto k)
    const h = await call(app, 'GET', '/people/overview', U.davide);
    expect(h.body.byFamily.map((f: any) => [f.family, f.suppressed, f.denominator])).toEqual(o.body.byFamily.map((f: any) => [f.family, f.suppressed, f.denominator]));
    expect(h.body.criticalCoverage.numerator).toBeLessThan(5);
    expect(o.body.criticalCoverage).toMatchObject({ numerator: null, numeratorBand: 'lt_k' });
    expect(fam.use).toMatchObject({ numerator: null, numeratorBand: 'lt_k' });
    expect(o.body.expiringWithin60Days).toBeUndefined();
    expect(o.body.status.headline).toMatch(/Meno di 5 ruoli critici/);
  });

  it('alzare k sopprime di più', async () => {
    await call(app, 'PUT', '/mvp3/settings/k-min', U.fserra, { kMin: 50, rationale: RAT });
    const o = await call(app, 'GET', '/people/overview', U.fserra);
    expect(o.body.k).toBe(50);
    expect(o.body.criticalCoverage.suppressed).toBe(true);
    expect(o.body.byFamily.every((f: any) => f.suppressed)).toBe(true);
    expect(o.body.status.headline).toMatch(/Meno di 50 persone/);
  });
});

describe('presidio attivabile', () => {
  it('spento: rotte 409, dati conservati, indicatore invariato (non migliora); l\'interessato vede comunque i propri dati', async () => {
    const { db, pool } = createDb(MVP3_DB);
    try {
      const before = await withTenant(db, T.alfa, (tx) => computeQualifiedRoles(tx, T.alfa));
      const off = await call(app, 'PATCH', '/modules/people', U.fserra, { active: false, rationale: RAT });
      expect(off.status).toBe(200);
      expect((await call(app, 'GET', '/people/overview', U.fserra)).body.error.code).toBe('MODULE_INACTIVE');
      expect((await call(app, 'GET', '/people/person-roles', U.davide)).status).toBe(409);
      expect((await assess(p1.id, U.laura, {})).status).toBe(409);
      expect((await call(app, 'GET', '/me/qualifications', U.davide)).status).toBe(200);
      const during = await withTenant(db, T.alfa, (tx) => computeQualifiedRoles(tx, T.alfa));
      expect({ n: during.numerator, d: during.denominator }).toEqual({ n: before.numerator, d: before.denominator });
      await call(app, 'PATCH', '/modules/people', U.fserra, { active: true, rationale: RAT });
      expect((await call(app, 'GET', '/people/person-roles', U.davide)).body.total).toBeGreaterThan(0);
    } finally {
      await pool.end();
    }
  });
});

describe('politica formativa', () => {
  it('la sola frequenza non si ammette mai; l\'allentamento è calcolato; chi propone non approva', async () => {
    const g = await call(app, 'GET', '/people/policy', U.davide);
    expect(g.body.inForce).toMatchObject({ versionNo: 0, source: 'platform_default' });
    const params = g.body.inForce.params;
    const never = await call(app, 'PUT', '/people/policy/draft', U.davide, { ...params, admittedEvidence: [...params.admittedEvidence, 'attendance_only'], excludedEvidence: ['conference_or_briefing', 'vendor_product_certification'] });
    expect(never.body.error.code).toBe('EVIDENCE_NEVER_ADMITTED');
    const loose = await call(app, 'PUT', '/people/policy/draft', U.davide, { ...params, oversightHighRiskValidityMonths: 18, decayEvents: params.decayEvents.filter((e: string) => e !== 'role_change') });
    expect(loose.status).toBe(200);
    expect(loose.body.isLoosening).toBe(true);
    expect(loose.body.looseningReasons.join(' ')).toMatch(/role_change/);
    expect(loose.body.preview).toHaveProperty('numeratorWithDraft');
    expect((await call(app, 'POST', '/people/policy/draft/submit', U.fserra, {})).status).toBe(403);
    const sub = await call(app, 'POST', '/people/policy/draft/submit', U.davide, {});
    expect(sub.status).toBe(200);
    expect((await call(app, 'PUT', '/people/policy/draft', U.davide, params)).body.error.code).toBe('POLICY_IN_REVIEW');
    expect((await dec(sub.body.taskId, U.davide)).status).toBe(403);
    expect((await dec(sub.body.taskId, U.fserra)).status).toBe(200);
    const after = await call(app, 'GET', '/people/policy', U.davide);
    // approvata oggi (30/11), in vigore dal mese successivo
    expect(after.body.inForce.versionNo).toBe(0);
    await withPg(true, async (c) => {
      const r = await c.query(`select status, effective_from from training_policies where tenant_id = $1`, [T.alfa]);
      expect(r.rows[0]).toMatchObject({ status: 'approved', effective_from: expect.anything() });
      await expect(c.query(`update training_policies set params = '{}' where tenant_id = $1`, [T.alfa])).rejects.toThrow(/non si modifica/);
    });
  });
});

describe('alfabetizzazione (dato aggregato)', () => {
  it('il gruppo destinatario non si riduce', async () => {
    const m = await call(app, 'POST', '/people/literacy-measures', U.davide, {
      title: 'Uso corretto di SmartHub Assist',
      kind: 'session',
      targetRoleProfileIds: [REVIEWER],
      deliveredFrom: '2026-10-01',
      reachedCount: 8,
      targetCount: 10,
      status: 'delivered',
    });
    expect(m.status).toBe(201);
    expect((await call(app, 'PATCH', `/people/literacy-measures/${m.body.id}`, U.davide, { targetCount: 5 })).body.error.code).toBe('DENOMINATOR_DECREASE_REQUIRES_DECISION');
    await withPg(true, async (c) => {
      await expect(c.query(`update literacy_measures set target_count = 1 where id = $1`, [m.body.id])).rejects.toThrow(/non si riduce/);
    });
    const ov = await call(app, 'GET', '/people/overview', U.roberto);
    expect(ov.body.literacy.roleGroupsWithMeasure).toBeGreaterThanOrEqual(1);
  });
});

describe('isolamento tra tenant', () => {
  it('Beta con il presidio attivo: le risorse di Alfa sono 404 identiche a quelle inesistenti; ID di Alfa nel corpo → 400', async () => {
    await call(app, 'PATCH', '/modules/people', U.anna, { active: true, rationale: RAT });
    const fake = '00000000-0000-4000-8000-000000000000';
    for (const [m, path, body] of [
      ['POST', `/people/person-roles/${p1.id}/assessments`, { method: 'practical', assessedOn: '2026-11-20', passed: true, evidenceKind: 'internal_documented_test', documentReference: 'x', assessorUserId: U.marta }],
      ['POST', `/people/person-roles/${p1.id}/end`, { reason: 'left', endedOn: '2026-11-30', rationale: RAT }],
      ['POST', `/people/person-roles/${p1.id}/confirm`, { rationale: RAT }],
      ['PATCH', `/people/role-profiles/${OVERSIGHT}`, { name: 'x' }],
    ] as const) {
      const a = await call(app, m, path, U.valeria, body);
      const b = await call(app, m, path.replace(/[0-9a-f-]{36}/, fake), U.valeria, body);
      expect(a.status, path).toBe(404);
      expect(a.body).toEqual(b.body);
    }
    const q = (await call(app, 'GET', '/people/qualifications', U.davide)).body.items.find((i: any) => i.id === p1.id).qualification;
    expect((await call(app, 'POST', `/people/qualifications/${q.id}/review`, U.valeria, { outcome: 'revoked', rationale: RAT })).status).toBe(404);
    expect((await call(app, 'GET', '/people/person-roles', U.valeria)).body.items).toEqual([]);
    // ID di Alfa nel corpo
    const body = await call(app, 'POST', '/people/person-roles', U.valeria, { personId: p1.personId, roleProfileId: OVERSIGHT, basis: 'oversight', rationale: RAT });
    expect([400, 409]).toContain(body.status);
    // Beta non ha una scheda attiva: prima di tutto la scheda
    expect(body.body.error.code).toBe('WORKER_DATA_COLLECTION_MISSING');
    await activateRegister(app, 'beta');
    const body2 = await call(app, 'POST', '/people/person-roles', U.valeria, { personId: p1.personId, roleProfileId: OVERSIGHT, basis: 'oversight', rationale: RAT });
    expect(body2.status).toBe(400);
    const sys = await call(app, 'POST', '/people/person-roles', U.valeria, { newPerson: { displayName: 'B', employmentType: 'employee' }, roleProfileId: OVERSIGHT, systemId: S.selezioneCv, basis: 'oversight', rationale: RAT });
    expect(sys.status).toBe(400);
  });
});
