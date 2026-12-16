/**
 * Chiarire l'identità di una persona — il primo passo, prima di ogni verifica (docs/analisi/10-mvp3/10-identita-delle-persone.md).
 *
 * Una persona «da chiarire» diventa, una volta sola e per sempre:
 *  - COLLEGATA a un utente: immediato se il nome corrisponde (l'utente riceve un'attività per contestarlo); con nome
 *    diverso è una proposta (`confirmMismatch: true`) che conferma l'utente scelto e, se esiste un utente dal nome simile
 *    diverso da quello scelto, anche una seconda persona (CAIO o Compliance);
 *  - oppure DICHIARATA non utente della piattaforma (da HR che non è tra i possibili utenti).
 * L'identità chiarita non cambia. Se è contestata dall'utente collegato, o HR la scopre sbagliata, la persona si CHIUDE
 * (`closePerson`): righe terminate, qualificazioni revocate, lavoro aperto annullato, collegamento tolto (l'utente resta
 * tra gli esclusi); HR inserisce una persona nuova. Chiudere una persona con qualificazioni vive richiede una seconda
 * persona (CAIO o Compliance); la contestazione dell'utente no (lo protegge e abbassa la copertura).
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { actorOrigins, assertAllowed, decideMvp3Act, partiesOf, partyReasonOf, pickDecider, type DeciderPick, type Parties } from '../../domain/policy.js';
import { openDeciderMissing } from '../../domain/decider-missing.js';
import type { Executor } from '../../db/client.js';
import type { Principal } from '../../auth/types.js';
import { recordEvent } from '../../audit/audit.js';
import { conflict, forbidden, notFound, validationError } from '../../errors.js';
import { tasks, users } from '../../db/schema.js';
import { addDays, today } from '../../util/dates.js';
import { registerStandaloneHandler } from '../../workflow/engine.js';
import { personLinkProposals, personRoles, persons, qualifications } from '../schema.js';
import { segregationError } from '../common/access.js';
import { identityOf, personIdentityUsers, similarName } from './identity.js';
import { closeOpenWork } from './grant.js';
import { pickHr } from './independence.js';

type PersonRow = typeof persons.$inferSelect;

/** Seconda persona (CAIO, poi Compliance) che non sia tra gli esclusi: scelta dal punto unico (T-202). */
const SECOND_ROLES = ['caio', 'compliance'] as const;
async function secondPerson(db: Executor, tenantId: string, parties: Parties): Promise<DeciderPick> {
  return pickDecider(db, tenantId, { roles: SECOND_ROLES, parties }); // giro 23: con le origini
}

async function userRow(db: Executor, tenantId: string, userId: string) {
  const [u] = await db.select({ id: users.id, name: users.name, role: users.role }).from(users).where(and(eq(users.tenantId, tenantId), eq(users.id, userId), eq(users.active, true)));
  return u ?? null;
}

async function assertUserLinkable(db: Executor, tenantId: string, userId: string) {
  const [taken] = await db.select({ id: persons.id }).from(persons).where(and(eq(persons.tenantId, tenantId), eq(persons.userId, userId)));
  if (taken) throw conflict('PERSON_EXISTS', 'Questo utente è già collegato a un’altra persona');
  const [open] = await db
    .select({ id: personLinkProposals.id })
    .from(personLinkProposals)
    .where(and(eq(personLinkProposals.tenantId, tenantId), eq(personLinkProposals.userId, userId), eq(personLinkProposals.status, 'pending'), eq(personLinkProposals.mode, 'proposal')));
  if (open) throw conflict('LINK_PENDING', 'C’è già una proposta di collegamento aperta per questo utente');
}

/** Attività all'utente collegato (o proposto): «Sei tu …?». */
async function linkTask(db: Executor, p: Principal, person: PersonRow, userId: string, mode: 'proposal' | 'notice') {
  const [t] = await db
    .insert(tasks)
    .values({
      tenantId: p.tenantId,
      kind: 'decision',
      category: 'person_link_confirmation',
      module: 'registry',
      title: mode === 'notice' ? `Sei stato collegato a «${person.displayName}»: se non sei tu, segnalalo` : `Sei tu «${person.displayName}»?`,
      summaryTitle: mode === 'notice' ? `Sei stato collegato a «${person.displayName}» nel registro delle competenze` : `Conferma se sei tu «${person.displayName}»`,
      contextLabel: 'Persone e competenze · collegamento al tuo utente',
      consequenceIfIgnored:
        mode === 'notice'
          ? 'Se non sei tu, segnalalo: vedresti nelle tue qualificazioni i dati di un’altra persona.'
          : 'Finché non confermi, la persona non è collegata al tuo utente e non si può verificare.',
      facts: [{ label: 'Persona', value: `${person.displayName} (${person.pseudonymCode})` }],
      assigneeId: userId,
      requestedBy: p.userId,
      dueDate: addDays(today(), 10),
      allowedActions: ['approve', 'reject'],
    })
    .returning();
  return t.id;
}

