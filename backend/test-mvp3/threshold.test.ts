/** CC-3 — soglia di numerosità e soppressione complementare (funzione unica, F-03). Test puri. */
import { describe, expect, it } from 'vitest';
import { suppress, type Cell } from '../src/mvp3/common/threshold.js';
import { explainVariation } from '../src/mvp3/common/indicators.js';
import { looksLikeFormula, csvCell, parseCsv } from '../src/mvp3/common/csv.js';
import { isForbiddenColumn } from '../src/mvp3/common/imports.js';

const cell = (key: string, n: number, numerator: number, parent?: string): Cell => ({ key, n, values: { numerator }, parent: parent ?? null });

/** Ricostruzione per differenza: ciò che un osservatore ricava dal totale e dalle celle visibili. */
function residual(r: ReturnType<typeof suppress>) {
  const visible = r.cells.filter((c) => !c.suppressed && c.mergedInto === null);
  const merged = r.cells.filter((c) => !c.suppressed);
  void merged;
  return r.total.suppressed ? null : r.total.n! - visible.reduce((s, c) => s + c.n!, 0);
}

describe('soglia minima di numerosità (CC-3)', () => {
  it('rifiuta una soglia sotto 5', () => {
    expect(() => suppress(4, [cell('a', 10, 1)])).toThrow();
    expect(() => suppress(3, [], { n: 10, values: {} })).toThrow();
  });

  it('una cella sotto soglia non si mostra e, con una sola cella soppressa, si sopprime anche la più piccola visibile', () => {
    const r = suppress(5, [cell('use', 11, 9), cell('operate', 6, 4), cell('govern', 3, 3), cell('build', 8, 2)]);
    const by = Object.fromEntries(r.cells.map((c) => [c.key, c]));
    expect(by.govern.suppressed).toBe(true);
    expect(by.govern.reason).toBe('below_threshold');
    // senza soppressione complementare: 28 − (11+6+8) = 3 → govern ricavato. La più piccola visibile (operate, 6) è soppressa.
    expect(by.operate.suppressed).toBe(true);
    expect(by.operate.reason).toBe('complementary');
    const res = residual(r)!;
    expect(res === 0 || res >= 5).toBe(true);
    // nessun valore nelle celle soppresse
    expect(by.govern.n).toBeUndefined();
    expect(by.govern.values).toBeUndefined();
  });

  it('attacco per sottrazione: due gruppi sopra soglia che differiscono di una persona non rivelano il singolo', () => {
    // totale 12 = A(6) + B(6): mostrabile. Se B scende a 5 e compare una cella C(1), C non si mostra e il residuo resta ≥ 5
    const r = suppress(5, [cell('A', 6, 6), cell('B', 5, 0), cell('C', 1, 1)]);
    const res = residual(r)!;
    expect(res === 0 || res >= 5).toBe(true);
    const shownNumerators = r.cells.filter((c) => !c.suppressed).reduce((s, c) => s + c.values!.numerator, 0);
    // il numeratore della persona in C non si ricava: tra le celle soppresse ci sono almeno 5 persone
    expect(r.total.values!.numerator - shownNumerators).toBeGreaterThanOrEqual(0);
    const suppressedN = 12 - r.cells.filter((c) => !c.suppressed).reduce((s, c) => s + c.n!, 0);
    expect(suppressedN).toBeGreaterThanOrEqual(5);
  });

  it('più celle sotto soglia la cui somma resta sotto soglia: si sopprime ancora finché il residuo è 0 o ≥ k', () => {
    const r = suppress(5, [cell('a', 2, 1), cell('b', 2, 2), cell('c', 20, 10), cell('d', 30, 3)]);
    const res = residual(r)!;
    expect(res === 0 || res >= 5).toBe(true);
    expect(r.cells.find((c) => c.key === 'c')!.suppressed).toBe(true); // la più piccola visibile
    expect(r.cells.find((c) => c.key === 'd')!.suppressed).toBe(false);
  });

  it('totale sotto soglia: non si mostra nulla', () => {
    const r = suppress(5, [cell('a', 2, 1), cell('b', 2, 2)]);
    expect(r.total.suppressed).toBe(true);
    expect(r.total.n).toBeUndefined();
    expect(r.cells.every((c) => c.suppressed && c.n === undefined)).toBe(true);
  });

  it('gerarchia: un\'area sotto soglia confluisce nell\'area madre (che la mostra insieme), poi vale la soppressione complementare', () => {
    const r = suppress(5, [cell('vendite', 10, 5), cell('vendite_nord', 3, 1, 'vendite'), cell('staff', 12, 6), cell('legale', 4, 4, 'staff')]);
    const by = Object.fromEntries(r.cells.map((c) => [c.key, c]));
    expect(by.vendite_nord).toMatchObject({ suppressed: true, mergedInto: 'vendite' });
    expect(by.legale).toMatchObject({ suppressed: true, mergedInto: 'staff' });
    expect(by.vendite.n).toBe(13);
    expect(by.staff.n).toBe(16);
    expect(by.staff.values!.numerator).toBe(10);
    expect(r.total.n).toBe(29);
  });

  it('stesso dato, stessa soppressione in ogni vista (funzione deterministica, ordine delle celle irrilevante)', () => {
    const cells = [cell('use', 11, 9), cell('operate', 6, 4), cell('govern', 3, 3), cell('build', 8, 2)];
    const a = suppress(5, cells);
    const b = suppress(5, [...cells].reverse());
    expect(a).toEqual(b);
  });

  it('con k alzato dal cliente sopprime di più, mai di meno', () => {
    const cells = [cell('a', 6, 1), cell('b', 7, 2), cell('c', 30, 3)];
    const k5 = suppress(5, cells).cells.filter((c) => c.suppressed).length;
    const k8 = suppress(8, cells).cells.filter((c) => c.suppressed).length;
    expect(k8).toBeGreaterThanOrEqual(k5);
  });
});

