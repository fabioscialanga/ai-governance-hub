/**
 * Presidio «Incidenti» e registro unico delle azioni (MVP 2, tappa 1).
 * Forme dedotte da docs/analisi/09-mvp2/01-incidenti-e-azioni.md §4 e §A.4–A.5 e allineate a
 * docs/contratto-api.md (0.7.0). Letture difensive: un campo mancante non rompe le viste.
 */
import { EVENT_TEXT } from '../lib/pendingReduction';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiRequest } from './client';
import { enc, useInvalidateAll, useKey } from './hooks';
import { asArray, at, bool, isObj, num, str, strings } from './normalize';
import type { WorkflowStep } from './types';
import type { Severity } from '../lib/severity';
import { t } from '../i18n';

/* ---------- Tipi ---------- */

export interface PersonRef {
  id: string | null;
  name: string;
  role: string | null;
}

export interface NextStepInfo {
  heading: string;
  sentence: string;
  detail: string | null;
  primaryAction: { kind: string; label: string; taskId: string | null; actionId: string | null } | null;
  /** chi deve agire adesso sul passo corrente (anche se non sei tu) */
  actorId: string | null;
  actorName: string | null;
  /** scadenza del passo corrente (istante) */
  dueAt: string | null;
  overdue: boolean;
  remainingMinutes: number | null;
}

export interface IncidentListItem {
  id: string;
  code: string;
  title: string;
  systemId: string | null;
  systemName: string | null; systemShortName?: string | null;
  status: string;
  statusLabel: string | null;
  severity: Severity | null;
  severityLabel: string | null;
  family: string | null;
  familyLabel: string | null;
  nextStep: { label: string; actorId: string | null; actorName: string | null; taskId: string | null; dueAt: string | null; overdue: boolean; remainingMinutes: number | null } | null;
  /** tocca a chi guarda (calcolato dal server) */
  myTurn: boolean;
  /** 0.10.0: che cosa succede dopo il passo dello stato attuale (dal server) */
  whatHappensNext?: string | null;
  detectedAt: string | null;
  containedAt: string | null;
  closedAt: string | null;
  escalationLevel: number;
  /** reporter | classifier | manager | action_owner | assignee | system_owner | null */
  myRole: string | null;
}

export interface Containment {
  id: string;
  level: string;
  levelLabel: string | null;
  description: string;
  proportionalityRationale: string | null;
  appliedAt: string | null;
  decidedById: string | null;
  decidedByName: string | null;
  urgent: boolean;
  ratifiedByName: string | null;
  /** scadenza della ratifica del CAIO per le misure urgenti */
  ratifyBy: string | null;
  confirmedByName: string | null;
  confirmedAt: string | null;
  liftedAt: string | null;
  liftMode: string | null;
}

export interface IncidentEvent {
  id: string;
  occurredAt: string;
  actorName: string | null;
  action: string;
  /** reminder | overdue | escalation | null (eventi dell'orologio delle scadenze) */
  kind: string | null;
  summary: string;
  rationale: string | null;
}

export interface IncidentDetail {
  id: string;
  code: string;
  title: string;
  whatHappened: string;
  system: { id: string | null; code: string | null; name: string; ownerId: string | null; ownerName: string | null };
  status: string;
  statusLabel: string | null;
  family: string | null;
  familyLabel: string | null;
  detectedBy: string | null;
  urgencyHint: string | null;
  severity: {
    value: Severity | null;
    label: string | null;
    dims: { harmLevel: number | null; extent: number | null; reversibility: number | null };
    explanation: string | null;
    atTriage: Severity | null;
    /** 0.10.0: richiesta di gravità più bassa in attesa (dal server, non più dalla cronologia). */
    pendingRevision: PendingSeverityRevision | null;
  };
  legal: {
    seriousIncidentCandidate: string | null;
    personalDataBreach: string | null;
    breachHighRisk: string | null;
    art26_5: { relevant: boolean; inForce: boolean; inForceFrom: string | null; risk: string | null };
  };
  times: {
    firstEffectAt: string | null;
    firstEffectEstimated: boolean;
    detectedAt: string | null;
    becameAwareAt: string | null;
    reportedAt: string | null;
    triagedAt: string | null;
    containedAt: string | null;
    closedAt: string | null;
    triageDueAt: string | null;
    containmentDueAt: string | null;
    closureDueAt: string | null;
    containedLate: boolean;
  };
  /** il nome del segnalante arriva solo a CAIO, Compliance e responsabile dell'incidente */
  people: { reporter: PersonRef | null; classifier: PersonRef | null; incidentManager: PersonRef | null };
  escalationLevel: number;
  /** livello minimo di contenimento richiesto dalla gravità (es. "c1") */
  minContainmentLevel: string | null;
  minContainmentLevelLabel: string | null;
  containments: Containment[];
  obligationsSummary: { toAssess: number; due: number; overdue: number; nextDeadlineAt: string | null };
  rca: { status: string; version: number; authorName: string | null } | null;
  actionsSummary: { total: number; open: number; declaredDone: number; closed: number };
  /** possibili duplicati (stesso impiego e tipo di problema, aperti entro 7 giorni) */
  related: { id: string; code: string; title: string; status: string | null }[];
  workflow: { id: string | null; currentStep: number | null; totalSteps: number | null; steps: WorkflowStep[] } | null;
  nextStep: NextStepInfo | null;
  allowedActions: string[];
  /** presidio spento o incidente chiuso */
  readOnly: boolean;
  myTurn: boolean;
  closureOverdue: { reason: string | null; expectedDate: string | null; at: string | null } | null;
}

