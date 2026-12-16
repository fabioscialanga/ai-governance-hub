/**
 * Presidio Fornitori — problemi segnalati, contestazioni, penale, piano di rientro con proroghe limitate
 * (`03-fornitori.md` §2.8–2.10, §3.2, §4.5). Il termine di contestazione, il ritardo dell'invio e lo stato del piano li
 * calcola il server; i termini del piano sono bloccati all'apertura (anche dal database).
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { tasks, users, workflowInstances } from '../db/schema.js';
import { actions, notificationObligations } from '../db/schema-mvp2.js';
import {
  vendorContractClauses,
  vendorContracts,
  vendorDocuments,
  vendorDisputes,
  vendorEvents,
  vendorPlanExtensions,
  vendorRemediationPlans,
  vendorSlaMeasurements,
  vendorSlas,
  vendors,
} from '../db/schema-vendors.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, forbidden, notFound, validationError } from '../errors.js';
import { enqueueNotification } from '../notifications/index.js';
import { activeModules } from '../domain/modules.js';
import { nextCounter } from '../domain/counters.js';
import { cancelWorkflow, completeStepFor, evaluateStep, getInstance, loadDefinitionById, registerDecisionValidator, registerStandaloneHandler, startWorkflow, unmetError, type DecisionInput, type EngineCtx, type TaskRow } from '../workflow/engine.js';
import { HOUR, itDayLong, now, romeDay } from '../util/clock.js';
import { addDays } from '../util/dates.js';
import { createAction, syncActionTasks } from '../actions/service.js';
import { reportIncident } from '../incidents/service.js';
import { assertCanMeasure, canViewVendor, requireRole, systemFromBody, VENDOR_PERMS, activeUserFromBody, type VendorRow } from './access.js';
import { servedSystemIds, endOfDay } from './subject.js';
import { documentFromBody, vToday, type Ctx } from './core.js';
import { assertAllowed, assignField, decideVendorAct, pickTaskDecider, type DeciderPick } from '../domain/policy.js';
import { assertCanPropose, registerLapse } from '../domain/lapse.js';
import { markAssigneeMissing } from '../domain/assignments.js';
import { contractFromBody } from './contracts.js';
import { CLAUSE_LABELS, REQUEST_LABELS } from './rules.js';

export type DisputeRow = typeof vendorDisputes.$inferSelect;
export type PlanRow = typeof vendorRemediationPlans.$inferSelect;

const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
export const monthName = (period: string) => `${MONTHS[Number(period.slice(5, 7)) - 1] ?? period} ${period.slice(0, 4)}`;
const pct = (n: number | null, unit = '%') => (n === null ? 'n.d.' : `${String(n).replace('.', ',')}${unit === '%' ? '%' : ` ${unit}`}`);

// ---------------------------------------------------------------- problemi segnalati

export type EventInput = {
  vendorId: string;
  systemId?: string | null;
  occurredAt: string;
  durationMinutes?: number | null;
  what: string;
  affected?: string | null;
  becameAwareAt?: string | null;
  personalDataInvolved?: 'yes' | 'no' | 'unknown' | null;
  changeWithoutNotice: boolean;
  slaId?: string | null;
  /** 0.9.2: documenti del fornitore già caricati (POST /vendors/:id/documents) da allegare alla segnalazione */
  documentIds?: string[];
};

export async function reportVendorEvent(ctx: Ctx, v: VendorRow, input: EventInput) {
  await assertCanMeasure(ctx.db, ctx.actor, v.id, input.systemId ?? null);
  const occurredAt = new Date(input.occurredAt);
  const aware = input.becameAwareAt ? new Date(input.becameAwareAt) : now();
  if (Number.isNaN(occurredAt.getTime()) || Number.isNaN(aware.getTime())) throw validationError('Data e ora non valide', { field: 'occurredAt' });
  if (occurredAt.getTime() > now().getTime() + 60_000) throw validationError('Il problema non può essere nel futuro', { field: 'occurredAt' });
  if (aware.getTime() < occurredAt.getTime()) throw validationError('La conoscenza non può precedere il problema', { field: 'becameAwareAt' });
  let system = null;
  if (input.systemId) {
    system = await systemFromBody(ctx.db, ctx.tenantId, input.systemId);
    if (!(await servedSystemIds(ctx.db, ctx.tenantId, v.id)).includes(system.id)) throw validationError('L’impiego indicato non è servito da questo fornitore', { field: 'systemId' });
  }
  // la domanda sui dati personali si pone solo se l'impiego li tratta (§2.8)
  const asksPersonal = !!system && system.personalData !== false;
  if (input.personalDataInvolved && !asksPersonal) throw validationError('La domanda sui dati personali vale solo per un impiego che li tratta', { field: 'personalDataInvolved' });
  if (asksPersonal && !input.personalDataInvolved) throw validationError('Indica se il problema ha toccato dati personali (anche «non so»)', { field: 'personalDataInvolved' });
  let sla = null;
  if (input.slaId) {
    [sla] = await ctx.db.select().from(vendorSlas).where(and(eq(vendorSlas.tenantId, ctx.tenantId), eq(vendorSlas.id, input.slaId.toLowerCase())));
    const [c] = sla ? await ctx.db.select({ vendorId: vendorContracts.vendorId }).from(vendorContracts).where(and(eq(vendorContracts.tenantId, ctx.tenantId), eq(vendorContracts.id, sla.contractId))) : [];
    if (!sla || c?.vendorId !== v.id) throw validationError('Il livello di servizio indicato non è di questo fornitore', { field: 'slaId' });
  }
  // 0.9.2: allegati = documenti dello stesso fornitore e dello stesso tenant (altrimenti 400, SEC-05)
  const docIds: string[] = [];
  for (const id of input.documentIds ?? []) docIds.push((await documentFromBody(ctx.db, ctx.tenantId, v.id, id, 'documentIds'))!.id);
  // termine di contestazione: dal livello indicato; altrimenti 15 giorni (scelta prudente, annotata nel contratto API)
  const contestDue = addDays(romeDay(aware), sla?.contestDeadlineDays ?? 15);
  const clauseFamily = input.changeWithoutNotice ? 'change_notice' : sla ? 'service_levels' : null;
  // collegamento alla «Modifica rilevante» già aperta sull'impiego, se c'è
  let relevantChange: string | null = null;
  if (input.changeWithoutNotice && system) {
    const [w] = await ctx.db
      .select({ id: workflowInstances.id })
      .from(workflowInstances)
      .where(and(eq(workflowInstances.tenantId, ctx.tenantId), eq(workflowInstances.systemId, system.id), eq(workflowInstances.definitionKey, 'relevant_change'), eq(workflowInstances.status, 'active')));
    relevantChange = w?.id ?? null;
  }
  const [e] = await ctx.db
    .insert(vendorEvents)
    .values({
      tenantId: ctx.tenantId,
      vendorId: v.id,
      systemId: system?.id ?? null,
      occurredAt,
      durationMinutes: input.durationMinutes ?? null,
      what: input.what,
      affected: input.affected ?? null,
      becameAwareAt: aware,
      slaId: sla?.id ?? null,
      clauseFamily,
      personalDataInvolved: input.personalDataInvolved ?? null,
      changeWithoutNotice: input.changeWithoutNotice,
      relevantChangeWorkflowId: relevantChange,
      contestDueDate: contestDue,
      reportedBy: ctx.actor.userId,
      documentIds: [...new Set(docIds)],
      createdAt: now(),
    })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.event_reported',
    entityType: 'vendor',
    entityId: v.id,
    systemId: system?.id ?? null,
    // niente testo del racconto nel riepilogo (può contenere dati personali)
    summary: `${v.name}: segnalato un problema${system ? ` su ${system.name}` : ''}`,
    after: { eventId: e.id, changeWithoutNotice: e.changeWithoutNotice, personalDataInvolved: e.personalDataInvolved, contestDueDate: contestDue, relevantChangeWorkflowId: relevantChange, documentIds: e.documentIds },
  });
  const obligations: { id: string; regime: string; status: string; deadlineAt: string | null }[] = [];
  if (system && (input.personalDataInvolved === 'yes' || input.personalDataInvolved === 'unknown')) {
    const deadlineAt = new Date(aware.getTime() + 72 * HOUR);
    const [o] = await ctx.db
      .insert(notificationObligations)
      .values({
        tenantId: ctx.tenantId,
        subjectType: 'vendor_event',
        subjectId: e.id,
        systemId: system.id,
        regime: 'gdpr_art33',
        requirementCode: 'GDPR-33-34',
        applicability: 'applies',
        assessment: 'to_assess',
        clockStartAt: aware,
        deadlineAt,
        deadlineKind: 'legal',
        recipientSuggestion: 'Garante per la protezione dei dati personali',
        explanation: `GDPR art. 33: un problema del fornitore ${v.name} ${input.personalDataInvolved === 'yes' ? 'ha toccato' : 'potrebbe aver toccato'} dati personali di ${system.name}; da valutare entro 72 ore dalla conoscenza.`,
        status: 'to_assess',
        createdAt: now(),
        updatedAt: now(),
      })
      .returning();
    obligations.push({ id: o.id, regime: o.regime, status: o.status, deadlineAt: o.deadlineAt?.toISOString() ?? null });
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'obligation.created', entityType: 'vendor_event', entityId: e.id, systemId: system.id, summary: `${v.name}: comunicazione al Garante da valutare entro 72 ore (GDPR art. 33)`, after: { obligationId: o.id, deadlineAt: deadlineAt.toISOString() } });
    const to = (await ctx.db.select({ id: users.id }).from(users).where(and(eq(users.tenantId, ctx.tenantId), eq(users.active, true), inArray(users.role, ['compliance', 'caio'])))).map((r) => r.id);
    await enqueueNotification(ctx.db, ctx.tenantId, { userIds: to, event: 'obligation.created', title: `Problema di un fornitore con possibili dati personali: valutare la notifica entro 72 ore`, urgent: true, link: { kind: 'vendor', id: v.id } });
  }
  if (input.changeWithoutNotice) {
    // insieme violazione della clausola sul preavviso e motivo per riaprire l'impiego (§2.8)
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'vendor.clause_breach',
      entityType: 'vendor',
      entityId: v.id,
      systemId: system?.id ?? null,
      summary: `${v.name}: modifica senza preavviso, violazione della clausola «${CLAUSE_LABELS.change_notice}»`,
      after: { eventId: e.id, clauseFamily: 'change_notice' },
    });
  }
  const modules = await activeModules(ctx.db, ctx.tenantId);
  const proposals: string[] = [];
  if (system && modules.has('incidents')) proposals.push('promote_to_incident');
  if (input.changeWithoutNotice && system && system.lifecycleStatus !== 'retired' && !relevantChange) proposals.push('open_relevant_change');
  const [contract] = await ctx.db.select({ id: vendorContracts.id }).from(vendorContracts).where(and(eq(vendorContracts.tenantId, ctx.tenantId), eq(vendorContracts.vendorId, v.id), eq(vendorContracts.status, 'active'))).limit(1);
  if (contract && (sla || input.changeWithoutNotice)) proposals.push('open_dispute');
  return { event: e, obligations, proposals };
}

