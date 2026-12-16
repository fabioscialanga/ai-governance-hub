/**
 * Schema del presidio «Verifiche indipendenti» (contratto `docs/contratto-api-verifiche.md`, audit-0.2.0). Migrazione
 * `drizzle/0021_mvp2_assurance.sql`, scritta a mano. Ogni tabella ha `tenant_id NOT NULL` ed è protetta da RLS.
 */
import { pgTable, uuid, text, integer, boolean, timestamp, date, jsonb } from 'drizzle-orm/pg-core';
import { aiSystems, tenants, users } from './schema.js';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export type PriorityReason = { key: string; label: string; points: number };
export type IndependenceCheck = {
  ok: boolean;
  conflicts: { label: string; on: string }[];
  derivedFrom: string[];
  notDerivable: string[];
};
export type Pertinence = {
  proposedBy: string;
  proposedAt: string;
  rationale: string;
  reviewerId: string;
  taskId: string | null;
  outcome: 'confirmed' | 'rejected' | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewRationale: string | null;
};

export const auditPlans = pgTable('audit_plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  year: integer('year').notNull(),
  status: text('status').notNull(),
  generatedAt: ts('generated_at').notNull(),
  generatedBy: uuid('generated_by').notNull().references(() => users.id),
  priorityPolicyVersion: integer('priority_policy_version').notNull(),
  priorityWeights: jsonb('priority_weights').$type<Record<string, number>>().notNull(),
  standardDays: jsonb('standard_days').$type<Record<string, number>>().notNull(),
  internalDays: integer('internal_days'),
  externalDays: integer('external_days'),
  gapDecision: text('gap_decision'),
  approvalMode: text('approval_mode'),
  approvedBy: uuid('approved_by').references(() => users.id),
  approvedAt: ts('approved_at'),
  approvalRationale: text('approval_rationale'),
  approvalConditions: jsonb('approval_conditions').$type<string[]>().notNull().default([]),
  proposeTaskId: uuid('propose_task_id'),
  approvalTaskId: uuid('approval_task_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  rowVersion: integer('row_version').notNull().default(1),
});
export type PlanRow = typeof auditPlans.$inferSelect;

export const auditPlanItems = pgTable('audit_plan_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  planId: uuid('plan_id').notNull().references(() => auditPlans.id),
  systemId: uuid('system_id').notNull().references(() => aiSystems.id),
  klass: text('klass').notNull(),
  days: integer('days').notNull(),
  priorityScore: integer('priority_score').notNull(),
  reasons: jsonb('reasons').$type<PriorityReason[]>().notNull(),
  computedRank: integer('computed_rank').notNull(),
  adoptedRank: integer('adopted_rank').notNull(),
  overrideRationale: text('override_rationale'),
  quarter: text('quarter'),
  verificationType: text('verification_type').notNull(),
  leadAuditorId: uuid('lead_auditor_id').references(() => users.id),
  leadNote: text('lead_note'),
  needed: boolean('needed').notNull(),
  neededReason: text('needed_reason'),
  engagementId: uuid('engagement_id'),
});
export type PlanItemRow = typeof auditPlanItems.$inferSelect;

export const auditEngagements = pgTable('audit_engagements', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  code: text('code').notNull(),
  planId: uuid('plan_id').references(() => auditPlans.id),
  planItemId: uuid('plan_item_id').references(() => auditPlanItems.id),
  systemId: uuid('system_id').notNull().references(() => aiSystems.id),
  kind: text('kind').notNull(),
  origin: text('origin').notNull(),
  originRef: uuid('origin_ref'),
  leadAuditorId: uuid('lead_auditor_id').notNull().references(() => users.id),
  verificationType: text('verification_type').notNull(),
  windowFrom: date('window_from').notNull(),
  windowTo: date('window_to').notNull(),
  criteriaCommunicatedAt: ts('criteria_communicated_at'),
  sample: jsonb('sample').$type<{ method: string; size: number; population: string; note: string | null } | null>(),
  effectivenessJudgement: text('effectiveness_judgement'),
  conclusions: text('conclusions'),
  limitations: text('limitations'),
  reportIssuedAt: ts('report_issued_at'),
  status: text('status').notNull(),
  stepTaskId: uuid('step_task_id'),
  closedAt: ts('closed_at'),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  rowVersion: integer('row_version').notNull().default(1),
  /** T-193 (audit-0.5.0, migrazione 0024): sospesa perché manca chi conduce; da quale passo e perché. */
  suspendedAt: ts('suspended_at'),
  suspendedFrom: text('suspended_from'),
  suspensionReason: text('suspension_reason'),
  /** T-193: l'annullamento è una decisione esplicita, motivata e registrata (trigger del database). */
  cancelledBy: uuid('cancelled_by').references(() => users.id),
  cancellationReason: text('cancellation_reason'),
});
export type EngagementRow = typeof auditEngagements.$inferSelect;

