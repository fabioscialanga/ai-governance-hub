/**
 * Qualificatori degli utenti (DPO, responsabile proprietà industriale, legale): si aggiungono al ruolo, non lo sostituiscono.
 * T-115: nessuno designa sé stesso; la designazione è una PROPOSTA del CAIO che vale solo con la conferma di una seconda
 * persona (board, oppure un altro CAIO), diversa da chi propone e dalla persona designata. La conferma è una decisione
 * autonoma `qualifier_confirmation` (`POST /tasks/:id/decision`, azioni approve | reject). Tutto resta nel registro eventi.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { partiesOf, partyReasonOf, pickDecider, type DeciderPick, type Parties } from '../../domain/policy.js';
import { openDeciderMissing } from '../../domain/decider-missing.js';
import { handOverCredentials } from '../../domain/credential-handover.js';
import type { Executor } from '../../db/client.js';
import type { Principal } from '../../auth/types.js';
import { recordEvent } from '../../audit/audit.js';
import { conflict, forbidden, notFound, validationError } from '../../errors.js';
import { tasks, users } from '../../db/schema.js';
import { addDays, today } from '../../util/dates.js';
import { registerStandaloneHandler } from '../../workflow/engine.js';
import { userQualifiers } from '../schema.js';
import { segregationError, type Qualifier } from './access.js';

export const QUALIFIER_LABEL: Record<Qualifier, string> = {
  is_dpo: 'Responsabile della protezione dei dati (DPO)',
  is_ip_officer: 'Responsabile della proprietà industriale',
  is_legal_counsel: 'Legale',
};

export async function listQualifiers(db: Executor, tenantId: string) {
  const rows = await db
    .select({ q: userQualifiers, name: users.name })
    .from(userQualifiers)
    .innerJoin(users, eq(users.id, userQualifiers.userId))
    .where(and(eq(userQualifiers.tenantId, tenantId), inArray(userQualifiers.status, ['proposed', 'active'])));
  return rows.map((r) => ({
    id: r.q.id,
    userId: r.q.userId,
    userName: r.name,
    qualifier: r.q.qualifier,
    label: QUALIFIER_LABEL[r.q.qualifier as Qualifier],
    status: r.q.status,
    proposedBy: r.q.grantedBy,
    confirmedBy: r.q.confirmedBy,
    taskId: r.q.taskId,
    grantedAt: r.q.grantedAt.toISOString(),
    confirmedAt: r.q.confirmedAt?.toISOString() ?? null,
  }));
}

/** Chi conferma: un membro del board, altrimenti un altro CAIO; mai chi propone né la persona designata. */
const qualifierParties = (proposer: string | null, designated: string | null) => partiesOf([proposer, 'ha proposto la designazione'], [designated, 'è la persona designata']);
async function pickConfirmer(db: Executor, tenantId: string, parties: Parties): Promise<DeciderPick> {
  return pickDecider(db, tenantId, { roles: ['board', 'caio'], parties }); // punto unico (T-202); giro 23: con le origini
}

export async function proposeQualifier(db: Executor, p: Principal, userId: string, qualifier: Qualifier, rationale: string) {
  if (userId === p.userId) throw segregationError('Nessuno designa sé stesso: la designazione la propone un’altra persona', { userId });
  const [u] = await db.select().from(users).where(and(eq(users.tenantId, p.tenantId), eq(users.id, userId), eq(users.active, true)));
  if (!u) throw validationError('Utente non valido', { field: 'userId' });
  const existing = await db
    .select({ id: userQualifiers.id })
    .from(userQualifiers)
    .where(and(eq(userQualifiers.tenantId, p.tenantId), eq(userQualifiers.userId, userId), eq(userQualifiers.qualifier, qualifier), inArray(userQualifiers.status, ['proposed', 'active'])));
  if (existing.length) throw conflict('QUALIFIER_EXISTS', 'L’utente ha già questo qualificatore o una proposta in attesa');
  const parties = qualifierParties(p.userId, userId);
  const pick = await pickConfirmer(db, p.tenantId, parties);
  const confirmer = pick.userId;
  const [task] = await db
    .insert(tasks)
    .values({
      tenantId: p.tenantId,
      kind: 'decision',
      category: 'qualifier_confirmation',
      module: 'registry',
      title: `Confermare la designazione: ${QUALIFIER_LABEL[qualifier]} — ${u.name}`,
      summaryTitle: `Confermare ${u.name} come ${QUALIFIER_LABEL[qualifier]}`,
      contextLabel: 'Designazioni',
      consequenceIfIgnored: 'Finché non confermi, la designazione non vale (per il DPO: nessuna firma come DPO).',
      assigneeId: confirmer,
      requestedBy: p.userId,
      dueDate: addDays(today(), 10),
      allowedActions: ['approve', 'reject'],
      // segregazione del motore: chi propone non conferma
      assessedBy: p.userId,
    })
    .returning();
  const [row] = await db
    .insert(userQualifiers)
    .values({ tenantId: p.tenantId, userId, qualifier, rationale, grantedBy: p.userId, status: 'proposed', taskId: task.id })
    .returning();
  if (!confirmer) await openDeciderMissing(db, p.tenantId, task, pick, { roles: ['board', 'caio'], parties, what: `Designazione ${QUALIFIER_LABEL[qualifier]} di ${u.name}` });
  await recordEvent(db, p, p.tenantId, {
    action: 'mvp3.qualifier_proposed',
    entityType: 'user_qualifier',
    entityId: row.id,
    summary: `${QUALIFIER_LABEL[qualifier]}: proposta la designazione di ${u.name}, in attesa di conferma`,
    rationale,
    after: { userId, qualifier, confirmerId: confirmer, taskId: task.id },
  });
  return { id: row.id, userId, userName: u.name, qualifier, label: QUALIFIER_LABEL[qualifier], status: 'proposed' as const, taskId: task.id, confirmerId: confirmer };
}

