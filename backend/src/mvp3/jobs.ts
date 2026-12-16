/**
 * Lavori periodici di MVP 3, eseguiti dall'orologio delle scadenze di MVP 2 (`src/jobs/deadlines.ts`, due righe
 * `// MVP3`), nella transazione del tenant e sotto il suo lock consultivo. Idempotenti.
 *  - indipendenza persa → qualificazione «in riesame» con evento e attività (una volta sola).
 */
import type { Tx } from '../db/client.js';
import { applyIndependenceLoss } from './people/independence.js';

export async function runMvp3Jobs(tx: Tx, tenantId: string): Promise<number> {
  return applyIndependenceLoss(tx, tenantId);
}
