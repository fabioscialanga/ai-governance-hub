/**
 * Cultura e adesione (contratto cul-0.1.0): regole pure, senza database. Libreria delle domande, testi fissi, controllo
 * del file dei risultati aggregati (colonne, formule, conteggi, soglia di anonimato), calcolo delle percezioni.
 *
 * Nessuna di queste funzioni vede persone: il file contiene solo aree e conteggi; le righe che somigliano a risposte
 * individuali (aree ripetute, colonne con dati delle persone, aree sotto soglia) fanno rifiutare il file per intero.
 */
import { AppError } from '../errors.js';
import { CsvError, looksLikeFormula, normalizeColumn, parseCsv } from '../mvp3/common/csv.js';
import { isForbiddenColumn } from '../mvp3/common/imports.js';

export const MODULE = 'culture';
export const FEATURES = ['experiences', 'survey_import'] as const;
export const QUESTION_SET_VERSION = 'domande-1.0';
/** Limiti del file dei risultati (contratto §8.2). */
export const SURVEY_MAX_BYTES = 200 * 1024;
export const SURVEY_MAX_ROWS = 200;
/** Esperienze inviate al giorno per persona (K-09, «raffiche»). */
export const EXPERIENCES_PER_DAY = 3;
/** Termine del controllo, in giorni lavorativi. */
export const CHECK_DAYS = 5;
/** Conservazione: un'esperienza ritirata si cancella dopo 30 giorni; l'impronta dell'autore si svuota dopo 24 mesi. */
export const WITHDRAWN_KEEP_DAYS = 30;
export const AUTHOR_REF_KEEP_DAYS = 730;

export const OUTCOMES = ['success', 'failure', 'workaround'] as const;
export type Outcome = (typeof OUTCOMES)[number];
export const OUTCOME_LABEL: Record<Outcome, string> = { success: 'È andata bene', failure: 'È andata male', workaround: 'Ho trovato un modo' };

export const QUESTIONS: { code: string; text: string }[] = [
  { code: 'PER-01', text: 'Gli strumenti AI autorizzati mi aiutano nel lavoro' },
  { code: 'PER-02', text: 'So quali strumenti AI posso usare' },
  { code: 'PER-03', text: 'So che cosa non devo inserire negli strumenti AI' },
  { code: 'PER-04', text: 'Mi fido dei risultati quanto basta, e li controllo' },
  { code: 'PER-05', text: 'Se uno strumento sbaglia, so a chi dirlo' },
  { code: 'PER-06', text: 'Quando mi serve uno strumento nuovo, so come chiederlo' },
  { code: 'PER-07', text: 'Ho avuto il supporto che mi serviva per usarli' },
  { code: 'PER-08', text: 'Le regole sull’AI mi sembrano ragionevoli' },
];
export const SCALE = ['Per nulla', 'Poco', 'Abbastanza', 'Molto', 'Del tutto'] as const;
export const NA_LABEL = 'Non mi riguarda';

/** Colonne del file, nell'ordine del modello. */
export const TEMPLATE_COLUMNS: string[] = ['area', 'invitati', 'rispondenti', ...QUESTIONS.flatMap((q) => [1, 2, 3, 4, 5].map((n) => `${q.code}_${n}`).concat(`${q.code}_na`))];
const EXPECTED = new Map(TEMPLATE_COLUMNS.map((c) => [normalizeColumn(c), c]));

/* ------------------------------------------------------------------------------------------------ testi fissi */

export const TEXT = {
  formWarning: 'Non scrivere nomi di clienti o colleghi né dati riservati: prima della pubblicazione una persona controlla e, se serve, ti chiede di toglierli.',
  showNameNote: 'Se non la selezioni, nessuno vede chi l’ha scritta: nemmeno chi la controlla.',
  resultsNote: 'Le risposte sono anonime e arrivano già sommate per area. Le aree con meno di 5 persone non compaiono da sole.',
  whyExperiences: 'Chi usa gli strumenti ogni giorno sa cose che nessun corso insegna. Raccontare anche ciò che non ha funzionato evita che altri ripetano lo stesso errore.',
  whyCulture: 'Le regole funzionano se le persone le capiscono e le trovano ragionevoli. Guardare le aree, non le persone, permette di capire dove serve più sostegno senza giudicare nessuno.',
  retention: 'Puoi ritirare la tua esperienza quando vuoi. Dopo 24 mesi dalla pubblicazione resta pubblicata ma non è più collegata a te, e non si può più ritirare.',
  cannotCheck: 'Non puoi controllare questa esperienza.',
};

