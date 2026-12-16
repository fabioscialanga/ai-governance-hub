/**
 * Dati simulati di MVP 3 «base comune» e «Persone e competenze» (docs/contratto-api-mvp3.md).
 * Forme copiate dalle risposte del backend vero (istanza di prova, 1/12/2026): scheda SCH-001 in bozza,
 * Laura Conti DPO, cinque ruoli, popolazione vuota, soglia di numerosità 5.
 */
import { http, HttpResponse } from 'msw';
import { activeModules, db, shortOfName, newId, onReset, userById, USERS, type MockTask } from './data';
import { requestUser } from './auth';
import { mt } from './i18n';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type User = NonNullable<ReturnType<typeof userById>>;
const API = '*/api/v1';
const K = 5;

const fail = (status: number, code: string, message: string, details: Record<string, unknown> = {}) => HttpResponse.json({ error: { code, message, details } }, { status });
const auth = (r: Request) => requestUser(r);
const unauth = () => fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
const notFound = () => fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
const validRationale = (r: unknown) => typeof r === 'string' && r.trim().length >= 10;
async function body(r: Request): Promise<Json> {
  try {
    return await r.json();
  } catch {
    return null;
  }
}
const peopleOn = (u: User) => activeModules(u.tenantId).includes('people');
const inactive = () => fail(409, 'MODULE_INACTIVE', mt('Il presidio Persone e competenze non è attivo'), { module: 'people' });

export const SCH_ID = '80000000-0000-4000-8000-000000000001';
const DATA_ITEMS = [
  ['display_name', mt('Nome della persona')], ['employment_type', mt('Tipo di rapporto (dipendente, somministrato, collaboratore, personale di fornitore)')],
  ['role_profile', mt('Ruolo rispetto ai sistemi AI')], ['system', mt('Impiego di AI su cui svolge il ruolo')], ['basis', mt('Perché la persona è nel registro (attività svolta)')],
  ['assessment_method', mt('Metodo della verifica')], ['assessment_date', mt('Data della verifica')], ['assessment_outcome', mt('Esito della verifica (superata o no, punteggio e soglia)')],
  ['assessor', mt('Chi ha condotto la verifica')], ['evidence_kind', mt('Tipo di prova e riferimento del documento')], ['qualification_validity', mt('Validità della qualificazione')],
].map(([key, label]) => ({ key, label }));
const ROLE_SEED = [
  [mt('Amministratore di sistema'), 'build', false, ['practical', 'test']],
  [mt('Operatore di sorveglianza'), 'use', true, ['observed_on_job', 'practical']],
  [mt('Revisore delle decisioni'), 'use', false, ['practical', 'observed_on_job', 'case_review']],
  [mt('System owner'), 'operate', false, ['case_review', 'practical']],
  [mt('Valutatore del rischio'), 'govern', false, ['test', 'case_review']],
] as const;
const REVIEWER = ROLE_SEED[2][0];
const ADMITTED = ['independent_certification', 'attestation_after_verification', 'internal_documented_test'];

interface PR { id: string; tenantId: string; personId: string; pseudonym: string; displayName: string; userId: string | null; roleProfileId: string; systemId: string | null; basis: string; state: string; membership: string; qualification: Json | null; assessments: Json[]; grantTaskId: string | null; identityCleared?: boolean; confirmationTaskId?: string | null; pendingLink?: string | null; closed?: boolean; closedBy?: string | null }
export const store: { collection: Json; roles: Json[]; rows: PR[]; batches: Map<string, Json> } = { collection: null, roles: [], rows: [], batches: new Map() };

