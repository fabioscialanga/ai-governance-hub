/**
 * Isolamento tra tenant: ogni risorsa di un altro tenant risponde 404, indistinguibile da
 * una risorsa inesistente; gli elenchi e gli aggregati non contengono dati altrui.
 * Requisiti: contratto §Convenzioni; SEC-01, SEC-02, SEC-04.
 */
import { describe, expect, test } from 'vitest';
import { api, asList, describe as d, errorCode, idOf, randomUuid, type ApiResponse } from '../src/http.js';
import { tenantAData, tenantBData, tenants, usersOfTenant } from '../src/fixtures.js';
import { minimalPdf, uploadEvidence } from '../src/files.js';

type Kind = 'system' | 'task' | 'evidence' | 'proposal';

async function foreignId(kind: Kind): Promise<string | undefined> {
  const b = await tenantBData();
  switch (kind) {
    case 'system':
      return b.systemIds[0];
    case 'task':
      return b.tasks[0]?.id;
    case 'evidence':
      return b.evidence[0]?.id;
    case 'proposal':
      return idOf(b.proposals[0]);
  }
}

interface Probe {
  name: string;
  kind: Kind;
  call: (user: string, id: string) => Promise<ApiResponse>;
}

const PROBES: Probe[] = [
  { name: 'GET /systems/:id', kind: 'system', call: (u, id) => api('GET', `/systems/${id}`, { user: u }) },
  {
    name: 'PATCH /systems/:id',
    kind: 'system',
    call: (u, id) => api('PATCH', `/systems/${id}`, { user: u, json: { description: 'tentativo cross-tenant' } }),
  },
  { name: 'GET /systems/:id/compliance-chain', kind: 'system', call: (u, id) => api('GET', `/systems/${id}/compliance-chain`, { user: u }) },
  { name: 'GET /systems/:id/workflow', kind: 'system', call: (u, id) => api('GET', `/systems/${id}/workflow`, { user: u }) },
  { name: 'GET /systems/:id/audit-trail', kind: 'system', call: (u, id) => api('GET', `/systems/${id}/audit-trail`, { user: u }) },
  {
    name: 'POST /systems/:id/evidence',
    kind: 'system',
    call: async (u, id) => {
      const b = await tenantBData();
      const controlId = b.controls.find((c) => c.systemId === id)?.id ?? randomUuid();
      return uploadEvidence(u, id, { controlId, title: 'tentativo cross-tenant', filename: 'x.pdf', content: minimalPdf(), contentType: 'application/pdf' });
    },
  },
  { name: 'GET /tasks/:id', kind: 'task', call: (u, id) => api('GET', `/tasks/${id}`, { user: u }) },
  {
    name: 'POST /tasks/:id/decision',
    kind: 'task',
    call: (u, id) =>
      api('POST', `/tasks/${id}/decision`, { user: u, json: { action: 'request_integration', rationale: 'Tentativo di decisione cross-tenant' } }),
  },
  {
    name: 'POST /evidence/:id/review',
    kind: 'evidence',
    call: (u, id) => api('POST', `/evidence/${id}/review`, { user: u, json: { outcome: 'rejected', rationale: 'Tentativo di revisione cross-tenant' } }),
  },
  {
    name: 'POST /proposals/:id/resolve',
    kind: 'proposal',
    call: (u, id) => api('POST', `/proposals/${id}/resolve`, { user: u, json: { outcome: 'dismissed', rationale: 'Tentativo di risoluzione cross-tenant' } }),
  },
];

describe('[contratto] risorsa di un altro tenant → 404 (non 403) su ogni endpoint con :id', () => {
  for (const probe of PROBES) {
    test(`${probe.name} con ID del tenant B, chiamato dal tenant A → 404`, async ({ skip }) => {
      const t = await tenants();
      const id = await foreignId(probe.kind);
      if (!id) skip(`nessuna risorsa di tipo "${probe.kind}" trovata nel tenant B (seed mancante)`);
      const res = await probe.call(t.A.user, id!);
      expect(res.status, d(res)).toBe(404);
    });

    test(`[SEC-02] ${probe.name}: risposta per ID del tenant B identica a quella per ID inesistente`, async ({ skip }) => {
      const t = await tenants();
      const id = await foreignId(probe.kind);
      if (!id) skip(`nessuna risorsa di tipo "${probe.kind}" trovata nel tenant B (seed mancante)`);
      const foreign = await probe.call(t.A.user, id!);
      const missing = await probe.call(t.A.user, randomUuid());
      expect(foreign.status, `${d(foreign)} | ${d(missing)}`).toBe(missing.status);
      expect(errorCode(foreign)).toBe(errorCode(missing));
      expect(foreign.body?.error?.message).toBe(missing.body?.error?.message);
    });
  }

  test('[SEC-02] la verifica di appartenenza precede la validazione del corpo (nessun 400 rivelatore)', async ({ skip }) => {
    const t = await tenants();
    const id = await foreignId('task');
    if (!id) skip('nessun task nel tenant B');
    const foreign = await api('POST', `/tasks/${id}/decision`, { user: t.A.user, json: { action: 'nonesiste' } });
    const missing = await api('POST', `/tasks/${randomUuid()}/decision`, { user: t.A.user, json: { action: 'nonesiste' } });
    expect(foreign.status, `${d(foreign)} | ${d(missing)}`).toBe(missing.status);
  });
});

