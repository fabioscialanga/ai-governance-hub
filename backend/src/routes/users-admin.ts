/**
 * Amministrazione degli accessi (contratto auth §6): solo l'amministratore del tenant (`auth_accounts.is_admin`) con una
 * sessione vera; sempre dentro il proprio tenant (filtro esplicito su `users` + RLS su `auth_*`). Utente di un altro
 * tenant → 404 come inesistente. Ogni azione nel registro dell'organizzazione (mai password o token).
 */
import { notifyCredentialChange } from '../notifications/security-notices.js';
import { now } from '../util/clock.js';
import { sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppDeps } from '../app.js';
import { withTenant, type Tx } from '../db/client.js';
import { AppError, forbidden, notFound, unauthenticated } from '../errors.js';
import { pathId } from '../http/validation.js';
import { recordEvent } from '../audit/audit.js';
import { AuthService, normalizeEmail, setLookup, type SessionCtx } from '../auth/service.js';
import type { SecurityEvents } from '../auth/security-events.js';
import { reauthRequired } from './auth.js';
import { deactivationConflicts, governorsOf, recomputeAfterReactivation, recomputeAssignmentsAfterDisable } from '../domain/assignments.js';
import { enqueueNotification } from '../notifications/index.js';
import { deliverAccessLink, emailEnabled, enqueueActivationCode } from '../email/outbox.js';
import { activationCodeHash, newActivationCode, sha256hex } from '../auth/crypto.js';
import { z } from 'zod';
import { parse, zRationale } from '../http/validation.js';
import { changeRole, ROLES, ROLE_TEXT } from '../domain/role-change.js';
import { adminOriginWarning } from '../domain/admin-warning.js';
import { credentialOrigins, handOverCredentials, openHandoverTask } from '../domain/credential-handover.js';
import { linkedByOrigin, loadOriginEdges } from '../domain/origins.js';
import {
  assertInviteRate, closeProposal, confirmProposal, governanceGroup, handoverState, isGovernanceRole, lastOfRoleWarning, loadProposal, needsTwoPeople, propose, proposalView, recentRoleNote,
  lapseProposalsOf, recordOrigin, roleConfirmRequiresMfa, ROLE_PROPOSAL_EXPIRY_DAYS, applyChange, assertAdminChange,
} from '../domain/role-governance.js';
import { accessGovernanceState, closeStrictOff, confirmStrictOff, DIRECT_TEXT, enableStrictAccess, housekeepOffProposals, isStrictAccess, proposeStrictOff } from '../domain/strict-access.js';
import type { Role } from '../domain/role-change.js';
import { NOT_READY_TEXT } from '../domain/account-ready.js';

/** Giro 28 (T-238): tetto alle richieste di disattivazione di chi governa o amministra. */
export const DISABLE_REQUEST_WINDOW_HOURS = 24;
export const DISABLE_REQUESTS_PER_TARGET = 5;
export const DISABLE_REQUESTS_PER_PROPOSER = 10;

/** giro 18 (voce 1): invito di una persona nuova. */
const createUserBody = z
  .object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().toLowerCase().email().max(254),
    role: z.enum(ROLES),
    jobTitle: z.string().trim().max(120).nullable().optional(),
  })
  .strict();
const roleBody = z.object({ role: z.enum(ROLES), rationale: zRationale, acknowledgeUncovered: z.boolean().optional() }).strict();
/** giro 19 (T-210): flag di amministratore degli accessi, sempre in due persone. */
const adminBody = z.object({ admin: z.boolean(), rationale: zRationale }).strict();
const decisionBody = z.object({ rationale: z.string().trim().max(2000).optional() }).strict();
const disableBody = z.object({ rationale: z.string().trim().max(2000).optional(), acknowledgeUncovered: z.boolean().optional() }).passthrough();
/** Stessa risposta per un indirizzo già usato in questa organizzazione o in un'altra: non si rivela dove. */
const emailNotAvailable = () =>
  new AppError(409, 'EMAIL_NOT_AVAILABLE', 'Questo indirizzo e-mail non si può usare per un nuovo accesso: usa un altro indirizzo, oppure cerca la persona nell’elenco se fa già parte dell’organizzazione');

const rows = <T = any>(r: unknown) => (r as { rows: T[] }).rows;

/** giro 25 (T-232): esito dell'azzeramento con l'attesa senza seconda persona (nessun collegamento consegnato). */
const handoverView = (h: { reset: boolean; taskId: string | null; sessionsClosed: number; origins: { text: string }[] } | null | undefined) =>
  h?.reset ? { reset: true, deliveredTo: 'none' as const, link: null, taskId: h.taskId, sessionsClosed: h.sessionsClosed, heldBy: h.origins.map((o) => o.text) } : null;

