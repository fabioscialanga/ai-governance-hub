import type { ApiErrorBody } from './types';
import { locale, t } from '../i18n';
import { outsideQuotes } from '../lib/glossary';
import { noDeciderText, reopenLimitText, repeatLimitText } from '../lib/pendingReduction';

export const API_BASE = '/api/v1';

let currentDemoUser: string | null = null;

/** Imposta l'utente demo inviato nell'header X-Demo-User. */
export function setDemoUser(userId: string | null) {
  currentDemoUser = userId;
}

export function getDemoUser() {
  return currentDemoUser;
}

/*
 * Accesso vero (contratto auth-0.1.0). La sessione sta in un cookie httpOnly gestito dal server: il frontend
 * non vede né salva token. Tiene in memoria (mai in localStorage/sessionStorage) solo il token anti-CSRF
 * ricevuto da GET /auth/session, da rimandare nell'header X-CSRF-Token sulle richieste che modificano.
 */
let csrfToken: string | null = null;
let onUnauthenticated: (() => void) | null = null;
let lastActivityAt = Date.now();

export function setCsrfToken(token: string | null) {
  csrfToken = token;
}

/** C'è una sessione vera in uso (il token anti-CSRF è in memoria). */
export function getCsrfToken() {
  return csrfToken;
}

/** Chiamata quando una richiesta riceve 401 UNAUTHENTICATED (solo con l'accesso vero attivo). */
export function setUnauthenticatedHandler(fn: (() => void) | null) {
  onUnauthenticated = fn;
}

/**
 * Chiamata (solo con la sessione vera) quando il server risponde 403 `CSRF_INVALID` (token cambiato con la rotazione
 * della sessione, per esempio in un'altra scheda) o 403 `PASSWORD_CHANGE_REQUIRED`: chi la riceve rilegge la sessione.
 */
let onSessionStale: ((code: 'CSRF_INVALID' | 'PASSWORD_CHANGE_REQUIRED') => void) | null = null;
export function setSessionStaleHandler(fn: typeof onSessionStale) {
  onSessionStale = fn;
}

/*
 * Conferma dell'identità (auth-0.1.3). Le azioni forti (inviti, disattivazioni, azzeramento del secondo fattore,
 * «esci da tutti i dispositivi») richiedono un'autenticazione recente: altrimenti il server risponde
 * 403 `REAUTH_REQUIRED`. Chi registra il gestore (il contesto di sessione) apre la finestra «Conferma la tua identità»
 * e risolve `true` dopo `POST /auth/reauthenticate` riuscito, `false` se l'utente annulla: con `true` la richiesta
 * originale riparte da sola, una volta sola. Più richieste insieme condividono la stessa finestra.
 */
let onReauthRequired: (() => Promise<boolean>) | null = null;
let reauthInFlight: Promise<boolean> | null = null;
/** Fino a quando (ms, orologio locale) le azioni forti passano senza conferma; null = non si sa (server di prima). */
let recentAuthUntil: number | null = null;

export function setReauthHandler(fn: (() => Promise<boolean>) | null) {
  onReauthRequired = fn;
}

/** `recentAuthUntil` della sessione o di `POST /auth/reauthenticate` (ISO), oppure null. */
export function setRecentAuthUntil(iso: string | null) {
  const t = iso ? Date.parse(iso) : NaN;
  recentAuthUntil = Number.isFinite(t) ? t : null;
}

export function getRecentAuthUntil() {
  return recentAuthUntil;
}

/** Codice dell'errore quando l'utente annulla la conferma dell'identità: l'azione non è partita. */
export const REAUTH_CANCELLED = 'REAUTH_CANCELLED';

/** Apre (o riusa) la finestra di conferma dell'identità. `false` se non c'è chi la mostra o se l'utente annulla. */
export function confirmIdentity(): Promise<boolean> {
  if (!onReauthRequired) return Promise.resolve(false);
  if (!reauthInFlight) {
    reauthInFlight = onReauthRequired()
      .catch(() => false)
      .finally(() => {
        reauthInFlight = null;
      });
  }
  return reauthInFlight;
}

function reauthCancelled() {
  return new ApiError(403, REAUTH_CANCELLED, t('Azione annullata: senza la conferma della tua identità non è partito nulla.'));
}

