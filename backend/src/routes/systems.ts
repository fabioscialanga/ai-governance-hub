import { systemIncidentsBlock } from '../incidents/metrics.js';
import { systemVendorsBlock } from '../vendors/view.js'; // MVP 2, tappa 2
/**
 * Registro degli IMPIEGHI di AI. I percorsi restano `/systems` per compatibilità con il contratto:
 * ogni "system" è un impiego (finalità + contesto), eventualmente ospitato da un applicativo.
 */
import { and, desc, eq, ilike, lt, or, sql } from 'drizzle-orm';
import { NOT_READY } from '../domain/account-ready.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../app.js';
import type { Tx } from '../db/client.js';
import { aiSystems, applications, auditEvents, controls, requirements, tasks, tenants, users, workflowInstances } from '../db/schema.js';
import type { Principal } from '../auth/types.js';
import { requirePermission } from '../auth/permissions.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, forbidden, notFound, validationError } from '../errors.js';
import { parse, pathId, zRationale, zShort, zText, zUuid } from '../http/validation.js';
import { computeChains, emptySummary, userNames, type ChainSummary } from '../domain/compliance.js';
import { attentionBySystem, OK_NOTE } from '../domain/portfolio.js';
import { evaluateSystem, factsFor } from '../domain/applicability.js';
import { activeModules, moduleOfDefinition } from '../domain/modules.js';
import { declarationView, isDeclarative, lockSystem, pendingDeclaration, submitChanges, type DeclarationView } from '../domain/declarations.js';
import { assertNoOpenWizardReview } from '../domain/wizard-guard.js';
import { assignField } from '../domain/policy.js';
import { originsOfActor } from '../domain/role-governance.js';
import { dateText, FACT_TEXT } from '../domain/vocabulary.js';
import { expirePilots, MAX_PILOT_DAYS } from '../domain/jobs.js';
import { activeInstancesForSystem, getSystem, startWorkflow } from '../workflow/engine.js';
import { REPLACEABLE_AT_ONCE, requestReplacementConfirmation, retireReplaced } from '../domain/replacement.js';
import { describeWorkflow } from '../workflow/view.js';
import { auditItemsView } from '../audit/view.js';
import { filterAuditForViewer } from '../oversight/audit-visibility.js'; // T-178
import type { SystemRow } from '../workflow/gates.js';
import { addDays, iso, today } from '../util/dates.js';
import { shortNameOf } from '../domain/short-name.js';

const zList = z.array(z.string().trim().min(1).max(200)).max(50);
const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'data non valida (AAAA-MM-GG)');
export const AI_ACT_ROLES = ['provider', 'deployer', 'importer', 'distributor', 'authorised_representative'] as const;
export const AI_ACT_CATEGORIES = ['prohibited', 'high_risk', 'annex_iii_not_high_risk', 'transparency_only', 'minimal', 'out_of_scope'] as const;
const ANNEX_III_POINTS = ['1a', '1b', '1c', '2', '3a', '3b', '3c', '3d', '4a', '4b', '5a', '5b', '5c', '5d', '6a', '6b', '6c', '6d', '6e', '7a', '7b', '7c', '7d', '8a', '8b'] as const;
/** fatti che hanno un campo proprio nella scheda e non stanno in `profile` */
const PROFILE_RESERVED = new Set(['aiActRoles', 'personalData', 'specialCategories']);

const editableFields = {
  name: zShort,
  // giro 18 (voce 14): nome breve, separato dalla descrizione
  shortName: z.string().trim().min(2).max(60).nullable(),
  description: zText.nullable(),
  ownerId: zUuid.nullable(),
  applicationId: zUuid.nullable(),
  businessOwner: zShort.nullable(),
  purpose: zText.nullable(),
  process: zText.nullable(),
  intendedUsers: zText.nullable(),
  estimatedUsers: z.number().int().min(0).max(10_000_000).nullable(),
  impactedPersons: zText.nullable(),
  supportedDecisions: zText.nullable(),
  autonomyLevel: zShort.nullable(),
  systemType: zShort.nullable(),
  providerName: zShort.nullable(),
  modelName: zShort.nullable(),
  modelVersion: zShort.nullable(),
  endpoint: zShort.nullable(),
  usesRag: z.boolean().nullable(),
  usesAgents: z.boolean().nullable(),
  hosting: zShort.nullable(),
  dependencies: zList,
  dataCategories: zList,
  dataSources: zList,
  personalData: z.boolean().nullable(),
  specialCategories: z.boolean().nullable(),
  legalBasis: zShort.nullable(),
  retention: zShort.nullable(),
  dataLocation: zShort.nullable(),
  transfers: zShort.nullable(),
  criticality: zShort.nullable(),
  // ruolo e profilo di applicabilità
  aiActRoles: z.array(z.enum(AI_ACT_ROLES)).max(5).nullable(),
  profile: z.record(z.string().max(80), z.union([z.boolean(), z.string().max(80), z.array(z.string().max(80)).max(20), z.null()])),
  pilotEndsOn: zDate.nullable(),
};
const classificationFields = {
  riskLevel: z.enum(['high', 'medium', 'low']).nullable(),
  aiActCategory: z.enum(AI_ACT_CATEGORIES).nullable(),
  highRiskRoute: z.enum(['annex_i', 'annex_iii']).nullable(),
  annexIIIPoint: z.enum(ANNEX_III_POINTS).nullable(),
  art25RoleShift: z.boolean().nullable(),
};

const createSchema = z
  .object({
    ...editableFields,
    ...classificationFields,
    name: zShort,
    applicationName: zShort,
    lifecycleStatus: z.enum(['draft', 'pilot']),
    /** impiego che questo sostituisce (es. una sperimentazione scaduta): legame esplicito (T-83) */
    replacesSystemId: zUuid.nullable(),
  })
  .partial()
  .required({ name: true })
  .strict();
