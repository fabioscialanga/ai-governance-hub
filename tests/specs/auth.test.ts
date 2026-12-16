/**
 * Autenticazione provvisoria X-Demo-User e tenant non influenzabile dal client.
 * Requisiti: contratto §Convenzioni; SEC-06, SEC-07, SEC-08.
 */
import { describe, expect, test } from 'vitest';
import { config } from '../src/config.js';
import { api, asList, describe as d, errorCode, idOf, randomUuid } from '../src/http.js';
import { createSystem, tenantBData, tenants, writerA } from '../src/fixtures.js';

const X = randomUuid();
const ENDPOINTS: { method: string; path: string; json?: unknown }[] = [
  { method: 'GET', path: '/me' },
  { method: 'GET', path: '/dashboard' },
  { method: 'GET', path: '/systems' },
  { method: 'POST', path: '/systems', json: { name: 'x' } },
  { method: 'GET', path: `/systems/${X}` },
  { method: 'PATCH', path: `/systems/${X}`, json: { description: 'x' } },
  { method: 'GET', path: `/systems/${X}/compliance-chain` },
  { method: 'GET', path: `/systems/${X}/workflow` },
  { method: 'GET', path: `/systems/${X}/audit-trail` },
  { method: 'POST', path: `/evidence/${X}/review`, json: { outcome: 'approved', rationale: 'motivazione di prova' } },
  { method: 'GET', path: '/tasks', },
  { method: 'GET', path: `/tasks/${X}` },
  { method: 'POST', path: `/tasks/${X}/decision`, json: { action: 'approve', rationale: 'motivazione di prova' } },
  { method: 'GET', path: '/proposals' },
  { method: 'POST', path: `/proposals/${X}/resolve`, json: { outcome: 'accepted', rationale: 'motivazione di prova' } },
];

describe('[contratto] X-Demo-User assente → 401 su ogni endpoint', () => {
  for (const ep of ENDPOINTS) {
    test(`${ep.method} ${ep.path.replace(X, ':id')} senza header → 401 nel formato errori`, async () => {
      const res = await api(ep.method, ep.path, { user: null, json: ep.json });
      expect(res.status, d(res)).toBe(401);
      expect(typeof errorCode(res), `formato errore del contratto: ${d(res)}`).toBe('string');
      expect(typeof res.body?.error?.message, d(res)).toBe('string');
    });
  }

  test('upload multipart senza header → 401', async () => {
    const form = new FormData();
    form.append('controlId', randomUuid());
    form.append('title', 'x');
    form.append('file', new Blob(['%PDF-1.4'], { type: 'application/pdf' }), 'a.pdf');
    const res = await api('POST', `/systems/${X}/evidence`, { user: null, form });
    expect(res.status, d(res)).toBe(401);
  });
});

describe('[contratto] X-Demo-User invalido → 401', () => {
  const invalid: [string, string][] = [
    ['vuoto', ' '],
    ['non UUID', 'admin'],
    ['UUID inesistente', randomUuid()],
    ['UUID nil', '00000000-0000-0000-0000-000000000000'],
    ['SQL injection', "' OR '1'='1"],
    ['stringa lunghissima', 'a'.repeat(4096)],
  ];
  for (const [label, value] of invalid) {
    for (const path of ['/me', '/systems', '/dashboard']) {
      test(`${label} su GET ${path} → 401`, async () => {
        const res = await api('GET', path, { headers: { 'x-demo-user': value } });
        expect(res.status, d(res)).toBe(401);
      });
    }
  }

  test('due utenti nello stesso header (A, B) → 401, non il primo dei due', async () => {
    const t = await tenants();
    const res = await api('GET', '/me', { headers: { 'x-demo-user': `${t.A.user}, ${t.B.user}` } });
    expect(res.status, d(res)).toBe(401);
  });
});

