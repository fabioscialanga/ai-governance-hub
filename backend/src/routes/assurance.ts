/**
 * Presidio «Verifiche indipendenti» (contratto docs/contratto-api-verifiche.md, audit-0.3.0). Tutte le rotte:
 * - rispondono 409 MODULE_INACTIVE a presidio spento, senza dati;
 * - calcolano i permessi sul server (V.2), con isolamento per tenant: oggetto di un altro tenant = 404, come uno
 *   inesistente, anche sugli ID annidati (righe del piano, documenti, persone → 400 «non valido» come gli inesistenti);
 * - accettano corpi a schema chiuso: campo non previsto o calcolato dal server → 400 VALIDATION_ERROR con `details.field`;
 * - (T-187) le scritture bloccano la riga dell'oggetto (verifica, piano, rilievo → prima la sua verifica) PRIMA di leggere
 *   lo stato: richieste concorrenti sullo stesso oggetto si mettono in fila e la seconda vede lo stato aggiornato (409
 *   pulito, mai 500); le quote dei caricamenti si contano sotto un lock consultivo del tenant.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, eq, gte, sql } from 'drizzle-orm';
import type { AppDeps } from '../app.js';
import type { Tx } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { auditDocuments, type EngagementRow, type FindingRow, type PlanRow } from '../db/schema-assurance.js';
import { AppError, forbidden, notFound } from '../errors.js';
import { pathId, zUuid } from '../http/validation.js';
import { detectAllowedType, storedFilename } from '../storage/file-validation.js';
import { now } from '../util/clock.js';
import { decideAuditAct } from '../domain/policy.js';
import { ovParse, readUpload } from './oversight.js';
import {
  assertAssuranceActive,
  canSeeEngagement,
  canSeeFinding,
  engagementPermissions,
  involvementConfirmersOf,
  involvementPending,
  involvementsOf,
  INVOLVEMENT_PROPOSERS,
  isTeam,
  loadWorld,
  verifiedPartiesOf,
  type World,
} from '../assurance/model.js';
import { auditInvolvements } from '../db/schema-assurance.js';
import {
  addAuditDocument,
  addTeamMember,
  acceptTeamInvitation,
  declineTeamInvitation,
  removeTeamMember,
  assessIndependence,
  communicateCriteria,
  conflictDetail,
  contestInvolvement,
  createEngagement,
  decideCancellation,
  decideFinding,
  declareIndependence,
  defineSample,
  draftFinding,
  generatePlan,
  issueReport,
  lockEngagementRow,
  lockFindingRow,
  lockPlanRow,
  openProposeTask,
  patchPlanItem,
  recordIndependenceAttempt,
  recordInvolvement,
  decideInvolvement,
  noteInvolvement,
  recordOutcome,
  refreshPerimeter,
  replaceCriteria,
  requestEvidence,
  reviewPertinence,
  revokeInvolvement,
  setResources,
  startStep,
  tenantLock,
  withdrawFinding,
  type AuCtx,
} from '../assurance/service.js';
import { coverageOf, coverageSentence } from '../assurance/model.js';
import { boardDecisionsView, engagementView, findingView, overviewView, planView, systemAssuranceView } from '../assurance/view.js';
import { auToday, FULL_READERS, GRADES, INVOLVEMENT_KIND_LABEL, INVOLVEMENT_KINDS, LIMITS, STRATA, TECHNIQUES, VERIFICATION_TYPES } from '../assurance/rules.js';
import '../assurance/hooks.js';

/* ---------------------------------------------------------------- schemi (chiusi) */

const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const zDay = z.string().refine(isDay, 'data non valida (AAAA-MM-GG)');
const zText = (min: number, max: number, msg: string) => z.string().trim().min(min, msg).max(max, msg);

const planBody = z.object({ year: z.number().int('Anno non valido').min(2026, 'Anno non valido').max(2100, 'Anno non valido') }).strict();
const itemBody = z
  .object({
    adoptedRank: z.number().int().min(1).max(1000).optional(),
    overrideRationale: z.string().trim().max(2000).nullable().optional(),
    quarter: z.enum(['q1', 'q2', 'q3', 'q4'], 'Trimestre non valido').optional(),
    verificationType: z.enum(VERIFICATION_TYPES, 'Tipo di verifica non valido').optional(),
    leadAuditorId: zUuid.nullable().optional(),
  })
  .strict();
const zDays = z.number().int('Scrivi un numero intero di giornate, zero o più').min(0, 'Scrivi un numero intero di giornate, zero o più').max(2000, 'Al più 2.000 giornate');
const resourcesBody = z.object({ internalDays: zDays, externalDays: zDays }).strict();
const engagementBody = z
  .object({
    planItemId: zUuid.optional(),
    originRef: zUuid.optional(),
    systemId: zUuid.optional(),
    kind: z.enum(['standard', 'oversight_effectiveness']).optional(),
    leadAuditorId: zUuid.optional(),
    verificationType: z.enum(VERIFICATION_TYPES, 'Tipo di verifica non valido').optional(),
    windowFrom: zDay,
    windowTo: zDay,
  })
  .strict()
  .superRefine((b, ctx) => {
    // un'unica origine: riga del piano, verifica anticipata o impiego (l'impiego di una riga lo dà la riga, non il corpo)
    const given = (['planItemId', 'originRef', 'systemId'] as const).filter((k) => b[k] !== undefined);
    if (given.length === 0) ctx.addIssue({ code: 'custom', path: ['systemId'], message: 'Indica l’impiego da verificare (o la riga del piano, o la verifica anticipata)' });
    for (const k of given.slice(1)) ctx.addIssue({ code: 'custom', path: [k], message: 'Indica una sola origine: riga del piano, verifica anticipata oppure impiego' });
    if (b.kind !== undefined && b.systemId === undefined) ctx.addIssue({ code: 'custom', path: ['kind'], message: 'Il tipo lo dà la riga del piano o la verifica anticipata: si indica solo con l’impiego' });
  });
