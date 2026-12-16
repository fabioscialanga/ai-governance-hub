/**
 * Rotte di «Cultura e adesione» (contratto cul-0.1.0). Presidio `culture` spento → 409 MODULE_INACTIVE su tutte; le rotte
 * `/culture/surveys*` rispondono 409 MODULE_INACTIVE `{ module: 'culture', feature: 'survey_import' }` finché il
 * caricamento dei risultati non è acceso (dopo la validazione del DPO). Le regole stanno nel servizio
 * (`domain/culture-service.ts`) e nel punto unico (`policy.decideCultureAct`).
 *
 * Anonimato: le rotte dell'autore (invio, rinvio, ritiro, «le mie esperienze») non scrivono log di richiesta
 * (`logLevel: 'silent'`); si registra solo esito e durata, senza utente, indirizzo o percorso. Nessuna fa partire il
 * rilascio del giorno (lo fanno solo le letture e gli atti di chi gestisce). I rifiuti del controllo NON passano da
 * `withDenialAudit` (registrerebbe chi è stato escluso, cioè un legame con l'autore).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { Principal } from '../auth/types.js';
import type { Executor } from '../db/client.js';
import { AppError, conflict, validationError } from '../errors.js';
import { parse, pathId, zRationale, zUuid } from '../http/validation.js';
import { requireModule } from '../mvp3/common/access.js';
import { registerCompletionHooks, registerStandaloneHandler } from '../workflow/engine.js';
import { registerTaskVisibility } from '../workflow/task-visibility.js';
import { withDenialAudit } from './denials.js';
import { MODULE, OUTCOMES, SURVEY_MAX_BYTES } from '../domain/culture-rules.js';
import {
  CULTURE_TASK_CATEGORIES,
  checkExperience,
  confirmSurveyImport,
  cultureOverview,
  cultureSettingsView,
  disableSurveyImport,
  discardSurvey,
  experienceChecks,
  importSurvey,
  listExperiences,
  myExperiences,
  publishSurvey,
  questionLibrary,
  refreshCulture,
  requestSurveyImport,
  requireSurveyFeature,
  resubmitExperience,
  submitExperience,
  withdrawExperience,
} from '../domain/culture-service.js';

/** Testo libero dell'esperienza: si salva e si restituisce IDENTICO (nessuna pulizia); i limiti valgono sul testo senza spazi ai bordi. */
const story = (min: number, max: number, what: string) =>
  z
    .string()
    .max(max, `${what}: al massimo ${max} caratteri`)
    .refine((s) => s.trim().length >= min, `${what}: almeno ${min} caratteri`);
const experienceFields = {
  title: story(5, 100, 'il titolo'),
  activity: story(10, 600, 'che cosa dovevi fare'),
  whatWasDone: story(10, 1500, 'che cosa hai fatto con lo strumento'),
  outcome: z.enum(OUTCOMES),
  advice: story(10, 600, 'che cosa consiglieresti'),
  systemId: zUuid.nullable().optional(),
  toolName: z.string().max(80).refine((s) => s.trim().length >= 2, 'il nome dello strumento: da 2 a 80 caratteri').nullable().optional(),
  authorVisible: z.boolean(),
  writtenOnBehalf: z.boolean(),
  noConfidentialDeclared: z.literal(true, { error: 'conferma che non ci sono dati riservati' }),
};
const toolRequired = (b: { systemId?: string | null; toolName?: string | null }, ctx: z.RefinementCtx) => {
  if (!b.systemId && !b.toolName) ctx.addIssue({ code: 'custom', path: ['systemId'], message: 'scegli lo strumento dall’elenco o scrivi come si chiama' });
};
const experienceBody = z.object(experienceFields).strict().superRefine(toolRequired);
const resubmitBody = z
  .object({ ...experienceFields, version: z.number().int().min(1) })
  .strict()
  .superRefine(toolRequired);
/** Campi del racconto: chi controlla non li manda mai (SoD-CUL-3). */
const STORY_KEYS = ['title', 'activity', 'whatWasDone', 'what_was_done', 'outcome', 'advice', 'text', 'body', 'story', 'toolName', 'systemId', 'content'];
const checkBody = z
  .object({ decision: z.enum(['publish', 'return']), note: z.string().max(500).nullable().optional() })
  .strict()
  .superRefine((b, ctx) => {
    if (b.decision === 'return' && (!b.note || b.note.trim().length < 10)) ctx.addIssue({ code: 'custom', path: ['note'], message: 'scrivi perché la restituisci (da 10 a 500 caratteri): solo dati personali, riservati o un problema di legge' });
  });
