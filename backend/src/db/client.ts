import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import * as schema from './schema.js';
import { parseChainHash, type ChainHashAlg } from '../audit/hash-alg.js';

export type Db = NodePgDatabase<typeof schema>;
/** Esecutore delle query: il database o una transazione aperta con il tenant impostato. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Executor = Db | Tx;

export type DbTimeouts = { statementMs: number; lockMs: number; idleInTxMs: number };

export function createDb(url: string, timeouts?: DbTimeouts, o: { chainHash?: ChainHashAlg } = {}): { db: Db; pool: pg.Pool } {
  // DATE come stringa 'YYYY-MM-DD' (niente conversioni di fuso orario)
  pg.types.setTypeParser(1082, (v: string) => v);
  // audit-0.10.3: limiti della sessione (il server li passa sempre; script e test che non li passano restano senza)
  const ms = (n: number) => Math.max(0, Math.floor(n));
  const parts: string[] = [];
  if (timeouts) parts.push(`-c statement_timeout=${ms(timeouts.statementMs)} -c lock_timeout=${ms(timeouts.lockMs)} -c idle_in_transaction_session_timeout=${ms(timeouts.idleInTxMs)}`);
  // migrazione 0044: algoritmo delle impronte delle righe NUOVE del registro (AUDIT_CHAIN_HASH, solo se dichiarato;
  // senza, vale l'eventuale impostazione del database e poi sha256). Valore validato: mai testo libero nelle opzioni.
  const chainHash = o.chainHash ?? (process.env.AUDIT_CHAIN_HASH?.trim() ? parseChainHash(process.env.AUDIT_CHAIN_HASH) : undefined);
  if (chainHash) parts.push(`-c app.chain_hash=${parseChainHash(chainHash)}`);
  const options = parts.length ? parts.join(' ') : undefined;
  const pool = new pg.Pool({ connectionString: url, max: 10, ...(options ? { options } : {}) });
  const db = drizzle(pool, { schema });
  return { db, pool };
}

/**
 * Esegue `fn` in una transazione legata al tenant: imposta `app.tenant_id` (usato dalle policy RLS)
 * per la sola durata della transazione. Ogni accesso ai dati di dominio passa da qui.
 */
export async function withTenant<T>(db: Db, tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    return fn(tx);
  });
}
