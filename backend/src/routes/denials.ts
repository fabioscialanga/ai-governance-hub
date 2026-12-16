import type { FastifyRequest } from 'fastify';
import type { AppDeps } from '../app.js';
import { recordEvent } from '../audit/audit.js';
import { AppError } from '../errors.js';

/**
 * I tentativi respinti per segregazione dei compiti vengono registrati (SEC-15). La transazione della
 * richiesta è stata annullata, quindi l'evento si scrive in una transazione separata.
 */
export async function withDenialAudit<T>(
  deps: AppDeps,
  req: FastifyRequest,
  entity: { type: string; id: string },
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AppError && e.code === 'SEGREGATION_OF_DUTIES' && req.principal) {
      try {
        await deps.tx(req, async (db, p) => {
          await recordEvent(db, p, p.tenantId, {
            action: 'security.segregation_denied',
            entityType: entity.type,
            entityId: entity.id,
            systemId: (e.details.systemId as string | undefined) ?? null,
            summary: `Tentativo respinto per segregazione dei compiti: ${e.message}`,
            after: { code: e.code },
          });
        });
      } catch (logErr) {
        req.log.error({ err: logErr }, 'registrazione del tentativo respinto fallita');
      }
    }
    throw e;
  }
}