/** Ultima richiesta riuscita fatta per conto dell'utente (le richieste di sfondo non contano). */
export function getLastActivity() {
  return lastActivityAt;
}
export function markActivity(at = Date.now()) {
  lastActivityAt = at;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Intestazioni comuni: utente demo (solo in modalità dimostrativa) e anti-CSRF (solo con la sessione vera).
 * Mai le due identità insieme: con la sessione vera (token anti-CSRF in memoria) l'utente demo non parte, e le
 * chiamate dell'accesso (/auth/*) non lo portano mai (con la modalità dimostrativa spenta il server le rifiuterebbe).
 */
function commonHeaders(method: string, background = false, path = ''): Record<string, string> {
  const headers: Record<string, string> = {};
  if (currentDemoUser && !csrfToken && !path.startsWith('/auth/')) headers['X-Demo-User'] = currentDemoUser;
  if (csrfToken && !SAFE_METHODS.has(method)) headers['X-CSRF-Token'] = csrfToken;
  // Le richieste automatiche (es. il controllo periodico delle notifiche) non allungano la sessione.
  if (background) headers['X-Activity'] = 'background';
  return headers;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function isErrorBody(value: unknown): value is ApiErrorBody {
  return (
    typeof value === 'object' &&
    value !== null &&
    'error' in value &&
    typeof (value as ApiErrorBody).error === 'object' &&
    (value as ApiErrorBody).error !== null
  );
}

const FALLBACK_MESSAGES: Record<number, string> = {
  400: t('La richiesta non è valida.'),
  401: t('Sessione non valida: seleziona un utente demo.'),
  403: t('Non hai i permessi per questa operazione.'),
  404: t('Elemento non trovato.'),
  409: t("L'operazione è in conflitto con lo stato attuale."),
  422: t('Alcuni dati non sono validi.'),
  500: t('Errore del server. Riprova tra poco.'),
};

interface RequestOptions {
  method?: string;
  body?: unknown;
  query?: Record<string, string | number | undefined | null>;
  signal?: AbortSignal;
  /** Richiesta automatica, non fatta dall'utente: non conta come attività per la scadenza della sessione. */
  background?: boolean;
  /**
   * Azione forte che richiede un'autenticazione recente (auth-0.1.3). Se `recentAuthUntil` è già passato si chiede
   * la conferma dell'identità prima di inviare (niente 403 inutile); in ogni caso un 403 `REAUTH_REQUIRED` la chiede.
   */
  recentAuth?: boolean;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  return (await apiRequestPage<T>(path, options)).data;
}

/** Pagina di un elenco (0.6.1): il corpo è un array, il totale e il cursore stanno nelle intestazioni. */
export interface Page<T> {
  data: T;
  total: number | null;
  nextCursor: string | null;
}

export async function apiRequestPage<T>(path: string, options: RequestOptions = {}): Promise<Page<T>> {
  // Con la sessione vera e la conferma già scaduta si chiede prima, invece di aspettare il 403.
  if (options.recentAuth && csrfToken && onReauthRequired && recentAuthUntil !== null && Date.now() >= recentAuthUntil - 2000) {
    if (!(await confirmIdentity())) throw reauthCancelled();
  }
  try {
    return await sendRequest<T>(path, options);
  } catch (err) {
    // 403 REAUTH_REQUIRED (qualunque chiamata, anche non segnata): conferma dell'identità, poi la stessa richiesta
    // riparte una volta sola. Se l'utente annulla, l'azione non parte e lo si dice.
    if (!(err instanceof ApiError) || err.status !== 403 || err.code !== 'REAUTH_REQUIRED' || !csrfToken || !onReauthRequired) throw err;
    recentAuthUntil = 0;
    if (!(await confirmIdentity())) throw reauthCancelled();
    return sendRequest<T>(path, options);
  }
}

async function sendRequest<T>(path: string, options: RequestOptions): Promise<Page<T>> {
  const { method = 'GET', body, query, signal, background = false } = options;
  const params = new URLSearchParams();
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
    }
  }
  const qs = params.toString();
  const url = `${API_BASE}${path}${qs ? `?${qs}` : ''}`;

  const headers: Record<string, string> = { Accept: 'application/json', ...commonHeaders(method, background, path) };

  let payload: BodyInit | undefined;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let response: Response;
  try {
    // Il cookie di sessione viaggia solo verso la stessa origine (le API stanno sotto /api del sito).
    response = await fetch(url, { method, headers, body: payload, signal, credentials: 'same-origin' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', t('Non riesco a raggiungere la piattaforma: controlla la connessione e riprova tra poco.'));
  }

  const total = response.headers.get('X-Total-Count');
  const page = { total: total !== null && total !== '' && !Number.isNaN(Number(total)) ? Number(total) : null, nextCursor: response.headers.get('X-Next-Cursor') || null };
  if (response.ok && !background) markActivity();
  if (response.status === 204) return { data: undefined as T, ...page };

  const text = await response.text();
  let data: unknown = undefined;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }
  }

  if (!response.ok) {
    // Sessione scaduta o chiusa altrove: con l'accesso vero attivo si torna alla pagina di accesso.
    // Le chiamate /auth/* gestiscono da sé il proprio 401 (es. GET /auth/session senza sessione).
    if (response.status === 401 && onUnauthenticated && !path.startsWith('/auth/') && (!isErrorBody(data) || data.error.code === 'UNAUTHENTICATED')) {
      onUnauthenticated();
    }
    // Token anti-CSRF superato (sessione ruotata) o password provvisoria ancora da cambiare: si rilegge la sessione.
    if (response.status === 403 && csrfToken && onSessionStale && isErrorBody(data) && (data.error.code === 'CSRF_INVALID' || data.error.code === 'PASSWORD_CHANGE_REQUIRED')) {
      onSessionStale(data.error.code);
    }
    if (isErrorBody(data)) {
      const details = { ...(data.error.details ?? {}) };
      // 429 senza `retryAfterSeconds` nel corpo (es. RATE_LIMITED del limite globale): vale l'header Retry-After.
      const ra = Number(response.headers.get('Retry-After'));
      if ((response.status === 429 || response.status === 503) && typeof details.retryAfterSeconds !== 'number' && Number.isFinite(ra) && ra > 0) details.retryAfterSeconds = ra;
      throw new ApiError(response.status, data.error.code, data.error.message || FALLBACK_MESSAGES[response.status] || t('Errore imprevisto.'), details);
    }
    const raHeader = Number(response.headers.get('Retry-After'));
    throw new ApiError(
      response.status,
      `HTTP_${response.status}`,
      FALLBACK_MESSAGES[response.status] ?? (response.status === 502 || response.status === 504
        ? t('Il backend non risponde. Verifica che sia avviato sulla porta 3000.')
        : t('Errore imprevisto.')),
      // 429 senza corpo (per esempio da un proxy): l'attesa la dice l'header Retry-After
      response.status === 429 && Number.isFinite(raHeader) && raHeader > 0 ? { retryAfterSeconds: raHeader } : {},
    );
  }

  if (data === undefined && text) {
    throw new ApiError(response.status, 'INVALID_RESPONSE', t('Risposta del server non leggibile.'));
  }
  return { data: data as T, ...page };
}

