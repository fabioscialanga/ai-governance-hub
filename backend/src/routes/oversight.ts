/**
 * Presidio «Sorveglianza umana» (contratto docs/contratto-api-sorveglianza.md, sorv-0.2.0). Tutte le rotte:
 * - rispondono 409 MODULE_INACTIVE a presidio spento, senza dati;
 * - calcolano i permessi sul server (S.2), con isolamento per tenant (oggetto di un altro tenant = 404) anche sugli
 *   ID annidati (persone, impieghi, documenti, incarichi);
 * - accettano corpi a schema chiuso: campo non previsto → 400 VALIDATION_ERROR con `details.field`.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, eq, gte, sql } from 'drizzle-orm';
import type { AppDeps } from '../app.js';
import type { Tx } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { decisionPoints, oversightAssignments, oversightDocuments } from '../db/schema-oversight.js';
import { AppError, forbidden, notFound, validationError } from '../errors.js';
import { parse, pathId, zUuid } from '../http/validation.js';
import { detectAllowedType, storedFilename } from '../storage/file-validation.js';
import { CsvError, parseCsv } from '../mvp3/common/csv.js';
import { recordEvent } from '../audit/audit.js';
import { iso } from '../util/dates.js';
import {
  activeBases,
  assertOversightActive,
  basisFor,
  canDesign,
  canSeePoint,
  canSeeSystem,
  has,
  loadStates,
  loadSystem,
  loadVisiblePoint,
  PERMS,
  permissionsOf,
} from '../oversight/data.js';
import {
  addAssignment,
  addDocument,
  createPoint,
  endAssignment,
  metricsProblem,
  patchPoint,
  recordMetrics,
  recomputeApprovers,
  registerTimeBasis,
  saveAssessment,
  saveDesign,
  setInternalPolicy,
  type MetricsInput,
  segregationExcluded,
  type OvCtx,
} from '../oversight/service.js';
import { approvalBriefView, assignmentView, boardFallbacks, canReadInternalPolicy, internalPolicyView, loadWorld, overviewView, pointView, systemOversightView } from '../oversight/view.js';
import type { AuthService } from '../auth/service.js';
import { reauthRequired } from './auth.js';
import { now } from '../util/clock.js';
import { capacityOf, capacityWarnings, CONDITIONS, CONTROL_MODELS, EFFECT_TYPES, OVERSIGHT_ROLES, proposalOf, CATEGORY_LABEL, publicSignal, PURPOSE_STATEMENT, RESULTS, SUBJECT_MATTERS, TECH_DISABLE, TIERS } from '../oversight/rules.js';
import '../oversight/hooks.js';

/* ---------------------------------------------------------------- schemi (chiusi) */

const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const zDay = z.string().refine(isDay, 'data non valida (AAAA-MM-GG)');
const zCount = z.number().int('scrivi un numero intero').min(0, 'scrivi un numero intero, zero o più').max(10_000_000);
const zText = (min: number, max: number, msg: string) => z.string().trim().min(min, msg).max(max, msg);
const zSeconds = z
  .object({ ordinary: z.number().int().min(1).max(86_400), aboveThreshold: z.number().int().min(1).max(86_400).optional(), uncertain: z.number().int().min(1).max(86_400).optional() })
  .strict();

const identifyFields = {
  name: zText(3, 200, 'Scrivi che cosa viene deciso (da 3 a 200 caratteri).'),
  whereFormed: zText(10, 2000, 'Scrivi dove si decide davvero (da 10 a 2.000 caratteri).'),
  affects: zText(2, 200, 'Scrivi chi riceve l’effetto della decisione.'),
  effectType: z.enum(EFFECT_TYPES, 'Scegli che effetto ha la decisione.'),
  reversibility: z.number().int().min(1).max(4, 'Scegli quanto si può rimediare (da 1 a 4).'),
  volumePerMonth: zCount.nullable().optional(),
  automatedWithoutReview: z.boolean().optional(),
  subjectMatter: z.enum(SUBJECT_MATTERS).optional(),
};
const createBody = z.object(identifyFields).strict();
const patchBody = z
  .object({
    ...Object.fromEntries(Object.entries(identifyFields).map(([k, v]) => [k, (v as z.ZodType).optional()])),
    category: z.enum(['A', 'B', 'C', 'D'], 'Categoria non valida.').optional(),
    categoryRationale: zText(10, 5000, 'Spiega perché questa categoria (almeno 10 caratteri).').optional(),
  })
  .strict();

