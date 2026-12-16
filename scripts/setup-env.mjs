#!/usr/bin/env node
/**
 * Crea il file .env dell'installazione con Docker (docker-compose.yml nella radice) con chiavi CASUALI.
 * Solo libreria standard di Node: funziona uguale su Windows, macOS e Linux.
 *
 *   node scripts/setup-env.mjs
 *   node scripts/setup-env.mjs --porta 8481
 *   node scripts/setup-env.mjs --indirizzo https://governance.esempio.example
 *   node scripts/setup-env.mjs --file percorso/.env          (predefinito: .env nella radice del progetto)
 *
 * Non sovrascrive MAI un file esistente (lo apre con il flag «wx»: se c'è, si ferma). Non stampa i valori generati.
 * Su macOS e Linux il file nasce leggibile solo dal proprietario (0600).
 */
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Indirizzo pubblico: http solo per la stessa macchina, altrimenti https; niente percorso, niente credenziali. */
export function checkPublicUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`Indirizzo non valido: «${raw}» (esempio: https://governance.esempio.example)`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('L’indirizzo deve iniziare con https:// (o http:// per localhost)');
  if (u.protocol === 'http:' && !LOOPBACK.has(u.hostname)) throw new Error('Per un indirizzo diverso da localhost serve https:// (il server lo esige in produzione)');
  if (u.username || u.password) throw new Error('Niente credenziali nell’indirizzo');
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash || raw.endsWith('/')) throw new Error('Solo schema://host[:porta], senza percorso né «/» finale');
  return u.origin;
}

/** Un segreto casuale di `bytes` byte in esadecimale (sicuro dentro un URL del database e in YAML). */
export const secret = (bytes = 32) => randomBytes(bytes).toString('hex');

export function envText({ publicUrl, port }) {
  return `# Creato da scripts/setup-env.mjs il ${new Date().toISOString()}. Contiene SEGRETI: non condividerlo, non pubblicarlo.
# Conservane una copia sicura: senza AUTH_MFA_ENCRYPTION_KEY i secondi fattori salvati non si leggono più.
AGH_PUBLIC_URL=${publicUrl}
AGH_WEB_PORT=${port}
AGH_WEB_BIND=127.0.0.1
AGH_SUBNET=10.213.77.0/24
AGH_WEB_IP=10.213.77.10
AGH_DB_OWNER_PASSWORD=${secret(32)}
AGH_DB_APP_PASSWORD=${secret(32)}
AUTH_MFA_ENCRYPTION_KEY=${secret(32)}
# Cifra i segreti salvati dall'area amministrativa (chiave dell'assistente del Wizard, password della posta in uscita).
OUTBOUND_ENCRYPTION_KEY=${secret(32)}
# Facoltativo: assistente del Wizard (a pagamento). Meglio inserire la chiave dall'area amministrativa della piattaforma
# (Amministrazione › Assistente del Wizard); qui resta possibile come riserva. Senza chiave il Wizard funziona in forma guidata.
# ANTHROPIC_API_KEY=
`;
}

function main() {
  const { values } = parseArgs({
    options: {
      porta: { type: 'string' },
      port: { type: 'string' },
      indirizzo: { type: 'string' },
      url: { type: 'string' },
      file: { type: 'string' },
      aiuto: { type: 'boolean' },
      help: { type: 'boolean' },
    },
    strict: true,
  });
  if (values.aiuto || values.help) {
    process.stdout.write('Uso: node scripts/setup-env.mjs [--porta 8480] [--indirizzo https://host] [--file percorso/.env]\n');
    return;
  }
  const portRaw = values.porta ?? values.port ?? '8480';
  if (!/^\d{2,5}$/.test(portRaw) || Number(portRaw) < 1024 || Number(portRaw) > 65535) throw new Error('Porta: un numero tra 1024 e 65535');
  const port = Number(portRaw);
  const publicUrl = checkPublicUrl(values.indirizzo ?? values.url ?? `http://localhost:${port}`);
  const file = path.resolve(values.file ?? path.join(root, '.env'));
  try {
    // «wx»: crea il file solo se non esiste (nessuna sovrascrittura, nemmeno in caso di due esecuzioni insieme)
    writeFileSync(file, envText({ publicUrl, port }), { flag: 'wx', mode: 0o600, encoding: 'utf8' });
  } catch (e) {
    if (e && e.code === 'EEXIST') {
      throw new Error(`Il file ${file} esiste già: non lo sovrascrivo. Se vuoi davvero ricominciare, spostalo o rinominalo tu (attenzione: le password del database già creato sono lì dentro).`);
    }
    throw e;
  }
  process.stdout.write(
    `Creato ${file}\n` +
      `  indirizzo dell'applicazione: ${publicUrl}\n` +
      '  generate a caso: AGH_DB_OWNER_PASSWORD, AGH_DB_APP_PASSWORD, AUTH_MFA_ENCRYPTION_KEY, OUTBOUND_ENCRYPTION_KEY (non stampate)\n' +
      'Adesso: docker compose up -d --build\n',
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    process.stderr.write(`Errore: ${e.message}\n`);
    process.exit(1);
  }
}