export async function loadEvent(db: Executor, p: Principal, id: string) {
  const [e] = await db.select().from(vendorEvents).where(and(eq(vendorEvents.tenantId, p.tenantId), eq(vendorEvents.id, id)));
  if (!e) throw notFound('Problema segnalato');
  const [v] = await db.select().from(vendors).where(and(eq(vendors.tenantId, p.tenantId), eq(vendors.id, e.vendorId)));
  if (!v || !(await canViewVendor(db, p, v))) throw notFound('Problema segnalato');
  return { e, v };
}

export async function promoteEvent(ctx: Ctx, e: typeof vendorEvents.$inferSelect, v: VendorRow) {
  if (!(await activeModules(ctx.db, ctx.tenantId)).has('incidents')) throw conflict('MODULE_INACTIVE', 'Il presidio «Incidenti» non è attivo: il problema non può diventare un incidente', { module: 'incidents' });
  // promuovere a incidente aumenta la tutela: chi può registrare misure per il fornitore (punto unico, T-202)
  const measure = await assertCanMeasure(ctx.db, ctx.actor, v.id, e.systemId).then(
    () => null,
    (err: unknown) => {
      if (err instanceof AppError && err.status === 403) return err.message;
      throw err;
    },
  );
  assertAllowed(await decideVendorAct(ctx.db, ctx.tenantId, ctx.actor, { act: 'event.promote', canMeasure: measure === null, reason: measure ?? undefined }));
  if (!e.systemId) throw validationError('Per diventare un incidente il problema deve riguardare un impiego', { field: 'systemId' });
  if (e.promotedIncidentId) throw conflict('ALREADY_PROMOTED', 'Questo problema è già diventato un incidente', { incidentId: e.promotedIncidentId });
  const what = e.what.length >= 10 ? e.what : `${e.what} (problema del fornitore ${v.name})`;
  const r = await reportIncident(ctx, {
    systemId: e.systemId,
    title: `Problema del fornitore ${v.name}`.slice(0, 200),
    whatHappened: what.slice(0, 5000),
    detectedAt: e.becameAwareAt.toISOString(),
    becameAwareAt: e.becameAwareAt.toISOString(),
    firstEffectAt: e.occurredAt.toISOString(),
    detectedBy: 'vendor',
    urgencyHint: e.personalDataInvolved === 'yes' || e.personalDataInvolved === 'unknown' ? 'yes' : 'unknown',
  });
  await ctx.db.update(vendorEvents).set({ promotedIncidentId: r.incident.id }).where(and(eq(vendorEvents.tenantId, ctx.tenantId), eq(vendorEvents.id, e.id)));
  // la comunicazione al Garante prosegue nell'incidente (stesso istante di conoscenza): quella del problema è superata
  const obls = await ctx.db.select().from(notificationObligations).where(and(eq(notificationObligations.tenantId, ctx.tenantId), eq(notificationObligations.subjectType, 'vendor_event'), eq(notificationObligations.subjectId, e.id), inArray(notificationObligations.status, ['to_assess', 'due'])));
  for (const o of obls) {
    await ctx.db
      .update(notificationObligations)
      .set({ status: 'superseded', explanation: `${o.explanation} Prosegue nell’incidente ${r.incident.code}: le comunicazioni si valutano lì.`, updatedAt: now() })
      .where(and(eq(notificationObligations.tenantId, ctx.tenantId), eq(notificationObligations.id, o.id)));
  }
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.event_promoted',
    entityType: 'vendor',
    entityId: v.id,
    systemId: e.systemId,
    summary: `${v.name}: il problema segnalato è diventato l’incidente ${r.incident.code}`,
    after: { eventId: e.id, incidentId: r.incident.id, supersededObligations: obls.map((o) => o.id) },
  });
  return { incidentId: r.incident.id };
}

