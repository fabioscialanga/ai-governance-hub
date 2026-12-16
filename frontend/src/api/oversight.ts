/**
 * Presidio «Sorveglianza umana» (MVP 2, tappa 3). Contratto docs/contratto-api-sorveglianza.md, sorv-0.2.2, realizzato
 * dal backend (i dati finti MSW lo imitano, scostamenti di S.12 compresi). Letture difensive come nel resto dell'app:
 * un campo mancante non rompe le viste; i permessi mancanti valgono «no» (default-deny).
 * Con il presidio spento (o un server che non lo conosce) nessuna chiamata parte: le viste usano useActiveModules().
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client';
import { enc, useInvalidateAll, useKey } from './hooks';
import { asArray, at, bool, isObj, num, str, strings } from './normalize';
import { t } from '../i18n';

/* ---------- Tipi ---------- */

export type SignalLevel = 'attention' | 'alarm';
export interface Signal {
  key: string;
  level: SignalLevel;
  sentence: string;
}

export interface OversightAction {
  kind: string;
  label: string;
  pointId: string | null;
  systemId: string | null;
  taskId: string | null;
  actionId: string | null;
  period: string | null;
  /** audit-0.1.0: la verifica anticipata, se è già avviata in «Verifiche indipendenti» */
  engagementId?: string | null;
}
export interface OversightNextStep {
  heading: string;
  sentence: string;
  primaryAction: OversightAction | null;
  dueDate: string | null;
}

export interface PointRow {
  id: string;
  code: string;
  name: string;
  category: string | null;
  categoryLabel: string | null;
  status: string;
  statusLabel: string | null;
  controlModel: string | null;
  operating: boolean;
  stepLabel: string | null;
  lastPeriod: { period: string; totalCritical: number; reviewed: number } | null;
  signals: Signal[];
  canOpen: boolean;
}

export interface Indicator {
  numerator: number;
  denominator: number;
  period: string | null;
  provenance: 'self_declared' | 'independently_verified' | null;
  lastCheck: { date: string | null; outcome: string | null } | null;
}

export interface SystemOversight {
  systemId: string;
  systemName: string | null; systemShortName?: string | null;
  required: boolean;
  requiredBecause: string | null;
  requiredBecauseLabel: string | null;
  indicator: Indicator | null;
  points: PointRow[];
  timeDataBasis: { registered: boolean; registeredAt: string | null };
  nextStep: OversightNextStep | null;
  permissions: { canCreatePoint: boolean; canOpenPoints: boolean };
}

export interface Assignment {
  id: string;
  userId: string;
  userName: string | null;
  oversightRole: string;
  oversightRoleLabel: string | null;
  tier: string;
  authority: string;
  validFrom: string | null;
  validUntil: string | null;
  qualificationRequired: boolean;
  active: boolean;
  /** sorv-0.3.0 (T-191): false = la persona è disattivata e il suo incarico non conta */
  userActive: boolean;
}

export type ConditionResult = 'satisfied' | 'partial' | 'not_satisfied';
export interface ConditionRow {
  key: string;
  question: string;
  result: ConditionResult | null;
  note: string;
  shiftMinutes: number | null;
  targetPerShift: number | null;
}
export interface AssessmentView {
  version: number | null;
  assessedByName: string | null;
  assessedAt: string | null;
  conditions: ConditionRow[];
  capacity: number | null;
  warnings: string[];
}

export interface PeriodRow {
  period: string;
  totalCritical: number;
  reviewed: number;
  autoWithoutReview: number;
  deviations: number;
  deviationRate: number | null;
  medianReviewSeconds: number | null;
  uncertainCases: number | null;
  uncertainDeviations: number | null;
  /** sorv-0.2.0: motivazioni mancanti o ripetute (≤ esaminate) */
  missingOrRepeatedReasons: number | null;
  estimatedMissedErrors: number | null;
  source: string | null;
  importedAt: string | null;
  version: number;
  signals: Signal[];
}

export interface Tiers {
  threshold?: { rule?: string };
  sample?: { frequency?: string; size?: number };
  uncertainty?: { available?: boolean; rule?: string; note?: string };
}

