/**
 * Verifiche indipendenti: viste di lettura (V.4), calcolate per chi guarda. Permessi e `nextStep` sono del server; un
 * solo `primaryAction` per vista. Le date nelle frasi passano dall'elisione («entro l’11 dicembre»).
 */
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { auditEvents } from '../db/schema.js';
import type { EngagementRow, FindingRow, PlanItemRow, PlanRow } from '../db/schema-assurance.js';
import { iso } from '../util/dates.js';
import {
  achievableSet,
  auditorsOf,
  canSeeEngagement,
  canSeeFinding,
  engagementAccess,
  memberOf,
  isPendingMember,
  pendingAssessmentFor,
  countable,
  countableOf,
  coverageOf,
  coverageSentence,
  criteriaOf,
  currentPlan,
  declarationsOf,
  documentsOf,
  engagementOf,
  engagementCancellersOf,
  engagementPermissions,
  findingPermissions,
  findingsOf,
  findingStatus,
  hasResources,
  independenceAssessorsOf,
  independenceStateOf,
  canReadOtherLinks,
  involvementsOf,
  missingFromPerimeter,
  riskAcceptorsOf,
  isEarlyVerification,
  isTeam,
  maxDueOf,
  nameOf,
  openTask,
  ordered,
  outcomesOf,
  overdueDecision,
  planChecks,
  requestsOf,
  stepConditions,
  sysName,
  sysOwner,
  teamIds,
  type World,
} from './model.js';
import {
  ACCESS_LABEL,
  addDaysTo,
  cap,
  COMPETENCE_LABEL,
  DERIVED_FROM,
  DERIVED_SOURCES,
  fmtDay,
  FULL_READERS,
  GAP_DECISION_LABEL,
  GRADE_LABEL,
  GRADE_TERM,
  instantDay,
  JUDGEMENT_LABEL,
  KIND_LABEL,
  LOOKBACK_MONTHS,
  lower,
  NOT_DERIVABLE,
  ORIGIN_LABEL,
  OUTCOME_LABEL,
  PLAN_STATUS_LABEL,
  PLAN_STEPS,
  plural,
  STANDARD_DAYS,
  stepLabelOf,
  STEPS,
  STRATUM_LABEL,
  TECHNIQUE_LABEL,
  TYPE_LABEL,
} from './rules.js';
import { conflictDetail, conflictText, independenceAssessmentsOf, scopeLimitationsOf } from './service.js';

type Viewer = Pick<Principal, 'userId' | 'role' | 'tenantId'>;
type Act = { kind: string; label: string; planId: string | null; engagementId: string | null; findingId: string | null; taskId: string | null; actionId: string | null; planItemId?: string; involvementId?: string };
export type NextStep = { heading: string; sentence: string; dueDate: string | null; primaryAction: Act | null };

/* ---------------------------------------------------------------- workflow */

export function engagementWorkflow(e: EngagementRow) {
  const cancelled = e.status === 'cancelled';
  // T-193: una verifica sospesa resta ferma al passo in cui era
  const at = e.status === 'suspended' ? e.suspendedFrom ?? 'independence' : e.status;
  const idx = e.status === 'closed' ? STEPS.length : cancelled ? 1 : Math.max(1, STEPS.findIndex(([k]) => k === at));
  return {
    id: `wf-au-${e.id}`,
    type: 'audit_engagement',
    name: 'Verifica indipendente',
    status: e.status === 'closed' ? 'completed' : cancelled ? 'cancelled' : e.status === 'suspended' ? 'suspended' : 'active',
    currentStep: e.status === 'closed' || cancelled ? null : idx + 1,
    totalSteps: STEPS.length,
    steps: STEPS.map(([key, label], i) => ({ n: i + 1, key, label, state: i < idx ? 'done' : i === idx ? 'current' : 'todo' })),
  };
}
export function planWorkflow(p: PlanRow) {
  const idx = p.status === 'draft' ? 1 : p.status === 'proposed' ? 2 : 3;
  return {
    id: `wf-ap-${p.id}`,
    type: 'audit_plan',
    name: 'Piano annuale delle verifiche',
    status: idx === 3 ? 'completed' : 'active',
    currentStep: idx === 3 ? null : idx + 1,
    totalSteps: 3,
    steps: PLAN_STEPS.map(([key, label], i) => ({ n: i + 1, key, label, state: i < idx ? 'done' : i === idx ? 'current' : 'todo' })),
  };
}

/* ---------------------------------------------------------------- storia */

async function historyOf(db: Executor, tenantId: string, entityType: string, entityId: string, prefix: string | null) {
  const rows = await db
    .select()
    .from(auditEvents)
    .where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.entityType, entityType), eq(auditEvents.entityId, entityId)))
    .orderBy(desc(auditEvents.seq))
    .limit(500);
  return rows.map((h) => ({
    occurredAt: h.occurredAt.toISOString(),
    actorName: h.actorName,
    action: h.action,
    summary: prefix && h.summary.startsWith(prefix) ? h.summary.slice(prefix.length) : h.summary,
    rationale: h.rationale,
  }));
}

/* ---------------------------------------------------------------- rilievi */

const act = (kind: string, label: string, ids: Partial<Act> = {}): Act => ({ kind, label, planId: null, engagementId: null, findingId: null, taskId: null, actionId: null, ...ids });

export function findingNextStep(w: World, u: Viewer, f: FindingRow): NextStep {
  const e = engagementOf(w, f);
  const a = w.actionById.get(f.id);
  const perms = findingPermissions(w, u, f);
  const ids = { engagementId: e.id, findingId: f.id, actionId: a?.id ?? null };
  const st = findingStatus(w, f);
  const grade = GRADE_LABEL[f.grade];
  const late = overdueDecision(w, f);
  if (st.key === 'draft') return { heading: 'Rilievo in bozza', sentence: 'Entra nel registro e arriva al responsabile quando emetti il rapporto.', primaryAction: null, dueDate: null };
  if (perms.canDecideAction && a?.ownerId !== u.userId && sysOwner(w, e.systemId) !== u.userId) {
    // audit-0.10.3 (voce 26): chi può decidere per ruolo ma non ne è responsabile non legge «aspetta la tua decisione»
    const owner = nameOf(w, a?.ownerId) ?? 'chi ne è responsabile';
    return {
      heading: late ? `Decidi il rilievo se serve: ${owner} è oltre il termine` : `Segui il rilievo: lo decide ${owner}`,
      sentence: `${grade}: ${lower(f.title)}. Il termine ${late ? 'era' : 'è'} il ${fmtDay(f.decisionDueDate)}. Puoi decidere anche tu (correzione o non pertinenza), motivando.`,
      primaryAction: act('decide_finding', 'Decidi', ids),
      dueDate: f.decisionDueDate,
    };
  }
  if (perms.canDecideAction) {
    return {
      heading: late ? 'Decidi il rilievo: il termine è passato' : 'Decidi il rilievo',
      sentence: `${grade}: ${lower(f.title)}. Decidi entro il ${fmtDay(f.decisionDueDate)}: lo correggi, oppure spieghi perché non è pertinente.`,
      primaryAction: act('decide_finding', 'Decidi', ids),
      dueDate: f.decisionDueDate,
    };
  }
  if (perms.canAcceptRisk && st.key === 'awaiting_decision') {
    return {
      heading: late ? 'Decidi o accetta il rischio: il rilievo è oltre il termine' : 'Decidi o accetta il rischio sul rilievo',
      sentence: `${grade}: ${lower(f.title)}. Lo deve decidere ${nameOf(w, a?.ownerId) ?? 'chi è responsabile'}; puoi accettare il rischio motivando (al massimo 12 mesi).`,
      primaryAction: act('decide_finding', 'Decidi', ids),
      dueDate: f.decisionDueDate,
    };
  }
  if (perms.canReviewPertinence) {
    return {
      heading: 'Tocca a te: valutare la non pertinenza',
      sentence: `${nameOf(w, f.pertinence!.proposedBy)} sostiene che il rilievo non è pertinente rispetto al criterio dichiarato. Accetta o respingi, motivando.`,
      primaryAction: act('review_pertinence', 'Valuta', { ...ids, taskId: f.pertinence!.taskId }),
      dueDate: null,
    };
  }
  if (st.key === 'to_verify' && a && u.role === 'auditor' && u.userId !== a.ownerId && (a.verifierId === u.userId || !a.verifierId)) {
    return { heading: 'Tocca a te: verificare la chiusura', sentence: `${nameOf(w, a.ownerId)} ha dichiarato eseguita l’azione: controlla che l’effetto ci sia, rispetto al criterio fissato.`, primaryAction: act('open_action', 'Verifica', ids), dueDate: null };
  }
  if (st.key === 'in_progress' && a?.ownerId === u.userId) {
    return {
      heading: `Tocca a te: ${lower(a.title)}`,
      sentence: `${f.recurrent && a.verifiedAt ? 'Il problema si è ripresentato: serve una prova nuova di quanto fai ora. ' : ''}Entro il ${fmtDay(a.dueDate)}. Quando hai finito allega la prova: poi ${nameOf(w, a.verifierId) ?? 'un auditor'} verificherà la chiusura.`,
      primaryAction: act('open_action', 'Apri l’azione', ids),
      dueDate: a.dueDate,
    };
  }
  // T-194: chi deve fare la prossima mossa è disattivato e nessuno l'ha presa: lo si dice, con che cosa serve
  const waitingOn = st.key === 'awaiting_decision' || st.key === 'in_progress' ? a?.ownerId : st.key === 'to_verify' ? a?.verifierId : st.key === 'pertinence_review' ? f.pertinence?.reviewerId : null;
  if (waitingOn && !w.userById.get(waitingOn)?.active) {
    const governs = ['caio', 'board'].includes(u.role);
    return {
      heading: 'Manca chi può farlo',
      sentence: `${nameOf(w, waitingOn)} è disattivato e nessuna persona ammessa ha preso il suo posto. Serve: riattivarlo o ${st.key === 'to_verify' || st.key === 'pertinence_review' ? 'nominare un altro auditor attivo' : 'nominare un responsabile attivo dell’impiego (non auditor né vertice) o un CAIO'}.${governs ? '' : ' Non devi fare nulla tu: chi governa ne è informato.'}`,
      primaryAction: null,
      dueDate: null,
    };
  }
  if (st.key === 'awaiting_decision') {
    return {
      heading: late ? 'Senza decisione oltre il termine' : `In attesa della decisione di ${nameOf(w, a?.ownerId) ?? 'chi ne è responsabile'}`,
      sentence: `Il termine ${late ? 'era' : 'è'} il ${fmtDay(f.decisionDueDate)}.${late ? ' Il CAIO ne è informato.' : ''} Non devi fare nulla tu.`,
      primaryAction: null,
      dueDate: null,
    };
  }
  if (st.key === 'pertinence_review') return { heading: `In attesa della valutazione di ${nameOf(w, f.pertinence?.reviewerId) ?? 'un auditor'}`, sentence: 'È stata proposta la non pertinenza: decide l’auditor che ha aperto il rilievo.', primaryAction: null, dueDate: null };
  if (st.key === 'to_verify') return { heading: `In attesa della verifica di ${nameOf(w, a?.verifierId) ?? 'un auditor'}`, sentence: 'L’azione è dichiarata eseguita: la chiusura la verifica un auditor, non chi l’ha eseguita.', primaryAction: null, dueDate: null };
  if (st.key === 'in_progress') return { heading: `Azione in corso: la esegue ${nameOf(w, a?.ownerId)}`, sentence: `Entro il ${fmtDay(a?.dueDate)}. Poi un auditor verificherà la chiusura.`, primaryAction: null, dueDate: null };
  if (st.key === 'closed') return { heading: 'Chiuso con verifica', sentence: `${nameOf(w, a?.verifiedBy) ?? 'Un auditor'} ha verificato la chiusura il ${fmtDay(a?.verifiedAt)}.`, primaryAction: null, dueDate: null };
  if (st.key === 'risk_accepted') return { heading: 'Rischio accettato', sentence: `${nameOf(w, f.decisionBy)} ha accettato il rischio fino al ${fmtDay(f.decisionUntil)}: poi il rilievo torna da decidere.`, primaryAction: null, dueDate: null };
  return { heading: 'Non pertinente', sentence: `L’auditor ha accettato la non pertinenza il ${fmtDay(f.pertinence?.reviewedAt ?? f.decisionAt)}.`, primaryAction: null, dueDate: null };
}

