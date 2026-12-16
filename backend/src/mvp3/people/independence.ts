/**
 * Indipendenza di una verifica dalla persona verificata: UNA funzione, calcolata sullo stato attuale, usata ovunque —
 * alla registrazione, alla conferma, alla concessione e alla LETTURA (viste e indicatori).
 *
 * Una verifica è indipendente se nessuno tra chi l'ha condotta, registrata, confermata (verificatore o testimone) e chi
 * ha concesso la qualificazione risulta essere la persona (identity.ts `personIdentityUsers`: collegato, coincidenza,
 * proposto, nome uguale o simile) e, per una persona non collegata, se non l'ha condotta chi ha inserito la persona né
 * l'owner dell'impiego.
 *
 * Alla lettura l'indipendenza si CALCOLA (nessuna scrittura): una qualificazione non indipendente non conta e si mostra
 * «in riesame». Lo stato, l'evento e l'attività li scrive un punto solo, idempotente (`applyIndependenceLoss`).
 */
import { and, eq, inArray } from 'drizzle-orm';
import { ensureOrigins, partiesOf, partyReasonOf, pickDecider, type DeciderPick, type Parties } from '../../domain/policy.js';
import type { Executor } from '../../db/client.js';
import { recordEvent } from '../../audit/audit.js';
import { aiSystems, tasks, users } from '../../db/schema.js';
import { addDays, today } from '../../util/dates.js';
import { assessmentConfirmations, learningAssessments, persons, personRoles, qualifications, reviewOpenings } from '../schema.js';
import { personIdentityUsers } from './identity.js';

type PersonRow = typeof persons.$inferSelect;

export type Participants = {
  assessorUserId: string;
  recordedBy: string;
  /** chi ha confermato (o deve confermare) la verifica: verificatore o testimone */
  confirmers?: string[];
  grantedBy?: string | null;
};

export type Violation = { who: 'assessor' | 'recorder' | 'confirmer' | 'granter'; why: 'self' | 'creator' | 'owner'; reason: string };

/** Partecipanti di una verifica registrata (conferme comprese). */
export async function participantsOf(db: Executor, tenantId: string, a: typeof learningAssessments.$inferSelect, grantedBy?: string | null): Promise<Participants> {
  const confs = await db
    .select({ decidedBy: assessmentConfirmations.decidedBy, confirmer: assessmentConfirmations.confirmerUserId, status: assessmentConfirmations.status })
    .from(assessmentConfirmations)
    .where(and(eq(assessmentConfirmations.tenantId, tenantId), eq(assessmentConfirmations.assessmentId, a.id)));
  const confirmers = confs.flatMap((c) => (c.status === 'confirmed' && c.decidedBy ? [c.decidedBy] : c.status === 'pending' && c.confirmer ? [c.confirmer] : []));
  return { assessorUserId: a.assessorUserId, recordedBy: a.recordedBy, confirmers, grantedBy: grantedBy ?? null };
}

/** La funzione unica. `null` = indipendente. */
export async function independenceViolation(db: Executor, tenantId: string, person: PersonRow, systemId: string | null, p: Participants, ids?: string[]): Promise<Violation | null> {
  const self = ids ?? (await personIdentityUsers(db, tenantId, person));
  // giro 23 (T-229): «la persona stessa» comprende chi è legato per origine ai suoi utenti (nei due versi, 12 mesi)
  const linked = await ensureOrigins(db, tenantId, partiesOf(...self.map((u) => [u, 'è la persona verificata'] as const)));
  const is = (u: string | null | undefined) => !!u && (self.includes(u) || linked.has(u));
  const tail = (u: string | null | undefined) => (u && !self.includes(u) ? ' (o vi è legato per origine)' : '');
  if (is(p.assessorUserId)) return { who: 'assessor', why: 'self', reason: `chi ha condotto la verifica risulta essere la persona stessa${tail(p.assessorUserId)}` };
  if (is(p.recordedBy)) return { who: 'recorder', why: 'self', reason: `chi ha registrato la verifica risulta essere la persona stessa${tail(p.recordedBy)}` };
  const conf = (p.confirmers ?? []).find((u) => is(u));
  if (conf) return { who: 'confirmer', why: 'self', reason: `chi ha confermato la verifica risulta essere la persona stessa${tail(conf)}` };
  if (p.grantedBy && is(p.grantedBy)) return { who: 'granter', why: 'self', reason: `chi ha concesso la qualificazione risulta essere la persona stessa${tail(p.grantedBy)}` };
  if (!person.userId) {
    if (person.createdBy && p.assessorUserId && (await partyReasonOf(db, tenantId, partiesOf([person.createdBy, 'ha inserito la persona']), p.assessorUserId))) return { who: 'assessor', why: 'creator', reason: 'la verifica l’ha condotta chi ha inserito la persona (o chi vi è legato per origine)' };
    if (systemId) {
      const [s] = await db.select({ ownerId: aiSystems.ownerId }).from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, systemId)));
      if (s?.ownerId && p.assessorUserId && (await partyReasonOf(db, tenantId, partiesOf([s.ownerId, 'è owner dell’impiego']), p.assessorUserId))) return { who: 'assessor', why: 'owner', reason: 'la verifica l’ha condotta l’owner dell’impiego su una persona non collegata a un utente' };
    }
  }
  return null;
}

