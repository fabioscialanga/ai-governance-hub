/** Viste del registro unico delle azioni, calcolate per chi guarda. */
import { actionNext } from '../domain/task-texts.js';
import { pickTaskDecider } from '../domain/policy.js';
import { and, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { aiSystems, auditEvents, tasks, users } from '../db/schema.js';
import { actionPostponements, actionProofs, actions, incidentRcas, incidents } from '../db/schema-mvp2.js';
import type { Principal } from '../auth/types.js';
import { userNames } from '../domain/compliance.js';
import { itDayLong, now } from '../util/clock.js';
import { today } from '../util/dates.js';
import { ACTION_KIND_LABELS, ACTION_STATUS_LABELS, OUTCOME_LABELS, actionTaskLike, availableFrom, excludedFromVerification, hasOriginTitle, type ActionRow } from './service.js';

const FULL = new Set(['caio', 'compliance', 'security', 'auditor']);

/**
 * Agganci dei presidi alla vista di dettaglio (Verifiche indipendenti, V.7–V.8): campi additivi e `nextStep` propri
 * dell'origine. Un aggancio restituisce null quando l'azione non lo riguarda.
 */
export type ActionViewHook = (
  db: Executor,
  p: Principal,
  a: ActionRow,
) => Promise<{ fields?: Record<string, unknown>; nextStep?: { heading: string; sentence: string; primaryAction: { kind: string; label: string; taskId: string | null } | null } | null } | null>;
const ACTION_VIEW_HOOKS: ActionViewHook[] = [];
export function registerActionViewHook(fn: ActionViewHook): void {
  ACTION_VIEW_HOOKS.push(fn);
}
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** Chi vede un'azione: ruoli di governo, responsabile, verificatore, chi ha titolo sull'origine, responsabile dell'impiego. */
export async function canSeeAction(db: Executor, p: Principal, a: ActionRow): Promise<boolean> {
  if (FULL.has(p.role)) return true;
  if (a.ownerId === p.userId || a.verifierId === p.userId || a.createdBy === p.userId) return true;
  if (await hasOriginTitle(db, p.tenantId, p, a)) return true;
  if (a.systemId) {
    const [s] = await db.select({ ownerId: aiSystems.ownerId }).from(aiSystems).where(and(eq(aiSystems.tenantId, p.tenantId), eq(aiSystems.id, a.systemId)));
    if (s?.ownerId === p.userId) return true;
  }
  // T-201: chi ha in carico un'attività aperta sull'azione (es. il vertice come verificatore di riserva) la vede
  const [t] = await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.subjectType, 'action'), eq(tasks.subjectId, a.id), eq(tasks.assigneeId, p.userId), eq(tasks.status, 'open'))).limit(1);
  return !!t;
}

async function originLabels(db: Executor, tenantId: string, list: ActionRow[]) {
  const ids = [...new Set(list.filter((a) => a.originType === 'incident' && a.originId).map((a) => a.originId!))];
  const rows = ids.length ? await db.select({ id: incidents.id, code: incidents.code, title: incidents.title, managerId: incidents.incidentManagerId }).from(incidents).where(and(eq(incidents.tenantId, tenantId), inArray(incidents.id, ids))) : [];
  return new Map(rows.map((r) => [r.id, r]));
}

async function systemNames(db: Executor, tenantId: string, list: ActionRow[]) {
  const ids = [...new Set(list.map((a) => a.systemId).filter((x): x is string => !!x))];
  const rows = ids.length ? await db.select({ id: aiSystems.id, name: aiSystems.name }).from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), inArray(aiSystems.id, ids))) : [];
  return new Map(rows.map((r) => [r.id, r.name]));
}

function shortNext(a: ActionRow, names: Map<string, string>) {
  const n = (id: string | null) => (id ? names.get(id) ?? null : null);
  switch (a.status) {
    case 'open':
      return { label: 'Da eseguire e dimostrare con una prova', actorName: n(a.ownerId) };
    case 'declared_done': {
      const from = availableFrom(a);
      return { label: from && from.getTime() > now().getTime() ? `Da verificare dal ${itDayLong(from)}` : 'Da verificare', actorName: n(a.verifierId) };
    }
    case 'under_review':
      return { label: 'Riesame del CAIO', actorName: null };
    default:
      return { label: ACTION_STATUS_LABELS[a.status] ?? a.status, actorName: null };
  }
}

