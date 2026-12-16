/**
 * Fase 18 — accesso vero (contratto auth-0.1.1, `docs/contratto-api-auth.md`). Black-box contro un backend in modalità
 * dimostrativa (ambiente dedicato 3100, seed di sviluppo con le credenziali finte dei mock). Verifica che l'accesso
 * vero conviva con X-Demo-User e rispetti cookie, CSRF, risposte non rivelatrici e assenza di cache.
 */
import { describe, expect, test } from 'vitest';
import { config } from '../src/config.js';
import { api, describe as d, errorCode, randomUuid } from '../src/http.js';

const DEMO_PASSWORD = 'Accesso-Demo-2026';
const CHIARA = 'chiara.bassi@alfa.example';
const FSERRA_ID = '20000000-0000-4000-8000-000000000001';

type Raw = { status: number; headers: Headers; body: any; text: string };
async function raw(method: string, path: string, o: { cookie?: string; csrf?: string; json?: unknown; headers?: Record<string, string> } = {}): Promise<Raw> {
  const headers: Record<string, string> = { accept: 'application/json', ...(o.headers ?? {}) };
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers['x-csrf-token'] = o.csrf;
  if (o.json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(config.baseUrl + path, { method, headers, body: o.json !== undefined ? JSON.stringify(o.json) : undefined, redirect: 'manual' });
  const text = await res.text();
  let body: any;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  return { status: res.status, headers: res.headers, body, text };
}
const show = (r: Raw) => `${r.status} ${r.text.slice(0, 300)}`;

async function loginChiara() {
  const r = await raw('POST', '/auth/login', { json: { email: CHIARA, password: DEMO_PASSWORD } });
  expect(r.status, show(r)).toBe(200);
  const setCookie = r.headers.getSetCookie().find((c) => /agh_session=/.test(c));
  expect(setCookie, 'Set-Cookie di sessione').toBeTruthy();
  const cookie = setCookie!.split(';')[0];
  const s = await raw('GET', '/auth/session', { cookie });
  expect(s.status, show(s)).toBe(200);
  return { cookie, setCookie: setCookie!, csrf: s.body.csrfToken as string, session: s.body };
}

describe('[auth-0.1.1] configurazione e compatibilità', () => {
  test('GET /auth/config risponde 200 con demoMode e politica della password; Cache-Control: no-store', async () => {
    const r = await raw('GET', '/auth/config');
    expect(r.status, show(r)).toBe(200);
    expect(typeof r.body.demoMode).toBe('boolean');
    expect(r.body.passwordPolicy.minLength).toBeGreaterThanOrEqual(8);
    expect(r.headers.get('cache-control')).toContain('no-store');
  });

  test('in modalità dimostrativa X-Demo-User funziona come prima', async () => {
    const cfg = await raw('GET', '/auth/config');
    const me = await api('GET', '/me', { user: FSERRA_ID });
    if (cfg.body.demoMode) expect(me.status, d(me)).toBe(200);
    else expect(me.status, d(me)).toBe(401);
  });
});

describe('[auth-0.1.1] accesso e sessione', () => {
  test('cookie di sessione HttpOnly, SameSite=Lax, Path=/; sessione con csrfToken; /me con authMethod password', async () => {
    const s = await loginChiara();
    expect(s.setCookie).toMatch(/HttpOnly/);
    expect(s.setCookie).toMatch(/SameSite=Lax/);
    expect(s.setCookie).toMatch(/Path=\//);
    expect(s.session.user.email).toBe(CHIARA);
    expect(s.session.csrfToken.length).toBeGreaterThanOrEqual(32);
    const me = await raw('GET', '/me', { cookie: s.cookie });
    expect(me.status, show(me)).toBe(200);
    expect(me.body.authMethod).toBe('password');
  });

  test('e-mail inesistente e password sbagliata: stessa risposta 401 INVALID_CREDENTIALS, nessun cookie', async () => {
    const a = await raw('POST', '/auth/login', { json: { email: `nessuno-${randomUuid()}@alfa.example`, password: 'Una-password-qualsiasi' } });
    const b = await raw('POST', '/auth/login', { json: { email: 'roberto.lombardi@alfa.example', password: `Sbagliata-${randomUuid()}` } });
    expect(a.status, show(a)).toBe(401);
    expect(b.status, show(b)).toBe(401);
    expect(a.body).toEqual(b.body);
    expect(errorCode(a as any)).toBe('INVALID_CREDENTIALS');
    expect(a.headers.getSetCookie()).toHaveLength(0);
  });

  test('CSRF: uscita con il cookie senza token → 403 CSRF_INVALID; con il token → 204 e sessione chiusa', async () => {
    const s = await loginChiara();
    const no = await raw('POST', '/auth/logout', { cookie: s.cookie });
    expect(no.status, show(no)).toBe(403);
    expect(no.body.error.code).toBe('CSRF_INVALID');
    const cross = await raw('POST', '/auth/logout', { cookie: s.cookie, csrf: s.csrf, headers: { origin: 'https://evil.example' } });
    expect(cross.status, show(cross)).toBe(403);
    const ok = await raw('POST', '/auth/logout', { cookie: s.cookie, csrf: s.csrf });
    expect(ok.status, show(ok)).toBe(204);
    expect((await raw('GET', '/me', { cookie: s.cookie })).status).toBe(401);
  });

  test('password dimenticata: sempre 204', async () => {
    const r = await raw('POST', '/auth/password/forgot', { json: { email: `chi-${randomUuid().slice(0, 8)}@alfa.example` } });
    expect(r.status, show(r)).toBe(204);
  });

  test('collegamento sconosciuto → 404; nessuna cache', async () => {
    const r = await raw('GET', `/auth/password/token/${randomUuid()}`);
    expect(r.status, show(r)).toBe(404);
    expect(r.headers.get('cache-control')).toContain('no-store');
  });

  test('amministrazione degli accessi: con X-Demo-User → 403, senza identità → 401, non admin → 403', async () => {
    expect((await api('GET', '/users', { user: FSERRA_ID })).status).toBe(403);
    expect((await api('GET', '/users', { user: null })).status).toBe(401);
    const s = await loginChiara();
    expect((await raw('GET', '/users', { cookie: s.cookie })).status).toBe(403);
  });
});
