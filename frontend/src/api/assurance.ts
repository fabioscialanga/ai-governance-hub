/**
 * Presidio «Verifiche indipendenti» (MVP 2, tappa 4). Contratto docs/contratto-api-verifiche.md, audit-0.2.0, realizzato
 * dal backend (i dati finti MSW lo imitano, scostamenti di V.14 compresi). Letture difensive come nel resto dell'app: un
 * campo mancante non rompe le viste; i permessi mancanti valgono «no» (default-deny). Con il presidio spento (o un server
 * che non lo conosce) nessuna chiamata parte.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiRequest } from './client';
import { enc, useInvalidateAll, useKey } from './hooks';
import { asArray, at, bool, isObj, num, str, strings } from './normalize';
import { t } from '../i18n';

/* ---------- Tipi ---------- */

export interface AuditAction {
  kind: string;
  label: string;
  planId: string | null;
  engagementId: string | null;
  findingId: string | null;
  taskId: string | null;
  actionId: string | null;
  planItemId: string | null;
  /** audit-0.3.0: per `assess_independence` ed `exclude_member`, la persona da valutare o escludere */
  userId: string | null;
  /** audit-0.4.0: per `open_involvement`, il coinvolgimento da confermare o respingere */
  involvementId: string | null;
}
export interface AuditNextStep {
  heading: string;
  sentence: string;
  primaryAction: AuditAction | null;
  dueDate: string | null;
}
export interface Coverage {
  perimeter: number;
  needed: number;
  achievable: number;
  achievableNeeded: number;
  gap: number | null;
  daysNeeded: number;
  daysAvailable: number | null;
  verified: number;
  previousYear: { year: number; verified: number; perimeter: number } | null;
}
export interface HistoryEntry {
  occurredAt: string;
  actorName: string | null;
  action: string;
  summary: string;
  rationale: string | null;
}
export interface DocRef {
  id: string;
  title: string;
}
export interface FindingRow {
  id: string;
  code: string | null;
  title: string;
  grade: string;
  gradeLabel: string | null;
  criterionKey: string | null;
  systemId: string | null;
  systemName: string | null; systemShortName?: string | null;
  engagementId: string | null;
  engagementCode: string | null;
  status: string;
  statusLabel: string | null;
  decisionDueDate: string | null;
  overdue: boolean;
  isLegalBreach: boolean;
  /** audit-0.2.0: stesso criterio già chiuso sullo stesso impiego entro 24 mesi (grado alzato di uno) */
  recurrent: boolean;
  /** audit-0.4.0: quante volte si è ripresentato; dalla terza sale al CAIO (o al vertice) */
  recurrenceCount: number;
  recurrenceEscalatedAt: string | null;
  ownerName: string | null;
  canOpen: boolean;
  fact: string | null;
  evidence: DocRef[];
  proposedClosureCriterion: string | null;
}
export interface EngagementRow {
  id: string;
  code: string;
  systemId: string | null;
  systemName: string | null; systemShortName?: string | null;
  kindLabel: string | null;
  status: string;
  stepLabel: string | null;
  sentence: string;
  leadAuditorName: string | null;
  reportIssuedAt: string | null;
  canOpen: boolean;
}
export interface AuditTodo {
  kind: string;
  heading: string;
  sentence: string;
  systemName: string | null; systemShortName?: string | null;
  dueDate: string | null;
  overdue: boolean;
  waiting: boolean;
  action: AuditAction | null;
}
export interface AuditIndicator {
  code: string;
  label: string;
  numerator: number | null;
  denominator: number | null;
  note: string | null;
}
export interface AuditOverview {
  nextStep: AuditNextStep | null;
  todo: AuditTodo[];
  plan: { id: string; year: number; status: string; statusLabel: string | null; coverage: Coverage | null; sentence: string; gapDecisionLabel: string | null; reducedIndependence: boolean } | null;
  engagements: EngagementRow[];
  closedEngagements: EngagementRow[];
  findings: FindingRow[];
  indicators: AuditIndicator[];
  permissions: { canGeneratePlan: boolean; canOpenPlan: boolean; canOpenFindings: boolean };
}
export interface PlanItem {
  id: string;
  systemId: string;
  systemName: string | null; systemShortName?: string | null;
  klass: string;
  klassLabel: string | null;
  days: number;
  priorityScore: number | null;
  reasons: string[];
  computedRank: number;
  adoptedRank: number;
  overrideRationale: string | null;
  quarter: string | null;
  verificationType: string | null;
  leadAuditorId: string | null;
  leadAuditorName: string | null;
  leadNote: string | null;
  needed: boolean;
  neededReason: string | null;
  inAchievableSet: boolean;
  covered: boolean | null;
  engagement: { id: string; code: string; status: string; stepLabel: string | null; canOpen: boolean } | null;
  lastVerification: string | null;
}
export interface Workflow {
  currentStep: number | null;
  steps: { n: number; key: string; label: string; state: string }[];
}
export interface Plan {
  id: string;
  year: number;
  status: string;
  statusLabel: string | null;
  generatedAt: string | null;
  generatedByName: string | null;
  priorityPolicyVersion: number | null;
  resources: { internalDays: number; externalDays: number } | null;
  coverage: Coverage | null;
  coverageSentence: string;
  gapDecisionLabel: string | null;
  approvalMode: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  approvalRationale: string | null;
  approvalConditions: string[];
  items: PlanItem[];
  checks: { key: string; label: string; satisfied: boolean; detail: string | null }[];
  workflow: Workflow | null;
  history: HistoryEntry[];
  auditors: { id: string; name: string }[];
  nextStep: AuditNextStep | null;
  /** audit-0.3.0: impieghi entrati in esercizio dopo la generazione (solo in bozza) */
  missingFromPerimeter: { id: string; name: string }[];
  permissions: { canEdit: boolean; canPropose: boolean; canStartEngagements: boolean; canRefreshPerimeter: boolean };
}
/**
 * audit-0.5.0 (V.18 punto 2): un conflitto nasce da un atto proprio della persona, registrato e con data.
 * `source` = da dove viene (system_owner, oversight_design, registry, role, …); `act` = che cosa ha fatto;
 * `ref` = l'oggetto (impiego, punto decisionale, azione, incidente, coinvolgimento); una contestazione al più.
 */