/** Collegamento contestuale alla creazione della persona (`newPerson.userId`, solo HR): solo con nome corrispondente. */
export async function checkLinkAtCreation(db: Executor, p: Principal, displayName: string, userId: string) {
  const u = await userRow(db, p.tenantId, userId);
  if (!u) throw validationError('Utente non valido', { field: 'userId' });
  await assertUserLinkable(db, p.tenantId, userId);
  if (!similarName(u.name, displayName)) {
    throw conflict('LINK_NAME_MISMATCH', 'Il nome dell’utente scelto non corrisponde a quello della persona: inserisci la persona senza utente e proponi il collegamento', {
      userName: u.name,
    });
  }
}

/** Dopo un collegamento immediato: attività all'utente per contestarlo. */
export async function noticeImmediateLink(db: Executor, p: Principal, person: PersonRow, userId: string, rationale: string) {
  const taskId = await linkTask(db, p, person, userId, 'notice');
  await db
    .insert(personLinkProposals)
    .values({ tenantId: p.tenantId, personId: person.id, userId, proposedBy: p.userId, mode: 'notice', status: 'pending', rationale, userTaskId: taskId, secondRequired: false });
  return taskId;
}

/**
 * `POST /people/persons/:id/link-user` (HR) — solo su una persona da chiarire. `userId: null` = «non è un utente della
 * piattaforma». Risposte: `{ personId, identity: 'linked', mode: 'immediate', noticeTaskId }` · 202 `{ personId,
 * identity: 'pending_link', mode: 'proposal', proposalId, userTaskId, secondTaskId }` · `{ personId, identity: 'declared' }`.
 */
