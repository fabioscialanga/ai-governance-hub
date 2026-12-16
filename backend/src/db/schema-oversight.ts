/**
 * Schema del presidio «Sorveglianza umana» (contratto `docs/contratto-api-sorveglianza.md`, sorv-0.2.0). Migrazione
 * `drizzle/0018_mvp2_oversight.sql` (scritta a mano come quelle dei Fornitori: questo file non è in drizzle.config).
 * Ogni tabella ha `tenant_id NOT NULL` ed è protetta da Row-Level Security.
 */
import { pgTable, uuid, text, integer, boolean, timestamp, date, jsonb, doublePrecision } from 'drizzle-orm/pg-core';
import { aiSystems, tenants, users } from './schema.js';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export type MinReviewSeconds = { ordinary?: number; aboveThreshold?: number; uncertain?: number };
export type Tiers = {
  threshold?: { rule: string };
  sample?: { frequency: string; size: number };
  uncertainty?: { available: true; rule: string } | { available: false; note: string };
};
export type ConditionAnswer = {
  result: 'satisfied' | 'partial' | 'not_satisfied';
  note: string;
  evidenceDocumentId: string | null;
  shiftMinutes?: number | null;
  targetPerShift?: number | null;
};

export const oversightSettings = pgTable('oversight_settings', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  internalPolicySystemIds: jsonb('internal_policy_system_ids').$type<string[]>().notNull().default([]),
  internalPolicyNote: text('internal_policy_note'),
  timeAttentionFactor: doublePrecision('time_attention_factor'),
  deviationAttentionShare: doublePrecision('deviation_attention_share'),
  deviationAlarmShare: doublePrecision('deviation_alarm_share'),
  updatedBy: uuid('updated_by').references(() => users.id),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const oversightDocuments = pgTable('oversight_documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  title: text('title').notNull(),
  storageKey: text('storage_key').notNull(),
  sha256: text('sha256').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  filename: text('filename').notNull(),
  uploadedBy: uuid('uploaded_by').notNull().references(() => users.id),
  uploadedAt: ts('uploaded_at').notNull().defaultNow(),
});

export const decisionPoints = pgTable('decision_points', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  systemId: uuid('system_id').notNull().references(() => aiSystems.id),
  code: text('code').notNull(),
  name: text('name').notNull(),
  whereFormed: text('where_formed').notNull(),
  affects: text('affects').notNull(),
  effectType: text('effect_type').notNull(),
  reversibility: integer('reversibility').notNull(),
  volumePerMonth: integer('volume_per_month'),
  automatedWithoutReview: boolean('automated_without_review').notNull().default(false),
  subjectMatter: text('subject_matter').notNull().default('other'),
  category: text('category'),
  categoryBasis: text('category_basis'),
  categoryRationale: text('category_rationale'),
  controlModel: text('control_model'),
  tiers: jsonb('tiers').$type<Tiers | null>(),
  doubleValidation: boolean('double_validation').notNull().default(false),
  suspensionHolderId: uuid('suspension_holder_id').references(() => users.id),
  technicalDisableAvailable: text('technical_disable_available'),
  minReviewSeconds: jsonb('min_review_seconds').$type<MinReviewSeconds | null>(),
  minReviewSource: text('min_review_source'),
  knownErrorRate: doublePrecision('known_error_rate'),
  knownErrorSource: text('known_error_source'),
  status: text('status').notNull().default('draft'),
  step: text('step'),
  version: integer('version').notNull().default(1),
  proposerId: uuid('proposer_id').notNull().references(() => users.id),
  designerId: uuid('designer_id').references(() => users.id),
  approvedBy: uuid('approved_by').references(() => users.id),
  approvedAt: ts('approved_at'),
  approvalConditions: jsonb('approval_conditions').$type<string[]>().notNull().default([]),
  needsReviewSince: date('needs_review_since'),
  /** Esito dell'ultima verifica indipendente di efficacia (migrazione 0021, presidio «Verifiche indipendenti»). */
  effectivenessCheckedAt: ts('effectiveness_checked_at'),
  effectivenessOutcome: text('effectiveness_outcome'),
  effectivenessEngagementId: uuid('effectiveness_engagement_id'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  rowVersion: integer('row_version').notNull().default(1),
  /** Turno di progettazione corrente (T-181); T-190 (sorv-0.3.0): solo storia, avanza con il rimando (trigger). */
  designRound: integer('design_round').notNull().default(0),
});

