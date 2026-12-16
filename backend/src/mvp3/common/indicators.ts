/**
 * CC-4 — Indicatore versionato. Ogni indicatore di MVP 3 ha una definizione con versione delle regole (chiave, numeratore,
 * denominatore, perimetro, presidio) e si fotografa in `indicator_snapshots` (in sola aggiunta) con perimetro,
 * `inputs_hash` e versione delle regole. La variazione tra due fotografie si spiega in effetto regole / perimetro /
 * dati, con somma degli effetti uguale alla variazione (come la spiegazione dello score, `domain/governance.ts`).
 *
 * Il calcolo si fa anche a presidio spento: spegnere un presidio non nasconde il dato né lo migliora (la fotografia
 * registra `module_active` ma i numeri restano quelli veri).
 */
import { createHash } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { conflict, notFound } from '../../errors.js';
import { activeModules } from '../../domain/modules.js';
import { indicatorSnapshots } from '../schema.js';

export type IndicatorComputation = {
  numerator: number;
  denominator: number;
  perimeter: Record<string, unknown>;
  /** dati d'ingresso (identificativi, non nomi): servono solo all'hash */
  inputs: unknown;
};

export type IndicatorDef = {
  key: string;
  label: string;
  module: string;
  rulesVersion: string;
  numerator: string;
  denominator: string;
  perimeter: string;
  /** true = componente dello score (oggi nessuno: l'ingresso in score-2.0.0 è una decisione successiva) */
  inScore: false;
  compute: (db: Executor, tenantId: string, asOf: string) => Promise<IndicatorComputation>;
};

const REGISTRY = new Map<string, IndicatorDef>();

export function registerIndicator(def: IndicatorDef): void {
  if (REGISTRY.has(def.key) && REGISTRY.get(def.key) !== def) throw new Error(`Indicatore già registrato: ${def.key}`);
  REGISTRY.set(def.key, def);
}

export function indicatorDefinitions(): Omit<IndicatorDef, 'compute'>[] {
  return [...REGISTRY.values()].map(({ compute: _c, ...rest }) => rest);
}

export function getIndicator(key: string): IndicatorDef {
  const d = REGISTRY.get(key);
  if (!d) throw notFound('Indicatore');
  return d;
}

export function inputsHash(inputs: unknown): string {
  return createHash('sha256').update(JSON.stringify(inputs ?? null)).digest('hex');
}

export type SnapshotRow = typeof indicatorSnapshots.$inferSelect;

export async function takeSnapshot(db: Executor, tenantId: string, key: string, period: string, asOf: string, recalculated = false): Promise<SnapshotRow> {
  const def = getIndicator(key);
  const c = await def.compute(db, tenantId, asOf);
  const existing = await db
    .select({ id: indicatorSnapshots.id })
    .from(indicatorSnapshots)
    .where(
      and(eq(indicatorSnapshots.tenantId, tenantId), eq(indicatorSnapshots.indicatorKey, key), eq(indicatorSnapshots.period, period), eq(indicatorSnapshots.rulesVersion, def.rulesVersion)),
    );
  if (existing.length) throw conflict('SNAPSHOT_EXISTS', 'La fotografia di questo periodo con queste regole esiste già e non si riscrive');
  const [row] = await db
    .insert(indicatorSnapshots)
    .values({
      tenantId,
      indicatorKey: key,
      rulesVersion: def.rulesVersion,
      period,
      module: def.module,
      moduleActive: (await activeModules(db, tenantId)).has(def.module),
      perimeter: c.perimeter,
      numerator: c.numerator,
      denominator: c.denominator,
      inputsHash: inputsHash(c.inputs),
      recalculated,
    })
    .returning();
  return row;
}

export async function listSnapshots(db: Executor, tenantId: string, key: string): Promise<SnapshotRow[]> {
  return db
    .select()
    .from(indicatorSnapshots)
    .where(and(eq(indicatorSnapshots.tenantId, tenantId), eq(indicatorSnapshots.indicatorKey, key)))
    .orderBy(desc(indicatorSnapshots.period), desc(indicatorSnapshots.computedAt));
}

export type Point = { numerator: number; denominator: number; rulesVersion: string; moduleActive?: boolean };
export type Effect = { kind: 'rules' | 'perimeter' | 'data'; points: number; text: string };

/** Valore in punti percentuali (null se il denominatore è 0). */
export const pct = (p: { numerator: number; denominator: number }): number | null => (p.denominator > 0 ? (100 * p.numerator) / p.denominator : null);
const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * Spiega la variazione tra due fotografie. Ingressi facoltativi:
 *  - `prevUnderCurrentRules`: il periodo precedente ricalcolato con le regole correnti (effetto regole);
 *  - `currOnPrevPerimeter`: il periodo corrente calcolato sul perimetro precedente (effetto perimetro).
 * Se le regole sono cambiate e manca il ricalcolo, il confronto NON si mostra (`comparable: false`).
 * Gli effetti sommano esattamente alla variazione (il residuo è l'effetto dei dati).
 */
export function explainVariation(prev: Point, curr: Point, opts: { prevUnderCurrentRules?: Point; currOnPrevPerimeter?: Point } = {}) {
  const v0 = pct(prev);
  const v1 = pct(curr);
  if (v0 === null || v1 === null) {
    return { comparable: false as const, delta: null, effects: [] as Effect[], reasons: ['Uno dei due periodi non ha persone nel perimetro: nessun confronto.'] };
  }
  const reasons: string[] = [];
  const rulesChanged = prev.rulesVersion !== curr.rulesVersion;
  if (rulesChanged && !opts.prevUnderCurrentRules) {
    return {
      comparable: false as const,
      delta: null,
      effects: [] as Effect[],
      reasons: [`Regole cambiate da ${prev.rulesVersion} a ${curr.rulesVersion}: il periodo precedente non è stato ricalcolato, il confronto non si mostra.`],
    };
  }
  const delta = v1 - v0;
  const effects: Effect[] = [];
  let base = v0;
  if (rulesChanged && opts.prevUnderCurrentRules) {
    const vr = pct(opts.prevUnderCurrentRules);
    if (vr !== null) {
      effects.push({ kind: 'rules', points: vr - base, text: `Regole cambiate da ${prev.rulesVersion} a ${curr.rulesVersion}` });
      base = vr;
    }
  }
  if (opts.currOnPrevPerimeter) {
    const vp = pct(opts.currOnPrevPerimeter);
    if (vp !== null) {
      effects.push({ kind: 'perimeter', points: v1 - vp, text: 'Perimetro cambiato (persone entrate o uscite dalla popolazione)' });
      effects.push({ kind: 'data', points: vp - base, text: 'Qualificazioni concesse, scadute o in riesame' });
    }
  } else {
    effects.push({ kind: 'data', points: v1 - base, text: 'Qualificazioni concesse, scadute o in riesame, e perimetro' });
  }
  if (prev.moduleActive !== undefined && curr.moduleActive !== undefined && prev.moduleActive !== curr.moduleActive) {
    reasons.push(curr.moduleActive ? 'Il presidio è stato attivato.' : 'Il presidio è stato spento: il dato resta calcolato e non migliora.');
  }
  return {
    comparable: true as const,
    delta: round1(delta),
    effects: effects.map((e) => ({ ...e, points: round1(e.points) })),
    /** effetti non arrotondati: la somma è esattamente delta */
    exactEffects: effects,
    reasons,
  };
}
