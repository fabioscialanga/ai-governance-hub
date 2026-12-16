/**
 * Giro 33 — posta in uscita dell'ORGANIZZAZIONE, impostata dall'area amministrativa (contratto 0.34.0, «Posta in
 * uscita»). Regole comuni (chi legge, chi cambia, registro, avvisi, nessuna seconda persona): domain/admin-settings.ts.
 *
 * Precedenza: posta dell'organizzazione > posta del server (EMAIL_TRANSPORT/SMTP_* nel .env) > spenta.
 * ECCEZIONE VOLUTA: collegamenti e codici d'accesso (inviti, reimpostazioni, codici di attivazione) passano SOLO dalla
 * posta del server; senza, restano consegnati a mano come oggi. Il server di posta lo sceglie chi amministra: se
 * passassero da lì, potrebbe leggerli e la consegna «a conoscenza divisa» non varrebbe più.
 * Giro 34: l'eccezione resta per i codici d'attivazione e per la modalità RIGOROSA. Con il governo rigoroso spento
 * (modalità predefinita) inviti e reimpostazioni possono partire anche da qui (`accessLinkRoute`): in quella modalità chi
 * amministra può già avere il collegamento in mano; la consegna conta come non pulita e chi ha scelto la posta è origine.
 *
 * Difese (chi sceglie host e porta potrebbe far aprire al server connessioni verso la rete interna):
 * - host: un NOME (mai un indirizzo IP scritto), minuscolo, ben formato; porta tra quelle ammesse
 *   (MAIL_TENANT_ALLOWED_PORTS, predefinite 25, 465, 587, 2525);
 * - prima di OGNI connessione il nome si risolve e TUTTI gli indirizzi devono essere pubblici (stesse regole dei
 *   collegamenti, `isPublicAddress`), salvo i nomi elencati da chi gestisce il server in MAIL_TENANT_PRIVATE_HOSTS
 *   (per un server di posta interno). La connessione va all'indirizzo controllato (niente seconda risoluzione: niente
 *   «DNS rebinding»), con il nome per la verifica del certificato;
 * - TLS obbligatorio: STARTTLS richiesto (`starttls`) o TLS diretto (`tls`), certificato sempre verificato, TLS ≥ 1.2;
 * - tempi brevi (10 s connessione e saluto, 20 s risposta); errori ridotti a codice e frase fissa (`smtpError`): mai
 *   il testo del server remoto, mai credenziali;
 * - mittente e risposta: solo indirizzi semplici (`isSafeAddress`); oggetto su una riga (`checkMessage`).
 * La password vive in chiaro solo in memoria: dal corpo della PUT alla cifratura, e dalla decifratura all'invio.
 */
import dns from 'node:dns';
import net from 'node:net';
import { and, eq, sql } from 'drizzle-orm';
import type { Executor, Tx } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict } from '../errors.js';
import { assertActionRate } from '../domain/admin-settings.js';
import { isPublicAddress } from '../connections/destination.js';
import { canSealPlatformSecrets, openPlatformSecret, sealPlatformSecret } from '../connections/platform-secret.js';
import { notifications } from '../db/schema-mvp2.js';
import { deliverNotificationRows } from '../notifications/index.js';
import { isSafeAddress } from './config.js';
import { emailEnabled } from './outbox.js';
import { checkMessage, SendError, smtpError, type EmailTransport, type OutMessage } from './transport.js';

const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;

export type MailSecurity = 'starttls' | 'tls';
export const MAX_SETTINGS_CHANGES_PER_HOUR = 10;
export const MAX_TESTS = 3;
export const TEST_WINDOW_MINUTES = 10;
export const DEFAULT_ALLOWED_PORTS = [25, 465, 587, 2525];

/* ------------------------------------------------------------------ politica del server */

function parsePorts(raw: string | undefined): number[] {
  const v = raw?.trim();
  if (!v) return DEFAULT_ALLOWED_PORTS;
  const list = v.split(',').map((x) => Number.parseInt(x.trim(), 10));
  if (!list.length || list.some((n) => !Number.isInteger(n) || n < 1 || n > 65535)) throw new Error('MAIL_TENANT_ALLOWED_PORTS non valida: elenco di porte separate da virgole (es. 587,465)');
  return [...new Set(list)];
}
function parseHosts(raw: string | undefined): string[] {
  const v = raw?.trim();
  if (!v) return [];
  const list = v.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  for (const h of list) if (!wellFormedHost(h)) throw new Error('MAIL_TENANT_PRIVATE_HOSTS non valida: nomi completi separati da virgole (niente indirizzi IP né jolly)');
  return list;
}

