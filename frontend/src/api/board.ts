/**
 * Client del presidio «Relazione al vertice» (bozza di contratto report-0.1.0, docs/contratto-api-report.md).
 * Numeri, sezioni, versioni e permessi li calcola il server: qui si normalizza in modo difensivo e si mostra.
 * Le chiamate partono solo se il server dichiara la funzione `board_reports` nel presidio (vedi ModuleGate).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiRequest } from './client';
import { enc, useInvalidateAll, useKey } from './hooks';
import { asArray, at, bool, isObj, num, str } from './normalize';
import { retireWords } from '../lib/glossary';
import { t, tc } from '../i18n';

/* ---------- Tipi ---------- */

export type Nature = 'fact' | 'estimate' | 'third_party' | 'opinion';
export const NATURES: { value: Nature; label: string }[] = [
  { value: 'fact', label: tc('fatto accertato', 'Fatto') },
  { value: 'estimate', label: t('Stima') },
  { value: 'third_party', label: t('Dichiarato da terzi') },
  { value: 'opinion', label: t('Opinione') },
];
export type ReportStatus = 'draft' | 'in_review' | 'issued' | 'approved';

export interface BoardAction {
  kind: string;
  label: string;
  reportId: string | null;
  actionId: string | null;
}
export interface BoardNextStep {
  heading: string;
  sentence: string;
  dueDate: string | null;
  primaryAction: BoardAction | null;
  /** report-0.2.x: `action` | `waiting` | `done` e che cosa succede dopo (frase del server) */
  tone: 'action' | 'waiting' | 'done' | null;
  whatHappensNext: string | null;
}
export interface ReportItem {
  key: string;
  text: string;
  numerator: number | null;
  denominator: number | null;
  value: number | null;
  unit: string | null;
  nature: string;
  natureLabel: string | null;
  source: string;
  asOf: string | null;
  /** R.13: booleano — `true` sulla cifra da mettere in sintesi; l'etichetta è il titolo della sezione */
  headline: boolean;
  /** solo se il server (o il mock di prima) manda un'etichetta al posto del booleano */
  headlineLabel: string | null;
  href: string | null;
}
export interface ReportSection {
  key: string;
  n: number;
  title: string;
  module: string | null;
  /** null = sezione che non dipende da un presidio */
  moduleActive: boolean | null;
  inactiveText: string | null;
  empty: string | null;
  items: ReportItem[];
  authorNote: { text: string; nature: string; natureLabel: string | null } | null;
}
export interface Alternative {
  key: string;
  label: string;
  cost: string | null;
  risksAccepted: string | null;
  consequences: string;
}
export interface DecisionRequest {
  id: string;
  question: string;
  context: string;
  contextNature: string;
  contextNatureLabel: string | null;
  alternatives: Alternative[];
  recommendation: { alternativeKey: string; rationale: string; label: string | null } | null;
  resources: string;
  resourcesNature: string;
  resourcesNatureLabel: string | null;
  consequenceIfNotDecided: string;
  decideBy: string | null;
  links: { label: string; href: string }[];
  source: { type: string; id: string; label: string } | null;
  status: 'open' | 'decided' | 'deferred';
  statusLabel: string;
  deferrals: number;
  outcome: {
    outcome: string;
    chosenAlternative: string | null;
    chosenLabel: string | null;
    rationale: string;
    byName: string | null;
    at: string | null;
    actions: { id: string; code: string; title: string; ownerName: string | null; dueDate: string | null }[];
  } | null;
  missing: string[];
  /** R.13: `deferralsLeft` e il motivo per cui non si può rinviare (`deferBlockedReason`) */
  permissions: { canEdit: boolean; canDecide: boolean; canDefer: boolean; deferralsLeft: number | null; deferBlockedReason: string | null };
}
export interface Check {
  key: string;
  label: string;
  satisfied: boolean;
  detail: string | null;
}
export interface HistoryEvent {
  occurredAt: string;
  actorName: string | null;
  action: string;
  summary: string;
  rationale: string | null;
}
export interface Person {
  id: string;
  name: string;
  role: string;
}
export interface BoardReport {
  id: string;
  title: string;
  meetingDate: string;
  plannedMeeting: boolean;
  periodFrom: string;
  periodTo: string;
  dataCutoffAt: string | null;
  status: ReportStatus;
  statusLabel: string;
  preparedByName: string | null;
  reviewerName: string | null;
  approverName: string | null;
  rulesVersion: string | null;
  generation: number;
  sections: ReportSection[];
  keyMessages: { text: string; nature: string; natureLabel: string | null }[];
  requests: DecisionRequest[];
  proposals: { sourceType: string; sourceId: string; label: string; sentence: string }[];
  checks: Check[];
  workflow: { currentStep: number; steps: { n: number; key: string; label: string; state: string }[] };
  version: { number: number; issuedAt: string; issuedByName: string | null; contentHash: string; dataCutoffAt: string | null } | null;
  returned: { note: string; byName: string | null; at: string | null } | null;
  reviewNote: string | null;
  approval: { byName: string | null; at: string | null; note: string | null } | null;
  history: HistoryEvent[];
  candidates: { owners: Person[]; verifiers: Person[] } | null;
  nextStep: BoardNextStep;
  permissions: { canEdit: boolean; canSubmit: boolean; canReview: boolean; canDecide: boolean; canApprove: boolean; canPrint: boolean };
}
export interface ReportRow {
  id: string;
  title: string;
  meetingDate: string;
  periodFrom: string;
  periodTo: string;
  status: ReportStatus;
  statusLabel: string;
  preparedByName: string | null;
  requestsTotal: number;
  requestsOpen: number;
  issuedAt: string | null;
  approvedAt: string | null;
  version: number | null;
  /** report-0.1.0: la riga si apre solo se il server lo dice */
  canOpen: boolean;
}
export interface TodoItem {
  kind: string;
  heading: string;
  sentence: string;
  reportId: string | null;
  dueDate: string | null;
  overdue: boolean;
  waiting: boolean;
  action: BoardAction;
  /** R.13: «Tocca a te» oppure «Aspetta <nome>» */
  actorLine: string | null;
}
export interface BoardOverview {
  nextStep: BoardNextStep;
  todo: TodoItem[];
  nextMeeting: { date: string; prepareBy: string | null; reviewBy: string | null; reportId: string | null; reportStatusLabel: string | null; suggestedPeriodFrom: string | null; suggestedPeriodTo: string | null } | null;
  reports: ReportRow[];
  openRequests: { id: string; reportId: string; question: string; decideBy: string | null }[];
  lateActions: { id: string; code: string; title: string; ownerName: string | null; dueDate: string | null; originalDueDate: string | null; postponements: number; overdue: boolean }[];
  cadence: { frequencyLabel: string; plannedMeetings: string[] } | null;
  indicators: { code: string; label: string; numerator: number; denominator: number; note: string | null }[];
  permissions: { canCreate: boolean };
}
export interface DashboardBoardData {
  nextMeeting: { date: string; reportStatusLabel: string | null } | null;
  openRequests: number;
  lateActions: number;
  myTurn: boolean;
  heading: string;
  sentence: string;
  reportId: string | null;
}