export interface Obligation {
  id: string;
  regime: string;
  regimeLabel: string;
  requirementCode: string | null;
  applicability: string;
  assessment: string;
  status: string;
  explanation: string | null;
  clockStartAt: string | null;
  deadlineAt: string | null;
  deadlineKind: string | null;
  recipientSuggestion: string | null;
  recipient: string | null;
  ownerId: string | null;
  ownerName: string | null;
  submittedAt: string | null;
  reference: string | null;
  statusLabel: string | null;
  overdue: boolean;
  notRequiredRationale: string | null;
  approvedByName: string | null;
  pendingExclusion: { taskId: string | null; proposedByName: string | null } | null;
  /** sottoinsieme di assess, submit, exclude */
  allowedActions: string[];
}

export interface RcaItem {
  id: string;
  text: string;
  canAct?: boolean;
}

export interface Rca {
  status: string;
  version: number;
  causeText: string;
  rootCauses: RcaItem[];
  detectionText: string;
  detectionGaps: RcaItem[];
  lateContainmentCause: string | null;
  vendorInvolved: boolean;
  vendorNote: string | null;
  authorId: string | null;
  authorName: string | null;
  returnReason: string | null;
  returnReasonLabel: string | null;
  returnRationale: string | null;
  validatedByName: string | null;
  /** che cosa manca per inviare (causeText, rootCauses, detectionText, detectionGaps, lateContainmentCause) */
  missing: string[] | null;
  /** avvisi non bloccanti sulle cause generiche */
  genericWarnings: string[];
  lateContainmentRequired: boolean;
  canEdit: boolean;
  versions: { version: number; submittedAt: string | null; status: string }[];
}

export interface ActionListItem {
  id: string;
  code: string;
  title: string;
  originType: string;
  /**
   * audit-0.7.0 (T-199): natura del dovere, scritta solo dal server. La verifica anticipata si riconosce da qui, mai dal
   * titolo: `operational` lavoro operativo, `audit_finding` azione di un rilievo, `early_verification` verifica anticipata.
   */
  dutyKind: 'operational' | 'audit_finding' | 'early_verification';
  originId: string | null;
  /** 0.10.1: «dall’incidente «titolo»», senza codice */
  originLabel: string | null;
  /** 0.10.1: codice dell'incidente d'origine, in un campo suo */
  originCode?: string | null;
  /** audit-0.1.0: rilievo e verifica collegati (azioni nate da una verifica indipendente o verifica anticipata) */
  auditFindingId?: string | null;
  auditEngagementId?: string | null;
  systemId: string | null;
  systemName: string | null; systemShortName?: string | null;
  kind: string | null;
  addresses: string | null;
  addressesRef: string | null;
  ownerId: string | null;
  ownerName: string | null;
  dueDate: string | null;
  originalDueDate: string | null;
  overdue: boolean;
  status: string;
  statusLabel: string | null;
  kindLabel: string | null;
  postponements: number;
  verifierId: string | null;
  verifierName: string | null;
  nextStep: { label: string; actorName: string | null } | null;
  /** 0.10.0: che cosa succede dopo, per stato (con il nome di chi verifica), dal server */
  whatHappensNext?: string | null;
}

export interface PostponementRecord {
  fromDate: string | null;
  toDate: string | null;
  rationale: string | null;
  requestedByName: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  /** pending | approved | rejected | lapsed | superseded */
  status: string;
}

export interface ActionDetail extends ActionListItem {
  description: string | null;
  /** testo della causa o della lacuna che l'azione corregge */
  addressesText: string | null;
  isLegalBreach: boolean;
  verificationOutcomeLabel: string | null;
  verificationRationale: string | null;
  proposedVerifier: { id: string; name: string } | null;
  pendingPostponement: { taskId: string | null; toDate: string | null } | null;
  /** 0.10.0: chi approverebbe il prossimo rinvio o, dal terzo, chi deciderebbe il riesame (detto prima) */
  nextPostponement?: { isReview: boolean; text: string | null; deciderId: string | null; deciderName: string | null } | null;
  /** storia dei rinvii (vecchi e nuovi): chi l'ha chiesto, perché, chi l'ha approvato, com'è finita */
  postponementsHistory: PostponementRecord[];
  /** prossimo passo per chi guarda, calcolato dal server */
  next: { heading: string; sentence: string; primaryAction: { kind: string; label: string; taskId: string | null } | null } | null;
  closureCriterion: string;
  expectedEvidence: string | null;
  observationDays: number;
  declaredDoneAt: string | null;
  declaredDoneByName: string | null;
  doneNote: string | null;
  /** primo giorno in cui si può verificare l'effetto (fine del periodo di osservazione) */
  verifiableFrom: string | null;
  verifiedAt: string | null;
  verifiedByName: string | null;
  verificationOutcome: string | null;
  proofs: { documentId: string; filename: string; sha256: string | null; uploadedByName: string | null; uploadedAt: string | null }[];
  history: IncidentEvent[];
  allowedActions: string[];
}

export interface Person {
  id: string;
  name: string;
  role: string;
  jobTitle: string | null;
  excluded: boolean;
  excludedReason: string | null;
}

/* ---------- Lettura ---------- */

const person = (v: unknown): PersonRef | null =>
  isObj(v) && (str(v, 'name') || str(v, 'id')) ? { id: str(v, 'id'), name: str(v, 'name') ?? '—', role: str(v, 'role') } : null;

