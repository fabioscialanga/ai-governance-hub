/**
 * Migrazioni di MVP 3 (`src/mvp3/migrations/NNNN_*.sql`, numerate da 0020).
 *
 * Perché non stanno nel giornale di Drizzle (`drizzle/meta/_journal.json`): le migrazioni 0006–0019 sono di MVP 2, che le
 * genera con `drizzle-kit generate` in parallelo. Inserire voci nel giornale cambierebbe la numerazione delle sue
 * migrazioni (drizzle-kit numera per posizione) e il migratore salterebbe le migrazioni con data anteriore all'ultima
 * applicata. Per questo MVP 3 tiene un registro proprio (`mvp3_migrations`) e si applica SEMPRE dopo quelle di Drizzle
 * (aggancio in `src/db/migrate.ts`, riga `// MVP3`). Le tabelle di MVP 3 non sono nello schema Drizzle principale
 * (`src/db/schema.ts`), così `drizzle-kit generate` non le ricrea.
 */
import path from 'node:path';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
export const MVP3_MIGRATIONS_DIR = path.resolve(here, 'migrations');

export async function runMvp3Migrations(adminUrl: string): Promise<string[]> {
  const files = (await fs.readdir(MVP3_MIGRATIONS_DIR)).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
  const pool = new pg.Pool({ connectionString: adminUrl, max: 1 });
  const applied: string[] = [];
  const client = await pool.connect();
  try {
    // un solo processo di migrazione alla volta
    await client.query('SELECT pg_advisory_lock(733003)');
    await client.query(
      'CREATE TABLE IF NOT EXISTS public.mvp3_migrations (name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const done = new Map((await client.query('SELECT name, sha256 FROM public.mvp3_migrations')).rows.map((r) => [r.name as string, r.sha256 as string]));
    for (const f of files) {
      const text = await fs.readFile(path.join(MVP3_MIGRATIONS_DIR, f), 'utf8');
      const sha = createHash('sha256').update(text).digest('hex');
      if (done.has(f)) {
        if (done.get(f) !== sha) throw new Error(`Migrazione MVP 3 già applicata ma modificata: ${f}`);
        continue;
      }
      await client.query('BEGIN');
      try {
        for (const stmt of text.split('--> statement-breakpoint')) {
          if (stmt.trim()) await client.query(stmt);
        }
        await client.query('INSERT INTO public.mvp3_migrations (name, sha256) VALUES ($1, $2)', [f, sha]);
        await client.query('COMMIT');
        applied.push(f);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`Migrazione MVP 3 ${f} fallita: ${(e as Error).message}`);
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(733003)').catch(() => undefined);
    client.release();
    await pool.end();
  }
  return applied;
}
