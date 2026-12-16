/**
 * Presidio «Fornitori» (MVP 2, tappa 2). Forme da docs/contratto-api.md, sezione AF (0.9.0), 0.9.1 e 0.9.2, verificate
 * contro il backend reale (backend/src/vendors/view.ts, history.ts, renewal.ts). Letture difensive come nel resto
 * dell'app: un campo mancante non rompe le viste; i permessi mancanti valgono «no» (default-deny).
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiRequest, downloadFile } from './client';
import { enc, useInvalidateAll, useKey } from './hooks';
import { asArray, at, bool, isObj, normalizeAudit, num, str, strings } from './normalize';
import type { WorkflowStep } from './types';
import { t } from '../i18n';

/** Stato esplicito della verifica di un impiego servito (0.9.2). null = non visibile a chi guarda (T-148). */
export type AssessmentState = 'not_started' | 'in_progress' | 'in_decision' | 'decided' | 'expired';
const ASSESSMENT_STATES: AssessmentState[] = ['not_started', 'in_progress', 'in_decision', 'decided', 'expired'];
const assessmentState = (v: unknown): AssessmentState | null => {
  const s = str(v, 'assessmentState');
  return s && (ASSESSMENT_STATES as string[]).includes(s) ? (s as AssessmentState) : null;
};

export interface VendorDocument {
  id: string;
  title: string;
  kind: string | null;
  provenance: string | null;
  purpose: string | null;
  ownerId: string | null;
  filename: string | null;
  uploadedByName: string | null;
  uploadedAt: string | null;
}

/* ---------- Tipi ---------- */

export interface VendorAction {
  kind: string;
  label: string;
  taskId: string | null;
  disputeId: string | null;
  contractId: string | null;
  assessmentId: string | null;
  systemId: string | null;
}

export interface VendorNextStep {
  heading: string;
  sentence: string;
  primaryAction: VendorAction | null;
}

export interface VendorListItem {
  id: string;
  name: string;
  kind: string;
  kindLabel: string | null;
  criticality: string | null;
  status: string;
  relationshipOwnerId: string | null;
  relationshipOwnerName: string | null;
  servedSystems: { systemId: string; name: string; assessmentState: AssessmentState | null; assessmentStateLabel: string | null }[];
  nextStep: { label: string; dueDate: string | null; actorName: string | null; isMine: boolean } | null;
  statusSentence: string;
  badges: string[];
  /** 0.10.0: i segnali che toccano davvero a chi guarda (gli altri sono solo informazioni sul fornitore) */
  myBadges?: string[] | null;
  /** 0.10.0: che cosa succede dopo, dal segnale più urgente (dal server) */
  whatHappensNext?: string | null;
  hasOpenWork: boolean;
  /** 0.9.2: c'è almeno un'attività aperta del fornitore assegnata a chi guarda. */
  myTurn: boolean;
  myOpenTasks: number;
}

export interface Badge {
  code: string;
  label: string;
}

export interface Clause {
  family: string;
  label: string;
  expectedNumbers: string | null;
  /** false = famiglia non ancora registrata per il contratto (riga vuota del server). */
  recorded: boolean;
  present: string | null;
  numericTerms: Record<string, string | number>;
  articleRef: string | null;
  enforceable: boolean | null;
  enforceableProposed: boolean | null;
  enforceableRationale: string | null;
  lastExercisedAt: string | null;
  neverExercised: boolean;
  badge: Badge | null;
  badges: string[];
  note: string | null;
}

export interface Measurement {
  id: string;
  slaId: string | null;
  period: string;
  vendorValue: number | null;
  ownValue: number | null;
  measuredAt: string | null;
  sourceNote: string | null;
  breach: boolean;
  breachBasis: string | null;
  deviation: number | null;
  reconciled: boolean | null;
  contestDueDate: string | null;
  disputeId: string | null;
}

export interface Sla {
  id: string;
  contractId: string | null;
  systemId: string | null;
  family: string;
  familyLabel: string | null;
  metric: string;
  definition: string | null;
  threshold: { value: number; unit: string | null; direction: 'min' | 'max' } | null;
  method: string | null;
  sourceType: string | null;
  window: string | null;
  exclusions: { label: string; maxDurationMinutes: number | null; noticeHours: number | null }[] | null;
  consequence: string | null;
  contestDeadlineDays: number | null;
  decadenceDays: number | null;
  decadenceNote: string | null;
  usable: boolean;
  active: boolean;
  badge: Badge | null;
  lastMeasurement: Measurement | null;
}

export interface SlaGroups {
  technical: Sla[];
  outcomeQuality: Sla[];
  contractualObligation: Sla[];
  warnings: string[];
}

export interface Dpa {
  status: 'present' | 'missing';
  id: string | null;
  signedAt: string | null;
  documentId: string | null;
  art28Items: Record<string, string>;
  noTrainingOnOurData: string | null;
  breachNoticeHours: number | null;
  subprocessorNoticeDays: number | null;
  objectionRight: boolean | null;
  transfers: { country: string; mechanism: string; impactAssessmentDone: boolean }[];
  subprocessors: { id: string; name: string; service: string | null; country: string | null; notifiedAt: string | null }[];
  warnings: string[];
}

export interface ExitPlan {
  factors: { exitCost: number | null; alternatives: number | null; portability: number | null; integrationSpecificity: number | null };
  portabilityDeclared: number | null;
  portabilityForced: boolean;
  rationales: Record<string, string>;
  lastExportTestAt: string | null;
  alternativesList: { name: string; coverage: string | null; cost: string | null; transitionTime: string | null }[];
  exitCostEstimate: number | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
  highDependency: boolean;
}

export interface VendorEvent {
  id: string;
  systemId: string | null;
  systemName: string | null; systemShortName?: string | null;
  occurredAt: string | null;
  what: string;
  changeWithoutNotice: boolean;
  personalDataInvolved: string | null;
  promotedIncidentId: string | null;
  relevantChangeWorkflowId: string | null;
  contestDueDate: string | null;
  followUp: string | null;
  /** 0.9.2: allegati (download con GET /vendor-documents/:id/file). */
  documents: { id: string; title: string; kind: string | null; provenance: string | null }[];
}

export interface VendorContractSummary {
  id: string;
  title: string;
  status: string;
  startDate: string | null;
  endDate: string | null;
  noticeDeadline: string | null;
  renewalReferenceDate: string | null;
  renewalPrepStart: string | null;
  renewalPrepDue: string | null;
  renewalWorkflowId: string | null;
  clausesSummary: { enforceable: number; no_numbers: number; missing: number; unknown: number };
}

export interface VendorDetail {
  id: string;
  name: string;
  legalName: string | null;
  country: string | null;
  isEu: boolean | null;
  kind: string;
  kindLabel: string | null;
  status: string;
  note: string | null;
  relationshipOwnerId: string | null;
  relationshipOwnerName: string | null;
  criticality: { value: string | null; proposed: string | null; rationale: string | null; toReconfirm: boolean };
  systems: {
    linkId: string;
    systemId: string;
    systemName: string; systemShortName?: string | null;
    role: string;
    roleLabel: string | null;
    solutionName: string | null;
    solutionVersion: string | null;
    assessment: { id: string; outcome: string | null; outcomeLabel: string | null; validUntil: string | null; status: string | null } | null;
    assessmentLabel: string | null;
    assessmentState: AssessmentState | null;
    assessmentStateLabel: string | null;
  }[];
  contracts: VendorContractSummary[];
  clauses: Clause[];
  dpa: Dpa | null;
  dpaRequired: boolean;
  slas: SlaGroups;
  /** 0.9.8: `summary` = prima riga del fatto contestato (al più 120 caratteri) */
  /** 0.10.0: `description` («<metrica> di <mese> sotto soglia secondo …»), `periodLabel`: si mostrano identici */
  openDisputes: { id: string; code: string; status: string; contestDeadline: string | null; sentAt: string | null; sentLate: boolean; summary: string | null; description: string | null; periodLabel: string | null }[];
  closedDisputes: { id: string; code: string; status: string; outcomeNote: string | null }[];
  events: VendorEvent[];
  exitPlan: ExitPlan | null;
  badges: string[];
  nextStep: VendorNextStep | null;
  /** 0.9.3: anche `canUseDpaAsEvidence` (ruolo e DPA presente) e `canDownloadFiles` (tutti tranne il board). */
  permissions: { canManage: boolean; canDispute: boolean; canMeasure: boolean; canUseDpaAsEvidence: boolean; canDownloadFiles: boolean };
}

export interface AssessmentQuestion {
  key: string;
  text: string;
  dimension: string | null;
  dimensionLabel: string | null;
  legallyDue: boolean;
  note: string | null;
  answer: string | null;
  reliability: string | null;
  reliabilityProposed: string | null;
  reliabilityExplanation: string | null;
  evidence: { documentId: string; title: string; kind: string | null; provenance: string | null } | null;
  answerNote: string | null;
  answeredByName: string | null;
}

