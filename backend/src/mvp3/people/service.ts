/**
 * Persone e competenze — modello dati e regole (doc 10-mvp3/01 §2, §3, §6). Le rotte stanno in `../routes.ts`.
 * Ogni raccolta richiede una scheda di rilevazione attiva per `qualification_register` che preveda i campi raccolti.
 * Negli eventi del registro compaiono solo pseudonimi, mai nomi (SEC-32, T-34).
 */
import { randomInt } from 'node:crypto';
import { actorOrigins, assertAllowed, decideMvp3Act } from '../../domain/policy.js';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import type { Principal } from '../../auth/types.js';
import { recordEvent } from '../../audit/audit.js';
import { AppError, conflict, forbidden, notFound, validationError } from '../../errors.js';
import { aiSystems, users } from '../../db/schema.js';
import { today } from '../../util/dates.js';
import {
  learningAssessments,
  persons,
  personRoles,
  qualifications,
  roleProfiles,
  trainingParticipations,
  literacyMeasures,
} from '../schema.js';
import { assertCollectionCleared } from '../common/collections.js';
import { segregationError } from '../common/access.js';
import {
  DEFAULT_VALIDITY_MONTHS,
  DOCUMENT_REQUIRED,
  ITEMS,
  OVERSIGHT_METHODS,
  type DecayEvent,
  type EvidenceKind,
  type Method,
} from './constants.js';
import { openGrantRequest, openAssessmentConfirmation, closeOpenWork } from './grant.js';
import { identityOf, personIdentityUsers, usersWithSimilarName } from './identity.js';
import { applyIndependenceLoss, independenceViolation, qualificationIndependence } from './independence.js';
import { checkLinkAtCreation, noticeImmediateLink, linkPersonUser as linkPersonUserImpl } from './linking.js';

export type PersonRow = typeof persons.$inferSelect;
export type PersonRoleRow = typeof personRoles.$inferSelect;
export type RoleProfileRow = typeof roleProfiles.$inferSelect;
export type QualificationRow = typeof qualifications.$inferSelect;

// ------------------------------------------------------------------ ruoli

export type RoleProfileInput = {
  name: string;
  family: 'build' | 'operate' | 'use' | 'govern';
  isOversight: boolean;
  decidesOnPersons: boolean;
  ownsHighRisk: boolean;
  criticalByPolicy?: boolean;
  validityMonths?: number;
  allowedMethods?: Method[];
};

function criticality(r: { isOversight: boolean; decidesOnPersons: boolean; ownsHighRisk: boolean; criticalByPolicy: boolean }) {
  const basis = r.isOversight
    ? 'oversight_on_persons'
    : r.decidesOnPersons
      ? 'decides_on_persons'
      : r.ownsHighRisk
        ? 'owner_high_risk'
        : r.criticalByPolicy
          ? 'tenant_policy'
          : null;
  return { isCritical: basis !== null, criticalBasis: basis };
}

function checkMethods(isOversight: boolean, methods: string[]): Method[] {
  if (methods.includes('self_assessment')) {
    throw new AppError(400, 'SELF_ASSESSMENT_NOT_ADMITTED', 'L’autovalutazione non è mai un metodo di verifica ammesso');
  }
  if (isOversight) {
    const bad = methods.filter((m) => !OVERSIGHT_METHODS.includes(m as Method));
    if (bad.length) {
      throw new AppError(400, 'METHOD_NOT_ALLOWED_FOR_ROLE', 'Per i ruoli di sorveglianza la verifica è l’osservazione sul lavoro o una prova pratica sui casi del sistema', {
        notAllowed: bad,
        allowed: OVERSIGHT_METHODS,
      });
    }
  }
  return [...new Set(methods)] as Method[];
}

