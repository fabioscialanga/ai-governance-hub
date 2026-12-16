/** Politica incidenti: lettura, proposta e approvazione segregata (A.6, SoD-POL). */
import { and, desc, eq } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { tasks } from '../db/schema.js';
import { tenantPolicies } from '../db/schema-mvp2.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, forbidden } from '../errors.js';
import { registerStandaloneHandler, tenantModeOf, type EngineCtx } from '../workflow/engine.js';
import { userNames } from '../domain/compliance.js';
import { enqueueNotification } from '../notifications/index.js';
import { addDays, today } from '../util/dates.js';
import { now } from '../util/clock.js';
import { DEFAULT_INCIDENT_POLICY, incidentPolicy, loosenings, policyContentSchema, policyTable, type IncidentPolicy } from './policy.js';
import { assertNotParty, partiesOf, pickDecider } from '../domain/policy.js';
import { openDeciderMissing } from '../domain/decider-missing.js';

type Ctx = EngineCtx & { actor: NonNullable<EngineCtx['actor']> };
const fmt = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', year: 'numeric' });

export async function policyView(db: Executor, tenantId: string) {
  const names = await userNames(db, tenantId);
  const inUse = await incidentPolicy(db, tenantId);
  const [active] = await db
    .select()
    .from(tenantPolicies)
    .where(and(eq(tenantPolicies.tenantId, tenantId), eq(tenantPolicies.kind, 'incident'), eq(tenantPolicies.status, 'active')))
    .limit(1);
  const [pending] = await db
    .select()
    .from(tenantPolicies)
    .where(and(eq(tenantPolicies.tenantId, tenantId), eq(tenantPolicies.kind, 'incident'), eq(tenantPolicies.status, 'pending')))
    .limit(1);
  const approver = active?.approvedBy ? names.get(active.approvedBy) ?? null : null;
  return {
    active: active
      ? { version: active.version, content: active.content, approvedByName: approver, approvedAt: active.approvedAt?.toISOString() ?? null, effectiveFrom: active.effectiveFrom?.toISOString() ?? null }
      : null,
    default: DEFAULT_INCIDENT_POLICY,
    inUse: inUse.content,
    inUseSource: inUse.source,
    notice: active
      ? `Versione ${active.version}, approvata da ${approver ?? 'un’altra persona'} il ${active.approvedAt ? fmt.format(active.approvedAt) : '—'}`
      : 'Politica in uso: valori predefiniti, non ancora approvati',
    pending: pending
      ? {
          version: pending.version,
          content: pending.content,
          proposedByName: names.get(pending.proposedBy) ?? null,
          proposedAt: pending.proposedAt.toISOString(),
          taskId: pending.taskId,
          isLoosening: pending.isLoosening,
          loosenings: pending.loosenings,
        }
      : null,
    table: policyTable(inUse.content),
  };
}

