/**
 * Verifiche indipendenti: scritture (audit-0.2.0). Ogni scrittura è nella transazione della richiesta, con il tenant di
 * chi chiede (RLS); qui le regole del presidio: piano (perimetro mai ristretto, spostamenti motivati, pesi fissati),
 * verifiche a sei passi con gate, indipendenza calcolata sul registro, criteri bloccati dopo la comunicazione, rilievi
 * solo su criteri dichiarati, decisione espressa, «si accetta un rischio, non un inadempimento», effetti sulla
 * Sorveglianza umana. Nessuna attività senza assegnatario e senza uscita.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { tasks, type ConditionSpec } from '../db/schema.js';
import { actions } from '../db/schema-mvp2.js';
import { decisionPoints } from '../db/schema-oversight.js';
import {
  auditCriteria,
  auditCriterionOutcomes,
  auditDocuments,
  auditEngagementMembers,
  auditEngagements,
  auditEvidenceRequests,
  auditFindings,
  auditIndependenceAssessments,
  auditIndependenceDeclarations,
  auditInvolvements,
  auditInvolvementContests,
  auditPlanItems,
  auditPlans,
  type EngagementRow,
  type FindingRow,
  type InvolvementRow,
  type PlanRow,
} from '../db/schema-assurance.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { AppError, conflict, forbidden, validationError } from '../errors.js';
import { addProof, createAction, declareDone, syncActionTasks } from '../actions/service.js';
import { now } from '../util/clock.js';
import { markAssigneeMissing, recordFieldHandoff, recordHandoff, registerFieldHandoffCheck, registerHandoffCheck } from '../domain/assignments.js';
import { assertDecide, assignField, decide, decideAssignment, decideAuditAct, partiesOf, partyReasonOf, verificationAssignee } from '../domain/policy.js';
import type { EngineCtx, TaskRow } from '../workflow/engine.js';
import {
  activeUsers,
  assignableUsers,
  auditorsOf,
  coverageOf,
  coverageSentence,
  criteriaOf,
  deciderFor,
  declarationsOf,
  documentsOf,
  engagementOf,
  everMember,
  independenceAssessorsOf,
  independenceStateOf,
  engagementPermissions,
  findingPermissions,
  findingsOf,
  involvementsOf,
  isTeam,
  itemsOf,
  loadWorld,
  nameOf,
  openTask,
  ordered,
  outcomesOf,
  perimeterOf,
  priorityOf,
  requestsOf,
  riskAcceptorsOf,
  sysName,
  sysOwner,
  teamIds,
  involvementConfirmersOf,
  engagementCancellersOf,
  involvementPending,
  isPendingMember,
  canDeclineInvitation,
  memberOf,
  INVOLVEMENT_PENDING_LIMIT,
  INVOLVEMENT_PROPOSERS,
  verifiedPartiesOf,
  type Conflict,
  type World,
  originsInWorld,
  partiesInWorld,
  teamLinked,
  everLinked,
} from './model.js';
import {
  addDaysTo,
  auToday,
  businessDaysFrom,
  fmtDay,
  GAP_DECISION_LABEL,
  GRADE_LABEL,
  GRADES,
  GRADE_TERM,
  INVOLVEMENT_KIND_LABEL,
  isLegalRef,
  JUDGEMENT_LABEL,
  KIND_LABEL,
  LIMITS,
  LOOKBACK_MONTHS,
  lower,
  NO_LINKS,
  ORIGIN_LABEL,
  OUTCOME_LABEL,
  OVERSIGHT_CRITERIA,
  plural,
  PRIORITY_POLICY_VERSION,
  PRIORITY_WEIGHTS,
  SELF_DECLARATION_LIMIT,
  STANDARD_DAYS,
  stepLabelOf,
  STEPS,
  STRATUM_LABEL,
  TECHNIQUE_LABEL,
  TYPE_LABEL,
} from './rules.js';

export type AuCtx = EngineCtx & { actor: Principal };

/* ---------------------------------------------------------------- serializzazione (T-187, T-188) */

/**
 * Le scritture della stessa verifica si serializzano sulla sua riga (`FOR UPDATE`), prese PRIMA di leggere lo stato:
 * la seconda richiesta parallela vede lo stato già cambiato e risponde 409 (mai un superamento dei limiti né un 500).
 * Ordine dei blocchi, sempre lo stesso: verifica → rilievo → azione.
 */
export async function lockEngagementRow(db: Executor, tenantId: string, id: string): Promise<void> {
  await db.select({ id: auditEngagements.id }).from(auditEngagements).where(and(eq(auditEngagements.tenantId, tenantId), eq(auditEngagements.id, id))).for('update');
}
/** Blocca la verifica del rilievo e poi il rilievo; restituisce il rilievo riletto sotto blocco (o null). */
export async function lockFindingRow(db: Executor, tenantId: string, id: string): Promise<FindingRow | null> {
  const [x] = await db.select({ engagementId: auditFindings.engagementId }).from(auditFindings).where(and(eq(auditFindings.tenantId, tenantId), eq(auditFindings.id, id)));
  if (!x) return null;
  await lockEngagementRow(db, tenantId, x.engagementId);
  const [f] = await db.select().from(auditFindings).where(and(eq(auditFindings.tenantId, tenantId), eq(auditFindings.id, id))).for('update');
  return f ?? null;
}
export async function lockPlanRow(db: Executor, tenantId: string, id: string): Promise<void> {
  await db.select({ id: auditPlans.id }).from(auditPlans).where(and(eq(auditPlans.tenantId, tenantId), eq(auditPlans.id, id))).for('update');
}
/** Lock consultivo della transazione su una chiave del tenant (quote, numerazione, generazione del piano). */
export async function tenantLock(db: Executor, key: string): Promise<void> {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
}

/* ---------------------------------------------------------------- registro (V.9) */

export async function engagementEvent(ctx: EngineCtx, e: Pick<EngagementRow, 'id' | 'code' | 'systemId'>, action: string, summary: string, o: { rationale?: string | null; after?: Record<string, unknown> | null } = {}) {
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action,
    entityType: 'audit_engagement',
    entityId: e.id,
    systemId: e.systemId,
    summary: `${e.code} · ${summary}`.slice(0, 1000),
    rationale: o.rationale ?? null,
    before: null,
    after: o.after ?? null,
  });
}
export async function planEvent(ctx: EngineCtx, p: Pick<PlanRow, 'id' | 'year'>, action: string, summary: string, o: { rationale?: string | null; after?: Record<string, unknown> | null } = {}) {
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action,
    entityType: 'audit_plan',
    entityId: p.id,
    systemId: null,
    summary: `Piano ${p.year} · ${summary}`.slice(0, 1000),
    rationale: o.rationale ?? null,
    before: null,
    after: o.after ?? null,
  });
}
async function findingEvent(ctx: EngineCtx, f: Pick<FindingRow, 'id'>, systemId: string, action: string, summary: string, rationale: string | null = null, after: Record<string, unknown> | null = null) {
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action, entityType: 'action', entityId: f.id, systemId, summary: summary.slice(0, 1000), rationale, before: null, after });
}

/* ---------------------------------------------------------------- attività */

const chk = (step: string, key: string, label: string): ConditionSpec => ({ key, type: 'assurance_check', label, waivable: false, params: { check: key, step } });
export const STEP_GATES: Record<string, ConditionSpec[]> = {
  audit_plan: [
    chk('audit_plan', 'perimeter_complete', 'Tutti gli impieghi in esercizio sono nel piano: nessuno escluso'),
    chk('audit_plan', 'weights_frozen', 'Pesi della priorità fissati prima del calcolo'),
    chk('audit_plan', 'overrides_motivated', 'Ogni spostamento rispetto all’ordine calcolato è motivato'),
    chk('audit_plan', 'resources', 'Giornate disponibili indicate: il divario è calcolato'),
  ],
  audit_plan_approval: [
    chk('audit_plan_approval', 'perimeter_complete', 'Tutti gli impieghi in esercizio sono nel piano: nessuno escluso'),
    chk('audit_plan_approval', 'weights_frozen', 'Pesi della priorità fissati prima del calcolo'),
    chk('audit_plan_approval', 'segregation', 'Chi approva non ha proposto il piano'),
  ],
  audit_step_independence: [
    chk('independence', 'declarations', 'Dichiarazione di ogni verificatore, nessun conflitto trovato'),
    chk('independence', 'data_title', 'Titolo di accesso ai dati registrato con data anteriore al lavoro sul campo'),
  ],
  audit_step_criteria: [
    chk('criteria', 'criteria_declared', 'Criteri dichiarati'),
    chk('criteria', 'criteria_communicated', 'Criteri comunicati al responsabile dell’impiego'),
    chk('criteria', 'sample', 'Campione definito, con lo strato di ogni gruppo di casi'),
    chk('criteria', 'techniques', 'Almeno una tecnica oltre l’esame dei documenti'),
  ],
  audit_step_fieldwork: [chk('fieldwork', 'criteria_assessed', 'Ogni criterio ha un esito con le prove')],
  audit_step_reporting: [
    chk('reporting', 'findings_complete', 'Ogni rilievo ha fatto, prova, criterio dichiarato, grado e criterio di chiusura proposto'),
    chk('reporting', 'unmet_have_findings', 'Ogni criterio non soddisfatto ha un rilievo'),
  ],
  audit_step_follow_up: [chk('follow_up', 'findings_decided', 'Ogni rilievo ha una decisione espressa: azione, accettazione del rischio o non pertinenza')],
};

type TaskOpts = {
  category: string;
  title: string;
  summaryTitle?: string | null;
  kind?: 'action' | 'decision';
  assigneeId: string;
  dueDate: string;
  systemId?: string | null;
  systemName?: string | null;
  subjectType: 'audit_plan' | 'audit_engagement' | 'audit_finding' | 'audit_involvement';
  subjectId: string;
  engagementId?: string | null;
  requestId?: string | null;
  resolves?: string | null;
  allowedActions?: string[];
  consequence?: string | null;
  note?: string | null;
  facts?: { label: string; value: string; raw?: string }[];
  assessedBy?: string | null;
  id?: string;
  createdAt?: Date;
};

/** Crea un'attività del presidio. L'assegnatario è obbligatorio: nessuna attività resta senza persona. */
export async function makeTask(ctx: EngineCtx, o: TaskOpts): Promise<TaskRow> {
  const [t] = await ctx.db
    .insert(tasks)
    .values({
      ...(o.id ? { id: o.id } : {}),
      tenantId: ctx.tenantId,
      systemId: o.systemId ?? null,
      kind: o.kind ?? 'action',
      category: o.category,
      module: 'assurance',
      title: o.title.slice(0, 300),
      summaryTitle: o.summaryTitle ?? null,
      contextLabel: `Verifiche indipendenti${o.systemName ? ` · ${o.systemName}` : ''}`,
      consequenceIfIgnored: o.consequence ?? null,
      note: o.note ?? null,
      facts: o.facts ?? [],
      dueDate: o.dueDate,
      escalation: 'default',
      subjectType: o.subjectType,
      subjectId: o.subjectId,
      resolvesCondition: o.resolves ?? (o.requestId ? `audit_request:${o.requestId}` : o.engagementId ? `audit_engagement:${o.engagementId}` : null),
      assigneeId: o.assigneeId,
      requestedBy: ctx.actor?.userId ?? null,
      allowedActions: o.allowedActions ?? (o.kind === 'decision' ? [] : ['complete']),
      gate: STEP_GATES[o.category] ?? [],
      assessedBy: o.assessedBy ?? null,
      createdAt: o.createdAt ?? now(),
    })
    .returning();
  await enqueueNotification(ctx.db, ctx.tenantId, {
    userIds: [o.assigneeId],
    event: 'task.assigned',
    title: o.kind === 'decision' ? `Hai una decisione: ${o.title}` : `Hai un’attività: ${o.title}`,
    link: { kind: 'task', id: t.id },
  });
  return t;
}

export async function closeTask(ctx: EngineCtx, id: string | null | undefined, outcome = 'completed', status: 'done' | 'cancelled' = 'done') {
  if (!id) return;
  await ctx.db
    .update(tasks)
    .set({ status, outcome, completedBy: ctx.actor?.userId ?? null, completedAt: now() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, id), eq(tasks.status, 'open')));
}

async function setEngagement(ctx: EngineCtx, e: EngagementRow, patch: Partial<EngagementRow>): Promise<EngagementRow> {
  const [u] = await ctx.db
    .update(auditEngagements)
    .set({ ...patch, updatedAt: now(), rowVersion: e.rowVersion + 1 })
    .where(and(eq(auditEngagements.tenantId, ctx.tenantId), eq(auditEngagements.id, e.id)))
    .returning();
  return u;
}
async function setPlan(ctx: EngineCtx, p: PlanRow, patch: Partial<PlanRow>): Promise<PlanRow> {
  const [u] = await ctx.db
    .update(auditPlans)
    .set({ ...patch, updatedAt: now(), rowVersion: p.rowVersion + 1 })
    .where(and(eq(auditPlans.tenantId, ctx.tenantId), eq(auditPlans.id, p.id)))
    .returning();
  return u;
}
async function setFinding(ctx: EngineCtx, f: FindingRow, patch: Partial<FindingRow>): Promise<FindingRow> {
  const [u] = await ctx.db
    .update(auditFindings)
    .set({ ...patch, updatedAt: now() })
    .where(and(eq(auditFindings.tenantId, ctx.tenantId), eq(auditFindings.id, f.id)))
    .returning();
  return u;
}

const STEP_TASK: Record<string, { title: string; due: (e: EngagementRow, today: string) => string }> = {
  independence: { title: 'Confermare l’indipendenza e il titolo di accesso ai dati', due: (_e, d) => businessDaysFrom(d, 5) },
  criteria: { title: 'Dichiarare e comunicare i criteri; definire il campione', due: (_e, d) => businessDaysFrom(d, 10) },
  fieldwork: { title: 'Raccogliere le prove ed esaminare il campione', due: (e, d) => (e.windowTo >= d ? e.windowTo : businessDaysFrom(d, 5)) },
  reporting: { title: 'Scrivere i rilievi ed emettere il rapporto', due: (_e, d) => businessDaysFrom(d, 10) },
  follow_up: { title: 'Seguire le decisioni sui rilievi', due: (_e, d) => businessDaysFrom(d, 20) },
};

/** Apre un passo della verifica (o la chiude). Il passo è assegnato a chi conduce. */
export async function startStep(ctx: EngineCtx, e: EngagementRow, step: string, o: { id?: string; createdAt?: Date; dueDate?: string } = {}): Promise<EngagementRow> {
  if (step === 'closed') return setEngagement(ctx, e, { status: 'closed', stepTaskId: null, closedAt: now() });
  const def = STEP_TASK[step];
  const name = (await loadWorld(ctx.db, ctx.tenantId)).sysById.get(e.systemId)?.name ?? null;
  const t = await makeTask(ctx, {
    id: o.id,
    createdAt: o.createdAt,
    category: `audit_step_${step}`,
    title: def.title,
    summaryTitle: name ? `${def.title}: ${name}` : def.title,
    assigneeId: e.leadAuditorId,
    dueDate: o.dueDate ?? def.due(e, auToday()),
    systemId: e.systemId,
    systemName: name,
    subjectType: 'audit_engagement',
    subjectId: e.id,
    allowedActions: step === 'reporting' ? [] : ['complete'],
    note: `${KIND_LABEL[e.kind].charAt(0).toUpperCase()}${KIND_LABEL[e.kind].slice(1)}`,
  });
  return setEngagement(ctx, e, { status: step, stepTaskId: t.id });
}

/* ---------------------------------------------------------------- indipendenza: errori */

export const conflictText = (c: Conflict[]) => c.map((x) => `${x.label}${x.date ? ` il ${fmtDay(x.date)}` : ''}`).join(' e ');
/** T-192 (audit-0.5.0): ogni conflitto spiega fonte, atto proprio, data e oggetto; dice se e come si contesta. */
export const conflictDetail = (x: Conflict) => ({
  key: x.key,
  kind: x.kind,
  label: x.label,
  date: x.date,
  source: x.source,
  act: x.act,
  ref: x.ref,
  contestable: x.source !== 'role',
  contest: x.contest,
});
export function conflictError(w: World, userId: string, systemId: string, c: Conflict[], asLead: boolean): AppError {
  return new AppError(
    403,
    'INDEPENDENCE_CONFLICT',
    `${nameOf(w, userId) ?? 'Questa persona'} non può ${asLead ? 'condurre questa verifica' : 'far parte della squadra'} su ${sysName(w, systemId) ?? 'questo impiego'}: ${conflictText(c)}.`,
    {
      userId,
      systemId,
      conflicts: c.map(conflictDetail),
      lookbackMonths: LOOKBACK_MONTHS,
      howToContest: 'La persona interessata può registrare un’osservazione su ciascun coinvolgimento (POST /audit/involvements/contests); per correggere un coinvolgimento del registro se ne chiede la revoca, che conferma una seconda persona.',
    },
  );
}

/* ---------------------------------------------------------------- piano */

/** Genera il piano dal registro: tutti gli impieghi in esercizio, priorità con i pesi fissati (versione 1). */
export async function generatePlan(ctx: AuCtx, year: number, o: { id?: string; at?: Date } = {}): Promise<PlanRow> {
  // due generazioni parallele dello stesso anno: la seconda vede il piano e risponde PLAN_EXISTS (mai un 500)
  await tenantLock(ctx.db, `audit-plan:${ctx.tenantId}`);
  const w = await loadWorld(ctx.db, ctx.tenantId);
  if (w.plans.some((p) => p.year === year)) throw conflict('PLAN_EXISTS', `Il piano ${year} esiste già`, { year });
  const at = o.at ?? now();
  const rows = perimeterOf(w).map((s) => ({ s, ...priorityOf(w, s, year) }));
  rows.sort((a, b) => b.score - a.score || (a.lastVerification ?? '').localeCompare(b.lastVerification ?? '') || a.s.name.localeCompare(b.s.name));
  const firstLow = rows.find((r) => r.klass === 'low');
  const [plan] = await ctx.db
    .insert(auditPlans)
    .values({
      ...(o.id ? { id: o.id } : {}),
      tenantId: ctx.tenantId,
      year,
      status: 'draft',
      generatedAt: at,
      generatedBy: ctx.actor.userId,
      priorityPolicyVersion: PRIORITY_POLICY_VERSION,
      priorityWeights: { ...PRIORITY_WEIGHTS },
      standardDays: { ...STANDARD_DAYS },
      createdAt: at,
      updatedAt: at,
    })
    .returning();
  let i = 0;
  for (const r of rows) {
    const free = auditorsOf(w).find((x) => involvementsOf(w, x.id, r.s.id).length === 0);
    const neededReason = r.neededReason ?? (r === firstLow ? 'campione dei sistemi a rischio basso' : null);
    await ctx.db.insert(auditPlanItems).values({
      tenantId: ctx.tenantId,
      planId: plan.id,
      systemId: r.s.id,
      klass: r.klass,
      days: STANDARD_DAYS[r.klass],
      priorityScore: r.score,
      reasons: r.reasons.map((label, k) => ({ key: `r${k + 1}`, label, points: 0 })),
      computedRank: i + 1,
      adoptedRank: i + 1,
      quarter: `q${Math.min(4, Math.floor(i / 3) + 1)}`,
      verificationType: 'first_party',
      leadAuditorId: free?.id ?? null,
      leadNote: free ? null : 'Nessun auditor interno indipendente: serve un verificatore esterno',
      needed: !!neededReason,
      neededReason,
    });
    i += 1;
  }
  await planEvent(ctx, plan, 'audit_plan.generated', `Piano ${year} generato dal registro: ${plural(rows.length, 'impiego in esercizio', 'impieghi in esercizio')}, ordinati per priorità (pesi versione ${PRIORITY_POLICY_VERSION})`);
  return plan;
}

/**
 * Limite noto chiuso (audit-0.3.0): un impiego entrato in esercizio dopo la generazione rende falsa «perimetro
 * completo». Finché il piano è in preparazione, chi lo propone aggiorna il perimetro: le righe mancanti si aggiungono in
 * coda, con la priorità calcolata con gli stessi pesi fissati (versione del piano); le righe esistenti non cambiano e
 * nessun impiego si toglie. Registrato nella storia del piano.
 */
export async function refreshPerimeter(ctx: AuCtx, plan: PlanRow): Promise<{ added: string[] }> {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const p = w.plans.find((x) => x.id === plan.id)!;
  if (p.status !== 'draft') throw conflict('STEP_LOCKED', 'Il perimetro si aggiorna solo mentre il piano è in preparazione');
  if (p.priorityPolicyVersion !== PRIORITY_POLICY_VERSION) throw conflict('POLICY_CHANGED', 'I pesi della priorità sono cambiati dalla generazione: il piano va generato di nuovo');
  const items = itemsOf(w, p);
  const inPlan = new Set(items.map((i) => i.systemId));
  const rows = perimeterOf(w)
    .filter((s) => !inPlan.has(s.id))
    .map((s) => ({ s, ...priorityOf(w, s, p.year) }))
    .sort((a, b) => b.score - a.score || a.s.name.localeCompare(b.s.name));
  let computed = items.reduce((m, i) => Math.max(m, i.computedRank), 0);
  let adopted = items.reduce((m, i) => Math.max(m, i.adoptedRank), 0);
  for (const r of rows) {
    const free = auditorsOf(w).find((x) => involvementsOf(w, x.id, r.s.id).length === 0);
    computed += 1;
    adopted += 1;
    await ctx.db.insert(auditPlanItems).values({
      tenantId: ctx.tenantId,
      planId: p.id,
      systemId: r.s.id,
      klass: r.klass,
      days: STANDARD_DAYS[r.klass],
      priorityScore: r.score,
      reasons: r.reasons.map((label, k) => ({ key: `r${k + 1}`, label, points: 0 })),
      computedRank: computed,
      adoptedRank: adopted,
      quarter: 'q4',
      verificationType: 'first_party',
      leadAuditorId: free?.id ?? null,
      leadNote: free ? null : 'Nessun auditor interno indipendente: serve un verificatore esterno',
      needed: !!r.neededReason,
      neededReason: r.neededReason,
    });
  }
  if (rows.length) {
    await setPlan(ctx, p, {});
    await planEvent(ctx, p, 'audit_plan.perimeter_updated', `Perimetro aggiornato: ${plural(rows.length, 'impiego entrato', 'impieghi entrati')} in esercizio dopo la generazione (${rows.map((r) => r.s.name).join(', ')}), aggiunti in coda all’ordine`, {
      after: { added: rows.map((r) => r.s.id) },
    });
  }
  return { added: rows.map((r) => r.s.id) };
}

