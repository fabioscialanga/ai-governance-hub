/**
 * Presidio Fornitori — anagrafica, collegamento agli impieghi, documenti, verifica per impiego, pareri
 * (`03-fornitori.md` §2.1–2.3, §3.1, §4.1–4.2). Ogni regola è qui, lato server; ogni scrittura ha il suo evento di
 * registro nella stessa transazione.
 */
import { and, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Executor, Tx } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { aiSystems, applications, requirements, systemRequirements, tasks, users } from '../db/schema.js';
import {
  vendorAssessmentAnswers,
  vendorAssessments,
  vendorDocuments,
  vendorOpinions,
  vendors,
  vendorSystemLinks,
  type OwnTest,
} from '../db/schema-vendors.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, forbidden, notFound, validationError } from '../errors.js';
import { enqueueNotification } from '../notifications/index.js';
import { completeStepFor, getInstance, loadDefinitionById, startWorkflow } from '../workflow/engine.js';
import { hasQualifier } from '../mvp3/common/access.js';
import { activeModules } from '../domain/modules.js';
import { assertAllowed, assignField, decideVendorAct, pickDecider } from '../domain/policy.js';
import { fixedClock, now, romeDay } from '../util/clock.js';
import { addDays, today as refToday } from '../util/dates.js';
import {
  computeDimensions,
  isEu,
  proposeCriticality,
  proposedReliability,
  QUESTIONNAIRE_VERSION,
  QUESTIONS,
  RELIABILITY_ORDER,
  relevantQuestions,
  suggestVendorName,
  type AssessmentFacts,
} from './rules.js';
import { activeUserFromBody, assertCanMeasure, canViewVendor, hasRole, ownSystemIds, requireRole, systemFromBody, VENDOR_PERMS, type VendorRow } from './access.js';
import { servedSystemIds } from './subject.js';

export type Ctx = { db: Tx; tenantId: string; actor: Principal };
export const vToday = () => {
  const f = fixedClock();
  return f ? romeDay(f) : refToday();
};

// ---------------------------------------------------------------- anagrafica

async function systemFacts(db: Executor, tenantId: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), inArray(aiSystems.id, ids)));
  return rows.map((s) => ({
    aiActCategory: s.aiActCategory,
    // prudenza: un fatto ignoto vale come «sì»
    affectsPersons: s.profile?.affectsNaturalPersons !== false,
    personalData: s.personalData !== false,
  }));
}

export async function proposedCriticalityOf(db: Executor, tenantId: string, vendorId: string | null): Promise<'high' | 'medium' | 'low'> {
  if (!vendorId) return 'low';
  return proposeCriticality(await systemFacts(db, tenantId, await servedSystemIds(db, tenantId, vendorId)));
}

export type VendorInput = {
  name: string;
  legalName?: string;
  vatCode?: string;
  country?: string;
  kind: string;
  criticality?: string;
  criticalityRationale?: string;
  relationshipOwnerId: string;
  note?: string;
};

async function assertNameFree(db: Executor, tenantId: string, name: string, exceptId?: string) {
  const rows = await db.select({ id: vendors.id }).from(vendors).where(and(eq(vendors.tenantId, tenantId), sql`lower(${vendors.name}) = lower(${name})`));
  if (rows.some((r) => r.id !== exceptId)) throw conflict('VENDOR_NAME_TAKEN', 'Esiste già un fornitore con questo nome', { field: 'name' });
}

export async function createVendor(ctx: Ctx, input: VendorInput): Promise<VendorRow> {
  requireRole(ctx.actor, VENDOR_PERMS.manage, 'Registrano i fornitori Procurement o il CAIO');
  await assertNameFree(ctx.db, ctx.tenantId, input.name);
  await assignField(ctx.db, ctx.tenantId, 'routes/vendors.ts#vendorBody.relationshipOwnerId', input.relationshipOwnerId.toLowerCase(), {}); // T-192 (SoD-AUD-6)
  await activeUserFromBody(ctx.db, ctx.tenantId, input.relationshipOwnerId, 'relationshipOwnerId', ['caio', 'procurement', 'compliance', 'security', 'system_owner']);
  const proposed = 'low';
  const criticality = input.criticality ?? proposed;
  if (criticality !== proposed && !input.criticalityRationale) {
    throw validationError('La criticità è diversa da quella proposta dalla piattaforma: indica la motivazione', { field: 'criticalityRationale', proposed });
  }
  const t = now();
  const [v] = await ctx.db
    .insert(vendors)
    .values({
      tenantId: ctx.tenantId,
      name: input.name,
      legalName: input.legalName ?? null,
      vatCode: input.vatCode ?? null,
      country: input.country?.toUpperCase() ?? null,
      kind: input.kind,
      criticality,
      criticalityProposed: proposed,
      criticalityRationale: input.criticalityRationale ?? null,
      relationshipOwnerId: input.relationshipOwnerId.toLowerCase(),
      status: 'active',
      note: input.note ?? null,
      createdBy: ctx.actor.userId,
      createdAt: t,
      updatedAt: t,
    })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.created',
    entityType: 'vendor',
    entityId: v.id,
    summary: `Registrato il fornitore ${v.name}`,
    rationale: input.criticalityRationale ?? null,
    after: { name: v.name, kind: v.kind, criticality, criticalityProposed: proposed, relationshipOwnerId: v.relationshipOwnerId },
  });
  // gli applicativi con questo fornitore dichiarato si collegano al record confermato (§2.1, migrazione guidata)
  const apps = await ctx.db.select().from(applications).where(and(eq(applications.tenantId, ctx.tenantId), isNull(applications.vendorId)));
  const matching = apps.filter((a) => suggestVendorName(a.vendorName)?.toLowerCase() === v.name.toLowerCase());
  for (const a of matching) {
    await ctx.db.update(applications).set({ vendorId: v.id }).where(and(eq(applications.tenantId, ctx.tenantId), eq(applications.id, a.id)));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'application.vendor_linked',
      entityType: 'application',
      entityId: a.id,
      summary: `Applicativo ${a.name} collegato al fornitore ${v.name} (fornitore dichiarato: «${a.vendorName}»)`,
      after: { vendorId: v.id },
    });
  }
  return v;
}

