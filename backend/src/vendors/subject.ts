/**
 * Oggetti dei percorsi del presidio Fornitori (E1): verifica per impiego (`vendor_assessment`), contestazione
 * (`vendor_dispute`), contratto per il rinnovo (`contract`). Caricamento sempre filtrato per tenant; campi aggiornabili
 * dagli effetti `set_subject` in elenco chiuso. Nessun import del motore (niente cicli): le azioni del registro unico si
 * creano con un import dinamico.
 */
import { and, desc, eq, inArray, isNull, notInArray, or, gte } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { aiSystems, decisions, users } from '../db/schema.js';
import { actions } from '../db/schema-mvp2.js';
import { vendorAssessments, vendorContracts, vendorDisputes, vendorRemediationPlans, vendorSlaMeasurements, vendorSlas, vendors, vendorSystemLinks, vendorEvents } from '../db/schema-vendors.js';
import { recordEvent } from '../audit/audit.js';
import { auditEvents, workflowInstances } from '../db/schema.js';
import { now, romeDay } from '../util/clock.js';
import { addDays, addMonths, today as refToday } from '../util/dates.js';
import { fixedClock } from '../util/clock.js';
import { CLAUSE_LABELS } from './rules.js';

const today = () => {
  const f = fixedClock();
  return f ? romeDay(f) : refToday();
};
/** Fine del giorno (fuso di Roma, approssimata alle 23:00 UTC come l'orologio delle scadenze). */
export const endOfDay = (day: string | null | undefined): Date | null => (day ? new Date(`${day}T22:59:00Z`) : null);

type Adapter = {
  load(db: Executor, tenantId: string, id: string): Promise<Record<string, unknown> | null>;
  settable: Set<string>;
  set(db: Executor, tenantId: string, actor: Principal | null, id: string, patch: Record<string, unknown>, cause: string): Promise<void>;
  actionOwners(db: Executor, tenantId: string, id: string): Promise<string[]>;
  systemOwners?(db: Executor, tenantId: string, id: string): Promise<string[]>;
  label?(subject: Record<string, unknown>): string;
};

/** Impieghi serviti oggi dal fornitore (collegamenti validi). */
export async function servedSystemIds(db: Executor, tenantId: string, vendorId: string): Promise<string[]> {
  const rows = await db
    .select({ systemId: vendorSystemLinks.systemId })
    .from(vendorSystemLinks)
    .where(and(eq(vendorSystemLinks.tenantId, tenantId), eq(vendorSystemLinks.vendorId, vendorId), or(isNull(vendorSystemLinks.validUntil), gte(vendorSystemLinks.validUntil, today()))));
  return [...new Set(rows.map((r) => r.systemId))];
}

async function vendorRow(db: Executor, tenantId: string, id: string) {
  const [v] = await db.select().from(vendors).where(and(eq(vendors.tenantId, tenantId), eq(vendors.id, id)));
  return v ?? null;
}

async function systemRow(db: Executor, tenantId: string, id: string) {
  const [s] = await db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), eq(aiSystems.id, id)));
  return s ?? null;
}

async function originOwners(db: Executor, tenantId: string, originType: string, id: string): Promise<string[]> {
  const rows = await db
    .select({ ownerId: actions.ownerId })
    .from(actions)
    .where(and(eq(actions.tenantId, tenantId), eq(actions.originType, originType), eq(actions.originId, id), notInArray(actions.status, ['withdrawn'])));
  return [...new Set(rows.map((r) => r.ownerId))];
}

/** Azioni del registro unico create dall'oggetto (condizioni della verifica, uscita dal fornitore). */
async function createOriginActions(
  db: Executor,
  tenantId: string,
  actor: Principal | null,
  origin: { type: 'vendor_assessment' | 'vendor_dispute'; id: string; systemId: string | null },
  ownerId: string,
  list: { title: string; closureCriterion: string; expectedEvidence: string; dueDate: string; executorParty: 'internal' | 'vendor' }[],
): Promise<void> {
  if (list.length === 0) return;
  const { createAction } = await import('../actions/service.js');
  // l'azione la crea «il sistema» per conto di chi ha deciso: il responsabile dell'azione è una persona attiva del tenant
  const [owner] = await db.select({ id: users.id, name: users.name, role: users.role }).from(users).where(and(eq(users.tenantId, tenantId), eq(users.id, ownerId)));
  const by: Principal = actor ?? { userId: owner.id, name: owner.name, role: owner.role as Principal['role'], tenantId, tenantName: '', authMethod: 'demo' };
  for (const a of list) {
    await createAction(
      { db: db as never, tenantId, actor: by },
      { originType: origin.type, originId: origin.id, systemId: origin.systemId ?? undefined, kind: 'remediation', title: a.title.slice(0, 200), ownerId, dueDate: a.dueDate, closureCriterion: a.closureCriterion, expectedEvidence: a.expectedEvidence, executorParty: a.executorParty },
      { skipChecks: true },
    );
  }
}

