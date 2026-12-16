/**
 * Handler MSW che riproducono il backend reale (backend/openapi.yaml 0.2.0) sui dati di data.ts.
 * Regole riprodotte: 401 senza utente; isolamento per organizzazione (404); rationale ≥ 10 caratteri;
 * campi non previsti → 400; solo l'assegnatario decide (403 FORBIDDEN); segregazione dei ruoli (403);
 * gate con condizioni rigide e condizionabili (409 GATE_NOT_SATISFIED); presidi attivabili
 * (attività nascoste, 409 MODULE_INACTIVE, 409 MODULE_ALWAYS_ON); profilo dell'impiego con ricalcolo
 * degli obblighi "da chiarire"; workflow assente → 200 null; registro { items, nextBefore };
 * evidenze submitted con SHA-256 e versione.
 */
import { delay, http, HttpResponse } from 'msw';
import { activeModules, db, shortOfName, newId, onReset, userById, USERS, type MockSystem, type MockTask } from './data';
import { authHandlers, mockAuthState, requestUser } from './auth';
import { adminSettingsHandlers } from './adminSettings';
import { withPresentation } from './presentation';
import { resetWizardDb, wizardDecision, wizardHandlers } from './wizard';
import { peopleDecision, peopleHandlers } from './people';
import { incidentCompleted, incidentCompleteGuard, incidentDecision, incidentHandlers, incidentsDashboard, pushNotice } from './incidents';
import { systemVendors, vendorCompleted, vendorCompleteGuard, vendorDecision, vendorHandlers, vendorsDashboard } from './vendors';
import { isCustodianTask, oversightCompleted, oversightCompleteGuard, oversightDashboard, oversightDecision, oversightDecisionPrecheck, oversightAuditVisible, oversightHandlers, withOversightScore } from './oversight';
import { auditCompleted, auditCompleteGuard, auditDecision, auditHandlers, assuranceDashboard } from './audit';
import { boardCompleteGuard, boardDashboard, boardHandlers } from './board';
import { shadowCompleteGuard, shadowDashboard, shadowHandlers, shadowReplacesV1 } from './shadow';
import { platformHandlers } from './platform';
import { mt, mtp } from './i18n';
import { locale } from '../i18n';
import { securityEventsHandlers } from './securityEvents';
import { initiativesHandlers } from './initiatives';
import { comparisonHandlers } from './comparison';
import { cultureHandlers } from './culture';
import { integrationsHandlers } from './integrations';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type User = NonNullable<ReturnType<typeof userById>>;

const API = '*/api/v1';
const APPROVALS = ['approve', 'approve_with_conditions', 'restrict_scope'];
const WAIVING = ['approve_with_conditions', 'restrict_scope'];
const ACTIONS = ['approve', 'request_integration', 'approve_with_conditions', 'restrict_scope', 'suspend', 'reject'];
const WORKFLOW_MODULE: Record<string, string> = {
  system_onboarding: 'registry',
  relevant_change: 'change_management',
  incident: 'incidents',
  shadow_ai: 'shadow_ai',
};

function fail(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
  return HttpResponse.json({ error: { code, message, details } }, { status });
}
async function latency() {
  if (import.meta.env.MODE !== 'test') await delay(200);
}
const auth = (r: Request) => requestUser(r);
const unauthorized = () => fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
const notFound = () => fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
const now = () => new Date().toISOString();
const today = () => now().slice(0, 10);

function validRationale(r: unknown) {
  return typeof r === 'string' && r.trim().length >= 10 && r.trim().length <= 5000;
}
function extraKeys(body: Record<string, unknown>, allowed: string[]) {
  return Object.keys(body).filter((k) => !allowed.includes(k));
}
async function json(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await request.json();
    return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
  } catch {
    return null;
  }
}

/** Sistema visibile all'utente (stessa organizzazione), altrimenti undefined (→ 404). */
function systemFor(u: User, id: string): MockSystem | undefined {
  const s = db.systems.get(id);
  return s && s.tenantId === u.tenantId ? s : undefined;
}
const isActive = (u: User, module: string | null | undefined) => !module || activeModules(u.tenantId).includes(module);

function addAudit(systemId: string | null, actor: Json, action: string, summary: string, rationale: string | null, entityType = 'task', entityId: string | null = null, after: Json = null) {
  if (!systemId) return;
  const s = db.systems.get(systemId);
  if (!s) return;
  db.seq += 1;
  s.audit.unshift({
    id: newId(), seq: db.seq, occurredAt: now(), actorId: actor.id, actorName: actor.name, actorRole: actor.role, authMethod: 'demo',
    action, entityType, entityId, systemId, summary, technicalSummary: summary, codes: [], rationale, before: null, after,
  });
}

/* ---------- Attività ---------- */

const LIST_FIELDS = ['id', 'kind', 'category', 'module', 'title', 'summaryTitle', 'context', 'note', 'dueDate', 'status', 'outcome', 'systemId', 'systemName', 'workflowId', 'workflowType', 'currentStep', 'totalSteps', 'stepLabel', 'unmetConditions', 'assigneeId', 'assigneeName', 'requestedByName', 'wizardSessionId', 'createdAt', 'completedAt', 'dueAt', 'incidentId', 'actionId', 'vendorId', 'vendorAssessmentId', 'vendorDisputeId', 'contractId', 'decisionPointId', 'auditPlanId', 'auditEngagementId', 'auditFindingId', 'boardReportId', 'shadowCaseId', 'shadowNeedId', 'assigneeMissing'];

function listItem(t: MockTask) {
  const d = t.detail;
  const out: Json = {};
  for (const k of LIST_FIELDS) out[k] = d[k] ?? null;
  out.unmetConditions = (d.conditions ?? []).filter((c: Json) => !c.satisfied).length;
  return out;
}

function tasksFor(u: User, filter: string) {
  const all = [...db.tasks.values()].filter((t) => t.tenantId === u.tenantId && isActive(u, t.detail.module));
  const pick =
    filter === 'todo'
      ? all.filter((t) => t.detail.status === 'open' && t.detail.assigneeId === u.id)
      : filter === 'waiting'
        ? all.filter((t) => t.detail.status === 'open' && t.detail.assigneeId !== u.id && t.waitingFor.has(u.id))
        : all.filter((t) => t.detail.status !== 'open' && (t.detail.assigneeId === u.id || t.doneFor.has(u.id)));
  return pick.sort((a, b) => String(a.detail.dueDate ?? '9999').localeCompare(String(b.detail.dueDate ?? '9999'))).map(listItem);
}

function detailFor(t: MockTask, u: User) {
  const d = t.detail;
  const moduleActive = isActive(u, d.module);
  const mine = d.status === 'open' && d.assigneeId === u.id && moduleActive;
  return {
    ...d,
    unmetConditions: (d.conditions ?? []).filter((c: Json) => !c.satisfied).length,
    gateSatisfied: (d.conditions ?? []).every((c: Json) => c.satisfied),
    moduleActive,
    // sorv-0.2.2 (T-180): l'approvazione custodita dal CAIO offre solo «Rimanda alla progettazione»
    allowedActions: mine ? (isCustodianTask(t) ? d.allowedActions.filter((a: string) => a === 'request_integration') : d.allowedActions) : [],
    proposals: isActive(u, 'navigator') ? (db.tenants[u.tenantId]?.proposals ?? []).filter((p: Json) => p.taskId === d.id) : [],
    ...(d.category === 'profile_declaration'
      ? { declaration: (() => { const pd = d.systemId ? db.systems.get(d.systemId)?.card.pendingDeclaration : null; return pd && pd.taskId === d.id ? pd : null; })() }
      : {}),
    ...nudgeView(t, u),
  };
}

