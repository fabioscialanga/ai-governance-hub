/**
 * audit-0.10.0 — quattordicesima riprova.
 * T-204: al terzo rinvio il riesame (che può ritirare o riformulare l'azione) non lo decide una parte dell'azione (il
 * responsabile dell'impiego, chi gestisce l'incidente d'origine, …): destinatario scelto dal punto unico con le parti
 * della decisione (`pickTaskDecider`), anche per il rinvio. Il gestore dell'incidente resta ammesso al rinvio semplice.
 * T-205: «una decisione di riduzione in sospeso non blocca mai le azioni che proteggono»: atti protettivi sempre
 * possibili (test generato dal registro `DECISION_CATEGORIES`), decadenza senza nessuno che decida, riassegnazione
 * delle decisioni di persone disattivate con il passaggio registrato.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, multipart, SYSTEM, TENANT, TEST_ADMIN_DB, TEST_STORAGE, USER } from './helpers.js';
import { DECISION_CATEGORIES } from '../src/domain/acts.js';
import { setReferenceDate } from '../src/util/dates.js';
import { upgradeVendors } from '../src/seed/vendors-demo.js';

let app: FastifyInstance;
let admin: pg.Pool;
const R = 'Motivazione di prova sufficientemente lunga per il registro.';
async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
async function raw(q: string, params: unknown[] = []) {
  const c = await admin.connect();
  try {
    await c.query('begin');
    await c.query(`set local session_replication_role = replica`);
    const r = await c.query(q, params);
    await c.query('commit');
    return r.rows;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
const refNow = () => new Date(`2026-11-30T${new Date().toISOString().slice(11)}`);
const nowIso = (minus = 0) => new Date(refNow().getTime() - minus).toISOString();
const rule = (r: { body: any }) => r.body?.error?.details?.rule as string | undefined;
const j = (r: { body: any }) => JSON.stringify(r.body);
const ACTOR = (userId: string, role: string) => ({ userId, tenantId: TENANT.alfa, role, name: 'Amministratore' }) as any;
async function inTx<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  const { createDb } = await import('../src/db/client.js');
  const { db, pool } = createDb(TEST_ADMIN_DB);
  try {
    return await db.transaction(async (tx) => fn(tx));
  } finally {
    await pool.end();
  }
}

async function report(systemId: string, user = USER.sara) {
  const r = await call(app, 'POST', '/incidents', user, { systemId, title: 'Prova T-205', whatHappened: 'Risposte sbagliate a un gruppo di clienti.', detectedAt: nowIso(120_000), detectedBy: 'monitoring', urgencyHint: 'no' });
  expect(r.status, j(r)).toBe(201);
  return r.body.incident.id as string;
}
async function triage(id: string, extra: Record<string, unknown> = {}) {
  const inc = (await call(app, 'GET', `/incidents/${id}`, USER.paolo)).body;
  const body: Record<string, unknown> = { family: 'degradation', harmLevel: 2, extent: 1, reversibility: 1, seriousIncidentCandidate: 'no', personalDataBreach: 'no', incidentManagerId: USER.paolo, rationale: R, ...extra };
  if (inc?.legal?.art26_5?.relevant && inc?.legal?.art26_5?.inForce) body.art26_5Risk = 'no';
  const r = await call(app, 'POST', `/incidents/${id}/triage`, USER.paolo, body);
  expect(r.status, j(r)).toBe(200);
}
async function openTask(subjectId: string, category: string) {
  const [t] = await sql(`select id, assignee_id, facts from tasks where subject_id = $1 and category = $2 and status = 'open'`, [subjectId, category]);
  return t as { id: string; assignee_id: string | null; facts: any[] | null } | undefined;
}
async function taskById(id: string) {
  return (await sql(`select status, outcome, assignee_id from tasks where id = $1`, [id]))[0] as { status: string; outcome: string | null; assignee_id: string | null };
}
/** Senza nessuno che decida (prima della decadenza): l'attività aperta resta senza destinatario. */
const unassign = (taskId: string) => raw(`update tasks set assignee_id = null where id = $1`, [taskId]);

