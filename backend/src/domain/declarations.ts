/**
 * Dichiarazioni sul profilo dell'impiego (SEC-61, T-70, T-75, T-76).
 *
 * Chi è governato non può abbassare da solo i propri obblighi. Una modifica PATCH ai campi "dichiarativi"
 * (fatti del profilo, dati personali, ruolo, categoria AI Act, owner, proroga della sperimentazione) su un
 * impiego non in bozza:
 *  - vale subito se non riduce nulla: aumenta gli obblighi, oppure scioglie un fatto ignoto senza togliere o
 *    rinviare alcun obbligo, oppure rende ignoto un fatto (l'obbligo diventa "da determinare", non sparisce);
 *  - resta una PROPOSTA se toglie o rinvia obblighi, o se cambia ruolo, categoria, owner o proroga la
 *    sperimentazione. Nel frattempo valgono i fatti correnti (esito più prudente) e nasce un'attività di
 *    verifica per Compliance (o il CAIO), che deve essere una persona diversa da chi ha dichiarato.
 * Riportare un campo al valore corrente ritira la parte di proposta corrispondente.
 *
 * SEC-67 (T-81, T-82, T-85):
 *  - una sola proposta aperta per impiego, imposta anche dal database (indice unico parziale) e con la riga
 *    dell'impiego bloccata (`FOR UPDATE`) per tutta la modifica: due PATCH concorrenti si serializzano e la
 *    seconda si unisce alla prima (stessa proposta, nuova attività di conferma, anteprima complessiva);
 *  - alla conferma l'effetto sugli obblighi è ricalcolato sui dati correnti: se toglie o rinvia più di quanto
 *    è stato mostrato a chi conferma, la conferma è respinta (`DECLARATION_STALE`), qualunque sia la via per
 *    cui i dati sono cambiati (PATCH, effetti di un workflow…);
 *  - alla CREAZIONE i fatti dichiarati che riducono gli obblighi rispetto al caso "fatto ignoto" seguono la
 *    stessa regola: l'impiego nasce con l'esito prudente e i fatti riduttivi restano una proposta.
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import { assertNotParty, partiesOf, pickDecider, type DeciderPick, type Parties } from './policy.js';
import { openDeciderMissing } from './decider-missing.js';
import type { Tx } from '../db/client.js';
import { aiSystems, profileDeclarations, requirements, tasks, tenants, users } from '../db/schema.js';
import type { Principal } from '../auth/types.js';
import { recordEvent } from '../audit/audit.js';
import { conflict } from '../errors.js';
import { addDays, today } from '../util/dates.js';
import { evaluateRequirement, evaluateSystem, factsFor, PRODUCT_RELEASE, type EvaluationSummary } from './applicability.js';
import {
  activeInstancesForSystem,
  adoptRelevantChangesIntoRegistry,
  registerStandaloneHandler,
  startWorkflow,
  tryAutoAdvance,
  type EngineCtx,
} from '../workflow/engine.js';
import { computeChains } from './compliance.js';
import { assertNoLoweringAfterWizardExam, assertNoOpenWizardReview } from './wizard-guard.js';
import { fieldLabel, fieldQuestion, obligationLine, valueText, type ObligationText } from './vocabulary.js';

type SystemRow = typeof aiSystems.$inferSelect;
type DeclRow = typeof profileDeclarations.$inferSelect;

/** Campi che dichiarano fatti usati dalle regole o la responsabilità dell'impiego. */
const DECLARATIVE_COLUMNS = new Set([
  'personalData',
  'specialCategories',
  'aiActRoles',
  'aiActCategory',
  'highRiskRoute',
  'annexIIIPoint',
  'art25RoleShift',
  'ownerId',
  'pilotEndsOn',
]);
/** Cambiano chi risponde o l'inquadramento: richiedono sempre una conferma (decisione del 1/12/2026). */
const ALWAYS_CONFIRM: Record<string, string> = {
  aiActRoles: 'cambia il ruolo AI Act',
  aiActCategory: 'cambia la categoria AI Act',
  highRiskRoute: 'cambia il percorso di alto rischio',
  annexIIIPoint: 'cambia il punto dell’Allegato III',
  art25RoleShift: 'cambia la valutazione dell’art. 25',
  ownerId: 'cambia il responsabile dell’impiego',
};
/** Campi la cui modifica è "rilevante" e apre il workflow di modifica rilevante (doc 01 §4.1, C-9, T-70). */
export const RELEVANT_FIELDS = new Set([
  'modelName',
  'modelVersion',
  'providerName',
  'purpose',
  'dataCategories',
  'autonomyLevel',
  'aiActRoles',
  'personalData',
  'specialCategories',
  'profile.affectsNaturalPersons',
  'profile.solelyAutomatedDecisionLegalEffects',
  'profile.usedInWorkplace',
  'profile.profiling',
  'profile.usesExternalProcessor',
  'profile.thirdCountryTransfer',
  'profile.largeScale',
]);
const CLASSIFICATION_COLUMNS = new Set(['riskLevel', 'aiActCategory', 'highRiskRoute', 'annexIIIPoint', 'art25RoleShift']);

