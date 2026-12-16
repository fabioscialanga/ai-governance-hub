/**
 * Fase 19 — verifica OWASP (accesso vero, CSRF, modalità dimostrativa, configurazione). Funzioni di supporto per
 * `specs/v19-owasp.test.ts`: richieste grezze con cookie, TOTP (RFC 6238) calcolato dal test, sessione
 * dell'amministratore (Franco, CAIO + admin: attiva il secondo fattore al primo accesso).
 * Nessuna chiamata a sistemi esterni; nessun uso del modello vero.
 */
import crypto from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';

export const DEMO_PASSWORD = 'Accesso-Demo-2026';
export const TEMP_PASSWORD = 'Provvisoria-2026';
/** Segreto TOTP di sviluppo di Laura Conti (seed `backend/src/seed/auth-demo.ts`: dato finto e pubblico). */
export const LAURA_TOTP = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

export const EMAIL = {
  fserra: 'franco.serra@alfa.example',
  laura: 'laura.conti@alfa.example',
  marco: 'marco.rinaldi@alfa.example',
  giulia: 'giulia.moretti@alfa.example',
  paolo: 'paolo.greco@alfa.example',
  chiara: 'chiara.bassi@alfa.example',
  elena: 'elena.marchi@alfa.example',
  sara: 'sara.vitale@alfa.example',
  roberto: 'roberto.lombardi@alfa.example',
  davide: 'davide.ruggiero@alfa.example',
};

export const ID = {
  fserra: '20000000-0000-4000-8000-000000000001',
  laura: '20000000-0000-4000-8000-000000000002',
  marco: '20000000-0000-4000-8000-000000000003',
  chiara: '20000000-0000-4000-8000-000000000007',
  elena: '20000000-0000-4000-8000-000000000008',
  davide: '20000000-0000-4000-8000-000000000009',
  roberto: '20000000-0000-4000-8000-000000000010',
  anna: '20000000-0000-4000-8000-000000000101',
  luca: '20000000-0000-4000-8000-000000000102',
  irene: '20000000-0000-4000-8000-000000000105',
  nicola: '20000000-0000-4000-8000-000000000106',
  sysMarco: '30000000-0000-4000-8000-000000000013',
  sysLaura: '30000000-0000-4000-8000-000000000012',
};

export type Raw = { status: number; headers: Headers; body: any; text: string; ms: number };
export type RawOpts = { cookie?: string; csrf?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string>; user?: string };

export async function raw(method: string, path: string, o: RawOpts = {}): Promise<Raw> {
  const headers: Record<string, string> = { accept: 'application/json', ...(o.headers ?? {}) };
  if (o.cookie) headers.cookie = o.cookie;
  if (o.csrf) headers['x-csrf-token'] = o.csrf;
  if (o.user) headers['x-demo-user'] = o.user;
  let body = o.body;
  if (o.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(o.json);
  }
  const t0 = performance.now();
  const res = await fetch(config.baseUrl + path, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(config.requestTimeoutMs) });
  const text = await res.text();
  let parsed: any;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  return { status: res.status, headers: res.headers, body: parsed, text, ms: performance.now() - t0 };
}

export const show = (r: Raw) => `${r.status} ${r.text.slice(0, 300)}`;
export const code = (r: Raw) => r.body?.error?.code as string | undefined;

/** Cookie di sessione dalla risposta (nome con o senza prefisso __Host-). */
export function sessionCookieOf(r: Raw): string | undefined {
  return r.headers.getSetCookie().find((c) => /^(__Host-)?agh_session=[^;]+/.test(c) && !/Max-Age=0/i.test(c))?.split(';')[0];
}

export type Session = { cookie: string; csrf: string; body: any };

export async function sessionOf(cookie: string): Promise<Session> {
  const s = await raw('GET', '/auth/session', { cookie });
  if (s.status !== 200) throw new Error(`sessione non leggibile: ${show(s)}`);
  return { cookie, csrf: s.body.csrfToken, body: s.body };
}

/** Accesso con sola password (account senza secondo fattore). */
export async function passwordLogin(email: string, password = DEMO_PASSWORD): Promise<Session | { failed: Raw }> {
  const r = await raw('POST', '/auth/login', { json: { email, password } });
  const c = r.status === 200 && r.body?.status === 'ok' ? sessionCookieOf(r) : undefined;
  if (!c) return { failed: r };
  return sessionOf(c);
}

