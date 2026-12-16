/**
 * Collegamenti con altri sistemi — trasporto verso il canale della chat (contratto §8, minacce C-01…C-03, C-10).
 *
 * `HttpsChatTransport`, per ogni invio:
 * 1. ricontrolla l'indirizzo (https, nessuna credenziale, porta 443, host nell'elenco della piattaforma);
 * 2. risolve il nome UNA volta (risolutore iniettabile) e rifiuta se ANCHE UNO degli indirizzi non è pubblico
 *    (`isPublicAddress`: privati, loopback, link-local, metadati del cloud, CGNAT, riservati, IPv6 locali, mappati…);
 * 3. si collega a QUELL'indirizzo (nessuna seconda risoluzione: difesa dal cambio di DNS), con il nome nel TLS (SNI) e
 *    la verifica del certificato su quel nome, TLS 1.2 o più, senza agente condiviso;
 * 4. nessun reindirizzamento seguito (un 3xx è l'errore `redirect`); 5 s per la connessione, 10 s in tutto;
 * 5. la risposta si legge al massimo per 4 KB e si SCARTA: il corpo del terzo non si restituisce né si registra mai.
 * Esito: solo `{ ok, status }` o una classe d'errore fissa. Mai l'indirizzo in un messaggio.
 *
 * `SimulatedChatTransport` (sviluppo e dimostrazioni, vietato in produzione): nessuna connessione.
 * `MemoryChatTransport` (test): tiene in memoria i messaggi.
 */
import dns from 'node:dns';
import https from 'node:https';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import type { ChatProvider } from './config.js';
import { isPublicAddress, matchAllowedHost } from './destination.js';

export type ChatErrorClass = 'timeout' | 'refused' | 'http_4xx' | 'http_5xx' | 'redirect' | 'address_not_allowed' | 'dns_failed' | 'secret_unavailable';
export const CHAT_ERROR_CLASSES: readonly ChatErrorClass[] = ['timeout', 'refused', 'http_4xx', 'http_5xx', 'redirect', 'address_not_allowed', 'dns_failed', 'secret_unavailable'];

/** Frase fissa per ogni classe d'errore (mai testo del terzo). */
export const ERROR_CLASS_LABEL: Record<ChatErrorClass, string> = {
  timeout: 'il canale non ha risposto in tempo',
  refused: 'la connessione è stata rifiutata',
  http_4xx: 'il canale ha rifiutato il messaggio (indirizzo non più valido?)',
  http_5xx: 'il servizio della chat ha avuto un errore',
  redirect: 'il canale ha provato a reindirizzare il messaggio altrove',
  address_not_allowed: 'l’indirizzo porta a una destinazione non ammessa',
  dns_failed: 'il nome del canale non si risolve',
  secret_unavailable: 'l’indirizzo cifrato non si può leggere con la chiave attuale',
};

export type ChatMessage = { url: string; host: string; provider: ChatProvider; text: string };
export type ChatResult = { ok: true; status: number } | { ok: false; errorClass: ChatErrorClass; status?: number };

export interface ChatTransport {
  send(m: ChatMessage): Promise<ChatResult>;
}

export type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;
export type RequestFn = (options: RequestOptions & { servername?: string; minVersion?: string; rejectUnauthorized?: boolean }, cb: (res: IncomingMessage) => void) => ClientRequest;

export const CONNECT_TIMEOUT_MS = 5_000;
export const TOTAL_TIMEOUT_MS = 10_000;
export const MAX_RESPONSE_BYTES = 4_096;

const defaultResolver: Resolver = async (host) => dns.promises.lookup(host, { all: true, verbatim: true });

