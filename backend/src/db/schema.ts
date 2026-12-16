/**
 * Schema del database (Drizzle). Ogni tabella con dati di un'organizzazione ha `tenant_id NOT NULL`.
 * Le tabelle di dominio sono inoltre protette da Row-Level Security (vedi migrazione custom
 * `0001_security.sql`): il server imposta `app.tenant_id` in ogni transazione.
 */
import {
  pgTable,
  pgEnum,
  uuid,
  text,
  integer,
  boolean,
  timestamp,
  date,
  jsonb,
  bigserial,
  index,
  uniqueIndex,
  doublePrecision,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const roleEnum = pgEnum('user_role', [
  'caio',
  'system_owner',
  'compliance',
  'security',
  'procurement',
  'auditor',
  'hr',
  'board',
  /** giro 24 (T-230): amministratore degli accessi senza ruolo di governo (migrazione 0054) */
  'access_admin',
]);
export const lifecycleEnum = pgEnum('lifecycle_status', ['draft', 'pilot', 'onboarding', 'active', 'suspended', 'retired']);
export const aiActCategoryEnum = pgEnum('ai_act_category', [
  'prohibited',
  'high_risk',
  'annex_iii_not_high_risk',
  'transparency_only',
  'minimal',
  'out_of_scope',
]);
export const applicabilityEnum = pgEnum('applicability', ['applicable', 'not_applicable', 'undetermined']);
export const riskLevelEnum = pgEnum('risk_level', ['high', 'medium', 'low']);
export const classStatusEnum = pgEnum('classification_status', ['proposed', 'confirmed']);
export const evidenceStatusEnum = pgEnum('evidence_status', ['submitted', 'approved', 'rejected']);
export const workflowStatusEnum = pgEnum('workflow_status', ['active', 'completed', 'suspended', 'cancelled']);
export const taskKindEnum = pgEnum('task_kind', ['decision', 'action', 'review']);
export const taskStatusEnum = pgEnum('task_status', ['open', 'done', 'cancelled']);
export const proposalStatusEnum = pgEnum('proposal_status', ['draft', 'accepted', 'dismissed']);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  /** Popolazione attesa di sistemi AI (perimetro dello score). Le modifiche sono eventi di registro. */
  expectedAiSystems: integer('expected_ai_systems').notNull(),
  perimeterNote: text('perimeter_note'),
  // fatti del tenant usati dalle regole di applicabilità (null = ignoto)
  isPublicBody: boolean('is_public_body'),
  providesPublicServices: boolean('provides_public_services'),
  employeeCountBand: text('employee_count_band'),
  /** versione della tassonomia e delle regole caricate per il tenant */
  catalogVersion: text('catalog_version'),
  rulesVersion: text('rules_version'),
  /** vocabolario dei fatti del profilo della versione di catalogo caricata (per validazione e UI) */
  profileFacts: jsonb('profile_facts').$type<{ key: string; type: string; values?: string[]; description: string }[]>().notNull().default([]),
  /** MVP 2: modalità di governo (`light` | `enterprise`): decide per esempio chi verifica le chiusure */
  governanceMode: text('governance_mode').notNull().default('light'),
  /** giro 29: «Governo rigoroso degli accessi» (proposte e conferme in due persone sugli accessi); spento in partenza */
  strictAccessGovernance: boolean('strict_access_governance').notNull().default(false),
  strictAccessChangedAt: ts('strict_access_changed_at'),
  strictAccessChangedBy: uuid('strict_access_changed_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** Presidi (moduli) attivi per tenant: ciò che non è attivo non genera obblighi, attività né numeri. */
export const tenantModules = pgTable(
  'tenant_modules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    module: text('module').notNull(),
    active: boolean('active').notNull(),
    changedAt: ts('changed_at').notNull().defaultNow(),
    changedBy: uuid('changed_by'),
    /** richiesta di disattivazione in attesa della conferma di una seconda persona */
    pendingActive: boolean('pending_active'),
    pendingRequestedBy: uuid('pending_requested_by'),
    pendingRequestedAt: ts('pending_requested_at'),
    pendingTaskId: uuid('pending_task_id'),
    pendingRationale: text('pending_rationale'),
  },
  (t) => [uniqueIndex('tenant_modules_uq').on(t.tenantId, t.module)],
);

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    name: text('name').notNull(),
    email: text('email').notNull(),
    role: roleEnum('role').notNull(),
    jobTitle: text('job_title'),
    active: boolean('active').notNull().default(true),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('users_tenant_email_uq').on(t.tenantId, t.email), index('users_tenant_idx').on(t.tenantId)],
);