export interface Conflict {
  key: string;
  kind: string;
  label: string;
  date: string | null;
  source: string | null;
  act: string | null;
  ref: { type: string; id: string; code: string | null } | null;
  contestable: boolean;
  contest: { note: string; at: string | null } | null;
}
export interface Criterion {
  key: string;
  description: string;
  expectedEvidence: string;
  mandatory: boolean;
  legal: boolean;
  outcome: { outcome: string; outcomeLabel: string | null; evidence: DocRef[]; note: string; byName: string | null; at: string | null } | null;
  findings: number;
}
/** audit-0.6.0 (T-198): l'invito alla squadra, come lo vede l'invitato */
export interface TeamInvitation {
  acceptance: 'pending' | 'accepted' | string;
  addedById: string | null;
  addedByName: string | null;
  addedAt: string | null;
  /** fino a quando si può rifiutare (inizio del lavoro sul campo) */
  declineUntil: string | null;
  /** che cosa comporta, in parole del server */
  effect: string | null;
}
export interface Engagement {
  /**
   * audit-0.6.0 (T-198): `minimal` per chi è solo invitato, chi ha un'attività sulla verifica senza farne parte, il
   * vertice chiamato a decidere. Nella vista minima mancano criteri, campione, documenti, rilievi e storia.
   */
  access: 'full' | 'minimal';
  accessNote: string | null;
  /** frase di stato (vista minima) */
  sentence: string | null;
  invitation: TeamInvitation | null;
  /** attività della persona su questa verifica (vista minima) */
  myTasks: { id: string; category: string | null; title: string; dueDate: string | null }[];
  /** legami dichiarati da valutare (vista minima del vertice o del CAIO) */
  declarationsToAssess: { userId: string; userName: string | null; otherLinks: string | null; declaredAt: string | null }[];
  id: string;
  code: string;
  kind: string;
  kindLabel: string | null;
  origin: string;
  originLabel: string | null;
  originRef: { actionId: string; code: string; pointId: string | null } | null;
  systemId: string;
  systemName: string | null; systemShortName?: string | null;
  systemOwnerId: string | null;
  systemOwnerName: string | null;
  planId: string | null;
  planYear: number | null;
  leadAuditorId: string | null;
  leadAuditorName: string | null;
  /** audit-0.5.0: `conflicts` null per chi non ha titolo a leggerli (la persona verificata) */
  team: {
    userId: string; name: string | null; role: string | null; declared: boolean; conflicts: Conflict[] | null;
    /** audit-0.6.0 (T-198): invitato (`pending`) o in squadra (`accepted`); chi l'ha aggiunto e quando */
    acceptance: 'pending' | 'accepted' | string; addedByName: string | null; addedAt: string | null;
  }[];
  /** audit-0.5.0 (T-193): sospesa perché manca chi conduce; riprende dallo stesso passo */
  suspension: { at: string | null; from: string | null; fromLabel: string | null; reason: string | null; need: string | null; cancellers: { id: string; name: string; role: string }[] } | null;
  /** audit-0.5.0 (T-193): annullata per decisione motivata */
  cancellation: { byId: string | null; byName: string | null; byRole: string | null; reason: string | null; at: string | null } | null;
  verificationTypeLabel: string | null;
  windowFrom: string | null;
  windowTo: string | null;
  status: string;
  stepLabel: string | null;
  workflow: Workflow | null;
  independence: {
    lookbackMonths: number;
    /** audit-0.2.0 (V.15): da quali dati la piattaforma ricava da sola i coinvolgimenti */
    derivedFrom: string[];
    /** audit-0.5.0 (V.18 punto 1): fonti dei conflitti, ciascuna con l'atto proprio che conta */
    derivedSources: { source: string; act: string }[];
    /** audit-0.2.0 (V.15): che cosa la piattaforma non può ricavare (lo copre la dichiarazione) */
    notDerivable: string[];
    mine: { declared: boolean; autoCheck: Conflict[]; sentence: string } | null;
    declarations: Declaration[];
    /** audit-0.3.0: valutazioni dei legami dichiarati (ammissioni con salvaguardie, esclusioni) */
    assessments: Assessment[];
  };
  /** audit-0.3.0: criteri di legge con esito «non valutabile» (limitazioni d'ambito, anche nel rapporto) */
  scopeLimitations: { key: string; description: string; note: string }[];
  criteria: Criterion[];
  criteriaCommunicatedAt: string | null;
  sample: { strata: { stratum: string; label: string; size: number; selectionRule: string }[]; techniques: { key: string; label: string }[] } | null;
  documents: { id: string; title: string; filename: string | null; uploadedByName: string | null; uploadedAt: string | null; requestId: string | null }[];
  requests: { id: string; title: string; dueDate: string | null; note: string | null; status: string; assigneeId: string | null; assigneeName: string | null }[];
  findings: FindingRow[];
  context: string | null;
  effectivenessJudgement: string | null;
  judgementLabel: string | null;
  conclusions: string | null;
  limitations: string | null;
  reportIssuedAt: string | null;
  countable: boolean;
  countableNote: string | null;
  history: HistoryEntry[];
  candidates: { id: string; name: string; role: string }[];
  stepTaskId: string | null;
  nextStep: AuditNextStep | null;
  permissions: {
    canDeclare: boolean; canManageTeam: boolean; canEditCriteria: boolean; canCommunicate: boolean; canEditSample: boolean; canRecordOutcomes: boolean;
    canRequestEvidence: boolean; canUploadDocument: boolean; canAddFindings: boolean; canIssueReport: boolean; canCompleteStep: boolean;
    /** audit-0.3.0 */
    canAssessIndependence: boolean; canExcludeMembers: boolean;
    /** audit-0.5.0 (T-193): può annullare la verifica, con una motivazione */
    canCancel: boolean;
    /** audit-0.6.0 (T-198): risposta all'invito e rimozione motivata dalla squadra */
    canAcceptInvitation: boolean; canDeclineInvitation: boolean; canRemoveMembers: boolean;
  };
}
export interface AssessmentDecision {
  decision: 'admitted' | 'excluded' | string;
  rationale: string;
  safeguards: string | null;
  assessedByName: string | null;
  assessedByRole: string | null;
  assessedAt: string | null;
}
export interface Assessment extends AssessmentDecision {
  userId: string;
  userName: string | null;
}
export interface Declaration {
  userId: string;
  userName: string | null;
  /** esito dichiarato: `independent` · `to_assess` · `not_independent` */
  outcome: string;
  /** esito dopo la valutazione: `independent` · `admitted` · `excluded` · `to_assess` · `not_independent` */
  effectiveOutcome: string;
  hasOtherLinks: boolean;
  /** null = riservato (chi legge non è il dichiarante, la squadra o chi valuta) */
  otherLinks: string | null;
  assessment: AssessmentDecision | null;
  assessors: { id: string; name: string; role: string }[];
  competenceLabel: string | null;
  competenceNote: string | null;
  dataAccessTitleLabel: string | null;
  dataAccessReference: string | null;
  dataAccessDatedAt: string | null;
  declaredAt: string | null;
  autoCheckFound: number;
}
export interface Involvement {
  id: string;
  systemId: string;
  systemName: string | null; systemShortName?: string | null;
  userId: string;
  userName: string | null;
  kind: string;
  kindLabel: string | null;
  label: string;
  occurredOn: string | null;
  recordedBy: string | null;
  recordedByName: string | null;
  recordedAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokedByName: string | null;
  revocationReason: string | null;
  /** audit-0.4.0 (T-189): dichiarato da sé conta subito; registrato da altri è `proposed` finché una seconda persona non decide */
  status: 'proposed' | 'confirmed' | 'rejected';
  selfDeclared: boolean;
  /** conta per l'indipendenza: confermato e non revocato */
  counts: boolean;
  registeredByName: string | null;
  proposedByName: string | null;
  confirmedByName: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  subjectNote: string | null;
  subjectNoteAt: string | null;
  revocationRequest: { requestedBy: string | null; requestedByName: string | null; requestedAt: string | null; reason: string | null } | null;
  /** che cosa aspetta una seconda persona: la proposta (`record`) o la revoca chiesta (`revocation`) */
  pending: 'record' | 'revocation' | null;
  /** chi può confermare o respingere ciò che è in attesa (vuoto = nessuno oggi) */
  confirmers: { id: string; name: string; role: string }[];
  canRevoke: boolean;
  canDecide: boolean;
  canObserve: boolean;
}
export interface FindingDetail extends FindingRow {
  gradeTermDays: number | null;
  criterion: { key: string; description: string } | null;
  engagement: { id: string; code: string; kindLabel: string | null; leadAuditorName: string | null; reportIssuedAt: string | null } | null;
  auditorName: string | null;
  createdAt: string | null;
  proposedOwnerId: string | null;
  proposedOwnerName: string | null;
  decision: { kind: string; kindLabel: string | null; byName: string | null; at: string | null; rationale: string | null; until: string | null } | null;
  /** status: `pending` in valutazione · `rejected` respinta · `confirmed` accettata (il backend la conserva anche dopo) */
  pertinence: { status: string; proposedByName: string | null; proposedAt: string | null; rationale: string | null; reviewerName: string | null; reviewRationale: string | null } | null;
  action: { id: string; code: string; status: string; ownerName: string | null; dueDate: string | null; verifierName: string | null; verifiedAt: string | null } | null;
  maxDueDate: string | null;
  candidates: { id: string; name: string; role: string }[];
  history: HistoryEntry[];
  nextStep: AuditNextStep | null;
  /** audit-0.3.0: chi può accettare il rischio su questo rilievo (vuoto = nessuno) */
  riskAcceptors: { id: string; name: string; role: string }[];
  permissions: { canDecideAction: boolean; canProposeNotPertinent: boolean; canAcceptRisk: boolean; riskAcceptanceNote: string | null; canReviewPertinence: boolean };
}
export interface SystemAssurance {
  systemId: string;
  sentence: string;
  openFindings: number;
  lastCountableVerification: { date: string | null; typeLabel: string | null; judgementLabel: string | null } | null;
  planItem: { planId: string; year: number; planStatus: string; quarter: string | null; inAchievableSet: boolean | null; reasons: string[]; leadAuditorName: string | null } | null;
  engagements: EngagementRow[];
  nextStep: AuditNextStep | null;
  permissions: { canOpenPlan: boolean };
}
export interface BoardFallbackKind {
  kind: string;
  label: string;
  /** decisioni prese dal vertice */
  count: number;
  /** tutte le decisioni di quel tipo */
  total: number;
  share: number | null;
}
export interface AssuranceDashboard {
  year: number | null;
  coverage: (Coverage & { gapDecision: string | null; planStatus: string | null; resourcesSet: boolean }) | null;
  findings: { awaitingDecision: number; overdue: number; toVerify: number; recurrent: number };
  /** audit-0.5.0: verifiche sospese perché manca chi le conduce */
  suspended: number;
  /** audit-0.5.0 (T-195): decisioni prese dal vertice al posto del CAIO negli ultimi 12 mesi */
  boardFallback: { count: number; periodFrom: string | null; byKind: BoardFallbackKind[] } | null;
}
/** audit-0.5.0 (T-195): GET /audit/board-decisions */
export interface BoardDecisions {
  periodFrom: string | null;
  periodTo: string | null;
  count: number;
  sentence: string;
  byKind: BoardFallbackKind[];
  /** solo per CAIO, Compliance e vertice; gli altri vedono i conteggi */
  items: { kind: string; kindLabel: string | null; at: string | null; systemId: string | null; systemName: string | null; systemShortName?: string | null; byName: string | null; subject: string; why: string | null; engagementId: string | null; findingId: string | null; involvementId: string | null }[];
}
/** audit-0.5.0: GET /audit/involvements/mine */
export interface MyConflicts {
  systemId: string;
  systemName: string | null; systemShortName?: string | null;
  conflicts: Conflict[];
}

