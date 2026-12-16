import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { proposals } from '../db/schema.js';
import { can } from '../auth/permissions.js';
import { assertAllowed, decideProposalResolve } from '../domain/policy.js';
import { recordEvent } from '../audit/audit.js';
import { conflict, notFound } from '../errors.js';
import { parse, pathId, zRationale, zUuid } from '../http/validation.js';
import { proposalView } from './format.js';
import { activeModules, moduleLabel } from '../domain/modules.js';

const listQuery = z.object({ systemId: zUuid.optional() }).strict();
const resolveBody = z.object({ outcome: z.enum(['accepted', 'dismissed']), rationale: zRationale }).strict();

/**
 * Proposte del Navigator: in questo slice sono record di esempio, nessuna chiamata a modelli.
 * Accettare una proposta registra la scelta umana ma NON modifica dati di governance:
 * eventuali modifiche seguono il workflow ordinario.
 */
export async function proposalRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/proposals', async (req) =>
    deps.tx(req, async (db, p) => {
      const q = parse(listQuery, req.query);
      if (!(await activeModules(db, p.tenantId)).has('navigator')) return [];
      const conds = [eq(proposals.tenantId, p.tenantId)];
      if (q.systemId) conds.push(eq(proposals.systemId, q.systemId.toLowerCase()));
      const rows = await db.select().from(proposals).where(and(...conds)).orderBy(asc(proposals.createdAt));
      return rows.map(proposalView);
    }),
  );

  app.post('/proposals/:id/resolve', async (req) =>
    deps.tx(req, async (db, p) => {
      const id = pathId((req.params as any).id, 'Proposta');
      const [prop] = await db
        .select()
        .from(proposals)
        .where(and(eq(proposals.tenantId, p.tenantId), eq(proposals.id, id)))
        .for('update');
      if (!prop) throw notFound('Proposta');
      const body = parse(resolveBody, req.body);
      assertAllowed(decideProposalResolve(can(p, 'proposal.resolve')));
      if (!(await activeModules(db, p.tenantId)).has('navigator')) {
        throw conflict('MODULE_INACTIVE', `Il presidio "${moduleLabel('navigator')}" non è attivo per questa organizzazione`, { module: 'navigator' });
      }
      if (prop.status !== 'draft') throw conflict('PROPOSAL_ALREADY_RESOLVED', 'La proposta è già stata risolta');
      const [updated] = await db
        .update(proposals)
        .set({ status: body.outcome, resolvedBy: p.userId, resolvedAt: new Date(), resolutionRationale: body.rationale })
        .where(and(eq(proposals.tenantId, p.tenantId), eq(proposals.id, id)))
        .returning();
      await recordEvent(db, p, p.tenantId, {
        action: body.outcome === 'accepted' ? 'proposal.accepted' : 'proposal.dismissed',
        entityType: 'proposal',
        entityId: id,
        systemId: prop.systemId,
        summary: `Proposta del Navigator ${body.outcome === 'accepted' ? 'accettata' : 'scartata'}: ${prop.title}`,
        rationale: body.rationale,
        before: { status: 'draft' },
        after: { status: body.outcome, sources: prop.sources, generatedBy: prop.generatedBy },
      });
      return proposalView(updated);
    }),
  );
}
