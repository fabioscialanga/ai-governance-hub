/**
 * CC-3 — soglia minima di numerosità e soppressione complementare. Funzione UNICA (backlog F-03): ogni vista, report o
 * export che mostra aggregati su persone a chi non ha visibilità individuale passa da qui, con le stesse celle; così
 * lo stesso dato è soppresso allo stesso modo ovunque (regola 3: nessuna ricostruzione incrociando pagine diverse).
 *
 * La soglia conta PERSONE DISTINTE, non righe (T-112): una cella può contenere più righe della stessa persona (una persona
 * con cinque ruoli non è un gruppo di cinque). Le celle passano l'elenco delle persone (`members`); `n` è usato solo
 * quando le celle sono già conteggi di persone disgiunti.
 *
 * Regole:
 *  1. una cella con meno di k persone si fonde nella cella madre (area → area madre); senza madre confluisce solo nel totale;
 *  2. soppressione complementare: le righe delle celle nascoste si ricavano per differenza dal totale; le PERSONE dietro
 *     quelle righe devono essere 0 oppure almeno k, altrimenti si sopprime anche la cella visibile più piccola;
 *  3. totale con meno di k persone: si sopprime tutto;
 *  4. una sola variabile per volta (MVP 3): niente incroci.
 */

export type Counts = Record<string, number>;
export type Cell = { key: string; parent?: string | null; n?: number; members?: string[]; values: Counts };
export type ShownCell = {
  key: string;
  suppressed: boolean;
  /** cella in cui il dato è confluito (fusione con la cella madre), se mostrata */
  mergedInto: string | null;
  reason: 'below_threshold' | 'complementary' | 'total_below_threshold' | null;
  /** persone distinte nella cella (se visibile) */
  n?: number;
  values?: Counts;
};
export type SuppressionResult = {
  k: number;
  total: { suppressed: boolean; n?: number; values?: Counts };
  cells: ShownCell[];
};

export const PLATFORM_K_MIN = 5;

function addCounts(a: Counts, b: Counts): Counts {
  const out: Counts = { ...a };
  for (const [key, v] of Object.entries(b)) out[key] = (out[key] ?? 0) + v;
  return out;
}

/** Insieme di persone di una cella: i membri dichiarati, oppure n identità anonime e disgiunte. */
function membersOf(c: { key: string; n?: number; members?: string[] }): Set<string> {
  if (c.members) return new Set(c.members);
  const n = c.n ?? 0;
  if (!Number.isInteger(n) || n < 0) throw new Error(`numerosità non valida per ${c.key}`);
  return new Set(Array.from({ length: n }, (_, i) => `${c.key}#${i}`));
}