export async function linkPersonUser(db: Executor, p: Principal, personId: string, userId: string | null, rationale: string, confirmMismatch = false) {
  const [person] = await db.select().from(persons).where(and(eq(persons.tenantId, p.tenantId), eq(persons.id, personId))).for('update');
  if (!person) throw notFound('Persona');
  const { state } = await identityOf(db, p.tenantId, person);
  if (state === 'closed') throw conflict('PERSON_CLOSED', 'La persona è chiusa: inseriscine una nuova');
  if (state === 'contested') throw conflict('CONTEST_PENDING', 'Il collegamento è stato contestato: decide una seconda persona prima di chiarire di nuovo l’identità');
  if (userId && person.contestedBy === userId) {
    throw conflict('CONTESTED_BY_USER', 'Questo utente ha già detto di non essere questa persona e una seconda persona ha deciso: non si ricollega a lui (il ciclo non si riapre). Collega l’utente giusto o dichiara che non è un utente.');
  }
  if (state === 'linked') throw conflict('PERSON_ALREADY_LINKED', 'L’identità della persona è già chiarita (collegata a un utente) e non cambia: se è sbagliata, chiudi la persona');
  if (state === 'declared') throw conflict('IDENTITY_ALREADY_CLEARED', 'L’identità della persona è già chiarita (non è un utente) e non cambia: se è sbagliata, chiudi la persona');
  if (state === 'pending_link') throw conflict('LINK_PENDING', 'C’è già una proposta di collegamento aperta per questa persona');
  const self = await personIdentityUsers(db, p.tenantId, person);

  // punto unico (T-202): una coincidenza che riguarda te la chiarisce un'altra persona
  assertAllowed(decideMvp3Act({ ...p, origins: await actorOrigins(db, p.tenantId, p.userId) }, { act: 'person.link_user', selfUsers: self, userId, personId }));
  if (userId === null) {
    await db
      .update(persons)
      .set({ possibleUserId: null, identityClearedBy: p.userId, identityClearedAt: new Date() })
      .where(and(eq(persons.tenantId, p.tenantId), eq(persons.id, personId)));
    await recordEvent(db, p, p.tenantId, {
      action: 'person.possible_match_cleared',
      entityType: 'person',
      entityId: personId,
      summary: `Persona ${person.pseudonymCode}: dichiarato che non è un utente della piattaforma${self.length ? ' (gli utenti dal nome simile restano esclusi)' : ''}`,
      rationale,
      after: { identity: 'declared', stillExcluded: self },
    });
    return { personId, identity: 'declared' as const };
  }

  const u = await userRow(db, p.tenantId, userId);
  if (!u) throw validationError('Utente non valido', { field: 'userId' });
  await assertUserLinkable(db, p.tenantId, userId);

  if (similarName(u.name, person.displayName)) {
    await db.update(persons).set({ userId, possibleUserId: null }).where(and(eq(persons.tenantId, p.tenantId), eq(persons.id, personId)));
    const noticeTaskId = await noticeImmediateLink(db, p, person, userId, rationale);
    await recordEvent(db, p, p.tenantId, {
      action: 'person.linked_to_user',
      entityType: 'person',
      entityId: personId,
      summary: `Persona ${person.pseudonymCode} collegata a un utente dal nome corrispondente (l’utente può contestarlo)`,
      rationale,
      after: { identity: 'linked', linkedUserId: userId, mode: 'immediate', noticeTaskId },
    });
    return { personId, identity: 'linked' as const, mode: 'immediate' as const, noticeTaskId };
  }
  if (!confirmMismatch) {
    throw conflict('LINK_NAME_MISMATCH', 'Il nome dell’utente scelto non corrisponde a quello della persona: per collegarla serve la conferma dell’utente (confirmMismatch: true)', {
      userName: u.name,
    });
  }
  if (userId === p.userId) throw segregationError('Non puoi proporre di collegare a te stesso una persona con un nome diverso dal tuo', { personId });
  const otherSimilar = self.filter((id) => id !== userId);
  const userTaskId = await linkTask(db, p, person, userId, 'proposal');
  let secondTaskId: string | null = null;
  if (otherSimilar.length) {
    const parties = partiesOf([p.userId, 'ha proposto il collegamento'], [userId, 'è l’utente scelto'], ...self.map((u) => [u, 'ha un nome simile a quello della persona'] as const));
    const pick = await secondPerson(db, p.tenantId, parties);
    const [t] = await db
      .insert(tasks)
      .values({
        tenantId: p.tenantId,
        kind: 'decision',
        category: 'person_link_second_approval',
        module: 'registry',
        title: `Confermare il collegamento di una persona a un utente dal nome diverso`,
        summaryTitle: `Collegare «${person.displayName}» all’utente ${u.name}?`,
        contextLabel: 'Persone e competenze · collegamento persona ↔ utente',
        consequenceIfIgnored: 'Finché non decidi, la persona resta da chiarire e non si può verificare.',
        facts: [
          { label: 'Persona', value: `${person.displayName} (${person.pseudonymCode})` },
          { label: 'Utente scelto', value: u.name },
          { label: 'Attenzione', value: 'Esiste un utente dal nome simile diverso da quello scelto: verifica che il collegamento sia corretto.' },
        ],
        assigneeId: pick.userId,
        requestedBy: p.userId,
        dueDate: addDays(today(), 10),
        allowedActions: ['approve', 'reject'],
        assessedBy: p.userId,
      })
      .returning();
    secondTaskId = t.id;
    if (!pick.userId) await openDeciderMissing(db, p.tenantId, t, pick, { roles: SECOND_ROLES, parties, what: `Collegamento della persona ${person.pseudonymCode}` });
  }
  const [row] = await db
    .insert(personLinkProposals)
    .values({ tenantId: p.tenantId, personId, userId, proposedBy: p.userId, mode: 'proposal', status: 'pending', rationale, userTaskId, secondRequired: !!secondTaskId, secondTaskId })
    .returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'person.link_proposed',
    entityType: 'person',
    entityId: personId,
    summary: `Persona ${person.pseudonymCode}: proposto il collegamento a un utente dal nome diverso, in attesa di conferma`,
    rationale,
    after: { proposalId: row.id, userId, userTaskId, secondTaskId },
  });
  return { personId, identity: 'pending_link' as const, mode: 'proposal' as const, proposalId: row.id, userTaskId, secondTaskId };
}

async function cancelTask(db: Executor, tenantId: string, taskId: string | null, why: string) {
  if (!taskId) return;
  await db
    .update(tasks)
    .set({ status: 'cancelled', outcome: 'withdrawn', outcomeRationale: why, completedAt: new Date() })
    .where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, taskId), eq(tasks.status, 'open')));
}

