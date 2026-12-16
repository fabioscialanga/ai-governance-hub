/**
 * Terzo giro di riprova (auth-0.1.3): correzioni di T-165…T-169, anti-CSRF con `challengeId`, `recordedAt` nella storia
 * dei fornitori. Difetti nuovi da T-170. Rapporto: `docs/sicurezza/06-verifica-owasp.md` §0.
 *
 * Istanza 3100 subito dopo `sec-env.ps1 seed` + `start` (limite per indirizzo alzato, finestra di riautenticazione
 * predefinita). I test marcati `[FINESTRA-BREVE]` richiedono l'istanza avviata con `AUTH_REAUTH_WINDOW_SECONDS=30` e
 * `AGH_REAUTH_WINDOW_SECONDS=30` nell'ambiente dei test (si eseguono da soli con `-t "FINESTRA-BREVE"`).
 *
 * Account usati qui con la password: Franco De Luca (Beta, senza secondo fattore), Roberto (solo un accesso riuscito e,
 * a finestra breve, la raffica di riautenticazione) e Anna (solo nei test a finestra breve, eseguiti da soli).
 *
 * Quarto giro (auth-0.1.4): T-170, T-171, T-172 dichiarati corretti. Riprova di T-170 con la finestra predefinita
 * confrontando `recentAuthUntil` ed `expiresAt` prima e dopo ogni rotazione (Stefano Fontana e Valeria Longo, Beta, mai
 * usati altrove con la password: le loro password cambiano). T-172 si prova dal terminale (vedi 06 §0).
 */
import { describe, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DEMO_PASSWORD, EMAIL, ID, alfaVendors, code, freshCode, raw, sessionCookieOf, sessionOf, show, tally, type Raw, type Session } from '../src/v19.js';
import { INSTANCE_ONLY_KEYS } from '../src/prod-env.js';

const FRANCO = 'franco.deluca@beta.example';
const ANNA = 'anna.ricci@beta.example';
const WINDOW = Number(process.env.AGH_REAUTH_WINDOW_SECONDS ?? 0);
const deviceCookieOf = (r: Raw) => r.headers.getSetCookie().find((c) => /^(__Host-)?agh_device=/.test(c))?.split(';')[0];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function loginFranco(cookie?: string): Promise<{ r: Raw; s: Session | null }> {
  const r = await raw('POST', '/auth/login', { cookie, json: { email: FRANCO, password: DEMO_PASSWORD } });
  const c = r.status === 200 && r.body?.status === 'ok' ? sessionCookieOf(r) : undefined;
  return { r, s: c ? await sessionOf(c) : null };
}

/* ==================================================================================================================== */
describe('[v21] Esci da tutti i dispositivi, cookie di dispositivo v2, anti-CSRF', () => {
  test('[T-167 riprova] logout-everywhere: serve il token CSRF; chiude le altre sessioni; il vecchio cookie di dispositivo non vale più, il nuovo sì', async ({ skip }) => {
    const a = await loginFranco();
    const b = await loginFranco();
    if (!a.s || !b.s) return skip('Franco non accede — ripetere dopo sec-env seed');
    const oldDevice = deviceCookieOf(a.r);
    expect(oldDevice).toMatch(/=v2\./);
    const noCsrf = await raw('POST', '/auth/logout-everywhere', { cookie: a.s.cookie, json: {} });
    expect(code(noCsrf), show(noCsrf)).toBe('CSRF_INVALID');
    const le = await raw('POST', '/auth/logout-everywhere', { cookie: a.s.cookie, csrf: a.s.csrf, json: {} });
    expect(le.status, show(le)).toBe(200);
    const fresh = sessionCookieOf(le)!;
    const newDevice = deviceCookieOf(le);
    expect({
      other: (await raw('GET', '/auth/session', { cookie: b.s.cookie })).status,
      old: (await raw('GET', '/auth/session', { cookie: a.s.cookie })).status,
      fresh: (await raw('GET', '/auth/session', { cookie: fresh })).status,
    }).toEqual({ other: 401, old: 401, fresh: 200 });
    // blocco dell'e-mail provocato da un estraneo, poi i due cookie
    for (let i = 0; i < 5; i++) await raw('POST', '/auth/login', { json: { email: FRANCO, password: `Sbagliata-${i}-${randomUUID()}` } });
    expect((await loginFranco(oldDevice)).r.status, 'cookie revocato').toBe(429);
    expect((await loginFranco(newDevice)).r.status, 'cookie nuovo').toBe(200);
  });

  test('[CSRF riprova] con una sessione valida, mfa/setup e mfa/enable con challengeId richiedono il token', async ({ skip }) => {
    const l = await raw('POST', '/auth/login', { json: { email: EMAIL.roberto, password: DEMO_PASSWORD } });
    const c = sessionCookieOf(l);
    if (!c) return skip('Roberto non accede — ripetere dopo sec-env seed');
    const s = await sessionOf(c);
    for (const p of ['/auth/mfa/setup', '/auth/mfa/enable']) {
      const r = await raw('POST', p, { cookie: s.cookie, json: { challengeId: 'A'.repeat(43), code: '123456' } });
      expect(code(r), `${p}: ${show(r)}`).toBe('CSRF_INVALID');
    }
  });
});

