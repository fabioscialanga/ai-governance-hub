/**
 * Sorveglianza umana: scritture (sorv-0.2.0). Ogni scrittura è nella transazione della richiesta, con il tenant di chi
 * chiede (RLS) e i permessi già controllati dalla rotta; qui le regole del presidio: passi del percorso
 * `decision_point_setup`, attività, separazione dei compiti, dati mensili con segnali, allarmi e azioni.
 *
 * Il percorso non usa il motore dei workflow a definizioni: è fatto di attività autonome (una per passo) con il gate
 * calcolato dalle condizioni `oversight_check` (workflow/conditions/oversight.ts); lo stato del passo è sul punto.
 */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Principal } from '../auth/types.js';
import { aiSystems, tasks, users, type ConditionSpec } from '../db/schema.js';
import { actions } from '../db/schema-mvp2.js';
import {
  decisionPointVersions,
  decisionPoints,
  oversightAssessments,
  oversightAssignments,
  oversightDocuments,
  oversightMetrics,
  oversightSettings,
  oversightTimeBases,
  type ConditionAnswer,
  type MinReviewSeconds,
  type AssignmentRow,
  type PointRow,
  type Tiers,
} from '../db/schema-oversight.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { AppError, conflict, forbidden, validationError } from '../errors.js';
import { createAction } from '../actions/service.js';
import { markAssigneeMissing, recordHandoff, registerHandoffCheck } from '../domain/assignments.js';
import { assignField, boardApprovesOnlyAsFallback, decideAssignment, ensureOrigins, oversightParties, partiesOf, partyReasonOf, pickDecider, type CheckedParties, type Parties, type PartyInput } from '../domain/policy.js';
import { closeDeciderMissing, openDeciderMissing, registerRepick } from '../domain/decider-missing.js';
import { now } from '../util/clock.js';
import type { EngineCtx, TaskRow } from '../workflow/engine.js';
import {
  activeBases,
  addContribution,
  basisFor,
  loadContributors,
  loadPoint,
  loadSettings,
  loadStates,
  loadSystem,
  requiredBecause,
  tenantUsers,
  type SystemRow,
  type UserLite,
} from './data.js';
import {
  addDaysTo,
  CATEGORY_LABEL,
  COND_SHORT,
  CONDITIONS,
  fmtDay,
  firstAllowedPeriod,
  fmtDayYear,
  isActiveAssignment,
  lastClosedPeriod,
  lower,
  MODEL_LABEL,
  monthYear,
  OVERSIGHT_DECISIONS,
  ovToday,
  proposalOf,
  ROLE_LABEL,
  signalsOf,
  snapshotOf,
  strict,
  uploadDue,
  type PointState,
  type Signal,
} from './rules.js';

export type OvCtx = EngineCtx & { actor: Principal };

/* ---------------------------------------------------------------- registro (S.8) */

/**
 * Voce di registro del punto: `entityType = decision_point`, con l'impiego (finisce anche nella storia dell'impiego).
 * Il riassunto porta il codice del punto davanti; la storia del punto lo toglie.
 */
export async function pointEvent(
  ctx: EngineCtx,
  p: Pick<PointRow, 'id' | 'code' | 'systemId'>,
  action: string,
  summary: string,
  o: { rationale?: string | null; before?: Record<string, unknown> | null; after?: Record<string, unknown> | null; actor?: Principal | null } = {},
): Promise<void> {
  await recordEvent(ctx.db, o.actor === undefined ? ctx.actor : o.actor, ctx.tenantId, {
    action,
    entityType: 'decision_point',
    entityId: p.id,
    systemId: p.systemId,
    summary: `${p.code} · ${summary}`.slice(0, 1000),
    rationale: o.rationale ?? null,
    before: o.before ?? null,
    after: o.after ?? null,
  });
}

/* ---------------------------------------------------------------- gate dei passi */

const chk = (key: string, label: string, waivable = false, params: Record<string, unknown> = {}): ConditionSpec => ({
  key,
  type: 'oversight_check',
  label,
  waivable,
  params: { check: key, ...params },
});
const MODEL_LABEL_COND = 'Per le categorie A e D, esame di ogni caso prima che abbia effetto';
const REVIEWERS_LABEL = 'Revisori assegnati; con doppia validazione, due persone diverse';

export const STEP_GATES: Record<string, ConditionSpec[]> = {
  oversight_identify: [
    chk('described', 'Indicati dove si forma la decisione, chi ne riceve l’effetto e di che tipo è'),
    chk('category', 'Categoria confermata e coerente con i fatti dell’impiego'),
  ],
  oversight_design: [
    chk('model_consistent', MODEL_LABEL_COND, false, { requireModel: true }),
    chk('tiers', 'Fasce definite: soglia, campione e casi incerti (o assenza dell’indicatore annotata)'),
    chk('holder', 'Nominata la persona che può sospendere'),
    chk('reviewers', REVIEWERS_LABEL),
  ],
  oversight_assessment: [
    chk('assessed', 'Le quattro condizioni valutate, ciascuna con un riscontro'),
    { ...chk('segregation', 'Chi verifica non ha progettato il controllo né è responsabile del sistema'), params: { check: 'segregation_assess' } },
  ],
  oversight_approval: [
    chk('no_unsatisfied', 'Nessuna delle quattro condizioni «non soddisfatta»'),
    chk('model_consistent', MODEL_LABEL_COND),
    chk('reviewers', REVIEWERS_LABEL),
    chk('min_time', 'Tempo minimo d’esame stimato e documentato', true),
    chk('error_rate', 'Tasso di errore noto del sistema, con la fonte', true),
    chk('no_partial', 'Nessuna condizione soddisfatta solo «in parte»', true),
    { ...chk('segregation', 'Chi approva non ha progettato né verificato il controllo'), params: { check: 'segregation_approve' } },
  ],
};

/* ---------------------------------------------------------------- persone */

const activeUsers = async (ctx: EngineCtx) => (await tenantUsers(ctx.db, ctx.tenantId)).filter((u) => u.active);
/** T-202: ogni scelta di persona passa dal punto unico (`pickDecider`), con gli esclusi della regola. */
const firstOf = async (ctx: EngineCtx, roles: string[], parties: PartyInput) => (await pickDecider(ctx.db, ctx.tenantId, { roles, parties })).userId;
/** Giro 23 (T-229): esclusi della sorveglianza con il motivo (le origini le aggiunge la scelta). */
const NONE: Parties = new Map();

/** Contributori della versione in preparazione (T-174): tutti i progettisti e tutti i verificatori, non l'ultimo. */
export async function contributorsOf(ctx: Pick<EngineCtx, 'db' | 'tenantId'>, p: PointRow) {
  return (await loadContributors(ctx.db, ctx.tenantId, [p])).get(p.id)!;
}
/**
 * Persone escluse da una fase (T-174). `assess` (SoD-OVS-1): responsabile e ogni progettista della versione corrente;
 * `approve` (SoD-OVS-2): in più ogni verificatore della versione corrente.
 */
export async function segregationExcluded(ctx: Pick<EngineCtx, 'db' | 'tenantId'>, p: PointRow, ownerId: string | null, phase: 'assess' | 'approve', assessedBy: string | null = null): Promise<CheckedParties> {
  const c = await contributorsOf(ctx, p);
  // la regola (SoD-OVS-1/2) è nel punto unico; giro 20/23: con chi è legato per origine (nei due versi) agli esclusi
  return ensureOrigins(ctx.db, ctx.tenantId, oversightParties({ ownerId, designerId: p.designerId, designers: c.designers, assessors: c.assessors, assessedBy }, phase));
}

/** Chi verifica le quattro condizioni: Compliance, poi Security; mai il responsabile né chi ha progettato (SoD-OVS-1). */
async function pickAssessor(ctx: EngineCtx, p: PointRow, ownerId: string | null) {
  const ex = await segregationExcluded(ctx, p, ownerId, 'assess');
  return firstOf(ctx, ['compliance', 'security'], ex);
}
/** Chi approva di solito: per A e D il CAIO; per B e C Compliance, poi il CAIO. */
export const ordinaryApproverRoles = (category: string | null | undefined) => (strict(category) ? ['caio'] : ['compliance', 'caio']);
const ROLE_NAME: Record<string, string> = { caio: 'il CAIO', compliance: 'Compliance' };

/**
 * T-190: perché nessun approvatore ordinario è ammesso, in parole semplici (storia, nota dell'attività, prossimo passo):
 * «il CAIO (Fabio Rossi) ha progettato questo controllo».
 */
function whyNoOrdinaryApprover(list: UserLite[], p: PointRow, ownerId: string | null, c: { designers: Set<string>; assessors: Set<string> }, assessedBy: string | null, excluded?: CheckedParties) {
  const parts: string[] = [];
  for (const role of ordinaryApproverRoles(p.category)) {
    const people = list.filter((u) => u.role === role);
    if (!people.length) {
      parts.push(role === 'caio' ? 'non c’è un CAIO attivo' : 'non c’è una persona di Compliance attiva');
      continue;
    }
    for (const u of people) {
      const why =
        u.id === ownerId
          ? 'è responsabile dell’impiego'
          : c.designers.has(u.id) || u.id === p.designerId
            ? 'ha progettato questo controllo'
            : c.assessors.has(u.id) || u.id === assessedBy
              ? 'ha verificato questo controllo'
              : excluded?.get(u.id) ?? null;
      if (why) parts.push(`${ROLE_NAME[role]} (${u.name}) ${why}`);
    }
  }
  return parts.join('; ') || 'nessuna persona ammessa tra chi approva di solito';
}

/**
 * Chi approva (T-190, sorv-0.3.0). Mai il responsabile dell'impiego, chi ha contribuito al progetto in QUALSIASI giro
 * della versione in preparazione, né chi l'ha verificato (SoD-OVS-2). In ordine:
 * - `ordinary`: per A e D il CAIO; per B e C Compliance, poi il CAIO;
 * - `board`: nessun approvatore ordinario ammesso → il vertice (board) come approvatore di riserva, con il motivo;
 * - `custodian`: nemmeno un membro del vertice ammesso → l'attività la custodisce il CAIO, che può solo rimandare.
 */
