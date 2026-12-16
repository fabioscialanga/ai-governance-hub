/**
 * Giro 29 — «GOVERNO RIGOROSO DEGLI ACCESSI», opzione per organizzazione (`tenants.strict_access_governance`), SPENTA in
 * partenza. Tabella dei casi: `docs/sicurezza/09-chi-da-potere-a-chi.md` (`test/power-matrix.ts`, `expectedOff`).
 *
 * - Spenta: un amministratore degli accessi crea persone con qualsiasi ruolo, cambia ruoli, dà e toglie
 *   l'amministrazione, manda collegamenti, azzera il secondo fattore, disattiva e riattiva con EFFETTO IMMEDIATO; le
 *   origini restano scritte (storia) ma non limitano chi decide né chi conferma; nessun azzeramento delle credenziali.
 * - Accesa: il meccanismo dei giri 19–28 (proposte, conferme in due persone, attese, origini, codici di attivazione).
 * - Accenderla: un amministratore, subito. Spegnerla: proposta confermata da una seconda persona con le regole della
 *   modalità rigorosa (o liberata dopo l'attesa se nessuno può confermare); alla conferma le proposte sugli accessi in
 *   attesa decadono e le attività «Consegnare le credenziali» aperte si annullano. Il database (agh_set_strict_access; dal giro 30 lo spegnimento solo con agh_access_mode_close)
 *   rifiuta lo spegnimento senza una proposta confermata.
 */
import { sql } from 'drizzle-orm';
import type { Principal } from '../auth/types.js';
import type { Executor, Tx } from '../db/client.js';
import { cachedRead } from '../db/read-cache.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { AppError, conflict, forbidden, notFound } from '../errors.js';
import { now } from '../util/clock.js';

const rowsOf = <T = Record<string, unknown>>(r: unknown) => (r as { rows: T[] }).rows;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const fmtTime = (d: Date) => d.toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

/** L'organizzazione ha acceso il governo rigoroso degli accessi? (letto una volta per richiesta se c'è la memoria) */
export async function isStrictAccess(db: Executor, tenantId: string): Promise<boolean> {
  return cachedRead(db, `strictAccess:${tenantId}`, async () => {
    const [r] = rowsOf<{ s: boolean }>(await db.execute(sql`select strict_access_governance as s from tenants where id = ${tenantId}`));
    return !!r?.s;
  });
}

/** Testo comune per gli atti con effetto immediato (registro e avvisi). */
export const DIRECT_TEXT = 'con effetto immediato (governo rigoroso degli accessi spento)';

type OffRow = {
  id: string; tenant_id: string; proposed_by: string; proposed_at: Date; rationale: string | null; release_at: Date | null; status: string;
  decided_by: string | null; decided_at: Date | null; decision_rationale: string | null;
};

/** Gruppo da avvisare (giro 30, R28-4): vertice, CAIO, Compliance, auditor e amministratori attivi (tranne chi è indicato). */
async function governanceGroup(db: Executor, tenantId: string, except: string[]): Promise<string[]> {
  const { governanceGroup: g } = await import('./role-governance.js');
  return g(db, tenantId, except);
}

const nameOf = async (db: Executor, tenantId: string, id: string | null) =>
  id ? rowsOf<{ name: string }>(await db.execute(sql`select name from users where tenant_id = ${tenantId} and id = ${id}`))[0]?.name ?? 'una persona' : null;