const docRef = (w: World, id: string) => ({ id, title: w.documents.find((d) => d.id === id)?.title ?? 'documento' });

export function findingRow(w: World, u: Viewer, f: FindingRow) {
  const e = engagementOf(w, f);
  const a = w.actionById.get(f.id);
  const st = findingStatus(w, f);
  return {
    id: f.id,
    code: a?.code ?? null,
    title: f.title,
    grade: f.grade,
    gradeLabel: GRADE_LABEL[f.grade],
    criterionKey: f.criterionKey,
    systemId: e.systemId,
    systemName: sysName(w, e.systemId),
    engagementId: e.id,
    engagementCode: e.code,
    status: st.key,
    statusLabel: st.label,
    decisionDueDate: f.decisionDueDate,
    overdue: overdueDecision(w, f),
    isLegalBreach: f.isLegalBreach,
    recurrent: f.recurrent,
    // residuo T-186: quante volte si è ripresentato; dalla terza sale al CAIO (o al vertice)
    recurrenceCount: f.recurrenceCount,
    recurrenceEscalatedAt: f.recurrenceEscalatedAt?.toISOString() ?? null,
    ownerName: nameOf(w, a?.ownerId ?? sysOwner(w, e.systemId)),
    // il vertice apre solo i rilievi su cui è chiamato ad accettare il rischio (o l'ha accettato): T-185
    canOpen: canSeeFinding(w, u, f),
  };
}

export async function findingView(db: Executor, w: World, u: Viewer, f: FindingRow) {
  const e = engagementOf(w, f);
  const a = w.actionById.get(f.id);
  const crit = criteriaOf(w, e).find((c) => c.key === f.criterionKey);
  const perms = findingPermissions(w, u, f);
  const decisionLabel = f.decisionKind === 'action' ? 'Azione correttiva' : f.decisionKind === 'risk_acceptance' ? 'Rischio accettato' : 'Non pertinente';
  return {
    ...findingRow(w, u, f),
    fact: f.fact,
    gradeTermDays: GRADE_TERM[f.grade] ?? null,
    criterion: crit ? { key: crit.key, description: crit.description } : null,
    evidence: f.evidenceDocumentIds.map((id) => docRef(w, id)),
    proposedClosureCriterion: f.proposedClosureCriterion,
    engagement: { id: e.id, code: e.code, kindLabel: KIND_LABEL[e.kind], leadAuditorName: nameOf(w, e.leadAuditorId), reportIssuedAt: iso(e.reportIssuedAt) },
    auditorName: nameOf(w, f.createdBy),
    createdAt: f.createdAt.toISOString(),
    proposedOwnerId: sysOwner(w, e.systemId),
    proposedOwnerName: nameOf(w, sysOwner(w, e.systemId)),
    decision: f.decisionKind
      ? { kind: f.decisionKind, kindLabel: decisionLabel, byName: nameOf(w, f.decisionBy), at: iso(f.decisionAt), rationale: f.decisionRationale, until: f.decisionUntil }
      : null,
    pertinence: f.pertinence
      ? {
          status: f.pertinence.outcome === null ? 'pending' : f.pertinence.outcome === 'rejected' ? 'rejected' : 'confirmed',
          proposedByName: nameOf(w, f.pertinence.proposedBy),
          proposedAt: f.pertinence.proposedAt,
          rationale: f.pertinence.rationale,
          reviewerName: nameOf(w, f.pertinence.reviewerId),
          reviewRationale: f.pertinence.reviewRationale,
        }
      : null,
    action:
      a && f.state === 'issued'
        ? { id: a.id, code: a.code, status: a.status, ownerName: nameOf(w, a.ownerId), dueDate: a.status === 'awaiting_decision' ? null : a.dueDate, verifierName: nameOf(w, a.verifierId), verifiedAt: iso(a.verifiedAt) }
        : null,
    maxDueDate: f.state === 'issued' ? maxDueOf(w, f) : null,
    // T-185: chi può accettare il rischio (nessuno su ciò di cui risponde o su cui ha deciso); vuoto se non disponibile
    riskAcceptors: f.state === 'issued' && !f.isLegalBreach && findingStatus(w, f).key === 'awaiting_decision' ? riskAcceptorsOf(w, f).map((x) => ({ id: x.id, name: x.name, role: x.role })) : [],
    candidates: perms.canDecideAction ? w.users.filter((x) => x.active && !['board', 'auditor'].includes(x.role)).map((x) => ({ id: x.id, name: x.name, role: x.role })) : [],
    history: f.state === 'issued' ? await historyOf(db, w.tenantId, 'action', f.id, null) : [],
    nextStep: findingNextStep(w, u, f),
    permissions: perms,
  };
}

/* ---------------------------------------------------------------- verifica */

