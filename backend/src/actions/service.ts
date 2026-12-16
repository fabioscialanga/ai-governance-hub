/**
 * Registro unico delle azioni (A.4, decisione U7). Un'azione è un oggetto di governo, non un percorso: regole e
 * segregazione sono qui, lato server. «Dichiarata eseguita» non conta come chiusa: chiude solo la verifica di
 * un'altra persona, dopo il periodo di osservazione. Le attività in «Le mie attività» sono generate dallo stato.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { tasks, users } from '../db/schema.js';
import { actionPostponements, actionProofs, actions, incidentRcas, incidents, notificationObligations } from '../db/schema-mvp2.js';
import { vendorAssessments, vendorDisputes, vendors } from '../db/schema-vendors.js'; // MVP 2, tappa 2
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, forbidden, notFound, validationError } from '../errors.js';
import { registerStandaloneHandler, returnToStep, type DecisionInput, type EngineCtx, type TaskRow } from '../workflow/engine.js';
import { nextCounter } from '../domain/counters.js';
import { enqueueNotification } from '../notifications/index.js';
import { addDays, today as refToday } from '../util/dates.js';
import { fixedClock, now, romeDay } from '../util/clock.js';
/** Giorno corrente coerente con l'orologio del server (data di riferimento o orologio fissato dal seed). */
const today = () => { const f = fixedClock(); return f ? romeDay(f) : refToday(); };
import { incidentPolicyVersion, type Severity } from '../incidents/policy.js';
import { activeModules } from '../domain/modules.js';
import { auditFindings } from '../db/schema-assurance.js';
import { GRADE_TERM } from '../assurance/rules.js';
import { assertVerification, assignField, decideActionRiskAcceptance, riskAcceptanceRole, originOfAction, verificationAssignee, type DutyKind, pickTaskDecider, boardFallbackFacts, type DeciderPick, type TaskLike } from '../domain/policy.js';
import { assertAuditWorkEditable } from '../domain/audit-work.js';
import { assertCanPropose, registerLapse } from '../domain/lapse.js';

export type ActionRow = typeof actions.$inferSelect;
type Ctx = EngineCtx & { actor: NonNullable<EngineCtx['actor']> };

export const ACTION_STATUS_LABELS: Record<string, string> = {
  awaiting_decision: 'Da decidere',
  open: 'Da fare',
  declared_done: 'Dichiarata eseguita',
  closed: 'Chiusa con verifica',
  under_review: 'In riesame',
  risk_accepted: 'Rischio accettato',
  not_pertinent: 'Non pertinente',
  withdrawn: 'Ritirata',
};
export const ACTION_KIND_LABELS: Record<string, string> = {
  corrective: 'Correttiva',
  preventive: 'Preventiva',
  detective: 'Di rilevazione',
  improvement: 'Di miglioramento',
  remediation: 'Di rimedio',
  condition: 'Condizione',
  board: 'Del vertice',
};
export const OUTCOME_LABELS: Record<string, string> = {
  effective: 'Ha funzionato',
  not_done: 'Non è finita',
  cause_not_found: 'Non ha funzionato: la causa non era quella',
  recurrent: 'Il problema si è ripresentato',
};
export const REVIEW_OUTCOMES = [
  { code: 'reformulate', label: 'Riformulare l’azione (nuovo titolo e criterio)' },
  { code: 'resource', label: 'Dotare di risorse e fissare una nuova scadenza' },
  { code: 'withdraw', label: 'Ritirare l’azione' },
];
const VERIFIER_ROLES = new Set(['caio', 'compliance', 'security', 'auditor']);

export async function getAction(db: Executor, tenantId: string, id: string, lock = false): Promise<ActionRow> {
  const q = db.select().from(actions).where(and(eq(actions.tenantId, tenantId), eq(actions.id, id)));
  const [a] = lock ? await q.for('update') : await q;
  if (!a) throw notFound('Azione');
  return a;
}

async function originIncident(db: Executor, tenantId: string, a: Pick<ActionRow, 'originType' | 'originId'>) {
  if (a.originType !== 'incident' || !a.originId) return null;
  const [i] = await db.select().from(incidents).where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, a.originId)));
  return i ?? null;
}

/** MVP 2, tappa 2: fornitore d'origine di un'azione nata da una contestazione o da una verifica del fornitore. */
const VENDOR_ORIGINS = new Set(['vendor_dispute', 'vendor_assessment']);
async function originVendor(db: Executor, tenantId: string, a: Pick<ActionRow, 'originType' | 'originId'>) {
  if (!VENDOR_ORIGINS.has(a.originType) || !a.originId) return null;
  let vendorId: string | undefined;
  if (a.originType === 'vendor_dispute') {
    [{ vendorId } = { vendorId: undefined }] = await db.select({ vendorId: vendorDisputes.vendorId }).from(vendorDisputes).where(and(eq(vendorDisputes.tenantId, tenantId), eq(vendorDisputes.id, a.originId)));
  } else {
    [{ vendorId } = { vendorId: undefined }] = await db.select({ vendorId: vendorAssessments.vendorId }).from(vendorAssessments).where(and(eq(vendorAssessments.tenantId, tenantId), eq(vendorAssessments.id, a.originId)));
  }
  if (!vendorId) return null;
  const [v] = await db.select().from(vendors).where(and(eq(vendors.tenantId, tenantId), eq(vendors.id, vendorId)));
  return v ?? null;
}

/** T-201: le parti escluse dalla verifica le decide il punto unico (`policy.ts`). */
export { excludedFromVerification } from '../domain/policy.js';

/** Ha titolo sull'origine: per un incidente il suo responsabile o il CAIO; per «altro» CAIO e Compliance. */
export async function hasOriginTitle(db: Executor, tenantId: string, p: { userId: string; role: string }, a: Pick<ActionRow, 'originType' | 'originId'>): Promise<boolean> {
  if (p.role === 'caio') return true;
  if (a.originType === 'incident') return (await originIncident(db, tenantId, a))?.incidentManagerId === p.userId;
  if (VENDOR_ORIGINS.has(a.originType)) return (await originVendor(db, tenantId, a))?.relationshipOwnerId === p.userId;
  return p.role === 'compliance';
}

/** Modulo delle attività di un'azione: quello della sua origine. */
function moduleOf(a: Pick<ActionRow, 'originType'>): string {
  if (a.originType === 'audit_finding') return 'assurance';
  return a.originType === 'incident' ? 'incidents' : VENDOR_ORIGINS.has(a.originType) ? 'vendors' : a.originType === 'oversight' ? 'oversight' : 'registry';
}

const OWNER_ROLES = new Set(['caio', 'system_owner', 'compliance', 'security', 'procurement', 'hr']);
/** MVP 2, Sorveglianza umana (D4): la verifica anticipata dopo un allarme va all'auditor non coinvolto nel punto. */
const OVERSIGHT_OWNER_ROLES = new Set([...OWNER_ROLES, 'auditor']);

/** Persona attiva del tenant; per responsabile e verificatore anche il ruolo ammesso (`01` §5.2). */
async function assertActiveUser(db: Executor, tenantId: string, id: string, field: string, originType?: string) {
  const [u] = await db.select({ id: users.id, role: users.role }).from(users).where(and(eq(users.tenantId, tenantId), eq(users.id, id), eq(users.active, true)));
  if (!u) throw validationError('La persona indicata non è un utente attivo della tua organizzazione', { field });
  if (field === 'ownerId' && !(originType === 'oversight' ? OVERSIGHT_OWNER_ROLES : OWNER_ROLES).has(u.role)) throw validationError('Auditor e board non possono essere responsabili di un’azione: scegli un’altra persona', { field });
  // MVP 2, tappa 2 (§5): il rientro di un fornitore lo può verificare anche il responsabile dell'impiego
  const vendorVerifier = originType === 'vendor_dispute' && u.role === 'system_owner';
  if (field === 'verifierId' && !VERIFIER_ROLES.has(u.role) && !vendorVerifier) throw validationError('Verificano le azioni CAIO, Compliance, Security o Auditor: scegli un’altra persona', { field });
  // Verifiche indipendenti (SoD-AUD-3): la chiusura di un rilievo la verifica un auditor
  if (field === 'verifierId' && originType === 'audit_finding' && u.role !== 'auditor') throw validationError('La chiusura di un rilievo la verifica un auditor (diverso da chi esegue): scegli un auditor', { field });
}