/** Stato dell'opzione e proposta di spegnimento in attesa (per `GET /access-governance`). */
export async function accessGovernanceState(db: Executor, tenantId: string, viewerId: string) {
  const [t] = rowsOf<{ s: boolean; at: Date | null; by: string | null }>(
    await db.execute(sql`select strict_access_governance as s, strict_access_changed_at as at, strict_access_changed_by as by from tenants where id = ${tenantId}`),
  );
  const [p] = rowsOf<{ id: string }>(await db.execute(sql`select id from access_mode_proposals where tenant_id = ${tenantId} and status = 'pending' order by proposed_at desc limit 1`));
  const pending = p ? await offProposalView(db, tenantId, p.id) : null;
  return {
    strictAccessGovernance: !!t?.s,
    changedAt: t?.at ? new Date(t.at).toISOString() : null,
    changedByName: await nameOf(db, tenantId, t?.by ?? null),
    sentence: t?.s
      ? 'Governo rigoroso degli accessi ACCESO: nomine, amministrazione, credenziali, disattivazioni e riattivazioni di chi governa vogliono la conferma di una seconda persona.'
      : 'Governo rigoroso degli accessi SPENTO: chi amministra gli accessi crea persone, assegna ruoli e gestisce gli accessi con effetto immediato. Ogni atto resta nel registro e gli altri amministratori e i ruoli di governo sono avvisati.',
    pendingOff: pending
      ? {
          ...pending,
          canConfirm: pending.status === 'pending' && !pending.suspended && !pending.proposerGone && pending.confirmers.some((c) => c.id === viewerId),
          canCancel: pending.status === 'pending' && pending.proposedById === viewerId,
          canRelease: pending.status === 'pending' && !pending.proposerGone && pending.proposedById === viewerId && !!pending.releaseAt && !pending.confirmers.length && new Date(pending.releaseAt).getTime() <= now().getTime(),
        }
      : null,
  };
}

export async function offProposalView(db: Executor, tenantId: string, id: string) {
  const [p] = rowsOf<OffRow & { proposer_name: string; decider_name: string | null }>(
    await db.execute(sql`select p.*, u.name as proposer_name, d.name as decider_name from access_mode_proposals p join users u on u.id = p.proposed_by left join users d on d.id = p.decided_by where p.tenant_id = ${tenantId} and p.id = ${id}`),
  );
  if (!p) throw notFound('Proposta');
  const { confirmersOf, ROLE_PROPOSAL_EXPIRY_DAYS } = await import('./role-governance.js');
  const expiresAt = new Date(new Date(p.proposed_at).getTime() + ROLE_PROPOSAL_EXPIRY_DAYS * DAY);
  const stale = p.status === 'pending' && expiresAt.getTime() <= now().getTime();
  const status = stale ? 'expired' : p.status;
  const confirmers = status === 'pending' ? await confirmersOf(db, tenantId, p.proposed_by, p.proposed_by) : [];
  const releaseAt = p.release_at ? new Date(p.release_at) : null;
  const suspended = status === 'pending' && (await disablePendingFor(db, tenantId, p.proposed_by));
  // giro 31 (R30-4): chi ha proposto non è più un amministratore attivo → non confermabile (decade al prossimo atto)
  const [still] = rowsOf<{ ok: boolean }>(await db.execute(sql`select (u.active and coalesce(a.is_admin, false) and a.disabled_at is null) as ok from users u left join auth_accounts a on a.user_id = u.id where u.id = ${p.proposed_by}`));
  const proposerGone = status === 'pending' && !still?.ok;
  return {
    id: p.id,
    kind: 'strict_off' as const,
    suspended,
    proposerGone,
    status: status as 'pending' | 'confirmed' | 'rejected' | 'cancelled' | 'expired' | 'released',
    summary: 'spegnere il governo rigoroso degli accessi',
    rationale: p.rationale,
    proposedById: p.proposed_by,
    proposedByName: p.proposer_name,
    proposedAt: new Date(p.proposed_at).toISOString(),
    decidedById: p.decided_by,
    decidedByName: p.decider_name,
    decidedAt: p.decided_at ? new Date(p.decided_at).toISOString() : null,
    decisionRationale: p.decision_rationale,
    confirmers: confirmers.map((c) => ({ id: c.id, name: c.name })),
    releaseAt: releaseAt?.toISOString() ?? null,
    expiresAt: expiresAt.toISOString(),
    waitingFor: proposerGone
      ? { reason: 'Chi ha proposto non è più un amministratore attivo: la proposta decade e non si conferma.', todo: 'Se serve ancora, la rifà un amministratore attivo.' }
      : suspended
      ? { reason: DISABLE_PENDING_TEXT, todo: 'Decidi prima la richiesta di disattivazione di chi ha proposto.' }
      : status === 'pending' && !confirmers.length
      ? releaseAt
        ? { reason: `Nessuna seconda persona può confermare: lo spegnimento resta fermo fino al ${fmtTime(releaseAt)}; il gruppo di governo è stato avvisato.`, todo: releaseAt.getTime() > now().getTime() ? 'Aspetta la fine dell’attesa, oppure fai confermare da un altro amministratore o da un membro del vertice.' : 'L’attesa è finita: chi l’ha proposto può applicarlo.' }
        : { reason: 'Oggi nessuna seconda persona ammessa può confermare (amministratore o membro del vertice attivo, diverso da chi propone e non legato per origine).', todo: 'Nomina o riattiva un amministratore degli accessi o un membro del vertice che possa confermare.' }
      : null,
  };
}

