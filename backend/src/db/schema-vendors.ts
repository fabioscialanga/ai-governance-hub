/**
 * Schema di MVP 2, tappa 2: presidio Fornitori (`docs/analisi/09-mvp2/03-fornitori.md` §2). Migrazione
 * `drizzle/0012_mvp2_vendors.sql`: ogni tabella ha `tenant_id NOT NULL` ed è protetta da Row-Level Security.
 * I nomi delle tabelle hanno il prefisso `vendor_`; le API usano i nomi della specifica (contract, sla, dpa…).
 */
import { pgTable, uuid, text, integer, boolean, timestamp, date, jsonb, numeric } from 'drizzle-orm/pg-core';
import { aiSystems, tenants, users } from './schema.js';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const vendors = pgTable('vendors', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  name: text('name').notNull(),
  legalName: text('legal_name'),
  vatCode: text('vat_code'),
  country: text('country'),
  kind: text('kind').notNull(),
  criticality: text('criticality').notNull(),
  criticalityProposed: text('criticality_proposed').notNull(),
  criticalityRationale: text('criticality_rationale'),
  relationshipOwnerId: uuid('relationship_owner_id').notNull().references(() => users.id),
  status: text('status').notNull().default('active'),
  note: text('note'),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  rowVersion: integer('row_version').notNull().default(1),
});

export const vendorSystemLinks = pgTable('vendor_system_links', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  systemId: uuid('system_id').notNull().references(() => aiSystems.id),
  vendorId: uuid('vendor_id').notNull().references(() => vendors.id),
  role: text('role').notNull(),
  solutionName: text('solution_name').notNull(),
  solutionVersion: text('solution_version').notNull(),
  validFrom: date('valid_from').notNull(),
  validUntil: date('valid_until'),
  rationale: text('rationale').notNull(),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const vendorDocuments = pgTable('vendor_documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  vendorId: uuid('vendor_id').notNull().references(() => vendors.id),
  purpose: text('purpose').notNull(),
  ownerId: uuid('owner_id'),
  kind: text('kind').notNull(),
  provenance: text('provenance').notNull(),
  title: text('title').notNull(),
  storageKey: text('storage_key').notNull(),
  sha256: text('sha256').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  filename: text('filename').notNull(),
  uploadedBy: uuid('uploaded_by').notNull().references(() => users.id),
  uploadedAt: ts('uploaded_at').notNull().defaultNow(),
});

export type OwnTest = {
  criteria: { key: string; metric: string; numerator: string; denominator: string; segment: string; threshold: { value: number; direction: 'min' | 'max'; unit?: string } }[];
  criteriaFrozenAt: string | null;
  resultsAt: string | null;
  versionTested: string | null;
  documentId: string | null;
  results: { criterion: string; value: number; passed: boolean }[];
  /** 0.9.1 (T-150): verifica riaperta con «Rimanda alla raccolta»: ammette una nuova versione dei risultati */
  reopenedAt?: string | null;
};

export const vendorAssessments = pgTable('vendor_assessments', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  vendorId: uuid('vendor_id').notNull().references(() => vendors.id),
  systemId: uuid('system_id').notNull().references(() => aiSystems.id),
  solutionName: text('solution_name').notNull(),
  solutionVersion: text('solution_version').notNull(),
  phase: text('phase').notNull(),
  affectsPersons: boolean('affects_persons').notNull(),
  highRisk: boolean('high_risk').notNull(),
  highRiskInForce: boolean('high_risk_in_force').notNull().default(false),
  personalData: boolean('personal_data').notNull(),
  producesThirdPartyContent: boolean('produces_third_party_content').notNull().default(false),
  vendorExtraEu: boolean('vendor_extra_eu').notNull().default(false),
  modelIsGpai: boolean('model_is_gpai').notNull().default(false),
  questionnaireVersion: text('questionnaire_version').notNull(),
  dimensionResults: jsonb('dimension_results').$type<Record<string, { value: string; computed: string; confirmedBy?: string | null; rationale?: string | null }>>().notNull().default({}),
  ownTest: jsonb('own_test').$type<OwnTest | null>(),
  verifiabilityLevel: text('verifiability_level'),
  outcome: text('outcome'),
  allowedUses: text('allowed_uses'),
  assessorId: uuid('assessor_id').notNull().references(() => users.id),
  decisionId: uuid('decision_id'),
  decidedAt: ts('decided_at'),
  validUntil: date('valid_until'),
  status: text('status').notNull().default('draft'),
  workflowInstanceId: uuid('workflow_instance_id'),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  rowVersion: integer('row_version').notNull().default(1),
});

