/**
 * Client di «Iniziative e valore» (costi e benefici): bozza di contratto ini-0.1.0, docs/contratto-api-iniziative.md.
 * I nomi delle rotte e dei campi stanno solo qui: quando arriva il server si cambia questo file.
 * Permessi, frasi e prossimo passo li calcola il server; qui si leggono in modo difensivo (campo mancante = «no»).
 * Le chiamate partono solo se il server dichiara la funzione `initiatives` nel presidio `value` (vedi ModuleGate).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client';
import { enc, useInvalidateAll, useKey } from './hooks';
import { asArray, at, bool, isObj, num, str } from './normalize';
import { t, tp } from '../i18n';

export const VALUE_MODULE = 'value';
export const INITIATIVES_FEATURE = 'initiatives';

/** Le otto voci di costo, sempre tutte (contratto §6.3). */
export const COST_CATEGORIES = ['compute', 'licences_services', 'data', 'people_consulting', 'integration', 'operations', 'decommissioning', 'compliance'] as const;
export type CostCategory = (typeof COST_CATEGORIES)[number];
export const COST_LABEL: Record<CostCategory, string> = {
  compute: t('Calcolo e infrastruttura'),
  licences_services: t('Licenze e servizi'),
  data: t('Dati'),
  people_consulting: t('Persone e consulenze'),
  integration: t('Integrazione con i sistemi esistenti'),
  operations: t('Gestione nel tempo'),
  decommissioning: t('Uscita (spegnimento o cambio di fornitore)'),
  compliance: t('Adempimenti e controlli'),
};

/* ---------- Tipi ---------- */

export interface Person { name: string; roleLabel: string }
export interface IniTodo { kind: string; initiativeId: string; heading: string; sentence: string; why: string; actionLabel: string; dueDate: string | null }
export interface InitiativeRow {
  id: string;
  code: string;
  title: string;
  status: string;
  statusLabel: string;
  sentence: string;
  systems: { id: string; name: string }[];
  benefit: { metric: string; baseline: number | null; target: number | null; lastEffect: number | null; unit: string; provenanceLabel: string | null } | null;
  costs: { plannedHorizonEur: number | null; actualToDateEur: number | null } | null;
  signals: string[];
  whatHappensNext: string;
  myTurn: boolean;
  waitingFor: Person | null;
}
export interface InitiativesOverview {
  headline: string;
  nextAction: { label: string; href: string } | null;
  todo: IniTodo[];
  items: InitiativeRow[];
  numbers: {
    benefitsOnTarget: { numerator: number; denominator: number; note: string | null } | null;
    costVsPlanned: { actualEur: number; plannedEur: number; pct: number | null; period: string | null } | null;
    awaitingDecision: number;
  };
  capacityCost: { year: number; amountEur: number; note: string | null } | null;
  canPropose: boolean;
  visibility: 'full' | 'own' | 'summary';
}
export interface Suggestion {
  source: { type: string; id: string; label: string };
  prefill: { title: string; objectiveText: string | null; processName: string; systemIds: string[]; origin: string };
  hints: { category: string; text: string }[];
  workplaceNotice: string | null;
}
export interface Check { key: string; label: string; satisfied: boolean; detail: string | null }
export interface Measurement { period: string; measuredOn: string | null; observedValue: number; comparisonValue: number; attributableEffect: number; pctOfTarget: number | null; provenanceLabel: string }
export interface BenefitView {
  id: string;
  family: string;
  metric: string;
  unit: string;
  definition: string;
  direction: 'decrease' | 'increase';
  targetValue: number | null;
  comparisonMethod: string;
  comparisonNote: string | null;
  firstMeasureOn: string | null;
  measuredOnStaff: boolean;
  realisingDecision: string | null;
  baselineValue: number | null;
  baselinePeriod: string | null;
  baselineSource: string | null;
  baselineRecordedBy: string | null;
  isPrimary: boolean;
  isEstimate: boolean;
  status: string;
  measurements: Measurement[];
}
export interface CostLine { category: CostCategory; label: string; plannedEur: number | null; actualEur: number | null; zeroReason: string | null }
export interface InitiativeDetail {
  id: string;
  code: string;
  title: string;
  status: string;
  statusLabel: string;
  sentence: string;
  objectiveText: string;
  withoutAi: string | null;
  processName: string;
  systems: { id: string; name: string }[];
  horizonYears: number | null;
  proposedBy: Person | null;
  decider: Person | null;
  deferCount: number;
  deferNote: string | null;
  frozenAt: string | null;
  packageHash: string | null;
  costs: CostLine[] | null;
  benefits: BenefitView[];
  checks: Check[];
  nextStep: { heading: string; sentence: string; primaryAction: { kind: string; label: string } | null; waitingFor: Person | null };
  whatHappensNext: string;
  history: { at: string; text: string }[];
  version: number;
  permissions: {
    canEdit: boolean;
    canSubmit: boolean;
    canRecordBaseline: Record<string, boolean>;
    canRecordMeasure: Record<string, boolean>;
    canDecide: boolean;
    canReview: boolean;
  };
}