export type MailPolicy = { allowedPorts: number[]; privateHosts: string[] };
let policy: MailPolicy = { allowedPorts: DEFAULT_ALLOWED_PORTS, privateHosts: [] };
let nodeEnv = 'development';
type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;
const defaultResolver: Resolver = async (host) => dns.promises.lookup(host, { all: true, verbatim: true });
let resolver: Resolver = defaultResolver;
type Factory = (s: TenantMailRoute) => EmailTransport;
let testFactory: Factory | null = null;

/** Letta all'avvio (buildApp). Errori di forma fermano l'avvio. */
export function configureTenantMail(env: NodeJS.ProcessEnv, currentNodeEnv: string): void {
  policy = { allowedPorts: parsePorts(env.MAIL_TENANT_ALLOWED_PORTS), privateHosts: parseHosts(env.MAIL_TENANT_PRIVATE_HOSTS) };
  nodeEnv = currentNodeEnv;
}
/** Solo test: politica, risolutore dei nomi e trasporto finto (null = quelli veri). */
export function setTenantMailForTests(o: { policy?: Partial<MailPolicy>; resolver?: Resolver | null; factory?: Factory | null }): void {
  if (o.policy) policy = { ...policy, ...o.policy };
  if (o.resolver !== undefined) resolver = o.resolver ?? defaultResolver;
  if (o.factory !== undefined) testFactory = o.factory;
}
export const tenantMailPolicy = (): MailPolicy => policy;

/* ------------------------------------------------------------------ controlli di forma */

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
function wellFormedHost(host: string): boolean {
  if (!host || host.length > 253 || !/^[a-z0-9.-]+$/.test(host) || net.isIP(host)) return false;
  const labels = host.split('.');
  return labels.length >= 2 && labels.every((l) => LABEL.test(l)) && !/^[0-9]+$/.test(labels[labels.length - 1]);
}

export type MailInput = { host: string; port: number; security: MailSecurity; username: string | null; password?: string | null; from: string; replyTo: string | null };

type Problem = { field: string; reason: string; message: string };
/** Controllo di forma. Mai il valore nei messaggi. */
export function mailInputProblem(i: MailInput): Problem | null {
  if (!wellFormedHost(i.host)) return { field: 'host', reason: 'host_invalid', message: 'Server di posta: scrivi il nome del server (es. smtp.ente.example), non un indirizzo numerico' };
  if (!policy.allowedPorts.includes(i.port)) return { field: 'port', reason: 'port_not_allowed', message: `Porta non ammessa su questa installazione: usa ${policy.allowedPorts.join(', ')}` };
  if (i.security !== 'starttls' && i.security !== 'tls') return { field: 'security', reason: 'security_invalid', message: 'Sicurezza: «starttls» (di solito porta 587) o «tls» (di solito porta 465)' };
  if (i.username !== null && (i.username.length < 1 || i.username.length > 254 || /[\u0000-\u001f\u007f]/.test(i.username))) return { field: 'username', reason: 'username_invalid', message: 'Nome utente non valido' };
  if (typeof i.password === 'string' && (i.password.length < 1 || i.password.length > 512 || /[\r\n\u0000]/.test(i.password))) return { field: 'password', reason: 'password_invalid', message: 'Password non valida (al più 512 caratteri, senza a capo)' };
  if (!isSafeAddress(i.from)) return { field: 'from', reason: 'from_invalid', message: 'Mittente: solo l’indirizzo (es. avvisi@ente.example), senza nome né «<>»' };
  if (i.replyTo !== null && !isSafeAddress(i.replyTo)) return { field: 'replyTo', reason: 'reply_to_invalid', message: 'Indirizzo per le risposte: solo l’indirizzo, senza nome né «<>»' };
  return null;
}

/* ------------------------------------------------------------------ lettura */