export const auditEngagementMembers = pgTable('audit_engagement_members', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  engagementId: uuid('engagement_id').notNull().references(() => auditEngagements.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  role: text('role').notNull(),
  addedBy: uuid('added_by').notNull().references(() => users.id),
  addedAt: ts('added_at').notNull().defaultNow(),
  /** T-198 (audit-0.6.0): invito alla squadra — pending (avvisata, non ancora accettato) | accepted | declined | removed. */
  acceptance: text('acceptance').notNull().default('accepted'),
  respondedAt: ts('responded_at'),
  responseNote: text('response_note'),
  removedBy: uuid('removed_by').references(() => users.id),
  removedAt: ts('removed_at'),
  removalReason: text('removal_reason'),
  /** audit-0.7.0: chi ha risposto all'invito (il database impone che sia l'invitato). */
  respondedBy: uuid('responded_by').references(() => users.id),
});

export const auditIndependenceDeclarations = pgTable('audit_independence_declarations', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  engagementId: uuid('engagement_id').notNull().references(() => auditEngagements.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  otherLinks: text('other_links').notNull(),
  /** T-183 (audit-0.3.0): risposta strutturata «ho altri legami personali o economici con l'impiego: sì/no». */
  hasOtherLinks: boolean('has_other_links').notNull().default(false),
  competence: text('competence').notNull(),
  competenceNote: text('competence_note'),
  dataAccessTitle: text('data_access_title').notNull(),
  dataAccessReference: text('data_access_reference').notNull(),
  dataAccessDatedAt: date('data_access_dated_at').notNull(),
  autoCheck: jsonb('auto_check').$type<IndependenceCheck>().notNull(),
  outcome: text('outcome').notNull(),
  declaredAt: ts('declared_at').notNull().defaultNow(),
});
export type DeclarationRow = typeof auditIndependenceDeclarations.$inferSelect;

export const auditCriteria = pgTable('audit_criteria', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  engagementId: uuid('engagement_id').notNull().references(() => auditEngagements.id),
  key: text('key').notNull(),
  description: text('description').notNull(),
  expectedEvidence: text('expected_evidence').notNull(),
  mandatory: boolean('mandatory').notNull().default(false),
  legal: boolean('legal').notNull().default(false),
  /** T-184: chiave stabile del catalogo da cui il server ha proposto il criterio (codice del requisito o OV-n). */
  catalogRef: text('catalog_ref'),
  position: integer('position').notNull(),
});
export type CriterionRow = typeof auditCriteria.$inferSelect;

export const auditCriterionOutcomes = pgTable('audit_criterion_outcomes', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  engagementId: uuid('engagement_id').notNull().references(() => auditEngagements.id),
  criterionKey: text('criterion_key').notNull(),
  outcome: text('outcome').notNull(),
  evidenceDocumentIds: jsonb('evidence_document_ids').$type<string[]>().notNull(),
  note: text('note').notNull(),
  assessedBy: uuid('assessed_by').notNull().references(() => users.id),
  assessedAt: ts('assessed_at').notNull().defaultNow(),
});
export type OutcomeRow = typeof auditCriterionOutcomes.$inferSelect;

export const auditDocuments = pgTable('audit_documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  engagementId: uuid('engagement_id').notNull().references(() => auditEngagements.id),
  title: text('title').notNull(),
  filename: text('filename').notNull(),
  storageKey: text('storage_key').notNull(),
  sha256: text('sha256').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  requestId: uuid('request_id'),
  uploadedBy: uuid('uploaded_by').notNull().references(() => users.id),
  uploadedAt: ts('uploaded_at').notNull().defaultNow(),
});
export type AuditDocumentRow = typeof auditDocuments.$inferSelect;

export const auditEvidenceRequests = pgTable('audit_evidence_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  engagementId: uuid('engagement_id').notNull().references(() => auditEngagements.id),
  title: text('title').notNull(),
  dueDate: date('due_date').notNull(),
  note: text('note'),
  assigneeId: uuid('assignee_id').notNull().references(() => users.id),
  taskId: uuid('task_id'),
  status: text('status').notNull(),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  answeredAt: ts('answered_at'),
});
export type EvidenceRequestRow = typeof auditEvidenceRequests.$inferSelect;

