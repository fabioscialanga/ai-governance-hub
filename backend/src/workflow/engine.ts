/**
 * Motore di workflow generico. Non conosce alcun workflow specifico: legge la definizione (dato)
 * dalla tabella `workflow_definitions`, valuta i gate con il registro delle condizioni e applica
 * transizioni ed effetti dichiarati. Ogni transizione e decisione scrive un evento di registro
 * nella stessa transazione.
 */
import { decideDecisionParty, decideTaskAct, ensureOrigins, pickDecider, withOrigins, type CheckedParties, type Parties } from '../domain/policy.js';
import { and, asc, eq, inArray, desc } from 'drizzle-orm';
import type { Tx, Executor } from '../db/client.js';
import { aiSystems, controls, decisions, evidence, tasks, tenants, users, workflowDefinitions, workflowInstances, type ConditionSpec } from '../db/schema.js';
import { SUBJECT_ADAPTERS, loadSubject } from './subjects.js';
import { evalWhen, type WhenScope } from './when.js';
import { addDuration, now, romeDay } from '../util/clock.js';
import { enqueueNotification, usersWithRoles } from '../notifications/index.js';
import { incidentPolicyDue } from '../incidents/due.js';
import type { Principal } from '../auth/types.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, forbidden, notFound, validationError } from '../errors.js';
import { addDays, today } from '../util/dates.js';
import { latestByControl, userNames } from '../domain/compliance.js';
import { participle } from '../domain/vocabulary.js';
import { assertNoOpenWizardReview, cancelOpenWizardReviews } from '../domain/wizard-guard.js';
import { activeModules } from '../domain/modules.js';
import {
  APPROVAL_ACTIONS,
  workflowDefinitionSchema,
  type AssigneeSpec,
  type DecisionAction,
  type DueSpec,
  type Effect,
  type StepDef,
  type UserRef,
  type When,
  type WorkflowDefinition,
} from './definition-schema.js';
import { assertKnownConditionTypes, evaluateConditions, uploadersSince, type ConditionResult, type GateContext, type InstanceRow, type SystemRow } from './gates.js';
import { cachedRead } from '../db/read-cache.js';

export type EngineCtx = { db: Tx; tenantId: string; actor: Principal | null };
export type TaskRow = typeof tasks.$inferSelect;

// ---------------------------------------------------------------- definizioni

const defCache = new Map<string, WorkflowDefinition>();

export function parseDefinition(raw: unknown): WorkflowDefinition {
  const def = workflowDefinitionSchema.parse(raw);
  for (const s of def.steps) assertKnownConditionTypes([...s.gate, ...s.checks]);
  // E6: `set_subject` solo sui campi in elenco chiuso del tipo di oggetto (campo non ammesso → errore di definizione)
  const adapter = SUBJECT_ADAPTERS[def.subject];
  const allEffects = [...def.onComplete, ...def.steps.flatMap((s) => [...s.onEnter, ...Object.values(s.actions ?? {}).flatMap((a) => a?.effects ?? [])])];
  for (const e of allEffects) {
    if (e.type !== 'set_subject') continue;
    if (!adapter) throw new Error(`Effetto set_subject non ammesso per l'oggetto ${def.subject}`);
    for (const f of Object.keys(e.fields)) if (!adapter.settable.has(f)) throw new Error(`Effetto set_subject non ammesso sul campo ${f}`);
  }
  return def;
}

// ---------------------------------------------------------------- MVP 2: oggetto, persone, scadenze

export async function tenantModeOf(db: Executor, tenantId: string): Promise<'light' | 'enterprise'> {
  return cachedRead(db, `tenantMode:${tenantId}`, async () => {
    const [t] = await db.select({ m: tenants.governanceMode }).from(tenants).where(eq(tenants.id, tenantId));
    return t?.m === 'enterprise' ? 'enterprise' : 'light';
  });
}

async function whenScope(db: Executor, tenantId: string, inst: InstanceRow | null, system: SystemRow | null): Promise<WhenScope> {
  return {
    subject: inst ? await loadSubject(db, tenantId, inst.subjectType, inst.subjectId) : null,
    systemProfile: system?.profile ?? null,
    tenantMode: await tenantModeOf(db, tenantId),
  };
}

/** Persone indicate da riferimenti (E2, E9): sempre risolte sul server, da dati persistiti. */
export async function resolveUserRefs(db: Executor, tenantId: string, inst: InstanceRow | null, refs: readonly (UserRef | string)[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (refs.length === 0) return out;
  const system = inst ? await getSystem(db, tenantId, inst.systemId) : null;
  const subject = inst ? await loadSubject(db, tenantId, inst.subjectType, inst.subjectId) : null;
  for (const r of refs) {
    if (r === 'system_owner') {
      if (system?.ownerId) out.add(system.ownerId);
    } else if (r === 'action_owners') {
      const a = inst?.subjectType ? SUBJECT_ADAPTERS[inst.subjectType] : undefined;
      if (a && inst?.subjectId) for (const u of await a.actionOwners(db, tenantId, inst.subjectId)) out.add(u);
    } else if (r.startsWith('subject:')) {
      const v = subject?.[r.slice(8)];
      if (typeof v === 'string') out.add(v);
      // MVP 2, tappa 2 (T-145): un campo dell'oggetto può elencare più persone (es. chi ha istruito la verifica)
      else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string') out.add(x);
    } else if (r.startsWith('step:')) {
      const v = inst?.stepActors?.[r.slice(5)];
      if (v) out.add(v);
    } else if (r.startsWith('role:')) {
      for (const u of await usersWithRoles(db, tenantId, [r.slice(5)])) out.add(u);
    }
  }
  return out;
}

/** E2: assegnatario di un passo o di un'attività creata da un effetto. `null` = nessuno disponibile. */
async function resolveAssignee(
  db: Executor,
  tenantId: string,
  inst: InstanceRow | null,
  spec: AssigneeSpec,
  base: Parties,
): Promise<string | null> {
  const system = inst ? await getSystem(db, tenantId, inst.systemId) : null;
  if (spec.type === 'first_of') {
    const scope = await whenScope(db, tenantId, inst, system);
    for (const o of spec.options) {
      if (!evalWhen(o.when as When | undefined, scope)) continue;
      return resolveAssignee(db, tenantId, inst, o.assignee, base);
    }
    return null;
  }
  // giro 23 (T-229): esclusi del passo e dell'incarico uniti, poi UNA espansione per origine (nei due versi)
  const ex: Parties = new Map(base);
  if (spec.type === 'role') for (const u of await resolveUserRefs(db, tenantId, inst, spec.exclude ?? [])) if (!ex.has(u)) ex.set(u, 'è esclusa da questo incarico');
  const excluded = await ensureOrigins(db, tenantId, ex);
  if (spec.type === 'system_owner') return system?.ownerId && !excluded.has(system.ownerId) ? system.ownerId : null;
  if (spec.type === 'subject_user') {
    const subject = inst ? await loadSubject(db, tenantId, inst.subjectType, inst.subjectId) : null;
    const v = subject?.[spec.field];
    if (typeof v !== 'string' || excluded.has(v)) return null;
    const [u] = await db.select({ id: users.id }).from(users).where(and(eq(users.tenantId, tenantId), eq(users.id, v), eq(users.active, true)));
    return u?.id ?? null;
  }
  if (spec.type === 'role') {
    // T-202: la scelta passa dal punto unico (ordine di preferenza dei ruoli, mai gli esclusi né i loro legati)
    return (await pickDecider(db, tenantId, { roles: spec.roles, parties: excluded })).userId;
  }
  return null;
}

/** E3: istante di scadenza. `policy` legge il termine dalla politica del tenant per l'oggetto (es. gravità al triage). */
export async function computeDue(db: Executor, tenantId: string, inst: InstanceRow | null, due: DueSpec, stepStart: Date = now()): Promise<Date | null> {
  const subject = inst ? await loadSubject(db, tenantId, inst.subjectType, inst.subjectId) : null;
  if (due.policy) {
    if (due.policy.startsWith('incident.') && subject) return incidentPolicyDue(db, tenantId, subject, due.policy);
    return null;
  }
  let base = stepStart;
  if (due.from !== 'step_start') {
    const v = subject?.[due.from.slice(8)];
    if (v instanceof Date) base = v;
    else if (typeof v === 'string') base = new Date(v);
    else return null;
  }
  return addDuration(base, due);
}

export async function loadDefinitionById(db: Executor, tenantId: string, id: string): Promise<WorkflowDefinition> {
  const cached = defCache.get(id);
  if (cached) return cached;
  const [row] = await db
    .select()
    .from(workflowDefinitions)
    .where(and(eq(workflowDefinitions.tenantId, tenantId), eq(workflowDefinitions.id, id)));
  if (!row) throw new Error(`Definizione di workflow ${id} assente`);
  const def = parseDefinition(row.definition);
  defCache.set(id, def);
  return def;
}

export async function loadActiveDefinition(db: Executor, tenantId: string, key: string) {
  const [row] = await db
    .select()
    .from(workflowDefinitions)
    .where(and(eq(workflowDefinitions.tenantId, tenantId), eq(workflowDefinitions.key, key), eq(workflowDefinitions.active, true)))
    .orderBy(desc(workflowDefinitions.version))
    .limit(1);
  if (!row) throw new AppError(500, 'WORKFLOW_DEFINITION_MISSING', `Definizione di workflow "${key}" non configurata`);
  return { row, def: await loadDefinitionById(db, tenantId, row.id) };
}

// ---------------------------------------------------------------- utilità

export async function getSystem(db: Executor, tenantId: string, id: string | null): Promise<SystemRow | null> {
  if (!id) return null;
  const s = await cachedRead(db, `system:${tenantId}:${id}`, async () => (await db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, id))))[0] ?? null);
  return s ? { ...s } : null;
}