type Row = {
  enabled: boolean; host: string | null; port: number | null; security: MailSecurity | null; username: string | null; from_address: string | null; reply_to: string | null;
  updated_by: string | null; updated_by_name: string | null; updated_at: Date; stamp: string; last_test_at: Date | null; last_test_ok: boolean | null; last_test_error: string | null;
};

/**
 * Giro 35 (R34-1): «impronta» della configurazione. Con `updated_by` dice QUALE configurazione (e di chi) c'era quando un
 * collegamento è stato messo in coda: il giro d'invio lo spedisce solo se è ancora quella.
 * Giro 37 (R35-2): l'impronta è il numero di versione `db_version`, scritto SOLO dal database (trigger della 0068) a ogni
 * cambio di server, porta, sicurezza, utente, segreto, mittente o persona; prima era `updated_at`, che le credenziali
 * dell'applicazione potevano lasciare com'era cambiando il server.
 */
export const MAIL_STAMP_SQL = sql.raw(`m.db_version::text`);

let tableReadyCache: boolean | null = null;
async function tableReady(db: Executor): Promise<boolean> {
  if (tableReadyCache) return true;
  const [r] = rows<{ ok: boolean }>(await db.execute(sql`select to_regclass('public.tenant_mail_settings') is not null and to_regprocedure('public.agh_mail_secret()') is not null as ok`));
  tableReadyCache = !!r?.ok;
  return tableReadyCache;
}

async function loadRow(db: Executor, tenantId: string): Promise<Row | null> {
  if (!(await tableReady(db))) return null;
  const [r] = rows<Row>(
    await db.execute(sql`
      select m.enabled, m.host, m.port, m.security, m.username, m.from_address, m.reply_to, m.updated_by, u.name as updated_by_name, m.updated_at,
             ${MAIL_STAMP_SQL} as stamp, m.last_test_at, m.last_test_ok, m.last_test_error
      from tenant_mail_settings m left join users u on u.id = m.updated_by where m.tenant_id = ${tenantId}`),
  );
  return r ?? null;
}

async function hasPassword(db: Executor): Promise<boolean> {
  return rows(await db.execute(sql`select key_version from agh_mail_secret()`)).length > 0;
}

/** Posta dell'organizzazione accesa? (per mettere in coda gli avvisi; mai un errore che rompa la transazione di chi chiama) */
export async function tenantMailOn(db: Executor, tenantId: string): Promise<boolean> {
  if (!(await tableReady(db))) return false;
  const [r] = rows<{ enabled: boolean }>(await db.execute(sql`select enabled from tenant_mail_settings where tenant_id = ${tenantId}`));
  return !!r?.enabled;
}

/** Posta attiva per questa organizzazione per gli AVVISI (organizzazione o server). Non per i collegamenti d'accesso. */
export async function emailEnabledFor(db: Executor, tenantId: string): Promise<boolean> {
  return emailEnabled() || (await tenantMailOn(db, tenantId));
}

/**
 * Giro 34 — da dove partono i COLLEGAMENTI D'ACCESSO (inviti e reimpostazioni) di questa organizzazione:
 * - `server`: posta del server (come sempre, in ogni modalità);
 * - `organization`: posta dell'organizzazione, SOLO con il governo rigoroso degli accessi spento (modalità predefinita);
 * - null: nessuna e-mail (il collegamento torna a chi lo genera, come prima).
 * I codici di attivazione (consegna a conoscenza divisa, solo modalità rigorosa) restano sempre e solo del server.
 */
export async function accessLinkRoute(db: Executor, tenantId: string): Promise<'server' | 'organization' | null> {
  if (emailEnabled()) return 'server';
  if (!(await tenantMailOn(db, tenantId))) return null;
  // giro 37 (R35-2): senza chi l'ha scelta (il database la toglie a un cambio fatto fuori dalla piattaforma) la posta
  // dell'organizzazione non porta collegamenti d'accesso
  if (!(await mailChosenBy(db, tenantId))) return null;
  return (await strictOn(db, tenantId)) ? null : 'organization';
}

async function strictOn(db: Executor, tenantId: string): Promise<boolean> {
  const [t] = rows<{ s: boolean }>(await db.execute(sql`select strict_access_governance as s from tenants where id = ${tenantId}`));
  return !!t?.s;
}

