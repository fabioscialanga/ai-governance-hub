/**
 * T-179 (docs/sicurezza/06-verifica-owasp.md §0.3): in produzione l'avvio rifiuta i parametri rimasti senza limite
 * dopo T-173; ogni variabile d'ambiente letta dal codice è passata in rassegna in `CONFIG_REVIEW` (limite o
 * motivazione), così che un parametro nuovo non arrivi senza essere valutato. Nessun database.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSafeStartup, CONFIG_REVIEW, loadConfig } from '../src/config.js';

const KEY = Buffer.alloc(32, 7).toString('base64');
const CLEARED = [
  'AUTH_MODE', 'AUTH_DEMO_MODE', 'AUTH_COOKIE_SECURE', 'TRUST_PROXY', 'RATE_LIMIT_MAX', 'MAX_UPLOAD_BYTES', 'SECURITY_EVENTS_RETENTION_DAYS',
  'SECURITY_EVENTS_MAX_NEW_PER_BUCKET', 'LOG_LEVEL', 'REFERENCE_DATE', 'CORS_ORIGINS', 'AUTH_TRUSTED_ORIGINS', 'AUTH_PUBLIC_BASE_URL',
  'AUTH_MFA_REQUIRED_ROLES', 'AUTH_CHALLENGE_TTL_SECONDS', 'AUTH_INVITE_TTL_HOURS', 'AUTH_RESET_TTL_MINUTES', 'DATABASE_URL', 'DATABASE_ADMIN_URL',
  'PORT', 'WIZARD_AI_MAX_USD_SESSION', 'WIZARD_AI_MAX_CALLS_SESSION', 'WIZARD_AI_MAX_USD_TENANT_DAY', 'WIZARD_AI_MAX_CALLS_TENANT_DAY',
  'WIZARD_AI_TIMEOUT_MS', 'WIZARD_AI_TURN_DEADLINE_MS', 'AUTH_IP_SLOWDOWN_QUEUE', 'AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS', 'AUTH_IDLE_TIMEOUT_SECONDS',
  'AUTH_ABSOLUTE_TIMEOUT_SECONDS', 'AUTH_ARGON2_MEMORY_KIB', 'AUTH_ARGON2_PASSES', 'AUTH_ARGON2_PARALLELISM', 'AUTH_FORGOT_MAX_PER_WINDOW',
];

function startError(nodeEnv: string, vars: Record<string, string>): string | null {
  const all: Record<string, string | undefined> = { ...Object.fromEntries(CLEARED.map((k) => [k, undefined])), NODE_ENV: nodeEnv, AUTH_MFA_ENCRYPTION_KEY: KEY, ...vars };
  const saved = Object.fromEntries(Object.keys(all).map((k) => [k, process.env[k]]));
  try {
    for (const [k, v] of Object.entries(all)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    assertSafeStartup(loadConfig());
    return null;
  } catch (e) {
    return (e as Error).message;
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe('T-179 limiti di produzione', () => {
  it('i valori predefiniti restano validi in produzione', () => {
    expect(startError('production', {})).toBeNull();
  });

  const rejected: Array<[string, Record<string, string>, RegExp]> = [
    ['secondo fattore per nessun ruolo', { AUTH_MFA_REQUIRED_ROLES: ' ' }, /AUTH_MFA_REQUIRED_ROLES deve contenere almeno admin, caio, compliance/],
    ['secondo fattore solo board', { AUTH_MFA_REQUIRED_ROLES: 'board' }, /AUTH_MFA_REQUIRED_ROLES/],
    ['secondo fattore senza compliance', { AUTH_MFA_REQUIRED_ROLES: 'caio,admin' }, /mancano: compliance/],
    ['ruolo sconosciuto', { AUTH_MFA_REQUIRED_ROLES: 'caio,compliance,admin,cai0' }, /non riconosciuti/],
    ['reimpostazione un anno', { AUTH_RESET_TTL_MINUTES: String(365 * 24 * 60) }, /AUTH_RESET_TTL_MINUTES tra 5 e 1440/],
    ['invito dieci anni', { AUTH_INVITE_TTL_HOURS: String(10 * 365 * 24) }, /AUTH_INVITE_TTL_HOURS tra 1 e 168/],
    ['sfida un mese', { AUTH_CHALLENGE_TTL_SECONDS: String(30 * 86400) }, /AUTH_CHALLENGE_TTL_SECONDS tra 60 e 900/],
    ['indirizzo pubblico in http', { AUTH_PUBLIC_BASE_URL: 'http://agh.example.com' }, /AUTH_PUBLIC_BASE_URL: in produzione serve https/],
    ['indirizzo pubblico non valido', { AUTH_PUBLIC_BASE_URL: 'agh.example.com' }, /non è un indirizzo valido/],
    ['limite di richieste enorme', { RATE_LIMIT_MAX: '1000000000' }, /RATE_LIMIT_MAX tra 60 e 10000/],
    ['upload da 10 GB', { MAX_UPLOAD_BYTES: String(10 * 1024 ** 3) }, /MAX_UPLOAD_BYTES/],
    ['conservazione 0', { SECURITY_EVENTS_RETENTION_DAYS: '0' }, /SECURITY_EVENTS_RETENTION_DAYS tra 30 e 400/],
    ['conservazione 10 anni', { SECURITY_EVENTS_RETENTION_DAYS: '3650' }, /SECURITY_EVENTS_RETENTION_DAYS/],
    ['eventi per secchio enormi', { SECURITY_EVENTS_MAX_NEW_PER_BUCKET: '100000000' }, /SECURITY_EVENTS_MAX_NEW_PER_BUCKET/],
    ['CORS *', { CORS_ORIGINS: '*' }, /CORS_ORIGINS: «\*» non ammesso/],
    ['CORS in http', { CORS_ORIGINS: 'http://agh.example.com' }, /CORS_ORIGINS: in produzione serve https/],
    ['CORS con percorso', { CORS_ORIGINS: 'https://agh.example.com/app' }, /deve essere un'origine/],
    ['origini fidate in http', { AUTH_TRUSTED_ORIGINS: 'http://agh.example.com' }, /AUTH_TRUSTED_ORIGINS/],
    ['data simulata', { REFERENCE_DATE: '2026-11-30' }, /REFERENCE_DATE non ammessa/],
    ['log di debug', { LOG_LEVEL: 'debug' }, /LOG_LEVEL/],
    ['credenziali di sviluppo verso un database remoto', { DATABASE_URL: 'postgres://agh_app:agh_app_dev@db.example.com:5432/agh' }, /DATABASE_URL: credenziali di sviluppo/],
    ['spesa del Wizard senza tetto', { WIZARD_AI_MAX_USD_TENANT_DAY: '1000000' }, /WIZARD_AI_MAX_USD_TENANT_DAY/],
    ['attesa del modello enorme', { WIZARD_AI_TIMEOUT_MS: '3600000' }, /WIZARD_AI_TIMEOUT_MS/],
  ];
  for (const [name, vars, msg] of rejected) {
    it(`produzione rifiuta: ${name}`, () => {
      expect(startError('production', vars)).toMatch(msg);
      // in sviluppo gli stessi valori restano ammessi (l'ambiente dei test alza apposta alcuni limiti)
      expect(startError('development', { ...vars, AUTH_DEMO_MODE: 'false' })).toBeNull();
    });
  }

  it('produzione accetta https, origini esatte, localhost in http, valori ai bordi', () => {
    expect(
      startError('production', {
        AUTH_PUBLIC_BASE_URL: 'https://agh.example.com',
        CORS_ORIGINS: 'https://agh.example.com,http://localhost:5173',
        AUTH_TRUSTED_ORIGINS: 'https://admin.agh.example.com',
        AUTH_MFA_REQUIRED_ROLES: 'caio,compliance,admin,security,board',
        AUTH_RESET_TTL_MINUTES: '1440',
        AUTH_INVITE_TTL_HOURS: '168',
        AUTH_CHALLENGE_TTL_SECONDS: '900',
        RATE_LIMIT_MAX: '10000',
        MAX_UPLOAD_BYTES: String(100 * 1024 * 1024),
        SECURITY_EVENTS_RETENTION_DAYS: '30',
        LOG_LEVEL: 'warn',
        DATABASE_URL: 'postgres://agh_app:segreto-vero@db.example.com:5432/agh?sslmode=verify-full',
      }),
    ).toBeNull();
  });
});

describe('T-179 rassegna completa dei parametri', () => {
  it('ogni variabile d’ambiente letta dal codice ha un limite o una motivazione in CONFIG_REVIEW', () => {
    const src = fileURLToPath(new URL('../src/', import.meta.url));
    const found = new Set<string>();
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.ts$/.test(n)) {
          const text = readFileSync(p, 'utf8');
          for (const re of [/\benv\.([A-Z][A-Z0-9_]+)/g, /\benv\[['"]([A-Z][A-Z0-9_]+)['"]\]/g, /\b(?:int|list|bool)\('([A-Z][A-Z0-9_]+)'/g]) {
            for (const m of text.matchAll(re)) found.add(m[1]);
          }
        }
      }
    };
    walk(src);
    expect(found.size).toBeGreaterThan(40);
    const missing = [...found].filter((k) => !CONFIG_REVIEW[k]).sort();
    expect(missing).toEqual([]);
  });
});
