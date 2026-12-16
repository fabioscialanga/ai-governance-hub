/**
 * Rotte di «Iniziative e valore» (contratto ini-0.1.0, §8). Presidio `value` spento → 409 MODULE_INACTIVE su tutte.
 * Le regole stanno nel servizio (`domain/initiatives-service.ts`) e nel punto unico (`policy.decideValueAct`,
 * `policy.pickInitiativeAssignee`). Corpi a schema chiuso: campo non previsto → 400 con `details.field`; campo calcolato
 * dal server → 400 con `details.serverOwned: true`. Ogni rifiuto per separazione dei compiti è registrato
 * (`value.segregation_refused`, in una transazione separata: quella della richiesta si annulla).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { Principal } from '../auth/types.js';
import type { Executor } from '../db/client.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, forbidden, validationError } from '../errors.js';
import { parse, pathId, zRationale, zUuid } from '../http/validation.js';
import { requireModule } from '../mvp3/common/access.js';
import { registerCompletionHooks, registerDecisionPrecheck, registerStandaloneHandler } from '../workflow/engine.js';
import { registerTaskVisibility } from '../workflow/task-visibility.js';
import { COST_CATEGORIES, MODULE, ROLE_LABEL, SUBJECT_TYPE, TASK_CATEGORIES, whatHappensNextText } from '../domain/initiatives-rules.js';
import {
  addCapacityCost,
  addInitiativeBenefit,
  addInitiativeCost,
  createInitiative,
  decideInitiativeApproval,
  decideInitiativeReview,
  initiativeAccess,
  loadInitiative,
  patchInitiativeBenefit,
  patchInitiativeDraft,
  putInitiativeZeroReason,
  recordBenefitMeasurement,
  recordBenefitNotMeasured,
  recordInitiativeBaseline,
  refreshInitiatives,
  submitInitiative,
  updateValueSettings,
  valueDbError,
  visibleInitiative,
} from '../domain/initiatives-service.js';
import { initiativeDetail, initiativeSuggestions, initiativesOverview, valueBoardSummary } from '../domain/initiatives-view.js';

/* ------------------------------------------------------------------------------------------------ corpi */

const zDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'data nel formato AAAA-MM-GG')
  .refine((s) => !Number.isNaN(Date.parse(`${s}T12:00:00Z`)) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s, 'data inesistente');
const text = (min: number, max: number) => z.string().trim().min(min, `almeno ${min} caratteri`).max(max, `al massimo ${max} caratteri`);
const money = z.number().finite().min(0, 'un importo non è mai negativo').max(999_999_999_999);
const value = z.number().finite().min(-1e12).max(1e12);
const version = z.number().int().min(1);

const createBody = z
  .object({
    title: text(3, 120),
    objectiveText: text(10, 500),
    processName: text(2, 120),
    origin: z.enum(['planned', 'wizard', 'shadow_ai', 'registry']),
    originRef: zUuid.nullable().optional(),
    systemIds: z.array(zUuid).max(20),
    horizonYears: z.number().int().min(1).max(5).optional(),
  })
  .strict();
const patchBody = z
  .object({
    title: text(3, 120).optional(),
    objectiveText: text(10, 500).optional(),
    withoutAi: text(10, 500).optional(),
    processName: text(2, 120).optional(),
    systemIds: z.array(zUuid).max(20).optional(),
    horizonYears: z.number().int().min(1).max(5).optional(),
    version,
  })
  .strict();
