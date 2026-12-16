/**
 * Condizioni dei passi del presidio «Sorveglianza umana» (sorv-0.2.0, S.5). Un solo tipo, `oversight_check`, con
 * `params.check` = la condizione. Valutano solo dati salvati sul server (punto, incarichi, valutazioni), mai
 * dichiarazioni del client. Solo import di tipo da gates.ts.
 */
import type { Cache, Evaluator, GateContext } from '../gates.js';
import { partiesOf, partyReasonOf } from '../../domain/policy.js';
import { loadPoint, loadStates } from '../../oversight/data.js';
import { assessedOk, categoryOk, reviewersOk, resultsOf, strict, tiersComplete, type PointState } from '../../oversight/rules.js';

const ok = (detail: string | null = null) => ({ satisfied: true, detail, evidenceId: null });
const ko = (detail: string | null = null) => ({ satisfied: false, detail, evidenceId: null });
const text = (v: unknown) => typeof v === 'string' && v.trim().length > 0;

async function stateOf(ctx: GateContext, cache: Cache): Promise<{ s: PointState; ownerId: string | null } | null> {
  const c = cache as Cache & { ovState?: { s: PointState; ownerId: string | null } | null };
  if (c.ovState !== undefined) return c.ovState;
  const id = ctx.subject?.id ? String(ctx.subject.id) : null;
  const p = id ? await loadPoint(ctx.db, ctx.tenantId, id) : null;
  c.ovState = p ? { s: (await loadStates(ctx.db, ctx.tenantId, [p])).get(p.id)!, ownerId: ctx.system?.ownerId ?? null } : null;
  return c.ovState;
}

const oversightCheck: Evaluator = async (spec, ctx, cache) => {
  const st = await stateOf(ctx, cache);
  if (!st) return ko('Punto decisionale non trovato');
  const { s, ownerId } = st;
  const p = s.point;
  const a = s.assessment;
  const results = resultsOf(a);
  switch (spec.params?.check) {
    case 'described':
      return text(p.whereFormed) && text(p.affects) && !!p.effectType && !!p.reversibility ? ok() : ko('Completa la descrizione della decisione');
    case 'category':
      return categoryOk(p) ? ok() : ko(p.category ? 'La categoria scelta va motivata (meno prudente della proposta: almeno 200 caratteri)' : 'Conferma la categoria proposta o scegline un’altra motivando');
    case 'model_consistent': {
      if (spec.params?.requireModel && !p.controlModel) return ko('Scegli come una persona controlla');
      return !strict(p.category) || p.controlModel === 'in_the_loop' ? ok() : ko('Per le categorie A e D ogni caso va esaminato prima dell’effetto');
    }
    case 'tiers':
      if (p.controlModel !== 'mixed') return { satisfied: true, notRequired: true, detail: 'Non richiesta in questo caso', evidenceId: null };
      return tiersComplete(p.tiers) ? ok() : ko('Completa soglia, campione e casi incerti');
    case 'holder':
      return p.suspensionHolderId && p.technicalDisableAvailable ? ok() : ko('Indica chi può sospendere e se lo stop tecnico è disponibile');
    case 'reviewers':
      return reviewersOk(p, s.assignments) ? ok() : ko(p.doubleValidation ? 'Servono un revisore e un secondo revisore diversi, con incarico attivo' : 'Serve almeno un revisore con incarico attivo');
    case 'assessed':
      // la verifica deve essere di questo giro del passo (dopo l'apertura dell'attività) e della versione corrente
      return a && a.pointVersion === p.version && a.assessedAt.getTime() >= ctx.since.getTime() && assessedOk(a) ? ok() : ko('Valuta le quattro condizioni, ciascuna con un riscontro');
    case 'segregation_assess':
      // T-174: nessun progettista della versione corrente (non solo l'ultimo che ha salvato)
      // giro 23 (T-229): con le origini (nei due versi) di responsabile e progettisti
      return !a || !(await partyReasonOf(ctx.db, ctx.tenantId, partiesOf([ownerId, 'è responsabile dell’impiego'], [p.designerId, 'ha progettato il controllo'], ...[...s.contributors.designers].map((u) => [u, 'ha progettato il controllo'] as const)), a.assessedBy))
        ? ok()
        : ko('Chi ha verificato ha progettato il controllo o è responsabile dell’impiego');
    case 'no_unsatisfied':
      return a && !results.includes('not_satisfied') ? ok() : ko(a ? 'Una o più condizioni non sono soddisfatte: non si può approvare' : 'Le quattro condizioni non sono state valutate');
    case 'min_time':
      return p.minReviewSeconds?.ordinary && text(p.minReviewSource) ? ok() : ko('Manca il tempo minimo d’esame con la fonte');
    case 'error_rate':
      return p.knownErrorRate !== null && text(p.knownErrorSource) ? ok() : ko('Manca il tasso di errore noto con la fonte');
    case 'no_partial':
      return !results.includes('partial') ? ok() : ko('Le condizioni «in parte» diventano azioni con responsabile e scadenza');
    case 'segregation_approve': {
      // T-174: tutti i progettisti e tutti i verificatori della versione corrente
      const excluded = partiesOf(...[ownerId, p.designerId, a?.assessedBy ?? null, ...s.contributors.designers, ...s.contributors.assessors].map((x) => [x, 'parte del controllo'] as const));
      return !ctx.actorId || !(await partyReasonOf(ctx.db, ctx.tenantId, excluded, ctx.actorId)) ? ok() : ko('Chi ha progettato o verificato il controllo, o è responsabile dell’impiego, non lo approva');
    }
    default:
      return ko('Condizione non riconosciuta');
  }
};

export const OVERSIGHT_CONDITIONS: Record<string, Evaluator> = { oversight_check: oversightCheck };