/**
 * Scarica il file di un'evidenza: serve l'header X-Demo-User, quindi un semplice link non basta.
 * Si legge il corpo come blob e si avvia il download dal browser.
 */
export async function downloadEvidenceFile(id: string, fallbackName: string): Promise<void> {
  return downloadFile(`/evidence/${encodeURIComponent(id)}/file`, fallbackName);
}

/** Scarica un file dell'API (con l'header dell'utente demo) e ne avvia il salvataggio. */
export async function downloadFile(path: string, fallbackName: string): Promise<void> {
  const headers = commonHeaders('GET', false, path);
  const res = await fetch(`${API_BASE}${path}`, { headers, credentials: 'same-origin' });
  if (res.ok) markActivity();
  if (res.status === 401 && onUnauthenticated) onUnauthenticated();
  if (!res.ok) {
    let msg = FALLBACK_MESSAGES[res.status] ?? t('Download non riuscito.');
    try {
      const body = await res.json();
      if (isErrorBody(body)) msg = body.error.message;
    } catch {
      /* corpo non JSON */
    }
    throw new ApiError(res.status, `HTTP_${res.status}`, msg);
  }
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const name = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1] ?? /filename="?([^";]+)"?/i.exec(disposition)?.[1];
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name ? decodeURIComponent(name) : fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Testi in parole semplici per i codici d'errore del contratto (dove il messaggio del server è tecnico). */
const FRIENDLY: Record<string, string> = {
  // 0.10.1: il ruolo di chi decide è cambiato mentre la richiesta era in corso (la decisione non si è registrata)
  ROLE_CHANGED: t('Il tuo ruolo è cambiato mentre decidevi: la decisione non è stata registrata. Ricarica la pagina e guarda se tocca ancora a te.'),
  // auth-0.1.10: nomine in due persone
  ROLE_PROPOSAL_PENDING: t('C’è già una proposta in attesa per questa persona: prima va confermata, respinta o ritirata (la trovi in «Proposte da confermare»).'),
  ROLE_PROPOSAL_DECIDED: t('Questa proposta è già stata decisa da un’altra persona: l’elenco si aggiorna da solo.'),
  ROLE_PROPOSAL_STALE: t('Il ruolo della persona è cambiato dopo la proposta: questa non vale più. Se serve, va fatta una proposta nuova.'),
  LAST_ADMIN: t('È l’unico amministratore degli accessi: prima dai l’amministrazione a un’altra persona, poi toglila a questa.'),
  ADMIN_UNCHANGED: t('Non c’è niente da cambiare: l’amministrazione degli accessi è già com’è richiesta.'),
  NO_ACCOUNT: t('Questa persona non ha ancora un accesso: invitala prima di darle l’amministrazione degli accessi.'),
  // 0.10.0: sollecito
  TASK_NOT_NUDGEABLE: t('Questa attività non si può sollecitare: è già chiusa oppure non è ancora assegnata a nessuno.'),
  NUDGE_PERSON_LIMIT: t('Hai già sollecitato questa persona 3 volte nelle ultime 24 ore: per oggi basta così. Se è urgente, parlale direttamente.'),
  NUDGE_DAILY_CAP: t('Hai già inviato 10 solleciti nelle ultime 24 ore: è il massimo. Potrai sollecitare di nuovo domani.'),
  TASK_CLOSED: t('Questa attività è già chiusa: non serve più decidere. Qui sotto trovi com’è finita.'),
  WIZARD_REEXAM_REQUIRED: t('L’inquadramento di questo impiego viene da un esame del Wizard: per abbassarlo o togliere obblighi serve un nuovo esame. Usa «Aggiorna con il Wizard» nella scheda dell’impiego.'),
  WIZARD_NOTE_TOO_GENERIC: t('La nota di lettura è troppo generica per questo esame: rispondi alle domande guida oppure cita una frase del racconto.'),
  WIZARD_REVIEW_OPEN: t('C’è un esame del Wizard aperto su questo impiego: categoria, ruolo e risposte si decidono nell’esame. Si potranno cambiare dopo che Compliance lo ha chiuso.'),
  DECLARATION_PENDING: t('Su questo impiego c’è già una dichiarazione in attesa di conferma: va decisa prima di mandare la proposta del Wizard.'),
  WIZARD_CARD_LOCKED: t('Compliance ha chiesto di rivedere una sola scheda: le altre risposte restano come sono finché non rimandi la proposta.'),
  WIZARD_SESSION_LIMIT: t('Hai già 20 sessioni del Wizard aperte: chiudine una che non ti serve più prima di aprirne un’altra.'),
  WIZARD_PROHIBITED_PENDING: t('Su questo impiego c’è una decisione aperta per un possibile uso vietato: finché non decide Compliance non si apre un’altra sessione.'),
  WIZARD_SESSION_CLOSED: t('Questa sessione del Wizard è già stata mandata a Compliance o chiusa: non si modifica più.'),
  WIZARD_STOPPED: t('Le schede del Wizard sono ferme: le risposte indicano un possibile uso vietato e ora decide Compliance.'),
  WIZARD_NOT_IN_REVIEW: t('La proposta del Wizard non è in esame in questo momento.'),
  WIZARD_NO_STORY: t('Manca il racconto del progetto.'),
  WIZARD_BANK_RETIRED: t('Le domande di questa sessione appartengono a una versione non più in uso: apri una nuova sessione del Wizard.'),
  REPLACEMENT_NOT_PENDING: t('La sostituzione non è più in attesa: qualcuno l’ha già decisa o ritirata.'),
  CARD_NOT_DUE: t('Le domande sono cambiate nel frattempo: ricarica la pagina.'),
  DECLARATION_STALE:
    t('Nel frattempo i dati dell’impiego sono cambiati, quindi questa dichiarazione non si può più confermare così com’è: chi l’ha fatta deve ripeterla sui dati aggiornati.'),
  DECLARATION_NOT_PENDING: t('Questa dichiarazione non è più in attesa: è stata ritirata o qualcuno l’ha già decisa.'),
  MODULE_CHANGE_NOT_PENDING: t('Questa richiesta sul presidio non è più in attesa: è stata ritirata o qualcuno l’ha già decisa.'),
  CONFLICT:
    t('L’operazione si è scontrata con un’altra modifica fatta nello stesso momento (o con dati già registrati): attendi qualche secondo, ricarica la pagina e riprova.'),
  APPLICATION_EXISTS: t('Esiste già un applicativo con questo nome: sceglilo dall’elenco.'),
  URI_TOO_LONG: t('La richiesta è troppo lunga: accorcia la ricerca o togli qualche filtro.'),
  HEADERS_TOO_LARGE: t('La richiesta è troppo grande per essere letta: ricarica la pagina e riprova.'),
  UNSUPPORTED_FILE_TYPE:
    t('Il file non è stato accettato. Vanno bene PDF, immagini PNG o JPEG, testo semplice o CSV, e documenti Word/Excel normali. I file con macro (per esempio .docm o .xlsm), danneggiati o con codice al loro interno vengono rifiutati: salva di nuovo il documento come Word/Excel standard oppure esportalo in PDF.'),
  UNSUPPORTED_MEDIA_TYPE: t('Il file non è stato inviato nel modo previsto: riprova dal pulsante di caricamento.'),
  FILE_TOO_LARGE: t('Il file supera 25 MB: comprimilo o dividilo in più parti.'),
  PAYLOAD_TOO_LARGE: t('Il contenuto inviato è troppo grande.'),
  RATE_LIMITED: t('Troppe richieste in poco tempo: attendi un momento e riprova.'),
  // MVP 2 · incidenti e azioni
  INCIDENT_STATE_CHANGED: t('Nel frattempo l’incidente è andato avanti (qualcun altro ha già fatto questo passo): ricarica la pagina.'),
  ART26_5_SUSPENSION_REQUIRED: t('Con un rischio anche nell’uso conforme l’unica misura ammessa è sospendere l’uso e informare il fornitore (art. 26(5) AI Act).'),
  PRESERVATION_REQUIRED: t('Prima di modificare il sistema vanno conservati log e configurazione: conferma di averlo fatto.'),
  RCA_NOT_VALIDATED: t('La misura si può revocare solo dopo che l’analisi delle cause è stata validata (oppure con un’accettazione del rischio del CAIO).'),
  RCA_LOCKED: t('L’analisi è già stata inviata: si potrà modificare solo se chi la valida la rimanda indietro.'),
  RCA_INCOMPLETE: t('L’analisi non è completa: mancano alcune parti indicate qui sotto.'),
  PROOF_REQUIRED: t('Prima di dichiarare eseguita l’azione allega almeno una prova (un documento che mostri che è fatta).'),
  OBSERVATION_PERIOD_RUNNING: t('Il periodo di osservazione non è finito: prima non si può dire se l’azione ha funzionato.'),
  POSTPONEMENT_LIMIT_REACHED: t('L’azione è già stata rinviata due volte: ora decide il CAIO con un riesame (riformularla, darle risorse o ritirarla).'),
  LEGAL_BREACH_NOT_ACCEPTABLE: t('Questa azione rimedia a un obbligo di legge non rispettato: il rischio non si può accettare, l’azione va fatta.'),
  CLOSURE_CRITERION_LOCKED: t('Il criterio di chiusura e la scadenza originale non si modificano: per spostare la scadenza chiedi un rinvio.'),
  ORIGIN_CLOSED: t('L’incidente è già chiuso: non si aggiungono azioni.'),
  MODULE_INACTIVE: t('Il presidio di questa funzione non è attivo per la tua organizzazione: chiedi al CAIO di attivarlo.'),
  COMPLETE_FROM_OBJECT: t('Questa attività si chiude da sola quando fai il passo nella pagina dell’incidente o dell’azione: aprila dal pulsante qui sopra.'),
  DECISION_REQUIRED: t('Questa attività è una decisione: scegli una delle decisioni previste.'),
  CONTAINMENT_STATE_CHANGED: t('Nel frattempo la misura è già stata confermata o revocata: ricarica la pagina.'),
  ACTION_STATE_CHANGED: t('Nel frattempo l’azione è cambiata (per esempio c’è già un rinvio in attesa): ricarica la pagina.'),
  OBLIGATION_STATE_CHANGED: t('Questa comunicazione non si può più valutare così: è esclusa, non in vigore o già in attesa di un’approvazione.'),
  // MVP 2 · fornitori (contratto 0.9.0, AF.10)
  VENDOR_NAME_TAKEN: t('Esiste già un fornitore con questo nome: cercalo nell’elenco.'),
  LINK_EXISTS: t('Questo fornitore è già collegato a questo impiego con lo stesso ruolo.'),
  USE_NOT_ALLOWED: t('La verifica di questo fornitore lo ammette solo per alcuni usi: non si può collegare a un impiego ad alto rischio o che incide sulle persone.'),
  ASSESSMENT_IN_PROGRESS: t('C’è già una verifica aperta per questo fornitore e questo impiego: continua quella.'),
  ASSESSMENT_NOT_EDITABLE: t('La verifica è già passata ai pareri o alla decisione: le risposte non si modificano più.'),
  LEGAL_FINDING: t('Un documento dovuto per legge manca: la dimensione «documenti» resta inadeguata finché il fornitore non lo consegna.'),
  CRITERIA_FROZEN: t('I criteri della prova sono già bloccati: non si cambiano dopo, così la prova non si adatta ai risultati.'),
  CRITERIA_NOT_FROZEN: t('Prima blocca i criteri della prova, poi carica i risultati.'),
  OPINION_NOT_OPEN: t('In questo momento non si raccolgono pareri: la verifica non è al passo «Pareri».'),
  DPA_MISSING: t('Questo contratto non ha ancora un accordo sul trattamento dei dati registrato.'),
  MEASUREMENT_EXISTS: t('Per questo periodo c’è già una misura: le misure registrate non si riscrivono.'),
  NOT_A_BREACH: t('Questa misura rispetta la soglia: non c’è nulla da contestare.'),
  DISPUTE_EXISTS: t('Per questa misura esiste già una contestazione: aprila dalla pagina del fornitore.'),
  NO_CONTEST_DEADLINE: t('Il livello di servizio non indica un termine per contestare: completalo prima di aprire la contestazione.'),
  DISPUTE_ALREADY_SENT: t('La contestazione è già stata inviata: il testo non si modifica più.'),
  DISPUTE_NOT_SENT: t('Prima registra l’invio della contestazione al fornitore.'),
  DISPUTE_CLOSED: t('La contestazione è chiusa.'),
  REPLY_EXISTS: t('La risposta del fornitore è già registrata.'),
  PENALTY_WAIVER_PENDING: t('La rinuncia alla penale aspetta la decisione del CAIO.'),
  PENALTY_DECIDED: t('La penale è già stata decisa.'),
  // 0.9.1
  PENALTY_PROVIDED: t('La contestazione chiede la penale: si applica, oppure si propone la rinuncia al CAIO.'),
  RENEWAL_DOSSIER_FROZEN: t('Il fascicolo del rinnovo è chiuso: si riapre solo con «Rimanda al fascicolo».'),
  OWN_TEST_RESULTS_RECORDED: t('I risultati della prova sono già registrati: una nuova prova solo dopo «Rimanda alla raccolta».'),
  PLAN_EXISTS: t('Per questa contestazione c’è già un piano di rientro.'),
  PLAN_CLOSED: t('Il piano di rientro è chiuso.'),
  PLAN_TERMS_LOCKED: t('Termine finale, proroghe ammesse e livello di escalation sono fissati all’apertura del piano e non si cambiano.'),
  EXTENSIONS_EXHAUSTED: t('Le proroghe ammesse sono finite: la decisione passa al livello fissato all’apertura del piano (l’escalation è già stata registrata).'),
  ALREADY_PROMOTED: t('Questo problema è già diventato un incidente.'),
  EXCLUSION_NOT_IN_CONTRACT: t('Le esclusioni indicate non sono nel contratto (o sono più ampie): si possono applicare solo quelle concordate.'),
  NON_WAIVABLE_NOT_NAMED: t('Per rinnovare a condizioni senza un requisito non cedibile, nomina nelle condizioni ogni requisito che manca.'),
  WORKFLOW_STATE_CHANGED: t('Nel frattempo il percorso è andato avanti: ricarica la pagina.'),
  // Accesso vero (auth-0.1.1)
  CSRF_INVALID: t('La richiesta non è stata accettata per sicurezza: la sessione è stata rinnovata nel frattempo (per esempio in un’altra scheda). Riprova; se succede ancora, ricarica la pagina.'),
  PASSWORD_CHANGE_REQUIRED: t('Prima di continuare scegli una nuova password.'),
  EMAIL_IN_USE: t('Questo indirizzo e-mail è già usato da un altro account di accesso: due persone non possono entrare con la stessa e-mail. Correggi l’indirizzo della persona prima di invitarla.'),
  MFA_NOT_ENABLED: t('Il secondo fattore non è attivo: non c’è niente da disattivare.'),
  // auth-0.1.3
  REAUTH_REQUIRED: t('Per questa azione serve confermare la tua identità con la password: riprova e scrivila quando te la chiediamo.'),
  CANNOT_INVITE_SELF: t('Non puoi generare un collegamento per il tuo stesso account: la tua password la cambi da «Il mio accesso», con quella attuale.'),
  CANNOT_RESET_SELF: t('Non puoi azzerare il tuo secondo fattore da qui: toglilo da «Il mio accesso» (con password e codice) oppure chiedi a un altro amministratore.'),
  CANNOT_DISABLE_SELF: t('Non puoi disattivare o riattivare il tuo stesso account: chiedi a un altro amministratore.'),
  // auth-0.1.20
  CANNOT_ENABLE_SELF: t('Non puoi riattivare il tuo stesso account: chiedi a un altro amministratore.'),
  ACCESS_ADMIN_ONLY: t('Questa pagina è di chi ha un ruolo di governo: come amministratore degli accessi gestisci persone, nomine e credenziali.'),
  ROLE_PROPOSER_DISABLE_PENDING: t('Non si può confermare adesso: per chi ha fatto questa proposta c’è una richiesta di disattivazione in attesa. Decidi prima quella: se è annullata o respinta la proposta torna confermabile, se è confermata decade.'),
  ROLE_PROPOSER_GONE: t('Chi aveva fatto questa proposta non è più attivo: la proposta è decaduta. Se serve ancora, va rifatta.'),
  ACCESS_MODE_PROPOSAL_PENDING: t('C’è già una proposta di spegnimento in attesa: confermala, respingila o annullala prima.'),
  ACCESS_MODE_PROPOSAL_EXPIRED: t('La proposta è scaduta: nessuno l’ha decisa in 14 giorni. Se serve ancora, puoi farne una nuova.'),
  ACCESS_MODE_PROPOSAL_DECIDED: t('La proposta è già stata decisa o è scaduta: ricarica la pagina.'),
  EMAIL_NOT_CONFIRMABLE: t('Da questo accesso l’indirizzo non si può confermare: le tue credenziali le conosceva anche un’altra persona. Si conferma dopo un collegamento consegnato a te di persona.'),
};