export function renderTemplate(tpl: string | undefined, system: SystemRow | null, context: Record<string, unknown>): string | null {
  if (!tpl) return null;
  return tpl.replace(/\{(\w+)\}/g, (_m, k: string) => {
    if (k === 'system') return system?.name ?? '';
    const v = context[k];
    return v === undefined || v === null ? '' : String(v);
  });
}

/** Come `renderTemplate`, ma un titolo con un valore mancante non si compone: null (vale il titolo generico). */
export function renderTitle(tpl: string | undefined, system: SystemRow | null, context: Record<string, unknown>): string | null {
  if (!tpl) return null;
  const missing = [...tpl.matchAll(/\{(\w+)\}/g)].some(([, k]) => (k === 'system' ? !system?.name : context[k] === undefined || context[k] === null || String(context[k]).trim() === ''));
  return missing ? null : renderTemplate(tpl, system, context);
}


/**
 * Parti in causa aggiuntive di una categoria di attività (registrate dal presidio): chi chiede, propone, dichiara o
 * compila l'oggetto della decisione, quando non è già `assessedBy` / `requestedBy`.
 */
export type TaskPartiesFn = (db: Executor, tenantId: string, task: Pick<TaskRow, 'id' | 'category' | 'subjectType' | 'subjectId' | 'systemId' | 'resolvesCondition' | 'assessedBy' | 'requestedBy'>) => Promise<Parties>;
const TASK_PARTIES = new Map<string, TaskPartiesFn>();
export function registerTaskParties(category: string, fn: TaskPartiesFn): void {
  TASK_PARTIES.set(category, fn);
}

/**
 * Chi non può decidere il passo o l'attività (segregazione dei compiti, dati persistiti sul server), CON il motivo e
 * CON le origini (giro 23, T-229: chiusura nei due versi, 12 mesi). Stessa funzione per la scelta di chi riceve la
 * decisione (`createStepTask`, `pickDecider`) e per il controllo all'atto (`decide`, condizione di segregazione).
 */
type SegTask = Pick<TaskRow, 'assessedBy'> & Partial<Pick<TaskRow, 'id' | 'category' | 'subjectType' | 'subjectId' | 'systemId' | 'resolvesCondition' | 'requestedBy'>>;
export async function segregationExcluded(db: Executor, tenantId: string, inst: InstanceRow | null, step: StepDef | null, task: SegTask | null): Promise<CheckedParties> {
  return withOrigins(db, tenantId, await segregationBase(db, tenantId, inst, step, task), task?.id ?? null);
}
/** Le stesse parti, SENZA ancora le origini (per unirle ad altre prima dell'unica espansione). */
export async function segregationBase(db: Executor, tenantId: string, inst: InstanceRow | null, step: StepDef | null, task: SegTask | null): Promise<Parties> {
  const m: Parties = new Map();
  const add = (u: string | null | undefined, why: string) => {
    if (u && !m.has(u)) m.set(u, why);
  };
  add(task?.assessedBy, 'ha istruito o chiesto questa decisione');
  // `requestedBy` da solo non fa parte in causa (chi apre una richiesta può essere chi poi la decide, es. HR che concede):
  // gli atti in cui chi chiede non decide lo dichiarano con `assessedBy` o con le parti della categoria
  if (inst && step) {
    for (const k of step.segregationFrom) add(inst.stepActors?.[k], `ha eseguito il passo «${k}»`);
    if (inst.systemId && step.segregationEvidenceKinds.length) {
      for (const u of await uploadersSince(db, tenantId, inst.systemId, step.segregationEvidenceKinds, inst.startedAt)) add(u, 'ha caricato una prova esaminata in questa decisione');
    }
    // E9: persone dell'oggetto escluse (es. autore dell'analisi, responsabile dell'impiego, responsabili delle azioni)
    for (const u of await resolveUserRefs(db, tenantId, inst, step.segregationFromUsers ?? [])) add(u, 'è parte dell’oggetto di questa decisione');
  }
  const extra = task?.category ? TASK_PARTIES.get(task.category) : undefined;
  if (extra && task?.id) for (const [u, why] of await extra(db, tenantId, task as any)) add(u, why);
  return m;
}

/** Contesto di valutazione delle condizioni: con l'oggetto del percorso (E1) e la modalità del tenant (E5). */
async function gateContext(
  db: Executor,
  tenantId: string,
  inst: InstanceRow | null,
  system: SystemRow | null,
  since: Date,
  actorId: string | null,
  excluded: CheckedParties,
  subjectRef?: { type: string | null; id: string | null },
): Promise<GateContext> {
  const sType = inst?.subjectType ?? subjectRef?.type ?? null;
  const sId = inst?.subjectId ?? subjectRef?.id ?? null;
  return {
    db,
    tenantId,
    system,
    instance: inst,
    since,
    actorId,
    segregationExcluded: excluded,
    names: await userNames(db, tenantId),
    subjectType: sType,
    subject: await loadSubject(db, tenantId, sType, sId),
    tenantMode: await tenantModeOf(db, tenantId),
  };
}

/** Valuta le condizioni di un passo (gate o checks) per un utente. */
export async function evaluateStep(
  db: Executor,
  tenantId: string,
  inst: InstanceRow,
  step: StepDef,
  actorId: string | null,
  specs: ConditionSpec[] = step.gate,
): Promise<ConditionResult[]> {
  const system = await getSystem(db, tenantId, inst.systemId);
  return evaluateConditions(specs, await gateContext(db, tenantId, inst, system, inst.startedAt, actorId, await segregationExcluded(db, tenantId, inst, step, null)));
}

/** Valuta il gate di un task (di workflow o autonomo) dal punto di vista di `actorId`. */
export async function evaluateTaskGate(db: Executor, tenantId: string, task: TaskRow, actorId: string | null) {
  if (task.workflowInstanceId) {
    const inst = await getInstance(db, tenantId, task.workflowInstanceId);
    const def = await loadDefinitionById(db, tenantId, inst.definitionId);
    const step = def.steps.find((s) => s.key === task.stepKey) ?? null;
    if (!step) return { conditions: [] as ConditionResult[], inst, def, step: null };
    const system = await getSystem(db, tenantId, inst.systemId);
    const conditions = await evaluateConditions(
      step.gate,
      await gateContext(db, tenantId, inst, system, inst.startedAt, actorId, await segregationExcluded(db, tenantId, inst, step, task)),
    );
    return { conditions, inst, def, step };
  }
  const system = await getSystem(db, tenantId, task.systemId);
  const conditions = await evaluateConditions(
    task.gate ?? [],
    await gateContext(db, tenantId, null, system, task.createdAt, actorId, await segregationExcluded(db, tenantId, null, null, task), {
      type: task.subjectType,
      id: task.subjectId,
    }),
  );
  return { conditions, inst: null, def: null, step: null };
}

export async function getInstance(db: Executor, tenantId: string, id: string, lock = false): Promise<InstanceRow> {
  const q = db.select().from(workflowInstances).where(and(eq(workflowInstances.tenantId, tenantId), eq(workflowInstances.id, id)));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw notFound('Workflow');
  return row;
}

// ---------------------------------------------------------------- effetti

const EFFECT_FIELDS = new Set([
  'lifecycleStatus',
  'riskLevel',
  'aiActCategory',
  'aiActClassStatus',
  'scopeRestriction',
  'lastReviewDate',
  'activationDate',
]);

/**
 * Effetto "approve_evidence": la decisione approva ESATTAMENTE l'evidenza valutata dal gate (`gateEvidence`),
 * riletta con lock nella stessa transazione (SEC-66): deve essere ancora la versione corrente del suo controllo,
 * in attesa di verifica, firmata dall'owner al caricamento se il gate lo richiedeva, e non caricata da chi decide.
 * Senza un'evidenza indicata dal gate (es. nota di classificazione) si approva la versione corrente, sotto lock.
 */
async function approveEvidenceByDecision(
  ctx: EngineCtx,
  system: SystemRow,
  kind: string,
  rationale: string | null,
  gateEvidence?: { evidenceId: string; requireSigned: boolean },
): Promise<void> {
  const actor = ctx.actor;
  if (!actor) return;
  const ctrls = await ctx.db
    .select({ id: controls.id })
    .from(controls)
    .where(and(eq(controls.tenantId, ctx.tenantId), eq(controls.systemId, system.id), eq(controls.evidenceKind, kind)))
    .for('update');
  if (ctrls.length === 0) return;
  const rows = await ctx.db
    .select()
    .from(evidence)
    .where(and(eq(evidence.tenantId, ctx.tenantId), inArray(evidence.controlId, ctrls.map((c) => c.id))))
    .for('update');
  const latest = latestByControl(rows);
  let target: (typeof rows)[number] | undefined;
  if (gateEvidence) {
    target = rows.find((e) => e.id === gateEvidence.evidenceId);
    const stillCurrent = target && latest.get(target.controlId)?.id === target.id;
    if (!target || !stillCurrent || target.status === 'rejected' || (gateEvidence.requireSigned && !target.signedAsOwner)) {
      throw conflict('WORKFLOW_STATE_CHANGED', 'L’evidenza valutata dal gate è cambiata nel frattempo: ricarica la decisione', {
        evidenceId: gateEvidence.evidenceId,
      });
    }
    if (target.status !== 'submitted') return; // già approvata
  } else {
    target = [...latest.values()].sort((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime())[0];
    if (!target || target.status !== 'submitted') return;
  }
  if (target.uploadedBy === actor.userId) return; // SoD-2: chi ha caricato non approva
  await ctx.db
    .update(evidence)
    .set({ status: 'approved', reviewedBy: actor.userId, reviewedAt: new Date(), reviewRationale: rationale })
    .where(and(eq(evidence.tenantId, ctx.tenantId), eq(evidence.id, target.id)));
  await ctx.db
    .update(tasks)
    .set({ status: 'done', outcome: 'approved', outcomeRationale: rationale, completedBy: actor.userId, completedAt: new Date() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.evidenceId, target.id), eq(tasks.status, 'open')));
  await recordEvent(ctx.db, actor, ctx.tenantId, {
    action: 'evidence.approved',
    entityType: 'evidence',
    entityId: target.id,
    systemId: system.id,
    summary: `${target.title} approvata con la decisione`,
    rationale,
    before: { status: 'submitted' },
    after: { status: 'approved', kind: target.kind, version: target.version, sha256: target.sha256, via: 'decision' },
  });
}