const costShape = {
  category: z.enum(COST_CATEGORIES),
  nature: z.enum(['one_off', 'recurring']),
  kind: z.enum(['planned', 'actual']),
  period: z.string().regex(/^\d{4}(-Q[1-4])?$/, 'periodo nel formato AAAA oppure AAAA-Qn'),
  amountEur: money.optional(),
  internalDays: z.number().finite().gt(0, 'le giornate sono più di zero').max(99999).optional(),
  isEstimate: z.boolean(),
  afterRetirement: z.boolean(),
  source: z.enum(['estimate', 'contract', 'internal_time', 'exit_plan', 'import']),
  note: z.string().trim().max(300).nullable().optional(),
  correctsId: zUuid.nullable().optional(),
  rationale: z.string().trim().min(10, 'la motivazione deve avere almeno 10 caratteri').max(5000).nullable().optional(),
};
const costBody = z.object(costShape).strict();
const zeroBody = z.object({ reason: text(10, 300) }).strict();
const benefitShape = {
  family: z.enum(['operational', 'economic', 'qualitative']),
  metric: text(3, 120),
  unit: text(1, 20),
  definition: text(10, 500),
  direction: z.enum(['decrease', 'increase']),
  targetValue: value,
  comparisonMethod: z.enum(['control_group', 'adjusted_periods', 'expert_estimate']),
  comparisonNote: z.string().trim().max(500).nullable().optional(),
  firstMeasureOn: zDay,
  measuredOnStaff: z.boolean(),
  realisingDecision: z.string().trim().min(10, 'almeno 10 caratteri').max(500).nullable().optional(),
  isPrimary: z.boolean(),
};
const benefitBody = z.object(benefitShape).strict();
const benefitPatch = z.object(benefitShape).partial().strict();
const baselineBody = z.object({ value, period: text(4, 40), source: text(3, 200) }).strict();
const submitBody = z.object({ version }).strict();
const decisionBody = z
  .object({ decision: z.enum(['approve', 'defer', 'reject']), rationale: zRationale, missingElement: z.string().trim().max(300).optional(), deferUntil: zDay.optional() })
  .strict();
const measureBody = z
  .object({
    period: z.string().regex(/^\d{4}-(Q[1-4]|0[1-9]|1[0-2])$/, 'periodo nel formato AAAA-Qn oppure AAAA-MM'),
    measuredOn: zDay,
    observedValue: value,
    comparisonValue: value,
    provenance: z.enum(['fact', 'estimate']),
    uncertaintyLow: value.nullable().optional(),
    uncertaintyHigh: value.nullable().optional(),
    // `person` è letto e respinto con un codice suo (PERSON_LEVEL_NOT_ALLOWED), mai salvato (vincolo anche nel database)
    aggregation: z.string().max(20),
    eligibleCases: z.number().int().min(0).nullable().optional(),
    treatedCases: z.number().int().min(0).nullable().optional(),
    source: text(3, 200),
  })
  .strict();
const notMeasuredBody = z.object({ rationale: zRationale }).strict();
const reviewBody = z
  .object({
    prospectiveAnswer: z.enum(['yes', 'yes_smaller', 'no']),
    outcome: z.enum(['continue', 'correct', 'downsize', 'stop']),
    rationale: zRationale,
    whatChanges: z.string().trim().max(1000).optional(),
    nextMeasureOn: zDay.optional(),
    stopPlan: z.object({ whatStops: text(10, 1000), systemsToConsiderRetiring: z.array(zUuid).max(20), afterStopCostEur: money }).strict().optional(),
  })
  .strict();
const settingsBody = z
  .object({
    internalDayRateEur: z.number().finite().gt(0).max(100000).optional(),
    horizonYears: z.number().int().min(1).max(5).optional(),
    minMonthsBeforeMeasure: z.number().int().min(1).max(36).optional(),
    benefitTolerancePct: z.number().int().min(0).max(30).optional(),
    rationale: zRationale,
  })
  .strict();
const listQuery = z.object({ status: z.enum(['draft', 'awaiting_decision', 'approved', 'in_review', 'stopped', 'rejected']).optional(), systemId: zUuid.optional() }).strict();

/** Campi che calcola il server: inviati dal cliente → 400 `serverOwned` (V-04: l'effetto attribuibile non lo scrive nessuno). */
const SERVER_OWNED = [
  'id', 'code', 'status', 'deferCount', 'packageHash', 'packageFrozenAt', 'nextMeasureOn', 'measureCycle', 'proposedBy', 'createdAt', 'updatedAt',
  'enteredBy', 'rateEur', 'declaredBy', 'baselineRecordedBy', 'baselineRecordedAt', 'attributableEffect', 'pctOfTarget', 'recordedBy', 'decidedBy',
  'decidedAt', 'cycle', 'taskId', 'updatedBy', 'tenantId', 'expectedEffect',
];
function valueBody<T extends z.ZodType>(schema: T, data: unknown, allowServer: string[] = []): z.infer<T> {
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
  const field = path.map(String).join('.') || 'body';
  throw validationError(issue.code === 'unrecognized_keys' ? `Campo non previsto: «${String(path[path.length - 1])}»` : `Richiesta non valida: ${field} — ${issue.message}`, {
    field,
    issues: r.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message })),
  });
}

