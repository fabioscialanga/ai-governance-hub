/**
 * Incidenti (`docs/analisi/09-mvp2/01-incidenti-e-azioni.md`, Parte B). Ogni regola è imposta qui, lato server:
 * segregazione sulle persone, termini dalla politica e dalla gravità al triage, contenimento graduato, analisi delle
 * cause in due testi. Ogni scrittura registra un evento nella stessa transazione (SEC-25).
 */
import { assertCanPropose, lapseIfNoDecider, LAPSE_LABEL, registerLapse } from '../domain/lapse.js';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { aiSystems, tasks, users } from '../db/schema.js';
import { actions, incidentContainments, incidentRcas, incidentRcaVersions, incidents, incidentSeverityRevisions } from '../db/schema-mvp2.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, forbidden, notFound, validationError } from '../errors.js';
import { applyEffects, completeStepFor, startWorkflow, type EngineCtx, type DecisionInput, type TaskRow, cancelWorkflow, registerStandaloneHandler, tenantModeOf } from '../workflow/engine.js';
import { activeModules } from '../domain/modules.js';
import { nextCounter } from '../domain/counters.js';
import { assertAllowed, assignField, decideIncidentAct, pickTaskDecider, type DeciderPick, type IncidentLite, type TaskLike } from '../domain/policy.js';
import { markAssigneeMissing } from '../domain/assignments.js';
import { enqueueNotification, usersWithRoles } from '../notifications/index.js';
import { HOUR, now, romeDay } from '../util/clock.js';
import { userNames } from '../domain/compliance.js';
import { computeSeverity, severityRank, SEVERITY_LABELS } from './severity.js';
import { incidentPolicy, incidentPolicyVersion, LEVEL_LABELS, LEVELS, type Level, type Severity } from './policy.js';
import { closureDue, containmentDue, triageDue } from './due.js';
import { art26_5Status, art73Applies, createObligations, refreshObligations } from './obligations.js';
import { containedLate } from './subject.js';
import { cachedRead } from '../db/read-cache.js';

export type IncidentRow = typeof incidents.$inferSelect;
type SystemRow = typeof aiSystems.$inferSelect;
type Ctx = EngineCtx & { actor: NonNullable<EngineCtx['actor']> };

export const STATUS_LABELS: Record<string, string> = {
  triage: 'Da classificare',
  containing: 'In contenimento',
  contained: 'Contenuto · comunicazioni da verificare',
  analysis: 'Contenuto · cause in analisi',
  actions: 'Azioni correttive in corso',
  closure_check: 'Verifica di chiusura',
  closed: 'Chiuso',
  not_an_incident: 'Non è un incidente',
};
export const FAMILY_LABELS: Record<string, string> = {
  attack: 'Attacco o abuso',
  degradation: 'Peggioramento del sistema o dei dati',
  harmful_outcome: 'Esito dannoso per le persone',
};
export const DETECTED_BY_LABELS: Record<string, string> = {
  control: 'Un controllo',
  monitoring: 'Il monitoraggio',
  user_report: 'Segnalazione di un utente',
  complaint: 'Un reclamo',
  vendor: 'Il fornitore',
  audit: 'Una verifica',
  offensive_test: 'Una prova offensiva',
  other: 'Altro',
};
const GENERIC_WORDS = ['errore umano', 'mancanza di risorse', 'pressione sui tempi', 'disattenzione', 'distrazione', 'carenza di personale'];

/** Chi può essere responsabile di un incidente (`01` §5.2: contenimento e analisi). */
export const INCIDENT_MANAGER_ROLES = new Set(['caio', 'compliance', 'security', 'system_owner']);
const OPEN_AFTER_TRIAGE = new Set(['containing', 'contained', 'analysis', 'actions', 'closure_check']);

// ---------------------------------------------------------------- lettura

export async function getIncident(db: Executor, tenantId: string, id: string, lock = false): Promise<IncidentRow> {
  const q = db.select().from(incidents).where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, id)));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw notFound('Incidente');
  return row;
}

export async function getSystemRow(db: Executor, tenantId: string, id: string): Promise<SystemRow> {
  const s = await cachedRead(db, `system:${tenantId}:${id}`, async () => (await db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, id))))[0] ?? null);
  if (!s) throw notFound('Impiego');
  return { ...s };
}

async function assertActiveUser(db: Executor, tenantId: string, id: string, field: string): Promise<void> {
  const [u] = await db.select({ id: users.id }).from(users).where(and(eq(users.tenantId, tenantId), eq(users.id, id), eq(users.active, true)));
  if (!u) throw validationError('La persona indicata non è un utente attivo della tua organizzazione', { field });
}

export async function assertIncidentsActive(db: Executor, tenantId: string): Promise<void> {
  if (!(await activeModules(db, tenantId)).has('incidents')) {
    throw conflict('MODULE_INACTIVE', 'Il presidio «Incidenti» non è attivo per questa organizzazione: lo attiva il CAIO dalle impostazioni', { module: 'incidents' });
  }
}

/** Persone coinvolte: segnalante, classificatore, responsabile, responsabili di azioni, assegnatari di attività aperte. */
export async function involvement(db: Executor, tenantId: string, inc: IncidentRow, userId: string): Promise<string | null> {
  if (inc.incidentManagerId === userId) return 'manager';
  if (inc.classifierId === userId) return 'classifier';
  if (inc.reporterId === userId) return 'reporter';
  const a = await db
    .select({ id: actions.id })
    .from(actions)
    .where(and(eq(actions.tenantId, tenantId), eq(actions.originType, 'incident'), eq(actions.originId, inc.id), eq(actions.ownerId, userId)))
    .limit(1);
  if (a.length) return 'action_owner';
  const t = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.tenantId, tenantId), eq(tasks.subjectType, 'incident'), eq(tasks.subjectId, inc.id), eq(tasks.assigneeId, userId), eq(tasks.status, 'open')))
    .limit(1);
  if (t.length) return 'assignee';
  return null;
}

export type Access = { visible: boolean; full: boolean; seeReporter: boolean; myRole: string | null; inList: boolean };

/** Chi vede che cosa (`01` §5.2), calcolato sul server. */
export async function incidentAccess(db: Executor, p: { userId: string; role: string; tenantId: string }, inc: IncidentRow, system: Pick<SystemRow, 'ownerId'>): Promise<Access> {
  const inv = await involvement(db, p.tenantId, inc, p.userId);
  const ownSystem = system.ownerId === p.userId;
  const myRole = inv ?? (ownSystem ? 'system_owner' : null);
  const seeReporter = p.role === 'caio' || p.role === 'compliance' || inc.incidentManagerId === p.userId;
  if (['caio', 'compliance', 'security', 'auditor'].includes(p.role)) return { visible: true, full: true, seeReporter, myRole, inList: true };
  if (p.role === 'board') {
    const high = inc.severity === 's1' || inc.severity === 's2';
    return { visible: high, full: false, seeReporter: false, myRole, inList: high };
  }
  if (ownSystem || inv) return { visible: true, full: ownSystem || inv === 'manager' || inv === 'reporter', seeReporter, myRole, inList: true };
  // audit-0.10.3 (voce 25): elenco e dettaglio con la stessa regola — chi non è coinvolto (né responsabile dell'impiego)
  // non vede l'incidente nemmeno in elenco (prima vedeva una sintesi che poi non si apriva: 404)
  return { visible: false, full: false, seeReporter: false, myRole: null, inList: false };
}

// ---------------------------------------------------------------- segnalazione

export type ReportInput = {
  systemId: string;
  title: string;
  whatHappened: string;
  detectedAt: string;
  detectedBy: string;
  urgencyHint: 'yes' | 'no' | 'unknown';
  firstEffectAt?: string;
  firstEffectEstimated?: boolean;
  becameAwareAt?: string;
};

function instant(v: string | undefined, field: string): Date | null {
  if (v === undefined || v === null) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw validationError('Data e ora non valide', { field });
  return d;
}

