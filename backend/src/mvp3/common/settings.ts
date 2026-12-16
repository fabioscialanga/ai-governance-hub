/** Impostazioni di MVP 3 per tenant: soglia minima di numerosità k (default 5, il cliente può solo alzarla). */
import { eq } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import type { Principal } from '../../auth/types.js';
import { recordEvent } from '../../audit/audit.js';
import { conflict } from '../../errors.js';
import { mvp3Settings } from '../schema.js';
import { PLATFORM_K_MIN } from './threshold.js';

export async function getKMin(db: Executor, tenantId: string): Promise<number> {
  const [row] = await db.select({ kMin: mvp3Settings.kMin }).from(mvp3Settings).where(eq(mvp3Settings.tenantId, tenantId));
  return Math.max(PLATFORM_K_MIN, row?.kMin ?? PLATFORM_K_MIN);
}

export async function raiseKMin(db: Executor, p: Principal, kMin: number, rationale: string): Promise<{ kMin: number; previous: number }> {
  const [row] = await db.select().from(mvp3Settings).where(eq(mvp3Settings.tenantId, p.tenantId)).for('update');
  const previous = Math.max(PLATFORM_K_MIN, row?.kMin ?? PLATFORM_K_MIN);
  if (kMin < previous) {
    throw conflict('K_MIN_DECREASE_NOT_ALLOWED', `La soglia minima si può solo alzare: oggi è ${previous}`, { current: previous });
  }
  if (kMin === previous) return { kMin, previous };
  if (row) {
    await db.update(mvp3Settings).set({ kMin, updatedBy: p.userId, updatedAt: new Date() }).where(eq(mvp3Settings.tenantId, p.tenantId));
  } else {
    await db.insert(mvp3Settings).values({ tenantId: p.tenantId, kMin, updatedBy: p.userId });
  }
  await recordEvent(db, p, p.tenantId, {
    action: 'mvp3.k_min_raised',
    entityType: 'tenant_settings',
    entityId: p.tenantId,
    summary: `Soglia minima di numerosità alzata da ${previous} a ${kMin}`,
    rationale,
    before: { kMin: previous },
    after: { kMin },
  });
  return { kMin, previous };
}