export async function createRoleProfile(db: Executor, p: Principal, input: RoleProfileInput): Promise<RoleProfileRow> {
  const crit = criticality({ ...input, criticalByPolicy: input.criticalByPolicy ?? false });
  const methods = checkMethods(input.isOversight, input.allowedMethods ?? (input.isOversight ? [...OVERSIGHT_METHODS] : ['practical', 'observed_on_job', 'case_review', 'test']));
  const [row] = await db
    .insert(roleProfiles)
    .values({
      tenantId: p.tenantId,
      name: input.name,
      family: input.family,
      isOversight: input.isOversight,
      decidesOnPersons: input.decidesOnPersons,
      ownsHighRisk: input.ownsHighRisk,
      criticalByPolicy: input.criticalByPolicy ?? false,
      ...crit,
      validityMonths: input.validityMonths ?? DEFAULT_VALIDITY_MONTHS,
      allowedMethods: methods,
      status: 'active',
      createdBy: p.userId,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) throw conflict('ROLE_PROFILE_EXISTS', 'Esiste già un ruolo con questo nome');
  await recordEvent(db, p, p.tenantId, {
    action: 'role_profile.created',
    entityType: 'role_profile',
    entityId: row.id,
    summary: `Ruolo «${row.name}» creato${row.isCritical ? ' (critico)' : ''}`,
    after: { family: row.family, isCritical: row.isCritical, criticalBasis: row.criticalBasis, validityMonths: row.validityMonths, allowedMethods: methods },
  });
  return row;
}

export type RoleProfilePatch = Partial<Omit<RoleProfileInput, 'family'>> & { isCritical?: boolean; status?: 'active' | 'retired' };

export async function patchRoleProfile(db: Executor, p: Principal, id: string, patch: RoleProfilePatch): Promise<RoleProfileRow> {
  const [r] = await db.select().from(roleProfiles).where(and(eq(roleProfiles.tenantId, p.tenantId), eq(roleProfiles.id, id))).for('update');
  if (!r) throw notFound('Ruolo');
  // la criticità calcolata non si toglie (Q6): né direttamente né togliendo la base che la rende critica
  for (const k of ['isOversight', 'decidesOnPersons', 'ownsHighRisk'] as const) {
    if (r[k] && patch[k] === false) {
      throw conflict('CRITICALITY_COMPUTED', 'La criticità di questo ruolo è calcolata dall’attività svolta e non si toglie: crea un ruolo diverso', { field: k });
    }
  }
  const next = {
    isOversight: patch.isOversight ?? r.isOversight,
    decidesOnPersons: patch.decidesOnPersons ?? r.decidesOnPersons,
    ownsHighRisk: patch.ownsHighRisk ?? r.ownsHighRisk,
    criticalByPolicy: patch.criticalByPolicy ?? r.criticalByPolicy,
  };
  const crit = criticality(next);
  if (patch.isCritical === false && crit.isCritical) {
    throw conflict('CRITICALITY_COMPUTED', 'La criticità di questo ruolo è calcolata dall’attività svolta e non si toglie', { basis: crit.criticalBasis });
  }
  if (patch.isCritical === true && !crit.isCritical) next.criticalByPolicy = true;
  const crit2 = criticality(next);
  // allungare la validità è un allentamento: passa dalla politica formativa approvata (Q4)
  if (patch.validityMonths !== undefined && patch.validityMonths > r.validityMonths) {
    throw conflict('VALIDITY_INCREASE_REQUIRES_POLICY', 'Allungare la validità è un allentamento: si decide con una nuova versione della politica formativa');
  }
  const methods = patch.allowedMethods ? checkMethods(next.isOversight, patch.allowedMethods) : checkMethods(next.isOversight, r.allowedMethods);
  const [row] = await db
    .update(roleProfiles)
    .set({
      name: patch.name ?? r.name,
      ...next,
      ...crit2,
      validityMonths: patch.validityMonths ?? r.validityMonths,
      allowedMethods: methods,
      status: patch.status ?? r.status,
      updatedAt: new Date(),
    })
    .where(and(eq(roleProfiles.tenantId, p.tenantId), eq(roleProfiles.id, id)))
    .returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'role_profile.updated',
    entityType: 'role_profile',
    entityId: id,
    summary: `Ruolo «${row.name}» modificato`,
    before: { isCritical: r.isCritical, validityMonths: r.validityMonths, allowedMethods: r.allowedMethods, status: r.status },
    after: { isCritical: row.isCritical, validityMonths: row.validityMonths, allowedMethods: row.allowedMethods, status: row.status },
  });
  return row;
}

export async function listRoleProfiles(db: Executor, tenantId: string) {
  return db.select().from(roleProfiles).where(eq(roleProfiles.tenantId, tenantId)).orderBy(roleProfiles.name);
}

// ------------------------------------------------------------------ persone e popolazione

const PSEUDO_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function newPseudonym(): string {
  let s = 'P-';
  for (let i = 0; i < 6; i++) s += PSEUDO_ALPHABET[randomInt(PSEUDO_ALPHABET.length)];
  return s;
}

/** Utente con lo STESSO nome (in qualunque ordine e scrittura, T-117): coincidenza registrata all'inserimento. */
async function userWithSameName(db: Executor, tenantId: string, displayName: string): Promise<string | null> {
  return (await usersWithSimilarName(db, tenantId, displayName)).find((u) => u.same)?.id ?? null;
}


export type NewPerson = { displayName: string; employmentType: 'employee' | 'agency_worker' | 'contractor' | 'vendor_staff'; vendorName?: string; userId?: string };