export interface PointDetail {
  id: string;
  code: string;
  name: string;
  systemId: string;
  systemName: string | null; systemShortName?: string | null;
  systemOwnerName: string | null;
  whereFormed: string;
  affects: string;
  effectType: string | null;
  reversibility: number | null;
  volumePerMonth: number | null;
  automatedWithoutReview: boolean;
  subjectMatter: string | null;
  category: string | null;
  categoryLabel: string | null;
  categoryBasis: string | null;
  categoryRationale: string | null;
  categoryProposal: { category: string; categoryLabel: string | null; basis: string | null; explanation: string } | null;
  controlModel: string | null;
  controlModelLabel: string | null;
  recommendedModel: string | null;
  allowedModels: string[];
  tiers: Tiers | null;
  doubleValidation: boolean;
  suspensionHolderId: string | null;
  suspensionHolderName: string | null;
  technicalDisableAvailable: string | null;
  minReviewSeconds: number | null;
  minReviewSource: string | null;
  knownErrorRate: number | null;
  knownErrorSource: string | null;
  status: string;
  statusLabel: string | null;
  version: number;
  approvedByName: string | null;
  approvedAt: string | null;
  approvalConditions: string[];
  operating: boolean;
  operatingReason: string | null;
  assignments: Assignment[];
  /** sorv-0.3.0 (T-191): avvisi sui revisori (persona disattivata, manca un revisore attivo) */
  reviewerWarnings: string[];
  assessment: AssessmentView | null;
  periods: PeriodRow[];
  nextUpload: { period: string; dueDate: string | null } | null;
  earlyVerification: { actionId: string; code: string; status: string; ownerName: string | null; dueDate: string | null; engagementId?: string | null } | null;
  /** sorv-0.2.2: esito dell'ultima verifica indipendente di effettività (solo con «Verifiche indipendenti» attivo). */
  effectiveness: { checkedAt: string | null; outcome: 'effective' | 'effective_with_findings' | 'not_effective' | null; engagementId: string | null } | null;
  actions: { id: string; code: string; title: string; status: string; statusLabel: string | null; ownerName: string | null; dueDate: string | null }[];
  versions: { version: number; approvedAt: string | null; approvedByName: string | null }[];
  workflow: { currentStep: number | null; steps: { n: number; key: string; label: string; state: string }[] } | null;
  history: { occurredAt: string; actorName: string | null; action: string; summary: string; rationale: string | null }[];
  timeDataBasis: { registered: boolean; registeredAt: string | null; purposeStatement: string | null };
  candidates: { id: string; name: string; role: string }[];
  nextStep: OversightNextStep | null;
  permissions: { canEditIdentify: boolean; canEditDesign: boolean; canAssign: boolean; canAssess: boolean; canRecordMetrics: boolean; canRegisterTimeBasis: boolean };
}

export interface OverviewTodo {
  kind: string;
  heading: string;
  sentence: string;
  systemName: string | null; systemShortName?: string | null;
  systemId: string | null;
  pointId: string | null;
  pointName: string | null;
  taskId: string | null;
  actionId: string | null;
  engagementId?: string | null;
  dueDate: string | null;
  /** 0.10.0: che cosa succede dopo, per tipo (dal server) */
  whatHappensNext?: string | null;
}
export interface OverviewSystem {
  systemId: string;
  systemName: string | null; systemShortName?: string | null;
  ownerName: string | null;
  requiredBecause: string | null;
  requiredBecauseLabel: string | null;
  level: 'alarm' | 'todo' | 'attention' | 'ok';
  sentence: string;
  operating: boolean;
  points: PointRow[];
  nextUpload: { period: string; dueDate: string | null } | null;
}
export interface Overview {
  period: string | null;
  todo: OverviewTodo[];
  systems: OverviewSystem[];
  indicators: { code: string; label: string; numerator: number | null; denominator: number | null; value: number | null; note: string | null; provenance: string | null }[];
  thresholds: { timeAttentionFactor: number | null; deviationAttentionShare: number | null; deviationAlarmShare: number | null; note: string | null };
  timeDataBasis: { registered: boolean; scope: string | null; registeredAt: string | null; registeredByName: string | null; workersInformedAt: string | null; documentTitle: string | null; purposeStatement: string | null };
  /** sorv-0.2.1: null per chi non ha la lettura piena (solo CAIO, Compliance, Security e Auditor la leggono) */
  internalPolicy: InternalPolicy | null;
  permissions: { canOpenPoints: boolean; canRegisterTimeBasis: boolean; canEditInternalPolicy: boolean };
}

/**
 * Policy interna di sorveglianza (D2, sorv-0.2.1): l'elenco COMPLETO degli impieghi segnati, anche quelli già nel
 * perimetro per legge (la PUT sostituisce l'elenco intero: si parte da `systemIds`), con nota, chi e quando.
 */
export interface InternalPolicy {
  systemIds: string[];
  systems: { id: string; code: string | null; name: string; requiredBecause: string | null }[];
  note: string | null;
  updatedByName: string | null;
  updatedAt: string | null;
}

/* ---------- Normalizzazione ---------- */

const signals = (v: unknown): Signal[] =>
  asArray(v)
    .filter(isObj)
    .map((s) => ({ key: str(s, 'key') ?? '', level: str(s, 'level') === 'alarm' ? 'alarm' : 'attention', sentence: str(s, 'sentence') ?? '' }) as Signal)
    .filter((s) => s.sentence);