function seed() {
  store.collection = {
    id: SCH_ID, tenantId: '10000000-0000-4000-8000-000000000001', code: 'SCH-001', purpose: 'qualification_register', purposeLabel: mt('Registro delle qualificazioni'), module: 'people',
    title: mt('Registro delle qualificazioni dei ruoli critici'), description: mt('Chi svolge un ruolo critico sui sistemi AI, la verifica superata, la prova e la validità della qualificazione.'),
    dataItems: DATA_ITEMS, legalBasisNote: mt('Da completare a cura del DPO.'), noticeReference: mt('Informativa al personale sul registro delle qualificazioni (bozza)'), noticeGivenOn: null,
    statuteArt4Assessment: 'not_applicable', statuteArt4Note: null,
    destinationConstraints: mt('I dati raccolti con questa scheda servono solo alla finalità indicata. Sono esclusi la valutazione delle prestazioni e qualunque uso disciplinare.'),
    destinationAdditions: null, retentionMonths: 36, individualVisibility: ['hr', 'subject'], status: 'draft', signatures: { hr: null, dpo: null }, activatedAt: null, reviewDueOn: null, closedReason: null,
    legalWarnings: [{ text: mt('Da verificare con un legale: base giuridica, informativa e conservazione del registro delle qualificazioni e delle verifiche (GDPR artt. 6, 13, 88).'), isObligation: false }],
    createdAt: '2026-11-30T09:00:00.000Z',
  };
  store.roles = ROLE_SEED.map(([name, family, isOversight, allowedMethods], i) => ({
    id: `81000000-0000-4000-8000-00000000000${i + 1}`, name, family, isOversight, decidesOnPersons: name === REVIEWER, ownsHighRisk: false,
    criticalByPolicy: !isOversight && name !== REVIEWER, isCritical: true, criticalBasis: isOversight ? 'oversight_on_persons' : 'tenant_policy', criticalityComputed: isOversight,
    validityMonths: 24, allowedMethods, status: 'active', inUse: false,
  }));
  store.rows = [];
  store.batches = new Map();
}
seed();
onReset.push(seed);

const DPO = '20000000-0000-4000-8000-000000000002';
function missing(c: Json): string[] {
  const m: string[] = [];
  if (c.status === 'draft') m.push(mt('La scheda {code} è in bozza.', { code: c.code }));
  if (!c.noticeGivenOn) m.push(mt('Indica la data in cui è stata resa l’informativa.'));
  if (!c.signatures.hr) m.push(mt('Manca la firma di HR.'));
  if (!c.signatures.dpo) m.push(mt('Manca la firma del DPO.'));
  return m;
}
const view = (c: Json) => ({ ...c, missing: missing(c).filter((x) => !x.includes('in bozza') && !x.includes('in draft')) });
const cleared = () => store.collection.status === 'active';

/** mvp3-0.4.0: stato dell'identità e unico passo successivo della riga. */
function identityOf(r: PR): string {
  return r.closed ? 'closed' : r.userId ? 'linked' : r.identityCleared ? 'declared' : r.pendingLink ? 'pending_link' : 'unresolved';
}
const openTask = (id: string | null | undefined) => !!id && db.tasks.get(id)?.detail.status === 'open';
function nextStepOf(r: PR): string | null {
  const id = identityOf(r);
  if (id === 'closed') return null;
  if (id === 'unresolved') return 'resolve_identity';
  if (id === 'pending_link') return 'await_link_confirmation';
  if (r.state === 'under_review') return 'close_review';
  if (openTask(r.confirmationTaskId)) return 'await_confirmation';
  if (openTask(r.grantTaskId)) return 'grant';
  if (r.qualification?.status === 'valid') return null;
  return 'record_assessment';
}

function prView(r: PR, u: User) {
  const role = store.roles.find((x) => x.id === r.roleProfileId);
  const sys = r.systemId ? db.systems.get(r.systemId)?.listItem : null;
  const hr = u.role === 'hr';
  return {
    id: r.id, pseudonym: r.pseudonym, roleProfileId: r.roleProfileId, roleName: role?.name, family: role?.family, isCritical: true, systemId: r.systemId, systemName: sys?.name ?? null, systemShortName: shortOfName(sys?.name ?? null),
    priorityClass: role?.isOversight ? 1 : 2, state: r.state, endedOn: r.closed ? '2026-12-02' : null, basis: r.basis, qualification: r.qualification,
    identity: identityOf(r), nextStep: nextStepOf(r),
    ...(hr ? { personId: r.personId, displayName: r.displayName, employmentType: 'employee', source: 'manual', membership: r.membership } : {}),
  };
}