export const isDeclarative = (field: string) => field.startsWith('profile.') || DECLARATIVE_COLUMNS.has(field);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function currentValue(s: SystemRow, field: string): unknown {
  if (field.startsWith('profile.')) return (s.profile ?? {})[field.slice(8)] ?? null;
  return (s as Record<string, unknown>)[field] ?? null;
}

/** Copia dell'impiego con le modifiche applicate (per l'anteprima degli obblighi). */
function withChanges(s: SystemRow, changes: Record<string, unknown>): SystemRow {
  const copy: SystemRow = { ...s, profile: { ...(s.profile ?? {}) } };
  for (const [f, v] of Object.entries(changes)) {
    if (f.startsWith('profile.')) {
      if (v === null) delete copy.profile[f.slice(8)];
      else copy.profile[f.slice(8)] = v;
    } else (copy as Record<string, unknown>)[f] = v;
  }
  return copy;
}

export type ObligationPreview = { removed: string[]; added: string[]; changed: string[]; postponed: string[] };

/** Che cosa cambierebbe negli obblighi con le modifiche proposte (stesso motore del ricalcolo). */
export async function previewObligations(db: Tx, tenantId: string, s: SystemRow, changes: Record<string, unknown>): Promise<ObligationPreview> {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  const reqs = (await db.select().from(requirements).where(eq(requirements.tenantId, tenantId))).filter((r) => r.mvp <= PRODUCT_RELEASE);
  const cur = factsFor(tenant, s);
  const cand = factsFor(tenant, withChanges(s, changes));
  const ref = today();
  const out: ObligationPreview = { removed: [], added: [], changed: [], postponed: [] };
  for (const r of reqs) {
    const a = evaluateRequirement(r, cur);
    const b = evaluateRequirement(r, cand);
    if (a.applicability !== 'not_applicable' && b.applicability === 'not_applicable') out.removed.push(r.code);
    else if (a.applicability === 'not_applicable' && b.applicability !== 'not_applicable') out.added.push(r.code);
    else if (a.applicability !== b.applicability) out.changed.push(r.code);
    if (a.applicability !== 'not_applicable' && b.applicability !== 'not_applicable' && a.appliesFrom <= ref && b.appliesFrom > ref) {
      out.postponed.push(r.code);
    }
  }
  return out;
}

/** Obblighi del catalogo in forma leggibile (titolo e riferimento), per codice. */
export async function obligationTexts(db: Tx, tenantId: string, codes: string[]): Promise<ObligationText[]> {
  if (!codes.length) return [];
  const rows = await db
    .select({ code: requirements.code, title: requirements.title, reference: requirements.reference })
    .from(requirements)
    .where(and(eq(requirements.tenantId, tenantId), inArray(requirements.code, codes)));
  return codes.map((c) => rows.find((r) => r.code === c) ?? { code: c, title: c, reference: '' });
}

function reduces(preview: ObligationPreview) {
  return preview.removed.length > 0 || preview.postponed.length > 0;
}

async function confirmationReasons(
  db: Tx,
  tenantId: string,
  s: SystemRow,
  changes: Record<string, { before: unknown; after: unknown }>,
  preview: ObligationPreview,
  mode: SubmitMode,
): Promise<string[]> {
  const reasons: string[] = [];
  const list = async (codes: string[]) => (await obligationTexts(db, tenantId, codes)).map(obligationLine).join('; ');
  if (preview.removed.length) {
    reasons.push(`${preview.removed.length === 1 ? 'toglie un obbligo' : `toglie ${preview.removed.length} obblighi`}${mode === 'creation' ? ' rispetto al caso prudente' : ''}: ${await list(preview.removed)}`);
  }
  if (preview.postponed.length) reasons.push(`rinvia obblighi già in vigore: ${await list(preview.postponed)}`);
  if (mode === 'patch') {
    for (const f of Object.keys(changes)) if (ALWAYS_CONFIRM[f]) reasons.push(ALWAYS_CONFIRM[f]);
    const pe = changes.pilotEndsOn;
    if (pe && s.pilotEndsOn && typeof pe.after === 'string' && pe.after > s.pilotEndsOn) reasons.push('proroga la sperimentazione');
  }
  return reasons;
}