const patchSchema = z
  .object({ ...editableFields, ...classificationFields })
  .partial()
  .extend({ rationale: zRationale, roleVerified: z.literal(true).optional() })
  .strict();

const CLASSIFICATION_FIELDS = Object.keys(classificationFields);

const listQuery = z
  .object({
    risk: z.enum(['high', 'medium', 'low']).optional(),
    status: z.enum(['draft', 'pilot', 'onboarding', 'active', 'suspended', 'retired']).optional(),
    category: z.enum(AI_ACT_CATEGORIES).optional(),
    applicationId: zUuid.optional(),
    ownerId: zUuid.optional(),
    q: z.string().trim().max(200).optional(),
  })
  .strict();

const auditQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    before: z.coerce.number().int().positive().optional(),
  })
  .strict();

type FactVocab = { key: string; type: string; values?: string[]; description: string }[];
type CardContext = {
  names: Map<string, string>;
  application?: { id: string; name: string; vendorName: string | null } | null;
  tenant: { isPublicBody: boolean | null; providesPublicServices: boolean | null; employeeCountBand: string | null; profileFacts: FactVocab };
  chain?: ChainSummary;
  openFacts?: string[];
  declaration?: DeclarationView | null;
  replaces?: { id: string; code: string; name: string; lifecycleStatus: string } | null;
  replacedBy?: { id: string; code: string; name: string; lifecycleStatus: string } | null;
  pendingReplacement?: { taskId: string; role: 'replaces' | 'replaced'; other: { id: string; code: string; name: string } } | null;
};

export function systemCard(s: SystemRow, ctx: CardContext) {
  const { names } = ctx;
  const facts = factsFor(ctx.tenant, s);
  const vocab = ctx.tenant.profileFacts.filter((f) => f.key.startsWith('system.') || f.key.startsWith('tenant.'));
  return {
    id: s.id,
    code: s.code,
    name: s.name,
    shortName: s.shortName ?? shortNameOf(s.name),
    description: s.description,
    lifecycleStatus: s.lifecycleStatus,
    pilotEndsOn: s.pilotEndsOn,
    pilotStartedOn: s.pilotStartedOn,
    riskLevel: s.riskLevel,
    pendingDeclaration: ctx.declaration ?? null,
    replacesSystem: ctx.replaces ?? null,
    /** impiego che sostituisce questo (T-91): se presente, questo non è più sostituibile */
    replacedBy: ctx.replacedBy ?? null,
    /** sostituzione in attesa della conferma di Compliance (impiego in esercizio) */
    pendingReplacement: ctx.pendingReplacement ?? null,
    owner: s.ownerId ? { id: s.ownerId, name: names.get(s.ownerId) ?? null } : null,
    application: ctx.application ?? null,
    identity: {
      code: s.code,
      name: s.name,
      shortName: s.shortName ?? shortNameOf(s.name),
      description: s.description,
      ownerId: s.ownerId,
      ownerName: s.ownerId ? names.get(s.ownerId) ?? null : null,
      businessOwner: s.businessOwner,
      lifecycleStatus: s.lifecycleStatus,
      activationDate: s.activationDate,
      lastReviewDate: s.lastReviewDate,
      applicationId: s.applicationId,
      applicationName: ctx.application?.name ?? null,
      pilotEndsOn: s.pilotEndsOn,
    },
    purpose: {
      purpose: s.purpose,
      process: s.process,
      intendedUsers: s.intendedUsers,
      estimatedUsers: s.estimatedUsers,
      impactedPersons: s.impactedPersons,
      supportedDecisions: s.supportedDecisions,
      autonomyLevel: s.autonomyLevel,
    },
    technology: {
      systemType: s.systemType,
      providerName: s.providerName,
      modelName: s.modelName,
      modelVersion: s.modelVersion,
      endpoint: s.endpoint,
      usesRag: s.usesRag,
      usesAgents: s.usesAgents,
      hosting: s.hosting,
      dependencies: s.dependencies,
    },
    data: {
      dataCategories: s.dataCategories,
      dataSources: s.dataSources,
      personalData: s.personalData,
      specialCategories: s.specialCategories,
      legalBasis: s.legalBasis,
      retention: s.retention,
      dataLocation: s.dataLocation,
      transfers: s.transfers,
    },
    role: {
      aiActRoles: s.aiActRoles ?? null,
      roleVerifiedAt: s.roleVerifiedAt,
    },
    classification: {
      aiActCategory: s.aiActCategory,
      highRiskRoute: s.highRiskRoute,
      annexIIIPoint: s.annexIIIPoint,
      art25RoleShift: s.art25RoleShift,
      aiActClassStatus: s.aiActClassStatus,
      riskLevel: s.riskLevel,
      criticality: s.criticality,
      scopeRestriction: s.scopeRestriction,
    },
    profile: {
      facts: vocab.map((f) => ({
        key: f.key,
        type: f.type,
        values: f.values ?? null,
        description: f.description,
        label: FACT_TEXT[f.key]?.label ?? null,
        question: FACT_TEXT[f.key]?.question ?? f.description,
        askWho: FACT_TEXT[f.key]?.askWho ?? 'Compliance',
        value: facts[f.key] ?? null,
        editable: f.key.startsWith('system.') && !PROFILE_RESERVED.has(f.key.slice(7)),
        pendingValue: pendingFactValue(ctx.declaration ?? null, f.key),
      })),
      openFacts: ctx.openFacts ?? [],
    },
    applicability: {
      rulesVersion: s.applicabilityRulesVersion,
      catalogVersion: s.applicabilityCatalogVersion,
      evaluatedAt: iso(s.applicabilityEvaluatedAt),
      provisional: s.aiActClassStatus !== 'confirmed',
      summary: ctx.chain ?? emptySummary(),
    },
    createdAt: iso(s.createdAt),
    updatedAt: iso(s.updatedAt),
  };
}

