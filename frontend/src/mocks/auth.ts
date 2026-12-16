/**
 * Mock dell'accesso vero (contratto auth-0.1.3, docs/contratto-api-auth.md): stesse regole del backend vero
 * (secondo fattore obbligatorio per CAIO, Compliance e amministratori; rotazione della sessione; collegamenti
 * d'invito o di reimpostazione generati dall'amministratore; nessuna e-mail per «password dimenticata»).
 *
 * La sessione dei mock vive in memoria (come il resto dei dati finti): ricaricare la pagina la chiude.
 * Il «cookie» non esiste davvero: il mock considera collegato chi ha fatto l'ultimo accesso riuscito.
 *
 * Credenziali finte (stessa password per tutti: «Accesso-Demo-2026»):
 *  - franco.serra@alfa.example   CAIO e amministratore: al primo accesso attiva il secondo fattore (codice 123456)
 *  - laura.conti@alfa.example       Compliance, secondo fattore attivo (codice 123456, oppure un codice di recupero)
 *  - marco.rinaldi@alfa.example     secondo fattore obbligatorio da attivare al primo accesso (codice 123456)
 *  - giulia.moretti@alfa.example    account disattivato
 *  - paolo.greco@alfa.example       password provvisoria «Provvisoria-2026»: al primo ingresso va cambiata
 *  - sara.vitale@alfa.example       invitata: /password/imposta/invito-valido
 *  - davide.ruggiero@alfa.example   invito scaduto: /password/imposta/invito-scaduto
 *  - /password/imposta/reimposta-valido   reimpostazione della password di Franco
 * Dopo 5 tentativi sbagliati sulla stessa e-mail l'accesso si blocca per 60 secondi.
 * auth-0.1.3: invito, disattivazione, riattivazione, azzeramento del secondo fattore e «esci da tutti i dispositivi»
 * chiedono un accesso fatto negli ultimi 5 minuti (`mockAuth.reauthWindowSeconds`), altrimenti 403 REAUTH_REQUIRED
 * e si conferma con POST /auth/reauthenticate. Nel browser, per provarlo subito, dalla console:
 *   (await import('/src/mocks/auth.ts')).mockAuthState.expireRecentAuth()
 *
 * `demoMode` è vero (la demo con gli utenti demo resta com'era); con VITE_MOCK_DEMO=false si prova l'accesso
 * senza modalità dimostrativa. `mockAuth.legacy = true` simula il backend di prima (404 su /auth/*).
 */
import { delay, http, HttpResponse } from 'msw';
import { db, onReset, onUserDisabled, onUserEnabled, USERS, userById } from './data';
import { pushNotice } from './incidents';
import { mt } from './i18n';
import { keySource, mailSource } from './adminState';
import { locale } from '../i18n';

const API = '*/api/v1';
export const MOCK_PASSWORD = 'Accesso-Demo-2026';
export const MOCK_TEMP_PASSWORD = 'Provvisoria-2026';
export const MOCK_TOTP = '123456';
const SECRET = 'JBSWY3DPEHPK3PXPGOVHUB2026';
const MAX_FAILS = 5;
const LOCK_SECONDS = 60;
const MAX_LENGTH = 128;
/** Ruoli per cui il secondo fattore è obbligatorio (AUTH_MFA_REQUIRED_ROLES del backend). */
const MFA_REQUIRED_ROLES = ['caio', 'compliance', 'admin'];
/** Alfabeto dei codici di recupero: niente 0/O, 1/I/L (auth-0.1.1 §13). */
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export const mockAuth = {
  demoMode: import.meta.env.VITE_MOCK_DEMO !== 'false',
  legacy: false,
  idleTimeoutSeconds: 15 * 60,
  absoluteSeconds: 8 * 60 * 60,
  /** auth-0.1.3: finestra dell'autenticazione recente (AUTH_REAUTH_WINDOW_SECONDS) */
  reauthWindowSeconds: 300,
  /** attesa simulata del login (coda di rallentamento del server), in millisecondi */
  loginDelayMs: 0,
  /** sessioni finte aperte su altri dispositivi (chiuse da «esci da tutti i dispositivi») */
  otherSessions: 2,
  /** auth-0.1.10: tetto agli inviti e alle proposte di persone nuove/collegamenti, per amministratore e per ora */
  inviteLimitPerHour: 10,
  /** auth-0.1.11: chi conferma deve avere il secondo fattore attivo (ROLE_CONFIRM_REQUIRE_MFA, acceso in produzione) */
  /** auth-0.1.12: invio delle e-mail (SMTP); spento come nel server dimostrativo */
  emailEnabled: false,
  confirmRequiresMfa: true, // decisione M13: chi conferma una proposta ha SEMPRE il secondo fattore (403 MFA_REQUIRED_TO_CONFIRM)
};
const DEFAULTS = { ...mockAuth };

interface Account {
  userId: string;
  email: string;
  password: string | null;
  status: 'active' | 'invited' | 'disabled' | 'pending_confirmation';
  roles: string[];
  mfaEnabled: boolean;
  mfaRequired: boolean;
  recoveryCodes: string[];
  pendingSecret: string | null;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  /** auth-0.1.2: richiesta di «password dimenticata» non ancora gestita */
  resetRequestedAt: string | null;
}
/** `authAt`: ultimo accesso completo o conferma dell'identità (auth-0.1.3). */
/** `mfaProven` (auth-0.1.13): la SESSIONE ha provato il codice dell'app (accesso col codice, attivazione, conferma con il codice). */
interface Session { userId: string; csrf: string; lastSeen: number; expiresAt: number; authAt: number; mfaProven: boolean }
interface Challenge { userId: string; kind: 'mfa' | 'setup'; expires: number; fails: number }
/**
 * auth-0.1.18/0.1.19: con la doppia conferma accesa il collegamento di una consegna vuole anche il codice di attivazione
 * (`code`: l'altra metà, letto UNA volta da chi ha proposto).
 */
interface TokenCode { proposalId: string; holderId: string; linkHolderId: string; value: string | null; shown: boolean; failures: number }
interface Token { userId: string; purpose: 'invite' | 'reset'; expiresAt: number; code?: TokenCode }

let accounts = new Map<string, Account>();
let session: Session | null = null;
let challenges = new Map<string, Challenge>();
let tokens = new Map<string, Token>();
let fails = new Map<string, { count: number; lockedUntil: number }>();
/** errori di password/codice nella conferma dell'identità e nei cambi (stesso contatore del server) */
let currentPwFails = new Map<string, { count: number; lockedUntil: number }>();

function slug(s: string) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
}
export function mockEmail(userId: string) {
  const u = userById(userId)!;
  const [first, ...rest] = u.name.split(' ');
  return `${slug(first)}.${slug(rest.join(''))}@${u.tenantName.startsWith('Beta') ? 'beta' : 'alfa'}.example`;
}
const id = (suffix: string) => `20000000-0000-4000-8000-000000000${suffix}`;
const rand = () => Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
const pick = (n: number) => Array.from({ length: n }, () => RECOVERY_ALPHABET[Math.floor(Math.random() * RECOVERY_ALPHABET.length)]).join('');
const codes = () => Array.from({ length: 10 }, () => `${pick(4)}-${pick(4)}`);
/** Come il server: spazi e trattini non contano, maiuscole. */
const normCode = (c: unknown) => String(c ?? '').replace(/[\s-]/g, '').toUpperCase();
const mfaRequiredOf = (acc: Account) => acc.mfaRequired || acc.roles.some((r) => MFA_REQUIRED_ROLES.includes(r));

/** auth-0.1.9: persone aggiunte da `POST /users` e ruoli originali, per tornare allo stato iniziale a ogni reset. */
const ORIGINAL_ROLES = new Map(USERS.map((u) => [u.id, u.role]));
const ROLE_IT: Record<string, string> = { caio: 'CAIO', system_owner: mt('responsabile d’impiego'), compliance: 'Compliance', security: 'Security', procurement: mt('Acquisti'), auditor: 'auditor', hr: 'HR', board: mt('vertice'), access_admin: mt('amministratore degli accessi') };
const ASSIGNABLE = ['caio', 'system_owner', 'compliance', 'security', 'procurement', 'auditor', 'hr', 'board', 'access_admin'];

/* ---------- auth-0.1.10: ruoli di governo in due persone ---------- */
const GOV = ['caio', 'board', 'compliance', 'auditor'];
const isGov = (r: string | null | undefined) => !!r && GOV.includes(r);
const WAITING_MS = 72 * 3600_000;
const EXPIRY_MS = 14 * 86_400_000; // ROLE_PROPOSAL_EXPIRY_DAYS
const LOOKBACK_MS = 90 * 86_400_000; // SECOND_PERSON_LOOKBACK_DAYS
const ORIGIN_MS = 365 * 86_400_000; // ROLE_INHERIT_MONTHS (12 mesi)
const CREDENTIAL_KINDS = ['invite', 'mfa_reset', 'disable', 'enable'];
interface Proposal {
  id: string; tenantId: string; kind: 'create' | 'role' | 'admin' | 'invite' | 'mfa_reset' | 'disable' | 'enable'; targetId: string; fromRole: string | null; toRole: string | null; adminTo: boolean | null;
  rationale: string | null; uncoveredAck: boolean; proposedBy: string; proposedAt: string;
  status: 'pending' | 'confirmed' | 'rejected' | 'cancelled' | 'expired' | 'released';
  decidedBy: string | null; decidedAt: string | null; decisionRationale: string | null;
  /** auth-0.1.11: credenziali senza seconda persona: ferma fino a qui, poi la libera chi l'ha proposta */
  releaseAt: string | null; releasedTo: string | null;
  /** T-217: nessuno può confermare ora, ma c'era una seconda persona negli ultimi 90 giorni (o è la persona interessata) */
  blockedWhy: string | null;
}
interface Appointment { at: string; waitingUntil: string | null; by: string[] }
let proposals = new Map<string, Proposal>();
let appointments = new Map<string, Appointment>();
let invitesIssued: { by: string; at: number }[] = [];
/** auth-0.1.19: richieste di disattivazione di chi governa (tetto di 5 in 24 ore per persona) */
let disableRequests: { targetId: string; at: number }[] = [];
/** auth-0.1.11 (T-215): origini degli account (chi ha creato, invitato, reimpostato, nominato), 12 mesi per anello */
let origins: { userId: string; by: string; at: number; why: string }[] = [];
/** T-217: seconde persone ammesse uscite di recente (disattivate o senza più vertice o flag) */
let formerSeconds: { tenantId: string; userId: string; at: number; why: string }[] = [];
/** auth-0.1.15: indirizzi confermati dalla persona */
let emailConfirmed = new Set<string>();
/** auth-0.1.16: credenziali azzerate alla promozione, in attesa del collegamento nuovo */
let handoverPending = new Set<string>();
/**
 * auth-0.1.20: organizzazioni con la doppia conferma («governo rigoroso degli accessi») accesa. Spenta in partenza per
 * tutte; per provarla sul mock: `localStorage.setItem('agh.mockStrict', '1')` (accesa per Alfa), oppure dalla sezione
 * «Doppia conferma» con un accesso vero, oppure `mockAuthState.setStrict()` nei test.
 */
let strictTenants = new Set<string>();
let strictChanged = new Map<string, { at: string; by: string }>();
interface OffProposal { id: string; tenantId: string; proposedBy: string; proposedAt: string; rationale: string | null; releaseAt: string | null; status: 'pending' | 'confirmed' | 'rejected' | 'cancelled' | 'expired' | 'released'; decidedBy: string | null; decidedAt: string | null; decisionRationale: string | null }
let offProposals = new Map<string, OffProposal>();
/** contratto 0.31.0: perimetro (impieghi di AI attesi) per organizzazione; in partenza il numero degli impieghi registrati */
let perimeters = new Map<string, { expectedAiSystems: number; note: string | null }>();
/** auth-0.1.19: chi ha una password arrivata da un collegamento passato da un'altra persona (non può confermare l'indirizzo) */
let notConfirmable = new Set<string>();
const ALFA_TENANT = '10000000-0000-4000-8000-000000000001';
export const isStrict = (tenantId: string) => strictTenants.has(tenantId);

function build() {
  proposals = new Map();
  appointments = new Map();
  invitesIssued = [];
  disableRequests = [];
  origins = [];
  formerSeconds = [];
  handoverPending = new Set();
  strictTenants = new Set();
  strictChanged = new Map();
  offProposals = new Map();
  perimeters = new Map();
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('agh.mockStrict') === '1') strictTenants.add(ALFA_TENANT);
  } catch {
    /* archiviazione non disponibile */
  }
  for (let i = USERS.length - 1; i >= 0; i--) if (!ORIGINAL_ROLES.has(USERS[i].id)) USERS.splice(i, 1);
  for (const u of USERS) u.role = ORIGINAL_ROLES.get(u.id) ?? u.role;
  accounts = new Map();
  for (const u of USERS) {
    accounts.set(u.id, {
      userId: u.id, email: mockEmail(u.id), password: MOCK_PASSWORD, status: 'active',
      roles: u.role === 'caio' ? ['caio', 'admin'] : [u.role], mfaEnabled: false, mfaRequired: false,
      recoveryCodes: [], pendingSecret: null, mustChangePassword: false, lastLoginAt: null, resetRequestedAt: null,
    });
  }
  const set = (suffix: string, patch: Partial<Account>) => Object.assign(accounts.get(id(suffix))!, patch);
  set('002', { mfaEnabled: true, recoveryCodes: ['K7QF-2M9X', 'P3LD-8WTR', 'Z5NB-4HCV'] }); // Laura
  set('003', { mfaRequired: true }); // Marco Rinaldi
  set('004', { status: 'disabled' }); // Giulia
  set('006', { password: MOCK_TEMP_PASSWORD, mustChangePassword: true }); // Paolo
  set('005', { password: null, status: 'invited' }); // Sara
  set('009', { password: null, status: 'invited' }); // Davide
  // auth-0.1.15: chi è entrato almeno una volta con una password sua ha confermato l'indirizzo; invitati e password temporanee no
  emailConfirmed = new Set([...accounts.values()].filter((a) => a.password && !a.mustChangePassword).map((a) => a.userId));
  // la password temporanea di Paolo l'ha scelta un amministratore: dal suo accesso l'indirizzo non si conferma
  notConfirmable = new Set([id('006')]);
  session = null;
  challenges = new Map();
  fails = new Map();
  currentPwFails = new Map();
  const h = 3600_000;
  tokens = new Map([
    ['invito-valido', { userId: id('005'), purpose: 'invite', expiresAt: Date.now() + 72 * h }],
    ['invito-scaduto', { userId: id('009'), purpose: 'invite', expiresAt: Date.now() - 2 * h }],
    ['reimposta-valido', { userId: id('001'), purpose: 'reset', expiresAt: Date.now() + h }],
    // auth-0.1.18: per provare il campo «Codice di attivazione» (doppia conferma accesa): il codice lo dà Franco, è ABCD-EFGH-JKMN
    ['invito-con-codice', { userId: id('009'), purpose: 'invite', expiresAt: Date.now() + 72 * h, code: { proposalId: 'anteprima', holderId: id('001'), linkHolderId: id('010'), value: 'ABCD-EFGH-JKMN', shown: true, failures: 0 } }],
  ]);
  Object.assign(mockAuth, DEFAULTS);
  emailPrefs.clear();
}
/** auth-0.1.12: preferenze di avviso per e-mail, per persona (predefinita `urgent`). */
const emailPrefs = new Map<string, string>();
build();
onReset.push(build);

function fail(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
  return HttpResponse.json({ error: { code, message, details } }, { status });
}
async function body(request: Request): Promise<Record<string, unknown>> {
  try {
    const b = await request.json();
    return b && typeof b === 'object' && !Array.isArray(b) ? b : {};
  } catch {
    return {};
  }
}

/** Sessione ancora valida (inattività e durata massima), altrimenti la chiude. */
function activeSession(): Session | null {
  if (!session) return null;
  const now = Date.now();
  if (now > session.expiresAt || now - session.lastSeen > mockAuth.idleTimeoutSeconds * 1000) session = null;
  return session;
}

/**
 * Utente della richiesta: prima la sessione vera, poi (in modalità dimostrativa o col backend di prima)
 * l'header X-Demo-User. Le richieste dell'utente allungano la sessione; quelle di sfondo no.
 */