/* ---------- Normalizzazione ---------- */

function action(v: unknown): AuditAction | null {
  if (!isObj(v)) return null;
  return {
    kind: str(v, 'kind') ?? '', label: str(v, 'label') ?? t('Apri'), planId: str(v, 'planId'), engagementId: str(v, 'engagementId'), findingId: str(v, 'findingId'),
    taskId: str(v, 'taskId'), actionId: str(v, 'actionId'), planItemId: str(v, 'planItemId'), userId: str(v, 'userId'), involvementId: str(v, 'involvementId'),
  };
}
function nextStep(v: unknown): AuditNextStep | null {
  if (!isObj(v) || !str(v, 'heading')) return null;
  return { heading: str(v, 'heading') ?? '', sentence: str(v, 'sentence') ?? '', primaryAction: action(at(v, 'primaryAction')), dueDate: str(v, 'dueDate') };
}
function coverage(v: unknown): Coverage | null {
  if (!isObj(v)) return null;
  const py = at(v, 'previousYear');
  return {
    perimeter: num(v, 'perimeter') ?? 0, needed: num(v, 'needed') ?? 0, achievable: num(v, 'achievable') ?? 0, achievableNeeded: num(v, 'achievableNeeded') ?? 0, gap: num(v, 'gap'),
    daysNeeded: num(v, 'daysNeeded') ?? 0, daysAvailable: num(v, 'daysAvailable'), verified: num(v, 'verified') ?? 0,
    previousYear: isObj(py) ? { year: num(py, 'year') ?? 0, verified: num(py, 'verified') ?? 0, perimeter: num(py, 'perimeter') ?? 0 } : null,
  };
}
const history = (v: unknown): HistoryEntry[] =>
  asArray(v).filter(isObj).map((h) => ({ occurredAt: str(h, 'occurredAt') ?? '', actorName: str(h, 'actorName'), action: str(h, 'action') ?? '', summary: str(h, 'summary') ?? '', rationale: str(h, 'rationale') }));
const docs = (v: unknown): DocRef[] => asArray(v).filter(isObj).map((d) => ({ id: str(d, 'id') ?? '', title: str(d, 'title') ?? 'documento' }));
const workflow = (v: unknown): Workflow | null =>
  isObj(v) ? { currentStep: num(v, 'currentStep'), steps: asArray(at(v, 'steps')).filter(isObj).map((s) => ({ n: num(s, 'n') ?? 0, key: str(s, 'key') ?? '', label: str(s, 'label') ?? '', state: str(s, 'state') ?? 'todo' })) } : null;
const people = (v: unknown) => asArray(v).filter(isObj).map((c) => ({ id: str(c, 'id') ?? '', name: str(c, 'name') ?? '', role: str(c, 'role') ?? '' }));

function findingRow(f: unknown): FindingRow {
  return {
    id: str(f, 'id') ?? '', code: str(f, 'code'), title: str(f, 'title') ?? '', grade: str(f, 'grade') ?? '', gradeLabel: str(f, 'gradeLabel'), criterionKey: str(f, 'criterionKey'),
    systemId: str(f, 'systemId'), systemName: str(f, 'systemName'), systemShortName: str(f, 'systemShortName'), engagementId: str(f, 'engagementId'), engagementCode: str(f, 'engagementCode'), status: str(f, 'status') ?? '',
    statusLabel: str(f, 'statusLabel'), decisionDueDate: str(f, 'decisionDueDate'), overdue: bool(f, 'overdue') === true, isLegalBreach: bool(f, 'isLegalBreach') === true, recurrent: bool(f, 'recurrent') === true,
    recurrenceCount: num(f, 'recurrenceCount') ?? 0, recurrenceEscalatedAt: str(f, 'recurrenceEscalatedAt'),
    ownerName: str(f, 'ownerName'), canOpen: bool(f, 'canOpen') === true, fact: str(f, 'fact'), evidence: docs(at(f, 'evidence')), proposedClosureCriterion: str(f, 'proposedClosureCriterion'),
  };
}
function engagementRow(e: unknown): EngagementRow {
  return {
    id: str(e, 'id') ?? '', code: str(e, 'code') ?? '', systemId: str(e, 'systemId'), systemName: str(e, 'systemName'), systemShortName: str(e, 'systemShortName'), kindLabel: str(e, 'kindLabel'), status: str(e, 'status') ?? '',
    stepLabel: str(e, 'stepLabel'), sentence: str(e, 'sentence') ?? '', leadAuditorName: str(e, 'leadAuditorName'), reportIssuedAt: str(e, 'reportIssuedAt'), canOpen: bool(e, 'canOpen') === true,
  };
}

export function normalizeOverview(v: unknown): AuditOverview {
  const p = at(v, 'plan');
  return {
    nextStep: nextStep(at(v, 'nextStep')),
    todo: asArray(at(v, 'todo')).filter(isObj).map((t) => ({
      kind: str(t, 'kind') ?? '', heading: str(t, 'heading') ?? '', sentence: str(t, 'sentence') ?? '', systemName: str(t, 'systemName'), systemShortName: str(t, 'systemShortName'), dueDate: str(t, 'dueDate'),
      overdue: bool(t, 'overdue') === true, waiting: bool(t, 'waiting') === true, action: action(at(t, 'action')),
    })),
    plan: isObj(p)
      ? { id: str(p, 'id') ?? '', year: num(p, 'year') ?? 0, status: str(p, 'status') ?? '', statusLabel: str(p, 'statusLabel'), coverage: coverage(at(p, 'coverage')), sentence: str(p, 'sentence') ?? '', gapDecisionLabel: str(p, 'gapDecisionLabel'), reducedIndependence: bool(p, 'reducedIndependence') === true }
      : null,
    engagements: asArray(at(v, 'engagements')).filter(isObj).map(engagementRow),
    closedEngagements: asArray(at(v, 'closedEngagements')).filter(isObj).map(engagementRow),
    findings: asArray(at(v, 'findings')).filter(isObj).map(findingRow),
    indicators: asArray(at(v, 'indicators')).filter(isObj).map((i) => ({ code: str(i, 'code') ?? '', label: str(i, 'label') ?? '', numerator: num(i, 'numerator'), denominator: num(i, 'denominator'), note: str(i, 'note') })),
    permissions: { canGeneratePlan: bool(v, 'permissions.canGeneratePlan') === true, canOpenPlan: bool(v, 'permissions.canOpenPlan') === true, canOpenFindings: bool(v, 'permissions.canOpenFindings') === true },
  };
}