export async function reportIncident(ctx: Ctx, input: ReportInput, opts: { code?: string; workflowId?: string } = {}) {
  await assertIncidentsActive(ctx.db, ctx.tenantId);
  const [system] = await ctx.db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, input.systemId)));
  if (!system) throw validationError('Il sistema indicato non esiste nella tua organizzazione', { field: 'systemId' });
  const t = now();
  const detectedAt = instant(input.detectedAt, 'detectedAt')!;
  const firstEffectAt = instant(input.firstEffectAt, 'firstEffectAt');
  const becameAwareAt = instant(input.becameAwareAt, 'becameAwareAt') ?? detectedAt;
  if (detectedAt.getTime() > t.getTime()) throw validationError('«Quando ve ne siete accorti» non può essere nel futuro', { field: 'detectedAt' });
  if (firstEffectAt && firstEffectAt.getTime() > detectedAt.getTime()) throw validationError('L’inizio del problema non può essere successivo al momento in cui ve ne siete accorti', { field: 'firstEffectAt' });
  if (becameAwareAt.getTime() < detectedAt.getTime()) throw validationError('La conoscenza da parte dell’organizzazione non può precedere la rilevazione', { field: 'becameAwareAt' });
  if (becameAwareAt.getTime() > t.getTime()) throw validationError('La data di conoscenza non può essere nel futuro', { field: 'becameAwareAt' });
  const policy = await incidentPolicy(ctx.db, ctx.tenantId);
  const year = Number(romeDay(t).slice(0, 4));
  const code = opts.code ?? `INC-${year}-${String(await nextCounter(ctx.db, ctx.tenantId, 'incident', year)).padStart(3, '0')}`;
  const art = await art26_5Status(ctx.db, ctx.tenantId, system);
  const [inc] = await ctx.db
    .insert(incidents)
    .values({
      tenantId: ctx.tenantId,
      code,
      systemId: system.id,
      title: input.title,
      whatHappened: input.whatHappened,
      detectedBy: input.detectedBy,
      reporterId: ctx.actor.userId,
      firstEffectAt,
      firstEffectEstimated: input.firstEffectEstimated ?? false,
      detectedAt,
      becameAwareAt,
      reportedAt: t,
      urgencyHint: input.urgencyHint,
      art26_5Relevant: art.relevant,
      art26_5InForce: art.inForce,
      art26_5InForceFrom: art.inForceFrom,
      policyVersion: policy.version,
      triageDueAt: triageDue(policy.content, t, input.urgencyHint),
      status: 'triage',
      createdAt: t,
      updatedAt: t,
    })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'incident.reported',
    entityType: 'incident',
    entityId: inc.id,
    systemId: system.id,
    // niente testo della segnalazione nel riepilogo (può contenere dati personali)
    summary: `Segnalato ${inc.code} su ${system.name}`,
    after: { code: inc.code, detectedBy: inc.detectedBy, urgencyHint: inc.urgencyHint, detectedAt: detectedAt.toISOString(), triageDueAt: inc.triageDueAt?.toISOString() },
  });
  // T-106: il percorso lo avvia «il sistema», non chi segnala: gli eventi di avvio non rivelano il segnalante
  const inst = await startWorkflow({ ...ctx, actor: null }, { key: 'incident', systemId: system.id, subjectType: 'incident', subjectId: inc.id, rationale: `Segnalazione ${inc.code}`, id: opts.workflowId });
  await ctx.db.update(incidents).set({ workflowInstanceId: inst.id }).where(and(eq(incidents.tenantId, ctx.tenantId), eq(incidents.id, inc.id)));
  return { incident: { ...inc, workflowInstanceId: inst.id }, workflowId: inst.id };
}

// ---------------------------------------------------------------- classificazione

export type TriageInput = {
  family: string;
  harmLevel: number;
  extent: number;
  reversibility: number;
  seriousIncidentCandidate: string;
  personalDataBreach: string;
  breachHighRisk?: string;
  art26_5Risk?: string;
  incidentManagerId: string;
  vendorInvolved?: boolean;
  firstEffectAt?: string;
  firstEffectEstimated?: boolean;
  rationale: string;
};


export async function triageIncident(ctx: Ctx, id: string, input: TriageInput) {
  await assertIncidentsActive(ctx.db, ctx.tenantId);
  const inc = await getIncident(ctx.db, ctx.tenantId, id, true);
  const system = await getSystemRow(ctx.db, ctx.tenantId, inc.systemId);
  // SoD-INC-1: chi gestisce il sistema propone, non classifica (punto unico; controllato per primo: il tentativo è registrato)
  assertAllowed(await decideIncidentAct(ctx.db, ctx.tenantId, ctx.actor, lite(inc), { act: 'triage' }));
  if (inc.status !== 'triage') throw conflict('INCIDENT_STATE_CHANGED', `${inc.code} non è più da classificare (stato: ${STATUS_LABELS[inc.status] ?? inc.status})`);
  await assertActiveUser(ctx.db, ctx.tenantId, input.incidentManagerId, 'incidentManagerId');
  // T-192 (SoD-AUD-6/7): mai un auditor; mai chi è nella squadra di una verifica aperta o pianificata sull'impiego
  await assignField(ctx.db, ctx.tenantId, 'routes/incidents.ts#triageBody.incidentManagerId', input.incidentManagerId, { systemId: inc.systemId });
  const [mgr] = await ctx.db.select({ role: users.role }).from(users).where(and(eq(users.tenantId, ctx.tenantId), eq(users.id, input.incidentManagerId)));
  if (!INCIDENT_MANAGER_ROLES.has(mgr.role)) {
    throw validationError('Gestiscono un incidente il CAIO, Compliance, Security o un responsabile di sistema: scegli un’altra persona', { field: 'incidentManagerId' });
  }
  if (input.personalDataBreach === 'yes' && !input.breachHighRisk) throw validationError('Con una violazione di dati personali indica se c’è un rischio elevato per le persone', { field: 'breachHighRisk' });
  if (input.personalDataBreach !== 'yes' && input.breachHighRisk !== undefined) throw validationError('«Rischio elevato» si indica solo con una violazione di dati personali', { field: 'breachHighRisk' });
  if (inc.art26_5InForce && !input.art26_5Risk) throw validationError('Per questo sistema ad alto rischio indica se c’è un rischio anche nell’uso conforme alle istruzioni (art. 26(5))', { field: 'art26_5Risk' });
  if (!inc.art26_5InForce && input.art26_5Risk !== undefined) throw validationError('La domanda sull’art. 26(5) non riguarda questo sistema', { field: 'art26_5Risk' });
  const firstEffectAt = input.firstEffectAt !== undefined ? instant(input.firstEffectAt, 'firstEffectAt') : inc.firstEffectAt;
  if (firstEffectAt && firstEffectAt.getTime() > inc.detectedAt.getTime()) throw validationError('L’inizio del problema non può essere successivo alla rilevazione', { field: 'firstEffectAt' });

  const { severity, explanation } = computeSeverity(input, input);
  const policy = await incidentPolicyVersion(ctx.db, ctx.tenantId, inc.policyVersion);
  const t = now();
  const [updated] = await ctx.db
    .update(incidents)
    .set({
      family: input.family,
      harmLevel: input.harmLevel,
      extent: input.extent,
      reversibility: input.reversibility,
      severity,
      severityAtTriage: severity,
      seriousIncidentCandidate: input.seriousIncidentCandidate,
      personalDataBreach: input.personalDataBreach,
      breachHighRisk: input.breachHighRisk ?? null,
      art26_5Risk: input.art26_5Risk ?? null,
      vendorInvolved: input.vendorInvolved ?? null,
      firstEffectAt,
      firstEffectEstimated: input.firstEffectEstimated ?? inc.firstEffectEstimated,
      classifierId: ctx.actor.userId,
      incidentManagerId: input.incidentManagerId,
      triagedAt: t,
      triageRationale: input.rationale,
      containmentDueAt: containmentDue(policy, inc.detectedAt, severity),
      closureDueAt: closureDue(policy, inc.detectedAt, severity),
      updatedAt: t,
      rowVersion: inc.rowVersion + 1,
    })
    .where(and(eq(incidents.tenantId, ctx.tenantId), eq(incidents.id, inc.id)))
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'incident.classified',
    entityType: 'incident',
    entityId: inc.id,
    systemId: system.id,
    summary: `${inc.code} classificato: ${explanation}`,
    rationale: input.rationale,
    before: { status: 'triage', severity: null },
    after: {
      severity,
      dims: { harmLevel: input.harmLevel, extent: input.extent, reversibility: input.reversibility },
      seriousIncidentCandidate: input.seriousIncidentCandidate,
      personalDataBreach: input.personalDataBreach,
      art26_5Risk: input.art26_5Risk ?? null,
      incidentManagerId: input.incidentManagerId,
      containmentDueAt: updated.containmentDueAt?.toISOString() ?? null,
      closureDueAt: updated.closureDueAt?.toISOString() ?? null,
    },
  });
  const names = await userNames(ctx.db, ctx.tenantId);
  const obligations = await createObligations(ctx.db, ctx.tenantId, ctx.actor, updated, system, policy, names.get(ctx.actor.userId) ?? ctx.actor.name);
  // T-109 (stesso schema): una proposta «non è un incidente» ancora aperta decade con la classificazione
  const stale = await ctx.db
    .update(tasks)
    .set({ status: 'cancelled', outcome: 'superseded', completedAt: now() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.subjectId, inc.id), eq(tasks.category, 'incident_not_incident'), eq(tasks.status, 'open')))
    .returning({ id: tasks.id });
  if (stale.length) {
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'incident.not_incident_superseded',
      entityType: 'incident',
      entityId: inc.id,
      systemId: inc.systemId,
      summary: `${inc.code}: decaduta la proposta «non è un incidente», l’incidente è stato classificato`,
      after: { taskIds: stale.map((s) => s.id) },
    });
  }
  if (inc.workflowInstanceId) await completeStepFor(ctx, inc.workflowInstanceId, 'triage', input.rationale);
  return { incident: await getIncident(ctx.db, ctx.tenantId, id), obligations };
}