export async function patchVendor(ctx: Ctx, v: VendorRow, body: Partial<VendorInput> & { note?: string | null }): Promise<VendorRow> {
  requireRole(ctx.actor, VENDOR_PERMS.manage, 'Modificano i fornitori Procurement o il CAIO');
  if (body.name !== undefined && body.name !== v.name) await assertNameFree(ctx.db, ctx.tenantId, body.name, v.id);
  if (body.relationshipOwnerId) await assignField(ctx.db, ctx.tenantId, 'routes/vendors.ts#vendorPatch.relationshipOwnerId', body.relationshipOwnerId.toLowerCase(), {}); // T-192 (SoD-AUD-6)
  if (body.relationshipOwnerId) await activeUserFromBody(ctx.db, ctx.tenantId, body.relationshipOwnerId, 'relationshipOwnerId', ['caio', 'procurement', 'compliance', 'security', 'system_owner']);
  const proposed = await proposedCriticalityOf(ctx.db, ctx.tenantId, v.id);
  const criticality = body.criticality ?? v.criticality;
  const rationale = body.criticalityRationale ?? (body.criticality ? null : v.criticalityRationale);
  if (criticality !== proposed && !rationale) throw validationError('La criticità è diversa da quella proposta dalla piattaforma: indica la motivazione', { field: 'criticalityRationale', proposed });
  const patch: Partial<typeof vendors.$inferInsert> = {};
  for (const k of ['name', 'legalName', 'vatCode', 'kind', 'note'] as const) if (body[k] !== undefined) (patch as Record<string, unknown>)[k] = body[k];
  if (body.country !== undefined) patch.country = body.country ? body.country.toUpperCase() : null;
  if (body.relationshipOwnerId) patch.relationshipOwnerId = body.relationshipOwnerId.toLowerCase();
  patch.criticality = criticality;
  patch.criticalityProposed = proposed;
  patch.criticalityRationale = criticality === proposed ? null : rationale;
  const changed = Object.keys(patch).filter((k) => (v as Record<string, unknown>)[k] !== (patch as Record<string, unknown>)[k]);
  if (!changed.length) return v;
  const [u] = await ctx.db
    .update(vendors)
    .set({ ...patch, updatedAt: now(), rowVersion: v.rowVersion + 1 })
    .where(and(eq(vendors.tenantId, ctx.tenantId), eq(vendors.id, v.id)))
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.updated',
    entityType: 'vendor',
    entityId: v.id,
    summary: `${v.name}: modificati ${changed.join(', ')}`,
    rationale: patch.criticalityRationale ?? null,
    before: Object.fromEntries(changed.map((k) => [k, (v as Record<string, unknown>)[k] ?? null])),
    after: Object.fromEntries(changed.map((k) => [k, (patch as Record<string, unknown>)[k] ?? null])),
  });
  return u;
}

/** Fornitori suggeriti dai valori dichiarati negli applicativi e negli impieghi, non ancora registrati (§2.1). */
export async function vendorSuggestions(db: Executor, tenantId: string) {
  const existing = new Set((await db.select({ name: vendors.name }).from(vendors).where(eq(vendors.tenantId, tenantId))).map((r) => r.name.toLowerCase()));
  const out = new Map<string, { name: string; sources: { type: 'application' | 'system'; id: string; label: string; declared: string }[] }>();
  const add = (raw: string | null, src: { type: 'application' | 'system'; id: string; label: string }) => {
    const name = suggestVendorName(raw);
    if (!name || existing.has(name.toLowerCase())) return;
    const k = name.toLowerCase();
    if (!out.has(k)) out.set(k, { name, sources: [] });
    out.get(k)!.sources.push({ ...src, declared: raw! });
  };
  for (const a of await db.select().from(applications).where(eq(applications.tenantId, tenantId))) add(a.vendorName, { type: 'application', id: a.id, label: a.name });
  for (const s of await db.select({ id: aiSystems.id, name: aiSystems.name, providerName: aiSystems.providerName }).from(aiSystems).where(eq(aiSystems.tenantId, tenantId))) {
    add(s.providerName, { type: 'system', id: s.id, label: s.name });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- documenti

export async function documentFromBody(db: Executor, tenantId: string, vendorId: string, id: string | null | undefined, field: string) {
  if (!id) return null;
  const [d] = await db.select().from(vendorDocuments).where(and(eq(vendorDocuments.tenantId, tenantId), eq(vendorDocuments.id, id.toLowerCase())));
  if (!d || d.vendorId !== vendorId) throw validationError('Il documento indicato non appartiene a questo fornitore nella tua organizzazione', { field });
  return d;
}

export async function storeDocument(
  ctx: Ctx,
  v: VendorRow,
  file: { storageKey: string; sha256: string; mimeType: string; sizeBytes: number; filename: string },
  meta: { purpose: string; kind: string; provenance: string; title: string; ownerId?: string | null },
) {
  const [d] = await ctx.db
    .insert(vendorDocuments)
    .values({ tenantId: ctx.tenantId, vendorId: v.id, ...meta, ownerId: meta.ownerId ?? null, ...file, uploadedBy: ctx.actor.userId, uploadedAt: now() })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.document_uploaded',
    entityType: 'vendor',
    entityId: v.id,
    summary: `${v.name}: caricato il documento «${meta.title}»`,
    after: { documentId: d.id, sha256: d.sha256, kind: d.kind, provenance: d.provenance, purpose: d.purpose, sizeBytes: d.sizeBytes, mimeType: d.mimeType },
  });
  return d;
}