export function experienceNext(status: string, o: { authorVisible?: boolean; returnNote?: string | null } = {}): string {
  switch (status) {
    case 'submitted':
    case 'in_check':
      return `Entro ${CHECK_DAYS} giorni lavorativi una persona controlla che non ci siano dati personali o riservati. Poi la pubblichiamo ${o.authorVisible ? 'con il tuo nome, come hai scelto' : 'senza il tuo nome'}.`;
    case 'returned':
      return `Ti abbiamo restituito il racconto: ${o.returnNote ?? 'serve una correzione'}. Correggilo e rinvialo, oppure ritiralo.`;
    case 'published':
      return 'È pubblicata. Puoi ritirarla quando vuoi.';
    case 'withdrawn':
      return 'L’hai ritirata: non è più visibile.';
    default:
      return '';
  }
}

/* ---------------------------------------------------------------------------------- identificativi nei racconti */

/** IBAN (anche con spazi): due lettere, due cifre, poi 11–30 caratteri con almeno 10 cifre. Non coperto dallo shadow. */
export function containsIban(s: string): boolean {
  for (const m of s.matchAll(/\b[a-z]{2}\d{2}(?:[ ]?[a-z0-9]){11,30}\b/gi)) {
    if ((m[0].match(/\d/g)?.length ?? 0) >= 10) return true;
  }
  return false;
}
export function ibanField(fields: Record<string, unknown>): string | null {
  for (const [k, v] of Object.entries(fields)) if (typeof v === 'string' && containsIban(v)) return k;
  return null;
}

/* ------------------------------------------------------------------------------------- file dei risultati */

/** Colonne che porterebbero dati delle persone (K-04): oltre a quelle vietate di MVP 3. Su nome normalizzato. */
const PERSON_COLUMN: RegExp[] = [
  /(^|_)nome($|_)/, /cognom/, /^name$/, /(^|_)name($|_)/, /mail/, /matricol/, /^id$/, /(^|_)id$/, /^id_/, /codice/, /(^|_)eta($|_)/, /sesso/, /genere/, /gender/,
  /ruolo/, /mansion/, /qualifica/, /anzianit/, /seniority/, /(^|_)data($|_)/, /(^|_)date($|_)/, /(^|_)ora($|_)/, /orario/, /time/, /telefon/, /phone/, /cellular/,
  /^ip$/, /(^|_)ip($|_)/, /utente/, /(^|_)user/, /dipendent/, /employee/, /persona/, /indirizzo/, /address/, /responsabile/, /capo/, /manager/, /risposta_libera/, /comment/, /note/,
];
const forbiddenColumn = (name: string) => {
  const n = normalizeColumn(name);
  return isForbiddenColumn(name) || PERSON_COLUMN.some((re) => re.test(n));
};

export type ParsedArea = { area: string; invited: number; respondents: number; byQuestion: Record<string, { n: number[]; na: number }> };
export type ParsedSurvey = { areas: ParsedArea[]; ignoredColumns: string[] };

const fail = (code: string, message: string, details: Record<string, unknown> = {}) => new AppError(422, code, message, details);

/**
 * Legge e controlla il file (tutto prima di qualunque scrittura). Lancia 413/415/422 con il codice del contratto.
 * Non controlla la soglia né le aree del registro (le fa il servizio, che conosce `k` e il registro).
 */