// ---------------------------------------------------------------- revisione della gravità

/** T-109: le richieste di gravità più bassa ancora in attesa decadono quando la gravità o la base cambiano. */
async function supersedePendingRevisions(ctx: EngineCtx, inc: IncidentRow, reason: string): Promise<void> {
  const pending = await ctx.db
    .select()
    .from(incidentSeverityRevisions)
    .where(and(eq(incidentSeverityRevisions.tenantId, ctx.tenantId), eq(incidentSeverityRevisions.incidentId, inc.id), eq(incidentSeverityRevisions.status, 'pending_authorisation')))
    .for('update');
  for (const r of pending) {
    await ctx.db.update(incidentSeverityRevisions).set({ status: 'superseded' }).where(and(eq(incidentSeverityRevisions.tenantId, ctx.tenantId), eq(incidentSeverityRevisions.id, r.id)));
    if (r.taskId) {
      await ctx.db
        .update(tasks)
        .set({ status: 'cancelled', outcome: 'superseded', completedAt: now() })
        .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, r.taskId), eq(tasks.status, 'open')));
    }
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'incident.severity_downgrade_superseded',
      entityType: 'incident',
      entityId: inc.id,
      systemId: inc.systemId,
      summary: `${inc.code}: decaduta la richiesta di abbassare la gravità da ${r.fromSeverity.toUpperCase()} a ${r.toSeverity.toUpperCase()} (${reason})`,
      before: { status: 'pending_authorisation', revisionId: r.id },
      after: { status: 'superseded' },
    });
  }
}

/** T-116: a presidio spento nessuna decisione riduce la tutela di un incidente (l'aumento resta possibile). */
async function assertNoReductionWhileInactive(ctx: EngineCtx, what: string): Promise<void> {
  if (!(await activeModules(ctx.db, ctx.tenantId)).has('incidents')) {
    throw conflict('MODULE_INACTIVE', `Il presidio «Incidenti» è spento: ${what} non si può decidere finché non viene riattivato`, { module: 'incidents' });
  }
}

export async function reviseSeverity(
  ctx: Ctx,
  id: string,
  input: { harmLevel: number; extent: number; reversibility: number; seriousIncidentCandidate?: string; personalDataBreach?: string; rationale: string },
) {
  await assertIncidentsActive(ctx.db, ctx.tenantId);
  const inc = await getIncident(ctx.db, ctx.tenantId, id, true);
  if (!OPEN_AFTER_TRIAGE.has(inc.status) || !inc.severity) throw conflict('INCIDENT_STATE_CHANGED', `La gravità di ${inc.code} si rivede dopo la classificazione e prima della chiusura`);
  assertAllowed(await decideIncidentAct(ctx.db, ctx.tenantId, ctx.actor, lite(inc), { act: 'severity.revise' }));
  const system = await getSystemRow(ctx.db, ctx.tenantId, inc.systemId);
  const legal = {
    seriousIncidentCandidate: input.seriousIncidentCandidate ?? inc.seriousIncidentCandidate,
    personalDataBreach: input.personalDataBreach ?? inc.personalDataBreach,
    art26_5Risk: inc.art26_5Risk,
  };
  const { severity: to } = computeSeverity(input, legal);
  const from = inc.severity as Severity;
  const dimsBefore = { harmLevel: inc.harmLevel, extent: inc.extent, reversibility: inc.reversibility, seriousIncidentCandidate: inc.seriousIncidentCandidate, personalDataBreach: inc.personalDataBreach };
  const dimsAfter = { harmLevel: input.harmLevel, extent: input.extent, reversibility: input.reversibility, ...legal };
  const lower = severityRank(to) < severityRank(from);
  // T-109: ogni nuova revisione cambia la base delle richieste in attesa, che decadono (con evento e attività annullata)
  await supersedePendingRevisions(ctx, inc, 'è stata chiesta una nuova revisione della gravità');
  const [rev] = await ctx.db
    .insert(incidentSeverityRevisions)
    .values({
      tenantId: ctx.tenantId,
      incidentId: inc.id,
      fromSeverity: from,
      toSeverity: to,
      dimsBefore,
      dimsAfter,
      rationale: input.rationale,
      requestedBy: ctx.actor.userId,
      status: lower ? 'pending_authorisation' : 'applied',
      createdAt: now(),
    })
    .returning();
  if (!lower) {
    await applySeverityRevision(ctx, inc, system, rev);
    return { status: 200 as const, revision: rev, incident: await getIncident(ctx.db, ctx.tenantId, id) };
  }
  // SoD-INC-2: una gravità più bassa la autorizza il livello superiore, persona diversa dal richiedente; T-202: mai una
  // parte in causa (responsabile dell'impiego, chi ha segnalato): poi chi governa, poi il vertice (punto unico)
  // T-206: il livello (CAIO chiede → vertice o Compliance; altri → CAIO) lo calcola l'unica regola, fissato alla nascita
  const like = taskLike('severity_downgrade', inc, `severity_revision:${rev.id}`, ctx.actor.userId);
  const pick = await pickTaskDecider(ctx.db, ctx.tenantId, like);
  // T-207: niente riproposte senza decisore né oltre il tetto (la richiesta e la revisione si annullano con la transazione)
  await assertCanPropose(ctx, like, pick);
  const task = await createDecisionTask(ctx, inc, {
    category: 'severity_downgrade',
    title: `Autorizzare la gravità più bassa per l’incidente «${inc.title}» (${SEVERITY_LABELS[from]} → ${SEVERITY_LABELS[to]})`,
    assigneeId: pick.userId,
    pick,
    allowedActions: ['approve', 'reject'],
    assessedBy: ctx.actor.userId,
    resolves: `severity_revision:${rev.id}`,
    dueAt: new Date(now().getTime() + 24 * HOUR),
    consequence: 'Se non decidi, resta la gravità più alta e i suoi termini.',
  });
  await ctx.db.update(incidentSeverityRevisions).set({ taskId: task.id }).where(and(eq(incidentSeverityRevisions.tenantId, ctx.tenantId), eq(incidentSeverityRevisions.id, rev.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'incident.severity_downgrade_requested',
    entityType: 'incident',
    entityId: inc.id,
    systemId: inc.systemId,
    summary: `${inc.code}: chiesto di abbassare la gravità da ${from.toUpperCase()} a ${to.toUpperCase()}`,
    rationale: input.rationale,
    before: { severity: from },
    after: { severity: to, taskId: task.id },
  });
  // T-205: nessuno ammesso a decidere → la richiesta decade subito (termini in ore), resta la gravità più alta
  if (await lapseIfNoDecider(ctx, task, pick.why)) {
    const [r2] = await ctx.db.select().from(incidentSeverityRevisions).where(and(eq(incidentSeverityRevisions.tenantId, ctx.tenantId), eq(incidentSeverityRevisions.id, rev.id)));
    return { status: 202 as const, revision: r2, taskId: task.id, lapsed: true as const, lapseOutcome: LAPSE_LABEL };
  }
  return { status: 202 as const, revision: { ...rev, taskId: task.id }, taskId: task.id };
}

async function applySeverityRevision(ctx: EngineCtx, inc: IncidentRow, system: SystemRow, rev: typeof incidentSeverityRevisions.$inferSelect) {
  const d = rev.dimsAfter as Record<string, unknown>;
  const [updated] = await ctx.db
    .update(incidents)
    .set({
      harmLevel: Number(d.harmLevel),
      extent: Number(d.extent),
      reversibility: Number(d.reversibility),
      seriousIncidentCandidate: (d.seriousIncidentCandidate as string) ?? inc.seriousIncidentCandidate,
      personalDataBreach: (d.personalDataBreach as string) ?? inc.personalDataBreach,
      severity: rev.toSeverity,
      // i termini restano quelli della gravità al triage: abbassare la gravità non sposta le scadenze
      updatedAt: now(),
      rowVersion: inc.rowVersion + 1,
    })
    .where(and(eq(incidents.tenantId, ctx.tenantId), eq(incidents.id, inc.id)))
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'incident.severity_revised',
    entityType: 'incident',
    entityId: inc.id,
    systemId: inc.systemId,
    summary: `${inc.code}: gravità ${rev.fromSeverity.toUpperCase()} → ${rev.toSeverity.toUpperCase()} (i termini restano quelli del triage)`,
    rationale: rev.rationale,
    before: { severity: rev.fromSeverity, ...(rev.dimsBefore as object) },
    after: { severity: rev.toSeverity, ...(rev.dimsAfter as object) },
  });
  if (severityRank(rev.toSeverity) > severityRank(rev.fromSeverity) && (rev.toSeverity === 's1' || rev.toSeverity === 's2')) {
    const caio = await usersWithRoles(ctx.db, ctx.tenantId, ['caio']);
    const board = rev.toSeverity === 's1' ? await usersWithRoles(ctx.db, ctx.tenantId, ['board']) : [];
    await enqueueNotification(ctx.db, ctx.tenantId, { userIds: caio, event: 'incident.escalated', title: `Incidente grave da seguire: «${inc.title}» · ${system.name}`, urgent: true, link: { kind: 'incident', id: inc.id } });
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'incident.escalated', entityType: 'incident', entityId: inc.id, systemId: inc.systemId, summary: `${inc.code}: gravità salita a ${rev.toSeverity.toUpperCase()}, informato il CAIO`, after: { to: caio } });
    if (board.length) {
      await enqueueNotification(ctx.db, ctx.tenantId, { userIds: board, event: 'incident.board_information', title: `Informazione al vertice: «${inc.title}» · ${system.name}`, link: { kind: 'incident', id: inc.id } });
      await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'incident.board_information', entityType: 'incident', entityId: inc.id, systemId: inc.systemId, summary: `${inc.code}: informato il board`, after: { to: board } });
    }
  }
  if (d.seriousIncidentCandidate !== undefined || d.personalDataBreach !== undefined) {
    const policy = await incidentPolicyVersion(ctx.db, ctx.tenantId, inc.policyVersion);
    const names = await userNames(ctx.db, ctx.tenantId);
    await refreshObligations(ctx.db, ctx.tenantId, ctx.actor, updated, system, policy, names.get(inc.classifierId ?? '') ?? 'classificatore');
  }
}

