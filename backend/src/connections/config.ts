/**
 * Collegamenti con altri sistemi (contratto col-0.1.0) — configurazione della PIATTAFORMA (non del tenant).
 * Senza configurazione l'uscita verso la chat è SPENTA e la piattaforma funziona come prima.
 *
 * Variabili (tutte passate in rassegna in `CONFIG_REVIEW`, config.ts):
 * - `OUTBOUND_TRANSPORT`: `off` | `simulated` | `https`. Predefinito: `off`; con `OUTBOUND_ENCRYPTION_KEY` presente
 *   `https` in produzione e `simulated` in sviluppo. `simulated` (sviluppo e dimostrazioni) non apre connessioni: il
 *   testo va solo nel registro degli invii come «inviato». Vietato in produzione.
 * - `OUTBOUND_ENCRYPTION_KEY`: chiave AES-256 (32 byte, esadecimale o base64) degli indirizzi dei canali. Mai nel
 *   database, mai nel deposito del codice, mai nei log. In produzione obbligatoria con l'uscita accesa e DIVERSA da
 *   `AUTH_MFA_ENCRYPTION_KEY`. In sviluppo, se manca, si deriva (HKDF) dalla chiave dei segreti dell'accesso.
 * - `OUTBOUND_KEY_VERSION`: versione della chiave (predefinita 1), scritta accanto a ogni indirizzo cifrato. Con una
 *   chiave nuova si alza la versione: i collegamenti cifrati con la precedente vanno in pausa (mai invii in chiaro) e
 *   l'indirizzo si sostituisce con una nuova approvazione.
 * - `OUTBOUND_ALLOWED_HOSTS`: host ammessi per tipo di chat, es.
 *   `teams=*.webhook.office.com,*.logic.azure.com;slack=hooks.slack.com` (predefinito). Corrispondenza esatta, o
 *   `*.suffisso` con confine di etichetta. Il tenant non lo cambia.
 * - `OUTBOUND_MAX_PER_TENANT_HOUR` (predefinito 100): avvisi all'ora per organizzazione (oltre, aspettano 15 minuti).
 * - `OUTBOUND_WORKER`: `off` ferma il giro d'invio in questa copia del server.
 * Nei test (`NODE_ENV=test`) l'ambiente non accende mai l'uscita: la accendono solo i test, con il trasporto finto.
 */
import crypto from 'node:crypto';
import net from 'node:net';

export type ChatProvider = 'teams' | 'slack';
export const CHAT_PROVIDERS: readonly ChatProvider[] = ['teams', 'slack'];
export type OutboundTransportKind = 'off' | 'simulated' | 'https';

export type OutboundConfig = {
  transport: OutboundTransportKind;
  /** uscita accesa (trasporto diverso da `off`); a runtime serve anche la chiave */
  enabled: boolean;
  /** chiave dedicata (OUTBOUND_ENCRYPTION_KEY); null = in sviluppo si deriva da quella dell'accesso */
  key: Buffer | null;
  keyVersion: number;
  allowedHosts: Record<ChatProvider, string[]>;
  maxPerTenantHour: number;
  /** tetto per collegamento (contratto §8): 30 all'ora, poi un solo avviso «Ci sono altre N novità» */
  maxPerConnectionHour: number;
  /** indirizzo pubblico della piattaforma per i collegamenti nei messaggi (APP_BASE_URL), senza «/» finale */
  appBaseUrl: string;
};

export const OUTBOUND_LIMITS = {
  maxPerTenantHour: { min: 10, max: 2000 },
  keyVersion: { min: 1, max: 32767 },
} as const;

export const DEFAULT_ALLOWED_HOSTS = 'teams=*.webhook.office.com,*.logic.azure.com;slack=hooks.slack.com';

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** Una voce dell'elenco degli host ammessi: nome DNS in minuscolo, eventualmente `*.` davanti; mai un indirizzo IP. */
export function allowedHostEntryProblem(entry: string): string | null {
  const wild = entry.startsWith('*.');
  const name = wild ? entry.slice(2) : entry;
  if (!name || name.length > 253 || name !== name.toLowerCase()) return 'nome non valido (minuscole, senza spazi)';
  if (net.isIP(name)) return 'un indirizzo IP non è ammesso';
  const labels = name.split('.');
  if (!labels.every((l) => LABEL.test(l))) return 'nome non valido';
  if (/^[0-9]+$/.test(labels[labels.length - 1])) return 'nome non valido (ultima etichetta numerica)';
  if (labels.length < (wild ? 3 : 2)) return wild ? 'il suffisso di un jolly deve avere almeno tre etichette (es. *.webhook.office.com)' : 'serve un nome completo';
  return null;
}