/* ---------- Normalizzazione ---------- */

const s = (o: unknown, k: string) => str(o, k) ?? '';
const b = (o: unknown, k: string) => bool(o, k) === true;

function action(v: unknown): BoardAction | null {
  if (!isObj(v) || !str(v, 'kind')) return null;
  return { kind: s(v, 'kind'), label: s(v, 'label') || t('Apri'), reportId: str(v, 'reportId'), actionId: str(v, 'actionId') };
}
function nextStep(v: unknown): BoardNextStep {
  const tone = str(v, 'tone');
  return {
    heading: retireWords(s(v, 'heading')), sentence: retireWords(s(v, 'sentence')), dueDate: str(v, 'dueDate'), primaryAction: action(at(v, 'primaryAction')),
    tone: tone === 'action' || tone === 'waiting' || tone === 'done' ? tone : null,
    whatHappensNext: str(v, 'whatHappensNext') ? retireWords(s(v, 'whatHappensNext')) : null,
  };
}
function item(v: unknown): ReportItem {
  return {
    key: s(v, 'key'), text: s(v, 'text'), numerator: num(v, 'numerator'), denominator: num(v, 'denominator'), value: num(v, 'value'), unit: str(v, 'unit'),
    nature: s(v, 'nature') || 'fact', natureLabel: str(v, 'natureLabel'), source: s(v, 'source'), asOf: str(v, 'asOf'), headline: bool(v, 'headline') === true || !!str(v, 'headline'), headlineLabel: str(v, 'headline'), href: str(v, 'href'),
  };
}
function section(v: unknown): ReportSection {
  const note = at(v, 'authorNote');
  const active = bool(v, 'moduleActive');
  return {
    key: s(v, 'key'), n: num(v, 'n') ?? 0, title: s(v, 'title'), module: str(v, 'module'), moduleActive: active, inactiveText: str(v, 'inactiveText'), empty: str(v, 'empty'),
    items: asArray(at(v, 'items')).map(item),
    authorNote: isObj(note) && str(note, 'text') ? { text: s(note, 'text'), nature: s(note, 'nature'), natureLabel: str(note, 'natureLabel') } : null,
  };
}
function request(v: unknown): DecisionRequest {
  const rec = at(v, 'recommendation');
  const out = at(v, 'outcome');
  const src = at(v, 'source');
  const status = s(v, 'status');
  return {
    id: s(v, 'id'), question: s(v, 'question'), context: s(v, 'context'), contextNature: s(v, 'contextNature'), contextNatureLabel: str(v, 'contextNatureLabel'),
    alternatives: asArray(at(v, 'alternatives')).filter(isObj).map((a) => ({ key: s(a, 'key'), label: s(a, 'label'), cost: str(a, 'cost'), risksAccepted: str(a, 'risksAccepted'), consequences: s(a, 'consequences') })),
    recommendation: isObj(rec) && str(rec, 'alternativeKey') ? { alternativeKey: s(rec, 'alternativeKey'), rationale: s(rec, 'rationale'), label: str(rec, 'label') } : null,
    resources: s(v, 'resources'), resourcesNature: s(v, 'resourcesNature'), resourcesNatureLabel: str(v, 'resourcesNatureLabel'), consequenceIfNotDecided: s(v, 'consequenceIfNotDecided'), decideBy: str(v, 'decideBy'),
    links: asArray(at(v, 'links')).filter(isObj).map((l) => ({ label: s(l, 'label'), href: s(l, 'href') })).filter((l) => l.href.startsWith('/')),
    source: isObj(src) && str(src, 'type') ? { type: s(src, 'type'), id: s(src, 'id'), label: s(src, 'label') } : null,
    status: status === 'decided' || status === 'deferred' ? status : 'open',
    statusLabel: s(v, 'statusLabel'), deferrals: num(v, 'deferrals') ?? 0,
    outcome: isObj(out)
      ? {
          outcome: s(out, 'outcome'), chosenAlternative: str(out, 'chosenAlternative'), chosenLabel: str(out, 'chosenLabel'), rationale: s(out, 'rationale'), byName: str(out, 'byName'), at: str(out, 'at'),
          actions: asArray(at(out, 'actions')).filter(isObj).map((x) => ({ id: s(x, 'id'), code: s(x, 'code'), title: s(x, 'title'), ownerName: str(x, 'ownerName'), dueDate: str(x, 'dueDate') })),
        }
      : null,
    missing: asArray(at(v, 'missing')).filter((x): x is string => typeof x === 'string'),
    permissions: { canEdit: b(v, 'permissions.canEdit'), canDecide: b(v, 'permissions.canDecide'), canDefer: b(v, 'permissions.canDefer'), deferralsLeft: num(v, 'permissions.deferralsLeft'), deferBlockedReason: str(v, 'permissions.deferBlockedReason') },
  };
}
const STATUSES: ReportStatus[] = ['draft', 'in_review', 'issued', 'approved'];
const status = (v: unknown): ReportStatus => (STATUSES.includes(s(v, 'status') as ReportStatus) ? (s(v, 'status') as ReportStatus) : 'draft');
const people = (v: unknown): Person[] => asArray(v).filter(isObj).map((p) => ({ id: s(p, 'id'), name: s(p, 'name'), role: s(p, 'role') }));