/** Handler per le decisioni fuori workflow di categorie speciali (dichiarazioni, presidi, sperimentazioni). */
export type StandaloneHandler = (ctx: EngineCtx, task: TaskRow, input: DecisionInput) => Promise<void>;
const STANDALONE_HANDLERS = new Map<string, StandaloneHandler>();
export function registerStandaloneHandler(category: string, fn: StandaloneHandler): void {
  STANDALONE_HANDLERS.set(category, fn);
}

export async function applyEffects(
  ctx: EngineCtx,
  systemId: string | null,
  effects: Effect[],
  context: Record<string, unknown>,
  decision?: { rationale: string; conditions: string[] },
  cause?: string,
  gateEvidence: Record<string, { evidenceId: string; requireSigned: boolean }> = {},
): Promise<void> {
  if (!systemId || effects.length === 0) return;
  const system = await getSystem(ctx.db, ctx.tenantId, systemId);
  if (!system) return;
  for (const eff of effects) {
    if (eff.type === 'approve_evidence') {
      await approveEvidenceByDecision(ctx, system, eff.kind, decision?.rationale ?? null, gateEvidence[eff.kind]);
    }
  }
  const patch: Record<string, unknown> = {};
  for (const eff of effects) {
    if (eff.type !== 'set_system') continue;
    for (const [field, spec] of Object.entries(eff.fields)) {
      if (!EFFECT_FIELDS.has(field)) throw new Error(`Effetto non ammesso sul campo ${field}`);
      let v: unknown = spec;
      if (spec && typeof spec === 'object') {
        if ('fromContext' in spec) {
          v = context[spec.fromContext];
          if (v === undefined || v === null) continue;
        } else if ('today' in spec) v = today();
        else if ('fromDecision' in spec) {
          if (!decision) continue;
          v = spec.fromDecision === 'conditions' && decision.conditions.length ? decision.conditions.join('; ') : decision.rationale;
        }
      }
      patch[field] = v;
    }
  }
  const changed = Object.keys(patch).filter((k) => (system as Record<string, unknown>)[k] !== patch[k]);
  if (changed.length === 0) return;
  // con un esame del Wizard aperto la classificazione si conferma solo con l'esame (T-93, SEC-W18)
  if (changed.some((k) => k === 'aiActCategory' || k === 'aiActClassStatus')) {
    await assertNoOpenWizardReview(ctx.db, ctx.tenantId, systemId, 'la classificazione');
  }
  // un impiego sospeso o ritirato non lascia un esame del Wizard aperto: lo si annulla con un evento (T-100)
  if (changed.includes('lifecycleStatus') && ['suspended', 'retired'].includes(String(patch.lifecycleStatus))) {
    await cancelOpenWizardReviews(ctx.db, ctx.actor, ctx.tenantId, systemId, `l’impiego ${system.name} passa a «${patch.lifecycleStatus === 'retired' ? 'ritirato' : 'sospeso'}»${cause ? ` (${cause})` : ''}`);
  }
  const before = Object.fromEntries(changed.map((k) => [k, (system as Record<string, unknown>)[k] ?? null]));
  const after = Object.fromEntries(changed.map((k) => [k, patch[k]]));
  await ctx.db
    .update(aiSystems)
    .set({ ...(after as Partial<SystemRow>), updatedAt: new Date() })
    .where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, systemId)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'system.updated_by_workflow',
    entityType: 'ai_system',
    entityId: systemId,
    systemId,
    summary: `Scheda di ${system.name} aggiornata${cause ? ` (${cause})` : ''}: ${changed.join(', ')}`,
    rationale: decision?.rationale ?? null,
    before,
    after,
  });
}

/** Valore di un effetto (`{ now }`, `{ actor }`, `{ fromDecision }`…), sempre calcolato dal server. */
function effectValueOf(
  ctx: EngineCtx,
  spec: unknown,
  context: Record<string, unknown>,
  decision?: DecisionInput,
): { skip: boolean; value: unknown } {
  if (spec && typeof spec === 'object') {
    const s = spec as Record<string, unknown>;
    if ('fromContext' in s) {
      const v = context[String(s.fromContext)];
      return v === undefined || v === null ? { skip: true, value: null } : { skip: false, value: v };
    }
    if ('today' in s) return { skip: false, value: today() };
    if ('now' in s) return { skip: false, value: now() };
    if ('actor' in s) return { skip: false, value: ctx.actor?.userId ?? null };
    if ('fromDecision' in s) {
      if (!decision) return { skip: true, value: null };
      if (s.fromDecision === 'conditions') return { skip: false, value: decision.conditions.length ? decision.conditions.join('; ') : decision.rationale };
      if (s.fromDecision === 'reasonCode') return decision.reasonCode ? { skip: false, value: decision.reasonCode } : { skip: true, value: null };
      return { skip: false, value: decision.rationale };
    }
  }
  return { skip: false, value: spec };
}

/**
 * MVP 2 (E6): effetti di un'istanza. Gestisce `set_subject`, `create_task`, `notify`, `cancel_workflow`,
 * `start_workflow` (ciascuno con `when` facoltativo) e passa `set_system`/`approve_evidence` ad `applyEffects`.
 * Restituisce `cancelled = true` se l'istanza è stata annullata.
 */
export async function applyInstanceEffects(
  ctx: EngineCtx,
  inst: InstanceRow,
  def: WorkflowDefinition,
  effects: Effect[],
  cause: string,
  decision?: DecisionInput,
  gateEvidence: Record<string, { evidenceId: string; requireSigned: boolean }> = {},
): Promise<{ cancelled: boolean }> {
  let cancelled = false;
  const context = inst.context ?? {};
  const system = await getSystem(ctx.db, ctx.tenantId, inst.systemId);
  const scope = async () => whenScope(ctx.db, ctx.tenantId, inst, system);
  for (const eff of effects) {
    if (eff.type === 'set_system' || eff.type === 'approve_evidence') continue;
    if ('when' in eff && eff.when && !evalWhen(eff.when as When, await scope())) continue;
    if (eff.type === 'set_subject') {
      const adapter = inst.subjectType ? SUBJECT_ADAPTERS[inst.subjectType] : undefined;
      if (!adapter || !inst.subjectId) throw new Error(`set_subject senza oggetto nel percorso ${def.key}`);
      const patch: Record<string, unknown> = {};
      for (const [f, spec] of Object.entries(eff.fields)) {
        if (!adapter.settable.has(f)) throw new Error(`Effetto set_subject non ammesso sul campo ${f}`);
        const v = effectValueOf(ctx, spec, context, decision);
        if (!v.skip) patch[f] = v.value;
      }
      await adapter.set(ctx.db, ctx.tenantId, ctx.actor, inst.subjectId, patch, cause);
    } else if (eff.type === 'create_task') {
      // MVP 2, tappa 2 (C-ENG-04): su un oggetto con più impieghi serviti, un'attività per ciascun responsabile
      const adapter = inst.subjectType ? SUBJECT_ADAPTERS[inst.subjectType] : undefined;
      const multi = eff.assignee.type === 'system_owner' && adapter?.systemOwners && inst.subjectId ? await adapter.systemOwners(ctx.db, ctx.tenantId, inst.subjectId) : null;
      const assignees = multi ?? [await resolveAssignee(ctx.db, ctx.tenantId, inst, eff.assignee, new Map())];
      const dueAt = eff.due ? await computeDue(ctx.db, ctx.tenantId, inst, eff.due) : null;
      for (const assigneeId of assignees) {
      const [t] = await ctx.db
        .insert(tasks)
        .values({
          tenantId: ctx.tenantId,
          workflowInstanceId: inst.id,
          stepKey: def.steps[inst.currentStepIndex]?.key ?? null,
          isStepTask: false,
          systemId: inst.systemId,
          kind: 'action',
          category: eff.category ?? def.steps[inst.currentStepIndex]?.category ?? 'workflow',
          module: inst.module,
          title: eff.title,
          contextLabel: system ? `${def.shortName} · ${system.name}` : def.shortName,
          dueDate: dueAt ? romeDay(dueAt) : null,
          dueAt,
          escalation: 'default',
          assigneeId,
          requestedBy: null,
          resolvesCondition: eff.resolvesCondition ?? null,
          subjectType: inst.subjectType,
          subjectId: inst.subjectId,
          createdAt: now(),
        })
        .returning();
      if (assigneeId) await notifyAssigned(ctx, t, inst);
      }
    } else if (eff.type === 'notify') {
      const to = await resolveUserRefs(ctx.db, ctx.tenantId, inst, eff.to);
      const subjectLabel = await subjectTitle(ctx, inst);
      const title = NOTIFY_TITLES[eff.event]?.(subjectLabel) ?? `${def.shortName}: aggiornamento su ${subjectLabel}`;
      await enqueueNotification(ctx.db, ctx.tenantId, {
        userIds: [...to],
        event: eff.event,
        title,
        urgent: eff.urgent,
        link: inst.subjectType && inst.subjectId && SUBJECT_LINK_KINDS.has(inst.subjectType) ? { kind: inst.subjectType as 'incident', id: inst.subjectId } : null,
      });
      const names = await userNames(ctx.db, ctx.tenantId);
      await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
        action: eff.event,
        entityType: inst.subjectType ?? 'workflow',
        entityId: inst.subjectId ?? inst.id,
        systemId: inst.systemId,
        summary: `${title}: informati ${[...to].map((u) => names.get(u) ?? 'utente').join(', ') || 'nessuno (nessun destinatario attivo)'}`,
        after: { to: [...to], refs: eff.to, urgent: eff.urgent },
      });
    } else if (eff.type === 'cancel_workflow') {
      await cancelWorkflow(ctx, inst.id, decision?.rationale ?? cause);
      cancelled = true;
    } else if (eff.type === 'start_workflow') {
      await startWorkflow(ctx, { key: eff.key, systemId: inst.systemId, subjectType: inst.subjectType, subjectId: inst.subjectId, rationale: cause });
    }
  }
  await applyEffects(ctx, inst.systemId, effects, context, decision, cause, gateEvidence);
  return { cancelled };
}

