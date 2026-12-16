/**
 * T-173 (docs/sicurezza/06-verifica-owasp.md §0.3): in produzione l'avvio rifiuta coda del rallentamento minuscola o
 * enorme, attesa in coda troppo breve o troppo lunga, sessioni senza limite pratico, Argon2 sotto i minimi OWASP e
 * richieste di recupero password senza tetto. In sviluppo e nei test gli stessi valori restano ammessi.
 * Test di sola configurazione: nessun database.
 */
import { describe, expect, it } from 'vitest';
import { assertSafeStartup, loadConfig, PROD_LIMITS } from '../src/config.js';

const KEY = Buffer.alloc(32, 7).toString('base64');
// T-179: anche i parametri con un limite di produzione aggiunto dopo (il .env di sviluppo può alzarli)
const T179 = ['RATE_LIMIT_MAX', 'MAX_UPLOAD_BYTES', 'SECURITY_EVENTS_RETENTION_DAYS', 'SECURITY_EVENTS_MAX_NEW_PER_BUCKET', 'LOG_LEVEL', 'REFERENCE_DATE', 'CORS_ORIGINS', 'AUTH_TRUSTED_ORIGINS', 'AUTH_PUBLIC_BASE_URL', 'AUTH_MFA_REQUIRED_ROLES', 'AUTH_CHALLENGE_TTL_SECONDS', 'AUTH_INVITE_TTL_HOURS', 'AUTH_RESET_TTL_MINUTES', 'DATABASE_URL', 'DATABASE_ADMIN_URL', 'PORT'];
const BASE = { AUTH_MODE: undefined, AUTH_DEMO_MODE: undefined, AUTH_COOKIE_SECURE: undefined, TRUST_PROXY: undefined, AUTH_MFA_ENCRYPTION_KEY: KEY, ...Object.fromEntries(T179.map((k) => [k, undefined])) };
const TOUCHED = [
  'AUTH_IP_SLOWDOWN_QUEUE',
  'AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS',
  'AUTH_IDLE_TIMEOUT_SECONDS',
  'AUTH_ABSOLUTE_TIMEOUT_SECONDS',
  'AUTH_ARGON2_MEMORY_KIB',
  'AUTH_ARGON2_PASSES',
  'AUTH_ARGON2_PARALLELISM',
  'AUTH_FORGOT_MAX_PER_WINDOW',
];

