/**
 * Reset completo + migrazioni + seed (solo sviluppo/test: distrugge i dati!).
 *   npm run db:seed            → database di sviluppo (DATABASE_ADMIN_URL, STORAGE_DIR)
 *   npm run db:seed -- --test  → database di test (TEST_DATABASE_ADMIN_URL, storage-test)
 */
import 'dotenv/config';
import { assertDevelopmentEnv } from '../config.js';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dropAll, runMigrations } from '../db/migrate.js';
import { LocalDiskStorage } from '../storage/storage.js';
import { seed } from './seed.js';
import { seedAuthDemo } from './auth-demo.js';
import { setReferenceDate } from '../util/dates.js';

export async function resetAndSeed(adminUrl: string, storageDir: string): Promise<void> {
  assertDevelopmentEnv('Il seed (azzera il database)');
  if (process.env.REFERENCE_DATE?.trim()) setReferenceDate(process.env.REFERENCE_DATE.trim());
  await fs.rm(storageDir, { recursive: true, force: true });
  await fs.mkdir(storageDir, { recursive: true });
  await dropAll(adminUrl);
  await runMigrations(adminUrl);
  await seed(adminUrl, new LocalDiskStorage(storageDir));
  // accesso vero: account demo con le credenziali finte dei mock (solo sviluppo/demo)
  await seedAuthDemo(adminUrl);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const test = process.argv.includes('--test');
  const url = test ? process.env.TEST_DATABASE_ADMIN_URL : process.env.DATABASE_ADMIN_URL;
  const dir = path.resolve(test ? './storage-test' : process.env.STORAGE_DIR ?? './storage');
  if (!url) {
    console.error(`${test ? 'TEST_DATABASE_ADMIN_URL' : 'DATABASE_ADMIN_URL'} non impostata`);
    process.exit(1);
  }
  resetAndSeed(url, dir)
    // MVP 2, tappa 2: dati dimostrativi dei fornitori (idempotenti), dopo il seed di base
    .then(async () => (await import('./vendors-demo.js')).upgradeVendors(url, dir))
    .then((l) => l.forEach((x) => console.log(x)))
    .then(() => console.log(`Database azzerato, migrato e popolato (${test ? 'test' : 'sviluppo'}); evidenze in ${dir}`))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