describe('indicatore versionato: spiegazione della variazione (CC-4)', () => {
  it('somma degli effetti = variazione (scarto < 0,1)', () => {
    const e = explainVariation(
      { numerator: 18, denominator: 25, rulesVersion: 'r2' },
      { numerator: 19, denominator: 26, rulesVersion: 'r2' },
      { currOnPrevPerimeter: { numerator: 19, denominator: 25, rulesVersion: 'r2' } },
    );
    expect(e.comparable).toBe(true);
    const sum = e.exactEffects!.reduce((s, x) => s + x.points, 0);
    expect(Math.abs(sum - (100 * 19) / 26 + (100 * 18) / 25)).toBeLessThan(1e-9);
    expect(Math.abs(e.effects.reduce((s, x) => s + x.points, 0) - e.delta!)).toBeLessThan(0.1);
    expect(e.effects.map((x) => x.kind).sort()).toEqual(['data', 'perimeter']);
  });

  it('regole cambiate senza ricalcolo del periodo precedente: confronto non mostrato', () => {
    const e = explainVariation({ numerator: 18, denominator: 25, rulesVersion: 'r1' }, { numerator: 19, denominator: 25, rulesVersion: 'r2' });
    expect(e.comparable).toBe(false);
    expect(e.reasons[0]).toMatch(/Regole cambiate/);
  });

  it('regole cambiate con ricalcolo: effetto regole separato e somma esatta', () => {
    const e = explainVariation(
      { numerator: 18, denominator: 25, rulesVersion: 'r1' },
      { numerator: 19, denominator: 25, rulesVersion: 'r2' },
      { prevUnderCurrentRules: { numerator: 17, denominator: 25, rulesVersion: 'r2' } },
    );
    expect(e.comparable).toBe(true);
    expect(e.effects.find((x) => x.kind === 'rules')!.points).toBe(-4);
    expect(e.exactEffects!.reduce((s, x) => s + x.points, 0)).toBeCloseTo(4, 9);
  });

  it('presidio spento: il dato resta calcolato, la spiegazione lo dice', () => {
    const e = explainVariation({ numerator: 5, denominator: 10, rulesVersion: 'r', moduleActive: true }, { numerator: 5, denominator: 10, rulesVersion: 'r', moduleActive: false });
    expect(e.delta).toBe(0);
    expect(e.reasons.join(' ')).toMatch(/spento/);
  });
});

describe('file CSV', () => {
  it('celle simili a formule (SEC-59)', () => {
    for (const v of ['=1+1', '+cmd', '@SUM(A1)', '-2+3', '\t=x']) expect(looksLikeFormula(v)).toBe(true);
    for (const v of ['-3', '-3,5', 'Mario', '2026-01-01']) expect(looksLikeFormula(v)).toBe(false);
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
  });

  it('separatore punto e virgola, virgolette, BOM', () => {
    const r = parseCsv('﻿nome;ruolo\r\n"Rossi; Mario";"Operatore ""A"""\r\n', 10);
    expect(r.header).toEqual(['nome', 'ruolo']);
    expect(r.rows[0]).toEqual(['Rossi; Mario', 'Operatore "A"']);
  });

  it('colonne vietate riconosciute anche con accenti e maiuscole', () => {
    for (const c of ['Retribuzione', 'Codice Fiscale', 'data_di_nascita', 'Stato di salute', 'Valutazione annuale', 'IBAN']) expect(isForbiddenColumn(c)).toBe(true);
    for (const c of ['nome', 'ruolo', 'codice_impiego', 'base']) expect(isForbiddenColumn(c)).toBe(false);
  });
});
