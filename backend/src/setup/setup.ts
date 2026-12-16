/**
 * Comando di PRIMO AVVIO (docs/installazione.md):
 *
 *   npm run setup
 *   npm run setup -- --organizzazione "Esempio S.p.A." --nome "Nome Cognome" --email persona@esempio.example
 *   npm run setup -- … --vertice-nome "Altro Nome" --vertice-email vertice@esempio.example   (opzione esplicita: primo membro del vertice)
 *   npm run setup -- --dimostrativo                    (solo sviluppo: AZZERA il database e carica i dati inventati)
 *
 * Chi installa è l'AMMINISTRATORE DEL SISTEMA (nell'applicazione il ruolo si chiama «Amministratore degli accessi»,
 * `access_admin`). Senza parametri il comando chiede SOLO: nome dell'organizzazione, nome e cognome, e-mail, e una stima
 * degli impieghi di AI attesi (Invio = DEFAULT_EXPECTED_SYSTEMS). Nessuna domanda su vertice, CAIO o altri ruoli: si
 * creano dopo, dall'applicazione. Servono un terminale interattivo e DATABASE_ADMIN_URL con le credenziali del
 * PROPRIETARIO dello schema: con quelle dell'applicazione si rifiuta, come auth:create-admin.
 * I collegamenti d'invito si stampano UNA SOLA VOLTA su questo terminale: mai in un file di log, solo l'impronta nel
 * database. Rieseguire il comando è sicuro: se l'organizzazione esiste con un amministratore lo dice e non tocca nulla.
 * Le opzioni hanno anche il nome inglese (--org, --name, --email, --expected-systems, --modules, --board-name,
 * --board-email, --demo, --confirm-reset, --yes, --help).
 */
import 'dotenv/config';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  DEFAULT_EXPECTED_SYSTEMS,
  DEFAULT_SETUP_MODULES,
  inspectDatabase,
  resetNeedsConfirmation,
  resetPhrase,
  runDemo,
  runSetup,
  SETUP_MODULES,
  validateInput,
  type SetupInput,
  type SetupResult,
} from './organization.js';

/** Opzioni in italiano con il sinonimo inglese (stesso significato). */
const OPTIONS = {
  organizzazione: { type: 'string' },
  org: { type: 'string' },
  nome: { type: 'string' },
  name: { type: 'string' },
  email: { type: 'string' },
  'impieghi-attesi': { type: 'string' },
  'expected-systems': { type: 'string' },
  presidi: { type: 'string' },
  modules: { type: 'string' },
  'vertice-nome': { type: 'string' },
  'board-name': { type: 'string' },
  'vertice-email': { type: 'string' },
  'board-email': { type: 'string' },
  dimostrativo: { type: 'boolean' },
  demo: { type: 'boolean' },
  'conferma-azzeramento': { type: 'string' },
  'confirm-reset': { type: 'string' },
  'non-interattivo': { type: 'boolean' },
  yes: { type: 'boolean' },
  aiuto: { type: 'boolean' },
  help: { type: 'boolean' },
} as const;

export type SetupArgs = {
  organization?: string;
  name?: string;
  email?: string;
  expectedSystems?: string;
  modules?: string;
  boardName?: string;
  boardEmail?: string;
  demo: boolean;
  confirmReset?: string;
  nonInteractive: boolean;
  help: boolean;
};

export function parseSetupArgs(argv: string[]): SetupArgs {
  const { values: v } = parseArgs({ args: argv, options: OPTIONS, strict: true, allowPositionals: false });
  return {
    organization: v.organizzazione ?? v.org,
    name: v.nome ?? v.name,
    email: v.email,
    expectedSystems: v['impieghi-attesi'] ?? v['expected-systems'],
    modules: v.presidi ?? v.modules,
    boardName: v['vertice-nome'] ?? v['board-name'],
    boardEmail: v['vertice-email'] ?? v['board-email'],
    demo: !!(v.dimostrativo || v.demo),
    confirmReset: v['conferma-azzeramento'] ?? v['confirm-reset'],
    nonInteractive: !!(v['non-interattivo'] || v.yes),
    help: !!(v.aiuto || v.help),
  };
}

