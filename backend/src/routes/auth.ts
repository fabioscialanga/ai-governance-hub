/**
 * Accesso vero (contratto docs/contratto-api-auth.md, auth-0.1.2): /auth/* pubbliche e di sessione.
 * Regole di sicurezza: nessuna enumerazione (stessa risposta e stesso lavoro per e-mail inesistenti), tentativi
 * limitati con blocco progressivo, rotazione della sessione, segreti mai in log/audit/risposte (salvo il segreto TOTP
 * in `setup` e i codici di recupero in `enable`, mostrati una sola volta all'interessato).
 *
 * Giro 19 (verifica OWASP):
 *  - T-155: ogni tentativo (password, TOTP, codice di recupero, collegamento) si PRENOTA in modo atomico prima della
 *    verifica (`reserveAttempt`); la sfida del secondo fattore conta i tentativi con un aggiornamento condizionato.
 *  - T-154: l'indirizzo non blocca più l'accesso: oltre il limite RALLENTA chi non ha un dispositivo riconosciuto.
 *  - T-156: il blocco per account vale per i dispositivi non riconosciuti; con il cookie di dispositivo emesso dopo un
 *    accesso riuscito il titolare entra anche durante un blocco provocato da altri (OWASP, «device cookies»).
 *  - T-157: attivare (da «Il mio accesso») o disattivare il secondo fattore richiede la password attuale; dopo il cambio
 *    dei fattori tutte le altre sessioni sono chiuse.
 *  - T-162: eventi di sicurezza con indirizzo e user agent in `security_events` (aggregati, a scadenza).
 * Riprova (auth-0.1.3):
 *  - T-165: POST /auth/reauthenticate (password + codice se attivo) rende «recente» l'autenticazione per le azioni forti.
 *  - T-166: rallentamento per indirizzo con coda FIFO ad attesa limitata (slowdown.ts), non più 429 a posti pieni.
 *  - T-167: cookie di dispositivo con data firmata e «epoca» dell'account; revoca a ogni cambio di credenziali e con
 *    POST /auth/logout-everywhere.
 */
import { notifyCredentialChange } from '../notifications/security-notices.js';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppDeps } from '../app.js';
import { withTenant, type Tx } from '../db/client.js';
import { AppError, unauthenticated, validationError } from '../errors.js';
import { parse } from '../http/validation.js';
import { recordEvent } from '../audit/audit.js';
import { deliverAccessLink, emailEnabled, enqueueForgotAck } from '../email/outbox.js';
import { accessLinkRoute } from '../email/tenant-mail.js';
import type { Principal } from '../auth/types.js';
import { activationCodeHash, dummyHash, hashPassword, needsRehash, newDeviceToken, safeEqual, verifyDeviceToken, verifyPassword } from '../auth/crypto.js';
import { passwordReasons } from '../auth/password-policy.js';
import { clearFailures, countFailure, failuresInWindow, lockNow, releaseAttempt, reserveAttempt, throttleKey, type Reservation } from '../auth/throttle.js';
import { acquireSlot, sleep, slotLimits, slowdownDelayMs } from '../auth/slowdown.js';
import type { SecurityEvents } from '../auth/security-events.js';
import { matchTotp, newTotpSecret, otpauthUri } from '../auth/totp.js';
import {
  AuthService,
  clearSessionCookie,
  deviceCookie,
  normalizeEmail,
  readDeviceCookie,
  sessionCookie,
  setTenant,
  type AccountRow,
} from '../auth/service.js';

const tooMany = (reply: FastifyReply, seconds: number) => {
  const s = Math.max(1, Math.ceil(seconds));
  reply.header('Retry-After', String(s));
  return new AppError(429, 'TOO_MANY_ATTEMPTS', 'Troppi tentativi: riprova più tardi', { retryAfterSeconds: s });
};
const invalidCredentials = () => new AppError(401, 'INVALID_CREDENTIALS', 'E-mail o password non corretti');
const challengeExpired = () => new AppError(410, 'CHALLENGE_EXPIRED', 'Il passaggio di accesso è scaduto: accedi di nuovo');
const invalidCode = (status: 400 | 401) => new AppError(status, 'INVALID_CODE', 'Codice non valido');
const invalidCurrent = () => new AppError(400, 'INVALID_CURRENT_PASSWORD', 'La password attuale non è corretta');
const weak = (reasons: string[]) => new AppError(400, 'WEAK_PASSWORD', 'La password non rispetta le regole', { reasons });
const tokenMissing = () => new AppError(404, 'NOT_FOUND', 'Collegamento non valido o già usato');
const tokenExpired = (purpose: string) => new AppError(410, 'TOKEN_EXPIRED', 'Collegamento scaduto', { purpose });
/** Azione forte senza autenticazione recente (T-165): il frontend chiede password (e codice) e chiama /auth/reauthenticate. */
export const reauthRequired = () =>
  new AppError(403, 'REAUTH_REQUIRED', 'Per questa operazione conferma la tua identità (password e, se attivo, codice del secondo fattore)', {
    reauthenticate: '/api/v1/auth/reauthenticate',
  });

const zEmail = z.string().trim().min(3).max(254);
const zSecret = z.string().min(1).max(4096);
const zOpaque = z.string().min(1).max(200);
const zCode = z.string().min(1).max(64);

const mfaEnabled = (acc: AccountRow) => !!acc.mfa_enabled_at && !!acc.mfa_secret_enc;
const accountLabel = (acc: AccountRow) => acc.name;
const rows = <T = any>(r: unknown) => (r as { rows: T[] }).rows;

