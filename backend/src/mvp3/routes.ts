/**
 * Rotte di MVP 3 (contratto: `docs/contratto-api-mvp3.md`). Registrate in `app.ts` con una riga `// MVP3`.
 * Ogni rotta: schema zod `strict` (campi extra → 400), tenant dalla sessione, permesso dalla matrice di MVP 3,
 * presidio attivo dove serve (409 MODULE_INACTIVE), evento di registro nella stessa transazione.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { assertAllowed, decideMvp3Act } from '../domain/policy.js';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { assessmentConfirmations, grantRequests } from './schema.js';
import type { AppDeps } from '../app.js';
import { AppError, forbidden, notFound, validationError } from '../errors.js';
import { parse, pathId, zRationale, zUuid } from '../http/validation.js';
import { withDenialAudit } from '../routes/denials.js';
import { hasQualifier, requireModule, requireMvp3, canMvp3 } from './common/access.js';
import { getKMin, raiseKMin } from './common/settings.js';
import { proposeQualifier, listQualifiers, revokeQualifier } from './common/qualifiers.js';
import {
  ART4_VALUES,
  PURPOSE_KEYS,
  PURPOSES,
  VISIBILITY_VALUES,
  collectionClearance,
  collectionView,
  createCollection,
  getCollection,
  listCollections,
  signCollection,
  suspendCollection,
  updateCollection,
  DESTINATION_CONSTRAINTS,
} from './common/collections.js';
import { explainVariation, getIndicator, indicatorDefinitions, listSnapshots } from './common/indicators.js';
import { applyImport, discardImport, getImport, importKinds, listImports, stageImport } from './common/imports.js';
import { BASES, DECAY_EVENTS, END_REASONS, EVIDENCE_KINDS, FAMILIES, type PolicyParams } from './people/constants.js';
import {
  closeReview,
  confirmMembership,
  createLiteracyMeasure,
  createPersonRole,
  createRoleProfile,
  declareRoleChange,
  endPersonRole,
  linkPersonUser,
  listLiteracyMeasures,
  loadPersonRole,
  patchLiteracyMeasure,
  patchRoleProfile,
  recordAssessment,
  recordParticipation,
} from './people/service.js';
import { grantConditions, latestCountingAssessment } from './people/grant.js';
import { openDraft, policyInForce, policyView, putDraft, submitDraft } from './people/policy.js';
import { computeQualifiedRoles } from './people/population.js';
import { listClosedPersons, listPersonRoles, listQualifications, myQualifications, overview, personRoleView, roleProfileView, roleProfilesView } from './people/views.js';
import { loadPopulation } from './people/population.js';
import './people/import-kinds.js';
// T-107: criterio di visibilità delle attività di concessione e di conferma, registrato nel motore
import './task-visibility.js';
import { requestClosePerson } from './people/linking.js';

const zDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'data nel formato AAAA-MM-GG');
const zName = z.string().trim().min(1).max(200);
const zLong = z.string().trim().min(1).max(5000);
const empty = z.object({}).strict();

const collectionBody = z
  .object({
    purpose: z.enum(PURPOSE_KEYS),
    title: zName,
    description: zLong,
    dataItems: z.array(z.string().max(60)).min(1).max(30),
    legalBasisNote: zLong,
    noticeReference: zName,
    noticeGivenOn: zDay.nullable().optional(),
    statuteArt4Assessment: z.enum(ART4_VALUES),
    statuteArt4Note: z.string().trim().max(5000).nullable().optional(),
    destinationAdditions: z.string().trim().max(5000).nullable().optional(),
    retentionMonths: z.number().int().min(1).max(120),
    individualVisibility: z.array(z.enum(VISIBILITY_VALUES)).min(1).max(3).optional(),
  })
  .strict();
const collectionPatch = collectionBody.omit({ purpose: true }).partial().strict();

const personRoleBody = z
  .object({
    personId: zUuid.optional(),
    newPerson: z
      .object({
        displayName: zName,
        employmentType: z.enum(['employee', 'agency_worker', 'contractor', 'vendor_staff']),
        vendorName: zName.optional(),
        userId: zUuid.optional(),
      })
      .strict()
      .optional(),
    roleProfileId: zUuid,
    systemId: zUuid.nullable().optional(),
    basis: z.enum(BASES),
    rationale: zRationale,
  })
  .strict();

const listQuery = z
  .object({
    state: z.string().max(40).optional(),
    family: z.enum(FAMILIES).optional(),
    priority: z.coerce.number().int().min(1).max(4).optional(),
    systemId: zUuid.optional(),
    membership: z.enum(['confirmed', 'pending_confirmation']).optional(),
    includeEnded: z.enum(['true', 'false']).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().regex(/^\d{1,6}$/).optional(),
  })
  .strict();

const roleProfileBody = z
  .object({
    name: zName,
    family: z.enum(FAMILIES),
    isOversight: z.boolean(),
    decidesOnPersons: z.boolean(),
    ownsHighRisk: z.boolean(),
    criticalByPolicy: z.boolean().optional(),
    validityMonths: z.number().int().min(1).max(36).optional(),
    allowedMethods: z.array(z.string().max(40)).min(1).max(5).optional(),
  })
  .strict();
const roleProfilePatch = z
  .object({
    name: zName.optional(),
    isOversight: z.boolean().optional(),
    decidesOnPersons: z.boolean().optional(),
    ownsHighRisk: z.boolean().optional(),
    criticalByPolicy: z.boolean().optional(),
    isCritical: z.boolean().optional(),
    validityMonths: z.number().int().min(1).max(36).optional(),
    allowedMethods: z.array(z.string().max(40)).min(1).max(5).optional(),
    status: z.enum(['active', 'retired']).optional(),
  })
  .strict();

const assessmentBody = z
  .object({
    method: z.string().max(40),
    assessedOn: zDay,
    score: z.number().min(0).max(1000).nullable().optional(),
    threshold: z.number().min(0).max(1000).nullable().optional(),
    passed: z.boolean(),
    evidenceKind: z.enum(EVIDENCE_KINDS),
    assessorUserId: zUuid,
    documentReference: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

const policyBody = z
  .object({
    admittedEvidence: z.array(z.enum(EVIDENCE_KINDS)).max(6),
    excludedEvidence: z.array(z.enum(EVIDENCE_KINDS)).max(6),
    decayEvents: z.array(z.enum(DECAY_EVENTS)).max(5),
    oversightHighRiskValidityMonths: z.number().int().min(1).max(36),
    uncoveredCriticalMeasure: zLong,
    uncoveredCriticalMeasureMaxDays: z.number().int().min(1).max(180),
    art4Statement: z.literal(true),
  })
  .strict();

const literacyBody = z
  .object({
    title: zName,
    kind: z.enum(['session', 'material', 'guide', 'coaching', 'e_learning']),
    targetRoleProfileIds: z.array(zUuid).min(1).max(50),
    deliveredFrom: zDay,
    deliveredTo: zDay.nullable().optional(),
    reachedCount: z.number().int().min(0).max(1_000_000),
    targetCount: z.number().int().min(0).max(1_000_000),
    status: z.enum(['planned', 'delivered', 'cancelled']),
  })
  .strict();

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
      file = { buffer: await part.toBuffer(), filename: part.filename };
    } else {
      if (typeof part.value !== 'string') throw validationError('Campo non valido');
      fields[part.fieldname] = part.value;
    }
  }
  if (!file) throw validationError('File mancante (campo "file")', { field: 'file' });
  return { fields, file };
}

export async function mvp3Routes(app: FastifyInstance, deps: AppDeps) {
  // ================================================================ base comune

  app.get('/mvp3/settings', async (req) =>
    deps.tx(req, async (db, p) => ({ kMin: await getKMin(db, p.tenantId), platformMinimum: 5, canRaise: canMvp3(p, 'settings.k_min.raise') })),
  );

  app.put('/mvp3/settings/k-min', async (req) =>
    deps.tx(req, async (db, p) => {
      requireMvp3(p, 'settings.k_min.raise');
      const body = parse(z.object({ kMin: z.number().int().min(1).max(50), rationale: zRationale }).strict(), req.body);
      return raiseKMin(db, p, body.kMin, body.rationale);
    }),
  );

  app.get('/mvp3/qualifiers', async (req) =>
    deps.tx(req, async (db, p) => {
      requireMvp3(p, 'qualifier.read');
      return listQualifiers(db, p.tenantId);
    }),
  );

  app.post('/mvp3/qualifiers', async (req, reply) =>
    withDenialAudit(deps, req, { type: 'user_qualifier', id: req.principal?.userId ?? '00000000-0000-4000-8000-000000000000' }, () =>
      deps.tx(req, async (db, p) => {
        requireMvp3(p, 'qualifier.manage');
        const body = parse(z.object({ userId: zUuid, qualifier: z.enum(['is_dpo', 'is_ip_officer', 'is_legal_counsel']), rationale: zRationale }).strict(), req.body);
        // proposta: vale dopo la conferma di una seconda persona (T-115)
        const r = await proposeQualifier(db, p, body.userId.toLowerCase(), body.qualifier, body.rationale);
        reply.status(202);
        return r;
      }),
    ),
  );

  app.post('/mvp3/qualifiers/:id/revoke', async (req) =>
    deps.tx(req, async (db, p) => {
      const id = pathId((req.params as any).id, 'Qualificatore');
      requireMvp3(p, 'qualifier.manage');
      const body = parse(z.object({ rationale: zRationale }).strict(), req.body);
      return revokeQualifier(db, p, id, body.rationale);
    }),
  );

  // ---------------------------------------------------------------- scheda di rilevazione (CC-2)

  app.get('/worker-data-collections/purposes', async (req) =>
    deps.tx(req, async () =>
      PURPOSE_KEYS.map((k) => ({
        purpose: k,
        label: PURPOSES[k].label,
        module: PURPOSES[k].module,
        statuteArt4Sensitive: PURPOSES[k].art4Sensitive,
        dataItems: Object.entries(PURPOSES[k].items).map(([key, label]) => ({ key, label })),
        legalWarnings: PURPOSES[k].warnings.map((text) => ({ text, isObligation: false })),
        destinationConstraints: DESTINATION_CONSTRAINTS,
      })),
    ),
  );

  app.get('/worker-data-collections/clearance', async (req) =>
    deps.tx(req, async (db, p) => {
      requireMvp3(p, 'collection.read');
      const q = parse(z.object({ purpose: z.enum(PURPOSE_KEYS) }).strict(), req.query);
      const c = await collectionClearance(db, p.tenantId, q.purpose);
      return { purpose: q.purpose, cleared: c.cleared, collectionId: c.collection?.id ?? null, missing: c.missing };
    }),
  );

  app.get('/worker-data-collections', async (req) =>
    deps.tx(req, async (db, p) => {
      requireMvp3(p, 'collection.read');
      parse(empty, req.query);
      const rows = await listCollections(db, p.tenantId);
      // query in sequenza sulla stessa transazione (pg avvisa delle query concorrenti su un client)
      const out = [];
      for (const r of rows) out.push(await collectionView(db, p.tenantId, r));
      return out;
    }),
  );

  app.get('/worker-data-collections/:id', async (req) =>
    deps.tx(req, async (db, p) => {
      const id = pathId((req.params as any).id, 'Scheda di rilevazione');
      requireMvp3(p, 'collection.read');
      return collectionView(db, p.tenantId, await getCollection(db, p.tenantId, id));
    }),
  );

  app.post('/worker-data-collections', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      requireMvp3(p, 'collection.edit');
      const b = parse(collectionBody, req.body);
      const row = await createCollection(db, p, {
        ...b,
        noticeGivenOn: b.noticeGivenOn ?? null,
        statuteArt4Note: b.statuteArt4Note ?? null,
        destinationAdditions: b.destinationAdditions ?? null,
        individualVisibility: b.individualVisibility ?? ['hr', 'subject'],
      });
      reply.status(201);
      return collectionView(db, p.tenantId, row);
    }),
  );

  app.patch('/worker-data-collections/:id', async (req) =>
    deps.tx(req, async (db, p) => {
      const id = pathId((req.params as any).id, 'Scheda di rilevazione');
      await getCollection(db, p.tenantId, id);
      requireMvp3(p, 'collection.edit');
      const b = parse(collectionPatch, req.body);
      return collectionView(db, p.tenantId, await updateCollection(db, p, id, b));
    }),
  );

  app.post('/worker-data-collections/:id/sign', async (req) => {
    const id = pathId((req.params as any).id, 'Scheda di rilevazione');
    return withDenialAudit(deps, req, { type: 'worker_data_collection', id }, () =>
      deps.tx(req, async (db, p) => {
        await getCollection(db, p.tenantId, id);
        const b = parse(z.object({ as: z.enum(['hr', 'dpo']) }).strict(), req.body);
        return collectionView(db, p.tenantId, await signCollection(db, p, id, b.as));
      }),
    );
  });

  app.post('/worker-data-collections/:id/suspend', async (req) =>
    deps.tx(req, async (db, p) => {
      const id = pathId((req.params as any).id, 'Scheda di rilevazione');
      await getCollection(db, p.tenantId, id);
      assertAllowed(decideMvp3Act(p, { act: 'collection.suspend', allowed: canMvp3(p, 'collection.suspend') || (await hasQualifier(db, p.tenantId, p.userId, 'is_dpo')) }));
      const b = parse(z.object({ rationale: zRationale }).strict(), req.body);
      return collectionView(db, p.tenantId, await suspendCollection(db, p, id, b.rationale));
    }),
  );

  // ---------------------------------------------------------------- indicatori versionati (CC-4)

  app.get('/mvp3/indicators', async (req) =>
    deps.tx(req, async (_db, p) => {
      requireMvp3(p, 'indicators.read');
      return indicatorDefinitions();
    }),
  );

  app.get('/mvp3/indicators/:key/snapshots', async (req) =>
    deps.tx(req, async (db, p) => {
      requireMvp3(p, 'indicators.read');
      const key = String((req.params as any).key ?? '');
      if (!/^[a-z_]{1,60}$/.test(key)) throw notFound('Indicatore');
      getIndicator(key);
      const rows = await listSnapshots(db, p.tenantId, key);
      // stessa soglia della vista d'insieme (T-112): persone distinte < k → nessun valore; per chi non è HR numeratore
      // sotto k in fascia
      const k = await getKMin(db, p.tenantId);
      const individual = p.role === 'hr';
      const hiddenOf = (r: (typeof rows)[number]) => {
        const persons = Number((r.perimeter as Record<string, unknown>).persons ?? r.denominator);
        if (persons < k) return 'suppressed' as const;
        if (!individual && r.numerator < k) return 'banded' as const;
        return null;
      };
      const items = rows.map((r) => {
        const h = hiddenOf(r);
        return {
          period: r.period,
          rulesVersion: r.rulesVersion,
          suppressed: h === 'suppressed',
          ...(h === 'suppressed' ? {} : h === 'banded' ? { numerator: null, numeratorBand: 'lt_k', denominator: r.denominator } : { numerator: r.numerator, denominator: r.denominator }),
          moduleActive: r.moduleActive,
          perimeter: h === 'suppressed' ? { policyVersion: (r.perimeter as Record<string, unknown>).policyVersion ?? null } : r.perimeter,
          recalculated: r.recalculated,
          computedAt: r.computedAt.toISOString(),
        };
      });
      const [curr, prev] = rows;
      const explanation = curr && prev && !hiddenOf(curr) && !hiddenOf(prev) ? explainVariation(prev, curr) : null;
      return { key, k, items, explanation: explanation && { comparable: explanation.comparable, delta: explanation.delta, effects: explanation.effects, reasons: explanation.reasons } };
    }),
  );

  // ---------------------------------------------------------------- importazione da file

  app.get('/imports/kinds', async (req) =>
    deps.tx(req, async (_db, p) =>
      importKinds()
        .filter((k) => k.roles.includes(p.role))
        .map((k) => ({
          kind: k.key,
          label: k.label,
          module: k.module,
          purpose: k.purpose,
          mappingVersion: k.mappingVersion,
          note: k.note ?? null,
          columns: Object.entries(k.columns).map(([key, c]) => ({ key, label: c.label, aliases: c.aliases, required: c.required })),
        })),
    ),
  );

  app.post('/imports', async (req, reply) => {
    if (!req.principal) throw new AppError(401, 'UNAUTHENTICATED', 'Autenticazione richiesta');
    const { fields, file } = await readMultipart(req);
    const f = parse(z.object({ kind: z.string().max(40) }).strict(), fields);
    return deps.tx(req, async (db, p) => {
      const r = await stageImport(db, p, f.kind, file.filename, file.buffer);
      reply.status(201);
      return r;
    });
  });

  app.get('/imports', async (req) => deps.tx(req, async (db, p) => listImports(db, p)));

  app.get('/imports/:id', async (req) =>
    deps.tx(req, async (db, p) => {
      const id = pathId((req.params as any).id, 'Importazione');
      return getImport(db, p, id);
    }),
  );

  app.post('/imports/:id/apply', async (req) => {
    const id = pathId((req.params as any).id, 'Importazione');
    return withDenialAudit(deps, req, { type: 'import_batch', id }, () =>
      deps.tx(req, async (db, p) => {
        await getImport(db, p, id);
        const b = parse(z.object({ rationale: zRationale }).strict(), req.body);
        return applyImport(db, p, id, b.rationale);
      }),
    );
  });

  app.post('/imports/:id/discard', async (req) =>
    deps.tx(req, async (db, p) => {
      const id = pathId((req.params as any).id, 'Importazione');
      await getImport(db, p, id);
      const b = parse(z.object({ rationale: zRationale }).strict(), req.body);
      return discardImport(db, p, id, b.rationale);
    }),
  );

  // ================================================================ persone e competenze (presidio `people`)

  const people = async (req: FastifyRequest, perm: Parameters<typeof requireMvp3>[1] | null, fn: Parameters<AppDeps['tx']>[1]) =>
    deps.tx(req, async (db, p) => {
      await requireModule(db, p.tenantId, 'people');
      if (perm) requireMvp3(p, perm);
      return fn(db, p);
    });

  app.get('/people/overview', async (req) =>
    people(req, 'people.overview', async (db, p) => {
      parse(empty, req.query);
      return overview(db, p);
    }),
  );

  app.get('/people/role-profiles', async (req) => people(req, 'people.role_profile.read', async (db, p) => roleProfilesView(db, p.tenantId)));

  app.post('/people/role-profiles', async (req, reply) =>
    people(req, 'people.role_profile.write', async (db, p) => {
      const b = parse(roleProfileBody, req.body);
      reply.status(201);
      return roleProfileView(await createRoleProfile(db, p, { ...b, allowedMethods: b.allowedMethods as any }));
    }),
  );

  app.patch('/people/role-profiles/:id', async (req) =>
    people(req, 'people.role_profile.write', async (db, p) => {
      const id = pathId((req.params as any).id, 'Ruolo');
      const b = parse(roleProfilePatch, req.body);
      return roleProfileView(await patchRoleProfile(db, p, id, { ...b, allowedMethods: b.allowedMethods as any }));
    }),
  );

  app.get('/people/person-roles', async (req) =>
    people(req, 'people.population.read', async (db, p) => {
      const q = parse(listQuery, req.query);
      return listPersonRoles(db, p, { ...q, systemId: q.systemId?.toLowerCase(), includeEnded: q.includeEnded === 'true', cursor: q.cursor ? Number(q.cursor) : undefined });
    }),
  );

  app.post('/people/person-roles', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      await requireModule(db, p.tenantId, 'people');
      if (!['hr', 'caio', 'system_owner'].includes(p.role)) throw forbidden();
      const b = parse(personRoleBody, req.body);
      const r = await createPersonRole(db, p, {
        ...b,
        personId: b.personId?.toLowerCase(),
        systemId: b.systemId?.toLowerCase() ?? null,
        newPerson: b.newPerson && { ...b.newPerson, userId: b.newPerson.userId?.toLowerCase() },
      });
      reply.status(201);
      const [item] = (await loadPopulation(db, p.tenantId)).filter((i) => i.pr.id === r.row.id);
      return { ...personRoleView(item, p.role === 'hr' ? 'individual' : 'role_limited'), workflowId: null, workflowPending: 'qualification' };
    }),
  );

  app.post('/people/person-roles/:id/confirm', async (req) =>
    people(req, 'people.population.write', async (db, p) => {
      const id = pathId((req.params as any).id, 'Riga della popolazione');
      await loadPersonRole(db, p.tenantId, id);
      const b = parse(z.object({ rationale: zRationale }).strict(), req.body);
      return confirmMembership(db, p, id, b.rationale);
    }),
  );

  app.post('/people/person-roles/:id/end', async (req) =>
    people(req, 'people.population.write', async (db, p) => {
      const id = pathId((req.params as any).id, 'Riga della popolazione');
      await loadPersonRole(db, p.tenantId, id);
      const b = parse(z.object({ reason: z.enum([...END_REASONS, 'excluded_by_decision']), endedOn: zDay, rationale: zRationale }).strict(), req.body);
      return endPersonRole(db, p, id, b);
    }),
  );

  app.post('/people/person-roles/:id/assessments', async (req, reply) => {
    const id = pathId((req.params as any).id, 'Riga della popolazione');
    return withDenialAudit(deps, req, { type: 'person_role', id }, () =>
      people(req, 'people.assessment.record', async (db, p) => {
        await loadPersonRole(db, p.tenantId, id);
        const b = parse(assessmentBody, req.body);
        const r = await recordAssessment(db, p, id, { ...b, assessorUserId: b.assessorUserId.toLowerCase() });
        reply.status(201);
        return r;
      }),
    );
  });

  app.get('/people/person-roles/:id/grant-conditions', async (req) =>
    people(req, 'people.population.write', async (db, p) => {
      const id = pathId((req.params as any).id, 'Riga della popolazione');
      const c = await loadPersonRole(db, p.tenantId, id);
      const [g] = await db.select().from(grantRequests).where(and(eq(grantRequests.tenantId, p.tenantId), eq(grantRequests.personRoleId, id), eq(grantRequests.status, 'open')));
      // senza richiesta aperta le condizioni si mostrano sull'ultima verifica valida (es. in attesa di conferma)
      const assessmentId = g?.assessmentId ?? (await latestCountingAssessment(db, p.tenantId, id))?.id ?? null;
      if (!assessmentId) return { taskId: null, confirmationTaskId: null, assessmentId: null, conditions: [] };
      const [conf] = await db
        .select({ taskId: assessmentConfirmations.taskId, status: assessmentConfirmations.status })
        .from(assessmentConfirmations)
        .where(and(eq(assessmentConfirmations.tenantId, p.tenantId), eq(assessmentConfirmations.assessmentId, assessmentId)));
      const ev = await grantConditions(db, p.tenantId, c, assessmentId);
      return {
        taskId: g?.taskId ?? null,
        confirmationTaskId: conf?.status === 'pending' ? conf.taskId : null,
        assessmentId,
        conditions: ev.conditions,
        validUntil: ev.validUntil,
        policyVersion: ev.policyVersion,
      };
    }),
  );

  app.post('/people/person-roles/:id/participations', async (req, reply) =>
    people(req, 'people.participation.record', async (db, p) => {
      const id = pathId((req.params as any).id, 'Riga della popolazione');
      await loadPersonRole(db, p.tenantId, id);
      const b = parse(z.object({ learningPathLabel: zName, enrolledOn: zDay, attended: z.boolean(), completedOn: zDay.nullable().optional() }).strict(), req.body);
      reply.status(201);
      return recordParticipation(db, p, id, b);
    }),
  );

  // persone chiuse: fuori dall'elenco della popolazione, ma ritrovabili da HR con il motivo (giro 16)
  app.get('/people/persons/closed', async (req) => people(req, 'people.population.read', async (db, p) => listClosedPersons(db, p)));

  app.post('/people/persons/:id/link-user', async (req, reply) => {
    const id = pathId((req.params as any).id, 'Persona');
    return withDenialAudit(deps, req, { type: 'person', id }, () =>
      people(req, 'people.population.write', async (db, p) => {
        const b = parse(z.object({ userId: zUuid.nullable(), rationale: zRationale, confirmMismatch: z.boolean().optional() }).strict(), req.body);
        const r = await linkPersonUser(db, p, id, b.userId ? b.userId.toLowerCase() : null, b.rationale, b.confirmMismatch ?? false);
        // proposta in attesa della conferma dell'utente (T-132)
        if ('mode' in r && r.mode === 'proposal') reply.status(202);
        return r;
      }),
    );
  });

  // identità sbagliata: chiusura della persona (con qualificazioni vive serve una seconda persona)
  app.post('/people/persons/:id/close', async (req, reply) => {
    const id = pathId((req.params as any).id, 'Persona');
    return withDenialAudit(deps, req, { type: 'person', id }, () =>
      people(req, 'people.population.write', async (db, p) => {
        const b = parse(z.object({ rationale: zRationale }).strict(), req.body);
        const r = await requestClosePerson(db, p, id, b.rationale);
        if (!r.closed) reply.status(202);
        return r;
      }),
    );
  });

  app.post('/people/persons/:id/role-change', async (req) =>
    people(req, 'people.population.write', async (db, p) => {
      const id = pathId((req.params as any).id, 'Persona');
      const b = parse(z.object({ rationale: zRationale }).strict(), req.body);
      return declareRoleChange(db, p, id, b.rationale);
    }),
  );

  app.get('/people/qualifications', async (req) =>
    people(req, 'people.population.read', async (db, p) => {
      const q = parse(
        z.object({ status: z.enum(['valid', 'expiring', 'expired', 'under_review', 'revoked', 'superseded']).optional(), expiringWithinDays: z.coerce.number().int().min(0).max(730).optional() }).strict(),
        req.query,
      );
      return listQualifications(db, p, q);
    }),
  );

  // nessun endpoint crea una qualificazione: si concede solo con la decisione sull'attività di concessione
  app.post('/people/qualifications', async (_req, reply) =>
    reply.status(405).header('Allow', 'GET').send({
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Una qualificazione si concede solo con la decisione sull’attività di concessione (POST /tasks/:id/decision)', details: {} },
    }),
  );

  app.post('/people/qualifications/:id/review', async (req) => {
    const id = pathId((req.params as any).id, 'Qualificazione');
    return withDenialAudit(deps, req, { type: 'qualification', id }, () =>
      people(req, 'people.qualification.review', async (db, p) => {
        const b = parse(z.object({ outcome: z.enum(['confirmed', 'reassess', 'revoked']), rationale: zRationale }).strict(), req.body);
        return closeReview(db, p, id, b.outcome, b.rationale);
      }),
    );
  });

  app.get('/people/policy', async (req) =>
    people(req, 'people.policy.read', async (db, p) => {
      const inForce = await policyInForce(db, p.tenantId);
      const draft = await openDraft(db, p.tenantId);
      return {
        inForce: policyView(inForce),
        draft: draft && { id: draft.id, versionNo: draft.versionNo, status: draft.status, params: draft.params, isLoosening: draft.isLoosening, looseningReasons: draft.looseningReasons, taskId: draft.taskId },
      };
    }),
  );

  app.put('/people/policy/draft', async (req) =>
    people(req, 'people.policy.propose', async (db, p) => {
      const b = parse(policyBody, req.body) as PolicyParams;
      const row = await putDraft(db, p, b);
      const now = await computeQualifiedRoles(db, p.tenantId);
      const withDraft = await computeQualifiedRoles(db, p.tenantId, undefined, b);
      return {
        id: row.id,
        versionNo: row.versionNo,
        status: row.status,
        isLoosening: row.isLoosening,
        looseningReasons: row.looseningReasons,
        preview: { numeratorNow: now.numerator, numeratorWithDraft: withDraft.numerator, denominator: now.denominator },
      };
    }),
  );

  app.post('/people/policy/draft/submit', async (req) =>
    people(req, 'people.policy.propose', async (db, p) => {
      parse(empty, req.body ?? {});
      return submitDraft(db, p);
    }),
  );

  app.get('/people/literacy-measures', async (req) =>
    people(req, 'people.literacy.read', async (db, p) =>
      (await listLiteracyMeasures(db, p.tenantId)).map((m) => ({
        id: m.id,
        title: m.title,
        kind: m.kind,
        targetRoleProfileIds: m.targetRoleProfileIds,
        deliveredFrom: m.deliveredFrom,
        deliveredTo: m.deliveredTo,
        reachedCount: m.reachedCount,
        targetCount: m.targetCount,
        status: m.status,
      })),
    ),
  );

  app.post('/people/literacy-measures', async (req, reply) =>
    people(req, 'people.literacy.write', async (db, p) => {
      const b = parse(literacyBody, req.body);
      reply.status(201);
      const m = await createLiteracyMeasure(db, p, { ...b, targetRoleProfileIds: b.targetRoleProfileIds.map((x) => x.toLowerCase()) });
      return { id: m.id, status: m.status, reachedCount: m.reachedCount, targetCount: m.targetCount };
    }),
  );

  app.patch('/people/literacy-measures/:id', async (req) =>
    people(req, 'people.literacy.write', async (db, p) => {
      const id = pathId((req.params as any).id, 'Misura');
      const b = parse(
        z
          .object({
            targetCount: z.number().int().min(0).max(1_000_000).optional(),
            reachedCount: z.number().int().min(0).max(1_000_000).optional(),
            status: z.enum(['planned', 'delivered', 'cancelled']).optional(),
            deliveredTo: zDay.nullable().optional(),
          })
          .strict(),
        req.body,
      );
      const m = await patchLiteracyMeasure(db, p, id, b);
      return { id: m.id, status: m.status, reachedCount: m.reachedCount, targetCount: m.targetCount };
    }),
  );

  // l'interessato vede solo i propri dati: nessun parametro (un personId in query → 400)
  app.get('/me/qualifications', async (req) =>
    deps.tx(req, async (db, p) => {
      parse(empty, req.query);
      return myQualifications(db, p);
    }),
  );

}