export function engagementNextStep(w: World, u: Viewer, e: EngagementRow): NextStep {
  const sys = sysName(w, e.systemId);
  const stepTask = openTask(w, e.stepTaskId);
  const a = (kind: string, label: string) => act(kind, label, { planId: e.planId, engagementId: e.id, taskId: e.stepTaskId });
  const due = stepTask?.dueDate ?? null;
  const lead = u.userId === e.leadAuditorId;
  const decl = declarationsOf(w, e);
  if (e.status === 'cancelled') {
    const by = e.cancelledBy ? `Annullata da ${nameOf(w, e.cancelledBy)}${e.cancellationReason ? `: «${e.cancellationReason}»` : ''}. ` : '';
    return { heading: 'Verifica annullata', sentence: `${by}Non conta per la copertura. Se l’impiego va verificato, si avvia un’altra verifica con un verificatore indipendente.`, primaryAction: null, dueDate: null };
  }
  // T-193: sospesa, manca chi conduce — chi governa sa che cosa serve; chi può annulla con una decisione motivata
  if (e.status === 'suspended') {
    const s = suspensionOf(w, e);
    const canCancel = engagementPermissions(w, u, e).canCancel;
    return {
      heading: 'Verifica sospesa: manca chi conduce',
      sentence: `${s.reason ?? 'Chi conduceva non può più farlo'}. Ferma al passo «${s.fromLabel}»: nulla si perde e nessuna scadenza corre contro la squadra. Serve: ${s.need}.${canCancel ? ' Se non deve più farsi, puoi annullarla con una decisione motivata.' : s.cancellers.length ? ` Può annullarla, con una decisione motivata, ${s.cancellers.map((x) => x.name).join(', ')}.` : ''}`,
      primaryAction: canCancel ? act('cancel_engagement', 'Annulla la verifica', { planId: e.planId, engagementId: e.id, taskId: w.openTasks.find((t) => t.resolvesCondition === `audit_suspended:${e.id}`)?.id ?? null }) : null,
      dueDate: null,
    };
  }
  // T-183: legami dichiarati da valutare (CAIO senza conflitti o, in mancanza, il vertice)
  const toAssess = e.status === 'independence' ? decl.find((d) => independenceStateOf(w, e, d.userId) === 'to_assess' && independenceAssessorsOf(w, e, d.userId).some((x) => x.id === u.userId)) : undefined;
  if (toAssess) {
    return {
      heading: `Valuta i legami dichiarati da ${nameOf(w, toAssess.userId)}`,
      sentence: `Per la verifica su ${sys} ha dichiarato altri legami con l’impiego. Ammetti con motivazione e salvaguardie, oppure escludi: finché non decidi la verifica non prosegue.`,
      primaryAction: { ...act('assess_independence', 'Valuta i legami', { planId: e.planId, engagementId: e.id, taskId: w.openTasks.find((t) => t.resolvesCondition === `audit_independence:${toAssess.id}`)?.id ?? null }), userId: toAssess.userId } as Act,
      dueDate: null,
    };
  }
  // un conflitto del registro diventato effettivo: chi valuta esclude la persona (anche se non ha dichiarato)
  const conflictTask = e.status === 'independence' ? w.openTasks.find((t) => t.assigneeId === u.userId && t.resolvesCondition?.startsWith(`audit_independence_conflict:${e.id}:`)) : undefined;
  if (conflictTask) {
    const uid = conflictTask.resolvesCondition!.split(':')[2];
    return {
      heading: `Escludi ${nameOf(w, uid)} dalla verifica`,
      sentence: `Risulta coinvolto con ${sys}: ${conflictText(involvementsOf(w, uid, e.systemId))}. Un conflitto del registro non si supera: finché resta in squadra la verifica non prosegue.`,
      primaryAction: { ...act('exclude_member', 'Escludi dalla squadra', { planId: e.planId, engagementId: e.id, taskId: conflictTask.id }), userId: uid } as Act,
      dueDate: conflictTask.dueDate,
    };
  }
  if (e.status === 'independence' && isTeam(w, e, u.userId) && !decl.some((d) => d.userId === u.userId)) {
    const c = involvementsOf(w, u.userId, e.systemId);
    return {
      heading: c.length ? 'Non puoi verificare questo sistema' : 'Conferma la tua indipendenza',
      sentence: c.length
        ? `Risulti coinvolto: ${conflictText(c)}.`
        : `Abbiamo cercato i tuoi coinvolgimenti con ${sys} negli ultimi ${LOOKBACK_MONTHS} mesi: nessuno trovato. Rispondi a una domanda e indica il titolo di accesso ai dati.`,
      primaryAction: c.length ? null : a('open_step', 'Conferma l’indipendenza'),
      dueDate: c.length ? null : due,
    };
  }
  const myRequest = requestsOf(w, e).find((r) => r.status === 'open' && r.assigneeId === u.userId);
  if (myRequest) {
    return { heading: `${nameOf(w, e.leadAuditorId)} ti chiede delle prove`, sentence: `«${myRequest.title}» per la verifica su ${sys}, entro il ${fmtDay(myRequest.dueDate)}.`, primaryAction: a('open_step', 'Carica i documenti'), dueDate: myRequest.dueDate };
  }
  const myFinding = findingsOf(w, e).find((f) => findingPermissions(w, u, f).canDecideAction && (w.actionById.get(f.id)?.ownerId === u.userId || sysOwner(w, e.systemId) === u.userId));
  if (myFinding) return findingNextStep(w, u, myFinding);
  if (lead && stepTask) {
    const conds = stepConditions(w, e, e.status);
    const allOk = conds.every((c) => c.satisfied);
    if (e.status === 'independence') {
      return allOk
        ? { heading: 'Chiudi il passo: indipendenza confermata', sentence: 'Le dichiarazioni sono complete e senza conflitti: passa ai criteri.', primaryAction: a('open_step', 'Chiudi il passo'), dueDate: due }
        : (() => {
            const blocked = conds.find((c) => !c.satisfied);
            const unassessable = decl.find((d) => independenceStateOf(w, e, d.userId) === 'to_assess' && independenceAssessorsOf(w, e, d.userId).length === 0);
            if (unassessable) {
              return { heading: 'Escludi la persona: legami che nessuno può valutare', sentence: `${nameOf(w, unassessable.userId)} ha dichiarato altri legami e non c’è un CAIO senza conflitti né un organo di vertice che possa valutarli: escludi la persona dalla squadra per proseguire.`, primaryAction: { ...a('exclude_member', 'Escludi dalla squadra'), userId: unassessable.userId } as Act, dueDate: due };
            }
            // anche chi non ha ancora dichiarato: se risulta in conflitto si esclude subito
            const conflicted = teamIds(w, e).find((uid) => independenceStateOf(w, e, uid) === 'not_independent' || (involvementsOf(w, uid, e.systemId).length > 0 && independenceStateOf(w, e, uid) !== 'excluded'));
            if (conflicted) {
              return { heading: 'Escludi dalla squadra chi non è indipendente', sentence: `${nameOf(w, conflicted)} risulta coinvolto con ${sys}: escludilo dalla squadra per proseguire.`, primaryAction: { ...a('exclude_member', 'Escludi dalla squadra'), userId: conflicted } as Act, dueDate: due };
            }
            if (involvementsOf(w, e.leadAuditorId, e.systemId).length) {
              return { heading: 'Escluditi dalla verifica: risulti coinvolto con l’impiego', sentence: `${conflictText(involvementsOf(w, e.leadAuditorId, e.systemId))}. Escluditi: la verifica passa a un altro auditor indipendente (se non c’è, resta sospesa finché non ce n’è uno).`, primaryAction: { ...a('exclude_member', 'Escluditi dalla verifica'), userId: e.leadAuditorId } as Act, dueDate: due };
            }
            return { heading: blocked ? 'Indipendenza da completare' : 'In attesa delle dichiarazioni della squadra', sentence: `${(blocked ?? conds[0]).detail ?? 'Manca qualche dichiarazione'}.`, primaryAction: null, dueDate: due };
          })();
    }
    if (e.status === 'criteria') {
      const cr = criteriaOf(w, e);
      const mandatory = cr.filter((c) => c.mandatory).length;
      if (!e.criteriaCommunicatedAt) {
        return { heading: 'Comunica i criteri', sentence: `Verifica di ${KIND_LABEL[e.kind]} su ${sys}: ${plural(cr.length, 'criterio proposto', 'criteri proposti')}${mandatory ? `, ${mandatory} obbligatori` : ''}.`, primaryAction: a('open_step', 'Rivedi e comunica'), dueDate: due };
      }
      if (!allOk) return { heading: 'Definisci il campione', sentence: 'Indica quanti casi esamini per gruppo e almeno una tecnica oltre l’esame dei documenti.', primaryAction: a('open_step', 'Definisci il campione'), dueDate: due };
      return { heading: 'Chiudi il passo: criteri e campione pronti', sentence: `Criteri comunicati il ${fmtDay(e.criteriaCommunicatedAt)}: puoi iniziare il lavoro sul campo.`, primaryAction: a('open_step', 'Chiudi il passo'), dueDate: due };
    }
    if (e.status === 'fieldwork') {
      const o = outcomesOf(w, e);
      const done = criteriaOf(w, e).filter((c) => o.has(c.key)).length;
      return allOk
        ? { heading: 'Chiudi il passo: lavoro sul campo completo', sentence: 'Ogni criterio ha un esito con le prove: passa al rapporto.', primaryAction: a('open_step', 'Chiudi il passo'), dueDate: due }
        : { heading: 'Raccogli le prove ed esamina il campione', sentence: `${done} criteri su ${criteriaOf(w, e).length} hanno un esito. Finestra fino al ${fmtDay(e.windowTo)}.`, primaryAction: a('open_step', 'Registra gli esiti'), dueDate: due };
    }
    if (e.status === 'reporting') {
      const o = outcomesOf(w, e);
      const notMet = criteriaOf(w, e).filter((c) => o.get(c.key)?.outcome === 'not_met').length;
      return {
        heading: 'Scrivi i rilievi ed emetti il rapporto',
        sentence: notMet ? `${plural(notMet, 'criterio non soddisfatto', 'criteri non soddisfatti')}: ognuno ha bisogno di un rilievo. Poi il giudizio e il rapporto.` : 'Nessun criterio non soddisfatto: scrivi le conclusioni ed emetti il rapporto.',
        primaryAction: a('open_step', 'Emetti il rapporto'),
        dueDate: due,
      };
    }
    if (e.status === 'follow_up') {
      const waiting = findingsOf(w, e).filter((f) => f.state === 'issued' && !f.decisionKind);
      if (allOk) return { heading: 'Chiudi la verifica: ogni rilievo ha una decisione', sentence: 'Chiudi la verifica: la chiusura dei singoli rilievi prosegue nel registro delle azioni.', primaryAction: a('open_step', 'Chiudi la verifica'), dueDate: due };
      const late = waiting.filter((f) => overdueDecision(w, f)).length;
      return {
        heading: 'In attesa delle decisioni sui rilievi',
        sentence: `${plural(waiting.length, 'rilievo aspetta', 'rilievi aspettano')} la decisione di ${nameOf(w, sysOwner(w, e.systemId)) ?? 'chi è responsabile'}${late ? `, ${late === 1 ? 'uno' : late} oltre il termine: il CAIO ne è informato` : ''}.`,
        primaryAction: null,
        dueDate: null,
      };
    }
  }
  if (e.status === 'closed') {
    return { heading: 'Verifica chiusa', sentence: `Rapporto emesso il ${fmtDay(e.reportIssuedAt)}${e.effectivenessJudgement ? `: sorveglianza ${lower(JUDGEMENT_LABEL[e.effectivenessJudgement])}` : ''}. La chiusura dei rilievi prosegue nel registro delle azioni.`, primaryAction: null, dueDate: null };
  }
  if (e.status === 'follow_up') return { heading: 'Rapporto emesso', sentence: `Il ${fmtDay(e.reportIssuedAt)}. Si attendono le decisioni sui rilievi.`, primaryAction: null, dueDate: null };
  return { heading: `In corso: ${lower(stepLabelOf(e.status) ?? '')}`, sentence: `La conduce ${nameOf(w, e.leadAuditorId)}; finestra dal ${fmtDay(e.windowFrom)} al ${fmtDay(e.windowTo)}. Non devi fare nulla tu.`, primaryAction: null, dueDate: null };
}