function sod(message: string, details: Record<string, unknown> = {}) {
  return new AppError(403, 'SEGREGATION_OF_DUTIES', message, details);
}

/** T-116: a presidio d'origine spento non si riduce la tutela (accettare il rischio, ritirare o riformulare). */
async function assertOriginActive(ctx: EngineCtx, a: Pick<ActionRow, 'originType'>, what: string): Promise<void> {
  if (a.originType === 'incident' && !(await activeModules(ctx.db, ctx.tenantId)).has('incidents')) {
    throw conflict('MODULE_INACTIVE', `Il presidio «Incidenti» è spento: ${what} non si può decidere finché non viene riattivato`, { module: 'incidents' });
  }
  if (VENDOR_ORIGINS.has(a.originType) && !(await activeModules(ctx.db, ctx.tenantId)).has('vendors')) {
    throw conflict('MODULE_INACTIVE', `Il presidio «Fornitori» è spento: ${what} non si può decidere finché non viene riattivato`, { module: 'vendors' });
  }
  if (a.originType === 'oversight' && !(await activeModules(ctx.db, ctx.tenantId)).has('oversight')) {
    throw conflict('MODULE_INACTIVE', `Il presidio «Sorveglianza umana» è spento: ${what} non si può decidere finché non viene riattivato`, { module: 'oversight' });
  }
  if (a.originType === 'audit_finding' && !(await activeModules(ctx.db, ctx.tenantId)).has('assurance')) {
    throw conflict('MODULE_INACTIVE', `Il presidio «Verifiche indipendenti» è spento: ${what} non si può decidere finché non viene riattivato`, { module: 'assurance' });
  }
}

// ---------------------------------------------------------------- attività generate dallo stato

/**
 * L'azione è l'oggetto di governo, l'attività è il promemoria: `open` → attività al responsabile, `declared_done` →
 * attività al verificatore, `under_review` → decisione al CAIO (creata da `postpone`). Le attività che non
 * corrispondono più allo stato si chiudono.
 */
export async function syncActionTasks(ctx: EngineCtx, a: ActionRow): Promise<void> {
  const open = await ctx.db
    .select()
    .from(tasks)
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.subjectType, 'action'), eq(tasks.subjectId, a.id), eq(tasks.status, 'open'), inArray(tasks.category, ['action_todo', 'action_verification'])));
  // T-201: l'attività di verifica va al nominato se ancora ammesso, altrimenti a chi governa (punto unico); nessuno → «manca chi può farlo»
  const vt = a.status === 'declared_done' ? await verificationAssignee(ctx.db, ctx.tenantId, a) : null;
  const want = a.status === 'open' ? { category: 'action_todo', assignee: a.ownerId } : a.status === 'declared_done' ? { category: 'action_verification', assignee: vt!.userId } : null;
  for (const t of open) {
    if (!want || t.category !== want.category || t.assigneeId !== want.assignee) {
      await ctx.db
        .update(tasks)
        .set({
          // fatta se l'azione è andata avanti (dichiarata eseguita o verificata), annullata se è cambiata per altre vie
          status: (t.category === 'action_todo' && a.status === 'declared_done') || (t.category === 'action_verification' && a.verifiedAt) ? 'done' : 'cancelled',
          outcome: `action_${a.status}`,
          completedBy: ctx.actor?.userId ?? null,
          completedAt: now(),
        })
        .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, t.id)));
    }
  }
  if (!want || open.some((t) => t.category === want.category && t.assigneeId === want.assignee)) return;
  const title = want.category === 'action_todo' ? `${a.title}` : `Verificare l’efficacia dell’azione «${a.title}»`;
  const dueDate = want.category === 'action_todo' ? a.dueDate : addDays(romeDay(new Date((a.declaredDoneAt ?? now()).getTime() + a.observationDays * 86_400_000)), 15);
  const [t] = await ctx.db
    .insert(tasks)
    .values({
      tenantId: ctx.tenantId,
      systemId: a.systemId,
      kind: 'action',
      category: want.category,
      module: moduleOf(a),
      title: title.slice(0, 300),
      contextLabel: 'Azione correttiva',
      dueDate,
      escalation: 'default',
      assigneeId: want.assignee,
      requestedBy: a.createdBy,
      subjectType: 'action',
      subjectId: a.id,
      createdAt: now(),
    })
    .returning();
  if (!want.assignee && vt?.need) {
    const { markAssigneeMissing } = await import('../domain/assignments.js');
    await markAssigneeMissing(ctx.db, ctx.tenantId, t.id, '', vt.need, t.title, a.verifierId ? 'Il verificatore nominato non è più ammesso (parte in causa o non attivo) e nessuno di riserva lo è' : 'Nessun verificatore ammesso');
  }
  if (want.assignee) {
    await enqueueNotification(ctx.db, ctx.tenantId, {
      userIds: [want.assignee],
      event: want.category === 'action_todo' ? 'action.assigned' : 'action.declared_done',
      title: want.category === 'action_todo' ? `Sei responsabile dell’azione «${a.title}»` : `L’azione «${a.title}» è stata dichiarata eseguita: tocca a te verificarla`,
      link: { kind: 'action', id: a.id },
    });
    void t;
  }
}

// ---------------------------------------------------------------- creazione

export type CreateActionInput = {
  originType: 'incident' | 'other' | 'vendor_dispute' | 'vendor_assessment' | 'oversight' | 'audit_finding' | 'board_resolution';
  originId?: string;
  /** Verifiche indipendenti: l'azione ha l'id del rilievo (1:1) e nasce «da decidere» (`awaiting_decision`). */
  id?: string;
  status?: 'open' | 'awaiting_decision';
  isLegalBreach?: boolean;
  /** MVP 2, tappa 2: impiego dell'azione per le origini senza impiego proprio (fornitori) */
  systemId?: string;
  /** MVP 2, tappa 2: `vendor` per le azioni eseguite dal fornitore (piano di rientro); il responsabile resta interno */
  executorParty?: 'internal' | 'vendor';
  kind: string;
  addresses?: string;
  addressesRef?: string;
  title: string;
  description?: string;
  ownerId: string;
  dueDate: string;
  closureCriterion: string;
  expectedEvidence: string;
  verifierId?: string;
};

