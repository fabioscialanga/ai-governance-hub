/**
 * Dati dimostrativi del «Confronto» (contratto conf-0.1.0, §13) su un database GIÀ POPOLATO, SENZA azzerarlo
 * (`npm run db:seed:comparison`). Prima: `npm run db:migrate` (migrazione 0049). Idempotente: le fotografie già
 * presenti non si riscrivono (la funzione del database le ignora) e i riferimenti si aggiungono solo se Alfa non ne ha.
 * Non scrive a mano nel registro: le fotografie passano dalla funzione del database `agh_comparison_snapshot_write`, i
 * riferimenti dalle stesse funzioni delle rotte (`domain/comparison-service.ts`), con i loro eventi.
 *
 * Alfa (enterprise): presidio attivo; fotografie 2026-Q2 (regole `score-1.1.0`: non confrontabile) e 2026-Q3 (regole
 * correnti: confrontabile); il trimestre in corso è calcolato dal vivo. Riferimenti: «Requisiti coperti» obiettivo
 * interno 85% (Franco Serra); «Sorveglianza» valore esterno citato 70%; Laura Conti propone di abbassare
 * «Requisiti coperti» a 80%: decide Roberto Lombardi (vertice). Beta (light): presidio attivo, nessuna fotografia passata.
 * Nomi e organizzazioni sono di fantasia. Usa DATABASE_ADMIN_URL (proprietario dello schema, con RLS per tenant).
 */
import 'dotenv/config';
import path from 'node:path';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq, sql } from 'drizzle-orm';
import * as schema from '../db/schema.js';
import { tenantModules, tenants, users } from '../db/schema.js';
import { comparisonReferences } from '../db/schema-comparison.js';
import { withTenant, type Db, type Tx } from '../db/client.js';
import { assertDevelopmentEnv } from '../config.js';
import { setReferenceDate } from '../util/dates.js';
import type { Principal, Role } from '../auth/types.js';
import { recordEvent } from '../audit/audit.js';
import { activeModules } from '../domain/modules.js';
import { rulesFor } from '../domain/governance.js';
import { setComparisonReference } from '../domain/comparison-service.js';
import { COMPARISON_MODULE } from '../domain/comparison-texts.js';
import { TENANT, USER } from './ids.js';

async function principal(tx: Tx, id: string): Promise<Principal> {
  const [u] = await tx.select({ id: users.id, name: users.name, role: users.role, tenantId: users.tenantId }).from(users).where(eq(users.id, id));
  if (!u) throw new Error(`persona dimostrativa assente: ${id}`);
  const [t] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, u.tenantId));
  return { userId: u.id, name: u.name, role: u.role as Role, tenantId: u.tenantId, tenantName: t?.name ?? '', authMethod: 'demo' };
}

async function activate(tx: Tx, tenantId: string, actorId: string, log: string[], label: string) {
  if ((await activeModules(tx, tenantId)).has(COMPARISON_MODULE)) return;
  const actor = await principal(tx, actorId);
  const [row] = await tx.select().from(tenantModules).where(and(eq(tenantModules.tenantId, tenantId), eq(tenantModules.module, COMPARISON_MODULE)));
  if (row) await tx.update(tenantModules).set({ active: true, changedAt: new Date(), changedBy: actorId }).where(eq(tenantModules.id, row.id));
  else await tx.insert(tenantModules).values({ tenantId, module: COMPARISON_MODULE, active: true, changedBy: actorId });
  await recordEvent(tx, actor, tenantId, {
    action: 'module.activated',
    entityType: 'tenant_module',
    summary: 'Presidio "Confronto" attivato (dati dimostrativi)',
    rationale: 'Attivazione per i dati dimostrativi del confronto interno.',
    before: { module: COMPARISON_MODULE, active: false },
    after: { module: COMPARISON_MODULE, active: true },
  });
  log.push(`${label}: presidio «Confronto» attivato`);
}

