/**
 * Riprova indipendente delle correzioni del giro 19 (T-154…T-164) e difetti nuovi introdotti dalle correzioni
 * (T-165…). Rapporto: `docs/sicurezza/06-verifica-owasp.md`, sezione «Riprova».
 *
 * Istanza: ambiente dedicato 3100 subito dopo `sec-env.ps1 seed` + `start`, con `AUTH_IP_MAX_FAILURES=100000` per la
 * suite normale. I test marcati `[IP-PREDEFINITO]` richiedono invece il limite per indirizzo predefinito e
 * `AGH_V19_IP_LOCKOUT=1` (si eseguono da soli con `-t "IP-PREDEFINITO"`, poi `seed` di nuovo: lasciano l'indirizzo
 * 127.0.0.1 rallentato per 15 minuti).
 *
 * Account usati qui e in nessun altro test con la password: Marco (Alfa) e Anna (amministratrice di Beta).
 */
import { describe, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  DEMO_PASSWORD,
  EMAIL,
  code,
  freshCode,
  isSession,
  passwordLogin,
  raw,
  sessionCookieOf,
  sessionOf,
  show,
  tally,
  type Raw,
  type Session,
} from '../src/v19.js';

const MAX_FAILURES = Number(process.env.AGH_AUTH_MAX_FAILURES ?? 5);
const IP_MAX_FAILURES = Number(process.env.AGH_AUTH_IP_MAX_FAILURES ?? 50);
const ANNA = 'anna.ricci@beta.example';
const NEW_PASSWORD = 'Lampione-Verde-Settembre-41';
const randomEmail = () => `v20-${randomUUID().slice(0, 12)}@nessuno.example`;
const deviceCookieOf = (r: Raw) => r.headers.getSetCookie().find((c) => /^(__Host-)?agh_device=/.test(c))?.split(';')[0];

/** Primo accesso con attivazione obbligata del secondo fattore (sfida): sessione + cookie di dispositivo. */
async function enrolFirstLogin(email: string): Promise<{ s: Session; device?: string; secret: string } | null> {
  const r = await raw('POST', '/auth/login', { json: { email, password: DEMO_PASSWORD } });
  if (r.status !== 200 || r.body?.status !== 'mfa_setup_required') return null;
  const ch = r.body.challengeId as string;
  const setup = await raw('POST', '/auth/mfa/setup', { json: { challengeId: ch } });
  if (setup.status !== 200) return null;
  const en = await raw('POST', '/auth/mfa/enable', { json: { challengeId: ch, code: (await freshCode(setup.body.secret)).code } });
  const c = sessionCookieOf(en);
  if (!c) return null;
  return { s: await sessionOf(c), device: deviceCookieOf(en), secret: setup.body.secret };
}

let annaSession: Session | null = null;
async function annaAdmin(): Promise<Session | null> {
  if (annaSession && (await raw('GET', '/auth/session', { cookie: annaSession.cookie })).status === 200) return annaSession;
  const e = await enrolFirstLogin(ANNA);
  annaSession = e?.s ?? null;
  return annaSession;
}

/* ==================================================================================================================== */
describe('[v20] Riprova T-155 — prenotazione atomica anche su riautenticazione e codici di recupero', () => {
  // Su Anna (e non su account usati da v18/v19): la raffica blocca per un minuto la sua riautenticazione.
  test('[T-155 riprova] 20 cambi password in parallelo con la password attuale sbagliata: valutati al più 5', async ({ skip }) => {
    const s = await annaAdmin();
    if (!s) return skip('Anna non accede — ripetere dopo sec-env seed');
    const burst = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        raw('POST', '/auth/password/change', { cookie: s.cookie, csrf: s.csrf, json: { currentPassword: `Sbagliata-${i}-x`, newPassword: NEW_PASSWORD } }),
      ),
    );
    if (burst.every((r) => r.status === 429)) return skip('già bloccato — ripetere dopo sec-env seed');
    const evaluated = burst.filter((r) => code(r) === 'INVALID_CURRENT_PASSWORD').length;
    expect(evaluated, JSON.stringify(tally(burst))).toBeLessThanOrEqual(MAX_FAILURES - 1);
    expect(burst.filter((r) => r.status === 204)).toHaveLength(0);
  });

  // Su Anna (la sessione già aperta resta valida; Laura è usata dalla raffica TOTP di v19 e i due blocchi si sommerebbero).
  test('[T-155 riprova] codici di recupero sbagliati in parallelo sulla stessa sfida: valutati al più 5', async ({ skip }) => {
    if (!(await annaAdmin())) return skip('Anna non accede — ripetere dopo sec-env seed');
    const l = await raw('POST', '/auth/login', { json: { email: ANNA, password: DEMO_PASSWORD } });
    if (l.status !== 200 || l.body?.status !== 'mfa_required') return skip('prerequisito assente — ripetere dopo sec-env seed');
    const burst = await Promise.all(Array.from({ length: 15 }, (_, i) => raw('POST', '/auth/mfa/verify', { json: { challengeId: l.body.challengeId, code: `ZZZZ-${1000 + i}` } })));
    if (burst.every((r) => r.status === 429)) return skip('secondo fattore già bloccato da un’altra prova — ripetere dopo sec-env seed');
    const evaluated = burst.filter((r) => code(r) === 'INVALID_CODE').length;
    expect(evaluated, JSON.stringify(tally(burst))).toBeLessThanOrEqual(MAX_FAILURES - 1);
    expect(burst.filter((r) => r.status === 200)).toHaveLength(0);
  });
});