export async function openProposeTask(ctx: AuCtx, plan: PlanRow, o: { id?: string; dueDate?: string; note?: string | null; createdAt?: Date } = {}) {
  const t = await makeTask(ctx, {
    id: o.id,
    createdAt: o.createdAt,
    category: 'audit_plan',
    title: `Completare la proposta del piano ${plan.year}: trimestri, verificatori, risorse`,
    summaryTitle: `Completare la proposta del piano delle verifiche ${plan.year}`,
    assigneeId: plan.generatedBy,
    dueDate: o.dueDate ?? businessDaysFrom(auToday(), 15),
    subjectType: 'audit_plan',
    subjectId: plan.id,
    note: o.note ?? null,
  });
  return setPlan(ctx, plan, { proposeTaskId: t.id });
}

export async function patchPlanItem(ctx: AuCtx, plan: PlanRow, itemId: string, b: { adoptedRank?: number; overrideRationale?: string | null; quarter?: string; verificationType?: string; leadAuditorId?: string | null }) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const it = itemsOf(w, plan).find((i) => i.id === itemId);
  if (!it) throw new AppError(404, 'NOT_FOUND', 'Riga del piano non trovata');
  const sys = sysName(w, it.systemId);
  if (b.leadAuditorId !== undefined && b.leadAuditorId !== null) {
    const x = w.userById.get(b.leadAuditorId);
    if (!x || !x.active) throw validationError('Verificatore non valido', { field: 'leadAuditorId' });
    const c = involvementsOf(w, x.id, it.systemId);
    if (c.length) throw conflictError(w, x.id, it.systemId, c, true);
    if (x.role !== 'auditor') throw validationError('Conduce la verifica un auditor', { field: 'leadAuditorId' });
  }
  const list = ordered(w, plan);
  if (b.adoptedRank !== undefined) {
    if (b.adoptedRank < 1 || b.adoptedRank > list.length) throw validationError('Posizione non valida', { field: 'adoptedRank' });
    const why = typeof b.overrideRationale === 'string' ? b.overrideRationale.trim() : '';
    if (b.adoptedRank !== it.computedRank && why.length < 10) {
      throw validationError('Spostare un impiego rispetto all’ordine calcolato richiede una motivazione (almeno 10 caratteri)', { field: 'overrideRationale' });
    }
    const rest = list.filter((x) => x.id !== it.id);
    rest.splice(b.adoptedRank - 1, 0, it);
    for (const [k, x] of rest.entries()) {
      const patch: Partial<typeof x> = { adoptedRank: k + 1 };
      if (x.id === it.id) patch.overrideRationale = b.adoptedRank !== it.computedRank ? why : null;
      if (x.adoptedRank !== k + 1 || x.id === it.id) await ctx.db.update(auditPlanItems).set(patch).where(and(eq(auditPlanItems.tenantId, ctx.tenantId), eq(auditPlanItems.id, x.id)));
    }
    await planEvent(ctx, plan, 'audit_plan.item_moved', `${sys}: posizione ${it.computedRank} → ${b.adoptedRank}`, { rationale: b.adoptedRank !== it.computedRank ? why : null, after: { itemId: it.id, adoptedRank: b.adoptedRank } });
  }
  const patch: Record<string, unknown> = {};
  if (b.quarter !== undefined) patch.quarter = b.quarter;
  if (b.verificationType !== undefined) patch.verificationType = b.verificationType;
  if (b.leadAuditorId !== undefined) {
    patch.leadAuditorId = b.leadAuditorId;
    patch.leadNote = b.leadAuditorId ? null : 'Verificatore da indicare';
  }
  if (Object.keys(patch).length) {
    await ctx.db.update(auditPlanItems).set(patch).where(and(eq(auditPlanItems.tenantId, ctx.tenantId), eq(auditPlanItems.id, it.id)));
    const parts = [
      b.quarter ? `trimestre ${b.quarter.toUpperCase()}` : null,
      b.leadAuditorId !== undefined ? `verifica ${nameOf(w, b.leadAuditorId) ?? 'da indicare'}` : null,
      b.verificationType ? TYPE_LABEL[b.verificationType] : null,
    ].filter(Boolean);
    await planEvent(ctx, plan, 'audit_plan.item_updated', `${sys}: ${parts.join(', ')}`, { after: { itemId: it.id, ...patch } });
  }
  await ctx.db.update(auditPlans).set({ updatedAt: now(), rowVersion: plan.rowVersion + 1 }).where(and(eq(auditPlans.tenantId, ctx.tenantId), eq(auditPlans.id, plan.id)));
}

export async function setResources(ctx: AuCtx, plan: PlanRow, b: { internalDays: number; externalDays: number }) {
  const u = await setPlan(ctx, plan, { internalDays: b.internalDays, externalDays: b.externalDays });
  const w = await loadWorld(ctx.db, ctx.tenantId);
  await planEvent(ctx, u, 'audit_plan.resources_set', `Giornate disponibili: ${b.internalDays} interne, ${b.externalDays} esterne. ${coverageSentence(w, u)}`, { after: b });
  return u;
}

/**
 * Chi approva il piano (A2): il board se c'è; altrimenti il CAIO (indipendenza ridotta). Mai chi l'ha proposto o
 * generato, né chi è legato a loro per origine nei due versi (giro 22, stessa regola del punto unico).
 */
export function planApprover(w: World, proposerId: string, generatedBy?: string | null) {
  const out = new Set<string>([proposerId]);
  for (const id of [proposerId, generatedBy]) {
    if (!id) continue;
    out.add(id);
    for (const o of originsInWorld(w, id)) out.add(o);
  }
  // giro 26: mai chi aspetta il collegamento nuovo
  const list = assignableUsers(w).filter((u) => !out.has(u.id));
  return list.find((u) => u.role === 'board') ?? list.find((u) => u.role === 'caio') ?? null;
}

/** Dopo la chiusura dell'attività `audit_plan` (gate già soddisfatto): piano proposto, approvazione al vertice. */
export async function planProposed(ctx: EngineCtx, task: TaskRow) {
  const actx = ctx as AuCtx;
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const p = w.plans.find((x) => x.id === task.subjectId)!;
  const approver = planApprover(w, task.assigneeId ?? p.generatedBy, p.generatedBy);
  const c = coverageOf(w, p);
  const sentence = coverageSentence(w, p);
  const t = await makeTask(ctx, {
    kind: 'decision',
    category: 'audit_plan_approval',
    title: `Approvare il piano delle verifiche ${p.year} e decidere sul divario di copertura`,
    summaryTitle: `Approvare il piano delle verifiche ${p.year}`,
    assigneeId: approver!.id,
    dueDate: businessDaysFrom(auToday(), 15),
    subjectType: 'audit_plan',
    subjectId: p.id,
    assessedBy: task.assigneeId,
    allowedActions: ['approve', 'approve_with_conditions', 'restrict_scope', 'request_integration'],
    consequence: `Se non decidi, le verifiche del ${p.year} non partono e il divario di copertura resta senza responsabile.`,
    facts: [
      { label: 'Copertura', value: sentence },
      { label: 'Giornate', value: `${c.daysAvailable ?? 0} disponibili, ${c.daysNeeded} per coprire tutto il necessario` },
      { label: 'Perimetro', value: `${c.perimeter} impieghi in esercizio: nessuno escluso` },
      ...(approver!.role === 'caio' ? [{ label: 'Indipendenza', value: 'ridotta: approva il CAIO perché non c’è un organo di vertice', raw: 'reduced_independence' }] : []),
    ],
  });
  await setPlan(ctx, p, { status: 'proposed', approvalTaskId: t.id });
  await planEvent(actx, p, 'audit_plan.proposed', `Piano proposto a ${approver!.name}: ${sentence}`);
}

/** Prima di chiudere la proposta: deve esserci chi approva (nessuna attività senza assegnatario). */
export async function assertPlanApprover(ctx: EngineCtx, task: TaskRow) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const p = w.plans.find((x) => x.id === task.subjectId);
  if (!p || p.status !== 'draft' || p.proposeTaskId !== task.id) throw conflict('STEP_LOCKED', 'Il piano non è più in preparazione con questa attività');
  if (!planApprover(w, task.assigneeId ?? p.generatedBy, p.generatedBy)) {
    throw conflict('NO_APPROVER', 'Non c’è nessuno che possa approvare il piano (né un organo di vertice né un CAIO attivo diverso da chi propone): chiedi all’amministratore di aggiungerlo.');
  }
}

export const PLAN_ACTION_LABELS = {
  approve: 'Approva con le risorse per tutto',
  approve_with_conditions: 'Approva con risorse in parte',
  restrict_scope: 'Approva e assumi il rischio del divario',
  request_integration: 'Rimanda alla proposta',
};

/** SoD-AUD-2 prima del gate: chi ha generato o proposto il piano non lo approva (403 con la regola). */
export async function planApprovalPrecheck(ctx: EngineCtx, task: TaskRow) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const p = w.plans.find((x) => x.id === task.subjectId);
  if (!p || p.status !== 'proposed' || p.approvalTaskId !== task.id) throw conflict('STEP_LOCKED', 'Il piano non aspetta più questa approvazione');
  const me = ctx.actor!.userId;
  if (me === p.generatedBy || me === task.assessedBy) {
    throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'Chi ha proposto il piano non lo approva', { rule: 'SoD-AUD-2', taskId: task.id });
  }
  // giro 22: nemmeno chi è legato per origine (nei due versi) a chi l'ha generato o proposto
  if ([p.generatedBy, task.assessedBy].some((id) => id && originsInWorld(w, id).has(me))) {
    throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'Sei legato per origine a chi ha proposto il piano (l’hai creato, invitato o nominato, o ti ha creato lui): lo approva un’altra persona', { rule: 'SoD-AUD-2', taskId: task.id });
  }
}

export async function planApprovalDecided(ctx: EngineCtx, task: TaskRow, input: { action: string; rationale: string; conditions: string[] }) {
  const actx = ctx as AuCtx;
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const p = w.plans.find((x) => x.id === task.subjectId)!;
  if (input.action === 'request_integration') {
    const u = await setPlan(ctx, p, { status: 'draft' });
    await planEvent(actx, p, 'audit_plan.returned', 'Piano rimandato alla proposta', { rationale: input.rationale });
    await openProposeTask(actx, u, { dueDate: businessDaysFrom(auToday(), 10), note: `Rimandato da ${actx.actor.name ?? nameOf(w, actx.actor.userId)}: ${input.rationale}` });
    return;
  }
  const gap = input.action === 'approve' ? 'full' : input.action === 'approve_with_conditions' ? 'partial' : 'risk_assumed';
  await setPlan(ctx, p, {
    status: 'approved',
    gapDecision: gap,
    approvalMode: actx.actor.role === 'board' ? 'board' : 'caio_reduced_independence',
    approvedBy: actx.actor.userId,
    approvedAt: now(),
    approvalRationale: input.rationale,
    approvalConditions: input.conditions,
  });
  await planEvent(actx, p, 'audit_plan.approved', `Piano approvato: ${GAP_DECISION_LABEL[gap]}`, { rationale: input.rationale, after: { gapDecision: gap, conditions: input.conditions } });
}

/* ---------------------------------------------------------------- verifiche */

async function nextCode(ctx: EngineCtx, w: World): Promise<string> {
  const year = auToday().slice(0, 4);
  const n = w.engagements
    .map((e) => /^VER-(\d{4})-(\d{3,})$/.exec(e.code))
    .filter((m): m is RegExpExecArray => !!m && m[1] === year)
    .reduce((mx, m) => Math.max(mx, Number(m[2])), 0);
  return `VER-${year}-${String(n + 1).padStart(3, '0')}`;
}

/** Criteri proposti: per l'effettività della sorveglianza i 10 della specifica; altrimenti dalla matrice dei controlli. */
async function proposedCriteria(ctx: EngineCtx, systemId: string, kind: string) {
  if (kind === 'oversight_effectiveness') return OVERSIGHT_CRITERIA.map((c) => ({ key: c.key, description: c.description, expectedEvidence: c.expectedEvidence, mandatory: !!c.mandatory, legal: isLegalRef(c.key), catalogRef: c.key }));
  const { computeChains } = await import('../domain/compliance.js');
  const chains = (await computeChains(ctx.db, ctx.tenantId, [systemId])).get(systemId);
  const rows = (chains?.rows ?? []).filter((r) => r.applicability === 'applicable' && r.control).slice(0, 8);
  return rows.map((r, i) => ({
    key: `C-${i + 1}`,
    description: `${r.requirement.title}: la misura «${r.control!.title}» è applicata ed efficace`.slice(0, 500),
    expectedEvidence: (r.evidence?.title ?? 'Documento che mostra la misura applicata').slice(0, 300),
    mandatory: false,
    // T-184: il carattere «di legge» viene dalla chiave del catalogo (codice del requisito), conservata sul criterio
    legal: isLegalRef(String(r.requirement.code)),
    catalogRef: String(r.requirement.code),
  }));
}

export type CreateEngagementInput = { planItemId?: string; originRef?: string; systemId?: string; kind?: string; leadAuditorId?: string; verificationType?: string; windowFrom: string; windowTo: string };

export async function createEngagement(ctx: AuCtx, b: CreateEngagementInput, o: { id?: string; code?: string; at?: Date; skipWindowCheck?: boolean } = {}): Promise<EngagementRow> {
  // numerazione e «una verifica per riga del piano» serializzate per tenant (T-187)
  await tenantLock(ctx.db, `audit-engagement:${ctx.tenantId}`);
  const w = await loadWorld(ctx.db, ctx.tenantId);
  let systemId: string;
  let planId: string | null = null;
  let planItemId: string | null = null;
  let kind = 'standard';
  let origin = 'request';
  let originRef: string | null = null;
  let item = null as (typeof w.items)[number] | null;
  if (b.planItemId) {
    item = w.items.find((i) => i.id === b.planItemId) ?? null;
    const plan = item ? w.plans.find((p) => p.id === item!.planId) : null;
    if (!item || !plan) throw validationError('Riga del piano non valida', { field: 'planItemId' });
    if (plan.status !== 'approved' && plan.status !== 'in_execution') throw conflict('PLAN_NOT_APPROVED', 'Le verifiche del piano partono dopo l’approvazione del vertice');
    if (item.engagementId) throw conflict('ENGAGEMENT_EXISTS', 'Per questa riga del piano c’è già una verifica', { engagementId: item.engagementId });
    systemId = item.systemId;
    planId = plan.id;
    planItemId = item.id;
    origin = 'plan';
  } else if (b.originRef) {
    const a = w.actionById.get(b.originRef);
    if (!a || a.dutyKind !== 'early_verification' || !a.systemId) throw validationError('Verifica anticipata non valida', { field: 'originRef' });
    const existing = w.engagements.find((e) => e.originRef === a.id && e.status !== 'cancelled');
    if (existing) throw conflict('ENGAGEMENT_EXISTS', 'Questa verifica anticipata è già avviata', { engagementId: existing.id });
    if (!['open'].includes(a.status)) throw conflict('ORIGIN_CLOSED', 'La verifica anticipata non è più da fare');
    systemId = a.systemId;
    kind = 'oversight_effectiveness';
    origin = 'oversight_alarm';
    originRef = a.id;
  } else {
    const s = b.systemId ? w.sysById.get(b.systemId) : null;
    if (!s) throw validationError('Impiego non valido', { field: 'systemId' });
    systemId = s.id;
    if (b.kind === 'oversight_effectiveness') kind = 'oversight_effectiveness';
  }
  const lead = b.leadAuditorId ?? item?.leadAuditorId ?? ctx.actor.userId;
  const leadUser = w.userById.get(lead);
  if (!leadUser || !leadUser.active) throw validationError('Verificatore non valido', { field: 'leadAuditorId' });
  const c = involvementsOf(w, lead, systemId);
  if (c.length) throw conflictError(w, lead, systemId, c, true);
  if (leadUser.role !== 'auditor') throw validationError('Conduce la verifica un auditor (anche esterno, con il ruolo di auditor)', { field: 'leadAuditorId' });
  const today = auToday();
  if (!o.skipWindowCheck) {
    if (b.windowTo < b.windowFrom) throw validationError('La fine della finestra non può precedere l’inizio', { field: 'windowTo' });
    if (b.windowFrom < today) throw validationError('La finestra non può iniziare nel passato', { field: 'windowFrom' });
    if (b.windowTo > addDaysTo(b.windowFrom, LIMITS.windowDays)) throw validationError('La finestra del lavoro sul campo dura al più un anno', { field: 'windowTo' });
  }
  const type = b.verificationType ?? item?.verificationType ?? 'first_party';
  const code = o.code ?? (await nextCode(ctx, w));
  const at = o.at ?? now();
  const [e] = await ctx.db
    .insert(auditEngagements)
    .values({
      ...(o.id ? { id: o.id } : {}),
      tenantId: ctx.tenantId,
      code,
      planId,
      planItemId,
      systemId,
      kind,
      origin,
      originRef,
      leadAuditorId: lead,
      verificationType: type,
      windowFrom: b.windowFrom,
      windowTo: b.windowTo,
      status: 'independence',
      createdBy: ctx.actor.userId,
      createdAt: at,
      updatedAt: at,
    })
    .returning();
  await ctx.db.insert(auditEngagementMembers).values({ tenantId: ctx.tenantId, engagementId: e.id, userId: lead, role: 'lead', addedBy: ctx.actor.userId, addedAt: at });
  for (const [i, cr] of (await proposedCriteria(ctx, systemId, kind)).entries()) {
    await ctx.db.insert(auditCriteria).values({ tenantId: ctx.tenantId, engagementId: e.id, ...cr, position: i + 1 });
  }
  if (item) await ctx.db.update(auditPlanItems).set({ engagementId: e.id }).where(and(eq(auditPlanItems.tenantId, ctx.tenantId), eq(auditPlanItems.id, item.id)));
  await engagementEvent(ctx, e, 'audit.engagement_created', `Verifica avviata ${ORIGIN_LABEL[origin]}: ${KIND_LABEL[kind]}, conduce ${leadUser.name}`, { after: { kind, origin, originRef, leadAuditorId: lead, windowFrom: b.windowFrom, windowTo: b.windowTo } });
  return e;
}

export async function addTeamMember(ctx: AuCtx, e: EngagementRow, userId: string): Promise<EngagementRow> {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const x = w.userById.get(userId);
  // chi è già stato in squadra (anche se escluso dopo la valutazione dei legami) non rientra
  if (!x || !x.active || x.role === 'board' || x.id === e.leadAuditorId || everMember(w, e, x.id)) throw validationError('Persona non valida', { field: 'userId' });
  if (teamIds(w, e).length >= LIMITS.teamMembers) throw conflict('TEAM_LIMIT', `La squadra ha già ${LIMITS.teamMembers} persone oltre a chi conduce`);
  const c = involvementsOf(w, x.id, e.systemId);
  if (c.length) {
    // il tentativo bloccato resta nella storia (V.9): la risposta 403 non annulla questa scrittura (vedi rotta)
    throw Object.assign(conflictError(w, x.id, e.systemId, c, false), { auditConflict: { e, x, c } });
  }
  await ctx.db.insert(auditEngagementMembers).values({ tenantId: ctx.tenantId, engagementId: e.id, userId: x.id, role: 'member', addedBy: ctx.actor.userId, addedAt: now(), acceptance: 'pending' });
  await engagementEvent(ctx, e, 'audit.team_member_added', `${x.name} è invitato nella squadra: accetta (o dichiara la propria indipendenza) oppure rifiuta prima del lavoro sul campo`, { after: { userId: x.id, acceptance: 'pending' } });
  // T-198: la persona lo sa subito — attività e avviso — e sa che cosa comporta e come rifiutare
  await makeTask(ctx, {
    category: 'audit_team_invitation',
    title: `Sei stato messo nella squadra della verifica su ${sysName(w, e.systemId)}: accetta o rifiuta`,
    summaryTitle: 'Un invito in una squadra di verifica',
    assigneeId: x.id,
    dueDate: e.windowFrom < auToday() ? auToday() : e.windowFrom,
    systemId: e.systemId,
    systemName: sysName(w, e.systemId),
    subjectType: 'audit_engagement',
    subjectId: e.id,
    resolves: `audit_team_invitation:${e.id}:${x.id}`,
    allowedActions: [],
    consequence: 'Finché sei in squadra non puoi ricevere ruoli operativi su questo impiego (responsabile, revisore, verificatore…). Se non accetti né rifiuti, alla partenza del lavoro sul campo l’invito resta aperto e la verifica non va avanti.',
    note: `Ti ha messo in squadra ${nameOf(w, ctx.actor.userId)} il ${fmtDay(auToday())}. Accetta (o dichiara la tua indipendenza), oppure rifiuta entro l’inizio del lavoro sul campo (${fmtDay(e.windowFrom)}). Finché non accetti vedi solo l’essenziale della verifica.`,
    facts: [
      { label: 'Verifica', value: e.code },
      { label: 'Messo in squadra da', value: nameOf(w, ctx.actor.userId) ?? '—' },
      { label: 'Si può rifiutare fino al', value: fmtDay(e.windowFrom) },
    ],
  });
  if (e.status !== 'independence') {
    // A15: un nuovo membro richiede la sua dichiarazione: si torna al passo dell'indipendenza
    await closeTask(ctx, e.stepTaskId, 'returned_to_independence', 'cancelled');
    return startStep(ctx, e, 'independence');
  }
  return e;
}