export type ApproverChoice = { who: string | null; mode: 'ordinary' | 'board' | 'custodian'; reason: string | null; excluded: CheckedParties; list: UserLite[] };
export async function chooseApprover(ctx: EngineCtx, p: PointRow, ownerId: string | null, assessedBy: string | null): Promise<ApproverChoice> {
  const list = await activeUsers(ctx);
  const c = await contributorsOf(ctx, p);
  const excluded = await segregationExcluded(ctx, p, ownerId, 'approve', assessedBy);
  const ordinary = await firstOf(ctx, ordinaryApproverRoles(p.category), excluded);
  if (ordinary) return { who: ordinary, mode: 'ordinary', reason: null, excluded, list };
  const reason = whyNoOrdinaryApprover(list, p, ownerId, c, assessedBy, excluded);
  const board = await firstOf(ctx, ['board'], excluded);
  if (board) return { who: board, mode: 'board', reason, excluded, list };
  // custodia (T-180/T-190): il CAIO custodisce l'attività e può SOLO rimandarla alla progettazione (atto protettivo, mai
  // una decisione: approvare o respingere → 403). Giro 23: in più nasce l'attività «manca una persona ammessa a
  // decidere» per chi governa gli accessi (approverMissing); un CAIO non escluso, se c'è, ha la precedenza
  const caio = (await firstOf(ctx, ['caio'], excluded)) ?? list.find((u) => u.role === 'caio' && u.active && !u.handover)?.id ?? null;
  return { who: caio, mode: 'custodian', reason, excluded, list };
}
/** D4: verifica anticipata all'auditor non assegnato al punto né titolare della sospensione; senza, al CAIO. */
async function pickEarlyVerifier(ctx: EngineCtx, s: PointState) {
  const ex = partiesOf(...s.assignments.filter((a) => isActiveAssignment(a)).map((a) => [a.userId, 'è revisore del controllo'] as const), [s.point.suspensionHolderId, 'tiene il potere di sospensione']);
  // giro 23 (T-229): nemmeno chi è parte del controllo verificato (responsabile dell'impiego, progettisti, verificatori)
  const system = await loadSystem(ctx.db, ctx.tenantId, s.point.systemId);
  const c = await contributorsOf(ctx, s.point);
  for (const [id, why] of oversightParties({ ownerId: system?.ownerId ?? null, designerId: s.point.designerId, designers: c.designers, assessors: c.assessors }, 'approve')) if (!ex.has(id)) ex.set(id, why);
  return (await firstOf(ctx, ['auditor'], ex)) ?? (await firstOf(ctx, ['caio'], ex));
}

/* ---------------------------------------------------------------- attività */

type TaskOpts = {
  category: string;
  title: string;
  summaryTitle?: string | null;
  kind?: 'action' | 'decision';
  assigneeId: string | null;
  dueDate: string | null;
  allowedActions?: string[] | null;
  consequence?: string | null;
  note?: string | null;
  facts?: { label: string; value: string; raw?: string }[];
  assessedBy?: string | null;
  urgent?: boolean;
};

async function makeTask(ctx: EngineCtx, p: PointRow, system: Pick<SystemRow, 'name'>, o: TaskOpts): Promise<TaskRow> {
  const [t] = await ctx.db
    .insert(tasks)
    .values({
      tenantId: ctx.tenantId,
      systemId: p.systemId,
      kind: o.kind ?? 'action',
      category: o.category,
      module: 'oversight',
      title: o.title.slice(0, 300),
      summaryTitle: o.summaryTitle ?? null,
      contextLabel: `Sorveglianza umana · ${system.name} · ${p.name}`,
      consequenceIfIgnored: o.consequence ?? null,
      note: o.note ?? null,
      facts: o.facts ?? [],
      dueDate: o.dueDate,
      escalation: 'default',
      subjectType: 'decision_point',
      subjectId: p.id,
      assigneeId: o.assigneeId,
      requestedBy: ctx.actor?.userId ?? null,
      allowedActions: o.allowedActions ?? (o.kind === 'decision' ? [] : ['complete']),
      gate: STEP_GATES[o.category] ?? [],
      assessedBy: o.assessedBy ?? null,
      createdAt: now(),
    })
    .returning();
  if (o.assigneeId) {
    await enqueueNotification(ctx.db, ctx.tenantId, {
      userIds: [o.assigneeId],
      event: 'task.assigned',
      title: o.kind === 'decision' ? `Hai una decisione: ${o.title}` : `Hai un’attività: ${o.title}`,
      urgent: o.urgent ?? false,
      link: { kind: 'task', id: t.id },
    });
  }
  return t;
}

export async function openTasksOfPoint(ctx: Pick<EngineCtx, 'db' | 'tenantId'>, pointId: string): Promise<TaskRow[]> {
  return ctx.db
    .select()
    .from(tasks)
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.subjectType, 'decision_point'), eq(tasks.subjectId, pointId), eq(tasks.status, 'open')));
}

async function closeTask(ctx: EngineCtx, t: TaskRow, outcome = 'completed') {
  await ctx.db
    .update(tasks)
    .set({ status: 'done', outcome, completedBy: ctx.actor?.userId ?? null, completedAt: now() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, t.id), eq(tasks.status, 'open')));
}

async function setPoint(ctx: EngineCtx, p: PointRow, patch: Partial<PointRow>): Promise<PointRow> {
  const [u] = await ctx.db
    .update(decisionPoints)
    .set({ ...patch, updatedAt: now(), rowVersion: p.rowVersion + 1 })
    .where(and(eq(decisionPoints.tenantId, ctx.tenantId), eq(decisionPoints.id, p.id)))
    .returning();
  return u;
}

/**
 * Apre un passo del percorso: aggiorna il punto e crea l'attività del passo. `extra` (solo per il ritorno alla
 * progettazione): campi da scrivere nello STESSO aggiornamento del passo (il giro avanza solo con la transizione
 * approvazione → progettazione: il trigger del database lo controlla, T-190).
 */
export async function startStep(ctx: EngineCtx, point: PointRow, step: 'identify' | 'design' | 'conditions' | 'approval', system: SystemRow, extra: Partial<PointRow> = {}): Promise<PointRow> {
  const day = ovToday();
  const owner = system.ownerId;
  if (step === 'identify' || step === 'design') {
    const p = await setPoint(ctx, point, { step, ...(step === 'design' ? { status: 'draft' } : {}), ...extra });
    await makeTask(ctx, p, system, {
      category: step === 'identify' ? 'oversight_identify' : 'oversight_design',
      title: step === 'identify' ? 'Descrivere dove si forma la decisione e confermarne la categoria' : 'Scegliere come una persona controlla questa decisione',
      assigneeId: owner,
      dueDate: addDaysTo(day, OVERSIGHT_DECISIONS.stepDays),
      note: owner ? null : 'L’impiego non ha un responsabile: assegnalo dalla scheda dell’impiego.',
    });
    return p;
  }
  if (step === 'conditions') {
    const p = await setPoint(ctx, point, { step });
    const who = await pickAssessor(ctx, p, owner);
    await makeTask(ctx, p, system, {
      category: 'oversight_assessment',
      title: 'Verificare competenza, autorità, tempo e tracciatura',
      assigneeId: who,
      dueDate: addDaysTo(day, OVERSIGHT_DECISIONS.stepDays),
      note: who ? null : 'Nessuna persona disponibile diversa da progettista e responsabile: serve un verificatore esterno.',
    });
    return p;
  }
  const p = await setPoint(ctx, point, { step, status: 'in_approval' });
  const [a] = await ctx.db
    .select()
    .from(oversightAssessments)
    .where(and(eq(oversightAssessments.tenantId, ctx.tenantId), eq(oversightAssessments.decisionPointId, p.id)))
    .orderBy(desc(oversightAssessments.assessedAt), desc(oversightAssessments.id))
    .limit(1);
  const choice = await chooseApprover(ctx, p, owner, a?.assessedBy ?? null);
  // T-180/T-190: nessuna attività senza assegnatario. Senza un approvatore ordinario ammesso approva il vertice (di
  // riserva); senza nemmeno un membro del vertice ammesso la custodisce il CAIO, che può solo rimandarla alla
  // progettazione. Appena c'è una persona ammessa l'approvazione passa a lei (`recomputeApprovers`).
  const t = await makeTask(ctx, p, system, {
    kind: 'decision',
    category: 'oversight_approval',
    title: 'Approvare il controllo umano su questa decisione',
    summaryTitle: `Approvare il controllo umano su «${p.name}» (${system.name})`,
    assigneeId: choice.who,
    dueDate: addDaysTo(day, OVERSIGHT_DECISIONS.approvalDays),
    allowedActions: APPROVAL_ACTIONS_ALL,
    consequence: `Se non decidi, ${system.name} non può contare su questo controllo e la sorveglianza non conta come operante.`,
    facts: [
      { label: 'Decisione', value: `${p.name} (${CATEGORY_LABEL[p.category ?? ''] ?? '—'})` },
      { label: 'Come si controlla', value: MODEL_LABEL[p.controlModel ?? ''] ?? '—' },
      ...approverFacts(choice),
    ],
    assessedBy: a?.assessedBy ?? null,
    note: approverNote(p, choice, choice.who === owner),
  });
  await approverEvent(ctx, p, t.id, choice, null, undefined);
  if (choice.mode === 'custodian') await approverMissing(ctx, p, system, t, choice);
  return p;
}

/**
 * Giro 23 (T-229): nessuna persona ammessa nemmeno nel vertice → l'approvazione resta senza assegnatario (mai custodita
 * da una persona esclusa) con l'attività «manca una persona ammessa a decidere» per chi governa gli accessi. Completarla
 * rifà la scelta con la regola del presidio (`recomputeApprovers`).
 */
async function approverMissing(ctx: EngineCtx, p: PointRow, system: { id: string; name: string }, t: { id: string; title: string }, choice: ApproverChoice) {
  const roles = [...ordinaryApproverRoles(p.category), 'board'];
  await openDeciderMissing(ctx.db, ctx.tenantId, { id: t.id, title: t.title, category: 'oversight_approval', systemId: system.id }, { userId: null, mode: 'none', boardFallback: false, need: `${strict(p.category) ? 'un CAIO' : 'una persona di Compliance o un CAIO'}, o un membro del vertice, che non abbia progettato né verificato il controllo e senza legami di origine con chi l'ha fatto`, why: choice.reason }, { roles, parties: choice.excluded, what: `Approvazione del controllo umano su «${p.name}»` });
}
registerRepick('oversight_approval', async (c, task) => {
  if (task.subjectId) await recomputeApprovers(c as unknown as EngineCtx, task.subjectId);
});

