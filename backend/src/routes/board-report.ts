/**
 * Rotte del presidio «Relazione al vertice» (contratto `docs/contratto-api-report.md`, migrazione 0041). Corpi a schema
 * chiuso: un campo non previsto → 400 con `details.field`; un campo calcolato dal server → 400 con
 * `details.serverOwned: true`. Le regole stanno nel servizio (`domain/board-report.ts`) e nel punto unico (`policy.ts`).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { validationError } from '../errors.js';
import { parse, pathId, zUuid } from '../http/validation.js';
import {
  boardAddRequest,
  boardApprove,
  boardCreateReport,
  boardDeleteRequest,
  boardGuard,
  boardLoadReport,
  boardOverview,
  boardRecordOutcome,
  boardRegenerate,
  boardReportView,
  boardRequestFromSource,
  boardRequestResponse,
  boardReview,
  boardSaveNotes,
  boardSubmit,
  boardUpdatePeriod,
  boardUpdateRequest,
} from '../domain/board-report.js';

/** Campi che calcola il server: mandati dal cliente → 400 `serverOwned` (contratto, convenzioni). */
const SERVER_OWNED = ['sections', 'numerator', 'denominator', 'value', 'version', 'status', 'dataCutoffAt', 'contentHash', 'preparedBy', 'outcome', 'deferrals'];

const zDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'data nel formato AAAA-MM-GG')
  .refine((s) => !Number.isNaN(Date.parse(`${s}T12:00:00Z`)) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s, 'data inesistente');
const nature = z.enum(['fact', 'estimate', 'third_party', 'opinion']);
const altKey = z.enum(['A', 'B', 'C', 'D']);

const periodBody = z.object({ meetingDate: zDay, periodFrom: zDay, periodTo: zDay, plannedMeeting: z.boolean().optional() }).strict();
const periodPatch = z.object({ meetingDate: zDay.optional(), periodFrom: zDay.optional(), periodTo: zDay.optional(), plannedMeeting: z.boolean().optional() }).strict();
const emptyBody = z.object({}).strict();
const notesBody = z
  .object({
    authorNotes: z.array(z.object({ sectionKey: z.string().max(40), text: z.string().trim().min(3).max(2000), nature }).strict()).max(10),
    keyMessages: z.array(z.object({ text: z.string().trim().min(10).max(400), nature }).strict()).max(5),
  })
  .strict();
const alternative = z
  .object({
    key: z.string().max(2).optional(), // ignorata: le lettere le assegna il server nell'ordine ricevuto
    label: z.string().trim().min(3).max(200),
    cost: z.string().trim().max(200).nullable().optional(),
    risksAccepted: z.string().trim().max(300).nullable().optional(),
    consequences: z.string().trim().min(3).max(600),
  })
  .strict();
const link = z
  .object({ label: z.string().trim().min(1).max(200), href: z.string().max(300).regex(/^\/[a-z][^\s]*$/, 'solo pagine della piattaforma (iniziano con «/»)') })
  .strict();
const requestFields = {
  question: z.string().trim().min(10).max(300),
  context: z.string().trim().min(10).max(2000),
  contextNature: nature,
  alternatives: z.array(alternative).min(2).max(4),
  recommendation: z.object({ alternativeKey: altKey, rationale: z.string().trim().min(10).max(1000) }).strict(),
  resources: z.string().trim().min(2).max(1000),
  resourcesNature: nature,
  consequenceIfNotDecided: z.string().trim().min(10).max(1000),
  decideBy: zDay,
};
const requestBody = z.object({ ...requestFields, links: z.array(link).max(5).optional() }).strict();
const requestPatch = z
  .object({
    question: requestFields.question.optional(),
    context: requestFields.context.optional(),
    contextNature: nature.optional(),
    alternatives: requestFields.alternatives.optional(),
    recommendation: requestFields.recommendation.optional(),
    resources: requestFields.resources.optional(),
    resourcesNature: nature.optional(),
    consequenceIfNotDecided: requestFields.consequenceIfNotDecided.optional(),
    decideBy: zDay.optional(),
    links: z.array(link).max(5).optional(),
  })
  .strict();
const fromSourceBody = z.object({ reportId: zUuid, sourceType: z.enum(['vendor_renewal', 'audit_plan_gap']), sourceId: zUuid }).strict();
const reviewBody = z.object({ decision: z.enum(['issue', 'return']), rationale: z.string().trim().max(2000).optional() }).strict();
const outcomeBody = z
  .object({
    outcome: z.enum(['decided', 'deferred']),
    chosenAlternative: altKey.optional(),
    rationale: z.string().trim().min(10).max(2000),
    actions: z
      .array(
        z
          .object({
            title: z.string().trim().min(5).max(200),
            ownerId: zUuid,
            verifierId: zUuid,
            dueDate: zDay,
            closureCriterion: z.string().trim().min(10).max(2000),
            expectedEvidence: z.string().trim().min(5).max(500).optional(),
          })
          .strict(),
      )
      .max(3)
      .optional(),
  })
  .strict();