/** «wizard,navigator» → elenco; «nessuno»/«none» → nessun presidio; vuoto → predefiniti. */
export function parseModules(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === '') return [...DEFAULT_SETUP_MODULES];
  if (['nessuno', 'none'].includes(raw.trim().toLowerCase())) return [];
  return raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export function parseExpected(raw: string | undefined): number {
  const v = (raw ?? '').trim();
  return /^\d{1,7}$/.test(v) ? Number(v) : Number.NaN;
}

const HELP = `Primo avvio di AI Governance Hub: crea un'organizzazione nuova e vuota e il suo amministratore del sistema
(nell'applicazione il ruolo si chiama «Amministratore degli accessi»: gestisce persone e accessi, non prende decisioni
di governo). CAIO e altri ruoli si creano dopo, dall'applicazione.

Uso:
  npm run setup                               domande una alla volta (organizzazione, nome, e-mail, stima)
  npm run setup -- [opzioni]

Opzioni:
  --organizzazione "<nome>"   (--org)               nome dell'organizzazione
  --nome "<Nome Cognome>"     (--name)              l'amministratore del sistema
  --email <indirizzo>                               e-mail dell'amministratore del sistema
  --impieghi-attesi <numero>  (--expected-systems)  stima degli impieghi di AI (predefinito: ${DEFAULT_EXPECTED_SYSTEMS})
  --presidi <a,b>             (--modules)           presidi da accendere subito (predefinito: ${DEFAULT_SETUP_MODULES.join(',')}; «nessuno» per nessuno)
                                                    ammessi: ${SETUP_MODULES.join(', ')}
  --vertice-nome / --vertice-email  (--board-name / --board-email)
                                                    facoltativo, solo da qui: crea dalla console anche il primo membro
                                                    del vertice (non amministra gli accessi; il collegamento va consegnato
                                                    di persona; non vale come seconda persona per l'amministratore creato ora)
  --dimostrativo              (--demo)              solo sviluppo: AZZERA il database e carica i dati inventati
  --conferma-azzeramento "AZZERA <database>"        conferma scritta per --dimostrativo su un database con dati
  --non-interattivo           (--yes)               nessuna domanda: i dati mancanti sono un errore
  --aiuto                     (--help)

Serve DATABASE_ADMIN_URL con le credenziali del proprietario dello schema. I collegamenti d'invito compaiono una sola
volta qui sotto: copiali e consegnali di persona.
`;

export type Ask = (question: string) => Promise<string>;

/** Chiede finché la risposta supera il controllo (al più 5 volte). */
async function askValid<T>(ask: Ask, question: string, check: (v: string) => T): Promise<T> {
  for (let n = 0; ; n++) {
    const answer = await ask(question);
    try {
      return check(answer);
    } catch (e) {
      if (n >= 4) throw e;
      process.stdout.write(`  ${(e as Error).message}\n`);
    }
  }
}

/**
 * Raccoglie i dati: dalle opzioni, oppure con le domande (solo organizzazione, nome, e-mail, stima degli impieghi).
 * Presidi e membro del vertice arrivano SOLO dalle opzioni: nessuna domanda su altri ruoli.
 */
