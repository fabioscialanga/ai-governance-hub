/**
 * Data di riferimento dei test (come `REFERENCE_DATE` del backend): i test e i dati finti non leggono l'orologio vero.
 * - Predefinita: 10 dicembre 2026, ore 10 a Roma (`DEMO_REFERENCE_DATE`).
 * - `AGH_TEST_DATE=2027-01-03` sposta la data di riferimento (i dati finti hanno date fisse: oltre le loro scadenze
 *   alcuni casi cambiano stato, ed è atteso).
 * - `AGH_MACHINE_DATE=2027-06-15` simula invece l'orologio della macchina spostato: con la data di riferimento fissa
 *   la suite deve restare identica (prova che nulla dipende dal calendario vero).
 */
import { DEMO_REFERENCE_DATE, installReferenceClock } from '../lib/referenceClock';

const env = typeof process !== 'undefined' ? process.env : {};
if (env.AGH_MACHINE_DATE?.trim()) installReferenceClock(env.AGH_MACHINE_DATE.trim());
export const TEST_REFERENCE_DATE = installReferenceClock(env.AGH_TEST_DATE?.trim() || DEMO_REFERENCE_DATE);