function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const all: Record<string, string | undefined> = { ...Object.fromEntries(TOUCHED.map((k) => [k, undefined])), ...vars };
  const saved = Object.fromEntries(Object.keys(all).map((k) => [k, process.env[k]]));
  try {
    for (const [k, v] of Object.entries(all)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const prod = (vars: Record<string, string>) => ({ ...BASE, NODE_ENV: 'production', ...vars });
const dev = (vars: Record<string, string>) => ({ ...BASE, NODE_ENV: 'development', ...vars });

describe('T-173 minimi e massimi di produzione', () => {
  it('i valori predefiniti restano validi in produzione', () => {
    withEnv(prod({}), () => expect(() => assertSafeStartup(loadConfig())).not.toThrow());
  });

  const rejected: Array<[string, Record<string, string>, RegExp]> = [
    ['coda 1', { AUTH_IP_SLOWDOWN_QUEUE: '1' }, /AUTH_IP_SLOWDOWN_QUEUE tra 16 e 1000/],
    ['coda 15', { AUTH_IP_SLOWDOWN_QUEUE: '15' }, /AUTH_IP_SLOWDOWN_QUEUE/],
    ['coda 10000', { AUTH_IP_SLOWDOWN_QUEUE: '10000' }, /AUTH_IP_SLOWDOWN_QUEUE/],
    ['attesa 1000 ms', { AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS: '1000' }, /AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS tra 5000 e 60000/],
    ['attesa 4999 ms', { AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS: '4999' }, /AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS/],
    ['attesa 120 s', { AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS: '120000' }, /AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS/],
    ['coda 10000 con attesa 120 s', { AUTH_IP_SLOWDOWN_QUEUE: '10000', AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS: '120000' }, /AUTH_IP_SLOWDOWN_QUEUE tra.*AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS/],
    ['assoluta 10 anni', { AUTH_ABSOLUTE_TIMEOUT_SECONDS: String(10 * 365 * 86400) }, /AUTH_ABSOLUTE_TIMEOUT_SECONDS al più 86400/],
    ['inattività 30 giorni', { AUTH_IDLE_TIMEOUT_SECONDS: String(30 * 86400), AUTH_ABSOLUTE_TIMEOUT_SECONDS: String(30 * 86400) }, /AUTH_IDLE_TIMEOUT_SECONDS al più 28800/],
    ['Argon2 8 KiB × 1', { AUTH_ARGON2_MEMORY_KIB: '8', AUTH_ARGON2_PASSES: '1' }, /AUTH_ARGON2_MEMORY_KIB × AUTH_ARGON2_PASSES/],
    ['Argon2 19456 × 1', { AUTH_ARGON2_MEMORY_KIB: '19456', AUTH_ARGON2_PASSES: '1' }, /AUTH_ARGON2/],
    ['Argon2 4096 × 10', { AUTH_ARGON2_MEMORY_KIB: '4096', AUTH_ARGON2_PASSES: '10' }, /AUTH_ARGON2/],
    ['Argon2 passi 0', { AUTH_ARGON2_PASSES: '0' }, /AUTH_ARGON2/],
    ['Argon2 memoria 4 GiB', { AUTH_ARGON2_MEMORY_KIB: String(4 * 1048576) }, /AUTH_ARGON2/],
    ['Argon2 parallelismo 0', { AUTH_ARGON2_PARALLELISM: '0' }, /AUTH_ARGON2_PARALLELISM/],
    ['recupero 100000', { AUTH_FORGOT_MAX_PER_WINDOW: '100000' }, /AUTH_FORGOT_MAX_PER_WINDOW tra 1 e 20/],
    ['recupero 21', { AUTH_FORGOT_MAX_PER_WINDOW: '21' }, /AUTH_FORGOT_MAX_PER_WINDOW/],
  ];

  for (const [name, vars, msg] of rejected) {
    it(`produzione rifiuta: ${name} (messaggio chiaro); sviluppo ammette`, () => {
      withEnv(prod(vars), () => {
        expect(() => assertSafeStartup(loadConfig())).toThrow(/Protezioni dell'accesso disattivate o troppo deboli/);
        expect(() => assertSafeStartup(loadConfig())).toThrow(msg);
      });
      withEnv(dev(vars), () => expect(() => assertSafeStartup(loadConfig())).not.toThrow());
    });
  }

  it('produzione accetta i valori ai bordi e le combinazioni OWASP', () => {
    const ok: Array<Record<string, string>> = [
      { AUTH_IP_SLOWDOWN_QUEUE: String(PROD_LIMITS.slowdownQueue.min), AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS: String(PROD_LIMITS.slowdownQueueWaitMs.min) },
      { AUTH_IP_SLOWDOWN_QUEUE: String(PROD_LIMITS.slowdownQueue.max), AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS: String(PROD_LIMITS.slowdownQueueWaitMs.max) },
      { AUTH_IDLE_TIMEOUT_SECONDS: '28800', AUTH_ABSOLUTE_TIMEOUT_SECONDS: '86400' },
      { AUTH_ARGON2_MEMORY_KIB: '47104', AUTH_ARGON2_PASSES: '1' },
      { AUTH_ARGON2_MEMORY_KIB: '19456', AUTH_ARGON2_PASSES: '2' },
      { AUTH_ARGON2_MEMORY_KIB: '12288', AUTH_ARGON2_PASSES: '3' },
      { AUTH_ARGON2_MEMORY_KIB: '9216', AUTH_ARGON2_PASSES: '4' },
      { AUTH_ARGON2_MEMORY_KIB: '7168', AUTH_ARGON2_PASSES: '5' },
      { AUTH_ARGON2_MEMORY_KIB: '65536', AUTH_ARGON2_PASSES: '3', AUTH_ARGON2_PARALLELISM: '4' },
      { AUTH_FORGOT_MAX_PER_WINDOW: '1' },
      { AUTH_FORGOT_MAX_PER_WINDOW: '20' },
    ];
    for (const vars of ok) withEnv(prod(vars), () => expect(() => assertSafeStartup(loadConfig()), JSON.stringify(vars)).not.toThrow());
  });

  it('più problemi insieme finiscono tutti nello stesso messaggio', () => {
    withEnv(prod({ AUTH_IP_SLOWDOWN_QUEUE: '1', AUTH_ARGON2_MEMORY_KIB: '8', AUTH_FORGOT_MAX_PER_WINDOW: '100000' }), () => {
      let msg = '';
      try {
        assertSafeStartup(loadConfig());
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).toMatch(/AUTH_IP_SLOWDOWN_QUEUE/);
      expect(msg).toMatch(/AUTH_ARGON2/);
      expect(msg).toMatch(/AUTH_FORGOT_MAX_PER_WINDOW/);
    });
  });
});