export interface OwnTest {
  criteria: { key: string; metric: string; numerator: string | null; denominator: string | null; segment: string | null; threshold: { value: number; direction: string; unit: string | null } | null }[];
  criteriaFrozenAt: string | null;
  resultsAt: string | null;
  /** Istante di «Rimanda alla raccolta»: dopo, si può caricare una nuova versione dei risultati. */
  reopenedAt: string | null;
  versionTested: string | null;
  documentId: string | null;
  results: { criterion: string; value: number | null; passed: boolean | null }[];
}

/** I risultati della prova si registrano una sola volta per raccolta (0.9.1, T-150). */
export const ownTestResultsLocked = (t: OwnTest | null) => !!t?.resultsAt && !(t.reopenedAt && t.reopenedAt > t.resultsAt);

export interface WorkflowView {
  id: string | null;
  currentStep: number | null;
  steps: WorkflowStep[];
}

export interface AssessmentDetail {
  id: string;
  vendorId: string;
  vendorName: string;
  systemId: string | null;
  systemName: string | null; systemShortName?: string | null;
  solutionName: string | null;
  solutionVersion: string | null;
  phase: string | null;
  status: string;
  facts: Record<string, boolean | null>;
  sentence: string;
  questions: AssessmentQuestion[];
  dimensionResults: { key: string; label: string; value: string | null; computed: string | null; rationale: string | null }[];
  ownTest: OwnTest | null;
  ownTestRequired: boolean;
  ownTestProblems: string[];
  versionWarning: string | null;
  verifiabilityLevel: string | null;
  outcome: string | null;
  outcomeLabel: string | null;
  allowedUses: string | null;
  assessorId: string | null;
  assessorName: string | null;
  decidedAt: string | null;
  validUntil: string | null;
  opinions: { id: string; role: string | null; isDpo: boolean; outcome: string | null; text: string; authorName: string | null; createdAt: string | null }[];
  workflow: WorkflowView | null;
  nextStep: VendorNextStep | null;
  /** 0.9.3: permessi per chi guarda, calcolati dal server; se mancano, «no». */
  permissions: { canRunOwnTest: boolean; canDownloadFiles: boolean };
}

export interface DisputeDetail {
  id: string;
  code: string;
  vendorId: string;
  vendorName: string;
  contractId: string | null;
  contractTitle: string | null;
  slaMeasurementId: string | null;
  measurement: Measurement | null;
  vendorEventId: string | null;
  fact: string;
  evidenceDocuments: { id: string; title: string; provenance: string | null; kind: string | null }[];
  clauseRef: string;
  effect: string;
  requests: string[];
  requestDueDate: string | null;
  penaltyAmount: number | null;
  contestDeadline: string | null;
  daysLeft: number | null;
  countdownLabel: string | null;
  sentAt: string | null;
  sentChannel: string | null;
  sentLate: boolean;
  vendorReplyAt: string | null;
  vendorReplySummary: string | null;
  penaltyDecision: string | null;
  penaltyWaiverStatus: string | null;
  penaltyWaiverTaskId: string | null;
  status: string;
  outcomeNote: string | null;
  relationshipOwnerId: string | null;
  relationshipOwnerName: string | null;
  plan: Plan | null;
  actions: { id: string; code: string; title: string; status: string; dueDate: string | null; executorParty: string | null; ownerName: string | null; verifierName: string | null }[];
  workflow: WorkflowView | null;
  nextStep: VendorNextStep | null;
  /** 0.9.2: permessi calcolati dal server per chi guarda; se mancano, tutto «no». */
  permissions: DisputePermissions;
}

export interface DisputePermissions {
  canEdit: boolean;
  canSend: boolean;
  canReadLetter: boolean;
  canRecordReply: boolean;
  canDecidePenalty: boolean;
  penaltyOptions: ('applied' | 'waived' | 'not_provided')[];
  canOpenPlan: boolean;
  canEditPlan: boolean;
  canExtendPlan: boolean;
  canUploadDocuments: boolean;
  /** 0.9.3 */
  canDownloadFiles: boolean;
}

/** La contestazione chiede la penale (richiesta o importo): «non prevista» non si può dichiarare (0.9.1, PENALTY_PROVIDED). */
export const penaltyProvided = (d: Pick<DisputeDetail, 'requests' | 'penaltyAmount'>) => d.requests.includes('penalty') || (d.penaltyAmount !== null && d.penaltyAmount > 0);

/** Chiave del passo corrente del percorso (es. `contest`, `reply`, `remedy`, `outcome`), se il server la manda. */
export const currentStepKey = (w: WorkflowView | null): string | null =>
  (w && (w.steps.find((s) => s.n === w.currentStep) ?? w.steps.find((s) => s.state === 'current'))?.key) ?? null;

export interface Plan {
  id: string;
  openedAt: string | null;
  finalDueDate: string | null;
  currentDueDate: string | null;
  /** 0.9.2 (T-144): nessuna proroga oltre questa data. */
  maxDueDate: string | null;
  maxExtensions: number;
  extensionsUsed: number;
  escalationOnExhaust: string | null;
  vendorContact: string | null;
  internalReferentId: string | null;
  internalReferentName: string | null;
  status: string;
  escalationTaskId: string | null;
  extensions: { id: string; newDueDate: string | null; rationale: string | null; grantedByName: string | null }[];
}

export interface ContractDetail {
  id: string;
  vendorId: string;
  vendorName: string;
  title: string;
  reference: string | null;
  startDate: string | null;
  endDate: string | null;
  noticeDeadline: string | null;
  autoRenew: boolean;
  renewalReferenceDate: string | null;
  renewalPrepStart: string | null;
  renewalPrepDue: string | null;
  status: string;
  documentId: string | null;
  clauses: Clause[];
  dpa: Dpa | null;
  dpaRequired: boolean;
  slas: SlaGroups;
  measurements: Measurement[];
  renewal: { workflowId: string | null; workflowStatus: string | null; sentence: string | null };
  /** 0.9.3 */
  permissions: { canManage: boolean; canUseDpaAsEvidence: boolean; canDownloadFiles: boolean };
}

export interface RenewalDossier {
  contractId: string;
  vendorId: string;
  referenceDate: string | null;
  prepStart: string | null;
  prepDue: string | null;
  endDate: string | null;
  noticeDeadline: string | null;
  workflowId: string | null;
  slaHistory: { slaId: string; metric: string; family: string | null; periods: { period: string; vendorValue: number | null; ownValue: number | null; breach: boolean }[] }[];
  ownMeasuresMonths: number | null;
  averageDeviation: number | null;
  disputes: { sent: number; late: number; penaltiesApplied: number; penaltiesWaived: number };
  plans: { id: string; status: string; extensionsUsed: number; maxExtensions: number; finalDueDate: string | null; currentDueDate: string | null; maxDueDate: string | null }[];
  nonWaivable: { key: string; label: string; inCurrentContract: boolean | null; inProposal: 'present' | 'absent' | null }[];
  proposalDocumentId: string | null;
  noAlternativesRationale: string | null;
  alternatives: { name: string; coverage: string | null; cost: string | null; transitionTime: string | null }[];
  exitPlan: ExitPlan | null;
  openActions: { id: string; code: string; title: string; dueDate: string | null; status: string }[];
  missing: string[];
  /** 0.9.2: stato del percorso (null se non avviato), passo corrente, fascicolo modificabile da chi guarda. */
  workflowStatus: string | null;
  currentStep: { key: string; label: string; index: number; total: number } | null;
  editable: boolean;
  workflow: WorkflowView | null;
  nextStep: VendorNextStep | null;
}

export interface VendorIndicators {
  asOf: string | null;
  indicators: { code: string; label: string; numerator: number | null; denominator: number | null; value: number | null; note: string | null; denominatorComplete: boolean | null }[];
  averageDeviation: number | null;
  disputesSent: number | null;
  uncontestedBreaches: number | null;
}

/* ---------- Lettura ---------- */

const badge = (v: unknown): Badge | null => (isObj(v) && str(v, 'label') ? { code: str(v, 'code') ?? '', label: str(v, 'label') ?? '' } : null);

function action(v: unknown): VendorAction | null {
  if (!isObj(v) || !str(v, 'kind')) return null;
  return {
    kind: str(v, 'kind') ?? '',
    label: str(v, 'label') ?? t('Apri'),
    taskId: str(v, 'taskId'),
    disputeId: str(v, 'disputeId'),
    contractId: str(v, 'contractId'),
    assessmentId: str(v, 'assessmentId'),
    systemId: str(v, 'systemId'),
  };
}

