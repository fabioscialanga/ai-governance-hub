import 'dotenv/config';
import path from 'node:path';
import { parse as parsePgUrl } from 'pg-connection-string';
import { assistConfigFromEnv } from './wizard/assist/config.js';
import { EMAIL_LIMITS, emailConfigFromEnv, emailProductionProblems, type EmailConfig } from './email/config.js';
import { OUTBOUND_LIMITS, outboundConfigFromEnv, outboundProductionProblems, type OutboundConfig } from './connections/config.js';
import { CHAIN_HASH_ALGS, PQ_SIGN_ALGS } from './audit/hash-alg.js';

const env = process.env;

function int(name: string, fallback: number): number {
  const v = env[name];
  if (!v) return fallback;
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) throw new Error(`Variabile ${name} non numerica`);
  return n;
}

export type AppConfig = {
  /**
   * Ambiente, normalizzato (minuscole, senza spazi). Sicuro per impostazione predefinita (T-160): solo `development` e
   * `test` dichiarati valgono come sviluppo; qualunque altro valore, assenza compresa, vale come `production`.
   */
  nodeEnv: string;
  /**
   * Proxy inversi fidati (T-154): elenco esplicito di indirizzi/reti (TRUST_PROXY), passato a Fastify `trustProxy`.
   * Vuoto = nessun proxy fidato (l'indirizzo è quello della connessione). Mai `true` generico.
   */
  trustProxy: string[];
  /** Conservazione degli eventi di sicurezza con indirizzo e user agent (T-162), in giorni. */
  securityEventsRetentionDays: number;
  authMode: string;
  host: string;
  port: number;
  databaseUrl: string;
  /**
   * audit-0.10.3: limiti della sessione del database dell'applicazione (millisecondi): una transazione ferma non tiene
   * per sempre il lock della catena del registro del tenant. `statement_timeout`, `lock_timeout`,
   * `idle_in_transaction_session_timeout`.
   */
  dbTimeouts: { statementMs: number; lockMs: number; idleInTxMs: number };
  storageDir: string;
  maxUploadBytes: number;
  corsOrigins: string[];
  rateLimitMax: number;
  logLevel: string;
  referenceDate: string | null;
  /**
   * Modalità dimostrativa (header X-Demo-User, GET /demo-users). `null` = predefinita: accesa in sviluppo e nei test,
   * spenta in produzione (e in ogni NODE_ENV diverso da development/test). Variabile AUTH_DEMO_MODE=true|false.
   */
  authDemoMode: boolean | null;
  /** Consenso esplicito a tenere la modalità dimostrativa fuori da sviluppo/test (AUTH_DEMO_MODE_CONSENT). */
  authDemoConsent: string;
  auth: AuthConfig;
  /** Invio delle e-mail (src/email/config.ts): spento senza configurazione. */
  email: EmailConfig;
  /** Avvisi in uscita verso la chat aziendale (src/connections/config.ts, 0046): spenti senza configurazione. */
  outbound: OutboundConfig;
};

export type AuthConfig = {
  passwordMinLength: number;
  passwordMaxLength: number;
  idleTimeoutSeconds: number;
  absoluteTimeoutSeconds: number;
  challengeTtlSeconds: number;
  inviteTtlHours: number;
  resetTtlMinutes: number;
  /** ruoli (di governo, più `admin`) per cui il secondo fattore è obbligatorio */
  mfaRequiredRoles: string[];
  /** chiave AES-256-GCM per i segreti TOTP (base64 o hex, 32 byte): AUTH_MFA_ENCRYPTION_KEY */
  mfaEncryptionKey: string | null;
  /** cookie `Secure` con prefisso `__Host-` (predefinito: vero in produzione) */
  cookieSecure: boolean;
  /** indirizzo pubblico del frontend per i collegamenti di invito/reimpostazione */
  publicBaseUrl: string;
  /** origini ammesse per le richieste che modificano con il cookie (oltre alla stessa origine e a CORS_ORIGINS) */
  trustedOrigins: string[];
  maxFailures: number;
  /**
   * Errori di accesso per indirizzo nella finestra oltre i quali le richieste da quell'indirizzo vengono RALLENTATE
   * (mai bloccate: T-154). I dispositivi riconosciuti (cookie di dispositivo) non sono rallentati.
   */
  ipMaxFailures: number;
  /** Ritardo iniziale e massimo (ms) applicato all'accesso da un indirizzo oltre il limite. */
  ipSlowdownBaseMs: number;
  ipSlowdownMaxMs: number;
  /** Accessi rallentati contemporanei per indirizzo; gli altri attendono in coda FIFO (T-166). */
  ipSlowdownConcurrency: number;
  /** Lunghezza massima della coda per indirizzo e attesa massima in coda (ms); oltre → 429. */
  ipSlowdownQueue: number;
  ipSlowdownQueueWaitMs: number;
  /** Tetto globale di accessi rallentati in corso o in coda (tutti gli indirizzi). */
  slowdownGlobalMax: number;
  /** Per quanto vale come «recente» l'autenticazione della sessione per le azioni forti (T-165), in secondi. */
  reauthWindowSeconds: number;
  /** Durata del cookie di dispositivo riconosciuto (giorni; 0 = nessun cookie di dispositivo). */
  deviceCookieDays: number;
  failureWindowSeconds: number;
  lockBaseSeconds: number;
  lockMaxSeconds: number;
  forgotMaxPerWindow: number;
  argon2: { memoryKiB: number; passes: number; parallelism: number };
};

/** Frase di consenso per tenere la modalità dimostrativa fuori da sviluppo/test (vedi .env.example). */
export const DEMO_CONSENT_PHRASE = 'ACCETTO-UTENTI-DEMO-PUBBLICI';