export const auditFindings = pgTable('audit_findings', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  engagementId: uuid('engagement_id').notNull().references(() => auditEngagements.id),
  criterionKey: text('criterion_key').notNull(),
  title: text('title').notNull(),
  fact: text('fact').notNull(),
  evidenceDocumentIds: jsonb('evidence_document_ids').$type<string[]>().notNull(),
  grade: text('grade').notNull(),
  proposedClosureCriterion: text('proposed_closure_criterion').notNull(),
  isLegalBreach: boolean('is_legal_breach').notNull().default(false),
  recurrent: boolean('recurrent').notNull().default(false),
  /** Residuo (audit-0.4.0): quante volte la verifica della chiusura ha trovato il problema ripresentato; dalla terza escalation. */
  recurrenceCount: integer('recurrence_count').notNull().default(0),
  recurrenceEscalatedAt: ts('recurrence_escalated_at'),
  state: text('state').notNull(),
  decisionDueDate: date('decision_due_date'),
  decisionKind: text('decision_kind'),
  decisionBy: uuid('decision_by').references(() => users.id),
  decisionAt: ts('decision_at'),
  decisionRationale: text('decision_rationale'),
  decisionUntil: date('decision_until'),
  pertinence: jsonb('pertinence').$type<Pertinence | null>(),
  decisionTaskId: uuid('decision_task_id'),
  escalatedAt: ts('escalated_at'),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  issuedAt: ts('issued_at'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
export type FindingRow = typeof auditFindings.$inferSelect;

export const auditInvolvements = pgTable('audit_involvements', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  systemId: uuid('system_id').notNull().references(() => aiSystems.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  kind: text('kind').notNull(),
  label: text('label').notNull(),
  occurredOn: date('occurred_on').notNull(),
  recordedBy: uuid('recorded_by').references(() => users.id),
  recordedAt: ts('recorded_at').notNull().defaultNow(),
  /** T-183: un coinvolgimento non si cancella; si revoca una volta, con la motivazione. */
  revokedAt: ts('revoked_at'),
  revokedBy: uuid('revoked_by').references(() => users.id),
  revocationReason: text('revocation_reason'),
  /**
   * T-189 (audit-0.4.0): un coinvolgimento registrato da un'altra persona nasce «proposto» e conta solo dopo la conferma
   * di una seconda persona ammessa; quello dichiarato dalla persona su se stessa conta subito (`selfDeclared`).
   */
  status: text('status').notNull().default('confirmed'),
  selfDeclared: boolean('self_declared').notNull().default(false),
  decidedBy: uuid('decided_by').references(() => users.id),
  decidedAt: ts('decided_at'),
  decisionReason: text('decision_reason'),
  /** Osservazione della persona interessata (una volta). */
  subjectNote: text('subject_note'),
  subjectNoteAt: ts('subject_note_at'),
  /** Revoca a due persone: richiesta (qui) + conferma di un'altra persona (`revokedAt/revokedBy`). */
  revocationRequestedBy: uuid('revocation_requested_by').references(() => users.id),
  revocationRequestedAt: ts('revocation_requested_at'),
  revocationRequestReason: text('revocation_request_reason'),
});
export type InvolvementRow = typeof auditInvolvements.$inferSelect;

/** T-183: valutazione di una dichiarazione con altri legami (sola aggiunta, una per dichiarazione). */
export const auditIndependenceAssessments = pgTable('audit_independence_assessments', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  engagementId: uuid('engagement_id').notNull().references(() => auditEngagements.id),
  // null: esclusione di chi è in conflitto e non ha ancora dichiarato (solo `excluded`)
  declarationId: uuid('declaration_id').references(() => auditIndependenceDeclarations.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  decision: text('decision').notNull(),
  rationale: text('rationale').notNull(),
  safeguards: text('safeguards'),
  assessedBy: uuid('assessed_by').notNull().references(() => users.id),
  assessedByRole: text('assessed_by_role').notNull(),
  assessedAt: ts('assessed_at').notNull().defaultNow(),
});
export type IndependenceAssessmentRow = typeof auditIndependenceAssessments.$inferSelect;

/**
 * T-192 (audit-0.5.0, migrazione 0024): osservazione con cui la persona interessata contesta un coinvolgimento DEDOTTO
 * dai dati (uno per coinvolgimento, sola aggiunta). Non toglie il coinvolgimento: lo rende visibile a chi governa.
 */
export const auditInvolvementContests = pgTable('audit_involvement_contests', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  systemId: uuid('system_id').notNull().references(() => aiSystems.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  conflictKey: text('conflict_key').notNull(),
  conflictLabel: text('conflict_label').notNull(),
  note: text('note').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export type InvolvementContestRow = typeof auditInvolvementContests.$inferSelect;
