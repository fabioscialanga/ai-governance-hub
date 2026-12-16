/**
 * Client del presidio «Usi non autorizzati» (Shadow AI, MVP 3 tappa 2): bozza di contratto shadow-0.1.0,
 * docs/contratto-api-shadow.md. Permessi, prossimo passo, esiti ammessi e frasi li calcola il server: qui si leggono
 * in modo difensivo (campo mancante = «no»). Le chiamate partono solo se il server dichiara la funzione `shadow_cases`
 * nel presidio `shadow_ai` (vedi ModuleGate e useShadowAvailable): un backend che non la dichiara non riceve nulla.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client';
import { enc, useActiveModules, useInvalidateAll, useKey, useModules } from './hooks';
import { asArray, at, bool, isObj, num, str, strings } from './normalize';
import { t } from '../i18n';

export const SHADOW_MODULE = 'shadow_ai';
export const SHADOW_FEATURE = 'shadow_cases';

/** Il presidio è attivo e il server dichiara la funzione: solo allora si chiama qualcosa. */
export function useShadowAvailable(): boolean | null {
  const active = useActiveModules();
  const modules = useModules();
  if (!active || !modules.data) return null;
  return active.has(SHADOW_MODULE) && modules.data.some((m) => m.key === SHADOW_MODULE && m.features.includes(SHADOW_FEATURE));
}

/* ---------- Tipi ---------- */

export interface ShadowAction { kind: string; label: string; caseId: string | null; step: string | null; taskId: string | null; needId: string | null }
export interface ShadowNextStep {
  heading: string;
  sentence: string;
  why: string | null;
  meanwhile: string | null;
  dueDate: string | null;
  dueAt: string | null;
  waitingFor: { name: string; roleLabel: string } | null;
  primaryAction: ShadowAction | null;
}
export interface TodoItem { kind: string; heading: string; why: string; sentence: string; actionLabel: string; caseId: string | null; caseCode: string | null; needId: string | null; taskId: string; dueDate: string | null; dueAt: string | null; reserve: boolean }
export interface CaseRow { id: string; code: string; toolName: string; orgUnitName: string; detectedOn: string | null; channelLabel: string; specificRisk: string | null; riskLabel: string | null; step: string; stepLabel: string; sentence: string; waitingFor: { name: string; roleLabel: string } | null; myTurn: boolean; outcomeLabel: string | null;
  /** SH.13: frasi pronte del server sulla riga (null quando non servono) */
  myTurnHeading: string | null; why: string | null; actionLabel: string | null; waitingSentence: string | null; afterThis: string | null }
