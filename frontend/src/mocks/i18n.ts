/**
 * Dati finti in due lingue. Come `t()` dell'interfaccia: la chiave è il testo italiano, in inglese si cerca in
 * `src/mocks/en/*.ts`. I dati finti si costruiscono all'avvio, con la lingua scelta (cambiarla ricarica la pagina).
 * Il catalogo dei dati finti sta a parte: entra solo nei build dimostrativi, non in quello vero.
 *
 * - `mt(testo, valori?)`: testo con segnaposto `{nome}`.
 * - `mtp('una forma|altra forma', n, valori?)`: plurale, come `tp`.
 * Le chiavi vanno scritte come stringhe letterali (il test delle chiavi le raccoglie dal codice).
 */
import { getLang, locale } from '../i18n';
import { MOCK_EN, MOCK_FX } from './en';

type Vars = Record<string, string | number | null | undefined>;

function fill(s: string, vars?: Vars): string {
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (all, k: string) => (k in vars ? String(vars[k] ?? '') : all));
}

function look(key: string): string {
  return getLang() === 'en' ? (MOCK_EN[key] ?? key) : key;
}

export function mt(key: string, vars?: Vars): string {
  return fill(look(key), vars);
}

/** Come `tc`: stesso italiano, inglese diverso per contesto (chiave «contesto::testo»). */
export function mtc(context: string, key: string, vars?: Vars): string {
  return fill(getLang() === 'en' ? (MOCK_EN[`${context}::${key}`] ?? look(key)) : key, vars);
}

export function mtp(key: string, count: number, vars?: Vars): string {
  const forms = look(key).split('|');
  const one = new Intl.PluralRules(locale()).select(count) === 'one';
  return fill((one ? forms[0] : forms[1] ?? forms[0]) ?? '', { count, ...vars });
}

/** Vero quando i dati finti sono in inglese (per i pochi casi che non sono un semplice testo). */
export const mockIsEnglish = () => getLang() === 'en';

/**
 * I file catturati dal server (fixtures/*.json) in inglese: ogni testo che ha una traduzione in `MOCK_FX` si sostituisce,
 * tutto il resto (nomi, codici, date) resta com'è. In italiano restituisce l'oggetto originale.
 */
export function translateFixture<T>(data: T): T {
  if (getLang() !== 'en') return data;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return MOCK_FX[v] ?? v;
    if (Array.isArray(v)) return v.map(walk);
    // i codici restano com'erano anche quando sono parole italiane (es. la chiave di un'opzione «fornitore»)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, CODE_FIELDS.has(k) ? x : walk(x)]));
    return v;
  };
  return walk(data) as T;
}

/** Campi che contengono codici, non testi da leggere: non si traducono mai. */
const CODE_FIELDS = new Set(['key', 'keys', 'chi', 'uso', 'nome', 'code', 'codes', 'kind', 'type', 'id', 'status', 'set', 'values', 'answerKeys', 'risposta']);
