/**
 * Conferma della verifica e concessione della qualificazione (passo `grant` del workflow `qualification`, doc 01 §4.2).
 *
 * Sequenza unica (docs/analisi/10-mvp3/10-identita-delle-persone.md): identità → verifica → conferma → concessione.
 *  - conferma: se chi registra non è chi ha condotto la verifica, conferma il verificatore; se è la stessa persona e la
 *    persona non è collegata a un utente (dichiarata non utente), conferma un TESTIMONE di HR (o il CAIO);
 *  - concessione: decisione autonoma `qualification_grant` (`registerStandaloneHandler` del motore di MVP 1) con le
 *    condizioni del passo `grant`, tutte rigide; l'indipendenza è valutata adesso (independence.ts).
 * Nessun endpoint crea una qualificazione direttamente (405) e il database rifiuta una qualificazione senza decisione.
 */
import { and, desc, eq } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import type { Principal } from '../../auth/types.js';
import { recordEvent } from '../../audit/audit.js';
import { conflict, forbidden } from '../../errors.js';
import { aiSystems, decisions, tasks } from '../../db/schema.js';
import { userNames } from '../../domain/compliance.js';
import { addDays, addMonths, today } from '../../util/dates.js';
import { registerStandaloneHandler, type TaskRow } from '../../workflow/engine.js';
import { assessmentConfirmations, grantRequests, learningAssessments, personRoles, qualifications } from '../schema.js';
import { collectionClearance } from '../common/collections.js';
import { requireModule, segregationError } from '../common/access.js';
import { ITEMS } from './constants.js';
import { policyInForce } from './policy.js';
import type { PersonRow, PersonRoleRow, RoleProfileRow } from './service.js';
import { loadPersonRole } from './service.js';
import { personIdentityUsers, usersWithSimilarName } from './identity.js';
import { HR_ROLES, independenceViolation, participantsOf, pickHr } from './independence.js';
import { partiesOf, partyReasonOf, type DeciderPick, type Parties } from '../../domain/policy.js';
import { openDeciderMissing } from '../../domain/decider-missing.js';

type Ctx = { pr: PersonRoleRow; person: PersonRow; role: RoleProfileRow };
type AssessmentRow = typeof learningAssessments.$inferSelect;

/**
 * Punto d'aggancio (decisione del proprietario ancora aperta): separare chi dichiara l'identità, chi testimonia e chi
 * concede. Restituisce utenti da escludere come concedenti oltre a quelli già esclusi; oggi nessuno.
 */
export function extraGrantExclusions(_c: Ctx, _a: AssessmentRow): string[] {
  return [];
}