// ---------------------------------------------------------------- chi ha istruito (T-145)

export const INSTRUCTION_ACTIONS = ['vendor.assessment_answers', 'vendor.assessment_instructed', 'vendor.own_test_criteria', 'vendor.own_test_frozen', 'vendor.own_test_results'];
export const DOSSIER_ACTIONS = ['vendor.renewal_proposal_checked'];

async function actorsOf(db: Executor, tenantId: string, entityType: string, entityId: string, actions: string[], since?: Date): Promise<string[]> {
  const rows = await db
    .select({ actorId: auditEvents.actorId, at: auditEvents.occurredAt })
    .from(auditEvents)
    .where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.entityType, entityType), eq(auditEvents.entityId, entityId), inArray(auditEvents.action, actions)));
  return [...new Set(rows.filter((r) => r.actorId && (!since || r.at.getTime() >= since.getTime())).map((r) => r.actorId!))];
}

// ---------------------------------------------------------------- verifica per impiego

export async function loadAssessmentSubject(db: Executor, tenantId: string, id: string): Promise<Record<string, unknown> | null> {
  const [a] = await db.select().from(vendorAssessments).where(and(eq(vendorAssessments.tenantId, tenantId), eq(vendorAssessments.id, id)));
  if (!a) return null;
  const v = await vendorRow(db, tenantId, a.vendorId);
  const s = await systemRow(db, tenantId, a.systemId);
  return {
    ...a,
    vendorName: v?.name ?? '',
    vendorCriticality: v?.criticality ?? null,
    relationshipOwnerId: v?.relationshipOwnerId ?? null,
    systemName: s?.name ?? '',
    affectsPersonsOrHighRisk: a.affectsPersons || a.highRisk,
    // T-145: chi ha davvero istruito la verifica, dal registro append-only (non solo assessorId)
    instructorIds: await actorsOf(db, tenantId, 'vendor_assessment', a.id, INSTRUCTION_ACTIONS),
  };
}

