/**
 * Viste del presidio Fornitori calcolate per chi guarda: elenco con una frase di stato, pagina del fornitore con il
 * «Prossimo passo» (§7.8), verifica, contratto, contestazione, indicatori I-FOR-1…4 (§6) e blocchi additivi per
 * cruscotto e scheda dell'impiego (§4.7).
 */
import { and, eq, inArray, isNull, or, gte } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { aiSystems, tasks, workflowInstances } from '../db/schema.js';
import { actions } from '../db/schema-mvp2.js';
import {
  vendorAssessmentAnswers,
  vendorAssessments,
  vendorContractClauses,
  vendorContracts,
  vendorDocuments,
  vendorDisputes,
  vendorDpas,
  vendorDpaSubprocessors,
  vendorEvents,
  vendorExitPlans,
  vendorOpinions,
  vendorPlanExtensions,
  vendorRemediationPlans,
  vendorSlaMeasurements,
  vendorSlas,
  vendors,
  vendorSystemLinks,
} from '../db/schema-vendors.js';
import { userNames } from '../domain/compliance.js';
import { activeModules } from '../domain/modules.js';
import { missingOf } from '../domain/assignments.js';
import { describeWorkflow } from '../workflow/view.js';
import { loadDefinitionById, tenantModeOf } from '../workflow/engine.js';
import { itDayLong } from '../util/clock.js';
import { addMonths } from '../util/dates.js';
import { hasRole, ownSystemIds, VENDOR_PERMS, type VendorRow } from './access.js';
import { ownTestRoleAllowed, vToday } from './core.js';
import { dpaRequired, dpaWarnings, measurementView } from './contracts.js';
import { monthName, planMaxDueDate, planStatus } from './disputes.js';
import { exitPlanView, renewalDossier } from './renewal.js';
import { endOfDay, servedSystemIds } from './subject.js';
import { ownTestProblems } from '../workflow/conditions/vendors.js';
import { VENDOR_NEXT } from '../domain/task-texts.js';
import {
  CLAUSE_EXPECTED,
  CLAUSE_FAMILIES,
  CLAUSE_LABELS,
  clauseBadge,
  DIMENSION_LABELS,
  isEu,
  KIND_LABELS,
  NON_WAIVABLE,
  OUTCOME_LABELS,
  reliabilityExplanation,
  relevantQuestions,
  ROLE_LABELS,
  SLA_FAMILY_LABELS,
  slaBadge,
  type AssessmentFacts,
} from './rules.js';

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const day = (d: string | null | undefined) => (d ? itDayLong(d) : '');
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const NUM = ['nessuno', 'uno', 'due', 'tre', 'quattro', 'cinque', 'sei', 'sette', 'otto', 'nove', 'dieci'];
const joinIt = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} e ${xs[xs.length - 1]}`);
/** Prima riga del fatto contestato, al più 120 caratteri (con «…» se tagliata); null se manca. */
const shortFact = (f: string | null): string | null => {
  const line = (f ?? '').split(/\r?\n/).map((x) => x.trim()).find(Boolean);
  if (!line) return null;
  const chars = [...line];
  return chars.length > 120 ? `${chars.slice(0, 119).join('')}…` : line;
};
/** Titolo dell'attività con la scadenza, senza ripetere «entro il termine entro il 15 dicembre» (0.9.2). */
export function withDue(title: string, dueDate: string | null | undefined): string {
  if (!dueDate) return title;
  const base = title.replace(/\s+entro il termine(\s+contrattuale)?\s*$/i, '');
  return `${base} entro il ${day(dueDate)}`;
}

/**
 * 0.9.2: stato esplicito della verifica di un impiego servito. `not_started` mai fatta; `in_progress` in istruttoria o
 * pareri; `in_decision` con la decisione aperta; `decided` decisa e valida; `expired` decisa ma scaduta.
 */
export type AssessmentState = 'not_started' | 'in_progress' | 'in_decision' | 'decided' | 'expired';
export const ASSESSMENT_STATE_LABELS: Record<AssessmentState, string> = {
  not_started: 'Da fare',
  in_progress: 'In corso',
  in_decision: 'In decisione',
  decided: 'Decisa e valida',
  expired: 'Scaduta',
};
export function assessmentStateOf(a: typeof vendorAssessments.$inferSelect | null | undefined, openDecision: boolean, t = vToday()): AssessmentState {
  if (!a) return 'not_started';
  if (a.status === 'draft') return 'in_progress';
  if (a.status === 'in_review') return openDecision ? 'in_decision' : 'in_progress';
  if (a.status === 'decided') return a.validUntil && a.validUntil >= t ? 'decided' : 'expired';
  return 'not_started';
}

type Bundle = {
  links: (typeof vendorSystemLinks.$inferSelect)[];
  systems: Map<string, typeof aiSystems.$inferSelect>;
  assessments: (typeof vendorAssessments.$inferSelect)[];
  contracts: (typeof vendorContracts.$inferSelect)[];
  disputes: (typeof vendorDisputes.$inferSelect)[];
  measurements: (typeof vendorSlaMeasurements.$inferSelect)[];
  slas: (typeof vendorSlas.$inferSelect)[];
  clauses: (typeof vendorContractClauses.$inferSelect)[];
  dpas: (typeof vendorDpas.$inferSelect)[];
  exit: typeof vendorExitPlans.$inferSelect | null;
  openTasks: (typeof tasks.$inferSelect)[];
};

async function bundle(db: Executor, tenantId: string, v: VendorRow): Promise<Bundle> {
  const t = vToday();
  const links = await db
    .select()
    .from(vendorSystemLinks)
    .where(and(eq(vendorSystemLinks.tenantId, tenantId), eq(vendorSystemLinks.vendorId, v.id), or(isNull(vendorSystemLinks.validUntil), gte(vendorSystemLinks.validUntil, t))));
  const sysIds = [...new Set(links.map((l) => l.systemId))];
  const assessments = await db.select().from(vendorAssessments).where(and(eq(vendorAssessments.tenantId, tenantId), eq(vendorAssessments.vendorId, v.id)));
  const allSys = [...new Set([...sysIds, ...assessments.map((a) => a.systemId)])];
  const systems = new Map((allSys.length ? await db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, tenantId), inArray(aiSystems.id, allSys))) : []).map((s) => [s.id, s]));
  const contracts = await db.select().from(vendorContracts).where(and(eq(vendorContracts.tenantId, tenantId), eq(vendorContracts.vendorId, v.id)));
  const cIds = contracts.map((c) => c.id);
  const slas = cIds.length ? await db.select().from(vendorSlas).where(and(eq(vendorSlas.tenantId, tenantId), inArray(vendorSlas.contractId, cIds))) : [];
  const measurements = slas.length ? await db.select().from(vendorSlaMeasurements).where(and(eq(vendorSlaMeasurements.tenantId, tenantId), inArray(vendorSlaMeasurements.slaId, slas.map((s) => s.id)))) : [];
  const clauses = cIds.length ? await db.select().from(vendorContractClauses).where(and(eq(vendorContractClauses.tenantId, tenantId), inArray(vendorContractClauses.contractId, cIds))) : [];
  const dpas = cIds.length ? await db.select().from(vendorDpas).where(and(eq(vendorDpas.tenantId, tenantId), inArray(vendorDpas.contractId, cIds))) : [];
  const disputes = await db.select().from(vendorDisputes).where(and(eq(vendorDisputes.tenantId, tenantId), eq(vendorDisputes.vendorId, v.id)));
  const [exit] = await db.select().from(vendorExitPlans).where(and(eq(vendorExitPlans.tenantId, tenantId), eq(vendorExitPlans.vendorId, v.id)));
  const subjectIds = [v.id, ...assessments.map((a) => a.id), ...cIds, ...disputes.map((d) => d.id)];
  const modules = await activeModules(db, tenantId);
  const openTasks = (await db.select().from(tasks).where(and(eq(tasks.tenantId, tenantId), eq(tasks.status, 'open'), inArray(tasks.subjectId, subjectIds)))).filter((x) => modules.has(x.module));
  return { links, systems, assessments, contracts, disputes, measurements, slas, clauses, dpas, exit: exit ?? null, openTasks };
}

const currentAssessment = (b: Bundle, systemId: string) => {
  const t = vToday();
  const rows = b.assessments.filter((a) => a.systemId === systemId && a.status !== 'superseded');
  return rows.find((a) => ['draft', 'in_review'].includes(a.status)) ?? rows.find((a) => a.status === 'decided' && a.validUntil && a.validUntil >= t) ?? rows.find((a) => a.status === 'decided') ?? null;
};
function assessmentStateFor(b: Bundle, systemId: string): AssessmentState {
  const a = currentAssessment(b, systemId);
  return assessmentStateOf(a, !!a && b.openTasks.some((t) => t.subjectId === a.id && t.category === 'vendor_assessment_decision'));
}
const activeContract = (b: Bundle) => b.contracts.filter((c) => c.status === 'active').sort((x, y) => x.renewalReferenceDate.localeCompare(y.renewalReferenceDate))[0] ?? null;

function uncontestedBreaches(b: Bundle) {
  return b.measurements.filter((m) => {
    if (!m.breach || !m.contestDueDate) return false;
    const d = b.disputes.find((x) => x.id === m.disputeId);
    return !d || !d.sentAt;
  });
}

function badges(b: Bundle, needsDpa: boolean): string[] {
  const out: string[] = [];
  const c = activeContract(b);
  const t = vToday();
  if (c && (c.renewalWorkflowId || (c.renewalPrepStart <= t && t <= c.renewalReferenceDate))) out.push('renewal_due');
  if (uncontestedBreaches(b).some((m) => m.contestDueDate! >= t)) out.push('breach_to_contest');
  const served = [...new Set(b.links.map((l) => l.systemId))];
  if (served.some((s) => {
    const a = currentAssessment(b, s);
    return !a || a.status !== 'decided' || !a.validUntil || a.validUntil < t;
  })) out.push('assessment_missing');
  if (needsDpa && !(c && b.dpas.some((d) => d.contractId === c.id))) out.push('dpa_missing');
  if (c && neverExercised(b, c.id).length) out.push('right_never_exercised');
  return out;
}

function neverExercised(b: Bundle, contractId: string): string[] {
  const out: string[] = [];
  for (const f of ['audit_rights', 'exit']) {
    const cl = b.clauses.find((x) => x.contractId === contractId && x.family === f);
    if (!cl || cl.present === 'no' || cl.present === 'unknown') continue;
    const last = f === 'exit' ? b.exit?.lastExportTestAt ?? cl.lastExercisedAt : cl.lastExercisedAt;
    if (!last) out.push(f);
  }
  return out;
}

/** Frase breve per l'elenco (§7.1) dall'attività aperta più urgente del fornitore. */
async function shortNext(db: Executor, tenantId: string, v: VendorRow, b: Bundle, names: Map<string, string>) {
  // prima ciò che fa perdere un diritto (contestazione da inviare), poi le decisioni sulla penale e sul piano, poi per scadenza
  const rank = (t: (typeof b.openTasks)[number]) => (t.subjectType === 'vendor_dispute' && t.stepKey === 'contest' ? 0 : ['penalty_waiver', 'plan_escalation'].includes(t.category) ? 1 : 2);
  const sorted = [...b.openTasks].sort((x, y) => rank(x) - rank(y) || (x.dueDate ?? '9').localeCompare(y.dueDate ?? '9'));
  const top = sorted[0];
  if (!top) {
    const exitIssue = b.exit ? null : 'Piano d’uscita da compilare';
    return { label: exitIssue ?? 'In regola', dueDate: null, actorName: null, taskAssigneeId: null as string | null };
  }
  const who = top.assigneeId ? names.get(top.assigneeId) ?? null : null;
  let label = top.title;
  if (top.subjectType === 'vendor_dispute') {
    const d = b.disputes.find((x) => x.id === top.subjectId);
    const m = d?.slaMeasurementId ? b.measurements.find((x) => x.id === d.slaMeasurementId) : null;
    const s = m ? b.slas.find((x) => x.id === m.slaId) : null;
    if (d && !d.sentAt && m && s) label = `${s.metric} di ${monthName(m.period).split(' ')[0]} sotto soglia secondo ${m.breachBasis === 'own' ? 'la nostra misura' : 'il rendiconto del fornitore'}: contestare entro il ${day(d.contestDeadline)}`;
    else if (top.category === 'penalty_waiver') label = 'Rinuncia alla penale da decidere';
  } else if (top.subjectType === 'contract' && top.category === 'vendor_renewal') {
    const c = b.contracts.find((x) => x.id === top.subjectId);
    label = top.kind === 'decision' ? `Rinnovo da decidere entro il ${day(c?.renewalReferenceDate)}` : `Rinnovo da preparare entro il ${day(c?.renewalPrepDue)}`;
  } else if (top.subjectType === 'vendor_assessment') {
    const a = b.assessments.find((x) => x.id === top.subjectId);
    label = `Verifica per ${b.systems.get(a?.systemId ?? '')?.name ?? 'impiego'}: ${lowerFirst(top.title)}`;
  } else if (top.category === 'vendor_new_use') {
    label = `Verifica l’uso per ${b.systems.get(top.systemId ?? '')?.name ?? 'un impiego'}`;
  }
  return { label, dueDate: top.dueDate, actorName: who, taskAssigneeId: top.assigneeId as string | null };
}

/** Segnale → categorie delle attività che lo risolvono (per `myBadges`). */
const BADGE_TASKS: Record<string, string[]> = {
  renewal_due: ['vendor_renewal'],
  breach_to_contest: ['vendor_dispute', 'penalty_waiver', 'plan_escalation'],
  assessment_missing: ['vendor_assessment', 'vendor_new_use'],
};

export async function vendorListItem(db: Executor, p: Principal, v: VendorRow, names: Map<string, string>) {
  const b = await bundle(db, p.tenantId, v);
  const needsDpa = await dpaRequired(db, p.tenantId, v.id);
  const next = await shortNext(db, p.tenantId, v, b, names);
  const served = [...new Set(b.links.map((l) => l.systemId))];
  const own = p.role === 'system_owner' ? await ownSystemIds(db, p.tenantId, p.userId) : null;
  const myTasks = b.openTasks.filter((t) => t.assigneeId === p.userId);
  const bs = badges(b, needsDpa);
  return {
    id: v.id,
    name: v.name,
    kind: v.kind,
    kindLabel: KIND_LABELS[v.kind] ?? v.kind,
    criticality: v.criticality,
    status: v.status,
    relationshipOwnerId: v.relationshipOwnerId,
    relationshipOwnerName: names.get(v.relationshipOwnerId) ?? null,
    servedSystems: served.map((s) => {
      // 0.9.2: stato della verifica; per il responsabile di un impiego solo sui propri (T-148), altrimenti null
      const visible = !own || own.has(s);
      const st = visible ? assessmentStateFor(b, s) : null;
      return { systemId: s, name: b.systems.get(s)?.name ?? '', assessmentState: st, assessmentStateLabel: st ? ASSESSMENT_STATE_LABELS[st] : null };
    }),
    nextStep: { ...next, isMine: !!next.taskAssigneeId && next.taskAssigneeId === p.userId, taskAssigneeId: undefined },
    statusSentence: `${v.name} · ${next.label}`,
    badges: bs,
    // giro 18 (voce 18): i segnali sono del fornitore, non compiti di chi guarda. `myBadges`: solo quelli che toccano a
    // chi guarda (un'attività aperta sua della stessa natura, o è il referente del rapporto per DPA e diritti mai usati)
    myBadges: bs.filter((k) => {
      const cats = BADGE_TASKS[k];
      if (cats) return myTasks.some((t) => cats.includes(t.category));
      return v.relationshipOwnerId === p.userId;
    }),
    // giro 18 (voce 6): che cosa succede dopo, dal segnale più urgente (prima ciò che fa perdere un diritto)
    whatHappensNext: VENDOR_NEXT[Object.keys(VENDOR_NEXT).find((k) => bs.includes(k)) ?? ''] ?? null,
    hasOpenWork: b.openTasks.length > 0,
    // 0.9.2: «tocca a me» per chi guarda (attività aperte del fornitore assegnate a lui)
    myTurn: myTasks.length > 0,
    myOpenTasks: myTasks.length,
  };
}

// ---------------------------------------------------------------- «Prossimo passo» (§7.8)

type NextStep = { heading: string; sentence: string; primaryAction: { kind: string; label: string; taskId?: string; disputeId?: string; contractId?: string; assessmentId?: string; systemId?: string } | null };

async function assessmentDecisionSentence(db: Executor, tenantId: string, a: typeof vendorAssessments.$inferSelect, vName: string, sName: string) {
  const qs = relevantQuestions(a as unknown as AssessmentFacts);
  const ans = await db.select().from(vendorAssessmentAnswers).where(and(eq(vendorAssessmentAnswers.tenantId, tenantId), eq(vendorAssessmentAnswers.assessmentId, a.id)));
  const withDoc = ans.filter((x) => x.evidenceDocumentId).length;
  const weak = ans.filter((x) => x.evidenceDocumentId && x.reliability === 'B').length;
  const legalMissing = qs.filter((q) => q.legallyDue).some((q) => {
    const x = ans.find((y) => y.questionKey === q.key);
    return !x || x.answer === 'no' || x.answer === 'no_answer';
  });
  const weakText = weak === 0 ? 'nessuna debole' : weak === 1 ? 'una debole (certificazione)' : `${NUM[weak] ?? weak} deboli (certificazioni)`;
  return `${vName} per ${sName}: ${withDoc} risposte su ${qs.length} con prove, ${weakText}. ${legalMissing ? 'Manca un documento dovuto per legge.' : 'Nessun documento dovuto per legge mancante.'}`;
}

export async function vendorNextStep(db: Executor, p: Principal, v: VendorRow, b: Bundle, names: Map<string, string>): Promise<NextStep> {
  const mine = b.openTasks.filter((t) => t.assigneeId === p.userId).sort((x, y) => (x.dueDate ?? '9').localeCompare(y.dueDate ?? '9'));
  const pick = (pred: (t: (typeof mine)[number]) => boolean) => mine.find(pred);
  const contest = pick((t) => t.subjectType === 'vendor_dispute' && t.stepKey === 'contest');
  if (contest) {
    const d = b.disputes.find((x) => x.id === contest.subjectId)!;
    const m = d.slaMeasurementId ? b.measurements.find((x) => x.id === d.slaMeasurementId) : null;
    const s = m ? b.slas.find((x) => x.id === m.slaId) : null;
    const what = m && s ? `La ${lowerFirst(s.metric)} di ${monthName(m.period).split(' ')[0]} di ${v.name} è sotto soglia secondo ${m.breachBasis === 'own' ? 'la nostra misura' : 'il rendiconto del fornitore'}.` : `Il problema con ${v.name} va contestato.`;
    return { heading: 'Tocca a te: contestare', sentence: `${what} Hai tempo fino al ${day(d.contestDeadline)}, poi il diritto rischia di perdersi.`, primaryAction: { kind: 'prepare_dispute', label: 'Prepara la contestazione', disputeId: d.id } };
  }
  const waiver = pick((t) => t.category === 'penalty_waiver');
  if (waiver) {
    const d = b.disputes.find((x) => x.id === waiver.subjectId);
    const m = d?.slaMeasurementId ? b.measurements.find((x) => x.id === d.slaMeasurementId) : null;
    return {
      heading: 'Rinuncia alla penale da decidere',
      sentence: `${names.get(d?.penaltyWaiverRequestedBy ?? '') ?? 'Chi gestisce il rapporto'} propone di non applicare la penale${m ? ` di ${monthName(m.period).split(' ')[0]}` : ''}. Serve una tua decisione motivata.`,
      primaryAction: { kind: 'decide', label: 'Decidi', taskId: waiver.id },
    };
  }
  const escal = pick((t) => t.category === 'plan_escalation');
  if (escal) return { heading: 'Escalation del piano di rientro', sentence: `${v.name} non ha rispettato il piano di rientro: decidi se proseguire o avviare l’uscita.`, primaryAction: { kind: 'decide', label: 'Decidi', taskId: escal.id } };
  const assessDecision = pick((t) => t.category === 'vendor_assessment_decision');
  if (assessDecision) {
    const a = b.assessments.find((x) => x.id === assessDecision.subjectId)!;
    return { heading: 'Tocca a te: decidere', sentence: await assessmentDecisionSentence(db, p.tenantId, a, v.name, b.systems.get(a.systemId)?.name ?? ''), primaryAction: { kind: 'open_decision', label: 'Apri la decisione', taskId: assessDecision.id, assessmentId: a.id } };
  }
  const renewalDecision = pick((t) => t.category === 'vendor_renewal' && t.kind === 'decision');
  if (renewalDecision) {
    const c = b.contracts.find((x) => x.id === renewalDecision.subjectId);
    const absent = NON_WAIVABLE.filter((r) => c?.renewalProposal?.nonWaivable?.[r.key] !== 'present').length;
    const tail = absent === 0 ? 'i cinque requisiti non cedibili sono nella proposta.' : absent === 1 ? 'un requisito non cedibile assente dalla proposta.' : `${NUM[absent]} requisiti non cedibili assenti dalla proposta.`;
    return { heading: `Rinnovo con ${v.name} da decidere`, sentence: `Fascicolo pronto; ${tail}`, primaryAction: { kind: 'open_decision', label: 'Apri la decisione', taskId: renewalDecision.id, contractId: c?.id } };
  }
  const opinion = pick((t) => t.category === 'opinion');
  if (opinion) {
    if (opinion.subjectType === 'vendor_assessment') {
      const a = b.assessments.find((x) => x.id === opinion.subjectId)!;
      return { heading: 'Tocca a te: dare un parere', sentence: `Verifica di ${v.name} per ${b.systems.get(a.systemId)?.name ?? 'un impiego'}: servono le tue osservazioni entro il ${day(opinion.dueDate)}.`, primaryAction: { kind: 'give_opinion', label: 'Dai il parere', assessmentId: a.id, taskId: opinion.id } };
    }
    return { heading: 'Tocca a te: dare un parere', sentence: `Rinnovo con ${v.name}: servono le tue osservazioni entro il ${day(opinion.dueDate)}.`, primaryAction: { kind: 'give_opinion', label: 'Dai il parere', contractId: opinion.subjectId ?? undefined, taskId: opinion.id } };
  }
  const dossier = pick((t) => t.category === 'vendor_renewal' && t.kind === 'action');
  if (dossier) {
    const c = b.contracts.find((x) => x.id === dossier.subjectId)!;
    const dos = await renewalDossier(db, p, c, v);
    const miss = dos.missing.length ? ` Mancano: ${joinIt(dos.missing)}.` : ' Il fascicolo è completo: invialo per i pareri.';
    return { heading: 'Tocca a te: fascicolo del rinnovo', sentence: `Entro il ${day(c.renewalPrepDue)}.${miss}`, primaryAction: { kind: 'open_renewal', label: 'Apri il fascicolo', contractId: c.id, taskId: dossier.id } };
  }
  const newUse = pick((t) => t.category === 'vendor_new_use');
  if (newUse) {
    const s = b.systems.get(newUse.systemId ?? '');
    return { heading: 'Verifica il nuovo uso', sentence: `${s?.name ?? 'Un impiego'} usa ${v.name}: la verifica fatta per altri usi non vale per questo.`, primaryAction: { kind: 'start_assessment', label: 'Avvia la verifica', systemId: newUse.systemId ?? undefined } };
  }
  const anyMine = mine[0];
  if (anyMine) {
    const action =
      anyMine.subjectType === 'vendor_dispute'
        ? { kind: 'open_dispute', label: 'Apri la contestazione', disputeId: anyMine.subjectId ?? undefined }
        : anyMine.subjectType === 'vendor_assessment'
          ? { kind: 'open_assessment', label: 'Apri la verifica', assessmentId: anyMine.subjectId ?? undefined }
          : { kind: 'open_task', label: 'Apri l’attività', taskId: anyMine.id };
    return { heading: 'Tocca a te', sentence: `${withDue(anyMine.title, anyMine.dueDate)}.`, primaryAction: action };
  }
  // responsabile di un impiego servito, con rinnovo in preparazione
  if (p.role === 'system_owner') {
    const own = await ownSystemIds(db, p.tenantId, p.userId);
    const c = activeContract(b);
    if (b.links.some((l) => own.has(l.systemId)) && c?.renewalWorkflowId) {
      return { heading: `Il tuo sistema dipende da ${v.name}`, sentence: 'Rinnovo in preparazione: ti verrà chiesto un parere.', primaryAction: null };
    }
  }
  const others = [...b.openTasks].sort((x, y) => (x.dueDate ?? '9').localeCompare(y.dueDate ?? '9'))[0];
  if (others) {
    // T-194: persona disattivata e nessuno al suo posto → «manca chi può farlo», con che cosa serve
    const m = missingOf(others.facts as { label: string; value: string; raw?: string }[] | null);
    if (m) return { heading: 'Manca chi può farlo', sentence: `«${others.title}»: ${m.value}.`, primaryAction: null };
    const who = others.assigneeId ? names.get(others.assigneeId) ?? 'un’altra persona' : 'una persona da assegnare';
    return { heading: `In attesa di ${who}`, sentence: `${withDue(others.title, others.dueDate)}.`, primaryAction: null };
  }
  // nessuna azione: livelli degli ultimi 6 mesi e prossimo riesame del piano d'uscita
  const recent = b.measurements.filter((m) => m.ownValue !== null).sort((x, y) => y.period.localeCompare(x.period)).slice(0, 6);
  const levels = recent.length === 0 ? 'Nessuna nostra misura registrata sui livelli.' : recent.some((m) => m.breach) ? 'Ci sono violazioni recenti già contestate.' : `Livelli rispettati negli ultimi ${recent.length === 6 ? '6 mesi' : `${recent.length} mesi misurati`} secondo le nostre misure.`;
  const review = b.exit ? `Prossimo riesame del piano d’uscita: ${monthName(addMonths(b.exit.reviewedAt, 12).slice(0, 7))}.` : 'Piano d’uscita da compilare.';
  return { heading: 'In regola', sentence: `${levels} ${review}`, primaryAction: null };
}

// ---------------------------------------------------------------- pagina del fornitore

export function slaView(s: typeof vendorSlas.$inferSelect, ms: (typeof vendorSlaMeasurements.$inferSelect)[]) {
  const last = ms.filter((m) => m.slaId === s.id).sort((a, b) => b.period.localeCompare(a.period))[0] ?? null;
  return {
    id: s.id,
    contractId: s.contractId,
    systemId: s.systemId,
    family: s.family,
    familyLabel: SLA_FAMILY_LABELS[s.family] ?? s.family,
    metric: s.metric,
    definition: s.definition,
    threshold: s.threshold,
    method: s.method,
    sourceType: s.sourceType,
    window: s.window,
    exclusions: s.exclusions,
    consequence: s.consequence,
    contestDeadlineDays: s.contestDeadlineDays,
    decadenceDays: s.decadenceDays,
    decadenceNote: s.decadenceDays !== null ? 'Termine di decadenza: da verificare con un legale (art. 1667 c.c.)' : null,
    usable: s.usable,
    active: s.active,
    badge: slaBadge(s),
    lastMeasurement: last ? measurementView(last) : null,
  };
}

function groupSlas(list: ReturnType<typeof slaView>[]) {
  const warnings: string[] = [];
  const g = { technical: list.filter((s) => s.family === 'technical'), outcomeQuality: list.filter((s) => s.family === 'outcome_quality'), contractualObligation: list.filter((s) => s.family === 'contractual_obligation') };
  if (!g.outcomeQuality.length) warnings.push('Nessun livello sulla qualità degli esiti: se le risposte peggiorano non avete strumenti');
  if (!g.technical.length) warnings.push('Nessun livello tecnico (disponibilità, tempi di risposta)');
  if (!g.contractualObligation.length) warnings.push('Nessun livello sugli adempimenti del fornitore (preavvisi, notifiche)');
  return { ...g, warnings };
}

export async function clausesView(db: Executor, tenantId: string, contractId: string, exit: typeof vendorExitPlans.$inferSelect | null) {
  const rows = await db.select().from(vendorContractClauses).where(and(eq(vendorContractClauses.tenantId, tenantId), eq(vendorContractClauses.contractId, contractId)));
  const mode = await tenantModeOf(db, tenantId);
  const fams = CLAUSE_FAMILIES.filter((f) => f !== 'liability_insurance' || mode === 'enterprise');
  return fams.map((f) => {
    const r = rows.find((x) => x.family === f);
    const lastEx = f === 'exit' ? exit?.lastExportTestAt ?? r?.lastExercisedAt ?? null : r?.lastExercisedAt ?? null;
    const never = (f === 'audit_rights' || f === 'exit') && !!r && r.present !== 'no' && r.present !== 'unknown' && !lastEx;
    return {
      family: f,
      label: CLAUSE_LABELS[f],
      expectedNumbers: CLAUSE_EXPECTED[f],
      recorded: !!r,
      present: r?.present ?? 'unknown',
      numericTerms: r?.numericTerms ?? null,
      articleRef: r?.articleRef ?? null,
      enforceable: r?.enforceable ?? false,
      enforceableProposed: r?.enforceableProposed ?? false,
      enforceableRationale: r?.enforceableRationale ?? null,
      lastExercisedAt: lastEx,
      neverExercised: never,
      badge: clauseBadge({ present: r?.present ?? 'unknown', enforceable: r?.enforceable ?? false }),
      badges: [clauseBadge({ present: r?.present ?? 'unknown', enforceable: r?.enforceable ?? false }).label, ...(never ? ['Mai esercitato'] : [])],
      note: r?.note ?? null,
    };
  });
}

export async function dpaView(db: Executor, tenantId: string, contractId: string) {
  const [d] = await db.select().from(vendorDpas).where(and(eq(vendorDpas.tenantId, tenantId), eq(vendorDpas.contractId, contractId)));
  if (!d) return null;
  const subs = await db.select().from(vendorDpaSubprocessors).where(and(eq(vendorDpaSubprocessors.tenantId, tenantId), eq(vendorDpaSubprocessors.dpaId, d.id), eq(vendorDpaSubprocessors.active, true)));
  return {
    id: d.id,
    contractId: d.contractId,
    signedAt: d.signedAt,
    documentId: d.documentId,
    art28Items: d.art28Items,
    noTrainingOnOurData: d.noTrainingOnOurData,
    breachNoticeHours: d.breachNoticeHours,
    subprocessorNoticeDays: d.subprocessorNoticeDays,
    objectionRight: d.objectionRight,
    transfers: d.transfers,
    subprocessors: subs.map((s) => ({ id: s.id, name: s.name, service: s.service, country: s.country, notifiedAt: s.notifiedAt })),
    warnings: dpaWarnings(d),
  };
}

export async function vendorDetail(db: Executor, p: Principal, v: VendorRow) {
  const names = await userNames(db, p.tenantId);
  const b = await bundle(db, p.tenantId, v);
  const needsDpa = await dpaRequired(db, p.tenantId, v.id);
  const own = p.role === 'system_owner' ? await ownSystemIds(db, p.tenantId, p.userId) : null;
  const systems = b.links.map((l) => {
    const a = currentAssessment(b, l.systemId);
    const visible = !own || own.has(l.systemId);
    const st = visible ? assessmentStateFor(b, l.systemId) : null;
    return {
      linkId: l.id,
      systemId: l.systemId,
      systemName: b.systems.get(l.systemId)?.name ?? '',
      role: l.role,
      roleLabel: ROLE_LABELS[l.role] ?? l.role,
      solutionName: l.solutionName,
      solutionVersion: l.solutionVersion,
      validFrom: l.validFrom,
      assessment: a && (!own || own.has(l.systemId)) ? { id: a.id, outcome: a.outcome, outcomeLabel: a.outcome ? OUTCOME_LABELS[a.outcome] : 'Da fare', validUntil: a.validUntil, status: a.status } : null,
      // T-148: l'esito della verifica di un impiego altrui non si deduce dall'etichetta
      // 0.9.2: l'etichetta segue lo stato (in corso, in decisione, scaduta); esito solo per verifica decisa e valida
      assessmentLabel: !st ? 'Da fare' : st === 'decided' && a?.outcome ? OUTCOME_LABELS[a.outcome] : ASSESSMENT_STATE_LABELS[st],
      // 0.9.2: stato esplicito; null per gli impieghi non propri del responsabile (T-148)
      assessmentState: st,
      assessmentStateLabel: st ? ASSESSMENT_STATE_LABELS[st] : null,
    };
  });
  const c = activeContract(b);
  const dpa = c ? await dpaView(db, p.tenantId, c.id) : null;
  const slaList = b.slas.filter((s) => s.active && (!c || s.contractId === c.id)).map((s) => slaView(s, b.measurements));
  const openDisputes = b.disputes.filter((d) => !['closed', 'escalated'].includes(d.status));
  const events = (await db.select().from(vendorEvents).where(and(eq(vendorEvents.tenantId, p.tenantId), eq(vendorEvents.vendorId, v.id)))).filter((e) => !own || (e.systemId !== null && own.has(e.systemId)));
  const evDocIds = [...new Set(events.flatMap((e) => e.documentIds ?? []))];
  const evDocs = new Map((evDocIds.length ? await db.select().from(vendorDocuments).where(and(eq(vendorDocuments.tenantId, p.tenantId), inArray(vendorDocuments.id, evDocIds))) : []).map((d) => [d.id, d]));
  return {
    id: v.id,
    name: v.name,
    legalName: v.legalName,
    vatCode: v.vatCode,
    country: v.country,
    isEu: isEu(v.country),
    kind: v.kind,
    kindLabel: KIND_LABELS[v.kind] ?? v.kind,
    status: v.status,
    note: v.note,
    relationshipOwnerId: v.relationshipOwnerId,
    relationshipOwnerName: names.get(v.relationshipOwnerId) ?? null,
    criticality: { value: v.criticality, proposed: v.criticalityProposed, rationale: v.criticalityRationale, toReconfirm: v.criticality !== v.criticalityProposed && !v.criticalityRationale },
    systems,
    contracts: b.contracts.map((x) => ({
      id: x.id,
      title: x.title,
      status: x.status,
      startDate: x.startDate,
      endDate: x.endDate,
      noticeDeadline: x.noticeDeadline,
      renewalReferenceDate: x.renewalReferenceDate,
      renewalPrepStart: x.renewalPrepStart,
      renewalPrepDue: x.renewalPrepDue,
      renewalWorkflowId: x.renewalWorkflowId,
      clausesSummary: Object.fromEntries(
        ['enforceable', 'no_numbers', 'missing', 'unknown'].map((k) => [k, b.clauses.filter((cl) => cl.contractId === x.id && clauseBadge(cl).code === k).length]),
      ),
    })),
    clauses: c ? await clausesView(db, p.tenantId, c.id, b.exit) : [],
    dpa: dpa ? { status: 'present', warnings: dpa.warnings, signedAt: dpa.signedAt, id: dpa.id } : needsDpa ? { status: 'missing', warnings: ['Un impiego servito tratta dati personali tramite il fornitore: serve l’accordo sul trattamento dei dati (GDPR art. 28)'] } : null,
    dpaRequired: needsDpa,
    slas: groupSlas(slaList),
    // audit-0.10.2: descrizione breve (prima riga del fatto contestato, al più 120 caratteri) per riconoscerla in elenco
    openDisputes: openDisputes.map((d) => {
      // giro 18 (voce 10): che cosa si contesta, in parole semplici (metrica e periodo della misura sotto soglia)
      const m = d.slaMeasurementId ? b.measurements.find((x) => x.id === d.slaMeasurementId) : null;
      const sl = m ? b.slas.find((x) => x.id === m.slaId) : null;
      const description = m && sl ? `${sl.metric} di ${monthName(m.period)} sotto soglia secondo ${m.breachBasis === 'own' ? 'la nostra misura' : 'il rendiconto del fornitore'}` : shortFact(d.fact);
      return { id: d.id, code: d.code, status: d.status, summary: shortFact(d.fact), description, metric: sl?.metric ?? null, period: m?.period ?? null, periodLabel: m ? monthName(m.period) : null, contestDeadline: d.contestDeadline, sentAt: iso(d.sentAt), sentLate: d.sentLate };
    }),
    closedDisputes: b.disputes.filter((d) => ['closed', 'escalated'].includes(d.status)).map((d) => ({ id: d.id, code: d.code, status: d.status, outcomeNote: d.outcomeNote })),
    // T-148: il responsabile di un impiego vede solo i problemi dei propri impieghi (il testo può contenere dati personali)
    events: events
      .sort((x, y) => y.occurredAt.getTime() - x.occurredAt.getTime())
      .map((e) => ({
        id: e.id,
        systemId: e.systemId,
        systemName: e.systemId ? b.systems.get(e.systemId)?.name ?? null : null,
        occurredAt: iso(e.occurredAt),
        what: e.what,
        changeWithoutNotice: e.changeWithoutNotice,
        personalDataInvolved: e.personalDataInvolved,
        promotedIncidentId: e.promotedIncidentId,
        relevantChangeWorkflowId: e.relevantChangeWorkflowId,
        contestDueDate: e.contestDueDate,
        followUp: e.followUp,
        // 0.9.2: allegati (download con GET /vendor-documents/:id/file)
        documents: (e.documentIds ?? []).map((id) => evDocs.get(id)).filter((d): d is NonNullable<typeof d> => !!d).map((d) => ({ id: d.id, title: d.title, kind: d.kind, provenance: d.provenance })),
      })),
    exitPlan: b.exit ? exitPlanView(b.exit) : null,
    badges: badges(b, needsDpa),
    nextStep: await vendorNextStep(db, p, v, b, names),
    permissions: {
      canManage: hasRole(p, VENDOR_PERMS.manage),
      canDispute: hasRole(p, VENDOR_PERMS.dispute),
      canMeasure: hasRole(p, VENDOR_PERMS.measure),
      // 0.9.3: «usa come prova» del DPA (stesso ruolo richiesto da POST /contracts/:id/dpa/use-as-evidence, DPA presente)
      canUseDpaAsEvidence: hasRole(p, VENDOR_PERMS.useDpaAsEvidence) && !!dpa,
      // 0.9.3: scaricare i file dei documenti (GET /vendor-documents/:id/file: tutti tranne il board)
      canDownloadFiles: p.role !== 'board',
    },
  };
}

// ---------------------------------------------------------------- verifica

export async function assessmentDetail(db: Executor, p: Principal, a: typeof vendorAssessments.$inferSelect, v: VendorRow) {
  const names = await userNames(db, p.tenantId);
  const [s] = await db.select().from(aiSystems).where(and(eq(aiSystems.tenantId, p.tenantId), eq(aiSystems.id, a.systemId)));
  const qs = relevantQuestions(a as unknown as AssessmentFacts);
  const ans = await db.select().from(vendorAssessmentAnswers).where(and(eq(vendorAssessmentAnswers.tenantId, p.tenantId), eq(vendorAssessmentAnswers.assessmentId, a.id)));
  const docIds = ans.map((x) => x.evidenceDocumentId).filter((x): x is string => !!x);
  const docs = new Map((docIds.length ? await db.select().from(vendorDocuments).where(and(eq(vendorDocuments.tenantId, p.tenantId), inArray(vendorDocuments.id, docIds))) : []).map((d) => [d.id, d]));
  const questions = qs.map((q) => {
    const x = ans.find((y) => y.questionKey === q.key);
    const doc = x?.evidenceDocumentId ? docs.get(x.evidenceDocumentId) ?? null : null;
    return {
      key: q.key,
      text: q.text,
      dimension: q.dimension,
      dimensionLabel: DIMENSION_LABELS[q.dimension],
      legallyDue: q.legallyDue,
      note: q.note,
      answer: x?.answer ?? null,
      reliability: x?.reliability ?? null,
      reliabilityProposed: x?.reliabilityProposed ?? 'D',
      reliabilityExplanation: x ? reliabilityExplanation(x.reliability, doc) : 'D – nessun documento',
      reliabilityRationale: x?.reliabilityRationale ?? null,
      evidence: doc ? { documentId: doc.id, title: doc.title, kind: doc.kind, provenance: doc.provenance } : null,
      answerNote: x?.note ?? null,
      answeredByName: x ? names.get(x.answeredBy) ?? null : null,
    };
  });
  const answered = questions.filter((q) => q.answer).length;
  const opinions = await db.select().from(vendorOpinions).where(and(eq(vendorOpinions.tenantId, p.tenantId), eq(vendorOpinions.subjectType, 'vendor_assessment'), eq(vendorOpinions.subjectId, a.id)));
  const [inst] = a.workflowInstanceId ? await db.select().from(workflowInstances).where(and(eq(workflowInstances.tenantId, p.tenantId), eq(workflowInstances.id, a.workflowInstanceId))) : [];
  const wf = inst ? await describeWorkflow(db, p.tenantId, inst, p.userId) : null;
  const [link] = await db.select().from(vendorSystemLinks).where(and(eq(vendorSystemLinks.tenantId, p.tenantId), eq(vendorSystemLinks.vendorId, v.id), eq(vendorSystemLinks.systemId, a.systemId), isNull(vendorSystemLinks.validUntil)));
  const ownTestRequired = a.affectsPersons || a.highRisk;
  const myTasks = await db.select().from(tasks).where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.subjectType, 'vendor_assessment'), eq(tasks.subjectId, a.id), eq(tasks.status, 'open')));
  const mine = myTasks.find((t) => t.assigneeId === p.userId);
  let nextStep: NextStep;
  if (mine?.category === 'vendor_assessment_decision') nextStep = { heading: 'Tocca a te: decidere', sentence: await assessmentDecisionSentence(db, p.tenantId, a, v.name, s?.name ?? ''), primaryAction: { kind: 'open_decision', label: 'Decidi', taskId: mine.id } };
  else if (mine?.category === 'opinion') nextStep = { heading: 'Tocca a te: dare un parere', sentence: `Verifica di ${v.name} per ${s?.name ?? 'un impiego'}: servono le tue osservazioni entro il ${day(mine.dueDate)}.`, primaryAction: { kind: 'give_opinion', label: 'Dai il parere', taskId: mine.id, assessmentId: a.id } };
  else if (mine) nextStep = { heading: 'Tocca a te: raccogli le risposte', sentence: `${answered} domande con risposta su ${qs.length}. Quando hai finito, invia per i pareri.`, primaryAction: { kind: 'complete_task', label: 'Invia per i pareri', taskId: mine.id } };
  else if (myTasks[0] && missingOf(myTasks[0].facts as { label: string; value: string; raw?: string }[] | null)) nextStep = { heading: 'Manca chi può farlo', sentence: `«${myTasks[0].title}»: ${missingOf(myTasks[0].facts as { label: string; value: string; raw?: string }[] | null)!.value}.`, primaryAction: null };
  else if (myTasks[0]) nextStep = { heading: `In attesa di ${names.get(myTasks[0].assigneeId ?? '') ?? 'una persona da assegnare'}`, sentence: `${withDue(myTasks[0].title, myTasks[0].dueDate)}.`, primaryAction: null };
  else nextStep = { heading: a.outcome ? OUTCOME_LABELS[a.outcome] : 'Verifica chiusa', sentence: a.validUntil ? `Vale fino al ${day(a.validUntil)} ${a.validUntil.slice(0, 4)}.` : 'Nessuna attività aperta.', primaryAction: null };
  return {
    id: a.id,
    vendorId: v.id,
    vendorName: v.name,
    systemId: a.systemId,
    systemName: s?.name ?? '',
    solutionName: a.solutionName,
    solutionVersion: a.solutionVersion,
    phase: a.phase,
    status: a.status,
    facts: { affectsPersons: a.affectsPersons, highRisk: a.highRisk, highRiskInForce: a.highRiskInForce, personalData: a.personalData, producesThirdPartyContent: a.producesThirdPartyContent, vendorExtraEu: a.vendorExtraEu, modelIsGpai: a.modelIsGpai },
    questionnaireVersion: a.questionnaireVersion,
    sentence: `Verifica di ${v.name} per ${s?.name ?? 'un impiego'} · ${qs.length} domande · ${answered} con risposta`,
    questions,
    dimensionResults: Object.entries(a.dimensionResults ?? {}).map(([k, x]) => ({ key: k, label: DIMENSION_LABELS[k] ?? k, value: x.value, computed: x.computed, rationale: x.rationale ?? null })),
    ownTest: a.ownTest,
    ownTestRequired,
    ownTestProblems: ownTestRequired || a.ownTest ? ownTestProblems(a.ownTest) : [],
    versionWarning: a.ownTest?.versionTested && link && a.ownTest.versionTested !== link.solutionVersion ? 'La versione provata non è quella in uso' : null,
    verifiabilityLevel: a.verifiabilityLevel,
    outcome: a.outcome,
    outcomeLabel: a.outcome ? OUTCOME_LABELS[a.outcome] : null,
    allowedUses: a.allowedUses,
    assessorId: a.assessorId,
    assessorName: names.get(a.assessorId) ?? null,
    decisionId: a.decisionId,
    decidedAt: iso(a.decidedAt),
    validUntil: a.validUntil,
    opinions: opinions.map((o) => ({ id: o.id, role: o.role, isDpo: o.isDpo, outcome: o.outcome, text: o.text, authorName: names.get(o.authorId) ?? null, createdAt: iso(o.createdAt) })),
    workflow: wf,
    nextStep,
    // 0.9.3: permessi per chi guarda, con le regole che il server applica alle azioni
    permissions: {
      // prova su nostri casi (criteri, blocco, risultati): chi istruisce, il valutatore o il responsabile dell'impiego, verifica non decisa
      canRunOwnTest: !['decided', 'superseded'].includes(a.status) && (await ownTestRoleAllowed(db, p, a)),
      canDownloadFiles: p.role !== 'board',
    },
  };
}

// ---------------------------------------------------------------- contratto

export async function contractDetail(db: Executor, p: Principal, c: typeof vendorContracts.$inferSelect, v: VendorRow) {
  const [exit] = await db.select().from(vendorExitPlans).where(and(eq(vendorExitPlans.tenantId, p.tenantId), eq(vendorExitPlans.vendorId, v.id)));
  const slas = await db.select().from(vendorSlas).where(and(eq(vendorSlas.tenantId, p.tenantId), eq(vendorSlas.contractId, c.id)));
  const ms = slas.length ? await db.select().from(vendorSlaMeasurements).where(and(eq(vendorSlaMeasurements.tenantId, p.tenantId), inArray(vendorSlaMeasurements.slaId, slas.map((s) => s.id)))) : [];
  const [inst] = c.renewalWorkflowId ? await db.select().from(workflowInstances).where(and(eq(workflowInstances.tenantId, p.tenantId), eq(workflowInstances.id, c.renewalWorkflowId))) : [];
  return {
    id: c.id,
    vendorId: v.id,
    vendorName: v.name,
    title: c.title,
    reference: c.reference,
    startDate: c.startDate,
    endDate: c.endDate,
    noticeDeadline: c.noticeDeadline,
    autoRenew: c.autoRenew,
    renewalReferenceDate: c.renewalReferenceDate,
    renewalPrepStart: c.renewalPrepStart,
    renewalPrepDue: c.renewalPrepDue,
    status: c.status,
    documentId: c.documentId,
    clauses: await clausesView(db, p.tenantId, c.id, exit ?? null),
    dpa: await dpaView(db, p.tenantId, c.id),
    dpaRequired: await dpaRequired(db, p.tenantId, v.id),
    slas: groupSlas(slas.filter((s) => s.active).map((s) => slaView(s, ms))),
    measurements: ms.sort((a, b) => b.period.localeCompare(a.period)).map(measurementView),
    // 0.9.3: permessi per chi guarda (stesse regole del server)
    permissions: {
      canManage: hasRole(p, VENDOR_PERMS.manage),
      canUseDpaAsEvidence: hasRole(p, VENDOR_PERMS.useDpaAsEvidence) && !!(await dpaView(db, p.tenantId, c.id)),
      canDownloadFiles: p.role !== 'board',
    },
    renewal: { workflowId: c.renewalWorkflowId, workflowStatus: inst?.status ?? null, sentence: `Il contratto con ${v.name} scade il ${day(c.endDate)} ${c.endDate.slice(0, 4)}. Il fascicolo va completato entro il ${day(c.renewalPrepDue)} ${c.renewalPrepDue.slice(0, 4)}; la decisione entro il ${day(c.renewalReferenceDate)} ${c.renewalReferenceDate.slice(0, 4)}.` },
  };
}

// ---------------------------------------------------------------- contestazione

export async function disputeDetail(db: Executor, p: Principal, d: typeof vendorDisputes.$inferSelect, v: VendorRow) {
  const names = await userNames(db, p.tenantId);
  const docs = d.evidenceDocumentIds.length ? await db.select().from(vendorDocuments).where(and(eq(vendorDocuments.tenantId, p.tenantId), inArray(vendorDocuments.id, d.evidenceDocumentIds))) : [];
  const [c] = await db.select().from(vendorContracts).where(and(eq(vendorContracts.tenantId, p.tenantId), eq(vendorContracts.id, d.contractId)));
  const [plan] = await db.select().from(vendorRemediationPlans).where(and(eq(vendorRemediationPlans.tenantId, p.tenantId), eq(vendorRemediationPlans.disputeId, d.id)));
  const ext = plan ? await db.select().from(vendorPlanExtensions).where(and(eq(vendorPlanExtensions.tenantId, p.tenantId), eq(vendorPlanExtensions.planId, plan.id))) : [];
  const acts = await db.select().from(actions).where(and(eq(actions.tenantId, p.tenantId), eq(actions.originType, 'vendor_dispute'), eq(actions.originId, d.id)));
  const [m] = d.slaMeasurementId ? await db.select().from(vendorSlaMeasurements).where(and(eq(vendorSlaMeasurements.tenantId, p.tenantId), eq(vendorSlaMeasurements.id, d.slaMeasurementId))) : [];
  const [inst] = d.workflowInstanceId ? await db.select().from(workflowInstances).where(and(eq(workflowInstances.tenantId, p.tenantId), eq(workflowInstances.id, d.workflowInstanceId))) : [];
  const wf = inst ? await describeWorkflow(db, p.tenantId, inst, p.userId) : null;
  const t = vToday();
  const daysLeft = Math.round((new Date(`${d.contestDeadline}T00:00:00Z`).getTime() - new Date(`${t}T00:00:00Z`).getTime()) / 86_400_000);
  const open = await db.select().from(tasks).where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.subjectType, 'vendor_dispute'), eq(tasks.subjectId, d.id), eq(tasks.status, 'open')));
  const mine = open.find((x) => x.assigneeId === p.userId);
  let nextStep: NextStep;
  if (mine?.stepKey === 'contest') nextStep = { heading: 'Tocca a te: contestare', sentence: `Hai tempo fino al ${day(d.contestDeadline)}, poi il diritto rischia di perdersi. Compila l’effetto e le richieste: fatto, prove e clausola sono già precompilati dove possibile.`, primaryAction: { kind: 'copy_letter', label: 'Copia il testo da inviare', disputeId: d.id } };
  else if (mine?.category === 'penalty_waiver') nextStep = { heading: 'Rinuncia alla penale da decidere', sentence: `${names.get(d.penaltyWaiverRequestedBy ?? '') ?? 'Chi gestisce il rapporto'} propone di non applicare la penale${m ? ` di ${monthName(m.period).split(' ')[0]}` : ''}. Serve una tua decisione motivata.`, primaryAction: { kind: 'decide', label: 'Decidi', taskId: mine.id } };
  else if (mine) nextStep = { heading: 'Tocca a te', sentence: `${withDue(mine.title, mine.dueDate)}.`, primaryAction: { kind: mine.kind === 'decision' ? 'decide' : 'open_task', label: mine.kind === 'decision' ? 'Decidi' : 'Apri l’attività', taskId: mine.id } };
  else if (open[0] && missingOf(open[0].facts as { label: string; value: string; raw?: string }[] | null)) nextStep = { heading: 'Manca chi può farlo', sentence: `«${open[0].title}»: ${missingOf(open[0].facts as { label: string; value: string; raw?: string }[] | null)!.value}.`, primaryAction: null };
  else if (open[0]) nextStep = { heading: `In attesa di ${names.get(open[0].assigneeId ?? '') ?? 'una persona da assegnare'}`, sentence: `${withDue(open[0].title, open[0].dueDate)}.`, primaryAction: null };
  else nextStep = { heading: d.status === 'closed' ? 'Contestazione chiusa' : d.status === 'escalated' ? 'Uscita dal fornitore avviata' : 'Nessuna attività aperta', sentence: d.outcomeNote ?? '', primaryAction: null };
  // 0.9.2: permessi per chi guarda, con le stesse regole che il server applica alle azioni (default-deny)
  const stepKey = inst && inst.status === 'active' ? (await loadDefinitionById(db, p.tenantId, inst.definitionId)).steps[inst.currentStepIndex]?.key ?? null : null;
  const disputer = hasRole(p, VENDOR_PERMS.dispute);
  const closed = ['closed', 'escalated'].includes(d.status);
  const penaltyProvided = d.requests.includes('penalty') || (d.penaltyAmount !== null && Number(d.penaltyAmount) > 0);
  // T-205: con una rinuncia in attesa resta possibile solo l'atto che protegge (applicare la penale); decaduta = respinta
  const waiverPending = d.penaltyWaiverStatus === 'pending';
  const penaltyOpen = !!d.sentAt && !closed && (!d.penaltyDecision || (d.penaltyDecision === 'waived' && ['rejected', 'lapsed', 'pending'].includes(d.penaltyWaiverStatus ?? '')));
  const canDecidePenalty = disputer && penaltyOpen;
  const permissions = {
    canEdit: disputer && !d.sentAt,
    canSend: disputer && !d.sentAt && stepKey === 'contest',
    canReadLetter: p.role !== 'board',
    canRecordReply: disputer && !!d.sentAt && !d.vendorReplyAt,
    canDecidePenalty,
    penaltyOptions: canDecidePenalty ? (waiverPending ? ['applied'] : (['applied', 'waived', ...(penaltyProvided ? [] : ['not_provided'])] as string[])) : [],
    canOpenPlan: disputer && !!d.sentAt && !closed && d.requests.includes('remediation_plan') && !plan,
    canEditPlan: disputer && !!plan && !plan.closedAt,
    canExtendPlan: disputer && !!plan && !plan.closedAt,
    canUploadDocuments: hasRole(p, ['caio', 'procurement', 'security', 'compliance']) || p.role === 'system_owner',
    // 0.9.3
    canDownloadFiles: p.role !== 'board',
  };
  return {
    id: d.id,
    code: d.code,
    vendorId: v.id,
    vendorName: v.name,
    contractId: d.contractId,
    contractTitle: c?.title ?? '',
    slaMeasurementId: d.slaMeasurementId,
    measurement: m ? measurementView(m) : null,
    vendorEventId: d.vendorEventId,
    fact: d.fact,
    evidenceDocuments: docs.map((x) => ({ id: x.id, title: x.title, provenance: x.provenance, kind: x.kind })),
    clauseRef: d.clauseRef,
    effect: d.effect,
    requests: d.requests,
    requestDueDate: d.requestDueDate,
    penaltyAmount: d.penaltyAmount === null ? null : Number(d.penaltyAmount),
    contestDeadline: d.contestDeadline,
    daysLeft,
    countdownLabel: d.sentAt ? null : daysLeft > 1 ? `Restano ${daysLeft} giorni per contestare` : daysLeft === 1 ? 'Resta 1 giorno per contestare' : daysLeft === 0 ? 'Ultimo giorno per contestare' : `Termine superato da ${-daysLeft} giorni`,
    sentAt: iso(d.sentAt),
    sentChannel: d.sentChannel,
    sentLate: d.sentLate,
    vendorReplyAt: iso(d.vendorReplyAt),
    vendorReplySummary: d.vendorReplySummary,
    penaltyDecision: d.penaltyDecision,
    penaltyWaiverStatus: d.penaltyWaiverStatus,
    penaltyWaiverTaskId: d.penaltyWaiverTaskId,
    status: d.status,
    outcomeNote: d.outcomeNote,
    relationshipOwnerId: v.relationshipOwnerId,
    relationshipOwnerName: names.get(v.relationshipOwnerId) ?? null,
    plan: plan
      ? {
          id: plan.id,
          openedAt: iso(plan.openedAt),
          finalDueDate: plan.finalDueDate,
          currentDueDate: plan.currentDueDate,
          // 0.9.2: oltre questa data nessuna proroga è ammessa (T-144)
          maxDueDate: planMaxDueDate(plan),
          maxExtensions: plan.maxExtensions,
          extensionsUsed: plan.extensionsUsed,
          escalationOnExhaust: plan.escalationOnExhaust,
          vendorContact: plan.vendorContact,
          internalReferentId: plan.internalReferentId,
          internalReferentName: names.get(plan.internalReferentId) ?? null,
          status: planStatus(plan),
          escalationTaskId: plan.escalationTaskId,
          termsLocked: true,
          extensions: ext.map((x) => ({ id: x.id, actionId: x.actionId, fromDate: x.fromDate, newDueDate: x.newDueDate, rationale: x.rationale, grantedByName: names.get(x.grantedBy) ?? null, createdAt: iso(x.createdAt) })),
        }
      : null,
    actions: acts.map((a) => ({ id: a.id, code: a.code, title: a.title, status: a.status, dueDate: a.dueDate, executorParty: a.executorParty, ownerName: names.get(a.ownerId) ?? null, verifierName: a.verifierId ? names.get(a.verifierId) ?? null : null })),
    workflow: wf,
    nextStep,
    permissions,
  };
}

// ---------------------------------------------------------------- indicatori (§6), cruscotto, scheda impiego

export async function vendorIndicators(db: Executor, tenantId: string) {
  const all = await db.select().from(vendors).where(eq(vendors.tenantId, tenantId));
  const t = vToday();
  let p1 = 0;
  let n1 = 0;
  let p2 = 0;
  let n2 = 0;
  let unassessed = 0;
  const devs: number[] = [];
  let sent = 0;
  let uncontested = 0;
  let n3 = 0;
  let p3 = 0;
  for (const v of all) {
    const b = await bundle(db, tenantId, v);
    const served = [...new Set(b.links.map((l) => l.systemId))].filter((s) => b.systems.get(s)?.lifecycleStatus !== 'retired');
    for (const s of served) {
      const a = currentAssessment(b, s);
      if (!a || a.status !== 'decided' || !a.validUntil || a.validUntil < t) unassessed++;
    }
    sent += b.disputes.filter((d) => d.sentAt).length;
    uncontested += b.measurements.filter((m) => m.breach && m.contestDueDate && m.contestDueDate < t && (() => {
      const d = b.disputes.find((x) => x.id === m.disputeId);
      return !d || !d.sentAt || d.sentLate;
    })()).length;
    devs.push(...b.measurements.filter((m) => m.deviation !== null).map((m) => Number(m.deviation)));
    // I-FOR-3: contratti con la scadenza del fascicolo già passata quest'anno
    for (const c of b.contracts.filter((x) => x.renewalPrepDue.slice(0, 4) === t.slice(0, 4) && x.renewalPrepDue <= t)) {
      n3++;
      const [done] = c.renewalWorkflowId
        ? await db.select().from(tasks).where(and(eq(tasks.tenantId, tenantId), eq(tasks.workflowInstanceId, c.renewalWorkflowId), eq(tasks.stepKey, 'dossier'), eq(tasks.isStepTask, true), eq(tasks.status, 'done')))
        : [];
      if (done?.completedAt && done.completedAt.getTime() <= endOfDay(c.renewalPrepDue)!.getTime()) p3++;
    }
    if (!served.length) continue;
    n1++;
    const c = activeContract(b);
    const allAssessed = served.every((s) => {
      const a = currentAssessment(b, s);
      return a && a.status === 'decided' && a.validUntil && a.validUntil >= t;
    });
    const legalOk = await (async () => {
      for (const s of served) {
        const a = currentAssessment(b, s);
        if (!a) return false;
        const ans = await db.select().from(vendorAssessmentAnswers).where(and(eq(vendorAssessmentAnswers.tenantId, tenantId), eq(vendorAssessmentAnswers.assessmentId, a.id)));
        if (ans.some((x) => x.legallyDue && (x.reliability === 'C' || x.reliability === 'D'))) return false;
      }
      return true;
    })();
    const needsDpa = await dpaRequired(db, tenantId, v.id);
    const dpa = c ? b.dpas.find((d) => d.contractId === c.id) : null;
    const dpaOk = !needsDpa || (!!dpa && Object.values(dpa.art28Items).every((x) => x === 'yes'));
    const clausesOk = !!c && ['change_notice', 'audit_rights', 'security_incident_notice', 'exit'].every((f) => b.clauses.some((x) => x.contractId === c.id && x.family === f && x.enforceable));
    if (allAssessed && legalOk && dpaOk && clausesOk) p1++;
    const slas = b.slas.filter((s) => s.active);
    if (slas.length) {
      n2++;
      const families = ['technical', 'outcome_quality', 'contractual_obligation'].every((f) => slas.some((s) => s.family === f && s.usable && s.sourceType !== 'vendor_only'));
      const ownMeasured = b.measurements.some((m) => m.ownValue !== null);
      const noUncontested = !b.measurements.some((m) => m.breach && m.contestDueDate && m.contestDueDate < t && (() => {
        const d = b.disputes.find((x) => x.id === m.disputeId);
        return !d || !d.sentAt || d.sentLate;
      })());
      const plans = b.disputes.length ? await db.select().from(vendorRemediationPlans).where(and(eq(vendorRemediationPlans.tenantId, tenantId), inArray(vendorRemediationPlans.disputeId, b.disputes.map((d) => d.id)))) : [];
      const plansOk = !plans.some((pl) => ['overdue', 'extensions_exhausted'].includes(planStatus(pl)));
      if (families && ownMeasured && noUncontested && plansOk) p2++;
    }
  }
  const pct = (a: number, b: number) => (b === 0 ? null : Math.round((a / b) * 1000) / 10);
  return {
    asOf: t,
    indicators: [
      { code: 'I-FOR-1', label: 'Fornitori presidiati', numerator: p1, denominator: n1, value: pct(p1, n1), note: 'Il denominatore resta incompleto finché non c’è la riconciliazione con il ciclo passivo (MVP 3).', denominatorComplete: false },
      { code: 'I-FOR-2', label: 'Fornitori conformi ai livelli', numerator: p2, denominator: n2, value: pct(p2, n2), note: 'Livelli esigibili in tutte e tre le famiglie, misurati anche da noi, nessuna violazione non contestata nei termini, nessun piano oltre i termini.' },
      { code: 'I-FOR-3', label: 'Rinnovi preparati in tempo', numerator: p3, denominator: n3, value: pct(p3, n3), note: 'Contratti con la scadenza del fascicolo già passata nell’anno.' },
      { code: 'I-FOR-4', label: 'Impieghi serviti senza verifica', numerator: unassessed, denominator: null, value: unassessed, note: 'Segnale: coppie fornitore × impiego senza una verifica decisa e valida.' },
    ],
    averageDeviation: devs.length ? Math.round((devs.reduce((a, b) => a + b, 0) / devs.length) * 1000) / 1000 : null,
    disputesSent: sent,
    uncontestedBreaches: uncontested,
    scoreImpact: 'Indicatori separati: non entrano nello score.',
  };
}

export async function vendorsDashboardBlock(db: Executor, tenantId: string) {
  const all = await db.select().from(vendors).where(eq(vendors.tenantId, tenantId));
  const t = vToday();
  let renewalsDue = 0;
  let breaches = 0;
  let missing = 0;
  for (const v of all) {
    const b = await bundle(db, tenantId, v);
    const c = activeContract(b);
    if (c && (c.renewalWorkflowId || (c.renewalPrepStart <= t && t <= c.renewalReferenceDate))) renewalsDue++;
    breaches += uncontestedBreaches(b).filter((m) => m.contestDueDate! >= t).length;
    for (const s of [...new Set(b.links.map((l) => l.systemId))]) {
      const a = currentAssessment(b, s);
      if (!a || a.status !== 'decided' || !a.validUntil || a.validUntil < t) missing++;
    }
  }
  return { total: all.length, renewalsDue, breachesToContest: breaches, assessmentsMissing: missing };
}

export async function systemVendorsBlock(db: Executor, tenantId: string, systemId: string) {
  const t = vToday();
  const links = await db
    .select()
    .from(vendorSystemLinks)
    .where(and(eq(vendorSystemLinks.tenantId, tenantId), eq(vendorSystemLinks.systemId, systemId), or(isNull(vendorSystemLinks.validUntil), gte(vendorSystemLinks.validUntil, t))));
  if (!links.length) return [];
  const vs = new Map((await db.select().from(vendors).where(and(eq(vendors.tenantId, tenantId), inArray(vendors.id, links.map((l) => l.vendorId))))).map((v) => [v.id, v]));
  const all = await db.select().from(vendorAssessments).where(and(eq(vendorAssessments.tenantId, tenantId), eq(vendorAssessments.systemId, systemId)));
  const as = all.filter((x) => x.status === 'decided');
  const openDecisions = all.length
    ? await db.select({ subjectId: tasks.subjectId }).from(tasks).where(and(eq(tasks.tenantId, tenantId), eq(tasks.status, 'open'), eq(tasks.category, 'vendor_assessment_decision'), inArray(tasks.subjectId, all.map((x) => x.id))))
    : [];
  return links.map((l) => {
    const a = as.filter((x) => x.vendorId === l.vendorId).sort((x, y) => (y.decidedAt?.getTime() ?? 0) - (x.decidedAt?.getTime() ?? 0))[0];
    const valid = a && a.validUntil && a.validUntil >= t;
    // 0.9.2: stato esplicito (stessa regola della pagina del fornitore): `assessmentOutcome` null non è più ambiguo
    const mine = all.filter((x) => x.vendorId === l.vendorId && x.status !== 'superseded');
    const cur = mine.find((x) => ['draft', 'in_review'].includes(x.status)) ?? mine.find((x) => x.status === 'decided' && x.validUntil && x.validUntil >= t) ?? mine.find((x) => x.status === 'decided') ?? null;
    const st = assessmentStateOf(cur, !!cur && openDecisions.some((o) => o.subjectId === cur.id), t);
    return { vendorId: l.vendorId, name: vs.get(l.vendorId)?.name ?? '', role: l.role, assessmentOutcome: valid ? a.outcome : null, assessmentId: cur?.id ?? null, assessmentState: st, assessmentStateLabel: ASSESSMENT_STATE_LABELS[st] };
  });
}