/**
 * T-195 (audit-0.5.0): decisioni che il vertice ha preso al posto del CAIO (che era in conflitto o assente), negli
 * ultimi 12 mesi: accettazioni del rischio, conferme o respingimenti di coinvolgimenti e revoche, valutazioni
 * dell'indipendenza, annullamenti di verifiche. Conteggio, quota sul totale dello stesso tipo e casi consultabili.
 */
export function boardDecisionsView(w: World, u: Viewer) {
  const from = addDaysTo(w.today, -365);
  const isBoard = (id: string | null | undefined) => !!id && w.userById.get(id)?.role === 'board';
  const inPeriod = (d: Date | null | undefined) => !!d && (instantDay(d) ?? '') >= from;
  type Item = { kind: string; kindLabel: string; at: string; systemId: string | null; systemName: string | null; byId: string; byName: string | null; subject: string; why: string | null; engagementId: string | null; findingId: string | null; involvementId: string | null };
  const items: Item[] = [];
  const totals: Record<string, number> = { risk_acceptance: 0, involvement_decision: 0, independence_assessment: 0, engagement_cancellation: 0, action_verification: 0, protection_reduction: 0 };
  const LABEL: Record<string, string> = {
    risk_acceptance: 'Accettazione del rischio',
    involvement_decision: 'Decisione su un coinvolgimento',
    independence_assessment: 'Valutazione dell’indipendenza',
    engagement_cancellation: 'Annullamento di una verifica',
    action_verification: 'Verifica dell’esito di un’azione (nessun CAIO ammesso)',
    protection_reduction: 'Decisione che riduce la tutela (nessuna persona ordinaria ammessa)',
  };
  const push = (kind: string, by: string, at: Date, systemId: string | null, subject: string, why: string | null, ids: Partial<Pick<Item, 'engagementId' | 'findingId' | 'involvementId'>> = {}) =>
    items.push({ kind, kindLabel: LABEL[kind], at: at.toISOString(), systemId, systemName: sysName(w, systemId), byId: by, byName: nameOf(w, by), subject, why, engagementId: null, findingId: null, involvementId: null, ...ids });
  for (const f of w.findings) {
    if (f.decisionKind !== 'risk_acceptance' || !inPeriod(f.decisionAt)) continue;
    totals.risk_acceptance++;
    const e = engagementOf(w, f);
    if (isBoard(f.decisionBy)) push('risk_acceptance', f.decisionBy!, f.decisionAt!, e.systemId, `${GRADE_LABEL[f.grade]}: ${f.title}`, f.decisionRationale, { engagementId: e.id, findingId: f.id });
  }
  for (const x of w.involvements) {
    for (const [by, at, what] of [
      [x.decidedBy, x.decidedAt, x.status === 'rejected' ? 'proposta respinta' : 'proposta confermata'],
      [x.revokedBy, x.revokedAt, 'revoca confermata'],
    ] as const) {
      if (!by || !inPeriod(at)) continue;
      totals.involvement_decision++;
      if (isBoard(by)) push('involvement_decision', by, at!, x.systemId, `${nameOf(w, x.userId)}: ${x.label} (${what})`, x.decisionReason, { involvementId: x.id });
    }
  }
  for (const a of w.independenceAssessments) {
    if (!inPeriod(a.assessedAt)) continue;
    totals.independence_assessment++;
    const e = w.engagements.find((x) => x.id === a.engagementId);
    if (a.assessedByRole === 'board') push('independence_assessment', a.assessedBy, a.assessedAt, e?.systemId ?? null, `${nameOf(w, a.userId)}: ${a.decision === 'admitted' ? 'ammesso con salvaguardie' : 'escluso'} (${e?.code ?? ''})`, a.rationale, { engagementId: a.engagementId });
  }
  // T-201: verifica dell'esito di un'azione da parte del vertice come riserva
  for (const a of w.actions) {
    if (!a.verifiedBy || !inPeriod(a.verifiedAt)) continue;
    totals.action_verification++;
    if (isBoard(a.verifiedBy)) push('action_verification', a.verifiedBy, a.verifiedAt!, a.systemId, `${a.code}: ${a.title}`, a.verificationRationale);
  }
  // T-202: decisioni che riducono la tutela (gravità, comunicazioni, misure, prove, penali, piani) prese dal vertice di riserva
  for (const r of w.reductionDecisions) {
    if (!inPeriod(r.completedAt)) continue;
    totals.protection_reduction++;
    if (isBoard(r.completedBy)) push('protection_reduction', r.completedBy, r.completedAt, r.systemId, r.title, r.rationale);
  }
  for (const e of w.engagements) {
    if (e.status !== 'cancelled' || !e.cancelledBy || !inPeriod(e.closedAt)) continue;
    totals.engagement_cancellation++;
    if (isBoard(e.cancelledBy)) push('engagement_cancellation', e.cancelledBy, e.closedAt!, e.systemId, `Verifica ${e.code}`, e.cancellationReason, { engagementId: e.id });
  }
  items.sort((a, b) => b.at.localeCompare(a.at) || a.kind.localeCompare(b.kind));
  const byKind = Object.keys(LABEL).map((k) => {
    const n = items.filter((i) => i.kind === k).length;
    return { kind: k, label: LABEL[k], count: n, total: totals[k], share: totals[k] ? Math.round((n / totals[k]) * 100) / 100 : null };
  });
  // il dettaglio (motivazioni, persone) lo leggono chi governa e il vertice; gli altri lettori vedono i conteggi
  const full = ['caio', 'board', 'compliance'].includes(u.role);
  return {
    periodFrom: from,
    periodTo: w.today,
    count: items.length,
    sentence: items.length
      ? `Negli ultimi 12 mesi il vertice ha deciso ${plural(items.length, 'volta', 'volte')} al posto del CAIO (in conflitto o assente).`
      : 'Negli ultimi 12 mesi il vertice non ha dovuto decidere al posto del CAIO.',
    byKind,
    items: full ? items : [],
  };
}

/** T-193: stato della sospensione (perché, da quale passo, che cosa serve, chi può annullare). */
export function suspensionOf(w: World, e: EngagementRow) {
  const from = e.suspendedFrom ?? 'independence';
  const others = auditorsOf(w).filter((x) => x.id !== e.leadAuditorId);
  const leadInactive = !w.userById.get(e.leadAuditorId)?.active;
  const need = leadInactive
    ? `riattivare ${nameOf(w, e.leadAuditorId)} o ${others.length ? 'nominare un auditor indipendente da questo impiego (gli auditor attivi oggi non lo sono)' : 'nominare un auditor attivo e indipendente dall’impiego'}`
    : others.length
      ? 'un auditor indipendente da questo impiego (gli auditor attivi oggi non lo sono)'
      : 'nominare un auditor attivo e indipendente dall’impiego';
  return {
    at: iso(e.suspendedAt),
    from,
    fromLabel: stepLabelOf(from) ?? from,
    reason: e.suspensionReason,
    need,
    cancellers: engagementCancellersOf(w, e).map((x) => ({ id: x.id, name: x.name, role: x.role })),
  };
}

export function engagementSentence(w: World, e: EngagementRow) {
  if (e.status === 'cancelled') return `${cap(KIND_LABEL[e.kind])} · annullata: non conta per la copertura`;
  if (e.status === 'suspended') return `${cap(KIND_LABEL[e.kind])} · sospesa al passo «${stepLabelOf(e.suspendedFrom ?? 'independence')}»: manca chi conduce`;
  if (e.status === 'closed') return `${cap(KIND_LABEL[e.kind])} · chiusa, rapporto del ${fmtDay(e.reportIssuedAt)}`;
  if (e.status === 'follow_up') {
    const waiting = findingsOf(w, e).filter((f) => f.state === 'issued' && !f.decisionKind).length;
    return `${cap(KIND_LABEL[e.kind])} · rapporto emesso il ${fmtDay(e.reportIssuedAt)}; ${waiting ? plural(waiting, 'rilievo aspetta una decisione', 'rilievi aspettano una decisione') : 'decisioni complete'}`;
  }
  return `${cap(KIND_LABEL[e.kind])} · ${lower(stepLabelOf(e.status) ?? '')} · lavoro sul campo dal ${fmtDay(e.windowFrom)} al ${fmtDay(e.windowTo)}`;
}

function oversightContext(w: World, e: EngagementRow): string | null {
  if (e.kind !== 'oversight_effectiveness') return null;
  const early = e.originRef ? w.actionById.get(e.originRef) : undefined;
  const p = early ? w.points.find((x) => x.id === early.originId) : w.points.find((x) => x.systemId === e.systemId && (x.category === 'A' || x.category === 'D'));
  if (!p) return null;
  const m = w.metrics.filter((x) => x.decisionPointId === p.id).sort((a, b) => b.period.localeCompare(a.period) || b.version - a.version)[0];
  if (!m) return `Punto decisionale «${p.name}»: nessun dato mensile caricato.`;
  const med = (m.medianReviewSeconds as { ordinary?: number } | null)?.ordinary;
  const min = (p.minReviewSeconds as { ordinary?: number } | null)?.ordinary;
  return `Punto decisionale «${p.name}» (${p.code}): ${m.reviewed} su ${m.totalCritical} decisioni esaminate, ${m.deviations} esiti cambiati${med != null ? `, tempo mediano ${med} s contro un minimo previsto di ${min ?? '—'}` : ''}. Sono dati dichiarati dall’organizzazione: la verifica dice se sono veri.`;
}

