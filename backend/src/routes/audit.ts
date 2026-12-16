import { jobLabel } from '../jobs/failures.js';
import { publicJobMessage } from '../email/tenant-mail.js';
import { and, desc, eq, isNull, lt, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { auditEvents } from '../db/schema.js';
import { requirePermission } from '../auth/permissions.js';
import { parse } from '../http/validation.js';
import { iso } from '../util/dates.js';
import { auditItemsView } from '../audit/view.js';
import { filterAuditForViewer } from '../oversight/audit-visibility.js'; // T-178
import { forbidden } from '../errors.js';
import { chainHeads, headDocument, lastChecks } from '../audit/chain.js';
import { configuredChainHash } from '../audit/hash-alg.js';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';

/** Chi amministra la piattaforma nell'organizzazione (account con `is_admin`). */
async function isPlatformAdmin(db: Executor, p: Principal): Promise<boolean> {
  return ((await db.execute(sql`select 1 from auth_accounts where user_id = ${p.userId} and is_admin and disabled_at is null`)).rows as unknown[]).length > 0;
}

const query = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    before: z.coerce.number().int().positive().optional(),
    scope: z.enum(['all', 'organization']).default('all'),
  })
  .strict();

/**
 * Registro dell'organizzazione (SEC-64): tutti gli eventi del tenant, compresi quelli senza impiego
 * (presidi, applicativi, tentativi respinti). Solo CAIO e auditor. `scope=organization` = solo eventi senza impiego.
 */
export async function auditRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/audit-trail', async (req) =>
    deps.tx(req, async (db, p) => {
      requirePermission(p, 'audit.read_tenant');
      const q = parse(query, req.query);
      const conds = [eq(auditEvents.tenantId, p.tenantId)];
      if (q.before) conds.push(lt(auditEvents.seq, q.before));
      if (q.scope === 'organization') conds.push(isNull(auditEvents.systemId));
      const rows = await db
        .select()
        .from(auditEvents)
        .where(and(...conds))
        .orderBy(desc(auditEvents.seq))
        .limit(q.limit + 1);
      // T-178: le voci del presidio «Sorveglianza umana» solo a chi le può vedere (S.2); la pagina resta quella del
      // registro (nextBefore = ultima voce letta), anche se qualche voce è stata tolta
      const page = rows.slice(0, q.limit);
      const items = await auditItemsView(db, p.tenantId, await filterAuditForViewer(db, p, page), p.role);
      return { items, nextBefore: rows.length > q.limit ? page[page.length - 1].seq : null };
    }),
  );

  /**
   * audit-0.10.2: catena delle impronte del registro — impronta di testa di ciascuna catena dell'organizzazione ed esito
   * dell'ultima verifica (giro quotidiano o `npm run audit:verify`). Sola lettura: CAIO, auditor, chi amministra.
   */
  const chainReader = async (db: Executor, p: Principal) => {
    if (!['caio', 'auditor'].includes(p.role) && !(await isPlatformAdmin(db, p))) throw forbidden('La catena del registro la vedono il CAIO, l’auditor e chi amministra la piattaforma');
  };
  app.get('/audit-chain', async (req) =>
    deps.tx(req, async (db, p) => {
      await chainReader(db, p);
      const heads = await chainHeads(db, p.tenantId);
      const checks = await lastChecks(db, p.tenantId);
      // 0044: con quale algoritmo è calcolata l'impronta di testa e quale vale per le righe nuove (AUDIT_CHAIN_HASH)
      const newEntriesAlg = configuredChainHash();
      return {
        chains: heads.map((h) => ({ table: h.table, headSeq: h.chainSeq, headHash: h.hash, headAlg: h.hashAlg, lastCheck: checks.find((c) => c.table === h.table) ?? null })),
        newEntriesAlg,
        algorithmNote: `Le voci nuove del registro hanno l’impronta calcolata con ${newEntriesAlg}; ogni voce già scritta resta con il suo algoritmo e si verifica con quello.`,
        limit: 'Chi controlla il database con i privilegi del proprietario può riscrivere l’intera catena: conserva fuori dal sistema l’impronta di testa (GET /audit-chain/head) e confrontala.',
      };
    }),
  );
  app.get('/audit-chain/head', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      await chainReader(db, p);
      const doc = headDocument(p.tenantId, await chainHeads(db, p.tenantId), new Date());
      reply.header('Content-Disposition', `attachment; filename="impronta-registro-${doc.generatedAt.slice(0, 10)}.json"`);
      return doc;
    }),
  );

  /**
   * T-208: oggetti che il giro automatico non è riuscito a elaborare (aperti e chiusi negli ultimi 30 giorni). Sola
   * lettura: chi amministra la piattaforma e il CAIO. Il messaggio non contiene dati (né query né parametri).
   */
  app.get('/jobs/failures', async (req) =>
    deps.tx(req, async (db, p) => {
      if (p.role !== 'caio' && !(await isPlatformAdmin(db, p))) throw forbidden('Lo stato del giro automatico lo vedono chi amministra la piattaforma e il CAIO');
      const items = (
        await db.execute(sql`
          select id, job, entity_type as "entityType", entity_id as "entityId", category, message, consecutive,
                 first_failed_at as "firstFailedAt", last_failed_at as "lastFailedAt", resolved_at as "resolvedAt"
          from job_item_failures where tenant_id = ${p.tenantId} and (resolved_at is null or resolved_at > now() - interval '30 days')
          order by resolved_at is not null, consecutive desc, last_failed_at desc limit 200`)
      ).rows as { consecutive: number; resolvedAt: Date | null; firstFailedAt: Date; lastFailedAt: Date }[];
      const view = items.map((r) => ({
        ...r,
        // giro 37 (R35-3): per l'invio delle e-mail solo l'esito generico, anche sulle righe scritte prima
        message: publicJobMessage((r as unknown as { job: string }).job, (r as unknown as { message: string | null }).message),
        // audit-0.10.3: che lavoro non è stato fatto, in parole
        jobText: jobLabel((r as unknown as { job: string }).job),
        firstFailedAt: new Date(r.firstFailedAt).toISOString(),
        lastFailedAt: new Date(r.lastFailedAt).toISOString(),
        resolvedAt: r.resolvedAt ? new Date(r.resolvedAt).toISOString() : null,
        open: !r.resolvedAt,
        persistent: !r.resolvedAt && r.consecutive >= 3,
      }));
      return { open: view.filter((v) => v.open).length, persistent: view.filter((v) => v.persistent).length, items: view };
    }),
  );
}