const listQuery = z.object({ systemId: zUuid.optional(), outcome: z.enum(OUTCOMES).optional(), cursor: z.string().regex(/^\d{1,6}$/).optional() }).strict();
const overviewQuery = z.object({ period: z.string().regex(/^\d{4}-S[12]$/, 'semestre nel formato AAAA-S1 o AAAA-S2').optional() }).strict();
const rationaleBody = z.object({ rationale: zRationale }).strict();
const confirmBody = z.object({ decision: z.enum(['approve', 'reject']), rationale: zRationale }).strict();
const surveyFields = z.object({ period: z.string().regex(/^\d{4}-S[12]$/, 'semestre nel formato AAAA-S1 o AAAA-S2'), questionSetVersion: z.string().min(1).max(40) }).strict();
const replaceFields = surveyFields.extend({ rationale: zRationale }).strict();

/** Chi gestisce fa partire il lavoro in sospeso (rilascio del giorno, ritiri, pulizia). Mai le rotte dell'autore. */
const MANAGERS = new Set(['caio', 'compliance', 'hr', 'auditor', 'board']);
async function ready(db: Executor, p: Principal, o: { refresh?: boolean } = {}) {
  await requireModule(db, p.tenantId, MODULE);
  if (o.refresh !== false && MANAGERS.has(p.role)) await refreshCulture(db, p.tenantId);
}

// Le attività del presidio si chiudono dalla pagina (esperienze, risultati, impostazioni)
for (const category of CULTURE_TASK_CATEGORIES) {
  registerCompletionHooks(category, {
    before: async () => {
      throw conflict('COMPLETE_FROM_OBJECT', 'Questa attività si chiude da sola quando fai il lavoro nella pagina «Esperienze d’uso» o «Cultura e adesione»');
    },
  });
  // solo chi l'ha ricevuta (il controllo di un'esperienza non si mostra ad altri: nessun indizio sull'autore)
  registerTaskVisibility({ category }, async (_db, p, task) => task.assigneeId === p.userId);
}
registerStandaloneHandler('experience_check', async () => {
  throw conflict('DECIDE_FROM_OBJECT', 'Le esperienze si controllano dalla pagina «Esperienze d’uso»');
});

async function readMultipart(req: FastifyRequest): Promise<{ fields: Record<string, string>; file: { buffer: Buffer; filename: string } }> {
  if (!req.isMultipart()) throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Serve una richiesta multipart/form-data con un file');
  const fields: Record<string, string> = {};
  let file: { buffer: Buffer; filename: string } | null = null;
  for await (const part of req.parts()) {
    if (part.type === 'file') {
      if (part.fieldname !== 'file' || file) {
        await part.toBuffer().catch(() => undefined);
        throw validationError('È ammesso un solo file nel campo "file"');
      }
      let buffer: Buffer;
      try {
        buffer = await part.toBuffer();
      } catch {
        throw new AppError(413, 'FILE_TOO_LARGE', `Il file è troppo grande: al massimo ${SURVEY_MAX_BYTES / 1024} KB. Non è stato salvato nulla.`, { maxBytes: SURVEY_MAX_BYTES });
      }
      file = { buffer, filename: part.filename };
    } else {
      if (typeof part.value !== 'string') throw validationError('Campo non valido');
      fields[part.fieldname] = part.value;
    }
  }
  if (!file) throw validationError('File mancante (campo "file")', { field: 'file' });
  return { fields, file };
}