const teamBody = z.object({ userId: zUuid }).strict();
const declineBody = z.object({ note: z.string().trim().max(1000).nullable().optional() }).strict();
const removeMemberBody = z.object({ rationale: z.string().max(2000) }).strict();
const declarationBody = z
  .object({
    // T-183: risposta strutturata (sì/no) + descrizione; senza `hasOtherLinks` vale il testo («nessuno» = no)
    hasOtherLinks: z.boolean('Rispondi sì o no alla domanda sugli altri legami').optional(),
    otherLinks: z.string().trim().max(2000, 'Al più 2.000 caratteri').nullable().optional(),
    competence: z.enum(['adequate', 'to_integrate'], 'Indica se la competenza è adeguata'),
    competenceNote: z.string().trim().max(2000).nullable().optional(),
    dataAccessTitle: z.enum(['internal_designation', 'external_processor_appointment'], 'Indica il titolo di accesso ai dati'),
    dataAccessReference: zText(5, 300, 'Indica il documento del titolo (es. designazione interna del…)'),
    dataAccessDatedAt: zDay,
  })
  .strict();
const criteriaBody = z
  .object({
    criteria: z
      .array(
        z
          .object({
            key: z.string().trim().min(1).max(20).optional(),
            description: zText(10, 500, 'Scrivi il criterio (da 10 a 500 caratteri)'),
            expectedEvidence: zText(3, 300, 'Indica la prova attesa'),
          })
          .strict(),
      )
      .min(1, 'Da 1 a 30 criteri')
      .max(LIMITS.criteria, 'Da 1 a 30 criteri'),
  })
  .strict();
const sampleBody = z
  .object({
    strata: z
      .array(z.object({ stratum: z.enum(STRATA), size: z.number().int().min(0).max(10_000), selectionRule: z.string().trim().max(500).nullable().optional() }).strict())
      .min(1, 'Indica almeno un gruppo di casi')
      .max(3),
    techniques: z.array(z.enum(TECHNIQUES)).min(1, 'Scegli almeno una tecnica').max(4),
  })
  .strict()
  .superRefine((b, ctx) => {
    b.strata.forEach((s, i) => {
      if (s.size > 0 && (s.selectionRule ?? '').trim().length < 5) ctx.addIssue({ code: 'custom', path: ['strata', i, 'selectionRule'], message: 'Scrivi come si scelgono i casi' });
    });
  });
const requestBody = z.object({ title: zText(5, 200, 'Scrivi che cosa ti serve (da 5 a 200 caratteri)'), dueDate: zDay, note: z.string().trim().max(2000).nullable().optional() }).strict();
const docFields = z.object({ title: zText(2, 200, 'Indica il titolo del documento'), requestId: zUuid.optional() }).strict();
const outcomeBody = z
  .object({ outcome: z.enum(['met', 'not_met', 'not_assessable'], 'Scegli l’esito'), evidenceDocumentIds: z.array(zUuid).max(50), note: z.string().trim().max(2000).nullable().optional() })
  .strict();
const findingBody = z
  .object({
    criterionKey: z.string().trim().min(1).max(20),
    title: zText(5, 200, 'Scrivi il rilievo in una riga'),
    fact: zText(20, 3000, 'Descrivi il fatto che hai trovato (almeno 20 caratteri)'),
    evidenceDocumentIds: z.array(zUuid).min(1, 'Collega almeno una prova di questa verifica').max(50),
    grade: z.enum(GRADES, 'Scegli il grado'),
    proposedClosureCriterion: zText(10, 2000, 'Scrivi come si capirà che è risolto (almeno 10 caratteri)'),
  })
  .strict();
const reportBody = z
  .object({
    conclusions: zText(20, 5000, 'Scrivi le conclusioni (almeno 20 caratteri)'),
    limitations: z.string().trim().max(5000).nullable().optional(),
    effectivenessJudgement: z.enum(['effective', 'effective_with_findings', 'not_effective'], 'Giudizio non valido').nullable().optional(),
  })
  .strict();
