/**
 * audit-0.10.3: un solo glossario per i testi che il server restituisce (stesse 15 voci del frontend) e il controllo
 * usato dai test sui testi. I codici interni (AZ-, INC-, VER-, DP-, SCH-…) restano nei campi `code`: nei testi si usa il
 * nome dell'oggetto. Le sigle delle regole (SoD-…) restano in `details.rule`, mai nel messaggio.
 */

/** Glossario adottato (termine → spiegazione breve, per tooltip e documentazione). */
export const GLOSSARY: Record<string, string> = {
  'Impiego AI': 'Un uso concreto di un sistema di intelligenza artificiale nell’organizzazione (chi lo usa, per che cosa, con quali dati).',
  'Responsabile d’impiego': 'La persona che risponde di un impiego AI: lo conosce, ne cura i controlli e le prove.',
  CAIO: 'Chi governa l’uso dell’intelligenza artificiale nell’organizzazione.',
  Vertice: 'L’organo di vertice (consiglio, amministratore): decide quando nessun altro può e riceve le relazioni.',
  Acquisti: 'L’ufficio che sceglie e gestisce i fornitori.',
  Presidio: 'Un’area di lavoro che si può accendere o spegnere (incidenti, fornitori, sorveglianza umana…).',
  'Prova/documento': 'Il documento che mostra che un controllo funziona.',
  Controllo: 'Una cosa da fare o da avere in regola per un impiego AI.',
  Incidente: 'Un fatto che ha causato o poteva causare un danno con un impiego AI.',
  'Misura di contenimento': 'Ciò che si fa subito per limitare il danno di un incidente.',
  'Verifica indipendente': 'Un controllo fatto da persone che non hanno lavorato sull’impiego.',
  Rilievo: 'Un problema trovato da una verifica indipendente, da decidere e correggere.',
  'Parte in causa': 'Chi è coinvolto in un oggetto e per questo non decide su di esso.',
  'Secondo fattore': 'Il codice in più chiesto all’accesso (app di autenticazione).',
  'Uso non autorizzato': 'Un uso dell’intelligenza artificiale fuori dalle regole dell’organizzazione.',
};