async function setAssessmentFields(db: Executor, tenantId: string, actor: Principal | null, id: string, patch: Record<string, unknown>, cause: string): Promise<void> {
  const [a] = await db.select().from(vendorAssessments).where(and(eq(vendorAssessments.tenantId, tenantId), eq(vendorAssessments.id, id))).for('update');
  if (!a) throw new Error('Verifica assente');
  const upd: Partial<typeof vendorAssessments.$inferInsert> = {};
  if ('outcome' in patch) upd.outcome = patch.outcome as string;
  if ('allowedUses' in patch) upd.allowedUses = (patch.allowedUses as string | null) ?? null;
  if ('status' in patch) upd.status = patch.status as string;
  // T-150: riaperta la raccolta, la prova su nostri casi ammette una nuova versione dei risultati
  if (upd.status === 'draft' && a.status !== 'draft' && a.ownTest) upd.ownTest = { ...a.ownTest, reopenedAt: now().toISOString() };
  let decisionConditions: string[] = [];
  if (upd.status === 'decided' && a.status !== 'decided') {
    upd.decidedAt = now();
    // vale 12 mesi dalla decisione o fino al rinnovo del contratto, se prima (§2.3)
    let valid = addMonths(today(), 12);
    const [c] = await db
      .select({ ref: vendorContracts.renewalReferenceDate })
      .from(vendorContracts)
      .where(and(eq(vendorContracts.tenantId, tenantId), eq(vendorContracts.vendorId, a.vendorId), eq(vendorContracts.status, 'active')))
      .orderBy(vendorContracts.renewalReferenceDate)
      .limit(1);
    if (c && c.ref > today() && c.ref < valid) valid = c.ref;
    upd.validUntil = valid;
    if (a.workflowInstanceId) {
      const [d] = await db
        .select({ id: decisions.id, conditions: decisions.conditions })
        .from(decisions)
        .where(and(eq(decisions.tenantId, tenantId), eq(decisions.workflowInstanceId, a.workflowInstanceId)))
        .orderBy(desc(decisions.decidedAt), desc(decisions.id))
        .limit(1);
      if (d) {
        upd.decisionId = d.id;
        decisionConditions = d.conditions ?? [];
      }
    }
  }
  if (Object.keys(upd).length === 0) return;
  await db.update(vendorAssessments).set({ ...upd, updatedAt: now(), rowVersion: a.rowVersion + 1 }).where(and(eq(vendorAssessments.tenantId, tenantId), eq(vendorAssessments.id, id)));
  const v = await vendorRow(db, tenantId, a.vendorId);
  const s = await systemRow(db, tenantId, a.systemId);
  if (upd.status === 'decided') {
    // la verifica precedente sulla stessa coppia è superata dalla nuova decisione
    await db
      .update(vendorAssessments)
      .set({ status: 'superseded', updatedAt: now() })
      .where(and(eq(vendorAssessments.tenantId, tenantId), eq(vendorAssessments.vendorId, a.vendorId), eq(vendorAssessments.systemId, a.systemId), eq(vendorAssessments.status, 'decided'), notInArray(vendorAssessments.id, [a.id])));
  }
  await recordEvent(db, actor, tenantId, {
    action: upd.status === 'decided' ? 'vendor.assessment_decided' : 'vendor.assessment_updated',
    entityType: 'vendor_assessment',
    entityId: id,
    systemId: a.systemId,
    summary: `Verifica di ${v?.name ?? 'fornitore'} per ${s?.name ?? 'impiego'}: ${Object.keys(upd).join(', ')} (${cause})`,
    before: { status: a.status, outcome: a.outcome },
    after: { ...upd, decidedAt: upd.decidedAt?.toISOString() },
  });
  // «adeguata con condizioni»: le condizioni diventano azioni del registro unico, scadenza ≤ 90 giorni (§3.1)
  if (upd.outcome === 'fit_with_conditions' && v && decisionConditions.length) {
    await createOriginActions(
      db,
      tenantId,
      actor,
      { type: 'vendor_assessment', id: a.id, systemId: a.systemId },
      v.relationshipOwnerId,
      decisionConditions.map((c) => ({
        title: `Condizione della verifica di ${v.name} per ${s?.name ?? 'impiego'}: ${c}`,
        closureCriterion: `Condizione soddisfatta e documentata: ${c}`.slice(0, 2000),
        expectedEvidence: 'Documento o misura che mostra la condizione soddisfatta',
        dueDate: addDays(today(), 90),
        executorParty: 'internal',
      })),
    );
  }
}

// ---------------------------------------------------------------- contestazione

export async function loadDisputeSubject(db: Executor, tenantId: string, id: string): Promise<Record<string, unknown> | null> {
  const [d] = await db.select().from(vendorDisputes).where(and(eq(vendorDisputes.tenantId, tenantId), eq(vendorDisputes.id, id)));
  if (!d) return null;
  const v = await vendorRow(db, tenantId, d.vendorId);
  const [plan] = await db.select().from(vendorRemediationPlans).where(and(eq(vendorRemediationPlans.tenantId, tenantId), eq(vendorRemediationPlans.disputeId, id)));
  let clauseLabel = 'livello di servizio';
  if (d.slaMeasurementId) {
    const [m] = await db.select({ slaId: vendorSlaMeasurements.slaId, period: vendorSlaMeasurements.period }).from(vendorSlaMeasurements).where(and(eq(vendorSlaMeasurements.tenantId, tenantId), eq(vendorSlaMeasurements.id, d.slaMeasurementId)));
    if (m) {
      const [sla] = await db.select({ metric: vendorSlas.metric }).from(vendorSlas).where(and(eq(vendorSlas.tenantId, tenantId), eq(vendorSlas.id, m.slaId)));
      clauseLabel = `${sla?.metric ?? 'livello'} · ${m.period}`;
    }
  } else if (d.vendorEventId) {
    const [e] = await db.select({ family: vendorEvents.clauseFamily }).from(vendorEvents).where(and(eq(vendorEvents.tenantId, tenantId), eq(vendorEvents.id, d.vendorEventId)));
    clauseLabel = e?.family ? CLAUSE_LABELS[e.family] ?? e.family : 'problema segnalato';
  }
  const requests = d.requests ?? [];
  return {
    ...d,
    vendorName: v?.name ?? '',
    relationshipOwnerId: v?.relationshipOwnerId ?? null,
    clauseLabel,
    contestDeadlineAt: endOfDay(d.contestDeadline),
    requestDueDateAt: endOfDay(d.requestDueDate),
    planFinalDueDateAt: plan ? endOfDay(plan.finalDueDate) : null,
    penaltyProvided: requests.includes('penalty') || (d.penaltyAmount !== null && Number(d.penaltyAmount) > 0),
    planRequested: requests.includes('remediation_plan'),
    hasPlan: !!plan,
  };
}