function overview(u: User) {
  const crit = store.rows.filter((r) => r.tenantId === u.tenantId);
  const valid = crit.filter((r) => r.qualification?.status === 'valid').length;
  const head = crit.length < K ? mt('Meno di 5 persone nei ruoli critici: i numeri non si mostrano per proteggere la riservatezza.') : mt('{count} ruoli critici su {total} non hanno una qualificazione valida.', { count: crit.length - valid, total: crit.length });
  const base = { status: { headline: head, actor: u.role === 'hr' ? 'hr' : u.role, nextAction: crit.some((r) => r.state !== 'qualified') && u.role === 'hr' ? { label: mt('Apri i ruoli scoperti'), href: '/persone/scoperti' } : null, note: mt('Conta solo chi ha superato una verifica. Aver frequentato un corso non basta.') } };
  const cc = { rulesVersion: 'qualified-roles-1.0.0', inScore: false, plannedScore: { rulesVersion: 'score-2.0.0', component: 'qualified_roles', weight: 0.1, active: false }, policyVersion: 0, populationVersion: null };
  if (crit.length < K) return { ...base, criticalCoverage: { suppressed: true, reason: mt('Meno di 5 persone: il dato non si mostra per proteggere la riservatezza.'), ...cc }, byFamily: [], suppressed: true, literacy: { roleGroupsWithMeasure: 0, roleGroups: 0 }, k: K, visibility: 'aggregate' };
  return { ...base, criticalCoverage: { suppressed: false, numerator: valid, denominator: crit.length, perimeter: { pendingConfirmation: crit.filter((r) => r.membership === 'pending_confirmation').length }, ...cc }, byFamily: [], expiringWithin60Days: 0, underReview: crit.filter((r) => r.state === 'under_review').length, uncoveredOver30Days: 0, literacy: { roleGroupsWithMeasure: 0, roleGroups: 0 }, k: K, visibility: 'aggregate' };
}

/** mvp3-0.3.0: utenti dal nome uguale o simile (una parola in comune) a quello di una persona non collegata. */
export function similarUsers(r: PR) {
  if (r.userId || r.identityCleared) return [];
  const words = (n: string) => n.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').split(/[^a-z]+/).filter((w) => w.length > 2);
  const mine = new Set(words(r.displayName));
  return USERS.filter((x) => x.tenantId === r.tenantId && words(x.name).some((w) => mine.has(w)));
}

function grantFacts(r: PR) {
  const last = r.assessments[r.assessments.length - 1];
  if (!last) return [];
  const by = userById(last.assessorUserId)?.name ?? '—', rec = userById(last.recordedBy)?.name ?? '—';
  return [
    { label: mt('Verifica'), value: mt('del {date}', { date: last.assessedOn }) },
    { label: mt('Condotta da'), value: by },
    { label: mt('Registrata da'), value: rec },
    ...(last.assessorUserId === last.recordedBy ? [{ label: mt('Nota'), value: mt('La stessa persona ha condotto e registrato la verifica.') }] : []),
    ...(!r.userId && !r.identityCleared ? [{ label: mt('Identità'), value: mt('La persona non è collegata a un utente: prima di concedere dichiara se è un utente della piattaforma (collega) o no.') }] : []),
  ];
}

function grantConds(r: PR) {
  const last = r.assessments[r.assessments.length - 1];
  if (!last) return [];
  const sim = similarUsers(r);
  return [
    // mvp3-0.3.1: richiesta per ogni persona non collegata, non solo con nomi simili
    { key: 'identity_clarified', label: mt('Identità della persona attestata da HR (collegata a un utente o dichiarata non utente)'), satisfied: !!r.userId || !!r.identityCleared, detail: r.userId || r.identityCleared ? null : sim.length ? mt('Il nome è uguale o simile a quello di {names}: HR collega la persona o dichiara che non è un utente della piattaforma', { names: sim.map((x) => x.name).join(', ') }) : mt('La persona non è collegata a un utente: HR la collega all’utente oppure dichiara che non è un utente della piattaforma') },
    { key: 'assessment_confirmed', label: mt('Verifica confermata da chi l’ha condotta'), satisfied: !!last?.confirmed, detail: null },
    { key: 'assessment_passed', label: mt('Verifica superata con un metodo ammesso per il ruolo'), satisfied: !!last?.passed, detail: null },
    { key: 'evidence_admitted', label: mt('Prova ammessa dalla politica formativa (non la sola frequenza)'), satisfied: !!last && ADMITTED.includes(last.evidenceKind), detail: last && !ADMITTED.includes(last.evidenceKind) ? mt('«{kind}» non è una prova ammessa dalla politica v0', { kind: last.evidenceKind }) : null },
    { key: 'role_still_held', label: mt('La persona svolge ancora il ruolo'), satisfied: true, detail: null },
    { key: 'validity_in_future', label: mt('La verifica è abbastanza recente da dare una qualificazione valida'), satisfied: true, detail: null },
    { key: 'collection_cleared', label: mt('Informativa e scheda di rilevazione attive'), satisfied: cleared(), detail: null },
  ];
}

