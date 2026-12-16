/**
 * Aggiornamento di un database GIÀ POPOLATO alla tappa 1 di MVP 2, SENZA azzerarlo (`npm run db:seed:mvp2`).
 * Prima: `npm run db:migrate` (migrazioni 0007–0008). Questo script, idempotente:
 * 1. installa la definizione `incident` v2 nei tenant che non l'hanno (le istanze v1 restano sulla v1);
 * 2. porta Alfa in modalità `enterprise` (se Alfa del seed dimostrativo esiste);
 * 3. se Alfa non ha ancora incidenti: chiude con un evento l'istanza dimostrativa v1 di «Supporto Clienti» (quella con
 *    le due caselle sì/no, ora sostituita) e crea i dati dimostrativi della tappa 1 (seed/incidents.ts).
 * Non cancella nulla. Usa DATABASE_ADMIN_URL (proprietario dello schema) e STORAGE_DIR per le prove delle azioni.
 */
import 'dotenv/config';
import { assertDevelopmentEnv } from '../config.js';
import path from 'node:path';
import pg from 'pg';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../db/schema.js';
import { tasks, tenants, workflowDefinitions, workflowInstances, auditEvents } from '../db/schema.js';
import { incidents } from '../db/schema-mvp2.js';
import type { Db } from '../db/client.js';
import { parseDefinition } from '../workflow/engine.js';
import { incidentV2 } from '../workflow/definitions-incident.js';
import { LocalDiskStorage } from '../storage/storage.js';
import { setReferenceDate } from '../util/dates.js';
import { seedIncidentsDemo } from './incidents.js';
import { upgradeVendors } from './vendors-demo.js'; // MVP 2, tappa 2
import { TENANT, WORKFLOW } from './ids.js';

export async function upgradeToMvp2(adminUrl: string, storageDir: string): Promise<string[]> {
  assertDevelopmentEnv('Lo script dimostrativo');
  const log: string[] = [];
  const pool = new pg.Pool({ connectionString: adminUrl, max: 2 });
  pg.types.setTypeParser(1082, (v: string) => v);
  const db = drizzle(pool, { schema }) as unknown as Db;
  try {
    const def = parseDefinition(incidentV2);
    const all = await db.select({ id: tenants.id, name: tenants.name }).from(tenants);
    for (const t of all) {
      const [has] = await db
        .select({ id: workflowDefinitions.id })
        .from(workflowDefinitions)
        .where(and(eq(workflowDefinitions.tenantId, t.id), eq(workflowDefinitions.key, 'incident'), eq(workflowDefinitions.version, 2)));
      if (!has) {
        await db.insert(workflowDefinitions).values({ tenantId: t.id, key: def.key, version: def.version, name: def.name, definition: def as unknown as Record<string, unknown> });
        log.push(`${t.name}: installata la definizione «incident» v2`);
      }
    }
    const alfa = all.find((t) => t.id === TENANT.alfa);
    if (!alfa) {
      log.push('Organizzazione dimostrativa Alfa assente: nessun dato dimostrativo aggiunto');
      return log;
    }
    await db.update(tenants).set({ governanceMode: 'enterprise' }).where(eq(tenants.id, TENANT.alfa));
    const [{ n }] = (await db.execute(sql`select count(*)::int as n from incidents where tenant_id = ${TENANT.alfa}`)).rows as { n: number }[];
    if (n > 0) {
      log.push(`Alfa ha già ${n} incidenti: dati dimostrativi non aggiunti (script già eseguito)`);
      return log;
    }
    // l'istanza dimostrativa v1 (analisi con due caselle sì/no) si chiude con un evento: la sostituisce il percorso v2
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${TENANT.alfa}, true)`);
      const [old] = await tx.select().from(workflowInstances).where(and(eq(workflowInstances.tenantId, TENANT.alfa), eq(workflowInstances.id, WORKFLOW.supportoIncident)));
      if (old && old.status === 'active' && !old.subjectType) {
        await tx.update(workflowInstances).set({ status: 'cancelled', completedAt: new Date(), updatedAt: new Date() }).where(eq(workflowInstances.id, old.id));
        await tx
          .update(tasks)
          .set({ status: 'cancelled', outcome: 'replaced_by_incident_v2', completedAt: new Date() })
          .where(and(eq(tasks.tenantId, TENANT.alfa), eq(tasks.workflowInstanceId, old.id), eq(tasks.status, 'open')));
        await tx.insert(auditEvents).values({
          tenantId: TENANT.alfa,
          actorName: 'Sistema',
          action: 'workflow.cancelled',
          entityType: 'workflow',
          entityId: old.id,
          systemId: old.systemId,
          summary: 'Percorso dimostrativo v1 dell’incidente di Supporto Clienti chiuso: lo sostituisce INC-2026-001 sul percorso v2 (analisi delle cause in due testi)',
          before: { status: 'active' },
          after: { status: 'cancelled' },
        });
        log.push('Alfa: chiuso il percorso dimostrativo v1 di Supporto Clienti');
      }
    });
    await seedIncidentsDemo(db, new LocalDiskStorage(storageDir), { fixedIds: false });
    const created = await db.select({ code: incidents.code }).from(incidents);
    log.push(`Creati i dati dimostrativi: ${created.map((c) => c.code).join(', ')}`);
    return log;
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('seed', 'mvp2-demo.ts'));
if (isMain) {
  if (process.env.REFERENCE_DATE?.trim()) setReferenceDate(process.env.REFERENCE_DATE.trim());
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) {
    console.error('DATABASE_ADMIN_URL non impostata');
    process.exit(1);
  }
  // tappa 1 (incidenti), poi tappa 2 (fornitori): entrambe idempotenti
  upgradeToMvp2(url, path.resolve(process.env.STORAGE_DIR ?? './storage'))
    .then(async (l) => [...l, ...(await upgradeVendors(url, path.resolve(process.env.STORAGE_DIR ?? './storage')))])
    .then((l) => console.log(l.join('\n')))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
