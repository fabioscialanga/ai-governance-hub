// Client minimo per la Messages API via HTTP (fetch di Node).
// Perché non l'SDK ufficiale: il banco non può installare pacchetti (nessuna chiamata a servizi diversi
// dall'API Anthropic e dalla sua documentazione); la forma della richiesta segue la documentazione ufficiale.
// La chiave arriva SOLO da process.env.ANTHROPIC_API_KEY (caricata con --env-file) e non viene mai
// scritta su disco né stampata. Gli errori registrati contengono solo stato e messaggio dell'API.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { EVAL } from "./data.ts";

export const API_VERSION = "2026-10-21";
// Prezzi in $ per milione di token, verificati sulla pagina prezzi il 1/12/2026.
export const PRICES: Record<string, { in: number; w5m: number; w1h: number; read: number; out: number }> = {
  "claude-opus-5-5": { in: 4, w5m: 5, w1h: 8, read: 0.2, out: 20 },
  "claude-haiku-5-5": { in: 0.1, w5m: 0.125, w1h: 0.2, read: 0.01, out: 0.5 },
  "claude-sonnet-5-5": { in: 2, w5m: 2.5, w1h: 4, read: 0.1, out: 10 },
  "claude-opus-4-8": { in: 5, w5m: 6.25, w1h: 10, read: 0.5, out: 25 },
};
export const HARD_CAP_USD = Number(process.env.WIZARD_EVAL_CAP_USD ?? "19.0"); // tetto vincolante: 20 $

const SPEND = resolve(EVAL, "risultati", "spesa.json");
type Spend = { totale_usd: number; chiamate: number; per_modello: Record<string, number>; righe: any[] };
export function readSpend(): Spend {
  if (!existsSync(SPEND)) return { totale_usd: 0, chiamate: 0, per_modello: {}, righe: [] };
  return JSON.parse(readFileSync(SPEND, "utf8"));
}
function addSpend(model: string, usd: number, tag: string, usage: any) {
  const s = readSpend();
  s.totale_usd = +(s.totale_usd + usd).toFixed(6);
  s.chiamate++;
  s.per_modello[model] = +((s.per_modello[model] ?? 0) + usd).toFixed(6);
  s.righe.push({ t: new Date().toISOString(), tag, model, usd: +usd.toFixed(6), usage });
  mkdirSync(resolve(EVAL, "risultati"), { recursive: true });
  writeFileSync(SPEND, JSON.stringify(s, null, 1));
}

export function costOf(model: string, u: any): number {
  const p = PRICES[model] ?? PRICES["claude-opus-5-5"];
  const cc = u.cache_creation ?? {};
  const w1h = cc.ephemeral_1h_input_tokens ?? 0;
  const w5m = cc.ephemeral_5m_input_tokens ?? Math.max(0, (u.cache_creation_input_tokens ?? 0) - w1h);
  let usd = ((u.input_tokens ?? 0) * p.in + w5m * p.w5m + w1h * p.w1h + (u.cache_read_input_tokens ?? 0) * p.read + (u.output_tokens ?? 0) * p.out) / 1e6;
  if (u.inference_geo === "us") usd *= 1.1;
  return usd;
}

export class BudgetError extends Error {}

export async function callMessages(body: any, tag: string, betas: string[] = []): Promise<{ res: any; ms: number; usd: number }> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY assente: eseguire con node --env-file=../backend/.env");
  // Guardia di spesa: caso peggiore = max_tokens tutti in uscita + 60.000 token di ingresso non in cache.
  const p = PRICES[body.model] ?? PRICES["claude-opus-5-5"];
  const worst = (body.max_tokens * p.out + 60000 * p.in) / 1e6;
  const spent = readSpend().totale_usd;
  if (spent + worst > HARD_CAP_USD) throw new BudgetError(`Tetto di spesa: spesi ${spent.toFixed(2)} $, la chiamata potrebbe costare fino a ${worst.toFixed(2)} $ (tetto ${HARD_CAP_USD} $)`);
  const headers: Record<string, string> = { "content-type": "application/json", "x-api-key": key, "anthropic-version": API_VERSION };
  if (betas.length) headers["anthropic-beta"] = betas.join(",");
  let lastErr = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    const t0 = Date.now();
    let r: Response;
    try {
      r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(600_000) });
    } catch (e: any) {
      lastErr = "rete: " + String(e?.message ?? e).slice(0, 200);
      await new Promise((ok) => setTimeout(ok, 2000 * (attempt + 1)));
      continue;
    }
    const ms = Date.now() - t0;
    const txt = await r.text();
    if (r.ok) {
      const res = JSON.parse(txt);
      const usd = costOf(res.model ?? body.model, res.usage ?? {});
      addSpend(res.model ?? body.model, usd, tag, res.usage);
      return { res, ms, usd };
    }
    let msg = txt.slice(0, 600);
    try { const j = JSON.parse(txt); msg = `${j.error?.type}: ${j.error?.message}`; } catch {}
    lastErr = `HTTP ${r.status} ${msg}`;
    if (![408, 409, 429, 500, 502, 503, 504, 529].includes(r.status)) break;
    const ra = Number(r.headers.get("retry-after") ?? "0");
    await new Promise((ok) => setTimeout(ok, Math.max(ra * 1000, 3000 * (attempt + 1))));
  }
  throw new Error("Chiamata API fallita (" + tag + "): " + lastErr);
}