function bool(name: string): boolean | null {
  const v = env[name]?.trim().toLowerCase();
  if (!v) return null;
  if (['1', 'true', 'yes', 'si', 'sì', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  throw new Error(`Variabile ${name} non valida (true|false)`);
}

function list(name: string, fallback: string): string[] {
  return (env[name] ?? fallback)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** NODE_ENV normalizzato: minuscole, senza spazi; vuoto o assente = `production` (fail closed, T-160). */
export function normalizeNodeEnv(raw: string | undefined | null): string {
  const v = (raw ?? '').trim().toLowerCase();
  return v || 'production';
}

/** Ambiente di sviluppo dichiarato (solo `development` o `test`, dopo la normalizzazione). */
export const isDevEnv = (nodeEnv: string) => nodeEnv === 'development' || nodeEnv === 'test';

/**
 * Seed e script dimostrativi (dati e credenziali finti, azzeramento del database): solo con NODE_ENV=development|test
 * dichiarato (T-160/T-163). Qualunque altro valore, assenza compresa, li rifiuta.
 */
export function assertDevelopmentEnv(what: string): void {
  const nodeEnv = normalizeNodeEnv(process.env.NODE_ENV);
  if (!isDevEnv(nodeEnv)) {
    throw new Error(
      `${what}: solo con NODE_ENV=development o test dichiarato (ora: ${process.env.NODE_ENV?.trim() || 'assente'}, che vale come produzione). Usare gli script npm (npm run db:seed …) o impostare NODE_ENV=development`,
    );
  }
}

/**
 * TRUST_PROXY: elenco di indirizzi IP o reti CIDR dei proxy fidati, oppure le parole chiave `loopback`, `linklocal`,
 * `uniquelocal`. Rifiutati `true`, `*`, numeri di salti e valori non riconosciuti: la fiducia cieca in
 * X-Forwarded-For permetterebbe a chiunque di scegliersi l'indirizzo (e quindi di aggirare i limiti).
 */
export const MIN_TRUST_PREFIX_V4 = 8;
export const MIN_TRUST_PREFIX_V6 = 32;
/**
 * T-171: copertura complessiva massima dell'elenco (dopo l'unione delle reti, parole chiave escluse): l'equivalente di
 * due reti /8 per IPv4 (1/128 degli indirizzi) e di due reti /32 per IPv6. Un elenco di tante reti strette non può
 * più sommarsi fino a «tutti».
 */
export const MAX_TRUST_COVERAGE_V4 = 2n ** 25n;
export const MAX_TRUST_COVERAGE_V6 = 2n ** 97n;

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
/** ::ffff:0:0/96: gli indirizzi IPv4 mappati in IPv6 (Fastify/proxy-addr li confrontano come IPv4). */
const MAPPED_V4_BASE = 0xffffn << 32n;

function v4ToBig(ip: string): bigint {
  return ip.split('.').reduce((n, p) => (n << 8n) | BigInt(Number(p)), 0n);
}

/** Indirizzo IPv6 (anche con IPv4 finale, es. ::ffff:1.2.3.4) → intero a 128 bit; null se non valido. */
function v6ToBig(ip: string): bigint | null {
  if (!/^[0-9a-f:.]+$/i.test(ip) || (ip.match(/::/g) ?? []).length > 1) return null;
  let s = ip;
  const lastColon = s.lastIndexOf(':');
  const last = s.slice(lastColon + 1);
  if (last.includes('.')) {
    // IPv4 finale → due gruppi esadecimali
    if (!IPV4_RE.test(last)) return null;
    const v = v4ToBig(last);
    s = `${s.slice(0, lastColon + 1)}${(v >> 16n).toString(16)}:${(v & 0xffffn).toString(16)}`;
  }
  const [head, rest] = s.includes('::') ? s.split('::') : [s, null];
  const h = head ? head.split(':') : [];
  const r = rest === null ? [] : rest ? rest.split(':') : [];
  if ([...h, ...r].some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
  const hex = (g: string) => BigInt(parseInt(g, 16));
  let groups: bigint[];
  if (rest === null) {
    if (h.length !== 8) return null;
    groups = h.map(hex);
  } else {
    const fill = 8 - h.length - r.length;
    if (fill < 1) return null;
    groups = [...h.map(hex), ...Array<bigint>(fill).fill(0n), ...r.map(hex)];
  }
  return groups.reduce((n, g) => (n << 16n) | g, 0n);
}

/** Unione di intervalli [inizio, fine] → numero di indirizzi coperti. */
function coverage(ranges: Array<[bigint, bigint]>): bigint {
  const sorted = [...ranges].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  let total = 0n;
  let cur: [bigint, bigint] | null = null;
  for (const [a, b] of sorted) {
    if (cur && a <= cur[1] + 1n) cur[1] = b > cur[1] ? b : cur[1];
    else {
      if (cur) total += cur[1] - cur[0] + 1n;
      cur = [a, b];
    }
  }
  if (cur) total += cur[1] - cur[0] + 1n;
  return total;
}

export function parseTrustProxy(raw: string | undefined): string[] {
  const items = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const keywords = ['loopback', 'linklocal', 'uniquelocal'];
  const tooWide = (it: string, why: string) =>
    new Error(
      `TRUST_PROXY non valida («${it}»): rete troppo ampia${why ? ` (${why})` : ''}. Ammesse reti di almeno /${MIN_TRUST_PREFIX_V4} per IPv4, /${MIN_TRUST_PREFIX_V6} per IPv6 e /${96 + MIN_TRUST_PREFIX_V4} per IPv4 mappati in IPv6, con copertura complessiva al più di due reti /8 IPv4 e due /32 IPv6. Indicare gli indirizzi dei proxy, non «tutti»`,
    );
  const v4: Array<[bigint, bigint]> = [];
  const v6: Array<[bigint, bigint]> = [];
  for (const it of items) {
    if (keywords.includes(it.toLowerCase())) continue;
    const [addr, pfx, extra] = it.split('/');
    const prefixOk = (max: number) => pfx === undefined || (/^\d{1,3}$/.test(pfx) && Number(pfx) <= max);
    if (extra === undefined && IPV4_RE.test(addr) && prefixOk(32)) {
      const prefix = pfx === undefined ? 32 : Number(pfx);
      // T-169: una rete troppo ampia equivale a «fidati di tutti» (0.0.0.0/0)
      if (prefix < MIN_TRUST_PREFIX_V4) throw tooWide(it, '');
      const size = 1n << BigInt(32 - prefix);
      const start = v4ToBig(addr) & ~(size - 1n);
      v4.push([start, start + size - 1n]);
      continue;
    }
    const n = extra === undefined && addr.includes(':') && prefixOk(128) ? v6ToBig(addr) : null;
    if (n !== null) {
      const prefix = pfx === undefined ? 128 : Number(pfx);
      const size = 1n << BigInt(128 - prefix);
      const start = n & ~(size - 1n);
      const end = start + size - 1n;
      if (prefix < MIN_TRUST_PREFIX_V6) throw tooWide(it, '');
      // T-171: la parte della rete dentro ::ffff:0:0/96 vale come rete IPv4 (proxy-addr confronta così i client IPv4)
      const mStart = MAPPED_V4_BASE;
      const mEnd = MAPPED_V4_BASE + 0xffffffffn;
      if (start <= mEnd && end >= mStart) {
        const a = start > mStart ? start : mStart;
        const b = end < mEnd ? end : mEnd;
        if (b - a + 1n > 1n << BigInt(32 - MIN_TRUST_PREFIX_V4)) throw tooWide(it, 'copre troppi indirizzi IPv4 (mappati in IPv6)');
        v4.push([a - mStart, b - mStart]);
      }
      v6.push([start, end]);
      continue;
    }
    throw new Error(
      `TRUST_PROXY non valida («${it}»): servono indirizzi IP o reti CIDR dei proxy fidati (oppure loopback, linklocal, uniquelocal), separati da virgole. «true», «*» e numeri di salti non sono ammessi`,
    );
  }
  // T-171: copertura complessiva, non la singola voce (256 reti /8 = tutto IPv4)
  if (coverage(v4) > MAX_TRUST_COVERAGE_V4) throw tooWide(raw ?? '', 'l’elenco nel suo insieme copre troppi indirizzi IPv4');
  if (coverage(v6) > MAX_TRUST_COVERAGE_V6) throw tooWide(raw ?? '', 'l’elenco nel suo insieme copre troppi indirizzi IPv6');
  return items.map((s) => (keywords.includes(s.toLowerCase()) ? s.toLowerCase() : s));
}

function loadAuthConfig(nodeEnv: string): AuthConfig {
  return {
    passwordMinLength: int('AUTH_PASSWORD_MIN_LENGTH', 12),
    passwordMaxLength: int('AUTH_PASSWORD_MAX_LENGTH', 128),
    idleTimeoutSeconds: int('AUTH_IDLE_TIMEOUT_SECONDS', 30 * 60),
    absoluteTimeoutSeconds: int('AUTH_ABSOLUTE_TIMEOUT_SECONDS', 8 * 60 * 60),
    challengeTtlSeconds: int('AUTH_CHALLENGE_TTL_SECONDS', 5 * 60),
    inviteTtlHours: int('AUTH_INVITE_TTL_HOURS', 72),
    resetTtlMinutes: int('AUTH_RESET_TTL_MINUTES', 60),
    mfaRequiredRoles: list('AUTH_MFA_REQUIRED_ROLES', 'caio,compliance,admin'),
    mfaEncryptionKey: env.AUTH_MFA_ENCRYPTION_KEY?.trim() || null,
    // T-160: Secure (e prefisso __Host-) ovunque tranne in sviluppo/test dichiarati
    cookieSecure: bool('AUTH_COOKIE_SECURE') ?? !isDevEnv(nodeEnv),
    publicBaseUrl: (env.AUTH_PUBLIC_BASE_URL?.trim() || 'http://localhost:5173').replace(/\/+$/, ''),
    trustedOrigins: list('AUTH_TRUSTED_ORIGINS', ''),
    maxFailures: int('AUTH_MAX_FAILURES', 5),
    ipMaxFailures: int('AUTH_IP_MAX_FAILURES', 50),
    ipSlowdownBaseMs: int('AUTH_IP_SLOWDOWN_BASE_MS', 1000),
    ipSlowdownMaxMs: int('AUTH_IP_SLOWDOWN_MAX_MS', 8000),
    ipSlowdownConcurrency: int('AUTH_IP_SLOWDOWN_CONCURRENCY', 32),
    ipSlowdownQueue: int('AUTH_IP_SLOWDOWN_QUEUE', 64),
    ipSlowdownQueueWaitMs: int('AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS', 15000),
    slowdownGlobalMax: int('AUTH_SLOWDOWN_GLOBAL_MAX', 2000),
    reauthWindowSeconds: int('AUTH_REAUTH_WINDOW_SECONDS', 300),
    deviceCookieDays: int('AUTH_DEVICE_COOKIE_DAYS', 180),
    failureWindowSeconds: int('AUTH_FAILURE_WINDOW_SECONDS', 15 * 60),
    lockBaseSeconds: int('AUTH_LOCK_BASE_SECONDS', 60),
    lockMaxSeconds: int('AUTH_LOCK_MAX_SECONDS', 15 * 60),
    forgotMaxPerWindow: int('AUTH_FORGOT_MAX_PER_WINDOW', 5),
    argon2: {
      memoryKiB: int('AUTH_ARGON2_MEMORY_KIB', 19456),
      passes: int('AUTH_ARGON2_PASSES', 2),
      parallelism: int('AUTH_ARGON2_PARALLELISM', 1),
    },
  };
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const nodeEnv = normalizeNodeEnv(overrides.nodeEnv ?? env.NODE_ENV);
  const auth = { ...loadAuthConfig(nodeEnv), ...(overrides.auth ?? {}) };
  const cfg: AppConfig = {
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    securityEventsRetentionDays: int('SECURITY_EVENTS_RETENTION_DAYS', 90),
    authMode: (env.AUTH_MODE ?? '').trim().toLowerCase(),
    host: env.HOST ?? '127.0.0.1',
    port: int('PORT', 3000),
    databaseUrl: env.DATABASE_URL ?? 'postgres://agh_app:agh_app_dev@127.0.0.1:5433/agh',
    dbTimeouts: {
      statementMs: int('DB_STATEMENT_TIMEOUT_MS', 30_000),
      lockMs: int('DB_LOCK_TIMEOUT_MS', 10_000),
      idleInTxMs: int('DB_IDLE_IN_TX_TIMEOUT_MS', 60_000),
    },
    storageDir: path.resolve(env.STORAGE_DIR ?? './storage'),
    maxUploadBytes: int('MAX_UPLOAD_BYTES', 25 * 1024 * 1024),
    corsOrigins: (env.CORS_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    rateLimitMax: int('RATE_LIMIT_MAX', 1000),
    logLevel: env.LOG_LEVEL ?? 'info',
    referenceDate: env.REFERENCE_DATE?.trim() || null,
    authDemoMode: bool('AUTH_DEMO_MODE'),
    authDemoConsent: env.AUTH_DEMO_MODE_CONSENT?.trim() ?? '',
    ...overrides,
    nodeEnv,
    auth,
    email: overrides.email ?? emailConfigFromEnv(env, nodeEnv, auth.publicBaseUrl),
    outbound: overrides.outbound ?? outboundConfigFromEnv(env, nodeEnv, env.APP_BASE_URL?.trim() || auth.publicBaseUrl),
  };
  return cfg;
}

const isDevLike = (cfg: AppConfig) => isDevEnv(normalizeNodeEnv(cfg.nodeEnv));
const hasDemoConsent = (cfg: AppConfig) => cfg.authDemoConsent === DEMO_CONSENT_PHRASE;

/**
 * Modalità dimostrativa richiesta dalla configurazione. Predefinita: accesa in sviluppo e nei test, spenta altrove.
 * Compatibilità: `AUTH_MODE=demo` (configurazione di prima) vale come richiesta esplicita.
 */
export function isDemoModeRequested(cfg: AppConfig): boolean {
  if (cfg.authDemoMode !== null && cfg.authDemoMode !== undefined) return cfg.authDemoMode;
  if (cfg.authMode === 'demo') return true;
  return isDevLike(cfg);
}

/**
 * Modalità dimostrativa effettiva (header X-Demo-User accettato, GET /demo-users presente).
 * In sviluppo/test basta la richiesta; altrove serve anche il consenso esplicito (AUTH_DEMO_MODE_CONSENT),
 * senza il quale l'avvio fallisce (assertSafeStartup).
 */
export function isDemoAuthEnabled(cfg: AppConfig): boolean {
  if (!isDemoModeRequested(cfg)) return false;
  return isDevLike(cfg) || hasDemoConsent(cfg);
}

/**
 * Minimi e massimi di produzione aggiunti con T-173 (i valori predefiniti stanno tutti dentro).
 * Argon2id: `workMin` = memoria × passi, tarato sull'ultima combinazione OWASP (7168 KiB × 5 = 35840).
 */
export const PROD_LIMITS = {
  slowdownQueue: { min: 16, max: 1000 },
  slowdownQueueWaitMs: { min: 5000, max: 60000 },
  forgotMaxPerWindow: 20,
  idleTimeoutSecondsMax: 8 * 3600,
  lockMaxSecondsMax: 24 * 3600,
  failureWindowSecondsMax: 24 * 3600,
  absoluteTimeoutSecondsMax: 24 * 3600,
  argon2: { memoryKiBMin: 7168, memoryKiBMax: 1048576, passesMax: 10, workMin: 35840, parallelismMax: 16 },
  // T-179 (sorv-0.2.1): parametri che con T-173 erano rimasti senza limite
  /** ruoli per cui il secondo fattore resta obbligatorio: almeno quelli predefiniti */
  mfaRequiredRolesMin: ['admin', 'caio', 'compliance'],
  challengeTtlSeconds: { min: 60, max: 15 * 60 },
  inviteTtlHours: { min: 1, max: 7 * 24 },
  resetTtlMinutes: { min: 5, max: 24 * 60 },
  rateLimitMax: { min: 60, max: 10_000 },
  maxUploadBytes: { min: 1024 * 1024, max: 100 * 1024 * 1024 },
  securityEventsRetentionDays: { min: 30, max: 400 },
  securityEventsMaxNewPerBucket: { min: 100, max: 100_000 },
  // audit-0.10.3: limiti della sessione del database (mai 0 = senza limite in produzione)
  dbStatementTimeoutMs: { min: 1000, max: 120_000 },
  dbLockTimeoutMs: { min: 500, max: 60_000 },
  dbIdleInTxTimeoutMs: { min: 5000, max: 600_000 },
  logLevels: ['fatal', 'error', 'warn', 'info'],
  wizardAi: { usdSessionMax: 50, callsSessionMax: 200, usdDayMax: 2000, callsDayMax: 50_000, timeoutMsMax: 120_000, turnDeadlineMsMax: 300_000 },
  /** 0044: algoritmi ammessi per le impronte delle righe nuove del registro (AUDIT_CHAIN_HASH, predefinito sha256) */
  auditChainHash: CHAIN_HASH_ALGS,
  /** 0044: algoritmi ammessi per la firma dell'impronta di testa (audit:keygen / audit:head --sign) */
  auditHeadSignAlgs: PQ_SIGN_ALGS,
  /** invio delle e-mail (controllati da emailProductionProblems; SMTP_TLS=none e EMAIL_TRANSPORT=file vietati) */
  email: EMAIL_LIMITS,
  /** avvisi verso la chat (controllati da outboundProductionProblems; OUTBOUND_TRANSPORT=simulated vietato, chiave dedicata obbligatoria) */
  outbound: OUTBOUND_LIMITS,
} as const;

/** Ruoli applicativi riconosciuti in AUTH_MFA_REQUIRED_ROLES (più `admin`, l'amministratore degli accessi). */
export const KNOWN_ROLES = ['caio', 'system_owner', 'compliance', 'security', 'procurement', 'auditor', 'hr', 'board', 'access_admin', 'admin'] as const;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
/**
 * Origine o indirizzo ammesso in produzione: URL assoluto http(s) senza credenziali; `https` obbligatorio salvo il
 * loopback (installazione provata sulla stessa macchina: i valori predefiniti puntano a localhost). Con `origin`
 * niente percorso, query o frammento (confronto esatto con l'intestazione Origin).
 */
function urlProblem(name: string, raw: string, origin: boolean): string | null {
  if (raw === '*' || raw.toLowerCase() === 'null') return `${name}: «${raw}» non ammesso (servono origini esatte)`;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return `${name}: «${raw.slice(0, 80)}» non è un indirizzo valido`;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return `${name}: solo http(s)`;
  if (u.username || u.password) return `${name}: niente credenziali nell'indirizzo`;
  if (u.protocol === 'http:' && !LOOPBACK_HOSTS.has(u.hostname)) return `${name}: in produzione serve https (http solo per localhost): «${raw.slice(0, 80)}»`;
  if (origin && (u.pathname !== '/' || u.search || u.hash || raw.endsWith('/'))) return `${name}: «${raw.slice(0, 80)}» deve essere un'origine (schema://host[:porta]) senza percorso`;
  return null;
}

/** Variabili con l'indirizzo di un database, tutte analizzate allo stesso modo (T-182). */
export const DB_URL_VARS = ['DATABASE_URL', 'DATABASE_ADMIN_URL', 'TEST_DATABASE_ADMIN_URL'] as const;
const DEV_DB_PASSWORDS = new Set(['agh_app_dev', 'agh_owner_dev']);
const TLS_MODES = new Set(['require', 'verify-ca', 'verify-full']);

/**
 * T-182: analisi dell'indirizzo del database come lo legge `pg` (pg-connection-string, la stessa libreria del driver):
 * host effettivo (il parametro `host=` sostituisce quello dell'URL; un percorso che inizia con «/» è un socket locale;
 * host vuoto → PGHOST o localhost; più host separati da virgola), utente e password effettivi, TLS effettivo.
 * Verso un host non locale, in produzione:
 * - serve `sslmode` esplicito tra require, verify-ca e verify-full (assente, disable, allow, prefer, no-verify → errore);
 * - `ssl=false`/`ssl=0` è rifiutato anche se accanto c'è uno sslmode (configurazione contraddittoria);
 * - con `uselibpqcompat=true`, `require` senza `sslrootcert` non verifica il certificato → errore (usare verify-full);
 * - un `host=` che sostituisce un host diverso scritto nell'URL è rifiutato (l'URL non direbbe dove si collega);
 * - le credenziali di sviluppo pubbliche (agh_app_dev, agh_owner_dev) sono rifiutate.
 */
export function dbUrlProblems(name: string, raw: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  let c: ReturnType<typeof parsePgUrl>;
  try {
    c = parsePgUrl(raw);
  } catch {
    return [`${name}: indirizzo del database non valido`];
  }
  const q = new URLSearchParams(raw.includes('?') ? raw.slice(raw.indexOf('?') + 1) : '');
  const urlHost = (/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^/?#:]*)/i.exec(raw)?.[1] ?? '').replace(/^\[|\]$/g, '').toLowerCase();
  const effective = String(c.host ?? '').trim() || String(env.PGHOST ?? '').trim() || 'localhost';
  const hosts = effective.split(',').map((h) => h.trim().replace(/^\[|\]$/g, '').toLowerCase()).filter(Boolean);
  const isLocal = (h: string) => h.startsWith('/') || LOOPBACK_HOSTS.has(h);
  const local = hosts.length > 0 && hosts.every(isLocal);
  const hostParam = q.get('host');
  if (hostParam !== null && urlHost && hostParam.trim().toLowerCase() !== urlHost) {
    out.push(`${name}: il parametro host= sostituisce l’host scritto nell’indirizzo («${urlHost}» → «${hostParam.slice(0, 60)}»): indica un solo host`);
  }
  if (local) return out;
  if (c.password && DEV_DB_PASSWORDS.has(String(c.password))) out.push(`${name}: credenziali di sviluppo pubbliche verso un database non locale`);
  const mode = (q.get('sslmode') ?? '').toLowerCase();
  const sslParam = (q.get('ssl') ?? '').toLowerCase();
  if (sslParam === 'false' || sslParam === '0') {
    out.push(`${name}: ssl=${sslParam} verso un database non locale (la connessione andrebbe in chiaro: togli ssl=false e usa sslmode=verify-full)`);
  } else if (!mode) {
    out.push(`${name}: verso un database non locale serve sslmode esplicito (verify-full consigliato, oppure require o verify-ca)`);
  } else if (!TLS_MODES.has(mode)) {
    out.push(`${name}: sslmode=${mode} verso un database non locale non garantisce una connessione cifrata e verificata: usa sslmode=verify-full (oppure require o verify-ca)`);
  } else if (mode === 'require' && (q.get('uselibpqcompat') ?? '').toLowerCase() === 'true' && !q.get('sslrootcert')) {
    out.push(`${name}: con uselibpqcompat=true, sslmode=require senza sslrootcert non verifica il certificato del server: usa sslmode=verify-full`);
  } else if (c.ssl === false || c.ssl === undefined) {
    out.push(`${name}: la connessione al database non locale risulterebbe in chiaro`);
  }
  return out;
}

/**
 * T-179: limiti di produzione per i parametri che non riguardano i tentativi di accesso. Ogni parametro di
 * configurazione è passato in rassegna in `CONFIG_REVIEW` (sotto): o ha un limite qui / in `protectionProblems`, o ha
 * la motivazione scritta del perché non serve.
 */
export function productionProblems(cfg: AppConfig, env: NodeJS.ProcessEnv = process.env): string[] {
  const p: string[] = [];
  const L = PROD_LIMITS;
  const range = (name: string, v: number, r: { min: number; max: number }) => {
    if (!Number.isFinite(v) || v < r.min || v > r.max) p.push(`${name} tra ${r.min} e ${r.max}`);
  };
  range('RATE_LIMIT_MAX', cfg.rateLimitMax, L.rateLimitMax);
  range('MAX_UPLOAD_BYTES', cfg.maxUploadBytes, L.maxUploadBytes);
  range('SECURITY_EVENTS_RETENTION_DAYS', cfg.securityEventsRetentionDays, L.securityEventsRetentionDays);
  range('DB_STATEMENT_TIMEOUT_MS', cfg.dbTimeouts.statementMs, L.dbStatementTimeoutMs);
  range('DB_LOCK_TIMEOUT_MS', cfg.dbTimeouts.lockMs, L.dbLockTimeoutMs);
  range('DB_IDLE_IN_TX_TIMEOUT_MS', cfg.dbTimeouts.idleInTxMs, L.dbIdleInTxTimeoutMs);
  if (env.SECURITY_EVENTS_MAX_NEW_PER_BUCKET !== undefined && env.SECURITY_EVENTS_MAX_NEW_PER_BUCKET.trim() !== '') {
    range('SECURITY_EVENTS_MAX_NEW_PER_BUCKET', Number(env.SECURITY_EVENTS_MAX_NEW_PER_BUCKET), L.securityEventsMaxNewPerBucket);
  }
  if (cfg.port < 1 || cfg.port > 65535) p.push('PORT tra 1 e 65535');
  if (!(L.logLevels as readonly string[]).includes(cfg.logLevel)) p.push(`LOG_LEVEL tra ${L.logLevels.join(', ')} (debug e trace possono scrivere dati delle richieste nei log)`);
  if (cfg.referenceDate) p.push('REFERENCE_DATE non ammessa in produzione (sposta l’orologio di scadenze, sessioni e punteggi)');
  if (cfg.corsOrigins.length === 0) p.push('CORS_ORIGINS: serve almeno l’origine del frontend');
  for (const o of cfg.corsOrigins) {
    const e = urlProblem('CORS_ORIGINS', o, true);
    if (e) p.push(e);
  }
  for (const o of cfg.auth.trustedOrigins) {
    const e = urlProblem('AUTH_TRUSTED_ORIGINS', o, true);
    if (e) p.push(e);
  }
  const base = urlProblem('AUTH_PUBLIC_BASE_URL', cfg.auth.publicBaseUrl, false);
  if (base) p.push(base);
  // T-182: credenziali di sviluppo e TLS verso un database non locale, con l'analisi dell'URL fatta come la fa `pg`
  for (const name of DB_URL_VARS) {
    const url = name === 'DATABASE_URL' ? cfg.databaseUrl : (env[name] ?? '');
    if (!url || !url.trim()) continue;
    p.push(...dbUrlProblems(name, url.trim(), env));
  }
  const ai = assistConfigFromEnv(env);
  const w = L.wizardAi;
  if (ai.caps.usdSession > w.usdSessionMax) p.push(`WIZARD_AI_MAX_USD_SESSION al più ${w.usdSessionMax}`);
  if (ai.caps.callsSession > w.callsSessionMax) p.push(`WIZARD_AI_MAX_CALLS_SESSION al più ${w.callsSessionMax}`);
  if (ai.caps.usdDay > w.usdDayMax) p.push(`WIZARD_AI_MAX_USD_TENANT_DAY al più ${w.usdDayMax}`);
  if (ai.caps.callsDay > w.callsDayMax) p.push(`WIZARD_AI_MAX_CALLS_TENANT_DAY al più ${w.callsDayMax}`);
  if (ai.timeoutMs > w.timeoutMsMax) p.push(`WIZARD_AI_TIMEOUT_MS al più ${w.timeoutMsMax}`);
  if (ai.turnDeadlineMs > w.turnDeadlineMsMax) p.push(`WIZARD_AI_TURN_DEADLINE_MS al più ${w.turnDeadlineMsMax}`);
  // 0044: algoritmo delle impronte delle righe nuove del registro (solo valori dell'elenco)
  const chainHash = (env.AUDIT_CHAIN_HASH ?? '').trim().toLowerCase();
  if (chainHash && !(L.auditChainHash as readonly string[]).includes(chainHash)) p.push(`AUDIT_CHAIN_HASH tra ${L.auditChainHash.join(', ')}`);
  // invio delle e-mail: TLS obbligatorio, niente trasporto su file, limiti di frequenza, indirizzo dei collegamenti
  if (cfg.email) p.push(...emailProductionProblems(cfg.email, (name, raw) => urlProblem(name, raw, false)));
  // avvisi verso la chat: chiave dedicata e diversa da quella dell'accesso, niente trasporto simulato, collegamento in https
  if (cfg.outbound) p.push(...outboundProductionProblems(cfg.outbound, cfg.auth.mfaEncryptionKey ?? null, (name, raw) => urlProblem(name, raw, false)));
  return p;
}

/**
 * T-179: rassegna di TUTTI i parametri di configurazione letti dal codice (variabili d'ambiente). Per ciascuno il
 * limite di produzione o la motivazione del perché non serve. Un test (`test/config-review.test.ts`) cerca nel codice
 * ogni variabile letta e fallisce se una manca da qui: un parametro nuovo non passa senza essere valutato.
 */
export const CONFIG_REVIEW: Record<string, string> = {
  // giro 19 (T-210): valori di riferimento della governance dei ruoli; letti all'avvio, negativi o non numerici → predefinito
  SEED_STRICT_ACCESS: 'Solo per il seed dimostrativo (mai letto dal server): «off» lascia spento il governo rigoroso degli accessi nelle due organizzazioni dimostrative; qualsiasi altro valore lo accende (predefinito). Nessun effetto sui dati veri.',
  ROLE_WAITING_HOURS:'Periodo di attesa senza seconda persona (predefinito 72). Abbassarlo indebolisce la regola: è una scelta del proprietario dell’istanza; minimo tecnico 24 ore (valori più bassi valgono 24, anche il database lo controlla). Il valore usato compare in ogni nomina (waitingUntil).',
  ROLE_INHERIT_MONTHS: 'Durata della parte in causa ereditata (predefinito 12); le decisioni già aperte alla nomina restano escluse comunque.',
  ROLE_RECENT_DAYS: 'Soglia dell’annotazione «ruolo da poco» sulle decisioni (predefinito 30): solo un’annotazione, non un permesso.',
  ROLE_PINGPONG_DAYS: 'Finestra dell’avviso urgente al vertice per il ritorno al ruolo precedente (predefinito 30): solo un avviso.',
  INVITE_LIMIT_PER_ADMIN_HOUR: 'Tetto agli inviti per amministratore (predefinito 10 l’ora); 0 blocca gli inviti. Protegge dalla generazione massiva di collegamenti.',
  INVITE_LIMIT_PER_TENANT_DAY: 'Tetto agli inviti per organizzazione (predefinito 50 al giorno); 0 blocca gli inviti.',
  ROLE_PROPOSAL_EXPIRY_DAYS: 'Giorni dopo i quali una proposta di ruolo o di credenziali non decisa scade (predefinito 14), con evento e avviso a chi l’ha fatta.',
  SECOND_PERSON_LOOKBACK_DAYS: 'Finestra (predefinito 90 giorni) in cui una seconda persona ammessa, anche disattivata o uscita dal ruolo, impedisce la modalità «nessuna seconda persona»: le proposte restano in attesa. Abbassarla indebolisce T-217.',
  ROLE_CONFIRM_REQUIRE_MFA: 'Chi conferma nomine e credenziali di chi governa deve avere il secondo fattore attivo e un’autenticazione recente (predefinito: acceso in ogni ambiente; si spegne solo con il valore false). Spegnerlo fa valere la conferma quanto una password.',
  CHAIN_VERIFY_SEGMENT_ROWS: 'Righe per segmento della verifica della catena (predefinito 20000, minimo 1): ogni segmento è una transazione di sola lettura con i limiti di CHAIN_VERIFY_LIMITS; cambia solo la durata dei segmenti, non che cosa si verifica.',
  // migrazione 0044: agilità crittografica della catena e firma ML-DSA dell'impronta di testa
  AUDIT_CHAIN_HASH: 'Sempre (ogni ambiente) tra sha256, sha384, sha512, sha3-256, sha3-512 (PROD_LIMITS.auditChainHash; un altro valore impedisce l’avvio, mai un ripiego). Vale solo per le righe NUOVE del registro; le righe vecchie restano con il loro algoritmo e si verificano con quello. Predefinito sha256 (come prima). sha3-* richiedono l’estensione pgcrypto (installata dalla 0044 se il database lo consente).',
  AUDIT_HEAD_SIGNING_KEY: 'Percorso della chiave privata ML-DSA, letta SOLO da «npm run audit:head -- --sign» (mai dal server). Il file non può stare dentro il progetto (il comando lo rifiuta) né nel database; vuoto = firma spenta. Nessun limite di valore: è un percorso.',
  AUDIT_HEAD_PUBLIC_KEY: 'Percorso della chiave pubblica ML-DSA per «npm run audit:verify -- --signature»: non è un segreto; stesso controllo «fuori dal progetto».',
  AUDIT_HEAD_MAX_AGE_DAYS: 'Facoltativa: giorni oltre i quali «npm run audit:verify -- --signature» non accetta una testa firmata come prova dello stato attuale (stessa cosa di --max-age-days). Vuota: nessun limite, la vecchiaia si stampa soltanto.',
  NODE_ENV: 'Fail closed (T-160): solo development/test dichiarati sono sviluppo; tutto il resto è produzione.',
  HOST: 'Nessun limite: in produzione si ascolta di norma dietro un proxy (0.0.0.0 o un indirizzo interno). La modalità dimostrativa senza consenso resta solo su loopback.',
  PORT: 'Tra 1 e 65535.',
  DATABASE_URL: 'Produzione (T-182, analisi come pg: host= , socket, PGHOST, più host): verso un host non locale servono sslmode=require|verify-ca|verify-full espliciti (rifiutati assente, disable, allow, prefer, no-verify, ssl=false, require con uselibpqcompat senza sslrootcert), niente host= che sostituisce l’host dell’URL, niente credenziali di sviluppo pubbliche. Il predefinito punta al loopback.',
  DATABASE_ADMIN_URL: 'Solo migrazioni, seed e create-admin (mai il server). Produzione: stessa analisi di DATABASE_URL (T-182); il seed rifiuta la produzione (T-163).',
  TEST_DATABASE_ADMIN_URL: 'Solo seed dei test (NODE_ENV=test); il seed rifiuta la produzione. Se impostata in produzione: stessa analisi di DATABASE_URL (T-182).',
  PGHOST: 'Letta solo per sapere dove si collega pg quando l’indirizzo del database non indica l’host (stessa regola del driver): l’host che ne risulta passa dall’analisi T-182 di DATABASE_URL.',
  STORAGE_DIR: 'Nessun limite: cartella scelta da chi installa; i nomi dei file sono casuali e mai derivati dall’utente.',
  MAX_UPLOAD_BYTES: 'Produzione: tra 1 MiB e 100 MiB (predefinito 25 MiB).',
  CORS_ORIGINS: 'Produzione: almeno una, origini esatte, niente «*» né «null», https salvo localhost.',
  RATE_LIMIT_MAX: 'Produzione: tra 60 e 10000 richieste al minuto per indirizzo (predefinito 1000).',
  LOG_LEVEL: 'Produzione: fatal, error, warn o info.',
  REFERENCE_DATE: 'Produzione: vietata (data simulata solo per demo e test).',
  TRUST_PROXY: 'Validata sempre (T-154/T-169/T-171): indirizzi o reti strette, copertura complessiva limitata.',
  SECURITY_EVENTS_RETENTION_DAYS: 'Produzione: tra 30 e 400 giorni (minimizzazione dei dati con indirizzo e user agent). Dalla 0032 (T-209) la soglia effettiva è nel database (security_retention_settings, solo il proprietario la cambia): questo valore va riportato lì.',
  DB_STATEMENT_TIMEOUT_MS: 'Produzione: tra 1000 e 120000 (predefinito 30000); limite di ogni istruzione dell’applicazione.',
  DB_LOCK_TIMEOUT_MS: 'Produzione: tra 500 e 60000 (predefinito 10000); attesa massima di un lock (anche quello della catena del registro).',
  DB_IDLE_IN_TX_TIMEOUT_MS: 'Produzione: tra 5000 e 600000 (predefinito 60000); una transazione aperta e ferma si chiude e libera i lock.',
  SECURITY_EVENTS_MAX_NEW_PER_BUCKET: 'Produzione: tra 100 e 100000.',
  DEADLINE_CLOCK: 'Nessun limite: «off» serve con più copie del server (l’orologio delle scadenze gira su una sola); non spegne nessun controllo delle rotte.',
  CATALOG_PATH: 'Nessun limite: file del catalogo scelto da chi installa, validato al caricamento.',
  WIZARD_BANK_PATH: 'Nessun limite: banca delle schede del Wizard, validata al caricamento.',
  AUTH_MODE: 'Compatibilità: «demo» vale come AUTH_DEMO_MODE=true, con le stesse regole (consenso fuori da sviluppo/test).',
  AUTH_DEMO_MODE: 'Fuori da sviluppo/test solo con AUTH_DEMO_MODE_CONSENT; senza consenso solo su loopback.',
  AUTH_DEMO_MODE_CONSENT: 'Frase esatta richiesta; nessun altro valore.',
  AUTH_COOKIE_SECURE: 'Produzione: false vietato.',
  AUTH_MFA_ENCRYPTION_KEY: 'Produzione: obbligatoria; sempre 32 byte.',
  AUTH_DEV_KEY_FILE: 'Solo sviluppo/test (chiave locale generata quando manca AUTH_MFA_ENCRYPTION_KEY); in produzione la chiave è obbligatoria e il file non si usa.',
  AUTH_MFA_REQUIRED_ROLES: 'Produzione: deve contenere almeno admin, caio e compliance; solo ruoli riconosciuti.',
  AUTH_PASSWORD_MIN_LENGTH: 'Sempre ≥ 8 (ASVS V6.2.1; predefinito 12).',
  AUTH_PASSWORD_MAX_LENGTH: 'Sempre tra 64 e 1024.',
  AUTH_IDLE_TIMEOUT_SECONDS: 'Sempre ≥ 60; produzione ≤ 8 ore (T-173).',
  AUTH_ABSOLUTE_TIMEOUT_SECONDS: 'Sempre ≥ inattività; produzione ≤ 24 ore (T-173).',
  AUTH_CHALLENGE_TTL_SECONDS: 'Produzione: tra 60 s e 15 minuti.',
  AUTH_INVITE_TTL_HOURS: 'Produzione: tra 1 ora e 7 giorni.',
  AUTH_RESET_TTL_MINUTES: 'Produzione: tra 5 minuti e 24 ore.',
  AUTH_PUBLIC_BASE_URL: 'Produzione: URL valido, https salvo localhost, senza credenziali.',
  AUTH_TRUSTED_ORIGINS: 'Produzione: origini esatte, https salvo localhost, niente «*».',
  AUTH_MAX_FAILURES: 'Produzione: tra 1 e 20 (T-169).',
  AUTH_IP_MAX_FAILURES: 'Produzione: tra 1 e 1000.',
  AUTH_IP_SLOWDOWN_BASE_MS: 'Produzione: ≥ 100.',
  AUTH_IP_SLOWDOWN_MAX_MS: 'Produzione: ≥ 1000 e ≥ base.',
  AUTH_IP_SLOWDOWN_CONCURRENCY: 'Produzione: tra 1 e 256.',
  AUTH_IP_SLOWDOWN_QUEUE: 'Produzione: tra 16 e 1000 (T-173).',
  AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS: 'Produzione: tra 5000 e 60000 (T-173).',
  AUTH_SLOWDOWN_GLOBAL_MAX: 'Produzione: tra 100 e 100000.',
  AUTH_REAUTH_WINDOW_SECONDS: 'Produzione: tra 30 e 3600.',
  AUTH_DEVICE_COOKIE_DAYS: 'Produzione: tra 0 e 400.',
  AUTH_FAILURE_WINDOW_SECONDS: 'Produzione: tra 60 e 86400 (24 ore).',
  AUTH_LOCK_BASE_SECONDS: 'Produzione: ≥ 10.',
  AUTH_LOCK_MAX_SECONDS: 'Produzione: ≥ 60, ≥ base e al più 86400 (24 ore).',
  AUTH_FORGOT_MAX_PER_WINDOW: 'Produzione: tra 1 e 20 (T-173).',
  AUTH_ARGON2_MEMORY_KIB: 'Produzione: tra 7168 e 1048576, memoria × passi ≥ 35840 (T-173).',
  AUTH_ARGON2_PASSES: 'Produzione: tra 1 e 10.',
  AUTH_ARGON2_PARALLELISM: 'Produzione: tra 1 e 16.',
  ANTHROPIC_API_KEY: 'Segreto, nessun limite di valore: letto solo dal fornitore del modello; senza chiave il modello è spento.',
  WIZARD_AI: 'Nessun limite: on/off; spegnere riduce la superficie.',
  WIZARD_AI_MODEL: 'Nessun limite: scelto da chi installa; un modello inesistente dà errori gestiti (ripiego, interruttore automatico).',
  WIZARD_AI_FALLBACK_MODEL: 'Come WIZARD_AI_MODEL.',
  WIZARD_AI_EFFORT: 'Già limitato a low|medium|high (altri valori → low).',
  WIZARD_AI_TIMEOUT_MS: 'Produzione: al più 120000.',
  WIZARD_AI_TURN_DEADLINE_MS: 'Produzione: al più 300000.',
  WIZARD_AI_MAX_USD_SESSION: 'Produzione: al più 50.',
  WIZARD_AI_MAX_CALLS_SESSION: 'Produzione: al più 200.',
  WIZARD_AI_MAX_USD_TENANT_DAY: 'Produzione: al più 2000.',
  WIZARD_AI_MAX_CALLS_TENANT_DAY: 'Produzione: al più 50000.',
  USERNAME: 'Variabile del sistema operativo (permessi del file della chiave di sviluppo, create-admin): non è configurazione.',
  USERDOMAIN: 'Variabile del sistema operativo (permessi del file della chiave di sviluppo): non è configurazione.',
  USER: 'Variabile del sistema operativo (create-admin): non è configurazione.',
  DOTENV_CONFIG_PATH: 'Percorso del file .env letto da dotenv: non cambia il comportamento, solo da dove si leggono le altre variabili (tutte controllate).',
  // invio delle e-mail (src/email/config.ts): senza configurazione resta spento; nei test l'ambiente non lo accende mai
  EMAIL_TRANSPORT: 'smtp | file | off (predefinito: smtp con SMTP_HOST, altrimenti off). Produzione: file vietato (scriverebbe su disco i collegamenti d’accesso).',
  EMAIL_WORKER: 'Nessun limite: «off» ferma il giro d’invio in questa copia del server (con più copie basta che giri su una; il lock per tenant evita doppioni). Le e-mail restano in coda.',
  EMAIL_FILE_DIR: 'Solo sviluppo (trasporto file, vietato in produzione): cartella scelta da chi installa.',
  EMAIL_MAX_PER_RECIPIENT_HOUR: 'Produzione: tra 1 e 200 (predefinito 20); oltre, le e-mail aspettano 15 minuti (mai perse). I collegamenti d’accesso non contano (hanno i limiti degli inviti).',
  EMAIL_MAX_PER_TENANT_HOUR: 'Produzione: tra 10 e 20000 (predefinito 500).',
  EMAIL_DIGEST_HOUR: 'Produzione: tra 0 e 23 (ora di Roma del riepilogo giornaliero, predefinito 7).',
  SMTP_HOST: 'Nome del server SMTP (solo lettere, cifre, punti e trattini); con SMTP_HOST l’invio si accende.',
  SMTP_PORT: 'Tra 1 e 65535 (predefinito 587; 465 = TLS implicito).',
  SMTP_USER: 'Segreto/credenziale, nessun limite di valore; se c’è serve anche SMTP_PASSWORD.',
  SMTP_PASSWORD: 'Segreto, nessun limite di valore; mai nei log né nel registro.',
  SMTP_FROM: 'Obbligatoria con l’invio acceso: solo l’indirizzo del mittente (niente nome, «<>», virgole o a capo: nessuna iniezione di intestazioni).',
  SMTP_TLS: 'starttls (predefinito, richiesto) | implicit | none. Produzione: none vietato. Il certificato del server si verifica sempre (TLS 1.2 o più).',
  APP_BASE_URL: 'Indirizzo dell’applicazione nei collegamenti delle e-mail (predefinito AUTH_PUBLIC_BASE_URL). Produzione: URL valido, https salvo localhost, senza credenziali. Mai dall’intestazione Host.',
  // avvisi verso la chat aziendale (src/connections/config.ts, 0046): senza configurazione restano spenti; nei test l'ambiente non li accende mai
  OUTBOUND_TRANSPORT: 'https | simulated | off (predefinito off; con OUTBOUND_ENCRYPTION_KEY: https in produzione, simulated in sviluppo). Produzione: simulated vietato (segnerebbe come inviati avvisi mai partiti).',
  OUTBOUND_ENCRYPTION_KEY: 'Segreto (32 byte, esadecimale o base64): cifra gli indirizzi dei canali (AES-256-GCM) e, dal giro 33, con sottochiavi proprie, la chiave dell’assistente e la password della posta salvate dalle organizzazioni (senza, in produzione non si salvano). Produzione: obbligatoria con l’uscita accesa e diversa da AUTH_MFA_ENCRYPTION_KEY; mai nel database, nei log o nel deposito. In sviluppo, se manca, si deriva da quella dell’accesso.',
  OUTBOUND_KEY_VERSION: 'Produzione: tra 1 e 32767 (predefinito 1). Con una chiave nuova si alza: i collegamenti cifrati con la precedente vanno in pausa e l’indirizzo si sostituisce con una nuova approvazione.',
  OUTBOUND_ALLOWED_HOSTS: 'Validata sempre: per tipo di chat (teams, slack) nomi DNS in minuscolo, niente IP, jolly «*.» solo con un suffisso di almeno tre etichette. Predefinito: teams=*.webhook.office.com,*.logic.azure.com;slack=hooks.slack.com. Il tenant non lo cambia.',
  OUTBOUND_MAX_PER_TENANT_HOUR: 'Produzione: tra 10 e 2000 (predefinito 100); oltre, gli avvisi aspettano 15 minuti. Per collegamento il tetto è fisso: 30 all’ora.',
  OUTBOUND_WORKER: 'Nessun limite: «off» ferma il giro d’invio verso la chat in questa copia del server (il lock per tenant evita doppioni). Gli avvisi restano in coda per 24 ore.',
  MAIL_TENANT_ALLOWED_PORTS: 'Giro 33: porte ammesse per la posta impostata dalle organizzazioni (predefinite 25, 465, 587, 2525). Forma controllata all’avvio; allargarla allarga le porte che un amministratore di organizzazione può far aprire al server.',
  MAIL_TENANT_PRIVATE_HOSTS: 'Giro 33: nomi di server di posta INTERNI che le organizzazioni possono usare (vuota = solo indirizzi pubblici). Solo nomi completi, niente IP né jolly; è un’eccezione esplicita alla difesa dalle connessioni verso la rete interna.',
};

/**
 * Valori che spengono o svuotano le protezioni contro i tentativi (T-169). In produzione impediscono l'avvio; in
 * sviluppo e nei test sono ammessi (l'ambiente dei test di sicurezza alza apposta il limite per indirizzo).
 */
export function protectionProblems(a: AuthConfig): string[] {
  const p: string[] = [];
  if (a.maxFailures < 1 || a.maxFailures > 20) p.push('AUTH_MAX_FAILURES deve essere tra 1 e 20');
  // T-171: un blocco di pochi secondi equivale a nessun blocco
  if (a.lockBaseSeconds < 10 || a.lockMaxSeconds < Math.max(60, a.lockBaseSeconds)) p.push('AUTH_LOCK_BASE_SECONDS ≥ 10 e AUTH_LOCK_MAX_SECONDS ≥ 60 e ≥ AUTH_LOCK_BASE_SECONDS');
  if (a.failureWindowSeconds < 60) p.push('AUTH_FAILURE_WINDOW_SECONDS ≥ 60');
  // residuo T-180: senza tetto un blocco di mesi chiude fuori l'utente legittimo (negazione del servizio mirata) e una
  // finestra lunghissima somma errori vecchi di settimane
  if (a.lockMaxSeconds > PROD_LIMITS.lockMaxSecondsMax) p.push(`AUTH_LOCK_MAX_SECONDS al più ${PROD_LIMITS.lockMaxSecondsMax} (24 ore)`);
  if (a.failureWindowSeconds > PROD_LIMITS.failureWindowSecondsMax) p.push(`AUTH_FAILURE_WINDOW_SECONDS al più ${PROD_LIMITS.failureWindowSecondsMax} (24 ore)`);
  if (a.ipMaxFailures < 1 || a.ipMaxFailures > 1000) p.push('AUTH_IP_MAX_FAILURES deve essere tra 1 e 1000');
  if (a.ipSlowdownBaseMs < 100) p.push('AUTH_IP_SLOWDOWN_BASE_MS ≥ 100 (0 spegne il rallentamento)');
  if (a.ipSlowdownMaxMs < Math.max(1000, a.ipSlowdownBaseMs)) p.push('AUTH_IP_SLOWDOWN_MAX_MS ≥ 1000 e ≥ AUTH_IP_SLOWDOWN_BASE_MS (0 spegne il rallentamento)');
  // T-171: coda o attesa a 0 riportano il 429 immediato di T-166; posti enormi tolgono il limite alla forza bruta
  // parallela da un indirizzo; un tetto globale minuscolo manda in 429 ogni accesso rallentato
  if (a.ipSlowdownConcurrency < 1 || a.ipSlowdownConcurrency > 256) p.push('AUTH_IP_SLOWDOWN_CONCURRENCY tra 1 e 256');
  // T-173: una coda di pochi posti o un'attesa di un secondo valgono quanto il 429 immediato; una coda enorme con
  // attesa lunga tiene in sospeso migliaia di richieste per indirizzo (memoria)
  if (a.ipSlowdownQueue < PROD_LIMITS.slowdownQueue.min || a.ipSlowdownQueue > PROD_LIMITS.slowdownQueue.max)
    p.push(`AUTH_IP_SLOWDOWN_QUEUE tra ${PROD_LIMITS.slowdownQueue.min} e ${PROD_LIMITS.slowdownQueue.max} (con meno posti chi arriva riceve subito 429)`);
  if (a.ipSlowdownQueueWaitMs < PROD_LIMITS.slowdownQueueWaitMs.min || a.ipSlowdownQueueWaitMs > PROD_LIMITS.slowdownQueueWaitMs.max)
    p.push(`AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS tra ${PROD_LIMITS.slowdownQueueWaitMs.min} e ${PROD_LIMITS.slowdownQueueWaitMs.max}`);
  if (a.slowdownGlobalMax < 100 || a.slowdownGlobalMax > 100000) p.push('AUTH_SLOWDOWN_GLOBAL_MAX tra 100 e 100000');
  if (a.forgotMaxPerWindow < 1 || a.forgotMaxPerWindow > PROD_LIMITS.forgotMaxPerWindow)
    p.push(`AUTH_FORGOT_MAX_PER_WINDOW tra 1 e ${PROD_LIMITS.forgotMaxPerWindow}`);
  // T-173: sessioni senza limite pratico
  if (a.idleTimeoutSeconds > PROD_LIMITS.idleTimeoutSecondsMax)
    p.push(`AUTH_IDLE_TIMEOUT_SECONDS al più ${PROD_LIMITS.idleTimeoutSecondsMax} (8 ore)`);
  if (a.absoluteTimeoutSeconds > PROD_LIMITS.absoluteTimeoutSecondsMax)
    p.push(`AUTH_ABSOLUTE_TIMEOUT_SECONDS al più ${PROD_LIMITS.absoluteTimeoutSecondsMax} (24 ore)`);
  // T-173: Argon2id non sotto le combinazioni minime del cheat sheet OWASP (47104×1, 19456×2, 12288×3, 9216×4, 7168×5)
  const ar = a.argon2;
  if (
    ar.memoryKiB < PROD_LIMITS.argon2.memoryKiBMin ||
    ar.memoryKiB > PROD_LIMITS.argon2.memoryKiBMax ||
    ar.passes < 1 ||
    ar.passes > PROD_LIMITS.argon2.passesMax ||
    ar.memoryKiB * ar.passes < PROD_LIMITS.argon2.workMin ||
    ar.parallelism < 1 ||
    ar.parallelism > PROD_LIMITS.argon2.parallelismMax
  )
    p.push(
      `AUTH_ARGON2_MEMORY_KIB × AUTH_ARGON2_PASSES troppo deboli o fuori misura: memoria tra ${PROD_LIMITS.argon2.memoryKiBMin} e ${PROD_LIMITS.argon2.memoryKiBMax} KiB, passi tra 1 e ${PROD_LIMITS.argon2.passesMax}, memoria × passi ≥ ${PROD_LIMITS.argon2.workMin} (es. 19456 × 2, 12288 × 3, 9216 × 4), AUTH_ARGON2_PARALLELISM tra 1 e ${PROD_LIMITS.argon2.parallelismMax}`,
    );
  if (a.reauthWindowSeconds < 30 || a.reauthWindowSeconds > 3600) p.push('AUTH_REAUTH_WINDOW_SECONDS tra 30 e 3600');
  if (a.deviceCookieDays < 0 || a.deviceCookieDays > 400) p.push('AUTH_DEVICE_COOKIE_DAYS tra 0 e 400');
  // T-179: secondo fattore, scadenze di sfide e collegamenti
  const missing = PROD_LIMITS.mfaRequiredRolesMin.filter((r) => !a.mfaRequiredRoles.includes(r));
  if (missing.length) p.push(`AUTH_MFA_REQUIRED_ROLES deve contenere almeno ${PROD_LIMITS.mfaRequiredRolesMin.join(', ')} (mancano: ${missing.join(', ')})`);
  const unknown = a.mfaRequiredRoles.filter((r) => !(KNOWN_ROLES as readonly string[]).includes(r));
  if (unknown.length) p.push(`AUTH_MFA_REQUIRED_ROLES: ruoli non riconosciuti (${unknown.map((r) => r.slice(0, 30)).join(', ')})`);
  const rng = (name: string, v: number, r: { min: number; max: number }) => {
    if (v < r.min || v > r.max) p.push(`${name} tra ${r.min} e ${r.max}`);
  };
  rng('AUTH_CHALLENGE_TTL_SECONDS', a.challengeTtlSeconds, PROD_LIMITS.challengeTtlSeconds);
  rng('AUTH_INVITE_TTL_HOURS', a.inviteTtlHours, PROD_LIMITS.inviteTtlHours);
  rng('AUTH_RESET_TTL_MINUTES', a.resetTtlMinutes, PROD_LIMITS.resetTtlMinutes);
  return p;
}

/** Fail closed: combinazioni pericolose impediscono l'avvio (threat model §6). */
export function assertSafeStartup(cfg: AppConfig): void {
  if (!isDevLike(cfg)) {
    // T-160: senza NODE_ENV (o con un valore diverso da development/test) il server si comporta da produzione
    const hint = `NODE_ENV=${process.env.NODE_ENV?.trim() ? process.env.NODE_ENV.trim() : '(assente)'} vale come produzione; per lo sviluppo locale dichiarare NODE_ENV=development (in backend/.env o con «npm run dev» / «npm run start:dev»)`;
    if (isDemoModeRequested(cfg) && !hasDemoConsent(cfg)) {
      throw new Error(
        `Modalità dimostrativa (AUTH_DEMO_MODE/AUTH_MODE=demo) non ammessa con NODE_ENV=${cfg.nodeEnv} senza consenso esplicito (AUTH_DEMO_MODE_CONSENT). ${hint}`,
      );
    }
    if (!cfg.auth.mfaEncryptionKey) {
      throw new Error(`AUTH_MFA_ENCRYPTION_KEY mancante: obbligatoria con NODE_ENV=${cfg.nodeEnv}. ${hint}`);
    }
    if (!cfg.auth.cookieSecure) {
      throw new Error(`AUTH_COOKIE_SECURE=false non ammesso con NODE_ENV=${cfg.nodeEnv}: in produzione il cookie di sessione è sempre Secure con prefisso __Host-. ${hint}`);
    }
    // T-169: fuori sviluppo le protezioni contro i tentativi non si spengono con la configurazione
    const weak = protectionProblems(cfg.auth);
    if (weak.length) {
      throw new Error(`Protezioni dell'accesso disattivate o troppo deboli con NODE_ENV=${cfg.nodeEnv}: ${weak.join('; ')}. ${hint}`);
    }
    // T-179: gli altri parametri con un limite di produzione (rassegna completa in CONFIG_REVIEW)
    const bad = productionProblems(cfg);
    if (bad.length) {
      throw new Error(`Configurazione non ammessa con NODE_ENV=${cfg.nodeEnv}: ${bad.join('; ')}. ${hint}`);
    }
  }
  if (cfg.auth.mfaEncryptionKey) {
    const raw = cfg.auth.mfaEncryptionKey;
    const buf = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
    if (buf.length !== 32) throw new Error('AUTH_MFA_ENCRYPTION_KEY non valida: servono 32 byte (base64 o 64 cifre esadecimali)');
  }
  if (cfg.auth.passwordMinLength < 8 || cfg.auth.passwordMaxLength < 64 || cfg.auth.passwordMaxLength > 1024) {
    throw new Error('AUTH_PASSWORD_MIN_LENGTH deve essere almeno 8 e AUTH_PASSWORD_MAX_LENGTH tra 64 e 1024');
  }
  if (cfg.auth.idleTimeoutSeconds < 60 || cfg.auth.absoluteTimeoutSeconds < cfg.auth.idleTimeoutSeconds) {
    throw new Error('Scadenze di sessione non valide (AUTH_IDLE_TIMEOUT_SECONDS ≥ 60 e ≤ AUTH_ABSOLUTE_TIMEOUT_SECONDS)');
  }
  if (isDemoAuthEnabled(cfg) && !hasDemoConsent(cfg)) {
    const loopback = ['127.0.0.1', '::1', 'localhost'];
    if (!loopback.includes(cfg.host)) {
      throw new Error(`Modalità dimostrativa ammessa solo in ascolto su loopback (HOST=${cfg.host})`);
    }
  }
}