export const APPROVAL_ACTIONS_ALL = ['approve', 'approve_with_conditions', 'request_integration', 'reject'];
/** T-180: azioni dell'attività custodita (nessun approvatore ammesso): solo rimandare alla progettazione. */
export const CUSTODIAN_ACTIONS = ['request_integration'];
/** Attività di approvazione custodita dal CAIO perché manca una persona ammessa (segnata nei fatti dell'attività). */
export const isCustodianTask = (t: Pick<TaskRow, 'category' | 'facts'>) => t.category === 'oversight_approval' && (t.facts ?? []).some((f) => f.raw === 'approver_missing');
/** T-190: attività di approvazione affidata al vertice come approvatore di riserva (segnata nei fatti dell'attività). */
export const isBoardFallbackTask = (t: Pick<TaskRow, 'category' | 'facts'>) => t.category === 'oversight_approval' && (t.facts ?? []).some((f) => f.raw === 'board_fallback');
/** Motivo per cui approva il vertice (dal fatto dell'attività), per le viste. */
export const boardFallbackReason = (t: Pick<TaskRow, 'facts'>) => (t.facts ?? []).find((f) => f.raw === 'board_fallback')?.value.replace(/^Il vertice, come approvatore di riserva: /, '') ?? null;

const APPROVER_RAWS = new Set(['approver_missing', 'board_fallback']);
function approverFacts(c: Pick<ApproverChoice, 'mode' | 'reason'>) {
  if (c.mode === 'board') return [{ label: 'Approvatore', value: `Il vertice, come approvatore di riserva: ${c.reason}`, raw: 'board_fallback' }];
  if (c.mode === 'custodian') return [{ label: 'Approvatore', value: `Manca: nessuna persona ammessa (${c.reason})`, raw: 'approver_missing' }];
  return [];
}
function approverNote(p: Pick<PointRow, 'category'>, c: Pick<ApproverChoice, 'mode' | 'reason'>, custodianIsOwner: boolean) {
  if (c.mode === 'board') return `Approva il vertice perché ${c.reason}. Chi ha progettato o verificato il controllo non lo approva mai: il vertice è l’approvatore di riserva.`;
  if (c.mode === 'custodian' && !(c as { who?: string | null }).who) {
    // giro 23: nessun custode escluso — la richiesta resta in attesa
    return `Manca chi approva${c.reason ? ` (${c.reason})` : ''}, e nessun membro del vertice è ammesso. L’approvazione resta in attesa senza assegnatario: chi governa gli accessi ha l’attività «Manca una persona ammessa a decidere». Serve ${strict(p.category) ? 'un CAIO' : 'una persona di Compliance o un CAIO'}, o un membro del vertice, che non abbia progettato né verificato il controllo e senza legami di origine con chi l’ha fatto.`;
  }
  if (c.mode === 'custodian') return approverMissingNote(p, custodianIsOwner, c.reason);
  return null;
}
async function approverEvent(ctx: EngineCtx, p: PointRow, taskId: string, c: ApproverChoice, before: Record<string, unknown> | null, actor: Principal | null | undefined) {
  const name = c.list.find((u) => u.id === c.who)?.name ?? null;
  if (c.mode === 'board') {
    await pointEvent(ctx, p, 'oversight.approver_board_fallback', `Approvazione affidata al vertice${name ? ` (${name})` : ''} come approvatore di riserva: ${c.reason}`, {
      actor,
      before,
      after: { taskId, assigneeId: c.who, approverMode: 'board', category: p.category },
    });
  } else if (c.mode === 'custodian') {
    await pointEvent(ctx, p, 'oversight.approver_missing', `Nessuna persona ammessa ad approvare (${c.reason}; nessun membro del vertice ammesso): ${c.who ? 'attività custodita dal CAIO, che può solo rimandarla alla progettazione' : 'l’approvazione resta in attesa, con l’attività «Manca una persona ammessa a decidere»'}`, {
      actor,
      before,
      after: { taskId, custodianId: c.who, approverMode: 'custodian', category: p.category },
    });
  } else if (before) {
    await pointEvent(ctx, p, 'oversight.approver_assigned', `Approvazione affidata a ${name ?? 'una persona ammessa'}`, { actor, before, after: { taskId, assigneeId: c.who, approverMode: 'ordinary' } });
  }
}

/**
 * T-190: la nota dice l'uscita reale. Il rimando alla progettazione NON libera chi ha già progettato o verificato
 * (resta escluso in ogni giro della stessa versione): serve una persona ammessa — un altro CAIO (o Compliance per B e C)
 * o un membro del vertice che non abbia toccato il controllo. Appena c'è, l'approvazione passa a lei da sola.
 */
export function approverMissingNote(p: Pick<PointRow, 'category'>, custodianIsOwner = false, reason: string | null = null) {
  const why = reason ? ` (${reason})` : '';
  const who = strict(p.category) ? 'un altro CAIO' : 'una persona di Compliance o un altro CAIO';
  if (custodianIsOwner) {
    return `Manca chi approva${why}, e nessun membro del vertice è ammesso. Il CAIO è responsabile dell’impiego e non può approvare. Uscita: serve una persona ammessa (${who}, o un membro del vertice che non abbia progettato né verificato il controllo), oppure affida l’impiego a un altro responsabile; l’approvazione passerà da sola alla persona ammessa.`;
  }
  return `Manca chi approva${why}, e nessun membro del vertice è ammesso. Puoi solo rimandare alla progettazione: chi ha già progettato o verificato resta escluso anche nel giro nuovo. Per approvare serve una persona ammessa: ${who}, o un membro del vertice che non abbia progettato né verificato il controllo; appena c’è, l’approvazione passa a lei da sola.`;
}

/**
 * T-180/T-190: ricalcolo di chi approva le attività di approvazione aperte, quando cambiano persone o ruoli (creazione,
 * attivazione, disattivazione, cambio di ruolo, riaccensione del presidio) e ogni giorno con l'orologio delle scadenze.
 * Per ogni attività aperta:
 * - se l'assegnatario è ancora ammesso nello stesso modo (approvatore ordinario; vertice solo se un ordinario non c'è),
 *   resta;
 * - altrimenti passa a chi indica `chooseApprover` (ordinario → vertice di riserva → custodia del CAIO), con fatti, nota
 *   e una voce di registro.
 * Idempotente: senza cambiamenti non scrive nulla. Restituisce quante attività sono cambiate.
 */
export async function recomputeApprovers(ctx: EngineCtx, onlyPointId?: string): Promise<number> {
  const open = await ctx.db
    .select()
    .from(tasks)
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.category, 'oversight_approval'), eq(tasks.status, 'open'), ...(onlyPointId ? [eq(tasks.subjectId, onlyPointId)] : [])));
  let changed = 0;
  for (const t of open) {
    if (!t.subjectId) continue;
    const p = await loadPoint(ctx.db, ctx.tenantId, t.subjectId);
    if (!p || p.step !== 'approval') continue;
    const system = await loadSystem(ctx.db, ctx.tenantId, p.systemId);
    if (!system) continue;
    const choice = await chooseApprover(ctx, p, system.ownerId, t.assessedBy ?? null);
    const mode = isCustodianTask(t) ? 'custodian' : isBoardFallbackTask(t) ? 'board' : 'ordinary';
    const cur = choice.list.find((u) => u.id === t.assigneeId);
    const curOk =
      mode === choice.mode &&
      (mode === 'custodian'
        ? t.assigneeId === choice.who
        : !!cur && !choice.excluded.has(cur.id) && (mode === 'board' ? cur.role === 'board' : ordinaryApproverRoles(p.category).includes(cur.role)));
    if (curOk) continue;
    if (!choice.who && !t.assigneeId) continue;
    await ctx.db
      .update(tasks)
      .set({ assigneeId: choice.who, note: approverNote(p, choice, choice.who === system.ownerId), facts: [...t.facts.filter((f) => !APPROVER_RAWS.has(f.raw ?? '')), ...approverFacts(choice)] })
      .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, t.id), eq(tasks.status, 'open')));
    if (choice.who) {
      await enqueueNotification(ctx.db, ctx.tenantId, {
        userIds: [choice.who],
        event: 'task.assigned',
        title: choice.mode === 'custodian' ? `Manca chi approva: ${t.summaryTitle ?? t.title}` : `Hai una decisione: ${t.title}`,
        urgent: false,
        link: { kind: 'task', id: t.id },
      });
    }
    await approverEvent(ctx, p, t.id, choice, { assigneeId: t.assigneeId, approverMode: mode }, null);
    if (choice.mode === 'custodian') await approverMissing(ctx, p, system, t, choice);
    else if (choice.who) await closeDeciderMissing(ctx.db, ctx.tenantId, t.id);
    changed++;
  }
  return changed;
}

/**
 * T-191: dopo la disattivazione di una persona (e alla riattivazione del presidio) —
 * - i suoi incarichi di sorveglianza si chiudono oggi (fine = oggi, o l'inizio se futuro): il punto mostra «manca un
 *   revisore attivo» e non conta come operante finché non se ne incarica un altro;
 * - le attività aperte della sorveglianza che aveva passano: descrizione, progettazione, dati, allarme → il CAIO;
 *   quattro condizioni → un nuovo verificatore ammesso; l'approvazione la ricalcola `recomputeApprovers`.
 * Ogni cambio va nella storia del punto. Ritorna il numero di cambi.
 */
