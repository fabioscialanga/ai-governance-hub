/**
 * audit-0.10.1 — quindicesima riprova.
 * T-206: la riassegnazione dopo una disattivazione (e il ritorno alla riattivazione) usa la STESSA funzione della scelta
 * iniziale (`pickTaskDecider`: stesse parti in causa, ruoli fissati alla nascita, mai sotto quel livello). Test generato
 * dal registro: per ogni categoria del punto unico «assegna → disattiva → chi la riceve è ammesso, oppure nessuno».
 * T-207: niente riproposte senza decisore (409 NO_DECIDER), un solo avviso urgente per oggetto, tetto alle proposte
 * ripetute (409 REDUCTION_REPEAT_LIMIT, segnale al vertice), niente ciclo «riesame decaduto → nuovo rinvio».
 * In più, provati fino in fondo: decadenza dopo 48 ore di rinuncia alla penale e di riesame con il giro vero
 * (`runDeadlineJob`); ritorno alla persona riattivata diventata parte in causa; sostituto che ha già lavorato.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, MIN_PDF, multipart, SYSTEM, TENANT, TEST_ADMIN_DB, TEST_STORAGE, upload, USER } from './helpers.js';
import { admittedDecider, DECISION_RULES, pickTaskDecider, roleRank } from '../src/domain/policy.js';
import { setReferenceDate } from '../src/util/dates.js';
import { upgradeVendors } from '../src/seed/vendors-demo.js';

let app: FastifyInstance;
let admin: pg.Pool;
const R = 'Motivazione di prova sufficientemente lunga per il registro.';
const j = (r: { body: any }) => JSON.stringify(r.body);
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
const ACTOR = (userId: string, role: string) => ({ userId, tenantId: TENANT.alfa, role, name: 'Amministratore' }) as any;
async function withDb<T>(fn: (db: any) => Promise<T>): Promise<T> {
  const { createDb } = await import('../src/db/client.js');
  const { db, pool } = createDb(TEST_ADMIN_DB);
  try {
    return await fn(db);
  } finally {
    await pool.end();
  }
}
const inTx = <T>(fn: (tx: any) => Promise<T>) => withDb((db) => db.transaction(async (tx: any) => fn(tx)));
async function disable(ids: string[]) {
  await sql(`update users set active = false where id = any($1::uuid[])`, [ids]);
  const { recomputeAssignmentsAfterDisable } = await import('../src/domain/assignments.js');
  return inTx((tx) => recomputeAssignmentsAfterDisable(tx, ACTOR(USER.laura, 'compliance')));
}
async function reactivate(id: string) {
  await sql(`update users set active = true where id = $1`, [id]);
  const { recomputeAfterReactivation } = await import('../src/domain/assignments.js');
  return inTx((tx) => recomputeAfterReactivation(tx, ACTOR(USER.laura, 'compliance'), id));
}
type TaskRowLite = { id: string; status: string; outcome: string | null; assignee_id: string | null; category: string; subject_type: string | null; subject_id: string | null; resolves_condition: string | null; assessed_by: string | null; requested_by: string | null; system_id: string | null; evidence_id: string | null; decider_roles: string[] | null };
async function task(id: string): Promise<TaskRowLite> {
  return (await sql(`select id, status::text, outcome, assignee_id, category, subject_type, subject_id, resolves_condition, assessed_by, requested_by, system_id, evidence_id, decider_roles from tasks where id = $1`, [id]))[0];
}
const like = (t: TaskRowLite) => ({ id: t.id, category: t.category, subjectType: t.subject_type, subjectId: t.subject_id, resolvesCondition: t.resolves_condition, assessedBy: t.assessed_by, requestedBy: t.requested_by, systemId: t.system_id, evidenceId: t.evidence_id, deciderRoles: t.decider_roles });
const roleOf = async (id: string) => (await sql(`select role from users where id = $1`, [id]))[0].role as string;

async function report(systemId: string, user = USER.sara) {
  const r = await call(app, 'POST', '/incidents', user, { systemId, title: 'Prova T-206', whatHappened: 'Risposte sbagliate a un gruppo di clienti.', detectedAt: nowIso(120_000), detectedBy: 'monitoring', urgencyHint: 'no' });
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
const openOf = async (subjectId: string, category: string) =>
  (await sql(`select id from tasks where subject_id = $1 and category = $2 and status = 'open' order by created_at desc limit 1`, [subjectId, category]))[0]?.id as string | undefined;

let seq = 0;
async function incidentAction(o: { systemId: string; owner: string; postponements?: number }) {
  const incId = await report(o.systemId);
  await triage(incId);
  const code = `AZ-T206-${String(++seq).padStart(3, '0')}`;
  const [src] = await sql(`select id from actions where tenant_id = $1 order by code limit 1`, [TENANT.alfa]);
  const c = await admin.connect();
  try {
    await c.query('begin');
    await c.query(`set local session_replication_role = replica`);
    await c.query(`create temp table t206_a on commit drop as select * from actions where id = $1`, [src.id]);
    await c.query(
      `update t206_a set id = gen_random_uuid(), code = $1, origin_type = 'incident', origin_id = $2, system_id = $3, owner_id = $4, verifier_id = null,
         status = 'open', postponements = $5, due_date = '2026-12-20', original_due_date = '2026-12-20', declared_done_at = null, declared_done_by = null,
         verified_at = null, verified_by = null, verification_outcome = null, verification_rationale = null, replaced_by_id = null, recurrence_of_id = null,
         duty_kind = 'operational', created_at = now(), updated_at = now(), row_version = 1`,
      [code, incId, o.systemId, o.owner, o.postponements ?? 0],
    );
    const r = await c.query(`insert into actions select * from t206_a returning id`);
    await c.query('commit');
    return r.rows[0].id as string;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}
async function sentDispute() {
  const [d] = await sql(`select id from vendor_disputes where tenant_id = $1 and status not in ('closed','escalated') order by created_at limit 1`, [TENANT.alfa]);
  // il seed la lascia in bozza: inviata, penale da decidere di nuovo, nessuna rinuncia aperta
  await raw(`update tasks set status = 'cancelled' where subject_id = $1 and category = 'penalty_waiver' and status = 'open'`, [d.id]);
  await raw(`update vendor_disputes set sent_at = now(), penalty_decision = null, penalty_waiver_status = null, penalty_waiver_task_id = null where id = $1`, [d.id]);
  return d.id as string;
}

/** Per ogni categoria del punto unico: crea un'attività aperta con il destinatario scelto dalla regola; ritorna il suo id. */
const builders: Record<string, () => Promise<string>> = {
  severity_downgrade: async () => {
    const id = await report(SYSTEM.forecastVendite, USER.paolo);
    await triage(id, { harmLevel: 3, extent: 3, reversibility: 2 });
    const r = await call(app, 'POST', `/incidents/${id}/severity-revisions`, USER.paolo, { harmLevel: 1, extent: 1, reversibility: 1, rationale: R });
    expect(r.status, j(r)).toBe(202);
    return r.body.taskId;
  },
  obligation_exclusion: async () => {
    // SmartHub (Forecast non ha comunicazioni GDPR): decide il vertice, Franco e Laura sono parti
    const id = await report(SYSTEM.smartHub);
    await triage(id, { personalDataBreach: 'yes', breachHighRisk: 'yes' });
    const o = ((await call(app, 'GET', `/incidents/${id}/obligations`, USER.laura)).body?.items ?? []).find((x: any) => String(x.regime).startsWith('gdpr') && x.allowedActions?.includes('assess'));
    expect(o).toBeTruthy();
    const p = await call(app, 'PATCH', `/notification-obligations/${o.id}`, USER.laura, { assessment: 'not_required', rationale: R });
    expect(p.status, j(p)).toBe(202);
    return p.body.approvalTaskId;
  },
  incident_not_incident: async () => {
    const id = await report(SYSTEM.forecastVendite, USER.paolo);
    const p = await call(app, 'POST', `/incidents/${id}/not-an-incident`, USER.paolo, { rationale: R });
    expect(p.status, j(p)).toBe(202);
    return p.body.taskId;
  },
  containment_ratification: async () => {
    const id = await report(SYSTEM.smartHub);
    await triage(id, { harmLevel: 3, extent: 3, reversibility: 2 });
    const u = await call(app, 'POST', `/incidents/${id}/containments`, USER.paolo, { level: 'c3', description: 'Funzione automatica disattivata.', proportionalityRationale: 'Misura proporzionata al danno osservato.', appliedAt: nowIso(30_000), urgent: true, preservationConfirmed: true });
    expect(u.status, j(u)).toBe(201);
    return (await openOf(id, 'containment_ratification'))!;
  },
  containment_confirmation: async () => {
    const id = await report(SYSTEM.smartHub);
    await triage(id, { harmLevel: 4, extent: 3, reversibility: 3 });
    const c = await call(app, 'POST', `/incidents/${id}/containments`, USER.paolo, { level: 'c1', description: 'Controllo manuale delle risposte.', proportionalityRationale: 'Misura proporzionata al danno osservato.', appliedAt: nowIso(30_000) });
    expect(c.status, j(c)).toBe(201);
    return (await openOf(id, 'containment_confirmation'))!;
  },
  evidence_review: async () => {
    const [c] = await sql(`select id from controls where system_id = $1 order by id limit 1`, [SYSTEM.forecastVendite]);
    const up = await upload(app, SYSTEM.forecastVendite, USER.paolo, { controlId: c.id, title: 'Prova T-206' }, { name: 'e.pdf', content: MIN_PDF, type: 'application/pdf' });
    expect(up.status, j(up)).toBe(201);
    return (await sql(`select id from tasks where evidence_id = $1 and category = 'evidence_review' and status = 'open'`, [up.body.id]))[0].id;
  },
  penalty_waiver: async () => {
    const d = await sentDispute();
    const p = await call(app, 'POST', `/vendor-disputes/${d}/penalty`, USER.chiara, { decision: 'waived', rationale: R });
    expect(p.status, j(p)).toBe(202);
    return p.body.taskId;
  },
  plan_escalation: async () => {
    // costruita: un piano oltre il termine richiede settimane di calendario; la regola legge il livello dal piano
    const d = await sentDispute();
    const [t] = await raw(
      `insert into tasks (tenant_id, kind, category, module, title, allowed_actions, resolves_condition, subject_type, subject_id, status, created_at)
       values ($1, 'decision', 'plan_escalation', 'vendors', 'Escalation di prova', '["approve","reject"]'::jsonb, 'plan_escalation:00000000-0000-4000-8000-000000000000', 'vendor_dispute', $2, 'open', now()) returning id`,
      [TENANT.alfa, d],
    );
    const pick = await withDb(async (db) => pickTaskDecider(db, TENANT.alfa, like(await task(t.id))));
    await raw(`update tasks set assignee_id = $2, decider_roles = $3 where id = $1`, [t.id, pick.userId, pick.roles]);
    return t.id;
  },
  action_postponement: async () => {
    const a = await incidentAction({ systemId: SYSTEM.forecastVendite, owner: USER.paolo });
    const p = await call(app, 'POST', `/actions/${a}/postpone`, USER.paolo, { newDueDate: '2027-01-05', rationale: R });
    expect(p.status, j(p)).toBe(202);
    return p.body.approvalTaskId;
  },
  action_review: async () => {
    const a = await incidentAction({ systemId: SYSTEM.forecastVendite, owner: USER.chiara, postponements: 2 });
    const p = await call(app, 'POST', `/actions/${a}/postpone`, USER.chiara, { newDueDate: '2027-01-05', rationale: R });
    expect(p.status, j(p)).toBe(409);
    return p.body.error.details.reviewTaskId;
  },
  comparison_reference_lowering: async () => {
    // confronto (conf-0.1.0): il CAIO imposta un obiettivo, Compliance propone di abbassarlo → decide il vertice
    await raw(`insert into tenant_modules (tenant_id, module, active, changed_at) values ($1, 'benchmark', true, now()) on conflict (tenant_id, module) do update set active = true`, [TENANT.alfa]);
    const key = ['inventory', 'risk_approved', 'requirements_covered', 'human_oversight', 'fully_documented'][seq++ % 5];
    const s = await call(app, 'POST', '/comparison/references', USER.fserra, { indicatorKey: key, kind: 'internal_target', value: 90, sourceText: 'Piano di governo 2026', rationale: R });
    expect(s.status, j(s)).toBe(201);
    const p = await call(app, 'POST', '/comparison/references', USER.laura, { indicatorKey: key, kind: 'internal_target', value: 80, sourceText: 'Piano di governo 2026', rationale: R });
    expect(p.status, j(p)).toBe(202);
    return p.body.taskId;
  },
};

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  await upgradeVendors(TEST_ADMIN_DB, TEST_STORAGE);
  setReferenceDate('2026-11-30');
});
afterAll(async () => {
  await sql(`update users set active = true where tenant_id = $1`, [TENANT.alfa]).catch(() => undefined);
  setReferenceDate('2026-11-30');
  await admin?.end();
  await app?.close();
});

