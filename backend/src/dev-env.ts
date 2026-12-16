/**
 * Avvio per lo SVILUPPO LOCALE (T-160): `tsx src/dev-env.ts <script> [argomenti]`.
 *
 * Il server è sicuro per impostazione predefinita: senza NODE_ENV si comporta da produzione (modalità dimostrativa
 * spenta, cookie Secure, chiave MFA obbligatoria) e i seed si rifiutano di partire. Gli script npm di sviluppo
 * (`npm run dev`, `npm run start:dev`, `npm run db:seed`, …) passano da qui: dopo aver letto `backend/.env`, se
 * NODE_ENV non è impostata in nessun modo la dichiarano `development`. Un valore già presente (nella shell o in
 * `.env`) non viene mai cambiato. `npm start` NON passa da qui: in produzione non c'è un ripiego verso lo sviluppo.
 */
import 'dotenv/config';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

if (!process.env.NODE_ENV?.trim()) process.env.NODE_ENV = 'development';

const target = process.argv[2];
if (!target) {
  console.error('Uso: tsx src/dev-env.ts <script> [argomenti]');
  process.exit(1);
}
const resolved = path.resolve(target);
// lo script avviato si vede come principale (process.argv[1]), con i propri argomenti
process.argv.splice(1, 2, resolved);
await import(pathToFileURL(resolved).href);
