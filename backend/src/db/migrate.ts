import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { runMvp3Migrations } from '../mvp3/migrate.js'; // MVP3

const here = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = path.resolve(here, '../../drizzle');

/** Applica le migrazioni con l'utente proprietario dello schema. */
export async function runMigrations(adminUrl: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: adminUrl, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_DIR });
    await runMvp3Migrations(adminUrl); // MVP3: migrazioni di MVP 3 (src/mvp3/migrations, da 0020), sempre dopo quelle di Drizzle
  } finally {
    await pool.end();
  }
}

/** Azzera completamente il database (solo sviluppo/test): elimina schema applicativo e storico migrazioni. */
export async function dropAll(adminUrl: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: adminUrl, max: 1 });
  try {
    await pool.query('DROP SCHEMA IF EXISTS drizzle CASCADE');
    await pool.query('DROP SCHEMA IF EXISTS public CASCADE');
    await pool.query('CREATE SCHEMA public');
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) {
    console.error('DATABASE_ADMIN_URL non impostata');
    process.exit(1);
  }
  runMigrations(url)
    .then(() => console.log('Migrazioni applicate'))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