async function createPerson(db: Executor, p: Principal, input: NewPerson, collectionId: string, source: 'manual' | 'csv_import'): Promise<PersonRow> {
  if (input.employmentType === 'vendor_staff' && !input.vendorName) throw validationError('Per il personale di un fornitore indica il fornitore', { field: 'vendorName' });
  if (input.userId) {
    // il collegamento persona ↔ utente lo fa HR (T-113): rende visibili i dati a quell'utente in /me/qualifications
    if (p.role !== 'hr') throw forbidden('Il collegamento di una persona a un utente lo fa HR');
    // T-132: collegamento immediato solo con nome corrispondente (altrimenti 409 LINK_NAME_MISMATCH); l'utente riceve
    // un'attività per contestarlo
    await checkLinkAtCreation(db, p, input.displayName, input.userId);
  }
  // T-113: persona non collegata con lo stesso nome di un utente attivo → possibile coincidenza. Finché HR non decide
  // (POST /people/persons/:id/link-user), quell'utente è trattato come la persona per la segregazione.
  const possibleUserId = input.userId ? null : await userWithSameName(db, p.tenantId, input.displayName);
  for (let attempt = 0; attempt < 5; attempt++) {
    const [row] = await db
      .insert(persons)
      .values({
        tenantId: p.tenantId,
        pseudonymCode: newPseudonym(),
        displayName: input.displayName,
        userId: input.userId ?? null,
        possibleUserId,
        employmentType: input.employmentType,
        vendorName: input.employmentType === 'vendor_staff' ? input.vendorName! : null,
        status: 'active',
        source,
        collectionId,
        createdBy: p.userId,
      })
      .onConflictDoNothing()
      .returning();
    if (row) {
      await recordEvent(db, p, p.tenantId, {
        action: 'person.created',
        entityType: 'person',
        entityId: row.id,
        summary: `Persona ${row.pseudonymCode} registrata (${input.employmentType})`,
        after: { pseudonym: row.pseudonymCode, employmentType: input.employmentType, linkedToUser: !!input.userId, possibleUserMatch: !!possibleUserId, source },
      });
      if (input.userId) await noticeImmediateLink(db, p, row, input.userId, 'Collegamento all’inserimento della persona');
      return row;
    }
  }
  throw conflict('CONFLICT', 'Pseudonimo non disponibile: riprova');
}

/** Classe di priorità CALCOLATA (doc 01 §2.3): mai scelta da chi inserisce la riga. */
export function priorityClass(basis: string, system: { profile: Record<string, unknown> | null } | null): number {
  if (!system) return 4;
  // fatto ignoto = l'impiego potrebbe incidere su persone (esito prudente: un fatto ignoto non esclude nessuno)
  const affectsPersons = system.profile?.affectsNaturalPersons !== false;
  if (affectsPersons) return basis === 'oversight' ? 1 : 2;
  return 3;
}

export type PersonRoleInput = {
  personId?: string;
  newPerson?: NewPerson;
  roleProfileId: string;
  systemId?: string | null;
  basis: 'activity' | 'oversight' | 'decision' | 'ownership' | 'shadow_ai_use';
  rationale: string;
  source?: 'manual' | 'csv_import';
};

export async function createPersonRole(db: Executor, p: Principal, input: PersonRoleInput): Promise<{ row: PersonRoleRow; person: PersonRow; role: RoleProfileRow }> {
  if (!!input.personId === !!input.newPerson) throw validationError('Indica personId oppure newPerson', { field: 'personId' });
  const items = [...ITEMS.person, ...(input.systemId ? ITEMS.system : []), ...(input.newPerson?.employmentType === 'vendor_staff' ? ITEMS.personVendor : [])];
  const collection = await assertCollectionCleared(db, p.tenantId, 'qualification_register', items);
  const [role] = await db.select().from(roleProfiles).where(and(eq(roleProfiles.tenantId, p.tenantId), eq(roleProfiles.id, input.roleProfileId)));
  if (!role || role.status !== 'active') throw validationError('Ruolo non valido', { field: 'roleProfileId' });
  let system: typeof aiSystems.$inferSelect | null = null;
  if (input.systemId) {
    [system] = await db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, p.tenantId), eq(aiSystems.id, input.systemId)));
    if (!system) throw validationError('Impiego non valido', { field: 'systemId' });
    if (system.lifecycleStatus === 'draft') throw validationError('L’impiego è in bozza: la popolazione si definisce sugli impieghi censiti', { field: 'systemId' });
  }
  // il system owner propone solo i sorveglianti dei propri impieghi
  if (p.role === 'system_owner' && (!system || system.ownerId !== p.userId || input.basis !== 'oversight')) {
    throw forbidden('Puoi indicare solo i sorveglianti dei tuoi impieghi');
  }
  let person: PersonRow;
  if (input.personId) {
    const [found] = await db.select().from(persons).where(and(eq(persons.tenantId, p.tenantId), eq(persons.id, input.personId)));
    if (!found) throw validationError('Persona non valida', { field: 'personId' });
    if (found.status !== 'active') throw validationError('La persona non è più attiva', { field: 'personId' });
    person = found;
  } else {
    person = await createPerson(db, p, input.newPerson!, collection.id, input.source ?? 'manual');
  }
  const dup = await db
    .select({ id: personRoles.id })
    .from(personRoles)
    .where(
      and(
        eq(personRoles.tenantId, p.tenantId),
        eq(personRoles.personId, person.id),
        eq(personRoles.roleProfileId, role.id),
        system ? eq(personRoles.systemId, system.id) : isNull(personRoles.systemId),
        isNull(personRoles.endedOn),
      ),
    );
  if (dup.length) throw conflict('ALREADY_IN_POPULATION', 'La persona ha già questo ruolo su questo impiego', { personRoleId: dup[0].id });
  const day = today();
  const [row] = await db
    .insert(personRoles)
    .values({
      tenantId: p.tenantId,
      personId: person.id,
      roleProfileId: role.id,
      systemId: system?.id ?? null,
      basis: input.basis,
      source: input.source ?? 'manual',
      priorityClass: priorityClass(input.basis, system),
      startedOn: day,
      state: 'identified',
      // regola di asimmetria: la riga entra SUBITO nel denominatore, la conferma arriva dopo
      membership: 'pending_confirmation',
      enteredPopulationOn: day,
      rationale: input.rationale,
      createdBy: p.userId,
    })
    .returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'person_role.created',
    entityType: 'person_role',
    entityId: row.id,
    systemId: system?.id ?? null,
    summary: `${person.pseudonymCode} entra nella popolazione come «${role.name}»${system ? ` su ${system.name}` : ''} (classe ${row.priorityClass})`,
    rationale: input.rationale,
    after: { pseudonym: person.pseudonymCode, roleProfileId: role.id, basis: row.basis, priorityClass: row.priorityClass, membership: row.membership },
  });
  return { row, person, role };
}