export function normalizePlan(v: unknown): Plan {
  const r = at(v, 'resources');
  const ap = at(v, 'approvalMode');
  return {
    id: str(v, 'id') ?? '', year: num(v, 'year') ?? 0, status: str(v, 'status') ?? 'draft', statusLabel: str(v, 'statusLabel'), generatedAt: str(v, 'generatedAt'), generatedByName: str(v, 'generatedByName'),
    priorityPolicyVersion: num(v, 'priorityPolicyVersion'), resources: isObj(r) ? { internalDays: num(r, 'internalDays') ?? 0, externalDays: num(r, 'externalDays') ?? 0 } : null,
    coverage: coverage(at(v, 'coverage')), coverageSentence: str(v, 'coverageSentence') ?? '', gapDecisionLabel: str(v, 'gapDecisionLabel'), approvalMode: typeof ap === 'string' ? ap : null,
    approvedByName: str(v, 'approvedByName'), approvedAt: str(v, 'approvedAt'), approvalRationale: str(v, 'approvalRationale'), approvalConditions: strings(at(v, 'approvalConditions')),
    items: asArray(at(v, 'items')).filter(isObj).map((i) => {
      const e = at(i, 'engagement');
      const cov = at(i, 'covered');
      return {
        id: str(i, 'id') ?? '', systemId: str(i, 'systemId') ?? '', systemName: str(i, 'systemName'), systemShortName: str(i, 'systemShortName'), klass: str(i, 'klass') ?? 'low', klassLabel: str(i, 'klassLabel'), days: num(i, 'days') ?? 0,
        priorityScore: num(i, 'priorityScore'), reasons: strings(at(i, 'reasons')), computedRank: num(i, 'computedRank') ?? 0, adoptedRank: num(i, 'adoptedRank') ?? 0,
        overrideRationale: str(i, 'overrideRationale'), quarter: str(i, 'quarter'), verificationType: str(i, 'verificationType'), leadAuditorId: str(i, 'leadAuditorId'),
        leadAuditorName: str(i, 'leadAuditorName'), leadNote: str(i, 'leadNote'), needed: bool(i, 'needed') === true, neededReason: str(i, 'neededReason'),
        inAchievableSet: bool(i, 'inAchievableSet') === true, covered: typeof cov === 'boolean' ? cov : null,
        engagement: isObj(e) ? { id: str(e, 'id') ?? '', code: str(e, 'code') ?? '', status: str(e, 'status') ?? '', stepLabel: str(e, 'stepLabel'), canOpen: bool(e, 'canOpen') === true } : null,
        lastVerification: str(i, 'lastVerification'),
      };
    }),
    checks: asArray(at(v, 'checks')).filter(isObj).map((c) => ({ key: str(c, 'key') ?? '', label: str(c, 'label') ?? '', satisfied: bool(c, 'satisfied') === true, detail: str(c, 'detail') })),
    workflow: workflow(at(v, 'workflow')), history: history(at(v, 'history')),
    auditors: asArray(at(v, 'auditors')).filter(isObj).map((a) => ({ id: str(a, 'id') ?? '', name: str(a, 'name') ?? '' })),
    nextStep: nextStep(at(v, 'nextStep')),
    missingFromPerimeter: asArray(at(v, 'missingFromPerimeter')).filter(isObj).map((s) => ({ id: str(s, 'id') ?? '', name: str(s, 'name') ?? 'impiego' })),
    permissions: {
      canEdit: bool(v, 'permissions.canEdit') === true, canPropose: bool(v, 'permissions.canPropose') === true, canStartEngagements: bool(v, 'permissions.canStartEngagements') === true,
      canRefreshPerimeter: bool(v, 'permissions.canRefreshPerimeter') === true,
    },
  };
}

function assessmentDecision(a: unknown): AssessmentDecision | null {
  if (!isObj(a)) return null;
  return {
    decision: str(a, 'decision') ?? '', rationale: str(a, 'rationale') ?? '', safeguards: str(a, 'safeguards'),
    assessedByName: str(a, 'assessedByName'), assessedByRole: str(a, 'assessedByRole'), assessedAt: str(a, 'assessedAt'),
  };
}
export function normalizeInvolvements(v: unknown): Involvement[] {
  return asArray(v).filter(isObj).map((x) => ({
    id: str(x, 'id') ?? '', systemId: str(x, 'systemId') ?? '', systemName: str(x, 'systemName'), systemShortName: str(x, 'systemShortName'), userId: str(x, 'userId') ?? '', userName: str(x, 'userName'),
    kind: str(x, 'kind') ?? '', kindLabel: str(x, 'kindLabel'), label: str(x, 'label') ?? '', occurredOn: str(x, 'occurredOn'),
    recordedBy: str(x, 'recordedBy'), recordedByName: str(x, 'recordedByName'), recordedAt: str(x, 'recordedAt'),
    revokedAt: str(x, 'revokedAt'), revokedBy: str(x, 'revokedBy'), revokedByName: str(x, 'revokedByName'), revocationReason: str(x, 'revocationReason'),
    ...involvementExtra(x),
  }));
}
const INV_STATUS = ['proposed', 'confirmed', 'rejected'] as const;
function involvementExtra(x: Record<string, unknown>) {
  const st = str(x, 'status');
  // un server di audit-0.3.0 non manda lo stato: quei coinvolgimenti contavano subito
  const status = (INV_STATUS as readonly string[]).includes(st ?? '') ? (st as Involvement['status']) : 'confirmed';
  const rr = at(x, 'revocationRequest');
  const pend = str(x, 'pending');
  const revoked = !!str(x, 'revokedAt');
  return {
    status, selfDeclared: bool(x, 'selfDeclared') === true,
    counts: bool(x, 'counts') ?? (status === 'confirmed' && !revoked),
    registeredByName: str(x, 'registeredByName', 'recordedByName'), proposedByName: str(x, 'proposedByName'), confirmedByName: str(x, 'confirmedByName'),
    decidedByName: str(x, 'decidedByName'), decidedAt: str(x, 'decidedAt'), decisionReason: str(x, 'decisionReason'),
    subjectNote: str(x, 'subjectNote'), subjectNoteAt: str(x, 'subjectNoteAt'),
    revocationRequest: isObj(rr) ? { requestedBy: str(rr, 'requestedBy'), requestedByName: str(rr, 'requestedByName'), requestedAt: str(rr, 'requestedAt'), reason: str(rr, 'reason') } : null,
    pending: pend === 'record' || pend === 'revocation' ? pend : null,
    confirmers: people(at(x, 'confirmers')),
    canRevoke: bool(x, 'canRevoke') === true, canDecide: bool(x, 'canDecide') === true, canObserve: bool(x, 'canObserve') === true,
  } as const;
}