/** Chi può caricare documenti di un fornitore: chi istruisce, misura, contesta o gestisce il presidio. */
export async function assertCanUpload(db: Executor, p: Principal, v: VendorRow): Promise<void> {
  if (hasRole(p, ['caio', 'procurement', 'security', 'compliance'])) return;
  if (p.role === 'system_owner') return assertCanMeasure(db, p, v.id);
  throw forbidden('Non puoi caricare documenti dei fornitori');
}

// ---------------------------------------------------------------- collegamento agli impieghi

export async function linkSystem(ctx: Ctx, v: VendorRow, input: { systemId: string; role: string; solutionName: string; solutionVersion: string; rationale: string }) {
  requireRole(ctx.actor, VENDOR_PERMS.manage, 'Collegano i fornitori agli impieghi Procurement o il CAIO');
  const s = await systemFromBody(ctx.db, ctx.tenantId, input.systemId);
  // «adeguata solo per alcuni usi»: un impiego che incide su persone o ad alto rischio non rientra negli usi ammessi
  const limited = await ctx.db
    .select()
    .from(vendorAssessments)
    .where(and(eq(vendorAssessments.tenantId, ctx.tenantId), eq(vendorAssessments.vendorId, v.id), eq(vendorAssessments.status, 'decided'), eq(vendorAssessments.outcome, 'fit_for_limited_uses')));
  const sensitive = s.aiActCategory === 'high_risk' || s.profile?.affectsNaturalPersons !== false;
  if (limited.length && sensitive) {
    throw conflict('USE_NOT_ALLOWED', `${v.name} è adeguato solo per alcuni usi («${limited[0].allowedUses ?? 'usi indicati nella decisione'}»): ${s.name} incide su persone o è ad alto rischio e non rientra negli usi ammessi. Serve una nuova verifica decisa.`, {
      allowedUses: limited.map((a) => a.allowedUses),
      assessmentIds: limited.map((a) => a.id),
    });
  }
  const dup = await ctx.db
    .select({ id: vendorSystemLinks.id })
    .from(vendorSystemLinks)
    .where(and(eq(vendorSystemLinks.tenantId, ctx.tenantId), eq(vendorSystemLinks.vendorId, v.id), eq(vendorSystemLinks.systemId, s.id), eq(vendorSystemLinks.role, input.role), isNull(vendorSystemLinks.validUntil)));
  if (dup.length) throw conflict('LINK_EXISTS', `${s.name} è già collegato a ${v.name} con questo ruolo`);
  const [link] = await ctx.db
    .insert(vendorSystemLinks)
    .values({ tenantId: ctx.tenantId, systemId: s.id, vendorId: v.id, role: input.role, solutionName: input.solutionName, solutionVersion: input.solutionVersion, validFrom: vToday(), rationale: input.rationale, createdBy: ctx.actor.userId, createdAt: now() })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.system_linked',
    entityType: 'vendor',
    entityId: v.id,
    systemId: s.id,
    summary: `${s.name} usa ${v.name} (${input.solutionName} ${input.solutionVersion})`,
    rationale: input.rationale,
    after: { linkId: link.id, role: input.role, solutionName: input.solutionName, solutionVersion: input.solutionVersion },
  });
  // la criticità proposta si ricalcola; quella confermata resta della persona (cambia solo con PATCH motivato)
  const proposed = await proposedCriticalityOf(ctx.db, ctx.tenantId, v.id);
  if (proposed !== v.criticalityProposed) {
    await ctx.db.update(vendors).set({ criticalityProposed: proposed, updatedAt: now() }).where(and(eq(vendors.tenantId, ctx.tenantId), eq(vendors.id, v.id)));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'vendor.criticality_proposed', entityType: 'vendor', entityId: v.id, summary: `${v.name}: criticità proposta «${proposed}» (era «${v.criticalityProposed}»), da confermare`, before: { proposed: v.criticalityProposed }, after: { proposed, confirmed: v.criticality } });
  }
  const req = await requestAssessmentIfMissing(ctx, v, s);
  return { link, ...req };
}

