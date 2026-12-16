/**
 * Giro 30 — avvio del servizio `admin` dell'installazione Docker (docker-compose.yml nella radice).
 *
 *   - database VUOTO (prima installazione): applica le migrazioni e termina con 0;
 *   - database già in uso e migrazioni da applicare (aggiornamento): NON le applica. Stampa che cosa manca, chiede la
 *     copia di sicurezza e il comando esplicito, e termina con 1: il backend (che aspetta `admin` terminato con
 *     successo) non parte con uno schema vecchio;
 *   - database aggiornato: termina con 0.
 *
 * Le migrazioni esplicite: `docker compose run --rm admin npm run db:migrate` (docs/installazione.md, sezione 7).
 * Usa DATABASE_ADMIN_URL (proprietario dello schema), come `src/db/migrate.ts`.
 */
import 'dotenv/config';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { MIGRATIONS_DIR, runMigrations } from './migrate.js';
import { MVP3_MIGRATIONS_DIR } from '../mvp3/migrate.js';

export type StartState = { empty: boolean; pending: string[] };

/** Che cosa manca nel database rispetto alle migrazioni di questa versione (sola lettura). */
export async function migrationState(adminUrl: string): Promise<StartState> {
  const journal = JSON.parse(await fs.readFile(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8')) as { entries: { tag: string; when: number }[] };
  const mvp3 = (await fs.readdir(MVP3_MIGRATIONS_DIR)).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    const [{ drizzle_table, mvp3_table, tables }] = (
      await c.query(
        `select to_regclass('drizzle.__drizzle_migrations') is not null as drizzle_table, to_regclass('public.mvp3_migrations') is not null as mvp3_table,
                (select count(*)::int from pg_tables where schemaname = 'public') as tables`,
      )
    ).rows;
    // la migrazione di Drizzle è «applicata» se la sua data non supera quella dell'ultima applicata (stessa regola del migratore)
    const last = drizzle_table ? Number((await c.query('select max(created_at)::bigint as w from drizzle.__drizzle_migrations')).rows[0].w ?? 0) : 0;
    if (!drizzle_table && tables === 0) return { empty: true, pending: [] };
    const pending = journal.entries.filter((e) => e.when > last).map((e) => e.tag);
    const done = new Set<string>(mvp3_table ? (await c.query('select name from public.mvp3_migrations')).rows.map((r) => r.name as string) : []);
    for (const f of mvp3) if (!done.has(f)) pending.push(`mvp3/${f.replace(/\.sql$/, '')}`);
    return { empty: false, pending };
  } finally {
    await c.end();
  }
}

export const UPDATE_TEXT = (pending: string[]) =>
  `Il database contiene già dati e questa versione ha ${pending.length === 1 ? '1 migrazione' : `${pending.length} migrazioni`} da applicare:\n` +
  pending.map((p) => `  - ${p}`).join('\n') +
  '\n\nNegli aggiornamenti le migrazioni NON partono da sole. Per procedere:\n' +
  '  1. fai la copia di sicurezza (docs/installazione.md, sezione 6);\n' +
  '  2. applica le migrazioni:   docker compose run --rm admin npm run db:migrate\n' +
  '  3. riavvia:                 docker compose up -d\n' +
  'Fino ad allora il server non parte, così non lavora su uno schema vecchio.\n';

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) {
    console.error('DATABASE_ADMIN_URL non impostata');
    process.exit(1);
  }
  (async () => {
    const s = await migrationState(url);
    if (s.empty) {
      await runMigrations(url);
      console.log('Prima installazione: database vuoto, migrazioni applicate.');
      return 0;
    }
    if (s.pending.length) {
      console.error(UPDATE_TEXT(s.pending));
      return 1;
    }
    console.log('Database già aggiornato: nessuna migrazione da applicare.');
    return 0;
  })()
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
}
