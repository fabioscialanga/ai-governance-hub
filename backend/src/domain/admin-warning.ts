/**
 * giro 24 (T-230): avviso per l'amministratore degli accessi che ha ANCHE un ruolo operativo o di governo (come il CAIO
 * dei dati dimostrativi). Chi crea, invita o nomina una persona ne diventa origine: per 12 mesi lui e quella persona non
 * possono decidere l'uno sulle richieste dell'altro. Con un amministratore degli accessi dedicato (`access_admin`, senza
 * ruolo di governo) il problema non nasce. Nessuna dipendenza: lo usa anche il comando di primo avvio.
 */
export const ADMIN_ORIGIN_WARNING =
  'Le persone che crei o nomini non potranno decidere sulle tue richieste per 12 mesi, e tu sulle loro: usa un amministratore degli accessi dedicato, senza ruolo di governo.';

/** Avviso da mostrare (null se non serve): amministratore degli accessi con un ruolo diverso da `access_admin`. */
export function adminOriginWarning(role: string | null | undefined, isAdmin: boolean): string | null {
  return isAdmin && role && role !== 'access_admin' ? ADMIN_ORIGIN_WARNING : null;
}