export function parseAllowedHosts(raw: string): Record<ChatProvider, string[]> {
  const out: Record<ChatProvider, string[]> = { teams: [], slack: [] };
  for (const part of raw.split(';').map((s) => s.trim()).filter(Boolean)) {
    const eq = part.indexOf('=');
    const provider = part.slice(0, eq).trim().toLowerCase() as ChatProvider;
    if (eq < 1 || !CHAT_PROVIDERS.includes(provider)) throw new Error('OUTBOUND_ALLOWED_HOSTS non valida: forma «teams=host,host;slack=host»');
    for (const h of part.slice(eq + 1).split(',').map((s) => s.trim()).filter(Boolean)) {
      const problem = allowedHostEntryProblem(h);
      if (problem) throw new Error(`OUTBOUND_ALLOWED_HOSTS: voce «${h.slice(0, 80)}» non valida: ${problem}`);
      if (!out[provider].includes(h)) out[provider].push(h);
    }
  }
  return out;
}

function decodeKey(raw: string): Buffer {
  const buf = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (buf.length !== 32) throw new Error('OUTBOUND_ENCRYPTION_KEY non valida: servono 32 byte (64 cifre esadecimali o base64)');
  return buf;
}

function num(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const v = env[name]?.trim();
  if (!v) return fallback;
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n) || String(n) !== v) throw new Error(`Variabile ${name} non numerica`);
  return n;
}

/** Configurazione dall'ambiente. Errori di forma fermano l'avvio in ogni ambiente; i limiti di produzione stanno in `outboundProductionProblems`. */
export function outboundConfigFromEnv(env: NodeJS.ProcessEnv, nodeEnv: string, appBaseUrl: string): OutboundConfig {
  const rawKey = env.OUTBOUND_ENCRYPTION_KEY?.trim() || '';
  const key = rawKey ? decodeKey(rawKey) : null;
  const dev = nodeEnv === 'development' || nodeEnv === 'test';
  const rawTransport = (env.OUTBOUND_TRANSPORT?.trim().toLowerCase() || (key ? (dev ? 'simulated' : 'https') : 'off')) as OutboundTransportKind;
  if (!['off', 'simulated', 'https'].includes(rawTransport)) throw new Error('OUTBOUND_TRANSPORT non valida (https | simulated | off)');
  // nei test l'ambiente (anche un .env di sviluppo) non accende mai l'uscita: la accendono i test con il trasporto finto
  const transport: OutboundTransportKind = nodeEnv === 'test' ? 'off' : rawTransport;
  return {
    transport,
    enabled: transport !== 'off',
    key: nodeEnv === 'test' ? null : key,
    keyVersion: num(env, 'OUTBOUND_KEY_VERSION', 1),
    allowedHosts: parseAllowedHosts(env.OUTBOUND_ALLOWED_HOSTS?.trim() || DEFAULT_ALLOWED_HOSTS),
    maxPerTenantHour: num(env, 'OUTBOUND_MAX_PER_TENANT_HOUR', 100),
    maxPerConnectionHour: 30,
    appBaseUrl: appBaseUrl.replace(/\/+$/, ''),
  };
}

/** Configurazione spenta (predefinita dei test). */
export const outboundOff = (appBaseUrl = 'http://localhost:5173'): OutboundConfig => ({
  transport: 'off',
  enabled: false,
  key: null,
  keyVersion: 1,
  allowedHosts: parseAllowedHosts(DEFAULT_ALLOWED_HOSTS),
  maxPerTenantHour: 100,
  maxPerConnectionHour: 30,
  appBaseUrl,
});

/**
 * Limiti di produzione (chiamata da `productionProblems`). `urlProblem` è quello di config.ts; `authKeyRaw` è
 * `AUTH_MFA_ENCRYPTION_KEY` (la chiave dell'uscita deve essere un'altra).
 */