/**
 * audit-0.5.0 / sorv-0.3.1 (T-192): chi verifica non riceve incarichi operativi. Valgono su ogni rotta che sceglie una
 * persona (revisori, titolare della sospensione, responsabili di impiego, azione, incidente, obbligo, fornitore).
 * Restituisce la frase da mostrare accanto al campo, con che cosa fare invece; null se l'errore è un altro.
 */
export function assignmentErrorText(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const d = err.details;
  if (err.code === 'AUDITOR_NOT_ASSIGNABLE') {
    return d.field === 'verifierId'
      ? t('Questa persona è un auditor: verifica solo le azioni nate dai rilievi di una verifica indipendente, non quelle operative. Scegli come verificatore il CAIO, Compliance o Security.')
      : t('Questa persona è un auditor: chi verifica non riceve incarichi operativi, così resta indipendente. Scegli un’altra persona.');
  }
  if (err.code === 'AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE') {
    // audit-0.6.0 (T-198): chi l'ha messa in squadra, quando, e come si scioglie il blocco
    const m = d.membership && typeof d.membership === 'object' ? (d.membership as Record<string, unknown>) : null;
    const by = m && typeof m.addedByName === 'string' ? m.addedByName : null;
    const when = m && typeof m.addedAt === 'string' ? t(' il {date}', { date: new Date(m.addedAt).toLocaleDateString(locale()) }) : '';
    const invited = m?.acceptance === 'pending';
    const how = typeof d.howToResolve === 'string' && d.howToResolve.trim() ? ` ${d.howToResolve.trim()}` : ` ${t('Oppure aspetta che la verifica sia chiusa.')}`;
    if (d.planned === true) return t('Questa persona è indicata per condurre una verifica pianificata su questo impiego: chi verifica non riceve incarichi su ciò che verifica. Scegli un’altra persona.');
    if (d.lead === true) return `${t('Questa persona conduce una verifica ancora aperta su questo impiego: chi verifica non riceve incarichi su ciò che verifica. Scegli un’altra persona.')}${how}`;
    const who = by
      ? invited
        ? t('è stata invitata da {by}{when} nella squadra di una verifica', { by, when })
        : t('è stata messa da {by}{when} nella squadra di una verifica', { by, when })
      : t('fa parte della squadra di una verifica');
    return `${t('Questa persona {who} ancora aperta su questo impiego: finché la verifica è aperta non riceve incarichi su ciò che verifica. Scegli un’altra persona.', { who })}${how}`;
  }
  // regole nuove (audit-0.8.0/0.9.0, contratto 0.9.5): perché tu no e chi lo fa oggi; le altre le spiegano i testi del presidio
  if (err.code === 'SEGREGATION_OF_DUTIES' && (NEW_SOD.has(String(d.rule ?? '')) || typeof d.partyReason === 'string')) return segregationText(err);
  if (err.code === 'SELF_DECLARATION_LIMIT') {
    const n = typeof d.limit === 'number' ? d.limit : 30;
    return t('Hai già {n} coinvolgimenti dichiarati da te ancora attivi, il massimo: per registrarne altri chiedi al CAIO o a Compliance di proporli.', { n });
  }
  return null;
}
const NEW_SOD = new Set(['SoD-VER-1', 'SoD-VER-2', 'SoD-VER-3', 'SoD-RED-1', 'SoD-RED-2', 'SoD-RED-3', 'SoD-AUD-10']);

