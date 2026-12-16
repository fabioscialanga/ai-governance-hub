/**
 * Rotte del presidio Fornitori (contratto 0.9.0, sezione AF; specifica `docs/analisi/09-mvp2/03-fornitori.md` §4).
 * Tutte richiedono il presidio `vendors` attivo (`409 MODULE_INACTIVE`), anche le letture. Corpi con schema STRETTO:
 * i campi calcolati dal server (`criteriaFrozenAt`, `breach`, `usable`, `sentLate`, …) inviati dal client → 400.
 * Identificativi di un altro tenant nel percorso → 404 identico; nel corpo → 400 (SEC-02, SEC-05).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import type { AppDeps } from '../app.js';
import type { Tx } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { vendorAssessments, vendorContracts, vendorDisputes, vendorDocuments, vendors, vendorSlaMeasurements } from '../db/schema-vendors.js';
import { AppError, forbidden, notFound, validationError } from '../errors.js';
import { parse, pathId, zRationale, zUuid } from '../http/validation.js';
import { detectAllowedType, storedFilename } from '../storage/file-validation.js';
import { userNames } from '../domain/compliance.js';
import { registerTaskVisibility } from '../workflow/task-visibility.js';
import { csvCell } from '../mvp3/common/csv.js';
import { assertVendorsActive, canViewVendor, hasRole, loadVisibleVendor, requireRole, VENDOR_PERMS, vendorFromBody } from '../vendors/access.js';
import {
  assertCanUpload,
  createAssessment,
  createVendor,
  freezeCriteria,
  linkSystem,
  loadAssessment,
  patchAssessment,
  patchVendor,
  postResults,
  putAnswers,
  putCriteria,
  registerOpinion,
  storeDocument,
  vendorSuggestions,
  type Ctx,
} from '../vendors/core.js';
import { createContract, createSla, importMeasurements, loadContract, loadSla, patchContract, patchSla, putClauses, putDpa, recordMeasurement, useDpaAsEvidence } from '../vendors/contracts.js';
import { createDispute, decidePenalty, disputeLetter, extendPlan, loadDispute, loadEvent, loadPlan, openPlan, patchPlan, planMaxDueDate, promoteEvent, putDispute, replyDispute, reportVendorEvent, sendDispute } from '../vendors/disputes.js';
import { maybeStartRenewal, putExitPlan, putRenewal, renewalDossier } from '../vendors/renewal.js';
import { assessmentDetail, contractDetail, disputeDetail, vendorDetail, vendorIndicators, vendorListItem } from '../vendors/view.js';
import { servedSystemIds } from '../vendors/subject.js';
import { canSeeVendorDocument, vendorDocumentsList, vendorHistory } from '../vendors/history.js';
import {
  ANSWERS,
  CLAUSE_FAMILIES,
  CLAUSE_PRESENT,
  CRITICALITY,
  DISPUTE_REQUESTS,
  DOC_KINDS,
  DOC_PROVENANCE,
  DOC_PURPOSES,
  DIMENSION_VALUES,
  LINK_ROLES,
  PHASES,
  RELIABILITY,
  SLA_FAMILIES,
  SLA_SOURCES,
  SLA_WINDOWS,
  VENDOR_KINDS,
  VENDOR_STATUSES,
  VERIFIABILITY,
} from '../vendors/rules.js';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'data attesa AAAA-MM-GG');
const instant = z.string().trim().min(10).max(40);
const text = (max = 5000, min = 1) => z.string().trim().min(min).max(max);
const country = z.string().trim().regex(/^[A-Za-z]{2}$/, 'codice paese ISO a due lettere');

const vendorBody = z
  .object({
    name: text(200),
    legalName: text(300).optional(),
    vatCode: text(40).optional(),
    country: country.optional(),
    kind: z.enum(VENDOR_KINDS),
    criticality: z.enum(CRITICALITY).optional(),
    criticalityRationale: text(2000, 10).optional(),
    relationshipOwnerId: zUuid,
    note: text(2000).optional(),
  })
  .strict();
const vendorPatch = z
  .object({
    name: text(200).optional(),
    legalName: text(300).nullable().optional(),
    vatCode: text(40).nullable().optional(),
    country: country.nullable().optional(),
    kind: z.enum(VENDOR_KINDS).optional(),
    criticality: z.enum(CRITICALITY).optional(),
    criticalityRationale: text(2000, 10).optional(),
    relationshipOwnerId: zUuid.optional(),
    note: text(2000).nullable().optional(),
  })
  .strict();
const listQuery = z.object({ q: z.string().trim().max(100).optional(), status: z.enum(VENDOR_STATUSES).optional(), criticality: z.enum(CRITICALITY).optional() }).strict();
const docListQuery = z.object({ purpose: z.enum(DOC_PURPOSES).optional(), kind: z.enum(DOC_KINDS).optional() }).strict();
const historyQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), before: z.coerce.number().int().positive().optional() }).strict();
const linkBody =z.object({ systemId: zUuid, role: z.enum(LINK_ROLES), solutionName: text(200), solutionVersion: text(100), rationale: zRationale }).strict();
const docFields = z.object({ title: text(200), kind: z.enum(DOC_KINDS).default('document'), provenance: z.enum(DOC_PROVENANCE).default('vendor'), purpose: z.enum(DOC_PURPOSES).optional() }).strict();

const assessmentBody = z.object({ vendorId: zUuid, systemId: zUuid, phase: z.enum(PHASES), assessorId: zUuid.optional() }).strict();
const answersBody = z
  .array(
    z
      .object({
        questionKey: text(60),
        answer: z.enum(ANSWERS),
        evidenceDocumentId: zUuid.nullable().optional(),
        reliability: z.enum(RELIABILITY).optional(),
        reliabilityRationale: text(2000).optional(),
        note: text(2000).nullable().optional(),
      })
      .strict(),
  )
  .min(1)
  .max(30);
const assessmentPatch = z
  .object({
    verifiabilityLevel: z.enum(VERIFIABILITY).optional(),
    dimensions: z.record(z.string(), z.object({ value: z.enum(DIMENSION_VALUES), rationale: text(2000) }).strict()).optional(),
  })
  .strict();
const threshold = z.object({ value: z.number().finite().min(-1e9).max(1e9), unit: text(20), direction: z.enum(['min', 'max']) }).strict();
const criteriaBody = z
  .object({
    criteria: z.array(z.object({ metric: text(200), numerator: text(300), denominator: text(300), segment: text(200), threshold: z.object({ value: z.number().finite(), direction: z.enum(['min', 'max']), unit: text(20).optional() }).strict() }).strict()).min(1).max(20),
  })
  .strict();
const resultsBody = z.object({ versionTested: text(100), documentId: zUuid, results: z.array(z.object({ criterion: text(10), value: z.number().finite() }).strict()).min(1).max(20) }).strict();
const opinionBody = z.object({ outcome: z.enum(['favourable', 'favourable_with_notes', 'unfavourable']), text: text(5000, 10), systemId: zUuid.optional() }).strict();

const contractBody = z
  .object({ vendorId: zUuid, title: text(200), reference: text(100).optional(), startDate: day, endDate: day, noticeDeadline: day.nullable().optional(), autoRenew: z.boolean(), documentId: zUuid.nullable().optional() })
  .strict();
const contractPatch = z
  .object({ title: text(200).optional(), reference: text(100).nullable().optional(), startDate: day.optional(), endDate: day.optional(), noticeDeadline: day.nullable().optional(), autoRenew: z.boolean().optional(), documentId: zUuid.nullable().optional(), status: z.enum(['active', 'terminated']).optional() })
  .strict();
const clausesBody = z
  .array(
    z
      .object({
        family: z.enum(CLAUSE_FAMILIES),
        present: z.enum(CLAUSE_PRESENT),
        numericTerms: z.record(z.string().max(60), z.union([z.number().finite(), z.string().max(200)])).nullable().optional(),
        articleRef: text(100).nullable().optional(),
        enforceable: z.boolean().optional(),
        enforceableRationale: text(2000).nullable().optional(),
        lastExercisedAt: day.nullable().optional(),
        note: text(2000).nullable().optional(),
      })
      .strict(),
  )
  .min(1)
  .max(7);
const yesNoPartial = z.enum(['yes', 'no', 'partial']);
const dpaBody = z
  .object({
    signedAt: day,
    documentId: zUuid,
    art28Items: z.record(z.string().regex(/^[a-h]$/), yesNoPartial),
    noTrainingOnOurData: z.enum(['yes', 'no', 'unknown']),
    breachNoticeHours: z.number().int().min(0).max(8760).nullable().optional(),
    subprocessorNoticeDays: z.number().int().min(0).max(365).nullable().optional(),
    objectionRight: z.boolean().nullable().optional(),
    transfers: z.array(z.object({ country, mechanism: z.enum(['adequacy', 'scc', 'bcr', 'derogation']), impactAssessmentDone: z.boolean() }).strict()).max(30).optional(),
    subprocessors: z.array(z.object({ name: text(200), service: text(200), country, notifiedAt: day.nullable().optional() }).strict()).max(50).optional(),
  })
  .strict();
const useAsEvidenceBody = z.object({ systemIds: z.array(zUuid).min(1).max(50) }).strict();
const exclusion = z.object({ label: text(200), maxDurationMinutes: z.number().int().min(0).max(100000).optional(), noticeHours: z.number().int().min(0).max(10000).optional() }).strict();
const slaBody = z
  .object({
    systemId: zUuid.nullable().optional(),
    family: z.enum(SLA_FAMILIES),
    metric: text(200),
    definition: text(2000).nullable().optional(),
    threshold: threshold.nullable().optional(),
    method: text(2000).nullable().optional(),
    sourceType: z.enum(SLA_SOURCES),
    window: z.enum(SLA_WINDOWS).nullable().optional(),
    exclusions: z.array(exclusion).max(20).nullable().optional(),
    consequence: text(2000).nullable().optional(),
    contestDeadlineDays: z.number().int().min(1).max(365).nullable().optional(),
    decadenceDays: z.number().int().min(1).max(3650).nullable().optional(),
  })
  .strict();
const slaPatch = slaBody.partial().extend({ active: z.boolean().optional() }).strict();
const measurementBody = z
  .object({
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'periodo atteso AAAA-MM'),
    // T-149: limiti delle colonne numeric(14,4)
    vendorValue: z.number().finite().min(-1e9).max(1e9).nullable().optional(),
    ownValue: z.number().finite().min(-1e9).max(1e9).nullable().optional(),
    measuredAt: instant,
    sourceNote: text(1000),
    exclusionsApplied: z.array(exclusion).max(20).nullable().optional(),
  })
  .strict();
const eventBody = z
  .object({
    vendorId: zUuid,
    systemId: zUuid.nullable().optional(),
    occurredAt: instant,
    durationMinutes: z.number().int().min(0).max(1_000_000).nullable().optional(),
    what: text(5000, 3),
    affected: text(1000).nullable().optional(),
    becameAwareAt: instant.nullable().optional(),
    personalDataInvolved: z.enum(['yes', 'no', 'unknown']).nullable().optional(),
    changeWithoutNotice: z.boolean(),
    slaId: zUuid.nullable().optional(),
    // 0.9.2: allegati, documenti del fornitore già caricati con POST /vendors/:id/documents
    documentIds: z.array(zUuid).max(10).optional(),
  })
  .strict();
const disputeCreate = z.object({ vendorId: zUuid, contractId: zUuid, slaMeasurementId: zUuid.optional(), vendorEventId: zUuid.optional() }).strict();
const disputePut = z
  .object({ fact: text(5000, 10), evidenceDocumentIds: z.array(zUuid).min(1).max(20), clauseRef: text(500), effect: text(5000, 5), requests: z.array(z.enum(DISPUTE_REQUESTS)).min(1).max(5), requestDueDate: day, penaltyAmount: z.number().finite().min(0).max(1e11).nullable().optional() })
  .strict();
const sendBody = z.object({ sentAt: instant, sentChannel: text(200, 2) }).strict();
const replyBody = z.object({ receivedAt: instant, summary: text(5000, 5), documentId: zUuid.nullable().optional() }).strict();
const penaltyBody = z.object({ decision: z.enum(['applied', 'waived', 'not_provided']), rationale: zRationale }).strict();
const planBody = z
  .object({
    finalDueDate: day,
    maxExtensions: z.number().int().min(0).max(5).default(2),
    escalationOnExhaust: z.enum(['caio', 'board']),
    vendorContact: text(300),
    internalReferentId: zUuid,
    actions: z.array(z.object({ title: text(200, 5), closureCriterion: text(2000, 10), expectedEvidence: text(500, 5), dueDate: day }).strict()).min(1).max(20),
  })
  .strict();
const planPatch = z
  .object({ vendorContact: text(300).optional(), internalReferentId: zUuid.optional(), finalDueDate: z.unknown().optional(), maxExtensions: z.unknown().optional(), escalationOnExhaust: z.unknown().optional() })
  .strict();
const extensionBody = z.object({ actionId: zUuid.nullable().optional(), newDueDate: day, rationale: zRationale }).strict();
const renewalBody = z
  .object({ proposalDocumentId: zUuid.nullable().optional(), nonWaivable: z.record(z.string().max(60), z.enum(['present', 'absent'])), noAlternativesRationale: text(2000, 10).nullable().optional() })
  .strict();
const factor = z.number().int().min(1).max(4);
const exitBody = z
  .object({
    factors: z.object({ exitCost: factor, alternatives: factor, portability: factor, integrationSpecificity: factor }).strict(),
    rationales: z.object({ exitCost: text(2000, 3), alternatives: text(2000, 3), portability: text(2000, 3), integrationSpecificity: text(2000, 3) }).strict(),
    lastExportTestAt: day.nullable().optional(),
    alternativesList: z.array(z.object({ name: text(200), coverage: text(500), cost: text(200), transitionTime: text(200) }).strict()).max(20),
    exitCostEstimate: z.number().finite().min(0).max(1e11).nullable().optional(),
  })
  .strict();

const ctxOf = (db: Tx, p: Principal): Ctx => ({ db, tenantId: p.tenantId, actor: p });
/** 0.9.2: il piano restituito dalle azioni porta il tetto delle proroghe (T-144). */
const withMax = <T extends { finalDueDate: string; openedAt: Date }>(plan: T) => ({ ...plan, maxDueDate: planMaxDueDate(plan) });

