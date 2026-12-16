/**
 * Superficie HTTP: header di sicurezza, errori senza dettagli interni, CORS, rate limiting.
 * Requisiti: SEC-10, SEC-11, SEC-13, SEC-19.
 */
import { describe, expect, test } from 'vitest';
import { config } from '../src/config.js';
import { api, describe as d } from '../src/http.js';
import { tenants } from '../src/fixtures.js';

const LEAK_RE = /(\bat [\w.<>]+ \(|node_modules|\.ts:\d+|\.js:\d+:\d+|stack|SELECT\s.+\sFROM|postgres|drizzle|ECONNREFUSED|relation ".*" does not exist|postgres:\/\/|DATABASE_URL|API_KEY|process\.env)/i;

describe('[SEC-11] header delle risposte API', () => {
  test('GET /me: JSON, nosniff, no-store, nessun X-Powered-By', async () => {
    const t = await tenants();
    const res = await api('GET', '/me', { user: t.A.user });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') ?? '').toMatch(/^application\/json/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control') ?? '', 'Cache-Control: no-store atteso sulle API autenticate').toMatch(/no-store/);
    expect(res.headers.get('x-powered-by')).toBeNull();
    expect(res.headers.get('server') ?? '', 'header Server con versione').not.toMatch(/\d+\.\d+/);
  });

  test('le risposte di errore sono JSON con nosniff', async () => {
    const res = await api('GET', '/me', { user: null });
    expect(res.headers.get('content-type') ?? '').toMatch(/^application\/json/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('[SEC-10] errori senza dettagli interni', () => {
  test('rotta inesistente → 404 nel formato del contratto', async () => {
    const t = await tenants();
    const res = await api('GET', '/non-esiste-davvero', { user: t.A.user });
    expect(res.status).toBe(404);
    expect(typeof res.body?.error?.code, d(res)).toBe('string');
    expect(res.text).not.toMatch(LEAK_RE);
  });

  test('JSON malformato, ID malformato e tipi errati non rivelano stack, SQL o percorsi', async () => {
    const t = await tenants();
    const responses = await Promise.all([
      api('POST', '/systems', { user: t.A.user, raw: { body: '{"name":', contentType: 'application/json' } }),
      api('GET', `/systems/${encodeURIComponent("1' OR '1'='1")}`, { user: t.A.user }),
      api('GET', '/systems/00000000-0000-0000-0000-00000000000g', { user: t.A.user }),
      api('POST', '/tasks/x/decision', { user: t.A.user, json: { action: 1, rationale: [] } }),
      api('GET', '/systems', { user: t.A.user, query: { risk: "'" } }),
    ]);
    for (const res of responses) {
      expect(res.status, d(res)).toBeLessThan(500);
      expect(res.text, d(res)).not.toMatch(LEAK_RE);
      expect(typeof res.body?.error?.message, `formato errore: ${d(res)}`).toBe('string');
    }
  });

  test('ID lunghissimo (414): risposta nel formato errori del contratto, senza eco dell\'URL', async () => {
    const t = await tenants();
    const res = await api('GET', `/systems/${'a'.repeat(700)}`, { user: t.A.user });
    expect([400, 404, 414], d(res)).toContain(res.status);
    expect(typeof res.body?.error?.code, `formato errore: ${d(res)}`).toBe('string');
    expect(typeof res.body?.error?.message).toBe('string');
    expect(res.text, "la risposta riporta l'URL richiesto").not.toContain('a'.repeat(100));
  });

  test('header enormi (431): risposta nel formato errori del contratto', async () => {
    const t = await tenants();
    const res = await api('GET', '/me', { user: t.A.user, headers: { 'x-filler': 'a'.repeat(20_000) } }).catch(() => undefined);
    if (!res) return; // connessione chiusa dal server: accettabile
    expect([400, 431], d(res)).toContain(res.status);
    if (res.status === 431) expect(typeof res.body?.error?.code, `formato errore: ${d(res)}`).toBe('string');
  });

  test('metodi TRACE/TRACK non abilitati', async () => {
    const t = await tenants();
    for (const method of ['TRACE', 'TRACK']) {
      const res = await api(method, '/me', { user: t.A.user }).catch(() => undefined);
      if (res) expect([400, 404, 405, 501], d(res)).toContain(res.status);
    }
  });
});

describe('[SEC-13] CORS', () => {
  test('origine non ammessa: nessun Access-Control-Allow-Origin per quell\'origine né "*" con credenziali', async () => {
    const t = await tenants();
    const evil = 'https://evil.example';
    const res = await api('GET', '/me', { user: t.A.user, headers: { origin: evil } });
    const acao = res.headers.get('access-control-allow-origin');
    expect(acao, 'origine arbitraria riflessa').not.toBe(evil);
    if (acao === '*') expect(res.headers.get('access-control-allow-credentials')).not.toBe('true');
  });

  test('preflight da origine non ammessa non autorizza X-Demo-User', async () => {
    const res = await api('OPTIONS', '/systems', {
      headers: {
        origin: 'https://evil.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'x-demo-user,content-type',
      },
    });
    expect(res.headers.get('access-control-allow-origin')).not.toBe('https://evil.example');
    expect(res.headers.get('access-control-allow-origin')).not.toBe('*');
  });
});

describe('[SEC-19] rate limiting (solo con AGH_TEST_RATE_LIMIT=1)', () => {
  test(`${config.rateLimitRequests} richieste rapide → almeno un 429 con Retry-After`, async ({ skip }) => {
    if (!config.testRateLimit) skip('AGH_TEST_RATE_LIMIT non impostata (requisito PROD)');
    const t = await tenants();
    let limited: Awaited<ReturnType<typeof api>> | undefined;
    for (let i = 0; i < config.rateLimitRequests && !limited; i += 20) {
      const batch = await Promise.all(Array.from({ length: 20 }, () => api('GET', '/me', { user: t.A.user, noRetry: true })));
      limited = batch.find((r) => r.status === 429);
    }
    expect(limited, 'nessun 429 ricevuto').toBeDefined();
    expect(limited!.headers.get('retry-after')).toBeTruthy();
  });
});