export const vendorAssessmentAnswers = pgTable('vendor_assessment_answers', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  assessmentId: uuid('assessment_id').notNull().references(() => vendorAssessments.id),
  questionKey: text('question_key').notNull(),
  answer: text('answer').notNull(),
  evidenceDocumentId: uuid('evidence_document_id').references(() => vendorDocuments.id),
  reliability: text('reliability').notNull(),
  reliabilityProposed: text('reliability_proposed').notNull(),
  reliabilityRationale: text('reliability_rationale'),
  legallyDue: boolean('legally_due').notNull(),
  note: text('note'),
  answeredBy: uuid('answered_by').notNull().references(() => users.id),
  answeredAt: ts('answered_at').notNull().defaultNow(),
});

export const vendorOpinions = pgTable('vendor_opinions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  subjectType: text('subject_type').notNull(),
  subjectId: uuid('subject_id').notNull(),
  role: text('role').notNull(),
  isDpo: boolean('is_dpo').notNull().default(false),
  systemId: uuid('system_id').references(() => aiSystems.id),
  outcome: text('outcome').notNull(),
  text: text('text').notNull(),
  authorId: uuid('author_id').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export type RenewalProposal = {
  proposalDocumentId: string | null;
  nonWaivable: Record<string, 'present' | 'absent'>;
  noAlternativesRationale: string | null;
  checkedAt: string;
  checkedBy: string;
};

export const vendorContracts = pgTable('vendor_contracts', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  vendorId: uuid('vendor_id').notNull().references(() => vendors.id),
  title: text('title').notNull(),
  reference: text('reference'),
  startDate: date('start_date').notNull(),
  endDate: date('end_date').notNull(),
  noticeDeadline: date('notice_deadline'),
  autoRenew: boolean('auto_renew').notNull(),
  renewalReferenceDate: date('renewal_reference_date').notNull(),
  renewalPrepStart: date('renewal_prep_start').notNull(),
  renewalPrepDue: date('renewal_prep_due').notNull(),
  documentId: uuid('document_id').references(() => vendorDocuments.id),
  status: text('status').notNull().default('active'),
  renewalWorkflowId: uuid('renewal_workflow_id'),
  renewalProposal: jsonb('renewal_proposal').$type<RenewalProposal | null>(),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  rowVersion: integer('row_version').notNull().default(1),
});