/** §2.2: un nuovo uso senza verifica decisa per la coppia → evento `vendor.new_use_detected` e attività a Procurement. */
export async function requestAssessmentIfMissing(ctx: Ctx, v: VendorRow, s: typeof aiSystems.$inferSelect): Promise<{ assessmentRequested: boolean; taskId: string | null }> {
  const t = vToday();
  const rows = await ctx.db.select().from(vendorAssessments).where(and(eq(vendorAssessments.tenantId, ctx.tenantId), eq(vendorAssessments.vendorId, v.id), eq(vendorAssessments.systemId, s.id)));
  const covered = rows.some((a) => ['draft', 'in_review'].includes(a.status) || (a.status === 'decided' && a.validUntil && a.validUntil >= t));
  if (covered) return { assessmentRequested: false, taskId: null };
  const resolves = `vendor_use:${v.id}:${s.id}`;
  const [existing] = await ctx.db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.resolvesCondition, resolves), eq(tasks.status, 'open')));
  if (existing) return { assessmentRequested: true, taskId: existing.id };
  const [owner] = await ctx.db.select({ id: users.id, role: users.role }).from(users).where(and(eq(users.tenantId, ctx.tenantId), eq(users.id, v.relationshipOwnerId), eq(users.active, true)));
  let assignee = owner?.role === 'procurement' ? owner.id : null;
  if (!assignee) assignee = (await pickDecider(ctx.db, ctx.tenantId, { roles: ['procurement'] })).userId ?? owner?.id ?? null; // punto unico (T-202)
  const [task] = await ctx.db
    .insert(tasks)
    .values({
      tenantId: ctx.tenantId,
      systemId: s.id,
      kind: 'action',
      category: 'vendor_new_use',
      module: 'vendors',
      title: `Verificare ${v.name} per ${s.name}`.slice(0, 300),
      contextLabel: `Fornitore · ${v.name}`,
      consequenceIfIgnored: `${s.name} usa ${v.name}: la verifica fatta per altri usi non vale per questo.`,
      dueDate: addDays(t, 20),
      escalation: 'default',
      assigneeId: assignee,
      requestedBy: ctx.actor.userId,
      resolvesCondition: resolves,
      subjectType: 'vendor',
      subjectId: v.id,
      // nata con il presidio spento (es. dati di esempio di Beta): resta latente (T-99)
      latent: !(await activeModules(ctx.db, ctx.tenantId)).has('vendors'),
      createdAt: now(),
    })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.new_use_detected',
    entityType: 'vendor',
    entityId: v.id,
    systemId: s.id,
    summary: `${s.name} usa ${v.name} senza una verifica decisa per questo impiego: chiesta la verifica`,
    after: { taskId: task.id, assigneeId: assignee },
  });
  if (assignee) await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [assignee], event: 'vendor.new_use_detected', title: `Nuovo uso da verificare: ${v.name} per ${s.name}`, link: { kind: 'task', id: task.id } });
  return { assessmentRequested: true, taskId: task.id };
}

// ---------------------------------------------------------------- verifica per impiego

async function isHighRiskInForce(db: Executor, tenantId: string, systemId: string): Promise<boolean> {
  // «impiego ad alto rischio con obblighi in vigore»: l'obbligo dell'utilizzatore AIA-26-1 si applica ed è in vigore
  const [r] = await db.select({ id: requirements.id }).from(requirements).where(and(eq(requirements.tenantId, tenantId), eq(requirements.code, 'AIA-26-1')));
  if (!r) return false;
  const [sr] = await db.select().from(systemRequirements).where(and(eq(systemRequirements.tenantId, tenantId), eq(systemRequirements.systemId, systemId), eq(systemRequirements.requirementId, r.id)));
  if (!sr) return false;
  return sr.applicability !== 'not_applicable' && !!sr.appliesFrom && sr.appliesFrom <= vToday();
}

export async function assessmentFacts(db: Executor, tenantId: string, v: VendorRow, s: typeof aiSystems.$inferSelect, linkRole: string | null): Promise<AssessmentFacts> {
  const p = s.profile ?? {};
  return {
    // prudenza: fatti ignoti valgono «sì» (più domande, mai meno)
    affectsPersons: p.affectsNaturalPersons !== false,
    highRisk: s.aiActCategory === 'high_risk',
    highRiskInForce: s.aiActCategory === 'high_risk' && (await isHighRiskInForce(db, tenantId, s.id)),
    personalData: s.personalData !== false,
    producesThirdPartyContent: p.generatesSyntheticContent === true,
    vendorExtraEu: isEu(v.country) !== true,
    modelIsGpai: linkRole === 'model_provider' || v.kind === 'model_provider',
  };
}

export async function loadAssessment(db: Executor, p: Principal, id: string, lock = false) {
  const q = db.select().from(vendorAssessments).where(and(eq(vendorAssessments.tenantId, p.tenantId), eq(vendorAssessments.id, id)));
  const [a] = lock ? await q.for('update') : await q;
  if (!a) throw notFound('Verifica');
  const [v] = await db.select().from(vendors).where(and(eq(vendors.tenantId, p.tenantId), eq(vendors.id, a.vendorId)));
  if (!v || !(await canViewVendor(db, p, v))) throw notFound('Verifica');
  // il responsabile di un impiego vede solo le verifiche dei suoi impieghi
  if (p.role === 'system_owner' && !(await ownSystemIds(db, p.tenantId, p.userId)).has(a.systemId)) throw notFound('Verifica');
  return { a, v };
}