/** T-202: scelta dal punto unico (Compliance, poi il CAIO; mai gli esclusi). */
async function pickConfirmer(db: Tx, tenantId: string, parties: Parties): Promise<DeciderPick> {
  // giro 23 (T-229): con le origini di chi dichiara (nei due versi); nessuno → «manca una persona ammessa»
  return pickDecider(db, tenantId, { roles: CONFIRMER_ROLES, parties });
}
const CONFIRMER_ROLES = ['compliance', 'caio'] as const;
/** Parti in causa di una dichiarazione: chi la presenta (e chi l'aveva presentata prima, se la proposta è unita). */
export const declarationParties = (declarers: (string | null | undefined)[]): Parties => partiesOf(...declarers.map((u) => [u, 'ha presentato la dichiarazione sul profilo'] as const));

/**
 * Blocca la riga dell'impiego per tutta la transazione e la restituisce aggiornata (SEC-67).
 * `NO KEY UPDATE`: serializza le modifiche alla scheda senza bloccare gli inserimenti che la referenziano
 * (evidenze, attività), che prendono solo un `KEY SHARE`.
 */
export async function lockSystem(db: Tx, tenantId: string, systemId: string): Promise<SystemRow | null> {
  const [row] = await db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, systemId))).for('no key update');
  return row ?? null;
}

export async function pendingDeclaration(db: Tx, tenantId: string, systemId: string, lock = false): Promise<DeclRow | null> {
  const q = db
    .select()
    .from(profileDeclarations)
    .where(and(eq(profileDeclarations.tenantId, tenantId), eq(profileDeclarations.systemId, systemId), eq(profileDeclarations.status, 'pending')));
  const [row] = lock ? await q.for('update') : await q;
  return row ?? null;
}

async function closeDeclaration(ctx: EngineCtx, d: DeclRow, status: 'withdrawn' | 'superseded' | 'rejected' | 'confirmed', rationale: string | null) {
  await ctx.db
    .update(profileDeclarations)
    .set({ status, decidedBy: ctx.actor?.userId ?? null, decidedAt: new Date(), decisionRationale: rationale })
    .where(and(eq(profileDeclarations.tenantId, ctx.tenantId), eq(profileDeclarations.id, d.id)));
  if (d.taskId && status !== 'confirmed' && status !== 'rejected') {
    await ctx.db
      .update(tasks)
      .set({ status: 'cancelled', outcome: `declaration_${status}`, completedAt: new Date() })
      .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, d.taskId), eq(tasks.status, 'open')));
  }
}

export type DeclarationView = {
  id: string;
  status: string;
  changes: { field: string; label: string; question: string; before: unknown; after: unknown; beforeText: string; afterText: string }[];
  reasons: string[];
  preview: ObligationPreview;
  obligations: { removed: ObligationText[]; added: ObligationText[]; changed: ObligationText[]; postponed: ObligationText[] };
  declaredBy: string;
  declaredByName: string | null;
  declaredAt: string;
  taskId: string | null;
  confirmerName: string | null;
};

export async function declarationView(db: Tx, tenantId: string, d: DeclRow | null): Promise<DeclarationView | null> {
  if (!d) return null;
  const people = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.tenantId, tenantId));
  const name = (id: string | null | undefined) => (id ? people.find((u) => u.id === id)?.name ?? null : null);
  let confirmer: string | null = null;
  if (d.taskId) {
    const [t] = await db.select({ a: tasks.assigneeId }).from(tasks).where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, d.taskId)));
    confirmer = name(t?.a);
  }
  const nameOf = (id: string) => name(id);
  return {
    id: d.id,
    status: d.status,
    changes: Object.entries(d.changes).map(([field, v]) => ({
      field,
      label: fieldLabel(field),
      question: fieldQuestion(field),
      before: v.before,
      after: v.after,
      beforeText: valueText(field, v.before, nameOf),
      afterText: valueText(field, v.after, nameOf),
    })),
    reasons: d.reasons,
    preview: d.preview,
    obligations: {
      removed: await obligationTexts(db, tenantId, d.preview.removed),
      added: await obligationTexts(db, tenantId, d.preview.added),
      changed: await obligationTexts(db, tenantId, d.preview.changed),
      postponed: await obligationTexts(db, tenantId, d.preview.postponed),
    },
    declaredBy: d.declaredBy,
    declaredByName: name(d.declaredBy),
    declaredAt: d.declaredAt.toISOString(),
    taskId: d.taskId,
    confirmerName: confirmer,
  };
}