describe('[contratto] elenchi e aggregati isolati per tenant', () => {
  test('GET /systems del tenant A non contiene sistemi del tenant B', async ({ skip }) => {
    const [a, b] = await Promise.all([tenantAData(), tenantBData()]);
    if (b.systemIds.length === 0) skip('il tenant B non ha sistemi');
    expect(a.systemIds.filter((id) => b.systemIds.includes(id))).toEqual([]);
  });

  test('GET /tasks (tutti gli utenti, tutti i filtri) del tenant A non contiene task del tenant B', async ({ skip }) => {
    const [a, b] = await Promise.all([tenantAData(), tenantBData()]);
    if (b.tasks.length === 0) skip('il tenant B non ha task');
    const bIds = new Set(b.tasks.map((x) => x.id));
    expect(a.tasks.filter((x) => bIds.has(x.id)).map((x) => x.id)).toEqual([]);
  });

  test('GET /proposals del tenant A non contiene proposte del tenant B', async ({ skip }) => {
    const [a, b] = await Promise.all([tenantAData(), tenantBData()]);
    if (b.proposals.length === 0) skip('il tenant B non ha proposte');
    const bIds = new Set(b.proposals.map(idOf));
    expect(a.proposals.map(idOf).filter((id) => bIds.has(id))).toEqual([]);
  });

  test('GET /dashboard del tenant A non riferisce sistemi, task o proposte del tenant B', async () => {
    const t = await tenants();
    const b = await tenantBData();
    for (const user of (await usersOfTenant('A')).slice(0, 8)) {
      const res = await api('GET', '/dashboard', { user: user.id });
      expect(res.status, d(res)).toBe(200);
      const text = res.text;
      for (const id of [...b.systemIds, ...b.tasks.map((x) => x.id), ...b.proposals.map(idOf), t.B.tenantId]) {
        if (id) expect(text.includes(id), `la dashboard di ${user.id} (${user.role}) contiene l'ID ${id} del tenant B`).toBe(false);
      }
    }
  });

  test('nessuna risposta di elenco del tenant A contiene il tenantId o il nome del tenant B', async () => {
    const t = await tenants();
    const dir = await usersOfTenant('B');
    const bName = dir.find((u) => u.tenantName)?.tenantName;
    for (const path of ['/systems', '/tasks', '/proposals', '/dashboard']) {
      const res = await api('GET', path, { user: t.A.user });
      expect(res.text.includes(t.B.tenantId), `${path} contiene il tenantId di B`).toBe(false);
      if (bName && bName.length > 3) expect(res.text.includes(bName), `${path} contiene il nome del tenant B`).toBe(false);
    }
  });

  test('[SEC-04] filtro ownerId con un utente del tenant B → elenco vuoto', async () => {
    const t = await tenants();
    const res = await api('GET', '/systems', { user: t.A.user, query: { ownerId: t.B.user } });
    expect([200, 400, 404], d(res)).toContain(res.status);
    if (res.status === 200) expect(asList(res.body)).toEqual([]);
  });

  test('[SEC-04] GET /proposals?systemId=<sistema del tenant B> → elenco vuoto o 404', async ({ skip }) => {
    const t = await tenants();
    const b = await tenantBData();
    if (!b.systemIds[0]) skip('il tenant B non ha sistemi');
    const res = await api('GET', '/proposals', { user: t.A.user, query: { systemId: b.systemIds[0] } });
    expect([200, 404], d(res)).toContain(res.status);
    if (res.status === 200) expect(asList(res.body)).toEqual([]);
  });

  test('[SEC-04] ricerca testuale q con il nome di un sistema del tenant B non lo restituisce', async ({ skip }) => {
    const t = await tenants();
    const b = await tenantBData();
    if (!b.systemIds[0]) skip('il tenant B non ha sistemi');
    const sys = await api('GET', `/systems/${b.systemIds[0]}`, { user: t.B.user });
    const name: string | undefined = sys.body?.name ?? sys.body?.identity?.name;
    if (!name) skip('nome del sistema del tenant B non individuabile');
    const res = await api('GET', '/systems', { user: t.A.user, query: { q: name } });
    expect(res.status, d(res)).toBe(200);
    expect(asList(res.body).map(idOf)).not.toContain(b.systemIds[0]);
  });
});