export function requestUser(request: Request) {
  const s = activeSession();
  if (s) {
    if (request.headers.get('X-Activity') !== 'background') s.lastSeen = Date.now();
    return userById(s.userId);
  }
  if (mockAuth.legacy || mockAuth.demoMode) return userById(request.headers.get('X-Demo-User'));
  return null;
}

/**
 * Apre una sessione nuova. `fresh`: accesso completo (vale come autenticazione recente e aggiorna l'ultimo accesso);
 * altrimenti è una rotazione (cambio password, secondo fattore, uscita dagli altri dispositivi) e l'autenticazione
 * recente resta quella di prima.
 */
function openSession(acc: Account, fresh = true, mfaProven?: boolean) {
  const now = Date.now();
  const prev = session?.userId === acc.userId ? session : null;
  const authAt = !fresh && prev ? prev.authAt : now;
  // un accesso nuovo vale solo per quello che ha provato; una rotazione eredita (auth-0.1.13)
  const proven = mfaProven ?? (!fresh && prev ? prev.mfaProven : false);
  session = { userId: acc.userId, csrf: rand(), lastSeen: now, expiresAt: now + mockAuth.absoluteSeconds * 1000, authAt, mfaProven: proven };
  if (fresh) acc.lastLoginAt = new Date(now).toISOString();
}

const recentUntil = (s: Session) => s.authAt + mockAuth.reauthWindowSeconds * 1000;
/** auth-0.1.3: le azioni forti chiedono un'autenticazione recente. */
function requireRecent(s: Session) {
  if (Date.now() <= recentUntil(s)) return null;
  return fail(403, 'REAUTH_REQUIRED', mt('Conferma la tua identità per continuare'), { reauthenticate: '/api/v1/auth/reauthenticate' });
}

/**
 * Per le rotte degli altri presidi (es. la policy interna della sorveglianza, sorv-0.2.1): con una sessione vera non
 * recente 403 `REAUTH_REQUIRED`; in modalità dimostrativa (nessuna sessione) il controllo non si applica.
 */
export function requireRecentAuth(): Response | null {
  const s = activeSession();
  return s ? requireRecent(s) : null;
}

/**
 * Contratto 0.34.0: le impostazioni dell'amministratore (chiave dell'assistente, posta in uscita). Le vede solo chi ha il
 * flag di amministratore (anche con la sola intestazione dimostrativa: in sola lettura); per cambiarle servono una
 * sessione vera (403 `session_required` con la sola intestazione) e un'autenticazione recente (403 `REAUTH_REQUIRED`).
 */
