/**
 * Presidio Fornitori — rinnovo preparato per tempo e piano d'uscita (`03-fornitori.md` §2.11, §3.3, §4.6). Il
 * fascicolo è GENERATO dai dati (misure, contestazioni, piani, clausole, alternative); la persona registra solo l'esito
 * della proposta del fornitore sui cinque requisiti non cedibili.
 */
import { and, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { tasks, users } from '../db/schema.js';
import { userNames } from '../domain/compliance.js';
import { describeWorkflow } from '../workflow/view.js';
import { itDayLong } from '../util/clock.js';
import { actions } from '../db/schema-mvp2.js';
import {
  vendorContractClauses,
  vendorContracts,
  vendorDisputes,
  vendorExitPlans,
  vendorRemediationPlans,
  vendorSlaMeasurements,
  vendorSlas,
  type Alternative,
  type RenewalProposal,
} from '../db/schema-vendors.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, validationError } from '../errors.js';
import { enqueueNotification } from '../notifications/index.js';
import { activeModules } from '../domain/modules.js';
import { getInstance, loadDefinitionById, registerDecisionValidator, startWorkflow, type EngineCtx } from '../workflow/engine.js';
import { now } from '../util/clock.js';
import { requireRole, VENDOR_PERMS, type VendorRow } from './access.js';
import { documentFromBody, vToday, type Ctx } from './core.js';
import { loadAssessmentSubject, loadContractSubject } from './subject.js';
import { planMaxDueDate, planStatus } from './disputes.js';
import { forcedPortability, NON_WAIVABLE } from './rules.js';
import { partiesOf, partyReasonOf } from '../domain/policy.js';
import type { ContractRow } from './contracts.js';

/**
 * Avvio del percorso di rinnovo alla data di preparazione (job E10), o subito se la data è già passata quando il
 * contratto viene registrato o il presidio attivato. Idempotente: un contratto ha al più un percorso di rinnovo.
 */
export async function maybeStartRenewal(ctx: EngineCtx, c: ContractRow, day: string = vToday()): Promise<string | null> {
  if (c.status !== 'active' || c.renewalWorkflowId || c.renewalPrepStart > day) return null;
  if (!(await activeModules(ctx.db, ctx.tenantId)).has('vendors')) return null;
  const inst = await startWorkflow(ctx, { key: 'vendor_renewal', systemId: null, subjectType: 'contract', subjectId: c.id, rationale: `Preparazione del rinnovo dal ${c.renewalPrepStart}` });
  await ctx.db.update(vendorContracts).set({ renewalWorkflowId: inst.id, updatedAt: now() }).where(and(eq(vendorContracts.tenantId, ctx.tenantId), eq(vendorContracts.id, c.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.renewal_started',
    entityType: 'contract',
    entityId: c.id,
    summary: `${c.title}: avviata la preparazione del rinnovo (fascicolo entro il ${c.renewalPrepDue}, riferimento ${c.renewalReferenceDate})`,
    after: { workflowId: inst.id, prepStart: c.renewalPrepStart, prepDue: c.renewalPrepDue, referenceDate: c.renewalReferenceDate },
  });
  return inst.id;
}

/** Presenza dei requisiti non cedibili nel contratto in corso (clausole esigibili, livello sulla qualità degli esiti). */
async function nonWaivableInContract(db: Executor, tenantId: string, contractId: string): Promise<Record<string, boolean>> {
  const clauses = await db.select().from(vendorContractClauses).where(and(eq(vendorContractClauses.tenantId, tenantId), eq(vendorContractClauses.contractId, contractId)));
  const slas = await db.select().from(vendorSlas).where(and(eq(vendorSlas.tenantId, tenantId), eq(vendorSlas.contractId, contractId), eq(vendorSlas.active, true)));
  const enf = (f: string) => clauses.some((x) => x.family === f && x.enforceable);
  return {
    outcome_quality_level: slas.some((s) => s.family === 'outcome_quality' && s.usable),
    change_notice: enf('change_notice'),
    verifiability: enf('audit_rights'),
    incident_notice_hours: enf('security_incident_notice'),
    exit_data_return: enf('exit'),
  };
}

export async function renewalDossier(db: Executor, p: Principal, c: ContractRow, v: VendorRow) {
  const slas = await db.select().from(vendorSlas).where(and(eq(vendorSlas.tenantId, p.tenantId), eq(vendorSlas.contractId, c.id)));
  const ms = slas.length ? await db.select().from(vendorSlaMeasurements).where(and(eq(vendorSlaMeasurements.tenantId, p.tenantId), inArray(vendorSlaMeasurements.slaId, slas.map((s) => s.id)))) : [];
  const slaHistory = slas.map((s) => ({
    slaId: s.id,
    metric: s.metric,
    family: s.family,
    periods: ms
      .filter((m) => m.slaId === s.id)
      .sort((a, b) => a.period.localeCompare(b.period))
      .map((m) => ({ period: m.period, vendorValue: m.vendorValue === null ? null : Number(m.vendorValue), ownValue: m.ownValue === null ? null : Number(m.ownValue), breach: m.breach })),
  }));
  const ownMonths = new Set(ms.filter((m) => m.ownValue !== null).map((m) => m.period)).size;
  const devs = ms.filter((m) => m.deviation !== null).map((m) => Number(m.deviation));
  const disputes = await db.select().from(vendorDisputes).where(and(eq(vendorDisputes.tenantId, p.tenantId), eq(vendorDisputes.contractId, c.id)));
  const plans = disputes.length ? await db.select().from(vendorRemediationPlans).where(and(eq(vendorRemediationPlans.tenantId, p.tenantId), inArray(vendorRemediationPlans.disputeId, disputes.map((d) => d.id)))) : [];
  const [exit] = await db.select().from(vendorExitPlans).where(and(eq(vendorExitPlans.tenantId, p.tenantId), eq(vendorExitPlans.vendorId, v.id)));
  const inContract = await nonWaivableInContract(db, p.tenantId, c.id);
  const proposal = c.renewalProposal;
  const originIds = [...disputes.map((d) => d.id)];
  const openActions = originIds.length
    ? await db.select().from(actions).where(and(eq(actions.tenantId, p.tenantId), eq(actions.originType, 'vendor_dispute'), inArray(actions.originId, originIds), notInArray(actions.status, ['closed', 'withdrawn', 'not_pertinent'])))
    : [];
  const missing: string[] = [];
  if (!inContract.outcome_quality_level) missing.push('un livello sulla qualità delle risposte');
  if (!exit?.lastExportTestAt) missing.push('una prova di esportazione dei dati');
  if (ownMonths < 6) missing.push(`6 mesi di nostre misure (ne abbiamo ${ownMonths})`);
  if (!proposal || NON_WAIVABLE.some((r) => !proposal.nonWaivable?.[r.key])) missing.push('l’esito dei cinque requisiti non cedibili sulla proposta');
  // 0.9.2: stato del percorso e prossimo passo per chi guarda
  const flow = await renewalFlow(db, p, c, missing);
  return {
    contractId: c.id,
    vendorId: v.id,
    referenceDate: c.renewalReferenceDate,
    prepStart: c.renewalPrepStart,
    prepDue: c.renewalPrepDue,
    endDate: c.endDate,
    noticeDeadline: c.noticeDeadline,
    workflowId: c.renewalWorkflowId,
    slaHistory,
    ownMeasuresMonths: ownMonths,
    averageDeviation: devs.length ? Math.round((devs.reduce((a, b) => a + b, 0) / devs.length) * 1000) / 1000 : null,
    disputes: {
      sent: disputes.filter((d) => d.sentAt).length,
      late: disputes.filter((d) => d.sentLate).length,
      penaltiesApplied: disputes.filter((d) => d.penaltyDecision === 'applied').length,
      penaltiesWaived: disputes.filter((d) => d.penaltyDecision === 'waived' && d.penaltyWaiverStatus === 'approved').length,
    },
    plans: plans.map((pl) => ({ id: pl.id, disputeId: pl.disputeId, finalDueDate: pl.finalDueDate, currentDueDate: pl.currentDueDate, maxDueDate: planMaxDueDate(pl), extensionsUsed: pl.extensionsUsed, maxExtensions: pl.maxExtensions, status: planStatus(pl) })),
    nonWaivable: NON_WAIVABLE.map((r) => ({ key: r.key, label: r.label, inCurrentContract: inContract[r.key], inProposal: proposal?.nonWaivable?.[r.key] ?? null })),
    proposalDocumentId: proposal?.proposalDocumentId ?? null,
    noAlternativesRationale: proposal?.noAlternativesRationale ?? null,
    alternatives: exit?.alternatives ?? [],
    exitPlan: exit ? exitPlanView(exit) : null,
    openActions: openActions.map((a) => ({ id: a.id, code: a.code, title: a.title, dueDate: a.dueDate, status: a.status })),
    missing,
    workflowStatus: flow.workflowStatus,
    currentStep: flow.currentStep,
    editable: flow.editable,
    workflow: flow.workflow,
    nextStep: flow.nextStep,
  };
}

/**
 * 0.9.2: stato del percorso di rinnovo (`workflowStatus`, passo corrente, fascicolo modificabile) e «Prossimo passo»
 * per chi guarda, con le stesse regole di `putRenewal` (fascicolo modificabile solo ai passi «start»/«dossier»).
 */
async function renewalFlow(db: Executor, p: Principal, c: ContractRow, missing: string[]) {
  const itDay = (d: string | null | undefined) => (d ? `${itDayLong(d)} ${d.slice(0, 4)}` : '');
  const canManage = VENDOR_PERMS.manage.includes(p.role as never);
  if (!c.renewalWorkflowId) {
    return {
      workflowStatus: null as string | null,
      currentStep: null as { key: string; label: string; index: number; total: number } | null,
      editable: false,
      workflow: null as Awaited<ReturnType<typeof describeWorkflow>> | null,
      nextStep: { heading: 'Rinnovo non ancora avviato', sentence: `La preparazione del rinnovo parte il ${itDay(c.renewalPrepStart)}.`, primaryAction: null as null | { kind: string; label: string; taskId?: string; contractId?: string } },
    };
  }
  const inst = await getInstance(db, p.tenantId, c.renewalWorkflowId);
  const def = await loadDefinitionById(db, p.tenantId, inst.definitionId);
  const step = inst.status === 'active' ? def.steps[inst.currentStepIndex] ?? null : null;
  const editable = canManage && inst.status === 'active' && !!step && ['start', 'dossier'].includes(step.key);
  const names = await userNames(db, p.tenantId);
  const open = await db.select().from(tasks).where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.subjectType, 'contract'), eq(tasks.subjectId, c.id), eq(tasks.status, 'open')));
  const mine = open.filter((t) => t.assigneeId === p.userId).sort((x, y) => (x.dueDate ?? '9').localeCompare(y.dueDate ?? '9'));
  const decision = mine.find((t) => t.kind === 'decision');
  const opinion = mine.find((t) => t.category === 'opinion');
  const dossier = mine.find((t) => t.category === 'vendor_renewal' && t.kind === 'action');
  let nextStep: { heading: string; sentence: string; primaryAction: null | { kind: string; label: string; taskId?: string; contractId?: string } };
  if (decision) nextStep = { heading: 'Rinnovo da decidere', sentence: `Decidi entro il ${itDay(c.renewalReferenceDate)}.`, primaryAction: { kind: 'open_decision', label: 'Apri la decisione', taskId: decision.id, contractId: c.id } };
  else if (opinion) nextStep = { heading: 'Tocca a te: dare un parere', sentence: `Servono le tue osservazioni sul rinnovo${opinion.dueDate ? ` entro il ${itDay(opinion.dueDate)}` : ''}.`, primaryAction: { kind: 'give_opinion', label: 'Dai il parere', taskId: opinion.id, contractId: c.id } };
  else if (dossier) nextStep = { heading: 'Tocca a te: fascicolo del rinnovo', sentence: `Entro il ${itDay(c.renewalPrepDue)}.${missing.length ? ` Mancano: ${missing.join('; ')}.` : ' Il fascicolo è completo: invialo per i pareri.'}`, primaryAction: { kind: 'complete_task', label: missing.length ? 'Completa il fascicolo' : 'Invia per i pareri', taskId: dossier.id, contractId: c.id } };
  else if (open[0]) {
    const t = [...open].sort((x, y) => (x.dueDate ?? '9').localeCompare(y.dueDate ?? '9'))[0];
    nextStep = { heading: `In attesa di ${t.assigneeId ? names.get(t.assigneeId) ?? 'un’altra persona' : 'una persona da assegnare'}`, sentence: `${step?.label ?? 'Rinnovo'}${t.dueDate ? `: entro il ${itDay(t.dueDate)}` : ''}.`, primaryAction: null };
  } else nextStep = { heading: inst.status === 'active' ? 'Rinnovo in corso' : 'Rinnovo deciso', sentence: inst.status === 'active' ? step?.label ? `Passo corrente: ${step.label}.` : 'Rinnovo in corso.' : 'Il percorso di rinnovo è chiuso.', primaryAction: null };
  return {
    workflowStatus: inst.status as string | null,
    currentStep: step ? { key: step.key, label: step.label, index: inst.currentStepIndex + 1, total: def.steps.length } : null,
    editable,
    workflow: await describeWorkflow(db, p.tenantId, inst, p.userId),
    nextStep,
  };
}