/** Applicativo (prodotto/piattaforma) che ospita uno o più impieghi. È un raggruppamento, non l'unità del registro. */
export const applications = pgTable(
  'applications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    name: text('name').notNull(),
    vendorName: text('vendor_name'),
    /** MVP 2, tappa 2: fornitore confermato (migrazione 0012, facoltativo; FK verso `vendors`) */
    vendorId: uuid('vendor_id'),
    description: text('description'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('applications_tenant_name_uq').on(t.tenantId, t.name)],
);

/**
 * IMPIEGO di AI (unità del registro, decisione U1). Il nome della tabella resta `ai_systems` e le API
 * restano `/systems` per compatibilità: ogni riga è un impiego (finalità + contesto), non un applicativo.
 * `code` è l'identificativo stabile: mai modificato né riassegnato (trigger e nessuna cancellazione).
 */
export const aiSystems = pgTable(
  'ai_systems',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    /** giro 18 (voce 14): nome breve per elenchi e titoli (2–60 caratteri); se manca vale `shortNameOf(name)` */
    shortName: text('short_name'),
    description: text('description'),
    lifecycleStatus: lifecycleEnum('lifecycle_status').notNull().default('draft'),
    applicationId: uuid('application_id').references(() => applications.id),
    pilotEndsOn: date('pilot_ends_on'),
    /** avvio della sperimentazione: il limite di durata si conta da qui */
    pilotStartedOn: date('pilot_started_on'),
    /** impiego che questo sostituisce (es. una sperimentazione scaduta): legame esplicito, T-83 */
    replacesSystemId: uuid('replaces_system_id'),
    /** livello di rischio ORGANIZZATIVO (residuo), distinto dalla categoria AI Act */
    riskLevel: riskLevelEnum('risk_level'),
    // classificazione AI Act (proposta o confermata)
    aiActCategory: aiActCategoryEnum('ai_act_category'),
    highRiskRoute: text('high_risk_route'),
    annexIIIPoint: text('annex_iii_point'),
    art25RoleShift: boolean('art25_role_shift'),
    aiActClassStatus: classStatusEnum('ai_act_class_status'),
    // ruolo dell'organizzazione rispetto all'AI Act per questo impiego
    aiActRoles: jsonb('ai_act_roles').$type<string[] | null>(),
    roleVerifiedAt: date('role_verified_at'),
    /** fatti del profilo di applicabilità (chiavi `system.*` della tassonomia senza prefisso); assente/null = ignoto */
    profile: jsonb('profile').$type<Record<string, unknown>>().notNull().default({}),
    // versione dei criteri con cui l'impiego è stato valutato
    applicabilityRulesVersion: text('applicability_rules_version'),
    applicabilityCatalogVersion: text('applicability_catalog_version'),
    applicabilityEvaluatedAt: ts('applicability_evaluated_at'),
    criticality: text('criticality'),
    ownerId: uuid('owner_id').references(() => users.id),
    businessOwner: text('business_owner'),
    activationDate: date('activation_date'),
    lastReviewDate: date('last_review_date'),
    // Finalità e uso
    purpose: text('purpose'),
    process: text('process'),
    intendedUsers: text('intended_users'),
    estimatedUsers: integer('estimated_users'),
    impactedPersons: text('impacted_persons'),
    supportedDecisions: text('supported_decisions'),
    autonomyLevel: text('autonomy_level'),
    // Tecnologia
    systemType: text('system_type'),
    providerName: text('provider_name'),
    modelName: text('model_name'),
    modelVersion: text('model_version'),
    endpoint: text('endpoint'),
    usesRag: boolean('uses_rag'),
    usesAgents: boolean('uses_agents'),
    hosting: text('hosting'),
    dependencies: jsonb('dependencies').$type<string[]>().notNull().default([]),
    // Dati
    dataCategories: jsonb('data_categories').$type<string[]>().notNull().default([]),
    dataSources: jsonb('data_sources').$type<string[]>().notNull().default([]),
    personalData: boolean('personal_data'),
    specialCategories: boolean('special_categories'),
    legalBasis: text('legal_basis'),
    retention: text('retention'),
    dataLocation: text('data_location'),
    transfers: text('transfers'),
    scopeRestriction: text('scope_restriction'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ai_systems_tenant_code_uq').on(t.tenantId, t.code),
    index('ai_systems_tenant_idx').on(t.tenantId),
    // un impiego si sostituisce una sola volta (T-88)
    uniqueIndex('ai_systems_replaces_uq').on(t.tenantId, t.replacesSystemId).where(sql`replaces_system_id is not null`),
  ],
);