export async function actionSummaries(db: Executor, p: Principal, list: ActionRow[]) {
  const names = await userNames(db, p.tenantId);
  const origins = await originLabels(db, p.tenantId, list);
  const systems = await systemNames(db, p.tenantId, list);
  const t = today();
  return list.map((a) => ({
    id: a.id,
    code: a.code,
    title: a.title,
    kind: a.kind,
    kindLabel: ACTION_KIND_LABELS[a.kind] ?? a.kind,
    originType: a.originType,
    originId: a.originId,
    // T-199 (audit-0.7.0): natura del dovere, scritta dal server alla creazione e immutabile (mai dedotta dal titolo)
    dutyKind: a.dutyKind,
    // T-211: il codice dell'origine ha il suo campo, il testo usa il nome
    originCode: a.originType === 'incident' ? origins.get(a.originId ?? '')?.code ?? null : null,
    originLabel:
      a.originType === 'incident'
        ? (origins.get(a.originId ?? '') ? `dall’incidente «${origins.get(a.originId ?? '')!.title}»` : 'da un incidente')
        : a.originType === 'vendor_dispute'
          ? 'da contestazione al fornitore'
          : a.originType === 'vendor_assessment'
            ? 'da verifica del fornitore'
            : a.originType === 'oversight'
              ? 'da sorveglianza umana'
              : a.originType === 'audit_finding'
                ? 'da verifica indipendente'
                : a.originType === 'board_resolution'
                  ? 'da decisione del vertice'
                  : 'altra origine',
    // Verifiche indipendenti (V.8): il rilievo è l'azione stessa; l'origine è la verifica
    auditFindingId: a.originType === 'audit_finding' ? a.id : null,
    auditEngagementId: a.originType === 'audit_finding' ? a.originId : null,
    // Relazione al vertice (0041): la relazione da cui è nata la decisione
    boardReportId: a.originType === 'board_resolution' ? a.originId : null,
    // MVP 2, tappa 2 (0.9.0): chi esegue l'azione (`vendor` = il fornitore; il responsabile resta interno)
    executorParty: a.executorParty,
    systemId: a.systemId,
    systemName: a.systemId ? systems.get(a.systemId) ?? null : null,
    ownerId: a.ownerId,
    ownerName: names.get(a.ownerId) ?? null,
    verifierId: a.verifierId,
    verifierName: a.verifierId ? names.get(a.verifierId) ?? null : null,
    dueDate: a.dueDate,
    originalDueDate: a.originalDueDate,
    overdue: ['open', 'under_review'].includes(a.status) && a.dueDate < t,
    status: a.status,
    statusLabel: ACTION_STATUS_LABELS[a.status] ?? a.status,
    postponements: a.postponements,
    nextStep: shortNext(a, names),
    // giro 18 (voce 6): che cosa succede dopo (prima lo scriveva il frontend)
    whatHappensNext: actionNext(a.status, a.verifierId ? names.get(a.verifierId) ?? null : null),
  }));
}