async function activateIfComplete(db: Executor, actor: Principal, pr: typeof personLinkProposals.$inferSelect) {
  if (pr.userDecision !== 'confirmed' || (pr.secondRequired && pr.secondDecision !== 'confirmed')) return;
  const [person] = await db.select().from(persons).where(and(eq(persons.tenantId, actor.tenantId), eq(persons.id, pr.personId))).for('update');
  if (!person || person.userId || person.identityClearedAt || person.closedReason) throw conflict('LINK_STATE_CHANGED', 'La persona è stata chiarita o chiusa nel frattempo');
  const [taken] = await db.select({ id: persons.id }).from(persons).where(and(eq(persons.tenantId, actor.tenantId), eq(persons.userId, pr.userId)));
  if (taken) throw conflict('PERSON_EXISTS', 'L’utente è già collegato a un’altra persona');
  await db.update(persons).set({ userId: pr.userId, possibleUserId: null }).where(and(eq(persons.tenantId, actor.tenantId), eq(persons.id, pr.personId)));
  await db.update(personLinkProposals).set({ status: 'confirmed', closedAt: new Date() }).where(and(eq(personLinkProposals.tenantId, actor.tenantId), eq(personLinkProposals.id, pr.id)));
  await recordEvent(db, actor, actor.tenantId, {
    action: 'person.linked_to_user',
    entityType: 'person',
    entityId: pr.personId,
    summary: `Persona ${person.pseudonymCode} collegata all’utente dopo la conferma`,
    after: { identity: 'linked', linkedUserId: pr.userId, mode: 'proposal', proposalId: pr.id },
  });
}

/**
 * Chiude la persona (identità contestata o sbagliata): righe terminate, qualificazioni vive revocate, lavoro aperto
 * annullato, collegamento tolto (l'ex utente resta tra gli esclusi come coincidenza), attività a HR per reinserirla.
 */
export async function closePerson(db: Executor, actor: Principal | null, tenantId: string, personId: string, reason: 'identity_contested' | 'identity_error', rationale: string) {
  const [person] = await db.select().from(persons).where(and(eq(persons.tenantId, tenantId), eq(persons.id, personId))).for('update');
  if (!person) throw notFound('Persona');
  if (person.closedReason) throw conflict('PERSON_CLOSED', 'La persona è già chiusa');
  const day = today();
  const why = reason === 'identity_contested' ? 'identità contestata dall’utente collegato' : 'identità della persona sbagliata';
  const rows = await db.select().from(personRoles).where(and(eq(personRoles.tenantId, tenantId), eq(personRoles.personId, personId)));
  for (const r of rows) {
    await closeOpenWork(db, actor, r.id, null, `persona chiusa: ${why}`, tenantId);
    await db
      .update(qualifications)
      .set({ status: 'revoked', revokedReason: `Persona chiusa: ${why}`, updatedAt: new Date() })
      .where(and(eq(qualifications.tenantId, tenantId), eq(qualifications.personRoleId, r.id), inArray(qualifications.status, ['valid', 'expiring', 'under_review'])));
    if (!r.endedOn) {
      await db
        .update(personRoles)
        .set({ endedOn: day < r.startedOn ? r.startedOn : day, endReason: 'identity_closed', endRationale: rationale, state: 'ended', updatedAt: new Date() })
        .where(and(eq(personRoles.tenantId, tenantId), eq(personRoles.id, r.id)));
    }
  }
  await db
    .update(personLinkProposals)
    .set({ status: 'cancelled', closedAt: new Date() })
    .where(and(eq(personLinkProposals.tenantId, tenantId), eq(personLinkProposals.personId, personId), eq(personLinkProposals.status, 'pending')));
  await db
    .update(persons)
    .set({ status: 'left', leftOn: day, closedReason: reason, closedBy: actor?.userId ?? null, userId: null, possibleUserId: person.userId ?? person.possibleUserId })
    .where(and(eq(persons.tenantId, tenantId), eq(persons.id, personId)));
  const hr = (await pickHr(db, tenantId, partiesOf([person.userId, 'risulta essere la persona'], [person.possibleUserId, 'risulta essere la persona']))).userId;
  await db.insert(tasks).values({
    tenantId,
    kind: 'action',
    category: 'person_reinsert',
    module: 'people',
    title: `Persona ${person.pseudonymCode} chiusa (${why}): inseriscila di nuovo con l’identità corretta`,
    contextLabel: 'Persone e competenze · identità',
    facts: [{ label: 'Perché', value: why }],
    assigneeId: hr,
    dueDate: addDays(day, 10),
  });
  await recordEvent(db, actor, tenantId, {
    action: 'person.closed',
    entityType: 'person',
    entityId: personId,
    summary: `Persona ${person.pseudonymCode} chiusa: ${why}. Righe terminate, qualificazioni revocate; si inserisce una persona nuova.`,
    rationale,
    after: { closedReason: reason, roles: rows.length },
  });
}