/** Accende l'opzione: un amministratore, effetto immediato, nel registro e negli avvisi. */
export async function enableStrictAccess(tx: Tx, actor: Principal): Promise<boolean> {
  // giro 30 (R28-1, R28-2): la funzione del database accende, revoca i collegamenti aperti di chi governa o amministra
  // e scrive l'evento `access.strict_enabled` (con il numero dei collegamenti revocati)
  const [r] = rowsOf<{ changed: boolean }>(await tx.execute(sql`select agh_set_strict_access(true, ${actor.userId}::uuid, null) as changed`));
  if (!r?.changed) return false;
  // giro 34: i collegamenti d'accesso ancora in coda per la posta dell'organizzazione non partono più (con la modalità
  // rigorosa solo la posta del server o la consegna a mano); il collegamento resta a nessuno: va rigenerato
  const { dropOrganizationAccessLinks } = await import('../email/outbox.js');
  // giro 35 (R34-3): quelli che il giro d'invio sta spedendo in questo momento si annullano (anche se l'e-mail esce)
  await dropOrganizationAccessLinks(tx, actor.tenantId, 'governo rigoroso degli accessi acceso: niente collegamenti dalla posta dell’organizzazione', { revokeInFlight: true });
  const to = await governanceGroup(tx, actor.tenantId, [actor.userId]);
  if (to.length) await enqueueNotification(tx, actor.tenantId, { userIds: to, event: 'access.strict_enabled', title: `Governo rigoroso degli accessi acceso da ${actor.name ?? 'un amministratore'}`.slice(0, 300), body: 'Da ora le nomine ai ruoli di governo, l’amministrazione degli accessi e le credenziali di chi governa vogliono la conferma di una seconda persona.', link: null });
  return true;
}

/**
 * Proposta di spegnimento. Le regole sono quelle della modalità rigorosa: con una seconda persona libera resta in attesa
 * della sua conferma; con seconde persone tutte legate (o una negli ultimi 90 giorni) resta in attesa senza scadenza
 * d'attesa; senza nessuna persona con titolo vale dopo l'attesa e la libera chi l'ha proposta.
 */