/** Conferma della verifica: del verificatore (registrata da altri) o di un testimone (stessa persona, persona non collegata). */
export async function openAssessmentConfirmation(db: Executor, p: Principal, c: Ctx, a: AssessmentRow, kind: 'assessor' | 'witness'): Promise<string> {
  await closeOpenWork(db, p, c.pr.id, a.id, 'registrata una verifica più recente');
  const names = await userNames(db, p.tenantId);
  let confirmer = a.assessorUserId;
  let witnessPick: DeciderPick | null = null;
  let witnessParties: Parties | null = null;
  if (kind === 'witness') {
    witnessParties = partiesOf([a.assessorUserId, 'ha condotto la verifica'], [a.recordedBy, 'ha registrato la verifica'], ...(await personIdentityUsers(db, p.tenantId, c.person)).map((u) => [u, 'è la persona verificata'] as const));
    witnessPick = await pickHr(db, p.tenantId, witnessParties);
    // giro 23 (T-229): nessuno ammesso → la conferma resta in attesa con «manca una persona ammessa» (mai un ripiego)
    confirmer = witnessPick.userId as string;
  }
  const texts =
    kind === 'witness'
      ? {
          title: `Confermare la verifica di ${c.person.pseudonymCode} (${c.role.name}) condotta e registrata da ${names.get(a.assessorUserId) ?? 'un utente'}`,
          summaryTitle: `La verifica di ${c.person.pseudonymCode} del ${a.assessedOn} è stata condotta e registrata dalla stessa persona: la confermi?`,
          contextLabel: 'Persone e competenze · conferma di una seconda persona',
          facts: [
            { label: 'Condotta e registrata da', value: names.get(a.assessorUserId) ?? 'utente sconosciuto' },
            { label: 'Perché', value: 'La persona non è un utente della piattaforma: una verifica fatta e registrata da una sola persona vale solo con la conferma di un’altra.' },
          ],
        }
      : {
          title: `Confermare di aver condotto la verifica di ${c.person.pseudonymCode} come ${c.role.name}`,
          summaryTitle: `Hai condotto tu la verifica di ${c.person.pseudonymCode} (${c.role.name}) del ${a.assessedOn}?`,
          contextLabel: 'Persone e competenze · conferma del verificatore',
          facts: [{ label: 'Verifica', value: `del ${a.assessedOn}, registrata da ${names.get(a.recordedBy) ?? 'un’altra persona'}` }],
        };
  const [task] = await db
    .insert(tasks)
    .values({
      tenantId: p.tenantId,
      systemId: c.pr.systemId,
      kind: 'decision',
      category: kind === 'witness' ? 'assessment_witness_confirmation' : 'assessment_confirmation',
      module: 'people',
      ...texts,
      consequenceIfIgnored: 'Finché non confermi, la verifica non vale e la qualificazione non si può concedere.',
      assigneeId: confirmer,
      requestedBy: p.userId,
      dueDate: addDays(today(), 10),
      allowedActions: ['approve', 'reject'],
    })
    .returning();
  await db.insert(assessmentConfirmations).values({ tenantId: p.tenantId, assessmentId: a.id, status: 'pending', taskId: task.id, kind, confirmerUserId: kind === 'witness' ? confirmer : null });
  if (kind === 'witness' && witnessPick && !witnessPick.userId) await openDeciderMissing(db, p.tenantId, task, witnessPick, { roles: HR_ROLES, parties: witnessParties!, what: `Conferma della verifica di ${c.person.pseudonymCode}` });
  await recordEvent(db, p, p.tenantId, {
    action: 'learning_assessment.confirmation_requested',
    entityType: 'learning_assessment',
    entityId: a.id,
    systemId: c.pr.systemId,
    summary:
      kind === 'witness'
        ? `Verifica di ${c.person.pseudonymCode} condotta e registrata dalla stessa persona: conta solo dopo la conferma di una seconda persona`
        : `Verifica di ${c.person.pseudonymCode} attribuita a un altro verificatore: conta solo dopo la sua conferma`,
    after: { taskId: task.id, assessorUserId: a.assessorUserId, kind, confirmerUserId: confirmer },
  });
  return task.id;
}