/** `POST /people/persons/:id/close` (HR): con qualificazioni vive serve la conferma di CAIO o Compliance. */
export async function requestClosePerson(db: Executor, p: Principal, personId: string, rationale: string) {
  const [person] = await db.select().from(persons).where(and(eq(persons.tenantId, p.tenantId), eq(persons.id, personId)));
  if (!person) throw notFound('Persona');
  if (person.closedReason) throw conflict('PERSON_CLOSED', 'La persona è già chiusa');
  if (person.contestedAt) throw conflict('CONTEST_PENDING', 'Il collegamento è stato contestato: la chiusura la decide la seconda persona incaricata');
  const live = await db
    .select({ id: qualifications.id })
    .from(qualifications)
    .innerJoin(personRoles, and(eq(personRoles.id, qualifications.personRoleId), eq(personRoles.tenantId, qualifications.tenantId)))
    .where(and(eq(qualifications.tenantId, p.tenantId), eq(personRoles.personId, personId), inArray(qualifications.status, ['valid', 'expiring', 'under_review'])));
  if (!live.length) {
    await closePerson(db, p, p.tenantId, personId, 'identity_error', rationale);
    return { personId, closed: true };
  }
  const [open] = await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.category, 'person_closure'), eq(tasks.resolvesCondition, `person:${personId}`), eq(tasks.status, 'open')));
  if (open) throw conflict('CLOSURE_PENDING', 'C’è già una richiesta di chiusura in attesa');
  const self = await personIdentityUsers(db, p.tenantId, person);
  const closeParties = partiesOf([p.userId, 'ha chiesto la chiusura'], ...self.map((u) => [u, 'risulta essere la persona'] as const));
  const closePick = await secondPerson(db, p.tenantId, closeParties);
  const [t] = await db
    .insert(tasks)
    .values({
      tenantId: p.tenantId,
      kind: 'decision',
      category: 'person_closure',
      module: 'people',
      title: `Chiudere la persona ${person.pseudonymCode}: identità sbagliata`,
      summaryTitle: `Chiudere ${person.pseudonymCode}? Ha ${live.length} qualificazioni vive, che verranno revocate`,
      contextLabel: 'Persone e competenze · identità',
      consequenceIfIgnored: 'Finché non decidi, la persona e le sue qualificazioni restano come sono.',
      facts: [{ label: 'Motivo indicato da HR', value: rationale.slice(0, 300) }],
      assigneeId: closePick.userId,
      requestedBy: p.userId,
      dueDate: addDays(today(), 5),
      allowedActions: ['approve', 'reject'],
      assessedBy: p.userId,
      resolvesCondition: `person:${personId}`,
    })
    .returning();
  if (!closePick.userId) await openDeciderMissing(db, p.tenantId, t, closePick, { roles: SECOND_ROLES, parties: closeParties, what: `Chiusura della persona ${person.pseudonymCode}` });
  await recordEvent(db, p, p.tenantId, {
    action: 'person.closure_requested',
    entityType: 'person',
    entityId: personId,
    summary: `Chiesta la chiusura della persona ${person.pseudonymCode} (identità sbagliata): decide una seconda persona`,
    rationale,
    after: { taskId: t.id, liveQualifications: live.length },
  });
  return { personId, closed: false, taskId: t.id };
}