export async function loadPersonRole(db: Executor, tenantId: string, id: string, lock = false) {
  const q = db
    .select({ pr: personRoles, person: persons, role: roleProfiles })
    .from(personRoles)
    .innerJoin(persons, and(eq(persons.id, personRoles.personId), eq(persons.tenantId, personRoles.tenantId)))
    .innerJoin(roleProfiles, and(eq(roleProfiles.id, personRoles.roleProfileId), eq(roleProfiles.tenantId, personRoles.tenantId)))
    .where(and(eq(personRoles.tenantId, tenantId), eq(personRoles.id, id)));
  const [r] = lock ? await q.for('update', { of: personRoles }) : await q;
  if (!r) throw notFound('Riga della popolazione');
  return r;
}

/** Collegamento persona ↔ utente e dichiarazione «non è un utente»: vedi linking.ts. */
export const linkPersonUser = linkPersonUserImpl;

export async function confirmMembership(db: Executor, p: Principal, id: string, rationale: string) {
  const { pr, person } = await loadPersonRole(db, p.tenantId, id, true);
  if (pr.endedOn) throw conflict('ROLE_ENDED', 'La riga è terminata');
  if (pr.membership !== 'pending_confirmation') throw conflict('ALREADY_CONFIRMED', 'La riga è già confermata');
  // punto unico (T-202): la riga che riguarda te la conferma un'altra persona
  assertAllowed(decideMvp3Act({ ...p, origins: await actorOrigins(db, p.tenantId, p.userId) }, { act: 'person_role.confirm', selfUsers: await personIdentityUsers(db, p.tenantId, person), personRoleId: id }));
  await db.update(personRoles).set({ membership: 'confirmed', updatedAt: new Date() }).where(and(eq(personRoles.tenantId, p.tenantId), eq(personRoles.id, id)));
  await recordEvent(db, p, p.tenantId, {
    action: 'person_role.confirmed',
    entityType: 'person_role',
    entityId: id,
    systemId: pr.systemId,
    summary: `Confermato che ${person.pseudonymCode} svolge davvero il ruolo`,
    rationale,
    before: { membership: 'pending_confirmation' },
    after: { membership: 'confirmed' },
  });
  return { id, membership: 'confirmed' };
}

/** Fine documentata di una riga (uscita dal denominatore). L'esclusione per decisione passa dalla versione della popolazione. */
export async function endPersonRole(db: Executor, p: Principal, id: string, input: { reason: string; endedOn: string; rationale: string }) {
  if (input.reason === 'excluded_by_decision') {
    throw validationError('Un’esclusione si decide con una nuova versione della popolazione approvata, non chiudendo la riga', { field: 'reason' });
  }
  const { pr, person } = await loadPersonRole(db, p.tenantId, id, true);
  if (pr.endedOn) throw conflict('ROLE_ENDED', 'La riga è già terminata');
  if (input.endedOn > today()) throw validationError('La data di fine non può essere futura', { field: 'endedOn' });
  if (input.endedOn < pr.startedOn) throw validationError('La data di fine precede l’inizio', { field: 'endedOn' });
  await db
    .update(personRoles)
    .set({ endedOn: input.endedOn, endReason: input.reason, endRationale: input.rationale, state: 'ended', updatedAt: new Date() })
    .where(and(eq(personRoles.tenantId, p.tenantId), eq(personRoles.id, id)));
  await closeOpenWork(db, p, id, null, 'la riga della popolazione è terminata');
  await recordEvent(db, p, p.tenantId, {
    action: 'person_role.ended',
    entityType: 'person_role',
    entityId: id,
    systemId: pr.systemId,
    summary: `${person.pseudonymCode} esce dalla popolazione (${input.reason})`,
    rationale: input.rationale,
    before: { endedOn: null, state: pr.state },
    after: { endedOn: input.endedOn, endReason: input.reason },
  });
  return { id, endedOn: input.endedOn, endReason: input.reason };
}

