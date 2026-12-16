/**
 * «Configurazione» per chi ha installato l'applicativo (contratto 0.34.0, docs/contratto-api.md): la chiave
 * dell'assistente del Wizard (`/wizard/assistant/key`) e la posta in uscita (`/mail-settings`).
 *
 * Nessun segreto passa di qui oltre il corpo della richiesta: la vista non contiene mai la chiave né la password, e le
 * funzioni che le inviano NON si usano con `useMutation` (che terrebbe il valore nella cache delle azioni): chi le
 * chiama le tiene solo in uno stato locale e le svuota subito dopo.
 */
import { ApiError, apiRequest } from './client';
import { isObj } from './normalize';
import { t, tp } from '../i18n';

const str = (v: unknown) => (typeof v === 'string' ? v : null);
const strOr = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const person = (v: unknown) => (isObj(v) && typeof v.id === 'string' ? { id: v.id, name: strOr(v.name) } : null);

/* ---------- Chiave dell'assistente del Wizard ---------- */

export type KeySource = 'organization' | 'server' | 'none';
export interface AssistantKeyView {
  source: KeySource;
  organizationKey: boolean;
  organizationKeyUnreadable: boolean;
  serverKey: boolean;
  canStore: boolean;
  updatedAt: string | null;
  updatedBy: { id: string; name: string } | null;
  permissions: { canManage: boolean; canRemove: boolean };
}
export interface AssistantKeySaved extends AssistantKeyView {
  /** `unusual_prefix`: la chiave non inizia con `sk-ant-` (salvata, ma da ricontrollare). */
  warning: 'unusual_prefix' | null;
}

function sourceOf(v: unknown): KeySource {
  return v === 'organization' || v === 'server' ? v : 'none';
}
export function normalizeAssistantKey(r: unknown): AssistantKeyView {
  const o = isObj(r) ? r : {};
  const p = isObj(o.permissions) ? o.permissions : {};
  return {
    source: sourceOf(o.source),
    organizationKey: o.organizationKey === true,
    organizationKeyUnreadable: o.organizationKeyUnreadable === true,
    serverKey: o.serverKey === true,
    canStore: o.canStore === true,
    updatedAt: str(o.updatedAt),
    updatedBy: person(o.updatedBy),
    permissions: { canManage: p.canManage === true, canRemove: p.canRemove === true },
  };
}

export async function fetchAssistantKey(signal?: AbortSignal): Promise<AssistantKeyView> {
  return normalizeAssistantKey(await apiRequest<unknown>('/wizard/assistant/key', { signal }));
}
/** Il corpo è esattamente `{ apiKey }`. La chiave non si tiene da nessuna parte: chi chiama la svuota dopo. */
export async function saveAssistantKey(apiKey: string): Promise<AssistantKeySaved> {
  const r = await apiRequest<unknown>('/wizard/assistant/key', { method: 'PUT', recentAuth: true, body: { apiKey } });
  return { ...normalizeAssistantKey(r), warning: isObj(r) && r.warning === 'unusual_prefix' ? 'unusual_prefix' : null };
}
export async function removeAssistantKey(): Promise<AssistantKeyView & { removed: boolean }> {
  const r = await apiRequest<unknown>('/wizard/assistant/key', { method: 'DELETE', recentAuth: true });
  return { ...normalizeAssistantKey(r), removed: isObj(r) && r.removed === true };
}

/* ---------- Posta in uscita ---------- */

export type MailSecurity = 'starttls' | 'tls';
export interface MailSettingsView {
  enabled: boolean;
  source: KeySource;
  serverMail: boolean;
  host: string | null;
  port: number | null;
  security: MailSecurity | null;
  username: string | null;
  from: string | null;
  replyTo: string | null;
  passwordSet: boolean;
  passwordUnreadable: boolean;
  accessLinksByEmail: boolean;
  /** Da dove partono i collegamenti d'accesso (contratto 0.35.0). */
  accessLinksSource: 'server' | 'organization' | 'none';
  canStore: boolean;
  allowedPorts: number[];
  updatedAt: string | null;
  updatedBy: { id: string; name: string } | null;
  lastTest: { at: string; ok: boolean; error: string | null } | null;
  permissions: { canManage: boolean; canRemove: boolean; canTest: boolean };
}
export interface MailSettingsInput {
  host: string;
  port: number;
  security: MailSecurity;
  username?: string;
  /** Assente o "" = lascia quella che c'è; `null` = nessuna password. */
  password?: string | null;
  from: string;
  replyTo?: string;
}
export interface MailTestResult {
  ok: boolean;
  error: { code: string; message: string } | null;
  sentTo: string;
  settings: MailSettingsView;
}

