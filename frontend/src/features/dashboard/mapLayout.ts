import type { PortfolioItem, RiskLevel } from '../../api/types';

/**
 * Geometria della mappa del portafoglio (coordinate 0–100, centro 50,50).
 * Il rischio cresce verso il centro: alto nell'anello interno, basso in quello esterno.
 * Il layout regge un numero qualsiasi di sistemi per anello: aggiunge orbite dentro la fascia
 * dell'anello e, se serve, riduce la dimensione dei nodi fino a un minimo.
 */

export const RING_ORDER: RiskLevel[] = ['high', 'medium', 'low'];

export interface Band {
  inner: number;
  outer: number;
  /** Raggio preferito (quello del mockup). */
  preferred: number;
  /** Sfasamento angolare in gradi (dal mockup). */
  offset: number;
}

export const BANDS: Record<RiskLevel, Band> = {
  high: { inner: 0, outer: 22, preferred: 11, offset: 200 },
  medium: { inner: 22, outer: 37, preferred: 29.5, offset: 30 },
  low: { inner: 37, outer: 49.5, preferred: 43.2, offset: 38 },
};

/** Diametro del nodo nel mockup: 46px su 500px. */
export const MAX_NODE = 9.2;
/** Sotto questa misura (≈ 26px su 500px, ≈ 24px su un telefono) non si scende. */
export const MIN_NODE = 5.2;
const GAP = 1.12;
const EDGE = 0.6;

export interface PlacedNode {
  item: PortfolioItem;
  ring: RiskLevel;
  x: number;
  y: number;
  size: number;
}

interface Orbit {
  r: number;
  capacity: number;
}

function capacityAt(r: number, spacing: number): number {
  if (r < spacing / 2) return 1; // nodo al centro
  if (spacing >= 2 * r) return 1;
  return Math.max(1, Math.floor(Math.PI / Math.asin(spacing / (2 * r))));
}

/**
 * Orbite per n nodi nella fascia, in ordine di preferenza.
 * Se bastano, si usa la sola orbita del mockup; altrimenti si distribuiscono k orbite
 * equidistanti (distanza ≥ diametro del nodo) su tutta la fascia.
 */
export function orbitsFor(band: Band, size: number, n: number): Orbit[] {
  const spacing = size * GAP;
  const lo = band.inner === 0 ? 0 : band.inner + size / 2 + EDGE;
  const hi = band.outer - size / 2 - EDGE;
  const pref = hi < lo ? (band.inner + band.outer) / 2 : Math.min(Math.max(band.preferred, lo), hi);
  const single = [{ r: pref, capacity: capacityAt(pref, spacing) }];
  if (single[0].capacity >= n || hi <= lo) return single;
  const k = Math.floor((hi - lo) / spacing) + 1;
  if (k <= 1) return single;
  const radii = Array.from({ length: k }, (_, i) => lo + (i * (hi - lo)) / (k - 1));
  return radii
    .map((r) => ({ r, capacity: capacityAt(r, spacing) }))
    .sort((a, b) => Math.abs(a.r - band.preferred) - Math.abs(b.r - band.preferred));
}

function distribute(n: number, orbits: Orbit[], respectCapacity: boolean): number[] {
  // Si usano le orbite in ordine di preferenza finché la capienza basta, poi si ripartisce in proporzione.
  const used: Orbit[] = [];
  let cap = 0;
  for (const o of orbits) {
    if (cap >= n) break;
    used.push(o);
    cap += o.capacity;
  }
  const total = used.reduce((a, o) => a + o.capacity, 0);
  const counts = used.map((o) => Math.floor((n * o.capacity) / total));
  let rest = n - counts.reduce((a, b) => a + b, 0);
  // Il resto va alle orbite con più spazio libero, a partire dalla preferita.
  while (rest > 0) {
    let best = -1;
    let bestFree = -Infinity;
    counts.forEach((c, i) => {
      const free = used[i].capacity - c;
      if (free > bestFree) {
        bestFree = free;
        best = i;
      }
    });
    if (best < 0 || (respectCapacity && bestFree <= 0)) break;
    counts[best]++;
    rest--;
  }
  return orbits.map((_, i) => counts[i] ?? 0);
}

function fits(n: number, band: Band, size: number) {
  return orbitsFor(band, size, n).reduce((a, o) => a + o.capacity, 0) >= n;
}

/** Misura comune a tutti i nodi: la più grande che fa stare ogni anello. */
export function nodeSizeFor(counts: Record<RiskLevel, number>): number {
  let size = MAX_NODE;
  while (size > MIN_NODE) {
    if (RING_ORDER.every((ring) => fits(counts[ring], BANDS[ring], size))) return size;
    size = Math.max(MIN_NODE, size * 0.94);
  }
  return MIN_NODE;
}

export function layoutPortfolio(items: PortfolioItem[]): { nodes: PlacedNode[]; size: number } {
  const byRing: Record<RiskLevel, PortfolioItem[]> = { high: [], medium: [], low: [] };
  for (const it of items) if (it.riskLevel) byRing[it.riskLevel].push(it);
  const size = nodeSizeFor({ high: byRing.high.length, medium: byRing.medium.length, low: byRing.low.length });

  const nodes: PlacedNode[] = [];
  for (const ring of RING_ORDER) {
    const list = byRing[ring];
    if (list.length === 0) continue;
    const band = BANDS[ring];
    const orbits = orbitsFor(band, size, list.length);
    const respect = fits(list.length, band, size);
    const counts = distribute(list.length, orbits, respect);
    let idx = 0;
    orbits.forEach((o, oi) => {
      const c = counts[oi];
      for (let i = 0; i < c; i++) {
        const item = list[idx++];
        if (o.r === 0) {
          nodes.push({ item, ring, x: 50, y: 50, size });
          continue;
        }
        // Orbite successive sfalsate di mezzo passo per non allineare i nodi.
        const deg = band.offset + (oi % 2 ? 180 / c : 0) + (i * 360) / c;
        const a = (deg * Math.PI) / 180;
        nodes.push({ item, ring, x: 50 + o.r * Math.cos(a), y: 50 + o.r * Math.sin(a), size });
      }
    });
  }
  return { nodes, size };
}