export interface NeedRow { id: string; orgUnitName: string; toolName: string | null; needHint: string; receivedOn: string | null; status: string; answerLabel: string | null }
export interface ShadowOverview {
  notice: string;
  nextStep: ShadowNextStep;
  todo: TodoItem[];
  cases: CaseRow[];
  closedCases: CaseRow[];
  needs: NeedRow[];
  boardSummary: { highRiskOpen: { toolName: string; orgUnitName: string | null }[] } | null;
  indicators: {
    covered: { numerator: number; denominator: number; since: string | null; note: string | null };
    officialRoute: { medianDays: number | null; declaredDays: number | null; requests: number; note: string | null };
  };
  reportsByChannel: { channel: string; label: string; count: number | null; band: string | null }[];
  k: number;
  /** SH.13: meno di 5 persone attive nell'organizzazione: l'anonimato delle segnalazioni è più debole (si avvisa, non si blocca). */
  weakAnonymity: boolean;
  permissions: { canSeeCases: boolean; canAnswerNeeds: boolean };
}
export interface Cond { key: string; label: string; satisfied: boolean; detail: string | null }
export interface PlaneView { key: string; label: string; relevant: boolean; value: string | null; status: string | null; assigneeName: string | null; dueAt: string | null; outcome: string | null; outcomeLabel: string | null; reserveReason: string | null; sentence: string; canAssess: boolean; outcomes: { value: string; label: string }[] }
export interface OutcomeOption { value: string; label: string; help: string; allowed: boolean; reason: string | null }
export interface CaseDetail {
  id: string;
  code: string;
  version: number;
  toolName: string;
  toolUrlDomain: string | null;
  orgUnit: { id: string; name: string; confirmed: boolean };
  detectedOn: string | null;
  detectedVia: string;
  channelLabel: string;
  usersLabel: string;
  step: string;
  stepLabel: string;
  closed: boolean;
  migrated: boolean;
  edition: string;
  summary: { what: string; risk: string; need: string };
  steps: { key: string; label: string; state: string }[];
  sourceCheck: {
    status: string;
    collection: { code: string; status: string; active: boolean };
    missing: string[];
    signatures: { hr: { name: string | null; on: string; outcome: string } | null; dpo: { name: string | null; on: string; outcome: string } | null };
    aggregatedCounts: string | null;
  } | null;
  risk: {
    dataInvolved: string[];
    outputsUsedFor: string[];
    vendorLocation: string | null;
    specificRisk: string | null;
    noMarginChecks: { prohibitedPractice: string | null; highRiskWithRiskInUse: string | null };
    protectionPlanes: Record<string, string>;
    contributors: string[];
    conditions: Cond[];
  };
  planes: PlaneView[];
  containment: { measure: string | null; measureLabel: string | null; note: string | null; blockCondition: string | null; blockRationale: string | null; alternative: { systemId: string; name: string } | null; blockDecision: { status: string; decidedByName: string | null; on: string | null; rationale: string | null } | null; contributors: string[]; onlyUsageMeasures: boolean };
  need: { ownerName: string | null; activity: string | null; frequency: string | null; expectedBenefit: string | null; hrConsulted: boolean; describedByName: string | null; describedOn: string | null; hint: string | null; conditions: Cond[] };
  resolution: { outcome: string; outcomeLabel: string; rationale: string; conditions: string[]; alternative: { systemId: string; name: string } | null; trialEndsOn: string | null; needCoveredHow: string | null; decidedByName: string | null; decidedOn: string | null; reserveReason: string | null } | null;
  regularisation: { system: { systemId: string; name: string } | null; wizardHref: string } | null;
  monitoring: { until: string; recurrences: number } | null;
  reports: { channelLabel: string; receivedOn: string | null; needHint: string | null; usersLabel: string | null }[];
  outcomes: OutcomeOption[];
  resolutionConditions: Cond[];
  options: { orgUnits: { id: string; name: string }[]; catalog: { systemId: string; name: string }[]; systems: { id: string; name: string }[] };
  history: { occurredOn: string; actorName: string; action: string; summary: string; rationale: string | null }[];
  nextStep: ShadowNextStep;
  permissions: { canAssessRisk: boolean; canContain: boolean; canDecideBlock: boolean; blockCustodian: boolean; canAssessPlane: string[]; canSignSource: 'hr' | 'dpo' | null; canDescribeNeed: boolean; canDecide: boolean; decisionCustodian: boolean; canLinkSystem: boolean; canClose: boolean };
}
export interface AuthorisedTool { systemId: string; name: string; allowedUses: string; allowedData: { key: string; label: string }[]; cautions: string; howToAccess: string; recommendedFor: { orgUnitName: string; insteadOf: string }[] }
export interface ToolsView { items: AuthorisedTool[]; officialRoute: { medianDays: number | null; declaredDays: number | null; requests: number }; canStartProject: boolean }

/* ---------- Lettura difensiva ---------- */

const s = (o: unknown, k: string, d = '') => str(o, k) ?? d;
const b = (o: unknown, k: string) => bool(o, k) === true;
const pair = (v: unknown) => (isObj(v) && str(v, 'name') ? { name: s(v, 'name'), roleLabel: s(v, 'roleLabel') } : null);

