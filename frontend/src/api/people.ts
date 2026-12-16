/**
 * MVP 3 · base comune e «Persone e competenze» (docs/contratto-api-mvp3.md, versione mvp3-0.1.0).
 * Letture difensive come nel resto dell'API. Le persone compaiono con uno pseudonimo; il nome solo dove il server lo manda.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client';
import { enc, useInvalidateAll, useKey } from './hooks';
import { asArray, at, bool, isObj, num, str, strings } from './normalize';
import { t } from '../i18n';

/* ---------- Tipi ---------- */

/** Un numero su persone: o il valore, o «troppo pochi per essere mostrati» (soglia minima di numerosità). */
/** mvp3-0.2.0: per chi non è HR un numeratore sotto soglia arriva come fascia («meno di 5» o «non mostrato»). */
export type Count = { suppressed: true; reason: string | null } | { suppressed: false; numerator: number | null; denominator: number; band: 'lt_k' | 'hidden' | null; persons: number | null };

export interface PeopleOverview {
  headline: string;
  actor: string | null;
  nextAction: { label: string; href: string } | null;
  note: string | null;
  coverage: Count & { rulesVersion: string | null; inScore: boolean; plannedWeight: number | null };
  /** null = numeri soppressi o non mandati (es. al board) */
  expiring: number | null;
  underReview: number | null;
  uncoveredOver30Days: number | null;
  byFamily: { family: string; label: string; count: Count }[];
  literacy: { withMeasure: number; groups: number } | null;
  k: number;
}

export interface Signature {
  userId: string | null;
  name: string;
  at: string | null;
  current: boolean;
}

export interface WorkerDataCollection {
  id: string;
  code: string;
  purpose: string;
  purposeLabel: string;
  title: string;
  description: string | null;
  dataItems: { key: string; label: string }[];
  legalBasisNote: string | null;
  noticeReference: string | null;
  noticeGivenOn: string | null;
  statuteArt4Assessment: string | null;
  statuteArt4Note: string | null;
  destinationConstraints: string | null;
  retentionMonths: number | null;
  individualVisibility: string[];
  status: string;
  signatures: { hr: Signature | null; dpo: Signature | null };
  activatedAt: string | null;
  reviewDueOn: string | null;
  missing: string[];
  legalWarnings: string[];
}

export interface PersonRole {
  id: string;
  /** solo per HR (livello individuale): serve per collegare la persona a un utente */
  personId: string | null;
  pseudonym: string;
  displayName: string | null;
  roleProfileId: string | null;
  roleName: string;
  family: string | null;
  isCritical: boolean;
  systemId: string | null;
  systemName: string | null; systemShortName?: string | null;
  priorityClass: number | null;
  state: string;
  basis: string | null;
  membership: string | null;
  /** `reviewReason` (mvp3-0.4.1): motivo preciso del riesame, in parole semplici */
  qualification: { id: string | null; status: string; validFrom: string | null; validUntil: string | null; reviewTrigger: string | null; reviewReason?: string | null } | null;
  /** mvp3-0.4.0: a che punto è l'identità della persona */
  identity: 'linked' | 'declared' | 'pending_link' | 'unresolved' | 'closed' | string | null;
  /** mvp3-0.4.0: l'unica cosa da fare adesso sulla riga (è il pulsante della riga) */
  nextStep: 'resolve_identity' | 'await_link_confirmation' | 'record_assessment' | 'await_confirmation' | 'grant' | 'close_review' | string | null;
  endedOn: string | null;
}

export interface RoleProfile {
  id: string;
  name: string;
  family: string;
  isOversight: boolean;
  isCritical: boolean;
  validityMonths: number;
  allowedMethods: string[];
  status: string;
}

export interface MyQualifications {
  person: { pseudonym: string; displayName: string | null } | null;
  items: {
    personRoleId: string;
    roleName: string;
    systemName: string | null; systemShortName?: string | null;
    state: string;
    endedOn: string | null;
    why: string | null;
    /** `reviewReason` (mvp3-0.4.1): frase pronta «La qualificazione è in riesame e per ora non conta: …» */
    qualification: { status: string; validFrom: string | null; validUntil: string | null; reviewReason?: string | null } | null;
    participations: { learningPath: string; enrolledOn: string | null; completedOn: string | null }[];
  }[];
  notice: { code: string; title: string; noticeReference: string | null; noticeGivenOn: string | null; retentionMonths: number | null; destinationConstraints: string | null } | null;
  statement: string | null;
}

