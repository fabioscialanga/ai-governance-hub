import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { partiesOf, pickDecider } from '../domain/policy.js';
import { openDeciderMissing } from '../domain/decider-missing.js';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { Tx } from '../db/client.js';
import { tasks, tenantModules, users } from '../db/schema.js';
import type { Principal } from '../auth/types.js';
import { requirePermission } from '../auth/permissions.js';
import { recordEvent } from '../audit/audit.js';
import { conflict, notFound } from '../errors.js';
import { parse, zRationale } from '../http/validation.js';
import { MODULES, moduleStates } from '../domain/modules.js';
import { moveOpenWorkToRegistry, openWorkOfModule, registerStandaloneHandler, type EngineCtx } from '../workflow/engine.js';
import { userNames } from '../domain/compliance.js';
import { addDays, today } from '../util/dates.js';

const patchBody = z.object({ active: z.boolean(), rationale: zRationale }).strict();

async function setModuleState(db: Tx, actor: Principal | null, tenantId: string, key: string, active: boolean, rationale: string, confirmedBy?: string) {
  const def = MODULES.find((m) => m.key === key)!;
  const [row] = await db.select().from(tenantModules).where(and(eq(tenantModules.tenantId, tenantId), eq(tenantModules.module, key))).for('update');
  const before = !!row?.active;
  // una richiesta senza effetto non cambia nulla: niente data né autore aggiornati (T-99)
  if (row && before === active && row.pendingActive === null) return;
  const clearPending = { pendingActive: null, pendingRequestedBy: null, pendingRequestedAt: null, pendingTaskId: null, pendingRationale: null };
  if (row) {
    await db
      .update(tenantModules)
      .set({ active, changedAt: new Date(), changedBy: actor?.userId ?? null, ...clearPending })
      .where(and(eq(tenantModules.tenantId, tenantId), eq(tenantModules.id, row.id)));
  } else {
    await db.insert(tenantModules).values({ tenantId, module: key, active, changedBy: actor?.userId ?? null });
  }
  if (before !== active) {
    await recordEvent(db, actor, tenantId, {
      action: active ? 'module.activated' : 'module.deactivated',
      entityType: 'tenant_module',
      summary: `Presidio "${def.label}" ${active ? 'attivato' : 'disattivato'}${confirmedBy ? ' (seconda approvazione)' : ''}`,
      rationale,
      before: { module: key, active: before },
      after: { module: key, active, ...(confirmedBy ? { requestedBy: confirmedBy } : {}) },
    });
  }
  // spegnere un presidio non nasconde i lavori già aperti: passano al registro, visibili e lavorabili (T-90, T-92)
  if (!active && before) await moveOpenWorkToRegistry({ db, tenantId, actor }, key, def.label);
  // T-191: le persone disattivate mentre il presidio era spento si ricalcolano alla riattivazione (non solo di notte)
  if (active && !before) {
    const { recomputeAfterModuleActivation } = await import('../domain/assignments.js');
    await recomputeAfterModuleActivation(db, actor, tenantId, key);
  }
}

/**
 * Presidi del tenant: stato (GET) e attivazione/disattivazione (PATCH, solo CAIO).
 * Attivare vale subito, salvo i presidi con `activationApproval` (oggi `oversight`, sorv-0.2.1: 202 con
 * `pendingChange.active = true`, stessa decisione `module_change`). Disattivare un presidio di governo (con workflow o decisioni che fanno da controllo)
 * richiede la conferma di una seconda persona (SEC-62): la richiesta risponde 202 con `pendingChange` e crea
 * un'attività di decisione per Compliance (o un altro CAIO); il presidio resta attivo finché non è confermata.
 */
