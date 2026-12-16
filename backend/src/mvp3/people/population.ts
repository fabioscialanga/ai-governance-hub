/**
 * Lettura della popolazione e indicatore `qualified_roles` (doc 01 §7). Calcolato dai dati, mai da numeri dichiarati.
 *  - denominatore: righe di ruoli CRITICI entrate nella popolazione entro la data e non terminate (con motivo
 *    documentato) a quella data. Le righe proposte (pending) contano subito (regola di asimmetria).
 *  - numeratore: di queste, quelle con una qualificazione `valid`/`expiring` alla data, NON in riesame, con prova ammessa
 *    dalla politica vigente a INIZIO PERIODO (mese della data), persona attiva.
 * Non entra nello score: `score-2.0.0` (peso 0,10) è una decisione successiva (D-M3-3). Qui solo il calcolo.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { aiSystems } from '../../db/schema.js';
import { addDays, today } from '../../util/dates.js';
import { assessmentConfirmations, grantRequests, learningAssessments, personLinkProposals, persons, personRoles, qualifications, reviewOpenings, roleProfiles } from '../schema.js';
import { qualificationIndependence } from './independence.js';
import { registerIndicator, type IndicatorComputation } from '../common/indicators.js';
import { EXPIRING_DAYS, type PolicyParams } from './constants.js';
import { firstOfMonth, policyInForce } from './policy.js';

export type QualificationRow = typeof qualifications.$inferSelect;

/** Stato effettivo alla data: le scadenze si calcolano, non dipendono dal job (che le rende persistenti, aggancio E10). */
export function effectiveQualificationStatus(q: Pick<QualificationRow, 'status' | 'validUntil'>, day = today()): string {
  if (q.status !== 'valid' && q.status !== 'expiring') return q.status;
  if (q.validUntil < day) return 'expired';
  if (q.validUntil <= addDays(day, EXPIRING_DAYS)) return 'expiring';
  return 'valid';
}

export type PopulationItem = {
  pr: typeof personRoles.$inferSelect;
  person: typeof persons.$inferSelect;
  role: typeof roleProfiles.$inferSelect;
  system: { id: string; name: string; ownerId: string | null; aiActCategory: string | null } | null;
  /** qualificazione mostrata; se non è più indipendente, ADESSO risulta «in riesame» (calcolato, senza scritture) */
  qualification: (QualificationRow & { evidenceKind: string; effectiveStatus: string; reviewReason: string | null }) | null;
  /** identità della persona adesso: linked | declared | pending_link | unresolved | closed */
  identity: 'linked' | 'declared' | 'pending_link' | 'unresolved' | 'contested' | 'closed';
  /** prossimo passo della riga, calcolato dai dati (non dallo stato memorizzato) */
  nextStep: 'resolve_identity' | 'resolve_contest' | 'await_link_confirmation' | 'record_assessment' | 'await_confirmation' | 'grant' | 'close_review' | null;
  openGrantTaskId: string | null;
  pendingConfirmationTaskId: string | null;
};