function action(v: unknown): OversightAction | null {
  if (!isObj(v) || !str(v, 'kind')) return null;
  return { kind: str(v, 'kind') ?? '', label: str(v, 'label') ?? t('Apri'), pointId: str(v, 'pointId'), systemId: str(v, 'systemId'), taskId: str(v, 'taskId'), actionId: str(v, 'actionId'), period: str(v, 'period'), engagementId: str(v, 'engagementId') };
}
function nextStep(v: unknown): OversightNextStep | null {
  if (!isObj(v) || !str(v, 'heading')) return null;
  return { heading: str(v, 'heading') ?? '', sentence: str(v, 'sentence') ?? '', primaryAction: action(at(v, 'primaryAction')), dueDate: str(v, 'dueDate') };
}
function pointRow(p: unknown): PointRow {
  const lp = at(p, 'lastPeriod');
  return {
    id: str(p, 'id') ?? '', code: str(p, 'code') ?? '', name: str(p, 'name') ?? '', category: str(p, 'category'), categoryLabel: str(p, 'categoryLabel'),
    status: str(p, 'status') ?? 'draft', statusLabel: str(p, 'statusLabel'), controlModel: str(p, 'controlModel'), operating: bool(p, 'operating') === true, stepLabel: str(p, 'stepLabel'),
    lastPeriod: isObj(lp) ? { period: str(lp, 'period') ?? '', totalCritical: num(lp, 'totalCritical') ?? 0, reviewed: num(lp, 'reviewed') ?? 0 } : null,
    signals: signals(at(p, 'signals')), canOpen: bool(p, 'canOpen') !== false,
  };
}
function indicator(v: unknown): Indicator | null {
  if (!isObj(v)) return null;
  const pv = str(v, 'provenance');
  const lc = at(v, 'lastCheck');
  return {
    numerator: num(v, 'numerator') ?? 0, denominator: num(v, 'denominator') ?? 0, period: str(v, 'period'),
    provenance: pv === 'self_declared' || pv === 'independently_verified' ? pv : null,
    lastCheck: isObj(lc) ? { date: str(lc, 'date'), outcome: str(lc, 'outcome') } : null,
  };
}
export function normalizeSystemOversight(v: unknown): SystemOversight {
  return {
    systemId: str(v, 'systemId') ?? '', systemName: str(v, 'systemName'), systemShortName: str(v, 'systemShortName'), required: bool(v, 'required') === true, requiredBecause: str(v, 'requiredBecause'), requiredBecauseLabel: str(v, 'requiredBecauseLabel'),
    indicator: indicator(at(v, 'indicator')), points: asArray(at(v, 'points')).filter(isObj).map(pointRow),
    timeDataBasis: { registered: bool(v, 'timeDataBasis.registered') === true, registeredAt: str(v, 'timeDataBasis.registeredAt') },
    nextStep: nextStep(at(v, 'nextStep')),
    permissions: { canCreatePoint: bool(v, 'permissions.canCreatePoint') === true, canOpenPoints: bool(v, 'permissions.canOpenPoints') === true },
  };
}
function assessment(v: unknown): AssessmentView | null {
  if (!isObj(v)) return null;
  return {
    version: num(v, 'version'), assessedByName: str(v, 'assessedByName'), assessedAt: str(v, 'assessedAt'),
    conditions: asArray(at(v, 'conditions')).filter(isObj).map((c) => {
      const r = str(c, 'result');
      return { key: str(c, 'key') ?? '', question: str(c, 'question') ?? '', result: r === 'satisfied' || r === 'partial' || r === 'not_satisfied' ? r : null, note: str(c, 'note') ?? '', shiftMinutes: num(c, 'shiftMinutes'), targetPerShift: num(c, 'targetPerShift') };
    }),
    capacity: num(v, 'capacity'), warnings: strings(at(v, 'warnings')),
  };
}
export function normalizePoint(v: unknown): PointDetail {
  const cp = at(v, 'categoryProposal');
  const wf = at(v, 'workflow');
  const ev = at(v, 'earlyVerification');
  const ef = at(v, 'effectiveness');
  const efOutcome = str(ef, 'outcome');
  const nu = at(v, 'nextUpload');
  const tiers = at(v, 'tiers');
  return {
    id: str(v, 'id') ?? '', code: str(v, 'code') ?? '', name: str(v, 'name') ?? '', systemId: str(v, 'systemId') ?? '', systemName: str(v, 'systemName'), systemShortName: str(v, 'systemShortName'), systemOwnerName: str(v, 'systemOwnerName'),
    whereFormed: str(v, 'whereFormed') ?? '', affects: str(v, 'affects') ?? '', effectType: str(v, 'effectType'), reversibility: num(v, 'reversibility'), volumePerMonth: num(v, 'volumePerMonth'),
    automatedWithoutReview: bool(v, 'automatedWithoutReview') === true, subjectMatter: str(v, 'subjectMatter'),
    category: str(v, 'category'), categoryLabel: str(v, 'categoryLabel'), categoryBasis: str(v, 'categoryBasis'), categoryRationale: str(v, 'categoryRationale'),
    categoryProposal: isObj(cp) ? { category: str(cp, 'category') ?? '', categoryLabel: str(cp, 'categoryLabel'), basis: str(cp, 'basis'), explanation: str(cp, 'explanation') ?? '' } : null,
    controlModel: str(v, 'controlModel'), controlModelLabel: str(v, 'controlModelLabel'), recommendedModel: str(v, 'recommendedModel'), allowedModels: strings(at(v, 'allowedModels')),
    tiers: isObj(tiers) ? (tiers as Tiers) : null,
    doubleValidation: bool(v, 'doubleValidation') === true, suspensionHolderId: str(v, 'suspensionHolderId'), suspensionHolderName: str(v, 'suspensionHolderName'),
    technicalDisableAvailable: str(v, 'technicalDisableAvailable'), minReviewSeconds: num(v, 'minReviewSeconds.ordinary'), minReviewSource: str(v, 'minReviewSource'),
    knownErrorRate: num(v, 'knownErrorRate'), knownErrorSource: str(v, 'knownErrorSource'),
    status: str(v, 'status') ?? 'draft', statusLabel: str(v, 'statusLabel'), version: num(v, 'version') ?? 1, approvedByName: str(v, 'approvedByName'), approvedAt: str(v, 'approvedAt'),
    approvalConditions: strings(at(v, 'approvalConditions')), operating: bool(v, 'operating') === true, operatingReason: str(v, 'operatingReason'),
    assignments: asArray(at(v, 'assignments')).filter(isObj).map((a) => ({
      id: str(a, 'id') ?? '', userId: str(a, 'userId') ?? '', userName: str(a, 'userName'), oversightRole: str(a, 'oversightRole') ?? '', oversightRoleLabel: str(a, 'oversightRoleLabel'),
      tier: str(a, 'tier') ?? 'all', authority: str(a, 'authority') ?? '', validFrom: str(a, 'validFrom'), validUntil: str(a, 'validUntil'), qualificationRequired: bool(a, 'qualificationRequired') === true, active: bool(a, 'active') !== false,
      userActive: bool(a, 'userActive') !== false,
    })),
    reviewerWarnings: strings(at(v, 'reviewerWarnings')),
    assessment: assessment(at(v, 'assessment')),
    periods: asArray(at(v, 'periods')).filter(isObj).map((m) => ({
      period: str(m, 'period') ?? '', totalCritical: num(m, 'totalCritical') ?? 0, reviewed: num(m, 'reviewed') ?? 0, autoWithoutReview: num(m, 'autoWithoutReview') ?? 0, deviations: num(m, 'deviations') ?? 0,
      deviationRate: num(m, 'deviationRate'), medianReviewSeconds: num(m, 'medianReviewSeconds.ordinary'), uncertainCases: num(m, 'uncertainCases'), uncertainDeviations: num(m, 'uncertainDeviations'), missingOrRepeatedReasons: num(m, 'missingOrRepeatedReasons'),
      estimatedMissedErrors: num(m, 'estimatedMissedErrors'), source: str(m, 'source'), importedAt: str(m, 'importedAt'), version: num(m, 'version') ?? 1, signals: signals(at(m, 'signals')),
    })),
    nextUpload: isObj(nu) ? { period: str(nu, 'period') ?? '', dueDate: str(nu, 'dueDate') } : null,
    earlyVerification: isObj(ev) ? { actionId: str(ev, 'actionId') ?? '', code: str(ev, 'code') ?? '', status: str(ev, 'status') ?? '', ownerName: str(ev, 'ownerName'), dueDate: str(ev, 'dueDate'), engagementId: str(ev, 'engagementId') } : null,
    effectiveness: isObj(ef)
      ? { checkedAt: str(ef, 'checkedAt'), outcome: efOutcome === 'effective' || efOutcome === 'effective_with_findings' || efOutcome === 'not_effective' ? efOutcome : null, engagementId: str(ef, 'engagementId') }
      : null,
    actions: asArray(at(v, 'actions')).filter(isObj).map((a) => ({ id: str(a, 'id') ?? '', code: str(a, 'code') ?? '', title: str(a, 'title') ?? '', status: str(a, 'status') ?? '', statusLabel: str(a, 'statusLabel'), ownerName: str(a, 'ownerName'), dueDate: str(a, 'dueDate') })),
    versions: asArray(at(v, 'versions')).filter(isObj).map((x) => ({ version: num(x, 'version') ?? 1, approvedAt: str(x, 'approvedAt'), approvedByName: str(x, 'approvedByName') })),
    workflow: isObj(wf) ? { currentStep: num(wf, 'currentStep'), steps: asArray(at(wf, 'steps')).filter(isObj).map((s) => ({ n: num(s, 'n') ?? 0, key: str(s, 'key') ?? '', label: str(s, 'label') ?? '', state: str(s, 'state') ?? 'todo' })) } : null,
    history: asArray(at(v, 'history')).filter(isObj).map((h) => ({ occurredAt: str(h, 'occurredAt') ?? '', actorName: str(h, 'actorName'), action: str(h, 'action') ?? '', summary: str(h, 'summary') ?? '', rationale: str(h, 'rationale') })),
    timeDataBasis: { registered: bool(v, 'timeDataBasis.registered') === true, registeredAt: str(v, 'timeDataBasis.registeredAt'), purposeStatement: str(v, 'timeDataBasis.purposeStatement') },
    candidates: asArray(at(v, 'candidates')).filter(isObj).map((c) => ({ id: str(c, 'id') ?? '', name: str(c, 'name') ?? '', role: str(c, 'role') ?? '' })),
    nextStep: nextStep(at(v, 'nextStep')),
    permissions: {
      canEditIdentify: bool(v, 'permissions.canEditIdentify') === true, canEditDesign: bool(v, 'permissions.canEditDesign') === true, canAssign: bool(v, 'permissions.canAssign') === true,
      canAssess: bool(v, 'permissions.canAssess') === true, canRecordMetrics: bool(v, 'permissions.canRecordMetrics') === true, canRegisterTimeBasis: bool(v, 'permissions.canRegisterTimeBasis') === true,
    },
  };
}
export function normalizeOverview(v: unknown): Overview {
  return {
    period: str(v, 'period'),
    todo: asArray(at(v, 'todo')).filter(isObj).map((x) => ({
      kind: str(x, 'kind') ?? '', heading: str(x, 'heading') ?? '', sentence: str(x, 'sentence') ?? '', systemName: str(x, 'systemName'), systemShortName: str(x, 'systemShortName'), systemId: str(x, 'systemId'), pointId: str(x, 'pointId'),
      pointName: str(x, 'pointName'), taskId: str(x, 'taskId'), actionId: str(x, 'actionId'), engagementId: str(x, 'engagementId'), dueDate: str(x, 'dueDate'),
      whatHappensNext: str(x, 'whatHappensNext'),
    })),
    systems: asArray(at(v, 'systems')).filter(isObj).map((s) => {
      const lv = str(s, 'level');
      const nu = at(s, 'nextUpload');
      return {
        systemId: str(s, 'systemId') ?? '', systemName: str(s, 'systemName'), systemShortName: str(s, 'systemShortName'), ownerName: str(s, 'ownerName'), requiredBecause: str(s, 'requiredBecause'), requiredBecauseLabel: str(s, 'requiredBecauseLabel'),
        level: lv === 'alarm' || lv === 'todo' || lv === 'attention' ? lv : 'ok', sentence: str(s, 'sentence') ?? '', operating: bool(s, 'operating') === true,
        points: asArray(at(s, 'points')).filter(isObj).map(pointRow), nextUpload: isObj(nu) ? { period: str(nu, 'period') ?? '', dueDate: str(nu, 'dueDate') } : null,
      };
    }),
    indicators: asArray(at(v, 'indicators')).filter(isObj).map((i) => ({ code: str(i, 'code') ?? '', label: str(i, 'label') ?? '', numerator: num(i, 'numerator'), denominator: num(i, 'denominator'), value: num(i, 'value'), note: str(i, 'note'), provenance: str(i, 'provenance') })),
    thresholds: { timeAttentionFactor: num(v, 'thresholds.timeAttentionFactor'), deviationAttentionShare: num(v, 'thresholds.deviationAttentionShare'), deviationAlarmShare: num(v, 'thresholds.deviationAlarmShare'), note: str(v, 'thresholds.note') },
    timeDataBasis: {
      registered: bool(v, 'timeDataBasis.registered') === true, scope: str(v, 'timeDataBasis.scope'), registeredAt: str(v, 'timeDataBasis.registeredAt'), registeredByName: str(v, 'timeDataBasis.registeredByName'),
      workersInformedAt: str(v, 'timeDataBasis.workersInformedAt'), documentTitle: str(v, 'timeDataBasis.documentTitle'), purposeStatement: str(v, 'timeDataBasis.purposeStatement'),
    },
    internalPolicy: normalizeInternalPolicy(at(v, 'internalPolicy')),
    permissions: {
      canOpenPoints: bool(v, 'permissions.canOpenPoints') === true, canRegisterTimeBasis: bool(v, 'permissions.canRegisterTimeBasis') === true,
      canEditInternalPolicy: bool(v, 'permissions.canEditInternalPolicy') === true,
    },
  };
}
export function normalizeInternalPolicy(v: unknown): InternalPolicy | null {
  if (!isObj(v)) return null;
  const systems = asArray(at(v, 'systems')).filter(isObj).map((s) => ({ id: (str(s, 'id') ?? '').toLowerCase(), code: str(s, 'code'), name: str(s, 'name') ?? t('Impiego'), requiredBecause: str(s, 'requiredBecause') })).filter((s) => s.id);
  const ids = strings(at(v, 'systemIds')).map((x) => x.toLowerCase());
  return { systemIds: [...new Set(ids)], systems, note: str(v, 'note'), updatedByName: str(v, 'updatedByName'), updatedAt: str(v, 'updatedAt') };
}