export async function createAction(ctx: Ctx, input: CreateActionInput, opts: { recurrenceOfId?: string; skipChecks?: boolean; dutyKind?: DutyKind; boardResolution?: boolean } = {}): Promise<ActionRow> {
  // T-199: la classificazione del dovere la fissa il server (mai il corpo della richiesta) e non cambia più
  const dutyKind: DutyKind = input.originType === 'audit_finding' ? 'audit_finding' : opts.skipChecks && opts.dutyKind ? opts.dutyKind : 'operational';
  let systemId: string | null = null;
  let observationDays = 0;
  let isLegalBreach = false;
  if (input.originType === 'incident') {
    if (!input.originId) throw validationError('Indica l’incidente d’origine', { field: 'originId' });
    if (!(await activeModules(ctx.db, ctx.tenantId)).has('incidents')) {
      throw conflict('MODULE_INACTIVE', 'Il presidio «Incidenti» non è attivo: non si creano azioni da un incidente', { module: 'incidents' });
    }
    const [inc] = await ctx.db.select().from(incidents).where(and(eq(incidents.tenantId, ctx.tenantId), eq(incidents.id, input.originId))).for('update');
    if (!inc) throw validationError('L’incidente indicato non esiste nella tua organizzazione', { field: 'originId' });
    if (!opts.skipChecks && ctx.actor.role !== 'caio' && inc.incidentManagerId !== ctx.actor.userId) {
      throw forbidden('Creano le azioni di un incidente il suo responsabile o il CAIO');
    }
    const [rca] = await ctx.db.select().from(incidentRcas).where(and(eq(incidentRcas.tenantId, ctx.tenantId), eq(incidentRcas.incidentId, inc.id)));
    const okState = ['actions', 'closure_check'].includes(inc.status) || (inc.status === 'analysis' && rca?.status === 'validated');
    if (!okState) throw conflict('ORIGIN_CLOSED', `${inc.code} non accetta azioni adesso: si creano dopo la validazione dell’analisi delle cause e prima della chiusura`);
    if (!input.addresses || !['cause', 'detection_gap', 'other'].includes(input.addresses)) {
      throw validationError('Indica che cosa corregge l’azione: una causa o una lacuna nei controlli', { field: 'addresses' });
    }
    if (input.addresses !== 'other') {
      const items = input.addresses === 'cause' ? (rca?.rootCauses ?? []).map((c) => c.id) : (rca?.detectionGaps ?? []).map((g) => g.id);
      if (!input.addressesRef || !items.includes(input.addressesRef)) {
        throw validationError('La causa o la lacuna indicata non esiste nell’analisi validata', { field: 'addressesRef' });
      }
    }
    systemId = inc.systemId;
    const policy = await incidentPolicyVersion(ctx.db, ctx.tenantId, inc.policyVersion);
    observationDays = policy.observationDays[(inc.severityAtTriage ?? inc.severity ?? 's4') as Severity];
    // collegata a un obbligo di legge se l'incidente ha comunicazioni di un regime di legge in gioco
    const legal = await ctx.db
      .select({ id: notificationObligations.id })
      .from(notificationObligations)
      .where(and(eq(notificationObligations.tenantId, ctx.tenantId), eq(notificationObligations.subjectType, 'incident'), eq(notificationObligations.subjectId, inc.id), inArray(notificationObligations.status, ['due', 'submitted', 'to_assess'])));
    isLegalBreach = legal.length > 0;
  } else if (VENDOR_ORIGINS.has(input.originType)) {
    // MVP 2, tappa 2: le crea solo il servizio dei fornitori (piano di rientro, condizioni della verifica, uscita), che
    // ha già verificato permessi e stato dell'origine
    if (!opts.skipChecks) throw forbidden('Le azioni di un fornitore si creano dal piano di rientro o dalla decisione sulla verifica');
    if (!input.originId) throw validationError('Indica l’origine', { field: 'originId' });
    if (!(await activeModules(ctx.db, ctx.tenantId)).has('vendors')) {
      throw conflict('MODULE_INACTIVE', 'Il presidio «Fornitori» non è attivo: non si creano azioni da un fornitore', { module: 'vendors' });
    }
    systemId = input.systemId ?? null;
  } else if (input.originType === 'oversight') {
    // MVP 2, Sorveglianza umana: le crea solo il servizio del presidio (condizioni «in parte», verifica anticipata)
    if (!opts.skipChecks) throw forbidden('Le azioni della sorveglianza umana nascono dall’approvazione del controllo o da un allarme');
    if (!input.originId) throw validationError('Indica l’origine', { field: 'originId' });
    if (!(await activeModules(ctx.db, ctx.tenantId)).has('oversight')) {
      throw conflict('MODULE_INACTIVE', 'Il presidio «Sorveglianza umana» non è attivo: non si creano azioni da un punto decisionale', { module: 'oversight' });
    }
    systemId = input.systemId ?? null;
  } else if (input.originType === 'audit_finding') {
    // Verifiche indipendenti: le crea solo il servizio del presidio, all'emissione del rapporto (A3)
    if (!opts.skipChecks) throw forbidden('Le azioni dei rilievi nascono dall’emissione del rapporto di una verifica');
    if (!input.originId) throw validationError('Indica l’origine', { field: 'originId' });
    if (!(await activeModules(ctx.db, ctx.tenantId)).has('assurance')) {
      throw conflict('MODULE_INACTIVE', 'Il presidio «Verifiche indipendenti» non è attivo: non si creano azioni da un rilievo', { module: 'assurance' });
    }
    systemId = input.systemId ?? null;
    isLegalBreach = input.isLegalBreach ?? false;
  } else if (input.originType === 'board_resolution') {
    // Relazione al vertice (0041): le crea solo il servizio del presidio, quando il decisore registra una decisione
    // (policy.decideBoardReportAct); responsabile e verificatore passano comunque dai controlli qui sotto
    if (!opts.boardResolution) throw forbidden('Le azioni decise dal vertice nascono dalla registrazione della decisione');
    if (!input.originId) throw validationError('Indica la relazione d’origine', { field: 'originId' });
    systemId = input.systemId ?? null;
  } else {
    if (!['caio', 'compliance'].includes(ctx.actor.role)) throw forbidden('Le azioni senza origine le creano il CAIO o Compliance');
    if (input.originId) throw validationError('Un’azione «altro» non ha un’origine', { field: 'originId' });
  }
  await assertActiveUser(ctx.db, ctx.tenantId, input.ownerId, 'ownerId', input.originType);
  if (input.verifierId) {
    await assertActiveUser(ctx.db, ctx.tenantId, input.verifierId, 'verifierId', input.originType);
    // T-196: il verificatore passa dal punto unico (l'auditor verifica solo le azioni dei rilievi; la squadra no)
    if (!opts.skipChecks) await assignField(ctx.db, ctx.tenantId, 'routes/actions.ts#createBody.verifierId', input.verifierId, { systemId, origin: originOfAction({ dutyKind }) });
    // T-201: chi può verificare lo decide il punto unico (parti in causa escluse; verifica anticipata solo chi governa)
    await assertVerification(ctx.db, ctx.tenantId, input.verifierId, { id: '', code: 'la nuova azione', ownerId: input.ownerId, verifierId: input.verifierId, systemId, dutyKind, originType: input.originType, originId: input.originId ?? null }, 'nominate');
  }
  if (input.dueDate < today()) throw validationError('La scadenza non può essere nel passato', { field: 'dueDate' });
  const year = Number(romeDay(now()).slice(0, 4));
  const code = `AZ-${year}-${String(await nextCounter(ctx.db, ctx.tenantId, 'action', year)).padStart(4, '0')}`;
  const [a] = await ctx.db
    .insert(actions)
    .values({
      ...(input.id ? { id: input.id } : {}),
      tenantId: ctx.tenantId,
      code,
      originType: input.originType,
      originId: input.originId ?? null,
      dutyKind,
      systemId,
      title: input.title,
      description: input.description ?? null,
      kind: input.kind,
      addresses: input.addresses ?? null,
      addressesRef: input.addressesRef ?? null,
      isLegalBreach,
      ownerId: input.ownerId,
      dueDate: input.dueDate,
      originalDueDate: input.dueDate,
      closureCriterion: input.closureCriterion,
      expectedEvidence: input.expectedEvidence,
      verifierId: input.verifierId ?? null,
      executorParty: input.executorParty ?? 'internal',
      observationDays,
      recurrenceOfId: opts.recurrenceOfId ?? null,
      status: input.status ?? 'open',
      createdBy: ctx.actor.userId,
      createdAt: now(),
      updatedAt: now(),
    })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'action.created',
    entityType: 'action',
    entityId: a.id,
    systemId,
    summary: `Creata l’azione ${a.code} «${a.title}»${input.originType === 'incident' ? ' da un incidente' : input.originType === 'vendor_dispute' ? ' da una contestazione al fornitore' : input.originType === 'vendor_assessment' ? ' dalla verifica di un fornitore' : input.originType === 'oversight' ? ' dalla sorveglianza umana' : input.originType === 'audit_finding' ? ' da un rilievo di verifica indipendente' : input.originType === 'board_resolution' ? ' da una decisione del vertice' : ''}`,
    after: { code: a.code, originType: a.originType, originId: a.originId, kind: a.kind, ownerId: a.ownerId, dueDate: a.dueDate, closureCriterion: a.closureCriterion, observationDays, isLegalBreach },
  });
  await syncActionTasks(ctx, a);
  return a;
}