/* ---------- 0.10.0 (voce 9): sollecito di un'attività aperta ---------- */
const NUDGE_HOURS = 24;
/** 0.10.1 (T-213): solo frasi predefinite; si salva la chiave, il testo è del server. */
export const NUDGE_PHRASES: Record<string, string> = {
  decision_needed: mt('Serve una decisione.'),
  deadline_close: mt('La scadenza è vicina.'),
  work_blocked: mt('Il lavoro è fermo in attesa di questa attività.'),
  info_ready: mt('Le informazioni che servono sono pronte.'),
};
const nudges: { taskId: string; from: string; to: string; at: number; message: string | null }[] = [];
/** Lavoro di verifica dell'auditor: chi ne è verificato (il responsabile dell'impiego) non lo sollecita (SoD-AUD-11). */
function auditWorkOnMine(t: MockTask, u: User): boolean {
  const d = t.detail;
  const assignee = d.assigneeId ? userById(d.assigneeId) : null;
  const audit = d.module === 'assurance' || assignee?.role === 'auditor';
  return audit && !!d.systemId && db.systems.get(d.systemId)?.listItem.ownerId === u.id && !['caio', 'compliance'].includes(u.role);
}
onReset.push(() => {
  nudges.length = 0;
});
/** Perché chi guarda non può sollecitare (null = può): stesse regole del server. */
function nudgeWhyNot(t: MockTask, u: User): string | null {
  const d = t.detail;
  if (d.status !== 'open') return mt('L’attività non è più aperta');
  if (!d.assigneeId) return mt('L’attività non ha ancora una persona a cui è assegnata');
  if (d.assigneeId === u.id) return mt('L’attività è tua: non puoi sollecitare te stesso');
  if (auditWorkOnMine(t, u)) return mt('Chi è verificato non sollecita il lavoro di verifica dell’auditor');
  if (['caio', 'compliance'].includes(u.role)) return null;
  if (d.requestedBy === u.id || t.assessedBy === u.id) return null;
  if (d.systemId && db.systems.get(d.systemId)?.listItem.ownerId === u.id) return null;
  return mt('Sollecita chi aspetta l’attività (chi l’ha chiesta o proposta, il responsabile dell’impiego) o chi governa (CAIO, Compliance)');
}
const itWhen = (ms: number) => new Date(ms).toLocaleString(locale(), { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
function nudgeView(t: MockTask, u: User) {
  const rows = nudges.filter((n) => n.taskId === t.detail.id).sort((a, b) => b.at - a.at);
  const last = rows[0] ?? null;
  const why = nudgeWhyNot(t, u);
  // il CAIO non è bloccato dal sollecito di un'altra persona: conta solo il suo
  const blocking = u.role === 'caio' ? rows.find((n) => n.from === u.id) ?? null : last;
  const next = blocking ? blocking.at + NUDGE_HOURS * 3_600_000 : null;
  const soon = next !== null && next > Date.now();
  return {
    lastNudgeAt: last ? new Date(last.at).toISOString() : null,
    lastNudgeByName: last ? userById(last.from)?.name ?? null : null,
    nudgeCount: rows.length,
    canNudge: !why && !soon,
    nudgeAvailableAt: soon ? new Date(next!).toISOString() : null,
    nudgeBlockedReason: why ?? (soon ? mt('L’attività è già stata sollecitata: di nuovo dal {when}', { when: itWhen(next!) }) : null),
    lastNudgeMessage: last?.message ? NUDGE_PHRASES[last.message] ?? null : null,
    nudgePhrases: Object.entries(NUDGE_PHRASES).map(([key, text]) => ({ key, text })),
  };
}

/**
 * 0.5.0 (T-90): spento "change_management", le verifiche di modifica rilevante aperte e le loro attività aperte
 * passano al registro e restano visibili e decidibili (evento workflow.moved_to_registry).
 */
function moveRelevantChangesToRegistry(u: User) {
  for (const t of db.tasks.values()) {
    const d = t.detail;
    if (t.tenantId !== u.tenantId || d.status !== 'open' || d.module !== 'change_management' || d.workflowType !== 'relevant_change') continue;
    d.module = 'registry';
  }
  for (const s of db.systems.values()) {
    if (s.tenantId !== u.tenantId || s.workflow?.type !== 'relevant_change' || s.workflow.status !== 'active') continue;
    (s.workflow as Json).module = 'registry';
    addAudit(
      s.listItem.id, u, 'workflow.moved_to_registry',
      mt('Verifica di modifica rilevante passata al registro: il presidio "Modifiche rilevanti" è spento, la verifica resta visibile e decidibile'),
      null, 'workflow_instance', s.workflow.id,
    );
  }
}

function closeTask(t: MockTask, outcome: string, by: string) {
  t.detail.status = 'done';
  t.detail.outcome = outcome;
  t.detail.completedAt = now();
  t.doneFor.add(by);
}

/* ---------- Impieghi e obblighi ---------- */

function summaryOf(rows: Json[]) {
  const count = (st: string) => rows.filter((r) => r.status === st).length;
  return {
    total: rows.length,
    applicable: rows.filter((r) => r.applicability !== 'undetermined').length,
    undetermined: rows.filter((r) => r.applicability === 'undetermined').length,
    complete: count('complete'),
    inReview: count('in_review'),
    broken: count('broken'),
    notDue: count('not_due'),
  };
}

function refreshSystem(s: MockSystem) {
  const summary = summaryOf(s.chain.rows);
  const open = [...new Set(s.chain.rows.flatMap((r: Json) => (r.applicability === 'undetermined' ? r.unknownFacts ?? [] : [])))];
  s.chain.summary = summary;
  if (s.chain.applicability) s.chain.applicability.openFacts = open;
  s.listItem.compliance = summary;
  s.listItem.openFacts = open;
  s.card.profile.openFacts = open;
  if (s.card.applicability) s.card.applicability.summary = summary;
}

/* ---------- Profilo: effetto delle risposte sugli obblighi (semplificato) ---------- */

/** Obblighi che dipendono da un fatto (vero = vale). Riproduce i casi del seed; il backend usa il catalogo completo. */
const FACT_REQUIREMENTS: Record<string, string[]> = {
  usesExternalProcessor: ['GDPR-28'],
  dpiaScreeningHighRisk: ['GDPR-35'],
  interactsWithNaturalPersons: ['AIA-50-1'],
  generatesSyntheticContent: ['AIA-50-2'],
};

function reducingEffect(field: string, before: unknown, after: unknown, s: MockSystem) {
  const key = field.startsWith('profile.') ? field.slice(8) : '';
  const codes = FACT_REQUIREMENTS[key] ?? [];
  const present = new Set(s.chain.rows.map((r: Json) => r.requirement.code));
  if (before === true && after === false) return { removed: codes.filter((c) => present.has(c)), added: [] as string[] };
  if (before === false && after === true) return { removed: [] as string[], added: codes.filter((c) => !present.has(c)) };
  return { removed: [] as string[], added: [] as string[] };
}

function applyChange(s: MockSystem, field: string, value: unknown) {
  const factKey = field === 'aiActRoles' ? 'system.aiActRoles' : field.startsWith('profile.') ? `system.${field.slice(8)}` : null;
  const fact = factKey ? s.card.profile.facts.find((f: Json) => f.key === factKey) : null;
  if (fact) {
    fact.value = value ?? null;
    delete fact.pendingValue;
  }
  if (field === 'ownerId') {
    const name = USERS.find((x) => x.id === value)?.name ?? null;
    s.listItem.ownerId = value;
    s.listItem.ownerName = name;
    s.card.ownerId = value;
    s.card.ownerName = name;
    if (s.card.identity) s.card.identity = { ...s.card.identity, ownerId: value, ownerName: name };
  }
  if (field === 'aiActRoles') {
    s.listItem.aiActRoles = value;
    s.listItem.roleVerifiedAt = today();
    s.card.role = { aiActRoles: value, roleVerifiedAt: today() };
  }
}

function recalc(s: MockSystem) {
  const value = (key: string) => s.card.profile.facts.find((f: Json) => f.key === key)?.value;
  for (const [k, codes] of Object.entries(FACT_REQUIREMENTS)) {
    const v = value(`system.${k}`);
    if (v === false) s.chain.rows = s.chain.rows.filter((r: Json) => !codes.includes(r.requirement.code) || r.applicability === 'undetermined');
    if (v === true) {
      for (const code of codes) {
        if (s.chain.rows.some((r: Json) => r.requirement.code === code)) continue;
        const req = db.catalog.requirements.find((r: Json) => r.code === code);
        if (!req) continue;
        s.chain.rows.push({
          requirement: { id: req.id, code, reference: req.reference, title: req.title, category: req.category, framework: req.framework },
          applicability: 'applicable', unknownFacts: [], appliesFrom: req.appliesFrom, inForce: true, control: null, evidence: null, decision: null,
          gap: { missing: mt('misura da definire'), note: null, dueDate: null }, status: 'broken',
        });
      }
    }
  }
  s.chain.rows = s.chain.rows
    .map((r: Json) => {
      if (r.applicability !== 'undetermined') return r;
      const unknown = (r.unknownFacts ?? []).filter((k: string) => value(k) === null || value(k) === undefined);
      if (unknown.length) return { ...r, unknownFacts: unknown };
      if ((r.unknownFacts ?? []).every((k: string) => value(k) === false)) return null;
      return { ...r, applicability: 'applicable', unknownFacts: [], gap: { missing: r.control?.title ?? mt('documento'), note: null, dueDate: r.gap?.dueDate ?? null }, status: r.inForce === false ? 'not_due' : 'broken' };
    })
    .filter(Boolean);
  refreshSystem(s);
}

/* ---------- Dichiarazioni (0.4.0): testi leggibili, una sola proposta aperta per impiego ---------- */

function factMeta(field: string) {
  const key = field.startsWith('profile.') ? `system.${field.slice(8)}` : `system.${field}`;
  return db.catalog.profileFacts.facts.find((f: Json) => f.key === key) ?? null;
}

function valueText(field: string, v: unknown): string {
  if (field === 'ownerId') return v ? USERS.find((x) => x.id === v)?.name ?? mt('una persona') : mt('nessuno');
  if (v === null || v === undefined) return mt('non lo sappiamo');
  if (typeof v === 'boolean') return v ? mt('sì') : mt('no');
  const labels = factMeta(field)?.valueLabels ?? {};
  if (Array.isArray(v)) return v.map((x) => labels[String(x)] ?? String(x)).join(mt(' e '));
  return labels[String(v)] ?? String(v);
}

function obligationRefs(codes: string[]) {
  return codes.map((code) => {
    const r = db.catalog.requirements.find((x: Json) => x.code === code);
    return { code, title: r?.title ?? code, reference: r?.reference ?? code };
  });
}

/** Crea o aggiorna la proposta aperta dell'impiego; annulla la verifica precedente e ne crea una nuova. */
function declare(s: MockSystem, u: Json, declared: { field: string; before: unknown; after: unknown; factKey?: string }[], rationale: string) {
  const confirmer =
    USERS.find((x) => x.tenantId === u.tenantId && x.role === (u.role === 'compliance' ? 'caio' : 'compliance') && x.id !== u.id) ??
    USERS.find((x) => x.tenantId === u.tenantId && x.id !== u.id)!;
  const updated = !!s.card.pendingDeclaration;
  const current: Json = s.card.pendingDeclaration ?? {
    id: newId(), status: 'pending', changes: [], reasons: [], preview: { added: [], changed: [], removed: [], postponed: [] },
    declaredBy: u.id, declaredByName: u.name, declaredAt: now(), taskId: null, confirmerName: confirmer.name,
  };
  for (const r of declared) {
    const meta = factMeta(r.field);
    current.changes = current.changes
      .filter((x: Json) => x.field !== r.field)
      .concat({
        field: r.field, label: r.field === 'ownerId' ? mt('Responsabile dell’impiego') : meta?.label ?? null, question: meta?.question ?? null, before: r.before, after: r.after,
        beforeText: valueText(r.field, r.before), afterText: valueText(r.field, r.after),
      });
    const f = s.card.profile.facts.find((x: Json) => x.key === (r.factKey ?? `system.${r.field.replace(/^profile\./, '')}`));
    if (f) f.pendingValue = r.after;
  }
  const eff = current.changes.reduce(
    (acc: { removed: string[]; added: string[] }, x: Json) => {
      const e = reducingEffect(x.field, x.before ?? true, x.after, s);
      return { removed: [...acc.removed, ...e.removed], added: [...acc.added, ...e.added] };
    },
    { removed: [], added: [] },
  );
  current.preview = { added: eff.added, changed: [], removed: eff.removed, postponed: [] };
  current.obligations = { removed: obligationRefs(eff.removed), added: obligationRefs(eff.added), changed: [], postponed: [] };
  current.reasons = eff.removed.length
    ? [mtp('toglie un obbligo: {list}|toglie degli obblighi: {list}', eff.removed.length, { list: current.obligations.removed.map((o: Json) => `${o.title} (${o.reference})`).join(', ') })]
    : current.changes.some((x: Json) => x.field === 'ownerId')
      ? [mt('affida l’impiego a {name}', { name: valueText('ownerId', current.changes.find((x: Json) => x.field === 'ownerId').after) })]
      : [mt('cambia ruolo o dati dichiarativi')];
  // Una sola verifica aperta: quella precedente si annulla.
  if (current.taskId) {
    const old = db.tasks.get(current.taskId);
    if (old && old.detail.status === 'open') {
      old.detail.status = 'cancelled';
      old.detail.outcome = 'declaration_updated';
    }
  }
  const taskId = newId();
  current.taskId = taskId;
  db.tasks.set(taskId, {
    tenantId: u.tenantId,
    detail: {
      id: taskId, kind: 'decision', category: 'profile_declaration', module: 'classification',
      title: mt('Verificare la dichiarazione sul profilo di {system}', { system: s.listItem.name }), summaryTitle: mt('Verificare la dichiarazione di {name} su {system}', { name: current.declaredByName, system: s.listItem.name }),
      context: mt('Dichiarazione · {system}', { system: s.listItem.name }), note: current.reasons.join('; '), dueDate: null, status: 'open', outcome: null,
      systemId: s.listItem.id, systemName: s.listItem.name, systemShortName: shortOfName(s.listItem.name), workflowId: null, workflowType: null, currentStep: null, totalSteps: null, stepLabel: null,
      unmetConditions: 0, assigneeId: confirmer.id, assigneeName: confirmer.name, requestedByName: current.declaredByName, createdAt: now(), completedAt: null,
      consequenceIfIgnored: mt('Finché non decidi valgono i dati precedenti e gli obblighi attuali.'),
      facts: [
        ...current.changes.map((x: Json) => ({ label: x.question ?? x.field, value: mt('oggi: {before} · dichiarato: {after}', { before: x.beforeText, after: x.afterText }) })),
        ...(current.obligations.removed.length ? [{ label: mt('Obblighi che non varrebbero più'), value: current.obligations.removed.map((o: Json) => `${o.title} (${o.reference})`).join('; ') }] : []),
        { label: mt('Motivazione di chi dichiara'), value: rationale },
      ],
      evidenceId: null, controlId: null, workflow: null, conditions: [], allowedActions: ['approve', 'request_integration'],
    },
    waitingFor: new Set([u.id]), doneFor: new Set(), assessedBy: current.declaredBy,
  });
  s.card.pendingDeclaration = current;
  const sv = { system: s.listItem.name, reason: current.reasons[0] };
  const summary = updated ? mt('Proposta di modifica aggiornata al profilo di {system}, in attesa di conferma: {reason}', sv) : mt('Proposta una modifica al profilo di {system}, in attesa di conferma: {reason}', sv);
  addAudit(s.listItem.id, u, updated ? 'system.declaration_updated' : 'system.declaration_proposed', summary, rationale, 'system', s.listItem.id);
  return current;
}
/** Registro dell'organizzazione (eventi senza impiego) del mock. */
function orgAudit(tenantId: string, actor: Json, action: string, summary: string, rationale: string | null, after: Json = null) {
  db.seq += 1;
  db.tenants[tenantId].orgAudit.unshift({
    id: newId(), seq: db.seq, occurredAt: now(), actorId: actor.id, actorName: actor.name, actorRole: actor.role, authMethod: 'demo',
    action, entityType: 'tenant_module', entityId: null, systemId: null, summary, technicalSummary: summary, codes: [], rationale, before: null, after,
  });
}
/* ---------- Multipart (senza request.formData(): in jsdom il parser nativo di Node fallisce) ---------- */

async function parseMultipart(request: Request): Promise<Map<string, string | { name: string; type: string; bytes: Uint8Array }> | null> {
  const type = request.headers.get('Content-Type') ?? '';
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (!boundary) return null;
  const data = new Uint8Array(await request.arrayBuffer());
  const enc = new TextEncoder();
  const delim = enc.encode(`--${boundary}`);
  const sep = enc.encode('\r\n\r\n');
  const find = (needle: Uint8Array, from: number, hay = data) => {
    outer: for (let i = from; i <= hay.length - needle.length; i++) {
      for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
      return i;
    }
    return -1;
  };
  const out = new Map<string, string | { name: string; type: string; bytes: Uint8Array }>();
  let pos = find(delim, 0);
  while (pos >= 0) {
    const start = pos + delim.length;
    if (data[start] === 45 && data[start + 1] === 45) break;
    const next = find(delim, start);
    if (next < 0) break;
    const part = data.subarray(start + 2, next - 2);
    const h = find(sep, 0, part);
    if (h >= 0) {
      const headers = new TextDecoder('latin1').decode(part.subarray(0, h));
      const name = /name="([^"]*)"/i.exec(headers)?.[1];
      const filename = /filename="([^"]*)"/i.exec(headers)?.[1];
      const body = part.subarray(h + 4);
      if (name) {
        out.set(
          name,
          filename !== undefined
            ? { name: filename, type: /content-type:\s*([^\r\n]+)/i.exec(headers)?.[1] ?? 'application/octet-stream', bytes: body.slice() }
            : new TextDecoder().decode(body),
        );
      }
    }
    pos = next;
  }
  return out;
}