const NOTIFY_TITLES: Record<string, (s: string) => string> = {
  'incident.reported': (s) => `Nuova segnalazione: ${s}`,
  'incident.triaged': (s) => `${s} è stato classificato`,
  'incident.escalated': (s) => `Incidente grave da seguire: ${s}`,
  'incident.board_information': (s) => `Informazione al vertice: ${s}`,
  'incident.closed': (s) => `${s} è stato chiuso`,
  // MVP 2, tappa 2
  'vendor.assessed': (s) => `Verifica del fornitore decisa: ${s}`,
};
/** oggetti dei percorsi con una pagina propria: la notifica porta lì (MVP 2) */
const SUBJECT_LINK_KINDS = new Set(['incident', 'vendor_assessment', 'vendor_dispute', 'contract']);

async function subjectTitle(ctx: EngineCtx, inst: InstanceRow): Promise<string> {
  const s = await loadSubject(ctx.db, ctx.tenantId, inst.subjectType, inst.subjectId);
  const system = await getSystem(ctx.db, ctx.tenantId, inst.systemId);
  const adapter = inst.subjectType ? SUBJECT_ADAPTERS[inst.subjectType] : undefined;
  if (s && adapter?.label) return adapter.label(s);
  // T-211: il nome dell'oggetto, non il codice interno (il codice ha il suo campo)
  if (s && typeof s.title === 'string') return `«${s.title}»${system ? ` · ${system.name}` : ''}`;
  return system?.name ?? 'percorso';
}

async function notifyAssigned(ctx: EngineCtx, t: TaskRow, inst: InstanceRow | null): Promise<void> {
  if (!t.assigneeId) return;
  const label = inst ? await subjectTitle(ctx, inst) : null;
  await enqueueNotification(ctx.db, ctx.tenantId, {
    userIds: [t.assigneeId],
    event: 'task.assigned',
    title: `Hai un'attività: ${t.title}${label ? ` (${label})` : ''}`,
    urgent: !!t.dueAt && t.dueAt.getTime() - now().getTime() < 24 * 3_600_000,
    link: { kind: 'task', id: t.id },
  });
}

/** E6: annulla un percorso con le sue attività aperte (evento di registro). */
export async function cancelWorkflow(ctx: EngineCtx, instanceId: string, rationale: string): Promise<void> {
  const inst = await getInstance(ctx.db, ctx.tenantId, instanceId, true);
  if (inst.status !== 'active') return;
  await ctx.db
    .update(workflowInstances)
    .set({ status: 'cancelled', completedAt: now(), updatedAt: now() })
    .where(and(eq(workflowInstances.tenantId, ctx.tenantId), eq(workflowInstances.id, inst.id)));
  await ctx.db
    .update(tasks)
    .set({ status: 'cancelled', outcome: 'workflow_cancelled', completedAt: now() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.workflowInstanceId, inst.id), eq(tasks.status, 'open')));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'workflow.cancelled',
    entityType: 'workflow',
    entityId: inst.id,
    systemId: inst.systemId,
    summary: `Percorso annullato`,
    rationale,
    before: { status: 'active' },
    after: { status: 'cancelled' },
  });
}

/**
 * MVP 2: completa il passo operativo corrente `stepKey` per conto di un'operazione di dominio (es. la
 * classificazione dell'incidente): valuta il gate dal punto di vista di chi agisce (409 se non soddisfatto),
 * chiude le attività principali aperte del passo e avanza. Le regole di chi può agire le verifica la rotta.
 * `strict = false`: se il gate non è soddisfatto non fa nulla (avanzamento opportunistico).
 */
export async function completeStepFor(ctx: EngineCtx, instanceId: string, stepKey: string, rationale: string | null, strict = true): Promise<boolean> {
  const inst = await getInstance(ctx.db, ctx.tenantId, instanceId, true);
  if (inst.status !== 'active') return false;
  const def = await loadDefinitionById(ctx.db, ctx.tenantId, inst.definitionId);
  const step = def.steps[inst.currentStepIndex];
  if (step.key !== stepKey || step.kind !== 'task') {
    if (strict) throw conflict('WORKFLOW_STATE_CHANGED', 'Il percorso non è più in questo passo');
    return false;
  }
  const gate = await evaluateStep(ctx.db, ctx.tenantId, inst, step, ctx.actor?.userId ?? null);
  const unmet = gate.filter((c) => !c.satisfied);
  if (unmet.length) {
    if (strict) throw unmetError(unmet);
    return false;
  }
  await ctx.db
    .update(tasks)
    .set({ status: 'done', outcome: 'completed', outcomeRationale: rationale, completedBy: ctx.actor?.userId ?? null, completedAt: now() })
    .where(
      and(
        eq(tasks.tenantId, ctx.tenantId),
        eq(tasks.workflowInstanceId, inst.id),
        eq(tasks.stepKey, step.key),
        eq(tasks.isStepTask, true),
        eq(tasks.status, 'open'),
      ),
    );
  await advance(ctx, inst, def, rationale);
  return true;
}

/**
 * MVP 2: riporta un percorso attivo a un passo precedente (es. l'azione «non ha funzionato: la causa non era quella»
 * riapre l'analisi delle cause). Le attività aperte del passo corrente si annullano; evento di transizione.
 */
export async function returnToStep(ctx: EngineCtx, instanceId: string, stepKey: string, rationale: string): Promise<boolean> {
  const inst = await getInstance(ctx.db, ctx.tenantId, instanceId, true);
  if (inst.status !== 'active') return false;
  const def = await loadDefinitionById(ctx.db, ctx.tenantId, inst.definitionId);
  const idx = def.steps.findIndex((s) => s.key === stepKey);
  if (idx < 0 || idx > inst.currentStepIndex) return false;
  await ctx.db
    .update(tasks)
    .set({ status: 'cancelled', outcome: 'returned_to_previous_step', completedAt: now() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.workflowInstanceId, inst.id), eq(tasks.status, 'open')));
  await enterStep(ctx, inst, def, idx, rationale);
  return true;
}

/** Seed: identificativi fissi per le attività di passo create dal motore (`istanza:passo` → id). Mai usato dalle rotte. */
const PRESET_TASK_IDS = new Map<string, string>();
export function presetStepTaskId(instanceId: string, stepKey: string, taskId: string): void {
  PRESET_TASK_IDS.set(`${instanceId}:${stepKey}`, taskId);
}

// ---------------------------------------------------------------- ciclo di vita

export async function startWorkflow(
  ctx: EngineCtx,
  input: {
    key: string;
    systemId: string | null;
    subject?: string | null;
    subjectType?: string | null;
    subjectId?: string | null;
    context?: Record<string, unknown>;
    rationale?: string | null;
    /** solo seed: identificativo fisso dell'istanza */
    id?: string;
  },
): Promise<InstanceRow> {
  const { row: defRow, def } = await loadActiveDefinition(ctx.db, ctx.tenantId, input.key);
  const system = await getSystem(ctx.db, ctx.tenantId, input.systemId);
  // un workflow avviato mentre il suo presidio è spento resta visibile e azionabile nel registro (SEC-62)
  const modules = await activeModules(ctx.db, ctx.tenantId);
  // E8: i percorsi dei presidi di MVP 2 (oggetti diversi dall'impiego) non si avviano a presidio spento
  if (!['system', 'none'].includes(def.subject) && !modules.has(def.module)) {
    throw conflict('MODULE_INACTIVE', `Il presidio «${def.module}» non è attivo: il percorso «${def.name}» non si può avviare`, { module: def.module });
  }
  if (!['system', 'none'].includes(def.subject) && (input.subjectType !== def.subject || !input.subjectId)) {
    throw new Error(`Il percorso ${def.key} richiede un oggetto di tipo ${def.subject}`);
  }
  const module = modules.has(def.module) ? def.module : 'registry';
  const [inst] = await ctx.db
    .insert(workflowInstances)
    .values({
      ...(input.id ? { id: input.id } : {}),
      tenantId: ctx.tenantId,
      module,
      definitionId: defRow.id,
      definitionKey: def.key,
      systemId: input.systemId,
      subject: input.subject ?? null,
      subjectType: input.subjectType ?? null,
      subjectId: input.subjectId ?? null,
      currentStepIndex: 0,
      status: 'active',
      context: input.context ?? {},
      stepActors: {},
      startedBy: ctx.actor?.userId ?? null,
      ...(input.subjectType ? { startedAt: now(), updatedAt: now() } : {}),
    })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'workflow.started',
    entityType: 'workflow',
    entityId: inst.id,
    systemId: input.systemId,
    summary: `Avviato il percorso «${def.name}»${system ? ` per ${system.name}` : ''}`,
    rationale: input.rationale ?? null,
    after: { definition: def.key, version: def.version, context: input.context ?? {} },
  });
  let idx = 0;
  const actors: Record<string, string> = {};
  while (idx < def.steps.length - 1 && def.steps[idx].completeOnStart) {
    if (ctx.actor) actors[def.steps[idx].key] = ctx.actor.userId;
    idx++;
  }
  inst.stepActors = actors;
  return enterStep(ctx, inst, def, idx);
}