export type ApplyResult = {
  applied: string[];
  relevant: string[];
  obligations: Pick<EvaluationSummary, 'added' | 'removed' | 'changed' | 'openFacts' | 'applicable' | 'undetermined'> | null;
  workflowId: string | null;
};

/**
 * Applica modifiche già ammesse (dirette o confermate): aggiorna la scheda, registra l'evento con prima/dopo,
 * ricalcola gli obblighi se cambiano i fatti, chiude le attività dei fatti chiariti e, per le modifiche
 * rilevanti a un impiego in esercizio, avvia SEMPRE il workflow di modifica rilevante (anche a presidio spento).
 */
export async function applyChanges(
  ctx: EngineCtx,
  s: SystemRow,
  changes: Record<string, unknown>,
  rationale: string,
  source: 'direct' | 'confirmed',
  extraAfter: Record<string, unknown> = {},
): Promise<ApplyResult> {
  const fields = Object.keys(changes).filter((f) => !same(currentValue(s, f), changes[f]));
  if (fields.length === 0 && Object.keys(extraAfter).length === 0) return { applied: [], relevant: [], obligations: null, workflowId: null };
  const next = withChanges(s, Object.fromEntries(fields.map((f) => [f, changes[f]])));
  const patch: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.startsWith('profile.')) patch.profile = next.profile;
    else patch[f] = changes[f];
  }
  if (fields.includes('aiActRoles')) patch.roleVerifiedAt = today();
  if (fields.some((f) => CLASSIFICATION_COLUMNS.has(f) && f !== 'riskLevel')) patch.aiActClassStatus = 'proposed';
  Object.assign(patch, extraAfter);
  const before: Record<string, unknown> = Object.fromEntries(fields.map((f) => [f, currentValue(s, f)]));
  const after: Record<string, unknown> = Object.fromEntries(fields.map((f) => [f, changes[f]]));
  for (const k of Object.keys(extraAfter)) {
    before[k] = (s as Record<string, unknown>)[k] ?? null;
    after[k] = extraAfter[k];
  }
  await ctx.db
    .update(aiSystems)
    .set({ ...(patch as Partial<SystemRow>), updatedAt: new Date() })
    .where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, s.id)));

  const relevant = fields.filter((f) => RELEVANT_FIELDS.has(f));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: relevant.length ? 'system.relevant_change' : 'system.updated',
    entityType: 'ai_system',
    entityId: s.id,
    systemId: s.id,
    summary:
      (relevant.length
        ? `Modifica importante su ${s.name}: ${relevant.map(fieldLabel).join(', ')}`
        : `Scheda di ${s.name} aggiornata: ${[...fields, ...Object.keys(extraAfter)].map(fieldLabel).join(', ')}`) +
      (source === 'confirmed' ? ' (dichiarazione confermata da un’altra persona)' : ''),
    rationale,
    before,
    after,
  });

  let obligations: ApplyResult['obligations'] = null;
  if (fields.some((f) => isDeclarative(f) && f !== 'ownerId' && f !== 'pilotEndsOn')) {
    const ev = await evaluateSystem(ctx.db, ctx.tenantId, s.id, ctx.actor, { reason: rationale });
    obligations = { added: ev.added, removed: ev.removed, changed: ev.changed, openFacts: ev.openFacts, applicable: ev.applicable, undetermined: ev.undetermined };
    await resolveFactTasks(ctx, s.id, rationale);
  }

  let workflowId: string | null = null;
  if (relevant.length && ['active', 'suspended'].includes(s.lifecycleStatus)) {
    // una verifica già aperta del presidio spento passa al registro prima di essere riusata (T-90)
    await adoptRelevantChangesIntoRegistry(ctx, s.id);
    const existing = (await activeInstancesForSystem(ctx.db, ctx.tenantId, s.id)).find((i) => i.definitionKey === 'relevant_change');
    if (existing) workflowId = existing.id;
    else {
      const inst = await startWorkflow(ctx, {
        key: 'relevant_change',
        systemId: s.id,
        context: { changedFields: relevant, before, after, changeSummary: rationale },
        rationale,
      });
      workflowId = inst.id;
    }
  }
  return { applied: [...fields, ...Object.keys(extraAfter)], relevant, obligations, workflowId };
}

