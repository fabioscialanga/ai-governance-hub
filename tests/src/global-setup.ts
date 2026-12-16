/**
 * Verifica preliminare: il backend deve essere raggiungibile. Se non lo è, la suite si
 * ferma subito con un messaggio chiaro invece di produrre decine di fallimenti.
 *
 * Giro 21: nessun indirizzo predefinito. L'indirizzo passa dalla stessa regola di `config.ts` (`resolveBaseUrl`):
 * senza `AGH_BASE_URL` errore chiaro; la porta 3000 (server di sviluppo dell'utente, database `agh`) è rifiutata
 * sempre, anche per le prove non distruttive.
 */
import { resolveBaseUrl } from './config-base.js';

export default async function setup(): Promise<void> {
  const base = resolveBaseUrl(process.env.AGH_BASE_URL);
  try {
    const res = await fetch(`${base}/me`, { signal: AbortSignal.timeout(5000) });
    // Qualunque risposta HTTP va bene (atteso 401 senza header): conta che il server risponda.
    console.log(`[setup] Backend raggiungibile su ${base} (GET /me senza header → ${res.status})`);
  } catch (err) {
    throw new Error(
      `[setup] Backend NON raggiungibile su ${base}: ${(err as Error).message}. ` +
        'Avviare l’istanza di prova (tests/scripts/sec-env.ps1, porta 3100) e impostare AGH_BASE_URL.',
    );
  }
}