/** audit-0.5.0: la forma estesa; con un server audit-0.4.x (solo kind, label, date) la chiave si ricava e non si contesta. */
export function normalizeConflict(c: unknown): Conflict {
  const ref = at(c, 'ref');
  const ct = at(c, 'contest');
  const kind = str(c, 'kind') ?? str(c, 'source') ?? '';
  const source = str(c, 'source');
  return {
    key: str(c, 'key') ?? `${kind}:${str(c, 'label') ?? ''}`, kind, label: str(c, 'label') ?? str(c, 'act') ?? '', date: str(c, 'date'),
    source, act: str(c, 'act'),
    ref: isObj(ref) && str(ref, 'id') ? { type: str(ref, 'type') ?? '', id: str(ref, 'id') ?? '', code: str(ref, 'code') } : null,
    // contestabile solo se il server lo dice (un server vecchio non ha la rotta)
    contestable: bool(c, 'contestable') === true && source !== 'role',
    contest: isObj(ct) && str(ct, 'note') ? { note: str(ct, 'note') ?? '', at: str(ct, 'at') } : null,
  };
}
export const normalizeConflicts = (v: unknown): Conflict[] => asArray(v).filter(isObj).map(normalizeConflict);
const conflicts = normalizeConflicts;
export function normalizeMyConflicts(v: unknown): MyConflicts[] {
  return asArray(v).filter(isObj).map((x) => ({ systemId: str(x, 'systemId') ?? '', systemName: str(x, 'systemName'), systemShortName: str(x, 'systemShortName'), conflicts: conflicts(at(x, 'conflicts')) })).filter((x) => x.conflicts.length > 0);
}
function boardKinds(v: unknown): BoardFallbackKind[] {
  return asArray(v).filter(isObj).map((k) => ({ kind: str(k, 'kind') ?? '', label: str(k, 'label') ?? '', count: num(k, 'count') ?? 0, total: num(k, 'total') ?? 0, share: num(k, 'share') }));
}
export function normalizeBoardDecisions(v: unknown): BoardDecisions {
  return {
    periodFrom: str(v, 'periodFrom'), periodTo: str(v, 'periodTo'), count: num(v, 'count') ?? 0, sentence: str(v, 'sentence') ?? '', byKind: boardKinds(at(v, 'byKind')),
    items: asArray(at(v, 'items')).filter(isObj).map((i) => ({
      kind: str(i, 'kind') ?? '', kindLabel: str(i, 'kindLabel'), at: str(i, 'at'), systemId: str(i, 'systemId'), systemName: str(i, 'systemName'), systemShortName: str(i, 'systemShortName'), byName: str(i, 'byName'),
      subject: str(i, 'subject') ?? '', why: str(i, 'why'), engagementId: str(i, 'engagementId'), findingId: str(i, 'findingId'), involvementId: str(i, 'involvementId'),
    })),
  };
}

export function normalizeEngagement(v: unknown): Engagement {
  const e = normalizeEngagementRaw(v);
  // vista minima: i legami da valutare arrivano in `declarationsToAssess`; li portiamo nella forma delle dichiarazioni,
  // così la finestra di valutazione funziona uguale
  if (e.access === 'minimal' && e.independence.declarations.length === 0 && e.declarationsToAssess.length > 0) {
    e.independence.declarations = e.declarationsToAssess.map((d) => ({
      userId: d.userId, userName: d.userName, outcome: 'to_assess', effectiveOutcome: 'to_assess', hasOtherLinks: true, otherLinks: d.otherLinks, assessment: null, assessors: [],
      competenceLabel: null, competenceNote: null, dataAccessTitleLabel: null, dataAccessReference: null, dataAccessDatedAt: null, declaredAt: d.declaredAt, autoCheckFound: 0,
    }));
  }
  return e;
}
function normalizeEngagementRaw(v: unknown): Engagement {
  const or = at(v, 'originRef');
  const mine = at(v, 'independence.mine');
  const sample = at(v, 'sample');
  const P = (k: string) => bool(v, `permissions.${k}`) === true;
  const inv = at(v, 'invitation');
  return {
    access: str(v, 'access') === 'minimal' ? 'minimal' : 'full',
    accessNote: str(v, 'accessNote'),
    sentence: str(v, 'sentence'),
    invitation: isObj(inv)
      ? { acceptance: str(inv, 'acceptance') ?? 'pending', addedById: str(inv, 'addedById'), addedByName: str(inv, 'addedByName'), addedAt: str(inv, 'addedAt'), declineUntil: str(inv, 'declineUntil'), effect: str(inv, 'effect') }
      : null,
    myTasks: asArray(at(v, 'myTasks')).filter(isObj).map((t) => ({ id: str(t, 'id') ?? '', category: str(t, 'category'), title: str(t, 'title') ?? '', dueDate: str(t, 'dueDate') })),
    declarationsToAssess: asArray(at(v, 'declarationsToAssess')).filter(isObj).map((d) => ({ userId: str(d, 'userId') ?? '', userName: str(d, 'userName'), otherLinks: str(d, 'otherLinks'), declaredAt: str(d, 'declaredAt') })),
    id: str(v, 'id') ?? '', code: str(v, 'code') ?? '', kind: str(v, 'kind') ?? 'standard', kindLabel: str(v, 'kindLabel'), origin: str(v, 'origin') ?? '', originLabel: str(v, 'originLabel'),
    originRef: isObj(or) ? { actionId: str(or, 'actionId') ?? '', code: str(or, 'code') ?? '', pointId: str(or, 'pointId') } : null,
    systemId: str(v, 'systemId') ?? '', systemName: str(v, 'systemName'), systemShortName: str(v, 'systemShortName'), systemOwnerId: str(v, 'systemOwnerId'), systemOwnerName: str(v, 'systemOwnerName'), planId: str(v, 'planId'), planYear: num(v, 'planYear'),
    leadAuditorId: str(v, 'leadAuditorId'), leadAuditorName: str(v, 'leadAuditorName'),
    team: asArray(at(v, 'team')).filter(isObj).map((t) => ({
      userId: str(t, 'userId') ?? '', name: str(t, 'name'), role: str(t, 'role'), declared: bool(t, 'declared') === true,
      conflicts: Array.isArray(at(t, 'conflicts')) ? conflicts(at(t, 'conflicts')) : null,
      // un server precedente alla audit-0.6.0 non manda l'accettazione: chi è in squadra vi è entrato
      acceptance: str(t, 'acceptance') ?? 'accepted', addedByName: str(t, 'addedByName'), addedAt: str(t, 'addedAt'),
    })),
    suspension: (() => {
      const s = at(v, 'suspension');
      return isObj(s) ? { at: str(s, 'at'), from: str(s, 'from'), fromLabel: str(s, 'fromLabel'), reason: str(s, 'reason'), need: str(s, 'need'), cancellers: people(at(s, 'cancellers')) } : null;
    })(),
    cancellation: (() => {
      const c = at(v, 'cancellation');
      return isObj(c) ? { byId: str(c, 'byId'), byName: str(c, 'byName'), byRole: str(c, 'byRole'), reason: str(c, 'reason'), at: str(c, 'at') } : null;
    })(),
    verificationTypeLabel: str(v, 'verificationTypeLabel'), windowFrom: str(v, 'windowFrom'), windowTo: str(v, 'windowTo'), status: str(v, 'status') ?? '', stepLabel: str(v, 'stepLabel'),
    workflow: workflow(at(v, 'workflow')),
    independence: {
      lookbackMonths: num(v, 'independence.lookbackMonths') ?? 24,
      derivedFrom: strings(at(v, 'independence.derivedFrom')),
      derivedSources: asArray(at(v, 'independence.derivedSources')).filter(isObj).map((s) => ({ source: str(s, 'source') ?? '', act: str(s, 'act') ?? '' })),
      notDerivable: strings(at(v, 'independence.notDerivable')),
      mine: isObj(mine) ? { declared: bool(mine, 'declared') === true, autoCheck: conflicts(at(mine, 'autoCheck')), sentence: str(mine, 'sentence') ?? '' } : null,
      declarations: asArray(at(v, 'independence.declarations')).filter(isObj).map((d) => {
        const outcome = str(d, 'outcome') ?? '';
        const ol = at(d, 'otherLinks');
        const has = bool(d, 'hasOtherLinks');
        return {
          userId: str(d, 'userId') ?? '', userName: str(d, 'userName'), outcome, effectiveOutcome: str(d, 'effectiveOutcome') ?? outcome,
          // un server audit-0.2.x non manda hasOtherLinks: si ricava dal testo (assente o «nessuno» = no)
          hasOtherLinks: has ?? (typeof ol === 'string' && ol.trim() !== '' && !/^\s*(nessun[oa]?|no|none)\s*\.?\s*$/i.test(ol)),
          otherLinks: typeof ol === 'string' ? ol : null,
          assessment: assessmentDecision(at(d, 'assessment')),
          assessors: people(at(d, 'assessors')),
          competenceLabel: str(d, 'competenceLabel'), competenceNote: str(d, 'competenceNote'), dataAccessTitleLabel: str(d, 'dataAccessTitleLabel'), dataAccessReference: str(d, 'dataAccessReference'),
          dataAccessDatedAt: str(d, 'dataAccessDatedAt'), declaredAt: str(d, 'declaredAt'), autoCheckFound: num(d, 'autoCheckFound') ?? 0,
        };
      }),
      assessments: asArray(at(v, 'independence.assessments')).filter(isObj).flatMap((a) => {
        const x = assessmentDecision(a);
        return x ? [{ ...x, userId: str(a, 'userId') ?? '', userName: str(a, 'userName') }] : [];
      }),
    },
    scopeLimitations: asArray(at(v, 'scopeLimitations')).filter(isObj).map((s) => ({ key: str(s, 'key') ?? '', description: str(s, 'description') ?? '', note: str(s, 'note') ?? '' })),
    criteria: asArray(at(v, 'criteria')).filter(isObj).map((c) => {
      const o = at(c, 'outcome');
      return {
        key: str(c, 'key') ?? '', description: str(c, 'description') ?? '', expectedEvidence: str(c, 'expectedEvidence') ?? '', mandatory: bool(c, 'mandatory') === true, legal: bool(c, 'legal') === true,
        outcome: isObj(o) ? { outcome: str(o, 'outcome') ?? '', outcomeLabel: str(o, 'outcomeLabel'), evidence: docs(at(o, 'evidence')), note: str(o, 'note') ?? '', byName: str(o, 'byName'), at: str(o, 'at') } : null,
        findings: num(c, 'findings') ?? 0,
      };
    }),
    criteriaCommunicatedAt: str(v, 'criteriaCommunicatedAt'),
    sample: isObj(sample)
      ? {
          strata: asArray(at(sample, 'strata')).filter(isObj).map((s) => ({ stratum: str(s, 'stratum') ?? '', label: str(s, 'label') ?? '', size: num(s, 'size') ?? 0, selectionRule: str(s, 'selectionRule') ?? '' })),
          techniques: asArray(at(sample, 'techniques')).filter(isObj).map((t) => ({ key: str(t, 'key') ?? '', label: str(t, 'label') ?? '' })),
        }
      : null,
    documents: asArray(at(v, 'documents')).filter(isObj).map((d) => ({ id: str(d, 'id') ?? '', title: str(d, 'title') ?? '', filename: str(d, 'filename'), uploadedByName: str(d, 'uploadedByName'), uploadedAt: str(d, 'uploadedAt'), requestId: str(d, 'requestId') })),
    requests: asArray(at(v, 'requests')).filter(isObj).map((r) => ({ id: str(r, 'id') ?? '', title: str(r, 'title') ?? '', dueDate: str(r, 'dueDate'), note: str(r, 'note'), status: str(r, 'status') ?? '', assigneeId: str(r, 'assigneeId'), assigneeName: str(r, 'assigneeName') })),
    findings: asArray(at(v, 'findings')).filter(isObj).map(findingRow),
    context: str(v, 'context'), effectivenessJudgement: str(v, 'effectivenessJudgement'), judgementLabel: str(v, 'judgementLabel'), conclusions: str(v, 'conclusions'), limitations: str(v, 'limitations'),
    reportIssuedAt: str(v, 'reportIssuedAt'), countable: bool(v, 'countable') === true, countableNote: str(v, 'countableNote'), history: history(at(v, 'history')), candidates: people(at(v, 'candidates')), stepTaskId: str(v, 'stepTaskId'),
    nextStep: nextStep(at(v, 'nextStep')),
    permissions: {
      canDeclare: P('canDeclare'), canManageTeam: P('canManageTeam'), canEditCriteria: P('canEditCriteria'), canCommunicate: P('canCommunicate'), canEditSample: P('canEditSample'),
      canRecordOutcomes: P('canRecordOutcomes'), canRequestEvidence: P('canRequestEvidence'), canUploadDocument: P('canUploadDocument'), canAddFindings: P('canAddFindings'),
      canIssueReport: P('canIssueReport'), canCompleteStep: P('canCompleteStep'), canAssessIndependence: P('canAssessIndependence'), canExcludeMembers: P('canExcludeMembers'),
      canCancel: P('canCancel'),
      canAcceptInvitation: P('canAcceptInvitation'), canDeclineInvitation: P('canDeclineInvitation'), canRemoveMembers: P('canRemoveMembers'),
    },
  };
}