/** Utente di HR (o CAIO) che non è tra gli esclusi: per le attività di riesame e di conferma. */
export async function pickHr(db: Executor, tenantId: string, parties: Parties): Promise<DeciderPick> {
  return pickDecider(db, tenantId, { roles: HR_ROLES, parties }); // punto unico (T-202); giro 23: con le origini
}
export const HR_ROLES = ['hr', 'caio'] as const;
/** Giro 23 (T-229): esclusi con il motivo (mai id nudi alla scelta di chi decide). */
export const idsAsParties = (ids: Iterable<string | null | undefined>, why: string): Parties => partiesOf(...[...ids].map((u) => [u, why] as const));

/**
 * Indipendenza di una qualificazione viva, calcolata ADESSO senza scrivere nulla (viste, «Le mie qualificazioni»,
 * indicatori). 
ull = indipendente.
 */
export async function qualificationIndependence(db: Executor, tenantId: string, q: typeof qualifications.$inferSelect, a: typeof learningAssessments.$inferSelect, systemId: string | null, person: PersonRow): Promise<Violation | null> {
  return independenceViolation(db, tenantId, person, systemId, await participantsOf(db, tenantId, a, q.grantedBy));
}

/**
 * Scrittura del passaggio «in riesame» per indipendenza persa: UN punto solo (job delle scadenze, src/mvp3/jobs.ts; e
 * la chiusura di un riesame), idempotente. L'aggiornamento è condizionato («solo se ancora viva») e il registro
 * `qualification_review_openings` ha un vincolo unico per qualificazione e motivo: evento e attività nascono una volta.
 */
export async function applyIndependenceLoss(db: Executor, tenantId: string, onlyQualificationId?: string): Promise<number> {
  const live = await db
    .select({ q: qualifications, a: learningAssessments, pr: personRoles, person: persons })
    .from(qualifications)
    .innerJoin(learningAssessments, and(eq(learningAssessments.id, qualifications.assessmentId), eq(learningAssessments.tenantId, qualifications.tenantId)))
    .innerJoin(personRoles, and(eq(personRoles.id, qualifications.personRoleId), eq(personRoles.tenantId, qualifications.tenantId)))
    .innerJoin(persons, and(eq(persons.id, personRoles.personId), eq(persons.tenantId, personRoles.tenantId)))
    .where(and(eq(qualifications.tenantId, tenantId), inArray(qualifications.status, ['valid', 'expiring']), ...(onlyQualificationId ? [eq(qualifications.id, onlyQualificationId)] : [])));
  let n = 0;
  for (const { q, a, pr, person } of live) {
    const v = await qualificationIndependence(db, tenantId, q, a, pr.systemId, person);
    if (!v) continue;
    const now = new Date();
    const updated = await db
      .update(qualifications)
      .set({ status: 'under_review', reviewTrigger: 'independence_lost', reviewOpenedAt: now, reviewOutcome: null, reviewClosedAt: null, reviewClosedBy: null, updatedAt: now })
      .where(and(eq(qualifications.tenantId, tenantId), eq(qualifications.id, q.id), inArray(qualifications.status, ['valid', 'expiring'])))
      .returning({ id: qualifications.id });
    if (!updated.length) continue; // già passata da un altro giro
    const opened = await db
      .insert(reviewOpenings)
      .values({ tenantId, qualificationId: q.id, reviewTrigger: 'independence_lost', reason: v.reason })
      .onConflictDoNothing()
      .returning({ id: reviewOpenings.id });
    if (!opened.length) continue;
    n++;
    if (!pr.endedOn) await db.update(personRoles).set({ state: 'under_review', updatedAt: now }).where(and(eq(personRoles.tenantId, tenantId), eq(personRoles.id, pr.id)));
    const ids = await personIdentityUsers(db, tenantId, person);
    const assignee = (await pickHr(db, tenantId, partiesOf(...ids.map((u) => [u, 'è la persona verificata'] as const), [a.assessorUserId, 'ha condotto la verifica'], [a.recordedBy, 'ha registrato la verifica']))).userId;
    const [task] = await db
      .insert(tasks)
      .values({
        tenantId,
        systemId: pr.systemId,
        kind: 'action',
        category: 'qualification_independence_review',
        module: 'people',
        title: `Riesaminare la qualificazione di ${person.pseudonymCode}: ${v.reason}`,
        summaryTitle: `La qualificazione di ${person.pseudonymCode} non conta più: ${v.reason}`,
        contextLabel: 'Persone e competenze · riesame',
        consequenceIfIgnored: 'Finché il riesame resta aperto la qualificazione non conta; serve una nuova verifica indipendente.',
        facts: [{ label: 'Perché', value: v.reason }],
        assigneeId: assignee,
        dueDate: addDays(today(), 10),
      })
      .returning({ id: tasks.id });
    await db.update(reviewOpenings).set({ taskId: task.id }).where(and(eq(reviewOpenings.tenantId, tenantId), eq(reviewOpenings.id, opened[0].id)));
    await recordEvent(db, null, tenantId, {
      action: 'qualification.independence_lost',
      entityType: 'qualification',
      entityId: q.id,
      systemId: pr.systemId,
      summary: `Qualificazione di ${person.pseudonymCode} in riesame: ${v.reason}. Non conta più finché non c’è una nuova verifica indipendente.`,
      before: { status: q.status },
      after: { status: 'under_review', reviewTrigger: 'independence_lost', who: v.who, why: v.why, taskId: task.id },
    });
  }
  return n;
}