export function normalizeReport(v: unknown): BoardReport {
  const ver = at(v, 'version');
  const ret = at(v, 'returned');
  const appr = at(v, 'approval');
  const cand = at(v, 'candidates');
  return {
    id: s(v, 'id'), title: s(v, 'title') || t('Relazione al vertice'), meetingDate: s(v, 'meetingDate'), plannedMeeting: bool(v, 'plannedMeeting') !== false,
    periodFrom: s(v, 'periodFrom'), periodTo: s(v, 'periodTo'), dataCutoffAt: str(v, 'dataCutoffAt'), status: status(v), statusLabel: retireWords(s(v, 'statusLabel')),
    preparedByName: str(v, 'preparedByName'), reviewerName: str(v, 'reviewerName'), approverName: str(v, 'approverName'), rulesVersion: str(v, 'rulesVersion'), generation: num(v, 'generation') ?? 1,
    sections: asArray(at(v, 'sections')).map(section).sort((a, c) => a.n - c.n),
    keyMessages: asArray(at(v, 'keyMessages')).filter(isObj).map((k) => ({ text: s(k, 'text'), nature: s(k, 'nature'), natureLabel: str(k, 'natureLabel') })),
    requests: asArray(at(v, 'requests')).map(request),
    proposals: asArray(at(v, 'proposals')).filter(isObj).map((p) => ({ sourceType: s(p, 'sourceType'), sourceId: s(p, 'sourceId'), label: s(p, 'label'), sentence: s(p, 'sentence') })),
    checks: asArray(at(v, 'checks')).filter(isObj).map((c) => ({ key: s(c, 'key'), label: s(c, 'label'), satisfied: b(c, 'satisfied'), detail: str(c, 'detail') })),
    workflow: {
      currentStep: num(v, 'workflow.currentStep') ?? 1,
      steps: asArray(at(v, 'workflow.steps')).filter(isObj).map((x) => ({ n: num(x, 'n') ?? 0, key: s(x, 'key'), label: s(x, 'label'), state: s(x, 'state') })),
    },
    version: isObj(ver) ? { number: num(ver, 'number') ?? 1, issuedAt: s(ver, 'issuedAt'), issuedByName: str(ver, 'issuedByName'), contentHash: s(ver, 'contentHash'), dataCutoffAt: str(ver, 'dataCutoffAt') } : null,
    returned: isObj(ret) ? { note: s(ret, 'note'), byName: str(ret, 'byName'), at: str(ret, 'at') } : null,
    reviewNote: str(v, 'reviewNote'),
    approval: isObj(appr) ? { byName: str(appr, 'byName'), at: str(appr, 'at'), note: str(appr, 'note') } : null,
    history: asArray(at(v, 'history')).filter(isObj).map((h) => ({ occurredAt: s(h, 'occurredAt'), actorName: str(h, 'actorName'), action: s(h, 'action'), summary: s(h, 'summary'), rationale: str(h, 'rationale') })),
    candidates: isObj(cand) ? { owners: people(cand.owners), verifiers: people(cand.verifiers) } : null,
    nextStep: nextStep(at(v, 'nextStep')),
    permissions: {
      canEdit: b(v, 'permissions.canEdit'), canSubmit: b(v, 'permissions.canSubmit'), canReview: b(v, 'permissions.canReview'),
      canDecide: b(v, 'permissions.canDecide'), canApprove: b(v, 'permissions.canApprove'), canPrint: b(v, 'permissions.canPrint'),
    },
  };
}