async function exitActions(db: Executor, tenantId: string, actor: Principal | null, originType: 'vendor_dispute', originId: string, vendorId: string): Promise<void> {
  const v = await vendorRow(db, tenantId, vendorId);
  if (!v) return;
  const due = addDays(today(), 60);
  await createOriginActions(db, tenantId, actor, { type: originType, id: originId, systemId: null }, v.relationshipOwnerId, [
    { title: `Uscita da ${v.name}: restituzione o cancellazione dei dati documentata`, closureCriterion: 'Attestazione del fornitore di restituzione o cancellazione dei dati, verificata', expectedEvidence: 'Attestazione firmata e verifica a campione', dueDate: due, executorParty: 'vendor' },
    { title: `Uscita da ${v.name}: revoca degli accessi`, closureCriterion: 'Tutte le utenze, chiavi e integrazioni del fornitore revocate', expectedEvidence: 'Elenco delle utenze e chiavi revocate con data', dueDate: due, executorParty: 'internal' },
    { title: `Uscita da ${v.name}: migrazione o dismissione degli impieghi serviti`, closureCriterion: 'Ogni impiego servito migrato su un’alternativa o dismesso con decisione', expectedEvidence: 'Piano di migrazione eseguito o decisione di dismissione', dueDate: due, executorParty: 'internal' },
  ]);
}

export async function setVendorStatus(db: Executor, tenantId: string, actor: Principal | null, vendorId: string, status: string, cause: string): Promise<void> {
  const [v] = await db.select().from(vendors).where(and(eq(vendors.tenantId, tenantId), eq(vendors.id, vendorId))).for('update');
  if (!v || v.status === status) return;
  await db.update(vendors).set({ status, updatedAt: now(), rowVersion: v.rowVersion + 1 }).where(and(eq(vendors.tenantId, tenantId), eq(vendors.id, vendorId)));
  await recordEvent(db, actor, tenantId, { action: 'vendor.status_changed', entityType: 'vendor', entityId: vendorId, summary: `${v.name}: stato «${status}» (${cause})`, before: { status: v.status }, after: { status } });
}

async function setDisputeFields(db: Executor, tenantId: string, actor: Principal | null, id: string, patch: Record<string, unknown>, cause: string): Promise<void> {
  const [d] = await db.select().from(vendorDisputes).where(and(eq(vendorDisputes.tenantId, tenantId), eq(vendorDisputes.id, id))).for('update');
  if (!d) throw new Error('Contestazione assente');
  const upd: Partial<typeof vendorDisputes.$inferInsert> = {};
  if ('status' in patch) upd.status = patch.status as string;
  if ('outcomeNote' in patch) upd.outcomeNote = (patch.outcomeNote as string | null) ?? null;
  if (Object.keys(upd).length) {
    await db.update(vendorDisputes).set({ ...upd, updatedAt: now(), rowVersion: d.rowVersion + 1 }).where(and(eq(vendorDisputes.tenantId, tenantId), eq(vendorDisputes.id, id)));
    if (upd.status === 'closed') {
      await db.update(vendorRemediationPlans).set({ closedAt: now(), updatedAt: now() }).where(and(eq(vendorRemediationPlans.tenantId, tenantId), eq(vendorRemediationPlans.disputeId, id), isNull(vendorRemediationPlans.closedAt)));
    }
    await recordEvent(db, actor, tenantId, {
      action: upd.status === 'closed' ? 'vendor.dispute_closed' : upd.status === 'escalated' ? 'vendor.dispute_escalated' : 'vendor.dispute_updated',
      entityType: 'vendor_dispute',
      entityId: id,
      summary: `${d.code}: ${Object.keys(upd).join(', ')} (${cause})`,
      before: { status: d.status },
      after: upd,
    });
  }
  if (patch.vendorStatus === 'exiting') {
    await setVendorStatus(db, tenantId, actor, d.vendorId, 'exiting', `decisione sulla contestazione ${d.code}`);
    // MVP 2: «Avvia l'uscita» crea tre azioni con origine la contestazione (il percorso d'uscita completo è di MVP 3)
    await exitActions(db, tenantId, actor, 'vendor_dispute', d.id, d.vendorId);
  }
}