const decisionBody = z.discriminatedUnion(
  'decision',
  [
    z.object({ decision: z.literal('action'), ownerId: zUuid.optional(), dueDate: zDay, rationale: z.string().trim().max(5000) }).strict(),
    z.object({ decision: z.literal('not_pertinent'), rationale: z.string().trim().max(5000) }).strict(),
    z.object({ decision: z.literal('risk_acceptance'), until: zDay, rationale: z.string().trim().max(5000) }).strict(),
  ],
  'Scegli: azione, accettazione del rischio o non pertinenza',
);
const assessmentBody = z
  .object({
    decision: z.enum(['admit', 'exclude'], 'Scegli: ammetti con salvaguardie oppure escludi'),
    rationale: zText(10, 3000, 'Motiva la valutazione (almeno 10 caratteri)'),
    safeguards: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();
const involvementBody = z
  .object({
    systemId: zUuid,
    userId: zUuid,
    kind: z.enum(INVOLVEMENT_KINDS, 'Tipo di coinvolgimento non valido'),
    label: zText(5, 300, 'Descrivi il coinvolgimento (da 5 a 300 caratteri)'),
    occurredOn: zDay,
  })
  .strict();
const revokeBody = z.object({ rationale: zText(20, 2000, 'Motiva la revoca (almeno 20 caratteri)') }).strict();
const involvementDecisionBody = z.object({ rationale: zText(10, 2000, 'Motiva la decisione (almeno 10 caratteri)') }).strict();
const involvementNoteBody = z.object({ note: zText(5, 2000, 'Scrivi la tua osservazione (da 5 a 2000 caratteri)') }).strict();
const contestBody = z
  .object({ systemId: zUuid, conflictKey: z.string().trim().min(3).max(200), note: zText(5, 2000, 'Scrivi la tua osservazione (da 5 a 2000 caratteri)') })
  .strict();
const cancelBody = z.object({ rationale: zText(20, 2000, 'Motiva l’annullamento (almeno 20 caratteri)') }).strict();
const pertinenceBody = z.object({ accept: z.boolean('Accetti o respingi?'), rationale: zText(10, 5000, 'Motiva la tua valutazione (almeno 10 caratteri)') }).strict();

const PLAN_ROLES = [...FULL_READERS, 'board'];

export async function assuranceRoutes(app: FastifyInstance, deps: AppDeps) {
  const tx = <T>(req: FastifyRequest, fn: (db: Tx, p: Principal) => Promise<T>) =>
    deps.tx(req, async (db, p) => {
      await assertAssuranceActive(db, p.tenantId);
      return fn(db, p);
    });
  const ctxOf = (db: Tx, p: Principal): AuCtx => ({ db, tenantId: p.tenantId, actor: p });
  const idOf = (req: FastifyRequest, what: string) => pathId((req.params as { id: unknown }).id, what);

  function planFor(w: World, p: Principal, id: string): PlanRow {
    const plan = w.plans.find((x) => x.id === id);
    if (!plan) throw notFound('Piano');
    if (!PLAN_ROLES.includes(p.role)) throw forbidden('Il piano delle verifiche non è disponibile per il tuo ruolo');
    return plan;
  }
  function engagementFor(w: World, p: Principal, id: string): EngagementRow {
    const e = w.engagements.find((x) => x.id === id);
    if (!e) throw notFound('Verifica');
    // il vertice apre solo la verifica su cui deve valutare un legame dichiarato (T-183)
    if (['board', 'hr', 'procurement'].includes(p.role) && !isTeam(w, e, p.userId) && !(p.role === 'board' && canSeeEngagement(w, p, e))) {
      throw forbidden('Il dettaglio delle verifiche non è disponibile per il tuo ruolo: trovi il quadro in «Verifiche indipendenti»');
    }
    if (!canSeeEngagement(w, p, e)) throw notFound('Verifica');
    return e;
  }
  function findingFor(w: World, p: Principal, id: string): FindingRow {
    const f = w.findings.find((x) => x.id === id && x.state !== 'withdrawn');
    if (!f) throw notFound('Rilievo');
    // il vertice apre solo i rilievi su cui è chiamato ad accettare il rischio (T-185) o su cui l'ha accettato
    if (p.role === 'board' && !canSeeFinding(w, p, f)) throw forbidden('Il dettaglio dei rilievi non è disponibile per il tuo ruolo');
    if (!canSeeFinding(w, p, f)) throw notFound('Rilievo');
    return f;
  }
  /** T-187: blocchi prima di leggere lo stato (stesso ordine ovunque: piano → verifica → rilievo). */
  const lockEng = (db: Tx, p: Principal, req: FastifyRequest) => lockEngagementRow(db, p.tenantId, idOf(req, 'Verifica'));
  const lockPlan = (db: Tx, p: Principal, req: FastifyRequest) => lockPlanRow(db, p.tenantId, idOf(req, 'Piano'));
  const lockFinding = (db: Tx, p: Principal, req: FastifyRequest) => lockFindingRow(db, p.tenantId, idOf(req, 'Rilievo'));
  const canEditPlan = (w: World, p: Principal, plan: PlanRow) => p.role === 'auditor' && plan.status === 'draft' && w.openTasks.some((t) => t.id === plan.proposeTaskId && t.assigneeId === p.userId);
  const engDetail = async (db: Tx, p: Principal, id: string) => {
    const w = await loadWorld(db, p.tenantId);
    return engagementView(db, w, p, w.engagements.find((e) => e.id === id)!);
  };

  /* ------------------------------------------------ letture */

  app.get('/audit/overview', async (req) =>
    tx(req, async (db, p) => {
      if (['hr', 'procurement'].includes(p.role)) throw forbidden('Le verifiche indipendenti non sono visibili per il tuo ruolo');
      return overviewView(await loadWorld(db, p.tenantId), p);
    }),
  );

  app.get('/audit/plans', async (req) =>
    tx(req, async (db, p) => {
      if (!PLAN_ROLES.includes(p.role)) throw forbidden('Il piano delle verifiche non è disponibile per il tuo ruolo');
      const w = await loadWorld(db, p.tenantId);
      return w.plans.map((x) => ({ id: x.id, year: x.year, status: x.status, coverage: coverageOf(w, x), gapDecision: x.gapDecision, approvalMode: x.approvalMode }));
    }),
  );

  app.get('/audit/plans/:id', async (req) =>
    tx(req, async (db, p) => {
      const w = await loadWorld(db, p.tenantId);
      return planView(db, w, p, planFor(w, p, idOf(req, 'Piano')));
    }),
  );

  app.get('/audit/engagements/:id', async (req) =>
    tx(req, async (db, p) => {
      const w = await loadWorld(db, p.tenantId);
      return engagementView(db, w, p, engagementFor(w, p, idOf(req, 'Verifica')));
    }),
  );

  app.get('/audit/findings/:id', async (req) =>
    tx(req, async (db, p) => {
      const w = await loadWorld(db, p.tenantId);
      return findingView(db, w, p, findingFor(w, p, idOf(req, 'Rilievo')));
    }),
  );

  app.get('/systems/:id/assurance', async (req) =>
    tx(req, async (db, p) => {
      const w = await loadWorld(db, p.tenantId);
      const s = w.sysById.get(idOf(req, 'Impiego'));
      if (!s) throw notFound('Impiego');
      if (['hr', 'procurement'].includes(p.role)) throw forbidden('Le verifiche indipendenti non sono visibili per il tuo ruolo');
      if (p.role === 'system_owner' && s.ownerId !== p.userId) throw notFound('Impiego');
      return systemAssuranceView(w, p, s.id);
    }),
  );

  /* ------------------------------------------------ piano */

  app.post('/audit/plans', async (req, reply) =>
    tx(req, async (db, p) => {
      if (p.role !== 'auditor') throw forbidden('Genera e propone il piano l’auditor');
      const body = ovParse(planBody, req.body);
      if (body.year < Number(auToday().slice(0, 4))) throw new AppError(400, 'VALIDATION_ERROR', 'Il piano si prepara per l’anno in corso o per uno successivo', { field: 'year' });
      const ctx = ctxOf(db, p);
      const plan = await openProposeTask(ctx, await generatePlan(ctx, body.year));
      reply.code(201);
      const w = await loadWorld(db, p.tenantId);
      return { plan: await planView(db, w, p, plan), workflowId: `wf-ap-${plan.id}` };
    }),
  );

  app.patch('/audit/plans/:id/items/:itemId', async (req) =>
    tx(req, async (db, p) => {
      await lockPlan(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const plan = planFor(w, p, idOf(req, 'Piano'));
      const itemId = pathId((req.params as { itemId: unknown }).itemId, 'Riga del piano');
      if (!w.items.some((i) => i.id === itemId && i.planId === plan.id)) throw notFound('Riga del piano');
      if (!canEditPlan(w, p, plan)) throw forbidden('Modifica il piano l’auditor che lo propone, finché è in bozza');
      const body = ovParse(itemBody, req.body);
      await patchPlanItem(ctxOf(db, p), plan, itemId, body);
      const w2 = await loadWorld(db, p.tenantId);
      return planView(db, w2, p, w2.plans.find((x) => x.id === plan.id)!);
    }),
  );

  // Il perimetro non si restringe: non c'è modo di togliere un impiego dal piano.
  app.delete('/audit/plans/:id/items/:itemId', async (req) =>
    tx(req, async () => {
      throw new AppError(405, 'PERIMETER_RESTRICTION_NOT_ALLOWED', 'Tutti gli impieghi in esercizio restano nel piano: si può cambiare l’ordine, non il perimetro');
    }),
  );

  app.put('/audit/plans/:id/resources', async (req) =>
    tx(req, async (db, p) => {
      await lockPlan(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const plan = planFor(w, p, idOf(req, 'Piano'));
      if (!canEditPlan(w, p, plan)) throw forbidden('Indica le risorse l’auditor che propone il piano, finché è in bozza');
      const body = ovParse(resourcesBody, req.body);
      await setResources(ctxOf(db, p), plan, body);
      const w2 = await loadWorld(db, p.tenantId);
      const u = w2.plans.find((x) => x.id === plan.id)!;
      return { coverage: coverageOf(w2, u), coverageSentence: coverageSentence(w2, u), plan: await planView(db, w2, p, u) };
    }),
  );

  // Perimetro di un piano in bozza: aggiunge in coda gli impieghi entrati in esercizio dopo la generazione (registrato).
  app.post('/audit/plans/:id/perimeter/refresh', async (req) =>
    tx(req, async (db, p) => {
      await lockPlan(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const plan = planFor(w, p, idOf(req, 'Piano'));
      ovParse(z.object({}).strict(), req.body ?? {});
      if (plan.status !== 'draft') throw new AppError(409, 'PLAN_NOT_DRAFT', 'Il perimetro si aggiorna solo sul piano in bozza: dopo l’approvazione gli impieghi nuovi entrano nel piano dell’anno successivo o in una verifica su richiesta');
      if (!canEditPlan(w, p, plan)) throw forbidden('Aggiorna il perimetro l’auditor che propone il piano, finché è in bozza');
      const r = await refreshPerimeter(ctxOf(db, p), plan);
      const w2 = await loadWorld(db, p.tenantId);
      return { added: r.added, plan: await planView(db, w2, p, w2.plans.find((x) => x.id === plan.id)!) };
    }),
  );

  /* ------------------------------------------------ coinvolgimenti registrati (T-183, T-189) */

  const involvementView = (w: World, p: Principal, x: (typeof w.involvements)[number]) => {
    const pending = involvementPending(x);
    const proposer = pending === 'record' ? x.recordedBy : pending === 'revocation' ? x.revocationRequestedBy : null;
    const confirmers = pending ? involvementConfirmersOf(w, x, proposer) : [];
    const parties = verifiedPartiesOf(w, x.systemId);
    const proposerRole = INVOLVEMENT_PROPOSERS.includes(p.role) && !parties.has(p.userId) && x.userId !== p.userId;
    const nm = (id: string | null) => (id ? (w.userById.get(id)?.name ?? null) : null);
    return {
      id: x.id,
      systemId: x.systemId,
      systemName: w.sysById.get(x.systemId)?.name ?? null,
      userId: x.userId,
      userName: nm(x.userId),
      kind: x.kind,
      kindLabel: INVOLVEMENT_KIND_LABEL[x.kind] ?? x.kind,
      label: x.label,
      occurredOn: x.occurredOn,
      recordedBy: x.recordedBy,
      recordedByName: nm(x.recordedBy),
      registeredByName: nm(x.recordedBy),
      // T-189: chi ha proposto (registrato per un altro) e chi ha confermato; per le auto-dichiarazioni null
      proposedByName: x.selfDeclared ? null : nm(x.recordedBy),
      confirmedByName: x.status === 'confirmed' && x.decidedBy ? nm(x.decidedBy) : null,
      recordedAt: x.recordedAt.toISOString(),
      // T-189: proposed (non conta) | confirmed (conta finché non revocato) | rejected (non conta, resta nella storia)
      status: x.status,
      selfDeclared: x.selfDeclared,
      counts: x.status === 'confirmed' && !x.revokedAt,
      decidedBy: x.decidedBy,
      decidedByName: nm(x.decidedBy),
      decidedAt: x.decidedAt?.toISOString() ?? null,
      decisionReason: x.decisionReason,
      subjectNote: x.subjectNote,
      subjectNoteAt: x.subjectNoteAt?.toISOString() ?? null,
      revocationRequest: x.revocationRequestedBy
        ? { requestedBy: x.revocationRequestedBy, requestedByName: nm(x.revocationRequestedBy), requestedAt: x.revocationRequestedAt?.toISOString() ?? null, reason: x.revocationRequestReason }
        : null,
      revokedAt: x.revokedAt?.toISOString() ?? null,
      revokedBy: x.revokedBy,
      revokedByName: nm(x.revokedBy),
      revocationReason: x.revocationReason,
      pending,
      confirmers: confirmers.map((u) => ({ id: u.id, name: u.name, role: u.role })),
      canRevoke: proposerRole && x.status === 'confirmed' && !x.revokedAt && !x.revocationRequestedBy,
      canDecide: !!pending && confirmers.some((u) => u.id === p.userId),
      canObserve: x.userId === p.userId && !x.subjectNote,
    };
  };

  app.get('/audit/involvements', async (req) =>
    tx(req, async (db, p) => {
      const w = await loadWorld(db, p.tenantId);
      const q = req.query as { systemId?: unknown; userId?: unknown };
      const sid = q.systemId !== undefined ? pathId(q.systemId, 'Impiego') : null;
      const uid = q.userId !== undefined ? pathId(q.userId, 'Persona') : null;
      // chi legge tutto il registro; gli altri vedono ciò che li riguarda o su cui devono decidere (T-189)
      const full = FULL_READERS.includes(p.role);
      return w.involvements
        .filter((x) => (!sid || x.systemId === sid) && (!uid || x.userId === uid))
        .map((x) => involvementView(w, p, x))
        .filter((v) => full || v.userId === p.userId || v.canDecide);
    }),
  );

  app.post('/audit/involvements', async (req, reply) =>
    tx(req, async (db, p) => {
      const body = ovParse(involvementBody, req.body);
      const r = await recordInvolvement(ctxOf(db, p), { ...body, systemId: body.systemId.toLowerCase(), userId: body.userId.toLowerCase() });
      reply.code(201);
      return { id: r.involvement.id, status: r.status, selfDeclared: r.involvement.selfDeclared, affectedEngagements: r.affectedEngagements, effective: r.effective, confirmers: r.confirmers };
    }),
  );

  const involvementExists = async (db: Tx, p: Principal, id: string) => {
    const [x] = await db.select({ id: auditInvolvements.id }).from(auditInvolvements).where(and(eq(auditInvolvements.tenantId, p.tenantId), eq(auditInvolvements.id, id)));
    if (!x) throw notFound('Coinvolgimento');
  };

  // T-189: la revoca è una richiesta (202) che vale quando la conferma una seconda persona
  app.post('/audit/involvements/:id/revoke', async (req, reply) =>
    tx(req, async (db, p) => {
      const id = idOf(req, 'Coinvolgimento');
      await involvementExists(db, p, id);
      const body = ovParse(revokeBody, req.body);
      const r = await revokeInvolvement(ctxOf(db, p), id, body.rationale);
      reply.code(202);
      return { id: r.involvement.id, revokedAt: null, revocationRequested: true, confirmers: r.confirmers };
    }),
  );

  for (const decision of ['confirm', 'reject'] as const) {
    app.post(`/audit/involvements/:id/${decision}`, async (req) =>
      tx(req, async (db, p) => {
        const id = idOf(req, 'Coinvolgimento');
        await involvementExists(db, p, id);
        const body = ovParse(involvementDecisionBody, req.body);
        const r = await decideInvolvement(ctxOf(db, p), id, decision, body.rationale);
        return { id: r.involvement.id, target: r.target, decision: r.decision, status: r.involvement.status, revokedAt: r.involvement.revokedAt?.toISOString() ?? null, affectedEngagements: r.affectedEngagements };
      }),
    );
  }

  app.post('/audit/involvements/:id/observation', async (req) =>
    tx(req, async (db, p) => {
      const id = idOf(req, 'Coinvolgimento');
      await involvementExists(db, p, id);
      const body = ovParse(involvementNoteBody, req.body);
      const u = await noteInvolvement(ctxOf(db, p), id, body.note);
      return { id: u.id, subjectNote: u.subjectNote, subjectNoteAt: u.subjectNoteAt?.toISOString() ?? null };
    }),
  );

  // T-192 (audit-0.5.0): la persona interessata contesta un coinvolgimento che il server le attribuisce (osservazione
  // registrata, una per coinvolgimento). I propri coinvolgimenti dedotti si leggono con GET /audit/involvements/mine.
  app.post('/audit/involvements/contests', async (req, reply) =>
    tx(req, async (db, p) => {
      const body = ovParse(contestBody, req.body);
      const r = await contestInvolvement(ctxOf(db, p), { systemId: body.systemId.toLowerCase(), conflictKey: body.conflictKey, note: body.note });
      reply.code(201);
      return r;
    }),
  );

  app.get('/audit/involvements/mine', async (req) =>
    tx(req, async (db, p) => {
      const w = await loadWorld(db, p.tenantId);
      const q = req.query as { systemId?: unknown };
      const sid = q.systemId !== undefined ? pathId(q.systemId, 'Impiego') : null;
      const systems = sid ? w.systems.filter((s) => s.id === sid) : w.systems;
      return systems
        .map((s) => ({ systemId: s.id, systemName: s.name, conflicts: involvementsOf(w, p.userId, s.id).map(conflictDetail) }))
        .filter((x) => x.conflicts.length);
    }),
  );

  // T-195 (audit-0.5.0): decisioni prese dal vertice in sostituzione del CAIO (accettazioni del rischio, conferme dei
  // coinvolgimenti, valutazioni dell'indipendenza, annullamenti), con il conteggio del periodo.
  app.get('/audit/board-decisions', async (req) =>
    tx(req, async (db, p) => {
      if (!['caio', 'compliance', 'auditor', 'board'].includes(p.role)) throw forbidden('Le decisioni del vertice non sono visibili per il tuo ruolo');
      return boardDecisionsView(await loadWorld(db, p.tenantId), p);
    }),
  );

  /* ------------------------------------------------ verifiche */

  // T-193: annullamento esplicito, motivato e registrato (CAIO non in conflitto, altrimenti il vertice)
  app.post('/audit/engagements/:id/cancel', async (req) =>
    tx(req, async (db, p) => {
      await lockEng(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const e = engagementFor(w, p, idOf(req, 'Verifica'));
      const body = ovParse(cancelBody, req.body);
      const u = await decideCancellation(ctxOf(db, p), e, body.rationale);
      const w2 = await loadWorld(db, p.tenantId);
      const fresh = w2.engagements.find((x) => x.id === u.id)!;
      return canSeeEngagement(w2, p, fresh) ? { status: fresh.status, engagement: await engagementView(db, w2, p, fresh) } : { status: fresh.status };
    }),
  );

  app.post('/audit/engagements', async (req, reply) =>
    tx(req, async (db, p) => {
      const body = ovParse(engagementBody, req.body);
      // il CAIO governa il programma: non conduce verifiche (prima del controllo sul ruolo, per dirlo con il motivo giusto)
      if (p.role === 'caio' && (!body.leadAuditorId || body.leadAuditorId === p.userId)) {
        throw new AppError(403, 'INDEPENDENCE_CONFLICT', `${p.name} non può condurre verifiche: governa il programma, il CAIO non verifica mai.`, {
          userId: p.userId,
          systemId: body.systemId?.toLowerCase() ?? null,
          conflicts: [{ key: 'role:caio', kind: 'governs_the_programme', label: 'governa il programma: il CAIO non verifica mai', date: null, source: 'role', act: 'ha il ruolo di CAIO', ref: null, contestable: false, contest: null }],
          lookbackMonths: 24,
          howToContest: 'Il ruolo di CAIO è una regola strutturale: non si contesta.',
        });
      }
      if (p.role !== 'auditor') throw forbidden('Avvia le verifiche un auditor');
      const ctx = ctxOf(db, p);
      let e = await createEngagement(ctx, body);
      e = await startStep(ctx, e, 'independence');
      reply.code(201);
      return { engagement: await engDetail(db, p, e.id), workflowId: `wf-au-${e.id}` };
    }),
  );

  app.post('/audit/engagements/:id/team', async (req, reply) => {
    let attempt: { e: EngagementRow; name: string; c: unknown[] } | null = null;
    try {
      return await tx(req, async (db, p) => {
        await lockEng(db, p, req);
        const w = await loadWorld(db, p.tenantId);
        const e = engagementFor(w, p, idOf(req, 'Verifica'));
        if (!engagementPermissions(w, p, e).canManageTeam) throw forbidden('La squadra la compone chi conduce la verifica, prima del lavoro sul campo');
        const body = ovParse(teamBody, req.body);
        try {
          await addTeamMember(ctxOf(db, p), e, body.userId.toLowerCase());
        } catch (err) {
          const a = (err as { auditConflict?: { e: EngagementRow; x: { name: string }; c: unknown[] } }).auditConflict;
          if (a) attempt = { e: a.e, name: a.x.name, c: a.c };
          throw err;
        }
        reply.code(201);
        return engDetail(db, p, e.id);
      });
    } catch (err) {
      // il tentativo bloccato resta nella storia della verifica (V.9), in una transazione propria
      if (attempt) {
        const at = attempt as { e: EngagementRow; name: string; c: never[] };
        await deps.tx(req, async (db, p) => recordIndependenceAttempt(ctxOf(db, p), at.e, at.name, at.c));
      }
      throw err;
    }
  });

  // T-198 (audit-0.6.0): la persona invitata accetta o rifiuta (fino alla partenza del lavoro sul campo)
  app.post('/audit/engagements/:id/team/accept', async (req) =>
    tx(req, async (db, p) => {
      await lockEng(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const e = engagementFor(w, p, idOf(req, 'Verifica'));
      ovParse(z.object({}).strict(), req.body ?? {});
      await acceptTeamInvitation(ctxOf(db, p), e);
      return engDetail(db, p, e.id);
    }),
  );

  app.post('/audit/engagements/:id/team/decline', async (req) =>
    tx(req, async (db, p) => {
      await lockEng(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const e = engagementFor(w, p, idOf(req, 'Verifica'));
      const body = ovParse(declineBody, req.body ?? {});
      await declineTeamInvitation(ctxOf(db, p), e, body.note ?? null);
      return { status: e.status, declined: true };
    }),
  );

  // T-198: togliere una persona dalla squadra con motivazione (CAIO non in conflitto, altrimenti il vertice: SoD-AUD-9)
  app.post('/audit/engagements/:id/team/:userId/remove', async (req) =>
    tx(req, async (db, p) => {
      await lockEng(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const e = w.engagements.find((x) => x.id === idOf(req, 'Verifica'));
      // il vertice può dover decidere senza vedere la verifica: chi non è CAIO né vertice e non la vede riceve 404
      if (!e || (!canSeeEngagement(w, p, e) && !['caio', 'board'].includes(p.role))) throw notFound('Verifica');
      const userId = pathId((req.params as { userId: unknown }).userId, 'Persona');
      const body = ovParse(removeMemberBody, req.body);
      await removeTeamMember(ctxOf(db, p), e, userId, body.rationale);
      const w2 = await loadWorld(db, p.tenantId);
      const fresh = w2.engagements.find((x) => x.id === e.id)!;
      return canSeeEngagement(w2, p, fresh) ? { status: fresh.status, engagement: await engagementView(db, w2, p, fresh) } : { status: fresh.status };
    }),
  );

  app.post('/audit/engagements/:id/independence', async (req) =>
    tx(req, async (db, p) => {
      await lockEng(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const e = engagementFor(w, p, idOf(req, 'Verifica'));
      const body = ovParse(declarationBody, req.body);
      const r = await declareIndependence(ctxOf(db, p), e, body);
      return { declaration: { autoCheck: r.autoCheck, outcome: r.outcome, hasOtherLinks: r.hasOtherLinks }, engagement: await engDetail(db, p, e.id) };
    }),
  );

  // T-183: valutazione di una dichiarazione con altri legami (ammetti con salvaguardie / escludi). Sola aggiunta.
  app.post('/audit/engagements/:id/independence/:userId/assessment', async (req) =>
    tx(req, async (db, p) => {
      await lockEng(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const e = engagementFor(w, p, idOf(req, 'Verifica'));
      const userId = pathId((req.params as { userId: unknown }).userId, 'Persona');
      const body = ovParse(assessmentBody, req.body);
      const cur = await assessIndependence(ctxOf(db, p), e, userId, body);
      const w2 = await loadWorld(db, p.tenantId);
      const fresh = w2.engagements.find((x) => x.id === cur.id)!;
      // chi valuta (CAIO o vertice) dopo la valutazione può non vedere più la verifica: risponde con lo stato essenziale
      return canSeeEngagement(w2, p, fresh) ? { status: fresh.status, engagement: await engagementView(db, w2, p, fresh) } : { status: fresh.status };
    }),
  );

  app.put('/audit/engagements/:id/criteria', async (req) =>
    tx(req, async (db, p) => {
      await lockEng(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const e = engagementFor(w, p, idOf(req, 'Verifica'));
      if (e.criteriaCommunicatedAt) throw new AppError(409, 'CRITERIA_COMMUNICATED', 'I criteri sono già stati comunicati: non si aggiungono né si tolgono');
      if (!engagementPermissions(w, p, e).canEditCriteria) throw forbidden('I criteri li dichiara chi conduce la verifica, al passo «Criteri e campione»');
      const body = ovParse(criteriaBody, req.body);
      const r = await replaceCriteria(ctxOf(db, p), e, body.criteria);
      return { ...(await engDetail(db, p, e.id)), retainedLegalKeys: r.retainedLegalKeys };
    }),
  );

  app.post('/audit/engagements/:id/criteria/communicate', async (req) =>
    tx(req, async (db, p) => {
      await lockEng(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const e = engagementFor(w, p, idOf(req, 'Verifica'));
      ovParse(z.object({}).strict(), req.body ?? {});
      if (e.criteriaCommunicatedAt) throw new AppError(409, 'CRITERIA_COMMUNICATED', 'I criteri sono già stati comunicati');
      if (!engagementPermissions(w, p, e).canCommunicate) throw forbidden('Comunica i criteri chi conduce la verifica');
      await communicateCriteria(ctxOf(db, p), e);
      return engDetail(db, p, e.id);
    }),
  );

  app.put('/audit/engagements/:id/sample', async (req) =>
    tx(req, async (db, p) => {
      await lockEng(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const e = engagementFor(w, p, idOf(req, 'Verifica'));
      if (!engagementPermissions(w, p, e).canEditSample) throw forbidden('Il campione lo definisce chi conduce la verifica, al passo «Criteri e campione»');
      const body = ovParse(sampleBody, req.body);
      await defineSample(ctxOf(db, p), e, body);
      return engDetail(db, p, e.id);
    }),
  );

  app.post('/audit/engagements/:id/evidence-requests', async (req, reply) =>
    tx(req, async (db, p) => {
      await lockEng(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const e = engagementFor(w, p, idOf(req, 'Verifica'));
      if (!engagementPermissions(w, p, e).canRequestEvidence) throw forbidden('Chiede le prove chi conduce la verifica');
      const body = ovParse(requestBody, req.body);
      const r = await requestEvidence(ctxOf(db, p), e, body);
      reply.code(201);
      return { ...r, engagement: await engDetail(db, p, e.id) };
    }),
  );

  app.post('/audit/engagements/:id/documents', async (req, reply) =>
    tx(req, async (db, p) => {
      const w = await loadWorld(db, p.tenantId);
      const e = engagementFor(w, p, idOf(req, 'Verifica'));
      if (!engagementPermissions(w, p, e).canUploadDocument) throw forbidden('Caricano documenti chi conduce la verifica e, su richiesta, il responsabile dell’impiego');
      const { fields, file } = await readUpload(req);
      const meta = ovParse(docFields, fields);
      const detected = detectAllowedType(file.buffer, file.filename);
      if (!detected) throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Tipo di file non ammesso: sono accettati PDF, DOCX, XLSX, PNG, JPEG, TXT e CSV');
      // T-187: quote contate e consumate sotto un lock consultivo del tenant (caricamenti paralleli in fila)
      await tenantLock(db, `audit-upload:${p.tenantId}`);
      const since = new Date(now().getTime() - 24 * 3600 * 1000);
      const [mine] = await db
        .select({ n: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${auditDocuments.sizeBytes}), 0)::bigint` })
        .from(auditDocuments)
        .where(and(eq(auditDocuments.tenantId, p.tenantId), eq(auditDocuments.uploadedBy, p.userId), gte(auditDocuments.uploadedAt, since)));
      if (mine.n + 1 > LIMITS.docPerUserPerDay || Number(mine.bytes) + file.buffer.length > LIMITS.docBytesPerUserPerDay) {
        throw new AppError(429, 'UPLOAD_QUOTA_EXCEEDED', `Hai caricato troppi documenti nelle ultime 24 ore (al più ${LIMITS.docPerUserPerDay} file): riprova più tardi.`, { scope: 'user', maxFiles: LIMITS.docPerUserPerDay, maxBytes: LIMITS.docBytesPerUserPerDay });
      }
      const [all] = await db.select({ n: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${auditDocuments.sizeBytes}), 0)::bigint` }).from(auditDocuments).where(eq(auditDocuments.tenantId, p.tenantId));
      if (all.n + 1 > LIMITS.docPerTenantFiles || Number(all.bytes) + file.buffer.length > LIMITS.docPerTenantBytes) {
        throw new AppError(429, 'UPLOAD_QUOTA_EXCEEDED', 'L’organizzazione ha raggiunto lo spazio massimo per i documenti delle verifiche: chiedi all’amministratore.', { scope: 'tenant', maxFiles: LIMITS.docPerTenantFiles, maxBytes: LIMITS.docPerTenantBytes });
      }
      if (meta.requestId && !w.requests.some((r) => r.id === meta.requestId!.toLowerCase() && r.engagementId === e.id)) throw new AppError(400, 'VALIDATION_ERROR', 'Richiesta non valida', { field: 'requestId' });
      const stored = await deps.storage.put(p.tenantId, file.buffer);
      const d = await addAuditDocument(ctxOf(db, p), e, { ...stored, mimeType: detected.mime, filename: storedFilename(file.filename, detected) }, meta.title, meta.requestId?.toLowerCase() ?? null);
      reply.code(201);
      return { documentId: d.id, title: d.title, sha256: d.sha256 };
    }),
  );

  app.put('/audit/engagements/:id/criteria/:key/outcome', async (req) =>
    tx(req, async (db, p) => {
      await lockEng(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const e = engagementFor(w, p, idOf(req, 'Verifica'));
      const od = await decideAuditAct(w, p, 'engagement.record_outcome', { engagement: e });
      if (!od.allowed) throw forbidden(od.reason);
      const key = String((req.params as { key: unknown }).key ?? '').slice(0, 20);
      const body = ovParse(outcomeBody, req.body);
      await recordOutcome(ctxOf(db, p), e, key, body);
      return engDetail(db, p, e.id);
    }),
  );

  app.post('/audit/engagements/:id/findings', async (req, reply) =>
    tx(req, async (db, p) => {
      await lockEng(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const e = engagementFor(w, p, idOf(req, 'Verifica'));
      if (!engagementPermissions(w, p, e).canAddFindings) throw forbidden('I rilievi li scrive chi verifica, al passo «Rapporto»');
      const body = ovParse(findingBody, req.body);
      const f = await draftFinding(ctxOf(db, p), e, body);
      reply.code(201);
      const w2 = await loadWorld(db, p.tenantId);
      return { finding: await findingView(db, w2, p, w2.findings.find((x) => x.id === f.id)!) };
    }),
  );

  app.delete('/audit/findings/:id', async (req, reply) =>
    tx(req, async (db, p) => {
      await lockFinding(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const f = findingFor(w, p, idOf(req, 'Rilievo'));
      await withdrawFinding(ctxOf(db, p), f);
      reply.code(204);
      return null;
    }),
  );

  app.post('/audit/engagements/:id/report', async (req) =>
    tx(req, async (db, p) => {
      await lockEng(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const e = engagementFor(w, p, idOf(req, 'Verifica'));
      if (e.reportIssuedAt) throw new AppError(409, 'REPORT_ISSUED', 'Il rapporto di questa verifica è già emesso');
      const rd = await decideAuditAct(w, p, 'engagement.issue_report', { engagement: e });
      if (!rd.allowed) throw forbidden(rd.reason);
      const body = ovParse(reportBody, req.body);
      const cur = await issueReport(ctxOf(db, p), e, body, async (text) => {
        const buf = Buffer.from(text, 'utf8');
        const stored = await deps.storage.put(p.tenantId, buf);
        return { ...stored, mimeType: 'text/plain', filename: `rapporto-${e.code}.txt` };
      });
      const w2 = await loadWorld(db, p.tenantId);
      const { countable } = await import('../assurance/model.js');
      const fresh = w2.engagements.find((x) => x.id === cur.id)!;
      return { reportIssuedAt: fresh.reportIssuedAt?.toISOString() ?? null, countable: countable(w2, fresh), engagement: await engagementView(db, w2, p, fresh) };
    }),
  );

  /* ------------------------------------------------ rilievi */

  app.post('/audit/findings/:id/decision', async (req, reply) =>
    tx(req, async (db, p) => {
      await lockFinding(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const f = findingFor(w, p, idOf(req, 'Rilievo'));
      const body = ovParse(decisionBody, req.body);
      const input = body.decision === 'action' ? { ...body, ownerId: body.ownerId?.toLowerCase() } : body;
      const r = await decideFinding(ctxOf(db, p), f, input);
      const w2 = await loadWorld(db, p.tenantId);
      const view = await findingView(db, w2, p, w2.findings.find((x) => x.id === f.id)!);
      reply.code(r.status);
      return r.taskId ? { taskId: r.taskId, finding: view } : { finding: view };
    }),
  );

  app.post('/audit/findings/:id/pertinence', async (req) =>
    tx(req, async (db, p) => {
      await lockFinding(db, p, req);
      const w = await loadWorld(db, p.tenantId);
      const f = findingFor(w, p, idOf(req, 'Rilievo'));
      const body = ovParse(pertinenceBody, req.body);
      await reviewPertinence(ctxOf(db, p), f, body);
      const w2 = await loadWorld(db, p.tenantId);
      return { finding: await findingView(db, w2, p, w2.findings.find((x) => x.id === f.id)!) };
    }),
  );
}