/* ---------- Lettura difensiva ---------- */

const s = (o: unknown, k: string) => str(o, k) ?? '';
const person = (o: unknown): Person | null => (isObj(o) && str(o, 'name') ? { name: s(o, 'name'), roleLabel: s(o, 'roleLabel') } : null);
const systems = (o: unknown) => asArray(o, 'systems').filter(isObj).map((x) => ({ id: s(x, 'id'), name: str(x, 'shortName') ?? s(x, 'name') }));
const flags = (o: unknown): Record<string, boolean> => {
  const out: Record<string, boolean> = {};
  if (isObj(o)) for (const [k, v] of Object.entries(o)) out[k] = v === true;
  return out;
};

export function normalizeOverview(r: unknown): InitiativesOverview {
  const st = at(r, 'status');
  const na = at(st, 'nextAction');
  const n = at(r, 'numbers');
  const bot = at(n, 'benefitsOnTarget');
  const cvp = at(n, 'costVsPlanned');
  const cap = at(r, 'capacityCost');
  const vis = str(r, 'visibility');
  return {
    headline: s(st, 'headline'),
    nextAction: isObj(na) && str(na, 'href')?.startsWith('/') ? { label: s(na, 'label'), href: s(na, 'href') } : null,
    todo: asArray(r, 'todo').filter(isObj).map((td) => ({
      kind: s(td, 'kind'), initiativeId: s(td, 'initiativeId'), heading: s(td, 'heading'), sentence: s(td, 'sentence'), why: s(td, 'why'), actionLabel: str(td, 'actionLabel') ?? t('Apri'), dueDate: str(t, 'dueDate'),
    })),
    items: asArray(r, 'items').filter(isObj).map((x) => {
      const b = at(x, 'benefitSummary');
      const c = at(x, 'costs');
      return {
        id: s(x, 'id'), code: s(x, 'code'), title: s(x, 'title'), status: s(x, 'status'), statusLabel: s(x, 'statusLabel'), sentence: s(x, 'sentence'),
        systems: systems(x),
        benefit: isObj(b) ? { metric: s(b, 'metric'), baseline: num(b, 'baseline'), target: num(b, 'target'), lastEffect: num(b, 'lastEffect'), unit: s(b, 'unit'), provenanceLabel: str(b, 'provenanceLabel') } : null,
        costs: isObj(c) ? { plannedHorizonEur: num(c, 'plannedHorizonEur'), actualToDateEur: num(c, 'actualToDateEur') } : null,
        signals: asArray(x, 'signals').filter((v): v is string => typeof v === 'string'),
        whatHappensNext: s(x, 'whatHappensNext'),
        myTurn: bool(x, 'myTurn') === true,
        waitingFor: person(at(x, 'waitingFor')),
      };
    }),
    numbers: {
      benefitsOnTarget: isObj(bot) ? { numerator: num(bot, 'numerator') ?? 0, denominator: num(bot, 'denominator') ?? 0, note: str(bot, 'note') } : null,
      costVsPlanned: isObj(cvp) ? { actualEur: num(cvp, 'actualEur') ?? 0, plannedEur: num(cvp, 'plannedEur') ?? 0, pct: num(cvp, 'pct'), period: str(cvp, 'period') } : null,
      awaitingDecision: num(n, 'awaitingDecision') ?? 0,
    },
    capacityCost: isObj(cap) && num(cap, 'amountEur') !== null ? { year: num(cap, 'year') ?? 0, amountEur: num(cap, 'amountEur')!, note: str(cap, 'note') } : null,
    canPropose: bool(r, 'permissions.canPropose') === true,
    visibility: vis === 'full' || vis === 'summary' ? vis : 'own',
  };
}