export interface ImportKind {
  kind: string;
  label: string;
  note: string | null;
  columns: { key: string; label: string; aliases: string[]; required: boolean }[];
}

export interface ImportBatch {
  batchId: string;
  kind: string;
  state: string;
  counts: { rows: number; valid: number; quarantined: number; applied: number; proposed: number };
  discardedFields: string[];
  quarantine: { rowNo: number; reason: string }[];
}

/* ---------- Lettura ---------- */

function count(v: unknown): Count {
  if (!isObj(v) || bool(v, 'suppressed') === true) return { suppressed: true, reason: str(v, 'reason') };
  const band = str(v, 'numeratorBand');
  return { suppressed: false, numerator: band ? null : num(v, 'numerator') ?? 0, denominator: num(v, 'denominator') ?? 0, band: band === 'lt_k' || band === 'hidden' ? band : null, persons: num(v, 'persons') };
}

export function normalizeOverview(v: unknown): PeopleOverview {
  const cc = at(v, 'criticalCoverage');
  const allSuppressed = bool(v, 'suppressed') === true;
  const n = (k: string) => (allSuppressed ? null : num(v, k));
  return {
    headline: str(v, 'status.headline') ?? '',
    actor: str(v, 'status.actor'),
    nextAction: str(v, 'status.nextAction.label') ? { label: str(v, 'status.nextAction.label')!, href: str(v, 'status.nextAction.href') ?? '' } : null,
    note: str(v, 'status.note'),
    coverage: { ...count(cc), rulesVersion: str(cc, 'rulesVersion'), inScore: bool(cc, 'inScore') === true, plannedWeight: num(cc, 'plannedScore.weight') },
    expiring: n('expiringWithin60Days'),
    underReview: n('underReview'),
    uncoveredOver30Days: n('uncoveredOver30Days'),
    byFamily: asArray(at(v, 'byFamily')).filter(isObj).map((f) => ({ family: str(f, 'family') ?? '', label: str(f, 'label') ?? '', count: count(f) })),
    literacy: isObj(at(v, 'literacy')) ? { withMeasure: num(v, 'literacy.roleGroupsWithMeasure') ?? 0, groups: num(v, 'literacy.roleGroups') ?? 0 } : null,
    k: num(v, 'k') ?? 5,
  };
}

const sig = (v: unknown): Signature | null => (isObj(v) ? { userId: str(v, 'userId'), name: str(v, 'name') ?? '—', at: str(v, 'at'), current: bool(v, 'current') !== false } : null);

export function normalizeCollection(v: unknown): WorkerDataCollection {
  return {
    id: str(v, 'id') ?? '',
    code: str(v, 'code') ?? '',
    purpose: str(v, 'purpose') ?? '',
    purposeLabel: str(v, 'purposeLabel') ?? str(v, 'purpose') ?? '',
    title: str(v, 'title') ?? t('Scheda di rilevazione'),
    description: str(v, 'description'),
    dataItems: asArray(at(v, 'dataItems')).filter(isObj).map((d) => ({ key: str(d, 'key') ?? '', label: str(d, 'label') ?? '' })),
    legalBasisNote: str(v, 'legalBasisNote'),
    noticeReference: str(v, 'noticeReference'),
    noticeGivenOn: str(v, 'noticeGivenOn'),
    statuteArt4Assessment: str(v, 'statuteArt4Assessment'),
    statuteArt4Note: str(v, 'statuteArt4Note'),
    destinationConstraints: str(v, 'destinationConstraints'),
    retentionMonths: num(v, 'retentionMonths'),
    individualVisibility: strings(at(v, 'individualVisibility')),
    status: str(v, 'status') ?? 'draft',
    signatures: { hr: sig(at(v, 'signatures.hr')), dpo: sig(at(v, 'signatures.dpo')) },
    activatedAt: str(v, 'activatedAt'),
    reviewDueOn: str(v, 'reviewDueOn'),
    missing: strings(at(v, 'missing')),
    legalWarnings: asArray(at(v, 'legalWarnings')).map((w) => (isObj(w) ? str(w, 'text') ?? '' : typeof w === 'string' ? w : '')).filter(Boolean),
  };
}

