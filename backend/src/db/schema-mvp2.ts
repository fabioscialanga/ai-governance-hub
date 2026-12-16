/**
 * Schema di MVP 2, tappa 1 (incidenti e azioni correttive) ed elementi comuni (registro unico delle azioni,
 * comunicazioni dovute, politiche del tenant, notifiche in app, orologio delle scadenze).
 * Progetto: docs/analisi/09-mvp2/01-incidenti-e-azioni.md. Ogni tabella ha `tenant_id NOT NULL` ed è protetta da
 * Row-Level Security (migrazione `0008_mvp2_security.sql`).
 */
import { pgTable, uuid, text, integer, boolean, timestamp, date, jsonb, index, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { aiSystems, tenants, users } from './schema.js';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Progressivi per tenant e anno (INC-2026-001, AZ-2026-0001): mai riusati. */
export const tenantCounters = pgTable(
  'tenant_counters',
  {
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    kind: text('kind').notNull(),
    year: integer('year').notNull(),
    value: integer('value').notNull(),
  },
  (t) => [uniqueIndex('tenant_counters_uq').on(t.tenantId, t.kind, t.year)],
);

/** Notifiche in app (le e-mail arriveranno con il binario T: `deliveryStatus` è il punto d'aggancio). */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    event: text('event').notNull(),
    title: text('title').notNull(),
    body: text('body'),
    urgent: boolean('urgent').notNull().default(false),
    linkKind: text('link_kind'),
    linkId: uuid('link_id'),
    dedupeKey: text('dedupe_key'),
    /** in_app | queued | sent | failed: oggi solo in_app */
    deliveryStatus: text('delivery_status').notNull().default('in_app'),
    createdAt: ts('created_at').notNull().defaultNow(),
    readAt: ts('read_at'),
  },
  (t) => [
    index('notifications_user_idx').on(t.tenantId, t.userId, t.createdAt),
    uniqueIndex('notifications_dedupe_uq').on(t.tenantId, t.userId, t.dedupeKey).where(sql`dedupe_key is not null`),
  ],
);

/** Effetti già applicati dall'orologio delle scadenze: chiave di idempotenza (E10). Solo inserimenti. */
export const deadlineEvents = pgTable(
  'deadline_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    dedupeKey: text('dedupe_key').notNull(),
    rule: text('rule').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    firedAt: ts('fired_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('deadline_events_uq').on(t.tenantId, t.dedupeKey)],
);

/** Politiche versionate del tenant (A.6): una sola `active` per tipo; chi approva ≠ chi propone. */
export const tenantPolicies = pgTable(
  'tenant_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    kind: text('kind').notNull(),
    version: integer('version').notNull(),
    content: jsonb('content').$type<Record<string, unknown>>().notNull(),
    /** pending | active | retired | rejected */
    status: text('status').notNull(),
    rationale: text('rationale').notNull(),
    proposedBy: uuid('proposed_by').notNull().references(() => users.id),
    proposedAt: ts('proposed_at').notNull().defaultNow(),
    approvedBy: uuid('approved_by').references(() => users.id),
    approvedAt: ts('approved_at'),
    approvalRationale: text('approval_rationale'),
    effectiveFrom: ts('effective_from'),
    isLoosening: boolean('is_loosening').notNull().default(false),
    loosenings: jsonb('loosenings').$type<string[]>().notNull().default([]),
    taskId: uuid('task_id'),
  },
  (t) => [
    uniqueIndex('tenant_policies_version_uq').on(t.tenantId, t.kind, t.version),
    uniqueIndex('tenant_policies_active_uq').on(t.tenantId, t.kind).where(sql`status = 'active'`),
    uniqueIndex('tenant_policies_pending_uq').on(t.tenantId, t.kind).where(sql`status = 'pending'`),
  ],
);