export function adminSettingsGuard(request: Request, change: boolean): { user: NonNullable<ReturnType<typeof userById>>; email: string | null } | { error: Response } {
  const u = requestUser(request);
  if (!u) return { error: fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta')) };
  const acc = accounts.get(u.id);
  if (!acc?.roles.includes('admin')) return { error: fail(403, 'FORBIDDEN', mt('Queste impostazioni le vede solo l’amministratore di sistema')) };
  if (change) {
    const s = activeSession();
    if (!s) return { error: fail(403, 'FORBIDDEN', mt('Per cambiare serve un accesso vero, non la modalità dimostrativa'), { reason: 'session_required' }) };
    const re = requireRecent(s);
    if (re) return { error: re };
  }
  return { user: u, email: acc.email };
}

function sessionBody(s: Session) {
  const u = userById(s.userId)!;
  const acc = accounts.get(s.userId)!;
  return {
    user: { id: u.id, name: u.name, email: acc.email, roles: acc.roles, tenantId: u.tenantId, tenantName: u.tenantName },
    csrfToken: s.csrf,
    expiresAt: new Date(s.expiresAt).toISOString(),
    idleTimeoutSeconds: mockAuth.idleTimeoutSeconds,
    mfa: { enabled: acc.mfaEnabled, required: mfaRequiredOf(acc) },
    mustChangePassword: acc.mustChangePassword,
    recentAuthUntil: new Date(recentUntil(s)).toISOString(),
  };
}

function newChallenge(acc: Account, kind: Challenge['kind']) {
  const cid = `ch-${rand()}`;
  challenges.set(cid, { userId: acc.userId, kind, expires: Date.now() + 5 * 60_000, fails: 0 });
  return cid;
}
function challengeFor(cid: unknown, kind: Challenge['kind']) {
  const c = typeof cid === 'string' ? challenges.get(cid) : undefined;
  if (!c || c.kind !== kind || c.expires < Date.now()) return null;
  return c;
}

function weakReasons(pw: unknown, acc: Account | null): string[] {
  if (typeof pw !== 'string') return ['TOO_SHORT'];
  const r: string[] = [];
  const len = [...pw.normalize('NFC')].length;
  if (len < 12) r.push('TOO_SHORT');
  if (len > MAX_LENGTH) return [...r, 'TOO_LONG'];
  // Come il server: anche la password pubblica della demo è tra quelle rifiutate per le nuove scelte.
  if (/^(password|qwerty|123456|governance|accesso)/i.test(pw)) r.push('TOO_COMMON');
  if (acc) {
    const lower = pw.toLowerCase();
    const local = acc.email.split('@')[0];
    const name = userById(acc.userId)?.name.toLowerCase() ?? '';
    const frags = [acc.email, local, ...local.split(/[._+-]+/), ...name.split(/[\s'’.-]+/)].filter((f) => f.length >= 4);
    if (frags.some((f) => lower.includes(f))) r.push('CONTAINS_EMAIL');
  }
  return r;
}

const FORBIDDEN_DEMO = () => fail(403, 'FORBIDDEN', mt('La gestione degli accessi richiede un accesso con e-mail e password'));

const PUBLIC = /\/auth\/(config|login|mfa\/verify|password\/(forgot|reset|token\/))/;
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function adminOf(request: Request) {
  const s = activeSession();
  if (!s) {
    // Con l'utente demo (modalità dimostrativa) l'amministrazione è vietata, non «non autenticata».
    if (mockAuth.demoMode && userById(request.headers.get('X-Demo-User'))) return { error: FORBIDDEN_DEMO() };
    return { error: fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta')) };
  }
  s.lastSeen = Date.now();
  const acc = accounts.get(s.userId)!;
  if (!acc.roles.includes('admin')) return { error: fail(403, 'FORBIDDEN', mt('Solo l’amministratore gestisce gli accessi')) };
  return { me: userById(s.userId)!, session: s };
}
function targetOf(me: { tenantId: string }, idParam: unknown) {
  const u = userById(String(idParam));
  return u && u.tenantId === me.tenantId ? accounts.get(u.id) ?? null : null;
}

const pid = () => `60000000-0000-4000-8000-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
const inWaiting = (userId: string) => {
  const a = appointments.get(userId);
  return !!a?.waitingUntil && Date.parse(a.waitingUntil) > Date.now();
};
function recordOrigin(userId: string, by: string, why: string) {
  if (userId !== by) origins.push({ userId, by, at: Date.now(), why });
}
/** auth-0.1.15: stesso testo del server (backend/src/domain/admin-warning.ts). */
const ADMIN_ORIGIN_WARNING = () => mt('Le persone che crei o nomini non potranno decidere sulle tue richieste per 12 mesi, e tu sulle loro: usa un amministratore degli accessi dedicato, senza ruolo di governo.');
const originWarningOf = (userId: string) => {
  const a = accounts.get(userId);
  const u = userById(userId);
  // auth-0.1.20: con la doppia conferma spenta le origini non limitano nessuno: niente avviso
  if (!u || !isStrict(u.tenantId)) return null;
  return a?.roles.includes('admin') && u.role !== 'access_admin' ? ADMIN_ORIGIN_WARNING() : null;
};
/** auth-0.1.16: origini che hanno avuto in mano le credenziali (backend/src/domain/credential-handover.ts, KIND_TEXT). */
const CRED_KIND_TEXT: Record<string, () => string> = {
  create: () => mt('ha creato la persona e ne ha ricevuto il collegamento'),
  invite: () => mt('ha ricevuto il suo collegamento d’invito'),
  credential_reset: () => mt('ha ricevuto il suo collegamento di reimpostazione'),
  link_delivered: () => mt('ha ricevuto il suo collegamento dopo una conferma'),
  recovery_after_wait: () => mt('ha ricevuto il suo collegamento dopo l’attesa senza seconda persona'),
};
const credentialOrigins = (userId: string) => origins.filter((o) => o.userId === userId && o.why in CRED_KIND_TEXT);
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** auth-0.1.16/0.1.17: `credentials` di una proposta, con la frase del server (credentialsNote) alla lettera. */
function credentialsNote(userId: string, gains: boolean) {
  const held = credentialOrigins(userId);
  const created = origins.find((o) => o.userId === userId && o.why === 'create') ?? null;
  const createdBy = created ? userById(created.by)?.name ?? null : null;
  const confirmed = emailConfirmed.has(userId);
  const resetOnConfirm = gains && held.length > 0;
  // auth-0.1.18: il collegamento va sempre a chi conferma; il codice a chi propone (o per e-mail all'indirizzo confermato)
  const newLinkTo: 'confirmer' | 'none' = !resetOnConfirm ? 'none' : 'confirmer';
  const codeTo: 'proposer' | 'email' | 'none' = !resetOnConfirm ? 'none' : confirmed && mockAuth.emailEnabled ? 'email' : 'proposer';
  const parts = [
    createdBy ? mt('Creata da {name} il {date}.', { name: createdBy, date: isoDay(created!.at) }) : mt('Creata da riga di comando o dai dati iniziali (nessuna persona dell’organizzazione l’ha creata).'),
    createdBy
      ? confirmed ? mt('Indirizzo e-mail scelto da {name} e poi confermato dalla persona.', { name: createdBy }) : mt('Indirizzo e-mail scelto da {name}, NON confermato dalla persona.', { name: createdBy })
      : confirmed ? mt('L’indirizzo e-mail è confermato dalla persona.') : mt('L’indirizzo e-mail NON è confermato dalla persona.'),
    held.length
      ? mt('Hanno avuto in mano le sue credenziali: {list}.', { list: held.map((o) => `${userById(o.by)?.name ?? ''} ${CRED_KIND_TEXT[o.why]()} (${isoDay(o.at)})`).join('; ') })
      : mt('Nessun’altra persona ha avuto in mano le sue credenziali.'),
    resetOnConfirm
      ? mt('Alla conferma le sue credenziali saranno azzerate (password, secondo fattore, sessioni) e il nuovo collegamento andrà a chi conferma, che lo consegna di persona: mai a chi propone.')
      : gains
        ? mt('Alla conferma le credenziali restano quelle attuali.')
        : '',
  ].filter(Boolean);
  return {
    createdByName: createdBy, createdAt: created ? new Date(created.at).toISOString() : null,
    linkReceivedBy: held.map((o) => ({ name: userById(o.by)?.name ?? '', kind: o.why, at: new Date(o.at).toISOString() })),
    emailConfirmed: confirmed, resetOnConfirm, newLinkTo, codeTo, sentence: parts.join(' '),
  };
}
const gainsOf = (p: { kind: string; fromRole: string | null; toRole: string | null; adminTo: boolean | null }) =>
  p.kind === 'admin' ? !!p.adminTo : p.kind === 'role' && isGov(p.toRole) && p.toRole !== p.fromRole;
/**
 * auth-0.1.16: azzeramento alla promozione se le credenziali sono passate da altri. `confirmerId` nullo = periodo di
 * attesa senza seconda persona: nessun collegamento a nessuno (nasce l'attività di consegna).
 */
function handoverOnGain(targetId: string, confirmerId: string | null, origin: string, proposal?: Proposal) {
  const held = credentialOrigins(targetId);
  if (!held.length) return null;
  const acc = accounts.get(targetId)!;
  const heldBy = [...new Set(held.map((o) => userById(o.by)?.name ?? ''))];
  acc.password = null;
  acc.mfaEnabled = false;
  acc.recoveryCodes = [];
  acc.pendingSecret = null;
  let sessionsClosed = 0;
  if (session?.userId === targetId) { session = null; sessionsClosed = 1; }
  handoverPending.add(targetId);
  if (!confirmerId) return { reset: true, deliveredTo: 'none', link: null, expiresAt: null, sessionsClosed, heldBy, taskId: null };
  recordOrigin(targetId, confirmerId, 'link_delivered');
  return { reset: true, ...splitDelivery(targetId, 'reset', confirmerId, origin, proposal), sessionsClosed, heldBy };
}

/**
 * auth-0.1.18/0.1.19: consegna a conoscenza divisa. Il collegamento va SEMPRE a chi conferma; il codice di attivazione
 * lo legge chi ha proposto (una volta), o parte per e-mail se l'indirizzo è confermato e l'invio è acceso.
 * Testi come in backend/src/routes/users-admin.ts.
 */
function splitDelivery(targetId: string, purpose: Token['purpose'], confirmerId: string, origin: string, proposal?: Proposal) {
  const u = userById(targetId)!;
  const tk = issueToken(targetId, purpose, origin);
  const byEmail = emailConfirmed.has(targetId) && mockAuth.emailEnabled;
  const proposer = proposal ? userById(proposal.proposedBy) : null;
  const t = [...tokens.values()].find((x) => x.userId === targetId)!;
  if (proposal) t.code = { proposalId: proposal.id, holderId: byEmail ? '' : proposal.proposedBy, linkHolderId: confirmerId, value: null, shown: false, failures: 0 };
  const how = byEmail
    ? mt('Il codice di attivazione è partito per e-mail all’indirizzo confermato da {name}: consegna il collegamento di persona a {name}; servono entrambi.', { name: u.name })
    : mt('Il codice di attivazione lo legge {holder}, che lo dà di persona a {name}: consegna il collegamento di persona a {name}; servono entrambi, nessuno dei due da solo apre l’accesso.', { holder: proposer?.name ?? '', name: u.name });
  if (proposal && !byEmail) {
    pushNotice({ tenantId: u.tenantId, userIds: [proposal.proposedBy], event: 'auth.activation_code_ready', title: mt('Credenziali di {name}: leggi il codice di attivazione', { name: u.name }), body: mt('Leggilo una sola volta da «Persone e accessi» › proposte (Leggi il codice) e dallo di persona a {name}, non a chi ha il collegamento.', { name: u.name }), urgent: true });
  }
  return {
    deliveredTo: 'confirmer' as const, link: tk.link, expiresAt: tk.expiresAt,
    activationCode: proposal ? { required: true, via: byEmail ? 'email' : 'proposer', holderName: byEmail ? null : proposer?.name ?? null, how } : null,
  };
}
/** auth-0.1.18: stato della consegna per `GET /role-proposals` (`handover`). */
function handoverView(p: Proposal) {
  const e = [...tokens.entries()].find(([, t]) => t.code?.proposalId === p.id);
  if (!e) return null;
  const t = e[1];
  return {
    status: t.expiresAt < Date.now() ? 'expired' : 'waiting', linkHolderName: userById(t.code!.linkHolderId)?.name ?? null,
    codeVia: t.code!.holderId ? 'proposer' : 'email', codeHolderId: t.code!.holderId || null, codeHolderName: userById(t.code!.holderId)?.name ?? null,
    codeShown: t.code!.shown, codeFailures: t.code!.failures, expiresAt: new Date(t.expiresAt).toISOString(),
  };
}
const newActivationCode = () => {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const part = () => Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join('');
  return `${part()}-${part()}-${part()}`;
};
/** Origini di un account, a catena (con guardia dei cicli). */
function originsOf(userId: string, seen = new Set<string>()): Set<string> {
  const out = new Set<string>();
  for (const o of origins) {
    if (o.userId !== userId || Date.now() - o.at > ORIGIN_MS || seen.has(o.by)) continue;
    out.add(o.by);
    seen.add(o.by);
    for (const x of originsOf(o.by, seen)) out.add(x);
  }
  return out;
}
const linked = (a: string, b: string) => originsOf(a).has(b) || originsOf(b).has(a);
/** Amministratore degli accessi (flag `admin` del conto): usato dagli altri presìdi del mock (es. Collegamenti). */
export const isMockAdmin = (userId: string) => accounts.get(userId)?.roles.includes('admin') === true;
const isSecondPerson = (u: { id: string; role: string }) => {
  const a = accounts.get(u.id);
  return a?.status === 'active' && (a.roles.includes('admin') || u.role === 'board');
};
/** Seconde persone ammesse: altri amministratori attivi o membri del vertice; mai chi propone né l'interessato, mai chi è in attesa, mai chi è legato a loro per origine. */
function confirmersOf(tenantId: string, proposerId: string, targetId: string) {
  return USERS.filter((u) => u.tenantId === tenantId && u.id !== proposerId && u.id !== targetId && isSecondPerson(u) && !inWaiting(u.id) && !linked(u.id, proposerId) && !linked(u.id, targetId));
}
/** T-217: perché la proposta resta in attesa anche senza chi possa confermarla adesso (null = nessun motivo). */
function blockedWhyOf(tenantId: string, targetId: string): string | null {
  const recent = formerSeconds.find((f) => f.tenantId === tenantId && f.userId !== targetId && Date.now() - f.at < LOOKBACK_MS);
  if (recent) return mt('{name} ({why}) era una seconda persona ammessa negli ultimi 90 giorni', { name: userById(recent.userId)?.name ?? mt('Una persona'), why: recent.why });
  const t = userById(targetId);
  if (t && isSecondPerson(t)) return mt('{name} è l’unica altra persona che potrebbe confermare e non conferma ciò che la riguarda', { name: t.name });
  return null;
}
const fmtWhen = (iso: string) => new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
/** Proposte non decise da 14 giorni: scadute, con avviso a chi le ha fatte. */
function expireProposals() {
  for (const p of proposals.values()) {
    if (p.status !== 'pending' || Date.now() - Date.parse(p.proposedAt) < EXPIRY_MS) continue;
    p.status = 'expired';
    p.decidedAt = new Date().toISOString();
    const what = changeText(p.kind, userById(p.targetId)!.name, p.fromRole, p.toRole, p.adminTo);
    pushNotice({ tenantId: p.tenantId, userIds: [p.proposedBy], event: 'role.proposal_expired', title: mt('Proposta scaduta senza decisione: {what}', { what }), body: mt('Nessuno l’ha confermata o respinta in 14 giorni. Se serve ancora, falla di nuovo.') });
  }
}
function changeText(kind: Proposal['kind'], target: string, from: string | null, to: string | null, adminTo: boolean | null) {
  if (kind === 'admin') return adminTo ? mt('dare a {target} l’amministrazione degli accessi', { target }) : mt('togliere a {target} l’amministrazione degli accessi', { target });
  if (kind === 'create') return mt('aggiungere {target} con il ruolo {role}', { target, role: ROLE_IT[to ?? ''] ?? to });
  if (kind === 'invite') return mt('mandare a {target} ({role}) un nuovo collegamento di accesso', { target, role: ROLE_IT[from ?? ''] ?? from });
  if (kind === 'mfa_reset') return mt('azzerare il secondo fattore di {target} ({role})', { target, role: ROLE_IT[from ?? ''] ?? from });
  if (kind === 'disable') return mt('disattivare l’accesso di {target} ({role})', { target, role: ROLE_IT[from ?? ''] ?? from });
  if (kind === 'enable') return mt('riattivare l’accesso di {target} ({role})', { target, role: ROLE_IT[from ?? ''] ?? from });
  return mt('portare {target} dal ruolo {from} al ruolo {to}', { target, from: ROLE_IT[from ?? ''] ?? from, to: ROLE_IT[to ?? ''] ?? to });
}
function proposalView(p: Proposal, viewerId?: string) {
  const target = userById(p.targetId)!;
  const confirmers = p.status === 'pending' ? confirmersOf(p.tenantId, p.proposedBy, p.targetId) : [];
  const expiresAt = new Date(Date.parse(p.proposedAt) + EXPIRY_MS).toISOString();
  let waitingFor: { reason: string; todo: string } | null = null;
  if (p.status === 'pending' && !confirmers.length) {
    waitingFor = p.releaseAt
      ? {
          reason: mt('Nessuna seconda persona può confermare: la richiesta resta ferma fino al {when} e la persona interessata è stata avvisata (può annullarla).', { when: fmtWhen(p.releaseAt) }),
          todo: Date.parse(p.releaseAt) > Date.now() ? mt('Aspetta la fine dell’attesa, oppure nomina un secondo amministratore o un membro del vertice che possa confermare.') : mt('L’attesa è finita: chi ha proposto può liberare il collegamento (diventa origine dell’account).'),
        }
      : {
          reason: mt('Oggi nessuna seconda persona ammessa può confermare (amministratore o membro del vertice attivo, diverso da chi propone e dalla persona interessata e non legato a loro per origine).'),
          todo: mt('Riattiva o nomina un amministratore degli accessi o un membro del vertice che possa confermare; la proposta resta in attesa e scade il {date}.', { date: new Date(expiresAt).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' }) }),
        };
  }
  const suspended = p.status === 'pending' && disablePendingFor(p.proposedBy);
  if (suspended) waitingFor = { reason: DISABLE_PENDING_TEXT(), todo: SUSPENDED_TODO() };
  return {
    id: p.id, kind: p.kind, status: p.status, userId: p.targetId, userName: target.name, fromRole: p.fromRole, toRole: p.toRole, adminTo: p.adminTo, suspended, proposerGone: false,
    summary: changeText(p.kind, target.name, p.fromRole, p.toRole, p.adminTo), rationale: p.rationale,
    proposedById: p.proposedBy, proposedByName: userById(p.proposedBy)?.name ?? '', proposedAt: p.proposedAt,
    decidedById: p.decidedBy, decidedByName: p.decidedBy ? userById(p.decidedBy)?.name ?? null : null, decidedAt: p.decidedAt,
    decisionRationale: p.decisionRationale,
    confirmers: confirmers.map((c) => ({ id: c.id, name: c.name })),
    releaseAt: p.releaseAt, releasedToId: p.releasedTo, expiresAt, waitingFor,
    credentials: credentialsNote(p.targetId, gainsOf(p)),
    handover: handoverView(p),
    ...(viewerId
      ? {
          canConfirm: p.status === 'pending' && !suspended && confirmers.some((c) => c.id === viewerId),
          canCancel: p.status === 'pending' && p.proposedBy === viewerId,
          canRelease: p.status === 'pending' && p.proposedBy === viewerId && !!p.releaseAt && !confirmers.length && Date.parse(p.releaseAt) <= Date.now(),
        }
      : {}),
  };
}
const watchers = (tenantId: string, except: string[]) =>
  USERS.filter((u) => u.tenantId === tenantId && ['board', 'caio'].includes(u.role) && accounts.get(u.id)?.status === 'active' && !except.includes(u.id)).map((u) => u.id);
/** Ultimo membro attivo del vertice o ultimo auditor: che cosa resta scoperto (testo del server). */
function lastOf(u: { id: string; role: string; tenantId: string }): string | null {
  if (!['board', 'auditor'].includes(u.role) || accounts.get(u.id)?.status !== 'active') return null;
  if (USERS.some((x) => x.id !== u.id && x.tenantId === u.tenantId && x.role === u.role && accounts.get(x.id)?.status === 'active')) return null;
  return u.role === 'board'
    ? mt('nessuno potrà decidere come riserva quando nessun CAIO è ammesso, confermare le nomine come seconda persona (resta un altro amministratore, se c’è) né ricevere le relazioni e gli avvisi del vertice')
    : mt('nessuna verifica indipendente potrà essere condotta né proseguire (quelle aperte si sospendono), nessun rilievo potrà essere verificato da un auditor');
}
function rateLimited(meId: string) {
  const hourAgo = Date.now() - 3600_000;
  if (invitesIssued.filter((x) => x.by === meId && x.at > hourAgo).length >= mockAuth.inviteLimitPerHour)
    return fail(429, 'INVITE_RATE_LIMITED', mt('Hai già generato {n} inviti o proposte nell’ultima ora: riprova più tardi', { n: mockAuth.inviteLimitPerHour }), { scope: 'admin', limit: mockAuth.inviteLimitPerHour, windowHours: 1 });
  return null;
}
const pendingFor = (targetId: string) => [...proposals.values()].find((p) => p.targetId === targetId && p.status === 'pending');
function issueToken(userId: string, purpose: Token['purpose'], origin: string) {
  for (const [k, t] of tokens) if (t.userId === userId) tokens.delete(k);
  const token = `${purpose === 'invite' ? 'inv' : 'rst'}-${rand()}`;
  const expiresAt = Date.now() + (purpose === 'invite' ? 72 * 3600_000 : 3600_000);
  tokens.set(token, { userId, purpose, expiresAt });
  return { link: `${origin}/password/imposta/${token}`, expiresAt: new Date(expiresAt).toISOString(), purpose };
}
/** Avviso a chi può confermare (urgente) e, per conoscenza, al vertice e agli altri CAIO. */
function noticeProposed(p: Proposal) {
  const actor = userById(p.proposedBy)!;
  const what = changeText(p.kind, userById(p.targetId)!.name, p.fromRole, p.toRole, p.adminTo);
  const conf = confirmersOf(p.tenantId, p.proposedBy, p.targetId).map((c) => c.id);
  pushNotice({ tenantId: p.tenantId, userIds: conf, event: 'role.proposed', title: mt('Da confermare: {name} propone di {what}', { name: actor.name, what }), body: mt('Le nomine e le revoche dei ruoli di governo e di controllo e dell’amministrazione degli accessi valgono solo con la conferma di una seconda persona. Conferma o respingi da «Persone e accessi».'), urgent: true });
  const w = watchers(p.tenantId, [p.proposedBy, p.targetId, ...conf]);
  if (w.length) pushNotice({ tenantId: p.tenantId, userIds: w, event: 'role.proposed', title: mt('Proposta di nomina: {name} propone di {what}', { name: actor.name, what }) });
}
function newProposal(me: { id: string; tenantId: string }, kind: Proposal['kind'], targetId: string, fromRole: string | null, toRole: string | null, adminTo: boolean | null, rationale: string | null, uncoveredAck = false, extra: Partial<Proposal> = {}) {
  const p: Proposal = { id: pid(), tenantId: me.tenantId, kind, targetId, fromRole, toRole, adminTo, rationale, uncoveredAck, proposedBy: me.id, proposedAt: new Date().toISOString(), status: 'pending', decidedBy: null, decidedAt: null, decisionRationale: null, releaseAt: null, releasedTo: null, blockedWhy: null, ...extra };
  proposals.set(p.id, p);
  if (p.releaseAt) noticeWaiting(p);
  else if (p.blockedWhy) noticeBlocked(p);
  else noticeProposed(p);
  return p;
}
/** Gruppo di governo: vertice, CAIO, amministratori attivi e (auth-0.1.21, R28-4) anche Compliance e auditor. */
const governanceGroup = (tenantId: string, except: string[]) =>
  USERS.filter((u) => u.tenantId === tenantId && !except.includes(u.id) && accounts.get(u.id)?.status === 'active' && (['board', 'caio', 'compliance', 'auditor'].includes(u.role) || accounts.get(u.id)!.roles.includes('admin'))).map((u) => u.id);
/** auth-0.1.21 (R28-3): chi ha proposto ha una richiesta di disattivazione in attesa → le sue proposte sono sospese. */
const disablePendingFor = (userId: string) => [...proposals.values()].some((x) => x.kind === 'disable' && x.status === 'pending' && x.targetId === userId);
const DISABLE_PENDING_TEXT = () => mt('C’è una richiesta di disattivazione in attesa per chi ha fatto questa proposta: resta sospesa finché la richiesta non è annullata o respinta (se la disattivazione è confermata, decade)');
const SUSPENDED_TODO = () => mt('Decidi prima la richiesta di disattivazione di chi ha proposto.');
/** auth-0.1.21 (R28-4): avviso a vertice, CAIO, Compliance, auditor e amministratori quando si disattiva chi governa o amministra. */
function noticeGovernanceDisabled(tenantId: string, targetId: string, byId: string, twoPeople: boolean) {
  const u = userById(targetId)!;
  const to = governanceGroup(tenantId, [byId, targetId]);
  if (!to.length) return;
  pushNotice({
    tenantId, userIds: to, event: 'user.governance_disabled', urgent: !twoPeople,
    title: twoPeople ? mt('Accesso di {name} disattivato in due persone', { name: u.name }) : mt('Accesso di {name} disattivato da {by}', { name: u.name, by: userById(byId)?.name ?? '' }),
    body: mt('Se non te lo aspettavi, avvisa subito il vertice: la disattivazione è nel registro.'),
  });
}
/** T-218: credenziali senza seconda persona: avviso urgente alla persona interessata (può annullare) e al gruppo di governo. */
function noticeWaiting(p: Proposal) {
  const actor = userById(p.proposedBy)!;
  const what = changeText(p.kind, userById(p.targetId)!.name, p.fromRole, p.toRole, p.adminTo);
  pushNotice({ tenantId: p.tenantId, userIds: [p.targetId], event: 'role.credential_reset_requested', title: mt('{name} ha chiesto di {what}', { name: actor.name, what }), body: mt('Non c’è una seconda persona che possa confermare: la richiesta resta ferma fino al {when}. Se non l’hai chiesta tu, annullala subito da «Il mio accesso» (un clic) e avvisa il vertice.', { when: fmtWhen(p.releaseAt!) }), urgent: true });
  const g = governanceGroup(p.tenantId, [p.proposedBy, p.targetId]);
  if (g.length) pushNotice({ tenantId: p.tenantId, userIds: g, event: 'role.proposed', title: mt('Richiesta sulle credenziali senza seconda persona: {name} propone di {what}', { name: actor.name, what }), body: mt('Nessuna seconda persona nell’organizzazione: attesa fino al {when}, la persona interessata può annullarla', { when: fmtWhen(p.releaseAt!) }), urgent: true });
}
function noticeBlocked(p: Proposal) {
  const actor = userById(p.proposedBy)!;
  const what = changeText(p.kind, userById(p.targetId)!.name, p.fromRole, p.toRole, p.adminTo);
  const g = governanceGroup(p.tenantId, [p.proposedBy, p.targetId]);
  if (g.length) pushNotice({ tenantId: p.tenantId, userIds: g, event: 'role.proposed', title: mt('Proposta senza chi possa confermarla: {name} propone di {what}', { name: actor.name, what }), body: mt('Nessuno può confermare ora: {why}. Resta in attesa finché un amministratore o un membro del vertice può confermarla', { why: p.blockedWhy }), urgent: true });
}
/**
 * Punto unico del mock (come `propose` del server): con chi conferma → in attesa; senza, ma con una seconda persona negli
 * ultimi 90 giorni o se l'interessata è lei stessa una seconda persona → in attesa (`waitingFor`); sulle credenziali →
 * ferma 72 ore (`releaseAt`); altrimenti il cambio vale subito con il periodo di attesa (`null`: lo applica chi chiama).
 */
function propose(me: { id: string; tenantId: string }, kind: Proposal['kind'], targetId: string, fromRole: string | null, toRole: string | null, adminTo: boolean | null, rationale: string | null, uncoveredAck = false): Proposal | null {
  if (confirmersOf(me.tenantId, me.id, targetId).length) return newProposal(me, kind, targetId, fromRole, toRole, adminTo, rationale, uncoveredAck);
  const blockedWhy = blockedWhyOf(me.tenantId, targetId);
  if (blockedWhy) return newProposal(me, kind, targetId, fromRole, toRole, adminTo, rationale, uncoveredAck, { blockedWhy });
  if (CREDENTIAL_KINDS.includes(kind)) return newProposal(me, kind, targetId, fromRole, toRole, adminTo, rationale, uncoveredAck, { releaseAt: new Date(Date.now() + WAITING_MS).toISOString() });
  return null;
}
/** auth-0.1.11: proposte in attesa sulla persona (dopo l'accesso: «qualcuno ha chiesto di reimpostare il tuo accesso»). */
function myCredentialRequests(userId: string) {
  return [...proposals.values()].filter((p) => p.targetId === userId && p.status === 'pending' && CREDENTIAL_KINDS.includes(p.kind));
}
/** Applica il cambio; con il periodo di attesa se nessuno poteva confermare e la persona acquista un ruolo di governo o il flag. */
function applyChange(actorId: string, kind: Proposal['kind'], targetId: string, from: string | null, to: string | null, adminTo: boolean | null, by: string[], via: 'two_person' | 'waiting_period') {
  const u = userById(targetId)!;
  const acc = accounts.get(targetId)!;
  const wasAdmin = acc.roles.includes('admin');
  if (kind === 'create') acc.status = acc.password ? 'active' : 'invited';
  if (kind === 'role' && to) {
    u.role = to;
    acc.roles = [to, ...(wasAdmin ? ['admin'] : [])];
    if (session?.userId === acc.userId) session = null;
  }
  if (kind === 'admin') {
    acc.roles = adminTo ? [...acc.roles.filter((r) => r !== 'admin'), 'admin'] : acc.roles.filter((r) => r !== 'admin');
    if (session?.userId === acc.userId) session = null;
  }
  const role = kind === 'admin' ? u.role : to ?? u.role;
  const gains = (kind === 'admin' && !!adminTo) || (kind !== 'admin' && isGov(role) && role !== from);
  const waitingUntil = via === 'waiting_period' && gains ? new Date(Date.now() + WAITING_MS).toISOString() : null;
  if (isGov(role) || acc.roles.includes('admin') || kind === 'admin') appointments.set(targetId, { at: new Date().toISOString(), waitingUntil, by });
  // T-216: chi propone la nomina ne è origine (la sola conferma no)
  recordOrigin(targetId, by[0], 'appointment');
  const what = changeText(kind, u.name, from, to, adminTo);
  const names = by.map((id) => userById(id)?.name ?? mt('una persona'));
  const how = via === 'two_person' ? mt('proposta da {a}, confermata da {b}', { a: names[0], b: names[1] }) : mt('decisa da {a} senza una seconda persona ammessa', { a: names[0] });
  const w = watchers(u.tenantId, [targetId]);
  if (w.length) {
    pushNotice({
      tenantId: u.tenantId, userIds: w, event: gains ? 'role.appointed' : 'role.revoked', title: `${gains ? mt('Nomina') : mt('Revoca')}: ${what}`,
      body: `${how[0].toUpperCase()}${how.slice(1)}.${waitingUntil ? ` ${mt('Fino ad allora la persona non prende decisioni che riducono la tutela e non approva.')}` : ''}`, urgent: !!waitingUntil,
    });
  }
  if (kind === 'role' && to) {
    pushNotice({ tenantId: u.tenantId, userIds: [u.id], event: 'user.role_changed', title: mt('Il tuo ruolo è cambiato: ora sei {role}', { role: ROLE_IT[to] ?? to }), body: mt('Al prossimo accesso vedi le attività e le schermate del ruolo nuovo.') });
  }
  void actorId;
  return { waitingUntil };
}
const ROLE_COUNTS = { decisionsReassigned: 0, decisionsLapsed: 0, tasksFlagged: 0, teamsLeft: 0, engagementsHandedOver: 0, engagementsSuspended: 0, approversRecomputed: 0 };

/** GET/POST /role-proposals: amministratori degli accessi e vertice, con un accesso vero. */
function confirmerOf(request: Request) {
  const s = activeSession();
  if (!s) {
    if (mockAuth.demoMode && userById(request.headers.get('X-Demo-User'))) return { error: fail(403, 'FORBIDDEN', mt('Le nomine si confermano con un accesso con e-mail e password')) };
    return { error: fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta')) };
  }
  s.lastSeen = Date.now();
  const me = userById(s.userId)!;
  if (!accounts.get(s.userId)!.roles.includes('admin') && me.role !== 'board') return { error: fail(403, 'FORBIDDEN', mt('Le proposte di nomina le vedono e le confermano gli amministratori degli accessi e il vertice')) };
  return { me, session: s };
}

export const authHandlers = [
  /* Backend di prima (senza accesso vero): /auth/* e /users non esistono. */
  http.all(`${API}/auth/*`, () => (mockAuth.legacy ? fail(404, 'NOT_FOUND', mt('Risorsa non trovata')) : undefined)),
  http.all(`${API}/users*`, () => (mockAuth.legacy ? fail(404, 'NOT_FOUND', mt('Risorsa non trovata')) : undefined)),
  /* Senza modalità dimostrativa gli utenti demo non esistono. */
  http.get(`${API}/demo-users`, () => (!mockAuth.legacy && !mockAuth.demoMode ? fail(404, 'NOT_FOUND', mt('Risorsa non trovata')) : undefined)),
  /* Modalità dimostrativa spenta: l'header X-Demo-User è rifiutato su ogni rotta, anche pubblica (auth-0.1.1 §8). */
  http.all(`${API}/*`, ({ request }) => {
    if (mockAuth.legacy || mockAuth.demoMode || request.headers.get('X-Demo-User') === null) return undefined;
    return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
  }),
  /* Password provvisoria: finché non è cambiata il server accetta solo /auth/*. */
  http.all(`${API}/*`, ({ request }) => {
    if (mockAuth.legacy || new URL(request.url).pathname.includes('/api/v1/auth/')) return undefined;
    const s = activeSession();
    if (s && accounts.get(s.userId)?.mustChangePassword) return fail(403, 'PASSWORD_CHANGE_REQUIRED', mt('Prima di continuare scegli una nuova password'));
    return undefined;
  }),
  /* Anti-CSRF: con la sessione vera, ogni richiesta che modifica deve rimandare il token della sessione. */
  http.all(`${API}/*`, async ({ request }) => {
    const path = new URL(request.url).pathname;
    if (mockAuth.legacy || !MUTATING.has(request.method) || PUBLIC.test(path)) return undefined;
    const s = activeSession();
    if (!s) return undefined;
    // auth-0.1.3: con una sessione valida anche setup/enable con la sfida chiedono il token (il login chiude la
    // sessione precedente, quindi nel primo accesso qui non si arriva)
    if (request.headers.get('X-CSRF-Token') !== s.csrf) return fail(403, 'CSRF_INVALID', mt('Richiesta non valida: ricarica la pagina e riprova'));
    return undefined;
  }),

  http.get(`${API}/auth/config`, () =>
    HttpResponse.json({ demoMode: mockAuth.demoMode, passwordPolicy: { minLength: 12, maxLength: MAX_LENGTH }, mfa: { available: true }, emailEnabled: mockAuth.emailEnabled }),
  ),

  // auth-0.1.12: preferenze di avviso (sempre le proprie; corpo stretto)
  http.get(`${API}/me/notification-preferences`, ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    return HttpResponse.json({ email: emailPrefs.get(u.id) ?? 'urgent', emailEnabled: mockAuth.emailEnabled, securityAlwaysSent: true });
  }),
  http.put(`${API}/me/notification-preferences`, async ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const keys = b && typeof b === 'object' ? Object.keys(b) : [];
    if (!b || keys.some((k) => k !== 'email') || !['urgent', 'daily', 'all', 'none'].includes(String(b.email))) return fail(400, 'VALIDATION_ERROR', mt('Scegli: urgent, daily, all oppure none'), { field: 'email' });
    emailPrefs.set(u.id, String(b.email));
    return HttpResponse.json({ email: b.email, emailEnabled: mockAuth.emailEnabled, securityAlwaysSent: true });
  }),

  http.get(`${API}/auth/session`, () => {
    const s = activeSession();
    if (!s) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    s.lastSeen = Date.now();
    return HttpResponse.json(sessionBody(s));
  }),

  http.post(`${API}/auth/login`, async ({ request }) => {
    const b = await body(request);
    if (typeof b.email !== 'string' || typeof b.password !== 'string' || !b.email.trim()) return fail(400, 'VALIDATION_ERROR', mt('Indica e-mail e password'));
    // auth-0.1.3: con molti accessi insieme il server mette in coda (il tempo in coda vale come ritardo)
    if (mockAuth.loginDelayMs > 0) await delay(mockAuth.loginDelayMs);
    const key = b.email.trim().toLowerCase();
    const f = fails.get(key) ?? { count: 0, lockedUntil: 0 };
    const now = Date.now();
    if (f.lockedUntil > now) return fail(429, 'TOO_MANY_ATTEMPTS', mt('Troppi tentativi'), { retryAfterSeconds: Math.ceil((f.lockedUntil - now) / 1000) });
    const acc = [...accounts.values()].find((a) => a.email === key);
    if (!acc || !acc.password || acc.password !== b.password) {
      f.count += 1;
      if (f.count >= MAX_FAILS) {
        f.count = 0;
        f.lockedUntil = now + LOCK_SECONDS * 1000;
        fails.set(key, f);
        return fail(429, 'TOO_MANY_ATTEMPTS', mt('Troppi tentativi'), { retryAfterSeconds: LOCK_SECONDS });
      }
      fails.set(key, f);
      return fail(401, 'INVALID_CREDENTIALS', mt('E-mail o password non corretti'));
    }
    fails.delete(key);
    session = null; // il login chiude l'eventuale sessione precedente
    if (acc.status === 'disabled') return fail(423, 'ACCOUNT_DISABLED', mt('Account disattivato'));
    if (acc.mfaEnabled) return HttpResponse.json({ status: 'mfa_required', challengeId: newChallenge(acc, 'mfa') });
    if (mfaRequiredOf(acc)) return HttpResponse.json({ status: 'mfa_setup_required', challengeId: newChallenge(acc, 'setup') });
    openSession(acc);
    return HttpResponse.json({ status: 'ok' });
  }),

  http.post(`${API}/auth/mfa/verify`, async ({ request }) => {
    const b = await body(request);
    const c = challengeFor(b.challengeId, 'mfa');
    if (!c) return fail(410, 'CHALLENGE_EXPIRED', mt('Il passaggio di accesso è scaduto'));
    if (c.fails >= MAX_FAILS) return fail(429, 'TOO_MANY_ATTEMPTS', mt('Troppi tentativi'), { retryAfterSeconds: Math.ceil((c.expires - Date.now()) / 1000) });
    const acc = accounts.get(c.userId)!;
    const code = normCode(b.code);
    const recovery = acc.recoveryCodes.findIndex((r) => normCode(r) === code);
    if (code !== MOCK_TOTP && recovery < 0) {
      c.fails += 1;
      // come il server: il quinto errore sulla stessa sfida risponde già 429
      if (c.fails >= MAX_FAILS) return fail(429, 'TOO_MANY_ATTEMPTS', mt('Troppi tentativi'), { retryAfterSeconds: Math.ceil((c.expires - Date.now()) / 1000) });
      return fail(401, 'INVALID_CODE', mt('Codice non valido'));
    }
    if (recovery >= 0) acc.recoveryCodes.splice(recovery, 1);
    challenges.delete(String(b.challengeId));
    // auth-0.1.13: l'accesso con un codice di recupero non vale per confermare le nomine
    openSession(acc, true, recovery < 0);
    return HttpResponse.json({ status: 'ok' });
  }),

  http.post(`${API}/auth/mfa/setup`, async ({ request }) => {
    const b = await body(request);
    let acc: Account | undefined;
    if (b.challengeId !== undefined) {
      const c = challengeFor(b.challengeId, 'setup');
      if (!c) return fail(410, 'CHALLENGE_EXPIRED', mt('Il passaggio di accesso è scaduto'));
      acc = accounts.get(c.userId);
    } else {
      const s = activeSession();
      if (!s) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
      acc = accounts.get(s.userId);
    }
    if (acc?.mfaEnabled) return fail(409, 'MFA_ALREADY_ENABLED', mt('Il secondo fattore è già attivo'));
    acc!.pendingSecret = SECRET;
    const label = encodeURIComponent(`AI Governance Hub:${acc!.email}`);
    return HttpResponse.json({ secret: SECRET, otpauthUri: `otpauth://totp/${label}?secret=${SECRET}&issuer=AI%20Governance%20Hub&algorithm=SHA1&digits=6&period=30` });
  }),

  http.post(`${API}/auth/mfa/enable`, async ({ request }) => {
    const b = await body(request);
    let acc: Account | undefined;
    const c = b.challengeId !== undefined ? challengeFor(b.challengeId, 'setup') : null;
    if (b.challengeId !== undefined) {
      if (!c) return fail(410, 'CHALLENGE_EXPIRED', mt('Il passaggio di accesso è scaduto'));
      acc = accounts.get(c.userId);
    } else {
      const s = activeSession();
      if (!s) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
      acc = accounts.get(s.userId);
      // auth-0.1.2: dalla sessione serve la password attuale (verificata prima del codice)
      if (typeof b.currentPassword !== 'string' || !b.currentPassword)
        return fail(400, 'VALIDATION_ERROR', mt('Per attivare il secondo fattore serve la password attuale'), { issues: [{ path: 'currentPassword', message: mt('obbligatoria per attivare il secondo fattore dalla sessione') }] });
      if (b.currentPassword !== acc?.password) return fail(400, 'INVALID_CURRENT_PASSWORD', mt('La password attuale non è corretta'));
    }
    if (acc?.mfaEnabled) return fail(409, 'MFA_ALREADY_ENABLED', mt('Il secondo fattore è già attivo'));
    if (!acc?.pendingSecret) return fail(409, 'MFA_SETUP_MISSING', mt('Prima genera la chiave'));
    if (normCode(b.code) !== MOCK_TOTP) return fail(401, 'INVALID_CODE', mt('Codice non valido'));
    acc.mfaEnabled = true;
    acc.pendingSecret = null;
    acc.recoveryCodes = codes();
    if (c) challenges.delete(String(b.challengeId));
    // con la sfida si apre la sessione; da «Il mio accesso» la sessione ruota (nuovo token anti-CSRF)
    openSession(acc, !!c, true);
    return HttpResponse.json({ recoveryCodes: acc.recoveryCodes });
  }),

  http.post(`${API}/auth/mfa/disable`, async ({ request }) => {
    const s = activeSession();
    if (!s) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const acc = accounts.get(s.userId)!;
    const b = await body(request);
    if (mfaRequiredOf(acc)) return fail(403, 'MFA_REQUIRED', mt('Per il tuo ruolo il secondo fattore è obbligatorio'));
    if (!acc.mfaEnabled) return fail(409, 'MFA_NOT_ENABLED', mt('Il secondo fattore non è attivo'));
    if (b.password !== acc.password) return fail(400, 'INVALID_CURRENT_PASSWORD', mt('La password attuale non è corretta'));
    // codice dell'app oppure codice di recupero
    const code = normCode(b.code);
    if (code !== MOCK_TOTP && !acc.recoveryCodes.some((r) => normCode(r) === code)) return fail(400, 'INVALID_CODE', mt('Codice non valido'));
    acc.mfaEnabled = false;
    acc.recoveryCodes = [];
    openSession(acc, false); // rotazione della sessione
    return new HttpResponse(null, { status: 204 });
  }),

  /* auth-0.1.3: conferma dell'identità per le azioni forti (non cambia sessione né token) */
  http.post(`${API}/auth/reauthenticate`, async ({ request }) => {
    const s = activeSession();
    if (!s) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const acc = accounts.get(s.userId)!;
    const b = await body(request);
    const f = currentPwFails.get(acc.userId) ?? { count: 0, lockedUntil: 0 };
    const now = Date.now();
    if (f.lockedUntil > now) return fail(429, 'TOO_MANY_ATTEMPTS', mt('Troppi tentativi'), { retryAfterSeconds: Math.ceil((f.lockedUntil - now) / 1000) });
    if (typeof b.password !== 'string' || !b.password) return fail(400, 'VALIDATION_ERROR', mt('Indica la password'), { issues: [{ path: 'password', message: mt('obbligatoria') }] });
    if (acc.mfaEnabled && (typeof b.code !== 'string' || !b.code)) return fail(400, 'VALIDATION_ERROR', mt('Serve anche il codice'), { issues: [{ path: 'code', message: mt('obbligatorio con il secondo fattore attivo') }] });
    const wrong = (code: string, message: string) => {
      f.count += 1;
      if (f.count >= MAX_FAILS) {
        f.count = 0;
        f.lockedUntil = now + LOCK_SECONDS * 1000;
        currentPwFails.set(acc.userId, f);
        return fail(429, 'TOO_MANY_ATTEMPTS', mt('Troppi tentativi'), { retryAfterSeconds: LOCK_SECONDS });
      }
      currentPwFails.set(acc.userId, f);
      return fail(400, code, message);
    };
    if (b.password !== acc.password) return wrong('INVALID_CURRENT_PASSWORD', mt('La password attuale non è corretta'));
    if (acc.mfaEnabled) {
      const code = normCode(b.code);
      const rec = acc.recoveryCodes.findIndex((r) => normCode(r) === code);
      if (code !== MOCK_TOTP && rec < 0) return wrong('INVALID_CODE', mt('Codice non valido'));
      if (rec >= 0) acc.recoveryCodes.splice(rec, 1);
      // auth-0.1.13: con il codice dell'app (non con un codice di recupero) la sessione ha provato il secondo fattore
      if (code === MOCK_TOTP) s.mfaProven = true;
    }
    currentPwFails.delete(acc.userId);
    s.authAt = Date.now();
    s.lastSeen = s.authAt;
    return HttpResponse.json({ recentAuthUntil: new Date(recentUntil(s)).toISOString() });
  }),

  /* auth-0.1.3: esci da tutti i dispositivi (questo browser riceve una sessione nuova) */
  http.post(`${API}/auth/logout-everywhere`, () => {
    const s = activeSession();
    if (!s) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const stale = requireRecent(s);
    if (stale) return stale;
    const closed = mockAuth.otherSessions;
    mockAuth.otherSessions = 0;
    openSession(accounts.get(s.userId)!, false);
    return HttpResponse.json({ sessionsClosed: closed });
  }),

  http.post(`${API}/auth/logout`, () => {
    session = null;
    return new HttpResponse(null, { status: 204 });
  }),

  http.post(`${API}/auth/password/forgot`, async ({ request }) => {
    const b = await body(request);
    if (typeof b.email !== 'string' || !b.email.includes('@')) return fail(400, 'VALIDATION_ERROR', mt('Indica un indirizzo e-mail'));
    // Sempre 204: non si rivela mai se l'indirizzo esiste. Come il server (auth-0.1.1): nessun collegamento
    // generato qui (non c'è l'invio delle e-mail); lo genera l'amministratore con POST /users/:id/invite.
    // auth-0.1.2: la richiesta compare all'amministratore in GET /users (resetRequestedAt).
    const acc = [...accounts.values()].find((a) => a.email === b.email!.toString().trim().toLowerCase());
    if (acc && acc.status === 'active') acc.resetRequestedAt = new Date().toISOString();
    return new HttpResponse(null, { status: 204 });
  }),

  http.get(`${API}/auth/password/token/:token`, ({ params }) => {
    const t = tokens.get(String(params.token));
    if (!t) return fail(404, 'NOT_FOUND', mt('Collegamento non valido'));
    if (t.expiresAt < Date.now()) return fail(410, 'TOKEN_EXPIRED', mt('Collegamento scaduto'), { purpose: t.purpose });
    const activationCode = t.code ? { required: true, via: t.code.holderId ? 'proposer' : 'email', holderName: userById(t.code.holderId)?.name ?? null } : null;
    return HttpResponse.json({ purpose: t.purpose, email: accounts.get(t.userId)!.email, expiresAt: new Date(t.expiresAt).toISOString(), activationCode });
  }),

  http.post(`${API}/auth/password/reset`, async ({ request }) => {
    const b = await body(request);
    const t = typeof b.token === 'string' ? tokens.get(b.token) : undefined;
    if (!t) return fail(404, 'NOT_FOUND', mt('Collegamento non valido'));
    if (t.expiresAt < Date.now()) return fail(410, 'TOKEN_EXPIRED', mt('Collegamento scaduto'), { purpose: t.purpose });
    const acc = accounts.get(t.userId)!;
    // auth-0.1.18: il collegamento da solo non apre l'account (testi come in backend/src/routes/auth.ts)
    if (t.code) {
      const where = t.code.holderId ? mt('te lo dà di persona chi ha proposto la tua nomina (non chi ti ha consegnato il collegamento)') : mt('è arrivato per e-mail al tuo indirizzo');
      if (typeof b.activationCode !== 'string' || !b.activationCode.trim())
        return fail(400, 'ACTIVATION_CODE_REQUIRED', mt('Per questo collegamento serve anche il codice di attivazione: {where}. Il collegamento da solo non basta.', { where }), { via: t.code.holderId ? 'proposer' : 'email' });
      if (!t.code.value || normCode(b.activationCode) !== normCode(t.code.value)) {
        t.code.failures += 1;
        if (t.code.failures >= 5) {
          tokens.delete(String(b.token));
          return fail(409, 'ACTIVATION_CODE_LOCKED', mt('Troppi codici di attivazione sbagliati: il collegamento è stato annullato. Serve una nuova consegna (collegamento e codice nuovi) chiesta da chi amministra gli accessi e confermata da una seconda persona.'));
        }
        return fail(400, 'ACTIVATION_CODE_INVALID', mt('Il codice di attivazione non è giusto: controlla le lettere e i numeri ({where}). Tentativi rimasti: {n}.', { where, n: 5 - t.code.failures }), { attemptsLeft: 5 - t.code.failures });
      }
    }
    const reasons = weakReasons(b.newPassword, acc);
    if (reasons.length) return fail(400, 'WEAK_PASSWORD', mt('Password troppo debole'), { reasons });
    acc.password = String(b.newPassword);
    if (acc.status === 'invited') acc.status = 'active';
    acc.mustChangePassword = false;
    acc.resetRequestedAt = null;
    handoverPending.delete(acc.userId); // auth-0.1.16: collegamento nuovo usato
    for (const [k, t2] of tokens) if (t2.userId === acc.userId) tokens.delete(k);
    if (session?.userId === acc.userId) session = null; // chiude le sessioni aperte
    return new HttpResponse(null, { status: 204 });
  }),

  http.post(`${API}/auth/password/change`, async ({ request }) => {
    const s = activeSession();
    if (!s) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const acc = accounts.get(s.userId)!;
    const b = await body(request);
    if (b.currentPassword !== acc.password) return fail(400, 'INVALID_CURRENT_PASSWORD', mt('La password attuale non è corretta'));
    if (b.newPassword === acc.password) return fail(400, 'WEAK_PASSWORD', mt('Password non valida'), { reasons: ['SAME_AS_CURRENT'] });
    const reasons = weakReasons(b.newPassword, acc);
    if (reasons.length) return fail(400, 'WEAK_PASSWORD', mt('Password troppo debole'), { reasons });
    acc.password = String(b.newPassword);
    acc.mustChangePassword = false;
    acc.resetRequestedAt = null;
    openSession(acc, false); // rotazione della sessione
    return new HttpResponse(null, { status: 204 });
  }),

  /* ---------- Amministrazione degli accessi ---------- */
  http.get(`${API}/users`, ({ request }) => {
    const r = adminOf(request);
    if (r.error) return r.error;
    return HttpResponse.json(
      USERS.filter((u) => u.tenantId === r.me.tenantId).map((u) => {
        const a = accounts.get(u.id)!;
        const p = pendingFor(u.id);
        const app = appointments.get(u.id);
        return {
          id: u.id, name: u.name, email: a.email, roles: a.roles, status: a.status, mfaEnabled: a.mfaEnabled, lastLoginAt: a.lastLoginAt, resetRequestedAt: a.resetRequestedAt,
          governance: isGov(u.role) || a.roles.includes('admin'),
          lastOfRole: lastOf(u) ? { role: u.role } : null,
          pendingProposal: p ? { id: p.id, kind: p.kind, toRole: p.toRole, adminTo: p.adminTo, proposedAt: p.proposedAt, proposedByName: userById(p.proposedBy)?.name ?? '' } : null,
          // auth-0.1.11 (0.10.2): solo per chi ha una nomina di governo o il flag di amministratore
          roleSince: app && (isGov(u.role) || a.roles.includes('admin')) ? app.at : null,
          waitingUntil: app?.waitingUntil && Date.parse(app.waitingUntil) > Date.now() ? app.waitingUntil : null,
          // auth-0.1.15/0.1.16
          emailConfirmed: emailConfirmed.has(u.id),
          credentialsHandoverPending: isStrict(u.tenantId) && handoverPending.has(u.id),
          credentialsHeldBy: isGov(u.role) || a.roles.includes('admin') ? [...new Set(credentialOrigins(u.id).map((o) => userById(o.by)?.name ?? ''))] : null,
          originWarning: originWarningOf(u.id),
        };
      }),
    );
  }),

  /* auth-0.1.9: persona nuova con invito */
  http.post(`${API}/users`, async ({ request }) => {
    const r = adminOf(request);
    if (r.error) return r.error;
    const b = await body(request);
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    const role = typeof b.role === 'string' ? b.role : '';
    if (name.length < 2 || name.length > 120) return fail(400, 'VALIDATION_ERROR', mt('Il nome deve avere da 2 a 120 caratteri'), { field: 'name' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400, 'VALIDATION_ERROR', mt('Indirizzo e-mail non valido'), { field: 'email' });
    if (!ASSIGNABLE.includes(role)) return fail(400, 'VALIDATION_ERROR', mt('Ruolo non valido'), { field: 'role' });
    const stale = requireRecent(r.session);
    if (stale) return stale;
    // stesso messaggio in ogni caso: non si rivela se l'indirizzo esiste altrove
    if ([...accounts.values()].some((a) => a.email.toLowerCase() === email))
      return fail(409, 'EMAIL_NOT_AVAILABLE', mt('Questo indirizzo e-mail non si può usare per un nuovo accesso: usa un altro indirizzo, oppure cerca la persona nell’elenco se fa già parte dell’organizzazione'));
    const limited = rateLimited(r.me.id);
    if (limited) return limited;
    const uid = `20000000-0000-4000-8000-${String(900000000000 + USERS.length).padStart(12, '0')}`;
    const jobTitle = typeof b.jobTitle === 'string' && b.jobTitle.trim() ? b.jobTitle.trim() : null;
    USERS.push({ id: uid, name, role, jobTitle, tenantId: r.me.tenantId, tenantName: r.me.tenantName });
    const acc: Account = { userId: uid, email, password: null, status: 'invited', roles: [role], mfaEnabled: false, mfaRequired: false, recoveryCodes: [], pendingSecret: null, mustChangePassword: false, lastLoginAt: null, resetRequestedAt: null };
    accounts.set(uid, acc);
    invitesIssued.push({ by: r.me.id, at: Date.now() });
    recordOrigin(uid, r.me.id, 'create');
    const view = { id: uid, name, email, roles: [role], jobTitle, status: 'invited', mfaEnabled: false, lastLoginAt: null, resetRequestedAt: null };
    const origin = new URL(request.url).origin;
    // auth-0.1.10: ruolo di governo → proposta; il collegamento lo vede solo chi conferma (solo con la doppia conferma accesa)
    if (isGov(role) && isStrict(r.me.tenantId)) {
      acc.status = 'pending_confirmation';
      const p = propose(r.me, 'create', uid, null, role, null, null);
      if (p) return HttpResponse.json({ user: { ...view, status: 'pending_confirmation' }, proposal: proposalView(p), link: null, expiresAt: null, purpose: 'invite', deliveredTo: 'confirmer', mfaRequired: true, originWarning: originWarningOf(r.me.id) }, { status: 201 });
      // auth-0.1.11 (T-218): senza seconda persona il ruolo vale con il periodo di attesa, ma il collegamento NON torna a chi
      // propone: richiesta di collegamento ferma 72 ore, annullabile, con avviso al gruppo di governo
      const { waitingUntil } = applyChange(r.me.id, 'create', uid, null, role, null, [r.me.id], 'waiting_period');
      const inv = propose(r.me, 'invite', uid, role, role, null, null);
      return HttpResponse.json({ user: view, proposal: inv ? proposalView(inv) : null, link: null, expiresAt: null, purpose: 'invite', deliveredTo: 'confirmer', waitingUntil, noSecondPerson: true, mfaRequired: true, originWarning: originWarningOf(r.me.id) }, { status: 201 });
    }
    recordOrigin(uid, r.me.id, 'invite');
    const t = issueToken(uid, 'invite', origin);
    return HttpResponse.json({ user: view, proposal: null, link: t.link, expiresAt: t.expiresAt, purpose: 'invite', deliveredTo: 'inviter', mfaRequired: mfaRequiredOf(acc), originWarning: originWarningOf(r.me.id) }, { status: 201 });
  }),

  /* auth-0.1.9: cambio di ruolo dal punto unico */
  http.post(`${API}/users/:id/role`, async ({ request, params }) => {
    const r = adminOf(request);
    if (r.error) return r.error;
    const acc = targetOf(r.me, params.id);
    if (!acc) return fail(404, 'NOT_FOUND', mt('Utente non trovato'));
    const b = await body(request);
    const to = typeof b.role === 'string' ? b.role : '';
    if (!ASSIGNABLE.includes(to)) return fail(400, 'VALIDATION_ERROR', mt('Ruolo non valido'), { field: 'role' });
    if (typeof b.rationale !== 'string' || b.rationale.trim().length < 10) return fail(400, 'VALIDATION_ERROR', mt('La motivazione deve avere almeno 10 caratteri'), { field: 'rationale' });
    if (acc.userId === r.me.id) return fail(409, 'CANNOT_CHANGE_OWN_ROLE', mt('Non puoi cambiare il tuo ruolo'));
    const stale = requireRecent(r.session);
    if (stale) return stale;
    const u = userById(acc.userId)!;
    const from = u.role;
    if (from === to) return fail(409, 'ROLE_UNCHANGED', mt('Ha già questo ruolo'));
    if (acc.status === 'disabled') return fail(409, 'USER_DISABLED', mt('La persona è disattivata'));
    if (from === 'caio' && !USERS.some((x) => x.id !== u.id && x.tenantId === u.tenantId && x.role === 'caio' && accounts.get(x.id)?.status !== 'disabled'))
      return fail(409, 'LAST_CAIO', mt('{name} è l’unico CAIO attivo: prima nomina un altro CAIO, poi cambia il ruolo', { name: u.name }));
    if (to === 'auditor') {
      const owned = [...db.systems.values()].filter((s) => s.tenantId === u.tenantId && s.listItem.ownerId === u.id && !['retired', 'dismissed'].includes(String(s.listItem.lifecycleStatus)));
      if (owned.length)
        return fail(409, 'ROLE_CHANGE_BLOCKED', mt('Un auditor non può essere responsabile di impieghi (SoD-AUD-6): prima affida ad altri {list}', { list: owned.map((s) => s.listItem.name).join(', ') }), {
          systems: owned.map((s) => ({ code: s.listItem.code, name: s.listItem.name })),
        });
    }
    // auth-0.1.10, regola 5: togliere l'ultimo del vertice o l'ultimo auditor chiede la conferma esplicita
    const ack = b.acknowledgeUncovered === true;
    const uncovered = lastOf(u);
    if (uncovered && !ack) {
      const text = u.role === 'board' ? mt('{name} è l’ultimo membro del vertice attivo: se procedi {uncovered}.', { name: u.name, uncovered }) : mt('{name} è l’ultimo auditor attivo: se procedi {uncovered}.', { name: u.name, uncovered });
      return fail(409, 'LAST_OF_ROLE_WARNING', `${text} ${mt('Per procedere conferma con «acknowledgeUncovered»: true.')}`, { role: u.role, uncovered });
    }
    if (pendingFor(u.id)) return fail(409, 'ROLE_PROPOSAL_PENDING', mt('C’è già una proposta in attesa per {name}: confermala, respingila o annullala prima', { name: u.name }));
    const rationale = String(b.rationale).trim();
    const hadSession = session?.userId === acc.userId;
    if ((isGov(from) || isGov(to)) && isStrict(u.tenantId)) {
      const p = propose(r.me, 'role', u.id, from, to, null, rationale, ack);
      if (p) return HttpResponse.json({ status: 'pending_confirmation', proposal: proposalView(p), originWarning: originWarningOf(r.me.id) }, { status: 202 });
      const { waitingUntil } = applyChange(r.me.id, 'role', u.id, from, to, null, [r.me.id], 'waiting_period');
      const credentialHandover = gainsOf({ kind: 'role', fromRole: from, toRole: to, adminTo: null }) ? handoverOnGain(u.id, null, new URL(request.url).origin) : null;
      return HttpResponse.json({ status: 'applied', userId: u.id, from, to, waitingUntil, noSecondPerson: true, sessionsClosed: hadSession ? 1 : 0, mfaRequired: mfaRequiredOf(acc), ...ROLE_COUNTS, credentialHandover, originWarning: originWarningOf(r.me.id) });
    }
    u.role = to;
    acc.roles = [to, ...(acc.roles.includes('admin') ? ['admin'] : [])];
    let sessionsClosed = 0;
    if (hadSession) { session = null; sessionsClosed = 1; }
    recordOrigin(u.id, r.me.id, 'appointment');
    pushNotice({ tenantId: u.tenantId, userIds: [u.id], event: 'user.role_changed', title: mt('Il tuo ruolo è cambiato: ora sei {role}', { role: ROLE_IT[to] ?? to }), body: mt('Lo ha cambiato {name}. Motivo: {why} Al prossimo accesso vedi le attività e le schermate del ruolo nuovo.', { name: r.me.name, why: rationale }) });
    return HttpResponse.json({ status: 'applied', direct: !isStrict(u.tenantId) || undefined, userId: u.id, from, to, sessionsClosed, mfaRequired: mfaRequiredOf(acc), ...ROLE_COUNTS, credentialHandover: null, originWarning: originWarningOf(r.me.id) });
  }),

  /* auth-0.1.10: dare o togliere l'amministrazione degli accessi */
  http.post(`${API}/users/:id/admin`, async ({ request, params }) => {
    const r = adminOf(request);
    if (r.error) return r.error;
    const acc = targetOf(r.me, params.id);
    if (!acc) return fail(404, 'NOT_FOUND', mt('Utente non trovato'));
    const b = await body(request);
    if (typeof b.admin !== 'boolean') return fail(400, 'VALIDATION_ERROR', mt('Indica se dare o togliere l’amministrazione'), { field: 'admin' });
    if (typeof b.rationale !== 'string' || !b.rationale.trim()) return fail(400, 'VALIDATION_ERROR', mt('Serve una motivazione'), { field: 'rationale' });
    const u = userById(acc.userId)!;
    if (acc.userId === r.me.id) return fail(409, 'CANNOT_CHANGE_OWN_ROLE', mt('Non puoi cambiare la tua amministrazione degli accessi: chiedi a un altro amministratore'));
    const stale = requireRecent(r.session);
    if (stale) return stale;
    if (acc.status === 'disabled') return fail(409, 'USER_DISABLED', mt('Riattiva la persona prima di cambiarle l’amministrazione'));
    if (acc.status === 'pending_confirmation') return fail(409, 'NO_ACCOUNT', mt('{name} non ha ancora un accesso: invitala prima di darle l’amministrazione', { name: u.name }));
    if (acc.roles.includes('admin') === b.admin) return fail(409, 'ADMIN_UNCHANGED', b.admin ? mt('{name} amministra già gli accessi', { name: u.name }) : mt('{name} non amministra gli accessi', { name: u.name }));
    if (!b.admin && !USERS.some((x) => x.id !== u.id && x.tenantId === u.tenantId && accounts.get(x.id)?.roles.includes('admin') && accounts.get(x.id)?.status === 'active'))
      return fail(409, 'LAST_ADMIN', mt('{name} è l’unico amministratore degli accessi: prima nominane un altro', { name: u.name }));
    if (pendingFor(u.id)) return fail(409, 'ROLE_PROPOSAL_PENDING', mt('C’è già una proposta in attesa per {name}: confermala, respingila o annullala prima', { name: u.name }));
    // auth-0.1.20: doppia conferma spenta → effetto immediato
    if (!isStrict(u.tenantId)) {
      acc.roles = b.admin ? [...acc.roles.filter((x) => x !== 'admin'), 'admin'] : acc.roles.filter((x) => x !== 'admin');
      if (session?.userId === acc.userId) session = null;
      recordOrigin(u.id, r.me.id, 'appointment');
      return HttpResponse.json({ status: 'applied', direct: true, userId: u.id, admin: b.admin, originWarning: null });
    }
    const p = propose(r.me, 'admin', u.id, u.role, u.role, b.admin, b.rationale.trim());
    if (p) return HttpResponse.json({ status: 'pending_confirmation', proposal: proposalView(p), originWarning: originWarningOf(r.me.id) }, { status: 202 });
    const { waitingUntil } = applyChange(r.me.id, 'admin', u.id, u.role, u.role, b.admin, [r.me.id], 'waiting_period');
    const credentialHandover = b.admin ? handoverOnGain(u.id, null, new URL(request.url).origin) : null;
    return HttpResponse.json({ status: 'applied', userId: u.id, admin: b.admin, waitingUntil, noSecondPerson: true, credentialHandover, originWarning: originWarningOf(r.me.id) });
  }),

  /* auth-0.1.10: proposte di nomina */
  http.get(`${API}/role-proposals`, ({ request }) => {
    const r = confirmerOf(request);
    if (r.error) return r.error;
    expireProposals();
    const since = Date.now() - 30 * 86_400_000;
    const items = [...proposals.values()]
      .filter((p) => p.tenantId === r.me.tenantId && (p.status === 'pending' || (p.decidedAt && Date.parse(p.decidedAt) > since)))
      .sort((a, b) => (a.status === 'pending' ? 0 : 1) - (b.status === 'pending' ? 0 : 1) || b.proposedAt.localeCompare(a.proposedAt))
      .map((p) => proposalView(p, r.me.id));
    return HttpResponse.json({ items });
  }),
  http.post(`${API}/role-proposals/:id/confirm`, async ({ request, params }) => {
    const r = confirmerOf(request);
    if (r.error) return r.error;
    // auth-0.1.11: chi conferma ha il secondo fattore attivo (ROLE_CONFIRM_REQUIRE_MFA)
    if (mockAuth.confirmRequiresMfa && !accounts.get(r.me.id)!.mfaEnabled)
      return fail(403, 'MFA_REQUIRED_TO_CONFIRM', mt('Per confermare le nomine e le credenziali di chi governa serve il secondo fattore: attivalo da «Il mio accesso» › «Secondo fattore» (app di autenticazione), poi accedi di nuovo e conferma'), { how: mt('POST /auth/mfa/setup, poi POST /auth/mfa/enable') });
    // auth-0.1.13: non basta il secondo fattore sull'account, la SESSIONE deve averlo provato
    if (mockAuth.confirmRequiresMfa && r.session && !r.session.mfaProven)
      return fail(403, 'MFA_REQUIRED_TO_CONFIRM', mt('Per confermare serve una sessione che ha provato il codice dell’app: conferma con password e codice'), { reason: 'session_without_mfa', how: mt('POST /auth/reauthenticate con password e codice') });
    const stale = requireRecent(r.session);
    if (stale) return stale;
    expireProposals();
    const p = proposals.get(String(params.id));
    if (!p || p.tenantId !== r.me.tenantId) return fail(404, 'NOT_FOUND', mt('Proposta non trovata'));
    const b = await body(request);
    const note = typeof b.rationale === 'string' && b.rationale.trim() ? b.rationale.trim() : null;
    if (p.status !== 'pending') return fail(409, 'ROLE_PROPOSAL_DECIDED', p.status === 'expired' ? mt('La proposta è scaduta: se serve ancora, falla di nuovo') : mt('La proposta è già stata decisa'));
    if (r.me.id === p.targetId) return fail(403, 'FORBIDDEN', mt('La persona interessata non conferma la propria nomina'));
    const admitted = confirmersOf(p.tenantId, p.proposedBy, p.targetId);
    const origin = new URL(request.url).origin;
    let released = false;
    if (r.me.id === p.proposedBy) {
      // T-218: dopo l'attesa chi ha proposto libera la richiesta sulle credenziali e ne diventa origine
      if (!p.releaseAt) return fail(403, 'FORBIDDEN', mt('Chi propone non conferma: serve una seconda persona'));
      if (Date.now() < Date.parse(p.releaseAt))
        return fail(403, 'ROLE_RELEASE_NOT_YET', mt('Nessuna seconda persona può confermare: la richiesta si libera il {when}, se la persona interessata non la annulla', { when: fmtWhen(p.releaseAt) }), { releaseAt: p.releaseAt });
      if (admitted.length) return fail(403, 'FORBIDDEN', mt('Ora c’è una seconda persona che può confermare ({list}): conferma lei', { list: admitted.map((c) => c.name).join(', ') }));
      released = true;
    } else if (!admitted.some((c) => c.id === r.me.id)) return fail(403, 'FORBIDDEN', mt('Conferma un altro amministratore degli accessi o un membro del vertice, non legato per origine a chi propone o alla persona interessata'));
    // auth-0.1.21: chi ha proposto ha una richiesta di disattivazione in attesa → sospesa
    if (disablePendingFor(p.proposedBy)) return fail(409, 'ROLE_PROPOSER_DISABLE_PENDING', DISABLE_PENDING_TEXT());
    // auth-0.1.19: chi ha proposto non è più attivo → la proposta è decaduta
    if (accounts.get(p.proposedBy)?.status === 'disabled') {
      p.status = 'cancelled';
      return fail(409, 'ROLE_PROPOSER_GONE', mt('Chi ha fatto questa proposta non è più attivo: la proposta è decaduta'));
    }
    const target = userById(p.targetId)!;
    if (p.kind === 'role' && target.role !== p.fromRole) return fail(409, 'ROLE_PROPOSAL_STALE', mt('Il ruolo di {name} è cambiato dopo la proposta: serve una proposta nuova', { name: target.name }));
    p.status = released ? 'released' : 'confirmed';
    p.decidedBy = released ? null : r.me.id;
    p.releasedTo = released ? r.me.id : null;
    p.decidedAt = new Date().toISOString();
    p.decisionRationale = note;
    if (released) recordOrigin(p.targetId, r.me.id, 'recovery_after_wait');
    if (p.kind === 'mfa_reset') {
      const acc = accounts.get(p.targetId)!;
      acc.mfaEnabled = false;
      acc.recoveryCodes = [];
      acc.pendingSecret = null;
      if (session?.userId === acc.userId) session = null;
    }
    // auth-0.1.18/0.1.19: disattivazione e riattivazione di chi governa, alla conferma
    if (p.kind === 'disable' || p.kind === 'enable') {
      const acc = accounts.get(p.targetId)!;
      if (p.kind === 'disable') {
        acc.status = 'disabled';
        onUserDisabled(acc.userId, r.me.id);
        for (const [k, t] of tokens) if (t.userId === acc.userId) tokens.delete(k);
        if (session?.userId === acc.userId) session = null;
        noticeGovernanceDisabled(p.tenantId, p.targetId, r.me.id, true);
      } else {
        acc.status = acc.password ? 'active' : 'invited';
        onUserEnabled(acc.userId, r.me.id);
      }
      return HttpResponse.json({ proposal: proposalView(p), waitingUntil: null, credentialHandover: null, roleChange: null });
    }
    let waitingUntil: string | null = null;
    // auth-0.1.16: la nota si calcola prima dell'azzeramento (dopo, chi conferma è a sua volta origine)
    const gains = gainsOf(p);
    if (!['invite', 'mfa_reset'].includes(p.kind)) waitingUntil = applyChange(r.me.id, p.kind, p.targetId, p.fromRole, p.toRole, p.adminTo, [p.proposedBy, r.me.id], 'two_person').waitingUntil;
    const credentialHandover = gains ? handoverOnGain(p.targetId, r.me.id, origin, p) : null;
    const out: Record<string, unknown> = {
      proposal: proposalView(p), waitingUntil, credentialHandover,
      roleChange: p.kind === 'role' ? { userId: p.targetId, from: p.fromRole, to: p.toRole, sessionsClosed: 0, mfaRequired: false, ...ROLE_COUNTS } : null,
    };
    if (p.kind === 'create' || p.kind === 'invite') {
      const acc = accounts.get(p.targetId)!;
      const purpose = acc.password ? 'reset' : 'invite';
      if (released) {
        // solo le proposte liberate dopo l'attesa danno il collegamento a chi le ha fatte, senza codice
        const t = issueToken(p.targetId, purpose, origin);
        Object.assign(out, { link: t.link, expiresAt: t.expiresAt, purpose, deliveredTo: 'proposer_after_wait' });
      } else {
        // auth-0.1.19: collegamento a chi conferma e codice di attivazione a chi propone
        recordOrigin(p.targetId, r.me.id, 'link_delivered');
        const d = splitDelivery(p.targetId, purpose, r.me.id, origin, p);
        Object.assign(out, { link: d.link, expiresAt: d.expiresAt, purpose, deliveredTo: 'confirmer', credentialHandover: { reset: false, ...d, sessionsClosed: 0, heldBy: [] } });
      }
    }
    return HttpResponse.json(out);
  }),
  http.post(`${API}/role-proposals/:id/reject`, async ({ request, params }) => {
    const r = confirmerOf(request);
    if (r.error) return r.error;
    const stale = requireRecent(r.session);
    if (stale) return stale;
    const p = proposals.get(String(params.id));
    if (!p || p.tenantId !== r.me.tenantId) return fail(404, 'NOT_FOUND', mt('Proposta non trovata'));
    const b = await body(request);
    if (p.status !== 'pending') return fail(409, 'ROLE_PROPOSAL_DECIDED', mt('La proposta è già stata decisa'));
    const byProposer = r.me.id === p.proposedBy;
    if (!byProposer && !confirmersOf(p.tenantId, p.proposedBy, p.targetId).some((c) => c.id === r.me.id))
      return fail(403, 'FORBIDDEN', mt('Respinge la proposta la seconda persona ammessa; chi l’ha fatta la può annullare'));
    p.status = byProposer ? 'cancelled' : 'rejected';
    p.decidedBy = byProposer ? null : r.me.id;
    p.decidedAt = new Date().toISOString();
    p.decisionRationale = typeof b.rationale === 'string' && b.rationale.trim() ? b.rationale.trim() : null;
    // una persona nuova mai confermata resta non attiva
    const what = changeText(p.kind, userById(p.targetId)!.name, p.fromRole, p.toRole, p.adminTo);
    if (!byProposer) pushNotice({ tenantId: p.tenantId, userIds: [p.proposedBy], event: 'role.proposal_rejected', title: mt('Proposta respinta: {what}', { what }), body: p.decisionRationale ? mt('Motivo: {why}', { why: p.decisionRationale }) : null });
    return HttpResponse.json({ proposal: proposalView(p) });
  }),

  /* auth-0.1.11 (T-218): la persona interessata (o chi ha proposto) annulla con un clic */
  http.post(`${API}/role-proposals/:id/cancel`, async ({ params, request }) => {
    const s = activeSession();
    if (!s) return mockAuth.demoMode && userById(request.headers.get('X-Demo-User')) ? fail(403, 'FORBIDDEN', mt('Si annulla con un accesso con e-mail e password')) : fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    s.lastSeen = Date.now();
    expireProposals();
    const p = proposals.get(String(params.id));
    if (!p || (p.targetId !== s.userId && p.proposedBy !== s.userId)) return fail(404, 'NOT_FOUND', mt('Proposta non trovata'));
    if (p.status !== 'pending') return fail(409, 'ROLE_PROPOSAL_DECIDED', p.status === 'expired' ? mt('La proposta è scaduta: se serve ancora, falla di nuovo') : mt('La proposta è già stata decisa'));
    const b = await body(request);
    p.status = 'cancelled';
    p.decidedAt = new Date().toISOString();
    p.decisionRationale = typeof b.rationale === 'string' && b.rationale.trim() ? b.rationale.trim() : null;
    if (p.targetId === s.userId) {
      const me = userById(s.userId)!;
      const what = changeText(p.kind, me.name, p.fromRole, p.toRole, p.adminTo);
      pushNotice({ tenantId: p.tenantId, userIds: [p.proposedBy, ...governanceGroup(p.tenantId, [p.proposedBy, s.userId])], event: 'role.proposal_cancelled_by_target', title: mt('{name} ha annullato la richiesta: {what}', { name: me.name, what }), body: mt('La persona interessata dice di non averla chiesta: verificate chi l’ha fatta e perché.'), urgent: true });
    }
    return HttpResponse.json({ proposal: proposalView(p) });
  }),
  http.get(`${API}/me/credential-requests`, ({ request }) => {
    const s = activeSession();
    if (!s) return mockAuth.demoMode && userById(request.headers.get('X-Demo-User')) ? fail(403, 'FORBIDDEN', mt('Serve un accesso con e-mail e password')) : fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    expireProposals();
    return HttpResponse.json({ items: myCredentialRequests(s.userId).map((p) => ({ ...proposalView(p), canCancel: true })) });
  }),

  http.post(`${API}/users/:id/invite`, ({ request, params }) => {
    const r = adminOf(request);
    if (r.error) return r.error;
    const acc = targetOf(r.me, params.id);
    if (!acc) return fail(404, 'NOT_FOUND', mt('Utente non trovato'));
    // auth-0.1.3: la propria password si cambia da «Il mio accesso»
    if (acc.userId === r.me.id) return fail(409, 'CANNOT_INVITE_SELF', mt('Non puoi invitare te stesso: cambia la password da «Il mio accesso»'));
    if (acc.status === 'disabled') return fail(409, 'USER_DISABLED', mt('Riattiva l’utente prima di invitarlo'));
    const stale = requireRecent(r.session);
    if (stale) return stale;
    const limited = rateLimited(r.me.id);
    if (limited) return limited;
    const u = userById(acc.userId)!;
    // auth-0.1.10: per un ruolo di governo (o un amministratore) il collegamento lo vede chi conferma (doppia conferma accesa)
    if ((isGov(u.role) || acc.roles.includes('admin')) && isStrict(u.tenantId)) {
      if (pendingFor(u.id)) return fail(409, 'ROLE_PROPOSAL_PENDING', mt('C’è già una proposta in attesa per {name}: confermala, respingila o annullala prima', { name: u.name }));
      // auth-0.1.11 (T-218): mai il collegamento a chi lo chiede, nemmeno senza seconda persona
      invitesIssued.push({ by: r.me.id, at: Date.now() });
      const p = propose(r.me, 'invite', u.id, u.role, u.role, null, null)!;
      return HttpResponse.json({ status: 'pending_confirmation', proposal: proposalView(p), link: null, deliveredTo: 'confirmer', activationCode: { via: 'proposer', holder: 'you' } });
    }
    invitesIssued.push({ by: r.me.id, at: Date.now() });
    handoverPending.delete(acc.userId);
    recordOrigin(acc.userId, r.me.id, acc.password ? 'credential_reset' : 'invite');
    // con una password già scelta il collegamento è di reimpostazione (1 ora), altrimenti d'invito (72 ore)
    return HttpResponse.json(issueToken(acc.userId, acc.password ? 'reset' : 'invite', new URL(request.url).origin));
  }),

  http.post(`${API}/users/:id/disable`, ({ request, params }) => {
    const r = adminOf(request);
    if (r.error) return r.error;
    const acc = targetOf(r.me, params.id);
    if (!acc) return fail(404, 'NOT_FOUND', mt('Utente non trovato'));
    if (acc.userId === r.me.id) return fail(409, 'CANNOT_DISABLE_SELF', mt('Non puoi disattivare il tuo stesso account'));
    const stale = requireRecent(r.session);
    if (stale) return stale;
    // auth-0.1.10: la disattivazione non si blocca; se era l'ultimo del vertice o l'ultimo auditor, avviso urgente
    const du = userById(acc.userId)!;
    // auth-0.1.18: con la doppia conferma accesa, chi governa o amministra si disattiva alla conferma; le sessioni si chiudono subito
    if ((isGov(du.role) || acc.roles.includes('admin')) && isStrict(du.tenantId) && acc.password) {
      if (pendingFor(du.id)) return fail(409, 'ROLE_PROPOSAL_PENDING', mt('C’è già una proposta in attesa per {name}: confermala, respingila o annullala prima', { name: du.name }));
      const recent = disableRequests.filter((x) => x.targetId === du.id && Date.now() - x.at < 86_400_000).length;
      if (recent >= 5) {
        return HttpResponse.json(
          { error: { code: 'DISABLE_REQUEST_LIMIT', message: mt('Per {name} ci sono già 5 richieste di disattivazione non confermate nelle ultime 24 ore: fai confermare quella in attesa.', { name: du.name }), details: { scope: 'target', limit: 5, windowHours: 24, retryAfterSeconds: 3600 } } },
          { status: 429, headers: { 'Retry-After': '3600' } },
        );
      }
      const already = recent > 0;
      disableRequests.push({ targetId: du.id, at: Date.now() });
      const hadSession = session?.userId === acc.userId;
      if (hadSession) session = null;
      const p = propose(r.me, 'disable', du.id, du.role, du.role, null, null)!;
      return HttpResponse.json({ status: 'pending_confirmation', proposal: proposalView(p), sessionsClosed: hadSession ? 1 : 0, sessionsAlreadySuspended: already }, { status: 202 });
    }
    const uncovered = lastOf(du);
    // T-217: una seconda persona che esce conta per 90 giorni
    if (isSecondPerson(du)) formerSeconds.push({ tenantId: du.tenantId, userId: du.id, at: Date.now(), why: mt('disattivata') });
    acc.status = 'disabled';
    if (isGov(du.role) || acc.roles.includes('admin')) noticeGovernanceDisabled(du.tenantId, du.id, r.me.id, false);
    if (uncovered) pushNotice({ tenantId: du.tenantId, userIds: watchers(du.tenantId, [du.id]), event: 'user.last_of_role_disabled', title: mt('Resta scoperto un ruolo: {uncovered}', { uncovered }), urgent: true });
    // T-191: gli incarichi della persona si ricalcolano subito in tutti i presìdi attivi
    onUserDisabled(acc.userId, r.me.id);
    for (const [k, t] of tokens) if (t.userId === acc.userId) tokens.delete(k);
    if (session?.userId === acc.userId) session = null;
    return new HttpResponse(null, { status: 204 });
  }),

  http.post(`${API}/users/:id/enable`, ({ request, params }) => {
    const r = adminOf(request);
    if (r.error) return r.error;
    const acc = targetOf(r.me, params.id);
    if (!acc) return fail(404, 'NOT_FOUND', mt('Utente non trovato'));
    if (acc.userId === r.me.id) return fail(409, 'CANNOT_ENABLE_SELF', mt('Non puoi riattivare il tuo stesso account'));
    const stale = requireRecent(r.session);
    if (stale) return stale;
    const eu = userById(acc.userId)!;
    // auth-0.1.19: con la doppia conferma accesa, riattivare chi governa o amministra è una proposta
    if ((isGov(eu.role) || acc.roles.includes('admin')) && isStrict(eu.tenantId) && acc.status === 'disabled') {
      if (pendingFor(eu.id)) return fail(409, 'ROLE_PROPOSAL_PENDING', mt('C’è già una proposta in attesa per {name}: confermala, respingila o annullala prima', { name: eu.name }));
      const p = propose(r.me, 'enable', eu.id, eu.role, eu.role, null, null)!;
      return HttpResponse.json({ status: 'pending_confirmation', proposal: proposalView(p) }, { status: 202 });
    }
    acc.status = acc.password ? 'active' : 'invited';
    if (isGov(eu.role) || acc.roles.includes('admin')) {
      // auth-0.1.11: riattivare chi governa o amministra resta immediato, con avviso urgente alla persona e al gruppo di governo
      pushNotice({ tenantId: eu.tenantId, userIds: [eu.id, ...governanceGroup(eu.tenantId, [eu.id, r.me.id])], event: 'user.governance_reactivated', title: mt('{name} ha riattivato {who} ({role})', { name: r.me.name, who: eu.name, role: ROLE_IT[eu.role] ?? eu.role }), body: mt('Tornano la sua password e il suo secondo fattore; i dispositivi riconosciuti restano revocati.'), urgent: true });
    }
    // auth-0.1.6: le attività segnalate «manca chi può farlo» tornano alla persona; le verifiche sospese riprendono
    onUserEnabled(acc.userId, r.me.id);
    return new HttpResponse(null, { status: 204 });
  }),

  /* auth-0.1.18: chi ha proposto legge il codice di attivazione, una sola volta */
  http.post(`${API}/role-proposals/:id/activation-code`, ({ request, params }) => {
    const s = activeSession();
    if (!s) return mockAuth.demoMode && userById(request.headers.get('X-Demo-User')) ? fail(403, 'FORBIDDEN', mt('Il codice di attivazione si legge con un accesso con e-mail e password')) : fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const stale = requireRecent(s);
    if (stale) return stale;
    const t = [...tokens.values()].find((x) => x.code?.proposalId === String(params.id));
    if (!t || !t.code || t.code.holderId !== s.userId) return fail(404, 'ACTIVATION_CODE_NOT_YOURS', mt('Per questa proposta non c’è un codice di attivazione da leggere per te'));
    if (t.expiresAt < Date.now()) return fail(409, 'ACTIVATION_CODE_NOT_VALID', mt('Il collegamento di questa consegna è già stato usato, annullato o è scaduto: se la persona non è ancora entrata, chiedi un nuovo collegamento (Persone e accessi › Nuovo collegamento), che conferma una seconda persona'));
    if (t.code.shown) return fail(409, 'ACTIVATION_CODE_ALREADY_SHOWN', mt('Il codice di attivazione si mostra una sola volta e l’hai già letto. Se l’hai perso, chiedi un nuovo collegamento (Persone e accessi › Nuovo collegamento): serve di nuovo una seconda persona'));
    t.code.value = newActivationCode();
    t.code.shown = true;
    const u = userById(t.userId)!;
    const holder = userById(t.code.linkHolderId)?.name ?? mt('chi ha confermato');
    const until = new Date(t.expiresAt).toLocaleString(locale(), { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
    return HttpResponse.json({
      code: t.code.value, userId: u.id, userName: u.name, expiresAt: new Date(t.expiresAt).toISOString(), linkHolderName: holder,
      sentence: mt('Dai questo codice di persona a {name}, non a {holder}: {holder} le consegna il collegamento. Servono entrambi; nessuno dei due da solo apre l’accesso. Il codice si mostra una sola volta e vale fino al {until}.', { name: u.name, holder, until }),
    });
  }),

  /* contratto 0.31.0: «Primi passi» (testi come in backend/src/routes/organization.ts) */
  http.get(`${API}/onboarding`, ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const s = activeSession();
    const acc = accounts.get(u.id);
    const isAdmin = !!s && !!acc?.roles.includes('admin');
    if (!isAdmin && u.role !== 'caio' && u.role !== 'board') return fail(403, 'FORBIDDEN', mt('I primi passi li vedono gli amministratori degli accessi, il CAIO e il vertice'));
    const tid = u.tenantId;
    const active = USERS.filter((x) => x.tenantId === tid && accounts.get(x.id)?.status !== 'disabled');
    const count = (r: string) => active.filter((x) => x.role === r).length;
    const admins = active.filter((x) => accounts.get(x.id)?.roles.includes('admin') && accounts.get(x.id)?.status === 'active');
    const mfaMe = s ? !!acc?.mfaEnabled : null;
    const order = db.tenants[tid]?.systemOrder ?? [];
    const sysActive = order.filter((sid) => db.systems.get(sid)?.listItem.lifecycleStatus === 'active').length;
    const dpo = tid === ALFA_TENANT ? 'Laura Conti' : null;
    const governance = { caio: count('caio'), board: count('board'), compliance: count('compliance'), auditor: count('auditor'), accessAdmins: admins.length };
    const steps = [
      { key: 'mfa', done: mfaMe !== false, text: mfaMe === false ? mt('Attiva il secondo fattore da «Il mio accesso»') : mt('Secondo fattore attivo') },
      { key: 'caio', done: governance.caio > 0, text: governance.caio > 0 ? mt('CAIO nominato') : mt('Aggiungi il CAIO da «Persone e accessi»') },
      { key: 'compliance', done: governance.compliance > 0, text: governance.compliance > 0 ? mt('Compliance nominata') : mt('Aggiungi chi segue la compliance') },
      { key: 'systems', done: order.length > 0, text: order.length > 0 ? mt('{n} impieghi registrati', { n: order.length }) : mt('Registra il primo impiego di AI') },
      { key: 'dpo', done: !!dpo, text: dpo ? mt('DPO designato: {name}', { name: dpo }) : mt('Designa il DPO (Persone › qualifiche)') },
    ];
    // contratto 0.34.0: due passi facoltativi in fondo, solo per l'amministratore; non contano per il «prossimo passo»
    const aSrc = keySource(tid);
    const mSrc = mailSource(tid);
    const allSteps = isAdmin
      ? [
          ...steps,
          { key: 'mail', done: mSrc === 'organization', optional: true, text: mSrc === 'organization' ? mt('Posta in uscita: configurata') : mt('Facoltativo: configura la posta in uscita') },
          { key: 'assistant', done: aSrc !== 'none', optional: true, text: aSrc !== 'none' ? mt('Assistente del Wizard: acceso') : mt('Assistente del Wizard: spento — per accenderlo incolla la chiave in Configurazione') },
        ]
      : steps;
    const per = perimeters.get(tid) ?? { expectedAiSystems: order.length, note: null };
    return HttpResponse.json({
      tenantName: u.tenantName,
      mfa: { me: mfaMe, accessAdminsWithoutMfa: admins.filter((x) => !accounts.get(x.id)?.mfaEnabled).length },
      governance,
      activeModules: (db.tenants[tid]?.modules ?? []).filter((m: { active: boolean }) => m.active).map((m: { key: string }) => m.key).sort(),
      systems: { total: order.length, active: sysActive },
      dpo: dpo ? { name: dpo } : null,
      perimeter: per,
      strictAccessGovernance: isStrict(tid),
      assistant: { enabled: aSrc !== 'none', source: aSrc },
      mail: { enabled: mSrc !== 'none', source: mSrc },
      steps: allSteps,
      nextStep: steps.find((x) => !x.done)?.text ?? mt('Primi passi completati'),
    });
  }),
  http.patch(`${API}/organization`, async ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    if (u.role !== 'caio' && u.role !== 'board') return fail(403, 'FORBIDDEN', mt('Il perimetro lo cambia il CAIO o il vertice'));
    const b = await body(request);
    const n = b.expectedAiSystems;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 100000) return fail(400, 'VALIDATION_ERROR', mt('Indica un numero intero da 1 a 100000'), { field: 'expectedAiSystems' });
    if (typeof b.rationale !== 'string' || b.rationale.trim().length < 10) return fail(400, 'VALIDATION_ERROR', mt('La motivazione deve avere almeno 10 caratteri'), { field: 'rationale' });
    const order = db.tenants[u.tenantId]?.systemOrder ?? [];
    const before = perimeters.get(u.tenantId)?.expectedAiSystems ?? order.length;
    perimeters.set(u.tenantId, { expectedAiSystems: n, note: perimeters.get(u.tenantId)?.note ?? null });
    if (before !== n) {
      const other = USERS.filter((x) => x.tenantId === u.tenantId && (x.role === 'caio' || x.role === 'board') && x.id !== u.id).map((x) => x.id);
      if (other.length) pushNotice({ tenantId: u.tenantId, userIds: other, event: 'tenant.perimeter_changed', title: mt('Perimetro cambiato: impieghi attesi da {before} a {after}', { before, after: n }), body: mt('Da {name}. Motivo: {why}', { name: u.name, why: b.rationale.trim() }), urgent: false });
    }
    return HttpResponse.json({ expectedAiSystems: n, previous: before, changed: before !== n });
  }),

  /* auth-0.1.19: «Questo è il tuo indirizzo e-mail?» */
  http.post(`${API}/me/email/confirm`, ({ request }) => {
    const s = activeSession();
    if (!s) return mockAuth.demoMode && userById(request.headers.get('X-Demo-User')) ? fail(403, 'FORBIDDEN', mt('L’indirizzo e-mail si conferma con un accesso con e-mail e password')) : fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const already = emailConfirmed.has(s.userId);
    if (!already && notConfirmable.has(s.userId)) return fail(409, 'EMAIL_NOT_CONFIRMABLE', mt('Non puoi confermare l’indirizzo da questo accesso: la tua password viene da un collegamento che è passato da un’altra persona, o è arrivato a un indirizzo scelto da un’altra persona. L’indirizzo si conferma dopo un collegamento consegnato di persona da chi conferma una tua nomina'), { credentialsSource: 'admin_link' });
    emailConfirmed.add(s.userId);
    return HttpResponse.json({ emailConfirmed: true, alreadyConfirmed: already });
  }),

  /* auth-0.1.20: doppia conferma («governo rigoroso degli accessi»), testi come in backend/src/domain/strict-access.ts */
  http.get(`${API}/access-governance`, ({ request }) => {
    const r = confirmerOf(request);
    if (r.error) return r.error;
    return HttpResponse.json(accessState(r.me.tenantId, r.me.id));
  }),
  http.put(`${API}/access-governance`, async ({ request }) => {
    const r = adminOf(request);
    if (r.error) return r.error;
    const stale = requireRecent(r.session);
    if (stale) return stale;
    const b = await body(request);
    if (typeof b.strict !== 'boolean') return fail(400, 'VALIDATION_ERROR', mt('Indica se accendere o spegnere'), { field: 'strict' });
    const tenantId = r.me.tenantId;
    if (b.strict) {
      const changed = !isStrict(tenantId);
      if (changed) {
        strictTenants.add(tenantId);
        strictChanged.set(tenantId, { at: new Date().toISOString(), by: r.me.id });
        pushNotice({ tenantId, userIds: governanceGroup(tenantId, [r.me.id]), event: 'access.strict_enabled', title: mt('Governo rigoroso degli accessi acceso da {name}', { name: r.me.name }), body: mt('Da ora le nomine ai ruoli di governo, l’amministrazione degli accessi e le credenziali di chi governa vogliono la conferma di una seconda persona.') });
      }
      return HttpResponse.json({ status: changed ? 'applied' : 'unchanged', ...accessState(tenantId, r.me.id) });
    }
    if (!isStrict(tenantId)) return HttpResponse.json({ status: 'unchanged', ...accessState(tenantId, r.me.id) });
    if ([...offProposals.values()].some((x) => x.tenantId === tenantId && x.status === 'pending')) return fail(409, 'ACCESS_MODE_PROPOSAL_PENDING', mt('C’è già una proposta di spegnimento in attesa: confermala, respingila o annullala prima'));
    const confirmers = confirmersOf(tenantId, r.me.id, r.me.id);
    const op: OffProposal = {
      id: `a0000000-0000-4000-8000-${String(offProposals.size + 1).padStart(12, '0')}`, tenantId, proposedBy: r.me.id, proposedAt: new Date().toISOString(),
      rationale: typeof b.rationale === 'string' && b.rationale.trim() ? b.rationale.trim() : null,
      releaseAt: confirmers.length ? null : new Date(Date.now() + WAITING_MS).toISOString(), status: 'pending', decidedBy: null, decidedAt: null, decisionRationale: null,
    };
    offProposals.set(op.id, op);
    pushNotice({ tenantId, userIds: governanceGroup(tenantId, [r.me.id]), event: 'access.strict_off_proposed', title: mt('{name} propone di spegnere il governo rigoroso degli accessi', { name: r.me.name }), body: mt('Se non te lo aspettavi, respingila da «Persone e accessi».'), urgent: true });
    return HttpResponse.json({ status: 'pending_confirmation', proposal: offView(op, r.me.id), ...accessState(tenantId, r.me.id) }, { status: 202 });
  }),
  http.post(`${API}/access-governance/proposals/:id/:act`, async ({ request, params }) => {
    const act = String(params.act);
    const r = act === 'cancel' ? adminOf(request) : confirmerOf(request);
    if (r.error) return r.error;
    if (act === 'confirm' && mockAuth.confirmRequiresMfa && !accounts.get(r.me.id)!.mfaEnabled)
      return fail(403, 'MFA_REQUIRED_TO_CONFIRM', mt('Per confermare le nomine e le credenziali di chi governa serve il secondo fattore: attivalo da «Il mio accesso» › «Secondo fattore» (app di autenticazione), poi accedi di nuovo e conferma'));
    const stale = requireRecent(r.session);
    if (stale) return stale;
    const op = offProposals.get(String(params.id));
    if (!op || op.tenantId !== r.me.tenantId) return fail(404, 'NOT_FOUND', mt('Proposta non trovata'));
    if (op.status !== 'pending') return fail(409, 'ACCESS_MODE_PROPOSAL_DECIDED', mt('La proposta è già stata decisa'));
    // auth-0.1.22: oltre i 14 giorni → 409 ACCESS_MODE_PROPOSAL_EXPIRED; la scadenza si registra comunque
    if (Date.now() - Date.parse(op.proposedAt) >= EXPIRY_MS) {
      Object.assign(op, { status: 'expired', decidedAt: new Date().toISOString(), decisionRationale: mt('Scaduta: nessuno l’ha decisa in 14 giorni') });
      return fail(409, 'ACCESS_MODE_PROPOSAL_EXPIRED', mt('La proposta è scaduta: nessuno l’ha decisa in 14 giorni. Se serve ancora, puoi farne una nuova.'));
    }
    if (accounts.get(op.proposedBy)?.status === 'disabled') {
      Object.assign(op, { status: 'cancelled', decidedAt: new Date().toISOString(), decisionRationale: mt('Decaduta: chi l’aveva proposta non è più attivo') });
      return fail(409, 'ROLE_PROPOSER_GONE', mt('Chi ha fatto questa proposta non è più attivo: la proposta è decaduta'));
    }
    if (act === 'confirm' && disablePendingFor(op.proposedBy)) return fail(409, 'ROLE_PROPOSER_DISABLE_PENDING', DISABLE_PENDING_TEXT());
    const b = await body(request);
    const note = typeof b.rationale === 'string' && b.rationale.trim() ? b.rationale.trim() : null;
    const admitted = confirmersOf(op.tenantId, op.proposedBy, op.proposedBy);
    if (act === 'cancel') {
      if (op.proposedBy !== r.me.id) return fail(403, 'FORBIDDEN', mt('La annulla chi l’ha proposta'));
      Object.assign(op, { status: 'cancelled', decidedAt: new Date().toISOString(), decisionRationale: note });
      return HttpResponse.json({ proposal: offView(op, r.me.id) });
    }
    if (act === 'reject') {
      if (!admitted.some((c) => c.id === r.me.id)) return fail(403, 'FORBIDDEN', mt('Respinge la proposta la seconda persona ammessa; chi l’ha fatta la può annullare'));
      Object.assign(op, { status: 'rejected', decidedBy: r.me.id, decidedAt: new Date().toISOString(), decisionRationale: note });
      return HttpResponse.json({ proposal: offView(op, r.me.id) });
    }
    if (r.me.id === op.proposedBy) {
      if (!op.releaseAt) return fail(403, 'FORBIDDEN', mt('Chi propone non conferma: serve una seconda persona'));
      if (Date.now() < Date.parse(op.releaseAt)) return fail(403, 'ROLE_RELEASE_NOT_YET', mt('Nessuna seconda persona può confermare: lo spegnimento si applica dal {when}', { when: fmtWhen(op.releaseAt) }), { releaseAt: op.releaseAt });
    } else if (!admitted.some((c) => c.id === r.me.id)) return fail(403, 'FORBIDDEN', mt('Conferma un altro amministratore degli accessi o un membro del vertice, non legato per origine a chi propone'));
    Object.assign(op, { status: r.me.id === op.proposedBy ? 'released' : 'confirmed', decidedBy: r.me.id, decidedAt: new Date().toISOString(), decisionRationale: note });
    strictTenants.delete(op.tenantId);
    strictChanged.set(op.tenantId, { at: new Date().toISOString(), by: r.me.id });
    // le proposte sugli accessi in attesa decadono; le consegne in corso si annullano
    let lapsed = 0;
    for (const p of proposals.values()) {
      if (p.tenantId === op.tenantId && p.status === 'pending') {
        Object.assign(p, { status: 'cancelled', decidedAt: new Date().toISOString(), decisionRationale: mt('Decaduta: governo rigoroso degli accessi spento') });
        lapsed += 1;
      }
    }
    handoverPending = new Set([...handoverPending].filter((id) => userById(id)?.tenantId !== op.tenantId));
    return HttpResponse.json({ proposal: offView(op, r.me.id), proposalsLapsed: lapsed, handoverTasksCancelled: 0, ...accessState(op.tenantId, r.me.id) });
  }),

  http.post(`${API}/users/:id/mfa/reset`, ({ request, params }) => {
    const r = adminOf(request);
    if (r.error) return r.error;
    const acc = targetOf(r.me, params.id);
    if (!acc) return fail(404, 'NOT_FOUND', mt('Utente non trovato'));
    // auth-0.1.2: il proprio secondo fattore non si azzera da qui
    if (acc.userId === r.me.id) return fail(409, 'CANNOT_RESET_SELF', mt('Non puoi azzerare il tuo secondo fattore: chiedi a un altro amministratore'));
    const stale = requireRecent(r.session);
    if (stale) return stale;
    const mu = userById(acc.userId)!;
    // auth-0.1.11 (T-218): per chi governa o amministra l'azzeramento è una richiesta che conferma una seconda persona
    if ((isGov(mu.role) || acc.roles.includes('admin')) && isStrict(mu.tenantId)) {
      if (pendingFor(mu.id)) return fail(409, 'ROLE_PROPOSAL_PENDING', mt('C’è già una proposta in attesa per {name}: confermala, respingila o annullala prima', { name: mu.name }));
      const p = propose(r.me, 'mfa_reset', mu.id, mu.role, mu.role, null, null)!;
      return HttpResponse.json({ status: 'pending_confirmation', proposal: proposalView(p) }, { status: 202 });
    }
    acc.mfaEnabled = false;
    acc.recoveryCodes = [];
    acc.pendingSecret = null;
    recordOrigin(acc.userId, r.me.id, 'mfa_reset');
    if (session?.userId === acc.userId) session = null; // chiude le sessioni dell'utente
    return new HttpResponse(null, { status: 204 });
  }),
];

function offView(op: OffProposal, viewerId: string) {
  const expiresAt = new Date(Date.parse(op.proposedAt) + EXPIRY_MS).toISOString();
  const confirmers = op.status === 'pending' ? confirmersOf(op.tenantId, op.proposedBy, op.proposedBy) : [];
  // auth-0.1.22: chi aveva proposto non è più attivo: la proposta decade e nessuno la conferma né la libera
  const proposerGone = op.status === 'pending' && accounts.get(op.proposedBy)?.status !== 'active';
  const suspended = op.status === 'pending' && !proposerGone && disablePendingFor(op.proposedBy);
  const waitingFor = suspended
    ? { reason: DISABLE_PENDING_TEXT(), todo: SUSPENDED_TODO() }
    : op.status === 'pending' && !confirmers.length
    ? op.releaseAt
      ? { reason: mt('Nessuna seconda persona può confermare: lo spegnimento resta fermo fino al {when}; il gruppo di governo è stato avvisato.', { when: fmtWhen(op.releaseAt) }), todo: Date.parse(op.releaseAt) > Date.now() ? mt('Aspetta la fine dell’attesa, oppure fai confermare da un altro amministratore o da un membro del vertice.') : mt('L’attesa è finita: chi l’ha proposto può applicarlo.') }
      : { reason: mt('Oggi nessuna seconda persona ammessa può confermare (amministratore o membro del vertice attivo, diverso da chi propone e non legato per origine).'), todo: mt('Nomina o riattiva un amministratore degli accessi o un membro del vertice che possa confermare.') }
    : null;
  return {
    id: op.id, kind: 'strict_off', status: op.status, summary: mt('spegnere il governo rigoroso degli accessi'), rationale: op.rationale,
    proposedById: op.proposedBy, proposedByName: userById(op.proposedBy)?.name ?? '', proposedAt: op.proposedAt,
    decidedById: op.decidedBy, decidedByName: op.decidedBy ? userById(op.decidedBy)?.name ?? null : null, decidedAt: op.decidedAt, decisionRationale: op.decisionRationale,
    confirmers: confirmers.map((c) => ({ id: c.id, name: c.name })), releaseAt: op.releaseAt, expiresAt, waitingFor,
    suspended, proposerGone,
    canConfirm: op.status === 'pending' && !suspended && !proposerGone && confirmers.some((c) => c.id === viewerId),
    canCancel: op.status === 'pending' && op.proposedBy === viewerId,
    canRelease: op.status === 'pending' && !proposerGone && op.proposedBy === viewerId && !!op.releaseAt && !confirmers.length && Date.parse(op.releaseAt) <= Date.now(),
  };
}
function accessState(tenantId: string, viewerId: string) {
  const on = isStrict(tenantId);
  const ch = strictChanged.get(tenantId);
  const pending = [...offProposals.values()].find((x) => x.tenantId === tenantId && x.status === 'pending');
  return {
    strictAccessGovernance: on,
    changedAt: ch?.at ?? null,
    changedByName: ch ? userById(ch.by)?.name ?? null : null,
    sentence: on
      ? mt('Governo rigoroso degli accessi ACCESO: nomine, amministrazione, credenziali, disattivazioni e riattivazioni di chi governa vogliono la conferma di una seconda persona.')
      : mt('Governo rigoroso degli accessi SPENTO: chi amministra gli accessi crea persone, assegna ruoli e gestisce gli accessi con effetto immediato. Ogni atto resta nel registro e gli altri amministratori e i ruoli di governo sono avvisati.'),
    pendingOff: pending ? offView(pending, viewerId) : null,
  };
}

/** Solo per i test: stato interno del mock. */
export const mockAuthState = {
  account: (userId: string) => accounts.get(userId),
  /** auth-0.1.11: proposte (per invecchiarle nei test: scadenza a 14 giorni, attesa di 72 ore) */
  proposals: () => [...proposals.values()],
  ageProposal(id: string, ms: number) {
    const p = proposals.get(id);
    if (!p) return;
    p.proposedAt = new Date(Date.parse(p.proposedAt) - ms).toISOString();
    if (p.releaseAt) p.releaseAt = new Date(Date.parse(p.releaseAt) - ms).toISOString();
  },
  /** auth-0.1.22: proposte di spegnimento (per invecchiarle nei test: scadenza a 14 giorni) */
  offProposals: () => [...offProposals.values()],
  ageOffProposal(id: string, ms: number) {
    const p = offProposals.get(id);
    if (p) p.proposedAt = new Date(Date.parse(p.proposedAt) - ms).toISOString();
  },
  /** auth-0.1.16: chi ha avuto in mano le credenziali di una persona (origine di credenziali, per i test) */
  addOrigin(userId: string, by: string, why: string, at = Date.now()) {
    origins.push({ userId, by, at, why });
  },
  /** auth-0.1.20: accende o spegne la doppia conferma (predefinito: Alfa) */
  setStrict(on = true, tenantId = ALFA_TENANT) {
    if (on) strictTenants.add(tenantId);
    else strictTenants.delete(tenantId);
  },
  strict: (tenantId: string) => isStrict(tenantId),
  emailConfirmed: (userId: string) => emailConfirmed.has(userId),
  /** auth-0.1.19: per provare la domanda «Questo è il tuo indirizzo e-mail?» e il rifiuto EMAIL_NOT_CONFIRMABLE */
  setEmailConfirmed(userId: string, on: boolean, confirmable = true) {
    if (on) emailConfirmed.add(userId);
    else emailConfirmed.delete(userId);
    if (confirmable) notConfirmable.delete(userId);
    else notConfirmable.add(userId);
  },
  /** auth-0.1.18: il codice di attivazione letto (per provare la pagina «Scegli la password» nei test) */
  activationCodeFor: (userId: string) => [...tokens.values()].find((t) => t.userId === userId)?.code?.value ?? null,
  tokenFor: (userId: string) => [...tokens.entries()].find(([, t]) => t.userId === userId)?.[0] ?? null,
  /** T-217: una seconda persona uscita di recente (per la regola dei 90 giorni) */
  formerSecond(tenantId: string, userId: string, why = 'disattivata') {
    formerSeconds.push({ tenantId, userId, at: Date.now(), why });
  },
  session: () => activeSession(),
  ageSession(ms: number) {
    if (session) session.lastSeen -= ms;
  },
  /** auth-0.1.3: l'autenticazione recente è scaduta (la prossima azione forte chiede la conferma dell'identità). */
  expireRecentAuth() {
    if (session) session.authAt = Date.now() - (mockAuth.reauthWindowSeconds + 1) * 1000;
  },
  /** auth-0.1.13: la sessione non ha provato il codice (aperta prima della migrazione o con un codice di recupero). */
  forgetMfaProof() {
    if (session) session.mfaProven = false;
  },
};
