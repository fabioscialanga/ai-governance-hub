/**
 * Politica formativa (doc 01 §2.6) come parametri versionati. Vale la versione approvata con `effective_from` più recente
 * non successiva al giorno considerato; senza versioni approvate vale la politica predefinita della piattaforma (v0).
 * Approvazione: decisione autonoma del CAIO, diverso da chi propone (oggi `registerStandaloneHandler` del motore di
 * MVP 1; quando arriva il motore esteso diventa il workflow `training_policy_approval`, vedi hooks.ts).
 */
import { and, desc, eq, inArray, lte, ne } from 'drizzle-orm';
import { partiesOf, partyReasonOf, pickDecider } from '../../domain/policy.js';
import { openDeciderMissing } from '../../domain/decider-missing.js';
import type { Executor } from '../../db/client.js';
import type { Principal } from '../../auth/types.js';
import { recordEvent } from '../../audit/audit.js';
import { AppError, conflict, forbidden } from '../../errors.js';
import { tasks, users } from '../../db/schema.js';
import { addDays, addMonths, today } from '../../util/dates.js';
import { registerStandaloneHandler } from '../../workflow/engine.js';
import { trainingPolicies } from '../schema.js';
import { requireModule, segregationError } from '../common/access.js';
import { DECAY_EVENTS, DEFAULT_POLICY, EVIDENCE_KINDS, NEVER_ADMITTED, type PolicyParams } from './constants.js';

export type PolicyInForce = { versionNo: number; params: PolicyParams; effectiveFrom: string | null; source: 'platform_default' | 'tenant' };

export const firstOfNextMonth = (day: string) => addMonths(`${day.slice(0, 8)}01`, 1);
export const firstOfMonth = (day: string) => `${day.slice(0, 8)}01`;

export async function policyInForce(db: Executor, tenantId: string, day = today()): Promise<PolicyInForce> {
  const [row] = await db
    .select()
    .from(trainingPolicies)
    .where(and(eq(trainingPolicies.tenantId, tenantId), inArray(trainingPolicies.status, ['approved', 'superseded']), lte(trainingPolicies.effectiveFrom, day)))
    .orderBy(desc(trainingPolicies.effectiveFrom), desc(trainingPolicies.versionNo))
    .limit(1);
  if (!row) return { versionNo: 0, params: DEFAULT_POLICY, effectiveFrom: null, source: 'platform_default' };
  return { versionNo: row.versionNo, params: row.params as PolicyParams, effectiveFrom: row.effectiveFrom, source: 'tenant' };
}

export async function openDraft(db: Executor, tenantId: string) {
  const [row] = await db
    .select()
    .from(trainingPolicies)
    .where(and(eq(trainingPolicies.tenantId, tenantId), inArray(trainingPolicies.status, ['draft', 'in_review'])));
  return row ?? null;
}

export function validatePolicyParams(params: PolicyParams): void {
  const issues: { path: string; message: string }[] = [];
  const adm = new Set(params.admittedEvidence);
  const exc = new Set(params.excludedEvidence);
  if (adm.size === 0) issues.push({ path: 'admittedEvidence', message: 'almeno una prova ammessa' });
  if (exc.size === 0) issues.push({ path: 'excludedEvidence', message: 'almeno una prova esclusa' });
  for (const k of adm) if (exc.has(k)) issues.push({ path: 'admittedEvidence', message: `${k} è sia ammessa sia esclusa` });
  for (const k of EVIDENCE_KINDS) if (!adm.has(k) && !exc.has(k)) issues.push({ path: 'excludedEvidence', message: `${k}: indica se è ammessa o esclusa` });
  if (issues.length) throw new AppError(400, 'VALIDATION_ERROR', 'Parametri della politica non coerenti', { issues });
  const never = params.admittedEvidence.filter((k) => NEVER_ADMITTED.includes(k));
  if (never.length) {
    throw new AppError(400, 'EVIDENCE_NEVER_ADMITTED', 'La sola frequenza, un convegno o la certificazione di prodotto del fornitore non valgono mai come prova', {
      evidence: never,
    });
  }
}