// ---------------------------------------------------------------- modifica, prove, dichiarazione

const LOCKED = ['closureCriterion', 'dueDate', 'originalDueDate', 'originType', 'originId', 'expectedEvidence', 'code'];

export async function patchAction(ctx: Ctx, id: string, body: Record<string, unknown>) {
  const locked = Object.keys(body).filter((k) => LOCKED.includes(k));
  if (locked.length) {
    throw conflict('CLOSURE_CRITERION_LOCKED', locked.includes('dueDate') ? 'La scadenza si sposta solo con un rinvio approvato («Rinvia»)' : 'Criterio di chiusura, prova attesa e origine sono fissati alla creazione e non si modificano', { fields: locked });
  }
  const a = await getAction(ctx.db, ctx.tenantId, id, true);
  // T-199: un'azione affidata all'auditor (verifica anticipata) la modifica solo chi la conduce o chi governa
  // (CAIO non in conflitto, altrimenti il vertice): mai la parte verificata
  if (a.dutyKind === 'early_verification') await assertAuditWorkEditable(ctx.db, ctx.tenantId, ctx.actor, a);
  else if (!(await hasOriginTitle(ctx.db, ctx.tenantId, ctx.actor, a))) throw forbidden('Modifica l’azione chi ha titolo sull’origine (per un incidente il suo responsabile) o il CAIO');
  if (!['open', 'declared_done', 'under_review'].includes(a.status)) throw conflict('ACTION_STATE_CHANGED', 'L’azione è chiusa: non si modifica');
  const patch: Partial<ActionRow> = {};
  if (typeof body.title === 'string' && body.title !== a.title) {
    const proofs = await ctx.db.select({ id: actionProofs.id }).from(actionProofs).where(and(eq(actionProofs.tenantId, ctx.tenantId), eq(actionProofs.actionId, a.id))).limit(1);
    if (proofs.length) throw conflict('CLOSURE_CRITERION_LOCKED', 'Il titolo non si corregge dopo la prima prova allegata', { fields: ['title'] });
    patch.title = body.title;
  }
  if (body.description !== undefined) patch.description = (body.description as string | null) ?? null;
  if (typeof body.ownerId === 'string' && body.ownerId !== a.ownerId) {
    await assertActiveUser(ctx.db, ctx.tenantId, body.ownerId, 'ownerId');
    if (a.dutyKind === 'early_verification') {
      // T-199: la verifica anticipata resta lavoro di un auditor (la classificazione non cambia, la persona sì)
      const [u] = await ctx.db.select({ role: users.role }).from(users).where(and(eq(users.tenantId, ctx.tenantId), eq(users.id, body.ownerId)));
      if (u?.role !== 'auditor') throw validationError('La verifica anticipata la conduce un auditor: scegli un auditor', { field: 'ownerId' });
    }
    if (a.verifierId === body.ownerId) throw sod('Il responsabile non può essere anche il verificatore', { field: 'ownerId' });
    patch.ownerId = body.ownerId;
  }
  if (body.verifierId !== undefined && body.verifierId !== a.verifierId) {
    if (body.verifierId !== null) {
      // ordine invariato per i ruoli (400 verifierId); sulla verifica anticipata il ruolo non conta: decide solo il punto unico
      if (a.dutyKind !== 'early_verification') await assertActiveUser(ctx.db, ctx.tenantId, String(body.verifierId), 'verifierId', a.originType);
      // T-201: anche chi nomina la verifica anticipata (l'auditor) non sceglie la parte verificata
      await assertVerification(ctx.db, ctx.tenantId, String(body.verifierId), { ...a, ownerId: patch.ownerId ?? a.ownerId }, 'nominate');
      // T-196: dal punto unico (PATCH /actions/:id)
      await assignField(ctx.db, ctx.tenantId, 'routes/actions.ts#patchBody.verifierId', String(body.verifierId), { systemId: a.systemId, origin: originOfAction(a) });
    }
    patch.verifierId = (body.verifierId as string | null) ?? null;
  }
  if (Object.keys(patch).length === 0) return a;
  const [u] = await ctx.db
    .update(actions)
    .set({ ...patch, updatedAt: now(), rowVersion: a.rowVersion + 1 })
    .where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id)))
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'action.updated',
    entityType: 'action',
    entityId: a.id,
    systemId: a.systemId,
    summary: `${a.code}: modificati ${Object.keys(patch).join(', ')}`,
    rationale: (body.rationale as string) ?? null,
    before: Object.fromEntries(Object.keys(patch).map((k) => [k, (a as Record<string, unknown>)[k] ?? null])),
    after: patch,
  });
  await syncActionTasks(ctx, u);
  return u;
}

export async function addProof(ctx: Ctx, id: string, file: { storageKey: string; sha256: string; mimeType: string; sizeBytes: number; filename: string }, note: string | null) {
  const a = await getAction(ctx.db, ctx.tenantId, id, true);
  if (a.ownerId !== ctx.actor.userId && ctx.actor.role !== 'caio') throw forbidden('Allega le prove il responsabile dell’azione (o il CAIO)');
  // T-205: un riesame in attesa non blocca gli atti che proteggono: le prove si allegano anche in riesame
  if (a.status !== 'open' && a.status !== 'under_review') throw conflict('ACTION_STATE_CHANGED', 'Le prove si allegano finché l’azione è da fare');
  const [p] = await ctx.db
    .insert(actionProofs)
    .values({ tenantId: ctx.tenantId, actionId: a.id, ...file, note, uploadedBy: ctx.actor.userId, uploadedAt: now() })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'action.proof_attached',
    entityType: 'action',
    entityId: a.id,
    systemId: a.systemId,
    summary: `${a.code}: allegata la prova «${file.filename}»`,
    after: { documentId: p.id, sha256: file.sha256, sizeBytes: file.sizeBytes, mimeType: file.mimeType },
  });
  return p;
}

export async function declareDone(ctx: Ctx, id: string, input: { rationale: string; verifierId?: string }) {
  const a = await getAction(ctx.db, ctx.tenantId, id, true);
  if (a.ownerId !== ctx.actor.userId) throw forbidden('Dichiara eseguita l’azione il suo responsabile');
  // T-205: anche in riesame (eseguire l'azione chiude da sé il riesame e il rinvio in attesa)
  if (a.status !== 'open' && a.status !== 'under_review') throw conflict('ACTION_STATE_CHANGED', `L’azione è «${ACTION_STATUS_LABELS[a.status]}»: non si può dichiarare eseguita`);
  const proofs = await ctx.db.select({ id: actionProofs.id }).from(actionProofs).where(and(eq(actionProofs.tenantId, ctx.tenantId), eq(actionProofs.actionId, a.id)));
  if (proofs.length === 0) throw conflict('PROOF_REQUIRED', `Allega almeno una prova prima di dichiarare eseguita l’azione: ${a.expectedEvidence}`);
  if (a.originType === 'audit_finding' && a.verifiedAt) {
    // T-186: dopo una verifica non positiva (es. «ricorrente») serve una prova nuova, successiva alla verifica
    const fresh = await ctx.db
      .select({ id: actionProofs.id, at: actionProofs.uploadedAt })
      .from(actionProofs)
      .where(and(eq(actionProofs.tenantId, ctx.tenantId), eq(actionProofs.actionId, a.id)));
    if (!fresh.some((x) => x.at.getTime() > a.verifiedAt!.getTime())) {
      throw conflict('PROOF_REQUIRED', `La verifica del ${romeDay(a.verifiedAt)} non ha chiuso il rilievo: allega una prova nuova di quanto hai fatto dopo, poi dichiara eseguita l’azione`);
    }
  }
  const verifierId = input.verifierId ?? a.verifierId;
  if (!verifierId) throw validationError('Indica chi verificherà l’efficacia dell’azione', { field: 'verifierId' });
  // ordine invariato per i ruoli (400 verifierId); la verifica anticipata la decide solo il punto unico (anche il vertice di riserva)
  if (a.dutyKind !== 'early_verification') await assertActiveUser(ctx.db, ctx.tenantId, verifierId, 'verifierId', a.originType);
  // T-201: poi la parte in causa e la regola della verifica anticipata
  await assertVerification(ctx.db, ctx.tenantId, verifierId, { ...a, declaredDoneBy: ctx.actor.userId }, 'nominate');
  // T-196: anche il verificatore già indicato si ricontrolla qui (chi dichiara eseguita sceglie o conferma chi verifica)
  await assignField(ctx.db, ctx.tenantId, 'routes/actions.ts#POST /actions/:id/declare-done.verifierId', verifierId, { systemId: a.systemId, origin: originOfAction(a) });
  const t = now();
  const [u] = await ctx.db
    .update(actions)
    .set({ status: 'declared_done', declaredDoneAt: t, declaredDoneBy: ctx.actor.userId, doneNote: input.rationale, verifierId, updatedAt: t, rowVersion: a.rowVersion + 1 })
    .where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id)))
    .returning();
  await supersedeActionReductions(ctx, a, 'l’azione è stata dichiarata eseguita');
  // giro 22 (T-225): il verificatore ammesso c'è: l'attività «manca un verificatore ammesso» è risolta
  await ctx.db
    .update(tasks)
    .set({ status: 'done', outcome: 'verifier_found', completedBy: ctx.actor?.userId ?? null, completedAt: t })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.resolvesCondition, `early_verifier:${a.id}`), eq(tasks.status, 'open')));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'action.declared_done',
    entityType: 'action',
    entityId: a.id,
    systemId: a.systemId,
    summary: `${a.code}: dichiarata eseguita (non ancora chiusa: la verifica spetta a un’altra persona)`,
    rationale: input.rationale,
    before: { status: 'open' },
    after: { status: 'declared_done', verifierId, proofs: proofs.length, availableFrom: availableFrom(u)?.toISOString() ?? null },
  });
  await syncActionTasks(ctx, u);
  return u;
}