function action(v: unknown): ShadowAction | null {
  if (!isObj(v) || !str(v, 'label')) return null;
  return { kind: s(v, 'kind'), label: s(v, 'label'), caseId: str(v, 'caseId'), step: str(v, 'step'), taskId: str(v, 'taskId'), needId: str(v, 'needId') };
}
function nextStep(v: unknown): ShadowNextStep {
  return { heading: s(v, 'heading'), sentence: s(v, 'sentence'), why: str(v, 'why'), meanwhile: str(v, 'meanwhile'), dueDate: str(v, 'dueDate'), dueAt: str(v, 'dueAt'), waitingFor: pair(at(v, 'waitingFor')), primaryAction: action(at(v, 'primaryAction')) };
}
function caseRow(v: unknown): CaseRow {
  return {
    id: s(v, 'id'), code: s(v, 'code'), toolName: s(v, 'toolName', t('Strumento')), orgUnitName: s(v, 'orgUnitName'), detectedOn: str(v, 'detectedOn'), channelLabel: s(v, 'channelLabel'),
    specificRisk: str(v, 'specificRisk'), riskLabel: str(v, 'riskLabel'), step: s(v, 'step'), stepLabel: s(v, 'stepLabel'), sentence: s(v, 'sentence'), waitingFor: pair(at(v, 'waitingFor')), myTurn: b(v, 'myTurn'), outcomeLabel: str(v, 'outcomeLabel'),
    myTurnHeading: str(v, 'myTurnHeading'), why: str(v, 'why'), actionLabel: str(v, 'actionLabel'), waitingSentence: str(v, 'waitingSentence'), afterThis: str(v, 'afterThis'),
  };
}
const conds = (v: unknown): Cond[] => asArray(v).map((c) => ({ key: s(c, 'key'), label: s(c, 'label'), satisfied: b(c, 'satisfied'), detail: str(c, 'detail') }));
const sys = (v: unknown) => (isObj(v) && str(v, 'systemId') ? { systemId: s(v, 'systemId'), name: s(v, 'name') } : null);

export function normalizeOverview(v: unknown): ShadowOverview {
  const ind = at(v, 'indicators');
  const bs = at(v, 'boardSummary');
  return {
    notice: s(v, 'notice', t('Qui non si registrano nomi di persone.')),
    nextStep: nextStep(at(v, 'nextStep')),
    todo: asArray(at(v, 'todo')).map((x) => ({
      kind: s(x, 'kind'), heading: s(x, 'heading'), why: s(x, 'why'), sentence: s(x, 'sentence'), actionLabel: s(x, 'actionLabel', t('Apri')), caseId: str(x, 'caseId'), caseCode: str(x, 'caseCode'), needId: str(x, 'needId'),
      taskId: s(x, 'taskId'), dueDate: str(x, 'dueDate'), dueAt: str(x, 'dueAt'), reserve: b(x, 'reserve'),
    })),
    cases: asArray(at(v, 'cases')).map(caseRow),
    closedCases: asArray(at(v, 'closedCases')).map(caseRow),
    needs: asArray(at(v, 'needs')).map((n) => ({ id: s(n, 'id'), orgUnitName: s(n, 'orgUnitName'), toolName: str(n, 'toolName'), needHint: s(n, 'needHint'), receivedOn: str(n, 'receivedOn'), status: s(n, 'status'), answerLabel: str(n, 'answerLabel') })),
    boardSummary: isObj(bs) ? { highRiskOpen: asArray(at(bs, 'highRiskOpen')).map((x) => ({ toolName: s(x, 'toolName'), orgUnitName: str(x, 'orgUnitName') })) } : null,
    indicators: {
      covered: { numerator: num(ind, 'covered.numerator') ?? 0, denominator: num(ind, 'covered.denominator') ?? 0, since: str(ind, 'covered.since'), note: str(ind, 'covered.note') },
      officialRoute: { medianDays: num(ind, 'officialRoute.medianDays'), declaredDays: num(ind, 'officialRoute.declaredDays'), requests: num(ind, 'officialRoute.requests') ?? 0, note: str(ind, 'officialRoute.note') },
    },
    reportsByChannel: asArray(at(v, 'reportsByChannel')).map((r) => ({ channel: s(r, 'channel'), label: s(r, 'label'), count: num(r, 'count'), band: str(r, 'band') })),
    k: num(v, 'k') ?? 5,
    weakAnonymity: bool(v, 'weakAnonymity') === true,
    permissions: { canSeeCases: b(at(v, 'permissions'), 'canSeeCases'), canAnswerNeeds: b(at(v, 'permissions'), 'canAnswerNeeds') },
  };
}

