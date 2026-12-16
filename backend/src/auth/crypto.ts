/**
 * Primitive crittografiche dell'accesso: token casuali, hash dei segreti, Argon2id per le password, AES-256-GCM per i
 * segreti TOTP, HMAC con chiave per i codici di recupero. Solo `node:crypto` (Argon2id nativo di Node ≥ 24.7, basato su
 * OpenSSL: nessun binario aggiuntivo da compilare su Windows).
 */
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promises as fs, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDevEnv, normalizeNodeEnv, type AppConfig, type AuthConfig } from '../config.js';

const b64u = (b: Buffer) => b.toString('base64url');

/** Token casuale opaco (256 bit, base64url): sessioni, sfide, collegamenti. */
export function randomToken(bytes = 32): string {
  return b64u(crypto.randomBytes(bytes));
}

/** Hash con cui un segreto ad alta entropia è conservato e cercato nel database (mai il segreto stesso). */
export function sha256hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Confronto a tempo costante di due stringhe (lunghezze diverse: falso, dopo un confronto di pari durata). */
export function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb) && a.length === b.length;
}

/** Token anti-CSRF legato alla sessione: HMAC del token di sessione (che solo il cookie httpOnly conosce). */
export function csrfTokenFor(sessionToken: string): string {
  return b64u(crypto.createHmac('sha256', sessionToken).update('agh-csrf-v1').digest());
}

/* ---------------------------------------------------------------- Argon2id ---------------------------------------------------------------- */

type Argon2Params = AuthConfig['argon2'];
const TAG_LENGTH = 32;

const argon2Raw = (password: string, salt: Buffer, p: Argon2Params): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const fn = (crypto as unknown as { argon2?: Function }).argon2;
    if (typeof fn !== 'function') {
      reject(new Error('Argon2id non disponibile: serve Node.js ≥ 24.7 (crypto.argon2)'));
      return;
    }
    fn(
      'argon2id',
      { message: Buffer.from(password.normalize('NFC'), 'utf8'), nonce: salt, parallelism: p.parallelism, tagLength: TAG_LENGTH, memory: p.memoryKiB, passes: p.passes },
      (err: Error | null, key: Buffer) => (err ? reject(err) : resolve(key)),
    );
  });

/** Hash della password nel formato PHC: `$argon2id$v=19$m=…,t=…,p=…$<sale>$<hash>` (base64 senza padding). */
export async function hashPassword(password: string, p: Argon2Params): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await argon2Raw(password, salt, p);
  const enc = (b: Buffer) => b.toString('base64').replace(/=+$/, '');
  return `$argon2id$v=19$m=${p.memoryKiB},t=${p.passes},p=${p.parallelism}$${enc(salt)}$${enc(key)}`;
}

const PHC = /^\$argon2id\$v=19\$m=(\d{1,7}),t=(\d{1,3}),p=(\d{1,2})\$([A-Za-z0-9+/]{16,})\$([A-Za-z0-9+/]{32,})$/;

function parsePhc(phc: string): { params: Argon2Params; salt: Buffer; hash: Buffer } | null {
  const m = PHC.exec(phc);
  if (!m) return null;
  return {
    params: { memoryKiB: Number(m[1]), passes: Number(m[2]), parallelism: Number(m[3]) },
    salt: Buffer.from(m[4], 'base64'),
    hash: Buffer.from(m[5], 'base64'),
  };
}

/** Verifica a tempo costante. Un hash illeggibile vale come password sbagliata (dopo lo stesso lavoro). */
export async function verifyPassword(password: string, phc: string, fallback: Argon2Params): Promise<boolean> {
  const parsed = parsePhc(phc);
  if (!parsed) {
    await argon2Raw(password, crypto.randomBytes(16), fallback);
    return false;
  }
  const key = await argon2Raw(password, parsed.salt, parsed.params);
  return key.length === parsed.hash.length && crypto.timingSafeEqual(key, parsed.hash);
}

/** L'hash usa parametri diversi da quelli configurati: va ricalcolato al prossimo accesso riuscito. */
export function needsRehash(phc: string, p: Argon2Params): boolean {
  const parsed = parsePhc(phc);
  return !parsed || parsed.params.memoryKiB !== p.memoryKiB || parsed.params.passes !== p.passes || parsed.params.parallelism !== p.parallelism;
}