export const engagementRow = (w: World, u: Viewer, e: EngagementRow) => ({
  id: e.id,
  code: e.code,
  systemId: e.systemId,
  systemName: sysName(w, e.systemId),
  kindLabel: KIND_LABEL[e.kind],
  status: e.status,
  stepLabel: stepLabelOf(e.status),
  sentence: engagementSentence(w, e),
  leadAuditorName: nameOf(w, e.leadAuditorId),
  reportIssuedAt: iso(e.reportIssuedAt),
  canOpen: canSeeEngagement(w, u, e),
});

/**
 * T-198 (audit-0.6.0): vista minima di una verifica — per chi è solo invitato in squadra, per chi ha un'attività aperta
 * sulla verifica (richieste di prove, decisioni del vertice) e per il vertice chiamato a valutare o ad annullare. Solo
 * ciò che serve per l'attività: niente criteri, prove, rilievi, storia, dichiarazioni degli altri.
 */
export function minimalEngagementView(w: World, u: Viewer, e: EngagementRow) {
  const perms = engagementPermissions(w, u, e);
  const m = memberOf(w, e, u.userId);
  const pending = isPendingMember(w, e, u.userId);
  const myTasks = w.openTasks.filter((t) => t.subjectId === e.id && t.assigneeId === u.userId);
  const assess = pendingAssessmentFor(w, e, u.userId);
  // audit-0.7.0 (osservazione): le richieste di prove solo a chi deve rispondere; all'invitato non servono per decidere
  const myRequests = requestsOf(w, e).filter((r) => r.assigneeId === u.userId).map((r) => ({ id: r.id, title: r.title, dueDate: r.dueDate, note: r.note, status: r.status }));
  return {
    access: 'minimal' as const,
    accessNote: pending
      ? 'Sei stato invitato nella squadra: finché non accetti vedi solo l’essenziale.'
      : 'Vedi solo ciò che serve per la tua attività su questa verifica.',
    id: e.id,
    code: e.code,
    kind: e.kind,
    kindLabel: KIND_LABEL[e.kind],
    systemId: e.systemId,
    systemName: sysName(w, e.systemId),
    leadAuditorName: nameOf(w, e.leadAuditorId),
    windowFrom: e.windowFrom,
    windowTo: e.windowTo,
    status: e.status,
    stepLabel: stepLabelOf(e.status),
    sentence: engagementSentence(w, e),
    invitation: m && (pending || m.acceptance !== 'accepted')
      ? {
          acceptance: pending ? 'pending' : m.acceptance,
          addedById: m.addedBy,
          addedByName: nameOf(w, m.addedBy),
          addedAt: m.addedAt.toISOString(),
          declineUntil: e.windowFrom,
          effect: 'Finché sei in squadra non puoi ricevere ruoli operativi su questo impiego (responsabile, revisore, verificatore…).',
        }
      : null,
    myTasks: myTasks.map((t) => ({ id: t.id, category: t.category, title: t.title, dueDate: t.dueDate })),
    ...(myRequests.length ? { requests: myRequests } : {}),
    suspension: e.status === 'suspended' && perms.canCancel ? suspensionOf(w, e) : null,
    declarationsToAssess: assess
      ? declarationsOf(w, e)
          .filter((d) => independenceStateOf(w, e, d.userId) === 'to_assess' && independenceAssessorsOf(w, e, d.userId).some((x) => x.id === u.userId))
          .map((d) => ({ userId: d.userId, userName: nameOf(w, d.userId), otherLinks: d.otherLinks, declaredAt: d.declaredAt.toISOString() }))
      : [],
    nextStep: engagementNextStep(w, u, e),
    permissions: perms,
  };
}

export async function engagementView(db: Executor, w: World, u: Viewer, e: EngagementRow) {
  if (engagementAccess(w, u, e) === 'minimal') return minimalEngagementView(w, u, e);
  const perms = engagementPermissions(w, u, e);
  const plan = e.planId ? w.plans.find((p) => p.id === e.planId) : null;
  const early = e.originRef ? w.actionById.get(e.originRef) : undefined;
  const team = isTeam(w, e, u.userId);
  const mineCheck = team ? involvementsOf(w, u.userId, e.systemId) : [];
  const fs = findingsOf(w, e).filter((f) => canSeeFinding(w, u, f));
  const decl = declarationsOf(w, e);
  const o = outcomesOf(w, e);
  const sample = e.sample as { strata: { stratum: string; size: number; selectionRule: string }[]; techniques: string[] } | null;
  const ids = teamIds(w, e);
  return {
    access: 'full' as const,
    id: e.id,
    code: e.code,
    kind: e.kind,
    kindLabel: KIND_LABEL[e.kind],
    origin: e.origin,
    originLabel: ORIGIN_LABEL[e.origin],
    originRef: early ? { actionId: early.id, code: early.code, pointId: early.originId } : null,
    systemId: e.systemId,
    systemName: sysName(w, e.systemId),
    systemOwnerId: sysOwner(w, e.systemId),
    systemOwnerName: nameOf(w, sysOwner(w, e.systemId)),
    planId: e.planId,
    planYear: plan?.year ?? null,
    leadAuditorId: e.leadAuditorId,
    leadAuditorName: nameOf(w, e.leadAuditorId),
    // T-192: ogni conflitto spiega fonte, atto, data e oggetto a chi ne ha titolo (la squadra e chi valuta, mai chi è verificato)
    team: ids.map((uid) => ({
      userId: uid,
      name: nameOf(w, uid),
      role: w.userById.get(uid)?.role ?? null,
      declared: decl.some((d) => d.userId === uid),
      /** T-198: pending (invitato) | accepted; chi l'ha messo in squadra e quando. */
      acceptance: isPendingMember(w, e, uid) ? 'pending' : 'accepted',
      addedByName: nameOf(w, memberOf(w, e, uid)?.addedBy),
      addedAt: memberOf(w, e, uid)?.addedAt.toISOString() ?? null,
      conflicts: canReadOtherLinks(w, u, e, uid) ? involvementsOf(w, uid, e.systemId).map(conflictDetail) : null,
    })),
    /** T-193: sospensione (manca chi conduce) e annullamento (chi, perché). */
    suspension: e.status === 'suspended' ? suspensionOf(w, e) : null,
    cancellation: e.status === 'cancelled' && e.cancelledBy ? { byId: e.cancelledBy, byName: nameOf(w, e.cancelledBy), byRole: w.userById.get(e.cancelledBy)?.role ?? null, reason: e.cancellationReason, at: iso(e.closedAt) } : null,
    verificationType: e.verificationType,
    verificationTypeLabel: TYPE_LABEL[e.verificationType],
    windowFrom: e.windowFrom,
    windowTo: e.windowTo,
    status: e.status,
    stepLabel: stepLabelOf(e.status),
    workflow: engagementWorkflow(e),
    independence: {
      lookbackMonths: LOOKBACK_MONTHS,
      derivedFrom: DERIVED_FROM,
      /** T-192: per ogni fonte, l'atto proprio della persona che fonda il coinvolgimento. */
      derivedSources: DERIVED_SOURCES,
      notDerivable: NOT_DERIVABLE,
      mine: team
        ? {
            declared: decl.some((d) => d.userId === u.userId),
            autoCheck: mineCheck.map(conflictDetail),
            sentence: mineCheck.length ? `Risulti coinvolto: ${conflictText(mineCheck)}.` : `Abbiamo cercato i tuoi coinvolgimenti con ${sysName(w, e.systemId)} negli ultimi ${LOOKBACK_MONTHS} mesi: nessuno trovato.`,
          }
        : null,
      declarations: decl.map((d) => {
        const state = independenceStateOf(w, e, d.userId);
        const as = w.independenceAssessments.find((x) => x.declarationId === d.id);
        return {
        userId: d.userId,
        userName: nameOf(w, d.userId),
        outcome: d.outcome,
        /** T-183: esito dopo la valutazione e il registro riletto: independent | not_independent | to_assess | admitted | excluded. */
        effectiveOutcome: state,
        hasOtherLinks: d.hasOtherLinks,
        // il testo dei legami lo leggono la squadra e chi li valuta, mai chi è verificato
        otherLinks: canReadOtherLinks(w, u, e, d.userId) ? d.otherLinks : null,
        assessment: as ? { decision: as.decision, rationale: as.rationale, safeguards: as.safeguards, assessedByName: nameOf(w, as.assessedBy), assessedByRole: as.assessedByRole, assessedAt: as.assessedAt.toISOString() } : null,
        assessors: state === 'to_assess' ? independenceAssessorsOf(w, e, d.userId).map((x) => ({ id: x.id, name: x.name, role: x.role })) : [],
        competence: d.competence,
        competenceLabel: COMPETENCE_LABEL[d.competence],
        competenceNote: d.competenceNote,
        dataAccessTitle: d.dataAccessTitle,
        dataAccessTitleLabel: ACCESS_LABEL[d.dataAccessTitle],
        dataAccessReference: d.dataAccessReference,
        dataAccessDatedAt: d.dataAccessDatedAt,
        declaredAt: d.declaredAt.toISOString(),
        autoCheckFound: d.autoCheck.conflicts.length,
        };
      }),
      assessments: independenceAssessmentsOf(w, e).map(({ assessedBy: _b, ...x }) => x),
    },
    criteria: criteriaOf(w, e).map((c) => {
      const x = o.get(c.key);
      return {
        key: c.key,
        description: c.description,
        expectedEvidence: c.expectedEvidence,
        mandatory: c.mandatory,
        legal: c.legal,
        outcome: x ? { outcome: x.outcome, outcomeLabel: OUTCOME_LABEL[x.outcome], evidence: x.evidenceDocumentIds.map((id) => docRef(w, id)), note: x.note, byName: nameOf(w, x.assessedBy), at: x.assessedAt.toISOString() } : null,
        findings: fs.filter((f) => f.criterionKey === c.key).length,
      };
    }),
    criteriaCommunicatedAt: iso(e.criteriaCommunicatedAt),
    sample: sample ? { strata: sample.strata.map((s) => ({ ...s, label: STRATUM_LABEL[s.stratum] ?? s.stratum })), techniques: sample.techniques.map((k) => ({ key: k, label: TECHNIQUE_LABEL[k] ?? k })) } : null,
    documents: documentsOf(w, e).map((d) => ({ id: d.id, title: d.title, filename: d.filename, uploadedByName: nameOf(w, d.uploadedBy), uploadedAt: d.uploadedAt.toISOString(), requestId: d.requestId })),
    requests: requestsOf(w, e).map((r) => ({ id: r.id, title: r.title, dueDate: r.dueDate, note: r.note, status: r.status, assigneeId: r.assigneeId, assigneeName: nameOf(w, r.assigneeId) })),
    findings: fs.map((f) => ({ ...findingRow(w, u, f), fact: f.fact, evidence: f.evidenceDocumentIds.map((id) => docRef(w, id)), proposedClosureCriterion: f.proposedClosureCriterion })),
    context: oversightContext(w, e),
    effectivenessJudgement: e.effectivenessJudgement,
    judgementLabel: e.effectivenessJudgement ? JUDGEMENT_LABEL[e.effectivenessJudgement] : null,
    conclusions: e.conclusions,
    limitations: e.limitations,
    /** T-184: obblighi di legge registrati «non valutabili»: il rapporto li dichiara tra i limiti del perimetro. */
    scopeLimitations: scopeLimitationsOf(w, e),
    reportIssuedAt: iso(e.reportIssuedAt),
    countable: !!e.reportIssuedAt && countable(w, e),
    countableNote: e.status === 'cancelled'
      ? 'Annullata: non conta per la copertura.'
      : e.reportIssuedAt
        ? countable(w, e)
          ? 'Conta per la copertura: verificatori indipendenti e rapporto emesso.'
          : 'Non conta per la copertura: manca una dichiarazione di indipendenza o una valutazione dei legami dichiarati.'
        : null,
    // le bozze dei rilievi (scritte o ritirate) restano della squadra
    history: (await historyOf(db, w.tenantId, 'audit_engagement', e.id, `${e.code} · `)).filter((h) => team || !['audit.finding_drafted', 'audit.finding_withdrawn'].includes(h.action)),
    candidates: perms.canManageTeam ? w.users.filter((x) => x.active && x.id !== e.leadAuditorId && !ids.includes(x.id) && x.role !== 'board').map((x) => ({ id: x.id, name: x.name, role: x.role })) : [],
    stepTaskId: perms.canCompleteStep || perms.canIssueReport ? e.stepTaskId : null,
    nextStep: engagementNextStep(w, u, e),
    permissions: perms,
  };
}

