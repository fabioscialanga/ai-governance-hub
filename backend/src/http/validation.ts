import { z } from 'zod';
import { notFound, validationError } from '../errors.js';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** ID nei parametri di percorso: un ID malformato è trattato come inesistente (404), mai 500. */
export function pathId(value: unknown, what = 'Risorsa'): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw notFound(what);
  return value.toLowerCase();
}

export const zUuid = z.string().regex(UUID_RE, 'identificativo non valido');

/** Motivazione obbligatoria (SEC-18): dopo trim almeno 10 caratteri, al massimo 5.000. */
export const zRationale = z
  .string({ error: 'motivazione obbligatoria' })
  .trim()
  .min(10, 'la motivazione deve avere almeno 10 caratteri')
  .max(5000, 'la motivazione può avere al massimo 5.000 caratteri');

export const zShort = z.string().trim().min(1).max(200);
export const zText = z.string().trim().max(5000);

/** Caratteri di controllo non ammessi nei testi (tutti tranne tabulazione, a capo e ritorno a capo). */
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

/** Profondità massima dei corpi JSON (T-161): nessuna rotta ne usa più di una manciata di livelli. */
export const MAX_JSON_DEPTH = 32;

/** Corpo annidato oltre `MAX_JSON_DEPTH`: rifiutato con 400 prima di ogni altra lettura. */
export class TooDeepError extends Error {}

/**
 * Primo campo testuale con caratteri di controllo (T-96, SEC-W21): il database li rifiuterebbe con un 500.
 * Visita ITERATIVA (pila esplicita, T-161): nessuna ricorsione che un corpo molto annidato possa far traboccare; oltre
 * `MAX_JSON_DEPTH` livelli lancia `TooDeepError`. Il percorso si compone solo per il campo trovato (niente costo
 * quadratico). Ordine di visita identico alla versione ricorsiva.
 */
export function findControlChars(data: unknown, path = ''): string | null {
  type Frame = { v: unknown; segs: string[]; badKey?: boolean };
  const base = path ? [path] : [];
  const stack: Frame[] = [{ v: data, segs: base }];
  const join = (segs: string[]) => segs.join('.');
  while (stack.length) {
    const f = stack.pop()!;
    if (f.badKey) return join([...f.segs, '(chiave)']);
    const depth = f.segs.length - base.length;
    if (typeof f.v === 'string') {
      if (CONTROL_CHARS.test(f.v)) return join(f.segs) || '(corpo)';
      continue;
    }
    if (!f.v || typeof f.v !== 'object') continue;
    if (depth >= MAX_JSON_DEPTH) throw new TooDeepError('corpo troppo annidato');
    const children: Frame[] = [];
    if (Array.isArray(f.v)) {
      for (let i = 0; i < f.v.length; i++) children.push({ v: f.v[i], segs: [...f.segs, String(i)] });
    } else {
      for (const [k, v] of Object.entries(f.v as Record<string, unknown>)) {
        if (CONTROL_CHARS.test(k)) {
          children.push({ v: null, segs: f.segs, badKey: true });
          break;
        }
        children.push({ v, segs: [...f.segs, k] });
      }
    }
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return null;
}

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  let bad: string | null;
  try {
    bad = findControlChars(data);
  } catch (e) {
    if (e instanceof TooDeepError) {
      throw validationError('Richiesta non valida: struttura troppo annidata', {
        issues: [{ path: '(corpo)', message: `al massimo ${MAX_JSON_DEPTH} livelli di annidamento` }],
      });
    }
    throw e;
  }
  if (bad) {
    throw validationError('Il testo contiene caratteri di controllo non ammessi', {
      issues: [{ path: bad, message: 'caratteri di controllo non ammessi (sono ammessi solo a capo e tabulazione)' }],
    });
  }
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    throw validationError('Richiesta non valida', {
      issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return r.data;
}