/** Effetti della decisione di concessione (POST /tasks/:id/decision su qualification_grant). */
export function peopleDecision(t: MockTask, u: User, action: string): Response | null {
  if (t.detail.category === 'assessment_confirmation') {
    const r = store.rows.find((x) => x.id === t.detail.personRoleId);
    const last = r?.assessments[r.assessments.length - 1];
    if (!r || !last || t.detail.status !== 'open') return fail(409, 'CONFIRMATION_CLOSED', mt('Questa conferma non serve più: la verifica è stata sostituita da una più recente o la persona non ha più il ruolo'));
    r.confirmationTaskId = null;
    t.detail.status = 'done';
    t.detail.outcome = action;
    if (action === 'approve') {
      last.confirmed = true;
      const assignee = USERS.find((x) => x.tenantId === u.tenantId && x.role === 'hr' && x.id !== last.recordedBy && x.id !== last.assessorUserId) ?? USERS.find((x) => x.tenantId === u.tenantId && x.role === 'caio')!;
      const gid = newId();
      db.tasks.set(gid, { tenantId: u.tenantId, waitingFor: new Set(), doneFor: new Set(), assessedBy: last.recordedBy, detail: { ...t.detail, id: gid, category: 'qualification_grant', title: mt('Concedere la qualificazione di {code}', { code: r.pseudonym }), status: 'open', outcome: null, assigneeId: assignee.id, assigneeName: assignee.name, allowedActions: ['approve', 'request_integration'], conditions: grantConds(r).map((c) => ({ ...c, waivable: false, evidenceId: null })), facts: grantFacts(r), actionLabels: { approve: mt('Concedi la qualificazione'), request_integration: mt('Serve una nuova verifica') } } });
      r.grantTaskId = gid;
    } else {
      r.assessments.pop();
      r.state = 'identified';
    }
    return HttpResponse.json({ decision: { id: newId(), action }, task: { id: t.detail.id, status: 'done', outcome: action }, waivedConditions: [], workflow: null });
  }
  if (t.detail.category !== 'qualification_grant') return null;
  const r = store.rows.find((x) => x.grantTaskId === t.detail.id);
  if (!r) return fail(409, 'GRANT_REQUEST_CLOSED', mt('Richiesta superata da una verifica più recente'));
  const last = r.assessments[r.assessments.length - 1];
  if (u.id === last?.recordedBy || u.id === last?.assessorUserId || u.id === r.userId) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha verificato o è stato verificato non può concedere la qualificazione'));
  if (action === 'approve') {
    const unmet = grantConds(r).filter((c) => !c.satisfied);
    if (unmet.length) return fail(409, 'GATE_NOT_SATISFIED', mt('Condizioni non soddisfatte'), { unmet });
    const until = new Date(last.assessedOn);
    until.setMonth(until.getMonth() + 24);
    r.qualification = { id: newId(), status: 'valid', validFrom: last.assessedOn, validUntil: until.toISOString().slice(0, 10), reviewTrigger: null };
    r.state = 'qualified';
  } else r.state = 'identified';
  t.detail.status = 'done';
  t.detail.outcome = action;
  r.grantTaskId = null;
  return HttpResponse.json({ decision: { id: newId(), action }, task: { id: t.detail.id, status: 'done', outcome: action }, waivedConditions: [], workflow: null });
}

