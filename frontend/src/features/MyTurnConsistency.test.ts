import { describe, expect, it } from 'vitest';
import { USERS } from '../mocks/data';
import { isMyTurn } from '../lib/myTurn';

/**
 * «Tocca a te» deve dire la stessa cosa in lista e nel dettaglio, per ogni persona e ogni pratica dei dati finti.
 * Nel dettaglio «tocca a te» = c'è un passo con un pulsante per chi guarda (azione principale) e non è in sola lettura.
 */
const get = async (user: string, path: string) => {
  const r = await fetch(`http://localhost/api/v1${path}`, { headers: { 'X-Demo-User': user } });
  return { status: r.status, body: r.status < 300 ? await r.json() : null };
};
const itemsOf = (b: unknown): Record<string, unknown>[] => (Array.isArray(b) ? b : (b as { items?: unknown[] })?.items ?? []) as Record<string, unknown>[];

describe('«Tocca a te» uguale in lista e dettaglio (tutti i dati finti)', () => {
  it('Incidenti: la lista dice «tocca a te» solo se il dettaglio ha un passo per te', async () => {
    const mismatches: string[] = [];
    let checked = 0;
    for (const u of USERS) {
      const list = await get(u.id, '/incidents?status=open');
      if (list.status !== 200) continue;
      for (const row of itemsOf(list.body)) {
        const d = await get(u.id, `/incidents/${row.id}`);
        if (d.status !== 200) continue;
        checked++;
        const detail = d.body as { myTurn: boolean; readOnly: boolean; nextStep: { primaryAction: unknown } | null };
        const detailMine = !detail.readOnly && !!detail.nextStep?.primaryAction;
        if (isMyTurn(row as { myTurn: boolean }) !== detailMine || isMyTurn(detail) !== detailMine) mismatches.push(`${u.name} · ${row.title}: lista ${String(row.myTurn)}, dettaglio ${String(detailMine)}`);
      }
    }
    expect(checked).toBeGreaterThan(5);
    expect(mismatches).toEqual([]);
  });

  it('Iniziative: stessa regola in lista e dettaglio', async () => {
    const mismatches: string[] = [];
    let checked = 0;
    for (const u of USERS) {
      const list = await get(u.id, '/initiatives');
      if (list.status !== 200) continue;
      for (const row of itemsOf(list.body)) {
        const d = await get(u.id, `/initiatives/${row.id}`);
        if (d.status !== 200) continue;
        checked++;
        if (isMyTurn(row) !== isMyTurn(d.body)) mismatches.push(`${u.name} · ${String(row.title)}`);
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(mismatches).toEqual([]);
  });

  it('Usi non autorizzati: il caso in lista «tocca a te» ha nel dettaglio un passo per te, e viceversa', async () => {
    const mismatches: string[] = [];
    let checked = 0;
    for (const u of USERS) {
      const o = await get(u.id, '/shadow-ai');
      if (o.status !== 200) continue;
      for (const row of (o.body as { cases: Record<string, unknown>[] }).cases ?? []) {
        const d = await get(u.id, `/shadow-ai/cases/${row.id}`);
        if (d.status !== 200) continue;
        checked++;
        const detailMine = !!(d.body as { nextStep?: { primaryAction?: unknown } }).nextStep?.primaryAction;
        if (isMyTurn(row) !== detailMine) mismatches.push(`${u.name} · ${String(row.toolName)}: lista ${String(row.myTurn)}, dettaglio ${String(detailMine)}`);
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(mismatches).toEqual([]);
  });
});