/** Chiude le attività che chiedevano di chiarire fatti ora noti e non più causa di obblighi da determinare. */
export async function resolveFactTasks(ctx: EngineCtx, systemId: string, rationale: string | null): Promise<void> {
  const open = await ctx.db
    .select()
    .from(tasks)
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.systemId, systemId), eq(tasks.status, 'open')));
  const withFacts = open.filter((t) => t.resolvesFacts && t.resolvesFacts.length);
  if (!withFacts.length) return;
  const [s] = await ctx.db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, systemId)));
  const [tenant] = await ctx.db.select().from(tenants).where(eq(tenants.id, ctx.tenantId));
  const facts = factsFor(tenant, s);
  const chain = (await computeChains(ctx.db, ctx.tenantId, [systemId])).get(systemId);
  const stillUnknown = new Set((chain?.rows ?? []).flatMap((r) => r.unknownFacts));
  for (const t of withFacts) {
    const resolved = t.resolvesFacts!.every((f) => facts[f] !== null && facts[f] !== undefined && !stillUnknown.has(f));
    if (!resolved) continue;
    await ctx.db
      .update(tasks)
      .set({ status: 'done', outcome: 'fact_resolved', outcomeRationale: rationale, completedBy: ctx.actor?.userId ?? null, completedAt: new Date() })
      .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, t.id)));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'task.completed',
      entityType: 'task',
      entityId: t.id,
      systemId,
      summary: `Attività chiusa perché il fatto è stato chiarito: ${t.title}`,
      rationale,
      before: { status: 'open' },
      after: { status: 'done', facts: t.resolvesFacts!.map((f) => ({ fact: f, value: facts[f] })) },
    });
    if (t.workflowInstanceId) await tryAutoAdvance(ctx, t.workflowInstanceId);
  }
}

export type SubmitResult = ApplyResult & { declaration: DeclarationView | null };
/** `patch`: modifica di un impiego esistente. `creation`: fatti dichiarati al censimento (confronto col caso "ignoto"). */
export type SubmitMode = 'patch' | 'creation';

/**
 * Gestisce una modifica: separa ciò che vale subito da ciò che resta proposta, unisce con l'eventuale proposta
 * già aperta (un campo riportato al valore corrente la ritira) e applica o registra.
 * Il chiamante deve aver bloccato la riga dell'impiego con `lockSystem` (SEC-67).
 */