/** Tipo riconosciuto dai magic bytes, come nel backend (PDF, PNG, JPEG, DOCX/XLSX, TXT/CSV). */
function sniff(b: Uint8Array): string | null {
  const starts = (...sig: number[]) => sig.every((v, i) => b[i] === v);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf';
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x50, 0x4b, 0x03, 0x04)) return 'application/zip';
  // Testo semplice senza markup (come il backend 0.3.0, che rifiuta tag in qualunque punto).
  if (b.length > 0 && !b.includes(0)) return /<[a-z!/?]/i.test(new TextDecoder().decode(b)) ? null : 'text/plain';
  return null;
}

async function sha256Hex(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest)).map((x) => x.toString(16).padStart(2, '0')).join('');
}

const SYSTEM_FIELDS = ['description', 'ownerId', 'businessOwner', 'purpose', 'process', 'intendedUsers', 'estimatedUsers', 'impactedPersons', 'supportedDecisions', 'autonomyLevel', 'systemType', 'providerName', 'modelName', 'modelVersion', 'endpoint', 'usesRag', 'usesAgents', 'hosting', 'dependencies', 'dataCategories', 'dataSources', 'personalData', 'specialCategories', 'legalBasis', 'retention', 'dataLocation', 'transfers', 'criticality'];
const CREATE_FIELDS = ['name', ...SYSTEM_FIELDS, 'applicationId', 'applicationName', 'aiActRoles', 'profile', 'lifecycleStatus', 'pilotEndsOn', 'replacesSystemId', 'riskLevel', 'aiActCategory', 'highRiskRoute', 'annexIIIPoint', 'art25RoleShift'];
const PATCH_FIELDS = ['name', 'shortName', ...SYSTEM_FIELDS, 'rationale', 'profile', 'aiActRoles', 'roleVerified', 'applicationId', 'pilotEndsOn', 'riskLevel', 'aiActCategory', 'highRiskRoute', 'annexIIIPoint', 'art25RoleShift'];

resetWizardDb();