/** Valore proposto (in attesa di conferma) per un fatto del profilo, se c'è. */
function pendingFactValue(d: DeclarationView | null, key: string): unknown {
  if (!d) return undefined;
  const field = key.startsWith('system.') ? (PROFILE_RESERVED.has(key.slice(7)) ? key.slice(7) : `profile.${key.slice(7)}`) : null;
  const c = field ? d.changes.find((x) => x.field === field) : undefined;
  return c ? c.after : undefined;
}

/** Sostituzione in attesa di conferma che riguarda l'impiego (come nuovo o come sostituito). */
async function pendingReplacementOf(db: Tx, tenantId: string, systemId: string): Promise<CardContext['pendingReplacement']> {
  const open = await db
    .select({ id: tasks.id, systemId: tasks.systemId, rc: tasks.resolvesCondition })
    .from(tasks)
    .where(and(eq(tasks.tenantId, tenantId), eq(tasks.category, 'replacement_confirmation'), eq(tasks.status, 'open')));
  const t = open.find((x) => x.systemId === systemId || x.rc === `replaces:${systemId}`);
  if (!t) return null;
  const otherId = t.systemId === systemId ? (t.rc ?? '').replace(/^replaces:/, '') : t.systemId!;
  const [o] = await db.select({ id: aiSystems.id, code: aiSystems.code, name: aiSystems.name }).from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, otherId)));
  return o ? { taskId: t.id, role: t.systemId === systemId ? 'replaces' : 'replaced', other: o } : null;
}

async function loadSystemOr404(db: Tx, tenantId: string, rawId: unknown): Promise<SystemRow> {
  const id = pathId(rawId, 'Impiego');
  const s = await getSystem(db, tenantId, id);
  if (!s) throw notFound('Impiego');
  return s;
}

async function assertUserInTenant(db: Tx, tenantId: string, userId: string | null | undefined) {
  if (!userId) return;
  const [u] = await db.select({ id: users.id }).from(users).where(and(eq(users.tenantId, tenantId), eq(users.id, userId)));
  if (!u) throw validationError('ownerId non valido', { field: 'ownerId' });
}

async function assertApplicationInTenant(db: Tx, tenantId: string, id: string | null | undefined) {
  if (!id) return;
  const [a] = await db.select({ id: applications.id }).from(applications).where(and(eq(applications.tenantId, tenantId), eq(applications.id, id)));
  if (!a) throw validationError('applicationId non valido', { field: 'applicationId' });
}

async function tenantInfo(db: Tx, tenantId: string) {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  return t;
}

/** Valida le chiavi e i valori del profilo con il vocabolario del catalogo caricato. */
function validateProfile(profile: Record<string, unknown>, vocab: FactVocab) {
  for (const [k, v] of Object.entries(profile)) {
    if (PROFILE_RESERVED.has(k)) throw validationError(`Il fatto ${k} ha un campo proprio nella scheda`, { field: `profile.${k}` });
    const f = vocab.find((x) => x.key === `system.${k}`);
    if (!f) throw validationError(`Fatto del profilo sconosciuto: ${k}`, { field: `profile.${k}` });
    if (v === null) continue;
    if (f.type === 'boolean' && typeof v !== 'boolean') throw validationError(`Il fatto ${k} è booleano`, { field: `profile.${k}` });
    if (f.type === 'enum' && (typeof v !== 'string' || !(f.values ?? []).includes(v))) {
      throw validationError(`Valore non ammesso per ${k}`, { field: `profile.${k}`, allowed: f.values });
    }
    if (f.type === 'enumArray' && (!Array.isArray(v) || v.some((x) => !(f.values ?? []).includes(String(x))))) {
      throw validationError(`Valori non ammessi per ${k}`, { field: `profile.${k}`, allowed: f.values });
    }
  }
}

/** Il limite di durata si conta dall'AVVIO della sperimentazione, non da oggi (SEC-60, T-76). */
function validatePilot(status: string, pilotEndsOn: string | null | undefined, startedOn: string) {
  if (status !== 'pilot') return;
  if (!pilotEndsOn) throw validationError('Una sperimentazione richiede la data di fine (pilotEndsOn)', { field: 'pilotEndsOn' });
  if (pilotEndsOn < today()) throw validationError('La data di fine della sperimentazione è già passata', { field: 'pilotEndsOn' });
  if (pilotEndsOn > addDays(startedOn, MAX_PILOT_DAYS)) {
    throw validationError(`Una sperimentazione dura al massimo ${MAX_PILOT_DAYS} giorni dall'avvio (${startedOn})`, { field: 'pilotEndsOn' });
  }
}

function canEditSystem(p: Principal, s: SystemRow) {
  requirePermission(p, 'system.update');
  if (p.role === 'system_owner' && s.ownerId !== p.userId) throw forbidden('Puoi modificare solo gli impieghi di cui sei owner');
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

async function cardFor(db: Tx, tenantId: string, s: SystemRow) {
  const t = await tenantInfo(db, tenantId);
  const names = await userNames(db, tenantId);
  const app = s.applicationId
    ? (await db.select().from(applications).where(and(eq(applications.tenantId, tenantId), eq(applications.id, s.applicationId))))[0]
    : null;
  const chain = (await computeChains(db, tenantId, [s.id])).get(s.id);
  const openFacts = [...new Set((chain?.rows ?? []).flatMap((r) => r.unknownFacts))].sort();
  return systemCard(s, {
    names,
    tenant: t as CardContext['tenant'],
    application: app ? { id: app.id, name: app.name, vendorName: app.vendorName } : null,
    chain: chain?.summary,
    openFacts,
    declaration: await declarationView(db, tenantId, await pendingDeclaration(db, tenantId, s.id)),
    replacedBy:
      (
        await db
          .select({ id: aiSystems.id, code: aiSystems.code, name: aiSystems.name, lifecycleStatus: aiSystems.lifecycleStatus })
          .from(aiSystems)
          .where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.replacesSystemId, s.id)))
      )[0] ?? null,
    pendingReplacement: await pendingReplacementOf(db, tenantId, s.id),
    replaces: s.replacesSystemId
      ? (await db
          .select({ id: aiSystems.id, code: aiSystems.code, name: aiSystems.name, lifecycleStatus: aiSystems.lifecycleStatus })
          .from(aiSystems)
          .where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, s.replacesSystemId))))[0] ?? null
      : null,
  });
}