/* ------------------------------------------------------------------------------------------------ agganci alle attività */

// Le decisioni del presidio si prendono dalla scheda dell'iniziativa (POST /initiatives/:id/decision e /review), dove
// il punto unico applica SoD-INI-1/4. La rotta generica delle attività le rifiuta (nessuna azione ammessa; precheck e
// gestore sono una seconda rete).
const FROM_INITIATIVE = 'Questa decisione si prende dalla scheda dell’iniziativa';
registerDecisionPrecheck('initiative_approval', async () => {
  throw conflict('DECIDE_FROM_OBJECT', FROM_INITIATIVE);
});
registerDecisionPrecheck('initiative_review', async () => {
  throw conflict('DECIDE_FROM_OBJECT', FROM_INITIATIVE);
});
registerStandaloneHandler('initiative_approval', async () => {
  throw conflict('DECIDE_FROM_OBJECT', FROM_INITIATIVE);
});
registerStandaloneHandler('initiative_review', async () => {
  throw conflict('DECIDE_FROM_OBJECT', FROM_INITIATIVE);
});
for (const category of TASK_CATEGORIES) {
  registerCompletionHooks(category, {
    before: async () => {
      throw conflict('COMPLETE_FROM_OBJECT', 'Questa attività si chiude da sola quando fai il lavoro nella scheda dell’iniziativa');
    },
  });
}
registerTaskVisibility({ subjectType: SUBJECT_TYPE }, async (db, p, task) => {
  if (task.assigneeId === p.userId) return true;
  const ini = task.subjectId ? await loadInitiative(db, p.tenantId, task.subjectId) : null;
  return !!ini && (await initiativeAccess(db, p, ini)) !== null;
});

/** Testi «si chiude dall'oggetto» per l'elenco delle attività (da collegare in routes/tasks.ts, CLOSED_BY_OBJECT). */
export const INITIATIVE_CLOSED_BY_OBJECT: Record<string, string> = {
  initiative_approval: 'Questa decisione si prende dalla scheda dell’iniziativa',
  initiative_review: 'Questa decisione si prende dalla scheda dell’iniziativa',
  initiative_baseline: 'Questa attività si chiude da sola quando rilevi il valore di partenza nella scheda dell’iniziativa',
  benefit_measurement: 'Questa attività si chiude da sola quando registri le misure nella scheda dell’iniziativa',
};

/* ------------------------------------------------------------------------------------------------ rotte */

async function ready(db: Executor, p: Principal, o: { refresh?: boolean } = {}) {
  await requireModule(db, p.tenantId, MODULE);
  if (o.refresh) await refreshInitiatives(db, p.tenantId);
}

