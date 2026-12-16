/**
 * Dati simulati del presidio «Incidenti» e del registro unico delle azioni (contratto 0.7.0, sezione AC).
 * Riproduce le regole di docs/contratto-api.md (AC.1–AC.13) e di docs/analisi/09-mvp2/01-incidenti-e-azioni.md:
 * gravità calcolata, termini dalla politica predefinita, segregazione dei compiti (403 SEGREGATION_OF_DUTIES),
 * comunicazioni dovute con le esclusioni motivate, analisi delle cause in due testi, attività operative chiuse
 * con /complete e decisioni con /decision, azioni verificate da un'altra persona dopo il periodo di osservazione,
 * promemoria ed escalation scritti nella cronologia alla lettura (come l'orologio delle scadenze, AC.9).
 * Scenario (AC.13): INC-2026-001 «Supporto Clienti» fermo all'analisi delle cause; INC-2026-002 «Selezione CV»
 * da classificare con il conto alla rovescia; INC-2026-000 chiuso. Differenza voluta: Beta ha il presidio spento
 * come nella fotografia del seed MVP 1 (i test esistenti lo richiedono).
 */
import { http, HttpResponse } from 'msw';
import { activeModules, db, shortOfName, isActiveUser, newId, onReset, SYS, TASK, U, userById, USERS, type MockTask } from './data';
import { requestUser } from './auth';
import { mt, mtp } from './i18n';
import { computeSeverity, CONTAINMENT_LEVELS, DEFAULT_POLICY, levelRank, SEVERITY_LABEL, type Severity } from '../lib/severity';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type User = NonNullable<ReturnType<typeof userById>>;

const API = '*/api/v1';
const ALFA = '10000000-0000-4000-8000-000000000001';
const BETA = '10000000-0000-4000-8000-000000000002';

/* ---------- Tipi interni ---------- */

interface Ev { id: string; occurredAt: string; actorName: string | null; action: string; summary: string; rationale: string | null; key?: string }
interface Cont { id: string; level: string; description: string; proportionalityRationale: string; appliedAt: string; decidedBy: string; urgent: boolean; ratifiedBy: string | null; ratifiedAt: string | null; confirmedBy: string | null; confirmedAt: string | null; liftedAt: string | null; liftMode: string | null; liftRationale: string | null; confirmTaskId: string | null; ratifyTaskId: string | null }
interface Obl { id: string; regime: string; requirementCode: string | null; applicability: string; assessment: string; status: string; explanation: string; clockStartAt: string; deadlineAt: string | null; deadlineKind: string | null; recipientSuggestion: string | null; recipient: string | null; ownerId: string | null; submittedAt: string | null; channel: string | null; reference: string | null; factsEstablished: string | null; factsProbable: string | null; unknowns: string | null; notRequiredRationale: string | null; approvedBy: string | null; pending: { taskId: string; proposedBy: string; rationale: string } | null }
interface RcaRec { status: string; version: number; causeText: string; rootCauses: { id: string; text: string; canAct: boolean }[]; detectionText: string; detectionGaps: { id: string; text: string }[]; lateContainmentCause: string | null; vendorInvolved: boolean; vendorNote: string | null; authorId: string; submittedAt: string | null; validatedAt: string | null; validatedBy: string | null; returnReason: string | null; returnRationale: string | null; versions: { version: number; submittedAt: string | null; status: string }[] }
export interface Inc {
  id: string; tenantId: string; code: string; systemId: string; title: string; whatHappened: string;
  family: string | null; detectedBy: string; reporterId: string;
  firstEffectAt: string | null; firstEffectEstimated: boolean; detectedAt: string; becameAwareAt: string; reportedAt: string; urgencyHint: string;
  triageAssigneeId: string | null; classifierId: string | null; incidentManagerId: string | null;
  harmLevel: number | null; extent: number | null; reversibility: number | null;
  severity: Severity | null; severityAtTriage: Severity | null; severityExplanation: string | null;
  sic: string | null; pdb: string | null; bhr: string | null; art26_5Relevant: boolean; art26_5InForceFrom: string | null; art26_5Risk: string | null; vendorInvolved: boolean;
  status: string; triagedAt: string | null; containedAt: string | null; closedAt: string | null;
  triageDueAt: string | null; containmentDueAt: string | null; closureDueAt: string | null;
  escalationLevel: number; containments: Cont[]; obligations: Obl[]; rca: RcaRec | null; events: Ev[];
  tasks: { triage?: string; containment?: string; obligations?: string; rcaWrite?: string; rcaValidate?: string; actions?: string; closure?: string; notIncident?: string };
  validatorId: string | null; closerId: string | null;
  closureOverdue?: { reason: string; expectedDate: string; at: string } | null;
  /** revisioni della gravità (AC.2): alzarla vale subito, abbassarla aspetta chi decide */
  sevRevisions?: SevRev[];
  /** 0.9.8: riapertura motivata del tetto delle proposte (il conteggio riparte da qui) */
  reopenedAt?: string | null;
}
interface SevRev { id: string; from: Severity; to: Severity; dims: { harmLevel: number; extent: number; reversibility: number; sic: string | null; pdb: string | null }; rationale: string; requestedBy: string; status: 'applied' | 'pending_authorisation' | 'rejected' | 'lapsed' | 'superseded'; taskId: string | null; createdAt: string }

/**
 * Avvisi in app che non nascono da un'attività aperta (0.9.7): decadenze accorpate con il contatore, insistenza al
 * vertice, sessione del Wizard chiusa da un'altra persona. Li legge `GET /notifications` insieme a quelli delle attività.
 */
export const extraNotices: { id: string; tenantId: string; userId: string; event: string; title: string; body: string | null; urgent: boolean; link: { kind: string; id: string } | null; createdAt: string; key?: string; count?: number }[] = [];
onReset.push(() => {
  extraNotices.length = 0;
});
export function pushNotice(n: { tenantId: string; userIds: string[]; event: string; title: string; body?: string | null; urgent?: boolean; link?: { kind: string; id: string } | null; key?: string }) {
  for (const userId of n.userIds) {
    // 0.9.7 (T-207 b): un solo avviso per oggetto e categoria; le decadenze successive aggiornano il contatore nel titolo
    const same = n.key ? extraNotices.find((x) => x.key === n.key && x.userId === userId) : undefined;
    if (same) {
      same.count = (same.count ?? 1) + 1;
      same.title = `${n.title} (${same.count} volte)`;
      same.createdAt = new Date().toISOString();
      // 0.9.8: quando il contatore sale l'avviso torna «non letto» (e urgente, se lo è il nuovo)
      readNotifications.delete(same.id);
      same.urgent = same.urgent || !!n.urgent;
      continue;
    }
    extraNotices.push({ id: `x-${newId()}`, tenantId: n.tenantId, userId, event: n.event, title: n.title, body: n.body ?? null, urgent: !!n.urgent, link: n.link ?? null, createdAt: new Date().toISOString(), key: n.key, count: 1 });
  }
}
interface Act {
  id: string; tenantId: string; code: string; originType: string; originId: string | null; systemId: string | null;
  title: string; description: string | null; kind: string; addresses: string | null; addressesRef: string | null; isLegalBreach: boolean;
  ownerId: string; dueDate: string; originalDueDate: string; closureCriterion: string; expectedEvidence: string; verifierId: string | null;
  proofs: { documentId: string; filename: string; sha256: string; mimeType: string; sizeBytes: number; uploadedBy: string; uploadedAt: string; note: string | null }[];
  declaredDoneAt: string | null; declaredDoneBy: string | null; doneNote: string | null; observationDays: number;
  verifiedAt: string | null; verifiedBy: string | null; verificationOutcome: string | null; verificationRationale: string | null; postponements: number;
  postponementsHistory: { fromDate: string; toDate: string; rationale: string; requestedBy: string; approvedBy: string | null; approvedAt: string | null; status: string; taskId: string }[];
  riskAcceptedBy: string | null; riskAcceptedUntil: string | null;
  recurrenceOfId: string | null; status: string; createdBy: string; createdAt: string; history: Ev[]; taskId: string | null;
  /** audit-0.7.0 (T-199): natura del dovere, scritta alla creazione e mai più cambiata (mai dal titolo) */
  dutyKind?: DutyKind;
}
export type DutyKind = 'operational' | 'audit_finding' | 'early_verification';

export const incDb: { incidents: Map<string, Inc>; actions: Map<string, Act>; seqInc: Record<string, number>; seqAct: Record<string, number> } = {
  incidents: new Map(), actions: new Map(), seqInc: {}, seqAct: {},
};

/** Identificativi fissi della demo (servono ai test). */
export const INC = {
  supporto: '70000000-0000-4000-8000-000000000001',
  selezioneCv: '70000000-0000-4000-8000-000000000002',
  analisi: '70000000-0000-4000-8000-000000000000',
  beta: '70000000-0000-4000-8000-000000000101',
};
export const INC_TASK = {
  rcaWrite: '41000000-0000-4000-8000-000000000001',
  triageCv: '41000000-0000-4000-8000-000000000002',
  /** decisione «Validare l'analisi delle cause» del seed (AC.12: ora decisione) */
  rcaValidate: TASK.rca,
};

/* ---------- Utilità ---------- */

const nowIso = () => new Date().toISOString();
const plusH = (iso: string, h: number) => new Date(new Date(iso).getTime() + h * 3_600_000).toISOString();
const plusD = (iso: string, d: number) => plusH(iso, d * 24);
const day = (iso: string) => iso.slice(0, 10);
const minutesBetween = (a: string | null, b: string | null) => (a && b ? Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60_000) : null);
function fail(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
  return HttpResponse.json({ error: { code, message, details } }, { status });
}
const auth = (r: Request) => requestUser(r);
const unauthorized = () => fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
const notFound = () => fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
const inactive = () => fail(409, 'MODULE_INACTIVE', mt('Il presidio Incidenti non è attivo'), { module: 'incidents' });
const validRationale = (r: unknown) => typeof r === 'string' && r.trim().length >= 10 && r.trim().length <= 5000;
const extraKeys = (b: Record<string, unknown>, allowed: string[]) => Object.keys(b).filter((k) => !allowed.includes(k));
const badField = (field: string, message: string) => fail(400, 'VALIDATION_ERROR', message, { field });
async function body(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await request.json();
    return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
  } catch {
    return null;
  }
}
/** 0.10.0: come `INCIDENT_NEXT` del server. */
const INCIDENT_NEXT: Record<string, string> = {
  reported: mt('Dalla gravità dipendono i tempi e chi va avvisato.'),
  triage: mt('Dalla gravità dipendono i tempi e chi va avvisato.'),
  containing: mt('Confermato il contenimento, si decidono le comunicazioni e si cercano le cause.'),
  contained: mt('Decise le comunicazioni, si cercano le cause.'),
  analysis: mt('Dalle cause nascono le azioni correttive.'),
  reopened: mt('Rivista l’analisi, dalle cause nascono le azioni correttive.'),
  actions: mt('Quando le azioni sono verificate, l’incidente si può chiudere.'),
  closure_check: mt('Fatto il controllo, l’incidente si chiude e resta nel registro.'),
};
const name = (id: string | null | undefined) => (id ? userById(id)?.name ?? null : null);