export function normalizeMailSettings(r: unknown): MailSettingsView {
  const o = isObj(r) ? r : {};
  const p = isObj(o.permissions) ? o.permissions : {};
  const lt = isObj(o.lastTest) && typeof o.lastTest.at === 'string' ? { at: o.lastTest.at, ok: o.lastTest.ok === true, error: str(o.lastTest.error) } : null;
  const ports = Array.isArray(o.allowedPorts) ? o.allowedPorts.filter((x): x is number => typeof x === 'number') : [];
  return {
    enabled: o.enabled === true,
    source: sourceOf(o.source),
    serverMail: o.serverMail === true,
    host: str(o.host),
    port: typeof o.port === 'number' ? o.port : null,
    security: o.security === 'tls' ? 'tls' : o.security === 'starttls' ? 'starttls' : null,
    username: str(o.username),
    from: str(o.from),
    replyTo: str(o.replyTo),
    passwordSet: o.passwordSet === true,
    passwordUnreadable: o.passwordUnreadable === true,
    accessLinksByEmail: o.accessLinksByEmail === true,
    accessLinksSource: o.accessLinksSource === 'server' ? 'server' : o.accessLinksSource === 'organization' ? 'organization' : 'none',
    canStore: o.canStore === true,
    allowedPorts: ports.length ? ports : [25, 465, 587, 2525],
    updatedAt: str(o.updatedAt),
    updatedBy: person(o.updatedBy),
    lastTest: lt,
    permissions: { canManage: p.canManage === true, canRemove: p.canRemove === true, canTest: p.canTest === true },
  };
}

export async function fetchMailSettings(signal?: AbortSignal): Promise<MailSettingsView> {
  return normalizeMailSettings(await apiRequest<unknown>('/mail-settings', { signal }));
}
export async function saveMailSettings(input: MailSettingsInput): Promise<MailSettingsView> {
  return normalizeMailSettings(await apiRequest<unknown>('/mail-settings', { method: 'PUT', recentAuth: true, body: input }));
}
export async function removeMailSettings(): Promise<MailSettingsView & { removed: boolean }> {
  const r = await apiRequest<unknown>('/mail-settings', { method: 'DELETE', recentAuth: true });
  return { ...normalizeMailSettings(r), removed: isObj(r) && r.removed === true };
}
export async function testMailSettings(): Promise<MailTestResult> {
  const r = await apiRequest<unknown>('/mail-settings/test', { method: 'POST', recentAuth: true, body: {} });
  const o = isObj(r) ? r : {};
  return {
    ok: o.ok === true,
    error: isObj(o.error) ? { code: strOr(o.error.code), message: strOr(o.error.message) } : null,
    sentTo: strOr(o.sentTo),
    settings: normalizeMailSettings(o.settings),
  };
}

/* ---------- Messaggi di errore in parole semplici ---------- */

/** Come si dice «riprova più tardi» quando il server limita le richieste. */
function rateText(err: ApiError): string {
  const max = typeof err.details.max === 'number' ? err.details.max : null;
  const min = typeof err.details.windowMinutes === 'number' ? err.details.windowMinutes : null;
  if (max !== null && min !== null) {
    return t('Troppi tentativi ravvicinati: ne sono ammessi {max} ogni {when}. Riprova fra qualche minuto.', {
      max,
      when: min >= 60 && min % 60 === 0 ? tp('ora|{count} ore', min / 60) : tp('minuto|{count} minuti', min),
    });
  }
  return t('Troppi tentativi ravvicinati: riprova fra qualche minuto.');
}

/** Frasi comuni a tutte le impostazioni. Null se l'errore è un altro. */
function commonError(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 403 && err.details.reason === 'session_required') return t('In modalità dimostrativa non si può cambiare.');
  if (err.code === 'REAUTH_CANCELLED') return err.message;
  if (err.code === 'REAUTH_REQUIRED') return t('Per cambiare serve confermare la tua identità con la password: riprova e scrivila quando te la chiediamo.');
  if (err.status === 403) return t('Queste impostazioni le cambia solo chi amministra l’installazione.');
  if (err.status === 429) return rateText(err);
  return null;
}

