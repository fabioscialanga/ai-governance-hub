/**
 * Giro 28 (prestazioni): memoria delle letture ripetute DENTRO una sola richiesta di sola lettura (GET /dashboard,
 * elenchi dei percorsi). Fuori da `withReadCache` ogni chiamata legge dal database come prima: nessun percorso di
 * scrittura vede dati vecchi. Le chiavi sono per transazione (l'esecutore della richiesta) e la memoria sparisce alla fine.
 */
import type { Executor } from './client.js';

const caches = new WeakMap<object, Map<string, Promise<unknown>>>();

/** Esegue `fn` con la memoria delle letture accesa per `db` (solo richieste che non scrivono). */
export async function withReadCache<T>(db: Executor, fn: () => Promise<T>): Promise<T> {
  const key = db as unknown as object;
  if (caches.has(key)) return fn();
  caches.set(key, new Map());
  try {
    return await fn();
  } finally {
    caches.delete(key);
  }
}

/** Lettura memorizzata per la richiesta in corso; senza `withReadCache` legge sempre. */
export function cachedRead<T>(db: Executor, key: string, load: () => Promise<T>): Promise<T> {
  const c = caches.get(db as unknown as object);
  if (!c) return load();
  let v = c.get(key) as Promise<T> | undefined;
  if (!v) {
    // `load` può restituire un costruttore di query «thenable» (drizzle) che rieseguirebbe la query a ogni `await`:
    // lo si risolve una volta in una Promise vera
    v = (async () => await load())();
    c.set(key, v);
    v.catch(() => c.delete(key));
  }
  return v;
}

/** La memoria delle letture è accesa per questa richiesta? (per scegliere tra lettura in blocco e lettura puntuale) */
export const hasReadCache = (db: Executor): boolean => caches.has(db as unknown as object);