/** Catalogo dei requisiti (da `tassonomia.json` più le policy interne del tenant), regola di applicabilità come dato. */
export const requirements = pgTable(
  'requirements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    code: text('code').notNull(),
    framework: text('framework').notNull(),
    reference: text('reference').notNull(),
    title: text('title').notNull(),
    summary: text('summary'),
    addressee: text('addressee').notNull(),
    phase: text('phase').notNull(),
    category: text('category').notNull(),
    appliesFrom: jsonb('applies_from').$type<Record<string, unknown>>().notNull(),
    applicability: jsonb('applicability').$type<Record<string, unknown>>().notNull(),
    controlCodes: jsonb('control_codes').$type<string[]>().notNull(),
    verificationStatus: text('verification_status').notNull(),
    verificationNote: text('verification_note'),
    blocking: text('blocking'),
    mvp: integer('mvp').notNull().default(1),
    origin: text('origin').notNull(), // seed | tenant
    catalogVersion: text('catalog_version').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => [uniqueIndex('requirements_tenant_code_uq').on(t.tenantId, t.code)],
);

export const controlTemplates = pgTable(
  'control_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    code: text('code').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    defaultOwnerRole: text('default_owner_role').notNull(),
    frequency: text('frequency'),
    testMethod: text('test_method'),
    lightMode: text('light_mode'),
    evidenceTypes: jsonb('evidence_types').$type<{ code: string; mandatory: boolean }[]>().notNull(),
    origin: text('origin').notNull(),
    catalogVersion: text('catalog_version').notNull(),
  },
  (t) => [uniqueIndex('control_templates_tenant_code_uq').on(t.tenantId, t.code)],
);

export const evidenceTypes = pgTable(
  'evidence_types',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    defaultValidityMonths: integer('default_validity_months'),
    reviewerRole: text('reviewer_role'),
  },
  (t) => [uniqueIndex('evidence_types_tenant_code_uq').on(t.tenantId, t.code)],
);

/** Esito del motore di applicabilità per (impiego, requisito), con la versione dei criteri usata. */
export const systemRequirements = pgTable(
  'system_requirements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    systemId: uuid('system_id').notNull().references(() => aiSystems.id),
    requirementId: uuid('requirement_id').notNull().references(() => requirements.id),
    applicability: applicabilityEnum('applicability').notNull(),
    /** fatti ignoti che rendono il requisito "da determinare" */
    unknownFacts: jsonb('unknown_facts').$type<string[]>().notNull().default([]),
    appliesFrom: date('applies_from').notNull(),
    position: integer('position').notNull().default(0),
    rulesVersion: text('rules_version').notNull(),
    catalogVersion: text('catalog_version').notNull(),
    evaluatedAt: ts('evaluated_at').notNull().defaultNow(),
    confirmedBy: uuid('confirmed_by').references(() => users.id),
    confirmedAt: ts('confirmed_at'),
  },
  (t) => [uniqueIndex('system_requirements_uq').on(t.systemId, t.requirementId), index('system_requirements_tenant_idx').on(t.tenantId)],
);