export async function moduleRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/modules', async (req) => deps.tx(req, async (db, p) => moduleStates(db, p.tenantId)));

  app.patch('/modules/:key', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      const key = String((req.params as any).key ?? '');
      const def = MODULES.find((m) => m.key === key);
      if (!def) throw notFound('Presidio');
      const body = parse(patchBody, req.body);
      requirePermission(p, 'module.manage');
      if (def.alwaysOn) throw conflict('MODULE_ALWAYS_ON', `Il presidio "${def.label}" è sempre attivo`);
      const [row] = await db.select().from(tenantModules).where(and(eq(tenantModules.tenantId, p.tenantId), eq(tenantModules.module, key))).for('update');
      const current = !!row?.active;

      // una richiesta di disattivazione in attesa si annulla chiedendo di nuovo lo stato corrente
      if (row?.pendingActive !== null && row?.pendingActive !== undefined && body.active === current) {
        if (row.pendingTaskId) {
          await db
            .update(tasks)
            .set({ status: 'cancelled', outcome: 'module_change_withdrawn', completedAt: new Date() })
            .where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.id, row.pendingTaskId), eq(tasks.status, 'open')));
        }
        await db
          .update(tenantModules)
          .set({ pendingActive: null, pendingRequestedBy: null, pendingRequestedAt: null, pendingTaskId: null, pendingRationale: null })
          .where(and(eq(tenantModules.tenantId, p.tenantId), eq(tenantModules.id, row.id)));
        await recordEvent(db, p, p.tenantId, {
          action: 'module.change_withdrawn',
          entityType: 'tenant_module',
          summary: `Richiesta di ${row.pendingActive ? 'attivazione' : 'disattivazione'} del presidio "${def.label}" ritirata`,
          rationale: body.rationale,
          before: { module: key, pendingActive: row.pendingActive },
          after: { module: key, pendingActive: null },
        });
      }

      // la stessa richiesta ripetuta restituisce quella in attesa: nessuna seconda attività di conferma (T-84)
      if (row && row.pendingActive === body.active && body.active !== current) {
        reply.status(202);
        return (await moduleStates(db, p.tenantId)).find((m) => m.key === key);
      }

      const needsSecond = body.active !== current && (body.active ? !!def.activationApproval : def.governance);
      if (!needsSecond) {
        await setModuleState(db, p, p.tenantId, key, body.active, body.rationale);
        return (await moduleStates(db, p.tenantId)).find((m) => m.key === key);
      }
      const activating = body.active;

      // disattivazione di un presidio di governo (o attivazione di uno che la richiede, sorv-0.2.1): proposta +
      // decisione di una seconda persona
      // punto unico (T-202): Compliance, altrimenti il primo per nome tra CAIO e vertice; mai chi chiede
      // giro 23 (T-229): mai chi chiede né chi è legato a lui per origine (nei due versi); nessuno → «manca una persona ammessa»
      const parties = partiesOf([p.userId, 'ha chiesto il cambio del presidio']);
      const first = await pickDecider(db, p.tenantId, { roles: ['compliance'], parties });
      const pick = first.userId ? first : await pickDecider(db, p.tenantId, { roles: ['compliance', 'caio', 'board'], parties, order: 'name' });
      const confirmer = pick.userId;
      // chi conferma vede i lavori aperti coinvolti: non spariranno, passeranno al registro (T-92)
      const open = await openWorkOfModule(db, p.tenantId, key);
      const names = await userNames(db, p.tenantId);
      const openLines = [
        ...open.instances.map((i) => `workflow «${i.subject ?? i.definitionKey}» (${i.definitionKey}) avviato il ${i.startedAt.toISOString().slice(0, 10)}`),
        ...open.tasks.map((t) => `attività «${t.title}»${t.assigneeId ? ` di ${names.get(t.assigneeId) ?? 'un utente'}` : ''}`),
      ];
      const [task] = await db
        .insert(tasks)
        .values({
          tenantId: p.tenantId,
          kind: 'decision',
          category: 'module_change',
          module: 'registry',
          title: `Confermare ${activating ? 'l’attivazione' : 'la disattivazione'} del presidio "${def.label}"`,
          summaryTitle: `Confermare ${activating ? 'l’attivazione' : 'la disattivazione'} di "${def.label}"`,
          contextLabel: `Presidi · ${def.label}`,
          consequenceIfIgnored: activating ? 'Finché non decidi il presidio resta spento.' : 'Finché non decidi il presidio resta attivo.',
          note: `Richiesta di ${p.name}: ${body.rationale}`,
          facts: [
            { label: 'Presidio', value: def.label },
            {
              label: 'Effetto',
              value: activating
                ? 'Il presidio inizierà a generare attività per le persone coinvolte e la sua componente entrerà nel punteggio di governo.'
                : key === 'board_reporting'
                  ? 'Il vertice non riceverà più i report periodici preparati qui.'
                  : 'Il presidio non genererà più nuovi workflow né nuove attività; le modifiche importanti continueranno a generare una verifica nel registro.',
            },
            ...(activating ? [] : [{
              label: 'Lavori aperti',
              value: openLines.length
                ? `${openLines.length === 1 ? '1 lavoro aperto passerà' : `${openLines.length} lavori aperti passeranno`} al registro e resteranno visibili e lavorabili: ${openLines.join('; ')}`
                : 'nessun lavoro aperto',
            }]),
          ],
          dueDate: addDays(today(), 7),
          assigneeId: confirmer,
          requestedBy: p.userId,
          assessedBy: p.userId,
          allowedActions: ['approve', 'request_integration'],
          gate: [],
          effects: [],
          resolvesCondition: `module:${key}`,
        })
        .returning();
      if (!confirmer) await openDeciderMissing(db, p.tenantId, task, pick, { roles: ['compliance', 'caio', 'board'], parties, what: `${activating ? 'Attivazione' : 'Disattivazione'} del presidio «${def.label}»` });
      const pendingValues = {
        pendingActive: activating,
        pendingRequestedBy: p.userId,
        pendingRequestedAt: new Date(),
        pendingTaskId: task.id,
        pendingRationale: body.rationale,
      };
      if (row) await db.update(tenantModules).set(pendingValues).where(and(eq(tenantModules.tenantId, p.tenantId), eq(tenantModules.id, row.id)));
      else await db.insert(tenantModules).values({ tenantId: p.tenantId, module: key, active: current, ...pendingValues });
      await recordEvent(db, p, p.tenantId, {
        action: activating ? 'module.activation_requested' : 'module.deactivation_requested',
        entityType: 'tenant_module',
        entityId: task.id,
        summary: `Richiesta ${activating ? 'l’attivazione' : 'la disattivazione'} del presidio "${def.label}": serve la conferma di una seconda persona`,
        rationale: body.rationale,
        before: { module: key, active: current },
        after: { module: key, pendingActive: activating, taskId: task.id },
      });
      reply.status(202);
      return (await moduleStates(db, p.tenantId)).find((m) => m.key === key);
    }),
  );
}

