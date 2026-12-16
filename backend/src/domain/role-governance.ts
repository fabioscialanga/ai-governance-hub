/**
 * Giro 19, T-210 — RUOLI DI GOVERNO E DI CONTROLLO in due persone (punto unico).
 *
 * Ruoli di governo e di controllo: CAIO, vertice, Compliance, auditor; e il flag di amministratore degli accessi.
 * 1. Creazione, nomina e revoca: PROPOSTA di un amministratore, CONFERMA di una seconda persona ammessa — un altro
 *    amministratore o un membro del vertice; mai chi propone, mai la persona interessata (anche nel database: CHECK).
 *    Se nel tenant non c'è una seconda persona ammessa, la nomina vale subito ma con un PERIODO DI ATTESA
 *    (`ROLE_WAITING_HOURS`, 72 ore): in quel tempo la persona non prende decisioni di riduzione né approva (è parte in
 *    causa di ogni decisione, motivo «nel periodo di attesa della nomina») e chi ha un ruolo di governo è avvisato.
 *    `npm run create-admin` resta la via del primo avvio.
 * 2. PARTE IN CAUSA EREDITATA: chi è stato creato, invitato o nominato a un ruolo di governo da una persona (chi propone
 *    e chi conferma) non decide sugli oggetti in cui quella persona è parte in causa, per `ROLE_INHERIT_MONTHS` mesi
 *    (12) e mai sulle decisioni già aperte al momento della nomina. Sta nel punto unico (`policy.ts`, parti in causa di
 *    ogni regola) con il motivo leggibile («nominato da X il …»).
 * 3. L'INVITO di un ruolo di governo non torna mai a chi invita: finché la piattaforma non invia e-mail il collegamento
 *    si mostra solo a chi conferma, una volta, con un evento. Senza una seconda persona (periodo di attesa) lo riceve chi
 *    propone: è l'unica persona dell'organizzazione con un accesso, come al primo avvio.
 * 4. Avvisi e traccia: ogni proposta, nomina o revoca di un ruolo di governo e ogni cambio del flag di amministratore →
 *    evento di sicurezza (rotta), voce nel registro e avviso al vertice e agli altri CAIO. Un cambio seguito dal ritorno
 *    al ruolo precedente entro `ROLE_PINGPONG_DAYS` giorni (30) → avviso urgente al vertice. Una decisione presa da chi
 *    ha il ruolo da meno di `ROLE_RECENT_DAYS` giorni (30) porta l'annotazione «ha questo ruolo dal …, nominato da …».
 * 5. ULTIMI: togliere l'ultimo membro del vertice o l'ultimo auditor non è bloccato, ma serve `acknowledgeUncovered`
 *    dopo l'avviso (409 LAST_OF_ROLE_WARNING) che dice che cosa resta scoperto.
 * 6. Tetto agli inviti: per amministratore (`INVITE_LIMIT_PER_ADMIN_HOUR`, 10 l'ora) e per tenant
 *    (`INVITE_LIMIT_PER_TENANT_DAY`, 50 al giorno) → 429 INVITE_RATE_LIMITED.
 */
import { sql } from 'drizzle-orm';
import { NOT_READY } from './account-ready.js';
import type { Principal } from '../auth/types.js';
import type { Executor, Tx } from '../db/client.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { AppError, conflict, forbidden, notFound } from '../errors.js';
import { now } from '../util/clock.js';
import { changeRole, assertRoleChangeAllowed, ROLE_TEXT, type Role, type RoleChangeResult } from './role-change.js';
import { handOverCredentials, credentialsNote, type HandoverResult } from './credential-handover.js';
import { ancestors, descendants, expandWithEdges, linkedByOrigin, loadOriginEdges, type OriginKind } from './origins.js';
import { cachedRead } from '../db/read-cache.js';
import { userNames } from './compliance.js';
import { isStrictAccess, DIRECT_TEXT } from './strict-access.js';

const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
export const GOVERNANCE_ROLES = ['caio', 'board', 'compliance', 'auditor'] as const;
export const isGovernanceRole = (r: string | null | undefined) => !!r && (GOVERNANCE_ROLES as readonly string[]).includes(r);
// giro 22: mai sotto 24 ore (minimo tecnico controllato anche dal database, agh_record_appointment)
export const ROLE_WAITING_HOURS = Math.max(24, num(process.env.ROLE_WAITING_HOURS, 72));
export const ROLE_INHERIT_MONTHS = num(process.env.ROLE_INHERIT_MONTHS, 12);
export const ROLE_RECENT_DAYS = num(process.env.ROLE_RECENT_DAYS, 30);
export const ROLE_PINGPONG_DAYS = num(process.env.ROLE_PINGPONG_DAYS, 30);
export const INVITE_LIMIT_PER_ADMIN_HOUR = num(process.env.INVITE_LIMIT_PER_ADMIN_HOUR, 10);
export const INVITE_LIMIT_PER_TENANT_DAY = num(process.env.INVITE_LIMIT_PER_TENANT_DAY, 50);
/** giro 20 (debito): una proposta non decisa scade dopo questi giorni (evento e avviso a chi l'ha fatta). */
export const ROLE_PROPOSAL_EXPIRY_DAYS = num(process.env.ROLE_PROPOSAL_EXPIRY_DAYS, 14);
/**
 * giro 20 (T-217): la modalità «nessuna seconda persona» vale solo se negli ultimi `SECOND_PERSON_LOOKBACK_DAYS` giorni
 * (90) non c'è stata nell'organizzazione una seconda persona ammessa (amministratore o vertice non legato per origine).
 */
export const SECOND_PERSON_LOOKBACK_DAYS = num(process.env.SECOND_PERSON_LOOKBACK_DAYS, 90);
/**
 * giro 20 (debito): chi conferma una proposta deve avere il secondo fattore attivo e un'autenticazione recente (con il
 * secondo fattore). Acceso SEMPRE, in ogni ambiente (decisione giro 20); si spegne solo con
 * `ROLE_CONFIRM_REQUIRE_MFA=false` esplicito.
 */
export const roleConfirmRequiresMfa = () => process.env.ROLE_CONFIRM_REQUIRE_MFA !== 'false';
/** Proposte sulle CREDENZIALI di un account di governo o amministratore (T-218). */
export const CREDENTIAL_KINDS: readonly ProposalKind[] = ['invite', 'mfa_reset'];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const rowsOf = <T = Record<string, unknown>>(r: unknown) => (r as { rows: T[] }).rows;
const fmtDay = (d: Date) => d.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', year: 'numeric' });
const fmtTime = (d: Date) => d.toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

export type ProposalKind = 'create' | 'role' | 'admin' | 'invite' | 'mfa_reset' | 'disable' | 'enable';
export type Person = { id: string; name: string; role: string; active: boolean };
export type ProposalRow = {
  id: string; kind: ProposalKind; target_user_id: string; from_role: string | null; to_role: string | null; admin_to: boolean | null;
  rationale: string | null; uncovered_ack: boolean; proposed_by: string; proposed_at: Date; status: string; decided_by: string | null; decided_at: Date | null;
  release_at: Date | null; released_to: string | null; decision_rationale?: string | null;
};

/** Il cambio tocca un ruolo di governo o il flag di amministratore? (allora servono due persone) */
export function needsTwoPeople(kind: ProposalKind, from: string | null, to: string | null): boolean {
  if (kind === 'admin') return true;
  if (kind === 'invite' || kind === 'mfa_reset') return isGovernanceRole(from);
  return isGovernanceRole(from) || isGovernanceRole(to);
}

/**
 * Seconde persone ammesse a confermare: amministratori attivi o membri del vertice; mai chi propone né la persona
 * interessata, mai chi è in attesa; giro 20 (T-216/T-218): mai chi è legato per ORIGINE (a catena, in un verso o
 * nell'altro) a chi propone o alla persona interessata.
 */