/* ==================================================================================================================== */
describe('[v20] Riprova T-158 e difetti nuovi sull’amministrazione degli accessi', () => {
  test('[T-158 riprova] l’amministratrice non azzera il proprio secondo fattore (409 CANNOT_RESET_SELF)', async ({ skip }) => {
    const s = await annaAdmin();
    if (!s) return skip('Anna non accede — ripetere dopo sec-env seed');
    const self = await raw('POST', `/users/${s.body.user?.id ?? s.body.id}/mfa/reset`, { cookie: s.cookie, csrf: s.csrf, json: {} });
    expect(code(self), show(self)).toBe('CANNOT_RESET_SELF');
  });

  test('[DIFETTO T-165] l’amministratrice genera per sé un collegamento di reimpostazione: cambia la propria password senza la password attuale', async ({ skip }) => {
    const s = await annaAdmin();
    if (!s) return skip('Anna non accede — ripetere dopo sec-env seed');
    const me = (await raw('GET', '/users', { cookie: s.cookie })).body?.find((u: any) => u.email === ANNA);
    expect(me, 'Anna nell’elenco degli utenti').toBeTruthy();
    const inv = await raw('POST', `/users/${me.id}/invite`, { cookie: s.cookie, csrf: s.csrf, json: {} });
    if (inv.status === 200) {
      // il collegamento è valido (non lo si usa: cambierebbe la password di Anna per le altre prove)
      const token = String(inv.body.link).split('/').pop()!;
      const t = await raw('GET', `/auth/password/token/${token}`);
      expect(t.body?.purpose).toBe('reset');
    }
    // atteso: per il proprio account si usa /auth/password/change (con la password attuale), non un collegamento
    expect(inv.status, `collegamento per sé: ${show(inv)}`).not.toBe(200);
  });

  test('[riprova auth-0.1.2] GET /users con resetRequestedAt: solo amministratore, solo il proprio tenant', async ({ skip }) => {
    const s = await annaAdmin();
    if (!s) return skip('Anna non accede — ripetere dopo sec-env seed');
    const list = await raw('GET', '/users', { cookie: s.cookie });
    expect(list.status, show(list)).toBe(200);
    expect(list.body.every((u: any) => String(u.email).endsWith('@beta.example')), 'solo utenti di Beta').toBe(true);
    const target = list.body.find((u: any) => !u.roles.includes('admin') && u.status === 'active');
    expect(target, 'un utente attivo di Beta').toBeTruthy();
    expect((await raw('POST', '/auth/password/forgot', { json: { email: target.email } })).status).toBe(204);
    let seen: string | null = null;
    for (let i = 0; i < 20 && !seen; i++) {
      await new Promise((r) => setTimeout(r, 250));
      seen = (await raw('GET', '/users', { cookie: s.cookie })).body.find((u: any) => u.id === target.id)?.resetRequestedAt ?? null;
    }
    expect(seen, 'richiesta «password dimenticata» visibile all’amministratrice').toBeTruthy();
    const nonAdmin = await passwordLogin(EMAIL.roberto);
    if (isSession(nonAdmin)) expect((await raw('GET', '/users', { cookie: nonAdmin.cookie })).status).toBe(403);
  });
});

/* ==================================================================================================================== */
describe('[v20] Cookie di dispositivo', () => {
  test('[DIFETTO T-167] il cookie di dispositivo emesso prima del cambio password aggira ancora il blocco (nessuna scadenza né revoca lato server)', async ({ skip }) => {
    const e = await enrolFirstLogin(EMAIL.marco);
    if (!e || !e.device) return skip('Marco ha già il secondo fattore o è bloccato — ripetere dopo sec-env seed');
    const chg = await raw('POST', '/auth/password/change', { cookie: e.s.cookie, csrf: e.s.csrf, json: { currentPassword: DEMO_PASSWORD, newPassword: NEW_PASSWORD } });
    expect(chg.status, show(chg)).toBe(204);
    for (let i = 0; i < MAX_FAILURES; i++) await raw('POST', '/auth/login', { json: { email: EMAIL.marco, password: `Sbagliata-${i}-y` } });
    const noCookie = await raw('POST', '/auth/login', { json: { email: EMAIL.marco, password: NEW_PASSWORD } });
    expect(noCookie.status, show(noCookie)).toBe(429);
    const oldCookie = await raw('POST', '/auth/login', { cookie: e.device, json: { email: EMAIL.marco, password: NEW_PASSWORD } });
    // atteso dopo la correzione: il cambio (o la reimpostazione) della password revoca i dispositivi riconosciuti
    expect(oldCookie.status, `cookie emesso prima del cambio password: ${show(oldCookie)}`).toBe(429);
  });
});