const approveBody = z.object({ note: z.string().trim().max(2000).optional() }).strict();

/** Messaggi in parole semplici per i campi più comuni (il percorso esatto è in `details.field`). */
const FIELD_MESSAGES: [RegExp, string][] = [
  [/^meetingDate$/, 'Indica la data della seduta'],
  [/^period(From|To)$/, 'Indica il periodo con date valide'],
  [/^authorNotes\[\d+\]\.nature$/, 'Indica se il commento è un fatto, una stima, una dichiarazione di terzi o un’opinione'],
  [/^authorNotes\[\d+\]\.text$/, 'Ogni commento ha da 3 a 2.000 caratteri'],
  [/^keyMessages$/, 'Al massimo 5 messaggi chiave: chi legge ha poco tempo'],
  [/^keyMessages\[\d+\]\.text$/, 'Ogni messaggio chiave ha da 10 a 400 caratteri'],
  [/^keyMessages\[\d+\]\.nature$/, 'Indica se il messaggio è un fatto, una stima, una dichiarazione di terzi o un’opinione'],
  [/^question$/, 'Scrivi che cosa si chiede di decidere (da 10 a 300 caratteri)'],
  [/^context$/, 'Spiega perché ora (almeno 10 caratteri)'],
  [/^alternatives$/, 'Servono da due a quattro alternative («non fare nulla» può essere una)'],
  [/^recommendation/, 'Indica quale alternativa raccomandi e perché (almeno 10 caratteri)'],
  [/^resources$/, 'Indica le risorse necessarie («nessuna» è una risposta)'],
  [/^consequenceIfNotDecided$/, 'Scrivi che cosa succede se non si decide (almeno 10 caratteri)'],
  [/^decideBy$/, 'Indica entro quando decidere'],
  [/^links/, 'Collegamenti non validi: solo pagine della piattaforma'],
  [/^rationale$/, 'Scrivi in breve il motivo (almeno 10 caratteri)'],
  [/^chosenAlternative$/, 'Scegli una delle alternative'],
  [/^actions$/, 'Al massimo tre azioni per decisione'],
  [/^actions\[\d+\]\.title$/, 'Scrivi che cosa deve succedere (da 5 a 200 caratteri)'],
  [/^actions\[\d+\]\.ownerId$/, 'Indica chi ne è responsabile'],
  [/^actions\[\d+\]\.verifierId$/, 'Indica chi verifica la chiusura'],
  [/^actions\[\d+\]\.dueDate$/, 'Indica una scadenza valida'],
  [/^actions\[\d+\]\.closureCriterion$/, 'Scrivi il criterio di chiusura (almeno 10 caratteri)'],
];
const fieldOf = (path: PropertyKey[]) => path.map((s, i) => (typeof s === 'number' ? `[${s}]` : `${i ? '.' : ''}${String(s)}`)).join('');

/** Corpo a schema chiuso: campi del server, campi non previsti e valori non validi → 400 con `details.field`. */
function boardBody<T extends z.ZodType>(schema: T, data: unknown, allowServer: string[] = []): z.infer<T> {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const so = Object.keys(data).find((k) => SERVER_OWNED.includes(k) && !allowServer.includes(k));
    if (so) throw validationError(`«${so}» lo calcola il server: non si invia`, { field: so, serverOwned: true });
  }
  parse(z.unknown(), data); // caratteri di controllo e profondità, come ogni corpo
  const r = schema.safeParse(data ?? {});
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  const path: PropertyKey[] = [...issue.path];
  if (issue.code === 'unrecognized_keys' && 'keys' in issue && Array.isArray(issue.keys) && issue.keys.length) path.push(String(issue.keys[0]));
  const field = fieldOf(path) || 'body';
  const message = issue.code === 'unrecognized_keys' ? `Campo non previsto: «${String(path[path.length - 1])}»` : (FIELD_MESSAGES.find(([re]) => re.test(field))?.[1] ?? 'Richiesta non valida');
  throw validationError(message, { field, issues: r.error.issues.map((i) => ({ path: fieldOf([...i.path]), message: i.message })) });
}
const lower = (s: string) => s.toLowerCase();