// ---------------------------------------------------------------- contestazioni

export async function loadDispute(db: Executor, p: Principal, id: string, lock = false) {
  const q = db.select().from(vendorDisputes).where(and(eq(vendorDisputes.tenantId, p.tenantId), eq(vendorDisputes.id, id)));
  const [d] = lock ? await q.for('update') : await q;
  if (!d) throw notFound('Contestazione');
  const [v] = await db.select().from(vendors).where(and(eq(vendors.tenantId, p.tenantId), eq(vendors.id, d.vendorId)));
  if (!v || !(await canViewVendor(db, p, v))) throw notFound('Contestazione');
  return { d, v };
}

/** Fatto e clausola precompilati dalla misura o dal problema (§7.5): l'utente scrive l'effetto e sceglie le richieste. */
async function prefill(db: Executor, tenantId: string, contractId: string, m: typeof vendorSlaMeasurements.$inferSelect | null, e: typeof vendorEvents.$inferSelect | null) {
  if (m) {
    const [s] = await db.select().from(vendorSlas).where(and(eq(vendorSlas.tenantId, tenantId), eq(vendorSlas.id, m.slaId)));
    const [cl] = await db.select().from(vendorContractClauses).where(and(eq(vendorContractClauses.tenantId, tenantId), eq(vendorContractClauses.contractId, contractId), eq(vendorContractClauses.family, 'service_levels')));
    const thr = s?.threshold ? `${s.threshold.direction === 'min' ? '≥' : '≤'} ${pct(s.threshold.value, s.threshold.unit)}` : 'soglia contrattuale';
    const own = m.ownValue === null ? null : Number(m.ownValue);
    const ven = m.vendorValue === null ? null : Number(m.vendorValue);
    return {
      fact: `${s?.metric ?? 'Livello di servizio'} di ${monthName(m.period)}: ${own !== null ? `nostra misura ${pct(own, s?.threshold?.unit)}` : `valore dichiarato dal fornitore ${pct(ven, s?.threshold?.unit)}`} contro la soglia contrattuale ${thr}${own !== null && ven !== null ? `; il rendiconto del fornitore dichiara ${pct(ven, s?.threshold?.unit)}` : ''}. Misura del ${romeDay(m.measuredAt)} (${m.sourceNote}).`,
      clauseRef: `${CLAUSE_LABELS.service_levels}${cl?.articleRef ? ` · ${cl.articleRef}` : ''} · livello «${s?.metric ?? ''}» ${thr}`,
    };
  }
  if (e) {
    return {
      fact: `Il ${romeDay(e.occurredAt)}${e.durationMinutes ? ` per ${e.durationMinutes} minuti` : ''}: problema segnalato al fornitore${e.changeWithoutNotice ? ' (modifica senza il preavviso previsto)' : ''}.`,
      clauseRef: e.clauseFamily ? CLAUSE_LABELS[e.clauseFamily] ?? e.clauseFamily : 'clausola da indicare',
    };
  }
  return { fact: null, clauseRef: null };
}

export async function createDispute(ctx: Ctx, v: VendorRow, input: { contractId: string; slaMeasurementId?: string | null; vendorEventId?: string | null }, opts: { system?: boolean } = {}) {
  if (!opts.system) requireRole(ctx.actor, VENDOR_PERMS.dispute, 'Le contestazioni le prepara Procurement');
  const c = await contractFromBody(ctx.db, ctx.tenantId, v.id, input.contractId);
  if (!input.slaMeasurementId && !input.vendorEventId) throw validationError('Indica la misura o il problema da contestare', { field: 'slaMeasurementId' });
  let m: typeof vendorSlaMeasurements.$inferSelect | null = null;
  let e: typeof vendorEvents.$inferSelect | null = null;
  if (input.slaMeasurementId) {
    [m] = await ctx.db.select().from(vendorSlaMeasurements).where(and(eq(vendorSlaMeasurements.tenantId, ctx.tenantId), eq(vendorSlaMeasurements.id, input.slaMeasurementId.toLowerCase())));
    const [s] = m ? await ctx.db.select({ contractId: vendorSlas.contractId }).from(vendorSlas).where(and(eq(vendorSlas.tenantId, ctx.tenantId), eq(vendorSlas.id, m.slaId))) : [];
    if (!m || s?.contractId !== c.id) throw validationError('La misura indicata non è di questo contratto', { field: 'slaMeasurementId' });
    if (!m.breach) throw conflict('NOT_A_BREACH', 'La misura non è sotto soglia: non c’è nulla da contestare');
    const open = await ctx.db.select({ id: vendorDisputes.id }).from(vendorDisputes).where(and(eq(vendorDisputes.tenantId, ctx.tenantId), eq(vendorDisputes.slaMeasurementId, m.id)));
    if (open.length) throw conflict('DISPUTE_EXISTS', 'Per questa misura c’è già una contestazione', { disputeId: open[0].id });
  }
  if (input.vendorEventId) {
    [e] = await ctx.db.select().from(vendorEvents).where(and(eq(vendorEvents.tenantId, ctx.tenantId), eq(vendorEvents.id, input.vendorEventId.toLowerCase())));
    if (!e || e.vendorId !== v.id) throw validationError('Il problema indicato non è di questo fornitore', { field: 'vendorEventId' });
  }
  const deadline = m?.contestDueDate ?? e?.contestDueDate;
  if (!deadline) throw conflict('NO_CONTEST_DEADLINE', 'Il livello non ha un termine di contestazione: completalo prima di contestare');
  const pre = await prefill(ctx.db, ctx.tenantId, c.id, m, e);
  const year = Number(romeDay(now()).slice(0, 4));
  const code = `CONT-${year}-${String(await nextCounter(ctx.db, ctx.tenantId, 'vendor_dispute', year)).padStart(3, '0')}`;
  const [d] = await ctx.db
    .insert(vendorDisputes)
    .values({
      tenantId: ctx.tenantId,
      code,
      vendorId: v.id,
      contractId: c.id,
      slaMeasurementId: m?.id ?? null,
      vendorEventId: e?.id ?? null,
      fact: pre.fact,
      clauseRef: pre.clauseRef,
      contestDeadline: deadline,
      status: 'draft',
      createdBy: ctx.actor.userId,
      createdAt: now(),
      updatedAt: now(),
    })
    .returning();
  if (m) await ctx.db.update(vendorSlaMeasurements).set({ disputeId: d.id }).where(and(eq(vendorSlaMeasurements.tenantId, ctx.tenantId), eq(vendorSlaMeasurements.id, m.id)));
  if (e) await ctx.db.update(vendorEvents).set({ followUp: 'dispute' }).where(and(eq(vendorEvents.tenantId, ctx.tenantId), eq(vendorEvents.id, e.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.dispute_draft',
    entityType: 'vendor_dispute',
    entityId: d.id,
    summary: `${v.name}: bozza di contestazione ${code}, da inviare entro il ${deadline}`,
    after: { code, contractId: c.id, slaMeasurementId: m?.id ?? null, vendorEventId: e?.id ?? null, contestDeadline: deadline },
  });
  const inst = await startWorkflow(ctx, { key: 'vendor_dispute', systemId: null, subjectType: 'vendor_dispute', subjectId: d.id, rationale: `Contestazione ${code}` });
  await ctx.db.update(vendorDisputes).set({ workflowInstanceId: inst.id }).where(and(eq(vendorDisputes.tenantId, ctx.tenantId), eq(vendorDisputes.id, d.id)));
  return { dispute: { ...d, workflowInstanceId: inst.id }, workflowId: inst.id };
}

function assertDisputer(ctx: Ctx) {
  requireRole(ctx.actor, VENDOR_PERMS.dispute, 'Contestano, registrano le risposte e aprono i piani di rientro Procurement');
}

export type DisputeInput = { fact: string; evidenceDocumentIds: string[]; clauseRef: string; effect: string; requests: string[]; requestDueDate: string; penaltyAmount?: number | null };

export async function putDispute(ctx: Ctx, d: DisputeRow, input: DisputeInput) {
  assertDisputer(ctx);
  if (d.sentAt) throw conflict('DISPUTE_ALREADY_SENT', 'La contestazione è già stata inviata: il testo inviato non si modifica');
  const docs: string[] = [];
  for (const id of input.evidenceDocumentIds) docs.push((await documentFromBody(ctx.db, ctx.tenantId, d.vendorId, id, 'evidenceDocumentIds'))!.id);
  if (input.requestDueDate < vToday()) throw validationError('Il termine della richiesta non può essere nel passato', { field: 'requestDueDate' });
  const [u] = await ctx.db
    .update(vendorDisputes)
    .set({
      fact: input.fact,
      evidenceDocumentIds: [...new Set(docs)],
      clauseRef: input.clauseRef,
      effect: input.effect,
      requests: [...new Set(input.requests)],
      requestDueDate: input.requestDueDate,
      penaltyAmount: input.penaltyAmount === undefined || input.penaltyAmount === null ? null : String(input.penaltyAmount),
      updatedAt: now(),
      rowVersion: d.rowVersion + 1,
    })
    .where(and(eq(vendorDisputes.tenantId, ctx.tenantId), eq(vendorDisputes.id, d.id)))
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.dispute_updated',
    entityType: 'vendor_dispute',
    entityId: d.id,
    summary: `${d.code}: compilati i cinque elementi`,
    after: { evidenceDocumentIds: u.evidenceDocumentIds, requests: u.requests, requestDueDate: u.requestDueDate, penaltyAmount: u.penaltyAmount },
  });
  return u;
}