export function normalizeVendorNextStep(v: unknown): VendorNextStep | null {
  if (!isObj(v) || !str(v, 'heading')) return null;
  return { heading: str(v, 'heading') ?? '', sentence: str(v, 'sentence') ?? '', primaryAction: action(at(v, 'primaryAction')) };
}

function steps(v: unknown): WorkflowStep[] {
  return asArray(v)
    .filter(isObj)
    .map((s, i) => ({ n: num(s, 'n') ?? i + 1, key: str(s, 'key') ?? undefined, label: str(s, 'label') ?? '', state: (str(s, 'state') ?? 'todo') as WorkflowStep['state'] }));
}

function workflow(v: unknown): WorkflowView | null {
  return isObj(v) ? { id: str(v, 'id'), currentStep: num(v, 'currentStep'), steps: steps(at(v, 'steps')) } : null;
}

export function normalizeVendorListItem(v: unknown): VendorListItem {
  const ns = at(v, 'nextStep');
  return {
    id: str(v, 'id') ?? '',
    name: str(v, 'name') ?? 'Fornitore',
    kind: str(v, 'kind') ?? 'other',
    kindLabel: str(v, 'kindLabel'),
    criticality: str(v, 'criticality', 'criticality.value'),
    status: str(v, 'status') ?? 'active',
    relationshipOwnerId: str(v, 'relationshipOwnerId'),
    relationshipOwnerName: str(v, 'relationshipOwnerName'),
    servedSystems: asArray(at(v, 'servedSystems'))
      .filter(isObj)
      .map((s) => ({ systemId: str(s, 'systemId') ?? '', name: str(s, 'name') ?? '', assessmentState: assessmentState(s), assessmentStateLabel: assessmentState(s) ? str(s, 'assessmentStateLabel') : null })),
    nextStep: isObj(ns) && str(ns, 'label') ? { label: str(ns, 'label') ?? '', dueDate: str(ns, 'dueDate'), actorName: str(ns, 'actorName'), isMine: bool(ns, 'isMine') === true } : null,
    statusSentence: str(v, 'statusSentence') ?? str(v, 'name') ?? '',
    badges: strings(at(v, 'badges')),
    myBadges: Array.isArray(at(v, 'myBadges')) ? strings(at(v, 'myBadges')) : null,
    whatHappensNext: str(v, 'whatHappensNext'),
    hasOpenWork: bool(v, 'hasOpenWork') === true,
    myTurn: bool(v, 'myTurn') === true,
    myOpenTasks: num(v, 'myOpenTasks') ?? 0,
  };
}

export function normalizeVendorDocument(d: unknown): VendorDocument {
  return {
    id: str(d, 'id') ?? '',
    title: str(d, 'title') ?? 'Documento',
    kind: str(d, 'kind'),
    provenance: str(d, 'provenance'),
    purpose: str(d, 'purpose'),
    ownerId: str(d, 'ownerId'),
    filename: str(d, 'filename'),
    uploadedByName: str(d, 'uploadedByName'),
    uploadedAt: str(d, 'uploadedAt'),
  };
}

const docRef = (d: unknown) => ({ id: str(d, 'id') ?? '', title: str(d, 'title') ?? 'Documento', kind: str(d, 'kind'), provenance: str(d, 'provenance') });

function clause(c: unknown): Clause {
  const terms = at(c, 'numericTerms');
  const main = badge(at(c, 'badge'));
  return {
    family: str(c, 'family') ?? '',
    label: str(c, 'label') ?? str(c, 'family') ?? '',
    expectedNumbers: str(c, 'expectedNumbers'),
    recorded: bool(c, 'recorded') !== false,
    present: str(c, 'present'),
    numericTerms: isObj(terms) ? (Object.fromEntries(Object.entries(terms).filter(([, x]) => typeof x === 'string' || typeof x === 'number')) as Record<string, string | number>) : {},
    articleRef: str(c, 'articleRef'),
    enforceable: bool(c, 'enforceable'),
    enforceableProposed: bool(c, 'enforceableProposed'),
    enforceableRationale: str(c, 'enforceableRationale'),
    lastExercisedAt: str(c, 'lastExercisedAt'),
    neverExercised: bool(c, 'neverExercised') === true,
    badge: main,
    // il server ripete in `badges` anche l'etichetta del badge principale («Esigibile», «Mai esercitato»): qui solo le aggiunte
    badges: strings(at(c, 'badges')).filter((b) => b !== main?.label),
    note: str(c, 'note'),
  };
}

export function normalizeMeasurement(m: unknown): Measurement {
  return {
    id: str(m, 'id') ?? '',
    slaId: str(m, 'slaId'),
    period: str(m, 'period') ?? '',
    vendorValue: num(m, 'vendorValue'),
    ownValue: num(m, 'ownValue'),
    measuredAt: str(m, 'measuredAt'),
    sourceNote: str(m, 'sourceNote'),
    breach: bool(m, 'breach') === true,
    breachBasis: str(m, 'breachBasis'),
    deviation: num(m, 'deviation'),
    reconciled: bool(m, 'reconciled'),
    contestDueDate: str(m, 'contestDueDate'),
    disputeId: str(m, 'disputeId'),
  };
}

function sla(s: unknown): Sla {
  const th = at(s, 'threshold');
  const ex = at(s, 'exclusions');
  return {
    id: str(s, 'id') ?? '',
    contractId: str(s, 'contractId'),
    systemId: str(s, 'systemId'),
    family: str(s, 'family') ?? 'technical',
    familyLabel: str(s, 'familyLabel'),
    metric: str(s, 'metric') ?? 'Livello',
    definition: str(s, 'definition'),
    threshold: isObj(th) && num(th, 'value') !== null ? { value: num(th, 'value')!, unit: str(th, 'unit'), direction: str(th, 'direction') === 'max' ? 'max' : 'min' } : null,
    method: str(s, 'method'),
    sourceType: str(s, 'sourceType'),
    window: str(s, 'window'),
    exclusions: Array.isArray(ex) ? ex.filter(isObj).map((x) => ({ label: str(x, 'label') ?? '', maxDurationMinutes: num(x, 'maxDurationMinutes'), noticeHours: num(x, 'noticeHours') })) : null,
    consequence: str(s, 'consequence'),
    contestDeadlineDays: num(s, 'contestDeadlineDays'),
    decadenceDays: num(s, 'decadenceDays'),
    decadenceNote: str(s, 'decadenceNote'),
    usable: bool(s, 'usable') === true,
    active: bool(s, 'active') !== false,
    badge: badge(at(s, 'badge')),
    lastMeasurement: isObj(at(s, 'lastMeasurement')) ? normalizeMeasurement(at(s, 'lastMeasurement')) : null,
  };
}

function slaGroups(v: unknown): SlaGroups {
  return {
    technical: asArray(at(v, 'technical')).filter(isObj).map(sla),
    outcomeQuality: asArray(at(v, 'outcomeQuality')).filter(isObj).map(sla),
    contractualObligation: asArray(at(v, 'contractualObligation')).filter(isObj).map(sla),
    warnings: strings(at(v, 'warnings')),
  };
}

function dpa(v: unknown): Dpa | null {
  if (!isObj(v)) return null;
  const items = at(v, 'art28Items');
  return {
    status: str(v, 'status') === 'missing' ? 'missing' : 'present',
    id: str(v, 'id'),
    signedAt: str(v, 'signedAt'),
    documentId: str(v, 'documentId'),
    art28Items: isObj(items) ? (Object.fromEntries(Object.entries(items).map(([k, x]) => [k, String(x)])) as Record<string, string>) : {},
    noTrainingOnOurData: str(v, 'noTrainingOnOurData'),
    breachNoticeHours: num(v, 'breachNoticeHours'),
    subprocessorNoticeDays: num(v, 'subprocessorNoticeDays'),
    objectionRight: bool(v, 'objectionRight'),
    transfers: asArray(at(v, 'transfers')).filter(isObj).map((x) => ({ country: str(x, 'country') ?? '', mechanism: str(x, 'mechanism') ?? 'scc', impactAssessmentDone: bool(x, 'impactAssessmentDone') === true })),
    subprocessors: asArray(at(v, 'subprocessors')).filter(isObj).map((s, i) => ({ id: str(s, 'id') ?? `s${i}`, name: str(s, 'name') ?? '', service: str(s, 'service'), country: str(s, 'country'), notifiedAt: str(s, 'notifiedAt') })),
    warnings: strings(at(v, 'warnings')),
  };
}

const alternatives = (v: unknown) =>
  asArray(v).filter(isObj).map((a) => ({ name: str(a, 'name') ?? '', coverage: str(a, 'coverage'), cost: str(a, 'cost'), transitionTime: str(a, 'transitionTime') }));