/** T-198: la persona invitata accetta (anche dichiarando l'indipendenza). Idempotente. */
export async function acceptTeamInvitation(ctx: AuCtx, e: EngagementRow, quiet = false): Promise<boolean> {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const m = memberOf(w, e, ctx.actor.userId);
  if (!m || m.acceptance !== 'pending') {
    if (quiet) return false;
    throw conflict('NO_INVITATION', 'Non hai un invito in sospeso in questa verifica');
  }
  await ctx.db.update(auditEngagementMembers).set({ acceptance: 'accepted', respondedAt: now() }).where(and(eq(auditEngagementMembers.tenantId, ctx.tenantId), eq(auditEngagementMembers.id, m.id)));
  for (const t of w.openTasks.filter((x) => x.resolvesCondition === `audit_team_invitation:${e.id}:${m.userId}`)) await closeTask(ctx, t.id, 'accepted');
  await engagementEvent(ctx, e, 'audit.team_invitation_accepted', `${nameOf(w, m.userId)} accetta di far parte della squadra`, { after: { userId: m.userId } });
  return true;
}

/** T-198: la persona invitata rifiuta, fino alla partenza del lavoro sul campo; esce dalla squadra e dal blocco SoD-AUD-7. */
export async function declineTeamInvitation(ctx: AuCtx, e: EngagementRow, note: string | null) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const m = memberOf(w, e, ctx.actor.userId);
  if (!m || !isPendingMember(w, e, ctx.actor.userId)) throw conflict('NO_INVITATION', 'Non hai un invito in sospeso in questa verifica (se hai già accettato o dichiarato, chiedi a chi conduce)');
  if (!canDeclineInvitation(w, e, ctx.actor.userId)) throw conflict('INVITATION_EXPIRED', 'Il lavoro sul campo è partito: l’invito non si rifiuta più. Se non puoi far parte della squadra, il CAIO (o il vertice) può toglierti con una motivazione');
  await ctx.db
    .update(auditEngagementMembers)
    .set({ acceptance: 'declined', respondedAt: now(), responseNote: note?.trim() || null })
    .where(and(eq(auditEngagementMembers.tenantId, ctx.tenantId), eq(auditEngagementMembers.id, m.id)));
  for (const t of w.openTasks.filter((x) => x.resolvesCondition === `audit_team_invitation:${e.id}:${m.userId}`)) await closeTask(ctx, t.id, 'declined');
  await engagementEvent(ctx, e, 'audit.team_invitation_declined', `${nameOf(w, m.userId)} rifiuta l’invito nella squadra: non ne fa parte`, { rationale: note?.trim() || null, after: { userId: m.userId } });
  await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [e.leadAuditorId], event: 'audit.team_invitation_declined', title: `${nameOf(w, m.userId)} ha rifiutato l’invito nella squadra della verifica`, link: null });
}

/**
 * T-198: togliere una persona dalla squadra (non chi conduce): il CAIO non in conflitto, altrimenti il vertice
 * (SoD-AUD-9, dal punto unico), con una motivazione di almeno 20 caratteri. Resta nella storia; la persona è avvisata.
 */
export async function removeTeamMember(ctx: AuCtx, e: EngagementRow, userId: string, rationale: string) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  if (['closed', 'cancelled'].includes(e.status)) throw conflict('ENGAGEMENT_CLOSED', 'La verifica è chiusa o annullata');
  assertDecide(w, ctx.actor, 'team.remove', { engagement: e });
  const m = memberOf(w, e, userId);
  if (!m || !teamIds(w, e).includes(userId)) throw validationError('Questa persona non fa parte della squadra (chi conduce non si toglie: la verifica passa a un altro auditor)', { field: 'userId' });
  const why = rationale.trim();
  if (why.length < 20) throw validationError('Motiva perché togli la persona dalla squadra (almeno 20 caratteri): resta nella storia', { field: 'rationale' });
  await ctx.db
    .update(auditEngagementMembers)
    .set({ acceptance: 'removed', removedBy: ctx.actor.userId, removedAt: now(), removalReason: why })
    .where(and(eq(auditEngagementMembers.tenantId, ctx.tenantId), eq(auditEngagementMembers.id, m.id)));
  for (const t of w.openTasks.filter((x) => x.resolvesCondition === `audit_team_invitation:${e.id}:${userId}`)) await closeTask(ctx, t.id, 'removed', 'cancelled');
  await engagementEvent(ctx, e, 'audit.team_member_removed', `${nameOf(w, userId)} tolto dalla squadra da ${nameOf(w, ctx.actor.userId)}`, { rationale: why, after: { userId, removedBy: ctx.actor.userId, removedByRole: ctx.actor.role } });
  await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [userId, e.leadAuditorId].filter((x) => x !== ctx.actor.userId), event: 'audit.team_member_removed', title: `${nameOf(w, userId)} non fa più parte della squadra della verifica: ${why}`.slice(0, 300), link: null });
}

/** Scrive il tentativo bloccato in una transazione propria (la richiesta risponde 403 e annulla la sua). */
export async function recordIndependenceAttempt(ctx: AuCtx, e: EngagementRow, userName: string, c: Conflict[]) {
  await engagementEvent(ctx, e, 'audit.independence_conflict', `Tentativo di aggiungere ${userName} alla squadra: bloccato per conflitto (${c.map((k) => k.kind).join(', ')})`, { after: { conflicts: c.map((k) => k.kind) } });
}

export type DeclarationInput = {
  /** T-183: risposta strutturata alla domanda «hai altri legami personali o economici con l'impiego o con chi ne risponde?». */
  hasOtherLinks?: boolean;
  otherLinks?: string | null;
  competence: 'adequate' | 'to_integrate';
  competenceNote?: string | null;
  dataAccessTitle: string;
  dataAccessReference: string;
  dataAccessDatedAt: string;
};

/**
 * Dichiarazione di indipendenza (V.15, T-183). L'esito lo calcola il server:
 * - un coinvolgimento nel registro (ultimi 24 mesi) → `not_independent` (non si supera: chi conduce esclude la persona);
 * - altri legami dichiarati («sì» + descrizione) → `to_assess`: serve la valutazione registrata di una persona ammessa
 *   (CAIO senza conflitti, altrimenti il vertice) che ammette con motivazione e salvaguardie oppure esclude; finché
 *   resta una dichiarazione da valutare il passo non si chiude e la verifica non conta;
 * - altrimenti `independent`.
 * Senza `hasOtherLinks` (client precedenti) vale il testo: «nessuno»/«no» = no, qualsiasi altro testo = sì.
 * Il testo dei legami non entra nella storia (la legge chi è verificato): resta nella dichiarazione, visibile solo alla
 * squadra e a chi valuta.
 */
export async function declareIndependence(ctx: AuCtx, e: EngagementRow, b: DeclarationInput) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  if (!isTeam(w, e, ctx.actor.userId)) throw forbidden('Dichiara l’indipendenza chi fa parte della verifica, per sé');
  if (e.status !== 'independence') throw conflict('STEP_LOCKED', 'Le dichiarazioni si registrano al passo «Indipendenza»');
  if (declarationsOf(w, e).some((d) => d.userId === ctx.actor.userId)) throw conflict('ALREADY_DECLARED', 'Hai già dichiarato per questa verifica');
  // T-198: dichiarare l'indipendenza vale come accettazione dell'invito
  if (isPendingMember(w, e, ctx.actor.userId)) await acceptTeamInvitation(ctx, e, true);
  const text = (b.otherLinks ?? '').trim();
  let has = b.hasOtherLinks;
  if (has === undefined) {
    if (!text) throw validationError('Rispondi alla domanda sugli altri legami: sì o no', { field: 'hasOtherLinks' });
    has = !NO_LINKS.test(text);
  }
  if (has && (text.length < 10 || NO_LINKS.test(text))) throw validationError('Descrivi i legami: con chi e di che tipo (almeno 10 caratteri)', { field: 'otherLinks' });
  if (!has && text && !NO_LINKS.test(text)) throw validationError('Hai risposto che non hai altri legami: lascia vuota la descrizione, oppure rispondi «sì» e descrivili', { field: 'otherLinks' });
  if (b.competence === 'to_integrate' && (b.competenceNote ?? '').trim().length < 10) throw validationError('Scrivi come la integri (almeno 10 caratteri)', { field: 'competenceNote' });
  if (b.dataAccessDatedAt > auToday()) throw validationError('La data del titolo non può essere futura', { field: 'dataAccessDatedAt' });
  if (b.dataAccessDatedAt > e.windowFrom) throw validationError('Il titolo deve essere anteriore all’inizio del lavoro sul campo', { field: 'dataAccessDatedAt' });
  const found = involvementsOf(w, ctx.actor.userId, e.systemId);
  const outcome = found.length ? 'not_independent' : has ? 'to_assess' : 'independent';
  const { DERIVED_FROM, NOT_DERIVABLE } = await import('./rules.js');
  const [d] = await ctx.db
    .insert(auditIndependenceDeclarations)
    .values({
      tenantId: ctx.tenantId,
      engagementId: e.id,
      userId: ctx.actor.userId,
      otherLinks: has ? text : 'nessuno',
      hasOtherLinks: has,
      competence: b.competence,
      competenceNote: b.competenceNote?.trim() || null,
      dataAccessTitle: b.dataAccessTitle,
      dataAccessReference: b.dataAccessReference.trim(),
      dataAccessDatedAt: b.dataAccessDatedAt,
      autoCheck: { ok: found.length === 0, conflicts: found.map((c) => ({ label: c.label, on: c.date ?? '' })), derivedFrom: DERIVED_FROM, notDerivable: NOT_DERIVABLE },
      outcome,
      declaredAt: now(),
    })
    .returning();
  const who = nameOf(w, ctx.actor.userId);
  const assessors = outcome === 'to_assess' ? independenceAssessorsOf(w, e, ctx.actor.userId) : [];
  await engagementEvent(
    ctx,
    e,
    'audit.independence_declared',
    outcome === 'independent'
      ? `Indipendenza dichiarata da ${who}: nessun coinvolgimento trovato, nessun altro legame`
      : outcome === 'to_assess'
        ? `Dichiarazione di ${who}: altri legami dichiarati, da valutare${assessors.length ? ` (valuta ${assessors.map((u) => u.name).join(', ')})` : ' (nessuno può valutarli: chi conduce può solo escludere)'}`
        : `Dichiarazione di ${who}: non indipendente (${conflictText(found)})`,
    { rationale: null, after: { outcome, hasOtherLinks: has, conflicts: found.map((c) => c.kind) } },
  );
  if (assessors.length) {
    await makeTask(ctx, {
      category: 'audit_independence_assessment',
      title: `Valutare i legami dichiarati da ${who} per la verifica indipendente`,
      summaryTitle: 'Legami dichiarati da valutare',
      assigneeId: assessors[0].id,
      dueDate: businessDaysFrom(auToday(), 5),
      systemId: e.systemId,
      systemName: sysName(w, e.systemId),
      subjectType: 'audit_engagement',
      subjectId: e.id,
      resolves: `audit_independence:${d.id}`,
      allowedActions: [],
      consequence: 'Finché i legami non sono valutati la verifica non passa ai criteri e non conta per la copertura.',
      note: `${who} ha dichiarato altri legami con l’impiego verificato: ammetti con motivazione e salvaguardie, oppure escludi.`,
    });
  }
  return { autoCheck: found, outcome, hasOtherLinks: has };
}

export type IndependenceAssessmentInput = { decision: 'admit' | 'exclude'; rationale: string; safeguards?: string | null };

/**
 * T-183: valutazione registrata di una dichiarazione (sola aggiunta, una per dichiarazione).
 * - Ammettere: solo chi è ammesso a valutare (CAIO senza conflitti con la verifica, altrimenti il vertice; mai chi
 *   dichiara, chi è in squadra o chi è verificato), solo per legami dichiarati senza conflitti nel registro, con
 *   motivazione (almeno 30 caratteri) e salvaguardie (almeno 10).
 * - Escludere: chi valuta oppure chi conduce (escludere non riduce la tutela), per legami da valutare o conflitti del
 *   registro. Se l'escluso è chi conduce, la verifica passa a un altro auditor indipendente; se non c'è, si sospende (T-193).
 * Va nella storia e nel rapporto.
 */
export async function assessIndependence(ctx: AuCtx, e: EngagementRow, userId: string, b: IndependenceAssessmentInput) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  if (e.status !== 'independence') throw conflict('STEP_LOCKED', 'Le dichiarazioni si valutano al passo «Indipendenza»');
  const d = declarationsOf(w, e).find((x) => x.userId === userId) ?? null;
  const live = involvementsOf(w, userId, e.systemId);
  if (!isTeam(w, e, userId)) throw validationError('Questa persona non fa parte della squadra di questa verifica', { field: 'userId' });
  // chi è in conflitto nel registro si esclude anche prima di dichiarare (solo esclusione)
  if (!d && !(b.decision === 'exclude' && live.length)) throw validationError('Questa persona non ha una dichiarazione in questa verifica: senza dichiarazione si può solo escludere chi risulta in conflitto', { field: 'userId' });
  const state = independenceStateOf(w, e, userId);
  if (state === 'admitted' || state === 'excluded') throw conflict('ALREADY_ASSESSED', 'Questa dichiarazione è già stata valutata: la valutazione non si riscrive');
  const me = ctx.actor;
  const assessor = decide(w, me, 'independence.assess', { engagement: e, declarantId: userId }).allowed;
  const lead = me.userId === e.leadAuditorId;
  const rationale = b.rationale.trim();
  const safeguards = (b.safeguards ?? '').trim() || null;
  if (b.decision === 'admit') {
    if (state !== 'to_assess' || live.length) throw conflict('NOT_ADMISSIBLE', 'Si ammette solo chi ha dichiarato altri legami senza conflitti nel registro: un conflitto del registro non si supera, la persona va esclusa');
    if (!assessor) throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'I legami dichiarati li valuta il CAIO non in conflitto con la verifica (altrimenti il vertice): mai chi dichiara, chi è in squadra o chi è verificato', { rule: 'SoD-AUD-1' });
    if (rationale.length < 30) throw validationError('Motiva l’ammissione (almeno 30 caratteri)', { field: 'rationale' });
    if (!safeguards || safeguards.length < 10) throw validationError('Indica le salvaguardie (almeno 10 caratteri): per esempio un secondo esame dei criteri toccati dal legame', { field: 'safeguards' });
  } else {
    if (state !== 'to_assess' && state !== 'not_independent' && !live.length) throw conflict('NOT_ADMISSIBLE', 'Si esclude chi ha legami da valutare o un conflitto nel registro');
    if (!assessor && !lead) throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'Escludono dalla squadra chi conduce la verifica o chi valuta i legami', { rule: 'SoD-AUD-1' });
    if (rationale.length < 10) throw validationError('Motiva l’esclusione (almeno 10 caratteri)', { field: 'rationale' });
  }
  const decision = b.decision === 'admit' ? 'admitted' : 'excluded';
  await ctx.db.insert(auditIndependenceAssessments).values({
    tenantId: ctx.tenantId,
    engagementId: e.id,
    declarationId: d?.id ?? null,
    userId,
    decision,
    rationale,
    safeguards: decision === 'admitted' ? safeguards : null,
    assessedBy: me.userId,
    assessedByRole: me.role,
    assessedAt: now(),
  });
  const who = nameOf(w, userId);
  // segnalazione del frontend: il testo dice ciò che accade davvero a chi conduce (passaggio o sospensione, mai «si annulla»)
  let leadFate = '';
  if (decision === 'excluded' && userId === e.leadAuditorId) {
    const wx = await loadWorld(ctx.db, ctx.tenantId);
    const next = successorLead(wx, wx.engagements.find((x) => x.id === e.id)!, userId);
    leadFate = next ? `: conduceva la verifica, che passa a ${next.name}` : ': conduceva la verifica, che resta sospesa finché non c’è un altro auditor indipendente';
  }
  await engagementEvent(
    ctx,
    e,
    'audit.independence_assessed',
    decision === 'admitted'
      ? `Legami dichiarati da ${who} valutati da ${nameOf(w, me.userId)}: ammesso con salvaguardie (${safeguards})`
      : `${who} escluso dalla verifica da ${nameOf(w, me.userId)}${leadFate}`,
    { rationale, after: { userId, decision, safeguards: decision === 'admitted' ? safeguards : null, assessedByRole: me.role } },
  );
  for (const t of w.openTasks.filter((x) => (d && x.resolvesCondition === `audit_independence:${d.id}`) || x.resolvesCondition === `audit_independence_conflict:${e.id}:${userId}`)) await closeTask(ctx, t.id, decision);
  if (decision === 'excluded' && userId === e.leadAuditorId) {
    // T-189: la verifica passa a un altro auditor indipendente; T-193: se non c'è nessuno si SOSPENDE (mai annullata d'ufficio)
    const w2 = await loadWorld(ctx.db, ctx.tenantId);
    const cur = w2.engagements.find((x) => x.id === e.id)!;
    const to = successorLead(w2, cur, userId);
    if (to) return handOverLead(ctx, cur, to.id, `${who}, che conduceva, è stato escluso per un legame o un conflitto`);
    return suspendEngagement(ctx, cur, `${who}, che conduceva, è stato escluso per un legame o un conflitto e non c’è un altro auditor indipendente a cui affidare la verifica`);
  }
  return e;
}

/**
 * T-189: a chi passa la verifica quando chi conduce esce (escluso o disattivato): prima un membro della squadra già
 * dichiarato indipendente (o ammesso), poi un altro auditor attivo senza coinvolgimenti con l'impiego, che non ne
 * risponde e non è mai stato escluso da questa verifica. Mai chi esce.
 */
export function successorLead(w: World, e: EngagementRow, outId: string) {
  const owner = sysOwner(w, e.systemId);
  const ok = (u: { id: string; role: string; active: boolean }) => {
    if (u.id === outId || u.role !== 'auditor' || !u.active || u.id === owner) return false;
    if (involvementsOf(w, u.id, e.systemId).length) return false;
    const st = independenceStateOf(w, e, u.id);
    if (st === 'excluded' || st === 'not_independent') return false;
    // chi era in squadra e ne è uscito (es. disattivato) non rientra; chi c'è ancora va bene
    return !everMember(w, e, u.id) || teamIds(w, e).includes(u.id);
  };
  const team = teamIds(w, e)
    .map((id) => w.userById.get(id)!)
    .filter((u) => u && ok(u) && ['independent', 'admitted'].includes(independenceStateOf(w, e, u.id)));
  if (team.length) return team[0];
  return auditorsOf(w).find((u) => ok(u)) ?? null;
}

/**
 * T-189: passaggio della verifica a un nuovo verificatore che la conduce. Se non ha ancora dichiarato la propria
 * indipendenza e il rapporto non è emesso, si torna al passo «Indipendenza»; altrimenti il passo corrente gli passa.
 * Va nella storia; ne sono informati il nuovo verificatore, il CAIO e il vertice.
 */
export async function handOverLead(ctx: AuCtx, e: EngagementRow, toId: string, why: string, pre?: World): Promise<EngagementRow> {
  // `pre`: mondo appena caricato da chi chiama, senza scritture nel mezzo (giro 29: niente doppio caricamento nei ricalcoli)
  const w = pre ?? (await loadWorld(ctx.db, ctx.tenantId));
  const to = w.userById.get(toId)!;
  const from = e.leadAuditorId;
  if (!everMember(w, e, toId)) {
    await ctx.db.insert(auditEngagementMembers).values({ tenantId: ctx.tenantId, engagementId: e.id, userId: toId, role: 'lead', addedBy: ctx.actor?.userId ?? null, addedAt: now() });
  }
  let cur = await setEngagement(ctx, e, { leadAuditorId: toId });
  const declared = ['independent', 'admitted'].includes(independenceStateOf(w, e, toId));
  const t = openTask(w, e.stepTaskId);
  let back = false;
  if (!declared && !e.reportIssuedAt && e.status !== 'independence') {
    await closeTask(ctx, e.stepTaskId, 'returned_to_independence', 'cancelled');
    cur = await startStep(ctx, cur, 'independence');
    back = true;
  } else if (t && t.assigneeId !== toId) {
    await reassignTask(ctx, t, toId, w);
  }
  // le altre attività della verifica che spettavano a chi conduceva (valutazioni di non pertinenza)
  for (const o of w.openTasks.filter((x) => x.assigneeId === from && x.id !== e.stepTaskId && x.category === 'audit_pertinence_review')) {
    const f = w.findings.find((x) => x.id === o.subjectId);
    if (!f?.pertinence || f.engagementId !== e.id || partiesInWorld(w, [f.pertinence.proposedBy]).has(toId)) continue;
    await setFinding(ctx, f, { pertinence: { ...f.pertinence, reviewerId: toId } });
    await reassignTask(ctx, o, toId, w);
  }
  await engagementEvent(ctx, e, 'audit.lead_handed_over', `La verifica passa a ${to.name}: ${why}${back ? '. Prima di continuare dichiara la propria indipendenza (si torna al passo «Indipendenza»)' : ''}`, {
    after: { from, to: toId, backToIndependence: back },
  });
  const heads = activeUsers(w).filter((u) => ['caio', 'board'].includes(u.role)).map((u) => u.id);
  await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [toId], event: 'audit.lead_handed_over', title: `Conduci ora la verifica su ${sysName(w, e.systemId)}${back ? ': dichiara prima la tua indipendenza' : ''}`, link: null });
  if (heads.length) await enqueueNotification(ctx.db, ctx.tenantId, { userIds: heads, event: 'audit.lead_handed_over', title: `La verifica su ${sysName(w, e.systemId)} passa a ${to.name}: ${why}`, link: null });
  return cur;
}