export async function confirmersOf(db: Executor, tenantId: string, proposerId: string, targetId: string): Promise<Person[]> {
  const at = now();
  const list = rowsOf<Person>(
    await db.execute(sql`
      select u.id, u.name, u.role::text as role, u.active from users u left join auth_accounts a on a.user_id = u.id
      where u.tenant_id = ${tenantId} and u.active and u.id <> ${proposerId} and u.id <> ${targetId}
        and ((a.is_admin and a.disabled_at is null) or u.role = 'board')
        and not ${NOT_READY}
        and not exists (select 1 from role_appointments r where r.tenant_id = u.tenant_id and r.user_id = u.id and r.waiting_until > ${at.toISOString()}::timestamptz)
      order by u.name, u.id`),
  );
  if (!list.length) return list;
  const edges = await loadOriginEdges(db, tenantId, { forConfirm: true });
  return list.filter((c) => !linkedByOrigin(edges, c.id, proposerId, at) && !linkedByOrigin(edges, c.id, targetId, at));
}

/**
 * Giro 26 (T-234 a): seconde persone ATTIVE dell'organizzazione oltre a chi propone e alla persona interessata, anche se
 * legate o in attesa. Se ce n'è almeno una, una proposta senza chi possa confermarla resta in attesa: il periodo di
 * attesa («nessuna seconda persona») vale solo quando non esiste davvero nessun altro con titolo a confermare.
 */
export async function otherSecondPersons(db: Executor, tenantId: string, proposerId: string, targetId: string): Promise<{ id: string; name: string }[]> {
  return rowsOf<{ id: string; name: string }>(
    await db.execute(sql`
      select u.id, u.name from users u left join auth_accounts a on a.user_id = u.id
      where u.tenant_id = ${tenantId} and u.active and u.id <> ${proposerId} and u.id <> ${targetId}
        and ((a.is_admin and a.disabled_at is null) or u.role = 'board')
      order by u.name, u.id`),
  );
}

/** La persona è oggi una possibile seconda persona (amministratore attivo o membro del vertice attivo). */
async function isSecondPerson(db: Executor, tenantId: string, userId: string): Promise<boolean> {
  const [r] = rowsOf<{ ok: boolean }>(
    await db.execute(sql`select (u.active and (u.role = 'board' or (a.is_admin and a.disabled_at is null))) as ok from users u left join auth_accounts a on a.user_id = u.id where u.tenant_id = ${tenantId} and u.id = ${userId}`),
  );
  return !!r?.ok;
}

/**
 * T-217: c'è stata negli ultimi `SECOND_PERSON_LOOKBACK_DAYS` giorni una seconda persona ammessa (oltre a chi propone
 * e alla persona interessata, non legata a loro per origine)? Disattivata, uscita dal vertice o dal flag, o nel periodo
 * di attesa. Se sì, la modalità «nessuna seconda persona» NON si apre: la proposta resta in attesa.
 */
export async function recentSecondPerson(db: Executor, tenantId: string, proposerId: string, targetId: string): Promise<{ id: string; name: string; why: string } | null> {
  const at = now();
  const since = new Date(at.getTime() - SECOND_PERSON_LOOKBACK_DAYS * DAY).toISOString();
  const rows = rowsOf<{ id: string; name: string; why: string }>(
    await db.execute(sql`
      select u.id, u.name, 'disattivata il ' || to_char(a.disabled_at at time zone 'Europe/Rome', 'DD/MM/YYYY') as why
        from users u join auth_accounts a on a.user_id = u.id
       where u.tenant_id = ${tenantId} and (u.role = 'board' or a.is_admin) and a.disabled_at > ${since}::timestamptz
      union all
      select u.id, u.name, 'ha lasciato il vertice o l’amministrazione il ' || to_char(r.appointed_at at time zone 'Europe/Rome', 'DD/MM/YYYY')
        from role_appointments r join users u on u.id = r.user_id
       where r.tenant_id = ${tenantId} and r.appointed_at > ${since}::timestamptz
         and ((r.previous_role = 'board' and r.role <> 'board') or (coalesce(r.previous_admin, false) and not coalesce(r.is_admin, false)))
      union all
      select u.id, u.name, 'ha lasciato il vertice o l’amministrazione il ' || to_char(e.occurred_at at time zone 'Europe/Rome', 'DD/MM/YYYY')
        from audit_events e join users u on u.id = e.entity_id
       where e.tenant_id = ${tenantId} and e.occurred_at > ${since}::timestamptz and e.action in ('db.role_or_admin_changed', 'user.role_changed')
         and (e.before->>'role' = 'board' or e.before->>'isAdmin' = 'true')
      union all
      select u.id, u.name, 'è nel periodo di attesa della nomina' from users u join role_appointments r on r.user_id = u.id
       where u.tenant_id = ${tenantId} and u.active and r.waiting_until > ${at.toISOString()}::timestamptz`),
  ).filter((r) => r.id !== proposerId && r.id !== targetId);
  // giro 27: chi chiede ha disattivato DA SOLA (senza la conferma di un'altra persona) una seconda persona ancora
  // disattivata: conta senza limite di tempo, anche se è legata (l'ha tolta di mezzo lei)
  const mine = await disabledAloneBy(db, tenantId, proposerId);
  const own = mine.find((r) => r.id !== targetId);
  if (own) return own;
  if (!rows.length) return null;
  const edges = await loadOriginEdges(db, tenantId, { forConfirm: true });
  return rows.find((r) => !linkedByOrigin(edges, r.id, proposerId, at) && !linkedByOrigin(edges, r.id, targetId, at)) ?? null;
}

/**
 * Giro 27: seconde persone (vertice o amministratori) oggi disattivate, la cui ultima disattivazione l'ha fatta
 * `actorId` senza la conferma di un'altra persona (unilaterale prima del giro 27, o liberata dopo l'attesa).
 */
export async function disabledAloneBy(db: Executor, tenantId: string, actorId: string): Promise<{ id: string; name: string; why: string }[]> {
  return rowsOf<{ id: string; name: string; why: string }>(
    await db.execute(sql`
      select u.id, u.name, 'disattivata da chi propone senza la conferma di un’altra persona il ' || to_char(e.occurred_at at time zone 'Europe/Rome', 'DD/MM/YYYY') as why
        from users u join auth_accounts a on a.user_id = u.id
        join lateral (select e.actor_id, e.occurred_at, e.after from audit_events e where e.tenant_id = u.tenant_id and e.entity_id = u.id and e.action = 'auth.user_disabled' order by e.occurred_at desc limit 1) e on true
       where u.tenant_id = ${tenantId} and a.disabled_at is not null and (u.role = 'board' or a.is_admin)
         and coalesce(e.after->>'requestedBy', e.actor_id::text) = ${actorId}::text and coalesce(e.after->>'via', 'alone') not in ('two_person', 'direct')`),
  );
}

/** Debito del giro 19: le proposte non decise scadono dopo `ROLE_PROPOSAL_EXPIRY_DAYS` giorni (evento e avviso). */
export async function expireProposals(tx: Tx, tenantId: string): Promise<number> {
  const limit = new Date(now().getTime() - ROLE_PROPOSAL_EXPIRY_DAYS * DAY).toISOString();
  const old = rowsOf<ProposalRow & { target_name: string }>(
    await tx.execute(sql`select p.*, t.name as target_name from role_proposals p join users t on t.id = p.target_user_id
      where p.tenant_id = ${tenantId} and p.status = 'pending' and p.proposed_at < ${limit}::timestamptz for update of p skip locked`),
  );
  for (const p of old) {
    await tx.execute(sql`update role_proposals set status = 'expired', decided_at = now(), decision_rationale = ${`Scaduta dopo ${ROLE_PROPOSAL_EXPIRY_DAYS} giorni senza decisione`} where tenant_id = ${tenantId} and id = ${p.id} and status = 'pending'`);
    const what = changeText(p.kind, p.target_name, p.from_role, p.to_role, p.admin_to);
    await recordEvent(tx, null, tenantId, {
      action: 'role.proposal_expired', entityType: 'user', entityId: p.target_user_id, systemId: null,
      summary: `Proposta scaduta dopo ${ROLE_PROPOSAL_EXPIRY_DAYS} giorni senza decisione: ${what}`.slice(0, 1000),
      before: { proposalId: p.id, status: 'pending' }, after: { proposalId: p.id, status: 'expired' },
    });
    await enqueueNotification(tx, tenantId, {
      userIds: [p.proposed_by], event: 'role.proposal_expired', title: `Proposta scaduta senza decisione: ${what}`.slice(0, 300),
      body: `Nessuno l’ha confermata o respinta in ${ROLE_PROPOSAL_EXPIRY_DAYS} giorni. Se serve ancora, falla di nuovo.`, link: null,
    });
  }
  return old.length;
}

