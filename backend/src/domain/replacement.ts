/**
 * Sostituzione di un impiego (T-83, T-88, T-91).
 *
 * - Una bozza o una sperimentazione sostituita esce subito dallo stato attivo: passa a `retired` con l'evento
 *   `system.replaced` (niente più due sperimentazioni attive per lo stesso uso).
 * - Un impiego in esercizio (`onboarding`, `active`, `suspended`) si sostituisce solo con la conferma di Compliance
 *   (o del CAIO), persona diversa da chi chiede: finché non c'è la conferma il nuovo impiego nasce senza legame, così
 *   una richiesta non bloccata non impedisce altre sostituzioni; alla conferma nasce il legame e il vecchio impiego
 *   passa a `retired`.
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import { partiesOf, pickDecider } from './policy.js';
import { openDeciderMissing } from './decider-missing.js';
import { aiSystems, tasks, users } from '../db/schema.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict } from '../errors.js';
import { addDays, today } from '../util/dates.js';
import { registerStandaloneHandler, type EngineCtx } from '../workflow/engine.js';
import type { SystemRow } from '../workflow/gates.js';
import { assertNoOpenWizardReview, cancelOpenWizardReviews } from './wizard-guard.js';

/** Stati in cui la sostituzione vale subito. */
export const REPLACEABLE_AT_ONCE = new Set(['draft', 'pilot', 'retired']);

const LIFECYCLE_TEXT: Record<string, string> = {
  draft: 'bozza',
  pilot: 'sperimentazione',
  onboarding: 'in onboarding',
  active: 'in esercizio',
  suspended: 'sospeso',
  retired: 'ritirato',
};

export async function retireReplaced(ctx: EngineCtx, replacement: SystemRow, old: SystemRow, rationale?: string): Promise<void> {
  if (old.lifecycleStatus === 'retired') return;
  await cancelOpenWizardReviews(ctx.db, ctx.actor, ctx.tenantId, old.id, `${old.code} · ${old.name} è sostituito da ${replacement.code} · ${replacement.name}`);
  await ctx.db
    .update(aiSystems)
    .set({ lifecycleStatus: 'retired', updatedAt: new Date() })
    .where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, old.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'system.replaced',
    entityType: 'ai_system',
    entityId: old.id,
    systemId: old.id,
    summary: `${old.code} · ${old.name} ritirato: lo sostituisce ${replacement.code} · ${replacement.name}`,
    rationale: rationale ?? null,
    before: { lifecycleStatus: old.lifecycleStatus },
    after: { lifecycleStatus: 'retired', replacedBy: replacement.id },
  });
}

export async function requestReplacementConfirmation(ctx: EngineCtx, replacement: SystemRow, old: SystemRow): Promise<string> {
  const actor = ctx.actor!;
  // punto unico (T-202): Compliance, poi il CAIO; mai chi chiede
  // giro 23 (T-229): mai chi chiede né chi è legato a lui per origine; nessuno → «manca una persona ammessa»
  const parties = partiesOf([actor.userId, 'ha chiesto la sostituzione']);
  const pick = await pickDecider(ctx.db, ctx.tenantId, { roles: ['compliance', 'caio'], parties });
  const confirmer = pick.userId;
  const [task] = await ctx.db
    .insert(tasks)
    .values({
      tenantId: ctx.tenantId,
      systemId: replacement.id,
      kind: 'decision',
      category: 'replacement_confirmation',
      module: 'registry',
      title: `Confermare che «${replacement.name}» sostituisce «${old.name}»`,
      summaryTitle: `Confermare la sostituzione di ${old.name}`,
      contextLabel: `Sostituzione · ${old.name}`,
      consequenceIfIgnored: `Finché non decidi ${old.name} resta ${LIFECYCLE_TEXT[old.lifecycleStatus] ?? old.lifecycleStatus} e il nuovo impiego non lo sostituisce.`,
      note: `Richiesta di ${actor.name}: un impiego ${LIFECYCLE_TEXT[old.lifecycleStatus] ?? old.lifecycleStatus} si sostituisce solo con una conferma.`,
      facts: [
        { label: 'Impiego da sostituire', value: `${old.code} · ${old.name} (${LIFECYCLE_TEXT[old.lifecycleStatus] ?? old.lifecycleStatus})` },
        { label: 'Nuovo impiego', value: `${replacement.code} · ${replacement.name} (${LIFECYCLE_TEXT[replacement.lifecycleStatus] ?? replacement.lifecycleStatus})` },
        { label: 'Effetto della conferma', value: `${old.name} passa a «ritirato» e il nuovo impiego ne prende il posto` },
      ],
      dueDate: addDays(today(), 7),
      assigneeId: confirmer,
      requestedBy: actor.userId,
      assessedBy: actor.userId,
      allowedActions: ['approve', 'request_integration'],
      gate: [],
      effects: [],
      resolvesCondition: `replaces:${old.id}`,
    })
    .returning();
  if (!confirmer) await openDeciderMissing(ctx.db, ctx.tenantId, task, pick, { roles: ['compliance', 'caio'], parties, what: `Sostituzione di ${old.name}` });
  await recordEvent(ctx.db, actor, ctx.tenantId, {
    action: 'system.replacement_requested',
    entityType: 'ai_system',
    entityId: replacement.id,
    systemId: old.id,
    summary: `Chiesta la sostituzione di ${old.code} · ${old.name} con ${replacement.code} · ${replacement.name}: serve la conferma di Compliance`,
    before: { lifecycleStatus: old.lifecycleStatus },
    after: { replacementId: replacement.id, taskId: task.id },
  });
  return task.id;
}

/** Conferma di Compliance: approva = nasce il legame e il vecchio impiego è ritirato; integrazione = nessun legame. */
registerStandaloneHandler('replacement_confirmation', async (ctx, task, input) => {
  const oldId = (task.resolvesCondition ?? '').replace(/^replaces:/, '');
  const [old] = await ctx.db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, oldId))).for('no key update');
  const [repl] = await ctx.db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, task.systemId!))).for('no key update');
  if (!old || !repl) throw conflict('REPLACEMENT_NOT_PENDING', 'La sostituzione non è più in attesa');
  if (input.action !== 'approve') {
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'system.replacement_rejected',
      entityType: 'ai_system',
      entityId: repl.id,
      systemId: old.id,
      summary: `Sostituzione di ${old.code} · ${old.name} non confermata: resta ${LIFECYCLE_TEXT[old.lifecycleStatus] ?? old.lifecycleStatus}`,
      rationale: input.rationale,
    });
    return;
  }
  // con un esame del Wizard aperto l'impiego non si sostituisce: la sostituzione scavalcherebbe l'esame (T-100)
  await assertNoOpenWizardReview(ctx.db, ctx.tenantId, old.id, 'la sostituzione dell’impiego');
  const [already] = await ctx.db
    .select({ id: aiSystems.id, code: aiSystems.code, name: aiSystems.name })
    .from(aiSystems)
    .where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.replacesSystemId, old.id)));
  if (already) {
    throw new AppError(409, 'SYSTEM_ALREADY_REPLACED', `${old.code} · ${old.name} è già stato sostituito da ${already.code} · ${already.name}`, { systemId: old.id, replacedBy: already.id });
  }
  await ctx.db
    .update(aiSystems)
    .set({ replacesSystemId: old.id, updatedAt: new Date() })
    .where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, repl.id)));
  await retireReplaced(ctx, repl, old, input.rationale);
});