export function normalizeFinding(v: unknown): FindingDetail {
  const c = at(v, 'criterion');
  const e = at(v, 'engagement');
  const d = at(v, 'decision');
  const p = at(v, 'pertinence');
  const a = at(v, 'action');
  return {
    ...findingRow(v),
    gradeTermDays: num(v, 'gradeTermDays'), criterion: isObj(c) ? { key: str(c, 'key') ?? '', description: str(c, 'description') ?? '' } : null,
    engagement: isObj(e) ? { id: str(e, 'id') ?? '', code: str(e, 'code') ?? '', kindLabel: str(e, 'kindLabel'), leadAuditorName: str(e, 'leadAuditorName'), reportIssuedAt: str(e, 'reportIssuedAt') } : null,
    auditorName: str(v, 'auditorName'), createdAt: str(v, 'createdAt'), proposedOwnerId: str(v, 'proposedOwnerId'), proposedOwnerName: str(v, 'proposedOwnerName'),
    decision: isObj(d) ? { kind: str(d, 'kind') ?? '', kindLabel: str(d, 'kindLabel'), byName: str(d, 'byName'), at: str(d, 'at'), rationale: str(d, 'rationale'), until: str(d, 'until') } : null,
    pertinence: isObj(p) ? { status: str(p, 'status') ?? '', proposedByName: str(p, 'proposedByName'), proposedAt: str(p, 'proposedAt'), rationale: str(p, 'rationale'), reviewerName: str(p, 'reviewerName'), reviewRationale: str(p, 'reviewRationale') } : null,
    action: isObj(a) ? { id: str(a, 'id') ?? '', code: str(a, 'code') ?? '', status: str(a, 'status') ?? '', ownerName: str(a, 'ownerName'), dueDate: str(a, 'dueDate'), verifierName: str(a, 'verifierName'), verifiedAt: str(a, 'verifiedAt') } : null,
    maxDueDate: str(v, 'maxDueDate'), candidates: people(at(v, 'candidates')), history: history(at(v, 'history')), nextStep: nextStep(at(v, 'nextStep')),
    riskAcceptors: people(at(v, 'riskAcceptors')),
    permissions: {
      canDecideAction: bool(v, 'permissions.canDecideAction') === true, canProposeNotPertinent: bool(v, 'permissions.canProposeNotPertinent') === true,
      canAcceptRisk: bool(v, 'permissions.canAcceptRisk') === true, riskAcceptanceNote: str(v, 'permissions.riskAcceptanceNote'), canReviewPertinence: bool(v, 'permissions.canReviewPertinence') === true,
    },
  };
}

export function normalizeSystemAssurance(v: unknown): SystemAssurance {
  const l = at(v, 'lastCountableVerification');
  const pi = at(v, 'planItem');
  const inSet = at(pi, 'inAchievableSet');
  return {
    systemId: str(v, 'systemId') ?? '', sentence: str(v, 'sentence') ?? '', openFindings: num(v, 'openFindings') ?? 0,
    lastCountableVerification: isObj(l) ? { date: str(l, 'date'), typeLabel: str(l, 'typeLabel'), judgementLabel: str(l, 'judgementLabel') } : null,
    planItem: isObj(pi) ? { planId: str(pi, 'planId') ?? '', year: num(pi, 'year') ?? 0, planStatus: str(pi, 'planStatus') ?? '', quarter: str(pi, 'quarter'), inAchievableSet: typeof inSet === 'boolean' ? inSet : null, reasons: strings(at(pi, 'reasons')), leadAuditorName: str(pi, 'leadAuditorName') } : null,
    engagements: asArray(at(v, 'engagements')).filter(isObj).map(engagementRow),
    nextStep: nextStep(at(v, 'nextStep')),
    permissions: { canOpenPlan: bool(v, 'permissions.canOpenPlan') === true },
  };
}