// ---------------------------------------------------------------- attività di decisione fuori percorso

/** Forma minima dell'incidente per il punto unico. */
export const lite = (inc: IncidentRow): IncidentLite => ({ id: inc.id, systemId: inc.systemId, incidentManagerId: inc.incidentManagerId, classifierId: inc.classifierId });
/** L'attività di decisione prima di crearla: chi la riceve si sceglie con la stessa regola che controlla chi la esegue. */
export const taskLike = (category: string, inc: IncidentRow, resolves: string, assessedBy: string | null): TaskLike => ({
  category,
  subjectType: 'incident',
  subjectId: inc.id,
  resolvesCondition: resolves,
  assessedBy,
  requestedBy: assessedBy,
  systemId: inc.systemId,
});

export async function createDecisionTask(
  ctx: EngineCtx,
  inc: IncidentRow,
  o: {
    category: string;
    title: string;
    assigneeId: string | null;
    allowedActions: string[];
    assessedBy: string | null;
    resolves: string;
    dueAt: Date | null;
    consequence?: string;
    kind?: 'decision' | 'action';
    subject?: { type: string; id: string };
    module?: string;
    /** T-202: scelta dal punto unico; senza nessuno ammesso l'attività dichiara «manca chi può farlo» con che cosa serve */
    pick?: DeciderPick;
  },
): Promise<TaskRow> {
  const [system] = await ctx.db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, inc.systemId)));
  const [t] = await ctx.db
    .insert(tasks)
    .values({
      tenantId: ctx.tenantId,
      systemId: inc.systemId,
      kind: o.kind ?? 'decision',
      category: o.category,
      module: o.module ?? 'incidents',
      title: o.title,
      contextLabel: system?.name ? `Incidente · ${system.name}` : 'Incidente',
      consequenceIfIgnored: o.consequence ?? null,
      dueDate: o.dueAt ? romeDay(o.dueAt) : null,
      dueAt: o.dueAt,
      escalation: o.dueAt && o.dueAt.getTime() - now().getTime() <= 48 * HOUR ? 'hourly' : 'default',
      assigneeId: o.assigneeId,
      requestedBy: ctx.actor?.userId ?? null,
      allowedActions: o.kind === 'action' ? null : o.allowedActions,
      gate: o.kind === 'action' ? null : [{ key: 'segregation', type: 'segregation_of_duties', label: 'Chi decide è una persona diversa da chi ha proposto' }],
      assessedBy: o.assessedBy,
      resolvesCondition: o.resolves,
      subjectType: o.subject?.type ?? 'incident',
      subjectId: o.subject?.id ?? inc.id,
      note: o.assigneeId ? null : 'Nessuna persona ammessa disponibile: serve un approvatore diverso da chi ha proposto.',
      facts: o.pick?.boardFallback ? [{ label: 'Decide il vertice come riserva', value: `Nessuna persona ordinaria ammessa: ${o.pick.why ?? ''}`.slice(0, 500) }] : undefined,
      deciderRoles: o.pick?.roles ? [...o.pick.roles] : null,
      createdAt: now(),
    })
    .returning();
  if (!o.assigneeId && o.pick?.need) await markAssigneeMissing(ctx.db, ctx.tenantId, t.id, '', o.pick.need, o.title, `Nessuna persona ammessa: ${o.pick.why ?? 'nessuno disponibile'}`);
  if (o.assigneeId) {
    await enqueueNotification(ctx.db, ctx.tenantId, {
      userIds: [o.assigneeId],
      event: 'task.assigned',
      title: `Hai un'attività: ${o.title}`,
      urgent: !!o.dueAt && o.dueAt.getTime() - now().getTime() < 24 * HOUR,
      link: { kind: 'task', id: t.id },
    });
  }
  return t;
}

// ---------------------------------------------------------------- «non è un incidente»

export async function proposeNotIncident(ctx: Ctx, id: string, rationale: string) {
  await assertIncidentsActive(ctx.db, ctx.tenantId);
  const inc = await getIncident(ctx.db, ctx.tenantId, id, true);
  const system = await getSystemRow(ctx.db, ctx.tenantId, inc.systemId);
  assertAllowed(await decideIncidentAct(ctx.db, ctx.tenantId, ctx.actor, lite(inc), { act: 'not_incident.propose' }));
  if (inc.status !== 'triage') throw conflict('INCIDENT_STATE_CHANGED', '«Non è un incidente» si propone solo durante la classificazione');
  const open = await ctx.db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.subjectId, inc.id), eq(tasks.category, 'incident_not_incident'), eq(tasks.status, 'open')));
  if (open.length) throw conflict('INCIDENT_STATE_CHANGED', 'C’è già una proposta «non è un incidente» in attesa di conferma', { taskId: open[0].id });
  await ctx.db
    .update(incidents)
    .set({ notIncidentRationale: rationale, notIncidentProposedBy: ctx.actor.userId, updatedAt: now() })
    .where(and(eq(incidents.tenantId, ctx.tenantId), eq(incidents.id, inc.id)));
  // T-202: conferma chi non è parte in causa (responsabile dell'impiego, chi ha segnalato, chi propone), dal punto unico
  const like = taskLike('incident_not_incident', inc, `incident:${inc.id}`, ctx.actor.userId);
  const pick = await pickTaskDecider(ctx.db, ctx.tenantId, like);
  await assertCanPropose(ctx, like, pick); // T-207
  const task = await createDecisionTask(ctx, inc, {
    category: 'incident_not_incident',
    title: `Confermare che «${inc.title}» non è un incidente`,
    assigneeId: pick.userId,
    pick,
    allowedActions: ['approve', 'reject'],
    assessedBy: ctx.actor.userId,
    resolves: `incident:${inc.id}`,
    dueAt: new Date(now().getTime() + 24 * HOUR),
    consequence: 'Se non decidi, la classificazione resta aperta e il suo termine continua a correre.',
  });
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'incident.not_incident_proposed',
    entityType: 'incident',
    entityId: inc.id,
    systemId: inc.systemId,
    summary: `${inc.code}: proposto «non è un incidente», in attesa di conferma`,
    rationale,
    after: { taskId: task.id },
  });
  // T-205: nessuno ammesso a confermarla → la proposta decade subito, l'incidente resta tale e si classifica
  if (await lapseIfNoDecider(ctx, task, pick.why)) return { taskId: task.id, lapsed: true as const, lapseOutcome: LAPSE_LABEL };
  return { taskId: task.id };
}

// ---------------------------------------------------------------- contenimento