export async function putRenewal(ctx: Ctx, c: ContractRow, v: VendorRow, input: { proposalDocumentId?: string | null; nonWaivable: Record<string, 'present' | 'absent'>; noAlternativesRationale?: string | null }) {
  requireRole(ctx.actor, VENDOR_PERMS.manage, 'Prepara il fascicolo del rinnovo Procurement o il CAIO');
  // T-145: il fascicolo si congela alla chiusura del passo «Fascicolo» (pareri e decisione lo leggono com'era)
  if (c.renewalWorkflowId) {
    const inst = await getInstance(ctx.db, ctx.tenantId, c.renewalWorkflowId);
    const def = await loadDefinitionById(ctx.db, ctx.tenantId, inst.definitionId);
    const step = def.steps[inst.currentStepIndex]?.key;
    if (inst.status !== 'active' || !['start', 'dossier'].includes(step)) {
      throw conflict('RENEWAL_DOSSIER_FROZEN', 'Il fascicolo del rinnovo è chiuso: si riapre solo con «Rimanda al fascicolo»');
    }
  }
  const keys = NON_WAIVABLE.map((r) => r.key);
  const unknown = Object.keys(input.nonWaivable).filter((k) => !keys.includes(k));
  if (unknown.length) throw validationError(`Requisiti sconosciuti: ${unknown.join(', ')}`, { field: 'nonWaivable', allowed: keys });
  const doc = await documentFromBody(ctx.db, ctx.tenantId, v.id, input.proposalDocumentId, 'proposalDocumentId');
  const prev = c.renewalProposal;
  const next: RenewalProposal = {
    proposalDocumentId: doc?.id ?? prev?.proposalDocumentId ?? null,
    nonWaivable: { ...(prev?.nonWaivable ?? {}), ...input.nonWaivable },
    noAlternativesRationale: input.noAlternativesRationale !== undefined ? input.noAlternativesRationale : prev?.noAlternativesRationale ?? null,
    checkedAt: now().toISOString(),
    checkedBy: ctx.actor.userId,
  };
  await ctx.db.update(vendorContracts).set({ renewalProposal: next, updatedAt: now(), rowVersion: c.rowVersion + 1 }).where(and(eq(vendorContracts.tenantId, ctx.tenantId), eq(vendorContracts.id, c.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.renewal_proposal_checked',
    entityType: 'contract',
    entityId: c.id,
    summary: `${c.title}: verificati sulla proposta ${Object.keys(input.nonWaivable).length} requisiti non cedibili`,
    rationale: input.noAlternativesRationale ?? null,
    before: prev ?? null,
    after: next,
  });
  return { ...c, renewalProposal: next };
}

// ---------------------------------------------------------------- piano d'uscita

export function exitPlanView(e: typeof vendorExitPlans.$inferSelect) {
  return {
    factors: { exitCost: e.exitCost, alternatives: e.alternativesFactor, portability: e.portability, integrationSpecificity: e.integrationSpecificity },
    portabilityDeclared: e.portabilityDeclared,
    portabilityForced: e.portability !== e.portabilityDeclared,
    rationales: e.rationales,
    lastExportTestAt: e.lastExportTestAt,
    alternativesList: e.alternatives,
    exitCostEstimate: e.exitCostEstimate === null ? null : Number(e.exitCostEstimate),
    reviewedAt: e.reviewedAt,
    reviewedBy: e.reviewedBy,
    highDependency: [e.exitCost, e.alternativesFactor, e.portability, e.integrationSpecificity].some((x) => x === 4),
  };
}

export type ExitPlanInput = {
  factors: { exitCost: number; alternatives: number; portability: number; integrationSpecificity: number };
  rationales: { exitCost: string; alternatives: string; portability: string; integrationSpecificity: string };
  lastExportTestAt?: string | null;
  alternativesList: Alternative[];
  exitCostEstimate?: number | null;
};

export async function putExitPlan(ctx: Ctx, v: VendorRow, input: ExitPlanInput) {
  requireRole(ctx.actor, VENDOR_PERMS.manage, 'Compilano il piano d’uscita Procurement o il CAIO');
  if (input.lastExportTestAt && input.lastExportTestAt > vToday()) throw validationError('La prova di esportazione non può essere nel futuro', { field: 'lastExportTestAt' });
  const portability = forcedPortability(input.factors.portability, input.lastExportTestAt);
  const forced = portability !== input.factors.portability;
  const values = {
    exitCost: input.factors.exitCost,
    alternativesFactor: input.factors.alternatives,
    portability,
    portabilityDeclared: input.factors.portability,
    integrationSpecificity: input.factors.integrationSpecificity,
    rationales: { ...input.rationales, ...(forced ? { portabilityForced: 'Senza una prova di esportazione la portabilità vale almeno 3: finché l’uscita non è provata, si considera difficile.' } : {}) },
    lastExportTestAt: input.lastExportTestAt ?? null,
    alternatives: input.alternativesList,
    exitCostEstimate: input.exitCostEstimate === undefined || input.exitCostEstimate === null ? null : String(input.exitCostEstimate),
    reviewedAt: vToday(),
    reviewedBy: ctx.actor.userId,
    updatedAt: now(),
  };
  const [prev] = await ctx.db.select().from(vendorExitPlans).where(and(eq(vendorExitPlans.tenantId, ctx.tenantId), eq(vendorExitPlans.vendorId, v.id)));
  const [e] = await ctx.db
    .insert(vendorExitPlans)
    .values({ tenantId: ctx.tenantId, vendorId: v.id, ...values })
    .onConflictDoUpdate({ target: [vendorExitPlans.vendorId], set: values })
    .returning();
  const view = exitPlanView(e);
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.exit_plan_reviewed',
    entityType: 'vendor',
    entityId: v.id,
    summary: `${v.name}: piano d’uscita riesaminato${forced ? ' (portabilità forzata a 3: esportazione mai provata)' : ''}`,
    rationale: Object.values(input.rationales).join(' · '),
    before: prev ? exitPlanView(prev).factors : null,
    after: { factors: view.factors, portabilityDeclared: input.factors.portability, lastExportTestAt: e.lastExportTestAt, alternatives: e.alternatives.length },
  });
  if (view.highDependency) {
    // un fattore a 4 → informazione al CAIO (e voce nel report al board quando la tappa 5 sarà attiva)
    const caio = (await ctx.db.select({ id: users.id }).from(users).where(and(eq(users.tenantId, ctx.tenantId), eq(users.role, 'caio'), eq(users.active, true)))).map((r) => r.id);
    await enqueueNotification(ctx.db, ctx.tenantId, { userIds: caio, event: 'vendor.high_dependency', title: `Dipendenza alta da ${v.name}: un fattore del piano d’uscita vale 4`, link: { kind: 'vendor', id: v.id } });
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'vendor.high_dependency', entityType: 'vendor', entityId: v.id, summary: `${v.name}: dipendenza alta, informato il CAIO`, after: view.factors });
  }
  return { exitPlan: view, portabilityForced: forced, explanation: forced ? 'Senza una prova di esportazione la portabilità vale almeno 3.' : null };
}