/** Toglie dai testi del server sigle di regole e codici interni (SoD-…, AZ-2026-…): a schermo restano parole normali. */
export function plainServerText(s: string): string {
  // solo fuori dalle citazioni («…», "…"): dentro ci sono testi delle persone, che restano identici
  return outsideQuotes(s, plainServerTextIn).replace(/\s{2,}/g, ' ').trim();
}
function plainServerTextIn(s: string): string {
  return s
    .replace(/\s*\(?\b(?:SoD|SOD)-[A-Z]+-\d+\b\)?/g, '')
    // «(punto decisionale DP-011-01)»: l'inciso con il solo codice non dice niente, si toglie
    .replace(/\s*\([^()]*\b[A-Z]{2,5}-\d{3,4}(?:-\d+)+\b[^()]*\)/g, '')
    .replace(/\b[A-Z]{2,5}-\d{4}-\d{2,}\b/g, 'questa voce') // i18n-ok: ritocca il testo del server, che resta italiano
    .replace(/\b[A-Z]{2,5}-\d{3}(?:-\d+)+\b/g, 'questa voce') // i18n-ok: come sopra
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,:;])/g, '$1');
}

/** «è responsabile dell'impiego» → «sei responsabile dell'impiego»: il motivo del server è in terza persona. */
function toYou(reason: string): string {
  const r = reason.trim().replace(/[.\s]+$/, '');
  // niente \b: «è» non è una lettera per le espressioni regolari di JavaScript
  return r
    .replace(/^è(?=\s)/, 'sei')
    .replace(/^ha(?=\s)/, 'hai')
    .replace(/^l[’']ha(?=\s)/, 'l’hai')
    .replace(/^risponde(?=\s)/, 'rispondi')
    .replace(/^gestisce(?=\s)/, 'gestisci')
    .replace(/^segue(?=\s)/, 'segui')
    .replace(/^conduce(?=\s)/, 'conduci');
}

/** Nomi di chi può farlo oggi (`details.deciders`, audit-0.8.0/0.9.0). */
export function decidersOf(err: unknown): { id: string; name: string; role: string | null }[] {
  if (!(err instanceof ApiError) || !Array.isArray(err.details.deciders)) return [];
  return (err.details.deciders as unknown[])
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as Record<string, unknown>).name === 'string')
    .map((x) => ({ id: String(x.id ?? ''), name: String(x.name), role: typeof x.role === 'string' ? x.role : null }));
}