describe('T-206: la riassegnazione usa la stessa regola della scelta iniziale (test generato dal registro)', () => {
  it('ogni categoria del punto unico ha il suo caso', () => {
    expect(Object.keys(builders).sort()).toEqual(Object.keys(DECISION_RULES).sort());
  });

  for (const c of Object.keys(DECISION_RULES)) {
    it(`${c}: assegna → disattiva l’assegnatario → chi la riceve è ammesso dalla regola iniziale (mai sotto il suo livello), oppure nessuno`, async () => {
      const id = await builders[c]();
      const before = await task(id);
      const a = before.assignee_id!;
      expect(a, `${c}: la scelta iniziale deve trovare qualcuno`).toBeTruthy();
      expect(before.decider_roles?.length ?? 0, `${c}: ruoli fissati alla nascita`).toBeGreaterThanOrEqual(1);
      try {
        await disable([a]);
        const after = await task(id);
        if (after.status === 'open' && after.assignee_id && after.assignee_id !== a) {
          const adm = await withDb((db) => admittedDecider(db, TENANT.alfa, like(after), after.assignee_id!));
          expect(adm, `${c}: ${after.assignee_id}`).toMatchObject({ ok: true });
          const floor = Math.min(...(before.decider_roles?.length ? before.decider_roles : ['system_owner']).map(roleRank));
          const r = await roleOf(after.assignee_id);
          expect(roleRank(r) >= floor || (before.decider_roles ?? []).includes(r), `${c}: ${r} sotto il livello ${before.decider_roles}`).toBe(true);
          const [h] = await sql(`select status from task_handoffs where task_id = $1 and from_user_id = $2`, [id, a]);
          expect(h?.status).toBe('open');
        } else {
          // nessuno ammesso: decaduta (termini in ore) oppure ancora segnalata «manca chi può farlo» (termini in giorni)
          const lapsed = after.status === 'cancelled' && after.outcome === 'lapsed_no_decider';
          const [f] = await sql(`select count(*)::int as n from tasks t, jsonb_array_elements(coalesce(t.facts, '[]'::jsonb)) f where t.id = $1 and f->>'raw' = 'assignee_inactive'`, [id]);
          const flagged = after.status === 'open' && after.assignee_id === a && f.n > 0;
          expect({ c, status: after.status, outcome: after.outcome, assignee: after.assignee_id, lapsed, flagged }).toMatchObject({ c, ...(lapsed ? { lapsed: true } : { flagged: true }) });
        }
      } finally {
        await reactivate(a);
      }
    });
  }

  it('[DIFETTO T-206 interno] gravità più bassa chiesta dal CAIO (enterprise → vertice): disattivato il vertice NON passa a Compliance, decade', async () => {
    const id = await report(SYSTEM.forecastVendite);
    await triage(id, { harmLevel: 3, extent: 3, reversibility: 2 });
    const r = await call(app, 'POST', `/incidents/${id}/severity-revisions`, USER.fserra, { harmLevel: 1, extent: 1, reversibility: 1, rationale: R });
    expect(r.status, j(r)).toBe(202);
    const t0 = await task(r.body.taskId);
    expect([t0.assignee_id, t0.decider_roles]).toEqual([USER.roberto, ['board']]);
    try {
      await disable([USER.roberto]);
      const t1 = await task(r.body.taskId);
      expect([t1.status, t1.outcome]).toEqual(['cancelled', 'lapsed_no_decider']);
      expect((await sql(`select severity from incidents where id = $1`, [id]))[0].severity).toBe((await sql(`select from_severity from incident_severity_revisions where task_id = $1`, [r.body.taskId]))[0].from_severity);
    } finally {
      await reactivate(USER.roberto);
    }
    // anche se arrivasse a Compliance (a mano), l'approvazione è rifiutata: sotto il livello della regola
    const r2 = await call(app, 'POST', `/incidents/${id}/severity-revisions`, USER.fserra, { harmLevel: 1, extent: 1, reversibility: 2, rationale: R });
    expect(r2.status, j(r2)).toBe(202);
    await raw(`update tasks set assignee_id = $1 where id = $2`, [USER.laura, r2.body.taskId]);
    const d = await call(app, 'POST', `/tasks/${r2.body.taskId}/decision`, USER.laura, { action: 'approve', rationale: R });
    expect([d.status, d.body.error?.details?.rule], j(d)).toEqual([403, 'SoD-RED-2']);
    // i ruoli fissati alla nascita non si cambiano nemmeno nel database
    await expect(admin.query(`update tasks set decider_roles = '{compliance}' where id = $1`, [r2.body.taskId])).rejects.toThrow(/T-206/);
  });

  it('ritorno alla riattivazione: chi nel frattempo è diventato parte in causa non la riprende (resta al sostituto)', async () => {
    const id = await builders.severity_downgrade();
    expect((await task(id)).assignee_id).toBe(USER.fserra);
    const [sys] = await sql(`select owner_id from ai_systems where id = $1`, [SYSTEM.forecastVendite]);
    try {
      await disable([USER.fserra]);
      // T-206: non Compliance (sotto il livello «CAIO» della regola) ma il vertice
      expect((await task(id)).assignee_id).toBe(USER.roberto);
      // Franco diventa responsabile dell'impiego (parte in causa) mentre è disattivato
      await raw(`update ai_systems set owner_id = $1 where id = $2`, [USER.fserra, SYSTEM.forecastVendite]);
    } finally {
      await reactivate(USER.fserra);
      await raw(`update ai_systems set owner_id = $1 where id = $2`, [sys.owner_id, SYSTEM.forecastVendite]);
    }
    expect((await task(id)).assignee_id).toBe(USER.roberto);
    const [h] = await sql(`select status, resolution_note from task_handoffs where task_id = $1 and from_user_id = $2`, [id, USER.fserra]);
    expect(h.status).toBe('kept');
    expect(h.resolution_note).toMatch(/parte in causa/);
  });

  it('ritorno alla riattivazione: se il sostituto ci ha già lavorato, l’attività resta a lui', async () => {
    const id = await builders.severity_downgrade();
    try {
      await disable([USER.fserra]);
      expect((await task(id)).assignee_id).toBe(USER.roberto);
      // lavoro del sostituto sull'attività, registrato con la stessa funzione del registro usata dai servizi
      const { recordEvent } = await import('../src/audit/audit.js');
      await inTx((tx) => recordEvent(tx, ACTOR(USER.roberto, 'board'), TENANT.alfa, { action: 'task.note_added', entityType: 'task', entityId: id, systemId: SYSTEM.forecastVendite, summary: 'Nota di lavoro del sostituto' }));
    } finally {
      await reactivate(USER.fserra);
    }
    expect((await task(id)).assignee_id).toBe(USER.roberto);
    const [h] = await sql(`select status, resolution_note from task_handoffs where task_id = $1 and from_user_id = $2`, [id, USER.fserra]);
    expect([h.status, h.resolution_note]).toEqual(['kept', expect.stringMatching(/già lavorato/)]);
  });

  it('attività segnalata (nessun sostituto) e persona diventata parte in causa: alla riattivazione non le torna', async () => {
    const d = await sentDispute();
    const p = await call(app, 'POST', `/vendor-disputes/${d}/penalty`, USER.chiara, { decision: 'waived', rationale: R });
    expect(p.status, j(p)).toBe(202);
    expect((await task(p.body.taskId)).assignee_id).toBe(USER.fserra);
    const [v] = await sql(`select v.id, v.relationship_owner_id from vendor_disputes d join vendors v on v.id = d.vendor_id where d.id = $1`, [d]);
    try {
      await disable([USER.fserra, USER.roberto]);
      const t1 = await task(p.body.taskId);
      expect([t1.status, t1.assignee_id]).toEqual(['open', USER.fserra]); // termini in giorni: segnalata, non decaduta
      await raw(`update vendors set relationship_owner_id = $1 where id = $2`, [USER.fserra, v.id]);
    } finally {
      await reactivate(USER.roberto);
      await reactivate(USER.fserra);
      await raw(`update vendors set relationship_owner_id = $1 where id = $2`, [v.relationship_owner_id, v.id]);
    }
    // Franco ora gestisce il rapporto (parte in causa): l'attività passa a chi la regola ammette (il vertice), non a lui
    const t2 = await task(p.body.taskId);
    expect(t2.assignee_id).toBe(USER.roberto);
    expect((await sql(`select count(*)::int as n from audit_events where action = 'task.not_returned' and entity_id = $1`, [p.body.taskId]))[0].n).toBe(1);
  });
});