/** Incidente (B.1.1). Lo stato di dominio è aggiornato dai passi del percorso (`set_subject`). */
export const incidents = pgTable(
  'incidents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    code: text('code').notNull(),
    systemId: uuid('system_id').notNull().references(() => aiSystems.id),
    workflowInstanceId: uuid('workflow_instance_id'),
    title: text('title').notNull(),
    whatHappened: text('what_happened').notNull(),
    family: text('family'),
    detectedBy: text('detected_by').notNull(),
    reporterId: uuid('reporter_id').notNull().references(() => users.id),
    firstEffectAt: ts('first_effect_at'),
    firstEffectEstimated: boolean('first_effect_estimated').notNull().default(false),
    detectedAt: ts('detected_at').notNull(),
    becameAwareAt: ts('became_aware_at').notNull(),
    reportedAt: ts('reported_at').notNull(),
    urgencyHint: text('urgency_hint').notNull(),
    classifierId: uuid('classifier_id').references(() => users.id),
    incidentManagerId: uuid('incident_manager_id').references(() => users.id),
    harmLevel: integer('harm_level'),
    extent: integer('extent'),
    reversibility: integer('reversibility'),
    severity: text('severity'),
    severityAtTriage: text('severity_at_triage'),
    seriousIncidentCandidate: text('serious_incident_candidate'),
    personalDataBreach: text('personal_data_breach'),
    breachHighRisk: text('breach_high_risk'),
    art26_5Relevant: boolean('art26_5_relevant').notNull().default(false),
    art26_5InForce: boolean('art26_5_in_force').notNull().default(false),
    art26_5InForceFrom: date('art26_5_in_force_from'),
    art26_5Risk: text('art26_5_risk'),
    vendorInvolved: boolean('vendor_involved'),
    triageRationale: text('triage_rationale'),
    policyVersion: integer('policy_version').notNull().default(0),
    triagedAt: ts('triaged_at'),
    containedAt: ts('contained_at'),
    closedAt: ts('closed_at'),
    triageDueAt: ts('triage_due_at'),
    containmentDueAt: ts('containment_due_at'),
    closureDueAt: ts('closure_due_at'),
    causeKnown: boolean('cause_known').notNull().default(false),
    escalationLevel: integer('escalation_level').notNull().default(0),
    status: text('status').notNull(),
    notIncidentRationale: text('not_incident_rationale'),
    notIncidentProposedBy: uuid('not_incident_proposed_by').references(() => users.id),
    notIncidentConfirmedBy: uuid('not_incident_confirmed_by').references(() => users.id),
    closureOverdueReason: text('closure_overdue_reason'),
    closureOverdueExpectedDate: date('closure_overdue_expected_date'),
    closureOverdueAt: ts('closure_overdue_at'),
    rowVersion: integer('row_version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('incidents_tenant_code_uq').on(t.tenantId, t.code),
    index('incidents_tenant_idx').on(t.tenantId, t.status),
    index('incidents_system_idx').on(t.systemId),
  ],
);

