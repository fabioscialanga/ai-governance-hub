/**
 * Rotte di «Usi non autorizzati» (contratto shadow-0.1.0, SH.5). Presidio `shadow_ai` spento → 409 MODULE_INACTIVE su
 * tutte. Le regole stanno nel servizio (`domain/shadow-service.ts`) e nel punto unico (`policy.decideShadowAct`).
 *
 * Anonimato: la rotta della segnalazione e quella dello stato non scrivono log di richiesta (`logLevel: 'silent'`); si
 * registra solo esito e durata, senza utente, indirizzo o percorso. Nessuna delle due fa partire il rilascio del
 * giorno (lo fanno solo le letture e gli atti di chi gestisce i casi).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { Principal } from '../auth/types.js';
import type { Executor } from '../db/client.js';
import { conflict } from '../errors.js';
import { parse, pathId, zRationale, zUuid } from '../http/validation.js';
import { requireModule } from '../mvp3/common/access.js';
import { registerCompletionHooks } from '../workflow/engine.js';
import { registerTaskVisibility } from '../workflow/task-visibility.js';
import { withDenialAudit } from './denials.js';
import { CATEGORIES, DATA_KEYS, MEASURES, MODULE, OUTCOMES, OUTPUT_KEYS, USERS_KEYS } from '../domain/shadow-rules.js';
import {
  answerNeed,
  approveCatalogEntry,
  assessPlane,
  canSeeCase,
  closeCase,
  decideBlock,
  describeNeed,
  importTechnical,
  linkRegularisation,
  loadCase,
  orgUnits,
  proposeCatalogEntry,
  refreshTenant,
  reportStatus,
  resolveCase,
  saveContainment,
  saveRisk,
  signSource,
  submitReport,
  visibleCase,
} from '../domain/shadow-service.js';
import { authorisedTools, caseDetail, overview } from '../domain/shadow-view.js';

const tri = z.enum(['no', 'yes', 'unclear']).nullable();
const version = z.number().int().min(1);
const text = (min: number, max: number) => z.string().trim().min(min).max(max);

const reportBody = z
  .object({
    kind: z.enum(['use', 'need']),
    anonymous: z.boolean(),
    toolName: text(2, 120).optional(),
    toolUrlDomain: z.string().trim().regex(/^[a-z0-9.-]{3,120}$/i, 'indica solo il dominio (es. esempio.com)').nullable().optional(),
    orgUnitId: zUuid,
    whatWasEntered: z.array(z.enum(DATA_KEYS)).min(1).max(8).optional(),
    outputsUsedFor: z.array(z.enum(OUTPUT_KEYS)).min(1).max(5).optional(),
    usersEstimateBand: z.enum(USERS_KEYS).optional(),
    needHint: z.string().trim().max(500).nullable().optional(),
    fromExpenses: z.literal(true).optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.kind === 'use') {
      if (!b.toolName) ctx.addIssue({ code: 'custom', path: ['toolName'], message: 'scrivi come si chiama lo strumento (da 2 a 120 caratteri)' });
      if (!b.whatWasEntered) ctx.addIssue({ code: 'custom', path: ['whatWasEntered'], message: 'scegli che cosa ci si inserisce' });
      if (!b.outputsUsedFor) ctx.addIssue({ code: 'custom', path: ['outputsUsedFor'], message: 'scegli che cosa si fa con le risposte' });
      if (!b.usersEstimateBand) ctx.addIssue({ code: 'custom', path: ['usersEstimateBand'], message: 'scegli quante persone lo usano, più o meno' });
    } else {
      if (!b.needHint || b.needHint.length < 10) ctx.addIssue({ code: 'custom', path: ['needHint'], message: 'racconta che cosa ti serve (da 10 a 500 caratteri)' });
      if (b.whatWasEntered || b.outputsUsedFor || b.usersEstimateBand) ctx.addIssue({ code: 'custom', path: ['whatWasEntered'], message: 'per un bisogno non servono queste risposte' });
    }
  });
// strict: un campo nominativo (userId, email, ip, name…) è rifiutato con 400 e nessun dato salvato
const technicalBody = z
  .object({
    toolName: text(2, 120),
    toolUrlDomain: z.string().trim().regex(/^[a-z0-9.-]{3,120}$/i).nullable().optional(),
    period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'periodo nel formato AAAA-MM'),
    countsByOrgUnit: z.array(z.object({ orgUnitId: zUuid, distinctUsersBand: z.enum(USERS_KEYS) }).strict()).min(1).max(50),
  })
  .strict();
const sourceBody = z.object({ outcome: z.enum(['cleared', 'not_cleared']), rationale: zRationale, version }).strict();
const riskBody = z
  .object({
    orgUnitId: zUuid,
    dataInvolved: z.array(z.enum(DATA_KEYS)).max(8),
    outputsUsedFor: z.array(z.enum(OUTPUT_KEYS)).max(5),
    vendorLocation: z.enum(['eu', 'non_eu', 'unknown']).nullable(),
    specificRisk: z.enum(['high', 'medium', 'low']).nullable(),
    noMarginChecks: z.object({ prohibitedPractice: tri, highRiskWithRiskInUse: tri }).strict(),
    protectionPlanes: z.object({ personalData: tri.optional(), tradeSecret: tri.optional(), patentability: tri.optional() }).strict(),
    areaRationale: z.string().trim().max(1000).nullable().optional(),
    complete: z.boolean(),
    version,
  })
  .strict();
const containmentBody = z
  .object({
    measure: z.enum(MEASURES),
    note: text(10, 1000),
    blockCondition: z.enum(['risk_not_tolerable', 'alternative_available']).nullable().optional(),
    blockRationale: z.string().trim().max(2000).nullable().optional(),
    alternativeSystemId: zUuid.nullable().optional(),
    complete: z.boolean(),
    version,
  })
  .strict();
const blockBody = z.object({ decision: z.enum(['approve', 'reject']), rationale: zRationale, version }).strict();
const planeBody = z.object({ outcome: z.string().trim().min(2).max(40), rationale: zRationale, version }).strict();
const needBody = z
  .object({ activity: z.string().trim().max(1000), frequency: z.string().trim().max(200), expectedBenefit: z.string().trim().max(1000), hrConsulted: z.boolean().optional(), complete: z.boolean(), version })
  .strict();
const resolutionBody = z
  .object({
    action: z.enum(['decide', 'return_to_need']),
    outcome: z.enum(OUTCOMES).optional(),
    rationale: zRationale,
    conditions: z.array(z.string().trim().max(500)).max(10).optional(),
    alternativeSystemId: zUuid.nullable().optional(),
    trialEndsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    needCoveredHow: z.string().trim().max(1000).nullable().optional(),
    version,
  })
  .strict();
const regularisationBody = z.object({ systemId: zUuid, version }).strict();
const closeBody = z.object({ rationale: zRationale, version }).strict();
const answerBody = z.object({ answer: z.enum(['project_started', 'alternative', 'not_now']), systemId: zUuid.nullable().optional(), rationale: zRationale }).strict();
const catalogBody = z
  .object({
    allowedUses: text(10, 1000),
    allowedData: z.array(z.enum(DATA_KEYS)).max(8),
    cautions: z.string().trim().max(1000),
    howToAccess: z.string().trim().max(1000),
    recommendedFor: z.array(z.object({ orgUnitName: text(2, 120), insteadOf: text(2, 120) }).strict()).max(20).optional(),
  })
  .strict();
const approveBody = z.object({ rationale: z.string().trim().max(1000).nullable().optional() }).strict();

/** Chi gestisce i casi fa partire il lavoro in sospeso (rilascio del giorno, osservazione, riassegnazioni). */
const MANAGERS = new Set(['caio', 'compliance', 'security', 'auditor', 'hr', 'board']);
async function ready(db: Executor, p: Principal, o: { refresh?: boolean } = {}) {
  await requireModule(db, p.tenantId, MODULE);
  if (o.refresh !== false && MANAGERS.has(p.role)) await refreshTenant(db, p.tenantId);
}

