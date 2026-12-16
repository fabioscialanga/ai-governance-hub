/**
 * Verifiche indipendenti: agganci al motore delle attività, alla visibilità delle attività e alla vista delle azioni.
 * - `POST /tasks/:id/complete` su `audit_plan` e sui passi: presidio attivo, passo corrente, gate (409
 *   GATE_NOT_SATISFIED), poi la proposta al vertice o il passo successivo; le attività che si chiudono dall'oggetto
 *   rispondono 409 COMPLETE_FROM_OBJECT;
 * - `POST /tasks/:id/decision` sull'approvazione del piano: SoD-AUD-2 (403 con la regola) prima del gate.
 */
import type { Principal } from '../auth/types.js';
import type { Executor } from '../db/client.js';
import {
  evaluateTaskGate,
  registerCompletionHooks,
  registerDecisionPrecheck,
  registerStandaloneDecisionOptions,
  registerStandaloneHandler,
  unmetError,
  type EngineCtx,
  type TaskRow,
} from '../workflow/engine.js';
import { registerTaskVisibility } from '../workflow/task-visibility.js';
import { registerActionViewHook } from '../actions/view.js';
import { and, eq } from 'drizzle-orm';
import { tasks } from '../db/schema.js';
import { conflict, validationError } from '../errors.js';
import { assertAssuranceActive, canSeeEngagement, canSeeFinding, engagementAccess, engagementOf, isEarlyVerification, loadWorld } from './model.js';
import { afterStepComplete, assertCurrentStep, assertPlanApprover, planApprovalDecided, planApprovalPrecheck, planProposed } from './service.js';
import { findingNextStep } from './view.js';

async function gateOrThrow(ctx: EngineCtx, task: TaskRow) {
  const g = await evaluateTaskGate(ctx.db, ctx.tenantId, task, ctx.actor?.userId ?? null);
  const unmet = g.conditions.filter((c) => !c.satisfied);
  if (unmet.length) throw unmetError(unmet);
}

for (const step of ['independence', 'criteria', 'fieldwork', 'follow_up']) {
  registerCompletionHooks(`audit_step_${step}`, {
    before: async (ctx, task) => {
      await assertAssuranceActive(ctx.db, ctx.tenantId);
      await assertCurrentStep(ctx, task);
      await gateOrThrow(ctx, task);
    },
    after: afterStepComplete,
  });
}
registerCompletionHooks('audit_plan', {
  before: async (ctx, task) => {
    await assertAssuranceActive(ctx.db, ctx.tenantId);
    await assertPlanApprover(ctx, task);
    await gateOrThrow(ctx, task);
  },
  after: planProposed,
});
const FROM_OBJECT: Record<string, string> = {
  audit_step_reporting: 'Questa attività si chiude emettendo il rapporto dalla pagina della verifica',
  audit_evidence_request: 'Questa attività si chiude caricando i documenti chiesti nella pagina della verifica',
  audit_finding_decision: 'Questa attività si chiude decidendo sul rilievo',
  audit_pertinence_review: 'Questa attività si chiude valutando la non pertinenza nella pagina del rilievo',
  audit_independence_assessment: 'Questa attività si chiude valutando i legami dichiarati nella pagina della verifica (ammetti con salvaguardie o escludi)',
  audit_involvement_confirmation: 'Questa attività si chiude confermando o respingendo il coinvolgimento nel registro dei coinvolgimenti',
  audit_risk_acceptance: 'Questa attività si chiude decidendo sul rilievo (accettazione del rischio, azione o non pertinenza)',
};
for (const [category, message] of Object.entries(FROM_OBJECT)) {
  registerCompletionHooks(category, {
    before: async () => {
      throw conflict('COMPLETE_FROM_OBJECT', message);
    },
  });
}
export const ASSURANCE_CLOSED_BY_OBJECT = FROM_OBJECT;
// residuo T-186: la presa in carico di un rilievo ricorrente si chiude con una motivazione (resta nella storia)
registerCompletionHooks('audit_recurrence_escalation', {
  before: async (ctx, task) => {
    await assertAssuranceActive(ctx.db, ctx.tenantId);
    void task;
  },
  after: async (ctx, task) => {
    const [t] = await ctx.db.select({ r: tasks.outcomeRationale }).from(tasks).where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, task.id)));
    if ((t?.r ?? '').trim().length < 20) throw validationError('Scrivi che cosa decidi sul rilievo ricorrente (almeno 20 caratteri)', { field: 'rationale' });
  },
});