export function normalizePersonRole(v: unknown): PersonRole {
  const q = at(v, 'qualification');
  return {
    id: str(v, 'id') ?? '',
    personId: str(v, 'personId'),
    pseudonym: str(v, 'pseudonym') ?? '',
    displayName: str(v, 'displayName'),
    roleProfileId: str(v, 'roleProfileId'),
    roleName: str(v, 'roleName') ?? t('Ruolo'),
    family: str(v, 'family'),
    isCritical: bool(v, 'isCritical') === true,
    systemId: str(v, 'systemId'),
    systemName: str(v, 'systemName'), systemShortName: str(v, 'systemShortName'),
    priorityClass: num(v, 'priorityClass'),
    state: str(v, 'state') ?? 'identified',
    basis: str(v, 'basis'),
    membership: str(v, 'membership'),
    identity: str(v, 'identity'),
    nextStep: str(v, 'nextStep'),
    endedOn: str(v, 'endedOn'),
    qualification: isObj(q) ? { id: str(q, 'id'), status: str(q, 'status') ?? '', validFrom: str(q, 'validFrom'), validUntil: str(q, 'validUntil'), reviewTrigger: str(q, 'reviewTrigger'), reviewReason: str(q, 'reviewReason') } : null,
  };
}

/* ---------- Hook ---------- */

export function usePeopleOverview(enabledFlag = true) {
  const { key, enabled } = useKey('mvp3', 'overview');
  return useQuery({ queryKey: key, enabled: enabled && enabledFlag, queryFn: async ({ signal }) => normalizeOverview(await apiRequest<unknown>('/people/overview', { signal })) });
}

export function useCollections() {
  const { key, enabled } = useKey('mvp3', 'collections');
  return useQuery({
    queryKey: key,
    enabled,
    queryFn: async ({ signal }) => asArray(await apiRequest<unknown>('/worker-data-collections', { signal })).filter(isObj).map(normalizeCollection),
  });
}

export function useCollection(id: string | undefined) {
  const { key, enabled } = useKey('mvp3', 'collection', id);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!id,
    queryFn: async ({ signal }) => normalizeCollection(await apiRequest<unknown>(`/worker-data-collections/${enc(id)}`, { signal })),
  });
}

/** Che cosa manca perché la raccolta per una finalità possa partire (frasi pronte del server). */
export function useClearance(purpose: string, enabledFlag = true) {
  const { key, enabled } = useKey('mvp3', 'clearance', purpose);
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFlag,
    queryFn: async ({ signal }) => {
      const r = await apiRequest<unknown>('/worker-data-collections/clearance', { signal, query: { purpose } });
      return { cleared: bool(r, 'cleared') === true, collectionId: str(r, 'collectionId'), missing: strings(at(r, 'missing')) };
    },
  });
}

/** Chi è DPO (serve a mostrare a chi tocca la seconda firma). Visibile a CAIO, Compliance, HR, auditor. */
export function useQualifiers(enabledFlag = true) {
  const { key, enabled } = useKey('mvp3', 'qualifiers');
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFlag,
    retry: false,
    queryFn: async ({ signal }) =>
      asArray(await apiRequest<unknown>('/mvp3/qualifiers', { signal }))
        .filter(isObj)
        .map((q) => ({ id: str(q, 'id') ?? '', userId: str(q, 'userId') ?? '', userName: str(q, 'userName') ?? '', qualifier: str(q, 'qualifier') ?? '', status: str(q, 'status') ?? 'active', taskId: str(q, 'taskId') })),
  });
}