const SNAP = (p: string, k: string, rules: string, num: number, den: number) =>
  sql`select agh_comparison_snapshot_write(${p}, ${k}, ${rules}, ${num}::int, ${den}::int, '{}'::jsonb, 'governance_snapshot') as ok`;

export async function seedComparisonDemo(db: Db): Promise<string[]> {
  const log: string[] = [];
  await withTenant(db, TENANT.alfa, async (tx) => {
    await activate(tx, TENANT.alfa, USER.fserra, log, 'Alfa');
    const rules = rulesFor(await activeModules(tx, TENANT.alfa)).version;
    let n = 0;
    // 2026-Q2 con regole precedenti (non confrontabile), 2026-Q3 con le regole correnti (confrontabile)
    const rows: [string, string, string, number, number][] = [
      ['2026-Q2', 'inventory', 'score-1.1.0', 15, 17],
      ['2026-Q2', 'requirements_covered', 'score-1.1.0', 70, 100],
      ['2026-Q2', 'human_oversight', 'score-1.1.0', 6, 10],
      ['2026-Q3', 'inventory', rules, 15, 17],
      ['2026-Q3', 'risk_approved', rules, 9, 13],
      ['2026-Q3', 'requirements_covered', rules, 76, 100],
      ['2026-Q3', 'human_oversight', rules, 7, 10],
    ];
    for (const r of rows) if (((await tx.execute(SNAP(...r))).rows[0] as { ok: boolean }).ok) n++;
    log.push(`Alfa: ${n} fotografie trimestrali aggiunte`);
    const [any] = await tx.select({ id: comparisonReferences.id }).from(comparisonReferences).where(eq(comparisonReferences.tenantId, TENANT.alfa)).limit(1);
    if (any) {
      log.push('Alfa: riferimenti già presenti, nessuno aggiunto');
      return;
    }
    const fserra = await principal(tx, USER.fserra);
    const laura = await principal(tx, USER.laura);
    await setComparisonReference(tx, fserra, { indicatorKey: 'requirements_covered', kind: 'internal_target', value: 85, sourceText: 'Piano di governo 2026, approvato dal vertice', rationale: 'Obiettivo fissato nel piano di governo dell’anno.' });
    await setComparisonReference(tx, fserra, { indicatorKey: 'human_oversight', kind: 'external_cited', value: 70, sourceText: 'Rapporto di settore 2026, valore indicativo', rationale: 'Valore citato come termine di paragone, non verificato.' });
    const low = await setComparisonReference(tx, laura, { indicatorKey: 'requirements_covered', kind: 'internal_target', value: 80, sourceText: 'Piano di governo 2026, approvato dal vertice', rationale: 'Due impieghi nuovi entrano a fine anno: obiettivo più realistico.' });
    log.push(`Alfa: 2 riferimenti in vigore; abbassamento proposto da Laura Conti (${low.status === 202 ? `decide ${low.body.deciderName ?? 'nessuno'}` : 'non creato'})`);
  });
  await withTenant(db, TENANT.beta, async (tx) => {
    await activate(tx, TENANT.beta, USER.anna, log, 'Beta');
  });
  return log;
}

export async function upgradeComparison(adminUrl: string): Promise<string[]> {
  assertDevelopmentEnv('Lo script dimostrativo');
  const pool = new pg.Pool({ connectionString: adminUrl, max: 2 });
  pg.types.setTypeParser(1082, (v: string) => v);
  const db = drizzle(pool, { schema }) as unknown as Db;
  try {
    const all = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, TENANT.alfa));
    if (!all.length) return ['Organizzazione dimostrativa Alfa assente: nessun dato dimostrativo aggiunto'];
    return await seedComparisonDemo(db);
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('seed', 'comparison-demo.ts'));
if (isMain) {
  if (process.env.REFERENCE_DATE?.trim()) setReferenceDate(process.env.REFERENCE_DATE.trim());
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) {
    console.error('DATABASE_ADMIN_URL non impostata');
    process.exit(1);
  }
  upgradeComparison(url)
    .then((l) => console.log(l.join('\n')))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
