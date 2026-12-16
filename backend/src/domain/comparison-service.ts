/**
 * Riferimenti del «Confronto» (contratto conf-0.1.0, §7): impostare, alzare, proporre di abbassare o ritirare, decidere.
 *
 * - Primo riferimento o valore più severo → in vigore subito (il precedente è sostituito dal database).
 * - Valore più basso o ritiro → «in attesa di decisione»: lo decide un'altra persona scelta dal punto unico
 *   (`pickTaskDecider`, regola `DECISION_RULES.comparison_reference_lowering`, SoD-CON-1); fino ad allora vale il
 *   riferimento attuale. Il database ricalcola `lowers` e rifiuta un'approvazione di chi ha proposto.
 * - Senza nessuno ammesso a decidere la proposta decade (`registerLapse`), come ogni riduzione della tutela.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Executor, Tx } from '../db/client.js';
import { activeModules } from './modules.js';
import type { Principal } from '../auth/types.js';
import { tasks, users } from '../db/schema.js';
import { comparisonReferences } from '../db/schema-comparison.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, notFound, validationError } from '../errors.js';
import { enqueueNotification } from '../notifications/index.js';
import { markAssigneeMissing } from './assignments.js';
import { assertAllowed, boardFallbackFacts, decideComparisonAct, pickTaskDecider, withOrigins, type TaskLike } from './policy.js';
import { assertCanPropose, registerLapse } from './lapse.js';
import { decide as engineDecide, registerStandaloneHandler, type DecisionInput, type EngineCtx, type TaskRow } from '../workflow/engine.js';
import { registerTaskVisibility } from '../workflow/task-visibility.js';
import { addDays, today } from '../util/dates.js';
import { now } from '../util/clock.js';
import { COMPARISON_MODULE, COMPARISON_READERS, INDICATOR_LABELS, KIND_LABELS, LOWERING_CATEGORY, LOWERING_DUE_DAYS, ROLE_TEXT, dayText, pct, type IndicatorKey } from './comparison-texts.js';

type RefRow = typeof comparisonReferences.$inferSelect;
export type ReferenceInput = { indicatorKey: IndicatorKey; kind: 'internal_target' | 'external_cited'; value: number; sourceText?: string | null; rationale: string };

const label = (k: string) => INDICATOR_LABELS[k as IndicatorKey] ?? k;

/** Presidio acceso (409) e ruolo che legge il confronto (403): dal punto unico. */
export async function comparisonGuard(db: Executor, p: Principal): Promise<void> {
  if (!(await activeModules(db, p.tenantId)).has(COMPARISON_MODULE)) {
    throw conflict('MODULE_INACTIVE', 'Il presidio «Confronto» non è attivo', { module: COMPARISON_MODULE });
  }
  assertAllowed(await decideComparisonAct(db, p.tenantId, { userId: p.userId, role: p.role }, { act: 'view' }));
}
const MEANWHILE = 'Fino alla decisione vale il riferimento attuale.';