export const controls = pgTable(
  'controls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    systemId: uuid('system_id').notNull().references(() => aiSystems.id),
    /** modello di controllo del catalogo: un controllo per (impiego, modello), condiviso tra i requisiti che lo richiamano */
    templateCode: text('template_code').notNull(),
    title: text('title').notNull(),
    ownerId: uuid('owner_id').references(() => users.id),
    ownerLabel: text('owner_label'),
    evidenceKind: text('evidence_kind').notNull(),
    expectedEvidence: text('expected_evidence'),
    gapNote: text('gap_note'),
    dueDate: date('due_date'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('controls_system_template_uq').on(t.systemId, t.templateCode),
    index('controls_system_idx').on(t.systemId),
    index('controls_tenant_idx').on(t.tenantId),
  ],
);

export const evidence = pgTable(
  'evidence',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    systemId: uuid('system_id').notNull().references(() => aiSystems.id),
    controlId: uuid('control_id').notNull().references(() => controls.id),
    title: text('title').notNull(),
    kind: text('kind').notNull(),
    version: integer('version').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    originalFilename: text('original_filename'),
    status: evidenceStatusEnum('status').notNull().default('submitted'),
    evidenceDate: date('evidence_date'),
    validUntil: date('valid_until'),
    note: text('note'),
    uploadedBy: uuid('uploaded_by').notNull().references(() => users.id),
    /** chi ha caricato era l'owner dell'impiego in quel momento ("firma" dell'owner) */
    signedAsOwner: boolean('signed_as_owner').notNull().default(false),
    uploadedAt: ts('uploaded_at').notNull().defaultNow(),
    reviewedBy: uuid('reviewed_by').references(() => users.id),
    reviewerLabel: text('reviewer_label'),
    reviewedAt: ts('reviewed_at'),
    reviewRationale: text('review_rationale'),
  },
  (t) => [
    uniqueIndex('evidence_control_version_uq').on(t.controlId, t.version),
    index('evidence_system_idx').on(t.systemId),
    index('evidence_tenant_idx').on(t.tenantId),
  ],
);

/** Definizioni di workflow: dati (stati, passi, ruoli, gate), non codice. Versionate per tenant. */
export const workflowDefinitions = pgTable(
  'workflow_definitions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    key: text('key').notNull(),
    version: integer('version').notNull(),
    name: text('name').notNull(),
    definition: jsonb('definition').$type<Record<string, unknown>>().notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('workflow_definitions_uq').on(t.tenantId, t.key, t.version)],
);

export const workflowInstances = pgTable(
  'workflow_instances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    definitionId: uuid('definition_id').notNull().references(() => workflowDefinitions.id),
    definitionKey: text('definition_key').notNull(),
    systemId: uuid('system_id').references(() => aiSystems.id),
    subject: text('subject'),
    /** MVP 2 (E1): oggetto del percorso diverso dall'impiego (es. `incident`) e suo identificativo */
    subjectType: text('subject_type'),
    subjectId: uuid('subject_id'),
    currentStepIndex: integer('current_step_index').notNull(),
    /** presidio dell'istanza: quello della definizione, o `registry` se avviata mentre quel presidio era spento */
    module: text('module').notNull().default('registry'),
    status: workflowStatusEnum('status').notNull().default('active'),
    context: jsonb('context').$type<Record<string, unknown>>().notNull().default({}),
    /** chi ha completato ciascun passo: { stepKey: userId } — base della segregazione dei compiti */
    stepActors: jsonb('step_actors').$type<Record<string, string>>().notNull().default({}),
    startedBy: uuid('started_by').references(() => users.id),
    startedAt: ts('started_at').notNull().defaultNow(),
    completedAt: ts('completed_at'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('workflow_instances_tenant_idx').on(t.tenantId), index('workflow_instances_system_idx').on(t.systemId)],
);

export type ConditionSpec = {
  key: string;
  type: string;
  label: string;
  params?: Record<string, unknown>;
  waivable?: boolean;
  waiverDays?: number;
  /** MVP 2 (E5): condizione richiesta solo quando `when` è vero */
  when?: Record<string, unknown>;
};

