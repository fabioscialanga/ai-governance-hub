/**
 * Ricontrollo del giro 35 (contratto 0.36.0, migrazioni 0065 e 0066), a scatola nera. Vedi 06 §0.
 * - R34-1: salvare o togliere la posta dell'organizzazione scarta i collegamenti d'accesso ancora in coda per quella
 *   posta (registro: `accessLinksDropped`), anche se a salvare è la stessa persona e la configurazione è la stessa;
 *   tolta la posta, il collegamento torna in mano come prima (regressione).
 * - R34-5: la prova della posta risponde con esiti generici: nome inesistente e nome che porta a un indirizzo interno
 *   danno lo stesso codice e la stessa frase; né la risposta, né `lastTest`, né il registro hanno il dettaglio.
 * - Regressione del giro 34: «password dimenticata» risponde allo stesso modo con la posta dell'organizzazione accesa.
 * Le prove che toccano il canale dei collegamenti vogliono la modalità predefinita: il file la ottiene come v30 (Franco
 * propone, Roberto conferma con il secondo fattore) e la riaccende alla fine. Toglie la posta alla fine (afterAll).
 * Le prove con il giro d'invio acceso, il server SMTP finto e le credenziali `agh_app` sono in tests/.sec-env/r35/
 * (non fanno parte della suite: vogliono un avvio dedicato dell'istanza).
 * Ambiente: istanza 3100 (sec-env.ps1 seed), AGH_ALLOW_DESTRUCTIVE=1. Usa 2 delle 3 prove di posta ogni 10 minuti di Alfa.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { destructiveSkipReason } from '../src/v2.js';
import { adminSession, code, freshCode, isSession, passwordLogin, raw, sessionCookieOf, sessionOf, show, DEMO_PASSWORD, EMAIL, ID, type Raw, type Session } from '../src/v19.js';

const skipReason = destructiveSkipReason();
const R = (s: string) => `[SEC-TEST v32] ${s}`;
const PW = 'V32pw-' + crypto.randomBytes(8).toString('hex');
const GOOD = { host: 'smtp.alfa.example', port: 587, security: 'starttls', username: 'avvisi', password: PW, from: 'avvisi@alfa.example' };
const CHIARA = ID.chiara;
const NO_DETAIL = /EDNS|EADDRNOTALLOWED|ECONNREFUSED|ESOCKET|ENOTFOUND|risolt|interno|127\.0\.0\.1/i;

let fab: Session | null = null;
let turnedOff = false;
let offSkip: string | null = null;
const as = () => ({ cookie: fab!.cookie, csrf: fab!.csrf });
const post = (s: Session, p: string, json: unknown = {}) => raw('POST', p, { cookie: s.cookie, csrf: s.csrf, json });

async function withMfa(email: string): Promise<{ s: Session; off: () => Promise<void> } | null> {
  const s0 = await passwordLogin(email, DEMO_PASSWORD);
  if (!isSession(s0)) return null;
  const su = await raw('POST', '/auth/mfa/setup', { cookie: s0.cookie, csrf: s0.csrf, json: {} });
  const secret = su.body?.secret as string | undefined;
  if (!secret) return null;
  const en = await raw('POST', '/auth/mfa/enable', { cookie: s0.cookie, csrf: s0.csrf, json: { code: (await freshCode(secret)).code, currentPassword: DEMO_PASSWORD } });
  const c = sessionCookieOf(en);
  const s = c ? await sessionOf(c) : s0;
  return { s, off: async () => void (await raw('POST', '/auth/mfa/disable', { cookie: s.cookie, csrf: s.csrf, json: { password: DEMO_PASSWORD, code: (await freshCode(secret)).code } })) };
}

/** Ultima voce del registro di Alfa con questa azione (letta dal CAIO-amministratore). */
async function lastAudit(action: string): Promise<any> {
  const r = await raw('GET', '/audit-trail?limit=100&scope=organization', as());
  expect(r.status, show(r)).toBe(200);
  return ((r.body.items ?? []) as any[]).find((i) => i.action === action) ?? null;
}

beforeAll(async () => {
  if (skipReason) return;
  fab = await adminSession();
  if (!fab) return void (offSkip = 'sessione dell’amministratore non disponibile');
  const me = await raw('GET', '/me', { cookie: fab.cookie });
  if (me.body?.strictAccessGovernance !== true) return; // già in modalità predefinita
  const p = await raw('PUT', '/access-governance', { ...as(), json: { strict: false, rationale: R('prove del canale dei collegamenti') } });
  if (p.status !== 202) return void (offSkip = `proposta di spegnimento: ${show(p)}`);
  const rob = await withMfa(EMAIL.roberto);
  let done = false;
  try {
    if (!rob) return void (offSkip = 'Roberto non accede: ripetere dopo sec-env seed');
    const cf = await post(rob.s, `/access-governance/proposals/${p.body.proposal.id}/confirm`, { rationale: R('confermo') });
    done = turnedOff = cf.status === 200;
    if (!done) offSkip = `conferma di Roberto: ${show(cf)}`;
  } finally {
    await rob?.off();
    if (!done) await post(fab, `/access-governance/proposals/${p.body.proposal.id}/cancel`, { rationale: R('non completato: annullata') });
  }
}, 240_000);