export function normalizeAssuranceDashboard(v: unknown): AssuranceDashboard | null {
  if (!isObj(v)) return null;
  const c = coverage(at(v, 'coverage'));
  return {
    year: num(v, 'year'),
    coverage: c ? { ...c, gapDecision: str(v, 'coverage.gapDecision'), planStatus: str(v, 'coverage.planStatus'), resourcesSet: bool(v, 'coverage.resourcesSet') === true } : null,
    findings: { awaitingDecision: num(v, 'findings.awaitingDecision') ?? 0, overdue: num(v, 'findings.overdue') ?? 0, toVerify: num(v, 'findings.toVerify') ?? 0, recurrent: num(v, 'findings.recurrent') ?? 0 },
    suspended: num(v, 'suspended') ?? 0,
    boardFallback: isObj(at(v, 'boardFallback')) ? { count: num(v, 'boardFallback.count') ?? 0, periodFrom: str(v, 'boardFallback.periodFrom'), byKind: boardKinds(at(v, 'boardFallback.byKind')) } : null,
  };
}

/* ---------- Letture ---------- */

export function useAuditOverview(enabledFlag = true) {
  const { key, enabled } = useKey('audit');
  return useQuery({ queryKey: key, enabled: enabled && enabledFlag, queryFn: async ({ signal }) => normalizeOverview(await apiRequest<unknown>('/audit/overview', { signal })) });
}
export function useAuditPlan(id: string | undefined) {
  const { key, enabled } = useKey('audit', 'plan', id);
  return useQuery({ queryKey: key, enabled: enabled && !!id, queryFn: async ({ signal }) => normalizePlan(await apiRequest<unknown>(`/audit/plans/${enc(id)}`, { signal })) });
}
export function useEngagement(id: string | undefined) {
  const { key, enabled } = useKey('audit', 'engagement', id);
  return useQuery({ queryKey: key, enabled: enabled && !!id, queryFn: async ({ signal }) => normalizeEngagement(await apiRequest<unknown>(`/audit/engagements/${enc(id)}`, { signal })) });
}
export function useFinding(id: string | undefined) {
  const { key, enabled } = useKey('audit', 'finding', id);
  return useQuery({ queryKey: key, enabled: enabled && !!id, queryFn: async ({ signal }) => normalizeFinding(await apiRequest<unknown>(`/audit/findings/${enc(id)}`, { signal })) });
}
export function useSystemAssurance(systemId: string | undefined, enabledFlag = true) {
  const { key, enabled } = useKey('audit', 'system', systemId);
  return useQuery({ queryKey: key, enabled: enabled && !!systemId && enabledFlag, queryFn: async ({ signal }) => normalizeSystemAssurance(await apiRequest<unknown>(`/systems/${enc(systemId)}/assurance`, { signal })) });
}

/* ---------- Scritture ---------- */

/** Dopo una scrittura si rileggono verifiche, attività, azioni, sorveglianza e la scheda dell'impiego. */
export function useAuditInvalidate() {
  const qc = useQueryClient();
  const all = useInvalidateAll();
  return () => {
    for (const k of ['audit', 'actions', 'notifications', 'system', 'oversight']) void qc.invalidateQueries({ queryKey: [k] });
    all();
  };
}
function useWrite<TVars, TOut = unknown>(fn: (v: TVars) => Promise<TOut>) {
  const invalidate = useAuditInvalidate();
  // T-187 (audit-0.3.0): un 409 vuol dire che qualcun altro ha appena scritto (o lo stato è cambiato): si rileggono i dati
  return useMutation({ mutationFn: fn, onSuccess: invalidate, onError: (e) => { if (e instanceof ApiError && e.status === 409) invalidate(); } });
}
const clean = <T extends object>(v: T) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== ''));