export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    workflowInstanceId: uuid('workflow_instance_id').references(() => workflowInstances.id),
    stepKey: text('step_key'),
    /** true = task principale del passo: completarlo richiede il gate del passo */
    isStepTask: boolean('is_step_task').notNull().default(false),
    systemId: uuid('system_id').references(() => aiSystems.id),
    kind: taskKindEnum('kind').notNull(),
    category: text('category').notNull(),
    /** presidio a cui appartiene l'attività: se non è attivo l'attività non compare */
    module: text('module').notNull().default('registry'),
    title: text('title').notNull(),
    summaryTitle: text('summary_title'),
    contextLabel: text('context_label'),
    consequenceIfIgnored: text('consequence_if_ignored'),
    note: text('note'),
    facts: jsonb('facts').$type<{ label: string; value: string; raw?: string }[]>().notNull().default([]),
    dueDate: date('due_date'),
    /** MVP 2 (E3): istante della scadenza per i termini in ore (`dueDate` resta il giorno) */
    dueAt: timestamp('due_at', { withTimezone: true, mode: 'date' }),
    /** MVP 2 (E4): regola di sollecito ed escalation (`default` | `hourly` | regole), letta dall'orologio delle scadenze */
    escalation: jsonb('escalation').$type<unknown>(),
    escalationLevel: integer('escalation_level').notNull().default(0),
    /** MVP 2: oggetto a cui l'attività si riferisce (`incident`, `action`, `notification_obligation`, `tenant_policy`) */
    subjectType: text('subject_type'),
    subjectId: uuid('subject_id'),
    assigneeId: uuid('assignee_id').references(() => users.id),
    requestedBy: uuid('requested_by').references(() => users.id),
    /** T-206 (0029): ruoli ordinari di chi decide, fissati alla nascita dall'unica regola (immutabili nel database) */
    deciderRoles: text('decider_roles').array(),
    /** giro 23 (0053): parti in causa [id, motivo] di una decisione rimasta senza persona ammessa (prima delle origini) */
    decisionParties: jsonb('decision_parties').$type<[string, string][]>(),
    /** per i task di decisione fuori workflow: azioni, gate ed effetti come dati */
    allowedActions: jsonb('allowed_actions').$type<string[]>(),
    gate: jsonb('gate').$type<ConditionSpec[]>(),
    effects: jsonb('effects').$type<Record<string, unknown>[]>(),
    /** chi ha eseguito la valutazione oggetto della decisione (segregazione) */
    assessedBy: uuid('assessed_by').references(() => users.id),
    controlId: uuid('control_id').references(() => controls.id),
    evidenceId: uuid('evidence_id').references(() => evidence.id),
    resolvesCondition: text('resolves_condition'),
    /** fatti del profilo che l'attività deve chiarire: chiarito il fatto, l'attività si chiude */
    resolvesFacts: jsonb('resolves_facts').$type<string[]>(),
    /** nata quando il suo presidio era spento (T-99): resta latente allo spegnimento; tutte le altre passano al registro */
    latent: boolean('latent').notNull().default(false),
    status: taskStatusEnum('status').notNull().default('open'),
    outcome: text('outcome'),
    outcomeRationale: text('outcome_rationale'),
    completedBy: uuid('completed_by').references(() => users.id),
    completedAt: ts('completed_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('tasks_tenant_idx').on(t.tenantId),
    index('tasks_assignee_idx').on(t.assigneeId),
    index('tasks_workflow_idx').on(t.workflowInstanceId),
  ],
);

/**
 * T-197 (auth-0.1.7): passaggi di mano delle attività aperte tolte a una persona disattivata. Alla riattivazione
 * l'attività le torna se il sostituto non ci ha lavorato e la persona è ancora ammessa (punto unico `policy.ts`);
 * altrimenti resta al sostituto, con il motivo. Si scrive solo lato server.
 */
export const taskHandoffs = pgTable(
  'task_handoffs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    /** null per i passaggi di un campo di un oggetto (T-200: `object_type`, `field`, `subject_ref`). */
    taskId: uuid('task_id').references(() => tasks.id),
    module: text('module').notNull(),
    category: text('category').notNull(),
    fromUserId: uuid('from_user_id').notNull().references(() => users.id),
    toUserId: uuid('to_user_id').notNull().references(() => users.id),
    /** l'oggetto specifico (richiesta di prove, rilievo, coinvolgimento, punto di decisione…) */
    subjectRef: uuid('subject_ref'),
    objectType: text('object_type'),
    field: text('field'),
    reason: text('reason').notNull().default('deactivation'),
    status: text('status').notNull().default('open'),
    resolvedAt: ts('resolved_at'),
    resolutionNote: text('resolution_note'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('task_handoffs_from_idx').on(t.tenantId, t.fromUserId, t.status)],
);

