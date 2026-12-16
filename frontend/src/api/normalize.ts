import { shortNameOf } from '../lib/shortName';
import { t } from '../i18n';
/**
 * Lettura delle risposte del backend (backend/openapi.yaml) nei tipi dell'interfaccia.
 * Si leggono i nomi reali dei campi; restano tolleranti a null, campi assenti e array
 * avvolti ({ items }) così una piccola variazione del server non rompe le viste.
 */
import { explainDpiaInTitle, explainDpiaOnce, retireWords } from '../lib/glossary';
import type {
  Application,
  CatalogFact,
  CatalogRequirement,
  ChainSummary,
  Declaration,
  Module,
  ObligationRef,
  ObligationsChange,
  ProfileFact,
  AuditEvent,
  AuditPage,
  ChainRow,
  ComplianceChain,
  DemoUser,
  Evidence,
  Proposal,
  RiskLevel,
  SystemControl,
  SystemDetail,
  SystemListItem,
  SystemWorkflow,
  TaskAction,
  TaskCondition,
  TaskDetail,
  TaskFact,
  TaskListItem,
  WorkflowStep,
} from './types';

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function at(o: unknown, path: string): unknown {
  let cur: unknown = o;
  for (const part of path.split('.')) {
    if (!isObj(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

function first(o: unknown, ...paths: string[]): unknown {
  for (const p of paths) {
    const v = at(o, p);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

function str(o: unknown, ...paths: string[]): string | null {
  const v = first(o, ...paths);
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return null;
}

function num(o: unknown, ...paths: string[]): number | null {
  const v = first(o, ...paths);
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function bool(o: unknown, ...paths: string[]): boolean | null {
  const v = first(o, ...paths);
  return typeof v === 'boolean' ? v : null;
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

export function asArray(data: unknown, ...keys: string[]): unknown[] {
  if (Array.isArray(data)) return data;
  for (const k of [...keys, 'items', 'data', 'results']) {
    const v = at(data, k);
    if (Array.isArray(v)) return v;
  }
  return [];
}

const RISK: Record<string, RiskLevel> = { high: 'high', medium: 'medium', low: 'low' };
const risk = (o: unknown, ...p: string[]): RiskLevel | null => RISK[str(o, ...p) ?? ''] ?? null;

export function normalizeDemoUsers(data: unknown): DemoUser[] {
  return asArray(data, 'users')
    .filter(isObj)
    .map((u) => ({
      id: str(u, 'id') ?? '',
      name: str(u, 'name') ?? t('Utente senza nome'),
      role: str(u, 'role') ?? '',
      jobTitle: str(u, 'jobTitle'),
      tenantId: str(u, 'tenantId') ?? undefined,
      tenantName: str(u, 'tenantName') ?? undefined,
    }))
    .filter((u) => u.id);
}

function chainSummary(v: unknown): ChainSummary | null {
  if (!isObj(v)) return null;
  const complete = num(v, 'complete') ?? 0;
  const inReview = num(v, 'inReview') ?? 0;
  const broken = num(v, 'broken') ?? 0;
  const notDue = num(v, 'notDue') ?? 0;
  return {
    total: num(v, 'total') ?? complete + inReview + broken + notDue,
    applicable: num(v, 'applicable') ?? 0,
    undetermined: num(v, 'undetermined') ?? 0,
    complete,
    inReview,
    broken,
    notDue,
  };
}

function nullableStrings(v: unknown): string[] | null {
  return Array.isArray(v) ? strings(v) : null;
}

/** Riferimento breve a un impiego ({ id, code, name }) o null. */
function refOf(v: unknown): { id: string; code: string; name: string } | null {
  if (!isObj(v)) return null;
  return { id: str(v, 'id') ?? '', code: str(v, 'code') ?? '', name: str(v, 'name') ?? '' };
}

export function normalizeSystemListItem(s: unknown): SystemListItem {
  const roles = first(s, 'aiActRoles', 'role.aiActRoles');
  return {
    id: str(s, 'id') ?? '',
    code: str(s, 'code', 'identity.code') ?? '',
    name: str(s, 'name', 'identity.name') ?? t('Impiego senza nome'),
    // 0.10.0: nome breve (elenchi, righe, titoli); se il server non lo manda, la sua stessa regola
    shortName: str(s, 'shortName', 'identity.shortName') ?? shortNameOf(str(s, 'name', 'identity.name') ?? t('Impiego senza nome')),
    description: str(s, 'description', 'identity.description'),
    applicationId: str(s, 'applicationId', 'application.id', 'identity.applicationId'),
    applicationName: str(s, 'applicationName', 'application.name', 'identity.applicationName'),
    riskLevel: risk(s, 'riskLevel', 'classification.riskLevel'),
    aiActCategory: str(s, 'aiActCategory', 'classification.aiActCategory'),
    aiActClassStatus: str(s, 'aiActClassStatus', 'classification.aiActClassStatus'),
    aiActRoles: nullableStrings(roles),
    roleVerifiedAt: str(s, 'roleVerifiedAt', 'role.roleVerifiedAt'),
    status: str(s, 'lifecycleStatus', 'identity.lifecycleStatus') ?? 'draft',
    pilotEndsOn: str(s, 'pilotEndsOn', 'identity.pilotEndsOn'),
    ownerId: str(s, 'ownerId', 'owner.id', 'identity.ownerId'),
    ownerName: str(s, 'ownerName', 'owner.name', 'identity.ownerName'),
    providerName: str(s, 'providerName', 'technology.providerName'),
    systemType: str(s, 'systemType', 'technology.systemType'),
    compliance: chainSummary(first(s, 'compliance', 'applicability.summary')),
    openFacts: strings(first(s, 'openFacts', 'profile.openFacts')),
    updatedAt: str(s, 'updatedAt'),
    replacedBy: refOf(at(s, 'replacedBy')),
    replacesSystemId: str(s, 'replacesSystemId'),
  };
}

export function normalizeSystems(data: unknown): SystemListItem[] {
  return asArray(data, 'systems').filter(isObj).map(normalizeSystemListItem);
}

function factValue(v: unknown): ProfileFact['value'] {
  return typeof v === 'boolean' || typeof v === 'string' ? v : Array.isArray(v) ? strings(v) : null;
}

function obligationRefs(v: unknown): ObligationRef[] {
  return asArray(v)
    .filter(isObj)
    .map((o) => ({ code: str(o, 'code') ?? '', title: str(o, 'title') ?? '', reference: str(o, 'reference') ?? str(o, 'code') ?? '' }));
}

export function normalizeDeclaration(d: unknown): Declaration | null {
  if (!isObj(d)) return null;
  const p = at(d, 'preview');
  return {
    id: str(d, 'id') ?? '',
    status: str(d, 'status') ?? 'pending',
    changes: asArray(at(d, 'changes'))
      .filter(isObj)
      .map((x) => ({
        field: str(x, 'field') ?? '',
        label: str(x, 'label'),
        question: str(x, 'question'),
        before: x.before ?? null,
        after: x.after ?? null,
        beforeText: str(x, 'beforeText'),
        afterText: str(x, 'afterText'),
      })),
    reasons: strings(at(d, 'reasons')),
    preview: {
      added: strings(at(p, 'added')),
      removed: strings(at(p, 'removed')),
      changed: strings(at(p, 'changed')),
      postponed: strings(at(p, 'postponed')),
    },
    obligations: {
      removed: obligationRefs(at(d, 'obligations.removed')),
      added: obligationRefs(at(d, 'obligations.added')),
      changed: obligationRefs(at(d, 'obligations.changed')),
      postponed: obligationRefs(at(d, 'obligations.postponed')),
    },
    declaredBy: str(d, 'declaredBy'),
    declaredByName: str(d, 'declaredByName'),
    declaredAt: str(d, 'declaredAt'),
    taskId: str(d, 'taskId'),
    confirmerName: str(d, 'confirmerName'),
  };
}

function normalizeFact(f: Obj): ProfileFact {
  const v = f.value;
  return {
    ...('pendingValue' in f ? { pendingValue: factValue(f.pendingValue) } : {}),
    key: str(f, 'key') ?? '',
    type: str(f, 'type') ?? 'boolean',
    values: Array.isArray(f.values) ? strings(f.values) : null,
    description: str(f, 'description'),
    label: str(f, 'label'),
    question: str(f, 'question'),
    askWho: str(f, 'askWho'),
    value: factValue(v),
    editable: bool(f, 'editable') === true,
  };
}

export function normalizeSystemDetail(s: unknown): SystemDetail {
  const app = at(s, 'application');
  const appl = at(s, 'applicability');
  return {
    ...normalizeSystemListItem(s),
    application: isObj(app) ? { id: str(app, 'id') ?? '', name: str(app, 'name') ?? '', vendorName: str(app, 'vendorName') } : null,
    businessOwnerName: str(s, 'identity.businessOwner', 'businessOwner'),
    activatedAt: str(s, 'identity.activationDate'),
    lastReviewAt: str(s, 'identity.lastReviewDate'),
    purpose: {
      purpose: str(s, 'purpose.purpose'),
      process: str(s, 'purpose.process'),
      users: str(s, 'purpose.intendedUsers'),
      estimatedUsers: num(s, 'purpose.estimatedUsers'),
      impactedPersons: str(s, 'purpose.impactedPersons'),
      autonomy: str(s, 'purpose.autonomyLevel'),
    },
    technology: {
      type: str(s, 'technology.systemType', 'systemType'),
      model: str(s, 'technology.modelName'),
      provider: str(s, 'technology.providerName', 'providerName'),
      version: str(s, 'technology.modelVersion'),
      hosting: str(s, 'technology.hosting'),
    },
    data: {
      categories: strings(at(s, 'data.dataCategories')),
      personalData: bool(s, 'data.personalData'),
      legalBasis: str(s, 'data.legalBasis'),
      retention: str(s, 'data.retention'),
      location: str(s, 'data.dataLocation'),
    },
    classification: {
      aiActCategory: str(s, 'classification.aiActCategory', 'aiActCategory'),
      aiActClassStatus: str(s, 'classification.aiActClassStatus'),
      highRiskRoute: str(s, 'classification.highRiskRoute'),
      annexIIIPoint: str(s, 'classification.annexIIIPoint'),
      art25RoleShift: bool(s, 'classification.art25RoleShift'),
      riskLevel: risk(s, 'classification.riskLevel', 'riskLevel'),
      criticality: str(s, 'classification.criticality'),
      scopeRestriction: str(s, 'classification.scopeRestriction'),
    },
    profile: {
      facts: asArray(at(s, 'profile.facts')).filter(isObj).map(normalizeFact),
      openFacts: strings(at(s, 'profile.openFacts')),
    },
    pendingDeclaration: normalizeDeclaration(at(s, 'pendingDeclaration')),
    pilotStartedOn: str(s, 'pilotStartedOn', 'identity.pilotStartedOn'),
    replacesSystem: isObj(at(s, 'replacesSystem'))
      ? {
          id: str(s, 'replacesSystem.id') ?? '',
          code: str(s, 'replacesSystem.code') ?? '',
          name: str(s, 'replacesSystem.name') ?? '',
          lifecycleStatus: str(s, 'replacesSystem.lifecycleStatus') ?? '',
        }
      : null,
    replacedBy: refOf(at(s, 'replacedBy')),
    pendingReplacement: isObj(at(s, 'pendingReplacement'))
      ? {
          taskId: str(s, 'pendingReplacement.taskId') ?? '',
          role: str(s, 'pendingReplacement.role') === 'replaced' ? 'replaced' : 'replaces',
          other: refOf(at(s, 'pendingReplacement.other')) ?? { id: '', code: '', name: '' },
        }
      : null,
    applicability: isObj(appl)
      ? { provisional: bool(appl, 'provisional') === true, evaluatedAt: str(appl, 'evaluatedAt'), summary: chainSummary(at(appl, 'summary')) }
      : null,
    vendors: Array.isArray(at(s, 'vendors'))
      ? asArray(at(s, 'vendors')).filter(isObj).map((v) => ({ vendorId: str(v, 'vendorId') ?? '', name: str(v, 'name') ?? '', role: str(v, 'role') ?? '', assessmentOutcome: str(v, 'assessmentOutcome'), assessmentId: str(v, 'assessmentId'), assessmentState: str(v, 'assessmentState'), assessmentStateLabel: str(v, 'assessmentStateLabel') }))
      : null,
  };
}
export function normalizeSteps(data: unknown): WorkflowStep[] {
  return asArray(data)
    .filter(isObj)
    .map((st, i) => {
      const state = str(st, 'state');
      return {
        n: num(st, 'n') ?? i + 1,
        key: str(st, 'key') ?? undefined,
        label: retireWords(str(st, 'label') ?? t('Passo {n}', { n: i + 1 })),
        state: state === 'done' || state === 'current' || state === 'blocked' ? state : 'todo',
      };
    });
}

/** GET /systems/:id/workflow: 200 con corpo null se non c'è un workflow attivo. */
export function normalizeWorkflow(w: unknown): SystemWorkflow | null {
  if (!isObj(w)) return null;
  return {
    id: str(w, 'id') ?? '',
    type: str(w, 'type') ?? '',
    name: str(w, 'name'),
    currentStep: num(w, 'currentStep'),
    totalSteps: num(w, 'totalSteps'),
    stepLabel: str(w, 'stepLabel'),
    note: str(w, 'note'),
    steps: normalizeSteps(at(w, 'steps')),
    blockers: asArray(at(w, 'blockers'))
      .filter(isObj)
      .map((b) => ({ title: str(b, 'title') ?? '', ownerName: str(b, 'ownerName'), dueDate: str(b, 'dueDate'), taskId: str(b, 'taskId') })),
  };
}

export function normalizeChain(c: unknown): ComplianceChain {
  const rows = asArray(at(c, 'rows')).filter(isObj) as unknown as ChainRow[];
  const app = at(c, 'applicability');
  const count = (st: string) => rows.filter((r) => r.status === st).length;
  return {
    summary: chainSummary(at(c, 'summary')) ?? {
      total: rows.length,
      applicable: rows.filter((r) => r.applicability !== 'undetermined').length,
      undetermined: rows.filter((r) => r.applicability === 'undetermined').length,
      complete: count('complete'),
      inReview: count('in_review'),
      broken: count('broken'),
      notDue: count('not_due'),
    },
    applicability: isObj(app)
      ? {
          rulesVersion: str(app, 'rulesVersion'),
          catalogVersion: str(app, 'catalogVersion'),
          provisional: bool(app, 'provisional') === true,
          openFacts: strings(at(app, 'openFacts')),
          confirmedByName: str(app, 'confirmedByName'),
          confirmedAt: str(app, 'confirmedAt'),
        }
      : null,
    rows,
  };
}

export function normalizeControls(data: unknown): SystemControl[] {
  return asArray(data)
    .filter(isObj)
    .map((c) => ({
      id: str(c, 'id') ?? '',
      title: str(c, 'title') ?? t('Misura'),
      requirementCodes: strings(at(c, 'requirementCodes')),
      requirementReference: str(c, 'requirementReference'),
      evidenceKind: str(c, 'evidenceKind'),
      ownerName: str(c, 'ownerName'),
      dueDate: str(c, 'dueDate'),
    }));
}

export function normalizeApplications(data: unknown): Application[] {
  return asArray(data)
    .filter(isObj)
    .map((a) => ({
      id: str(a, 'id') ?? '',
      name: str(a, 'name') ?? '',
      vendorName: str(a, 'vendorName'),
      description: str(a, 'description'),
      systems: asArray(at(a, 'systems'))
        .filter(isObj)
        .map((s) => ({
          id: str(s, 'id') ?? '',
          code: str(s, 'code') ?? '',
          name: str(s, 'name') ?? '',
          aiActCategory: str(s, 'aiActCategory'),
          lifecycleStatus: str(s, 'lifecycleStatus') ?? '',
        })),
    }));
}

export function normalizeModules(data: unknown): Module[] {
  return asArray(data)
    .filter(isObj)
    .map((m) => ({
      key: str(m, 'key') ?? '',
      label: retireWords(str(m, 'label') ?? ''),
      description: str(m, 'description') && retireWords(str(m, 'description')!),
      alwaysOn: bool(m, 'alwaysOn') === true,
      active: bool(m, 'active') === true,
      changedAt: str(m, 'changedAt'),
      requiresSecondApproval: bool(m, 'requiresSecondApproval') === true,
      activationRequiresSecondApproval: bool(m, 'activationRequiresSecondApproval') === true,
      pendingChange: isObj(m.pendingChange)
        ? {
            active: bool(m.pendingChange, 'active') === true,
            requestedBy: str(m.pendingChange, 'requestedBy'),
            requestedByName: str(m.pendingChange, 'requestedByName'),
            requestedAt: str(m.pendingChange, 'requestedAt'),
            rationale: str(m.pendingChange, 'rationale'),
            taskId: str(m.pendingChange, 'taskId'),
          }
        : null,
      features: strings(m.features),
    }));
}

export function normalizeCatalogFacts(data: unknown): CatalogFact[] {
  return asArray(at(data, 'facts'))
    .filter(isObj)
    .map((f) => ({
      key: str(f, 'key') ?? '',
      type: str(f, 'type') ?? 'boolean',
      values: Array.isArray(f.values) ? strings(f.values) : null,
      description: str(f, 'description'),
      label: str(f, 'label'),
      question: str(f, 'question'),
      askWho: str(f, 'askWho'),
      valueLabels: isObj(f.valueLabels) ? (Object.fromEntries(Object.entries(f.valueLabels).map(([k, v]) => [k, String(v)])) as Record<string, string>) : null,
    }));
}

export function normalizeCatalogRequirements(data: unknown): CatalogRequirement[] {
  return asArray(data)
    .filter(isObj)
    .map((r) => ({
      code: str(r, 'code') ?? '',
      reference: str(r, 'reference') ?? str(r, 'code') ?? '',
      title: str(r, 'title') ?? '',
      summary: str(r, 'summary'),
      appliesFrom: str(r, 'appliesFrom'),
    }));
}

/** Esito di PATCH /systems/:id: ciò che è stato applicato subito e l'eventuale dichiarazione in attesa. */
export function normalizeChange(v: unknown): { obligations: ObligationsChange | null; declaration: Declaration | null; changedFields: string[] } {
  const o = at(v, 'change.obligations');
  return {
    obligations: isObj(o) ? { added: strings(o.added), removed: strings(o.removed), changed: strings(o.changed), openFacts: strings(o.openFacts) } : null,
    declaration: normalizeDeclaration(at(v, 'change.declaration')),
    changedFields: strings(at(v, 'change.changedFields')),
  };
}
/**
 * Un titolo composto dal server con un nome mancante («Decidere se  è adeguato per ») non si mostra: si usa il titolo
 * generico dell'attività. Segni: spazi doppi o una preposizione in fondo.
 */
function completeTitle(v: string | null): string | null {
  if (!v) return v;
  if (/\s{2}/.test(v) || /\s(per|di|su|a|da|con|in|tra|fra)\s*$/i.test(v)) return null;
  return explainDpiaInTitle(retireWords(v));
}
/**
 * Testi GENERATI dal server (titoli delle attività, nomi dei passi): niente gergo (owner, change, workflow, evidenza,
 * screening…) e la DPIA spiegata. Le parti tra virgolette (titoli scritti dalle persone) restano identiche.
 */
export function plainServerText(v: string): string {
  return explainDpiaOnce(retireWords(v));
}

export function normalizeTaskListItem(task: unknown): TaskListItem {
  return {
    id: str(task, 'id') ?? '',
    kind: str(task, 'kind') ?? 'action',
    // 0.10.1 (T-211): titoli e contesti arrivano già in parole semplici dalla fonte; quelli scritti da persone, identici
    // il titolo può essere scritto da una persona (M10): si mostra identico
    title: str(task, 'title') ?? t('Attività'),
    summaryTitle: completeTitle(str(task, 'summaryTitle')),
    context: str(task, 'context'),
    // 0.9.9: il codice tolto dal testo (INC-2026-001, DP-011-01…), per chi lo cerca
    consequenceIfIgnored: (() => { const c = str(task, 'consequenceIfIgnored'); return c && plainServerText(c); })(),
    submittedAt: str(task, 'submittedAt'),
    reduction: isObj(at(task, 'reduction'))
      ? {
          meanwhile: str(task, 'reduction.meanwhile'),
          afterLapse: str(task, 'reduction.afterLapse'),
          superseded: str(task, 'reduction.superseded'),
          protect: str(task, 'reduction.protect'),
          outcomeText: str(task, 'reduction.outcomeText'),
        }
      : null,
    summary: str(task, 'note'),
    dueDate: str(task, 'dueDate'),
    systemId: str(task, 'systemId'),
    systemName: str(task, 'systemName'), systemShortName: str(task, 'systemShortName'),
    currentStep: num(task, 'currentStep'),
    totalSteps: num(task, 'totalSteps'),
    unmetConditions: num(task, 'unmetConditions') ?? 0,
    assigneeName: str(task, 'assigneeName'),
    outcome: str(task, 'outcome'),
    module: str(task, 'module'),
    category: str(task, 'category'),
    requestedByName: str(task, 'requestedByName'),
    wizardSessionId: str(task, 'wizardSessionId'),
    dueAt: str(task, 'dueAt'),
    incidentId: str(task, 'incidentId'),
    actionId: str(task, 'actionId'),
    vendorId: str(task, 'vendorId'),
    vendorAssessmentId: str(task, 'vendorAssessmentId'),
    vendorDisputeId: str(task, 'vendorDisputeId'),
    contractId: str(task, 'contractId'),
    decisionPointId: str(task, 'decisionPointId'),
    auditPlanId: str(task, 'auditPlanId'),
    auditEngagementId: str(task, 'auditEngagementId'),
    auditFindingId: str(task, 'auditFindingId'),
    auditInvolvementId: str(task, 'auditInvolvementId'),
    boardReportId: str(task, 'boardReportId'),
    shadowCaseId: str(task, 'shadowCaseId'),
    shadowNeedId: str(task, 'shadowNeedId'),
    assigneeMissing: isObj(at(task, 'assigneeMissing')) ? { reason: str(task, 'assigneeMissing.reason'), need: str(task, 'assigneeMissing.need') } : null,
  };
}

export function normalizeTasks(data: unknown): TaskListItem[] {
  return asArray(data, 'tasks').filter(isObj).map(normalizeTaskListItem);
}

const TASK_ACTIONS: TaskAction[] = ['approve', 'request_integration', 'approve_with_conditions', 'restrict_scope', 'suspend', 'reject', 'complete'];

export function normalizeTaskDetail(task: unknown): TaskDetail {
  const wf = at(task, 'workflow');
  const facts: TaskFact[] = asArray(at(task, 'facts'))
    .map((f): TaskFact | null => (isObj(f) ? { label: str(f, 'label') ?? '', value: str(f, 'value') ?? '', raw: str(f, 'raw') } : null))
    .filter((f): f is TaskFact => !!f && !!(f.label || f.value));
  const conditions: TaskCondition[] = asArray(at(task, 'conditions'))
    .filter(isObj)
    .map((c, i) => ({
      key: str(c, 'key') ?? `c${i}`,
      label: str(c, 'label') ?? t('Condizione'),
      satisfied: bool(c, 'satisfied') === true,
      waivable: bool(c, 'waivable') === true,
      detail: str(c, 'detail'),
      evidenceId: str(c, 'evidenceId'),
    }));
  const proposals = at(task, 'proposals');
  return {
    outcomeRationale: str(task, 'outcomeRationale'),
    ...normalizeTaskListItem(task),
    lastNudgeAt: str(task, 'lastNudgeAt'),
    lastNudgeByName: str(task, 'lastNudgeByName'),
    nudgeCount: num(task, 'nudgeCount') ?? 0,
    canNudge: bool(task, 'canNudge') === true,
    nudgeAvailableAt: str(task, 'nudgeAvailableAt'),
    nudgeBlockedReason: str(task, 'nudgeBlockedReason'),
    lastNudgeMessage: str(task, 'lastNudgeMessage'),
    nudgePhrases: asArray(at(task, 'nudgePhrases')).filter(isObj).map((x) => ({ key: str(x, 'key') ?? '', text: str(x, 'text') ?? '' })).filter((x) => x.key && x.text),
    assigneeRoleNote: str(task, 'assigneeRoleNote'),
    workflow: isObj(wf)
      ? { type: str(wf, 'type') ?? '', name: str(wf, 'name'), currentStep: num(wf, 'currentStep'), steps: normalizeSteps(at(wf, 'steps')) }
      : null,
    facts,
    conditions,
    gateSatisfied: bool(task, 'gateSatisfied') ?? conditions.every((c) => c.satisfied),
    allowedActions: asArray(at(task, 'allowedActions')).filter(
      (a): a is TaskAction => typeof a === 'string' && (TASK_ACTIONS as string[]).includes(a),
    ),
    startedAt: str(task, 'workflow.startedAt'),
    startedByName: str(task, 'workflow.startedByName', 'requestedByName'),
    consequenceIfIgnored: (() => { const c = str(task, 'consequenceIfIgnored'); return c ? plainServerText(c) : null; })(),
    evidenceId: str(task, 'evidenceId'),
    controlId: str(task, 'controlId'),
    proposals: Array.isArray(proposals) ? normalizeProposals(proposals) : null,
    status: str(task, 'status'),
    moduleActive: bool(task, 'moduleActive') !== false,
    declaration: normalizeDeclaration(at(task, 'declaration')),
    actionLabels: isObj(at(task, 'actionLabels'))
      ? (Object.fromEntries(Object.entries(at(task, 'actionLabels') as Obj).filter(([k, v]) => typeof v === 'string' && (TASK_ACTIONS as string[]).includes(k))) as TaskDetail['actionLabels'])
      : null,
    reasonCodes: codeLabels(at(task, 'reasonCodes')),
    outcomes: codeLabels(at(task, 'outcomes')),
    escalationLevel: num(task, 'escalationLevel') ?? 0,
  };
}

function codeLabels(v: unknown): { code: string; label: string }[] {
  return asArray(v)
    .filter(isObj)
    .map((x) => ({ code: str(x, 'code') ?? '', label: str(x, 'label') ?? str(x, 'code') ?? '' }))
    .filter((x) => x.code);
}

function normalizeAuditEvent(e: Obj, i: number): AuditEvent {
  return {
    id: str(e, 'id') ?? `ev-${i}`,
    seq: num(e, 'seq'),
    occurredAt: str(e, 'occurredAt') ?? '',
    // istante di registrazione, se il server lo manda (la storia del fornitore è in ordine di registrazione)
    recordedAt: str(e, 'recordedAt') ?? str(e, 'createdAt'),
    actorName: str(e, 'actorName'),
    actorRole: str(e, 'actorRole'),
    action: str(e, 'action') ?? '',
    summary: str(e, 'summary') ?? str(e, 'action') ?? t('Evento'),
    presentation: str(e, 'presentation'),
    technicalSummary: str(e, 'technicalSummary'),
    codes: strings(at(e, 'codes')),
    rationale: str(e, 'rationale'),
    storyRead: str(e, 'action') === 'wizard.story_read' && isObj(at(e, 'after'))
      ? {
          version: num(e, 'after.storyVersion'),
          quote: str(e, 'after.quote'),
          answers: asArray(at(e, 'after.answers')).filter(isObj).map((a) => ({ code: str(a, 'code') ?? '', answer: str(a, 'answer') ?? '' })),
          examKind: str(e, 'after.examKind'),
        }
      : null,
  };
}

/** GET /systems/:id/audit-trail → { items[], nextBefore }. */
export function normalizeAudit(data: unknown): AuditPage {
  return {
    items: asArray(data, 'items').filter(isObj).map(normalizeAuditEvent),
    nextBefore: num(data, 'nextBefore'),
  };
}

export function normalizeProposals(data: unknown): Proposal[] {
  return asArray(data, 'proposals')
    .filter(isObj)
    .map((p) => {
      const status = str(p, 'status');
      return {
        id: str(p, 'id') ?? '',
        title: str(p, 'title') ?? t('Proposta'),
        body: str(p, 'body') ?? '',
        sources: strings(at(p, 'sources')),
        status: status === 'accepted' || status === 'dismissed' ? status : 'draft',
        systemId: str(p, 'systemId'),
        taskId: str(p, 'taskId'),
        generatedBy: str(p, 'generatedBy'),
      };
    });
}

export function normalizeEvidence(data: unknown): Evidence {
  const v = first(data, 'version');
  return {
    id: str(data, 'id') ?? '',
    systemId: str(data, 'systemId'),
    controlId: str(data, 'controlId'),
    title: str(data, 'title') ?? '',
    kind: str(data, 'kind'),
    status: str(data, 'status') ?? 'submitted',
    version: typeof v === 'number' || typeof v === 'string' ? v : null,
    sha256: str(data, 'sha256'),
    validity: str(data, 'validity'),
    validUntil: str(data, 'validUntil'),
    evidenceDate: str(data, 'evidenceDate'),
    mimeType: str(data, 'mimeType'),
    sizeBytes: num(data, 'sizeBytes'),
    originalFilename: str(data, 'originalFilename'),
    uploadedByName: str(data, 'uploadedByName'),
    uploadedAt: str(data, 'uploadedAt'),
    reviewedByName: str(data, 'reviewedByName'),
    note: str(data, 'note'),
    signedAsOwner: bool(data, 'signedAsOwner'),
  };
}

/** Compatibilità con il nome precedente. */
export const normalizeEvidenceResult = normalizeEvidence;

/** Letture difensive riusate dai moduli API dei presidi (es. incidents.ts). */
export { isObj, at, str, num, bool, strings };