/* ==================================================================================================================== */
describe('[v20] Configurazione', () => {
  test('[DIFETTO T-169] TRUST_PROXY=0.0.0.0/0 o ::/0 (fiducia in chiunque) accettati; rallentamento azzerabile in produzione', async () => {
    process.env.DOTENV_CONFIG_PATH = 'C:/nonexistent-agh/.env';
    const url = new URL('../../backend/src/config.ts', import.meta.url).href;
    const mod: any = await import(/* @vite-ignore */ url);
    const rejected = (v: string) => {
      try {
        mod.parseTrustProxy(v);
        return false;
      } catch {
        return true;
      }
    };
    const saved = { ...process.env };
    let slowdownZeroRejected = false;
    try {
      process.env.NODE_ENV = 'production';
      process.env.AUTH_MFA_ENCRYPTION_KEY = 'a'.repeat(64);
      process.env.AUTH_IP_SLOWDOWN_MAX_MS = '0';
      delete process.env.AUTH_DEMO_MODE;
      delete process.env.AUTH_MODE;
      try {
        mod.assertSafeStartup(mod.loadConfig());
      } catch {
        slowdownZeroRejected = true;
      }
    } finally {
      for (const k of ['NODE_ENV', 'AUTH_MFA_ENCRYPTION_KEY', 'AUTH_IP_SLOWDOWN_MAX_MS', 'AUTH_DEMO_MODE', 'AUTH_MODE']) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
    expect({ true: rejected('true'), star: rejected('*'), all4: rejected('0.0.0.0/0'), all6: rejected('::/0'), slowdownZeroRejected }).toEqual({
      true: true,
      star: true,
      all4: true,
      all6: true,
      slowdownZeroRejected: true,
    });
  });
});

/* ==================================================================================================================== */
// Solo con il limite per indirizzo predefinito (AGH_V19_IP_LOCKOUT=1, -t "IP-PREDEFINITO"): lasciano 127.0.0.1 rallentato.
describe.runIf(process.env.AGH_V19_IP_LOCKOUT === '1')('[v20] Limite per indirizzo (predefinito)', () => {
  test('[T-155 riprova][IP-PREDEFINITO] 80 collegamenti inventati in parallelo: al più il limite per indirizzo valutati; il collegamento valido passa sempre', async () => {
    const burst = await Promise.all(Array.from({ length: 80 }, () => raw('GET', `/auth/password/token/inventato-${randomUUID()}`)));
    expect(burst.filter((r) => r.status === 404).length, JSON.stringify(tally(burst))).toBeLessThanOrEqual(IP_MAX_FAILURES);
    expect((await raw('GET', '/auth/password/token/invito-valido')).status).toBe(200);
  });

  test('[DIFETTO T-166][IP-PREDEFINITO] un attaccante dietro lo stesso indirizzo occupa i 2 posti rallentati: chi accede da un dispositivo nuovo riceve solo 429', async ({ skip }) => {
    const first = await raw('POST', '/auth/login', { json: { email: EMAIL.chiara, password: DEMO_PASSWORD } });
    if (first.status !== 200) return skip('Chiara non accede — ripetere dopo sec-env seed');
    const device = deviceCookieOf(first);
    // fino al limite; ci si ferma appena il rallentamento è attivo (un'altra prova può averlo già superato)
    for (let i = 0; i < IP_MAX_FAILURES + 2; i++) {
      const r = await raw('POST', '/auth/login', { json: { email: randomEmail(), password: `Sbagliata-${i}` } });
      if (r.ms > 900) break;
    }
    let stop = false;
    const loop = async () => {
      while (!stop) await raw('POST', '/auth/login', { json: { email: randomEmail(), password: 'x' } });
    };
    const loops = [loop(), loop(), loop()];
    try {
      await new Promise((r) => setTimeout(r, 1500));
      const victim: number[] = [];
      for (let i = 0; i < 6; i++) {
        victim.push((await raw('POST', '/auth/login', { json: { email: EMAIL.chiara, password: DEMO_PASSWORD } })).status);
        await new Promise((r) => setTimeout(r, 1500));
      }
      // la riprova positiva: con il cookie del dispositivo riconosciuto la titolare entra subito
      const withDevice = await raw('POST', '/auth/login', { cookie: device, json: { email: EMAIL.chiara, password: DEMO_PASSWORD } });
      expect(withDevice.status, show(withDevice)).toBe(200);
      // atteso dopo la correzione: chi ha la password giusta entra (al più rallentato), anche senza cookie di dispositivo
      expect(victim, `esiti della titolare senza cookie: ${victim.join(',')}`).toContain(200);
    } finally {
      stop = true;
      await Promise.all(loops);
    }
  });
});
