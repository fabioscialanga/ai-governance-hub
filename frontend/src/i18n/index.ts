/**
 * Traduzione dell'interfaccia: italiano (predefinito) e inglese. Nessuna dipendenza esterna.
 *
 * Come funziona, in breve:
 * - Il testo italiano È la chiave: `t('Le mie attività')`. In italiano si mostra così com'è; in inglese si cerca nel
 *   catalogo `src/i18n/en/*.ts` (italiano → inglese). Se manca, resta l'italiano (e il test delle chiavi fallisce).
 * - La lingua si sceglie una volta all'apertura della pagina (localStorage `agh.lang`) e cambiarla ricarica la pagina:
 *   così anche le etichette calcolate all'avvio dei moduli e i dati finti sono nella lingua giusta, senza dover
 *   avvolgere tutto in un contesto React.
 * - Nei test la lingua è sempre l'italiano (salvo `__setLangForTests`), quindi i test esistenti non cambiano.
 *
 * Funzioni:
 * - `t(testo, valori?)`: testo semplice, con segnaposto `{nome}`.
 * - `tp('{count} attività|{count} attività', n, valori?)`: plurale. Prima della barra la forma per uno, dopo quella per
 *   gli altri numeri; la regola è quella della lingua (Intl.PluralRules).
 * - `tx(...)` (in `rich.tsx`): testo con parti in JSX, per esempio un collegamento: `<link>entra</link>`.
 * - `tc(contesto, testo)`: quando lo stesso italiano vuole due inglesi diversi (chiave del catalogo «contesto::testo»).
 * Le chiavi vanno scritte come stringhe letterali: il test `i18n.test.ts` le raccoglie dal codice e controlla che
 * ognuna abbia la sua traduzione (e che il catalogo non abbia traduzioni orfane).
 */
export type Lang = 'it' | 'en';
export const LANGS: Lang[] = ['it', 'en'];
export const LANG_KEY = 'agh.lang';

type Vars = Record<string, string | number | null | undefined>;
export type Catalog = Record<string, string>;

const IS_TEST = import.meta.env.MODE === 'test';

/** La lingua salvata nel browser (italiano se non c'è o non si può leggere). */
export function storedLang(): Lang {
  try {
    return window.localStorage.getItem(LANG_KEY) === 'en' ? 'en' : 'it';
  } catch {
    return 'it';
  }
}

let current: Lang = IS_TEST ? 'it' : storedLang();
let catalog: Catalog = {};
const missing = new Set<string>();

export function getLang(): Lang {
  return current;
}

/** Il «locale» per date e numeri. Inglese britannico: date europee (26 Nov 2026), come i testi dell'Unione. */
export function locale(): string {
  return current === 'en' ? 'en-GB' : 'it-IT';
}

/** Ricarica la pagina (indiretto, così i test lo possono sostituire: jsdom non sa ricaricare). */
export const pageReload = { run: () => window.location.reload() };

/** Salva la lingua scelta e ricarica la pagina. */
export function setLang(lang: Lang): void {
  try {
    window.localStorage.setItem(LANG_KEY, lang);
  } catch {
    /* archivio non disponibile: la scelta vale solo fino alla prossima apertura */
  }
  if (lang !== current) pageReload.run();
}

function applyDocumentLang() {
  if (typeof document !== 'undefined') document.documentElement.lang = current;
}

/** Da chiamare prima di montare l'app: carica il catalogo inglese solo se serve (l'italiano non ne ha bisogno). */
export async function initI18n(): Promise<void> {
  if (current === 'en') {
    const { EN } = await import('./en');
    catalog = EN;
  }
  applyDocumentLang();
}

/** Solo per i test: cambia lingua e catalogo senza ricaricare. */
export function __setLangForTests(lang: Lang, cat: Catalog = {}): void {
  current = lang;
  catalog = cat;
  applyDocumentLang();
}

function fill(s: string, vars?: Vars): string {
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k] ?? '') : m));
}

/** Il testo nella lingua corrente, prima di riempire i segnaposto. */
export function lookup(key: string): string {
  if (current === 'it') return key;
  const v = catalog[key];
  if (v === undefined) {
    if (import.meta.env.DEV && !missing.has(key)) {
      missing.add(key);
      console.warn(`[i18n] manca la traduzione: ${key}`);
    }
    return key;
  }
  return v;
}

/** Traduce un testo dell'interfaccia (la chiave è il testo italiano). */
export function t(key: string, vars?: Vars): string {
  return fill(lookup(key), vars);
}

/**
 * Stesso testo italiano, inglese diverso a seconda del contesto (es. «Apri la verifica»: *audit* o *assessment*).
 * Nel catalogo la chiave è «contesto::testo»; se manca, vale la traduzione senza contesto. In italiano conta solo il testo.
 */
export function tc(context: string, key: string, vars?: Vars): string {
  if (current === 'it') return fill(key, vars);
  const v = catalog[`${context}::${key}`];
  return fill(v ?? lookup(key), vars);
}

/**
 * Plurale: chiave «forma per uno|forma per gli altri», `{count}` è il numero. Una terza forma facoltativa vale per zero
 * («Un incidente aperto|{count} incidenti aperti|Nessun incidente aperto»): senza, zero usa la forma per gli altri.
 */
export function tp(key: string, count: number, vars?: Vars): string {
  const forms = lookup(key).split('|');
  const one = new Intl.PluralRules(locale()).select(count) === 'one';
  const s = (count === 0 && forms[2] !== undefined ? forms[2] : one ? forms[0] : forms[1] ?? forms[0]) ?? '';
  return fill(s, { count, ...vars });
}

/** Un numero nel formato della lingua (1.234 / 1,234). */
export function formatNumber(n: number, opts?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(locale(), opts).format(n);
}