export function normalizeCase(v: unknown): CaseDetail {
  const r = at(v, 'risk');
  const sc = at(v, 'sourceCheck');
  const c = at(v, 'containment');
  const n = at(v, 'need');
  const res = at(v, 'resolution');
  const reg = at(v, 'regularisation');
  const mon = at(v, 'monitoring');
  const p = at(v, 'permissions');
  const sig = (x: unknown) => (isObj(x) ? { name: str(x, 'name'), on: s(x, 'on'), outcome: s(x, 'outcome') } : null);
  const bd = at(c, 'blockDecision');
  const planes = at(r, 'protectionPlanes');
  return {
    id: s(v, 'id'), code: s(v, 'code'), version: num(v, 'version') ?? 0, toolName: s(v, 'toolName', t('Strumento')), toolUrlDomain: str(v, 'toolUrlDomain'),
    orgUnit: { id: s(at(v, 'orgUnit'), 'id'), name: s(at(v, 'orgUnit'), 'name'), confirmed: b(at(v, 'orgUnit'), 'confirmed') },
    detectedOn: str(v, 'detectedOn'), detectedVia: s(v, 'detectedVia'), channelLabel: s(v, 'channelLabel'), usersLabel: s(v, 'usersLabel'), step: s(v, 'step'), stepLabel: s(v, 'stepLabel'), closed: b(v, 'closed'), migrated: b(v, 'migrated'), edition: s(v, 'edition', 'enterprise'),
    summary: { what: s(at(v, 'summary'), 'what'), risk: s(at(v, 'summary'), 'risk'), need: s(at(v, 'summary'), 'need') },
    steps: asArray(at(v, 'steps')).map((x) => ({ key: s(x, 'key'), label: s(x, 'label'), state: s(x, 'state', 'todo') })),
    sourceCheck: isObj(sc)
      ? { status: s(sc, 'status'), collection: { code: s(sc, 'collection.code'), status: s(sc, 'collection.status'), active: b(at(sc, 'collection'), 'active') }, missing: strings(at(sc, 'missing')), signatures: { hr: sig(at(sc, 'signatures.hr')), dpo: sig(at(sc, 'signatures.dpo')) }, aggregatedCounts: str(sc, 'aggregatedCounts') }
      : null,
    risk: {
      dataInvolved: strings(at(r, 'dataInvolved')), outputsUsedFor: strings(at(r, 'outputsUsedFor')), vendorLocation: str(r, 'vendorLocation'), specificRisk: str(r, 'specificRisk'),
      noMarginChecks: { prohibitedPractice: str(r, 'noMarginChecks.prohibitedPractice'), highRiskWithRiskInUse: str(r, 'noMarginChecks.highRiskWithRiskInUse') },
      protectionPlanes: isObj(planes) ? Object.fromEntries(Object.entries(planes).filter(([, x]) => typeof x === 'string')) as Record<string, string> : {},
      contributors: strings(at(r, 'contributors')), conditions: conds(at(r, 'conditions')),
    },
    planes: asArray(at(v, 'planes')).map((x) => ({
      key: s(x, 'key'), label: s(x, 'label'), relevant: b(x, 'relevant'), value: str(x, 'value'), status: str(x, 'status'), assigneeName: str(x, 'assigneeName'), dueAt: str(x, 'dueAt'), outcome: str(x, 'outcome'), outcomeLabel: str(x, 'outcomeLabel'),
      reserveReason: str(x, 'reserveReason'), sentence: s(x, 'sentence'), canAssess: b(x, 'canAssess'), outcomes: asArray(at(x, 'outcomes')).map((o) => ({ value: s(o, 'value'), label: s(o, 'label') })),
    })),
    containment: {
      measure: str(c, 'measure'), measureLabel: str(c, 'measureLabel'), note: str(c, 'note'), blockCondition: str(c, 'blockCondition'), blockRationale: str(c, 'blockRationale'), alternative: sys(at(c, 'alternative')),
      blockDecision: isObj(bd) ? { status: s(bd, 'status'), decidedByName: str(bd, 'decidedByName'), on: str(bd, 'on'), rationale: str(bd, 'rationale') } : null,
      contributors: strings(at(c, 'contributors')), onlyUsageMeasures: b(c, 'onlyUsageMeasures'),
    },
    need: { ownerName: str(n, 'ownerName'), activity: str(n, 'activity'), frequency: str(n, 'frequency'), expectedBenefit: str(n, 'expectedBenefit'), hrConsulted: b(n, 'hrConsulted'), describedByName: str(n, 'describedByName'), describedOn: str(n, 'describedOn'), hint: str(n, 'hint'), conditions: conds(at(n, 'conditions')) },
    resolution: isObj(res)
      ? { outcome: s(res, 'outcome'), outcomeLabel: s(res, 'outcomeLabel'), rationale: s(res, 'rationale'), conditions: strings(at(res, 'conditions')), alternative: sys(at(res, 'alternative')), trialEndsOn: str(res, 'trialEndsOn'), needCoveredHow: str(res, 'needCoveredHow'), decidedByName: str(res, 'decidedByName'), decidedOn: str(res, 'decidedOn'), reserveReason: str(res, 'reserveReason') }
      : null,
    regularisation: isObj(reg) ? { system: sys(at(reg, 'system')), wizardHref: s(reg, 'wizardHref', '/wizard') } : null,
    monitoring: isObj(mon) && str(mon, 'until') ? { until: s(mon, 'until'), recurrences: num(mon, 'recurrences') ?? 0 } : null,
    reports: asArray(at(v, 'reports')).map((x) => ({ channelLabel: s(x, 'channelLabel'), receivedOn: str(x, 'receivedOn'), needHint: str(x, 'needHint'), usersLabel: str(x, 'usersLabel') })),
    outcomes: asArray(at(v, 'outcomes')).map((o) => ({ value: s(o, 'value'), label: s(o, 'label'), help: s(o, 'help'), allowed: b(o, 'allowed'), reason: str(o, 'reason') })),
    resolutionConditions: conds(at(v, 'resolutionConditions')),
    options: {
      orgUnits: asArray(at(v, 'options.orgUnits')).map((o) => ({ id: s(o, 'id'), name: s(o, 'name') })),
      catalog: asArray(at(v, 'options.catalog')).map((o) => ({ systemId: s(o, 'systemId'), name: s(o, 'name') })),
      systems: asArray(at(v, 'options.systems')).map((o) => ({ id: s(o, 'id'), name: s(o, 'name') })),
    },
    history: asArray(at(v, 'history')).map((h) => ({ occurredOn: s(h, 'occurredOn'), actorName: s(h, 'actorName'), action: s(h, 'action'), summary: s(h, 'summary'), rationale: str(h, 'rationale') })),
    nextStep: nextStep(at(v, 'nextStep')),
    permissions: {
      canAssessRisk: b(p, 'canAssessRisk'), canContain: b(p, 'canContain'), canDecideBlock: b(p, 'canDecideBlock'), blockCustodian: b(p, 'blockCustodian'), canAssessPlane: strings(at(p, 'canAssessPlane')),
      canSignSource: str(p, 'canSignSource') === 'hr' ? 'hr' : str(p, 'canSignSource') === 'dpo' ? 'dpo' : null, canDescribeNeed: b(p, 'canDescribeNeed'), canDecide: b(p, 'canDecide'),
      decisionCustodian: b(p, 'decisionCustodian'), canLinkSystem: b(p, 'canLinkSystem'), canClose: b(p, 'canClose'),
    },
  };
}