export async function submitChanges(
  ctx: EngineCtx,
  s: SystemRow,
  requested: Record<string, unknown>,
  rationale: string,
  opts: { roleVerified?: boolean; mode?: SubmitMode; viaWizard?: boolean } = {},
): Promise<SubmitResult> {
  const actor = ctx.actor!;
  const mode: SubmitMode = opts.mode ?? 'patch';
  const existing = await pendingDeclaration(ctx.db, ctx.tenantId, s.id, true);
  // una dichiarazione nata dal Wizard si decide solo con il suo esame (T-93): una modifica che non dichiara nulla
  // (es. la descrizione) non la riapre né le crea un'attività di conferma separata
  if (existing?.taskId && !Object.keys(requested).some(isDeclarative)) {
    const [t] = await ctx.db.select({ category: tasks.category }).from(tasks).where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, existing.taskId)));
    if (t?.category === 'wizard_review') {
      const immediateOnly: Record<string, unknown> = {};
      for (const [f, v] of Object.entries(requested)) if (!same(currentValue(s, f), v)) immediateOnly[f] = v;
      const result = await applyChanges(ctx, s, immediateOnly, rationale, 'direct');
      return { ...result, declaration: await declarationView(ctx.db, ctx.tenantId, existing) };
    }
  }
  const immediate: Record<string, unknown> = {};
  const pending: Record<string, { before: unknown; after: unknown }> = { ...(existing?.changes ?? {}) };
  const governed = mode === 'creation' || s.lifecycleStatus !== 'draft';
  for (const [f, v] of Object.entries(requested)) {
    if (!governed || !isDeclarative(f)) {
      if (!same(currentValue(s, f), v)) immediate[f] = v;
      continue;
    }
    if (same(currentValue(s, f), v)) delete pending[f];
    else pending[f] = { before: currentValue(s, f), after: v };
  }
  if (mode === 'creation') {
    // al censimento vale subito ogni fatto che, da solo, non toglie né rinvia obblighi rispetto al caso prudente
    for (const [f, v] of Object.entries(pending)) {
      const alone = await previewObligations(ctx.db, ctx.tenantId, withChanges(s, immediate), { [f]: v.after });
      if (!reduces(alone)) {
        immediate[f] = v.after;
        delete pending[f];
      }
    }
  }
  const extra: Record<string, unknown> = {};
  if (opts.roleVerified && !pending.aiActRoles) extra.roleVerifiedAt = today();

  let declaration: DeclRow | null = null;
  if (Object.keys(pending).length) {
    const afters = Object.fromEntries(Object.entries(pending).map(([f, v]) => [f, v.after]));
    const base = withChanges(s, immediate);
    const preview = await previewObligations(ctx.db, ctx.tenantId, base, afters);
    const reasons = await confirmationReasons(ctx.db, ctx.tenantId, s, pending, preview, mode);
    // T-101: abbassare ciò che ha fissato un esame del Wizard richiede un nuovo esame
    if (mode === 'patch' && !opts.viaWizard) {
      await assertNoLoweringAfterWizardExam(ctx.db, ctx.tenantId, s.id, {
        reduces: reduces(preview),
        categoryFrom: s.aiActCategory,
        categoryTo: pending.aiActCategory?.after,
      });
    }
    if (reasons.length === 0) {
      // non riduce nulla: vale subito; un'eventuale proposta precedente è superata
      Object.assign(immediate, afters);
      if (existing) await closeDeclaration(ctx, existing, 'superseded', rationale);
    } else {
      declaration = await openDeclaration(ctx, s, existing, pending, reasons, preview, rationale, mode);
    }
  } else if (existing) {
    await closeDeclaration(ctx, existing, 'withdrawn', rationale);
    await recordEvent(ctx.db, actor, ctx.tenantId, {
      action: 'system.declaration_withdrawn',
      entityType: 'profile_declaration',
      entityId: existing.id,
      systemId: s.id,
      summary: `Proposta di modifica al profilo di ${s.name} ritirata: restano i dati attuali`,
      rationale,
      before: existing.changes,
      after: { status: 'withdrawn' },
    });
  }

  const result = await applyChanges(ctx, s, immediate, rationale, 'direct', extra);
  return { ...result, declaration: await declarationView(ctx.db, ctx.tenantId, declaration) };
}

/**
 * Apre la proposta o aggiorna quella aperta (stessa proposta: una sola per impiego). L'attività di conferma
 * precedente viene annullata e ne nasce una nuova con l'anteprima complessiva: chi conferma vede sempre tutto.
 */