registerDecisionPrecheck('audit_plan_approval', async (ctx, task) => {
  await assertAssuranceActive(ctx.db, ctx.tenantId);
  await planApprovalPrecheck(ctx, task);
});
registerStandaloneDecisionOptions('audit_plan_approval', { conditionsAsTasks: false, waivedAsTasks: false });
registerStandaloneHandler('audit_plan_approval', async (ctx, task, input) => planApprovalDecided(ctx, task, input));

/* Visibilità delle attività del presidio (T-107): oltre ad assegnatario, richiedente e chi l'ha chiusa. */
const PLAN_READERS = ['caio', 'compliance', 'security', 'auditor', 'board'];
registerTaskVisibility({ subjectType: 'audit_plan' }, async (_db: Executor, p: Principal) => PLAN_READERS.includes(p.role));
registerTaskVisibility({ subjectType: 'audit_engagement' }, async (db: Executor, p: Principal, task: TaskRow) => {
  if (!task.subjectId || p.role === 'board') return false;
  const w = await loadWorld(db, p.tenantId);
  const e = w.engagements.find((x) => x.id === task.subjectId);
  if (!e) return false;
  // audit-0.7.0 (osservazione): chi ha la vista minima (invitato, chi ha solo un'attività) legge solo le proprie
  // attività della verifica, non il passo (che mostra la squadra)
  const access = engagementAccess(w, p, e);
  return access === 'full' || (access === 'minimal' && (task.assigneeId === p.userId || task.requestedBy === p.userId));
});
registerTaskVisibility({ subjectType: 'audit_finding' }, async (db: Executor, p: Principal, task: TaskRow) => {
  if (!task.subjectId || p.role === 'board') return false;
  const w = await loadWorld(db, p.tenantId);
  const f = w.findings.find((x) => x.id === task.subjectId);
  return !!f && canSeeFinding(w, p, f);
});

/* Vista delle azioni (V.7–V.8): rilievo e verifica collegati, prossimo passo che rimanda al presidio. */
registerActionViewHook(async (db, p, a) => {
  const early = isEarlyVerification(a);
  if (a.originType !== 'audit_finding' && !early) return null;
  const { activeModules } = await import('../domain/modules.js');
  if (!(await activeModules(db, p.tenantId)).has('assurance')) return null;
  const w = await loadWorld(db, p.tenantId);
  if (a.originType === 'audit_finding') {
    const f = w.findings.find((x) => x.id === a.id);
    if (!f) return null;
    const fields = { auditFindingId: f.id, auditEngagementId: f.engagementId };
    if (!['awaiting_decision', 'not_pertinent'].includes(a.status)) return { fields };
    const ns = findingNextStep(w, p, f);
    return { fields, nextStep: { heading: ns.heading, sentence: ns.sentence, primaryAction: ns.primaryAction ? { kind: 'open_finding', label: ns.primaryAction.label, taskId: null } : null } };
  }
  const e = w.engagements.find((x) => x.originRef === a.id && x.status !== 'cancelled');
  if (!e) return null;
  const fields = { auditEngagementId: e.id };
  if (a.status === 'open' && a.ownerId === p.userId) {
    return {
      fields,
      nextStep: {
        heading: 'Questa verifica si svolge in «Verifiche indipendenti»',
        sentence: `È una verifica indipendente: quando emetti il rapporto l’azione risulta eseguita, con il rapporto come prova.`,
        primaryAction: { kind: 'open_engagement', label: 'Apri la verifica', taskId: null },
      },
    };
  }
  return { fields };
});

export const ASSURANCE_HOOKS_READY = true;
export { engagementOf };