/** Chi riceve gli avvisi di governo: il vertice e i CAIO attivi (tranne chi è indicato). */
async function governanceWatchers(db: Executor, tenantId: string, except: string[]): Promise<string[]> {
  // giro 30 (R28-4): anche Compliance e auditor sanno delle nomine (in entrambe le modalità)
  return rowsOf<{ id: string }>(await db.execute(sql`select id from users where tenant_id = ${tenantId} and active and role in ('board', 'caio', 'compliance', 'auditor') order by id`))
    .map((r) => r.id)
    .filter((id) => !except.includes(id));
}

const nameOf = async (db: Executor, tenantId: string, id: string | null) =>
  id ? rowsOf<{ name: string }>(await db.execute(sql`select name from users where tenant_id = ${tenantId} and id = ${id}`))[0]?.name ?? 'una persona' : 'una persona';

/** Che cosa cambia, in parole. */
export function changeText(kind: ProposalKind, target: string, from: string | null, to: string | null, adminTo: boolean | null): string {
  if (kind === 'admin') return adminTo ? `dare a ${target} l’amministrazione degli accessi` : `togliere a ${target} l’amministrazione degli accessi`;
  if (kind === 'create') return `aggiungere ${target} con il ruolo ${ROLE_TEXT[to ?? ''] ?? to}`;
  if (kind === 'invite') return `mandare a ${target} (${ROLE_TEXT[from ?? ''] ?? from}) un nuovo collegamento di accesso`;
  if (kind === 'mfa_reset') return `azzerare il secondo fattore di ${target} (${ROLE_TEXT[from ?? ''] ?? from})`;
  if (kind === 'disable') return `disattivare l’accesso di ${target} (${ROLE_TEXT[from ?? ''] ?? from})`;
  if (kind === 'enable') return `riattivare l’accesso di ${target} (${ROLE_TEXT[from ?? ''] ?? from})`;
  return `portare ${target} dal ruolo ${ROLE_TEXT[from ?? ''] ?? from} al ruolo ${ROLE_TEXT[to ?? ''] ?? to}`;
}

/**
 * Regola 5: togliere l'ultimo membro del vertice o l'ultimo auditor. Non è bloccato, ma serve la conferma esplicita
 * (`acknowledgeUncovered`) dopo l'avviso che dice che cosa resta scoperto.
 */