/** Tutte le righe della popolazione del tenant con persona, ruolo, impiego e qualificazione viva (o l'ultima). */
export async function loadPopulation(db: Executor, tenantId: string, day = today()): Promise<PopulationItem[]> {
  const rows = await db
    .select({ pr: personRoles, person: persons, role: roleProfiles })
    .from(personRoles)
    .innerJoin(persons, and(eq(persons.id, personRoles.personId), eq(persons.tenantId, personRoles.tenantId)))
    .innerJoin(roleProfiles, and(eq(roleProfiles.id, personRoles.roleProfileId), eq(roleProfiles.tenantId, personRoles.tenantId)))
    .where(eq(personRoles.tenantId, tenantId));
  const ids = rows.map((r) => r.pr.id);
  const quals = ids.length
    ? await db
        .select({ q: qualifications, a: learningAssessments, evidenceKind: learningAssessments.evidenceKind })
        .from(qualifications)
        .innerJoin(learningAssessments, and(eq(learningAssessments.id, qualifications.assessmentId), eq(learningAssessments.tenantId, qualifications.tenantId)))
        .where(and(eq(qualifications.tenantId, tenantId), inArray(qualifications.personRoleId, ids)))
    : [];
  const sysIds = [...new Set(rows.map((r) => r.pr.systemId).filter((x): x is string => !!x))];
  const systems = sysIds.length
    ? await db
        .select({ id: aiSystems.id, name: aiSystems.name, ownerId: aiSystems.ownerId, aiActCategory: aiSystems.aiActCategory })
        .from(aiSystems)
        .where(and(eq(aiSystems.tenantId, tenantId), inArray(aiSystems.id, sysIds)))
    : [];
  const openGrants = ids.length
    ? await db.select({ pr: grantRequests.personRoleId, taskId: grantRequests.taskId }).from(grantRequests).where(and(eq(grantRequests.tenantId, tenantId), inArray(grantRequests.personRoleId, ids), eq(grantRequests.status, 'open')))
    : [];
  const pendingConfs = ids.length
    ? await db
        .select({ pr: learningAssessments.personRoleId, taskId: assessmentConfirmations.taskId })
        .from(assessmentConfirmations)
        .innerJoin(learningAssessments, and(eq(learningAssessments.id, assessmentConfirmations.assessmentId), eq(learningAssessments.tenantId, assessmentConfirmations.tenantId)))
        .where(and(eq(assessmentConfirmations.tenantId, tenantId), inArray(learningAssessments.personRoleId, ids), eq(assessmentConfirmations.status, 'pending')))
    : [];
  const pendingLinks = new Set(
    (await db.select({ person: personLinkProposals.personId }).from(personLinkProposals).where(and(eq(personLinkProposals.tenantId, tenantId), eq(personLinkProposals.status, 'pending'), eq(personLinkProposals.mode, 'proposal')))).map((x) => x.person),
  );
  const rank = (s: string) => (['valid', 'expiring', 'under_review'].includes(s) ? 0 : 1);
  const out: PopulationItem[] = [];
  for (const r of rows) {
    const mine = quals
      .filter((x) => x.q.personRoleId === r.pr.id)
      .sort((a, b) => rank(a.q.status) - rank(b.q.status) || b.q.createdAt.getTime() - a.q.createdAt.getTime());
    let q = mine[0] as (typeof mine)[number] | undefined;
    let reviewReason: string | null = q?.q.status === 'under_review' && q.q.reviewTrigger === 'independence_lost' ? (await reviewReasonOf(db, tenantId, q.q.id)) : null;
    if (q && (q.q.status === 'valid' || q.q.status === 'expiring')) {
      const v = await qualificationIndependence(db, tenantId, q.q, q.a, r.pr.systemId, r.person);
      if (v) {
        q = { ...q, q: { ...q.q, status: 'under_review', reviewTrigger: 'independence_lost' } };
        reviewReason = v.reason;
      }
    }
    const identity = r.person.closedReason
      ? ('closed' as const)
      : r.person.contestedAt
        ? ('contested' as const)
        : r.person.userId
        ? ('linked' as const)
        : r.person.identityClearedAt
          ? ('declared' as const)
          : pendingLinks.has(r.person.id)
            ? ('pending_link' as const)
            : ('unresolved' as const);
    const openGrantTaskId = openGrants.find((g) => g.pr === r.pr.id)?.taskId ?? null;
    const pendingConfirmationTaskId = pendingConfs.find((g) => g.pr === r.pr.id)?.taskId ?? null;
    const st = q ? effectiveQualificationStatus(q.q, day) : null;
    const nextStep: PopulationItem['nextStep'] =
      r.pr.endedOn || identity === 'closed'
        ? null
        : identity === 'contested'
          ? 'resolve_contest'
          : identity === 'unresolved'
          ? 'resolve_identity'
          : identity === 'pending_link'
            ? 'await_link_confirmation'
            : pendingConfirmationTaskId
              ? 'await_confirmation'
              : openGrantTaskId
                ? 'grant'
                : st === 'under_review' && q!.q.reviewOutcome !== 'reassess'
                  ? 'close_review'
                  : st === 'valid' || st === 'expiring'
                    ? null
                    : 'record_assessment';
    out.push({
      ...r,
      system: systems.find((s) => s.id === r.pr.systemId) ?? null,
      qualification: q ? { ...q.q, evidenceKind: q.evidenceKind, effectiveStatus: st!, reviewReason } : null,
      identity,
      nextStep,
      openGrantTaskId,
      pendingConfirmationTaskId,
    });
  }
  return out;
}