/**
 * Attività di presa visione per Compliance (o il CAIO) su ogni nuova sperimentazione (T-89): il sistema non può
 * riconoscere da solo "lo stesso uso" rifatto da un'altra persona o con un altro applicativo, quindi mostra la
 * nuova sperimentazione accanto alle altre recenti. Non blocca nulla.
 */
async function pilotReviewTask(db: Tx, p: Principal, s: SystemRow, replaced: SystemRow | null) {
  const people = await db
    .select({ id: users.id, role: users.role, name: users.name })
    .from(users)
    // giro 25 (T-232): mai chi ha le credenziali azzerate alla promozione e non ha ancora la password nuova
    .where(and(eq(users.tenantId, p.tenantId), eq(users.active, true), sql`not exists (select 1 from auth_accounts a where a.user_id = ${users.id} and ${NOT_READY})`))
    .orderBy(users.name);
  // giro 22 (T-225, stesso schema): la prima persona AMMESSA, non la prima in elenco: mai chi ha avviato la
  // sperimentazione né chi è legato a lui per origine (nei due versi)
  const linked = await originsOfActor(db, p.tenantId, p.userId);
  const free = (u: { id: string }) => u.id !== p.userId && !linked.has(u.id);
  const assignee = people.find((u) => u.role === 'compliance' && free(u)) ?? people.find((u) => u.role === 'caio' && free(u));
  const nameOf = (id: string | null) => (id ? people.find((u) => u.id === id)?.name ?? '—' : '—');
  const others = (await db.select().from(aiSystems).where(eq(aiSystems.tenantId, p.tenantId)))
    .filter((x) => x.id !== s.id && x.pilotStartedOn && ['pilot', 'suspended', 'retired'].includes(x.lifecycleStatus))
    .sort((a, b) => String(b.pilotStartedOn).localeCompare(String(a.pilotStartedOn)))
    .slice(0, 5);
  const apps = await db.select({ id: applications.id, name: applications.name }).from(applications).where(eq(applications.tenantId, p.tenantId));
  const appName = (id: string | null) => (id ? apps.find((a) => a.id === id)?.name ?? '—' : 'nessun applicativo');
  await db.insert(tasks).values({
    tenantId: p.tenantId,
    systemId: s.id,
    kind: 'action',
    category: 'pilot_review',
    module: 'registry',
    title: `Prendere visione della nuova sperimentazione «${s.name}»`,
    summaryTitle: `Nuova sperimentazione: ${s.name}`,
    contextLabel: `Sperimentazione · ${s.name}`,
    consequenceIfIgnored: 'La sperimentazione prosegue comunque: serve a riconoscere usi già sperimentati sotto un altro nome.',
    note: `Censita da ${p.name}, fino al ${s.pilotEndsOn ? dateText(s.pilotEndsOn) : '—'}. Verifica che non ripeta una sperimentazione già fatta o scaduta.`,
    facts: [
      { label: 'Responsabile', value: nameOf(s.ownerId) },
      { label: 'Applicativo', value: appName(s.applicationId) },
      // la registrazione breve invia solo la descrizione: vale come finalità quando questa manca
      { label: 'Finalità', value: s.purpose ?? s.description ?? 'non indicata' },
      { label: 'Durata', value: `dal ${dateText(s.pilotStartedOn!)} al ${dateText(s.pilotEndsOn!)}`, raw: `${s.pilotStartedOn}/${s.pilotEndsOn}` },
      ...(replaced ? [{ label: 'Sostituisce', value: `${replaced.code} · ${replaced.name}` }] : []),
      {
        label: 'Altre sperimentazioni recenti',
        value: others.length
          ? others.map((x) => `${x.code} · ${x.name} (${nameOf(x.ownerId)}, ${appName(x.applicationId)}, ${x.lifecycleStatus === 'pilot' ? `fino al ${dateText(x.pilotEndsOn!)}` : x.lifecycleStatus === 'suspended' ? 'scaduta' : 'ritirata'})`).join('; ')
          : 'nessuna',
      },
    ],
    dueDate: addDays(today(), 7),
    assigneeId: assignee?.id ?? null,
    // presa visione: chi ha creato la sperimentazione non resta "in attesa" di nulla
    allowedActions: [],
    gate: [],
    effects: [],
  });
}

/**
 * Sperimentazioni scadute e non ancora decise (sospese con la decisione del CAIO aperta) dello stesso
 * responsabile o applicativo (T-83).
 */
async function undecidedExpiredPilots(db: Tx, tenantId: string, people: string[], applicationId: string | null) {
  const open = await db
    .select({ taskId: tasks.id, systemId: tasks.systemId })
    .from(tasks)
    .where(and(eq(tasks.tenantId, tenantId), eq(tasks.category, 'pilot_expired'), eq(tasks.status, 'open')));
  const out: { id: string; code: string; name: string; taskId: string; pilotStartedOn: string | null }[] = [];
  for (const t of open) {
    if (!t.systemId) continue;
    const [s] = await db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, t.systemId)));
    if (!s || s.lifecycleStatus !== 'suspended') continue;
    const sameOwner = !!s.ownerId && people.includes(s.ownerId);
    const sameApp = !!applicationId && s.applicationId === applicationId;
    if (sameOwner || sameApp) out.push({ id: s.id, code: s.code, name: s.name, taskId: t.taskId, pilotStartedOn: s.pilotStartedOn });
  }
  return out;
}

