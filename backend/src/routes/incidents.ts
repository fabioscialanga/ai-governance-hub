/**
 * Rotte degli incidenti, dell'analisi delle cause, delle comunicazioni dovute e della politica incidenti (contratto
 * 0.7.0, sezione AC). Le scritture richiedono il presidio `incidents` attivo; le letture restano disponibili in sola
 * lettura anche a presidio spento. Ogni regola è nel servizio, lato server.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import type { AppDeps } from '../app.js';
import { aiSystems } from '../db/schema.js';
import { incidentRcaVersions, incidents } from '../db/schema-mvp2.js';
import { notFound } from '../errors.js';
import { parse, pathId, zRationale, zUuid } from '../http/validation.js';
import { userNames } from '../domain/compliance.js';
import { LEVELS } from '../incidents/policy.js';
import { policyContentSchema } from '../incidents/policy.js';
import {
  addContainment,
  assertIncidentsActive,
  confirmContainment,
  explainClosureOverdue,
  genericWarnings,
  getIncident,
  getRcaRow,
  getSystemRow,
  incidentAccess,
  involvement,
  liftContainment,
  markContained,
  proposeNotIncident,
  putRca,
  rcaMissing,
  reportIncident,
  reviseSeverity,
  submitRca,
  triageIncident,
  type IncidentRow,
} from '../incidents/service.js';
import { incidentDetail, incidentSummary, incidentTimeline, obligationsView, obligationView, pendingTaskTimes } from '../incidents/view.js';
import { assessObligation, getObligation, submitObligation } from '../incidents/obligation-service.js';
import { policyView, proposePolicy } from '../incidents/policy-service.js';
import { containedLate } from '../incidents/subject.js';
import { withDenialAudit } from './denials.js';
import { registerTaskVisibility } from '../workflow/task-visibility.js';
import type { Principal } from '../auth/types.js';
import type { Executor } from '../db/client.js';

const isoInstant = z.string().trim().min(10).max(40);
const yesNo = z.enum(['yes', 'no', 'to_assess']);
const dim = z.number().int().min(1).max(4);

const listQuery = z
  .object({
    status: z.enum(['open', 'closed', 'doubtful', 'all']).default('open'),
    systemId: zUuid.optional(),
    mine: z.enum(['true', 'false']).optional(),
    severity: z.enum(['s1', 's2', 's3', 's4']).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    before: z.string().regex(/^\d{1,6}$/).optional(),
  })
  .strict();

const reportBody = z
  .object({
    systemId: zUuid,
    title: z.string().trim().min(1).max(200),
    whatHappened: z.string().trim().min(10).max(5000),
    detectedAt: isoInstant,
    detectedBy: z.enum(['control', 'monitoring', 'user_report', 'complaint', 'vendor', 'audit', 'offensive_test', 'other']),
    urgencyHint: z.enum(['yes', 'no', 'unknown']),
    firstEffectAt: isoInstant.optional(),
    firstEffectEstimated: z.boolean().optional(),
    becameAwareAt: isoInstant.optional(),
  })
  .strict();

const triageBody = z
  .object({
    family: z.enum(['attack', 'degradation', 'harmful_outcome']),
    harmLevel: dim,
    extent: dim,
    reversibility: dim,
    seriousIncidentCandidate: yesNo,
    personalDataBreach: yesNo,
    breachHighRisk: yesNo.optional(),
    art26_5Risk: z.enum(['yes', 'no']).optional(),
    incidentManagerId: zUuid,
    vendorInvolved: z.boolean().optional(),
    firstEffectAt: isoInstant.optional(),
    firstEffectEstimated: z.boolean().optional(),
    rationale: zRationale,
  })
  .strict();

const revisionBody = z
  .object({ harmLevel: dim, extent: dim, reversibility: dim, seriousIncidentCandidate: yesNo.optional(), personalDataBreach: yesNo.optional(), rationale: zRationale })
  .strict();

const containmentBody = z
  .object({
    level: z.enum(LEVELS),
    description: z.string().trim().min(10).max(2000),
    proportionalityRationale: z.string().trim().min(10).max(2000),
    appliedAt: isoInstant,
    urgent: z.boolean().optional(),
    preservationConfirmed: z.boolean().optional(),
  })
  .strict();

const rcaBody = z
  .object({
    causeText: z.string().max(5000),
    rootCauses: z.array(z.object({ id: z.string().max(40).optional(), text: z.string().trim().min(3).max(1000), canAct: z.boolean() }).strict()).max(20),
    detectionText: z.string().max(5000),
    detectionGaps: z.array(z.object({ id: z.string().max(40).optional(), text: z.string().trim().min(3).max(1000) }).strict()).max(20),
    lateContainmentCause: z.string().max(5000).nullable().optional(),
    vendorInvolved: z.boolean().optional(),
    vendorNote: z.string().max(2000).nullable().optional(),
  })
  .strict();

const assessBody = z
  .object({ assessment: z.enum(['required', 'not_required']), ownerId: zUuid.optional(), recipient: z.string().trim().max(500).optional(), rationale: zRationale })
  .strict();
const submitBody = z
  .object({
    submittedAt: isoInstant,
    recipient: z.string().trim().min(2).max(500),
    channel: z.string().trim().min(2).max(200),
    reference: z.string().trim().max(200).optional(),
    factsEstablished: z.string().trim().min(10).max(5000),
    factsProbable: z.string().trim().max(5000).optional(),
    unknowns: z.string().trim().max(5000).optional(),
  })
  .strict();

const RETURN_LABEL: Record<string, string> = {
  generic_cause: 'Causa troppo generica',
  missing_detection_analysis: 'Manca perché non ce ne siamo accorti',
  cause_not_actionable: 'Causa su cui non possiamo agire',
  insufficient_evidence: 'Mancano prove',
  other: 'Altro',
};

/** Incidente visibile per intero o come coinvolto: altrimenti 404, come se non esistesse (SEC-02). */
async function loadVisible(db: Executor, p: Principal, rawId: unknown): Promise<{ inc: IncidentRow; system: typeof aiSystems.$inferSelect; full: boolean }> {
  const id = pathId(rawId, 'Incidente');
  const inc = await getIncident(db, p.tenantId, id);
  const system = await getSystemRow(db, p.tenantId, inc.systemId);
  const a = await incidentAccess(db, p, inc, system);
  if (!a.visible) throw notFound('Incidente');
  return { inc, system, full: a.full };
}