/** Azione correttiva APERTA di un incidente su un impiego (copiata da un'azione del seed: niente percorso completo). */
let seq = 0;
async function incidentAction(o: { systemId: string; owner: string; postponements?: number; status?: string }) {
  const incId = await report(o.systemId);
  await triage(incId);
  const code = `AZ-T205-${String(++seq).padStart(3, '0')}`;
  const [src] = await sql(`select id from actions where tenant_id = $1 order by code limit 1`, [TENANT.alfa]);
  await admin.query(`drop table if exists t205_a`);
  const c = await admin.connect();
  try {
    await c.query('begin');
    await c.query(`set local session_replication_role = replica`);
    await c.query(`create temp table t205_a on commit drop as select * from actions where id = $1`, [src.id]);
    await c.query(
      `update t205_a set id = gen_random_uuid(), code = $1, origin_type = 'incident', origin_id = $2, system_id = $3, owner_id = $4, verifier_id = null,
         status = $5, postponements = $6, due_date = '2026-12-20', original_due_date = '2026-12-20', declared_done_at = null, declared_done_by = null,
         verified_at = null, verified_by = null, verification_outcome = null, verification_rationale = null, replaced_by_id = null, recurrence_of_id = null,
         duty_kind = 'operational', created_at = now(), updated_at = now(), row_version = 1`,
      [code, incId, o.systemId, o.owner, o.status ?? 'open', o.postponements ?? 0],
    );
    const r = await c.query(`insert into actions select * from t205_a returning id`);
    await c.query('commit');
    return { id: r.rows[0].id as string, incId };
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
async function uploadProof(actionId: string, user: string) {
  const mp = multipart({ note: 'prova' }, { name: 'prova.txt', content: Buffer.from('prova di esecuzione\n') });
  const res = await app.inject({ method: 'POST', url: `/api/v1/actions/${actionId}/proofs`, headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  await upgradeVendors(TEST_ADMIN_DB, TEST_STORAGE);
  setReferenceDate('2026-11-30');
});
afterAll(async () => {
  setReferenceDate('2026-11-30');
  await admin?.end();
  await app?.close();
});

describe('T-204: rinvio e riesame di un’azione con le parti della decisione', () => {
  it('terzo rinvio su SmartHub: il riesame non va a Franco (responsabile dell’impiego) né a Paolo (gestore), e se lo tentano il ritiro è rifiutato', async () => {
    const a = await incidentAction({ systemId: SYSTEM.smartHub, owner: USER.chiara, postponements: 2 });
    const p = await call(app, 'POST', `/actions/${a.id}/postpone`, USER.chiara, { newDueDate: '2027-01-30', rationale: R });
    expect(p.status, j(p)).toBe(409);
    const reviewId = p.body.error.details.reviewTaskId as string;
    const t = await taskById(reviewId);
    expect([USER.fserra, USER.paolo, USER.chiara]).not.toContain(t.assignee_id);
    // Franco è CAIO ma parte in causa: decide il vertice di riserva (Roberto), con il fatto sull'attività
    expect(t.assignee_id).toBe(USER.roberto);
    expect(JSON.stringify((await sql(`select facts from tasks where id = $1`, [reviewId]))[0].facts)).toMatch(/vertice come riserva/);
    for (const who of [USER.fserra, USER.paolo]) {
      await raw(`update tasks set assignee_id = $1 where id = $2`, [who, reviewId]);
      const w = await call(app, 'POST', `/tasks/${reviewId}/decision`, who, { action: 'approve', outcome: 'withdraw', rationale: R });
      expect([w.status, rule(w)], j(w)).toEqual([403, 'SoD-RED-1']);
    }
    expect((await sql(`select status from actions where id = $1`, [a.id]))[0].status).toBe('under_review');
    await raw(`update tasks set assignee_id = $1 where id = $2`, [USER.roberto, reviewId]);
    const ok = await call(app, 'POST', `/tasks/${reviewId}/decision`, USER.roberto, { action: 'approve', outcome: 'resource', newDueDate: '2027-01-10', rationale: R });
    expect(ok.status, j(ok)).toBe(200);
  });

  it('rinvio semplice: lo approva chi gestisce l’incidente (ammesso: niente vicolo cieco); mai il responsabile dell’impiego', async () => {
    const a = await incidentAction({ systemId: SYSTEM.smartHub, owner: USER.chiara });
    const p = await call(app, 'POST', `/actions/${a.id}/postpone`, USER.chiara, { newDueDate: '2027-01-05', rationale: R });
    expect(p.status, j(p)).toBe(202);
    expect((await taskById(p.body.approvalTaskId)).assignee_id).toBe(USER.paolo);
    // se il gestore è anche il responsabile dell'azione, decide il punto unico: non Franco (impiego), il vertice
    const b = await incidentAction({ systemId: SYSTEM.smartHub, owner: USER.paolo });
    const q = await call(app, 'POST', `/actions/${b.id}/postpone`, USER.paolo, { newDueDate: '2027-01-05', rationale: R });
    expect(q.status, j(q)).toBe(202);
    const t = await taskById(q.body.approvalTaskId);
    expect([USER.fserra, USER.paolo]).not.toContain(t.assignee_id);
    await raw(`update tasks set assignee_id = $1 where id = $2`, [USER.fserra, q.body.approvalTaskId]);
    const f = await call(app, 'POST', `/tasks/${q.body.approvalTaskId}/decision`, USER.fserra, { action: 'approve', rationale: R });
    expect([f.status, rule(f)], j(f)).toEqual([403, 'SoD-RED-1']);
    // respingere il rinvio non riduce la tutela: ammesso alla parte
    const rj = await call(app, 'POST', `/tasks/${q.body.approvalTaskId}/decision`, USER.fserra, { action: 'reject', rationale: R });
    expect(rj.status, j(rj)).toBe(200);
  });
});

describe('T-205: una riduzione in sospeso non blocca mai gli atti che proteggono (test generato dal registro)', () => {
  /** Per ogni riduzione e ogni atto protettivo del registro: prepara la proposta in sospeso SENZA destinatario e compie l'atto. */
  const scenarios: Record<string, () => Promise<void>> = {
    'severity_downgrade|POST /incidents/:id/severity-revisions': async () => {
      const id = await report(SYSTEM.smartHub);
      await triage(id, { harmLevel: 3, extent: 3, reversibility: 2 });
      const r = await call(app, 'POST', `/incidents/${id}/severity-revisions`, USER.paolo, { harmLevel: 1, extent: 1, reversibility: 1, rationale: R });
      expect(r.status, j(r)).toBe(202);
      await unassign(r.body.taskId);
      const up = await call(app, 'POST', `/incidents/${id}/severity-revisions`, USER.paolo, { harmLevel: 4, extent: 3, reversibility: 3, rationale: R });
      expect(up.status, j(up)).toBe(200);
      expect((await taskById(r.body.taskId)).outcome).toBe('superseded');
    },
    'severity_downgrade|POST /incidents/:id/containments': async () => {
      const id = await report(SYSTEM.smartHub);
      await triage(id, { harmLevel: 3, extent: 3, reversibility: 2 });
      const r = await call(app, 'POST', `/incidents/${id}/severity-revisions`, USER.paolo, { harmLevel: 1, extent: 1, reversibility: 1, rationale: R });
      expect(r.status, j(r)).toBe(202);
      await unassign(r.body.taskId);
      const c = await call(app, 'POST', `/incidents/${id}/containments`, USER.paolo, { level: 'c1', description: 'Controllo manuale delle risposte.', proportionalityRationale: 'Misura proporzionata al danno osservato.', appliedAt: nowIso(30_000) });
      expect(c.status, j(c)).toBe(201);
      expect((await sql(`select severity from incidents where id = $1`, [id]))[0].severity).not.toBe('s4');
    },
    'obligation_exclusion|POST /notification-obligations/:id/submit': async () => {
      const { o, taskId } = await pendingExclusion();
      const s = await call(app, 'POST', `/notification-obligations/${o}/submit`, USER.laura, { submittedAt: nowIso(60_000), recipient: 'Garante per la protezione dei dati personali', channel: 'Portale del Garante', factsEstablished: 'Violazione di dati di prova, comunicazione prudenziale.' });
      expect(s.status, j(s)).toBe(200);
      expect((await taskById(taskId)).outcome).toBe('superseded');
      expect((await sql(`select pending_task_id from notification_obligations where id = $1`, [o]))[0].pending_task_id).toBeNull();
    },
    'obligation_exclusion|PATCH /notification-obligations/:id': async () => {
      const { o, taskId } = await pendingExclusion();
      const b = await call(app, 'PATCH', `/notification-obligations/${o}`, USER.laura, { assessment: 'required', ownerId: USER.laura, rationale: R });
      expect(b.status, j(b)).toBe(200);
      expect((await taskById(taskId)).outcome).toBe('superseded');
      // una seconda RIDUZIONE mentre la prima è in sospeso resta bloccata (qui la prima è già superata: si può riproporre)
      const again = await call(app, 'PATCH', `/notification-obligations/${o}`, USER.laura, { assessment: 'not_required', rationale: R });
      expect(again.status, j(again)).toBe(202);
      const twice = await call(app, 'PATCH', `/notification-obligations/${o}`, USER.laura, { assessment: 'not_required', rationale: R });
      expect([twice.status, twice.body.error?.code]).toEqual([409, 'OBLIGATION_STATE_CHANGED']);
    },
    'incident_not_incident|POST /incidents/:id/triage': async () => {
      const id = await report(SYSTEM.smartHub);
      const p = await call(app, 'POST', `/incidents/${id}/not-an-incident`, USER.paolo, { rationale: R });
      expect(p.status, j(p)).toBe(202);
      await unassign(p.body.taskId);
      await triage(id);
      expect((await taskById(p.body.taskId)).outcome).toBe('superseded');
    },
    'containment_ratification|POST /incidents/:id/containments': async () => {
      const id = await report(SYSTEM.smartHub);
      await triage(id, { harmLevel: 3, extent: 3, reversibility: 2 });
      const u = await call(app, 'POST', `/incidents/${id}/containments`, USER.paolo, { level: 'c3', description: 'Funzione di risposta automatica disattivata.', proportionalityRationale: 'Misura proporzionata al danno osservato.', appliedAt: nowIso(30_000), urgent: true, preservationConfirmed: true });
      expect(u.status, j(u)).toBe(201);
      const t = (await openTask(id, 'containment_ratification'))!;
      await unassign(t.id);
      const c = await call(app, 'POST', `/incidents/${id}/containments`, USER.paolo, { level: 'c1', description: 'Controllo manuale delle risposte.', proportionalityRationale: 'Misura proporzionata al danno osservato.', appliedAt: nowIso(20_000) });
      expect(c.status, j(c)).toBe(201);
      expect((await sql(`select lifted_at from incident_containments where id = $1`, [u.body.containment.id]))[0].lifted_at).toBeNull();
    },
    'containment_confirmation|POST /incidents/:id/containments': async () => {
      const id = await report(SYSTEM.smartHub);
      await triage(id, { harmLevel: 4, extent: 3, reversibility: 3 });
      const first = await call(app, 'POST', `/incidents/${id}/containments`, USER.paolo, { level: 'c1', description: 'Controllo manuale delle risposte.', proportionalityRationale: 'Misura proporzionata al danno osservato.', appliedAt: nowIso(30_000) });
      expect(first.status, j(first)).toBe(201);
      const t = await openTask(id, 'containment_confirmation');
      expect(t, 'conferma del contenimento attesa per la gravità alta').toBeTruthy();
      await unassign(t!.id);
      const c = await call(app, 'POST', `/incidents/${id}/containments`, USER.paolo, { level: 'c2', description: 'Ambito ridotto ai soli operatori interni.', proportionalityRationale: 'Misura proporzionata al danno osservato.', appliedAt: nowIso(20_000) });
      expect(c.status, j(c)).toBe(201);
    },
    'penalty_waiver|POST /vendor-disputes/:id/penalty': async () => {
      const d = await disputeWithPendingWaiver();
      const a = await call(app, 'POST', `/vendor-disputes/${d.id}/penalty`, USER.chiara, { decision: 'applied', rationale: R });
      expect(a.status, j(a)).toBe(200);
      expect((await taskById(d.taskId)).outcome).toBe('superseded');
      expect((await sql(`select penalty_decision from vendor_disputes where id = $1`, [d.id]))[0].penalty_decision).toBe('applied');
    },
    'plan_escalation|PUT /vendors/:id/exit-plan': async () => {
      const [d] = await sql(`select d.id, d.vendor_id from vendor_disputes d where d.tenant_id = $1 order by d.created_at limit 1`, [TENANT.alfa]);
      const [t] = await raw(
        `insert into tasks (tenant_id, kind, category, module, title, allowed_actions, assessed_by, resolves_condition, subject_type, subject_id, status, created_at)
         values ($1, 'decision', 'plan_escalation', 'vendors', 'Escalation di prova', '["approve","reject"]'::jsonb, null, 'plan_escalation:prova', 'vendor_dispute', $2, 'open', now()) returning id`,
        [TENANT.alfa, d.id],
      );
      const factors = { exitCost: 2, alternatives: 2, portability: 2, integrationSpecificity: 2 };
      const rationales = { exitCost: 'Costo contenuto.', alternatives: 'Ci sono alternative.', portability: 'Dati esportabili.', integrationSpecificity: 'Integrazione standard.' };
      const e = await call(app, 'PUT', `/vendors/${d.vendor_id}/exit-plan`, USER.chiara, { factors, rationales, alternativesList: [] });
      expect(e.status, j(e)).toBe(200);
      await raw(`update tasks set status = 'cancelled' where id = $1`, [t.id]);
    },
    'action_postponement|POST /actions/:id/proofs': async () => {
      const a = await pendingPostponement();
      expect((await uploadProof(a.id, USER.chiara)).status).toBe(201);
    },
    'action_postponement|POST /actions/:id/declare-done': async () => {
      const a = await pendingPostponement();
      expect((await uploadProof(a.id, USER.chiara)).status).toBe(201);
      const d = await call(app, 'POST', `/actions/${a.id}/declare-done`, USER.chiara, { rationale: R, verifierId: USER.laura });
      expect(d.status, j(d)).toBe(200);
      expect((await taskById(a.taskId)).outcome).toBe('superseded');
      expect((await sql(`select status from action_postponements where task_id = $1`, [a.taskId]))[0].status).toBe('superseded');
    },
    'action_review|POST /actions/:id/proofs': async () => {
      const a = await pendingReview();
      expect((await uploadProof(a.id, USER.chiara)).status).toBe(201);
    },
    'action_review|POST /actions/:id/declare-done': async () => {
      const a = await pendingReview();
      expect((await uploadProof(a.id, USER.chiara)).status).toBe(201);
      const d = await call(app, 'POST', `/actions/${a.id}/declare-done`, USER.chiara, { rationale: R, verifierId: USER.laura });
      expect(d.status, j(d)).toBe(200);
      expect((await taskById(a.taskId)).outcome).toBe('superseded');
      expect((await sql(`select status from actions where id = $1`, [a.id]))[0].status).toBe('declared_done');
    },
    'comparison_reference_lowering|POST /comparison/references': async () => {
      // confronto (conf-0.1.0): con l'abbassamento in sospeso e senza destinatario, alzare il riferimento resta possibile e lo supera
      await raw(`insert into tenant_modules (tenant_id, module, active, changed_at) values ($1, 'benchmark', true, now()) on conflict (tenant_id, module) do update set active = true`, [TENANT.alfa]);
      const s = await call(app, 'POST', '/comparison/references', USER.fserra, { indicatorKey: 'requirements_covered', kind: 'internal_target', value: 85, sourceText: 'Piano di governo 2026', rationale: R });
      expect(s.status, j(s)).toBe(201);
      const p = await call(app, 'POST', '/comparison/references', USER.laura, { indicatorKey: 'requirements_covered', kind: 'internal_target', value: 75, sourceText: 'Piano di governo 2026', rationale: R });
      expect(p.status, j(p)).toBe(202);
      await unassign(p.body.taskId);
      const up = await call(app, 'POST', '/comparison/references', USER.laura, { indicatorKey: 'requirements_covered', kind: 'internal_target', value: 90, sourceText: 'Piano di governo 2026', rationale: R });
      expect(up.status, j(up)).toBe(201);
      expect((await taskById(p.body.taskId)).outcome).toBe('superseded');
      expect((await sql(`select status from comparison_references where id = $1`, [p.body.id]))[0].status).toBe('superseded');
    },
  };

  async function pendingExclusion() {
    const id = await report(SYSTEM.smartHub);
    await triage(id, { personalDataBreach: 'yes', breachHighRisk: 'yes' });
    const obls = (await call(app, 'GET', `/incidents/${id}/obligations`, USER.laura)).body?.items ?? [];
    const o = obls.find((x: any) => String(x.regime).startsWith('gdpr') && x.allowedActions?.includes('assess'));
    expect(o, JSON.stringify(obls)).toBeTruthy();
    const p = await call(app, 'PATCH', `/notification-obligations/${o.id}`, USER.laura, { assessment: 'not_required', rationale: R });
    expect(p.status, j(p)).toBe(202);
    await unassign(p.body.approvalTaskId);
    // con la proposta in sospeso l'invio e il ritorno a «dovuta» restano tra le azioni possibili
    const v = ((await call(app, 'GET', `/incidents/${id}/obligations`, USER.laura)).body?.items ?? []).find((x: any) => x.id === o.id);
    expect(v.allowedActions).toEqual(['assess', 'submit']);
    return { o: o.id as string, taskId: p.body.approvalTaskId as string };
  }
  async function pendingPostponement() {
    const a = await incidentAction({ systemId: SYSTEM.forecastVendite, owner: USER.chiara });
    const p = await call(app, 'POST', `/actions/${a.id}/postpone`, USER.chiara, { newDueDate: '2027-01-05', rationale: R });
    expect(p.status, j(p)).toBe(202);
    await unassign(p.body.approvalTaskId);
    return { id: a.id, taskId: p.body.approvalTaskId as string };
  }
  async function pendingReview() {
    const a = await incidentAction({ systemId: SYSTEM.forecastVendite, owner: USER.chiara, postponements: 2 });
    const p = await call(app, 'POST', `/actions/${a.id}/postpone`, USER.chiara, { newDueDate: '2027-01-05', rationale: R });
    expect(p.status, j(p)).toBe(409);
    await unassign(p.body.error.details.reviewTaskId);
    const v = (await call(app, 'GET', `/actions/${a.id}`, USER.chiara)).body;
    expect(v.allowedActions ?? v.permissions?.allowedActions ?? []).toEqual(expect.arrayContaining(['attach_proof', 'declare_done']));
    return { id: a.id, taskId: p.body.error.details.reviewTaskId as string };
  }
  async function disputeWithPendingWaiver() {
    const [d] = await sql(`select id from vendor_disputes where tenant_id = $1 and status not in ('closed','escalated') order by created_at limit 1`, [TENANT.alfa]);
    expect(d, 'serve una contestazione nel seed dei fornitori').toBeTruthy();
    // inviata (il seed la lascia in bozza): la penale si decide dopo l'invio
    await raw(`update vendor_disputes set sent_at = now(), penalty_decision = null, penalty_waiver_status = null where id = $1`, [d.id]);
    const [t] = await raw(
      `insert into tasks (tenant_id, kind, category, module, title, allowed_actions, resolves_condition, subject_type, subject_id, status, requested_by, created_at)
       values ($1, 'decision', 'penalty_waiver', 'vendors', 'Rinuncia di prova', '["approve","reject"]'::jsonb, $3, 'vendor_dispute', $2, 'open', $4, now()) returning id`,
      [TENANT.alfa, d.id, `penalty_waiver:${d.id}`, USER.chiara],
    );
    await raw(`update vendor_disputes set penalty_decision = 'waived', penalty_waiver_status = 'pending', penalty_waiver_task_id = $2, penalty_waiver_requested_by = $3 where id = $1`, [d.id, t.id, USER.chiara]);
    return { id: d.id as string, taskId: t.id as string };
  }

  it('ogni coppia (riduzione, atto protettivo) del registro ha il suo caso, e nessun caso è in più', () => {
    const want = Object.entries(DECISION_CATEGORIES).flatMap(([c, d]) => (d.reduction ? d.protective.map((k) => `${c}|${k}`) : []));
    expect(want.length).toBeGreaterThanOrEqual(13);
    expect(Object.keys(scenarios).sort()).toEqual([...want].sort());
  });

  for (const [c, d] of Object.entries(DECISION_CATEGORIES)) {
    if (!d.reduction) continue;
    for (const k of d.protective) {
      it(`${c} in sospeso senza destinatario: «${k}» riesce (${d.meanwhile})`, async () => {
        const fn = scenarios[`${c}|${k}`];
        expect(fn, `${c}|${k}`).toBeTruthy();
        await fn();
      });
    }
  }
});

describe('T-205: decadenza quando manca chi può decidere', () => {
  it('[DIFETTO T-205 interno] esclusione proposta quando tutti i decisori sono parti: decade subito, resta dovuta, si invia', async () => {
    const id = await report(SYSTEM.smartHub, USER.roberto);
    await triage(id, { personalDataBreach: 'yes', breachHighRisk: 'yes' });
    const obls = (await call(app, 'GET', `/incidents/${id}/obligations`, USER.laura)).body?.items ?? [];
    const o = obls.find((x: any) => String(x.regime) === 'gdpr_art33' && x.allowedActions?.includes('assess'));
    expect(o, JSON.stringify(obls)).toBeTruthy();
    const p = await call(app, 'PATCH', `/notification-obligations/${o.id}`, USER.laura, { assessment: 'not_required', rationale: R });
    expect([p.status, p.body.lapsed, p.body.lapseOutcome], j(p)).toEqual([202, true, 'non approvata: manca chi può decidere']);
    const t = await taskById(p.body.approvalTaskId);
    expect([t.status, t.outcome]).toEqual(['cancelled', 'lapsed_no_decider']);
    const [ev] = await sql(`select summary from audit_events where action = 'decision.lapsed_no_decider' and entity_id = $1`, [o.id]);
    expect(ev?.summary).toMatch(/resta dovuta/);
    const notified = await sql(`select user_id from notifications where event = 'decision.lapsed_no_decider' and link_id = $1`, [p.body.approvalTaskId]).catch(() => null);
    if (notified) expect(notified.map((n: any) => n.user_id)).toEqual(expect.arrayContaining([USER.fserra, USER.roberto]));
    const s = await call(app, 'POST', `/notification-obligations/${o.id}/submit`, USER.laura, { submittedAt: nowIso(60_000), recipient: 'Garante per la protezione dei dati personali', channel: 'Portale del Garante', factsEstablished: 'Violazione di dati di prova, comunicazione prudenziale.' });
    expect(s.status, j(s)).toBe(200);
  });

  it('rinvio senza nessuno che decida: dopo il termine breve il giro quotidiano lo fa decadere e resta la scadenza', async () => {
    const a = await incidentAction({ systemId: SYSTEM.forecastVendite, owner: USER.chiara });
    const p = await call(app, 'POST', `/actions/${a.id}/postpone`, USER.chiara, { newDueDate: '2027-01-05', rationale: R });
    expect(p.status, j(p)).toBe(202);
    await raw(`update tasks set assignee_id = null where id = $1`, [p.body.approvalTaskId]);
    const { sweepLapses } = await import('../src/domain/lapse.js');
    // prima del termine breve non decade
    const { now } = await import('../src/util/clock.js');
    await inTx((tx) => sweepLapses(tx, TENANT.alfa, now()));
    expect((await taskById(p.body.approvalTaskId)).status).toBe('open');
    await raw(`update tasks set created_at = created_at - interval '3 days' where id = $1`, [p.body.approvalTaskId]);
    expect(await inTx((tx) => sweepLapses(tx, TENANT.alfa, now()))).toBeGreaterThanOrEqual(1);
    expect((await taskById(p.body.approvalTaskId)).outcome).toBe('lapsed_no_decider');
    expect((await sql(`select status from action_postponements where task_id = $1`, [p.body.approvalTaskId]))[0].status).toBe('lapsed');
    expect((await sql(`select due_date::text as d from actions where id = $1`, [a.id]))[0].d).toBe('2026-12-20');
  });
});

describe('T-205: decisioni di persone disattivate riassegnate dal punto unico, con il passaggio registrato', () => {
  it('gravità più bassa affidata a Franco (CAIO, poi disattivato): passa al vertice (T-206: mai sotto il livello CAIO); alla riattivazione torna a lui', async () => {
    const id = await report(SYSTEM.forecastVendite, USER.paolo);
    await triage(id, { harmLevel: 3, extent: 3, reversibility: 2 });
    const p = await call(app, 'POST', `/incidents/${id}/severity-revisions`, USER.paolo, { harmLevel: 1, extent: 1, reversibility: 1, rationale: R });
    expect(p.status, j(p)).toBe(202);
    const taskId = p.body.taskId as string;
    const original = (await taskById(taskId)).assignee_id!;
    expect(original).toBe(USER.fserra);
    await sql(`update users set active = false where id = $1`, [original]);
    try {
      const { recomputeAssignmentsAfterDisable } = await import('../src/domain/assignments.js');
      await inTx((tx) => recomputeAssignmentsAfterDisable(tx, ACTOR(USER.laura, 'compliance')));
      const now1 = (await taskById(taskId)).assignee_id;
      expect(now1).not.toBe(original);
      expect(now1).toBe(USER.roberto);
      const [h] = await sql(`select status from task_handoffs where task_id = $1 and from_user_id = $2`, [taskId, original]);
      expect(h?.status).toBe('open');
    } finally {
      await sql(`update users set active = true where id = $1`, [original]);
    }
    const { recomputeAfterReactivation } = await import('../src/domain/assignments.js');
    await inTx((tx) => recomputeAfterReactivation(tx, ACTOR(USER.laura, 'compliance'), original));
    expect((await taskById(taskId)).assignee_id).toBe(original);
  });
});
