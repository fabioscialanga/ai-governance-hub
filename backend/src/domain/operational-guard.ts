/**
 * T-192 (audit-0.5.0): guardia degli incarichi operativi. Dalla audit-0.6.0 la regola vive nel punto unico
 * `policy.ts` (`assignable`, dovere `operational`): questo modulo resta solo per compatibilità e la chiama.
 * I chiamanti nuovi usano `assignField` con la chiave del registro dei campi persona (`person-fields.ts`).
 */
import type { Executor } from '../db/client.js';
import { assignable, type AssignTarget } from './policy.js';

export type { AssignTarget };

export async function assertOperationalAssignable(db: Executor, tenantId: string, userId: string | null | undefined, o: AssignTarget): Promise<void> {
  await assignable(db, tenantId, userId, 'operational', o);
}