export async function createAssessment(ctx: Ctx, v: VendorRow, input: { systemId: string; phase: string; assessorId?: string }) {
  requireRole(ctx.actor, VENDOR_PERMS.manage, 'Avviano la verifica Procurement o il CAIO');
  const s = await systemFromBody(ctx.db, ctx.tenantId, input.systemId);
  const assessorId = (input.assessorId ?? ctx.actor.userId).toLowerCase();
  await activeUserFromBody(ctx.db, ctx.tenantId, assessorId, 'assessorId', ['caio', 'procurement']);
  // registro dei campi persona: l'istruttoria è un dovere operativo sull'impiego (SoD-AUD-7)
  if (input.assessorId) await assignField(ctx.db, ctx.tenantId, 'routes/vendors.ts#assessmentBody.assessorId', assessorId, { systemId: s.id });
  const open = await ctx.db
    .select({ id: vendorAssessments.id })
    .from(vendorAssessments)
    .where(and(eq(vendorAssessments.tenantId, ctx.tenantId), eq(vendorAssessments.vendorId, v.id), eq(vendorAssessments.systemId, s.id), inArray(vendorAssessments.status, ['draft', 'in_review'])));
  if (open.length) throw conflict('ASSESSMENT_IN_PROGRESS', `C’è già una verifica aperta di ${v.name} per ${s.name}`, { assessmentId: open[0].id });
  const [link] = await ctx.db
    .select()
    .from(vendorSystemLinks)
    .where(and(eq(vendorSystemLinks.tenantId, ctx.tenantId), eq(vendorSystemLinks.vendorId, v.id), eq(vendorSystemLinks.systemId, s.id), or(isNull(vendorSystemLinks.validUntil), gte(vendorSystemLinks.validUntil, vToday()))));
  const f = await assessmentFacts(ctx.db, ctx.tenantId, v, s, link?.role ?? null);
  const [a] = await ctx.db
    .insert(vendorAssessments)
    .values({
      tenantId: ctx.tenantId,
      vendorId: v.id,
      systemId: s.id,
      solutionName: link?.solutionName ?? v.name,
      solutionVersion: link?.solutionVersion ?? s.modelVersion ?? 'non indicata',
      phase: input.phase,
      ...f,
      questionnaireVersion: QUESTIONNAIRE_VERSION,
      dimensionResults: {},
      assessorId,
      status: 'draft',
      createdBy: ctx.actor.userId,
      createdAt: now(),
      updatedAt: now(),
    })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.assessment_started',
    entityType: 'vendor_assessment',
    entityId: a.id,
    systemId: s.id,
    summary: `Avviata la verifica di ${v.name} per ${s.name} (${input.phase})`,
    after: { assessorId, phase: input.phase, facts: f, questions: relevantQuestions(f).map((q) => q.key) },
  });
  const inst = await startWorkflow(ctx, { key: 'vendor_assessment', systemId: s.id, subjectType: 'vendor_assessment', subjectId: a.id, rationale: `Verifica di ${v.name} per ${s.name}` });
  await ctx.db.update(vendorAssessments).set({ workflowInstanceId: inst.id }).where(and(eq(vendorAssessments.tenantId, ctx.tenantId), eq(vendorAssessments.id, a.id)));
  // la richiesta di verifica per il nuovo uso è soddisfatta dall'avvio
  await ctx.db
    .update(tasks)
    .set({ status: 'done', outcome: 'assessment_started', completedBy: ctx.actor.userId, completedAt: now() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.resolvesCondition, `vendor_use:${v.id}:${s.id}`), eq(tasks.status, 'open')));
  return { assessment: { ...a, workflowInstanceId: inst.id }, workflowId: inst.id };
}

/** Istruire la verifica: regola nel punto unico (T-202); `raises` = si giudica una dimensione migliore del calcolo. */
async function assertInstructing(ctx: Ctx, a: typeof vendorAssessments.$inferSelect, raises = false) {
  assertAllowed(await decideVendorAct(ctx.db, ctx.tenantId, ctx.actor, { act: 'assessment.instruct', assessorId: a.assessorId, systemId: a.systemId, raises }));
  if (a.status !== 'draft') throw conflict('ASSESSMENT_NOT_EDITABLE', 'La verifica è già stata inviata per i pareri o decisa: le risposte non si modificano (si riaprono solo con «Rimanda alla raccolta»)');
}