// Le attività del presidio si chiudono dalla pagina del caso (come Fornitori e Verifiche), tranne la popolazione da formare
for (const category of CATEGORIES.filter((c) => c !== 'shadow_ai_population')) {
  registerCompletionHooks(category, {
    before: async () => {
      throw conflict('COMPLETE_FROM_OBJECT', 'Questa attività si chiude da sola quando fai il lavoro nella pagina del caso');
    },
  });
}
registerTaskVisibility({ subjectType: 'shadow_ai_case' }, async (db, p, task) => {
  if (task.assigneeId === p.userId) return true;
  const c = task.subjectId ? await loadCase(db, p.tenantId, task.subjectId) : null;
  return !!c && (await canSeeCase(db, p, c, await orgUnits(db, p.tenantId))) === true;
});
registerTaskVisibility({ subjectType: 'shadow_ai_need' }, async (_db, p, task) => task.assigneeId === p.userId || p.role === 'caio');

export async function shadowRoutes(app: FastifyInstance, deps: AppDeps) {
  const caseEntity = (req: FastifyRequest) => ({ type: 'shadow_ai_case', id: pathId((req.params as { id: string }).id, 'Caso') });
  /** Esito e durata, senza utente, indirizzo né percorso (rotte di segnalazione). */
  const quiet = (what: string, started: number, status: number) => app.log.info({ shadow: what, status, ms: Date.now() - started }, 'usi non autorizzati');

  app.get('/shadow-ai', async (req) => deps.tx(req, async (db, p) => (await ready(db, p), overview(db, p))));

  app.get('/shadow-ai/org-units', async (req) =>
    deps.tx(req, async (db, p) => {
      await ready(db, p, { refresh: false });
      // mai il responsabile
      return (await orgUnits(db, p.tenantId)).filter((u) => u.active).map((u) => ({ id: u.id, name: u.name }));
    }),
  );

  app.post('/shadow-ai/reports', { logLevel: 'silent' }, async (req, reply) => {
    const started = Date.now();
    try {
      const b = parse(reportBody, req.body);
      const out = await deps.tx(req, async (db, p) => {
        await ready(db, p, { refresh: false });
        return submitReport(db, p, b);
      });
      quiet('report', started, 201);
      return reply.status(201).send(out);
    } catch (e) {
      quiet('report', started, (e as { status?: number }).status ?? 500);
      throw e;
    }
  });

  app.get('/shadow-ai/reports/status/:code', { logLevel: 'silent' }, async (req) => {
    const started = Date.now();
    try {
      const code = String((req.params as { code: string }).code ?? '').slice(0, 80);
      const out = await deps.tx(req, async (db, p) => {
        await ready(db, p, { refresh: false });
        return reportStatus(db, p, code);
      });
      quiet('status', started, 200);
      return out;
    } catch (e) {
      quiet('status', started, (e as { status?: number }).status ?? 500);
      throw e;
    }
  });

  app.post('/shadow-ai/reports/technical', async (req, reply) => {
    const b = parse(technicalBody, req.body);
    const out = await deps.tx(req, async (db, p) => {
      await ready(db, p);
      return importTechnical(db, p, b);
    });
    return reply.status(201).send(out);
  });

  app.get('/shadow-ai/cases/:id', async (req) =>
    deps.tx(req, async (db, p) => {
      await ready(db, p);
      const { c } = await visibleCase(db, p, pathId((req.params as { id: string }).id, 'Caso'));
      return caseDetail(db, p, c);
    }),
  );

  /** Scrittura su un caso: presidio attivo, lavoro in sospeso, atto, poi la vista aggiornata. */
  const write = <T>(req: FastifyRequest, schema: z.ZodType<T>, fn: (db: Executor, p: Principal, id: string, b: T) => Promise<unknown>) => {
    const ent = caseEntity(req);
    const b = parse(schema, req.body);
    return withDenialAudit(deps, req, ent, () =>
      deps.tx(req, async (db, p) => {
        await ready(db, p);
        await fn(db, p, ent.id, b);
        const { c } = await visibleCase(db, p, ent.id);
        return caseDetail(db, p, c);
      }),
    );
  };

  app.post('/shadow-ai/cases/:id/source-check', async (req) => write(req, sourceBody, signSource));
  app.put('/shadow-ai/cases/:id/risk', async (req) => write(req, riskBody, saveRisk));
  app.put('/shadow-ai/cases/:id/containment', async (req) => write(req, containmentBody, saveContainment));
  app.post('/shadow-ai/cases/:id/block-decision', async (req) => write(req, blockBody, decideBlock));
  app.post('/shadow-ai/cases/:id/planes/:plane', async (req) => {
    const plane = String((req.params as { plane: string }).plane ?? '').slice(0, 40);
    return write(req, planeBody, (db, p, id, b) => assessPlane(db, p, id, plane, b));
  });
  app.put('/shadow-ai/cases/:id/need', async (req) => write(req, needBody, describeNeed));
  app.post('/shadow-ai/cases/:id/resolution', async (req) => write(req, resolutionBody, resolveCase));
  app.post('/shadow-ai/cases/:id/regularisation', async (req) => write(req, regularisationBody, linkRegularisation));
  app.post('/shadow-ai/cases/:id/close', async (req) => write(req, closeBody, closeCase));

  app.post('/shadow-ai/needs/:id/answer', async (req) => {
    const id = pathId((req.params as { id: string }).id, 'Bisogno');
    const b = parse(answerBody, req.body);
    return withDenialAudit(deps, req, { type: 'shadow_ai_need', id }, () =>
      deps.tx(req, async (db, p) => {
        await ready(db, p);
        return answerNeed(db, p, id, b);
      }),
    );
  });

  app.get('/authorised-tools', async (req) => deps.tx(req, async (db, p) => (await ready(db, p, { refresh: false }), authorisedTools(db, p))));

  app.patch('/systems/:id/catalog-entry', async (req) => {
    const id = pathId((req.params as { id: string }).id, 'Impiego');
    const b = parse(catalogBody, req.body);
    return withDenialAudit(deps, req, { type: 'ai_system', id }, () =>
      deps.tx(req, async (db, p) => {
        await ready(db, p, { refresh: false });
        return proposeCatalogEntry(db, p, id, b);
      }),
    );
  });
  app.post('/systems/:id/catalog-entry/approve', async (req) => {
    const id = pathId((req.params as { id: string }).id, 'Impiego');
    const b = parse(approveBody, req.body ?? {});
    return withDenialAudit(deps, req, { type: 'ai_system', id }, () =>
      deps.tx(req, async (db, p) => {
        await ready(db, p, { refresh: false });
        return approveCatalogEntry(db, p, id, b);
      }),
    );
  });
}