export async function actionDetail(db: Executor, p: Principal, a: ActionRow) {
  const [summary] = await actionSummaries(db, p, [a]);
  const names = await userNames(db, p.tenantId);
  const proofs = await db.select().from(actionProofs).where(and(eq(actionProofs.tenantId, p.tenantId), eq(actionProofs.actionId, a.id)));
  const pps = await db.select().from(actionPostponements).where(and(eq(actionPostponements.tenantId, p.tenantId), eq(actionPostponements.actionId, a.id)));
  const events = await db.select().from(auditEvents).where(and(eq(auditEvents.tenantId, p.tenantId), eq(auditEvents.entityId, a.id)));
  events.sort((x, y) => x.seq - y.seq);
  const excluded = await excludedFromVerification(db, p.tenantId, a);
  let addressesText: string | null = null;
  if (a.originType === 'incident' && a.originId && a.addressesRef) {
    const [r] = await db.select().from(incidentRcas).where(and(eq(incidentRcas.tenantId, p.tenantId), eq(incidentRcas.incidentId, a.originId)));
    addressesText = (r?.rootCauses.find((c) => c.id === a.addressesRef)?.text ?? r?.detectionGaps.find((g) => g.id === a.addressesRef)?.text) ?? null;
  }
  const pending = pps.find((x) => x.status === 'pending');
  const from = availableFrom(a);
  const isOwner = a.ownerId === p.userId;
  // SoD-AUD-3: la chiusura di un rilievo la verifica solo un auditor
  const verifierRole = a.originType === 'audit_finding' ? p.role === 'auditor' : ['caio', 'compliance', 'security', 'auditor'].includes(p.role) || a.verifierId === p.userId;
  const allowed: string[] = [];
  // T-205: un riesame in attesa non blocca gli atti che proteggono (prove e dichiarazione di esecuzione)
  const doable = a.status === 'open' || a.status === 'under_review';
  if (doable && (isOwner || p.role === 'caio')) allowed.push('attach_proof');
  if (doable && isOwner) allowed.push('declare_done');
  // a presidio «Verifiche indipendenti» spento la chiusura di un rilievo non si verifica (prove e dichiarazione sì)
  const originOff = a.originType === 'audit_finding' && !(await (await import('../domain/modules.js')).activeModules(db, p.tenantId)).has('assurance');
  // T-201: «verifica» solo a chi il punto unico ammette (il nominato ancora ammesso, altrimenti chi governa)
  if (a.status === 'declared_done' && verifierRole && !excluded.has(p.userId) && !originOff && (await (await import('../domain/policy.js')).decideVerification(db, p.tenantId, p.userId, a, 'perform')).allowed) allowed.push('verify');
  if (a.status === 'open' && isOwner && !pending) allowed.push('postpone');
  if (a.status === 'open' && p.role === 'caio' && !isOwner && !a.isLegalBreach && a.originType !== 'audit_finding' && (await (await import('../domain/policy.js')).decideActionRiskAcceptance(db, p.tenantId, p, a)).allowed) allowed.push('accept_risk');
  // T-199 (SoD-AUD-10): il lavoro dell'auditor lo modificano solo chi lo conduce o chi governa (punto unico)
  const editable =
    a.dutyKind === 'early_verification'
      ? await (await import('../domain/audit-work.js')).assertAuditWorkEditable(db, p.tenantId, p, a).then(() => true, () => false)
      : await hasOriginTitle(db, p.tenantId, p, a);
  if (['open', 'declared_done', 'under_review'].includes(a.status) && editable) allowed.push('edit');
  const reviewTask = a.status === 'under_review'
    ? (await db.select({ id: tasks.id, assigneeId: tasks.assigneeId }).from(tasks).where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.subjectId, a.id), eq(tasks.category, 'action_review'), eq(tasks.status, 'open'))))[0]
    : undefined;
  let nextStep: { heading: string; sentence: string; primaryAction: { kind: string; label: string; taskId: string | null } | null };
  if (a.status === 'open' && isOwner) {
    nextStep = { heading: `Tocca a te: ${a.title.charAt(0).toLowerCase()}${a.title.slice(1)}`, sentence: `Entro il ${itDayLong(a.dueDate)}. Quando hai finito allega la prova: poi un’altra persona verificherà che funzioni.`, primaryAction: { kind: 'declare_action', label: 'Allega la prova e dichiara eseguita', taskId: null } };
  } else if (a.status === 'declared_done' && allowed.includes('verify')) {
    nextStep = from && from.getTime() > now().getTime()
      ? { heading: `Da verificare dal ${itDayLong(from)}`, sentence: `${names.get(a.ownerId) ?? 'Il responsabile'} ha dichiarato eseguita l’azione. Il periodo di osservazione finisce il ${itDayLong(from)}: prima non si può verificare l’effetto.`, primaryAction: null }
      : { heading: 'Tocca a te: verificare', sentence: `Il criterio era: «${a.closureCriterion}». Controlla la prova e decidi.`, primaryAction: { kind: 'verify_action', label: 'Verifica', taskId: null } };
  } else if (a.status === 'under_review' && reviewTask?.assigneeId === p.userId) {
    nextStep = { heading: 'Decidi il riesame', sentence: 'È stato chiesto un terzo rinvio: riformula l’azione, dotala di risorse con una nuova scadenza o ritirala.', primaryAction: { kind: 'decide_review', label: 'Decidi il riesame', taskId: reviewTask.id } };
  } else {
    const n = shortNext(a, names);
    nextStep = { heading: summary.statusLabel, sentence: n.actorName ? `${n.label}: tocca a ${n.actorName}.` : `${n.label}.`, primaryAction: null };
  }
  let extra: Record<string, unknown> = {};
  for (const hook of ACTION_VIEW_HOOKS) {
    const r = await hook(db, p, a);
    if (!r) continue;
    extra = { ...extra, ...(r.fields ?? {}) };
    if (r.nextStep) nextStep = r.nextStep;
  }
  return {
    ...summary,
    ...extra,
    description: a.description,
    addresses: a.addresses,
    addressesRef: a.addressesRef,
    addressesText,
    closureCriterion: a.closureCriterion,
    expectedEvidence: a.expectedEvidence,
    closureCriterionLocked: true,
    isLegalBreach: a.isLegalBreach,
    observationDays: a.observationDays,
    declaredDoneAt: iso(a.declaredDoneAt),
    declaredDoneByName: a.declaredDoneBy ? names.get(a.declaredDoneBy) ?? null : null,
    doneNote: a.doneNote,
    availableFrom: iso(from),
    verifiedAt: iso(a.verifiedAt),
    verifiedByName: a.verifiedBy ? names.get(a.verifiedBy) ?? null : null,
    verificationOutcome: a.verificationOutcome,
    verificationOutcomeLabel: a.verificationOutcome ? OUTCOME_LABELS[a.verificationOutcome] ?? null : null,
    verificationRationale: a.verificationRationale,
    riskAcceptedByName: a.riskAcceptedBy ? names.get(a.riskAcceptedBy) ?? null : null,
    riskAcceptedUntil: a.riskAcceptedUntil,
    recurrenceOfId: a.recurrenceOfId,
    proofs: proofs.map((x) => ({ documentId: x.id, filename: x.filename, sha256: x.sha256, mimeType: x.mimeType, sizeBytes: x.sizeBytes, uploadedByName: names.get(x.uploadedBy) ?? null, uploadedAt: iso(x.uploadedAt), note: x.note })),
    postponementsHistory: pps.map((x) => ({ fromDate: x.fromDate, toDate: x.toDate, rationale: x.rationale, requestedByName: names.get(x.requestedBy) ?? null, approvedByName: x.approvedBy ? names.get(x.approvedBy) ?? null : null, approvedAt: iso(x.approvedAt), status: x.status })),
    pendingPostponement: pending ? { taskId: pending.taskId, toDate: pending.toDate } : null,
    // giro 18 (voce 23): il prossimo rinvio è il terzo → riesame; chi lo deciderebbe oggi, detto in anticipo
    nextPostponement: await nextPostponementView(db, p.tenantId, a, names),
    history: events.map((e) => ({ occurredAt: e.occurredAt.toISOString(), actorName: e.actorName, action: e.action, summary: e.summary })),
    allowedActions: allowed,
    proposedVerifier: await proposeVerifier(db, p.tenantId, a, excluded, names),
    nextStep,
  };
}

