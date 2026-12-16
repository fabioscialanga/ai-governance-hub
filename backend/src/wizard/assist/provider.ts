/**
 * Strato sostituibile verso il modello (03-agente.md §1.1) e adattatore Anthropic con l'SDK ufficiale.
 *
 * Riservatezza: la chiave si legge SOLO da `process.env.ANTHROPIC_API_KEY`, viene passata al client e a nessun altro;
 * gli errori diventano codici (`LlmError.code`) senza messaggi del fornitore, intestazioni o contenuti. Con la chiave
 * esplicita l'SDK non cerca altre credenziali (profili su disco, token OAuth).
 */
import Anthropic from '@anthropic-ai/sdk';

export type LlmUsage = { input: number; output: number; cacheRead: number; cacheWrite1h: number; cacheWrite5m: number };
export type LlmRequest = {
  system: string;
  tools: unknown[];
  messages: unknown[];
  effort: string;
  maxTokens: number;
  signal?: AbortSignal;
};
export type LlmResponse = {
  content: any[];
  stopReason: string;
  modelRequested: string;
  modelServed: string;
  usage: LlmUsage;
  requestId: string | null;
  latencyMs: number;
};
export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  generate(req: LlmRequest): Promise<LlmResponse>;
}

export type LlmErrorCode = 'timeout' | 'network' | 'rate_limited' | 'server_error' | 'auth' | 'bad_request' | 'unknown';
/** Errore del fornitore ridotto a un codice: il messaggio non contiene mai testo del fornitore, chiavi o contenuti. */
export class LlmError extends Error {
  constructor(
    readonly code: LlmErrorCode,
    readonly status: number | null = null,
  ) {
    super(`chiamata al modello non riuscita (${code}${status ? `, HTTP ${status}` : ''})`);
    this.name = 'LlmError';
  }
}

/** Prezzi in $ per milione di token (pagina prezzi, verificati il 1/12/2026; gli stessi del banco `wizard-eval/src/api.ts`). */
export const PRICES: Record<string, { in: number; w5m: number; w1h: number; read: number; out: number }> = {
  'claude-opus-5-5': { in: 4, w5m: 5, w1h: 8, read: 0.2, out: 20 },
  'claude-opus-5': { in: 5, w5m: 6.25, w1h: 10, read: 0.5, out: 25 },
  'claude-opus-4-8': { in: 5, w5m: 6.25, w1h: 10, read: 0.5, out: 25 },
  'claude-sonnet-5-5': { in: 2, w5m: 2.5, w1h: 4, read: 0.1, out: 10 },
};
const priceOf = (model: string) => PRICES[model] ?? PRICES['claude-opus-5'];

export function costOf(model: string, u: LlmUsage): number {
  const p = priceOf(model);
  return (u.input * p.in + u.cacheWrite5m * p.w5m + u.cacheWrite1h * p.w1h + u.cacheRead * p.read + u.output * p.out) / 1e6;
}
/** Caso peggiore di una chiamata (per i tetti): tutti i token di uscita più un ingresso grande non in cache. */
export function worstCaseUsd(model: string, maxTokens: number, inputTokens = 30_000): number {
  const p = priceOf(model);
  return (maxTokens * p.out + inputTokens * p.w1h) / 1e6;
}

export const BETAS = ['mid-conversation-system-clear-at-2026-08-21', 'server-side-fallback-2026-07-01'];

export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic';
  private readonly client: Anthropic;
  constructor(
    readonly model: string,
    private readonly opts: { fallbackModel: string | null; timeoutMs: number; apiKey?: string },
  ) {
    // giro 33: chiave dell'organizzazione (decifrata in memoria per questo turno) o, in mancanza, quella del server.
    // L'indirizzo del fornitore NON cambia: l'SDK lo prende solo dall'ambiente del server (ANTHROPIC_BASE_URL).
    const apiKey = opts.apiKey || process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new LlmError('auth');
    this.client = new Anthropic({ apiKey, maxRetries: 1, timeout: opts.timeoutMs });
  }

  async generate(req: LlmRequest): Promise<LlmResponse> {
    const t0 = Date.now();
    const betas = this.opts.fallbackModel ? BETAS : BETAS.filter((b) => !b.startsWith('server-side-fallback'));
    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: req.maxTokens,
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral', ttl: '1h' } }],
      tools: req.tools,
      tool_choice: { type: 'auto' },
      thinking: { type: 'adaptive' },
      output_config: { effort: req.effort },
      cache_control: { type: 'ephemeral' },
      messages: req.messages,
      betas,
      ...(this.opts.fallbackModel ? { fallbacks: [{ model: this.opts.fallbackModel }] } : {}),
    };
    let res: any;
    try {
      // forma della richiesta come nel banco provato sul modello reale (wizard-eval/src/revisore/claude3.ts)
      res = await this.client.beta.messages.create(body as never, { signal: req.signal } as never);
    } catch (e) {
      throw toLlmError(e);
    }
    const u = res.usage ?? {};
    const cc = u.cache_creation ?? {};
    const w1h = Number(cc.ephemeral_1h_input_tokens ?? 0);
    const w5m = Number(cc.ephemeral_5m_input_tokens ?? Math.max(0, Number(u.cache_creation_input_tokens ?? 0) - w1h));
    return {
      content: Array.isArray(res.content) ? res.content : [],
      stopReason: String(res.stop_reason ?? 'unknown'),
      modelRequested: this.model,
      modelServed: String(res.model ?? this.model),
      usage: { input: Number(u.input_tokens ?? 0), output: Number(u.output_tokens ?? 0), cacheRead: Number(u.cache_read_input_tokens ?? 0), cacheWrite1h: w1h, cacheWrite5m: w5m },
      requestId: typeof res._request_id === 'string' ? res._request_id : typeof res.id === 'string' ? res.id : null,
      latencyMs: Date.now() - t0,
    };
  }
}

/** Errori dell'SDK → codici (dal più specifico al più generico; nessun testo del fornitore). */
export function toLlmError(e: unknown): LlmError {
  if (e instanceof LlmError) return e;
  if (e instanceof Anthropic.APIUserAbortError) return new LlmError('timeout');
  if (e instanceof Anthropic.APIConnectionTimeoutError) return new LlmError('timeout');
  if (e instanceof Anthropic.APIConnectionError) return new LlmError('network');
  if (e instanceof Anthropic.RateLimitError) return new LlmError('rate_limited', 429);
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return new LlmError('auth', (e as { status?: number }).status ?? null);
  if (e instanceof Anthropic.InternalServerError) return new LlmError('server_error', (e as { status?: number }).status ?? null);
  if (e instanceof Anthropic.APIError) {
    const st = (e as { status?: number }).status ?? null;
    if (st === 408) return new LlmError('timeout', st);
    return new LlmError(st && st >= 500 ? 'server_error' : 'bad_request', st);
  }
  if (e && typeof e === 'object' && (e as { name?: string }).name === 'AbortError') return new LlmError('timeout');
  return new LlmError('unknown');
}