const KEY_REASON: Record<string, string> = {
  shape: t('La chiave non ha la forma giusta: copiala di nuovo per intero, senza spazi né virgolette.'),
  empty: t('Incolla prima la chiave.'),
  whitespace: t('Nella chiave ci sono spazi o ritorni a capo: incollala di nuovo senza.'),
  too_long: t('La chiave è troppo lunga: controlla di aver copiato solo la chiave.'),
  characters: t('La chiave contiene caratteri che non vanno: copiala di nuovo dalla pagina del fornitore.'),
};
/** Mai il valore della chiave in un messaggio. */
export function assistantKeyError(err: unknown): string {
  const c = commonError(err);
  if (c) return c;
  if (err instanceof ApiError) {
    if (err.code === 'ASSISTANT_KEY_STORAGE_NOT_CONFIGURED') return t('Manca la chiave di cifratura sul server: chiedi a chi l’ha installato (guida di installazione, sezione 7).');
    if (err.code === 'WIZARD_ASSISTANT_NOT_INSTALLED') return t('L’assistente del Wizard non è installato su questo server: non c’è niente da accendere.');
    if (err.code === 'VALIDATION_ERROR') return KEY_REASON[String(err.details.reason)] ?? KEY_REASON.shape!;
  }
  return t('Non sono riuscito a salvare. Riprova; se succede ancora, avvisa chi ha installato l’applicativo.');
}

export type MailField = 'host' | 'port' | 'security' | 'username' | 'password' | 'from' | 'replyTo' | 'form';
const MAIL_REASON: Record<string, string> = {
  host_invalid: t('Scrivi il nome del server di posta (per esempio smtp.tuaazienda.it), non un indirizzo fatto di numeri.'),
  port_not_allowed: t('Questa porta non è ammessa: scegline una dell’elenco.'),
  security_invalid: t('Scegli come proteggere il collegamento.'),
  from_invalid: t('Scrivi un indirizzo e-mail semplice, per esempio governance@tuaazienda.it (senza nome e senza «<>»).'),
  reply_to_invalid: t('Scrivi un indirizzo e-mail semplice, oppure lascia vuoto.'),
  password_invalid: t('La password non è accettata: controlla di averla scritta per intero.'),
  username_invalid: t('Il nome utente non è accettato: controlla di averlo scritto per intero.'),
  username_required: t('Con una password serve anche il nome utente.'),
  shape: t('Qualcosa non torna in quello che hai scritto: controlla i campi e riprova.'),
};
/** Dice anche accanto a quale campo mostrare l'errore. */
export function mailSettingsError(err: unknown): { field: MailField; text: string } {
  const c = commonError(err);
  if (c) return { field: 'form', text: c };
  if (err instanceof ApiError) {
    if (err.code === 'MAIL_SETTINGS_STORAGE_NOT_CONFIGURED') return { field: 'form', text: t('Manca la chiave di cifratura sul server: chiedi a chi l’ha installato (guida di installazione, sezione 7).') };
    if (err.code === 'MAIL_SETTINGS_NOT_INSTALLED') return { field: 'form', text: t('Questo server non ha la parte che conserva la posta dell’organizzazione: chiedi a chi l’ha installato.') };
    if (err.code === 'MAIL_PASSWORD_REQUIRED') return { field: 'password', text: t('Hai cambiato server, porta o utente: scrivi di nuovo la password.') };
    if (err.code === 'VALIDATION_ERROR') {
      const f = String(err.details.field);
      const field: MailField = (['host', 'port', 'security', 'username', 'password', 'from', 'replyTo'] as string[]).includes(f) ? (f as MailField) : 'form';
      return { field, text: MAIL_REASON[String(err.details.reason)] ?? MAIL_REASON.shape! };
    }
  }
  return { field: 'form', text: t('Non sono riuscito a salvare. Riprova; se succede ancora, avvisa chi ha installato l’applicativo.') };
}

export function mailTestError(err: unknown): string {
  const c = commonError(err);
  if (c) return c;
  if (err instanceof ApiError) {
    if (err.code === 'MAIL_NOT_CONFIGURED') return t('Prima salva le impostazioni della posta: la prova usa quelle salvate.');
    if (err.code === 'MAIL_TEST_NO_ADDRESS') return t('Il tuo accesso non ha un indirizzo e-mail a cui mandare la prova.');
  }
  return t('Non sono riuscito a fare la prova. Riprova fra poco.');
}

/** Che cosa è andato storto in una prova della posta, in parole semplici (il codice breve lo manda il server). */
export function mailFailureText(code: string | null): string {
  switch (code) {
    case 'EAUTH': return t('il server non ha accettato il nome utente o la password');
    case 'ECONNECTION': return t('non sono riuscito a collegarmi al server di posta');
    case 'ETLS': return t('il collegamento protetto non è riuscito: controlla la porta e il tipo di protezione');
    case 'EENVELOPE': return t('il server non ha accettato l’indirizzo del mittente o del destinatario');
    default: return t('la prova non è riuscita');
  }
}