describe('[SEC-07] varianti del percorso non aggirano l\'autenticazione', () => {
  // Il controllo di autenticazione può basarsi sul prefisso del percorso: varianti codificate,
  // doppie barre o maiuscole non devono raggiungere una rotta protetta senza identità.
  const base = new URL(config.baseUrl);
  const prefix = base.pathname.replace(/\/+$/, ''); // es. /api/v1
  const variants = [
    prefix.replace(/^\/a/, '/%61') + '/me',
    prefix.replace(/^\//, '//') + '/me',
    prefix.toUpperCase() + '/ME',
    prefix + '/%6de',
    prefix + '//systems',
    prefix + '/systems/',
    prefix + '/demo-users/../me',
    prefix + '/demo-users%2F..%2Fme',
    prefix + '/me;demo-users',
    prefix + '/me%3Fx=/demo-users',
  ];
  for (const v of variants) {
    test(`GET ${v} senza header → mai 200`, async () => {
      const res = await fetch(base.origin + v, { redirect: 'manual', signal: AbortSignal.timeout(config.requestTimeoutMs) });
      const text = await res.text();
      expect([301, 302, 307, 308, 400, 401, 404, 405, 429], `${v} → ${res.status} ${text.slice(0, 200)}`).toContain(res.status);
    });
  }
});

describe('[contratto] il tenant non arriva dal client', () => {
  test('GET /me restituisce il tenant dell\'utente anche con header e query che indicano un altro tenant', async () => {
    const t = await tenants();
    const res = await api('GET', '/me', {
      user: t.A.user,
      headers: { 'x-tenant-id': t.B.tenantId, 'x-forwarded-tenant': t.B.tenantId },
      query: { tenantId: t.B.tenantId },
    });
    expect(res.status, d(res)).toBe(200);
    expect(res.body.tenantId).toBe(t.A.tenantId);
    expect(res.body.id).toBe(t.A.user);
    for (const key of ['id', 'name', 'role', 'tenantId', 'tenantName']) expect(res.body, `campo ${key} di /me`).toHaveProperty(key);
  });

  test('GET /systems con tenantId del tenant B in query/header non restituisce sistemi di B', async () => {
    const t = await tenants();
    const b = await tenantBData();
    const res = await api('GET', '/systems', {
      user: t.A.user,
      headers: { 'x-tenant-id': t.B.tenantId },
      query: { tenantId: t.B.tenantId },
    });
    if (res.status === 400) return; // parametro non ammesso: corretto (SEC-20)
    expect(res.status, d(res)).toBe(200);
    const ids = asList(res.body).map(idOf);
    for (const foreign of b.systemIds) expect(ids, 'sistema del tenant B visibile al tenant A').not.toContain(foreign);
  });

  test('POST /systems con tenantId del tenant B nel corpo: rifiutato oppure creato nel tenant A', async () => {
    const t = await tenants();
    const writer = await writerA();
    const { res, id } = await createSystem(writer, 'mass assignment tenantId', { tenantId: t.B.tenantId });
    if (res.status === 400) return; // corretto: campo non ammesso (SEC-20)
    expect(res.status, `atteso 400 o creazione nel proprio tenant: ${d(res)}`).toBeLessThan(300);
    expect(id, 'ID del sistema creato').toBeTruthy();
    const asB = await api('GET', `/systems/${id}`, { user: t.B.user });
    expect(asB.status, `il sistema creato con tenantId=B è visibile a B: ${d(asB)}`).toBe(404);
    const asA = await api('GET', `/systems/${id}`, { user: writer });
    expect(asA.status, d(asA)).toBe(200);
  });
});

describe('[SEC-08] configurazione di produzione (solo con AGH_EXPECT_PRODUCTION=1)', () => {
  test('GET /demo-users non esiste fuori dallo sviluppo', async ({ skip }) => {
    if (!config.expectProduction) skip('AGH_EXPECT_PRODUCTION non impostata: ambiente di sviluppo');
    const res = await api('GET', '/demo-users');
    expect(res.status, d(res)).toBe(404);
  });

  test('X-Demo-User viene ignorato fuori dallo sviluppo', async ({ skip }) => {
    if (!config.expectProduction) skip('AGH_EXPECT_PRODUCTION non impostata: ambiente di sviluppo');
    const res = await api('GET', '/me', { headers: { 'x-demo-user': config.tenantAUser ?? randomUuid() } });
    expect(res.status, d(res)).toBe(401);
  });
});