/* ---------------------------------------------------------------- piano */

function planItemView(w: World, u: Viewer, p: PlanRow, it: PlanItemRow, set: Set<string>) {
  const e = it.engagementId ? w.engagements.find((x) => x.id === it.engagementId) : null;
  return {
    id: it.id,
    systemId: it.systemId,
    systemName: sysName(w, it.systemId),
    klass: it.klass,
    klassLabel: it.klass === 'high' ? 'alto' : it.klass === 'medium' ? 'medio' : 'basso',
    days: it.days,
    priorityScore: it.priorityScore,
    reasons: it.reasons.map((r) => r.label),
    computedRank: it.computedRank,
    adoptedRank: it.adoptedRank,
    overrideRationale: it.overrideRationale,
    quarter: it.quarter,
    verificationType: it.verificationType,
    leadAuditorId: it.leadAuditorId,
    leadAuditorName: nameOf(w, it.leadAuditorId),
    leadNote: it.leadNote,
    needed: it.needed,
    neededReason: it.neededReason,
    inAchievableSet: set.has(it.id),
    covered: hasResources(p) ? set.has(it.id) : null,
    engagement: e ? { id: e.id, code: e.code, status: e.status, stepLabel: stepLabelOf(e.status), canOpen: canSeeEngagement(w, u, e) } : null,
    lastVerification: iso(countableOf(w, it.systemId)[0]?.reportIssuedAt ?? null),
  };
}

export function planNextStep(w: World, u: Viewer, p: PlanRow): NextStep {
  const a = (kind: string, label: string, extra: Partial<Act> = {}) => act(kind, label, { planId: p.id, ...extra });
  const propose = openTask(w, p.proposeTaskId);
  const approval = openTask(w, p.approvalTaskId);
  const c = coverageOf(w, p);
  if (p.status === 'draft' && propose && propose.assigneeId === u.userId) {
    const missing = missingFromPerimeter(w, p);
    if (missing.length) {
      return {
        heading: 'Aggiorna il perimetro del piano',
        sentence: `${missing.length === 1 ? `${missing[0].name} è entrato` : `${missing.map((s) => s.name).join(', ')} sono entrati`} in esercizio dopo la generazione: aggiungili al piano (vanno in coda all’ordine, poi puoi spostarli motivando).`,
        primaryAction: a('refresh_perimeter', 'Aggiorna il perimetro'),
        dueDate: propose.dueDate,
      };
    }
    return hasResources(p)
      ? { heading: 'Proponi il piano al vertice', sentence: `${coverageSentence(w, p)} Controlla trimestri e verificatori, poi proponi.`, primaryAction: a('propose_plan', 'Proponi al vertice', { taskId: propose.id }), dueDate: propose.dueDate }
      : { heading: 'Completa la proposta', sentence: 'Indica trimestri, verificatori e giornate disponibili: il divario si calcola da solo.', primaryAction: a('set_resources', 'Indica le giornate'), dueDate: propose.dueDate };
  }
  if (p.status === 'proposed' && approval && approval.assigneeId === u.userId) {
    return {
      heading: `Tocca a te: approvare il piano delle verifiche ${p.year}`,
      sentence: c.gap ? `Con le risorse attuali ${c.gap === 1 ? 'resta scoperto 1 impiego necessario' : `restano scoperti ${c.gap} impieghi necessari`}. Puoi dare risorse, darne in parte o assumere il rischio.` : 'Con le risorse indicate tutti gli impieghi necessari sono coperti.',
      primaryAction: a('open_decision', 'Apri la decisione', { taskId: approval.id }),
      dueDate: approval.dueDate,
    };
  }
  if (p.status === 'draft') return { heading: `In preparazione da ${nameOf(w, propose?.assigneeId ?? p.generatedBy)}`, sentence: coverageSentence(w, p), primaryAction: null, dueDate: null };
  if (p.status === 'proposed') return { heading: `In attesa della decisione di ${nameOf(w, approval?.assigneeId) ?? 'chi approva'}`, sentence: coverageSentence(w, p), primaryAction: null, dueDate: null };
  const set = achievableSet(w, p);
  const startable = u.role === 'auditor' ? ordered(w, p).find((i) => set.has(i.id) && !i.engagementId && i.leadAuditorId === u.userId) : undefined;
  return {
    heading: `Piano ${p.year} approvato`,
    sentence: `${p.approvedBy ? `Da ${nameOf(w, p.approvedBy)} il ${fmtDay(p.approvedAt)}: ` : ''}${p.gapDecision ? GAP_DECISION_LABEL[p.gapDecision] : ''}${p.approvalMode === 'caio_reduced_independence' ? ' (approvato dal CAIO: indipendenza ridotta)' : ''}. Verificati finora ${c.verified} su ${c.perimeter}.`,
    primaryAction: startable ? a('start_engagement', 'Avvia la prossima verifica', { planItemId: startable.id }) : null,
    dueDate: null,
  };
}

export async function planView(db: Executor, w: World, u: Viewer, p: PlanRow) {
  const set = achievableSet(w, p);
  const propose = openTask(w, p.proposeTaskId);
  const canEdit = u.role === 'auditor' && p.status === 'draft' && propose?.assigneeId === u.userId;
  const items = ordered(w, p).map((it) => planItemView(w, u, p, it, set));
  return {
    id: p.id,
    year: p.year,
    status: p.status,
    statusLabel: PLAN_STATUS_LABEL[p.status],
    generatedAt: p.generatedAt.toISOString(),
    generatedByName: nameOf(w, p.generatedBy),
    priorityPolicyVersion: p.priorityPolicyVersion,
    standardDays: p.standardDays ?? STANDARD_DAYS,
    resources: hasResources(p) ? { internalDays: p.internalDays!, externalDays: p.externalDays! } : null,
    coverage: coverageOf(w, p),
    coverageSentence: coverageSentence(w, p),
    gapDecision: p.gapDecision,
    gapDecisionLabel: p.gapDecision ? GAP_DECISION_LABEL[p.gapDecision] : null,
    approvalMode: p.approvalMode,
    approvedByName: nameOf(w, p.approvedBy),
    approvedAt: iso(p.approvedAt),
    approvalRationale: p.approvalRationale,
    approvalConditions: p.approvalConditions,
    items: hasResources(p) ? items.filter((i) => i.inAchievableSet).concat(items.filter((i) => !i.inAchievableSet)) : items,
    checks: planChecks(w, p),
    workflow: planWorkflow(p),
    history: await historyOf(db, w.tenantId, 'audit_plan', p.id, `Piano ${p.year} · `),
    auditors: canEdit ? auditorsOf(w).map((x) => ({ id: x.id, name: x.name })) : [],
    nextStep: planNextStep(w, u, p),
    missingFromPerimeter: p.status === 'draft' ? missingFromPerimeter(w, p).map((s) => ({ id: s.id, name: s.name })) : [],
    permissions: { canEdit, canPropose: canEdit && hasResources(p) && missingFromPerimeter(w, p).length === 0, canRefreshPerimeter: canEdit && missingFromPerimeter(w, p).length > 0, canStartEngagements: u.role === 'auditor' && p.status === 'approved' },
  };
}

/* ---------------------------------------------------------------- panoramica */