export function suppress(k: number, cellsIn: Cell[], totalIn?: { n?: number; members?: string[]; values: Counts }): SuppressionResult {
  if (!Number.isInteger(k) || k < PLATFORM_K_MIN) throw new Error(`soglia non valida: ${k}`);
  const keys = new Set<string>();
  for (const c of cellsIn) {
    if (keys.has(c.key)) throw new Error(`cella duplicata: ${c.key}`);
    keys.add(c.key);
  }
  const anyMembers = cellsIn.some((c) => c.members) || !!totalIn?.members;
  const cellMembers = new Map(cellsIn.map((c) => [c.key, membersOf(c)]));
  const totalValues = totalIn?.values ?? cellsIn.reduce((acc, c) => addCounts(acc, c.values), {} as Counts);
  const totalMembers = totalIn?.members
    ? new Set(totalIn.members)
    : totalIn?.n !== undefined && !anyMembers
      ? membersOf({ key: '__total', n: totalIn.n })
      : new Set([...cellMembers.values()].flatMap((s) => [...s]));
  // conteggio numerico del totale (celle anonime): n esplicito
  const totalN = !anyMembers && totalIn?.n !== undefined ? totalIn.n : totalMembers.size;

  if (totalN < k) {
    return {
      k,
      total: { suppressed: true },
      cells: cellsIn
        .map((c) => ({ key: c.key, suppressed: true, mergedInto: null, reason: 'total_below_threshold' as const }))
        .sort((a, b) => a.key.localeCompare(b.key)),
    };
  }

  // stato di lavoro: persone e valori correnti (con i figli fusi), profondità per elaborare dal basso
  const byKey = new Map(
    cellsIn.map((c) => [c.key, { key: c.key, parent: c.parent && keys.has(c.parent) ? c.parent : null, members: new Set(cellMembers.get(c.key)!), values: { ...c.values } }]),
  );
  const depth = (key: string): number => {
    let d = 0;
    const seen = new Set<string>();
    for (let p = byKey.get(key)?.parent; p; p = byKey.get(p)?.parent) {
      if (seen.has(p)) throw new Error('gerarchia ciclica');
      seen.add(p);
      d++;
    }
    return d;
  };
  const out = new Map<string, ShownCell>();
  const order = [...byKey.values()].sort((a, b) => depth(b.key) - depth(a.key) || a.key.localeCompare(b.key));
  for (const c of order) {
    if (c.members.size >= k) continue;
    if (c.parent) {
      const p = byKey.get(c.parent)!;
      for (const m of c.members) p.members.add(m);
      p.values = addCounts(p.values, c.values);
      out.set(c.key, { key: c.key, suppressed: true, mergedInto: c.parent, reason: 'below_threshold' });
    } else {
      out.set(c.key, { key: c.key, suppressed: true, mergedInto: null, reason: 'below_threshold' });
    }
  }
  const visibleRoot = (key: string | null): string | null => {
    for (let k2 = key; k2; k2 = byKey.get(k2)?.parent ?? null) if (!out.has(k2)) return k2;
    return null;
  };

  // soppressione complementare: persone dietro le righe ricavabili per differenza (celle nascoste non fuse in una visibile)
  for (;;) {
    const hidden = new Set<string>();
    for (const c of byKey.values()) {
      const s = out.get(c.key);
      if (s && (!s.mergedInto || !visibleRoot(s.mergedInto))) for (const m of c.members) hidden.add(m);
    }
    // con celle anonime e un totale numerico, anche le persone del totale non coperte da alcuna cella
    let residual = hidden.size;
    if (!anyMembers) residual = totalN - [...byKey.values()].filter((c) => !out.has(c.key)).reduce((s, c) => s + c.members.size, 0);
    const visible = [...byKey.values()].filter((c) => !out.has(c.key));
    if (residual === 0 || residual >= k || visible.length === 0) break;
    const smallest = visible.sort((a, b) => a.members.size - b.members.size || a.key.localeCompare(b.key))[0];
    out.set(smallest.key, { key: smallest.key, suppressed: true, mergedInto: null, reason: 'complementary' });
  }

  const cells: ShownCell[] = [];
  for (const c of byKey.values()) {
    const s = out.get(c.key);
    if (s) cells.push({ ...s, mergedInto: s.mergedInto ? visibleRoot(s.mergedInto) : null });
    else cells.push({ key: c.key, suppressed: false, mergedInto: null, reason: null, n: c.members.size, values: c.values });
  }
  cells.sort((a, b) => a.key.localeCompare(b.key));
  return { k, total: { suppressed: false, n: totalN, values: totalValues }, cells };
}

/**
 * Celle omogenee (proposta T-112 bis): per chi non ha visibilità individuale, un numeratore sotto k si mostra come fascia
 * «meno di k» (`lt_k`) invece del valore esatto: «0 qualificati su 6» direbbe che nessuno dei 6 è qualificato. La fascia
 * si applica a OGNI numeratore sotto k (non solo a 0), così la fascia non rivela lo zero; e con complemento: se una sola
 * cella è in fascia e il totale è esatto, si mette in fascia anche il numeratore più piccolo tra le altre (o il totale).
 */
export function bandNumerators(
  k: number,
  total: { numerator: number },
  cells: { key: string; numerator: number }[],
): { totalBanded: boolean; banded: Map<string, 'lt_k' | 'hidden'> } {
  const banded = new Map<string, 'lt_k' | 'hidden'>(cells.filter((c) => c.numerator < k).map((c) => [c.key, 'lt_k']));
  let totalBanded = total.numerator < k;
  if (!totalBanded && banded.size === 1) {
    const others = cells.filter((c) => !banded.has(c.key)).sort((a, b) => a.numerator - b.numerator || a.key.localeCompare(b.key));
    if (others.length) banded.set(others[0].key, 'hidden');
    else totalBanded = true;
  }
  if (totalBanded) for (const c of cells) if (!banded.has(c.key)) banded.set(c.key, c.numerator < k ? 'lt_k' : 'hidden');
  return { totalBanded, banded };
}