async function openDeclaration(
  ctx: EngineCtx,
  s: SystemRow,
  existing: DeclRow | null,
  pending: Record<string, { before: unknown; after: unknown }>,
  reasons: string[],
  preview: ObligationPreview,
  rationale: string,
  mode: SubmitMode,
): Promise<DeclRow> {
  const actor = ctx.actor!;
  const parties = declarationParties([actor.userId, existing?.declaredBy]);
  const pick = await pickConfirmer(ctx.db, ctx.tenantId, parties);
  const confirmer = pick.userId;
  const people = await ctx.db.select({ id: users.id, name: users.name }).from(users).where(eq(users.tenantId, ctx.tenantId));
  const nameOf = (id: string) => people.find((u) => u.id === id)?.name ?? null;
  const texts = async (codes: string[]) => (await obligationTexts(ctx.db, ctx.tenantId, codes)).map(obligationLine).join('; ') || 'nessuno';
  const fullRationale = existing && existing.rationale !== rationale ? `${existing.rationale} · ${rationale}` : rationale;

  let d: DeclRow;
  if (existing) {
    if (existing.taskId) {
      await ctx.db
        .update(tasks)
        .set({ status: 'cancelled', outcome: 'declaration_updated', completedAt: new Date() })
        .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, existing.taskId), eq(tasks.status, 'open')));
    }
    [d] = await ctx.db
      .update(profileDeclarations)
      .set({ changes: pending, reasons, preview, rationale: fullRationale, declaredBy: actor.userId, declaredAt: new Date(), taskId: null })
      .where(and(eq(profileDeclarations.tenantId, ctx.tenantId), eq(profileDeclarations.id, existing.id)))
      .returning();
  } else {
    [d] = await ctx.db
      .insert(profileDeclarations)
      .values({ tenantId: ctx.tenantId, systemId: s.id, status: 'pending', changes: pending, reasons, preview, rationale: fullRationale, declaredBy: actor.userId })
      .returning();
  }
  const [task] = await ctx.db
    .insert(tasks)
    .values({
      tenantId: ctx.tenantId,
      systemId: s.id,
      kind: 'decision',
      category: 'profile_declaration',
      module: 'classification',
      title: mode === 'creation' ? `Verificare i dati dichiarati al censimento di ${s.name}` : `Verificare la modifica al profilo di ${s.name}`,
      summaryTitle: `Verificare quanto dichiarato da ${actor.name} su ${s.name}`,
      contextLabel: `Dichiarazione · ${s.name}`,
      consequenceIfIgnored: 'Finché non decidi valgono i dati precedenti e restano tutti gli obblighi attuali.',
      note: reasons.join(' · '),
      facts: [
        ...Object.entries(pending).map(([f, v]) => ({
          label: fieldQuestion(f),
          value: `oggi: ${valueText(f, v.before, nameOf)} · dichiarato: ${valueText(f, v.after, nameOf)}`,
        })),
        { label: 'Obblighi che non varrebbero più', value: await texts(preview.removed) },
        ...(preview.postponed.length ? [{ label: 'Obblighi che verrebbero rinviati', value: await texts(preview.postponed) }] : []),
        ...(preview.added.length ? [{ label: 'Obblighi che si aggiungerebbero', value: await texts(preview.added) }] : []),
        { label: 'Motivazione di chi dichiara', value: fullRationale },
      ],
      dueDate: addDays(today(), 7),
      assigneeId: confirmer,
      requestedBy: actor.userId,
      assessedBy: actor.userId,
      allowedActions: ['approve', 'request_integration'],
      gate: [],
      effects: [],
    })
    .returning();
  await ctx.db
    .update(profileDeclarations)
    .set({ taskId: task.id })
    .where(and(eq(profileDeclarations.tenantId, ctx.tenantId), eq(profileDeclarations.id, d.id)));
  d.taskId = task.id;
  if (!confirmer) await openDeciderMissing(ctx.db, ctx.tenantId, task, pick, { roles: CONFIRMER_ROLES, parties, what: `Dichiarazione sul profilo di ${s.name}` });
  const afters = Object.fromEntries(Object.entries(pending).map(([f, v]) => [f, v.after]));
  await recordEvent(ctx.db, actor, ctx.tenantId, {
    action: 'system.declaration_proposed',
    entityType: 'profile_declaration',
    entityId: d.id,
    systemId: s.id,
    summary: `${existing ? 'Proposta di modifica aggiornata' : mode === 'creation' ? 'Dati dichiarati al censimento' : 'Proposta una modifica'} al profilo di ${s.name}, in attesa di conferma: ${reasons.join('; ')}`,
    rationale,
    before: Object.fromEntries(Object.entries(pending).map(([f, v]) => [f, v.before])),
    after: { ...afters, preview, taskId: task.id, ...(existing ? { merged: true } : {}), ...(mode === 'creation' ? { atCreation: true } : {}) },
  });
  return d;
}

/** Conferma o rifiuto della dichiarazione con la decisione sull'attività di verifica. */
registerStandaloneHandler('profile_declaration', async (ctx, task, input) => {
  // stesso ordine dei lock del PATCH: prima l'impiego, poi la proposta
  const s = task.systemId ? await lockSystem(ctx.db, ctx.tenantId, task.systemId) : null;
  const [d] = await ctx.db
    .select()
    .from(profileDeclarations)
    .where(and(eq(profileDeclarations.tenantId, ctx.tenantId), eq(profileDeclarations.taskId, task.id)))
    .for('update');
  if (!d || d.status !== 'pending' || !s) throw conflict('DECLARATION_NOT_PENDING', 'La dichiarazione non è più in attesa di conferma');
  await resolveDeclaration(ctx, s, d, input);
});