/** Chi ha scelto l'attuale server di posta dell'organizzazione (per le origini dei collegamenti spediti da lì). */
export async function mailChosenBy(db: Executor, tenantId: string): Promise<string | null> {
  const [r] = rows<{ by: string | null }>(await db.execute(sql`select updated_by as by from tenant_mail_settings where tenant_id = ${tenantId} and enabled`));
  return r?.by ?? null;
}

/** Giro 35: anche chi ha scelto questo server (`chosenBy`) e l'impronta della configurazione (`stamp`, MAIL_STAMP_SQL). */
export type TenantMailRoute = {
  host: string; port: number; security: MailSecurity; username: string | null; password: string | null; from: string; replyTo: string | null;
  /** assenti solo nei trasporti costruiti a mano (prove): allora nessun collegamento d'accesso parte da qui */
  chosenBy?: string | null; stamp?: string;
};

/** Giro 35 (R34-1): configurazione attuale (chi e quale) per mettere in coda un collegamento; null = posta spenta. */
export async function mailStampNow(db: Executor, tenantId: string): Promise<{ by: string | null; stamp: string } | null> {
  if (!(await tableReady(db))) return null;
  const [r] = rows<{ by: string | null; stamp: string }>(await db.execute(sql`select m.updated_by as by, ${MAIL_STAMP_SQL} as stamp from tenant_mail_settings m where m.tenant_id = ${tenantId} and m.enabled`));
  return r ?? null;
}

/** Configurazione completa per inviare (password decifrata, solo in memoria). null = posta dell'organizzazione spenta. */
export async function loadTenantMailRoute(db: Executor, tenantId: string): Promise<TenantMailRoute | null> {
  const r = await loadRow(db, tenantId);
  if (!r?.enabled || !r.host || !r.port || !r.security || !r.from_address) return null;
  let password: string | null = null;
  if (r.username) {
    const [s] = rows<{ ciphertext: Buffer; nonce: Buffer; key_version: number }>(await db.execute(sql`select ciphertext, nonce, key_version from agh_mail_secret()`));
    password = s ? openPlatformSecret('mail-password', tenantId, { ciphertext: s.ciphertext, nonce: s.nonce }, s.key_version) : null;
    // password illeggibile (chiave della piattaforma cambiata o assente): non si prova senza
    if (!password) return null;
  }
  return { host: r.host, port: r.port, security: r.security, username: r.username, password, from: r.from_address, replyTo: r.reply_to, chosenBy: r.updated_by, stamp: r.stamp };
}

/** Vista per l'interfaccia: mai la password, né sue parti o la lunghezza. */
export async function mailSettingsView(db: Executor, tenantId: string) {
  const ready = await tableReady(db);
  const r = await loadRow(db, tenantId);
  const org = !!r?.enabled;
  const passwordSet = org ? await hasPassword(db) : false;
  const server = emailEnabled();
  const linksVia: 'server' | 'organization' | 'none' = server ? 'server' : org && !!r!.updated_by && !(await strictOn(db, tenantId)) ? 'organization' : 'none';
  return {
    enabled: org || server,
    source: org ? 'organization' : server ? 'server' : 'none',
    serverMail: server,
    host: org ? r!.host : null,
    port: org ? r!.port : null,
    security: org ? r!.security : null,
    username: org ? r!.username : null,
    from: org ? r!.from_address : null,
    replyTo: org ? r!.reply_to : null,
    passwordSet,
    // un nome utente senza password leggibile: la password va scritta di nuovo (chiave della piattaforma cambiata)
    passwordUnreadable: org && !!r!.username && !(await loadTenantMailRoute(db, tenantId)),
    // giro 34: anche con la posta dell'organizzazione, ma solo con il governo rigoroso degli accessi spento
    accessLinksByEmail: linksVia !== 'none',
    accessLinksSource: linksVia,
    canStore: ready && canSealPlatformSecrets(),
    allowedPorts: policy.allowedPorts,
    updatedAt: r ? new Date(r.updated_at).toISOString() : null,
    updatedBy: r?.updated_by ? { id: r.updated_by, name: r.updated_by_name } : null,
    lastTest: org && r!.last_test_at ? { at: new Date(r!.last_test_at).toISOString(), ok: !!r!.last_test_ok, error: r!.last_test_error } : null,
  };
}