export const decisions = pgTable(
  'decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    taskId: uuid('task_id').notNull().references(() => tasks.id),
    workflowInstanceId: uuid('workflow_instance_id').references(() => workflowInstances.id),
    systemId: uuid('system_id').references(() => aiSystems.id),
    action: text('action').notNull(),
    rationale: text('rationale').notNull(),
    conditions: jsonb('conditions').$type<string[]>().notNull().default([]),
    gateSnapshot: jsonb('gate_snapshot').$type<unknown[]>().notNull().default([]),
    decidedBy: uuid('decided_by').notNull().references(() => users.id),
    decidedAt: ts('decided_at').notNull().defaultNow(),
  },
  (t) => [index('decisions_tenant_idx').on(t.tenantId)],
);

/**
 * Registro append-only. UPDATE/DELETE/TRUNCATE sono rifiutati da trigger e l'utente applicativo
 * ha solo INSERT e SELECT (migrazione `0001_security.sql`).
 */
export const auditEvents = pgTable(
  'audit_events',
  {
    seq: bigserial('seq', { mode: 'number' }).primaryKey(),
    id: uuid('id').notNull().defaultRandom().unique(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    occurredAt: ts('occurred_at').notNull().defaultNow(),
    /** Istante di registrazione (0.9.4, migrazione 0017): nullo per le righe precedenti; data del fatto in occurredAt. */
    recordedAt: ts('recorded_at').defaultNow(),
    actorId: uuid('actor_id').references(() => users.id),
    actorName: text('actor_name'),
    actorRole: text('actor_role'),
    authMethod: text('auth_method'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id'),
    systemId: uuid('system_id').references(() => aiSystems.id),
    summary: text('summary').notNull(),
    rationale: text('rationale'),
    before: jsonb('before'),
    after: jsonb('after'),
  },
  (t) => [index('audit_events_tenant_seq_idx').on(t.tenantId, t.seq), index('audit_events_system_idx').on(t.systemId, t.seq)],
);

/**
 * Dichiarazione sul profilo dell'impiego (fatti, ruolo, categoria, owner, proroga) che riduce gli obblighi o cambia
 * ruolo/categoria: resta una PROPOSTA finché Compliance o il CAIO, diversi da chi l'ha fatta, non la confermano.
 * Nel frattempo valgono i fatti correnti (esito più prudente).
 */
export const profileDeclarations = pgTable(
  'profile_declarations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    systemId: uuid('system_id').notNull().references(() => aiSystems.id),
    status: text('status').notNull(), // pending | confirmed | rejected | withdrawn | superseded
    changes: jsonb('changes').$type<Record<string, { before: unknown; after: unknown }>>().notNull(),
    reasons: jsonb('reasons').$type<string[]>().notNull().default([]),
    preview: jsonb('preview').$type<{ removed: string[]; added: string[]; changed: string[]; postponed: string[] }>().notNull(),
    rationale: text('rationale').notNull(),
    declaredBy: uuid('declared_by').notNull().references(() => users.id),
    declaredAt: ts('declared_at').notNull().defaultNow(),
    taskId: uuid('task_id'),
    decidedBy: uuid('decided_by').references(() => users.id),
    decidedAt: ts('decided_at'),
    decisionRationale: text('decision_rationale'),
  },
  (t) => [
    index('profile_declarations_system_idx').on(t.systemId),
    index('profile_declarations_tenant_idx').on(t.tenantId),
    // una sola dichiarazione aperta per impiego, imposta dal database (SEC-67, T-81)
    uniqueIndex('profile_declarations_one_pending_uq').on(t.tenantId, t.systemId).where(sql`status = 'pending'`),
  ],
);

export const proposals = pgTable(
  'proposals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    systemId: uuid('system_id').references(() => aiSystems.id),
    taskId: uuid('task_id').references(() => tasks.id),
    title: text('title').notNull(),
    body: text('body').notNull(),
    sources: jsonb('sources').$type<string[]>().notNull(),
    status: proposalStatusEnum('status').notNull().default('draft'),
    /** in questo slice: sempre "esempio" — nessuna chiamata a modelli */
    generatedBy: text('generated_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    resolvedBy: uuid('resolved_by').references(() => users.id),
    resolvedAt: ts('resolved_at'),
    resolutionRationale: text('resolution_rationale'),
  },
  (t) => [index('proposals_tenant_idx').on(t.tenantId)],
);

/** Qualificazioni dei ruoli critici (componente dello score "ruoli critici qualificati"). */
export const roleQualifications = pgTable(
  'role_qualifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    userId: uuid('user_id').references(() => users.id),
    holderName: text('holder_name').notNull(),
    criticalRole: text('critical_role').notNull(),
    systemId: uuid('system_id').references(() => aiSystems.id),
    validUntil: date('valid_until'),
  },
  (t) => [index('role_qualifications_tenant_idx').on(t.tenantId)],
);

