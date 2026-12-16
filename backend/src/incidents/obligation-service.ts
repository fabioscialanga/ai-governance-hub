/** Valutazione, esclusione (approvata da una seconda persona) e registrazione dell'invio delle comunicazioni dovute. */
import { and, eq } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { tasks, users } from '../db/schema.js';
import { incidents, notificationObligations } from '../db/schema-mvp2.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, forbidden, notFound, validationError } from '../errors.js';
import { registerStandaloneHandler, type DecisionInput, type EngineCtx } from '../workflow/engine.js';
import { HOUR, now } from '../util/clock.js';
import { activeModules } from '../domain/modules.js';
import { assertAllowed, assignField, canHandleObligation, decideIncidentAct, partiesOf, partyReasonOf, pickTaskDecider } from '../domain/policy.js';
import { createDecisionTask, getIncident, lite, taskLike } from './service.js';
import { assertCanPropose, LAPSE_LABEL, lapseIfNoDecider, registerLapse } from '../domain/lapse.js';
import { OBLIGATION_STATUS_LABELS, REGIME_LABELS, type ObligationRow } from './obligations.js';

type Ctx = EngineCtx & { actor: NonNullable<EngineCtx['actor']> };

export async function getObligation(db: Executor, tenantId: string, id: string, lock = false): Promise<ObligationRow> {
  const q = db.select().from(notificationObligations).where(and(eq(notificationObligations.tenantId, tenantId), eq(notificationObligations.id, id)));
  const [o] = lock ? await q.for('update') : await q;
  if (!o) throw notFound('Comunicazione');
  return o;
}

/** CAIO e Compliance per tutti i regimi; Security per i soli regimi AI Act (regola nel punto unico). */
export { canHandleObligation };

/**
 * T-205: una proposta di esclusione in attesa NON blocca gli atti che proteggono (inviare, riportarla a «dovuta»):
 * li blocca solo un'altra proposta di riduzione (`reducing`). Finché l'esclusione non è approvata la comunicazione resta
 * dovuta: il termine corre, i solleciti partono.
 */
function assertOpen(o: ObligationRow, reducing = false) {
  if (['excluded_by_profile', 'not_in_force', 'submitted'].includes(o.status)) {
    throw conflict('OBLIGATION_STATE_CHANGED', `La comunicazione è «${OBLIGATION_STATUS_LABELS[o.status]}»: non richiede altro`);
  }
  if (reducing && o.pendingTaskId) throw conflict('OBLIGATION_STATE_CHANGED', 'C’è già un’esclusione in attesa di approvazione', { taskId: o.pendingTaskId });
}

/** T-205: un atto che protegge chiude la proposta di esclusione in attesa (attività annullata «superata», evento). */
async function supersedeExclusion(ctx: EngineCtx, o: ObligationRow, why: string): Promise<void> {
  if (!o.pendingTaskId) return;
  await ctx.db
    .update(tasks)
    .set({ status: 'cancelled', outcome: 'superseded', outcomeRationale: why.slice(0, 2000), completedAt: now() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, o.pendingTaskId), eq(tasks.status, 'open')));
  await ctx.db
    .update(notificationObligations)
    .set({ pendingTaskId: null, proposedBy: null, notRequiredRationale: null, updatedAt: now() })
    .where(and(eq(notificationObligations.tenantId, ctx.tenantId), eq(notificationObligations.id, o.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'obligation.exclusion_superseded',
    entityType: 'notification_obligation',
    entityId: o.id,
    systemId: o.systemId,
    summary: `${REGIME_LABELS[o.regime]}: la proposta di non inviarla è superata (${why})`,
    before: { pendingTaskId: o.pendingTaskId },
    after: { pendingTaskId: null, taskId: o.pendingTaskId },
  });
}