/**
 * Verifica annullata prima del rapporto: non conta, le attività si chiudono, la riga del piano torna libera.
 * T-193: solo dentro `decideCancellation` (decisione esplicita di una persona ammessa); il trigger rifiuta un
 * annullamento senza chi decide e senza motivazione.
 */
async function cancelEngagement(ctx: AuCtx, e: EngagementRow, reason: string): Promise<EngagementRow> {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  if (e.reportIssuedAt) throw conflict('REPORT_ISSUED', 'Il rapporto è emesso: la verifica non si annulla');
  for (const t of w.openTasks.filter((x) => x.subjectType === 'audit_engagement' && x.subjectId === e.id)) await closeTask(ctx, t.id, 'engagement_cancelled', 'cancelled');
  for (const r of requestsOf(w, e).filter((x) => x.status === 'open')) {
    await ctx.db.update(auditEvidenceRequests).set({ status: 'cancelled' }).where(and(eq(auditEvidenceRequests.tenantId, ctx.tenantId), eq(auditEvidenceRequests.id, r.id)));
    await closeTask(ctx, r.taskId, 'engagement_cancelled', 'cancelled');
  }
  // prima lo stato (il trigger della riga del piano scollega solo una verifica annullata)
  const u = await setEngagement(ctx, e, { status: 'cancelled', stepTaskId: null, closedAt: now(), planItemId: null, cancelledBy: ctx.actor.userId, cancellationReason: reason });
  if (e.planItemId) await ctx.db.update(auditPlanItems).set({ engagementId: null }).where(and(eq(auditPlanItems.tenantId, ctx.tenantId), eq(auditPlanItems.id, e.planItemId)));
  // T-189: la verifica anticipata chiesta dalla Sorveglianza torna «da fare» (a un auditor indipendente, se c'è)
  const early = e.originRef ? w.actionById.get(e.originRef) : undefined;
  let earlyNote = '';
  if (early && early.status === 'open') {
    const lead = e.leadAuditorId;
    const keep = early.ownerId && early.ownerId !== lead && w.userById.get(early.ownerId)?.active && !involvementsOf(w, early.ownerId, e.systemId).length;
    const to = keep ? null : auditorsOf(w).find((x) => x.id !== lead && x.id !== sysOwner(w, e.systemId) && !involvementsOf(w, x.id, e.systemId).length);
    if (to && to.id !== early.ownerId) {
      const [a2] = await ctx.db.update(actions).set({ ownerId: to.id, updatedAt: now(), rowVersion: early.rowVersion + 1 }).where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, early.id))).returning();
      await syncActionTasks(ctx, a2);
    }
    earlyNote = `; la verifica anticipata ${early.code} torna da fare${to ? ` (la avvia ${to.name})` : keep ? '' : ' (nessun auditor indipendente attivo: serve una persona)'}`;
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'action.early_verification_reopened', entityType: 'action', entityId: early.id, systemId: early.systemId, summary: `${early.code}: la verifica ${e.code} è annullata, la verifica anticipata torna da fare${to ? `; la avvia ${to.name}` : ''}`, rationale: reason });
  }
  await engagementEvent(ctx, e, 'audit.engagement_cancelled', `Verifica annullata da ${nameOf(w, ctx.actor.userId)}: non conta per la copertura; si può avviarne un’altra con un altro verificatore${earlyNote}`, {
    rationale: reason,
    after: { cancelledBy: ctx.actor.userId, cancelledByRole: ctx.actor.role, from: e.status },
  });
  // T-189: l'annullamento si segnala al CAIO e al vertice
  const heads = activeUsers(w).filter((x) => ['caio', 'board'].includes(x.role)).map((x) => x.id);
  if (heads.length) await enqueueNotification(ctx.db, ctx.tenantId, { userIds: heads, event: 'audit.engagement_cancelled', title: `Verifica su ${sysName(w, e.systemId)} annullata da ${nameOf(w, ctx.actor.userId)}: ${reason}`.slice(0, 300), link: null });
  return u;
}

/**
 * T-193 (audit-0.5.0): annullamento come decisione esplicita, motivata e registrata di una persona ammessa (CAIO non in
 * conflitto, altrimenti il vertice; mai il responsabile dell'impiego né un'altra parte verificata), prima del rapporto.
 */
export async function decideCancellation(ctx: AuCtx, e: EngagementRow, rationale: string): Promise<EngagementRow> {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  if (['closed', 'cancelled'].includes(e.status)) throw conflict('ENGAGEMENT_CLOSED', 'La verifica è già chiusa o annullata');
  if (e.reportIssuedAt) throw conflict('REPORT_ISSUED', 'Il rapporto è emesso: la verifica non si annulla');
  // SoD-AUD-8 dal punto unico: CAIO non in conflitto, altrimenti il vertice
  assertDecide(w, ctx.actor, 'engagement.cancel', { engagement: e });
  const r = rationale.trim();
  if (r.length < 20) throw validationError('Motiva l’annullamento (almeno 20 caratteri): resta nella storia', { field: 'rationale' });
  // l'attività di governo «verifica sospesa» si chiude con la decisione
  for (const t of w.openTasks.filter((x) => x.resolvesCondition === `audit_suspended:${e.id}`)) await closeTask(ctx, t.id, 'engagement_cancelled', 'cancelled');
  return cancelEngagement(ctx, e, r);
}

/**
 * T-193 (audit-0.5.0): la verifica è SOSPESA quando chi conduce esce (disattivato o escluso) e non c'è un altro auditor
 * indipendente. Nulla si perde: squadra, criteri, prove, rilievi restano; il passo si chiude senza esito (nessuna
 * scadenza corre contro la squadra) e riprende dallo stesso passo quando chi conduceva torna attivo o quando c'è un
 * altro auditor indipendente. Si segnala al CAIO e al vertice; chi può annullare riceve l'attività di decidere.
 */
export async function suspendEngagement(ctx: AuCtx, e: EngagementRow, reason: string, pre?: World): Promise<EngagementRow> {
  if (e.status === 'suspended' || ['closed', 'cancelled'].includes(e.status)) return e;
  const w = pre ?? (await loadWorld(ctx.db, ctx.tenantId));
  await closeTask(ctx, e.stepTaskId, 'engagement_suspended', 'cancelled');
  const from = e.status;
  const u = await setEngagement(ctx, e, { status: 'suspended', suspendedFrom: from, suspendedAt: now(), suspensionReason: reason.slice(0, 1000), stepTaskId: null });
  const cancellers = engagementCancellersOf(w, u);
  const auditors = auditorsOf(w).filter((x) => x.id !== e.leadAuditorId);
  const need = auditors.length
    ? 'serve un auditor indipendente da questo impiego (nessuno degli auditor attivi lo è oggi)'
    : 'serve un auditor attivo e indipendente: riattiva chi conduceva o nomina un nuovo auditor';
  if (cancellers.length && !w.openTasks.some((t) => t.resolvesCondition === `audit_suspended:${e.id}`)) {
    await makeTask(ctx, {
      category: 'audit_engagement_suspended',
      title: `Verifica sospesa: manca chi conduce`,
      summaryTitle: 'Una verifica sospesa: manca chi conduce',
      kind: 'decision',
      assigneeId: cancellers[0].id,
      dueDate: businessDaysFrom(auToday(), 20),
      systemId: e.systemId,
      systemName: sysName(w, e.systemId),
      subjectType: 'audit_engagement',
      subjectId: e.id,
      resolves: `audit_suspended:${e.id}`,
      allowedActions: [],
      consequence: 'La verifica resta sospesa: non conta per la copertura finché non riprende. Nulla si perde.',
      note: `${reason}. Riprende da sola quando chi conduceva torna attivo o quando c’è un altro auditor indipendente: ${need}. Se non deve più farsi, annullala con una decisione motivata.`,
      facts: [
        { label: 'Sospesa al passo', value: stepLabelOf(from) ?? from },
        { label: 'Che cosa serve', value: need },
      ],
    });
  }
  await engagementEvent(ctx, e, 'audit.engagement_suspended', `Verifica sospesa al passo «${stepLabelOf(from) ?? from}»: manca chi conduce. Nulla si perde; riprende quando c’è un auditor indipendente`, {
    rationale: reason,
    after: { suspendedFrom: from, cancellers: cancellers.map((x) => x.id) },
  });
  const heads = activeUsers(w).filter((x) => ['caio', 'board'].includes(x.role)).map((x) => x.id);
  if (heads.length) await enqueueNotification(ctx.db, ctx.tenantId, { userIds: heads, event: 'audit.engagement_suspended', title: `Verifica su ${sysName(w, e.systemId)} sospesa: manca chi conduce (${need})`.slice(0, 300), link: null });
  return u;
}

/** T-193: la verifica sospesa riprende dal passo in cui era, con chi conduce (lo stesso, tornato attivo, o il successore). */
export async function resumeEngagement(ctx: AuCtx, e: EngagementRow, leadId: string, why: string, pre?: World): Promise<EngagementRow> {
  if (e.status !== 'suspended') return e;
  const w = pre ?? (await loadWorld(ctx.db, ctx.tenantId));
  const from = e.suspendedFrom ?? 'independence';
  let cur = await setEngagement(ctx, e, { status: from, suspendedAt: null, suspendedFrom: null, suspensionReason: null });
  if (leadId !== e.leadAuditorId) {
    if (!everMember(w, e, leadId)) {
      await ctx.db.insert(auditEngagementMembers).values({ tenantId: ctx.tenantId, engagementId: e.id, userId: leadId, role: 'lead', addedBy: ctx.actor?.userId ?? null, addedAt: now() });
    }
    cur = await setEngagement(ctx, cur, { leadAuditorId: leadId });
  }
  // un nuovo verificatore che non ha dichiarato, prima del rapporto, riparte dall'indipendenza
  const declared = ['independent', 'admitted'].includes(independenceStateOf(w, e, leadId));
  const step = !declared && !e.reportIssuedAt ? 'independence' : from;
  cur = await startStep(ctx, cur, step);
  for (const t of w.openTasks.filter((x) => x.resolvesCondition === `audit_suspended:${e.id}`)) await closeTask(ctx, t.id, 'engagement_resumed', 'cancelled');
  const lead = nameOf(w, leadId);
  await engagementEvent(ctx, e, 'audit.engagement_resumed', `La verifica riprende al passo «${stepLabelOf(step) ?? step}» con ${lead}: ${why}`, { after: { lead: leadId, step, previousLead: e.leadAuditorId } });
  const heads = activeUsers(w).filter((x) => ['caio', 'board'].includes(x.role)).map((x) => x.id);
  await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [leadId], event: 'audit.engagement_resumed', title: `La verifica su ${sysName(w, e.systemId)} riprende: la conduci tu`, link: null });
  if (heads.length) await enqueueNotification(ctx.db, ctx.tenantId, { userIds: heads, event: 'audit.engagement_resumed', title: `La verifica su ${sysName(w, e.systemId)} riprende con ${lead}`, link: null });
  return cur;
}

/**
 * T-192 (audit-0.5.0): la persona interessata contesta un coinvolgimento che il server le attribuisce, con
 * un'osservazione registrata (una per coinvolgimento, sola aggiunta). Non cancella il conflitto: lo vedono chi conduce,
 * chi valuta e chi conferma le revoche; per correggere un coinvolgimento del registro si chiede la revoca (a due persone).
 */
export async function contestInvolvement(ctx: AuCtx, b: { systemId: string; conflictKey: string; note: string }) {
  const me = ctx.actor;
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const s = w.sysById.get(b.systemId);
  if (!s) throw validationError('Impiego non valido', { field: 'systemId' });
  const c = involvementsOf(w, me.userId, s.id).find((x) => x.key === b.conflictKey);
  if (!c) throw validationError('Non risulta questo coinvolgimento a tuo carico su questo impiego', { field: 'conflictKey' });
  if (c.source === 'role') throw conflict('NOT_CONTESTABLE', 'Il ruolo di CAIO è una regola strutturale: non si contesta');
  if (c.contest) throw conflict('ALREADY_CONTESTED', 'Hai già registrato un’osservazione su questo coinvolgimento: non si riscrive');
  const note = b.note.trim();
  if (note.length < 5) throw validationError('Scrivi l’osservazione (almeno 5 caratteri)', { field: 'note' });
  const [x] = await ctx.db.insert(auditInvolvementContests).values({ tenantId: ctx.tenantId, systemId: s.id, userId: me.userId, conflictKey: c.key, conflictLabel: c.label, note, createdAt: now() }).returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'audit.involvement_contested',
    entityType: 'audit_involvement_contest',
    entityId: x.id,
    systemId: s.id,
    summary: `${nameOf(w, me.userId)} contesta un coinvolgimento su ${s.name}: ${c.label} (${c.act})`.slice(0, 1000),
    rationale: note,
    before: null,
    after: { key: c.key, source: c.source, ref: c.ref },
  });
  // lo sanno chi governa (CAIO non parte verificata, altrimenti il vertice) e chi conduce le verifiche aperte sull'impiego
  const governors = involvementConfirmersOf(w, { systemId: s.id, userId: me.userId }, null).map((u) => u.id);
  const leads = w.engagements.filter((e) => e.systemId === s.id && !['closed', 'cancelled'].includes(e.status)).map((e) => e.leadAuditorId);
  const to = [...new Set([...governors, ...leads])].filter((id) => id !== me.userId && w.userById.get(id)?.active);
  if (to.length) await enqueueNotification(ctx.db, ctx.tenantId, { userIds: to, event: 'audit.involvement_contested', title: `${nameOf(w, me.userId)} contesta un coinvolgimento su ${s.name}: ${c.label}`.slice(0, 300), link: null });
  return { contest: { id: x.id, key: c.key, note: x.note, at: x.createdAt.toISOString() }, conflict: { ...c, contest: { note: x.note, at: x.createdAt.toISOString() } } };
}

/* ---------------------------------------------------------------- coinvolgimenti registrati (T-183, T-189) */

/**
 * Seguito alla verifica di un coinvolgimento che diventa effettivo (auto-dichiarato o confermato): ogni verifica aperta
 * sull'impiego, prima del rapporto, in cui la persona è in squadra riflette il conflitto — si torna al passo
 * «Indipendenza» (se era oltre), chi valuta riceve l'attività di escludere la persona, chi conduce ne è informato.
 */
async function involvementTakesEffect(ctx: AuCtx, systemId: string, userId: string, why: string): Promise<string[]> {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const hit = w.engagements.filter((e) => e.systemId === systemId && !['closed', 'cancelled'].includes(e.status) && !e.reportIssuedAt && isTeam(w, e, userId));
  const who = nameOf(w, userId);
  for (const e0 of hit) {
    await lockEngagementRow(ctx.db, ctx.tenantId, e0.id);
    let e = e0;
    if (e.status === 'suspended') {
      // T-193: resta sospesa, ma riprenderà dal passo «Indipendenza»
      if (e.suspendedFrom !== 'independence') e = await setEngagement(ctx, e, { suspendedFrom: 'independence' });
    } else if (e.status !== 'independence') {
      await closeTask(ctx, e.stepTaskId, 'returned_to_independence', 'cancelled');
      e = await startStep(ctx, e, 'independence');
    }
    const assessors = independenceAssessorsOf(w, e, userId);
    const key = `audit_independence_conflict:${e.id}:${userId}`;
    if (assessors.length && !w.openTasks.some((t) => t.resolvesCondition === key)) {
      await makeTask(ctx, {
        category: 'audit_independence_assessment',
        title: `Escludere ${who} dalla verifica: risulta un coinvolgimento con l’impiego`,
        summaryTitle: 'Un conflitto da risolvere in una verifica',
        assigneeId: assessors[0].id,
        dueDate: businessDaysFrom(auToday(), 5),
        systemId: e.systemId,
        systemName: sysName(w, e.systemId),
        subjectType: 'audit_engagement',
        subjectId: e.id,
        resolves: key,
        allowedActions: [],
        consequence: 'Finché la persona resta in squadra la verifica non prosegue e non conta per la copertura.',
        note: `${why}. Un conflitto del registro non si supera: la persona va esclusa (lo può fare anche chi conduce).`,
      });
    }
    await engagementEvent(ctx, e, 'audit.independence_conflict_registered', `${who} risulta coinvolto con l’impiego: ${why}${e0.status !== 'independence' ? '. La verifica torna al passo «Indipendenza»' : ''}`, { after: { userId, backToIndependence: e0.status !== 'independence' } });
    const notify = [e.leadAuditorId, ...assessors.map((u) => u.id)].filter((id, i, a) => id !== userId && a.indexOf(id) === i);
    if (notify.length) await enqueueNotification(ctx.db, ctx.tenantId, { userIds: notify, event: 'audit.independence_conflict_registered', title: `Verifica indipendente: ${who} risulta coinvolto con l’impiego e va escluso dalla squadra`, link: null });
  }
  return hit.map((e) => e.code);
}


export type InvolvementInput = { systemId: string; userId: string; kind: string; label: string; occurredOn: string };
const sodAud5 = (message: string, extra: Record<string, unknown> = {}) => new AppError(403, 'SEGREGATION_OF_DUTIES', message, { rule: 'SoD-AUD-5', ...extra });
const personList = (us: { id: string; name: string; role: string }[]) => us.map((u) => ({ id: u.id, name: u.name, role: u.role }));

/** Attività di conferma (proposta o revoca) alla prima persona ammessa; senza nessuno, una voce di registro. */
async function involvementConfirmationTask(ctx: AuCtx, w: World, x: InvolvementRow, target: 'record' | 'revocation', proposerId: string) {
  const confirmers = involvementConfirmersOf(w, x, proposerId);
  const who = nameOf(w, x.userId);
  const sys = sysName(w, x.systemId);
  if (!confirmers.length) return confirmers;
  await makeTask(ctx, {
    category: 'audit_involvement_confirmation',
    title: target === 'record' ? `Confermare o respingere il coinvolgimento proposto di ${who} su ${sys}` : `Confermare o respingere la revoca del coinvolgimento di ${who} su ${sys}`,
    summaryTitle: target === 'record' ? 'Un coinvolgimento proposto da confermare' : 'Una revoca di coinvolgimento da confermare',
    assigneeId: confirmers[0].id,
    dueDate: businessDaysFrom(auToday(), 5),
    systemId: x.systemId,
    systemName: sys,
    subjectType: 'audit_involvement',
    subjectId: x.id,
    resolves: `audit_involvement:${x.id}`,
    allowedActions: [],
    consequence:
      target === 'record'
        ? 'Finché non decidi il coinvolgimento non conta: la persona resta ammessa a verificare l’impiego.'
        : 'Finché non decidi il coinvolgimento resta valido: la persona non può verificare l’impiego.',
    note: `${target === 'record' ? 'Proposto' : 'Revoca chiesta'} da ${nameOf(w, proposerId)}: ${INVOLVEMENT_KIND_LABEL[x.kind] ?? x.kind} («${x.label}»). Decide una seconda persona: mai chi propone, chi risponde dell’impiego o chi ne è interessato.`,
    facts: [
      { label: 'Persona', value: who ?? '—' },
      { label: 'Impiego', value: sys ?? '—' },
      { label: 'Coinvolgimento', value: `${INVOLVEMENT_KIND_LABEL[x.kind] ?? x.kind}, il ${fmtDay(x.occurredOn)}` },
    ],
  });
  return confirmers;
}

async function involvementEvent(ctx: AuCtx, x: Pick<InvolvementRow, 'id' | 'systemId'>, action: string, summary: string, rationale: string | null, after: Record<string, unknown> | null = null, before: Record<string, unknown> | null = null) {
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action, entityType: 'audit_involvement', entityId: x.id, systemId: x.systemId, summary: summary.slice(0, 1000), rationale, before, after });
}

async function assertPendingLimits(ctx: AuCtx, proposerId: string, userId: string) {
  const [{ mine, theirs }] = (
    await ctx.db.execute(sql`
      select count(*) filter (where (status = 'proposed' and recorded_by = ${proposerId}) or (status = 'confirmed' and revoked_at is null and revocation_requested_by = ${proposerId}))::int as mine,
             count(*) filter (where user_id = ${userId} and (status = 'proposed' or (status = 'confirmed' and revoked_at is null and revocation_requested_by is not null)))::int as theirs
      from audit_involvements where tenant_id = ${ctx.tenantId}`)
  ).rows as { mine: number; theirs: number }[];
  if (mine >= INVOLVEMENT_PENDING_LIMIT) throw new AppError(409, 'INVOLVEMENT_PENDING_LIMIT', `Hai già ${INVOLVEMENT_PENDING_LIMIT} proposte o revoche in attesa di conferma: aspetta che una seconda persona decida`, { limit: INVOLVEMENT_PENDING_LIMIT });
  if (theirs >= INVOLVEMENT_PENDING_LIMIT) throw new AppError(409, 'INVOLVEMENT_PENDING_LIMIT', `Su questa persona ci sono già ${INVOLVEMENT_PENDING_LIMIT} proposte o revoche in attesa di conferma`, { limit: INVOLVEMENT_PENDING_LIMIT });
}