/**
 * 403 SEGREGATION_OF_DUTIES (regole SoD-VER-1/2/3, SoD-RED-1, SoD-AUD-10): mai un errore tecnico. Una frase che dice
 * perché tu no e chi lo fa oggi. Null se l'errore è un altro.
 */
export function segregationText(err: unknown): string | null {
  const base = segregationBase(err);
  if (base === null || !(err instanceof ApiError)) return base;
  // 0.10.2 (T-215/T-216): il legame «per origine» (chi ha creato, invitato o reimpostato l'accesso) si spiega in una riga
  const party = typeof err.details.partyReason === 'string' ? err.details.partyReason : '';
  return ORIGIN_RE.test(`${party} ${err.message}`) && !base.includes(ORIGIN_NOTE) ? `${base} ${ORIGIN_NOTE}` : base;
}
/** Motivi di parte in causa «per origine» (testi del server, auth-0.1.11). */
const ORIGIN_RE = /(creat[oa] da|ha ricevuto l[’']invito da|invitat[oa] da|reimpostat[oa]|azzerat[oa]|catena di \d+ anell|a sua volta derivat|nominat[oa] da)/i;
export const ORIGIN_NOTE = t('Chi crea un account, lo invita o gli reimposta l’accesso resta legato a quella persona per 12 mesi, anche a catena: non decide e non verifica sulle sue cose.');
function segregationBase(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.code !== 'SEGREGATION_OF_DUTIES') return null;
  const d = err.details;
  const rule = typeof d.rule === 'string' ? d.rule : '';
  const party = typeof d.partyReason === 'string' && d.partyReason.trim() ? d.partyReason.trim() : null;
  const names = decidersOf(err).map((x) => x.name);
  const list = names.length ? names.join(', ') : null;
  const canChoose = list ? ` ${t('Puoi scegliere: {list}.', { list })}` : '';
  const doesIt = list ? ` ${t('La fa: {list}.', { list })}` : '';
  const canDo = list ? ` ${t('Può farlo: {list}.', { list })}` : '';
  const nominee = d.field === 'verifierId';
  if (rule === 'SoD-VER-1' && nominee)
    return `${t('La persona scelta per verificare ha un legame con questa azione{party}: chi verifica deve essere indipendente.', { party: party ? ` (${party.replace(/[.\s]+$/, '')})` : '' })}${list ? canChoose : ` ${t('Scegli un’altra persona senza legami con l’azione.')}`}`;
  if (rule === 'SoD-VER-2' && nominee)
    return `${t('L’esito di una verifica anticipata lo controlla solo chi governa (un CAIO senza legami con l’impiego, altrimenti il vertice).')}${canChoose}`;
  if (rule === 'SoD-VER-1')
    return `${t('Questa verifica non puoi farla tu {why}: chi verifica deve essere indipendente.', { why: party ? t('perché {reason}', { reason: toYou(party) }) : t('perché hai un legame con questa azione') })}${list ? doesIt : ` ${t('La fa un’altra persona senza legami con l’azione.')}`}`;
  if (rule === 'SoD-VER-2')
    return `${t('Questa verifica non puoi farla tu: l’esito di una verifica anticipata lo controlla solo chi governa (un CAIO senza legami con l’impiego, altrimenti il vertice).')}${doesIt}`;
  if (rule === 'SoD-VER-3') return `${t('Questa verifica non tocca a te: è stata indicata un’altra persona.')}${doesIt}`;
  // 0.10.1 (T-213): chi è verificato non sollecita il lavoro dell'auditor su di sé
  if (rule === 'SoD-AUD-11')
    return t('Non puoi sollecitare questo lavoro: è la verifica indipendente di qualcosa di cui rispondi, e chi è verificato non mette fretta a chi verifica. Se i tempi sono un problema, parlane con il CAIO o con Compliance.');
  if (rule === 'SoD-AUD-10')
    return `${t('Questa verifica anticipata la modificano solo l’auditor che la conduce o chi governa, mai chi viene verificato.')}${list ? ` ${t('Possono farlo: {list}.', { list })}` : ''}`;
  if (rule === 'SoD-RED-2') return sodRed2Text(err, list);
  if (rule === 'SoD-RED-3') return `${t('Le proposte non le riapre chi le ha fatte: lo fa chi governa (il CAIO senza legami con il caso, altrimenti il vertice).')}${canDo}`;
  if ((rule === 'SoD-RED-1' || party) && list)
    return t('Questa decisione non puoi prenderla tu perché {reason}: riduce la tutela e la prende una persona senza legami. La prende: {list}.', { reason: party ? toYou(party) : t('hai un legame con il caso'), list });
  // senza l'elenco, il messaggio del server dice già perché e chi decide (contratto 0.9.5)
  if (rule === 'SoD-RED-1') return `${t('Questa decisione non puoi prenderla tu.')} ${plainServerText(err.message)}`;
  return plainServerText(err.message) + canDo;
}

/**
 * 403 SoD-RED-2 (contratto 0.9.7): chi decide sta sotto il livello a cui la decisione era affidata, anche se l'attività
 * gli è arrivata (per esempio assegnata a mano). `details.why` del server: «il ruolo è sotto il livello a cui la
 * decisione era affidata (CAIO o Vertice)»; i ruoli si leggono dalla parentesi.
 */
function sodRed2Text(err: ApiError, list: string | null): string {
  // 0.9.8: SoD-RED-2 anche sull'approvazione di una prova, senza `why`: il messaggio del server dice già chi può
  if (typeof err.details.why !== 'string') return plainServerText(err.message) + (list ? ` ${t('Può farlo: {list}.', { list })}` : '');
  const why = typeof err.details.why === 'string' ? err.details.why : err.message;
  const roles = /\(([^()]+)\)\s*\.?\s*$/.exec(why.split('. ')[0] ?? '')?.[1] ?? /\(([^()]+)\)/.exec(why)?.[1] ?? null;
  const reserved = roles ? t('è riservata a {roles}', { roles: roles.replace(/\bVertice\b/, 'vertice') }) : t('è riservata a un livello più alto del tuo');
  return `${t('Questa decisione {reserved}: non puoi prenderla tu anche se l’attività è arrivata a te.', { reserved })} ${
    list
      ? t('La prende: {list}.', { list })
      : roles
        ? t('La prende una persona con quel ruolo senza legami con il caso; se l’attività è rimasta a te, chiedi al CAIO di riassegnarla.')
        : t('La prende una persona di quel livello senza legami con il caso; se l’attività è rimasta a te, chiedi al CAIO di riassegnarla.')
  }`;
}

/** I nuovi 409 delle riduzioni (0.9.7): testo in parole, mai «riprova». Null se l'errore è un altro. */
export function reductionRefusalText(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  const d = err.details;
  const cat = typeof d.category === 'string' ? d.category : null;
  const sv = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : null);
  // 0.10.0: `details.meanwhile|protect|reopensAtText` dal server; le tabelle locali solo se mancano
  if (err.code === 'NO_DECIDER') return noDeciderText(cat, sv('need'), { meanwhile: sv('meanwhile') });
  if (err.code === 'REDUCTION_REPEAT_LIMIT')
    return repeatLimitText(cat, typeof d.count === 'number' ? d.count : null, typeof d.windowDays === 'number' ? d.windowDays : null, { meanwhile: sv('meanwhile'), protect: sv('protect'), reopensAtText: sv('reopensAtText') });
  if (err.code === 'REOPEN_LIMIT') return reopenLimitText(typeof d.lastReopenedAt === 'string' ? d.lastReopenedAt : null, typeof d.reopenableAt === 'string' ? d.reopenableAt : null, typeof d.windowDays === 'number' ? d.windowDays : null);
  return null;
}