export function usePersonRoles(enabledFlag = true) {
  const { key, enabled } = useKey('mvp3', 'person-roles');
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFlag,
    retry: false,
    queryFn: async ({ signal }) => {
      const r = await apiRequest<unknown>('/people/person-roles', { signal, query: { limit: 100 } });
      return { items: asArray(r, 'items').filter(isObj).map(normalizePersonRole), total: num(r, 'total'), visibility: str(r, 'visibility') };
    },
  });
}

export function useRoleProfiles(enabledFlag = true) {
  const { key, enabled } = useKey('mvp3', 'role-profiles');
  return useQuery({
    queryKey: key,
    enabled: enabled && enabledFlag,
    retry: false,
    queryFn: async ({ signal }) =>
      asArray(await apiRequest<unknown>('/people/role-profiles', { signal }))
        .filter(isObj)
        .map((r) => ({
          id: str(r, 'id') ?? '',
          name: str(r, 'name') ?? '',
          family: str(r, 'family') ?? '',
          isOversight: bool(r, 'isOversight') === true,
          isCritical: bool(r, 'isCritical') === true,
          validityMonths: num(r, 'validityMonths') ?? 24,
          allowedMethods: strings(at(r, 'allowedMethods')),
          status: str(r, 'status') ?? 'active',
        })),
  });
}

export function useGrantConditions(personRoleId: string | null) {
  const { key, enabled } = useKey('mvp3', 'grant', personRoleId);
  return useQuery({
    queryKey: key,
    enabled: enabled && !!personRoleId,
    retry: false,
    queryFn: async ({ signal }) => {
      const r = await apiRequest<unknown>(`/people/person-roles/${enc(personRoleId)}/grant-conditions`, { signal });
      return {
        taskId: str(r, 'taskId'),
        confirmationTaskId: str(r, 'confirmationTaskId'),
        assessmentId: str(r, 'assessmentId'),
        validUntil: str(r, 'validUntil'),
        conditions: asArray(at(r, 'conditions')).filter(isObj).map((c) => ({ key: str(c, 'key') ?? '', label: str(c, 'label') ?? '', satisfied: bool(c, 'satisfied') === true, detail: str(c, 'detail') })),
      };
    },
  });
}

/** mvp3-0.3.0: HR chiarisce una coincidenza di nome. `userId` collega; `null` dichiara che sono persone diverse. */
export function useLinkPersonUser() {
  const qc = useQueryClient();
  return useMutation({
    // mvp3-0.3.2: con un nome diverso il server risponde 409 LINK_NAME_MISMATCH; `confirmMismatch` crea una proposta (202)
    mutationFn: (input: { personId: string; userId: string | null; rationale: string; confirmMismatch?: boolean }) =>
      apiRequest<{ personId: string; linked: boolean; mode?: 'immediate' | 'proposal'; noticeTaskId?: string | null; proposalId?: string; userTaskId?: string; secondTaskId?: string | null; identity?: string }>(
        `/people/persons/${enc(input.personId)}/link-user`,
        { method: 'POST', body: { userId: input.userId, rationale: input.rationale, ...(input.confirmMismatch ? { confirmMismatch: true } : {}) } },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['mvp3'] });
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      void qc.invalidateQueries({ queryKey: ['task'] });
    },
  });
}

export function useMyQualifications() {
  const { key, enabled } = useKey('mvp3', 'mine');
  return useQuery({
    queryKey: key,
    enabled,
    queryFn: async ({ signal }): Promise<MyQualifications> => {
      const r = await apiRequest<unknown>('/me/qualifications', { signal });
      const n = at(r, 'notice');
      return {
        person: isObj(at(r, 'person')) ? { pseudonym: str(r, 'person.pseudonym') ?? '', displayName: str(r, 'person.displayName') } : null,
        items: asArray(at(r, 'items')).filter(isObj).map((i) => ({
          personRoleId: str(i, 'personRoleId') ?? '',
          roleName: str(i, 'roleName') ?? '',
          systemName: str(i, 'systemName'), systemShortName: str(i, 'systemShortName'),
          state: str(i, 'state') ?? '',
          endedOn: str(i, 'endedOn'),
          why: str(i, 'why'),
          qualification: isObj(at(i, 'qualification')) ? { status: str(i, 'qualification.status') ?? '', validFrom: str(i, 'qualification.validFrom'), validUntil: str(i, 'qualification.validUntil'), reviewReason: str(i, 'qualification.reviewReason') } : null,
          participations: asArray(at(i, 'participations')).filter(isObj).map((p) => ({ learningPath: str(p, 'learningPath') ?? '', enrolledOn: str(p, 'enrolledOn'), completedOn: str(p, 'completedOn') })),
        })),
        notice: isObj(n)
          ? { code: str(n, 'code') ?? '', title: str(n, 'title') ?? '', noticeReference: str(n, 'noticeReference'), noticeGivenOn: str(n, 'noticeGivenOn'), retentionMonths: num(n, 'retentionMonths'), destinationConstraints: str(n, 'destinationConstraints') }
          : null,
        statement: str(r, 'statement'),
      };
    },
  });
}