export async function proposeStrictOff(tx: Tx, actor: Principal, rationale: string | null) {
  const tenantId = actor.tenantId;
  if (!(await isStrictAccess(tx, tenantId))) return null;
  // giro 31 (R30-3, R30-4): prima il lucchetto, poi scadenze e decadenze, poi il controllo
  await housekeepOffProposals(tx, tenantId);
  const pending = rowsOf(await tx.execute(sql`select 1 from access_mode_proposals where tenant_id = ${tenantId} and status = 'pending'`));
  if (pending.length) throw conflict('ACCESS_MODE_PROPOSAL_PENDING', 'C’è già una proposta di spegnimento in attesa: confermala, respingila o annullala prima');
  const { confirmersOf, recentSecondPerson, otherSecondPersons, ROLE_WAITING_HOURS } = await import('./role-governance.js');
  const confirmers = await confirmersOf(tx, tenantId, actor.userId, actor.userId);
  let releaseAt: Date | null = null;
  let blockedWhy: string | null = null;
  if (!confirmers.length) {
    const others = await otherSecondPersons(tx, tenantId, actor.userId, actor.userId);
    const recent = await recentSecondPerson(tx, tenantId, actor.userId, actor.userId);
    if (others.length) blockedWhy = `${others.map((o) => o.name).join(', ')} ${others.length === 1 ? 'è una seconda persona attiva ma è legata' : 'sono seconde persone attive ma sono legate'} per origine a chi propone`;
    else if (recent) blockedWhy = `${recent.name} (${recent.why}) era una seconda persona ammessa negli ultimi 90 giorni`;
    else releaseAt = new Date(now().getTime() + ROLE_WAITING_HOURS * HOUR);
  }
  const [p] = rowsOf<{ id: string }>(
    await tx.execute(sql`insert into access_mode_proposals (tenant_id, proposed_by, rationale, release_at, proposed_at) values (${tenantId}, ${actor.userId}, ${rationale}, ${releaseAt ? releaseAt.toISOString() : null}::timestamptz, ${now().toISOString()}::timestamptz) returning id`),
  );
  const how = confirmers.length
    ? `Serve la conferma di una seconda persona (${confirmers.map((c) => c.name).join(', ')})`
    : blockedWhy
      ? `Nessuno può confermare ora: ${blockedWhy}. Resta in attesa finché un amministratore o un membro del vertice può confermarla`
      : `Nessuna seconda persona nell’organizzazione: attesa fino al ${fmtTime(releaseAt!)}, poi la applica chi l’ha proposta`;
  await recordEvent(tx, actor, tenantId, {
    action: 'access.strict_off_proposed', entityType: 'tenant', entityId: tenantId, systemId: null,
    summary: `Proposta di ${actor.name ?? 'un amministratore'}: spegnere il governo rigoroso degli accessi. ${how}`.slice(0, 1000),
    rationale, before: null, after: { proposalId: p.id, confirmers: confirmers.map((c) => c.id), releaseAt: releaseAt?.toISOString() ?? null, blocked: !!blockedWhy },
  });
  const group = await governanceGroup(tx, tenantId, [actor.userId]);
  if (group.length) {
    await enqueueNotification(tx, tenantId, {
      userIds: group, event: 'access.strict_off_proposed', urgent: true,
      title: `${confirmers.length ? 'Da confermare: ' : ''}${actor.name ?? 'Un amministratore'} propone di spegnere il governo rigoroso degli accessi`.slice(0, 300),
      body: `${how}. Spento, chi amministra gli accessi crea persone, assegna ruoli di governo e gestisce le credenziali da solo, con effetto immediato. Se non te lo aspettavi, respingila da «Persone e accessi».`.slice(0, 2000),
      link: null,
    });
  }
  return offProposalView(tx, tenantId, p.id);
}

/**
 * Giro 31 (R30-3): il lucchetto dell'organizzazione per tutto ciò che tocca le proposte di spegnimento. Lo prendono,
 * per primo, il server e le funzioni del database (stesso nome): stesso ordine in tutte le strade, niente stalli.
 */