/**
 * Registra un coinvolgimento che il server non ricava dai dati (T-183, T-189):
 * - dichiarato dalla persona su se stessa → conta subito (`confirmed`, `selfDeclared`);
 * - registrato da un'altra persona (CAIO o Compliance) → nasce `proposed` e NON conta finché non lo conferma una
 *   seconda persona ammessa (CAIO non in conflitto, altrimenti il vertice). Non propone chi risponde dell'impiego o vi è
 *   parte verificata; la persona interessata è informata e può aggiungere la sua osservazione.
 * Non si cancella mai: si respinge o si revoca (a due persone). Tetto alle proposte pendenti per persona.
 */
export async function recordInvolvement(ctx: AuCtx, b: InvolvementInput) {
  const me = ctx.actor;
  const self = b.userId === me.userId;
  if (!self && !INVOLVEMENT_PROPOSERS.includes(me.role)) throw forbidden('Propongono i coinvolgimenti altrui il CAIO o Compliance; ognuno può dichiarare i propri');
  // quote e conteggi serializzati per tenant (due proposte parallele non superano il tetto)
  await tenantLock(ctx.db, `audit-involvement:${ctx.tenantId}`);
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const s = w.sysById.get(b.systemId);
  if (!s) throw validationError('Impiego non valido', { field: 'systemId' });
  const u = w.userById.get(b.userId);
  if (!u) throw validationError('Persona non valida', { field: 'userId' });
  if (b.occurredOn > auToday()) throw validationError('La data non può essere futura', { field: 'occurredOn' });
  if (!self) {
    assertDecide(w, me, 'involvement.propose', { systemId: s.id });
    await assertPendingLimits(ctx, me.userId, u.id);
  } else {
    // residuo T-192: tetto alle autodichiarazioni attive (non revocate) di una persona; oltre, si chiede al CAIO
    const active = w.involvements.filter((x) => x.userId === me.userId && x.selfDeclared && x.status === 'confirmed' && !x.revokedAt).length;
    if (active >= SELF_DECLARATION_LIMIT) {
      throw new AppError(409, 'SELF_DECLARATION_LIMIT', `Hai già ${SELF_DECLARATION_LIMIT} coinvolgimenti dichiarati da te ancora validi: per registrarne altri chiedi al CAIO o a Compliance di proporli (li conferma una seconda persona)`, { limit: SELF_DECLARATION_LIMIT });
    }
  }
  const [x] = await ctx.db
    .insert(auditInvolvements)
    .values({ tenantId: ctx.tenantId, systemId: s.id, userId: u.id, kind: b.kind, label: b.label.trim(), occurredOn: b.occurredOn, recordedBy: me.userId, recordedAt: now(), status: self ? 'confirmed' : 'proposed', selfDeclared: self })
    .returning();
  const what = `${u.name} su ${s.name} (${INVOLVEMENT_KIND_LABEL[b.kind] ?? b.kind}) il ${fmtDay(b.occurredOn)}`;
  const lookback = (await import('./rules.js')).lookbackStart();
  if (self) {
    await involvementEvent(ctx, x, 'audit.involvement_recorded', `Coinvolgimento dichiarato da sé: ${what}`, x.label, { systemId: s.id, userId: u.id, kind: b.kind, occurredOn: b.occurredOn, status: 'confirmed', selfDeclared: true });
    const effective = b.occurredOn >= lookback;
    const affected = effective ? await involvementTakesEffect(ctx, s.id, u.id, `coinvolgimento dichiarato da sé (${INVOLVEMENT_KIND_LABEL[b.kind] ?? b.kind})`) : [];
    return { involvement: x, status: 'confirmed' as const, affectedEngagements: affected, effective, confirmers: [] as ReturnType<typeof personList> };
  }
  const confirmers = await involvementConfirmationTask(ctx, w, x, 'record', me.userId);
  await involvementEvent(
    ctx,
    x,
    'audit.involvement_proposed',
    `Coinvolgimento proposto da ${nameOf(w, me.userId)}: ${what}. Non conta finché non lo conferma ${confirmers.length ? confirmers[0].name : 'una persona ammessa (nessuna oggi: né un CAIO senza conflitti né un membro del vertice)'}`,
    x.label,
    { systemId: s.id, userId: u.id, kind: b.kind, occurredOn: b.occurredOn, status: 'proposed', confirmers: confirmers.map((c) => c.id) },
  );
  await enqueueNotification(ctx.db, ctx.tenantId, {
    userIds: [u.id],
    event: 'audit.involvement_proposed',
    title: `È stato proposto un coinvolgimento a tuo carico su ${s.name}: non conta finché una seconda persona non lo conferma; puoi aggiungere la tua osservazione`,
    link: null,
  });
  return { involvement: x, status: 'proposed' as const, affectedEngagements: [] as string[], effective: false, confirmers: personList(confirmers) };
}

async function lockInvolvement(ctx: AuCtx, id: string): Promise<InvolvementRow> {
  const [x] = await ctx.db.select().from(auditInvolvements).where(and(eq(auditInvolvements.tenantId, ctx.tenantId), eq(auditInvolvements.id, id))).for('update');
  if (!x) throw new AppError(404, 'NOT_FOUND', 'Coinvolgimento non trovato');
  return x;
}

/**
 * Revoca (T-189): a due persone. Chi la chiede (CAIO o Compliance, mai chi è interessato né chi risponde dell'impiego o
 * vi è parte verificata) apre una richiesta; la revoca vale quando la conferma una seconda persona ammessa. Mai
 * cancellazione. Una proposta non ancora confermata non si revoca: si respinge.
 */
export async function revokeInvolvement(ctx: AuCtx, id: string, rationale: string) {
  const me = ctx.actor;
  if (!INVOLVEMENT_PROPOSERS.includes(me.role)) throw forbidden('Chiedono la revoca dei coinvolgimenti il CAIO o Compliance');
  await tenantLock(ctx.db, `audit-involvement:${ctx.tenantId}`);
  const x = await lockInvolvement(ctx, id);
  const selfWhy = await partyReasonOf(ctx.db, ctx.tenantId, partiesOf([x.userId, 'è la persona del coinvolgimento']), me.userId);
  if (selfWhy) throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'Non puoi revocare un coinvolgimento che riguarda te (o chi è legato a te per origine): lo fa un’altra persona', { rule: 'SoD-AUD-1', partyReason: selfWhy });
  if (x.revokedAt) throw conflict('ALREADY_REVOKED', 'Questo coinvolgimento è già revocato');
  if (x.status === 'proposed') throw conflict('INVOLVEMENT_NOT_CONFIRMED', 'Questo coinvolgimento è solo proposto e non conta: si conferma o si respinge');
  if (x.status === 'rejected') throw conflict('INVOLVEMENT_REJECTED', 'Questo coinvolgimento è stato respinto e non conta');
  if (x.revocationRequestedBy) throw conflict('REVOCATION_PENDING', 'La revoca di questo coinvolgimento è già chiesta: aspetta la conferma di una seconda persona');
  const w = await loadWorld(ctx.db, ctx.tenantId);
  assertDecide(w, me, 'involvement.revoke', { involvement: x });
  await assertPendingLimits(ctx, me.userId, x.userId);
  const why = rationale.trim();
  const [u] = await ctx.db
    .update(auditInvolvements)
    .set({ revocationRequestedBy: me.userId, revocationRequestedAt: now(), revocationRequestReason: why })
    .where(and(eq(auditInvolvements.tenantId, ctx.tenantId), eq(auditInvolvements.id, x.id)))
    .returning();
  const confirmers = await involvementConfirmationTask(ctx, w, u, 'revocation', me.userId);
  await involvementEvent(
    ctx,
    x,
    'audit.involvement_revocation_requested',
    `Revoca chiesta da ${nameOf(w, me.userId)}: ${nameOf(w, x.userId)} su ${sysName(w, x.systemId)} (${INVOLVEMENT_KIND_LABEL[x.kind] ?? x.kind}). Vale quando la conferma ${confirmers.length ? confirmers[0].name : 'una persona ammessa (nessuna oggi)'}`,
    why,
    { revocationRequested: true, confirmers: confirmers.map((c) => c.id) },
  );
  return { involvement: u, confirmers: personList(confirmers) };
}

/**
 * Conferma o rifiuto (T-189) di ciò che aspetta una decisione sul coinvolgimento: la proposta (diventa `confirmed` e
 * conta, oppure `rejected` e resta nella storia) o la richiesta di revoca (revoca, oppure la richiesta si chiude).
 * Decide solo una seconda persona ammessa: CAIO non in conflitto, altrimenti il vertice; mai chi ha proposto, la
 * persona interessata, chi risponde dell'impiego o vi è parte verificata.
 */
export async function decideInvolvement(ctx: AuCtx, id: string, decision: 'confirm' | 'reject', rationale: string) {
  const me = ctx.actor;
  await tenantLock(ctx.db, `audit-involvement:${ctx.tenantId}`);
  const x = await lockInvolvement(ctx, id);
  const target = involvementPending(x);
  if (!target) throw conflict('NOTHING_TO_DECIDE', 'Su questo coinvolgimento non c’è nulla da confermare');
  const proposer = target === 'record' ? x.recordedBy : x.revocationRequestedBy;
  const w = await loadWorld(ctx.db, ctx.tenantId);
  // SoD-AUD-5 dal punto unico: seconda persona ammessa, mai chi propone né l'interessato né la parte verificata
  assertDecide(w, me, 'involvement.decide', { involvement: x, proposerId: proposer });
  const why = rationale.trim();
  if (why.length < 10) throw validationError('Motiva la decisione (almeno 10 caratteri)', { field: 'rationale' });
  const t = now();
  const who = nameOf(w, x.userId);
  const sys = sysName(w, x.systemId);
  let u: InvolvementRow;
  let affected: string[] = [];
  if (target === 'record') {
    [u] = await ctx.db
      .update(auditInvolvements)
      .set({ status: decision === 'confirm' ? 'confirmed' : 'rejected', decidedBy: me.userId, decidedAt: t, decisionReason: why })
      .where(and(eq(auditInvolvements.tenantId, ctx.tenantId), eq(auditInvolvements.id, x.id)))
      .returning();
    if (decision === 'confirm' && x.occurredOn >= (await import('./rules.js')).lookbackStart()) {
      affected = await involvementTakesEffect(ctx, x.systemId, x.userId, `coinvolgimento confermato da ${nameOf(w, me.userId)} (${INVOLVEMENT_KIND_LABEL[x.kind] ?? x.kind})`);
    }
    await involvementEvent(
      ctx,
      x,
      decision === 'confirm' ? 'audit.involvement_confirmed' : 'audit.involvement_rejected',
      decision === 'confirm'
        ? `Coinvolgimento confermato da ${nameOf(w, me.userId)}: ${who} su ${sys} (${INVOLVEMENT_KIND_LABEL[x.kind] ?? x.kind}); ora conta per l’indipendenza${affected.length ? ` (verifiche toccate: ${affected.join(', ')})` : ''}`
        : `Coinvolgimento proposto respinto da ${nameOf(w, me.userId)}: ${who} su ${sys} (${INVOLVEMENT_KIND_LABEL[x.kind] ?? x.kind}); non conta e resta nella storia`,
      why,
      { status: u.status, decidedByRole: me.role, affectedEngagements: affected },
      { status: 'proposed' },
    );
  } else if (decision === 'confirm') {
    [u] = await ctx.db
      .update(auditInvolvements)
      .set({ revokedAt: t, revokedBy: me.userId, revocationReason: x.revocationRequestReason })
      .where(and(eq(auditInvolvements.tenantId, ctx.tenantId), eq(auditInvolvements.id, x.id)))
      .returning();
    await involvementEvent(ctx, x, 'audit.involvement_revoked', `Coinvolgimento revocato: ${who} su ${sys} (${INVOLVEMENT_KIND_LABEL[x.kind] ?? x.kind}); chiesto da ${nameOf(w, x.revocationRequestedBy)}, confermato da ${nameOf(w, me.userId)}`, why, {
      revokedAt: t.toISOString(),
      requestedBy: x.revocationRequestedBy,
      requestReason: x.revocationRequestReason,
    }, { revokedAt: null });
  } else {
    [u] = await ctx.db
      .update(auditInvolvements)
      .set({ revocationRequestedBy: null, revocationRequestedAt: null, revocationRequestReason: null })
      .where(and(eq(auditInvolvements.tenantId, ctx.tenantId), eq(auditInvolvements.id, x.id)))
      .returning();
    await involvementEvent(ctx, x, 'audit.involvement_revocation_rejected', `Revoca respinta da ${nameOf(w, me.userId)}: il coinvolgimento di ${who} su ${sys} resta valido`, why, null, {
      requestedBy: x.revocationRequestedBy,
      requestedAt: x.revocationRequestedAt?.toISOString() ?? null,
      requestReason: x.revocationRequestReason,
    });
  }
  for (const task of w.openTasks.filter((o) => o.resolvesCondition === `audit_involvement:${x.id}`)) await closeTask(ctx, task.id, `${target}_${decision}`);
  await enqueueNotification(ctx.db, ctx.tenantId, {
    userIds: [x.userId],
    event: 'audit.involvement_decided',
    title: `${target === 'record' ? 'Coinvolgimento a tuo carico' : 'Revoca del coinvolgimento a tuo carico'} su ${sys}: ${decision === 'confirm' ? 'confermato' : 'respinto'}`,
    link: null,
  });
  return { involvement: u, target, decision, affectedEngagements: affected };
}

/** Osservazione della persona interessata (T-189): una volta, registrata nella storia; non decide nulla. */
export async function noteInvolvement(ctx: AuCtx, id: string, note: string) {
  const x = await lockInvolvement(ctx, id);
  if (x.userId !== ctx.actor.userId) throw forbidden('Aggiunge l’osservazione solo la persona interessata dal coinvolgimento');
  if (x.subjectNote) throw conflict('ALREADY_NOTED', 'Hai già registrato la tua osservazione su questo coinvolgimento');
  const text = note.trim();
  const [u] = await ctx.db
    .update(auditInvolvements)
    .set({ subjectNote: text, subjectNoteAt: now() })
    .where(and(eq(auditInvolvements.tenantId, ctx.tenantId), eq(auditInvolvements.id, x.id)))
    .returning();
  const w = await loadWorld(ctx.db, ctx.tenantId);
  await involvementEvent(ctx, x, 'audit.involvement_observation', `Osservazione di ${nameOf(w, x.userId)} sul coinvolgimento a suo carico su ${sysName(w, x.systemId)}`, text);
  return u;
}

/* Residuo: quasi-duplicati dei criteri. NFKC (forme di compatibilità, larghezze), minuscole, lettere confondibili
 * essenziali (cirillico e greco che sembrano latine), senza accenti, solo lettere e cifre, parole in ordine. */
const CONFUSABLES: Record<string, string> = {
  а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', і: 'i', ї: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ԛ: 'q', ԝ: 'w', һ: 'h', ӏ: 'l',
  α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ϲ: 'c', ϳ: 'j', ѵ: 'v', ɡ: 'g', ı: 'i', ℓ: 'l',
};
export function criterionKey(t: string): string {
  const s = t
    .normalize('NFKC')
    .toLowerCase()
    .replace(/./gu, (ch) => CONFUSABLES[ch] ?? ch)
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return s.split(' ').filter(Boolean).sort().join(' ');
}

/**
 * Sostituzione dei criteri prima della comunicazione. Regole (T-184):
 * - i criteri obbligatori non si tolgono (400) e non si riscrivono nel testo;
 * - i criteri di legge proposti dal server (chiave stabile del catalogo) non si tolgono né si riscrivono: se mancano
 *   dall'elenco inviato restano, in coda, e la risposta lo dice (`retainedLegalKeys`). Se un obbligo di legge non è
 *   applicabile, al lavoro sul campo si registra «non valutabile» con la nota: il rapporto lo riporta tra i limiti;
 * - il carattere «di legge» resta quello del server: un criterio nuovo (senza chiave) non è mai di legge, e non può
 *   ripetere il testo di un criterio esistente (niente doppioni senza segno «di legge» su cui aprire i rilievi).
 */
export async function replaceCriteria(ctx: AuCtx, e: EngagementRow, list: { key?: string; description: string; expectedEvidence: string }[]) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const old = criteriaOf(w, e);
  const used = new Set(old.map((c) => c.key));
  const norm = criterionKey;
  const protectedOf = (c: (typeof old)[number]) => c.mandatory || c.legal || isLegalRef(c.catalogRef);
  let n = old.map((c) => /^C-(\d+)$/.exec(c.key)).reduce((mx, m) => (m ? Math.max(mx, Number(m[1])) : mx), 0);
  const next = list.map((c) => {
    const prev = c.key ? old.find((x) => x.key === c.key) : undefined;
    if (c.key && !prev) throw validationError(`Criterio sconosciuto: ${c.key}`, { field: 'criteria' });
    if (prev) {
      const legal = prev.legal || isLegalRef(prev.catalogRef);
      return { ...prev, legal, description: protectedOf(prev) ? prev.description : c.description.trim(), expectedEvidence: c.expectedEvidence.trim() };
    }
    if (old.some((x) => norm(x.description) === norm(c.description))) {
      throw validationError(`Il criterio «${c.description.trim().slice(0, 80)}» esiste già: indicalo con la sua chiave`, { field: 'criteria' });
    }
    do n += 1;
    while (used.has(`C-${n}`));
    used.add(`C-${n}`);
    return { key: `C-${n}`, description: c.description.trim(), expectedEvidence: c.expectedEvidence.trim(), mandatory: false, legal: false, catalogRef: null as string | null };
  });
  if (new Set(next.map((c) => c.key)).size !== next.length) throw validationError('Lo stesso criterio compare due volte', { field: 'criteria' });
  if (new Set(next.map((c) => norm(c.description))).size !== next.length) throw validationError('Due criteri hanno lo stesso testo', { field: 'criteria' });
  const missingMandatory = old.filter((c) => c.mandatory && !next.some((x) => x.key === c.key));
  if (missingMandatory.length) throw validationError(`I criteri obbligatori non si tolgono: ${missingMandatory.map((c) => c.key).join(', ')}`, { field: 'criteria' });
  const retained = old.filter((c) => !c.mandatory && (c.legal || isLegalRef(c.catalogRef)) && !next.some((x) => x.key === c.key));
  for (const c of retained) next.push({ ...c, legal: true });
  if (next.length > LIMITS.criteria) throw validationError(`Al più ${LIMITS.criteria} criteri, compresi quelli di legge che restano`, { field: 'criteria' });
  await ctx.db.delete(auditCriteria).where(and(eq(auditCriteria.tenantId, ctx.tenantId), eq(auditCriteria.engagementId, e.id)));
  for (const [i, c] of next.entries()) {
    await ctx.db.insert(auditCriteria).values({ tenantId: ctx.tenantId, engagementId: e.id, key: c.key, description: c.description, expectedEvidence: c.expectedEvidence, mandatory: c.mandatory, legal: c.legal, catalogRef: c.catalogRef ?? null, position: i + 1 });
  }
  await engagementEvent(ctx, e, 'audit.criteria_declared', `Criteri dichiarati: ${next.length}${retained.length ? `; restano i criteri di legge ${retained.map((c) => c.key).join(', ')} (non si tolgono)` : ''}`, {
    after: { keys: next.map((c) => c.key), retainedLegalKeys: retained.map((c) => c.key) },
  });
  return { retainedLegalKeys: retained.map((c) => c.key) };
}

export async function communicateCriteria(ctx: AuCtx, e: EngagementRow) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const cr = criteriaOf(w, e);
  await setEngagement(ctx, e, { criteriaCommunicatedAt: now() });
  await engagementEvent(ctx, e, 'audit.criteria_communicated', `Criteri comunicati a ${nameOf(w, sysOwner(w, e.systemId)) ?? 'chi è responsabile dell’impiego'} (${cr.length}): ${cr.map((c) => c.key).join(', ')}`, { after: { keys: cr.map((c) => c.key) } });
}

export async function defineSample(ctx: AuCtx, e: EngagementRow, b: { strata: { stratum: string; size: number; selectionRule?: string | null }[]; techniques: string[] }) {
  const sample = { strata: b.strata.map((s) => ({ stratum: s.stratum, size: s.size, selectionRule: (s.selectionRule ?? '').trim() })), techniques: [...new Set(b.techniques)] };
  await setEngagement(ctx, e, { sample: sample as unknown as EngagementRow['sample'] });
  await engagementEvent(
    ctx,
    e,
    'audit.sample_defined',
    `Campione: ${sample.strata.map((s) => `${STRATUM_LABEL[s.stratum].toLowerCase()} ${s.size}`).join(', ')}; tecniche: ${sample.techniques.map((t) => TECHNIQUE_LABEL[t].toLowerCase()).join(', ')}`,
    { after: sample },
  );
}

