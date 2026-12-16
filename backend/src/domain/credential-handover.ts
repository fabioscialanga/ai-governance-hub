/**
 * Giro 25 (T-232): CREDENZIALI PASSATE DA ALTRI e promozione a un ruolo di governo o ad amministratore.
 *
 * Una persona creata (o reimpostata) con un ruolo ordinario riceve il collegamento da chi agisce, che ne sceglie la
 * password. Se poi diventa CAIO, vertice, Compliance, auditor o amministratore degli accessi, chi ne ha scelto la
 * password ne terrebbe il ruolo nuovo. Regola (variante scelta: «sempre, se c'è un'origine di credenziali»): quando la
 * promozione diventa effettiva (conferma della seconda persona o fine dell'attesa) e l'account ha una QUALUNQUE origine di
 * credenziali da un'altra persona (create, invite, credential_reset, link_delivered, recovery_after_wait — di qualunque
 * età, perché chi ha scelto una password la conosce anche dopo 12 mesi), nella stessa transazione:
 * - si chiudono le sessioni, si annullano password, secondo fattore, codici di recupero, dispositivi riconosciuti,
 *   collegamenti e sfide aperte;
 * - la persona non entra e non è scelta per decidere finché non imposta la password con il collegamento nuovo
 *   (`credentials_handover_at`);
 * - il collegamento nuovo NON torna a chi ha proposto: lo riceve chi conferma (regola del giro 20), oppure parte per
 *   e-mail se l'indirizzo è confermato dalla persona e l'invio è acceso (lo fa la rotta di conferma). Con l'attesa senza
 *   seconda persona non si consegna a nessuno: attività «Consegnare le credenziali» ai ruoli di governo non legati a chi
 *   propone, con avviso urgente.
 * Fa eccezione solo una password nata da un collegamento spedito all'indirizzo della persona (`credentials_source =
 * 'email'`): contano le origini successive.
 */
import { sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { addDays, today } from '../util/dates.js';

export const CREDENTIAL_ORIGIN_KINDS = ['create', 'invite', 'credential_reset', 'link_delivered', 'recovery_after_wait'] as const;
export const CREDENTIALS_HANDOVER = 'credentials_handover';
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;

const KIND_TEXT: Record<string, string> = {
  create: 'ha creato la persona e ne ha ricevuto il collegamento',
  invite: 'ha ricevuto il suo collegamento d’invito',
  credential_reset: 'ha ricevuto il suo collegamento di reimpostazione',
  link_delivered: 'ha ricevuto il suo collegamento dopo una conferma',
  recovery_after_wait: 'ha ricevuto il suo collegamento dopo l’attesa senza seconda persona',
};

export type CredentialOrigin = { originId: string; originName: string; kind: string; at: string; text: string };

/** Chi, oltre alla persona, ha avuto in mano le sue credenziali (origini che contano per la regola). */
export async function credentialOrigins(db: Executor, tenantId: string, userId: string): Promise<CredentialOrigin[]> {
  return rows<{ origin_user_id: string; name: string; kind: string; created_at: Date }>(
    await db.execute(sql`
      select o.origin_user_id, u.name, o.kind, o.created_at from account_origins o
      join users u on u.id = o.origin_user_id
      left join auth_accounts a on a.user_id = o.user_id
      where o.tenant_id = ${tenantId} and o.user_id = ${userId} and o.origin_user_id <> ${userId}
        and o.kind = any(string_to_array(${CREDENTIAL_ORIGIN_KINDS.join(',')}::text, ','))
        and not (a.credentials_source in ('email_confirmed', 'handover') and a.password_changed_at is not null and o.created_at < a.password_changed_at)
      order by o.created_at, o.id`),
  ).map((r) => ({ originId: r.origin_user_id, originName: r.name, kind: r.kind, at: new Date(r.created_at).toISOString(), text: `${r.name} ${KIND_TEXT[r.kind] ?? r.kind}` }));
}

/** Per la proposta (trasparenza, punto 2): da dove vengono le credenziali e che cosa succederà alla conferma. */
export async function credentialsNote(db: Executor, tenantId: string, userId: string, gains: boolean, opts: { handoverInvite?: boolean } = {}): Promise<{
  createdByName: string | null; createdAt: string | null; linkReceivedBy: { name: string; kind: string; at: string }[]; emailConfirmed: boolean;
  resetOnConfirm: boolean; newLinkTo: 'confirmer' | 'email' | 'none'; codeTo: 'proposer' | 'email' | 'none'; sentence: string;
}> {
  const origins = await credentialOrigins(db, tenantId, userId);
  // giro 26 (T-233): chi ha creato la persona e chi ne ha scelto l'indirizzo si dicono SEMPRE, anche quando le
  // credenziali attuali sono pulite (la creazione resta nel registro delle origini)
  const [acc] = rows<{ pending_handover: boolean; email_confirmed_at: Date | null; credentials_source: string | null; password_changed_at: Date | null; chooser: string | null; creator: string | null; created_at: Date | null }>(
    await db.execute(sql`
      select a.credentials_handover_at is not null as pending_handover, a.email_confirmed_at, a.credentials_source, a.password_changed_at, ch.name as chooser,
             (select u.name from account_origins o join users u on u.id = o.origin_user_id where o.user_id = a.user_id and o.kind = 'create' order by o.created_at limit 1) as creator,
             (select o.created_at from account_origins o where o.user_id = a.user_id and o.kind = 'create' order by o.created_at limit 1) as created_at
      from auth_accounts a left join users ch on ch.id = a.email_chosen_by where a.user_id = ${userId}`),
  );
  const createdBy = acc?.creator ?? null;
  const createdAt = acc?.created_at ? new Date(acc.created_at).toISOString() : null;
  const chooser = acc?.chooser ?? createdBy;
  const emailConfirmed = !!acc?.email_confirmed_at;
  const resetOnConfirm = gains && !!acc && origins.length > 0;
  const { emailEnabled } = await import('../email/outbox.js');
  // giro 27 (T-235): consegna a conoscenza divisa — il collegamento va SEMPRE a chi conferma; il codice di attivazione
  // a chi propone, oppure per e-mail all'indirizzo confermato dalla persona. Anche il nuovo collegamento chiesto per
  // una persona che aspetta la consegna (proposta «invite») segue la stessa via.
  // giro 28 (T-236): anche la creazione con ruolo di governo e il nuovo collegamento di chi governa; ma con l'invio acceso
  // e l'indirizzo confermato dalla persona (e senza consegna in sospeso) il collegamento intero va solo nella sua casella
  const mailbox = !!opts.handoverInvite && !resetOnConfirm && !acc?.pending_handover && emailConfirmed && emailEnabled();
  const split = !mailbox && (resetOnConfirm || !!opts.handoverInvite);
  const newLinkTo = mailbox ? 'email' : split ? 'confirmer' : 'none';
  const codeTo = !split ? 'none' : emailConfirmed && emailEnabled() ? 'email' : 'proposer';
  const clean = acc?.credentials_source === 'handover' ? 'con il collegamento consegnato di persona da chi ha confermato una nomina' : acc?.credentials_source === 'email_confirmed' ? 'con un collegamento arrivato all’indirizzo che aveva confermato' : null;
  const parts = [
    createdBy ? `Creata da ${createdBy} il ${createdAt!.slice(0, 10)}.` : 'Creata da riga di comando o dai dati iniziali (nessuna persona dell’organizzazione l’ha creata).',
    chooser ? `Indirizzo e-mail scelto da ${chooser}${emailConfirmed ? ' e poi confermato dalla persona' : ', NON confermato dalla persona'}.` : emailConfirmed ? 'L’indirizzo e-mail è confermato dalla persona.' : 'L’indirizzo e-mail NON è confermato dalla persona.',
    origins.length
      ? `Hanno avuto in mano le sue credenziali: ${origins.map((o) => `${o.text} (${o.at.slice(0, 10)})`).join('; ')}.`
      : clean && acc?.password_changed_at
        ? `La password attuale l’ha impostata la persona ${clean} (${new Date(acc.password_changed_at).toISOString().slice(0, 10)}): nessun altro la conosce.`
        : 'Nessun’altra persona ha avuto in mano le sue credenziali.',
    mailbox
      ? 'Alla conferma il nuovo collegamento partirà per e-mail all’indirizzo confermato dalla persona: nessun altro lo vede.'
      : split
      ? `${resetOnConfirm ? 'Alla conferma le sue credenziali saranno azzerate (password, secondo fattore, sessioni) e il' : 'Alla conferma il'} nuovo collegamento andrà a chi conferma, che lo consegna di persona: mai a chi propone. Il codice di attivazione, senza il quale il collegamento non apre nulla, ${codeTo === 'email' ? 'partirà per e-mail all’indirizzo confermato della persona' : 'lo leggerà una sola volta chi propone, mai chi conferma'}.`
      : gains
        ? 'Alla conferma le credenziali restano quelle attuali.'
        : '',
  ].filter(Boolean);
  const created = createdBy ? { originName: createdBy, at: createdAt! } : null;
  return {
    createdByName: created?.originName ?? null,
    createdAt: created?.at ?? null,
    linkReceivedBy: origins.map((o) => ({ name: o.originName, kind: o.kind, at: o.at })),
    emailConfirmed,
    resetOnConfirm,
    newLinkTo,
    codeTo,
    sentence: parts.join(' '),
  };
}

export type HandoverResult = { reset: boolean; deliverTo: string | null; origins: CredentialOrigin[]; sessionsClosed: number; taskId: string | null };

/**
 * Azzeramento (stessa transazione della promozione). `confirmerId` nullo = attesa senza seconda persona: nessun
 * collegamento, attività per i ruoli di governo non legati a chi propone.
 */
export async function handOverCredentials(db: Executor, actor: Principal, target: { id: string; name: string }, o: { proposerId: string; confirmerId: string | null; what: string }): Promise<HandoverResult> {
  const tenantId = actor.tenantId;
  // giro 29: con il governo rigoroso degli accessi spento le credenziali non si azzerano mai
  const { isStrictAccess } = await import('./strict-access.js');
  if (!(await isStrictAccess(db, tenantId))) return { reset: false, deliverTo: null, origins: [], sessionsClosed: 0, taskId: null };
  const [acc] = rows<{ user_id: string; credentials_source: string | null }>(await db.execute(sql`select user_id, credentials_source from auth_accounts where user_id = ${target.id}`));
  if (!acc) return { reset: false, deliverTo: null, origins: [], sessionsClosed: 0, taskId: null };
  const origins = await credentialOrigins(db, tenantId, target.id);
  if (!origins.length) return { reset: false, deliverTo: null, origins, sessionsClosed: 0, taskId: null };
  await db.execute(sql`
    update auth_accounts set password_hash = null, must_change_password = false, mfa_secret_enc = null, mfa_pending_enc = null, mfa_pending_at = null,
      mfa_enabled_at = null, mfa_last_step = null, device_epoch = device_epoch + 1, credentials_handover_at = now(),
      updated_at = now()
    where user_id = ${target.id}`);
  await db.execute(sql`delete from auth_recovery_codes where user_id = ${target.id}`);
  const closed = rows<{ id: string }>(await db.execute(sql`update auth_sessions set revoked_at = now(), revoked_reason = 'credentials_handover' where user_id = ${target.id} and revoked_at is null returning id`)).length;
  await db.execute(sql`update auth_tokens set revoked_at = now() where user_id = ${target.id} and used_at is null and revoked_at is null`);
  await db.execute(sql`update auth_challenges set consumed_at = now() where user_id = ${target.id} and consumed_at is null`);
  const who = origins.map((x) => x.text).join('; ');
  let taskId: string | null = null;
  // nessuna seconda persona: il collegamento non va a nessuno legato a chi propone; attività ai ruoli di governo liberi
  if (!o.confirmerId) taskId = await openHandoverTask(db, tenantId, target, { proposerId: o.proposerId, what: o.what, who });
  await recordEvent(db, actor, tenantId, {
    action: 'auth.credentials_handover',
    entityType: 'user',
    entityId: target.id,
    systemId: null,
    summary: `Credenziali di ${target.name} azzerate alla nomina (${o.what}): erano passate da altre persone (${who}); sessioni chiuse: ${closed}; collegamento nuovo ${o.confirmerId ? 'a chi conferma o per e-mail all’indirizzo confermato' : 'non consegnato a nessuno (attività ai ruoli di governo non legati a chi propone)'}`.slice(0, 1000),
    before: null,
    after: { origins: origins.map((x) => ({ originId: x.originId, kind: x.kind, at: x.at })), sessionsClosed: closed, deliverTo: o.confirmerId ? 'confirmer' : 'none', taskId },
  });
  return { reset: true, deliverTo: o.confirmerId, origins, sessionsClosed: closed, taskId };
}

/**
 * Attività «Consegnare le credenziali» ai ruoli di governo non legati a chi propone né alla persona, con avviso urgente.
 * Giro 27: anche quando il codice di attivazione non ha a chi andare (chi ha proposto non è più attivo).
 */
export async function openHandoverTask(db: Executor, tenantId: string, target: { id: string; name: string }, o: { proposerId: string; what: string; who: string; why?: string }): Promise<string> {
  const { ensureOrigins } = await import('./policy.js');
  const side = await ensureOrigins(db, tenantId, new Map([[o.proposerId, 'ha proposto la nomina'], [target.id, 'è la persona nominata']]));
  const gov = rows<{ id: string }>(
    await db.execute(sql`select u.id from users u left join auth_accounts a on a.user_id = u.id where u.tenant_id = ${tenantId} and u.active and (u.role in ('caio', 'board', 'compliance', 'auditor') or (a.is_admin and a.disabled_at is null)) order by u.id`),
  ).map((r) => r.id).filter((id) => !side.has(id));
  const why = o.why ?? 'nessuna seconda persona ha ricevuto il collegamento nuovo';
  await db.execute(sql`update tasks set status = 'cancelled', outcome = 'replaced', completed_at = now() where tenant_id = ${tenantId} and status = 'open' and category = ${CREDENTIALS_HANDOVER} and resolves_condition = ${`credentials:${target.id}`}`);
  const [t] = rows<{ id: string }>(
    await db.execute(sql`
      insert into tasks (tenant_id, kind, category, module, title, summary_title, context_label, consequence_if_ignored, note, facts, due_date, assignee_id, allowed_actions, gate, effects, resolves_condition)
      values (${tenantId}, 'action', ${CREDENTIALS_HANDOVER}, 'registry', ${`Consegnare le credenziali di ${target.name}`.slice(0, 300)}, 'Consegnare le credenziali', ${o.what.slice(0, 300)},
        'Finché la persona non riceve un collegamento nuovo e il codice di attivazione da due persone non legate a chi l’ha nominata, non entra e non esercita il ruolo.',
        ${`Le credenziali di ${target.name} sono passate da altre persone (${o.who}) e sono state azzerate quando ha ricevuto il nuovo potere (${o.what}); ${why}. Il collegamento nuovo non si consegna a chi ha proposto né a chi è legato a lui. Che cosa fare: un amministratore degli accessi non legato a chi ha proposto chiede un nuovo collegamento per la persona (Persone e accessi › Nuovo collegamento); una seconda persona conferma la richiesta e riceve il collegamento, chi l’ha chiesta legge il codice di attivazione; alla persona si danno di persona le due cose. Poi completa questa attività.`.slice(0, 2000)},
        ${JSON.stringify([{ label: 'Persona', value: target.name }, { label: 'Chi aveva le credenziali', value: o.who.slice(0, 500) }])}::jsonb,
        ${addDays(today(), 7)}, null, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, ${`credentials:${target.id}`}) returning id`),
  );
  if (gov.length) {
    await enqueueNotification(db, tenantId, {
      userIds: gov, event: 'auth.credentials_handover', urgent: true,
      title: `Urgente — credenziali di ${target.name} azzerate: serve un collegamento nuovo`.slice(0, 300),
      body: `${o.what}: ${why}; le credenziali erano passate da altre persone (${o.who}). Il collegamento nuovo non va a chi ha proposto né a chi è legato a lui: chiedilo tu da «Persone e accessi»; lo conferma una seconda persona e alla persona servono collegamento e codice.`.slice(0, 2000),
      link: { kind: 'task', id: t.id },
    });
  }
  return t.id;
}

/** La persona ha impostato la password con il collegamento nuovo: fine dell'azzeramento, attività chiuse. */
export async function closeHandover(db: Executor, tenantId: string, userId: string): Promise<void> {
  await db.execute(sql`update tasks set status = 'cancelled', outcome = 'credentials_restored', completed_at = now() where tenant_id = ${tenantId} and status = 'open' and category = ${CREDENTIALS_HANDOVER} and resolves_condition = ${`credentials:${userId}`}`);
}