/** Testo neutro della contestazione dai cinque elementi. È un modello della piattaforma, non un testo legale. */
export async function disputeLetter(db: Executor, d: DisputeRow, v: VendorRow): Promise<string> {
  const docs = d.evidenceDocumentIds.length ? await db.select({ title: vendorDocuments.title, provenance: vendorDocuments.provenance }).from(vendorDocuments).where(and(eq(vendorDocuments.tenantId, d.tenantId), inArray(vendorDocuments.id, d.evidenceDocumentIds))) : [];
  const [c] = await db.select().from(vendorContracts).where(and(eq(vendorContracts.tenantId, d.tenantId), eq(vendorContracts.id, d.contractId)));
  const lines = [
    `Oggetto: contestazione ${d.code} relativa al contratto «${c?.title ?? ''}»${c?.reference ? ` (rif. ${c.reference})` : ''}`,
    '',
    `Spettabile ${v.legalName ?? v.name},`,
    '',
    `1. Fatto. ${d.fact ?? '[da compilare]'}`,
    `2. Prove. ${docs.length ? docs.map((x) => `${x.title} (${x.provenance === 'own' ? 'nostra misura' : x.provenance === 'mixed' ? 'fonte mista' : x.provenance === 'vendor' ? 'vostro rendiconto' : 'terza parte'})`).join('; ') : '[da allegare]'}.`,
    `3. Clausola. ${d.clauseRef ?? '[da indicare]'}.`,
    `4. Effetto. ${d.effect ?? '[da compilare]'}`,
    `5. Richiesta. Chiediamo: ${d.requests.length ? d.requests.map((r) => REQUEST_LABELS[r] ?? r).join(', ') : '[da scegliere]'}${d.penaltyAmount ? ` (penale prevista: ${d.penaltyAmount} euro)` : ''}, entro il ${d.requestDueDate ? itDayLong(d.requestDueDate) + ' ' + d.requestDueDate.slice(0, 4) : '[termine]'}.`,
    '',
    'Distinti saluti.',
    '',
    '— Testo generato dalla piattaforma come modello neutro: non è un testo legale. Verificarlo prima dell’invio.',
  ];
  return lines.join('\n');
}

async function currentStepKey(db: Executor, tenantId: string, d: DisputeRow): Promise<string | null> {
  if (!d.workflowInstanceId) return null;
  const inst = await getInstance(db, tenantId, d.workflowInstanceId);
  if (inst.status !== 'active') return null;
  const def = await loadDefinitionById(db, tenantId, inst.definitionId);
  return def.steps[inst.currentStepIndex]?.key ?? null;
}