export function availableFrom(a: Pick<ActionRow, 'declaredDoneAt' | 'observationDays'>): Date | null {
  return a.declaredDoneAt ? new Date(a.declaredDoneAt.getTime() + a.observationDays * 86_400_000) : null;
}

// ---------------------------------------------------------------- verifica

export async function verifyAction(ctx: Ctx, id: string, input: { outcome: string; rationale: string; newDueDate?: string }) {
  const a = await getAction(ctx.db, ctx.tenantId, id, true);
  if (a.status !== 'declared_done') throw conflict('ACTION_STATE_CHANGED', `L’azione è «${ACTION_STATUS_LABELS[a.status]}»: si verifica solo dopo la dichiarazione di esecuzione`);
  // T-196 (audit-0.6.0): un auditor verifica solo le azioni nate da un rilievo; verificare un'azione operativa sarebbe un
  // atto proprio che lo esclude dall'impiego per 24 mesi
  if (ctx.actor.role === 'auditor' && originOfAction(a) !== 'audit_finding') {
    throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'Un auditor verifica solo le azioni nate da un rilievo di una verifica indipendente: l’esito di questa azione lo verifica CAIO, Compliance o Security', { rule: 'SoD-AUD-6', actionId: a.id, systemId: a.systemId });
  }
  // Verifiche indipendenti (SoD-AUD-3): chi è verificato non chiude i rilievi; la chiusura la verifica un auditor
  if (a.originType === 'audit_finding' && ctx.actor.role !== 'auditor') throw forbidden('La chiusura di un rilievo la verifica un auditor, diverso da chi ha eseguito l’azione');
  // a presidio spento prove e dichiarazione proseguono dal registro azioni; la verifica che chiude il rilievo no
  if (a.originType === 'audit_finding') await assertOriginActive(ctx, a, 'la verifica della chiusura di un rilievo');
  // T-201: verifica il nominato, se ancora ammesso; altrimenti chi governa. Mai una parte in causa (punto unico)
  const vd = await assertVerification(ctx.db, ctx.tenantId, ctx.actor.userId, a, 'perform');
  const from = availableFrom(a)!;
  const t = now();
  if (input.outcome === 'effective' && t.getTime() < from.getTime()) {
    throw conflict('OBSERVATION_PERIOD_RUNNING', `Il periodo di osservazione finisce il ${romeDay(from)}: prima non si può verificare l’effetto`, { availableFrom: from.toISOString() });
  }
  if (input.outcome === 'not_done' && !input.newDueDate) throw validationError('Con «Non è finita» indica la nuova scadenza', { field: 'newDueDate' });
  if (input.newDueDate && input.newDueDate < today()) throw validationError('La nuova scadenza non può essere nel passato', { field: 'newDueDate' });
  const base = { verifiedAt: t, verifiedBy: ctx.actor.userId, verificationOutcome: input.outcome, verificationRationale: input.rationale, updatedAt: t, rowVersion: a.rowVersion + 1 };
  let patch: Partial<ActionRow>;
  // T-186: sul rilievo di una verifica «ricorrente» non chiude: la stessa azione (stesso rilievo, stesso segno di legge,
  // stesso verificatore) si riapre con una nuova scadenza entro il termine del grado
  const findingRecurrent = a.originType === 'audit_finding' && input.outcome === 'recurrent';
  let finding: typeof auditFindings.$inferSelect | undefined;
  if (findingRecurrent) {
    [finding] = await ctx.db.select().from(auditFindings).where(and(eq(auditFindings.tenantId, ctx.tenantId), eq(auditFindings.id, a.id))).for('update');
    if (!finding) throw conflict('ACTION_STATE_CHANGED', 'Il rilievo di questa azione non è stato trovato');
  }
  if (findingRecurrent) {
    const due = addDays(today(), Math.min(30, GRADE_TERM[finding!.grade] ?? 30));
    patch = { ...base, status: 'open', dueDate: due, declaredDoneAt: null, declaredDoneBy: null, doneNote: null };
  } else if (input.outcome === 'effective' || input.outcome === 'recurrent') patch = { ...base, status: 'closed' };
  else if (input.outcome === 'not_done') patch = { ...base, status: 'open', dueDate: input.newDueDate!, declaredDoneAt: null, declaredDoneBy: null };
  else patch = { ...base, status: 'open', declaredDoneAt: null, declaredDoneBy: null };
  const [u] = await ctx.db.update(actions).set(patch).where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id))).returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'action.verified',
    entityType: 'action',
    entityId: a.id,
    systemId: a.systemId,
    summary: `${a.code}: verifica «${OUTCOME_LABELS[input.outcome]}»`,
    rationale: input.rationale,
    before: { status: 'declared_done' },
    after: { status: u.status, outcome: input.outcome, newDueDate: input.newDueDate ?? null, ...(vd.details.boardFallback ? { boardFallback: true } : {}) },
  });
  await enqueueNotification(ctx.db, ctx.tenantId, {
    userIds: [a.ownerId],
    event: 'action.verified',
    title: `Azione «${a.title}»: esito della verifica «${OUTCOME_LABELS[input.outcome]}»`,
    link: { kind: 'action', id: a.id },
  });
  let newActionId: string | undefined;
  let reopened = false;
  const inc = await originIncident(ctx.db, ctx.tenantId, a);
  if (findingRecurrent) {
    const count = (finding!.recurrenceCount ?? 0) + 1;
    await ctx.db.update(auditFindings).set({ recurrent: true, recurrenceCount: count, updatedAt: t }).where(and(eq(auditFindings.tenantId, ctx.tenantId), eq(auditFindings.id, a.id)));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'finding.recurrent',
      entityType: 'action',
      entityId: a.id,
      systemId: a.systemId,
      summary: `${a.code}: il problema si ripresenta, il rilievo resta aperto; l’azione riparte entro il ${u.dueDate} (verifica ${a.verifierId === ctx.actor.userId ? 'sempre di chi ha verificato' : 'di un auditor'})`,
      rationale: input.rationale,
      after: { status: 'open', dueDate: u.dueDate, recurrent: true, recurrenceCount: count, isLegalBreach: a.isLegalBreach },
    });
    // residuo T-186: dopo N ricorrenze il rilievo sale obbligatoriamente al CAIO (o al vertice), con traccia
    const { RECURRENCE_ESCALATION, escalateRecurrence } = await import('../assurance/service.js');
    if (count >= RECURRENCE_ESCALATION && !finding!.recurrenceEscalatedAt) await escalateRecurrence(ctx, a.id, count, input.rationale);
    newActionId = a.id;
    reopened = true;
  } else if (input.outcome === 'recurrent') {
    const next = await createAction(
      ctx,
      {
        originType: a.originType as CreateActionInput['originType'],
        originId: a.originId ?? undefined,
        systemId: a.systemId ?? undefined,
        executorParty: a.executorParty as 'internal' | 'vendor',
        kind: a.kind,
        addresses: a.addresses ?? undefined,
        addressesRef: a.addressesRef ?? undefined,
        title: a.title,
        description: a.description ?? undefined,
        ownerId: a.ownerId,
        dueDate: addDays(today(), 30),
        closureCriterion: a.closureCriterion,
        expectedEvidence: a.expectedEvidence,
      },
      { recurrenceOfId: a.id, skipChecks: true, dutyKind: a.dutyKind as DutyKind },
    );
    newActionId = next.id;
  }
  if (inc && (input.outcome === 'recurrent' || input.outcome === 'cause_not_found')) {
    await ctx.db
      .update(incidents)
      .set({ escalationLevel: Math.min(3, inc.escalationLevel + 1), causeKnown: input.outcome === 'recurrent' ? inc.causeKnown : false, updatedAt: t })
      .where(and(eq(incidents.tenantId, ctx.tenantId), eq(incidents.id, inc.id)));
    const caio = (await ctx.db.select({ id: users.id }).from(users).where(and(eq(users.tenantId, ctx.tenantId), eq(users.role, 'caio'), eq(users.active, true)))).map((r) => r.id);
    await enqueueNotification(ctx.db, ctx.tenantId, { userIds: caio, event: 'incident.escalated', title: `Incidente «${inc.title}»: un’azione non ha funzionato (${OUTCOME_LABELS[input.outcome]})`, urgent: true, link: { kind: 'incident', id: inc.id } });
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'incident.escalated',
      entityType: 'incident',
      entityId: inc.id,
      systemId: inc.systemId,
      summary: `${inc.code}: livello di escalation ${inc.escalationLevel + 1} (${OUTCOME_LABELS[input.outcome]} su ${a.code})`,
      after: { escalationLevel: Math.min(3, inc.escalationLevel + 1), actionId: a.id },
    });
    if (input.outcome === 'cause_not_found' && inc.workflowInstanceId && ['actions', 'closure_check'].includes(inc.status)) {
      // l'analisi torna da rifare: si riapre a un livello superiore
      await ctx.db
        .update(incidentRcas)
        .set({ status: 'returned', returnReason: 'other', returnRationale: `Riaperta: ${a.code} non ha funzionato, la causa non era quella. ${input.rationale}`.slice(0, 5000), updatedAt: t })
        .where(and(eq(incidentRcas.tenantId, ctx.tenantId), eq(incidentRcas.incidentId, inc.id)));
      await returnToStep(ctx, inc.workflowInstanceId, 'rca', `Riapertura dell’analisi: ${a.code} non ha funzionato`);
    }
  }
  await syncActionTasks(ctx, u);
  return { action: u, newActionId, ...(reopened ? { reopened: true } : {}) };
}