// ------------------------------------------------------------------ verifiche

export type AssessmentInput = {
  method: string;
  assessedOn: string;
  score?: number | null;
  threshold?: number | null;
  passed: boolean;
  evidenceKind: EvidenceKind;
  assessorUserId: string;
  documentReference?: string | null;
};

export async function recordAssessment(db: Executor, p: Principal, personRoleId: string, input: AssessmentInput) {
  if (input.method === 'self_assessment') {
    throw new AppError(400, 'SELF_ASSESSMENT_NOT_ADMITTED', 'L’autovalutazione non è una verifica: serve una prova condotta da un’altra persona');
  }
  const { pr, person, role } = await loadPersonRole(db, p.tenantId, personRoleId, true);
  if (p.role === 'system_owner') {
    const [s] = pr.systemId ? await db.select({ ownerId: aiSystems.ownerId }).from(aiSystems).where(and(eq(aiSystems.tenantId, p.tenantId), eq(aiSystems.id, pr.systemId))) : [];
    if (!s || s.ownerId !== p.userId) throw forbidden('Puoi registrare verifiche solo per i ruoli dei tuoi impieghi');
  }
  if (pr.endedOn) throw conflict('ROLE_ENDED', 'La riga della popolazione è terminata');
  if (input.assessedOn > today()) throw validationError('La data della verifica non può essere futura', { field: 'assessedOn' });
  const [assessor] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.tenantId, p.tenantId), eq(users.id, input.assessorUserId), eq(users.active, true)));
  if (!assessor) throw validationError('Verificatore non valido', { field: 'assessorUserId' });
  // 1. identità prima di tutto: nessuna verifica di una persona chiusa o con identità non chiarita
  const identity = await identityOf(db, p.tenantId, person);
  if (identity.state === 'closed') throw conflict('PERSON_CLOSED', 'La persona è chiusa: inseriscine una nuova con l’identità corretta');
  if (identity.state === 'contested') {
    throw conflict('IDENTITY_NOT_RESOLVED', 'L’utente collegato ha contestato di essere questa persona: prima della verifica decide la persona incaricata della contestazione.', {
      identity: 'contested',
      who: 'second_person',
      next: 'resolve_contest',
    });
  }
  if (identity.state === 'unresolved' || identity.state === 'pending_link') {
    throw conflict(
      'IDENTITY_NOT_RESOLVED',
      identity.state === 'pending_link'
        ? 'Prima della verifica il collegamento della persona al suo utente deve essere confermato: lo conferma l’utente indicato.'
        : 'Prima della verifica HR chiarisce chi è la persona: la collega al suo utente oppure dichiara che non è un utente della piattaforma.',
      { identity: identity.state, who: identity.state === 'pending_link' ? 'linked_user' : 'hr', next: identity.state === 'pending_link' ? 'confirm_link' : 'link_or_declare' },
    );
  }
  // 2. indipendenza (funzione unica, stato attuale) per chi conduce e chi registra
  const sod = (message: string) => segregationError(message, { personRoleId, systemId: pr.systemId });
  const v = await independenceViolation(db, p.tenantId, person, pr.systemId, { assessorUserId: input.assessorUserId, recordedBy: p.userId });
  if (v) {
    if (v.why === 'creator') {
      throw sod(
        input.assessorUserId === p.userId
          ? 'Non puoi condurre la verifica di una persona che hai inserito tu: la conduce un’altra persona.'
          : 'Chi ha inserito la persona non ne conduce la verifica: indica un’altra persona come verificatore.',
      );
    }
    if (v.why === 'owner') throw sod('L’owner dell’impiego non conduce la verifica di una persona non collegata a un utente: la conduce un’altra persona.');
    throw sod('Chi viene verificato non può registrare né condurre la propria verifica. Chiedi a un’altra persona.');
  }
  // chi ha inserito una persona non collegata e non è HR non ne registra la verifica
  if (!person.userId && p.userId === person.createdBy && p.role !== 'hr') {
    throw sod('Non puoi registrare la verifica di una persona che hai inserito tu: la registra HR o chi l’ha condotta.');
  }  if (DOCUMENT_REQUIRED.includes(input.evidenceKind) && !input.documentReference?.trim()) {
    throw validationError('Per questa prova serve il riferimento del documento', { field: 'documentReference' });
  }
  if (input.score != null && input.threshold != null && input.passed !== input.score >= input.threshold) {
    throw validationError('L’esito non corrisponde a punteggio e soglia', { field: 'passed' });
  }
  const collection = await assertCollectionCleared(db, p.tenantId, 'qualification_register', ITEMS.assessment);
  const methodAllowed = role.allowedMethods.includes(input.method);
  if (!methodAllowed && input.passed) {
    throw conflict('METHOD_NOT_ALLOWED_FOR_ROLE', 'Questo metodo non è ammesso per il ruolo: la verifica non può valere come superata', {
      allowedMethods: role.allowedMethods,
    });
  }
  const [a] = await db
    .insert(learningAssessments)
    .values({
      tenantId: p.tenantId,
      personRoleId,
      method: input.method,
      methodAllowed,
      assessedOn: input.assessedOn,
      score: input.score != null ? String(input.score) : null,
      threshold: input.threshold != null ? String(input.threshold) : null,
      passed: input.passed,
      assessorUserId: input.assessorUserId,
      evidenceKind: input.evidenceKind,
      documentReference: input.documentReference?.trim() || null,
      collectionId: collection.id,
      recordedBy: p.userId,
    })
    .returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'learning_assessment.recorded',
    entityType: 'learning_assessment',
    entityId: a.id,
    systemId: pr.systemId,
    summary: `Verifica registrata per ${person.pseudonymCode} (${role.name}): ${input.passed ? 'superata' : 'non superata'}${methodAllowed ? '' : ' — metodo non ammesso per il ruolo, registrata come tentativo'}`,
    after: { personRoleId, method: input.method, methodAllowed, passed: input.passed, evidenceKind: input.evidenceKind, assessorUserId: input.assessorUserId },
  });
  let grantTaskId: string | null = null;
  let confirmationTaskId: string | null = null;
  // 3. conferma: del verificatore se ha registrato un altro; di un testimone se la persona non è un utente e chi conduce
  //    registra da sé; nessuna se la persona è collegata a un utente e chi conduce registra da sé
  let confirmation: 'not_required' | 'pending' = 'not_required';
  let confirmationKind: 'assessor' | 'witness' | null = null;
  if (input.passed && methodAllowed) {
    if (input.assessorUserId !== p.userId) confirmationKind = 'assessor';
    else if (!person.userId) confirmationKind = 'witness';
    if (confirmationKind) {
      confirmation = 'pending';
      confirmationTaskId = await openAssessmentConfirmation(db, p, { pr, person, role }, a, confirmationKind);
    } else {
      grantTaskId = await openGrantRequest(db, p, { pr, person, role }, a);
    }
  }
  if (pr.state !== 'qualified' && pr.state !== 'expiring' && pr.state !== 'under_review') {
    await db.update(personRoles).set({ state: 'in_assessment', updatedAt: new Date() }).where(and(eq(personRoles.tenantId, p.tenantId), eq(personRoles.id, personRoleId)));
  }
  return { id: a.id, personRoleId, passed: a.passed, methodAllowed, confirmation, confirmationKind, confirmationTaskId, grantTaskId };
}