const dummyHashes = new Map<string, Promise<string>>();
/**
 * Hash fittizio con i parametri correnti: per e-mail inesistenti e account senza password si verifica comunque una
 * password, così tempi e risposte non rivelano se l'account esiste.
 */
export function dummyHash(p: Argon2Params): Promise<string> {
  const k = `${p.memoryKiB}/${p.passes}/${p.parallelism}`;
  let h = dummyHashes.get(k);
  if (!h) {
    h = hashPassword(randomToken(24), p);
    dummyHashes.set(k, h);
  }
  return h;
}

/* ------------------------------------------------------- chiave dei segreti TOTP ------------------------------------------------------- */

const here = path.dirname(fileURLToPath(import.meta.url));
/** File della chiave di sviluppo (ignorato da git; mai `.env`). */
export const DEV_KEY_FILE = path.resolve(process.env.AUTH_DEV_KEY_FILE ?? path.join(here, '../../.auth-dev-key'));

function decodeKey(raw: string): Buffer {
  const buf = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (buf.length !== 32) throw new Error('AUTH_MFA_ENCRYPTION_KEY non valida: servono 32 byte');
  return buf;
}

let cachedDevKey: Buffer | null = null;
/**
 * Chiave AES-256 dei segreti TOTP: da AUTH_MFA_ENCRYPTION_KEY; in sviluppo e nei test, se manca, una chiave casuale
 * generata una volta e salvata in `backend/.auth-dev-key` (permessi 600, ignorato da git). In produzione senza chiave
 * l'avvio fallisce (assertSafeStartup).
 */
export function resolveMfaKey(cfg: Pick<AppConfig, 'nodeEnv' | 'auth'>): Buffer {
  if (cfg.auth.mfaEncryptionKey) return decodeKey(cfg.auth.mfaEncryptionKey);
  const nodeEnv = normalizeNodeEnv(cfg.nodeEnv);
  if (!isDevEnv(nodeEnv)) {
    throw new Error(`AUTH_MFA_ENCRYPTION_KEY mancante: obbligatoria con NODE_ENV=${nodeEnv} (NODE_ENV assente vale come produzione)`);
  }
  if (cachedDevKey) return cachedDevKey;
  try {
    cachedDevKey = decodeKey(readFileSync(DEV_KEY_FILE, 'utf8').trim());
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    const fresh = crypto.randomBytes(32);
    try {
      writeFileSync(DEV_KEY_FILE, fresh.toString('base64') + '\n', { flag: 'wx', mode: 0o600 });
      cachedDevKey = fresh;
    } catch (w) {
      if ((w as NodeJS.ErrnoException).code !== 'EEXIST') throw w;
      cachedDevKey = decodeKey(readFileSync(DEV_KEY_FILE, 'utf8').trim());
    }
  }
  restrictToCurrentUser(DEV_KEY_FILE);
  return cachedDevKey;
}

const restricted = new Set<string>();
/**
 * T-163: su Windows `mode 0o600` non ha effetto e il file eredita i permessi della cartella (lettura per
 * BUILTIN\Users). Qui si tolgono i permessi ereditati e si lascia il controllo completo al solo utente corrente
 * (`icacls`). Non bloccante: in caso di errore resta solo un avviso; una volta per file e per processo.
 */
export function restrictToCurrentUser(file: string): void {
  if (process.platform !== 'win32' || restricted.has(file)) return;
  restricted.add(file);
  const user = process.env.USERNAME?.trim();
  if (!user) return;
  const who = process.env.USERDOMAIN?.trim() ? `${process.env.USERDOMAIN.trim()}\\${user}` : user;
  execFile('icacls', [file, '/inheritance:r', '/grant:r', `${who}:F`], { windowsHide: true, timeout: 10_000 }, (err) => {
    if (err && (err as NodeJS.ErrnoException).code !== 'ENOENT') {
      process.emitWarning(`Permessi della chiave di sviluppo non ristretti (${path.basename(file)}): ${err.message.split('\n')[0]}`);
    }
  });
}

/** Solo per i test: dimentica la chiave di sviluppo letta. */
export async function _forgetDevKey() {
  cachedDevKey = null;
  await fs.rm(DEV_KEY_FILE, { force: true }).catch(() => undefined);
}