export function isSession(x: Session | { failed: Raw }): x is Session {
  return (x as Session).cookie !== undefined;
}

/* ----------------------------------------------------------------- TOTP ----------------------------------------------------------------- */

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32decode(s: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of s.replace(/[\s=-]/g, '').toUpperCase()) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Codice TOTP del passo corrente + `offset` (SHA-1, 6 cifre, 30 s). */
export function totp(secret: string, offset = 0, now = Date.now()): string {
  const step = Math.floor(now / 30_000) + offset;
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', b32decode(secret)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 1_000_000).padStart(6, '0');
}

/** `n` codici sicuramente sbagliati (diversi dai tre codici validi della finestra). */
export function wrongCodes(secret: string, n: number): string[] {
  const valid = new Set([-1, 0, 1, 2].map((o) => totp(secret, o)));
  const out: string[] = [];
  for (let i = 0; out.length < n; i++) {
    const c = String((271_829 + i * 7_919) % 1_000_000).padStart(6, '0');
    if (!valid.has(c)) out.push(c);
  }
  return out;
}

/* ------------------------------------------------------- amministratore (Franco) ------------------------------------------------------- */

let fserraSecret: string | null = null;
let lastStepUsed = -1;

/**
 * Nona riprova: i file della suite girano in processi diversi, e il secondo fattore di Franco si attiva una volta sola
 * per seed. Segreto di prova (database `agh_sec` usa e getta) e ultimo passo usato restano in `tests/.sec-env/`
 * (ignorata da git), così anche i file successivi aprono la sessione dell'amministratore. Mai stampati.
 */