export async function assessObligation(ctx: Ctx, id: string, input: { assessment: 'required' | 'not_required'; ownerId?: string; recipient?: string; rationale: string }) {
  const o = await getObligation(ctx.db, ctx.tenantId, id, true);
  const inc = await getIncident(ctx.db, ctx.tenantId, o.subjectId);
  assertAllowed(await decideIncidentAct(ctx.db, ctx.tenantId, ctx.actor, lite(inc), { act: 'obligation.assess', regime: o.regime }));
  assertOpen(o, input.assessment === 'not_required');
  if (['closed', 'not_an_incident'].includes(inc.status)) throw conflict('INCIDENT_STATE_CHANGED', `${inc.code} è chiuso`);
  if (input.assessment === 'required') {
    if (!input.ownerId) throw validationError('Indica chi invia la comunicazione', { field: 'ownerId' });
    const [u] = await ctx.db.select({ id: users.id, role: users.role }).from(users).where(and(eq(users.tenantId, ctx.tenantId), eq(users.id, input.ownerId), eq(users.active, true)));
    if (!u) throw validationError('La persona indicata non è un utente attivo della tua organizzazione', { field: 'ownerId' });
    // T-192 (SoD-AUD-6/7)
    await assignField(ctx.db, ctx.tenantId, 'routes/incidents.ts#assessBody.ownerId', u.id, { systemId: o.systemId });
    if (!canHandleObligation(u.role, o.regime)) throw validationError('Inviano le comunicazioni dovute il CAIO, Compliance o Security (solo AI Act): scegli un’altra persona', { field: 'ownerId' });
    // T-205: riportarla a «dovuta» ritira la proposta di esclusione in attesa (chi propone la ritira, chiunque possa agire la supera)
    await supersedeExclusion(ctx, o, o.proposedBy === ctx.actor.userId ? 'ritirata da chi l’aveva proposta' : 'la comunicazione è stata riportata a «dovuta»');
    const [upd] = await ctx.db
      .update(notificationObligations)
      .set({ assessment: 'required', status: 'due', ownerId: input.ownerId, recipient: input.recipient ?? o.recipient, updatedAt: now() })
      .where(and(eq(notificationObligations.tenantId, ctx.tenantId), eq(notificationObligations.id, o.id)))
      .returning();
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'obligation.assessed',
      entityType: 'notification_obligation',
      entityId: o.id,
      systemId: o.systemId,
      summary: `${inc.code}: ${REGIME_LABELS[o.regime]} da inviare`,
      rationale: input.rationale,
      before: { status: o.status, assessment: o.assessment },
      after: { status: 'due', assessment: 'required', ownerId: input.ownerId },
    });
    return { status: 200 as const, obligation: upd };
  }
  // esclusione manuale: la approva una seconda persona (SoD-NOT), mai una parte in causa (T-202: responsabile
  // dell'impiego, chi ha segnalato, chi propone); poi chi governa, poi il vertice di riserva (punto unico)
  const like = taskLike('obligation_exclusion', inc, `obligation:${o.id}`, ctx.actor.userId);
  const pick = await pickTaskDecider(ctx.db, ctx.tenantId, like);
  // T-207: decaduta per mancanza di decisore e ancora nessuno ammesso → 409 NO_DECIDER; oltre il tetto → 409
  await assertCanPropose(ctx, like, pick);
  const task = await createDecisionTask(ctx, inc, {
    category: 'obligation_exclusion',
    title: `Approvare l’esclusione: ${REGIME_LABELS[o.regime]} dell’incidente «${inc.title}»`,
    assigneeId: pick.userId,
    pick,
    allowedActions: ['approve', 'reject'],
    assessedBy: ctx.actor.userId,
    resolves: `obligation:${o.id}`,
    dueAt: o.deadlineAt && o.deadlineAt.getTime() > now().getTime() ? o.deadlineAt : new Date(now().getTime() + 24 * HOUR),
    consequence: 'Se non decidi, la comunicazione resta dovuta: il termine continua a correre e si può inviare in ogni momento.',
  });
  let [upd] = await ctx.db
    .update(notificationObligations)
    .set({ pendingTaskId: task.id, proposedBy: ctx.actor.userId, notRequiredRationale: input.rationale, updatedAt: now() })
    .where(and(eq(notificationObligations.tenantId, ctx.tenantId), eq(notificationObligations.id, o.id)))
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'obligation.exclusion_proposed',
    entityType: 'notification_obligation',
    entityId: o.id,
    systemId: o.systemId,
    summary: `${inc.code}: proposta di non inviare ${REGIME_LABELS[o.regime]}, in attesa di una seconda persona`,
    rationale: input.rationale,
    after: { taskId: task.id },
  });
  // T-205: nessuno ammesso a decidere e termine in ore → la proposta decade subito, la comunicazione resta dovuta
  if (await lapseIfNoDecider(ctx, task, pick.why)) {
    upd = await getObligation(ctx.db, ctx.tenantId, o.id);
    return { status: 202 as const, obligation: upd, approvalTaskId: task.id, lapsed: true as const, lapseOutcome: LAPSE_LABEL };
  }
  return { status: 202 as const, obligation: upd, approvalTaskId: task.id };
}