const SEVERITIES = ['s1', 's2', 's3', 's4'];
const sev = (v: string | null): Severity | null => (v && SEVERITIES.includes(v.toLowerCase()) ? (v.toLowerCase() as Severity) : null);

function normalizeEvents(v: unknown): IncidentEvent[] {
  return asArray(v, 'events').filter(isObj).map((e, i) => ({
    id: str(e, 'id') ?? `e${i}`,
    occurredAt: str(e, 'occurredAt', 'at') ?? '',
    actorName: str(e, 'actorName'),
    action: str(e, 'action') ?? '',
    kind: str(e, 'kind'),
    // 0.9.6: eventi nuovi senza riassunto → in parole, mai il nome tecnico
    summary: str(e, 'summary') ?? EVENT_TEXT[str(e, 'action') ?? ''] ?? str(e, 'action') ?? '',
    rationale: str(e, 'rationale'),
  }));
}

function normalizeSteps(v: unknown): WorkflowStep[] {
  return asArray(v)
    .filter(isObj)
    .map((s, i) => ({ n: num(s, 'n') ?? i + 1, key: str(s, 'key') ?? undefined, label: str(s, 'label') ?? '', state: (str(s, 'state') ?? 'todo') as WorkflowStep['state'] }));
}

export function normalizeNextStep(v: unknown): NextStepInfo | null {
  if (!isObj(v) || !str(v, 'heading')) return null;
  const pa = at(v, 'primaryAction');
  return {
    heading: str(v, 'heading') ?? '',
    sentence: str(v, 'sentence') ?? '',
    detail: str(v, 'detail'),
    primaryAction: isObj(pa) && str(pa, 'kind')
      ? { kind: str(pa, 'kind') ?? '', label: str(pa, 'label') ?? t('Apri'), taskId: str(pa, 'taskId'), actionId: str(pa, 'actionId') }
      : null,
    actorId: str(v, 'actorId'),
    actorName: str(v, 'actorName'),
    dueAt: str(v, 'dueAt'),
    overdue: bool(v, 'overdue') === true,
    remainingMinutes: num(v, 'remainingMinutes'),
  };
}

export function normalizeIncidentListItem(v: unknown): IncidentListItem {
  const ns = at(v, 'nextStep');
  return {
    id: str(v, 'id') ?? '',
    code: str(v, 'code') ?? '',
    title: str(v, 'title') ?? 'Incidente',
    systemId: str(v, 'systemId', 'system.id'),
    systemName: str(v, 'systemName', 'system.name'), systemShortName: str(v, 'systemShortName'),
    status: str(v, 'status') ?? 'reported',
    statusLabel: str(v, 'statusLabel'),
    severity: sev(str(v, 'severity', 'severity.value')),
    severityLabel: str(v, 'severityLabel', 'severity.label'),
    family: str(v, 'family'),
    familyLabel: str(v, 'familyLabel'),
    nextStep: isObj(ns)
      ? { label: str(ns, 'label') ?? '', actorId: str(ns, 'actorId'), actorName: str(ns, 'actorName'), taskId: str(ns, 'taskId'), dueAt: str(ns, 'dueAt'), overdue: bool(ns, 'overdue') === true, remainingMinutes: num(ns, 'remainingMinutes') }
      : null,
    myTurn: bool(v, 'myTurn') === true,
    whatHappensNext: str(v, 'whatHappensNext'),
    detectedAt: str(v, 'detectedAt'),
    containedAt: str(v, 'containedAt'),
    closedAt: str(v, 'closedAt'),
    escalationLevel: num(v, 'escalationLevel') ?? 0,
    myRole: str(v, 'myRole'),
  };
}

function normalizeContainment(c: unknown, i: number): Containment {
  return {
    id: str(c, 'id') ?? `c${i}`,
    level: str(c, 'level') ?? 'none',
    levelLabel: str(c, 'levelLabel'),
    description: str(c, 'description') ?? '',
    proportionalityRationale: str(c, 'proportionalityRationale'),
    appliedAt: str(c, 'appliedAt'),
    decidedById: str(c, 'decidedBy', 'decidedById'),
    decidedByName: str(c, 'decidedByName'),
    urgent: bool(c, 'urgent') === true,
    ratifiedByName: str(c, 'ratifiedByName'),
    ratifyBy: str(c, 'ratifyBy'),
    confirmedByName: str(c, 'confirmedByName'),
    confirmedAt: str(c, 'confirmedAt'),
    liftedAt: str(c, 'liftedAt'),
    liftMode: str(c, 'liftMode'),
  };
}