async function nextPostponementView(db: Executor, tenantId: string, a: ActionRow, names: Map<string, string>) {
  if (a.status !== 'open') return null;
  if (a.postponements < 2) {
    const pp = await pickTaskDecider(db, tenantId, actionTaskLike('action_postponement', a, null, a.ownerId));
    const nm = pp.userId ? names.get(pp.userId) ?? null : null;
    return {
      isReview: false,
      text: nm ? `Un rinvio lo approva ${nm}. Dal terzo rinvio l’azione passa in riesame.` : 'Oggi nessuno è ammesso ad approvare un rinvio: la richiesta decadrebbe e varrebbe la scadenza attuale.',
      deciderId: pp.userId,
      deciderName: nm,
    };
  }
  const pick = await pickTaskDecider(db, tenantId, actionTaskLike('action_review', a, `action:${a.id}`, a.ownerId));
  const name = pick.userId ? names.get(pick.userId) ?? null : null;
  return {
    isReview: true,
    text: name
      ? `Un altro rinvio sarebbe il terzo: l’azione passa in riesame e lo decide ${name}${pick.boardFallback ? ' (vertice, perché nessun altro è ammesso)' : ''}.`
      : `Un altro rinvio sarebbe il terzo: l’azione passa in riesame, ma oggi nessuno è ammesso a deciderlo (${pick.why ?? 'nessuna persona ammessa'}); senza chi decide la richiesta decade e vale la scadenza attuale.`,
    deciderId: pick.userId,
    deciderName: name,
  };
}

/** Verificatore proposto: quello indicato, altrimenti un Auditor (poi Compliance) non escluso. */
async function proposeVerifier(db: Executor, tenantId: string, a: ActionRow, excluded: Set<string>, names: Map<string, string>) {
  if (a.verifierId) return { id: a.verifierId, name: names.get(a.verifierId) ?? null };
  const rows = await db.select({ id: users.id, role: users.role, name: users.name }).from(users).where(and(eq(users.tenantId, tenantId), eq(users.active, true), inArray(users.role, ['auditor', 'compliance'])));
  rows.sort((x, y) => (x.role === y.role ? x.name.localeCompare(y.name) : x.role === 'auditor' ? -1 : 1));
  const u = rows.find((r) => !excluded.has(r.id));
  return u ? { id: u.id, name: u.name } : null;
}