export type ContainmentInput = { level: Level; description: string; proportionalityRationale: string; appliedAt: string; urgent?: boolean; preservationConfirmed?: boolean };
const STRONG = new Set(['c3', 'c4', 'c5']);

export async function addContainment(ctx: Ctx, id: string, input: ContainmentInput) {
  await assertIncidentsActive(ctx.db, ctx.tenantId);
  const inc = await getIncident(ctx.db, ctx.tenantId, id, true);
  if (!['containing', 'contained', 'analysis', 'actions'].includes(inc.status)) {
    throw conflict('INCIDENT_STATE_CHANGED', inc.status === 'triage' ? `Prima va classificato ${inc.code}` : `${inc.code} non accetta nuove misure (stato: ${STATUS_LABELS[inc.status] ?? inc.status})`);
  }
  assertAllowed(await decideIncidentAct(ctx.db, ctx.tenantId, ctx.actor, lite(inc), { act: 'containment.add' }));
  const sev = inc.severity as Severity;
  if (input.level === 'none' && sev !== 's4') throw validationError('«Nessuna misura» è ammessa solo per un incidente S4', { field: 'level' });
  if (inc.art26_5Risk === 'yes' && input.level !== 'c4') {
    throw conflict('ART26_5_SUSPENSION_REQUIRED', 'Hai indicato un rischio anche nell’uso conforme (art. 26(5)): l’unica misura ammessa è sospendere l’uso e informare il fornitore');
  }
  const urgent = ctx.actor.role !== 'caio' && STRONG.has(input.level);
  if (urgent && !input.urgent) {
    throw forbidden('Le misure da «Funzione disattivata» in su le dispone il CAIO; in urgenza puoi disporle tu indicando «È urgente»: il CAIO le ratifica entro 24 ore');
  }
  const system = await getSystemRow(ctx.db, ctx.tenantId, inc.systemId);
  const serious = inc.seriousIncidentCandidate === 'yes' || inc.seriousIncidentCandidate === 'to_assess';
  if ((input.level === 'c3' || input.level === 'c5') && serious && (await art73Applies(ctx.db, ctx.tenantId, system)) && input.preservationConfirmed !== true) {
    throw conflict('PRESERVATION_REQUIRED', 'Prima di modificare il sistema conserva log e configurazione (art. 73 AI Act): conferma la conservazione');
  }
  const appliedAt = instant(input.appliedAt, 'appliedAt')!;
  if (appliedAt.getTime() > now().getTime()) throw validationError('La misura non può essere applicata nel futuro', { field: 'appliedAt' });
  if (appliedAt.getTime() < inc.detectedAt.getTime()) throw validationError('La misura non può precedere la rilevazione', { field: 'appliedAt' });
  const [c] = await ctx.db
    .insert(incidentContainments)
    .values({
      tenantId: ctx.tenantId,
      incidentId: inc.id,
      level: input.level,
      description: input.description,
      proportionalityRationale: input.proportionalityRationale,
      appliedAt,
      decidedBy: ctx.actor.userId,
      urgent,
      preservationConfirmed: input.preservationConfirmed ?? null,
      systemStatusBefore: input.level === 'c4' ? system.lifecycleStatus : null,
      createdAt: now(),
    })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'incident.containment_applied',
    entityType: 'incident',
    entityId: inc.id,
    systemId: inc.systemId,
    summary: `${inc.code}: misura «${LEVEL_LABELS[input.level]}» applicata${urgent ? ' in urgenza (ratifica del CAIO entro 24 ore)' : ''}`,
    rationale: input.proportionalityRationale,
    after: { containmentId: c.id, level: input.level, appliedAt: appliedAt.toISOString(), urgent },
  });
  // effetti sull'impiego: C4 sospende l'uso, C2 restringe l'ambito (eventi sulla scheda)
  if (input.level === 'c4' && system.lifecycleStatus !== 'suspended') {
    await applyEffects(ctx, system.id, [{ type: 'set_system', fields: { lifecycleStatus: 'suspended' } }], {}, { rationale: input.proportionalityRationale, conditions: [] }, `misura di contenimento di ${inc.code}`);
  } else if (input.level === 'c2') {
    await applyEffects(ctx, system.id, [{ type: 'set_system', fields: { scopeRestriction: input.description.slice(0, 500) } }], {}, { rationale: input.proportionalityRationale, conditions: [] }, `misura di contenimento di ${inc.code}`);
  }
  if (urgent) {
    // T-202: ratifica (o revoca) chi non è parte in causa: CAIO senza legami con l'impiego, poi il vertice (punto unico)
    const pick = await pickTaskDecider(ctx.db, ctx.tenantId, taskLike('containment_ratification', inc, `containment:${c.id}`, ctx.actor.userId));
    const rt = await createDecisionTask(ctx, inc, {
      category: 'containment_ratification',
      title: `Ratificare la misura urgente «${LEVEL_LABELS[input.level]}» sull’incidente «${inc.title}»`,
      assigneeId: pick.userId,
      pick,
      allowedActions: ['approve', 'restrict_scope', 'reject'],
      assessedBy: ctx.actor.userId,
      resolves: `containment:${c.id}`,
      dueAt: new Date(appliedAt.getTime() + 24 * HOUR),
      consequence: 'Se non decidi entro 24 ore, la misura resta senza ratifica e l’incidente sale di livello.',
    });
    // T-205: nessuno ammesso a revocarla o alleggerirla → la misura resta in vigore
    await lapseIfNoDecider(ctx, rt, pick.why);
  }
  const policy = await incidentPolicyVersion(ctx.db, ctx.tenantId, inc.policyVersion);
  if (sev && policy.containmentSecondPerson[sev] && input.level !== 'none') {
    const pick = await pickTaskDecider(ctx.db, ctx.tenantId, taskLike('containment_confirmation', inc, `containment:${c.id}`, ctx.actor.userId));
    const ct = await createDecisionTask(ctx, inc, {
      category: 'containment_confirmation',
      title: `Confermare il contenimento «${LEVEL_LABELS[input.level]}» dell’incidente «${inc.title}»`,
      assigneeId: pick.userId,
      pick,
      allowedActions: ['approve', 'request_integration'],
      assessedBy: ctx.actor.userId,
      resolves: `containment:${c.id}`,
      dueAt: inc.containmentDueAt,
      consequence: 'Se non confermi, il contenimento non è chiuso e il termine continua a correre.',
    });
    // T-205: nessuno ammesso a confermarlo → il contenimento resta non confermato (si può aggiungere un'altra misura)
    await lapseIfNoDecider(ctx, ct, pick.why);
  }
  if (inc.workflowInstanceId && inc.status === 'containing') await completeStepFor(ctx, inc.workflowInstanceId, 'containment', input.proportionalityRationale, false);
  return { containment: c, incident: await getIncident(ctx.db, ctx.tenantId, id) };
}

async function getContainment(db: Executor, tenantId: string, incidentId: string, cid: string, lock = false) {
  const q = db.select().from(incidentContainments).where(and(eq(incidentContainments.tenantId, tenantId), eq(incidentContainments.incidentId, incidentId), eq(incidentContainments.id, cid)));
  const [c] = lock ? await q.for('update') : await q;
  if (!c) throw notFound('Misura di contenimento');
  return c;
}

async function closeResolvingTasks(ctx: EngineCtx, resolves: string, category: string, outcome: string, rationale: string) {
  await ctx.db
    .update(tasks)
    .set({ status: 'done', outcome, outcomeRationale: rationale, completedBy: ctx.actor?.userId ?? null, completedAt: now() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.resolvesCondition, resolves), eq(tasks.category, category), eq(tasks.status, 'open')));
}

export async function confirmContainment(ctx: Ctx, id: string, cid: string, rationale: string, viaTask = false) {
  await assertIncidentsActive(ctx.db, ctx.tenantId);
  const inc = await getIncident(ctx.db, ctx.tenantId, id, true);
  const c = await getContainment(ctx.db, ctx.tenantId, id, cid, true);
  // SoD-INC-3 e T-202 (punto unico): una seconda persona, mai chi ha disposto la misura né il responsabile dell'impiego
  assertAllowed(await decideIncidentAct(ctx.db, ctx.tenantId, ctx.actor, lite(inc), { act: 'containment.confirm', decidedBy: c.decidedBy, viaTask }));
  if (c.confirmedBy || c.liftedAt) throw conflict('CONTAINMENT_STATE_CHANGED', c.confirmedBy ? 'La misura è già stata confermata' : 'La misura è stata revocata');
  const [updated] = await ctx.db
    .update(incidentContainments)
    .set({ confirmedBy: ctx.actor.userId, confirmedAt: now() })
    .where(and(eq(incidentContainments.tenantId, ctx.tenantId), eq(incidentContainments.id, c.id)))
    .returning();
  if (!viaTask) await closeResolvingTasks(ctx, `containment:${c.id}`, 'containment_confirmation', 'approve', rationale);
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'incident.containment_confirmed',
    entityType: 'incident',
    entityId: inc.id,
    systemId: inc.systemId,
    summary: `${inc.code}: contenimento «${LEVEL_LABELS[c.level as Level]}» confermato da una seconda persona`,
    rationale,
    after: { containmentId: c.id },
  });
  if (inc.workflowInstanceId && inc.status === 'containing') await completeStepFor(ctx, inc.workflowInstanceId, 'containment', rationale, false);
  return { containment: updated, incident: await getIncident(ctx.db, ctx.tenantId, id) };
}