export async function cultureRoutes(app: FastifyInstance, deps: AppDeps) {
  /** Esito e durata, senza utente, indirizzo né percorso (rotte dell'autore). */
  const quiet = (what: string, started: number, status: number) => app.log.info({ culture: what, status, ms: Date.now() - started }, 'esperienze d’uso');
  const silent = async <T>(what: string, ok: number, fn: () => Promise<T>): Promise<T> => {
    const started = Date.now();
    try {
      const out = await fn();
      quiet(what, started, ok);
      return out;
    } catch (e) {
      quiet(what, started, (e as { status?: number }).status ?? 500);
      throw e;
    }
  };

  /* ---------------------------------------------------------------------------------------------- esperienze */

  app.get('/experiences', async (req) => {
    const q = parse(listQuery, req.query ?? {});
    return deps.tx(req, async (db, p) => (await ready(db, p), listExperiences(db, p, q)));
  });

  app.post('/experiences', { logLevel: 'silent' }, async (req, reply) =>
    silent('submit', 201, async () => {
      const b = parse(experienceBody, req.body);
      const out = await deps.tx(req, async (db, p) => (await ready(db, p, { refresh: false }), submitExperience(db, p, b)));
      return reply.status(201).send(out);
    }),
  );

  app.get('/me/experiences', { logLevel: 'silent' }, async (req) => silent('mine', 200, () => deps.tx(req, async (db, p) => (await ready(db, p, { refresh: false }), myExperiences(db, p)))));

  app.put('/experiences/:id', { logLevel: 'silent' }, async (req) =>
    silent('resubmit', 200, async () => {
      const id = pathId((req.params as { id: string }).id, 'Esperienza');
      const b = parse(resubmitBody, req.body);
      return deps.tx(req, async (db, p) => (await ready(db, p, { refresh: false }), resubmitExperience(db, p, id, b)));
    }),
  );

  app.post('/experiences/:id/withdraw', { logLevel: 'silent' }, async (req) =>
    silent('withdraw', 200, async () => {
      const id = pathId((req.params as { id: string }).id, 'Esperienza');
      parse(z.object({}).strict(), req.body ?? {});
      return deps.tx(req, async (db, p) => (await ready(db, p, { refresh: false }), withdrawExperience(db, p, id)));
    }),
  );

  app.get('/culture/experience-checks', async (req) => deps.tx(req, async (db, p) => (await ready(db, p), experienceChecks(db, p))));

  app.post('/experiences/:id/check', async (req) => {
    const id = pathId((req.params as { id: string }).id, 'Esperienza');
    const raw = (req.body ?? {}) as Record<string, unknown>;
    // SoD-CUL-3: chi controlla non modifica il racconto (né lo «ripulisce»)
    const story = raw && typeof raw === 'object' ? Object.keys(raw).filter((k) => STORY_KEYS.includes(k)) : [];
    if (story.length) {
      throw new AppError(400, 'EXPERIENCE_TEXT_NOT_EDITABLE', 'Chi controlla non modifica il racconto: pubblicalo com’è o restituiscilo all’autore con una nota.', { rule: 'SoD-CUL-3', fields: story });
    }
    const b = parse(checkBody, raw);
    return deps.tx(req, async (db, p) => (await ready(db, p), checkExperience(db, p, id, b)));
  });

  /* -------------------------------------------------------------------------------------------- questionario */

  app.get('/culture/question-library', async (req) => deps.tx(req, async (db, p) => (await ready(db, p, { refresh: false }), questionLibrary())));

  app.get('/culture/overview', async (req) => {
    const q = parse(overviewQuery, req.query ?? {});
    return deps.tx(req, async (db, p) => (await ready(db, p), cultureOverview(db, p, q)));
  });

  app.get('/culture/settings', async (req) => deps.tx(req, async (db, p) => (await ready(db, p, { refresh: false }), cultureSettingsView(db, p))));
  app.post('/culture/settings/survey-import/request', async (req) => {
    const b = parse(rationaleBody, req.body);
    return deps.tx(req, async (db, p) => (await ready(db, p), requestSurveyImport(db, p, b)));
  });
  app.post('/culture/settings/survey-import/confirm', async (req) => {
    const b = parse(confirmBody, req.body);
    return withDenialAudit(deps, req, { type: 'culture_settings', id: null as unknown as string }, () => deps.tx(req, async (db, p) => (await ready(db, p), confirmSurveyImport(db, p, b))));
  });
  app.post('/culture/settings/survey-import/disable', async (req) => {
    const b = parse(rationaleBody, req.body);
    return deps.tx(req, async (db, p) => (await ready(db, p), disableSurveyImport(db, p, b)));
  });

  /** Interruttore spento → 409 prima di leggere il file (nessun byte elaborato). */
  const surveyGate = (req: FastifyRequest) => deps.tx(req, async (db, p) => requireSurveyFeature(db, p.tenantId));

  app.post('/culture/surveys/import', async (req, reply) => {
    await surveyGate(req);
    const { fields, file } = await readMultipart(req);
    const f = parse(surveyFields, fields);
    const out = await deps.tx(req, async (db, p) => (await ready(db, p), importSurvey(db, p, { period: f.period, questionSetVersion: f.questionSetVersion, file })));
    return reply.status(201).send(out);
  });

  app.post('/culture/surveys/:id/replace', async (req, reply) => {
    const id = pathId((req.params as { id: string }).id, 'Risultati');
    await surveyGate(req);
    const { fields, file } = await readMultipart(req);
    const f = parse(replaceFields, fields);
    const out = await deps.tx(req, async (db, p) => (await ready(db, p), importSurvey(db, p, { period: f.period, questionSetVersion: f.questionSetVersion, file, replace: { id, rationale: f.rationale } })));
    return reply.status(201).send(out);
  });

  app.post('/culture/surveys/:id/publish', async (req) => {
    const id = pathId((req.params as { id: string }).id, 'Risultati');
    parse(z.object({}).strict(), req.body ?? {});
    return withDenialAudit(deps, req, { type: 'culture_survey', id }, () => deps.tx(req, async (db, p) => (await ready(db, p), publishSurvey(db, p, id))));
  });

  app.post('/culture/surveys/:id/discard', async (req) => {
    const id = pathId((req.params as { id: string }).id, 'Risultati');
    const b = parse(rationaleBody, req.body);
    return deps.tx(req, async (db, p) => (await ready(db, p), discardSurvey(db, p, id, b)));
  });
}