registerStandaloneHandler('person_closure', async (ctx, task, input) => {
  const actor = ctx.actor!;
  const personId = (task.resolvesCondition ?? '').replace(/^person:/, '');
  const [person] = await ctx.db.select().from(persons).where(and(eq(persons.tenantId, ctx.tenantId), eq(persons.id, personId)));
  if (!person) throw notFound('Persona');
  const closeWhy = await partyReasonOf(ctx.db, ctx.tenantId, partiesOf(...(await personIdentityUsers(ctx.db, ctx.tenantId, person)).map((u) => [u, 'risulta essere la persona'] as const), [task.requestedBy, 'ha chiesto la chiusura']), actor.userId, task.id);
  if (closeWhy) throw segregationError(`Decide un’altra persona: ${closeWhy}`, { personId, rule: 'SoD-ORI-1', partyReason: closeWhy });
  if (input.action === 'approve') await closePerson(ctx.db, actor, ctx.tenantId, personId, 'identity_error', input.rationale);
  else
    await recordEvent(ctx.db, actor, ctx.tenantId, {
      action: 'person.closure_rejected',
      entityType: 'person',
      entityId: personId,
      summary: `Chiusura della persona ${person.pseudonymCode} respinta`,
      rationale: input.rationale,
    });
});

registerStandaloneHandler('person_link_confirmation', async (ctx, task, input) => {
  const actor = ctx.actor!;
  const [pr] = await ctx.db
    .select()
    .from(personLinkProposals)
    .where(and(eq(personLinkProposals.tenantId, ctx.tenantId), eq(personLinkProposals.userTaskId, task.id)))
    .for('update');
  if (!pr || pr.status !== 'pending') throw conflict('LINK_STATE_CHANGED', 'Il collegamento non è più in attesa');
  if (actor.userId !== pr.userId) throw forbidden('Conferma solo l’utente indicato');
  const yes = input.action === 'approve';
  await ctx.db
    .update(personLinkProposals)
    .set({ userDecision: yes ? 'confirmed' : 'rejected', userDecidedAt: new Date(), ...(yes ? {} : { status: 'rejected', closedAt: new Date() }) })
    .where(and(eq(personLinkProposals.tenantId, ctx.tenantId), eq(personLinkProposals.id, pr.id)));
  if (pr.mode === 'notice') {
    if (yes) {
      await ctx.db.update(personLinkProposals).set({ status: 'confirmed', closedAt: new Date() }).where(and(eq(personLinkProposals.tenantId, ctx.tenantId), eq(personLinkProposals.id, pr.id)));
    } else {
      // contestazione: l'utente non vede più nulla da subito; la persona resta (righe nel denominatore, scoperte) finché
      // una seconda persona non decide
      const [person] = await ctx.db.select().from(persons).where(and(eq(persons.tenantId, ctx.tenantId), eq(persons.id, pr.personId), isNull(persons.closedReason)));
      if (person && person.userId === pr.userId) await contestLink(ctx.db, actor, ctx.tenantId, person, pr.proposedBy, input.rationale);
    }
  } else if (yes) {
    await activateIfComplete(ctx.db, actor, { ...pr, userDecision: 'confirmed' });
  } else {
    await cancelTask(ctx.db, ctx.tenantId, pr.secondTaskId, 'l’utente indicato non è la persona');
  }
  await recordEvent(ctx.db, actor, ctx.tenantId, {
    action: yes ? 'person.link_confirmed_by_user' : 'person.link_contested_by_user',
    entityType: 'person',
    entityId: pr.personId,
    summary: yes ? 'L’utente conferma di essere la persona' : `L’utente dichiara di NON essere la persona${pr.mode === 'notice' ? ': collegamento staccato, decide una seconda persona' : ': proposta respinta'}`,
    rationale: input.rationale,
    after: { proposalId: pr.id, mode: pr.mode },
  });
});

registerStandaloneHandler('person_link_second_approval', async (ctx, task, input) => {
  const actor = ctx.actor!;
  const [pr] = await ctx.db
    .select()
    .from(personLinkProposals)
    .where(and(eq(personLinkProposals.tenantId, ctx.tenantId), eq(personLinkProposals.secondTaskId, task.id)))
    .for('update');
  if (!pr || pr.status !== 'pending') throw conflict('LINK_STATE_CHANGED', 'Il collegamento non è più in attesa');
  const why = await partyReasonOf(ctx.db, ctx.tenantId, partiesOf([pr.proposedBy, 'ha proposto il collegamento'], [pr.userId, 'è l’utente scelto']), actor.userId, task.id);
  if (why) throw segregationError(`Conferma il collegamento una persona diversa da chi lo propone e dall’utente scelto: ${why}`, { rule: 'SoD-ORI-1', partyReason: why });
  const yes = input.action === 'approve';
  const next = { ...pr, secondDecision: yes ? 'confirmed' : 'rejected', secondDecidedBy: actor.userId };
  await ctx.db
    .update(personLinkProposals)
    .set({ secondDecision: next.secondDecision, secondDecidedBy: actor.userId, secondDecidedAt: new Date(), ...(yes ? {} : { status: 'rejected', closedAt: new Date() }) })
    .where(and(eq(personLinkProposals.tenantId, ctx.tenantId), eq(personLinkProposals.id, pr.id)));
  if (yes) await activateIfComplete(ctx.db, actor, next);
  else await cancelTask(ctx.db, ctx.tenantId, pr.userTaskId, 'collegamento respinto dalla seconda persona');
  await recordEvent(ctx.db, actor, ctx.tenantId, {
    action: yes ? 'person.link_second_approved' : 'person.link_second_rejected',
    entityType: 'person',
    entityId: pr.personId,
    summary: `Collegamento persona ↔ utente ${yes ? 'approvato' : 'respinto'} dalla seconda persona`,
    rationale: input.rationale,
    after: { proposalId: pr.id },
  });
});