// ---------------------------------------------------------------- rinvio, riesame, accettazione del rischio

export async function postponeAction(ctx: Ctx, id: string, input: { newDueDate: string; rationale: string }) {
  const a = await getAction(ctx.db, ctx.tenantId, id, true);
  if (a.ownerId !== ctx.actor.userId) throw forbidden('Chiede il rinvio il responsabile dell’azione');
  if (a.status !== 'open') throw conflict('ACTION_STATE_CHANGED', `L’azione è «${ACTION_STATUS_LABELS[a.status]}»: non si rinvia`);
  if (input.newDueDate <= a.dueDate) throw validationError('La nuova scadenza deve essere successiva a quella attuale', { field: 'newDueDate' });
  const pending = await ctx.db
    .select({ id: actionPostponements.id })
    .from(actionPostponements)
    .where(and(eq(actionPostponements.tenantId, ctx.tenantId), eq(actionPostponements.actionId, a.id), eq(actionPostponements.status, 'pending')));
  if (pending.length) throw conflict('ACTION_STATE_CHANGED', 'C’è già un rinvio in attesa di decisione');
  const inc = await originIncident(ctx.db, ctx.tenantId, a);
  if (a.postponements >= 2) {
    // terzo rinvio: niente rinvio semplice, riesame (§A.4.2). T-204: chi riesamina si sceglie dal punto unico con le
    // parti dell'azione (responsabile dell'azione e dell'impiego, chi gestisce l'incidente d'origine, …): CAIO non parte
    // in causa, poi il vertice di riserva. T-199: sul lavoro di verifica riesamina chi governa la verifica.
    // T-206: una sola regola (DECISION_RULES.action_review: verifica anticipata → chi governa la verifica)
    const like = actionTaskLike('action_review', a, `action:${a.id}`, ctx.actor.userId);
    const pick = await pickTaskDecider(ctx.db, ctx.tenantId, like);
    // T-207: dopo un riesame decaduto (nessuno ammesso) nessun nuovo rinvio finché non c'è chi decide; tetto alle riproposte
    await assertCanPropose(ctx, like, pick);
    const [u] = await ctx.db.update(actions).set({ status: 'under_review', updatedAt: now(), rowVersion: a.rowVersion + 1 }).where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id))).returning();
    const task = await actionTask(ctx, u, {
      category: 'action_review',
      title: `Riesaminare l’azione «${a.title}»: chiesto un terzo rinvio`,
      assigneeId: pick.userId,
      pick,
      allowedActions: ['approve'],
      assessedBy: a.ownerId,
      resolves: `action:${a.id}`,
      consequence: 'Se non decidi, vale la scadenza attuale: l’azione resta da eseguire e le prove si possono allegare.',
      note: `Rinvio chiesto al ${input.newDueDate}: ${input.rationale}`.slice(0, 500),
    });
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'action.review_requested',
      entityType: 'action',
      entityId: a.id,
      systemId: a.systemId,
      summary: `${a.code}: terzo rinvio richiesto, l’azione passa in riesame${pick.boardFallback ? ' del vertice (riserva)' : ''}`,
      rationale: input.rationale,
      before: { status: 'open', postponements: a.postponements },
      after: { status: 'under_review', reviewTaskId: task.id, requestedDueDate: input.newDueDate },
    });
    await syncActionTasks(ctx, u);
    return { limitReached: true as const, reviewTaskId: task.id };
  }
  // T-204: approva chi gestisce l'incidente d'origine (ammesso al rinvio, non al riesame) se non è parte in causa;
  // altrimenti il punto unico con le parti dell'azione (DECISION_RULES.action_postponement)
  const like = actionTaskLike('action_postponement', a, null, ctx.actor.userId);
  const pick = await pickTaskDecider(ctx.db, ctx.tenantId, like);
  await assertCanPropose(ctx, like, pick); // T-207
  const approver = pick.userId;
  const [pp] = await ctx.db
    .insert(actionPostponements)
    .values({ tenantId: ctx.tenantId, actionId: a.id, fromDate: a.dueDate, toDate: input.newDueDate, rationale: input.rationale, requestedBy: ctx.actor.userId, status: 'pending', createdAt: now() })
    .returning();
  const task = await actionTask(ctx, a, {
    category: 'action_postponement',
    title: `Decidere il rinvio dell’azione «${a.title}» al ${input.newDueDate}`,
    assigneeId: approver,
    pick,
    allowedActions: ['approve', 'reject'],
    assessedBy: a.ownerId,
    resolves: `postponement:${pp.id}`,
    consequence: 'Se non decidi, resta la scadenza attuale.',
    note: input.rationale.slice(0, 500),
  });
  await ctx.db.update(actionPostponements).set({ taskId: task.id }).where(and(eq(actionPostponements.tenantId, ctx.tenantId), eq(actionPostponements.id, pp.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'action.postponement_requested',
    entityType: 'action',
    entityId: a.id,
    systemId: a.systemId,
    summary: `${a.code}: chiesto il rinvio dal ${a.dueDate} al ${input.newDueDate}`,
    rationale: input.rationale,
    after: { postponementId: pp.id, taskId: task.id },
  });
  return { limitReached: false as const, approvalTaskId: task.id };
}