export function useGeneratePlan() {
  return useWrite(async (year: number) => normalizePlan(at(await apiRequest<unknown>('/audit/plans', { method: 'POST', body: { year } }), 'plan')));
}
export function useUpdatePlanItem(planId: string) {
  return useWrite(async (v: { itemId: string; adoptedRank?: number; overrideRationale?: string; quarter?: string; leadAuditorId?: string | null }) => {
    const { itemId, ...rest } = v;
    return normalizePlan(await apiRequest<unknown>(`/audit/plans/${enc(planId)}/items/${enc(itemId)}`, { method: 'PATCH', body: clean(rest) }));
  });
}
export function useSetResources(planId: string) {
  return useWrite(async (v: { internalDays: number; externalDays: number }) => normalizePlan(at(await apiRequest<unknown>(`/audit/plans/${enc(planId)}/resources`, { method: 'PUT', body: v }), 'plan')));
}
export interface NewEngagementInput {
  planItemId?: string;
  originRef?: string;
  systemId?: string;
  leadAuditorId?: string;
  windowFrom: string;
  windowTo: string;
}
export function useCreateEngagement() {
  return useWrite(async (v: NewEngagementInput) => normalizeEngagement(at(await apiRequest<unknown>('/audit/engagements', { method: 'POST', body: clean(v) }), 'engagement')));
}
export function useAddTeamMember(id: string) {
  return useWrite(async (userId: string) => apiRequest<unknown>(`/audit/engagements/${enc(id)}/team`, { method: 'POST', body: { userId } }));
}
export interface DeclarationInput {
  /** audit-0.3.0: «Hai altri legami con l'impiego o con le persone verificate?» */
  hasOtherLinks: boolean;
  /** obbligatoria (≥10 caratteri) se hasOtherLinks; altrimenti assente */
  otherLinks?: string;
  competence: 'adequate' | 'to_integrate';
  competenceNote?: string;
  dataAccessTitle: 'internal_designation' | 'external_processor_appointment';
  dataAccessReference: string;
  dataAccessDatedAt: string;
}
export function useDeclareIndependence(id: string) {
  return useWrite(async (v: DeclarationInput) => apiRequest<unknown>(`/audit/engagements/${enc(id)}/independence`, { method: 'POST', body: clean(v) }));
}
export function useSaveCriteria(id: string) {
  return useWrite(async (criteria: { key?: string; description: string; expectedEvidence: string }[]) => {
    const r = await apiRequest<unknown>(`/audit/engagements/${enc(id)}/criteria`, { method: 'PUT', body: { criteria } });
    // audit-0.3.0: i criteri di legge tolti dall'elenco il server li conserva (in coda) e li elenca qui
    return { retainedLegalKeys: strings(at(r, 'retainedLegalKeys')) };
  });
}
export interface AssessmentInput {
  userId: string;
  decision: 'admit' | 'exclude';
  rationale: string;
  safeguards?: string;
}
/** audit-0.3.0: ammetti con salvaguardie o escludi dalla squadra (anche l'esclusione da parte di chi conduce). */
export function useAssessIndependence(id: string) {
  return useWrite(async (v: AssessmentInput) => {
    const { userId, ...rest } = v;
    const r = await apiRequest<unknown>(`/audit/engagements/${enc(id)}/independence/${enc(userId)}/assessment`, { method: 'POST', body: clean(rest) });
    return { status: str(r, 'status', 'engagement.status') };
  });
}
export function useRefreshPerimeter(planId: string) {
  return useWrite(async () => {
    const r = await apiRequest<unknown>(`/audit/plans/${enc(planId)}/perimeter/refresh`, { method: 'POST', body: {} });
    return { added: strings(at(r, 'added')), plan: normalizePlan(at(r, 'plan')) };
  });
}
export function useInvolvements(enabledFlag = true) {
  const { key, enabled } = useKey('audit', 'involvements');
  return useQuery({ queryKey: key, enabled: enabled && enabledFlag, queryFn: async ({ signal }) => normalizeInvolvements(await apiRequest<unknown>('/audit/involvements', { signal })) });
}
export interface InvolvementInput {
  systemId: string;
  userId: string;
  kind: string;
  label: string;
  occurredOn: string;
}
export interface RecordInvolvementResult {
  id: string;
  /** audit-0.4.0: `confirmed` se dichiarato da sé (conta subito), `proposed` se registrato per un altro */
  status: 'proposed' | 'confirmed';
  selfDeclared: boolean;
  affectedEngagements: string[];
  effective: boolean;
  confirmers: { id: string; name: string; role: string }[];
}
export function useRecordInvolvement() {
  return useWrite(async (v: InvolvementInput): Promise<RecordInvolvementResult> => {
    const r = await apiRequest<unknown>('/audit/involvements', { method: 'POST', body: v });
    const st = str(r, 'status');
    return {
      id: str(r, 'id') ?? '', status: st === 'proposed' ? 'proposed' : 'confirmed', selfDeclared: bool(r, 'selfDeclared') === true,
      affectedEngagements: strings(at(r, 'affectedEngagements')), effective: bool(r, 'effective') === true, confirmers: people(at(r, 'confirmers')),
    };
  });
}
/** audit-0.4.0: la revoca è una richiesta (202) che vale quando la conferma una seconda persona. */
export function useRevokeInvolvement() {
  return useWrite(async (v: { id: string; rationale: string }) => {
    const r = await apiRequest<unknown>(`/audit/involvements/${enc(v.id)}/revoke`, { method: 'POST', body: { rationale: v.rationale } });
    return { revoked: !!str(r, 'revokedAt'), confirmers: people(at(r, 'confirmers')) };
  });
}
/** audit-0.4.0: conferma o respinge ciò che aspetta una decisione (la proposta o la revoca chiesta). */
export function useDecideInvolvement() {
  return useWrite(async (v: { id: string; decision: 'confirm' | 'reject'; rationale: string }) => {
    const r = await apiRequest<unknown>(`/audit/involvements/${enc(v.id)}/${v.decision}`, { method: 'POST', body: { rationale: v.rationale } });
    return { target: str(r, 'target'), status: str(r, 'status'), revokedAt: str(r, 'revokedAt'), affectedEngagements: strings(at(r, 'affectedEngagements')) };
  });
}
/** audit-0.4.0: l'osservazione della persona interessata (una volta). */
export function useObserveInvolvement() {
  return useWrite(async (v: { id: string; note: string }) => apiRequest<unknown>(`/audit/involvements/${enc(v.id)}/observation`, { method: 'POST', body: { note: v.note } }));
}
export function useCommunicateCriteria(id: string) {
  return useWrite(async () => apiRequest<unknown>(`/audit/engagements/${enc(id)}/criteria/communicate`, { method: 'POST', body: {} }));
}
export function useSaveSample(id: string) {
  return useWrite(async (v: { strata: { stratum: string; size: number; selectionRule: string }[]; techniques: string[] }) => apiRequest<unknown>(`/audit/engagements/${enc(id)}/sample`, { method: 'PUT', body: v }));
}
export function useRequestEvidence(id: string) {
  return useWrite(async (v: { title: string; dueDate: string; note?: string }) => apiRequest<unknown>(`/audit/engagements/${enc(id)}/evidence-requests`, { method: 'POST', body: clean(v) }));
}
export function useUploadAuditDocument(id: string) {
  return useWrite(async (v: { file: File; title: string; requestId?: string }) => {
    const form = new FormData();
    form.append('file', v.file);
    form.append('title', v.title);
    if (v.requestId) form.append('requestId', v.requestId);
    const r = await apiRequest<unknown>(`/audit/engagements/${enc(id)}/documents`, { method: 'POST', body: form });
    return { documentId: str(r, 'documentId') ?? '', title: str(r, 'title') ?? v.title };
  });
}
export function useRecordOutcome(id: string) {
  return useWrite(async (v: { key: string; outcome: string; evidenceDocumentIds: string[]; note: string }) => {
    const { key, ...rest } = v;
    return apiRequest<unknown>(`/audit/engagements/${enc(id)}/criteria/${enc(key)}/outcome`, { method: 'PUT', body: rest });
  });
}
export interface FindingInput {
  criterionKey: string;
  title: string;
  fact: string;
  evidenceDocumentIds: string[];
  grade: string;
  proposedClosureCriterion: string;
}
export function useAddFinding(id: string) {
  return useWrite(async (v: FindingInput) => apiRequest<unknown>(`/audit/engagements/${enc(id)}/findings`, { method: 'POST', body: v }));
}
export function useWithdrawFinding() {
  return useWrite(async (findingId: string) => apiRequest<unknown>(`/audit/findings/${enc(findingId)}`, { method: 'DELETE' }));
}
export function useIssueReport(id: string) {
  return useWrite(async (v: { conclusions: string; limitations?: string; effectivenessJudgement?: string }) => apiRequest<unknown>(`/audit/engagements/${enc(id)}/report`, { method: 'POST', body: clean(v) }));
}
export function useCompleteAuditStep() {
  return useWrite(async (taskId: string) => apiRequest<unknown>(`/tasks/${enc(taskId)}/complete`, { method: 'POST', body: {} }));
}
export interface FindingDecisionInput {
  decision: 'action' | 'risk_acceptance' | 'not_pertinent';
  ownerId?: string;
  dueDate?: string;
  until?: string;
  rationale: string;
}
export function useDecideFinding(id: string) {
  return useWrite(async (v: FindingDecisionInput) => apiRequest<unknown>(`/audit/findings/${enc(id)}/decision`, { method: 'POST', body: clean(v) }));
}
/* ---------- audit-0.5.0 ---------- */

/** T-193: annullamento solo per decisione motivata (≥ 20 caratteri), di chi ha `permissions.canCancel`. */
export function useCancelEngagement(id: string) {
  return useWrite(async (rationale: string) => {
    const r = await apiRequest<unknown>(`/audit/engagements/${enc(id)}/cancel`, { method: 'POST', body: { rationale } });
    return { status: str(r, 'status') ?? 'cancelled' };
  });
}
/* ---------- audit-0.6.0 (T-198): invito alla squadra ---------- */

/** Accetta l'invito: da qui la vista intera della verifica. */
export function useAcceptInvitation(id: string) {
  return useWrite(async () => normalizeEngagement(await apiRequest<unknown>(`/audit/engagements/${enc(id)}/team/accept`, { method: 'POST', body: {} })));
}
/** Rifiuta l'invito (fino all'inizio del lavoro sul campo): si esce dalla squadra e la verifica non è più visibile. */
export function useDeclineInvitation(id: string) {
  return useWrite(async (note: string) => apiRequest<unknown>(`/audit/engagements/${enc(id)}/team/decline`, { method: 'POST', body: clean({ note: note.trim() }) }));
}
/** Toglie una persona dalla squadra, con motivazione (≥ 20 caratteri): SoD-AUD-9, le stesse persone che possono annullare. */
export function useRemoveTeamMember(id: string) {
  return useWrite(async (v: { userId: string; rationale: string }) => apiRequest<unknown>(`/audit/engagements/${enc(id)}/team/${enc(v.userId)}/remove`, { method: 'POST', body: { rationale: v.rationale } }));
}

/** T-192: i conflitti a proprio carico, impiego per impiego (solo quelli con almeno un conflitto). */
export function useMyConflicts(enabledFlag = true) {
  const { key, enabled } = useKey('audit', 'involvements', 'mine');
  return useQuery({ queryKey: key, enabled: enabled && enabledFlag, queryFn: async ({ signal }) => normalizeMyConflicts(await apiRequest<unknown>('/audit/involvements/mine', { signal })) });
}
/** T-192: «Non sono d'accordo» su un proprio conflitto: una volta sola, non lo cancella ma lo accompagna. */
export function useContestConflict() {
  return useWrite(async (v: { systemId: string; conflictKey: string; note: string }) => {
    const r = await apiRequest<unknown>('/audit/involvements/contests', { method: 'POST', body: v });
    return normalizeConflict(at(r, 'conflict'));
  });
}
/** T-195: decisioni prese dal vertice al posto del CAIO (12 mesi). */
export function useBoardDecisions(enabledFlag = true) {
  const { key, enabled } = useKey('audit', 'board-decisions');
  return useQuery({ queryKey: key, enabled: enabled && enabledFlag, queryFn: async ({ signal }) => normalizeBoardDecisions(await apiRequest<unknown>('/audit/board-decisions', { signal })) });
}

export function useReviewPertinence(id: string) {
  return useWrite(async (v: { accept: boolean; rationale: string }) => apiRequest<unknown>(`/audit/findings/${enc(id)}/pertinence`, { method: 'POST', body: v }));
}