const confirmationHandler: Parameters<typeof registerStandaloneHandler>[1] = async (ctx, task, input) => {
  const actor = ctx.actor!;
  await requireModule(ctx.db, ctx.tenantId, 'people');
  const [conf] = await ctx.db
    .select()
    .from(assessmentConfirmations)
    .where(and(eq(assessmentConfirmations.tenantId, ctx.tenantId), eq(assessmentConfirmations.taskId, task.id)))
    .for('update');
  if (!conf || conf.status !== 'pending') {
    throw conflict('CONFIRMATION_CLOSED', conf?.status === 'superseded' ? 'Questa conferma non serve più: c’è una verifica più recente o la persona non ha più il ruolo' : 'Questa conferma è già stata decisa', {
      status: conf?.status ?? null,
    });
  }
  const [a] = await ctx.db.select().from(learningAssessments).where(and(eq(learningAssessments.tenantId, ctx.tenantId), eq(learningAssessments.id, conf.assessmentId)));
  // il testimone è chi ha l'attività (scelto dal punto unico, anche dopo «manca una persona ammessa»); mai chi ha condotto o registrato
  const expected = conf.kind === 'witness' ? conf.confirmerUserId ?? task.assigneeId : a.assessorUserId;
  if (!expected || actor.userId !== expected) throw forbidden('Conferma solo la persona indicata');
  if (conf.kind === 'witness') {
    const why = await partyReasonOf(ctx.db, ctx.tenantId, partiesOf([a.assessorUserId, 'ha condotto la verifica'], [a.recordedBy, 'ha registrato la verifica']), actor.userId, task.id);
    if (why) throw segregationError(`Conferma la verifica una persona diversa da chi l’ha condotta o registrata: ${why}`, { rule: 'SoD-ORI-1', partyReason: why });
  }
  const c = await loadPersonRole(ctx.db, ctx.tenantId, a.personRoleId, true);
  const confirm = input.action === 'approve';
  // giro 23 (T-229): nemmeno chi è legato per origine alla persona verificata
  if (confirm && (await partyReasonOf(ctx.db, ctx.tenantId, partiesOf(...(await personIdentityUsers(ctx.db, ctx.tenantId, c.person)).map((u) => [u, 'è la persona verificata'] as const)), actor.userId, task.id))) {
    throw segregationError('Risulti essere la persona verificata: la conferma la dà un’altra persona', { personRoleId: c.pr.id, systemId: c.pr.systemId });
  }
  await ctx.db
    .update(assessmentConfirmations)
    .set({ status: confirm ? 'confirmed' : 'rejected', decidedBy: actor.userId, decidedAt: new Date(), rationale: input.rationale })
    .where(and(eq(assessmentConfirmations.tenantId, ctx.tenantId), eq(assessmentConfirmations.id, conf.id)));
  if (!confirm && !c.pr.endedOn && c.pr.state === 'in_assessment') {
    await ctx.db.update(personRoles).set({ state: 'identified', updatedAt: new Date() }).where(and(eq(personRoles.tenantId, ctx.tenantId), eq(personRoles.id, c.pr.id)));
  }
  await recordEvent(ctx.db, actor, ctx.tenantId, {
    action: confirm ? 'learning_assessment.confirmed' : 'learning_assessment.annulled',
    entityType: 'learning_assessment',
    entityId: a.id,
    systemId: c.pr.systemId,
    summary: confirm ? `Verifica di ${c.person.pseudonymCode} confermata` : `Verifica di ${c.person.pseudonymCode} non confermata: annullata`,
    rationale: input.rationale,
    before: { confirmation: 'pending' },
    after: { confirmation: confirm ? 'confirmed' : 'rejected', kind: conf.kind },
  });
  // la richiesta di concessione nasce solo se questa è ancora la verifica più recente valida e la riga è aperta
  if (confirm && !c.pr.endedOn) {
    const latest = await latestCountingAssessment(ctx.db, ctx.tenantId, c.pr.id);
    if (latest?.id === a.id) await openGrantRequest(ctx.db, actor, c, a);
  }
};
// verificatore e testimone: stessa decisione, attività distinte (etichette proprie, T-141 giro 16)
registerStandaloneHandler('assessment_confirmation', confirmationHandler);
registerStandaloneHandler('assessment_witness_confirmation', confirmationHandler);

/** Ultima verifica della riga che non è stata rifiutata né sostituita. */
export async function latestCountingAssessment(db: Executor, tenantId: string, personRoleId: string): Promise<AssessmentRow | null> {
  const rows = await db
    .select({ a: learningAssessments, conf: assessmentConfirmations.status })
    .from(learningAssessments)
    .leftJoin(assessmentConfirmations, and(eq(assessmentConfirmations.assessmentId, learningAssessments.id), eq(assessmentConfirmations.tenantId, learningAssessments.tenantId)))
    .where(and(eq(learningAssessments.tenantId, tenantId), eq(learningAssessments.personRoleId, personRoleId)))
    .orderBy(desc(learningAssessments.recordedAt), desc(learningAssessments.id));
  return rows.find((r) => r.conf !== 'rejected' && r.conf !== 'superseded')?.a ?? null;
}

async function isConfirmed(db: Executor, tenantId: string, a: AssessmentRow): Promise<boolean> {
  const [c] = await db
    .select({ status: assessmentConfirmations.status })
    .from(assessmentConfirmations)
    .where(and(eq(assessmentConfirmations.tenantId, tenantId), eq(assessmentConfirmations.assessmentId, a.id)));
  // con una conferma (verificatore o testimone) vale solo se confermata; senza, solo se chi registra ha condotto
  return c ? c.status === 'confirmed' : a.recordedBy === a.assessorUserId;
}

/**
 * Fatti mostrati a chi concede. L'identità è già chiarita (sequenza unica) e non cambia: se cambia, la persona si chiude e
 * le attività aperte si annullano; i fatti restano quindi veri.
 */