/** Allentamento rispetto alla politica vigente: validità più lunga, prove ammesse aggiunte, eventi di decadenza tolti, misura più lunga. */
export function looseningReasons(current: PolicyParams, draft: PolicyParams): string[] {
  const r: string[] = [];
  if (draft.oversightHighRiskValidityMonths > current.oversightHighRiskValidityMonths) r.push('validità più lunga per i sorveglianti di impieghi ad alto rischio');
  const added = draft.admittedEvidence.filter((k) => !current.admittedEvidence.includes(k));
  if (added.length) r.push(`prove ammesse aggiunte: ${added.join(', ')}`);
  const removed = current.decayEvents.filter((e) => !draft.decayEvents.includes(e));
  if (removed.length) r.push(`eventi di riesame tolti: ${removed.join(', ')}`);
  if (draft.uncoveredCriticalMeasureMaxDays > current.uncoveredCriticalMeasureMaxDays) r.push('misura per il ruolo scoperto più lunga');
  return r;
}

export async function putDraft(db: Executor, p: Principal, params: PolicyParams) {
  validatePolicyParams(params);
  const current = await policyInForce(db, p.tenantId);
  const reasons = looseningReasons(current.params, params);
  const draft = await openDraft(db, p.tenantId);
  if (draft?.status === 'in_review') throw conflict('POLICY_IN_REVIEW', 'La bozza è in approvazione: non si modifica');
  let row;
  if (draft) {
    [row] = await db
      .update(trainingPolicies)
      .set({ params, isLoosening: reasons.length > 0, looseningReasons: reasons, proposedBy: p.userId, updatedAt: new Date() })
      .where(and(eq(trainingPolicies.tenantId, p.tenantId), eq(trainingPolicies.id, draft.id)))
      .returning();
  } else {
    const [last] = await db
      .select({ v: trainingPolicies.versionNo })
      .from(trainingPolicies)
      .where(eq(trainingPolicies.tenantId, p.tenantId))
      .orderBy(desc(trainingPolicies.versionNo))
      .limit(1);
    [row] = await db
      .insert(trainingPolicies)
      .values({ tenantId: p.tenantId, versionNo: (last?.v ?? 0) + 1, params, isLoosening: reasons.length > 0, looseningReasons: reasons, status: 'draft', proposedBy: p.userId })
      .returning();
  }
  await recordEvent(db, p, p.tenantId, {
    action: 'training_policy.draft_saved',
    entityType: 'training_policy',
    entityId: row.id,
    summary: `Bozza della politica formativa v${row.versionNo} salvata${reasons.length ? ' (allentamento)' : ''}`,
    after: { versionNo: row.versionNo, isLoosening: reasons.length > 0, looseningReasons: reasons },
  });
  return row;
}

/** Parti in causa della politica formativa: chi la propone e chi la invia (con le origini, giro 23). */
const policyParties = (proposedBy: string | null, submittedBy: string | null) => partiesOf([proposedBy, 'ha proposto la politica formativa'], [submittedBy, 'ha inviato la politica formativa']);

