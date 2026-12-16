/**
 * Rotte del «Confronto» (contratto `docs/contratto-api-confronto.md`, conf-0.1.0). Solo confronto interno: nessuna
 * richiesta di rete verso l'esterno, ogni lettura filtrata per organizzazione (RLS). Corpi e parametri a schema chiuso:
 * un campo non previsto → 400 con `details.field`; un campo calcolato dal server → 400 con `details.serverOwned: true`.
 * Le regole stanno nel servizio (`domain/comparison*.ts`) e nel punto unico (`policy.ts`, `decideComparisonAct`).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import { AppError, validationError } from '../errors.js';
import { parse, pathId } from '../http/validation.js';
import { recordEvent } from '../audit/audit.js';
import { comparisonGroupView, comparisonView } from '../domain/comparison.js';
import { comparisonGuard, decideComparisonReference, setComparisonReference, withdrawComparisonReference } from '../domain/comparison-service.js';
import { DEFAULT_PERIODS, GROUP_KEYS, INDICATOR_KEYS, MAX_PERIODS, type GroupBy } from '../domain/comparison-texts.js';
import { withDenialAudit } from './denials.js';

/** Campi che decide il server: mandati dal cliente → 400 `serverOwned`. */
const SERVER_OWNED = ['status', 'lowers', 'baseId', 'baseValue', 'proposedBy', 'decidedBy', 'decidedAt', 'taskId', 'supersededBy', 'createdAt', 'id', 'tenantId', 'action'];

const rationale = z.string().trim().min(10).max(1000);
const referenceBody = z
  .object({
    indicatorKey: z.enum(INDICATOR_KEYS),
    kind: z.enum(['internal_target', 'external_cited']),
    value: z.number().finite().min(0).max(100).refine((v) => Math.round(v * 100) === v * 100, 'al massimo due decimali'),
    sourceText: z.string().trim().min(10).max(300).nullable().optional(),
    rationale,
  })
  .strict();
const withdrawBody = z.object({ rationale }).strict();
const decisionBody = z.object({ decision: z.enum(['approve', 'reject']), rationale: z.string().trim().min(10).max(2000) }).strict();

const FIELD_MESSAGES: [RegExp, string][] = [
  [/^indicatorKey$/, 'Scegli uno dei cinque indicatori del confronto'],
  [/^kind$/, 'Scegli se è un obiettivo interno o il valore di una fonte esterna'],
  [/^value$/, 'Indica un valore tra 0 e 100'],
  [/^sourceText$/, 'Indica la fonte (da 10 a 300 caratteri)'],
  [/^rationale$/, 'Scrivi in breve il motivo (almeno 10 caratteri)'],
  [/^decision$/, 'Scegli se approvare il nuovo riferimento o mantenere quello attuale'],
];
const fieldOf = (path: PropertyKey[]) => path.map((s, i) => (typeof s === 'number' ? `[${s}]` : `${i ? '.' : ''}${String(s)}`)).join('');

function comparisonBody<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const so = Object.keys(data).find((k) => SERVER_OWNED.includes(k));
    if (so) throw validationError(`«${so}» lo decide il server: non si invia`, { field: so, serverOwned: true });
  }
  parse(z.unknown(), data);
  const r = schema.safeParse(data ?? {});
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  const path: PropertyKey[] = [...issue.path];
  if (issue.code === 'unrecognized_keys' && 'keys' in issue && Array.isArray(issue.keys) && issue.keys.length) path.push(String(issue.keys[0]));
  const field = fieldOf(path) || 'body';
  const message = issue.code === 'unrecognized_keys' ? `Campo non previsto: «${String(path[path.length - 1])}»` : (FIELD_MESSAGES.find(([re]) => re.test(field))?.[1] ?? 'Richiesta non valida');
  throw validationError(message, { field, issues: r.error.issues.map((i) => ({ path: fieldOf([...i.path]), message: i.message })) });
}

const GROUPING_REFUSED = 'Si confronta per un solo criterio tra categoria, livello di rischio, fase, fornitore interno o esterno e area: mai per persona.';
const isGroup = (v: unknown): v is GroupBy => typeof v === 'string' && (GROUP_KEYS as readonly string[]).includes(v);