const ctxOf = (db: any, p: Principal) => ({ db, tenantId: p.tenantId, actor: p });

// T-107: le attività di un incidente si leggono solo se l'incidente è visibile (o se ci lavori)
registerTaskVisibility({ subjectType: 'incident' }, async (db, p, task) => {
  if (!task.subjectId) return false;
  const [inc] = await db.select().from(incidents).where(and(eq(incidents.tenantId, p.tenantId), eq(incidents.id, task.subjectId)));
  if (!inc) return false;
  const system = await getSystemRow(db, p.tenantId, inc.systemId);
  return (await incidentAccess(db, p, inc, system)).visible;
});

export async function incidentRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/incidents', async (req) =>
    deps.tx(req, async (db, p) => {
      const q = parse(listQuery, req.query);
      const conds = [eq(incidents.tenantId, p.tenantId)];
      if (q.systemId) conds.push(eq(incidents.systemId, q.systemId));
      if (q.severity) conds.push(eq(incidents.severity, q.severity));
      const rows = (await db.select().from(incidents).where(and(...conds))).filter((i) =>
        q.status === 'open' ? !['closed', 'not_an_incident'].includes(i.status) : q.status === 'closed' ? i.status === 'closed' : q.status === 'doubtful' ? i.status === 'not_an_incident' : true,
      );
      const systems = new Map((await db.select().from(aiSystems).where(eq(aiSystems.tenantId, p.tenantId))).map((s) => [s.id, s]));
      const names = await userNames(db, p.tenantId);
      const visible: { i: IncidentRow; myRole: string | null }[] = [];
      for (const i of rows) {
        const s = systems.get(i.systemId)!;
        const a = await incidentAccess(db, p, i, s);
        if (!a.inList) continue;
        if (q.mine === 'true') {
          const inv = await involvement(db, p.tenantId, i, p.userId);
          if (!inv) continue;
        }
        visible.push({ i, myRole: a.myRole });
      }
      const rank = (s: string | null) => (s ? Number(s.slice(1)) : 0);
      visible.sort((a, b) => rank(a.i.severity) - rank(b.i.severity) || b.i.reportedAt.getTime() - a.i.reportedAt.getTime());
      const offset = q.before ? Number(q.before) : 0;
      const page = visible.slice(offset, offset + q.limit);
      const items = [];
      for (const v of page) items.push(await incidentSummary(db, p, v.i, systems.get(v.i.systemId)!, names, v.myRole));
      items.sort((a, b) => rank(a.severity) - rank(b.severity) || (a.nextStep.dueAt ?? '9').localeCompare(b.nextStep.dueAt ?? '9'));
      return { items, nextBefore: offset + page.length < visible.length ? String(offset + page.length) : null };
    }),
  );

  app.post('/incidents', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      const body = parse(reportBody, req.body);
      const r = await reportIncident(ctxOf(db, p), { ...body, systemId: body.systemId.toLowerCase() });
      const system = await getSystemRow(db, p.tenantId, r.incident.systemId);
      reply.status(201);
      return { incident: await incidentDetail(db, p, r.incident, system), workflowId: r.workflowId };
    }),
  );

  app.get('/incidents/:id', async (req) =>
    deps.tx(req, async (db, p) => {
      const { inc, system } = await loadVisible(db, p, (req.params as any).id);
      return incidentDetail(db, p, inc, system);
    }),
  );

  app.post('/incidents/:id/triage', async (req) => {
    const id = pathId((req.params as any).id, 'Incidente');
    return withDenialAudit(deps, req, { type: 'incident', id }, () =>
      deps.tx(req, async (db, p) => {
        await loadVisible(db, p, id);
        const body = parse(triageBody, req.body);
        const r = await triageIncident(ctxOf(db, p), id, { ...body, incidentManagerId: body.incidentManagerId.toLowerCase() });
        const system = await getSystemRow(db, p.tenantId, r.incident.systemId);
        const names = await userNames(db, p.tenantId);
        return { incident: await incidentDetail(db, p, r.incident, system), obligations: r.obligations.map((o) => obligationView(o, names, p)) }; // dopo la classificazione nessuna esclusione è in attesa
      }),
    );
  });

  app.post('/incidents/:id/severity-revisions', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      const { inc } = await loadVisible(db, p, (req.params as any).id);
      const body = parse(revisionBody, req.body);
      const r = await reviseSeverity(ctxOf(db, p), inc.id, body);
      if (r.status === 202) {
        reply.status(202);
        return { revision: r.revision, taskId: r.taskId, ...('lapsed' in r ? { lapsed: true, lapseOutcome: r.lapseOutcome } : {}) };
      }
      const system = await getSystemRow(db, p.tenantId, inc.systemId);
      return { revision: r.revision, incident: await incidentDetail(db, p, r.incident!, system) };
    }),
  );

  app.post('/incidents/:id/not-an-incident', async (req, reply) => {
    const id = pathId((req.params as any).id, 'Incidente');
    return withDenialAudit(deps, req, { type: 'incident', id }, () =>
      deps.tx(req, async (db, p) => {
        await loadVisible(db, p, id);
        const body = parse(z.object({ rationale: zRationale }).strict(), req.body);
        const r = await proposeNotIncident(ctxOf(db, p), id, body.rationale);
        reply.status(202);
        return r;
      }),
    );
  });

  app.post('/incidents/:id/containments', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      const { inc, system } = await loadVisible(db, p, (req.params as any).id);
      const body = parse(containmentBody, req.body);
      const r = await addContainment(ctxOf(db, p), inc.id, body);
      reply.status(201);
      return { containment: { id: r.containment.id, level: r.containment.level }, incident: await incidentDetail(db, p, r.incident, system) };
    }),
  );

  app.post('/incidents/:id/containments/:cid/confirm', async (req) => {
    const id = pathId((req.params as any).id, 'Incidente');
    const cid = pathId((req.params as any).cid, 'Misura di contenimento');
    return withDenialAudit(deps, req, { type: 'incident', id }, () =>
      deps.tx(req, async (db, p) => {
        const { system } = await loadVisible(db, p, id);
        const body = parse(z.object({ rationale: zRationale }).strict(), req.body);
        const r = await confirmContainment(ctxOf(db, p), id, cid, body.rationale);
        return { containment: { id: r.containment.id, confirmedAt: r.containment.confirmedAt?.toISOString() ?? null }, incident: await incidentDetail(db, p, r.incident, system) };
      }),
    );
  });

  app.post('/incidents/:id/containments/:cid/lift', async (req) =>
    deps.tx(req, async (db, p) => {
      const { inc, system } = await loadVisible(db, p, (req.params as any).id);
      const cid = pathId((req.params as any).cid, 'Misura di contenimento');
      const body = parse(z.object({ mode: z.enum(['lifted', 'made_permanent']), rationale: zRationale, acceptRisk: z.boolean().optional() }).strict(), req.body);
      const r = await liftContainment(ctxOf(db, p), inc.id, cid, body);
      return { containment: { id: r.containment.id, liftedAt: r.containment.liftedAt?.toISOString() ?? null, liftMode: r.containment.liftMode }, incident: await incidentDetail(db, p, r.incident, system) };
    }),
  );

  app.post('/incidents/:id/contained', async (req) =>
    deps.tx(req, async (db, p) => {
      const { inc, system } = await loadVisible(db, p, (req.params as any).id);
      const body = parse(z.object({ containedAt: isoInstant, rationale: zRationale }).strict(), req.body);
      const r = await markContained(ctxOf(db, p), inc.id, body);
      return { incident: await incidentDetail(db, p, r.incident, system) };
    }),
  );

  app.post('/incidents/:id/closure-overdue', async (req) =>
    deps.tx(req, async (db, p) => {
      const { inc, system } = await loadVisible(db, p, (req.params as any).id);
      const body = parse(z.object({ reason: z.string().trim().min(10).max(2000), expectedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict(), req.body);
      const r = await explainClosureOverdue(ctxOf(db, p), inc.id, body);
      return { incident: await incidentDetail(db, p, r.incident, system) };
    }),
  );

  app.get('/incidents/:id/timeline', async (req) =>
    deps.tx(req, async (db, p) => {
      const { inc } = await loadVisible(db, p, (req.params as any).id);
      const access = await incidentAccess(db, p, inc, await getSystemRow(db, p.tenantId, inc.systemId));
      // T-106: chi ha segnalato lo vedono solo chi vede il segnalante nel dettaglio e il segnalante stesso
      return incidentTimeline(db, p.tenantId, inc, access.seeReporter || inc.reporterId === p.userId);
    }),
  );

  // ------------------------------------------------------------ analisi delle cause

  const rcaView = async (db: Executor, p: Principal, inc: IncidentRow, full: boolean) => {
    const r = await getRcaRow(db, p.tenantId, inc.id);
    const names = await userNames(db, p.tenantId);
    const versions = await db.select().from(incidentRcaVersions).where(and(eq(incidentRcaVersions.tenantId, p.tenantId), eq(incidentRcaVersions.incidentId, inc.id)));
    const late = containedLate(inc);
    const author = r?.authorId ?? inc.incidentManagerId;
    const canEdit = inc.status === 'analysis' && (!r || ['draft', 'returned'].includes(r.status)) && (r ? r.authorId === p.userId : inc.incidentManagerId === p.userId || p.role === 'security');
    return {
      status: r?.status ?? 'draft',
      version: r?.version ?? 0,
      // i testi solo a chi vede l'incidente per intero
      causeText: full ? r?.causeText ?? '' : null,
      rootCauses: full ? r?.rootCauses ?? [] : [],
      detectionText: full ? r?.detectionText ?? '' : null,
      detectionGaps: full ? r?.detectionGaps ?? [] : [],
      lateContainmentCause: full ? r?.lateContainmentCause ?? null : null,
      lateContainmentRequired: late,
      vendorInvolved: r?.vendorInvolved ?? false,
      vendorNote: full ? r?.vendorNote ?? null : null,
      authorId: author,
      authorName: author ? names.get(author) ?? null : null,
      submittedAt: r?.submittedAt?.toISOString() ?? null,
      validatedAt: r?.validatedAt?.toISOString() ?? null,
      validatedByName: r?.validatedBy ? names.get(r.validatedBy) ?? null : null,
      returnReason: r?.returnReason ?? null,
      returnReasonLabel: r?.returnReason ? RETURN_LABEL[r.returnReason] ?? null : null,
      returnRationale: full ? r?.returnRationale ?? null : null,
      missing: rcaMissing(r, late),
      genericWarnings: full && r ? genericWarnings([r.causeText, ...r.rootCauses.map((c) => c.text)]) : [],
      versions: versions.sort((a, b) => a.version - b.version).map((v) => ({ version: v.version, submittedAt: v.submittedAt.toISOString(), status: r && v.version === r.version ? r.status : 'superseded' })),
      canEdit,
    };
  };

  app.get('/incidents/:id/rca', async (req) =>
    deps.tx(req, async (db, p) => {
      const { inc, full } = await loadVisible(db, p, (req.params as any).id);
      return rcaView(db, p, inc, full);
    }),
  );

  app.put('/incidents/:id/rca', async (req) =>
    deps.tx(req, async (db, p) => {
      const { inc } = await loadVisible(db, p, (req.params as any).id);
      const body = parse(rcaBody, req.body);
      await putRca(ctxOf(db, p), inc.id, body);
      return rcaView(db, p, await getIncident(db, p.tenantId, inc.id), true);
    }),
  );

  app.post('/incidents/:id/rca/submit', async (req) =>
    deps.tx(req, async (db, p) => {
      const { inc } = await loadVisible(db, p, (req.params as any).id);
      parse(z.object({}).strict(), req.body ?? {});
      await submitRca(ctxOf(db, p), inc.id);
      return rcaView(db, p, await getIncident(db, p.tenantId, inc.id), true);
    }),
  );

  // ------------------------------------------------------------ comunicazioni dovute

  app.get('/incidents/:id/obligations', async (req) =>
    deps.tx(req, async (db, p) => {
      const { inc } = await loadVisible(db, p, (req.params as any).id);
      return obligationsView(db, p, inc.id);
    }),
  );

  const visibleObligation = async (db: Executor, p: Principal, rawId: unknown) => {
    const id = pathId(rawId, 'Comunicazione');
    const o = await getObligation(db, p.tenantId, id);
    await loadVisible(db, p, o.subjectId);
    return o;
  };

  app.patch('/notification-obligations/:id', async (req, reply) => {
    const id = pathId((req.params as any).id, 'Comunicazione');
    return withDenialAudit(deps, req, { type: 'notification_obligation', id }, () =>
      deps.tx(req, async (db, p) => {
        await visibleObligation(db, p, id);
        const body = parse(assessBody, req.body);
        await assertIncidentsActive(db, p.tenantId);
        const r = await assessObligation(ctxOf(db, p), id, { ...body, ownerId: body.ownerId?.toLowerCase() });
        const names = await userNames(db, p.tenantId);
        if (r.status === 202) {
          reply.status(202);
          // T-205: senza nessuno ammesso a decidere la proposta decade subito (`lapsed`, esito in `lapseOutcome`)
          return { obligation: obligationView(r.obligation, names, p, await pendingTaskTimes(db, p.tenantId, [r.obligation])), approvalTaskId: r.approvalTaskId, ...('lapsed' in r ? { lapsed: true, lapseOutcome: r.lapseOutcome } : {}) };
        }
        return { obligation: obligationView(r.obligation, names, p, await pendingTaskTimes(db, p.tenantId, [r.obligation])) };
      }),
    );
  });

  app.post('/notification-obligations/:id/submit', async (req) =>
    deps.tx(req, async (db, p) => {
      const o = await visibleObligation(db, p, (req.params as any).id);
      const body = parse(submitBody, req.body);
      await assertIncidentsActive(db, p.tenantId);
      const upd = await submitObligation(ctxOf(db, p), o.id, body);
      return { obligation: obligationView(upd, await userNames(db, p.tenantId), p, await pendingTaskTimes(db, p.tenantId, [upd])) };
    }),
  );

  // ------------------------------------------------------------ politica incidenti

  app.get('/settings/policies/incident', async (req) => deps.tx(req, async (db, p) => policyView(db, p.tenantId)));

  app.post('/settings/policies/incident/proposals', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      const body = parse(z.object({ content: policyContentSchema, rationale: zRationale }).strict(), req.body);
      const r = await proposePolicy(ctxOf(db, p), body.content, body.rationale);
      reply.status(202);
      return r;
    }),
  );
}