export async function recomputeOversightAfterDisable(ctx: EngineCtx): Promise<number> {
  const people = await tenantUsers(ctx.db, ctx.tenantId);
  const inactive = new Set(people.filter((u) => !u.active).map((u) => u.id));
  const name = (id: string | null) => people.find((u) => u.id === id)?.name ?? 'Una persona';
  if (!inactive.size) return 0;
  const day = ovToday();
  let n = 0;
  const open = await ctx.db
    .select()
    .from(oversightAssignments)
    .where(and(eq(oversightAssignments.tenantId, ctx.tenantId), inArray(oversightAssignments.userId, [...inactive])));
  for (const a of open.filter((x) => !x.validUntil || x.validUntil > day)) {
    const end = a.validFrom > day ? a.validFrom : day;
    await ctx.db.update(oversightAssignments).set({ validUntil: end }).where(and(eq(oversightAssignments.tenantId, ctx.tenantId), eq(oversightAssignments.id, a.id)));
    const p = await loadPoint(ctx.db, ctx.tenantId, a.decisionPointId);
    if (p) {
      await pointEvent(ctx, p, 'oversight.assignment_ended', `Fine dell’assegnazione di ${name(a.userId)} dal ${fmtDay(end)}: la persona è disattivata. Se non c’è un altro revisore attivo il controllo non conta come operante: manca un revisore attivo`, {
        before: { validUntil: a.validUntil },
        after: { assignmentId: a.id, validUntil: end, reason: 'user_disabled' },
      });
    }
    n++;
  }
  const list = await activeUsers(ctx);
  const caio = list.find((u) => u.role === 'caio' && !u.handover) ?? null;
  const toFix = (
    await ctx.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.module, 'oversight'), eq(tasks.status, 'open')))
  ).filter((t) => t.assigneeId && inactive.has(t.assigneeId) && t.category !== 'oversight_approval');
  for (const t of toFix) {
    const p = t.subjectId ? await loadPoint(ctx.db, ctx.tenantId, t.subjectId) : null;
    let to: string | null = null;
    if (t.category === 'oversight_assessment' && p) {
      const system = await loadSystem(ctx.db, ctx.tenantId, p.systemId);
      to = await pickAssessor(ctx, p, system?.ownerId ?? null);
    } else {
      to = caio?.id ?? null;
    }
    if (!to) {
      // T-194: «manca chi può farlo», con che cosa serve; chi governa è avvisato (una volta)
      const need =
        t.category === 'oversight_assessment'
          ? `riattivare ${name(t.assigneeId)} o nominare una persona ammessa a verificare le quattro condizioni (Compliance o un CAIO che non abbia progettato il controllo e non risponda dell’impiego)`
          : `riattivare ${name(t.assigneeId)} o nominare un CAIO attivo, a cui l’attività passa da sola`;
      const fresh = await markAssigneeMissing(ctx.db, ctx.tenantId, t.id, name(t.assigneeId), need, t.title);
      if (p && fresh) await pointEvent(ctx, p, 'oversight.assignee_missing', `Attività «${t.title}»: ${name(t.assigneeId)} è disattivato e non c’è nessuna persona ammessa a cui affidarla. Serve: ${need}`, { after: { taskId: t.id, need } });
      if (fresh) n++;
      continue;
    }
    // T-197: il passaggio si registra, per restituire l'attività se la persona torna attiva
    await recordHandoff(ctx.db, ctx.tenantId, t, to, t.subjectId);
    await ctx.db.update(tasks).set({ assigneeId: to }).where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, t.id), eq(tasks.status, 'open')));
    await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [to], event: 'task.assigned', title: `Hai un’attività: ${t.title}`, link: { kind: 'task', id: t.id } });
    if (p) await pointEvent(ctx, p, 'oversight.assignee_recomputed', `Attività «${t.title}» affidata a ${name(to)}: ${name(t.assigneeId)} è disattivato`, { after: { taskId: t.id, assigneeId: to } });
    n++;
  }
  return n + (await recomputeApprovers(ctx));
}

/**
 * T-197/T-200: alla riattivazione un'attività del presidio torna a chi l'aveva solo se è ancora ammesso: verifica delle
 * condizioni → Compliance o Security non esclusi (segregazione del punto); identificazione, progettazione e promemoria
 * dei dati → il responsabile attuale dell'impiego; allarme → chi oggi tiene la sospensione. Sempre attraverso il punto unico (`decideAssignment`).
 */
registerHandoffCheck('oversight', async (tx, _actor, tenantId, t, userId) => {
  const p = t.subjectId ? await loadPoint(tx, tenantId, t.subjectId) : null;
  if (!p) return { ok: false, why: 'il controllo non esiste più' };
  const system = await loadSystem(tx, tenantId, p.systemId);
  const [u] = (await tx.select({ role: users.role, active: users.active }).from(users).where(and(eq(users.tenantId, tenantId), eq(users.id, userId)))) as { role: string; active: boolean }[];
  if (!u?.active) return { ok: false, why: 'la persona non è attiva' };
  let duty: 'operational' | 'verification' = 'operational';
  if (t.category === 'oversight_assessment') {
    duty = 'verification';
    const ex = await segregationExcluded({ db: tx, tenantId }, p, system?.ownerId ?? null, 'assess');
    if (!['compliance', 'security'].includes(u.role) || ex.has(userId)) return { ok: false, why: 'non è più ammessa a verificare le condizioni di questo controllo (ruolo o segregazione)' };
  } else if (t.category === 'oversight_metrics' || t.category === 'oversight_identify' || t.category === 'oversight_design') {
    // T-200: anche il progetto del controllo (identificazione e progettazione) torna al responsabile dell'impiego
    if (system?.ownerId !== userId) return { ok: false, why: 'non risponde più dell’impiego' };
  } else if (t.category === 'oversight_alarm') {
    if (p.suspensionHolderId !== userId) return { ok: false, why: 'non tiene più il potere di sospensione' };
  } else return { ok: false, why: 'l’attività è stata affidata al CAIO e resta a lui' };
  const d = await decideAssignment(tx, tenantId, userId, duty, { systemId: p.systemId, field: `tasks.assignee_id(${t.category})`, what: t.title });
  return d.allowed ? { ok: true, why: d.reason } : { ok: false, why: d.reason };
});

export const APPROVAL_LABELS = {
  approve: 'Approva',
  approve_with_conditions: 'Approva con condizioni',
  request_integration: 'Rimanda alla progettazione',
  reject: 'Non approvare: questa decisione non può essere presa con il sistema',
};

/** Promemoria del caricamento (S.6): mese chiuso senza dati → attività al responsabile, scadenza il 10 del mese dopo. */
export async function ensureMetricsTask(ctx: EngineCtx, point: PointRow, system: SystemRow, day = ovToday()): Promise<TaskRow | null> {
  if (point.status !== 'approved') return null;
  const period = lastClosedPeriod(day);
  const [m] = await ctx.db
    .select({ id: oversightMetrics.id })
    .from(oversightMetrics)
    .where(and(eq(oversightMetrics.tenantId, ctx.tenantId), eq(oversightMetrics.decisionPointId, point.id), eq(oversightMetrics.period, period)))
    .limit(1);
  if (m) return null;
  // un promemoria per mese: quello di un mese precedente ancora aperto non impedisce quello del mese nuovo
  if ((await openTasksOfPoint(ctx, point.id)).some((t) => t.category === 'oversight_metrics' && t.facts.some((f) => f.raw === period))) return null;
  return makeTask(ctx, point, system, {
    category: 'oversight_metrics',
    title: `Caricare i dati di sorveglianza di ${monthYear(period)}`,
    assigneeId: system.ownerId,
    dueDate: uploadDue(period),
    allowedActions: [],
    note: 'Bastano cinque numeri: decisioni in totale, esaminate, prese senza esame, esiti cambiati, tempo mediano.',
    facts: [{ label: 'Periodo', value: monthYear(period), raw: period }],
  });
}

/* ---------------------------------------------------------------- creazione e descrizione */

export type IdentifyInput = {
  name: string;
  whereFormed: string;
  affects: string;
  effectType: 'legal_or_similar' | 'significant' | 'minor';
  reversibility: number;
  volumePerMonth?: number | null;
  automatedWithoutReview?: boolean;
  subjectMatter?: 'employment' | 'consumer_credit' | 'other';
};

export async function createPoint(ctx: OvCtx, system: SystemRow, input: IdentifyInput): Promise<PointRow> {
  const settings = await loadSettings(ctx.db, ctx.tenantId);
  if (!requiredBecause(system, settings.policySystemIds)) {
    throw conflict('OVERSIGHT_NOT_REQUIRED', 'Questo impiego non decide su persone: non serve un controllo umano specifico');
  }
  // numerazione per impiego sotto lock dell'impiego (due creazioni insieme non prendono lo stesso codice)
  await ctx.db.select({ id: aiSystems.id }).from(aiSystems).where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, system.id))).for('update');
  const existing = await ctx.db.select({ code: decisionPoints.code }).from(decisionPoints).where(and(eq(decisionPoints.tenantId, ctx.tenantId), eq(decisionPoints.systemId, system.id)));
  const code = `DP-${system.code}-${String(existing.length + 1).padStart(2, '0')}`;
  const [p] = await ctx.db
    .insert(decisionPoints)
    .values({
      tenantId: ctx.tenantId,
      systemId: system.id,
      code,
      name: input.name,
      whereFormed: input.whereFormed,
      affects: input.affects,
      effectType: input.effectType,
      reversibility: input.reversibility,
      volumePerMonth: input.volumePerMonth ?? null,
      automatedWithoutReview: input.automatedWithoutReview ?? false,
      subjectMatter: input.subjectMatter ?? 'other',
      status: 'draft',
      proposerId: ctx.actor.userId,
      createdAt: now(),
      updatedAt: now(),
    })
    .returning();
  const prop = proposalOf(p);
  await pointEvent(ctx, p, 'oversight.point_created', `Punto decisionale indicato; proposta ${CATEGORY_LABEL[prop.category]}`, {
    after: { code, name: p.name, effectType: p.effectType, proposedCategory: prop.category },
  });
  return startStep(ctx, p, 'identify', system);
}