export function normalizeTools(v: unknown): ToolsView {
  return {
    items: asArray(at(v, 'items')).map((x) => ({
      systemId: s(x, 'systemId'), name: s(x, 'name'), allowedUses: s(x, 'allowedUses'), allowedData: asArray(at(x, 'allowedData')).map((d) => ({ key: s(d, 'key'), label: s(d, 'label') })),
      cautions: s(x, 'cautions'), howToAccess: s(x, 'howToAccess'), recommendedFor: asArray(at(x, 'recommendedFor')).map((r) => ({ orgUnitName: s(r, 'orgUnitName'), insteadOf: s(r, 'insteadOf') })),
    })),
    officialRoute: { medianDays: num(v, 'officialRoute.medianDays'), declaredDays: num(v, 'officialRoute.declaredDays'), requests: num(v, 'officialRoute.requests') ?? 0 },
    canStartProject: b(v, 'canStartProject'),
  };
}

export interface DashboardShadow { openCases: number; highRiskOpen: number; myTurn: boolean; heading: string; sentence: string; why: string | null; actionLabel: string | null; caseId: string | null; taskId: string | null; covered: { numerator: number; denominator: number } }
export function normalizeDashboardShadow(v: unknown): DashboardShadow | null {
  if (!isObj(v)) return null;
  return {
    openCases: num(v, 'openCases') ?? 0, highRiskOpen: num(v, 'highRiskOpen') ?? 0, myTurn: b(v, 'myTurn'), heading: s(v, 'heading'), sentence: s(v, 'sentence'), why: str(v, 'why'), actionLabel: str(v, 'actionLabel'),
    caseId: str(v, 'caseId'), taskId: str(v, 'taskId'), covered: { numerator: num(v, 'covered.numerator') ?? 0, denominator: num(v, 'covered.denominator') ?? 0 },
  };
}