export async function sendDispute(ctx: Ctx, d: DisputeRow, input: { sentAt: string; sentChannel: string }) {
  assertDisputer(ctx);
  if (d.sentAt) throw conflict('DISPUTE_ALREADY_SENT', 'L’invio è già registrato');
  if ((await currentStepKey(ctx.db, ctx.tenantId, d)) !== 'contest') throw conflict('WORKFLOW_STATE_CHANGED', 'La contestazione non è al passo «Contestazione»');
  const sentAt = new Date(input.sentAt);
  if (Number.isNaN(sentAt.getTime())) throw validationError('Data di invio non valida', { field: 'sentAt' });
  if (sentAt.getTime() > now().getTime() + 60_000) throw validationError('L’invio non può essere nel futuro', { field: 'sentAt' });
  // T-147: l'invio non può precedere la registrazione della contestazione (tolleranza di 5 minuti per gli orologi)
  if (sentAt.getTime() < d.createdAt.getTime() - 5 * 60_000) throw validationError('L’invio non può essere anteriore alla registrazione della contestazione', { field: 'sentAt', createdAt: d.createdAt.toISOString() });
  // cinque elementi e prova propria prima di registrare l'invio (A15): stessa valutazione del passo
  const inst = await getInstance(ctx.db, ctx.tenantId, d.workflowInstanceId!, true);
  const def = await loadDefinitionById(ctx.db, ctx.tenantId, inst.definitionId);
  const step = def.steps[inst.currentStepIndex];
  const pre = (await evaluateStep(ctx.db, ctx.tenantId, inst, step, ctx.actor.userId)).filter((c) => !c.satisfied && c.key !== 'sent');
  if (pre.length) throw unmetError(pre);
  const sentLate = sentAt.getTime() > endOfDay(d.contestDeadline)!.getTime();
  await ctx.db
    .update(vendorDisputes)
    .set({ sentAt, sentChannel: input.sentChannel, sentLate, status: 'sent', updatedAt: now(), rowVersion: d.rowVersion + 1 })
    .where(and(eq(vendorDisputes.tenantId, ctx.tenantId), eq(vendorDisputes.id, d.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: sentLate ? 'vendor.dispute_sent_late' : 'vendor.dispute_sent',
    entityType: 'vendor_dispute',
    entityId: d.id,
    summary: `${d.code}: contestazione inviata il ${romeDay(sentAt)} via ${input.sentChannel}${sentLate ? `, OLTRE il termine del ${d.contestDeadline}` : ''}`,
    after: { sentAt: sentAt.toISOString(), sentChannel: input.sentChannel, sentLate, contestDeadline: d.contestDeadline },
  });
  await completeStepFor(ctx, inst.id, 'contest', `Contestazione inviata via ${input.sentChannel}`);
  return { sentLate };
}

export async function replyDispute(ctx: Ctx, d: DisputeRow, input: { receivedAt: string; summary: string; documentId?: string | null }) {
  assertDisputer(ctx);
  if (!d.sentAt) throw conflict('DISPUTE_NOT_SENT', 'La contestazione non è ancora stata inviata');
  if (d.vendorReplyAt) throw conflict('REPLY_EXISTS', 'La risposta del fornitore è già registrata');
  const at = new Date(input.receivedAt);
  if (Number.isNaN(at.getTime()) || at.getTime() > now().getTime() + 60_000 || at.getTime() < d.sentAt.getTime()) throw validationError('Data della risposta non valida (dopo l’invio e non nel futuro)', { field: 'receivedAt' });
  const doc = await documentFromBody(ctx.db, ctx.tenantId, d.vendorId, input.documentId, 'documentId');
  await ctx.db
    .update(vendorDisputes)
    .set({ vendorReplyAt: at, vendorReplySummary: input.summary, vendorReplyDocumentId: doc?.id ?? null, status: 'replied', updatedAt: now(), rowVersion: d.rowVersion + 1 })
    .where(and(eq(vendorDisputes.tenantId, ctx.tenantId), eq(vendorDisputes.id, d.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'vendor.dispute_replied', entityType: 'vendor_dispute', entityId: d.id, summary: `${d.code}: registrata la risposta del fornitore del ${romeDay(at)}`, rationale: input.summary, after: { receivedAt: at.toISOString(), documentId: doc?.id ?? null } });
  if (d.workflowInstanceId) await completeStepFor(ctx, d.workflowInstanceId, 'reply', 'Risposta del fornitore registrata', false);
  return { ok: true };
}

async function tryCloseRemedy(ctx: EngineCtx, d: DisputeRow) {
  if (d.workflowInstanceId) await completeStepFor(ctx, d.workflowInstanceId, 'remedy', 'Rimedio deciso', false);
}

export async function decidePenalty(ctx: Ctx, d: DisputeRow, v: VendorRow, input: { decision: 'applied' | 'waived' | 'not_provided'; rationale: string }) {
  assertAllowed(await decideVendorAct(ctx.db, ctx.tenantId, ctx.actor, { act: 'penalty.decide' }));
  if (!d.sentAt) throw conflict('DISPUTE_NOT_SENT', 'La penale si decide dopo l’invio della contestazione');
  if (['closed', 'escalated'].includes(d.status)) throw conflict('DISPUTE_CLOSED', 'La contestazione è chiusa');
  // T-205: una rinuncia in attesa non blocca l'atto che protegge (applicare la penale, che la supera); blocca solo
  // un'altra riduzione (una seconda rinuncia o «non prevista»)
  if (d.penaltyWaiverStatus === 'pending' && input.decision !== 'applied') throw conflict('PENALTY_WAIVER_PENDING', 'C’è già una rinuncia alla penale in attesa della decisione del CAIO', { taskId: d.penaltyWaiverTaskId });
  if (d.penaltyDecision && !(d.penaltyDecision === 'waived' && ['rejected', 'pending', 'lapsed'].includes(d.penaltyWaiverStatus ?? ''))) throw conflict('PENALTY_DECIDED', 'La penale è già decisa');
  if (d.penaltyWaiverStatus === 'pending' && d.penaltyWaiverTaskId) {
    await ctx.db
      .update(tasks)
      .set({ status: 'cancelled', outcome: 'superseded', outcomeRationale: 'la penale è stata applicata', completedAt: now() })
      .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, d.penaltyWaiverTaskId), eq(tasks.status, 'open')));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'vendor.penalty_waiver_superseded', entityType: 'vendor_dispute', entityId: d.id, summary: `${d.code}: la rinuncia alla penale in attesa è superata, la penale è stata applicata`, after: { taskId: d.penaltyWaiverTaskId } });
  }
  // T-143: con la penale chiesta (o un importo indicato) «non prevista» non si dichiara: si applica o si propone la rinuncia al CAIO
  const penaltyProvided = d.requests.includes('penalty') || (d.penaltyAmount !== null && Number(d.penaltyAmount) > 0);
  if (input.decision === 'not_provided' && penaltyProvided) {
    throw conflict('PENALTY_PROVIDED', 'La contestazione chiede la penale: si applica, oppure si propone la rinuncia, che decide il CAIO', { penaltyAmount: d.penaltyAmount });
  }
  if (input.decision !== 'waived') {
    await ctx.db
      .update(vendorDisputes)
      .set({ penaltyDecision: input.decision, penaltyRationale: input.rationale, penaltyDecidedBy: ctx.actor.userId, penaltyWaiverStatus: null, updatedAt: now(), rowVersion: d.rowVersion + 1 })
      .where(and(eq(vendorDisputes.tenantId, ctx.tenantId), eq(vendorDisputes.id, d.id)));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'vendor.penalty_decided', entityType: 'vendor_dispute', entityId: d.id, summary: `${d.code}: penale «${input.decision === 'applied' ? 'applicata' : 'non prevista'}»`, rationale: input.rationale, after: { decision: input.decision } });
    await tryCloseRemedy(ctx, d);
    return { status: 200 as const, body: { penaltyDecision: input.decision } };
  }
  // rinuncia: decide il CAIO, persona diversa da chi gestisce il rapporto e da chi propone (SoD-VEN-3); scelta dal punto unico
  // (T-202): se nessun CAIO è ammesso, il vertice come riserva; nessuno → «manca chi può farlo»
  // T-204: stessa regola con cui il motore controlla chi decide (DECISION_RULES.penalty_waiver, chi propone incluso)
  const pick = await pickTaskDecider(
    ctx.db,
    ctx.tenantId,
    { category: 'penalty_waiver', subjectType: 'vendor_dispute', subjectId: d.id, resolvesCondition: `penalty_waiver:${d.id}`, assessedBy: v.relationshipOwnerId, requestedBy: ctx.actor.userId, systemId: null },
  );
  await assertCanPropose(ctx, { category: 'penalty_waiver', subjectId: d.id, resolvesCondition: `penalty_waiver:${d.id}` }, pick); // T-207
  const caio = pick.userId ? { id: pick.userId } : null;
  const [task] = await ctx.db
    .insert(tasks)
    .values({
      tenantId: ctx.tenantId,
      kind: 'decision',
      category: 'penalty_waiver',
      module: 'vendors',
      title: `Decidere la rinuncia alla penale contestata a ${v.name}`,
      summaryTitle: `Rinuncia alla penale da decidere: ${v.name}`,
      contextLabel: `Contestazione · ${v.name}`,
      consequenceIfIgnored: 'Se non decidi, il rimedio resta bloccato e la contestazione non si chiude.',
      note: caio ? input.rationale.slice(0, 500) : 'Nessun CAIO diverso da chi gestisce il rapporto: serve un approvatore esterno.',
      facts: fallbackFacts(pick),
      deciderRoles: pick.roles ? [...pick.roles] : null,
      dueDate: addDays(vToday(), 5),
      escalation: 'default',
      assigneeId: caio?.id ?? null,
      requestedBy: ctx.actor.userId,
      allowedActions: ['approve', 'reject'],
      gate: [{ key: 'segregation', type: 'segregation_of_duties', label: 'Chi decide la rinuncia non gestisce il rapporto con il fornitore' }],
      assessedBy: v.relationshipOwnerId,
      resolvesCondition: `penalty_waiver:${d.id}`,
      subjectType: 'vendor_dispute',
      subjectId: d.id,
      createdAt: now(),
    })
    .returning();
  await ctx.db
    .update(vendorDisputes)
    .set({ penaltyDecision: 'waived', penaltyRationale: input.rationale, penaltyWaiverStatus: 'pending', penaltyWaiverTaskId: task.id, penaltyWaiverRequestedBy: ctx.actor.userId, updatedAt: now(), rowVersion: d.rowVersion + 1 })
    .where(and(eq(vendorDisputes.tenantId, ctx.tenantId), eq(vendorDisputes.id, d.id)));
  if (!caio) await markMissing(ctx, task.id, task.title, pick);
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'vendor.penalty_waiver_requested', entityType: 'vendor_dispute', entityId: d.id, summary: `${d.code}: proposta la rinuncia alla penale, decide il CAIO`, rationale: input.rationale, after: { taskId: task.id, assigneeId: caio?.id ?? null } });
  if (caio) await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [caio.id], event: 'task.assigned', title: `Rinuncia alla penale da decidere: ${v.name}`, link: { kind: 'task', id: task.id } });
  return { status: 202 as const, body: { taskId: task.id } };
}