/**
 * Punto d'aggancio (decisione del proprietario ancora aperta): entro quanti giorni dal collegamento si può contestare.
 * `null` = sempre. Se si decide un termine, oltre il termine la contestazione diventa una segnalazione a HR invece di
 * staccare l'utente.
 */
export const CONTEST_WINDOW_DAYS: number | null = null;

/**
 * T-141: l'utente collegato dice «non sono io». Lo si stacca SUBITO (non vede più nulla, qualificazioni revocate, lavoro
 * aperto annullato, resta tra gli esclusi) ma la persona NON si chiude: le sue righe restano nel denominatore come
 * scoperte («identità contestata: da chiarire») finché una seconda persona — HR non coinvolto, altrimenti CAIO o
 * Compliance — decide: posto davvero non più occupato (chiude la persona) oppure persona da chiarire di nuovo.
 * Contestazione anomala (nome coincidente) segnalata; contestazione ripetuta dello stesso utente segnalata alla seconda
 * persona; chi ha contestato non si ricollega più a questa persona (409 CONTESTED_BY_USER): il ciclo non si riapre.
 */
export async function contestLink(db: Executor, actor: Principal, tenantId: string, person: PersonRow, linkedBy: string, rationale: string) {
  const userId = person.userId!;
  const [u] = await db.select({ name: users.name }).from(users).where(and(eq(users.tenantId, tenantId), eq(users.id, userId)));
  const anomalous = !!u && similarName(u.name, person.displayName);
  // ripetuta: lo stesso utente aveva già contestato questa persona o una persona reinserita con lo stesso nome
  const earlier = await db.select({ id: persons.id, displayName: persons.displayName }).from(persons).where(and(eq(persons.tenantId, tenantId), eq(persons.contestedBy, userId)));
  const repeated = person.contestedBy === userId || earlier.some((e) => e.id !== person.id && similarName(e.displayName, person.displayName));
  const rows = await db.select().from(personRoles).where(and(eq(personRoles.tenantId, tenantId), eq(personRoles.personId, person.id)));
  for (const r of rows) {
    await closeOpenWork(db, actor, r.id, null, 'identità contestata dall’utente collegato', tenantId);
    await db
      .update(qualifications)
      .set({ status: 'revoked', revokedReason: 'Identità contestata dall’utente collegato', updatedAt: new Date() })
      .where(and(eq(qualifications.tenantId, tenantId), eq(qualifications.personRoleId, r.id), inArray(qualifications.status, ['valid', 'expiring', 'under_review'])));
    if (!r.endedOn) await db.update(personRoles).set({ state: 'identified', updatedAt: new Date() }).where(and(eq(personRoles.tenantId, tenantId), eq(personRoles.id, r.id)));
  }
  await db
    .update(persons)
    .set({ userId: null, possibleUserId: userId, contestedBy: userId, contestedAt: new Date() })
    .where(and(eq(persons.tenantId, tenantId), eq(persons.id, person.id)));
  // seconda persona: HR non coinvolto (né chi ha collegato né chi contesta né un possibile utente), altrimenti CAIO o Compliance
  const involved = partiesOf([userId, 'ha contestato il collegamento'], [linkedBy, 'ha collegato la persona'], ...(await personIdentityUsers(db, tenantId, { ...person, userId: null, possibleUserId: userId })).map((u) => [u, 'risulta essere la persona'] as const));
  const hrPick = await pickHrOnly(db, tenantId, involved);
  const contestPick = hrPick.userId ? hrPick : await secondPerson(db, tenantId, involved);
  const second = contestPick.userId;
  const [contestTask] = await db.insert(tasks).values({
    tenantId,
    kind: 'decision',
    category: 'person_contest_resolution',
    module: 'people',
    title: `Identità contestata: decidere che cosa fare della persona ${person.pseudonymCode}`,
    summaryTitle: `L’utente collegato a ${person.pseudonymCode} dice di non essere quella persona: il ruolo resta scoperto finché non decidi`,
    contextLabel: 'Persone e competenze · identità contestata',
    consequenceIfIgnored: 'Finché non decidi, i ruoli della persona restano nel denominatore come scoperti.',
    facts: [
      { label: 'Persona', value: person.pseudonymCode },
      { label: 'Contestata da', value: u?.name ?? 'utente' },
      ...(anomalous ? [{ label: 'Anomalia', value: 'Il nome della persona coincide con quello dell’utente che contesta: verifica con lui e con HR prima di decidere.' }] : []),
      ...(repeated ? [{ label: 'Contestazione ripetuta', value: 'Lo stesso utente aveva già contestato questa persona (o una reinserita con lo stesso nome): la tua decisione è quella che conta, e lui non potrà esserle ricollegato.' }] : []),
    ],
    assigneeId: second,
    requestedBy: actor.userId,
    dueDate: addDays(today(), 10),
    allowedActions: ['approve', 'request_integration'],
    assessedBy: linkedBy,
    resolvesCondition: `person:${person.id}`,
  }).returning();
  if (!second) await openDeciderMissing(db, tenantId, contestTask, contestPick, { roles: ['hr', ...SECOND_ROLES], parties: involved, what: `Identità contestata della persona ${person.pseudonymCode}` });
  await recordEvent(db, actor, tenantId, {
    action: 'person.link_contested',
    entityType: 'person',
    entityId: person.id,
    summary: `Collegamento della persona ${person.pseudonymCode} contestato dall’utente${anomalous ? ' (anomalo: il nome coincide)' : ''}${repeated ? ' (contestazione ripetuta)' : ''}: ruoli scoperti, decide una seconda persona`,
    rationale,
    after: { contestedBy: userId, anomalous, repeated, roles: rows.length, deciderId: second },
  });
}