export function normalizeExitPlan(v: unknown): ExitPlan | null {
  if (!isObj(v)) return null;
  const r = at(v, 'rationales');
  return {
    factors: {
      exitCost: num(v, 'factors.exitCost'),
      alternatives: num(v, 'factors.alternatives'),
      portability: num(v, 'factors.portability'),
      integrationSpecificity: num(v, 'factors.integrationSpecificity'),
    },
    portabilityDeclared: num(v, 'portabilityDeclared'),
    portabilityForced: bool(v, 'portabilityForced') === true,
    rationales: isObj(r) ? (Object.fromEntries(Object.entries(r).filter(([, x]) => typeof x === 'string')) as Record<string, string>) : {},
    lastExportTestAt: str(v, 'lastExportTestAt'),
    alternativesList: alternatives(at(v, 'alternativesList')),
    exitCostEstimate: num(v, 'exitCostEstimate'),
    reviewedAt: str(v, 'reviewedAt'),
    reviewedBy: str(v, 'reviewedByName', 'reviewedBy'),
    highDependency: bool(v, 'highDependency') === true,
  };
}

export function normalizeVendor(v: unknown): VendorDetail {
  const perms = at(v, 'permissions');
  return {
    id: str(v, 'id') ?? '',
    name: str(v, 'name') ?? 'Fornitore',
    legalName: str(v, 'legalName'),
    country: str(v, 'country'),
    isEu: bool(v, 'isEu'),
    kind: str(v, 'kind') ?? 'other',
    kindLabel: str(v, 'kindLabel'),
    status: str(v, 'status') ?? 'active',
    note: str(v, 'note'),
    relationshipOwnerId: str(v, 'relationshipOwnerId'),
    relationshipOwnerName: str(v, 'relationshipOwnerName'),
    criticality: {
      value: str(v, 'criticality.value', 'criticality'),
      proposed: str(v, 'criticality.proposed'),
      rationale: str(v, 'criticality.rationale'),
      toReconfirm: bool(v, 'criticality.toReconfirm') === true,
    },
    systems: asArray(at(v, 'systems')).filter(isObj).map((s, i) => {
      const a = at(s, 'assessment');
      return {
        linkId: str(s, 'linkId') ?? `l${i}`,
        systemId: str(s, 'systemId') ?? '',
        systemName: str(s, 'systemName') ?? '', systemShortName: str(s, 'systemShortName'),
        role: str(s, 'role') ?? '',
        roleLabel: str(s, 'roleLabel'),
        solutionName: str(s, 'solutionName'),
        solutionVersion: str(s, 'solutionVersion'),
        // il server mette `outcomeLabel` «Da fare» anche a una verifica in corso: l'esito vale solo se c'è davvero
        assessment: isObj(a) && str(a, 'id') ? { id: str(a, 'id')!, outcome: str(a, 'outcome'), outcomeLabel: str(a, 'outcome') ? str(a, 'outcomeLabel') : null, validUntil: str(a, 'validUntil'), status: str(a, 'status') } : null,
        assessmentLabel: str(s, 'assessmentLabel'),
        assessmentState: assessmentState(s),
        assessmentStateLabel: assessmentState(s) ? str(s, 'assessmentStateLabel') : null,
      };
    }),
    contracts: asArray(at(v, 'contracts')).filter(isObj).map((c) => ({
      id: str(c, 'id') ?? '',
      title: str(c, 'title') ?? 'Contratto',
      status: str(c, 'status') ?? 'active',
      startDate: str(c, 'startDate'),
      endDate: str(c, 'endDate'),
      noticeDeadline: str(c, 'noticeDeadline'),
      renewalReferenceDate: str(c, 'renewalReferenceDate'),
      renewalPrepStart: str(c, 'renewalPrepStart'),
      renewalPrepDue: str(c, 'renewalPrepDue'),
      renewalWorkflowId: str(c, 'renewalWorkflowId'),
      clausesSummary: {
        enforceable: num(c, 'clausesSummary.enforceable') ?? 0,
        no_numbers: num(c, 'clausesSummary.no_numbers') ?? 0,
        missing: num(c, 'clausesSummary.missing') ?? 0,
        unknown: num(c, 'clausesSummary.unknown') ?? 0,
      },
    })),
    clauses: asArray(at(v, 'clauses')).filter(isObj).map(clause),
    dpa: dpa(at(v, 'dpa')),
    dpaRequired: bool(v, 'dpaRequired') === true,
    slas: slaGroups(at(v, 'slas')),
    openDisputes: asArray(at(v, 'openDisputes')).filter(isObj).map((d) => ({
      id: str(d, 'id') ?? '',
      code: str(d, 'code') ?? '',
      status: str(d, 'status') ?? 'draft',
      contestDeadline: str(d, 'contestDeadline'),
      sentAt: str(d, 'sentAt'),
      description: str(d, 'description'),
      periodLabel: str(d, 'periodLabel'),
      sentLate: bool(d, 'sentLate') === true,
      summary: str(d, 'summary'),
    })),
    closedDisputes: asArray(at(v, 'closedDisputes')).filter(isObj).map((d) => ({ id: str(d, 'id') ?? '', code: str(d, 'code') ?? '', status: str(d, 'status') ?? 'closed', outcomeNote: str(d, 'outcomeNote') })),
    events: asArray(at(v, 'events')).filter(isObj).map(normalizeVendorEvent),
    exitPlan: normalizeExitPlan(at(v, 'exitPlan')),
    badges: strings(at(v, 'badges')),
    nextStep: normalizeVendorNextStep(at(v, 'nextStep')),
    permissions: {
      canManage: bool(perms, 'canManage') === true,
      canDispute: bool(perms, 'canDispute') === true,
      canMeasure: bool(perms, 'canMeasure') === true,
      canUseDpaAsEvidence: bool(perms, 'canUseDpaAsEvidence') === true,
      canDownloadFiles: bool(perms, 'canDownloadFiles') === true,
    },
  };
}

export function normalizeVendorEvent(e: unknown): VendorEvent {
  return {
    id: str(e, 'id') ?? '',
    systemId: str(e, 'systemId'),
    systemName: str(e, 'systemName'), systemShortName: str(e, 'systemShortName'),
    occurredAt: str(e, 'occurredAt'),
    what: str(e, 'what') ?? '',
    changeWithoutNotice: bool(e, 'changeWithoutNotice') === true,
    personalDataInvolved: str(e, 'personalDataInvolved'),
    promotedIncidentId: str(e, 'promotedIncidentId'),
    relevantChangeWorkflowId: str(e, 'relevantChangeWorkflowId'),
    contestDueDate: str(e, 'contestDueDate'),
    followUp: str(e, 'followUp'),
    documents: asArray(at(e, 'documents')).filter(isObj).map(docRef),
  };
}