export function normalizeIncident(v: unknown): IncidentDetail {
  const wf = at(v, 'workflow');
  return {
    id: str(v, 'id') ?? '',
    code: str(v, 'code') ?? '',
    title: str(v, 'title') ?? 'Incidente',
    whatHappened: str(v, 'whatHappened') ?? '',
    system: {
      id: str(v, 'system.id', 'systemId'),
      code: str(v, 'system.code'),
      name: str(v, 'system.name', 'systemName') ?? 'Impiego',
      ownerId: str(v, 'system.ownerId'),
      ownerName: str(v, 'system.ownerName'),
    },
    status: str(v, 'status') ?? 'reported',
    statusLabel: str(v, 'statusLabel'),
    family: str(v, 'family'),
    familyLabel: str(v, 'familyLabel'),
    detectedBy: str(v, 'detectedBy'),
    urgencyHint: str(v, 'urgencyHint'),
    severity: {
      value: sev(str(v, 'severity.value', 'severity')),
      label: str(v, 'severity.label', 'severityLabel'),
      dims: { harmLevel: num(v, 'severity.dims.harmLevel'), extent: num(v, 'severity.dims.extent'), reversibility: num(v, 'severity.dims.reversibility') },
      explanation: str(v, 'severity.explanation'),
      atTriage: sev(str(v, 'severity.atTriage')),
      pendingRevision: pendingRevisionOf((v as { severity?: { pendingRevision?: unknown } })?.severity?.pendingRevision),
    },
    legal: {
      seriousIncidentCandidate: str(v, 'legal.seriousIncidentCandidate'),
      personalDataBreach: str(v, 'legal.personalDataBreach'),
      breachHighRisk: str(v, 'legal.breachHighRisk'),
      art26_5: {
        relevant: bool(v, 'legal.art26_5.relevant') === true,
        inForce: (bool(v, 'legal.art26_5.inForce') ?? bool(v, 'legal.art26_5.relevant')) === true,
        inForceFrom: str(v, 'legal.art26_5.inForceFrom'),
        risk: str(v, 'legal.art26_5.risk'),
      },
    },
    times: {
      firstEffectAt: str(v, 'times.firstEffectAt'),
      firstEffectEstimated: bool(v, 'times.firstEffectEstimated') === true,
      detectedAt: str(v, 'times.detectedAt'),
      becameAwareAt: str(v, 'times.becameAwareAt'),
      reportedAt: str(v, 'times.reportedAt'),
      triagedAt: str(v, 'times.triagedAt'),
      containedAt: str(v, 'times.containedAt'),
      closedAt: str(v, 'times.closedAt'),
      triageDueAt: str(v, 'times.triageDueAt'),
      containmentDueAt: str(v, 'times.containmentDueAt'),
      closureDueAt: str(v, 'times.closureDueAt'),
      containedLate: bool(v, 'times.containedLate') === true,
    },
    // contratto 0.7.0: campi piatti (reporterName, classifierId/Name, incidentManagerId/Name)
    people: {
      reporter: str(v, 'people.reporterName') ? { id: null, name: str(v, 'people.reporterName')!, role: null } : person(at(v, 'people.reporter')),
      classifier: str(v, 'people.classifierName') ? { id: str(v, 'people.classifierId'), name: str(v, 'people.classifierName')!, role: null } : person(at(v, 'people.classifier')),
      incidentManager: str(v, 'people.incidentManagerName')
        ? { id: str(v, 'people.incidentManagerId'), name: str(v, 'people.incidentManagerName')!, role: null }
        : person(at(v, 'people.incidentManager')),
    },
    escalationLevel: num(v, 'escalationLevel') ?? 0,
    minContainmentLevel: str(v, 'minContainmentLevel', 'containmentMinLevel'),
    minContainmentLevelLabel: str(v, 'minContainmentLevelLabel'),
    containments: asArray(at(v, 'containments')).filter(isObj).map(normalizeContainment),
    obligationsSummary: {
      toAssess: num(v, 'obligationsSummary.toAssess') ?? 0,
      due: num(v, 'obligationsSummary.due') ?? 0,
      overdue: num(v, 'obligationsSummary.overdue') ?? 0,
      nextDeadlineAt: str(v, 'obligationsSummary.nextDeadlineAt'),
    },
    rca: isObj(at(v, 'rca')) ? { status: str(v, 'rca.status') ?? 'draft', version: num(v, 'rca.version') ?? 0, authorName: str(v, 'rca.authorName') } : null,
    actionsSummary: {
      total: num(v, 'actionsSummary.total') ?? 0,
      open: num(v, 'actionsSummary.open') ?? 0,
      declaredDone: num(v, 'actionsSummary.declaredDone') ?? 0,
      closed: num(v, 'actionsSummary.closed') ?? 0,
    },
    related: asArray(at(v, 'related')).filter(isObj).map((r) => ({ id: str(r, 'id') ?? '', code: str(r, 'code') ?? '', title: str(r, 'title') ?? '', status: str(r, 'status') })),
    workflow: isObj(wf) ? { id: str(wf, 'id'), currentStep: num(wf, 'currentStep'), totalSteps: num(wf, 'totalSteps'), steps: normalizeSteps(at(wf, 'steps')) } : null,
    nextStep: normalizeNextStep(at(v, 'nextStep')),
    allowedActions: strings(at(v, 'allowedActions')),
    readOnly: bool(v, 'readOnly') === true,
    myTurn: bool(v, 'myTurn') === true,
    closureOverdue: isObj(at(v, 'closureOverdue')) ? { reason: str(v, 'closureOverdue.reason'), expectedDate: str(v, 'closureOverdue.expectedDate'), at: str(v, 'closureOverdue.at') } : null,
  };
}

export function normalizeObligation(o: unknown, i = 0): Obligation {
  return {
    id: str(o, 'id') ?? `o${i}`,
    regime: str(o, 'regime') ?? '',
    regimeLabel: str(o, 'regimeLabel') ?? str(o, 'regime') ?? 'Comunicazione',
    requirementCode: str(o, 'requirementCode'),
    applicability: str(o, 'applicability') ?? 'applies',
    assessment: str(o, 'assessment') ?? 'to_assess',
    status: str(o, 'status') ?? 'to_assess',
    explanation: str(o, 'explanation'),
    clockStartAt: str(o, 'clockStartAt'),
    deadlineAt: str(o, 'deadlineAt'),
    deadlineKind: str(o, 'deadlineKind'),
    recipientSuggestion: str(o, 'recipientSuggestion'),
    recipient: str(o, 'recipient'),
    ownerId: str(o, 'ownerId'),
    ownerName: str(o, 'ownerName'),
    submittedAt: str(o, 'submittedAt'),
    reference: str(o, 'reference'),
    statusLabel: str(o, 'statusLabel'),
    overdue: bool(o, 'overdue') === true,
    notRequiredRationale: str(o, 'notRequiredRationale'),
    approvedByName: str(o, 'approvedByName'),
    pendingExclusion: isObj(at(o, 'pendingExclusion')) ? { taskId: str(o, 'pendingExclusion.taskId'), proposedByName: str(o, 'pendingExclusion.proposedByName') } : null,
    allowedActions: strings(at(o, 'allowedActions')),
  };
}