/** T-202: la decisione va al vertice come riserva → lo dice l'attività (contata tra le decisioni di riserva). */
const fallbackFacts = (pick: DeciderPick) => (pick.boardFallback ? [{ label: 'Decide il vertice come riserva', value: `Nessuna persona ordinaria ammessa: ${pick.why ?? ''}`.slice(0, 500) }] : undefined);
async function markMissing(ctx: EngineCtx, taskId: string, title: string, pick: DeciderPick) {
  if (pick.need) await markAssigneeMissing(ctx.db, ctx.tenantId, taskId, '', pick.need, title, `Nessuna persona ammessa: ${pick.why ?? 'nessuno disponibile'}`);
}

async function disputeOfTask(ctx: EngineCtx, task: TaskRow) {
  if (task.subjectType !== 'vendor_dispute' || !task.subjectId) throw new Error('attività senza contestazione');
  const [d] = await ctx.db.select().from(vendorDisputes).where(and(eq(vendorDisputes.tenantId, ctx.tenantId), eq(vendorDisputes.id, task.subjectId))).for('update');
  if (!d) throw notFound('Contestazione');
  return d;
}

/**
 * T-146: rinuncia alla penale ed escalation del piano. La segregazione si rilegge AL MOMENTO della decisione (il
 * gestore del rapporto può essere cambiato dopo la creazione dell'attività) e vale per tutte le azioni, anche il rifiuto.
 * T-202: la regola vive nel punto unico (`policy.ts`, `DECISION_RULES.penalty_waiver` e `plan_escalation`), applicata
 * dal motore delle decisioni per ogni categoria; chi riceve l'attività si sceglie con la stessa funzione.
 */

// T-205: senza nessuno ammesso a decidere (dopo il termine breve) la rinuncia decade: la penale va decisa di nuovo
// (applicarla resta sempre possibile). L'escalation del piano NON decade: non è una proposta ma una scelta obbligata.
registerLapse('penalty_waiver', { hours: false }, async (ctx, task) => {
  const d = await disputeOfTask(ctx, task);
  if (d.penaltyWaiverStatus === 'pending' && d.penaltyWaiverTaskId === task.id) {
    await ctx.db.update(vendorDisputes).set({ penaltyWaiverStatus: 'lapsed', updatedAt: now(), rowVersion: d.rowVersion + 1 }).where(and(eq(vendorDisputes.tenantId, ctx.tenantId), eq(vendorDisputes.id, d.id)));
  }
  return { entityType: 'vendor_dispute', entityId: d.id, meanwhile: `La penale contestata non è rinunciata: va decisa di nuovo e applicarla resta possibile.` };
});

registerStandaloneHandler('penalty_waiver', async (ctx, task, input: DecisionInput) => {
  const d = await disputeOfTask(ctx, task);
  if (d.penaltyWaiverStatus !== 'pending' || d.penaltyWaiverTaskId !== task.id) throw conflict('DISPUTE_STATE_CHANGED', 'La rinuncia non è più in attesa');
  const approved = input.action === 'approve';
  await ctx.db
    .update(vendorDisputes)
    .set({ penaltyWaiverStatus: approved ? 'approved' : 'rejected', penaltyDecidedBy: approved ? ctx.actor!.userId : null, updatedAt: now(), rowVersion: d.rowVersion + 1 })
    .where(and(eq(vendorDisputes.tenantId, ctx.tenantId), eq(vendorDisputes.id, d.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: approved ? 'vendor.penalty_waived' : 'vendor.penalty_waiver_rejected',
    entityType: 'vendor_dispute',
    entityId: d.id,
    summary: `${d.code}: rinuncia alla penale ${approved ? 'approvata dal CAIO' : 'respinta: la penale va decisa di nuovo'}`,
    rationale: input.rationale,
    after: { penaltyWaiverStatus: approved ? 'approved' : 'rejected' },
  });
  if (d.penaltyWaiverRequestedBy) {
    await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [d.penaltyWaiverRequestedBy], event: 'vendor.penalty_waiver_decided', title: `Rinuncia alla penale ${approved ? 'approvata' : 'respinta'}`, link: { kind: 'vendor_dispute', id: d.id } });
  }
  if (approved) await tryCloseRemedy(ctx, d);
});

// ---------------------------------------------------------------- piano di rientro

export type PlanInput = {
  finalDueDate: string;
  maxExtensions: number;
  escalationOnExhaust: 'caio' | 'board';
  vendorContact: string;
  internalReferentId: string;
  actions: { title: string; closureCriterion: string; expectedEvidence: string; dueDate: string }[];
};