export async function boardReportRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/board/overview', async (req) =>
    deps.tx(req, async (db, p) => {
      await boardGuard(db, p);
      return boardOverview(db, p);
    }),
  );

  app.get('/board/reports/:id', async (req) =>
    deps.tx(req, async (db, p) => {
      await boardGuard(db, p);
      const r = await boardLoadReport(db, p, pathId((req.params as { id: string }).id, 'Relazione'));
      return boardReportView(db, p, r);
    }),
  );

  app.post('/board/reports', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      await boardGuard(db, p);
      const b = boardBody(periodBody, req.body);
      const r = await boardCreateReport(db, p, b);
      reply.status(201);
      return { report: await boardReportView(db, p, r) };
    }),
  );

  app.patch('/board/reports/:id', async (req) =>
    deps.tx(req, async (db, p) => {
      await boardGuard(db, p);
      const id = pathId((req.params as { id: string }).id, 'Relazione');
      const b = boardBody(periodPatch, req.body);
      return boardReportView(db, p, await boardUpdatePeriod(db, p, id, b));
    }),
  );

  app.post('/board/reports/:id/regenerate', async (req) =>
    deps.tx(req, async (db, p) => {
      await boardGuard(db, p);
      const id = pathId((req.params as { id: string }).id, 'Relazione');
      boardBody(emptyBody, req.body);
      return boardReportView(db, p, await boardRegenerate(db, p, id));
    }),
  );

  app.put('/board/reports/:id/notes', async (req) =>
    deps.tx(req, async (db, p) => {
      await boardGuard(db, p);
      const id = pathId((req.params as { id: string }).id, 'Relazione');
      const b = boardBody(notesBody, req.body);
      return boardReportView(db, p, await boardSaveNotes(db, p, id, b));
    }),
  );

  app.post('/board/reports/:id/requests', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      await boardGuard(db, p);
      const id = pathId((req.params as { id: string }).id, 'Relazione');
      const b = boardBody(requestBody, req.body);
      const x = await boardAddRequest(db, p, id, b);
      reply.status(201);
      return boardRequestResponse(db, p, x);
    }),
  );

  app.post('/board/requests/from-source', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      await boardGuard(db, p);
      const b = boardBody(fromSourceBody, req.body);
      const x = await boardRequestFromSource(db, p, { reportId: lower(b.reportId), sourceType: b.sourceType, sourceId: lower(b.sourceId) });
      reply.status(201);
      return boardRequestResponse(db, p, x);
    }),
  );

  app.patch('/board/requests/:id', async (req) =>
    deps.tx(req, async (db, p) => {
      await boardGuard(db, p);
      const id = pathId((req.params as { id: string }).id, 'Richiesta');
      const b = boardBody(requestPatch, req.body);
      return boardRequestResponse(db, p, await boardUpdateRequest(db, p, id, b));
    }),
  );

  app.delete('/board/requests/:id', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      await boardGuard(db, p);
      const id = pathId((req.params as { id: string }).id, 'Richiesta');
      await boardDeleteRequest(db, p, id);
      reply.status(204);
      return null;
    }),
  );

  app.post('/board/reports/:id/submit', async (req) =>
    deps.tx(req, async (db, p) => {
      await boardGuard(db, p);
      const id = pathId((req.params as { id: string }).id, 'Relazione');
      boardBody(emptyBody, req.body);
      return boardReportView(db, p, await boardSubmit(db, p, id));
    }),
  );

  app.post('/board/reports/:id/review', async (req) =>
    deps.tx(req, async (db, p) => {
      await boardGuard(db, p);
      const id = pathId((req.params as { id: string }).id, 'Relazione');
      const b = boardBody(reviewBody, req.body);
      return boardReportView(db, p, await boardReview(db, p, id, b));
    }),
  );

  app.post('/board/requests/:id/outcome', async (req) =>
    deps.tx(req, async (db, p) => {
      await boardGuard(db, p);
      const id = pathId((req.params as { id: string }).id, 'Richiesta');
      // qui `outcome` è la scelta di chi decide (decisa o rinviata), non il campo calcolato della richiesta
      const b = boardBody(outcomeBody, req.body, ['outcome']);
      const x = await boardRecordOutcome(db, p, id, { ...b, actions: b.actions?.map((a) => ({ ...a, ownerId: lower(a.ownerId), verifierId: lower(a.verifierId) })) });
      return boardRequestResponse(db, p, x);
    }),
  );

  app.post('/board/reports/:id/approve', async (req) =>
    deps.tx(req, async (db, p) => {
      await boardGuard(db, p);
      const id = pathId((req.params as { id: string }).id, 'Relazione');
      const b = boardBody(approveBody, req.body);
      return boardReportView(db, p, await boardApprove(db, p, id, b));
    }),
  );
}