const items = (v: unknown, withCanAct: boolean): RcaItem[] =>
  asArray(v).filter(isObj).map((x, i) => ({ id: str(x, 'id') ?? `i${i}`, text: str(x, 'text') ?? '', ...(withCanAct ? { canAct: bool(x, 'canAct') !== false } : {}) }));

export function normalizeRca(v: unknown): Rca {
  return {
    status: str(v, 'status') ?? 'draft',
    version: num(v, 'version') ?? 0,
    causeText: str(v, 'causeText') ?? '',
    rootCauses: items(at(v, 'rootCauses'), true),
    detectionText: str(v, 'detectionText') ?? '',
    detectionGaps: items(at(v, 'detectionGaps'), false),
    lateContainmentCause: str(v, 'lateContainmentCause'),
    vendorInvolved: bool(v, 'vendorInvolved') === true,
    vendorNote: str(v, 'vendorNote'),
    authorId: str(v, 'authorId'),
    authorName: str(v, 'authorName'),
    returnReason: str(v, 'returnReason'),
    returnReasonLabel: str(v, 'returnReasonLabel'),
    returnRationale: str(v, 'returnRationale'),
    validatedByName: str(v, 'validatedByName'),
    missing: Array.isArray(at(v, 'missing')) ? strings(at(v, 'missing')) : null,
    genericWarnings: strings(at(v, 'genericWarnings')),
    lateContainmentRequired: bool(v, 'lateContainmentRequired') === true,
    canEdit: bool(v, 'canEdit') === true,
    versions: asArray(at(v, 'versions')).filter(isObj).map((x) => ({ version: num(x, 'version') ?? 0, submittedAt: str(x, 'submittedAt'), status: str(x, 'status') ?? '' })),
  };
}

/** Natura del dovere: dal campo del server; per un server precedente alla 0.7.0 si ricava dall'origine (mai dal titolo). */
function dutyKindOf(a: unknown): ActionListItem['dutyKind'] {
  const d = str(a, 'dutyKind');
  if (d === 'operational' || d === 'audit_finding' || d === 'early_verification') return d;
  return str(a, 'originType') === 'audit_finding' ? 'audit_finding' : 'operational';
}

export function normalizeActionListItem(a: unknown): ActionListItem {
  const ns = at(a, 'nextStep');
  return {
    id: str(a, 'id') ?? '',
    code: str(a, 'code') ?? '',
    title: str(a, 'title') ?? 'Azione',
    originType: str(a, 'originType') ?? 'other',
    dutyKind: dutyKindOf(a),
    originId: str(a, 'originId'),
    originLabel: str(a, 'originLabel'),
    originCode: str(a, 'originCode'),
    auditFindingId: str(a, 'auditFindingId'),
    auditEngagementId: str(a, 'auditEngagementId'),
    systemId: str(a, 'systemId'),
    systemName: str(a, 'systemName'), systemShortName: str(a, 'systemShortName'),
    kind: str(a, 'kind'),
    addresses: str(a, 'addresses'),
    addressesRef: str(a, 'addressesRef'),
    ownerId: str(a, 'ownerId'),
    ownerName: str(a, 'ownerName'),
    dueDate: str(a, 'dueDate'),
    originalDueDate: str(a, 'originalDueDate'),
    overdue: bool(a, 'overdue') === true,
    status: str(a, 'status') ?? 'open',
    statusLabel: str(a, 'statusLabel'),
    kindLabel: str(a, 'kindLabel'),
    postponements: num(a, 'postponements') ?? 0,
    verifierId: str(a, 'verifierId'),
    verifierName: str(a, 'verifierName'),
    nextStep: isObj(ns) ? { label: str(ns, 'label') ?? '', actorName: str(ns, 'actorName') } : null,
    whatHappensNext: str(a, 'whatHappensNext'),
  };
}