// ------------------------------------------------------------------ partecipazioni (non qualificano)

export async function recordParticipation(
  db: Executor,
  p: Principal,
  personRoleId: string,
  input: { learningPathLabel: string; enrolledOn: string; attended: boolean; completedOn?: string | null },
  source: 'manual' | 'csv_import' = 'manual',
  importBatchId: string | null = null,
) {
  const { pr, person } = await loadPersonRole(db, p.tenantId, personRoleId, true);
  if (pr.endedOn) throw conflict('ROLE_ENDED', 'La riga della popolazione è terminata');
  if (input.completedOn && input.completedOn < input.enrolledOn) throw validationError('Completamento prima dell’iscrizione', { field: 'completedOn' });
  if (input.enrolledOn > today() || (input.completedOn && input.completedOn > today())) throw validationError('Date future non ammesse', { field: 'enrolledOn' });
  await assertCollectionCleared(db, p.tenantId, 'qualification_register', ITEMS.participation);
  const [row] = await db
    .insert(trainingParticipations)
    .values({
      tenantId: p.tenantId,
      personRoleId,
      learningPathLabel: input.learningPathLabel,
      enrolledOn: input.enrolledOn,
      attended: input.attended,
      completedOn: input.completedOn ?? null,
      source,
      importBatchId,
      createdBy: p.userId,
    })
    .returning();
  if (pr.state === 'identified' || pr.state === 'gap_assessed') {
    await db.update(personRoles).set({ state: 'in_training', updatedAt: new Date() }).where(and(eq(personRoles.tenantId, p.tenantId), eq(personRoles.id, personRoleId)));
  }
  await recordEvent(db, p, p.tenantId, {
    action: 'training_participation.recorded',
    entityType: 'training_participation',
    entityId: row.id,
    systemId: pr.systemId,
    summary: `Partecipazione a un percorso registrata per ${person.pseudonymCode} (non vale come qualificazione)`,
    after: { personRoleId, attended: input.attended, completed: !!input.completedOn, source },
  });
  return { id: row.id, personRoleId, countsAsQualification: false as const };
}

// ------------------------------------------------------------------ riesame (R5)