export function normalizeAssessment(v: unknown): AssessmentDetail {
  const facts = at(v, 'facts');
  const ot = at(v, 'ownTest');
  return {
    id: str(v, 'id') ?? '',
    vendorId: str(v, 'vendorId') ?? '',
    vendorName: str(v, 'vendorName') ?? 'Fornitore',
    systemId: str(v, 'systemId'),
    systemName: str(v, 'systemName'), systemShortName: str(v, 'systemShortName'),
    solutionName: str(v, 'solutionName'),
    solutionVersion: str(v, 'solutionVersion'),
    phase: str(v, 'phase'),
    status: str(v, 'status') ?? 'draft',
    facts: isObj(facts) ? (Object.fromEntries(Object.entries(facts).map(([k, x]) => [k, typeof x === 'boolean' ? x : null])) as Record<string, boolean | null>) : {},
    sentence: str(v, 'sentence') ?? '',
    questions: asArray(at(v, 'questions')).filter(isObj).map((q) => {
      const ev = at(q, 'evidence');
      return {
        key: str(q, 'key') ?? '',
        text: str(q, 'text') ?? '',
        dimension: str(q, 'dimension'),
        dimensionLabel: str(q, 'dimensionLabel'),
        legallyDue: bool(q, 'legallyDue') === true,
        note: str(q, 'note'),
        answer: str(q, 'answer'),
        reliability: str(q, 'reliability'),
        reliabilityProposed: str(q, 'reliabilityProposed'),
        reliabilityExplanation: str(q, 'reliabilityExplanation'),
        evidence: isObj(ev) && str(ev, 'documentId') ? { documentId: str(ev, 'documentId')!, title: str(ev, 'title') ?? 'Documento', kind: str(ev, 'kind'), provenance: str(ev, 'provenance') } : null,
        answerNote: str(q, 'answerNote'),
        answeredByName: str(q, 'answeredByName'),
      };
    }),
    dimensionResults: asArray(at(v, 'dimensionResults')).filter(isObj).map((d) => ({ key: str(d, 'key') ?? '', label: str(d, 'label') ?? '', value: str(d, 'value'), computed: str(d, 'computed'), rationale: str(d, 'rationale') })),
    ownTest: isObj(ot)
      ? {
          criteria: asArray(at(ot, 'criteria')).filter(isObj).map((c, i) => {
            const th = at(c, 'threshold');
            return {
              key: str(c, 'key') ?? `c${i + 1}`,
              metric: str(c, 'metric') ?? '',
              numerator: str(c, 'numerator'),
              denominator: str(c, 'denominator'),
              segment: str(c, 'segment'),
              threshold: isObj(th) && num(th, 'value') !== null ? { value: num(th, 'value')!, direction: str(th, 'direction') ?? 'min', unit: str(th, 'unit') } : null,
            };
          }),
          criteriaFrozenAt: str(ot, 'criteriaFrozenAt'),
          resultsAt: str(ot, 'resultsAt'),
          reopenedAt: str(ot, 'reopenedAt'),
          versionTested: str(ot, 'versionTested'),
          documentId: str(ot, 'documentId'),
          results: asArray(at(ot, 'results')).filter(isObj).map((r) => ({ criterion: str(r, 'criterion') ?? '', value: num(r, 'value'), passed: bool(r, 'passed') })),
        }
      : null,
    ownTestRequired: bool(v, 'ownTestRequired') === true,
    ownTestProblems: strings(at(v, 'ownTestProblems')),
    versionWarning: str(v, 'versionWarning'),
    verifiabilityLevel: str(v, 'verifiabilityLevel'),
    outcome: str(v, 'outcome'),
    outcomeLabel: str(v, 'outcomeLabel'),
    allowedUses: str(v, 'allowedUses'),
    assessorId: str(v, 'assessorId'),
    assessorName: str(v, 'assessorName'),
    decidedAt: str(v, 'decidedAt'),
    validUntil: str(v, 'validUntil'),
    opinions: asArray(at(v, 'opinions')).filter(isObj).map((o, i) => ({
      id: str(o, 'id') ?? `o${i}`,
      role: str(o, 'role'),
      isDpo: bool(o, 'isDpo') === true,
      outcome: str(o, 'outcome'),
      text: str(o, 'text') ?? '',
      authorName: str(o, 'authorName'),
      createdAt: str(o, 'createdAt'),
    })),
    workflow: workflow(at(v, 'workflow')),
    nextStep: normalizeVendorNextStep(at(v, 'nextStep')),
    permissions: { canRunOwnTest: bool(v, 'permissions.canRunOwnTest') === true, canDownloadFiles: bool(v, 'permissions.canDownloadFiles') === true },
  };
}

function plan(v: unknown): Plan | null {
  if (!isObj(v)) return null;
  return {
    id: str(v, 'id') ?? '',
    openedAt: str(v, 'openedAt'),
    finalDueDate: str(v, 'finalDueDate'),
    currentDueDate: str(v, 'currentDueDate'),
    maxDueDate: str(v, 'maxDueDate'),
    maxExtensions: num(v, 'maxExtensions') ?? 0,
    extensionsUsed: num(v, 'extensionsUsed') ?? 0,
    escalationOnExhaust: str(v, 'escalationOnExhaust'),
    vendorContact: str(v, 'vendorContact'),
    internalReferentId: str(v, 'internalReferentId'),
    internalReferentName: str(v, 'internalReferentName'),
    status: str(v, 'status') ?? 'on_time',
    escalationTaskId: str(v, 'escalationTaskId'),
    extensions: asArray(at(v, 'extensions')).filter(isObj).map((x, i) => ({ id: str(x, 'id') ?? `x${i}`, newDueDate: str(x, 'newDueDate'), rationale: str(x, 'rationale'), grantedByName: str(x, 'grantedByName') })),
  };
}

export function normalizeDispute(v: unknown): DisputeDetail {
  return {
    id: str(v, 'id') ?? '',
    code: str(v, 'code') ?? '',
    vendorId: str(v, 'vendorId') ?? '',
    vendorName: str(v, 'vendorName') ?? 'Fornitore',
    contractId: str(v, 'contractId'),
    contractTitle: str(v, 'contractTitle'),
    slaMeasurementId: str(v, 'slaMeasurementId'),
    measurement: isObj(at(v, 'measurement')) ? normalizeMeasurement(at(v, 'measurement')) : null,
    vendorEventId: str(v, 'vendorEventId'),
    fact: str(v, 'fact') ?? '',
    evidenceDocuments: asArray(at(v, 'evidenceDocuments')).filter(isObj).map((d) => ({ id: str(d, 'id') ?? '', title: str(d, 'title') ?? 'Documento', provenance: str(d, 'provenance'), kind: str(d, 'kind') })),
    clauseRef: str(v, 'clauseRef') ?? '',
    effect: str(v, 'effect') ?? '',
    requests: strings(at(v, 'requests')),
    requestDueDate: str(v, 'requestDueDate'),
    penaltyAmount: num(v, 'penaltyAmount'),
    contestDeadline: str(v, 'contestDeadline'),
    daysLeft: num(v, 'daysLeft'),
    countdownLabel: str(v, 'countdownLabel'),
    sentAt: str(v, 'sentAt'),
    sentChannel: str(v, 'sentChannel'),
    sentLate: bool(v, 'sentLate') === true,
    vendorReplyAt: str(v, 'vendorReplyAt'),
    vendorReplySummary: str(v, 'vendorReplySummary'),
    penaltyDecision: str(v, 'penaltyDecision'),
    penaltyWaiverStatus: str(v, 'penaltyWaiverStatus'),
    penaltyWaiverTaskId: str(v, 'penaltyWaiverTaskId'),
    status: str(v, 'status') ?? 'draft',
    outcomeNote: str(v, 'outcomeNote'),
    relationshipOwnerId: str(v, 'relationshipOwnerId'),
    relationshipOwnerName: str(v, 'relationshipOwnerName'),
    plan: plan(at(v, 'plan')),
    actions: asArray(at(v, 'actions')).filter(isObj).map((a) => ({
      id: str(a, 'id') ?? '',
      code: str(a, 'code') ?? '',
      title: str(a, 'title') ?? '',
      status: str(a, 'status') ?? 'open',
      dueDate: str(a, 'dueDate'),
      executorParty: str(a, 'executorParty'),
      ownerName: str(a, 'ownerName'),
      verifierName: str(a, 'verifierName'),
    })),
    workflow: workflow(at(v, 'workflow')),
    nextStep: normalizeVendorNextStep(at(v, 'nextStep')),
    permissions: disputePermissions(at(v, 'permissions')),
  };
}

const PENALTY_OPTIONS = ['applied', 'waived', 'not_provided'] as const;
function disputePermissions(p: unknown): DisputePermissions {
  const yes = (k: string) => bool(p, k) === true;
  return {
    canEdit: yes('canEdit'),
    canSend: yes('canSend'),
    canReadLetter: yes('canReadLetter'),
    canRecordReply: yes('canRecordReply'),
    canDecidePenalty: yes('canDecidePenalty'),
    penaltyOptions: strings(at(p, 'penaltyOptions')).filter((x): x is DisputePermissions['penaltyOptions'][number] => (PENALTY_OPTIONS as readonly string[]).includes(x)),
    canOpenPlan: yes('canOpenPlan'),
    canEditPlan: yes('canEditPlan'),
    canExtendPlan: yes('canExtendPlan'),
    canUploadDocuments: yes('canUploadDocuments'),
    canDownloadFiles: yes('canDownloadFiles'),
  };
}

export function normalizeContract(v: unknown): ContractDetail {
  return {
    id: str(v, 'id') ?? '',
    vendorId: str(v, 'vendorId') ?? '',
    vendorName: str(v, 'vendorName') ?? 'Fornitore',
    title: str(v, 'title') ?? 'Contratto',
    reference: str(v, 'reference'),
    startDate: str(v, 'startDate'),
    endDate: str(v, 'endDate'),
    noticeDeadline: str(v, 'noticeDeadline'),
    autoRenew: bool(v, 'autoRenew') === true,
    renewalReferenceDate: str(v, 'renewalReferenceDate'),
    renewalPrepStart: str(v, 'renewalPrepStart'),
    renewalPrepDue: str(v, 'renewalPrepDue'),
    status: str(v, 'status') ?? 'active',
    documentId: str(v, 'documentId'),
    clauses: asArray(at(v, 'clauses')).filter(isObj).map(clause),
    dpa: dpa(at(v, 'dpa')),
    dpaRequired: bool(v, 'dpaRequired') === true,
    slas: slaGroups(at(v, 'slas')),
    measurements: asArray(at(v, 'measurements')).filter(isObj).map(normalizeMeasurement),
    renewal: { workflowId: str(v, 'renewal.workflowId'), workflowStatus: str(v, 'renewal.workflowStatus'), sentence: str(v, 'renewal.sentence') },
    permissions: {
      canManage: bool(v, 'permissions.canManage') === true,
      canUseDpaAsEvidence: bool(v, 'permissions.canUseDpaAsEvidence') === true,
      canDownloadFiles: bool(v, 'permissions.canDownloadFiles') === true,
    },
  };
}