afterAll(async () => {
  if (!fab) return;
  const s = (await adminSession()) ?? fab;
  await raw('DELETE', '/mail-settings', { cookie: s.cookie, csrf: s.csrf });
  if (turnedOff) await raw('PUT', '/access-governance', { cookie: s.cookie, csrf: s.csrf, json: { strict: true } });
}, 120_000);

describe('v32 giro 35 — R34-1: i collegamenti in coda non sopravvivono a un cambio della posta', () => {
  it('salvare di nuovo e togliere la posta scartano il collegamento in coda; senza posta il collegamento torna in mano', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (offSkip) return skip(offSkip);
    const p = await raw('PUT', '/mail-settings', { ...as(), json: GOOD });
    expect(p.status, show(p)).toBe(200);
    expect(p.body.accessLinksSource).toBe('organization');
    const inv = await raw('POST', `/users/${CHIARA}/invite`, as());
    expect(inv.status, show(inv)).toBe(200);
    expect(inv.body.link).toBeNull();
    expect(inv.body.deliveredTo).toBe('email');
    // stessa persona, stesso server, password nuova: il collegamento accodato non parte più (va rigenerato)
    const p2 = await raw('PUT', '/mail-settings', { ...as(), json: { ...GOOD, password: PW + 'b' } });
    expect(p2.status, show(p2)).toBe(200);
    expect(p2.text.includes(PW)).toBe(false);
    const set = await lastAudit('mail.settings_set');
    expect(set?.after?.accessLinksDropped, JSON.stringify(set?.after)).toBe(1);
    const inv2 = await raw('POST', `/users/${CHIARA}/invite`, as());
    expect(inv2.body.deliveredTo).toBe('email');
    const d = await raw('DELETE', '/mail-settings', as());
    expect(d.body.removed, show(d)).toBe(true);
    const rem = await lastAudit('mail.settings_removed');
    expect(rem?.after?.accessLinksDropped, JSON.stringify(rem?.after)).toBe(1);
    // regressione: senza posta il collegamento torna a chi lo genera, come prima del giro 34
    const inv3 = await raw('POST', `/users/${CHIARA}/invite`, as());
    expect(inv3.status, show(inv3)).toBe(200);
    expect(typeof inv3.body.link).toBe('string');
  });

  it('«password dimenticata» resta uniforme con la posta dell’organizzazione accesa (modalità predefinita)', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (offSkip) return skip(offSkip);
    const p = await raw('PUT', '/mail-settings', { ...as(), json: GOOD });
    expect(p.status, show(p)).toBe(200);
    const strip = (r: Raw) => `${r.status}|${r.text}|${[...r.headers.keys()].filter((k) => !/^(date|x-request-id|(x-)?ratelimit-(remaining|reset))$/.test(k)).sort().join(',')}`;
    const a = await raw('POST', '/auth/password/forgot', { json: { email: EMAIL.davide } });
    const b = await raw('POST', '/auth/password/forgot', { json: { email: EMAIL.sara } });
    const c = await raw('POST', '/auth/password/forgot', { json: { email: `v32-${crypto.randomUUID().slice(0, 8)}@nessuno.example` } });
    expect(a.status).toBe(204);
    expect(strip(b)).toBe(strip(a));
    expect(strip(c)).toBe(strip(a));
  });
});

describe('v32 giro 35 — R34-5: la prova della posta non dice se un nome esiste o porta alla rete interna', () => {
  it('nome inesistente e nome verso 127.0.0.1: stesso esito generico in risposta, in lastTest e nel registro', async ({ skip }) => {
    if (skipReason) return skip(skipReason);
    if (!fab) return skip('sessione dell’amministratore non disponibile');
    const seen: string[] = [];
    for (const host of ['smtp.v32-nessuno.example', 'v32.localtest.me']) {
      const p = await raw('PUT', '/mail-settings', { ...as(), json: { ...GOOD, host } });
      expect(p.status, show(p)).toBe(200);
      const t = await raw('POST', '/mail-settings/test', { ...as(), json: {} });
      if (t.status === 429) return skip(`limite delle prove raggiunto da un'esecuzione precedente (3 ogni 10 minuti): ${code(t)}`);
      expect(t.status, show(t)).toBe(200);
      expect(t.body.ok).toBe(false);
      expect(t.body.error, host).toEqual({ code: 'ECONNECTION', message: 'server di posta non raggiungibile' });
      expect(NO_DETAIL.test(t.text), `${host}: ${t.text.slice(0, 300)}`).toBe(false);
      expect(t.body.settings?.lastTest?.error).toBe('[ECONNECTION] server di posta non raggiungibile');
      const ev = await lastAudit('mail.settings_tested');
      expect(ev?.after?.errorCode).toBe('ECONNECTION');
      expect(NO_DETAIL.test(JSON.stringify(ev)), JSON.stringify(ev).slice(0, 300)).toBe(false);
      seen.push(JSON.stringify(t.body.error));
    }
    expect(new Set(seen).size).toBe(1);
  });
});
