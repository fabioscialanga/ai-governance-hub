import { sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { tenantCounters } from '../db/schema-mvp2.js';

/** Progressivo per tenant, tipo e anno, mai riusato (INC-2026-001, AZ-2026-0001). Atomico sotto concorrenza. */
export async function nextCounter(db: Executor, tenantId: string, kind: string, year: number): Promise<number> {
  const [row] = await db
    .insert(tenantCounters)
    .values({ tenantId, kind, year, value: 1 })
    .onConflictDoUpdate({ target: [tenantCounters.tenantId, tenantCounters.kind, tenantCounters.year], set: { value: sql`${tenantCounters.value} + 1` } })
    .returning();
  return row.value;
}

/** Porta il contatore almeno a `value` (seed con codici fissati). */
export async function bumpCounter(db: Executor, tenantId: string, kind: string, year: number, value: number): Promise<void> {
  await db
    .insert(tenantCounters)
    .values({ tenantId, kind, year, value })
    .onConflictDoUpdate({ target: [tenantCounters.tenantId, tenantCounters.kind, tenantCounters.year], set: { value: sql`greatest(${tenantCounters.value}, ${value})` } });
}