export async function liftContainment(ctx: Ctx, id: string, cid: string, input: { mode: 'lifted' | 'made_permanent'; rationale: string; acceptRisk?: boolean }, viaDecision = false) {
  await assertIncidentsActive(ctx.db, ctx.tenantId);
  const inc = await getIncident(ctx.db, ctx.tenantId, id, true);
  const c = await getContainment(ctx.db, ctx.tenantId, id, cid, true);
  // T-202 (punto unico): revocare una misura riduce la tutela, mai dal responsabile dell'impiego coinvolto
  assertAllowed(await decideIncidentAct(ctx.db, ctx.tenantId, ctx.actor, lite(inc), { act: 'containment.lift', mode: input.mode, viaDecision }));
  if (c.liftedAt) throw conflict('CONTAINMENT_STATE_CHANGED', 'La misura è già stata revocata o resa permanente');
  if (!viaDecision) {
    const [rca] = await ctx.db.select().from(incidentRcas).where(and(eq(incidentRcas.tenantId, ctx.tenantId), eq(incidentRcas.incidentId, id)));
    if (rca?.status !== 'validated' && !(ctx.actor.role === 'caio' && input.acceptRisk === true)) {
      throw conflict('RCA_NOT_VALIDATED', 'Le misure si revocano dopo la validazione dell’analisi delle cause; prima solo il CAIO, accettando il rischio');
    }
  }
  const [updated] = await ctx.db
    .update(incidentContainments)
    .set({ liftedAt: now(), liftMode: input.mode, liftRationale: input.rationale, liftedBy: ctx.actor.userId })
    .where(and(eq(incidentContainments.tenantId, ctx.tenantId), eq(incidentContainments.id, c.id)))
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: input.mode === 'lifted' ? 'incident.containment_lifted' : 'incident.containment_made_permanent',
    entityType: 'incident',
    entityId: inc.id,
    systemId: inc.systemId,
    summary: `${inc.code}: misura «${LEVEL_LABELS[c.level as Level]}» ${input.mode === 'lifted' ? 'revocata' : 'resa permanente'}${input.acceptRisk ? ' (rischio accettato dal CAIO)' : ''}`,
    rationale: input.rationale,
    after: { containmentId: c.id, mode: input.mode, acceptRisk: input.acceptRisk ?? false },
  });
  if (input.mode === 'lifted') {
    const system = await getSystemRow(ctx.db, ctx.tenantId, inc.systemId);
    if (c.level === 'c4' && system.lifecycleStatus === 'suspended' && c.systemStatusBefore && c.systemStatusBefore !== 'suspended') {
      await ctx.db
        .update(aiSystems)
        .set({ lifecycleStatus: c.systemStatusBefore as SystemRow['lifecycleStatus'], updatedAt: now() })
        .where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, system.id)));
      await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
        action: 'system.reactivated',
        entityType: 'ai_system',
        entityId: system.id,
        systemId: system.id,
        summary: `${system.name} torna «${c.systemStatusBefore}»: revocata la sospensione disposta per ${inc.code}`,
        rationale: input.rationale,
        before: { lifecycleStatus: 'suspended' },
        after: { lifecycleStatus: c.systemStatusBefore },
      });
    } else if (c.level === 'c2' && system.scopeRestriction) {
      await applyEffects(ctx, system.id, [{ type: 'set_system', fields: { scopeRestriction: null } }], {}, { rationale: input.rationale, conditions: [] }, `revoca della misura di ${inc.code}`);
    }
  }
  return { containment: updated, incident: await getIncident(ctx.db, ctx.tenantId, id) };
}

export async function markContained(ctx: Ctx, id: string, input: { containedAt: string; rationale: string }) {
  await assertIncidentsActive(ctx.db, ctx.tenantId);
  const inc = await getIncident(ctx.db, ctx.tenantId, id, true);
  if (inc.status !== 'containing') throw conflict('INCIDENT_STATE_CHANGED', inc.containedAt ? `${inc.code} è già contenuto` : `${inc.code} non è in contenimento`);
  assertAllowed(await decideIncidentAct(ctx.db, ctx.tenantId, ctx.actor, lite(inc), { act: 'contained' }));
  const at = instant(input.containedAt, 'containedAt')!;
  if (at.getTime() > now().getTime()) throw validationError('L’istante del contenimento non può essere nel futuro', { field: 'containedAt' });
  if (at.getTime() < inc.detectedAt.getTime()) throw validationError('Il contenimento non può precedere la rilevazione', { field: 'containedAt' });
  const policy = await incidentPolicyVersion(ctx.db, ctx.tenantId, inc.policyVersion);
  const min = policy.minContainmentLevel[inc.severity as Severity];
  const active = await ctx.db.select().from(incidentContainments).where(and(eq(incidentContainments.tenantId, ctx.tenantId), eq(incidentContainments.incidentId, id)));
  const best = active.filter((c) => !c.liftedAt).reduce((m, c) => Math.max(m, LEVELS.indexOf(c.level as Level)), -1);
  if (min !== 'none' && best < LEVELS.indexOf(min)) {
    throw conflict('GATE_NOT_SATISFIED', `Per un ${String(inc.severity).toUpperCase()} serve almeno la misura «${LEVEL_LABELS[min]}» prima di segnare il contenimento`, {
      unmet: [{ key: 'min_level', label: 'Misura almeno del livello minimo richiesto dalla gravità', detail: `Serve almeno «${LEVEL_LABELS[min]}».` }],
    });
  }
  await ctx.db
    .update(incidents)
    .set({ containedAt: at, updatedAt: now(), rowVersion: inc.rowVersion + 1 })
    .where(and(eq(incidents.tenantId, ctx.tenantId), eq(incidents.id, inc.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'incident.contained',
    entityType: 'incident',
    entityId: inc.id,
    systemId: inc.systemId,
    summary: `${inc.code}: danno sotto controllo${containedLate({ containedAt: at, containmentDueAt: inc.containmentDueAt }) ? ' (oltre il termine)' : ''}`,
    rationale: input.rationale,
    after: { containedAt: at.toISOString(), containmentDueAt: inc.containmentDueAt?.toISOString() ?? null },
  });
  if (inc.workflowInstanceId) await completeStepFor(ctx, inc.workflowInstanceId, 'containment', input.rationale, false);
  return { incident: await getIncident(ctx.db, ctx.tenantId, id) };
}

export async function explainClosureOverdue(ctx: Ctx, id: string, input: { reason: string; expectedDate: string }) {
  await assertIncidentsActive(ctx.db, ctx.tenantId);
  const inc = await getIncident(ctx.db, ctx.tenantId, id, true);
  assertAllowed(await decideIncidentAct(ctx.db, ctx.tenantId, ctx.actor, lite(inc), { act: 'closure_overdue' }));
  if (['closed', 'not_an_incident'].includes(inc.status) || !inc.closureDueAt || inc.closureDueAt.getTime() > now().getTime()) {
    throw conflict('INCIDENT_STATE_CHANGED', 'Il termine di chiusura non è superato');
  }
  if (input.expectedDate < romeDay(now())) throw validationError('La nuova data prevista non può essere nel passato', { field: 'expectedDate' });
  await ctx.db
    .update(incidents)
    .set({ closureOverdueReason: input.reason, closureOverdueExpectedDate: input.expectedDate, closureOverdueAt: now(), updatedAt: now() })
    .where(and(eq(incidents.tenantId, ctx.tenantId), eq(incidents.id, inc.id)));
  await closeResolvingTasks(ctx, `incident:${inc.id}`, 'incident_closure_overdue', 'completed', input.reason);
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'incident.closure_overdue_explained',
    entityType: 'incident',
    entityId: inc.id,
    systemId: inc.systemId,
    summary: `${inc.code}: termine di chiusura superato, nuova data prevista ${input.expectedDate} (conta comunque come fuori termine)`,
    rationale: input.reason,
    after: { expectedDate: input.expectedDate },
  });
  return { incident: await getIncident(ctx.db, ctx.tenantId, id) };
}

