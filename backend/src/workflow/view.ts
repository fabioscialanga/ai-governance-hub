import { and, eq, isNotNull } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { tasks } from '../db/schema.js';
import { cachedRead, hasReadCache } from '../db/read-cache.js';
import { userNames } from '../domain/compliance.js';
import { iso } from '../util/dates.js';
import { evaluateStep, getSystem, loadDefinitionById, renderTemplate } from './engine.js';
import type { InstanceRow } from './gates.js';
import { loadSubject, SUBJECT_ADAPTERS } from './subjects.js';
import { BUILTIN_DEFINITIONS } from './definitions.js';

/**
 * T-211: nome breve per le persone calcolato dal tipo di percorso (definizione incorporata), non dal testo memorizzato
 * nella versione salvata: così un nome ritirato dal glossario («Shadow AI») non torna nelle schermate.
 */
const BUILTIN_SHORT = new Map(BUILTIN_DEFINITIONS.map((d) => [d.key, d.shortName ?? d.name]));
const BUILTIN_NAME = new Map(BUILTIN_DEFINITIONS.map((d) => [d.key, d.name]));

export type StepState = 'done' | 'current' | 'blocked' | 'todo';
export type WorkflowState = 'blocked' | 'awaiting_you' | 'in_progress';

export type WorkflowView = {
  id: string;
  type: string;
  name: string;
  title: string;
  systemId: string | null;
  status: string;
  currentStep: number;
  totalSteps: number;
  stepLabel: string;
  state: WorkflowState;
  note: string | null;
  startedAt: string | null;
  startedByName: string | null;
  steps: { n: number; key: string; label: string; state: StepState }[];
  blockers: { title: string; ownerName: string | null; dueDate: string | null; taskId: string | null }[];
};

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

const INCIDENT_STATUS: Record<string, string> = {
  triage: 'da classificare',
  containing: 'in contenimento',
  contained: 'contenuto, comunicazioni da verificare',
  analysis: 'contenuto, cause in analisi',
  actions: 'azioni correttive in corso',
  closure_check: 'verifica di chiusura',
  closed: 'chiuso',
  not_an_incident: 'non è un incidente',
};
function incidentNoteContext(s: Record<string, unknown>): Record<string, unknown> {
  const sev = typeof s.severity === 'string' ? s.severity.toUpperCase() : 'gravità da stabilire';
  return { severityLabel: sev, statusLabel: INCIDENT_STATUS[String(s.status)] ?? String(s.status) };
}

/** Vista di un'istanza dal punto di vista di `viewerId` (stati dei passi, blocchi, nota). */
async function openTasksOf(db: Executor, tenantId: string, instanceId: string) {
  if (!hasReadCache(db)) return db.select().from(tasks).where(and(eq(tasks.tenantId, tenantId), eq(tasks.workflowInstanceId, instanceId), eq(tasks.status, 'open')));
  const byInst = await cachedRead(db, `openWorkflowTasks:${tenantId}`, async () => {
    const all = await db.select().from(tasks).where(and(eq(tasks.tenantId, tenantId), isNotNull(tasks.workflowInstanceId), eq(tasks.status, 'open')));
    const m = new Map<string, typeof all>();
    for (const t of all) m.set(t.workflowInstanceId!, [...(m.get(t.workflowInstanceId!) ?? []), t]);
    return m;
  });
  return (byInst.get(instanceId) ?? []).map((t) => ({ ...t }));
}

export async function describeWorkflow(db: Executor, tenantId: string, inst: InstanceRow, viewerId: string | null): Promise<WorkflowView> {
  const def = await loadDefinitionById(db, tenantId, inst.definitionId);
  const system = await getSystem(db, tenantId, inst.systemId);
  const names = await userNames(db, tenantId);
  const cur = inst.currentStepIndex;
  const curStep = def.steps[cur];
  // giro 28 (prestazioni): dentro una lettura memorizzata le attività aperte di TUTTI i percorsi si leggono una volta
  const openTasks = await openTasksOf(db, tenantId, inst.id);

  const active = inst.status === 'active';
  const gate = active ? await evaluateStep(db, tenantId, inst, curStep, viewerId) : [];
  const unmet = gate.filter((c) => !c.satisfied && c.type !== 'segregation_of_duties');
  const resolving = openTasks.filter((t) => t.kind === 'action' && t.resolvesCondition);
  const blocked = active && curStep.kind === 'task' && unmet.length > 0 && resolving.some((t) => t.stepKey === curStep.key);
  const awaiting = active && openTasks.some((t) => t.kind === 'decision' && viewerId && t.assigneeId === viewerId);

  const steps: WorkflowView['steps'] = [];
  for (let i = 0; i < def.steps.length; i++) {
    const s = def.steps[i];
    let state: StepState;
    if (!active && inst.status === 'completed') state = 'done';
    else if (i < cur) {
      state = 'done';
      if (s.checks.length) {
        const checks = await evaluateStep(db, tenantId, inst, s, viewerId, s.checks);
        if (checks.some((c) => !c.satisfied)) state = 'blocked';
      }
    } else if (i === cur) state = blocked || inst.status === 'suspended' ? 'blocked' : 'current';
    else state = 'todo';
    steps.push({ n: i + 1, key: s.key, label: s.label, state });
  }

  const blockers: WorkflowView['blockers'] = resolving.map((t) => ({
    title: t.title,
    ownerName: t.assigneeId ? names.get(t.assigneeId) ?? null : null,
    dueDate: t.dueDate,
    taskId: t.id,
  }));

  const state: WorkflowState = awaiting ? 'awaiting_you' : blocked ? 'blocked' : 'in_progress';
  let note: string | null;
  // MVP 2 (C-4): per i percorsi su un oggetto la nota mostra lo stato di dominio (es. gravità e stato dell'incidente)
  const subject = inst.subjectType ? await loadSubject(db, tenantId, inst.subjectType, inst.subjectId) : null;
  // MVP 2, tappa 2: per gli altri oggetti (fornitori) i campi dell'oggetto riempiono il modello della nota
  const subjectCtx = subject ? (inst.subjectType === 'incident' ? incidentNoteContext(subject) : subject) : {};
  if (blocked) note = unmet.map((c) => c.summary ?? c.label).join(', ');
  else note = renderTemplate(def.noteTemplate, system, { ...(inst.context ?? {}), ...subjectCtx }) ?? lowerFirst(curStep.label);

  return {
    id: inst.id,
    type: def.key,
    name: BUILTIN_NAME.get(def.key) ?? def.name,
    title: `${BUILTIN_SHORT.get(def.key) ?? def.shortName} · ${(subject && inst.subjectType && SUBJECT_ADAPTERS[inst.subjectType]?.label?.(subject)) || system?.name || inst.subject || ''}`.trim(),
    systemId: inst.systemId,
    status: inst.status,
    currentStep: cur + 1,
    totalSteps: def.steps.length,
    stepLabel: curStep.label,
    state,
    note,
    startedAt: iso(inst.startedAt),
    startedByName: inst.startedBy ? names.get(inst.startedBy) ?? null : null,
    steps,
    blockers,
  };
}