export const handlers = [
  // L'accesso viene prima: anti-CSRF e simulazione del backend di prima valgono per tutte le chiamate.
  ...authHandlers,
  ...adminSettingsHandlers,
  ...wizardHandlers,
  ...incidentHandlers,
  ...peopleHandlers,
  ...vendorHandlers,
  ...oversightHandlers,
  ...auditHandlers,
  ...boardHandlers,
  ...shadowHandlers,
  ...platformHandlers,
  ...securityEventsHandlers,
  ...initiativesHandlers,
  ...comparisonHandlers,
  ...cultureHandlers,
  ...integrationsHandlers,
  /* ---------- Sessione ---------- */
  http.get(`${API}/demo-users`, () => HttpResponse.json(USERS)),

  http.get(`${API}/me`, ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    return HttpResponse.json({ id: u.id, name: u.name, role: u.role, tenantId: u.tenantId, tenantName: u.tenantName, authMethod: mockAuthState.session() ? 'password' : 'demo', activeModules: activeModules(u.tenantId), strictAccessGovernance: mockAuthState.strict(u.tenantId), emailConfirmed: mockAuthState.session() ? mockAuthState.emailConfirmed(u.id) : null });
  }),

  /* ---------- Presidi ---------- */
  http.get(`${API}/modules`, ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    return HttpResponse.json(db.tenants[u.tenantId]?.modules ?? []);
  }),

  http.patch(`${API}/modules/:key`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const m = (db.tenants[u.tenantId]?.modules ?? []).find((x: Json) => x.key === params.key);
    if (!m) return notFound();
    const body = await json(request);
    if (!body || extraKeys(body, ['active', 'rationale']).length || typeof body.active !== 'boolean') return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    if (!validRationale(body.rationale)) return fail(400, 'VALIDATION_ERROR', mt('La motivazione deve avere almeno 10 caratteri'));
    if (u.role !== 'caio') return fail(403, 'FORBIDDEN', mt('Solo il CAIO può attivare o disattivare i presidi'));
    if (m.alwaysOn) return fail(409, 'MODULE_ALWAYS_ON', mt('Il presidio "{module}" è sempre attivo', { module: m.label }));
    const rationale = String(body.rationale).trim();
    // Rimandare lo stato corrente ritira la richiesta in sospeso.
    if (body.active === m.active) {
      if (m.pendingChange) {
        const t = db.tasks.get(m.pendingChange.taskId);
        if (t && t.detail.status === 'open') closeTask(t, 'withdrawn', u.id);
        m.pendingChange = null;
        orgAudit(u.tenantId, u, 'module.change_withdrawn', mt('Ritirata la richiesta sul presidio "{module}"', { module: m.label }), rationale);
      }
      return HttpResponse.json(m);
    }
    // Spegnere un presidio di governo richiede una seconda persona: 202 e decisione module_change.
    // sorv-0.2.1: anche accendere un presidio con `activationRequiresSecondApproval` (oggi «oversight»).
    const needsSecond = body.active ? m.activationRequiresSecondApproval === true : m.requiresSecondApproval === true;
    if (needsSecond && m.pendingChange && m.pendingChange.active === body.active) return HttpResponse.json(m, { status: 202 });
    if (needsSecond) {
      const activating = body.active === true;
      const confirmer = USERS.find((x) => x.tenantId === u.tenantId && x.id !== u.id && x.role === 'compliance') ?? USERS.find((x) => x.tenantId === u.tenantId && x.id !== u.id)!;
      const taskId = newId();
      const mv = { module: m.label };
      db.tasks.set(taskId, {
        tenantId: u.tenantId,
        detail: {
          id: taskId, kind: 'decision', category: 'module_change', module: 'registry', title: activating ? mt('Confermare l’attivazione del presidio "{module}"', mv) : mt('Confermare la disattivazione del presidio "{module}"', mv),
          summaryTitle: activating ? mt('Confermare l’attivazione di "{module}"', mv) : mt('Confermare la disattivazione di "{module}"', mv), context: mt('Presidi · {module}', mv), note: mt('Richiesta di {name}: {rationale}', { name: u.name, rationale }),
          dueDate: null, status: 'open', outcome: null, systemId: null, systemName: null, systemShortName: null, workflowId: null, workflowType: null, currentStep: null,
          totalSteps: null, stepLabel: null, unmetConditions: 0, assigneeId: confirmer.id, assigneeName: confirmer.name, requestedByName: u.name,
          createdAt: now(), completedAt: null, consequenceIfIgnored: activating ? mt('Finché non decidi il presidio resta spento.') : mt('Finché non decidi il presidio resta attivo.'),
          facts: [
            { label: mt('Presidio'), value: m.label },
            { label: mt('Effetto'), value: activating ? mt('Il presidio inizierà a generare attività per le persone coinvolte e la sua componente entrerà nel punteggio di governo.') : mt('Workflow e attività del presidio non compariranno più.') },
          ],
          evidenceId: null, controlId: null, workflow: null, conditions: [], allowedActions: ['approve', 'request_integration'],
        },
        waitingFor: new Set([u.id]), doneFor: new Set(), assessedBy: u.id,
      });
      m.pendingChange = { active: activating, requestedBy: u.id, requestedByName: u.name, requestedAt: now(), rationale, taskId };
      orgAudit(u.tenantId, u, activating ? 'module.activation_requested' : 'module.deactivation_requested', activating ? mt('Richiesta l’attivazione del presidio "{module}": serve la conferma di una seconda persona', mv) : mt('Richiesta la disattivazione del presidio "{module}": serve la conferma di una seconda persona', mv), rationale);
      return HttpResponse.json(m, { status: 202 });
    }
    m.active = body.active;
    m.changedAt = now();
    orgAudit(u.tenantId, u, body.active ? 'module.activated' : 'module.deactivated', body.active ? mt('Presidio "{module}" attivato', { module: m.label }) : mt('Presidio "{module}" disattivato', { module: m.label }), rationale);
    return HttpResponse.json(m);
  }),

  http.get(`${API}/audit-trail`, ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    if (!['caio', 'auditor'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Operazione non consentita per il tuo ruolo'));
    const url = new URL(request.url);
    const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 50;
    const before = url.searchParams.has('before') ? Number(url.searchParams.get('before')) : null;
    const orgOnly = url.searchParams.get('scope') === 'organization';
    const all = [...db.tenants[u.tenantId].orgAudit].sort((a, b) => b.seq - a.seq).filter((e) => (before === null || e.seq < before) && (!orgOnly || e.systemId === null));
    const page = all.slice(0, limit);
    const items = page.filter((e) => oversightAuditVisible(u, e)).map(withPresentation); // sorv-0.2.1 (T-178), come per il registro dell'impiego
    return HttpResponse.json({ items, nextBefore: all.length > limit ? page[page.length - 1].seq : null });
  }),

  /* ---------- Catalogo e applicativi ---------- */
  http.get(`${API}/catalog/profile-facts`, ({ request }) => (auth(request) ? HttpResponse.json(db.catalog.profileFacts) : unauthorized())),
  http.get(`${API}/catalog/requirements`, ({ request }) => (auth(request) ? HttpResponse.json(db.catalog.requirements) : unauthorized())),

  http.get(`${API}/applications`, ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    return HttpResponse.json(db.tenants[u.tenantId]?.applications ?? []);
  }),

  http.post(`${API}/applications`, async ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const body = await json(request);
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!body || !name || extraKeys(body, ['name', 'vendorName', 'description']).length) return fail(400, 'VALIDATION_ERROR', mt('Il nome è obbligatorio'));
    const apps = db.tenants[u.tenantId].applications;
    if (apps.some((a: Json) => a.name.toLowerCase() === name.toLowerCase())) return fail(409, 'APPLICATION_EXISTS', mt('Esiste già un applicativo con questo nome'));
    const app = { id: newId(), name, vendorName: body.vendorName ?? null, description: body.description ?? null, createdAt: now(), systems: [] };
    apps.push(app);
    return HttpResponse.json(app, { status: 201 });
  }),

  /* ---------- Dashboard ---------- */
  http.get(`${API}/dashboard`, async ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const sameTenant = Object.entries(db.dashboards).find(([uid]) => userById(uid)?.tenantId === u.tenantId)?.[1];
    const base = db.dashboards[u.id] ?? sameTenant;
    const t = db.tenants[u.tenantId];
    const open = [...db.tasks.values()].filter(
      (x) => x.tenantId === u.tenantId && x.detail.status === 'open' && x.detail.kind === 'decision' && x.detail.assigneeId === u.id && isActive(u, x.detail.module),
    );
    const decisionSystems = new Set(open.map((x) => x.detail.systemId).filter(Boolean));
    const order = [...base.portfolio.map((p: Json) => p.systemId), ...t.systemOrder.filter((id) => !base.portfolio.some((p: Json) => p.systemId === id))];
    const gov = { ...base.governance };
    if (!isActive(u, 'people')) gov.components = gov.components.filter((c: Json) => c.key !== 'qualified_roles');
    // sorv-0.2.0 (S.12, punto 15): a presidio attivo regole score-1.3.0, componente «definito e operante» con provenance
    return HttpResponse.json({
      ...base,
      governance: withOversightScore(gov, u.tenantId),
      decisions: open
        .sort((a, b) => String(a.detail.dueDate).localeCompare(String(b.detail.dueDate)))
        .map((x) => ({
          taskId: x.detail.id,
          kind: x.detail.category,
          title: x.detail.summaryTitle ?? x.detail.title,
          context: x.detail.context,
          consequenceIfIgnored: x.detail.consequenceIfIgnored ?? null,
          dueDate: x.detail.dueDate,
          systemId: x.detail.systemId,
        })),
      // shadow-0.1.0 (SH.7): con i casi a passi la riga v1 «Shadow AI · 3 casi rilevati» non compare più
      workflows: base.workflows.filter((w: Json) => !(w.type === 'shadow_ai' && shadowReplacesV1(u.tenantId))).filter((w: Json) => isActive(u, (db.systems.get(w.systemId)?.workflow as Json)?.module ?? WORKFLOW_MODULE[w.type])),
      portfolio: order.map((id: string) => {
        const li = db.systems.get(id)!.listItem;
        const fromBase = base.portfolio.find((p: Json) => p.systemId === id);
        return {
          systemId: id,
          code: li.code,
          name: li.name,
          riskLevel: li.riskLevel,
          aiActCategory: li.aiActCategory,
          applicationName: li.applicationName,
          attention: decisionSystems.has(id) ? 'decision' : fromBase?.attention === 'decision' ? 'ok' : (fromBase?.attention ?? li.attention),
          ownerName: li.ownerName,
          note: fromBase?.note ?? li.note,
          lifecycleStatus: li.lifecycleStatus,
        };
      }),
      proposals: isActive(u, 'navigator') ? t.proposals.filter((p: Json) => p.systemId === null) : [],
      incidents: incidentsDashboard(u),
      vendors: vendorsDashboard(u),
      oversight: oversightDashboard(u),
      assurance: assuranceDashboard(u),
      board: boardDashboard(u),
      shadowAi: shadowDashboard(u),
    });
  }),

  /* ---------- Impieghi ---------- */
  http.get(`${API}/systems`, async ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const url = new URL(request.url);
    const extra = [...url.searchParams.keys()].filter((k) => !['risk', 'status', 'category', 'applicationId', 'ownerId', 'q'].includes(k));
    if (extra.length) return fail(400, 'VALIDATION_ERROR', mt('Parametri non previsti'), { fields: extra });
    const p = (k: string) => url.searchParams.get(k);
    const q = p('q')?.toLowerCase().trim();
    const items = db.tenants[u.tenantId].systemOrder
      .map((id) => db.systems.get(id)!.listItem)
      .filter((s) => !p('risk') || s.riskLevel === p('risk'))
      .filter((s) => !p('status') || s.lifecycleStatus === p('status'))
      .filter((s) => !p('category') || s.aiActCategory === p('category'))
      .filter((s) => !p('applicationId') || s.applicationId === p('applicationId'))
      .filter((s) => !p('ownerId') || s.ownerId === p('ownerId'))
      .filter((s) => !q || [s.name, s.code, s.providerName ?? '', s.description ?? '', s.applicationName ?? ''].some((v: string) => v.toLowerCase().includes(q)));
    return HttpResponse.json(items);
  }),

  http.post(`${API}/systems`, async ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const body = await json(request);
    if (!body) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const extra = extraKeys(body, CREATE_FIELDS);
    if (extra.length) return fail(400, 'VALIDATION_ERROR', mt('Campi non previsti: {fields}', { fields: extra.join(', ') }), { fields: extra });
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return fail(400, 'VALIDATION_ERROR', mt('Il nome è obbligatorio'), { fields: ['name'] });
    const pilot = body.lifecycleStatus === 'pilot';
    if (pilot && typeof body.pilotEndsOn !== 'string') return fail(400, 'VALIDATION_ERROR', mt('Per una sperimentazione serve la data di fine'));
    const t = db.tenants[u.tenantId];
    let app = t.applications.find((a: Json) => a.id === body.applicationId) ?? null;
    if (!app && typeof body.applicationName === 'string' && body.applicationName.trim()) {
      app = t.applications.find((a: Json) => a.name === body.applicationName) ?? {
        id: newId(), name: body.applicationName.trim(), vendorName: null, description: null, createdAt: now(), systems: [],
      };
      if (!t.applications.includes(app)) t.applications.push(app);
    }
    const id = newId();
    const code = String(Math.max(0, ...t.systemOrder.map((x) => Number(db.systems.get(x)!.listItem.code) || 0)) + 1).padStart(3, '0');
    const str = (k: string) => (typeof body[k] === 'string' && (body[k] as string).trim() ? (body[k] as string).trim() : null);
    // 0.4.0: alla creazione il ruolo dichiarato non vale subito (rispetto al caso \"non lo sappiamo\" toglierebbe obblighi).
    const declaredRoles = Array.isArray(body.aiActRoles) ? body.aiActRoles.map(String) : null;
    const roles = null;
    const replaced = typeof body.replacesSystemId === 'string' ? systemFor(u, body.replacesSystemId) : undefined;
    if (typeof body.replacesSystemId === 'string' && !replaced) return fail(400, 'VALIDATION_ERROR', mt('replacesSystemId non valido'), { field: 'replacesSystemId' });
    if (replaced) {
      // 0.5.0 (T-88): prima decide il CAIO; una sola sostituzione; non oltre la scadenza della sostituita
      const rl = replaced.listItem;
      const undecided = [...db.tasks.values()].find((x) => x.detail.systemId === rl.id && x.detail.category === 'pilot_expired' && x.detail.status === 'open');
      if (undecided) {
        return fail(409, 'PILOT_EXPIRED_UNDECIDED', mt('La sperimentazione {code} · {name} è scaduta e attende la decisione del CAIO', { code: rl.code, name: rl.name }), { systemId: rl.id, code: rl.code, name: rl.name, taskId: undecided.detail.id });
      }
      const by = [...db.systems.values()].find((x) => x.tenantId === u.tenantId && x.card.replacesSystem?.id === rl.id);
      if (by) {
        return fail(409, 'SYSTEM_ALREADY_REPLACED', mt('{code} · {name} è già stato sostituito da {byCode} · {byName}', { code: rl.code, name: rl.name, byCode: by.listItem.code, byName: by.listItem.name }), { systemId: rl.id, replacedBy: by.listItem.id });
      }
      if (pilot) {
        const limit = rl.lifecycleStatus === 'pilot' ? rl.pilotEndsOn : null;
        if (!limit || String(body.pilotEndsOn) > limit) {
          return fail(400, 'VALIDATION_ERROR', limit
            ? mt('La sperimentazione sostitutiva non può andare oltre la scadenza di quella che sostituisce ({date})', { date: limit })
            : mt("Una sperimentazione conclusa non si sostituisce con un'altra sperimentazione: va avviato l'onboarding"), { field: 'pilotEndsOn' });
        }
      }
    }
    const status = pilot ? 'pilot' : 'onboarding';
    // Obblighi di base (catalogo BASE-*) da coprire subito; il resto arriva con categoria e ruolo.
    const template = [...db.systems.values()].find((x) => x.tenantId === u.tenantId && x.chain.rows.length > 3) ?? [...db.systems.values()][0];
    const base = template.chain.rows.filter((r: Json) => String(r.requirement.code).startsWith('BASE-'));
    const controls = base.map((r: Json) => ({ id: newId(), title: r.control?.title ?? mt('Misura'), templateCode: r.control?.templateCode ?? null, requirementCodes: [r.requirement.code], requirementReference: r.requirement.reference, evidenceKind: template.controls.find((c: Json) => c.requirementCodes?.includes(r.requirement.code))?.evidenceKind ?? null, ownerName: u.name, dueDate: null }));
    const rows = base.map((r: Json, i: number) => ({
      ...r,
      applicability: 'applicable',
      unknownFacts: [],
      control: { id: controls[i].id, title: controls[i].title, ownerName: u.name, templateCode: controls[i].templateCode },
      evidence: null,
      decision: null,
      gap: { missing: controls[i].title, note: null, dueDate: null },
      status: 'broken',
    }));
    const summary = summaryOf(rows);
    const wfId = pilot ? null : newId();
    const card = {
      ...clone(template.card),
      id, code, name, description: str('description'), lifecycleStatus: status, pilotEndsOn: pilot ? body.pilotEndsOn : null, pilotStartedOn: pilot ? (replaced?.card.pilotStartedOn ?? today()) : null, riskLevel: null, pendingDeclaration: null,
      owner: { id: u.id, name: u.name },
      application: app ? { id: app.id, name: app.name, vendorName: app.vendorName } : null,
      role: { aiActRoles: roles, roleVerifiedAt: roles ? today() : null },
      classification: { aiActCategory: null, highRiskRoute: null, annexIIIPoint: null, art25RoleShift: false, aiActClassStatus: null, riskLevel: null, criticality: null, scopeRestriction: null },
      applicability: { ...template.card.applicability, provisional: true, summary },
      createdAt: now(), updatedAt: now(),
    };
    card.identity = { ...card.identity, code, name, description: card.description, ownerId: u.id, ownerName: u.name, lifecycleStatus: status, applicationId: app?.id ?? null, applicationName: app?.name ?? null, pilotEndsOn: card.pilotEndsOn };
    card.profile = { facts: card.profile.facts.map((f: Json) => (f.editable ? { ...f, value: null } : f)), openFacts: [] };
    const listItemNew = {
      id, code, name, description: card.description, applicationId: app?.id ?? null, applicationName: app?.name ?? null, riskLevel: null,
      aiActCategory: null, aiActClassStatus: null, aiActRoles: roles, roleVerifiedAt: card.role.roleVerifiedAt, lifecycleStatus: status,
      pilotEndsOn: card.pilotEndsOn, ownerId: u.id, ownerName: u.name, providerName: null, systemType: null, attention: 'attention',
      note: pilot ? mt('Sperimentazione registrata.') : mt('Attivazione al passo 2: completare le informazioni di base.'), compliance: summary,
      openFacts: [], activeWorkflow: wfId ? { id: wfId, type: 'system_onboarding', currentStep: 2 } : null, updatedAt: now(),
    };
    const steps = (template.workflow ?? db.systems.get('30000000-0000-4000-8000-000000000014')?.workflow)?.steps ?? [];
    db.systems.set(id, {
      tenantId: u.tenantId,
      listItem: listItemNew,
      card,
      chain: { summary, applicability: { ...template.chain.applicability, provisional: true, openFacts: [], confirmedByName: null, confirmedAt: null }, rows },
      workflow: wfId
        ? {
            id: wfId, type: 'system_onboarding', name: mt('Onboarding sistema AI'), title: `Onboarding · ${name}`, systemId: id, status: 'active',
            currentStep: 2, totalSteps: steps.length, stepLabel: steps[1]?.label ?? '', state: 'in_progress', note: mt('censimento'), startedAt: now(),
            startedByName: u.name, steps: steps.map((s: Json) => ({ ...s, state: s.n === 1 ? 'done' : s.n === 2 ? 'current' : 'todo' })), blockers: [], others: [],
          }
        : null,
      controls,
      audit: [],
    });
    t.systemOrder.push(id);
    const created = db.systems.get(id)!;
    created.card.replacesSystem = replaced ? { id: replaced.listItem.id, code: replaced.listItem.code, name: replaced.listItem.name, lifecycleStatus: replaced.listItem.lifecycleStatus } : null;
    const pendingFacts = Object.entries((body.profile as Record<string, unknown>) ?? {}).filter(([, v]) => v === false);
    if (body.personalData === false) pendingFacts.push(['personalData', false]);
    if (declaredRoles || pendingFacts.length) {
      declare(created, u, [
        ...(declaredRoles ? [{ field: 'aiActRoles', before: null, after: declaredRoles, factKey: 'system.aiActRoles' }] : []),
        ...pendingFacts.map(([k, v]) => ({ field: k === 'personalData' ? 'personalData' : `profile.${k}`, before: null, after: v, factKey: `system.${k}` })),
      ], mt('Dichiarato alla registrazione dell’impiego'));
    }
    if (app) app.systems.push({ id, code, name, aiActCategory: null, aiActRoles: roles, lifecycleStatus: status });
    addAudit(id, u, 'system.created', mt('Impiego registrato: {name}', { name }), null, 'system', id);
    if (pilot) {
      // 0.5.0 (T-89): presa visione non bloccante per Compliance (o il CAIO, se ha creato Compliance)
      const reviewer = USERS.find((x) => x.tenantId === u.tenantId && x.role === 'compliance' && x.id !== u.id) ?? USERS.find((x) => x.tenantId === u.tenantId && x.role === 'caio' && x.id !== u.id);
      const others = [...db.systems.values()]
        .filter((x) => x.tenantId === u.tenantId && x.listItem.id !== id && ['pilot', 'suspended'].includes(x.listItem.lifecycleStatus))
        .map((x) => `${x.listItem.code} · ${x.listItem.name} (${x.listItem.ownerName ?? '—'}, ${x.listItem.applicationName ?? mt('nessun applicativo')}, ${x.listItem.lifecycleStatus === 'pilot' ? mt('fino al {date}', { date: x.listItem.pilotEndsOn }) : mt('scaduta')})`);
      const taskId = newId();
      db.tasks.set(taskId, {
        tenantId: u.tenantId,
        detail: {
          id: taskId, kind: 'action', category: 'pilot_review', module: 'registry', title: mt('Prendere visione della nuova sperimentazione {code} · {name}', { code, name }),
          summaryTitle: mt('Nuova sperimentazione: {name}', { name }), context: mt('Sperimentazione · {name}', { name }), note: mt('Censita da {name}, fino al {date}.', { name: u.name, date: String(body.pilotEndsOn) }),
          dueDate: null, status: 'open', outcome: null, systemId: id, systemName: name, systemShortName: shortOfName(name), workflowId: null, workflowType: null, currentStep: null,
          totalSteps: null, stepLabel: null, unmetConditions: 0, assigneeId: reviewer?.id ?? null, assigneeName: reviewer?.name ?? null, requestedByName: null,
          createdAt: now(), completedAt: null, consequenceIfIgnored: mt('La sperimentazione prosegue comunque: serve a riconoscere usi già sperimentati sotto un altro nome.'),
          facts: [
            { label: mt('Responsabile'), value: u.name },
            { label: mt('Applicativo'), value: app?.name ?? mt('nessun applicativo') },
            { label: mt('Finalità'), value: str('description') ?? mt('non indicata') },
            { label: mt('Durata'), value: mt('dal {from} al {to}', { from: created.card.pilotStartedOn, to: String(body.pilotEndsOn) }) },
            ...(replaced ? [{ label: mt('Sostituisce'), value: `${replaced.listItem.code} · ${replaced.listItem.name}` }] : []),
            { label: mt('Altre sperimentazioni recenti'), value: others.length ? others.join('; ') : mt('nessuna') },
          ],
          evidenceId: null, controlId: null, workflow: null, conditions: [], allowedActions: ['complete'],
        },
        waitingFor: new Set(), doneFor: new Set(), assessedBy: null,
      });
    }
    return HttpResponse.json({ ...created.card, workflowId: wfId, applicableRequirements: rows.length }, { status: 201 });
  }),

  http.get(`${API}/systems/:id`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const s = systemFor(u, String(params.id));
    return s ? HttpResponse.json({ ...s.card, vendors: systemVendors(u, s.listItem.id) }) : notFound();
  }),

  http.patch(`${API}/systems/:id`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const s = systemFor(u, String(params.id));
    if (!s) return notFound();
    const body = await json(request);
    if (!body) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const extra = extraKeys(body, PATCH_FIELDS);
    if (extra.length) return fail(400, 'VALIDATION_ERROR', mt('Campi non previsti: {fields}', { fields: extra.join(', ') }));
    if (!validRationale(body.rationale)) return fail(400, 'VALIDATION_ERROR', mt('La motivazione deve avere almeno 10 caratteri'));
    if (u.role === 'system_owner' && s.listItem.ownerId !== u.id) return fail(403, 'FORBIDDEN', mt('Puoi modificare solo i tuoi impieghi'));
    // 0.10.0: nome breve (2–60 caratteri), si applica subito
    if (body.shortName !== undefined) {
      const sn = body.shortName === null ? null : String(body.shortName).trim();
      if (sn !== null && (sn.length < 2 || sn.length > 60)) return fail(400, 'VALIDATION_ERROR', mt('Il nome breve va da 2 a 60 caratteri'), { field: 'shortName' });
      s.listItem.shortName = sn;
      s.card.shortName = sn;
      if (s.card.identity) s.card.identity.shortName = sn;
      addAudit(s.listItem.id, u, 'system.updated', mt('Nome breve: «{name}»', { name: sn ?? mt('dal nome completo') }), String(body.rationale).trim(), 'system', s.listItem.id);
    }
    const fact = (k: string) => s.card.profile.facts.find((f: Json) => f.key === k);
    // Richiesta → elenco di modifiche { field, before, after }
    const requested: { field: string; before: unknown; after: unknown; factKey?: string }[] = [];
    // Cambio del responsabile (dichiarativo, contratto 0.3.0): mai un auditor né il vertice (T-192).
    if (body.ownerId !== undefined) {
      const to = USERS.find((x) => x.id === String(body.ownerId ?? '').toLowerCase() && x.tenantId === u.tenantId);
      if (!to) return fail(400, 'VALIDATION_ERROR', mt('Questa persona non è attiva nella vostra organizzazione'), { field: 'ownerId' });
      if (to.role === 'auditor' || to.role === 'board') {
        return fail(400, 'VALIDATION_ERROR', mt('{name} non può essere responsabile di un impiego: {reason}', { name: to.name, reason: to.role === 'auditor' ? mt('chi verifica non può rispondere di ciò che verifica') : mt('il vertice non gestisce gli impieghi') }), { field: 'ownerId' });
      }
      requested.push({ field: 'ownerId', before: s.listItem.ownerId ?? null, after: to.id });
    }
    if (Array.isArray(body.aiActRoles)) requested.push({ field: 'aiActRoles', before: s.listItem.aiActRoles, after: body.aiActRoles.map(String), factKey: 'system.aiActRoles' });
    if (body.profile && typeof body.profile === 'object') {
      for (const [k, v] of Object.entries(body.profile as Record<string, unknown>)) {
        const f = fact(`system.${k}`);
        if (!f || !f.editable) return fail(400, 'VALIDATION_ERROR', mt('Fatto non previsto: {key}', { key: k }));
        requested.push({ field: `profile.${k}`, before: f.value, after: v ?? null, factKey: f.key });
      }
    }
    const pd = s.card.pendingDeclaration as Json | null;
    const immediate: typeof requested = [];
    const declared: typeof requested = [];
    for (const r of requested) {
      const same = JSON.stringify(r.before) === JSON.stringify(r.after);
      if (same) {
        // Rimandare il valore corrente ritira la parte di proposta su quel campo.
        if (pd) pd.changes = pd.changes.filter((c: Json) => c.field !== r.field);
        if (r.factKey) delete fact(r.factKey)?.pendingValue;
        continue;
      }
      const reduces = r.field === 'aiActRoles' || r.field === 'ownerId' || (r.before !== null && r.after !== null && reducingEffect(r.field, r.before, r.after, s).removed.length > 0);
      // Con una proposta aperta ogni nuova modifica dichiarativa vi si unisce (contratto 0.3.0/0.4.0).
      if (s.listItem.lifecycleStatus !== 'draft' && (reduces || !!s.card.pendingDeclaration)) declared.push(r);
      else immediate.push(r);
    }
    if (pd && pd.changes.length === 0) {
      s.card.pendingDeclaration = null;
      const t = db.tasks.get(pd.taskId);
      if (t && t.detail.status === 'open') closeTask(t, 'withdrawn', u.id);
      addAudit(s.listItem.id, u, 'system.declaration_withdrawn', mt('Dichiarazione ritirata'), String(body.rationale).trim(), 'system', s.listItem.id);
    }
    // Applicazione immediata
    const before = s.chain.rows.map((r: Json) => `${r.requirement.code}:${r.applicability}`);
    const openBefore = [...s.listItem.openFacts];
    for (const r of immediate) applyChange(s, r.field, r.after);
    if (immediate.length) recalc(s);
    const after = s.chain.rows.map((r: Json) => `${r.requirement.code}:${r.applicability}`);
    const codes = (l: string[]) => l.map((x) => x.split(':')[0]);
    const obligations = immediate.length
      ? {
          added: codes(after.filter((x: string) => !codes(before).includes(x.split(':')[0]))),
          removed: codes(before.filter((x: string) => !codes(after).includes(x.split(':')[0]))),
          changed: codes(after.filter((x: string) => codes(before).includes(x.split(':')[0]) && !before.includes(x))),
          openFacts: s.listItem.openFacts,
        }
      : null;
    // Un dubbio chiarito chiude da sola l'attività collegata.
    if (openBefore.length > 0 && s.listItem.openFacts.length === 0) {
      for (const t of db.tasks.values()) {
        if (t.detail.systemId === s.listItem.id && t.detail.status === 'open' && t.detail.kind === 'action' && /da determinare|to be determined/.test(t.detail.note ?? '')) {
          closeTask(t, 'fact_resolved', u.id);
        }
      }
      if (s.workflow) s.workflow.blockers = s.workflow.blockers.filter((b: Json) => !b.taskId || db.tasks.get(b.taskId)?.detail.status === 'open');
    }
    // Dichiarazione in attesa di conferma (unita a quella già aperta)
    const declaration: Json = declared.length ? declare(s, u, declared, String(body.rationale).trim()) : null;    s.card.updatedAt = now();
    if (obligations) addAudit(s.listItem.id, u, 'applicability.evaluated', mt('Risposte sull’impiego aggiornate: obblighi ricalcolati'), String(body.rationale).trim(), 'system', s.listItem.id, obligations);
    return HttpResponse.json({
      ...s.card,
      change: { relevant: false, changedFields: immediate.map((r) => r.field), workflowId: null, obligations, declaration },
    });
  }),
  http.get(`${API}/systems/:id/compliance-chain`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const s = systemFor(u, String(params.id));
    return s ? HttpResponse.json(s.chain) : notFound();
  }),

  http.get(`${API}/systems/:id/controls`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const s = systemFor(u, String(params.id));
    return s ? HttpResponse.json(s.controls) : notFound();
  }),

  http.get(`${API}/systems/:id/workflow`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const s = systemFor(u, String(params.id));
    if (!s) return notFound();
    const wf = s.workflow && isActive(u, (s.workflow as Json).module ?? WORKFLOW_MODULE[s.workflow.type]) ? s.workflow : null;
    return HttpResponse.json(wf);
  }),

  http.get(`${API}/systems/:id/audit-trail`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const s = systemFor(u, String(params.id));
    if (!s) return notFound();
    const url = new URL(request.url);
    const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return fail(400, 'VALIDATION_ERROR', mt('limit fuori intervallo (1–100)'));
    const before = url.searchParams.has('before') ? Number(url.searchParams.get('before')) : null;
    const all = [...s.audit].sort((a, b) => b.seq - a.seq).filter((e) => before === null || e.seq < before);
    const page = all.slice(0, limit);
    // sorv-0.2.1 (T-178): le voci del presidio che chi guarda non può vedere si tolgono dopo la pagina, senza cambiare
    // il cursore (nextBefore resta l'ultima voce letta): una pagina può avere meno voci di `limit`
    const items = page.filter((e) => oversightAuditVisible(u, e)).map(withPresentation);
    return HttpResponse.json({ items, nextBefore: all.length > limit ? page[page.length - 1].seq : null });
  }),

  /* ---------- Evidenze ---------- */
  http.post(`${API}/systems/:id/evidence`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const s = systemFor(u, String(params.id));
    if (!s) return notFound();
    const systemId = s.listItem.id;
    const form = await parseMultipart(request);
    if (!form) return fail(415, 'UNSUPPORTED_MEDIA_TYPE', mt('Serve multipart/form-data'));
    const file = form.get('file');
    const controlId = form.get('controlId');
    const title = form.get('title');
    const validUntil = form.get('validUntil');
    if (!file || typeof file === 'string' || typeof controlId !== 'string' || typeof title !== 'string' || !title.trim()) {
      return fail(400, 'VALIDATION_ERROR', mt('Servono file, controlId e title'));
    }
    const control = s.controls.find((c) => c.id === controlId);
    if (!control) return fail(400, 'VALIDATION_ERROR', mt('Il controllo non appartiene a questo impiego'));
    const mime = sniff(file.bytes);
    if (!mime) return fail(415, 'UNSUPPORTED_FILE_TYPE', mt('Tipo di file non ammesso'));
    const versions = [...db.evidence.values()].filter((e) => e.controlId === controlId);
    const ev = {
      id: newId(), systemId, controlId, title: title.trim(), kind: control.evidenceKind, version: versions.length + 1,
      sha256: await sha256Hex(file.bytes), mimeType: mime, sizeBytes: file.bytes.length, originalFilename: file.name,
      status: 'submitted', evidenceDate: today(), validUntil: typeof validUntil === 'string' && validUntil ? validUntil : null,
      validity: 'valid', note: null, uploadedBy: u.id, uploadedByName: u.name, uploadedAt: now(),
      reviewedBy: null, reviewedByName: null, reviewedAt: null, reviewRationale: null,
    };
    db.evidence.set(ev.id, ev);
    // come il backend: la revisione va a Compliance (o al CAIO) che non ha caricato alcuna versione di questa evidenza
    const uploadersOf = new Set([...db.evidence.values()].filter((e) => e.controlId === controlId).map((e) => e.uploadedBy));
    const candidates = USERS.filter((x) => x.tenantId === u.tenantId && ['compliance', 'caio'].includes(x.role) && !uploadersOf.has(x.id));
    const reviewer = candidates.find((x) => x.role === 'compliance') ?? candidates[0] ?? u;
    for (const row of s.chain.rows.filter((r: Json) => r.control?.id === controlId && r.applicability !== 'undetermined')) {
      row.evidence = { id: ev.id, title: ev.title, date: ev.evidenceDate, validity: 'valid', validUntil: ev.validUntil, version: ev.version, status: 'submitted', note: null };
      row.decision = { status: 'in_review', approverName: reviewer.name, date: now() };
      row.gap = null;
      if (row.status !== 'not_due') row.status = 'in_review';
    }
    refreshSystem(s);
    for (const t of db.tasks.values()) {
      if (t.detail.controlId === controlId && t.detail.status === 'open') closeTask(t, 'completed', u.id);
    }
    if (s.workflow) s.workflow.blockers = s.workflow.blockers.filter((b: Json) => !b.taskId || db.tasks.get(b.taskId)?.detail.status === 'open');
    const reviewId = newId();
    db.tasks.set(reviewId, {
      tenantId: u.tenantId,
      detail: {
        id: reviewId, kind: 'review', category: 'evidence_review', module: 'evidence', title: mt('Revisionare l\'evidenza "{title}"', { title: ev.title }), summaryTitle: null,
        context: mt('Prova · {system}', { system: s.listItem.name }), note: null, dueDate: null, status: 'open', outcome: null, systemId, systemName: s.listItem.name, systemShortName: shortOfName(s.listItem.name),
        workflowId: null, workflowType: null, currentStep: null, totalSteps: null, stepLabel: null, unmetConditions: 0,
        assigneeId: reviewer.id, assigneeName: reviewer.name, requestedByName: u.name, createdAt: now(), completedAt: null,
        consequenceIfIgnored: null, facts: [], evidenceId: ev.id, controlId: null, workflow: null, conditions: [], allowedActions: [],
      },
      waitingFor: new Set([u.id]), doneFor: new Set(), assessedBy: null,
    });
    addAudit(systemId, u, 'evidence.submitted', mt('Evidenza caricata: {title}', { title: ev.title }), null, 'evidence', ev.id);
    return HttpResponse.json(ev, { status: 201 });
  }),

  http.get(`${API}/evidence/:id`, ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const ev = db.evidence.get(String(params.id));
    return ev && systemFor(u, ev.systemId) ? HttpResponse.json(ev) : notFound();
  }),

  http.get(`${API}/evidence/:id/file`, ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    const ev = db.evidence.get(String(params.id));
    if (!ev || !systemFor(u, ev.systemId)) return notFound();
    return new HttpResponse(mt('Contenuto di esempio di «{title}» (modalità senza backend).', { title: ev.title }), {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(ev.originalFilename ?? 'evidenza.txt')}"`,
        'X-Evidence-SHA256': ev.sha256 ?? '',
      },
    });
  }),

  http.post(`${API}/evidence/:id/review`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const ev = db.evidence.get(String(params.id));
    if (!ev || !systemFor(u, ev.systemId)) return notFound();
    const body = await json(request);
    if (!body || extraKeys(body, ['outcome', 'rationale']).length) return fail(400, 'VALIDATION_ERROR', mt('Campi non previsti'));
    if (body.outcome !== 'approved' && body.outcome !== 'rejected') return fail(400, 'VALIDATION_ERROR', mt('Esito non valido'));
    if (!validRationale(body.rationale)) return fail(400, 'VALIDATION_ERROR', mt('La motivazione deve avere almeno 10 caratteri'));
    if (!['caio', 'compliance', 'security'].includes(u.role)) {
      // 0.9.8 (SoD-RED-2): un'attività di revisione assegnata a mano non basta per approvare; respingere sì
      const assigned = [...db.tasks.values()].some((t) => t.detail.evidenceId === ev.id && t.detail.status === 'open' && t.detail.assigneeId === u.id);
      if (assigned && body.outcome === 'approved') return fail(403, 'SEGREGATION_OF_DUTIES', mt('Approvare una prova spetta a Compliance, al CAIO o a Security, anche se l’attività è arrivata a te. Puoi respingerla.'), { rule: 'SoD-RED-2', evidenceId: ev.id });
      if (!assigned) return fail(403, 'FORBIDDEN', mt('Il tuo ruolo non può revisionare le prove'));
    }
    if (ev.status !== 'submitted') return fail(409, 'EVIDENCE_ALREADY_REVIEWED', mt('Questa versione della prova è già stata revisionata'));
    const uploaders = [...db.evidence.values()].filter((e) => e.controlId === ev.controlId).map((e) => e.uploadedBy);
    if (uploaders.includes(u.id)) {
      return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha caricato una prova non può revisionarla'), { systemId: ev.systemId });
    }
    // contratto 0.9.5 (SoD-RED-1): approvare riduce la tutela; il responsabile dell'impiego può solo respingere
    if (body.outcome === 'approved' && db.systems.get(ev.systemId)?.listItem.ownerId === u.id) {
      return fail(403, 'SEGREGATION_OF_DUTIES', mt('Sei la persona responsabile dell’impiego: la prova la approva un’altra persona (Compliance, il CAIO o, se nessuno è ammesso, il vertice). Puoi respingerla.'), { rule: 'SoD-RED-1', systemId: ev.systemId, evidenceId: ev.id, partyReason: mt('è responsabile dell’impiego') });
    }
    Object.assign(ev, { status: body.outcome, reviewedBy: u.id, reviewedByName: u.name, reviewedAt: now(), reviewRationale: String(body.rationale).trim() });
    const s = db.systems.get(ev.systemId);
    if (s) {
      for (const row of s.chain.rows.filter((r: Json) => r.evidence?.id === ev.id)) {
        row.evidence.status = ev.status;
        row.decision = { status: body.outcome === 'approved' ? 'approved' : 'rejected', approverName: u.name, date: now() };
        if (row.status !== 'not_due') row.status = body.outcome === 'approved' ? 'complete' : 'broken';
      }
      refreshSystem(s);
    }
    for (const t of db.tasks.values()) if (t.detail.evidenceId === ev.id && t.detail.status === 'open') closeTask(t, String(body.outcome), u.id);
    addAudit(ev.systemId, u, `evidence.${body.outcome}`, body.outcome === 'approved' ? mt('Evidenza approvata: {title}', { title: ev.title }) : mt('Evidenza respinta: {title}', { title: ev.title }), ev.reviewRationale, 'evidence', ev.id);
    return HttpResponse.json(ev);
  }),

  /* ---------- Attività ---------- */
  http.get(`${API}/tasks`, async ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const filter = new URL(request.url).searchParams.get('filter') ?? 'todo';
    if (!['todo', 'waiting', 'done'].includes(filter)) return fail(400, 'VALIDATION_ERROR', mt('Filtro non valido'));
    // 0.6.1: prima le decisioni, poi per scadenza; pagine con X-Total-Count e X-Next-Cursor
    const url = new URL(request.url);
    const all = tasksFor(u, filter).sort((a: Json, b: Json) => (a.kind === 'decision' ? 0 : 1) - (b.kind === 'decision' ? 0 : 1));
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 100)));
    const start = Number(url.searchParams.get('cursor') ?? 0) || 0;
    const page = all.slice(start, start + limit);
    const headers: Record<string, string> = { 'X-Total-Count': String(all.length) };
    if (start + limit < all.length) headers['X-Next-Cursor'] = String(start + limit);
    return HttpResponse.json(page, { headers });
  }),

  http.get(`${API}/tasks/:id`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const t = db.tasks.get(String(params.id));
    return t && t.tenantId === u.tenantId ? HttpResponse.json(detailFor(t, u)) : notFound();
  }),

  http.post(`${API}/tasks/:id/nudge`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const t = db.tasks.get(String(params.id));
    if (!t || t.tenantId !== u.tenantId) return notFound();
    const body = (await json(request)) ?? {};
    const extra = extraKeys(body, ['messageKey', 'message']);
    if (extra.length) return fail(400, 'VALIDATION_ERROR', mt('Campi non previsti: {fields}', { fields: extra.join(', ') }));
    if (body.messageKey !== undefined && !(String(body.messageKey) in NUDGE_PHRASES)) return fail(400, 'VALIDATION_ERROR', mt('Frase non prevista'), { field: 'messageKey' });
    const free = typeof body.message === 'string' && body.message.trim() ? body.message.trim() : null;
    const key = body.messageKey !== undefined ? String(body.messageKey) : free ? Object.entries(NUDGE_PHRASES).find(([, v]) => v === free)?.[0] : undefined;
    if (free && !key) return fail(400, 'VALIDATION_ERROR', mt('Il sollecito usa una delle frasi predefinite (messageKey): il messaggio libero non è ammesso'), { field: 'message', allowed: NUDGE_PHRASES });
    const message = key ?? null;
    if (auditWorkOnMine(t, u)) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi è verificato non sollecita il lavoro di verifica dell’auditor'), { rule: 'SoD-AUD-11' });
    const why = nudgeWhyNot(t, u);
    if (why) return t.detail.status !== 'open' || !t.detail.assigneeId ? fail(409, 'TASK_NOT_NUDGEABLE', why) : fail(403, 'FORBIDDEN', why);
    const nowMs = Date.now();
    const day = nowMs - 24 * 3_600_000;
    const last = nudges.filter((n) => n.taskId === t.detail.id && (u.role !== 'caio' || n.from === u.id)).sort((a, b) => b.at - a.at)[0];
    if (last && last.at + NUDGE_HOURS * 3_600_000 > nowMs) {
      const nextAllowedAt = new Date(last.at + NUDGE_HOURS * 3_600_000).toISOString();
      return fail(409, 'NUDGE_TOO_SOON', mt('L’attività è già stata sollecitata: di nuovo dal {when}', { when: itWhen(last.at + NUDGE_HOURS * 3_600_000) }), { lastNudgeAt: new Date(last.at).toISOString(), nextAllowedAt, hours: NUDGE_HOURS });
    }
    const mine = nudges.filter((n) => n.from === u.id && n.at > day);
    const firstAgain = (xs: typeof nudges) => new Date(Math.min(...xs.map((x) => x.at)) + 24 * 3_600_000).toISOString();
    const samePerson = mine.filter((n) => n.to === t.detail.assigneeId);
    if (samePerson.length >= 3) return fail(409, 'NUDGE_PERSON_LIMIT', 'Hai già sollecitato questa persona 3 volte nelle ultime 24 ore', { nextAllowedAt: firstAgain(samePerson) });
    if (mine.length >= 10) return fail(409, 'NUDGE_DAILY_CAP', 'Hai già inviato 10 solleciti nelle ultime 24 ore', { nextAllowedAt: firstAgain(mine) });
    nudges.push({ taskId: t.detail.id, from: u.id, to: t.detail.assigneeId, at: nowMs, message });
    pushNotice({
      tenantId: t.tenantId, userIds: [t.detail.assigneeId], event: 'task.nudged', link: { kind: 'task', id: t.detail.id },
      title: mt('{name} ti sollecita: {title}', { name: u.name, title: t.detail.summaryTitle ?? t.detail.title }),
      body: `${message ? `${NUDGE_PHRASES[message]} ` : ''}${t.detail.dueDate ? mt('Scadenza: {date}. ', { date: t.detail.dueDate }) : ''}${mt('Apri l’attività per fare il passo.')}`,
    });
    return HttpResponse.json({ nudgeId: newId(), nudgedAt: new Date(nowMs).toISOString(), toUserId: t.detail.assigneeId, nextAllowedAt: new Date(nowMs + NUDGE_HOURS * 3_600_000).toISOString() }, { status: 201 });
  }),

  http.post(`${API}/tasks/:id/decision`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const t = db.tasks.get(String(params.id));
    if (!t || t.tenantId !== u.tenantId) return notFound();
    const body = await json(request);
    if (!body) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const extra = extraKeys(body, ['action', 'rationale', 'conditions', 'reasonCode', 'outcome', 'newDueDate', 'newTitle', 'newClosureCriterion', 'newExpectedEvidence']);
    if (extra.length) return fail(400, 'VALIDATION_ERROR', mt('Campi non previsti: {fields}', { fields: extra.join(', ') }));
    const action = String(body.action);
    if (!ACTIONS.includes(action)) return fail(400, 'VALIDATION_ERROR', mt('Azione non valida'));
    if (!validRationale(body.rationale)) return fail(400, 'VALIDATION_ERROR', mt('La motivazione deve avere almeno 10 caratteri'));
    const d = t.detail;
    if (!isActive(u, d.module)) return fail(409, 'MODULE_INACTIVE', mt('Il presidio di questa attività non è attivo'));
    if (d.status !== 'open') return fail(409, 'TASK_CLOSED', mt('L’attività è già chiusa'));
    if (d.assigneeId !== u.id) return fail(403, 'FORBIDDEN', mt('Può decidere solo l’assegnatario'));
    const shadowDecisionGuard = shadowCompleteGuard(t);
    if (shadowDecisionGuard) return shadowDecisionGuard;
    if (!d.allowedActions.includes(action)) return fail(400, 'ACTION_NOT_ALLOWED', mt('Azione non prevista per questa attività'));
    const wiz = wizardDecision(t, u, action, String(body.rationale).trim());
    if (wiz) return wiz;
    // sorv-0.2.0 (S.12, punto 7): SoD-OVS-2 e A/D solo al CAIO prima del gate
    const ovsPre = oversightDecisionPrecheck(t, u, action);
    if (ovsPre) return ovsPre;
    if (action === 'approve_with_conditions' && (!Array.isArray(body.conditions) || body.conditions.length === 0)) {
      return fail(400, 'VALIDATION_ERROR', mt('Indica almeno una condizione'));
    }
    const conds: Json[] = d.conditions ?? [];
    if (APPROVALS.includes(action)) {
      const segregation = conds.find((c) => c.key === 'segregation' && !c.satisfied);
      if ((t.assessedBy === u.id && !['profile_declaration', 'module_change'].includes(d.category)) || segregation) {
        return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha eseguito la valutazione non può approvarla'), { taskId: d.id });
      }
      const unmet = conds.filter((c) => !c.satisfied && (action === 'approve' || !c.waivable));
      if (unmet.length) {
        return fail(409, 'GATE_NOT_SATISFIED', mt('Condizioni del gate non soddisfatte: la transizione è bloccata'), {
          unmet: unmet.map((c) => ({ key: c.key, label: c.label, detail: c.detail })),
        });
      }
    }
    // MVP 2: decisioni del presidio Incidenti (validazione dell'analisi, chiusura, esclusioni, rinvii).
    const inc = incidentDecision(t, u, action, String(body.rationale).trim(), body);
    if (inc) return inc;
    const ppl = peopleDecision(t, u, action);
    if (ppl) return ppl;
    // MVP 2 · tappa 2: decisioni del presidio Fornitori (verifica, rinuncia alla penale, escalation).
    const ven = vendorDecision(t, u, action, String(body.rationale).trim(), body.conditions);
    if (ven) return ven;
    // MVP 2 · tappa 3: approvazione del controllo umano su un punto decisionale (bozza sorv-0.1.0).
    const ovs = oversightDecision(t, u, action, String(body.rationale).trim(), body.conditions);
    if (ovs) return ovs;
    // MVP 2 · tappa 4: approvazione del piano delle verifiche (bozza audit-0.1.0).
    const aud = auditDecision(t, u, action, String(body.rationale).trim(), body.conditions);
    if (aud) return aud;
    // Decisioni del contratto 0.3.0: conferma di dichiarazioni e di disattivazioni dei presidi.
    if (d.category === 'profile_declaration') {
      const s = d.systemId ? db.systems.get(d.systemId) : undefined;
      const pd = s?.card.pendingDeclaration;
      if (!s || !pd || pd.taskId !== d.id) return fail(409, 'DECLARATION_NOT_PENDING', mt('La dichiarazione non è più in attesa'));
      if (pd.declaredBy === u.id) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha dichiarato non può confermare'));
      if (action === 'approve') {
        for (const c of pd.changes) applyChange(s, c.field, c.after);
        recalc(s);
        addAudit(s.listItem.id, u, 'system.declaration_confirmed', mt('Dichiarazione confermata: obblighi ricalcolati'), String(body.rationale).trim(), 'system', s.listItem.id);
      } else {
        for (const c of pd.changes) {
          const f = s.card.profile.facts.find((x: Json) => x.key === (c.field === 'aiActRoles' ? 'system.aiActRoles' : `system.${c.field.slice(8)}`));
          if (f) delete f.pendingValue;
        }
        addAudit(s.listItem.id, u, 'system.declaration_rejected', mt('Dichiarazione respinta: nulla cambia'), String(body.rationale).trim(), 'system', s.listItem.id);
      }
      s.card.pendingDeclaration = null;
      closeTask(t, action, u.id);
      return HttpResponse.json({ decision: { id: newId(), action, rationale: String(body.rationale).trim(), conditions: [], decidedBy: u.id, decidedAt: now() }, task: { id: d.id, status: 'done', outcome: action }, waivedConditions: [], workflow: null });
    }
    if (d.category === 'module_change') {
      const m = (db.tenants[u.tenantId]?.modules ?? []).find((x: Json) => x.pendingChange?.taskId === d.id);
      if (!m) return fail(409, 'MODULE_CHANGE_NOT_PENDING', mt('La richiesta non è più in attesa'));
      if (m.pendingChange.requestedBy === u.id) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha chiesto la modifica non può confermarla'));
      if (action === 'approve') {
        m.active = m.pendingChange.active;
        m.changedAt = now();
        orgAudit(u.tenantId, u, m.active ? 'module.activated' : 'module.deactivated', m.active ? mt('Presidio "{module}" attivato dopo la conferma', { module: m.label }) : mt('Presidio "{module}" disattivato dopo la conferma', { module: m.label }), String(body.rationale).trim());
        if (m.key === 'change_management' && !m.active) moveRelevantChangesToRegistry(u);
      } else {
        orgAudit(u.tenantId, u, 'module.change_rejected', m.pendingChange.active ? mt('Attivazione del presidio "{module}" non confermata: il presidio resta spento', { module: m.label }) : mt('Disattivazione del presidio "{module}" non confermata: il presidio resta attivo', { module: m.label }), String(body.rationale).trim());
      }
      m.pendingChange = null;
      closeTask(t, action, u.id);
      return HttpResponse.json({ decision: { id: newId(), action, rationale: String(body.rationale).trim(), conditions: [], decidedBy: u.id, decidedAt: now() }, task: { id: d.id, status: 'done', outcome: action }, waivedConditions: [], workflow: null });
    }
    const waived = WAIVING.includes(action) ? conds.filter((c) => !c.satisfied && c.waivable).map((c) => ({ key: c.key, label: c.label })) : [];
    closeTask(t, action, u.id);
    addAudit(d.systemId, u, 'decision.recorded', `${d.title}: ${action}`, String(body.rationale).trim(), 'task', d.id);
    return HttpResponse.json({
      decision: { id: newId(), action, rationale: String(body.rationale).trim(), conditions: Array.isArray(body.conditions) ? body.conditions.map(String) : [], decidedBy: u.id, decidedAt: now() },
      task: { id: d.id, status: 'done', outcome: action },
      waivedConditions: waived,
      workflow: null,
    });
  }),

  http.post(`${API}/tasks/:id/complete`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const t = db.tasks.get(String(params.id));
    if (!t || t.tenantId !== u.tenantId) return notFound();
    const body = (await json(request)) ?? {};
    if (extraKeys(body, ['rationale']).length) return fail(400, 'VALIDATION_ERROR', mt('Campi non previsti'));
    const d = t.detail;
    if (!isActive(u, d.module)) return fail(409, 'MODULE_INACTIVE', mt('Il presidio di questa attività non è attivo'));
    if (d.status !== 'open') return fail(409, 'TASK_CLOSED', mt('L’attività è già chiusa'));
    if (d.assigneeId !== u.id) return fail(403, 'FORBIDDEN', mt('Può completarla solo l’assegnatario'));
    const decisionOnly = incidentCompleteGuard(t);
    if (decisionOnly) return decisionOnly;
    const vendorGuard = vendorCompleteGuard(t);
    if (vendorGuard) return vendorGuard;
    const oversightGuard = oversightCompleteGuard(t);
    if (oversightGuard) return oversightGuard;
    const auditGuard = auditCompleteGuard(t, typeof body.rationale === 'string' ? body.rationale : null);
    if (auditGuard) return auditGuard;
    // MVP 2 · tappa 5: le attività del report al board si chiudono dalla pagina del report (bozza report-0.1.0).
    const boardGuard = boardCompleteGuard(t);
    if (boardGuard) return boardGuard;
    const shadowGuard = shadowCompleteGuard(t);
    if (shadowGuard) return shadowGuard;
    if (!d.allowedActions.includes('complete')) return fail(400, 'ACTION_NOT_ALLOWED', mt('Attività non completabile'));
    const unmet = (d.conditions ?? []).filter((c: Json) => !c.satisfied);
    if (unmet.length) {
      return fail(409, 'GATE_NOT_SATISFIED', mt('Condizioni del gate non soddisfatte: la transizione è bloccata'), {
        unmet: unmet.map((c: Json) => ({ key: c.key, label: c.label, detail: c.detail })),
      });
    }
    closeTask(t, 'completed', u.id);
    incidentCompleted(t);
    vendorCompleted(t);
    oversightCompleted(t);
    auditCompleted(t, typeof body.rationale === 'string' ? body.rationale : null, u.id);
    addAudit(d.systemId, u, 'task.completed', mt('Attività completata: {title}', { title: d.title }), typeof body.rationale === 'string' ? body.rationale : null, 'task', d.id);
    return HttpResponse.json({ taskId: d.id, status: 'done' });
  }),

  /* ---------- Proposte del Navigator ---------- */
  http.get(`${API}/proposals`, async ({ request }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    if (!isActive(u, 'navigator')) return HttpResponse.json([]);
    const systemId = new URL(request.url).searchParams.get('systemId');
    return HttpResponse.json(db.tenants[u.tenantId].proposals.filter((p: Json) => !systemId || p.systemId === systemId));
  }),

  http.post(`${API}/proposals/:id/resolve`, async ({ request, params }) => {
    const u = auth(request);
    if (!u) return unauthorized();
    await latency();
    const p = db.tenants[u.tenantId].proposals.find((x: Json) => x.id === params.id);
    if (!p) return notFound();
    if (!isActive(u, 'navigator')) return fail(409, 'MODULE_INACTIVE', mt('Il presidio Navigator non è attivo'));
    const body = await json(request);
    if (!body || extraKeys(body, ['outcome', 'rationale']).length) return fail(400, 'VALIDATION_ERROR', mt('Campi non previsti'));
    if (body.outcome !== 'accepted' && body.outcome !== 'dismissed') return fail(400, 'VALIDATION_ERROR', mt('Esito non valido'));
    if (!validRationale(body.rationale)) return fail(400, 'VALIDATION_ERROR', mt('La motivazione deve avere almeno 10 caratteri'));
    if (!['caio', 'system_owner', 'compliance'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Il tuo ruolo non può gestire proposte'));
    if (p.status !== 'draft') return fail(409, 'PROPOSAL_ALREADY_RESOLVED', mt('La proposta è già stata gestita'));
    p.status = body.outcome;
    p.resolvedAt = now();
    addAudit(p.systemId, u, `proposal.${body.outcome}`, body.outcome === 'accepted' ? mt('Proposta del Navigator «{title}» accettata', { title: p.title }) : mt('Proposta del Navigator «{title}» scartata', { title: p.title }), String(body.rationale).trim(), 'proposal', p.id);
    return HttpResponse.json(p);
  }),
];

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}