/** Porta l'istanza al passo `idx`, registra la transizione e crea il task del passo. */
export async function enterStep(ctx: EngineCtx, inst: InstanceRow, def: WorkflowDefinition, idx: number, rationale?: string | null): Promise<InstanceRow> {
  const prev = def.steps[inst.currentStepIndex];
  const step = def.steps[idx];
  const [updated] = await ctx.db
    .update(workflowInstances)
    .set({ currentStepIndex: idx, stepActors: inst.stepActors, updatedAt: new Date() })
    .where(and(eq(workflowInstances.tenantId, ctx.tenantId), eq(workflowInstances.id, inst.id)))
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'workflow.transition',
    entityType: 'workflow',
    entityId: inst.id,
    systemId: inst.systemId,
    summary: `${def.shortName}: passo ${idx + 1} di ${def.steps.length} — ${step.label}`,
    rationale: rationale ?? null,
    before: { step: prev.key, n: inst.currentStepIndex + 1 },
    after: { step: step.key, n: idx + 1 },
  });
  const { cancelled } = await applyInstanceEffects(ctx, updated, def, step.onEnter, `ingresso nel passo ${step.label}`);
  if (cancelled) return getInstance(ctx.db, ctx.tenantId, inst.id);
  await createStepTask(ctx, updated, def, step);
  return updated;
}

async function createStepTask(ctx: EngineCtx, inst: InstanceRow, def: WorkflowDefinition, step: StepDef): Promise<void> {
  const system = await getSystem(ctx.db, ctx.tenantId, inst.systemId);
  const excluded: Parties = step.kind === 'decision' ? await segregationBase(ctx.db, ctx.tenantId, inst, step, null) : new Map<string, string>();
  const assigneeId = step.assignee.type === 'none' ? null : await resolveAssignee(ctx.db, ctx.tenantId, inst, step.assignee, excluded);
  // segnalazione del frontend: i titoli si compongono anche con i dati dell'oggetto (fornitore, impiego); un titolo con
  // un valore mancante non si scrive mai con il segnaposto vuoto (si usa il titolo generico del passo)
  const subject = inst.subjectType && inst.subjectId ? await loadSubject(ctx.db, ctx.tenantId, inst.subjectType, inst.subjectId).catch(() => null) : null;
  const context = { ...(subject ?? {}), ...(system ? { systemName: system.name } : {}), ...(inst.context ?? {}) };
  // E3: scadenza come istante (termini in ore) oppure, per le definizioni v1, in giorni dalla data di riferimento
  const dueAt = step.due ? await computeDue(ctx.db, ctx.tenantId, inst, step.due) : null;
  // D2: nessuna persona ammessa disponibile per una decisione con persone escluse → il percorso si ferma con un messaggio chiaro
  const noOne =
    !assigneeId && step.kind === 'decision' && inst.subjectType
      ? 'Serve una persona diversa da chi ha gestito il caso e da chi ha eseguito le azioni: aggiungi un approvatore esterno (il CAIO può assegnarla).'
      : null;
  const presetId = PRESET_TASK_IDS.get(`${inst.id}:${step.key}`);
  if (presetId) PRESET_TASK_IDS.delete(`${inst.id}:${step.key}`);
  const [t] = await ctx.db
    .insert(tasks)
    .values({
      ...(presetId ? { id: presetId } : {}),
      tenantId: ctx.tenantId,
      workflowInstanceId: inst.id,
      stepKey: step.key,
      isStepTask: true,
      systemId: inst.systemId,
      kind: step.kind === 'decision' ? 'decision' : 'action',
      category: step.category,
      module: inst.module,
      title: step.taskTitle,
      summaryTitle: renderTitle(step.summaryTitle, system, context),
      consequenceIfIgnored: renderTemplate(step.consequenceIfIgnored, system, context),
      note: noOne,
      dueDate: dueAt ? romeDay(dueAt) : addDays(today(), step.dueInDays),
      dueAt,
      escalation: step.escalation ?? null,
      subjectType: inst.subjectType,
      subjectId: inst.subjectId,
      assigneeId,
      requestedBy: null,
      ...(inst.subjectType ? { createdAt: now() } : {}),
    })
    .returning();
  if (inst.subjectType) await notifyAssigned(ctx, t, inst);
}

async function advance(ctx: EngineCtx, inst: InstanceRow, def: WorkflowDefinition, rationale?: string | null): Promise<InstanceRow> {
  const step = def.steps[inst.currentStepIndex];
  const actors = { ...(inst.stepActors ?? {}) };
  if (ctx.actor) actors[step.key] = ctx.actor.userId;
  inst = { ...inst, stepActors: actors };
  if (inst.currentStepIndex + 1 >= def.steps.length) {
    const [done] = await ctx.db
      .update(workflowInstances)
      .set({ status: 'completed', stepActors: actors, completedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(workflowInstances.tenantId, ctx.tenantId), eq(workflowInstances.id, inst.id)))
      .returning();
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'workflow.completed',
      entityType: 'workflow',
      entityId: inst.id,
      systemId: inst.systemId,
      summary: `${def.name} ${participle(def.name, 'completato')}`,
      rationale: rationale ?? null,
      before: { status: 'active', step: step.key },
      after: { status: 'completed' },
    });
    await applyInstanceEffects(ctx, done, def, def.onComplete, `${def.name} completato`);
    return done;
  }
  return enterStep(ctx, inst, def, inst.currentStepIndex + 1, rationale);
}

/**
 * Prova a far avanzare un passo operativo quando non restano task aperti su di esso:
 * avanza solo se il gate è soddisfatto; altrimenti garantisce che esista un task del passo.
 */
export async function tryAutoAdvance(ctx: EngineCtx, instanceId: string): Promise<void> {
  const inst = await getInstance(ctx.db, ctx.tenantId, instanceId, true);
  if (inst.status !== 'active') return;
  const def = await loadDefinitionById(ctx.db, ctx.tenantId, inst.definitionId);
  const step = def.steps[inst.currentStepIndex];
  if (step.kind !== 'task') return;
  const open = await ctx.db
    .select({ id: tasks.id })
    .from(tasks)
    .where(
      and(
        eq(tasks.tenantId, ctx.tenantId),
        eq(tasks.workflowInstanceId, inst.id),
        eq(tasks.stepKey, step.key),
        eq(tasks.kind, 'action'),
        eq(tasks.status, 'open'),
      ),
    );
  if (open.length > 0) return;
  const gate = await evaluateStep(ctx.db, ctx.tenantId, inst, step, ctx.actor?.userId ?? null);
  if (gate.every((c) => c.satisfied)) {
    await advance(ctx, inst, def, 'Avanzamento automatico: condizioni del passo soddisfatte');
    return;
  }
  // se ci sono evidenze in attesa di verifica, il prossimo evento utile è la revisione: nessun nuovo task
  if (inst.systemId) {
    const pendingReviews = await ctx.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.systemId, inst.systemId), eq(tasks.kind, 'review'), eq(tasks.status, 'open')))
      .limit(1);
    if (pendingReviews.length > 0) return;
  }
  await createStepTask(ctx, inst, def, step);
}

export async function activeInstancesForSystem(db: Executor, tenantId: string, systemId: string): Promise<InstanceRow[]> {
  return db
    .select()
    .from(workflowInstances)
    .where(and(eq(workflowInstances.tenantId, tenantId), eq(workflowInstances.systemId, systemId), eq(workflowInstances.status, 'active')));
}

/**
 * Le verifiche di modifica rilevante non si spengono con il loro presidio (SEC-62, T-90): quando
 * `change_management` non è attivo, i workflow `relevant_change` aperti (e le loro attività aperte) passano al
 * presidio `registry`, sempre attivo, e restano visibili e decidibili. Restituisce le istanze spostate.
 */
export async function adoptRelevantChangesIntoRegistry(ctx: EngineCtx, systemId?: string): Promise<string[]> {
  const modules = await activeModules(ctx.db, ctx.tenantId);
  if (modules.has('change_management')) return [];
  const conds = [
    eq(workflowInstances.tenantId, ctx.tenantId),
    eq(workflowInstances.status, 'active'),
    eq(workflowInstances.definitionKey, 'relevant_change'),
    eq(workflowInstances.module, 'change_management'),
  ];
  if (systemId) conds.push(eq(workflowInstances.systemId, systemId));
  const insts = await ctx.db.select().from(workflowInstances).where(and(...conds)).for('update');
  for (const inst of insts) {
    await ctx.db
      .update(workflowInstances)
      .set({ module: 'registry' })
      .where(and(eq(workflowInstances.tenantId, ctx.tenantId), eq(workflowInstances.id, inst.id)));
    await ctx.db
      .update(tasks)
      .set({ module: 'registry' })
      .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.workflowInstanceId, inst.id), eq(tasks.status, 'open')));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'workflow.moved_to_registry',
      entityType: 'workflow_instance',
      entityId: inst.id,
      systemId: inst.systemId,
      summary: 'Verifica di modifica rilevante passata al registro: il presidio "Modifiche rilevanti" è spento, la verifica resta visibile e decidibile',
      before: { module: 'change_management' },
      after: { module: 'registry' },
    });
  }
  return insts.map((i) => i.id);
}

