/**
 * audit-0.10.3 (voce 25): ciò che un elenco mostra si apre. Per ogni risorsa con elenco e dettaglio, con ogni persona
 * del seed (entrambe le organizzazioni), ogni riga che l'elenco mostra deve aprirsi nel dettaglio (niente 404/403).
 * Una riga che dichiara `canOpen: false` è ammessa (l'elenco stesso dice che non si apre) ma resta contata.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, TEST_ADMIN_DB, TEST_STORAGE, USER } from './helpers.js';
import { upgradeVendors } from '../src/seed/vendors-demo.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { upgradeAssurance } from '../src/seed/assurance-demo.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = await freshApp();
  await upgradeVendors(TEST_ADMIN_DB, TEST_STORAGE);
  await upgradeOversight(TEST_ADMIN_DB, TEST_STORAGE);
  await upgradeAssurance(TEST_ADMIN_DB, TEST_STORAGE);
}, 240_000);
afterAll(async () => {
  await app?.close();
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Raccoglie, ovunque nel corpo, gli oggetti con `id` dentro gli array con uno dei nomi indicati (o il corpo se è un array). */
function rowsOf(body: unknown, keys: string[] | null): { id: string; canOpen?: boolean }[] {
  const out: { id: string; canOpen?: boolean }[] = [];
  const take = (arr: unknown[]) => {
    for (const x of arr) if (x && typeof x === 'object' && typeof (x as any).id === 'string' && UUID.test((x as any).id)) out.push(x as any);
  };
  if (keys === null) {
    if (Array.isArray(body)) take(body);
    else if (body && Array.isArray((body as any).items)) take((body as any).items);
    return out;
  }
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (keys.includes(k) && Array.isArray(x)) take(x);
        walk(x);
      }
    }
  };
  walk(body);
  return out;
}

type Resource = { name: string; lists: string[]; keys: string[] | null; detail: (id: string) => string; idOf?: (r: any) => string };
const RESOURCES: Resource[] = [
  { name: 'impieghi', lists: ['/systems'], keys: null, detail: (id) => `/systems/${id}` },
  { name: 'incidenti', lists: ['/incidents?status=all&limit=100'], keys: null, detail: (id) => `/incidents/${id}` },
  { name: 'azioni', lists: ['/actions?filter=all', '/actions?filter=mine'], keys: null, detail: (id) => `/actions/${id}` },
  { name: 'attività', lists: ['/tasks?filter=todo&limit=200', '/tasks?filter=waiting&limit=200', '/tasks?filter=done&limit=200'], keys: null, detail: (id) => `/tasks/${id}` },
  { name: 'fornitori', lists: ['/vendors'], keys: null, detail: (id) => `/vendors/${id}` },
  { name: 'sessioni del Wizard', lists: ['/wizard/sessions'], keys: null, detail: (id) => `/wizard/sessions/${id}` },
  { name: 'punti decisionali', lists: ['/oversight'], keys: ['points'], detail: (id) => `/decision-points/${id}` },
  { name: 'verifiche', lists: ['/audit/overview'], keys: ['engagements', 'closedEngagements'], detail: (id) => `/audit/engagements/${id}` },
  { name: 'rilievi', lists: ['/audit/overview'], keys: ['findings'], detail: (id) => `/audit/findings/${id}` },
  { name: 'piani di verifica', lists: ['/audit/plans'], keys: null, detail: (id) => `/audit/plans/${id}` },
];

describe('elenco e dettaglio coerenti (generato su tutte le risorse e tutte le persone del seed)', () => {
  it('ogni riga di un elenco si apre nel dettaglio', async () => {
    const problems: string[] = [];
    const declared: string[] = [];
    let checked = 0;
    const per = new Map<string, number>();
    for (const [who, userId] of Object.entries(USER)) {
      for (const r of RESOURCES) {
        const seen = new Map<string, boolean | undefined>();
        for (const url of r.lists) {
          const l = await call(app, 'GET', url, userId);
          if (l.status !== 200) continue; // l'elenco non è per questo ruolo: niente da aprire
          for (const row of rowsOf(l.body, r.keys)) if (!seen.has(row.id)) seen.set(row.id, row.canOpen);
        }
        for (const [id, canOpen] of seen) {
          const d = await call(app, 'GET', r.detail(id), userId);
          checked++;
          per.set(r.name, (per.get(r.name) ?? 0) + 1);
          if (d.status === 200) continue;
          if (canOpen === false) declared.push(`${r.name} · ${who}: ${d.status}`);
          else problems.push(`${r.name} · ${who} · ${id}: elenco sì, dettaglio ${d.status}`);
        }
      }
    }
    // eslint-disable-next-line no-console
    if (declared.length) console.info(`righe dichiarate non apribili (canOpen: false): ${declared.length}`);
    expect(checked).toBeGreaterThan(200);
    // ogni risorsa ha davvero righe provate (l'estrazione dall'elenco funziona)
    for (const r of RESOURCES) expect(per.get(r.name) ?? 0, r.name).toBeGreaterThan(0);
    expect(problems).toEqual([]);
  }, 600_000);
});