export function parseSurveyFile(buf: Buffer): ParsedSurvey {
  if (buf.length > SURVEY_MAX_BYTES) throw new AppError(413, 'FILE_TOO_LARGE', `Il file è troppo grande: al massimo ${SURVEY_MAX_BYTES / 1024} KB. Non è stato salvato nulla.`, { maxBytes: SURVEY_MAX_BYTES });
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Il file deve essere un CSV in UTF-8. Non è stato salvato nulla.');
  }
  let csv;
  try {
    csv = parseCsv(text, SURVEY_MAX_ROWS);
  } catch (e) {
    if (e instanceof CsvError) {
      const tooMany = /troppe righe/.test(e.message);
      throw fail(tooMany ? 'TOO_MANY_ROWS' : 'INVALID_CSV', tooMany ? `Il file ha troppe righe: al massimo ${SURVEY_MAX_ROWS}. Non è stato salvato nulla.` : `Il file non è un CSV leggibile (${e.message}). Non è stato salvato nulla.`, tooMany ? { maxRows: SURVEY_MAX_ROWS } : {});
    }
    throw e;
  }
  if (csv.rows.length > SURVEY_MAX_ROWS) throw fail('TOO_MANY_ROWS', `Il file ha troppe righe: al massimo ${SURVEY_MAX_ROWS}. Non è stato salvato nulla.`, { maxRows: SURVEY_MAX_ROWS });
  const header = csv.header;
  // le celle dell'intestazione sono testo come le altre: una formula fa rifiutare il file
  if (header.some(looksLikeFormula)) throw fail('FORMULA_NOT_ALLOWED', 'Il file contiene celle che un foglio di calcolo eseguirebbe come formule: toglile e ricarica. Non è stato salvato nulla.');
  const forbidden = header.filter(forbiddenColumn);
  if (forbidden.length) {
    throw fail('FORBIDDEN_FIELDS', `Il file contiene colonne con dati delle persone (${forbidden.join(', ')}): servono solo aree e conteggi. Non è stato salvato nulla.`, { columns: forbidden });
  }
  const index = new Map<string, number>();
  const ignored: string[] = [];
  header.forEach((h, i) => {
    const n = normalizeColumn(h);
    if (EXPECTED.has(n) && !index.has(n)) index.set(n, i);
    else ignored.push(h);
  });
  const missing = [...EXPECTED.entries()].filter(([n]) => !index.has(n)).map(([, c]) => c);
  if (missing.length) throw fail('MISSING_COLUMNS', `Mancano delle colonne del modello (${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '…' : ''}). Usa il modello di file. Non è stato salvato nulla.`, { columns: missing });
  for (const r of csv.rows) {
    if (r.some(looksLikeFormula)) throw fail('FORMULA_NOT_ALLOWED', 'Il file contiene celle che un foglio di calcolo eseguirebbe come formule: toglile e ricarica. Non è stato salvato nulla.');
  }
  const col = (r: string[], c: string) => (r[index.get(normalizeColumn(c))!] ?? '').trim();
  const int = (r: string[], c: string, line: number) => {
    const v = col(r, c);
    if (!/^\d{1,7}$/.test(v)) throw fail('INVALID_VALUES', `Riga ${line}, colonna «${c}»: serve un numero intero (anche 0). Non è stato salvato nulla.`, { row: line, column: c });
    return Number(v);
  };
  const areas: ParsedArea[] = [];
  const seen = new Set<string>();
  csv.rows.forEach((r, i) => {
    const line = i + 2;
    const area = col(r, 'area');
    if (area.length < 2 || area.length > 120) throw fail('INVALID_VALUES', `Riga ${line}: scrivi il nome dell’area (da 2 a 120 caratteri). Non è stato salvato nulla.`, { row: line, column: 'area' });
    const key = area.toLocaleLowerCase('it');
    // K-03: un'area ripetuta somiglia a righe per persona
    if (seen.has(key)) throw fail('DUPLICATE_AREA', `L’area «${area}» compare più di una volta: ogni area va in una riga sola, già sommata. Non è stato salvato nulla.`, { areas: [area] });
    seen.add(key);
    const invited = int(r, 'invitati', line);
    const respondents = int(r, 'rispondenti', line);
    const byQuestion: ParsedArea['byQuestion'] = {};
    for (const q of QUESTIONS) byQuestion[q.code] = { n: [1, 2, 3, 4, 5].map((n) => int(r, `${q.code}_${n}`, line)), na: int(r, `${q.code}_na`, line) };
    areas.push({ area, invited, respondents, byQuestion });
  });
  if (!areas.length) throw fail('INVALID_VALUES', 'Il file non ha righe con le aree. Non è stato salvato nulla.');
  return { areas, ignoredColumns: ignored };
}

