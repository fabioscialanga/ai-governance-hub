/**
 * Tipi allineati a backend/openapi.yaml e docs/contratto-api.md (note "backend").
 * normalize.ts legge le risposte in modo difensivo e produce questi tipi.
 */

export type Role =
  | 'caio'
  | 'system_owner'
  | 'compliance'
  | 'security'
  | 'procurement'
  | 'auditor'
  | 'hr'
  | 'board';

export interface Me {
  id: string;
  name: string;
  role: Role | string;
  tenantId: string;
  tenantName: string;
  authMethod?: string;
  /** presidi attivi per l'organizzazione */
  activeModules: string[];
  /** auth-0.1.20: doppia conferma sugli accessi («governo rigoroso degli accessi»), spenta in partenza */
  strictAccessGovernance?: boolean;
  /** auth-0.1.15: indirizzo confermato dalla persona (`null` con l'accesso dimostrativo) */
  emailConfirmed?: boolean | null;
}

export interface DemoUser {
  id: string;
  name: string;
  role: Role | string;
  jobTitle?: string | null;
  tenantId?: string;
  tenantName?: string;
}

export type RiskLevel = 'high' | 'medium' | 'low';
export type Attention = 'decision' | 'attention' | 'ok';
export type WorkflowState = 'blocked' | 'awaiting_you' | 'in_progress';

export interface Decision {
  taskId: string;
  kind: string;
  title: string;
  context: string | null;
  consequenceIfIgnored: string | null;
  dueDate: string | null;
  systemId: string | null;
}

export type ComponentStatus = 'active' | 'informational' | 'not_applicable';

export interface GovernanceComponent {
  key: string;
  label: string;
  numerator: number;
  denominator: number;
  weight?: number;
  status?: ComponentStatus;
  /** sorv-0.1.0: per `human_oversight`, da dove viene il dato */
  provenance?: 'self_declared' | 'independently_verified' | null;
}

export interface Governance {
  score: number;
  previousScore: number | null;
  previousPeriod?: string | null;
  previousRulesVersion?: string | null;
  changeReasons: string[];
  perimeter: string;
  rulesVersion: string;
  components: GovernanceComponent[];
  referenceDate?: string;
}

export interface DashboardWorkflow {
  id: string;
  type: string;
  title: string;
  systemId: string | null;
  currentStep: number;
  totalSteps: number;
  stepLabel: string;
  state: WorkflowState;
  note: string | null;
}

export interface PortfolioItem {
  systemId: string;
  code: string;
  name: string;
  riskLevel: RiskLevel | null;
  attention: Attention;
  ownerName: string | null;
  note: string | null;
  lifecycleStatus?: string;
  aiActCategory?: string | null;
  applicationName?: string | null;
}

export type ProposalStatus = 'draft' | 'accepted' | 'dismissed';

export interface Proposal {
  id: string;
  title: string;
  body: string;
  sources: string[];
  status: ProposalStatus;
  systemId?: string | null;
  taskId?: string | null;
  generatedBy?: string | null;
}

export interface Dashboard {
  decisions: Decision[];
  governance: Governance;
  workflows: DashboardWorkflow[];
  portfolio: PortfolioItem[];
  proposals: Proposal[];
  /** 0.7.0: blocco incidenti (null se il presidio è spento), letto da features/incidents/DashboardIncidents */
  incidents?: unknown;
  /** 0.9.0: blocco fornitori (null se il presidio è spento o per HR), letto da features/vendors/DashboardVendors */
  vendors?: unknown;
  /** sorv-0.1.0: blocco sorveglianza umana (null se il presidio è spento), letto da features/oversight/DashboardOversight */
  oversight?: unknown;
  /** audit-0.1.0: blocco verifiche indipendenti (null se il presidio è spento, per HR e Procurement), letto da features/assurance/DashboardAssurance */
  assurance?: unknown;
  /** report-0.1.0: blocco report al board (null se il presidio è spento o per chi non legge i report), letto da features/board/DashboardBoard */
  board?: unknown;
  /** shadow-0.1.0: blocco usi non autorizzati (assente se il presidio è spento), letto da features/shadow/DashboardShadow */
  shadowAi?: unknown;
}

export type SystemStatus = 'draft' | 'pilot' | 'onboarding' | 'active' | 'suspended' | 'retired';

