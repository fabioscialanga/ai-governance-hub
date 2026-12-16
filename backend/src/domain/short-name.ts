/**
 * giro 18 (voce 14): nome breve dell'impiego, separato dalla descrizione. I nomi nati dal Wizard sono spesso lunghi
 * («Progetto · descrizione dell'uso»): il nome breve è quello che si legge in elenchi, titoli e avvisi.
 * Regola (la stessa della migrazione 0034): fino a 40 caratteri il nome resta com'è; oltre, si prende la parte dopo
 * l'ultimo « · » e si taglia a 40 caratteri sull'ultima parola intera, con «…».
 */
export const SHORT_NAME_MAX = 40;

export function shortNameOf(name: string | null | undefined): string {
  const n = (name ?? '').trim().replace(/\s+/g, ' ');
  if (n.length <= SHORT_NAME_MAX) return n;
  const parts = n.split(' · ');
  const tail = (parts[parts.length - 1] || n).trim();
  if (tail.length <= SHORT_NAME_MAX) return tail;
  const cut = tail.slice(0, SHORT_NAME_MAX - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp >= 20 ? cut.slice(0, sp) : cut).replace(/[\s,;:.·-]+$/, '')}…`;
}

/**
 * giro 20 (frontend, voce 43): aggiunge `systemShortName` a ogni oggetto di una risposta che ha `systemId` e
 * `systemName` ma non il nome breve. Una sola lettura per risposta (solo se serve); gli oggetti cambiati si copiano.
 */
export async function withSystemShortNames<T>(db: import('../db/client.js').Db, tenantId: string, payload: T): Promise<T> {
  const ids = new Set<string>();
  const needs = (v: Record<string, unknown>) => typeof v.systemId === 'string' && 'systemName' in v && !('systemShortName' in v);
  const scan = (v: unknown, d: number) => {
    if (d > 12 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach((x) => scan(x, d + 1));
    if ((v as object).constructor !== Object) return;
    if (needs(v as Record<string, unknown>)) ids.add((v as { systemId: string }).systemId);
    for (const x of Object.values(v as Record<string, unknown>)) scan(x, d + 1);
  };
  scan(payload, 0);
  if (!ids.size) return payload;
  const { sql } = await import('drizzle-orm');
  const { withTenant } = await import('../db/client.js');
  const list = [...ids].filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  if (!list.length) return payload;
  const rows = await withTenant(db, tenantId, async (tx) =>
    (await tx.execute(sql`select id::text as id, name, short_name from ai_systems where tenant_id = ${tenantId} and id = any(string_to_array(${list.join(',')}, ',')::uuid[])`)).rows as { id: string; name: string; short_name: string | null }[],
  );
  const short = new Map(rows.map((r) => [r.id, r.short_name || shortNameOf(r.name)]));
  const fill = (v: unknown, d: number): unknown => {
    if (d > 12 || !v || typeof v !== 'object') return v;
    if (Array.isArray(v)) {
      let changed = false;
      const out = v.map((x) => {
        const y = fill(x, d + 1);
        if (y !== x) changed = true;
        return y;
      });
      return changed ? out : v;
    }
    if ((v as object).constructor !== Object) return v;
    const o = v as Record<string, unknown>;
    let out: Record<string, unknown> | null = null;
    for (const [k, x] of Object.entries(o)) {
      const y = fill(x, d + 1);
      if (y !== x) (out ??= { ...o })[k] = y;
    }
    if (needs(o) && short.has(o.systemId as string)) (out ??= { ...o }).systemShortName = short.get(o.systemId as string);
    return out ?? v;
  };
  return fill(payload, 0) as T;
}
