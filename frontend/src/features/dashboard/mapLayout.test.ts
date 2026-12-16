import { describe, expect, it } from 'vitest';
import type { PortfolioItem, RiskLevel } from '../../api/types';
import { BANDS, layoutPortfolio, MAX_NODE, MIN_NODE } from './mapLayout';

function items(counts: Record<RiskLevel, number>): PortfolioItem[] {
  const out: PortfolioItem[] = [];
  let n = 0;
  for (const ring of ['high', 'medium', 'low'] as RiskLevel[]) {
    for (let i = 0; i < counts[ring]; i++) {
      n++;
      out.push({ systemId: `s${n}`, code: String(n).padStart(3, '0'), name: `Sistema ${n}`, riskLevel: ring, attention: 'ok', ownerName: 'x', note: null });
    }
  }
  return out;
}

function check(counts: Record<RiskLevel, number>) {
  const { nodes, size } = layoutPortfolio(items(counts));
  expect(nodes).toHaveLength(counts.high + counts.medium + counts.low);
  for (const n of nodes) {
    const r = Math.hypot(n.x - 50, n.y - 50);
    const band = BANDS[n.ring];
    // Il nodo resta dentro la propria fascia (rischio leggibile dalla posizione).
    expect(r).toBeGreaterThanOrEqual(band.inner - 1e-6);
    expect(r).toBeLessThanOrEqual(band.outer + 1e-6);
  }
  return { nodes, size };
}

function minDistance(nodes: { x: number; y: number }[]) {
  let min = Infinity;
  for (let i = 0; i < nodes.length; i++)
    for (let j = i + 1; j < nodes.length; j++) min = Math.min(min, Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y));
  return min;
}

describe('layout della mappa del portafoglio', () => {
  it('riproduce il mockup: 14 sistemi a dimensione piena senza sovrapposizioni', () => {
    const { nodes, size } = check({ high: 2, medium: 5, low: 7 });
    expect(size).toBe(MAX_NODE);
    expect(minDistance(nodes)).toBeGreaterThanOrEqual(size);
  });

  it('gestisce un anello vuoto e un solo sistema', () => {
    expect(check({ high: 0, medium: 0, low: 1 }).nodes).toHaveLength(1);
    expect(layoutPortfolio([]).nodes).toHaveLength(0);
  });

  it.each([
    { high: 12, medium: 30, low: 40 },
    { high: 25, medium: 3, low: 3 },
    { high: 1, medium: 60, low: 90 },
  ])('regge molti sistemi per anello senza sovrapporli (%o)', (counts) => {
    const { nodes, size } = check(counts);
    expect(size).toBeGreaterThanOrEqual(MIN_NODE);
    expect(size).toBeLessThan(MAX_NODE);
    expect(minDistance(nodes)).toBeGreaterThanOrEqual(size * 0.99);
  });

  it('oltre la capienza massima continua a posizionare tutti i nodi', () => {
    const { nodes, size } = check({ high: 80, medium: 10, low: 10 });
    expect(size).toBe(MIN_NODE);
    expect(nodes).toHaveLength(100);
  });
});