// ---------------------------------------------------------------- analisi delle cause

export type RcaInput = {
  causeText: string;
  rootCauses: { id?: string; text: string; canAct: boolean }[];
  detectionText: string;
  detectionGaps: { id?: string; text: string }[];
  lateContainmentCause?: string | null;
  vendorInvolved?: boolean;
  vendorNote?: string | null;
};

export async function getRcaRow(db: Executor, tenantId: string, incidentId: string) {
  const [r] = await db.select().from(incidentRcas).where(and(eq(incidentRcas.tenantId, tenantId), eq(incidentRcas.incidentId, incidentId)));
  return r ?? null;
}

export function rcaMissing(r: Pick<typeof incidentRcas.$inferSelect, 'causeText' | 'rootCauses' | 'detectionText' | 'detectionGaps' | 'lateContainmentCause'> | null, late: boolean): string[] {
  const m: string[] = [];
  if (!r || r.causeText.trim().length < 80) m.push('causeText');
  if (!r || !r.rootCauses.some((c) => c.canAct)) m.push('rootCauses');
  if (!r || r.detectionText.trim().length < 80) m.push('detectionText');
  if (!r || r.detectionGaps.length === 0) m.push('detectionGaps');
  if (late && (!r || (r.lateContainmentCause ?? '').trim().length < 10)) m.push('lateContainmentCause');
  return m;
}

export function genericWarnings(texts: string[]): string[] {
  const all = texts.join(' ').toLowerCase();
  return GENERIC_WORDS.filter((w) => all.includes(w)).map(
    (w) => `«${w[0].toUpperCase()}${w.slice(1)}» è raramente una causa su cui agire: che cosa l’ha resa possibile? Chiediti ancora perché.`,
  );
}

function canWriteRca(ctx: Ctx, inc: IncidentRow, rca: typeof incidentRcas.$inferSelect | null): boolean {
  if (rca) return rca.authorId === ctx.actor.userId;
  return inc.incidentManagerId === ctx.actor.userId || ctx.actor.role === 'security';
}

export async function putRca(ctx: Ctx, id: string, input: RcaInput) {
  await assertIncidentsActive(ctx.db, ctx.tenantId);
  const inc = await getIncident(ctx.db, ctx.tenantId, id, true);
  if (inc.status !== 'analysis') throw conflict('INCIDENT_STATE_CHANGED', `L’analisi delle cause di ${inc.code} si scrive quando l’incidente è contenuto e in analisi`);
  const rca = await getRcaRow(ctx.db, ctx.tenantId, id);
  if (!canWriteRca(ctx, inc, rca)) throw forbidden('Scrive l’analisi l’autore: il responsabile dell’incidente o Security');
  if (rca && !['draft', 'returned'].includes(rca.status)) {
    throw conflict('RCA_LOCKED', rca.status === 'submitted' ? 'L’analisi è stata inviata: aspetta la validazione o il rinvio' : 'L’analisi è già stata validata');
  }
  const keep = <T extends { id?: string }>(items: T[], prev: { id: string }[]) =>
    items.map((i) => ({ ...i, id: i.id && prev.some((p) => p.id === i.id) ? i.id : randomUUID().slice(0, 8) }));
  const rootCauses = keep(input.rootCauses, rca?.rootCauses ?? []).map((c) => ({ id: c.id, text: c.text.trim(), canAct: c.canAct }));
  const detectionGaps = keep(input.detectionGaps, rca?.detectionGaps ?? []).map((g) => ({ id: g.id, text: g.text.trim() }));
  const values = {
    causeText: input.causeText,
    rootCauses,
    detectionText: input.detectionText,
    detectionGaps,
    lateContainmentCause: input.lateContainmentCause ?? null,
    vendorInvolved: input.vendorInvolved ?? false,
    vendorNote: input.vendorNote ?? null,
    updatedAt: now(),
  };
  if (rca) await ctx.db.update(incidentRcas).set(values).where(and(eq(incidentRcas.tenantId, ctx.tenantId), eq(incidentRcas.id, rca.id)));
  else await ctx.db.insert(incidentRcas).values({ tenantId: ctx.tenantId, incidentId: id, authorId: ctx.actor.userId, status: 'draft', ...values });
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'incident.rca_saved',
    entityType: 'incident',
    entityId: inc.id,
    systemId: inc.systemId,
    // i testi dell'analisi non entrano nel registro né nei log (SEC-32): solo le misure
    summary: `${inc.code}: analisi delle cause salvata in bozza`,
    after: { causeChars: input.causeText.length, rootCauses: rootCauses.length, detectionChars: input.detectionText.length, detectionGaps: detectionGaps.length },
  });
  return getRcaRow(ctx.db, ctx.tenantId, id);
}

export async function submitRca(ctx: Ctx, id: string) {
  await assertIncidentsActive(ctx.db, ctx.tenantId);
  const inc = await getIncident(ctx.db, ctx.tenantId, id, true);
  if (inc.status !== 'analysis') throw conflict('INCIDENT_STATE_CHANGED', `${inc.code} non è nella fase di analisi delle cause`);
  const rca = await getRcaRow(ctx.db, ctx.tenantId, id);
  if (!canWriteRca(ctx, inc, rca)) throw forbidden('Invia l’analisi il suo autore');
  if (rca && !['draft', 'returned'].includes(rca.status)) throw conflict('RCA_LOCKED', 'L’analisi è già stata inviata');
  const missing = rcaMissing(rca, containedLate(inc));
  if (missing.length || !rca) {
    const second = missing.includes('detectionText') || missing.includes('detectionGaps');
    const first = missing.includes('causeText') || missing.includes('rootCauses');
    const msg = first && second
      ? 'Mancano entrambe le parti: perché è successo (con almeno una causa su cui possiamo agire) e perché i controlli non l’hanno rilevato prima (con almeno una lacuna).'
      : first
        ? 'Manca la prima parte: perché è successo, con almeno una causa su cui possiamo agire (almeno 80 caratteri).'
        : second
          ? 'Manca la seconda parte: perché i controlli non l’hanno rilevato prima, con almeno una lacuna (almeno 80 caratteri).'
          : 'Spiega perché il contenimento è arrivato oltre il termine.';
    throw conflict('RCA_INCOMPLETE', msg, { missing });
  }
  const version = rca.version + 1;
  const t = now();
  await ctx.db.insert(incidentRcaVersions).values({
    tenantId: ctx.tenantId,
    incidentId: id,
    version,
    content: { causeText: rca.causeText, rootCauses: rca.rootCauses, detectionText: rca.detectionText, detectionGaps: rca.detectionGaps, lateContainmentCause: rca.lateContainmentCause, vendorInvolved: rca.vendorInvolved, vendorNote: rca.vendorNote },
    submittedBy: ctx.actor.userId,
    submittedAt: t,
  });
  await ctx.db.update(incidentRcas).set({ status: 'submitted', version, submittedAt: t, updatedAt: t }).where(and(eq(incidentRcas.tenantId, ctx.tenantId), eq(incidentRcas.id, rca.id)));
  if (inc.workflowInstanceId) {
    await ctx.db
      .update(tasks)
      .set({ status: 'done', outcome: 'completed', outcomeRationale: `Analisi inviata (versione ${version})`, completedBy: ctx.actor.userId, completedAt: t })
      .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.workflowInstanceId, inc.workflowInstanceId), eq(tasks.resolvesCondition, 'rca_submitted'), eq(tasks.status, 'open')));
    const validators = await ctx.db
      .select({ assigneeId: tasks.assigneeId, id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.workflowInstanceId, inc.workflowInstanceId), eq(tasks.category, 'rca'), eq(tasks.status, 'open')));
    for (const v of validators) {
      if (v.assigneeId) await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [v.assigneeId], event: 'task.assigned', title: `Analisi delle cause dell’incidente «${inc.title}» pronta da validare`, link: { kind: 'task', id: v.id } });
    }
  }
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'incident.rca_submitted',
    entityType: 'incident',
    entityId: inc.id,
    systemId: inc.systemId,
    summary: `${inc.code}: analisi delle cause inviata per la validazione (versione ${version})`,
    after: { version, rootCauses: rca.rootCauses.length, detectionGaps: rca.detectionGaps.length },
  });
  return getRcaRow(ctx.db, ctx.tenantId, id);
}

// ---------------------------------------------------------------- decisioni fuori percorso (gestori)

async function incidentOfTask(ctx: EngineCtx, task: TaskRow): Promise<IncidentRow> {
  if (task.subjectType !== 'incident' || !task.subjectId) throw new Error('attività senza incidente');
  return getIncident(ctx.db, ctx.tenantId, task.subjectId, true);
}

