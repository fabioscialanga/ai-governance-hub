/**
 * Aiuto unico per le sonde manuali (giro 21, dopo l'incidente del giro 20: sonde partite verso la porta 3000).
 * L'indirizzo viene SOLO da `config.ts` (`AGH_BASE_URL`, stessa regola della suite); prima di tutto lo stampa e si ferma
 * se non è esattamente l'istanza di prova 127.0.0.1:3100. Ogni sonda importa `api`/`raw` da qui, mai da altrove.
 */
import { config } from './config.js';

const u = new URL(config.baseUrl);
console.log(`[sonda] destinazione: ${config.baseUrl}`);
if (u.hostname !== '127.0.0.1' || u.port !== '3100') {
  throw new Error(`[sonda] destinazione rifiutata (${u.host}): le sonde girano solo contro 127.0.0.1:3100`);
}
export { api } from './http.js';
export { raw, adminSession, freshCode, sessionCookieOf, sessionOf, totp, ID, EMAIL, DEMO_PASSWORD } from './v19.js';
export { U } from './v10.js';
export const TARGET = config.baseUrl;
