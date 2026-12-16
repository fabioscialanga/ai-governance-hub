import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { aiSystems, applications } from '../db/schema.js';
import { requirePermission } from '../auth/permissions.js';
import { recordEvent } from '../audit/audit.js';
import { conflict } from '../errors.js';
import { parse, zShort, zText } from '../http/validation.js';
import { iso } from '../util/dates.js';

const createBody = z.object({ name: zShort, vendorName: zShort.nullable().optional(), description: zText.nullable().optional() }).strict();

/** Applicativi: raggruppamento degli impieghi che ospitano (decisione U1). */
export async function applicationRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/applications', async (req) =>
    deps.tx(req, async (db, p) => {
      const apps = await db.select().from(applications).where(eq(applications.tenantId, p.tenantId)).orderBy(asc(applications.name));
      const uses = await db
        .select({
          id: aiSystems.id,
          code: aiSystems.code,
          name: aiSystems.name,
          applicationId: aiSystems.applicationId,
          aiActCategory: aiSystems.aiActCategory,
          aiActRoles: aiSystems.aiActRoles,
          lifecycleStatus: aiSystems.lifecycleStatus,
        })
        .from(aiSystems)
        .where(eq(aiSystems.tenantId, p.tenantId))
        .orderBy(asc(aiSystems.code));
      return apps.map((a) => ({
        id: a.id,
        name: a.name,
        vendorName: a.vendorName,
        description: a.description,
        createdAt: iso(a.createdAt),
        systems: uses
          .filter((u) => u.applicationId === a.id)
          .map(({ applicationId: _a, aiActRoles, ...u }) => ({ ...u, aiActRoles: aiActRoles ?? null })),
      }));
    }),
  );

  app.post('/applications', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      requirePermission(p, 'application.create');
      const body = parse(createBody, req.body);
      const [dup] = await db
        .select({ id: applications.id })
        .from(applications)
        .where(and(eq(applications.tenantId, p.tenantId), eq(applications.name, body.name)));
      if (dup) throw conflict('APPLICATION_EXISTS', 'Esiste già un applicativo con questo nome', { id: dup.id });
      const [a] = await db
        .insert(applications)
        .values({ tenantId: p.tenantId, name: body.name, vendorName: body.vendorName ?? null, description: body.description ?? null })
        .returning();
      await recordEvent(db, p, p.tenantId, {
        action: 'application.created',
        entityType: 'application',
        entityId: a.id,
        summary: `Registrato l'applicativo ${a.name}`,
        after: body,
      });
      reply.status(201);
      return { id: a.id, name: a.name, vendorName: a.vendorName, description: a.description, createdAt: iso(a.createdAt), systems: [] };
    }),
  );
}