/* ==================================================================================================================== */
describe('[v21] Storia dei fornitori con recordedAt (contratto 0.9.4)', () => {
  test('[riprova 0.9.4] recordedAt presente e non anteriore alla data del fatto; stesse regole di visibilità (responsabile, board, altro tenant)', async () => {
    const V = await alfaVendors();
    const ev = await raw('POST', '/vendor-events', {
      user: ID.chiara,
      json: { vendorId: V.shared, systemId: ID.sysLaura, occurredAt: '2026-11-20T10:00:00.000Z', what: '[SEC-TEST v21] fatto retrodatato', changeWithoutNotice: false, personalDataInvolved: 'no' },
    });
    expect(ev.status, show(ev)).toBe(201);
    const h = await raw('GET', `/vendors/${V.shared}/history?limit=50`, { user: ID.chiara });
    expect(h.status, show(h)).toBe(200);
    const items: any[] = h.body.items;
    expect(items.every((i) => typeof i.recordedAt === 'string' && !Number.isNaN(Date.parse(i.recordedAt)))).toBe(true);
    // la riga del registro sulla segnalazione retrodatata (impiego di Laura): registrata adesso, non alla data del fatto
    const mine = items.find((i) => i.action === 'vendor.event_reported' && i.systemId === ID.sysLaura);
    expect(mine, 'segnalazione appena registrata nella storia').toBeTruthy();
    expect(Date.parse(mine.recordedAt)).toBeGreaterThan(Date.parse('2026-11-20T10:00:00.000Z'));
    // responsabile di un altro impiego: nessuna riga dell'impiego di Laura
    const marco = await raw('GET', `/vendors/${V.shared}/history?limit=50`, { user: ID.marco });
    expect(marco.status).toBe(200);
    expect(marco.body.items.some((i: any) => i.systemId === ID.sysLaura)).toBe(false);
    // board: solo la sintesi
    const board = await raw('GET', `/vendors/${V.shared}/history?limit=50`, { user: ID.roberto });
    if (board.status === 200) expect(board.body.items.every((i: any) => i.before === null && i.after === null && i.rationale === null)).toBe(true);
    else expect([403, 404]).toContain(board.status);
    // altro tenant
    expect([404, 409]).toContain((await raw('GET', `/vendors/${V.shared}/history`, { user: ID.anna })).status);
  });
});