export function normalizeSuggestions(r: unknown): Suggestion[] {
  return asArray(r).filter(isObj).map((x) => {
    const src = at(x, 'source');
    const p = at(x, 'prefill');
    return {
      source: { type: s(src, 'type'), id: s(src, 'id'), label: s(src, 'label') },
      prefill: {
        title: s(p, 'title'), objectiveText: str(p, 'objectiveText'), processName: s(p, 'processName'),
        systemIds: asArray(p, 'systemIds').filter((v): v is string => typeof v === 'string'), origin: str(p, 'origin') ?? 'planned',
      },
      hints: asArray(x, 'hints').filter(isObj).map((h) => ({ category: s(h, 'category'), text: s(h, 'text') })),
      workplaceNotice: str(x, 'workplaceNotice'),
    };
  });
}

/**
 * Scheda di un'iniziativa. M19: allineata al server vero (ini-0.1.1), che dove differisce dal mock vince:
 * `proposedByName` (non `proposedBy`), `waitingFor` in cima, `benefits[].baseline` come oggetto
 * `{ value, period, periodLabel, source, recordedByName }`, `history[]` dal registro (`occurredAt`, `presentation`),
 * niente `sentence`/`decider`/`deferNote` (si usano `nextStep.heading`, `waitingFor`, `deferCount`).
 * I nomi di prima restano letti per primi, così il mock e i dati già salvati continuano a funzionare.
 */
