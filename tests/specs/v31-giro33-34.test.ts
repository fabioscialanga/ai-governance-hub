/**
 * Ricontrollo finale dei giri 33 e 34 (contratto 0.34.0 e 0.35.0, auth-0.1.24), a scatola nera.
 * - Giro 33: chi vede e chi cambia la posta in uscita e la chiave dell'assistente; sessione vera, anti-CSRF; corpo
 *   esatto e controlli di forma (mai il segreto in una risposta); la prova va solo all'indirizzo di chi prova.
 * - Giro 34: con la posta dell'organizzazione e il governo rigoroso spento, inviti e reimpostazioni partono per e-mail
 *   (`link: null`), mai mostrati; «password dimenticata» risponde allo stesso modo per indirizzi esistenti e no.
 * Le prove che salvano la posta lo fanno in «Alfa» e la tolgono alla fine (afterAll): con la posta dell'organizzazione
 * accesa gli inviti degli altri file non restituirebbero il collegamento. Nessuna connessione SMTP viene aperta: la
 * prova di invio non si chiama con una posta valida (limite di 3 ogni 10 minuti; vedi 06 §0).
 * Giro 35: nessuna attesa di questo file cambia. I comportamenti nuovi (collegamenti in coda scartati a ogni cambio della
 * posta, esiti generici della prova) sono in v32-giro35.test.ts. Attenzione: v31 e v32 insieme usano 10 cambi della posta
 * di Alfa, il massimo per ora: rieseguirli entro un'ora sullo stesso seme dà 429 (riseminare prima).
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, code, ID, raw, show, type Session } from '../src/v19.js';

const LAURA = '20000000-0000-4000-8000-000000000002'; // Compliance
const ELENA = ID.elena; // auditor
const ROBERTO = ID.roberto; // vertice
const CHIARA = ID.chiara; // ruolo ordinario
const ANNA = ID.anna; // CAIO e amministratrice di Beta
const PW = 'V31pw-' + crypto.randomBytes(8).toString('hex');
const KEY = 'sk-ant-v31-' + crypto.randomBytes(12).toString('hex');
const GOOD = { host: 'smtp.alfa.example', port: 587, security: 'starttls', username: 'avvisi', password: PW, from: 'avvisi@alfa.example' };

describe('v31 giro 33 — chi vede e chi cambia', () => {
  it('lettura: solo l’amministratore di sistema; gli altri ruoli 403, senza identità 401', async () => {
    for (const path of ['/mail-settings', '/wizard/assistant/key']) {
      expect((await raw('GET', path, { user: ID.fserra })).status, path).toBe(200);
      for (const u of [LAURA, ELENA, ROBERTO, CHIARA]) {
        const r = await raw('GET', path, { user: u });
        expect(`${r.status}:${code(r)}`, `${path} ${u}`).toBe('403:FORBIDDEN');
      }
      expect((await raw('GET', path)).status, path).toBe(401);
    }
  });

  it('Beta vede solo la propria configurazione', async () => {
    const r = await raw('GET', '/mail-settings', { user: ANNA });
    expect(r.status).toBe(200);
    expect(r.body.host).not.toBe(GOOD.host);
  });

  it('con la sola intestazione dimostrativa nessun cambio (403 session_required)', async () => {
    const calls: [string, string, unknown][] = [
      ['PUT', '/mail-settings', GOOD],
      ['DELETE', '/mail-settings', undefined],
      ['POST', '/mail-settings/test', {}],
      ['PUT', '/wizard/assistant/key', { apiKey: KEY }],
      ['DELETE', '/wizard/assistant/key', undefined],
    ];
    for (const [m, p, body] of calls) {
      const r = await raw(m, p, { user: ID.fserra, ...(body !== undefined ? { json: body } : {}) });
      expect(`${r.status}:${code(r)}:${r.body?.error?.details?.reason}`, `${m} ${p}`).toBe('403:FORBIDDEN:session_required');
      expect(r.text.includes(PW) || r.text.includes(KEY)).toBe(false);
    }
  });
});

describe('v31 giro 33 — forma, segreti e prova (sessione di Franco)', () => {
  let s: Session | null = null;
  beforeAll(async () => {
    s = await adminSession();
  });
  afterAll(async () => {
    if (!s) return;
    await raw('DELETE', '/mail-settings', { cookie: s.cookie, csrf: s.csrf });
    await raw('DELETE', '/wizard/assistant/key', { cookie: s.cookie, csrf: s.csrf });
  });
  const as = () => ({ cookie: s!.cookie, csrf: s!.csrf });

  it('senza token anti-CSRF → 403 CSRF_INVALID', async () => {
    expect(s, 'sessione dell’amministratore').not.toBeNull();
    const r = await raw('PUT', '/mail-settings', { cookie: s!.cookie, json: GOOD });
    expect(`${r.status}:${code(r)}`).toBe('403:CSRF_INVALID');
  });

  it('controlli di forma: host numerico o interno, CRLF, porte, mittenti con nome; mai la password nella risposta', async () => {
    const cases: [string, unknown, string][] = [
      ['campo in più', { ...GOOD, extra: 1 }, 'extra'],
      ['IPv4', { ...GOOD, host: '127.0.0.1' }, 'host'],
      ['IPv6', { ...GOOD, host: '[::1]' }, 'host'],
      ['un solo nome', { ...GOOD, host: 'localhost' }, 'host'],
      ['TLD numerico', { ...GOOD, host: '169.254.169.254.0' }, 'host'],
      ['CRLF nell’host', { ...GOOD, host: 'smtp.alfa.example\r\nRCPT TO:<x@y.example>' }, 'host'],
      ['porta non ammessa', { ...GOOD, port: 6379 }, 'port'],
      ['porta come testo', { ...GOOD, port: '587' }, 'port'],
      ['senza cifratura', { ...GOOD, security: 'none' }, 'security'],
      ['mittente con nome', { ...GOOD, from: 'Avvisi <avvisi@alfa.example>' }, 'from'],
      ['mittente con CRLF', { ...GOOD, from: 'a@alfa.example\r\nBcc: x@terzi.example' }, 'from'],
      ['risposte con LF', { ...GOOD, replyTo: 'a@alfa.example\nBcc: x@terzi.example' }, 'replyTo'],
      ['utente con CRLF', { ...GOOD, username: 'u\r\nRSET' }, 'username'],
      ['password con LF', { ...GOOD, password: PW + '\nQUIT' }, 'password'],
      ['password troppo lunga', { ...GOOD, password: PW.repeat(40) }, 'password'],
    ];
    for (const [label, body, field] of cases) {
      const r = await raw('PUT', '/mail-settings', { ...as(), json: body });
      expect(`${r.status}:${code(r)}:${r.body?.error?.details?.field}`, label).toBe(`400:VALIDATION_ERROR:${field}`);
      expect(r.text.includes(PW), label).toBe(false);
    }
    for (const [label, body] of [
      ['chiave con campo in più', { apiKey: KEY, x: 1 }],
      ['chiave con spazio', { apiKey: KEY + ' ' }],
      ['chiave con virgolette', { apiKey: KEY + '"' }],
      ['chiave lunghissima', { apiKey: 'sk-ant-' + 'a'.repeat(600) }],
    ] as [string, unknown][]) {
      const r = await raw('PUT', '/wizard/assistant/key', { ...as(), json: body });
      expect(`${r.status}:${code(r)}`, label).toBe('400:VALIDATION_ERROR');
      expect(r.text.includes(KEY), label).toBe(false);
    }
  });

  it('salvataggio: la password e la chiave non tornano mai; la password non si riusa verso un altro server', async () => {
    const p = await raw('PUT', '/mail-settings', { ...as(), json: GOOD });
    expect(p.status, show(p)).toBe(200);
    expect(p.text.includes(PW)).toBe(false);
    expect(p.body.passwordSet).toBe(true);
    expect(Object.keys(p.body)).not.toContain('password');
    const g = await raw('GET', '/mail-settings', as());
    expect(g.text.includes(PW)).toBe(false);
    const other = await raw('PUT', '/mail-settings', { ...as(), json: { ...GOOD, password: undefined, host: 'smtp.altro.example' } });
    expect(`${other.status}:${code(other)}`).toBe('400:MAIL_PASSWORD_REQUIRED');
    const k = await raw('PUT', '/wizard/assistant/key', { ...as(), json: { apiKey: KEY } });
    expect(k.status, show(k)).toBe(200);
    expect(k.text.includes(KEY) || k.text.includes(KEY.slice(-12))).toBe(false);
    expect(k.body.organizationKey).toBe(true);
  });

  it('la prova va solo all’indirizzo di chi prova: nessun destinatario scelto', async () => {
    const r = await raw('POST', '/mail-settings/test', { ...as(), json: { to: 'vittima@terzi.example' } });
    expect(`${r.status}:${code(r)}`).toBe('400:VALIDATION_ERROR');
  });

  it('giro 34: posta dell’organizzazione — modalità predefinita: per e-mail; modalità rigorosa: mai da quella posta', async () => {
    const p = await raw('PUT', '/mail-settings', { ...as(), json: GOOD });
    expect(p.status, show(p)).toBe(200);
    const v = await raw('GET', '/mail-settings', as());
    expect(v.body.source).toBe('organization');
    if (v.body.serverMail) return; // con la posta del server il caso è un altro
    const g = await raw('GET', '/access-governance', as());
    expect(g.status, show(g)).toBe(200);
    const strict = g.body.strictAccessGovernance === true;
    const inv = await raw('POST', `/users/${CHIARA}/invite`, as());
    expect(inv.status, show(inv)).toBe(200);
    if (strict) {
      // il seme di prova parte con il governo rigoroso acceso: nessun collegamento dalla posta scelta da chi amministra
      expect(v.body.accessLinksSource).toBe('none');
      expect(inv.body.deliveredTo).not.toBe('email');
    } else {
      expect(v.body.accessLinksSource).toBe('organization');
      expect(inv.body.link).toBeNull();
      expect(inv.body.deliveredTo).toBe('email');
    }
    // tolta la posta, il collegamento torna in mano come prima
    const d = await raw('DELETE', '/mail-settings', as());
    expect(d.body.removed).toBe(true);
    const inv2 = await raw('POST', `/users/${CHIARA}/invite`, as());
    expect(inv2.status, show(inv2)).toBe(200);
    expect(typeof inv2.body.link).toBe('string');
  });
});

describe('v31 giro 34 — «password dimenticata»', () => {
  it('risposta identica per indirizzi esistenti, senza password e sconosciuti', async () => {
    const strip = (r: Awaited<ReturnType<typeof raw>>) =>
      `${r.status}|${r.text}|${[...r.headers.keys()].filter((k) => !/^(date|x-request-id|(x-)?ratelimit-(remaining|reset))$/.test(k)).sort().join(',')}`;
    const a = await raw('POST', '/auth/password/forgot', { json: { email: 'davide.ruggiero@alfa.example' } });
    const b = await raw('POST', '/auth/password/forgot', { json: { email: 'sara.vitale@alfa.example' } });
    const c = await raw('POST', '/auth/password/forgot', { json: { email: `v31-${crypto.randomUUID().slice(0, 8)}@nessuno.example` } });
    expect(a.status).toBe(204);
    expect(strip(b)).toBe(strip(a));
    expect(strip(c)).toBe(strip(a));
  });
});