/** Mette in riesame le qualificazioni vive indicate: da subito non contano più (Q5). */
export async function openReviews(db: Executor, actor: Principal | null, tenantId: string, qualificationIds: string[], trigger: DecayEvent, cause: string) {
  if (!qualificationIds.length) return 0;
  const rows = await db
    .select()
    .from(qualifications)
    .where(and(eq(qualifications.tenantId, tenantId), inArray(qualifications.id, qualificationIds), inArray(qualifications.status, ['valid', 'expiring'])))
    .for('update');
  const now = new Date();
  for (const q of rows) {
    await db
      .update(qualifications)
      .set({ status: 'under_review', reviewTrigger: trigger, reviewOpenedAt: now, reviewOutcome: null, reviewClosedAt: null, reviewClosedBy: null, updatedAt: now })
      .where(and(eq(qualifications.tenantId, tenantId), eq(qualifications.id, q.id)));
    await db.update(personRoles).set({ state: 'under_review', updatedAt: now }).where(and(eq(personRoles.tenantId, tenantId), eq(personRoles.id, q.personRoleId)));
    await recordEvent(db, actor, tenantId, {
      action: 'qualification.review_opened',
      entityType: 'qualification',
      entityId: q.id,
      summary: `Qualificazione in riesame (${trigger}): ${cause}. Finché non è riesaminata non conta.`,
      before: { status: q.status },
      after: { status: 'under_review', reviewTrigger: trigger },
    });
  }
  return rows.length;
}

/** Cambio di mansione dichiarato da HR (in attesa del connettore HR): tutte le qualificazioni vive della persona in riesame. */
export async function declareRoleChange(db: Executor, p: Principal, personId: string, rationale: string) {
  const [person] = await db.select().from(persons).where(and(eq(persons.tenantId, p.tenantId), eq(persons.id, personId)));
  if (!person) throw notFound('Persona');
  const live = await db
    .select({ id: qualifications.id })
    .from(qualifications)
    .innerJoin(personRoles, and(eq(personRoles.id, qualifications.personRoleId), eq(personRoles.tenantId, qualifications.tenantId)))
    .where(and(eq(qualifications.tenantId, p.tenantId), eq(personRoles.personId, personId), inArray(qualifications.status, ['valid', 'expiring'])));
  const n = await openReviews(db, p, p.tenantId, live.map((r) => r.id), 'role_change', `${person.pseudonymCode} ha cambiato mansione`);
  await recordEvent(db, p, p.tenantId, {
    action: 'person.role_change_declared',
    entityType: 'person',
    entityId: personId,
    summary: `Cambio di mansione di ${person.pseudonymCode}: ${n} qualificazioni in riesame`,
    rationale,
  });
  return { personId, underReview: n };
}

/**
 * Aggancio per il motore: modifica rilevante approvata o cambio di modello su un impiego → riesame delle qualificazioni
 * dei sorveglianti di quell'impiego (WF-A5). Da chiamare dall'effetto del workflow `relevant_change` (E-eventi di MVP 2).
 */
export async function onSystemChanged(db: Executor, actor: Principal | null, tenantId: string, systemId: string, trigger: 'relevant_change_of_system' | 'model_change') {
  const live = await db
    .select({ id: qualifications.id })
    .from(qualifications)
    .innerJoin(personRoles, and(eq(personRoles.id, qualifications.personRoleId), eq(personRoles.tenantId, qualifications.tenantId)))
    .innerJoin(roleProfiles, and(eq(roleProfiles.id, personRoles.roleProfileId), eq(roleProfiles.tenantId, personRoles.tenantId)))
    .where(
      and(
        eq(qualifications.tenantId, tenantId),
        eq(personRoles.systemId, systemId),
        eq(roleProfiles.isOversight, true),
        isNull(personRoles.endedOn),
        inArray(qualifications.status, ['valid', 'expiring']),
      ),
    );
  return openReviews(db, actor, tenantId, live.map((r) => r.id), trigger, 'l’impiego è cambiato');
}