async function grantFacts(db: Executor, tenantId: string, c: Ctx, a: AssessmentRow) {
  const names = await userNames(db, tenantId);
  const similar = c.person.userId ? [] : await usersWithSimilarName(db, tenantId, c.person.displayName);
  return [
    { label: 'Verifica', value: `del ${a.assessedOn}` },
    { label: 'Condotta da', value: names.get(a.assessorUserId) ?? 'utente sconosciuto' },
    { label: 'Registrata da', value: names.get(a.recordedBy) ?? 'utente sconosciuto' },
    ...(a.assessorUserId === a.recordedBy ? [{ label: 'Nota', value: 'La stessa persona ha condotto e registrato la verifica.' }] : []),
    {
      label: 'Identità',
      value: c.person.userId
        ? `Collegata all’utente ${names.get(c.person.userId) ?? 'sconosciuto'}.`
        : `Dichiarata non utente della piattaforma da ${names.get(c.person.identityClearedBy ?? '') ?? 'HR'}.`,
    },
    ...(similar.length
      ? [{ label: 'Attenzione', value: `Il nome è uguale o simile a quello di ${similar.map((u) => u.name).join(', ')}: questi utenti non verificano, non confermano e non concedono per questa persona.` }]
      : []),
  ];
}

/** Apre (o rinnova) la richiesta di concessione: un'attività di decisione a un HR terzo (o al CAIO). */
export async function openGrantRequest(db: Executor, p: Principal, c: Ctx, a: AssessmentRow): Promise<string | null> {
  await closeOpenWork(db, p, c.pr.id, a.id, 'registrata una verifica più recente');
  const ids = await personIdentityUsers(db, p.tenantId, c.person);
  const grantParties = partiesOf([a.assessorUserId, 'ha condotto la verifica'], [a.recordedBy, 'ha registrato la verifica'], ...ids.map((u) => [u, 'è la persona verificata'] as const), ...extraGrantExclusions(c, a).map((u) => [u, 'è esclusa dalla concessione'] as const));
  const grantPick = await pickHr(db, p.tenantId, grantParties);
  const assignee = grantPick.userId;
  const [system] = c.pr.systemId ? await db.select({ name: aiSystems.name }).from(aiSystems).where(and(eq(aiSystems.tenantId, p.tenantId), eq(aiSystems.id, c.pr.systemId))) : [];
  const [task] = await db
    .insert(tasks)
    .values({
      tenantId: p.tenantId,
      systemId: c.pr.systemId,
      kind: 'decision',
      category: 'qualification_grant',
      module: 'people',
      title: `Concedere la qualificazione di ${c.person.pseudonymCode} come ${c.role.name}`,
      summaryTitle: `Concedere la qualificazione di ${c.person.pseudonymCode} come ${c.role.name}`,
      contextLabel: `Persone e competenze · ${system?.name ?? 'ruolo trasversale'}`,
      consequenceIfIgnored: 'Finché non decidi, il ruolo resta scoperto e non conta tra i qualificati.',
      facts: await grantFacts(db, p.tenantId, c, a),
      assigneeId: assignee,
      requestedBy: p.userId,
      dueDate: addDays(today(), 5),
      allowedActions: ['approve', 'request_integration'],
      assessedBy: a.assessorUserId,
    })
    .returning();
  await db.insert(grantRequests).values({ tenantId: p.tenantId, personRoleId: c.pr.id, assessmentId: a.id, taskId: task.id, status: 'open' });
  if (!assignee) await openDeciderMissing(db, p.tenantId, task, grantPick, { roles: HR_ROLES, parties: grantParties, what: `Concessione della qualificazione di ${c.person.pseudonymCode}` });
  await recordEvent(db, p, p.tenantId, {
    action: 'qualification.grant_requested',
    entityType: 'person_role',
    entityId: c.pr.id,
    systemId: c.pr.systemId,
    summary: `Verifica valida: la concessione della qualificazione di ${c.person.pseudonymCode} passa a una decisione${assignee ? '' : ' (nessun decisore disponibile)'}`,
    after: { taskId: task.id, assessmentId: a.id, assigneeId: assignee },
  });
  return task.id;
}