export function normalizeOverview(v: unknown): BoardOverview {
  const nm = at(v, 'nextMeeting');
  const cad = at(v, 'cadence');
  return {
    nextStep: nextStep(at(v, 'nextStep')),
    todo: asArray(at(v, 'todo')).filter(isObj).map((x) => ({
      kind: s(x, 'kind'), heading: retireWords(s(x, 'heading')), sentence: retireWords(s(x, 'sentence')), reportId: str(x, 'reportId'), dueDate: str(x, 'dueDate'), overdue: b(x, 'overdue'), waiting: b(x, 'waiting'), actorLine: str(x, 'actorLine'),
      action: action(x.action) ?? { kind: 'open_report', label: t('Apri il report'), reportId: str(x, 'reportId'), actionId: null },
    })),
    nextMeeting: isObj(nm) && str(nm, 'date') ? { date: s(nm, 'date'), prepareBy: str(nm, 'prepareBy'), reviewBy: str(nm, 'reviewBy'), reportId: str(nm, 'reportId'), reportStatusLabel: str(nm, 'reportStatusLabel'), suggestedPeriodFrom: str(nm, 'suggestedPeriodFrom'), suggestedPeriodTo: str(nm, 'suggestedPeriodTo') } : null,
    reports: asArray(at(v, 'reports')).filter(isObj).map((r) => ({
      id: s(r, 'id'), title: s(r, 'title'), meetingDate: s(r, 'meetingDate'), periodFrom: s(r, 'periodFrom'), periodTo: s(r, 'periodTo'), status: status(r), statusLabel: retireWords(s(r, 'statusLabel')),
      preparedByName: str(r, 'preparedByName'), requestsTotal: num(r, 'requests.total') ?? 0, requestsOpen: num(r, 'requests.open') ?? 0, issuedAt: str(r, 'issuedAt'), approvedAt: str(r, 'approvedAt'), version: num(r, 'version'), canOpen: bool(r, 'canOpen') === true,
    })),
    openRequests: asArray(at(v, 'openRequests')).filter(isObj).map((q) => ({ id: s(q, 'id'), reportId: s(q, 'reportId'), question: s(q, 'question'), decideBy: str(q, 'decideBy') })),
    lateActions: asArray(at(v, 'lateActions')).filter(isObj).map((a) => ({
      id: s(a, 'id'), code: s(a, 'code'), title: s(a, 'title'), ownerName: str(a, 'ownerName'), dueDate: str(a, 'dueDate'), originalDueDate: str(a, 'originalDueDate'), postponements: num(a, 'postponements') ?? 0, overdue: b(a, 'overdue'),
    })),
    cadence: isObj(cad) ? { frequencyLabel: s(cad, 'frequencyLabel'), plannedMeetings: asArray(cad.plannedMeetings).filter((x): x is string => typeof x === 'string') } : null,
    indicators: asArray(at(v, 'indicators')).filter(isObj).map((i) => ({ code: s(i, 'code'), label: s(i, 'label'), numerator: num(i, 'numerator') ?? 0, denominator: num(i, 'denominator') ?? 0, note: str(i, 'note') })),
    permissions: { canCreate: b(v, 'permissions.canCreate') },
  };
}