/** Un abbassamento alla volta per indicatore; le scritture concorrenti sullo stesso indicatore si mettono in fila. */
async function lockIndicator(db: Tx, tenantId: string, key: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`comparison:${tenantId}:${key}`}))`);
}

async function current(db: Tx, tenantId: string, key: string) {
  const rows = await db
    .select()
    .from(comparisonReferences)
    .where(and(eq(comparisonReferences.tenantId, tenantId), eq(comparisonReferences.indicatorKey, key), sql`${comparisonReferences.status} in ('active','awaiting_decision')`));
  return { active: rows.find((r) => r.status === 'active') ?? null, pending: rows.find((r) => r.status === 'awaiting_decision') ?? null };
}

/** La proposta prima che esista: le parti in causa sono chi propone (e, nella regola, le sue origini). */
const lowerTaskLike = (indicatorKey: string, proposedBy: string): TaskLike => ({
  category: LOWERING_CATEGORY,
  subjectType: 'comparison_reference',
  subjectId: null,
  resolvesCondition: `comparison_indicator:${indicatorKey}`,
  assessedBy: proposedBy,
  requestedBy: proposedBy,
  systemId: null,
});

/** Un abbassamento in attesa superato da un valore più severo: l'attività si annulla, resta l'evento. */
async function supersedePending(db: Tx, p: Principal, pend: RefRow, byId: string, why: string) {
  if (pend.taskId) {
    await db
      .update(tasks)
      .set({ status: 'cancelled', outcome: 'superseded', outcomeRationale: why, completedAt: now() })
      .where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.id, pend.taskId), eq(tasks.status, 'open')));
  }
  await db.update(comparisonReferences).set({ status: 'superseded', supersededBy: byId, endedAt: now() }).where(and(eq(comparisonReferences.tenantId, p.tenantId), eq(comparisonReferences.id, pend.id)));
}

/**
 * Imposta, alza o propone di abbassare un riferimento. Il ruolo lo dice il punto unico; se il nuovo valore è più basso
 * di quello in vigore nasce una decisione per un'altra persona (202), altrimenti vale subito (201).
 */
export async function setComparisonReference(db: Tx, p: Principal, input: ReferenceInput) {
  assertAllowed(await decideComparisonAct(db, p.tenantId, p, { act: 'reference.set' }));
  if (input.kind === 'external_cited' && !(input.sourceText ?? '').trim()) {
    throw validationError('Per un valore di una fonte esterna indica la fonte (titolo, autore generico, anno)', { field: 'sourceText' });
  }
  await lockIndicator(db, p.tenantId, input.indicatorKey);
  const { active, pending } = await current(db, p.tenantId, input.indicatorKey);
  // giro 21 (T-219): serve una seconda persona se il valore scende, se cambia il tipo (obiettivo interno ↔ fonte
  // esterna) o se cambia la fonte a parità di valore — qualunque sostituzione di un riferimento in vigore che non sia
  // più severa nello stesso tipo. Stessa regola del trigger del database (0051).
  const source = input.sourceText?.trim() || null;
  let lowers =
    !!active && active.value !== null && (input.value < active.value || input.kind !== active.kind || (input.value === active.value && source !== (active.sourceText ?? null)));
  // giro 22 (T-226): dopo un ritiro approvato (in vigore la riga di ritiro, senza valore) il primo riferimento passa
  // dalla seconda persona se è più basso di quello ritirato, oppure se lo imposta chi ha chiesto il ritiro (o una sua
  // origine o creatura) entro 12 mesi: chi approva un ritiro non approva il valore che verrà dopo.
  if (!lowers && active && active.value === null && active.baseValue !== null) {
    const recent = !!active.decidedAt && now().getTime() - new Date(active.decidedAt).getTime() <= 365 * 86_400_000;
    const linked = recent && (await withOrigins(db, p.tenantId, new Map([[active.proposedBy, 'ha chiesto il ritiro']]))).has(p.userId);
    lowers = input.value < active.baseValue || linked;
  }
  if (!lowers) {
    // più severo (o primo): vale subito; un abbassamento in attesa è superato
    const [row] = await db
      .insert(comparisonReferences)
      .values({ tenantId: p.tenantId, indicatorKey: input.indicatorKey, action: 'set', kind: input.kind, value: input.value, sourceText: input.sourceText?.trim() || null, status: 'active', rationale: input.rationale, proposedBy: p.userId })
      .returning();
    if (pending) await supersedePending(db, p, pending, row.id, 'Superata: nel frattempo il riferimento è stato alzato o confermato.');
    await recordEvent(db, p, p.tenantId, {
      action: 'comparison.reference_set',
      entityType: 'comparison_reference',
      entityId: row.id,
      summary: `Confronto: riferimento di «${label(input.indicatorKey)}» ${active?.value != null ? `da ${pct(active.value)} a ${pct(input.value)}` : `impostato a ${pct(input.value)}`} (${KIND_LABELS[input.kind]})`,
      rationale: input.rationale,
      before: active ? { referenceId: active.id, value: active.value, kind: active.kind } : null,
      after: { referenceId: row.id, indicatorKey: input.indicatorKey, kind: input.kind, value: input.value, sourceText: row.sourceText, supersededPending: pending?.id ?? null },
    });
    return { status: 201 as const, body: { id: row.id, status: 'active' as const, whatHappensNext: `Il riferimento vale da subito: ${pct(input.value)}.` } };
  }
  return proposeLowering(db, p, active!, pending, { action: 'set', kind: input.kind, value: input.value, sourceText: input.sourceText?.trim() || null, rationale: input.rationale });
}

/** Ritirare un riferimento senza sostituirlo è un abbassamento (contratto §7): decide un'altra persona. */
export async function withdrawComparisonReference(db: Tx, p: Principal, id: string, rationale: string) {
  assertAllowed(await decideComparisonAct(db, p.tenantId, p, { act: 'reference.set' }));
  const [ref] = await db.select().from(comparisonReferences).where(and(eq(comparisonReferences.tenantId, p.tenantId), eq(comparisonReferences.id, id)));
  if (!ref) throw notFound('Riferimento');
  await lockIndicator(db, p.tenantId, ref.indicatorKey);
  const { active, pending } = await current(db, p.tenantId, ref.indicatorKey);
  if (!active || active.id !== ref.id || active.value === null) throw conflict('REFERENCE_NOT_ACTIVE', 'Si ritira solo il riferimento in vigore', { status: ref.status });
  return proposeLowering(db, p, active, pending, { action: 'withdraw', kind: active.kind, value: null, sourceText: active.sourceText, rationale });
}

async function proposeLowering(
  db: Tx,
  p: Principal,
  active: RefRow,
  pending: RefRow | null,
  o: { action: 'set' | 'withdraw'; kind: 'internal_target' | 'external_cited'; value: number | null; sourceText: string | null; rationale: string },
) {
  if (pending) throw conflict('REFERENCE_PENDING', 'C’è già un nuovo riferimento in attesa di decisione per questo indicatore: si decide prima quello', { referenceId: pending.id, taskId: pending.taskId });
  const ctx: EngineCtx = { db, tenantId: p.tenantId, actor: p };
  const key = active.indicatorKey;
  // la scelta di chi decide precede la scrittura: proponente e sue origini esclusi (stessa regola del motore)
  const like = lowerTaskLike(key, p.userId);
  const pick = await pickTaskDecider(db, p.tenantId, like);
  await assertCanPropose(ctx, { category: LOWERING_CATEGORY, subjectId: null, resolvesCondition: like.resolvesCondition }, pick); // T-207
  const [row] = await db
    .insert(comparisonReferences)
    .values({ tenantId: p.tenantId, indicatorKey: key, action: o.action, kind: o.kind, value: o.value, sourceText: o.sourceText, status: 'awaiting_decision', rationale: o.rationale, proposedBy: p.userId })
    .returning();
  const down = o.value !== null && active.value !== null && o.value < active.value;
  const what =
    active.value === null
      ? `impostare il riferimento di «${label(key)}» a ${pct(o.value)} dopo il ritiro (era ${pct(active.baseValue)})`
      : o.action === 'withdraw'
      ? `ritirare il riferimento di «${label(key)}» (oggi ${pct(active.value)})`
      : down
        ? `abbassare il riferimento di «${label(key)}» da ${pct(active.value)} a ${pct(o.value)}`
        : `sostituire il riferimento di «${label(key)}» (oggi ${pct(active.value)}, ${KIND_LABELS[active.kind].toLowerCase()}) con ${pct(o.value)} (${KIND_LABELS[o.kind].toLowerCase()})`;
  const due = addDays(today(), LOWERING_DUE_DAYS);
  const [decider] = pick.userId ? await db.select({ id: users.id, name: users.name, role: users.role }).from(users).where(and(eq(users.tenantId, p.tenantId), eq(users.id, pick.userId))) : [];
  const [task] = await db
    .insert(tasks)
    .values({
      tenantId: p.tenantId,
      kind: 'decision',
      category: LOWERING_CATEGORY,
      module: COMPARISON_MODULE,
      title: `Decidere se ${what}`,
      summaryTitle: `Nuovo riferimento del confronto da decidere: ${label(key)}`,
      contextLabel: `Confronto · ${label(key)}`,
      consequenceIfIgnored: 'Se non decidi resta il riferimento attuale: nessuna tutela si abbassa da sola.',
      note: o.rationale.slice(0, 500),
      facts: [
        { label: 'Riferimento attuale', value: active.value === null ? `nessuno: ritirato (era ${pct(active.baseValue)})` : `${pct(active.value)} · ${KIND_LABELS[active.kind]}` },
        { label: 'Proposta', value: o.action === 'withdraw' ? 'Ritirarlo senza sostituirlo' : `${pct(o.value)} · ${KIND_LABELS[o.kind]}` },
        ...(boardFallbackFacts(pick) ?? []),
      ],
      deciderRoles: pick.roles ? [...pick.roles] : null,
      dueDate: due,
      escalation: 'default',
      assigneeId: pick.userId,
      requestedBy: p.userId,
      allowedActions: ['approve', 'reject'],
      assessedBy: p.userId,
      resolvesCondition: like.resolvesCondition,
      subjectType: 'comparison_reference',
      subjectId: row.id,
      createdAt: now(),
    })
    .returning();
  await db.update(comparisonReferences).set({ taskId: task.id }).where(and(eq(comparisonReferences.tenantId, p.tenantId), eq(comparisonReferences.id, row.id)));
  if (!pick.userId && pick.need) await markAssigneeMissing(db, p.tenantId, task.id, '', pick.need, task.title, `Nessuna persona ammessa: ${pick.why ?? 'nessuno disponibile'}`);
  await recordEvent(db, p, p.tenantId, {
    action: 'comparison.reference_lowering_proposed',
    entityType: 'comparison_reference',
    entityId: row.id,
    summary: `Confronto: proposto di ${what}; decide ${decider ? decider.name : 'una persona ancora da trovare'}`,
    rationale: o.rationale,
    before: { referenceId: active.id, value: active.value, kind: active.kind },
    after: { referenceId: row.id, action: o.action, value: o.value, kind: o.kind, taskId: task.id, assigneeId: pick.userId },
  });
  if (decider) {
    await enqueueNotification(db, p.tenantId, {
      userIds: [decider.id],
      event: 'comparison.reference_lowering_needed',
      title:
        o.action === 'withdraw'
          ? `Ti si chiede di approvare il ritiro del riferimento per «${label(key)}» (oggi ${pct(active.value)}).`
          : down
            ? `Ti si chiede di approvare un riferimento più basso per «${label(key)}»: da ${pct(active.value)} a ${pct(o.value)}.`
            : `Ti si chiede di approvare un riferimento diverso per «${label(key)}»: ${pct(o.value)} (${KIND_LABELS[o.kind].toLowerCase()}) al posto di ${pct(active.value)} (${KIND_LABELS[active.kind].toLowerCase()}).`,
      link: { kind: 'task', id: task.id },
    });
  }
  return {
    status: 202 as const,
    body: {
      id: row.id,
      status: 'awaiting_decision' as const,
      taskId: task.id,
      deciderName: decider?.name ?? null,
      dueDate: due,
      meanwhile: MEANWHILE,
      whatHappensNext: decider
        ? `${decider.name} (${ROLE_TEXT[decider.role] ?? decider.role}) decide entro il ${dayText(due)}. Fino ad allora vale il riferimento attuale (${pct(active.value)}).`
        : `Manca chi può decidere: ${pick.need ?? 'una persona ammessa'}. Fino ad allora vale il riferimento attuale (${pct(active.value)}).`,
    },
  };
}

/** Atto di decisione (solo l'assegnatario, mai chi ha proposto né le sue origini): poi il motore delle decisioni. */
export async function decideComparisonReference(db: Tx, p: Principal, id: string, input: { decision: 'approve' | 'reject'; rationale: string }) {
  const [ref] = await db.select().from(comparisonReferences).where(and(eq(comparisonReferences.tenantId, p.tenantId), eq(comparisonReferences.id, id)));
  if (!ref) throw notFound('Riferimento');
  const [task] = ref.taskId ? await db.select().from(tasks).where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.id, ref.taskId))) : [];
  if (ref.status !== 'awaiting_decision' || !task || task.status !== 'open') throw conflict('DECISION_CLOSED', 'Questa proposta è già decisa o non è più in attesa', { status: ref.status });
  assertAllowed(
    await decideComparisonAct(db, p.tenantId, p, {
      act: 'reference.lower',
      referenceId: ref.id,
      task: { id: task.id, assigneeId: task.assigneeId, category: task.category, subjectType: task.subjectType, subjectId: task.subjectId, resolvesCondition: task.resolvesCondition, assessedBy: task.assessedBy, requestedBy: task.requestedBy, systemId: task.systemId, deciderRoles: task.deciderRoles },
    }),
  );
  await engineDecide({ db, tenantId: p.tenantId, actor: p }, task.id, { action: input.decision, rationale: input.rationale, conditions: [] });
  const [after] = await db.select().from(comparisonReferences).where(and(eq(comparisonReferences.tenantId, p.tenantId), eq(comparisonReferences.id, ref.id)));
  return { id: ref.id, status: after.status, decision: input.decision };
}

async function refOfTask(ctx: EngineCtx, task: TaskRow): Promise<RefRow> {
  if (task.subjectType !== 'comparison_reference' || !task.subjectId) throw new Error('attività senza riferimento del confronto');
  const [r] = await ctx.db.select().from(comparisonReferences).where(and(eq(comparisonReferences.tenantId, ctx.tenantId), eq(comparisonReferences.id, task.subjectId))).for('update');
  if (!r) throw notFound('Riferimento');
  return r;
}

// la decisione, dentro il motore (assegnatario, parti in causa SoD-RED-1/SoD-CON-1, attività chiusa)
registerStandaloneHandler('comparison_reference_lowering', async (ctx, task, input: DecisionInput) => {
  const r = await refOfTask(ctx, task);
  if (r.status !== 'awaiting_decision' || r.taskId !== task.id) throw conflict('DECISION_CLOSED', 'Questa proposta non è più in attesa');
  const approved = input.action === 'approve';
  if (input.action !== 'approve' && input.action !== 'reject') throw new AppError(400, 'ACTION_NOT_ALLOWED', 'Si approva o si mantiene il riferimento attuale');
  await lockIndicator(ctx.db, ctx.tenantId, r.indicatorKey);
  const { active } = await current(ctx.db, ctx.tenantId, r.indicatorKey);
  await ctx.db
    .update(comparisonReferences)
    .set({ status: approved ? 'active' : 'rejected', decidedBy: ctx.actor!.userId, decidedAt: now(), decisionRationale: input.rationale, endedAt: approved ? null : now() })
    .where(and(eq(comparisonReferences.tenantId, ctx.tenantId), eq(comparisonReferences.id, r.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'comparison.reference_lowering_decided',
    entityType: 'comparison_reference',
    entityId: r.id,
    summary: `Confronto: ${r.action === 'withdraw' ? 'ritiro' : r.baseValue !== null && r.value !== null && r.value < r.baseValue ? 'abbassamento' : 'sostituzione'} del riferimento di «${label(r.indicatorKey)}» ${approved ? 'approvato' : 'non approvato: resta quello attuale'}`,
    rationale: input.rationale,
    before: { referenceId: active?.id ?? null, value: active?.value ?? null },
    after: { referenceId: r.id, decision: input.action, status: approved ? 'active' : 'rejected', value: r.value, action: r.action },
  });
  await enqueueNotification(ctx.db, ctx.tenantId, {
    userIds: [r.proposedBy],
    event: 'comparison.reference_lowering_decided',
    title: `${r.action === 'withdraw' ? 'Ritiro' : 'Nuovo riferimento'} per «${label(r.indicatorKey)}» ${approved ? 'approvato' : 'non approvato: resta quello attuale'}`,
    link: { kind: 'task', id: task.id },
  });
});

// T-205: senza nessuno ammesso a decidere la proposta decade e resta il riferimento attuale
registerLapse('comparison_reference_lowering', { hours: false }, async (ctx, task) => {
  const r = await refOfTask(ctx, task);
  if (r.status === 'awaiting_decision' && r.taskId === task.id) {
    await ctx.db.update(comparisonReferences).set({ status: 'lapsed', endedAt: now() }).where(and(eq(comparisonReferences.tenantId, ctx.tenantId), eq(comparisonReferences.id, r.id)));
  }
  return { entityType: 'comparison_reference', entityId: r.id, meanwhile: 'Resta il riferimento attuale del confronto.' };
});

// le attività del confronto le vedono solo i ruoli che leggono il confronto (più chi le deve decidere)
registerTaskVisibility({ subjectType: 'comparison_reference' }, async (_db, p) => (COMPARISON_READERS as readonly string[]).includes(p.role));
