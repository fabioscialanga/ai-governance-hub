/**
 * Schema del presidio «Relazione al vertice» (contratto `docs/contratto-api-report.md`). Migrazione
 * `drizzle/0041_board_report.sql`, scritta a mano. Ogni tabella ha `tenant_id NOT NULL` ed è protetta da RLS.
 */
import { pgTable, uuid, text, integer, boolean, timestamp, date, jsonb } from 'drizzle-orm/pg-core';
import { tenants, users, tasks } from './schema.js';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export type BoardNature = 'fact' | 'estimate' | 'third_party' | 'opinion';
export type BoardItem = {
  key: string;
  text: string;
  numerator?: number;
  denominator?: number;
  value?: number;
  unit?: string;
  /** 'estimate': solo dalla sezione 10 (benefici stimati da esperti, mai sommati a quelli misurati) */
  nature: 'fact' | 'estimate';
  natureLabel: string;
  source: string;
  asOf: string;
  headline?: boolean;
  href?: string;
};
export type BoardSection = {
  key: string;
  n: number;
  title: string;
  module: string | null;
  /** null = sezione che non dipende da un presidio */
  moduleActive: boolean | null;
  inactiveText: string | null;
  empty: string | null;
  items: BoardItem[];
};
export type BoardNote = { text: string; nature: BoardNature };
export type BoardAlternative = { key: string; label: string; cost: string | null; risksAccepted: string | null; consequences: string };
export type BoardRecommendation = { alternativeKey: string; rationale: string };
export type BoardLink = { label: string; href: string };

export const boardReports = pgTable('board_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  meetingDate: date('meeting_date').notNull(),
  plannedMeeting: boolean('planned_meeting').notNull().default(true),
  periodFrom: date('period_from').notNull(),
  periodTo: date('period_to').notNull(),
  dataCutoffAt: ts('data_cutoff_at').notNull().defaultNow(),
  generation: integer('generation').notNull().default(1),
  rulesVersion: text('rules_version').notNull(),
  status: text('status').notNull().default('draft'),
  preparedBy: uuid('prepared_by').notNull().references(() => users.id),
  reviewerId: uuid('reviewer_id').references(() => users.id),
  approverId: uuid('approver_id').references(() => users.id),
  sections: jsonb('sections').$type<BoardSection[]>().notNull().default([]),
  notes: jsonb('notes').$type<Record<string, BoardNote>>().notNull().default({}),
  keyMessages: jsonb('key_messages').$type<BoardNote[]>().notNull().default([]),
  returnedNote: text('returned_note'),
  returnedBy: uuid('returned_by').references(() => users.id),
  returnedAt: ts('returned_at'),
  submittedAt: ts('submitted_at'),
  issuedAt: ts('issued_at'),
  versionNumber: integer('version_number').notNull().default(0),
  approvedAt: ts('approved_at'),
  approvedBy: uuid('approved_by').references(() => users.id),
  approvalNote: text('approval_note'),
  prepareTaskId: uuid('prepare_task_id').references(() => tasks.id),
  reviewTaskId: uuid('review_task_id').references(() => tasks.id),
  meetingTaskId: uuid('meeting_task_id').references(() => tasks.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const boardReportVersions = pgTable('board_report_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  reportId: uuid('report_id').notNull().references(() => boardReports.id),
  number: integer('number').notNull(),
  issuedAt: ts('issued_at').notNull().defaultNow(),
  issuedBy: uuid('issued_by').notNull().references(() => users.id),
  dataCutoffAt: ts('data_cutoff_at').notNull(),
  snapshot: jsonb('snapshot').$type<unknown>().notNull(),
  contentHash: text('content_hash').notNull(),
});

export const boardDecisionRequests = pgTable('board_decision_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  reportId: uuid('report_id').notNull().references(() => boardReports.id),
  question: text('question').notNull(),
  context: text('context').notNull().default(''),
  contextNature: text('context_nature').$type<BoardNature>(),
  alternatives: jsonb('alternatives').$type<BoardAlternative[]>().notNull().default([]),
  recommendation: jsonb('recommendation').$type<BoardRecommendation | null>(),
  resources: text('resources').notNull().default(''),
  resourcesNature: text('resources_nature').$type<BoardNature>(),
  consequenceIfNotDecided: text('consequence_if_not_decided').notNull().default(''),
  decideBy: date('decide_by'),
  links: jsonb('links').$type<BoardLink[]>().notNull().default([]),
  sourceType: text('source_type').$type<'vendor_renewal' | 'audit_plan_gap'>(),
  sourceId: uuid('source_id'),
  status: text('status').notNull().default('open'),
  deferrals: integer('deferrals').notNull().default(0),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const boardDecisionOutcomes = pgTable('board_decision_outcomes', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  requestId: uuid('request_id').notNull().references(() => boardDecisionRequests.id),
  reportId: uuid('report_id').notNull().references(() => boardReports.id),
  outcome: text('outcome').notNull(),
  chosenAlternative: text('chosen_alternative'),
  rationale: text('rationale').notNull(),
  decidedBy: uuid('decided_by').notNull().references(() => users.id),
  decidedAt: ts('decided_at').notNull().defaultNow(),
  actionIds: uuid('action_ids').array().notNull().default([]),
});