export async function proposePolicy(ctx: Ctx, content: IncidentPolicy, rationale: string) {
  if (!['caio', 'compliance'].includes(ctx.actor.role)) throw forbidden('Propongono la politica incidenti il CAIO o Compliance');
  const parsed = policyContentSchema.parse(content);
  const [pending] = await ctx.db
    .select({ id: tenantPolicies.id, taskId: tenantPolicies.taskId })
    .from(tenantPolicies)
    .where(and(eq(tenantPolicies.tenantId, ctx.tenantId), eq(tenantPolicies.kind, 'incident'), eq(tenantPolicies.status, 'pending')));
  if (pending) throw conflict('POLICY_PROPOSAL_PENDING', 'C’è già una proposta di politica in attesa di approvazione', { taskId: pending.taskId });
  const current = await incidentPolicy(ctx.db, ctx.tenantId);
  const loose = loosenings(current.content, parsed);
  const enterprise = (await tenantModeOf(ctx.db, ctx.tenantId)) === 'enterprise';
  // un allentamento in enterprise lo approva il board; altrimenti CAIO o Compliance diversi dal proponente
  const roles = loose.length && enterprise ? ['board'] : ctx.actor.role === 'caio' ? ['compliance', 'caio'] : ['caio', 'compliance'];
  // scelta dal punto unico (T-202): mai chi propone né chi è legato a lui per origine (giro 23, T-229)
  const parties = partiesOf([ctx.actor.userId, 'ha proposto la politica incidenti']);
  const pick = await pickDecider(ctx.db, ctx.tenantId, { roles, parties });
  const approver = pick.userId;
  const [last] = await ctx.db
    .select({ v: tenantPolicies.version })
    .from(tenantPolicies)
    .where(and(eq(tenantPolicies.tenantId, ctx.tenantId), eq(tenantPolicies.kind, 'incident')))
    .orderBy(desc(tenantPolicies.version))
    .limit(1);
  const version = (last?.v ?? 0) + 1;
  const [row] = await ctx.db
    .insert(tenantPolicies)
    .values({ tenantId: ctx.tenantId, kind: 'incident', version, content: parsed, status: 'pending', rationale, proposedBy: ctx.actor.userId, proposedAt: now(), isLoosening: loose.length > 0, loosenings: loose })
    .returning();
  const [task] = await ctx.db
    .insert(tasks)
    .values({
      tenantId: ctx.tenantId,
      kind: 'decision',
      category: 'incident_policy',
      module: 'incidents',
      title: `Approvare la politica incidenti (versione ${version})`,
      contextLabel: 'Impostazioni · Politica incidenti',
      consequenceIfIgnored: 'Se non decidi, resta in uso la politica attuale.',
      note: loose.length ? `Allentamenti: ${loose.join('; ')}` : null,
      dueDate: addDays(today(), 10),
      escalation: 'default',
      assigneeId: approver,
      requestedBy: ctx.actor.userId,
      allowedActions: ['approve', 'reject'],
      gate: [{ key: 'segregation', type: 'segregation_of_duties', label: 'Chi approva non ha proposto la politica' }],
      assessedBy: ctx.actor.userId,
      resolvesCondition: `policy:${row.id}`,
      subjectType: 'tenant_policy',
      subjectId: row.id,
      createdAt: now(),
    })
    .returning();
  await ctx.db.update(tenantPolicies).set({ taskId: task.id }).where(and(eq(tenantPolicies.tenantId, ctx.tenantId), eq(tenantPolicies.id, row.id)));
  if (approver) await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [approver], event: 'task.assigned', title: `Hai una decisione: approvare la politica incidenti (versione ${version})`, link: { kind: 'task', id: task.id } });
  else await openDeciderMissing(ctx.db, ctx.tenantId, task, pick, { roles, parties, what: `Politica incidenti (versione ${version})` });
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'policy.proposed',
    entityType: 'tenant_policy',
    entityId: row.id,
    summary: `Proposta la politica incidenti versione ${version}${loose.length ? ` (allentamenti: ${loose.length})` : ''}`,
    rationale,
    after: { version, isLoosening: loose.length > 0, loosenings: loose, approverRole: roles[0] },
  });
  return { taskId: task.id, isLoosening: loose.length > 0, loosenings: loose };
}

registerStandaloneHandler('incident_policy', async (ctx, task, input) => {
  const id = (task.resolvesCondition ?? '').replace('policy:', '');
  const [row] = await ctx.db.select().from(tenantPolicies).where(and(eq(tenantPolicies.tenantId, ctx.tenantId), eq(tenantPolicies.id, id))).for('update');
  if (!row || row.status !== 'pending') throw conflict('POLICY_PROPOSAL_PENDING', 'La proposta non è più in attesa');
  if (input.action === 'approve') {
    await assertNotParty(ctx.db, ctx.tenantId, partiesOf([row.proposedBy, 'ha proposto la politica incidenti']), ctx.actor!.userId, 'Approvare la politica incidenti', { policyId: row.id });
    const enterprise = (await tenantModeOf(ctx.db, ctx.tenantId)) === 'enterprise';
    if (row.isLoosening && enterprise && ctx.actor!.role !== 'board') throw forbidden('Un allentamento della politica lo approva il vertice');
    await ctx.db
      .update(tenantPolicies)
      .set({ status: 'retired' })
      .where(and(eq(tenantPolicies.tenantId, ctx.tenantId), eq(tenantPolicies.kind, 'incident'), eq(tenantPolicies.status, 'active')));
    await ctx.db
      .update(tenantPolicies)
      .set({ status: 'active', approvedBy: ctx.actor!.userId, approvedAt: now(), approvalRationale: input.rationale, effectiveFrom: now() })
      .where(eq(tenantPolicies.id, row.id));
  } else {
    await ctx.db.update(tenantPolicies).set({ status: 'rejected', approvedBy: ctx.actor!.userId, approvedAt: now(), approvalRationale: input.rationale }).where(eq(tenantPolicies.id, row.id));
  }
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: input.action === 'approve' ? 'policy.approved' : 'policy.rejected',
    entityType: 'tenant_policy',
    entityId: row.id,
    summary: `Politica incidenti versione ${row.version} ${input.action === 'approve' ? 'approvata: vale per i nuovi incidenti' : 'respinta'}`,
    rationale: input.rationale,
    after: { version: row.version, status: input.action === 'approve' ? 'active' : 'rejected' },
  });
});