/* ==================================================================================================================== */
describe('[v21] Configurazione (T-169 riprova)', () => {
  test('[T-171 riprova] TRUST_PROXY: reti IPv4-mappate ampie, ::/80, ::/32 e somme di reti oltre due /8 rifiutate; in produzione code e tetti svuotati rifiutati', async () => {
    process.env.DOTENV_CONFIG_PATH = 'C:/nonexistent-agh/.env';
    const mod: any = await import(/* @vite-ignore */ new URL('../../backend/src/config.ts', import.meta.url).href);
    const rejected = (v: string) => {
      try {
        mod.parseTrustProxy(v);
        return false;
      } catch {
        return true;
      }
    };
    const startRejected = (vars: Record<string, string>) => {
      // giro 21: le variabili della sola istanza di prova ereditate dalla shell non entrano nella prova (src/prod-env.ts)
      const keys = ['NODE_ENV', 'AUTH_MFA_ENCRYPTION_KEY', 'AUTH_DEMO_MODE', 'AUTH_MODE', ...INSTANCE_ONLY_KEYS, ...Object.keys(vars)];
      const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
      try {
        for (const k of INSTANCE_ONLY_KEYS) delete process.env[k];
        Object.assign(process.env, { NODE_ENV: 'production', AUTH_MFA_ENCRYPTION_KEY: 'a'.repeat(64), ...vars });
        delete process.env.AUTH_DEMO_MODE;
        delete process.env.AUTH_MODE;
        mod.assertSafeStartup(mod.loadConfig());
        return false;
      } catch {
        return true;
      } finally {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    };
    // già corretti (riprova): reti /0 e /1, rallentamento a 0
    expect({ all4: rejected('0.0.0.0/0'), halves: rejected('0.0.0.0/1,128.0.0.0/1'), slow0: startRejected({ AUTH_IP_SLOWDOWN_MAX_MS: '0' }) }).toEqual({ all4: true, halves: true, slow0: true });
    expect({
      mappedAllIPv4: rejected('::ffff:0:0/96'),
      queueWait0: startRejected({ AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS: '0' }),
      globalMax1: startRejected({ AUTH_SLOWDOWN_GLOBAL_MAX: '1' }),
      lockMax1s: startRejected({ AUTH_LOCK_BASE_SECONDS: '1', AUTH_LOCK_MAX_SECONDS: '1' }),
    }).toEqual({ mappedAllIPv4: true, queueWait0: true, globalMax1: true, lockMax1s: true });
    // quarto giro: altre scritture delle stesse reti e somme di reti strette
    const n16 = (k: number) => Array.from({ length: k }, (_, i) => `${6 + (i >> 8)}.${i & 255}.0.0/16`).join(',');
    expect({
      mappedDotted: rejected('::ffff:0.0.0.0/96'),
      mappedLong: rejected('0:0:0:0:0:ffff:0:0/96'),
      v6Over80: rejected('::/80'),
      v6Over32: rejected('::/32'),
      mapped103: rejected('::ffff:1.0.0.0/103'),
      three8: rejected('1.0.0.0/8,2.0.0.0/8,3.0.0.0/8'),
      mixed: rejected('1.0.0.0/8,::ffff:2.0.0.0/104,::ffff:3.0.0.0/104'),
      many16: rejected(n16(513)),
      three32v6: rejected('2001:db8::/32,2001:db9::/32,2001:dba::/32'),
      zone: rejected('fe80::1%eth0'),
    }).toEqual({ mappedDotted: true, mappedLong: true, v6Over80: true, v6Over32: true, mapped103: true, three8: true, mixed: true, many16: true, three32v6: true, zone: true });
    // accettate, e verificate con proxy-addr (come le usa Fastify): un client IPv4 pubblico qualsiasi non è fidato
    const { createRequire } = await import('node:module');
    const proxyaddr = createRequire(new URL('../../backend/package.json', import.meta.url))('@fastify/proxy-addr');
    for (const v of ['::ffff:1.0.0.0/104', '1.0.0.0/8,2.0.0.0/8', n16(512), '::/96', '10.0.0.1,loopback']) {
      const trust = proxyaddr.compile(mod.parseTrustProxy(v));
      expect(['8.8.8.8', '203.0.113.9', '100.64.1.1', '::ffff:9.9.9.9'].filter((ip) => trust(ip, 0)), v.slice(0, 40)).toEqual([]);
    }
    expect({
      queue0: startRejected({ AUTH_IP_SLOWDOWN_QUEUE: '0' }),
      conc100k: startRejected({ AUTH_IP_SLOWDOWN_CONCURRENCY: '100000' }),
      wait999: startRejected({ AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS: '999' }),
      window29: startRejected({ AUTH_REAUTH_WINDOW_SECONDS: '29' }),
      defaults: startRejected({}),
    }).toEqual({ queue0: true, conc100k: true, wait999: true, window29: true, defaults: false });
  });
});

/* ==================================================================================================================== */
const STEFANO = 'stefano.fontana@beta.example';
const VALERIA = 'valeria.longo@beta.example';
const SPAN = (s: Session) => ({ recent: Date.parse(s.body.recentAuthUntil), expires: Date.parse(s.body.expiresAt) });
const maxAgeOf = (r: Raw) => Number(/Max-Age=(\d+)/i.exec(r.headers.getSetCookie().find((c) => /^(__Host-)?agh_session=/.test(c)) ?? '')?.[1] ?? NaN);

describe('[v21] T-170 riprova (auth-0.1.4): le rotazioni senza prova completa non rinnovano finestra né scadenza assoluta', () => {
  test('[T-170 riprova] catena di logout-everywhere: recentAuthUntil ed expiresAt ereditati; il cambio password senza secondo fattore (prova completa) li rinnova', async ({ skip }) => {
    const l = await raw('POST', '/auth/login', { json: { email: STEFANO, password: DEMO_PASSWORD } });
    const c0 = l.body?.status === 'ok' ? sessionCookieOf(l) : undefined;
    if (!c0) return skip('Stefano non accede — ripetere dopo sec-env seed');
    let s = await sessionOf(c0);
    const first = SPAN(s);
    for (let i = 0; i < 3; i++) {
      await sleep(2100);
      const le = await raw('POST', '/auth/logout-everywhere', { cookie: s.cookie, csrf: s.csrf, json: {} });
      expect(le.status, show(le)).toBe(200);
      const old = s.cookie;
      s = await sessionOf(sessionCookieOf(le)!);
      const now = SPAN(s);
      expect(Math.abs(now.recent - first.recent), `giro ${i}: finestra delle azioni forti`).toBeLessThan(1000);
      expect(Math.abs(now.expires - first.expires), `giro ${i}: scadenza assoluta`).toBeLessThan(1000);
      expect(maxAgeOf(le), 'Max-Age del cookie non oltre la scadenza ereditata').toBeLessThanOrEqual(Math.ceil((first.expires - Date.now()) / 1000) + 2);
      expect((await raw('GET', '/auth/session', { cookie: old })).status).toBe(401);
    }
    // percorsi alternativi con la sola sessione (senza password): nessuno ricrea una sessione «fresca»
    const setup = await raw('POST', '/auth/mfa/setup', { cookie: s.cookie, csrf: s.csrf, json: {} });
    expect(setup.status, show(setup)).toBe(200);
    const enNoPw = await raw('POST', '/auth/mfa/enable', { cookie: s.cookie, csrf: s.csrf, json: { code: '123456' } });
    expect(code(enNoPw), show(enNoPw)).toBe('VALIDATION_ERROR');
    const enBadChallenge = await raw('POST', '/auth/mfa/enable', { cookie: s.cookie, csrf: s.csrf, json: { challengeId: 'A'.repeat(43), code: '123456' } });
    expect(enBadChallenge.headers.getSetCookie().some((x) => /agh_session=[^;]+/.test(x) && !/Max-Age=0/i.test(x)), show(enBadChallenge)).toBe(false);
    expect([409, 400]).toContain((await raw('POST', '/auth/mfa/disable', { cookie: s.cookie, csrf: s.csrf, json: { password: 'x'.repeat(12), code: '123456' } })).status);
    // cambio password senza secondo fattore = password verificata (prova completa): rinnovo ammesso dal contratto
    await sleep(1100);
    const ch = await raw('POST', '/auth/password/change', { cookie: s.cookie, csrf: s.csrf, json: { currentPassword: DEMO_PASSWORD, newPassword: `Riprova-${randomUUID()}` } });
    expect(ch.status, show(ch)).toBe(204);
    const after = SPAN(await sessionOf(sessionCookieOf(ch)!));
    expect(after.recent).toBeGreaterThan(first.recent + 2000);
  });

  test('[T-170 riprova] cambio password con il secondo fattore attivo: la sessione nuova eredita finestra e scadenza; con la sola sessione nessun rinnovo', async ({ skip }) => {
    const l = await raw('POST', '/auth/login', { json: { email: VALERIA, password: DEMO_PASSWORD } });
    const c0 = l.body?.status === 'ok' ? sessionCookieOf(l) : undefined;
    if (!c0) return skip('Valeria non accede (o ha già il secondo fattore) — ripetere dopo sec-env seed');
    let s = await sessionOf(c0);
    const st = await raw('POST', '/auth/mfa/setup', { cookie: s.cookie, csrf: s.csrf, json: {} });
    expect(st.status, show(st)).toBe(200);
    const en = await raw('POST', '/auth/mfa/enable', { cookie: s.cookie, csrf: s.csrf, json: { code: (await freshCode(st.body.secret)).code, currentPassword: DEMO_PASSWORD } });
    expect(en.status, show(en)).toBe(200);
    s = await sessionOf(sessionCookieOf(en)!);
    const base = SPAN(s);
    await sleep(2500);
    const newPw = `Riprova-${randomUUID()}`;
    const ch = await raw('POST', '/auth/password/change', { cookie: s.cookie, csrf: s.csrf, json: { currentPassword: DEMO_PASSWORD, newPassword: newPw } });
    expect(ch.status, show(ch)).toBe(204);
    s = await sessionOf(sessionCookieOf(ch)!);
    expect(Math.abs(SPAN(s).recent - base.recent), 'finestra non rinnovata dalla sola password').toBeLessThan(1000);
    expect(Math.abs(SPAN(s).expires - base.expires), 'scadenza assoluta non rinnovata').toBeLessThan(1000);
    // poi logout-everywhere: ancora ereditata
    await sleep(1100);
    const le = await raw('POST', '/auth/logout-everywhere', { cookie: s.cookie, csrf: s.csrf, json: {} });
    expect(le.status, show(le)).toBe(200);
    s = await sessionOf(sessionCookieOf(le)!);
    expect(Math.abs(SPAN(s).recent - base.recent)).toBeLessThan(1000);
    // con la sola sessione (senza codice) né setup né disable né reauthenticate rinnovano
    expect(code(await raw('POST', '/auth/mfa/setup', { cookie: s.cookie, csrf: s.csrf, json: {} }))).toBe('MFA_ALREADY_ENABLED');
    expect(code(await raw('POST', '/auth/reauthenticate', { cookie: s.cookie, csrf: s.csrf, json: { password: newPw } }))).toBe('VALIDATION_ERROR');
    const dis = await raw('POST', '/auth/mfa/disable', { cookie: s.cookie, csrf: s.csrf, json: { password: newPw, code: '000000' } });
    expect(dis.status, show(dis)).not.toBe(204);
    expect(Math.abs(SPAN(await sessionOf(s.cookie)).recent - base.recent)).toBeLessThan(1000);
  });
});

/* ==================================================================================================================== */
// Solo con l'istanza avviata con AUTH_REAUTH_WINDOW_SECONDS=30 e AGH_REAUTH_WINDOW_SECONDS=30 (-t "FINESTRA-BREVE").
describe.runIf(WINDOW > 0 && WINDOW <= 60)('[v21] Autenticazione recente (finestra breve)', () => {
  // Terzo giro: [DIFETTO T-170] si aspettava 200 dal secondo logout-everywhere (oltre la finestra). Dopo la correzione
  // quel 403 è proprio la prova che la catena è spezzata: il test ora lo verifica, insieme all'azione forte.
  test('[T-170 riprova][FINESTRA-BREVE] logout-everywhere a metà finestra non la rinnova: oltre la finestra REAUTH_REQUIRED (anche per un nuovo logout-everywhere); serve password + codice', async ({ skip }) => {
    const l = await raw('POST', '/auth/login', { json: { email: ANNA, password: DEMO_PASSWORD } });
    if (l.body?.status !== 'mfa_setup_required') return skip('Anna ha già il secondo fattore — ripetere dopo sec-env seed');
    const st = await raw('POST', '/auth/mfa/setup', { json: { challengeId: l.body.challengeId } });
    const secret = st.body.secret as string;
    const en = await raw('POST', '/auth/mfa/enable', { json: { challengeId: l.body.challengeId, code: (await freshCode(secret)).code } });
    const t0 = Date.now();
    let s = await sessionOf(sessionCookieOf(en)!);
    const until0 = Date.parse(s.body.recentAuthUntil);
    const users = (await raw('GET', '/users', { cookie: s.cookie })).body as any[];
    const target = users.find((u) => !u.roles.includes('admin') && u.status === 'active' && u.email !== FRANCO);
    // a metà finestra: consentito (autenticazione recente), ma la sessione nuova eredita la finestra
    await sleep((WINDOW * 1000) / 2 + 2000);
    const le = await raw('POST', '/auth/logout-everywhere', { cookie: s.cookie, csrf: s.csrf, json: {} });
    expect(le.status, show(le)).toBe(200);
    s = await sessionOf(sessionCookieOf(le)!);
    expect(Math.abs(Date.parse(s.body.recentAuthUntil) - until0)).toBeLessThan(1000);
    // oltre la finestra calcolata dall'ultima password + codice
    await sleep(Math.max(0, t0 + WINDOW * 1000 + 2000 - Date.now()));
    const le2 = await raw('POST', '/auth/logout-everywhere', { cookie: s.cookie, csrf: s.csrf, json: {} });
    expect(code(le2), show(le2)).toBe('REAUTH_REQUIRED');
    const inv = await raw('POST', `/users/${target.id}/invite`, { cookie: s.cookie, csrf: s.csrf, json: {} });
    expect(code(inv) ?? String(inv.status), `invite: ${inv.status}`).toBe('REAUTH_REQUIRED');
    // la sola password non basta (secondo fattore attivo); password + codice riaprono la finestra
    expect(code(await raw('POST', '/auth/reauthenticate', { cookie: s.cookie, csrf: s.csrf, json: { password: DEMO_PASSWORD } }))).toBe('VALIDATION_ERROR');
    const ok = await raw('POST', '/auth/reauthenticate', { cookie: s.cookie, csrf: s.csrf, json: { password: DEMO_PASSWORD, code: (await freshCode(secret)).code } });
    expect(ok.status, show(ok)).toBe(200);
    const inv2 = await raw('POST', `/users/${target.id}/invite`, { cookie: s.cookie, csrf: s.csrf, json: {} });
    expect(inv2.status, `invite dopo la conferma: ${inv2.status}`).toBe(200);
  });

  test('[T-165 riprova][FINESTRA-BREVE] oltre la finestra: REAUTH_REQUIRED; reauthenticate (password + codice) riapre la finestra senza Set-Cookie', async ({ skip }) => {
    const a = await loginFranco();
    if (!a.s) return skip('Franco non accede — ripetere dopo sec-env seed');
    // Franco non è amministratore: si prova la finestra con logout-everywhere (stessa regola)
    await sleep(WINDOW * 1000 + 2000);
    const late = await raw('POST', '/auth/logout-everywhere', { cookie: a.s.cookie, csrf: a.s.csrf, json: {} });
    expect(code(late), show(late)).toBe('REAUTH_REQUIRED');
    const wrong = await raw('POST', '/auth/reauthenticate', { cookie: a.s.cookie, csrf: a.s.csrf, json: { password: 'Non-e-lei-123' } });
    expect(code(wrong)).toBe('INVALID_CURRENT_PASSWORD');
    const ok = await raw('POST', '/auth/reauthenticate', { cookie: a.s.cookie, csrf: a.s.csrf, json: { password: DEMO_PASSWORD } });
    expect(ok.status, show(ok)).toBe(200);
    expect(ok.headers.getSetCookie()).toHaveLength(0);
    expect((await raw('POST', '/auth/logout-everywhere', { cookie: a.s.cookie, csrf: a.s.csrf, json: {} })).status).toBe(200);
  });

  test('[T-165 riprova][FINESTRA-BREVE] forza bruta della password con una sessione rubata: al più 5 valutate, anche in parallelo', async ({ skip }) => {
    const l = await raw('POST', '/auth/login', { json: { email: EMAIL.roberto, password: DEMO_PASSWORD } });
    const c = sessionCookieOf(l);
    if (!c) return skip('Roberto non accede — ripetere dopo sec-env seed');
    const a = { s: await sessionOf(c) };
    const burst = await Promise.all(Array.from({ length: 20 }, (_, i) => raw('POST', '/auth/reauthenticate', { cookie: a.s!.cookie, csrf: a.s!.csrf, json: { password: `Tentativo-${i}-xx` } })));
    if (burst.every((r) => r.status === 429)) return skip('già bloccato — ripetere dopo sec-env seed');
    expect(burst.filter((r) => code(r) === 'INVALID_CURRENT_PASSWORD').length, JSON.stringify(tally(burst))).toBeLessThanOrEqual(4);
  });
});