/** Riepilogo degli obblighi (forma del `summary` della catena, contratto 0.2.0). */
export interface ChainSummary {
  total: number;
  applicable: number;
  /** obblighi la cui applicabilità dipende da fatti ancora ignoti (contati anche in `broken`) */
  undetermined: number;
  complete: number;
  inReview: number;
  broken: number;
  /** applicabili ma non ancora in vigore */
  notDue: number;
}

/** Un impiego dell'AI (nel contratto: "system"). */
export interface SystemListItem {
  id: string;
  code: string;
  /** nome completo (nel dettaglio) */
  name: string;
  /** 0.10.0: nome breve, per elenchi, righe e titoli */
  shortName: string;
  description: string | null;
  applicationId: string | null;
  applicationName: string | null;
  /** rischio organizzativo (valutazione interna), distinto dalla categoria AI Act */
  riskLevel: RiskLevel | null;
  aiActCategory: string | null;
  aiActClassStatus: string | null;
  /** null = ruolo non accertato */
  aiActRoles: string[] | null;
  roleVerifiedAt: string | null;
  status: SystemStatus | string;
  pilotEndsOn: string | null;
  ownerId: string | null;
  ownerName: string | null;
  providerName: string | null;
  systemType: string | null;
  compliance: ChainSummary | null;
  openFacts: string[];
  updatedAt: string | null;
  /** 0.6.0: impiego già sostituito (non più sostituibile) */
  replacedBy: { id: string; code: string; name: string } | null;
  replacesSystemId: string | null;
}

export interface ProfileFact {
  key: string;
  type: 'boolean' | 'enum' | 'enumArray' | string;
  values: string[] | null;
  description: string | null;
  label: string | null;
  question: string | null;
  askWho: string | null;
  /** null = ignoto */
  value: boolean | string | string[] | null;
  editable: boolean;
  /** valore proposto e in attesa di conferma (undefined = nessuna proposta) */
  pendingValue?: boolean | string | string[] | null;
}

/** Un obbligo citato in una dichiarazione. */
export interface ObligationRef {
  code: string;
  title: string;
  reference: string;
}

/** Dichiarazione che riduce o rinvia obblighi (o cambia ruolo, categoria, owner, sperimentazione): resta proposta finché un'altra persona non la conferma. */
export interface Declaration {
  id: string;
  status: string;
  changes: { field: string; label: string | null; question: string | null; before: unknown; after: unknown; beforeText: string | null; afterText: string | null }[];
  reasons: string[];
  preview: { added: string[]; removed: string[]; changed: string[]; postponed: string[] };
  /** obblighi interessati con titolo e riferimento (0.4.0) */
  obligations: Record<'removed' | 'added' | 'changed' | 'postponed', ObligationRef[]>;
  declaredBy: string | null;
  declaredByName: string | null;
  declaredAt: string | null;
  taskId: string | null;
  confirmerName: string | null;
}

export interface SystemDetail extends SystemListItem {
  application: { id: string; name: string; vendorName: string | null } | null;
  businessOwnerName: string | null;
  activatedAt: string | null;
  lastReviewAt: string | null;
  purpose: {
    purpose: string | null;
    process: string | null;
    users: string | null;
    estimatedUsers: number | null;
    impactedPersons: string | null;
    autonomy: string | null;
  };
  technology: { type: string | null; model: string | null; provider: string | null; version: string | null; hosting: string | null };
  data: { categories: string[]; personalData: boolean | null; legalBasis: string | null; retention: string | null; location: string | null };
  classification: {
    aiActCategory: string | null;
    aiActClassStatus: string | null;
    highRiskRoute: string | null;
    annexIIIPoint: string | null;
    art25RoleShift: boolean | null;
    riskLevel: RiskLevel | null;
    criticality: string | null;
    scopeRestriction: string | null;
  };
  profile: { facts: ProfileFact[]; openFacts: string[] };
  pendingDeclaration: Declaration | null;
  pilotStartedOn: string | null;
  /** impiego sostituito (es. nuova sperimentazione al posto di una scaduta) */
  replacesSystem: { id: string; code: string; name: string; lifecycleStatus: string } | null;
  replacedBy: { id: string; code: string; name: string } | null;
  /** 0.6.0: sostituzione in attesa della conferma di Compliance */
  pendingReplacement: { taskId: string; role: 'replaces' | 'replaced'; other: { id: string; code: string; name: string } } | null;
  applicability: { provisional: boolean; evaluatedAt: string | null; summary: ChainSummary | null } | null;
  /** 0.9.0: fornitori che servono l'impiego (null a presidio Fornitori spento) */
  /** 0.9.2: anche stato esplicito della verifica corrente (assessmentState/Label) e il suo id. */
  vendors: { vendorId: string; name: string; role: string; assessmentOutcome: string | null; assessmentId: string | null; assessmentState: string | null; assessmentStateLabel: string | null }[] | null;
}

