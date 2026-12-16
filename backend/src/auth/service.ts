/**
 * Accesso vero: account, sessioni lato server, sfide del secondo fattore, collegamenti monouso, codici di recupero.
 * Tutte le letture e scritture passano dalla RLS: prima della scoperta del tenant si usa la sola chiave di ricerca
 * (`app.auth_lookup` = hash del segreto o e-mail normalizzata), poi `app.tenant_id` del tenant della riga trovata.
 */
import { sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import type { Db, Tx } from '../db/client.js';
import type { Principal, Role } from './types.js';
import {
  csrfTokenFor,
  decryptSecret,
  encryptSecret,
  newRecoveryCode,
  normalizeRecoveryCode,
  randomToken,
  recoveryCodeHash,
  sha256hex,
} from './crypto.js';
import { matchTotp } from './totp.js';

export type AccountRow = {
  user_id: string;
  tenant_id: string;
  email_normalized: string;
  password_hash: string | null;
  must_change_password: boolean;
  is_admin: boolean;
  disabled_at: Date | null;
  mfa_required: boolean;
  mfa_secret_enc: string | null;
  mfa_pending_enc: string | null;
  mfa_enabled_at: Date | null;
  mfa_last_step: string | number | null;
  last_login_at: Date | null;
  /** Epoca dei dispositivi riconosciuti (T-167): firmata nel cookie `agh_device`, aumenta a ogni revoca. */
  device_epoch: number;
  name: string;
  role: Role;
  user_active: boolean;
  tenant_name: string;
};

export type SessionCtx = {
  sessionId: string;
  token: string;
  csrfToken: string;
  expiresAt: Date;
  /**
   * Ultima prova dell'identità nella sessione: accesso (creazione), conferma con POST /auth/reauthenticate (T-165) o,
   * per una sessione nata da una rotazione senza credenziali, quella della sessione di partenza (T-170).
   */
  authenticatedAt: Date;
  /**
   * Giro 21: istante in cui QUESTA sessione ha provato il secondo fattore (codice dell'app all'accesso, all'attivazione o
   * in una riautenticazione); null se è stata aperta con la sola password. Per confermare le nomine serve non nullo.
   */
  mfaAt: Date | null;
  principal: Principal;
  account: AccountRow;
};

const rows = <T = any>(r: unknown) => (r as { rows: T[] }).rows;

export const normalizeEmail = (email: string) => email.normalize('NFC').trim().toLowerCase();

export async function setLookup(tx: Tx, key: string) {
  await tx.execute(sql`select set_config('app.auth_lookup', ${key}, true)`);
}
export async function setTenant(tx: Tx, tenantId: string) {
  await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
}

const ACCOUNT_SELECT = sql`
  select a.user_id, a.tenant_id, a.email_normalized, a.password_hash, a.must_change_password, a.is_admin, a.disabled_at,
         a.mfa_required, a.mfa_secret_enc, a.mfa_pending_enc, a.mfa_enabled_at, a.mfa_last_step, a.last_login_at,
         a.device_epoch, u.name, u.role::text as role, u.active as user_active, t.name as tenant_name
  from auth_accounts a join users u on u.id = a.user_id join tenants t on t.id = a.tenant_id`;

export class AuthService {
  readonly key: Buffer;
  constructor(
    readonly db: Db,
    readonly cfg: AppConfig,
    mfaKey: Buffer,
  ) {
    this.key = mfaKey;
  }

  get a() {
    return this.cfg.auth;
  }

  /* ------------------------------------------------------------ account ------------------------------------------------------------ */

  /** Ricerca per e-mail prima di conoscere il tenant (solo la riga con quella e-mail è visibile). */
  async findAccountByEmail(email: string): Promise<AccountRow | null> {
    const norm = normalizeEmail(email);
    return this.db.transaction(async (tx) => {
      await setLookup(tx, norm);
      const r = rows<AccountRow>(await tx.execute(sql`${ACCOUNT_SELECT} where a.email_normalized = ${norm} limit 1`));
      return r[0] ?? null;
    });
  }

  async loadAccount(tx: Tx, userId: string): Promise<AccountRow | null> {
    const r = rows<AccountRow>(await tx.execute(sql`${ACCOUNT_SELECT} where a.user_id = ${userId} limit 1`));
    return r[0] ?? null;
  }

  rolesOf(acc: Pick<AccountRow, 'role' | 'is_admin'>): string[] {
    return acc.is_admin ? [acc.role, 'admin'] : [acc.role];
  }

  mfaRequired(acc: Pick<AccountRow, 'role' | 'is_admin' | 'mfa_required'>): boolean {
    return acc.mfa_required || this.rolesOf(acc).some((r) => this.a.mfaRequiredRoles.includes(r));
  }

  isUsable(acc: AccountRow): boolean {
    return !acc.disabled_at && acc.user_active;
  }

  principalOf(acc: AccountRow): Principal {
    return { userId: acc.user_id, name: acc.name, role: acc.role, tenantId: acc.tenant_id, tenantName: acc.tenant_name, authMethod: 'password' };
  }

  /* ------------------------------------------------------------ sessioni ------------------------------------------------------------ */

  /**
   * Nuova sessione (identificativo sempre nuovo: rotazione al login, dopo il secondo fattore, al cambio di password).
   *
   * T-170: senza `inherit` la sessione nasce da una prova d'identità appena fatta (password e, se attivo, secondo
   * fattore): vale come autenticazione recente e riceve una scadenza assoluta nuova. Con `inherit` (rotazione SENZA
   * prova d'identità completa: «esci da tutti i dispositivi», cambio password con il secondo fattore attivo) la
   * sessione nuova eredita l'istante dell'ultima autenticazione e la scadenza assoluta della sessione da cui nasce:
   * ruotare la sessione non rinnova mai né la finestra delle azioni forti né il limite delle 8 ore.
   * L'istante ereditato va in `reauthenticated_at` (può essere anteriore a `created_at`): `resolveSession` legge
   * l'ultima autenticazione come `coalesce(reauthenticated_at, created_at)`.
   */
  async createSession(tx: Tx, acc: AccountRow, inherit?: Pick<SessionCtx, 'authenticatedAt' | 'expiresAt'> & { mfaAt?: Date | null }, mfa = false): Promise<{ token: string; expiresAt: Date }> {
    const token = randomToken(32);
    // secondo fattore provato in questa sessione: ora (accesso con il codice) o ereditato dalla sessione di partenza
    const mfaAt = inherit ? (inherit.mfaAt ? inherit.mfaAt.toISOString() : null) : mfa ? new Date().toISOString() : null;
    const r = rows(
      await tx.execute(
        inherit
          ? sql`
        insert into auth_sessions (tenant_id, user_id, token_hash, expires_at, reauthenticated_at, mfa_at)
        values (${acc.tenant_id}, ${acc.user_id}, ${sha256hex(token)},
                least(${inherit.expiresAt.toISOString()}::timestamptz, now() + make_interval(secs => ${this.a.absoluteTimeoutSeconds})),
                least(${inherit.authenticatedAt.toISOString()}::timestamptz, now()), ${mfaAt}::timestamptz)
        returning expires_at`
          : sql`
        insert into auth_sessions (tenant_id, user_id, token_hash, expires_at, mfa_at)
        values (${acc.tenant_id}, ${acc.user_id}, ${sha256hex(token)}, now() + make_interval(secs => ${this.a.absoluteTimeoutSeconds}), ${mfaAt}::timestamptz)
        returning expires_at`,
      ),
    );
    if (!inherit) await tx.execute(sql`update auth_accounts set last_login_at = now(), updated_at = now() where user_id = ${acc.user_id}`);
    return { token, expiresAt: new Date(r[0].expires_at) };
  }

  async revokeSession(tx: Tx, sessionId: string, reason: string) {
    await tx.execute(sql`update auth_sessions set revoked_at = now(), revoked_reason = ${reason} where id = ${sessionId} and revoked_at is null`);
  }

  /** Chiude tutte le sessioni dell'utente (tranne, se indicata, una). Restituisce quante. */
  async revokeAllSessions(tx: Tx, userId: string, reason: string, exceptId?: string): Promise<number> {
    const r = rows(
      await tx.execute(sql`
        update auth_sessions set revoked_at = now(), revoked_reason = ${reason}
        where user_id = ${userId} and revoked_at is null ${exceptId ? sql`and id <> ${exceptId}` : sql``}
        returning id`),
    );
    return r.length;
  }

  /** Revoca tutti i cookie di dispositivo riconosciuto dell'utente (T-167): l'epoca firmata nei cookie cambia. */
  async bumpDeviceEpoch(tx: Tx, userId: string) {
    await tx.execute(sql`update auth_accounts set device_epoch = device_epoch + 1, updated_at = now() where user_id = ${userId}`);
  }

  /** Conferma dell'identità dentro la sessione (T-165): l'autenticazione torna «recente». */
  async markReauthenticated(tx: Tx, sessionId: string, mfa = false): Promise<Date> {
    const r = rows(await tx.execute(sql`update auth_sessions set reauthenticated_at = now() ${mfa ? sql`, mfa_at = now()` : sql``} where id = ${sessionId} returning reauthenticated_at`));
    return new Date(r[0]?.reauthenticated_at ?? Date.now());
  }

  /** Fino a quando l'autenticazione della sessione vale come «recente» per le azioni forti. */
  recentAuthUntil(ctx: Pick<SessionCtx, 'authenticatedAt'>): Date {
    return new Date(ctx.authenticatedAt.getTime() + this.a.reauthWindowSeconds * 1000);
  }

  isRecentlyAuthenticated(ctx: Pick<SessionCtx, 'authenticatedAt'>): boolean {
    return this.recentAuthUntil(ctx).getTime() > Date.now();
  }

  /** Annulla collegamenti di invito/reimpostazione e sfide aperte dell'utente. */
  async revokeTokensAndChallenges(tx: Tx, userId: string) {
    await tx.execute(sql`update auth_tokens set revoked_at = now() where user_id = ${userId} and used_at is null and revoked_at is null`);
    await tx.execute(sql`update auth_challenges set consumed_at = now() where user_id = ${userId} and consumed_at is null`);
  }

  /**
   * Sessione del cookie: valida se non revocata, non oltre la scadenza assoluta né quella per inattività, con account
   * attivo. `activity` = richiesta fatta dall'utente (non `X-Activity: background`): azzera l'inattività.
   */
  async resolveSession(token: string, activity: boolean): Promise<SessionCtx | null> {
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return null;
    const hash = sha256hex(token);
    return this.db.transaction(async (tx) => {
      await setLookup(tx, hash);
      const s = rows(
        await tx.execute(sql`
          select id, tenant_id, user_id, expires_at, coalesce(reauthenticated_at, created_at) as authenticated_at, mfa_at,
                 (expires_at <= now()) as abs_expired,
                 (last_activity_at <= now() - make_interval(secs => ${this.a.idleTimeoutSeconds})) as idle_expired,
                 extract(epoch from (now() - last_activity_at))::float as since
          from auth_sessions where token_hash = ${hash} and revoked_at is null limit 1`),
      )[0];
      if (!s) return null;
      await setTenant(tx, s.tenant_id);
      if (s.abs_expired || s.idle_expired) {
        await this.revokeSession(tx, s.id, s.abs_expired ? 'expired' : 'idle');
        return null;
      }
      const acc = await this.loadAccount(tx, s.user_id);
      if (!acc || !this.isUsable(acc)) {
        await this.revokeSession(tx, s.id, 'account_disabled');
        return null;
      }
      // scrittura risparmiata se l'ultima attività è di pochi secondi fa
      if (activity && Number(s.since) > 5) {
        await tx.execute(sql`update auth_sessions set last_activity_at = now() where id = ${s.id}`);
      }
      return {
        sessionId: s.id,
        token,
        csrfToken: csrfTokenFor(token),
        expiresAt: new Date(s.expires_at),
        authenticatedAt: new Date(s.authenticated_at),
        mfaAt: s.mfa_at ? new Date(s.mfa_at) : null,
        principal: this.principalOf(acc),
        account: acc,
      };
    });
  }

  /* ------------------------------------------------------------ sfide ------------------------------------------------------------ */

  async createChallenge(tx: Tx, acc: AccountRow, kind: 'mfa_verify' | 'mfa_setup'): Promise<string> {
    const id = randomToken(32);
    await tx.execute(sql`
      insert into auth_challenges (tenant_id, user_id, id_hash, kind, expires_at)
      values (${acc.tenant_id}, ${acc.user_id}, ${sha256hex(id)}, ${kind}, now() + make_interval(secs => ${this.a.challengeTtlSeconds}))`);
    return id;
  }

  /**
   * Sfida valida (non scaduta, non consumata, del tipo atteso) → riga e account, nella transazione `tx` già legata al
   * tenant della sfida. Altrimenti null (il chiamante risponde 410 CHALLENGE_EXPIRED).
   */
  async openChallenge(tx: Tx, challengeId: string, kind: 'mfa_verify' | 'mfa_setup') {
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(challengeId)) return null;
    const hash = sha256hex(challengeId);
    await setLookup(tx, hash);
    const c = rows(
      await tx.execute(sql`
        select id, tenant_id, user_id, failures, ceil(extract(epoch from (expires_at - now())))::int as remaining
        from auth_challenges where id_hash = ${hash} and kind = ${kind} and consumed_at is null and expires_at > now()
        limit 1`),
    )[0];
    if (!c) return null;
    await setTenant(tx, c.tenant_id);
    const acc = await this.loadAccount(tx, c.user_id);
    if (!acc) return null;
    return { id: c.id as string, failures: Number(c.failures), remaining: Number(c.remaining), acc };
  }

  async consumeChallenge(tx: Tx, id: string): Promise<boolean> {
    const r = rows(await tx.execute(sql`update auth_challenges set consumed_at = now() where id = ${id} and consumed_at is null returning id`));
    return r.length === 1;
  }

  /* ------------------------------------------------------------ secondo fattore ------------------------------------------------------------ */

  decryptMfa(acc: Pick<AccountRow, 'user_id'>, enc: string): string {
    return decryptSecret(this.key, enc, `totp:${acc.user_id}`);
  }
  encryptMfa(acc: Pick<AccountRow, 'user_id'>, secret: string): string {
    return encryptSecret(this.key, secret, `totp:${acc.user_id}`);
  }

  /**
   * Verifica un codice TOTP del segreto attivo con protezione dal riuso (aggiornamento condizionato di
   * `mfa_last_step`, atomico anche tra richieste concorrenti) oppure un codice di recupero (monouso).
   */
  async verifySecondFactor(tx: Tx, acc: AccountRow, rawCode: string): Promise<'totp' | 'recovery' | null> {
    const code = normalizeRecoveryCode(rawCode);
    if (/^\d{6}$/.test(code)) {
      if (!acc.mfa_secret_enc) return null;
      const last = acc.mfa_last_step === null ? null : Number(acc.mfa_last_step);
      const step = matchTotp(this.decryptMfa(acc, acc.mfa_secret_enc), code, last);
      if (step === null) return null;
      const r = rows(
        await tx.execute(sql`
          update auth_accounts set mfa_last_step = ${step}, updated_at = now()
          where user_id = ${acc.user_id} and (mfa_last_step is null or mfa_last_step < ${step}) returning user_id`),
      );
      return r.length ? 'totp' : null;
    }
    if (/^[A-Z0-9]{8}$/.test(code)) {
      const r = rows(
        await tx.execute(sql`
          update auth_recovery_codes set used_at = now()
          where user_id = ${acc.user_id} and code_hash = ${recoveryCodeHash(this.key, code)} and used_at is null returning id`),
      );
      return r.length ? 'recovery' : null;
    }
    return null;
  }

  /** Nuovi 10 codici di recupero (i precedenti sono cancellati); in chiaro solo nella risposta. */
  async replaceRecoveryCodes(tx: Tx, acc: AccountRow): Promise<string[]> {
    await tx.execute(sql`delete from auth_recovery_codes where user_id = ${acc.user_id}`);
    const codes = new Set<string>();
    while (codes.size < 10) codes.add(newRecoveryCode());
    for (const c of codes) {
      await tx.execute(sql`
        insert into auth_recovery_codes (tenant_id, user_id, code_hash)
        values (${acc.tenant_id}, ${acc.user_id}, ${recoveryCodeHash(this.key, normalizeRecoveryCode(c))})`);
    }
    return [...codes];
  }

  async clearMfa(tx: Tx, userId: string) {
    await tx.execute(sql`
      update auth_accounts set mfa_secret_enc = null, mfa_pending_enc = null, mfa_pending_at = null, mfa_enabled_at = null,
        mfa_last_step = null, device_epoch = device_epoch + 1, updated_at = now() where user_id = ${userId}`);
    await tx.execute(sql`delete from auth_recovery_codes where user_id = ${userId}`);
  }

  /* ------------------------------------------------------------ collegamenti ------------------------------------------------------------ */

  /** Nuovo collegamento di invito o reimpostazione: annulla i precedenti dell'utente. Il token è restituito una volta sola. */
  async issueToken(tx: Tx, acc: Pick<AccountRow, 'user_id' | 'tenant_id'>, purpose: 'invite' | 'reset', createdBy: string | null, opts: { ttlSeconds?: number } = {}) {
    await tx.execute(sql`update auth_tokens set revoked_at = now() where user_id = ${acc.user_id} and used_at is null and revoked_at is null`);
    const token = randomToken(32);
    const base = purpose === 'invite' ? this.a.inviteTtlHours * 3600 : this.a.resetTtlMinutes * 60;
    // giro 34: durata più breve per i collegamenti chiesti dalla persona stessa («password dimenticata»)
    const ttl = opts.ttlSeconds ? Math.min(base, Math.max(60, Math.floor(opts.ttlSeconds))) : base;
    const r = rows(
      await tx.execute(sql`
        insert into auth_tokens (tenant_id, user_id, token_hash, purpose, created_by, expires_at)
        values (${acc.tenant_id}, ${acc.user_id}, ${sha256hex(token)}, ${purpose}, ${createdBy}, now() + make_interval(secs => ${ttl}))
        returning expires_at`),
    );
    return { token, link: `${this.a.publicBaseUrl}/password/imposta/${token}`, expiresAt: new Date(r[0].expires_at) };
  }

  /**
   * Collegamento dal token: `missing` (sconosciuto, usato o annullato), `expired` (con lo scopo) oppure valido, nella
   * transazione `tx` legata al tenant del collegamento.
   */
  async openToken(tx: Tx, token: string) {
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(token)) return { state: 'missing' as const };
    const hash = sha256hex(token);
    await setLookup(tx, hash);
    const t = rows(
      await tx.execute(sql`
        select id, tenant_id, user_id, purpose, expires_at, delivery, code_via, code_holder_id, code_hash, (expires_at <= now()) as expired
        from auth_tokens where token_hash = ${hash} and used_at is null and revoked_at is null limit 1`),
    )[0];
    if (!t) return { state: 'missing' as const };
    await setTenant(tx, t.tenant_id);
    if (t.expired) return { state: 'expired' as const, purpose: t.purpose as 'invite' | 'reset' };
    const acc = await this.loadAccount(tx, t.user_id);
    if (!acc || !this.isUsable(acc)) return { state: 'missing' as const };
    return {
      state: 'valid' as const, id: t.id as string, purpose: t.purpose as 'invite' | 'reset', expiresAt: new Date(t.expires_at), acc,
      delivery: (t.delivery ?? null) as 'email' | 'email_confirmed' | 'email_unconfirmed' | 'handover' | null,
      // giro 27 (T-235): consegna a conoscenza divisa — il collegamento da solo non basta
      code: t.code_via ? { via: t.code_via as 'proposer' | 'email', holderId: (t.code_holder_id ?? null) as string | null, hash: (t.code_hash ?? null) as string | null } : null,
    };
  }

  /** Lettura della sessione per il corpo di GET /auth/session. */
  sessionBody(ctx: SessionCtx) {
    const acc = ctx.account;
    return {
      user: {
        id: acc.user_id,
        name: acc.name,
        email: acc.email_normalized,
        roles: this.rolesOf(acc),
        tenantId: acc.tenant_id,
        tenantName: acc.tenant_name,
      },
      csrfToken: ctx.csrfToken,
      expiresAt: ctx.expiresAt.toISOString(),
      idleTimeoutSeconds: this.a.idleTimeoutSeconds,
      mfa: { enabled: !!acc.mfa_enabled_at && !!acc.mfa_secret_enc, required: this.mfaRequired(acc) },
      mustChangePassword: acc.must_change_password,
      // auth-0.1.3: fino a quando valgono le azioni forti dell'amministratore senza una nuova conferma dell'identità
      recentAuthUntil: this.recentAuthUntil(ctx).toISOString(),
    };
  }
}