export async function authRoutes(app: FastifyInstance, deps: AppDeps, svc: AuthService, opts: { demoMode: boolean; security: SecurityEvents }) {
  const { db, cfg } = deps;
  const a = cfg.auth;
  const sec = opts.security;

  /** Evento del registro dell'organizzazione dell'account (stessa transazione della modifica). */
  const audit = (tx: Tx, acc: AccountRow, actor: Principal | null, action: string, summary: string, after?: Record<string, unknown>) =>
    recordEvent(tx, actor, acc.tenant_id, { action, entityType: 'user', entityId: acc.user_id, summary, after: after ?? null });

  /**
   * Evento registrato DOPO l'invio della risposta: per gli esiti che non devono differire nei tempi tra account
   * esistenti e inesistenti (login fallito, password dimenticata).
   */
  const later = (req: FastifyRequest, fn: () => Promise<void>) => {
    (req.authAfter ??= []).push(fn);
  };
  const secEvent = (req: FastifyRequest, kind: string, acc?: Pick<AccountRow, 'tenant_id' | 'user_id'> | null, subject?: string) =>
    sec.later(req, { kind, tenantId: acc?.tenant_id ?? null, userId: acc?.user_id ?? null, subject: subject ?? null });

  /**
   * Cookie di sessione (sempre il primo) e, dopo un accesso completo o una conferma dell'identità nello stesso browser,
   * il cookie di dispositivo riconosciuto, firmato con l'epoca ATTUALE dell'account (`deviceFor` va letto dopo
   * l'eventuale aumento dell'epoca).
   */
  const setCookies = (reply: FastifyReply, token: string, deviceFor?: Pick<AccountRow, 'user_id' | 'device_epoch'>, expiresAt?: Date) => {
    const list = [sessionCookie(cfg, token, expiresAt)];
    if (deviceFor && a.deviceCookieDays > 0) list.push(deviceCookie(cfg, newDeviceToken(svc.key, deviceFor.user_id, Number(deviceFor.device_epoch))));
    reply.header('Set-Cookie', list.length === 1 ? list[0] : list);
  };

  /** Nonce del cookie di dispositivo se è valido per l'account (firma, epoca attuale, non scaduto), altrimenti null. */
  const trustedDevice = (req: FastifyRequest, acc: AccountRow | null): string | null => {
    if (!acc) return null;
    const raw = readDeviceCookie(req, cfg);
    return raw ? verifyDeviceToken(svc.key, raw, acc.user_id, Number(acc.device_epoch), a.deviceCookieDays * 86400) : null;
  };

  /** Epoca dei dispositivi aumentata (T-167) e account riletto, nella transazione del cambio. */
  async function revokeDevices(tx: Tx, userId: string): Promise<AccountRow> {
    await svc.bumpDeviceEpoch(tx, userId);
    return (await svc.loadAccount(tx, userId))!;
  }

  /** Riautenticazione con la password attuale (azioni sensibili): prenotazione, verifica, blocco al max-esimo errore. */
  async function reauthenticate(req: FastifyRequest, reply: FastifyReply, acc: AccountRow, password: string): Promise<string> {
    return (await reauthenticateRes(req, reply, acc, password)).key;
  }
  async function reauthenticateRes(req: FastifyRequest, reply: FastifyReply, acc: AccountRow, password: string): Promise<{ key: string; res: Reservation }> {
    const key = throttleKey('sensitive-user', acc.user_id);
    const res = await reserveAttempt(db, key, { max: a.maxFailures }, a);
    if (!res.allowed) throw tooMany(reply, res.retryAfter);
    const ok = (await verifyPassword(password, acc.password_hash ?? (await dummyHash(a.argon2)), a.argon2)) && !!acc.password_hash;
    if (!ok) {
      secEvent(req, 'auth.reauth_failed', acc);
      if (res.last) throw tooMany(reply, await lockNow(db, key, a));
      throw invalidCurrent();
    }
    return { key, res };
  }

  /* ------------------------------------------------------------ configurazione e sessione ------------------------------------------------------------ */

  app.get('/auth/config', async () => ({
    demoMode: opts.demoMode,
    passwordPolicy: { minLength: a.passwordMinLength, maxLength: a.passwordMaxLength },
    mfa: { available: true },
    // invio delle e-mail acceso o spento (nessun altro dettaglio della configurazione)
    emailEnabled: emailEnabled(),
  }));

  app.get('/auth/session', async (req, reply) => {
    const s = req.authSession;
    if (!s) {
      if (req.headers.cookie) reply.header('Set-Cookie', clearSessionCookie(cfg));
      throw unauthenticated();
    }
    return svc.sessionBody(s);
  });

  /* ------------------------------------------------------------ accesso ------------------------------------------------------------ */

  app.post('/auth/login', async (req, reply) => {
    const b = parse(z.object({ email: zEmail, password: zSecret }), req.body);
    const email = normalizeEmail(b.email);
    const acc = await svc.findAccountByEmail(email);
    const emailKey = throttleKey('login-email', email);
    const ipKey = throttleKey('login-ip', req.ip);

    // 1. prenotazione atomica del tentativo (T-155). Dispositivo riconosciuto per questo account → contatore suo
    //    (il blocco provocato da altri sull'e-mail non lo riguarda, T-156); se il dispositivo è a sua volta in blocco
    //    vale come sconosciuto.
    let key = emailKey;
    let res: Reservation | null = null;
    let trusted = false;
    const device = trustedDevice(req, acc);
    if (device) {
      const dk = throttleKey('login-device', device);
      const dr = await reserveAttempt(db, dk, { max: a.maxFailures }, a);
      if (dr.allowed) {
        key = dk;
        res = dr;
        trusted = true;
      }
    }
    if (!res) {
      res = await reserveAttempt(db, emailKey, { max: a.maxFailures }, a);
      if (!res.allowed) {
        secEvent(req, acc ? 'auth.login_throttled' : 'auth.login_throttled_unknown', acc, acc ? undefined : email);
        throw tooMany(reply, res.retryAfter);
      }
    }

    // 2. rallentamento per indirizzo (T-154/T-166): mai un blocco; posti per indirizzo con coda FIFO ad attesa limitata
    //    (il tempo in coda vale come ritardo); 429 solo con coda piena o tetto globale. Dispositivi riconosciuti esclusi.
    let release: (() => void) | null = null;
    if (!trusted) {
      const delay = slowdownDelayMs(await failuresInWindow(db, ipKey, a), a);
      if (delay > 0) {
        const slot = await acquireSlot(ipKey, slotLimits(a));
        if (!slot) {
          await releaseAttempt(db, key);
          secEvent(req, 'auth.login_slowdown_busy', acc, acc ? undefined : email);
          throw tooMany(reply, delay / 1000);
        }
        release = slot.release;
        secEvent(req, 'auth.login_slowed', acc, acc ? undefined : email);
        if (delay > slot.waitedMs) await sleep(delay - slot.waitedMs);
      }
    }

    // 3. verifica: sempre un Argon2id (hash vero oppure fittizio: e-mail sconosciuta, account invitato senza password)
    let ok = false;
    try {
      const hash = acc?.password_hash ?? (await dummyHash(a.argon2));
      ok = (await verifyPassword(b.password, hash, a.argon2)) && !!acc?.password_hash;
    } finally {
      release?.();
    }

    if (!ok || !acc) {
      const lock = res.last ? await lockNow(db, key, a) : 0;
      await countFailure(db, ipKey, a);
      req.log.info({ event: 'auth.login_failed', locked: lock > 0, trustedDevice: trusted }, 'accesso non riuscito');
      secEvent(req, acc ? 'auth.login_failed' : 'auth.login_failed_unknown', acc, acc ? undefined : email);
      if (acc) {
        later(req, () =>
          withTenant(db, acc.tenant_id, async (tx) => {
            await audit(tx, acc, null, 'auth.login_failed', `Accesso non riuscito per l’account di ${accountLabel(acc)}: credenziali errate`);
            if (lock > 0) {
              await audit(
                tx,
                acc,
                null,
                'auth.login_locked',
                trusted
                  ? `Accesso bloccato per ${lock} secondi dopo troppi tentativi da un dispositivo riconosciuto di ${accountLabel(acc)}`
                  : `Accesso bloccato per ${lock} secondi dopo troppi tentativi sull’account di ${accountLabel(acc)} (i dispositivi riconosciuti del titolare restano ammessi)`,
                { lockSeconds: lock, trustedDevice: trusted },
              );
            }
          }),
        );
      }
      if (lock > 0) throw tooMany(reply, lock);
      throw invalidCredentials();
    }

    // successo: si azzera il contatore usato (quello del dispositivo non tocca il blocco sull'e-mail provocato da altri)
    await clearFailures(db, key);
    if (!svc.isUsable(acc)) {
      await withTenant(db, acc.tenant_id, (tx) => audit(tx, acc, null, 'auth.login_denied_disabled', `Accesso rifiutato: account di ${accountLabel(acc)} disattivato`));
      secEvent(req, 'auth.login_denied_disabled', acc);
      throw new AppError(423, 'ACCOUNT_DISABLED', 'Account disattivato: rivolgiti all’amministratore');
    }
    const rehash = needsRehash(acc.password_hash!, a.argon2) ? await hashPassword(b.password, a.argon2) : null;

    // contro la fixation: una sessione già presente nel browser si chiude sempre
    const old = req.authSession;
    if (old) await withTenant(db, old.principal.tenantId, (tx) => svc.revokeSession(tx, old.sessionId, 'relogin'));

    const out = await withTenant(db, acc.tenant_id, async (tx) => {
      if (rehash) await tx.execute(sql`update auth_accounts set password_hash = ${rehash}, updated_at = now() where user_id = ${acc.user_id}`);
      if (mfaEnabled(acc)) return { status: 'mfa_required' as const, challengeId: await svc.createChallenge(tx, acc, 'mfa_verify') };
      if (svc.mfaRequired(acc)) return { status: 'mfa_setup_required' as const, challengeId: await svc.createChallenge(tx, acc, 'mfa_setup') };
      const s = await svc.createSession(tx, acc);
      await audit(tx, acc, svc.principalOf(acc), 'auth.login_succeeded', `Accesso con e-mail e password di ${accountLabel(acc)}`, { mfa: false, trustedDevice: trusted });
      return { status: 'ok' as const, token: s.token };
    });
    if (out.status === 'ok') {
      secEvent(req, 'auth.login_succeeded', acc);
      setCookies(reply, out.token, acc);
      return { status: 'ok' };
    }
    secEvent(req, 'auth.password_accepted', acc);
    return out;
  });

  /* ------------------------------------------------------------ secondo fattore ------------------------------------------------------------ */

  /**
   * Prenotazione atomica di un tentativo sulla sfida (T-155): aggiornamento condizionato, la riga resta bloccata fino
   * alla fine della transazione. null = tentativi della sfida esauriti.
   */
  async function reserveChallenge(tx: Tx, challengeId: string): Promise<number | null> {
    const r = rows(await tx.execute(sql`update auth_challenges set failures = failures + 1 where id = ${challengeId} and failures < ${a.maxFailures} returning failures`));
    return r.length ? Number(r[0].failures) : null;
  }

  app.post('/auth/mfa/verify', async (req, reply) => {
    const b = parse(z.object({ challengeId: zOpaque, code: zCode }), req.body);
    const r = await db.transaction(async (tx) => {
      const c = await svc.openChallenge(tx, b.challengeId, 'mfa_verify');
      if (!c) return { kind: 'expired' as const };
      if (!svc.isUsable(c.acc)) {
        await svc.consumeChallenge(tx, c.id);
        return { kind: 'expired' as const };
      }
      const userKey = throttleKey('mfa-user', c.acc.user_id);
      const ur = await reserveAttempt(tx, userKey, { max: a.maxFailures }, a);
      if (!ur.allowed) return { kind: 'locked' as const, seconds: ur.retryAfter, acc: c.acc };
      const n = await reserveChallenge(tx, c.id);
      if (n === null) return { kind: 'locked' as const, seconds: c.remaining, acc: c.acc };
      const method = await svc.verifySecondFactor(tx, c.acc, b.code);
      if (!method) {
        await audit(tx, c.acc, null, 'auth.mfa_failed', `Codice del secondo fattore errato per l’account di ${accountLabel(c.acc)}`);
        if (ur.last) {
          const lock = await lockNow(tx, userKey, a);
          await audit(tx, c.acc, null, 'auth.mfa_locked', `Secondo fattore bloccato per ${lock} secondi sull’account di ${accountLabel(c.acc)}`, { lockSeconds: lock });
          return { kind: 'locked' as const, seconds: lock, acc: c.acc, failed: true };
        }
        if (n >= a.maxFailures) return { kind: 'locked' as const, seconds: c.remaining, acc: c.acc, failed: true };
        return { kind: 'invalid' as const, acc: c.acc };
      }
      if (!(await svc.consumeChallenge(tx, c.id))) return { kind: 'expired' as const };
      await clearFailures(tx, userKey);
      // giro 21: la sessione ricorda di essere stata aperta con il codice dell'app (non con un codice di recupero)
      const s = await svc.createSession(tx, c.acc, undefined, method !== 'recovery');
      const p = svc.principalOf(c.acc);
      if (method === 'recovery') {
        await audit(tx, c.acc, p, 'auth.recovery_code_used', `Usato un codice di recupero per l’accesso di ${accountLabel(c.acc)}`);
      }
      await audit(tx, c.acc, p, 'auth.login_succeeded', `Accesso con e-mail, password e secondo fattore di ${accountLabel(c.acc)}`, { mfa: true, method });
      return { kind: 'ok' as const, token: s.token, acc: c.acc, method };
    });
    if (r.kind === 'expired') throw challengeExpired();
    if (r.kind === 'locked') {
      secEvent(req, 'failed' in r ? 'auth.mfa_failed' : 'auth.mfa_throttled', r.acc);
      throw tooMany(reply, r.seconds);
    }
    if (r.kind === 'invalid') {
      secEvent(req, 'auth.mfa_failed', r.acc);
      throw invalidCode(401);
    }
    secEvent(req, r.method === 'recovery' ? 'auth.login_succeeded_recovery' : 'auth.login_succeeded', r.acc);
    setCookies(reply, r.token, r.acc);
    return { status: 'ok' };
  });

  /** Account per setup/enable: dalla sfida di attivazione obbligata oppure dalla sessione. */
  async function setupSubject(tx: Tx, req: FastifyRequest, challengeId: string | undefined) {
    if (challengeId !== undefined) {
      const c = await svc.openChallenge(tx, challengeId, 'mfa_setup');
      if (!c || !svc.isUsable(c.acc)) throw challengeExpired();
      return { acc: c.acc, challenge: c };
    }
    const s = req.authSession;
    if (!s) throw unauthenticated();
    await setTenant(tx, s.principal.tenantId);
    const acc = await svc.loadAccount(tx, s.principal.userId);
    if (!acc) throw unauthenticated();
    return { acc, challenge: null };
  }

  // Generare il segreto in attesa non cambia i fattori (serve `enable`, che con la sessione chiede la password).
  app.post('/auth/mfa/setup', async (req) => {
    const b = parse(z.object({ challengeId: zOpaque.optional() }), req.body ?? {});
    return db.transaction(async (tx) => {
      const { acc } = await setupSubject(tx, req, b.challengeId);
      if (mfaEnabled(acc)) throw new AppError(409, 'MFA_ALREADY_ENABLED', 'Il secondo fattore è già attivo');
      const secret = newTotpSecret();
      await tx.execute(sql`
        update auth_accounts set mfa_pending_enc = ${svc.encryptMfa(acc, secret)}, mfa_pending_at = now(), updated_at = now()
        where user_id = ${acc.user_id}`);
      return { secret, otpauthUri: otpauthUri(secret, acc.email_normalized) };
    });
  });

  app.post('/auth/mfa/enable', async (req, reply) => {
    const b = parse(z.object({ challengeId: zOpaque.optional(), code: zCode, currentPassword: zSecret.optional() }), req.body);
    // T-157: da «Il mio accesso» (senza sfida) serve la password attuale; con la sfida la password è appena stata verificata
    if (b.challengeId === undefined) {
      const s = req.authSession;
      if (!s) throw unauthenticated();
      if (b.currentPassword === undefined) {
        throw validationError('Per attivare il secondo fattore serve la password attuale', {
          issues: [{ path: 'currentPassword', message: 'obbligatoria per attivare il secondo fattore dalla sessione' }],
        });
      }
      const key = await reauthenticate(req, reply, s.account, b.currentPassword);
      await clearFailures(db, key);
    }
    const r = await db.transaction(async (tx) => {
      const { acc, challenge } = await setupSubject(tx, req, b.challengeId);
      if (mfaEnabled(acc)) throw new AppError(409, 'MFA_ALREADY_ENABLED', 'Il secondo fattore è già attivo');
      const userKey = throttleKey('mfa-user', acc.user_id);
      const ur = await reserveAttempt(tx, userKey, { max: a.maxFailures }, a);
      if (!ur.allowed) return { kind: 'locked' as const, seconds: ur.retryAfter, acc };
      const n = challenge ? await reserveChallenge(tx, challenge.id) : 0;
      if (n === null) return { kind: 'locked' as const, seconds: challenge!.remaining, acc };
      const pending = rows(
        await tx.execute(sql`select mfa_pending_enc, (mfa_pending_at > now() - interval '30 minutes') as fresh from auth_accounts where user_id = ${acc.user_id}`),
      )[0];
      // (l'eccezione annulla la transazione, prenotazioni comprese: nessun tentativo consumato)
      if (!pending?.mfa_pending_enc || !pending.fresh) throw new AppError(409, 'MFA_SETUP_MISSING', 'Prima genera la chiave del secondo fattore');
      const secret = svc.decryptMfa(acc, pending.mfa_pending_enc);
      const step = matchTotp(secret, b.code.replace(/[\s-]/g, ''), null);
      if (step === null) {
        if (ur.last) return { kind: 'locked' as const, seconds: await lockNow(tx, userKey, a), acc };
        if (challenge && n >= a.maxFailures) return { kind: 'locked' as const, seconds: challenge.remaining, acc };
        return { kind: 'invalid' as const, acc };
      }
      await tx.execute(sql`
        update auth_accounts set mfa_secret_enc = mfa_pending_enc, mfa_pending_enc = null, mfa_pending_at = null,
          mfa_enabled_at = now(), mfa_last_step = ${step}, updated_at = now()
        where user_id = ${acc.user_id}`);
      const recoveryCodes = await svc.replaceRecoveryCodes(tx, acc);
      await clearFailures(tx, userKey);
      if (challenge && !(await svc.consumeChallenge(tx, challenge.id))) throw challengeExpired();
      // T-157: cambio dei fattori → si chiudono TUTTE le sessioni dell'utente (la corrente è sostituita da una nuova);
      // T-167: e i dispositivi riconosciuti (questo browser riceve un cookie nuovo)
      const closed = await svc.revokeAllSessions(tx, acc.user_id, 'mfa_enabled');
      const after = await revokeDevices(tx, acc.user_id);
      const s = await svc.createSession(tx, after, undefined, true); // codice dell'app appena provato
      const otherClosed = Math.max(0, closed - (challenge ? 0 : 1));
      await audit(tx, acc, svc.principalOf(acc), 'auth.mfa_enabled', `Secondo fattore (app di autenticazione) attivato per ${accountLabel(acc)}; altre sessioni chiuse: ${otherClosed}`, {
        sessionsClosed: otherClosed,
        reauthenticated: !challenge,
      });
      if (challenge) {
        await audit(tx, acc, svc.principalOf(acc), 'auth.login_succeeded', `Accesso con attivazione del secondo fattore di ${accountLabel(acc)}`, { mfa: true, method: 'totp_setup' });
      }
      return { kind: 'ok' as const, token: s.token, recoveryCodes, acc: after };
    });
    if (r.kind === 'locked') {
      secEvent(req, 'auth.mfa_enable_throttled', r.acc);
      throw tooMany(reply, r.seconds);
    }
    if (r.kind === 'invalid') {
      secEvent(req, 'auth.mfa_enable_failed', r.acc);
      throw invalidCode(401);
    }
    secEvent(req, 'auth.mfa_enabled', r.acc);
    setCookies(reply, r.token, r.acc);
    return { recoveryCodes: r.recoveryCodes };
  });

  app.post('/auth/mfa/disable', async (req, reply) => {
    const s = req.authSession;
    if (!s) throw unauthenticated();
    const b = parse(z.object({ password: zSecret, code: zCode }), req.body);
    const acc = s.account;
    if (svc.mfaRequired(acc)) throw new AppError(403, 'MFA_REQUIRED', 'Per il tuo ruolo il secondo fattore è obbligatorio');
    if (!mfaEnabled(acc)) throw new AppError(409, 'MFA_NOT_ENABLED', 'Il secondo fattore non è attivo');
    const key = throttleKey('sensitive-user', s.principal.userId);
    const res = await reserveAttempt(db, key, { max: a.maxFailures }, a);
    if (!res.allowed) throw tooMany(reply, res.retryAfter);
    const fail = async (err: AppError): Promise<never> => {
      secEvent(req, 'auth.reauth_failed', acc);
      if (res.last) throw tooMany(reply, await lockNow(db, key, a));
      throw err;
    };
    if (!(await verifyPassword(b.password, acc.password_hash ?? (await dummyHash(a.argon2)), a.argon2)) || !acc.password_hash) await fail(invalidCurrent());
    const r = await withTenant(db, acc.tenant_id, async (tx) => {
      const fresh = await svc.loadAccount(tx, acc.user_id);
      if (!fresh || !(await svc.verifySecondFactor(tx, fresh, b.code))) return null;
      // (clearMfa aumenta anche l'epoca dei dispositivi: T-167)
      await svc.clearMfa(tx, acc.user_id);
      // T-157: cambio dei fattori → tutte le sessioni chiuse, la corrente sostituita
      const closed = await svc.revokeAllSessions(tx, acc.user_id, 'mfa_disabled');
      const after = (await svc.loadAccount(tx, acc.user_id))!;
      const ns = await svc.createSession(tx, after);
      await audit(tx, fresh, s.principal, 'auth.mfa_disabled', `Secondo fattore disattivato da ${accountLabel(fresh)}; altre sessioni chiuse: ${Math.max(0, closed - 1)}`, {
        sessionsClosed: Math.max(0, closed - 1),
      });
      return { token: ns.token, after };
    });
    if (!r) await fail(invalidCode(400));
    await clearFailures(db, key);
    secEvent(req, 'auth.mfa_disabled', acc);
    setCookies(reply, r!.token, r!.after);
    return reply.status(204).send();
  });

  /* ------------------------------------------------------------ uscita ------------------------------------------------------------ */

  app.post('/auth/logout', async (req, reply) => {
    const s = req.authSession;
    if (s) {
      await withTenant(db, s.principal.tenantId, async (tx) => {
        await svc.revokeSession(tx, s.sessionId, 'logout');
        await audit(tx, s.account, s.principal, 'auth.logout', `Uscita di ${accountLabel(s.account)}`);
      });
    }
    reply.header('Set-Cookie', clearSessionCookie(cfg));
    return reply.status(204).send();
  });

  /* ------------------------------------------------------------ conferma dell'identità (T-165) ------------------------------------------------------------ */

  /**
   * Conferma dell'identità dentro la sessione: password attuale e, se il secondo fattore è attivo, un codice (TOTP o di
   * recupero). Rende «recente» l'autenticazione per `AUTH_REAUTH_WINDOW_SECONDS` (5 minuti): servono le azioni forti
   * dell'amministratore e «esci da tutti i dispositivi». Un accesso appena fatto vale già come conferma.
   * Stesso contatore (prenotazione atomica) e stesso 429 del cambio password. Sessione e token anti-CSRF non cambiano.
   */
  app.post('/auth/reauthenticate', async (req, reply) => {
    const s = req.authSession;
    if (!s) throw unauthenticated();
    const b = parse(z.object({ password: zSecret, code: zCode.optional() }), req.body);
    const acc = s.account;
    const needCode = mfaEnabled(acc);
    if (needCode && b.code === undefined) {
      throw validationError('Serve anche il codice del secondo fattore', { issues: [{ path: 'code', message: 'obbligatorio con il secondo fattore attivo' }] });
    }
    const { key, res } = await reauthenticateRes(req, reply, acc, b.password);
    let method: 'totp' | 'recovery' | null = null;
    if (needCode) {
      method = await withTenant(db, acc.tenant_id, async (tx) => {
        const fresh = await svc.loadAccount(tx, acc.user_id);
        return fresh ? await svc.verifySecondFactor(tx, fresh, b.code!) : null;
      });
      const ok = method !== null;
      if (!ok) {
        // il tentativo prenotato resta contato (password giusta, codice sbagliato): al max-esimo scatta il blocco
        secEvent(req, 'auth.reauth_failed', acc);
        if (res.last) throw tooMany(reply, await lockNow(db, key, a));
        throw invalidCode(400);
      }
    }
    await clearFailures(db, key);
    const at = await withTenant(db, acc.tenant_id, async (tx) => {
      // giro 22 (T-227): come all'accesso, solo il codice dell'app vale come prova del secondo fattore della sessione
      const t = await svc.markReauthenticated(tx, s.sessionId, method === 'totp');
      await audit(tx, acc, s.principal, 'auth.reauthenticated', `Identità confermata da ${accountLabel(acc)} per un'azione protetta`, { mfa: needCode, method });
      return t;
    });
    secEvent(req, 'auth.reauthenticated', acc);
    return { recentAuthUntil: svc.recentAuthUntil({ authenticatedAt: at }).toISOString() };
  });

  /**
   * «Esci da tutti i dispositivi» (T-167): chiude le altre sessioni e revoca i cookie di dispositivo riconosciuto di
   * ogni browser (epoca nuova); questo browser riceve una sessione e un cookie di dispositivo nuovi. Richiede
   * un'autenticazione recente (accesso o conferma degli ultimi minuti), altrimenti 403 REAUTH_REQUIRED.
   * T-170: nessuna credenziale è verificata qui, quindi la sessione nuova EREDITA l'istante dell'ultima autenticazione
   * (`recentAuthUntil` invariato) e la scadenza assoluta della sessione corrente: la catena di «esci da tutti i
   * dispositivi» non rinnova la finestra delle azioni forti né il limite delle 8 ore.
   */
  app.post('/auth/logout-everywhere', async (req, reply) => {
    const s = req.authSession;
    if (!s) throw unauthenticated();
    if (!svc.isRecentlyAuthenticated(s)) throw reauthRequired();
    const out = await withTenant(db, s.principal.tenantId, async (tx) => {
      const closed = await svc.revokeAllSessions(tx, s.principal.userId, 'logout_everywhere');
      const fresh = await revokeDevices(tx, s.principal.userId);
      const n = await svc.createSession(tx, fresh, s);
      await audit(tx, fresh, s.principal, 'auth.logout_everywhere', `Uscita da tutti i dispositivi di ${accountLabel(fresh)}; altre sessioni chiuse: ${Math.max(0, closed - 1)}`, {
        sessionsClosed: Math.max(0, closed - 1),
      });
      return { token: n.token, expiresAt: n.expiresAt, fresh, closed: Math.max(0, closed - 1) };
    });
    secEvent(req, 'auth.logout_everywhere', s.account);
    setCookies(reply, out.token, out.fresh, out.expiresAt);
    return { sessionsClosed: out.closed };
  });

  /* ------------------------------------------------------------ password ------------------------------------------------------------ */

  /** Limite di frequenza (ogni richiesta conta): prenotazione atomica; alla max-esima scatta il blocco per le successive. */
  async function rateHit(reply: FastifyReply, key: string, max: number) {
    const res = await reserveAttempt(db, key, { max }, a);
    if (!res.allowed) throw tooMany(reply, res.retryAfter);
    if (res.last) await lockNow(db, key, a);
  }

  app.post('/auth/password/forgot', async (req, reply) => {
    const b = parse(z.object({ email: zEmail.regex(/^[^\s@]+@[^\s@]+$/, 'indirizzo e-mail non valido') }), req.body);
    const email = normalizeEmail(b.email);
    try {
      await rateHit(reply, throttleKey('forgot-email', email), a.forgotMaxPerWindow);
      await rateHit(reply, throttleKey('forgot-ip', req.ip), a.forgotMaxPerWindow * 4);
    } catch (e) {
      sec.later(req, { kind: 'auth.password_forgot_throttled', subject: email });
      throw e;
    }
    // Senza invio delle e-mail: nessun collegamento generato qui (non arriverebbe a nessuno e non va nei log). La
    // richiesta è registrata; l'amministratore genera il collegamento con POST /users/:id/invite.
    // Giro 34: con la posta attiva per l'organizzazione e il governo rigoroso SPENTO, la persona riceve direttamente un
    // collegamento di reimpostazione (monouso, durata breve). Tutto DOPO la risposta: risposta e tempi identici per
    // indirizzi esistenti e sconosciuti; restano i limiti per indirizzo e per IP qui sopra.
    later(req, async () => {
      const acc = await svc.findAccountByEmail(email);
      if (!acc || !svc.isUsable(acc)) return;
      await withTenant(db, acc.tenant_id, async (tx) => {
        await tx.execute(sql`update auth_accounts set reset_requested_at = now(), updated_at = now() where user_id = ${acc.user_id}`);
        const self = await selfServiceReset(tx, acc);
        if (self) {
          await audit(tx, acc, null, 'auth.reset_link_self_service', `Richiesta di reimpostazione della password per ${accountLabel(acc)}: collegamento spedito per e-mail alla persona (valido fino al ${self.expiresAt.toISOString()}, una volta sola)`, { purpose: 'reset', expiresAt: self.expiresAt.toISOString(), deliveredTo: 'email', via: self.via });
          return;
        }
        await audit(tx, acc, null, 'auth.password_reset_requested', `Richiesta di reimpostazione della password per ${accountLabel(acc)}: l’amministratore può generare il collegamento`);
        // invio delle e-mail acceso: conferma alla persona (senza collegamento), dopo la risposta come il resto
        await enqueueForgotAck(tx, acc.tenant_id, acc.user_id);
      });
    });
    return reply.status(204).send();
  });

  /**
   * Giro 34 — «password dimenticata» in autonomia. Solo se: modalità predefinita (governo rigoroso spento) e posta attiva
   * per i collegamenti (`accessLinkRoute`); la persona ha già una password (gli inviti li genera chi amministra); nessuna
   * consegna in sospeso o a conoscenza divisa da non annullare; al più un collegamento in autonomia ogni 15 minuti per
   * persona (chi scrive l'indirizzo di un altro non può annullargli di continuo i collegamenti). Il collegamento vale una
   * volta sola, al più 30 minuti (o meno, se AUTH_RESET_TTL_MINUTES è più breve); il secondo fattore resta richiesto.
   * Altrimenti null: resta la sola conferma senza collegamento.
   */
  async function selfServiceReset(tx: Tx, acc: AccountRow): Promise<{ expiresAt: Date; via: 'server' | 'organization' } | null> {
    if (!acc.password_hash) return null;
    if (!(await accessLinkRoute(tx, acc.tenant_id))) return null;
    const [st] = rows<{ strict: boolean; pending: boolean; split: boolean; recent: boolean }>(
      await tx.execute(sql`
        select coalesce((select strict_access_governance from tenants where id = a.tenant_id), true) as strict,
               a.credentials_handover_at is not null as pending,
               exists (select 1 from auth_tokens t where t.user_id = a.user_id and t.used_at is null and t.revoked_at is null and t.expires_at > now() and (t.delivery = 'handover' or t.code_via is not null)) as split,
               exists (select 1 from auth_tokens t where t.user_id = a.user_id and t.purpose = 'reset' and t.created_by is null and t.created_at > now() - interval '15 minutes') as recent
        from auth_accounts a where a.user_id = ${acc.user_id}`),
    );
    // modalità rigorosa (anche con la posta del server): resta la sola conferma, come prima
    if (!st || st.strict || st.pending || st.split || st.recent) return null;
    const t = await svc.issueToken(tx, acc, 'reset', null, { ttlSeconds: 30 * 60 });
    const d = await deliverAccessLink(tx, { tenantId: acc.tenant_id, userId: acc.user_id, token: t.token, link: t.link, purpose: 'reset', expiresAt: t.expiresAt, selfService: true });
    if (!d.via) throw new Error('collegamento in autonomia senza posta'); // non succede: accessLinkRoute controllato sopra
    return { expiresAt: t.expiresAt, via: d.via };
  }

  /**
   * Collegamento dal token con il limite per indirizzo sui soli token sconosciuti (prenotazione atomica, T-155). Un
   * collegamento valido (256 bit casuali) non è mai negato dal blocco dell'indirizzo (T-154).
   */
  async function openTokenThrottled(req: FastifyRequest, reply: FastifyReply, token: string) {
    const ipKey = throttleKey('token-ip', req.ip);
    const res = await reserveAttempt(db, ipKey, { max: a.ipMaxFailures }, a);
    const t = await db.transaction((tx) => svc.openToken(tx, token));
    if (t.state !== 'missing') {
      if (res.allowed) await releaseAttempt(db, ipKey);
      return t;
    }
    sec.later(req, { kind: 'auth.token_invalid' });
    if (!res.allowed) throw tooMany(reply, res.retryAfter);
    if (res.last) await lockNow(db, ipKey, a);
    return t;
  }

  app.get('/auth/password/token/:token', async (req, reply) => {
    const token = String((req.params as { token?: string }).token ?? '');
    const r = await openTokenThrottled(req, reply, token);
    if (r.state === 'missing') throw tokenMissing();
    if (r.state === 'expired') throw tokenExpired(r.purpose);
    // giro 27 (T-235): il collegamento di consegna chiede anche il codice di attivazione (chi lo tiene, mai il codice)
    let activationCode: { required: true; via: 'proposer' | 'email'; holderName: string | null } | null = null;
    if (r.code) {
      const holder = r.code.holderId ? await withTenant(db, r.acc.tenant_id, async (tx) => rows<{ name: string }>(await tx.execute(sql`select name from users where id = ${r.code!.holderId}`))[0]?.name ?? null) : null;
      activationCode = { required: true, via: r.code.via, holderName: holder };
    }
    return { purpose: r.purpose, email: r.acc.email_normalized, expiresAt: r.expiresAt.toISOString(), activationCode };
  });

  app.post('/auth/password/reset', async (req, reply) => {
    const b = parse(z.object({ token: zOpaque, newPassword: zSecret, activationCode: z.string().trim().max(40).optional() }), req.body);
    const t = await openTokenThrottled(req, reply, b.token);
    if (t.state === 'missing') throw tokenMissing();
    if (t.state === 'expired') throw tokenExpired(t.purpose);
    const acc = t.acc;
    // giro 27 (T-235): consegna a conoscenza divisa — il collegamento da solo non apre l'account
    if (t.code) {
      const where = t.code.via === 'email' ? 'è arrivato per e-mail al tuo indirizzo' : 'te lo dà di persona chi ha proposto la tua nomina (non chi ti ha consegnato il collegamento)';
      if (!b.activationCode) throw new AppError(400, 'ACTIVATION_CODE_REQUIRED', `Per questo collegamento serve anche il codice di attivazione: ${where}. Il collegamento da solo non basta.`, { via: t.code.via });
      const good = !!t.code.hash && safeEqual(activationCodeHash(svc.key, t.id, b.activationCode), t.code.hash);
      if (!good) {
        const MAX = 5;
        const failures = await withTenant(db, acc.tenant_id, async (tx) => {
          const [r] = rows<{ n: number }>(
            await tx.execute(sql`update auth_tokens set code_failures = code_failures + 1, revoked_at = case when code_failures + 1 >= ${MAX} then now() else revoked_at end
              where id = ${t.id} and used_at is null and revoked_at is null returning code_failures as n`),
          );
          if (r && r.n >= MAX) {
            await audit(tx, acc, null, 'auth.activation_code_locked', `Collegamento di consegna per ${accountLabel(acc)} annullato dopo ${MAX} codici di attivazione sbagliati: serve una nuova consegna in due persone`, { failures: r.n });
            const gov = rows<{ id: string }>(await tx.execute(sql`select u.id from users u left join auth_accounts a on a.user_id = u.id where u.tenant_id = ${acc.tenant_id} and u.active and u.id <> ${acc.user_id} and (u.role in ('board', 'caio') or (a.is_admin and a.disabled_at is null))`)).map((x) => x.id);
            if (gov.length) {
              const { enqueueNotification } = await import('../notifications/index.js');
              await enqueueNotification(tx, acc.tenant_id, { userIds: gov, event: 'auth.activation_code_locked', urgent: true, title: `Urgente — collegamento di consegna per ${accountLabel(acc)} annullato dopo ${MAX} codici sbagliati`.slice(0, 300), body: 'Qualcuno aveva il collegamento ma non il codice di attivazione. Se non era la persona stessa, chiedi chi l’aveva. Per entrare la persona ha bisogno di una nuova consegna: «Persone e accessi» › Nuovo collegamento, confermato da una seconda persona.', link: null });
            }
          }
          return r?.n ?? MAX;
        });
        secEvent(req, failures >= MAX ? 'auth.activation_code_locked' : 'auth.activation_code_invalid', acc);
        if (failures >= MAX) throw new AppError(409, 'ACTIVATION_CODE_LOCKED', `Troppi codici di attivazione sbagliati: il collegamento è stato annullato. Serve una nuova consegna (collegamento e codice nuovi) chiesta da chi amministra gli accessi e confermata da una seconda persona.`);
        throw new AppError(400, 'ACTIVATION_CODE_INVALID', `Il codice di attivazione non è giusto: controlla le lettere e i numeri (${where}). Tentativi rimasti: ${MAX - failures}.`, { attemptsLeft: MAX - failures });
      }
    }
    const reasons = passwordReasons(b.newPassword, { email: acc.email_normalized, name: acc.name }, { minLength: a.passwordMinLength, maxLength: a.passwordMaxLength });
    if (!reasons.includes('TOO_LONG') && acc.password_hash && (await verifyPassword(b.newPassword, acc.password_hash, a.argon2))) reasons.unshift('SAME_AS_CURRENT');
    if (reasons.length) throw weak(reasons);
    const hash = await hashPassword(b.newPassword, a.argon2);
    const done = await withTenant(db, acc.tenant_id, async (tx) => {
      const used = rows(
        await tx.execute(sql`
          update auth_tokens set used_at = now() where id = ${t.id} and used_at is null and revoked_at is null and expires_at > now() returning id`),
      );
      if (!used.length) return false;
      // giro 25/26 (T-232, T-233): da quale collegamento viene la password. Aprire un collegamento NON conferma mai
      // l'indirizzo (lo sceglie chi crea la persona); pulite solo la consegna e l'e-mail a un indirizzo già confermato
      const source = t.delivery === 'handover' || t.delivery === 'email_confirmed' ? t.delivery : t.delivery === 'email' || t.delivery === 'email_unconfirmed' ? 'email_unconfirmed' : 'returned';
      await tx.execute(sql`
        update auth_accounts set password_hash = ${hash}, password_changed_at = now(), must_change_password = false,
          reset_requested_at = null, credentials_source = ${source}, credentials_handover_at = null,
          updated_at = now() where user_id = ${acc.user_id}`);
      const { closeHandover } = await import('../domain/credential-handover.js');
      await closeHandover(tx, acc.tenant_id, acc.user_id);
      await svc.revokeTokensAndChallenges(tx, acc.user_id);
      await svc.bumpDeviceEpoch(tx, acc.user_id); // T-167: i dispositivi riconosciuti prima non valgono più
      const closed = await svc.revokeAllSessions(tx, acc.user_id, 'password_reset');
      const invite = t.purpose === 'invite';
      await audit(
        tx,
        acc,
        null,
        invite ? 'auth.invite_accepted' : 'auth.password_reset',
        invite ? `Invito accettato: ${accountLabel(acc)} ha scelto la password` : `Password di ${accountLabel(acc)} reimpostata con il collegamento; sessioni chiuse: ${closed}`,
        { sessionsClosed: closed },
      );
      if (!invite) await notifyCredentialChange(tx, acc.tenant_id, acc.user_id, 'password_reset'); // T-222
      return true;
    });
    if (!done) throw tokenMissing();
    // la password è nuova: il blocco sull'e-mail provocato da altri non deve tenere fuori il titolare
    await clearFailures(db, throttleKey('login-email', acc.email_normalized));
    secEvent(req, t.purpose === 'invite' ? 'auth.invite_accepted' : 'auth.password_reset', acc);
    return reply.status(204).send();
  });

  app.post('/auth/password/change', async (req, reply) => {
    const s = req.authSession;
    if (!s) throw unauthenticated();
    const b = parse(z.object({ currentPassword: zSecret, newPassword: zSecret }), req.body);
    const acc = s.account;
    const key = await reauthenticate(req, reply, acc, b.currentPassword);
    const reasons = passwordReasons(b.newPassword, { email: acc.email_normalized, name: acc.name }, { minLength: a.passwordMinLength, maxLength: a.passwordMaxLength });
    if (!reasons.includes('TOO_LONG') && (await verifyPassword(b.newPassword, acc.password_hash!, a.argon2))) reasons.unshift('SAME_AS_CURRENT');
    if (reasons.length) {
      // password attuale giusta: il tentativo non è un errore di riautenticazione
      await clearFailures(db, key);
      throw weak(reasons);
    }
    const hash = await hashPassword(b.newPassword, a.argon2);
    const fullProof = !mfaEnabled(acc);
    const ns = await withTenant(db, acc.tenant_id, async (tx) => {
      await tx.execute(sql`
        update auth_accounts set password_hash = ${hash}, password_changed_at = now(), must_change_password = false,
          reset_requested_at = null, updated_at = now() where user_id = ${acc.user_id}`);
      await svc.revokeTokensAndChallenges(tx, acc.user_id);
      const closed = await svc.revokeAllSessions(tx, acc.user_id, 'password_changed');
      // T-167: i dispositivi riconosciuti prima del cambio non valgono più; questo browser riceve un cookie nuovo
      const fresh = await revokeDevices(tx, acc.user_id);
      // T-170: con il secondo fattore attivo la sola password non è una prova d'identità completa (reauthenticate
      // chiede anche il codice): la sessione nuova eredita ultima autenticazione e scadenza assoluta della corrente
      const n = await svc.createSession(tx, fresh, fullProof ? undefined : s);
      await audit(tx, fresh, s.principal, 'auth.password_changed', `Password cambiata da ${accountLabel(fresh)}; altre sessioni chiuse: ${Math.max(0, closed - 1)}`, {
        sessionsClosed: Math.max(0, closed - 1),
      });
      await notifyCredentialChange(tx, acc.tenant_id, acc.user_id, 'password_changed'); // T-222: avviso alla persona, sempre
      return { token: n.token, expiresAt: n.expiresAt, fresh };
    });
    await clearFailures(db, key);
    secEvent(req, 'auth.password_changed', acc);
    setCookies(reply, ns.token, ns.fresh, ns.expiresAt);
    return reply.status(204).send();
  });
}