// ---------------------------------------------------------------- contratto (rinnovo)

export async function loadContractSubject(db: Executor, tenantId: string, id: string): Promise<Record<string, unknown> | null> {
  const [c] = await db.select().from(vendorContracts).where(and(eq(vendorContracts.tenantId, tenantId), eq(vendorContracts.id, id)));
  if (!c) return null;
  const v = await vendorRow(db, tenantId, c.vendorId);
  const sys = await servedSystemIds(db, tenantId, c.vendorId);
  const rows = sys.length ? await db.select({ personalData: aiSystems.personalData }).from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), inArray(aiSystems.id, sys))) : [];
  return {
    ...c,
    vendorName: v?.name ?? '',
    vendorCriticality: v?.criticality ?? null,
    relationshipOwnerId: v?.relationshipOwnerId ?? null,
    renewalPrepDueAt: endOfDay(c.renewalPrepDue),
    renewalReferenceDateAt: endOfDay(c.renewalReferenceDate),
    personalData: rows.some((r) => r.personalData !== false),
    servedSystemIds: sys,
    // T-145: chi ha scritto il fascicolo (esito della proposta) o riesaminato il piano d'uscita durante il percorso
    instructorIds: await (async () => {
      const [w] = c.renewalWorkflowId ? await db.select({ startedAt: workflowInstances.startedAt }).from(workflowInstances).where(and(eq(workflowInstances.tenantId, tenantId), eq(workflowInstances.id, c.renewalWorkflowId))) : [];
      const since = w?.startedAt;
      return [...new Set([...(await actorsOf(db, tenantId, 'contract', c.id, DOSSIER_ACTIONS, since)), ...(await actorsOf(db, tenantId, 'vendor', c.vendorId, ['vendor.exit_plan_reviewed'], since))])];
    })(),
  };
}

async function setContractFields(db: Executor, tenantId: string, actor: Principal | null, id: string, patch: Record<string, unknown>, cause: string): Promise<void> {
  const [c] = await db.select().from(vendorContracts).where(and(eq(vendorContracts.tenantId, tenantId), eq(vendorContracts.id, id))).for('update');
  if (!c) throw new Error('Contratto assente');
  if ('status' in patch && patch.status !== c.status) {
    await db.update(vendorContracts).set({ status: patch.status as string, updatedAt: now(), rowVersion: c.rowVersion + 1 }).where(and(eq(vendorContracts.tenantId, tenantId), eq(vendorContracts.id, id)));
    await recordEvent(db, actor, tenantId, {
      action: patch.status === 'renewed' ? 'vendor.contract_renewed' : patch.status === 'terminated' ? 'vendor.contract_not_renewed' : 'vendor.contract_updated',
      entityType: 'contract',
      entityId: id,
      summary: `${c.title}: stato «${patch.status}» (${cause})`,
      before: { status: c.status },
      after: { status: patch.status },
    });
  }
  if (patch.vendorStatus === 'exiting') await setVendorStatus(db, tenantId, actor, c.vendorId, 'exiting', `rinnovo non deciso: ${c.title}`);
}

async function contractSystemOwners(db: Executor, tenantId: string, id: string): Promise<string[]> {
  const [c] = await db.select({ vendorId: vendorContracts.vendorId }).from(vendorContracts).where(and(eq(vendorContracts.tenantId, tenantId), eq(vendorContracts.id, id)));
  if (!c) return [];
  const sys = await servedSystemIds(db, tenantId, c.vendorId);
  if (!sys.length) return [];
  const rows = await db.select({ ownerId: aiSystems.ownerId }).from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), inArray(aiSystems.id, sys)));
  return [...new Set(rows.map((r) => r.ownerId).filter((x): x is string => !!x))];
}

