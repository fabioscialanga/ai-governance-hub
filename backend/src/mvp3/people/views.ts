/**
 * Viste del presidio «Persone e competenze» con i livelli di visibilità dei dati personali (CC-7), applicati da un
 * serializzatore unico: nessuna rotta restituisce più dati di quelli del livello del chiamante.
 *  - individual: HR (e l'interessato per sé, in /me/qualifications) → nome, rapporto, date;
 *  - role_limited: owner dell'impiego per le righe dei PROPRI impieghi → nome solo dei sorveglianti, «qualificato sì/no
 *    fino al…», niente metodi né punteggi;
 *  - pseudonymous: auditor → pseudonimo, senza nome;
 *  - aggregate: tutti gli altri → solo aggregati con la soglia CC-3 (vista d'insieme).
 * Nessun ordinamento per esito o punteggio: l'ordine è fisso (classe di priorità, scadenza, pseudonimo).
 */
import { and, asc, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import type { Principal } from '../../auth/types.js';
import { forbidden } from '../../errors.js';
import { userNames } from '../../domain/compliance.js';
import { addDays, addMonths, today } from '../../util/dates.js';
import { persons, personRoles, trainingParticipations, literacyMeasures, roleProfiles } from '../schema.js';
import { getKMin } from '../common/settings.js';
import { bandNumerators, suppress } from '../common/threshold.js';
import { collectionClearance, DESTINATION_CONSTRAINTS } from '../common/collections.js';
import { BASIS_LABEL, FAMILY_LABEL } from './constants.js';
import { firstOfMonth, policyInForce } from './policy.js';
import { effectiveQualificationStatus, inDenominator, inNumerator, loadPopulation, QUALIFIED_ROLES_RULES, SCORE_2_0_0_PROPOSAL, type PopulationItem } from './population.js';

export type Visibility = 'individual' | 'role_limited' | 'pseudonymous' | 'aggregate';

export function rowVisibility(p: Principal, i: PopulationItem): Visibility | null {
  if (p.role === 'hr') return 'individual';
  if (p.role === 'system_owner') return i.system && i.system.ownerId === p.userId ? 'role_limited' : null;
  if (p.role === 'auditor') return 'pseudonymous';
  return null;
}

export function listVisibility(p: Principal): Visibility {
  if (p.role === 'hr') return 'individual';
  if (p.role === 'system_owner') return 'role_limited';
  if (p.role === 'auditor') return 'pseudonymous';
  throw forbidden('L’elenco delle persone è visibile solo a HR, agli owner per i propri impieghi e all’auditor in forma pseudonima');
}

/** Serializzatore unico di una riga della popolazione per livello. */
export function personRoleView(i: PopulationItem, level: Visibility, day = today()) {
  const q = i.qualification;
  const qual = q
    ? { status: effectiveQualificationStatus(q, day), validUntil: q.validUntil, ...(level === 'role_limited' ? {} : { id: q.id, validFrom: q.validFrom, reviewTrigger: q.reviewTrigger, reviewReason: q.reviewReason }) }
    : null;
  const base = {
    id: i.pr.id,
    pseudonym: i.person.pseudonymCode,
    roleProfileId: i.role.id,
    roleName: i.role.name,
    family: i.role.family,
    isCritical: i.role.isCritical,
    systemId: i.pr.systemId,
    systemName: i.system?.name ?? null,
    priorityClass: i.pr.priorityClass,
    // lo stato dice la verità: «in verifica» solo se c'è davvero una conferma o una concessione in attesa
    state: i.pr.state === 'in_assessment' && i.nextStep !== 'await_confirmation' && i.nextStep !== 'grant' ? 'identified' : i.pr.state,
    identity: i.identity,
    nextStep: i.nextStep,
    endedOn: i.pr.endedOn,
    qualification: qual,
  };
  if (level === 'individual') {
    return {
      ...base,
      personId: i.person.id,
      displayName: i.person.displayName,
      employmentType: i.person.employmentType,
      basis: i.pr.basis,
      source: i.pr.source,
      membership: i.pr.membership,
      startedOn: i.pr.startedOn,
      enteredPopulationOn: i.pr.enteredPopulationOn,
    };
  }
  if (level === 'role_limited') {
    // il nome dei sorveglianti è già noto all'owner dall'assegnazione; degli altri solo lo pseudonimo
    return { ...base, ...(i.role.isOversight ? { displayName: i.person.displayName } : {}), basis: i.pr.basis };
  }
  return { ...base, basis: i.pr.basis, membership: i.pr.membership };
}

const qualRank = (i: PopulationItem) => i.qualification?.validUntil ?? '0000-00-00';
function fixedOrder(a: PopulationItem, b: PopulationItem): number {
  return a.pr.priorityClass - b.pr.priorityClass || qualRank(a).localeCompare(qualRank(b)) || a.person.pseudonymCode.localeCompare(b.person.pseudonymCode) || a.pr.id.localeCompare(b.pr.id);
}

export type ListFilter = { state?: string; family?: string; priority?: number; systemId?: string; membership?: string; includeEnded?: boolean; limit: number; cursor?: number };

export async function listPersonRoles(db: Executor, p: Principal, f: ListFilter) {
  const visibility = listVisibility(p);
  const day = today();
  const pop = (await loadPopulation(db, p.tenantId, day))
    .filter((i) => rowVisibility(p, i) !== null)
    .filter((i) => f.includeEnded || !i.pr.endedOn)
    .filter((i) => !f.state || i.pr.state === f.state)
    .filter((i) => !f.family || i.role.family === f.family)
    .filter((i) => !f.priority || i.pr.priorityClass === f.priority)
    .filter((i) => !f.systemId || i.pr.systemId === f.systemId)
    .filter((i) => !f.membership || i.pr.membership === f.membership)
    .sort(fixedOrder);
  const offset = f.cursor ?? 0;
  const page = pop.slice(offset, offset + f.limit);
  return {
    items: page.map((i) => personRoleView(i, rowVisibility(p, i)!, day)),
    nextCursor: offset + page.length < pop.length ? String(offset + page.length) : null,
    total: pop.length,
    visibility,
  };
}

export async function listQualifications(db: Executor, p: Principal, f: { status?: string; expiringWithinDays?: number }) {
  const visibility = listVisibility(p);
  const day = today();
  const limit = f.expiringWithinDays !== undefined ? addDays(day, f.expiringWithinDays) : null;
  const pop = (await loadPopulation(db, p.tenantId, day))
    .filter((i) => i.qualification && rowVisibility(p, i) !== null)
    .filter((i) => !f.status || effectiveQualificationStatus(i.qualification!, day) === f.status)
    .filter((i) => !limit || (i.qualification!.validUntil >= day && i.qualification!.validUntil <= limit))
    .sort(fixedOrder);
  return { items: pop.map((i) => personRoleView(i, rowVisibility(p, i)!, day)), visibility };
}

// ------------------------------------------------------------------ vista d'insieme (aggregati con soglia)

export async function overview(db: Executor, p: Principal) {
  const day = today();
  const k = await getKMin(db, p.tenantId);
  const pop = await loadPopulation(db, p.tenantId, day);
  const policy = await policyInForce(db, p.tenantId, firstOfMonth(day));
  const den = pop.filter((i) => inDenominator(i, day));
  const num = den.filter((i) => inNumerator(i, day, policy.params));
  const numIds = new Set(num.map((i) => i.pr.id));
  // CC-3 (T-112): la soglia conta persone distinte; una sola variabile (famiglia), stesse celle in ogni vista
  const families = [...new Set(den.map((i) => i.role.family))].sort();
  const supp = suppress(
    k,
    families.map((f) => ({
      key: f,
      members: den.filter((i) => i.role.family === f).map((i) => i.person.id),
      values: { numerator: den.filter((i) => i.role.family === f && numIds.has(i.pr.id)).length, rows: den.filter((i) => i.role.family === f).length },
    })),
    { members: den.map((i) => i.person.id), values: { numerator: num.length, rows: den.length } },
  );
  const totalSuppressed = supp.total.suppressed;
  // celle omogenee: per chi non è HR, numeratori sotto k in fascia «meno di k» (con complemento)
  const individual = p.role === 'hr';
  const visibleCells = supp.cells.filter((c) => !c.suppressed);
  const band = individual || totalSuppressed
    ? { totalBanded: false, banded: new Map<string, 'lt_k' | 'hidden'>() }
    : bandNumerators(k, { numerator: num.length }, visibleCells.map((c) => ({ key: c.key, numerator: c.values!.numerator })));
  const persons = new Set(den.map((i) => i.person.id)).size;
  const criticalCoverage = totalSuppressed
    ? { suppressed: true as const, reason: `Meno di ${k} persone: il dato non si mostra per proteggere la riservatezza.` }
    : {
        suppressed: false as const,
        ...(band.totalBanded ? { numerator: null, numeratorBand: 'lt_k' as const } : { numerator: num.length }),
        denominator: den.length,
        persons,
        perimeter: { pendingConfirmation: den.filter((i) => i.pr.membership === 'pending_confirmation').length },
      };

  // alfabetizzazione: gruppi di ruolo (non persone) raggiunti da almeno una misura erogata negli ultimi 12 mesi
  const groups = [...new Set(pop.filter((i) => !i.pr.endedOn && i.role.status === 'active').map((i) => i.role.id))];
  const measures = await db.select().from(literacyMeasures).where(and(eq(literacyMeasures.tenantId, p.tenantId), eq(literacyMeasures.status, 'delivered')));
  const since = addMonths(day, -12);
  const reached = new Set(measures.filter((m) => (m.deliveredTo ?? m.deliveredFrom) >= since).flatMap((m) => m.targetRoleProfileIds));
  const literacy = { roleGroupsWithMeasure: groups.filter((g) => reached.has(g)).length, roleGroups: groups.length };

  const rules = { rulesVersion: QUALIFIED_ROLES_RULES, inScore: false, plannedScore: SCORE_2_0_0_PROPOSAL, policyVersion: policy.versionNo, populationVersion: null };
  if (p.role === 'board') {
    return { criticalCoverage: { ...criticalCoverage, ...rules }, literacy, k, visibility: 'aggregate' as const };
  }
  const expiring = den.filter((i) => i.qualification && effectiveQualificationStatus(i.qualification, day) === 'expiring').length;
  const underReview = den.filter((i) => i.qualification?.status === 'under_review').length;
  const uncovered30 = den.filter((i) => !numIds.has(i.pr.id) && i.pr.enteredPopulationOn <= addDays(day, -30)).length;
  const uncovered = den.length - num.length;
  let headline: string;
  let nextAction: { label: string; href: string } | null = null;
  if (totalSuppressed) headline = `Meno di ${k} persone nei ruoli critici: i numeri non si mostrano per proteggere la riservatezza.`;
  else if (den.length === 0) headline = 'Nessun ruolo critico nella popolazione: parti dai sorveglianti e dagli owner degli impieghi.';
  else if (band.totalBanded) headline = `Meno di ${k} ruoli critici su ${den.length} hanno una qualificazione valida.`;
  else if (uncovered === 0) headline = 'Tutti i ruoli critici hanno una qualificazione valida.';
  else headline = `${uncovered} ruoli critici su ${den.length} non hanno una qualificazione valida.`;
  if (p.role === 'hr' && uncovered > 0) nextAction = { label: 'Apri i ruoli scoperti', href: '/persone/scoperti' };
  // con il numeratore in fascia i conteggi di stato lo farebbero ricavare: non si mostrano
  const counts = totalSuppressed || band.totalBanded ? { suppressed: true as const } : { expiringWithin60Days: expiring, underReview, uncoveredOver30Days: uncovered30 };
  return {
    status: { headline, actor: p.role, nextAction, note: 'Conta solo chi ha superato una verifica. Aver frequentato un corso non basta.' },
    criticalCoverage: { ...criticalCoverage, ...rules },
    byFamily: supp.cells.map((c) => {
      const b = band.banded.get(c.key);
      return {
        family: c.key,
        label: FAMILY_LABEL[c.key as keyof typeof FAMILY_LABEL] ?? c.key,
        suppressed: c.suppressed,
        ...(c.suppressed
          ? {}
          : { ...(b ? { numerator: null, numeratorBand: b } : { numerator: c.values!.numerator }), denominator: c.values!.rows, persons: c.n }),
      };
    }),
    ...counts,
    literacy,
    k,
    visibility: 'aggregate' as const,
  };
}

// ------------------------------------------------------------------ le mie qualificazioni (interessato)

export async function myQualifications(db: Executor, p: Principal) {
  const [person] = await db.select().from(persons).where(and(eq(persons.tenantId, p.tenantId), eq(persons.userId, p.userId)));
  if (!person) return { person: null, items: [], notice: null, visibility: 'individual' as const };
  const day = today();
  const pop = (await loadPopulation(db, p.tenantId, day)).filter((i) => i.person.id === person.id);
  const prIds = pop.map((i) => i.pr.id);
  const parts = prIds.length
    ? await db.select().from(trainingParticipations).where(and(eq(trainingParticipations.tenantId, p.tenantId), inArray(trainingParticipations.personRoleId, prIds)))
    : [];
  const clearance = await collectionClearance(db, p.tenantId, 'qualification_register');
  const c = clearance.collection;
  return {
    person: { pseudonym: person.pseudonymCode, displayName: person.displayName },
    items: pop.map((i) => ({
      personRoleId: i.pr.id,
      roleName: i.role.name,
      systemName: i.system?.name ?? null,
      state: i.pr.state,
      endedOn: i.pr.endedOn,
      why: `Sei in questo elenco per: ${BASIS_LABEL[i.pr.basis as keyof typeof BASIS_LABEL] ?? i.pr.basis}, dal ${i.pr.startedOn}.`,
      qualification: i.qualification
        ? {
            status: effectiveQualificationStatus(i.qualification, day),
            validFrom: i.qualification.validFrom,
            validUntil: i.qualification.validUntil,
            // in parole semplici, per la persona
            reviewReason: i.qualification.reviewReason ? `La qualificazione è in riesame e per ora non conta: ${i.qualification.reviewReason}.` : null,
          }
        : null,
      participations: parts
        .filter((x) => x.personRoleId === i.pr.id)
        .map((x) => ({ learningPath: x.learningPathLabel, enrolledOn: x.enrolledOn, completedOn: x.completedOn, countsAsQualification: false })),
    })),
    notice:
      c && (c.status === 'active' || c.status === 'suspended')
        ? { code: c.code, title: c.title, noticeReference: c.noticeReference, noticeGivenOn: c.noticeGivenOn, retentionMonths: c.retentionMonths, destinationConstraints: DESTINATION_CONSTRAINTS }
        : null,
    // testo da far validare dal DPO (doc 01 §11 punto 8)
    statement: 'Questi dati servono solo a dimostrare che chi lavora con i sistemi AI è preparato. Non sono usati per valutare il tuo lavoro.',
    visibility: 'individual' as const,
  };
}

/** Elenco dei ruoli (nessun dato personale). */
export async function roleProfilesView(db: Executor, tenantId: string) {
  const rows = await db.select().from(roleProfiles).where(eq(roleProfiles.tenantId, tenantId)).orderBy(roleProfiles.name);
  const active = await db.select({ rid: personRoles.roleProfileId }).from(personRoles).where(eq(personRoles.tenantId, tenantId));
  return rows.map((r) => roleProfileView(r, active.some((a) => a.rid === r.id)));
}

export function roleProfileView(r: typeof roleProfiles.$inferSelect, inUse = false) {
  return {
    id: r.id,
    name: r.name,
    family: r.family,
    isOversight: r.isOversight,
    decidesOnPersons: r.decidesOnPersons,
    ownsHighRisk: r.ownsHighRisk,
    criticalByPolicy: r.criticalByPolicy,
    isCritical: r.isCritical,
    criticalBasis: r.criticalBasis,
    criticalityComputed: r.isOversight || r.decidesOnPersons || r.ownsHighRisk,
    validityMonths: r.validityMonths,
    allowedMethods: r.allowedMethods,
    status: r.status,
    inUse,
  };
}

export const CLOSED_REASON_TEXT: Record<string, string> = {
  identity_contested: 'L’utente collegato ha detto di non essere questa persona e la seconda persona ha deciso che il ruolo non è più occupato',
  identity_error: 'Chiusa per un errore d’identità: al suo posto si inserisce una persona nuova',
};

/**
 * «Persone chiuse» (giro 16): una persona chiusa esce dall'elenco della popolazione ma HR deve poterla ritrovare, con il
 * motivo detto in parole semplici. Solo HR vede il nome; l'auditor vede lo pseudonimo.
 */
export async function listClosedPersons(db: Executor, p: Principal) {
  if (p.role !== 'hr' && p.role !== 'auditor') throw forbidden('Le persone chiuse sono visibili solo a HR (e all’auditor in forma pseudonima)');
  const rows = await db
    .select()
    .from(persons)
    .where(and(eq(persons.tenantId, p.tenantId), isNotNull(persons.closedReason)))
    .orderBy(desc(persons.leftOn), asc(persons.pseudonymCode));
  const ids = rows.map((r) => r.id);
  const roles = ids.length
    ? await db
        .select({ personId: personRoles.personId, roleName: roleProfiles.name, systemId: personRoles.systemId, endedOn: personRoles.endedOn })
        .from(personRoles)
        .innerJoin(roleProfiles, and(eq(roleProfiles.id, personRoles.roleProfileId), eq(roleProfiles.tenantId, personRoles.tenantId)))
        .where(and(eq(personRoles.tenantId, p.tenantId), inArray(personRoles.personId, ids)))
    : [];
  const names = await userNames(db, p.tenantId);
  return {
    items: rows.map((r) => ({
      personId: r.id,
      pseudonym: r.pseudonymCode,
      ...(p.role === 'hr' ? { displayName: r.displayName } : {}),
      closedReason: r.closedReason,
      closedReasonText: CLOSED_REASON_TEXT[r.closedReason!] ?? 'Chiusa',
      closedOn: r.leftOn,
      closedBy: r.closedBy ? (names.get(r.closedBy) ?? null) : null,
      roles: roles.filter((x) => x.personId === r.id).map((x) => ({ roleName: x.roleName, systemId: x.systemId, endedOn: x.endedOn })),
      next: 'Se la persona c’è davvero, inseriscine una nuova con l’identità corretta: una persona chiusa non si riapre.',
    })),
  };
}