/**
 * Chiude il lavoro aperto della riga (richieste di concessione e conferme in attesa), tranne quello della verifica
 * indicata: una verifica più recente, la fine della riga o la chiusura della persona lo rendono superato.
 */
export async function closeOpenWork(db: Executor, actor: Principal | null, personRoleId: string, exceptAssessmentId: string | null, why: string, tenantIdArg?: string): Promise<void> {
  const tenantId = tenantIdArg ?? actor?.tenantId;
  if (!tenantId) return;
  const now = new Date();
  const open = await db
    .select()
    .from(grantRequests)
    .where(and(eq(grantRequests.tenantId, tenantId), eq(grantRequests.personRoleId, personRoleId), eq(grantRequests.status, 'open')))
    .for('update');
  for (const g of open) {
    await db.update(grantRequests).set({ status: 'cancelled', closedAt: now }).where(and(eq(grantRequests.tenantId, tenantId), eq(grantRequests.id, g.id)));
    await db
      .update(tasks)
      .set({ status: 'cancelled', outcome: 'superseded', outcomeRationale: why, completedAt: now })
      .where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, g.taskId), eq(tasks.status, 'open')));
  }
  const pending = await db
    .select({ id: assessmentConfirmations.id, taskId: assessmentConfirmations.taskId, assessmentId: assessmentConfirmations.assessmentId })
    .from(assessmentConfirmations)
    .innerJoin(learningAssessments, and(eq(learningAssessments.id, assessmentConfirmations.assessmentId), eq(learningAssessments.tenantId, assessmentConfirmations.tenantId)))
    .where(and(eq(assessmentConfirmations.tenantId, tenantId), eq(learningAssessments.personRoleId, personRoleId), eq(assessmentConfirmations.status, 'pending')));
  for (const c of pending) {
    if (c.assessmentId === exceptAssessmentId) continue;
    await db.update(assessmentConfirmations).set({ status: 'superseded' }).where(and(eq(assessmentConfirmations.tenantId, tenantId), eq(assessmentConfirmations.id, c.id)));
    if (c.taskId) {
      await db
        .update(tasks)
        .set({ status: 'cancelled', outcome: 'superseded', outcomeRationale: why, completedAt: now })
        .where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, c.taskId), eq(tasks.status, 'open')));
    }
    await recordEvent(db, actor, tenantId, {
      action: 'learning_assessment.confirmation_superseded',
      entityType: 'learning_assessment',
      entityId: c.assessmentId,
      summary: `Conferma della verifica non più necessaria: ${why}`,
      before: { confirmation: 'pending' },
      after: { confirmation: 'superseded' },
    });
  }
}

export type GrantCondition = { key: string; label: string; satisfied: boolean; detail: string | null };