/** Corpo di POST /systems: essenziale (la registrazione guidata arriverà con il Wizard). */
export interface NewSystemInput {
  name: string;
  description?: string;
  applicationId?: string;
  applicationName?: string;
  aiActRoles?: string[];
  lifecycleStatus?: 'draft' | 'pilot';
  pilotEndsOn?: string;
  /** risposte del profilo (chiavi senza \"system.\") */
  profile?: Record<string, unknown>;
  replacesSystemId?: string;
  personalData?: boolean;
}

export interface Application {
  id: string;
  name: string;
  vendorName: string | null;
  description: string | null;
  systems: { id: string; code: string; name: string; aiActCategory: string | null; lifecycleStatus: string }[];
}

export interface ObligationsChange {
  added: string[];
  removed: string[];
  changed: string[];
  openFacts: string[];
}

export interface CatalogRequirement {
  code: string;
  reference: string;
  title: string;
  summary: string | null;
  appliesFrom: string | null;
}

export interface CatalogFact {
  key: string;
  type: string;
  values: string[] | null;
  description: string | null;
  /** testi in parole semplici dal backend (0.4.0) */
  label: string | null;
  question: string | null;
  askWho: string | null;
  valueLabels: Record<string, string> | null;
}

export interface Module {
  key: string;
  label: string;
  description: string | null;
  alwaysOn: boolean;
  active: boolean;
  changedAt: string | null;
  /** spegnerlo richiede la conferma di una seconda persona */
  requiresSecondApproval: boolean;
  /** sorv-0.2.1 (campo additivo): anche accenderlo richiede la conferma di una seconda persona (oggi «oversight») */
  activationRequiresSecondApproval: boolean;
  pendingChange: { active: boolean; requestedBy: string | null; requestedByName: string | null; requestedAt: string | null; rationale: string | null; taskId: string | null } | null;
  /**
   * report-0.1.0 (campo additivo): funzioni del presidio che il server sa già servire. Un backend che conosce il
   * presidio ma non le sue rotte non lo dichiara: il frontend allora non mostra la voce e non chiama nulla.
   */
  features: string[];
}

export type ChainStatus = 'complete' | 'in_review' | 'broken' | 'not_due';
export type Validity = 'valid' | 'expiring' | 'expired';

export interface ChainRow {
  requirement: { id: string; code?: string; reference: string; title: string; category?: string; framework?: string };
  /** applicable | undetermined (dipende da fatti ignoti) */
  applicability?: string;
  unknownFacts?: string[];
  appliesFrom?: string | null;
  inForce?: boolean;
  control: { id: string; title: string; ownerName: string | null; templateCode?: string } | null;
  evidence: {
    id: string;
    title: string;
    date: string | null;
    validity: Validity | string | null;
    validUntil?: string | null;
    version?: number;
    status?: 'submitted' | 'approved' | 'rejected' | string;
    note?: string | null;
  } | null;
  decision: { status: string; approverName: string | null; date: string | null } | null;
  gap?: { missing: string | null; note: string | null; dueDate: string | null } | null;
  status: ChainStatus;
}

export interface ComplianceChain {
  summary: ChainSummary;
  applicability: {
    rulesVersion: string | null;
    catalogVersion: string | null;
    provisional: boolean;
    openFacts: string[];
    confirmedByName: string | null;
    confirmedAt: string | null;
  } | null;
  rows: ChainRow[];
}

export interface SystemControl {
  id: string;
  title: string;
  requirementCodes: string[];
  requirementReference: string | null;
  evidenceKind: string | null;
  ownerName: string | null;
  dueDate: string | null;
}
export type StepState = 'done' | 'current' | 'blocked' | 'todo';

