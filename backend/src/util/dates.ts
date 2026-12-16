/** Utilità per date di calendario 'YYYY-MM-DD'. */

let referenceOverride: string | null = null;

/** Imposta la data di riferimento (REFERENCE_DATE) per calcoli di scadenza e score. */
export function setReferenceDate(d: string | null): void {
  referenceOverride = d;
}

export function today(): string {
  return referenceOverride ?? new Date().toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function addMonths(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  const target = d.getUTCMonth() + n;
  d.setUTCDate(1);
  d.setUTCMonth(target);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(Number(day.slice(8, 10)), last));
  return d.toISOString().slice(0, 10);
}

export function toDay(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  return v.toISOString().slice(0, 10);
}

const fmt = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
/** "28 ott 2024" — usato solo nei testi di dettaglio generati dal server. */
export function itDate(v: Date | string | null | undefined): string {
  const d = toDay(v);
  if (!d) return '';
  return fmt.format(new Date(`${d}T00:00:00Z`)).replace('.', '');
}

/*
 * Elisione dell'articolo davanti alle date (difetto dei testi segnalato con T-180): «entro il 11 dicembre» →
 * «entro l’11 dicembre», «dal 8 marzo» → «dall’8 marzo», «al 1 gennaio» → «all’1 gennaio». Vale per i giorni che si
 * leggono con una vocale iniziale (1, 8, 11) seguiti da un mese (esteso o abbreviato) o da una data numerica «8/3».
 */
const MONTHS = 'gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre|gen|feb|mar|apr|mag|giu|lug|ago|set|ott|nov|dic';
const ELIDE_RE = new RegExp(`\\b(il|del|al|dal|nel|sul|Il|Del|Al|Dal|Nel|Sul) (1|8|11)(?=(?: (?:${MONTHS})\\b)|/\\d)`, 'g');
const ELIDED: Record<string, string> = { il: 'l’', del: 'dell’', al: 'all’', dal: 'dall’', nel: 'nell’', sul: 'sull’', Il: 'L’', Del: 'Dell’', Al: 'All’', Dal: 'Dall’', Nel: 'Nell’', Sul: 'Sull’' };

export function elideDateArticles(s: string): string {
  if (!s || !/ (1|8|11)[ /]/.test(s)) return s;
  return s.replace(ELIDE_RE, (_m, art: string, day: string) => `${ELIDED[art]}${day}`);
}

/**
 * T-211: l'elisione si applica in uscita solo alle frasi che il server calcola a ogni richiesta (lista positiva dei
 * campi). I testi memorizzati (titoli, note, messaggi, riepiloghi del registro, notifiche) e il testo libero delle
 * persone escono identici: le frasi memorizzate generate dal server sono già elise alla fonte (registro, notifiche).
 */
export const COMPUTED_TEXT_KEYS = new Set([
  'sentence', 'heading', 'whatHappensNext', 'consequenceIfIgnored', 'meanwhile', 'statusText', 'stepLabel', 'need',
  'afterLapse', 'protect', 'superseded', 'explanation', 'presentation', 'displayTitle', 'dueText', 'hint', 'warningText',
]);
export function elideDeep<T>(v: T, depth = 0, key = ''): T {
  if (depth > 12 || v === null || v === undefined) return v;
  if (typeof v === 'string') return (COMPUTED_TEXT_KEYS.has(key) ? elideDateArticles(v) : v) as unknown as T;
  if (Array.isArray(v)) {
    let changed = false;
    const out = v.map((x) => {
      const y = elideDeep(x, depth + 1, typeof x === 'string' ? key : '');
      if (y !== x) changed = true;
      return y;
    });
    return (changed ? out : v) as unknown as T;
  }
  if (typeof v === 'object' && (v as object).constructor === Object) {
    let out: Record<string, unknown> | null = null;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const y = elideDeep(x, depth + 1, k);
      if (y !== x) {
        out ??= { ...(v as Record<string, unknown>) };
        out[k] = y;
      }
    }
    return (out ?? v) as T;
  }
  return v;
}

export function iso(v: Date | null | undefined): string | null {
  return v ? v.toISOString() : null;
}

/**
 * Istante «adesso» coerente con la data di riferimento (REFERENCE_DATE): il giorno è quello di riferimento, l'ora
 * quella reale. Senza data di riferimento è l'orologio reale. Serve alle scadenze calcolate su timestamp (sessioni del
 * Wizard), così che si possano provare con la data simulata come il resto del backend.
 */
export function referenceNow(): Date {
  const real = new Date();
  return referenceOverride ? new Date(`${referenceOverride}T${real.toISOString().slice(11)}`) : real;
}