const tiersSchema = z
  .object({
    threshold: z.object({ rule: zText(1, 1000, 'Descrivi la soglia.') }).strict().optional(),
    sample: z.object({ frequency: zText(1, 200, 'Indica la frequenza del campione.'), size: z.number().int().min(1).max(1_000_000) }).strict().optional(),
    uncertainty: z
      .union([z.object({ available: z.literal(true), rule: zText(1, 1000, 'Descrivi la regola dei casi incerti.') }).strict(), z.object({ available: z.literal(false), note: zText(1, 1000, 'Annota perché manca l’indicatore.') }).strict()])
      .optional(),
  })
  .strict();
const designBody = z
  .object({
    controlModel: z.enum(CONTROL_MODELS, 'Scegli come una persona controlla.'),
    tiers: tiersSchema.nullable().optional(),
    doubleValidation: z.boolean('Indica se serve una seconda persona.'),
    suspensionHolderId: zUuid.nullable().optional(),
    technicalDisableAvailable: z.enum(TECH_DISABLE).nullable().optional(),
    minReviewSeconds: zSeconds.nullable().optional(),
    minReviewSource: z.string().trim().max(1000).nullable().optional(),
    knownErrorRate: z.number().min(0, 'Il tasso di errore va da 0 a 1.').max(1, 'Il tasso di errore va da 0 a 1.').nullable().optional(),
    knownErrorSource: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

const assignmentBody = z
  .object({
    userId: zUuid,
    oversightRole: z.enum(OVERSIGHT_ROLES, 'Ruolo non valido.'),
    tier: z.enum(TIERS, 'Fascia non valida.'),
    authority: zText(3, 500, 'Scrivi che cosa può fare questa persona (da 3 a 500 caratteri).'),
    validFrom: zDay,
    validUntil: zDay.nullable().optional(),
    qualificationRequired: z.boolean(),
  })
  .strict();
const assignmentPatchBody = z.object({ validUntil: zDay }).strict();

const condition = { result: z.enum(RESULTS, 'Scegli Sì, In parte o No.'), note: z.string().max(5000).optional(), evidenceDocumentId: zUuid.nullable().optional() };
const assessmentBody = z
  .object({
    competence: z.object(condition).strict(),
    authority: z.object(condition).strict(),
    timeAndLoad: z
      .object({ ...condition, shiftMinutes: z.number().int().min(1).max(1440).nullable().optional(), targetPerShift: z.number().int().min(0).max(1_000_000).nullable().optional() })
      .strict(),
    traceability: z.object(condition).strict(),
  })
  .strict();

const metricsBody = z
  .object({
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Indica il mese (AAAA-MM).'),
    totalCritical: zCount,
    reviewed: zCount,
    autoWithoutReview: zCount,
    deviations: zCount,
    medianReviewSeconds: z
      .object({ ordinary: z.number().int().min(0).max(86_400), aboveThreshold: z.number().int().min(0).max(86_400).optional(), uncertain: z.number().int().min(0).max(86_400).optional() })
      .strict()
      .nullable()
      .optional(),
    uncertainCases: zCount.nullable().optional(),
    uncertainDeviations: zCount.nullable().optional(),
    missingOrRepeatedReasons: zCount.nullable().optional(),
  })
  .strict();

const docFields = z.object({ title: zText(1, 200, 'Servono il file e il titolo.') }).strict();
const basisBody = z
  .object({ scope: z.enum(['tenant', 'system'], 'Indica se vale per tutta l’organizzazione o per un impiego.'), systemId: zUuid.nullable().optional(), documentId: zUuid, workersInformedAt: zDay })
  .strict();
const policyBody = z.object({ systemIds: z.array(zUuid).max(500), note: z.string().trim().max(2000).nullable().optional() }).strict();

/** Errore di validazione con `details.field` (primo campo in errore; per i campi non previsti il nome del campo). */
export function ovParse<T extends z.ZodType>(schema: T, data: unknown, unknownHint = ''): z.infer<T> {
  try {
    return parse(schema, data);
  } catch (e) {
    if (!(e instanceof AppError) || e.code !== 'VALIDATION_ERROR') throw e;
    const r = schema.safeParse(data ?? {});
    if (r.success) {
      const issues = (e.details.issues as { path: string }[] | undefined) ?? [];
      throw validationError(e.message, { ...e.details, field: issues[0]?.path || 'body' });
    }
    const i = r.error.issues[0];
    const keys = (i as { keys?: string[] }).keys;
    if (i.code === 'unrecognized_keys' && keys?.length) {
      const field = [...i.path.map(String), keys[0]].join('.');
      throw validationError(`Campo non previsto: ${field}.${unknownHint}`, { field, issues: e.details.issues });
    }
    const field = i.path.map(String).join('.') || 'body';
    const msg = i.message && !/^(Invalid|Expected|Too|Unrecognized)/i.test(i.message) ? i.message : `Valore non valido: ${field}.`;
    throw validationError(msg, { field, issues: e.details.issues });
  }
}

/** Un solo file da multipart, con i limiti delle evidenze (SEC-22, SEC-24). */
export async function readUpload(req: FastifyRequest): Promise<{ fields: Record<string, string>; file: { buffer: Buffer; filename: string } }> {
  if (!req.isMultipart()) throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Serve una richiesta multipart/form-data con un file');
  const fields: Record<string, string> = {};
  let file: { buffer: Buffer; filename: string } | null = null;
  for await (const part of req.parts()) {
    if (part.type === 'file') {
      if (part.fieldname !== 'file' || file) {
        await part.toBuffer().catch(() => undefined);
        throw validationError('È ammesso un solo file nel campo "file"', { field: 'file' });
      }
      file = { buffer: await part.toBuffer(), filename: part.filename };
    } else {
      if (typeof part.value !== 'string') throw validationError('Campo non valido', { field: part.fieldname });
      fields[part.fieldname] = part.value;
    }
  }
  if (!file) throw validationError('File mancante (campo "file")', { field: 'file' });
  return { fields, file };
}

/* ---------------------------------------------------------------- CSV dei dati mensili */

export const CSV_MAX_BYTES = 512 * 1024;
export const CSV_MAX_ROWS = 500;
const CSV_REQUIRED = ['pointCode', 'period', 'totalCritical', 'reviewed', 'autoWithoutReview', 'deviations'];
const CSV_ALLOWED = [...CSV_REQUIRED, 'medianReviewSecondsOrdinary', 'uncertainCases', 'uncertainDeviations', 'missingOrRepeatedReasons'];
const AGGREGATES_ONLY = ' Si caricano solo numeri aggregati, mai dati di singole persone.';

function metricsOut(m: { id: string; period: string; version: number; totalCritical: number; reviewed: number; autoWithoutReview: number; deviations: number; medianReviewSeconds: unknown; uncertainCases: number | null; uncertainDeviations: number | null; missingOrRepeatedReasons: number | null; source: string; importedBy: string; importedAt: Date }, importedByName: string) {
  return {
    id: m.id,
    period: m.period,
    version: m.version,
    totalCritical: m.totalCritical,
    reviewed: m.reviewed,
    autoWithoutReview: m.autoWithoutReview,
    deviations: m.deviations,
    medianReviewSeconds: m.medianReviewSeconds,
    uncertainCases: m.uncertainCases,
    uncertainDeviations: m.uncertainDeviations,
    missingOrRepeatedReasons: m.missingOrRepeatedReasons,
    source: m.source,
    importedByName,
    importedAt: iso(m.importedAt),
  };
}

/**
 * Quota dei documenti del presidio (sorv-0.2.1): per persona nelle ultime 24 ore e per organizzazione in tutto. Chi
 * può caricare (anche HR, che non può poi scaricarli) non riempie lo spazio dell'organizzazione.
 */
export const DOC_QUOTA = { perUserPerDay: 30, perUserBytesPerDay: 200 * 1024 * 1024, perTenantFiles: 5000, perTenantBytes: 5 * 1024 * 1024 * 1024 };

export async function oversightRoutes(app: FastifyInstance, deps: AppDeps, auth?: AuthService) {
  const tx = <T>(req: FastifyRequest, fn: (db: Tx, p: Principal) => Promise<T>) =>
    deps.tx(req, async (db, p) => {
      await assertOversightActive(db, p.tenantId);
      return fn(db, p);
    });
  const ctxOf = (db: Tx, p: Principal): OvCtx => ({ db, tenantId: p.tenantId, actor: p });

  async function systemFor(db: Tx, p: Principal, raw: unknown) {
    const s = await loadSystem(db, p.tenantId, pathId(raw, 'Impiego'));
    if (!s) throw notFound('Impiego');
    return s;
  }
  async function detail(db: Tx, p: Principal, id: string) {
    const w = await loadWorld(db, p.tenantId);
    const point = w.points.find((x) => x.id === id)!;
    return pointView(db, w, p, point);
  }

  /* ------------------------------------------------ letture */

  app.get('/oversight', async (req) =>
    tx(req, async (db, p) => {
      if (!has(p, PERMS.overview)) throw forbidden('La sorveglianza umana non è visibile per il tuo ruolo');
      return overviewView(db, await loadWorld(db, p.tenantId), p);
    }),
  );

  // T-195 (sorv-0.3.1): approvazioni del vertice negli ultimi 12 mesi, con il motivo (il CAIO aveva progettato il controllo)
  app.get('/oversight/board-fallbacks', async (req) =>
    tx(req, async (db, p) => {
      if (!['caio', 'compliance', 'security', 'auditor', 'board'].includes(p.role)) throw forbidden('Le approvazioni del vertice non sono visibili per il tuo ruolo');
      return boardFallbacks(db, p.tenantId);
    }),
  );

  app.get('/systems/:id/oversight', async (req) =>
    tx(req, async (db, p) => {
      const s = await systemFor(db, p, (req.params as { id: unknown }).id);
      if (p.role === 'hr' || p.role === 'procurement') throw forbidden('La sorveglianza degli impieghi non è visibile per il tuo ruolo');
      if (!canSeeSystem(p, s)) throw notFound('Impiego');
      return systemOversightView(await loadWorld(db, p.tenantId), p, s);
    }),
  );

  app.get('/decision-points/:id', async (req) =>
    tx(req, async (db, p) => {
      const { point } = await loadVisiblePoint(db, p, pathId((req.params as { id: unknown }).id, 'Punto decisionale'));
      return detail(db, p, point.id);
    }),
  );

  /**
   * T-190 (sorv-0.3.0): riepilogo per decidere l'approvazione. Il vertice (board) lo apre solo quando ha in carico
   * l'approvazione di riserva del punto (altrimenti 403, come il dettaglio); gli altri ruoli come il dettaglio del punto.
   */
  app.get('/decision-points/:id/approval-brief', async (req) =>
    tx(req, async (db, p) => {
      const id = pathId((req.params as { id: unknown }).id, 'Punto decisionale');
      const w = await loadWorld(db, p.tenantId);
      const point = w.points.find((x) => x.id === id);
      if (!point) throw notFound('Punto decisionale');
      const task = w.openTasks.find((t) => t.subjectId === point.id && t.category === 'oversight_approval') ?? null;
      if (p.role === 'board') {
        if (!task || task.assigneeId !== p.userId) throw forbidden('Il riepilogo di un punto decisionale è disponibile per il vertice solo quando gli spetta l’approvazione di riserva');
      } else {
        await loadVisiblePoint(db, p, point.id);
      }
      return approvalBriefView(db, w, p, point, task);
    }),
  );

  /* ------------------------------------------------ percorso */

  app.post('/systems/:id/decision-points', async (req, reply) =>
    tx(req, async (db, p) => {
      const s = await systemFor(db, p, (req.params as { id: unknown }).id);
      if (p.role === 'system_owner' && s.ownerId !== p.userId) throw notFound('Impiego');
      if (!canDesign(p, s.ownerId)) throw forbidden('Indicano le decisioni il CAIO, Compliance o il responsabile dell’impiego');
      const body = ovParse(createBody, req.body);
      const point = await createPoint(ctxOf(db, p), s, body);
      const prop = proposalOf(point);
      reply.code(201);
      return { decisionPoint: await detail(db, p, point.id), categoryProposal: { ...prop, categoryLabel: CATEGORY_LABEL[prop.category] }, workflowId: point.id };
    }),
  );

  app.patch('/decision-points/:id', async (req) =>
    tx(req, async (db, p) => {
      const { point, system } = await loadVisiblePoint(db, p, pathId((req.params as { id: unknown }).id, 'Punto decisionale'), true);
      if (!canDesign(p, system.ownerId)) throw forbidden('Descrivono la decisione il CAIO, Compliance o il responsabile dell’impiego');
      if (point.step !== 'identify') throw new AppError(409, 'POINT_LOCKED', 'La descrizione e la categoria si cambiano solo al passo «Quale decisione»');
      const body = ovParse(patchBody, req.body) as Parameters<typeof patchPoint>[2];
      await patchPoint(ctxOf(db, p), point, body);
      return detail(db, p, point.id);
    }),
  );

  app.put('/decision-points/:id/design', async (req) =>
    tx(req, async (db, p) => {
      const { point, system } = await loadVisiblePoint(db, p, pathId((req.params as { id: unknown }).id, 'Punto decisionale'), true);
      if (!canDesign(p, system.ownerId)) throw forbidden('Progettano il controllo il CAIO, Compliance o il responsabile dell’impiego');
      if (point.step !== 'design') throw new AppError(409, 'POINT_LOCKED', 'Il controllo si progetta solo al passo «Come si controlla»');
      const body = ovParse(designBody, req.body);
      await saveDesign(ctxOf(db, p), point, body);
      return detail(db, p, point.id);
    }),
  );

  app.post('/decision-points/:id/assignments', async (req, reply) =>
    tx(req, async (db, p) => {
      const { point, system } = await loadVisiblePoint(db, p, pathId((req.params as { id: unknown }).id, 'Punto decisionale'), true);
      if (!permissionsOf(p, point, system.ownerId).canAssign) throw forbidden('Assegnano i revisori il CAIO o il responsabile dell’impiego');
      const body = ovParse(assignmentBody, req.body);
      const { assignment } = await addAssignment(ctxOf(db, p), point, { ...body, userId: body.userId.toLowerCase() });
      reply.code(201);
      return { assignment: assignmentView(await loadWorld(db, p.tenantId), assignment) };
    }),
  );

  app.patch('/oversight-assignments/:id', async (req) =>
    tx(req, async (db, p) => {
      const id = pathId((req.params as { id: unknown }).id, 'Incarico');
      const [a] = await db.select().from(oversightAssignments).where(and(eq(oversightAssignments.tenantId, p.tenantId), eq(oversightAssignments.id, id)));
      if (!a) throw notFound('Incarico');
      const { point, system } = await loadVisiblePoint(db, p, a.decisionPointId, true).catch((e) => {
        throw e instanceof AppError && e.status === 404 ? notFound('Incarico') : e;
      });
      if (!permissionsOf(p, point, system.ownerId).canAssign) throw forbidden('Chiudono gli incarichi il CAIO o il responsabile dell’impiego');
      const body = ovParse(assignmentPatchBody, req.body);
      const { assignment } = await endAssignment(ctxOf(db, p), point, a.id, body.validUntil);
      return { assignment: assignmentView(await loadWorld(db, p.tenantId), assignment) };
    }),
  );

  app.put('/decision-points/:id/assessment', async (req) =>
    tx(req, async (db, p) => {
      const { point, system, state } = await loadVisiblePoint(db, p, pathId((req.params as { id: unknown }).id, 'Punto decisionale'), true);
      if (!has(p, PERMS.assess)) throw forbidden('Le quattro condizioni le verificano Compliance o Security');
      // T-174: chiunque abbia contribuito al progetto della versione corrente, non solo l'ultimo che l'ha salvato
      // giro 23 (T-229): stesse parti della scelta, con le origini
      const why = (await segregationExcluded({ db, tenantId: p.tenantId }, point, system.ownerId, 'assess')).get(p.userId);
      if (why) {
        throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'Chi ha progettato il controllo o è responsabile dell’impiego (o è legato a loro per origine) non verifica le quattro condizioni', { rule: 'SoD-OVS-1', partyReason: why });
      }
      if (point.step !== 'conditions') throw new AppError(409, 'POINT_LOCKED', 'Le quattro condizioni si verificano al passo «Quattro condizioni»');
      const body = ovParse(assessmentBody, req.body);
      const a = await saveAssessment(ctxOf(db, p), point, system.ownerId, body);
      const w = await loadWorld(db, p.tenantId);
      const names = w.names;
      const view = {
        version: a.pointVersion,
        assessedByName: names.get(a.assessedBy) ?? null,
        assessedAt: iso(a.assessedAt),
        conditions: CONDITIONS.map(([key, question]) => ({ key, question, ...a.conditions[key] })),
        capacity: capacityOf(point, a),
        warnings: capacityWarnings(point, a),
      };
      return { assessment: view, capacity: view.capacity, warnings: view.warnings };
    }),
  );

  // T-180: il CAIO ricalcola chi approva dopo aver cambiato persone o ruoli (lo fa anche l'orologio delle scadenze)
  app.post('/decision-points/:id/recompute-approver', async (req) =>
    tx(req, async (db, p) => {
      const { point } = await loadVisiblePoint(db, p, pathId((req.params as { id: unknown }).id, 'Punto decisionale'), true);
      if (p.role !== 'caio') throw forbidden('Ricalcola chi approva il CAIO');
      ovParse(z.object({}).strict(), req.body ?? {});
      if (point.step !== 'approval') throw new AppError(409, 'POINT_LOCKED', 'Il punto non è in approvazione');
      const changed = await recomputeApprovers(ctxOf(db, p), point.id);
      return { changed: changed > 0, decisionPoint: await detail(db, p, point.id) };
    }),
  );

  /* ------------------------------------------------ dati mensili */

  app.post('/decision-points/:id/metrics', async (req, reply) =>
    tx(req, async (db, p) => {
      const { point, system } = await loadVisiblePoint(db, p, pathId((req.params as { id: unknown }).id, 'Punto decisionale'), true);
      if (!permissionsOf(p, point, system.ownerId).canRecordMetrics) {
        if (point.status !== 'approved' && (has(p, PERMS.metrics) || system.ownerId === p.userId)) {
          throw new AppError(409, 'POINT_NOT_APPROVED', 'I dati si caricano solo per i punti approvati');
        }
        throw forbidden('Caricano i dati il CAIO, Compliance, Security o il responsabile dell’impiego');
      }
      const body = ovParse(metricsBody, req.body, AGGREGATES_ONLY) as MetricsInput;
      const problem = metricsProblem(body, !!basisFor(await activeBases(db, p.tenantId), point.systemId), undefined, system.activationDate ?? null);
      if (problem) throw new AppError(problem.status, problem.code, problem.message, { field: problem.field });
      const r = await recordMetrics(ctxOf(db, p), point, system, body, 'manual');
      reply.code(201);
      return { metrics: metricsOut(r.metrics, p.name), signals: r.signals.map(publicSignal), actionsCreated: r.actionsCreated };
    }),
  );

  app.post('/oversight/metrics/import', async (req) =>
    tx(req, async (db, p) => {
      if (!has(p, PERMS.importCsv)) throw forbidden('Importano i dati il CAIO, Compliance, Security o i responsabili degli impieghi');
      const { file } = await readUpload(req);
      if (file.buffer.length > CSV_MAX_BYTES) throw validationError(`File troppo grande: al massimo ${CSV_MAX_BYTES / 1024} KB.`, { field: 'file' });
      let parsed;
      try {
        parsed = parseCsv(file.buffer.toString('utf8'), CSV_MAX_ROWS);
      } catch (e) {
        throw validationError(e instanceof CsvError ? `File CSV non leggibile: ${e.message}` : 'File CSV non leggibile', { field: 'file' });
      }
      const head = parsed.header.map((h) => h.trim());
      if (parsed.rows.length === 0) throw validationError('Il file è vuoto: serve l’intestazione e almeno una riga.', { field: 'file' });
      if (parsed.rows.length > CSV_MAX_ROWS) throw validationError(`Al massimo ${CSV_MAX_ROWS} righe.`, { field: 'file' });
      const unknown = head.filter((h) => !CSV_ALLOWED.includes(h));
      if (unknown.length) {
        // si rifiuta tutto il file (nessuna riga importata); nei dettagli solo i nomi delle colonne, accorciati
        const cols = unknown.slice(0, 20).map((c) => c.slice(0, 60));
        throw validationError(`Colonne non previste: ${cols.join(', ')}.${AGGREGATES_ONLY.replace('dati di singole persone', 'nomi o identificativi di persone')}`, { field: 'columns', columns: cols });
      }
      const dup = head.find((h, i) => head.indexOf(h) !== i);
      if (dup) throw validationError(`Colonna ripetuta: ${dup}.`, { field: 'columns', columns: [dup] });
      const missing = CSV_REQUIRED.filter((h) => !head.includes(h));
      if (missing.length) throw validationError(`Mancano le colonne: ${missing.join(', ')}.`, { field: 'columns', columns: missing });
      const bases = await activeBases(db, p.tenantId);
      let imported = 0;
      const rejected: { line: number; reason: string }[] = [];
      // T-177: una sola riga per punto e mese in ogni file. Con righe ripetute non si importa NULLA (il file è
      // rifiutato riga per riga, con il motivo): nessuna catena di versioni dello stesso mese in una richiesta.
      // Nei motivi solo i numeri di riga, mai il contenuto delle celle (T-149).
      const firstLine = new Map<string, number>();
      const duplicates = new Map<number, number>();
      parsed.rows.forEach((cells, i) => {
        const key = `${(cells[head.indexOf('pointCode')] ?? '').trim().toUpperCase()}\u0000${(cells[head.indexOf('period')] ?? '').trim()}`;
        const seen = firstLine.get(key);
        if (seen === undefined) firstLine.set(key, i + 2);
        else duplicates.set(i + 2, seen);
      });
      if (duplicates.size) {
        const firstDup = [...duplicates.values()];
        for (let i = 0; i < parsed.rows.length; i++) {
          const line = i + 2;
          const reason = duplicates.has(line)
            ? `Punto e mese già presenti alla riga ${duplicates.get(line)}: una sola riga per punto e mese. Nessuna riga del file è stata importata.`
            : firstDup.includes(line)
              ? 'Punto e mese ripetuti più avanti nel file: una sola riga per punto e mese. Nessuna riga del file è stata importata.'
              : 'Non importata: il file contiene righe ripetute per lo stesso punto e mese. Correggi il file e caricalo di nuovo.';
          rejected.push({ line, reason });
        }
        await recordEvent(db, p, p.tenantId, {
          action: 'oversight.metrics_csv_imported',
          entityType: 'oversight_import',
          entityId: null,
          summary: `Sorveglianza umana: file CSV dei dati mensili rifiutato (${duplicates.size} righe ripetute per lo stesso punto e mese); nessuna riga importata`,
          after: { imported: 0, rejected: rejected.length, duplicateRows: duplicates.size },
        });
        return { imported: 0, rejected };
      }
      for (let i = 0; i < parsed.rows.length; i++) {
        const cells = parsed.rows[i];
        const row: Record<string, string> = Object.fromEntries(head.map((h, j) => [h, (cells[j] ?? '').trim()]));
        const line = i + 2;
        try {
          await db.transaction(async (sp) => {
            const [pt] = await sp.select().from(decisionPoints).where(and(eq(decisionPoints.tenantId, p.tenantId), eq(decisionPoints.code, row.pointCode))).for('update');
            const sys = pt ? await loadSystem(sp, p.tenantId, pt.systemId) : null;
            const st = pt ? (await loadStates(sp, p.tenantId, [pt])).get(pt.id)! : null;
            if (!pt || !sys || !st || !canSeePoint(p, sys.ownerId, st)) throw validationError('Punto decisionale non trovato');
            if (!permissionsOf(p, pt, sys.ownerId).canRecordMetrics) throw validationError(pt.status !== 'approved' ? 'Punto non approvato' : 'Non puoi caricare dati per questo punto');
            const n = (k: string) => (row[k] === undefined || row[k] === '' ? undefined : /^\d{1,9}$/.test(row[k]) ? Number(row[k]) : NaN);
            const b: Record<string, unknown> = { period: row.period };
            for (const k of ['totalCritical', 'reviewed', 'autoWithoutReview', 'deviations', 'uncertainCases', 'uncertainDeviations', 'missingOrRepeatedReasons']) if (n(k) !== undefined) b[k] = n(k);
            if (n('medianReviewSecondsOrdinary') !== undefined) b.medianReviewSeconds = { ordinary: n('medianReviewSecondsOrdinary') };
            const r = metricsBody.safeParse(b);
            if (!r.success) {
              const field = r.error.issues[0].path.map(String).join('.') || 'riga';
              throw validationError(field === 'period' ? 'Indica il mese (AAAA-MM).' : `Valore non valido nella colonna ${field === 'medianReviewSeconds.ordinary' ? 'medianReviewSecondsOrdinary' : field}: serve un numero intero, zero o più.`);
            }
            const problem = metricsProblem(r.data as MetricsInput, !!basisFor(bases, pt.systemId), undefined, sys.activationDate ?? null);
            if (problem) throw validationError(problem.message);
            await recordMetrics({ db: sp, tenantId: p.tenantId, actor: p }, pt, sys, r.data as MetricsInput, 'csv');
          });
          imported++;
        } catch (e) {
          // T-149: solo i messaggi delle regole del server, mai il contenuto delle celle o il testo delle query
          rejected.push({ line, reason: (e instanceof AppError ? e.message : 'Riga non valida').slice(0, 300) });
        }
      }
      await recordEvent(db, p, p.tenantId, {
        action: 'oversight.metrics_csv_imported',
        entityType: 'oversight_import',
        entityId: null,
        summary: `Sorveglianza umana: importate ${imported} righe di dati mensili da CSV (${rejected.length} scartate)`,
        after: { imported, rejected: rejected.length },
      });
      return { imported, rejected };
    }),
  );

  /* ------------------------------------------------ documenti, base dei tempi, policy */

  app.post('/oversight/documents', async (req, reply) =>
    tx(req, async (db, p) => {
      if (!has(p, PERMS.documents)) throw forbidden('Caricano i documenti il CAIO, Compliance, HR, Security o i responsabili degli impieghi');
      const { fields, file } = await readUpload(req);
      const meta = ovParse(docFields, fields);
      const detected = detectAllowedType(file.buffer, file.filename);
      if (!detected) throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Tipo di file non ammesso: sono accettati PDF, DOCX, XLSX, PNG, JPEG, TXT e CSV');
      // quota (sorv-0.2.1): prima di scrivere il file su disco; (sorv-0.2.3, T-187) contata sotto un lock consultivo
      // del tenant, così caricamenti paralleli non superano il tetto
      await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'oversight-upload:' + p.tenantId}))`);
      const since = new Date(now().getTime() - 24 * 3600 * 1000);
      const [mine] = await db
        .select({ n: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${oversightDocuments.sizeBytes}), 0)::bigint` })
        .from(oversightDocuments)
        .where(and(eq(oversightDocuments.tenantId, p.tenantId), eq(oversightDocuments.uploadedBy, p.userId), gte(oversightDocuments.uploadedAt, since)));
      if (mine.n + 1 > DOC_QUOTA.perUserPerDay || Number(mine.bytes) + file.buffer.length > DOC_QUOTA.perUserBytesPerDay) {
        throw new AppError(429, 'UPLOAD_QUOTA_EXCEEDED', `Hai caricato troppi documenti nelle ultime 24 ore (al più ${DOC_QUOTA.perUserPerDay} file e ${DOC_QUOTA.perUserBytesPerDay / 1024 / 1024} MB): riprova più tardi.`, { scope: 'user', maxFiles: DOC_QUOTA.perUserPerDay, maxBytes: DOC_QUOTA.perUserBytesPerDay });
      }
      const [all] = await db
        .select({ n: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${oversightDocuments.sizeBytes}), 0)::bigint` })
        .from(oversightDocuments)
        .where(eq(oversightDocuments.tenantId, p.tenantId));
      if (all.n + 1 > DOC_QUOTA.perTenantFiles || Number(all.bytes) + file.buffer.length > DOC_QUOTA.perTenantBytes) {
        throw new AppError(429, 'UPLOAD_QUOTA_EXCEEDED', 'L’organizzazione ha raggiunto lo spazio massimo per i documenti della sorveglianza: chiedi all’amministratore.', { scope: 'tenant', maxFiles: DOC_QUOTA.perTenantFiles, maxBytes: DOC_QUOTA.perTenantBytes });
      }
      const stored = await deps.storage.put(p.tenantId, file.buffer);
      const d = await addDocument(ctxOf(db, p), { ...stored, mimeType: detected.mime, filename: storedFilename(file.filename, detected) }, meta.title);
      reply.code(201);
      return { documentId: d.id, title: d.title, sha256: d.sha256 };
    }),
  );

  app.put('/settings/oversight/time-data-basis', async (req) =>
    tx(req, async (db, p) => {
      if (!has(p, PERMS.timeBasis)) throw forbidden('Registrano la base il CAIO, Compliance o HR');
      const body = ovParse(basisBody, req.body);
      const { basis, documentTitle } = await registerTimeBasis(ctxOf(db, p), body);
      return {
        basis: {
          id: basis.id,
          scope: basis.scope,
          systemId: basis.systemId,
          documentId: basis.documentId,
          workersInformedAt: basis.workersInformedAt,
          registeredBy: basis.registeredBy,
          registeredByName: p.name,
          registeredAt: iso(basis.registeredAt),
          revokedAt: null,
          documentTitle,
          purposeStatement: PURPOSE_STATEMENT,
        },
      };
    }),
  );

  /** sorv-0.2.1: lettura della policy interna (elenco completo, nota, chi e quando): CAIO, Compliance, Security, Auditor. */
  app.get('/settings/oversight/internal-policy', async (req) =>
    tx(req, async (db, p) => {
      if (!canReadInternalPolicy(p)) throw forbidden('La policy interna di sorveglianza non è visibile per il tuo ruolo');
      return { internalPolicy: await internalPolicyView(db, await loadWorld(db, p.tenantId), p.tenantId), permissions: { canEditInternalPolicy: has(p, PERMS.settings) } };
    }),
  );

  /**
   * Aggiunta al contratto (sorv-0.2.0, D2): impieghi nel perimetro per policy interna, impostazione dell'organizzazione.
   * sorv-0.2.1: con una sessione vera serve un'autenticazione recente (403 `REAUTH_REQUIRED`, come le azioni forti
   * dell'amministrazione): togliere impieghi dalla policy li fa uscire dal perimetro e migliora lo score. In modalità
   * dimostrativa (intestazione X-Demo-User, nessuna password) il controllo non si applica.
   */
  app.put('/settings/oversight/internal-policy', async (req) =>
    tx(req, async (db, p) => {
      if (!has(p, PERMS.settings)) throw forbidden('La policy interna di sorveglianza la impostano il CAIO o Compliance');
      if (req.authSession && auth && !auth.isRecentlyAuthenticated(req.authSession)) throw reauthRequired();
      const body = ovParse(policyBody, req.body);
      await setInternalPolicy(ctxOf(db, p), { systemIds: body.systemIds, note: body.note ?? null });
      return { internalPolicy: await internalPolicyView(db, await loadWorld(db, p.tenantId), p.tenantId) };
    }),
  );
}