async function reviewReasonOf(db: Executor, tenantId: string, qualificationId: string): Promise<string | null> {
  const [o] = await db
    .select({ reason: reviewOpenings.reason })
    .from(reviewOpenings)
    .where(and(eq(reviewOpenings.tenantId, tenantId), eq(reviewOpenings.qualificationId, qualificationId)));
  return o?.reason ?? null;
}

export function inDenominator(i: PopulationItem, day: string): boolean {
  return i.role.isCritical && i.pr.enteredPopulationOn <= day && (!i.pr.endedOn || i.pr.endedOn > day) && i.pr.membership !== 'excluded';
}

export function inNumerator(i: PopulationItem, day: string, policy: PolicyParams): boolean {
  if (!inDenominator(i, day) || i.person.status !== 'active' || !i.qualification) return false;
  const st = effectiveQualificationStatus(i.qualification, day);
  return (st === 'valid' || st === 'expiring') && (policy.admittedEvidence as string[]).includes(i.qualification.evidenceKind) && i.qualification.validFrom <= day;
}

export async function computeQualifiedRoles(db: Executor, tenantId: string, asOf = today(), policyOverride?: PolicyParams): Promise<IndicatorComputation & { pendingConfirmation: number; policyVersion: number | null }> {
  const pop = await loadPopulation(db, tenantId, asOf);
  const policy = policyOverride ? { versionNo: null, params: policyOverride } : await policyInForce(db, tenantId, firstOfMonth(asOf));
  const den = pop.filter((i) => inDenominator(i, asOf));
  const num = den.filter((i) => inNumerator(i, asOf, policy.params));
  return {
    numerator: num.length,
    denominator: den.length,
    pendingConfirmation: den.filter((i) => i.pr.membership === 'pending_confirmation').length,
    policyVersion: policy.versionNo,
    perimeter: {
      populationVersion: null,
      policyVersion: policy.versionNo,
      rows: den.length,
      // persone distinte: la soglia di numerosità si applica a queste (T-112)
      persons: new Set(den.map((i) => i.person.id)).size,
      pendingConfirmation: den.filter((i) => i.pr.membership === 'pending_confirmation').length,
    },
    inputs: { den: den.map((i) => i.pr.id).sort(), num: num.map((i) => i.pr.id).sort(), policy: policy.versionNo },
  };
}

export const QUALIFIED_ROLES_RULES = 'qualified-roles-1.0.0';

registerIndicator({
  key: 'qualified_roles',
  label: 'Ruoli critici con qualificazione valida',
  module: 'people',
  rulesVersion: QUALIFIED_ROLES_RULES,
  numerator: 'righe critiche non terminate con qualificazione valida o in scadenza, non in riesame, prova ammessa dalla politica vigente a inizio periodo',
  denominator: 'righe critiche entrate nella popolazione e non terminate con motivo documentato (le proposte contano subito)',
  perimeter: 'impieghi del tenant e ruoli trasversali critici',
  inScore: false,
  compute: (db, tenantId, asOf) => computeQualifiedRoles(db, tenantId, asOf),
});

/** Proposta per `score-2.0.0` (D-M3-3): NON attiva. Lo score resta `score-1.x` finché la decisione non è presa. */
export const SCORE_2_0_0_PROPOSAL = { rulesVersion: 'score-2.0.0', component: 'qualified_roles', weight: 0.1, active: false } as const;