export async function requestEvidence(ctx: AuCtx, e: EngagementRow, b: { title: string; dueDate: string; note?: string | null }) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  if (b.dueDate < auToday()) throw validationError('Indica una scadenza da oggi in poi', { field: 'dueDate' });
  if (b.dueDate > addDaysTo(auToday(), 366)) throw validationError('La scadenza va al più entro un anno', { field: 'dueDate' });
  if (requestsOf(w, e).filter((r) => r.status === 'open').length >= LIMITS.openRequestsPerEngagement) throw conflict('REQUEST_LIMIT', `Ci sono già ${LIMITS.openRequestsPerEngagement} richieste aperte su questa verifica`);
  const owner = sysOwner(w, e.systemId);
  const ou = owner ? w.userById.get(owner) : null;
  if (!ou || !ou.active) throw conflict('NO_SYSTEM_OWNER', 'L’impiego non ha un responsabile attivo a cui chiedere: indicane uno nella scheda dell’impiego');
  const title = b.title.trim();
  const [r] = await ctx.db
    .insert(auditEvidenceRequests)
    .values({ tenantId: ctx.tenantId, engagementId: e.id, title, dueDate: b.dueDate, note: b.note?.trim() || null, assigneeId: ou.id, status: 'open', createdBy: ctx.actor.userId, createdAt: now() })
    .returning();
  const t = await makeTask(ctx, {
    category: 'audit_evidence_request',
    title: `Caricare le prove chieste dalla verifica: ${lower(title)}`,
    summaryTitle: `${nameOf(w, ctx.actor.userId)} ti chiede delle prove`,
    assigneeId: ou.id,
    dueDate: b.dueDate,
    systemId: e.systemId,
    systemName: sysName(w, e.systemId),
    subjectType: 'audit_engagement',
    subjectId: e.id,
    requestId: r.id,
    allowedActions: [],
    note: b.note?.trim() || null,
    consequence: 'Senza le prove il criterio resta «non valutabile» e il rapporto lo dirà.',
  });
  await ctx.db.update(auditEvidenceRequests).set({ taskId: t.id }).where(and(eq(auditEvidenceRequests.tenantId, ctx.tenantId), eq(auditEvidenceRequests.id, r.id)));
  await engagementEvent(ctx, e, 'audit.evidence_requested', `Prove chieste a ${ou.name}: «${title}» entro il ${fmtDay(b.dueDate)}`, { after: { requestId: r.id, dueDate: b.dueDate } });
  return { requestId: r.id, taskId: t.id };
}

export async function addAuditDocument(ctx: AuCtx, e: EngagementRow, file: { storageKey: string; sha256: string; mimeType: string; sizeBytes: number; filename: string }, title: string, requestId: string | null) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const team = isTeam(w, e, ctx.actor.userId);
  const reqs = requestsOf(w, e);
  const req = requestId ? reqs.find((r) => r.id === requestId) : reqs.find((r) => r.status === 'open' && r.assigneeId === ctx.actor.userId);
  if (requestId && !req) throw validationError('Richiesta non valida', { field: 'requestId' });
  const mine = !!req && req.assigneeId === ctx.actor.userId && req.status === 'open';
  if (!team && !mine) throw forbidden('Puoi caricare documenti solo per una richiesta aperta a te');
  const [d] = await ctx.db
    .insert(auditDocuments)
    .values({ tenantId: ctx.tenantId, engagementId: e.id, title, ...file, requestId: mine ? req!.id : null, uploadedBy: ctx.actor.userId, uploadedAt: now() })
    .returning();
  if (mine) {
    await ctx.db.update(auditEvidenceRequests).set({ status: 'answered', answeredAt: now() }).where(and(eq(auditEvidenceRequests.tenantId, ctx.tenantId), eq(auditEvidenceRequests.id, req!.id)));
    await closeTask(ctx, req!.taskId);
  }
  await engagementEvent(ctx, e, 'audit.document_uploaded', `Documento caricato: «${title}»${mine ? ' (in risposta a una richiesta)' : ''}`, { after: { documentId: d.id, sha256: d.sha256, sizeBytes: d.sizeBytes, requestId: mine ? req!.id : null } });
  return d;
}

export async function recordOutcome(ctx: AuCtx, e: EngagementRow, key: string, b: { outcome: string; evidenceDocumentIds: string[]; note?: string | null }) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const c = criteriaOf(w, e).find((x) => x.key === key);
  if (!c) throw new AppError(400, 'CRITERION_NOT_DECLARED', 'Criterio non dichiarato per questa verifica', { field: 'key' });
  const docs = [...new Set(b.evidenceDocumentIds.map((x) => x.toLowerCase()))];
  const own = new Set(documentsOf(w, e).map((d) => d.id));
  if (docs.some((id) => !own.has(id))) throw validationError('Documento non di questa verifica', { field: 'evidenceDocumentIds' });
  if (b.outcome !== 'not_assessable' && docs.length === 0) throw validationError('Un esito «soddisfatto» o «non soddisfatto» ha almeno una prova', { field: 'evidenceDocumentIds' });
  const note = (b.note ?? '').trim();
  if (b.outcome !== 'met' && note.length < 10) throw validationError('Scrivi che cosa hai trovato (almeno 10 caratteri)', { field: 'note' });
  await ctx.db.insert(auditCriterionOutcomes).values({ tenantId: ctx.tenantId, engagementId: e.id, criterionKey: c.key, outcome: b.outcome, evidenceDocumentIds: docs, note, assessedBy: ctx.actor.userId, assessedAt: now() });
  await engagementEvent(ctx, e, 'audit.criterion_assessed', `${c.key}: ${OUTCOME_LABEL[b.outcome].toLowerCase()}`, { after: { key: c.key, outcome: b.outcome, evidence: docs.length } });
}

const GRADE_ORDER = ['improvement', 'observation', 'nc', 'major_nc'];

export async function draftFinding(ctx: AuCtx, e: EngagementRow, b: { criterionKey: string; title: string; fact: string; evidenceDocumentIds: string[]; grade: string; proposedClosureCriterion: string }, o: { id?: string } = {}) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const c = criteriaOf(w, e).find((x) => x.key === b.criterionKey);
  if (!c) throw new AppError(400, 'CRITERION_NOT_DECLARED', 'Un rilievo si apre solo su un criterio dichiarato e comunicato: il rapporto non ne introduce di nuovi', { field: 'criterionKey' });
  if (findingsOf(w, e).length >= LIMITS.findingsPerEngagement) throw conflict('FINDING_LIMIT', `La verifica ha già ${LIMITS.findingsPerEngagement} rilievi`);
  const docs = [...new Set(b.evidenceDocumentIds.map((x) => x.toLowerCase()))];
  const own = new Set(documentsOf(w, e).map((d) => d.id));
  if (docs.length === 0 || docs.some((id) => !own.has(id))) throw validationError('Collega almeno una prova di questa verifica', { field: 'evidenceDocumentIds' });
  // A16, ricorrenza: stesso criterio (per testo) con un rilievo chiuso sullo stesso impiego negli ultimi 24 mesi → grado +1
  const since = new Date(`${addDaysTo(auToday(), -730)}T00:00:00Z`).getTime();
  const prev = w.findings.find((f) => {
    if (f.engagementId === e.id || f.state !== 'issued') return false;
    const pe = engagementOf(w, f);
    if (pe.systemId !== e.systemId) return false;
    const pc = w.criteria.find((k) => k.engagementId === pe.id && k.key === f.criterionKey);
    const a = w.actionById.get(f.id);
    return pc?.description === c.description && a?.status === 'closed' && (a.verifiedAt?.getTime() ?? 0) >= since;
  });
  const grade = prev ? GRADE_ORDER[Math.min(3, GRADE_ORDER.indexOf(b.grade) + 1)] : b.grade;
  const [f] = await ctx.db
    .insert(auditFindings)
    .values({
      ...(o.id ? { id: o.id } : {}),
      tenantId: ctx.tenantId,
      engagementId: e.id,
      criterionKey: c.key,
      title: b.title.trim(),
      fact: b.fact.trim(),
      evidenceDocumentIds: docs,
      grade,
      proposedClosureCriterion: b.proposedClosureCriterion.trim(),
      // T-184: dal criterio salvato dal server (chiave del catalogo), mai dal corpo della richiesta
      isLegalBreach: c.legal || isLegalRef(c.catalogRef),
      recurrent: !!prev,
      state: 'draft',
      createdBy: ctx.actor.userId,
      createdAt: now(),
      updatedAt: now(),
    })
    .returning();
  await engagementEvent(ctx, e, 'audit.finding_drafted', `Rilievo su ${c.key}: ${GRADE_LABEL[grade].toLowerCase()}${prev ? ' (ricorrente: grado alzato)' : ''}`, { after: { findingId: f.id, grade } });
  return f;
}

export async function withdrawFinding(ctx: AuCtx, f: FindingRow) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const e = engagementOf(w, f);
  if (f.state !== 'draft') throw conflict('FINDING_ISSUED', 'Un rilievo del rapporto emesso non si cancella: si decide');
  const wd = await decideAuditAct(w, ctx.actor, 'finding.withdraw_draft', { engagement: e });
  if (!wd.allowed) throw forbidden(wd.reason);
  await setFinding(ctx, f, { state: 'withdrawn' });
  await engagementEvent(ctx, e, 'audit.finding_withdrawn', `Rilievo in bozza ritirato: «${f.title}»`, { after: { findingId: f.id } });
}

/** Testo del rapporto conservato come prova della verifica anticipata (A6). */
/**
 * Limiti del perimetro che il rapporto dichiara da sé (T-184): i criteri su obblighi di legge registrati «non valutabili».
 */
export function scopeLimitationsOf(w: World, e: EngagementRow): { key: string; description: string; note: string | null }[] {
  const o = outcomesOf(w, e);
  return criteriaOf(w, e)
    .filter((c) => (c.legal || isLegalRef(c.catalogRef)) && o.get(c.key)?.outcome === 'not_assessable')
    .map((c) => ({ key: c.key, description: c.description, note: o.get(c.key)?.note ?? null }));
}
/** Valutazioni dei legami dichiarati (T-183): vanno nella storia e nel rapporto. */
export function independenceAssessmentsOf(w: World, e: EngagementRow) {
  return w.independenceAssessments
    .filter((x) => x.engagementId === e.id)
    .map((x) => ({ userId: x.userId, userName: nameOf(w, x.userId), decision: x.decision, rationale: x.rationale, safeguards: x.safeguards, assessedBy: x.assessedBy, assessedByName: nameOf(w, x.assessedBy), assessedByRole: x.assessedByRole, assessedAt: x.assessedAt.toISOString() }));
}

export function reportText(w: World, e: EngagementRow, conclusions: string, limitations: string | null, judgement: string | null) {
  const fs = findingsOf(w, e);
  const scope = scopeLimitationsOf(w, e);
  const ia = independenceAssessmentsOf(w, e);
  return [
    `Rapporto della verifica indipendente ${e.code}`,
    `Impiego: ${sysName(w, e.systemId)}`,
    `Tipo: ${KIND_LABEL[e.kind]}; ${TYPE_LABEL[e.verificationType]}`,
    `Conduce: ${nameOf(w, e.leadAuditorId)}`,
    `Finestra: ${e.windowFrom} – ${e.windowTo}`,
    judgement ? `Giudizio sull'effettività: ${JUDGEMENT_LABEL[judgement]}` : null,
    '',
    'Conclusioni:',
    conclusions,
    limitations ? `\nLimiti: ${limitations}` : null,
    scope.length ? `\nLimiti del perimetro: obblighi di legge non valutabili (${scope.length}):` : null,
    ...scope.map((c) => `- ${c.key}: ${c.description}${c.note ? ` — ${c.note}` : ''}`),
    ia.length ? `\nIndipendenza: legami dichiarati e valutati (${ia.length}):` : null,
    ...ia.map((x) => `- ${x.userName}: ${x.decision === 'admitted' ? `ammesso con salvaguardie (${x.safeguards})` : 'escluso'} da ${x.assessedByName}${x.assessedByRole === 'board' ? ' (organo di vertice)' : ''} il ${fmtDay(x.assessedAt.slice(0, 10))}: ${x.rationale}`),
    '',
    `Rilievi (${fs.length}):`,
    ...fs.map((f) => `- [${GRADE_LABEL[f.grade]}] ${f.criterionKey}: ${f.title}`),
  ]
    .filter((x) => x !== null)
    .join('\n');
}

export type ReportFile = { storageKey: string; sha256: string; mimeType: string; sizeBytes: number; filename: string };

/** Emissione del rapporto (V.5): rilievi nel registro azioni, effetti sulla Sorveglianza umana, passo successivo. */
export async function issueReport(ctx: AuCtx, e: EngagementRow, b: { conclusions: string; limitations?: string | null; effectivenessJudgement?: string | null }, storeReport: (text: string) => Promise<ReportFile>) {
  if (e.kind !== 'oversight_effectiveness' && b.effectivenessJudgement) throw validationError('Il giudizio sull’effettività vale solo per le verifiche della sorveglianza', { field: 'effectivenessJudgement' });
  // il gate si valuta con il giudizio proposto (in memoria): niente scritture prima del gate
  const w0 = await loadWorld(ctx.db, ctx.tenantId);
  const { stepConditions } = await import('./model.js');
  const unmet = stepConditions(w0, { ...e, effectivenessJudgement: b.effectivenessJudgement ?? null }, 'reporting').filter((c) => !c.satisfied);
  if (unmet.length) throw conflict('GATE_NOT_SATISFIED', 'Condizioni del rapporto non soddisfatte', { unmet: unmet.map((c) => ({ key: c.key, label: c.label, detail: c.detail })) });
  const decider = deciderFor(w0, e.systemId);
  const drafts = findingsOf(w0, e).filter((f) => f.state === 'draft');
  if (drafts.length && !decider) throw conflict('NO_SYSTEM_OWNER', 'Nessuno può decidere sui rilievi: l’impiego non ha un responsabile attivo e non c’è un CAIO attivo');
  const at = now();
  const conclusions = b.conclusions.trim();
  const limitations = b.limitations?.trim() || null;
  let cur = await setEngagement(ctx, e, { conclusions, limitations, effectivenessJudgement: b.effectivenessJudgement ?? null, reportIssuedAt: at });
  const decisionDue = businessDaysFrom(auToday(), 15);
  const sysN = sysName(w0, e.systemId);
  for (const f of drafts) {
    await createAction(
      ctx,
      {
        id: f.id,
        originType: 'audit_finding',
        originId: e.id,
        systemId: e.systemId,
        kind: 'corrective',
        title: f.title.slice(0, 200),
        description: f.fact,
        ownerId: decider!,
        dueDate: decisionDue,
        closureCriterion: f.proposedClosureCriterion,
        expectedEvidence: 'Documento che mostra la correzione',
        status: 'awaiting_decision',
        isLegalBreach: f.isLegalBreach,
      },
      { skipChecks: true },
    );
    const t = await makeTask(ctx, {
      category: 'audit_finding_decision',
      title: `Decidere sul rilievo: ${lower(f.title)}`,
      summaryTitle: 'Un rilievo aspetta la tua decisione',
      assigneeId: decider!,
      dueDate: decisionDue,
      systemId: e.systemId,
      systemName: sysN,
      subjectType: 'audit_finding',
      subjectId: f.id,
      engagementId: e.id,
      allowedActions: [],
      consequence: 'Oltre il termine il rilievo compare in rosso e il CAIO ne è informato.',
      facts: [
        { label: 'Grado', value: GRADE_LABEL[f.grade] },
        { label: 'Fatto', value: f.fact.slice(0, 500) },
      ],
    });
    await setFinding(ctx, f, { state: 'issued', issuedAt: at, decisionDueDate: decisionDue, decisionTaskId: t.id });
    await findingEvent(ctx, f, e.systemId, 'finding.issued', `Rilievo emesso dalla verifica ${e.code}: ${GRADE_LABEL[f.grade].toLowerCase()}, decisione entro il ${fmtDay(decisionDue)}`, null, { grade: f.grade, decisionDueDate: decisionDue });
  }
  for (const f of drafts) await syncRiskAcceptanceTask(ctx, f.id);
  const n = drafts.length;
  await engagementEvent(ctx, e, 'audit.report_issued', `Rapporto emesso${n ? ` con ${plural(n, 'rilievo', 'rilievi')}` : ', senza rilievi'}${b.effectivenessJudgement ? `; sorveglianza ${lower(JUDGEMENT_LABEL[b.effectivenessJudgement])}` : ''}`, {
    rationale: conclusions,
    after: {
      findings: n,
      effectivenessJudgement: b.effectivenessJudgement ?? null,
      scopeLimitations: scopeLimitationsOf(w0, e).map((c) => c.key),
      independenceAssessments: independenceAssessmentsOf(w0, e).map((x) => ({ userId: x.userId, decision: x.decision })),
    },
  });

  // V.7: effetti sulla Sorveglianza umana
  const early = e.originRef ? w0.actionById.get(e.originRef) : undefined;
  if (e.kind === 'oversight_effectiveness' && b.effectivenessJudgement) {
    const pointId = early?.originId ?? w0.points.find((p) => p.systemId === e.systemId && (p.category === 'A' || p.category === 'D') && p.status !== 'retired')?.id;
    const p = pointId ? w0.points.find((x) => x.id === pointId) : undefined;
    if (p) {
      const notEffective = b.effectivenessJudgement === 'not_effective';
      await ctx.db
        .update(decisionPoints)
        .set({
          effectivenessCheckedAt: at,
          effectivenessOutcome: b.effectivenessJudgement,
          effectivenessEngagementId: e.id,
          ...(notEffective && p.status === 'approved' ? { status: 'needs_review', needsReviewSince: auToday() } : {}),
          updatedAt: at,
          rowVersion: p.rowVersion + 1,
        })
        .where(and(eq(decisionPoints.tenantId, ctx.tenantId), eq(decisionPoints.id, p.id)));
      await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
        action: 'oversight.effectiveness_verified',
        entityType: 'decision_point',
        entityId: p.id,
        systemId: p.systemId,
        summary: `${p.code} · Effettività verificata dalla verifica indipendente ${e.code}: ${lower(JUDGEMENT_LABEL[b.effectivenessJudgement])}${notEffective ? '; il controllo va riesaminato' : ''}`,
        after: { engagementId: e.id, outcome: b.effectivenessJudgement },
      });
    }
  }
  // A6: la verifica anticipata risulta eseguita con il rapporto come prova; la verifica il CAIO (non l'auditor)
  if (early && early.status === 'open' && early.ownerId === ctx.actor.userId) {
    const file = await storeReport(reportText(w0, cur, conclusions, limitations, b.effectivenessJudgement ?? null));
    await addProof(ctx, early.id, file, `Rapporto della verifica indipendente ${e.code}`);
    // giro 22 (T-225): chi verifica l'esecuzione lo sceglie il punto unico (prima persona AMMESSA: il verificatore già
    // nominato se ammesso, altrimenti un CAIO senza legami con l'azione e con le parti, origini comprese, altrimenti il
    // vertice). Nessuno ammesso: il rapporto si emette comunque e nasce l'attività «manca un verificatore ammesso».
    const pick = await verificationAssignee(ctx.db, ctx.tenantId, { ...early, declaredDoneBy: ctx.actor.userId });
    if (pick.userId) await declareDone(ctx, early.id, { rationale: `Rapporto ${e.code} emesso`, verifierId: pick.userId });
    else {
      const t = await makeTask(ctx, {
        category: 'audit_verifier_missing',
        title: `Manca un verificatore ammesso per la verifica anticipata ${early.code}`,
        summaryTitle: 'Rapporto emesso: manca chi può verificarne l’esecuzione',
        assigneeId: ctx.actor.userId,
        dueDate: businessDaysFrom(auToday(), 15),
        systemId: e.systemId,
        systemName: sysName(w0, e.systemId),
        subjectType: 'audit_engagement',
        subjectId: e.id,
        engagementId: e.id,
        resolves: `early_verifier:${early.id}`,
        allowedActions: [],
        consequence: 'Finché nessuno verifica, la verifica anticipata resta aperta: il rapporto però è emesso e vale.',
        note: `Il rapporto è emesso. Oggi nessuno può verificarne l’esecuzione: serve ${pick.need ?? 'una persona ammessa'}. Quando c’è (per esempio un CAIO senza legami con l’impiego o un membro del vertice), dichiara eseguita l’azione indicandola come verificatore.`,
        facts: [{ label: 'Azione', value: early.code }],
      });
      await engagementEvent(ctx, e, 'audit.early_verifier_missing', `Rapporto emesso; manca chi può verificare l’esecuzione dell’azione collegata: serve ${pick.need ?? 'una persona ammessa'}`, { after: { actionId: early.id, taskId: t.id } });
    }
  }
  await closeTask(ctx, e.stepTaskId);
  cur = await startStep(ctx, cur, n ? 'follow_up' : 'closed');
  if (cur.status === 'closed') await engagementEvent(ctx, e, 'audit.engagement_closed', 'Verifica chiusa: nessun rilievo');
  return cur;
}

/**
 * T-189 punto 6: quando ad accettare il rischio su un rilievo può essere solo il vertice (nessun CAIO ammesso), il
 * vertice riceve l'attività nelle sue attività. Si chiude con qualsiasi decisione sul rilievo (o con una proposta di non
 * pertinenza in corso) e si ricrea se la non pertinenza è respinta. Mai per un obbligo di legge (non si accetta).
 */