/* ---------- sorv-0.3.1 (T-195): approvazioni del vertice di riserva ---------- */

export interface BoardFallbackCase {
  versionId: string;
  decisionPointId: string;
  code: string | null;
  name: string;
  version: number | null;
  systemId: string | null;
  systemName: string | null; systemShortName?: string | null;
  approvedAt: string | null;
  approvedByName: string | null;
  decisionAction: string | null;
  /** caio_designed · caio_assessed · other */
  reason: string;
  reasonLabel: string | null;
}
/** GET /oversight/board-fallbacks: ultimi 12 mesi. */
export interface BoardFallbacks {
  periodFrom: string | null;
  periodTo: string | null;
  approvals: number;
  byBoard: number;
  caioDesigned: number;
  share: number | null;
  sentence: string;
  cases: BoardFallbackCase[];
}
/** Il campo `boardFallback` del riquadro `oversight` di GET /dashboard. */
export interface DashboardBoardFallback {
  caioDesigned: number;
  byBoard: number;
  approvals: number;
  share: number | null;
  periodFrom: string | null;
}
export function normalizeBoardFallbacks(v: unknown): BoardFallbacks {
  return {
    periodFrom: str(v, 'periodFrom'), periodTo: str(v, 'periodTo'), approvals: num(v, 'approvals') ?? 0, byBoard: num(v, 'byBoard') ?? 0, caioDesigned: num(v, 'caioDesigned') ?? 0,
    share: num(v, 'share'), sentence: str(v, 'sentence') ?? '',
    cases: asArray(at(v, 'cases')).filter(isObj).map((c) => ({
      versionId: str(c, 'versionId') ?? `${str(c, 'decisionPointId') ?? ''}:${num(c, 'version') ?? ''}`, decisionPointId: str(c, 'decisionPointId') ?? '', code: str(c, 'code'), name: str(c, 'name') ?? t('Punto decisionale'),
      version: num(c, 'version'), systemId: str(c, 'systemId'), systemName: str(c, 'systemName'), systemShortName: str(c, 'systemShortName'), approvedAt: str(c, 'approvedAt'), approvedByName: str(c, 'approvedByName'),
      decisionAction: str(c, 'decisionAction'), reason: str(c, 'reason') ?? 'other', reasonLabel: str(c, 'reasonLabel'),
    })),
  };
}
/** Assente o malformato (server sorv-0.3.0) → null: il riquadro non ne parla. */
export function normalizeDashboardBoardFallback(v: unknown): DashboardBoardFallback | null {
  if (!isObj(v)) return null;
  return { caioDesigned: num(v, 'caioDesigned') ?? 0, byBoard: num(v, 'byBoard') ?? 0, approvals: num(v, 'approvals') ?? 0, share: num(v, 'share'), periodFrom: str(v, 'periodFrom') };
}

