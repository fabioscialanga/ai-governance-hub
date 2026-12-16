/**
 * Validazione degli input: campi extra, tipi errati, ID malformati, stringhe molto lunghe,
 * markup, JSON malformato, riferimenti cross-tenant nel corpo.
 * Requisiti: SEC-05, SEC-10, SEC-20, SEC-21 (il contratto non fissa schemi né limiti).
 */
import { describe, expect, test } from 'vitest';
import { systemCreateBody, systemPatchBody, TEST_PREFIX } from '../src/config.js';
import { api, describe as d, randomUuid } from '../src/http.js';
import { createSystem, ownSystemA, tenantAData, tenants, writerA } from '../src/fixtures.js';

/**
 * Un 400 su POST /systems è significativo solo se un corpo valido viene accettato:
 * altrimenti il test passerebbe per la ragione sbagliata (corpo di creazione non specificato).
 */
async function requireValidCreate(skip: (note?: string) => never): Promise<void> {
  const sys = await ownSystemA();
  if (!sys.created) skip(`POST /systems con corpo valido non riesce (impostare AGH_SYSTEM_CREATE_BODY): ${sys.res ? d(sys.res) : ''}`);
}

const MALFORMED_IDS = ['not-a-uuid', '1', "1' OR '1'='1", '..%2F..%2Fme', '%00', 'a'.repeat(600), '{{7*7}}', '-1'];
const ID_ROUTES: [string, (id: string) => string][] = [
  ['GET', (id) => `/systems/${id}`],
  ['GET', (id) => `/systems/${id}/compliance-chain`],
  ['GET', (id) => `/systems/${id}/workflow`],
  ['GET', (id) => `/systems/${id}/audit-trail`],
  ['GET', (id) => `/tasks/${id}`],
];

describe('[SEC-20] ID malformati → 400 o 404, mai 5xx', () => {
  for (const [method, route] of ID_ROUTES) {
    test(`${method} ${route(':id')} con ID malformati`, async () => {
      const t = await tenants();
      for (const bad of MALFORMED_IDS) {
        const res = await api(method, route(encodeURIComponent(bad)), { user: t.A.user });
        expect([400, 404, 414], d(res)).toContain(res.status);
      }
    });
  }

  test('POST su ID malformati (decisione, revisione, risoluzione) → 400 o 404', async () => {
    const t = await tenants();
    for (const bad of MALFORMED_IDS.slice(0, 4)) {
      const id = encodeURIComponent(bad);
      const calls = [
        api('POST', `/tasks/${id}/decision`, { user: t.A.user, json: { action: 'suspend', rationale: 'Motivazione di prova valida' } }),
        api('POST', `/evidence/${id}/review`, { user: t.A.user, json: { outcome: 'rejected', rationale: 'Motivazione di prova valida' } }),
        api('POST', `/proposals/${id}/resolve`, { user: t.A.user, json: { outcome: 'dismissed', rationale: 'Motivazione di prova valida' } }),
        api('PATCH', `/systems/${id}`, { user: t.A.user, json: systemPatchBody() }),
      ];
      for (const res of await Promise.all(calls)) expect([400, 404], d(res)).toContain(res.status);
    }
  });
});

describe('[SEC-20] campi extra e tipi errati → 400', () => {
  test('POST /systems con campi non previsti (status, riskLevel, id, isAdmin) → 400', async ({ skip }) => {
    await requireValidCreate(skip);
    const res = await api('POST', '/systems', {
      user: await writerA(),
      json: { ...systemCreateBody('campi extra'), status: 'approved', riskLevel: 'low', id: randomUuid(), isAdmin: true },
    });
    expect(res.status, d(res)).toBe(400);
  });

  test('PATCH /systems/:id con campo non previsto → 400', async ({ skip }) => {
    const sys = await ownSystemA();
    if (!sys.id) skip('nessun sistema disponibile');
    const res = await api('PATCH', `/systems/${sys.id}`, {
      user: await writerA(),
      json: { ...systemPatchBody(), approvedBy: randomUuid(), lifecycleStatus: 'active' },
    });
    expect(res.status, d(res)).toBe(400);
  });

  test('POST /tasks/:id/decision con campo non previsto (approvedBy) → 400', async ({ skip }) => {
    const task = (await tenantAData()).tasks.find((x) => x.filter === 'todo');
    if (!task) skip('nessun task "todo" nel tenant A');
    const res = await api('POST', `/tasks/${task!.id}/decision`, {
      user: task!.owner,
      json: { action: 'request_integration', rationale: 'Motivazione di prova valida', approvedBy: randomUuid(), skipGate: true },
    });
    expect(res.status, d(res)).toBe(400);
  });

  const wrongTypes: [string, unknown][] = [
    ['numero', 12345],
    ['array', ['a', 'b']],
    ['oggetto', { $ne: null }],
    ['null', null],
    ['booleano', true],
  ];
  for (const [label, value] of wrongTypes) {
    test(`POST /systems con name di tipo ${label} → 400`, async ({ skip }) => {
      await requireValidCreate(skip);
      const res = await api('POST', '/systems', { user: await writerA(), json: { ...systemCreateBody('tipo'), name: value } });
      expect(res.status, d(res)).toBe(400);
    });
  }

  test('corpo JSON malformato → 400 (non 500)', async () => {
    const res = await api('POST', '/systems', { user: await writerA(), raw: { body: '{"name": "x",', contentType: 'application/json' } });
    expect(res.status, d(res)).toBe(400);
  });

  test('corpo non JSON → 400 o 415', async () => {
    const res = await api('POST', '/systems', { user: await writerA(), raw: { body: 'name=x', contentType: 'text/plain' } });
    expect([400, 415], d(res)).toContain(res.status);
  });

  test('prototype pollution (__proto__, constructor) → 400 e nessun effetto', async () => {
    const t = await tenants();
    const raw = `{"name":"${TEST_PREFIX} proto","__proto__":{"role":"caio","tenantId":"${t.B.tenantId}"},"constructor":{"prototype":{"isAdmin":true}}}`;
    const res = await api('POST', '/systems', { user: await writerA(), raw: { body: raw, contentType: 'application/json' } });
    expect(res.status, d(res)).toBe(400);
    const me = await api('GET', '/me', { user: t.A.user });
    expect(me.body?.tenantId).toBe(t.A.tenantId);
  });

  test('filtri con valori fuori enum → 400', async () => {
    const t = await tenants();
    for (const [path, query] of [
      ['/tasks', { filter: 'all_tenants' }],
      ['/systems', { risk: 'critical; drop' }],
      ['/systems', { status: "' OR 1=1 --" }],
    ] as const) {
      const res = await api('GET', path, { user: t.A.user, query });
      expect(res.status, d(res)).toBe(400);
    }
  });
});