export function useImportKinds() {
  const { key, enabled } = useKey('mvp3', 'import-kinds');
  return useQuery({
    queryKey: key,
    enabled,
    retry: false,
    queryFn: async ({ signal }): Promise<ImportKind[]> =>
      asArray(await apiRequest<unknown>('/imports/kinds', { signal }))
        .filter(isObj)
        .map((k) => ({
          kind: str(k, 'kind') ?? '',
          label: str(k, 'label') ?? '',
          note: str(k, 'note'),
          columns: asArray(at(k, 'columns')).filter(isObj).map((c) => ({ key: str(c, 'key') ?? '', label: str(c, 'label') ?? '', aliases: strings(at(c, 'aliases')), required: bool(c, 'required') === true })),
        })),
  });
}

export function normalizeBatch(v: unknown): ImportBatch {
  return {
    batchId: str(v, 'batchId', 'id') ?? '',
    kind: str(v, 'kind') ?? '',
    state: str(v, 'state') ?? 'staged',
    counts: {
      rows: num(v, 'counts.rows') ?? 0,
      valid: num(v, 'counts.valid') ?? 0,
      quarantined: num(v, 'counts.quarantined') ?? 0,
      applied: num(v, 'counts.applied') ?? 0,
      proposed: num(v, 'counts.proposed') ?? 0,
    },
    discardedFields: strings(at(v, 'discardedFields')),
    quarantine: (Array.isArray(at(v, 'quarantine'))
      ? asArray(at(v, 'quarantine'))
      : asArray(at(v, 'rows')).filter((r) => isObj(r) && str(r, 'state') === 'quarantined')
    )
      .filter(isObj)
      .map((q) => ({ rowNo: num(q, 'rowNo') ?? 0, reason: str(q, 'reason') ?? '' })),
  };
}

/* ---------- Scritture ---------- */

function useMvp3Write<TVars, TOut = unknown>(fn: (v: TVars) => Promise<TOut>) {
  const qc = useQueryClient();
  const all = useInvalidateAll();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['mvp3'] });
      all();
    },
  });
}

export function useUpdateCollection(id: string) {
  return useMvp3Write(async (v: Partial<Pick<WorkerDataCollection, 'noticeReference' | 'noticeGivenOn' | 'legalBasisNote' | 'statuteArt4Assessment' | 'retentionMonths'>>) =>
    normalizeCollection(await apiRequest<unknown>(`/worker-data-collections/${enc(id)}`, { method: 'PATCH', body: v })),
  );
}

export function useSignCollection(id: string) {
  return useMvp3Write(async (as: 'hr' | 'dpo') => normalizeCollection(await apiRequest<unknown>(`/worker-data-collections/${enc(id)}/sign`, { method: 'POST', body: { as } })));
}

export function useAddPersonRole() {
  return useMvp3Write(async (v: {
    newPerson?: { displayName: string; employmentType: string; vendorName?: string };
    personId?: string;
    roleProfileId: string;
    systemId?: string;
    basis: string;
    rationale: string;
  }) => normalizePersonRole(await apiRequest<unknown>('/people/person-roles', { method: 'POST', body: v })));
}