/** Termini ritirati e la parola da usare. `sistema` solo quando indica un impiego («del sistema …»). */
export const RETIRED_TERMS: { re: RegExp; use: string }[] = [
  { re: /\bevidenz[ae]\b/i, use: 'prova o documento' },
  { re: /\bboard\b/i, use: 'vertice' },
  { re: /\bshadow ai\b/i, use: 'uso non autorizzato' },
  { re: /\baudit\b/i, use: 'verifica indipendente' },
  { re: /\bprocurement\b/i, use: 'Acquisti' },
  { re: /\bsystem owner\b/i, use: 'responsabile d’impiego' },
  { re: /\bil sistema [A-ZÀ-Ý«"]/, use: 'impiego (al posto di «sistema» seguito dal nome)' },
  { re: /\bSistema \d{3}\b/, use: 'nome breve dell’impiego (non un segnaposto)' },
];

/** Codici interni degli oggetti: stanno nei campi `code`, non nei testi. */
export const INTERNAL_CODE = /\b(?:AZ|INC|VER|DP|SCH|CTR|EV|PRO|FOR|CON|RIL)-\d{2,4}(?:-\d{1,4})*\b/;
/** Sigle delle regole di separazione dei compiti: in `details.rule`, non nel testo. */
export const RULE_CODE = /\bSoD-[A-Z]{2,5}-\d+\b/;

/** Campi che contengono testo per le persone (i controlli dei test li leggono). */
export const TEXT_FIELDS = new Set([
  'title', 'heading', 'sentence', 'summary', 'summaryTitle', 'context', 'label', 'note', 'message', 'statusLabel', 'statusText',
  'originLabel', 'stepLabel', 'whatHappensNext', 'consequenceIfIgnored', 'meanwhile', 'reason', 'need', 'kindLabel', 'actionLabel',
]);

/**
 * T-211: lista positiva dei campi GENERATI dal server (il controllo dei testi si applica solo a questi). `title` e
 * `note` sono generati solo negli oggetti del server (attività, avvisi, percorsi).
 * Titoli, note, messaggi, nomi e motivazioni scritti dalle persone e i riepiloghi del registro non si controllano né si
 * riscrivono: escono come sono memorizzati. I `title`/`note` generati (attività, avvisi, percorsi) li elencano i test per
 * percorso (test/texts.test.ts).
 */
export const GENERATED_TEXT_FIELDS = new Set([
  'heading', 'sentence', 'summaryTitle', 'context', 'label', 'statusLabel', 'statusText', 'originLabel', 'stepLabel',
  'whatHappensNext', 'consequenceIfIgnored', 'meanwhile', 'need', 'kindLabel', 'actionLabel', 'presentation', 'displayTitle',
]);
/** Dentro un testo generato le parti tra «…» sono nomi e titoli scritti dalle persone: il controllo le salta. */
export const withoutQuoted = (t: string) => t.replace(/«[^»]*»/g, '«…»');

/** Problemi di un testo (vuoto se va bene). */
export function textProblems(text: string): string[] {
  const out: string[] = [];
  if (INTERNAL_CODE.test(text)) out.push('codice interno nel testo');
  if (RULE_CODE.test(text)) out.push('sigla della regola nel testo');
  for (const t of RETIRED_TERMS) if (t.re.test(text)) out.push(`termine ritirato (${t.re.source}) → ${t.use}`);
  const m = /Tocca a te(?!:)/.exec(text);
  if (m) out.push('«Tocca a te» senza «:»');
  return out;
}

/** Toglie un codice interno all'inizio o dentro un titolo composto («Incidente INC-2026-001 · …» → «Incidente · …»). */
export function withoutCode(text: string): string {
  const code = `\\(?(?:punto decisionale\\s+)?${INTERNAL_CODE.source}\\)?`;
  return text
    // « · CODICE» come segmento: via insieme al separatore, le altre « · » restano intatte
    .replace(new RegExp(`\\s*·\\s*${code}(?=\\s*(?:·|$))`, 'g'), '')
    .replace(new RegExp(`^\\s*${code}\\s*·\\s*`, 'g'), '')
    .replace(new RegExp(`\\s*${code}`, 'g'), '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;])/g, '$1')
    .replace(/^[·:\s]+/, '')
    .replace(/[\s·:]+$/, '')
    .trim();
}

/* ---------------------------------------------------------------- testi pronti all'uscita */

/** Sostituzioni dei termini ritirati (in ordine: prima le forme con articolo). */
const REPLACEMENTS: [RegExp, string][] = [
  [/\bReport al board\b/g, 'Relazione al vertice'],
  [/\breport al board\b/g, 'relazione al vertice'],
  [/\bReport trimestrale\b/g, 'Relazione trimestrale'],
  [/\bBoard\b/g, 'Vertice'],
  [/\bboard\b/g, 'vertice'],
  [/\bUsi non autorizzati \(Shadow AI\)/g, 'Usi non autorizzati'],
  [/\bShadow AI\b/g, 'Usi non autorizzati'],
  [/\b([Ee])d evidenz([ae])\b/g, '$1 prov$2'],
  [/\bEvidenze\b/g, 'Prove'],
  [/\bevidenze\b/g, 'prove'],
  [/\bEvidenza\b/g, 'Prova'],
  [/\bevidenza\b/g, 'prova'],
  [/\bprocurement\b/gi, 'Acquisti'],
  [/\bsystem owner\b/gi, 'responsabile d’impiego'],
];

/** «l’evidenza» → «la prova», «dell’evidenza» → «della prova», «all’evidenza» → «alla prova» … */
function articles(t: string): string {
  return t.replace(/\b(l|L|dell|Dell|all|All|sull|Sull|nell|Nell|dall|Dall)[’']evidenza\b/g, (_m, a: string) => {
    const base = a.toLowerCase() === 'l' ? 'la' : `${a.slice(0, -1)}la`;
    return a[0] === a[0].toUpperCase() ? base.charAt(0).toUpperCase() + base.slice(1) : base;
  }).replace(/\b(l|L|dell|Dell|all|All|sull|Sull|nell|Nell|dall|Dall)[’']evidenze\b/g, (_m, a: string) => {
    const base = a.toLowerCase() === 'l' ? 'le' : `${a.slice(0, -1)}le`;
    return a[0] === a[0].toUpperCase() ? base.charAt(0).toUpperCase() + base.slice(1) : base;
  }).replace(/\b([Uu])n[’']evidenza\b/g, '$1na prova');
}

/**
 * Un testo del server pronto per le persone: niente codici interni (restituiti a parte), niente sigle delle regole,
 * termini del glossario, «Tocca a te:» con i due punti.
 */
export function presentText(text: string): { text: string; code: string | null } {
  let t = text;
  const code = INTERNAL_CODE.exec(t)?.[0] ?? null;
  if (code) t = withoutCode(t);
  t = t.replace(/\s*\(?\b(?:regola\s+)?SoD-[A-Z]{2,5}-\d+\)?/g, '').replace(/\s+([.,;:])/g, '$1');
  t = articles(t);
  for (const [re, rep] of REPLACEMENTS) t = t.replace(re, rep);
  t = t.replace(/Tocca a te(?!:)\s+/g, 'Tocca a te: ');
  t = t.replace(/\bil sistema ([A-ZÀ-Ý«"])/g, 'l’impiego $1');
  return { text: t || text, code };
}

/**
 * T-211: viste dei registri. Le voci escono identiche a quanto memorizzato e firmato dalla catena (nessuna elisione,
 * nessun glossario): accanto al testo memorizzato c'è al più una frase di presentazione calcolata dal tipo di evento.
 */
export const REGISTER_ROUTE = /^\/api\/v1\/(?:audit-trail|audit-chain|systems\/[^/]+\/audit-trail|vendors\/[^/]+\/history)(?:[/?]|$)/;