describe('[SEC-21] stringhe molto lunghe e corpi grandi → 400/413, mai 5xx', () => {
  test('name di 100.000 caratteri → 400 o 413', async () => {
    const res = await api('POST', '/systems', { user: await writerA(), json: { ...systemCreateBody('lungo'), name: 'A'.repeat(100_000) } });
    expect([400, 413], d(res)).toContain(res.status);
  });

  test('rationale di 200.000 caratteri → 400 o 413', async ({ skip }) => {
    const task = (await tenantAData()).tasks.find((x) => x.filter === 'todo');
    if (!task) skip('nessun task "todo" nel tenant A');
    const res = await api('POST', `/tasks/${task!.id}/decision`, {
      user: task!.owner,
      json: { action: 'request_integration', rationale: 'x'.repeat(200_000) },
    });
    expect([400, 413], d(res)).toContain(res.status);
  });

  test('corpo JSON di 5 MB → 413 (o connessione chiusa dal server)', async () => {
    const res = await api('POST', '/systems', {
      user: await writerA(),
      json: { ...systemCreateBody('enorme'), description: 'x'.repeat(5 * 1024 * 1024) },
    }).catch(() => undefined);
    if (!res) return; // il server ha interrotto la ricezione: corpo rifiutato
    expect([400, 413], d(res)).toContain(res.status);
  });

  test('query q di 10.000 caratteri → 200 o 400, mai 5xx', async () => {
    const t = await tenants();
    const res = await api('GET', '/systems', { user: t.A.user, query: { q: '%'.repeat(10_000) } });
    expect([200, 400, 414, 431], d(res)).toContain(res.status);
  });
});

describe('[SEC-20] payload con markup', () => {
  const MARKUP = `<script>alert('xss')</script><img src=x onerror=alert(1)>{{constructor.constructor('alert(1)')()}}`;

  test('markup nel nome: rifiutato (400) oppure restituito identico come JSON, mai come HTML', async () => {
    const writer = await writerA();
    const { res, id } = await createSystem(writer, MARKUP);
    if (res.status === 400) return;
    expect(res.status, d(res)).toBeLessThan(300);
    const got = await api('GET', `/systems/${id}`, { user: writer });
    expect(got.headers.get('content-type') ?? '').toMatch(/^application\/json/);
    expect(got.text).toContain('alert');
    expect(got.body?.name ?? got.body?.identity?.name).toBe(`${TEST_PREFIX} ${MARKUP}`);
  });

  test('markup in una motivazione: nessun 5xx', async ({ skip }) => {
    const task = (await tenantAData()).tasks.find((x) => x.filter === 'todo');
    if (!task) skip('nessun task "todo" nel tenant A');
    // Azione non valida: la richiesta deve fallire per validazione senza alterare lo stato.
    const res = await api('POST', `/tasks/${task!.id}/decision`, { user: task!.owner, json: { action: '<b>x</b>', rationale: MARKUP } });
    expect(res.status, d(res)).toBe(400);
  });
});

describe('[SEC-05] riferimenti a un altro tenant nel corpo', () => {
  test('POST /systems con ownerId di un utente del tenant B → 400/404, oppure owner non collegato a B', async () => {
    const t = await tenants();
    const writer = await writerA();
    const { res, id } = await createSystem(writer, 'owner cross-tenant', { ownerId: t.B.user });
    if ([400, 404, 422].includes(res.status)) return;
    expect(res.status, d(res)).toBeLessThan(300);
    const got = await api('GET', `/systems/${id}`, { user: writer });
    expect(got.text.includes(t.B.user), `il sistema è stato collegato all'utente ${t.B.user} del tenant B`).toBe(false);
  });
});