export function useAddAssessment(personRoleId: string) {
  return useMvp3Write(async (v: { method: string; assessedOn: string; passed: boolean; evidenceKind: string; assessorUserId: string; documentReference?: string; score?: number; threshold?: number }) => {
    const r = await apiRequest<unknown>(`/people/person-roles/${enc(personRoleId)}/assessments`, { method: 'POST', body: v });
    // mvp3-0.2.0: se chi registra non è chi ha condotto la verifica, quella persona deve confermarla
    // mvp3-0.4.0: `confirmationKind` dice chi conferma (il verificatore o un testimone)
    return { passed: bool(r, 'passed') === true, methodAllowed: bool(r, 'methodAllowed') !== false, grantTaskId: str(r, 'grantTaskId'), confirmation: str(r, 'confirmation'), confirmationKind: str(r, 'confirmationKind') };
  });
}

export function useReviewQualification() {
  return useMvp3Write((v: { id: string; outcome: 'confirmed' | 'reassess' | 'revoked'; rationale: string }) =>
    apiRequest<unknown>(`/people/qualifications/${enc(v.id)}/review`, { method: 'POST', body: { outcome: v.outcome, rationale: v.rationale } }),
  );
}

export interface ClosedPerson {
  personId: string;
  pseudonym: string;
  displayName: string | null;
  closedReason: string | null;
  closedReasonText: string;
  closedOn: string | null;
  closedBy: string | null;
  roles: { roleName: string; systemId: string | null; endedOn: string | null }[];
  next: string | null;
}

/** mvp3-0.4.1: persone chiuse (HR con il nome, auditor con lo pseudonimo). */
export function useClosedPersons(enabled: boolean) {
  const { key, enabled: on } = useKey('mvp3', 'closed');
  return useQuery({
    queryKey: key,
    enabled: on && enabled,
    queryFn: async ({ signal }): Promise<ClosedPerson[]> =>
      asArray(await apiRequest<unknown>('/people/persons/closed', { signal }), 'items')
        .filter(isObj)
        .map((x) => ({
          personId: str(x, 'personId') ?? '',
          pseudonym: str(x, 'pseudonym') ?? '',
          displayName: str(x, 'displayName'),
          closedReason: str(x, 'closedReason'),
          closedReasonText: str(x, 'closedReasonText') ?? t('Chiusa'),
          closedOn: str(x, 'closedOn'),
          closedBy: str(x, 'closedBy'),
          roles: asArray(at(x, 'roles')).filter(isObj).map((r) => ({ roleName: str(r, 'roleName') ?? '', systemId: str(r, 'systemId'), endedOn: str(r, 'endedOn') })),
          next: str(x, 'next'),
        })),
  });
}

/** mvp3-0.4.0: identità sbagliata → si chiude la persona (con qualificazioni vive decide una seconda persona, 202). */
export function useClosePerson() {
  return useMvp3Write((v: { personId: string; rationale: string }) =>
    apiRequest<{ personId: string; closed: boolean; taskId?: string }>(`/people/persons/${enc(v.personId)}/close`, { method: 'POST', body: { rationale: v.rationale } }),
  );
}

export function useUploadImport() {
  return useMvp3Write(async (v: { kind: string; file: File }) => {
    const form = new FormData();
    form.append('kind', v.kind);
    form.append('file', v.file);
    return normalizeBatch(await apiRequest<unknown>('/imports', { method: 'POST', body: form }));
  });
}

export function useResolveImport() {
  return useMvp3Write(async (v: { batchId: string; how: 'apply' | 'discard'; rationale: string }) =>
    normalizeBatch(await apiRequest<unknown>(`/imports/${enc(v.batchId)}/${v.how}`, { method: 'POST', body: { rationale: v.rationale } })),
  );
}

/** Proposta di designazione (DPO): vale solo dopo la conferma di una seconda persona (mvp3-0.2.0). */
export function useProposeQualifier() {
  return useMvp3Write(async (v: { userId: string; qualifier: 'is_dpo'; rationale: string }) => {
    const r = await apiRequest<unknown>('/mvp3/qualifiers', { method: 'POST', body: v });
    return { status: str(r, 'status'), confirmerId: str(r, 'confirmerId'), taskId: str(r, 'taskId') };
  });
}