export async function lastOfRoleWarning(db: Executor, tenantId: string, u: Person, leaving: boolean, ack: boolean | undefined): Promise<string | null> {
  if (!leaving || !['board', 'auditor'].includes(u.role) || !u.active) return null;
  const [{ n }] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from users where tenant_id = ${tenantId} and active and role = ${u.role}::user_role and id <> ${u.id}`));
  if (n > 0) return null;
  const uncovered =
    u.role === 'board'
      ? 'nessuno potrà decidere come riserva quando nessun CAIO è ammesso, confermare le nomine come seconda persona (resta un altro amministratore, se c’è) né ricevere le relazioni e gli avvisi del vertice'
      : 'nessuna verifica indipendente potrà essere condotta né proseguire (quelle aperte si sospendono), nessun rilievo potrà essere verificato da un auditor';
  const text = `${u.name} è l’ultimo ${u.role === 'board' ? 'membro del vertice' : 'auditor'} attivo: se procedi ${uncovered}.`;
  if (ack) return text;
  throw conflict('LAST_OF_ROLE_WARNING', `${text} Per procedere conferma con «acknowledgeUncovered»: true.`, { role: u.role, uncovered });
}

/** Regola 6: tetto agli inviti (per amministratore e per tenant), letto dal registro. */
export async function assertInviteRate(db: Executor, tenantId: string, adminId: string): Promise<void> {
  const at = now();
  const hourAgo = new Date(at.getTime() - HOUR).toISOString();
  const dayAgo = new Date(at.getTime() - DAY).toISOString();
  const [r] = rowsOf<{ mine: number; all: number }>(
    await db.execute(sql`
      select count(*) filter (where actor_id = ${adminId} and occurred_at > ${hourAgo}::timestamptz)::int as mine,
             count(*)::int as "all"
      from audit_events where tenant_id = ${tenantId} and occurred_at > ${dayAgo}::timestamptz
        and (action = 'auth.invite_issued' or (action = 'role.proposed' and after->>'kind' in ('create', 'invite')))`),
  );
  if (r.mine >= INVITE_LIMIT_PER_ADMIN_HOUR) {
    throw new AppError(429, 'INVITE_RATE_LIMITED', `Hai già generato ${INVITE_LIMIT_PER_ADMIN_HOUR} inviti o proposte nell’ultima ora: riprova più tardi`, { scope: 'admin', limit: INVITE_LIMIT_PER_ADMIN_HOUR, windowHours: 1 });
  }
  if (r.all >= INVITE_LIMIT_PER_TENANT_DAY) {
    throw new AppError(429, 'INVITE_RATE_LIMITED', `L’organizzazione ha già generato ${INVITE_LIMIT_PER_TENANT_DAY} inviti o proposte nelle ultime 24 ore: riprova domani`, { scope: 'tenant', limit: INVITE_LIMIT_PER_TENANT_DAY, windowHours: 24 });
  }
}

/** Controlli del flag di amministratore, in entrambe le modalità (giro 29: resta sempre almeno un amministratore attivo). */
export async function assertAdminChange(tx: Executor, tenantId: string, target: Person, adminTo: boolean): Promise<void> {
  const [acc] = rowsOf<{ is_admin: boolean }>(await tx.execute(sql`select is_admin from auth_accounts where user_id = ${target.id}`));
  if (!acc) throw conflict('NO_ACCOUNT', `${target.name} non ha ancora un accesso: invitala prima di darle l’amministrazione`);
  if (!!acc.is_admin === adminTo) throw conflict('ADMIN_UNCHANGED', adminTo ? `${target.name} amministra già gli accessi` : `${target.name} non amministra gli accessi`);
  if (!adminTo) {
    const [{ n }] = rowsOf<{ n: number }>(await tx.execute(sql`select count(*)::int as n from auth_accounts a join users u on u.id = a.user_id where u.tenant_id = ${tenantId} and a.is_admin and a.disabled_at is null and u.active and u.id <> ${target.id}`));
    if (!n) throw conflict('LAST_ADMIN', `${target.name} è l’unico amministratore degli accessi: prima nominane un altro`);
  }
}

export type ProposeInput = { kind: ProposalKind; target: Person; toRole?: Role | null; adminTo?: boolean | null; rationale: string | null; acknowledgeUncovered?: boolean };
export type ApplyResult = { appointmentId: string; waitingUntil: string | null; roleChange: RoleChangeResult | null; credentialHandover?: HandoverResult | null };
export type ProposeResult =
  | { status: 'pending'; proposal: Awaited<ReturnType<typeof proposalView>> }
  | { status: 'applied'; waitingUntil: string | null; result: ApplyResult | null; noSecondPerson: true };

/**
 * Tutti gli avvisi di governo e di amministrazione: vertice, CAIO, Compliance, auditor (giro 30, R28-4) e
 * amministratori attivi (tranne chi è indicato).
 */
export async function governanceGroup(db: Executor, tenantId: string, except: string[]): Promise<string[]> {
  return rowsOf<{ id: string }>(
    await db.execute(sql`select u.id from users u left join auth_accounts a on a.user_id = u.id where u.tenant_id = ${tenantId} and u.active and (u.role in ('board', 'caio', 'compliance', 'auditor') or (a.is_admin and a.disabled_at is null)) order by u.id`),
  )
    .map((r) => r.id)
    .filter((id) => !except.includes(id));
}

/**
 * Proposta di un amministratore (punto unico).
 * - Con una seconda persona ammessa → proposta in attesa (avviso a chi può confermare, al vertice e agli altri CAIO).
 * - Senza, ma con una seconda persona ammessa negli ultimi 90 giorni, o se la persona interessata è essa stessa una
 *   possibile seconda persona (T-217) → la proposta RESTA in attesa finché qualcuno può confermarla (`waitingFor`).
 * - Senza seconda persona da 90 giorni: un cambio di ruolo o di flag vale subito con il periodo di attesa; una
 *   proposta sulle CREDENZIALI (T-218) resta in attesa `ROLE_WAITING_HOURS` ore, con avviso urgente alla persona
 *   interessata (che può annullarla) e a tutto il gruppo di governo; dopo, chi ha proposto può liberarla e diventa
 *   origine dell'account.
 */
export async function propose(tx: Tx, actor: Principal, i: ProposeInput): Promise<ProposeResult> {
  const tenantId = actor.tenantId;
  await expireProposals(tx, tenantId);
  const from = i.kind === 'create' ? null : i.target.role;
  const to = i.kind === 'admin' || i.kind === 'invite' || i.kind === 'mfa_reset' || i.kind === 'disable' || i.kind === 'enable' ? i.target.role : i.toRole ?? null;
  if (i.kind === 'role' && to) await assertRoleChangeAllowed(tx, tenantId, i.target, to as Role);
  if (i.kind === 'role' && to && to !== from) await lastOfRoleWarning(tx, tenantId, i.target, true, i.acknowledgeUncovered);
  if (i.kind === 'admin') await assertAdminChange(tx, tenantId, i.target, !!i.adminTo);
  const pending = rowsOf(await tx.execute(sql`select 1 from role_proposals where tenant_id = ${tenantId} and target_user_id = ${i.target.id} and status = 'pending'`));
  if (pending.length) throw conflict('ROLE_PROPOSAL_PENDING', `C’è già una proposta in attesa per ${i.target.name}: confermala, respingila o annullala prima`);
  const confirmers = await confirmersOf(tx, tenantId, actor.userId, i.target.id);
  const what = changeText(i.kind, i.target.name, from, to, i.adminTo ?? null);
  const actorName = await nameOf(tx, tenantId, actor.userId);
  // giro 27: la disattivazione di chi governa senza nessun'altra persona con titolo vale dopo l'attesa (come le credenziali)
  // giro 28 (T-237): anche la riattivazione di chi governa o amministra
  const credential = CREDENTIAL_KINDS.includes(i.kind) || i.kind === 'disable' || i.kind === 'enable';
  let releaseAt: Date | null = null;
  let blockedWhy: string | null = null;
  if (!confirmers.length) {
    const recent = await recentSecondPerson(tx, tenantId, actor.userId, i.target.id);
    const targetIsSecond = await isSecondPerson(tx, tenantId, i.target.id);
    const others = await otherSecondPersons(tx, tenantId, actor.userId, i.target.id);
    if (others.length) blockedWhy = `${others.map((o) => o.name).join(', ')} ${others.length === 1 ? 'è una seconda persona attiva ma è legata' : 'sono seconde persone attive ma sono legate'} per origine a chi propone o alla persona interessata, oppure ${others.length === 1 ? 'aspetta' : 'aspettano'} il collegamento nuovo`;
    else if (recent) blockedWhy = `${recent.name} (${recent.why}) era una seconda persona ammessa negli ultimi ${SECOND_PERSON_LOOKBACK_DAYS} giorni`;
    else if (targetIsSecond && i.kind !== 'disable' && i.kind !== 'enable') blockedWhy = `${i.target.name} è l’unica altra persona che potrebbe confermare e non conferma ciò che la riguarda`;
    else if (credential) releaseAt = new Date(now().getTime() + ROLE_WAITING_HOURS * HOUR);
    else {
      const result = await applyChange(tx, actor, { kind: i.kind, target: i.target, from, to, adminTo: i.adminTo ?? null, rationale: i.rationale, proposalId: null, appointedBy: [actor.userId], via: 'waiting_period' });
      return { status: 'applied', waitingUntil: result.waitingUntil, result, noSecondPerson: true };
    }
  }
  const [p] = rowsOf<{ id: string }>(
    await tx.execute(sql`
      insert into role_proposals (tenant_id, kind, target_user_id, from_role, to_role, admin_to, rationale, uncovered_ack, proposed_by, release_at, proposed_at)
      values (${tenantId}, ${i.kind}, ${i.target.id}, ${from}, ${to}, ${i.adminTo ?? null}, ${i.rationale}, ${!!i.acknowledgeUncovered}, ${actor.userId}, ${releaseAt ? releaseAt.toISOString() : null}::timestamptz,
              ${now().toISOString()}::timestamptz) returning id`),
  );
  const how = confirmers.length
    ? `Serve la conferma di una seconda persona (${confirmers.map((c) => c.name).join(', ')})`
    : blockedWhy
      ? `Nessuno può confermare ora: ${blockedWhy}. Resta in attesa finché un amministratore o un membro del vertice può confermarla`
      : `Nessuna seconda persona nell’organizzazione: attesa fino al ${fmtTime(releaseAt!)}, la persona interessata può annullarla`;
  await recordEvent(tx, actor, tenantId, {
    action: 'role.proposed',
    entityType: 'user',
    entityId: i.target.id,
    systemId: null,
    summary: `Proposta di ${actorName}: ${what}. ${how}`.slice(0, 1000),
    rationale: i.rationale,
    before: from ? { role: from } : null,
    after: { proposalId: p.id, kind: i.kind, toRole: to, adminTo: i.adminTo ?? null, confirmers: confirmers.map((c) => c.id), releaseAt: releaseAt?.toISOString() ?? null, blocked: !!blockedWhy },
  });
  if (confirmers.length) {
    const cred = i.kind === 'role' || i.kind === 'admin' ? await credentialsNote(tx, tenantId, i.target.id, gainsOfProposal({ kind: i.kind, from_role: from, to_role: to, admin_to: i.adminTo ?? null })) : null;
    await enqueueNotification(tx, tenantId, {
      userIds: confirmers.map((c) => c.id),
      event: 'role.proposed',
      title: `Da confermare: ${actorName} propone di ${what}`.slice(0, 300),
      body: `Le nomine e le revoche dei ruoli di governo e di controllo, l’amministrazione degli accessi e le credenziali di chi governa valgono solo con la conferma di una seconda persona. ${cred ? `${cred.sentence} ` : ''}Conferma o respingi da «Persone e accessi».`.slice(0, 2000),
      urgent: true,
      link: null,
    });
  }
  if (releaseAt) {
    // T-218: nessuna terza persona — avviso urgente alla persona interessata e a tutto il gruppo di governo
    await enqueueNotification(tx, tenantId, {
      userIds: [i.target.id],
      event: 'role.credential_reset_requested',
      title: `${actorName} ha chiesto di ${what}`.slice(0, 300),
      body: i.kind === 'disable'
        ? `Non c’è una seconda persona che possa confermare: la disattivazione resta ferma fino al ${fmtTime(releaseAt)}. Se non sei d’accordo, annullala da «Il mio accesso» (un clic) e avvisa il vertice.`
        : `Non c’è una seconda persona che possa confermare: la richiesta resta ferma fino al ${fmtTime(releaseAt)}. Se non l’hai chiesta tu, annullala subito da «Il mio accesso» (un clic) e avvisa il vertice.`,
      urgent: true,
      link: null,
    });
  }
  const watchers = (releaseAt || blockedWhy ? await governanceGroup(tx, tenantId, [actor.userId, i.target.id]) : await governanceWatchers(tx, tenantId, [actor.userId, i.target.id])).filter((id) => !confirmers.some((c) => c.id === id));
  if (watchers.length) {
    await enqueueNotification(tx, tenantId, {
      userIds: watchers,
      event: 'role.proposed',
      title: `${releaseAt ? 'Richiesta sulle credenziali senza seconda persona' : blockedWhy ? 'Proposta senza chi possa confermarla' : 'Proposta di nomina'}: ${actorName} propone di ${what}`.slice(0, 300),
      ...(releaseAt || blockedWhy ? { body: how, urgent: true } : {}),
      link: null,
    });
  }
  return { status: 'pending', proposal: await proposalView(tx, tenantId, p.id) };
}

/** Vista di una proposta (per elenchi e risposte). */
export async function proposalView(db: Executor, tenantId: string, id: string) {
  const [p] = rowsOf<ProposalRow & { target_name: string; proposer_name: string; decider_name: string | null }>(
    await db.execute(sql`
      select p.*, t.name as target_name, pr.name as proposer_name, d.name as decider_name from role_proposals p
      join users t on t.id = p.target_user_id join users pr on pr.id = p.proposed_by left join users d on d.id = p.decided_by
      where p.tenant_id = ${tenantId} and p.id = ${id}`),
  );
  if (!p) throw notFound('Proposta');
  const confirmers = p.status === 'pending' ? await confirmersOf(db, tenantId, p.proposed_by, p.target_user_id) : [];
  const releaseAt = p.release_at ? new Date(p.release_at) : null;
  const expiresAt = new Date(new Date(p.proposed_at).getTime() + ROLE_PROPOSAL_EXPIRY_DAYS * DAY);
  // T-217/T-218: senza chi possa confermare, la risposta dice in parole perché e che cosa fare
  let waitingFor: { reason: string; todo: string } | null = null;
  const { disablePendingFor, DISABLE_PENDING_TEXT } = await import('./strict-access.js');
  const suspended = p.status === 'pending' && (await disablePendingFor(db, tenantId, p.proposed_by));
  if (suspended) waitingFor = { reason: DISABLE_PENDING_TEXT, todo: 'Decidi prima la richiesta di disattivazione di chi ha proposto.' };
  else if (p.status === 'pending' && !confirmers.length) {
    waitingFor = releaseAt
      ? {
          reason: `Nessuna seconda persona può confermare: la richiesta resta ferma fino al ${fmtTime(releaseAt)} e la persona interessata è stata avvisata (può annullarla).`,
          todo: releaseAt.getTime() > now().getTime() ? 'Aspetta la fine dell’attesa, oppure nomina un secondo amministratore o un membro del vertice che possa confermare.' : 'L’attesa è finita: chi ha proposto può liberare il collegamento (diventa origine dell’account).',
        }
      : {
          reason: 'Oggi nessuna seconda persona ammessa può confermare (amministratore o membro del vertice attivo, diverso da chi propone e dalla persona interessata e non legato a loro per origine).',
          todo: 'Riattiva o nomina un amministratore degli accessi o un membro del vertice che possa confermare; la proposta resta in attesa e scade il ' + fmtDay(expiresAt) + '.',
        };
  }
  return {
    id: p.id,
    kind: p.kind,
    status: p.status as 'pending' | 'confirmed' | 'rejected' | 'cancelled' | 'expired' | 'released',
    userId: p.target_user_id,
    userName: p.target_name,
    fromRole: p.from_role,
    toRole: p.to_role,
    adminTo: p.admin_to,
    summary: changeText(p.kind, p.target_name, p.from_role, p.to_role, p.admin_to),
    rationale: p.rationale,
    proposedById: p.proposed_by,
    proposedByName: p.proposer_name,
    proposedAt: new Date(p.proposed_at).toISOString(),
    decidedById: p.decided_by,
    decidedByName: p.decider_name,
    decidedAt: p.decided_at ? new Date(p.decided_at).toISOString() : null,
    decisionRationale: p.decision_rationale ?? null,
    confirmers: confirmers.map((c) => ({ id: c.id, name: c.name })),
    releaseAt: releaseAt?.toISOString() ?? null,
    releasedToId: p.released_to,
    expiresAt: expiresAt.toISOString(),
    waitingFor,
    // giro 30 (R28-3): sospesa finché è aperta una richiesta di disattivazione di chi l'ha fatta
    suspended,
    // giro 25 (T-232, punto 2): da dove vengono le credenziali della persona e che cosa succede alla conferma
    credentials: await credentialsNote(db, tenantId, p.target_user_id, gainsOfProposal(p), { handoverInvite: p.kind === 'invite' || p.kind === 'create' }),
    // giro 27 (T-235): stato della consegna a conoscenza divisa nata da questa proposta (mai il codice)
    handover: await handoverState(db, p.id),
  };
}

/**
 * Giro 27 (T-235): chi ha il collegamento, chi ha (o riceve) il codice e a che punto è la consegna. `codeHolderId` dice
 * a chi guarda se tocca a lui leggere il codice (`POST /role-proposals/:id/activation-code`).
 */
export async function handoverState(db: Executor, proposalId: string) {
  const [t] = rowsOf<{ link_holder: string | null; code_via: string | null; code_holder_id: string | null; code_holder: string | null; code_shown_at: Date | null; code_failures: number; used_at: Date | null; revoked_at: Date | null; expires_at: Date }>(
    await db.execute(sql`
      select c.name as link_holder, t.code_via, t.code_holder_id, h.name as code_holder, t.code_shown_at, t.code_failures, t.used_at, t.revoked_at, t.expires_at
      from auth_tokens t left join users c on c.id = t.created_by left join users h on h.id = t.code_holder_id
      where t.proposal_id = ${proposalId} order by t.created_at desc limit 1`),
  );
  if (!t) return null;
  const status = t.used_at ? 'used' : t.revoked_at ? (t.code_failures >= ACTIVATION_CODE_MAX_FAILURES ? 'locked' : 'replaced') : new Date(t.expires_at).getTime() <= now().getTime() ? 'expired' : 'waiting';
  return {
    status: status as 'waiting' | 'used' | 'locked' | 'replaced' | 'expired',
    linkHolderName: t.link_holder,
    codeVia: (t.code_via ?? null) as 'proposer' | 'email' | null,
    codeHolderId: t.code_holder_id,
    codeHolderName: t.code_holder,
    codeShown: !!t.code_shown_at,
    codeFailures: t.code_failures,
    expiresAt: new Date(t.expires_at).toISOString(),
  };
}
/** Giro 27 (T-235): tentativi sbagliati del codice di attivazione prima che il collegamento si annulli. */
export const ACTIVATION_CODE_MAX_FAILURES = 5;

/** La proposta dà un ruolo di governo o l'amministrazione a una persona esistente? */
function gainsOfProposal(p: { kind: string; from_role: string | null; to_role: string | null; admin_to: boolean | null }): boolean {
  if (p.kind === 'admin') return !!p.admin_to;
  return p.kind === 'role' && isGovernanceRole(p.to_role) && p.to_role !== p.from_role;
}

export async function loadProposal(db: Executor, tenantId: string, id: string): Promise<ProposalRow> {
  const [p] = rowsOf<ProposalRow>(await db.execute(sql`select * from role_proposals where tenant_id = ${tenantId} and id = ${id}`));
  if (!p) throw notFound('Proposta');
  return p;
}

async function personOf(db: Executor, tenantId: string, id: string): Promise<Person> {
  const [u] = rowsOf<Person>(await db.execute(sql`select id, name, role::text as role, active from users where tenant_id = ${tenantId} and id = ${id}`));
  if (!u) throw notFound('Utente');
  return u;
}

async function proposerStillActive(db: Executor, tenantId: string, userId: string): Promise<boolean> {
  const [r] = rowsOf<{ ok: boolean }>(await db.execute(sql`select (u.active and a.disabled_at is null) as ok from users u left join auth_accounts a on a.user_id = u.id where u.tenant_id = ${tenantId} and u.id = ${userId}`));
  return !!r?.ok;
}

/**
 * Giro 28 (osservazione della riprova 27): le proposte in attesa fatte da una persona che viene disattivata decadono
 * (stato `cancelled`, motivo nel registro). Chiamata dalla disattivazione e, per sicurezza, dalla conferma.
 */
export async function lapseProposalsOf(tx: Tx, actor: Principal | null, tenantId: string, proposerId: string): Promise<number> {
  const rows = rowsOf<ProposalRow & { target_name: string }>(
    await tx.execute(sql`update role_proposals p set status = 'cancelled', decided_at = now(), decision_rationale = 'Decaduta: chi l’ha proposta non è più attivo'
      from users t where t.id = p.target_user_id and p.tenant_id = ${tenantId} and p.proposed_by = ${proposerId} and p.status = 'pending' returning p.*, t.name as target_name`),
  );
  // giro 31 (R30-4): anche la proposta di spegnimento del governo rigoroso decade (funzione del database)
  const { lapseGoneOffProposals } = await import('./strict-access.js');
  await lapseGoneOffProposals(tx, tenantId);
  for (const p of rows) {
    await recordEvent(tx, actor, tenantId, {
      action: 'role.proposal_lapsed', entityType: 'user', entityId: p.target_user_id, systemId: null,
      summary: `Proposta decaduta perché chi l’ha fatta non è più attivo: ${changeText(p.kind, p.target_name, p.from_role, p.to_role, p.admin_to)}`.slice(0, 1000),
      before: { proposalId: p.id, status: 'pending' }, after: { proposalId: p.id, status: 'cancelled' },
    });
  }
  return rows.length;
}

/**
 * Conferma della seconda persona: ricontrolla chi è ammesso ADESSO, applica il cambio e chiude la proposta.
 * T-218: una proposta sulle credenziali con attesa (nessuna terza persona) la LIBERA chi l'ha proposta, solo dopo
 * l'attesa e solo se ancora nessuno può confermare: diventa origine dell'account (`released`).
 */
export async function confirmProposal(tx: Tx, actor: Principal, id: string, rationale: string | null): Promise<{ proposal: ProposalRow; result: ApplyResult | null; released: boolean }> {
  const tenantId = actor.tenantId;
  await expireProposals(tx, tenantId);
  await tx.execute(sql`select 1 from role_proposals where tenant_id = ${tenantId} and id = ${id} for update`);
  const p = await loadProposal(tx, tenantId, id);
  if (p.status !== 'pending') throw conflict('ROLE_PROPOSAL_DECIDED', p.status === 'expired' ? 'La proposta è scaduta: se serve ancora, falla di nuovo' : 'La proposta è già stata decisa');
  if (actor.userId === p.target_user_id) throw forbidden('La persona interessata non conferma la propria nomina');
  // giro 28 (osservazione della riprova 27): la proposta di chi non è più attivo decade (non si conferma più)
  if (!(await proposerStillActive(tx, tenantId, p.proposed_by))) {
    throw conflict('ROLE_PROPOSER_GONE', 'Chi ha fatto questa proposta non è più attivo: la proposta è decaduta. Se serve ancora, la rifà un amministratore attivo');
  }
  // giro 30 (R28-3): con una richiesta di disattivazione in attesa per chi ha proposto, le sue proposte sono sospese
  const { disablePendingFor, DISABLE_PENDING_TEXT } = await import('./strict-access.js');
  if (await disablePendingFor(tx, tenantId, p.proposed_by)) throw conflict('ROLE_PROPOSER_DISABLE_PENDING', DISABLE_PENDING_TEXT);
  const admitted = await confirmersOf(tx, tenantId, p.proposed_by, p.target_user_id);
  if (actor.userId === p.proposed_by) {
    if (!p.release_at) throw forbidden('Chi propone non conferma: serve una seconda persona');
    const at = new Date(p.release_at);
    if (now().getTime() < at.getTime()) throw new AppError(403, 'ROLE_RELEASE_NOT_YET', `Nessuna seconda persona può confermare: la richiesta si libera il ${fmtTime(at)}, se la persona interessata non la annulla`, { releaseAt: at.toISOString() });
    if (admitted.length) throw forbidden(`Ora c’è una seconda persona che può confermare (${admitted.map((c) => c.name).join(', ')}): conferma lei`);
    await tx.execute(sql`update role_proposals set status = 'released', released_to = ${actor.userId}, decided_at = now(), decision_rationale = ${rationale} where tenant_id = ${tenantId} and id = ${id}`);
    const target = await personOf(tx, tenantId, p.target_user_id);
    await recordEvent(tx, actor, tenantId, { action: 'role.credential_released', entityType: 'user', entityId: target.id, systemId: null, summary: `Liberata dopo l’attesa senza seconda persona: ${changeText(p.kind, target.name, p.from_role, p.to_role, p.admin_to)}${p.kind === 'disable' ? '; chi l’ha proposta non riapre più la modalità senza seconda persona' : p.kind === 'enable' ? '' : '; chi l’ha proposta diventa origine dell’account'}`.slice(0, 1000), rationale, before: null, after: { proposalId: p.id } });
    if (p.kind !== 'disable' && p.kind !== 'enable') await recordOrigin(tx, target.id, actor.userId, 'recovery_after_wait', p.id);
    return { proposal: p, result: null, released: true };
  }
  if (!admitted.some((c) => c.id === actor.userId)) throw forbidden('Conferma un altro amministratore degli accessi o un membro del vertice, non legato per origine a chi propone o alla persona interessata');
  const target = await personOf(tx, tenantId, p.target_user_id);
  if (p.kind === 'role' && target.role !== p.from_role) throw conflict('ROLE_PROPOSAL_STALE', `Il ruolo di ${target.name} è cambiato dopo la proposta: serve una proposta nuova`);
  await tx.execute(sql`update role_proposals set status = 'confirmed', decided_by = ${actor.userId}, decided_at = now(), decision_rationale = ${rationale} where tenant_id = ${tenantId} and id = ${id}`);
  if (p.kind === 'enable') {
    await recordEvent(tx, actor, tenantId, { action: 'role.enable_confirmed', entityType: 'user', entityId: target.id, systemId: null, summary: `Confermato da una seconda persona: ${changeText(p.kind, target.name, p.from_role, null, null)}`.slice(0, 1000), rationale, before: null, after: { proposalId: p.id } });
    return { proposal: p, result: null, released: false };
  }
  if (p.kind === 'disable') {
    await recordEvent(tx, actor, tenantId, { action: 'role.disable_confirmed', entityType: 'user', entityId: target.id, systemId: null, summary: `Confermato da una seconda persona: ${changeText(p.kind, target.name, p.from_role, null, null)}`.slice(0, 1000), rationale, before: null, after: { proposalId: p.id } });
    return { proposal: p, result: null, released: false };
  }
  if (p.kind === 'invite' || p.kind === 'mfa_reset') {
    await recordEvent(tx, actor, tenantId, { action: p.kind === 'invite' ? 'role.invite_confirmed' : 'role.mfa_reset_confirmed', entityType: 'user', entityId: target.id, systemId: null, summary: `Confermato da una seconda persona: ${changeText(p.kind, target.name, p.from_role, null, null)}`.slice(0, 1000), rationale, before: null, after: { proposalId: p.id } });
    // giro 22 (T-228): il collegamento non torna mai a chi l'ha chiesto (va a chi conferma o per e-mail alla persona):
    // chi chiede non ne è origine. L'azzeramento resta registrato (conta solo se seguito da un atto che dà il controllo).
    if (p.kind === 'mfa_reset') await recordOrigin(tx, target.id, p.proposed_by, 'mfa_reset', p.id);
    return { proposal: p, result: null, released: false };
  }
  const result = await applyChange(tx, actor, {
    kind: p.kind as 'create' | 'role' | 'admin', target, from: p.from_role, to: p.to_role, adminTo: p.admin_to, rationale: p.rationale, proposalId: p.id,
    appointedBy: [p.proposed_by, actor.userId], via: 'two_person', uncoveredAck: p.uncovered_ack,
  });
  return { proposal: p, result, released: false };
}

/** Respinta (dalla seconda persona ammessa) o annullata (da chi l'ha proposta). */
export async function closeProposal(tx: Tx, actor: Principal, id: string, rationale: string | null): Promise<ProposalRow> {
  const tenantId = actor.tenantId;
  await tx.execute(sql`select 1 from role_proposals where tenant_id = ${tenantId} and id = ${id} for update`);
  const p = await loadProposal(tx, tenantId, id);
  if (p.status !== 'pending') throw conflict('ROLE_PROPOSAL_DECIDED', 'La proposta è già stata decisa');
  const byProposer = actor.userId === p.proposed_by;
  const byTarget = actor.userId === p.target_user_id;
  if (byTarget && !CREDENTIAL_KINDS.includes(p.kind) && !(p.kind === 'disable' && p.release_at)) throw forbidden('La persona interessata annulla solo le richieste sulle proprie credenziali (e la propria disattivazione chiesta senza una seconda persona)');
  if (!byProposer && !byTarget) {
    const admitted = await confirmersOf(tx, tenantId, p.proposed_by, p.target_user_id);
    if (!admitted.some((c) => c.id === actor.userId)) throw forbidden('Respinge la proposta la seconda persona ammessa; chi l’ha fatta la può annullare');
  }
  const status = byProposer || byTarget ? 'cancelled' : 'rejected';
  const why = byTarget ? `Annullata dalla persona interessata${rationale ? `: ${rationale}` : ''}` : rationale;
  await tx.execute(sql`update role_proposals set status = ${status}, decided_by = ${byProposer || byTarget ? null : actor.userId}, decided_at = now(), decision_rationale = ${why} where tenant_id = ${tenantId} and id = ${id}`);
  const target = await personOf(tx, tenantId, p.target_user_id);
  const what = changeText(p.kind, target.name, p.from_role, p.to_role, p.admin_to);
  await recordEvent(tx, actor, tenantId, {
    action: byTarget ? 'role.proposal_cancelled_by_target' : byProposer ? 'role.proposal_cancelled' : 'role.proposal_rejected',
    entityType: 'user',
    entityId: p.target_user_id,
    systemId: null,
    summary: `${byTarget ? 'Richiesta annullata dalla persona interessata' : byProposer ? 'Proposta annullata da chi l’aveva fatta' : 'Proposta respinta dalla seconda persona'}: ${what}`.slice(0, 1000),
    rationale,
    before: { proposalId: p.id, status: 'pending' },
    after: { proposalId: p.id, status },
  });
  if (byTarget) {
    const to = await governanceGroup(tx, tenantId, [actor.userId]);
    await enqueueNotification(tx, tenantId, { userIds: [...new Set([p.proposed_by, ...to])], event: 'role.proposal_cancelled_by_target', title: `${target.name} ha annullato la richiesta: ${what}`.slice(0, 300), body: why, urgent: true, link: null });
  } else if (!byProposer) {
    // il motivo del rifiuto nel corpo dell'avviso (richiesta del frontend)
    await enqueueNotification(tx, tenantId, { userIds: [p.proposed_by], event: 'role.proposal_rejected', title: `Proposta respinta: ${what}`.slice(0, 300), body: `Motivo: ${rationale?.trim() || 'non indicato'}`, link: null });
  }
  return p;
}

type ApplyInput = {
  kind: ProposalKind; target: Person; from: string | null; to: string | null; adminTo: boolean | null; rationale: string | null;
  proposalId: string | null; appointedBy: string[]; via: 'two_person' | 'waiting_period' | 'direct'; uncoveredAck?: boolean;
};

/** Applica il cambio (creazione attivata, ruolo, flag), registra la nomina, avvisa; con il periodo di attesa se serve. */
export async function applyChange(tx: Tx, actor: Principal, i: ApplyInput): Promise<ApplyResult> {
  const tenantId = actor.tenantId;
  const at = now();
  let roleChange: RoleChangeResult | null = null;
  const [acc] = rowsOf<{ is_admin: boolean }>(await tx.execute(sql`select is_admin from auth_accounts where user_id = ${i.target.id}`));
  const wasAdmin = !!acc?.is_admin;
  if (i.kind === 'create') {
    // giro 31 (R30-1 b): il cambio di `active` lo registra il database (db.access_state_changed); qui si dichiara il punto unico
    await tx.execute(sql`select set_config('app.access_change', 'on', true), set_config('app.user_id', ${actor.userId}, true)`);
    await tx.execute(sql`update users set active = true where tenant_id = ${tenantId} and id = ${i.target.id}`);
    await tx.execute(sql`select set_config('app.access_change', '', true)`);
  } else if (i.kind === 'role') {
    roleChange = await changeRole(tx, actor, { ...i.target }, i.to as Role, i.rationale ?? (i.via === 'direct' ? 'Nomina decisa dall’amministratore degli accessi' : 'Nomina confermata da una seconda persona'));
  } else {
    // giro 38 (R35-1, caso residuo): anche qui il database registra chi fa il cambio, la stessa persona della voce
    await tx.execute(sql`select set_config('agh.prev_user_id', coalesce(current_setting('app.user_id', true), ''), true), set_config('app.role_change', 'on', true), set_config('app.user_id', ${actor.userId}, true)`);
    await tx.execute(sql`update auth_accounts set is_admin = ${!!i.adminTo}, updated_at = now() where user_id = ${i.target.id}`);
    await tx.execute(sql`select set_config('app.role_change', '', true), set_config('app.user_id', current_setting('agh.prev_user_id', true), true)`);
    // giro 31 (R30-4): chi perde l'amministrazione non tiene in attesa una proposta di spegnimento
    if (!i.adminTo) {
      const { lapseGoneOffProposals } = await import('./strict-access.js');
      await lapseGoneOffProposals(tx, tenantId);
    }
  }
  const role = i.kind === 'admin' ? i.target.role : i.to ?? i.target.role;
  const gains = (i.kind === 'admin' && !!i.adminTo) || (i.kind !== 'admin' && isGovernanceRole(role) && role !== i.from);
  const waitingUntil = i.via === 'waiting_period' && gains ? new Date(at.getTime() + ROLE_WAITING_HOURS * HOUR) : null;
  const isAdmin = i.kind === 'admin' ? !!i.adminTo : wasAdmin;
  const via = gains ? i.via : 'revocation';
  // giro 20: agh_app non scrive `role_appointments` a mano; la funzione del database controlla la proposta confermata
  const [app] = rowsOf<{ id: string }>(
    await tx.execute(sql`
      select agh_record_appointment(${i.target.id}::uuid, ${role}, ${i.from}, ${isAdmin}, ${wasAdmin}, string_to_array(${i.appointedBy.join(',')}, ',')::uuid[], ${at.toISOString()}::timestamptz,
              ${waitingUntil ? waitingUntil.toISOString() : null}::timestamptz, ${via}, ${i.proposalId}::uuid) as id`),
  );
  // giro 25 (T-232): promozione a governo o ad amministratore di una persona le cui credenziali sono passate da altri →
  // azzeramento nella stessa transazione; il collegamento nuovo non torna a chi propone (persona nuova: lo gestisce già
  // la conferma della creazione)
  const credentialHandover = gains && i.kind !== 'create'
    ? await handOverCredentials(tx, actor, i.target, { proposerId: i.appointedBy[0], confirmerId: i.via === 'two_person' ? i.appointedBy[1] ?? null : null, what: changeText(i.kind, i.target.name, i.from, i.to, i.adminTo) })
    : null;
  // origine: chi PROPONE una nomina o il flag (mai chi la sola conferma)
  if (gains) await recordOrigin(tx, i.target.id, i.appointedBy[0], i.kind === 'admin' ? 'admin_grant' : 'appointment', i.proposalId);
  const names = await Promise.all(i.appointedBy.map((id) => nameOf(tx, tenantId, id)));
  const what = changeText(i.kind, i.target.name, i.from, i.to, i.adminTo);
  const how = i.via === 'two_person' ? `proposta da ${names[0]}, confermata da ${names[1]}` : i.via === 'direct' ? `decisa da ${names[0]} ${DIRECT_TEXT}` : `decisa da ${names[0]} senza una seconda persona ammessa${waitingUntil ? `: periodo di attesa fino al ${fmtTime(waitingUntil)}` : ''}`;
  await recordEvent(tx, actor, tenantId, {
    action: gains ? 'role.appointed' : 'role.revoked',
    entityType: 'user',
    entityId: i.target.id,
    systemId: null,
    summary: `${gains ? 'Nomina' : 'Revoca'}: ${what} (${how})`.slice(0, 1000),
    rationale: i.rationale,
    before: { role: i.from, isAdmin: wasAdmin },
    after: { role, isAdmin, appointedBy: i.appointedBy, via, waitingUntil: waitingUntil?.toISOString() ?? null, proposalId: i.proposalId },
  });
  // giro 29: con effetto immediato avvisa tutto il gruppo (anche gli altri amministratori), in modo urgente se dà potere
  const watchers = i.via === 'direct' ? await governanceGroup(tx, tenantId, [i.target.id, actor.userId]) : await governanceWatchers(tx, tenantId, [i.target.id]);
  if (watchers.length) {
    await enqueueNotification(tx, tenantId, {
      userIds: watchers,
      event: gains ? 'role.appointed' : 'role.revoked',
      title: `${gains ? 'Nomina' : 'Revoca'}: ${what}`.slice(0, 300),
      body: `${how[0].toUpperCase()}${how.slice(1)}.${waitingUntil ? ' Fino ad allora la persona non prende decisioni che riducono la tutela e non approva.' : ''}${i.via === 'direct' && gains ? ' Se non te lo aspettavi, avvisa subito il vertice: la nomina è nel registro.' : ''}`,
      urgent: !!waitingUntil || (i.via === 'direct' && gains),
      link: null,
    });
  }
  // ping-pong: ritorno al ruolo (o al flag) di prima entro ROLE_PINGPONG_DAYS giorni → avviso urgente al vertice
  const since = new Date(at.getTime() - ROLE_PINGPONG_DAYS * DAY).toISOString();
  const back = rowsOf<{ appointed_at: Date }>(
    await tx.execute(sql`
      select appointed_at from role_appointments where tenant_id = ${tenantId} and user_id = ${i.target.id} and id <> ${app.id} and appointed_at > ${since}::timestamptz
        and ((${i.kind !== 'admin'} and previous_role = ${role} and role = ${i.from ?? ''}) or (${i.kind === 'admin'} and previous_admin = ${isAdmin} and is_admin = ${wasAdmin}))
      order by appointed_at desc limit 1`),
  );
  if (back.length) {
    const board = rowsOf<{ id: string }>(await tx.execute(sql`select id from users where tenant_id = ${tenantId} and active and role = 'board'`)).map((r) => r.id);
    const to = board.length ? board : watchers;
    await recordEvent(tx, actor, tenantId, {
      action: 'role.ping_pong',
      entityType: 'user',
      entityId: i.target.id,
      systemId: null,
      summary: `${i.target.name} torna alla situazione di prima entro ${ROLE_PINGPONG_DAYS} giorni (cambio del ${fmtDay(new Date(back[0].appointed_at))}): ${what}`.slice(0, 1000),
      rationale: null,
      before: null,
      after: { previousChangeAt: new Date(back[0].appointed_at).toISOString() },
    });
    if (to.length) {
      await enqueueNotification(tx, tenantId, {
        userIds: to,
        event: 'role.ping_pong',
        title: `Ruolo cambiato e poi rimesso com’era in meno di ${ROLE_PINGPONG_DAYS} giorni: ${i.target.name}`.slice(0, 300),
        body: `Il ${fmtDay(new Date(back[0].appointed_at))} il ruolo era stato cambiato; ora torna com’era (${how}). Nel frattempo la persona può aver deciso con il ruolo temporaneo: controlla le sue decisioni.`,
        urgent: true,
        link: null,
      });
    }
  }
  return { appointmentId: app.id, waitingUntil: waitingUntil?.toISOString() ?? null, roleChange, credentialHandover };
}

/* ------------------------------------------------------------------ parti in causa ereditate e periodo di attesa */

type AppointmentLite = { user_id: string; appointed_by: string[]; appointed_at: Date; waiting_until: Date | null; role: string; via: string };

/**
 * Regola 2 (giro 20: per ORIGINE, a catena) e periodo di attesa, aggiunti alle parti in causa di OGNI regola di decisione
 * e verifica (punto unico, `policy.ts`):
 * - chi è nel periodo di attesa di una nomina è parte in causa di ogni decisione;
 * - chi deriva per origine (creazione, invito, credenziali, nomina, flag di amministratore: `origins.ts`), anche a
 *   catena, da una parte in causa dell'oggetto lo è anche lui: ogni anello vale `ROLE_INHERIT_MONTHS` mesi e sempre per
 *   le decisioni già aperte quando è nato.
 */
export async function withInheritedParties(db: Executor, tenantId: string, taskId: string | null | undefined, base: Map<string, string>): Promise<Map<string, string>> {
  // giro 29: governo rigoroso degli accessi spento → né origini né periodi di attesa delle nomine limitano chi decide
  if (!(await isStrictAccess(db, tenantId))) return base;
  const at = now();
  const waiting = (
    await cachedRead(db, `waitingAppointments:${tenantId}`, async () =>
      rowsOf<{ user_id: string; waiting_until: Date }>(
        await db.execute(sql`select distinct on (user_id) user_id, waiting_until from role_appointments where tenant_id = ${tenantId} and waiting_until > ${at.toISOString()}::timestamptz order by user_id, waiting_until desc`),
      ),
    )
  ).slice();
  const edges = base.size ? await loadOriginEdges(db, tenantId) : [];
  if (!waiting.length && !edges.length) return base;
  let openedAt: Date | null = null;
  if (taskId && edges.length) {
    const [t] = rowsOf<{ created_at: Date }>(await db.execute(sql`select created_at from tasks where tenant_id = ${tenantId} and id = ${taskId}`));
    openedAt = t ? new Date(t.created_at) : null;
  }
  const names = await userNames(db, tenantId);
  const out = expandWithEdges(edges, base, at, openedAt, (id) => names.get(id) ?? 'una persona');
  for (const w of waiting) {
    if (!out.has(w.user_id)) out.set(w.user_id, `è nel periodo di attesa della nomina (fino al ${fmtTime(new Date(w.waiting_until))}): non decide riduzioni e non approva`);
  }
  return out;
}

/**
 * Persone legate per origine (a catena, anelli ancora validi) a un account, nei DUE versi (giro 21, T-221): le sue
 * origini (chi l'ha creato, invitato o nominato) e le sue «creature» (chi ha creato, invitato o nominato lui). Per i
 * controlli «chi propone, carica o firma è legato a me per origine»: l'origine non decide sulle cose della creatura e
 * la creatura non decide sulle cose dell'origine.
 */
export async function originsOfActor(db: Executor, tenantId: string, userId: string): Promise<Set<string>> {
  const edges = await loadOriginEdges(db, tenantId);
  const at = now();
  const out = ancestors(edges, userId, at);
  for (const id of descendants(edges, [userId], at).keys()) out.add(id);
  out.delete(userId);
  return out;
}

/** Registra un'origine (funzione del database `agh_record_origin`: agh_app non scrive la tabella a mano). */
export async function recordOrigin(db: Executor, userId: string, originId: string | null | undefined, kind: OriginKind, ref: string | null = null): Promise<void> {
  if (!originId || originId === userId) return;
  await db.execute(sql`select agh_record_origin(${userId}::uuid, ${originId}::uuid, ${kind}, ${ref}, ${now().toISOString()}::timestamptz)`);
}

/** Annotazione per chi decide con un ruolo avuto da meno di `ROLE_RECENT_DAYS` giorni (null se non serve). */
export async function recentRoleNote(db: Executor, tenantId: string, userId: string): Promise<{ since: string; byNames: string[]; text: string } | null> {
  const at = now();
  const [a] = rowsOf<AppointmentLite>(
    await db.execute(sql`select user_id, appointed_by, appointed_at, waiting_until, role, via from role_appointments where tenant_id = ${tenantId} and user_id = ${userId} and via <> 'revocation' order by appointed_at desc limit 1`),
  );
  if (!a) return null;
  const since = new Date(a.appointed_at);
  if (at.getTime() - since.getTime() >= ROLE_RECENT_DAYS * DAY) return null;
  const byNames = await Promise.all((a.appointed_by ?? []).map((id) => nameOf(db, tenantId, id)));
  return { since: since.toISOString(), byNames, text: `Ha questo ruolo dal ${fmtDay(since)}, nominato da ${byNames.join(' e ')}` };
}