export function normalizeDashboardBoard(v: unknown): DashboardBoardData | null {
  if (!isObj(v)) return null;
  const nm = at(v, 'nextMeeting');
  return {
    nextMeeting: isObj(nm) && str(nm, 'date') ? { date: s(nm, 'date'), reportStatusLabel: str(nm, 'reportStatusLabel') } : null,
    openRequests: num(v, 'openRequests') ?? 0, lateActions: num(v, 'lateActions') ?? 0, myTurn: b(v, 'myTurn'),
    heading: retireWords(s(v, 'heading')), sentence: retireWords(s(v, 'sentence')), reportId: str(v, 'reportId'),
  };
}

/* ---------- Letture ---------- */

export function useBoardOverview() {
  const { key, enabled } = useKey('board');
  return useQuery({ queryKey: key, enabled, queryFn: async ({ signal }) => normalizeOverview(await apiRequest<unknown>('/board/overview', { signal })) });
}
export function useBoardReport(id: string | undefined) {
  const { key, enabled } = useKey('board', 'report', id);
  return useQuery({ queryKey: key, enabled: enabled && !!id, queryFn: async ({ signal }) => normalizeReport(await apiRequest<unknown>(`/board/reports/${enc(id)}`, { signal })) });
}

/* ---------- Scritture ---------- */