export async function patchPoint(ctx: OvCtx, point: PointRow, body: Partial<IdentifyInput> & { category?: 'A' | 'B' | 'C' | 'D'; categoryRationale?: string }): Promise<PointRow> {
  if (point.step !== 'identify') throw conflict('POINT_LOCKED', 'La descrizione e la categoria si cambiano solo al passo «Quale decisione»');
  if (body.category !== undefined && !body.categoryRationale) {
    throw validationError('Spiega perché questa categoria (almeno 10 caratteri).', { field: 'categoryRationale' });
  }
  const next = { ...point, ...body } as PointRow;
  const prop = proposalOf(next);
  if (next.category === 'C' && next.effectType === 'legal_or_similar') {
    throw validationError('Una decisione con effetti giuridici o analoghi non può essere «non critica».', { field: 'category', proposed: prop.category });
  }
  if (body.category !== undefined && strict(prop.category) && !strict(body.category) && (body.categoryRationale ?? '').length < 200) {
    throw validationError('Scegliere una categoria meno prudente della proposta richiede una motivazione di almeno 200 caratteri.', { field: 'categoryRationale', proposed: prop.category });
  }
  const patch: Partial<PointRow> = {};
  for (const k of ['name', 'whereFormed', 'affects', 'effectType', 'reversibility', 'volumePerMonth', 'automatedWithoutReview', 'subjectMatter', 'category', 'categoryRationale'] as const) {
    if (body[k as keyof typeof body] !== undefined) (patch as Record<string, unknown>)[k] = body[k as keyof typeof body];
  }
  if (body.category !== undefined) patch.categoryBasis = body.category === prop.category ? prop.basis : body.category === 'C' ? 'none' : 'internal_criteria';
  if (Object.keys(patch).length === 0) return point;
  const u = await setPoint(ctx, point, patch);
  await pointEvent(
    ctx,
    u,
    'oversight.point_updated',
    body.category ? `Categoria scelta: ${CATEGORY_LABEL[body.category]}${body.category === prop.category ? ' (come la proposta)' : ` (proposta: ${prop.category})`}` : 'Descrizione aggiornata',
    {
      rationale: body.categoryRationale ?? null,
      before: Object.fromEntries(Object.keys(patch).map((k) => [k, (point as Record<string, unknown>)[k] ?? null])),
      after: { ...patch, proposedCategory: prop.category },
    },
  );
  return u;
}

export type DesignInput = {
  controlModel: 'in_the_loop' | 'sampling' | 'mixed';
  tiers?: Tiers | null;
  doubleValidation: boolean;
  suspensionHolderId?: string | null;
  technicalDisableAvailable?: 'yes' | 'no' | 'unknown' | null;
  minReviewSeconds?: MinReviewSeconds | null;
  minReviewSource?: string | null;
  knownErrorRate?: number | null;
  knownErrorSource?: string | null;
};

export async function saveDesign(ctx: OvCtx, point: PointRow, b: DesignInput): Promise<PointRow> {
  if (point.step !== 'design') throw conflict('POINT_LOCKED', 'Il controllo si progetta solo al passo «Come si controlla»');
  if (strict(point.category) && b.controlModel !== 'in_the_loop') {
    throw conflict('CATEGORY_A_NOT_REDUCIBLE', 'Per le decisioni di categoria A e D ogni caso va esaminato prima dell’effetto: niente campione né soglie.', { category: point.category });
  }
  if (b.suspensionHolderId) {
    const u = (await tenantUsers(ctx.db, ctx.tenantId)).find((x) => x.id === b.suspensionHolderId && x.active);
    if (!u || u.role === 'board') throw validationError('Persona non valida.', { field: 'suspensionHolderId' });
    // T-192: un nuovo titolare della sospensione non è un auditor né chi è in squadra in una verifica aperta (chi era già titolare resta)
    if (b.suspensionHolderId !== point.suspensionHolderId) {
      await assignField(ctx.db, ctx.tenantId, 'routes/oversight.ts#designBody.suspensionHolderId', b.suspensionHolderId, { systemId: point.systemId });
    }
  }
  const patch: Partial<PointRow> = {
    controlModel: b.controlModel,
    tiers: b.tiers ?? null,
    doubleValidation: b.doubleValidation,
    suspensionHolderId: b.suspensionHolderId ?? null,
    technicalDisableAvailable: b.technicalDisableAvailable ?? null,
    minReviewSeconds: b.minReviewSeconds ?? null,
    minReviewSource: b.minReviewSource ?? null,
    knownErrorRate: b.knownErrorRate ?? null,
    knownErrorSource: b.knownErrorSource ?? null,
    designerId: ctx.actor.userId,
  };
  const u = await setPoint(ctx, point, patch);
  await addContribution(ctx.db, ctx.tenantId, u, ctx.actor.userId, 'design');
  await pointEvent(ctx, u, 'oversight.design_saved', `Controllo: ${MODEL_LABEL[b.controlModel]}`, {
    before: { controlModel: point.controlModel, designerId: point.designerId },
    after: { controlModel: b.controlModel, doubleValidation: b.doubleValidation, suspensionHolderId: patch.suspensionHolderId, minReviewSeconds: patch.minReviewSeconds, knownErrorRate: patch.knownErrorRate, designerId: ctx.actor.userId },
  });
  return u;
}

/* ---------------------------------------------------------------- incarichi */

export type AssignmentInput = {
  userId: string;
  oversightRole: 'primary_reviewer' | 'second_reviewer' | 'escalation_authority';
  tier: 'all' | 'threshold' | 'sample' | 'uncertainty';
  authority: string;
  validFrom: string;
  validUntil?: string | null;
  qualificationRequired: boolean;
};

export async function addAssignment(ctx: OvCtx, point: PointRow, b: AssignmentInput) {
  const person = (await tenantUsers(ctx.db, ctx.tenantId)).find((x) => x.id === b.userId);
  if (!person || !person.active || person.role === 'board') throw validationError('Persona non valida.', { field: 'userId' });
  // T-192 (SoD-AUD-6/7): mai un auditor; mai chi è nella squadra di una verifica aperta o pianificata sull'impiego
  await assignField(ctx.db, ctx.tenantId, 'routes/oversight.ts#assignmentBody.userId', b.userId, { systemId: point.systemId });
  if (b.validUntil && b.validUntil < b.validFrom) throw validationError('La fine non può precedere l’inizio.', { field: 'validUntil' });
  // T-175: niente incarichi con la fine già nel passato (riscriverebbero chi era incaricato nei mesi passati)
  if (b.validUntil && b.validUntil < ovToday()) throw validationError('La fine dell’incarico non può essere nel passato.', { field: 'validUntil' });
  const current = await ctx.db
    .select()
    .from(oversightAssignments)
    .where(and(eq(oversightAssignments.tenantId, ctx.tenantId), eq(oversightAssignments.decisionPointId, point.id)));
  await assertDifferentReviewers(ctx, current, { userId: b.userId, oversightRole: b.oversightRole });
  const [a] = await ctx.db
    .insert(oversightAssignments)
    .values({
      tenantId: ctx.tenantId,
      decisionPointId: point.id,
      userId: b.userId,
      oversightRole: b.oversightRole,
      tier: b.tier,
      authority: b.authority,
      validFrom: b.validFrom,
      validUntil: b.validUntil ?? null,
      qualificationRequired: b.qualificationRequired,
      createdBy: ctx.actor.userId,
      createdAt: now(),
    })
    .returning();
  await pointEvent(ctx, point, 'oversight.assignment_added', `${ROLE_LABEL[a.oversightRole]}: ${person.name}`, {
    after: { assignmentId: a.id, userId: a.userId, oversightRole: a.oversightRole, tier: a.tier, validFrom: a.validFrom, validUntil: a.validUntil },
  });
  return { assignment: a, userName: person.name };
}

/**
 * D5 (SoD-7): primo e secondo revisore sempre persone diverse, anche se assegnati in momenti diversi. Conta ogni
 * incarico dell'altro ruolo ancora attivo o futuro (fine assente o dopo oggi). Ripetuto a ogni modifica (T-175).
 */
async function assertDifferentReviewers(ctx: Pick<EngineCtx, 'db' | 'tenantId'>, all: AssignmentRow[], a: Pick<AssignmentRow, 'userId' | 'oversightRole'> & { id?: string }) {
  const otherRole = a.oversightRole === 'primary_reviewer' ? 'second_reviewer' : a.oversightRole === 'second_reviewer' ? 'primary_reviewer' : null;
  if (!otherRole) return;
  const others = all.filter((x) => x.id !== a.id && x.oversightRole === otherRole && (!x.validUntil || x.validUntil > ovToday()));
  if (others.some((x) => x.userId === a.userId)) {
    throw new AppError(400, 'SAME_PERSON_DOUBLE_VALIDATION', 'Primo e secondo revisore devono essere due persone diverse.', { rule: 'SoD-7', field: 'userId' });
  }
  // giro 23 (T-229): «persone diverse» vale con le origini (chi ha creato, invitato o nominato l'altro revisore, o il contrario)
  const why = await partyReasonOf(ctx.db, ctx.tenantId, partiesOf(...others.map((x) => [x.userId, `è ${otherRole === 'primary_reviewer' ? 'primo' : 'secondo'} revisore`] as const)), a.userId);
  if (why) throw new AppError(400, 'SAME_PERSON_DOUBLE_VALIDATION', `Primo e secondo revisore devono essere due persone diverse e senza legami: questa persona ${why}.`, { rule: 'SoD-7', field: 'userId', partyReason: why });
}

/**
 * Fine di un incarico (T-175). Un incarico si chiude o se ne anticipa la fine; non si riapre né si allunga (per
 * riaprirlo se ne crea uno nuovo, che ripassa dai controlli). La fine non è mai nel passato né prima dell'inizio.
 * - incarico già chiuso (fine ≤ oggi) → 400 `ASSIGNMENT_CLOSED`;
 * - fine dopo quella attuale → 400 `ASSIGNMENT_END_NOT_EXTENDABLE`;
 * - fine nel passato o prima dell'inizio → 400 `VALIDATION_ERROR` (`field: validUntil`).
 * Se dopo la modifica l'incarico resta attivo, SoD-7 è ricontrollata.
 */