// ---------------------------------------------------------------- decisione sul rinnovo (A24)

/**
 * Rinunciare a un requisito non cedibile è ammesso solo con «Rinnova a condizioni», NOMINANDO il requisito nelle
 * condizioni: diventa una decisione motivata di chi ha titolo (§3.3).
 */
registerDecisionValidator('vendor_renewal', async (ctx, task, input, _gate, waived) => {
  if (task.kind !== 'decision' || !task.workflowInstanceId || task.subjectType !== 'contract' || !task.subjectId) return;
  // T-145: anche sui percorsi nati con la definizione v1, chi ha scritto il fascicolo non decide (tutte le azioni)
  const subj = await loadContractSubject(ctx.db, ctx.tenantId, task.subjectId);
  const blocked = partiesOf(...((subj?.instructorIds as string[]) ?? []).map((u) => [u, 'ha preparato il fascicolo del rinnovo'] as const), [subj?.relationshipOwnerId ? String(subj.relationshipOwnerId) : null, 'gestisce il rapporto con il fornitore']);
  const why = ctx.actor ? await partyReasonOf(ctx.db, ctx.tenantId, blocked, ctx.actor.userId, task.id) : null;
  if (why) {
    throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'Hai preparato il fascicolo del rinnovo o gestisci il rapporto (o sei legato per origine a chi lo fa): decide un’altra persona (SoD-VEN-2).', { taskId: task.id, partyReason: why });
  }
  if (!waived.some((w) => w.key === 'non_waivable_present')) return;
  const [c] = await ctx.db.select().from(vendorContracts).where(and(eq(vendorContracts.tenantId, ctx.tenantId), eq(vendorContracts.id, task.subjectId)));
  const nw = c?.renewalProposal?.nonWaivable ?? {};
  const absent = NON_WAIVABLE.filter((r) => nw[r.key] !== 'present');
  const text = input.conditions.join(' \n ').toLowerCase();
  const unnamed = absent.filter((r) => !r.tokens.some((t) => text.includes(t.toLowerCase())));
  if (unnamed.length) {
    throw new AppError(400, 'NON_WAIVABLE_NOT_NAMED', `Per rinnovare senza un requisito non cedibile devi nominarlo nelle condizioni: ${unnamed.map((r) => r.label.toLowerCase()).join('; ')}`, {
      field: 'conditions',
      requirements: unnamed.map((r) => ({ key: r.key, label: r.label })),
    });
  }
});