const ADMIN_TOTP_FILE = fileURLToPath(new URL('../.sec-env/admin-totp.json', import.meta.url));
function saveAdminTotp() {
  if (!fserraSecret) return;
  try {
    mkdirSync(dirname(ADMIN_TOTP_FILE), { recursive: true });
    writeFileSync(ADMIN_TOTP_FILE, JSON.stringify({ base: config.baseUrl, secret: fserraSecret, last: lastStepUsed }), { mode: 0o600 });
  } catch {
    /* facoltativo */
  }
}
function loadAdminTotp() {
  try {
    const j = JSON.parse(readFileSync(ADMIN_TOTP_FILE, 'utf8')) as { base: string; secret: string; last: number };
    if (j.base !== config.baseUrl) return;
    fserraSecret ??= j.secret;
    if (j.secret === fserraSecret) lastStepUsed = Math.max(lastStepUsed, j.last);
  } catch {
    /* nessun file */
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Codice per un passo non ancora usato (il server rifiuta i passi ≤ all'ultimo consumato): il più vecchio della
 * finestra ±1 che sia successivo all'ultimo usato; se serve, attende il passo successivo (al più ~30 s).
 */
export async function freshCode(secret: string): Promise<{ code: string; step: number }> {
  for (;;) {
    const now = Date.now();
    const curr = Math.floor(now / 30_000);
    // Giro 24 (rosso v25 T-216 nella suite nera): il passo curr-1 scade alla FINE del passo corrente; calcolato a pochi
    // istanti dal confine e controllato dal server dopo (password ricontrollata, macchina carica) dava 401 INVALID_CODE.
    // Lo si usa solo se gli restano almeno 10 s; altrimenti il passo corrente (valido ancora ≥ 30 s). Stessa regola del
    // server (passo non ancora usato), nessun codice in più accettato.
    const oldOk = (curr + 1) * 30_000 - now >= 10_000;
    const step = Math.max(oldOk ? curr - 1 : curr, lastStepUsed + 1);
    if (step <= curr + 1) {
      lastStepUsed = step;
      // Giro 26: ogni uso del segreto di Franco si registra nel file condiviso (prima solo adminSession lo faceva: il test
      // TOTP di v19 consumava un passo senza salvarlo e il file successivo mandava un codice già usato → adminSession null)
      if (secret === fserraSecret) saveAdminTotp();
      return { code: totp(secret, step - curr, now), step };
    }
    await sleep((curr + 1) * 30_000 - now + 200);
  }
}

/**
 * Sessione vera di Franco (CAIO + amministratore degli accessi). Al primo accesso il secondo fattore è obbligatorio:
 * la funzione lo attiva con la sfida e ricorda il segreto; agli accessi successivi usa il codice del passo successivo
 * se quello corrente è già stato consumato. `null` se non è possibile (es. account bloccato da prove precedenti).
 */
export async function adminSession(): Promise<Session | null> {
  const r = await raw('POST', '/auth/login', { json: { email: EMAIL.fserra, password: DEMO_PASSWORD } });
  if (r.status !== 200) return null;
  if (r.body.status === 'mfa_setup_required') {
    const ch = r.body.challengeId as string;
    const setup = await raw('POST', '/auth/mfa/setup', { json: { challengeId: ch } });
    if (setup.status !== 200) return null;
    fserraSecret = setup.body.secret as string;
    lastStepUsed = -1;
    const en = await raw('POST', '/auth/mfa/enable', { json: { challengeId: ch, code: (await freshCode(fserraSecret)).code } });
    saveAdminTotp();
    const c = sessionCookieOf(en);
    return c ? sessionOf(c) : null;
  }
  if (r.body.status === 'mfa_required') {
    loadAdminTotp();
    if (!fserraSecret) return null;
    const v = await raw('POST', '/auth/mfa/verify', { json: { challengeId: r.body.challengeId, code: (await freshCode(fserraSecret)).code } });
    saveAdminTotp();
    const c = v.status === 200 ? sessionCookieOf(v) : undefined;
    return c ? sessionOf(c) : null;
  }
  const c = sessionCookieOf(r);
  return c ? sessionOf(c) : null;
}

export function rememberedAdminSecret(): string | null {
  return fserraSecret;
}

/**
 * ID dei fornitori del seed (gli UUID cambiano a ogni seed): quello collegato a due impieghi di responsabili diversi
 * (012 di Laura e 013 di Marco), un altro fornitore di Alfa, e un fornitore di Beta (presidio attivato se serve).
 */
let vendorIds: { shared: string; other: string } | null = null;
export async function alfaVendors(): Promise<{ shared: string; other: string }> {
  if (vendorIds) return vendorIds;
  const list = await raw('GET', '/vendors', { user: ID.fserra });
  if (list.status !== 200) throw new Error(`elenco fornitori: ${show(list)}`);
  let shared: string | undefined;
  for (const v of list.body as any[]) {
    const d = await raw('GET', `/vendors/${v.id}`, { user: ID.fserra });
    const sys = new Set(((d.body?.systems ?? []) as any[]).map((s) => s.systemId ?? s.id));
    if (sys.has(ID.sysLaura) && sys.has(ID.sysMarco)) shared = v.id;
  }
  const other = (list.body as any[]).find((v) => v.id !== shared)?.id;
  if (!shared || !other) throw new Error('fornitori del seed non trovati: eseguire sec-env.ps1 reset');
  vendorIds = { shared, other };
  return vendorIds;
}

export async function betaVendor(): Promise<string> {
  const list = await raw('GET', '/vendors', { user: ID.anna });
  const id = (list.body as any[] | undefined)?.[0]?.id;
  if (!id) throw new Error(`fornitore di Beta non trovato: ${show(list)}`);
  return id;
}

/** Upload multipart di un documento del fornitore (campi prima del file). */
export async function uploadVendorDoc(vendorId: string, user: string, fields: Record<string, string> = {}, file?: { name?: string; content?: string; type?: string }) {
  const form = new FormData();
  form.append('title', `[SEC-TEST v19] documento ${Math.random().toString(16).slice(2, 8)}`);
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const content = file?.content ?? `%PDF-1.4\n% v19 ${crypto.randomUUID()}\ntrailer <<>>\n%%EOF\n`;
  form.append('file', new Blob([content], { type: file?.type ?? 'application/pdf' }), file?.name ?? 'prova-v19.pdf');
  return raw('POST', `/vendors/${vendorId}/documents`, { user, body: form });
}

/** Conteggio degli stati (con il codice d'errore) di un gruppo di risposte. */
export function tally(rs: Raw[]): Record<string, number> {
  const t: Record<string, number> = {};
  for (const r of rs) {
    const k = `${r.status}${code(r) ? ':' + code(r) : ''}`;
    t[k] = (t[k] ?? 0) + 1;
  }
  return t;
}