export function normalizeDetail(r: unknown): InitiativeDetail {
  const ns = at(r, 'nextStep');
  const waiting = person(at(ns, 'waitingFor')) ?? person(at(r, 'waitingFor'));
  const deferCount = num(r, 'deferCount') ?? 0;
  const pa = at(ns, 'primaryAction');
  const p = at(r, 'permissions');
  const costRows = at(r, 'costs.byCategory');
  return {
    id: s(r, 'id'), code: s(r, 'code'), title: s(r, 'title'), status: s(r, 'status'), statusLabel: s(r, 'statusLabel'), sentence: s(r, 'sentence'),
    objectiveText: s(r, 'objectiveText'), withoutAi: str(r, 'withoutAi'), processName: s(r, 'processName'), systems: systems(r),
    horizonYears: num(r, 'horizonYears'),
    proposedBy: person(at(r, 'proposedBy')) ?? (str(r, 'proposedByName') ? { name: s(r, 'proposedByName'), roleLabel: '' } : null),
    decider: person(at(r, 'decider')) ?? (s(r, 'status') === 'awaiting_decision' ? waiting : null),
    deferCount,
    deferNote: str(r, 'deferNote') ?? (deferCount > 0 ? tp('Rinviata una volta.|Rinviata {count} volte.', deferCount) : null),
    frozenAt: str(r, 'package.frozenAt'),
    packageHash: str(r, 'package.hash'),
    costs: Array.isArray(costRows)
      ? costRows.filter(isObj).filter((c) => (COST_CATEGORIES as readonly string[]).includes(s(c, 'category'))).map((c) => ({
          category: s(c, 'category') as CostCategory, label: str(c, 'label') ?? COST_LABEL[s(c, 'category') as CostCategory], plannedEur: num(c, 'plannedEur'), actualEur: num(c, 'actualEur'), zeroReason: str(c, 'zeroReason'),
        }))
      : null,
    benefits: asArray(r, 'benefits').filter(isObj).map((b) => ({
      id: s(b, 'id'), family: s(b, 'family'), metric: s(b, 'metric'), unit: s(b, 'unit'), definition: s(b, 'definition'),
      direction: str(b, 'direction') === 'increase' ? 'increase' : 'decrease', targetValue: num(b, 'targetValue'), comparisonMethod: s(b, 'comparisonMethod'), comparisonNote: str(b, 'comparisonNote'),
      firstMeasureOn: str(b, 'firstMeasureOn'), measuredOnStaff: bool(b, 'measuredOnStaff') === true, realisingDecision: str(b, 'realisingDecision'),
      baselineValue: num(b, 'baselineValue') ?? num(b, 'baseline.value'), baselinePeriod: str(b, 'baselinePeriod') ?? str(b, 'baseline.periodLabel') ?? str(b, 'baseline.period'),
      baselineSource: str(b, 'baselineSource') ?? str(b, 'baseline.source'), baselineRecordedBy: str(b, 'baselineRecordedByName') ?? str(b, 'baseline.recordedByName'),
      isPrimary: bool(b, 'isPrimary') === true, isEstimate: str(b, 'comparisonMethod') === 'expert_estimate', status: s(b, 'status'),
      measurements: asArray(b, 'measurements').filter(isObj).map((m) => ({
        period: s(m, 'period'), measuredOn: str(m, 'measuredOn'), observedValue: num(m, 'observedValue') ?? 0, comparisonValue: num(m, 'comparisonValue') ?? 0,
        attributableEffect: num(m, 'attributableEffect') ?? 0, pctOfTarget: num(m, 'pctOfTarget'), provenanceLabel: str(m, 'provenanceLabel') ?? t('fatto'),
      })),
    })),
    checks: asArray(r, 'checks').filter(isObj).map((c) => ({ key: s(c, 'key'), label: s(c, 'label'), satisfied: bool(c, 'satisfied') === true, detail: str(c, 'detail') })),
    nextStep: {
      heading: s(ns, 'heading'), sentence: s(ns, 'sentence'),
      primaryAction: isObj(pa) && str(pa, 'kind') ? { kind: s(pa, 'kind'), label: s(pa, 'label') } : null,
      waitingFor: waiting,
    },
    whatHappensNext: s(r, 'whatHappensNext'),
    history: asArray(r, 'history').filter(isObj).map((h) => ({ at: str(h, 'at') ?? s(h, 'occurredAt'), text: str(h, 'presentation') ?? str(h, 'summary') ?? '' })).filter((h) => h.text),
    version: num(r, 'version') ?? 0,
    permissions: {
      canEdit: bool(p, 'canEdit') === true,
      canSubmit: bool(p, 'canSubmit') === true,
      canRecordBaseline: flags(at(p, 'canRecordBaseline')),
      canRecordMeasure: flags(at(p, 'canRecordMeasure')),
      canDecide: bool(p, 'canDecide') === true,
      canReview: bool(p, 'canReview') === true,
    },
  };
}

/* ---------- Letture ---------- */

export function useInitiatives() {
  const { key, enabled } = useKey('initiatives');
  return useQuery({ queryKey: key, enabled, queryFn: async ({ signal }) => normalizeOverview(await apiRequest<unknown>('/initiatives', { signal })) });
}
export function useSuggestions(allowed: boolean) {
  const { key, enabled } = useKey('initiatives', 'suggestions');
  return useQuery({ queryKey: key, enabled: enabled && allowed, queryFn: async ({ signal }) => normalizeSuggestions(await apiRequest<unknown>('/initiatives/suggestions', { signal })) });
}
export function useInitiative(id: string | undefined) {
  const { key, enabled } = useKey('initiatives', 'one', id);
  return useQuery({ queryKey: key, enabled: enabled && !!id, queryFn: async ({ signal }) => normalizeDetail(await apiRequest<unknown>(`/initiatives/${enc(id)}`, { signal })) });
}

/* ---------- Scritture ---------- */

function useWrite<TVars, TOut = unknown>(fn: (v: TVars) => Promise<TOut>) {
  const qc = useQueryClient();
  const all = useInvalidateAll();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      for (const k of ['initiatives', 'notifications']) void qc.invalidateQueries({ queryKey: [k] });
      all();
    },
    // 409 (stato cambiato, già deciso): si rilegge, così la pagina mostra lo stato vero
    onError: () => void qc.invalidateQueries({ queryKey: ['initiatives'] }),
  });
}

