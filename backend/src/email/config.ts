/**
 * Invio delle e-mail — configurazione. Senza configurazione l'invio è SPENTO e la piattaforma funziona come prima
 * (collegamenti d'invito e di reimpostazione consegnati a mano, avvisi solo dentro la piattaforma).
 *
 * Variabili (tutte passate in rassegna in `CONFIG_REVIEW`, config.ts):
 * - `EMAIL_TRANSPORT`: `smtp` | `file` | `off`. Predefinito: `smtp` se c'è `SMTP_HOST`, altrimenti `off`.
 *   `file` scrive le e-mail in una cartella locale (sviluppo e prove: non spedisce niente fuori); vietato in produzione.
 * - `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` (solo l'indirizzo, es.
 *   `avvisi@ente.example`), `SMTP_TLS`: `starttls` (predefinito, obbligatorio) | `implicit` (porta 465) | `none` (solo
 *   sviluppo, vietato in produzione). Il certificato del server si verifica sempre.
 * - `APP_BASE_URL`: indirizzo dell'applicazione per i collegamenti nelle e-mail (predefinito `AUTH_PUBLIC_BASE_URL`).
 *   Mai dall'intestazione Host della richiesta.
 * - `EMAIL_FILE_DIR` (cartella del trasporto `file`), `EMAIL_MAX_PER_RECIPIENT_HOUR` (20),
 *   `EMAIL_MAX_PER_TENANT_HOUR` (500), `EMAIL_DIGEST_HOUR` (7, ora di Roma del riepilogo giornaliero).
 * Nei test (`NODE_ENV=test`) l'ambiente non accende mai l'invio: lo accendono solo i test, con il trasporto finto.
 */
import path from 'node:path';

export type EmailTransportKind = 'off' | 'smtp' | 'file';
export type SmtpTls = 'starttls' | 'implicit' | 'none';

export type EmailConfig = {
  transport: EmailTransportKind;
  /** invio acceso (trasporto diverso da `off`) */
  enabled: boolean;
  /** indirizzo dell'applicazione per i collegamenti, senza «/» finale */
  appBaseUrl: string;
  /** mittente (solo indirizzo) */
  from: string | null;
  smtp: { host: string; port: number; user: string | null; password: string | null; tls: SmtpTls } | null;
  fileDir: string;
  maxPerRecipientHour: number;
  maxPerTenantHour: number;
  digestHour: number;
};

/** Indirizzo e-mail semplice e sicuro per le intestazioni: niente spazi, a capo, virgole, punti e virgola, «<>», virgolette. */
export const SAFE_ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export const isSafeAddress = (a: string | null | undefined): a is string => !!a && a.length <= 254 && SAFE_ADDRESS.test(a);

export const EMAIL_LIMITS = {
  maxPerRecipientHour: { min: 1, max: 200 },
  maxPerTenantHour: { min: 10, max: 20_000 },
  digestHour: { min: 0, max: 23 },
  port: { min: 1, max: 65535 },
} as const;

function num(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const v = env[name]?.trim();
  if (!v) return fallback;
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n) || String(n) !== v) throw new Error(`Variabile ${name} non numerica`);
  return n;
}

/**
 * Configurazione dall'ambiente. Errori di forma (trasporto sconosciuto, SMTP senza host o mittente, TLS sconosciuto,
 * mittente non valido) fermano l'avvio in ogni ambiente; i limiti di produzione stanno in `emailProductionProblems`.
 */