/* ---------- Letture ---------- */

/** sorv-0.3.1: per CAIO, Compliance, Security, auditor e vertice (gli altri ricevono 403: non chiamare). */
export function useBoardFallbacks(enabledFlag = true) {
  const { key, enabled } = useKey('oversight', 'board-fallbacks');
  return useQuery({ queryKey: key, enabled: enabled && enabledFlag, queryFn: async ({ signal }) => normalizeBoardFallbacks(await apiRequest<unknown>('/oversight/board-fallbacks', { signal })) });
}

export function useOversightOverview(enabledFlag = true) {
  const { key, enabled } = useKey('oversight');
  return useQuery({ queryKey: key, enabled: enabled && enabledFlag, queryFn: async ({ signal }) => normalizeOverview(await apiRequest<unknown>('/oversight', { signal })) });
}
export function useSystemOversight(systemId: string | undefined, enabledFlag = true) {
  const { key, enabled } = useKey('oversight', 'system', systemId);
  return useQuery({ queryKey: key, enabled: enabled && !!systemId && enabledFlag, queryFn: async ({ signal }) => normalizeSystemOversight(await apiRequest<unknown>(`/systems/${enc(systemId)}/oversight`, { signal })) });
}
export function useDecisionPoint(id: string | undefined) {
  const { key, enabled } = useKey('oversight', 'point', id);
  return useQuery({ queryKey: key, enabled: enabled && !!id, queryFn: async ({ signal }) => normalizePoint(await apiRequest<unknown>(`/decision-points/${enc(id)}`, { signal })) });
}