export async function syncRiskAcceptanceTask(ctx: EngineCtx, findingId: string) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const f = w.findings.find((x) => x.id === findingId);
  if (!f) return;
  const a = w.actionById.get(f.id);
  const open = w.openTasks.filter((t) => t.resolvesCondition === `audit_risk:${f.id}`);
  const acceptors = riskAcceptorsOf(w, f);
  const should = f.state === 'issued' && a?.status === 'awaiting_decision' && !(f.pertinence && f.pertinence.outcome === null) && !f.isLegalBreach && acceptors.length > 0 && acceptors.every((u) => u.role === 'board');
  if (!should) {
    for (const t of open) await closeTask(ctx, t.id, 'finding_decided_or_not_needed', 'cancelled');
    return;
  }
  const keep = open.find((t) => acceptors.some((u) => u.id === t.assigneeId));
  for (const t of open) if (t !== keep) await closeTask(ctx, t.id, 'reassigned', 'cancelled');
  if (keep) return;
  const e = engagementOf(w, f);
  await makeTask(ctx, {
    category: 'audit_risk_acceptance',
    title: `Valutare se accettare il rischio sul rilievo: ${lower(f.title)}`,
    summaryTitle: 'Un rilievo su cui solo il vertice può accettare il rischio',
    assigneeId: acceptors[0].id,
    dueDate: f.decisionDueDate ?? businessDaysFrom(auToday(), 15),
    systemId: e.systemId,
    systemName: sysName(w, e.systemId),
    subjectType: 'audit_finding',
    subjectId: f.id,
    engagementId: e.id,
    resolves: `audit_risk:${f.id}`,
    allowedActions: [],
    consequence: 'Se non accetti il rischio, il responsabile decide come correggere il rilievo o ne propone la non pertinenza.',
    note: `Nessun CAIO può accettare il rischio su questo rilievo (risponde dell’impiego, decide sul rilievo o è in squadra): l’accettazione, se serve, spetta al vertice. Lo deve comunque decidere ${nameOf(w, a?.ownerId) ?? 'chi è responsabile'}.`,
    facts: [
      { label: 'Grado', value: GRADE_LABEL[f.grade] },
      { label: 'Fatto', value: f.fact.slice(0, 500) },
    ],
  });
}

/** Residuo T-186: alla terza ricorrenza il rilievo sale obbligatoriamente al CAIO (non in conflitto) o al vertice. */
export const RECURRENCE_ESCALATION = 3;
export async function escalateRecurrence(ctx: EngineCtx, findingId: string, count: number, rationale: string) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const f = w.findings.find((x) => x.id === findingId);
  if (!f || f.recurrenceEscalatedAt) return;
  const e = engagementOf(w, f);
  const a = w.actionById.get(f.id);
  const owner = sysOwner(w, e.systemId);
  // giro 23 (T-229): le parti con le origini; nemmeno chi è legato per origine a chi ha verificato
  const parties = partiesInWorld(w, [owner, a?.ownerId, a?.verifierId]);
  const ok = (u: { id: string }) => !parties.has(u.id) && !everLinked(w, e, u.id);
  const caio = activeUsers(w).filter((u) => u.role === 'caio' && ok(u));
  const to = caio.length ? caio : activeUsers(w).filter((u) => u.role === 'board' && ok(u));
  const at = now();
  await setFinding(ctx, f, { recurrenceEscalatedAt: at });
  const who = to[0];
  if (who) {
    await makeTask(ctx, {
      category: 'audit_recurrence_escalation',
      title: `Il rilievo si è ripresentato ${count} volte: decidere come intervenire — ${lower(f.title)}`,
      summaryTitle: 'Un rilievo ricorrente da prendere in carico',
      assigneeId: who.id,
      dueDate: businessDaysFrom(auToday(), 10),
      systemId: e.systemId,
      systemName: sysName(w, e.systemId),
      subjectType: 'audit_finding',
      subjectId: f.id,
      engagementId: e.id,
      resolves: `audit_recurrence:${f.id}`,
      consequence: 'Il problema continua a ripresentarsi: la correzione da sola non basta.',
      note: `La stessa correzione non tiene: ${count} ricorrenze. Scrivi che cosa decidi (per esempio una nuova causa da cercare, un cambio di responsabile, la sospensione dell’impiego): la motivazione resta nella storia.`,
      facts: [
        { label: 'Ricorrenze', value: String(count), raw: String(count) },
        { label: 'Grado', value: GRADE_LABEL[f.grade] },
        { label: 'Responsabile dell’azione', value: nameOf(w, a?.ownerId) ?? '—' },
      ],
    });
  }
  await findingEvent(
    ctx,
    f,
    e.systemId,
    'finding.recurrence_escalated',
    `${a?.code ?? 'Rilievo'}: si è ripresentato ${count} volte, sale ${who ? `a ${who.name} (${who.role === 'board' ? 'organo di vertice' : 'CAIO'})` : 'al CAIO e al vertice, ma nessuno è ammesso a prenderlo in carico'}`,
    rationale,
    { recurrenceCount: count, escalatedTo: who?.id ?? null, escalatedToRole: who?.role ?? null },
  );
  const heads = activeUsers(w).filter((u) => ['caio', 'board'].includes(u.role)).map((u) => u.id);
  if (heads.length) await enqueueNotification(ctx.db, ctx.tenantId, { userIds: heads, event: 'finding.recurrence_escalated', title: `Rilievo ricorrente (${count} volte) su ${sysName(w, e.systemId)}: ${f.title}`.slice(0, 300), link: null });
}

/* ---------------------------------------------------------------- decisioni sui rilievi */

export type FindingDecisionInput =
  | { decision: 'action'; ownerId?: string; dueDate: string; rationale: string }
  | { decision: 'not_pertinent'; rationale: string }
  | { decision: 'risk_acceptance'; until: string; rationale: string };

export async function decideFinding(ctx: AuCtx, f: FindingRow, b: FindingDecisionInput): Promise<{ status: 200 | 202; taskId?: string }> {
  const r = await decideFindingCore(ctx, f, b);
  await syncRiskAcceptanceTask(ctx, f.id);
  return r;
}

async function decideFindingCore(ctx: AuCtx, f: FindingRow, b: FindingDecisionInput): Promise<{ status: 200 | 202; taskId?: string }> {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const e = engagementOf(w, f);
  const [a] = await ctx.db.select().from(actions).where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, f.id))).for('update');
  if (!a || f.state !== 'issued' || a.status !== 'awaiting_decision' || (f.pertinence && f.pertinence.outcome === null)) throw conflict('FINDING_STATE_CHANGED', 'Il rilievo non aspetta più una decisione');
  const me = ctx.actor;
  // SoD-AUD-3: chi verifica non decide sui propri rilievi
  if (me.role === 'auditor' || teamLinked(w, e, me.userId)) throw new AppError(403, 'SEGREGATION_OF_DUTIES', isTeam(w, e, me.userId) || me.role === 'auditor' ? 'Chi verifica non decide sui propri rilievi' : 'Sei legato per origine a chi verifica: non decidi sui suoi rilievi', { rule: 'SoD-AUD-3' });
  const perms = findingPermissions(w, me, f);
  const rationale = b.rationale.trim();
  const sys = e.systemId;
  if (b.decision === 'risk_acceptance') {
    // T-185 (SoD-AUD-4): nessuno accetta il rischio su ciò di cui risponde o su cui ha deciso
    const acceptors = riskAcceptorsOf(w, f);
    if (!acceptors.some((u) => u.id === me.userId)) {
      if (!acceptors.length) throw conflict('RISK_ACCEPTANCE_UNAVAILABLE', perms.riskAcceptanceNote ?? 'Nessuno può accettare il rischio su questo rilievo: restano la correzione e la non pertinenza');
      throw new AppError(403, me.role === 'caio' ? 'SEGREGATION_OF_DUTIES' : 'FORBIDDEN', perms.riskAcceptanceNote ?? 'Non puoi accettare il rischio su questo rilievo', {
        rule: 'SoD-AUD-4',
        acceptors: acceptors.map((u) => ({ id: u.id, name: u.name, role: u.role })),
      });
    }
    if (f.isLegalBreach) throw conflict('LEGAL_BREACH_NOT_ACCEPTABLE', 'Si può accettare un rischio, non un inadempimento: questo rilievo riguarda un obbligo di legge');
    if (rationale.length < 30) throw validationError('Spiega perché accetti il rischio (almeno 30 caratteri)', { field: 'rationale' });
    if (b.until <= auToday() || b.until > addDaysTo(auToday(), 366)) throw validationError('Fino a quando: da domani e al massimo 12 mesi', { field: 'until' });
    await ctx.db
      .update(actions)
      .set({ status: 'risk_accepted', decision: 'risk_acceptance', riskAcceptedBy: me.userId, riskAcceptedUntil: b.until, riskAcceptanceRationale: rationale, updatedAt: now(), rowVersion: a.rowVersion + 1 })
      .where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id)));
    await setFinding(ctx, f, { decisionKind: 'risk_acceptance', decisionBy: me.userId, decisionAt: now(), decisionRationale: rationale, decisionUntil: b.until });
    const by = me.role === 'board' ? 'dall’organo di vertice' : 'dal CAIO';
    await findingEvent(ctx, f, sys, 'finding.risk_accepted', `${a.code}: rischio accettato ${by} (${nameOf(w, me.userId)}) fino al ${fmtDay(b.until)}`, rationale, { until: b.until, acceptedByRole: me.role });
    await closeTask(ctx, f.decisionTaskId, 'risk_acceptance');
    await engagementEvent(ctx, e, 'audit.finding_decided', `Rilievo ${a.code}: rischio accettato`, { rationale });
    return { status: 200 };
  }
  const fd = await decideAuditAct(w, me, 'finding.decide_action', { finding: f });
  if (!fd.allowed) throw forbidden(fd.reason);
  if (b.decision === 'not_pertinent') {
    if (rationale.length < 30) throw validationError('Argomenta rispetto al criterio dichiarato (almeno 30 caratteri)', { field: 'rationale' });
    const lead = w.userById.get(e.leadAuditorId);
    const proposer = partiesInWorld(w, [me.userId]);
    const reviewer = lead?.active && !proposer.has(lead.id) ? lead.id : auditorsOf(w).find((x) => !proposer.has(x.id))?.id ?? null;
    if (!reviewer) throw conflict('NO_REVIEWER', 'Non c’è un auditor attivo che possa valutare la non pertinenza');
    const t = await makeTask(ctx, {
      category: 'audit_pertinence_review',
      title: `Valutare la non pertinenza del rilievo: ${lower(f.title)}`,
      summaryTitle: 'Una non pertinenza da valutare',
      assigneeId: reviewer,
      dueDate: businessDaysFrom(auToday(), 5),
      systemId: sys,
      systemName: sysName(w, sys),
      subjectType: 'audit_finding',
      subjectId: f.id,
      engagementId: e.id,
      allowedActions: [],
      facts: [{ label: 'Motivazione', value: rationale.slice(0, 500) }],
    });
    await setFinding(ctx, f, {
      pertinence: { proposedBy: me.userId, proposedAt: now().toISOString(), rationale, reviewerId: reviewer, taskId: t.id, outcome: null, reviewedBy: null, reviewedAt: null, reviewRationale: null },
    });
    await closeTask(ctx, f.decisionTaskId, 'not_pertinent_proposed');
    await findingEvent(ctx, f, sys, 'finding.not_pertinent_proposed', `${a.code}: proposta la non pertinenza, decide ${nameOf(w, reviewer)}`, rationale);
    return { status: 202, taskId: t.id };
  }
  if (rationale.length < 10) throw validationError('Scrivi in breve come lo correggi (almeno 10 caratteri)', { field: 'rationale' });
  const ownerId = b.ownerId ?? (['auditor', 'board'].includes(me.role) ? null : me.userId);
  const owner = ownerId ? w.userById.get(ownerId) : null;
  if (owner?.role === 'auditor') await assignField(ctx.db, ctx.tenantId, 'routes/assurance.ts#decisionBody.ownerId', owner.id, { systemId: sys });
  if (!owner || !owner.active || ['board', 'auditor'].includes(owner.role)) throw validationError('Indica una persona responsabile (non un auditor né il board)', { field: 'ownerId' });
  // chi ha verificato (anche un membro della squadra non auditor) non esegue la correzione del proprio rilievo
  if (everLinked(w, e, owner.id)) throw validationError('Chi ha fatto parte della verifica non esegue la correzione del rilievo: indica un’altra persona', { field: 'ownerId' });
  // T-192 (SoD-AUD-7): nemmeno chi è nella squadra di un'altra verifica aperta sullo stesso impiego
  if (owner.id !== a.ownerId) await assignField(ctx.db, ctx.tenantId, 'routes/assurance.ts#decisionBody.ownerId', owner.id, { systemId: sys });
  const max = addDaysTo(auToday(), (await import('./rules.js')).GRADE_TERM[f.grade] ?? 365);
  if (b.dueDate < auToday()) throw validationError('Indica una scadenza da oggi in poi', { field: 'dueDate' });
  if (b.dueDate > max) throw validationError(`Per una ${GRADE_LABEL[f.grade].toLowerCase()} la scadenza non va oltre il ${fmtDay(max)}`, { field: 'dueDate', max });
  const lead = w.userById.get(e.leadAuditorId);
  const ownerSide = partiesInWorld(w, [owner.id]);
  const verifier = lead?.active && !ownerSide.has(lead.id) ? lead.id : auditorsOf(w).find((x) => !ownerSide.has(x.id))?.id ?? null;
  const [u] = await ctx.db
    .update(actions)
    .set({ status: 'open', ownerId: owner.id, dueDate: b.dueDate, originalDueDate: b.dueDate, verifierId: verifier, decision: 'action', updatedAt: now(), rowVersion: a.rowVersion + 1 })
    .where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id)))
    .returning();
  await setFinding(ctx, f, { decisionKind: 'action', decisionBy: me.userId, decisionAt: now(), decisionRationale: rationale, decisionUntil: null });
  await findingEvent(ctx, f, sys, 'finding.decided', `${a.code}: azione correttiva, responsabile ${owner.name} entro il ${fmtDay(b.dueDate)}; verificherà la chiusura ${nameOf(w, verifier) ?? 'un auditor'}`, rationale, { ownerId: owner.id, dueDate: b.dueDate, verifierId: verifier });
  await closeTask(ctx, f.decisionTaskId, 'action');
  await syncActionTasks(ctx, u);
  await engagementEvent(ctx, e, 'audit.finding_decided', `Rilievo ${a.code}: azione correttiva`, { rationale });
  return { status: 200 };
}

export async function reviewPertinence(ctx: AuCtx, f: FindingRow, b: { accept: boolean; rationale: string }) {
  const w = await loadWorld(ctx.db, ctx.tenantId);
  const e = engagementOf(w, f);
  const [a] = await ctx.db.select().from(actions).where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, f.id))).for('update');
  if (!f.pertinence || f.pertinence.outcome !== null || !a || a.status !== 'awaiting_decision') throw conflict('FINDING_STATE_CHANGED', 'Non c’è una non pertinenza da valutare');
  const pd = await decideAuditAct(w, ctx.actor, 'finding.review_pertinence', { finding: f });
  if (!pd.allowed) throw forbidden(pd.reason);
  const rationale = b.rationale.trim();
  const reviewed = { ...f.pertinence, outcome: b.accept ? ('confirmed' as const) : ('rejected' as const), reviewedBy: ctx.actor.userId, reviewedAt: now().toISOString(), reviewRationale: rationale, taskId: null };
  await closeTask(ctx, f.pertinence.taskId, b.accept ? 'accepted' : 'rejected');
  if (b.accept) {
    await ctx.db.update(actions).set({ status: 'not_pertinent', decision: 'not_pertinent', updatedAt: now(), rowVersion: a.rowVersion + 1 }).where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id)));
    await setFinding(ctx, f, { pertinence: reviewed, decisionKind: 'not_pertinent', decisionBy: f.pertinence.proposedBy, decisionAt: now(), decisionRationale: f.pertinence.rationale });
    await findingEvent(ctx, f, e.systemId, 'finding.not_pertinent_accepted', `${a.code}: non pertinenza accettata dall’auditor, il rilievo si chiude`, rationale);
  } else {
    const due = f.decisionDueDate && f.decisionDueDate >= auToday() ? f.decisionDueDate : businessDaysFrom(auToday(), 5);
    const t = await makeTask(ctx, {
      category: 'audit_finding_decision',
      title: `Decidere sul rilievo: ${lower(f.title)}`,
      summaryTitle: 'Un rilievo aspetta la tua decisione',
      assigneeId: a.ownerId,
      dueDate: due,
      systemId: e.systemId,
      systemName: sysName(w, e.systemId),
      subjectType: 'audit_finding',
      subjectId: f.id,
      engagementId: e.id,
      allowedActions: [],
      note: `Non pertinenza respinta da ${nameOf(w, ctx.actor.userId)}: ${rationale}`.slice(0, 1000),
    });
    await setFinding(ctx, f, { pertinence: reviewed, decisionTaskId: t.id, decisionDueDate: due });
    await findingEvent(ctx, f, e.systemId, 'finding.not_pertinent_rejected', `${a.code}: non pertinenza respinta, serve un’altra decisione`, rationale);
  }
  await engagementEvent(ctx, e, 'audit.pertinence_reviewed', `Rilievo ${a.code}: non pertinenza ${b.accept ? 'accettata' : 'respinta'}`, { rationale });
  await syncRiskAcceptanceTask(ctx, f.id);
}

/* ---------------------------------------------------------------- passi (agganci del motore) */

export async function engagementOfTask(ctx: EngineCtx, task: TaskRow, lock = true): Promise<EngagementRow> {
  const q = ctx.db.select().from(auditEngagements).where(and(eq(auditEngagements.tenantId, ctx.tenantId), eq(auditEngagements.id, task.subjectId ?? '')));
  const [e] = lock ? await q.for('update') : await q;
  if (!e) throw conflict('STEP_LOCKED', 'Verifica non trovata');
  return e;
}

export async function assertCurrentStep(ctx: EngineCtx, task: TaskRow) {
  const e = await engagementOfTask(ctx, task);
  if (e.stepTaskId !== task.id || `audit_step_${e.status}` !== task.category) throw conflict('STEP_LOCKED', 'La verifica non è più in questo passo');
}

const NEXT: Record<string, string> = { independence: 'criteria', criteria: 'fieldwork', fieldwork: 'reporting', follow_up: 'closed' };
export async function afterStepComplete(ctx: EngineCtx, task: TaskRow) {
  const e = await engagementOfTask(ctx, task);
  const step = task.category.slice('audit_step_'.length);
  await engagementEvent(ctx, e, 'audit.step_completed', `Passo «${STEPS.find(([k]) => k === step)?.[1]}» completato`);
  const cur = await startStep(ctx, { ...e, stepTaskId: null }, NEXT[step] ?? 'closed');
  if (cur.status === 'closed') await engagementEvent(ctx, e, 'audit.engagement_closed', 'Verifica chiusa: ogni rilievo ha una decisione');
}

/* ---------------------------------------------------------------- persone disattivate (osservazione del revisore) */

/** T-194: che cosa serve, per categoria, quando nessuno può prendere un'attività del presidio. */
const NEED_BY_CATEGORY: Record<string, string> = {
  audit_plan: 'nominare un auditor attivo, a cui la proposta del piano passa da sola',
  audit_plan_approval: 'nominare un membro del vertice o un CAIO che non abbia proposto il piano',
  audit_finding_decision: 'nominare un responsabile attivo dell’impiego (non auditor né vertice) o un CAIO',
  audit_pertinence_review: 'nominare un altro auditor attivo che non abbia proposto la non pertinenza',
  audit_independence_assessment: 'nominare un CAIO (o un membro del vertice) che non sia parte verificata e non sia mai stato in squadra',
  audit_evidence_request: 'nominare un responsabile attivo dell’impiego o un CAIO',
  audit_engagement_suspended: 'nominare un CAIO (o un membro del vertice) che non sia parte verificata dell’impiego',
};

async function reassignTask(ctx: EngineCtx, t: TaskRow, to: string, w: World) {
  // T-197: se chi l'aveva è disattivato il passaggio si registra, per restituirgliela quando torna attivo
  // T-200: l'oggetto PRECISO dell'attività, mai il contenitore (la verifica): la singola richiesta di prove, la
  // dichiarazione da valutare, il rilievo, il coinvolgimento, il piano
  const ref =
    t.category === 'audit_evidence_request'
      ? w.requests.find((r) => r.taskId === t.id)?.id ?? null
      : t.category === 'audit_independence_assessment'
        ? (t.resolvesCondition?.startsWith('audit_independence:') ? t.resolvesCondition.slice('audit_independence:'.length) : null)
        : t.subjectType === 'audit_engagement'
          ? null
          : t.subjectId;
  await recordHandoff(ctx.db, ctx.tenantId, t, to, ref);
  await ctx.db.update(tasks).set({ assigneeId: to }).where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, t.id), eq(tasks.status, 'open')));
  await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [to], event: 'task.assigned', title: `Hai un’attività: ${t.title}`, link: { kind: 'task', id: t.id } });
  void w;
}

/**
 * T-197: alla riattivazione un'attività del presidio torna a chi l'aveva solo se oggi è ancora tra gli ammessi, con
 * le stesse regole che scelgono il sostituto (e il punto unico per i blocchi di squadra). Riporta anche i campi del
 * dominio (assegnatario della richiesta di prove, responsabile dell'azione in attesa di decisione, revisore della non
 * pertinenza). L'attività della verifica (passo) non torna: la verifica è passata a un altro auditor.
 */