registerStandaloneHandler('qualifier_confirmation', async (ctx, task, input) => {
  const actor = ctx.actor!;
  const [q] = await ctx.db
    .select()
    .from(userQualifiers)
    .where(and(eq(userQualifiers.tenantId, ctx.tenantId), eq(userQualifiers.taskId, task.id)))
    .for('update');
  if (!q || q.status !== 'proposed') throw conflict('QUALIFIER_STATE_CHANGED', 'La designazione non è più in attesa di conferma');
  const why = await partyReasonOf(ctx.db, ctx.tenantId, qualifierParties(q.grantedBy, q.userId), actor.userId, task.id);
  if (why) throw segregationError(`Conferma la designazione una persona diversa da chi la propone e da chi è designato: ${why}`, { qualifierId: q.id, rule: 'SoD-ORI-1', partyReason: why });
  const approve = input.action === 'approve';
  if (approve && actor.role !== 'board' && actor.role !== 'caio') throw forbidden('Conferma la designazione il vertice o un CAIO');
  await ctx.db
    .update(userQualifiers)
    .set(approve ? { status: 'active', confirmedBy: actor.userId, confirmedAt: new Date() } : { status: 'rejected' })
    .where(and(eq(userQualifiers.tenantId, ctx.tenantId), eq(userQualifiers.id, q.id)));
  await recordEvent(ctx.db, actor, ctx.tenantId, {
    action: approve ? 'mvp3.qualifier_granted' : 'mvp3.qualifier_rejected',
    entityType: 'user_qualifier',
    entityId: q.id,
    summary: `${QUALIFIER_LABEL[q.qualifier as Qualifier]}: designazione ${approve ? 'confermata' : 'respinta'}`,
    rationale: input.rationale,
    before: { status: 'proposed' },
    after: { status: approve ? 'active' : 'rejected', userId: q.userId, proposedBy: q.grantedBy },
  });
  // giro 25 (T-232): la qualifica dà un parere su tutta l'organizzazione; se le credenziali della persona sono passate
  // da altre persone si azzerano (nessun collegamento qui: attività ai ruoli di governo non legati a chi ha proposto)
  if (approve) {
    const [u] = await ctx.db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.tenantId, ctx.tenantId), eq(users.id, q.userId)));
    if (u) await handOverCredentials(ctx.db, actor, u, { proposerId: q.grantedBy ?? actor.userId, confirmerId: null, what: `Designazione ${QUALIFIER_LABEL[q.qualifier as Qualifier]} di ${u.name}` });
  }
});

export async function revokeQualifier(db: Executor, p: Principal, id: string, rationale: string) {
  const [row] = await db
    .select()
    .from(userQualifiers)
    .where(and(eq(userQualifiers.tenantId, p.tenantId), eq(userQualifiers.id, id)))
    .for('update');
  if (!row) throw notFound('Qualificatore');
  if (row.status === 'revoked' || row.status === 'rejected') throw conflict('QUALIFIER_REVOKED', 'Il qualificatore è già stato revocato o respinto');
  await db
    .update(userQualifiers)
    .set({ status: 'revoked', revokedAt: new Date(), revokedBy: p.userId })
    .where(and(eq(userQualifiers.tenantId, p.tenantId), eq(userQualifiers.id, id)));
  if (row.taskId && row.status === 'proposed') {
    await db
      .update(tasks)
      .set({ status: 'cancelled', outcome: 'withdrawn', outcomeRationale: rationale, completedAt: new Date() })
      .where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.id, row.taskId), eq(tasks.status, 'open')));
  }
  await recordEvent(db, p, p.tenantId, {
    action: 'mvp3.qualifier_revoked',
    entityType: 'user_qualifier',
    entityId: id,
    summary: `${QUALIFIER_LABEL[row.qualifier as Qualifier]}: designazione ${row.status === 'proposed' ? 'ritirata' : 'revocata'}`,
    rationale,
    before: { userId: row.userId, qualifier: row.qualifier, status: row.status },
    after: { status: 'revoked' },
  });
  return { id, revoked: true };
}