export async function endAssignment(ctx: OvCtx, point: PointRow, assignmentId: string, validUntil: string) {
  const [a] = await ctx.db
    .select()
    .from(oversightAssignments)
    .where(and(eq(oversightAssignments.tenantId, ctx.tenantId), eq(oversightAssignments.id, assignmentId)))
    .for('update');
  if (!a || a.decisionPointId !== point.id) throw new AppError(404, 'NOT_FOUND', 'Incarico non trovato');
  if (validUntil < a.validFrom) throw validationError('La fine non può precedere l’inizio.', { field: 'validUntil' });
  const today = ovToday();
  if (a.validUntil && a.validUntil <= today) {
    throw new AppError(400, 'ASSIGNMENT_CLOSED', 'Questo incarico è già chiuso e non si riapre: per incaricare di nuovo la persona crea un incarico nuovo.', { field: 'validUntil', validUntil: a.validUntil });
  }
  if (validUntil < today) throw validationError('La fine dell’incarico non può essere nel passato: al più presto oggi.', { field: 'validUntil' });
  if (a.validUntil && validUntil > a.validUntil) {
    throw new AppError(400, 'ASSIGNMENT_END_NOT_EXTENDABLE', 'La fine di un incarico si può solo anticipare: per prolungarlo crea un incarico nuovo.', { field: 'validUntil', validUntil: a.validUntil });
  }
  if (validUntil > today) {
    const all = await ctx.db
      .select()
      .from(oversightAssignments)
      .where(and(eq(oversightAssignments.tenantId, ctx.tenantId), eq(oversightAssignments.decisionPointId, point.id)));
    await assertDifferentReviewers(ctx, all, a);
  }
  const [u] = await ctx.db
    .update(oversightAssignments)
    .set({ validUntil })
    .where(and(eq(oversightAssignments.tenantId, ctx.tenantId), eq(oversightAssignments.id, a.id)))
    .returning();
  const name = (await tenantUsers(ctx.db, ctx.tenantId)).find((x) => x.id === a.userId)?.name ?? '';
  await pointEvent(ctx, point, 'oversight.assignment_ended', `${validUntil <= today ? 'Fine' : 'Fine fissata'} dell’assegnazione di ${name} dal ${fmtDay(validUntil)}`, {
    before: { validUntil: a.validUntil },
    after: { assignmentId: a.id, validUntil },
  });
  return { assignment: u, userName: name };
}

/* ---------------------------------------------------------------- quattro condizioni */

export type AssessmentInput = Record<'competence' | 'authority' | 'timeAndLoad' | 'traceability', { result: ConditionAnswer['result']; note?: string; evidenceDocumentId?: string | null; shiftMinutes?: number | null; targetPerShift?: number | null }>;
const FIELD_OF: Record<string, keyof AssessmentInput> = { competence: 'competence', authority: 'authority', time_and_load: 'timeAndLoad', traceability: 'traceability' };

export async function saveAssessment(ctx: OvCtx, point: PointRow, ownerId: string | null, b: AssessmentInput) {
  if ((await segregationExcluded(ctx, point, ownerId, 'assess')).has(ctx.actor.userId)) {
    throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'Chi ha progettato il controllo o è responsabile dell’impiego non verifica le quattro condizioni', { rule: 'SoD-OVS-1' });
  }
  if (point.step !== 'conditions') throw conflict('POINT_LOCKED', 'Le quattro condizioni si verificano al passo «Quattro condizioni»');
  const docs = new Set(
    (await ctx.db.select({ id: oversightDocuments.id }).from(oversightDocuments).where(eq(oversightDocuments.tenantId, ctx.tenantId))).map((d) => d.id),
  );
  const out: Record<string, ConditionAnswer> = {};
  for (const [key] of CONDITIONS) {
    const field = FIELD_OF[key];
    const c = b[field];
    const note = (c.note ?? '').trim();
    const min = c.result === 'not_satisfied' ? 10 : 50;
    if (c.evidenceDocumentId && !docs.has(c.evidenceDocumentId.toLowerCase())) throw validationError('Documento non valido.', { field: `${field}.evidenceDocumentId` });
    if (!c.evidenceDocumentId && note.length < min) throw validationError(`Scrivi il riscontro: almeno ${min} caratteri.`, { field: `${field}.note` });
    out[key] = {
      result: c.result,
      note,
      evidenceDocumentId: c.evidenceDocumentId?.toLowerCase() ?? null,
      ...(field === 'timeAndLoad' ? { shiftMinutes: c.shiftMinutes ?? null, targetPerShift: c.targetPerShift ?? null } : {}),
    };
  }
  const [a] = await ctx.db
    .insert(oversightAssessments)
    .values({ tenantId: ctx.tenantId, decisionPointId: point.id, pointVersion: point.version, conditions: out, assessedBy: ctx.actor.userId, assessedAt: now() })
    .returning();
  await addContribution(ctx.db, ctx.tenantId, point, ctx.actor.userId, 'assessment');
  const counts = (['satisfied', 'partial', 'not_satisfied'] as const).map((r) => Object.values(out).filter((c) => c.result === r).length);
  await pointEvent(ctx, point, 'oversight.conditions_assessed', `Quattro condizioni: ${counts[0]} soddisfatte, ${counts[1]} in parte, ${counts[2]} non soddisfatte`, {
    after: { assessmentId: a.id, version: point.version, results: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.result])) },
  });
  return a;
}

/* ---------------------------------------------------------------- dati mensili (S.5, S.6) */

export type MetricsInput = {
  period: string;
  totalCritical: number;
  reviewed: number;
  autoWithoutReview: number;
  deviations: number;
  medianReviewSeconds?: MinReviewSeconds | null;
  uncertainCases?: number | null;
  uncertainDeviations?: number | null;
  missingOrRepeatedReasons?: number | null;
};
export type MetricsProblem = { status: number; code: string; message: string; field: string };

/** Regole dei dati mensili oltre lo schema chiuso (stesse per il caricamento a mano e per il CSV). */
export function metricsProblem(b: MetricsInput, hasBasis: boolean, day = ovToday(), activationDate: string | null = null): MetricsProblem | null {
  const bad = (field: string, message: string): MetricsProblem => ({ status: 400, code: 'VALIDATION_ERROR', message, field });
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(b.period)) return bad('period', 'Indica il mese (AAAA-MM).');
  if (b.period > lastClosedPeriod(day)) return bad('period', 'Si caricano solo mesi già chiusi.');
  // T-176: niente periodi assurdi (anno 1, 1999): al più 24 mesi chiusi, mai prima dell'entrata in esercizio
  const first = firstAllowedPeriod(day, activationDate);
  if (b.period < first) {
    return bad('period', `Mese troppo vecchio: si caricano i dati da ${monthYear(first)} in poi${activationDate && activationDate.slice(0, 7) === first ? ' (entrata in esercizio dell’impiego)' : ' (al più 24 mesi indietro)'}.`);
  }
  if (b.reviewed + b.autoWithoutReview !== b.totalCritical) {
    return bad('totalCritical', `Le decisioni esaminate (${b.reviewed}) più quelle senza esame (${b.autoWithoutReview}) devono dare il totale (${b.totalCritical}).`);
  }
  if (b.deviations > b.reviewed) return bad('deviations', 'Gli esiti cambiati non possono essere più delle decisioni esaminate.');
  if (b.uncertainCases != null && b.uncertainCases > b.totalCritical) return bad('uncertainCases', 'I casi incerti non possono essere più del totale.');
  if (b.uncertainDeviations != null && (b.uncertainCases == null || b.uncertainDeviations > b.uncertainCases)) {
    return bad('uncertainDeviations', 'Gli esiti cambiati sui casi incerti non possono essere più dei casi incerti.');
  }
  if (b.uncertainDeviations != null && b.uncertainDeviations > b.deviations) return bad('uncertainDeviations', 'Gli esiti cambiati sui casi incerti non possono essere più degli esiti cambiati.');
  if (b.missingOrRepeatedReasons != null && b.missingOrRepeatedReasons > b.reviewed) return bad('missingOrRepeatedReasons', 'Le motivazioni mancanti o ripetute non possono essere più delle decisioni esaminate.');
  if (b.medianReviewSeconds != null && !hasBasis) {
    return { status: 409, code: 'TIME_DATA_BASIS_MISSING', message: 'Per caricare i tempi registra prima la base: chi è informato e perché.', field: 'medianReviewSeconds' };
  }
  return null;
}

const EARLY_PREFIX = 'Verifica anticipata dell’effettività';
/** Versioni ammesse dei dati di uno stesso mese per punto (la prima più quattro correzioni). */
export const MAX_METRICS_VERSIONS = 5;

/** Verifica anticipata aperta (o dichiarata eseguita) del punto, se c'è. */
export async function earlyVerificationOf(db: EngineCtx['db'], tenantId: string, pointId: string, statuses: string[] = ['open', 'declared_done', 'under_review']) {
  const [a] = await db
    .select()
    .from(actions)
    .where(
      and(
        eq(actions.tenantId, tenantId),
        eq(actions.originType, 'oversight'),
        eq(actions.originId, pointId),
        // T-199: dalla classificazione immutabile, non dal titolo (che il verificato poteva cambiare)
        eq(actions.dutyKind, 'early_verification'),
        inArray(actions.status, statuses),
      ),
    )
    .orderBy(desc(actions.createdAt), desc(actions.id))
    .limit(1);
  return a ?? null;
}