export const VENDOR_SUBJECT_ADAPTERS: Record<string, Adapter> = {
  vendor_assessment: {
    load: loadAssessmentSubject,
    settable: new Set(['outcome', 'status', 'allowedUses']),
    set: setAssessmentFields,
    actionOwners: (db, t, id) => originOwners(db, t, 'vendor_assessment', id),
    label: (s) => `${s.vendorName} × ${s.systemName}`,
  },
  vendor_dispute: {
    load: loadDisputeSubject,
    settable: new Set(['status', 'outcomeNote', 'vendorStatus']),
    set: setDisputeFields,
    actionOwners: (db, t, id) => originOwners(db, t, 'vendor_dispute', id),
    label: (s) => `Contestazione · ${s.vendorName}`,
  },
  contract: {
    load: loadContractSubject,
    settable: new Set(['status', 'vendorStatus']),
    set: setContractFields,
    actionOwners: async () => [],
    systemOwners: contractSystemOwners,
    label: (s) => `${s.vendorName} · ${s.title}`,
  },
};

/**
 * 0.9.2: fornitore e contesto leggibile delle attività del presidio (contestazione, verifica, contratto, fornitore),
 * per l'elenco delle attività: niente più «Contestazione ·» vuoto né `vendorId` nullo.
 */
export async function vendorTaskRefs(
  db: Executor,
  tenantId: string,
  list: { id: string; subjectType: string | null; subjectId: string | null; category: string; systemId: string | null }[],
): Promise<Map<string, { vendorId: string; context: string }>> {
  const out = new Map<string, { vendorId: string; context: string }>();
  const ids = (type: string) => [...new Set(list.filter((t) => t.subjectType === type && t.subjectId).map((t) => t.subjectId!))];
  const aIds = ids('vendor_assessment');
  const dIds = ids('vendor_dispute');
  const cIds = ids('contract');
  const vIdsDirect = ids('vendor');
  const as = aIds.length ? await db.select({ id: vendorAssessments.id, vendorId: vendorAssessments.vendorId, systemId: vendorAssessments.systemId }).from(vendorAssessments).where(and(eq(vendorAssessments.tenantId, tenantId), inArray(vendorAssessments.id, aIds))) : [];
  const ds = dIds.length ? await db.select({ id: vendorDisputes.id, vendorId: vendorDisputes.vendorId, code: vendorDisputes.code }).from(vendorDisputes).where(and(eq(vendorDisputes.tenantId, tenantId), inArray(vendorDisputes.id, dIds))) : [];
  const cs = cIds.length ? await db.select({ id: vendorContracts.id, vendorId: vendorContracts.vendorId, title: vendorContracts.title }).from(vendorContracts).where(and(eq(vendorContracts.tenantId, tenantId), inArray(vendorContracts.id, cIds))) : [];
  const vIds = [...new Set([...vIdsDirect, ...as.map((a) => a.vendorId), ...ds.map((d) => d.vendorId), ...cs.map((c) => c.vendorId)])];
  if (!vIds.length) return out;
  const vNames = new Map((await db.select({ id: vendors.id, name: vendors.name }).from(vendors).where(and(eq(vendors.tenantId, tenantId), inArray(vendors.id, vIds)))).map((v) => [v.id, v.name]));
  const sIds = [...new Set(as.map((a) => a.systemId))];
  const sNames = new Map((sIds.length ? await db.select({ id: aiSystems.id, name: aiSystems.name }).from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), inArray(aiSystems.id, sIds))) : []).map((s) => [s.id, s.name]));
  for (const t of list) {
    if (!t.subjectId) continue;
    if (t.subjectType === 'vendor' && vNames.has(t.subjectId)) out.set(t.id, { vendorId: t.subjectId, context: `Fornitore · ${vNames.get(t.subjectId)}` });
    else if (t.subjectType === 'vendor_assessment') {
      const a = as.find((x) => x.id === t.subjectId);
      if (a) out.set(t.id, { vendorId: a.vendorId, context: `Verifica del fornitore · ${vNames.get(a.vendorId) ?? 'un fornitore'} per ${sNames.get(a.systemId) ?? 'un impiego'}` });
    } else if (t.subjectType === 'vendor_dispute') {
      const d = ds.find((x) => x.id === t.subjectId);
      if (d) out.set(t.id, { vendorId: d.vendorId, context: `Contestazione · ${vNames.get(d.vendorId) ?? 'un fornitore'}` });
    } else if (t.subjectType === 'contract') {
      const c = cs.find((x) => x.id === t.subjectId);
      if (c) out.set(t.id, { vendorId: c.vendorId, context: `${t.category === 'vendor_renewal' || t.category === 'opinion' ? 'Rinnovo' : 'Contratto'} · ${vNames.get(c.vendorId) ?? 'un fornitore'} · ${c.title}` });
    }
  }
  return out;
}