export interface WorkflowStep {
  n: number;
  key?: string;
  label: string;
  state: StepState;
}

export interface Blocker {
  title: string;
  ownerName: string | null;
  dueDate: string | null;
  taskId?: string | null;
}

export interface SystemWorkflow {
  id: string;
  type: string;
  name: string | null;
  currentStep: number | null;
  totalSteps: number | null;
  stepLabel: string | null;
  note: string | null;
  steps: WorkflowStep[];
  blockers: Blocker[];
}

export interface AuditEvent {
  id: string;
  seq: number | null;
  occurredAt: string;
  /** quando il fatto è stato registrato (0.9.4, storia del fornitore); uguale a `occurredAt` se non è noto */
  recordedAt?: string | null;
  actorName: string | null;
  actorRole: string | null;
  action: string;
  /** 0.10.1: il testo come è stato salvato nel registro (identico, mai ripulito) */
  summary: string;
  /** 0.10.1: la frase da mostrare, composta dal server alla lettura (senza codici interni) */
  presentation?: string | null;
  /** testo registrato con i codici (0.10.1: uguale a `summary`) */
  technicalSummary: string | null;
  codes: string[];
  rationale: string | null;
  /** 0.6.4: lettura del racconto (versione, citazione, risposte) */
  storyRead?: { version: number | null; quote: string | null; answers: { code: string; answer: string }[]; examKind: string | null } | null;
}

export interface AuditPage {
  items: AuditEvent[];
  nextBefore: number | null;
}

export type TaskFilter = 'todo' | 'waiting' | 'done';
export type TaskKind = 'decision' | 'action' | 'review' | string;

export interface TaskListItem {
  id: string;
  kind: TaskKind;
  /** 0.10.0: che cosa succede se nessuno agisce, anche per le attività che non sono decisioni (null se chiusa) */
  consequenceIfIgnored?: string | null;
  /** 0.10.0: data della proposta (solo riduzioni proposte da una persona) */
  submittedAt?: string | null;
  /** 0.10.0: testi della riduzione dal server (T-205): che cosa vale nel frattempo, se decade, se è superata */
  reduction?: TaskReduction | null;
  title: string;
  /** Titolo breve usato nella dashboard (\"Accettare il rischio residuo di …\"). */
  summaryTitle: string | null;
  context: string | null;
  summary: string | null;
  dueDate: string | null;
  systemId: string | null;
  systemName: string | null; systemShortName?: string | null;
  currentStep: number | null;
  totalSteps: number | null;
  unmetConditions: number;
  assigneeName: string | null;
  outcome: string | null;
  /** presidio a cui appartiene l'attività */
  module: string | null;
  /** tipo di attività (es. profile_declaration, module_change, pilot_expired) */
  category: string | null;
  requestedByName: string | null;
  /** 0.6.1: sessione del Wizard da cui nasce l'attività */
  wizardSessionId: string | null;
  /** 0.7.0: scadenza come istante, per i termini in ore (incidenti) */
  dueAt: string | null;
  /** 0.7.0: incidente o azione a cui appartiene l'attività */
  incidentId: string | null;
  actionId: string | null;
  /** 0.9.0: oggetto dell'attività nel presidio Fornitori (null se non pertinente) */
  vendorId: string | null;
  vendorAssessmentId: string | null;
  vendorDisputeId: string | null;
  contractId: string | null;
  /** sorv-0.1.0: punto decisionale dell'attività (presidio Sorveglianza umana; null se non pertinente) */
  decisionPointId: string | null;
  /** audit-0.1.0: piano, verifica o rilievo dell'attività (presidio Verifiche indipendenti; null se non pertinente) */
  auditPlanId?: string | null;
  auditEngagementId?: string | null;
  auditFindingId?: string | null;
  /** audit-0.4.0: attività `audit_involvement_confirmation` (conferma o rifiuto di un coinvolgimento) */
  auditInvolvementId?: string | null;
  /** report-0.1.0: report al board dell'attività (null se non pertinente) */
  boardReportId?: string | null;
  /** shadow-0.1.0: caso o richiesta di strumento degli Usi non autorizzati (null se non pertinente) */
  shadowCaseId?: string | null;
  shadowNeedId?: string | null;
  /** auth-0.1.6 (T-194): la persona assegnataria è disattivata e nessuno può prendere l'attività al suo posto */
  assigneeMissing?: { reason: string | null; need: string | null } | null;
}