export function outboundProductionProblems(o: OutboundConfig, authKeyRaw: string | null, urlProblem: (name: string, raw: string) => string | null): string[] {
  const p: string[] = [];
  const range = (name: string, v: number, r: { min: number; max: number }) => {
    if (!Number.isFinite(v) || v < r.min || v > r.max) p.push(`${name} tra ${r.min} e ${r.max}`);
  };
  range('OUTBOUND_MAX_PER_TENANT_HOUR', o.maxPerTenantHour, OUTBOUND_LIMITS.maxPerTenantHour);
  range('OUTBOUND_KEY_VERSION', o.keyVersion, OUTBOUND_LIMITS.keyVersion);
  for (const [provider, hosts] of Object.entries(o.allowedHosts)) {
    for (const h of hosts) {
      const e = allowedHostEntryProblem(h);
      if (e) p.push(`OUTBOUND_ALLOWED_HOSTS (${provider}): «${h}» ${e}`);
    }
  }
  if (!o.enabled) return p;
  if (o.transport === 'simulated') p.push('OUTBOUND_TRANSPORT=simulated non ammesso in produzione (segnerebbe come inviati avvisi mai partiti): usa https');
  if (!o.key) p.push('OUTBOUND_ENCRYPTION_KEY obbligatoria con l’uscita verso la chat accesa (32 byte, fuori dal database)');
  if (o.key && authKeyRaw) {
    try {
      const a = /^[0-9a-f]{64}$/i.test(authKeyRaw) ? Buffer.from(authKeyRaw, 'hex') : Buffer.from(authKeyRaw, 'base64');
      if (a.length === o.key.length && crypto.timingSafeEqual(a, o.key)) p.push('OUTBOUND_ENCRYPTION_KEY deve essere diversa da AUTH_MFA_ENCRYPTION_KEY');
    } catch {
      /* la chiave dell'accesso ha già i suoi controlli */
    }
  }
  const u = urlProblem('APP_BASE_URL', o.appBaseUrl);
  if (u) p.push(`${u} (collegamenti negli avvisi verso la chat)`);
  else if (!/^https:\/\//i.test(o.appBaseUrl)) p.push('APP_BASE_URL deve essere https con l’uscita verso la chat accesa (il collegamento esce verso un fornitore esterno)');
  return p;
}

/* ------------------------------------------------------------------ stato del processo */

type Runtime = { cfg: OutboundConfig; key: Buffer | null };
let runtime: Runtime | null = null;
/**
 * Chiave dei segreti salvati dall'interfaccia, ANCHE con l'uscita verso la chat spenta (giro 33: chiave dell'assistente
 * del Wizard per organizzazione). È la stessa OUTBOUND_ENCRYPTION_KEY (in sviluppo e nei test derivata come sopra);
 * chi la usa ne deriva una sottochiave con un contesto proprio. In produzione senza OUTBOUND_ENCRYPTION_KEY: null.
 */
let sealingKey: { key: Buffer; keyVersion: number } | null = null;

/**
 * Imposta la configurazione per il processo (buildApp). `fallbackKey`: chiave dei segreti dell'accesso, usata SOLO in
 * sviluppo per derivare (HKDF, contesto proprio) la chiave degli indirizzi quando manca quella dedicata.
 */
export function configureOutbound(cfg: OutboundConfig, nodeEnv: string, fallbackKey: Buffer | null): void {
  const dev = nodeEnv === 'development' || nodeEnv === 'test';
  const derived = dev && fallbackKey ? Buffer.from(crypto.hkdfSync('sha256', fallbackKey, Buffer.alloc(0), Buffer.from('agh-outbound-chat-v1'), 32)) : null;
  const key = cfg.key ?? (cfg.enabled ? derived : null);
  runtime = { cfg: { ...cfg, enabled: cfg.enabled && !!key }, key };
  const base = cfg.key ?? derived;
  sealingKey = base ? { key: base, keyVersion: cfg.keyVersion } : null;
}
/** Chiave della piattaforma per i segreti salvati dall'interfaccia (null = non configurata: niente salvataggio). */
export const platformSealingKey = (): { key: Buffer; keyVersion: number } | null => sealingKey;
/** Solo test: simula un server senza chiave di cifratura (null) o con una chiave data. */
export function setPlatformSealingKeyForTests(k: { key: Buffer; keyVersion: number } | null): void {
  sealingKey = k;
}
/** Uscita verso la chat configurata e utilizzabile (trasporto acceso e chiave presente). */
export const outboundEnabled = (): boolean => !!runtime?.cfg.enabled;
export const outboundRuntime = (): Runtime | null => runtime;