/* ---------- Letture ---------- */

export function useShadowOverview() {
  const { key, enabled } = useKey('shadow');
  return useQuery({ queryKey: key, enabled, queryFn: async ({ signal }) => normalizeOverview(await apiRequest<unknown>('/shadow-ai', { signal })) });
}
export function useShadowCase(id: string | undefined) {
  const { key, enabled } = useKey('shadow', 'case', id);
  return useQuery({ queryKey: key, enabled: enabled && !!id, retry: false, queryFn: async ({ signal }) => normalizeCase(await apiRequest<unknown>(`/shadow-ai/cases/${enc(id)}`, { signal })) });
}
export function useOrgUnits() {
  const { key, enabled } = useKey('shadow', 'org-units');
  return useQuery({ queryKey: key, enabled, queryFn: async ({ signal }) => asArray(await apiRequest<unknown>('/shadow-ai/org-units', { signal })).map((o) => ({ id: s(o, 'id'), name: s(o, 'name') })) });
}
export function useAuthorisedTools() {
  const { key, enabled } = useKey('shadow', 'tools');
  return useQuery({ queryKey: key, enabled, queryFn: async ({ signal }) => normalizeTools(await apiRequest<unknown>('/authorised-tools', { signal })) });
}

/* ---------- Scritture ---------- */

function useWrite<TVars, TOut = unknown>(fn: (v: TVars) => Promise<TOut>) {
  const qc = useQueryClient();
  const all = useInvalidateAll();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      for (const k of ['shadow', 'notifications']) void qc.invalidateQueries({ queryKey: [k] });
      all();
    },
  });
}

export interface ReportInput {
  kind: 'use' | 'need';
  anonymous: boolean;
  toolName?: string;
  orgUnitId: string;
  whatWasEntered?: string[];
  outputsUsedFor?: string[];
  usersEstimateBand?: string;
  needHint?: string;
  fromExpenses?: true;
}
export interface ReportResult { followUpCode: string; kind: string; message: string; receivedOn: string | null; weakAnonymity: boolean }
export function useSendReport() {
  return useWrite(async (v: ReportInput) => {
    const r = await apiRequest<unknown>('/shadow-ai/reports', { method: 'POST', body: v });
    return { followUpCode: s(r, 'followUpCode'), kind: s(r, 'kind'), message: s(r, 'message'), receivedOn: str(r, 'receivedOn'), weakAnonymity: b(r, 'weakAnonymity') || b(r, 'details.weakAnonymity') } as ReportResult;
  });
}
export interface ReportStatus { kind: string; status: string; statusLabel: string; outcomeText: string; receivedOn: string | null }
export function useReportStatus() {
  return useMutation({
    mutationFn: async (code: string) => {
      const r = await apiRequest<unknown>(`/shadow-ai/reports/status/${enc(code.trim().toUpperCase())}`);
      return { kind: s(r, 'kind'), status: s(r, 'status'), statusLabel: s(r, 'statusLabel'), outcomeText: s(r, 'outcomeText'), receivedOn: str(r, 'receivedOn') } as ReportStatus;
    },
  });
}