const visibleEngagements = (w: World, u: Viewer) => w.engagements.filter((e) => canSeeEngagement(w, u, e) || u.role === 'board');
const visibleFindings = (w: World, u: Viewer) => w.findings.filter((f) => f.state === 'issued' && (canSeeFinding(w, u, f) || u.role === 'board'));
type Todo = NextStep & { kind: string; systemName: string | null; overdue: boolean; waiting?: boolean; action: Act };

export function todoFor(w: World, u: Viewer): Todo[] {
  const out: Todo[] = [];
  const mine = w.openTasks.filter((t) => t.assigneeId === u.userId);
  for (const t of mine) {
    if (t.category === 'audit_plan' || t.category === 'audit_plan_approval') {
      const p = w.plans.find((x) => x.id === t.subjectId);
      if (!p) continue;
      const ns = planNextStep(w, u, p);
      out.push({ ...ns, kind: t.category, systemName: null, overdue: !!t.dueDate && t.dueDate < w.today, action: ns.primaryAction ?? act('open_plan', 'Apri il piano', { planId: p.id }) });
      continue;
    }
    if (t.category === 'audit_involvement_confirmation') {
      // T-189: conferma (o rifiuto) di un coinvolgimento proposto o di una revoca chiesta
      const x = w.involvements.find((i) => i.id === t.subjectId);
      if (!x) continue;
      out.push({
        heading: x.status === 'proposed' ? 'Un coinvolgimento proposto aspetta la tua conferma' : 'Una revoca di coinvolgimento aspetta la tua conferma',
        sentence: `${nameOf(w, x.userId)} su ${sysName(w, x.systemId)}: «${x.label}». ${x.status === 'proposed' ? 'Finché non decidi non conta.' : 'Finché non decidi il coinvolgimento resta valido.'} Conferma o respingi, con una motivazione.`,
        dueDate: t.dueDate,
        primaryAction: act('open_involvement', 'Apri il coinvolgimento', { involvementId: x.id, taskId: t.id }),
        kind: t.category,
        systemName: sysName(w, x.systemId),
        overdue: !!t.dueDate && t.dueDate < w.today,
        action: act('open_involvement', 'Apri il coinvolgimento', { involvementId: x.id, taskId: t.id }),
      });
      continue;
    }
    if (t.category === 'audit_recurrence_escalation') {
      const f = w.findings.find((x) => x.id === t.subjectId);
      if (!f) continue;
      const e = engagementOf(w, f);
      out.push({
        heading: 'Un rilievo si ripresenta: decidi come intervenire',
        sentence: `${GRADE_LABEL[f.grade]} su ${sysName(w, e.systemId)}: «${f.title}» si è ripresentato ${f.recurrenceCount} volte. La correzione da sola non tiene: scrivi che cosa decidi (resta nella storia).`,
        dueDate: t.dueDate,
        primaryAction: act('open_finding', 'Apri il rilievo', { findingId: f.id, engagementId: e.id, taskId: t.id }),
        kind: t.category,
        systemName: sysName(w, e.systemId),
        overdue: !!t.dueDate && t.dueDate < w.today,
        action: act('open_finding', 'Apri il rilievo', { findingId: f.id, engagementId: e.id, taskId: t.id }),
      });
      continue;
    }
    const f = t.subjectType === 'audit_finding' ? w.findings.find((x) => x.id === t.subjectId) : undefined;
    const e = f ? engagementOf(w, f) : t.subjectType === 'audit_engagement' ? w.engagements.find((x) => x.id === t.subjectId) : undefined;
    if (!e) continue;
    const ns = f ? findingNextStep(w, u, f) : engagementNextStep(w, u, e);
    const fallback = f ? act('open_finding', 'Apri il rilievo', { findingId: f.id, engagementId: e.id }) : act('open_engagement', 'Apri la verifica', { engagementId: e.id });
    const waiting = !ns.primaryAction;
    out.push({ ...ns, kind: t.category, systemName: sysName(w, e.systemId), overdue: !waiting && !!t.dueDate && t.dueDate < w.today, dueDate: waiting ? null : t.dueDate, action: ns.primaryAction ?? fallback, waiting });
  }
  // esecuzione e verifica delle azioni nate dai rilievi (registro unico)
  for (const a of w.actions) {
    if (a.originType !== 'audit_finding') continue;
    const f = w.findings.find((x) => x.id === a.id);
    if (!f) continue;
    const doing = a.status === 'open' && a.ownerId === u.userId;
    const verifying = a.status === 'declared_done' && a.verifierId === u.userId;
    if (!doing && !verifying) continue;
    const ns = findingNextStep(w, u, f);
    out.push({ ...ns, kind: doing ? 'action_todo' : 'action_verification', systemName: sysName(w, a.systemId), overdue: doing && a.dueDate < w.today, dueDate: doing ? a.dueDate : null, action: ns.primaryAction ?? act('open_action', 'Apri l’azione', { actionId: a.id }) });
  }
  // escalation: un rilievo senza decisione oltre il termine arriva al CAIO
  if (u.role === 'caio') {
    for (const f of w.findings) {
      if (!overdueDecision(w, f)) continue;
      const e = engagementOf(w, f);
      const a = w.actionById.get(f.id);
      if (a?.ownerId === u.userId) continue;
      out.push({
        kind: 'finding_overdue',
        heading: 'Sollecita o decidi il rilievo oltre il termine',
        sentence: `${GRADE_LABEL[f.grade]} su ${sysName(w, e.systemId)}: «${f.title}». Il termine era il ${fmtDay(f.decisionDueDate)}; lo deve decidere ${nameOf(w, a?.ownerId)}. Puoi sollecitarlo o decidere tu.`,
        systemName: sysName(w, e.systemId),
        dueDate: f.decisionDueDate,
        overdue: true,
        action: act('open_finding', 'Apri il rilievo', { findingId: f.id, engagementId: e.id }),
        primaryAction: null,
      });
    }
  }
  // verifica anticipata chiesta dalla Sorveglianza umana e non ancora avviata come verifica
  if (u.role === 'auditor') {
    for (const a of w.actions) {
      if (a.ownerId !== u.userId || !isEarlyVerification(a) || a.status !== 'open') continue;
      if (w.engagements.some((e) => e.originRef === a.id && e.status !== 'cancelled')) continue;
      out.push({
        kind: 'start_early',
        heading: 'Verifica anticipata da avviare',
        sentence: `Allarme della sorveglianza umana su ${sysName(w, a.systemId)}: avvia la verifica dell’effettività entro il ${fmtDay(a.dueDate)}.`,
        systemName: sysName(w, a.systemId),
        dueDate: a.dueDate,
        overdue: a.dueDate < w.today,
        action: act('start_early', 'Avvia la verifica', { actionId: a.id }),
        primaryAction: null,
      });
    }
  }
  const rank = (x: Todo) => (x.waiting ? 2 : x.kind === 'audit_plan_approval' || x.overdue ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || String(a.dueDate ?? '9999').localeCompare(String(b.dueDate ?? '9999')));
}

export function indicatorsOf(w: World) {
  const p = currentPlan(w);
  const c = p ? coverageOf(w, p) : null;
  const all = w.findings.filter((f) => f.state === 'issued');
  const open = all.filter((f) => ['awaiting_decision', 'pertinence_review', 'in_progress', 'to_verify'].includes(findingStatus(w, f).key));
  const byGrade = Object.keys(GRADE_LABEL).map((g) => [g, open.filter((f) => f.grade === g).length] as const).filter(([, n]) => n > 0);
  const closed = all.filter((f) => w.actionById.get(f.id)?.status === 'closed');
  const onTime = closed.filter((f) => {
    const a = w.actionById.get(f.id)!;
    return !!a.verifiedAt && instantDay(a.verifiedAt)! <= a.originalDueDate;
  }).length;
  return [
    {
      code: 'I-VER-1',
      label: `Copertura delle verifiche indipendenti${p ? ` ${p.year}` : ''}`,
      numerator: c?.verified ?? 0,
      denominator: c?.perimeter ?? 0,
      value: null,
      note: c
        ? `Sempre insieme al divario: necessari ${c.needed}${c.gap !== null ? `, possibili ${c.achievableNeeded}, scoperti ${c.gap}` : ', giornate non ancora indicate'}${p?.gapDecision ? `; ${GAP_DECISION_LABEL[p.gapDecision]}` : ''}. Anno precedente: ${c.previousYear.verified} su ${c.previousYear.perimeter}.${p?.approvalMode === 'caio_reduced_independence' ? ' Indipendenza ridotta: piano approvato dal CAIO.' : ''}`
        : 'Nessun piano.',
    },
    {
      code: 'I-VER-2',
      label: 'Rilievi aperti',
      numerator: open.length,
      denominator: null,
      value: null,
      // T-186: un rilievo verificato «ricorrente» torna aperto (stessa azione riaperta): conta qui, non tra i chiusi
      note: byGrade.length ? `${byGrade.map(([g, n]) => `${GRADE_LABEL[g]}: ${n}`).join(' · ')}${open.some((f) => f.recurrent) ? ` · di cui ricorrenti: ${open.filter((f) => f.recurrent).length}` : ''}` : 'Nessun rilievo aperto.',
    },
    { code: 'I-VER-3', label: 'Rilievi senza decisione oltre il termine', numerator: all.filter((f) => overdueDecision(w, f)).length, denominator: null, value: null, note: 'Deve essere zero.' },
    { code: 'I-VER-4', label: 'Rilievi chiusi con verifica entro la scadenza', numerator: onTime, denominator: closed.length, value: null, note: 'Sulla scadenza originale, non su quella rinviata.' },
    (() => {
      // T-195: quante decisioni del presidio ha preso il vertice al posto del CAIO negli ultimi 12 mesi
      const b = boardDecisionsView(w, { userId: '', role: 'auditor', tenantId: w.tenantId });
      const total = b.byKind.reduce((s, k) => s + k.total, 0);
      return {
        code: 'I-VER-5',
        label: 'Decisioni prese dal vertice al posto del CAIO (12 mesi)',
        numerator: b.count,
        denominator: total,
        value: null,
        note: b.count ? b.byKind.filter((k) => k.count).map((k) => `${k.label}: ${k.count} su ${k.total}`).join(' · ') : 'Nessuna: il CAIO ha potuto decidere ogni volta.',
      };
    })(),
  ];
}