/** T-145: sui percorsi v1 (nati prima della 0.9.1) chi ha istruito la verifica non la decide, per nessuna azione. */
registerDecisionValidator('vendor_assessment_decision', async (ctx, task) => {
  if (!ctx.actor || task.subjectType !== 'vendor_assessment' || !task.subjectId) return;
  const subj = await loadAssessmentSubject(ctx.db, ctx.tenantId, task.subjectId);
  const blocked = partiesOf(...((subj?.instructorIds as string[]) ?? []).map((u) => [u, 'ha istruito la verifica'] as const), [subj?.assessorId ? String(subj.assessorId) : null, 'ha istruito la verifica']);
  const why = await partyReasonOf(ctx.db, ctx.tenantId, blocked, ctx.actor.userId, task.id);
  if (why) {
    throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'Hai istruito questa verifica (risposte, verificabilità o prova), o sei legato per origine a chi l’ha fatto: decide un’altra persona (SoD-VEN-1).', { taskId: task.id, systemId: task.systemId, partyReason: why });
  }
});

/** Contratti con il percorso di rinnovo da avviare (per l'orologio delle scadenze). */
export async function contractsToStart(db: Executor, tenantId: string): Promise<ContractRow[]> {
  return db.select().from(vendorContracts).where(and(eq(vendorContracts.tenantId, tenantId), eq(vendorContracts.status, 'active'), isNull(vendorContracts.renewalWorkflowId)));
}