export async function openPlan(ctx: Ctx, d: DisputeRow, v: VendorRow, input: PlanInput) {
  assertDisputer(ctx);
  if (!d.sentAt) throw conflict('DISPUTE_NOT_SENT', 'Il piano si apre dopo l’invio della contestazione');
  if (['closed', 'escalated'].includes(d.status)) throw conflict('DISPUTE_CLOSED', 'La contestazione è chiusa');
  if (!d.requests.includes('remediation_plan')) throw validationError('La contestazione non chiede un piano di rientro: aggiungi la richiesta prima dell’invio', { field: 'requests' });
  const [existing] = await ctx.db.select({ id: vendorRemediationPlans.id }).from(vendorRemediationPlans).where(and(eq(vendorRemediationPlans.tenantId, ctx.tenantId), eq(vendorRemediationPlans.disputeId, d.id)));
  if (existing) throw conflict('PLAN_EXISTS', 'Il piano di rientro è già aperto', { planId: existing.id });
  if (input.finalDueDate <= vToday()) throw validationError('Il termine finale deve essere futuro', { field: 'finalDueDate' });
  if (input.actions.some((a) => a.dueDate > input.finalDueDate)) throw validationError('Le scadenze delle azioni non possono superare il termine finale del piano', { field: 'actions' });
  await activeUserFromBody(ctx.db, ctx.tenantId, input.internalReferentId, 'internalReferentId', ['caio', 'system_owner', 'compliance', 'security', 'procurement', 'hr']);
  await assignField(ctx.db, ctx.tenantId, 'routes/vendors.ts#planBody.internalReferentId', input.internalReferentId.toLowerCase(), {}); // registro dei campi persona
  const [plan] = await ctx.db
    .insert(vendorRemediationPlans)
    .values({
      tenantId: ctx.tenantId,
      disputeId: d.id,
      openedAt: now(),
      finalDueDate: input.finalDueDate,
      currentDueDate: input.finalDueDate,
      maxExtensions: input.maxExtensions,
      escalationOnExhaust: input.escalationOnExhaust,
      vendorContact: input.vendorContact,
      internalReferentId: input.internalReferentId.toLowerCase(),
      createdBy: ctx.actor.userId,
      updatedAt: now(),
    })
    .returning();
  // le azioni del piano sono righe del registro unico: le esegue il fornitore, le segue un referente interno, le verifica
  // una persona diversa da chi gestisce il rapporto (SoD-VEN-4)
  const m = d.slaMeasurementId ? (await ctx.db.select({ slaId: vendorSlaMeasurements.slaId }).from(vendorSlaMeasurements).where(and(eq(vendorSlaMeasurements.tenantId, ctx.tenantId), eq(vendorSlaMeasurements.id, d.slaMeasurementId))))[0] : null;
  const s = m ? (await ctx.db.select({ systemId: vendorSlas.systemId }).from(vendorSlas).where(and(eq(vendorSlas.tenantId, ctx.tenantId), eq(vendorSlas.id, m.slaId))))[0] : null;
  const actionIds: string[] = [];
  for (const a of input.actions) {
    const row = await createAction(
      ctx,
      { originType: 'vendor_dispute', originId: d.id, systemId: s?.systemId ?? undefined, kind: 'remediation', title: a.title, ownerId: plan.internalReferentId, dueDate: a.dueDate, closureCriterion: a.closureCriterion, expectedEvidence: a.expectedEvidence, executorParty: 'vendor' },
      { skipChecks: true },
    );
    actionIds.push(row.id);
  }
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.plan_opened',
    entityType: 'vendor_dispute',
    entityId: d.id,
    summary: `${d.code}: piano di rientro aperto (termine finale ${input.finalDueDate}, al massimo ${input.maxExtensions} proroghe, escalation a ${input.escalationOnExhaust === 'caio' ? 'CAIO' : 'board'}): termini bloccati`,
    after: { planId: plan.id, finalDueDate: plan.finalDueDate, maxExtensions: plan.maxExtensions, escalationOnExhaust: plan.escalationOnExhaust, actionIds },
  });
  await tryCloseRemedy(ctx, d);
  return { plan, actionIds };
}

export async function loadPlan(db: Executor, p: Principal, id: string, lock = false) {
  const q = db.select().from(vendorRemediationPlans).where(and(eq(vendorRemediationPlans.tenantId, p.tenantId), eq(vendorRemediationPlans.id, id)));
  const [plan] = lock ? await q.for('update') : await q;
  if (!plan) throw notFound('Piano di rientro');
  const { d, v } = await loadDispute(db, p, plan.disputeId).catch(() => {
    throw notFound('Piano di rientro');
  });
  return { plan, d, v };
}

/**
 * T-144: tetto delle proroghe fissato all'apertura. Una proroga non porta oltre il termine finale più la durata originale
 * del piano (almeno 30, al massimo 180 giorni): il rientro non diventa «senza fine».
 */
export function planMaxDueDate(plan: Pick<PlanRow, 'finalDueDate' | 'openedAt'>): string {
  const span = Math.round((new Date(`${plan.finalDueDate}T00:00:00Z`).getTime() - new Date(`${romeDay(plan.openedAt)}T00:00:00Z`).getTime()) / 86_400_000);
  return addDays(plan.finalDueDate, Math.min(180, Math.max(30, span)));
}

export function planStatus(plan: PlanRow, t = vToday()): 'on_time' | 'extended' | 'extensions_exhausted' | 'overdue' | 'closed_verified' {
  if (plan.closedAt) return 'closed_verified';
  if (t > plan.currentDueDate || t > planMaxDueDate(plan)) return 'overdue';
  if (plan.escalatedAt || (plan.maxExtensions > 0 && plan.extensionsUsed >= plan.maxExtensions)) return 'extensions_exhausted';
  if (plan.extensionsUsed > 0) return 'extended';
  return 'on_time';
}

const LOCKED_PLAN_FIELDS = ['finalDueDate', 'maxExtensions', 'escalationOnExhaust'];

export async function patchPlan(ctx: Ctx, plan: PlanRow, d: DisputeRow, body: Record<string, unknown>) {
  const locked = Object.keys(body).filter((k) => LOCKED_PLAN_FIELDS.includes(k));
  if (locked.length) throw conflict('PLAN_TERMS_LOCKED', 'Termine finale, proroghe massime e livello di escalation sono fissati all’apertura e non si cambiano: servono a evitare il rientro senza fine', { fields: locked });
  assertDisputer(ctx);
  const patch: Partial<PlanRow> = {};
  if (typeof body.vendorContact === 'string') patch.vendorContact = body.vendorContact;
  if (typeof body.internalReferentId === 'string') {
    await activeUserFromBody(ctx.db, ctx.tenantId, body.internalReferentId, 'internalReferentId', ['caio', 'system_owner', 'compliance', 'security', 'procurement', 'hr']);
    await assignField(ctx.db, ctx.tenantId, 'routes/vendors.ts#planPatch.internalReferentId', body.internalReferentId.toLowerCase(), {});
    patch.internalReferentId = body.internalReferentId.toLowerCase();
  }
  if (!Object.keys(patch).length) return plan;
  const [u] = await ctx.db.update(vendorRemediationPlans).set({ ...patch, updatedAt: now() }).where(and(eq(vendorRemediationPlans.tenantId, ctx.tenantId), eq(vendorRemediationPlans.id, plan.id))).returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'vendor.plan_updated', entityType: 'vendor_dispute', entityId: d.id, summary: `${d.code}: piano di rientro, modificati ${Object.keys(patch).join(', ')}`, before: Object.fromEntries(Object.keys(patch).map((k) => [k, (plan as Record<string, unknown>)[k]])), after: patch });
  return u;
}

