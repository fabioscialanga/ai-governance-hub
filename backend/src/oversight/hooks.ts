/**
 * Sorveglianza umana: agganci al motore delle attività (S.5) e alla visibilità delle attività (T-107).
 * - `POST /tasks/:id/complete` sui passi: presidio attivo, passo corrente, gate del passo (409 GATE_NOT_SATISFIED),
 *   poi apertura del passo successivo;
 * - `POST /tasks/:id/decision` sull'approvazione: SoD-OVS-2 (403 con la regola) e A/D solo al CAIO prima del gate;
 *   nessuna attività «condizione» generica (le condizioni «in parte» diventano azioni del registro).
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
import { conflict } from '../errors.js';
import { assertOversightActive, canSeePoint, loadPoint, loadStates, loadSystem } from './data.js';
import { afterStepComplete, approvalDecided, approvalPrecheck, assertCurrentStep } from './service.js';
import { SETUP_CATEGORIES } from './rules.js';

async function gateOrThrow(ctx: EngineCtx, task: TaskRow) {
  const g = await evaluateTaskGate(ctx.db, ctx.tenantId, task, ctx.actor?.userId ?? null);
  const unmet = g.conditions.filter((c) => !c.satisfied);
  if (unmet.length) throw unmetError(unmet);
}

for (const category of SETUP_CATEGORIES.filter((c) => c !== 'oversight_approval')) {
  registerCompletionHooks(category, {
    before: async (ctx, task) => {
      await assertOversightActive(ctx.db, ctx.tenantId);
      await assertCurrentStep(ctx, task);
      await gateOrThrow(ctx, task);
    },
    after: afterStepComplete,
  });
}
registerCompletionHooks('oversight_alarm', {
  before: async (ctx) => assertOversightActive(ctx.db, ctx.tenantId),
  after: afterStepComplete,
});
registerCompletionHooks('oversight_metrics', {
  before: async () => {
    throw conflict('COMPLETE_FROM_OBJECT', 'Questa attività si chiude da sola quando carichi i dati del periodo');
  },
});

registerDecisionPrecheck('oversight_approval', async (ctx, task, input) => {
  await assertOversightActive(ctx.db, ctx.tenantId);
  await approvalPrecheck(ctx, task, input.action);
});
registerStandaloneDecisionOptions('oversight_approval', { conditionsAsTasks: false, waivedAsTasks: false });
registerStandaloneHandler('oversight_approval', async (ctx, task, input) => approvalDecided(ctx, task, input));

/** Attività di un punto: oltre ad assegnatario, richiedente e chi l'ha chiusa, chi vede il punto (S.2). */
registerTaskVisibility({ subjectType: 'decision_point' }, async (db: Executor, p: Principal, task: TaskRow) => {
  if (!task.subjectId || p.role === 'board' || p.role === 'procurement') return false;
  const point = await loadPoint(db, p.tenantId, task.subjectId);
  if (!point) return false;
  const system = await loadSystem(db, p.tenantId, point.systemId);
  const state = (await loadStates(db, p.tenantId, [point])).get(point.id)!;
  return canSeePoint(p, system?.ownerId ?? null, state);
});

export const OVERSIGHT_HOOKS_READY = true;