export function normalizeRenewal(v: unknown): RenewalDossier {
  return {
    contractId: str(v, 'contractId') ?? '',
    vendorId: str(v, 'vendorId') ?? '',
    referenceDate: str(v, 'referenceDate'),
    prepStart: str(v, 'prepStart'),
    prepDue: str(v, 'prepDue'),
    endDate: str(v, 'endDate'),
    noticeDeadline: str(v, 'noticeDeadline'),
    workflowId: str(v, 'workflowId'),
    slaHistory: asArray(at(v, 'slaHistory')).filter(isObj).map((h) => ({
      slaId: str(h, 'slaId') ?? '',
      metric: str(h, 'metric') ?? '',
      family: str(h, 'family'),
      periods: asArray(at(h, 'periods')).filter(isObj).map((p) => ({ period: str(p, 'period') ?? '', vendorValue: num(p, 'vendorValue'), ownValue: num(p, 'ownValue'), breach: bool(p, 'breach') === true })),
    })),
    ownMeasuresMonths: num(v, 'ownMeasuresMonths'),
    averageDeviation: num(v, 'averageDeviation'),
    disputes: {
      sent: num(v, 'disputes.sent') ?? 0,
      late: num(v, 'disputes.late') ?? 0,
      penaltiesApplied: num(v, 'disputes.penaltiesApplied') ?? 0,
      penaltiesWaived: num(v, 'disputes.penaltiesWaived') ?? 0,
    },
    plans: asArray(at(v, 'plans'))
      .filter(isObj)
      .map((p) => ({ id: str(p, 'id') ?? '', status: str(p, 'status') ?? '', extensionsUsed: num(p, 'extensionsUsed') ?? 0, maxExtensions: num(p, 'maxExtensions') ?? 0, finalDueDate: str(p, 'finalDueDate'), currentDueDate: str(p, 'currentDueDate'), maxDueDate: str(p, 'maxDueDate') })),
    nonWaivable: asArray(at(v, 'nonWaivable')).filter(isObj).map((n) => {
      const p = str(n, 'inProposal');
      return { key: str(n, 'key') ?? '', label: str(n, 'label') ?? '', inCurrentContract: bool(n, 'inCurrentContract'), inProposal: p === 'present' || p === 'absent' ? p : null };
    }),
    proposalDocumentId: str(v, 'proposalDocumentId'),
    noAlternativesRationale: str(v, 'noAlternativesRationale'),
    alternatives: alternatives(at(v, 'alternatives')),
    exitPlan: normalizeExitPlan(at(v, 'exitPlan')),
    openActions: asArray(at(v, 'openActions')).filter(isObj).map((a) => ({ id: str(a, 'id') ?? '', code: str(a, 'code') ?? '', title: str(a, 'title') ?? '', dueDate: str(a, 'dueDate'), status: str(a, 'status') ?? 'open' })),
    missing: strings(at(v, 'missing')),
    workflowStatus: str(v, 'workflowStatus'),
    currentStep: isObj(at(v, 'currentStep'))
      ? { key: str(v, 'currentStep.key') ?? '', label: str(v, 'currentStep.label') ?? '', index: num(v, 'currentStep.index') ?? 0, total: num(v, 'currentStep.total') ?? 0 }
      : null,
    editable: bool(v, 'editable') === true,
    workflow: workflow(at(v, 'workflow')),
    nextStep: normalizeVendorNextStep(at(v, 'nextStep')),
  };
}

/* ---------- Hook di lettura ---------- */

export function useVendors(filters: { q?: string; status?: string; criticality?: string } = {}, enabledFlag = true) {
  const { key, enabled } = useKey('vendors', filters);
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFlag,
    queryFn: async ({ signal }) => asArray(await apiRequest<unknown>('/vendors', { signal, query: filters }), 'vendors').filter(isObj).map(normalizeVendorListItem),
  });
}

export function useVendorSuggestions(enabledFlag = true) {
  const { key, enabled } = useKey('vendors', 'suggestions');
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFlag,
    queryFn: async ({ signal }) =>
      asArray(await apiRequest<unknown>('/vendors/suggestions', { signal }))
        .filter(isObj)
        .map((s) => ({ name: str(s, 'name') ?? '', sources: asArray(at(s, 'sources')).filter(isObj).map((x) => ({ type: str(x, 'type') ?? '', label: str(x, 'label') ?? '', declared: str(x, 'declared') })) })),
  });
}

export function useVendorIndicators(enabledFlag = true) {
  const { key, enabled } = useKey('vendors', 'indicators');
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFlag,
    queryFn: async ({ signal }): Promise<VendorIndicators> => {
      const r = await apiRequest<unknown>('/vendors/indicators', { signal });
      return {
        asOf: str(r, 'asOf'),
        indicators: asArray(at(r, 'indicators')).filter(isObj).map((i) => ({
          code: str(i, 'code') ?? '',
          label: str(i, 'label') ?? '',
          numerator: num(i, 'numerator'),
          denominator: num(i, 'denominator'),
          value: num(i, 'value'),
          note: str(i, 'note'),
          denominatorComplete: bool(i, 'denominatorComplete'),
        })),
        averageDeviation: num(r, 'averageDeviation'),
        disputesSent: num(r, 'disputesSent'),
        uncontestedBreaches: num(r, 'uncontestedBreaches'),
      };
    },
  });
}

export function useVendor(id: string | undefined) {
  const { key, enabled } = useKey('vendor', id);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!id,
    queryFn: async ({ signal }) => normalizeVendor(await apiRequest<unknown>(`/vendors/${enc(id)}`, { signal })),
  });
}

export function useAssessment(id: string | undefined) {
  const { key, enabled } = useKey('vendor-assessment', id);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!id,
    queryFn: async ({ signal }) => normalizeAssessment(await apiRequest<unknown>(`/vendor-assessments/${enc(id)}`, { signal })),
  });
}

export function useDispute(id: string | undefined) {
  const { key, enabled } = useKey('vendor-dispute', id);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!id,
    queryFn: async ({ signal }) => normalizeDispute(await apiRequest<unknown>(`/vendor-disputes/${enc(id)}`, { signal })),
  });
}

export function useContract(id: string | null | undefined) {
  const { key, enabled } = useKey('contract', id);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!id,
    queryFn: async ({ signal }) => normalizeContract(await apiRequest<unknown>(`/contracts/${enc(id)}`, { signal })),
  });
}

export function useRenewal(contractId: string | null | undefined) {
  const { key, enabled } = useKey('contract', contractId, 'renewal');
  return useQuery({
    queryKey: key,
    enabled: enabled && !!contractId,
    queryFn: async ({ signal }) => normalizeRenewal(await apiRequest<unknown>(`/contracts/${enc(contractId)}/renewal`, { signal })),
  });
}

/** 0.9.2: documenti già caricati del fornitore, per sceglierli come prove (il board riceve 403: niente chiamata). */
export function useVendorDocuments(vendorId: string | null | undefined, filter: { purpose?: string; kind?: string } = {}, enabledFlag = true) {
  const { key, enabled } = useKey('vendor-documents', vendorId, filter);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!vendorId && enabledFlag,
    queryFn: async ({ signal }) => asArray(await apiRequest<unknown>(`/vendors/${enc(vendorId)}/documents`, { signal, query: filter })).filter(isObj).map(normalizeVendorDocument),
  });
}

/** 0.9.2: storia del fornitore dal registro, paginata all'indietro come la storia dell'impiego. */
export function useVendorHistory(vendorId: string | undefined, limit = 30, enabledFlag = true) {
  const { key, enabled } = useKey('vendor-history', vendorId, limit);
  return useInfiniteQuery({
    queryKey: key,
    enabled: enabled && !!vendorId && enabledFlag,
    initialPageParam: null as number | null,
    queryFn: async ({ signal, pageParam }) => normalizeAudit(await apiRequest<unknown>(`/vendors/${enc(vendorId)}/history`, { signal, query: { limit, before: pageParam } })),
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
}

/* ---------- Scritture ---------- */

/** Dopo una scrittura del presidio (anche il completamento di un'attività) si rileggono le viste dei fornitori. */
export function useVendorInvalidate() {
  const qc = useQueryClient();
  const all = useInvalidateAll();
  return () => {
    for (const k of ['vendors', 'vendor', 'vendor-assessment', 'vendor-dispute', 'contract', 'vendor-documents', 'vendor-history', 'actions', 'incidents', 'notifications']) void qc.invalidateQueries({ queryKey: [k] });
    all();
  };
}

function useWrite<TVars, TOut = unknown>(fn: (v: TVars) => Promise<TOut>) {
  const invalidate = useVendorInvalidate();
  return useMutation({ mutationFn: fn, onSuccess: invalidate });
}

/** Toglie i campi vuoti: i corpi del contratto sono stretti (un campo non previsto → 400). */
const clean = <T extends object>(v: T) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== '' && x !== null));