/** Condizioni del passo `grant` valutate ADESSO sui dati persistiti (stesso formato dei gate del motore). */
export async function grantConditions(
  db: Executor,
  tenantId: string,
  c: Ctx,
  assessmentId: string,
  granter: string | null = null,
): Promise<{ conditions: GrantCondition[]; assessment: AssessmentRow | null; validUntil: string | null; policyVersion: number }> {
  const latest = await latestCountingAssessment(db, tenantId, c.pr.id);
  const a = latest && latest.id === assessmentId ? latest : null;
  const confirmed = !!a && (await isConfirmed(db, tenantId, a));
  const policy = await policyInForce(db, tenantId);
  const day = today();
  let validUntil: string | null = null;
  if (a) {
    let months = c.role.validityMonths;
    if (c.role.isOversight && c.pr.systemId) {
      const [s] = await db.select({ cat: aiSystems.aiActCategory }).from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, c.pr.systemId)));
      if (s?.cat === 'high_risk') months = Math.min(months, policy.params.oversightHighRiskValidityMonths);
    }
    validUntil = addMonths(a.assessedOn, months);
  }
  const clearance = await collectionClearance(db, tenantId, 'qualification_register', ITEMS.grant);
  const violation = a ? await independenceViolation(db, tenantId, c.person, c.pr.systemId, await participantsOf(db, tenantId, a, granter)) : null;
  const identityOk = !c.person.closedReason && (!!c.person.userId || !!c.person.identityClearedAt);
  const conditions: GrantCondition[] = [
    {
      key: 'assessment_passed',
      label: 'Verifica superata con un metodo ammesso per il ruolo',
      satisfied: !!a && a.passed && a.methodAllowed && c.role.allowedMethods.includes(a.method),
      detail: a ? null : 'C’è una verifica più recente, oppure questa è stata annullata',
    },
    {
      key: 'assessment_confirmed',
      label: 'Verifica confermata (dal verificatore o da una seconda persona)',
      satisfied: confirmed,
      detail: a && !confirmed ? 'La conferma non è ancora arrivata' : null,
    },
    {
      key: 'evidence_admitted',
      label: 'Prova ammessa dalla politica formativa (non la sola frequenza)',
      satisfied: !!a && (policy.params.admittedEvidence as string[]).includes(a.evidenceKind),
      detail: a && !(policy.params.admittedEvidence as string[]).includes(a.evidenceKind) ? `«${a.evidenceKind}» non è una prova ammessa dalla politica v${policy.versionNo}` : null,
    },
    { key: 'role_still_held', label: 'La persona svolge ancora il ruolo', satisfied: !c.pr.endedOn && c.person.status === 'active', detail: null },
    { key: 'validity_in_future', label: 'La verifica è abbastanza recente da dare una qualificazione valida', satisfied: !!validUntil && validUntil > day, detail: null },
    {
      key: 'assessment_independent',
      label: 'Nessuno tra chi ha verificato, registrato, confermato e concede risulta essere la persona',
      satisfied: !violation,
      detail: violation ? violation.reason : null,
    },
    {
      key: 'identity_clarified',
      label: 'Identità della persona chiarita (collegata a un utente o dichiarata non utente)',
      satisfied: identityOk,
      detail: identityOk ? null : 'La persona è chiusa o la sua identità non è chiarita',
    },
    { key: 'collection_cleared', label: 'Informativa e scheda di rilevazione attive', satisfied: clearance.cleared, detail: clearance.cleared ? null : clearance.missing.join(' ') },
  ];
  return { conditions, assessment: a, validUntil, policyVersion: policy.versionNo };
}

