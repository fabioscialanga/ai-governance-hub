/**
 * Condizioni dei passi del presidio «Verifiche indipendenti» (audit-0.2.0). Un solo tipo, `assurance_check`, con
 * `params.step` (passo o categoria del piano) e `params.check` (la condizione). Valutano solo dati salvati sul server.
 * Solo import di tipo da gates.ts.
 */
import type { Cache, Evaluator } from '../gates.js';
import { loadWorld, planConditions, stepConditions, type World } from '../../assurance/model.js';

const assuranceCheck: Evaluator = async (spec, ctx, cache) => {
  const c = cache as Cache & { auWorld?: World };
  c.auWorld ??= await loadWorld(ctx.db, ctx.tenantId);
  const w = c.auWorld;
  const id = ctx.subject?.id ? String(ctx.subject.id) : null;
  const step = String(spec.params?.step ?? '');
  const key = String(spec.params?.check ?? spec.key);
  let list: { key: string; satisfied: boolean; detail: string | null }[] = [];
  if (step === 'audit_plan' || step === 'audit_plan_approval') {
    const p = w.plans.find((x) => x.id === id);
    if (!p) return { satisfied: false, detail: 'Piano non trovato', evidenceId: null };
    list = planConditions(w, p, step);
  } else {
    const e = w.engagements.find((x) => x.id === id);
    if (!e) return { satisfied: false, detail: 'Verifica non trovata', evidenceId: null };
    list = stepConditions(w, e, step);
  }
  const r = list.find((x) => x.key === key);
  if (!r) return { satisfied: true, notRequired: true, detail: 'Non richiesta in questo caso', evidenceId: null };
  return { satisfied: r.satisfied, detail: r.detail, evidenceId: null };
};

export const ASSURANCE_CONDITIONS: Record<string, Evaluator> = { assurance_check: assuranceCheck };