describe('T-207: niente riproposte senza limite', () => {
  it('[DIFETTO T-207 interno] esclusione senza nessuno ammesso: la prima decade (un avviso), le altre → 409 NO_DECIDER senza avvisi', async () => {
    const id = await report(SYSTEM.smartHub, USER.roberto);
    await triage(id, { personalDataBreach: 'yes', breachHighRisk: 'yes' });
    const o = ((await call(app, 'GET', `/incidents/${id}/obligations`, USER.laura)).body?.items ?? []).find((x: any) => String(x.regime) === 'gdpr_art33' && x.allowedActions?.includes('assess'));
    const before = Number((await sql(`select count(*)::int as n from notifications where event = 'decision.lapsed_no_decider'`))[0].n);
    const statuses: string[] = [];
    for (let i = 0; i < 6; i++) {
      const p = await call(app, 'PATCH', `/notification-obligations/${o.id}`, USER.laura, { assessment: 'not_required', rationale: `${R} (${i + 1})` });
      statuses.push(`${p.status}${p.body.lapsed ? ':lapsed' : p.body.error ? `:${p.body.error.code}` : ''}`);
    }
    expect(statuses).toEqual(['202:lapsed', ...Array(5).fill('409:NO_DECIDER')]);
    const after = Number((await sql(`select count(*)::int as n from notifications where event = 'decision.lapsed_no_decider'`))[0].n);
    // un avviso per ciascun CAIO e membro del vertice attivo, una volta sola
    const gov = Number((await sql(`select count(*)::int as n from users where tenant_id = $1 and active and role in ('caio','board')`, [TENANT.alfa]))[0].n);
    expect(after - before).toBe(gov);
    // la comunicazione resta dovuta e si invia
    const s = await call(app, 'POST', `/notification-obligations/${o.id}/submit`, USER.laura, { submittedAt: nowIso(60_000), recipient: 'Garante per la protezione dei dati personali', channel: 'Portale del Garante', factsEstablished: 'Violazione di dati di prova, comunicazione prudenziale.' });
    expect(s.status, j(s)).toBe(200);
  });

  it('avvisi accorpati: decadenze consecutive sullo stesso oggetto aggiornano lo stesso avviso con un contatore', async () => {
    const id = await report(SYSTEM.forecastVendite, USER.paolo);
    const p = await call(app, 'POST', `/incidents/${id}/not-an-incident`, USER.paolo, { rationale: R });
    expect(p.status, j(p)).toBe(202);
    const { lapseNoDecider, reductionKey } = await import('../src/domain/lapse.js');
    await import('../src/incidents/service.js');
    // decadenza come la fa il giro quotidiano quando chi doveva decidere non c'è più (qui forzata sull'attività)
    const lapse = (taskId: string) => inTx(async (tx) => lapseNoDecider({ db: tx, tenantId: TENANT.alfa, actor: null }, await sqlTask(tx, taskId), 'prova'));
    expect(await lapse(p.body.taskId)).toBe(true);
    // la situazione cambia (un decisore c'è): si ripropone; poi decade di nuovo nella stessa serie
    const p2 = await call(app, 'POST', `/incidents/${id}/not-an-incident`, USER.paolo, { rationale: R });
    expect(p2.status, j(p2)).toBe(202);
    expect(await lapse(p2.body.taskId)).toBe(true);
    const t = await task(p.body.taskId);
    const key = reductionKey({ category: t.category, subjectId: t.subject_id, resolvesCondition: t.resolves_condition });
    const rows = await sql(`select title from notifications where event = 'decision.lapsed_no_decider' and user_id = $1 and dedupe_key like $2`, [USER.fserra, `lapse:incident_not_incident:${key}:%`]);
    expect(rows.length).toBe(1);
    expect(rows[0].title).toMatch(/\(2 volte\)/);
  });

  it('tetto alle riproposte con un decisore che respinge: la quarta → 409 REDUCTION_REPEAT_LIMIT, evento e avviso al vertice', async () => {
    const id = await report(SYSTEM.forecastVendite, USER.paolo);
    await triage(id, { harmLevel: 3, extent: 3, reversibility: 2 });
    for (let i = 0; i < 3; i++) {
      const r = await call(app, 'POST', `/incidents/${id}/severity-revisions`, USER.paolo, { harmLevel: 1, extent: 1, reversibility: 1, rationale: R });
      expect(r.status, j(r)).toBe(202);
      const t = await task(r.body.taskId);
      const d = await call(app, 'POST', `/tasks/${t.id}/decision`, t.assignee_id!, { action: 'reject', rationale: R });
      expect(d.status, j(d)).toBe(200);
    }
    const r4 = await call(app, 'POST', `/incidents/${id}/severity-revisions`, USER.paolo, { harmLevel: 1, extent: 1, reversibility: 1, rationale: R });
    expect([r4.status, r4.body.error?.code], j(r4)).toEqual([409, 'REDUCTION_REPEAT_LIMIT']);
    expect((await sql(`select count(*)::int as n from audit_events where action = 'decision.reduction_insistence' and after->>'key' = $1`, [`subject:${id}`]))[0].n).toBe(1);
    expect((await sql(`select count(*)::int as n from notifications where event = 'decision.reduction_insistence' and user_id = $1`, [USER.roberto]))[0].n).toBeGreaterThanOrEqual(1);
    // alzare la gravità resta sempre possibile
    const up = await call(app, 'POST', `/incidents/${id}/severity-revisions`, USER.paolo, { harmLevel: 4, extent: 3, reversibility: 3, rationale: R });
    expect(up.status, j(up)).toBe(200);
  });
});