export async function initiativeRoutes(app: FastifyInstance, deps: AppDeps) {
  /**
   * Atto su un'iniziativa: presidio attivo, atto, errori del database spiegati, rifiuti per separazione dei compiti
   * registrati in una transazione separata.
   */
  const act = async <T>(req: FastifyRequest, entityId: string | null, fn: (db: Executor, p: Principal) => Promise<T>): Promise<T> => {
    try {
      return await deps.tx(req, async (db, p) => {
        await ready(db, p);
        return fn(db, p);
      });
    } catch (e) {
      const mapped = e instanceof AppError ? e : valueDbError(e);
      if (mapped instanceof AppError && mapped.code === 'SEGREGATION_OF_DUTIES' && req.principal) {
        try {
          await deps.tx(req, async (db, p) => {
            await recordEvent(db, p, p.tenantId, {
              action: 'value.segregation_refused',
              entityType: SUBJECT_TYPE,
              entityId,
              summary: `Tentativo respinto per separazione dei compiti: ${mapped.message}`.slice(0, 500),
              after: { code: mapped.code, rule: mapped.details.rule ?? null, partyReason: mapped.details.partyReason ?? null },
            });
          });
        } catch (logErr) {
          req.log.error({ err: logErr }, 'registrazione del tentativo respinto fallita');
        }
      }
      throw mapped ?? e;
    }
  };
  const idOf = (req: FastifyRequest) => pathId((req.params as { id: string }).id, 'Iniziativa');
  const bidOf = (req: FastifyRequest) => {
    const v = (req.params as { bid: string }).bid;
    try {
      return pathId(v, 'Beneficio');
    } catch {
      throw new AppError(404, 'NOT_FOUND', 'Beneficio non trovato');
    }
  };
  const detailOf = async (db: Executor, p: Principal, id: string) => {
    const { ini, access } = await visibleInitiative(db, p, id);
    return initiativeDetail(db, p, ini, access);
  };

  // ---- letture
  app.get('/initiatives', async (req) => {
    const q = valueBody(listQuery, req.query ?? {});
    return deps.tx(req, async (db, p) => {
      await ready(db, p, { refresh: true });
      return initiativesOverview(db, p, q);
    });
  });
  app.get('/initiatives/suggestions', async (req) =>
    deps.tx(req, async (db, p) => {
      await ready(db, p);
      return initiativeSuggestions(db, p);
    }),
  );
  app.get('/initiatives/:id', async (req) => {
    const id = idOf(req);
    return deps.tx(req, async (db, p) => {
      await ready(db, p, { refresh: true });
      return detailOf(db, p, id);
    });
  });
  app.get('/value/board-summary', async (req) =>
    deps.tx(req, async (db, p) => {
      if (!['caio', 'compliance', 'board', 'auditor'].includes(p.role)) throw forbidden('La sintesi per il vertice la leggono il CAIO, Compliance, il vertice e l’auditor');
      await ready(db, p);
      return valueBoardSummary(db, p.tenantId);
    }),
  );

  // ---- scritture
  app.post('/initiatives', async (req, reply) => {
    const b = valueBody(createBody, req.body);
    const out = await act(req, null, async (db, p) => {
      const ini = await createInitiative(db, p, b);
      return detailOf(db, p, ini.id);
    });
    return reply.status(201).send(out);
  });
  app.patch('/initiatives/:id', async (req) => {
    const id = idOf(req);
    const b = valueBody(patchBody, req.body, ['version']);
    return act(req, id, async (db, p) => (await patchInitiativeDraft(db, p, id, b), detailOf(db, p, id)));
  });
  app.post('/initiatives/:id/costs', async (req, reply) => {
    const id = idOf(req);
    const b = valueBody(costBody, req.body);
    const out = await act(req, id, async (db, p) => {
      const c = await addInitiativeCost(db, p, id, b);
      const d = await detailOf(db, p, id);
      return d.costs.rows?.find((r) => r.id === c.id) ?? { id: c.id, amountEur: c.amountEur };
    });
    return reply.status(201).send(out);
  });
  app.put('/initiatives/:id/zero-reasons/:category', async (req) => {
    const id = idOf(req);
    const category = String((req.params as { category: string }).category ?? '');
    if (!(COST_CATEGORIES as readonly string[]).includes(category)) throw validationError('Voce di costo fuori elenco', { field: 'category', allowed: COST_CATEGORIES });
    const b = valueBody(zeroBody, req.body);
    return act(req, id, async (db, p) => (await putInitiativeZeroReason(db, p, id, category as (typeof COST_CATEGORIES)[number], b.reason), detailOf(db, p, id)));
  });
  app.post('/value/capacity-costs', async (req, reply) => {
    const b = valueBody(costBody, req.body);
    const out = await act(req, null, async (db, p) => {
      const c = await addCapacityCost(db, p, b);
      return { id: c.id, category: c.category, kind: c.kind, period: c.period, amountEur: c.amountEur, internalDays: c.internalDays, rateEur: c.rateEur, correctsId: c.correctsId, createdAt: c.createdAt };
    });
    return reply.status(201).send(out);
  });
  app.post('/initiatives/:id/benefits', async (req, reply) => {
    const id = idOf(req);
    const b = valueBody(benefitBody, req.body);
    const out = await act(req, id, async (db, p) => {
      const ben = await addInitiativeBenefit(db, p, id, b);
      return (await detailOf(db, p, id)).benefits.find((x) => x.id === ben.id);
    });
    return reply.status(201).send(out);
  });
  app.patch('/initiatives/:id/benefits/:bid', async (req) => {
    const id = idOf(req);
    const bid = bidOf(req);
    const b = valueBody(benefitPatch, req.body);
    return act(req, id, async (db, p) => (await patchInitiativeBenefit(db, p, id, bid, b), (await detailOf(db, p, id)).benefits.find((x) => x.id === bid)));
  });
  app.post('/initiatives/:id/benefits/:bid/baseline', async (req) => {
    const id = idOf(req);
    const bid = bidOf(req);
    const b = valueBody(baselineBody, req.body);
    return act(req, id, async (db, p) => (await recordInitiativeBaseline(db, p, id, bid, b), (await detailOf(db, p, id)).benefits.find((x) => x.id === bid)));
  });
  app.post('/initiatives/:id/submit', async (req, reply) => {
    const id = idOf(req);
    const b = valueBody(submitBody, req.body, ['version']);
    const out = await act(req, id, async (db, p) => {
      const r = await submitInitiative(db, p, id, b.version);
      return {
        status: 'awaiting_decision' as const,
        taskId: r.taskId,
        deciderName: r.decider.name,
        deciderRoleLabel: ROLE_LABEL[r.decider.role] ?? r.decider.role,
        whatHappensNext: whatHappensNextText({ status: 'awaiting_decision', deciderName: r.decider.name, deciderRole: r.decider.role, dueDate: r.dueDate }),
      };
    });
    return reply.status(202).send(out);
  });
  app.post('/initiatives/:id/decision', async (req) => {
    const id = idOf(req);
    const b = valueBody(decisionBody, req.body);
    return act(req, id, async (db, p) => {
      const r = await decideInitiativeApproval(db, p, id, b);
      const d = await detailOf(db, p, id);
      return { status: r.status, packageHash: r.packageHash, deferCount: r.deferCount, whatHappensNext: d.whatHappensNext };
    });
  });
  app.post('/initiatives/:id/benefits/:bid/measurements', async (req, reply) => {
    const id = idOf(req);
    const bid = bidOf(req);
    const b = valueBody(measureBody, req.body);
    const out = await act(req, id, async (db, p) => {
      const r = await recordBenefitMeasurement(db, p, id, bid, b);
      const ben = (await detailOf(db, p, id)).benefits.find((x) => x.id === bid);
      const m = ben?.measurements.find((x) => x.id === r.measurement.id) ?? null;
      return { measurement: m, attributableEffect: r.measurement.attributableEffect, pctOfTarget: r.pctOfTarget, status: m?.status ?? null, reviewOpened: !!r.reviewTaskId };
    });
    return reply.status(201).send(out);
  });
  app.post('/initiatives/:id/benefits/:bid/not-measured', async (req, reply) => {
    const id = idOf(req);
    const bid = bidOf(req);
    const b = valueBody(notMeasuredBody, req.body);
    const out = await act(req, id, async (db, p) => {
      const r = await recordBenefitNotMeasured(db, p, id, bid, b.rationale);
      const ben = (await detailOf(db, p, id)).benefits.find((x) => x.id === bid);
      return { measurement: ben?.measurements.find((x) => x.id === r.measurement.id) ?? null, status: 'not_measured' as const, reviewOpened: !!r.reviewTaskId };
    });
    return reply.status(201).send(out);
  });
  app.post('/initiatives/:id/review', async (req) => {
    const id = idOf(req);
    // nel riesame la data della prossima misura la sceglie chi decide (correggi o ridimensiona)
    const b = valueBody(reviewBody, req.body, ['nextMeasureOn']);
    return act(req, id, async (db, p) => {
      const r = await decideInitiativeReview(db, p, id, b);
      const d = await detailOf(db, p, id);
      return { status: r.status, nextMeasureOn: r.nextMeasureOn, whatHappensNext: d.whatHappensNext };
    });
  });
  app.put('/value/settings', async (req) => {
    const b = valueBody(settingsBody, req.body);
    return act(req, null, async (db, p) => updateValueSettings(db, p, b));
  });
}