/** Lavori aperti di un presidio: workflow attivi e attività aperte (anche fuori workflow). */
/**
 * Lavori aperti di un presidio che passerebbero al registro allo spegnimento: workflow attivi e attività aperte non
 * latenti. È la STESSA selezione usata da `moveOpenWorkToRegistry` (T-99): chi conferma vede esattamente ciò che si sposta.
 */
export async function openWorkOfModule(db: Executor, tenantId: string, module: string) {
  const insts = (
    await db
      .select()
      .from(workflowInstances)
      .where(and(eq(workflowInstances.tenantId, tenantId), eq(workflowInstances.status, 'active'), eq(workflowInstances.module, module)))
  );
  const openTasks = (
    await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.tenantId, tenantId), eq(tasks.status, 'open'), eq(tasks.module, module)))
  ).filter((t) => !t.latent || (t.workflowInstanceId && insts.some((i) => i.id === t.workflowInstanceId)));
  return { instances: insts, tasks: openTasks };
}

/**
 * SEC-62, T-90 generalizzata (T-92): spegnere un presidio non rende mai invisibile né non lavorabile un lavoro già
 * aperto. I workflow attivi del presidio e le attività aperte (di workflow o autonome) passano al presidio `registry`,
 * sempre attivo, con un evento per ciascuno; gate e segregazione continuano a valere. Scelta: si portano al registro
 * invece di rifiutare lo spegnimento, perché il rifiuto lascerebbe il CAIO senza modo di spegnere un presidio
 * finché qualcuno non chiude un lavoro, e il registro è il posto dove i lavori restano tracciati.
 * Le attività nate quando il presidio era spento sono marcate `latent` alla nascita (T-99, non dedotte da date
 * modificabili) e restano latenti; tutte le altre passano al registro.
 */
export async function moveOpenWorkToRegistry(
  ctx: EngineCtx,
  module: string,
  label: string,
): Promise<{ instances: string[]; tasks: string[] }> {
  if (module === 'registry') return { instances: [], tasks: [] };
  const insts = (
    await ctx.db
      .select()
      .from(workflowInstances)
      .where(and(eq(workflowInstances.tenantId, ctx.tenantId), eq(workflowInstances.status, 'active'), eq(workflowInstances.module, module)))
      .for('update')
  );
  for (const inst of insts) {
    await ctx.db.update(workflowInstances).set({ module: 'registry' }).where(and(eq(workflowInstances.tenantId, ctx.tenantId), eq(workflowInstances.id, inst.id)));
    await ctx.db
      .update(tasks)
      .set({ module: 'registry' })
      .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.workflowInstanceId, inst.id), eq(tasks.status, 'open')));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'workflow.moved_to_registry',
      entityType: 'workflow_instance',
      entityId: inst.id,
      systemId: inst.systemId,
      summary: `Workflow aperto passato al registro: il presidio «${label}» è spento, il lavoro resta visibile e decidibile`,
      before: { module },
      after: { module: 'registry' },
    });
  }
  const loose = (
    await ctx.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.status, 'open'), eq(tasks.module, module)))
      .for('update')
  ).filter((t) => !t.latent);
  for (const t of loose) {
    await ctx.db.update(tasks).set({ module: 'registry' }).where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, t.id)));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'task.moved_to_registry',
      entityType: 'task',
      entityId: t.id,
      systemId: t.systemId,
      summary: `Attività aperta passata al registro: il presidio «${label}» è spento, «${t.title}» resta visibile e lavorabile`,
      before: { module },
      after: { module: 'registry' },
    });
  }
  return { instances: insts.map((i) => i.id), tasks: loose.map((t) => t.id) };
}

// ---------------------------------------------------------------- task

async function lockTask(ctx: EngineCtx, taskId: string): Promise<TaskRow> {
  const [t] = await ctx.db
    .select()
    .from(tasks)
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, taskId)))
    .for('update');
  if (!t) throw notFound('Attività');
  return t;
}

export function unmetError(unmet: ConditionResult[]): AppError {
  return conflict('GATE_NOT_SATISFIED', 'Condizioni del gate non soddisfatte: la transizione è bloccata', {
    unmet: unmet.map((c) => ({ key: c.key, label: c.label, detail: c.detail })),
  });
}

/** Completa un task operativo (action/review). Il task principale di un passo richiede il gate del passo. */
export async function completeTask(ctx: EngineCtx, taskId: string, rationale: string | null) {
  const actor = ctx.actor!;
  const task = await lockTask(ctx, taskId);
  if (task.status !== 'open') throw conflict('TASK_CLOSED', 'L’attività è già chiusa');
  if (task.kind === 'decision') throw conflict('DECISION_REQUIRED', 'Questa attività richiede una decisione (POST /tasks/:id/decision)');

  let inst: InstanceRow | null = null;
  let def: WorkflowDefinition | null = null;
  let step: StepDef | null = null;
  if (task.workflowInstanceId) {
    inst = await getInstance(ctx.db, ctx.tenantId, task.workflowInstanceId, true);
    def = await loadDefinitionById(ctx.db, ctx.tenantId, inst.definitionId);
    step = def.steps.find((s) => s.key === task.stepKey) ?? null;
  }
  // registro degli atti: chi completa lo decide il punto unico
  const ta = decideTaskAct(task, actor, 'complete', step?.allowedRoles ?? []);
  if (!ta.allowed) throw forbidden(ta.reason);
  // MVP 2 (sorveglianza umana): controlli propri della categoria prima di chiudere (es. gate di un passo fuori workflow)
  const hooks = COMPLETION_HOOKS.get(task.category);
  if (hooks?.before) await hooks.before(ctx, task);

  const isCurrentStepTask =
    task.isStepTask && inst && def && step && inst.status === 'active' && def.steps[inst.currentStepIndex].key === step.key;
  if (isCurrentStepTask) {
    const gate = await evaluateStep(ctx.db, ctx.tenantId, inst!, step!, actor.userId);
    const unmet = gate.filter((c) => !c.satisfied);
    if (unmet.length) throw unmetError(unmet);
  }

  await ctx.db
    .update(tasks)
    .set({ status: 'done', outcome: 'completed', outcomeRationale: rationale, completedBy: actor.userId, completedAt: new Date() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, task.id)));
  await recordEvent(ctx.db, actor, ctx.tenantId, {
    action: 'task.completed',
    entityType: 'task',
    entityId: task.id,
    systemId: task.systemId,
    summary: `Attività completata: ${task.title}`,
    rationale,
    before: { status: 'open' },
    after: { status: 'done' },
  });

  if (isCurrentStepTask) {
    // altri task operativi aperti sullo stesso passo restano: il passo avanza quando il gate è soddisfatto
    const others = await ctx.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.tenantId, ctx.tenantId),
          eq(tasks.workflowInstanceId, inst!.id),
          eq(tasks.stepKey, step!.key),
          eq(tasks.kind, 'action'),
          eq(tasks.status, 'open'),
        ),
      );
    if (others.length === 0) await advance(ctx, inst!, def!, rationale);
  } else if (inst && inst.status === 'active') {
    await tryAutoAdvance(ctx, inst.id);
  }
  if (hooks?.after) await hooks.after(ctx, task);
  return { taskId: task.id, status: 'done' as const };
}

/**
 * MVP 2 (sorveglianza umana): agganci al completamento di un'attività fuori workflow, per categoria. `before` può
 * rifiutare (AppError) prima di qualsiasi scrittura; `after` gira nella stessa transazione, dopo la chiusura.
 */
export type CompletionHooks = { before?: (ctx: EngineCtx, task: TaskRow) => Promise<void>; after?: (ctx: EngineCtx, task: TaskRow) => Promise<void> };
const COMPLETION_HOOKS = new Map<string, CompletionHooks>();
export function registerCompletionHooks(category: string, hooks: CompletionHooks): void {
  COMPLETION_HOOKS.set(category, hooks);
}

/**
 * MVP 2 (sorveglianza umana): controlli di una decisione fuori workflow da fare PRIMA del gate (segregazione propria
 * del presidio → 403, non 409), e opzioni sulle attività generate dalla decisione.
 */
export type DecisionPrecheck = (ctx: EngineCtx, task: TaskRow, input: DecisionInput) => Promise<void>;
const DECISION_PRECHECKS = new Map<string, DecisionPrecheck>();
export function registerDecisionPrecheck(category: string, fn: DecisionPrecheck): void {
  DECISION_PRECHECKS.set(category, fn);
}
export type StandaloneDecisionOptions = { conditionsAsTasks: boolean; waivedAsTasks: boolean };
const STANDALONE_OPTIONS = new Map<string, StandaloneDecisionOptions>();
export function registerStandaloneDecisionOptions(category: string, opts: StandaloneDecisionOptions): void {
  STANDALONE_OPTIONS.set(category, opts);
}

