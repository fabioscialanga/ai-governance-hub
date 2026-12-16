/**
 * Client di «Confronto» (versione interna): contratto conf-0.1.0, docs/contratto-api-confronto.md (§15: server come costruito).
 * I nomi delle rotte e dei campi stanno solo qui. Frasi, gruppi (con la soglia di 3 impieghi e 2 responsabili, valori
 * nascosti dentro un gruppo) e permessi li calcola il server: la schermata li mostra.
 * Le chiamate partono solo se il server dichiara la funzione `internal_comparison` nel presidio `benchmark`.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client';
import { enc, useInvalidateAll, useKey } from './hooks';
import { asArray, at, bool, isObj, num, str } from './normalize';
import { t } from '../i18n';

export const COMPARISON_MODULE = 'benchmark';
export const COMPARISON_FEATURE = 'internal_comparison';

/** I cinque criteri ammessi (mai per persona: SoD-CON-2). */
export const GROUP_BY = ['category', 'risk_level', 'lifecycle', 'sourcing', 'area'] as const;
export type GroupBy = (typeof GROUP_BY)[number];
export const GROUP_BY_LABEL: Record<GroupBy, string> = {
  category: t('Categoria AI Act'),
  risk_level: t('Livello di rischio'),
  lifecycle: t('Fase'),
  sourcing: t('Fornitore interno o esterno'),
  area: t('Area'),
};

/** Abbassamento (o ritiro) proposto e in attesa: fino alla decisione vale il riferimento attivo. */
export interface Pending { id: string; action: 'set' | 'withdraw'; value: number | null; deciderName: string; dueDate: string | null; taskId: string | null; sentence: string }
export interface Reference { id: string; kind: 'internal_target' | 'external_cited'; kindLabel: string; value: number; sourceText: string | null; pending: Pending | null }
export interface Indicator {
  key: string;
  label: string;
  unit: string;
  rulesVersion: string | null;
  current: { period: string; value: number | null; numerator: number | null; denominator: number | null } | null;
  previous: { period: string; value: number | null; comparable: boolean; reason: string | null }[];
  reference: Reference | null;
  sentence: string;
}
export interface GroupRow { key: string; label: string; systems: number; values: Record<string, number | null>; merged: string[]; hiddenValues: string[]; hiddenText: string | null }
export interface HistoryRow {
  id: string; label: string; action: 'set' | 'withdraw'; kindLabel: string; value: number | null; previousValue: number | null; lowers: boolean;
  statusLabel: string; sourceText: string | null; rationale: string | null; proposedByName: string | null; decidedByName: string | null; decisionRationale: string | null; createdAt: string | null; decidedAt: string | null;
}
export interface ComparisonView {
  headline: string;
  actorText: string;
  /** `decide_reference` (con `referenceId`) o `set_reference`. */
  nextAction: { kind: string; label: string; referenceId: string | null } | null;
  boundary: string;
  notice: string | null;
  whyItMatters: string | null;
  period: string | null;
  indicators: Indicator[];
  groups: { groupBy: string; label: string; items: GroupRow[]; note: string | null } | null;
  groupOptions: { key: GroupBy; label: string }[];
  canSetReference: boolean;
  canDecide: boolean;
  /** Solo per l'auditor: proposte e decisioni con i nomi di chi propone e decide. */
  history: HistoryRow[] | null;
}

const s = (o: unknown, k: string) => str(o, k) ?? '';
const strings = (o: unknown, k: string) => asArray(o, k).filter((m): m is string => typeof m === 'string');

function pending(o: unknown): Pending | null {
  if (!isObj(o) || !str(o, 'id')) return null;
  return {
    id: s(o, 'id'), action: str(o, 'action') === 'withdraw' ? 'withdraw' : 'set', value: num(o, 'value'), deciderName: s(o, 'deciderName'),
    dueDate: str(o, 'dueDate'), taskId: str(o, 'taskId'), sentence: s(o, 'sentence'),
  };
}

function groupRow(i: unknown): GroupRow {
  const v = at(i, 'values');
  const values: Record<string, number | null> = {};
  if (isObj(v)) for (const k of Object.keys(v)) values[k] = num(v, k);
  return { key: s(i, 'key'), label: s(i, 'label'), systems: num(i, 'systems') ?? 0, values, merged: strings(i, 'merged'), hiddenValues: strings(i, 'hiddenValues'), hiddenText: str(i, 'hiddenText') };
}