export function normalizeAction(a: unknown): ActionDetail {
  return {
    ...normalizeActionListItem(a),
    description: str(a, 'description'),
    addressesText: str(a, 'addressesText'),
    isLegalBreach: bool(a, 'isLegalBreach') === true,
    verificationOutcomeLabel: str(a, 'verificationOutcomeLabel'),
    verificationRationale: str(a, 'verificationRationale'),
    proposedVerifier: isObj(at(a, 'proposedVerifier')) && str(a, 'proposedVerifier.id') ? { id: str(a, 'proposedVerifier.id')!, name: str(a, 'proposedVerifier.name') ?? '' } : null,
    nextPostponement: isObj(at(a, 'nextPostponement'))
      ? { isReview: bool(a, 'nextPostponement.isReview') === true, text: str(a, 'nextPostponement.text'), deciderId: str(a, 'nextPostponement.deciderId'), deciderName: str(a, 'nextPostponement.deciderName') }
      : null,
    pendingPostponement: isObj(at(a, 'pendingPostponement')) ? { taskId: str(a, 'pendingPostponement.taskId'), toDate: str(a, 'pendingPostponement.toDate') } : null,
    postponementsHistory: (Array.isArray(at(a, 'postponementsHistory')) ? (at(a, 'postponementsHistory') as unknown[]) : []).filter(isObj).map((x) => ({
      fromDate: str(x, 'fromDate'),
      toDate: str(x, 'toDate'),
      rationale: str(x, 'rationale'),
      requestedByName: str(x, 'requestedByName'),
      approvedByName: str(x, 'approvedByName'),
      approvedAt: str(x, 'approvedAt'),
      status: str(x, 'status') ?? 'pending',
    })),
    next: (() => {
      const n = at(a, 'nextStep');
      if (!isObj(n) || !str(n, 'heading')) return null;
      const pa = at(n, 'primaryAction');
      return {
        heading: str(n, 'heading') ?? '',
        sentence: str(n, 'sentence') ?? '',
        primaryAction: isObj(pa) && str(pa, 'kind') ? { kind: str(pa, 'kind') ?? '', label: str(pa, 'label') ?? '', taskId: str(pa, 'taskId') } : null,
      };
    })(),
    closureCriterion: str(a, 'closureCriterion') ?? '',
    expectedEvidence: str(a, 'expectedEvidence'),
    observationDays: num(a, 'observationDays') ?? 0,
    declaredDoneAt: str(a, 'declaredDoneAt'),
    declaredDoneByName: str(a, 'declaredDoneByName'),
    doneNote: str(a, 'doneNote'),
    verifiableFrom: str(a, 'verifiableFrom', 'availableFrom'),
    verifiedAt: str(a, 'verifiedAt'),
    verifiedByName: str(a, 'verifiedByName'),
    verificationOutcome: str(a, 'verificationOutcome'),
    proofs: asArray(at(a, 'proofs')).filter(isObj).map((p) => ({
      documentId: str(p, 'documentId', 'id') ?? '',
      filename: str(p, 'filename') ?? 'documento',
      sha256: str(p, 'sha256'),
      uploadedByName: str(p, 'uploadedByName'),
      uploadedAt: str(p, 'uploadedAt'),
    })),
    history: normalizeEvents(at(a, 'history')),
    allowedActions: strings(at(a, 'allowedActions')),
  };
}

/* ---------- Hook di lettura ---------- */

export type IncidentStatusFilter = 'open' | 'closed' | 'doubtful' | 'all';

export function useIncidents(status: IncidentStatusFilter = 'open', enabledFlag = true, systemId?: string) {
  const { key, enabled } = useKey('incidents', status, systemId ?? null);
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFlag,
    queryFn: async ({ signal }) =>
      asArray(await apiRequest<unknown>('/incidents', { signal, query: { status, systemId } }), 'incidents').filter(isObj).map(normalizeIncidentListItem),
  });
}

export function useIncident(id: string | undefined) {
  const { key, enabled } = useKey('incident', id);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!id,
    queryFn: async ({ signal }) => normalizeIncident(await apiRequest<unknown>(`/incidents/${enc(id)}`, { signal })),
  });
}

export function useObligations(incidentId: string | undefined, enabledFlag = true) {
  const { key, enabled } = useKey('incident', incidentId, 'obligations');
  return useQuery({
    queryKey: key,
    enabled: enabled && !!incidentId && enabledFlag,
    queryFn: async ({ signal }) => asArray(await apiRequest<unknown>(`/incidents/${enc(incidentId)}/obligations`, { signal }), 'obligations').filter(isObj).map(normalizeObligation),
  });
}

export function useRca(incidentId: string | undefined, enabledFlag = true) {
  const { key, enabled } = useKey('incident', incidentId, 'rca');
  return useQuery({
    queryKey: key,
    enabled: enabled && !!incidentId && enabledFlag,
    queryFn: async ({ signal }) => normalizeRca(await apiRequest<unknown>(`/incidents/${enc(incidentId)}/rca`, { signal })),
  });
}

export function useIncidentTimeline(incidentId: string | undefined, enabledFlag = true) {
  const { key, enabled } = useKey('incident', incidentId, 'timeline');
  return useQuery({
    queryKey: key,
    enabled: enabled && !!incidentId && enabledFlag,
    queryFn: async ({ signal }) => normalizeEvents(await apiRequest<unknown>(`/incidents/${enc(incidentId)}/timeline`, { signal })),
  });
}

export type ActionFilter = 'mine' | 'to_verify' | 'overdue' | 'all';

export function useActions(filter: ActionFilter, extra: { origin?: string; originId?: string; systemId?: string; status?: string } = {}, enabledFlag = true) {
  const { key, enabled } = useKey('actions', filter, extra);
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFlag,
    queryFn: async ({ signal }) =>
      asArray(await apiRequest<unknown>('/actions', { signal, query: { filter, ...extra } }), 'actions').filter(isObj).map(normalizeActionListItem),
  });
}

export function useAction(id: string | undefined) {
  const { key, enabled } = useKey('action', id);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!id,
    queryFn: async ({ signal }) => normalizeAction(await apiRequest<unknown>(`/actions/${enc(id)}`, { signal })),
  });
}

/** 0.10.2: `system_owner` (con `systemId`): chi può essere responsabile dell'impiego, con il motivo di chi no. */
export type PeoplePurpose = 'action_owner' | 'action_verifier' | 'incident_manager' | 'obligation_owner' | 'system_owner';

/**
 * Persone dell'organizzazione tra cui scegliere (contratto 0.7.0, modifica 13: GET /people).
 * Il server dice anche chi rifiuterebbe e perché (`excluded`, `excludedReason`): l'interfaccia mostra la persona
 * disattivata con il motivo, invece di lasciar fallire l'invio.
 */