/** Revisioni della gravità (B.1.4): append-only salvo lo stato dell'autorizzazione. */
export const incidentSeverityRevisions = pgTable(
  'incident_severity_revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    fromSeverity: text('from_severity').notNull(),
    toSeverity: text('to_severity').notNull(),
    dimsBefore: jsonb('dims_before').$type<Record<string, unknown>>().notNull(),
    dimsAfter: jsonb('dims_after').$type<Record<string, unknown>>().notNull(),
    rationale: text('rationale').notNull(),
    requestedBy: uuid('requested_by').notNull().references(() => users.id),
    authorisedBy: uuid('authorised_by').references(() => users.id),
    /** applied | pending_authorisation | rejected */
    status: text('status').notNull(),
    taskId: uuid('task_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('incident_severity_revisions_idx').on(t.incidentId)],
);

/** Misure di contenimento (B.1.5). */
export const incidentContainments = pgTable(
  'incident_containments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    level: text('level').notNull(),
    description: text('description').notNull(),
    proportionalityRationale: text('proportionality_rationale').notNull(),
    appliedAt: ts('applied_at').notNull(),
    decidedBy: uuid('decided_by').notNull().references(() => users.id),
    urgent: boolean('urgent').notNull().default(false),
    ratifiedBy: uuid('ratified_by').references(() => users.id),
    ratifiedAt: ts('ratified_at'),
    preservationConfirmed: boolean('preservation_confirmed'),
    confirmedBy: uuid('confirmed_by').references(() => users.id),
    confirmedAt: ts('confirmed_at'),
    liftedAt: ts('lifted_at'),
    liftRationale: text('lift_rationale'),
    liftMode: text('lift_mode'),
    liftedBy: uuid('lifted_by').references(() => users.id),
    /** stato dell'impiego prima di una sospensione (per la revoca) */
    systemStatusBefore: text('system_status_before'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('incident_containments_idx').on(t.incidentId)],
);

export type RootCause = { id: string; text: string; canAct: boolean };
export type DetectionGap = { id: string; text: string };

/** Analisi delle cause (B.1.6): due testi obbligatori con le loro liste. */
export const incidentRcas = pgTable(
  'incident_rcas',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    causeText: text('cause_text').notNull().default(''),
    rootCauses: jsonb('root_causes').$type<RootCause[]>().notNull().default([]),
    detectionText: text('detection_text').notNull().default(''),
    detectionGaps: jsonb('detection_gaps').$type<DetectionGap[]>().notNull().default([]),
    lateContainmentCause: text('late_containment_cause'),
    vendorInvolved: boolean('vendor_involved').notNull().default(false),
    vendorNote: text('vendor_note'),
    authorId: uuid('author_id').notNull().references(() => users.id),
    /** draft | submitted | validated | returned */
    status: text('status').notNull().default('draft'),
    version: integer('version').notNull().default(0),
    submittedAt: ts('submitted_at'),
    validatedAt: ts('validated_at'),
    validatedBy: uuid('validated_by').references(() => users.id),
    returnReason: text('return_reason'),
    returnRationale: text('return_rationale'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('incident_rcas_incident_uq').on(t.incidentId)],
);

/** Versioni inviate dell'analisi: immutabili (si vede che cosa è stato validato). */
export const incidentRcaVersions = pgTable(
  'incident_rca_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    incidentId: uuid('incident_id').notNull().references(() => incidents.id),
    version: integer('version').notNull(),
    content: jsonb('content').$type<Record<string, unknown>>().notNull(),
    submittedBy: uuid('submitted_by').notNull().references(() => users.id),
    submittedAt: ts('submitted_at').notNull(),
  },
  (t) => [uniqueIndex('incident_rca_versions_uq').on(t.incidentId, t.version)],
);

/** Comunicazioni dovute (A.5). */
export const notificationObligations = pgTable(
  'notification_obligations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    subjectType: text('subject_type').notNull(),
    subjectId: uuid('subject_id').notNull(),
    systemId: uuid('system_id').notNull().references(() => aiSystems.id),
    regime: text('regime').notNull(),
    requirementCode: text('requirement_code'),
    applicability: text('applicability').notNull(),
    assessment: text('assessment').notNull(),
    clockStartAt: ts('clock_start_at').notNull(),
    deadlineAt: ts('deadline_at'),
    deadlineKind: text('deadline_kind'),
    recipientSuggestion: text('recipient_suggestion'),
    recipient: text('recipient'),
    ownerId: uuid('owner_id').references(() => users.id),
    submittedAt: ts('submitted_at'),
    reference: text('reference'),
    channel: text('channel'),
    factsEstablished: text('facts_established'),
    factsProbable: text('facts_probable'),
    unknowns: text('unknowns'),
    explanation: text('explanation').notNull(),
    notRequiredRationale: text('not_required_rationale'),
    proposedBy: uuid('proposed_by').references(() => users.id),
    approvedBy: uuid('approved_by').references(() => users.id),
    pendingTaskId: uuid('pending_task_id'),
    status: text('status').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('notification_obligations_subject_idx').on(t.tenantId, t.subjectType, t.subjectId),
    uniqueIndex('notification_obligations_regime_uq').on(t.subjectType, t.subjectId, t.regime),
  ],
);