export const decisionPointVersions = pgTable('decision_point_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  decisionPointId: uuid('decision_point_id').notNull().references(() => decisionPoints.id),
  version: integer('version').notNull(),
  approvedBy: uuid('approved_by').notNull().references(() => users.id),
  approvedAt: ts('approved_at').notNull(),
  decisionAction: text('decision_action').notNull(),
  snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
});

export const oversightAssignments = pgTable('oversight_assignments', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  decisionPointId: uuid('decision_point_id').notNull().references(() => decisionPoints.id),
  userId: uuid('user_id').notNull().references(() => users.id),
  oversightRole: text('oversight_role').notNull(),
  tier: text('tier').notNull(),
  authority: text('authority').notNull(),
  validFrom: date('valid_from').notNull(),
  validUntil: date('valid_until'),
  qualificationRequired: boolean('qualification_required').notNull(),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const oversightAssessments = pgTable('oversight_assessments', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  decisionPointId: uuid('decision_point_id').notNull().references(() => decisionPoints.id),
  pointVersion: integer('point_version').notNull(),
  conditions: jsonb('conditions').$type<Record<string, ConditionAnswer>>().notNull(),
  assessedBy: uuid('assessed_by').notNull().references(() => users.id),
  assessedAt: ts('assessed_at').notNull().defaultNow(),
});

export const oversightMetrics = pgTable('oversight_metrics', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  decisionPointId: uuid('decision_point_id').notNull().references(() => decisionPoints.id),
  period: text('period').notNull(),
  version: integer('version').notNull(),
  totalCritical: integer('total_critical').notNull(),
  reviewed: integer('reviewed').notNull(),
  autoWithoutReview: integer('auto_without_review').notNull(),
  deviations: integer('deviations').notNull(),
  medianReviewSeconds: jsonb('median_review_seconds').$type<MinReviewSeconds | null>(),
  uncertainCases: integer('uncertain_cases'),
  uncertainDeviations: integer('uncertain_deviations'),
  missingOrRepeatedReasons: integer('missing_or_repeated_reasons'),
  source: text('source').notNull(),
  importedBy: uuid('imported_by').notNull().references(() => users.id),
  importedAt: ts('imported_at').notNull().defaultNow(),
});

export const oversightTimeBases = pgTable('oversight_time_bases', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  scope: text('scope').notNull(),
  systemId: uuid('system_id').references(() => aiSystems.id),
  documentId: uuid('document_id').notNull().references(() => oversightDocuments.id),
  workersInformedAt: date('workers_informed_at').notNull(),
  registeredBy: uuid('registered_by').notNull().references(() => users.id),
  registeredAt: ts('registered_at').notNull().defaultNow(),
  revokedAt: ts('revoked_at'),
});

/**
 * T-174 (sorv-0.2.1, migrazione 0019): chi ha contribuito al controllo di un punto, in sola aggiunta. `kind`:
 * `design` (ha salvato il progetto o chiuso il passo «Come si controlla») o `assessment` (ha salvato una verifica delle
 * quattro condizioni). `pointVersion` = la versione in preparazione (quella che l'approvazione darà al punto): la
 * separazione dei compiti esclude TUTTI i contributori della versione corrente, non solo l'ultimo che ha scritto.
 */
export const oversightContributions = pgTable('oversight_contributions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  decisionPointId: uuid('decision_point_id').notNull().references(() => decisionPoints.id),
  pointVersion: integer('point_version').notNull(),
  /** Turno di progettazione del contributo: solo storia (T-190: i contributori non si azzerano mai nella stessa versione). */
  designRound: integer('design_round').notNull().default(0),
  userId: uuid('user_id').notNull().references(() => users.id),
  kind: text('kind').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export type PointRow = typeof decisionPoints.$inferSelect;
export type AssignmentRow = typeof oversightAssignments.$inferSelect;
export type AssessmentRow = typeof oversightAssessments.$inferSelect;
export type MetricRow = typeof oversightMetrics.$inferSelect;
export type BasisRow = typeof oversightTimeBases.$inferSelect;
export type DocumentRow = typeof oversightDocuments.$inferSelect;
export type SettingsRow = typeof oversightSettings.$inferSelect;