export interface NewVendorInput {
  name: string;
  kind: string;
  relationshipOwnerId: string;
  country?: string;
  criticality?: string;
  criticalityRationale?: string;
  note?: string;
}

export function useCreateVendor() {
  return useWrite(async (v: NewVendorInput) => normalizeVendor(await apiRequest<unknown>('/vendors', { method: 'POST', body: clean(v) })));
}

export interface MeasureInput {
  slaId: string;
  period: string;
  vendorValue?: number;
  ownValue?: number;
  measuredAt: string;
  sourceNote: string;
}

export interface MeasureResult {
  measurement: Measurement;
  breach: boolean;
  deviation: number | null;
  contestDueDate: string | null;
  disputeDraftId: string | null;
}

export function useRecordMeasurement() {
  return useWrite(async ({ slaId, ...body }: MeasureInput): Promise<MeasureResult> => {
    const r = await apiRequest<unknown>(`/slas/${enc(slaId)}/measurements`, { method: 'POST', body: clean(body) });
    return {
      measurement: normalizeMeasurement(at(r, 'measurement')),
      breach: bool(r, 'breach') === true,
      deviation: num(r, 'deviation'),
      contestDueDate: str(r, 'contestDueDate'),
      disputeDraftId: str(r, 'disputeDraftId'),
    };
  });
}

export function useImportMeasurements() {
  return useWrite(async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    const r = await apiRequest<unknown>('/slas/measurements/import', { method: 'POST', body: form });
    return { imported: num(r, 'imported') ?? 0, rejected: asArray(at(r, 'rejected')).filter(isObj).map((x) => ({ line: num(x, 'line') ?? 0, reason: str(x, 'reason') ?? '' })) };
  });
}

export interface VendorEventInput {
  vendorId: string;
  systemId?: string;
  occurredAt: string;
  what: string;
  affected?: string;
  personalDataInvolved?: 'yes' | 'no' | 'unknown';
  changeWithoutNotice: boolean;
  slaId?: string;
  /** 0.9.2: documenti dello stesso fornitore già caricati (al massimo 10). */
  documentIds?: string[];
}
export const MAX_EVENT_DOCUMENTS = 10;

export function useReportVendorEvent() {
  return useWrite(async (v: VendorEventInput) => {
    const r = await apiRequest<unknown>('/vendor-events', { method: 'POST', body: clean(v) });
    return {
      event: normalizeVendorEvent(at(r, 'event')),
      obligations: asArray(at(r, 'obligations')).filter(isObj).map((o) => ({ id: str(o, 'id') ?? '', regime: str(o, 'regime') ?? '', deadlineAt: str(o, 'deadlineAt') })),
      proposals: strings(at(r, 'proposals')),
    };
  });
}

export function usePromoteEvent() {
  return useWrite(async (eventId: string) => str(await apiRequest<unknown>(`/vendor-events/${enc(eventId)}/promote`, { method: 'POST', body: {} }), 'incidentId'));
}

export function useOpenDispute() {
  return useWrite(async (v: { vendorId: string; contractId: string; slaMeasurementId?: string; vendorEventId?: string }) => {
    const r = await apiRequest<unknown>('/vendor-disputes', { method: 'POST', body: clean(v) });
    return normalizeDispute(at(r, 'dispute'));
  });
}

export interface DisputeInput {
  fact: string;
  evidenceDocumentIds: string[];
  clauseRef: string;
  effect: string;
  requests: string[];
  requestDueDate: string;
  penaltyAmount?: number;
}

export function useSaveDispute(id: string) {
  return useWrite(async (v: DisputeInput) => normalizeDispute(await apiRequest<unknown>(`/vendor-disputes/${enc(id)}`, { method: 'PUT', body: clean(v) })));
}

export async function fetchDisputeLetter(id: string) {
  const r = await apiRequest<unknown>(`/vendor-disputes/${enc(id)}/letter`);
  return { text: str(r, 'text') ?? '', disclaimer: str(r, 'disclaimer') };
}

export function useSendDispute(id: string) {
  return useWrite(async (v: { sentAt: string; sentChannel: string }) => ({ sentLate: bool(await apiRequest<unknown>(`/vendor-disputes/${enc(id)}/send`, { method: 'POST', body: v }), 'sentLate') === true }));
}

export function useDisputeReply(id: string) {
  return useWrite((v: { receivedAt: string; summary: string }) => apiRequest<unknown>(`/vendor-disputes/${enc(id)}/reply`, { method: 'POST', body: v }));
}

export function useDisputePenalty(id: string) {
  return useWrite(async (v: { decision: 'applied' | 'waived' | 'not_provided'; rationale: string }) => {
    const r = await apiRequest<unknown>(`/vendor-disputes/${enc(id)}/penalty`, { method: 'POST', body: v });
    return { taskId: str(r, 'taskId'), penaltyDecision: str(r, 'penaltyDecision') };
  });
}

export interface PlanInput {
  finalDueDate: string;
  maxExtensions: number;
  escalationOnExhaust: 'caio' | 'board';
  vendorContact: string;
  internalReferentId: string;
  actions: { title: string; closureCriterion: string; expectedEvidence: string; dueDate: string }[];
}

export function useOpenPlan(disputeId: string) {
  return useWrite((v: PlanInput) => apiRequest<unknown>(`/vendor-disputes/${enc(disputeId)}/remediation-plan`, { method: 'POST', body: v }));
}

export function useExtendPlan(planId: string) {
  return useWrite((v: { newDueDate: string; rationale: string }) => apiRequest<unknown>(`/remediation-plans/${enc(planId)}/extensions`, { method: 'POST', body: v }));
}

export interface UploadInput {
  file: File;
  title: string;
  kind?: string;
  provenance?: string;
  purpose?: string;
}

function uploadForm(v: UploadInput) {
  const form = new FormData();
  form.append('file', v.file);
  form.append('title', v.title);
  if (v.kind) form.append('kind', v.kind);
  if (v.provenance) form.append('provenance', v.provenance);
  if (v.purpose) form.append('purpose', v.purpose);
  return form;
}
const uploaded = (r: unknown, v: UploadInput) => ({ documentId: str(r, 'documentId') ?? '', title: str(r, 'title') ?? v.title, provenance: str(r, 'provenance'), kind: str(r, 'kind') ?? v.kind ?? null });

export function useUploadVendorDocument(vendorId: string) {
  return useWrite(async (v: UploadInput) => uploaded(await apiRequest<unknown>(`/vendors/${enc(vendorId)}/documents`, { method: 'POST', body: uploadForm(v) }), v));
}

/** Documento della verifica (scopo `assessment`, legato alla verifica). */
export function useUploadAssessmentDocument(assessmentId: string) {
  return useWrite(async (v: UploadInput) => uploaded(await apiRequest<unknown>(`/vendor-assessments/${enc(assessmentId)}/documents`, { method: 'POST', body: uploadForm(v) }), v));
}

export function useStartAssessment() {
  return useWrite(async (v: { vendorId: string; systemId: string; phase: string }) => {
    const r = await apiRequest<unknown>('/vendor-assessments', { method: 'POST', body: v });
    return normalizeAssessment(at(r, 'assessment'));
  });
}

/**
 * Scarica il file di un documento del fornitore. 0.9.3: un documento che chi guarda non vede nell'elenco risponde 404
 * anche per id (prima veniva scaricato); il board riceve 403. Messaggi in parole semplici.
 */
export async function downloadVendorDocument(id: string, title: string): Promise<void> {
  try {
    await downloadFile(`/vendor-documents/${enc(id)}/file`, title);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404)
      throw new ApiError(404, 'VENDOR_DOCUMENT_NOT_VISIBLE', t('Questo documento non è tra quelli che puoi vedere (riguarda impieghi non tuoi) oppure non c’è più. Se ti serve, chiedilo a chi gestisce il rapporto con il fornitore.'));
    if (err instanceof ApiError && err.status === 403) throw new ApiError(403, 'VENDOR_DOCUMENT_FORBIDDEN', t('Con il tuo ruolo vedi le sintesi ma non scarichi i file dei fornitori.'));
    throw err;
  }
}

