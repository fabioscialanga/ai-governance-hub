/**
 * Schema del presidio «Confronto» (contratto `docs/contratto-api-confronto.md`, conf-0.1.0). Migrazione
 * `drizzle/0049_comparison.sql`, scritta a mano. Ogni tabella ha `tenant_id NOT NULL` ed è protetta da RLS (FORCE).
 * `comparison_snapshots` non ha colonne verso le persone: nei gruppi `owners` è solo un conteggio.
 */
import { pgTable, uuid, text, integer, boolean, timestamp, jsonb, numeric } from 'drizzle-orm/pg-core';
import { tenants, users, tasks } from './schema.js';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export type ComparisonGroupCount = { key: string; numerator: number; denominator: number; systems: number; owners: number };
export type ComparisonByGroup = Partial<Record<'category' | 'risk_level' | 'lifecycle' | 'sourcing' | 'area', ComparisonGroupCount[]>>;

/** Fotografie trimestrali (sola aggiunta; scritte solo con `agh_comparison_snapshot_write`). */
export const comparisonSnapshots = pgTable('comparison_snapshots', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  period: text('period').notNull(),
  indicatorKey: text('indicator_key').notNull(),
  rulesVersion: text('rules_version').notNull(),
  numerator: integer('numerator').notNull(),
  denominator: integer('denominator').notNull(),
  byGroup: jsonb('by_group').$type<ComparisonByGroup>().notNull(),
  source: text('source').notNull(),
  computedAt: ts('computed_at').notNull().defaultNow(),
});

/** Riferimenti dichiarati (`lowers`, `baseId`, `baseValue` li calcola il trigger del database). */
export const comparisonReferences = pgTable('comparison_references', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  indicatorKey: text('indicator_key').notNull(),
  action: text('action').$type<'set' | 'withdraw'>().notNull().default('set'),
  kind: text('kind').$type<'internal_target' | 'external_cited'>().notNull(),
  value: numeric('value', { precision: 5, scale: 2, mode: 'number' }),
  sourceText: text('source_text'),
  status: text('status').$type<'active' | 'awaiting_decision' | 'superseded' | 'rejected' | 'lapsed'>().notNull(),
  lowers: boolean('lowers').notNull().default(false),
  baseId: uuid('base_id'),
  baseValue: numeric('base_value', { precision: 5, scale: 2, mode: 'number' }),
  rationale: text('rationale').notNull(),
  proposedBy: uuid('proposed_by').notNull().references(() => users.id),
  decidedBy: uuid('decided_by').references(() => users.id),
  decisionRationale: text('decision_rationale'),
  taskId: uuid('task_id').references(() => tasks.id),
  supersededBy: uuid('superseded_by'),
  createdAt: ts('created_at').notNull().defaultNow(),
  decidedAt: ts('decided_at'),
  endedAt: ts('ended_at'),
});