/**
 * sorv-0.3.0 (T-190): riepilogo per decidere l'approvazione (`GET /decision-points/:id/approval-brief`). Il vertice lo
 * apre solo quando gli spetta l'approvazione di riserva; contiene solo ciò che serve a decidere (niente documenti).
 */
export interface ApprovalBrief {
  pointId: string;
  code: string;
  name: string;
  systemId: string;
  systemName: string | null; systemShortName?: string | null;
  systemOwnerName: string | null;
  whereFormed: string;
  affects: string;
  effectType: string | null;
  reversibility: number | null;
  volumePerMonth: number | null;
  automatedWithoutReview: boolean;
  category: string | null;
  categoryLabel: string | null;
  categoryRationale: string | null;
  controlModel: string | null;
  controlModelLabel: string | null;
  tiers: Tiers | null;
  doubleValidation: boolean;
  suspensionHolderName: string | null;
  technicalDisableAvailable: string | null;
  minReviewSeconds: number | null;
  minReviewSource: string | null;
  knownErrorRate: number | null;
  knownErrorSource: string | null;
  status: string;
  statusLabel: string | null;
  version: number;
  designRound: number;
  reviewers: { userName: string | null; oversightRole: string; oversightRoleLabel: string | null }[];
  assessment: (Omit<AssessmentView, 'conditions'> & { conditions: (AssessmentView['conditions'][number] & { hasEvidence: boolean })[] }) | null;
  contributors: { designers: string[]; assessors: string[] };
  approval: { taskId: string; assigneeName: string | null; dueDate: string | null; mode: 'ordinary' | 'board' | 'custodian'; reason: string | null; sentence: string | null } | null;
  history: { occurredAt: string; actorName: string | null; action: string; summary: string }[];
}
export function normalizeApprovalBrief(v: unknown): ApprovalBrief {
  const tiers = at(v, 'tiers');
  const ap = at(v, 'approval');
  const mode = str(ap, 'mode');
  const as = assessment(at(v, 'assessment'));
  const rawConds = asArray(at(v, 'assessment.conditions')).filter(isObj);
  return {
    pointId: str(v, 'pointId') ?? '', code: str(v, 'code') ?? '', name: str(v, 'name') ?? '', systemId: str(v, 'systemId') ?? '', systemName: str(v, 'systemName'), systemShortName: str(v, 'systemShortName'), systemOwnerName: str(v, 'systemOwnerName'),
    whereFormed: str(v, 'whereFormed') ?? '', affects: str(v, 'affects') ?? '', effectType: str(v, 'effectType'), reversibility: num(v, 'reversibility'), volumePerMonth: num(v, 'volumePerMonth'),
    automatedWithoutReview: bool(v, 'automatedWithoutReview') === true,
    category: str(v, 'category'), categoryLabel: str(v, 'categoryLabel'), categoryRationale: str(v, 'categoryRationale'),
    controlModel: str(v, 'controlModel'), controlModelLabel: str(v, 'controlModelLabel'), tiers: isObj(tiers) ? (tiers as Tiers) : null, doubleValidation: bool(v, 'doubleValidation') === true,
    suspensionHolderName: str(v, 'suspensionHolderName'), technicalDisableAvailable: str(v, 'technicalDisableAvailable'),
    minReviewSeconds: num(v, 'minReviewSeconds.ordinary'), minReviewSource: str(v, 'minReviewSource'), knownErrorRate: num(v, 'knownErrorRate'), knownErrorSource: str(v, 'knownErrorSource'),
    status: str(v, 'status') ?? '', statusLabel: str(v, 'statusLabel'), version: num(v, 'version') ?? 1, designRound: num(v, 'designRound') ?? 1,
    reviewers: asArray(at(v, 'reviewers')).filter(isObj).map((r) => ({ userName: str(r, 'userName'), oversightRole: str(r, 'oversightRole') ?? '', oversightRoleLabel: str(r, 'oversightRoleLabel') })),
    assessment: as ? { ...as, conditions: as.conditions.map((c, i) => ({ ...c, hasEvidence: bool(rawConds[i], 'hasEvidence') === true })) } : null,
    contributors: { designers: strings(at(v, 'contributors.designers')), assessors: strings(at(v, 'contributors.assessors')) },
    approval: isObj(ap)
      ? { taskId: str(ap, 'taskId') ?? '', assigneeName: str(ap, 'assigneeName'), dueDate: str(ap, 'dueDate'), mode: mode === 'board' || mode === 'custodian' ? mode : 'ordinary', reason: str(ap, 'reason'), sentence: str(ap, 'sentence') }
      : null,
    history: asArray(at(v, 'history')).filter(isObj).map((h) => ({ occurredAt: str(h, 'occurredAt') ?? '', actorName: str(h, 'actorName'), action: str(h, 'action') ?? '', summary: str(h, 'summary') ?? '' })),
  };
}
export function useApprovalBrief(id: string | undefined) {
  const { key, enabled } = useKey('oversight', 'approval-brief', id);
  return useQuery({ queryKey: key, enabled: enabled && !!id, retry: false, queryFn: async ({ signal }) => normalizeApprovalBrief(await apiRequest<unknown>(`/decision-points/${enc(id)}/approval-brief`, { signal })) });
}