// T-107: le attività dei fornitori si leggono solo se il fornitore è visibile a chi chiede
async function vendorIdOfSubject(db: Tx | any, tenantId: string, type: string | null, id: string | null): Promise<string | null> {
  if (!type || !id) return null;
  if (type === 'vendor') return id;
  const table = type === 'vendor_assessment' ? vendorAssessments : type === 'vendor_dispute' ? vendorDisputes : type === 'contract' ? vendorContracts : null;
  if (!table) return null;
  const [r] = await db.select({ vendorId: table.vendorId }).from(table).where(and(eq(table.tenantId, tenantId), eq(table.id, id)));
  return r?.vendorId ?? null;
}
for (const subjectType of ['vendor', 'vendor_assessment', 'vendor_dispute', 'contract']) {
  registerTaskVisibility({ subjectType }, async (db, p, task) => {
    const vid = await vendorIdOfSubject(db, p.tenantId, task.subjectType, task.subjectId);
    if (!vid) return false;
    // T-151: un'attività di verifica segue la stessa regola della verifica (il responsabile vede solo i propri impieghi)
    if (subjectType === 'vendor_assessment') return loadAssessment(db, p, task.subjectId!).then(() => true, () => false);
    const [v] = await db.select().from(vendors).where(and(eq(vendors.tenantId, p.tenantId), eq(vendors.id, vid)));
    return !!v && (await canViewVendor(db, p, v));
  });
}