/** Seconda approvazione: approva = disattiva; richiedere integrazione = respinge la richiesta. */
registerStandaloneHandler('module_change', async (ctx: EngineCtx, task, input) => {
  const key = (task.resolvesCondition ?? '').replace(/^module:/, '');
  const [row] = await ctx.db
    .select()
    .from(tenantModules)
    .where(and(eq(tenantModules.tenantId, ctx.tenantId), eq(tenantModules.module, key)))
    .for('update');
  if (!row || row.pendingTaskId !== task.id || row.pendingActive === null) {
    throw conflict('MODULE_CHANGE_NOT_PENDING', 'La richiesta sul presidio non è più in attesa');
  }
  if (input.action === 'request_integration') {
    await ctx.db
      .update(tenantModules)
      .set({ pendingActive: null, pendingRequestedBy: null, pendingRequestedAt: null, pendingTaskId: null, pendingRationale: null })
      .where(and(eq(tenantModules.tenantId, ctx.tenantId), eq(tenantModules.id, row.id)));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'module.change_rejected',
      entityType: 'tenant_module',
      entityId: task.id,
      summary: `${row.pendingActive ? 'Attivazione' : 'Disattivazione'} del presidio "${MODULES.find((m) => m.key === key)?.label ?? key}" non confermata: il presidio resta ${row.pendingActive ? 'spento' : 'attivo'}`,
      rationale: input.rationale,
      before: { module: key, pendingActive: row.pendingActive },
      after: { module: key, active: row.active },
    });
    return;
  }
  await setModuleState(ctx.db, ctx.actor, ctx.tenantId, key, row.pendingActive, input.rationale, row.pendingRequestedBy ?? undefined);
});
