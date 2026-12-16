/**
 * Accesso vero: chiamate e forme del contratto auth-0.1.3 (docs/contratto-api-auth.md).
 * Nessun token o segreto viene salvato dal frontend: la sessione è un cookie httpOnly del server.
 */
import { ApiError, apiRequest } from './client';
import { t, tp } from '../i18n';

export interface AuthConfig {
  demoMode: boolean;
  passwordPolicy: { minLength: number; maxLength: number };
  mfa: { available: boolean };
  /** auth-0.1.12: la piattaforma manda e-mail (SMTP configurato). Con `false` i collegamenti si consegnano a mano. */
  emailEnabled: boolean;
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  roles: string[];
  tenantId: string;
  tenantName: string;
}

export interface AuthSession {
  user: AuthUser;
  csrfToken: string;
  expiresAt: string;
  idleTimeoutSeconds: number;
  mfa: { enabled: boolean; required: boolean };
  mustChangePassword: boolean;
  /** auth-0.1.3: fino a quando le azioni forti passano senza confermare l'identità (ISO); null se il server non lo dice. */
  recentAuthUntil: string | null;
}

export type LoginResult =
  | { status: 'ok' }
  | { status: 'mfa_required'; challengeId: string }
  | { status: 'mfa_setup_required'; challengeId: string };

export interface TokenInfo {
  purpose: 'invite' | 'reset';
  email: string;
  expiresAt: string;
  /** auth-0.1.18: con la doppia conferma accesa il collegamento da solo non basta: serve anche il codice di attivazione */
  activationCode: { required: boolean; via: 'proposer' | 'email' | null; holderName: string | null } | null;
}

export interface ManagedUser {
  id: string;
  name: string;
  email: string;
  roles: string[];
  /** auth-0.1.10: `pending_confirmation` = persona nuova con un ruolo di governo, in attesa della seconda persona */
  status: 'active' | 'invited' | 'disabled' | 'pending_confirmation';
  mfaEnabled: boolean;
  lastLoginAt: string | null;
  /** auth-0.1.2: ultima richiesta di «password dimenticata» non ancora gestita. */
  resetRequestedAt: string | null;
  /** auth-0.1.10: ruolo di governo o amministratore (le nomine passano da due persone) */
  governance?: boolean;
  /** auth-0.1.10: ultimo membro attivo del vertice o ultimo auditor */
  lastOfRole?: { role: 'board' | 'auditor' } | null;
  pendingProposal?: PendingProposal | null;
  roleSince?: string | null;
  /** fine del periodo di attesa di una nomina senza seconda persona, se ancora in corso */
  waitingUntil?: string | null;
  /** auth-0.1.16: credenziali azzerate, in attesa del collegamento nuovo */
  credentialsHandoverPending?: boolean;
  /** auth-0.1.16: chi altro ha avuto in mano le sue credenziali (solo per chi governa o amministra) */
  credentialsHeldBy?: string[] | null;
  /** auth-0.1.15: avviso del server sulla riga di un amministratore degli accessi con anche un altro ruolo (si mostra identico) */
  originWarning?: string | null;
  /** auth-0.1.15: indirizzo confermato dalla persona (`null` = non si sa, accesso dimostrativo) */
  emailConfirmed?: boolean | null;
}

/** auth-0.1.10: ruoli di governo e di controllo (con il flag di amministratore: le nomine passano da due persone). */
export const GOVERNANCE_ROLES = ['caio', 'board', 'compliance', 'auditor'];
export const isGovernanceRole = (r: string | null | undefined) => !!r && GOVERNANCE_ROLES.includes(r);

/*
 * Nomi del contratto auth-0.1.11 per le proposte: tutti qui (tipi e `normalizeProposal`), così un ritocco del contratto
 * si fa in un punto solo.
 */