/** Fotografie periodiche dello score, calcolate dalla stessa funzione dello score corrente. */
export const governanceSnapshots = pgTable(
  'governance_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    period: text('period').notNull(),
    takenAt: ts('taken_at').notNull(),
    rulesVersion: text('rules_version').notNull(),
    expectedSystems: integer('expected_systems').notNull(),
    score: doublePrecision('score').notNull(),
    components: jsonb('components').$type<{ key: string; label: string; numerator: number; denominator: number }[]>().notNull(),
  },
  (t) => [uniqueIndex('governance_snapshots_uq').on(t.tenantId, t.period)],
);

/**
 * Sessione del Wizard (doc 08-wizard/08 §2.1). Lo stato della conversazione si RIGIOCA dalle risposte (`answers`)
 * con la banca della versione registrata: i fatti in `wizard_facts` sono la sua fotografia leggibile.
 * Il racconto (`story`) non è mai passato alle regole.
 */
export const wizardSessions = pgTable(
  'wizard_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    /** impiego già registrato a cui la sessione si riferisce (modalità aggiornamento), se c'è */
    systemId: uuid('system_id').references(() => aiSystems.id),
    authorId: uuid('author_id').notNull().references(() => users.id),
    /** `guidata`: senza modello linguistico (l'unica costruita) */
    mode: text('mode').notNull().default('guidata'),
    /** in_corso · fermata · inviata · in_esame · rimandata · confermata · chiusa · scaduta · abbandonata */
    status: text('status').notNull().default('in_corso'),
    title: text('title'),
    story: text('story'),
    storyUpdatedAt: ts('story_updated_at'),
    /** versioni del racconto (T-94): ogni modifica è una versione nuova con l'impronta del testo; nessuna si sovrascrive */
    storyVersions: jsonb('story_versions').$type<{ version: number; text: string; sha256: string; at: string; by: string }[]>().notNull().default([]),
    bankVersion: text('bank_version').notNull(),
    rulesVersion: text('rules_version').notNull(),
    catalogVersion: text('catalog_version').notNull(),
    /** impieghi separati (Q-IMP-01): [{ key, title, systemId }] */
    useCases: jsonb('use_cases').$type<{ key: string; title: string | null; systemId: string | null }[]>().notNull(),
    /** storico delle risposte: [{ useCase, cardId, rows, turn, at, by }]; vale l'ultima per (impiego, scheda) */
    answers: jsonb('answers').$type<{ useCase: string; cardId: string; rows: Record<string, string[]>; turn: number; at: string; by: string }[]>().notNull().default([]),
    turn: integer('turn').notNull().default(0),
    /** scheda rimandata da Compliance all'autore, se c'è */
    returnedCard: jsonb('returned_card').$type<{ useCase: string; cardId: string; quote: string; note: string; by: string; at: string } | null>(),
    submittedAt: ts('submitted_at'),
    /** giro 18 (voce 21): chi ha chiuso la sessione, quando, perché e in che modo (null se aperta o confermata) */
    closedBy: uuid('closed_by').references(() => users.id),
    closedAt: ts('closed_at'),
    closedReason: text('closed_reason'),
    closedKind: text('closed_kind'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('wizard_sessions_tenant_idx').on(t.tenantId), index('wizard_sessions_author_idx').on(t.tenantId, t.authorId)],
);