export function normalizeComparison(r: unknown): ComparisonView {
  const indicators: Indicator[] = asArray(r, 'indicators').filter(isObj).map((x) => {
    const cur = at(x, 'current');
    const ref = at(x, 'reference');
    return {
      key: s(x, 'key'), label: s(x, 'label'), unit: str(x, 'unit') ?? '%', rulesVersion: str(x, 'rulesVersion'),
      current: isObj(cur) ? { period: s(cur, 'period'), value: num(cur, 'value'), numerator: num(cur, 'numerator'), denominator: num(cur, 'denominator') } : null,
      previous: asArray(x, 'previous').filter(isObj).map((p) => ({ period: s(p, 'period'), value: num(p, 'value'), comparable: bool(p, 'comparable') === true, reason: str(p, 'reason') })),
      reference: isObj(ref) && num(ref, 'value') !== null
        ? { id: s(ref, 'id'), kind: str(ref, 'kind') === 'external_cited' ? 'external_cited' : 'internal_target', kindLabel: s(ref, 'kindLabel'), value: num(ref, 'value')!, sourceText: str(ref, 'sourceText'), pending: pending(at(ref, 'pending')) }
        : null,
      sentence: s(x, 'sentence'),
    };
  });
  const g = at(r, 'groups');
  const st = at(r, 'status');
  const na = at(st, 'nextAction');
  const opts = asArray(r, 'groupOptions').filter(isObj).map((o) => ({ key: s(o, 'key') as GroupBy, label: s(o, 'label') })).filter((o) => (GROUP_BY as readonly string[]).includes(o.key));
  const hist = at(r, 'referenceHistory');
  return {
    headline: s(st, 'headline'),
    actorText: str(st, 'actorText') ?? t('Niente da fare: è una pagina da leggere'),
    nextAction: isObj(na) ? { kind: s(na, 'kind'), label: str(na, 'label') ?? (str(na, 'kind') === 'decide_reference' ? t('Decidi') : t('Imposta un obiettivo interno')), referenceId: str(na, 'referenceId') } : null,
    boundary: str(r, 'boundary') ?? t('Confronto interno: nessun dato esce dall’organizzazione e nessun dato di altre organizzazioni è usato.'),
    notice: str(r, 'notice'),
    whyItMatters: str(r, 'whyItMatters'),
    period: str(r, 'period'),
    indicators,
    groups: isObj(g) ? { groupBy: s(g, 'groupBy'), label: s(g, 'label'), note: str(g, 'note'), items: asArray(g, 'items').filter(isObj).map(groupRow) } : null,
    groupOptions: opts.length ? opts : GROUP_BY.map((k) => ({ key: k, label: GROUP_BY_LABEL[k] })),
    canSetReference: bool(r, 'permissions.canSetReference') === true,
    canDecide: bool(r, 'permissions.canDecide') === true,
    history: Array.isArray(hist)
      ? hist.filter(isObj).map((h) => ({
          id: s(h, 'id'), label: s(h, 'label'), action: str(h, 'action') === 'withdraw' ? 'withdraw' : 'set', kindLabel: s(h, 'kindLabel'), value: num(h, 'value'), previousValue: num(h, 'previousValue'),
          lowers: bool(h, 'lowers') === true, statusLabel: s(h, 'statusLabel'), sourceText: str(h, 'sourceText'), rationale: str(h, 'rationale'), proposedByName: str(h, 'proposedByName'),
          decidedByName: str(h, 'decidedByName'), decisionRationale: str(h, 'decisionRationale'), createdAt: str(h, 'createdAt'), decidedAt: str(h, 'decidedAt'),
        }))
      : null,
  };
}

/** Senza criterio il server non manda i gruppi: la pagina li chiede solo quando se ne sceglie uno. */
export function useComparison(groupBy: GroupBy | null) {
  const { key, enabled } = useKey('comparison', groupBy);
  return useQuery({
    queryKey: key,
    enabled,
    queryFn: async ({ signal }) => normalizeComparison(await apiRequest<unknown>('/comparison', { signal, query: groupBy ? { groupBy } : undefined })),
    placeholderData: (prev) => prev,
  });
}

export interface GroupDetail { label: string; groupLabel: string; systems: { id: string; name: string; code: string; lifecycleLabel: string }[]; note: string | null; merged: string[]; hiddenText: string | null }
export function useComparisonGroup(groupBy: GroupBy, key: string | null) {
  const q = useKey('comparison-group', groupBy, key);
  return useQuery({
    queryKey: q.key,
    enabled: q.enabled && !!key,
    queryFn: async ({ signal }): Promise<GroupDetail> => {
      const r = await apiRequest<unknown>(`/comparison/groups/${enc(groupBy)}/${enc(key)}`, { signal });
      return {
        label: s(r, 'label'), groupLabel: s(r, 'groupLabel'), note: str(r, 'note'), merged: strings(r, 'merged'), hiddenText: str(r, 'hiddenText'),
        systems: asArray(r, 'items').filter(isObj).map((i) => ({ id: s(i, 'systemId'), name: str(i, 'systemShortName') ?? s(i, 'systemName'), code: s(i, 'code'), lifecycleLabel: s(i, 'lifecycleLabel') })),
      };
    },
  });
}

function useWrite<TVars, TOut = unknown>(fn: (v: TVars) => Promise<TOut>) {
  const qc = useQueryClient();
  const all = useInvalidateAll();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      for (const k of ['comparison', 'notifications']) void qc.invalidateQueries({ queryKey: [k] });
      all();
    },
    onError: () => void qc.invalidateQueries({ queryKey: ['comparison'] }),
  });
}

export interface ReferenceInput { indicatorKey: string; kind: 'internal_target' | 'external_cited'; value: number; sourceText?: string; rationale: string }
export interface ReferenceResult { status: string; whatHappensNext: string | null; deciderName: string | null; meanwhile: string | null }
const refResult = (r: unknown): ReferenceResult => ({ status: str(r, 'status') ?? 'active', whatHappensNext: str(r, 'whatHappensNext'), deciderName: str(r, 'deciderName'), meanwhile: str(r, 'meanwhile') });

/** 201 `active` (subito) oppure 202 `awaiting_decision` (abbassamento: decide un'altra persona). */
export function useSetReference() {
  return useWrite(async (v: ReferenceInput) => refResult(await apiRequest<unknown>('/comparison/references', { method: 'POST', body: v })));
}
/** Ritirare un riferimento vale come un abbassamento (202). */
export function useWithdrawReference(id: string) {
  return useWrite(async (v: { rationale: string }) => refResult(await apiRequest<unknown>(`/comparison/references/${enc(id)}/withdraw`, { method: 'POST', body: v })));
}
export function useDecideReference(id: string) {
  return useWrite((v: { decision: 'approve' | 'reject'; rationale: string }) => apiRequest<unknown>(`/comparison/references/${enc(id)}/decision`, { method: 'POST', body: v }));
}