describe('decadenza con il giro quotidiano vero (runDeadlineJob) e ciclo del riesame', () => {
  async function runJob() {
    const { runDeadlineJob } = await import('../src/jobs/deadlines.js');
    const { now } = await import('../src/util/clock.js');
    const errors: string[] = [];
    const r = await withDb((db) => runDeadlineJob(db, { tenantId: TENANT.alfa, at: now(), onError: (_t, e) => errors.push(String((e as Error)?.stack ?? e)) }));
    expect(errors).toEqual([]);
    return r;
  }

  it('rinuncia alla penale senza nessuno ammesso: dopo 48 ore il giro la fa decadere, la penale va decisa di nuovo', async () => {
    const d = await sentDispute();
    await disable([USER.fserra, USER.roberto]);
    let taskId: string;
    try {
      const p = await call(app, 'POST', `/vendor-disputes/${d}/penalty`, USER.chiara, { decision: 'waived', rationale: R });
      expect(p.status, j(p)).toBe(202);
      taskId = p.body.taskId;
      expect((await task(taskId)).assignee_id).toBeNull();
      await runJob();
      expect((await task(taskId)).status).toBe('open'); // prima delle 48 ore no
      await raw(`update tasks set created_at = created_at - interval '3 days' where id = $1`, [taskId]);
      await runJob();
    } finally {
      await reactivate(USER.roberto);
      await reactivate(USER.fserra);
    }
    expect((await task(taskId!)).outcome).toBe('lapsed_no_decider');
    expect((await sql(`select penalty_waiver_status from vendor_disputes where id = $1`, [d]))[0].penalty_waiver_status).toBe('lapsed');
    const a = await call(app, 'POST', `/vendor-disputes/${d}/penalty`, USER.chiara, { decision: 'applied', rationale: R });
    expect(a.status, j(a)).toBe(200);
  });

  it('riesame senza nessuno ammesso: dopo 48 ore decade (azione di nuovo da fare, scadenza invariata); un nuovo rinvio senza decisore → 409', async () => {
    const a = await incidentAction({ systemId: SYSTEM.smartHub, owner: USER.chiara, postponements: 2 });
    await disable([USER.roberto]);
    try {
      const p = await call(app, 'POST', `/actions/${a}/postpone`, USER.chiara, { newDueDate: '2027-01-05', rationale: R });
      expect(p.status, j(p)).toBe(409);
      const reviewId = p.body.error.details.reviewTaskId as string;
      expect((await task(reviewId)).assignee_id).toBeNull();
      await raw(`update tasks set created_at = created_at - interval '3 days' where id = $1`, [reviewId]);
      await runJob();
      expect((await task(reviewId)).outcome).toBe('lapsed_no_decider');
      const act = (await sql(`select status, due_date::text as due from actions where id = $1`, [a]))[0];
      expect([act.status, act.due]).toEqual(['open', '2026-12-20']);
      // il ciclo «riesame decaduto → nuovo rinvio → nuovo riesame» non riparte senza un fatto nuovo (un decisore)
      const again = await call(app, 'POST', `/actions/${a}/postpone`, USER.chiara, { newDueDate: '2027-01-05', rationale: R });
      expect([again.status, again.body.error?.code], j(again)).toEqual([409, 'NO_DECIDER']);
      expect((await sql(`select status from actions where id = $1`, [a]))[0].status).toBe('open');
    } finally {
      await reactivate(USER.roberto);
    }
    // con un decisore di nuovo ammesso il rinvio si può chiedere (riesame al vertice)
    const ok = await call(app, 'POST', `/actions/${a}/postpone`, USER.chiara, { newDueDate: '2027-01-05', rationale: R });
    expect([ok.status, ok.body.error?.code]).toEqual([409, 'POSTPONEMENT_LIMIT_REACHED']);
    expect((await task(ok.body.error.details.reviewTaskId)).assignee_id).toBe(USER.roberto);
  });
});

async function sqlTask(tx: any, id: string) {
  const { tasks } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  return (await tx.select().from(tasks).where(eq(tasks.id, id)))[0];
}
void multipart;