async function pickHrOnly(db: Executor, tenantId: string, parties: Parties): Promise<DeciderPick> {
  return pickDecider(db, tenantId, { roles: ['hr'], parties }); // punto unico (T-202); giro 23: con le origini
}

registerStandaloneHandler('person_contest_resolution', async (ctx, task, input) => {
  const actor = ctx.actor!;
  const personId = (task.resolvesCondition ?? '').replace(/^person:/, '');
  const [person] = await ctx.db.select().from(persons).where(and(eq(persons.tenantId, ctx.tenantId), eq(persons.id, personId))).for('update');
  if (!person || !person.contestedAt || person.closedReason) throw conflict('CONTEST_CLOSED', 'La contestazione è già stata decisa');
  const contestWhy = await partyReasonOf(ctx.db, ctx.tenantId, partiesOf([person.contestedBy, 'ha contestato il collegamento'], [task.assessedBy, 'ha collegato la persona'], ...(await personIdentityUsers(ctx.db, ctx.tenantId, person)).map((u) => [u, 'risulta essere la persona'] as const)), actor.userId, task.id);
  if (contestWhy) {
    throw segregationError(`Sei coinvolto nella contestazione: decide un’altra persona (${contestWhy})`, { personId, rule: 'SoD-ORI-1', partyReason: contestWhy });
  }
  if (input.action === 'approve') {
    await ctx.db.update(persons).set({ contestedAt: null }).where(and(eq(persons.tenantId, ctx.tenantId), eq(persons.id, personId)));
    await closePerson(ctx.db, actor, ctx.tenantId, personId, 'identity_contested', input.rationale);
    return;
  }
  // la persona c'è: torna «da chiarire» (l'utente che ha contestato resta tra gli esclusi)
  await ctx.db.update(persons).set({ contestedAt: null }).where(and(eq(persons.tenantId, ctx.tenantId), eq(persons.id, personId)));
  await recordEvent(ctx.db, actor, ctx.tenantId, {
    action: 'person.contest_resolved',
    entityType: 'person',
    entityId: personId,
    summary: `Contestazione decisa: la persona ${person.pseudonymCode} resta e va chiarita di nuovo (collegamento o dichiarazione)`,
    rationale: input.rationale,
  });
});