/**
 * Accettazione del rischio dal registro azioni. Ordine dei controlli (documentato nel contratto): 403 ruolo (solo CAIO)
 * → 404 azione → 409 DECIDE_FROM_FINDING (azione di un rilievo: si decide dal rilievo, in qualunque stato) → 403
 * SEGREGATION_OF_DUTIES (la propria azione) → 409 ACTION_STATE_CHANGED → 409 MODULE_INACTIVE → 409
 * LEGAL_BREACH_NOT_ACCEPTABLE → 400 `until` (da domani, al massimo 12 mesi).
 */
export async function acceptRisk(ctx: Ctx, id: string, input: { rationale: string; until: string }) {
  const role = riskAcceptanceRole(ctx.actor.role);
  if (!role.allowed) throw forbidden(role.reason);
  const a = await getAction(ctx.db, ctx.tenantId, id, true);
  if (a.originType === 'audit_finding') throw conflict('DECIDE_FROM_FINDING', 'Sul rilievo di una verifica il rischio si accetta dalla decisione del rilievo («Verifiche indipendenti»)');
  // presidio d'origine spento: risponde prima di tutto (T-116), anche a chi sarebbe parte in causa
  await assertOriginActive(ctx, a, 'l’accettazione del rischio');
  // T-201: chi è parte in causa non accetta il rischio (punto unico)
  const rd = await decideActionRiskAcceptance(ctx.db, ctx.tenantId, ctx.actor, a);
  if (!rd.allowed) throw sod(rd.reason, { actionId: a.id, ...rd.details });
  if (a.status !== 'open') throw conflict('ACTION_STATE_CHANGED', `L’azione è «${ACTION_STATUS_LABELS[a.status]}»`);
  if (a.isLegalBreach) throw conflict('LEGAL_BREACH_NOT_ACCEPTABLE', 'L’azione è collegata a un obbligo di legge: il rischio non si può accettare, l’azione va eseguita');
  const max = addDays(today(), 366);
  if (input.until <= today() || input.until > max) throw validationError('L’accettazione del rischio vale da domani e al massimo 12 mesi', { field: 'until' });
  const [u] = await ctx.db
    .update(actions)
    .set({ status: 'risk_accepted', decision: 'risk_acceptance', riskAcceptedBy: ctx.actor.userId, riskAcceptedUntil: input.until, riskAcceptanceRationale: input.rationale, updatedAt: now(), rowVersion: a.rowVersion + 1 })
    .where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id)))
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'action.risk_accepted',
    entityType: 'action',
    entityId: a.id,
    systemId: a.systemId,
    summary: `${a.code}: rischio accettato dal CAIO fino al ${input.until}`,
    rationale: input.rationale,
    before: { status: 'open' },
    after: { status: 'risk_accepted', until: input.until },
  });
  await syncActionTasks(ctx, u);
  return u;
}

/** T-204: l'attività di decisione di un'azione prima di crearla (stessa forma con cui il motore controlla chi decide). */
export const actionTaskLike = (category: string, a: ActionRow, resolves: string | null, requestedBy: string): TaskLike => ({
  category,
  subjectType: 'action',
  subjectId: a.id,
  resolvesCondition: resolves,
  assessedBy: a.ownerId,
  requestedBy,
  systemId: a.systemId,
});
async function actionTask(
  ctx: EngineCtx,
  a: ActionRow,
  o: { category: string; title: string; assigneeId: string | null; pick?: DeciderPick; allowedActions: string[]; assessedBy: string; resolves: string; consequence: string; note?: string },
): Promise<TaskRow> {
  const [t] = await ctx.db
    .insert(tasks)
    .values({
      tenantId: ctx.tenantId,
      systemId: a.systemId,
      kind: 'decision',
      category: o.category,
      module: moduleOf(a),
      title: o.title.slice(0, 300),
      contextLabel: 'Azione correttiva',
      consequenceIfIgnored: o.consequence,
      note: o.note ?? (o.assigneeId ? null : 'Nessuna persona ammessa disponibile: serve un approvatore diverso dal responsabile.'),
      dueDate: addDays(today(), 5),
      escalation: 'default',
      assigneeId: o.assigneeId,
      requestedBy: ctx.actor?.userId ?? null,
      allowedActions: o.allowedActions,
      gate: [{ key: 'segregation', type: 'segregation_of_duties', label: 'Chi decide non è il responsabile dell’azione' }],
      assessedBy: o.assessedBy,
      resolvesCondition: o.resolves,
      subjectType: 'action',
      subjectId: a.id,
      facts: o.pick ? boardFallbackFacts(o.pick) : undefined,
      deciderRoles: o.pick?.roles ? [...o.pick.roles] : null,
      createdAt: now(),
    })
    .returning();
  if (o.assigneeId) await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [o.assigneeId], event: 'task.assigned', title: `Hai una decisione: ${o.title}`, link: { kind: 'task', id: t.id } });
  // T-205: nessuno ammesso → «manca chi può farlo»; se resta così, il giro quotidiano fa decadere la proposta
  else if (o.pick?.need) await (await import('../domain/assignments.js')).markAssigneeMissing(ctx.db, ctx.tenantId, t.id, '', o.pick.need, o.title, `Nessuna persona ammessa: ${o.pick.why ?? 'nessuno disponibile'}`);
  return t;
}

/** T-205: eseguire l'azione chiude il rinvio e il riesame in attesa (attività annullate «superate», evento). */
async function supersedeActionReductions(ctx: EngineCtx, a: ActionRow, why: string): Promise<void> {
  const closed = await ctx.db
    .update(tasks)
    .set({ status: 'cancelled', outcome: 'superseded', outcomeRationale: why, completedAt: now() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.subjectType, 'action'), eq(tasks.subjectId, a.id), eq(tasks.status, 'open'), inArray(tasks.category, ['action_postponement', 'action_review'])))
    .returning({ id: tasks.id });
  await ctx.db
    .update(actionPostponements)
    .set({ status: 'superseded' })
    .where(and(eq(actionPostponements.tenantId, ctx.tenantId), eq(actionPostponements.actionId, a.id), eq(actionPostponements.status, 'pending')));
  if (closed.length) {
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'action.reduction_superseded',
      entityType: 'action',
      entityId: a.id,
      systemId: a.systemId,
      summary: `${a.code}: rinvio o riesame in attesa superati (${why})`,
      after: { taskIds: closed.map((c) => c.id) },
    });
  }
}