/* ------------------------------------------------------------------ scrittura */

export async function setMailSettings(db: Tx, p: Principal, input: MailInput): Promise<void> {
  const problem = mailInputProblem(input);
  if (problem) throw new AppError(400, 'VALIDATION_ERROR', problem.message, { field: problem.field, reason: problem.reason });
  if (!(await tableReady(db))) throw conflict('MAIL_SETTINGS_NOT_INSTALLED', 'La posta dell’organizzazione non è installata su questo server: servono le migrazioni del database');
  if (!canSealPlatformSecrets()) {
    throw conflict('MAIL_SETTINGS_STORAGE_NOT_CONFIGURED', 'Questa installazione non ha la chiave di cifratura dei segreti (OUTBOUND_ENCRYPTION_KEY): le impostazioni non sono state salvate. Chiedi a chi gestisce il server di aggiungerla', {});
  }
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'agh-mail-settings:' + p.tenantId}))`);
  await assertActionRate(db, p.tenantId, ['mail.settings_set', 'mail.settings_removed'], MAX_SETTINGS_CHANGES_PER_HOUR, 60, 'Cambi della posta in uscita');
  const before = await loadRow(db, p.tenantId);
  const hadPassword = before?.enabled ? await hasPassword(db) : false;
  // password: stringa = nuova; null = nessuna; assente = tieni quella che c'è, MA solo verso lo stesso server e utente
  // (altrimenti chi amministra potrebbe mandare la password salvata da un altro verso un server suo)
  let sealed: ReturnType<typeof sealPlatformSecret> | 'keep' | null;
  if (typeof input.password === 'string') sealed = sealPlatformSecret('mail-password', p.tenantId, input.password);
  else if (input.password === null) sealed = null;
  else {
    const same = !!before?.enabled && before.host === input.host && before.port === input.port && before.username === input.username;
    if (hadPassword && !same) throw new AppError(400, 'MAIL_PASSWORD_REQUIRED', 'Hai cambiato server, porta o utente: scrivi di nuovo la password', { field: 'password', reason: 'password_required' });
    sealed = hadPassword ? 'keep' : null;
  }
  if (input.username && sealed === null) throw new AppError(400, 'MAIL_PASSWORD_REQUIRED', 'Con un nome utente serve la password', { field: 'password', reason: 'password_required' });
  if (!input.username && sealed !== null) throw new AppError(400, 'VALIDATION_ERROR', 'Una password senza nome utente non si usa: scrivi anche il nome utente', { field: 'username', reason: 'username_required' });
  // giro 38 (R37-2): si scrive SOLO dal punto unico del database (`agh_mail_settings_write`, migrazione 0069), che scarta
  // tutti i collegamenti e codici d'accesso non ancora spediti (qualunque canale), registra il cambio e mette l'avviso
  // agli amministratori. Il conteggio dei collegamenti scartati lo restituisce la funzione.
  const w = await writeMailSettings(db, p, {
    enabled: true, host: input.host, port: input.port, security: input.security, username: input.username, from: input.from, replyTo: input.replyTo,
    secret: sealed === 'keep' ? { mode: 'keep' } : sealed ? { mode: 'set', ciphertext: sealed.ciphertext, nonce: sealed.nonce, keyVersion: sealed.keyVersion } : { mode: 'none' },
  });
  const dropped = w?.dropped ?? 0;
  const who = p.name ?? 'una persona';
  const passwordChanged = sealed !== 'keep' && (sealed !== null || hadPassword);
  await recordEvent(db, p, p.tenantId, {
    action: 'mail.settings_set',
    entityType: 'tenant',
    entityId: p.tenantId,
    systemId: null,
    summary: `Posta in uscita dell’organizzazione ${before?.enabled ? 'cambiata' : 'impostata'} da ${who}: ${input.host}:${input.port} (${input.security}), mittente ${input.from}`.slice(0, 1000),
    before: before?.enabled ? { host: before.host, port: before.port, security: before.security, username: before.username, from: before.from_address, replyTo: before.reply_to, passwordSet: hadPassword } : { enabled: false },
    after: { host: input.host, port: input.port, security: input.security, username: input.username, from: input.from, replyTo: input.replyTo, passwordSet: sealed !== null, passwordChanged, accessLinksDropped: dropped },
  });
  // giro 38: gli avvisi li ha già messi il database (anche a chi ha fatto il cambio); qui partono le loro e-mail
  if (w) await sendMailChangeNotices(db, p.tenantId, w.version);
}

type MailWrite = {
  enabled: boolean; host: string | null; port: number | null; security: MailSecurity | null; username: string | null; from: string | null; replyTo: string | null;
  secret: { mode: 'keep' } | { mode: 'none' } | { mode: 'set'; ciphertext: Buffer; nonce: Buffer; keyVersion: number };
};

/**
 * Giro 38 (R37-2): l'unica scrittura della posta dell'organizzazione, dalla funzione del database. La persona è quella
 * della sessione (`app.user_id`): la funzione rifiuta chi non è un amministratore degli accessi attivo. null = niente da
 * togliere.
 */
async function writeMailSettings(db: Tx, p: Principal, m: MailWrite): Promise<{ version: string; dropped: number } | null> {
  await db.execute(sql`select set_config('app.user_id', ${p.userId}, true)`);
  const s = m.secret;
  const [r] = rows<{ version: string; links_dropped: number }>(
    await db.execute(sql`
      select version::text as version, links_dropped from agh_mail_settings_write(${m.enabled}, ${m.host}, ${m.port}::integer, ${m.security}, ${m.username}, ${m.from}, ${m.replyTo},
        ${s.mode}, ${s.mode === 'set' ? s.ciphertext : null}::bytea, ${s.mode === 'set' ? s.nonce : null}::bytea, ${s.mode === 'set' ? s.keyVersion : null}::smallint)`),
  );
  return r ? { version: r.version, dropped: Number(r.links_dropped) } : null;
}

/** Le e-mail degli avvisi «posta in uscita cambiata» messi dal database per questa versione (stesse regole degli altri avvisi). */
async function sendMailChangeNotices(db: Tx, tenantId: string, version: string): Promise<void> {
  const list = await db.select().from(notifications).where(and(eq(notifications.tenantId, tenantId), eq(notifications.dedupeKey, `mail-change:${version}`)));
  await deliverNotificationRows(db, list);
}

export async function removeMailSettings(db: Tx, p: Principal): Promise<{ removed: boolean }> {
  if (!(await tableReady(db))) throw conflict('MAIL_SETTINGS_NOT_INSTALLED', 'La posta dell’organizzazione non è installata su questo server: servono le migrazioni del database');
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'agh-mail-settings:' + p.tenantId}))`);
  const before = await loadRow(db, p.tenantId);
  if (!before?.enabled) return { removed: false };
  await assertActionRate(db, p.tenantId, ['mail.settings_set', 'mail.settings_removed'], MAX_SETTINGS_CHANGES_PER_HOUR, 60, 'Cambi della posta in uscita');
  // giro 35 (R34-1): niente collegamenti in coda per una posta che non c'è più. Giro 38: dal punto unico del database,
  // che li scarta tutti (qualunque canale) e li conta
  const w = await writeMailSettings(db, p, { enabled: false, host: null, port: null, security: null, username: null, from: null, replyTo: null, secret: { mode: 'none' } });
  const dropped = w?.dropped ?? 0;
  const who = p.name ?? 'una persona';
  await recordEvent(db, p, p.tenantId, {
    action: 'mail.settings_removed',
    entityType: 'tenant',
    entityId: p.tenantId,
    systemId: null,
    summary: `Posta in uscita dell’organizzazione tolta da ${who}`.slice(0, 1000),
    before: { host: before.host, port: before.port, security: before.security, username: before.username, from: before.from_address },
    after: { enabled: false, accessLinksDropped: dropped },
  });
  if (w) await sendMailChangeNotices(db, p.tenantId, w.version);
  return { removed: true };
}