/** Lettura di un solo file da multipart con gli stessi controlli delle evidenze (SEC-22, SEC-24). */
async function readUpload(req: FastifyRequest): Promise<{ fields: Record<string, string>; file: { buffer: Buffer; filename: string } }> {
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
  return { fields, file };
}

export async function vendorRoutes(app: FastifyInstance, deps: AppDeps) {
  const tx = <T>(req: FastifyRequest, fn: (db: Tx, p: Principal) => Promise<T>) =>
    deps.tx(req, async (db, p) => {
      await assertVendorsActive(db, p.tenantId);
      return fn(db, p);
    });

  async function upload(req: FastifyRequest, db: Tx, p: Principal, vendorId: string, purpose: string, ownerId: string | null) {
    const { fields, file } = await readUpload(req);
    const meta = parse(docFields, fields);
    const detected = detectAllowedType(file.buffer, file.filename);
    if (!detected) throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Tipo di file non ammesso: sono accettati PDF, DOCX, XLSX, PNG, JPEG, TXT e CSV');
    const [v] = await db.select().from(vendors).where(and(eq(vendors.tenantId, p.tenantId), eq(vendors.id, vendorId)));
    await assertCanUpload(db, p, v);
    const stored = await deps.storage.put(p.tenantId, file.buffer);
    const d = await storeDocument(ctxOf(db, p), v, { ...stored, mimeType: detected.mime, filename: storedFilename(file.filename, detected) }, { purpose: meta.purpose ?? purpose, kind: meta.kind, provenance: meta.provenance, title: meta.title, ownerId });
    return { documentId: d.id, sha256: d.sha256, kind: d.kind, provenance: d.provenance, title: d.title };
  }

  // ---------------------------------------------------------------- fornitori
  app.get('/vendors', async (req) =>
    tx(req, async (db, p) => {
      if (!hasRole(p, [...VENDOR_PERMS.viewAll, 'system_owner'])) throw forbidden('Il presidio Fornitori non è visibile per il tuo ruolo');
      const q = parse(listQuery, req.query);
      const names = await userNames(db, p.tenantId);
      const rows = (await db.select().from(vendors).where(eq(vendors.tenantId, p.tenantId))).filter(
        (v) => (!q.q || v.name.toLowerCase().includes(q.q.toLowerCase())) && (!q.status || v.status === q.status) && (!q.criticality || v.criticality === q.criticality),
      );
      const out = [];
      for (const v of rows.sort((a, b) => a.name.localeCompare(b.name))) if (await canViewVendor(db, p, v)) out.push(await vendorListItem(db, p, v, names));
      // prima chi richiede un'azione, per scadenza
      out.sort((a, b) => Number(b.hasOpenWork) - Number(a.hasOpenWork) || (a.nextStep.dueDate ?? '9').localeCompare(b.nextStep.dueDate ?? '9'));
      return out;
    }),
  );

  app.get('/vendors/suggestions', async (req) =>
    tx(req, async (db, p) => {
      requireRole(p, VENDOR_PERMS.manage, 'I fornitori suggeriti li vedono Procurement e il CAIO');
      return vendorSuggestions(db, p.tenantId);
    }),
  );

  app.get('/vendors/indicators', async (req) =>
    tx(req, async (db, p) => {
      if (!hasRole(p, VENDOR_PERMS.viewAll)) throw forbidden('Gli indicatori dei fornitori non sono visibili per il tuo ruolo');
      return vendorIndicators(db, p.tenantId);
    }),
  );

  app.post('/vendors', async (req, reply) =>
    tx(req, async (db, p) => {
      requireRole(p, VENDOR_PERMS.manage, 'Registrano i fornitori Procurement o il CAIO');
      const body = parse(vendorBody, req.body);
      const v = await createVendor(ctxOf(db, p), body);
      reply.status(201);
      return vendorDetail(db, p, v);
    }),
  );

  app.get('/vendors/:id', async (req) =>
    tx(req, async (db, p) => vendorDetail(db, p, await loadVisibleVendor(db, p, pathId((req.params as any).id, 'Fornitore')))),
  );

  app.patch('/vendors/:id', async (req) =>
    tx(req, async (db, p) => {
      const v = await loadVisibleVendor(db, p, pathId((req.params as any).id, 'Fornitore'), true);
      requireRole(p, VENDOR_PERMS.manage, 'Modificano i fornitori Procurement o il CAIO');
      const body = parse(vendorPatch, req.body);
      const u = await patchVendor(ctxOf(db, p), v, body as never);
      return vendorDetail(db, p, u);
    }),
  );

  app.post('/vendors/:id/systems', async (req, reply) =>
    tx(req, async (db, p) => {
      const v = await loadVisibleVendor(db, p, pathId((req.params as any).id, 'Fornitore'), true);
      requireRole(p, VENDOR_PERMS.manage, 'Collegano i fornitori agli impieghi Procurement o il CAIO');
      const body = parse(linkBody, req.body);
      const r = await linkSystem(ctxOf(db, p), v, body);
      reply.status(201);
      return { link: r.link, assessmentRequested: r.assessmentRequested, taskId: r.taskId };
    }),
  );

  app.post('/vendors/:id/documents', async (req, reply) =>
    tx(req, async (db, p) => {
      const v = await loadVisibleVendor(db, p, pathId((req.params as any).id, 'Fornitore'));
      const r = await upload(req, db, p, v.id, 'other', null);
      reply.status(201);
      return r;
    }),
  );

  // 0.9.2: documenti già caricati del fornitore, per sceglierli come prove (stessa visibilità del download)
  app.get('/vendors/:id/documents', async (req) =>
    tx(req, async (db, p) => {
      const v = await loadVisibleVendor(db, p, pathId((req.params as any).id, 'Fornitore'));
      if (p.role === 'board') throw forbidden('Il board vede la sintesi, non i documenti dei fornitori');
      return vendorDocumentsList(db, p, v, parse(docListQuery, req.query));
    }),
  );

  // 0.9.2: storia del fornitore dal registro append-only (il responsabile di un impiego vede solo i propri impieghi)
  app.get('/vendors/:id/history', async (req) =>
    tx(req, async (db, p) => {
      const v = await loadVisibleVendor(db, p, pathId((req.params as any).id, 'Fornitore'));
      return vendorHistory(db, p, v, parse(historyQuery, req.query));
    }),
  );

  app.get('/vendor-documents/:id/file', async (req, reply) => {
    const doc = await tx(req, async (db, p) => {
      const [d] = await db.select().from(vendorDocuments).where(and(eq(vendorDocuments.tenantId, p.tenantId), eq(vendorDocuments.id, pathId((req.params as any).id, 'Documento'))));
      if (!d) throw notFound('Documento');
      await loadVisibleVendor(db, p, d.vendorId).catch(() => {
        throw notFound('Documento');
      });
      if (p.role === 'board') throw forbidden('Il board vede la sintesi, non i documenti dei fornitori');
      // T-159: stessa regola dell'elenco e della storia (il responsabile non scarica gli allegati di impieghi altrui)
      if (!(await canSeeVendorDocument(db, p, d))) throw notFound('Documento');
      return d;
    });
    let data: Buffer;
    try {
      data = await deps.storage.get(doc.storageKey);
    } catch {
      throw notFound('File del documento');
    }
    const base = (doc.filename ?? 'documento').replace(/\.[^.]{1,10}$/, '').replace(/[^A-Za-z0-9._-]/g, '_') || 'documento';
    const ext = (doc.filename.match(/\.([A-Za-z0-9]{1,5})$/)?.[1] ?? 'bin').toLowerCase();
    reply.header('Content-Type', doc.mimeType).header('Content-Disposition', `attachment; filename="${base}.${ext}"`).header('X-Document-SHA256', doc.sha256);
    return reply.send(data);
  });

  app.put('/vendors/:id/exit-plan', async (req) =>
    tx(req, async (db, p) => {
      const v = await loadVisibleVendor(db, p, pathId((req.params as any).id, 'Fornitore'), true);
      requireRole(p, VENDOR_PERMS.manage, 'Compilano il piano d’uscita Procurement o il CAIO');
      return putExitPlan(ctxOf(db, p), v, parse(exitBody, req.body));
    }),
  );

  // ---------------------------------------------------------------- verifica per impiego
  app.post('/vendor-assessments', async (req, reply) =>
    tx(req, async (db, p) => {
      requireRole(p, VENDOR_PERMS.manage, 'Avviano la verifica Procurement o il CAIO');
      const body = parse(assessmentBody, req.body);
      const v = await vendorFromBody(db, p, body.vendorId);
      const r = await createAssessment(ctxOf(db, p), v, body);
      reply.status(201);
      const { a } = await loadAssessment(db, p, r.assessment.id);
      return { assessment: await assessmentDetail(db, p, a, v), workflowId: r.workflowId };
    }),
  );

  const assessmentOf = async (db: Tx, p: Principal, req: FastifyRequest, lock = false) => loadAssessment(db, p, pathId((req.params as any).id, 'Verifica'), lock);

  app.get('/vendor-assessments/:id', async (req) =>
    tx(req, async (db, p) => {
      const { a, v } = await assessmentOf(db, p, req);
      return assessmentDetail(db, p, a, v);
    }),
  );

  app.patch('/vendor-assessments/:id', async (req) =>
    tx(req, async (db, p) => {
      const { a, v } = await assessmentOf(db, p, req, true);
      await patchAssessment(ctxOf(db, p), a, parse(assessmentPatch, req.body));
      const { a: a2 } = await assessmentOf(db, p, req);
      return assessmentDetail(db, p, a2, v);
    }),
  );

  app.put('/vendor-assessments/:id/answers', async (req) =>
    tx(req, async (db, p) => {
      const { a, v } = await assessmentOf(db, p, req, true);
      await putAnswers(ctxOf(db, p), a, parse(answersBody, req.body));
      const { a: a2 } = await assessmentOf(db, p, req);
      return assessmentDetail(db, p, a2, v);
    }),
  );

  app.post('/vendor-assessments/:id/documents', async (req, reply) =>
    tx(req, async (db, p) => {
      const { a } = await assessmentOf(db, p, req);
      const r = await upload(req, db, p, a.vendorId, 'assessment', a.id);
      reply.status(201);
      return r;
    }),
  );

  app.put('/vendor-assessments/:id/own-test/criteria', async (req) =>
    tx(req, async (db, p) => {
      const { a } = await assessmentOf(db, p, req, true);
      const body = parse(criteriaBody, req.body);
      return { ownTest: await putCriteria(ctxOf(db, p), a, body.criteria as never) };
    }),
  );

  app.post('/vendor-assessments/:id/own-test/criteria/freeze', async (req) =>
    tx(req, async (db, p) => {
      const { a } = await assessmentOf(db, p, req, true);
      parse(z.object({}).strict(), req.body ?? {});
      return { ownTest: await freezeCriteria(ctxOf(db, p), a) };
    }),
  );

  app.post('/vendor-assessments/:id/own-test/results', async (req) =>
    tx(req, async (db, p) => {
      const { a } = await assessmentOf(db, p, req, true);
      return postResults(ctxOf(db, p), a, parse(resultsBody, req.body));
    }),
  );

  app.post('/vendor-assessments/:id/opinions', async (req, reply) =>
    tx(req, async (db, p) => {
      const { a } = await assessmentOf(db, p, req);
      const body = parse(opinionBody, req.body);
      const r = await registerOpinion(ctxOf(db, p), { type: 'vendor_assessment', id: a.id, workflowInstanceId: a.workflowInstanceId, servedSystemIds: [a.systemId] }, body);
      reply.status(201);
      return { opinionId: r.opinion.id, isDpo: r.opinion.isDpo, stepCompleted: r.stepCompleted };
    }),
  );

  // ---------------------------------------------------------------- contratti, clausole, DPA
  app.post('/contracts', async (req, reply) =>
    tx(req, async (db, p) => {
      requireRole(p, VENDOR_PERMS.manage, 'Registrano i contratti Procurement o il CAIO');
      const body = parse(contractBody, req.body);
      const v = await vendorFromBody(db, p, body.vendorId);
      const c = await createContract(ctxOf(db, p), v, body);
      await maybeStartRenewal(ctxOf(db, p), c);
      const { c: c2 } = await loadContract(db, p, c.id);
      reply.status(201);
      return contractDetail(db, p, c2, v);
    }),
  );

  const contractOf = async (db: Tx, p: Principal, req: FastifyRequest, lock = false) => loadContract(db, p, pathId((req.params as any).id, 'Contratto'), lock);

  app.get('/contracts/:id', async (req) =>
    tx(req, async (db, p) => {
      const { c, v } = await contractOf(db, p, req);
      return contractDetail(db, p, c, v);
    }),
  );

  app.patch('/contracts/:id', async (req) =>
    tx(req, async (db, p) => {
      const { c, v } = await contractOf(db, p, req, true);
      requireRole(p, VENDOR_PERMS.manage, 'Modificano i contratti Procurement o il CAIO');
      const u = await patchContract(ctxOf(db, p), c, v, parse(contractPatch, req.body));
      return contractDetail(db, p, u, v);
    }),
  );

  app.put('/contracts/:id/clauses', async (req) =>
    tx(req, async (db, p) => {
      const { c, v } = await contractOf(db, p, req, true);
      requireRole(p, VENDOR_PERMS.manage, 'Registrano le clausole Procurement o il CAIO');
      await putClauses(ctxOf(db, p), c, parse(clausesBody, req.body));
      return { clauses: (await contractDetail(db, p, c, v)).clauses };
    }),
  );

  app.put('/contracts/:id/dpa', async (req) =>
    tx(req, async (db, p) => {
      const { c, v } = await contractOf(db, p, req, true);
      requireRole(p, VENDOR_PERMS.manage, 'Registrano l’accordo sui dati Procurement o il CAIO');
      const r = await putDpa(ctxOf(db, p), c, v, parse(dpaBody, req.body) as never);
      return { dpa: (await contractDetail(db, p, c, v)).dpa, warnings: r.warnings };
    }),
  );

  app.post('/contracts/:id/dpa/use-as-evidence', async (req, reply) =>
    tx(req, async (db, p) => {
      const { c, v } = await contractOf(db, p, req);
      const r = await useDpaAsEvidence(ctxOf(db, p), c, v, parse(useAsEvidenceBody, req.body).systemIds);
      reply.status(201);
      return r;
    }),
  );

  app.post('/contracts/:id/slas', async (req, reply) =>
    tx(req, async (db, p) => {
      const { c, v } = await contractOf(db, p, req);
      requireRole(p, VENDOR_PERMS.manage, 'Registrano i livelli di servizio Procurement o il CAIO');
      const r = await createSla(ctxOf(db, p), c, v, parse(slaBody, req.body));
      reply.status(201);
      return r;
    }),
  );

  app.get('/contracts/:id/renewal', async (req) =>
    tx(req, async (db, p) => {
      const { c, v } = await contractOf(db, p, req);
      return renewalDossier(db, p, c, v);
    }),
  );

  app.put('/contracts/:id/renewal', async (req) =>
    tx(req, async (db, p) => {
      const { c, v } = await contractOf(db, p, req, true);
      requireRole(p, VENDOR_PERMS.manage, 'Prepara il fascicolo del rinnovo Procurement o il CAIO');
      const u = await putRenewal(ctxOf(db, p), c, v, parse(renewalBody, req.body));
      return renewalDossier(db, p, u, v);
    }),
  );

  app.post('/contracts/:id/renewal/opinions', async (req, reply) =>
    tx(req, async (db, p) => {
      const { c } = await contractOf(db, p, req);
      const body = parse(opinionBody, req.body);
      const r = await registerOpinion(ctxOf(db, p), { type: 'contract', id: c.id, workflowInstanceId: c.renewalWorkflowId, servedSystemIds: await servedSystemIds(db, p.tenantId, c.vendorId) }, body);
      reply.status(201);
      return { opinionId: r.opinion.id, isDpo: r.opinion.isDpo, stepCompleted: r.stepCompleted };
    }),
  );

  // ---------------------------------------------------------------- livelli di servizio e misure
  app.patch('/slas/:id', async (req) =>
    tx(req, async (db, p) => {
      const { s, v } = await loadSla(db, p, pathId((req.params as any).id, 'Livello di servizio'));
      requireRole(p, VENDOR_PERMS.manage, 'Modificano i livelli di servizio Procurement o il CAIO');
      return patchSla(ctxOf(db, p), s, v, parse(slaPatch, req.body));
    }),
  );

  app.post('/slas/:id/measurements', async (req, reply) =>
    tx(req, async (db, p) => {
      if (!hasRole(p, VENDOR_PERMS.measure)) throw forbidden('Registrano misure CAIO, Security, Procurement o il responsabile dell’impiego');
      const { s, c, v } = await loadSla(db, p, pathId((req.params as any).id, 'Livello di servizio'));
      const r = await recordMeasurement(ctxOf(db, p), s, c, v, parse(measurementBody, req.body));
      reply.status(201);
      return { measurement: { ...r.measurement, vendorValue: r.measurement.vendorValue === null ? null : Number(r.measurement.vendorValue), ownValue: r.measurement.ownValue === null ? null : Number(r.measurement.ownValue), deviation: r.deviation }, breach: r.breach, deviation: r.deviation, contestDueDate: r.contestDueDate, disputeDraftId: r.disputeDraftId };
    }),
  );

  app.post('/slas/measurements/import', async (req) =>
    tx(req, async (db, p) => {
      if (!hasRole(p, VENDOR_PERMS.measure)) throw forbidden('Importano misure CAIO, Security, Procurement o il responsabile dell’impiego');
      const { file } = await readUpload(req);
      if (file.buffer.length > 512 * 1024) throw new AppError(413, 'FILE_TOO_LARGE', 'File CSV troppo grande');
      return importMeasurements(ctxOf(db, p), file.buffer.toString('utf8'));
    }),
  );

  // esportazione delle misure: celle che un foglio di calcolo eseguirebbe come formule sono neutralizzate (SEC-59)
  app.get('/slas/:id/measurements.csv', async (req, reply) => {
    const out = await tx(req, async (db, p) => {
      const { s } = await loadSla(db, p, pathId((req.params as any).id, 'Livello di servizio'));
      const ms = await db.select().from(vendorSlaMeasurements).where(and(eq(vendorSlaMeasurements.tenantId, p.tenantId), eq(vendorSlaMeasurements.slaId, s.id)));
      const lines = ['slaId,period,vendorValue,ownValue,measuredAt,sourceNote,breach,deviation'];
      for (const m of ms.sort((a, b) => a.period.localeCompare(b.period))) {
        lines.push([s.id, m.period, m.vendorValue ?? '', m.ownValue ?? '', m.measuredAt.toISOString(), m.sourceNote, m.breach, m.deviation ?? ''].map(csvCell).join(','));
      }
      return lines.join('\r\n');
    });
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="misure.csv"');
    return reply.send(out);
  });

  // ---------------------------------------------------------------- problemi, contestazioni, piani
  app.post('/vendor-events', async (req, reply) =>
    tx(req, async (db, p) => {
      if (!hasRole(p, VENDOR_PERMS.measure)) throw forbidden('Segnalano problemi CAIO, Security, Procurement o il responsabile dell’impiego');
      const body = parse(eventBody, req.body);
      const v = await vendorFromBody(db, p, body.vendorId);
      const r = await reportVendorEvent(ctxOf(db, p), v, body);
      reply.status(201);
      return { event: r.event, obligations: r.obligations, proposals: r.proposals };
    }),
  );

  app.post('/vendor-events/:id/promote', async (req, reply) =>
    tx(req, async (db, p) => {
      const { e, v } = await loadEvent(db, p, pathId((req.params as any).id, 'Problema segnalato'));
      const r = await promoteEvent(ctxOf(db, p), e, v);
      reply.status(201);
      return r;
    }),
  );

  app.post('/vendor-disputes', async (req, reply) =>
    tx(req, async (db, p) => {
      requireRole(p, VENDOR_PERMS.dispute, 'Le contestazioni le prepara Procurement');
      const body = parse(disputeCreate, req.body);
      const v = await vendorFromBody(db, p, body.vendorId);
      const r = await createDispute(ctxOf(db, p), v, body);
      reply.status(201);
      const { d } = await loadDispute(db, p, r.dispute.id);
      return { dispute: await disputeDetail(db, p, d, v), workflowId: r.workflowId };
    }),
  );

  const disputeOf = async (db: Tx, p: Principal, req: FastifyRequest, lock = false) => loadDispute(db, p, pathId((req.params as any).id, 'Contestazione'), lock);

  app.get('/vendor-disputes/:id', async (req) =>
    tx(req, async (db, p) => {
      const { d, v } = await disputeOf(db, p, req);
      return disputeDetail(db, p, d, v);
    }),
  );

  app.put('/vendor-disputes/:id', async (req) =>
    tx(req, async (db, p) => {
      const { d, v } = await disputeOf(db, p, req, true);
      requireRole(p, VENDOR_PERMS.dispute, 'Le contestazioni le prepara Procurement');
      const u = await putDispute(ctxOf(db, p), d, parse(disputePut, req.body));
      return disputeDetail(db, p, u, v);
    }),
  );

  app.get('/vendor-disputes/:id/letter', async (req) =>
    tx(req, async (db, p) => {
      const { d, v } = await disputeOf(db, p, req);
      if (p.role === 'board') throw forbidden('Il board vede la sintesi della contestazione');
      return { text: await disputeLetter(db, d, v), disclaimer: 'Modello neutro della piattaforma: non è un testo legale.' };
    }),
  );

  app.post('/vendor-disputes/:id/send', async (req) =>
    tx(req, async (db, p) => {
      const { d } = await disputeOf(db, p, req, true);
      requireRole(p, VENDOR_PERMS.dispute, 'Registra l’invio Procurement');
      return sendDispute(ctxOf(db, p), d, parse(sendBody, req.body));
    }),
  );

  app.post('/vendor-disputes/:id/reply', async (req) =>
    tx(req, async (db, p) => {
      const { d } = await disputeOf(db, p, req, true);
      requireRole(p, VENDOR_PERMS.dispute, 'Registra la risposta del fornitore Procurement');
      return replyDispute(ctxOf(db, p), d, parse(replyBody, req.body));
    }),
  );

  app.post('/vendor-disputes/:id/penalty', async (req, reply) =>
    tx(req, async (db, p) => {
      const { d, v } = await disputeOf(db, p, req, true);
      requireRole(p, VENDOR_PERMS.dispute, 'Propone la decisione sulla penale Procurement');
      const r = await decidePenalty(ctxOf(db, p), d, v, parse(penaltyBody, req.body));
      reply.status(r.status);
      return r.body;
    }),
  );

  app.post('/vendor-disputes/:id/remediation-plan', async (req, reply) =>
    tx(req, async (db, p) => {
      const { d, v } = await disputeOf(db, p, req, true);
      requireRole(p, VENDOR_PERMS.dispute, 'Apre il piano di rientro Procurement');
      const r = await openPlan(ctxOf(db, p), d, v, parse(planBody, req.body));
      reply.status(201);
      return { ...r, plan: withMax(r.plan) };
    }),
  );

  app.patch('/remediation-plans/:id', async (req) =>
    tx(req, async (db, p) => {
      const { plan, d } = await loadPlan(db, p, pathId((req.params as any).id, 'Piano di rientro'), true);
      const body = parse(planPatch, req.body) as Record<string, unknown>;
      return { plan: withMax(await patchPlan(ctxOf(db, p), plan, d, body)) };
    }),
  );

  app.post('/remediation-plans/:id/extensions', async (req, reply) => {
    // con le proroghe esaurite l'escalation si registra e si conferma (stessa transazione), poi si risponde 409
    const r = await tx(req, async (db, p) => {
      const { plan, d, v } = await loadPlan(db, p, pathId((req.params as any).id, 'Piano di rientro'), true);
      requireRole(p, VENDOR_PERMS.dispute, 'Concede le proroghe Procurement');
      return extendPlan(ctxOf(db, p), plan, d, v, parse(extensionBody, req.body));
    });
    if (r.exhausted) {
      reply.status(409);
      return {
        error: {
          code: 'EXTENSIONS_EXHAUSTED',
          message: `Proroghe esaurite: la decisione passa ${r.escalationTo === 'board' ? 'al vertice' : 'al CAIO'}, come fissato all’apertura del piano`,
          details: { escalationTaskId: r.escalationTaskId, escalationTo: r.escalationTo },
        },
      };
    }
    return { plan: withMax((r as unknown as { plan: { finalDueDate: string; openedAt: Date } }).plan) };
  });
}