// T-205: senza nessuno ammesso a decidere (dopo il termine breve) il rinvio decade e vale la scadenza attuale;
// il riesame decade e l'azione torna da fare con la scadenza attuale (nessun ritiro, nessuna riformulazione)
registerLapse('action_postponement', { hours: false }, async (ctx, task) => {
  const a = await actionOfTask(ctx, task);
  const ppId = (task.resolvesCondition ?? '').replace('postponement:', '');
  await ctx.db.update(actionPostponements).set({ status: 'lapsed' }).where(and(eq(actionPostponements.tenantId, ctx.tenantId), eq(actionPostponements.id, ppId), eq(actionPostponements.status, 'pending')));
  await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [a.ownerId], event: 'decision.lapsed_no_decider', title: `Azione «${a.title}»: rinvio non approvato, manca chi può decidere. Resta la scadenza del ${a.dueDate}`, link: { kind: 'action', id: a.id } });
  return { entityType: 'action', entityId: a.id, meanwhile: `Resta la scadenza del ${a.dueDate}.` };
});
registerLapse('action_review', { hours: false }, async (ctx, task) => {
  const a = await actionOfTask(ctx, task);
  if (a.status === 'under_review') {
    const [u] = await ctx.db.update(actions).set({ status: 'open', updatedAt: now(), rowVersion: a.rowVersion + 1 }).where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id))).returning();
    await syncActionTasks(ctx, u);
  }
  await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [a.ownerId], event: 'decision.lapsed_no_decider', title: `Azione «${a.title}»: riesame non deciso, manca chi può decidere. L’azione resta da fare entro il ${a.dueDate}`, link: { kind: 'action', id: a.id } });
  return { entityType: 'action', entityId: a.id, meanwhile: `L’azione «${a.title}» resta da eseguire con la scadenza del ${a.dueDate}: nessun ritiro, nessuna riformulazione.` };
});

async function actionOfTask(ctx: EngineCtx, task: TaskRow): Promise<ActionRow> {
  if (task.subjectType !== 'action' || !task.subjectId) throw new Error('attività senza azione');
  return getAction(ctx.db, ctx.tenantId, task.subjectId, true);
}

registerStandaloneHandler('action_postponement', async (ctx, task, input: DecisionInput) => {
  const a = await actionOfTask(ctx, task);
  const ppId = (task.resolvesCondition ?? '').replace('postponement:', '');
  const [pp] = await ctx.db.select().from(actionPostponements).where(and(eq(actionPostponements.tenantId, ctx.tenantId), eq(actionPostponements.id, ppId))).for('update');
  if (!pp || pp.status !== 'pending') throw conflict('ACTION_STATE_CHANGED', 'Il rinvio non è più in attesa');
  // T-199 (SoD-AUD-10): la scadenza del lavoro di verifica non la sposta la parte verificata
  if (a.dutyKind === 'early_verification' && a.ownerId !== ctx.actor!.userId) await assertAuditWorkEditable(ctx.db, ctx.tenantId, ctx.actor!, a);
  if (input.action === 'approve') {
    if (a.status !== 'open') throw conflict('ACTION_STATE_CHANGED', 'L’azione non è più da fare');
    // stesso schema di T-109: si concede solo se la scadenza è ancora quella da cui partiva la richiesta
    if (a.dueDate !== pp.fromDate) throw conflict('ACTION_STATE_CHANGED', `La scadenza è cambiata dopo la richiesta (ora ${a.dueDate}): il rinvio va ripresentato`);
    await ctx.db.update(actionPostponements).set({ status: 'approved', approvedBy: ctx.actor!.userId, approvedAt: now() }).where(eq(actionPostponements.id, pp.id));
    const [u] = await ctx.db
      .update(actions)
      .set({ dueDate: pp.toDate, postponements: a.postponements + 1, updatedAt: now(), rowVersion: a.rowVersion + 1 })
      .where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id)))
      .returning();
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'action.postponed',
      entityType: 'action',
      entityId: a.id,
      systemId: a.systemId,
      summary: `${a.code}: rinvio concesso dal ${pp.fromDate} al ${pp.toDate} (rinvio n. ${a.postponements + 1}; la scadenza originale ${a.originalDueDate} resta la base degli indicatori)`,
      rationale: input.rationale,
      before: { dueDate: a.dueDate, postponements: a.postponements },
      after: { dueDate: pp.toDate, postponements: a.postponements + 1 },
    });
    await ctx.db.update(tasks).set({ dueDate: pp.toDate }).where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.subjectId, a.id), eq(tasks.category, 'action_todo'), eq(tasks.status, 'open')));
    void u;
  } else {
    await ctx.db.update(actionPostponements).set({ status: 'rejected', approvedBy: ctx.actor!.userId, approvedAt: now() }).where(eq(actionPostponements.id, pp.id));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'action.postponement_rejected',
      entityType: 'action',
      entityId: a.id,
      systemId: a.systemId,
      summary: `${a.code}: rinvio respinto, resta la scadenza del ${a.dueDate}`,
      rationale: input.rationale,
    });
  }
});

registerStandaloneHandler('action_review', async (ctx, task, input: DecisionInput) => {
  const a = await actionOfTask(ctx, task);
  if (a.status !== 'under_review') throw conflict('ACTION_STATE_CHANGED', 'L’azione non è più in riesame');
  if (a.dutyKind === 'early_verification' && a.ownerId !== ctx.actor!.userId) await assertAuditWorkEditable(ctx.db, ctx.tenantId, ctx.actor!, a);
  const outcome = input.outcome;
  if (outcome === 'withdraw' || outcome === 'reformulate') await assertOriginActive(ctx, a, 'il ritiro o la riformulazione di un’azione');
  const x = input.extra ?? {};
  const t = now();
  if (outcome === 'resource') {
    const due = String(x.newDueDate ?? '');
    if (!due || due < today()) throw validationError('Con «dotare di risorse» indica la nuova scadenza (non nel passato)', { field: 'newDueDate' });
    const [u] = await ctx.db
      .update(actions)
      .set({ status: 'open', dueDate: due, postponements: a.postponements + 1, updatedAt: t, rowVersion: a.rowVersion + 1 })
      .where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id)))
      .returning();
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'action.review_decided', entityType: 'action', entityId: a.id, systemId: a.systemId, summary: `${a.code}: riesame — dotata di risorse, nuova scadenza ${due} (il contatore dei rinvii non si azzera)`, rationale: input.rationale, before: { status: 'under_review' }, after: { status: 'open', outcome, dueDate: due } });
    await syncActionTasks(ctx, u);
  } else if (outcome === 'withdraw') {
    const [u] = await ctx.db.update(actions).set({ status: 'withdrawn', updatedAt: t, rowVersion: a.rowVersion + 1 }).where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id))).returning();
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'action.review_decided', entityType: 'action', entityId: a.id, systemId: a.systemId, summary: `${a.code}: riesame — azione ritirata`, rationale: input.rationale, before: { status: 'under_review' }, after: { status: 'withdrawn', outcome } });
    await syncActionTasks(ctx, u);
  } else if (outcome === 'reformulate') {
    const title = String(x.newTitle ?? '').trim();
    const crit = String(x.newClosureCriterion ?? '').trim();
    if (title.length < 5 || crit.length < 10) throw validationError('Per riformulare indica il nuovo titolo e il nuovo criterio di chiusura', { field: title.length < 5 ? 'newTitle' : 'newClosureCriterion' });
    const next = await createAction(
      ctx as Ctx,
      {
        originType: a.originType as CreateActionInput['originType'],
        originId: a.originId ?? undefined,
        systemId: a.systemId ?? undefined,
        executorParty: a.executorParty as 'internal' | 'vendor',
        kind: a.kind,
        addresses: a.addresses ?? undefined,
        addressesRef: a.addressesRef ?? undefined,
        title,
        ownerId: a.ownerId,
        dueDate: String(x.newDueDate ?? addDays(today(), 30)),
        closureCriterion: crit,
        expectedEvidence: String(x.newExpectedEvidence ?? a.expectedEvidence),
        verifierId: a.verifierId ?? undefined,
      },
      { recurrenceOfId: undefined, skipChecks: true, dutyKind: a.dutyKind as DutyKind },
    );
    const [u] = await ctx.db.update(actions).set({ status: 'withdrawn', replacedById: next.id, updatedAt: t, rowVersion: a.rowVersion + 1 }).where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, a.id))).returning();
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'action.review_decided', entityType: 'action', entityId: a.id, systemId: a.systemId, summary: `${a.code}: riesame — riformulata come ${next.code}`, rationale: input.rationale, before: { status: 'under_review' }, after: { status: 'withdrawn', outcome, replacedBy: next.code } });
    await syncActionTasks(ctx, u);
  } else {
    throw validationError('Indica l’esito del riesame: riformulare, dotare di risorse o ritirare', { field: 'outcome' });
  }
});