/* ------------------------------------------------------------------ invio */

/** Indirizzo da usare per la connessione: tutti gli indirizzi del nome devono essere ammessi. */
export async function checkedAddress(host: string): Promise<string> {
  let addrs: { address: string; family: number }[];
  try {
    addrs = await Promise.race([resolver(host), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 5_000).unref?.())]);
  } catch {
    throw new SendError('EDNS', 'nome del server SMTP non risolto');
  }
  if (!addrs.length) throw new SendError('EDNS', 'nome del server SMTP non risolto');
  const privateOk = policy.privateHosts.includes(host);
  if (!privateOk && addrs.some((a) => !isPublicAddress(a?.address))) throw new SendError('EADDRNOTALLOWED', 'il server di posta ha un indirizzo interno non ammesso su questa installazione', true);
  return addrs[0].address;
}

/** Trasporto SMTP dell'organizzazione: indirizzo controllato, TLS obbligatorio con certificato verificato, tempi brevi. */
export class TenantSmtpTransport implements EmailTransport {
  readonly kind = 'tenant-smtp';
  private transporter: import('nodemailer').Transporter | null = null;
  constructor(private readonly r: TenantMailRoute) {}
  private async get() {
    if (this.transporter) return this.transporter;
    const address = await checkedAddress(this.r.host);
    const nodemailer = (await import('nodemailer')).default;
    this.transporter = nodemailer.createTransport({
      // connessione all'indirizzo controllato; il nome serve per SNI e per la verifica del certificato
      host: address,
      servername: this.r.host,
      port: this.r.port,
      secure: this.r.security === 'tls',
      requireTLS: this.r.security === 'starttls',
      ignoreTLS: false,
      auth: this.r.username ? { user: this.r.username, pass: this.r.password ?? '' } : undefined,
      tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2', servername: this.r.host },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      disableFileAccess: true,
      disableUrlAccess: true,
      logger: false,
      debug: false,
    });
    return this.transporter;
  }
  async send(m: OutMessage): Promise<void> {
    const t = await this.get();
    try {
      await t.sendMail({
        from: this.r.from,
        ...(this.r.replyTo ? { replyTo: this.r.replyTo } : {}),
        to: m.to,
        subject: m.subject,
        text: m.text,
        disableFileAccess: true,
        disableUrlAccess: true,
        headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All' },
      });
    } catch (e) {
      throw smtpError(e);
    }
  }
  close() {
    this.transporter?.close();
    this.transporter = null;
  }
}