export type ProposalKind = 'create' | 'role' | 'admin' | 'invite' | 'mfa_reset' | 'disable' | 'enable';
export type ProposalStatus = 'pending' | 'confirmed' | 'rejected' | 'cancelled' | 'expired' | 'released';
/** Kind sulle credenziali (nuovo collegamento, azzeramento del secondo fattore): senza seconda persona restano ferme 72 ore. */
export const CREDENTIAL_KINDS: ProposalKind[] = ['invite', 'mfa_reset'];
/** Perché si aspetta e che cosa fare (T-217/T-218), in parole del server. */
export interface WaitingFor { reason: string; todo: string }
/** auth-0.1.16/0.1.17: trasparenza sulle credenziali per chi conferma; `sentence` è la frase pronta del server. */
export interface ProposalCredentials {
  createdByName: string | null;
  createdAt: string | null;
  linkReceivedBy: { name: string; kind: string; at: string | null }[];
  emailConfirmed: boolean | null;
  resetOnConfirm: boolean;
  newLinkTo: 'confirmer' | 'email' | 'none' | null;
  /** auth-0.1.18: dove andrà il codice di attivazione */
  codeTo: 'proposer' | 'email' | 'none' | null;
  sentence: string | null;
}
/** auth-0.1.18: consegna in corso (collegamento a chi ha confermato, codice a chi ha proposto). */
export interface ProposalHandover {
  status: 'waiting' | 'used' | 'locked' | 'replaced' | 'expired';
  linkHolderName: string | null;
  codeVia: 'proposer' | 'email' | null;
  codeHolderId: string | null;
  codeHolderName: string | null;
  codeShown: boolean;
  codeFailures: number;
  expiresAt: string | null;
}
export interface PendingProposal { id: string; kind: ProposalKind; toRole: string | null; adminTo: boolean | null; proposedAt: string; proposedByName: string }
export interface RoleProposal {
  id: string;
  kind: ProposalKind;
  status: ProposalStatus;
  userId: string;
  userName: string;
  fromRole: string | null;
  toRole: string | null;
  adminTo: boolean | null;
  /** che cosa cambia, in parole (dal server) */
  summary: string;
  /** scritta da chi propone: si mostra identica */
  rationale: string | null;
  proposedById: string;
  proposedByName: string;
  proposedAt: string;
  decidedById: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  /** motivo scritto da chi ha deciso (respinta, confermata, annullata): si mostra identico */
  decisionRationale: string | null;
  confirmers: { id: string; name: string }[];
  /** credenziali senza seconda persona: ferma fino a qui; dopo, chi ha proposto la libera */
  releaseAt: string | null;
  releasedToId: string | null;
  /** una proposta non decisa scade (14 giorni) */
  expiresAt: string | null;
  waitingFor: WaitingFor | null;
  canConfirm: boolean;
  canCancel: boolean;
  /** auth-0.1.21: chi l'ha fatta ha una richiesta di disattivazione in attesa: nessuno la conferma finché non è decisa */
  suspended: boolean;
  /** auth-0.1.22: chi aveva fatto la proposta non è più attivo: la proposta decade e nessuno può confermarla né liberarla */
  proposerGone: boolean;
  /** chi ha proposto può liberare il collegamento dopo l'attesa */
  canRelease: boolean;
  /** auth-0.1.16: chi l'ha creata, chi ha avuto le credenziali, indirizzo confermato, che cosa succede alla conferma */
  credentials: ProposalCredentials | null;
  handover: ProposalHandover | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const strArr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const strOrNull = (v: unknown) => (typeof v === 'string' && v ? v : null);
const boolOrNull = (v: unknown) => (typeof v === 'boolean' ? v : null);

const KINDS: ProposalKind[] = ['create', 'role', 'admin', 'invite', 'mfa_reset', 'disable', 'enable'];
const HANDOVER_STATUSES: ProposalHandover['status'][] = ['waiting', 'used', 'locked', 'replaced', 'expired'];
function handoverStateOf(v: unknown): ProposalHandover | null {
  if (!isObj(v)) return null;
  return {
    status: HANDOVER_STATUSES.includes(v.status as ProposalHandover['status']) ? (v.status as ProposalHandover['status']) : 'waiting',
    linkHolderName: strOrNull(v.linkHolderName),
    codeVia: v.codeVia === 'proposer' || v.codeVia === 'email' ? v.codeVia : null,
    codeHolderId: strOrNull(v.codeHolderId),
    codeHolderName: strOrNull(v.codeHolderName),
    codeShown: v.codeShown === true,
    codeFailures: typeof v.codeFailures === 'number' ? v.codeFailures : 0,
    expiresAt: strOrNull(v.expiresAt),
  };
}
const STATUSES: ProposalStatus[] = ['pending', 'confirmed', 'rejected', 'cancelled', 'expired', 'released'];
function credentialsOf(v: unknown): ProposalCredentials | null {
  if (!isObj(v)) return null;
  const to = v.newLinkTo === 'confirmer' || v.newLinkTo === 'email' || v.newLinkTo === 'none' ? v.newLinkTo : null;
  return {
    createdByName: strOrNull(v.createdByName),
    createdAt: strOrNull(v.createdAt),
    linkReceivedBy: Array.isArray(v.linkReceivedBy) ? v.linkReceivedBy.filter(isObj).map((x) => ({ name: str(x.name), kind: str(x.kind), at: strOrNull(x.at) })) : [],
    emailConfirmed: boolOrNull(v.emailConfirmed),
    resetOnConfirm: v.resetOnConfirm === true,
    newLinkTo: to,
    codeTo: v.codeTo === 'proposer' || v.codeTo === 'email' || v.codeTo === 'none' ? v.codeTo : null,
    sentence: strOrNull(v.sentence),
  };
}
function pendingProposalOf(v: unknown): PendingProposal | null {
  if (!isObj(v) || typeof v.id !== 'string') return null;
  return { id: v.id, kind: KINDS.includes(v.kind as ProposalKind) ? (v.kind as ProposalKind) : 'role', toRole: strOrNull(v.toRole), adminTo: boolOrNull(v.adminTo), proposedAt: str(v.proposedAt), proposedByName: str(v.proposedByName) };
}
export function normalizeProposal(v: unknown): RoleProposal {
  const o = isObj(v) ? v : {};
  const st: ProposalStatus = STATUSES.includes(o.status as ProposalStatus) ? (o.status as ProposalStatus) : 'pending';
  const wf = isObj(o.waitingFor) && typeof o.waitingFor.reason === 'string' ? { reason: o.waitingFor.reason, todo: str(o.waitingFor.todo) } : null;
  return {
    id: str(o.id), kind: KINDS.includes(o.kind as ProposalKind) ? (o.kind as ProposalKind) : 'role', status: st,
    userId: str(o.userId), userName: str(o.userName), fromRole: strOrNull(o.fromRole), toRole: strOrNull(o.toRole), adminTo: boolOrNull(o.adminTo),
    summary: str(o.summary), rationale: strOrNull(o.rationale),
    proposedById: str(o.proposedById), proposedByName: str(o.proposedByName), proposedAt: str(o.proposedAt),
    decidedById: strOrNull(o.decidedById), decidedByName: strOrNull(o.decidedByName), decidedAt: strOrNull(o.decidedAt),
    decisionRationale: strOrNull(o.decisionRationale),
    confirmers: Array.isArray(o.confirmers) ? o.confirmers.filter(isObj).map((c) => ({ id: str(c.id), name: str(c.name) })) : [],
    releaseAt: strOrNull(o.releaseAt), releasedToId: strOrNull(o.releasedToId), expiresAt: strOrNull(o.expiresAt), waitingFor: wf,
    canConfirm: o.canConfirm === true, canCancel: o.canCancel === true, canRelease: o.canRelease === true, suspended: o.suspended === true, proposerGone: o.proposerGone === true,
    credentials: credentialsOf(o.credentials),
    handover: handoverStateOf(o.handover),
  };
}

export const DEFAULT_MIN_LENGTH = 12;
/** Lunghezza massima della password (auth-0.1.1, `passwordPolicy.maxLength`); se il server non la dice, 128. */
export const DEFAULT_MAX_LENGTH = 128;

export function normalizeConfig(v: unknown): AuthConfig {
  const o = isObj(v) ? v : {};
  const pp = isObj(o.passwordPolicy) ? o.passwordPolicy : {};
  const mfa = isObj(o.mfa) ? o.mfa : {};
  const min = typeof pp.minLength === 'number' && pp.minLength > 0 ? pp.minLength : DEFAULT_MIN_LENGTH;
  const max = typeof pp.maxLength === 'number' && pp.maxLength >= min ? pp.maxLength : Math.max(DEFAULT_MAX_LENGTH, min);
  return { demoMode: o.demoMode === true, passwordPolicy: { minLength: min, maxLength: max }, mfa: { available: mfa.available !== false }, emailEnabled: o.emailEnabled === true };
}

export function normalizeSession(v: unknown): AuthSession {
  const o = isObj(v) ? v : {};
  const u = isObj(o.user) ? o.user : {};
  const mfa = isObj(o.mfa) ? o.mfa : {};
  if (typeof u.id !== 'string' || !u.id) throw new ApiError(0, 'INVALID_RESPONSE', t('Risposta della sessione non leggibile.'));
  return {
    user: {
      id: u.id,
      name: str(u.name, 'Utente'),
      email: str(u.email),
      roles: strArr(u.roles),
      tenantId: str(u.tenantId),
      tenantName: str(u.tenantName),
    },
    csrfToken: str(o.csrfToken),
    expiresAt: str(o.expiresAt),
    idleTimeoutSeconds: typeof o.idleTimeoutSeconds === 'number' && o.idleTimeoutSeconds > 0 ? o.idleTimeoutSeconds : 1800,
    mfa: { enabled: mfa.enabled === true, required: mfa.required === true },
    mustChangePassword: o.mustChangePassword === true,
    recentAuthUntil: typeof o.recentAuthUntil === 'string' && !Number.isNaN(Date.parse(o.recentAuthUntil)) ? o.recentAuthUntil : null,
  };
}

/**
 * Configurazione dell'accesso. `null` = backend senza accesso vero (404 o risposta non valida):
 * il frontend resta nel comportamento di prima, con l'utente demo.
 */
export async function fetchAuthConfig(signal?: AbortSignal): Promise<AuthConfig | null> {
  try {
    const raw = await apiRequest<unknown>('/auth/config', { signal });
    return isObj(raw) ? normalizeConfig(raw) : null;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    // 404 (backend di prima), backend spento o risposta non valida: si resta come prima.
    return null;
  }
}

/** Sessione corrente, oppure null se non c'è (401). */
export async function fetchSession(signal?: AbortSignal): Promise<AuthSession | null> {
  try {
    return normalizeSession(await apiRequest<unknown>('/auth/session', { signal }));
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

export async function login(email: string, password: string): Promise<LoginResult> {
  const r = await apiRequest<unknown>('/auth/login', { method: 'POST', body: { email, password } });
  return parseStep(r);
}

function parseStep(r: unknown): LoginResult {
  const o = isObj(r) ? r : {};
  if ((o.status === 'mfa_required' || o.status === 'mfa_setup_required') && typeof o.challengeId === 'string') {
    return { status: o.status, challengeId: o.challengeId };
  }
  return { status: 'ok' };
}

export async function verifyMfa(challengeId: string, code: string): Promise<void> {
  await apiRequest<unknown>('/auth/mfa/verify', { method: 'POST', body: { challengeId, code } });
}

export async function setupMfa(challengeId?: string): Promise<{ secret: string; otpauthUri: string }> {
  const r = await apiRequest<unknown>('/auth/mfa/setup', { method: 'POST', body: challengeId ? { challengeId } : {} });
  const o = isObj(r) ? r : {};
  return { secret: str(o.secret), otpauthUri: str(o.otpauthUri) };
}

/**
 * Conferma del secondo fattore. Con `challengeId` (attivazione obbligata al primo accesso) basta il codice; dalla
 * sessione («Il mio accesso») serve anche la password attuale (auth-0.1.2). In entrambi i casi il server chiude tutte
 * le sessioni dell'utente e ne apre una nuova nella risposta.
 */
export async function enableMfa(code: string, challengeId?: string, currentPassword?: string): Promise<string[]> {
  const r = await apiRequest<unknown>('/auth/mfa/enable', { method: 'POST', body: challengeId ? { challengeId, code } : { code, currentPassword: currentPassword ?? '' } });
  return strArr(isObj(r) ? r.recoveryCodes : null);
}

/** `code`: il codice a 6 cifre dell'app oppure un codice di recupero (auth-0.1.1). */
export async function disableMfa(password: string, code: string): Promise<void> {
  await apiRequest<unknown>('/auth/mfa/disable', { method: 'POST', body: { password, code } });
}

export async function logout(): Promise<void> {
  await apiRequest<unknown>('/auth/logout', { method: 'POST' });
}

/**
 * Conferma dell'identità (auth-0.1.3) per le azioni forti: password e, con il secondo fattore attivo, il codice
 * dell'app o un codice di recupero. Non cambia la sessione né il token anti-CSRF.
 */
export async function reauthenticate(password: string, code?: string): Promise<string | null> {
  const r = await apiRequest<unknown>('/auth/reauthenticate', { method: 'POST', body: code ? { password, code } : { password } });
  const until = isObj(r) ? r.recentAuthUntil : null;
  return typeof until === 'string' && !Number.isNaN(Date.parse(until)) ? until : null;
}

/**
 * «Esci da tutti i dispositivi» (auth-0.1.3): chiude le altre sessioni e i dispositivi riconosciuti; questo browser
 * riceve una sessione nuova (va riletta). Richiede un'autenticazione recente.
 */
export async function logoutEverywhere(): Promise<number | null> {
  const r = await apiRequest<unknown>('/auth/logout-everywhere', { method: 'POST', recentAuth: true });
  const n = isObj(r) ? r.sessionsClosed : null;
  return typeof n === 'number' && n >= 0 ? n : null;
}

export async function forgotPassword(email: string): Promise<void> {
  await apiRequest<unknown>('/auth/password/forgot', { method: 'POST', body: { email } });
}

export async function fetchToken(token: string, signal?: AbortSignal): Promise<TokenInfo> {
  const r = await apiRequest<unknown>(`/auth/password/token/${encodeURIComponent(token)}`, { signal });
  const o = isObj(r) ? r : {};
  const ac = isObj(o.activationCode) && o.activationCode.required !== false ? o.activationCode : null;
  return {
    purpose: o.purpose === 'reset' ? 'reset' : 'invite', email: str(o.email), expiresAt: str(o.expiresAt),
    activationCode: ac ? { required: true, via: ac.via === 'proposer' || ac.via === 'email' ? ac.via : null, holderName: strOrNull(ac.holderName) } : null,
  };
}

/** `activationCode` (auth-0.1.18): solo quando il collegamento lo chiede; spazi, trattini e maiuscole non contano. */
export async function resetPassword(token: string, newPassword: string, activationCode?: string): Promise<void> {
  await apiRequest<unknown>('/auth/password/reset', { method: 'POST', body: { token, newPassword, ...(activationCode ? { activationCode } : {}) } });
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  await apiRequest<unknown>('/auth/password/change', { method: 'POST', body: { currentPassword, newPassword } });
}

/* ---------- Amministrazione degli accessi (ruolo admin del tenant) ---------- */

export async function fetchUsers(signal?: AbortSignal): Promise<ManagedUser[]> {
  const r = await apiRequest<unknown>('/users', { signal });
  const list = Array.isArray(r) ? r : isObj(r) && Array.isArray(r.items) ? r.items : [];
  return list.filter(isObj).map((u) => ({
    id: str(u.id),
    name: str(u.name),
    email: str(u.email),
    roles: strArr(u.roles),
    status: u.status === 'disabled' ? 'disabled' : u.status === 'invited' ? 'invited' : u.status === 'pending_confirmation' ? 'pending_confirmation' : 'active',
    mfaEnabled: u.mfaEnabled === true,
    lastLoginAt: typeof u.lastLoginAt === 'string' ? u.lastLoginAt : null,
    resetRequestedAt: typeof u.resetRequestedAt === 'string' && u.resetRequestedAt ? u.resetRequestedAt : null,
    governance: u.governance === true,
    lastOfRole: isObj(u.lastOfRole) && (u.lastOfRole.role === 'board' || u.lastOfRole.role === 'auditor') ? { role: u.lastOfRole.role } : null,
    pendingProposal: pendingProposalOf(u.pendingProposal),
    roleSince: strOrNull(u.roleSince),
    waitingUntil: strOrNull(u.waitingUntil),
    credentialsHandoverPending: u.credentialsHandoverPending === true,
    credentialsHeldBy: Array.isArray(u.credentialsHeldBy) ? strArr(u.credentialsHeldBy) : null,
    originWarning: strOrNull(u.originWarning),
    emailConfirmed: boolOrNull(u.emailConfirmed),
  }));
}

/**
 * Collegamento per scegliere la password (auth-0.1.1): `invite` per chi non ha ancora una password,
 * `reset` per chi l'ha dimenticata (finché non c'è l'invio delle e-mail lo genera l'amministratore).
 */
export interface AccessLink {
  link: string;
  expiresAt: string;
  purpose: 'invite' | 'reset';
}

/**
 * auth-0.1.10: per una persona con un ruolo di governo (o amministratore) il nuovo collegamento è una proposta: lo vede
 * solo chi conferma (`proposal`, `link: null`).
 */
export type InviteResult = (AccessLink & { proposal: null; emailed: boolean }) | { proposal: RoleProposal; link: null; emailed: false; codeToYou: boolean };
export async function inviteUser(id: string, fallback: AccessLink['purpose'] = 'invite'): Promise<InviteResult> {
  const r = await apiRequest<unknown>(`/users/${encodeURIComponent(id)}/invite`, { method: 'POST', recentAuth: true });
  const o = isObj(r) ? r : {};
  if (o.status === 'pending_confirmation' && isObj(o.proposal))
    return { proposal: normalizeProposal(o.proposal), link: null, emailed: false, codeToYou: isObj(o.activationCode) && o.activationCode.holder === 'you' };
  const purpose = o.purpose === 'reset' || o.purpose === 'invite' ? o.purpose : fallback;
  // auth-0.1.12: con l'invio acceso il collegamento parte per e-mail alla persona e non si mostra a nessuno
  const emailed = o.deliveredTo === 'email';
  return { link: emailed ? '' : str(o.link), expiresAt: str(o.expiresAt), purpose, proposal: null, emailed };
}

/** auth-0.1.9: persona nuova con invito (`POST /users`). */
export interface NewUserInput { name: string; email: string; role: string; jobTitle?: string }
/**
 * auth-0.1.11, due esiti:
 * - `inviter`: ruolo ordinario, il collegamento è per chi invita;
 * - `confirmer`: ruolo di governo, il collegamento non torna mai a chi invita (`link: null`). Con una seconda persona è
 *   una proposta; senza (`noSecondPerson`), il ruolo vale con il periodo di attesa (`waitingUntil`) e il collegamento è
 *   una richiesta ferma 72 ore (`proposal.releaseAt`), o resta in attesa per la regola dei 90 giorni (`waitingFor`).
 */
export type DeliveredTo = 'inviter' | 'confirmer' | 'email';
export interface NewUserResult {
  user: ManagedUser;
  mfaRequired: boolean;
  deliveredTo: DeliveredTo;
  proposal: RoleProposal | null;
  link: string | null;
  expiresAt: string | null;
  purpose: 'invite';
  waitingUntil: string | null;
  noSecondPerson: boolean;
  /** auth-0.1.15: avviso riferito a chi agisce (si mostra identico) */
  originWarning: string | null;
}
export async function createUser(v: NewUserInput): Promise<NewUserResult> {
  const r = await apiRequest<unknown>('/users', { method: 'POST', recentAuth: true, body: { name: v.name, email: v.email, role: v.role, ...(v.jobTitle ? { jobTitle: v.jobTitle } : {}) } });
  const o = isObj(r) ? r : {};
  const u = isObj(o.user) ? o.user : {};
  // auth-0.1.12: `email` = il collegamento è partito per e-mail alla persona (link: null)
  const deliveredTo: DeliveredTo = o.deliveredTo === 'confirmer' ? 'confirmer' : o.deliveredTo === 'email' ? 'email' : 'inviter';
  return {
    user: {
      id: str(u.id), name: str(u.name) || v.name, email: str(u.email) || v.email, roles: strArr(u.roles),
      status: u.status === 'pending_confirmation' ? 'pending_confirmation' : 'invited', mfaEnabled: false, lastLoginAt: null, resetRequestedAt: null,
    },
    mfaRequired: o.mfaRequired === true,
    deliveredTo,
    proposal: isObj(o.proposal) ? normalizeProposal(o.proposal) : null,
    link: deliveredTo === 'inviter' ? strOrNull(o.link) : null,
    expiresAt: strOrNull(o.expiresAt),
    purpose: 'invite',
    waitingUntil: strOrNull(o.waitingUntil),
    noSecondPerson: o.noSecondPerson === true,
    originWarning: strOrNull(o.originWarning),
  };
}

/** Conteggi del cambio di ruolo applicato (auth-0.1.9). */
export interface RoleChangeCounts {
  from: string; to: string; mfaRequired: boolean; sessionsClosed: number;
  decisionsReassigned: number; decisionsLapsed: number; tasksFlagged: number; teamsLeft: number;
  engagementsHandedOver: number; engagementsSuspended: number;
}
function countsOf(o: Record<string, unknown>, role = ''): RoleChangeCounts {
  const n = (k: string) => (typeof o[k] === 'number' ? (o[k] as number) : 0);
  return {
    from: str(o.from), to: str(o.to) || role, mfaRequired: o.mfaRequired === true, sessionsClosed: n('sessionsClosed'),
    decisionsReassigned: n('decisionsReassigned'), decisionsLapsed: n('decisionsLapsed'), tasksFlagged: n('tasksFlagged'), teamsLeft: n('teamsLeft'),
    engagementsHandedOver: n('engagementsHandedOver'), engagementsSuspended: n('engagementsSuspended'),
  };
}
/**
 * auth-0.1.10: `202 pending_confirmation` (ruolo di governo di partenza o di arrivo: nulla cambia finché non conferma una
 * seconda persona) oppure `200 applied` (con `waitingUntil` e `noSecondPerson` se nessuno poteva confermare).
 */
export type RoleChangeResult = (
  | { status: 'pending_confirmation'; proposal: RoleProposal }
  | ({ status: 'applied'; waitingUntil: string | null; noSecondPerson: boolean; credentialHandover: CredentialHandover | null; direct: boolean } & RoleChangeCounts)
) & { originWarning: string | null };
export async function changeUserRole(id: string, role: string, rationale: string, acknowledgeUncovered = false): Promise<RoleChangeResult> {
  const r = await apiRequest<unknown>(`/users/${encodeURIComponent(id)}/role`, { method: 'POST', recentAuth: true, body: { role, rationale, ...(acknowledgeUncovered ? { acknowledgeUncovered: true } : {}) } });
  const o = isObj(r) ? r : {};
  const originWarning = strOrNull(o.originWarning);
  if (o.status === 'pending_confirmation') return { status: 'pending_confirmation', proposal: normalizeProposal(o.proposal), originWarning };
  return { status: 'applied', waitingUntil: strOrNull(o.waitingUntil), noSecondPerson: o.noSecondPerson === true, credentialHandover: handoverOf(o.credentialHandover), direct: o.direct === true, ...countsOf(o, role), originWarning };
}

/** auth-0.1.10: dare o togliere l'amministrazione degli accessi (sempre in due persone, se c'è chi conferma). */
export type AdminChangeResult = (
  | { status: 'pending_confirmation'; proposal: RoleProposal }
  | { status: 'applied'; admin: boolean; waitingUntil: string | null; noSecondPerson: boolean; credentialHandover: CredentialHandover | null; direct: boolean }
) & { originWarning: string | null };
export async function changeUserAdmin(id: string, admin: boolean, rationale: string): Promise<AdminChangeResult> {
  const r = await apiRequest<unknown>(`/users/${encodeURIComponent(id)}/admin`, { method: 'POST', recentAuth: true, body: { admin, rationale } });
  const o = isObj(r) ? r : {};
  const originWarning = strOrNull(o.originWarning);
  if (o.status === 'pending_confirmation') return { status: 'pending_confirmation', proposal: normalizeProposal(o.proposal), originWarning };
  return { status: 'applied', admin: o.admin === true, waitingUntil: strOrNull(o.waitingUntil), noSecondPerson: o.noSecondPerson === true, credentialHandover: handoverOf(o.credentialHandover), direct: o.direct === true, originWarning };
}

/* ---------- Proposte di nomina (auth-0.1.10) ---------- */

export async function fetchRoleProposals(signal?: AbortSignal): Promise<RoleProposal[]> {
  const r = await apiRequest<unknown>('/role-proposals', { signal });
  const list = isObj(r) && Array.isArray(r.items) ? r.items : Array.isArray(r) ? r : [];
  return list.map(normalizeProposal);
}
/**
 * Esito della conferma. Per `create` e `invite` c'è il collegamento da consegnare: si mostra solo qui, una volta.
 * `deliveredTo`: `confirmer` (seconda persona) o `proposer_after_wait` (chi ha proposto lo libera dopo l'attesa).
 */
/** auth-0.1.16: alla conferma le credenziali di chi riceve un potere di governo si azzerano; il collegamento nuovo va a chi conferma (di persona) o per e-mail, mai a chi propone. */
/** auth-0.1.18: il codice di attivazione (l'altra metà) lo legge chi ha proposto, o parte per e-mail; `how` è la frase pronta per chi conferma. */
export interface ActivationCodeInfo { required: boolean; via: 'proposer' | 'email'; holderName: string | null; how: string | null }
export interface CredentialHandover { reset: boolean; deliveredTo: 'confirmer' | 'email' | 'none'; link: string | null; expiresAt: string | null; sessionsClosed: number; heldBy: string[]; taskId: string | null; activationCode: ActivationCodeInfo | null; why: string | null }
export interface ConfirmResult { proposal: RoleProposal; waitingUntil: string | null; roleChange: RoleChangeCounts | null; link: AccessLink | null; deliveredTo: 'confirmer' | 'proposer_after_wait' | 'email' | null; credentialHandover: CredentialHandover | null }
function handoverOf(v: unknown): CredentialHandover | null {
  if (!isObj(v)) return null;
  const to = v.deliveredTo === 'confirmer' || v.deliveredTo === 'email' ? v.deliveredTo : 'none';
  const ac = isObj(v.activationCode) ? v.activationCode : null;
  return {
    reset: v.reset === true, deliveredTo: to, link: to === 'confirmer' ? strOrNull(v.link) : null, expiresAt: strOrNull(v.expiresAt), sessionsClosed: typeof v.sessionsClosed === 'number' ? v.sessionsClosed : 0, heldBy: strArr(v.heldBy), taskId: strOrNull(v.taskId),
    activationCode: ac ? { required: ac.required !== false, via: ac.via === 'email' ? 'email' : 'proposer', holderName: strOrNull(ac.holderName), how: strOrNull(ac.how) } : null,
    why: strOrNull(v.why),
  };
}

/** auth-0.1.18: chi ha proposto legge il codice di attivazione, una sola volta. */
export interface ActivationCode { code: string; userId: string; userName: string; expiresAt: string | null; linkHolderName: string | null; sentence: string | null }
export async function readActivationCode(proposalId: string): Promise<ActivationCode> {
  const r = await apiRequest<unknown>(`/role-proposals/${encodeURIComponent(proposalId)}/activation-code`, { method: 'POST', recentAuth: true, body: {} });
  const o = isObj(r) ? r : {};
  return { code: str(o.code), userId: str(o.userId), userName: str(o.userName), expiresAt: strOrNull(o.expiresAt), linkHolderName: strOrNull(o.linkHolderName), sentence: strOrNull(o.sentence) };
}
export async function confirmRoleProposal(id: string, rationale?: string): Promise<ConfirmResult> {
  const r = await apiRequest<unknown>(`/role-proposals/${encodeURIComponent(id)}/confirm`, { method: 'POST', recentAuth: true, body: rationale ? { rationale } : {} });
  const o = isObj(r) ? r : {};
  return {
    proposal: normalizeProposal(o.proposal),
    waitingUntil: strOrNull(o.waitingUntil),
    roleChange: isObj(o.roleChange) ? countsOf(o.roleChange) : null,
    link: o.deliveredTo !== 'email' && typeof o.link === 'string' && o.link ? { link: o.link, expiresAt: str(o.expiresAt), purpose: o.purpose === 'reset' ? 'reset' : 'invite' } : null,
    deliveredTo: o.deliveredTo === 'proposer_after_wait' ? 'proposer_after_wait' : o.deliveredTo === 'confirmer' ? 'confirmer' : o.deliveredTo === 'email' ? 'email' : null,
    credentialHandover: handoverOf(o.credentialHandover),
  };
}
/** Libera dopo l'attesa (chi ha proposto, `canRelease`): stessa rotta della conferma (auth-0.1.11). */
export const releaseRoleProposal = (id: string) => confirmRoleProposal(id);
/** auth-0.1.11: la persona interessata (o chi ha proposto) annulla una richiesta sulle credenziali. */
export async function cancelRoleProposal(id: string, rationale?: string): Promise<RoleProposal> {
  const r = await apiRequest<unknown>(`/role-proposals/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: rationale ? { rationale } : {} });
  return normalizeProposal(isObj(r) ? r.proposal : null);
}
/** auth-0.1.11: richieste in attesa sulle MIE credenziali (nuovo collegamento, azzeramento del secondo fattore). */
export async function fetchMyCredentialRequests(signal?: AbortSignal): Promise<RoleProposal[]> {
  const r = await apiRequest<unknown>('/me/credential-requests', { signal });
  const list = isObj(r) && Array.isArray(r.items) ? r.items : [];
  return list.map(normalizeProposal);
}
/** Respinge (seconda persona) o ritira (chi l'ha proposta). */
export async function rejectRoleProposal(id: string, rationale?: string): Promise<RoleProposal> {
  const r = await apiRequest<unknown>(`/role-proposals/${encodeURIComponent(id)}/reject`, { method: 'POST', recentAuth: true, body: rationale ? { rationale } : {} });
  return normalizeProposal(isObj(r) ? r.proposal : null);
}

/**
 * Disattivazione e riattivazione: `acknowledgeUncovered` è accettato e registrato (non richiesto) quando si toglie
 * l'ultimo del vertice o l'ultimo auditor. Con la doppia conferma accesa, per chi governa o amministra → 202 con una
 * proposta (`kind 'disable' | 'enable'`); alla disattivazione le sessioni si chiudono subito (auth-0.1.18/0.1.19).
 */
export type EnableResult =
  | { status: 'done' }
  | { status: 'pending_confirmation'; proposal: RoleProposal; sessionsClosed: number; sessionsAlreadySuspended: boolean };
export async function setUserEnabled(id: string, enabled: boolean, acknowledgeUncovered = false): Promise<EnableResult> {
  const r = await apiRequest<unknown>(`/users/${encodeURIComponent(id)}/${enabled ? 'enable' : 'disable'}`, { method: 'POST', recentAuth: true, ...(acknowledgeUncovered ? { body: { acknowledgeUncovered: true } } : {}) });
  if (isObj(r) && r.status === 'pending_confirmation')
    return { status: 'pending_confirmation', proposal: normalizeProposal(r.proposal), sessionsClosed: typeof r.sessionsClosed === 'number' ? r.sessionsClosed : 0, sessionsAlreadySuspended: r.sessionsAlreadySuspended === true };
  return { status: 'done' };
}

/* ---------- Doppia conferma (governo rigoroso degli accessi, auth-0.1.20) ---------- */

export interface AccessGovernance {
  strictAccessGovernance: boolean;
  changedAt: string | null;
  changedByName: string | null;
  /** frase pronta del server: si mostra identica */
  sentence: string | null;
  /** proposta di spegnimento in attesa (stessa forma delle proposte di nomina, `kind 'strict_off'`) */
  pendingOff: RoleProposal | null;
}
function accessGovernanceOf(v: unknown): AccessGovernance {
  const o = isObj(v) ? v : {};
  return {
    strictAccessGovernance: o.strictAccessGovernance === true,
    changedAt: strOrNull(o.changedAt),
    changedByName: strOrNull(o.changedByName),
    sentence: strOrNull(o.sentence),
    pendingOff: isObj(o.pendingOff) ? normalizeProposal(o.pendingOff) : null,
  };
}
export async function fetchAccessGovernance(signal?: AbortSignal): Promise<AccessGovernance> {
  return accessGovernanceOf(await apiRequest<unknown>('/access-governance', { signal }));
}
/** Accendere: subito (200). Spegnere: proposta (202) che conferma una seconda persona. */
export async function setAccessGovernance(strict: boolean, rationale?: string): Promise<AccessGovernance & { status: 'applied' | 'unchanged' | 'pending_confirmation'; proposal: RoleProposal | null }> {
  const r = await apiRequest<unknown>('/access-governance', { method: 'PUT', recentAuth: true, body: { strict, ...(rationale ? { rationale } : {}) } });
  const o = isObj(r) ? r : {};
  const status = o.status === 'pending_confirmation' ? 'pending_confirmation' : o.status === 'unchanged' ? 'unchanged' : 'applied';
  return { ...accessGovernanceOf(o), status, proposal: isObj(o.proposal) ? normalizeProposal(o.proposal) : null };
}
export async function decideAccessGovernanceOff(id: string, kind: 'confirm' | 'reject' | 'cancel', rationale?: string): Promise<{ proposal: RoleProposal; proposalsLapsed: number; handoverTasksCancelled: number }> {
  const r = await apiRequest<unknown>(`/access-governance/proposals/${encodeURIComponent(id)}/${kind}`, { method: 'POST', recentAuth: true, body: rationale ? { rationale } : {} });
  const o = isObj(r) ? r : {};
  const n = (k: string) => (typeof o[k] === 'number' ? (o[k] as number) : 0);
  return { proposal: normalizeProposal(o.proposal), proposalsLapsed: n('proposalsLapsed'), handoverTasksCancelled: n('handoverTasksCancelled') };
}

/* ---------- Primi passi e perimetro (contratto 0.31.0) ---------- */

export interface OnboardingStep { key: string; done: boolean; text: string; /** contratto 0.34.0: passo facoltativo (posta, assistente), solo per l’amministratore */ optional: boolean }
export interface Onboarding {
  tenantName: string | null;
  mfa: { me: boolean | null; accessAdminsWithoutMfa: number };
  governance: { caio: number; board: number; compliance: number; auditor: number; accessAdmins: number };
  activeModules: string[];
  systems: { total: number; active: number };
  dpo: { name: string } | null;
  perimeter: { expectedAiSystems: number; note: string | null };
  strictAccessGovernance: boolean;
  /** contratto 0.34.0: l'assistente del Wizard e la posta in uscita funzionano per questa organizzazione? */
  assistant: { enabled: boolean; source: 'organization' | 'server' | 'none' };
  mail: { enabled: boolean; source: 'organization' | 'server' | 'none' };
  steps: OnboardingStep[];
  nextStep: string | null;
}
function sourceOf(v: unknown): { enabled: boolean; source: 'organization' | 'server' | 'none' } {
  const o = isObj(v) ? v : {};
  return { enabled: o.enabled === true, source: o.source === 'organization' || o.source === 'server' ? o.source : 'none' };
}
export async function fetchOnboarding(signal?: AbortSignal): Promise<Onboarding> {
  const r = await apiRequest<unknown>('/onboarding', { signal });
  const o = isObj(r) ? r : {};
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const mfa = isObj(o.mfa) ? o.mfa : {};
  const g = isObj(o.governance) ? o.governance : {};
  const sys = isObj(o.systems) ? o.systems : {};
  const per = isObj(o.perimeter) ? o.perimeter : {};
  return {
    tenantName: strOrNull(o.tenantName),
    mfa: { me: boolOrNull(mfa.me), accessAdminsWithoutMfa: num(mfa.accessAdminsWithoutMfa) },
    governance: { caio: num(g.caio), board: num(g.board), compliance: num(g.compliance), auditor: num(g.auditor), accessAdmins: num(g.accessAdmins) },
    activeModules: strArr(o.activeModules),
    systems: { total: num(sys.total), active: num(sys.active) },
    dpo: isObj(o.dpo) && typeof o.dpo.name === 'string' ? { name: o.dpo.name } : null,
    perimeter: { expectedAiSystems: num(per.expectedAiSystems), note: strOrNull(per.note) },
    strictAccessGovernance: o.strictAccessGovernance === true,
    assistant: sourceOf(o.assistant),
    mail: sourceOf(o.mail),
    steps: Array.isArray(o.steps) ? o.steps.filter(isObj).map((x) => ({ key: str(x.key), done: x.done === true, text: str(x.text), optional: x.optional === true })) : [],
    nextStep: strOrNull(o.nextStep),
  };
}
/** Perimetro: quanti impieghi di AI si aspettano (denominatore del punteggio). CAIO o vertice, con motivazione. */
export async function setExpectedAiSystems(expectedAiSystems: number, rationale: string): Promise<{ expectedAiSystems: number; previous: number; changed: boolean }> {
  const r = await apiRequest<unknown>('/organization', { method: 'PATCH', body: { expectedAiSystems, rationale } });
  const o = isObj(r) ? r : {};
  return { expectedAiSystems: typeof o.expectedAiSystems === 'number' ? o.expectedAiSystems : expectedAiSystems, previous: typeof o.previous === 'number' ? o.previous : 0, changed: o.changed === true };
}

/** auth-0.1.15: «Sì, è il mio indirizzo» (solo con una sessione vera). */
export async function confirmMyEmail(): Promise<void> {
  await apiRequest<unknown>('/me/email/confirm', { method: 'POST', body: {} });
}

/** auth-0.1.11: per chi governa o amministra l'azzeramento è una proposta (`202`); per gli altri vale subito (`204`). */
export type MfaResetResult = { status: 'done' } | { status: 'pending_confirmation'; proposal: RoleProposal };
export async function resetUserMfa(id: string): Promise<MfaResetResult> {
  const r = await apiRequest<unknown>(`/users/${encodeURIComponent(id)}/mfa/reset`, { method: 'POST', recentAuth: true });
  if (isObj(r) && r.status === 'pending_confirmation') return { status: 'pending_confirmation', proposal: normalizeProposal(r.proposal) };
  return { status: 'done' };
}

/* ---------- Testi ---------- */

/** Motivi di password debole (details.reasons[] di WEAK_PASSWORD) in parole semplici. */
export const WEAK_REASONS: Record<string, string> = {
  TOO_SHORT: t('è troppo corta'),
  TOO_COMMON: t('è tra le password più usate e facili da indovinare'),
  CONTAINS_EMAIL: t('contiene il tuo indirizzo e-mail o il tuo nome'),
  // Il server di oggi non lo produce (auth-0.1.1): resta tradotto per quando ci sarà il controllo.
  BREACHED: t('compare in elenchi di password rubate'),
  SAME_AS_CURRENT: t('è uguale a quella attuale'),
  TOO_LONG: t('è troppo lunga'),
};

export function weakPasswordText(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.code !== 'WEAK_PASSWORD') return null;
  const reasons = strArr(err.details.reasons).map((r) => WEAK_REASONS[r] ?? null).filter(Boolean);
  return reasons.length ? t('La password non va bene: {reasons}.', { reasons: reasons.join('; ') }) : t('La password non rispetta le regole: scegline una più lunga e meno prevedibile.');
}

export function retryAfter(err: unknown): number | null {
  if (!(err instanceof ApiError) || err.status !== 429) return null;
  const v = err.details.retryAfterSeconds;
  // senza indicazione del server si aspetta poco: il pulsante non resta spento a lungo per niente
  return typeof v === 'number' && v > 0 ? Math.ceil(v) : 30;
}

/** Il collegamento otpauth:// va accettato solo se ha la forma attesa (finisce in un codice QR). */
export function isOtpauthUri(uri: string) {
  return /^otpauth:\/\/totp\/[^\s]+$/i.test(uri) && uri.length < 1024;
}

/**
 * Destinazione dopo l'accesso (?next=): solo percorsi interni. Niente URL assoluti, niente «//host»
 * o «/\host» (che i browser leggono come un altro sito), niente caratteri di controllo.
 */
export function safeNext(next: string | null | undefined): string {
  if (!next || typeof next !== 'string') return '/';
  if (next.length > 2048) return '/';
  if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(next)) return '/';
  if (/^\/(accedi|password\/)/.test(next)) return '/';
  return next;
}

/** Indicatore semplice della forza della password (solo un aiuto: decide il server). */
export function passwordStrength(pw: string, minLength: number): { level: 0 | 1 | 2 | 3; label: string } {
  if (!pw) return { level: 0, label: '' };
  const missing = minLength - pw.length;
  if (missing > 0) return { level: 0, label: t('Troppo corta: {missing}', { missing: tp('manca {count} carattere|mancano {count} caratteri', missing) }) };
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  const unique = new Set(pw).size;
  if (unique < 5) return { level: 1, label: t('Debole: troppi caratteri ripetuti') };
  if (pw.length >= minLength + 8 || (pw.length >= minLength + 4 && kinds >= 3)) return { level: 3, label: t('Ottima') };
  if (kinds >= 2) return { level: 2, label: t('Buona') };
  return { level: 1, label: t('Accettabile: allungala per renderla più sicura') };
}
