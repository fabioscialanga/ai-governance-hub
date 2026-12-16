import { config } from './config.js';

export interface ApiResponse<T = any> {
  status: number;
  headers: Headers;
  body: T;
  text: string;
  method: string;
  path: string;
}

export interface RequestOptions {
  /** ID utente da mettere in X-Demo-User. `null` = nessun header. */
  user?: string | null;
  json?: unknown;
  /** Corpo grezzo (già serializzato) con Content-Type esplicito. */
  raw?: { body: string | Uint8Array; contentType: string };
  form?: FormData;
  query?: Record<string, string | number | undefined>;
  headers?: Record<string, string>;
  /** Non ripetere la richiesta in caso di 429 (usato dal test di rate limiting). */
  noRetry?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Richiesta all'API. Su 429 attende Retry-After (max 65 s) e ripete fino a 3 volte: la suite
 * genera più richieste al minuto del limite di sviluppo e non deve fallire per questo.
 */
export async function api<T = any>(
  method: string,
  path: string,
  opts: RequestOptions = {},
): Promise<ApiResponse<T>> {
  for (let attempt = 0; ; attempt++) {
    const res = await once<T>(method, path, opts);
    if (res.status !== 429 || opts.noRetry || attempt >= 3) return res;
    const wait = Math.min(65, Number(res.headers.get('retry-after') ?? 5) || 5);
    await sleep(wait * 1000 + 250);
  }
}

async function once<T>(method: string, path: string, opts: RequestOptions): Promise<ApiResponse<T>> {
  const url = new URL(config.baseUrl + path);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined) url.searchParams.set(k, String(v));
  }
  const headers: Record<string, string> = { accept: 'application/json', ...(opts.headers ?? {}) };
  if (opts.user) headers['x-demo-user'] = opts.user;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.json);
  } else if (opts.raw) {
    headers['content-type'] = opts.raw.contentType;
    body = opts.raw.body as BodyInit;
  } else if (opts.form) {
    body = opts.form;
  }
  const res = await fetch(url, {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(config.requestTimeoutMs),
  }).catch((err: unknown) => {
    throw new Error(`Richiesta ${method} ${url} fallita: ${(err as Error).message}`);
  });
  const text = await res.text();
  let parsed: any = undefined;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
  }
  return { status: res.status, headers: res.headers, body: parsed as T, text, method, path };
}

/** Breve descrizione della risposta da usare nei messaggi di asserzione. */
export function describe(res: ApiResponse): string {
  const snippet = res.text.length > 400 ? res.text.slice(0, 400) + '…' : res.text;
  return `${res.method} ${res.path} → ${res.status} ${snippet}`;
}

/**
 * Estrae un elenco da una risposta: il contratto non fissa se gli elenchi sono array
 * nudi o oggetti con chiave (ambiguità annotata nel report).
 */
export function asList(body: unknown): any[] {
  if (Array.isArray(body)) return body;
  if (body && typeof body === 'object') {
    for (const key of ['items', 'data', 'results', 'events', 'systems', 'tasks', 'proposals', 'users', 'rows']) {
      const v = (body as Record<string, unknown>)[key];
      if (Array.isArray(v)) return v;
    }
  }
  return [];
}

export function idOf(item: any): string | undefined {
  return item?.id ?? item?.taskId ?? item?.systemId ?? item?.proposalId ?? item?.eventId;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function randomUuid(): string {
  return crypto.randomUUID();
}

/** Errore nel formato del contratto: { error: { code, message, details } } */
export function errorCode(res: ApiResponse): string | undefined {
  return res.body?.error?.code;
}