// ---------------------------------------------------------------- T-205: decadenza senza nessuno ammesso a decidere
registerLapse('incident_not_incident', { hours: true }, async (ctx, task) => {
  const inc = await incidentOfTask(ctx, task);
  await ctx.db.update(incidents).set({ notIncidentProposedBy: null, notIncidentRationale: null, updatedAt: now() }).where(and(eq(incidents.tenantId, ctx.tenantId), eq(incidents.id, inc.id)));
  return { entityType: 'incident', entityId: inc.id, meanwhile: `«${inc.title}» resta un incidente: la classificazione prosegue e il suo termine corre.` };
});
registerLapse('severity_downgrade', { hours: true }, async (ctx, task) => {
  const inc = await incidentOfTask(ctx, task);
  const revId = (task.resolvesCondition ?? '').replace('severity_revision:', '');
  const [rev] = await ctx.db
    .update(incidentSeverityRevisions)
    .set({ status: 'lapsed' })
    .where(and(eq(incidentSeverityRevisions.tenantId, ctx.tenantId), eq(incidentSeverityRevisions.id, revId), eq(incidentSeverityRevisions.status, 'pending_authorisation')))
    .returning();
  return { entityType: 'incident', entityId: inc.id, meanwhile: `Resta la gravità più alta${rev ? ` (${rev.fromSeverity.toUpperCase()})` : ''} con i suoi termini.` };
});
registerLapse('containment_ratification', { hours: true }, async (ctx, task) => {
  const inc = await incidentOfTask(ctx, task);
  return { entityType: 'incident', entityId: inc.id, meanwhile: `La misura urgente sull’incidente «${inc.title}» resta in vigore: nessuno può revocarla o alleggerirla.` };
});
registerLapse('containment_confirmation', { hours: true }, async (ctx, task) => {
  const inc = await incidentOfTask(ctx, task);
  if (inc.incidentManagerId) {
    await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [inc.incidentManagerId], event: 'decision.lapsed_no_decider', title: `Incidente «${inc.title}»: il contenimento resta non confermato, manca chi può confermarlo`, urgent: true, link: { kind: 'incident', id: inc.id } });
  }
  return { entityType: 'incident', entityId: inc.id, meanwhile: `Il contenimento dell’incidente «${inc.title}» resta non confermato: il termine corre e si possono aggiungere misure.` };
});

registerStandaloneHandler('incident_not_incident', async (ctx, task, input: DecisionInput) => {
  const inc = await incidentOfTask(ctx, task);
  if (input.action === 'approve') {
    if (inc.status !== 'triage') throw conflict('INCIDENT_STATE_CHANGED', `${inc.code} non è più in classificazione`);
    await assertNoReductionWhileInactive(ctx, '«non è un incidente»');
    await ctx.db
      .update(incidents)
      .set({ status: 'not_an_incident', notIncidentConfirmedBy: ctx.actor!.userId, updatedAt: now(), rowVersion: inc.rowVersion + 1 })
      .where(and(eq(incidents.tenantId, ctx.tenantId), eq(incidents.id, inc.id)));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'incident.classified_not_incident',
      entityType: 'incident',
      entityId: inc.id,
      systemId: inc.systemId,
      summary: `${inc.code}: confermato «non è un incidente» (caso dubbio, contato a parte)`,
      rationale: input.rationale,
      before: { status: inc.status },
      after: { status: 'not_an_incident' },
    });
    if (inc.workflowInstanceId) await cancelWorkflow(ctx, inc.workflowInstanceId, input.rationale);
  } else {
    await ctx.db.update(incidents).set({ notIncidentProposedBy: null, notIncidentRationale: null, updatedAt: now() }).where(and(eq(incidents.tenantId, ctx.tenantId), eq(incidents.id, inc.id)));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'incident.not_incident_rejected',
      entityType: 'incident',
      entityId: inc.id,
      systemId: inc.systemId,
      summary: `${inc.code}: respinta la proposta «non è un incidente», la classificazione prosegue`,
      rationale: input.rationale,
    });
  }
});

registerStandaloneHandler('severity_downgrade', async (ctx, task, input) => {
  const inc = await incidentOfTask(ctx, task);
  const revId = (task.resolvesCondition ?? '').replace('severity_revision:', '');
  const [rev] = await ctx.db
    .select()
    .from(incidentSeverityRevisions)
    .where(and(eq(incidentSeverityRevisions.tenantId, ctx.tenantId), eq(incidentSeverityRevisions.id, revId)))
    .for('update');
  if (!rev || rev.status !== 'pending_authorisation') throw conflict('INCIDENT_STATE_CHANGED', 'La richiesta non è più in attesa');
  if (input.action === 'approve') {
    // T-109: si autorizza solo se la gravità è ancora quella da cui partiva la richiesta
    if (inc.severity !== rev.fromSeverity || !OPEN_AFTER_TRIAGE.has(inc.status)) {
      throw conflict('INCIDENT_STATE_CHANGED', `La gravità di ${inc.code} è cambiata dopo la richiesta (ora ${String(inc.severity).toUpperCase()}): la richiesta non vale più, va ripresentata`);
    }
    await assertNoReductionWhileInactive(ctx, 'una gravità più bassa');
    await ctx.db.update(incidentSeverityRevisions).set({ status: 'applied', authorisedBy: ctx.actor!.userId }).where(eq(incidentSeverityRevisions.id, rev.id));
    const system = await getSystemRow(ctx.db, ctx.tenantId, inc.systemId);
    await applySeverityRevision(ctx, inc, system, rev);
  } else {
    await ctx.db.update(incidentSeverityRevisions).set({ status: 'rejected', authorisedBy: ctx.actor!.userId }).where(eq(incidentSeverityRevisions.id, rev.id));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'incident.severity_downgrade_rejected',
      entityType: 'incident',
      entityId: inc.id,
      systemId: inc.systemId,
      summary: `${inc.code}: respinta la gravità più bassa, resta ${rev.fromSeverity.toUpperCase()}`,
      rationale: input.rationale,
    });
  }
});

registerStandaloneHandler('containment_confirmation', async (ctx, task, input) => {
  const inc = await incidentOfTask(ctx, task);
  const cid = (task.resolvesCondition ?? '').replace('containment:', '');
  if (input.action === 'approve') {
    await confirmContainment(ctx as Ctx, inc.id, cid, input.rationale, true);
  } else {
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'incident.containment_insufficient',
      entityType: 'incident',
      entityId: inc.id,
      systemId: inc.systemId,
      summary: `${inc.code}: la seconda persona non conferma il contenimento, serve una misura diversa`,
      rationale: input.rationale,
      after: { containmentId: cid },
    });
    if (inc.incidentManagerId) {
      await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [inc.incidentManagerId], event: 'incident.containment_insufficient', title: `Incidente «${inc.title}»: contenimento non confermato, serve una misura diversa`, urgent: true, link: { kind: 'incident', id: inc.id } });
    }
  }
});

registerStandaloneHandler('containment_ratification', async (ctx, task, input) => {
  const inc = await incidentOfTask(ctx, task);
  const cid = (task.resolvesCondition ?? '').replace('containment:', '');
  const c = await getContainment(ctx.db, ctx.tenantId, inc.id, cid, true);
  if (c.liftedAt || c.ratifiedBy) throw conflict('CONTAINMENT_STATE_CHANGED', 'La misura è già stata ratificata o revocata');
  // T-116: revocare o alleggerire una misura riduce la tutela: non a presidio spento
  if (input.action !== 'approve') await assertNoReductionWhileInactive(ctx, 'la revoca o l’alleggerimento di una misura');
  if (input.action === 'approve' || input.action === 'restrict_scope') {
    await ctx.db.update(incidentContainments).set({ ratifiedBy: ctx.actor!.userId, ratifiedAt: now() }).where(eq(incidentContainments.id, c.id));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'incident.containment_ratified',
      entityType: 'incident',
      entityId: inc.id,
      systemId: inc.systemId,
      summary: `${inc.code}: misura urgente «${LEVEL_LABELS[c.level as Level]}» ratificata${input.action === 'restrict_scope' ? ', da sostituire con una misura più leggera' : ''}`,
      rationale: input.rationale,
      after: { containmentId: c.id, replaceWithLighter: input.action === 'restrict_scope' },
    });
  } else if (input.action === 'reject') {
    await ctx.db.update(incidentContainments).set({ ratifiedBy: ctx.actor!.userId, ratifiedAt: now() }).where(eq(incidentContainments.id, c.id));
    await liftContainment(ctx as Ctx, inc.id, c.id, { mode: 'lifted', rationale: `Revocata dal CAIO: ${input.rationale}` }, true);
  }
});