/** SoD-CON-2: un solo criterio ammesso, nessun ordinamento, nessun altro parametro. */
function comparisonQuery(q: unknown): { groupBy: GroupBy | null; periods: number } {
  const query = (q && typeof q === 'object' ? q : {}) as Record<string, unknown>;
  const keys = Object.getOwnPropertyNames(query);
  for (const k of keys) {
    if (k === 'groupBy' || k === 'periods') continue;
    if (/^(sort|order|orderBy|sortBy|rank|direction)$/i.test(k)) throw new AppError(400, 'SORT_NOT_ALLOWED', 'L’ordine è fisso: indicatori e gruppi non si ordinano per valore', { field: k });
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') throw new AppError(400, 'GROUPING_NOT_ALLOWED', GROUPING_REFUSED, { field: k });
    throw validationError(`Parametro non previsto: «${k}»`, { field: k });
  }
  let groupBy: GroupBy | null = null;
  if (keys.includes('groupBy')) {
    const g = query.groupBy;
    if (g !== '' && !isGroup(g)) throw new AppError(400, 'GROUPING_NOT_ALLOWED', GROUPING_REFUSED, { field: 'groupBy', allowed: GROUP_KEYS });
    groupBy = g === '' ? null : (g as GroupBy);
  }
  let periods = DEFAULT_PERIODS;
  if (keys.includes('periods')) {
    const s = query.periods;
    if (typeof s !== 'string' || !/^\d{1,2}$/.test(s) || Number(s) < 1 || Number(s) > MAX_PERIODS) throw validationError(`Indica da 1 a ${MAX_PERIODS} trimestri`, { field: 'periods' });
    periods = Number(s);
  }
  return { groupBy, periods };
}

export async function comparisonRoutes(app: FastifyInstance, deps: AppDeps) {
  /** Rifiuti per parte in causa (SoD-CON-1): evento del presidio in una transazione nuova (quella della richiesta è annullata). */
  const withRefusalAudit = async <T>(req: FastifyRequest, id: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await withDenialAudit(deps, req, { type: 'comparison_reference', id }, fn);
    } catch (e) {
      if (e instanceof AppError && e.code === 'SEGREGATION_OF_DUTIES' && req.principal) {
        try {
          await deps.tx(req, async (db, p) => {
            await recordEvent(db, p, p.tenantId, {
              action: 'comparison.segregation_refused',
              entityType: 'comparison_reference',
              entityId: id,
              summary: 'Confronto: respinta la decisione su un nuovo riferimento da parte di chi l’ha proposto (o di una sua origine)',
              after: { rule: (e.details.rule as string | undefined) ?? null, partyReason: (e.details.partyReason as string | undefined) ?? null },
            });
          });
        } catch (logErr) {
          req.log.error({ err: logErr }, 'registrazione del rifiuto del confronto fallita');
        }
      }
      throw e;
    }
  };

  app.get('/comparison', async (req) =>
    deps.tx(req, async (db, p) => {
      await comparisonGuard(db, p);
      return comparisonView(db, p, comparisonQuery(req.query));
    }),
  );

  app.get('/comparison/groups/:dimension/:key', async (req) =>
    deps.tx(req, async (db, p) => {
      await comparisonGuard(db, p);
      const { dimension: groupBy, key } = req.params as { dimension: string; key: string };
      if (!isGroup(groupBy)) throw new AppError(400, 'GROUPING_NOT_ALLOWED', GROUPING_REFUSED, { field: 'groupBy', allowed: GROUP_KEYS });
      if (!/^[a-z0-9_-]{1,40}$/.test(key)) throw new AppError(404, 'NOT_FOUND', 'Gruppo non trovato');
      if (Object.keys((req.query ?? {}) as object).length) throw validationError('Parametri non previsti', { field: Object.keys(req.query as object)[0] });
      return comparisonGroupView(db, p, groupBy, key);
    }),
  );

  app.post('/comparison/references', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      await comparisonGuard(db, p);
      const b = comparisonBody(referenceBody, req.body);
      const r = await setComparisonReference(db, p, b);
      reply.status(r.status);
      return r.body;
    }),
  );

  app.post('/comparison/references/:id/withdraw', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      await comparisonGuard(db, p);
      const id = pathId((req.params as { id: string }).id, 'Riferimento');
      const b = comparisonBody(withdrawBody, req.body);
      const r = await withdrawComparisonReference(db, p, id, b.rationale);
      reply.status(r.status);
      return r.body;
    }),
  );

  app.post('/comparison/references/:id/decision', async (req) => {
    const id = pathId((req.params as { id: string }).id, 'Riferimento');
    return withRefusalAudit(req, id, () =>
      deps.tx(req, async (db, p) => {
        await comparisonGuard(db, p);
        const b = comparisonBody(decisionBody, req.body);
        return decideComparisonReference(db, p, id, b);
      }),
    );
  });
}