export async function systemRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/systems', async (req) =>
    deps.tx(req, async (db, p) => {
      const q = parse(listQuery, req.query);
      const conds = [eq(aiSystems.tenantId, p.tenantId)];
      if (q.risk) conds.push(eq(aiSystems.riskLevel, q.risk));
      if (q.status) conds.push(eq(aiSystems.lifecycleStatus, q.status));
      if (q.category) conds.push(eq(aiSystems.aiActCategory, q.category));
      if (q.applicationId) conds.push(eq(aiSystems.applicationId, q.applicationId.toLowerCase()));
      if (q.ownerId) conds.push(eq(aiSystems.ownerId, q.ownerId.toLowerCase()));
      if (q.q) {
        const like = `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
        conds.push(or(ilike(aiSystems.name, like), ilike(aiSystems.code, like), ilike(aiSystems.description, like))!);
      }
      const rows = await db.select().from(aiSystems).where(and(...conds)).orderBy(aiSystems.code);
      const replacers = await db
        .select({ id: aiSystems.id, code: aiSystems.code, name: aiSystems.name, replaces: aiSystems.replacesSystemId })
        .from(aiSystems)
        .where(and(eq(aiSystems.tenantId, p.tenantId), sql`${aiSystems.replacesSystemId} is not null`));
      const chains = await computeChains(db, p.tenantId);
      const modules = await activeModules(db, p.tenantId);
      const attention = await attentionBySystem(db, p.tenantId, p.userId, chains, modules);
      const names = await userNames(db, p.tenantId);
      const apps = await db.select().from(applications).where(eq(applications.tenantId, p.tenantId));
      const insts = await db
        .select()
        .from(workflowInstances)
        .where(and(eq(workflowInstances.tenantId, p.tenantId), eq(workflowInstances.status, 'active')));
      return rows.map((s) => {
        const ch = chains.get(s.id);
        const inst = insts.find((i) => i.systemId === s.id);
        const a = apps.find((x) => x.id === s.applicationId);
        return {
          id: s.id,
          code: s.code,
          name: s.name,
          shortName: s.shortName ?? shortNameOf(s.name),
          description: s.description,
          applicationId: s.applicationId,
          applicationName: a?.name ?? null,
          riskLevel: s.riskLevel,
          aiActCategory: s.aiActCategory,
          aiActClassStatus: s.aiActClassStatus,
          aiActRoles: s.aiActRoles ?? null,
          roleVerifiedAt: s.roleVerifiedAt,
          lifecycleStatus: s.lifecycleStatus,
          pilotEndsOn: s.pilotEndsOn,
          ownerId: s.ownerId,
          ownerName: s.ownerId ? names.get(s.ownerId) ?? null : null,
          providerName: s.providerName,
          systemType: s.systemType,
          attention: attention.get(s.id)?.attention ?? 'ok',
          note: attention.get(s.id)?.note ?? OK_NOTE,
          compliance: ch?.summary ?? emptySummary(),
          openFacts: [...new Set((ch?.rows ?? []).flatMap((r) => r.unknownFacts))].sort(),
          replacesSystemId: s.replacesSystemId,
          replacedBy: ((r) => (r ? { id: r.id, code: r.code, name: r.name } : null))(replacers.find((r) => r.replaces === s.id)),
          activeWorkflow: inst && modules.has(inst.module)
            ? { id: inst.id, type: inst.definitionKey, currentStep: inst.currentStepIndex + 1 }
            : null,
          updatedAt: iso(s.updatedAt),
        };
      });
    }),
  );

  app.post('/systems', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      requirePermission(p, 'system.create');
      const body = parse(createSchema, req.body);
      await expirePilots(db, p.tenantId);
      const t = await tenantInfo(db, p.tenantId);
      const ownerId = body.ownerId === undefined ? p.userId : body.ownerId?.toLowerCase() ?? null;
      await assertUserInTenant(db, p.tenantId, ownerId);
      // T-192 (SoD-AUD-6): un auditor non è mai responsabile di un impiego
      await assignField(db, p.tenantId, 'routes/systems.ts#editableFields.ownerId', ownerId, {});
      const classification = CLASSIFICATION_FIELDS.filter((f) => f in body);
      if (classification.length && !['compliance', 'caio'].includes(p.role)) {
        throw forbidden('Categoria AI Act e livello di rischio sono proposti da Compliance');
      }
      if (body.profile) validateProfile(body.profile, t.profileFacts);
      const status = body.lifecycleStatus ?? 'draft';

      // applicativo: per id oppure per nome (creato se non esiste)
      let applicationId = body.applicationId?.toLowerCase() ?? null;
      await assertApplicationInTenant(db, p.tenantId, applicationId);
      if (!applicationId && body.applicationName) {
        const [existing] = await db
          .select()
          .from(applications)
          .where(and(eq(applications.tenantId, p.tenantId), eq(applications.name, body.applicationName)));
        applicationId = existing?.id ?? (await db.insert(applications).values({ tenantId: p.tenantId, name: body.applicationName, vendorName: body.providerName ?? null }).returning())[0].id;
      }

      // impiego sostituito (legame esplicito) e sperimentazioni scadute non decise (T-83)
      const replacesSystemId = body.replacesSystemId?.toLowerCase() ?? null;
      let replaced: SystemRow | null = null;
      if (replacesSystemId) {
        replaced = (await getSystem(db, p.tenantId, replacesSystemId)) ?? null;
        if (!replaced) throw validationError('replacesSystemId non valido', { field: 'replacesSystemId' });
        // con un esame del Wizard aperto l'impiego non si sostituisce (T-100)
        await assertNoOpenWizardReview(db, p.tenantId, replaced.id, 'la sostituzione dell’impiego');
        // già sostituito: lo si dice prima di ogni altro controllo (la sostituita ora è ritirata, T-91)
        const [by] = await db
          .select({ id: aiSystems.id, code: aiSystems.code, name: aiSystems.name })
          .from(aiSystems)
          .where(and(eq(aiSystems.tenantId, p.tenantId), eq(aiSystems.replacesSystemId, replaced.id)));
        if (by) {
          throw new AppError(409, 'SYSTEM_ALREADY_REPLACED', `${replaced.code} · ${replaced.name} è già stato sostituito da ${by.code} · ${by.name}`, {
            systemId: replaced.id,
            replacedBy: by.id,
          });
        }
      }
      let startedOn = today();
      if (replaced) {
        // la sostituzione di una sperimentazione scaduta e non decisa spetta alla decisione del CAIO (T-88)
        const [undecided] = await db
          .select({ id: tasks.id })
          .from(tasks)
          .where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.systemId, replaced.id), eq(tasks.category, 'pilot_expired'), eq(tasks.status, 'open')));
        if (undecided) {
          throw new AppError(
            409,
            'PILOT_EXPIRED_UNDECIDED',
            `La sperimentazione ${replaced.code} · ${replaced.name} è scaduta e attende la decisione del CAIO: non si sostituisce prima di quella decisione`,
            { systemId: replaced.id, code: replaced.code, name: replaced.name, taskId: undecided.id },
          );
        }
      }
      if (status === 'pilot') {
        const expired = await undecidedExpiredPilots(db, p.tenantId, [...new Set([p.userId, ownerId].filter(Boolean) as string[])], applicationId);
        const other = expired[0];
        if (other) {
          throw new AppError(
            409,
            'PILOT_EXPIRED_UNDECIDED',
            `La sperimentazione ${other.code} · ${other.name} è scaduta e attende la decisione del CAIO: una nuova sperimentazione dello stesso responsabile o applicativo si apre solo dopo quella decisione`,
            { systemId: other.id, code: other.code, name: other.name, taskId: other.taskId },
          );
        }
        if (replaced?.pilotStartedOn) {
          // chi sostituisce una sperimentazione ne continua il periodo e non va oltre la sua scadenza (T-88)
          startedOn = replaced.pilotStartedOn;
          const limit = replaced.lifecycleStatus === 'pilot' ? replaced.pilotEndsOn : null;
          if (!limit || (body.pilotEndsOn && body.pilotEndsOn > limit)) {
            throw validationError(
              limit
                ? `La sperimentazione sostitutiva non può andare oltre la scadenza di quella che sostituisce (${limit})`
                : 'Una sperimentazione conclusa non si sostituisce con un\'altra sperimentazione: va avviato l\'onboarding',
              { field: 'pilotEndsOn' },
            );
          }
        }
      }
      validatePilot(status, body.pilotEndsOn, startedOn);

      // codice progressivo per tenant, mai riassegnato (le righe non si cancellano)
      await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'systems:' + p.tenantId}))`);
      if (replaced) {
        // un impiego si sostituisce una sola volta (T-88); l'indice unico lo garantisce anche in concorrenza
        const [already] = await db
          .select({ id: aiSystems.id, code: aiSystems.code, name: aiSystems.name })
          .from(aiSystems)
          .where(and(eq(aiSystems.tenantId, p.tenantId), eq(aiSystems.replacesSystemId, replaced.id)));
        if (already) {
          throw new AppError(409, 'SYSTEM_ALREADY_REPLACED', `${replaced.code} · ${replaced.name} è già stato sostituito da ${already.code} · ${already.name}`, {
            systemId: replaced.id,
            replacedBy: already.id,
          });
        }
      }
      // sostituire un impiego in esercizio richiede la conferma di Compliance (T-91): il legame nasce alla conferma
      const replacementNeedsConfirmation = !!replaced && !REPLACEABLE_AT_ONCE.has(replaced.lifecycleStatus);
      const [{ max }] = await db
        .select({ max: sql<string | null>`max(case when ${aiSystems.code} ~ '^[0-9]+$' then ${aiSystems.code}::int end)` })
        .from(aiSystems)
        .where(eq(aiSystems.tenantId, p.tenantId));
      const code = String((Number(max) || 0) + 1).padStart(3, '0');
      // i fatti dichiarati non entrano con l'inserimento: l'impiego nasce con l'esito prudente (fatti ignoti) e
      // i fatti che riducono gli obblighi restano una proposta da confermare (SEC-67, T-82)
      const {
        applicationName: _n,
        lifecycleStatus: _l,
        replacesSystemId: _r,
        personalData,
        specialCategories,
        aiActRoles,
        profile: declaredProfile,
        aiActCategory,
        highRiskRoute,
        annexIIIPoint,
        art25RoleShift,
        ...fields
      } = body;
      const [s] = await db
        .insert(aiSystems)
        .values({
          ...fields,
          shortName: fields.shortName ?? shortNameOf(fields.name), // giro 18 (voce 14)
          profile: {},
          applicationId,
          ownerId,
          tenantId: p.tenantId,
          code,
          lifecycleStatus: status,
          // classificazione indicata: "proposta" anche se la categoria resta in attesa di conferma
          aiActClassStatus: classification.length ? 'proposed' : null,
          pilotEndsOn: status === 'pilot' ? body.pilotEndsOn ?? null : null,
          pilotStartedOn: status === 'pilot' ? startedOn : null,
          replacesSystemId: replacementNeedsConfirmation ? null : replacesSystemId,
        })
        .returning();
      await recordEvent(db, p, p.tenantId, {
        action: 'system.created',
        entityType: 'ai_system',
        entityId: s.id,
        systemId: s.id,
        summary: `Censito l'impiego ${s.code} · ${s.name} (${status === 'pilot' ? `sperimentazione fino al ${s.pilotEndsOn}` : 'bozza'})${replaced ? `; sostituisce ${replaced.code} · ${replaced.name}` : ''}`,
        after: { ...body, code },
      });
      const evaluation = await evaluateSystem(db, p.tenantId, s.id, p, { reason: 'Censimento dell’impiego' });
      const declared: Record<string, unknown> = {};
      if (personalData !== undefined) declared.personalData = personalData;
      if (specialCategories !== undefined) declared.specialCategories = specialCategories;
      if (aiActRoles !== undefined) declared.aiActRoles = aiActRoles;
      for (const [k, v] of Object.entries(declaredProfile ?? {})) declared[`profile.${k}`] = v;
      // anche la classificazione AI Act indicata al censimento: se riduce gli obblighi resta proposta (T-87)
      if (aiActCategory !== undefined) declared.aiActCategory = aiActCategory;
      if (highRiskRoute !== undefined) declared.highRiskRoute = highRiskRoute;
      if (annexIIIPoint !== undefined) declared.annexIIIPoint = annexIIIPoint;
      if (art25RoleShift !== undefined) declared.art25RoleShift = art25RoleShift;
      const locked = (await lockSystem(db, p.tenantId, s.id))!;
      const declaredResult = await submitChanges({ db, tenantId: p.tenantId, actor: p }, locked, declared, 'Dati dichiarati al censimento', {
        mode: 'creation',
        roleVerified: !!aiActRoles?.length,
      });
      // ogni nuova sperimentazione passa sotto gli occhi di Compliance, senza bloccarla (T-89)
      if (status === 'pilot') await pilotReviewTask(db, p, s, replaced);
      // la sostituita esce dallo stato attivo (T-91): subito se è una bozza o una sperimentazione, alla conferma se è in esercizio
      if (replaced) {
        if (replacementNeedsConfirmation) await requestReplacementConfirmation({ db, tenantId: p.tenantId, actor: p }, s, replaced);
        else await retireReplaced({ db, tenantId: p.tenantId, actor: p }, s, replaced);
      }
      // una sperimentazione non avvia l'onboarding: andrà autorizzata all'esercizio prima della scadenza
      const inst = status === 'pilot' ? null : await startWorkflow({ db, tenantId: p.tenantId, actor: p }, { key: 'system_onboarding', systemId: s.id });
      const fresh = (await getSystem(db, p.tenantId, s.id))!;
      reply.status(201);
      return {
        ...(await cardFor(db, p.tenantId, fresh)),
        workflowId: inst?.id ?? null,
        applicableRequirements: declaredResult.obligations
          ? declaredResult.obligations.applicable + declaredResult.obligations.undetermined
          : evaluation.applicable + evaluation.undetermined,
      };
    }),
  );

  app.get('/systems/:id', async (req) =>
    deps.tx(req, async (db, p) => {
      const s = await loadSystemOr404(db, p.tenantId, (req.params as any).id);
      // MVP 2 (0.7.0): riquadro incidenti dell'impiego (null se il presidio non è attivo)
      const incidentsBlock = (await activeModules(db, p.tenantId)).has('incidents') ? await systemIncidentsBlock(db, p.tenantId, s.id) : null;
      // MVP 2, tappa 2 (0.9.0): fornitori dell'impiego (null se il presidio non è attivo)
      const vendorsBlock = (await activeModules(db, p.tenantId)).has('vendors') ? await systemVendorsBlock(db, p.tenantId, s.id) : null;
      return { ...(await cardFor(db, p.tenantId, s)), incidents: incidentsBlock, vendors: vendorsBlock };
    }),
  );

  app.patch('/systems/:id', async (req) =>
    deps.tx(req, async (db, p) => {
      // la riga dell'impiego resta bloccata per tutta la modifica: due PATCH concorrenti si serializzano (SEC-67)
      const found = await loadSystemOr404(db, p.tenantId, (req.params as any).id);
      const s = (await lockSystem(db, p.tenantId, found.id))!;
      canEditSystem(p, s);
      const body = parse(patchSchema, req.body);
      const { rationale, roleVerified, profile, ...fields } = body;
      if (Object.keys(fields).length === 0 && !profile && !roleVerified) throw validationError('Nessun campo da modificare');
      const t = await tenantInfo(db, p.tenantId);
      if (fields.ownerId !== undefined) {
        fields.ownerId = fields.ownerId?.toLowerCase() ?? null;
        await assertUserInTenant(db, p.tenantId, fields.ownerId);
        // T-192 (SoD-AUD-6/7): il nuovo responsabile non è un auditor né chi verifica l'impiego in una verifica aperta
        if (fields.ownerId !== s.ownerId) await assignField(db, p.tenantId, 'routes/systems.ts#editableFields.ownerId', fields.ownerId, { systemId: s.id });
      }
      if (fields.applicationId !== undefined) {
        fields.applicationId = fields.applicationId?.toLowerCase() ?? null;
        await assertApplicationInTenant(db, p.tenantId, fields.applicationId);
      }
      if (profile) validateProfile(profile, t.profileFacts);
      if (fields.pilotEndsOn !== undefined) {
        if (s.lifecycleStatus !== 'pilot') throw new AppError(409, 'NOT_A_PILOT', 'La data di fine si imposta solo su un impiego in sperimentazione');
        validatePilot('pilot', fields.pilotEndsOn, s.pilotStartedOn ?? today());
      }
      const classification = CLASSIFICATION_FIELDS.filter((f) => f in fields);
      // la classificazione la propone Compliance (o il CAIO), mai l'owner dell'impiego
      if (classification.length && !['compliance', 'caio'].includes(p.role)) {
        throw forbidden('Categoria AI Act e livello di rischio sono proposti da Compliance');
      }
      if (classification.length && !['draft', 'pilot', 'onboarding'].includes(s.lifecycleStatus)) {
        throw new AppError(409, 'CLASSIFICATION_REQUIRES_WORKFLOW', 'Classificazione e rischio di un impiego in esercizio cambiano solo tramite workflow');
      }

      // richieste di modifica (i fatti del profilo diventano campi `profile.<fatto>`): le dichiarazioni che
      // riducono obblighi o cambiano ruolo, categoria, owner o durata della sperimentazione restano proposte (SEC-61)
      const requested: Record<string, unknown> = { ...fields };
      for (const [k, v] of Object.entries(profile ?? {})) requested[`profile.${k}`] = v;
      // con un esame del Wizard aperto, categoria, ruolo e fatti si decidono solo con l'esame (T-93, SEC-W18)
      if (Object.keys(requested).some((f) => isDeclarative(f) || CLASSIFICATION_FIELDS.includes(f)) || roleVerified) {
        await assertNoOpenWizardReview(db, p.tenantId, s.id, 'la classificazione, il ruolo e i fatti del profilo');
      }
      const r = await submitChanges({ db, tenantId: p.tenantId, actor: p }, s, requested, rationale, { roleVerified: roleVerified === true });
      const fresh = (await getSystem(db, p.tenantId, s.id))!;
      return {
        ...(await cardFor(db, p.tenantId, fresh)),
        change: {
          relevant: r.relevant.length > 0,
          changedFields: r.applied,
          workflowId: r.workflowId,
          obligations: r.obligations,
          declaration: r.declaration,
        },
      };
    }),
  );

  app.get('/systems/:id/compliance-chain', async (req) =>
    deps.tx(req, async (db, p) => {
      const s = await loadSystemOr404(db, p.tenantId, (req.params as any).id);
      const chains = (await computeChains(db, p.tenantId, [s.id])).get(s.id);
      return {
        summary: chains?.summary ?? emptySummary(),
        rows: chains?.rows ?? [],
        applicability: {
          ...(chains?.applicability ?? { confirmedByName: null, confirmedAt: null }),
          rulesVersion: s.applicabilityRulesVersion,
          catalogVersion: s.applicabilityCatalogVersion,
          evaluatedAt: iso(s.applicabilityEvaluatedAt),
          provisional: s.aiActClassStatus !== 'confirmed',
          openFacts: [...new Set((chains?.rows ?? []).flatMap((r) => r.unknownFacts))].sort(),
        },
      };
    }),
  );

  // Tutti i controlli dell'impiego, con i requisiti che li richiamano
  app.get('/systems/:id/controls', async (req) =>
    deps.tx(req, async (db, p) => {
      const s = await loadSystemOr404(db, p.tenantId, (req.params as any).id);
      const names = await userNames(db, p.tenantId);
      const rows = await db
        .select()
        .from(controls)
        .where(and(eq(controls.tenantId, p.tenantId), eq(controls.systemId, s.id)))
        .orderBy(controls.createdAt);
      const reqs = await db.select({ code: requirements.code, reference: requirements.reference, controlCodes: requirements.controlCodes }).from(requirements).where(eq(requirements.tenantId, p.tenantId));
      return rows.map((c) => {
        const refs = reqs.filter((r) => r.controlCodes[0] === c.templateCode);
        return {
          id: c.id,
          title: c.title,
          templateCode: c.templateCode,
          requirementCodes: refs.map((r) => r.code),
          requirementReference: refs[0]?.reference ?? null,
          evidenceKind: c.evidenceKind,
          ownerName: (c.ownerId && names.get(c.ownerId)) || c.ownerLabel || null,
          dueDate: c.dueDate,
        };
      });
    }),
  );

  app.get('/systems/:id/workflow', async (req, reply) =>
    deps.tx(req, async (db, p) => {
      const s = await loadSystemOr404(db, p.tenantId, (req.params as any).id);
      const modules = await activeModules(db, p.tenantId);
      // MVP 2, tappa 2: le verifiche dei fornitori hanno l'impiego ma non sono il suo percorso: vanno in `others`
      const vendorFirst = (i: { subjectType: string | null }) => (i.subjectType && ['vendor_assessment', 'vendor_dispute', 'contract'].includes(i.subjectType) ? 1 : 0);
      const active = (await activeInstancesForSystem(db, p.tenantId, s.id))
        .filter((i) => modules.has(i.module))

        .sort((a, b) => vendorFirst(a) - vendorFirst(b) || b.startedAt.getTime() - a.startedAt.getTime());
      if (active.length === 0) {
        reply.type('application/json; charset=utf-8');
        return reply.send('null');
      }
      const v = await describeWorkflow(db, p.tenantId, active[0], p.userId);
      return { ...v, others: active.slice(1).map((i) => ({ id: i.id, type: i.definitionKey })) };
    }),
  );

  app.get('/systems/:id/audit-trail', async (req) =>
    deps.tx(req, async (db, p) => {
      const s = await loadSystemOr404(db, p.tenantId, (req.params as any).id);
      const q = parse(auditQuery, req.query);
      const conds = [eq(auditEvents.tenantId, p.tenantId), eq(auditEvents.systemId, s.id)];
      if (q.before) conds.push(lt(auditEvents.seq, q.before));
      const rows = await db
        .select()
        .from(auditEvents)
        .where(and(...conds))
        .orderBy(desc(auditEvents.seq))
        .limit(q.limit + 1);
      // T-178: le voci del presidio «Sorveglianza umana» solo a chi le può vedere (S.2); la pagina resta quella del
      // registro (nextBefore = ultima voce letta), anche se qualche voce è stata tolta
      const page = rows.slice(0, q.limit);
      const items = await auditItemsView(db, p.tenantId, await filterAuditForViewer(db, p, page), p.role);
      return { items, nextBefore: rows.length > q.limit ? page[page.length - 1].seq : null };
    }),
  );
}