export function useSaveAnswers(assessmentId: string) {
  // Il server riscrive la risposta per intero: `evidenceDocumentId` o `note` assenti valgono «nessuno». Per questo si
  // mandano sempre, con `null` quando si toglie la prova (togliere i null qui la lasciava al suo posto nei mock e la
  // cancellava sul server a ogni cambio di risposta).
  return useWrite(async (rows: { questionKey: string; answer: string; note: string | null; evidenceDocumentId: string | null }[]) =>
    normalizeAssessment(
      await apiRequest<unknown>(`/vendor-assessments/${enc(assessmentId)}/answers`, {
        method: 'PUT',
        body: rows.map((x) => ({ questionKey: x.questionKey, answer: x.answer, evidenceDocumentId: x.evidenceDocumentId, note: x.note })),
      }),
    ),
  );
}

export function usePatchAssessment(assessmentId: string) {
  return useWrite(async (v: { verifiabilityLevel?: string }) => normalizeAssessment(await apiRequest<unknown>(`/vendor-assessments/${enc(assessmentId)}`, { method: 'PATCH', body: v })));
}

export function useAssessmentOpinion(assessmentId: string) {
  return useWrite((v: { outcome: string; text: string }) => apiRequest<unknown>(`/vendor-assessments/${enc(assessmentId)}/opinions`, { method: 'POST', body: v }));
}

export function useRenewalOpinion(contractId: string) {
  return useWrite((v: { outcome: string; text: string; systemId?: string }) => apiRequest<unknown>(`/contracts/${enc(contractId)}/renewal/opinions`, { method: 'POST', body: clean(v) }));
}

export function useSaveRenewal(contractId: string) {
  return useWrite(async (v: { nonWaivable: Record<string, 'present' | 'absent'>; noAlternativesRationale?: string }) =>
    normalizeRenewal(await apiRequest<unknown>(`/contracts/${enc(contractId)}/renewal`, { method: 'PUT', body: clean(v) })),
  );
}

export interface ExitPlanInput {
  factors: { exitCost: number; alternatives: number; portability: number; integrationSpecificity: number };
  rationales: { exitCost: string; alternatives: string; portability: string; integrationSpecificity: string };
  lastExportTestAt?: string;
  alternativesList: { name: string; coverage: string; cost: string; transitionTime: string }[];
  /** Euro, ≤ 10¹¹ (0.9.1). Va rimandato a ogni riesame: se manca il server lo azzera. */
  exitCostEstimate?: number;
}

export function useSaveExitPlan(vendorId: string) {
  return useWrite(async (v: ExitPlanInput) => {
    const r = await apiRequest<unknown>(`/vendors/${enc(vendorId)}/exit-plan`, { method: 'PUT', body: clean(v) });
    return { exitPlan: normalizeExitPlan(at(r, 'exitPlan')), portabilityForced: bool(r, 'portabilityForced') === true, explanation: str(r, 'explanation') };
  });
}

/* ---------- Contratti, clausole, DPA, livelli (Parte 2) ---------- */

export interface ContractInput {
  title: string;
  reference?: string;
  startDate: string;
  endDate: string;
  noticeDeadline?: string;
  autoRenew: boolean;
  documentId?: string;
}

/** PATCH: `null` cancella un campo facoltativo (riferimento, disdetta, documento). Le date del rinnovo le ricalcola il server. */
export interface ContractPatch {
  title?: string;
  reference?: string | null;
  startDate?: string;
  endDate?: string;
  noticeDeadline?: string | null;
  autoRenew?: boolean;
  documentId?: string | null;
  status?: 'active' | 'terminated';
}

export function useCreateContract() {
  return useWrite(async (v: ContractInput & { vendorId: string }) => normalizeContract(await apiRequest<unknown>('/contracts', { method: 'POST', body: clean(v) })));
}

export function usePatchContract(contractId: string) {
  return useWrite(async (v: ContractPatch) =>
    normalizeContract(await apiRequest<unknown>(`/contracts/${enc(contractId)}`, { method: 'PATCH', body: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) })),
  );
}

export interface ClauseInput {
  family: string;
  present: 'yes' | 'partial' | 'no' | 'unknown';
  numericTerms?: Record<string, string | number> | null;
  articleRef?: string | null;
  /** Solo se diverso dalla proposta del server, con `enforceableRationale` (≥ 10 caratteri). */
  enforceable?: boolean;
  enforceableRationale?: string | null;
  lastExercisedAt?: string | null;
  note?: string | null;
}

export function useSaveClauses(contractId: string) {
  return useWrite(async (rows: ClauseInput[]) => {
    const body = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([, x]) => x !== undefined)));
    const r = await apiRequest<unknown>(`/contracts/${enc(contractId)}/clauses`, { method: 'PUT', body });
    return asArray(at(r, 'clauses')).filter(isObj).map(clause);
  });
}

export interface DpaInput {
  signedAt: string;
  documentId: string;
  art28Items: Record<string, 'yes' | 'no' | 'partial'>;
  noTrainingOnOurData: 'yes' | 'no' | 'unknown';
  breachNoticeHours?: number | null;
  subprocessorNoticeDays?: number | null;
  objectionRight?: boolean | null;
  transfers?: { country: string; mechanism: 'adequacy' | 'scc' | 'bcr' | 'derogation'; impactAssessmentDone: boolean }[];
  subprocessors?: { name: string; service: string; country: string; notifiedAt?: string | null }[];
}

export function useSaveDpa(contractId: string) {
  return useWrite(async (v: DpaInput) => {
    const r = await apiRequest<unknown>(`/contracts/${enc(contractId)}/dpa`, { method: 'PUT', body: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) });
    return { dpa: dpa(at(r, 'dpa')), warnings: strings(at(r, 'warnings')) };
  });
}

export function useDpaAsEvidence(contractId: string) {
  return useWrite(async (systemIds: string[]) => strings(at(await apiRequest<unknown>(`/contracts/${enc(contractId)}/dpa/use-as-evidence`, { method: 'POST', body: { systemIds } }), 'evidenceIds')));
}

export interface SlaInput {
  systemId?: string | null;
  family: 'technical' | 'outcome_quality' | 'contractual_obligation';
  metric: string;
  definition?: string | null;
  threshold?: { value: number; unit: string; direction: 'min' | 'max' } | null;
  method?: string | null;
  sourceType: 'vendor_only' | 'own' | 'mixed';
  window?: string | null;
  /** null = non indicate (elemento mancante); [] = «nessuna esclusione». */
  exclusions?: { label: string; maxDurationMinutes?: number; noticeHours?: number }[] | null;
  consequence?: string | null;
  contestDeadlineDays?: number | null;
  decadenceDays?: number | null;
}

const slaResult = (r: unknown) => ({ sla: sla(at(r, 'sla')), usable: bool(r, 'usable') === true, badge: badge(at(r, 'badge')) });

export function useCreateSla(contractId: string) {
  return useWrite(async (v: SlaInput) => slaResult(await apiRequest<unknown>(`/contracts/${enc(contractId)}/slas`, { method: 'POST', body: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) })));
}

export function usePatchSla(slaId: string) {
  return useWrite(async (v: Partial<SlaInput> & { active?: boolean }) => slaResult(await apiRequest<unknown>(`/slas/${enc(slaId)}`, { method: 'PATCH', body: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) })));
}

/* ---------- Prova su nostri casi ---------- */

export interface CriterionInput {
  metric: string;
  numerator: string;
  denominator: string;
  segment: string;
  threshold: { value: number; direction: 'min' | 'max'; unit?: string };
}

function ownTestOf(r: unknown): OwnTest | null {
  return normalizeAssessment({ ownTest: at(r, 'ownTest') }).ownTest;
}

export function useSaveCriteria(assessmentId: string) {
  return useWrite(async (criteria: CriterionInput[]) => ownTestOf(await apiRequest<unknown>(`/vendor-assessments/${enc(assessmentId)}/own-test/criteria`, { method: 'PUT', body: { criteria: criteria.map((c) => ({ ...c, threshold: clean(c.threshold) })) } })));
}

export function useFreezeCriteria(assessmentId: string) {
  return useWrite(async () => ownTestOf(await apiRequest<unknown>(`/vendor-assessments/${enc(assessmentId)}/own-test/criteria/freeze`, { method: 'POST', body: {} })));
}

export function useOwnTestResults(assessmentId: string) {
  return useWrite(async (v: { versionTested: string; documentId: string; results: { criterion: string; value: number }[] }) => {
    const r = await apiRequest<unknown>(`/vendor-assessments/${enc(assessmentId)}/own-test/results`, { method: 'POST', body: v });
    return { ownTest: ownTestOf(r), warnings: strings(at(r, 'warnings')) };
  });
}