export async function collectInput(a: SetupArgs, ask: Ask | null): Promise<SetupInput> {
  const missing: string[] = [];
  const need = async <T>(value: string | undefined, flag: string, question: string, check: (v: string) => T): Promise<T | undefined> => {
    if (value !== undefined) return check(value);
    if (!ask) {
      missing.push(flag);
      return undefined;
    }
    return askValid(ask, question, check);
  };
  const id = (v: string) => v;
  // ogni risposta è controllata subito con le stesse regole di validateInput
  const probe = { organization: 'xx', adminName: 'xx', adminEmail: 'probe@esempio.example', expectedSystems: 1, modules: [] as string[] };
  const organization = await need(a.organization, '--organizzazione', 'Nome dell’organizzazione: ', (v) => (validateInput({ ...probe, organization: v }), v));
  const name = await need(
    a.name,
    '--nome',
    'Il tuo nome e cognome (sarai l’amministratore del sistema; nell’applicazione il ruolo si chiama «Amministratore degli accessi»: gestisce persone e accessi, non prende decisioni di governo): ',
    (v) => (validateInput({ ...probe, adminName: v }), v),
  );
  const email = await need(a.email, '--email', 'La tua e-mail (serve per entrare): ', (v) => (validateInput({ ...probe, adminEmail: v }), v));
  // la stima è obbligatoria per il database ma ha un valore predefinito: senza terminale non è un dato mancante
  const checkExpected = (v: string) => {
    const n = parseExpected(v);
    validateInput({ ...probe, expectedSystems: n });
    return n;
  };
  let expected = DEFAULT_EXPECTED_SYSTEMS;
  let expectedIsDefault = true;
  if (a.expectedSystems !== undefined) {
    expected = checkExpected(a.expectedSystems);
    expectedIsDefault = false;
  } else if (ask) {
    const answer = await askValid(
      ask,
      `Quanti impieghi di AI pensi che usi l’organizzazione? Una stima va bene, serve solo a misurare quanto del registro è completo [Invio = ${DEFAULT_EXPECTED_SYSTEMS}]: `,
      (v) => (v.trim() === '' ? null : checkExpected(v)),
    );
    if (answer !== null) {
      expected = answer;
      expectedIsDefault = false;
    }
  }
  const modules = parseModules(a.modules);
  // membro del vertice: solo come opzione esplicita, mai proposto nelle domande
  let board: SetupInput['board'] = null;
  if (a.boardName !== undefined || a.boardEmail !== undefined) {
    const bn = await need(a.boardName, '--vertice-nome', 'Nome e cognome del membro del vertice: ', id);
    const be = await need(a.boardEmail, '--vertice-email', 'E-mail del membro del vertice: ', id);
    if (bn !== undefined && be !== undefined) board = { name: bn, email: be };
  }
  if (missing.length) throw new Error(`Mancano: ${missing.join(', ')} (senza terminale interattivo vanno passati come opzioni; --aiuto per l’elenco)`);
  return validateInput({ organization: organization!, adminName: name!, adminEmail: email!, expectedSystems: expected, expectedIsDefault, modules, board });
}

function linkBlock(title: string, l: NonNullable<SetupResult['admin']>): string {
  return (
    `\n${title}: ${l.userName}\n` +
    `Collegamento d'invito (mostrato una sola volta, scade ${new Date(l.expiresAt).toISOString()}):\n${l.link}\n` +
    (l.originWarning ? `Attenzione: ${l.originWarning}\n` : '')
  );
}

export function resultText(r: SetupResult): string {
  if (r.status === 'exists') {
    return (
      `L'organizzazione «${r.tenantName}» esiste già e ha un amministratore del sistema: non ho cambiato nulla.\n` +
      `Se l'amministratore è chiuso fuori: npm run auth:create-admin -- --tenant ${r.tenantId} --email <e-mail> [--reset-mfa]\n`
    );
  }
  let out = r.migrated ? 'Migrazioni applicate al database vuoto.\n' : '';
  out +=
    r.status === 'created'
      ? `Organizzazione «${r.tenantName}» creata con il catalogo dei requisiti e i percorsi di lavoro.${r.modules.length ? ` Presidi accesi: ${r.modules.join(', ')}.` : ''}\n`
      : `L'organizzazione «${r.tenantName}» esisteva già senza amministratore: completato il primo accesso.\n`;
  if (r.admin) {
    out += linkBlock('Amministratore del sistema (nell’applicazione: «Amministratore degli accessi», gestisce persone e accessi, non decide sulla governance)', r.admin);
  }
  if (r.board) {
    // giro 30 (R28-5): i due collegamenti escono sullo stesso terminale: chi installa consegna quello del vertice e non lo usa
    out += linkBlock('Membro del vertice (creato dalla console; NON amministra gli accessi)', r.board);
    out +=
      'ATTENZIONE: questo collegamento è del membro del vertice: consegnaglielo di persona e non usarlo tu.\n' +
      'Poiché i due collegamenti sono usciti insieme su questo terminale, con la doppia conferma accesa il membro del\n' +
      'vertice NON vale come seconda persona per le richieste dell’amministratore creato ora (12 mesi), né l’inverso.\n';
  }
  out +=
    '\nE adesso, in ordine:\n' +
    '  1. Apri il collegamento nel browser.\n' +
    '  2. Scegli la password e attiva il secondo fattore (app di autenticazione sul telefono); conserva i codici di recupero.\n' +
    '  3. In «Utenti e accessi» crea le altre persone, CAIO compreso: ruoli e accessi valgono subito.\n' +
    (r.board ? '     Il membro del vertice entra con il suo collegamento.\n' : '') +
    '\nDoppia conferma (facoltativa): quando l’organizzazione ha almeno due persone fidate, puoi accendere in\n' +
    '«Utenti e accessi» il «governo rigoroso degli accessi». Da quel momento nomine ai ruoli di governo,\n' +
    'amministrazione e credenziali di chi governa vogliono la conferma di una seconda persona. Si accende in un clic;\n' +
    'per spegnerlo serve di nuovo una seconda persona.\n' +
    'Guida completa: docs/installazione.md, sezione «E adesso?».\n';
  return out;
}