export const vendorContractClauses = pgTable('vendor_contract_clauses', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  contractId: uuid('contract_id').notNull().references(() => vendorContracts.id),
  family: text('family').notNull(),
  present: text('present').notNull(),
  numericTerms: jsonb('numeric_terms').$type<Record<string, unknown> | null>(),
  articleRef: text('article_ref'),
  enforceable: boolean('enforceable').notNull(),
  enforceableProposed: boolean('enforceable_proposed').notNull(),
  enforceableRationale: text('enforceable_rationale'),
  lastExercisedAt: date('last_exercised_at'),
  note: text('note'),
  updatedBy: uuid('updated_by').notNull().references(() => users.id),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export type Transfer = { country: string; mechanism: 'adequacy' | 'scc' | 'bcr' | 'derogation'; impactAssessmentDone: boolean };

export const vendorDpas = pgTable('vendor_dpas', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  contractId: uuid('contract_id').notNull().references(() => vendorContracts.id),
  signedAt: date('signed_at').notNull(),
  documentId: uuid('document_id').notNull().references(() => vendorDocuments.id),
  art28Items: jsonb('art28_items').$type<Record<string, 'yes' | 'no' | 'partial'>>().notNull(),
  noTrainingOnOurData: text('no_training_on_our_data').notNull(),
  breachNoticeHours: integer('breach_notice_hours'),
  subprocessorNoticeDays: integer('subprocessor_notice_days'),
  objectionRight: boolean('objection_right'),
  transfers: jsonb('transfers').$type<Transfer[]>().notNull().default([]),
  updatedBy: uuid('updated_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const vendorDpaSubprocessors = pgTable('vendor_dpa_subprocessors', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  dpaId: uuid('dpa_id').notNull().references(() => vendorDpas.id),
  name: text('name').notNull(),
  service: text('service').notNull(),
  country: text('country').notNull(),
  notifiedAt: date('notified_at'),
  active: boolean('active').notNull().default(true),
});

export type Threshold = { value: number; unit: string; direction: 'min' | 'max' };
export type Exclusion = { label: string; maxDurationMinutes?: number; noticeHours?: number };

export const vendorSlas = pgTable('vendor_slas', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  contractId: uuid('contract_id').notNull().references(() => vendorContracts.id),
  systemId: uuid('system_id').references(() => aiSystems.id),
  family: text('family').notNull(),
  metric: text('metric').notNull(),
  definition: text('definition'),
  threshold: jsonb('threshold').$type<Threshold | null>(),
  method: text('method'),
  sourceType: text('source_type').notNull(),
  window: text('window'),
  exclusions: jsonb('exclusions').$type<Exclusion[] | null>(),
  consequence: text('consequence'),
  contestDeadlineDays: integer('contest_deadline_days'),
  decadenceDays: integer('decadence_days'),
  usable: boolean('usable').notNull(),
  active: boolean('active').notNull().default(true),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const vendorSlaMeasurements = pgTable('vendor_sla_measurements', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  slaId: uuid('sla_id').notNull().references(() => vendorSlas.id),
  period: text('period').notNull(),
  vendorValue: numeric('vendor_value', { precision: 14, scale: 4 }),
  ownValue: numeric('own_value', { precision: 14, scale: 4 }),
  measuredAt: ts('measured_at').notNull(),
  sourceNote: text('source_note').notNull(),
  exclusionsApplied: jsonb('exclusions_applied').$type<Exclusion[] | null>(),
  breach: boolean('breach').notNull(),
  breachBasis: text('breach_basis').notNull(),
  deviation: numeric('deviation', { precision: 14, scale: 4 }),
  reconciled: boolean('reconciled').notNull(),
  contestDueDate: date('contest_due_date'),
  disputeId: uuid('dispute_id'),
  recordedBy: uuid('recorded_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const vendorEvents = pgTable('vendor_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  vendorId: uuid('vendor_id').notNull().references(() => vendors.id),
  systemId: uuid('system_id').references(() => aiSystems.id),
  occurredAt: ts('occurred_at').notNull(),
  durationMinutes: integer('duration_minutes'),
  what: text('what').notNull(),
  affected: text('affected'),
  becameAwareAt: ts('became_aware_at').notNull(),
  slaId: uuid('sla_id').references(() => vendorSlas.id),
  clauseFamily: text('clause_family'),
  personalDataInvolved: text('personal_data_involved'),
  changeWithoutNotice: boolean('change_without_notice').notNull(),
  promotedIncidentId: uuid('promoted_incident_id'),
  relevantChangeWorkflowId: uuid('relevant_change_workflow_id'),
  contestDueDate: date('contest_due_date'),
  followUp: text('follow_up'),
  followUpRationale: text('follow_up_rationale'),
  reportedBy: uuid('reported_by').notNull().references(() => users.id),
  /** 0.9.2 (migrazione 0014): documenti del fornitore allegati alla segnalazione */
  documentIds: jsonb('document_ids').$type<string[]>().notNull().default([]),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const vendorDisputes = pgTable('vendor_disputes', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: text('code').notNull(),
  vendorId: uuid('vendor_id').notNull().references(() => vendors.id),
  contractId: uuid('contract_id').notNull().references(() => vendorContracts.id),
  slaMeasurementId: uuid('sla_measurement_id').references(() => vendorSlaMeasurements.id),
  vendorEventId: uuid('vendor_event_id').references(() => vendorEvents.id),
  fact: text('fact'),
  evidenceDocumentIds: jsonb('evidence_document_ids').$type<string[]>().notNull().default([]),
  clauseRef: text('clause_ref'),
  effect: text('effect'),
  requests: jsonb('requests').$type<string[]>().notNull().default([]),
  requestDueDate: date('request_due_date'),
  penaltyAmount: numeric('penalty_amount', { precision: 14, scale: 2 }),
  contestDeadline: date('contest_deadline').notNull(),
  sentAt: ts('sent_at'),
  sentChannel: text('sent_channel'),
  sentLate: boolean('sent_late').notNull().default(false),
  vendorReplyAt: ts('vendor_reply_at'),
  vendorReplySummary: text('vendor_reply_summary'),
  vendorReplyDocumentId: uuid('vendor_reply_document_id').references(() => vendorDocuments.id),
  penaltyDecision: text('penalty_decision'),
  penaltyRationale: text('penalty_rationale'),
  penaltyWaiverStatus: text('penalty_waiver_status'),
  penaltyWaiverTaskId: uuid('penalty_waiver_task_id'),
  penaltyWaiverRequestedBy: uuid('penalty_waiver_requested_by').references(() => users.id),
  penaltyDecidedBy: uuid('penalty_decided_by').references(() => users.id),
  outcomeNote: text('outcome_note'),
  status: text('status').notNull().default('draft'),
  workflowInstanceId: uuid('workflow_instance_id'),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  rowVersion: integer('row_version').notNull().default(1),
});

export const vendorRemediationPlans = pgTable('vendor_remediation_plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  disputeId: uuid('dispute_id').notNull().references(() => vendorDisputes.id),
  openedAt: ts('opened_at').notNull(),
  finalDueDate: date('final_due_date').notNull(),
  currentDueDate: date('current_due_date').notNull(),
  maxExtensions: integer('max_extensions').notNull(),
  escalationOnExhaust: text('escalation_on_exhaust').notNull(),
  extensionsUsed: integer('extensions_used').notNull().default(0),
  vendorContact: text('vendor_contact').notNull(),
  internalReferentId: uuid('internal_referent_id').notNull().references(() => users.id),
  escalatedAt: ts('escalated_at'),
  escalationTaskId: uuid('escalation_task_id'),
  closedAt: ts('closed_at'),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const vendorPlanExtensions = pgTable('vendor_plan_extensions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  planId: uuid('plan_id').notNull().references(() => vendorRemediationPlans.id),
  actionId: uuid('action_id'),
  fromDate: date('from_date').notNull(),
  newDueDate: date('new_due_date').notNull(),
  rationale: text('rationale').notNull(),
  grantedBy: uuid('granted_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export type Alternative = { name: string; coverage: string; cost: string; transitionTime: string };

export const vendorExitPlans = pgTable('vendor_exit_plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  vendorId: uuid('vendor_id').notNull().references(() => vendors.id),
  exitCost: integer('exit_cost').notNull(),
  alternativesFactor: integer('alternatives_factor').notNull(),
  portability: integer('portability').notNull(),
  portabilityDeclared: integer('portability_declared').notNull(),
  integrationSpecificity: integer('integration_specificity').notNull(),
  rationales: jsonb('rationales').$type<Record<string, string>>().notNull(),
  lastExportTestAt: date('last_export_test_at'),
  alternatives: jsonb('alternatives').$type<Alternative[]>().notNull().default([]),
  exitCostEstimate: numeric('exit_cost_estimate', { precision: 14, scale: 2 }),
  reviewedAt: date('reviewed_at').notNull(),
  reviewedBy: uuid('reviewed_by').notNull().references(() => users.id),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const VENDOR_TENANT_TABLES = [
  'vendors',
  'vendor_system_links',
  'vendor_documents',
  'vendor_assessments',
  'vendor_assessment_answers',
  'vendor_opinions',
  'vendor_contracts',
  'vendor_contract_clauses',
  'vendor_dpas',
  'vendor_dpa_subprocessors',
  'vendor_slas',
  'vendor_sla_measurements',
  'vendor_events',
  'vendor_disputes',
  'vendor_remediation_plans',
  'vendor_plan_extensions',
  'vendor_exit_plans',
] as const;