/* ------------------------------------------------------------ cookie ------------------------------------------------------------ */

export function sessionCookieName(cfg: AppConfig) {
  return cfg.auth.cookieSecure ? '__Host-agh_session' : 'agh_session';
}

/** Valore di un cookie; più cookie con lo stesso nome e valori diversi (cookie tossing) → nessuno. */
function readCookie(req: FastifyRequest, name: string): string | null {
  const raw = req.headers.cookie;
  if (typeof raw !== 'string' || !raw) return null;
  const values = new Set<string>();
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) values.add(part.slice(i + 1).trim());
  }
  return values.size === 1 ? [...values][0] : null;
}

/** Valore del cookie di sessione; più cookie con lo stesso nome e valori diversi (cookie tossing) → nessuno. */
export function readSessionCookie(req: FastifyRequest, cfg: AppConfig): string | null {
  return readCookie(req, sessionCookieName(cfg));
}

/** Cookie di dispositivo riconosciuto (T-154/T-156): emesso dopo un accesso completo riuscito. */
export function deviceCookieName(cfg: AppConfig) {
  return cfg.auth.cookieSecure ? '__Host-agh_device' : 'agh_device';
}

export function readDeviceCookie(req: FastifyRequest, cfg: AppConfig): string | null {
  return cfg.auth.deviceCookieDays > 0 ? readCookie(req, deviceCookieName(cfg)) : null;
}

export function deviceCookie(cfg: AppConfig, token: string) {
  const secure = cfg.auth.cookieSecure ? '; Secure' : '';
  return `${deviceCookieName(cfg)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${cfg.auth.deviceCookieDays * 86400}${secure}`;
}

/** Cookie di sessione; con `expiresAt` (sessione che eredita la scadenza assoluta, T-170) la durata è quella residua. */
export function sessionCookie(cfg: AppConfig, token: string, expiresAt?: Date) {
  const secure = cfg.auth.cookieSecure ? '; Secure' : '';
  const maxAge = expiresAt
    ? Math.max(1, Math.min(cfg.auth.absoluteTimeoutSeconds, Math.ceil((expiresAt.getTime() - Date.now()) / 1000)))
    : cfg.auth.absoluteTimeoutSeconds;
  return `${sessionCookieName(cfg)}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function clearSessionCookie(cfg: AppConfig) {
  const secure = cfg.auth.cookieSecure ? '; Secure' : '';
  return `${sessionCookieName(cfg)}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}