/** Crea la qualificazione. Da chiamare SOLO dentro la decisione `approve` (il database lo verifica). */
export async function grantQualification(db: Executor, actor: Principal, task: TaskRow) {
  const [g] = await db
    .select()
    .from(grantRequests)
    .where(and(eq(grantRequests.tenantId, actor.tenantId), eq(grantRequests.taskId, task.id)))
    .for('update');
  if (!g || g.status !== 'open') throw conflict('GRANT_REQUEST_CLOSED', 'La richiesta di concessione non è più aperta');
  const c = await loadPersonRole(db, actor.tenantId, g.personRoleId, true);
  const [assessment] = await db.select().from(learningAssessments).where(and(eq(learningAssessments.tenantId, actor.tenantId), eq(learningAssessments.id, g.assessmentId)));
  // segregazione prima delle condizioni (403 prima del 409), come nel motore
  // giro 23 (T-229): stesse parti della scelta (persona, chi ha condotto o registrato la verifica), con le origini
  const ids = await personIdentityUsers(db, actor.tenantId, c.person);
  const selfWhy = await partyReasonOf(db, actor.tenantId, partiesOf(...[...ids, ...extraGrantExclusions(c, assessment)].map((u) => [u, 'è la persona verificata'] as const)), actor.userId, task.id);
  if (selfWhy) {
    throw segregationError(`Non puoi concedere una qualificazione a te stesso (${selfWhy})`, { personRoleId: c.pr.id, systemId: c.pr.systemId, partyReason: selfWhy });
  }
  const asWhy = assessment ? await partyReasonOf(db, actor.tenantId, partiesOf([assessment.assessorUserId, 'ha condotto la verifica'], [assessment.recordedBy, 'ha registrato la verifica']), actor.userId, task.id) : null;
  if (asWhy) {
    throw segregationError(`Chi ha condotto o registrato la verifica non può concedere la qualificazione (${asWhy})`, { personRoleId: c.pr.id, systemId: c.pr.systemId, partyReason: asWhy });
  }
  if (actor.role !== 'hr' && actor.role !== 'caio') throw forbidden('Concede la qualificazione HR (o il CAIO se nessun HR è terzo)');
  const ev = await grantConditions(db, actor.tenantId, c, g.assessmentId, actor.userId);
  const unmet = ev.conditions.filter((x) => !x.satisfied);
  if (unmet.length) {
    throw conflict('GATE_NOT_SATISFIED', 'Condizioni del gate non soddisfatte: la transizione è bloccata', {
      unmet: unmet.map((x) => ({ key: x.key, label: x.label, detail: x.detail })),
    });
  }
  const [dec] = await db
    .select({ id: decisions.id })
    .from(decisions)
    .where(and(eq(decisions.tenantId, actor.tenantId), eq(decisions.taskId, task.id), eq(decisions.action, 'approve')))
    .orderBy(desc(decisions.decidedAt), desc(decisions.id))
    .limit(1);
  // una qualificazione viva precedente (rinnovo, riesame con nuova verifica) è sostituita
  for (const st of ['valid', 'expiring', 'under_review'] as const) {
    await db
      .update(qualifications)
      .set({ status: 'superseded', updatedAt: new Date() })
      .where(and(eq(qualifications.tenantId, actor.tenantId), eq(qualifications.personRoleId, c.pr.id), eq(qualifications.status, st)));
  }
  const [q] = await db
    .insert(qualifications)
    .values({
      tenantId: actor.tenantId,
      personRoleId: c.pr.id,
      assessmentId: g.assessmentId,
      policyVersion: ev.policyVersion,
      validFrom: ev.assessment!.assessedOn,
      validUntil: ev.validUntil!,
      status: 'valid',
      grantedBy: actor.userId,
      decisionId: dec.id,
    })
    .returning();
  await db.update(grantRequests).set({ status: 'granted', closedAt: new Date() }).where(and(eq(grantRequests.tenantId, actor.tenantId), eq(grantRequests.id, g.id)));
  await db.update(personRoles).set({ state: 'qualified', updatedAt: new Date() }).where(and(eq(personRoles.tenantId, actor.tenantId), eq(personRoles.id, c.pr.id)));
  await recordEvent(db, actor, actor.tenantId, {
    action: 'qualification.granted',
    entityType: 'qualification',
    entityId: q.id,
    systemId: c.pr.systemId,
    summary: `Qualificazione di ${c.person.pseudonymCode} come ${c.role.name} concessa fino al ${q.validUntil}`,
    after: { personRoleId: c.pr.id, validFrom: q.validFrom, validUntil: q.validUntil, policyVersion: q.policyVersion, decisionId: dec.id },
  });
  return q;
}

registerStandaloneHandler('qualification_grant', async (ctx, task, input) => {
  const actor = ctx.actor!;
  await requireModule(ctx.db, ctx.tenantId, 'people');
  if (input.action === 'approve') {
    await grantQualification(ctx.db, actor, task);
    return;
  }
  // request_integration: si torna alla verifica
  const [g] = await ctx.db
    .select()
    .from(grantRequests)
    .where(and(eq(grantRequests.tenantId, ctx.tenantId), eq(grantRequests.taskId, task.id)))
    .for('update');
  if (!g || g.status !== 'open') throw conflict('GRANT_REQUEST_CLOSED', 'La richiesta di concessione non è più aperta');
  await ctx.db.update(grantRequests).set({ status: 'returned', closedAt: new Date() }).where(and(eq(grantRequests.tenantId, ctx.tenantId), eq(grantRequests.id, g.id)));
  const c = await loadPersonRole(ctx.db, ctx.tenantId, g.personRoleId, true);
  if (!c.pr.endedOn && c.pr.state === 'in_assessment') {
    await ctx.db.update(personRoles).set({ state: 'identified', updatedAt: new Date() }).where(and(eq(personRoles.tenantId, ctx.tenantId), eq(personRoles.id, c.pr.id)));
  }
  await recordEvent(ctx.db, actor, ctx.tenantId, {
    action: 'qualification.grant_returned',
    entityType: 'person_role',
    entityId: c.pr.id,
    systemId: c.pr.systemId,
    summary: `Concessione della qualificazione di ${c.person.pseudonymCode} non accordata: serve una nuova verifica`,
    rationale: input.rationale,
  });
});