/** 0.10.0: `severity.pendingRevision` come il server (motivo solo a chi vede l'incidente per intero). */
function pendingRevisionView(inc: { sevRevisions?: SevRev[] }, full: boolean) {
  const r = [...(inc.sevRevisions ?? [])].reverse().find((x) => x.status === 'pending_authorisation');
  if (!r) return null;
  const t = r.taskId ? (db.tasks.get(r.taskId)?.detail as { assigneeId?: string | null; dueDate?: string | null } | undefined) : undefined;
  return {
    revisionId: r.id, from: r.from, fromLabel: SEVERITY_LABEL[r.from], to: r.to, toLabel: SEVERITY_LABEL[r.to],
    requestedById: r.requestedBy, requestedByName: name(r.requestedBy), submittedAt: r.createdAt, rationale: full ? r.rationale : null,
    taskId: r.taskId, deciderName: name(t?.assigneeId), dueAt: t?.dueDate ?? null,
    meanwhile: mt('Nel frattempo vale la gravità più alta, con i suoi termini.'),
  };
}
const ROLE_IT: Record<string, string> = { caio: 'CAIO', system_owner: mt('responsabile di sistema'), compliance: 'Compliance', security: 'Security', procurement: 'Procurement', auditor: 'Auditor', hr: 'HR', board: 'Board' };
const roleOf = (id: string | null) => (id ? userById(id)?.role ?? null : null);
const tenantUsers = (tid: string) => USERS.filter((x) => x.tenantId === tid);
const caioOf = (tid: string) => tenantUsers(tid).find((x) => x.role === 'caio')?.id ?? null;
const systemOf = (inc: { systemId: string | null }) => (inc.systemId ? db.systems.get(inc.systemId) : undefined);
const ownerOf = (inc: { systemId: string | null }) => systemOf(inc)?.listItem.ownerId ?? null;
const isOn = (u: User) => activeModules(u.tenantId).includes('incidents');
const isOnTenant = (tid: string) => activeModules(tid).includes('incidents');
const fmtDay = (iso: string | null) => (iso ? new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long' }).format(new Date(iso)) : '');
const fmtTime = (iso: string | null) => (iso ? new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '');
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
/** Come il server (giro 26, incidents/view.ts `triageDeadline` e util/clock.ts `itDuration`), alla lettera. */
const ROME_HM = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' });
const ROME_DM = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long' });
function itDuration(ms: number): string {
  const min = Math.round(Math.abs(ms) / 60_000);
  if (min < 60) return mt('{n} min', { n: min });
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? mt('{h} h {m} min', { h, m: min % 60 }) : mt('{h} h', { h });
  return mt('{n} giorni', { n: Math.round(h / 24) });
}
function triageDeadline(due: string | null): string {
  if (!due) return mt('Termine: appena possibile.');
  const d = new Date(due);
  const ref = new Date();
  const left = d.getTime() - ref.getTime();
  if (left <= 0) return mt('Termine scaduto il {date} alle {time} (da {left}).', { date: ROME_DM.format(d), time: ROME_HM.format(d), left: itDuration(-left) });
  return ROME_DM.format(d) === ROME_DM.format(ref)
    ? mt('Termine: oggi alle {time} (mancano {left}).', { time: ROME_HM.format(d), left: itDuration(left) })
    : mt('Termine: il {date} alle {time} (mancano {left}).', { date: ROME_DM.format(d), time: ROME_HM.format(d), left: itDuration(left) });
}
const levelText = (l: string) => CONTAINMENT_LEVELS.find((x) => x.level === l)?.label ?? (l === 'none' ? mt('Nessuna misura') : l);

/* ---------- Vocabolario (AC.1) ---------- */

export const STATUS_LABEL: Record<string, string> = {
  triage: mt('Da classificare'), containing: mt('In contenimento'), contained: mt('Contenuto · comunicazioni da verificare'), analysis: mt('Contenuto · cause in analisi'),
  actions: mt('Azioni correttive in corso'), closure_check: mt('Verifica di chiusura'), closed: mt('Chiuso'), not_an_incident: mt('Non è un incidente'),
};
const FAMILY_LABEL: Record<string, string> = { attack: mt('Attacco o abuso'), degradation: mt('Peggioramento del sistema o dei dati'), harmful_outcome: mt('Esito dannoso per le persone') };
const DETECTED_LABEL: Record<string, string> = { control: mt('Una verifica interna'), monitoring: mt('Controlli o monitoraggio'), user_report: mt('Lo ha notato chi usa il sistema'), complaint: mt('Reclamo'), vendor: mt('Il fornitore'), audit: 'Audit', offensive_test: mt('Prova offensiva'), other: mt('Altro') };
const REGIME_LABEL: Record<string, string> = {
  aia_art73: mt('AI Act art. 73 – autorità di vigilanza (fornitore)'), aia_art26_5: mt('AI Act art. 26(5) – fornitore e autorità (utilizzatore)'),
  gdpr_art33: mt('GDPR art. 33 – Garante privacy'), gdpr_art34: mt('GDPR art. 34 – persone interessate'),
};
const OBL_STATUS_LABEL: Record<string, string> = { to_assess: mt('Da valutare'), due: mt('Da inviare'), submitted: mt('Inviata'), not_required: mt('Non dovuta'), excluded_by_profile: mt('Esclusa dal profilo dell’impiego'), not_in_force: mt('Non ancora in vigore') };
const ACTION_STATUS_LABEL: Record<string, string> = { open: mt('Da fare'), declared_done: mt('Dichiarata eseguita'), closed: mt('Chiusa con verifica'), under_review: mt('In riesame'), risk_accepted: mt('Rischio accettato'), withdrawn: mt('Ritirata'), awaiting_decision: mt('Da decidere'), not_pertinent: mt('Non pertinente') };

/**
 * Estensioni del registro unico usate da altri presidi (bozza audit-0.1.0, Verifiche indipendenti): i rilievi sono
 * righe del registro con origine `audit_finding`; il presidio aggiunge campi al dettaglio e il prossimo passo dei
 * rilievi ancora da decidere. Se nessuno le registra, il registro si comporta come prima.
 */
export const actionHooks: {
  detail: ((a: Act) => Record<string, unknown>)[];
  nextStep: ((a: Act, u: User) => { heading: string; sentence: string; primaryAction: { kind: string; label: string; taskId: string | null } | null } | null)[];
  /** audit-0.3.0: il presidio d'origine di un rilievo è acceso? (senza registrazione: sì) */
  auditOn?: (tenantId: string) => boolean;
  /** audit-0.3.0 (T-186): verifica «ricorrente» su un rilievo; segna il rilievo e restituisce i giorni del termine del grado */
  findingRecurrent?: (a: Act) => number | null;
  /** audit-0.4.0: dopo la ricorrenza registrata (alla terza il rilievo sale al CAIO o al vertice) */
  afterRecurrent?: (a: Act, rationale: string, actorId: string) => void;
} ={ detail: [], nextStep: [] };
const auditOriginOn = (a: Act) => a.originType !== 'audit_finding' || !actionHooks.auditOn || actionHooks.auditOn(a.tenantId);
const KIND_LABEL: Record<string, string> = { corrective: mt('Correttiva'), preventive: mt('Preventiva'), detective: mt('Di rilevazione'), improvement: mt('Di miglioramento') };
const OUTCOME_LABEL: Record<string, string> = { effective: mt('Ha funzionato'), not_done: mt('Non è finita'), cause_not_found: mt('Non ha funzionato: la causa non era quella'), recurrent: mt('Il problema si è ripresentato') };
const REASONS = [
  { code: 'generic_cause', label: mt('Causa troppo generica') }, { code: 'missing_detection_analysis', label: mt('Manca perché non ce ne siamo accorti') },
  { code: 'cause_not_actionable', label: mt('Causa su cui non possiamo agire') }, { code: 'insufficient_evidence', label: mt('Mancano prove') }, { code: 'other', label: mt('Altro') },
];
const REVIEW_OUTCOMES = [{ code: 'reformulate', label: mt('Riformularla') }, { code: 'resource', label: mt('Darle risorse e una nuova scadenza') }, { code: 'withdraw', label: mt('Ritirarla') }];
const STEPS = [
  ['report', mt('Segnalazione')], ['triage', mt('Classificazione')], ['containment', mt('Contenimento')], ['obligations', mt('Comunicazioni dovute')],
  ['rca', mt('Analisi delle cause')], ['actions', mt('Azioni correttive')], ['closure', mt('Verifica di chiusura')],
] as const;
const STATUS_STEP: Record<string, number> = { triage: 2, containing: 3, contained: 4, analysis: 5, actions: 6, closure_check: 7, closed: 8, not_an_incident: 8 };
const RETURN_TEXT: Record<string, string> = Object.fromEntries(REASONS.map((r) => [r.code, lower(r.label)]));

function addEvent(target: Inc | Act, actorId: string | null, action: string, summary: string, rationale: string | null = null, key?: string) {
  const list = 'events' in target ? target.events : target.history;
  if (key && list.some((e) => e.key === key)) return;
  list.push({ id: newId(), occurredAt: nowIso(), actorName: name(actorId), action, summary, rationale, key });
}

/* ---------- Attività in «Le mie attività» ---------- */

interface TaskOpts { id?: string; kind?: string; category: string; title: string; summaryTitle?: string; assigneeId: string | null; dueAt?: string | null; dueDate?: string | null; actionId?: string | null; obligationId?: string | null; note?: string | null; allowedActions?: string[]; conditions?: Json[]; actionLabels?: Json; reasonCodes?: Json[]; outcomes?: Json[]; consequenceIfIgnored?: string | null; facts?: Json[]; systemId?: string | null; tenantId?: string; waitingFor?: string[]; assessedBy?: string | null; module?: string }

function stepsOf(inc: Inc) {
  const cur = STATUS_STEP[inc.status] ?? 2;
  return STEPS.map(([key, label], i) => ({ n: i + 1, key, label, state: i + 1 < cur ? 'done' : i + 1 === cur ? 'current' : 'todo' }));
}

function taskDetail(inc: Inc | null, id: string, o: TaskOpts): Json {
  const sys = inc ? systemOf(inc) : o.systemId ? db.systems.get(o.systemId) : undefined;
  const stepN = inc ? STATUS_STEP[inc.status] ?? null : null;
  return {
    id, kind: o.kind ?? 'action', category: o.category, module: o.module ?? 'incidents', title: o.title, summaryTitle: o.summaryTitle ?? null,
    // 0.10.1: il codice non sta nel contesto (né in un campo a parte: `refCode` non c'è più)
    context: inc ? mt('Incidente · {v}', { v: sys?.listItem.name ?? '' }) : sys ? mt('Azione · {name}', { name: sys.listItem.name }) : mt('Azione'),
    note: o.note ?? null, dueDate: o.dueDate ?? (o.dueAt ? day(o.dueAt) : null), dueAt: o.dueAt ?? null, status: 'open', outcome: null,
    systemId: sys?.listItem.id ?? null, systemName: sys?.listItem.name ?? null, systemShortName: shortOfName(sys?.listItem.name ?? null), workflowId: inc ? `wf-${inc.id}` : null, workflowType: inc ? 'incident' : null,
    currentStep: stepN && stepN <= 7 ? stepN : null, totalSteps: inc ? 7 : null, stepLabel: stepN && stepN <= 7 ? STEPS[stepN - 1][1] : null,
    unmetConditions: 0, assigneeId: o.assigneeId, assigneeName: name(o.assigneeId), requestedByName: null, createdAt: nowIso(), completedAt: null,
    consequenceIfIgnored: o.consequenceIfIgnored ?? null, facts: o.facts ?? [], evidenceId: null, controlId: null,
    workflow: inc ? { id: `wf-${inc.id}`, type: 'incident', name: mt('Incidente'), status: 'active', startedAt: inc.reportedAt, startedByName: name(inc.reporterId), currentStep: stepN, totalSteps: 7, steps: stepsOf(inc) } : null,
    conditions: o.conditions ?? [], allowedActions: o.allowedActions ?? [], actionLabels: o.actionLabels ?? null, reasonCodes: o.reasonCodes ?? [], outcomes: o.outcomes ?? [],
    escalationLevel: inc?.escalationLevel ?? 0, incidentId: inc?.id ?? null, actionId: o.actionId ?? null, obligationId: o.obligationId ?? null,
  };
}

function makeTask(inc: Inc | null, o: TaskOpts): string {
  const id = o.id ?? newId();
  db.tasks.set(id, { tenantId: inc?.tenantId ?? o.tenantId ?? ALFA, detail: taskDetail(inc, id, o), waitingFor: new Set(o.waitingFor ?? []), doneFor: new Set(), assessedBy: o.assessedBy ?? null });
  return id;
}

function closeTaskById(id: string | undefined | null, outcome = 'completed') {
  if (!id) return;
  const t = db.tasks.get(id);
  if (!t || t.detail.status !== 'open') return;
  t.detail.status = 'done';
  t.detail.outcome = outcome;
  t.detail.completedAt = nowIso();
  if (t.detail.assigneeId) t.doneFor.add(t.detail.assigneeId);
}
const openTask = (id: string | undefined | null) => (id && db.tasks.get(id)?.detail.status === 'open' ? id : null);

function syncTaskSteps(inc: Inc) {
  const stepN = STATUS_STEP[inc.status];
  for (const t of db.tasks.values()) {
    if (t.detail.incidentId !== inc.id || t.detail.status !== 'open') continue;
    t.detail.escalationLevel = inc.escalationLevel;
    if (!t.detail.workflow) continue;
    t.detail.currentStep = stepN <= 7 ? stepN : null;
    t.detail.stepLabel = stepN <= 7 ? STEPS[stepN - 1][1] : null;
    t.detail.workflow.currentStep = stepN;
    t.detail.workflow.steps = stepsOf(inc);
  }
}

/* ---------- Regole ---------- */

const sevOf = (inc: Inc): Severity => inc.severityAtTriage ?? inc.severity ?? 's3';
const minLevel = (inc: Inc) => (inc.art26_5Risk === 'yes' ? 'c4' : DEFAULT_POLICY.minLevel[sevOf(inc)]);
const activeMeasures = (inc: Inc) => inc.containments.filter((c) => !c.liftedAt);
const strongest = (inc: Inc) => [...activeMeasures(inc)].sort((a, b) => levelRank(b.level) - levelRank(a.level))[0] ?? null;
const hasMinMeasure = (inc: Inc) => minLevel(inc) === 'none' || activeMeasures(inc).some((c) => levelRank(c.level) >= levelRank(minLevel(inc)));
const needsSecond = (inc: Inc) => DEFAULT_POLICY.secondPerson[sevOf(inc)];
const confirmed = (inc: Inc) => !needsSecond(inc) || !!strongest(inc)?.confirmedBy;
const containedLate = (inc: Inc) => !!inc.containedAt && !!inc.containmentDueAt && inc.containedAt > inc.containmentDueAt;

function obligationResolved(o: Obl) {
  if (['submitted', 'not_required', 'excluded_by_profile', 'not_in_force'].includes(o.status)) return true;
  return o.status === 'due' && !!o.ownerId && (!o.deadlineAt || new Date(o.deadlineAt) > new Date());
}
const obligationsResolved = (inc: Inc) => inc.obligations.every(obligationResolved);
const obligationsClosed = (inc: Inc) => inc.obligations.every((o) => !['to_assess', 'due'].includes(o.status));
const incActions = (inc: Inc) => [...incDb.actions.values()].filter((a) => a.originType === 'incident' && a.originId === inc.id && a.status !== 'withdrawn');

function coverage(inc: Inc) {
  const acts = incActions(inc);
  const causes = (inc.rca?.rootCauses ?? []).filter((c) => c.canAct);
  const gaps = inc.rca?.detectionGaps ?? [];
  return {
    missCauses: causes.filter((c) => !acts.some((a) => a.addressesRef === c.id && a.kind === 'corrective')),
    missGaps: gaps.filter((g) => !acts.some((a) => a.addressesRef === g.id && (['preventive', 'detective'].includes(a.kind) || a.status === 'risk_accepted'))),
  };
}
const relevantActs = (inc: Inc) => incActions(inc).filter((a) => a.status !== 'risk_accepted');
const allDeclared = (inc: Inc) => relevantActs(inc).length > 0 && relevantActs(inc).every((a) => (a.status === 'declared_done' || a.status === 'closed') && a.proofs.length > 0);
const allVerified = (inc: Inc) => relevantActs(inc).length > 0 && relevantActs(inc).every((a) => a.status === 'closed' && a.verificationOutcome === 'effective');
const containmentResolved = (inc: Inc) => inc.containments.every((c) => c.level === 'none' || !!c.liftMode);

function pickValidator(inc: Inc): string | null {
  const ex = new Set([ownerOf(inc), inc.incidentManagerId, inc.rca?.authorId].filter(Boolean) as string[]);
  const pool = tenantUsers(inc.tenantId).filter((x) => ['caio', 'compliance'].includes(x.role) && !ex.has(x.id));
  return (pool.find((x) => x.role === 'caio') ?? pool[0])?.id ?? null;
}
function pickCloser(inc: Inc): string | null {
  const ex = new Set([ownerOf(inc), inc.incidentManagerId, ...incActions(inc).map((a) => a.ownerId)].filter(Boolean) as string[]);
  const pool = tenantUsers(inc.tenantId).filter((x) => !ex.has(x.id));
  return (pool.find((x) => x.role === 'auditor') ?? pool.find((x) => x.role === 'compliance') ?? pool.find((x) => x.role === 'caio'))?.id ?? null;
}
function pickConfirmer(inc: Inc, decidedBy: string): string | null {
  const pool = tenantUsers(inc.tenantId).filter((x) => x.id !== decidedBy && ['caio', 'security'].includes(x.role));
  return (pool.find((x) => x.role === 'caio') ?? pool[0])?.id ?? null;
}
function pickTriager(tid: string, systemOwner: string | null): string | null {
  const pool = tenantUsers(tid).filter((x) => x.id !== systemOwner && ['security', 'compliance', 'caio'].includes(x.role));
  return (pool.find((x) => x.role === 'security') ?? pool[0])?.id ?? null;
}
const verifierExcluded = (a: Act) => new Set(verifyParties(a).keys());

/** T-199: la natura del dovere dell'azione (campo, non titolo). */
export const dutyKindOf = (a: Pick<Act, 'dutyKind' | 'originType'>): DutyKind => a.dutyKind ?? (a.originType === 'audit_finding' ? 'audit_finding' : 'operational');

/**
 * T-201 (audit-0.8.0, punto unico «decideVerification»): parti in causa di un'azione, con il perché. Mai verificatori:
 * responsabile dell'azione, chi l'ha eseguita (dichiarata o provata), chi segue l'incidente, il responsabile dell'impiego.
 */
function verifyParties(a: Act): Map<string, string> {
  const m = new Map<string, string>();
  const add = (id: string | null | undefined, why: string) => {
    if (id && !m.has(id)) m.set(id, why);
  };
  add(a.ownerId, mt('è responsabile dell’azione'));
  add(a.declaredDoneBy, mt('ha dichiarato eseguita l’azione'));
  for (const p of a.proofs) add(p.uploadedBy, mt('ha caricato una prova dell’azione'));
  const inc = a.originId && a.originType === 'incident' ? incDb.incidents.get(a.originId) : undefined;
  add(inc?.incidentManagerId, mt('segue l’incidente da cui nasce l’azione'));
  add(a.systemId ? db.systems.get(a.systemId)?.listItem.ownerId : null, mt('è responsabile dell’impiego'));
  return m;
}
/** Chi può verificare per ruolo: verifica anticipata solo chi governa; rilievi un auditor; il resto CAIO, Compliance o Security. */
function verifyRoleOk(a: Act, role: string, noCaio: boolean): boolean {
  const k = dutyKindOf(a);
  if (k === 'early_verification') return role === 'caio' || (role === 'board' && noCaio);
  if (k === 'audit_finding') return role === 'auditor';
  return ['caio', 'compliance', 'security'].includes(role);
}
/** Chi verifica oggi: il nominato se ammesso, altrimenti chi governa (CAIO non parte; per i rilievi un auditor), il vertice per ultimo. */
function verificationDeciders(a: Act) {
  const parties = verifyParties(a);
  const people = USERS.filter((x) => x.tenantId === a.tenantId && isActiveUser(x.id) && !parties.has(x.id));
  const noCaio = !people.some((x) => x.role === 'caio');
  const admitted = people.filter((x) => verifyRoleOk(a, x.role, noCaio));
  const nominee = a.verifierId ? admitted.find((x) => x.id === a.verifierId) : undefined;
  if (nominee) return { admitted, deciders: [nominee] };
  if (dutyKindOf(a) === 'audit_finding') return { admitted, deciders: admitted.filter((x) => x.role === 'auditor') };
  const caio = people.filter((x) => x.role === 'caio');
  return { admitted, deciders: caio.length ? caio : people.filter((x) => x.role === 'board') };
}
const peopleOf = (xs: { id: string; name: string; role: string }[]) => xs.map((x) => ({ id: x.id, name: x.name, role: x.role }));
/** 403 della verifica (fare o nominare), con perché e chi può farlo oggi; null se ammesso. */
function verificationRefusal(a: Act, userId: string, mode: 'nominate' | 'perform'): Response | null {
  const x = userById(userId);
  const field = mode === 'nominate' ? { field: 'verifierId' } : {};
  const { admitted, deciders } = verificationDeciders(a);
  const who = peopleOf(mode === 'nominate' ? admitted : deciders);
  const why = verifyParties(a).get(userId);
  if (why) return fail(403, 'SEGREGATION_OF_DUTIES', mt('{v} {why}: è parte in causa e non verifica l’esito.', { v: x?.name ?? mt('Questa persona'), why }), { ...field, rule: 'SoD-VER-1', userId, actionId: a.id, partyReason: why, deciders: who });
  const noCaio = !USERS.some((y) => y.tenantId === a.tenantId && y.role === 'caio' && isActiveUser(y.id) && !verifyParties(a).has(y.id));
  if (dutyKindOf(a) === 'early_verification' && !verifyRoleOk(a, x?.role ?? '', noCaio))
    return fail(403, 'SEGREGATION_OF_DUTIES', mt('È una verifica anticipata: ne verifica l’esito solo chi governa, mai la parte verificata.'), { ...field, rule: 'SoD-VER-2', userId, actionId: a.id, deciders: who });
  if (mode === 'perform' && !deciders.some((d) => d.id === userId))
    return fail(403, 'SEGREGATION_OF_DUTIES', mt('Verifica la persona indicata.'), { rule: 'SoD-VER-3', userId, actionId: a.id, verifierId: a.verifierId, deciders: who });
  return null;
}
/** Nomina del verificatore: prima il ruolo (auditor su azione operativa → 400), poi le parti (403). */
function nominationRefusal(a: Act, verifierId: string): Response | null {
  const v = userById(verifierId);
  if (v?.role === 'auditor' && dutyKindOf(a) === 'operational') return fail(400, 'AUDITOR_NOT_ASSIGNABLE', mt('Un auditor verifica solo le azioni nate dai rilievi'), { field: 'verifierId', userId: v.id, rule: 'SoD-AUD-6', duty: 'verification' });
  return verificationRefusal(a, verifierId, 'nominate');
}

/** Comunicazioni dovute calcolate alla classificazione dal profilo dell'impiego (AC.4): sempre i quattro regimi. */
function buildObligations(inc: Inc): Obl[] {
  const li = systemOf(inc)?.listItem ?? {};
  const highRisk = li.aiActCategory === 'high_risk';
  const provider = (li.aiActRoles ?? []).includes('provider');
  const org = tenantUsers(inc.tenantId)[0]?.tenantName?.replace(/ S\.p\.A\.| S\.r\.l\./, '') ?? mt('L’organizzazione');
  const sysName = li.name ?? mt('Il sistema');
  const cls = name(inc.classifierId);
  const who = `${cls ? cls.replace(/^(\S)\S* /, '$1. ') : ''}, ${inc.triagedAt ? new Intl.DateTimeFormat('it-IT', { day: '2-digit', month: '2-digit' }).format(new Date(inc.triagedAt)) : ''} ${fmtTime(inc.triagedAt)}`;
  const base = { clockStartAt: inc.becameAwareAt, recipient: null, ownerId: null, submittedAt: null, channel: null, reference: null, factsEstablished: null, factsProbable: null, unknowns: null, notRequiredRationale: null, approvedBy: null, pending: null };
  const none = { deadlineAt: null, deadlineKind: null, recipientSuggestion: null };
  const sic = inc.sic === 'yes' || inc.sic === 'to_assess';
  const notReq = (explanation: string) => ({ applicability: 'applies', assessment: 'not_required', status: 'not_required', explanation, ...none });
  return [
    {
      ...base, id: newId(), regime: 'aia_art73', requirementCode: 'AIA-73',
      ...(highRisk && provider
        ? sic
          ? { applicability: 'applies', assessment: inc.sic === 'yes' ? 'required' : 'to_assess', status: inc.sic === 'yes' ? 'due' : 'to_assess', explanation: mt('AI Act art. 73: {org} è fornitore di questo sistema ad alto rischio e non è escluso un incidente grave.', { org }), deadlineAt: plusD(inc.becameAwareAt, 15), deadlineKind: 'legal', recipientSuggestion: mt('Autorità di vigilanza del mercato (da confermare)') }
          : notReq(mt('AI Act art. 73: il triage ha escluso un incidente grave — {who}.', { who }))
        : { applicability: 'excluded_by_profile', assessment: 'not_required', status: 'excluded_by_profile', explanation: highRisk ? mt('AI Act art. 73: {org} non è fornitore di questo sistema.', { org }) : mt('AI Act art. 73: {sysName} non è un sistema ad alto rischio.', { sysName }), ...none }),
    },
    {
      ...base, id: newId(), regime: 'aia_art26_5', requirementCode: 'AIA-26-5',
      ...(!highRisk
        ? { applicability: 'excluded_by_profile', assessment: 'not_required', status: 'excluded_by_profile', explanation: mt('AI Act art. 26(5): {sysName} non è un sistema ad alto rischio.', { sysName }), ...none }
        : !inc.art26_5Relevant
          ? { applicability: 'not_in_force', assessment: 'not_required', status: 'not_in_force', explanation: mt('AI Act art. 26(5): per i sistemi dell’Allegato III si applica dal {date} {v}.', { date: fmtDay(inc.art26_5InForceFrom), v: inc.art26_5InForceFrom?.slice(0, 4) ?? '' }), ...none }
          : sic || inc.art26_5Risk === 'yes'
            ? { applicability: 'applies', assessment: 'required', status: 'due', explanation: mt('AI Act art. 26(5): possibile incidente grave o rischio nell’uso conforme, vanno informati fornitore e autorità.'), deadlineAt: plusH(inc.becameAwareAt, 24), deadlineKind: 'internal', recipientSuggestion: mt('Fornitore del sistema e autorità di vigilanza') }
            : notReq(mt('AI Act art. 26(5): il triage non indica né un incidente grave né un rischio nell’uso conforme — {who}.', { who }))),
    },
    {
      ...base, id: newId(), regime: 'gdpr_art33', requirementCode: 'GDPR-33-34',
      ...(inc.pdb === 'no'
        ? notReq(mt('GDPR art. 33: il triage ha escluso una violazione di dati personali — {who}.', { who }))
        : { applicability: 'applies', assessment: inc.pdb === 'yes' ? 'required' : 'to_assess', status: inc.pdb === 'yes' ? 'due' : 'to_assess', explanation: inc.pdb === 'yes' ? mt('GDPR art. 33: violazione di dati personali, va notificata al Garante entro 72 ore dalla conoscenza salvo rischio improbabile.') : mt('GDPR art. 33: non è ancora chiaro se ci sia una violazione di dati personali, va valutato subito.'), deadlineAt: plusH(inc.becameAwareAt, 72), deadlineKind: 'legal', recipientSuggestion: mt('Garante per la protezione dei dati personali') }),
    },
    {
      ...base, id: newId(), regime: 'gdpr_art34', requirementCode: 'GDPR-33-34',
      ...(inc.pdb === 'yes' && inc.bhr !== 'no'
        ? { applicability: 'applies', assessment: inc.bhr === 'yes' ? 'required' : 'to_assess', status: inc.bhr === 'yes' ? 'due' : 'to_assess', explanation: mt('GDPR art. 34: con un rischio elevato le persone vanno informate direttamente.'), deadlineAt: plusH(inc.becameAwareAt, 72), deadlineKind: 'internal', recipientSuggestion: mt('Le persone i cui dati sono coinvolti') }
        : notReq(inc.pdb === 'yes' ? mt('GDPR art. 34: il triage esclude un rischio elevato per le persone — {who}.', { who }) : mt('GDPR art. 34: non c’è una violazione di dati personali.'))),
    },
  ];
}

/* ---------- Avanzamento del percorso ---------- */

function setStatus(inc: Inc, status: string) {
  inc.status = status;
  syncTaskSteps(inc);
}

const cond = (key: string, label: string, satisfied: boolean, detail: string | null = null) => ({ key, label, satisfied, waivable: false, detail, evidenceId: null });

function rcaConditions(inc: Inc) {
  const r = inc.rca;
  const conds = [
    cond('rca_cause', mt('Scritto perché è successo, con almeno una causa su cui possiamo agire'), !!r && r.causeText.trim().length >= 80 && r.rootCauses.some((c) => c.canAct)),
    cond('rca_detection', mt('Scritto perché i controlli non l’hanno rilevato prima, con almeno una lacuna'), !!r && r.detectionText.trim().length >= 80 && r.detectionGaps.length > 0),
    cond('rca_submitted', mt('Analisi inviata per la validazione'), !!r && ['submitted', 'validated'].includes(r.status)),
    cond('segregation', mt('Chi valida non ha scritto l’analisi né gestisce il sistema'), true),
  ];
  if (containedLate(inc)) conds.splice(2, 0, cond('rca_late_containment', mt('Spiegato perché il contenimento è arrivato oltre il termine'), !!r?.lateContainmentCause?.trim()));
  return conds;
}

function validationTaskOpts(inc: Inc): TaskOpts {
  return {
    kind: 'decision', category: 'rca', title: mt('Validare l’analisi delle cause'), summaryTitle: mt('Validare l’analisi delle cause dell’incidente su {systemOf}', { systemOf: systemOf(inc)?.listItem.name ?? '' }),
    assigneeId: inc.validatorId, dueDate: day(plusD(nowIso(), 15)), allowedActions: ['approve', 'request_integration'],
    actionLabels: { approve: mt('Valida l’analisi'), request_integration: mt('Rimanda all’autore') }, reasonCodes: REASONS,
    consequenceIfIgnored: mt('Se non decidi, le azioni correttive non possono partire e l’incidente resta aperto.'),
    assessedBy: inc.rca?.authorId ?? null, conditions: rcaConditions(inc),
  };
}

function obligationsConditions(inc: Inc) {
  return [
    cond('obligations_resolved', mt('Ogni comunicazione possibile è inviata, esclusa con motivazione o ancora nei termini con un responsabile'), obligationsResolved(inc)),
    cond('escalation_done', mt('Il livello decisionale richiesto dalla gravità è stato informato'), true),
  ];
}
function actionsConditions(inc: Inc) {
  const cov = coverage(inc);
  return [
    cond('causes_covered', mt('Per ogni causa almeno un’azione correttiva'), cov.missCauses.length === 0, cov.missCauses.length ? mt('Manca per: {map}', { map: cov.missCauses.map((c) => c.text).join('; ') }) : null),
    cond('gaps_covered', mt('Per ogni lacuna di rilevazione almeno un’azione preventiva o di rilevazione'), cov.missGaps.length === 0, cov.missGaps.length ? mt('Manca per: {map}', { map: cov.missGaps.map((c) => c.text).join('; ') }) : null),
    cond('actions_done', mt('Tutte le azioni dichiarate eseguite, con la prova allegata'), allDeclared(inc)),
    // simulato: nei dati dimostrativi la valutazione del rischio aggiornata si considera presente
    ...(['s1', 's2'].includes(sevOf(inc)) ? [cond('risk_reassessed', mt('Valutazione del rischio aggiornata dopo l’incidente'), true)] : []),
  ];
}
function closureConditions(inc: Inc) {
  return [
    cond('actions_verified', mt('Ogni azione verificata efficace da chi non l’ha eseguita, dopo il periodo di osservazione'), allVerified(inc)),
    cond('containment_resolved', mt('Misure di contenimento revocate o rese permanenti con decisione'), containmentResolved(inc)),
    cond('obligations_closed', mt('Comunicazioni obbligatorie chiuse'), obligationsClosed(inc)),
    cond('segregation', mt('Chi chiude non ha gestito l’incidente né eseguito le azioni'), true),
  ];
}

function refreshIncidentTasks(inc: Inc) {
  const set = (id: string | undefined, conds: Json[]) => {
    const t = id ? db.tasks.get(id) : undefined;
    if (t && t.detail.status === 'open') t.detail.conditions = conds;
  };
  set(inc.tasks.obligations, obligationsConditions(inc));
  set(inc.tasks.rcaValidate, rcaConditions(inc));
  set(inc.tasks.actions, actionsConditions(inc));
  set(inc.tasks.closure, closureConditions(inc));
}

function enterAnalysis(inc: Inc) {
  setStatus(inc, 'analysis');
  if (!inc.rca) {
    inc.rca = { status: 'draft', version: 0, causeText: '', rootCauses: [], detectionText: '', detectionGaps: [], lateContainmentCause: null, vendorInvolved: false, vendorNote: null, authorId: inc.incidentManagerId ?? '', submittedAt: null, validatedAt: null, validatedBy: null, returnReason: null, returnRationale: null, versions: [] };
  }
  inc.validatorId = pickValidator(inc);
  inc.tasks.rcaWrite = makeTask(inc, { category: 'rca_write', title: mt('Scrivere l’analisi delle cause: perché è successo e perché non ce ne siamo accorti prima'), assigneeId: inc.incidentManagerId, dueDate: day(plusD(nowIso(), 10)), waitingFor: inc.validatorId ? [inc.validatorId] : [] });
  inc.tasks.rcaValidate = makeTask(inc, validationTaskOpts(inc));
}

function enterActions(inc: Inc) {
  setStatus(inc, 'actions');
  inc.tasks.actions = makeTask(inc, { category: 'incident_actions', title: mt('Far eseguire le azioni correttive e preventive'), assigneeId: inc.incidentManagerId, dueAt: inc.closureDueAt, allowedActions: ['complete'], conditions: actionsConditions(inc) });
}

function afterContainment(inc: Inc) {
  if (inc.status !== 'containing' || !inc.containedAt || !hasMinMeasure(inc) || !confirmed(inc)) return;
  closeTaskById(inc.tasks.containment);
  setStatus(inc, 'contained');
  const compliance = tenantUsers(inc.tenantId).find((x) => x.role === 'compliance')?.id ?? caioOf(inc.tenantId);
  inc.tasks.obligations = makeTask(inc, { category: 'incident_obligations', title: mt('Verificare escalation e comunicazioni obbligatorie'), assigneeId: compliance, dueAt: plusH(nowIso(), 24), allowedActions: ['complete'], conditions: obligationsConditions(inc) });
}

/* ---------- Orologio delle scadenze (simulato alla lettura, AC.9) ---------- */

function tick(inc: Inc) {
  const now = Date.now();
  const push = (k: string, iso: string, action: string, text: string) => {
    if (inc.events.some((e) => e.key === k)) return;
    inc.events.push({ id: newId(), occurredAt: iso, actorName: null, action, summary: text, rationale: null, key: k });
  };
  const watch = (start: string | null, due: string | null, who: string | null, what: string, step: string) => {
    if (!start || !due) return;
    const s = new Date(start).getTime();
    const d = new Date(due).getTime();
    const frac = (now - s) / (d - s);
    const at = (f: number) => new Date(s + (d - s) * f).toISOString();
    if (frac >= 0.5) push(`${step}:50`, at(0.5), 'task.reminder', mt('Promemoria a {name}: è passata metà del tempo per {what}', { name: name(who) ?? mt('chi deve agire'), what }));
    if (frac >= 0.8) push(`${step}:80`, at(0.8), 'task.reminder', mt('Promemoria urgente a {name}: resta un quinto del tempo per {what}', { name: name(who) ?? mt('chi deve agire'), what }));
    if (frac >= 1) {
      push(`${step}:due`, due, 'task.overdue', mt('Scaduto il termine per {what}', { what }));
      if (!inc.events.some((e) => e.key === `${step}:esc`)) {
        inc.escalationLevel = Math.max(inc.escalationLevel, 1);
        push(`${step}:esc`, due, 'task.escalated', mt('Passato al CAIO ({name}): il termine per {what} è scaduto', { name: name(caioOf(inc.tenantId)), what }));
      }
    }
  };
  if (inc.status === 'triage') watch(inc.reportedAt, inc.triageDueAt, inc.triageAssigneeId, mt('classificare l’incidente'), 'triage');
  if (inc.status === 'containing') watch(inc.detectedAt, inc.containmentDueAt, inc.incidentManagerId, mt('contenere il danno'), 'containment');
  for (const o of inc.obligations) if (o.status === 'due' || o.status === 'to_assess') watch(o.clockStartAt, o.deadlineAt, o.ownerId, mt('la comunicazione «{v}»', { v: REGIME_LABEL[o.regime] }), `obl:${o.id}`);
  if (inc.closureDueAt && !inc.closedAt && inc.status !== 'not_an_incident' && inc.rca?.status !== 'validated' && sevOf(inc) !== 's4') {
    const half = new Date(inc.detectedAt).getTime() + (new Date(inc.closureDueAt).getTime() - new Date(inc.detectedAt).getTime()) / 2;
    if (now >= half && !inc.events.some((e) => e.key === 'closure:half')) {
      inc.escalationLevel += 1;
      push('closure:half', new Date(half).toISOString(), 'incident.auto_escalated', mt('Metà del tempo di chiusura senza una causa accertata: informato il livello decisionale successivo'));
    }
  }
}

/* ---------- Prossimo passo per chi guarda (01 §7.3, AC.2) ---------- */

interface NS { heading: string; sentence: string; detail: string | null; primaryAction: { kind: string; label: string; taskId: string | null; actionId?: string | null } | null; actorId: string | null; dueAt: string | null }

function missingRca(inc: Inc): string[] {
  const r = inc.rca;
  if (!r) return [];
  const m: string[] = [];
  if (r.causeText.trim().length < 80) m.push('causeText');
  if (!r.rootCauses.some((c) => c.canAct)) m.push('rootCauses');
  if (r.detectionText.trim().length < 80) m.push('detectionText');
  if (!r.detectionGaps.length) m.push('detectionGaps');
  if (containedLate(inc) && !r.lateContainmentCause?.trim()) m.push('lateContainmentCause');
  return m;
}
function missingSentence(m: string[]): string {
  const first = m.includes('causeText') || m.includes('rootCauses');
  const second = m.includes('detectionText') || m.includes('detectionGaps');
  if (first && second) return mt('Manca ancora l’intera analisi: perché è successo e perché non ce ne siamo accorti prima.');
  if (second) return mt('Manca la seconda metà dell’analisi: perché i controlli non l’hanno rilevato prima.');
  if (first) return mt('Manca la prima metà dell’analisi: perché è successo, con una causa su cui possiamo agire.');
  if (m.includes('lateContainmentCause')) return mt('Manca la spiegazione del contenimento arrivato oltre il termine.');
  return mt('L’analisi è scritta ma non ancora inviata.');
}
function measureSentence(inc: Inc): string {
  const m = strongest(inc);
  return m ? mt('Misura in vigore: {text} ({text2}).', { text: lower(levelText(m.level)), text2: lower(m.description) }) : mt('Nessuna misura di contenimento in vigore.');
}

function nextStepFor(inc: Inc, u: User): NS {
  const owner = ownerOf(inc);
  const mgr = inc.incidentManagerId;
  const sysName = systemOf(inc)?.listItem.name ?? mt('il sistema');
  const sevShort = inc.severity ? inc.severity.toUpperCase() : '';
  const wait = (heading: string, sentence: string, detail: string | null = null, actorId: string | null = null, dueAt: string | null = null): NS => ({ heading, sentence, detail, primaryAction: null, actorId, dueAt });
  const you = (heading: string, sentence: string, detail: string | null, kind: string, label: string, taskId: string | null = null, dueAt: string | null = null, actionId: string | null = null): NS => ({ heading, sentence, detail, primaryAction: { kind, label, taskId, ...(actionId ? { actionId } : {}) }, actorId: u.id, dueAt });

  // una gravità più bassa da decidere (termine in ore) viene prima di tutto per chi la riceve
  const sevTask = [...db.tasks.values()].find((t) => t.detail.incidentId === inc.id && t.detail.category === 'severity_downgrade' && t.detail.status === 'open' && t.detail.assigneeId === u.id);
  if (sevTask && isOnTenant(inc.tenantId)) {
    return you(mt('Tocca a te: decidere sulla gravità più bassa'), mt('È stata chiesta una gravità più bassa ({v}). Nel frattempo vale la gravità più alta, con i suoi termini.', { v: sevTask.detail.facts?.find((f: Json) => f.label === mt('Da → a'))?.value ?? '' }), null, 'open_task', mt('Decidi sulla gravità'), sevTask.detail.id, sevTask.detail.dueAt);
  }

  if (u.role === 'board') {
    const parts = [
      inc.containedAt ? mt('contenuto in {round} ore', { round: Math.round((minutesBetween(inc.detectedAt, inc.containedAt) ?? 0) / 60) }) : mt('non ancora contenuto'),
      inc.status === 'analysis' ? mt('cause in analisi') : STATUS_LABEL[inc.status]?.toLowerCase(),
      inc.obligations.some((o) => ['due', 'submitted', 'to_assess'].includes(o.status)) ? mt('ci sono comunicazioni obbligatorie') : mt('nessuna comunicazione obbligatoria'),
    ];
    return wait(mt('Incidente {sevShort} su {sysName}', { sevShort, sysName }), `${parts.filter(Boolean).join('; ')}.`.replace(/^./, (c) => c.toUpperCase()));
  }
  if (inc.status === 'closed') return wait(mt('Incidente chiuso'), mt('Chiuso il {date} dopo la verifica di efficacia delle azioni.', { date: fmtDay(inc.closedAt) }), mt('Se il problema si ripresenta, segnala un nuovo incidente.'));
  if (inc.status === 'not_an_incident') return wait(mt('Non è un incidente'), mt('Una seconda persona ha confermato che non si tratta di un incidente.'), mt('Resta tra i casi dubbi.'));

  const acts = incActions(inc);
  const myOpen = acts.find((a) => a.ownerId === u.id && a.status === 'open');
  if (myOpen && ['actions', 'closure_check'].includes(inc.status)) {
    return you(mt('Tocca a te: {text}', { text: lower(myOpen.title) }), mt('Entro il {date}. Quando hai finito allega la prova: poi un’altra persona verificherà che funzioni.', { date: fmtDay(myOpen.dueDate) }), mt('Il criterio di chiusura è: «{closureCriterion}».', { closureCriterion: myOpen.closureCriterion }), 'declare_action', mt('Allega la prova e dichiara eseguita'), null, null, myOpen.id);
  }
  const myVerify = acts.find((a) => a.status === 'declared_done' && a.verifierId === u.id);
  if (myVerify) {
    const from = availableFrom(myVerify);
    if (from && new Date(from) > new Date()) {
      return wait(mt('Da verificare dal {date}', { date: fmtDay(from) }), mt('{name} ha dichiarato eseguita l’azione «{title}». Il periodo di osservazione finisce il {date}: prima non si può verificare l’effetto.', { name: name(myVerify.declaredDoneBy), title: myVerify.title, date: fmtDay(from) }));
    }
    return you(mt('Tocca a te: verificare'), mt('Il criterio era: «{closureCriterion}». Controlla la prova e decidi.', { closureCriterion: myVerify.closureCriterion }), null, 'verify_action', mt('Verifica'), null, null, myVerify.id);
  }

  if (inc.status === 'triage') {
    const who = inc.triageAssigneeId;
    const due = inc.triageDueAt;
    const whoText = `${name(who) ?? 'nessuno'}${roleOf(who) ? ` (${ROLE_IT[roleOf(who)!]})` : ''}`;
    if (u.id === who && u.id !== owner) return you(mt('Tocca a te: classificare'), mt('Va classificato entro le {time}. Servono tre risposte e un responsabile.', { time: fmtTime(due) }), null, 'triage', mt('Classifica'), openTask(inc.tasks.triage), due);
    if (u.id === owner) return wait(u.id === inc.reporterId ? mt('Segnalazione ricevuta') : mt('Incidente da classificare sul tuo sistema'), mt('Non puoi classificarlo tu perché sei responsabile di {sysName}. Assegnato a {whoText}. {deadline}', { sysName, whoText, deadline: triageDeadline(due) }), null, who, due);
    if (u.id === inc.reporterId) return wait(mt('Segnalazione ricevuta'), mt('La sta classificando {whoText} entro le {time}. Ti scriveremo quando l’incidente sarà chiuso.', { whoText, time: fmtTime(due) }), null, who, due);
    return wait(mt('In attesa di {name}', { name: name(who) ?? mt('una persona che classifichi') }), mt('Deve classificare l’incidente entro le {time}.', { time: fmtTime(due) }), null, who, due);
  }

  if (inc.status === 'containing') {
    const m = strongest(inc);
    const due = inc.containmentDueAt;
    const canContain = u.id === mgr || ['caio', 'security'].includes(u.role);
    if (!hasMinMeasure(inc) && canContain) {
      if (inc.art26_5Risk === 'yes') return you(mt('Sospendi l’uso e informa il fornitore'), mt('Hai indicato un rischio anche nell’uso conforme: l’unica misura ammessa è sospendere e informare il fornitore.'), null, 'suspend_and_inform', mt('Sospendi e informa'), openTask(inc.tasks.containment), due);
      return you(u.id === mgr ? mt('Tocca a te: limitare il danno') : mt('Da limitare il danno (lo segue {name})', { name: name(mgr) }), mt('Entro le {time} del {date}. Per un {sevShort} serve almeno «{level}».', { time: fmtTime(due), date: fmtDay(due), sevShort, level: levelText(minLevel(inc)) }), m ? mt('La misura in vigore («{level}») è sotto il minimo.', { level: levelText(m.level) }) : null, 'choose_containment', mt('Scegli la misura'), openTask(inc.tasks.containment), due);
    }
    if (m && !m.confirmedBy && needsSecond(inc)) {
      const confirmer = m.confirmTaskId ? db.tasks.get(m.confirmTaskId)?.detail.assigneeId : null;
      if (u.id !== m.decidedBy && ['caio', 'security'].includes(u.role)) {
        return you(mt('Conferma il contenimento'), mt('{name} ha applicato «{level}» alle {time}. Conferma che il danno è sotto controllo.', { name: name(m.decidedBy), level: levelText(m.level), time: fmtTime(m.appliedAt) }), null, 'confirm_containment', mt('Conferma'), openTask(m.confirmTaskId));
      }
      if (u.id === m.decidedBy && !inc.containedAt) {
        return you(mt('Conferma che il danno è sotto controllo'), mt('È in vigore «{level}» dalle {time}. Quando il danno è sotto controllo, segnalalo; poi {name} lo conferma.', { level: levelText(m.level), time: fmtTime(m.appliedAt), name: name(confirmer) ?? mt('una seconda persona') }), null, 'mark_contained', mt('Sì, segna contenuto'), openTask(inc.tasks.containment), due);
      }
      return wait(mt('In attesa della conferma di {name}', { name: name(confirmer) ?? mt('una seconda persona') }), mt('Il contenimento va confermato da una persona diversa da chi ha disposto la misura.'), measureSentence(inc), confirmer ?? null);
    }
    if (!inc.containedAt && canContain) return you(mt('Conferma che il danno è sotto controllo'), mt('È in vigore «{level}» dalle {time}. Quando il danno è sotto controllo, segnalalo: da qui si misura il tempo di contenimento.', { level: levelText(m?.level ?? 'none'), time: fmtTime(m?.appliedAt ?? null) }), null, 'mark_contained', mt('Sì, segna contenuto'), openTask(inc.tasks.containment), due);
    return wait(mt('In attesa di {name}', { name: name(mgr) }), mt('Deve limitare il danno entro le {time} del {date}.', { time: fmtTime(due), date: fmtDay(due) }), measureSentence(inc), mgr, due);
  }

  if (inc.status === 'contained') {
    const pending = inc.obligations.filter((o) => !obligationResolved(o));
    const assignee = inc.tasks.obligations ? db.tasks.get(inc.tasks.obligations)?.detail.assigneeId : null;
    const o = pending[0];
    if (o && ['compliance', 'caio'].includes(u.role)) {
      return you(mt('C’è una comunicazione da valutare'), `${REGIME_LABEL[o.regime]}: ${o.deadlineAt ? mt('entro le {time} del {date}', { time: fmtTime(o.deadlineAt), date: fmtDay(o.deadlineAt) }) : mt('senza termine fissato')}.`, o.explanation, 'assess_obligations', mt('Valuta la comunicazione'), null, o.deadlineAt);
    }
    if (!o && u.id === assignee) {
      return you(mt('Comunicazioni verificate: chiudi il passo'), mt('Ogni comunicazione è inviata, esclusa con motivazione o affidata a un responsabile nei termini. Registra la verifica per passare all’analisi delle cause.'), null, 'complete_obligations', mt('Registra la verifica'), openTask(inc.tasks.obligations));
    }
    return wait(mt('In attesa di {name}', { name: name(assignee) ?? 'Compliance' }), mt('Sta verificando se e a chi comunicare l’incidente.'), measureSentence(inc), assignee ?? null, o?.deadlineAt ?? null);
  }

  if (inc.status === 'analysis') {
    const r = inc.rca!;
    const author = r.authorId;
    const validator = inc.validatorId;
    if (r.status === 'draft' || r.status === 'returned') {
      if (u.id === author) {
        return r.status === 'returned'
          ? you(mt('L’analisi è tornata indietro'), mt('{name} chiede di rivederla: {v}.', { name: name(validator), v: RETURN_TEXT[r.returnReason ?? 'other'] }), r.returnRationale, 'write_rca', mt('Correggi l’analisi'), openTask(inc.tasks.rcaWrite))
          : you(mt('Tocca a te: perché è successo?'), mt('Scrivi perché è successo e perché non ce ne siamo accorti prima. Poi {name} la convalida.', { name: name(validator) }), missingRca(inc).length ? missingSentence(missingRca(inc)) : null, 'write_rca', mt('Scrivi l’analisi'), openTask(inc.tasks.rcaWrite));
      }
      if (u.id === validator) return wait(mt('In attesa di {name}', { name: name(author) }), mt('{missingSentence} Potrai validarla quando sarà inviata.', { missingSentence: missingSentence(missingRca(inc)) }), null, author);
      if (u.id === owner) return wait(mt('Incidente in corso sul tuo sistema'), mt('Lo segue {name}. {measureSentence}', { name: name(mgr), measureSentence: measureSentence(inc) }), null, author);
      return wait(mt('In attesa di {name}', { name: name(author) }), mt('Sta scrivendo l’analisi delle cause; poi la valida {name}.', { name: name(validator) }), measureSentence(inc), author);
    }
    if (u.id === validator) return you(mt('Tocca a te: validare l’analisi'), mt('{name} l’ha inviata il {date}. Controlla che le cause siano concrete e su cose che possiamo cambiare.', { name: name(author), date: fmtDay(r.submittedAt) }), null, 'validate_rca', mt('Apri la validazione'), openTask(inc.tasks.rcaValidate));
    return wait(mt('In attesa di {name}', { name: name(validator) }), mt('L’analisi è stata inviata il {date}: ora la valida una persona che non l’ha scritta.', { date: fmtDay(r.submittedAt) }), null, validator);
  }

  if (inc.status === 'actions') {
    const cov = coverage(inc);
    const missing = cov.missCauses.length + cov.missGaps.length;
    const canCreate = u.id === mgr || u.role === 'caio';
    if (missing > 0 && canCreate) {
      return you(u.id === mgr ? mt('Tocca a te: decidere le azioni correttive') : mt('Mancano azioni correttive'), mt('Per ogni causa serve un’azione correttiva e per ogni lacuna nei controlli un’azione che la colmi. {v}.', { v: missing === 1 ? mt('Ne manca una') : mt('Ne mancano {missing}', { missing }) }), mt('Ogni azione ha una persona responsabile, una scadenza e un criterio per dire che ha funzionato.'), 'create_actions', mt('Aggiungi un’azione'));
    }
    if (missing === 0 && allDeclared(inc) && u.id === mgr) {
      return you(mt('Azioni eseguite: chiudi il passo'), mt('Tutte le azioni sono dichiarate eseguite con la prova. Registralo: poi un’altra persona verificherà che abbiano funzionato e chiuderà l’incidente.'), null, 'complete_actions', mt('Registra il completamento'), openTask(inc.tasks.actions));
    }
    const open = acts.filter((a) => a.status === 'open').sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    if (open[0]) return wait(mt('In attesa di {name}', { name: name(open[0].ownerId) }), mt('Deve {text} entro il {date}{v}.', { text: lower(open[0].title), date: fmtDay(open[0].dueDate), v: open.length > 1 ? mtp(' (e altre {count} azione in corso)| (e altre {count} azioni in corso)', open.length - 1) : '' }), mt('Quando tutte le azioni saranno eseguite, un’altra persona ne verificherà l’effetto.'), open[0].ownerId);
    return wait(mt('In attesa di {name}', { name: name(mgr) }), mt('Deve registrare il completamento delle azioni.'), null, mgr);
  }

  if (inc.status === 'closure_check') {
    const closer = inc.closerId;
    const pendingVerify = acts.filter((a) => a.status === 'declared_done');
    if (u.id === closer) {
      const unmet = closureConditions(inc).filter((c) => !c.satisfied);
      if (!unmet.length) return you(mt('Tocca a te: chiudere l’incidente'), mt('Tutte e {length} le azioni sono verificate efficaci e le misure sono state revocate.', { length: acts.length }), null, 'close_incident', mt('Chiudi l’incidente'), openTask(inc.tasks.closure));
      return wait(mt('Da chiudere quando sarà tutto verificato'), mt('Prima di chiudere serve: {map}.', { map: unmet.map((c) => lower(c.label)).join('; ') }), null, closer);
    }
    if (pendingVerify[0]) {
      const from = availableFrom(pendingVerify[0]);
      return wait(mt('In attesa della verifica di {name}', { name: name(pendingVerify[0].verifierId) ?? mt('un’altra persona') }), mt('{v}: si potrà verificarne l’effetto dal {date}.', { v: pendingVerify.length === 1 ? mt('Un’azione è dichiarata eseguita') : mt('{length} azioni sono dichiarate eseguite', { length: pendingVerify.length }), date: fmtDay(from) }), null, pendingVerify[0].verifierId);
    }
    return wait(mt('In attesa di {name}', { name: name(closer) }), mt('Deve verificare che le correzioni funzionino e chiudere l’incidente.'), null, closer);
  }
  return wait(STATUS_LABEL[inc.status] ?? mt('In corso'), measureSentence(inc));
}

const OPEN_AFTER_TRIAGE = ['containing', 'contained', 'analysis', 'actions', 'closure_check'];
const SEV_RANK: Record<Severity, number> = { s1: 4, s2: 3, s3: 2, s4: 1 };
const REPEAT_CAP = 3;
const REPEAT_WINDOW_DAYS = 30;

/**
 * Chi decide una gravità più bassa (0.9.7, T-206): chiede il CAIO → il vertice; altri → il CAIO; mai una parte in causa
 * (responsabile dell'impiego, chi ha segnalato, chi chiede). Il CAIO escluso → il vertice come riserva. Nessuno → null.
 */
function severityDecider(inc: Inc, requester: User): { id: string | null; roles: string[]; need: string; why: string } {
  const parties = new Set([ownerOf(inc), inc.reporterId, requester.id].filter(Boolean) as string[]);
  const ok = (role: string) => tenantUsers(inc.tenantId).find((x) => x.role === role && !parties.has(x.id) && isActiveUser(x.id))?.id ?? null;
  if (requester.role === 'caio') {
    return { id: ok('board'), roles: ['board'], need: mt('una persona del vertice attiva e senza legami con l’incidente'), why: mt('chi chiede è il CAIO: decide il vertice, e nessuno del vertice è attivo e senza legami con l’incidente') };
  }
  const caio = ok('caio');
  return { id: caio ?? ok('board'), roles: ['caio'], need: mt('un CAIO attivo senza legami con l’incidente (o una persona del vertice)'), why: mt('nessun CAIO né persona del vertice è attivo e senza legami con l’incidente') };
}

const redPartyBlock = (inc: Inc, what: string) =>
  fail(403, 'SEGREGATION_OF_DUTIES', mt('Sei la persona responsabile dell’impiego coinvolto: {what} riduce la tutela e lo decide un’altra persona (CAIO, Security o chi gestisce l’incidente, senza legami con l’impiego)', { what }), {
    rule: 'SoD-RED-1', incidentId: inc.id, systemId: inc.systemId, partyReason: mt('è responsabile dell’impiego coinvolto'),
  });
function allowedFor(inc: Inc, u: User): string[] {
  if (['closed', 'not_an_incident'].includes(inc.status) || !isOnTenant(inc.tenantId)) return [];
  const out: string[] = [];
  const owner = ownerOf(inc);
  if (inc.status === 'triage' && ['security', 'compliance', 'caio'].includes(u.role) && u.id !== owner) out.push('triage', 'not_an_incident');
  const canContain = u.id === inc.incidentManagerId || ['caio', 'security'].includes(u.role);
  if (['containing', 'contained', 'analysis', 'actions'].includes(inc.status) && canContain) out.push('add_containment');
  // contratto 0.9.5 (SoD-RED-1): il responsabile dell'impiego non dichiara contenuto l'incidente
  if (inc.status === 'containing' && canContain && hasMinMeasure(inc) && !inc.containedAt && u.id !== owner) out.push('mark_contained');
  const m = strongest(inc);
  if (m && !m.confirmedBy && needsSecond(inc) && u.id !== m.decidedBy && ['caio', 'security'].includes(u.role)) out.push('confirm_containment');
  if (['actions', 'closure_check'].includes(inc.status) && canContain && activeMeasures(inc).length) out.push('lift_containment');
  if (inc.status === 'analysis' && inc.rca && ['draft', 'returned'].includes(inc.rca.status) && u.id === inc.rca.authorId) out.push('edit_rca', 'submit_rca');
  if (inc.status === 'actions' && (u.id === inc.incidentManagerId || u.role === 'caio')) out.push('create_action');
  // AC.2: la gravità si rivede dopo la classificazione e prima della chiusura (classificatore, responsabile, CAIO, Compliance, Security)
  if (OPEN_AFTER_TRIAGE.includes(inc.status) && inc.severity && (u.id === inc.classifierId || u.id === inc.incidentManagerId || ['caio', 'compliance', 'security'].includes(u.role))) out.push('revise_severity');
  if (inc.closureDueAt && new Date(inc.closureDueAt) < new Date() && !inc.closureOverdue && (u.id === inc.incidentManagerId || u.role === 'caio')) out.push('explain_closure_overdue');
  return out;
}

/* ---------- Viste (AC.2–AC.5) ---------- */

function canSeeFull(inc: Inc, u: User) {
  if (['caio', 'compliance', 'security', 'auditor'].includes(u.role)) return true;
  if (u.id === ownerOf(inc) || u.id === inc.reporterId || u.id === inc.incidentManagerId) return true;
  return incActions(inc).some((a) => a.ownerId === u.id || a.verifierId === u.id);
}
function visible(inc: Inc, u: User) {
  if (inc.tenantId !== u.tenantId) return false;
  if (u.role === 'board') return inc.severity === 's1' || inc.severity === 's2';
  return true;
}
function myRole(inc: Inc, u: User): string | null {
  if (u.id === inc.incidentManagerId) return 'manager';
  if (u.id === inc.classifierId) return 'classifier';
  if (incActions(inc).some((a) => a.ownerId === u.id)) return 'action_owner';
  if ([...db.tasks.values()].some((t) => t.detail.incidentId === inc.id && t.detail.status === 'open' && t.detail.assigneeId === u.id)) return 'assignee';
  if (u.id === inc.reporterId) return 'reporter';
  if (u.id === ownerOf(inc)) return 'system_owner';
  return null;
}
/**
 * Tocca a chi guarda (modifica 11): lo stesso giudizio del dettaglio, cioè c'è un passo con un pulsante per lui.
 * Prima la lista contava anche le attività aperte (per esempio la validazione dell'analisi non ancora inviata) e diceva
 * «tocca a te» mentre il dettaglio diceva «tu non devi fare niente».
 */
function myTurn(inc: Inc, u: User): boolean {
  if (['closed', 'not_an_incident'].includes(inc.status) || !isOnTenant(inc.tenantId)) return false;
  return !!nextStepFor(inc, u).primaryAction;
}
function stepDueOf(inc: Inc, ns: NS): string | null {
  if (inc.status === 'triage') return inc.triageDueAt;
  if (inc.status === 'containing') return inc.containmentDueAt;
  return ns.dueAt;
}

function durations(inc: Inc) {
  return {
    detectionMinutes: minutesBetween(inc.firstEffectAt, inc.detectedAt),
    containmentMinutes: minutesBetween(inc.detectedAt, inc.containedAt),
    closureMinutes: minutesBetween(inc.firstEffectAt ?? inc.detectedAt, inc.closedAt),
    openMinutes: inc.closedAt || inc.status === 'not_an_incident' ? null : minutesBetween(inc.detectedAt, nowIso()),
  };
}

function listView(inc: Inc, u: User) {
  tick(inc);
  const ns = nextStepFor(inc, u);
  const s = systemOf(inc)?.listItem;
  const stepDue = inc.status === 'triage' ? inc.triageDueAt : inc.status === 'containing' ? inc.containmentDueAt : ns.dueAt;
  return {
    id: inc.id, code: inc.code, title: inc.title, systemId: inc.systemId, systemCode: s?.code ?? null, systemName: s?.name ?? null, systemShortName: shortOfName(s?.name ?? null), status: inc.status, statusLabel: STATUS_LABEL[inc.status],
    severity: inc.severity, severityLabel: inc.severity ? SEVERITY_LABEL[inc.severity] : null, family: inc.family, familyLabel: inc.family ? FAMILY_LABEL[inc.family] : null,
    detectedAt: inc.detectedAt, containedAt: inc.containedAt, closedAt: inc.closedAt, durations: durations(inc), escalationLevel: inc.escalationLevel,
    nextStep: ['closed', 'not_an_incident'].includes(inc.status) ? null : { label: `${STATUS_LABEL[inc.status]}${ns.actorId ? ` · aspetta ${name(ns.actorId)}` : ''}`, actorId: ns.actorId, actorName: name(ns.actorId), taskId: ns.primaryAction?.taskId ?? null, dueAt: stepDue, overdue: !!stepDue && new Date(stepDue) < new Date(), remainingMinutes: stepDue ? Math.round((new Date(stepDue).getTime() - Date.now()) / 60_000) : null },
    myRole: myRole(inc, u),
    myTurn: myTurn(inc, u),
    whatHappensNext: INCIDENT_NEXT[inc.status] ?? null,
  };
}

function containmentView(c: Cont) {
  return {
    id: c.id, level: c.level, levelLabel: levelText(c.level), description: c.description, proportionalityRationale: c.proportionalityRationale, appliedAt: c.appliedAt,
    decidedById: c.decidedBy, decidedByName: name(c.decidedBy), urgent: c.urgent, ratifiedByName: name(c.ratifiedBy), ratifiedAt: c.ratifiedAt,
    ratifyBy: c.urgent ? plusH(c.appliedAt, 24) : null, preservationConfirmed: false, confirmedByName: name(c.confirmedBy), confirmedAt: c.confirmedAt,
    liftedAt: c.liftedAt, liftMode: c.liftMode, liftRationale: c.liftRationale, active: !c.liftedAt,
  };
}

function detailView(inc: Inc, u: User) {
  tick(inc);
  const s = systemOf(inc)?.listItem;
  const acts = incActions(inc);
  const seeReporter = ['caio', 'compliance'].includes(u.role) || u.id === inc.incidentManagerId;
  const open = inc.obligations.filter((o) => o.status === 'due' || o.status === 'to_assess');
  const ns = nextStepFor(inc, u);
  const stepIdx = Math.min(7, STATUS_STEP[inc.status]);
  const related = [...incDb.incidents.values()].filter((x) => x.id !== inc.id && x.tenantId === inc.tenantId && x.systemId === inc.systemId && x.family && x.family === inc.family && !['closed', 'not_an_incident'].includes(x.status) && Math.abs(new Date(x.detectedAt).getTime() - new Date(inc.detectedAt).getTime()) < 7 * 86_400_000);
  return {
    id: inc.id, code: inc.code, title: inc.title, whatHappened: inc.whatHappened, status: inc.status, statusLabel: STATUS_LABEL[inc.status],
    family: inc.family, familyLabel: inc.family ? FAMILY_LABEL[inc.family] : null, detectedBy: inc.detectedBy, detectedByLabel: DETECTED_LABEL[inc.detectedBy] ?? null, urgencyHint: inc.urgencyHint,
    system: { id: inc.systemId, code: s?.code ?? null, name: s?.name ?? '', ownerId: s?.ownerId ?? null, ownerName: s?.ownerName ?? null, lifecycleStatus: s?.lifecycleStatus ?? null, aiActCategory: s?.aiActCategory ?? null },
    severity: {
      value: inc.severity, label: inc.severity ? SEVERITY_LABEL[inc.severity] : null,
      dims: inc.harmLevel ? { harmLevel: inc.harmLevel, extent: inc.extent, reversibility: inc.reversibility } : null,
      explanation: inc.severityExplanation, atTriage: inc.severityAtTriage, atTriageLabel: inc.severityAtTriage ? SEVERITY_LABEL[inc.severityAtTriage] : null,
      pendingRevision: pendingRevisionView(inc, seeReporter || u.id === ownerOf(inc) || u.id === inc.reporterId),
    },
    legal: { seriousIncidentCandidate: inc.sic, personalDataBreach: inc.pdb, breachHighRisk: inc.bhr, art26_5: { relevant: inc.art26_5Relevant, inForce: inc.art26_5Relevant, inForceFrom: inc.art26_5InForceFrom, risk: inc.art26_5Risk } },
    times: { firstEffectAt: inc.firstEffectAt, firstEffectEstimated: inc.firstEffectEstimated, detectedAt: inc.detectedAt, becameAwareAt: inc.becameAwareAt, reportedAt: inc.reportedAt, triagedAt: inc.triagedAt, containedAt: inc.containedAt, closedAt: inc.closedAt, triageDueAt: inc.triageDueAt, containmentDueAt: inc.containmentDueAt, closureDueAt: inc.closureDueAt, containedLate: containedLate(inc) },
    durations: durations(inc),
    people: { reporterName: seeReporter ? name(inc.reporterId) : null, classifierId: inc.classifierId ?? inc.triageAssigneeId, classifierName: name(inc.classifierId ?? inc.triageAssigneeId), incidentManagerId: inc.incidentManagerId, incidentManagerName: name(inc.incidentManagerId) },
    escalationLevel: inc.escalationLevel, policyVersion: 1, vendorInvolved: inc.vendorInvolved,
    containments: inc.containments.map(containmentView),
    minContainmentLevel: inc.severity ? minLevel(inc) : null, minContainmentLevelLabel: inc.severity ? levelText(minLevel(inc)) : null,
    obligationsSummary: { toAssess: open.filter((o) => o.status === 'to_assess').length, due: open.filter((o) => o.status === 'due').length, overdue: open.filter((o) => o.deadlineAt && new Date(o.deadlineAt) < new Date()).length, nextDeadlineAt: open.map((o) => o.deadlineAt).filter(Boolean).sort()[0] ?? null },
    rca: inc.rca ? { status: inc.rca.status, version: inc.rca.version, authorName: name(inc.rca.authorId) } : null,
    actionsSummary: { total: acts.length, open: acts.filter((a) => a.status === 'open').length, declaredDone: acts.filter((a) => a.status === 'declared_done').length, closed: acts.filter((a) => a.status === 'closed').length, other: acts.filter((a) => !['open', 'declared_done', 'closed'].includes(a.status)).length },
    related: related.map((x) => ({ id: x.id, code: x.code, title: x.title, status: x.status })),
    closureOverdue: inc.closureOverdue ?? null,
    workflow: { id: `wf-${inc.id}`, version: 2, currentStep: stepIdx, totalSteps: 7, stepKey: STEPS[stepIdx - 1][0], stepLabel: STEPS[stepIdx - 1][1], status: inc.status === 'closed' ? 'completed' : inc.status === 'not_an_incident' ? 'cancelled' : 'active', steps: stepsOf(inc) },
    nextStep: (() => {
      const due = stepDueOf(inc, ns);
      return { heading: ns.heading, sentence: ns.sentence, detail: ns.detail, primaryAction: ns.primaryAction, actorId: ns.actorId, actorName: name(ns.actorId), dueAt: due, overdue: !!due && new Date(due) < new Date(), remainingMinutes: due ? Math.round((new Date(due).getTime() - Date.now()) / 60_000) : null };
    })(),
    myTurn: myTurn(inc, u),
    allowedActions: allowedFor(inc, u),
    readOnly: !isOnTenant(inc.tenantId) || inc.status === 'closed',
  };
}

const NOTICE = mt('I destinatari sono proposti: confermali. Le autorità competenti per settore sono da verificare con un legale.');

function obligationView(o: Obl, u: User, inc: Inc) {
  const canAssess = ['compliance', 'caio'].includes(u.role) || (u.role === 'security' && o.regime.startsWith('aia'));
  const live = !['closed', 'not_an_incident', 'triage'].includes(inc.status) && isOnTenant(inc.tenantId);
  const allowed: string[] = [];
  if (live && canAssess && !o.pending) {
    if (o.status === 'to_assess') allowed.push('assess', 'exclude');
    if (o.status === 'due') allowed.push('submit', 'exclude');
  }
  // contratto 0.9.6 (T-205): con un'esclusione in attesa restano possibili l'invio e il ritorno a «dovuta»
  if (live && canAssess && o.pending && ['to_assess', 'due'].includes(o.status)) allowed.push('assess', 'submit');
  return {
    id: o.id, incidentId: inc.id, regime: o.regime, regimeLabel: REGIME_LABEL[o.regime] ?? o.regime, requirementCode: o.requirementCode, applicability: o.applicability, assessment: o.assessment,
    status: o.status, statusLabel: OBL_STATUS_LABEL[o.status], explanation: o.explanation, clockStartAt: o.clockStartAt, deadlineAt: o.deadlineAt, deadlineKind: o.deadlineKind,
    remainingMinutes: o.deadlineAt ? Math.round((new Date(o.deadlineAt).getTime() - Date.now()) / 60_000) : null,
    overdue: !!o.deadlineAt && ['to_assess', 'due'].includes(o.status) && new Date(o.deadlineAt) < new Date(),
    recipientSuggestion: o.recipientSuggestion, recipient: o.recipient, ownerId: o.ownerId, ownerName: name(o.ownerId), submittedAt: o.submittedAt, channel: o.channel, reference: o.reference,
    factsEstablished: o.factsEstablished, factsProbable: o.factsProbable, unknowns: o.unknowns, notRequiredRationale: o.notRequiredRationale, approvedByName: name(o.approvedBy),
    pendingExclusion: o.pending ? { taskId: o.pending.taskId, proposedByName: name(o.pending.proposedBy) } : null,
    allowedActions: allowed,
  };
}

function rcaView(inc: Inc, u: User) {
  const r = inc.rca!;
  const all = `${r.causeText} ${r.rootCauses.map((c) => c.text).join(' ')}`.toLowerCase();
  const generic = [mt('errore umano'), mt('mancanza di risorse'), mt('pressione sui tempi')].filter((g) => all.includes(g));
  return {
    status: r.status, version: r.version, causeText: r.causeText, rootCauses: r.rootCauses, detectionText: r.detectionText, detectionGaps: r.detectionGaps,
    lateContainmentCause: r.lateContainmentCause, lateContainmentRequired: containedLate(inc), vendorInvolved: r.vendorInvolved, vendorNote: r.vendorNote,
    authorId: r.authorId, authorName: name(r.authorId), submittedAt: r.submittedAt, validatedAt: r.validatedAt, validatedByName: name(r.validatedBy),
    returnReason: r.returnReason, returnReasonLabel: r.returnReason ? REASONS.find((x) => x.code === r.returnReason)?.label ?? null : null, returnRationale: r.returnRationale,
    missing: missingRca(inc), genericWarnings: generic.map((g) => mt('«{word}» è raramente una causa su cui agire: che cosa ha reso possibile {v}?', { word: g.charAt(0).toUpperCase() + g.slice(1), v: g === mt('errore umano') ? mt('l’errore') : mt('il problema') })),
    versions: r.versions, canEdit: isOnTenant(inc.tenantId) && inc.status === 'analysis' && ['draft', 'returned'].includes(r.status) && u.id === r.authorId,
  };
}

function availableFrom(a: Act): string | null {
  return a.declaredDoneAt ? plusD(a.declaredDoneAt, a.observationDays) : null;
}

function actionListView(a: Act) {
  const s = a.systemId ? db.systems.get(a.systemId)?.listItem : null;
  const inc = a.originId ? incDb.incidents.get(a.originId) : undefined;
  const from = availableFrom(a);
  return {
    id: a.id, code: a.code, title: a.title, kind: a.kind, kindLabel: KIND_LABEL[a.kind] ?? a.kind, originType: a.originType, dutyKind: dutyKindOf(a), originId: a.originId,
    // 0.10.1 (T-211): il codice ha il suo campo, il testo usa il titolo dell'incidente
    originCode: a.originType === 'incident' ? inc?.code ?? null : null,
    originLabel: a.originType === 'incident' ? (inc ? mt('dall’incidente «{title}»', { title: inc.title }) : mt('da un incidente')) : a.originType === 'vendor_dispute' ? mt('da contestazione al fornitore') : a.originType === 'vendor_assessment' ? mt('da verifica del fornitore') : a.originType === 'oversight' ? mt('da sorveglianza umana') : a.originType === 'audit_finding' ? mt('da verifica indipendente') : a.originType === 'board_resolution' ? mt('da decisione del vertice') : mt('altra origine'), systemId: a.systemId, systemName: s?.name ?? null, systemShortName: shortOfName(s?.name ?? null),
    ownerId: a.ownerId, ownerName: name(a.ownerId), verifierId: a.verifierId, verifierName: name(a.verifierId), dueDate: a.dueDate, originalDueDate: a.originalDueDate,
    overdue: a.status === 'open' && a.dueDate < day(nowIso()), status: a.status, statusLabel: ACTION_STATUS_LABEL[a.status], postponements: a.postponements,
    nextStep: a.status === 'open' ? { label: mt('Eseguire e allegare la prova'), actorName: name(a.ownerId) }
      : a.status === 'declared_done' ? { label: from && new Date(from) > new Date() ? mt('Verificare l’effetto dal {date}', { date: fmtDay(from) }) : mt('Verificare l’effetto'), actorName: name(a.verifierId) }
      : a.status === 'under_review' ? { label: mt('Decidere il riesame'), actorName: name(caioOf(a.tenantId)) } : null,
    whatHappensNext: actionNextText(a.status, name(a.verifierId)),
  };
}

/** 0.10.0: come `actionNext` del server. */
function actionNextText(status: string, verifierName: string | null): string | null {
  if (status === 'open') return verifierName ? mt('Eseguita l’azione, {verifierName} controlla che abbia funzionato.', { verifierName }) : mt('Eseguita l’azione, una persona senza legami controlla che abbia funzionato.');
  if (status === 'declared_done') return mt('Se la verifica va bene l’azione si chiude, altrimenti torna a chi l’ha eseguita.');
  if (status === 'under_review') return mt('Deciso il riesame, l’azione riprende o si chiude.');
  if (status === 'awaiting_decision') return mt('Decisa la proposta, l’azione parte con chi la esegue e una data.');
  return null;
}

/** 0.10.0: chi approverebbe il prossimo rinvio (stessa scelta della rotta) o, dal terzo, chi deciderebbe il riesame. */
function nextPostponementOf(a: Act) {
  if (a.status !== 'open') return null;
  const inc = a.originId ? incDb.incidents.get(a.originId) ?? null : null;
  if (a.postponements < 2) {
    const id = inc?.incidentManagerId && inc.incidentManagerId !== a.ownerId ? inc.incidentManagerId : tenantUsers(a.tenantId).find((x) => x.role === 'caio' && x.id !== a.ownerId)?.id ?? null;
    const nm = name(id);
    return { isReview: false, text: nm ? mt('Un rinvio lo approva {nm}. Dal terzo rinvio l’azione passa in riesame.', { nm }) : mt('Oggi nessuno è ammesso ad approvare un rinvio: la richiesta decadrebbe e varrebbe la scadenza attuale.'), deciderId: id, deciderName: nm };
  }
  const id = tenantUsers(a.tenantId).find((x) => x.role === 'caio' && x.id !== a.ownerId)?.id ?? null;
  const nm = name(id);
  return { isReview: true, text: nm ? mt('Un altro rinvio sarebbe il terzo: l’azione passa in riesame e lo decide {nm}.', { nm }) : mt('Un altro rinvio sarebbe il terzo: l’azione passa in riesame, ma oggi nessuno è ammesso a deciderlo; senza chi decide la richiesta decade e vale la scadenza attuale.'), deciderId: id, deciderName: nm };
}

function actionAllowed(a: Act, u: User): string[] {
  const out: string[] = [];
  const inc = a.originId ? incDb.incidents.get(a.originId) : undefined;
  const pending = a.postponementsHistory.some((p) => p.status === 'pending');
  if (a.status === 'open') {
    if (u.id === a.ownerId || u.role === 'caio') out.push('attach_proof');
    if (u.id === a.ownerId) out.push('declare_done');
    if (u.id === a.ownerId && !pending) out.push('postpone');
    // audit-0.2.0: su un'azione da rilievo il rischio si accetta dalla decisione del rilievo, non dal registro
    // auth: chi è responsabile dell'azione non accetta il rischio su di essa (lo decide un'altra persona)
    if (u.role === 'caio' && !verifyParties(a).has(u.id) && !a.isLegalBreach && a.originType !== 'audit_finding') out.push('accept_risk');
  }
  // contratto 0.9.6 (T-205): il riesame non ferma l'esecuzione
  if (a.status === 'under_review') {
    if (u.id === a.ownerId || u.role === 'caio') out.push('attach_proof');
    if (u.id === a.ownerId) out.push('declare_done');
  }
  // audit-0.1.0: la chiusura di un rilievo la verifica solo un auditor, mai chi l'ha eseguita (SoD-4)
  // audit-0.3.0: a presidio spento la verifica che chiude il rilievo non si offre
  const auditOk = a.originType !== 'audit_finding' || (u.role === 'auditor' && auditOriginOn(a));
  // T-201: verifica solo chi il punto unico indica oggi (il nominato ammesso, altrimenti chi governa)
  if (a.status === 'declared_done' && auditOk && verificationDeciders(a).deciders.some((d) => d.id === u.id)) out.push('verify');
  // T-199 (SoD-AUD-10): la verifica anticipata la modificano solo l'auditor che la conduce o chi governa, mai la parte verificata
  const editor = dutyKindOf(a) === 'early_verification'
    ? u.id === a.ownerId || (u.role === 'caio' && !verifyParties(a).has(u.id)) || (u.role === 'board' && !USERS.some((y) => y.tenantId === a.tenantId && y.role === 'caio' && !verifyParties(a).has(y.id)))
    : u.id === inc?.incidentManagerId || u.role === 'caio';
  if (['open', 'declared_done'].includes(a.status) && editor) out.push('edit');
  return out;
}

function actionNextStep(a: Act, u: User) {
  for (const h of actionHooks.nextStep) {
    const x = h(a, u);
    if (x) return x;
  }
  const from = availableFrom(a);
  if (a.status === 'open') {
    return u.id === a.ownerId
      ? { heading: mt('Tocca a te: {text}', { text: lower(a.title) }), sentence: mt('Entro il {date}. Quando hai finito allega la prova: poi {name} verificherà che funzioni.', { date: fmtDay(a.dueDate), name: name(a.verifierId) ?? mt('un’altra persona') }), primaryAction: { kind: 'declare_action', label: mt('Allega la prova e dichiara eseguita'), taskId: null } }
      : { heading: mt('In attesa di {name}', { name: name(a.ownerId) }), sentence: mt('Deve eseguirla entro il {date} e allegare la prova.', { date: fmtDay(a.dueDate) }), primaryAction: null };
  }
  if (a.status === 'declared_done') {
    if (actionAllowed(a, u).includes('verify')) {
      return from && new Date(from) > new Date()
        ? { heading: mt('Da verificare dal {date}', { date: fmtDay(from) }), sentence: mt('{name} ha dichiarato eseguita l’azione. Il periodo di osservazione finisce il {date}: prima non si può verificare l’effetto.', { name: name(a.declaredDoneBy), date: fmtDay(from) }), primaryAction: null }
        : { heading: mt('Tocca a te: verificare'), sentence: mt('Il criterio era: «{closureCriterion}». Controlla la prova e decidi.', { closureCriterion: a.closureCriterion }), primaryAction: { kind: 'verify_action', label: mt('Verifica'), taskId: null } };
    }
    if (verifierExcluded(a).has(u.id)) {
      return { heading: mt('In attesa della verifica di {name}', { name: name(a.verifierId) ?? mt('un’altra persona') }), sentence: mt('Non puoi verificare questa azione perché {v}: può farlo {name}.', { v: u.id === a.ownerId ? mt('l’hai eseguita tu') : mt('segui l’incidente da cui nasce'), name: name(a.verifierId) ?? mt('una persona di Compliance, Security, Audit o il CAIO') }), primaryAction: null };
    }
    return { heading: mt('In attesa della verifica di {name}', { name: name(a.verifierId) ?? mt('un’altra persona') }), sentence: from && new Date(from) > new Date() ? mt('Si potrà verificare l’effetto dal {date}.', { date: fmtDay(from) }) : mt('Ora va verificato che abbia funzionato.'), primaryAction: null };
  }
  if (a.status === 'closed') return { heading: mt('Chiusa con verifica'), sentence: mt('{name} l’ha verificata il {date}: {text}.', { name: name(a.verifiedBy) ?? mt('Un’altra persona'), date: fmtDay(a.verifiedAt), text: lower(OUTCOME_LABEL[a.verificationOutcome ?? ''] ?? mt('esito registrato')) }), primaryAction: null };
  if (a.status === 'under_review') return { heading: mt('In riesame: decide il CAIO'), sentence: mt('È stato chiesto un terzo rinvio: il CAIO decide se riformularla, darle risorse o ritirarla.'), primaryAction: null };
  return { heading: ACTION_STATUS_LABEL[a.status] ?? a.status, sentence: mt('Non c’è niente da fare su questa azione.'), primaryAction: null };
}

function actionDetailView(a: Act, u: User) {
  const inc = a.originId ? incDb.incidents.get(a.originId) : undefined;
  const ref = [...(inc?.rca?.rootCauses ?? []), ...(inc?.rca?.detectionGaps ?? [])].find((x) => x.id === a.addressesRef);
  const pending = a.postponementsHistory.find((p) => p.status === 'pending');
  const ex = verifierExcluded(a);
  const proposed = tenantUsers(a.tenantId).find((x) => x.role === 'auditor' && !ex.has(x.id)) ?? tenantUsers(a.tenantId).find((x) => ['compliance', 'caio'].includes(x.role) && !ex.has(x.id));
  return {
    ...actionListView(a),
    ...Object.assign({}, ...actionHooks.detail.map((h) => h(a))),
    description: a.description, addresses: a.addresses, addressesRef: a.addressesRef, addressesText: ref?.text ?? null,
    closureCriterion: a.closureCriterion, expectedEvidence: a.expectedEvidence, closureCriterionLocked: true, isLegalBreach: a.isLegalBreach, observationDays: a.observationDays,
    declaredDoneAt: a.declaredDoneAt, declaredDoneByName: name(a.declaredDoneBy), doneNote: a.doneNote, availableFrom: availableFrom(a),
    verifiedAt: a.verifiedAt, verifiedByName: name(a.verifiedBy), verificationOutcome: a.verificationOutcome, verificationOutcomeLabel: a.verificationOutcome ? OUTCOME_LABEL[a.verificationOutcome] : null, verificationRationale: a.verificationRationale,
    riskAcceptedByName: name(a.riskAcceptedBy), riskAcceptedUntil: a.riskAcceptedUntil, recurrenceOfId: a.recurrenceOfId,
    proofs: a.proofs.map((p) => ({ documentId: p.documentId, filename: p.filename, sha256: p.sha256, mimeType: p.mimeType, sizeBytes: p.sizeBytes, uploadedByName: name(p.uploadedBy), uploadedAt: p.uploadedAt, note: p.note })),
    postponementsHistory: a.postponementsHistory.map((p) => ({ fromDate: p.fromDate, toDate: p.toDate, rationale: p.rationale, requestedByName: name(p.requestedBy), approvedByName: name(p.approvedBy), approvedAt: p.approvedAt, status: p.status })),
    pendingPostponement: pending ? { taskId: pending.taskId, toDate: pending.toDate } : null,
    nextPostponement: nextPostponementOf(a),
    history: [...a.history].sort((x, y) => x.occurredAt.localeCompare(y.occurredAt)).map(({ occurredAt, actorName, action, summary }) => ({ occurredAt, actorName, action, summary })),
    allowedActions: actionAllowed(a, u),
    proposedVerifier: proposed ? { id: proposed.id, name: proposed.name } : null,
    nextStep: actionNextStep(a, u),
  };
}

/* ---------- Attività generate dallo stato dell'azione (§A.4.2) ---------- */

function syncActionTask(a: Act) {
  const t = a.taskId ? db.tasks.get(a.taskId) : undefined;
  const inc = a.originId ? incDb.incidents.get(a.originId) ?? null : null;
  const wantKind = a.status === 'open' ? 'action_todo' : a.status === 'declared_done' ? 'action_verification' : null;
  const wantAssignee = a.status === 'open' ? a.ownerId : a.status === 'declared_done' ? a.verifierId : null;
  if (t && t.detail.status === 'open' && t.detail.category === wantKind && t.detail.assigneeId === wantAssignee) {
    if (a.status === 'open') t.detail.dueDate = a.dueDate;
    return;
  }
  closeTaskById(a.taskId);
  a.taskId = null;
  if (!wantKind || !wantAssignee) return;
  a.taskId = makeTask(inc, {
    category: wantKind,
    title: wantKind === 'action_todo' ? mt('Eseguire l’azione: {text}', { text: lower(a.title) }) : mt('Verificare l’effetto dell’azione: {text}', { text: lower(a.title) }),
    assigneeId: wantAssignee,
    dueDate: wantKind === 'action_todo' ? a.dueDate : day(availableFrom(a) ?? nowIso()),
    actionId: a.id, systemId: a.systemId, tenantId: a.tenantId,
    // D11 (sorv-0.2.0): le azioni d'origine «oversight» appartengono al presidio Sorveglianza, come sul server
    module: a.originType === 'oversight' ? 'oversight' : undefined,
    note: wantKind === 'action_todo' ? mt('{code} · criterio: {criterion}', { code: a.code, criterion: a.closureCriterion }) : mt('{code} · eseguita da {name}', { code: a.code, name: name(a.ownerId) }),
    waitingFor: wantKind === 'action_todo' && a.verifierId ? [a.verifierId] : [a.ownerId],
  });
}

function newActionCode(tid: string) {
  incDb.seqAct[tid] = (incDb.seqAct[tid] ?? 0) + 1;
  return `AZ-2026-${String(incDb.seqAct[tid]).padStart(4, '0')}`;
}

function newAction(o: Partial<Act> & Pick<Act, 'tenantId' | 'originType' | 'originId' | 'systemId' | 'title' | 'kind' | 'ownerId' | 'dueDate' | 'closureCriterion' | 'expectedEvidence' | 'createdBy'>): Act {
  return {
    id: newId(), code: newActionCode(o.tenantId), description: null, addresses: null, addressesRef: null, isLegalBreach: false, originalDueDate: o.dueDate, verifierId: null, proofs: [],
    declaredDoneAt: null, declaredDoneBy: null, doneNote: null, observationDays: 0, verifiedAt: null, verifiedBy: null, verificationOutcome: null, verificationRationale: null,
    postponements: 0, postponementsHistory: [], riskAcceptedBy: null, riskAcceptedUntil: null, recurrenceOfId: null, status: 'open', createdAt: nowIso(), history: [], taskId: null,
    ...o,
  };
}

/* ---------- Seed della demo (AC.13) ---------- */

function emptyInc(o: Partial<Inc> & Pick<Inc, 'id' | 'tenantId' | 'code' | 'systemId' | 'title' | 'whatHappened' | 'reporterId' | 'detectedAt' | 'reportedAt'>): Inc {
  return {
    family: null, detectedBy: 'other', firstEffectAt: null, firstEffectEstimated: false, becameAwareAt: o.detectedAt, urgencyHint: 'unknown',
    triageAssigneeId: null, classifierId: null, incidentManagerId: null, harmLevel: null, extent: null, reversibility: null, severity: null, severityAtTriage: null, severityExplanation: null,
    sic: null, pdb: null, bhr: null, art26_5Relevant: false, art26_5InForceFrom: null, art26_5Risk: null, vendorInvolved: false, status: 'triage', triagedAt: null, containedAt: null, closedAt: null,
    triageDueAt: null, containmentDueAt: null, closureDueAt: null, escalationLevel: 0, containments: [], obligations: [], rca: null, events: [], tasks: {}, validatorId: null, closerId: null,
    ...o,
  };
}
const cont = (c: Partial<Cont> & Pick<Cont, 'level' | 'description' | 'proportionalityRationale' | 'appliedAt' | 'decidedBy'>): Cont => ({
  id: newId(), urgent: false, ratifiedBy: null, ratifiedAt: null, confirmedBy: null, confirmedAt: null, liftedAt: null, liftMode: null, liftRationale: null, confirmTaskId: null, ratifyTaskId: null, ...c,
});

function art26(systemId: string): { relevant: boolean; inForceFrom: string | null } {
  const li = db.systems.get(systemId)?.listItem;
  if (li?.aiActCategory !== 'high_risk') return { relevant: false, inForceFrom: null };
  const from = '2027-12-02';
  return { relevant: day(nowIso()) >= from, inForceFrom: from };
}

function seed() {
  incDb.incidents = new Map();
  incDb.actions = new Map();
  incDb.seqInc = { [ALFA]: 2, [BETA]: 1 };
  incDb.seqAct = { [ALFA]: 0, [BETA]: 0 };

  /* INC-2026-000 · Analisi Documenti — chiuso, storico per gli indicatori */
  const old = emptyInc({
    id: INC.analisi, tenantId: ALFA, code: 'INC-2026-000', systemId: SYS.analisi, title: mt('Risposte troncate su documenti oltre 80 pagine'),
    whatHappened: mt('Sui contratti più lunghi di 80 pagine il sistema restituiva estratti incompleti senza segnalarlo.'), reporterId: U.rinaldi,
    family: 'degradation', detectedBy: 'user_report', firstEffectAt: '2026-09-02T08:00:00+02:00', detectedAt: '2026-09-03T10:00:00+02:00', reportedAt: '2026-09-03T10:30:00+02:00',
    urgencyHint: 'no', triageAssigneeId: U.paolo, classifierId: U.paolo, incidentManagerId: U.rinaldi, harmLevel: 2, extent: 2, reversibility: 1, severity: 's3', severityAtTriage: 's3',
    severityExplanation: mt('S3 – media. Perché: disagio per le persone.'), sic: 'no', pdb: 'no', status: 'closed', triagedAt: '2026-09-03T12:00:00+02:00',
    containedAt: '2026-09-04T09:00:00+02:00', closedAt: '2026-09-28T16:00:00+02:00', triageDueAt: '2026-09-04T10:30:00+02:00', containmentDueAt: '2026-09-10T10:00:00+02:00', closureDueAt: '2026-11-02T10:00:00+01:00',
    containments: [cont({ level: 'c0', description: mt('Controllo a campione degli estratti sui documenti lunghi'), proportionalityRationale: mt('Il difetto riguarda solo i documenti oltre 80 pagine'), appliedAt: '2026-09-04T09:00:00+02:00', decidedBy: U.rinaldi, liftedAt: '2026-09-25T09:00:00+02:00', liftMode: 'lifted' })],
    rca: { status: 'validated', version: 1, causeText: mt('Il limite di contesto del modello tagliava i documenti lunghi senza alcun avviso all’utente: il caso non era stato previsto nei test di accettazione.'), rootCauses: [{ id: 'c-1', text: mt('Nessun test con documenti oltre 80 pagine'), canAct: true }], detectionText: mt('Non c’era alcun controllo sulla completezza degli estratti: l’utente vedeva un risultato plausibile e non poteva accorgersene da solo.'), detectionGaps: [{ id: 'g-1', text: mt('Nessun controllo di completezza degli estratti') }], lateContainmentCause: null, vendorInvolved: false, vendorNote: null, authorId: U.rinaldi, submittedAt: '2026-09-10T10:00:00+02:00', validatedAt: '2026-09-11T10:00:00+02:00', validatedBy: U.franco, returnReason: null, returnRationale: null, versions: [{ version: 1, submittedAt: '2026-09-10T10:00:00+02:00', status: 'validated' }] },
  });
  old.obligations = buildObligations(old);
  old.events.push({ id: newId(), occurredAt: old.closedAt!, actorName: name(U.laura), action: 'incident.closed', summary: mt('Incidente chiuso dopo la verifica delle azioni'), rationale: null });
  incDb.incidents.set(old.id, old);
  for (const x of [
    { title: mt('Aggiungere ai test di accettazione documenti oltre 80 pagine'), kind: 'corrective', ref: 'c-1', addresses: 'cause' },
    { title: mt('Avvisare l’utente quando un documento supera il limite di lettura'), kind: 'detective', ref: 'g-1', addresses: 'detection_gap' },
  ]) {
    const a = newAction({
      tenantId: ALFA, originType: 'incident', originId: old.id, systemId: SYS.analisi, title: x.title, kind: x.kind, addresses: x.addresses, addressesRef: x.ref, ownerId: U.rinaldi,
      dueDate: '2026-09-20', closureCriterion: mt('Per due settimane nessun estratto troncato sui documenti lunghi'), expectedEvidence: mt('Report dei test di settembre'), createdBy: U.rinaldi, createdAt: '2026-09-11T12:00:00+02:00',
      verifierId: U.laura, proofs: [{ documentId: newId(), filename: 'report-test-settembre.pdf', sha256: 'a3f1c2d4e5b6a7980112233445566778899aabbccddeeff00112233445566778', mimeType: 'application/pdf', sizeBytes: 182_311, uploadedBy: U.rinaldi, uploadedAt: '2026-09-12T10:00:00+02:00', note: null }],
      declaredDoneAt: '2026-09-12T10:00:00+02:00', declaredDoneBy: U.rinaldi, doneNote: mt('Test aggiunti e superati'), observationDays: 14, verifiedAt: '2026-09-27T10:00:00+02:00', verifiedBy: U.laura,
      verificationOutcome: 'effective', verificationRationale: mt('Nessun estratto troncato nelle due settimane di osservazione.'), status: 'closed',
    });
    a.history.push({ id: newId(), occurredAt: a.verifiedAt!, actorName: name(U.laura), action: 'action.verified', summary: mt('Verificata: ha funzionato'), rationale: a.verificationRationale });
    incDb.actions.set(a.id, a);
  }

  /* INC-2026-001 · Supporto Clienti — fermo all'analisi delle cause */
  const sc = emptyInc({
    id: INC.supporto, tenantId: ALFA, code: 'INC-2026-001', systemId: SYS.supportoClienti, title: mt('Date di consegna sbagliate nelle risposte del chatbot'),
    whatHappened: mt('Dal mattino del 24 novembre il chatbot indica ai clienti date di consegna non aggiornate per le spedizioni con il nuovo corriere. Il customer care se ne è accorto al terzo reclamo.'),
    reporterId: U.laura, family: 'degradation', detectedBy: 'complaint', firstEffectAt: '2026-11-24T07:00:00+01:00', firstEffectEstimated: true, detectedAt: '2026-11-24T09:00:00+01:00',
    reportedAt: '2026-11-24T09:20:00+01:00', urgencyHint: 'unknown', triageAssigneeId: U.paolo, classifierId: U.paolo, incidentManagerId: U.paolo, harmLevel: 2, extent: 3, reversibility: 2,
    severity: 's2', severityAtTriage: 's2', severityExplanation: mt('S2 – alta. Perché: disagio per le persone, ma molte persone coinvolte (circa 340 clienti; si alza di un livello).'),
    sic: 'no', pdb: 'no', status: 'analysis', triagedAt: '2026-11-24T10:10:00+01:00', containedAt: '2026-11-24T14:00:00+01:00',
    triageDueAt: '2026-11-24T17:20:00+01:00', containmentDueAt: '2026-11-25T09:00:00+01:00', closureDueAt: '2027-01-08T09:00:00+01:00',
    containments: [cont({ level: 'c2', description: mt('Le domande su consegne e spedizioni passano a un operatore'), proportionalityRationale: mt('Il resto delle risposte non usa i dati di consegna'), appliedAt: '2026-11-24T14:00:00+01:00', decidedBy: U.paolo, confirmedBy: U.franco, confirmedAt: '2026-11-24T14:30:00+01:00' })],
    rca: { status: 'draft', version: 0, causeText: mt('L’archivio da cui il chatbot prende le informazioni sulle consegne non è stato aggiornato dopo il cambio di corriere del 15 novembre: il nuovo listino dei tempi di consegna era stato pubblicato solo sul portale clienti.'), rootCauses: [{ id: 'c-1', text: mt('Nessuna procedura collega le modifiche dei listini all’aggiornamento dell’archivio del chatbot'), canAct: true }], detectionText: '', detectionGaps: [], lateContainmentCause: null, vendorInvolved: false, vendorNote: null, authorId: U.paolo, submittedAt: null, validatedAt: null, validatedBy: null, returnReason: null, returnRationale: null, versions: [] },
    validatorId: U.franco,
  });
  sc.obligations = buildObligations(sc);
  sc.events.push(
    { id: newId(), occurredAt: sc.reportedAt, actorName: name(U.laura), action: 'incident.reported', summary: mt('Problema segnalato'), rationale: null },
    { id: newId(), occurredAt: sc.triagedAt!, actorName: name(U.paolo), action: 'incident.triaged', summary: mt('Classificato S2 – alta; responsabile Paolo Greco'), rationale: mt('Circa 340 clienti con date sbagliate, rimediabile in breve.') },
    { id: newId(), occurredAt: '2026-11-24T10:30:00+01:00', actorName: null, action: 'incident.escalated', summary: mt('CAIO informato (Franco Serra)'), rationale: null },
    { id: newId(), occurredAt: '2026-11-24T14:00:00+01:00', actorName: name(U.paolo), action: 'incident.containment_applied', summary: mt('Misura «Uso ristretto» applicata'), rationale: null },
    { id: newId(), occurredAt: '2026-11-24T14:30:00+01:00', actorName: name(U.franco), action: 'incident.containment_confirmed', summary: mt('Contenimento confermato da una seconda persona'), rationale: null },
    { id: newId(), occurredAt: '2026-11-24T16:00:00+01:00', actorName: name(U.laura), action: 'task.completed', summary: mt('Comunicazioni verificate: nessuna dovuta'), rationale: null },
  );
  incDb.incidents.set(sc.id, sc);
  sc.tasks.rcaWrite = makeTask(sc, { id: INC_TASK.rcaWrite, category: 'rca_write', title: mt('Scrivere l’analisi delle cause: perché è successo e perché non ce ne siamo accorti prima'), assigneeId: U.paolo, dueDate: '2026-12-10', waitingFor: [U.franco] });
  // AC.12: la «Validare l'analisi delle cause» del seed (Franco) è ora la decisione di validazione di questo incidente.
  const v1 = db.tasks.get(TASK.rca);
  if (v1) {
    v1.detail = { ...taskDetail(sc, TASK.rca, { ...validationTaskOpts(sc), dueDate: '2026-12-12' }), createdAt: v1.detail.createdAt };
    v1.assessedBy = U.paolo;
    sc.tasks.rcaValidate = TASK.rca;
  }

  /* INC-2026-002 · Selezione CV — da classificare, con il conto alla rovescia */
  const reportedAt = new Date(Date.now() - 80 * 60_000).toISOString();
  const a26 = art26(SYS.selezioneCv);
  const cv = emptyInc({
    id: INC.selezioneCv, tenantId: ALFA, code: 'INC-2026-002', systemId: SYS.selezioneCv, title: mt('Punteggi più bassi per le candidature con titoli di studio esteri'),
    whatHappened: mt('Nell’ultima settimana 38 candidature su 41 con titolo estero sono finite sotto la soglia di colloquio.'), reporterId: U.giulia,
    detectedBy: 'monitoring', detectedAt: new Date(Date.now() - 95 * 60_000).toISOString(), reportedAt, urgencyHint: 'unknown', triageAssigneeId: U.paolo,
    triageDueAt: plusH(reportedAt, DEFAULT_POLICY.triageHours.unknown), status: 'triage', art26_5Relevant: a26.relevant, art26_5InForceFrom: a26.inForceFrom,
  });
  cv.events.push({ id: newId(), occurredAt: reportedAt, actorName: name(U.giulia), action: 'incident.reported', summary: mt('Problema segnalato'), rationale: null });
  incDb.incidents.set(cv.id, cv);
  cv.tasks.triage = makeTask(cv, { id: INC_TASK.triageCv, category: 'incident_triage', title: mt('Classificare la gravità e nominare il responsabile dell’incidente'), assigneeId: U.paolo, dueAt: cv.triageDueAt, waitingFor: [U.giulia] });

  /* Beta: canarino per l'isolamento (presidio spento nella fotografia del seed MVP 1) */
  incDb.incidents.set(INC.beta, emptyInc({
    id: INC.beta, tenantId: BETA, code: 'INC-2026-001', systemId: '30000000-0000-4000-8000-000000000102', title: mt('Errore di instradamento CANARY-BETA-91d2'),
    whatHappened: mt('Spedizioni assegnate alla filiale sbagliata.'), reporterId: '20000000-0000-4000-8000-000000000102', detectedAt: '2026-10-02T09:00:00+02:00', reportedAt: '2026-10-02T09:30:00+02:00',
    severity: 's3', severityAtTriage: 's3', status: 'closed', closedAt: '2026-10-20T09:00:00+02:00', family: 'degradation',
  }));
}

/** Presidio Fornitori (AF.7): un problema del fornitore diventa incidente, con lo stesso istante di conoscenza. */
export function createIncidentFromVendor(u: User, systemId: string, what: string, awareAt: string): string {
  const now = nowIso();
  incDb.seqInc[u.tenantId] = (incDb.seqInc[u.tenantId] ?? 0) + 1;
  const sys = db.systems.get(systemId);
  const triager = pickTriager(u.tenantId, sys?.listItem.ownerId ?? null);
  const a26 = art26(systemId);
  const first = what.split(/(?<=[.!?])\s/)[0];
  const inc = emptyInc({
    id: newId(), tenantId: u.tenantId, code: `INC-2026-${String(incDb.seqInc[u.tenantId]).padStart(3, '0')}`, systemId,
    title: first.length > 120 ? `${first.slice(0, 117)}…` : first, whatHappened: what, reporterId: u.id, detectedAt: awareAt, reportedAt: now, becameAwareAt: awareAt,
    detectedBy: 'vendor', urgencyHint: 'unknown', triageAssigneeId: triager, triageDueAt: plusH(now, DEFAULT_POLICY.triageHours.unknown ?? 8),
    art26_5Relevant: a26.relevant, art26_5InForceFrom: a26.inForceFrom,
  });
  addEvent(inc, u.id, 'incident.reported', mt('Problema segnalato dal presidio Fornitori'));
  incDb.incidents.set(inc.id, inc);
  inc.tasks.triage = makeTask(inc, { category: 'incident_triage', title: mt('Classificare la gravità e nominare il responsabile dell’incidente'), assigneeId: triager, dueAt: inc.triageDueAt, waitingFor: [u.id] });
  return inc.id;
}

/**
 * Presidio Sorveglianza umana (bozza sorv-0.1.0): un'azione del registro unico con origine il punto decisionale
 * (condizioni «in parte», verifica anticipata dopo un allarme). Stesse regole delle altre azioni.
 */
export function createOversightAction(o: { tenantId: string; pointId: string; systemId: string; title: string; ownerId: string; dueDate: string; closureCriterion: string; expectedEvidence: string; createdBy: string; createdAt?: string; kind?: string; dutyKind?: DutyKind }): { id: string; code: string } {
  const a = newAction({
    tenantId: o.tenantId, originType: 'oversight', originId: o.pointId, systemId: o.systemId, title: o.title, kind: o.kind ?? 'corrective', ownerId: o.ownerId,
    dueDate: o.dueDate, closureCriterion: o.closureCriterion, expectedEvidence: o.expectedEvidence, createdBy: o.createdBy, ...(o.createdAt ? { createdAt: o.createdAt } : {}),
  });
  // T-199: la natura del dovere si scrive qui, una volta sola; da qui in poi nessuno la rilegge dal titolo
  a.dutyKind = o.dutyKind ?? 'operational';
  a.history.push({ id: newId(), occurredAt: a.createdAt, actorName: name(o.createdBy), action: 'action.created', summary: mt('Azione creata dalla sorveglianza umana'), rationale: null });
  incDb.actions.set(a.id, a);
  syncActionTask(a);
  return { id: a.id, code: a.code };
}
/**
 * Presidio Verifiche indipendenti (bozza audit-0.1.0): un rilievo è una riga del registro unico con origine
 * `audit_finding` (originId = la verifica). Nasce «Da decidere» quando il rapporto è emesso; la scadenza, finché non si
 * decide, è il termine per la decisione. Le regole di esecuzione, prova e verifica restano quelle del registro.
 */
export function createAuditFindingAction(o: { id: string; tenantId: string; engagementId: string; systemId: string; title: string; description: string; ownerId: string; dueDate: string; closureCriterion: string; expectedEvidence: string; isLegalBreach: boolean; createdBy: string; createdAt?: string }): { id: string; code: string } {
  const a = newAction({
    id: o.id, tenantId: o.tenantId, originType: 'audit_finding', originId: o.engagementId, systemId: o.systemId, title: o.title, description: o.description, kind: 'corrective', ownerId: o.ownerId,
    dueDate: o.dueDate, closureCriterion: o.closureCriterion, expectedEvidence: o.expectedEvidence, isLegalBreach: o.isLegalBreach, createdBy: o.createdBy, status: 'awaiting_decision', ...(o.createdAt ? { createdAt: o.createdAt } : {}),
  });
  a.history.push({ id: newId(), occurredAt: a.createdAt, actorName: name(o.createdBy), action: 'finding.issued', summary: mt('Rilievo iscritto nel registro con il rapporto di verifica: aspetta una decisione'), rationale: null });
  incDb.actions.set(a.id, a);
  return { id: a.id, code: a.code };
}
/** Dopo un cambio di stato fatto da un altro presidio: storia e attività dell'azione si riallineano. */
export function auditActionChanged(id: string, actorId: string | null, action: string, summary: string, rationale: string | null = null) {
  const a = incDb.actions.get(id);
  if (!a) return;
  addEvent(a, actorId, action, summary, rationale);
  syncActionTask(a);
}

/**
 * Presidio «Report al board» (bozza report-0.1.0): un'azione deliberata dal vertice è una riga del registro unico con
 * origine `board_resolution` (originId = il report, o la seduta per quelle precedenti al presidio). Verificatore
 * obbligatorio e diverso dal responsabile; per il resto valgono le regole del registro.
 */
export function createBoardResolutionAction(o: { tenantId: string; originId: string; systemId: string | null; title: string; ownerId: string; verifierId: string; dueDate: string; closureCriterion: string; expectedEvidence: string; createdBy: string; createdAt?: string }): { id: string; code: string } {
  const a = newAction({
    tenantId: o.tenantId, originType: 'board_resolution', originId: o.originId, systemId: o.systemId, title: o.title, kind: 'corrective', ownerId: o.ownerId, verifierId: o.verifierId,
    dueDate: o.dueDate, closureCriterion: o.closureCriterion, expectedEvidence: o.expectedEvidence, createdBy: o.createdBy, ...(o.createdAt ? { createdAt: o.createdAt } : {}),
  });
  a.history.push({ id: newId(), occurredAt: a.createdAt, actorName: name(o.createdBy), action: 'action.created', summary: mt('Azione deliberata dal board'), rationale: null });
  incDb.actions.set(a.id, a);
  syncActionTask(a);
  return { id: a.id, code: a.code };
}

/** Fatti per il report al board, letti dagli stessi archivi del presidio (nessun numero calcolato a parte). */
export function boardFacts(tenantId: string, from: string, to: string) {
  const inPeriod = (iso: string | null) => !!iso && iso.slice(0, 10) >= from && iso.slice(0, 10) <= to;
  const incs = [...incDb.incidents.values()].filter((i) => i.tenantId === tenantId);
  const open = incs.filter((i) => !['closed', 'not_an_incident'].includes(i.status));
  const relevant = incs.filter((i) => inPeriod(i.reportedAt) || !['closed', 'not_an_incident'].includes(i.status));
  const obligations = relevant.flatMap((i) => i.obligations.map((o) => ({ ...o, incidentCode: i.code })));
  const acts = [...incDb.actions.values()].filter((a) => a.tenantId === tenantId && a.status !== 'withdrawn');
  const corrective = acts.filter((a) => a.originType === 'incident');
  const today = day(nowIso());
  return {
    incidents: {
      total: incs.length,
      open: open.length,
      bySeverity: (['s1', 's2', 's3', 's4'] as const).map((s) => ({ severity: s, open: open.filter((i) => i.severity === s).length })),
      unclassified: open.filter((i) => !i.severity).length,
      reportedInPeriod: incs.filter((i) => inPeriod(i.reportedAt)).length,
      closedInPeriod: incs.filter((i) => inPeriod(i.closedAt)).length,
      containmentOverdue: open.filter((i) => i.status === 'containing' && i.containmentDueAt && new Date(i.containmentDueAt) < new Date()).length,
    },
    corrective: {
      total: corrective.length,
      open: corrective.filter((a) => ['open', 'declared_done', 'under_review'].includes(a.status)).length,
      overdue: corrective.filter((a) => a.status === 'open' && a.dueDate < today).length,
      closedVerified: corrective.filter((a) => a.status === 'closed').length,
    },
    obligations: {
      total: obligations.filter((o) => !['excluded_by_profile', 'not_in_force'].includes(o.status)).length,
      submitted: obligations.filter((o) => o.status === 'submitted').map((o) => ({ incidentCode: o.incidentCode, regime: REGIME_LABEL[o.regime] ?? o.regime, recipient: o.recipient, submittedAt: o.submittedAt, deadlineAt: o.deadlineAt })),
      notRequired: obligations.filter((o) => o.status === 'not_required').map((o) => ({ incidentCode: o.incidentCode, regime: REGIME_LABEL[o.regime] ?? o.regime, explanation: o.notRequiredRationale ?? o.explanation })),
      open: obligations.filter((o) => ['due', 'to_assess'].includes(o.status)).map((o) => ({ incidentCode: o.incidentCode, regime: REGIME_LABEL[o.regime] ?? o.regime, deadlineAt: o.deadlineAt })),
    },
  };
}

/** Azioni deliberate dal board (registro unico), per la sezione d'apertura del report. */
export function boardResolutionActions(tenantId: string) {
  return [...incDb.actions.values()]
    .filter((a) => a.tenantId === tenantId && a.originType === 'board_resolution' && a.status !== 'withdrawn')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((a) => ({
      id: a.id, code: a.code, originId: a.originId, title: a.title, ownerName: name(a.ownerId), verifierName: name(a.verifierId), originalDueDate: a.originalDueDate, dueDate: a.dueDate,
      status: a.status, statusLabel: ACTION_STATUS_LABEL[a.status] ?? a.status, verified: a.status === 'closed' && !!a.verifiedAt, verifiedAt: a.verifiedAt, postponements: a.postponements,
      overdue: a.status === 'open' && a.dueDate < day(nowIso()), createdAt: a.createdAt,
    }));
}

/** Azioni con origine un punto decisionale (per la pagina del punto). */
export function oversightActions(pointId: string) {
  return [...incDb.actions.values()]
    .filter((a) => a.originType === 'oversight' && a.originId === pointId)
    .map((a) => ({ id: a.id, code: a.code, title: a.title, status: a.status, statusLabel: ACTION_STATUS_LABEL[a.status] ?? a.status, ownerName: name(a.ownerId), dueDate: a.dueDate, kind: a.kind }));
}

export function resetIncidentDb() {
  seed();
}
seed();
onReset.push(resetIncidentDb);

/* ---------- Hook su /tasks/:id/decision e /tasks/:id/complete ---------- */

const INCIDENT_DECISIONS = ['rca', 'incident_closure', 'incident_not_incident', 'obligation_exclusion', 'containment_confirmation', 'containment_ratification', 'action_postponement', 'action_review', 'severity_downgrade'];

/**
 * Contratto 0.9.5 (SoD-RED-1): una decisione che riduce la tutela non la prende una parte in causa, anche se l'attività
 * è sua. Le decisioni che aumentano la tutela restano ammesse.
 */
const REDUCING: Record<string, { what: string; actions: string[] | 'all' }> = {
  incident_not_incident: { what: mt('Confermare che non è un incidente'), actions: ['approve'] },
  obligation_exclusion: { what: mt('Dichiarare non dovuta una comunicazione'), actions: ['approve'] },
  containment_confirmation: { what: mt('Confermare che il danno è sotto controllo'), actions: ['approve'] },
  containment_ratification: { what: mt('Revocare o alleggerire una misura urgente'), actions: ['reject', 'restrict_scope'] },
  severity_downgrade: { what: mt('Abbassare la gravità'), actions: ['approve'] },
  action_postponement: { what: mt('Rinviare un’azione'), actions: ['approve'] },
  action_review: { what: mt('Riesaminare un’azione'), actions: 'all' },
};
function reducingPartyBlock(t: MockTask, u: User, action: string, inc: Inc | undefined): Response | null {
  const d = t.detail;
  const r = REDUCING[d.category];
  if (!r || (r.actions !== 'all' && !r.actions.includes(action))) return null;
  const a = d.actionId ? incDb.actions.get(d.actionId) : undefined;
  let why: string | null = null;
  if (a && u.id === a.ownerId) why = mt('è responsabile dell’azione');
  else if (inc && !a && u.id === ownerOf(inc)) why = mt('è responsabile dell’impiego coinvolto');
  else if (inc && !a && u.id === inc.reporterId) why = mt('ha segnalato l’incidente');
  if (!why) return null;
  return fail(403, 'SEGREGATION_OF_DUTIES', mt('{what}: {why}, quindi è parte in causa e non decide. Decide un’altra persona.', { what: r.what, why }), { rule: 'SoD-RED-1', taskId: d.id, category: d.category, partyReason: why });
}

/** Effetti delle decisioni del presidio (AC.6). null = attività che non riguarda incidenti e azioni. */
export function incidentDecision(t: MockTask, u: User, action: string, rationale: string, extra: Record<string, unknown>): Response | null {
  const d = t.detail;
  if (!INCIDENT_DECISIONS.includes(d.category)) {
    if (extra.reasonCode !== undefined) return badField('reasonCode', mt('Il motivo codificato vale solo per la validazione dell’analisi'));
    if (extra.outcome !== undefined) return badField('outcome', mt('L’esito vale solo per il riesame di un’azione'));
    return null;
  }
  if (extra.reasonCode !== undefined && d.category !== 'rca') return badField('reasonCode', mt('Il motivo codificato vale solo per la validazione dell’analisi'));
  if (extra.outcome !== undefined && d.category !== 'action_review') return badField('outcome', mt('L’esito vale solo per il riesame di un’azione'));
  const inc = d.incidentId ? incDb.incidents.get(d.incidentId) : undefined;
  const red = reducingPartyBlock(t, u, action, inc);
  if (red) return red;
  // 0.9.7 (T-206, SoD-RED-2): chi decide una riduzione non sta sotto il livello fissato alla nascita dell'attività,
  // anche se l'attività gli è arrivata (per esempio assegnata a mano)
  const roles: string[] | undefined = d.deciderRoles;
  const redRule = REDUCING[d.category];
  if (roles?.length && redRule && (redRule.actions === 'all' || redRule.actions.includes(action)) && !roles.includes(u.role)) {
    const label = roles.map((x) => (x === 'board' ? mt('Vertice') : x === 'caio' ? 'CAIO' : x === 'compliance' ? 'Compliance' : x)).join(' o ');
    const why = mt('il ruolo è sotto il livello a cui la decisione era affidata ({label})', { label });
    return fail(403, 'SEGREGATION_OF_DUTIES', mt('{what}: {why}. Decide una persona ammessa dalla regola iniziale.', { what: redRule.what, why }), { rule: 'SoD-RED-2', taskId: d.id, category: d.category, why });
  }
  const respond = () => {
    closeTaskById(d.id, action);
    t.doneFor.add(u.id);
    return HttpResponse.json({ decision: { id: newId(), action, rationale, conditions: [], decidedBy: u.id, decidedAt: nowIso() }, task: { id: d.id, status: 'done', outcome: action }, waivedConditions: [], workflow: null });
  };

  if (d.category === 'rca' && inc?.rca) {
    if (u.id === inc.rca.authorId || u.id === ownerOf(inc) || u.id === inc.incidentManagerId) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi valida non può aver scritto l’analisi, seguire l’incidente o gestire il sistema'), { taskId: d.id });
    if (action === 'request_integration') {
      if (typeof extra.reasonCode !== 'string' || !REASONS.some((r) => r.code === extra.reasonCode)) return badField('reasonCode', mt('Indica il motivo del rinvio'));
      const code = extra.reasonCode;
      Object.assign(inc.rca, { status: 'returned', returnReason: code, returnRationale: rationale });
      inc.rca.versions = inc.rca.versions.map((v) => (v.version === inc.rca!.version ? { ...v, status: 'returned' } : v));
      addEvent(inc, u.id, 'incident.rca_returned', mt('Analisi rimandata all’autore: {v}', { v: RETURN_TEXT[code] }), rationale);
      const res = respond();
      inc.tasks.rcaWrite = makeTask(inc, { category: 'rca_write', title: mt('Rivedere l’analisi delle cause rimandata'), assigneeId: inc.rca.authorId, dueDate: day(plusD(nowIso(), 5)), note: `Motivo: ${RETURN_TEXT[code]}`, waitingFor: inc.validatorId ? [inc.validatorId] : [] });
      inc.tasks.rcaValidate = makeTask(inc, validationTaskOpts(inc));
      return res;
    }
    if (action === 'approve') {
      Object.assign(inc.rca, { status: 'validated', validatedAt: nowIso(), validatedBy: u.id });
      inc.rca.versions = inc.rca.versions.map((v) => (v.version === inc.rca!.version ? { ...v, status: 'validated' } : v));
      addEvent(inc, u.id, 'incident.rca_validated', mt('Analisi delle cause validata'), rationale);
      const res = respond();
      enterActions(inc);
      return res;
    }
  }
  if (d.category === 'incident_closure' && inc) {
    if (new Set([ownerOf(inc), inc.incidentManagerId, ...incActions(inc).map((a) => a.ownerId)]).has(u.id)) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi chiude non può aver gestito l’incidente né eseguito le azioni'), { taskId: d.id });
    const res = respond();
    if (action === 'approve') {
      inc.closedAt = nowIso();
      addEvent(inc, u.id, 'incident.closed', mt('Incidente chiuso dopo la verifica delle azioni'), rationale);
      setStatus(inc, 'closed');
    } else {
      addEvent(inc, u.id, 'incident.closure_returned', mt('Chiusura rimandata alle azioni'), rationale);
      enterActions(inc);
    }
    return res;
  }
  if (d.category === 'severity_downgrade' && inc) {
    const rev = inc.sevRevisions?.find((x) => x.taskId === d.id);
    if (!rev || rev.status !== 'pending_authorisation') return fail(409, 'INCIDENT_STATE_CHANGED', mt('La richiesta non è più in attesa'));
    if (action === 'approve' && inc.severity !== rev.from) return fail(409, 'INCIDENT_STATE_CHANGED', mt('La gravità è cambiata dopo la richiesta: la richiesta non vale più, va ripresentata'));
    const res = respond();
    if (action === 'approve') {
      rev.status = 'applied';
      const sv = computeSeverity({ harmLevel: rev.dims.harmLevel, extent: rev.dims.extent, reversibility: rev.dims.reversibility, seriousIncidentCandidate: rev.dims.sic as Json, personalDataBreach: rev.dims.pdb as Json, art26_5Risk: inc.art26_5Risk as Json })!;
      Object.assign(inc, { harmLevel: rev.dims.harmLevel, extent: rev.dims.extent, reversibility: rev.dims.reversibility, sic: rev.dims.sic, pdb: rev.dims.pdb, severity: rev.to, severityExplanation: sv.explanation });
      addEvent(inc, u.id, 'incident.severity_revised', mt('Gravità {v} → {v2} (autorizzata; i termini restano quelli della classificazione)', { v: SEVERITY_LABEL[rev.from], v2: SEVERITY_LABEL[rev.to] }), rationale);
    } else {
      rev.status = 'rejected';
      addEvent(inc, u.id, 'incident.severity_downgrade_rejected', mt('Gravità più bassa non autorizzata: resta {v}', { v: SEVERITY_LABEL[rev.from] }), rationale);
    }
    return res;
  }
  if (d.category === 'incident_not_incident' && inc) {
    if (t.assessedBy === u.id) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha proposto non può confermare'), { taskId: d.id });
    const res = respond();
    if (action === 'approve') {
      closeTaskById(inc.tasks.triage, 'cancelled');
      addEvent(inc, u.id, 'incident.classified_not_incident', mt('Confermato: non è un incidente'), rationale);
      setStatus(inc, 'not_an_incident');
    } else addEvent(inc, u.id, 'incident.not_incident_rejected', mt('È un incidente: la classificazione prosegue'), rationale);
    return res;
  }
  if (d.category === 'obligation_exclusion' && inc) {
    const o = inc.obligations.find((x) => x.pending?.taskId === d.id);
    if (!o) return fail(409, 'OBLIGATION_STATE_CHANGED', mt('La richiesta non è più in attesa'));
    if (o.pending!.proposedBy === u.id) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha proposto l’esclusione non può approvarla'), { taskId: d.id });
    if (action === 'approve') {
      Object.assign(o, { status: 'not_required', assessment: 'not_required', notRequiredRationale: o.pending!.rationale, approvedBy: u.id });
      addEvent(inc, u.id, 'obligation.not_required', mt('{v}: non dovuta (approvato)', { v: REGIME_LABEL[o.regime] }), rationale);
    } else addEvent(inc, u.id, 'obligation.exclusion_rejected', mt('{v}: l’esclusione è respinta, resta da fare', { v: REGIME_LABEL[o.regime] }), rationale);
    o.pending = null;
    const res = respond();
    refreshIncidentTasks(inc);
    return res;
  }
  if (d.category === 'containment_confirmation' && inc) {
    const c = inc.containments.find((x) => x.confirmTaskId === d.id);
    if (!c || c.confirmedBy) return fail(409, 'CONTAINMENT_STATE_CHANGED', mt('La misura non è più da confermare'));
    if (u.id === c.decidedBy) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha disposto la misura non può confermarla'), { taskId: d.id });
    const res = respond();
    if (action === 'approve') {
      Object.assign(c, { confirmedBy: u.id, confirmedAt: nowIso() });
      addEvent(inc, u.id, 'incident.containment_confirmed', mt('Contenimento confermato da una seconda persona'), rationale);
      afterContainment(inc);
    } else addEvent(inc, u.id, 'incident.containment_not_confirmed', mt('Serve una misura diversa'), rationale);
    return res;
  }
  if (d.category === 'containment_ratification' && inc) {
    const c = inc.containments.find((x) => x.ratifyTaskId === d.id);
    if (!c) return fail(409, 'CONTAINMENT_STATE_CHANGED', mt('La misura non è più da ratificare'));
    if (u.id === c.decidedBy) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha disposto la misura non può ratificarla'), { taskId: d.id });
    const res = respond();
    if (action === 'approve') Object.assign(c, { ratifiedBy: u.id, ratifiedAt: nowIso() });
    if (action === 'reject') Object.assign(c, { liftedAt: nowIso(), liftMode: 'lifted', liftRationale: rationale });
    addEvent(inc, u.id, `incident.containment_${action}`, action === 'approve' ? mt('Misura urgente ratificata dal CAIO') : action === 'reject' ? mt('Misura urgente revocata dal CAIO') : mt('Il CAIO chiede una misura più leggera'), rationale);
    return res;
  }
  if (d.category === 'action_postponement') {
    const a = d.actionId ? incDb.actions.get(d.actionId) : undefined;
    const p = a?.postponementsHistory.find((x) => x.taskId === d.id && x.status === 'pending');
    if (!a || !p) return fail(409, 'ACTION_STATE_CHANGED', mt('Il rinvio non è più in attesa'));
    if (u.id === a.ownerId) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi chiede il rinvio non può approvarlo'), { taskId: d.id });
    const res = respond();
    if (action === 'approve') {
      Object.assign(p, { status: 'approved', approvedBy: u.id, approvedAt: nowIso() });
      a.postponements += 1;
      a.dueDate = p.toDate;
      addEvent(a, u.id, 'action.postponed', mt('Rinvio concesso: nuova scadenza {date}', { date: fmtDay(p.toDate) }), rationale);
      syncActionTask(a);
    } else {
      p.status = 'rejected';
      addEvent(a, u.id, 'action.postponement_rejected', mt('Rinvio respinto: la scadenza resta'), rationale);
    }
    return res;
  }
  if (d.category === 'action_review') {
    const a = d.actionId ? incDb.actions.get(d.actionId) : undefined;
    if (!a || a.status !== 'under_review') return fail(409, 'ACTION_STATE_CHANGED', mt('L’azione non è più in riesame'));
    if (u.id === a.ownerId) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Il riesame non lo decide il responsabile dell’azione'), { taskId: d.id });
    const outcome = String(extra.outcome ?? '');
    if (!['reformulate', 'resource', 'withdraw'].includes(outcome)) return badField('outcome', mt('Indica l’esito del riesame'));
    if (outcome === 'resource' && (typeof extra.newDueDate !== 'string' || extra.newDueDate < day(nowIso()))) return badField('newDueDate', mt('Indica la nuova scadenza'));
    if (outcome === 'reformulate' && (String(extra.newTitle ?? '').trim().length < 5 || String(extra.newClosureCriterion ?? '').trim().length < 10)) return badField('newTitle', mt('Indica il nuovo titolo e il nuovo criterio'));
    const res = respond();
    if (outcome === 'resource') {
      a.status = 'open';
      a.dueDate = String(extra.newDueDate);
      addEvent(a, u.id, 'action.review_resource', mt('Riesame: più risorse, nuova scadenza {date}', { date: fmtDay(a.dueDate) }), rationale);
    } else {
      a.status = 'withdrawn';
      addEvent(a, u.id, 'action.withdrawn', outcome === 'withdraw' ? mt('Riesame: azione ritirata') : mt('Riesame: azione riformulata in una nuova'), rationale);
      if (outcome === 'reformulate') {
        const n = newAction({ tenantId: a.tenantId, originType: a.originType, originId: a.originId, systemId: a.systemId, title: String(extra.newTitle).trim(), kind: a.kind, addresses: a.addresses, addressesRef: a.addressesRef, ownerId: a.ownerId, dueDate: a.dueDate, closureCriterion: String(extra.newClosureCriterion).trim(), expectedEvidence: String(extra.newExpectedEvidence ?? a.expectedEvidence), createdBy: u.id, verifierId: a.verifierId, observationDays: a.observationDays, recurrenceOfId: a.id });
        incDb.actions.set(n.id, n);
        syncActionTask(n);
      }
    }
    syncActionTask(a);
    return res;
  }
  return null;
}

/** Prima del completamento: le decisioni del presidio non si «completano» (AC.12). */
export function incidentCompleteGuard(t: MockTask): Response | null {
  if (t.detail.module === 'incidents' && t.detail.kind === 'decision') return fail(409, 'DECISION_REQUIRED', mt('Questa attività è una decisione: scegli una delle decisioni previste'));
  if (['rca_write', 'action_todo', 'action_verification', 'incident_closure_overdue', 'incident_triage', 'incident_containment'].includes(t.detail.category)) {
    return fail(409, 'COMPLETE_FROM_OBJECT', mt('Questa attività si chiude da sola quando fai il passo nella pagina dell’incidente o dell’azione'));
  }
  return null;
}

/** Dopo il completamento di un'attività operativa del presidio (gate già verificato dal gestore comune). */
export function incidentCompleted(t: MockTask) {
  const inc = t.detail.incidentId ? incDb.incidents.get(t.detail.incidentId) : undefined;
  if (!inc) return;
  if (t.detail.category === 'incident_obligations' && inc.status === 'contained') enterAnalysis(inc);
  if (t.detail.category === 'incident_actions' && inc.status === 'actions') {
    setStatus(inc, 'closure_check');
    inc.closerId = pickCloser(inc);
    inc.tasks.closure = makeTask(inc, {
      kind: 'decision', category: 'incident_closure', title: mt('Verificare che le azioni abbiano funzionato e chiudere l’incidente'), summaryTitle: mt('Chiudere l’incidente su {systemOf}', { systemOf: systemOf(inc)?.listItem.name ?? '' }),
      assigneeId: inc.closerId, dueDate: day(plusD(nowIso(), 21)), allowedActions: ['approve', 'request_integration'],
      actionLabels: { approve: mt('Chiudi l’incidente'), request_integration: mt('Rimanda alle azioni') },
      consequenceIfIgnored: mt('Se non decidi, l’incidente resta aperto e conta come non chiuso nei termini.'), conditions: closureConditions(inc),
    });
  }
}

/* ---------- Notifiche e dashboard ---------- */

const readNotifications = new Map<string, string>();
onReset.push(() => readNotifications.clear());

function notificationsFor(u: User) {
  const extra = extraNotices
    .filter((n) => n.tenantId === u.tenantId && n.userId === u.id)
    .map((n) => ({ id: n.id, event: n.event, title: n.title, body: n.body, urgent: n.urgent, link: n.link, createdAt: n.createdAt, readAt: readNotifications.get(n.id) ?? null }));
  return [...extra, ...[...db.tasks.values()]
    // sorv-0.1.0: anche le attività della sorveglianza umana (l'allarme al titolare della sospensione è urgente)
    .filter((t) => t.tenantId === u.tenantId && t.detail.status === 'open' && t.detail.assigneeId === u.id && (t.detail.module === 'incidents' || (['oversight', 'assurance'].includes(t.detail.module) && activeModules(u.tenantId).includes(t.detail.module))))
    .map((t) => {
      const id = `n-${t.detail.id}`;
      return {
        id, event: 'task.assigned', title: mt('Hai un’attività: {title}{v}', { title: t.detail.title, v: t.detail.context ? ` (${t.detail.context.replace(/^(Incidente|Incident) /, '')})` : '' }), body: null,
        urgent: t.detail.category === 'oversight_alarm' || (!!t.detail.dueAt && new Date(t.detail.dueAt).getTime() - Date.now() < 24 * 3_600_000),
        link: t.detail.actionId ? { kind: 'action', id: t.detail.actionId } : { kind: 'task', id: t.detail.id },
        createdAt: t.detail.createdAt, readAt: readNotifications.get(id) ?? null,
      };
    })]
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/** Blocco `incidents` di GET /dashboard (AC.10); null a presidio spento. */
export function incidentsDashboard(u: User) {
  if (!isOn(u)) return null;
  const all = [...incDb.incidents.values()].filter((i) => i.tenantId === u.tenantId);
  const open = all.filter((i) => !['closed', 'not_an_incident'].includes(i.status));
  const by = (s: string | null) => open.filter((i) => i.severity === s).length;
  const dues = open.map((i) => (i.status === 'triage' ? i.triageDueAt : i.status === 'containing' ? i.containmentDueAt : null)).filter((x): x is string => !!x).sort();
  return {
    open: open.length, bySeverity: { s1: by('s1'), s2: by('s2'), s3: by('s3'), s4: by('s4'), unclassified: by(null) },
    containmentOverdue: open.filter((i) => i.status === 'containing' && i.containmentDueAt && new Date(i.containmentDueAt) < new Date()).length,
    nextDeadlineAt: dues[0] ?? null, doubtfulCases: all.filter((i) => i.status === 'not_an_incident').length,
    times: { detectionMedianHours: 2, containmentMedianHours: 5, closureMedianDays: 26, sample: 2 },
    indicators: [
      { code: 'I-INC-2', label: mt('Tempo di contenimento (mediana)'), numerator: 2, denominator: 2, value: 5, unit: 'ore', period: mt('anno 2026 fino a oggi'), rulesVersion: 'incident-metrics-1.0.0', note: null },
      { code: 'I-INC-4', label: mt('Contenimenti nei termini'), numerator: 2, denominator: 2, value: 100, unit: '%', period: mt('anno 2026 fino a oggi'), rulesVersion: 'incident-metrics-1.0.0', note: mt('termini dalla gravità al triage') },
    ],
    signals: [],
  };
}

/* ---------- Rotte ---------- */

/** Letture: funzionano anche a presidio spento, in sola lettura (modifiche dopo la prima stesura, punto 1). */
function reader(request: Request): User | Response {
  const u = auth(request);
  return u ?? unauthorized();
}
function guard(request: Request): User | Response {
  const u = auth(request);
  if (!u) return unauthorized();
  if (!isOn(u)) return inactive();
  return u;
}
const incFor = (u: User, id: string) => {
  const inc = incDb.incidents.get(id);
  return inc && inc.tenantId === u.tenantId && visible(inc, u) ? inc : undefined;
};
function actVisible(a: Act, u: User) {
  if (a.tenantId !== u.tenantId) return false;
  if (a.ownerId === u.id || a.verifierId === u.id) return true;
  const inc = a.originId ? incDb.incidents.get(a.originId) : undefined;
  return inc ? canSeeFull(inc, u) : ['caio', 'compliance', 'auditor'].includes(u.role);
}
const actFor = (u: User, id: string) => {
  const a = incDb.actions.get(id);
  return a && actVisible(a, u) ? a : undefined;
};
const isoOk = (v: unknown) => typeof v === 'string' && !Number.isNaN(new Date(v).getTime());
const activeUser = (tid: string, id: unknown) => (typeof id === 'string' ? USERS.find((x) => x.id === id && x.tenantId === tid) ?? null : null);
const firstExtra = (b: Record<string, unknown>, allowed: string[]) => {
  const x = extraKeys(b, allowed);
  return x.length ? badField(x[0], mt('Campo non previsto')) : null;
};

export const incidentHandlers = [
  // GET /people (modifica 13): persone del tenant con chi sarebbe rifiutato e perché
  http.get(`${API}/people`, ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const url = new URL(request.url);
    const purpose = url.searchParams.get('purpose');
    if (!['action_owner', 'action_verifier', 'incident_manager', 'obligation_owner', 'system_owner'].includes(String(purpose))) return badField('purpose', mt('Scopo non valido'));
    // 0.10.2: impiego di un altro tenant → 404
    const sysId = url.searchParams.get('systemId');
    if (purpose === 'system_owner' && sysId && db.systems.get(sysId)?.tenantId !== u.tenantId) return notFound();
    const actionId = url.searchParams.get('actionId');
    const act = actionId ? actFor(u, actionId) : undefined;
    if (actionId && !act) return notFound();
    const inc = act?.originId ? incDb.incidents.get(act.originId) : url.searchParams.get('incidentId') ? incDb.incidents.get(String(url.searchParams.get('incidentId'))) : undefined;
    const ownerId = act?.ownerId ?? url.searchParams.get('ownerId');
    const items = tenantUsers(u.tenantId).map((x) => {
      let reason: string | null = null;
      if (purpose === 'action_owner' && ['auditor', 'board'].includes(x.role)) reason = mt('Auditor e board non sono responsabili di azioni');
      if (purpose === 'action_verifier') {
        if (!['caio', 'compliance', 'security', 'auditor'].includes(x.role)) reason = mt('Verificano le azioni CAIO, Compliance, Security o Auditor');
        else if (ownerId && x.id === ownerId) reason = mt('È chi esegue l’azione');
        else if (inc && x.id === inc.incidentManagerId) reason = mt('Segue l’incidente da cui nasce l’azione');
      }
      // 0.10.2: mai un auditor (il mock non segue le squadre delle verifiche aperte sull'impiego)
      if (purpose === 'system_owner' && x.role === 'auditor') reason = mt('Un auditor non può essere responsabile di impieghi');
      if (purpose === 'obligation_owner' && !['caio', 'compliance', 'security'].includes(x.role)) reason = mt('Le comunicazioni le inviano CAIO, Compliance o Security');
      // 0.7.1: seguono un incidente CAIO, Compliance, Security e i responsabili di sistema
      if (purpose === 'incident_manager' && !['caio', 'compliance', 'security', 'system_owner'].includes(x.role)) reason = mt('Segue un incidente il CAIO, Compliance, Security o un responsabile di sistema');
      return { id: x.id, name: x.name, role: x.role, roles: [x.role], jobTitle: x.jobTitle, excluded: !!reason, excludedReason: reason };
    });
    return HttpResponse.json({ items });
  }),

  // Notifiche in app (AC.8): nel mock nascono dalle attività aperte assegnate a chi guarda
  http.get(`${API}/notifications`, ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const items = notificationsFor(u);
    return HttpResponse.json({ items, unreadCount: items.filter((n) => !n.readAt).length, nextBefore: null });
  }),
  /**
   * 0.9.8 · POST /reductions/reopen: riapre il tetto delle proposte su un oggetto. CAIO non parte in causa; il vertice
   * solo se nessun CAIO è ammesso; mai chi ha proposto (SoD-RED-3). Una volta ogni 30 giorni (0.9.9, 409 REOPEN_LIMIT).
   */
  http.post(`${API}/reductions/reopen`, async ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['taskId', 'rationale']);
    if (ex) return ex;
    if (typeof b.rationale !== 'string' || b.rationale.trim().length < 20) return badField('rationale', mt('La motivazione deve avere almeno 20 caratteri'));
    const t = db.tasks.get(String(b.taskId));
    const inc = t && t.tenantId === u.tenantId && t.detail.incidentId ? incDb.incidents.get(String(t.detail.incidentId)) : undefined;
    if (!t || !inc || t.detail.category !== 'severity_downgrade') return notFound();
    const proposers = new Set((inc.sevRevisions ?? []).filter((r) => r.taskId).map((r) => r.requestedBy));
    if (proposers.has(u.id) || t.assessedBy === u.id) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha proposto la riduzione non riapre le proposte.'), { rule: 'SoD-RED-3' });
    const caios = tenantUsers(u.tenantId).filter((x) => x.role === 'caio' && isActiveUser(x.id) && !proposers.has(x.id));
    if (!(u.role === 'caio' || (u.role === 'board' && caios.length === 0))) return fail(403, 'FORBIDDEN', mt('Riapre le proposte il CAIO non parte in causa (il vertice solo se nessun CAIO è ammesso).'));
    if (inc.reopenedAt && Date.now() - new Date(inc.reopenedAt).getTime() < 30 * 86_400_000) {
      return fail(409, 'REOPEN_LIMIT', mt('Le proposte su questo oggetto sono già state riaperte negli ultimi 30 giorni.'), { category: 'severity_downgrade', lastReopenedAt: inc.reopenedAt, reopenableAt: new Date(new Date(inc.reopenedAt).getTime() + 30 * 86_400_000).toISOString(), windowDays: 30 });
    }
    inc.reopenedAt = nowIso();
    addEvent(inc, u.id, 'decision.reduction_reopened', mt('Proposte di gravità più bassa riaperte: il conteggio riparte da zero'), b.rationale.trim());
    return HttpResponse.json({ reopeningId: newId(), category: 'severity_downgrade', reopenedAt: inc.reopenedAt });
  }),

  http.post(`${API}/notifications/read-all`, ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const items = notificationsFor(u).filter((n) => !n.readAt);
    for (const n of items) readNotifications.set(n.id, nowIso());
    return HttpResponse.json({ updated: items.length });
  }),
  http.post(`${API}/notifications/:id/read`, ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const n = notificationsFor(u).find((x) => x.id === params.id);
    if (!n) return notFound();
    readNotifications.set(n.id, readNotifications.get(n.id) ?? nowIso());
    return HttpResponse.json({ id: n.id, readAt: readNotifications.get(n.id) });
  }),

  http.post(`${API}/incidents/:id/closure-overdue`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const inc = incFor(u, String(params.id));
    if (!inc) return notFound();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['reason', 'expectedDate']);
    if (ex) return ex;
    if (!(u.id === inc.incidentManagerId || u.role === 'caio')) return fail(403, 'FORBIDDEN', mt('Lo indica chi segue l’incidente o il CAIO'));
    if (!inc.closureDueAt || new Date(inc.closureDueAt) > new Date() || inc.closedAt) return fail(409, 'INCIDENT_STATE_CHANGED', mt('Il termine di chiusura non è superato'));
    if (String(b.reason ?? '').trim().length < 10) return badField('reason', mt('Scrivi il motivo'));
    if (typeof b.expectedDate !== 'string' || b.expectedDate < day(nowIso())) return badField('expectedDate', mt('Indica una data futura'));
    inc.closureOverdue = { reason: String(b.reason).trim(), expectedDate: b.expectedDate, at: nowIso() };
    addEvent(inc, u.id, 'incident.closure_overdue_explained', mt('Termine di chiusura superato: nuova data prevista {date}', { date: fmtDay(b.expectedDate) }), String(b.reason).trim());
    return HttpResponse.json({ incident: detailView(inc, u) });
  }),

  http.get(`${API}/incidents`, ({ request }) => {
    const u = reader(request);
    if (u instanceof Response) return u;
    const url = new URL(request.url);
    const status = url.searchParams.get('status') ?? 'open';
    let list = [...incDb.incidents.values()].filter((i) => i.tenantId === u.tenantId && visible(i, u));
    list = list.filter((i) =>
      status === 'all' ? true : status === 'closed' ? i.status === 'closed' : status === 'doubtful' ? i.status === 'not_an_incident' : !['closed', 'not_an_incident'].includes(i.status),
    );
    if (url.searchParams.get('mine') === 'true') list = list.filter((i) => !['system_owner', null].includes(myRole(i, u)));
    const sevQ = url.searchParams.get('severity');
    if (sevQ) list = list.filter((i) => i.severity === sevQ);
    const sysQ = url.searchParams.get('systemId');
    if (sysQ) list = list.filter((i) => i.systemId === sysQ);
    const rank = (i: Inc) => (i.severity ? Number(i.severity[1]) : 0);
    const due = (i: Inc) => String(i.status === 'triage' ? i.triageDueAt : i.status === 'containing' ? i.containmentDueAt : i.closureDueAt ?? '9999');
    list.sort((a, b) => rank(a) - rank(b) || due(a).localeCompare(due(b)));
    return HttpResponse.json({ items: list.map((i) => listView(i, u)), nextBefore: null });
  }),

  http.post(`${API}/incidents`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['systemId', 'title', 'whatHappened', 'detectedAt', 'firstEffectAt', 'firstEffectEstimated', 'becameAwareAt', 'detectedBy', 'urgencyHint']);
    if (ex) return ex;
    const sys = typeof b.systemId === 'string' ? db.systems.get(b.systemId) : undefined;
    if (!sys || sys.tenantId !== u.tenantId) return badField('systemId', mt('Sistema non valido'));
    const title = typeof b.title === 'string' ? b.title.trim() : '';
    if (title.length < 1 || title.length > 200) return badField('title', mt('Il titolo è obbligatorio (fino a 200 caratteri)'));
    const what = typeof b.whatHappened === 'string' ? b.whatHappened.trim() : '';
    if (what.length < 10 || what.length > 5000) return badField('whatHappened', mt('Descrivi che cosa è successo'));
    if (!isoOk(b.detectedAt)) return badField('detectedAt', mt('Data non valida'));
    const now = nowIso();
    const detected = new Date(String(b.detectedAt)).toISOString();
    if (detected > now) return badField('detectedAt', mt('La data non può essere nel futuro'));
    const aware = b.becameAwareAt && isoOk(b.becameAwareAt) ? new Date(String(b.becameAwareAt)).toISOString() : detected;
    if (aware < detected || aware > now) return badField('becameAwareAt', mt('Ordine delle date non valido'));
    if (b.firstEffectAt && (!isoOk(b.firstEffectAt) || new Date(String(b.firstEffectAt)).toISOString() > detected)) return badField('firstEffectAt', mt('L’inizio non può essere dopo la scoperta'));
    if (!['yes', 'no', 'unknown'].includes(String(b.urgencyHint))) return badField('urgencyHint', mt('Risposta non valida'));
    if (!DETECTED_LABEL[String(b.detectedBy)]) return badField('detectedBy', mt('Valore non valido'));
    incDb.seqInc[u.tenantId] = (incDb.seqInc[u.tenantId] ?? 0) + 1;
    const triager = pickTriager(u.tenantId, sys.listItem.ownerId);
    const a26 = art26(sys.listItem.id);
    const inc = emptyInc({
      id: newId(), tenantId: u.tenantId, code: `INC-2026-${String(incDb.seqInc[u.tenantId]).padStart(3, '0')}`, systemId: sys.listItem.id,
      title, whatHappened: what, reporterId: u.id, detectedAt: detected, reportedAt: now, becameAwareAt: aware,
      firstEffectAt: b.firstEffectAt ? new Date(String(b.firstEffectAt)).toISOString() : null, firstEffectEstimated: b.firstEffectEstimated === true,
      detectedBy: String(b.detectedBy), urgencyHint: String(b.urgencyHint), triageAssigneeId: triager,
      triageDueAt: plusH(now, DEFAULT_POLICY.triageHours[String(b.urgencyHint)] ?? 8), art26_5Relevant: a26.relevant, art26_5InForceFrom: a26.inForceFrom,
    });
    addEvent(inc, u.id, 'incident.reported', mt('Problema segnalato'));
    incDb.incidents.set(inc.id, inc);
    inc.tasks.triage = makeTask(inc, { category: 'incident_triage', title: mt('Classificare la gravità e nominare il responsabile dell’incidente'), assigneeId: triager, dueAt: inc.triageDueAt, waitingFor: [u.id] });
    return HttpResponse.json({ incident: detailView(inc, u), workflowId: `wf-${inc.id}` }, { status: 201 });
  }),

  http.get(`${API}/incidents/:id`, ({ request, params }) => {
    const u = reader(request);
    if (u instanceof Response) return u;
    const inc = incFor(u, String(params.id));
    if (!inc) return notFound();
    if (!canSeeFull(inc, u) && ['procurement', 'hr'].includes(u.role)) return notFound();
    const v = detailView(inc, u);
    if (!canSeeFull(inc, u)) return HttpResponse.json({ ...v, whatHappened: '', containments: [], allowedActions: [] });
    return HttpResponse.json(v);
  }),

  http.get(`${API}/incidents/:id/timeline`, ({ request, params }) => {
    const u = reader(request);
    if (u instanceof Response) return u;
    const inc = incFor(u, String(params.id));
    if (!inc || !canSeeFull(inc, u)) return notFound();
    tick(inc);
    const kindOf = (a: string) => (['task.reminder', 'obligation.deadline_warning'].includes(a) ? 'reminder' : /overdue/.test(a) ? 'overdue' : /escalated/.test(a) ? 'escalation' : null);
    return HttpResponse.json({ items: [...inc.events].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)).map(({ occurredAt, actorName, action, summary }) => ({ occurredAt, actorName, action, kind: kindOf(action), summary })) });
  }),

  http.post(`${API}/incidents/:id/triage`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const inc = incFor(u, String(params.id));
    if (!inc) return notFound();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['family', 'harmLevel', 'extent', 'reversibility', 'seriousIncidentCandidate', 'personalDataBreach', 'breachHighRisk', 'art26_5Risk', 'incidentManagerId', 'vendorInvolved', 'firstEffectAt', 'firstEffectEstimated', 'rationale']);
    if (ex) return ex;
    if (!['security', 'compliance', 'caio'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Il tuo ruolo non può classificare incidenti'));
    if (u.id === ownerOf(inc)) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi classifica non può essere il responsabile del sistema'));
    if (inc.status !== 'triage') return fail(409, 'INCIDENT_STATE_CHANGED', mt('L’incidente non è più da classificare'));
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    const dims = ['harmLevel', 'extent', 'reversibility'].map((k) => Number(b[k]));
    if (dims.some((x) => !Number.isInteger(x) || x < 1 || x > 4)) return badField('harmLevel', mt('Rispondi alle tre domande'));
    if (!FAMILY_LABEL[String(b.family)]) return badField('family', mt('Indica il tipo di problema'));
    const three = ['yes', 'no', 'to_assess'];
    if (!three.includes(String(b.seriousIncidentCandidate))) return badField('seriousIncidentCandidate', mt('Risposta mancante'));
    if (!three.includes(String(b.personalDataBreach))) return badField('personalDataBreach', mt('Risposta mancante'));
    if (b.personalDataBreach === 'yes' && !three.includes(String(b.breachHighRisk))) return badField('breachHighRisk', mt('Risposta mancante'));
    if (b.personalDataBreach !== 'yes' && b.breachHighRisk !== undefined) return badField('breachHighRisk', mt('Domanda non pertinente'));
    if (inc.art26_5Relevant && !['yes', 'no'].includes(String(b.art26_5Risk))) return badField('art26_5Risk', mt('Risposta mancante'));
    if (!inc.art26_5Relevant && b.art26_5Risk !== undefined) return badField('art26_5Risk', mt('Domanda non pertinente per questo sistema'));
    const mgr = activeUser(u.tenantId, b.incidentManagerId);
    if (!mgr) return badField('incidentManagerId', mt('Indica chi segue l’incidente'));
    const sevRes = computeSeverity({ harmLevel: dims[0], extent: dims[1], reversibility: dims[2], seriousIncidentCandidate: b.seriousIncidentCandidate as Json, personalDataBreach: b.personalDataBreach as Json, art26_5Risk: (b.art26_5Risk ?? null) as Json })!;
    const now = nowIso();
    Object.assign(inc, {
      family: b.family, harmLevel: dims[0], extent: dims[1], reversibility: dims[2], severity: sevRes.value, severityAtTriage: sevRes.value, severityExplanation: sevRes.explanation,
      sic: b.seriousIncidentCandidate, pdb: b.personalDataBreach, bhr: b.personalDataBreach === 'yes' ? b.breachHighRisk : null, art26_5Risk: b.art26_5Risk ?? null, vendorInvolved: b.vendorInvolved === true,
      classifierId: u.id, incidentManagerId: mgr.id, triagedAt: now,
      containmentDueAt: DEFAULT_POLICY.containmentHours[sevRes.value] ? plusH(inc.detectedAt, DEFAULT_POLICY.containmentHours[sevRes.value]!) : null,
      closureDueAt: plusD(inc.detectedAt, DEFAULT_POLICY.closureDays[sevRes.value]),
    });
    inc.obligations = buildObligations(inc);
    addEvent(inc, u.id, 'incident.triaged', mt('Classificato {v}; responsabile {name}', { v: SEVERITY_LABEL[sevRes.value], name: mgr.name }), String(b.rationale).trim());
    if (sevRes.value === 's1' || sevRes.value === 's2') addEvent(inc, null, 'incident.escalated', mt('CAIO informato ({name})', { name: name(caioOf(inc.tenantId)) }));
    if (sevRes.value === 's1') addEvent(inc, null, 'incident.board_information', mt('Board informato ({name})', { name: name(tenantUsers(inc.tenantId).find((x) => x.role === 'board')?.id ?? null) }));
    closeTaskById(inc.tasks.triage);
    setStatus(inc, 'containing');
    if (sevRes.value === 's4') {
      inc.containedAt = now;
      afterContainment(inc);
    } else {
      inc.tasks.containment = makeTask(inc, { category: 'incident_containment', title: mt('Limitare il danno con una misura proporzionata'), assigneeId: mgr.id, dueAt: inc.containmentDueAt });
    }
    return HttpResponse.json({ incident: detailView(inc, u), obligations: inc.obligations.map((o) => obligationView(o, u, inc)) });
  }),

  http.post(`${API}/incidents/:id/not-an-incident`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const inc = incFor(u, String(params.id));
    if (!inc) return notFound();
    const b = await body(request);
    if (!b || extraKeys(b, ['rationale']).length || !validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    if (inc.status !== 'triage') return fail(409, 'INCIDENT_STATE_CHANGED', mt('Si può proporre solo durante la classificazione'));
    if (!['security', 'compliance', 'caio'].includes(u.role) || u.id === ownerOf(inc)) return fail(403, 'FORBIDDEN', mt('Può proporlo solo chi può classificare'));
    const okConfirmer = (x: { id: string; role: string }, role: string) => x.id !== u.id && x.role === role && x.id !== ownerOf(inc) && x.id !== inc.reporterId && isActiveUser(x.id);
    const confirmer = tenantUsers(u.tenantId).find((x) => okConfirmer(x, 'compliance')) ?? tenantUsers(u.tenantId).find((x) => okConfirmer(x, 'caio'));
    if (!confirmer) {
      // 0.9.6: nessuno può confermare → la proposta decade subito; resta un incidente e la classificazione prosegue
      addEvent(inc, u.id, 'decision.lapsed_no_decider', mt('«Non è un incidente» non approvato: manca chi può decidere. La classificazione prosegue.'), String(b.rationale).trim());
      return HttpResponse.json({ taskId: null, lapsed: true, lapseOutcome: mt('non approvata: manca chi può decidere') }, { status: 202 });
    }
    const taskId = makeTask(inc, { kind: 'decision', category: 'incident_not_incident', title: mt('Confermare che non è un incidente'), assigneeId: confirmer?.id ?? null, allowedActions: ['approve', 'reject'], actionLabels: { approve: mt('Confermo: non è un incidente'), reject: mt('È un incidente: prosegui') }, note: mt('Proposta di {name}: {v}', { name: u.name, v: String(b.rationale).trim() }), assessedBy: u.id, dueDate: day(plusD(nowIso(), 2)) });
    inc.tasks.notIncident = taskId;
    addEvent(inc, u.id, 'incident.not_incident_proposed', mt('Proposto: non è un incidente (serve la conferma di un’altra persona)'), String(b.rationale).trim());
    return HttpResponse.json({ taskId }, { status: 202 });
  }),

  /**
   * AC.2 · revisione della gravità. Più alta (o uguale): vale subito (200). Più bassa: riduzione della tutela → 202 con
   * la decisione `severity_downgrade` per chi non è parte in causa; nessuno ammesso → decade subito (`lapsed: true`).
   * 0.9.7 (T-207): già decaduta e ancora nessuno → 409 NO_DECIDER; 3 non approvate in 30 giorni → 409 REDUCTION_REPEAT_LIMIT.
   */
  http.post(`${API}/incidents/:id/severity-revisions`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const inc = incFor(u, String(params.id));
    if (!inc) return notFound();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['harmLevel', 'extent', 'reversibility', 'seriousIncidentCandidate', 'personalDataBreach', 'rationale']);
    if (ex) return ex;
    if (!OPEN_AFTER_TRIAGE.includes(inc.status) || !inc.severity) return fail(409, 'INCIDENT_STATE_CHANGED', mt('La gravità si rivede dopo la classificazione e prima della chiusura'));
    if (!allowedFor(inc, u).includes('revise_severity')) return fail(403, 'FORBIDDEN', mt('Rivedono la gravità il classificatore, il responsabile dell’incidente, il CAIO, Compliance o Security'));
    const dims = ['harmLevel', 'extent', 'reversibility'].map((k) => Number(b[k]));
    if (dims.some((x) => !Number.isInteger(x) || x < 1 || x > 4)) return badField('harmLevel', mt('Rispondi alle tre domande'));
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    const three = ['yes', 'no', 'to_assess'];
    const sic = b.seriousIncidentCandidate === undefined ? inc.sic : String(b.seriousIncidentCandidate);
    const pdb = b.personalDataBreach === undefined ? inc.pdb : String(b.personalDataBreach);
    if ((sic && !three.includes(sic)) || (pdb && !three.includes(pdb))) return badField('seriousIncidentCandidate', mt('Risposta non valida'));
    const to = computeSeverity({ harmLevel: dims[0], extent: dims[1], reversibility: dims[2], seriousIncidentCandidate: sic as Json, personalDataBreach: pdb as Json, art26_5Risk: inc.art26_5Risk as Json })!;
    const from = inc.severity;
    const rationale = String(b.rationale).trim();
    inc.sevRevisions ??= [];
    // T-109: una nuova revisione supera la richiesta più bassa ancora in attesa
    for (const r of inc.sevRevisions.filter((x) => x.status === 'pending_authorisation')) {
      r.status = 'superseded';
      const t = r.taskId ? db.tasks.get(r.taskId) : undefined;
      if (t && t.detail.status === 'open') Object.assign(t.detail, { status: 'cancelled', outcome: 'superseded', completedAt: nowIso() });
      addEvent(inc, u.id, 'incident.severity_downgrade_superseded', mt('La richiesta di gravità più bassa non vale più: è stata chiesta una nuova revisione'));
    }
    const rev: SevRev = { id: newId(), from, to: to.value, dims: { harmLevel: dims[0], extent: dims[1], reversibility: dims[2], sic: sic ?? null, pdb: pdb ?? null }, rationale, requestedBy: u.id, status: 'applied', taskId: null, createdAt: nowIso() };
    const apply = () => {
      Object.assign(inc, { harmLevel: rev.dims.harmLevel, extent: rev.dims.extent, reversibility: rev.dims.reversibility, sic: rev.dims.sic, pdb: rev.dims.pdb, severity: rev.to, severityExplanation: to.explanation });
    };
    if (SEV_RANK[to.value] >= SEV_RANK[from]) {
      inc.sevRevisions.push(rev);
      apply();
      addEvent(inc, u.id, 'incident.severity_revised', mt('Gravità {v} → {v2} (i termini restano quelli della classificazione)', { v: SEVERITY_LABEL[from], v2: SEVERITY_LABEL[to.value] }), rationale);
      if (SEV_RANK[to.value] > SEV_RANK[from] && (to.value === 's1' || to.value === 's2')) addEvent(inc, null, 'incident.escalated', mt('Gravità salita: informato il CAIO ({name})', { name: name(caioOf(inc.tenantId)) }));
      return HttpResponse.json({ revision: { id: rev.id, fromSeverity: from, toSeverity: rev.to, status: 'applied' }, incident: detailView(inc, u) });
    }
    // gravità più bassa: chi decide, con le regole di T-206 e T-207
    const pick = severityDecider(inc, u);
    const since = Date.now() - REPEAT_WINDOW_DAYS * 86_400_000;
    if (!pick.id && inc.sevRevisions.some((r) => r.status === 'lapsed')) {
      return fail(409, 'NO_DECIDER', mt('Non c’è nessuno che possa deciderla: {why}. La stessa proposta è già decaduta per questo motivo; si potrà ripresentare quando ci sarà {need}. Nel frattempo vale ciò che c’era prima.', { why: pick.why, need: pick.need }), { category: 'severity_downgrade', lapsedTaskId: inc.sevRevisions.find((r) => r.status === 'lapsed')?.taskId ?? null, need: pick.need });
    }
    const from0 = Math.max(since, inc.reopenedAt ? new Date(inc.reopenedAt).getTime() : 0);
    const refusedRevs = inc.sevRevisions.filter((r) => r.to !== undefined && ['rejected', 'lapsed', 'superseded'].includes(r.status) && SEV_RANK[r.to] < SEV_RANK[r.from] && new Date(r.createdAt).getTime() >= from0);
    const refused = refusedRevs.length;
    if (refused >= REPEAT_CAP) {
      addEvent(inc, u.id, 'decision.reduction_insistence', mt('Gravità più bassa proposta {refused} volte in {REPEAT_WINDOW_DAYS} giorni senza approvazione: informato il vertice', { refused, REPEAT_WINDOW_DAYS }));
      // 0.9.8: senza vertice l'insistenza va al CAIO
      const boards = tenantUsers(inc.tenantId).filter((x) => x.role === 'board' && isActiveUser(x.id));
      pushNotice({ tenantId: inc.tenantId, userIds: (boards.length ? boards : tenantUsers(inc.tenantId).filter((x) => x.role === 'caio' && isActiveUser(x.id))).map((x) => x.id), event: 'decision.reduction_insistence', title: mt('Proposte ripetute di ridurre la tutela sullo stesso oggetto ({refused} non approvate in {REPEAT_WINDOW_DAYS} giorni)', { refused, REPEAT_WINDOW_DAYS }), link: { kind: 'incident', id: inc.id }, key: `insist:${inc.id}:${day(nowIso())}` });
      return fail(409, 'REDUCTION_REPEAT_LIMIT', mt('Questa riduzione è già stata proposta {refused} volte negli ultimi {REPEAT_WINDOW_DAYS} giorni senza essere approvata: non si ripropone ancora. Vale ciò che c’era prima; il vertice è informato. Chi governa può riaprire le proposte con un motivo.', { refused, REPEAT_WINDOW_DAYS }), { category: 'severity_downgrade', count: refused, windowDays: REPEAT_WINDOW_DAYS, lastTaskId: [...refusedRevs].reverse().find((r) => r.taskId)?.taskId ?? null });
    }
    rev.status = 'pending_authorisation';
    inc.sevRevisions.push(rev);
    const taskId = makeTask(inc, {
      kind: 'decision', category: 'severity_downgrade', title: mt('Autorizzare la gravità più bassa ({v} → {v2})', { v: SEVERITY_LABEL[from], v2: SEVERITY_LABEL[to.value] }),
      summaryTitle: mt('Gravità più bassa per l’incidente su {systemOf}', { systemOf: systemOf(inc)?.listItem.name ?? '' }),
      assigneeId: pick.id, allowedActions: ['approve', 'reject'], actionLabels: { approve: mt('Autorizza la gravità più bassa'), reject: mt('Mantieni la gravità') },
      assessedBy: u.id, dueAt: plusH(nowIso(), 24), consequenceIfIgnored: mt('Se non decidi, resta la gravità più alta e i suoi termini.'),
      facts: [{ label: mt('Chiesta da'), value: u.name }, { label: mt('Da → a'), value: `${SEVERITY_LABEL[from]} → ${SEVERITY_LABEL[to.value]}` }, { label: mt('Motivazione'), value: rationale }, ...(pick.roles[0] === 'board' || (pick.id && roleOf(pick.id) === 'board') ? [{ label: mt('Decide il vertice come riserva'), value: mt('Nessuna persona ordinaria ammessa: {v}', { v: pick.roles[0] === 'board' ? mt('la richiesta viene dal CAIO') : mt('il CAIO ha legami con l’incidente') }), raw: 'board_fallback' }] : [])],
    });
    const task = db.tasks.get(taskId)!;
    task.detail.deciderRoles = pick.roles[0] === 'board' ? ['board'] : ['caio', 'board'];
    rev.taskId = taskId;
    addEvent(inc, u.id, 'incident.severity_downgrade_requested', mt('Chiesto di abbassare la gravità da {v} a {v2}: decide {name}', { v: SEVERITY_LABEL[from], v2: SEVERITY_LABEL[to.value], name: name(pick.id) ?? mt('un’altra persona') }), rationale);
    if (!pick.id) {
      // 0.9.6 (T-205): nessuno può decidere → la richiesta decade subito, resta la gravità più alta
      rev.status = 'lapsed';
      Object.assign(task.detail, { status: 'cancelled', outcome: 'lapsed_no_decider', outcomeRationale: mt('Non approvata: manca chi può decidere. Resta la gravità più alta, con i suoi termini.'), completedAt: nowIso() });
      addEvent(inc, u.id, 'decision.lapsed_no_decider', mt('Gravità più bassa non approvata: manca chi può decidere. Resta la gravità più alta, con i suoi termini.'));
      pushNotice({ tenantId: inc.tenantId, userIds: tenantUsers(inc.tenantId).filter((x) => ['caio', 'board'].includes(x.role) && isActiveUser(x.id)).map((x) => x.id), event: 'decision.lapsed_no_decider', title: mt('Una proposta è decaduta: nessuno poteva deciderla'), body: mt('Resta la gravità più alta, con i suoi termini.'), urgent: true, link: { kind: 'incident', id: inc.id }, key: `lapse:severity_downgrade:${inc.id}` });
      return HttpResponse.json({ revision: { id: rev.id, fromSeverity: from, toSeverity: rev.to, status: 'lapsed' }, taskId, lapsed: true, lapseOutcome: mt('non approvata: manca chi può decidere') }, { status: 202 });
    }
    return HttpResponse.json({ revision: { id: rev.id, fromSeverity: from, toSeverity: rev.to, status: 'pending_authorisation', taskId }, taskId }, { status: 202 });
  }),

  http.post(`${API}/incidents/:id/containments`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const inc = incFor(u, String(params.id));
    if (!inc) return notFound();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['level', 'description', 'proportionalityRationale', 'appliedAt', 'urgent', 'preservationConfirmed']);
    if (ex) return ex;
    const level = String(b.level);
    if (!['none', 'c0', 'c1', 'c2', 'c3', 'c4', 'c5'].includes(level)) return badField('level', mt('Livello non valido'));
    if (!['containing', 'contained', 'analysis', 'actions'].includes(inc.status)) return fail(409, 'INCIDENT_STATE_CHANGED', mt('In questa fase non si aggiungono misure'));
    if (!(u.id === inc.incidentManagerId || ['caio', 'security'].includes(u.role))) return fail(403, 'FORBIDDEN', mt('Può disporre misure il responsabile dell’incidente, Security o il CAIO'));
    if (inc.art26_5Risk === 'yes' && level !== 'c4') return fail(409, 'ART26_5_SUSPENSION_REQUIRED', mt('Con rischio nell’uso conforme l’unica misura ammessa è la sospensione'));
    if (levelRank(level) >= 3 && u.role !== 'caio' && b.urgent !== true) return fail(403, 'FORBIDDEN', mt('Le misure forti le dispone il CAIO, o gli altri in urgenza'));
    if (level === 'none' && inc.severity !== 's4') return badField('level', mt('Serve una misura per questa gravità'));
    const desc = typeof b.description === 'string' ? b.description.trim() : '';
    const why = typeof b.proportionalityRationale === 'string' ? b.proportionalityRationale.trim() : '';
    if (desc.length < 10) return badField('description', mt('Descrivi che cosa fate concretamente'));
    if (why.length < 10) return badField('proportionalityRationale', mt('Spiega perché basta questa misura'));
    const li = systemOf(inc)?.listItem;
    const aia73 = li?.aiActCategory === 'high_risk' && (li?.aiActRoles ?? []).includes('provider') && (inc.sic === 'yes' || inc.sic === 'to_assess');
    if (aia73 && b.preservationConfirmed !== true) return fail(409, 'PRESERVATION_REQUIRED', mt('Prima di modificare il sistema conserva log e configurazione'));
    const appliedAt = isoOk(b.appliedAt) ? new Date(String(b.appliedAt)).toISOString() : nowIso();
    const c = cont({ level, description: desc, proportionalityRationale: why, appliedAt, decidedBy: u.id, urgent: levelRank(level) >= 3 && u.role !== 'caio' });
    inc.containments.push(c);
    addEvent(inc, u.id, 'incident.containment_applied', mt('Misura «{level}» applicata', { level: levelText(level) }), why);
    if (needsSecond(inc) && inc.status === 'containing') {
      for (const old of inc.containments) if (old !== c && old.confirmTaskId) closeTaskById(old.confirmTaskId, 'superseded');
      c.confirmTaskId = makeTask(inc, { kind: 'decision', category: 'containment_confirmation', title: mt('Confermare che il danno è sotto controllo'), assigneeId: pickConfirmer(inc, u.id), dueAt: plusH(nowIso(), 4), allowedActions: ['approve', 'request_integration'], actionLabels: { approve: mt('Confermo: il danno è sotto controllo'), request_integration: mt('Serve una misura diversa') }, assessedBy: u.id });
    }
    if (c.urgent) c.ratifyTaskId = makeTask(inc, { kind: 'decision', category: 'containment_ratification', title: mt('Ratificare la misura urgente «{level}»', { level: levelText(level) }), assigneeId: caioOf(inc.tenantId), dueAt: plusH(appliedAt, 24), allowedActions: ['approve', 'restrict_scope', 'reject'], actionLabels: { approve: mt('Ratifica'), restrict_scope: mt('Sostituisci con una misura più leggera'), reject: mt('Revoca') }, assessedBy: u.id });
    afterContainment(inc);
    return HttpResponse.json({ containment: containmentView(c), incident: detailView(inc, u) }, { status: 201 });
  }),

  http.post(`${API}/incidents/:id/contained`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const inc = incFor(u, String(params.id));
    if (!inc) return notFound();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['containedAt', 'rationale']);
    if (ex) return ex;
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    if (inc.status !== 'containing') return fail(409, 'INCIDENT_STATE_CHANGED', mt('Non è in contenimento'));
    if (!(u.id === inc.incidentManagerId || ['caio', 'security'].includes(u.role))) return fail(403, 'FORBIDDEN', mt('Operazione non consentita'));
    if (u.id === ownerOf(inc)) return redPartyBlock(inc, mt('dichiarare il danno sotto controllo'));
    if (!hasMinMeasure(inc)) return fail(409, 'GATE_NOT_SATISFIED', mt('Manca una misura del livello minimo'), { unmet: [{ key: 'min_level', label: mt('Misura almeno del livello minimo richiesto dalla gravità'), detail: null }] });
    const at = isoOk(b.containedAt) ? new Date(String(b.containedAt)).toISOString() : nowIso();
    if (at > nowIso() || at < inc.detectedAt) return badField('containedAt', mt('Orario non valido'));
    inc.containedAt = at;
    addEvent(inc, u.id, 'incident.contained', mt('Danno sotto controllo'), String(b.rationale).trim());
    afterContainment(inc);
    return HttpResponse.json({ incident: detailView(inc, u) });
  }),

  http.post(`${API}/incidents/:id/containments/:cid/confirm`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const inc = incFor(u, String(params.id));
    const c = inc?.containments.find((x) => x.id === params.cid);
    if (!inc || !c) return notFound();
    const b = await body(request);
    if (!b || extraKeys(b, ['rationale']).length || !validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    if (u.id === c.decidedBy) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha disposto la misura non può confermarla'));
    if (!['caio', 'security'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Conferma il CAIO o Security'));
    if (c.confirmedBy) return fail(409, 'CONTAINMENT_STATE_CHANGED', mt('Già confermata'));
    Object.assign(c, { confirmedBy: u.id, confirmedAt: nowIso() });
    closeTaskById(c.confirmTaskId, 'approve');
    addEvent(inc, u.id, 'incident.containment_confirmed', mt('Contenimento confermato da una seconda persona'), String(b.rationale).trim());
    afterContainment(inc);
    return HttpResponse.json({ containment: containmentView(c), incident: detailView(inc, u) });
  }),

  http.post(`${API}/incidents/:id/containments/:cid/lift`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const inc = incFor(u, String(params.id));
    const c = inc?.containments.find((x) => x.id === params.cid);
    if (!inc || !c) return notFound();
    const b = await body(request);
    if (!b || extraKeys(b, ['mode', 'rationale', 'acceptRisk']).length || !['lifted', 'made_permanent'].includes(String(b.mode))) return badField('mode', mt('Corpo non valido'));
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    if (!(u.id === inc.incidentManagerId || ['caio', 'security'].includes(u.role))) return fail(403, 'FORBIDDEN', mt('Operazione non consentita'));
    if (b.mode === 'lifted' && u.id === ownerOf(inc)) return redPartyBlock(inc, mt('revocare una misura'));
    if (inc.rca?.status !== 'validated' && !(u.role === 'caio' && b.acceptRisk === true)) return fail(409, 'RCA_NOT_VALIDATED', mt('Si revoca solo dopo la validazione dell’analisi'));
    if (c.liftedAt) return fail(409, 'CONTAINMENT_STATE_CHANGED', mt('Già revocata'));
    Object.assign(c, { liftedAt: nowIso(), liftMode: String(b.mode), liftRationale: String(b.rationale).trim() });
    addEvent(inc, u.id, 'incident.containment_lifted', b.mode === 'lifted' ? mt('Misura revocata') : mt('Misura resa permanente'), String(b.rationale).trim());
    refreshIncidentTasks(inc);
    return HttpResponse.json({ containment: containmentView(c), incident: detailView(inc, u) });
  }),

  http.get(`${API}/incidents/:id/obligations`, ({ request, params }) => {
    const u = reader(request);
    if (u instanceof Response) return u;
    const inc = incFor(u, String(params.id));
    if (!inc || !canSeeFull(inc, u)) return notFound();
    const rank = (o: Obl) => (['to_assess', 'due'].includes(o.status) ? 0 : 1);
    const items = [...inc.obligations].sort((a, b) => rank(a) - rank(b) || String(a.deadlineAt ?? '9').localeCompare(String(b.deadlineAt ?? '9')));
    return HttpResponse.json({ items: items.map((o) => obligationView(o, u, inc)), notice: NOTICE });
  }),

  http.patch(`${API}/notification-obligations/:id`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const inc = [...incDb.incidents.values()].find((i) => i.tenantId === u.tenantId && i.obligations.some((o) => o.id === params.id));
    const o = inc?.obligations.find((x) => x.id === params.id);
    if (!inc || !o) return notFound();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['assessment', 'ownerId', 'recipient', 'rationale']);
    if (ex) return ex;
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    if (!(['compliance', 'caio'].includes(u.role) || (u.role === 'security' && o.regime.startsWith('aia')))) return fail(403, 'FORBIDDEN', mt('Il tuo ruolo non valuta questa comunicazione'));
    if (['excluded_by_profile', 'not_in_force'].includes(o.status)) return fail(409, 'OBLIGATION_STATE_CHANGED', mt('Questa comunicazione non si può più valutare'));
    // 0.9.6: una seconda esclusione con la prima in attesa resta bloccata; «dovuta» invece chiude la proposta
    if (o.pending && b.assessment !== 'required') return fail(409, 'OBLIGATION_STATE_CHANGED', mt('C’è già una proposta di esclusione in attesa'));
    if (b.assessment === 'required') {
      if (o.pending) {
        const byProposer = o.pending.proposedBy === u.id;
        closeTaskById(o.pending.taskId, byProposer ? 'withdrawn' : 'superseded');
        addEvent(inc, u.id, 'obligation.exclusion_superseded', mt('{v}: {v2}, la comunicazione è dovuta', { v: REGIME_LABEL[o.regime], v2: byProposer ? mt('proposta di esclusione ritirata') : mt('proposta di esclusione superata') }));
        o.pending = null;
      }
      const owner = activeUser(u.tenantId, b.ownerId);
      if (!owner) return badField('ownerId', mt('Indica chi la invia'));
      Object.assign(o, { assessment: 'required', status: 'due', ownerId: owner.id, recipient: typeof b.recipient === 'string' ? b.recipient : o.recipient });
      addEvent(inc, u.id, 'obligation.assessed', mt('{v}: dovuta, la invia {name}', { v: REGIME_LABEL[o.regime], name: owner.name }), String(b.rationale).trim());
      refreshIncidentTasks(inc);
      return HttpResponse.json({ obligation: obligationView(o, u, inc) });
    }
    if (b.assessment === 'not_required') {
      const approver = tenantUsers(u.tenantId).find((x) => x.id !== u.id && x.role === 'compliance' && x.id !== ownerOf(inc) && x.id !== inc.reporterId && isActiveUser(x.id)) ?? tenantUsers(u.tenantId).find((x) => x.id !== u.id && x.role === 'caio' && x.id !== ownerOf(inc) && x.id !== inc.reporterId && isActiveUser(x.id));
      if (!approver) {
        // 0.9.6: nessuno può decidere → la proposta decade subito, la comunicazione resta dovuta
        const lapsedId = makeTask(inc, { kind: 'decision', category: 'obligation_exclusion', title: mt('Approvare: «{v}» non è dovuta', { v: REGIME_LABEL[o.regime] }), assigneeId: null, allowedActions: [], assessedBy: u.id, obligationId: o.id });
        const t = db.tasks.get(lapsedId)!;
        Object.assign(t.detail, { status: 'cancelled', outcome: 'lapsed_no_decider', outcomeRationale: mt('Non approvata: manca chi può decidere. La comunicazione resta dovuta.'), completedAt: nowIso() });
        addEvent(inc, u.id, 'decision.lapsed_no_decider', mt('{v}: esclusione non approvata, manca chi può decidere. Resta dovuta.', { v: REGIME_LABEL[o.regime] }));
        return HttpResponse.json({ obligation: obligationView(o, u, inc), approvalTaskId: lapsedId, lapsed: true, lapseOutcome: mt('non approvata: manca chi può decidere') }, { status: 202 });
      }
      const taskId = makeTask(inc, { kind: 'decision', category: 'obligation_exclusion', title: mt('Approvare: «{v}» non è dovuta', { v: REGIME_LABEL[o.regime] }), assigneeId: approver?.id ?? null, allowedActions: ['approve', 'reject'], actionLabels: { approve: mt('Confermo: non è dovuta'), reject: mt('È dovuta') }, note: mt('Motivazione di {name}: {v}', { name: u.name, v: String(b.rationale).trim() }), assessedBy: u.id, dueAt: o.deadlineAt ?? plusH(nowIso(), 24), obligationId: o.id });
      o.pending = { taskId, proposedBy: u.id, rationale: String(b.rationale).trim() };
      addEvent(inc, u.id, 'obligation.exclusion_proposed', mt('{v}: proposta come non dovuta (serve l’approvazione di {v2})', { v: REGIME_LABEL[o.regime], v2: approver?.name ?? mt('un’altra persona') }), String(b.rationale).trim());
      return HttpResponse.json({ obligation: obligationView(o, u, inc), approvalTaskId: taskId }, { status: 202 });
    }
    return badField('assessment', mt('Valutazione non valida'));
  }),

  http.post(`${API}/notification-obligations/:id/submit`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const inc = [...incDb.incidents.values()].find((i) => i.tenantId === u.tenantId && i.obligations.some((o) => o.id === params.id));
    const o = inc?.obligations.find((x) => x.id === params.id);
    if (!inc || !o) return notFound();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['submittedAt', 'recipient', 'channel', 'reference', 'factsEstablished', 'factsProbable', 'unknowns']);
    if (ex) return ex;
    if (!(['compliance', 'caio'].includes(u.role) || (u.role === 'security' && o.regime.startsWith('aia')))) return fail(403, 'FORBIDDEN', mt('Il tuo ruolo non registra questa comunicazione'));
    if (!isoOk(b.submittedAt) || new Date(String(b.submittedAt)).toISOString() > nowIso() || new Date(String(b.submittedAt)) < new Date(o.clockStartAt)) return badField('submittedAt', mt('Data di invio non valida'));
    if (!String(b.recipient ?? '').trim()) return badField('recipient', mt('Indica il destinatario'));
    if (!String(b.channel ?? '').trim()) return badField('channel', mt('Indica il canale'));
    if (String(b.factsEstablished ?? '').trim().length < 10) return badField('factsEstablished', mt('Scrivi i fatti accertati'));
    if (['excluded_by_profile', 'not_in_force', 'submitted'].includes(o.status)) return fail(409, 'OBLIGATION_STATE_CHANGED', mt('Questa comunicazione non è da inviare'));
    if (o.pending) {
      // 0.9.6: inviare chiude da sé la proposta di esclusione
      closeTaskById(o.pending.taskId, 'superseded');
      addEvent(inc, u.id, 'obligation.exclusion_superseded', mt('{v}: proposta di esclusione superata dall’invio', { v: REGIME_LABEL[o.regime] }));
      o.pending = null;
    }
    Object.assign(o, { status: 'submitted', assessment: 'required', submittedAt: new Date(String(b.submittedAt)).toISOString(), recipient: String(b.recipient), channel: String(b.channel), reference: b.reference ? String(b.reference) : null, factsEstablished: String(b.factsEstablished), factsProbable: b.factsProbable ? String(b.factsProbable) : null, unknowns: b.unknowns ? String(b.unknowns) : null, ownerId: o.ownerId ?? u.id });
    addEvent(inc, u.id, 'obligation.submitted', mt('{v}: inviata a {recipient}', { v: REGIME_LABEL[o.regime], recipient: o.recipient }));
    refreshIncidentTasks(inc);
    return HttpResponse.json({ obligation: obligationView(o, u, inc) });
  }),

  http.get(`${API}/incidents/:id/rca`, ({ request, params }) => {
    const u = reader(request);
    if (u instanceof Response) return u;
    const inc = incFor(u, String(params.id));
    if (!inc || !canSeeFull(inc, u) || !inc.rca) return notFound();
    return HttpResponse.json(rcaView(inc, u));
  }),

  http.put(`${API}/incidents/:id/rca`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const inc = incFor(u, String(params.id));
    if (!inc || !inc.rca) return notFound();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['causeText', 'rootCauses', 'detectionText', 'detectionGaps', 'lateContainmentCause', 'vendorInvolved', 'vendorNote']);
    if (ex) return ex;
    if (inc.status !== 'analysis') return fail(409, 'INCIDENT_STATE_CHANGED', mt('L’incidente non è in analisi'));
    if (u.id !== inc.rca.authorId) return fail(403, 'FORBIDDEN', mt('Scrive l’analisi solo il responsabile dell’incidente'));
    if (!['draft', 'returned'].includes(inc.rca.status)) return fail(409, 'RCA_LOCKED', mt('L’analisi è già stata inviata'));
    const r = inc.rca;
    const used = new Set([...r.rootCauses, ...r.detectionGaps].map((x) => x.id));
    const gen = (p: string) => {
      let n = 1;
      while (used.has(`${p}-${n}`)) n += 1;
      used.add(`${p}-${n}`);
      return `${p}-${n}`;
    };
    r.causeText = String(b.causeText ?? '').slice(0, 5000);
    r.detectionText = String(b.detectionText ?? '').slice(0, 5000);
    r.rootCauses = (Array.isArray(b.rootCauses) ? b.rootCauses : []).filter((x: Json) => x && String(x.text ?? '').trim()).map((x: Json) => ({ id: typeof x.id === 'string' && x.id ? x.id : gen('c'), text: String(x.text).trim(), canAct: x.canAct !== false }));
    r.detectionGaps = (Array.isArray(b.detectionGaps) ? b.detectionGaps : []).filter((x: Json) => x && String(x.text ?? '').trim()).map((x: Json) => ({ id: typeof x.id === 'string' && x.id ? x.id : gen('g'), text: String(x.text).trim() }));
    r.lateContainmentCause = b.lateContainmentCause ? String(b.lateContainmentCause) : null;
    r.vendorInvolved = b.vendorInvolved === true;
    r.vendorNote = b.vendorNote ? String(b.vendorNote) : null;
    refreshIncidentTasks(inc);
    return HttpResponse.json(rcaView(inc, u));
  }),

  http.post(`${API}/incidents/:id/rca/submit`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const inc = incFor(u, String(params.id));
    if (!inc || !inc.rca) return notFound();
    const r = inc.rca;
    if (inc.status !== 'analysis') return fail(409, 'INCIDENT_STATE_CHANGED', mt('L’incidente non è in analisi'));
    if (u.id !== r.authorId) return fail(403, 'FORBIDDEN', mt('Invia l’analisi solo chi la scrive'));
    if (!['draft', 'returned'].includes(r.status)) return fail(409, 'RCA_LOCKED', mt('L’analisi è già stata inviata'));
    const missing = missingRca(inc);
    if (missing.length) return fail(409, 'RCA_INCOMPLETE', missingSentence(missing), { missing });
    Object.assign(r, { status: 'submitted', version: r.version + 1, submittedAt: nowIso() });
    r.versions.push({ version: r.version, submittedAt: r.submittedAt, status: 'submitted' });
    addEvent(inc, u.id, 'incident.rca_submitted', mt('Analisi delle cause inviata (versione {version})', { version: r.version }));
    closeTaskById(inc.tasks.rcaWrite);
    if (!openTask(inc.tasks.rcaValidate)) {
      inc.validatorId = inc.validatorId ?? pickValidator(inc);
      inc.tasks.rcaValidate = makeTask(inc, validationTaskOpts(inc));
    }
    refreshIncidentTasks(inc);
    return HttpResponse.json(rcaView(inc, u));
  }),

  /* ---------- Azioni (AC.5): leggibili anche a presidio spento ---------- */

  http.get(`${API}/actions`, ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const url = new URL(request.url);
    const filter = url.searchParams.get('filter') ?? 'all';
    const today = day(nowIso());
    let list = [...incDb.actions.values()].filter((a) => actVisible(a, u));
    // 0.9.9: anche le azioni in cui un'attività aperta aspetta te (rilievo da decidere, riesame) e quelle di cui sei il verificatore nominato
    if (filter === 'mine') {
      const waitingOnMe = new Set([...db.tasks.values()].filter((t) => t.detail.status === 'open' && t.detail.assigneeId === u.id && (t.detail as Json).actionId).map((t) => String((t.detail as Json).actionId)));
      list = list.filter((a) => a.ownerId === u.id || waitingOnMe.has(a.id) || (a.status === 'declared_done' && a.verifierId === u.id));
    }
    else if (filter === 'to_verify') list = list.filter((a) => a.status === 'declared_done' && actionAllowed(a, u).includes('verify'));
    else if (filter === 'overdue') list = list.filter((a) => a.status === 'open' && a.dueDate < today);
    for (const k of ['systemId', 'status'] as const) {
      const v = url.searchParams.get(k);
      if (v) list = list.filter((a) => a[k] === v);
    }
    const origin = url.searchParams.get('origin');
    if (origin) list = list.filter((a) => a.originType === origin);
    const extra = [...url.searchParams.keys()].filter((k) => !['filter', 'origin', 'originId', 'systemId', 'status', 'limit', 'before'].includes(k));
    if (extra.length) return badField(extra[0], mt('Parametro non previsto'));
    const originId = url.searchParams.get('originId');
    if (originId) {
      if (!incFor(u, originId)) return notFound();
      list = list.filter((a) => a.originId === originId);
    }
    list.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    return HttpResponse.json({ items: list.map(actionListView), nextBefore: null });
  }),

  http.post(`${API}/actions`, async ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['originType', 'originId', 'kind', 'addresses', 'addressesRef', 'title', 'description', 'ownerId', 'dueDate', 'closureCriterion', 'expectedEvidence', 'verifierId']);
    if (ex) return ex;
    let inc: Inc | undefined;
    if (b.originType === 'incident') {
      if (!isOn(u)) return inactive();
      inc = typeof b.originId === 'string' ? incFor(u, b.originId) : undefined;
      if (!inc) return badField('originId', mt('Origine non valida'));
      if (!(u.id === inc.incidentManagerId || u.role === 'caio')) return fail(403, 'FORBIDDEN', mt('Crea le azioni chi segue l’incidente o il CAIO'));
      if (!(inc.status === 'actions' || (inc.status === 'analysis' && inc.rca?.status === 'validated'))) return fail(409, 'ORIGIN_CLOSED', mt('L’incidente non è nella fase delle azioni'));
      if (!['cause', 'detection_gap'].includes(String(b.addresses))) return badField('addresses', mt('Indica che cosa corregge'));
      const ids = (b.addresses === 'cause' ? inc.rca?.rootCauses : inc.rca?.detectionGaps)?.map((x) => x.id) ?? [];
      if (!ids.includes(String(b.addressesRef))) return badField('addressesRef', mt('Causa o lacuna inesistente'));
    } else if (b.originType === 'other') {
      if (!['caio', 'compliance'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Solo CAIO e Compliance'));
    } else return badField('originType', mt('Origine non valida'));
    if (!KIND_LABEL[String(b.kind)]) return badField('kind', mt('Tipo non valido'));
    const owner = activeUser(u.tenantId, b.ownerId);
    if (!owner) return badField('ownerId', mt('Indica una persona responsabile'));
    const title = String(b.title ?? '').trim();
    if (title.length < 5 || title.length > 200) return badField('title', mt('Scrivi che cosa va fatto'));
    if (typeof b.dueDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.dueDate) || b.dueDate < day(nowIso())) return badField('dueDate', mt('La scadenza non può essere nel passato'));
    if (String(b.closureCriterion ?? '').trim().length < 10) return badField('closureCriterion', mt('Scrivi come si capisce che ha funzionato'));
    if (String(b.expectedEvidence ?? '').trim().length < 5) return badField('expectedEvidence', mt('Indica quale prova mostrerai'));
    if (b.verifierId !== undefined && !activeUser(u.tenantId, b.verifierId)) return badField('verifierId', mt('Verificatore non valido'));
    if (b.verifierId && b.verifierId === b.ownerId) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi verifica non può essere il responsabile dell’azione'), { field: 'verifierId', rule: 'SoD-VER-1', partyReason: mt('è responsabile dell’azione') });
    if (typeof b.verifierId === 'string' && userById(b.verifierId)?.role === 'auditor') return fail(400, 'AUDITOR_NOT_ASSIGNABLE', mt('Un auditor verifica solo le azioni nate dai rilievi'), { field: 'verifierId', userId: b.verifierId, rule: 'SoD-AUD-6', duty: 'verification' });
    if (typeof b.verifierId === 'string' && inc && (b.verifierId === inc.incidentManagerId || b.verifierId === ownerOf(inc))) {
      const why = b.verifierId === inc.incidentManagerId ? mt('segue l’incidente da cui nasce l’azione') : mt('è responsabile dell’impiego');
      return fail(403, 'SEGREGATION_OF_DUTIES', mt('{name} {why}: è parte in causa e non verifica l’esito.', { name: name(b.verifierId), why }), { field: 'verifierId', rule: 'SoD-VER-1', userId: b.verifierId, partyReason: why });
    }
    const a = newAction({
      tenantId: u.tenantId, originType: String(b.originType), originId: inc?.id ?? null, systemId: inc?.systemId ?? null, title, description: b.description ? String(b.description) : null,
      kind: String(b.kind), addresses: b.addresses ? String(b.addresses) : null, addressesRef: b.addressesRef ? String(b.addressesRef) : null, ownerId: owner.id, dueDate: String(b.dueDate),
      closureCriterion: String(b.closureCriterion).trim(), expectedEvidence: String(b.expectedEvidence).trim(), verifierId: typeof b.verifierId === 'string' ? b.verifierId : null,
      observationDays: inc ? DEFAULT_POLICY.observationDays[sevOf(inc)] : 0, createdBy: u.id,
    });
    addEvent(a, u.id, 'action.created', mt('Azione creata: responsabile {name}, entro il {date}', { name: owner.name, date: fmtDay(a.dueDate) }));
    incDb.actions.set(a.id, a);
    syncActionTask(a);
    if (inc) {
      addEvent(inc, u.id, 'action.created', mt('Azione {code} creata: «{title}»', { code: a.code, title: a.title }));
      refreshIncidentTasks(inc);
    }
    return HttpResponse.json({ action: actionDetailView(a, u) }, { status: 201 });
  }),

  http.get(`${API}/actions/:id`, ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const a = actFor(u, String(params.id));
    if (!a) return notFound();
    if (a.status === 'open' && a.dueDate < day(nowIso())) addEvent(a, null, 'task.overdue', mt('Scadenza superata: sollecito a {name}', { name: name(a.ownerId) }), null, `overdue:${a.dueDate}`);
    return HttpResponse.json(actionDetailView(a, u));
  }),

  http.patch(`${API}/actions/:id`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const a = actFor(u, String(params.id));
    if (!a) return notFound();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    if (['closureCriterion', 'dueDate', 'originType', 'originId', 'originalDueDate'].some((k) => k in b)) return fail(409, 'CLOSURE_CRITERION_LOCKED', mt('Criterio di chiusura, scadenza e origine non si modificano'));
    const ex = firstExtra(b, ['title', 'description', 'ownerId', 'verifierId', 'rationale']);
    if (ex) return ex;
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    if (!actionAllowed(a, u).includes('edit')) {
      if (dutyKindOf(a) === 'early_verification') {
        const gov = USERS.filter((y) => y.tenantId === a.tenantId && isActiveUser(y.id) && (y.id === a.ownerId || (y.role === 'caio' && !verifyParties(a).has(y.id))));
        return fail(403, 'SEGREGATION_OF_DUTIES', mt('La verifica anticipata la modificano solo l’auditor che la conduce o chi governa'), { rule: 'SoD-AUD-10', actionId: a.id, deciders: peopleOf(gov) });
      }
      return fail(403, 'FORBIDDEN', mt('Modifica le azioni chi segue l’incidente o il CAIO'));
    }
    if (typeof b.verifierId === 'string') {
      const v = activeUser(u.tenantId, b.verifierId);
      if (!v) return badField('verifierId', mt('Verificatore non valido'));
      const refused = nominationRefusal(a, v.id);
      if (refused) return refused;
      a.verifierId = v.id;
      addEvent(a, u.id, 'action.updated', mt('Verificherà {name}', { name: v.name }), String(b.rationale).trim());
      syncActionTask(a);
    }
    if (typeof b.title === 'string') {
      if (a.proofs.length) return fail(409, 'ACTION_STATE_CHANGED', mt('Il titolo si corregge solo prima della prima prova'));
      a.title = b.title.trim();
    }
    return HttpResponse.json(actionDetailView(a, u));
  }),

  http.post(`${API}/actions/:id/proofs`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const a = actFor(u, String(params.id));
    if (!a) return notFound();
    if (!(u.id === a.ownerId || u.role === 'caio')) return fail(403, 'FORBIDDEN', mt('Allega le prove il responsabile dell’azione'));
    if (a.status !== 'open' && a.status !== 'under_review') return fail(409, 'ACTION_STATE_CHANGED', mt('L’azione non è aperta'));
    let file: File | null = null;
    let note: string | null = null;
    try {
      const form = await request.formData();
      const f = form.get('file');
      file = f instanceof File ? f : null;
      const n = form.get('note');
      note = typeof n === 'string' ? n : null;
    } catch {
      file = null;
    }
    if (!file) return badField('file', mt('Manca il file'));
    if (file.size > 25 * 1024 * 1024) return fail(413, 'FILE_TOO_LARGE', mt('File troppo grande'));
    const fname = file.name || 'prova';
    const sha = Array.from({ length: 64 }, (_, i) => '0123456789abcdef'[(fname.charCodeAt(i % fname.length) + i) % 16]).join('');
    const p = { documentId: newId(), filename: fname, sha256: sha, mimeType: file.type || 'application/octet-stream', sizeBytes: file.size, uploadedBy: u.id, uploadedAt: nowIso(), note };
    a.proofs.push(p);
    addEvent(a, u.id, 'action.proof_attached', mt('Prova allegata: {fname}', { fname }));
    return HttpResponse.json({ documentId: p.documentId, sha256: p.sha256, filename: p.filename }, { status: 201 });
  }),

  http.get(`${API}/actions/:id/proofs/:doc/file`, ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const a = actFor(u, String(params.id));
    const p = a?.proofs.find((x) => x.documentId === params.doc);
    if (!a || !p) return notFound();
    return new HttpResponse(mt('Prova simulata: {filename}', { filename: p.filename }), { headers: { 'Content-Type': 'text/plain', 'Content-Disposition': `attachment; filename="${p.filename}"` } });
  }),

  http.post(`${API}/actions/:id/declare-done`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const a = actFor(u, String(params.id));
    if (!a) return notFound();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['rationale', 'verifierId']);
    if (ex) return ex;
    if (!validRationale(b.rationale)) return badField('rationale', mt('La nota deve avere almeno 10 caratteri'));
    if (u.id !== a.ownerId) return fail(403, 'FORBIDDEN', mt('Dichiara eseguita solo il responsabile'));
    if (a.status !== 'open' && a.status !== 'under_review') return fail(409, 'ACTION_STATE_CHANGED', mt('L’azione non è aperta'));
    // 0.9.6: dichiarare eseguita chiude il riesame o il rinvio in attesa (superati)
    {
      let closed = 0;
      for (const t of db.tasks.values()) {
        const d = t.detail;
        if (d.status === 'open' && ['action_review', 'action_postponement'].includes(d.category) && (d.actionId === a.id || d.subjectId === a.id)) { closeTaskById(d.id, 'superseded'); closed += 1; }
      }
      for (const p of a.postponementsHistory) if (p.status === 'pending') p.status = 'superseded';
      if (closed || a.status === 'under_review') addEvent(a, u.id, 'action.reduction_superseded', mt('Rinvio o riesame superato: l’azione è stata dichiarata eseguita'));
      if (a.status === 'under_review') a.status = 'open';
    }
    if (!a.proofs.length) return fail(409, 'PROOF_REQUIRED', mt('Serve almeno una prova'));
    if (a.originType === 'audit_finding' && a.verifiedAt && !a.proofs.some((p) => new Date(p.uploadedAt).getTime() > new Date(a.verifiedAt!).getTime())) {
      return fail(409, 'PROOF_REQUIRED', mt('La verifica del {date} non ha chiuso il rilievo: allega una prova nuova di quanto hai fatto dopo, poi dichiara eseguita l’azione', { date: fmtDay(a.verifiedAt) }));
    }
    const verifier = typeof b.verifierId === 'string' ? b.verifierId : a.verifierId;
    if (!verifier || !activeUser(u.tenantId, verifier)) return badField('verifierId', mt('Indica chi verifica'));
    if (a.originType === 'audit_finding' && activeUser(u.tenantId, verifier)?.role !== 'auditor') return badField('verifierId', mt('La chiusura di un rilievo la verifica un auditor'));
    {
      // chi dichiara eseguita diventa parte in causa: il controllo si fa come dopo la dichiarazione
      const after = { ...a, declaredDoneBy: u.id } as Act;
      const refused = nominationRefusal(after, verifier);
      if (refused) return refused;
    }
    Object.assign(a, { status: 'declared_done', declaredDoneAt: nowIso(), declaredDoneBy: u.id, doneNote: String(b.rationale).trim(), verifierId: verifier });
    addEvent(a, u.id, 'action.declared_done', mt('Dichiarata eseguita; verificherà {name}', { name: name(verifier) }), String(b.rationale).trim());
    syncActionTask(a);
    const inc = a.originId ? incDb.incidents.get(a.originId) : undefined;
    if (inc) refreshIncidentTasks(inc);
    return HttpResponse.json({ action: actionDetailView(a, u) });
  }),

  http.post(`${API}/actions/:id/verify`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const a = actFor(u, String(params.id));
    if (!a) return notFound();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['outcome', 'rationale', 'newDueDate']);
    if (ex) return ex;
    const outcome = String(b.outcome);
    if (!OUTCOME_LABEL[outcome]) return badField('outcome', mt('Esito non valido'));
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    if (u.role === 'auditor' && dutyKindOf(a) === 'operational') return fail(403, 'SEGREGATION_OF_DUTIES', mt('Un auditor verifica solo le azioni nate dai rilievi'), { rule: 'SoD-AUD-6' });
    if (!(['caio', 'compliance', 'security', 'auditor', 'board'].includes(u.role) || a.verifierId === u.id)) return fail(403, 'FORBIDDEN', mt('Il tuo ruolo non verifica azioni'));
    if (a.originType !== 'audit_finding') {
      const refused = verificationRefusal(a, u.id, 'perform');
      if (refused) return refused;
    }
    if (a.status !== 'declared_done') return fail(409, 'ACTION_STATE_CHANGED', mt('L’azione non è da verificare'));
    if (a.originType === 'audit_finding' && u.role !== 'auditor') return fail(403, 'FORBIDDEN', mt('La chiusura di un rilievo la verifica un auditor, non chi è verificato'));
    if (!auditOriginOn(a)) return fail(409, 'MODULE_INACTIVE', mt('Il presidio «Verifiche indipendenti» è spento: la verifica della chiusura di un rilievo non si può decidere finché non viene riattivato'), { module: 'assurance' });
    const from = availableFrom(a);
    if (outcome === 'effective' && from && new Date(from) > new Date()) return fail(409, 'OBSERVATION_PERIOD_RUNNING', mt('Il periodo di osservazione non è finito'), { availableFrom: from });
    if (outcome === 'not_done' && (typeof b.newDueDate !== 'string' || b.newDueDate < day(nowIso()))) return badField('newDueDate', mt('Indica la nuova scadenza'));
    const rationale = String(b.rationale).trim();
    const inc = a.originId ? incDb.incidents.get(a.originId) : undefined;
    Object.assign(a, { verifiedAt: nowIso(), verifiedBy: u.id, verificationOutcome: outcome, verificationRationale: rationale });
    let newActionId: string | null = null;
    const recurrentDays = a.originType === 'audit_finding' && outcome === 'recurrent' ? actionHooks.findingRecurrent?.(a) ?? 30 : null;
    if (recurrentDays !== null) {
      // T-186: sul rilievo la stessa azione si riapre con una nuova scadenza entro il termine del grado
      Object.assign(a, { status: 'open', dueDate: day(plusD(nowIso(), Math.min(30, recurrentDays))), declaredDoneAt: null, declaredDoneBy: null, doneNote: null });
      addEvent(a, u.id, 'action.verified', mt('Verifica «Il problema si è ripresentato»'), rationale);
      addEvent(a, u.id, 'finding.recurrent', mt('Il problema si ripresenta, il rilievo resta aperto; l’azione riparte entro il {date}', { date: fmtDay(a.dueDate) }), rationale);
      syncActionTask(a);
      actionHooks.afterRecurrent?.(a, rationale, u.id);
      return HttpResponse.json({ action: actionDetailView(a, u), newActionId: a.id, reopened: true });
    }
    if (outcome === 'effective' || outcome === 'recurrent') {
      a.status = 'closed';
      addEvent(a, u.id, 'action.verified', outcome === 'effective' ? mt('Verificata: ha funzionato') : mt('Il problema si è ripresentato: chiusa e sostituita da una nuova azione'), rationale);
      if (outcome === 'recurrent') {
        const n = newAction({ tenantId: a.tenantId, originType: a.originType, originId: a.originId, systemId: a.systemId, title: a.title, kind: a.kind, addresses: a.addresses, addressesRef: a.addressesRef, ownerId: a.ownerId, dueDate: day(plusD(nowIso(), 14)), closureCriterion: a.closureCriterion, expectedEvidence: a.expectedEvidence, createdBy: u.id, verifierId: a.verifierId, observationDays: a.observationDays, recurrenceOfId: a.id });
        incDb.actions.set(n.id, n);
        syncActionTask(n);
        newActionId = n.id;
        if (inc) inc.escalationLevel += 1;
      }
    } else {
      Object.assign(a, { status: 'open', declaredDoneAt: null });
      if (outcome === 'not_done') a.dueDate = String(b.newDueDate);
      addEvent(a, u.id, 'action.reopened', outcome === 'not_done' ? mt('Non è finita: nuova scadenza {date}', { date: fmtDay(a.dueDate) }) : mt('Non ha funzionato: la causa non era quella, l’analisi si riapre'), rationale);
      if (outcome === 'cause_not_found' && inc?.rca) {
        Object.assign(inc.rca, { status: 'returned', returnReason: 'other', returnRationale: mt('Un’azione non ha funzionato: la causa individuata non era quella giusta.') });
        inc.escalationLevel += 1;
        closeTaskById(inc.tasks.actions, 'cancelled');
        closeTaskById(inc.tasks.closure, 'cancelled');
        setStatus(inc, 'analysis');
        inc.tasks.rcaWrite = makeTask(inc, { category: 'rca_write', title: mt('Rivedere l’analisi delle cause: un’azione non ha funzionato'), assigneeId: inc.rca.authorId, dueDate: day(plusD(nowIso(), 10)) });
        inc.tasks.rcaValidate = makeTask(inc, validationTaskOpts(inc));
      }
    }
    syncActionTask(a);
    if (inc) {
      addEvent(inc, u.id, 'action.verified', mt('Azione {code}: {text}', { code: a.code, text: lower(OUTCOME_LABEL[outcome]) }));
      refreshIncidentTasks(inc);
    }
    return HttpResponse.json({ action: actionDetailView(a, u), ...(newActionId ? { newActionId } : {}) });
  }),

  http.post(`${API}/actions/:id/postpone`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const a = actFor(u, String(params.id));
    if (!a) return notFound();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['newDueDate', 'rationale']);
    if (ex) return ex;
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    if (u.id !== a.ownerId) return fail(403, 'FORBIDDEN', mt('Chiede il rinvio il responsabile'));
    if (a.status !== 'open' || a.postponementsHistory.some((p) => p.status === 'pending')) return fail(409, 'ACTION_STATE_CHANGED', mt('C’è già un rinvio in attesa o l’azione non è aperta'));
    if (typeof b.newDueDate !== 'string' || b.newDueDate <= a.dueDate) return badField('newDueDate', mt('La nuova scadenza deve essere successiva'));
    const inc = a.originId ? incDb.incidents.get(a.originId) ?? null : null;
    if (a.postponements >= 2) {
      const caio = tenantUsers(u.tenantId).find((x) => x.role === 'caio' && x.id !== u.id);
      a.status = 'under_review';
      const reviewTaskId = makeTask(inc, { kind: 'decision', category: 'action_review', title: mt('Riesaminare l’azione {code}: chiesto un terzo rinvio', { code: a.code }), assigneeId: caio?.id ?? null, allowedActions: ['approve'], actionLabels: { approve: mt('Decidi il riesame') }, outcomes: REVIEW_OUTCOMES, actionId: a.id, systemId: a.systemId, tenantId: a.tenantId, note: String(b.rationale).trim() });
      addEvent(a, u.id, 'action.review_requested', mt('Terzo rinvio richiesto: decide il CAIO con un riesame'), String(b.rationale).trim());
      syncActionTask(a);
      return fail(409, 'POSTPONEMENT_LIMIT_REACHED', mt('Rinvii esauriti: serve un riesame'), { reviewTaskId });
    }
    const approver = inc?.incidentManagerId && inc.incidentManagerId !== u.id ? inc.incidentManagerId : tenantUsers(u.tenantId).find((x) => x.role === 'caio' && x.id !== u.id)?.id ?? null;
    const approvalTaskId = makeTask(inc, { kind: 'decision', category: 'action_postponement', title: mt('Approvare il rinvio dell’azione {code} al {date}', { code: a.code, date: fmtDay(String(b.newDueDate)) }), assigneeId: approver, allowedActions: ['approve', 'reject'], actionLabels: { approve: mt('Concedi il rinvio'), reject: mt('Respingi il rinvio') }, actionId: a.id, systemId: a.systemId, tenantId: a.tenantId, note: String(b.rationale).trim(), assessedBy: u.id });
    a.postponementsHistory.push({ fromDate: a.dueDate, toDate: String(b.newDueDate), rationale: String(b.rationale).trim(), requestedBy: u.id, approvedBy: null, approvedAt: null, status: 'pending', taskId: approvalTaskId });
    addEvent(a, u.id, 'action.postponement_requested', mt('Chiesto un rinvio al {date}: decide {name}', { date: fmtDay(String(b.newDueDate)), name: name(approver) }), String(b.rationale).trim());
    return HttpResponse.json({ approvalTaskId }, { status: 202 });
  }),

  http.post(`${API}/actions/:id/accept-risk`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    if (u.role !== 'caio') return fail(403, 'FORBIDDEN', mt('Accetta il rischio solo il CAIO'));
    const a = actFor(u, String(params.id));
    if (!a) return notFound();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const ex = firstExtra(b, ['rationale', 'until']);
    if (ex) return ex;
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    // ordine dei controlli del backend: ruolo → azione → rilievo → SoD → stato → presidio → legge → until
    if (a.originType === 'audit_finding') return fail(409, 'DECIDE_FROM_FINDING', mt('Sul rilievo di una verifica il rischio si accetta dalla decisione del rilievo («Verifiche indipendenti»)'));
    if (verifyParties(a).has(u.id)) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Non accetti il rischio su un’azione in cui sei parte in causa: lo decide un’altra persona'), { actionId: a.id, rule: 'SoD-VER-1', partyReason: verifyParties(a).get(u.id) });
    if (a.status !== 'open') return fail(409, 'ACTION_STATE_CHANGED', mt('L’azione non è aperta'));
    if (a.originType === 'incident' && !activeModules(a.tenantId).includes('incidents')) return fail(409, 'MODULE_INACTIVE', mt('Il presidio «Incidenti» è spento: l’accettazione del rischio non si può decidere finché non viene riattivato'), { module: 'incidents' });
    if (a.isLegalBreach) return fail(409, 'LEGAL_BREACH_NOT_ACCEPTABLE', mt('L’azione è collegata a un obbligo di legge: il rischio non si può accettare, l’azione va eseguita'));
    if (typeof b.until !== 'string' || b.until <= day(nowIso()) || b.until > day(plusD(nowIso(), 366))) return badField('until', mt('L’accettazione del rischio vale da domani e al massimo 12 mesi'));
    Object.assign(a, { status: 'risk_accepted', riskAcceptedBy: u.id, riskAcceptedUntil: String(b.until) });
    addEvent(a, u.id, 'action.risk_accepted', mt('Rischio accettato fino al {date}', { date: fmtDay(String(b.until)) }), String(b.rationale).trim());
    syncActionTask(a);
    const inc = a.originId ? incDb.incidents.get(a.originId) : undefined;
    if (inc) refreshIncidentTasks(inc);
    return HttpResponse.json({ action: actionDetailView(a, u) });
  }),
];
