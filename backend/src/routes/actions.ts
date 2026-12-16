/** Rotte del registro unico delle azioni e delle notifiche in app (contratto 0.7.0, AC.5 e AC.8). */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { AppDeps } from '../app.js';
import { actionProofs, actions, notifications } from '../db/schema-mvp2.js';
import { aiSystems, users } from '../db/schema.js';
import { incidents } from '../db/schema-mvp2.js';
import { incidentAccess, INCIDENT_MANAGER_ROLES } from '../incidents/service.js';
import { AppError, conflict, forbidden, notFound, validationError } from '../errors.js';
import { parse, pathId, zRationale, zUuid } from '../http/validation.js';
import { detectAllowedType, storedFilename } from '../storage/file-validation.js';
import { today } from '../util/dates.js';
import { now } from '../util/clock.js';
import {
  acceptRisk,
  addProof,
  createAction,
  declareDone,
  excludedFromVerification,
  getAction,
  patchAction,
  postponeAction,
  verifyAction,
} from '../actions/service.js';
import { actionDetail, actionSummaries, canSeeAction } from '../actions/view.js';
import { withDenialAudit } from './denials.js';
import { assignField, decideVerification, originOfAction } from '../domain/policy.js';
import { isEarlyVerification } from '../assurance/model.js';
import { registerTaskVisibility } from '../workflow/task-visibility.js';
import type { Principal } from '../auth/types.js';
import type { Executor } from '../db/client.js';

const zDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'data nel formato AAAA-MM-GG');
const listQuery = z
  .object({
    filter: z.enum(['mine', 'to_verify', 'overdue', 'all']).default('mine'),
    origin: z.enum(['incident', 'other']).optional(),
    originId: zUuid.optional(),
    systemId: zUuid.optional(),
    status: z.enum(['awaiting_decision', 'open', 'declared_done', 'closed', 'under_review', 'risk_accepted', 'not_pertinent', 'withdrawn']).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    before: z.string().regex(/^\d{1,6}$/).optional(),
  })
  .strict();
const createBody = z
  .object({
    originType: z.enum(['incident', 'other']),
    originId: zUuid.optional(),
    kind: z.enum(['corrective', 'preventive', 'detective', 'improvement']),
    addresses: z.enum(['cause', 'detection_gap', 'other']).optional(),
    addressesRef: z.string().trim().min(1).max(40).optional(),
    title: z.string().trim().min(5).max(200),
    description: z.string().trim().max(5000).optional(),
    ownerId: zUuid,
    dueDate: zDay,
    closureCriterion: z.string().trim().min(10).max(2000),
    expectedEvidence: z.string().trim().min(5).max(500),
    verifierId: zUuid.optional(),
  })
  .strict();
const patchBody = z
  .object({
    title: z.string().trim().min(5).max(200).optional(),
    description: z.string().trim().max(5000).nullable().optional(),
    ownerId: zUuid.optional(),
    verifierId: zUuid.nullable().optional(),
    rationale: zRationale,
    // campi bloccati: ammessi nello schema solo per rispondere 409 CLOSURE_CRITERION_LOCKED (non 400)
    closureCriterion: z.unknown().optional(),
    dueDate: z.unknown().optional(),
    originalDueDate: z.unknown().optional(),
    originType: z.unknown().optional(),
    originId: z.unknown().optional(),
    expectedEvidence: z.unknown().optional(),
    code: z.unknown().optional(),
  })
  .strict();

const ctxOf = (db: any, p: Principal) => ({ db, tenantId: p.tenantId, actor: p });
// T-107: le attività di un'azione si leggono solo se l'azione è visibile (o se ci lavori)
registerTaskVisibility({ subjectType: 'action' }, async (db, p, task) => {
  if (!task.subjectId) return false;
  const [a] = await db.select().from(actions).where(and(eq(actions.tenantId, p.tenantId), eq(actions.id, task.subjectId)));
  return !!a && (await canSeeAction(db, p, a));
});