/**
 * Decide una dichiarazione in attesa (stessi controlli per ogni via: attività di verifica, esame del Wizard).
 * `approve` applica le modifiche se i dati di partenza e l'effetto sugli obblighi sono ancora quelli mostrati;
 * `request_integration` la respinge. Il chiamante ha bloccato impiego e dichiarazione.
 */
export async function resolveDeclaration(
  ctx: EngineCtx,
  s: SystemRow,
  d: DeclRow,
  input: { action: string; rationale: string },
  opts: { viaWizardReview?: boolean } = {},
): Promise<void> {
  // una dichiarazione su un impiego con un esame del Wizard aperto si conferma solo con l'esame (T-93)
  if (!opts.viaWizardReview && input.action === 'approve') await assertNoOpenWizardReview(ctx.db, ctx.tenantId, s.id, 'la conferma dei fatti dichiarati');
  // giro 23 (T-229): chi ha dichiarato e chi è legato a lui per origine non conferma (stesse parti della scelta)
  if (input.action === 'approve' && ctx.actor) await assertNotParty(ctx.db, ctx.tenantId, declarationParties([d.declaredBy]), ctx.actor.userId, 'Confermare la dichiarazione sul profilo', { declarationId: d.id });
  if (input.action === 'request_integration') {
    await closeDeclaration(ctx, d, 'rejected', input.rationale);
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'system.declaration_rejected',
      entityType: 'profile_declaration',
      entityId: d.id,
      systemId: d.systemId,
      summary: `Proposta di modifica al profilo di ${s.name} non confermata: restano i dati attuali`,
      rationale: input.rationale,
      before: d.changes,
      after: { status: 'rejected' },
    });
    return;
  }
  // i valori di partenza devono essere ancora quelli: altrimenti la proposta è superata dai fatti
  if (!opts.viaWizardReview && input.action === 'approve') {
    await assertNoLoweringAfterWizardExam(ctx.db, ctx.tenantId, s.id, {
      reduces: d.preview.removed.length > 0 || d.preview.postponed.length > 0,
      categoryFrom: s.aiActCategory,
      categoryTo: d.changes.aiActCategory?.after,
    });
  }
  const stale = Object.entries(d.changes).filter(([f, v]) => !same(currentValue(s, f), v.before));
  if (stale.length) {
    throw conflict('DECLARATION_STALE', 'La scheda è cambiata dopo la dichiarazione: va dichiarata di nuovo', { fields: stale.map(([f]) => f) });
  }
  // l'effetto si ricalcola sui dati di adesso: se toglie o rinvia più di quanto mostrato a chi conferma, è superata
  const afters = Object.fromEntries(Object.entries(d.changes).map(([f, v]) => [f, v.after]));
  const now = await previewObligations(ctx.db, ctx.tenantId, s, afters);
  const unseenRemoved = now.removed.filter((c) => !d.preview.removed.includes(c));
  const unseenPostponed = now.postponed.filter((c) => !d.preview.postponed.includes(c));
  if (unseenRemoved.length || unseenPostponed.length) {
    const unseen = await obligationTexts(ctx.db, ctx.tenantId, [...unseenRemoved, ...unseenPostponed]);
    throw conflict(
      'DECLARATION_STALE',
      `Nel frattempo i dati sono cambiati: confermando si toglierebbero anche obblighi che la proposta non mostrava (${unseen.map(obligationLine).join('; ')}). Va dichiarata di nuovo o respinta.`,
      { removed: unseenRemoved, postponed: unseenPostponed },
    );
  }
  await closeDeclaration(ctx, d, 'confirmed', input.rationale);
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'system.declaration_confirmed',
    entityType: 'profile_declaration',
    entityId: d.id,
    systemId: d.systemId,
    summary: `Modifica al profilo di ${s.name} confermata da un’altra persona`,
    rationale: input.rationale,
    before: Object.fromEntries(Object.entries(d.changes).map(([f, v]) => [f, v.before])),
    after: { ...Object.fromEntries(Object.entries(d.changes).map(([f, v]) => [f, v.after])), declaredBy: d.declaredBy },
  });
  await applyChanges(
    ctx,
    s,
    afters,
    `${d.rationale} — confermata: ${input.rationale}`,
    'confirmed',
  );
}