export async function recordMetrics(ctx: OvCtx, point: PointRow, system: SystemRow, b: MetricsInput, source: 'manual' | 'csv') {
  const settings = await loadSettings(ctx.db, ctx.tenantId);
  const prev = await ctx.db
    .select({ version: oversightMetrics.version })
    .from(oversightMetrics)
    .where(and(eq(oversightMetrics.tenantId, ctx.tenantId), eq(oversightMetrics.decisionPointId, point.id), eq(oversightMetrics.period, b.period)))
    .orderBy(desc(oversightMetrics.version))
    .limit(1);
  const version = (prev[0]?.version ?? 0) + 1;
  // residuo T-180: lo stesso mese caricato in file o chiamate separate non crea versioni senza limite (il punto è già
  // bloccato FOR UPDATE da chi chiama: due caricamenti insieme non superano il tetto)
  if (version > MAX_METRICS_VERSIONS) {
    throw new AppError(
      409,
      'METRICS_VERSION_LIMIT',
      `I dati di ${monthYear(b.period)} sono già stati caricati ${MAX_METRICS_VERSIONS} volte per questo punto: non si possono caricare altre versioni. Se i numeri sono ancora sbagliati, annotalo e chiedi al CAIO di valutarlo.`,
      { field: 'period', period: b.period, maxVersions: MAX_METRICS_VERSIONS },
    );
  }
  const [m] = await ctx.db
    .insert(oversightMetrics)
    .values({
      tenantId: ctx.tenantId,
      decisionPointId: point.id,
      period: b.period,
      version,
      totalCritical: b.totalCritical,
      reviewed: b.reviewed,
      autoWithoutReview: b.autoWithoutReview,
      deviations: b.deviations,
      medianReviewSeconds: b.medianReviewSeconds ?? null,
      uncertainCases: b.uncertainCases ?? null,
      uncertainDeviations: b.uncertainDeviations ?? null,
      missingOrRepeatedReasons: b.missingOrRepeatedReasons ?? null,
      source,
      importedBy: ctx.actor.userId,
      importedAt: now(),
    })
    .returning();
  await pointEvent(ctx, point, 'oversight.metrics_imported', `Caricati i dati di ${monthYear(m.period)}${version > 1 ? ` (versione ${version}: la precedente resta leggibile)` : ''}`, {
    after: { period: m.period, version, source, totalCritical: m.totalCritical, reviewed: m.reviewed, autoWithoutReview: m.autoWithoutReview, deviations: m.deviations },
  });
  // il promemoria di quel mese si chiude da solo
  for (const t of await openTasksOfPoint(ctx, point.id)) {
    if (t.category === 'oversight_metrics' && t.facts.some((f) => f.raw === m.period)) await closeTask(ctx, t);
  }
  const signals = signalsOf(point, m, settings.thresholds);
  const actionsCreated: { id: string; code: string; kind: 'early_verification' }[] = [];
  const alarm = signals.find((s) => s.level === 'alarm');
  if (alarm) {
    const states = await loadStates(ctx.db, ctx.tenantId, [point]);
    const state = states.get(point.id)!;
    if (!(await earlyVerificationOf(ctx.db, ctx.tenantId, point.id))) {
      const owner = await pickEarlyVerifier(ctx, state);
      if (owner) {
        const a = await createAction(
          ctx,
          {
            originType: 'oversight',
            originId: point.id,
            systemId: point.systemId,
            kind: 'detective',
            title: `${EARLY_PREFIX}: ${lower(point.name)}`.slice(0, 200),
            ownerId: owner,
            dueDate: addDaysTo(ovToday(), OVERSIGHT_DECISIONS.earlyVerificationDays),
            closureCriterion: 'Esame effettivo verificato su un campione di casi del periodo, con l’esito registrato',
            expectedEvidence: 'Rapporto di verifica con il campione esaminato',
          },
          { skipChecks: true, dutyKind: 'early_verification' },
        );
        actionsCreated.push({ id: a.id, code: a.code, kind: 'early_verification' });
        const ownerName = (await tenantUsers(ctx.db, ctx.tenantId)).find((u) => u.id === owner)?.name ?? '';
        await pointEvent(ctx, point, 'oversight.early_verification_requested', `Allarme: verifica anticipata ${a.code} affidata a ${ownerName}`, {
          actor: null,
          after: { actionId: a.id, code: a.code, ownerId: owner, signal: alarm.key, period: m.period },
        });
      }
    }
    if (point.suspensionHolderId && !(await openTasksOfPoint(ctx, point.id)).some((t) => t.category === 'oversight_alarm')) {
      await makeTask(ctx, point, system, {
        category: 'oversight_alarm',
        title: `Valuta se sospendere «${point.name}»`,
        assigneeId: point.suspensionHolderId,
        dueDate: addDaysTo(ovToday(), OVERSIGHT_DECISIONS.alarmTaskDays),
        consequence: 'Finché nessuno valuta, la decisione continua a essere presa con un controllo che i dati dicono non reale.',
        facts: [
          { label: 'Segnale', value: alarm.sentence },
          { label: 'Periodo', value: monthYear(m.period), raw: m.period },
        ],
        urgent: true,
      });
    }
  }
  return { metrics: m, signals, actionsCreated };
}

/* ---------------------------------------------------------------- documenti e base dei tempi */

export async function addDocument(ctx: OvCtx, file: { storageKey: string; sha256: string; mimeType: string; sizeBytes: number; filename: string }, title: string) {
  const [d] = await ctx.db
    .insert(oversightDocuments)
    .values({ tenantId: ctx.tenantId, title, ...file, uploadedBy: ctx.actor.userId, uploadedAt: now() })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'oversight.document_uploaded',
    entityType: 'oversight_document',
    entityId: d.id,
    systemId: null,
    summary: `Sorveglianza umana: caricato il documento «${title}»`,
    after: { documentId: d.id, sha256: d.sha256, sizeBytes: d.sizeBytes, mimeType: d.mimeType },
  });
  return d;
}

/**
 * Base per i dati sui tempi (S.5). Una per ambito: la nuova revoca la precedente dello stesso ambito (mai cancellata).
 * Registro: UNA voce `oversight.time_basis_registered` (entityType `time_data_basis`); con ambito impiego porta
 * l'impiego (storia dell'impiego), con ambito organizzazione `systemId` null (registro dell'organizzazione). La storia
 * dei punti la mostra leggendo le basi che li riguardano (vedi view.ts): niente copie della stessa voce per punto.
 */
export async function registerTimeBasis(ctx: OvCtx, b: { scope: 'tenant' | 'system'; systemId?: string | null; documentId: string; workersInformedAt: string }) {
  let system: SystemRow | null = null;
  if (b.scope === 'system') {
    system = b.systemId ? await loadSystem(ctx.db, ctx.tenantId, b.systemId.toLowerCase()) : null;
    if (!system) throw validationError('Impiego non valido.', { field: 'systemId' });
  } else if (b.systemId) {
    throw validationError('Con l’ambito «organizzazione» non si indica un impiego.', { field: 'systemId' });
  }
  const [doc] = await ctx.db
    .select()
    .from(oversightDocuments)
    .where(and(eq(oversightDocuments.tenantId, ctx.tenantId), eq(oversightDocuments.id, b.documentId.toLowerCase())));
  if (!doc) throw validationError('Documento non valido.', { field: 'documentId' });
  if (b.workersInformedAt > ovToday()) throw validationError('Indica quando le persone sono state informate (non nel futuro).', { field: 'workersInformedAt' });
  const t = now();
  const current = (await activeBases(ctx.db, ctx.tenantId)).filter((x) => x.scope === b.scope && (x.systemId ?? null) === (system?.id ?? null));
  for (const x of current) {
    await ctx.db.update(oversightTimeBases).set({ revokedAt: t }).where(and(eq(oversightTimeBases.tenantId, ctx.tenantId), eq(oversightTimeBases.id, x.id)));
  }
  const [basis] = await ctx.db
    .insert(oversightTimeBases)
    .values({ tenantId: ctx.tenantId, scope: b.scope, systemId: system?.id ?? null, documentId: doc.id, workersInformedAt: b.workersInformedAt, registeredBy: ctx.actor.userId, registeredAt: t })
    .returning();
  const where = b.scope === 'tenant' ? 'per tutta l’organizzazione' : `per ${system!.name}`;
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'oversight.time_basis_registered',
    entityType: 'time_data_basis',
    entityId: basis.id,
    systemId: system?.id ?? null,
    summary: `Registrata la base per i dati sui tempi ${where}: persone informate il ${fmtDayYear(b.workersInformedAt)} («${doc.title}»)`,
    before: current.length ? { revoked: current.map((x) => x.id) } : null,
    after: { basisId: basis.id, scope: basis.scope, systemId: basis.systemId, documentId: doc.id, workersInformedAt: basis.workersInformedAt },
  });
  return { basis, documentTitle: doc.title };
}

/** Policy interna dell'organizzazione (D2): impieghi per cui si chiede la sorveglianza anche senza AI Act o persone. */
export async function setInternalPolicy(ctx: OvCtx, b: { systemIds: string[]; note?: string | null }) {
  const ids = [...new Set(b.systemIds.map((x) => x.toLowerCase()))];
  for (const id of ids) {
    if (!(await loadSystem(ctx.db, ctx.tenantId, id))) throw validationError('Impiego non valido.', { field: 'systemIds' });
  }
  const before = await loadSettings(ctx.db, ctx.tenantId);
  await ctx.db
    .insert(oversightSettings)
    .values({ tenantId: ctx.tenantId, internalPolicySystemIds: ids, internalPolicyNote: b.note ?? null, updatedBy: ctx.actor.userId, updatedAt: now() })
    .onConflictDoUpdate({ target: oversightSettings.tenantId, set: { internalPolicySystemIds: ids, internalPolicyNote: b.note ?? null, updatedBy: ctx.actor.userId, updatedAt: now() } });
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'oversight.internal_policy_updated',
    entityType: 'oversight_settings',
    entityId: ctx.tenantId,
    systemId: null,
    summary: `Sorveglianza umana: policy interna aggiornata (${ids.length} ${ids.length === 1 ? 'impiego' : 'impieghi'} nel perimetro per policy)`,
    rationale: b.note ?? null,
    before: { systemIds: [...before.policySystemIds] },
    after: { systemIds: ids },
  });
  return ids;
}

/* ---------------------------------------------------------------- agganci alle attività */

async function pointOfTask(ctx: EngineCtx, task: TaskRow, lock = true) {
  if (task.subjectType !== 'decision_point' || !task.subjectId) throw new Error('attività senza punto decisionale');
  const p = await loadPoint(ctx.db, ctx.tenantId, task.subjectId, lock);
  if (!p) throw new AppError(404, 'NOT_FOUND', 'Punto decisionale non trovato');
  const system = await loadSystem(ctx.db, ctx.tenantId, p.systemId);
  if (!system) throw new AppError(404, 'NOT_FOUND', 'Punto decisionale non trovato');
  return { p, system };
}

const STEP_OF: Record<string, string> = { oversight_identify: 'identify', oversight_design: 'design', oversight_assessment: 'conditions', oversight_approval: 'approval' };

/** Prima di chiudere un passo: il punto deve essere ancora a quel passo (il gate lo valuta chi registra l'aggancio). */
export async function assertCurrentStep(ctx: EngineCtx, task: TaskRow) {
  const { p } = await pointOfTask(ctx, task);
  if (STEP_OF[task.category] && p.step !== STEP_OF[task.category]) throw conflict('WORKFLOW_STATE_CHANGED', 'Il punto decisionale non è più a questo passo');
}