async function main(): Promise<void> {
  const a = parseSetupArgs(process.argv.slice(2));
  if (a.help) {
    process.stdout.write(HELP);
    return;
  }
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) throw new Error('DATABASE_ADMIN_URL non impostata: serve l’indirizzo del database con le credenziali del proprietario dello schema');
  const interactive = !a.nonInteractive && !!process.stdin.isTTY;
  const rl = interactive ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;
  const ask: Ask | null = rl ? (q) => rl.question(q) : null;
  try {
    if (a.demo) {
      const storageDir = path.resolve(process.env.STORAGE_DIR ?? './storage');
      const state = await inspectDatabase(url);
      let confirmation = a.confirmReset;
      if (confirmation === undefined && ask && resetNeedsConfirmation(state, storageDir)) {
        process.stdout.write(
          `ATTENZIONE: il database «${state.dbName}» contiene dati (o ci sono file in ${storageDir}). I dati dimostrativi CANCELLANO tutto.\n`,
        );
        confirmation = await ask(`Per procedere scrivi esattamente «${resetPhrase(state.dbName)}» (altro per annullare): `);
      }
      const log = await runDemo(url, storageDir, confirmation);
      log.forEach((l) => process.stdout.write(`${l}\n`));
      process.stdout.write(
        'Dati dimostrativi caricati (organizzazioni inventate Alfa S.p.A. e Beta S.r.l., password comune Accesso-Demo-2026). Mai su un server raggiungibile da altri.\n',
      );
      return;
    }
    if (ask) {
      process.stdout.write(
        'Primo avvio di AI Governance Hub: crea l’organizzazione e il suo amministratore del sistema, cioè tu.\n' +
          'CAIO e altri ruoli li crei dopo, dall’applicazione. Quattro domande (Ctrl+C per annullare).\n\n',
      );
    }
    const input = await collectInput(a, ask);
    if (ask) {
      process.stdout.write(
        `\nRiepilogo:\n  organizzazione: ${input.organization}\n  amministratore del sistema: ${input.adminName} <${input.adminEmail}>\n` +
          `  impieghi di AI attesi: ${input.expectedSystems}${input.expectedIsDefault ? ' (valore predefinito, solo una stima)' : ''}\n` +
          `  presidi accesi subito: ${input.modules.join(', ') || 'nessuno'}\n` +
          (input.board ? `  membro del vertice: ${input.board.name} <${input.board.email}>\n` : ''),
      );
      const ok = (await ask('Procedo? [S/n] ')).trim().toLowerCase();
      if (ok && !['s', 'si', 'sì', 'y', 'yes'].includes(ok)) {
        process.stdout.write('Annullato: nessuna modifica.\n');
        return;
      }
    }
    rl?.close();
    const r = await runSetup(url, input);
    // unica uscita dei collegamenti: questo terminale (mai un file di log)
    process.stdout.write(resultText(r));
  } finally {
    rl?.close();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    console.error(`Errore: ${(e as Error).message}`);
    process.exit(1);
  });
}
