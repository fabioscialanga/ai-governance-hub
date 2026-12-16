/**
 * L'incidente come oggetto di un percorso (E1): caricamento filtrato per tenant e campi aggiornabili dagli effetti
 * `set_subject` (elenco chiuso: un campo non ammesso è un errore di definizione).
 */
import { and, eq, notInArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { actions, incidentRcas, incidents } from '../db/schema-mvp2.js';
import { recordEvent } from '../audit/audit.js';
import type { Principal } from '../auth/types.js';
import { now } from '../util/clock.js';

export type IncidentRow = typeof incidents.$inferSelect;

export const INCIDENT_SETTABLE = new Set([
  'status',
  'closedAt',
  'causeKnown',
  'rcaStatus',
  'rcaReturnReason',
  'rcaReturnRationale',
  'notIncidentConfirmedBy',
]);

export function containedLate(i: Pick<IncidentRow, 'containedAt' | 'containmentDueAt'>, at: Date = now()): boolean {
  if (!i.containmentDueAt) return false;
  return i.containedAt ? i.containedAt.getTime() > i.containmentDueAt.getTime() : at.getTime() > i.containmentDueAt.getTime();
}

export async function loadIncidentSubject(db: Executor, tenantId: string, id: string): Promise<Record<string, unknown> | null> {
  const [i] = await db.select().from(incidents).where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, id)));
  if (!i) return null;
  const [rca] = await db.select().from(incidentRcas).where(and(eq(incidentRcas.tenantId, tenantId), eq(incidentRcas.incidentId, id)));
  return {
    ...i,
    rcaAuthorId: rca?.authorId ?? null,
    rcaStatus: rca?.status ?? null,
    containedLate: containedLate(i),
  };
}

export async function incidentActionOwners(db: Executor, tenantId: string, id: string): Promise<string[]> {
  const rows = await db
    .select({ ownerId: actions.ownerId })
    .from(actions)
    .where(and(eq(actions.tenantId, tenantId), eq(actions.originType, 'incident'), eq(actions.originId, id), notInArray(actions.status, ['withdrawn'])));
  return [...new Set(rows.map((r) => r.ownerId))];
}

export async function setIncidentFields(
  db: Executor,
  tenantId: string,
  actor: Principal | null,
  id: string,
  patch: Record<string, unknown>,
  cause: string,
): Promise<void> {
  const [i] = await db.select().from(incidents).where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, id))).for('update');
  if (!i) throw new Error('Incidente assente');
  const incPatch: Record<string, unknown> = {};
  for (const k of ['status', 'closedAt', 'causeKnown', 'notIncidentConfirmedBy']) if (k in patch) incPatch[k] = patch[k];
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(incPatch)) {
    const old = (i as Record<string, unknown>)[k];
    const same = old instanceof Date && v instanceof Date ? old.getTime() === v.getTime() : old === v;
    if (same) delete incPatch[k];
    else {
      before[k] = old ?? null;
      after[k] = v;
    }
  }
  if (Object.keys(incPatch).length) {
    await db
      .update(incidents)
      .set({ ...(incPatch as Partial<IncidentRow>), updatedAt: now(), rowVersion: i.rowVersion + 1 })
      .where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, id)));
  }
  if ('rcaStatus' in patch) {
    const [rca] = await db.select().from(incidentRcas).where(and(eq(incidentRcas.tenantId, tenantId), eq(incidentRcas.incidentId, id))).for('update');
    if (rca && rca.status !== patch.rcaStatus) {
      const st = String(patch.rcaStatus);
      await db
        .update(incidentRcas)
        .set({
          status: st,
          updatedAt: now(),
          ...(st === 'validated' ? { validatedAt: now(), validatedBy: actor?.userId ?? null, returnReason: null, returnRationale: null } : {}),
          ...(st === 'returned'
            ? { returnReason: (patch.rcaReturnReason as string | undefined) ?? 'other', returnRationale: (patch.rcaReturnRationale as string | undefined) ?? null }
            : {}),
        })
        .where(and(eq(incidentRcas.tenantId, tenantId), eq(incidentRcas.id, rca.id)));
      before.rcaStatus = rca.status;
      after.rcaStatus = st;
      if (st === 'returned') after.returnReason = patch.rcaReturnReason ?? 'other';
    }
  }
  if (Object.keys(after).length === 0) return;
  await recordEvent(db, actor, tenantId, {
    action: after.status === 'closed' ? 'incident.closed' : after.rcaStatus === 'validated' ? 'incident.rca_validated' : after.rcaStatus === 'returned' ? 'incident.rca_returned' : 'incident.updated',
    entityType: 'incident',
    entityId: id,
    systemId: i.systemId,
    summary: `${i.code}: ${Object.keys(after).join(', ')} aggiornati (${cause})`,
    before,
    after: Object.fromEntries(Object.entries(after).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v])),
  });
}