/** Fatti della sessione per impiego (02 §2): valore, stato, origine (id scheda, `DED` deduzione), turno, chi. */
export const wizardFacts = pgTable(
  'wizard_facts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    sessionId: uuid('session_id').notNull().references(() => wizardSessions.id),
    useCase: text('use_case').notNull(),
    key: text('key').notNull(),
    value: jsonb('value'),
    /** known · unknown · conflicting · pending_confirmation (in modalità guidata solo known e unknown) */
    status: text('status').notNull(),
    /** id della scheda, `DED` per una deduzione, `CHIARIMENTO` per un'attività di chiarimento */
    askedBy: text('asked_by').notNull(),
    rule: text('rule'),
    turn: integer('turn').notNull(),
    recordedBy: uuid('recorded_by').references(() => users.id),
    recordedAt: ts('recorded_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('wizard_facts_uq').on(t.sessionId, t.useCase, t.key), index('wizard_facts_tenant_idx').on(t.tenantId)],
);

/** Esame di Compliance di un invio (02 §5.12): esito proposto, ragioni, scheda d'esame, righe «racconto letto». */
export const wizardReviews = pgTable(
  'wizard_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    sessionId: uuid('session_id').notNull().references(() => wizardSessions.id),
    useCase: text('use_case').notNull(),
    systemId: uuid('system_id').references(() => aiSystems.id),
    taskId: uuid('task_id').references(() => tasks.id),
    /** esito proposto dal motore al momento dell'invio (immutabile) */
    proposal: jsonb('proposal').$type<Record<string, unknown>>().notNull(),
    /** classificazione scritta o da scrivere sull'impiego e valori dell'impiego all'invio */
    classification: jsonb('classification').$type<Record<string, unknown>>().notNull(),
    declarationId: uuid('declaration_id'),
    /** risposte e versione del racconto al momento dell'invio (per le differenze dopo un rimando, T-94) */
    answersSnapshot: jsonb('answers_snapshot').$type<{ cardId: string; rows: Record<string, string[]> }[]>().notNull().default([]),
    storyVersion: integer('story_version'),
    storySha256: text('story_sha256'),
    bankVersion: text('bank_version').notNull(),
    rulesVersion: text('rules_version').notNull(),
    catalogVersion: text('catalog_version').notNull(),
    /** righe «racconto letto, persone e finalità verificate»: [{ by, at, note, version, sha256 }] (vale per quella versione) */
    storyReads: jsonb('story_reads').$type<{ by: string; at: string; note: string; version?: number; sha256?: string; quote?: string; answers?: { code: string; answer: string }[] }[]>().notNull().default([]),
    /** pending · confirmed · confirmed_with_correction · returned · rejected · superseded */
    outcome: text('outcome').notNull().default('pending'),
    decidedBy: uuid('decided_by').references(() => users.id),
    decidedAt: ts('decided_at'),
    decisionRationale: text('decision_rationale'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('wizard_reviews_session_idx').on(t.sessionId), index('wizard_reviews_tenant_idx').on(t.tenantId)],
);

export const TENANT_TABLES = [
  'wizard_sessions',
  'wizard_facts',
  'wizard_reviews',
  'profile_declarations',
  'tenant_modules',
  'applications',
  'control_templates',
  'evidence_types',
  'ai_systems',
  'requirements',
  'system_requirements',
  'controls',
  'evidence',
  'workflow_definitions',
  'workflow_instances',
  'tasks',
  'decisions',
  'audit_events',
  'proposals',
  'role_qualifications',
  'governance_snapshots',
] as const;

/** giro 18 (voce 9): solleciti delle attività aperte (solo aggiunte; limiti applicati dal servizio, `domain/nudge.ts`). */
export const taskNudges = pgTable(
  'task_nudges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    taskId: uuid('task_id').notNull().references(() => tasks.id),
    fromUserId: uuid('from_user_id').notNull().references(() => users.id),
    toUserId: uuid('to_user_id').notNull().references(() => users.id),
    message: text('message'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('task_nudges_task_idx').on(t.tenantId, t.taskId, t.createdAt), index('task_nudges_from_idx').on(t.tenantId, t.fromUserId, t.createdAt)],
);