export const peopleHandlers = [
  http.get(`${API}/worker-data-collections`, ({ request }) => (auth(request) ? HttpResponse.json([view(store.collection)]) : unauth())),
  http.get(`${API}/worker-data-collections/clearance`, ({ request }) => {
    if (!auth(request)) return unauth();
    return HttpResponse.json({ purpose: 'qualification_register', cleared: cleared(), collectionId: SCH_ID, missing: cleared() ? [] : missing(store.collection) });
  }),
  http.get(`${API}/worker-data-collections/:id`, ({ request, params }) => (!auth(request) ? unauth() : params.id === SCH_ID ? HttpResponse.json(view(store.collection)) : notFound())),
  http.patch(`${API}/worker-data-collections/:id`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauth();
    if (params.id !== SCH_ID) return notFound();
    if (!['hr', 'compliance', 'caio'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Operazione non consentita'));
    const c = store.collection;
    if (c.status !== 'draft') return fail(409, 'COLLECTION_NOT_DRAFT', mt('La scheda non è in bozza'));
    const b = (await body(request)) ?? {};
    const before = JSON.stringify(c);
    for (const k of ['noticeReference', 'noticeGivenOn', 'legalBasisNote', 'statuteArt4Assessment', 'retentionMonths']) if (k in b) c[k] = b[k];
    if (JSON.stringify(c) !== before) c.signatures = { hr: null, dpo: null };
    return HttpResponse.json(view(c));
  }),
  http.post(`${API}/worker-data-collections/:id/sign`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauth();
    if (params.id !== SCH_ID) return notFound();
    const c = store.collection;
    const b = (await body(request)) ?? {};
    if (!c.noticeGivenOn) return fail(409, 'COLLECTION_INCOMPLETE', mt('La scheda non si può ancora firmare'), { missing: [mt('Indica la data in cui è stata resa l’informativa.')] });
    if (b.as === 'hr' && u.role !== 'hr') return fail(403, 'FORBIDDEN', mt('Firma come HR solo un utente HR'));
    if (b.as === 'dpo' && u.id !== DPO) return fail(403, 'FORBIDDEN', mt('Firma come DPO solo l’utente designato DPO'));
    const other = b.as === 'hr' ? c.signatures.dpo : c.signatures.hr;
    if (other?.userId === u.id) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Le due firme devono essere di due persone diverse'));
    c.signatures[b.as] = { userId: u.id, name: u.name, at: new Date().toISOString(), current: true };
    if (c.signatures.hr && c.signatures.dpo) {
      c.status = 'active';
      c.activatedAt = new Date().toISOString();
      const d = new Date();
      d.setFullYear(d.getFullYear() + 1);
      c.reviewDueOn = d.toISOString().slice(0, 10);
    }
    return HttpResponse.json(view(c));
  }),
  http.get(`${API}/mvp3/qualifiers`, ({ request }) => {
    const u = auth(request);
    if (!u) return unauth();
    if (!['caio', 'compliance', 'hr', 'auditor'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Operazione non consentita'));
    return HttpResponse.json(u.tenantId === '10000000-0000-4000-8000-000000000001' ? [{ id: 'q1', userId: DPO, userName: 'Laura Conti', qualifier: 'is_dpo', label: mt('Responsabile della protezione dei dati (DPO)'), status: 'active', proposedBy: '20000000-0000-4000-8000-000000000001', confirmedBy: '20000000-0000-4000-8000-000000000010', taskId: null, grantedAt: '2026-11-30T09:00:00.000Z', confirmedAt: '2026-11-30T10:00:00.000Z' }] : []);
  }),
  http.get(`${API}/people/overview`, ({ request }) => {
    const u = auth(request);
    if (!u) return unauth();
    return peopleOn(u) ? HttpResponse.json(overview(u)) : inactive();
  }),
  http.get(`${API}/people/role-profiles`, ({ request }) => (auth(request) ? HttpResponse.json(store.roles) : unauth())),
  http.get(`${API}/people/person-roles`, ({ request }) => {
    const u = auth(request);
    if (!u) return unauth();
    if (!peopleOn(u)) return inactive();
    if (!['hr', 'system_owner', 'auditor'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Operazione non consentita'));
    const items = store.rows.filter((r) => r.tenantId === u.tenantId).map((r) => prView(r, u));
    return HttpResponse.json({ items, nextCursor: null, total: items.length, visibility: u.role === 'hr' ? 'individual' : 'pseudonymous' });
  }),
  http.post(`${API}/people/person-roles`, async ({ request }) => {
    const u = auth(request);
    if (!u) return unauth();
    if (!peopleOn(u)) return inactive();
    if (!['hr', 'caio', 'system_owner'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Operazione non consentita'));
    if (!cleared()) return fail(409, 'WORKER_DATA_COLLECTION_MISSING', mt('Raccolta di dati sui lavoratori non consentita: manca una scheda di rilevazione attiva'), { purpose: 'qualification_register', collectionId: SCH_ID, missing: missing(store.collection) });
    const b = (await body(request)) ?? {};
    if (!validRationale(b.rationale)) return fail(400, 'VALIDATION_ERROR', mt('Motivazione troppo corta'), { field: 'rationale' });
    const role = store.roles.find((r) => r.id === b.roleProfileId);
    if (!role) return fail(400, 'VALIDATION_ERROR', mt('Ruolo non valido'), { field: 'roleProfileId' });
    const r: PR = {
      id: newId(), tenantId: u.tenantId, personId: newId(), pseudonym: `P-${Math.random().toString(36).slice(2, 8).toUpperCase()}`, displayName: b.newPerson?.displayName ?? mt('Persona'), userId: null,
      roleProfileId: role.id, systemId: b.systemId ?? null, basis: b.basis, state: 'identified', membership: 'pending_confirmation', qualification: null, assessments: [], grantTaskId: null,
    };
    store.rows.push(r);
    return HttpResponse.json({ ...prView(r, u), workflowId: null, workflowPending: 'qualification' }, { status: 201 });
  }),
  http.post(`${API}/people/person-roles/:id/assessments`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauth();
    const r = store.rows.find((x) => x.id === params.id && x.tenantId === u.tenantId);
    if (!r) return notFound();
    const b = (await body(request)) ?? {};
    if (r.closed) return fail(409, 'PERSON_CLOSED', mt('La persona è chiusa: inseriscila di nuovo con l’identità corretta'));
    const idt = identityOf(r);
    if (idt === 'unresolved' || idt === 'pending_link')
      return fail(409, 'IDENTITY_NOT_RESOLVED', idt === 'unresolved' ? mt('Prima di registrare la verifica HR deve chiarire chi è la persona: collegarla al suo utente o dichiarare che non è un utente della piattaforma.') : mt('Il collegamento della persona è in attesa della conferma dell’utente: la verifica si registra dopo.'), { identity: idt, who: idt === 'unresolved' ? 'hr' : 'linked_user', next: idt === 'unresolved' ? 'link_or_declare' : 'confirm_link' });
    if (b.method === 'self_assessment') return fail(400, 'SELF_ASSESSMENT_NOT_ADMITTED', mt('L’autovalutazione non è ammessa'));
    if (b.assessorUserId === r.userId || u.id === r.userId) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi viene verificato non può registrare la propria verifica. Chiedi a un’altra persona.'));
    const role = store.roles.find((x) => x.id === r.roleProfileId);
    const allowed = role?.allowedMethods.includes(b.method);
    if (!allowed && b.passed) return fail(409, 'METHOD_NOT_ALLOWED_FOR_ROLE', mt('Questo metodo non è ammesso per il ruolo'), { allowedMethods: role?.allowedMethods });
    // mvp3-0.2.0: se chi registra non è chi ha condotto la verifica, quella persona la conferma prima
    // mvp3-0.4.0: persona dichiarata non utente e chi conduce registra da sé → conferma di un testimone
    const witness = u.id === b.assessorUserId && identityOf(r) === 'declared';
    const confirmed = u.id === b.assessorUserId && !witness;
    // mvp3-0.3.0: una conferma ancora aperta decade con la verifica nuova
    if (r.confirmationTaskId) {
      const old = db.tasks.get(r.confirmationTaskId);
      if (old && old.detail.status === 'open') { old.detail.status = 'cancelled'; old.detail.outcome = 'superseded'; }
      r.confirmationTaskId = null;
    }
    r.assessments.push({ ...b, id: newId(), recordedBy: u.id, confirmed });
    let grantTaskId: string | null = null;
    let confirmationTaskId: string | null = null;
    if (b.passed && allowed && !confirmed) {
      confirmationTaskId = newId();
      const assessor = witness ? USERS.find((x) => x.tenantId === u.tenantId && ['hr', 'caio'].includes(x.role) && x.id !== u.id) : userById(b.assessorUserId);
      db.tasks.set(confirmationTaskId, {
        tenantId: u.tenantId, waitingFor: new Set([u.id]), doneFor: new Set(), assessedBy: null,
        detail: {
          id: confirmationTaskId, kind: 'decision', category: witness ? 'assessment_witness_confirmation' : 'assessment_confirmation', module: 'people', title: mt('Hai condotto tu la verifica di {code} ({role}) del {date}?', { code: r.pseudonym, role: role?.name, date: b.assessedOn }), summaryTitle: null,
          context: mt('Persone e competenze'), note: null, dueDate: null, status: 'open', outcome: null, systemId: r.systemId, systemName: null, systemShortName: null, workflowId: null, workflowType: null,
          currentStep: null, totalSteps: null, stepLabel: null, unmetConditions: 0, assigneeId: assessor?.id ?? null, assigneeName: assessor?.name ?? null, requestedByName: u.name, createdAt: new Date().toISOString(),
          completedAt: null, consequenceIfIgnored: null, facts: [], evidenceId: null, controlId: null, workflow: null, conditions: [], allowedActions: ['approve', 'reject'],
          actionLabels: witness ? { approve: mt('Confermo la verifica'), reject: mt('Non la confermo') } : { approve: mt('Sì, l’ho condotta io'), reject: mt('No, non l’ho condotta') }, personRoleId: r.id,
          ...(witness ? { facts: [{ label: mt('Condotta e registrata da'), value: u.name }] } : {}),
        },
      });
      r.confirmationTaskId = confirmationTaskId;
      r.state = 'in_assessment';
    }
    if (b.passed && allowed && confirmed) {
      if (r.grantTaskId) {
        const old = db.tasks.get(r.grantTaskId);
        if (old) old.detail.status = 'cancelled';
      }
      const assignee = USERS.find((x) => x.tenantId === u.tenantId && x.role === 'hr' && x.id !== u.id && x.id !== b.assessorUserId) ?? USERS.find((x) => x.tenantId === u.tenantId && x.role === 'caio')!;
      grantTaskId = newId();
      db.tasks.set(grantTaskId, {
        tenantId: u.tenantId, waitingFor: new Set([u.id]), doneFor: new Set(), assessedBy: u.id,
        detail: {
          id: grantTaskId, kind: 'decision', category: 'qualification_grant', module: 'people', title: mt('Concedere la qualificazione di {code} come {role}', { code: r.pseudonym, role: role?.name }), summaryTitle: null,
          context: mt('Persone e competenze'), note: null, dueDate: null, status: 'open', outcome: null, systemId: r.systemId, systemName: null, systemShortName: null, workflowId: null, workflowType: null,
          currentStep: null, totalSteps: null, stepLabel: null, unmetConditions: 0, assigneeId: assignee.id, assigneeName: assignee.name, requestedByName: u.name, createdAt: new Date().toISOString(),
          completedAt: null, consequenceIfIgnored: mt('Finché non decidi, il ruolo resta scoperto.'), facts: grantFacts(r), evidenceId: null, controlId: null, workflow: null, actionLabels: { approve: mt('Concedi la qualificazione'), request_integration: mt('Serve una nuova verifica') },
          conditions: grantConds(r).map((c) => ({ ...c, waivable: false, evidenceId: null })), allowedActions: ['approve', 'request_integration'],
        },
      });
      r.grantTaskId = grantTaskId;
      r.state = 'in_assessment';
    }
    return HttpResponse.json({ id: newId(), personRoleId: r.id, passed: !!b.passed, methodAllowed: !!allowed, confirmation: confirmed ? 'not_required' : 'pending', confirmationKind: confirmed ? null : witness ? 'witness' : 'assessor', confirmationTaskId, grantTaskId }, { status: 201 });
  }),
  http.get(`${API}/people/person-roles/:id/grant-conditions`, ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauth();
    const r = store.rows.find((x) => x.id === params.id && x.tenantId === u.tenantId);
    if (!r) return notFound();
    const last = r.assessments[r.assessments.length - 1];
    if (!last) return HttpResponse.json({ taskId: null, confirmationTaskId: null, assessmentId: null, conditions: [] });
    return HttpResponse.json({ taskId: r.grantTaskId, confirmationTaskId: r.confirmationTaskId ?? null, assessmentId: last.id ?? null, conditions: grantConds(r), validUntil: null, policyVersion: 0 });
  }),
  http.post(`${API}/people/persons/:id/link-user`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauth();
    if (u.role !== 'hr') return fail(403, 'FORBIDDEN', mt('Lo fa HR'));
    const rows = store.rows.filter((x) => x.personId === params.id && x.tenantId === u.tenantId);
    if (!rows.length) return notFound();
    const b: Json = (await request.json().catch(() => null)) ?? {};
    if (typeof b.rationale !== 'string' || b.rationale.trim().length < 10) return fail(400, 'VALIDATION_ERROR', mt('Motivazione obbligatoria (almeno 10 caratteri)'), { field: 'rationale' });
    if (rows[0].closed) return fail(409, 'PERSON_CLOSED', mt('La persona è chiusa: inseriscila di nuovo con l’identità corretta'));
    if (rows[0].userId) return fail(409, 'PERSON_ALREADY_LINKED', mt('La persona è già collegata a un utente'));
    if (rows[0].pendingLink) return fail(409, 'LINK_PENDING', mt('C’è già una proposta di collegamento aperta per questa persona'));
    const sim = similarUsers(rows[0]);
    if (b.userId === null) {
      if (rows[0].identityCleared) return fail(409, 'IDENTITY_ALREADY_CLEARED', mt('È già stato dichiarato che la persona non è un utente della piattaforma'));
      if (sim.some((x) => x.id === u.id)) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Una coincidenza che riguarda te la chiarisce un’altra persona'));
      if (rows.some((r) => r.assessments.some((a) => a.assessorUserId === u.id))) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha condotto una verifica di questa persona non ne attesta l’identità: lo fa un’altra persona di HR'));
      for (const r of rows) r.identityCleared = true;
    } else {
      if (rows[0].identityCleared) return fail(409, 'IDENTITY_ALREADY_CLEARED', mt('È già stato dichiarato che la persona non è un utente della piattaforma'));
      const target = USERS.find((x) => x.id === b.userId && x.tenantId === u.tenantId);
      if (!target) return fail(400, 'VALIDATION_ERROR', mt('Utente non valido'), { field: 'userId' });
      // mvp3-0.3.2: nome diverso → 409, poi proposta che l'utente conferma
      if (!sim.some((x) => x.id === target.id)) {
        if (!b.confirmMismatch) return fail(409, 'LINK_NAME_MISMATCH', mt('Il nome dell’utente non corrisponde a quello della persona'), { userName: target.name });
        for (const r of rows) r.pendingLink = target.id;
        return HttpResponse.json({ personId: params.id, identity: 'pending_link', mode: 'proposal', proposalId: newId(), userTaskId: newId(), secondTaskId: null }, { status: 202 });
      }
      if (store.rows.some((x) => x.userId === b.userId)) return fail(409, 'PERSON_EXISTS', mt('Questo utente è già collegato a un’altra persona'));
      for (const r of rows) r.userId = b.userId;
    }
    return HttpResponse.json({ personId: params.id, identity: b.userId !== null ? 'linked' : 'declared', ...(b.userId !== null ? { mode: 'immediate', noticeTaskId: newId() } : {}) });
  }),
  http.post(`${API}/people/persons/:id/close`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauth();
    if (u.role !== 'hr') return fail(403, 'FORBIDDEN', mt('Lo fa HR'));
    const rows = store.rows.filter((x) => x.personId === params.id && x.tenantId === u.tenantId);
    if (!rows.length) return notFound();
    if (rows[0].closed) return fail(409, 'PERSON_CLOSED', mt('La persona è già chiusa'));
    if (rows.some((r) => r.qualification?.status === 'valid')) return HttpResponse.json({ personId: params.id, closed: false, taskId: newId() }, { status: 202 });
    for (const r of rows) { r.closed = true; r.state = 'ended'; r.closedBy = u.name; }
    return HttpResponse.json({ personId: params.id, closed: true });
  }),
  http.get(`${API}/people/persons/closed`, ({ request }) => {
    const u = auth(request);
    if (!u) return unauth();
    if (!['hr', 'auditor'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Le persone chiuse sono visibili solo a HR (e all’auditor in forma pseudonima)'));
    const seen = new Set<string>();
    const items = store.rows.filter((r) => r.tenantId === u.tenantId && r.closed && !seen.has(r.personId) && seen.add(r.personId)).map((r) => ({
      personId: r.personId, pseudonym: r.pseudonym, ...(u.role === 'hr' ? { displayName: r.displayName } : {}),
      closedReason: 'identity_error', closedReasonText: mt('Chiusa da HR: identità sbagliata'), closedOn: '2026-12-02', closedBy: r.closedBy ?? null,
      roles: store.rows.filter((x) => x.personId === r.personId).map((x) => ({ roleName: store.roles.find((y) => y.id === x.roleProfileId)?.name ?? mt('Ruolo'), systemId: x.systemId, endedOn: '2026-12-02' })),
      next: mt('Se la persona c’è davvero, inseriscine una nuova con l’identità corretta: una persona chiusa non si riapre.'),
    }));
    return HttpResponse.json({ items });
  }),
  http.get(`${API}/me/qualifications`, ({ request }) => {
    const u = auth(request);
    if (!u) return unauth();
    return HttpResponse.json({ person: null, items: [], notice: null, statement: mt('Questi dati servono solo a dimostrare che chi lavora con i sistemi AI è preparato. Non sono usati per valutare il tuo lavoro.'), visibility: 'individual' });
  }),
  http.get(`${API}/imports/kinds`, ({ request }) => {
    const u = auth(request);
    if (!u) return unauth();
    if (u.role !== 'hr') return HttpResponse.json([]);
    return HttpResponse.json([
      { kind: 'person_role', label: mt('Ruoli delle persone rispetto ai sistemi AI'), module: 'people', purpose: 'qualification_register', mappingVersion: 'person_role-1', note: null, columns: [{ key: 'nome', label: mt('Nome'), aliases: ['display_name'], required: false }, { key: 'ruolo', label: mt('Ruolo'), aliases: ['role'], required: true }, { key: 'base', label: mt('Base'), aliases: ['basis'], required: true }] },
    ]);
  }),
];
