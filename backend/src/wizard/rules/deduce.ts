/**
 * Deduzioni D-01…D-14 e D-12 bis (doc 08-wizard/02 §5.8): dalle risposte chiuse sulle persone (osservabile.p1/p2/p3)
 * ai fatti di regola (punti dell'Allegato III, profilazione, effetti sulle persone…). Le regole sono DATI della
 * banca (`deductions`); qui c'è solo l'interprete. Il racconto non entra mai.
 */
import { evaluate, type Facts, type Tri } from '../../domain/applicability.js';
import type { Bank } from '../bank.js';

/** Esito delle deduzioni: elenco ordinato (chiave, valore); `null` = ignoto. */
export type Deduced = { key: string; value: unknown; rule: string }[];

const LISTS = ['osservabile.p2', 'osservabile.p3'] as const;
const UNKNOWN_FLAG: Record<string, string> = { 'osservabile.p2': 'wizard.p2Unknown', 'osservabile.p3': 'wizard.p3Unknown' };

export function deduce(bank: Bank, F: Facts): Deduced {
  const d = bank.deductions;
  const out: Deduced = [];
  const p1 = F['osservabile.p1'];
  const guardCtx: Facts = { 'osservabile.p1': p1 ?? null };
  if (evaluate(d.guard.when, guardCtx) === true) {
    for (const k of d.guard.unknown) out.push({ key: k, value: null, rule: d.guard.id });
    return out;
  }
  // ingressi: elenco assente → vuoto se la condizione di default vale, altrimenti ignoto
  const ctx: Facts = { 'osservabile.p1': p1 };
  for (const name of LISTS) {
    let v = F[name] as unknown[] | null | undefined;
    if (v === undefined || v === null) {
      const def = d.inputDefaults.find((x) => x.fact === name);
      v = def && evaluate(def.empty, F) === true ? [] : null;
    }
    ctx[UNKNOWN_FLAG[name]] = v === null || (v as unknown[]).includes('non_so');
    ctx[name] = v ?? [];
  }
  const produced = new Map<string, unknown>();
  for (const r of d.rules) {
    let value: unknown;
    if (r.value === 'or') {
      const xs = (r.of ?? []).map((k) => (produced.has(k) ? (produced.get(k) as Tri) : null));
      value = xs.some((x) => x === true) ? true : xs.some((x) => x === null) ? null : false;
    } else {
      const hit = evaluate(r.when!, { ...ctx, ...Object.fromEntries(produced) }) === true;
      if (r.value === 'tri') value = hit ? true : evaluate(r.unknownWhen!, { ...ctx, ...Object.fromEntries(produced) }) === true ? null : false;
      else if (hit) value = r.value;
      else continue;
    }
    for (const t of r.targets) {
      produced.set(t, value);
      out.push({ key: t, value, rule: r.id });
    }
  }
  return out;
}