export type DecisionInput = {
  action: DecisionAction;
  rationale: string;
  conditions: string[];
  /** MVP 2 (C-ENG-08): motivo codificato di un rinvio (es. analisi delle cause rimandata) */
  reasonCode?: string;
  /** MVP 2: esito di un riesame (`reformulate | resource | withdraw`) e dati collegati */
  outcome?: string;
  extra?: Record<string, unknown>;
};

const SEGREGATION_MESSAGES: Record<string, string> = {
  rca: 'Chi ha scritto l’analisi delle cause, chi gestisce l’incidente o il responsabile del sistema non può validarla: deve farlo un’altra persona (Compliance o CAIO).',
  incident_closure: 'Chi ha gestito l’incidente, chi ha eseguito le azioni o il responsabile del sistema non può chiuderlo: deve verificarlo un’altra persona.',
  incident_not_incident: 'Chi ha proposto «non è un incidente» non può confermarlo: deve farlo un’altra persona di Compliance o il CAIO.',
  severity_downgrade: 'Chi ha chiesto di abbassare la gravità non può autorizzarlo: serve una persona di livello superiore.',
  containment_confirmation: 'Chi ha disposto la misura non può confermare il contenimento: serve una seconda persona.',
  containment_ratification: 'Chi ha disposto la misura urgente non può ratificarla: deve farlo il CAIO o un’altra persona.',
  obligation_exclusion: 'Chi ha proposto di escludere la comunicazione non può approvarlo: serve un’altra persona di Compliance.',
  action_postponement: 'Il responsabile dell’azione non può concedersi il rinvio: decide chi ha titolo sull’origine.',
  action_review: 'Il responsabile dell’azione non può decidere il riesame: decide il CAIO.',
  incident_policy: 'Chi ha proposto la politica non può approvarla: serve un’altra persona.',
  // MVP 2, tappa 2 (§5)
  vendor_assessment_decision: 'Chi ha istruito la verifica o è responsabile dell’impiego non può deciderla: decide un’altra persona (SoD-VEN-1).',
  vendor_renewal: 'Chi ha preparato il fascicolo del rinnovo non può decidere il rinnovo (SoD-VEN-2).',
  penalty_waiver: 'Chi gestisce il rapporto con il fornitore non può decidere la rinuncia alla penale: decide il CAIO (SoD-VEN-3).',
  vendor_dispute_outcome: 'Chi gestisce il rapporto con il fornitore non può decidere l’esito della contestazione (SoD-VEN-5).',
  plan_escalation: 'Chi gestisce il rapporto con il fornitore non può decidere l’escalation del piano di rientro.',
};

/**
 * MVP 2, tappa 2: controlli di una decisione propri di un presidio, per categoria dell'attività. Ricevono le condizioni
 * valutate e quelle accettate come condizioni della decisione; lanciano un AppError per rifiutare.
 */
export type DecisionValidator = (ctx: EngineCtx, task: TaskRow, input: DecisionInput, gate: ConditionResult[], waived: ConditionResult[]) => Promise<void>;
const DECISION_VALIDATORS = new Map<string, DecisionValidator>();
export function registerDecisionValidator(category: string, fn: DecisionValidator): void {
  DECISION_VALIDATORS.set(category, fn);
}

/** Motivi codificati per le attività che li richiedono (categoria → codici ammessi). */
export const REASON_CODES: Record<string, { code: string; label: string }[]> = {
  rca: [
    { code: 'generic_cause', label: 'Causa troppo generica' },
    { code: 'missing_detection_analysis', label: 'Manca perché non ce ne siamo accorti' },
    { code: 'cause_not_actionable', label: 'Causa su cui non possiamo agire' },
    { code: 'insufficient_evidence', label: 'Mancano prove' },
    { code: 'other', label: 'Altro' },
  ],
};

/**
 * Registra una decisione su un task. Ordine dei controlli: stato del task → azione ammessa →
 * assegnatario → segregazione (403) → gate (409). Tutto nella stessa transazione, con lock sul task.
 */
