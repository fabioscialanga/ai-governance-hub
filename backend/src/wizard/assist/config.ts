/**
 * Accensione del modello nel Wizard e tetti predefiniti (variabili d'ambiente, contratto 0.8.0 §«Wizard con il modello»).
 *
 *   WIZARD_AI=on|off                   acceso (predefinito) o spento per tutto il server
 *   WIZARD_AI_MODEL                     modello richiesto (predefinito claude-opus-5-5)
 *   WIZARD_AI_FALLBACK_MODEL            ripiego lato server sui rifiuti (predefinito claude-opus-5; vuoto = nessuno)
 *   WIZARD_AI_EFFORT                    effort dei turni di intervista (predefinito low)
 *   WIZARD_AI_TIMEOUT_MS                attesa massima di una chiamata (predefinito 45000)
 *   WIZARD_AI_MAX_USD_SESSION           tetto di spesa per sessione (predefinito 3)
 *   WIZARD_AI_MAX_CALLS_SESSION         tetto di chiamate per sessione (predefinito 40)
 *   WIZARD_AI_MAX_USD_TENANT_DAY        tetto di spesa per tenant al giorno (predefinito 50)
 *   WIZARD_AI_MAX_CALLS_TENANT_DAY      tetto di chiamate per tenant al giorno (predefinito 1000)
 *
 * La chiave è SOLO `ANTHROPIC_API_KEY`. Con NODE_ENV=test il fornitore reale non si crea mai: i test usano un
 * modello finto registrato con `setAssistProviderForTests`.
 */
import { AnthropicProvider, LlmError, type LlmProvider } from './provider.js';

export type AssistConfig = {
  enabled: boolean;
  model: string;
  fallbackModel: string | null;
  effort: string;
  timeoutMs: number;
  turnDeadlineMs: number;
  maxTokens: number;
  maxRounds: number;
  caps: { usdSession: number; callsSession: number; usdDay: number; callsDay: number };
};

const num = (v: string | undefined, d: number) => {
  const n = v === undefined || v.trim() === '' ? NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : d;
};

export function assistConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AssistConfig {
  const timeoutMs = num(env.WIZARD_AI_TIMEOUT_MS, 45_000);
  return {
    enabled: (env.WIZARD_AI ?? 'on').trim().toLowerCase() !== 'off',
    model: env.WIZARD_AI_MODEL?.trim() || 'claude-opus-5-5',
    fallbackModel: env.WIZARD_AI_FALLBACK_MODEL === undefined ? 'claude-opus-5' : env.WIZARD_AI_FALLBACK_MODEL.trim() || null,
    effort: ['low', 'medium', 'high'].includes(env.WIZARD_AI_EFFORT ?? '') ? env.WIZARD_AI_EFFORT! : 'low',
    timeoutMs,
    turnDeadlineMs: Math.max(timeoutMs, num(env.WIZARD_AI_TURN_DEADLINE_MS, 90_000)),
    maxTokens: 6000,
    maxRounds: 4,
    caps: {
      usdSession: num(env.WIZARD_AI_MAX_USD_SESSION, 3),
      callsSession: num(env.WIZARD_AI_MAX_CALLS_SESSION, 40),
      usdDay: num(env.WIZARD_AI_MAX_USD_TENANT_DAY, 50),
      callsDay: num(env.WIZARD_AI_MAX_CALLS_TENANT_DAY, 1000),
    },
  };
}

let cfg: AssistConfig = assistConfigFromEnv();
let nodeEnv = process.env.NODE_ENV ?? 'development';
let testProvider: LlmProvider | null = null;
let realProvider: LlmProvider | null = null;

/** Chiamata all'avvio dell'app (dai percorsi del Wizard). */
export function configureAssist(env: string, overrides: Partial<AssistConfig> = {}): void {
  nodeEnv = env;
  cfg = { ...assistConfigFromEnv(), ...overrides };
  realProvider = null;
}
export function assistConfig(): AssistConfig {
  return cfg;
}
/** Solo test: modello finto (null = nessuno). */
export function setAssistProviderForTests(p: LlmProvider | null, overrides: Partial<AssistConfig> = {}): void {
  testProvider = p;
  cfg = { ...assistConfigFromEnv(), ...overrides, ...(p ? { enabled: overrides.enabled ?? true } : {}) };
}

/** Perché il modello non è disponibile (null = disponibile). */
export function providerProblem(): 'disabled' | 'no_key' | null {
  if (!cfg.enabled) return 'disabled';
  if (testProvider) return null;
  if (nodeEnv === 'test') return 'disabled';
  if (!process.env.ANTHROPIC_API_KEY) return 'no_key';
  return null;
}

/**
 * Giro 33: come `providerProblem`, ma per un'organizzazione: conta anche la chiave salvata dall'area amministrativa
 * (precedenza organizzazione > server > nessuna). `key` è la chiave risolta (`resolveAssistantKey`).
 */
export function providerProblemFor(key: { source: 'organization' | 'server' | 'none' }): 'disabled' | 'no_key' | null {
  if (!cfg.enabled) return 'disabled';
  if (testProvider) return null;
  if (nodeEnv === 'test') return 'disabled';
  return key.source === 'none' ? 'no_key' : null;
}

/**
 * Client del modello per un turno. `apiKey`: chiave dell'organizzazione decifrata per questo turno (mai conservata
 * oltre il turno); senza, la chiave del server. In test vale sempre e solo il modello finto.
 */
export function getProvider(apiKey?: string | null): LlmProvider {
  if (testProvider) return testProvider;
  if (!cfg.enabled || nodeEnv === 'test') throw new LlmError('auth');
  if (apiKey && apiKey !== process.env.ANTHROPIC_API_KEY) {
    return new AnthropicProvider(cfg.model, { fallbackModel: cfg.fallbackModel, timeoutMs: cfg.timeoutMs, apiKey });
  }
  if (providerProblem()) throw new LlmError('auth');
  if (!realProvider || realProvider.model !== cfg.model) {
    realProvider = new AnthropicProvider(cfg.model, { fallbackModel: cfg.fallbackModel, timeoutMs: cfg.timeoutMs });
  }
  return realProvider;
}

// ------------------------------------------------------------------ interruttore automatico (errori ripetuti)

// L'interruttore automatico per organizzazione sta nel database dalla 0.8.2 (`wizard_ai_circuit`, session.ts):
// vale per tutte le copie del server. Qui resta solo l'azzeramento usato dai test.
export function resetCircuitForTests(): void {
  /* stato nel database: i test lo azzerano con una query */
}