export async function closeReview(db: Executor, p: Principal, qualificationId: string, outcome: 'confirmed' | 'reassess' | 'revoked', rationale: string) {
  // l'indipendenza persa è calcolata alla lettura: prima di decidere si registra (idempotente, T-142)
  await applyIndependenceLoss(db, p.tenantId, qualificationId);
  const [q] = await db.select().from(qualifications).where(and(eq(qualifications.tenantId, p.tenantId), eq(qualifications.id, qualificationId))).for('update');
  if (!q) throw notFound('Qualificazione');
  const { pr, person } = await loadPersonRole(db, p.tenantId, q.personRoleId, true);
  assertAllowed(decideMvp3Act({ ...p, origins: await actorOrigins(db, p.tenantId, p.userId) }, { act: 'qualification.review', selfUsers: await personIdentityUsers(db, p.tenantId, person), qualificationId }));
  if (q.status !== 'under_review' || q.reviewOutcome === 'reassess') throw conflict('NOT_UNDER_REVIEW', 'La qualificazione non ha un riesame da chiudere');
  const confirmViolation =
    outcome === 'confirmed' && q.assessmentId
      ? await (async () => {
          const [a] = await db.select().from(learningAssessments).where(and(eq(learningAssessments.tenantId, p.tenantId), eq(learningAssessments.id, q.assessmentId!)));
          return a ? qualificationIndependence(db, p.tenantId, q, a, pr.systemId, person) : null;
        })()
      : null;
  if (outcome === 'confirmed' && (q.reviewTrigger === 'independence_lost' || confirmViolation)) {
    throw conflict('INDEPENDENCE_LOST', 'La verifica non è più indipendente dalla persona: la qualificazione non si conferma, serve una nuova verifica indipendente');
  }
  const now = new Date();
  const set =
    outcome === 'confirmed'
      ? { status: 'valid', reviewOutcome: 'confirmed' as const, reviewClosedAt: now, reviewClosedBy: p.userId }
      : outcome === 'revoked'
        ? { status: 'revoked', revokedReason: rationale, reviewOutcome: 'revoked' as const, reviewClosedAt: now, reviewClosedBy: p.userId }
        : // nuova verifica richiesta: resta in riesame (non conta) finché una nuova concessione non la sostituisce
          { reviewOutcome: 'reassess' as const, reviewClosedAt: now, reviewClosedBy: p.userId };
  await db.update(qualifications).set({ ...set, updatedAt: now }).where(and(eq(qualifications.tenantId, p.tenantId), eq(qualifications.id, q.id)));
  const prState = outcome === 'confirmed' ? 'qualified' : outcome === 'revoked' ? 'identified' : 'in_assessment';
  if (!pr.endedOn) await db.update(personRoles).set({ state: prState, updatedAt: now }).where(and(eq(personRoles.tenantId, p.tenantId), eq(personRoles.id, pr.id)));
  await recordEvent(db, p, p.tenantId, {
    action: 'qualification.review_closed',
    entityType: 'qualification',
    entityId: q.id,
    systemId: pr.systemId,
    summary: `Riesame della qualificazione di ${person.pseudonymCode} chiuso: ${outcome === 'confirmed' ? 'confermata' : outcome === 'revoked' ? 'revocata' : 'serve una nuova verifica'}`,
    rationale,
    before: { status: q.status, reviewTrigger: q.reviewTrigger },
    after: { outcome },
  });
  return { id: q.id, outcome };
}

// ------------------------------------------------------------------ alfabetizzazione (dato aggregato)

export async function createLiteracyMeasure(
  db: Executor,
  p: Principal,
  input: { title: string; kind: string; targetRoleProfileIds: string[]; deliveredFrom: string; deliveredTo?: string | null; reachedCount: number; targetCount: number; status: string },
) {
  const found = await db
    .select({ id: roleProfiles.id })
    .from(roleProfiles)
    .where(and(eq(roleProfiles.tenantId, p.tenantId), inArray(roleProfiles.id, input.targetRoleProfileIds)));
  if (found.length !== new Set(input.targetRoleProfileIds).size) throw validationError('Ruoli destinatari non validi', { field: 'targetRoleProfileIds' });
  const [row] = await db.insert(literacyMeasures).values({ tenantId: p.tenantId, ...input, deliveredTo: input.deliveredTo ?? null, createdBy: p.userId }).returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'literacy_measure.created',
    entityType: 'literacy_measure',
    entityId: row.id,
    summary: `Misura di alfabetizzazione «${row.title}» registrata (${row.reachedCount} persone raggiunte su ${row.targetCount})`,
    after: { kind: row.kind, status: row.status, reachedCount: row.reachedCount, targetCount: row.targetCount },
  });
  return row;
}

export async function patchLiteracyMeasure(db: Executor, p: Principal, id: string, patch: { targetCount?: number; reachedCount?: number; status?: string; deliveredTo?: string | null }) {
  const [m] = await db.select().from(literacyMeasures).where(and(eq(literacyMeasures.tenantId, p.tenantId), eq(literacyMeasures.id, id))).for('update');
  if (!m) throw notFound('Misura');
  if (patch.targetCount !== undefined && patch.targetCount < m.targetCount) {
    throw conflict('DENOMINATOR_DECREASE_REQUIRES_DECISION', 'Il gruppo destinatario non si riduce: si decide con la versione della popolazione');
  }
  const [row] = await db
    .update(literacyMeasures)
    .set({ ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)), updatedAt: new Date() })
    .where(and(eq(literacyMeasures.tenantId, p.tenantId), eq(literacyMeasures.id, id)))
    .returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'literacy_measure.updated',
    entityType: 'literacy_measure',
    entityId: id,
    summary: `Misura di alfabetizzazione «${row.title}» aggiornata`,
    before: { targetCount: m.targetCount, reachedCount: m.reachedCount, status: m.status },
    after: { targetCount: row.targetCount, reachedCount: row.reachedCount, status: row.status },
  });
  return row;
}

export async function listLiteracyMeasures(db: Executor, tenantId: string) {
  return db.select().from(literacyMeasures).where(eq(literacyMeasures.tenantId, tenantId)).orderBy(desc(literacyMeasures.deliveredFrom));
}