export async function lockAccessMode(tx: Executor, tenantId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`access_mode:${tenantId}`}))`);
}

/**
 * Giro 31 (R30-3, R30-4): riordino PRIMA dell'atto, in una transazione propria (chi chiama la apre a parte), così
 * l'errore dell'atto non annulla la scadenza né la decadenza: proposte oltre il termine → `expired`; proposte di chi
 * non è più un amministratore attivo → `cancelled` (funzione del database, che lo ricontrolla da sé).
 */
export async function housekeepOffProposals(tx: Tx, tenantId: string): Promise<{ expired: number; lapsed: number }> {
  await lockAccessMode(tx, tenantId);
  const expired = await expireOffProposals(tx, tenantId);
  const lapsed = await lapseGoneOffProposals(tx, tenantId);
  return { expired, lapsed };
}

/** Giro 31 (R30-4): decadenza delle proposte di spegnimento di chi non è più un amministratore attivo. */
export async function lapseGoneOffProposals(tx: Executor, tenantId: string): Promise<number> {
  const gone = rowsOf(await tx.execute(sql`select 1 from access_mode_proposals p join users u on u.id = p.proposed_by left join auth_accounts a on a.user_id = u.id
    where p.tenant_id = ${tenantId} and p.status = 'pending' and not (u.active and coalesce(a.is_admin, false) and a.disabled_at is null) limit 1`));
  if (!gone.length) return 0;
  const [r] = rowsOf<{ n: number }>(await tx.execute(sql`select agh_access_mode_lapse_gone() as n`));
  return Number(r?.n ?? 0);
}

/** La proposta è oltre il termine (o già scaduta)? */
async function isStaleOff(p: OffRow): Promise<boolean> {
  if (p.status === 'expired') return true;
  if (p.status !== 'pending') return false;
  const { ROLE_PROPOSAL_EXPIRY_DAYS } = await import('./role-governance.js');
  return new Date(p.proposed_at).getTime() + ROLE_PROPOSAL_EXPIRY_DAYS * DAY <= now().getTime();
}
const EXPIRED_TEXT = 'La proposta è scaduta senza decisione: se serve ancora, falla di nuovo';

/** Le proposte di spegnimento oltre il termine diventano `expired`. */
export async function expireOffProposals(tx: Tx, tenantId: string): Promise<number> {
  const { ROLE_PROPOSAL_EXPIRY_DAYS } = await import('./role-governance.js');
  const limit = new Date(now().getTime() - ROLE_PROPOSAL_EXPIRY_DAYS * DAY).toISOString();
  // giro 30 (R28-1): l'esito lo scrive solo la funzione del database, con l'evento `access.strict_off_expired`
  const pending = rowsOf(await tx.execute(sql`select 1 from access_mode_proposals where tenant_id = ${tenantId} and status = 'pending' and proposed_at < ${limit}::timestamptz`));
  if (!pending.length) return 0;
  const [r] = rowsOf<{ n: number }>(await tx.execute(sql`select agh_access_mode_expire(${limit}::timestamptz) as n`));
  return Number(r?.n ?? 0);
}

/** Giro 30 (R28-3): c'è una richiesta di disattivazione in attesa per questa persona? (le sue proposte restano sospese) */
export async function disablePendingFor(db: Executor, tenantId: string, userId: string): Promise<boolean> {
  return rowsOf(await db.execute(sql`select 1 from role_proposals where tenant_id = ${tenantId} and kind = 'disable' and status = 'pending' and target_user_id = ${userId} limit 1`)).length > 0;
}
export const DISABLE_PENDING_TEXT = 'C’è una richiesta di disattivazione in attesa per chi ha fatto questa proposta: resta sospesa finché la richiesta non è annullata o respinta (se la disattivazione è confermata, decade)';

/**
 * Conferma (seconda persona ammessa) o liberazione dopo l'attesa (chi l'ha proposta): spegne l'opzione. Le proposte
 * sugli accessi in attesa DECADONO (nessuna viene applicata) e le attività «Consegnare le credenziali» si annullano.
 */
export async function confirmStrictOff(tx: Tx, actor: Principal, id: string, rationale: string | null) {
  const tenantId = actor.tenantId;
  // giro 30/31 (R28-1, R30-3): agh_app non ha UPDATE sulla tabella (niente FOR UPDATE): le decisioni sulla stessa
  // organizzazione si mettono in fila con il lucchetto dell'organizzazione, preso PRIMA di ogni altra cosa
  await lockAccessMode(tx, tenantId);
  const [p] = rowsOf<OffRow>(await tx.execute(sql`select * from access_mode_proposals where tenant_id = ${tenantId} and id = ${id}`));
  if (p && (await isStaleOff(p))) throw conflict('ACCESS_MODE_PROPOSAL_EXPIRED', EXPIRED_TEXT);
  if (!p) throw notFound('Proposta');
  if (p.status !== 'pending') throw conflict('ACCESS_MODE_PROPOSAL_DECIDED', 'La proposta è già stata decisa');
  const [still] = rowsOf<{ ok: boolean }>(await tx.execute(sql`select (u.active and a.disabled_at is null) as ok from users u left join auth_accounts a on a.user_id = u.id where u.tenant_id = ${tenantId} and u.id = ${p.proposed_by}`));
  if (!still?.ok) throw conflict('ROLE_PROPOSER_GONE', 'Chi ha fatto questa proposta non è più attivo: la proposta è decaduta');
  if (await disablePendingFor(tx, tenantId, p.proposed_by)) throw conflict('ROLE_PROPOSER_DISABLE_PENDING', DISABLE_PENDING_TEXT);
  const { confirmersOf } = await import('./role-governance.js');
  const admitted = await confirmersOf(tx, tenantId, p.proposed_by, p.proposed_by);
  let status: 'confirmed' | 'released';
  if (actor.userId === p.proposed_by) {
    if (!p.release_at) throw forbidden('Chi propone non conferma: serve una seconda persona');
    const at = new Date(p.release_at);
    if (now().getTime() < at.getTime()) throw new AppError(403, 'ROLE_RELEASE_NOT_YET', `Nessuna seconda persona può confermare: lo spegnimento si applica dal ${fmtTime(at)}`, { releaseAt: at.toISOString() });
    if (admitted.length) throw forbidden(`Ora c’è una seconda persona che può confermare (${admitted.map((c) => c.name).join(', ')}): conferma lei`);
    // giro 30 (R28-1): vale anche l'orologio del database, che ricontrolla l'attesa in agh_access_mode_close
    // giro 31 (R30-1 a): e l'ora di nascita scritta dal database (created_at + 24 ore), che non si retrodata
    const [dbClock] = rowsOf<{ early: boolean }>(await tx.execute(sql`select clock_timestamp() < greatest(${at.toISOString()}::timestamptz, created_at + interval '24 hours') as early from access_mode_proposals where id = ${id}`));
    if (dbClock?.early) throw new AppError(403, 'ROLE_RELEASE_NOT_YET', `Nessuna seconda persona può confermare: lo spegnimento si applica dal ${fmtTime(at)}`, { releaseAt: at.toISOString() });
    status = 'released';
  } else {
    if (!admitted.some((c) => c.id === actor.userId)) throw forbidden('Conferma un altro amministratore degli accessi o un membro del vertice, non legato per origine a chi propone');
    status = 'confirmed';
  }
  // giro 30 (R28-1): esito, spegnimento ed evento `access.strict_disabled` li scrive la funzione del database, che
  // ricontrolla chi decide (il server ha già controllato in più legami per origine e orologio di riferimento)
  await tx.execute(sql`select agh_access_mode_close(${id}::uuid, ${actor.userId}::uuid, ${status}, ${rationale})`);
  // le proposte sugli accessi in attesa decadono (nessuna viene applicata), con il motivo scritto
  const lapsed = rowsOf<{ id: string; target_user_id: string; kind: string; target_name: string }>(
    await tx.execute(sql`update role_proposals p set status = 'cancelled', decided_at = now(), decision_rationale = 'Decaduta: governo rigoroso degli accessi spento'
      from users t where t.id = p.target_user_id and p.tenant_id = ${tenantId} and p.status = 'pending' returning p.id, p.target_user_id, p.kind, t.name as target_name`),
  );
  for (const l of lapsed) {
    await recordEvent(tx, actor, tenantId, {
      action: 'role.proposal_lapsed', entityType: 'user', entityId: l.target_user_id, systemId: null,
      summary: `Proposta decaduta perché il governo rigoroso degli accessi è stato spento (${l.kind}, ${l.target_name}): se serve ancora, un amministratore la fa ora con effetto immediato`.slice(0, 1000),
      before: { proposalId: l.id, status: 'pending' }, after: { proposalId: l.id, status: 'cancelled' },
    });
  }
  const tasks = rowsOf<{ id: string }>(await tx.execute(sql`update tasks set status = 'cancelled', outcome = 'strict_off', completed_at = now() where tenant_id = ${tenantId} and status = 'open' and category = 'credentials_handover' returning id`));
  const proposer = await nameOf(tx, tenantId, p.proposed_by);
  if (tasks.length) {
    await recordEvent(tx, actor, tenantId, {
      action: 'access.handover_tasks_cancelled', entityType: 'tenant', entityId: tenantId, systemId: null,
      summary: `Governo rigoroso degli accessi spento: attività «Consegnare le credenziali» annullate: ${tasks.length} (chi aspettava riceve un collegamento normale)`.slice(0, 1000),
      before: null, after: { proposalId: id, tasks: tasks.map((t) => t.id) },
    });
  }
  const group = await governanceGroup(tx, tenantId, [actor.userId]);
  if (group.length) await enqueueNotification(tx, tenantId, { userIds: group, event: 'access.strict_disabled', urgent: true, title: 'Governo rigoroso degli accessi spento'.slice(0, 300), body: `Proposto da ${proposer}${status === 'confirmed' ? `, confermato da ${actor.name ?? 'una seconda persona'}` : ', applicato dopo l’attesa'}. Da ora chi amministra gli accessi agisce con effetto immediato; ogni atto resta nel registro.`, link: null });
  return { view: await offProposalView(tx, tenantId, id), lapsed: lapsed.length, tasksCancelled: tasks.length };
}

/** Respinta (seconda persona ammessa) o annullata (chi l'ha proposta). */
export async function closeStrictOff(tx: Tx, actor: Principal, id: string, rationale: string | null) {
  const tenantId = actor.tenantId;
  // giro 30/31 (R28-1, R30-3): agh_app non ha UPDATE sulla tabella (niente FOR UPDATE): le decisioni sulla stessa
  // organizzazione si mettono in fila con il lucchetto dell'organizzazione, preso PRIMA di ogni altra cosa
  await lockAccessMode(tx, tenantId);
  const [p] = rowsOf<OffRow>(await tx.execute(sql`select * from access_mode_proposals where tenant_id = ${tenantId} and id = ${id}`));
  if (p && (await isStaleOff(p))) throw conflict('ACCESS_MODE_PROPOSAL_EXPIRED', EXPIRED_TEXT);
  if (!p) throw notFound('Proposta');
  if (p.status !== 'pending') throw conflict('ACCESS_MODE_PROPOSAL_DECIDED', 'La proposta è già stata decisa');
  const byProposer = actor.userId === p.proposed_by;
  if (!byProposer) {
    const { confirmersOf } = await import('./role-governance.js');
    const admitted = await confirmersOf(tx, tenantId, p.proposed_by, p.proposed_by);
    if (!admitted.some((c) => c.id === actor.userId)) throw forbidden('Respinge la proposta la seconda persona ammessa; chi l’ha fatta la può annullare');
  }
  const status = byProposer ? 'cancelled' : 'rejected';
  // giro 30 (R28-1): esito ed evento li scrive la funzione del database
  await tx.execute(sql`select agh_access_mode_close(${id}::uuid, ${actor.userId}::uuid, ${status}, ${rationale})`);
  if (!byProposer) await enqueueNotification(tx, tenantId, { userIds: [p.proposed_by], event: 'access.strict_off_rejected', title: 'Proposta respinta: spegnere il governo rigoroso degli accessi', body: `Motivo: ${rationale?.trim() || 'non indicato'}`, link: null });
  return offProposalView(tx, tenantId, id);
}