export interface TaskFact {
  label: string;
  value: string;
  /** Codice stabile del fatto, quando il server lo manda (es. 'approver_missing', sorv-0.2.2). */
  raw?: string | null;
}

export interface TaskCondition {
  key: string;
  label: string;
  satisfied: boolean;
  /** Condizione "condizionabile": può essere rinviata con "Approva con condizioni" o "Restringi l'ambito". */
  waivable: boolean;
  detail: string | null;
  evidenceId: string | null;
}

export type DecisionAction =
  | 'approve'
  | 'request_integration'
  | 'approve_with_conditions'
  | 'restrict_scope'
  | 'suspend'
  | 'reject';

export type TaskAction = DecisionAction | 'complete';

export interface TaskReduction {
  meanwhile: string | null;
  afterLapse: string | null;
  superseded: string | null;
  protect: string | null;
  outcomeText: string | null;
}

export interface TaskDetail extends TaskListItem {
  /** 0.10.0: sollecito */
  lastNudgeAt?: string | null;
  lastNudgeByName?: string | null;
  nudgeCount?: number;
  canNudge?: boolean;
  nudgeAvailableAt?: string | null;
  nudgeBlockedReason?: string | null;
  /** 0.10.1: frase dell'ultimo sollecito (testo del server) */
  lastNudgeMessage?: string | null;
  /** 0.10.1: frasi predefinite fra cui scegliere (niente testo libero) */
  nudgePhrases?: { key: string; text: string }[];
  /** 0.10.1: chi ha l'attività ha il ruolo da poco («Ha questo ruolo dal …, nominato da …») */
  assigneeRoleNote?: string | null;
  /** mvp3-0.3.3: motivo della chiusura (es. «Verifica annullata: …») */
  outcomeRationale?: string | null;
  workflow: { type: string; name: string | null; currentStep: number | null; steps: WorkflowStep[] } | null;
  facts: TaskFact[];
  conditions: TaskCondition[];
  gateSatisfied: boolean;
  allowedActions: TaskAction[];
  startedAt: string | null;
  startedByName: string | null;
  consequenceIfIgnored: string | null;
  evidenceId: string | null;
  controlId: string | null;
  proposals: Proposal[] | null;
  status: string | null;
  /** false = l'attività appartiene a un presidio disattivato */
  moduleActive: boolean;
  /** per le attività profile_declaration: la proposta da confermare */
  declaration: Declaration | null;
  /** 0.7.0: etichette dei pulsanti decise dal percorso (es. «Valida l’analisi») */
  actionLabels: Partial<Record<DecisionAction, string>> | null;
  /** 0.7.0: motivi codificati richiesti con «Rimanda all’autore» (validazione dell'analisi) */
  reasonCodes: { code: string; label: string }[];
  /** 0.7.0: esiti del riesame di un'azione (action_review) */
  outcomes: { code: string; label: string }[];
  escalationLevel: number;
}

export interface DecisionInput {
  action: DecisionAction;
  rationale: string;
  conditions?: string[];
  /** 0.7.0: motivo codificato del rinvio (validazione dell'analisi delle cause) */
  reasonCode?: string;
  /** 0.7.0: esito del riesame di un'azione, con i campi che richiede */
  outcome?: string;
  newDueDate?: string;
  newTitle?: string;
  newClosureCriterion?: string;
}

export interface Evidence {
  id: string;
  systemId: string | null;
  controlId: string | null;
  title: string;
  /** tipo di documento del catalogo (EVT-…) */
  kind: string | null;
  status: string;
  version: number | string | null;
  sha256: string | null;
  validity: Validity | string | null;
  validUntil: string | null;
  evidenceDate: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  originalFilename: string | null;
  uploadedByName: string | null;
  uploadedAt: string | null;
  reviewedByName: string | null;
  note: string | null;
  /** caricato dal responsabile dell'impiego: vale come sua firma */
  signedAsOwner: boolean | null;
}

export type EvidenceUploadResult = Evidence;

export interface ApiErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}