export interface ProposeInput { title: string; objectiveText: string; processName: string; origin: string; systemIds: string[]; fromSuggestion?: { type: string; id: string } }
export function usePropose() {
  return useWrite(async (v: ProposeInput) => normalizeDetail(await apiRequest<unknown>('/initiatives', { method: 'POST', body: v })));
}
export function usePatchInitiative(id: string) {
  return useWrite((v: { withoutAi?: string; objectiveText?: string; version: number }) => apiRequest<unknown>(`/initiatives/${enc(id)}`, { method: 'PATCH', body: v }));
}
export interface PlannedCostInput { category: CostCategory; nature: 'one_off' | 'recurring'; amountEur: number; period: string }
export function useAddPlannedCost(id: string) {
  return useWrite((v: PlannedCostInput) =>
    apiRequest<unknown>(`/initiatives/${enc(id)}/costs`, { method: 'POST', body: { ...v, kind: 'planned', isEstimate: true, afterRetirement: false, source: 'estimate' } }),
  );
}
export function useZeroReason(id: string) {
  return useWrite((v: { category: CostCategory; reason: string }) => apiRequest<unknown>(`/initiatives/${enc(id)}/zero-reasons/${enc(v.category)}`, { method: 'PUT', body: { reason: v.reason } }));
}
export interface BenefitInput {
  family: 'operational' | 'economic' | 'qualitative';
  metric: string;
  unit: string;
  definition: string;
  direction: 'decrease' | 'increase';
  targetValue: number;
  comparisonMethod: 'control_group' | 'adjusted_periods' | 'expert_estimate';
  comparisonNote?: string;
  firstMeasureOn: string;
  measuredOnStaff: boolean;
  realisingDecision?: string;
  isPrimary: boolean;
}
export function useAddBenefit(id: string) {
  return useWrite((v: BenefitInput) => apiRequest<unknown>(`/initiatives/${enc(id)}/benefits`, { method: 'POST', body: v }));
}
export function useRecordBaseline(id: string) {
  return useWrite((v: { benefitId: string; value: number; period: string; source: string }) =>
    apiRequest<unknown>(`/initiatives/${enc(id)}/benefits/${enc(v.benefitId)}/baseline`, { method: 'POST', body: { value: v.value, period: v.period, source: v.source } }),
  );
}
export function useSubmitInitiative(id: string) {
  return useWrite((v: { version: number }) => apiRequest<unknown>(`/initiatives/${enc(id)}/submit`, { method: 'POST', body: v }));
}
export interface DecisionInput { decision: 'approve' | 'defer' | 'reject'; rationale: string; missingElement?: string; deferUntil?: string }
export function useDecideInitiative(id: string) {
  return useWrite((v: DecisionInput) => apiRequest<unknown>(`/initiatives/${enc(id)}/decision`, { method: 'POST', body: v }));
}
export interface MeasureInput {
  benefitId: string;
  period: string;
  measuredOn: string;
  observedValue: number;
  comparisonValue: number;
  provenance: 'fact' | 'estimate';
  aggregation: 'organisation' | 'org_unit' | 'process';
  source: string;
}
export function useRecordMeasure(id: string) {
  return useWrite(({ benefitId, ...v }: MeasureInput) => apiRequest<unknown>(`/initiatives/${enc(id)}/benefits/${enc(benefitId)}/measurements`, { method: 'POST', body: v }));
}
export interface ReviewInput {
  prospectiveAnswer: 'yes' | 'yes_smaller' | 'no';
  outcome: 'continue' | 'correct' | 'downsize' | 'stop';
  rationale: string;
  whatChanges?: string;
  nextMeasureOn?: string;
  stopPlan?: { whatStops: string; systemsToConsiderRetiring: string[]; afterStopCostEur: number };
}
export function useReviewInitiative(id: string) {
  return useWrite((v: ReviewInput) => apiRequest<unknown>(`/initiatives/${enc(id)}/review`, { method: 'POST', body: v }));
}