/** Dopo una scrittura si rileggono report, attività, azioni e dashboard. */
function useWrite<TVars, TOut = unknown>(fn: (v: TVars) => Promise<TOut>) {
  const qc = useQueryClient();
  const all = useInvalidateAll();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      for (const k of ['board', 'actions', 'notifications']) void qc.invalidateQueries({ queryKey: [k] });
      all();
    },
    // 409 (relazione bloccata, cambiata, già decisa): si rilegge davvero, come promette il messaggio
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) void qc.invalidateQueries({ queryKey: ['board'] });
    },
  });
}

export interface PeriodInput {
  meetingDate: string;
  periodFrom: string;
  periodTo: string;
}
export interface RequestInput {
  question: string;
  context: string;
  contextNature: Nature;
  alternatives: { label: string; cost?: string; risksAccepted?: string; consequences: string }[];
  recommendation: { alternativeKey: string; rationale: string };
  resources: string;
  resourcesNature: Nature;
  consequenceIfNotDecided: string;
  decideBy: string;
}
export interface OutcomeInput {
  outcome: 'decided' | 'deferred';
  chosenAlternative?: string;
  rationale: string;
  actions?: { title: string; ownerId: string; verifierId: string; dueDate: string; closureCriterion: string }[];
}

export function useCreateReport() {
  return useWrite(async (v: PeriodInput) => normalizeReport(at(await apiRequest<unknown>('/board/reports', { method: 'POST', body: v }), 'report')));
}
export function useUpdatePeriod(id: string) {
  return useWrite(async (v: PeriodInput) => normalizeReport(await apiRequest<unknown>(`/board/reports/${enc(id)}`, { method: 'PATCH', body: v })));
}
export function useRegenerate(id: string) {
  return useWrite(async () => normalizeReport(await apiRequest<unknown>(`/board/reports/${enc(id)}/regenerate`, { method: 'POST', body: {} })));
}
export function useSaveNotes(id: string) {
  return useWrite(async (v: { authorNotes: { sectionKey: string; text: string; nature: Nature }[]; keyMessages: { text: string; nature: Nature }[] }) =>
    normalizeReport(await apiRequest<unknown>(`/board/reports/${enc(id)}/notes`, { method: 'PUT', body: v })),
  );
}
export function useAddRequest(reportId: string) {
  return useWrite(async (v: RequestInput) => apiRequest<unknown>(`/board/reports/${enc(reportId)}/requests`, { method: 'POST', body: v }));
}
export function useUpdateRequest() {
  return useWrite(async ({ id, ...v }: Partial<RequestInput> & { id: string }) => apiRequest<unknown>(`/board/requests/${enc(id)}`, { method: 'PATCH', body: v }));
}
export function useDeleteRequest() {
  return useWrite(async (id: string) => apiRequest<unknown>(`/board/requests/${enc(id)}`, { method: 'DELETE' }));
}
export function useRequestFromSource(reportId: string) {
  return useWrite(async (v: { sourceType: string; sourceId: string }) => apiRequest<unknown>('/board/requests/from-source', { method: 'POST', body: { ...v, reportId } }));
}
export function useSubmitReport(id: string) {
  return useWrite(async () => normalizeReport(await apiRequest<unknown>(`/board/reports/${enc(id)}/submit`, { method: 'POST', body: {} })));
}
export function useReviewReport(id: string) {
  return useWrite(async (v: { decision: 'issue' | 'return'; rationale?: string }) => normalizeReport(await apiRequest<unknown>(`/board/reports/${enc(id)}/review`, { method: 'POST', body: v })));
}
export function useRecordOutcome() {
  return useWrite(async ({ requestId, ...v }: OutcomeInput & { requestId: string }) => apiRequest<unknown>(`/board/requests/${enc(requestId)}/outcome`, { method: 'POST', body: v }));
}
export function useApproveReport(id: string) {
  return useWrite(async (v: { note?: string }) => normalizeReport(await apiRequest<unknown>(`/board/reports/${enc(id)}/approve`, { method: 'POST', body: v.note ? { note: v.note } : {} })));
}
