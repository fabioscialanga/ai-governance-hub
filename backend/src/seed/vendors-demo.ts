/**
 * Aggiornamento di un database GIÀ POPOLATO alla tappa 2 di MVP 2 (Fornitori), SENZA azzerarlo
 * (`npm run db:seed:vendors`; lo esegue anche `npm run db:seed:mvp2` dopo la tappa 1).
 * Prima: `npm run db:migrate` (migrazione 0012). Idempotente:
 * 1. installa le definizioni `vendor_assessment`, `vendor_dispute`, `vendor_renewal` nei tenant che non le hanno;
 * 2. se Alfa del seed dimostrativo esiste, ha il presidio Fornitori attivo e non ha ancora fornitori: crea i dati della
 *    demo (`seed/vendors.ts`), che sostituiscono l'attività dimostrativa sul rinnovo Altavela AI;
 * 3. Beta: «Altavela AI» con il canarino CANARY-BETA-91d2.
 * Non cancella nulla. Usa DATABASE_ADMIN_URL (proprietario dello schema) e STORAGE_DIR per i documenti dimostrativi.
 */
import 'dotenv/config';
import { assertDevelopmentEnv } from '../config.js';
import path from 'node:path';
import pg from 'pg';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../db/schema.js';
import { tenantModules, tenants, workflowDefinitions } from '../db/schema.js';
import type { Db } from '../db/client.js';
import { parseDefinition } from '../workflow/engine.js';
import { VENDOR_DEFINITIONS } from '../workflow/definitions-vendors.js';
import { LocalDiskStorage } from '../storage/storage.js';
import { setReferenceDate } from '../util/dates.js';
import { seedVendorsDemo } from './vendors.js';
import { TENANT } from './ids.js';

export async function upgradeVendors(adminUrl: string, storageDir: string): Promise<string[]> {
  assertDevelopmentEnv('Lo script dimostrativo');
  const log: string[] = [];
  const pool = new pg.Pool({ connectionString: adminUrl, max: 2 });
  pg.types.setTypeParser(1082, (v: string) => v);
  const db = drizzle(pool, { schema }) as unknown as Db;
  try {
    const all = await db.select({ id: tenants.id, name: tenants.name }).from(tenants);
    for (const raw of VENDOR_DEFINITIONS) {
      const def = parseDefinition(raw);
      for (const t of all) {
        const [has] = await db
          .select({ id: workflowDefinitions.id })
          .from(workflowDefinitions)
          .where(and(eq(workflowDefinitions.tenantId, t.id), eq(workflowDefinitions.key, def.key), eq(workflowDefinitions.version, def.version)));
        if (!has) {
          await db.insert(workflowDefinitions).values({ tenantId: t.id, key: def.key, version: def.version, name: def.name, definition: def as unknown as Record<string, unknown> });
          log.push(`${t.name}: installata la definizione «${def.key}» v${def.version}`);
        }
      }
    }
    if (!all.some((t) => t.id === TENANT.alfa) || !all.some((t) => t.id === TENANT.beta)) {
      log.push('Organizzazioni dimostrative Alfa/Beta assenti: nessun dato dimostrativo aggiunto');
      return log;
    }
    const [mod] = await db.select().from(tenantModules).where(and(eq(tenantModules.tenantId, TENANT.alfa), eq(tenantModules.module, 'vendors')));
    if (!mod?.active) {
      log.push('Alfa: il presidio «Fornitori» non è attivo: attivalo (PATCH /modules/vendors) e rilancia lo script');
      return log;
    }
    log.push(...(await seedVendorsDemo(db, new LocalDiskStorage(storageDir))));
    return log;
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('seed', 'vendors-demo.ts'));
if (isMain) {
  if (process.env.REFERENCE_DATE?.trim()) setReferenceDate(process.env.REFERENCE_DATE.trim());
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) {
    console.error('DATABASE_ADMIN_URL non impostata');
    process.exit(1);
  }
  upgradeVendors(url, path.resolve(process.env.STORAGE_DIR ?? './storage'))
    .then((l) => console.log(l.join('\n')))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