registerHandoffCheck('assurance', async (tx, actor, tenantId, t, userId) => {
  const w = await loadWorld(tx, tenantId);
  const u = w.userById.get(userId);
  const ctx = { db: tx, tenantId, actor } as unknown as AuCtx;
  if (!u?.active) return { ok: false, why: 'la persona non è attiva' };
  const no = (why: string) => ({ ok: false, why });
  const onSystem = async (systemId: string) => {
    const d = await decideAssignment(tx, tenantId, userId, 'decision', { systemId, field: `tasks.assignee_id(${t.category})`, what: t.title });
    return d.allowed ? null : d.reason;
  };
  const deciderOk = (systemId: string) => (sysOwner(w, systemId) === userId && !['auditor', 'board'].includes(u.role)) || u.role === 'caio';
  switch (t.category) {
    case 'audit_plan':
      return u.role === 'auditor' ? { ok: true, why: 'auditor attivo' } : no('non è più un auditor');
    case 'audit_plan_approval': {
      const p = w.plans.find((x) => x.id === t.subjectId);
      if (!p || !['board', 'caio'].includes(u.role) || partiesInWorld(w, [p.generatedBy, (t as { assessedBy?: string | null }).assessedBy]).has(userId)) return no('non è più ammessa ad approvare il piano');
      return { ok: true, why: 'ammessa ad approvare il piano' };
    }
    case 'audit_finding_decision': {
      const f = w.findings.find((x) => x.id === t.subjectId);
      if (!f) return no('il rilievo non esiste più');
      const e = engagementOf(w, f);
      if (!deciderOk(e.systemId) || isTeam(w, e, userId)) return no('non decide più sui rilievi di questo impiego');
      const why = await onSystem(e.systemId);
      if (why) return no(why);
      return {
        ok: true,
        why: 'decide ancora sui rilievi dell’impiego',
        apply: async () => {
          const a = w.actionById.get(f.id);
          if (a && a.status === 'awaiting_decision' && a.ownerId !== userId) {
            await tx.update(actions).set({ ownerId: userId, updatedAt: now(), rowVersion: a.rowVersion + 1 }).where(and(eq(actions.tenantId, tenantId), eq(actions.id, a.id)));
          }
        },
      };
    }
    case 'audit_pertinence_review': {
      const f = w.findings.find((x) => x.id === t.subjectId);
      if (!f?.pertinence) return no('la valutazione non è più aperta');
      const e = engagementOf(w, f);
      if (u.role !== 'auditor' || partiesInWorld(w, [f.pertinence.proposedBy]).has(userId) || involvementsOf(w, userId, e.systemId).length) return no('non è più ammessa a valutare la non pertinenza');
      return { ok: true, why: 'auditor ammesso', apply: async () => void (await setFinding(ctx, f, { pertinence: { ...f.pertinence!, reviewerId: userId } })) };
    }
    case 'audit_independence_assessment': {
      const e = w.engagements.find((x) => x.id === t.subjectId);
      if (!e) return no('la verifica non esiste più');
      const all = w.declarations.filter((d) => d.engagementId === e.id).map((d) => d.userId);
      return all.some((sub) => independenceAssessorsOf(w, e, sub).some((x) => x.id === userId)) ? { ok: true, why: 'valutatore ammesso' } : no('non è più ammessa a valutare l’indipendenza');
    }
    case 'audit_involvement_confirmation': {
      const x = w.involvements.find((i) => i.id === t.subjectId);
      const target = x ? involvementPending(x) : null;
      if (!x || !target) return no('il coinvolgimento non attende più conferma');
      return involvementConfirmersOf(w, x, target === 'record' ? x.recordedBy : x.revocationRequestedBy).some((c) => c.id === userId) ? { ok: true, why: 'ammessa a confermare' } : no('non è più ammessa a confermare il coinvolgimento');
    }
    case 'audit_engagement_suspended': {
      const e = w.engagements.find((x) => x.id === t.subjectId);
      return e && engagementCancellersOf(w, e).some((c) => c.id === userId) ? { ok: true, why: 'ammessa a decidere sulla verifica sospesa' } : no('non è più ammessa a decidere sulla verifica sospesa');
    }
    case 'audit_evidence_request': {
      const r = w.requests.find((x) => x.taskId === t.id);
      const e = r ? w.engagements.find((x) => x.id === r.engagementId) : undefined;
      if (!r || !e || r.status !== 'open') return no('la richiesta non è più aperta');
      if (!deciderOk(e.systemId) || isTeam(w, e, userId)) return no('non risponde più dell’impiego');
      const why = await onSystem(e.systemId);
      if (why) return no(why);
      return { ok: true, why: 'risponde ancora dell’impiego', apply: async () => void (await tx.update(auditEvidenceRequests).set({ assigneeId: userId }).where(and(eq(auditEvidenceRequests.tenantId, tenantId), eq(auditEvidenceRequests.id, r.id)))) };
    }
    default:
      return no('la verifica è passata a un altro auditor: il passo resta a chi la conduce ora');
  }
});

/**
 * T-200: responsabile e verificatore di un'azione dei rilievi tornano a chi li aveva se l'azione è ancora in corso e
 * ancora del sostituto, e la persona è ancora ammessa: responsabile = chi decide sui rilievi dell'impiego (responsabile
 * dell'impiego non auditor né vertice, o CAIO) senza blocchi di squadra; verificatore = un auditor senza coinvolgimenti
 * sull'impiego, diverso dal responsabile. Ricontrollo dal punto unico.
 */
async function actionFieldCheck(tx: Executor, actor: Principal | null, tenantId: string, h: { objectId: string; field: string; toUserId: string; fromUserId: string }) {
  const w = await loadWorld(tx, tenantId);
  const a = w.actionById.get(h.objectId);
  const u = w.userById.get(h.fromUserId);
  const no = (why: string) => ({ ok: false, why });
  if (!a || !['open', 'declared_done', 'awaiting_decision'].includes(a.status)) return no('l’azione non è più in corso');
  if (!u?.active) return no('la persona non è attiva');
  const cur = h.field === 'owner_id' ? a.ownerId : a.verifierId;
  if (cur !== h.toUserId) return no('il campo è già passato ad altri');
  const f = w.findings.find((x) => x.id === a.id);
  const e = f ? engagementOf(w, f) : null;
  if (!e) return no('il rilievo non esiste più');
  const ctx = { db: tx, tenantId, actor } as unknown as AuCtx;
  const patch: Partial<typeof a> = {};
  if (h.field === 'owner_id') {
    const deciderOk = (sysOwner(w, e.systemId) === u.id && !['auditor', 'board'].includes(u.role)) || u.role === 'caio';
    if (!deciderOk || partiesInWorld(w, [a.verifierId]).has(u.id)) return no('non decide più sui rilievi di questo impiego');
    const d = await decideAssignment(tx, tenantId, u.id, 'operational', { systemId: e.systemId, field: 'actions.owner_id', what: `responsabile di ${a.code}`, origin: 'audit_finding' });
    if (!d.allowed) return no(d.reason);
    patch.ownerId = u.id;
  } else {
    if (u.role !== 'auditor' || partiesInWorld(w, [a.ownerId]).has(u.id) || involvementsOf(w, u.id, e.systemId).length) return no('non è più ammessa a verificare la chiusura (ruolo o coinvolgimenti)');
    patch.verifierId = u.id;
  }
  return {
    ok: true,
    why: 'ancora ammessa',
    label: `${h.field === 'owner_id' ? 'responsabile' : 'verifica della chiusura'} dell’azione «${a.title}»`,
    apply: async () => {
      const [x] = await tx.update(actions).set({ ...patch, updatedAt: now(), rowVersion: a.rowVersion + 1 }).where(and(eq(actions.tenantId, tenantId), eq(actions.id, a.id))).returning();
      await syncActionTasks(ctx, x);
      await findingEvent(ctx, f!, e.systemId, 'finding.assignee_returned', `${a.code}: ${h.field === 'owner_id' ? 'responsabile' : 'verifica della chiusura'} di nuovo a ${u.name} (riattivato; il sostituto non ci aveva lavorato)`, null, patch as Record<string, unknown>);
    },
  };
}
registerFieldHandoffCheck('action.owner_id', (tx, actor, tenantId, h) => actionFieldCheck(tx, actor, tenantId, h));
registerFieldHandoffCheck('action.verifier_id', (tx, actor, tenantId, h) => actionFieldCheck(tx, actor, tenantId, h));

/**
 * Una persona disattivata non decide e non esegue nulla del presidio. Ricalcola chi ha in carico (alla disattivazione
 * e ogni giorno nel giro delle scadenze):
 * - proposta del piano → un altro auditor attivo; approvazione → board, altrimenti CAIO (mai chi propone);
 * - decisione su un rilievo → il responsabile attuale dell'impiego, altrimenti un CAIO (anche il responsabile
 *   dell'azione in attesa di decisione); azione in corso nata da un rilievo → stesso criterio;
 * - verificatore della chiusura → chi conduce se attivo, altrimenti un altro auditor (mai il responsabile dell'azione);
 * - non pertinenza da valutare → chi conduce se attivo, altrimenti un altro auditor (mai chi l'ha proposta);
 * - legami da valutare → il primo valutatore ammesso; richiesta di prove → il responsabile attuale dell'impiego;
 * - chi conduce disattivato prima del rapporto → passa a un altro auditor indipendente; se non c'è, la verifica si
 *   SOSPENDE (T-193: nulla si perde, riprende alla riattivazione o con un nuovo auditor); dopo il rapporto il passo
 *   «Seguito» passa a un altro auditor senza coinvolgimenti;
 * - nessuno ammesso → l'attività resta alla persona e si dichiara «manca chi può farlo» con che cosa serve (T-194).
 * Ogni cambio va nella storia. Ritorna il numero di cambi.
 */
export async function recomputeAssuranceAssignees(ctx: EngineCtx): Promise<number> {
  let w = await loadWorld(ctx.db, ctx.tenantId);
  const active = (id: string | null | undefined) => !!id && !!w.userById.get(id)?.active;
  let n = 0;
  const actx = ctx as AuCtx;
  // 0) T-193: verifiche sospese — riprendono quando chi conduceva torna attivo o c'è un altro auditor indipendente
  for (const e of w.engagements.filter((x) => x.status === 'suspended')) {
    await lockEngagementRow(ctx.db, ctx.tenantId, e.id);
    const leadOk = active(e.leadAuditorId) && independenceStateOf(w, e, e.leadAuditorId) !== 'excluded' && !involvementsOf(w, e.leadAuditorId, e.systemId).length;
    const to = leadOk ? w.userById.get(e.leadAuditorId)! : successorLead(w, e, e.leadAuditorId);
    if (!to) continue;
    await resumeEngagement(actx, e, to.id, leadOk ? `${to.name}, che conduceva, è di nuovo attivo` : `c’è un altro auditor indipendente: ${to.name}`, w);
    w = await loadWorld(ctx.db, ctx.tenantId);
    n++;
  }
  // 1) verifiche con chi conduce disattivato
  for (const e of w.engagements) {
    if (['closed', 'cancelled', 'suspended'].includes(e.status) || active(e.leadAuditorId)) continue;
    await lockEngagementRow(ctx.db, ctx.tenantId, e.id);
    if (!e.reportIssuedAt) {
      // T-189: passa a un altro auditor indipendente; T-193: se non c'è nessuno si SOSPENDE (mai annullata d'ufficio)
      const to = successorLead(w, e, e.leadAuditorId);
      if (to) await handOverLead(actx, e, to.id, `${nameOf(w, e.leadAuditorId)}, che conduceva, è disattivato`, w);
      else await suspendEngagement(actx, e, `${nameOf(w, e.leadAuditorId)}, che conduceva, è disattivato e non c’è un altro auditor indipendente attivo`, w);
      w = await loadWorld(ctx.db, ctx.tenantId);
      n++;
      continue;
    }
    const t = openTask(w, e.stepTaskId);
    const owner = sysOwner(w, e.systemId);
    const to = auditorsOf(w).find((x) => x.id !== owner && involvementsOf(w, x.id, e.systemId).length === 0);
    if (t && to && t.assigneeId !== to.id) {
      await reassignTask(ctx, t, to.id, w);
      await engagementEvent(ctx, e, 'audit.assignee_recomputed', `Seguito dei rilievi affidato a ${to.name}: chi conduceva è disattivato`, { after: { taskId: t.id, assigneeId: to.id } });
      n++;
    }
  }
  w = await loadWorld(ctx.db, ctx.tenantId);
  // 2) attività aperte del presidio con l'assegnatario disattivato
  for (const t of w.openTasks.filter((x) => x.module === 'assurance' && x.assigneeId && !active(x.assigneeId))) {
    let to: string | null = null;
    let where: { plan?: PlanRow; e?: EngagementRow } = {};
    if (t.category === 'audit_plan') {
      const p = w.plans.find((x) => x.id === t.subjectId);
      if (!p) continue;
      to = (active(p.generatedBy) ? p.generatedBy : auditorsOf(w)[0]?.id) ?? null;
      where = { plan: p };
    } else if (t.category === 'audit_plan_approval') {
      const p = w.plans.find((x) => x.id === t.subjectId);
      if (!p) continue;
      to = planApprover(w, t.assessedBy ?? p.generatedBy, p.generatedBy)?.id ?? null;
      if (to === p.generatedBy) to = null;
      where = { plan: p };
    } else if (t.category === 'audit_finding_decision') {
      const f = w.findings.find((x) => x.id === t.subjectId);
      if (!f) continue;
      const e = engagementOf(w, f);
      to = deciderFor(w, e.systemId);
      where = { e };
      const a = w.actionById.get(f.id);
      if (to && a && a.status === 'awaiting_decision' && a.ownerId !== to) {
        await ctx.db.update(actions).set({ ownerId: to, updatedAt: now(), rowVersion: a.rowVersion + 1 }).where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id)));
      }
    } else if (t.category === 'audit_pertinence_review') {
      const f = w.findings.find((x) => x.id === t.subjectId);
      if (!f?.pertinence) continue;
      const e = engagementOf(w, f);
      const proposer = partiesInWorld(w, [f.pertinence.proposedBy]);
      to = active(e.leadAuditorId) && !proposer.has(e.leadAuditorId) ? e.leadAuditorId : auditorsOf(w).find((x) => !proposer.has(x.id))?.id ?? null;
      where = { e };
      if (to) await setFinding(ctx, f, { pertinence: { ...f.pertinence, reviewerId: to } });
    } else if (t.category === 'audit_independence_assessment') {
      const e = w.engagements.find((x) => x.id === t.subjectId);
      const declId = t.resolvesCondition?.startsWith('audit_independence:') ? t.resolvesCondition.slice('audit_independence:'.length) : null;
      const conflictUser = t.resolvesCondition?.startsWith('audit_independence_conflict:') ? t.resolvesCondition.split(':')[2] : null;
      const d = e && declId ? w.declarations.find((x) => x.id === declId) : undefined;
      const subject = d?.userId ?? conflictUser;
      if (!e || !subject) continue;
      to = independenceAssessorsOf(w, e, subject)[0]?.id ?? null;
      where = { e };
    } else if (t.category === 'audit_involvement_confirmation') {
      const x = w.involvements.find((i) => i.id === t.subjectId);
      const target = x ? involvementPending(x) : null;
      if (!x || !target) continue;
      to = involvementConfirmersOf(w, x, target === 'record' ? x.recordedBy : x.revocationRequestedBy)[0]?.id ?? null;
      if (to) {
        await reassignTask(ctx, t, to, w);
        await involvementEvent(ctx as AuCtx, x, 'audit.involvement_confirmer_recomputed', `Conferma del coinvolgimento affidata a ${nameOf(w, to)}: ${nameOf(w, t.assigneeId)} è disattivato`, null, { taskId: t.id, assigneeId: to });
        n++;
      } else {
        const need = `riattivare ${nameOf(w, t.assigneeId)} o nominare un CAIO (o un membro del vertice) che non sia parte verificata dell’impiego`;
        if (await markAssigneeMissing(ctx.db, ctx.tenantId, t.id, nameOf(w, t.assigneeId) ?? 'La persona', need, t.title)) {
          await involvementEvent(ctx as AuCtx, x, 'audit.involvement_confirmer_missing', `Conferma del coinvolgimento: ${nameOf(w, t.assigneeId)} è disattivato e non c’è nessuna persona ammessa (né un CAIO senza conflitti né un membro del vertice). Serve: ${need}`, null, { taskId: t.id, need });
          n++;
        }
      }
      continue;
    } else if (t.category === 'audit_engagement_suspended') {
      const e = w.engagements.find((x) => x.id === t.subjectId);
      if (!e) continue;
      to = engagementCancellersOf(w, e)[0]?.id ?? null;
      where = { e };
    } else if (t.category === 'audit_evidence_request') {
      const r = w.requests.find((x) => x.taskId === t.id);
      const e = r ? w.engagements.find((x) => x.id === r.engagementId) : undefined;
      if (!r || !e) continue;
      to = deciderFor(w, e.systemId);
      where = { e };
      if (to) await ctx.db.update(auditEvidenceRequests).set({ assigneeId: to }).where(and(eq(auditEvidenceRequests.tenantId, ctx.tenantId), eq(auditEvidenceRequests.id, r.id)));
    } else continue;
    if (!to || to === t.assigneeId) {
      // T-194: «manca chi può farlo», con che cosa serve per categoria; chi governa è avvisato (una volta)
      const who = nameOf(w, t.assigneeId) ?? 'La persona';
      const need = `riattivare ${who} o ${NEED_BY_CATEGORY[t.category] ?? 'nominare una persona ammessa a cui affidarla'}`;
      if (!(await markAssigneeMissing(ctx.db, ctx.tenantId, t.id, who, need, t.title))) continue;
      const what = `Attività «${t.title}»: ${who} è disattivato e non c’è nessuna persona ammessa a cui affidarla. Serve: ${need}`;
      if (where.e) await engagementEvent(ctx, where.e, 'audit.assignee_missing', what, { after: { taskId: t.id, need } });
      else if (where.plan) await planEvent(ctx, where.plan, 'audit_plan.assignee_missing', what, { after: { taskId: t.id, need } });
      n++;
      continue;
    }
    await reassignTask(ctx, t, to, w);
    const what = `Attività «${t.title}» affidata a ${nameOf(w, to)}: ${nameOf(w, t.assigneeId)} è disattivato`;
    if (where.e) await engagementEvent(ctx, where.e, 'audit.assignee_recomputed', what, { after: { taskId: t.id, assigneeId: to } });
    else if (where.plan) await planEvent(ctx, where.plan, 'audit_plan.assignee_recomputed', what, { after: { taskId: t.id, assigneeId: to } });
    n++;
  }
  // 3) azioni nate dai rilievi: responsabile in corso e verificatore della chiusura
  for (const a of w.actions.filter((x) => x.originType === 'audit_finding' && ['open', 'declared_done'].includes(x.status))) {
    const f = w.findings.find((x) => x.id === a.id);
    if (!f) continue;
    const e = engagementOf(w, f);
    const patchA: Partial<typeof a> = {};
    if (a.status === 'open' && !active(a.ownerId)) {
      const to = deciderFor(w, e.systemId);
      if (to && to !== a.ownerId) patchA.ownerId = to;
    }
    const ownerId = patchA.ownerId ?? a.ownerId;
    const ownerSide = partiesInWorld(w, [ownerId]);
    if (!active(a.verifierId) || ownerSide.has(a.verifierId!)) {
      const to = active(e.leadAuditorId) && !ownerSide.has(e.leadAuditorId) ? e.leadAuditorId : auditorsOf(w).find((x) => !ownerSide.has(x.id))?.id ?? null;
      if (to !== a.verifierId) patchA.verifierId = to;
    }
    if (!Object.keys(patchA).length) continue;
    // T-200: i campi tolti a una persona disattivata le tornano alla riattivazione, se non lavorati e se ammessa
    if (patchA.ownerId && a.ownerId) await recordFieldHandoff(ctx.db, ctx.tenantId, { objectType: 'action', objectId: a.id, field: 'owner_id', module: 'assurance', fromUserId: a.ownerId, toUserId: patchA.ownerId });
    if (patchA.verifierId && a.verifierId) await recordFieldHandoff(ctx.db, ctx.tenantId, { objectType: 'action', objectId: a.id, field: 'verifier_id', module: 'assurance', fromUserId: a.verifierId, toUserId: patchA.verifierId });
    const [u] = await ctx.db
      .update(actions)
      .set({ ...patchA, updatedAt: now(), rowVersion: a.rowVersion + 1 })
      .where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id)))
      .returning();
    await syncActionTasks(ctx as AuCtx, u);
    await findingEvent(ctx as AuCtx, f, e.systemId, 'finding.assignee_recomputed', `${a.code}: ${patchA.ownerId ? `responsabile ora ${nameOf(w, patchA.ownerId)}` : ''}${patchA.ownerId && 'verifierId' in patchA ? '; ' : ''}${'verifierId' in patchA ? `verifica della chiusura: ${nameOf(w, patchA.verifierId) ?? 'nessun auditor attivo'}` : ''} (persona disattivata)`, null, patchA as Record<string, unknown>);
    n++;
  }
  // 4) T-189: accettazione del rischio che spetta al vertice (si riassegna se chi l'aveva non è più ammesso)
  w = await loadWorld(ctx.db, ctx.tenantId);
  for (const f of w.findings.filter((x) => x.state === 'issued' && w.actionById.get(x.id)?.status === 'awaiting_decision')) await syncRiskAcceptanceTask(ctx, f.id);
  return n;
}

export { coverageSentence, GRADES };
export const engagementPerms = engagementPermissions;
export const teamOf = teamIds;
export const itemsOfPlan = itemsOf;