/** Cifra un segreto legandolo all'utente (AAD): un segreto copiato su un altro account non si decifra. */
export function encryptSecret(key: Buffer, plaintext: string, aad: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return `v1.${b64u(iv)}.${b64u(ct)}.${b64u(c.getAuthTag())}`;
}

export function decryptSecret(key: Buffer, enc: string, aad: string): string {
  const [v, iv, ct, tag] = enc.split('.');
  if (v !== 'v1' || !iv || !ct || !tag) throw new Error('segreto cifrato illeggibile');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  d.setAAD(Buffer.from(aad, 'utf8'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}

/** HMAC con una chiave derivata (HKDF) da quella dei segreti: i codici di recupero non si indovinano offline. */
export function recoveryCodeHash(key: Buffer, normalizedCode: string): string {
  const k = Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), Buffer.from('agh-recovery-codes-v1'), 32));
  return crypto.createHmac('sha256', k).update(normalizedCode, 'utf8').digest('hex');
}

/**
 * Cookie di dispositivo riconosciuto (OWASP, «Slow Down Online Guessing Attacks with Device Cookies»):
 * `v2.<emesso, secondi in base 36>.<nonce>.<mac>` con mac = HMAC (chiave derivata con HKDF) di emissione, nonce,
 * utente ed «epoca dei dispositivi» dell'account. L'utente e l'epoca non sono nel cookie: la firma si verifica contro
 * l'account trovato dall'e-mail, quindi un cookie vale solo per quell'account e solo finché l'epoca non cambia
 * (T-167: cambio o reimpostazione della password, cambio dei fattori, disattivazione, «esci da tutti i dispositivi").
 * La scadenza è verificata lato server sull'emissione firmata, non solo con il Max-Age del browser.
 */
function deviceKey(key: Buffer): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), Buffer.from('agh-device-cookie-v2'), 32));
}
const deviceMac = (key: Buffer, issued: string, nonce: string, userId: string, epoch: number) =>
  b64u(crypto.createHmac('sha256', deviceKey(key)).update(`v2|${issued}|${nonce}|${userId}|${epoch}`).digest());

export function newDeviceToken(key: Buffer, userId: string, epoch: number, now = Date.now()): string {
  const issued = Math.floor(now / 1000).toString(36);
  const nonce = randomToken(16);
  return `v2.${issued}.${nonce}.${deviceMac(key, issued, nonce, userId, epoch)}`;
}
/**
 * Nonce del cookie di dispositivo se la firma corrisponde all'utente e all'epoca attuale e il cookie non è scaduto
 * (`maxAgeSeconds`) né emesso nel futuro; altrimenti null. I cookie `v1` (senza data né epoca) non valgono più.
 */
export function verifyDeviceToken(key: Buffer, token: string, userId: string, epoch: number, maxAgeSeconds: number, now = Date.now()): string | null {
  const m = /^v2\.([0-9a-z]{1,10})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m) return null;
  if (!safeEqual(deviceMac(key, m[1], m[2], userId, epoch), m[3])) return null;
  const age = Math.floor(now / 1000) - parseInt(m[1], 36);
  if (!(age >= -60 && age <= maxAgeSeconds)) return null;
  return m[2];
}

/** Alfabeto senza caratteri ambigui (niente 0/O, 1/I/L). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** Codice di recupero `XXXX-XXXX` (≈ 40 bit), casuale con `crypto.randomInt` (nessuno sbilanciamento). */
export function newRecoveryCode(): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
/** Forma di confronto: maiuscole, senza spazi né trattini. */
export const normalizeRecoveryCode = (code: string) => code.replace(/[\s-]/g, '').toUpperCase();

/**
 * Giro 27 (T-235): codice di attivazione della consegna a conoscenza divisa, `XXXX-XXXX-XXXX` (12 caratteri
 * dell'alfabeto senza ambigui, ≈ 59 bit), con al più 5 tentativi per collegamento: non si indovina.
 */
export function newActivationCode(): string {
  let s = '';
  for (let i = 0; i < 12; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}
/** Impronta del codice (HMAC con chiave derivata, legata al collegamento): si conserva solo questa. */
export function activationCodeHash(key: Buffer, tokenId: string, code: string): string {
  const k = Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), Buffer.from('agh-activation-code-v1'), 32));
  return crypto.createHmac('sha256', k).update(`${tokenId}|${normalizeRecoveryCode(code)}`, 'utf8').digest('hex');
}