/** Escalation al livello fissato all'apertura: decisione al CAIO o al board (una sola volta per piano). */
export async function escalatePlan(ctx: EngineCtx, plan: PlanRow, d: DisputeRow, v: VendorRow, reason: string): Promise<string | null> {
  if (plan.escalationTaskId) return plan.escalationTaskId;
  const role = plan.escalationOnExhaust === 'board' ? 'board' : 'caio';
  // T-202: scelta dal punto unico con le stesse parti in causa controllate alla decisione (DECISION_RULES.plan_escalation)
  const pick = await pickTaskDecider(
    ctx.db,
    ctx.tenantId,
    { category: 'plan_escalation', subjectType: 'vendor_dispute', subjectId: d.id, resolvesCondition: `plan_escalation:${plan.id}`, assessedBy: v.relationshipOwnerId, requestedBy: null, systemId: null },
  );
  const assignee = pick.userId ? { id: pick.userId } : null;
  const [task] = await ctx.db
    .insert(tasks)
    .values({
      tenantId: ctx.tenantId,
      kind: 'decision',
      category: 'plan_escalation',
      module: 'vendors',
      title: `Decidere sul piano di rientro di ${v.name}: ${reason}`.slice(0, 300),
      summaryTitle: `Piano di rientro di ${v.name}: escalation`,
      contextLabel: `Contestazione · ${v.name}`,
      consequenceIfIgnored: 'Se non decidi, il fornitore resta inadempiente senza una scelta: proseguire sotto la tua responsabilità o avviare l’uscita.',
      dueDate: addDays(romeDay(now()), 5),
      escalation: 'default',
      assigneeId: assignee?.id ?? null,
      requestedBy: null,
      allowedActions: ['approve', 'reject'],
      gate: [{ key: 'segregation', type: 'segregation_of_duties', label: 'Chi decide non gestisce il rapporto con il fornitore' }],
      assessedBy: v.relationshipOwnerId,
      resolvesCondition: `plan_escalation:${plan.id}`,
      subjectType: 'vendor_dispute',
      subjectId: d.id,
      note: assignee ? null : 'Nessuna persona ammessa disponibile: serve un approvatore esterno.',
      facts: role === 'board' ? undefined : fallbackFacts(pick),
      deciderRoles: pick.roles ? [...pick.roles] : null,
      createdAt: now(),
    })
    .returning();
  if (!assignee) await markMissing(ctx, task.id, task.title, pick);
  await ctx.db.update(vendorRemediationPlans).set({ escalatedAt: now(), escalationTaskId: task.id, updatedAt: now() }).where(and(eq(vendorRemediationPlans.tenantId, ctx.tenantId), eq(vendorRemediationPlans.id, plan.id)));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'vendor.plan_escalated', entityType: 'vendor_dispute', entityId: d.id, summary: `${d.code}: ${reason}; escalation a ${role === 'board' ? 'board' : 'CAIO'}`, after: { planId: plan.id, taskId: task.id, assigneeId: assignee?.id ?? null } });
  if (assignee) await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [assignee.id], event: 'task.assigned', title: `Escalation del piano di rientro: ${v.name}`, urgent: true, link: { kind: 'task', id: task.id } });
  return task.id;
}

export async function extendPlan(ctx: Ctx, plan: PlanRow, d: DisputeRow, v: VendorRow, input: { actionId?: string | null; newDueDate: string; rationale: string }) {
  assertAllowed(await decideVendorAct(ctx.db, ctx.tenantId, ctx.actor, { act: 'plan.extend' }));
  if (plan.closedAt) throw conflict('PLAN_CLOSED', 'Il piano di rientro è chiuso');
  if (plan.extensionsUsed >= plan.maxExtensions) {
    const taskId = await escalatePlan(ctx, plan, d, v, `proroghe esaurite (${plan.maxExtensions} su ${plan.maxExtensions})`);
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, { action: 'vendor.plan_extension_refused', entityType: 'vendor_dispute', entityId: d.id, summary: `${d.code}: chiesta una proroga oltre il massimo fissato all’apertura`, rationale: input.rationale, after: { requestedDueDate: input.newDueDate, escalationTaskId: taskId } });
    return { exhausted: true as const, escalationTaskId: taskId, escalationTo: plan.escalationOnExhaust };
  }
  let action = null;
  if (input.actionId) {
    [action] = await ctx.db.select().from(actions).where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, input.actionId.toLowerCase()))).for('update');
    if (!action || action.originType !== 'vendor_dispute' || action.originId !== d.id) throw validationError('L’azione indicata non è di questo piano', { field: 'actionId' });
    if (!['open', 'declared_done'].includes(action.status)) throw conflict('ACTION_STATE_CHANGED', 'L’azione è chiusa: non si proroga');
  }
  const maxDue = planMaxDueDate(plan);
  if (input.newDueDate > maxDue) {
    throw validationError(`La proroga non può andare oltre il ${maxDue}: termine finale (${plan.finalDueDate}) più la durata del piano, fissati all’apertura`, { field: 'newDueDate', finalDueDate: plan.finalDueDate, maxDueDate: maxDue });
  }
  const from = action?.dueDate ?? plan.currentDueDate;
  if (input.newDueDate <= from) throw validationError('La nuova scadenza deve essere successiva a quella attuale', { field: 'newDueDate' });
  const current = input.newDueDate > plan.currentDueDate ? input.newDueDate : plan.currentDueDate;
  const [u] = await ctx.db
    .update(vendorRemediationPlans)
    .set({ extensionsUsed: plan.extensionsUsed + 1, currentDueDate: current, updatedAt: now() })
    .where(and(eq(vendorRemediationPlans.tenantId, ctx.tenantId), eq(vendorRemediationPlans.id, plan.id)))
    .returning();
  await ctx.db.insert(vendorPlanExtensions).values({ tenantId: ctx.tenantId, planId: plan.id, actionId: action?.id ?? null, fromDate: from, newDueDate: input.newDueDate, rationale: input.rationale, grantedBy: ctx.actor.userId, createdAt: now() });
  if (action) {
    const [a2] = await ctx.db.update(actions).set({ dueDate: input.newDueDate, postponements: action.postponements + 1, updatedAt: now(), rowVersion: action.rowVersion + 1 }).where(and(eq(actions.tenantId, ctx.tenantId), eq(actions.id, action.id))).returning();
    await ctx.db.update(tasks).set({ dueDate: input.newDueDate }).where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.subjectId, action.id), eq(tasks.category, 'action_todo'), eq(tasks.status, 'open')));
    await syncActionTasks(ctx, a2);
  }
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.plan_extended',
    entityType: 'vendor_dispute',
    entityId: d.id,
    summary: `${d.code}: proroga ${u.extensionsUsed} di ${u.maxExtensions} concessa al ${input.newDueDate} (il termine finale fissato all’apertura resta ${u.finalDueDate})`,
    rationale: input.rationale,
    before: { extensionsUsed: plan.extensionsUsed, currentDueDate: plan.currentDueDate },
    after: { extensionsUsed: u.extensionsUsed, currentDueDate: u.currentDueDate, actionId: action?.id ?? null },
  });
  return { exhausted: false as const, plan: u };
}

registerStandaloneHandler('plan_escalation', async (ctx, task, input: DecisionInput) => {
  const d = await disputeOfTask(ctx, task);
  const [v] = await ctx.db.select().from(vendors).where(and(eq(vendors.tenantId, ctx.tenantId), eq(vendors.id, d.vendorId)));
  if (input.action === 'reject') {
    // «Avvia l'uscita»: contestazione in escalation, fornitore in uscita, tre azioni (MVP 3 farà il percorso completo)
    await ctx.db.update(vendorDisputes).set({ status: 'escalated', outcomeNote: input.rationale, updatedAt: now(), rowVersion: d.rowVersion + 1 }).where(and(eq(vendorDisputes.tenantId, ctx.tenantId), eq(vendorDisputes.id, d.id)));
    const { VENDOR_SUBJECT_ADAPTERS } = await import('./subject.js');
    await VENDOR_SUBJECT_ADAPTERS.vendor_dispute.set(ctx.db, ctx.tenantId, ctx.actor, d.id, { vendorStatus: 'exiting' }, 'escalation del piano di rientro');
    if (d.workflowInstanceId) await cancelWorkflow(ctx, d.workflowInstanceId, `Uscita dal fornitore decisa nell’escalation del piano: ${input.rationale}`);
  }
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'vendor.plan_escalation_decided',
    entityType: 'vendor_dispute',
    entityId: d.id,
    summary: `${d.code}: escalation del piano decisa — ${input.action === 'reject' ? 'avvio dell’uscita da ' + (v?.name ?? 'fornitore') : 'si prosegue il rientro sotto la responsabilità di chi decide'}`,
    rationale: input.rationale,
    after: { action: input.action },
  });
});