/** Corpo del messaggio: solo il testo fisso composto dal server. */
export function chatBody(provider: ChatProvider, text: string): string {
  if (provider === 'slack') {
    // Slack: «&», «<», «>» sono caratteri di controllo del formato
    return JSON.stringify({ text: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') });
  }
  return JSON.stringify({
    type: 'message',
    text,
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: { $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4', body: [{ type: 'TextBlock', text, wrap: true }] },
      },
    ],
  });
}

export class HttpsChatTransport implements ChatTransport {
  constructor(
    private readonly allowedHosts: Record<ChatProvider, string[]>,
    private readonly resolver: Resolver = defaultResolver,
    private readonly requestFn: RequestFn = https.request as unknown as RequestFn,
    private readonly timeouts: { connectMs: number; totalMs: number } = { connectMs: CONNECT_TIMEOUT_MS, totalMs: TOTAL_TIMEOUT_MS },
  ) {}

  async send(m: ChatMessage): Promise<ChatResult> {
    let u: URL;
    try {
      u = new URL(m.url);
    } catch {
      return { ok: false, errorClass: 'address_not_allowed' };
    }
    const host = u.hostname.toLowerCase();
    if (u.protocol !== 'https:' || u.port !== '' || u.username || u.password || host !== m.host || !matchAllowedHost(host, this.allowedHosts[m.provider] ?? [])) {
      return { ok: false, errorClass: 'address_not_allowed' };
    }
    let addrs: { address: string; family: number }[];
    try {
      addrs = await withTimeout(this.resolver(host), this.timeouts.connectMs);
    } catch (e) {
      return { ok: false, errorClass: e instanceof TimeoutError ? 'timeout' : 'dns_failed' };
    }
    if (!Array.isArray(addrs) || addrs.length === 0) return { ok: false, errorClass: 'dns_failed' };
    // anche UN solo indirizzo non pubblico: rifiuto (un nome che punta anche all'interno non è un canale della chat)
    if (addrs.some((a) => !isPublicAddress(a?.address))) return { ok: false, errorClass: 'address_not_allowed' };
    const target = addrs[0];
    const body = Buffer.from(chatBody(m.provider, m.text), 'utf8');
    return new Promise<ChatResult>((resolve) => {
      let settled = false;
      let total: ReturnType<typeof setTimeout> | undefined;
      let connect: ReturnType<typeof setTimeout> | undefined;
      const done = (r: ChatResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(total);
        clearTimeout(connect);
        resolve(r);
      };
      let req: ClientRequest;
      try {
        req = this.requestFn(
          {
            method: 'POST',
            // connessione all'indirizzo già controllato: nessuna seconda risoluzione
            host: target.address,
            family: target.family === 6 ? 6 : 4,
            port: 443,
            path: `${u.pathname}${u.search}`,
            servername: host,
            rejectUnauthorized: true,
            minVersion: 'TLSv1.2',
            agent: false,
            headers: { Host: host, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(body.length), 'User-Agent': 'AI-Governance-Hub-avvisi/1' },
          },
          (res) => {
            clearTimeout(connect);
            const status = res.statusCode ?? 0;
            let read = 0;
            const finish = () => {
              if (status >= 200 && status < 300) done({ ok: true, status });
              else if (status >= 300 && status < 400) done({ ok: false, errorClass: 'redirect', status });
              else if (status >= 400 && status < 500) done({ ok: false, errorClass: 'http_4xx', status });
              else done({ ok: false, errorClass: 'http_5xx', status });
            };
            // il corpo si legge al più per 4 KB e si scarta
            res.on('data', (chunk: Buffer) => {
              read += chunk.length;
              if (read >= MAX_RESPONSE_BYTES) {
                finish();
                res.destroy();
              }
            });
            res.on('end', finish);
            res.on('close', finish);
            res.on('error', finish);
          },
        );
      } catch {
        done({ ok: false, errorClass: 'refused' });
        return;
      }
      if (settled) {
        req.destroy();
        return;
      }
      connect = setTimeout(() => {
        done({ ok: false, errorClass: 'timeout' });
        req.destroy();
      }, this.timeouts.connectMs);
      total = setTimeout(() => {
        done({ ok: false, errorClass: 'timeout' });
        req.destroy();
      }, this.timeouts.totalMs);
      req.on('socket', (s: any) => s?.once?.('secureConnect', () => clearTimeout(connect)));
      // connessione rifiutata, interrotta, certificato non valido per il nome: tutto «refused» (mai il messaggio d'errore)
      req.on('error', (e: NodeJS.ErrnoException) => done({ ok: false, errorClass: e?.code === 'ETIMEDOUT' ? 'timeout' : 'refused' }));
      req.end(body);
    });
  }
}

class TimeoutError extends Error {}
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new TimeoutError('timeout')), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/** Sviluppo e dimostrazioni: nessuna connessione, esito «inviato». */
export class SimulatedChatTransport implements ChatTransport {
  async send(): Promise<ChatResult> {
    return { ok: true, status: 200 };
  }
}

/** Trasporto della configurazione (`off` → nessuno). */
export function createChatTransport(cfg: { transport: 'off' | 'simulated' | 'https'; allowedHosts: Record<ChatProvider, string[]> }): ChatTransport | null {
  if (cfg.transport === 'https') return new HttpsChatTransport(cfg.allowedHosts);
  if (cfg.transport === 'simulated') return new SimulatedChatTransport();
  return null;
}

/** Test: tiene i messaggi in memoria; `next` permette di simulare un esito. */
export class MemoryChatTransport implements ChatTransport {
  sent: ChatMessage[] = [];
  next: ChatResult[] = [];
  async send(m: ChatMessage): Promise<ChatResult> {
    this.sent.push(m);
    return this.next.shift() ?? { ok: true, status: 200 };
  }
}