export async function submitDraft(db: Executor, p: Principal) {
  const draft = await openDraft(db, p.tenantId);
  if (!draft || draft.status !== 'draft') throw conflict('NO_POLICY_DRAFT', 'Non c’è una bozza della politica da inviare');
  // decide un CAIO diverso da chi propone (SoD-Q3)
  // giro 23 (T-229): mai chi propone o invia né chi è legato a loro per origine; nessuno → la politica resta in
  // approvazione con l'attività «manca una persona ammessa a decidere» (mai un vicolo cieco)
  const parties = policyParties(draft.proposedBy, p.userId);
  const pick = await pickDecider(db, p.tenantId, { roles: ['caio'], parties }); // punto unico (T-202)
  const approver = pick.userId;
  const [task] = await db
    .insert(tasks)
    .values({
      tenantId: p.tenantId,
      kind: 'decision',
      category: 'training_policy_approval',
      module: 'people',
      title: `Approvare la politica formativa v${draft.versionNo}`,
      summaryTitle: `Approvare la politica formativa v${draft.versionNo}${draft.isLoosening ? ' (allentamento)' : ''}`,
      contextLabel: 'Persone e competenze · politica formativa',
      consequenceIfIgnored: 'Finché non decidi, resta in vigore la politica precedente.',
      facts: draft.isLoosening ? [{ label: 'Allentamento', value: (draft.looseningReasons as string[]).join('; ') }] : [],
      assigneeId: approver,
      requestedBy: p.userId,
      dueDate: addDays(today(), 10),
      allowedActions: ['approve', 'request_integration'],
      assessedBy: draft.proposedBy,
    })
    .returning();
  await db
    .update(trainingPolicies)
    .set({ status: 'in_review', submittedAt: new Date(), taskId: task.id, updatedAt: new Date() })
    .where(and(eq(trainingPolicies.tenantId, p.tenantId), eq(trainingPolicies.id, draft.id)));
  if (!approver) await openDeciderMissing(db, p.tenantId, task, pick, { roles: ['caio'], parties, what: `Politica formativa v${draft.versionNo}` });
  await recordEvent(db, p, p.tenantId, {
    action: 'training_policy.submitted',
    entityType: 'training_policy',
    entityId: draft.id,
    summary: `Politica formativa v${draft.versionNo} inviata per l’approvazione`,
    after: { taskId: task.id, isLoosening: draft.isLoosening },
  });
  return { policyId: draft.id, versionNo: draft.versionNo, taskId: task.id, status: 'in_review' };
}

registerStandaloneHandler('training_policy_approval', async (ctx, task, input) => {
  const actor = ctx.actor!;
  const [pol] = await ctx.db
    .select()
    .from(trainingPolicies)
    .where(and(eq(trainingPolicies.tenantId, ctx.tenantId), eq(trainingPolicies.taskId, task.id)))
    .for('update');
  if (!pol || pol.status !== 'in_review') throw conflict('POLICY_STATE_CHANGED', 'La politica non è più in approvazione');
  await requireModule(ctx.db, ctx.tenantId, 'people');
  if (input.action === 'approve') {
    if (actor.role !== 'caio' && actor.role !== 'board') throw forbidden('Approva la politica il CAIO');
    const why = await partyReasonOf(ctx.db, ctx.tenantId, policyParties(pol.proposedBy, task.requestedBy), actor.userId, task.id);
    if (why) throw segregationError(`Chi propone la politica non la approva: ${why}`, { policyId: pol.id, rule: 'SoD-ORI-1', partyReason: why });
    const effectiveFrom = firstOfNextMonth(today());
    await ctx.db
      .update(trainingPolicies)
      .set({ status: 'superseded', updatedAt: new Date() })
      .where(and(eq(trainingPolicies.tenantId, ctx.tenantId), eq(trainingPolicies.status, 'approved')));
    await ctx.db
      .update(trainingPolicies)
      .set({ status: 'approved', approvedBy: actor.userId, approvedAt: new Date(), effectiveFrom, updatedAt: new Date() })
      .where(and(eq(trainingPolicies.tenantId, ctx.tenantId), eq(trainingPolicies.id, pol.id)));
    await recordEvent(ctx.db, actor, ctx.tenantId, {
      action: 'training_policy.approved',
      entityType: 'training_policy',
      entityId: pol.id,
      summary: `Politica formativa v${pol.versionNo} approvata, in vigore dal ${effectiveFrom}`,
      rationale: input.rationale,
      after: { versionNo: pol.versionNo, effectiveFrom, isLoosening: pol.isLoosening },
    });
  } else {
    await ctx.db
      .update(trainingPolicies)
      .set({ status: 'draft', taskId: null, submittedAt: null, updatedAt: new Date() })
      .where(and(eq(trainingPolicies.tenantId, ctx.tenantId), eq(trainingPolicies.id, pol.id)));
    await recordEvent(ctx.db, actor, ctx.tenantId, {
      action: 'training_policy.returned',
      entityType: 'training_policy',
      entityId: pol.id,
      summary: `Politica formativa v${pol.versionNo} rimandata a chi l’ha proposta`,
      rationale: input.rationale,
    });
  }
});

export function policyView(p: PolicyInForce) {
  return { versionNo: p.versionNo, source: p.source, effectiveFrom: p.effectiveFrom, params: p.params };
}

export const ALL_DECAY_EVENTS = DECAY_EVENTS;