/** Trasporto per la posta dell'organizzazione. Nei test mai lo SMTP vero verso l'esterno: solo il trasporto finto. */
export function tenantTransport(r: TenantMailRoute): EmailTransport | null {
  if (testFactory) return testFactory(r);
  if (nodeEnv === 'test') return null;
  return new TenantSmtpTransport(r);
}

/** Errore mostrabile: codice e frase fissa, al più 200 caratteri (mai testo del server remoto né credenziali). */
export function cleanSendError(e: unknown): { code: string; message: string } {
  if (e instanceof SendError) return { code: e.code, message: e.message.slice(0, 200) };
  return { code: 'ESEND', message: 'invio non riuscito' };
}

/**
 * Giro 35 (R34-5): esito della prova per CHI CHIAMA, ridotto a poche classi generiche. «Nome che non esiste», «indirizzo
 * interno non ammesso», «connessione rifiutata», «errore di rete» e «tempo scaduto» diventano tutti «server non
 * raggiungibile»: la risposta non dice più se un nome esiste o se porta alla rete interna. Il codice di dettaglio resta
 * solo nel log del server (`detail`), mai nella risposta, nel registro o nella vista.
 */
export const PUBLIC_TEST_ERRORS = {
  ECONNECTION: 'server di posta non raggiungibile',
  EAUTH: 'accesso rifiutato dal server di posta',
  ETLS: 'certificato non valido o connessione cifrata non riuscita',
  EENVELOPE: 'mittente o destinatario rifiutato dal server di posta',
  ESEND: 'invio di prova non riuscito',
} as const;
export function publicTestError(e: unknown): { code: keyof typeof PUBLIC_TEST_ERRORS; message: string } {
  const code = e instanceof SendError ? e.code : 'ESEND';
  const cls: keyof typeof PUBLIC_TEST_ERRORS =
    code === 'EAUTH' ? 'EAUTH'
    : code === 'ETLS' ? 'ETLS'
    : code === 'EENVELOPE' || code === 'EMESSAGE' ? 'EENVELOPE'
    : ['EDNS', 'EADDRNOTALLOWED', 'ECONNECTION', 'ESOCKET', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EPROTOCOL'].includes(code) ? 'ECONNECTION'
    : 'ESEND';
  return { code: cls, message: PUBLIC_TEST_ERRORS[cls] };
}

/**
 * Giro 37 (R35-3): gli stessi 5 esiti generici valgono anche per gli invii veri del giro d'invio (coda, `job_item_failures`,
 * `GET /jobs/failures`, vista «Sicurezza», registro `email.failed`). Solo `ESEND` dice «invio non riuscito» invece di
 * «invio di prova non riuscito». Il dettaglio (`cleanSendError`) va solo nel log del server.
 */
export function publicSendError(e: unknown): { code: keyof typeof PUBLIC_TEST_ERRORS; message: string } {
  const r = publicTestError(e);
  return r.code === 'ESEND' ? { code: 'ESEND', message: 'invio non riuscito' } : r;
}

/**
 * Giro 37 (R35-3): un messaggio d'errore dell'invio GIÀ salvato (`job_item_failures` scritte prima del giro 37, giro
 * `email.send`) si mostra con l'esito generico: «[EDNS] …» o «[EADDRNOTALLOWED] …» diventano «[ECONNECTION] server di
 * posta non raggiungibile». Gli altri giri restano come sono.
 */
export function publicJobMessage(job: string, message: string | null): string | null {
  if (message === null || job !== 'email.send') return message;
  const m = /^\[([A-Z_]{2,20})\]/.exec(message);
  const r = publicSendError(m ? new SendError(m[1], '') : new Error('x'));
  return `[${r.code}] ${r.message}`;
}

export type TestMailResult = { ok: true } | { ok: false; error: { code: string; message: string }; detail: { code: string; message: string } };

/** Prova: UN messaggio all'indirizzo di chi prova, mai a un indirizzo scelto. Rete FUORI dalle transazioni. */
export async function sendTestMail(r: TenantMailRoute, to: string): Promise<TestMailResult> {
  const t = tenantTransport(r);
  if (!t) return { ok: false, error: { code: 'ESEND', message: PUBLIC_TEST_ERRORS.ESEND }, detail: { code: 'ESEND', message: 'invio di prova non disponibile in questo ambiente' } };
  try {
    const m = checkMessage(
      { to, subject: 'Prova della posta in uscita di AI Governance Hub', text: 'Questo è un messaggio di prova chiesto dall’area amministrativa di AI Governance Hub.\n\nSe lo stai leggendo, la posta in uscita della tua organizzazione funziona. Non serve rispondere.' },
      r.from,
    );
    await Promise.race([t.send(m), new Promise<never>((_, rej) => setTimeout(() => rej(new SendError('ETIMEDOUT', 'tempo scaduto con il server SMTP')), 30_000).unref?.())]);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: publicTestError(e), detail: cleanSendError(e) };
  } finally {
    t.close?.();
  }
}

/** Registra l'esito della prova (transazione breve dopo l'invio). Giro 35: solo l'esito generico (`error`), mai `detail`. */
export async function recordMailTest(db: Tx, p: Principal, result: { ok: boolean; error?: { code: string; message: string } }): Promise<void> {
  await db.execute(sql`
    update tenant_mail_settings set last_test_at = now(), last_test_ok = ${result.ok}, last_test_error = ${result.ok ? null : `[${result.error!.code}] ${result.error!.message}`.slice(0, 200)}
    where tenant_id = ${p.tenantId} and enabled`);
  await recordEvent(db, p, p.tenantId, {
    action: 'mail.settings_tested',
    entityType: 'tenant',
    entityId: p.tenantId,
    systemId: null,
    summary: `Prova della posta in uscita da ${p.name ?? 'una persona'}: ${result.ok ? 'riuscita' : `non riuscita (${result.error!.message})`}`.slice(0, 1000),
    after: { ok: result.ok, errorCode: result.ok ? null : result.error!.code },
  });
}

export async function assertTestRate(db: Tx, tenantId: string): Promise<void> {
  await assertActionRate(db, tenantId, ['mail.settings_tested'], MAX_TESTS, TEST_WINDOW_MINUTES, 'Prove della posta');
}