const OWNER_ROLES = new Set(['caio', 'system_owner', 'compliance', 'security', 'procurement', 'hr']);
const VERIFIER_ROLES_ALL = new Set(['caio', 'compliance', 'security', 'auditor']);

async function loadVisible(db: Executor, p: Principal, rawId: unknown) {
  const id = pathId(rawId, 'Azione');
  const a = await getAction(db, p.tenantId, id);
  if (!(await canSeeAction(db, p, a))) throw notFound('Azione');
  return a;
}

export async function actionRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/actions', async (req) =>
    deps.tx(req, async (db, p) => {
      const q = parse(listQuery, req.query);
      const conds = [eq(actions.tenantId, p.tenantId)];
      if (q.origin) conds.push(eq(actions.originType, q.origin));
      if (q.originId) {
        // filtro per incidente d'origine: l'incidente deve essere visibile a chi chiede (altrimenti 404)
        const [inc] = await db.select().from(incidents).where(and(eq(incidents.tenantId, p.tenantId), eq(incidents.id, q.originId)));
        if (!inc) throw notFound('Incidente');
        const [sys] = await db.select({ ownerId: aiSystems.ownerId }).from(aiSystems).where(and(eq(aiSystems.tenantId, p.tenantId), eq(aiSystems.id, inc.systemId)));
        if (!(await incidentAccess(db, p, inc, sys ?? { ownerId: null })).visible) throw notFound('Incidente');
        conds.push(eq(actions.originId, q.originId.toLowerCase()));
      }
      if (q.systemId) conds.push(eq(actions.systemId, q.systemId));
      if (q.status) conds.push(eq(actions.status, q.status));
      let rows = await db.select().from(actions).where(and(...conds)).orderBy(actions.dueDate, actions.code);
      if (q.filter === 'mine') {
        // audit-0.10.3 (voce 27): «da fare da me» = le mie azioni più quelle in cui un'attività aperta aspetta me
        // (rilievo da decidere, riesame al terzo rinvio, verifica assegnata): coerente con il testo di stato
        const waiting = new Set(
          ((await db.execute(sql`select subject_id from tasks where tenant_id = ${p.tenantId} and status = 'open' and assignee_id = ${p.userId} and subject_id is not null`)).rows as { subject_id: string }[]).map((r) => r.subject_id),
        );
        rows = rows.filter((a) => a.ownerId === p.userId || waiting.has(a.id) || (a.status === 'declared_done' && a.verifierId === p.userId));
      }
      else if (q.filter === 'to_verify') {
        const out = [];
        for (const a of rows.filter((x) => x.status === 'declared_done')) {
          // T-196: un auditor vede da verificare solo le azioni dei rilievi
          if (p.role === 'auditor' && originOfAction(a) !== 'audit_finding') continue;
          // T-201: solo chi il punto unico ammette a verificare (il nominato ancora ammesso, altrimenti chi governa)
          if ((await decideVerification(db, p.tenantId, p.userId, a, 'perform')).allowed) out.push(a);
        }
        rows = out;
      } else if (q.filter === 'overdue') rows = rows.filter((a) => ['open', 'under_review'].includes(a.status) && a.dueDate < today());
      const visible = [];
      for (const a of rows) if (await canSeeAction(db, p, a)) visible.push(a);
      const offset = q.before ? Number(q.before) : 0;
      const page = visible.slice(offset, offset + q.limit);
      return { items: await actionSummaries(db, p, page), nextBefore: offset + page.length < visible.length ? String(offset + page.length) : null };
    }),
  );

  app.post('/actions', async (req, reply) => {
    return withDenialAudit(deps, req, { type: 'action', id: '00000000-0000-4000-8000-000000000000' }, () =>
      deps.tx(req, async (db, p) => {
        const body = parse(createBody, req.body);
        // T-192 (SoD-AUD-6/7): il responsabile non è un auditor né chi verifica l'impiego in una verifica aperta
        let systemId: string | null = null;
        if (body.originType === 'incident' && body.originId) {
          const [inc] = await db.select({ systemId: incidents.systemId }).from(incidents).where(and(eq(incidents.tenantId, p.tenantId), eq(incidents.id, body.originId.toLowerCase())));
          systemId = inc?.systemId ?? null;
        }
        await assignField(db, p.tenantId, 'routes/actions.ts#createBody.ownerId', body.ownerId.toLowerCase(), { systemId });
        const a = await createAction(ctxOf(db, p), {
          ...body,
          originId: body.originId?.toLowerCase(),
          ownerId: body.ownerId.toLowerCase(),
          verifierId: body.verifierId?.toLowerCase(),
        });
        reply.status(201);
        return { action: await actionDetail(db, p, a) };
      }),
    );
  });

  app.get('/actions/:id', async (req) =>
    deps.tx(req, async (db, p) => {
      const a = await loadVisible(db, p, (req.params as any).id);
      return actionDetail(db, p, a);
    }),
  );

  app.patch('/actions/:id', async (req) => {
    const id = pathId((req.params as any).id, 'Azione');
    return withDenialAudit(deps, req, { type: 'action', id }, () =>
      deps.tx(req, async (db, p) => {
        const cur = await loadVisible(db, p, id);
        const body = parse(patchBody, req.body) as Record<string, unknown>;
        // la verifica anticipata dopo un allarme è lavoro di verifica: la conduce un auditor (non è un incarico operativo)
        if (typeof body.ownerId === 'string' && body.ownerId.toLowerCase() !== cur.ownerId && !isEarlyVerification(cur)) {
          await assignField(db, p.tenantId, 'routes/actions.ts#patchBody.ownerId', body.ownerId.toLowerCase(), { systemId: cur.systemId });
        }
        const a = await patchAction(ctxOf(db, p), id, body);
        return { action: await actionDetail(db, p, a) };
      }),
    );
  });

  app.post('/actions/:id/proofs', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      const a = await loadVisible(db, p, (req.params as any).id);
      if (!req.isMultipart()) throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Serve una richiesta multipart/form-data con un file');
      const fields: Record<string, string> = {};
      let file: { buffer: Buffer; filename: string } | null = null;
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'file' || file) {
            await part.toBuffer().catch(() => undefined);
            throw validationError('È ammesso un solo file nel campo "file"');
          }
          file = { buffer: await part.toBuffer(), filename: part.filename };
        } else {
          if (typeof part.value !== 'string') throw validationError('Campo non valido');
          fields[part.fieldname] = part.value;
        }
      }
      if (!file) throw validationError('File mancante (campo "file")', { field: 'file' });
      const extra = Object.keys(fields).filter((k) => k !== 'note');
      if (extra.length) throw validationError('Campi non previsti', { fields: extra });
      const note = (fields.note ?? '').trim().slice(0, 1000) || null;
      const detected = detectAllowedType(file.buffer, file.filename);
      if (!detected) throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Tipo di file non ammesso: sono accettati PDF, DOCX, XLSX, PNG, JPEG, TXT e CSV');
      // T-205: anche in riesame (un riesame in attesa non blocca gli atti che proteggono)
      if (a.status !== 'open' && a.status !== 'under_review') throw conflict('ACTION_STATE_CHANGED', 'Le prove si allegano finché l’azione è da fare');
      if (a.ownerId !== p.userId && p.role !== 'caio') {
        throw forbidden('Allega le prove il responsabile dell’azione (o il CAIO)');
      }
      const stored = await deps.storage.put(p.tenantId, file.buffer);
      const proof = await addProof(ctxOf(db, p), a.id, { storageKey: stored.storageKey, sha256: stored.sha256, mimeType: detected.mime, sizeBytes: stored.sizeBytes, filename: storedFilename(file.filename, detected) }, note);
      reply.status(201);
      return { documentId: proof.id, sha256: proof.sha256, filename: proof.filename };
    }),
  );

  app.get('/actions/:id/proofs/:documentId/file', async (req, reply) => {
    const proof = await deps.tx(req, async (db, p) => {
      const a = await loadVisible(db, p, (req.params as any).id);
      const docId = pathId((req.params as any).documentId, 'Prova');
      const [x] = await db.select().from(actionProofs).where(and(eq(actionProofs.tenantId, p.tenantId), eq(actionProofs.actionId, a.id), eq(actionProofs.id, docId)));
      if (!x) throw notFound('Prova');
      return x;
    });
    let data: Buffer;
    try {
      data = await deps.storage.get(proof.storageKey);
    } catch {
      throw notFound('File della prova');
    }
    const safe = proof.filename.replace(/[^A-Za-z0-9._-]/g, '_') || 'prova';
    reply.header('Content-Type', proof.mimeType).header('Content-Disposition', `attachment; filename="${safe}"`).header('X-Evidence-SHA256', proof.sha256);
    return reply.send(data);
  });

  app.post('/actions/:id/declare-done', async (req) => {
    const id = pathId((req.params as any).id, 'Azione');
    return withDenialAudit(deps, req, { type: 'action', id }, () =>
      deps.tx(req, async (db, p) => {
        await loadVisible(db, p, id);
        const body = parse(z.object({ rationale: zRationale, verifierId: zUuid.optional() }).strict(), req.body);
        const a = await declareDone(ctxOf(db, p), id, { ...body, verifierId: body.verifierId?.toLowerCase() });
        return { action: await actionDetail(db, p, a) };
      }),
    );
  });

  app.post('/actions/:id/verify', async (req) => {
    const id = pathId((req.params as any).id, 'Azione');
    return withDenialAudit(deps, req, { type: 'action', id }, () =>
      deps.tx(req, async (db, p) => {
        await loadVisible(db, p, id);
        const body = parse(z.object({ outcome: z.enum(['effective', 'not_done', 'cause_not_found', 'recurrent']), rationale: zRationale, newDueDate: zDay.optional() }).strict(), req.body);
        const r = await verifyAction(ctxOf(db, p), id, body);
        return { action: await actionDetail(db, p, r.action), ...(r.newActionId ? { newActionId: r.newActionId } : {}), ...(r.reopened ? { reopened: true } : {}) };
      }),
    );
  });

  app.post('/actions/:id/postpone', async (req, reply) => {
    const id = pathId((req.params as any).id, 'Azione');
    const r = await deps.tx(req, async (db, p) => {
      await loadVisible(db, p, id);
      const body = parse(z.object({ newDueDate: zDay, rationale: zRationale }).strict(), req.body);
      return postponeAction(ctxOf(db, p), id, body);
    });
    // terzo rinvio: il riesame è stato creato e registrato (transazione chiusa), la risposta è 409
    if (r.limitReached) {
      throw conflict('POSTPONEMENT_LIMIT_REACHED', 'Hai già rinviato due volte: un terzo rinvio non c’è, decide il CAIO con un riesame', { reviewTaskId: r.reviewTaskId });
    }
    reply.status(202);
    return { approvalTaskId: r.approvalTaskId };
  });

  app.post('/actions/:id/accept-risk', async (req) =>
    deps.tx(req, async (db, p) => {
      await loadVisible(db, p, (req.params as any).id);
      const body = parse(z.object({ rationale: zRationale, until: zDay }).strict(), req.body);
      const a = await acceptRisk(ctxOf(db, p), pathId((req.params as any).id), body);
      return { action: await actionDetail(db, p, a) };
    }),
  );

  // ------------------------------------------------------------ persone selezionabili (0.7.0, modifica 13)

  app.get('/people', async (req) =>
    deps.tx(req, async (db, p) => {
      // filtro (giro 20: systemId per purpose system_owner; non cambia la classificazione di nulla)
      const peopleQuery = z.object({ purpose: z.enum(['action_owner', 'action_verifier', 'incident_manager', 'obligation_owner', 'system_owner']), actionId: zUuid.optional(), incidentId: zUuid.optional(), ownerId: zUuid.optional(), systemId: zUuid.optional() }).strict();
      const q = parse(peopleQuery, req.query);
      // solo persone attive del tenant, dati minimi (niente e-mail)
      const rows = await db.select({ id: users.id, name: users.name, role: users.role, jobTitle: users.jobTitle }).from(users).where(and(eq(users.tenantId, p.tenantId), eq(users.active, true)));
      const excluded = new Map<string, string>();
      // T-108: l'incidente indicato deve essere visibile a chi chiede, come l'azione (altrimenti 404, come inesistente)
      if (q.incidentId) {
        const [inc] = await db.select().from(incidents).where(and(eq(incidents.tenantId, p.tenantId), eq(incidents.id, q.incidentId)));
        if (!inc) throw notFound('Incidente');
        const [sys] = await db.select({ ownerId: aiSystems.ownerId }).from(aiSystems).where(and(eq(aiSystems.tenantId, p.tenantId), eq(aiSystems.id, inc.systemId)));
        if (!(await incidentAccess(db, p, inc, sys ?? { ownerId: null })).visible) throw notFound('Incidente');
      }
      if (q.purpose === 'incident_manager') {
        for (const u of rows) if (!INCIDENT_MANAGER_ROLES.has(u.role)) excluded.set(u.id, 'Gestiscono un incidente il CAIO, Compliance, Security o un responsabile di sistema');
      }
      if (q.purpose === 'obligation_owner') {
        for (const u of rows) if (!['caio', 'compliance', 'security'].includes(u.role)) excluded.set(u.id, 'Inviano le comunicazioni dovute il CAIO, Compliance o Security (solo AI Act)');
      }
      if (q.purpose === 'system_owner') {
        // giro 20 (frontend, voce 42): chi può essere responsabile dell'impiego — mai un auditor; mai chi lo verifica in
        // una verifica aperta o pianificata (punto unico, decideAssignment come all'assegnazione vera)
        if (q.systemId) {
          const [sys] = await db.select({ id: aiSystems.id }).from(aiSystems).where(and(eq(aiSystems.tenantId, p.tenantId), eq(aiSystems.id, q.systemId)));
          if (!sys) throw notFound('Impiego');
        }
        const { decideAssignment } = await import('../domain/policy.js');
        for (const u of rows) {
          if (u.role === 'auditor') {
            excluded.set(u.id, 'Un auditor non può essere responsabile di impieghi');
            continue;
          }
          if (!q.systemId) continue;
          const d = await decideAssignment(db, p.tenantId, u.id, 'operational', { systemId: q.systemId, field: 'ownerId', what: 'responsabile dell’impiego' });
          if (!d.allowed) excluded.set(u.id, d.reason);
        }
      }
      if (q.purpose === 'action_owner') {
        for (const u of rows) if (!OWNER_ROLES.has(u.role)) excluded.set(u.id, 'Questo ruolo non può essere responsabile di un’azione');
      }
      if (q.purpose === 'action_verifier') {
        // T-201: le esclusioni le decide il punto unico (parti in causa; verifica anticipata solo chi governa)
        const { partiesInCause } = await import('../domain/policy.js');
        const a = q.actionId ? await loadVisible(db, p, q.actionId) : null;
        // verifica anticipata: il ruolo non basta né serve; decide solo il punto unico (CAIO non parte in causa, altrimenti il vertice)
        if (a?.dutyKind !== 'early_verification') for (const u of rows) if (!VERIFIER_ROLES_ALL.has(u.role)) excluded.set(u.id, 'Verificano le azioni CAIO, Compliance, Security (e un auditor solo per i rilievi)');
        if (a) {
          if (originOfAction(a) !== 'audit_finding') for (const u of rows) if (u.role === 'auditor') excluded.set(u.id, 'Un auditor verifica solo le azioni nate da un rilievo di una verifica indipendente');
          for (const u of rows) {
            if (excluded.has(u.id)) continue;
            const d = await decideVerification(db, p.tenantId, u.id, a, 'nominate');
            if (!d.allowed) excluded.set(u.id, d.reason);
          }
        } else {
          for (const u of rows) if (u.role === 'auditor') excluded.set(u.id, 'Un auditor verifica solo le azioni nate da un rilievo di una verifica indipendente');
          if (q.incidentId) {
            const [inc] = (await db.execute(sql`select system_id from incidents where tenant_id = ${p.tenantId} and id = ${q.incidentId}`)).rows as { system_id: string | null }[];
            const parties = await partiesInCause(db, p.tenantId, { id: '', code: '', ownerId: q.ownerId ?? '', verifierId: null, systemId: inc?.system_id ?? null, dutyKind: 'operational', originType: 'incident', originId: q.incidentId });
            for (const [id, why] of parties) if (id) excluded.set(id, why.charAt(0).toUpperCase() + why.slice(1));
          }
        }
      }
      rows.sort((a, b) => a.name.localeCompare(b.name));
      return {
        items: rows.map((u) => ({ id: u.id, name: u.name, role: u.role, roles: [u.role], jobTitle: u.jobTitle, excluded: excluded.has(u.id), excludedReason: excluded.get(u.id) ?? null })),
      };
    }),
  );

  // ------------------------------------------------------------ notifiche in app

  app.get('/notifications', async (req) =>
    deps.tx(req, async (db, p) => {
      const q = parse(
        z.object({ unread: z.enum(['true', 'false']).optional(), limit: z.coerce.number().int().min(1).max(100).default(30), before: z.string().regex(/^\d{1,6}$/).optional() }).strict(),
        req.query,
      );
      const conds = [eq(notifications.tenantId, p.tenantId), eq(notifications.userId, p.userId)];
      if (q.unread === 'true') conds.push(isNull(notifications.readAt));
      const offset = q.before ? Number(q.before) : 0;
      const rows = await db.select().from(notifications).where(and(...conds)).orderBy(desc(notifications.createdAt), desc(notifications.id)).limit(q.limit + 1).offset(offset);
      const [{ n }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(notifications)
        .where(and(eq(notifications.tenantId, p.tenantId), eq(notifications.userId, p.userId), isNull(notifications.readAt)));
      const page = rows.slice(0, q.limit);
      return {
        items: page.map((r) => ({
          id: r.id,
          event: r.event,
          title: r.title,
          body: r.body,
          urgent: r.urgent,
          link: r.linkKind && r.linkId ? { kind: r.linkKind, id: r.linkId } : null,
          createdAt: r.createdAt.toISOString(),
          readAt: r.readAt?.toISOString() ?? null,
          // invio delle e-mail: mandato anche per e-mail
          emailed: r.deliveryStatus === 'sent',
        })),
        unreadCount: n,
        nextBefore: rows.length > q.limit ? String(offset + q.limit) : null,
      };
    }),
  );

  app.post('/notifications/read-all', async (req) =>
    deps.tx(req, async (db, p) => {
      parse(z.object({}).strict(), req.body ?? {});
      const r = await db
        .update(notifications)
        .set({ readAt: now() })
        .where(and(eq(notifications.tenantId, p.tenantId), eq(notifications.userId, p.userId), isNull(notifications.readAt)))
        .returning({ id: notifications.id });
      return { updated: r.length };
    }),
  );

  app.post('/notifications/:id/read', async (req) =>
    deps.tx(req, async (db, p) => {
      const id = pathId((req.params as any).id, 'Notifica');
      parse(z.object({}).strict(), req.body ?? {});
      const [n] = await db.select().from(notifications).where(and(eq(notifications.tenantId, p.tenantId), eq(notifications.userId, p.userId), eq(notifications.id, id)));
      if (!n) throw notFound('Notifica');
      const readAt = n.readAt ?? now();
      if (!n.readAt) await db.update(notifications).set({ readAt }).where(and(eq(notifications.tenantId, p.tenantId), eq(notifications.id, id)));
      return { id, readAt: readAt.toISOString() };
    }),
  );
}