export function usePeople(purpose: PeoplePurpose, ctx: { actionId?: string | null; incidentId?: string | null; ownerId?: string | null; systemId?: string | null } = {}, enabledFlag = true) {
  const query = { purpose, actionId: ctx.actionId ?? undefined, incidentId: ctx.incidentId ?? undefined, ownerId: ctx.ownerId ?? undefined, systemId: ctx.systemId ?? undefined };
  const { key, enabled } = useKey('people', query);
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFlag,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }): Promise<Person[]> =>
      asArray(await apiRequest<unknown>('/people', { signal, query }), 'people')
        .filter(isObj)
        .map((u) => ({
          id: str(u, 'id') ?? '',
          name: str(u, 'name') ?? '',
          role: str(u, 'role') ?? '',
          jobTitle: str(u, 'jobTitle'),
          excluded: bool(u, 'excluded') === true,
          excludedReason: str(u, 'excludedReason'),
        })),
  });
}

/** Testo dell'opzione di una persona: con il motivo se il server la escluderebbe. */
export function personOption(p: Person, roleText: Record<string, string>): string {
  return `${p.name} · ${roleText[p.role] ?? p.role}${p.excluded && p.excludedReason ? t(' — non può: {reason}', { reason: `${p.excludedReason.charAt(0).toLowerCase()}${p.excludedReason.slice(1)}` }) : ''}`;
}

export function useClosureOverdue(incidentId: string) {
  return useWrite((v: { reason: string; expectedDate: string }) => apiRequest<unknown>(`/incidents/${enc(incidentId)}/closure-overdue`, { method: 'POST', body: v }));
}

/* ---------- Scritture ---------- */

function useIncidentInvalidate() {
  const qc = useQueryClient();
  const all = useInvalidateAll();
  return () => {
    for (const k of ['incidents', 'incident', 'actions', 'action']) void qc.invalidateQueries({ queryKey: [k] });
    all();
  };
}

function useWrite<TVars, TOut = unknown>(fn: (v: TVars) => Promise<TOut>) {
  const invalidate = useIncidentInvalidate();
  // un 409 vuol dire che lo stato è cambiato (o che il server ha già agito: terzo rinvio → riesame aperto): si rileggono i dati
  return useMutation({ mutationFn: fn, onSuccess: invalidate, onError: (e) => { if (e instanceof ApiError && e.status === 409) invalidate(); } });
}

export interface ReportInput {
  systemId: string;
  title: string;
  whatHappened: string;
  detectedAt: string;
  urgencyHint: 'yes' | 'no' | 'unknown';
  detectedBy: string;
  firstEffectAt?: string;
  firstEffectEstimated?: boolean;
  becameAwareAt?: string;
}

export function useReportIncident() {
  return useWrite(async (v: ReportInput) => {
    const body = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== ''));
    const r = await apiRequest<unknown>('/incidents', { method: 'POST', body });
    const inc = at(r, 'incident');
    return { incident: normalizeIncident(isObj(inc) ? inc : r), workflowId: str(r, 'workflowId') };
  });
}

export interface TriageInput {
  family: string;
  harmLevel: number;
  extent: number;
  reversibility: number;
  seriousIncidentCandidate: string;
  personalDataBreach: string;
  breachHighRisk?: string;
  art26_5Risk?: string;
  incidentManagerId: string;
  rationale: string;
}

export function useTriage(id: string) {
  return useWrite((v: TriageInput) => apiRequest<unknown>(`/incidents/${enc(id)}/triage`, { method: 'POST', body: v }));
}

export function useNotAnIncident(id: string) {
  return useWrite((rationale: string) => apiRequest<unknown>(`/incidents/${enc(id)}/not-an-incident`, { method: 'POST', body: { rationale } }));
}

export interface PendingSeverityRevision {
  from: Severity | null;
  fromLabel: string | null;
  to: Severity | null;
  toLabel: string | null;
  requestedById: string | null;
  requestedByName: string | null;
  submittedAt: string | null;
  rationale: string | null;
  taskId: string | null;
  deciderName: string | null;
  dueAt: string | null;
  meanwhile: string | null;
}

function pendingRevisionOf(x: unknown): PendingSeverityRevision | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : null);
  return {
    from: sev(s('from')), fromLabel: s('fromLabel'), to: sev(s('to')), toLabel: s('toLabel'),
    requestedById: s('requestedById'), requestedByName: s('requestedByName'), submittedAt: s('submittedAt'), rationale: s('rationale'),
    taskId: s('taskId'), deciderName: s('deciderName'), dueAt: s('dueAt'), meanwhile: s('meanwhile'),
  };
}

export interface SeverityRevisionInput {
  harmLevel: number;
  extent: number;
  reversibility: number;
  seriousIncidentCandidate?: string;
  personalDataBreach?: string;
  rationale: string;
}
/**
 * Risposta di `POST /incidents/:id/severity-revisions`: 200 se la gravità sale o resta (applicata subito); 202 se scende
 * (decide un'altra persona, `taskId`), oppure già decaduta (`lapsed: true`) se nessuno può deciderla.
 */
