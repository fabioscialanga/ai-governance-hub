import type { Executor } from '../db/client.js';
import { auditEvents } from '../db/schema.js';
import type { Principal } from '../auth/types.js';
import { fixedClock } from '../util/clock.js';
import { elideDateArticles } from '../util/dates.js';

export type AuditInput = {
  action: string;
  entityType: string;
  entityId?: string | null;
  systemId?: string | null;
  summary: string;
  rationale?: string | null;
  before?: unknown;
  after?: unknown;
  occurredAt?: Date;
};

/**
 * Scrive un evento nel registro append-only. Va chiamata nella STESSA transazione della modifica:
 * se la scrittura dell'evento fallisce, fallisce anche la modifica.
 */
export async function recordEvent(db: Executor, actor: Principal | null, tenantId: string, e: AuditInput): Promise<void> {
  await db.insert(auditEvents).values({
    tenantId,
    actorId: actor?.userId ?? null,
    actorName: actor?.name ?? 'Sistema',
    actorRole: actor?.role ?? null,
    authMethod: actor?.authMethod ?? null,
    action: e.action,
    entityType: e.entityType,
    entityId: e.entityId ?? null,
    systemId: e.systemId ?? null,
    summary: elideDateArticles(e.summary),
    rationale: e.rationale ?? null,
    before: e.before ?? null,
    after: e.after ?? null,
    // l'orologio fissato vale solo durante il seed della demo (ricostruzione di una storia con le sue ore)
    ...(e.occurredAt ? { occurredAt: e.occurredAt } : fixedClock() ? { occurredAt: fixedClock()! } : {}),
    // registrazione: ora del database, salvo l'orologio fissato del seed (la storia ricostruita ha le sue ore)
    ...(fixedClock() ? { recordedAt: fixedClock()! } : {}),
  });
}