async function recomputeDimensions(ctx: Ctx, a: typeof vendorAssessments.$inferSelect) {
  const qs = relevantQuestions(a as unknown as AssessmentFacts);
  const answers = new Map((await ctx.db.select().from(vendorAssessmentAnswers).where(and(eq(vendorAssessmentAnswers.tenantId, ctx.tenantId), eq(vendorAssessmentAnswers.assessmentId, a.id)))).map((x) => [x.questionKey, x]));
  const computed = computeDimensions(qs, answers);
  const prev = a.dimensionResults ?? {};
  const next: typeof a.dimensionResults = {};
  for (const [d, c] of Object.entries(computed)) {
    const o = prev[d];
    // una scelta della persona resta finché è più severa del calcolo o motivata; l'inadeguatezza per legge non si toglie
    const keep = o && o.confirmedBy && o.value !== o.computed && !(c === 'inadequate' && d === 'legal_documents');
    next[d] = keep ? { ...o, computed: c } : { value: c, computed: c, confirmedBy: null, rationale: null };
  }
  await ctx.db.update(vendorAssessments).set({ dimensionResults: next, updatedAt: now() }).where(and(eq(vendorAssessments.tenantId, ctx.tenantId), eq(vendorAssessments.id, a.id)));
  return next;
}

export type AnswerInput = { questionKey: string; answer: string; evidenceDocumentId?: string | null; reliability?: string; reliabilityRationale?: string; note?: string | null };

export async function putAnswers(ctx: Ctx, a: typeof vendorAssessments.$inferSelect, items: AnswerInput[]) {
  await assertInstructing(ctx, a);
  const qs = relevantQuestions(a as unknown as AssessmentFacts);
  const saved: Record<string, unknown>[] = [];
  for (const it of items) {
    const q = qs.find((x) => x.key === it.questionKey);
    if (!q) throw validationError(`La domanda «${it.questionKey}» non è pertinente per questo impiego`, { field: 'questionKey', allowed: qs.map((x) => x.key) });
    const doc = await documentFromBody(ctx.db, ctx.tenantId, a.vendorId, it.evidenceDocumentId, 'evidenceDocumentId');
    const proposed = proposedReliability(doc);
    const reliability = it.reliability ?? proposed;
    if (RELIABILITY_ORDER[reliability] > RELIABILITY_ORDER[proposed]) {
      if (!doc) throw validationError('Senza documento allegato l’attendibilità è D: allega un documento per alzarla', { field: 'reliability', proposed });
      if (!it.reliabilityRationale || it.reliabilityRationale.trim().length < 10) {
        throw validationError(`Attendibilità più alta di quella proposta (${proposed}): indica la motivazione`, { field: 'reliabilityRationale', proposed, questionKey: q.key });
      }
    }
    const values = {
      answer: it.answer,
      evidenceDocumentId: doc?.id ?? null,
      reliability,
      reliabilityProposed: proposed,
      reliabilityRationale: RELIABILITY_ORDER[reliability] > RELIABILITY_ORDER[proposed] ? it.reliabilityRationale!.trim() : null,
      legallyDue: q.legallyDue,
      note: it.note ?? null,
      answeredBy: ctx.actor.userId,
      answeredAt: now(),
    };
    await ctx.db
      .insert(vendorAssessmentAnswers)
      .values({ tenantId: ctx.tenantId, assessmentId: a.id, questionKey: q.key, ...values })
      .onConflictDoUpdate({ target: [vendorAssessmentAnswers.assessmentId, vendorAssessmentAnswers.questionKey], set: values });
    saved.push({ questionKey: q.key, answer: it.answer, reliability, reliabilityProposed: proposed, evidenceDocumentId: doc?.id ?? null });
  }
  const dims = await recomputeDimensions(ctx, a);
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.assessment_answers',
    entityType: 'vendor_assessment',
    entityId: a.id,
    systemId: a.systemId,
    summary: `Verifica: registrate ${items.length} risposte`,
    after: { answers: saved, dimensions: Object.fromEntries(Object.entries(dims).map(([k, v]) => [k, v.value])) },
  });
  return dims;
}

export async function patchAssessment(
  ctx: Ctx,
  a: typeof vendorAssessments.$inferSelect,
  body: { verifiabilityLevel?: string; dimensions?: Record<string, { value: string; rationale: string }> },
) {
  const rank: Record<string, number> = { adequate: 3, gaps: 2, inadequate: 1, not_assessed: 0 };
  // T-202: giudicare una dimensione migliore del calcolo riduce la tutela → non la giudica il responsabile dell'impiego
  const raises = Object.entries(body.dimensions ?? {}).some(([d, o]) => {
    const c = a.dimensionResults?.[d];
    return !!c && rank[o.value] > rank[c.computed];
  });
  await assertInstructing(ctx, a, raises);
  const upd: Partial<typeof vendorAssessments.$inferInsert> = {};
  if (body.verifiabilityLevel) upd.verifiabilityLevel = body.verifiabilityLevel;
  if (body.dimensions) {
    const cur = { ...(a.dimensionResults ?? {}) };
    for (const [d, o] of Object.entries(body.dimensions)) {
      const c = cur[d];
      if (!c) throw validationError(`Dimensione «${d}» non valutata per questa verifica`, { field: 'dimensions' });
      if (d === 'legal_documents' && c.computed === 'inadequate' && o.value !== 'inadequate') {
        throw conflict('LEGAL_FINDING', 'Un documento dovuto per legge manca: la dimensione resta inadeguata (accertamento negativo, non una trattativa)');
      }
      if (rank[o.value] > rank[c.computed] && o.rationale.trim().length < 10) throw validationError('Per giudicare una dimensione migliore del calcolo serve una motivazione', { field: 'dimensions' });
      cur[d] = { value: o.value, computed: c.computed, confirmedBy: ctx.actor.userId, rationale: o.rationale };
    }
    upd.dimensionResults = cur;
  }
  if (!Object.keys(upd).length) return a;
  const [u] = await ctx.db.update(vendorAssessments).set({ ...upd, updatedAt: now(), rowVersion: a.rowVersion + 1 }).where(and(eq(vendorAssessments.tenantId, ctx.tenantId), eq(vendorAssessments.id, a.id))).returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.assessment_instructed',
    entityType: 'vendor_assessment',
    entityId: a.id,
    systemId: a.systemId,
    summary: `Verifica: aggiornati ${Object.keys(upd).join(', ')}`,
    rationale: body.dimensions ? Object.values(body.dimensions).map((o) => o.rationale).join(' · ') : null,
    before: { verifiabilityLevel: a.verifiabilityLevel },
    after: { verifiabilityLevel: u.verifiabilityLevel, dimensions: body.dimensions ?? null },
  });
  return u;
}