/** Le decisioni che spettano al vertice (T-189 punto 6). */
export const BOARD_TODO = ['audit_plan_approval', 'audit_independence_assessment', 'audit_risk_acceptance', 'audit_involvement_confirmation', 'audit_recurrence_escalation', 'audit_engagement_suspended'];
export function overviewView(w: World, u: Viewer) {
  const todo = u.role === 'board' ? todoFor(w, u).filter((t) => BOARD_TODO.includes(t.kind)) : todoFor(w, u);
  const p = currentPlan(w);
  const showPlan = !!p && [...FULL_READERS, 'board'].includes(u.role);
  const engs = visibleEngagements(w, u);
  const findings = visibleFindings(w, u)
    .map((f) => findingRow(w, u, f))
    .filter((f) => ['awaiting_decision', 'pertinence_review', 'to_verify', 'in_progress'].includes(f.status));
  const first = todo.find((t) => !t.waiting) ?? null;
  let nextStep: NextStep;
  if (first) nextStep = { heading: first.heading, sentence: first.sentence, primaryAction: first.action, dueDate: first.dueDate ?? null };
  else if (u.role === 'auditor' && !w.plans.some((x) => x.year === Number(w.today.slice(0, 4)) + 1)) {
    nextStep = { heading: `Piano ${Number(w.today.slice(0, 4)) + 1} da preparare`, sentence: 'La piattaforma estrae gli impieghi in esercizio e li ordina per priorità.', primaryAction: act('generate_plan', 'Genera il piano'), dueDate: null };
  } else {
    nextStep = {
      heading: 'Niente da fare per te sulle verifiche',
      sentence: todo.length ? 'Le verifiche in corso aspettano altre persone.' : findings.length ? `${plural(findings.length, 'rilievo è aperto', 'rilievi sono aperti')}: se ne occupa chi è indicato.` : 'Non ci sono rilievi aperti.',
      primaryAction: null,
      dueDate: null,
    };
  }
  return {
    asOf: new Date().toISOString(),
    nextStep,
    todo: todo.map((t) => ({ kind: t.kind, heading: t.heading, sentence: t.sentence, systemName: t.systemName ?? null, dueDate: t.dueDate ?? null, overdue: !!t.overdue, waiting: !!t.waiting, action: t.action })),
    plan:
      showPlan && p
        ? { id: p.id, year: p.year, status: p.status, statusLabel: PLAN_STATUS_LABEL[p.status], coverage: coverageOf(w, p), sentence: coverageSentence(w, p), gapDecisionLabel: p.gapDecision ? GAP_DECISION_LABEL[p.gapDecision] : null, reducedIndependence: p.approvalMode === 'caio_reduced_independence', canOpen: true }
        : null,
    engagements: engs.filter((e) => e.status !== 'closed' && e.status !== 'cancelled').map((e) => engagementRow(w, u, e)),
    // chiuse e annullate (le annullate non contano per la copertura: `status: 'cancelled'`)
    closedEngagements: engs.filter((e) => e.status === 'closed' || e.status === 'cancelled').map((e) => engagementRow(w, u, e)),
    findings,
    indicators: indicatorsOf(w),
    permissions: { canGeneratePlan: u.role === 'auditor', canOpenPlan: showPlan, canOpenFindings: u.role !== 'board' },
  };
}

/* ---------------------------------------------------------------- blocchi su rotte esistenti */

export function dashboardBlock(w: World, u: Viewer) {
  if (['hr', 'procurement'].includes(u.role)) return null;
  const p = currentPlan(w);
  const fs = visibleFindings(w, u);
  return {
    year: p?.year ?? null,
    coverage: p ? { ...coverageOf(w, p), gapDecision: p.gapDecision, planStatus: p.status, resourcesSet: hasResources(p) } : null,
    findings: {
      awaitingDecision: fs.filter((f) => findingStatus(w, f).key === 'awaiting_decision').length,
      overdue: fs.filter((f) => overdueDecision(w, f)).length,
      toVerify: fs.filter((f) => findingStatus(w, f).key === 'to_verify').length,
      recurrent: fs.filter((f) => f.recurrent && ['awaiting_decision', 'pertinence_review', 'in_progress', 'to_verify'].includes(findingStatus(w, f).key)).length,
    },
    /** T-193: verifiche sospese perché manca chi conduce. */
    suspended: w.engagements.filter((e) => e.status === 'suspended').length,
    /** T-195: decisioni del vertice al posto del CAIO, ultimi 12 mesi (i casi: GET /audit/board-decisions). */
    boardFallback: (() => {
      const b = boardDecisionsView(w, u);
      return { count: b.count, periodFrom: b.periodFrom, byKind: b.byKind };
    })(),
  };
}

export function systemAssuranceView(w: World, u: Viewer, systemId: string) {
  const p = currentPlan(w);
  const it = p ? w.items.find((i) => i.planId === p.id && i.systemId === systemId) ?? null : null;
  const set = p ? achievableSet(w, p) : new Set<string>();
  const last = countableOf(w, systemId)[0] ?? null;
  const engs = w.engagements.filter((e) => e.systemId === systemId && canSeeEngagement(w, u, e));
  const fs = w.findings.filter((f) => f.state === 'issued' && engagementOf(w, f).systemId === systemId);
  const open = fs.filter((f) => ['awaiting_decision', 'pertinence_review', 'in_progress', 'to_verify'].includes(findingStatus(w, f).key));
  const mine = fs.find((f) => findingPermissions(w, u, f).canDecideAction && sysOwner(w, systemId) === u.userId);
  const live = (e: EngagementRow) => e.status !== 'closed' && e.status !== 'cancelled';
  const active = engs.find((e) => live(e) && isTeam(w, e, u.userId)) ?? engs.find((e) => live(e) && requestsOf(w, e).some((r) => r.status === 'open' && r.assigneeId === u.userId));
  const nextStep = mine ? findingNextStep(w, u, mine) : active ? engagementNextStep(w, u, active) : null;
  const typeShort = (t: string) => TYPE_LABEL[t].replace(/ \(.*\)$/, '');
  return {
    systemId,
    systemName: sysName(w, systemId),
    inPerimeter: !!it,
    sentence: last
      ? `Ultima verifica indipendente: ${fmtDay(last.reportIssuedAt)}, ${typeShort(last.verificationType)}${open.length ? `; ${plural(open.length, 'rilievo aperto', 'rilievi aperti')}` : ', nessun rilievo aperto'}.`
      : `Ultima verifica indipendente: mai${open.length ? `; ${plural(open.length, 'rilievo aperto', 'rilievi aperti')}` : ''}.`,
    lastCountableVerification: last
      ? { date: iso(last.reportIssuedAt), type: last.verificationType, typeLabel: TYPE_LABEL[last.verificationType], judgementLabel: last.effectivenessJudgement ? JUDGEMENT_LABEL[last.effectivenessJudgement] : null }
      : null,
    openFindings: open.length,
    planItem: p && it ? { planId: p.id, year: p.year, planStatus: p.status, quarter: it.quarter, inAchievableSet: hasResources(p) ? set.has(it.id) : null, reasons: it.reasons.map((r) => r.label), leadAuditorName: nameOf(w, it.leadAuditorId) } : null,
    engagements: engs.map((e) => ({ id: e.id, code: e.code, kindLabel: KIND_LABEL[e.kind], status: e.status, stepLabel: stepLabelOf(e.status), sentence: engagementSentence(w, e), canOpen: canSeeEngagement(w, u, e) })),
    nextStep,
    permissions: { canOpenPlan: [...FULL_READERS, 'board'].includes(u.role) },
  };
}

/** Campi additivi delle attività del presidio (V.8): oggetti collegati e percorso a passi. */
export function assuranceTaskFields(w: World | null, t: { subjectType: string | null; subjectId: string | null; resolvesCondition: string | null; module: string }) {
  if (t.module !== 'assurance' && !['audit_plan', 'audit_engagement', 'audit_finding', 'audit_involvement'].includes(t.subjectType ?? '')) return null;
  const planId = t.subjectType === 'audit_plan' ? t.subjectId : null;
  const findingId = t.subjectType === 'audit_finding' ? t.subjectId : null;
  const engagementId = t.subjectType === 'audit_engagement' ? t.subjectId : t.resolvesCondition?.startsWith('audit_engagement:') ? t.resolvesCondition.slice('audit_engagement:'.length) : null;
  let workflow: ReturnType<typeof engagementWorkflow> | ReturnType<typeof planWorkflow> | null = null;
  if (w && planId) {
    const p = w.plans.find((x) => x.id === planId);
    if (p) workflow = planWorkflow(p);
  } else if (w && engagementId) {
    const e = w.engagements.find((x) => x.id === engagementId);
    if (e) workflow = engagementWorkflow(e);
  }
  return {
    auditPlanId: planId,
    auditEngagementId: engagementId,
    auditFindingId: findingId,
    auditInvolvementId: t.subjectType === 'audit_involvement' ? t.subjectId : null,
    workflow,
    workflowId: workflow?.id ?? null,
    workflowType: workflow?.type ?? null,
    currentStep: workflow?.currentStep ?? null,
    totalSteps: workflow?.totalSteps ?? null,
    stepLabel: workflow ? (workflow.currentStep ? workflow.steps[workflow.currentStep - 1].label : null) : null,
  };
}

export { inArray };
