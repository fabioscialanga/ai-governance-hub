/**
 * Configurazione da variabili d'ambiente. Vedi tests/README.md.
 */
const env = process.env;

function json(name: string): Record<string, unknown> | undefined {
  const raw = env[name];
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new Error(`La variabile ${name} non contiene JSON valido`);
  }
}

function flag(name: string): boolean {
  return ['1', 'true', 'yes', 'si', 'sì'].includes((env[name] ?? '').toLowerCase());
}

export const ROLES = [
  'caio',
  'system_owner',
  'compliance',
  'security',
  'procurement',
  'auditor',
  'hr',
  'board',
] as const;
export type Role = (typeof ROLES)[number];

export const RUN_ID = `${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random()
  .toString(16)
  .slice(2, 6)}`;
export const TEST_PREFIX = `[SEC-TEST ${RUN_ID}]`;

/**
 * Indirizzo dell'istanza da provare. NESSUN valore predefinito (giro 21): senza `AGH_BASE_URL` la suite si ferma con
 * un errore chiaro, invece di colpire il server di qualcuno. La porta 3000 (il server di sviluppo dell'utente, database
 * `agh`) è rifiutata sempre, qualunque sia l'host: le prove girano su un'istanza dedicata (es. 3100, `agh_sec`).
 */
import { FORBIDDEN_PORTS, resolveBaseUrl } from './config-base.js';
export { FORBIDDEN_PORTS, resolveBaseUrl };
function baseUrlFromEnv(): string {
  return resolveBaseUrl(env.AGH_BASE_URL);
}

export const config = {
  baseUrl: baseUrlFromEnv(),
  tenantAUser: env.AGH_TENANT_A_USER,
  tenantBUser: env.AGH_TENANT_B_USER,
  /** Override per ruolo nel tenant A: AGH_A_BOARD_USER, AGH_A_CAIO_USER, ... */
  roleUserA(role: Role): string | undefined {
    return env[`AGH_A_${role.toUpperCase()}_USER`];
  },
  sodTaskId: env.AGH_SOD_TASK_ID,
  sodUser: env.AGH_SOD_USER,
  gateTaskId: env.AGH_GATE_TASK_ID,
  gateUser: env.AGH_GATE_USER,
  systemCreateBody: json('AGH_SYSTEM_CREATE_BODY'),
  systemPatchBody: json('AGH_SYSTEM_PATCH_BODY'),
  systemRelevantPatchBody: json('AGH_SYSTEM_RELEVANT_PATCH_BODY'),
  maxUploadBytes: Number(env.AGH_MAX_UPLOAD_BYTES ?? 25 * 1024 * 1024),
  allowDestructive: flag('AGH_ALLOW_DESTRUCTIVE'),
  expectProduction: flag('AGH_EXPECT_PRODUCTION'),
  testRateLimit: flag('AGH_TEST_RATE_LIMIT'),
  rateLimitRequests: Number(env.AGH_RATE_LIMIT_REQUESTS ?? 400),
  requestTimeoutMs: Number(env.AGH_REQUEST_TIMEOUT_MS ?? 15_000),
};

/** Corpo di creazione di un sistema: il contratto non lo specifica, quindi è configurabile. */
export function systemCreateBody(label: string): Record<string, unknown> {
  const base = config.systemCreateBody ?? {
    name: '',
    description: 'Sistema creato dalla suite di sicurezza: può essere eliminato.',
    purpose: 'Test automatici di sicurezza',
  };
  return { ...base, name: `${TEST_PREFIX} ${label}` };
}

export function systemPatchBody(): Record<string, unknown> {
  return (
    config.systemPatchBody ?? {
      description: `${TEST_PREFIX} descrizione aggiornata`,
      rationale: 'Aggiornamento descrittivo eseguito dalla suite di sicurezza',
    }
  );
}

export function systemRelevantPatchBody(): Record<string, unknown> {
  return (
    config.systemRelevantPatchBody ?? {
      purpose: `${TEST_PREFIX} finalità modificata`,
      rationale: 'Modifica rilevante eseguita dalla suite di sicurezza',
    }
  );
}