// ---------------------------------------------------------------- prova su nostri casi

/** Chi può preparare la prova su nostri casi (regola del server; 0.9.3: anche `AssessmentDetail.permissions.canRunOwnTest`). */
export async function ownTestRoleAllowed(db: Executor, actor: Principal, a: Pick<typeof vendorAssessments.$inferSelect, 'assessorId' | 'systemId'>): Promise<boolean> {
  if (hasRole(actor, VENDOR_PERMS.instruct) || a.assessorId === actor.userId) return true;
  // il responsabile dell'impiego contribuisce sulla prova propria (§5)
  return actor.role === 'system_owner' && (await ownSystemIds(db, actor.tenantId, actor.userId)).has(a.systemId);
}
async function assertOwnTestRole(ctx: Ctx, a: typeof vendorAssessments.$inferSelect) {
  if (await ownTestRoleAllowed(ctx.db, ctx.actor, a)) return;
  throw forbidden('Preparano la prova su nostri casi chi istruisce la verifica o il responsabile dell’impiego');
}
function emptyOwnTest(): OwnTest {
  return { criteria: [], criteriaFrozenAt: null, resultsAt: null, versionTested: null, documentId: null, results: [] };
}

export async function putCriteria(ctx: Ctx, a: typeof vendorAssessments.$inferSelect, criteria: Omit<OwnTest['criteria'][number], 'key'>[]) {
  await assertOwnTestRole(ctx, a);
  if (a.status === 'decided' || a.status === 'superseded') throw conflict('ASSESSMENT_NOT_EDITABLE', 'La verifica è già decisa');
  const t = a.ownTest ?? emptyOwnTest();
  if (t.criteriaFrozenAt) throw conflict('CRITERIA_FROZEN', 'I criteri sono già bloccati: si fissano prima di vedere i risultati e non si cambiano');
  const next: OwnTest = { ...t, criteria: criteria.map((c, i) => ({ ...c, key: `c${i + 1}` })) };
  await ctx.db.update(vendorAssessments).set({ ownTest: next, updatedAt: now() }).where(and(eq(vendorAssessments.tenantId, ctx.tenantId), eq(vendorAssessments.id, a.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'vendor.own_test_criteria', entityType: 'vendor_assessment', entityId: a.id, systemId: a.systemId, summary: `Prova su nostri casi: ${criteria.length} criteri definiti`, after: { criteria: next.criteria } });
  return next;
}

export async function freezeCriteria(ctx: Ctx, a: typeof vendorAssessments.$inferSelect) {
  await assertOwnTestRole(ctx, a);
  const t = a.ownTest ?? emptyOwnTest();
  if (t.criteriaFrozenAt) throw conflict('CRITERIA_FROZEN', 'I criteri sono già bloccati');
  if (!t.criteria.length) throw validationError('Definisci almeno un criterio prima di bloccarli', { field: 'criteria' });
  const next: OwnTest = { ...t, criteriaFrozenAt: now().toISOString() };
  await ctx.db.update(vendorAssessments).set({ ownTest: next, updatedAt: now() }).where(and(eq(vendorAssessments.tenantId, ctx.tenantId), eq(vendorAssessments.id, a.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'vendor.own_test_frozen', entityType: 'vendor_assessment', entityId: a.id, systemId: a.systemId, summary: 'Prova su nostri casi: criteri bloccati prima dei risultati', after: { criteriaFrozenAt: next.criteriaFrozenAt } });
  return next;
}

export async function postResults(ctx: Ctx, a: typeof vendorAssessments.$inferSelect, input: { versionTested: string; documentId: string; results: { criterion: string; value: number }[] }) {
  await assertOwnTestRole(ctx, a);
  const t = a.ownTest ?? emptyOwnTest();
  if (!t.criteriaFrozenAt) throw conflict('CRITERIA_NOT_FROZEN', 'Blocca i criteri prima di caricare i risultati: così la prova non si adatta all’esito');
  // T-150: i risultati si caricano solo durante la raccolta e una sola volta (una nuova versione solo dopo «Rimanda alla raccolta»)
  if (a.status !== 'draft') throw conflict('ASSESSMENT_NOT_EDITABLE', 'La verifica è già stata inviata per i pareri o decisa: i risultati della prova non si modificano');
  if (t.resultsAt && !(t.reopenedAt && t.reopenedAt > t.resultsAt)) throw conflict('OWN_TEST_RESULTS_RECORDED', 'I risultati della prova sono già registrati: una nuova versione solo dopo «Rimanda alla raccolta»');
  const doc = await documentFromBody(ctx.db, ctx.tenantId, a.vendorId, input.documentId, 'documentId');
  const results = input.results.map((r) => {
    const c = t.criteria.find((x) => x.key === r.criterion);
    if (!c) throw validationError(`Criterio «${r.criterion}» sconosciuto`, { field: 'results', allowed: t.criteria.map((x) => x.key) });
    const passed = c.threshold.direction === 'min' ? r.value >= c.threshold.value : r.value <= c.threshold.value;
    return { criterion: r.criterion, value: r.value, passed };
  });
  const next: OwnTest = { ...t, results, resultsAt: now().toISOString(), versionTested: input.versionTested, documentId: doc!.id };
  await ctx.db.update(vendorAssessments).set({ ownTest: next, updatedAt: now() }).where(and(eq(vendorAssessments.tenantId, ctx.tenantId), eq(vendorAssessments.id, a.id)));
  const versionMismatch = input.versionTested !== a.solutionVersion;
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.own_test_results',
    entityType: 'vendor_assessment',
    entityId: a.id,
    systemId: a.systemId,
    summary: `Prova su nostri casi: risultati caricati (${results.filter((r) => r.passed).length} criteri su ${results.length} superati)${versionMismatch ? '; la versione provata non è quella in uso' : ''}`,
    after: { results, versionTested: input.versionTested, solutionVersion: a.solutionVersion, documentId: doc!.id },
  });
  return { ownTest: next, warnings: versionMismatch ? ['La versione provata non è quella in uso'] : [] };
}

