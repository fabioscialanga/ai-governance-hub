/**
 * Dati dimostrativi del presidio «Sorveglianza umana» su un database GIÀ POPOLATO, SENZA azzerarlo
 * (`npm run db:seed:oversight`). Prima: `npm run db:migrate` (migrazione 0018). Idempotente: se un'organizzazione
 * dimostrativa ha già punti decisionali non aggiunge nulla. Attiva il presidio in Alfa solo se non è mai stato
 * impostato (una scelta già fatta resta com'è); in Beta lo registra spento. Non cancella nulla.
 * Usa DATABASE_ADMIN_URL (proprietario dello schema, con RLS per tenant) e STORAGE_DIR per il documento dimostrativo.
 */
import 'dotenv/config';
import path from 'node:path';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../db/schema.js';
import { tenants } from '../db/schema.js';
import type { Db } from '../db/client.js';
import { assertDevelopmentEnv } from '../config.js';
import { LocalDiskStorage } from '../storage/storage.js';
import { setReferenceDate } from '../util/dates.js';
import { seedOversightDemo } from './oversight.js';
import { TENANT } from './ids.js';

export async function upgradeOversight(adminUrl: string, storageDir: string): Promise<string[]> {
  assertDevelopmentEnv('Lo script dimostrativo');
  const pool = new pg.Pool({ connectionString: adminUrl, max: 2 });
  pg.types.setTypeParser(1082, (v: string) => v);
  const db = drizzle(pool, { schema }) as unknown as Db;
  try {
    const all = await db.select({ id: tenants.id }).from(tenants);
    if (!all.some((t) => t.id === TENANT.alfa) || !all.some((t) => t.id === TENANT.beta)) {
      return ['Organizzazioni dimostrative Alfa/Beta assenti: nessun dato dimostrativo aggiunto'];
    }
    return await seedOversightDemo(db, new LocalDiskStorage(storageDir));
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('seed', 'oversight-demo.ts'));
if (isMain) {
  if (process.env.REFERENCE_DATE?.trim()) setReferenceDate(process.env.REFERENCE_DATE.trim());
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) {
    console.error('DATABASE_ADMIN_URL non impostata');
    process.exit(1);
  }
  upgradeOversight(url, path.resolve(process.env.STORAGE_DIR ?? './storage'))
    .then((l) => console.log(l.join('\n')))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