/** Il campo a cui si riferisce un errore del server (per mostrarlo accanto al campo giusto). */
export function errorField(err: unknown): string | null {
  return err instanceof ApiError && typeof err.details.field === 'string' ? err.details.field : null;
}

/** Messaggio leggibile per qualsiasi errore. */
/** 503 BUSY_RETRY: la piattaforma è occupata e non ha salvato nulla; «riprova fra poco» (con i secondi, se il server li dice). */
export function busyText(err: ApiError): string {
  const s = typeof err.details.retryAfterSeconds === 'number' && err.details.retryAfterSeconds > 0 ? Math.ceil(err.details.retryAfterSeconds) : null;
  return s
    ? t('In questo momento la piattaforma è molto occupata e non ha salvato nulla: riprova fra {n} secondi.', { n: s })
    : t('In questo momento la piattaforma è molto occupata e non ha salvato nulla: riprova fra poco.');
}

export function errorMessage(err: unknown): string {
  const assign = assignmentErrorText(err);
  if (assign) return assign;
  if (err instanceof ApiError && err.code === 'SEGREGATION_OF_DUTIES') return segregationText(err) ?? err.message;
  const refusal = reductionRefusalText(err);
  if (refusal) return refusal;
  // un guasto del server non si racconta con il suo messaggio tecnico: si dice che cosa fare
  // contratto 0.29.0: database occupato, nulla salvato; si può riprovare
  if (err instanceof ApiError && err.code === 'BUSY_RETRY') return busyText(err);
  if (err instanceof ApiError && err.status >= 500) return t('La piattaforma ha avuto un problema e non ha completato la richiesta: non è cambiato nulla. Riprova tra poco; se continua, avvisa chi gestisce la piattaforma.');
  if (err instanceof ApiError) return FRIENDLY[err.code] ?? err.message;
  if (err instanceof Error) return t('Qualcosa non ha funzionato nel browser: ricarica la pagina e riprova.');
  return t('Qualcosa non ha funzionato: ricarica la pagina e riprova.');
}