// ---------------------------------------------------------------- pareri

export async function registerOpinion(
  ctx: Ctx,
  subject: { type: 'vendor_assessment' | 'contract'; id: string; workflowInstanceId: string | null; servedSystemIds: string[] },
  input: { outcome: string; text: string; systemId?: string },
) {
  if (!subject.workflowInstanceId) throw conflict('OPINION_NOT_OPEN', 'Nessun percorso aperto su cui dare il parere');
  const inst = await getInstance(ctx.db, ctx.tenantId, subject.workflowInstanceId, true);
  const def = await loadDefinitionById(ctx.db, ctx.tenantId, inst.definitionId);
  if (inst.status !== 'active' || def.steps[inst.currentStepIndex]?.key !== 'opinions') {
    throw conflict('OPINION_NOT_OPEN', 'I pareri si danno al passo «Pareri» del percorso');
  }
  // chi dà il parere: regola nel punto unico (T-202)
  const own = ctx.actor.role === 'system_owner' && subject.type === 'contract' ? await ownSystemIds(ctx.db, ctx.tenantId, ctx.actor.userId) : new Set<string>();
  const mine = subject.servedSystemIds.filter((s) => own.has(s));
  assertAllowed(await decideVendorAct(ctx.db, ctx.tenantId, ctx.actor, { act: 'opinion', subject: subject.type, ownsServedSystem: mine.length > 0 }));
  let role: string;
  let isDpo = false;
  let systemId: string | null = null;
  if (ctx.actor.role === 'security') role = 'security';
  else if (ctx.actor.role === 'compliance') {
    role = 'compliance';
    isDpo = await hasQualifier(ctx.db, ctx.tenantId, ctx.actor.userId, 'is_dpo');
  } else if (ctx.actor.role === 'system_owner' && subject.type === 'contract') {
    role = 'system_owner';
    systemId = input.systemId ? input.systemId.toLowerCase() : mine[0];
    if (!mine.includes(systemId)) throw validationError('L’impiego indicato non è tuo o non è servito da questo fornitore', { field: 'systemId' });
  } else {
    throw forbidden('Danno il parere Security, il DPO (Compliance) e, sul rinnovo, i responsabili degli impieghi');
  }
  const [o] = await ctx.db
    .insert(vendorOpinions)
    .values({ tenantId: ctx.tenantId, subjectType: subject.type, subjectId: subject.id, role, isDpo, systemId, outcome: input.outcome, text: input.text, authorId: ctx.actor.userId, createdAt: now() })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.opinion_given',
    entityType: subject.type,
    entityId: subject.id,
    systemId,
    summary: `Parere ${isDpo ? 'del DPO' : role === 'security' ? 'di Security' : role === 'system_owner' ? 'del responsabile dell’impiego' : 'di Compliance'}: ${input.outcome}`,
    rationale: input.text,
    after: { opinionId: o.id, role, isDpo, outcome: input.outcome },
  });
  // le attività di parere di chi ha parlato si chiudono; il passo avanza quando ci sono tutti i pareri richiesti
  await ctx.db
    .update(tasks)
    .set({ status: 'done', outcome: 'opinion_given', completedBy: ctx.actor.userId, completedAt: now() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.workflowInstanceId, inst.id), eq(tasks.assigneeId, ctx.actor.userId), eq(tasks.isStepTask, false), eq(tasks.status, 'open')));
  const advanced = await completeStepFor(ctx, inst.id, 'opinions', 'Pareri raccolti', false);
  return { opinion: o, stepCompleted: advanced };
}