/* ---------- Scritture ---------- */

/** Dopo una scrittura si rileggono sorveglianza, attività, azioni e la scheda dell'impiego. */
export function useOversightInvalidate() {
  const qc = useQueryClient();
  const all = useInvalidateAll();
  return () => {
    for (const k of ['oversight', 'actions', 'notifications', 'system']) void qc.invalidateQueries({ queryKey: [k] });
    all();
  };
}
function useWrite<TVars, TOut = unknown>(fn: (v: TVars) => Promise<TOut>) {
  const invalidate = useOversightInvalidate();
  return useMutation({ mutationFn: fn, onSuccess: invalidate });
}
/** I corpi sono a schema chiuso: si tolgono i campi vuoti. */
const clean = <T extends object>(v: T) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== ''));

export interface IdentifyInput {
  name: string;
  whereFormed: string;
  affects: string;
  effectType: string;
  reversibility: number;
  volumePerMonth?: number;
  automatedWithoutReview?: boolean;
  subjectMatter?: string;
}
/**
 * sorv-0.2.2 (T-180): quando nessuno può approvare, l'attività la custodisce un CAIO. Questo ricalcola chi può approvare
 * (per esempio dopo aver aggiunto un CAIO). Solo il CAIO; 409 POINT_LOCKED se il punto non è in approvazione.
 */
