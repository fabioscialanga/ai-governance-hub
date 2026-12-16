/**
 * Controlli a scadenza: una sperimentazione scaduta passa a `suspended` e nasce una decisione per il CAIO (SEC-60, T-76).
 * giro 24 (voce 4): gira nel giro automatico (`jobs/deadlines.ts`, sezione `registry.pilots_expire`) e alla creazione
 * di un impiego (POST /systems); non più dentro le letture.
 */
import { and, asc, eq, lt } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { aiSystems, tasks, users } from '../db/schema.js';
import { recordEvent } from '../audit/audit.js';
import { addDays, today } from '../util/dates.js';
import { registerStandaloneHandler, startWorkflow } from '../workflow/engine.js';
import { cancelOpenWizardReviews } from './wizard-guard.js';
import { partiesOf, partyReasonOf, pickDecider, withOrigins } from './policy.js';
import { AppError } from '../errors.js';

/** Durata massima di una sperimentazione dalla data di avvio (giorni). */
export const MAX_PILOT_DAYS = 180;

export async function expirePilots(db: Tx, tenantId: string): Promise<number> {
  const due = await db
    .select()
    .from(aiSystems)
    .where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.lifecycleStatus, 'pilot'), lt(aiSystems.pilotEndsOn, today())))
    .for('update');
  if (!due.length) return 0;
  for (const s of due) {
    // giro 22 (T-225, stesso schema): decide il primo CAIO AMMESSO (mai il responsabile dell'impiego né chi è legato a lui
    // per origine), altrimenti il primo membro del vertice ammesso (ruoli in ordine, senza la riserva generica di chi
    // governa, che resta solo in pickTaskDecider); nessuno → attività senza assegnatario
    const parties = s.ownerId ? await withOrigins(db, tenantId, new Map([[s.ownerId, 'risponde dell’impiego']])) : new Map<string, string>();
    const pick = await pickDecider(db, tenantId, { roles: ['caio', 'board'], parties, need: 'un CAIO che non risponda dell’impiego (né legato per origine a chi ne risponde), altrimenti un membro del vertice' });
    const caio = pick.userId ? { id: pick.userId } : null;
    await cancelOpenWizardReviews(db, null, tenantId, s.id, `la sperimentazione ${s.name} è scaduta ed è sospesa`);
    await db
      .update(aiSystems)
      .set({ lifecycleStatus: 'suspended', scopeRestriction: `Sperimentazione scaduta il ${s.pilotEndsOn}: uso sospeso in attesa di decisione`, updatedAt: new Date() })
      .where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, s.id)));
    await db.insert(tasks).values({
      tenantId,
      systemId: s.id,
      kind: 'decision',
      category: 'pilot_expired',
      module: 'registry',
      title: `Sperimentazione scaduta: avviare l'onboarding o ritirare ${s.name}`,
      summaryTitle: `Decidere sulla sperimentazione scaduta di ${s.name}`,
      contextLabel: `Sperimentazione · ${s.name}`,
      consequenceIfIgnored: 'Se non decidi, l’impiego resta sospeso.',
      note: `Scaduta il ${s.pilotEndsOn}. "Approva" avvia l'onboarding; "Sospendi" ritira l'impiego.`,
      dueDate: addDays(today(), 7),
      assigneeId: caio?.id ?? null,
      allowedActions: ['approve', 'suspend'],
      gate: [],
      effects: [],
    });
    await recordEvent(db, null, tenantId, {
      action: 'system.pilot_expired',
      entityType: 'ai_system',
      entityId: s.id,
      systemId: s.id,
      summary: `Sperimentazione di ${s.name} scaduta il ${s.pilotEndsOn}: uso sospeso, decisione richiesta al CAIO`,
      before: { lifecycleStatus: 'pilot' },
      after: { lifecycleStatus: 'suspended' },
    });
  }
  return due.length;
}

/** Decisione sulla sperimentazione scaduta: approvare = avviare l'onboarding; sospendere = ritirare. */
registerStandaloneHandler('pilot_expired', async (ctx, task, input) => {
  if (!task.systemId) return;
  const [s] = await ctx.db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, task.systemId)));
  // giro 23 (T-229): stessa regola della scelta — non decide chi risponde dell'impiego né chi vi è legato per origine
  const why = s.ownerId && ctx.actor ? await partyReasonOf(ctx.db, ctx.tenantId, partiesOf([s.ownerId, 'risponde dell’impiego']), ctx.actor.userId, task.id) : null;
  if (why) throw new AppError(403, 'SEGREGATION_OF_DUTIES', `Decide un’altra persona: ${why}`, { rule: 'SoD-ORI-1', partyReason: why });
  if (input.action === 'suspend') {
    await cancelOpenWizardReviews(ctx.db, ctx.actor, ctx.tenantId, s.id, `la sperimentazione ${s.name} è ritirata`);
    await ctx.db.update(aiSystems).set({ lifecycleStatus: 'retired', updatedAt: new Date() }).where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, s.id)));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'system.retired',
      entityType: 'ai_system',
      entityId: s.id,
      systemId: s.id,
      summary: `${s.name} ritirato al termine della sperimentazione`,
      rationale: input.rationale,
      before: { lifecycleStatus: s.lifecycleStatus },
      after: { lifecycleStatus: 'retired' },
    });
    return;
  }
  await ctx.db
    .update(aiSystems)
    .set({ lifecycleStatus: 'draft', pilotEndsOn: null, scopeRestriction: null, updatedAt: new Date() })
    .where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, s.id)));
  await startWorkflow(ctx, { key: 'system_onboarding', systemId: s.id, rationale: input.rationale });
});
