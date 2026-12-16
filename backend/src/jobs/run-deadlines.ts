/** Un giro dell'orologio delle scadenze da riga di comando (`npm run jobs:deadlines`), con l'utente applicativo (RLS). */
import 'dotenv/config';
import { createDb } from '../db/client.js';
import { setReferenceDate } from '../util/dates.js';
import { runDeadlineJob } from './deadlines.js';
import { loadConfig } from '../config.js';
import { configureEmail } from '../email/outbox.js';

// invio delle e-mail: gli avvisi del giro vanno in coda d'uscita come quelli del server (li spedisce il server)
configureEmail(loadConfig().email, null);

if (process.env.REFERENCE_DATE?.trim()) setReferenceDate(process.env.REFERENCE_DATE.trim());
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL non impostata');
  process.exit(1);
}
/**
 * Giro 19 — limiti di sessione dichiarati per il giro da riga di comando: ogni istruzione al più 120 s, attesa di un
 * lock al più 5 s, inattività in transazione al più 120 s. La verifica della catena gira fuori dalla transazione del
 * giro, a segmenti di sola lettura con i propri limiti (`CHAIN_VERIFY_LIMITS` in audit/chain.ts).
 */
const SESSION_LIMITS = { statementMs: 120_000, lockMs: 5_000, idleInTxMs: 120_000 };
const { db, pool } = createDb(url, SESSION_LIMITS);
runDeadlineJob(db)
  .then((r) => console.log(`Orologio delle scadenze: ${r.tenants} organizzazioni, ${r.effects} effetti applicati`))
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