export function useRecomputeApprover(pointId: string) {
  return useWrite(async (): Promise<{ changed: boolean; point: PointDetail }> => {
    const r = await apiRequest<unknown>(`/decision-points/${enc(pointId)}/recompute-approver`, { method: 'POST', body: {} });
    return { changed: bool(r, 'changed') === true, point: normalizePoint(at(r, 'decisionPoint')) };
  });
}
export function useCreatePoint(systemId: string) {
  return useWrite(async (v: IdentifyInput) => {
    const r = await apiRequest<unknown>(`/systems/${enc(systemId)}/decision-points`, { method: 'POST', body: clean(v) });
    return normalizePoint(at(r, 'decisionPoint'));
  });
}
export function useUpdatePoint(id: string) {
  return useWrite(async (v: Partial<IdentifyInput> & { category?: string; categoryRationale?: string }) => normalizePoint(await apiRequest<unknown>(`/decision-points/${enc(id)}`, { method: 'PATCH', body: clean(v) })));
}
export interface DesignInput {
  controlModel: string;
  tiers?: Tiers | null;
  doubleValidation: boolean;
  suspensionHolderId?: string | null;
  technicalDisableAvailable?: string | null;
  minReviewSeconds?: { ordinary: number } | null;
  minReviewSource?: string | null;
  knownErrorRate?: number | null;
  knownErrorSource?: string | null;
}
export function useSaveDesign(id: string) {
  return useWrite(async (v: DesignInput) => normalizePoint(await apiRequest<unknown>(`/decision-points/${enc(id)}/design`, { method: 'PUT', body: clean(v) })));
}
export interface AssignmentInput {
  userId: string;
  oversightRole: string;
  tier: string;
  authority: string;
  validFrom: string;
  qualificationRequired: boolean;
}
export function useAddAssignment(pointId: string) {
  return useWrite(async (v: AssignmentInput) => apiRequest<unknown>(`/decision-points/${enc(pointId)}/assignments`, { method: 'POST', body: v }));
}
export function useEndAssignment() {
  return useWrite(async (v: { id: string; validUntil: string }) => apiRequest<unknown>(`/oversight-assignments/${enc(v.id)}`, { method: 'PATCH', body: { validUntil: v.validUntil } }));
}
export interface ConditionInput {
  result: ConditionResult;
  note: string;
}
export interface AssessmentInput {
  competence: ConditionInput;
  authority: ConditionInput;
  timeAndLoad: ConditionInput & { shiftMinutes?: number; targetPerShift?: number };
  traceability: ConditionInput;
}
export function useSaveAssessment(pointId: string) {
  return useWrite(async (v: AssessmentInput) => {
    const r = await apiRequest<unknown>(`/decision-points/${enc(pointId)}/assessment`, { method: 'PUT', body: v });
    return { capacity: num(r, 'capacity'), warnings: strings(at(r, 'warnings')) };
  });
}
/** Completa il passo corrente (POST /tasks/:id/complete): il server verifica le condizioni. */
export function useCompleteStep() {
  return useWrite(async (v: { taskId: string; rationale?: string }) => apiRequest<unknown>(`/tasks/${enc(v.taskId)}/complete`, { method: 'POST', body: v.rationale ? { rationale: v.rationale } : {} }));
}
export interface MetricsInput {
  period: string;
  totalCritical: number;
  reviewed: number;
  autoWithoutReview: number;
  deviations: number;
  medianReviewSeconds?: { ordinary: number };
  uncertainCases?: number;
  uncertainDeviations?: number;
  missingOrRepeatedReasons?: number;
}
export interface MetricsResult {
  period: string;
  signals: Signal[];
  actionsCreated: { id: string; code: string; kind: string | null }[];
}
export function useRecordMetrics(pointId: string) {
  return useWrite(async (v: MetricsInput): Promise<MetricsResult> => {
    const r = await apiRequest<unknown>(`/decision-points/${enc(pointId)}/metrics`, { method: 'POST', body: clean(v) });
    return { period: str(r, 'metrics.period') ?? v.period, signals: signals(at(r, 'signals')), actionsCreated: asArray(at(r, 'actionsCreated')).filter(isObj).map((a) => ({ id: str(a, 'id') ?? '', code: str(a, 'code') ?? '', kind: str(a, 'kind') })) };
  });
}
export function useImportMetrics() {
  return useWrite(async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    const r = await apiRequest<unknown>('/oversight/metrics/import', { method: 'POST', body: form });
    return { imported: num(r, 'imported') ?? 0, rejected: asArray(at(r, 'rejected')).filter(isObj).map((x) => ({ line: num(x, 'line') ?? 0, reason: str(x, 'reason') ?? '' })) };
  });
}
export function useRegisterTimeBasis() {
  return useWrite(async (v: { file: File; title: string; workersInformedAt: string; scope: 'tenant' | 'system'; systemId?: string }) => {
    const form = new FormData();
    form.append('file', v.file);
    form.append('title', v.title);
    const doc = await apiRequest<unknown>('/oversight/documents', { method: 'POST', body: form });
    return apiRequest<unknown>('/settings/oversight/time-data-basis', { method: 'PUT', body: clean({ scope: v.scope, systemId: v.systemId, documentId: str(doc, 'documentId') ?? '', workersInformedAt: v.workersInformedAt }) });
  });
}

/** Limite del CSV dei dati mensili (S.12, punto 12): oltre, il server rifiuta il file (400; oltre il limite generale 413). */
export const CSV_MAX_BYTES = 512 * 1024;
export const CSV_MAX_ROWS = 500;

/**
 * Lettura della policy interna (sorv-0.2.1, GET /settings/oversight/internal-policy): CAIO, Compliance, Security e
 * Auditor; gli altri ruoli ricevono 403. Il permesso di cambiarla lo decide il server (`canEditInternalPolicy`).
 */
export function useInternalPolicy(enabledFlag = true) {
  const { key, enabled } = useKey('oversight', 'internal-policy');
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFlag,
    queryFn: async ({ signal }) => {
      const r = await apiRequest<unknown>('/settings/oversight/internal-policy', { signal });
      return { internalPolicy: normalizeInternalPolicy(at(r, 'internalPolicy')) ?? { systemIds: [], systems: [], note: null, updatedByName: null, updatedAt: null }, canEdit: bool(r, 'permissions.canEditInternalPolicy') === true };
    },
  });
}
/**
 * Policy interna (D2): impieghi nel perimetro della sorveglianza anche se non incidono su persone e non sono ad alto
 * rischio. `PUT /settings/oversight/internal-policy` sostituisce l'elenco intero (CAIO e Compliance) e risponde con la
 * vista completa (sorv-0.2.1). Con una sessione vera non recente il server chiede di confermare l'identità
 * (403 `REAUTH_REQUIRED`): ci pensa apiRequest, che apre la finestra e ripete la richiesta.
 */
export function useSetInternalPolicy() {
  return useWrite(async (v: { systemIds: string[]; note: string | null }): Promise<InternalPolicy | null> => {
    const r = await apiRequest<unknown>('/settings/oversight/internal-policy', { method: 'PUT', body: { systemIds: v.systemIds, note: v.note } });
    return normalizeInternalPolicy(at(r, 'internalPolicy'));
  });
}