/** Registro unico delle azioni (A.4, decisione U7). */
export const actions = pgTable(
  'actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    code: text('code').notNull(),
    originType: text('origin_type').notNull(),
    originId: uuid('origin_id'),
    /**
     * T-199 (audit-0.7.0): classificazione del dovere, fissata dal server alla creazione e immutabile (trigger):
     * `operational` | `audit_finding` (azione di un rilievo) | `early_verification` (verifica anticipata, lavoro
     * dell'auditor). Nessuna regola legge più il titolo.
     */
    dutyKind: text('duty_kind').notNull().default('operational'),
    systemId: uuid('system_id').references(() => aiSystems.id),
    title: text('title').notNull(),
    description: text('description'),
    kind: text('kind').notNull(),
    addresses: text('addresses'),
    addressesRef: text('addresses_ref'),
    decision: text('decision').notNull().default('action'),
    isLegalBreach: boolean('is_legal_breach').notNull().default(false),
    ownerId: uuid('owner_id').notNull().references(() => users.id),
    executorParty: text('executor_party').notNull().default('internal'),
    dueDate: date('due_date').notNull(),
    originalDueDate: date('original_due_date').notNull(),
    closureCriterion: text('closure_criterion').notNull(),
    expectedEvidence: text('expected_evidence').notNull(),
    verifierId: uuid('verifier_id').references(() => users.id),
    declaredDoneAt: ts('declared_done_at'),
    declaredDoneBy: uuid('declared_done_by').references(() => users.id),
    doneNote: text('done_note'),
    observationDays: integer('observation_days').notNull().default(0),
    verifiedAt: ts('verified_at'),
    verifiedBy: uuid('verified_by').references(() => users.id),
    verificationOutcome: text('verification_outcome'),
    verificationRationale: text('verification_rationale'),
    riskAcceptedBy: uuid('risk_accepted_by').references(() => users.id),
    riskAcceptedUntil: date('risk_accepted_until'),
    riskAcceptanceRationale: text('risk_acceptance_rationale'),
    postponements: integer('postponements').notNull().default(0),
    recurrenceOfId: uuid('recurrence_of_id'),
    replacedById: uuid('replaced_by_id'),
    status: text('status').notNull(),
    createdBy: uuid('created_by').notNull().references(() => users.id),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    rowVersion: integer('row_version').notNull().default(1),
  },
  (t) => [
    uniqueIndex('actions_tenant_code_uq').on(t.tenantId, t.code),
    index('actions_origin_idx').on(t.tenantId, t.originType, t.originId),
    index('actions_owner_idx').on(t.tenantId, t.ownerId),
  ],
);

export const actionPostponements = pgTable(
  'action_postponements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    actionId: uuid('action_id').notNull().references(() => actions.id),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    rationale: text('rationale').notNull(),
    requestedBy: uuid('requested_by').notNull().references(() => users.id),
    approvedBy: uuid('approved_by').references(() => users.id),
    approvedAt: ts('approved_at'),
    /** pending | approved | rejected */
    status: text('status').notNull(),
    taskId: uuid('task_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('action_postponements_idx').on(t.actionId)],
);

/** Prove allegate alle azioni: stesse regole dei file delle evidenze (SEC-22, SEC-24). Mai sovrascritte. */
export const actionProofs = pgTable(
  'action_proofs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    actionId: uuid('action_id').notNull().references(() => actions.id),
    storageKey: text('storage_key').notNull(),
    sha256: text('sha256').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    filename: text('filename').notNull(),
    note: text('note'),
    uploadedBy: uuid('uploaded_by').notNull().references(() => users.id),
    uploadedAt: ts('uploaded_at').notNull().defaultNow(),
  },
  (t) => [index('action_proofs_idx').on(t.actionId)],
);

export const MVP2_TENANT_TABLES = [
  'tenant_counters',
  'notifications',
  'deadline_events',
  'tenant_policies',
  'incidents',
  'incident_severity_revisions',
  'incident_containments',
  'incident_rcas',
  'incident_rca_versions',
  'notification_obligations',
  'actions',
  'action_postponements',
  'action_proofs',
] as const;