export async function decide(ctx: EngineCtx, taskId: string, input: DecisionInput) {
  const actor = ctx.actor!;
  // ordine dei lock uguale a quello delle modifiche alla scheda (SEC-67): prima l'impiego, poi l'attività
  const [peek] = await ctx.db.select({ systemId: tasks.systemId }).from(tasks).where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, taskId)));
  if (peek?.systemId) {
    await ctx.db.select({ id: aiSystems.id }).from(aiSystems).where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, peek.systemId))).for('no key update');
  }
  const task = await lockTask(ctx, taskId);
  if (task.status !== 'open') throw conflict('TASK_CLOSED', 'L’attività è già chiusa: la decisione è già stata presa');
  if (task.kind !== 'decision') throw conflict('NOT_A_DECISION', 'Questa attività non richiede una decisione');
  // lock dei controlli dell'impiego: nessun caricamento può cambiare le evidenze tra la valutazione del gate e il commit
  if (task.systemId) {
    await ctx.db
      .select({ id: controls.id })
      .from(controls)
      .where(and(eq(controls.tenantId, ctx.tenantId), eq(controls.systemId, task.systemId)))
      .for('update');
  }

  let inst: InstanceRow | null = null;
  let def: WorkflowDefinition | null = null;
  let step: StepDef | null = null;
  let allowedActions: string[];
  if (task.workflowInstanceId) {
    inst = await getInstance(ctx.db, ctx.tenantId, task.workflowInstanceId, true);
    def = await loadDefinitionById(ctx.db, ctx.tenantId, inst.definitionId);
    step = def.steps.find((s) => s.key === task.stepKey) ?? null;
    if (!step || inst.status !== 'active' || def.steps[inst.currentStepIndex].key !== step.key) {
      throw conflict('WORKFLOW_STATE_CHANGED', 'Il workflow non è più nel passo di questa decisione');
    }
    allowedActions = Object.keys(step.actions ?? {});
  } else {
    allowedActions = task.allowedActions ?? [];
  }
  if (!allowedActions.includes(input.action)) {
    throw new AppError(400, 'ACTION_NOT_ALLOWED', `Azione "${input.action}" non prevista per questa attività`, { allowedActions });
  }
  // C-ENG-08: motivo codificato richiesto dove la definizione lo prevede (es. rinvio dell'analisi delle cause)
  const needsReason = step?.requireReasonCodeOn?.includes(input.action) ?? false;
  const codes = REASON_CODES[task.category] ?? [];
  if (needsReason && !input.reasonCode) {
    throw validationError('Indica il motivo del rinvio, scegliendolo dall’elenco', { field: 'reasonCode', allowed: codes.map((c) => c.code) });
  }
  if (input.reasonCode && (!needsReason || !codes.some((c) => c.code === input.reasonCode))) {
    throw validationError('Motivo codificato non previsto per questa decisione', { field: 'reasonCode', allowed: needsReason ? codes.map((c) => c.code) : [] });
  }
  const td = decideTaskAct(task, actor, 'decide');
  if (!td.allowed) throw forbidden(td.reason);
  // T-202 (SoD-RED-1, punto unico): una decisione che riduce la tutela non la prende una parte in causa, ricalcolata ora
  const pd = await decideDecisionParty(ctx.db, ctx.tenantId, task, actor, input.action);
  if (!pd.allowed) throw new AppError(pd.status ?? 403, pd.code ?? 'SEGREGATION_OF_DUTIES', pd.reason, pd.details);
  const precheck = !inst ? DECISION_PRECHECKS.get(task.category) : undefined;
  if (precheck) await precheck(ctx, task, input);
  const standaloneOpts = !inst ? STANDALONE_OPTIONS.get(task.category) : undefined;

  const isApproval = APPROVAL_ACTIONS.includes(input.action);
  const actionSpec = step?.actions?.[input.action];
  const gateEval = await evaluateTaskGate(ctx.db, ctx.tenantId, task, actor.userId);
  let waived: ConditionResult[] = [];
  // MVP 2, tappa 2: con `segregateAllActions` la segregazione vale anche per rifiuti e rinvii (SoD-VEN-1, SoD-VEN-5)
  // giro 23 (T-229): stesse parti della scelta, con le origini (chi chiede, istruisce o compila e i suoi legati)
  if (!isApproval && step?.segregateAllActions) {
    const excluded = await segregationExcluded(ctx.db, ctx.tenantId, inst, step, task);
    const why = excluded.get(actor.userId);
    if (why) {
      throw new AppError(403, 'SEGREGATION_OF_DUTIES', SEGREGATION_MESSAGES[task.category] ?? 'Chi ha istruito il caso non può deciderlo', { taskId: task.id, systemId: task.systemId, rule: 'SoD-ORI-1', partyReason: why });
    }
  }
  if (isApproval) {
    const excluded = await segregationExcluded(ctx.db, ctx.tenantId, inst, step, task);
    const why = excluded.get(actor.userId);
    if (why) {
      throw new AppError(403, 'SEGREGATION_OF_DUTIES', SEGREGATION_MESSAGES[task.category] ?? `Non puoi approvare: ${why}. Decide un’altra persona.`, {
        taskId: task.id,
        systemId: task.systemId,
        rule: 'SoD-ORI-1',
        partyReason: why,
      });
    }
    if ((actionSpec?.requiresConditions || input.action === 'approve_with_conditions') && input.conditions.length === 0) {
      throw validationError('Per approvare con condizioni indica almeno una condizione', { field: 'conditions' });
    }
    const unmet = gateEval.conditions.filter((c) => !c.satisfied && c.type !== 'segregation_of_duties');
    if (input.action === 'approve') {
      // approve: nessuna condizione aperta, né rigida né condizionabile
      if (unmet.length) throw unmetError(unmet);
    } else {
      // approve_with_conditions / restrict_scope: le rigide bloccano; le condizionabili diventano condizioni della decisione
      const hard = unmet.filter((c) => !c.waivable);
      if (hard.length) throw unmetError(hard);
      waived = unmet.filter((c) => c.waivable);
    }
  }
  // MVP 2, tappa 2: regole della decisione proprie di un presidio (es. rinunciare a un requisito non cedibile solo
  // nominandolo nelle condizioni), valutate prima di scrivere qualsiasi cosa
  const validator = DECISION_VALIDATORS.get(task.category);
  if (validator) await validator(ctx, task, input, gateEval.conditions, waived);

  const system = await getSystem(ctx.db, ctx.tenantId, task.systemId);
  const [dec] = await ctx.db
    .insert(decisions)
    .values({
      tenantId: ctx.tenantId,
      taskId: task.id,
      workflowInstanceId: inst?.id ?? null,
      systemId: task.systemId,
      action: input.action,
      rationale: input.rationale,
      conditions: input.conditions,
      gateSnapshot: gateEval.conditions.map((c) => ({
        key: c.key,
        satisfied: c.satisfied,
        waived: waived.some((w) => w.key === c.key),
        evidenceId: c.evidenceId,
      })),
      decidedBy: actor.userId,
    })
    .returning();
  await recordEvent(ctx.db, actor, ctx.tenantId, {
    action: 'decision.recorded',
    entityType: 'decision',
    entityId: dec.id,
    systemId: task.systemId,
    summary: `Decisione "${input.action}" su: ${task.title}${system ? ` (${system.name})` : ''}`,
    rationale: input.rationale,
    before: { taskStatus: 'open', step: step?.key ?? null },
    after: {
      action: input.action,
      conditions: input.conditions,
      waivedConditions: waived.map((w) => w.key),
      taskId: task.id,
      ...(input.reasonCode ? { reasonCode: input.reasonCode } : {}),
      ...(input.outcome ? { outcome: input.outcome } : {}),
    },
  });

  const handler = !inst ? STANDALONE_HANDLERS.get(task.category) : undefined;
  const keepOpen = !inst && !handler && input.action === 'request_integration';
  if (!keepOpen) {
    await ctx.db
      .update(tasks)
      .set({ status: 'done', outcome: input.action, outcomeRationale: input.rationale, completedBy: actor.userId, completedAt: new Date() })
      .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, task.id)));
  }

  // condizioni dichiarate → attività di follow-up per l'owner del sistema (salvo che le gestisca l'oggetto del percorso)
  if ((input.action === 'approve_with_conditions' || input.action === 'restrict_scope') && actionSpec?.conditionsAsTasks !== false && standaloneOpts?.conditionsAsTasks !== false) {
    for (const c of input.conditions) {
      await ctx.db.insert(tasks).values({
        tenantId: ctx.tenantId,
        systemId: task.systemId,
        kind: 'action',
        category: 'condition',
        module: task.module,
        title: `Condizione: ${c}`.slice(0, 300),
        contextLabel: system ? `Condizione di approvazione · ${system.name}` : 'Condizione di approvazione',
        assigneeId: system?.ownerId ?? null,
        requestedBy: actor.userId,
        dueDate: addDays(today(), 30),
      });
    }
  }

  // condizioni del gate accettate come condizioni della decisione: attività con owner e scadenza
  for (const w of standaloneOpts?.waivedAsTasks === false ? [] : waived) {
    const spec = (step?.gate ?? task.gate ?? []).find((s) => s.key === w.key);
    const due = addDays(today(), spec?.waiverDays ?? 30);
    const existing = inst
      ? await ctx.db
          .select()
          .from(tasks)
          .where(
            and(
              eq(tasks.tenantId, ctx.tenantId),
              eq(tasks.workflowInstanceId, inst.id),
              eq(tasks.resolvesCondition, w.key),
              eq(tasks.status, 'open'),
            ),
          )
      : [];
    if (existing.length) {
      for (const t of existing) {
        await ctx.db
          .update(tasks)
          .set({ category: 'decision_condition', dueDate: t.dueDate && t.dueDate < due ? t.dueDate : due })
          .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, t.id)));
      }
      continue;
    }
    const kind = spec?.params?.kind as string | undefined;
    let controlId: string | null = null;
    if (kind && task.systemId) {
      const [c] = await ctx.db
        .select({ id: controls.id })
        .from(controls)
        .where(and(eq(controls.tenantId, ctx.tenantId), eq(controls.systemId, task.systemId), eq(controls.evidenceKind, kind)))
        .limit(1);
      controlId = c?.id ?? null;
    }
    await ctx.db.insert(tasks).values({
      tenantId: ctx.tenantId,
      workflowInstanceId: inst?.id ?? null,
      stepKey: task.stepKey,
      systemId: task.systemId,
      kind: 'action',
      category: 'decision_condition',
      module: task.module,
      title: `Condizione dell'approvazione: ${w.label}`,
      contextLabel: system ? `Condizione di approvazione · ${system.name}` : 'Condizione di approvazione',
      assigneeId: system?.ownerId ?? null,
      requestedBy: actor.userId,
      dueDate: due,
      controlId,
      resolvesCondition: w.key,
    });
  }

  let workflowOut: { id: string; status: string; currentStep: number; stepLabel: string } | null = null;
  if (inst && def && step) {
    const spec = actionSpec!;
    // evidenze valutate dal gate, per tipo: l'approvazione con la decisione approva proprio quelle
    const gateEvidence: Record<string, { evidenceId: string; requireSigned: boolean }> = {};
    for (const c of gateEval.conditions) {
      const gs = step.gate.find((g) => g.key === c.key);
      const kind = gs?.params?.kind as string | undefined;
      if (kind && c.evidenceId && (gs!.type === 'evidence_signed_by_owner' || gs!.type === 'evidence_approved')) {
        gateEvidence[kind] = { evidenceId: c.evidenceId, requireSigned: gs!.type === 'evidence_signed_by_owner' };
      }
    }
    const { cancelled } = await applyInstanceEffects(ctx, inst, def, spec.effects, `decisione ${input.action}`, input, gateEvidence);
    let next: InstanceRow = inst;
    if (cancelled) {
      next = await getInstance(ctx.db, ctx.tenantId, inst.id);
    } else if (spec.transition === 'advance') {
      next = await advance(ctx, inst, def, input.rationale);
    } else if (spec.transition === 'return') {
      const to = def.steps.findIndex((s) => s.key === spec.to);
      next = await enterStep(ctx, inst, def, to, input.rationale);
    } else if (spec.terminateStatus === 'completed') {
      // MVP 2, tappa 2 (D15): rifiuto che chiude il percorso con una decisione (non una sospensione)
      [next] = await ctx.db
        .update(workflowInstances)
        .set({ status: 'completed', stepActors: { ...(inst.stepActors ?? {}), [step.key]: actor.userId }, completedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(workflowInstances.tenantId, ctx.tenantId), eq(workflowInstances.id, inst.id)))
        .returning();
      await ctx.db
        .update(tasks)
        .set({ status: 'cancelled', outcome: 'workflow_completed', completedAt: new Date() })
        .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.workflowInstanceId, inst.id), eq(tasks.status, 'open')));
      await recordEvent(ctx.db, actor, ctx.tenantId, {
        action: 'workflow.completed',
        entityType: 'workflow',
        entityId: inst.id,
        systemId: inst.systemId,
        summary: `${def.name}: chiuso con la decisione «${step.actionLabels?.[input.action] ?? input.action}»`,
        rationale: input.rationale,
        before: { status: 'active', step: step.key },
        after: { status: 'completed', action: input.action },
      });
      await applyInstanceEffects(ctx, next, def, def.onComplete, `${def.name} chiuso`);
    } else {
      [next] = await ctx.db
        .update(workflowInstances)
        .set({ status: 'suspended', updatedAt: new Date() })
        .where(and(eq(workflowInstances.tenantId, ctx.tenantId), eq(workflowInstances.id, inst.id)))
        .returning();
      await ctx.db
        .update(tasks)
        .set({ status: 'cancelled', outcome: 'workflow_suspended', completedAt: new Date() })
        .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.workflowInstanceId, inst.id), eq(tasks.status, 'open')));
      await recordEvent(ctx.db, actor, ctx.tenantId, {
        action: 'workflow.suspended',
        entityType: 'workflow',
        entityId: inst.id,
        systemId: inst.systemId,
        summary: `${def.name} ${participle(def.name, 'sospeso')}`,
        rationale: input.rationale,
        before: { status: 'active' },
        after: { status: 'suspended' },
      });
    }
    workflowOut = {
      id: next.id,
      status: next.status,
      currentStep: next.currentStepIndex + 1,
      stepLabel: def.steps[next.currentStepIndex].label,
    };
  } else if (handler) {
    await handler(ctx, task, input);
  } else if (isApproval) {
    await applyEffects(ctx, task.systemId, (task.effects as Effect[] | null) ?? [], {}, input, `decisione ${input.action}`);
  } else if (input.action === 'suspend') {
    await applyEffects(ctx, task.systemId, [{ type: 'set_system', fields: { lifecycleStatus: 'suspended' } }], {}, input, 'sospensione');
  }

  return {
    decision: {
      id: dec.id,
      action: dec.action,
      rationale: dec.rationale,
      conditions: dec.conditions,
      decidedBy: actor.userId,
      decidedAt: dec.decidedAt.toISOString(),
    },
    task: { id: task.id, status: keepOpen ? 'open' : 'done', outcome: input.action },
    waivedConditions: waived.map((w) => ({ key: w.key, label: w.label })),
    workflow: workflowOut,
  };
}