export async function afterStepComplete(ctx: EngineCtx, task: TaskRow) {
  const { p, system } = await pointOfTask(ctx, task);
  if (task.category === 'oversight_identify') {
    await pointEvent(ctx, p, 'oversight.step_completed', `Categoria confermata: ${CATEGORY_LABEL[p.category ?? ''] ?? '—'}`, { after: { step: 'identify', category: p.category } });
    await startStep(ctx, p, 'design', system);
  } else if (task.category === 'oversight_design') {
    const q = p.designerId ? p : await setPoint(ctx, p, { designerId: ctx.actor?.userId ?? null });
    // chi chiude il passo «Come si controlla» se ne assume il progetto: è un contributore (T-174)
    if (ctx.actor?.userId) await addContribution(ctx.db, ctx.tenantId, q, ctx.actor.userId, 'design');
    await pointEvent(ctx, q, 'oversight.step_completed', `Controllo progettato: ${MODEL_LABEL[q.controlModel ?? ''] ?? '—'}`, { after: { step: 'design', controlModel: q.controlModel } });
    await startStep(ctx, q, 'conditions', system);
  } else if (task.category === 'oversight_assessment') {
    await pointEvent(ctx, p, 'oversight.step_completed', 'Quattro condizioni verificate: inviato per l’approvazione', { after: { step: 'conditions' } });
    await startStep(ctx, p, 'approval', system);
  } else if (task.category === 'oversight_alarm') {
    await pointEvent(ctx, p, 'oversight.alarm_reviewed', 'Allarme valutato dal titolare della sospensione', { rationale: task.outcomeRationale ?? null });
  }
}

/** Controlli dell'approvazione prima del gate: SoD-OVS-2 (403 con la regola) e A/D solo al CAIO. */
export async function approvalPrecheck(ctx: EngineCtx, task: TaskRow, action: string) {
  const { p, system } = await pointOfTask(ctx, task);
  if (p.step !== 'approval') throw conflict('WORKFLOW_STATE_CHANGED', 'Il punto decisionale non è più in approvazione');
  const [a] = await ctx.db
    .select()
    .from(oversightAssessments)
    .where(and(eq(oversightAssessments.tenantId, ctx.tenantId), eq(oversightAssessments.decisionPointId, p.id)))
    .orderBy(desc(oversightAssessments.assessedAt), desc(oversightAssessments.id))
    .limit(1);
  const me = ctx.actor!.userId;
  const excluded = await segregationExcluded(ctx, p, system.ownerId, 'approve', a?.assessedBy ?? null);
  // T-180: nell'attività custodita (nessun approvatore ammesso) il CAIO può solo rimandare alla progettazione, anche se
  // ha progettato o verificato: approvare o respingere resta vietato (SoD-OVS-2, sotto).
  if (excluded.has(me) && isCustodianTask(task) && action === 'request_integration' && ctx.actor!.role === 'caio') return;
  if (excluded.has(me)) {
    throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'Chi ha progettato o verificato il controllo, o è responsabile dell’impiego (o è legato a loro per origine), non lo approva', { rule: 'SoD-OVS-2', taskId: task.id, partyReason: excluded.get(me) ?? null });
  }
  // T-190: il vertice approva un controllo umano solo come approvatore di riserva (nessun approvatore ordinario ammesso)
  if (!boardApprovesOnlyAsFallback(ctx.actor!.role, isBoardFallbackTask(task)).allowed) throw forbidden('Il vertice approva un controllo umano solo come approvatore di riserva');
  if (ctx.actor!.role === 'compliance' && strict(p.category) && (action === 'approve' || action === 'approve_with_conditions')) {
    throw forbidden('Le decisioni di categoria A e D le approva il CAIO');
  }
}

/** Effetti della decisione sull'approvazione (dopo la chiusura dell'attività, nella stessa transazione). */
export async function approvalDecided(ctx: EngineCtx, task: TaskRow, input: { action: string; rationale: string; conditions: string[] }) {
  const { p, system } = await pointOfTask(ctx, task);
  const actor = ctx.actor!;
  if (input.action === 'approve' || input.action === 'approve_with_conditions') {
    const prior = await ctx.db
      .select({ version: decisionPointVersions.version })
      .from(decisionPointVersions)
      .where(and(eq(decisionPointVersions.tenantId, ctx.tenantId), eq(decisionPointVersions.decisionPointId, p.id)))
      .orderBy(desc(decisionPointVersions.version))
      .limit(1);
    const version = prior[0] ? Math.max(p.version, prior[0].version + 1) : p.version;
    const t = now();
    // audit-0.7.0 (residuo): l'approvazione si registra con una funzione del database che controlla chi approva (riga in
    // sola aggiunta); solo così la versione del punto può avanzare
    await ctx.db.execute(sql`select record_point_approval(${ctx.tenantId}::uuid, ${p.id}::uuid, ${task.id}::uuid, ${actor.userId}::uuid, ${input.action}::text, ${version}::int)`);
    const u = await setPoint(ctx, p, { status: 'approved', step: null, approvedBy: actor.userId, approvedAt: t, approvalConditions: input.conditions, version, needsReviewSince: null });
    await ctx.db.insert(decisionPointVersions).values({ tenantId: ctx.tenantId, decisionPointId: p.id, version, approvedBy: actor.userId, approvedAt: t, decisionAction: input.action, snapshot: snapshotOf(u) });
    await pointEvent(ctx, u, 'oversight.point_approved', `${input.action === 'approve' ? 'Approvato' : 'Approvato con condizioni'} (versione ${version})`, {
      rationale: input.rationale,
      before: { status: p.status, version: p.version },
      after: { status: 'approved', version, conditions: input.conditions },
    });
    // D9: le condizioni «in parte» diventano azioni con responsabile e scadenza (+60 giorni)
    const [a] = await ctx.db
      .select()
      .from(oversightAssessments)
      .where(and(eq(oversightAssessments.tenantId, ctx.tenantId), eq(oversightAssessments.decisionPointId, p.id)))
      .orderBy(desc(oversightAssessments.assessedAt), desc(oversightAssessments.id))
      .limit(1);
    // lavoro (azioni sulle condizioni «in parte»), non una decisione: HR per la competenza, poi il responsabile
    const hr = await firstOf(ctx, ['hr'], NONE);
    const fallback = system.ownerId ?? (await firstOf(ctx, ['caio'], NONE));
    for (const [key] of CONDITIONS) {
      if (a?.conditions[key]?.result !== 'partial') continue;
      const owner = key === 'competence' && hr ? hr : fallback;
      if (!owner) continue;
      const r = await createAction(
        ctx as OvCtx,
        {
          originType: 'oversight',
          originId: p.id,
          systemId: p.systemId,
          kind: 'corrective',
          title: `Correggere la condizione «${COND_SHORT[key]}»: ${lower(p.name)}`.slice(0, 200),
          ownerId: owner,
          dueDate: addDaysTo(ovToday(), OVERSIGHT_DECISIONS.partialActionDays),
          closureCriterion: `La condizione «${COND_SHORT[key]}» risulta soddisfatta alla prossima verifica`,
          expectedEvidence: 'Documento che mostra la correzione',
        },
        { skipChecks: true },
      );
      await pointEvent(ctx, u, 'oversight.action_created', `Azione ${r.code} per la condizione «${COND_SHORT[key]}»`, { after: { actionId: r.id, code: r.code, condition: key } });
    }
    await ensureMetricsTask(ctx, u, system);
    return;
  }
  if (input.action === 'request_integration') {
    // T-190: ogni rimando apre un nuovo giro di progettazione, che serve solo alla storia: chi ha già progettato o
    // verificato questa versione resta escluso dall'approvazione (i contributori non si azzerano mai dentro la stessa
    // versione). Il giro avanza nello stesso aggiornamento del passo (trigger del database: solo approvazione → progettazione).
    const custodian = isCustodianTask(task);
    const next = await startStep(ctx, p, 'design', system, { designRound: p.designRound + 1 });
    await pointEvent(
      ctx,
      next,
      'oversight.returned_to_design',
      `Rimandato alla progettazione${custodian ? ' dal custode' : ''}: giro ${next.designRound + 1}. Chi ha già progettato o verificato questa versione resta escluso dall’approvazione`,
      { rationale: input.rationale, before: { step: 'approval', designRound: p.designRound }, after: { step: 'design', designRound: next.designRound } },
    );
    return;
  }
  if (input.action === 'reject') {
    await setPoint(ctx, p, { status: 'rejected', step: null });
    await pointEvent(ctx, p, 'oversight.point_rejected', 'Non approvato: questa decisione non può essere presa con il sistema così com’è', {
      rationale: input.rationale,
      before: { status: p.status },
      after: { status: 'rejected' },
    });
    return;
  }
  throw new AppError(400, 'ACTION_NOT_ALLOWED', 'Azione non prevista per questa attività');
}

/* ---------------------------------------------------------------- lavoro mensile (orologio delle scadenze) */

/**
 * Promemoria mensile (S.6): per ogni punto approvato senza dati dell'ultimo mese chiuso, attività al responsabile con
 * scadenza il 10. Idempotente: la chiave dell'orologio è per punto e mese, e non si apre un secondo promemoria.
 */
export async function runOversightMonthly(
  ctx: EngineCtx,
  day: string,
  fire: (key: string, rule: string, entityType: string, entityId: string, fn: () => Promise<void>) => Promise<boolean>,
): Promise<number> {
  const points = await ctx.db.select().from(decisionPoints).where(and(eq(decisionPoints.tenantId, ctx.tenantId), eq(decisionPoints.status, 'approved')));
  const period = lastClosedPeriod(day);
  let n = 0;
  for (const p of points) {
    const system = await loadSystem(ctx.db, ctx.tenantId, p.systemId);
    if (!system || system.lifecycleStatus === 'retired') continue;
    let created = false;
    const fired = await fire(`oversight:${p.id}:metrics:${period}`, 'oversight_metrics', 'decision_point', p.id, async () => {
      created = !!(await ensureMetricsTask(ctx, p, system, day));
    });
    if (fired && created) n++;
  }
  return n;
}

/** Per le viste: chi è la persona (nome) — evita di esporre altro. */
export async function userNameMap(db: EngineCtx['db'], tenantId: string): Promise<Map<string, string>> {
  return new Map((await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.tenantId, tenantId))).map((u) => [u.id, u.name]));
}

export type { Signal };
export { basisFor };