const caseWrite = (id: string, path: string, method: 'POST' | 'PUT') => async (v: Record<string, unknown>) => normalizeCase(await apiRequest<unknown>(`/shadow-ai/cases/${enc(id)}${path}`, { method, body: v }));
export const useSignSource = (id: string) => useWrite(caseWrite(id, '/source-check', 'POST'));
export const useSaveRisk = (id: string) => useWrite(caseWrite(id, '/risk', 'PUT'));
export const useSaveContainment = (id: string) => useWrite(caseWrite(id, '/containment', 'PUT'));
export const useDecideBlock = (id: string) => useWrite(caseWrite(id, '/block-decision', 'POST'));
export const useSaveNeed = (id: string) => useWrite(caseWrite(id, '/need', 'PUT'));
export const useResolve = (id: string) => useWrite(caseWrite(id, '/resolution', 'POST'));
export const useLinkSystem = (id: string) => useWrite(caseWrite(id, '/regularisation', 'POST'));
export const useCloseCase = (id: string) => useWrite(caseWrite(id, '/close', 'POST'));
export function useAssessPlane(id: string) {
  return useWrite(async ({ plane, ...v }: { plane: string; outcome: string; rationale: string; version: number }) => normalizeCase(await apiRequest<unknown>(`/shadow-ai/cases/${enc(id)}/planes/${enc(plane)}`, { method: 'POST', body: v })));
}
export function useAnswerNeed() {
  return useWrite(async ({ id, ...v }: { id: string; answer: string; systemId?: string; rationale: string }) => apiRequest<unknown>(`/shadow-ai/needs/${enc(id)}/answer`, { method: 'POST', body: v }));
}

/* ---------- Vocabolario per i moduli ---------- */

export const DATA_OPTIONS = [
  { value: 'customer_personal_data', label: t('Dati di clienti') },
  { value: 'employee_data', label: t('Dati di colleghi') },
  { value: 'special_categories', label: t('Dati sanitari o particolari') },
  { value: 'confidential_business', label: t('Informazioni riservate dell’azienda') },
  { value: 'source_code', label: t('Codice sorgente') },
  { value: 'research_results', label: t('Risultati di ricerca o di progetto') },
  { value: 'public_info_only', label: t('Solo informazioni pubbliche') },
  { value: 'dont_know', label: t('Non so') },
];
export const OUTPUT_OPTIONS = [
  { value: 'internal_drafts', label: t('Bozze interne') },
  { value: 'sent_to_customers', label: t('Testi mandati a clienti') },
  { value: 'decisions_on_persons', label: t('Decisioni su persone') },
  { value: 'published', label: t('Contenuti pubblicati') },
  { value: 'dont_know', label: t('Non so') },
];
export const USERS_OPTIONS = [
  { value: 'one', label: t('Solo una') },
  { value: '2_5', label: t('Da 2 a 5') },
  { value: '6_20', label: t('Da 6 a 20') },
  { value: 'over_20', label: t('Più di 20') },
  { value: 'dont_know', label: t('Non so') },
];
export const MEASURE_OPTIONS = [
  { value: 'usage_guidance', label: t('Indicazioni d’uso'), example: t('rileggere ogni testo prima di usarlo') },
  { value: 'data_restriction', label: t('Divieto di inserire certi dati'), example: t('niente dati dei clienti') },
  { value: 'specific_use_block', label: t('Stop a un uso preciso'), example: t('non usarlo per le risposte ai clienti') },
  { value: 'technical_tool_block', label: t('Blocco tecnico dello strumento') },
];