export function emailConfigFromEnv(env: NodeJS.ProcessEnv, nodeEnv: string, publicBaseUrl: string): EmailConfig {
  const base = (env.APP_BASE_URL?.trim() || publicBaseUrl).replace(/\/+$/, '');
  const host = env.SMTP_HOST?.trim() || '';
  const rawTransport = (env.EMAIL_TRANSPORT?.trim().toLowerCase() || (host ? 'smtp' : 'off')) as EmailTransportKind;
  if (!['off', 'smtp', 'file'].includes(rawTransport)) throw new Error('EMAIL_TRANSPORT non valida (smtp | file | off)');
  // nei test l'ambiente (anche un .env di sviluppo) non accende mai l'invio: lo accendono i test con il trasporto finto
  const transport: EmailTransportKind = nodeEnv === 'test' ? 'off' : rawTransport;
  const port = num(env, 'SMTP_PORT', 587);
  const tlsRaw = (env.SMTP_TLS?.trim().toLowerCase() || (port === 465 ? 'implicit' : 'starttls')) as SmtpTls;
  if (!['starttls', 'implicit', 'none'].includes(tlsRaw)) throw new Error('SMTP_TLS non valida (starttls | implicit | none)');
  const from = env.SMTP_FROM?.trim() || null;
  if (transport !== 'off') {
    if (!from || !isSafeAddress(from)) throw new Error('SMTP_FROM mancante o non valida: serve il solo indirizzo del mittente (es. avvisi@ente.example), senza nome né «<>»');
    if (transport === 'smtp' && !host) throw new Error('EMAIL_TRANSPORT=smtp senza SMTP_HOST');
    if (transport === 'smtp' && !/^[A-Za-z0-9.-]{1,253}$/.test(host)) throw new Error('SMTP_HOST non valida (solo il nome del server o l’indirizzo)');
  }
  return {
    transport,
    enabled: transport !== 'off',
    appBaseUrl: base,
    from,
    smtp: transport === 'smtp' ? { host, port, user: env.SMTP_USER?.trim() || null, password: env.SMTP_PASSWORD ?? null, tls: tlsRaw } : null,
    fileDir: path.resolve(env.EMAIL_FILE_DIR?.trim() || './storage-mail'),
    maxPerRecipientHour: num(env, 'EMAIL_MAX_PER_RECIPIENT_HOUR', 20),
    maxPerTenantHour: num(env, 'EMAIL_MAX_PER_TENANT_HOUR', 500),
    digestHour: num(env, 'EMAIL_DIGEST_HOUR', 7),
  };
}

/** Configurazione spenta (predefinita dei test). */
export const emailOff = (appBaseUrl = 'http://localhost:5173'): EmailConfig => ({
  transport: 'off', enabled: false, appBaseUrl, from: null, smtp: null, fileDir: path.resolve('./storage-mail'), maxPerRecipientHour: 20, maxPerTenantHour: 500, digestHour: 7,
});

/** Limiti di produzione (chiamata da `productionProblems`). `urlProblem` è quello di config.ts (stesse regole degli indirizzi). */
export function emailProductionProblems(e: EmailConfig, urlProblem: (name: string, raw: string) => string | null): string[] {
  const p: string[] = [];
  const range = (name: string, v: number, r: { min: number; max: number }) => {
    if (!Number.isFinite(v) || v < r.min || v > r.max) p.push(`${name} tra ${r.min} e ${r.max}`);
  };
  range('EMAIL_MAX_PER_RECIPIENT_HOUR', e.maxPerRecipientHour, EMAIL_LIMITS.maxPerRecipientHour);
  range('EMAIL_MAX_PER_TENANT_HOUR', e.maxPerTenantHour, EMAIL_LIMITS.maxPerTenantHour);
  range('EMAIL_DIGEST_HOUR', e.digestHour, EMAIL_LIMITS.digestHour);
  if (!e.enabled) return p;
  if (e.transport === 'file') p.push('EMAIL_TRANSPORT=file non ammesso in produzione (scrive le e-mail, con i collegamenti d’accesso, su disco): usa smtp');
  if (e.smtp) {
    if (e.smtp.tls === 'none') p.push('SMTP_TLS=none non ammesso in produzione: usa starttls (porta 587) o implicit (porta 465)');
    range('SMTP_PORT', e.smtp.port, EMAIL_LIMITS.port);
    if (e.smtp.user && !e.smtp.password) p.push('SMTP_USER senza SMTP_PASSWORD');
  }
  const u = urlProblem('APP_BASE_URL', e.appBaseUrl);
  if (u) p.push(u);
  return p;
}