/** Totali coerenti: risposte ≤ invitati; per ogni domanda, le risposte (scala + «non mi riguarda») = rispondenti. */
export function inconsistentAreas(areas: ParsedArea[]): { area: string; reason: string }[] {
  const out: { area: string; reason: string }[] = [];
  for (const a of areas) {
    if (a.invited < 1 || a.respondents > a.invited) {
      out.push({ area: a.area, reason: 'più risposte che invitati' });
      continue;
    }
    const bad = QUESTIONS.find((q) => a.byQuestion[q.code].n.reduce((s, x) => s + x, 0) + a.byQuestion[q.code].na !== a.respondents);
    if (bad) out.push({ area: a.area, reason: `le risposte a ${bad.code} non sommano ai rispondenti` });
  }
  return out;
}

/** Messaggio della soglia (contratto §8.2): solo nomi e numeri delle aree già nel file di chi carica. */
export function thresholdMessage(below: ParsedArea[], k: number): string {
  const list = below.map((a) => `${a.area} (${a.respondents} ${a.respondents === 1 ? 'risposta' : 'risposte'})`).join(', ');
  return `${below.length === 1 ? 'L’area' : 'Le aree'} ${list} ${below.length === 1 ? 'è' : 'sono'} sotto la soglia di ${k}: uniscile a un’area più grande nello strumento del questionario e ricarica il file. Non è stato salvato nulla.`;
}

/** K-02: aree in cui le risposte cambiano di un numero tra 1 e k − 1 tra due versioni. */
export function revealingChanges(before: { area: string; respondents: number }[], after: { area: string; respondents: number }[], k: number): string[] {
  const names = new Set([...before.map((a) => a.area), ...after.map((a) => a.area)]);
  const out: string[] = [];
  for (const n of names) {
    const d = Math.abs((after.find((a) => a.area === n)?.respondents ?? 0) - (before.find((a) => a.area === n)?.respondents ?? 0));
    if (d >= 1 && d < k) out.push(n);
  }
  return out.sort((a, b) => a.localeCompare(b, 'it'));
}

/* ----------------------------------------------------------------------------------------- percezioni */

export type Counts = Record<string, { n: number[]; na: number }>;
/** Media 1–5 (esclusi «non mi riguarda») riportata su 0–100, arrotondata; null se non c'è nessuna risposta. */
export function perceptionOf(counts: Counts, codes: string[] = QUESTIONS.map((q) => q.code)): number | null {
  let sum = 0;
  let n = 0;
  for (const c of codes) {
    const q = counts[c];
    if (!q) continue;
    q.n.forEach((x, i) => {
      sum += x * (i + 1);
      n += x;
    });
  }
  return n ? Math.round(((sum / n - 1) / 4) * 100) : null;
}
export function sumCounts(list: Counts[]): Counts {
  const out: Counts = {};
  for (const q of QUESTIONS) out[q.code] = { n: [0, 0, 0, 0, 0], na: 0 };
  for (const c of list) {
    for (const q of QUESTIONS) {
      const x = c[q.code];
      if (!x) continue;
      x.n.forEach((v, i) => (out[q.code].n[i] += v));
      out[q.code].na += x.na;
    }
  }
  return out;
}
export const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

/** Semestre «AAAA-S1/S2» di un giorno, e il precedente. */
export const periodOf = (day: string) => `${day.slice(0, 4)}-S${Number(day.slice(5, 7)) <= 6 ? 1 : 2}`;
export function periodRange(period: string): { from: string; to: string } {
  const y = period.slice(0, 4);
  return period.endsWith('S1') ? { from: `${y}-01-01`, to: `${y}-06-30` } : { from: `${y}-07-01`, to: `${y}-12-31` };
}
export const periodLabel = (period: string) => `${period.endsWith('S1') ? 'primo' : 'secondo'} semestre ${period.slice(0, 4)}`;