export async function usersAdminRoutes(app: FastifyInstance, deps: AppDeps, svc: AuthService, security?: SecurityEvents) {
  const { db } = deps;

  function requireAdmin(req: FastifyRequest): SessionCtx {
    const s = req.authSession;
    if (!s) {
      if (req.principal) throw forbidden('La gestione degli accessi richiede un accesso con e-mail e password');
      throw unauthenticated();
    }
    if (!s.account.is_admin) throw forbidden('Solo l’amministratore degli accessi gestisce gli utenti');
    return s;
  }

  /**
   * T-165: le azioni forti sugli altri utenti (collegamento di invito/reimpostazione, disattivazione e riattivazione,
   * azzeramento del secondo fattore) richiedono un'autenticazione RECENTE: accesso completo o conferma con
   * POST /auth/reauthenticate negli ultimi AUTH_REAUTH_WINDOW_SECONDS (5 minuti). Con una sessione rubata o lasciata
   * aperta non si prende il controllo degli altri account senza conoscere la password (e il codice) dell'amministratore.
   */
  function requireRecentAuth(s: SessionCtx) {
    if (!svc.isRecentlyAuthenticated(s)) throw reauthRequired();
  }

  /** Utente del tenant dell'amministratore (altrimenti 404) e il suo account, se esiste. */
  async function target(tx: Tx, s: SessionCtx, rawId: unknown) {
    const id = pathId(rawId, 'Utente');
    const u = rows(
      await tx.execute(sql`select id, tenant_id, name, email, role::text as role, active from users where id = ${id} and tenant_id = ${s.principal.tenantId}`),
    )[0];
    if (!u) throw notFound('Utente');
    const acc = await svc.loadAccount(tx, id);
    return { u, acc };
  }

  /** Crea l'account (senza password) se manca. L'e-mail di accesso è unica in tutta l'istanza. */
  async function ensureAccount(tx: Tx, u: { id: string; tenant_id: string; email: string }) {
    const email = normalizeEmail(u.email);
    await setLookup(tx, email);
    const clash = rows(await tx.execute(sql`select user_id from auth_accounts where email_normalized = ${email} and user_id <> ${u.id}`))[0];
    await setLookup(tx, '');
    if (clash) throw new AppError(409, 'EMAIL_IN_USE', 'Questo indirizzo e-mail è già usato da un altro account di accesso');
    await tx.execute(sql`
      insert into auth_accounts (user_id, tenant_id, email_normalized) values (${u.id}, ${u.tenant_id}, ${email})
      on conflict (user_id) do nothing`);
    return (await svc.loadAccount(tx, u.id))!;
  }

  const emailConfirmed = async (tx: Tx, userId: string) =>
    !!rows<{ c: Date | null }>(await tx.execute(sql`select email_confirmed_at as c from auth_accounts where user_id = ${userId}`))[0]?.c;

  const audit = (tx: Tx, s: SessionCtx, userId: string, action: string, summary: string, after?: Record<string, unknown>) =>
    recordEvent(tx, s.principal, s.principal.tenantId, { action, entityType: 'user', entityId: userId, summary, after: after ?? null });

  /**
   * Giro 27 (T-235): CONSEGNA A CONOSCENZA DIVISA. Il collegamento nuovo va a chi conferma; il codice di attivazione,
   * senza il quale il collegamento non apre nulla, lo tiene chi ha proposto (lo legge una volta con
   * POST /role-proposals/:id/activation-code) oppure parte per e-mail all'indirizzo confermato dalla persona. Se il
   * codice non ha a chi andare (chi ha proposto non è più attivo, aspetta lui stesso o coincide con chi conferma) non si
   * consegna nulla: attività «Consegnare le credenziali» e nuova richiesta in due persone.
   */
  type HandoverOut = {
    reset: boolean; deliveredTo: 'confirmer' | 'none'; link: string | null; expiresAt: string | null; sessionsClosed: number; heldBy: string[];
    activationCode: { required: true; via: 'proposer' | 'email'; holderName: string | null; how: string } | null; taskId?: string | null; why?: string;
  };
  async function issueHandover(tx: Tx, s: SessionCtx, userId: string, proposal: { id: string; proposedBy: string; what: string }, h: { sessionsClosed: number; heldBy: string[]; reset?: boolean }): Promise<HandoverOut> {
    // giro 28 (T-236): stessa consegna per OGNI strada che dà le credenziali di chi governa o amministra (nomina con
    // azzeramento, creazione con ruolo di governo, nuovo collegamento); `reset` dice solo se c'è stato un azzeramento
    const reset = h.reset ?? true;
    const { u } = await target(tx, s, userId);
    const acc = (await svc.loadAccount(tx, u.id))!;
    const [ec] = rows<{ email_confirmed_at: Date | null }>(await tx.execute(sql`select email_confirmed_at from auth_accounts where user_id = ${u.id}`));
    const byEmail = !!ec?.email_confirmed_at && emailEnabled();
    const [pr] = rows<{ name: string; ok: boolean }>(
      await tx.execute(sql`select u.name, (u.active and a.disabled_at is null and a.credentials_handover_at is null and a.password_hash is not null) as ok from users u left join auth_accounts a on a.user_id = u.id where u.tenant_id = ${s.principal.tenantId} and u.id = ${proposal.proposedBy}`),
    );
    const proposerOk = !!pr?.ok && proposal.proposedBy !== s.principal.userId && proposal.proposedBy !== u.id;
    if (!byEmail && !proposerOk) {
      const why = `il codice di attivazione non ha a chi andare (${pr?.name ?? 'chi ha proposto'} non è più attivo o aspetta lui stesso un collegamento)`;
      const taskId = await openHandoverTask(tx, s.principal.tenantId, { id: u.id, name: u.name }, { proposerId: proposal.proposedBy, what: proposal.what, who: h.heldBy.join('; ') || 'altre persone', why });
      await audit(tx, s, u.id, 'auth.handover_not_delivered', `Collegamento nuovo per ${u.name} NON consegnato: ${why}. Attività «Consegnare le credenziali» ai ruoli di governo`, { proposalId: proposal.id, taskId });
      return { reset, deliveredTo: 'none', link: null, expiresAt: null, sessionsClosed: h.sessionsClosed, heldBy: h.heldBy, activationCode: null, taskId, why };
    }
    const t = await svc.issueToken(tx, acc, acc.password_hash ? 'reset' : 'invite', s.principal.userId);
    const [tok] = rows<{ id: string }>(await tx.execute(sql`select id from auth_tokens where token_hash = ${sha256hex(t.token)}`));
    await tx.execute(sql`update auth_tokens set delivery = 'handover', proposal_id = ${proposal.id}, code_via = ${byEmail ? 'email' : 'proposer'}, code_holder_id = ${byEmail ? null : proposal.proposedBy} where id = ${tok.id}`);
    // le due metà sono origini per le decisioni (12 mesi). Dopo un AZZERAMENTO (nomina) la metà di chi conferma non conta
    // per chi conferma le nomine (rif. `handover:`, giro 26 T-234 b); per creazione e nuovo collegamento conta anche lì,
    // come prima del giro 28 (rif. = proposta): chi ha consegnato il collegamento non conferma ciò che riguarda la persona
    await recordOrigin(tx, u.id, s.principal.userId, 'link_delivered', reset ? `handover:${proposal.id}` : proposal.id);
    if (byEmail) {
      const code = newActivationCode();
      await tx.execute(sql`update auth_tokens set code_hash = ${activationCodeHash(svc.key, tok.id, code)}, code_shown_at = now() where id = ${tok.id}`);
      await enqueueActivationCode(tx, { tenantId: s.principal.tenantId, userId: u.id, code, tokenId: tok.id, expiresAt: t.expiresAt });
    } else {
      await recordOrigin(tx, u.id, proposal.proposedBy, 'link_delivered', `handover:${proposal.id}:code`);
      await enqueueNotification(tx, s.principal.tenantId, {
        userIds: [proposal.proposedBy], event: 'auth.activation_code_ready', urgent: true,
        title: `Credenziali di ${u.name}: leggi il codice di attivazione`.slice(0, 300),
        body: `${s.principal.name ?? 'Chi ha confermato'} ha ricevuto il collegamento nuovo per ${u.name}. Senza il tuo codice di attivazione il collegamento non apre nulla: leggilo una sola volta da «Persone e accessi» › proposte (Leggi il codice) e dallo di persona a ${u.name}, non a chi ha il collegamento. Vale fino al ${t.expiresAt.toISOString().slice(0, 16).replace('T', ' ')}.`.slice(0, 2000),
        link: null,
      });
    }
    const how = byEmail
      ? `Il codice di attivazione è partito per e-mail all’indirizzo confermato da ${u.name}: consegna il collegamento di persona a ${u.name}; servono entrambi.`
      : `Il codice di attivazione lo legge ${pr!.name}, che lo dà di persona a ${u.name}: consegna il collegamento di persona a ${u.name}; servono entrambi, nessuno dei due da solo apre l’accesso.`;
    await audit(tx, s, u.id, reset ? 'auth.handover_link_shown_to_confirmer' : 'auth.invite_shown_to_confirmer',
      `Collegamento nuovo per ${u.name} (${proposal.what}${reset ? ', credenziali azzerate' : ''}): mostrato a chi ha confermato, che lo consegna di persona (valido fino al ${t.expiresAt.toISOString()}); codice di attivazione ${byEmail ? 'spedito per e-mail all’indirizzo confermato dalla persona' : `a ${pr!.name}, che ha proposto`}: servono entrambi`,
      { proposalId: proposal.id, deliveredTo: 'confirmer', codeVia: byEmail ? 'email' : 'proposer', expiresAt: t.expiresAt.toISOString() });
    return {
      reset, deliveredTo: 'confirmer', link: t.link, expiresAt: t.expiresAt.toISOString(), sessionsClosed: h.sessionsClosed, heldBy: h.heldBy,
      activationCode: { required: true, via: byEmail ? 'email' : 'proposer', holderName: byEmail ? null : pr!.name, how },
    };
  }

  app.get('/users', async (req) => {
    const s = requireAdmin(req);
    return withTenant(db, s.principal.tenantId, async (tx) => {
      const list = rows(
        await tx.execute(sql`
          select u.id, u.name, u.email, u.role::text as role, u.active, a.email_normalized, a.password_hash is not null as has_password,
                 a.is_admin, a.disabled_at, a.mfa_enabled_at, a.mfa_secret_enc is not null as has_secret, a.last_login_at,
                 a.reset_requested_at, a.email_confirmed_at, a.credentials_handover_at,
                 (select row_to_json(x) from (select p.id, p.kind, p.to_role as "toRole", p.admin_to as "adminTo", p.proposed_at as "proposedAt", pu.name as "proposedByName"
                    from role_proposals p join users pu on pu.id = p.proposed_by where p.tenant_id = u.tenant_id and p.target_user_id = u.id and p.status = 'pending' limit 1) x) as pending,
                 (select row_to_json(y) from (select r.appointed_at as "since", r.waiting_until as "waitingUntil" from role_appointments r
                    where r.tenant_id = u.tenant_id and r.user_id = u.id order by r.appointed_at desc limit 1) y) as appointment
          from users u left join auth_accounts a on a.user_id = u.id
          where u.tenant_id = ${s.principal.tenantId}
          order by u.name`),
      );
      // giro 25 (T-232): per chi governa o amministra, chi altro ha avuto in mano le credenziali (avviso nel registro)
      const held = new Map<string, string[]>();
      // giro 29: con il governo rigoroso spento le origini non limitano nessuno: nessun avviso sulle origini
      const strict = await isStrictAccess(tx, s.principal.tenantId);
      for (const r of list) if (isGovernanceRole(r.role) || r.is_admin) held.set(r.id, (await credentialOrigins(tx, s.principal.tenantId, r.id)).map((o) => o.originName));
      return list.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email_normalized ?? normalizeEmail(r.email),
        roles: r.is_admin ? [r.role, 'admin'] : [r.role],
        // giro 19 (T-210): `pending_confirmation` = persona nuova con un ruolo di governo in attesa della seconda persona
        status: r.pending?.kind === 'create' && !r.active ? 'pending_confirmation' : r.disabled_at || !r.active ? 'disabled' : r.has_password ? 'active' : 'invited',
        governance: isGovernanceRole(r.role) || !!r.is_admin,
        // giro 24 (T-230): amministratore degli accessi con anche un ruolo: chi crea o nomina non decide con loro per 12 mesi
        originWarning: strict ? adminOriginWarning(r.role, !!r.is_admin) : null,
        // giro 24 (T-231): la persona ha confermato che l'indirizzo è il suo (finché no, i collegamenti per e-mail fanno origine)
        emailConfirmed: !!r.email_confirmed_at,
        // giro 25 (T-232): credenziali azzerate per un nuovo potere, in attesa del collegamento nuovo
        credentialsHandoverPending: !!r.credentials_handover_at,
        credentialsHeldBy: held.get(r.id)?.length ? [...new Set(held.get(r.id))] : null,
        // giro 19 (regola 5): avviso prima di disattivare o cambiare ruolo all'ultimo membro del vertice o all'ultimo auditor
        lastOfRole: r.active && (r.role === 'board' || r.role === 'auditor') && list.filter((x) => x.active && x.role === r.role).length === 1 ? { role: r.role } : null,
        pendingProposal: r.pending ? { id: r.pending.id, kind: r.pending.kind, toRole: r.pending.toRole, adminTo: r.pending.adminTo, proposedAt: new Date(r.pending.proposedAt).toISOString(), proposedByName: r.pending.proposedByName } : null,
        roleSince: r.appointment?.since ? new Date(r.appointment.since).toISOString() : null,
        waitingUntil: r.appointment?.waitingUntil && new Date(r.appointment.waitingUntil).getTime() > now().getTime() ? new Date(r.appointment.waitingUntil).toISOString() : null,
        mfaEnabled: !!r.mfa_enabled_at && !!r.has_secret,
        lastLoginAt: r.last_login_at ? new Date(r.last_login_at).toISOString() : null,
        // auth-0.1.2: «password dimenticata» chiesta e non ancora reimpostata (si azzera a reimpostazione o cambio)
        resetRequestedAt: r.reset_requested_at ? new Date(r.reset_requested_at).toISOString() : null,
      }));
    });
  });

  /**
   * giro 18 (voce 1) e giro 19 (T-210): invita una persona NUOVA. Solo l'amministratore, con autenticazione recente,
   * entro il tetto degli inviti (per amministratore e per tenant). Un indirizzo già usato — qui o altrove — riceve
   * sempre 409 EMAIL_NOT_AVAILABLE. Con un ruolo ORDINARIO: persona attiva e collegamento d'invito a chi invita (come
   * prima). Con un ruolo di GOVERNO o di controllo (CAIO, vertice, Compliance, auditor): la persona nasce in attesa
   * (`pending_confirmation`, non attiva, nessun collegamento) e serve la conferma di una seconda persona
   * (POST /role-proposals/:id/confirm): il collegamento lo vede solo chi conferma. Senza una seconda persona ammessa la
   * nomina vale subito con il periodo di attesa e il collegamento va a chi propone (unica persona con un accesso).
   */
  app.post('/users', async (req, reply) => {
    const s = requireAdmin(req);
    requireRecentAuth(s);
    const b = parse(createUserBody, req.body);
    const out = await withTenant(db, s.principal.tenantId, async (tx) => {
      // giro 29: la creazione con ruolo di governo passa dalla proposta solo con il governo rigoroso degli accessi acceso
      const strict = await isStrictAccess(tx, s.principal.tenantId);
      const gov = isGovernanceRole(b.role) && strict;
      const ow = strict ? adminOriginWarning(s.principal.role, true) : null;
      const email = normalizeEmail(b.email);
      const local = rows(await tx.execute(sql`select 1 from users where tenant_id = ${s.principal.tenantId} and lower(email) = ${email} limit 1`))[0];
      await setLookup(tx, email);
      const anywhere = rows(await tx.execute(sql`select 1 from auth_accounts where email_normalized = ${email} limit 1`))[0];
      await setLookup(tx, '');
      if (local || anywhere) throw emailNotAvailable();
      await assertInviteRate(tx, s.principal.tenantId, s.principal.userId);
      // giro 38: con il governo rigoroso spento la persona con un ruolo di governo nasce subito con il ruolo, e nella stessa
      // operazione la piattaforma registra la nomina (`applyChange` qui sotto): il cambio che registra il database è
      // dichiarato dal punto unico, con chi lo fa, e la nomina lo racconta (prima compariva «da guardare»)
      const directGov = isGovernanceRole(b.role) && !strict;
      if (directGov) await tx.execute(sql`select set_config('agh.prev_user_id', coalesce(current_setting('app.user_id', true), ''), true), set_config('app.role_change', 'on', true), set_config('app.user_id', ${s.principal.userId}, true)`);
      const [u] = rows(
        await tx.execute(sql`insert into users (tenant_id, name, email, role, job_title, active) values (${s.principal.tenantId}, ${b.name}, ${email}, ${b.role}::user_role, ${b.jobTitle ?? null}, ${!gov})
          returning id, tenant_id, name, email, role::text as role, active`),
      );
      if (directGov) await tx.execute(sql`select set_config('app.role_change', '', true), set_config('app.user_id', current_setting('agh.prev_user_id', true), true)`);
      const acc = await ensureAccount(tx, u);
      // giro 24 (T-231): chi ha scelto l'indirizzo (finché la persona non lo conferma, i collegamenti per e-mail tornano a lui)
      await tx.execute(sql`update auth_accounts set email_chosen_by = ${s.principal.userId} where user_id = ${u.id} and email_chosen_by is null`);
      await audit(tx, s, u.id, 'user.created', `Persona aggiunta: ${u.name} (${ROLE_TEXT[b.role]})${gov ? ', in attesa della conferma di una seconda persona' : isGovernanceRole(b.role) ? `, con il ruolo di governo ${DIRECT_TEXT}, invitata ad accedere` : ', invitata ad accedere'}`, { role: b.role, jobTitle: b.jobTitle ?? null, governance: isGovernanceRole(b.role), strictAccess: strict });
      const view = { id: u.id, name: u.name, email, roles: [b.role], jobTitle: b.jobTitle ?? null, status: 'invited', mfaEnabled: false, lastLoginAt: null, resetRequestedAt: null };
      // giro 20 (T-215): chi crea una persona, di qualunque ruolo, ne è origine
      await recordOrigin(tx, u.id, s.principal.userId, 'create');
      if (gov) {
        const r = await propose(tx, s.principal, { kind: 'create', target: { id: u.id, name: u.name, role: b.role, active: false }, toRole: b.role, rationale: null });
        if (r.status === 'pending') {
          return { originWarning: ow, user: { ...view, status: 'pending_confirmation' }, proposal: r.proposal, link: null, expiresAt: null, purpose: 'invite', deliveredTo: 'confirmer', mfaRequired: true, tenantId: u.tenant_id as string };
        }
        // nessuna seconda persona da 90 giorni: il ruolo vale con il periodo di attesa, ma il collegamento NON torna a
        // chi propone (T-218): richiesta sulle credenziali con attesa, avviso al gruppo di governo
        const inv = await propose(tx, s.principal, { kind: 'invite', target: { id: u.id, name: u.name, role: b.role, active: true }, rationale: null });
        return { originWarning: ow, user: view, proposal: inv.status === 'pending' ? inv.proposal : null, link: null, expiresAt: null, purpose: 'invite', deliveredTo: 'confirmer', waitingUntil: r.waitingUntil, noSecondPerson: true, mfaRequired: true, tenantId: u.tenant_id as string };
      }
      const t = await svc.issueToken(tx, acc, 'invite', s.principal.userId);
      // invio delle e-mail acceso: il collegamento va alla sola persona interessata, a chi invita non si mostra
      const d = await deliverAccessLink(tx, { tenantId: u.tenant_id, userId: u.id, token: t.token, link: t.link, purpose: 'invite', expiresAt: t.expiresAt });
      // giro 22 (T-228): il collegamento fa origine solo se torna a chi agisce (la creazione con il ruolo lo è già)
      if (!d.deliveredTo) await recordOrigin(tx, u.id, s.principal.userId, 'invite');
      await audit(tx, s, u.id, 'auth.invite_issued', `Invito di accesso generato per ${u.name}${d.deliveredTo ? ' e spedito per e-mail alla persona' : ''} (valido fino al ${t.expiresAt.toISOString()})`, { purpose: 'invite', expiresAt: t.expiresAt.toISOString(), ...(d.deliveredTo ? { deliveredTo: d.deliveredTo } : {}) });
      // giro 29: ruolo di governo con il governo rigoroso spento → nomina registrata con effetto immediato e avviso al gruppo
      if (isGovernanceRole(b.role)) {
        await applyChange(tx, s.principal, { kind: 'create', target: { id: u.id, name: u.name, role: b.role, active: true }, from: null, to: b.role, adminTo: null, rationale: null, proposalId: null, appointedBy: [s.principal.userId], via: 'direct' });
      }
      const loaded = (await svc.loadAccount(tx, u.id))!;
      return { originWarning: ow, user: view, proposal: null, link: d.link, expiresAt: t.expiresAt.toISOString(), purpose: 'invite', deliveredTo: d.deliveredTo ?? 'inviter', mfaRequired: svc.mfaRequired(loaded), tenantId: u.tenant_id as string };
    });
    security?.later(req, { kind: out.proposal ? 'auth.role_proposed' : 'auth.user_invited', tenantId: out.tenantId, userId: s.principal.userId });
    reply.status(201);
    const { tenantId: _t, ...body } = out;
    return body;
  });

  /**
   * giro 18 (voce 1): cambia il ruolo di una persona (punto unico `domain/role-change.ts`). Solo l'amministratore, con
   * autenticazione recente, mai sul proprio account; l'ultimo CAIO non si toglie. Decisioni e attività in sospeso come
   * alla disattivazione; squadre delle verifiche lasciate da chi non è più auditor; sessioni della persona chiuse (al
   * rientro vale il nuovo ruolo, con il secondo fattore se il ruolo lo richiede).
   */
  app.post('/users/:id/role', async (req, reply) => {
    const s = requireAdmin(req);
    const b = parse(roleBody, req.body);
    const out = await withTenant(db, s.principal.tenantId, async (tx) => {
      const { u } = await target(tx, s, (req.params as { id: string }).id);
      if (u.id === s.principal.userId) throw new AppError(409, 'CANNOT_CHANGE_OWN_ROLE', 'Non puoi cambiare il tuo ruolo: chiedi a un altro amministratore');
      requireRecentAuth(s);
      const strict = await isStrictAccess(tx, s.principal.tenantId);
      // giro 29: governo rigoroso spento → nomina o revoca con effetto immediato (restano i controlli dell'ultimo del ruolo)
      if (!strict && needsTwoPeople('role', u.role, b.role)) {
        const target_ = { id: u.id, name: u.name, role: u.role, active: u.active };
        if (b.role !== u.role) await lastOfRoleWarning(tx, s.principal.tenantId, target_, true, b.acknowledgeUncovered);
        const res = await applyChange(tx, s.principal, { kind: 'role', target: target_, from: u.role, to: b.role as Role, adminTo: null, rationale: b.rationale, proposalId: null, appointedBy: [s.principal.userId], via: 'direct', uncoveredAck: b.acknowledgeUncovered });
        const closed = await svc.revokeAllSessions(tx, u.id, 'role_changed');
        const acc = await svc.loadAccount(tx, u.id);
        return { status: 200, tenantId: u.tenant_id as string, kind: 'auth.role_changed', body: { originWarning: null, status: 'applied', direct: true, userId: u.id as string, from: u.role as string, to: b.role, sessionsClosed: closed, mfaRequired: acc ? svc.mfaRequired(acc) : false, ...(res.roleChange ?? {}) } };
      }
      // giro 19 (T-210): nomina o revoca di un ruolo di governo → proposta e conferma di una seconda persona
      if (needsTwoPeople('role', u.role, b.role)) {
        const r = await propose(tx, s.principal, { kind: 'role', target: { id: u.id, name: u.name, role: u.role, active: u.active }, toRole: b.role, rationale: b.rationale, acknowledgeUncovered: b.acknowledgeUncovered });
        if (r.status === 'pending') return { status: 202, tenantId: u.tenant_id as string, kind: 'auth.role_proposed', body: { status: 'pending_confirmation', proposal: r.proposal, originWarning: adminOriginWarning(s.principal.role, true) } };
        const closed = await svc.revokeAllSessions(tx, u.id, 'role_changed');
        const acc = await svc.loadAccount(tx, u.id);
        return { status: 200, tenantId: u.tenant_id as string, kind: 'auth.role_changed', body: { originWarning: adminOriginWarning(s.principal.role, true), credentialHandover: handoverView(r.result?.credentialHandover), status: 'applied', userId: u.id as string, from: u.role as string, to: b.role, waitingUntil: r.waitingUntil, noSecondPerson: true, sessionsClosed: closed, mfaRequired: acc ? svc.mfaRequired(acc) : false, ...(r.result?.roleChange ?? {}) } };
      }
      const r = await changeRole(tx, s.principal, { id: u.id, name: u.name, role: u.role, active: u.active }, b.role, b.rationale);
      // giro 20 (T-216): anche la nomina a un ruolo ordinario fa di chi la decide un'origine dell'account
      if (b.role !== u.role) await recordOrigin(tx, u.id, s.principal.userId, 'appointment');
      const closed = await svc.revokeAllSessions(tx, u.id, 'role_changed');
      const acc = await svc.loadAccount(tx, u.id);
      return { status: 200, tenantId: u.tenant_id as string, kind: 'auth.role_changed', body: { originWarning: strict ? adminOriginWarning(s.principal.role, true) : null, status: 'applied', userId: u.id as string, from: u.role as string, to: b.role, sessionsClosed: closed, mfaRequired: acc ? svc.mfaRequired(acc) : false, ...r } };
    });
    security?.later(req, { kind: out.kind, tenantId: out.tenantId, userId: s.principal.userId });
    reply.status(out.status);
    return out.body;
  });

  /** giro 19 (T-210): dare o togliere l'amministrazione degli accessi — sempre proposta e conferma di una seconda persona. */
  app.post('/users/:id/admin', async (req, reply) => {
    const s = requireAdmin(req);
    const b = parse(adminBody, req.body);
    const out = await withTenant(db, s.principal.tenantId, async (tx) => {
      const { u } = await target(tx, s, (req.params as { id: string }).id);
      if (u.id === s.principal.userId) throw new AppError(409, 'CANNOT_CHANGE_OWN_ROLE', 'Non puoi cambiare la tua amministrazione degli accessi: chiedi a un altro amministratore');
      requireRecentAuth(s);
      if (!u.active) throw new AppError(409, 'USER_DISABLED', 'Riattiva la persona prima di cambiarle l’amministrazione');
      // giro 29: governo rigoroso spento → effetto immediato; resta sempre almeno un amministratore attivo (LAST_ADMIN)
      if (!(await isStrictAccess(tx, s.principal.tenantId))) {
        const target_ = { id: u.id, name: u.name, role: u.role, active: u.active };
        await assertAdminChange(tx, s.principal.tenantId, target_, b.admin);
        await applyChange(tx, s.principal, { kind: 'admin', target: target_, from: u.role, to: u.role, adminTo: b.admin, rationale: b.rationale, proposalId: null, appointedBy: [s.principal.userId], via: 'direct' });
        await svc.revokeAllSessions(tx, u.id, 'role_changed');
        return { status: 200, tenantId: u.tenant_id as string, body: { originWarning: null, status: 'applied', direct: true, userId: u.id as string, admin: b.admin } };
      }
      const r = await propose(tx, s.principal, { kind: 'admin', target: { id: u.id, name: u.name, role: u.role, active: u.active }, adminTo: b.admin, rationale: b.rationale });
      if (r.status === 'pending') return { status: 202, tenantId: u.tenant_id as string, body: { status: 'pending_confirmation', proposal: r.proposal, originWarning: adminOriginWarning(s.principal.role, true) } };
      await svc.revokeAllSessions(tx, u.id, 'role_changed');
      return { status: 200, tenantId: u.tenant_id as string, body: { originWarning: adminOriginWarning(s.principal.role, true), credentialHandover: handoverView(r.result?.credentialHandover), status: 'applied', userId: u.id as string, admin: b.admin, waitingUntil: r.waitingUntil, noSecondPerson: true } };
    });
    security?.later(req, { kind: out.status === 202 ? 'auth.admin_proposed' : 'auth.admin_changed', tenantId: out.tenantId, userId: s.principal.userId });
    reply.status(out.status);
    return out.body;
  });

  /**
   * giro 19 (T-210): proposte in attesa e decise di recente. Le vedono gli amministratori degli accessi e il vertice
   * (le seconde persone ammesse a confermare); `canConfirm` dice se chi guarda può confermare quella proposta.
   */
  function requireConfirmerSession(req: FastifyRequest): SessionCtx {
    const s = req.authSession;
    if (!s) {
      if (req.principal) throw forbidden('Le nomine si confermano con un accesso con e-mail e password');
      throw unauthenticated();
    }
    if (!s.account.is_admin && s.principal.role !== 'board') throw forbidden('Le proposte di nomina le vedono e le confermano gli amministratori degli accessi e il vertice');
    return s;
  }
  /**
   * giro 20 (debito): chi conferma ha il secondo fattore attivo e un'autenticazione recente (con il secondo fattore).
   * `ROLE_CONFIRM_REQUIRE_MFA` (acceso sempre, in ogni ambiente): l'errore dice che cosa fare.
   */
  function requireConfirmerMfa(s: SessionCtx) {
    if (!roleConfirmRequiresMfa()) return;
    if (!s.account.mfa_enabled_at || !s.account.mfa_secret_enc) {
      throw new AppError(403, 'MFA_REQUIRED_TO_CONFIRM', 'Per confermare le nomine e le credenziali di chi governa serve il secondo fattore: attivalo da «Il mio accesso» › «Secondo fattore» (app di autenticazione), poi accedi di nuovo e conferma', { how: 'POST /auth/mfa/setup, poi POST /auth/mfa/enable' });
    }
    // giro 21 (residuo parte A): non basta che l'ACCOUNT abbia il secondo fattore, deve averlo provato QUESTA sessione
    if (!s.mfaAt) {
      throw new AppError(403, 'MFA_REQUIRED_TO_CONFIRM', 'Per confermare serve una sessione aperta (o confermata) con il codice dell’app di autenticazione: conferma la tua identità con password e codice, poi riprova', { how: 'POST /auth/reauthenticate con password e codice', reason: 'session_without_mfa' });
    }
  }
  app.get('/role-proposals', async (req) => {
    const s = requireConfirmerSession(req);
    return withTenant(db, s.principal.tenantId, async (tx) => {
      // giro 24 (voce 4): una lettura non scrive. Le proposte oltre il termine le chiude il giro automatico
      // (`role_proposals.expire`); fino ad allora qui si mostrano già come scadute, senza conferma possibile
      const limit = new Date(now().getTime() - ROLE_PROPOSAL_EXPIRY_DAYS * 86_400_000).toISOString();
      const ids = rows<{ id: string; stale: boolean }>(
        await tx.execute(sql`select id, (status = 'pending' and proposed_at < ${limit}::timestamptz) as stale from role_proposals where tenant_id = ${s.principal.tenantId} and (status = 'pending' or decided_at > now() - interval '30 days') order by status = 'pending' desc, proposed_at desc limit 100`),
      );
      const items = [];
      for (const r of ids) {
        const v0 = await proposalView(tx, s.principal.tenantId, r.id);
        const v = r.stale ? { ...v0, status: 'expired' as typeof v0.status } : v0;
        items.push({
          ...v,
          canConfirm: v.status === 'pending' && !v.suspended && v.confirmers.some((c) => c.id === s.principal.userId),
          canCancel: v.status === 'pending' && v.proposedById === s.principal.userId,
          canRelease: v.status === 'pending' && v.proposedById === s.principal.userId && !!v.releaseAt && !v.confirmers.length && new Date(v.releaseAt).getTime() <= now().getTime(),
        });
      }
      return { items };
    });
  });

  /**
   * Conferma della seconda persona (autenticazione recente). Per una persona nuova o un nuovo collegamento di un ruolo di
   * governo, il collegamento d'invito si mostra SOLO qui, a chi conferma, una volta (evento nel registro): lo consegna
   * alla persona interessata. Mai a chi ha proposto.
   */
  app.post('/role-proposals/:id/confirm', async (req) => {
    const s = requireConfirmerSession(req);
    requireConfirmerMfa(s);
    requireRecentAuth(s);
    const b = parse(decisionBody, req.body ?? {});
    const id = pathId((req.params as { id: string }).id, 'Proposta');
    const out = await withTenant(db, s.principal.tenantId, async (tx) => {
      const { proposal: p, result, released } = await confirmProposal(tx, s.principal, id, b.rationale ?? null);
      let link: { link: string | null; expiresAt: string; purpose: string; to: string } | null = null;
      let handover: HandoverOut | null = null;
      // giro 27 (T-235): un collegamento nuovo per chi aspetta la consegna è sempre a conoscenza divisa
      const [pend] = p.kind === 'invite' && !released ? rows<{ pending: boolean; name: string }>(await tx.execute(sql`select a.credentials_handover_at is not null as pending, u.name from auth_accounts a join users u on u.id = a.user_id where a.user_id = ${p.target_user_id}`)) : [];
      if (pend?.pending) {
        const prev = await credentialOrigins(tx, s.principal.tenantId, p.target_user_id);
        handover = await issueHandover(tx, s, p.target_user_id, { id: p.id, proposedBy: p.proposed_by, what: `Nuovo collegamento per ${pend.name}` }, { sessionsClosed: 0, heldBy: prev.map((o) => o.text) });
      } else if ((p.kind === 'create' || p.kind === 'invite') && !released && !(emailEnabled() && (await emailConfirmed(tx, p.target_user_id)))) {
        // giro 28 (T-236): creazione con ruolo di governo e nuovo collegamento di chi governa o amministra → la stessa
        // consegna a conoscenza divisa: collegamento a chi conferma, codice a chi ha proposto (o alla casella confermata
        // dalla persona); senza chi tenga il codice, nessun collegamento e attività ai ruoli di governo
        const { u, acc: existing } = await target(tx, s, p.target_user_id);
        if (!existing) await ensureAccount(tx, u);
        const prev = await credentialOrigins(tx, s.principal.tenantId, p.target_user_id);
        handover = await issueHandover(tx, s, p.target_user_id, { id: p.id, proposedBy: p.proposed_by, what: p.kind === 'create' ? `Nuova persona: ${u.name}` : `Nuovo collegamento per ${u.name}` }, { sessionsClosed: 0, heldBy: prev.map((o) => o.text), reset: false });
        if (handover.link) link = { link: handover.link, expiresAt: handover.expiresAt!, purpose: existing?.password_hash ? 'reset' : 'invite', to: 'confirmer' };
      } else if (p.kind === 'create' || p.kind === 'invite') {
        // liberata dopo l'attesa senza NESSUN'altra persona con titolo: il collegamento va a chi l'ha chiesta, senza codice
        // (unica persona con titolo nell'organizzazione; nel registro). Con l'invio acceso: per e-mail alla persona.
        // giro 28 (T-236): anche, con l'invio acceso, la conferma per una persona che ha CONFERMATO il suo indirizzo: il
        // collegamento intero va solo nella sua casella (nessuna persona lo tiene in mano, nessuna origine)
        const { u, acc: existing } = await target(tx, s, p.target_user_id);
        const acc = existing ?? (await ensureAccount(tx, u));
        const purpose = acc.password_hash ? 'reset' : 'invite';
        const t = await svc.issueToken(tx, acc, purpose, s.principal.userId);
        // invio delle e-mail acceso: il collegamento va alla sola persona interessata (né a chi conferma né a chi propone);
        // proposta, conferma, attese e origini restano identiche, cambia solo il canale di consegna
        const d = await deliverAccessLink(tx, { tenantId: s.principal.tenantId, userId: u.id, token: t.token, link: t.link, purpose, expiresAt: t.expiresAt });
        const to = d.deliveredTo ?? (released ? 'proposer_after_wait' : 'confirmer');
        await audit(tx, s, u.id, d.deliveredTo ? 'auth.access_link_emailed' : released ? 'auth.invite_released_after_wait' : 'auth.invite_shown_to_confirmer',
          d.deliveredTo
            ? `Collegamento di ${purpose === 'invite' ? 'invito' : 'reimpostazione'} per ${u.name} spedito per e-mail alla persona interessata ${released ? 'dopo l’attesa senza seconda persona' : 'dopo la conferma di una seconda persona'} (valido fino al ${t.expiresAt.toISOString()}); non mostrato a nessuno`
            : released
            ? `Collegamento di ${purpose === 'invite' ? 'invito' : 'reimpostazione'} per ${u.name} liberato dopo l’attesa senza seconda persona a chi l’aveva chiesto (valido fino al ${t.expiresAt.toISOString()})`
            : `Collegamento di ${purpose === 'invite' ? 'invito' : 'reimpostazione'} per ${u.name} mostrato a chi ha confermato (valido fino al ${t.expiresAt.toISOString()}): lo consegna alla persona interessata`,
          { purpose, expiresAt: t.expiresAt.toISOString(), proposalId: p.id, ...(d.deliveredTo ? { deliveredTo: d.deliveredTo } : {}) });
        // chi riceve il collegamento mette le mani sulle credenziali: è origine dell'account
        // giro 22 (T-228): solo se il collegamento è tornato davvero a chi conferma (non spedito per e-mail)
        if (!released && !d.deliveredTo) await recordOrigin(tx, u.id, s.principal.userId, 'link_delivered', p.id);
        link = { link: d.link, expiresAt: t.expiresAt.toISOString(), purpose, to };
      }
      if (p.kind === 'mfa_reset') {
        await svc.clearMfa(tx, p.target_user_id);
        const closed = await svc.revokeAllSessions(tx, p.target_user_id, 'mfa_reset');
        await audit(tx, s, p.target_user_id, 'auth.mfa_reset', `Secondo fattore azzerato ${released ? 'dopo l’attesa senza seconda persona' : 'con la conferma di una seconda persona'}; sessioni chiuse: ${closed}`, { sessionsClosed: closed, proposalId: p.id });
        await notifyCredentialChange(tx, s.principal.tenantId, p.target_user_id, 'mfa_reset'); // T-222
      }
      if (p.kind === 'role' || p.kind === 'admin') await svc.revokeAllSessions(tx, p.target_user_id, 'role_changed');
      // giro 27 (T-235): disattivazione di chi governa confermata da una seconda persona (o liberata dopo l'attesa)
      if (p.kind === 'enable') {
        const { u, acc } = await target(tx, s, p.target_user_id);
        if (acc?.disabled_at) await applyEnable(tx, s, u, acc, { via: released ? 'after_wait' : 'two_person', proposedBy: p.proposed_by });
      }
      if (p.kind === 'disable') {
        const { u, acc } = await target(tx, s, p.target_user_id);
        await applyDisable(tx, s, u, acc, { ack: p.uncovered_ack, via: released ? 'after_wait' : 'two_person', proposedBy: p.proposed_by });
      }
      // giro 25 (T-232) e giro 27 (T-235): credenziali azzerate alla promozione → collegamento nuovo a chi conferma e
      // codice di attivazione a chi ha proposto (o all'indirizzo confermato dalla persona); nessuno dei due basta da solo
      const h = result?.credentialHandover;
      if (h?.reset && h.deliverTo) {
        const t0 = await target(tx, s, p.target_user_id);
        handover = await issueHandover(tx, s, p.target_user_id, { id: p.id, proposedBy: p.proposed_by, what: `Nomina di ${t0.u.name}` }, { sessionsClosed: h.sessionsClosed, heldBy: h.origins.map((o) => o.text) });
      }
      return { view: await proposalView(tx, s.principal.tenantId, id), result, link, handover };
    });
    security?.later(req, { kind: 'auth.role_confirmed', tenantId: s.principal.tenantId, userId: s.principal.userId });
    return {
      proposal: out.view,
      waitingUntil: out.result?.waitingUntil ?? null,
      roleChange: out.result?.roleChange ?? null,
      ...(out.link ? { link: out.link.link, expiresAt: out.link.expiresAt, purpose: out.link.purpose, deliveredTo: out.link.to } : {}),
      credentialHandover: out.handover,
    };
  });

  app.post('/role-proposals/:id/reject', async (req) => {
    const s = requireConfirmerSession(req);
    requireRecentAuth(s);
    const b = parse(decisionBody, req.body ?? {});
    const id = pathId((req.params as { id: string }).id, 'Proposta');
    const view = await withTenant(db, s.principal.tenantId, async (tx) => {
      await closeProposal(tx, s.principal, id, b.rationale ?? null);
      return proposalView(tx, s.principal.tenantId, id);
    });
    security?.later(req, { kind: view.status === 'cancelled' ? 'auth.role_proposal_cancelled' : 'auth.role_proposal_rejected', tenantId: s.principal.tenantId, userId: s.principal.userId });
    return { proposal: view };
  });

  /**
   * Giro 27 (T-235): chi ha proposto legge, UNA volta, il codice di attivazione della consegna (l'altra metà del
   * collegamento dato a chi ha confermato). Si conserva solo l'impronta; il codice non va nel registro né negli avvisi.
   * Per un codice nuovo serve una nuova consegna in due persone (Persone e accessi › Nuovo collegamento).
   */
  app.post('/role-proposals/:id/activation-code', async (req) => {
    const s = req.authSession;
    if (!s) throw req.principal ? forbidden('Il codice di attivazione si legge con un accesso con e-mail e password') : unauthenticated();
    requireRecentAuth(s);
    const id = pathId((req.params as { id: string }).id, 'Proposta');
    return withTenant(db, s.principal.tenantId, async (tx) => {
      const p = await loadProposal(tx, s.principal.tenantId, id);
      const [t] = rows<{ id: string; user_id: string; code_via: string | null; code_holder_id: string | null; code_shown_at: Date | null; expires_at: Date; used_at: Date | null; revoked_at: Date | null }>(
        await tx.execute(sql`select id, user_id, code_via, code_holder_id, code_shown_at, expires_at, used_at, revoked_at from auth_tokens where proposal_id = ${p.id} order by created_at desc limit 1 for update`),
      );
      // a chi non tiene il codice la proposta «non ha» un codice: stessa risposta (chi conferma non sa nemmeno se esiste)
      if (!t || t.code_via !== 'proposer' || t.code_holder_id !== s.principal.userId) throw new AppError(404, 'ACTIVATION_CODE_NOT_YOURS', 'Per questa proposta non c’è un codice di attivazione da leggere per te');
      if (t.used_at || t.revoked_at || new Date(t.expires_at).getTime() <= now().getTime()) {
        throw new AppError(409, 'ACTIVATION_CODE_NOT_VALID', 'Il collegamento di questa consegna è già stato usato, annullato o è scaduto: se la persona non è ancora entrata, chiedi un nuovo collegamento (Persone e accessi › Nuovo collegamento), che conferma una seconda persona');
      }
      if (t.code_shown_at) {
        throw new AppError(409, 'ACTIVATION_CODE_ALREADY_SHOWN', 'Il codice di attivazione si mostra una sola volta e l’hai già letto. Se l’hai perso, chiedi un nuovo collegamento (Persone e accessi › Nuovo collegamento): serve di nuovo una seconda persona');
      }
      const code = newActivationCode();
      await tx.execute(sql`update auth_tokens set code_hash = ${activationCodeHash(svc.key, t.id, code)}, code_shown_at = now() where id = ${t.id}`);
      const [u] = rows<{ name: string }>(await tx.execute(sql`select name from users where id = ${t.user_id}`));
      const st = await handoverState(tx, p.id);
      await audit(tx, s, t.user_id, 'auth.activation_code_shown', `Codice di attivazione per ${u.name} mostrato a ${s.principal.name ?? 'chi ha proposto'} (una sola volta; il collegamento lo ha ${st?.linkHolderName ?? 'chi ha confermato'}): il codice non è registrato`, { proposalId: p.id });
      return {
        code,
        userId: t.user_id,
        userName: u.name,
        expiresAt: new Date(t.expires_at).toISOString(),
        linkHolderName: st?.linkHolderName ?? null,
        sentence: `Dai questo codice di persona a ${u.name}, non a ${st?.linkHolderName ?? 'chi ha il collegamento'}: ${st?.linkHolderName ?? 'chi ha confermato'} le consegna il collegamento. Servono entrambi; nessuno dei due da solo apre l’accesso. Il codice si mostra una sola volta e vale fino al ${new Date(t.expires_at).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}.`,
      };
    });
  });

  /** giro 20 (T-218): le richieste in attesa sulle MIE credenziali (per «Il mio accesso»: annullabili con un clic). */
  app.get('/me/credential-requests', async (req) => {
    const s = req.authSession;
    if (!s) throw req.principal ? forbidden('Serve un accesso con e-mail e password') : unauthenticated();
    return withTenant(db, s.principal.tenantId, async (tx) => {
      // giro 24 (voce 4): nessuna scrittura in lettura; le richieste oltre il termine non si mostrano più (le chiude il giro)
      const limit = new Date(now().getTime() - ROLE_PROPOSAL_EXPIRY_DAYS * 86_400_000).toISOString();
      const ids = rows<{ id: string }>(await tx.execute(sql`select id from role_proposals where tenant_id = ${s.principal.tenantId} and target_user_id = ${s.principal.userId} and status = 'pending' and proposed_at >= ${limit}::timestamptz and (kind in ('invite', 'mfa_reset') or (kind = 'disable' and release_at is not null)) order by proposed_at desc`));
      const items = [];
      for (const r of ids) items.push({ ...(await proposalView(tx, s.principal.tenantId, r.id)), canCancel: true });
      return { items };
    });
  });

  /**
   * giro 20 (T-218): la persona interessata annulla con un clic una richiesta sulle proprie credenziali (nuovo
   * collegamento o azzeramento del secondo fattore) finché ha una sessione; chi ha proposto la può annullare.
   */
  app.post('/role-proposals/:id/cancel', async (req) => {
    const s = req.authSession;
    if (!s) throw req.principal ? forbidden('Si annulla con un accesso con e-mail e password') : unauthenticated();
    const b = parse(decisionBody, req.body ?? {});
    const id = pathId((req.params as { id: string }).id, 'Proposta');
    const view = await withTenant(db, s.principal.tenantId, async (tx) => {
      const [p] = rows<{ target_user_id: string; proposed_by: string }>(await tx.execute(sql`select target_user_id, proposed_by from role_proposals where tenant_id = ${s.principal.tenantId} and id = ${id}`));
      if (!p || (p.target_user_id !== s.principal.userId && p.proposed_by !== s.principal.userId)) throw notFound('Proposta');
      await closeProposal(tx, s.principal, id, b.rationale ?? null);
      return proposalView(tx, s.principal.tenantId, id);
    });
    security?.later(req, { kind: 'auth.role_proposal_cancelled', tenantId: s.principal.tenantId, userId: s.principal.userId });
    return { proposal: view };
  });

  app.post('/users/:id/invite', async (req) => {
    const s = requireAdmin(req);
    return withTenant(db, s.principal.tenantId, async (tx) => {
      const { u, acc: existing } = await target(tx, s, (req.params as { id: string }).id);
      // T-165: per il proprio account niente collegamento (aggirerebbe la password attuale): si usa /auth/password/change
      if (u.id === s.principal.userId) {
        throw new AppError(409, 'CANNOT_INVITE_SELF', 'Non puoi generare un collegamento per il tuo account: cambia la password da «Il mio accesso»');
      }
      requireRecentAuth(s);
      if (!u.active || existing?.disabled_at) throw new AppError(409, 'USER_DISABLED', 'Riattiva l’utente prima di invitarlo');
      await assertInviteRate(tx, s.principal.tenantId, s.principal.userId);
      // giro 29: governo rigoroso spento → il collegamento va a chi lo chiede (o per e-mail), per qualunque ruolo
      const strict = await isStrictAccess(tx, s.principal.tenantId);
      // giro 25 (T-232): credenziali azzerate per un nuovo potere: il collegamento nuovo non lo prende chi ne è legato
      const [ho] = (await tx.execute(sql`select credentials_handover_at from auth_accounts where user_id = ${u.id}`)).rows as { credentials_handover_at: Date | null }[];
      if (strict && ho?.credentials_handover_at) {
        // giro 26: escluso chi è legato alla persona o a chiunque ne abbia avuto le credenziali (anche le sue creature)
        const prev = await credentialOrigins(tx, s.principal.tenantId, u.id);
        const edges = await loadOriginEdges(tx, s.principal.tenantId);
        const at = now();
        const isLinked = (id: string) => prev.some((o) => o.originId === id || linkedByOrigin(edges, id, o.originId, at)) || linkedByOrigin(edges, id, u.id, at);
        if (isLinked(s.principal.userId)) {
          // giro 28 (T-239): la persona non resta mai senza strada. Se c'è un amministratore libero (non legato), lo chiede
          // lui (409 con il suo nome); se non c'è, lo può chiedere anche chi è legato: con la consegna a conoscenza divisa
          // tiene solo il codice, e il collegamento va a una seconda persona libera che conferma (o resta in attesa)
          const admins = rows<{ id: string; name: string }>(await tx.execute(sql`select u.id, u.name from users u join auth_accounts a on a.user_id = u.id
            where u.tenant_id = ${s.principal.tenantId} and u.active and a.is_admin and a.disabled_at is null and not ${sql.raw(NOT_READY_TEXT)} and u.id <> ${u.id} and u.id <> ${s.principal.userId} order by u.name`));
          const free = admins.filter((x) => !isLinked(x.id));
          if (free.length) {
            throw new AppError(409, 'HANDOVER_LINK_NOT_YOURS', `Le credenziali di ${u.name} sono state azzerate perché erano passate da altre persone: il collegamento nuovo lo chiede chi non è legato a lei né a chi l’ha nominata — ${free.map((x) => x.name).join(', ')}`, { freeAdmins: free.map((x) => ({ id: x.id, name: x.name })) });
          }
        }
        // giro 27 (T-235): anche la consegna è in due persone — chi chiede terrà il codice, chi conferma il collegamento
        const r = await propose(tx, s.principal, { kind: 'invite', target: { id: u.id, name: u.name, role: u.role, active: u.active }, rationale: null });
        return { status: 'pending_confirmation', proposal: r.status === 'pending' ? r.proposal : null, link: null, deliveredTo: 'confirmer', activationCode: { via: 'proposer', holder: 'you' } } as never;
      }
      // giro 19 (T-210, regola 3): per un ruolo di governo (o chi amministra) il collegamento non torna a chi lo chiede:
      // lo vede solo la seconda persona che conferma (POST /role-proposals/:id/confirm)
      if (strict && (isGovernanceRole(u.role) || existing?.is_admin)) {
        // l'accesso si prepara prima (stessi controlli dell'invito ordinario, es. 409 EMAIL_IN_USE); nessun collegamento qui
        if (!existing) await ensureAccount(tx, u);
        // giro 20 (T-218): mai a chi lo chiede, nemmeno senza seconda persona (attesa, avviso, annullabile)
        const r = await propose(tx, s.principal, { kind: 'invite', target: { id: u.id, name: u.name, role: u.role, active: u.active }, rationale: null });
        // giro 28 (T-236): alla conferma collegamento a chi conferma e codice a chi chiede (o alla casella confermata);
        // con l'invio acceso e l'indirizzo confermato dalla persona, il collegamento intero va solo nella sua casella
        const mailbox = emailEnabled() && (await emailConfirmed(tx, u.id));
        return { status: 'pending_confirmation', proposal: r.status === 'pending' ? r.proposal : null, link: null, deliveredTo: mailbox ? 'email' : 'confirmer', ...(mailbox ? {} : { activationCode: { via: 'proposer', holder: 'you' } }) } as never;
      }
      const acc = existing ?? (await ensureAccount(tx, u));
      // con password già scelta il collegamento è di reimpostazione (anche per le richieste «password dimenticata»)
      const purpose = acc.password_hash ? 'reset' : 'invite';
      const t = await svc.issueToken(tx, acc, purpose, s.principal.userId);
      // invio delle e-mail acceso: il collegamento va alla sola persona interessata, a chi lo chiede non si mostra
      const d = await deliverAccessLink(tx, { tenantId: s.principal.tenantId, userId: u.id, token: t.token, link: t.link, purpose, expiresAt: t.expiresAt });
      // giro 22 (T-228): origine per 12 mesi solo se il collegamento TORNA a chi lo chiede (può prendere l'account);
      // spedito per e-mail alla persona (ruolo invariato) non dà il controllo a nessuno: nessuna origine
      if (!d.deliveredTo) await recordOrigin(tx, u.id, s.principal.userId, purpose === 'invite' ? 'invite' : 'credential_reset');
      await audit(
        tx,
        s,
        u.id,
        purpose === 'invite' ? 'auth.invite_issued' : 'auth.reset_link_issued',
        purpose === 'invite'
          ? `Invito di accesso generato per ${u.name}${d.deliveredTo ? ' e spedito per e-mail alla persona' : ''} (valido fino al ${t.expiresAt.toISOString()})`
          : `Collegamento di reimpostazione della password generato per ${u.name}${d.deliveredTo ? ' e spedito per e-mail alla persona' : ''} (valido fino al ${t.expiresAt.toISOString()})`,
        { purpose, expiresAt: t.expiresAt.toISOString(), ...(d.deliveredTo ? { deliveredTo: d.deliveredTo } : {}) },
      );
      return { link: d.link, expiresAt: t.expiresAt.toISOString(), purpose, ...(d.deliveredTo ? { deliveredTo: d.deliveredTo } : {}) };
    });
  });

  /**
   * Disattivazione vera e propria (accesso, sessioni, collegamenti, incarichi). Per chi governa o amministra si arriva qui
   * solo dalla conferma di una seconda persona o dopo l'attesa (giro 27); `via` resta nel registro: la disattivazione
   * fatta da una persona sola (`alone`, `after_wait`) le chiude per sempre la modalità senza seconda persona.
   */
  async function applyDisable(tx: Tx, s: SessionCtx, u: any, existing: any, o: { ack: boolean; via: 'alone' | 'two_person' | 'after_wait' | 'direct'; proposedBy?: string; neverActivated?: boolean }) {
    // giro 19 (T-210, regola 5): l'ultimo membro del vertice o l'ultimo auditor: che cosa resta scoperto va nel registro
    // e in un avviso urgente a chi governa; l'avviso PRIMA dell'atto è in `GET /users` (`lastOfRole`)
    const uncovered = await lastOfRoleWarning(tx, s.principal.tenantId, { id: u.id, name: u.name, role: u.role, active: u.active }, true, true);
    if (uncovered) {
      await audit(tx, s, u.id, 'user.last_of_role_disabled', `Disattivato l’ultimo ${u.role === 'board' ? 'membro del vertice' : 'auditor'}: ${uncovered}`.slice(0, 1000), { role: u.role, acknowledged: !!o.ack });
      const heads = (await tx.execute(sql`select id from users where tenant_id = ${s.principal.tenantId} and active and role in ('caio', 'board') and id <> ${u.id}`)).rows.map((r) => (r as { id: string }).id);
      if (heads.length) {
        await enqueueNotification(tx, s.principal.tenantId, { userIds: heads, event: 'user.last_of_role_disabled', title: `Resta scoperto un ruolo: ${uncovered}`.slice(0, 300), urgent: true, link: null });
      }
    }
    const acc = existing ?? (await ensureAccount(tx, u));
    // giro 31 (R30-1 b): i cambi di accesso li registra anche il database; qui si dichiarano punto unico e autore
    await tx.execute(sql`select set_config('app.access_change', 'on', true), set_config('app.user_id', ${s.principal.userId}, true)`);
    // (T-167: la disattivazione revoca anche i dispositivi riconosciuti, che non tornano validi alla riattivazione)
    await tx.execute(sql`update auth_accounts set disabled_at = coalesce(disabled_at, now()), device_epoch = device_epoch + 1, updated_at = now() where user_id = ${acc.user_id}`);
    const closed = await svc.revokeAllSessions(tx, u.id, 'disabled');
    await svc.revokeTokensAndChallenges(tx, u.id);
    // T-193: chi disattiva chi conduce o controlla su impieghi di cui risponde (o è parte verificata) è in conflitto:
    // non si blocca, l'evento si marca e il vertice è avvisato (calcolato prima, sugli incarichi in essere)
    const actorId = o.proposedBy ?? s.principal.userId;
    const conflicts = await deactivationConflicts(tx, s.principal.tenantId, actorId, u.id);
    // una persona disattivata non decide nulla: esce da approvatori e assegnatari (sorveglianza, verifiche)
    await tx.execute(sql`update users set active = false where id = ${u.id} and tenant_id = ${s.principal.tenantId}`);
    await tx.execute(sql`select set_config('app.access_change', '', true)`);
    const moved = await recomputeAssignmentsAfterDisable(tx, s.principal);
    // giro 28 (osservazione della riprova 27): le proposte in attesa fatte da chi viene disattivato decadono
    const lapsed = await lapseProposalsOf(tx, s.principal, s.principal.tenantId, u.id);
    // giro 27: l'evento porta come attore chi ha chiesto la disattivazione (anche quando conferma un'altra persona)
    await recordEvent(tx, s.principal, s.principal.tenantId, {
      action: 'auth.user_disabled', entityType: 'user', entityId: u.id,
      summary: `Accesso di ${u.name} disattivato${o.via === 'two_person' ? ` con la conferma di ${s.principal.name ?? 'una seconda persona'}` : o.via === 'after_wait' ? ' dopo l’attesa senza seconda persona' : ''}${o.neverActivated ? ' (seggio mai attivato: la persona non aveva mai impostato la password)' : ''}; sessioni chiuse: ${closed}; incarichi riassegnati: ${moved}${lapsed ? `; proposte decadute: ${lapsed}` : ''}${conflicts.length ? '; IN CONFLITTO DI INTERESSI (segnalato al vertice)' : ''}`,
      after: { sessionsClosed: closed, reassigned: moved, conflictOfInterest: conflicts.length > 0, uncoveredAcknowledged: uncovered, via: o.via, requestedBy: actorId, neverActivated: !!o.neverActivated, proposalsLapsed: lapsed, ...(o.via === 'two_person' ? { confirmedBy: s.principal.userId } : {}) },
    });
    // giro 30 (R28-4): la disattivazione di chi governa o amministra la sanno vertice, CAIO, Compliance, auditor e amministratori
    if (isGovernanceRole(u.role) || acc.is_admin) {
      const to = await governanceGroup(tx, s.principal.tenantId, [s.principal.userId, u.id]);
      if (to.length) {
        await enqueueNotification(tx, s.principal.tenantId, {
          userIds: to, event: 'user.governance_disabled', urgent: o.via === 'direct' || o.via === 'alone',
          title: `Accesso di ${u.name} disattivato${o.via === 'two_person' ? ' in due persone' : ` da ${s.principal.name ?? 'un amministratore'}`}`.slice(0, 300),
          body: 'Se non te lo aspettavi, avvisa subito il vertice: la disattivazione è nel registro.', link: null,
        });
      }
    }
    if (conflicts.length) {
      const list = conflicts.map((c) => `${c.code} · ${c.name}: ${c.why.join(', ')}`).join('; ');
      await audit(tx, s, u.id, 'user.deactivation_conflict_of_interest', `Conflitto di interessi: ${s.principal.name ?? 'l’amministratore'} ha disattivato ${u.name}, che ${list}; l’amministratore risponde di questi impieghi o vi è parte verificata`.slice(0, 1000), {
        conflictOfInterest: true,
        adminId: actorId,
        systems: conflicts,
      });
      const board = (await tx.execute(sql`select id from users where tenant_id = ${s.principal.tenantId} and active and role = 'board' and id <> ${actorId}`)).rows.map((r) => (r as { id: string }).id);
      const to = board.length ? board : await governorsOf(tx, s.principal.tenantId);
      const others = to.filter((id) => id !== actorId);
      if (others.length) {
        await enqueueNotification(tx, s.principal.tenantId, {
          userIds: others,
          event: 'user.deactivation_conflict_of_interest',
          title: `Conflitto di interessi: ${u.name} disattivato da chi risponde degli impieghi che controllava (${conflicts.map((c) => c.name).join(', ')})`.slice(0, 300),
          link: null,
        });
      }
    }
  }

  /**
   * Disattivazione. Persona con ruolo ordinario: subito (atto di sicurezza). Giro 27: chi GOVERNA o AMMINISTRA non si
   * disattiva da soli quando esiste un'altra persona con titolo. Forma d'emergenza, la più stretta: chi chiede chiude
   * SUBITO le sessioni della persona (un attaccante già dentro esce; password, secondo fattore e dispositivi restano),
   * e nasce una proposta `disable` che vale alla conferma di una seconda persona libera (202). Senza nessun'altra
   * persona con titolo la proposta vale dopo l'attesa e la persona interessata può annullarla.
   */
  app.post('/users/:id/disable', async (req, reply) => {
    const s = requireAdmin(req);
    const body = parse(disableBody, req.body ?? {});
    const out = await withTenant(db, s.principal.tenantId, async (tx) => {
      const { u, acc: existing } = await target(tx, s, (req.params as { id: string }).id);
      if (u.id === s.principal.userId) throw new AppError(409, 'CANNOT_DISABLE_SELF', 'Non puoi disattivare il tuo stesso account');
      requireRecentAuth(s);
      if (existing?.disabled_at) return null;
      // giro 29: governo rigoroso spento → disattivazione immediata per chiunque (niente proposta, niente tetto del T-238)
      const strict = await isStrictAccess(tx, s.principal.tenantId);
      if (!strict) {
        await applyDisable(tx, s, u, existing, { ack: !!body.acknowledgeUncovered, via: (isGovernanceRole(u.role) || existing?.is_admin) ? 'direct' : 'alone' });
        return { tenantId: u.tenant_id as string, pending: null, sessionsClosed: 0 };
      }
      if ((isGovernanceRole(u.role) || existing?.is_admin) && u.active) {
        // giro 28 (T-236): un seggio MAI attivato (persona creata che non ha mai impostato la password) si disattiva
        // subito: non ha sessioni né decisioni da proteggere, e deve sempre restare qualcuno in grado di toglierlo
        // (chi ne ha avuto il collegamento è legato e non conferma). Riattivarlo richiede due persone (T-237).
        const [na] = rows<{ never: boolean }>(await tx.execute(sql`select (a.credentials_handover_at is null and ${sql.raw(NOT_READY_TEXT)}) as never from auth_accounts a where a.user_id = ${u.id}`));
        if (na?.never) {
          await applyDisable(tx, s, u, existing, { ack: true, via: 'alone', neverActivated: true });
          return { tenantId: u.tenant_id as string, pending: null, sessionsClosed: 0 };
        }
        // giro 28 (T-238): tetto alle richieste NON andate a buon fine (annullate, respinte, decadute o ancora in attesa) per
        // persona toccata e per chi chiede, in 24 ore; le sessioni si chiudono solo alla PRIMA richiesta della finestra
        const dayAgo = new Date(now().getTime() - DISABLE_REQUEST_WINDOW_HOURS * 3_600_000).toISOString();
        const [c] = rows<{ any_target: number; target: number; mine: number; t_oldest: Date | null; m_oldest: Date | null }>(await tx.execute(sql`
          select count(*) filter (where target_user_id = ${u.id})::int as any_target,
                 count(*) filter (where target_user_id = ${u.id} and status not in ('confirmed', 'released'))::int as target,
                 count(*) filter (where proposed_by = ${s.principal.userId} and status not in ('confirmed', 'released'))::int as mine,
                 min(proposed_at) filter (where target_user_id = ${u.id} and status not in ('confirmed', 'released')) as t_oldest,
                 min(proposed_at) filter (where proposed_by = ${s.principal.userId} and status not in ('confirmed', 'released')) as m_oldest
          from role_proposals where tenant_id = ${s.principal.tenantId} and kind = 'disable' and proposed_at > ${dayAgo}::timestamptz`));
        const retry = (d: Date | null) => Math.max(60, Math.ceil(((d ? new Date(d).getTime() : now().getTime()) + DISABLE_REQUEST_WINDOW_HOURS * 3_600_000 - now().getTime()) / 1000));
        if (c.target >= DISABLE_REQUESTS_PER_TARGET) return { tenantId: u.tenant_id as string, throttled: { scope: 'target' as const, limit: DISABLE_REQUESTS_PER_TARGET, retryAfter: retry(c.t_oldest), name: u.name as string } };
        if (c.mine >= DISABLE_REQUESTS_PER_PROPOSER) return { tenantId: u.tenant_id as string, throttled: { scope: 'proposer' as const, limit: DISABLE_REQUESTS_PER_PROPOSER, retryAfter: retry(c.m_oldest), name: u.name as string } };
        let closed = 0;
        if (c.any_target === 0) {
          closed = await svc.revokeAllSessions(tx, u.id, 'disable_requested');
          // anche i cookie di dispositivo riconosciuto (T-167): al prossimo accesso servono di nuovo password e secondo fattore
          await svc.bumpDeviceEpoch(tx, u.id);
          await audit(tx, s, u.id, 'auth.sessions_suspended', `Sessioni e dispositivi riconosciuti di ${u.name} chiusi subito alla richiesta di disattivazione (${closed}); la disattivazione vale con la conferma di una seconda persona`, { sessionsClosed: closed });
        }
        const r = await propose(tx, s.principal, { kind: 'disable', target: { id: u.id, name: u.name, role: u.role, active: u.active }, rationale: body.rationale?.trim() || null, acknowledgeUncovered: body.acknowledgeUncovered });
        return { tenantId: u.tenant_id as string, pending: r.status === 'pending' ? r.proposal : null, sessionsClosed: closed, sessionsAlreadySuspended: c.any_target > 0 };
      }
      await applyDisable(tx, s, u, existing, { ack: !!body.acknowledgeUncovered, via: 'alone' });
      return { tenantId: u.tenant_id as string, pending: null, sessionsClosed: 0 };
    });
    if (out && 'throttled' in out && out.throttled) {
      const t = out.throttled;
      security?.later(req, { kind: 'auth.disable_request_throttled', tenantId: out.tenantId, userId: s.principal.userId });
      const message = t.scope === 'target'
        ? `Per ${t.name} ci sono già state ${t.limit} richieste di disattivazione non confermate nelle ultime ${DISABLE_REQUEST_WINDOW_HOURS} ore: non se ne accettano altre per ora. Se la richiesta in attesa è giusta, falla confermare da una seconda persona; se è urgente, avvisa il vertice. Riprova tra ${Math.ceil(t.retryAfter / 60)} minuti.`
        : `Hai già fatto ${t.limit} richieste di disattivazione non confermate nelle ultime ${DISABLE_REQUEST_WINDOW_HOURS} ore: non se ne accettano altre per ora. Fai confermare quelle in attesa da una seconda persona. Riprova tra ${Math.ceil(t.retryAfter / 60)} minuti.`;
      return reply.status(429).header('Retry-After', String(t.retryAfter)).send({ error: { code: 'DISABLE_REQUEST_LIMIT', message, details: { scope: t.scope, limit: t.limit, windowHours: DISABLE_REQUEST_WINDOW_HOURS, retryAfterSeconds: t.retryAfter } } });
    }
    if (out && 'pending' in out && out.pending) {
      security?.later(req, { kind: 'auth.role_proposed', tenantId: out.tenantId, userId: s.principal.userId });
      return reply.status(202).send({ status: 'pending_confirmation', proposal: out.pending, sessionsClosed: out.sessionsClosed, sessionsAlreadySuspended: !!out.sessionsAlreadySuspended });
    }
    security?.later(req, { kind: 'auth.user_disabled', tenantId: s.principal.tenantId, userId: s.principal.userId });
    return reply.status(204).send();
  });

  /**
   * Riattivazione vera e propria. Giro 28 (T-237): per chi governa o amministra si arriva qui solo dalla conferma di una
   * seconda persona (o dopo l'attesa senza nessun'altra persona con titolo), come per la disattivazione.
   */
  async function applyEnable(tx: Tx, s: SessionCtx, u: any, acc: any, o: { via: 'alone' | 'two_person' | 'after_wait' | 'direct'; proposedBy?: string }) {
    const requester = o.proposedBy ?? s.principal.userId;
    await tx.execute(sql`select set_config('app.access_change', 'on', true), set_config('app.user_id', ${s.principal.userId}, true)`);
    await tx.execute(sql`update auth_accounts set disabled_at = null, updated_at = now() where user_id = ${u.id}`);
    // torna attiva anche come persona dell'organizzazione (gli incarichi già riassegnati restano a chi li ha ora)
    await tx.execute(sql`update users set active = true where id = ${u.id} and tenant_id = ${s.principal.tenantId}`);
    await tx.execute(sql`select set_config('app.access_change', '', true)`);
    // T-194: le attività ancora sue e segnalate «manca chi può farlo» le tornano subito; T-193: le verifiche sospese
    // riprendono; le approvazioni della sorveglianza si ricalcolano
    // giro 25 (T-232): la riattivazione ridà un potere di governo; se le credenziali sono passate da altre persone si
    // azzerano (nessun collegamento a nessuno: attività ai ruoli di governo non legati a chi l'ha chiesta)
    if (isGovernanceRole(u.role) || acc.is_admin) await handOverCredentials(tx, s.principal, { id: u.id, name: u.name }, { proposerId: requester, confirmerId: null, what: `Riattivazione dell’accesso di ${u.name}` });
    const back = await recomputeAfterReactivation(tx, s.principal, u.id);
    await audit(tx, s, u.id, 'auth.user_enabled', `Accesso di ${u.name} riattivato${o.via === 'two_person' ? ` con la conferma di ${s.principal.name ?? 'una seconda persona'}` : o.via === 'after_wait' ? ' dopo l’attesa senza seconda persona' : o.via === 'direct' ? ` ${DIRECT_TEXT}` : ''}${back.tasks || back.changes ? `; attività tornate: ${back.tasks}; altri cambi: ${back.changes}` : ''}`, { tasksRestored: back.tasks, changes: back.changes, via: o.via, requestedBy: requester, ...(o.via === 'two_person' ? { confirmedBy: s.principal.userId } : {}) });
    // giro 20: la riattivazione NON consegna credenziali (tornano password e secondo fattore della persona; i
    // dispositivi riconosciuti restano revocati); per chi governa o amministra avvisa tutti
    if (isGovernanceRole(u.role) || acc.is_admin) {
      // giro 30 (R28-4): vertice, CAIO, Compliance, auditor e amministratori
      const heads = await governanceGroup(tx, s.principal.tenantId, [s.principal.userId]);
      await enqueueNotification(tx, s.principal.tenantId, { userIds: [...new Set([u.id, ...heads])], event: 'user.governance_reactivated', title: `Accesso di ${u.name} riattivato${o.via === 'two_person' ? ' in due persone' : ` da ${s.principal.name ?? 'un amministratore'}`}`.slice(0, 300), body: 'Se non te lo aspettavi, avvisa subito il vertice: la riattivazione è nel registro.', urgent: true, link: null });
    }
  }

  /**
   * Riattivazione. Ruolo ordinario: subito. Giro 28 (T-237): chi governa o amministra si riattiva con una proposta
   * `enable` che conferma una seconda persona libera (stesse regole di chi conferma della disattivazione), 202.
   */
  app.post('/users/:id/enable', async (req, reply) => {
    const s = requireAdmin(req);
    const out = await withTenant(db, s.principal.tenantId, async (tx) => {
      const { u, acc } = await target(tx, s, (req.params as { id: string }).id);
      const strict = await isStrictAccess(tx, s.principal.tenantId);
      // giro 29: con il governo rigoroso spento si riattiva anche chi era rimasto in attesa di conferma (persona non attiva)
      if (u.id === s.principal.userId) throw new AppError(409, 'CANNOT_ENABLE_SELF', 'Non puoi riattivare il tuo stesso account');
      if (!acc || (!acc.disabled_at && (u.active || strict))) return null;
      requireRecentAuth(s);
      if (strict && (isGovernanceRole(u.role) || acc.is_admin)) {
        const r = await propose(tx, s.principal, { kind: 'enable', target: { id: u.id, name: u.name, role: u.role, active: u.active }, rationale: null });
        return { tenantId: u.tenant_id as string, pending: r.status === 'pending' ? r.proposal : null };
      }
      await applyEnable(tx, s, u, acc, { via: !strict && (isGovernanceRole(u.role) || acc.is_admin) ? 'direct' : 'alone' });
      return { tenantId: u.tenant_id as string, pending: null };
    });
    if (out?.pending) {
      security?.later(req, { kind: 'auth.role_proposed', tenantId: out.tenantId, userId: s.principal.userId });
      return reply.status(202).send({ status: 'pending_confirmation', proposal: out.pending });
    }
    return reply.status(204).send();
  });

  app.post('/users/:id/mfa/reset', async (req, reply) => {
    const s = requireAdmin(req);
    const target_ = await withTenant(db, s.principal.tenantId, async (tx) => {
      const { u, acc } = await target(tx, s, (req.params as { id: string }).id);
      // T-158: sul proprio account l'azzeramento aggirerebbe le regole di /auth/mfa/disable (password e codice, e il
      // divieto per i ruoli con il secondo fattore obbligatorio): vietato, serve un altro amministratore
      if (u.id === s.principal.userId) throw new AppError(409, 'CANNOT_RESET_SELF', 'Non puoi azzerare il tuo secondo fattore: chiedi a un altro amministratore');
      requireRecentAuth(s);
      if (!acc) return null;
      // giro 20 (T-218): per chi governa o amministra l'azzeramento è una richiesta che conferma una seconda persona
      // (giro 29: solo con il governo rigoroso degli accessi acceso)
      if ((isGovernanceRole(u.role) || acc.is_admin) && (await isStrictAccess(tx, s.principal.tenantId))) {
        const r = await propose(tx, s.principal, { kind: 'mfa_reset', target: { id: u.id, name: u.name, role: u.role, active: u.active }, rationale: null });
        return { tenantId: u.tenant_id as string, userId: u.id as string, pending: r.status === 'pending' ? r.proposal : null };
      }
      await svc.clearMfa(tx, u.id);
      const closed = await svc.revokeAllSessions(tx, u.id, 'mfa_reset');
      // giro 22 (T-228): l'azzeramento resta registrato come anello, ma da solo NON conta come origine (non dà l'accesso:
      // la password resta della persona); conta se entro 72 ore lo stesso attore compie un atto che dà il controllo
      await recordOrigin(tx, u.id, s.principal.userId, 'mfa_reset');
      await audit(tx, s, u.id, 'auth.mfa_reset', `Secondo fattore di ${u.name} azzerato dall’amministratore; sessioni chiuse: ${closed}`, { sessionsClosed: closed });
      await notifyCredentialChange(tx, s.principal.tenantId, u.id, 'mfa_reset'); // T-222: avviso alla persona, sempre
      return { tenantId: u.tenant_id as string, userId: u.id as string, pending: null };
    });
    if (target_?.pending) {
      security?.later(req, { kind: 'auth.role_proposed', tenantId: target_.tenantId, userId: s.principal.userId });
      return reply.status(202).send({ status: 'pending_confirmation', proposal: target_.pending });
    }
    if (target_) security?.later(req, { kind: 'auth.mfa_reset', tenantId: target_.tenantId, userId: target_.userId });
    return reply.status(204).send();
  });

  /* ------------------------------------------------------------------ giro 29: opzione «Governo rigoroso degli accessi» */

  const accessModeBody = z.object({ strict: z.boolean(), rationale: z.string().trim().max(2000).optional() }).strict();

  /** Stato dell'opzione (amministratori degli accessi e vertice) con l'eventuale proposta di spegnimento. */
  app.get('/access-governance', async (req) => {
    const s = requireConfirmerSession(req);
    return withTenant(db, s.principal.tenantId, (tx) => accessGovernanceState(tx, s.principal.tenantId, s.principal.userId));
  });

  /**
   * Cambia l'opzione. Accenderla: un amministratore, subito (200). Spegnerla: proposta (202) che conferma una seconda
   * persona con le regole rigorose; già nello stato chiesto → 200 senza cambiamenti.
   */
  app.put('/access-governance', async (req, reply) => {
    const s = requireAdmin(req);
    requireRecentAuth(s);
    const b = parse(accessModeBody, req.body ?? {});
    // giro 31 (R30-3, R30-4): scadenze e decadenze in una transazione propria, prima dell'atto
    if (!b.strict) await withTenant(db, s.principal.tenantId, (tx) => housekeepOffProposals(tx, s.principal.tenantId));
    const out = await withTenant(db, s.principal.tenantId, async (tx) => {
      if (b.strict) {
        const changed = await enableStrictAccess(tx, s.principal);
        return { status: 200, changed, proposal: null, state: await accessGovernanceState(tx, s.principal.tenantId, s.principal.userId) };
      }
      const proposal = await proposeStrictOff(tx, s.principal, b.rationale?.trim() || null);
      return { status: proposal ? 202 : 200, changed: false, proposal, state: await accessGovernanceState(tx, s.principal.tenantId, s.principal.userId) };
    });
    security?.later(req, { kind: b.strict ? (out.changed ? 'access.strict_enabled' : 'access.strict_unchanged') : out.proposal ? 'access.strict_off_proposed' : 'access.strict_unchanged', tenantId: s.principal.tenantId, userId: s.principal.userId });
    reply.status(out.status);
    return out.status === 202 ? { status: 'pending_confirmation', proposal: out.proposal, ...out.state } : { status: out.changed ? 'applied' : 'unchanged', ...out.state };
  });

  /** Conferma della seconda persona (o liberazione dopo l'attesa da chi l'ha proposta): spegne l'opzione. */
  app.post('/access-governance/proposals/:id/confirm', async (req) => {
    const s = requireConfirmerSession(req);
    requireConfirmerMfa(s);
    requireRecentAuth(s);
    const b = parse(decisionBody, req.body ?? {});
    const id = pathId((req.params as { id: string }).id, 'Proposta');
    // giro 31 (R30-3): la scadenza si registra prima, in una transazione che l'errore della conferma non annulla
    await withTenant(db, s.principal.tenantId, (tx) => housekeepOffProposals(tx, s.principal.tenantId));
    const out = await withTenant(db, s.principal.tenantId, async (tx) => {
      const r = await confirmStrictOff(tx, s.principal, id, b.rationale ?? null);
      return { ...r, state: await accessGovernanceState(tx, s.principal.tenantId, s.principal.userId) };
    });
    security?.later(req, { kind: 'access.strict_disabled', tenantId: s.principal.tenantId, userId: s.principal.userId });
    return { proposal: out.view, proposalsLapsed: out.lapsed, handoverTasksCancelled: out.tasksCancelled, ...out.state };
  });

  /** Respinta (seconda persona ammessa) o annullata (chi l'ha proposta). */
  const closeOff = async (req: FastifyRequest, s: SessionCtx) => {
    requireRecentAuth(s);
    const b = parse(decisionBody, req.body ?? {});
    const id = pathId((req.params as { id: string }).id, 'Proposta');
    await withTenant(db, s.principal.tenantId, (tx) => housekeepOffProposals(tx, s.principal.tenantId));
    const view = await withTenant(db, s.principal.tenantId, (tx) => closeStrictOff(tx, s.principal, id, b.rationale ?? null));
    security?.later(req, { kind: view.status === 'cancelled' ? 'access.strict_off_cancelled' : 'access.strict_off_rejected', tenantId: s.principal.tenantId, userId: s.principal.userId });
    return { proposal: view };
  };
  app.post('/access-governance/proposals/:id/reject', async (req) => closeOff(req, requireConfirmerSession(req)));
  app.post('/access-governance/proposals/:id/cancel', async (req) => closeOff(req, requireAdmin(req)));
}