export interface SeverityRevisionResult {
  applied: boolean;
  taskId: string | null;
  lapsed: boolean;
  toSeverity: Severity | null;
}
export function useReviseSeverity(id: string) {
  return useWrite(async (v: SeverityRevisionInput): Promise<SeverityRevisionResult> => {
    const r = await apiRequest<unknown>(`/incidents/${enc(id)}/severity-revisions`, { method: 'POST', body: v });
    const rev = at(r, 'revision');
    const status = str(rev, 'status');
    const lapsed = bool(r, 'lapsed') === true;
    return {
      applied: !lapsed && status !== 'pending_authorisation' && !str(r, 'taskId'),
      taskId: str(r, 'taskId'),
      lapsed,
      toSeverity: sev(str(rev, 'toSeverity')),
    };
  });
}

export function useAddContainment(id: string) {
  return useWrite((v: { level: string; description: string; proportionalityRationale: string; appliedAt: string; urgent?: boolean; preservationConfirmed?: boolean }) =>
    apiRequest<unknown>(`/incidents/${enc(id)}/containments`, { method: 'POST', body: v }),
  );
}

export function useMarkContained(id: string) {
  return useWrite((v: { containedAt: string; rationale: string }) => apiRequest<unknown>(`/incidents/${enc(id)}/contained`, { method: 'POST', body: v }));
}

export function useConfirmContainment(id: string) {
  return useWrite((v: { containmentId: string; rationale: string }) =>
    apiRequest<unknown>(`/incidents/${enc(id)}/containments/${enc(v.containmentId)}/confirm`, { method: 'POST', body: { rationale: v.rationale } }),
  );
}

export function useLiftContainment(id: string) {
  return useWrite((v: { containmentId: string; mode: 'lifted' | 'made_permanent'; rationale: string }) =>
    apiRequest<unknown>(`/incidents/${enc(id)}/containments/${enc(v.containmentId)}/lift`, { method: 'POST', body: { mode: v.mode, rationale: v.rationale } }),
  );
}

export function useAssessObligation() {
  return useWrite((v: { id: string; assessment: 'required' | 'not_required'; ownerId?: string; recipient?: string; rationale: string }) => {
    const { id, ...body } = v;
    return apiRequest<unknown>(`/notification-obligations/${enc(id)}`, { method: 'PATCH', body: Object.fromEntries(Object.entries(body).filter(([, x]) => x !== undefined && x !== '')) });
  });
}

export function useSubmitObligation() {
  return useWrite((v: { id: string; submittedAt: string; recipient: string; channel: string; reference?: string; factsEstablished: string; factsProbable?: string; unknowns?: string }) => {
    const { id, ...body } = v;
    return apiRequest<unknown>(`/notification-obligations/${enc(id)}/submit`, { method: 'POST', body: Object.fromEntries(Object.entries(body).filter(([, x]) => x !== undefined && x !== '')) });
  });
}

export interface RcaInput {
  causeText: string;
  /** voci nuove senza id: lo assegna il server */
  rootCauses: { id?: string; text: string; canAct: boolean }[];
  detectionText: string;
  detectionGaps: { id?: string; text: string }[];
  lateContainmentCause?: string | null;
  vendorInvolved: boolean;
  vendorNote?: string | null;
}

export function useSaveRca(incidentId: string) {
  return useWrite(async (v: RcaInput) => normalizeRca(await apiRequest<unknown>(`/incidents/${enc(incidentId)}/rca`, { method: 'PUT', body: v })));
}

export function useSubmitRca(incidentId: string) {
  return useWrite(() => apiRequest<unknown>(`/incidents/${enc(incidentId)}/rca/submit`, { method: 'POST' }));
}

export interface NewActionInput {
  originType: string;
  originId: string;
  kind: string;
  addresses?: string;
  addressesRef?: string;
  title: string;
  description?: string;
  ownerId: string;
  dueDate: string;
  closureCriterion: string;
  expectedEvidence: string;
  verifierId?: string;
}

export function useCreateAction() {
  return useWrite(async (v: NewActionInput) => {
    const body = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== ''));
    const r = await apiRequest<unknown>('/actions', { method: 'POST', body });
    return normalizeAction(isObj(at(r, 'action')) ? at(r, 'action') : r);
  });
}

export function useAttachProof(actionId: string) {
  return useWrite((v: { file: File; note?: string }) => {
    const form = new FormData();
    form.append('file', v.file);
    if (v.note) form.append('note', v.note);
    return apiRequest<unknown>(`/actions/${enc(actionId)}/proofs`, { method: 'POST', body: form });
  });
}

export function useDeclareDone(actionId: string) {
  return useWrite((v: { rationale: string; verifierId?: string }) => apiRequest<unknown>(`/actions/${enc(actionId)}/declare-done`, { method: 'POST', body: v }));
}

export function useVerifyAction(actionId: string) {
  return useWrite((v: { outcome: 'effective' | 'not_done' | 'cause_not_found' | 'recurrent'; rationale: string; newDueDate?: string }) =>
    apiRequest<unknown>(`/actions/${enc(actionId)}/verify`, { method: 'POST', body: v }),
  );
}

export function usePostponeAction(actionId: string) {
  return useWrite((v: { newDueDate: string; rationale: string }) => apiRequest<unknown>(`/actions/${enc(actionId)}/postpone`, { method: 'POST', body: v }));
}

export function useUpdateAction(actionId: string) {
  return useWrite((v: { verifierId?: string; ownerId?: string; title?: string; description?: string; rationale: string }) =>
    apiRequest<unknown>(`/actions/${enc(actionId)}`, { method: 'PATCH', body: v }),
  );
}

export function useAcceptRisk(actionId: string) {
  return useWrite((v: { rationale: string; until: string }) => apiRequest<unknown>(`/actions/${enc(actionId)}/accept-risk`, { method: 'POST', body: v }));
}