export async function submitObligation(
  ctx: Ctx,
  id: string,
  input: { submittedAt: string; recipient: string; channel: string; reference?: string; factsEstablished: string; factsProbable?: string; unknowns?: string },
) {
  const o = await getObligation(ctx.db, ctx.tenantId, id, true);
  assertAllowed(await decideIncidentAct(ctx.db, ctx.tenantId, ctx.actor, lite(await getIncident(ctx.db, ctx.tenantId, o.subjectId)), { act: 'obligation.submit', regime: o.regime }));
  assertOpen(o);
  const at = new Date(input.submittedAt);
  if (Number.isNaN(at.getTime())) throw validationError('Data e ora dell’invio non valide', { field: 'submittedAt' });
  if (at.getTime() > now().getTime()) throw validationError('L’invio non può essere nel futuro', { field: 'submittedAt' });
  if (at.getTime() < o.clockStartAt.getTime()) throw validationError('L’invio non può precedere la conoscenza dell’incidente', { field: 'submittedAt' });
  // T-205: inviare chiude da sé la proposta di esclusione in attesa (superata)
  await supersedeExclusion(ctx, o, 'la comunicazione è stata inviata');
  const [upd] = await ctx.db
    .update(notificationObligations)
    .set({
      status: 'submitted',
      assessment: 'required',
      submittedAt: at,
      recipient: input.recipient,
      channel: input.channel,
      reference: input.reference ?? null,
      factsEstablished: input.factsEstablished,
      factsProbable: input.factsProbable ?? null,
      unknowns: input.unknowns ?? null,
      ownerId: o.ownerId ?? ctx.actor.userId,
      updatedAt: now(),
    })
    .where(and(eq(notificationObligations.tenantId, ctx.tenantId), eq(notificationObligations.id, o.id)))
    .returning();
  const [inc] = await ctx.db.select({ code: incidents.code }).from(incidents).where(and(eq(incidents.tenantId, ctx.tenantId), eq(incidents.id, o.subjectId)));
  const late = o.deadlineAt !== null && at.getTime() > o.deadlineAt.getTime();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'obligation.submitted',
    entityType: 'notification_obligation',
    entityId: o.id,
    systemId: o.systemId,
    summary: `${inc?.code ?? 'Incidente'}: inviata ${REGIME_LABELS[o.regime]}${late ? ' (oltre il termine)' : ''}`,
    before: { status: o.status },
    after: { status: 'submitted', submittedAt: at.toISOString(), channel: input.channel, reference: input.reference ?? null, late },
  });
  return upd;
}

// T-205: senza nessuno ammesso a decidere l'esclusione decade (termini in ore: subito); la comunicazione resta dovuta
registerLapse('obligation_exclusion', { hours: true }, async (ctx, task) => {
  const oid = (task.resolvesCondition ?? '').replace('obligation:', '');
  const o = await getObligation(ctx.db, ctx.tenantId, oid, true);
  if (o.pendingTaskId === task.id) {
    await ctx.db
      .update(notificationObligations)
      .set({ pendingTaskId: null, proposedBy: null, notRequiredRationale: null, updatedAt: now() })
      .where(and(eq(notificationObligations.tenantId, ctx.tenantId), eq(notificationObligations.id, o.id)));
  }
  return { entityType: 'notification_obligation', entityId: o.id, meanwhile: `${REGIME_LABELS[o.regime]} resta dovuta: il termine corre e va inviata.` };
});

registerStandaloneHandler('obligation_exclusion', async (ctx, task, input: DecisionInput) => {
  const oid = (task.resolvesCondition ?? '').replace('obligation:', '');
  const o = await getObligation(ctx.db, ctx.tenantId, oid, true);
  if (o.pendingTaskId !== task.id) throw conflict('OBLIGATION_STATE_CHANGED', 'L’esclusione non è più in attesa');
  if (input.action === 'approve') {
    const why = await partyReasonOf(ctx.db, ctx.tenantId, partiesOf([o.proposedBy, 'ha proposto l’esclusione']), ctx.actor!.userId, task.id);
    if (why) throw new AppError(403, 'SEGREGATION_OF_DUTIES', `Chi ha proposto l’esclusione (o è legato a lui per origine) non può approvarla: ${why}`, { rule: 'SoD-ORI-1', partyReason: why });
    // T-116: escludere una comunicazione riduce la tutela: non a presidio spento
    if (!(await activeModules(ctx.db, ctx.tenantId)).has('incidents')) {
      throw conflict('MODULE_INACTIVE', 'Il presidio «Incidenti» è spento: l’esclusione di una comunicazione non si può approvare finché non viene riattivato', { module: 'incidents' });
    }
    // la comunicazione deve essere ancora da valutare o da inviare (non già inviata nel frattempo)
    if (!['to_assess', 'due'].includes(o.status)) throw conflict('OBLIGATION_STATE_CHANGED', 'La comunicazione è cambiata dopo la proposta: l’esclusione non vale più');
    await ctx.db
      .update(notificationObligations)
      .set({ status: 'not_required', assessment: 'not_required', approvedBy: ctx.actor!.userId, pendingTaskId: null, updatedAt: now() })
      .where(and(eq(notificationObligations.tenantId, ctx.tenantId), eq(notificationObligations.id, o.id)));
  } else {
    await ctx.db
      .update(notificationObligations)
      .set({ pendingTaskId: null, proposedBy: null, notRequiredRationale: null, updatedAt: now() })
      .where(and(eq(notificationObligations.tenantId, ctx.tenantId), eq(notificationObligations.id, o.id)));
  }
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: input.action === 'approve' ? 'obligation.excluded' : 'obligation.exclusion_rejected',
    entityType: 'notification_obligation',
    entityId: o.id,
    systemId: o.systemId,
    summary: `${REGIME_LABELS[o.regime]}: ${input.action === 'approve' ? 'confermata «non dovuta» da una seconda persona' : 'esclusione respinta, resta da valutare'}`,
    rationale: input.rationale,
    before: { status: o.status },
    after: { status: input.action === 'approve' ? 'not_required' : o.status },
  });
});
