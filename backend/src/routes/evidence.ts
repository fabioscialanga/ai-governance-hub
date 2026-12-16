import { and, eq, max } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { Tx } from '../db/client.js';
import { controls, evidence, evidenceTypes, tasks } from '../db/schema.js';
import { can, requirePermission } from '../auth/permissions.js';
import { assertAllowed, boardFallbackFacts, decideEvidenceReview, pickEvidenceReviewer } from '../domain/policy.js';
import { markAssigneeMissing } from '../domain/assignments.js';
import type { Principal } from '../auth/types.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, notFound, validationError } from '../errors.js';
import { parse, pathId, zRationale, zUuid } from '../http/validation.js';
import { detectAllowedType, storedFilename } from '../storage/file-validation.js';
import { activeInstancesForSystem, getSystem, tryAutoAdvance } from '../workflow/engine.js';
import { addDays, addMonths, iso, today } from '../util/dates.js';
import { validityOf, userNames } from '../domain/compliance.js';
import { withDenialAudit } from './denials.js';

const uploadFields = z
  .object({
    controlId: zUuid,
    title: z.string().trim().min(1).max(200),
    validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    evidenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .strict();

const reviewBody = z.object({ outcome: z.enum(['approved', 'rejected']), rationale: zRationale }).strict();

type EvidenceRow = typeof evidence.$inferSelect;

function evidenceView(e: EvidenceRow, names: Map<string, string>) {
  return {
    id: e.id,
    systemId: e.systemId,
    controlId: e.controlId,
    title: e.title,
    kind: e.kind,
    version: e.version,
    sha256: e.sha256,
    mimeType: e.mimeType,
    sizeBytes: e.sizeBytes,
    originalFilename: e.originalFilename,
    status: e.status,
    evidenceDate: e.evidenceDate,
    validUntil: e.validUntil,
    validity: validityOf(e.validUntil),
    note: e.note,
    uploadedBy: e.uploadedBy,
    uploadedByName: names.get(e.uploadedBy) ?? null,
    signedAsOwner: e.signedAsOwner,
    uploadedAt: iso(e.uploadedAt),
    reviewedBy: e.reviewedBy,
    reviewedByName: (e.reviewedBy && names.get(e.reviewedBy)) || e.reviewerLabel || null,
    reviewedAt: iso(e.reviewedAt),
    reviewRationale: e.reviewRationale,
  };
}

async function loadEvidenceOr404(db: Tx, tenantId: string, rawId: unknown, lock = false): Promise<EvidenceRow> {
  const id = pathId(rawId, 'Evidenza');
  const q = db.select().from(evidence).where(and(eq(evidence.tenantId, tenantId), eq(evidence.id, id)));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw notFound('Evidenza');
  return row;
}

async function advanceSystemWorkflows(db: Tx, p: Principal, systemId: string) {
  for (const inst of await activeInstancesForSystem(db, p.tenantId, systemId)) {
    await tryAutoAdvance({ db, tenantId: p.tenantId, actor: p }, inst.id);
  }
}

export async function evidenceRoutes(app: FastifyInstance, deps: AppDeps) {
  app.post('/systems/:id/evidence', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      const systemId = pathId((req.params as any).id, 'Sistema');
      const system = await getSystem(db, p.tenantId, systemId);
      if (!system) throw notFound('Sistema');
      requirePermission(p, 'evidence.upload');
      if (!req.isMultipart()) {
        throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Serve una richiesta multipart/form-data con un file');
      }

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
      const input = parse(uploadFields, fields);
      const detected = detectAllowedType(file.buffer, file.filename);
      if (!detected) {
        throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Tipo di file non ammesso: sono accettati PDF, DOCX, XLSX, PNG, JPEG, TXT e CSV');
      }

      // il controllo deve appartenere al sistema e al tenant
      const [control] = await db
        .select()
        .from(controls)
        .where(and(eq(controls.tenantId, p.tenantId), eq(controls.id, input.controlId.toLowerCase()), eq(controls.systemId, system.id)))
        .for('update');
      if (!control) throw validationError('controlId non appartiene a questo sistema', { field: 'controlId' });

      const [{ v }] = await db
        .select({ v: max(evidence.version) })
        .from(evidence)
        .where(and(eq(evidence.tenantId, p.tenantId), eq(evidence.controlId, control.id)));
      const version = (v ?? 0) + 1;
      // validità predefinita dal tipo di evidenza del catalogo (null = vale finché l'impiego non cambia)
      const evidenceDate = input.evidenceDate ?? today();
      const [evType] = await db
        .select({ months: evidenceTypes.defaultValidityMonths })
        .from(evidenceTypes)
        .where(and(eq(evidenceTypes.tenantId, p.tenantId), eq(evidenceTypes.code, control.evidenceKind)));
      const defaultValidUntil = evType?.months ? addMonths(evidenceDate, evType.months) : null;
      const stored = await deps.storage.put(p.tenantId, file.buffer);
      const [ev] = await db
        .insert(evidence)
        .values({
          tenantId: p.tenantId,
          systemId: system.id,
          controlId: control.id,
          title: input.title,
          kind: control.evidenceKind,
          version,
          sha256: stored.sha256,
          storageKey: stored.storageKey,
          mimeType: detected.mime,
          sizeBytes: stored.sizeBytes,
          originalFilename: storedFilename(file.filename, detected),
          // "firma" dell'owner: vale solo se chi carica è l'owner IN QUESTO MOMENTO (T-75)
          signedAsOwner: system.ownerId === p.userId,
          status: 'submitted',
          evidenceDate,
          validUntil: input.validUntil ?? defaultValidUntil,
          note: input.note ?? null,
          uploadedBy: p.userId,
        })
        .returning();
      await recordEvent(db, p, p.tenantId, {
        action: 'evidence.submitted',
        entityType: 'evidence',
        entityId: ev.id,
        systemId: system.id,
        summary: `Prova caricata: ${ev.title} (v${ev.version}) per il controllo "${control.title}"`,
        after: { id: ev.id, controlId: control.id, kind: ev.kind, version, sha256: ev.sha256, mimeType: ev.mimeType, sizeBytes: ev.sizeBytes },
      });

      // le attività che chiedevano questa evidenza sono completate dal caricamento
      const pending = await db
        .select()
        .from(tasks)
        .where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.controlId, control.id), eq(tasks.status, 'open'), eq(tasks.kind, 'action')));
      for (const t of pending) {
        await db
          .update(tasks)
          .set({ status: 'done', outcome: 'evidence_submitted', completedBy: p.userId, completedAt: new Date() })
          .where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.id, t.id)));
        await recordEvent(db, p, p.tenantId, {
          action: 'task.completed',
          entityType: 'task',
          entityId: t.id,
          systemId: system.id,
          summary: `Attività completata con il caricamento della prova: ${t.title}`,
          before: { status: 'open' },
          after: { status: 'done', evidenceId: ev.id },
        });
      }

      // revisione affidata dal punto unico (T-203): mai a una parte in causa (chi ha caricato evidenze del controllo o il
      // documento del fornitore, il responsabile dell'impiego); Compliance, poi il CAIO, poi il vertice come riserva
      const pick = await pickEvidenceReviewer(db, p.tenantId, ev.id);
      const reviewer = pick.userId ? { id: pick.userId } : null;
      const [reviewTask] = await db.insert(tasks).values({
        tenantId: p.tenantId,
        systemId: system.id,
        kind: 'review',
        category: 'evidence_review',
        module: 'evidence',
        title: `Esaminare la prova «${ev.title}»`.slice(0, 300),
        contextLabel: `Prova · ${system.name}`,
        evidenceId: ev.id,
        assigneeId: reviewer?.id ?? null,
        requestedBy: p.userId,
        dueDate: addDays(today(), 7),
        facts: boardFallbackFacts(pick),
        deciderRoles: pick.roles ? [...pick.roles] : null,
      }).returning({ id: tasks.id, title: tasks.title });
      if (!reviewer && pick.need) await markAssigneeMissing(db, p.tenantId, reviewTask.id, '', pick.need, reviewTask.title, `Nessuna persona ammessa: ${pick.why ?? 'nessuno disponibile'}`);

      await advanceSystemWorkflows(db, p, system.id);
      reply.status(201);
      return evidenceView(ev, await userNames(db, p.tenantId));
    }),
  );

  app.get('/evidence/:id', async (req) =>
    deps.tx(req, async (db, p) => evidenceView(await loadEvidenceOr404(db, p.tenantId, (req.params as any).id), await userNames(db, p.tenantId))),
  );

  app.get('/evidence/:id/file', async (req, reply) => {
    const ev = await deps.tx(req, async (db, p) => loadEvidenceOr404(db, p.tenantId, (req.params as any).id));
    let data: Buffer;
    try {
      data = await deps.storage.get(ev.storageKey);
    } catch {
      throw notFound('File dell’evidenza');
    }
    // estensione sempre coerente con il tipo rilevato al caricamento
    const EXT: Record<string, string> = {
      'application/pdf': 'pdf',
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'text/plain': 'txt',
      'text/csv': 'csv',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    };
    const base = (ev.originalFilename ?? 'evidenza').replace(/\.[^.]{1,10}$/, '').replace(/[^A-Za-z0-9._-]/g, '_') || 'evidenza';
    const safe = `${base}.${EXT[ev.mimeType] ?? 'bin'}`;
    reply
      .header('Content-Type', ev.mimeType)
      .header('Content-Disposition', `attachment; filename="${safe}"`)
      .header('X-Evidence-SHA256', ev.sha256);
    return reply.send(data);
  });

  app.post('/evidence/:id/review', async (req) => {
    const evId = pathId((req.params as any).id, 'Evidenza');
    return withDenialAudit(deps, req, { type: 'evidence', id: evId }, () =>
      deps.tx(req, async (db, p) => {
        const ev = await loadEvidenceOr404(db, p.tenantId, evId, true);
        const body = parse(reviewBody, req.body);
        // punto unico (T-203): ruolo o revisione ricevuta; chi ha caricato non revisiona; la parte in causa non approva
        const hasPermission = can(p, 'evidence.review');
        const [assigned] = hasPermission
          ? [true]
          : await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.evidenceId, ev.id), eq(tasks.status, 'open'), eq(tasks.assigneeId, p.userId))).limit(1);
        if (!assigned) requirePermission(p, 'evidence.review');
        if (ev.status !== 'submitted') throw conflict('EVIDENCE_ALREADY_REVIEWED', 'Questa versione dell’evidenza è già stata revisionata');
        assertAllowed(await decideEvidenceReview(db, p.tenantId, p, ev.id, body.outcome, { hasPermission, systemId: ev.systemId }));
        const [updated] = await db
          .update(evidence)
          .set({ status: body.outcome, reviewedBy: p.userId, reviewedAt: new Date(), reviewRationale: body.rationale })
          .where(and(eq(evidence.tenantId, p.tenantId), eq(evidence.id, ev.id)))
          .returning();
        await recordEvent(db, p, p.tenantId, {
          action: body.outcome === 'approved' ? 'evidence.approved' : 'evidence.rejected',
          entityType: 'evidence',
          entityId: ev.id,
          systemId: ev.systemId,
          summary: `${ev.title} ${body.outcome === 'approved' ? 'approvata' : 'respinta'}`,
          rationale: body.rationale,
          before: { status: 'submitted' },
          after: { status: body.outcome, kind: ev.kind, version: ev.version, sha256: ev.sha256 },
        });
        await db
          .update(tasks)
          .set({ status: 'done', outcome: body.outcome, outcomeRationale: body.rationale, completedBy: p.userId, completedAt: new Date() })
          .where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.evidenceId, ev.id), eq(tasks.status, 'open')));
        await advanceSystemWorkflows(db, p, ev.systemId);
        return evidenceView(updated, await userNames(db, p.tenantId));
      }),
    );
  });
}
