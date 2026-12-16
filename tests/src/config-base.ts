/**
 * Regola unica per l'indirizzo dell'istanza da provare (giro 21), senza effetti all'import: la usano config.ts,
 * global-setup.ts e le sonde manuali (probe-target.ts). Nessun valore predefinito; la porta 3000 (server di sviluppo
 * dell'utente, database `agh`) è rifiutata sempre, qualunque sia l'host.
 */
export const FORBIDDEN_PORTS = ['3000'] as const;
/** Regola unica per l'indirizzo dell'istanza (usata anche da `global-setup.ts` e dalle sonde manuali). */
export function resolveBaseUrl(value: string | undefined): string {
  const raw = (value ?? '').trim();
  if (!raw) {
    throw new Error('AGH_BASE_URL mancante: indica l’istanza di prova (es. http://127.0.0.1:3100/api/v1). Nessun indirizzo predefinito, per non colpire il server di nessuno.');
  }
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`AGH_BASE_URL non valida: «${raw.slice(0, 120)}»`);
  }
  const port = u.port || (u.protocol === 'https:' ? '443' : u.protocol === 'http:' ? '80' : '');
  if ((FORBIDDEN_PORTS as readonly string[]).includes(port)) {
    throw new Error(`AGH_BASE_URL punta alla porta ${port}, riservata al server dell’utente: le prove si fanno su un’istanza dedicata (es. http://127.0.0.1:3100/api/v1)`);
  }
  return raw.replace(/\/+$/, '');
}

