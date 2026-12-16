/**
 * Verifiche indipendenti: lettura (sempre filtrata per tenant, oltre alla RLS) e calcoli del server — indipendenza sul
 * registro (24 mesi), priorità, copertura e divario, condizioni dei passi, permessi, stato dei rilievi (V.2, V.6).
 * Tutto si calcola su un «mondo» caricato una volta per richiesta: i volumi del presidio sono piccoli.
 */
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { NOT_READY } from '../domain/account-ready.js';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { aiSystems, tasks, users as users_, workflowInstances } from '../db/schema.js';
import { actionPostponements, actionProofs, actions, incidentContainments, incidentRcas, incidents } from '../db/schema-mvp2.js';
import { decisionPoints, oversightAssessments, oversightAssignments, oversightContributions, oversightMetrics } from '../db/schema-oversight.js';
import {
  auditCriteria,
  auditCriterionOutcomes,
  auditDocuments,
  auditEngagementMembers,
  auditEngagements,
  auditEvidenceRequests,
  auditFindings,
  auditIndependenceAssessments,
  auditIndependenceDeclarations,
  auditInvolvements,
  auditInvolvementContests,
  auditPlanItems,
  auditPlans,
  type InvolvementContestRow,
  type AuditDocumentRow,
  type CriterionRow,
  type DeclarationRow,
  type EngagementRow,
  type EvidenceRequestRow,
  type FindingRow,
  type IndependenceAssessmentRow,
  type InvolvementRow,
  type OutcomeRow,
  type PlanItemRow,
  type PlanRow,
} from '../db/schema-assurance.js';
import { activeModules } from '../domain/modules.js';
import { conflict } from '../errors.js';
import { now } from '../util/clock.js';
import { ancestors, descendants, expandSetWithEdges, loadOriginEdges, type OriginEdge } from '../domain/origins.js';
import type { TaskRow } from '../workflow/engine.js';
import type { ActionRow } from '../actions/service.js';
import {
  addDaysTo,
  auToday,
  DECIDER_ROLES,
  FULL_READERS,
  GRADE_LABEL,
  GRADE_TERM,
  instantDay,
  lookbackStart,
  plural,
  PRIORITY_WEIGHTS as W,
  STANDARD_DAYS,
} from './rules.js';

import { governing } from '../domain/policy.js';
import { REDUCTION_CATEGORIES } from '../domain/reductions.js';

/** `handover`: giro 26, credenziali azzerate in attesa del collegamento nuovo (non entra: non è scelta per nulla). */
export type UserLite = { id: string; name: string; role: string; active: boolean; handover?: boolean };
export type SystemRow = typeof aiSystems.$inferSelect;
/**
 * Un coinvolgimento che esclude la persona dalla verifica di un impiego (T-192, audit-0.5.0). Ogni coinvolgimento dice
 * da dove viene (`source`), quale atto PROPRIO della persona lo fonda (`act`), quando (`date`) e su quale oggetto
 * (`ref`); `key` lo identifica in modo stabile (per la contestazione). `contest`: osservazione della persona interessata.
 */
export type Conflict = {
  key: string;
  kind: string;
  label: string;
  date: string | null;
  source: string;
  act: string;
  ref: { type: string; id: string; code: string | null } | null;
  contest: { note: string; at: string } | null;
};

export async function assertAssuranceActive(db: Executor, tenantId: string): Promise<void> {
  if (!(await activeModules(db, tenantId)).has('assurance')) {
    throw conflict('MODULE_INACTIVE', 'Il presidio «Verifiche indipendenti» non è attivo per questa organizzazione', { module: 'assurance' });
  }
}

/** T-199: la verifica anticipata si riconosce dalla classificazione immutabile, mai dal titolo. */
export const isEarlyVerification = (a: Pick<ActionRow, 'dutyKind'>) => a.dutyKind === 'early_verification';

/* ---------------------------------------------------------------- mondo */

export type World = {
  tenantId: string;
  today: string;
  users: UserLite[];
  userById: Map<string, UserLite>;
  systems: SystemRow[];
  sysById: Map<string, SystemRow>;
  plans: PlanRow[];
  items: PlanItemRow[];
  engagements: EngagementRow[];
  members: (typeof auditEngagementMembers.$inferSelect)[];
  declarations: DeclarationRow[];
  independenceAssessments: IndependenceAssessmentRow[];
  criteria: CriterionRow[];
  outcomes: OutcomeRow[];
  documents: AuditDocumentRow[];
  requests: EvidenceRequestRow[];
  findings: FindingRow[];
  actions: ActionRow[];
  actionById: Map<string, ActionRow>;
  openTasks: TaskRow[];
  points: (typeof decisionPoints.$inferSelect)[];
  assessments: (typeof oversightAssessments.$inferSelect)[];
  contributions: (typeof oversightContributions.$inferSelect)[];
  assignments: (typeof oversightAssignments.$inferSelect)[];
  metrics: (typeof oversightMetrics.$inferSelect)[];
  incidents: (typeof incidents.$inferSelect)[];
  involvements: InvolvementRow[];
  relevantChangeSystems: Set<string>;
  /** giro 20: anelli di origine degli account (facoltativo nei mondi costruiti a mano dai test). */
  originEdges?: OriginEdge[];
  /** T-192: atti propri sulle azioni e sugli incidenti (fondano i coinvolgimenti dedotti). */
  proofs: { actionId: string; uploadedBy: string; uploadedAt: Date }[];
  postponements: { actionId: string; requestedBy: string; approvedBy: string | null; createdAt: Date; approvedAt: Date | null }[];
  containments: { incidentId: string; decidedBy: string; ratifiedBy: string | null; confirmedBy: string | null; liftedBy: string | null; appliedAt: Date; ratifiedAt: Date | null; confirmedAt: Date | null; liftedAt: Date | null }[];
  rcas: { incidentId: string; authorId: string; submittedAt: Date | null; updatedAt: Date }[];
  contests: InvolvementContestRow[];
  /**
   * T-199 (audit-0.7.0): istantanee dei doveri registrate all'assegnazione (trigger del database, sola aggiunta):
   * quale dovere, di che tipo, quando, da chi. La deduzione dei coinvolgimenti legge queste, non lo stato attuale.
   */
  dutySnapshots: DutySnapshot[];
  /**
   * T-202 (audit-0.9.0): decisioni che riducono la tutela (categorie in `REDUCTION_CATEGORIES`) concluse negli ultimi
   * 12 mesi: chi le ha prese, quando, con quale esito. Il vertice che ne prende una è contato tra le decisioni di riserva.
   */
  reductionDecisions: { taskId: string; category: string; title: string; systemId: string | null; completedBy: string; completedAt: Date; outcome: string | null; rationale: string | null }[];
};
export type DutySnapshot = { objectType: string; objectId: string; field: string; userId: string; duty: string; dutyKind: string; assignedAt: Date; assignedBy: string | null };
/** L'atto della persona sull'oggetto ricade nel lavoro di verifica che le è stato assegnato (mai un coinvolgimento). */
export const isAuditWorkOf = (w: World, objectId: string, userId: string) =>
  w.dutySnapshots.some((d) => d.objectId === objectId && d.userId === userId && (d.dutyKind === 'early_verification' || (d.field === 'verifier_id' && d.dutyKind === 'audit_finding')));

export async function loadWorld(db: Executor, tenantId: string): Promise<World> {
  const t = tenantId;
  // in sequenza: le letture condividono il client della transazione (niente query parallele sullo stesso client)
  const users = await db.select({ id: users_.id, name: users_.name, role: users_.role, active: users_.active, handover: sql<boolean>`exists (select 1 from auth_accounts a where a.user_id = ${users_.id} and ${NOT_READY})` }).from(users_).where(eq(users_.tenantId, t)).orderBy(asc(users_.name));
  const systems = await db.select().from(aiSystems).where(eq(aiSystems.tenantId, t)).orderBy(asc(aiSystems.code));
  const plans = await db.select().from(auditPlans).where(eq(auditPlans.tenantId, t)).orderBy(desc(auditPlans.year));
  const items = await db.select().from(auditPlanItems).where(eq(auditPlanItems.tenantId, t));
  const engagements = await db.select().from(auditEngagements).where(eq(auditEngagements.tenantId, t)).orderBy(asc(auditEngagements.code));
  const members = await db.select().from(auditEngagementMembers).where(eq(auditEngagementMembers.tenantId, t)).orderBy(asc(auditEngagementMembers.addedAt), asc(auditEngagementMembers.id));
  const declarations = await db.select().from(auditIndependenceDeclarations).where(eq(auditIndependenceDeclarations.tenantId, t)).orderBy(asc(auditIndependenceDeclarations.declaredAt), asc(auditIndependenceDeclarations.id));
  const independenceAssessments = await db.select().from(auditIndependenceAssessments).where(eq(auditIndependenceAssessments.tenantId, t)).orderBy(asc(auditIndependenceAssessments.assessedAt), asc(auditIndependenceAssessments.id));
  const criteria = await db.select().from(auditCriteria).where(eq(auditCriteria.tenantId, t)).orderBy(asc(auditCriteria.position));
  const outcomes = await db.select().from(auditCriterionOutcomes).where(eq(auditCriterionOutcomes.tenantId, t)).orderBy(asc(auditCriterionOutcomes.assessedAt), asc(auditCriterionOutcomes.id));
  const documents = await db.select().from(auditDocuments).where(eq(auditDocuments.tenantId, t)).orderBy(asc(auditDocuments.uploadedAt), asc(auditDocuments.id));
  const requests = await db.select().from(auditEvidenceRequests).where(eq(auditEvidenceRequests.tenantId, t)).orderBy(asc(auditEvidenceRequests.createdAt), asc(auditEvidenceRequests.id));
  const findings = await db.select().from(auditFindings).where(eq(auditFindings.tenantId, t)).orderBy(asc(auditFindings.createdAt), asc(auditFindings.id));
  const acts = await db.select().from(actions).where(eq(actions.tenantId, t));
  const openTasks = await db.select().from(tasks).where(and(eq(tasks.tenantId, t), eq(tasks.module, 'assurance'), eq(tasks.status, 'open')));
  const reductionDecisions = (
    await db
      .select({ taskId: tasks.id, category: tasks.category, title: tasks.title, systemId: tasks.systemId, completedBy: tasks.completedBy, completedAt: tasks.completedAt, outcome: tasks.outcome, rationale: tasks.outcomeRationale })
      .from(tasks)
      .where(and(eq(tasks.tenantId, t), eq(tasks.status, 'done'), inArray(tasks.category, [...REDUCTION_CATEGORIES]), sql`${tasks.completedAt} >= now() - interval '400 days'`))
  ).filter((r): r is typeof r & { completedBy: string; completedAt: Date; category: string } => !!r.completedBy && !!r.completedAt && !!r.category);
  const points = await db.select().from(decisionPoints).where(eq(decisionPoints.tenantId, t));
  const assessments = await db.select().from(oversightAssessments).where(eq(oversightAssessments.tenantId, t));
  const contributions = await db.select().from(oversightContributions).where(eq(oversightContributions.tenantId, t));
  const assignments = await db.select().from(oversightAssignments).where(eq(oversightAssignments.tenantId, t));
  const metrics = await db.select().from(oversightMetrics).where(eq(oversightMetrics.tenantId, t));
  const incs = await db.select().from(incidents).where(eq(incidents.tenantId, t));
  const involvements = await db.select().from(auditInvolvements).where(eq(auditInvolvements.tenantId, t)).orderBy(asc(auditInvolvements.recordedAt), asc(auditInvolvements.id));
  const proofs = await db.select({ actionId: actionProofs.actionId, uploadedBy: actionProofs.uploadedBy, uploadedAt: actionProofs.uploadedAt }).from(actionProofs).where(eq(actionProofs.tenantId, t));
  const postponements = await db
    .select({ actionId: actionPostponements.actionId, requestedBy: actionPostponements.requestedBy, approvedBy: actionPostponements.approvedBy, createdAt: actionPostponements.createdAt, approvedAt: actionPostponements.approvedAt })
    .from(actionPostponements)
    .where(eq(actionPostponements.tenantId, t));
  const containments = await db
    .select({
      incidentId: incidentContainments.incidentId,
      decidedBy: incidentContainments.decidedBy,
      ratifiedBy: incidentContainments.ratifiedBy,
      confirmedBy: incidentContainments.confirmedBy,
      liftedBy: incidentContainments.liftedBy,
      appliedAt: incidentContainments.appliedAt,
      ratifiedAt: incidentContainments.ratifiedAt,
      confirmedAt: incidentContainments.confirmedAt,
      liftedAt: incidentContainments.liftedAt,
    })
    .from(incidentContainments)
    .where(eq(incidentContainments.tenantId, t));
  const rcas = await db.select({ incidentId: incidentRcas.incidentId, authorId: incidentRcas.authorId, submittedAt: incidentRcas.submittedAt, updatedAt: incidentRcas.updatedAt }).from(incidentRcas).where(eq(incidentRcas.tenantId, t));
  const dutySnapshots = (
    await db.execute(sql`select object_type as "objectType", object_id as "objectId", field, user_id as "userId", duty, duty_kind as "dutyKind", assigned_at as "assignedAt", assigned_by as "assignedBy" from duty_assignments where tenant_id = ${t} order by assigned_at, id`)
  ).rows as DutySnapshot[];
  const contests = await db.select().from(auditInvolvementContests).where(eq(auditInvolvementContests.tenantId, t)).orderBy(asc(auditInvolvementContests.createdAt), asc(auditInvolvementContests.id));
  const changes = await db
    .select({ systemId: workflowInstances.systemId })
    .from(workflowInstances)
    .where(and(eq(workflowInstances.tenantId, t), eq(workflowInstances.definitionKey, 'relevant_change'), inArray(workflowInstances.status, ['active'])));
  const originEdges = await loadOriginEdges(db, t);
  return {
    tenantId: t,
    today: auToday(),
    originEdges,
    users,
    userById: new Map(users.map((u) => [u.id, u])),
    systems,
    sysById: new Map(systems.map((s) => [s.id, s])),
    plans,
    items,
    engagements,
    members,
    declarations,
    independenceAssessments,
    criteria,
    outcomes,
    documents,
    requests,
    findings,
    actions: acts,
    actionById: new Map(acts.map((a) => [a.id, a])),
    openTasks,
    points,
    assessments,
    contributions,
    assignments,
    metrics,
    incidents: incs,
    involvements,
    relevantChangeSystems: new Set(changes.map((c) => c.systemId).filter((x): x is string => !!x)),
    proofs,
    postponements,
    containments,
    rcas,
    contests,
    dutySnapshots,
    reductionDecisions,
  };
}

/* ---------------------------------------------------------------- piccole letture */

export const nameOf = (w: World, id: string | null | undefined) => (id ? w.userById.get(id)?.name ?? null : null);
export const sysName = (w: World, id: string | null | undefined) => (id ? w.sysById.get(id)?.name ?? null : null);
export const sysOwner = (w: World, id: string | null | undefined) => (id ? w.sysById.get(id)?.ownerId ?? null : null);
export const activeUsers = (w: World) => w.users.filter((u) => u.active);
/** Giro 26 (T-232): attive e in grado di agire (non in attesa del collegamento nuovo): per scegliere a chi affidare. */
export const assignableUsers = (w: World) => w.users.filter((u) => u.active && !u.handover);
export const auditorsOf = (w: World) => activeUsers(w).filter((u) => u.role === 'auditor');
export const declarationsOf = (w: World, e: EngagementRow) => w.declarations.filter((d) => d.engagementId === e.id);
export const independenceAssessmentOf = (w: World, d: DeclarationRow) => w.independenceAssessments.find((a) => a.declarationId === d.id) ?? null;
/**
 * T-183: stato dell'indipendenza di una persona nella verifica. `to_assess` = ha dichiarato altri legami e nessuno li
 * ha ancora valutati; `admitted` / `excluded` = valutazione registrata (sola aggiunta). Solo `independent` e
 * `admitted` contano.
 */
export type IndependenceState = 'missing' | 'independent' | 'not_independent' | 'to_assess' | 'admitted' | 'excluded';
export function independenceStateOf(w: World, e: EngagementRow, uid: string): IndependenceState {
  const d = declarationsOf(w, e).find((x) => x.userId === uid);
  if (!d) return w.independenceAssessments.some((x) => x.engagementId === e.id && x.userId === uid && !x.declarationId && x.decision === 'excluded') ? 'excluded' : 'missing';
  const a = independenceAssessmentOf(w, d);
  if (a?.decision === 'excluded') return 'excluded';
  // un coinvolgimento che diventa effettivo dopo la dichiarazione (auto-dichiarato o confermato) conta subito, finché
  // il rapporto non è emesso: un conflitto del registro non si supera, nemmeno con un'ammissione precedente
  if (!e.reportIssuedAt && e.status !== 'cancelled' && d.outcome !== 'not_independent' && involvementsOf(w, uid, e.systemId).length) return 'not_independent';
  if (a) return a.decision as 'admitted' | 'excluded';
  return d.outcome as 'independent' | 'not_independent' | 'to_assess';
}
/** Membri della squadra (oltre a chi conduce): chi è stato escluso dopo la valutazione non ne fa più parte. */
/** Squadra (senza chi conduce): esclusi gli esclusi dopo la valutazione e chi è stato disattivato prima di dichiarare. */
export const teamIds = (w: World, e: EngagementRow) =>
  w.members
    // T-198: chi ha rifiutato l'invito o è stato tolto dalla squadra non ne fa più parte
    .filter((m) => m.engagementId === e.id && m.role === 'member' && !['declined', 'removed'].includes(m.acceptance))
    .map((m) => m.userId)
    .filter((uid) => {
      const st = independenceStateOf(w, e, uid);
      return st !== 'excluded' && !(st === 'missing' && !w.userById.get(uid)?.active);
    });
export const isTeam = (w: World, e: EngagementRow, uid: string) => e.leadAuditorId === uid || teamIds(w, e).includes(uid);
/** T-198: chi lavora davvero sulla verifica (capo o membro che ha accettato l'invito): legge bozze e dettaglio intero. */
export const isWorkingTeam = (w: World, e: EngagementRow, uid: string) => isTeam(w, e, uid) && !isPendingMember(w, e, uid);
/** T-198: riga della squadra (membro) di una persona in una verifica, se c'è. */
export const memberOf = (w: World, e: EngagementRow, uid: string) => w.members.find((m) => m.engagementId === e.id && m.userId === uid && m.role === 'member') ?? null;
/** T-198: messa in squadra ma non ha ancora accettato (né dichiarato l'indipendenza, che vale come accettazione). */
export const isPendingMember = (w: World, e: EngagementRow, uid: string) =>
  memberOf(w, e, uid)?.acceptance === 'pending' && teamIds(w, e).includes(uid) && !w.declarations.some((d) => d.engagementId === e.id && d.userId === uid);
/** T-198: l'invito si può rifiutare fino alla partenza del lavoro sul campo. */
export const canDeclineInvitation = (w: World, e: EngagementRow, uid: string) =>
  isPendingMember(w, e, uid) && (['independence', 'criteria'].includes(e.status) || (e.status === 'suspended' && ['independence', 'criteria'].includes(e.suspendedFrom ?? '')));
export const everMember = (w: World, e: EngagementRow, uid: string) => w.members.some((m) => m.engagementId === e.id && m.userId === uid);
export const criteriaOf = (w: World, e: EngagementRow) => w.criteria.filter((c) => c.engagementId === e.id).sort((a, b) => a.position - b.position);
export const documentsOf = (w: World, e: EngagementRow) => w.documents.filter((d) => d.engagementId === e.id);
export const requestsOf = (w: World, e: EngagementRow) => w.requests.filter((r) => r.engagementId === e.id);
/** Esito corrente per criterio: l'ultimo registrato (sola aggiunta). */
export function outcomesOf(w: World, e: EngagementRow): Map<string, OutcomeRow> {
  const m = new Map<string, OutcomeRow>();
  for (const o of w.outcomes) if (o.engagementId === e.id) m.set(o.criterionKey, o);
  return m;
}
/** Rilievi della verifica (i ritirati non contano). */
export const findingsOf = (w: World, e: EngagementRow) => w.findings.filter((f) => f.engagementId === e.id && f.state !== 'withdrawn');
export const engagementOf = (w: World, f: FindingRow) => w.engagements.find((e) => e.id === f.engagementId)!;
/**
 * Piano «corrente» per indicatori, panoramica e scheda dell'impiego (osservazione della settima tornata): il piano
 * dell'anno in corso; altrimenti l'ultimo approvato; altrimenti il primo in preparazione dagli anni successivi. Un piano
 * appena generato per un anno futuro non scavalca quello approvato.
 */
export function currentPlan(w: World): PlanRow | null {
  const year = Number(w.today.slice(0, 4));
  const thisYear = w.plans.find((p) => p.year === year);
  if (thisYear) return thisYear;
  const approved = w.plans.filter((p) => ['approved', 'in_execution', 'closed'].includes(p.status)).sort((a, b) => b.year - a.year)[0];
  if (approved) return approved;
  return [...w.plans].filter((p) => p.year > year).sort((a, b) => a.year - b.year)[0] ?? w.plans[0] ?? null;
}
export const itemsOf = (w: World, p: PlanRow) => w.items.filter((i) => i.planId === p.id);
export const ordered = (w: World, p: PlanRow) => itemsOf(w, p).sort((a, b) => a.adoptedRank - b.adoptedRank);
export const openTask = (w: World, id: string | null | undefined) => (id ? w.openTasks.find((t) => t.id === id) ?? null : null);

/* ---------------------------------------------------------------- indipendenza (SoD-AUD-1) */

/**
 * Coinvolgimenti di una persona con un impiego negli ultimi 24 mesi, letti dal registro (mai dichiarati soltanto).
 * Dai dati, SOLO atti propri (T-192): CAIO, responsabile, progettazione/valutazione/approvazione/dati della
 * sorveglianza, esecuzione/verifica/decisioni sulle azioni (esclusa la verifica anticipata), classificazione e gestione
 * degli incidenti. Registrati a parte (`audit_involvements`, a due persone): pareri sulla classificazione, approvazioni
 * della valutazione del rischio e ogni altro legame.
 */
const involvementCache = new WeakMap<World, Map<string, Conflict[]>>();
/** Memoizzato per istantanea del mondo (`loadWorld` ne crea una nuova a ogni lettura): le viste lo chiamano spesso. */
export function involvementsOf(w: World, userId: string, systemId: string): Conflict[] {
  let m = involvementCache.get(w);
  if (!m) involvementCache.set(w, (m = new Map()));
  const k = `${userId}:${systemId}`;
  const hit = m.get(k);
  if (hit) return hit;
  const r = involvementsOfUncached(w, userId, systemId);
  m.set(k, r);
  return r;
}
/**
 * T-192 (audit-0.5.0): ogni coinvolgimento dedotto nasce da un atto della persona stessa (vedi `DERIVED_SOURCES`), mai
 * da una nomina fatta da altri: un incarico di revisore, la titolarità della sospensione, la responsabilità di
 * un'azione o di un incidente assegnate da chi è verificato non escludono più nessuno. Contano gli atti che la persona
 * ha compiuto (registrati, con data). Gli eventi più vecchi di 24 mesi non contano. Ordine deterministico (data, chiave).
 */
function involvementsOfUncached(w: World, userId: string, systemId: string): Conflict[] {
  const u = w.userById.get(userId);
  if (!u) return [];
  const out: Conflict[] = [];
  const add = (c: Omit<Conflict, 'contest'>) => out.push({ ...c, contest: null });
  if (u.role === 'caio') add({ key: 'role:caio', kind: 'governs_the_programme', label: 'governa il programma: il CAIO non verifica mai', date: null, source: 'role', act: 'ha il ruolo di CAIO', ref: null });
  const sys = w.sysById.get(systemId);
  if (sys?.ownerId === userId)
    add({ key: `system_owner:${systemId}`, kind: 'system_owner', label: 'è responsabile dell’impiego', date: null, source: 'system_owner', act: 'è oggi responsabile dell’impiego', ref: { type: 'ai_system', id: systemId, code: sys.code } });
  for (const p of w.points) {
    if (p.systemId !== systemId) continue;
    const ref = { type: 'decision_point', id: p.id, code: p.code };
    // progettazione: ogni salvataggio del progetto è un atto proprio (contributi `design`; `designerId` = ultimo che ha salvato)
    const designs = w.contributions.filter((c) => c.decisionPointId === p.id && c.userId === userId && c.kind !== 'assessment');
    if (p.designerId === userId || designs.length) {
      const last = designs.map((c) => instantDay(c.createdAt)!).sort().at(-1) ?? instantDay(p.updatedAt);
      add({ key: `oversight_design:${p.id}`, kind: 'oversight_designer_or_assessor', label: `ha progettato il controllo umano su «${p.name}»`, date: last, source: 'oversight_design', act: 'ha salvato il progetto del controllo umano', ref });
    }
    const assessed = w.assessments.filter((a) => a.decisionPointId === p.id && a.assessedBy === userId).map((a) => instantDay(a.assessedAt)!).sort();
    if (assessed.length)
      add({ key: `oversight_assessment:${p.id}`, kind: 'oversight_designer_or_assessor', label: `ha valutato le quattro condizioni della sorveglianza su «${p.name}»`, date: assessed.at(-1)!, source: 'oversight_assessment', act: 'ha registrato la verifica delle quattro condizioni', ref });
    if (p.approvedBy === userId) add({ key: `oversight_approval:${p.id}`, kind: 'approver', label: `ha approvato il controllo umano su «${p.name}»`, date: instantDay(p.approvedAt), source: 'oversight_approval', act: 'ha approvato il controllo umano', ref });
    const imported = w.metrics.filter((m) => m.decisionPointId === p.id && m.importedBy === userId).map((m) => instantDay(m.importedAt)!).sort();
    if (imported.length)
      add({ key: `oversight_metrics:${p.id}`, kind: 'oversight_reviewer', label: `ha importato i dati delle decisioni esaminate su «${p.name}»`, date: imported.at(-1)!, source: 'oversight_metrics', act: 'ha importato i dati mensili delle decisioni esaminate', ref });
  }
  for (const a of w.actions) {
    // la verifica anticipata è lavoro di verifica; delle azioni dei rilievi non conta la verifica dell'esito (follow-up)
    // T-199: e nessun atto compiuto nell'ambito di un lavoro di verifica assegnato (istantanea all'assegnazione),
    // qualunque modifica abbia subito l'oggetto dopo
    if (a.systemId !== systemId || isEarlyVerification(a) || isAuditWorkOf(w, a.id, userId)) continue;
    const ref = { type: 'action', id: a.id, code: a.code };
    const exec = [
      a.declaredDoneBy === userId ? instantDay(a.declaredDoneAt) : null,
      ...w.proofs.filter((x) => x.actionId === a.id && x.uploadedBy === userId).map((x) => instantDay(x.uploadedAt)),
      ...w.postponements.filter((x) => x.actionId === a.id && x.requestedBy === userId).map((x) => instantDay(x.createdAt)),
    ].filter((d): d is string => !!d).sort();
    if (exec.length) add({ key: `action_execution:${a.id}`, kind: 'action_owner', label: `ha eseguito l’azione «${a.title}»`, date: exec.at(-1)!, source: 'action_execution', act: 'ha dichiarato eseguita l’azione, ne ha caricato una prova o ne ha chiesto il rinvio', ref });
    if (a.verifiedBy === userId && a.originType !== 'audit_finding') add({ key: `action_verification:${a.id}`, kind: 'action_owner', label: `ha verificato l’esito dell’azione «${a.title}»`, date: instantDay(a.verifiedAt), source: 'action_verification', act: 'ha verificato l’esito dell’azione', ref });
    const decided = [
      a.riskAcceptedBy === userId ? instantDay(a.updatedAt) : null,
      ...w.postponements.filter((x) => x.actionId === a.id && x.approvedBy === userId).map((x) => instantDay(x.approvedAt ?? x.createdAt)),
    ].filter((d): d is string => !!d).sort();
    if (decided.length) add({ key: `action_decision:${a.id}`, kind: 'risk_assessor', label: `ha deciso sull’azione «${a.title}» (rischio accettato o rinvio approvato)`, date: decided.at(-1)!, source: 'action_decision', act: 'ha accettato il rischio residuo o approvato un rinvio', ref });
  }
  for (const i of w.incidents) {
    if (i.systemId !== systemId) continue;
    const ref = { type: 'incident', id: i.id, code: i.code };
    if (i.classifierId === userId && i.triagedAt) add({ key: `incident_classification:${i.id}`, kind: 'risk_assessor', label: `ha classificato l’incidente «${i.title}»`, date: instantDay(i.triagedAt), source: 'incident_classification', act: 'ha classificato l’incidente', ref });
    const managed = [
      ...w.containments.filter((c) => c.incidentId === i.id).flatMap((c) => [
        c.decidedBy === userId ? instantDay(c.appliedAt) : null,
        c.ratifiedBy === userId ? instantDay(c.ratifiedAt) : null,
        c.confirmedBy === userId ? instantDay(c.confirmedAt) : null,
        c.liftedBy === userId ? instantDay(c.liftedAt) : null,
      ]),
      ...w.rcas.filter((r) => r.incidentId === i.id && r.authorId === userId).map((r) => instantDay(r.submittedAt ?? r.updatedAt)),
    ].filter((d): d is string => !!d).sort();
    if (managed.length) add({ key: `incident_management:${i.id}`, kind: 'action_owner', label: `ha gestito l’incidente «${i.title}»`, date: managed.at(-1)!, source: 'incident_management', act: 'ha deciso, ratificato, confermato o revocato un contenimento, o scritto l’analisi delle cause', ref });
  }
  // registrati a parte (T-183: con rotta, storia e revoca; le revoche non contano più). T-189: contano solo i
  // coinvolgimenti confermati (dichiarati dalla persona su se stessa, o confermati da una seconda persona ammessa)
  for (const x of w.involvements) {
    if (x.systemId !== systemId || x.userId !== userId || x.status !== 'confirmed' || x.revokedAt) continue;
    const self = x.recordedBy === userId;
    add({
      key: `registry:${x.id}`,
      kind: x.kind,
      label: x.label,
      date: x.occurredOn,
      source: 'registry',
      act: self ? 'dichiarato dalla persona su se stessa nel registro dei coinvolgimenti' : 'registrato nel registro dei coinvolgimenti e confermato da una seconda persona ammessa',
      ref: { type: 'involvement', id: x.id, code: null },
    });
  }
  const since = lookbackStart();
  const seen = new Set<string>();
  const contestOf = (key: string) => {
    const c = w.contests.find((x) => x.userId === userId && x.systemId === systemId && x.conflictKey === key);
    return c ? { note: c.note, at: c.createdAt.toISOString() } : null;
  };
  return out
    .filter((c) => (!c.date || c.date >= since) && !seen.has(c.key) && !!seen.add(c.key))
    .map((c) => ({ ...c, contest: contestOf(c.key) }))
    .sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')) || a.key.localeCompare(b.key));
}

/* ---------------------------------------------------------------- piano: priorità, copertura, divario (V.6) */

export function classOf(s: SystemRow): 'high' | 'medium' | 'low' {
  if (s.aiActCategory === 'high_risk' || s.riskLevel === 'high') return 'high';
  if (s.riskLevel === 'medium' || s.aiActCategory === 'transparency_only') return 'medium';
  return 'low';
}
/** Conta per la copertura: verifica non annullata e ogni verificatore indipendente o ammesso dopo la valutazione (T-183). */
export const countable = (w: World, e: EngagementRow) => {
  if (e.status === 'cancelled') return false;
  return declarationsOf(w, e).length > 0 && [e.leadAuditorId, ...teamIds(w, e)].every((uid) => ['independent', 'admitted'].includes(independenceStateOf(w, e, uid)));
};
export const countableOf = (w: World, systemId: string) =>
  w.engagements
    .filter((e) => e.systemId === systemId && !!e.reportIssuedAt && countable(w, e))
    .sort((a, b) => b.reportIssuedAt!.getTime() - a.reportIssuedAt!.getTime());
const OPEN_ACTION = ['awaiting_decision', 'open', 'declared_done', 'under_review'];
export const openFindingsOfSystem = (w: World, systemId: string) =>
  w.findings.filter((f) => f.state === 'issued' && engagementOf(w, f).systemId === systemId && OPEN_ACTION.includes(w.actionById.get(f.id)?.status ?? ''));
const pointHasAlarm = (w: World, systemId: string) =>
  w.points.some((p) => p.systemId === systemId && w.actions.some((a) => isEarlyVerification(a) && a.originId === p.id && a.createdAt.getTime() >= new Date(`${addDaysTo(w.today, -365)}T00:00:00Z`).getTime()));

export function priorityOf(w: World, s: SystemRow, year: number) {
  const klass = classOf(s);
  const crit: [number, string | null][] = [];
  crit.push([klass === 'high' ? W.classHigh : klass === 'medium' ? W.classMedium : W.classLow, klass === 'high' ? (s.aiActCategory === 'high_risk' ? 'alto rischio per l’AI Act' : 'rischio organizzativo alto') : null]);
  const points = w.points.filter((p) => p.systemId === s.id && p.status !== 'retired');
  const strictPoint = points.some((p) => p.category === 'A' || p.category === 'D');
  const affects = (s.profile as Record<string, unknown> | null)?.affectsNaturalPersons === true;
  crit.push(strictPoint ? [W.decidesOnPeopleStrict, 'decide su persone (categoria A)'] : affects ? [W.affectsPersons, 'incide su persone'] : [0, null]);
  const worst = openFindingsOfSystem(w, s.id).reduce((m, f) => Math.max(m, f.grade === 'major_nc' ? W.findingMajor : f.grade === 'nc' ? W.findingNc : W.findingOther), 0);
  crit.push([worst, worst ? 'rilievo aperto da una verifica precedente' : null]);
  crit.push(w.relevantChangeSystems.has(s.id) ? [W.relevantChange, 'modifica rilevante in corso'] : [0, null]);
  const since = new Date(`${addDaysTo(w.today, -365)}T00:00:00Z`).getTime();
  const incs = w.incidents.filter((i) => i.systemId === s.id && i.reportedAt.getTime() >= since);
  const grave = incs.find((i) => i.severity === 's1' || i.severity === 's2');
  const alarm = pointHasAlarm(w, s.id);
  const graveLabel = grave ? `incidente ${String(grave.severity).toUpperCase()} nel ${instantDay(grave.reportedAt)!.slice(0, 4)}` : null;
  crit.push(alarm ? [W.alarmOrSevereIncident, 'allarme di sorveglianza'] : grave ? [W.alarmOrSevereIncident, graveLabel] : incs.length ? [W.otherIncident, 'incidente nell’ultimo anno'] : [0, null]);
  if (alarm && grave) crit.push([0, graveLabel]);
  crit.push(s.aiActCategory === 'high_risk' ? [W.upcomingHighRiskObligations, `obblighi in arrivo nel ${year} (da verificare con un legale)`] : [0, null]);
  const score = crit.reduce((sum, [n]) => sum + n, 0);
  const reasons = [...crit].sort((a, b) => b[0] - a[0]).map(([, r]) => r).filter((r): r is string => !!r).slice(0, 3);
  const last = countableOf(w, s.id)[0];
  if (reasons.length < 3) reasons.push(last ? `ultima verifica: ${instantDay(last.reportIssuedAt)}` : 'mai verificato');
  const lastDay = last ? instantDay(last.reportIssuedAt) : null;
  const neededReason =
    klass === 'high' ? 'alto rischio: ogni anno' : grave || alarm ? 'incidente grave o allarme nell’ultimo anno' : klass === 'medium' && (!lastDay || lastDay < addDaysTo(w.today, -730)) ? 'rischio medio: ogni due anni' : null;
  return { klass, score, reasons, neededReason, lastVerification: lastDay };
}
export const perimeterOf = (w: World) => w.systems.filter((s) => s.lifecycleStatus === 'active');

export function achievableSet(w: World, p: PlanRow): Set<string> {
  const out = new Set<string>();
  if (p.internalDays === null || p.externalDays === null) return out;
  let left = p.internalDays + p.externalDays;
  for (const it of ordered(w, p)) {
    if (it.days > left) break;
    left -= it.days;
    out.add(it.id);
  }
  return out;
}
export const hasResources = (p: PlanRow) => p.internalDays !== null && p.externalDays !== null;
export function coverageOf(w: World, p: PlanRow) {
  const items = itemsOf(w, p);
  const set = achievableSet(w, p);
  const needed = items.filter((i) => i.needed);
  const achievableNeeded = needed.filter((i) => set.has(i.id)).length;
  const verified = items.filter((i) => {
    const e = i.engagementId ? w.engagements.find((x) => x.id === i.engagementId) : null;
    return !!e?.reportIssuedAt && countable(w, e) && instantDay(e.reportIssuedAt)!.slice(0, 4) === String(p.year);
  }).length;
  const prevYear = p.year - 1;
  const prevVerified = new Set(w.engagements.filter((e) => e.reportIssuedAt && instantDay(e.reportIssuedAt)!.slice(0, 4) === String(prevYear) && countable(w, e)).map((e) => e.systemId)).size;
  const res = hasResources(p);
  return {
    perimeter: items.length,
    verifiable: items.length,
    needed: needed.length,
    achievable: set.size,
    achievableNeeded,
    gap: res ? needed.length - achievableNeeded : null,
    daysNeeded: needed.reduce((s, i) => s + i.days, 0),
    daysAvailable: res ? p.internalDays! + p.externalDays! : null,
    verified,
    previousYear: { year: prevYear, verified: prevVerified, perimeter: items.length },
  };
}
export function coverageSentence(w: World, p: PlanRow) {
  const c = coverageOf(w, p);
  if (!hasResources(p)) {
    return `${plural(c.perimeter, 'impiego in esercizio', 'impieghi in esercizio')} nel piano, ordinati per priorità; ${plural(c.needed, 'è necessario', 'sono necessari')} quest’anno. Indica le giornate disponibili: il divario si calcola da solo.`;
  }
  return `Necessari ${c.needed}, possibili ${c.achievableNeeded} con ${plural(c.daysAvailable ?? 0, 'giornata', 'giornate')}: ${c.gap === 0 ? 'nessuno resta scoperto' : `${c.gap === 1 ? 'ne resta scoperto 1' : `ne restano scoperti ${c.gap}`}. Decide il vertice`}.`;
}
export function planChecks(w: World, p: PlanRow) {
  const set = achievableSet(w, p);
  const planned = itemsOf(w, p).filter((i) => set.has(i.id));
  const q4 = planned.filter((i) => i.quarter === 'q4').length;
  const prev = w.findings.filter((f) => f.state === 'issued' && w.actionById.get(f.id)?.status === 'awaiting_decision');
  return [
    { key: 'quarters_spread', label: 'Verifiche non concentrate nell’ultimo trimestre (al massimo il 40%)', satisfied: planned.length === 0 || q4 / planned.length <= 0.4, detail: planned.length ? `${q4} su ${planned.length} nel quarto trimestre` : null },
    { key: 'previous_cycle', label: 'Rilievi delle verifiche precedenti con una decisione', satisfied: prev.length === 0, detail: prev.length ? `${plural(prev.length, 'rilievo aspetta', 'rilievi aspettano')} ancora una decisione` : null },
  ];
}
export const STANDARD = STANDARD_DAYS;

/* ---------------------------------------------------------------- condizioni dei passi (gate) */

export type Cond = { key: string; label: string; satisfied: boolean; detail: string | null };
const cond = (key: string, label: string, satisfied: boolean, detail: string | null = null): Cond => ({ key, label, satisfied, detail });
export const isText = (v: unknown, min = 1) => typeof v === 'string' && v.trim().length >= min;

/** Impieghi in esercizio che non sono nel piano (entrati dopo la generazione): si aggiungono finché il piano è in bozza. */
export function missingFromPerimeter(w: World, p: PlanRow) {
  const inPlan = new Set(itemsOf(w, p).map((i) => i.systemId));
  return perimeterOf(w).filter((s) => !inPlan.has(s.id));
}

export function planConditions(w: World, p: PlanRow, category: string): Cond[] {
  const items = itemsOf(w, p);
  const moved = items.filter((i) => i.overrideRationale !== null || i.adoptedRank !== i.computedRank);
  const missing = missingFromPerimeter(w, p);
  const base = [
    cond(
      'perimeter_complete',
      'Tutti gli impieghi in esercizio sono nel piano: nessuno escluso',
      missing.length === 0,
      missing.length ? `Non sono nel piano: ${missing.map((s) => s.name).join(', ')}${p.status === 'draft' ? ' — aggiorna il perimetro' : ''}` : null,
    ),
    cond('weights_frozen', 'Pesi della priorità fissati prima del calcolo', !!p.priorityWeights && p.priorityPolicyVersion >= 1),
  ];
  if (category === 'audit_plan') {
    return [
      ...base,
      cond('overrides_motivated', 'Ogni spostamento rispetto all’ordine calcolato è motivato', moved.filter((i) => i.overrideRationale !== null).every((i) => isText(i.overrideRationale, 10))),
      cond('resources', 'Giornate disponibili indicate: il divario è calcolato', hasResources(p), hasResources(p) ? null : 'Indica le giornate interne ed esterne'),
    ];
  }
  return [...base, cond('segregation', 'Chi approva non ha proposto il piano', true)];
}

export function stepConditions(w: World, e: EngagementRow, step: string): Cond[] {
  if (step === 'independence') {
    const people = [e.leadAuditorId, ...teamIds(w, e)];
    const decl = declarationsOf(w, e);
    const missing = people.filter((uid) => independenceStateOf(w, e, uid) === 'missing');
    // T-183: il registro si rilegge al momento (un coinvolgimento registrato dopo la dichiarazione conta)
    const notIndependent = people.filter((uid) => independenceStateOf(w, e, uid) === 'not_independent' || (independenceStateOf(w, e, uid) !== 'missing' && involvementsOf(w, uid, e.systemId).length > 0));
    const toAssess = people.filter((uid) => independenceStateOf(w, e, uid) === 'to_assess');
    const assessors = independenceAssessorsOf(w, e);
    const titleOk = people.every((uid) => {
      const d = decl.find((x) => x.userId === uid);
      return !!d && d.dataAccessDatedAt <= w.today && d.dataAccessDatedAt <= e.windowFrom;
    });
    const names = (ids: string[]) => ids.map((id) => nameOf(w, id)).join(', ');
    return [
      cond(
        'declarations',
        'Dichiarazione di ogni verificatore, nessun conflitto trovato, altri legami valutati',
        missing.length === 0 && notIndependent.length === 0 && toAssess.length === 0,
        missing.length
          ? `Manca la dichiarazione di ${names(missing)}`
          : notIndependent.length
            ? `Non indipendente: ${names(notIndependent)}. Chi conduce lo esclude dalla squadra`
            : toAssess.length
              ? `Altri legami dichiarati da ${names(toAssess)}: ${assessors.length ? `li valuta ${names(assessors.map((u) => u.id))}` : 'non c’è nessuno che possa valutarli (né un CAIO senza conflitti né un organo di vertice): chi conduce può solo escludere'}`
              : null,
      ),
      cond('data_title', 'Titolo di accesso ai dati registrato con data anteriore al lavoro sul campo', titleOk),
    ];
  }
  if (step === 'criteria') {
    const cr = criteriaOf(w, e);
    const sample = e.sample as { strata: { size: number }[]; techniques: string[] } | null;
    return [
      cond('criteria_declared', 'Criteri dichiarati', cr.length > 0),
      cond('criteria_communicated', 'Criteri comunicati al responsabile dell’impiego', !!e.criteriaCommunicatedAt),
      cond('sample', 'Campione definito, con lo strato di ogni gruppo di casi', !!sample && sample.strata.some((s) => s.size > 0)),
      cond('techniques', 'Almeno una tecnica oltre l’esame dei documenti', !!sample && sample.techniques.some((x) => x !== 'document_review')),
    ];
  }
  if (step === 'fieldwork') {
    const o = outcomesOf(w, e);
    const missing = criteriaOf(w, e).filter((c) => {
      const x = o.get(c.key);
      return !x || (x.outcome !== 'not_assessable' && x.evidenceDocumentIds.length === 0);
    });
    return [cond('criteria_assessed', 'Ogni criterio ha un esito con le prove', missing.length === 0, missing.length ? `${plural(missing.length, 'criterio', 'criteri')} senza esito o senza prova` : null)];
  }
  if (step === 'reporting') {
    const fs = findingsOf(w, e);
    const o = outcomesOf(w, e);
    const unmet = criteriaOf(w, e).filter((c) => o.get(c.key)?.outcome === 'not_met' && !fs.some((f) => f.criterionKey === c.key));
    return [
      cond('findings_complete', 'Ogni rilievo ha fatto, prova, criterio dichiarato, grado e criterio di chiusura proposto', fs.every((f) => isText(f.fact, 20) && f.evidenceDocumentIds.length > 0 && !!GRADE_LABEL[f.grade] && isText(f.proposedClosureCriterion, 10))),
      cond('unmet_have_findings', 'Ogni criterio non soddisfatto ha un rilievo', unmet.length === 0, unmet.length ? `Senza rilievo: ${unmet.map((c) => c.key).join(', ')}` : null),
      ...(e.kind === 'oversight_effectiveness' ? [cond('judgement', 'Giudizio sull’effettività della sorveglianza', !!e.effectivenessJudgement)] : []),
    ];
  }
  if (step === 'follow_up') {
    const waiting = findingsOf(w, e).filter((f) => f.state === 'issued' && !f.decisionKind);
    return [cond('findings_decided', 'Ogni rilievo ha una decisione espressa: azione, accettazione del rischio o non pertinenza', waiting.length === 0, waiting.length ? `${plural(waiting.length, 'rilievo aspetta', 'rilievi aspettano')} una decisione` : null)];
  }
  return [];
}

/* ---------------------------------------------------------------- visibilità */

/** Una persona ha un'attività aperta del presidio su questo oggetto: deve poterlo leggere per decidere. */
export const hasOpenTaskOn = (w: World, uid: string, subjectId: string) => w.openTasks.some((t) => t.subjectId === subjectId && t.assigneeId === uid);
/**
 * T-198 (audit-0.6.0): livello di lettura di una verifica.
 * - `full`: chi la legge per ruolo (CAIO, Compliance, Security, auditor), chi conduce, la squadra che ha accettato
 *   l'invito (o dichiarato), il responsabile dell'impiego;
 * - `minimal`: chi è solo invitato in squadra, chi ha un'attività aperta sulla verifica, il vertice chiamato a valutare
 *   un legame o ad annullare una verifica sospesa: vede solo ciò che serve per l'attività;
 * - `null`: nessuna lettura.
 */
export function engagementAccess(w: World, p: Pick<Principal, 'userId' | 'role'>, e: EngagementRow): 'full' | 'minimal' | null {
  if (FULL_READERS.includes(p.role) || e.leadAuditorId === p.userId) return 'full';
  if (isTeam(w, e, p.userId)) return isPendingMember(w, e, p.userId) ? 'minimal' : 'full';
  if (p.role === 'system_owner' && sysOwner(w, e.systemId) === p.userId) return 'full';
  return canSeeEngagementMinimal(w, p, e) ? 'minimal' : null;
}
function canSeeEngagementMinimal(w: World, p: Pick<Principal, 'userId' | 'role'>, e: EngagementRow) {
  if (hasOpenTaskOn(w, p.userId, e.id)) return true;
  if (p.role === 'board')
    return (
      pendingAssessmentFor(w, e, p.userId) ||
      e.cancelledBy === p.userId ||
      // il vertice che è l'unico ammesso ad annullare una verifica sospesa
      (e.status === 'suspended' && engagementCancellersOf(w, e).some((u) => u.id === p.userId))
    );
  return false;
}
/** Qualunque lettura (intera o minima). */
export function canSeeEngagement(w: World, p: Pick<Principal, 'userId' | 'role'>, e: EngagementRow) {
  return engagementAccess(w, p, e) !== null;
}
export function canSeeFinding(w: World, p: Pick<Principal, 'userId' | 'role'>, f: FindingRow) {
  const e = engagementOf(w, f);
  if (f.state !== 'issued') return isWorkingTeam(w, e, p.userId);
  if (FULL_READERS.includes(p.role) || isWorkingTeam(w, e, p.userId)) return true;
  // T-185: il vertice vede i rilievi su cui è l'unico ammesso ad accettare il rischio, e quelli su cui l'ha accettato
  // T-195 (segnalazione del frontend): chi ha un'attività aperta sul rilievo (es. escalation della ricorrenza al
  // vertice) legge ciò su cui deve decidere
  if (hasOpenTaskOn(w, p.userId, f.id)) return true;
  if (p.role === 'board') return f.decisionBy === p.userId || (findingAwaiting(w, f) && riskAcceptorsOf(w, f).some((u) => u.id === p.userId));
  const a = w.actionById.get(f.id);
  return sysOwner(w, e.systemId) === p.userId || a?.ownerId === p.userId;
}

/* ---------------------------------------------------------------- chi valuta, chi accetta (T-183, T-185) */

/**
 * T-183: chi valuta una dichiarazione con altri legami. Il CAIO governa il programma: valuta lui, se non è in conflitto
 * con la verifica (non è responsabile dell'impiego verificato, non è in squadra). Senza un CAIO ammesso, l'organo di
 * vertice. Mai chi dichiara né chi è verificato.
 */
export function independenceAssessorsOf(w: World, e: EngagementRow, declarantId?: string): UserLite[] {
  // T-192: mai una parte verificata (responsabile, chi decide sui rilievi, chi deve rispondere a richieste di prove)
  const parties = verifiedPartiesOf(w, e.systemId);
  const declarant = partiesInWorld(w, [declarantId]);
  const ok = (u: UserLite) => !declarant.has(u.id) && !parties.has(u.id) && !teamLinked(w, e, u.id) && !everLinked(w, e, u.id);
  return governing(w.users, ok);
}
/**
 * T-193 (audit-0.5.0): chi può annullare una verifica, con una decisione esplicita, motivata e registrata: un CAIO non
 * in conflitto (non parte verificata, mai stato in squadra), altrimenti un membro del vertice nelle stesse condizioni.
 * Mai il responsabile dell'impiego né un'altra parte verificata.
 */
export function engagementCancellersOf(w: World, e: EngagementRow): UserLite[] {
  const parties = verifiedPartiesOf(w, e.systemId);
  const lead = partiesInWorld(w, [e.leadAuditorId]);
  const ok = (u: UserLite) => !parties.has(u.id) && !everLinked(w, e, u.id) && !lead.has(u.id);
  return governing(w.users, ok);
}
/**
 * T-189: parti verificate di un impiego — il responsabile; e, se c'è una verifica aperta o pianificata sull'impiego,
 * chi decide sui rilievi, i responsabili delle azioni aperte nate dai rilievi e chi deve rispondere a richieste di prove.
 */
export function verifiedPartiesOf(w: World, systemId: string): Set<string> {
  // giro 20/21 (T-215/T-216/T-221): chi è legato per origine, a catena e nei due versi, a una parte verificata lo è anche lui (origins.ts)
  return expandSetWithEdges(w.originEdges, directVerifiedPartiesOf(w, systemId), now());
}
/** Persone legate per origine (a catena, nei due versi: origini e «creature») a una persona, dal mondo già caricato. */
export function originsInWorld(w: World, userId: string): Set<string> {
  if (!w.originEdges?.length) return new Set();
  const out = ancestors(w.originEdges, userId, now());
  for (const id of descendants(w.originEdges, [userId], now()).keys()) out.add(id);
  out.delete(userId);
  return out;
}
/** Giro 23 (T-229): parti in causa di un atto, estese per origine nei due versi (a catena, 12 mesi), dal mondo già caricato. */
export function partiesInWorld(w: World, ids: Array<string | null | undefined>): Set<string> {
  const base = new Set<string>();
  for (const id of ids) if (id) base.add(id);
  return expandSetWithEdges(w.originEdges, base, now());
}
/**
 * Giro 23 (T-229): «in squadra» e «mai stato in squadra» per le SCELTE e i RIFIUTI (chi decide, chi accetta, chi annulla):
 * anche chi è legato per origine a un membro. Non concede poteri di squadra: per quelli resta `isTeam`.
 */
export const teamLinked = (w: World, e: EngagementRow, uid: string) => isTeam(w, e, uid) || [...originsInWorld(w, uid)].some((x) => isTeam(w, e, x));
export const everLinked = (w: World, e: EngagementRow, uid: string) => everMember(w, e, uid) || [...originsInWorld(w, uid)].some((x) => everMember(w, e, x));
function directVerifiedPartiesOf(w: World, systemId: string): Set<string> {
  const out = new Set<string>();
  const owner = sysOwner(w, systemId);
  if (owner) out.add(owner);
  const open = w.engagements.filter((e) => e.systemId === systemId && !['closed', 'cancelled'].includes(e.status));
  const planned = w.items.some((i) => i.systemId === systemId && !i.engagementId && w.plans.some((p) => p.id === i.planId && p.status !== 'closed'));
  if (open.length || planned) {
    const d = deciderFor(w, systemId);
    if (d) out.add(d);
  }
  for (const e of open) {
    for (const f of findingsOf(w, e)) {
      const a = w.actionById.get(f.id);
      if (a?.ownerId && ['awaiting_decision', 'open', 'declared_done', 'under_review'].includes(a.status)) out.add(a.ownerId);
    }
    for (const r of requestsOf(w, e)) if (r.status === 'open' && r.assigneeId) out.add(r.assigneeId);
  }
  return out;
}
/** T-189: proposte e richieste di revoca pendenti al più per persona (chi propone, e chi ne è interessato). */
export const INVOLVEMENT_PENDING_LIMIT = 10;
export const INVOLVEMENT_PROPOSERS = ['caio', 'compliance'];
/** Il coinvolgimento aspetta una decisione: proposta da confermare, oppure revoca chiesta e non ancora decisa. */
export const involvementPending = (x: InvolvementRow): 'record' | 'revocation' | null =>
  x.status === 'proposed' ? 'record' : x.status === 'confirmed' && !x.revokedAt && x.revocationRequestedBy ? 'revocation' : null;
/**
 * T-189: chi conferma (o respinge) una proposta o una richiesta di revoca: un CAIO non in conflitto con l'impiego (non
 * parte verificata), altrimenti un membro del vertice. Mai chi propone, mai la persona interessata.
 */
export function involvementConfirmersOf(w: World, x: Pick<InvolvementRow, 'systemId' | 'userId'>, proposerId: string | null): UserLite[] {
  const parties = verifiedPartiesOf(w, x.systemId);
  const involved = partiesInWorld(w, [x.userId, proposerId]);
  const ok = (u: UserLite) => !involved.has(u.id) && !parties.has(u.id);
  return governing(w.users, ok);
}

/** C'è una dichiarazione da valutare che spetta a questa persona. */
export function pendingAssessmentFor(w: World, e: EngagementRow, uid: string) {
  if (e.status !== 'independence') return false;
  return declarationsOf(w, e).some((d) => independenceStateOf(w, e, d.userId) === 'to_assess' && independenceAssessorsOf(w, e, d.userId).some((u) => u.id === uid));
}
/** Chi può leggere il testo degli altri legami: la squadra e chi li valuta (mai chi è verificato). */
export function canReadOtherLinks(w: World, p: Pick<Principal, 'userId' | 'role'>, e: EngagementRow, declarantId: string) {
  if (p.userId === declarantId || isTeam(w, e, p.userId)) return true;
  return independenceAssessorsOf(w, e, declarantId).some((u) => u.id === p.userId);
}

const findingAwaiting = (w: World, f: FindingRow) => f.state === 'issued' && w.actionById.get(f.id)?.status === 'awaiting_decision' && !pertinencePending(f);
/**
 * T-185 (SoD-AUD-4): nessuno accetta il rischio su ciò di cui è responsabile o su cui ha deciso. Ammessi: un CAIO che
 * non è responsabile dell'impiego verificato, non è chi deve decidere sul rilievo (responsabile dell'azione) e non è in
 * squadra; se non c'è, l'organo di vertice (board). Senza nessuno l'accettazione non è disponibile: restano la
 * correzione e la non pertinenza.
 */
export function riskAcceptorsOf(w: World, f: FindingRow): UserLite[] {
  const e = engagementOf(w, f);
  const a = w.actionById.get(f.id);
  const excluded = partiesInWorld(w, [sysOwner(w, e.systemId), a?.ownerId, e.leadAuditorId, f.createdBy, f.pertinence?.proposedBy]);
  const ok = (u: UserLite) => !excluded.has(u.id) && !teamLinked(w, e, u.id) && !everLinked(w, e, u.id);
  return governing(w.users, ok);
}

/* ---------------------------------------------------------------- rilievi */

export function findingStatus(w: World, f: FindingRow): { key: string; label: string } {
  if (f.state === 'draft') return { key: 'draft', label: 'In bozza nel rapporto' };
  const a = w.actionById.get(f.id);
  if (f.pertinence && f.pertinence.outcome === null) return { key: 'pertinence_review', label: 'Non pertinenza da valutare' };
  if (!a || a.status === 'awaiting_decision') return { key: 'awaiting_decision', label: 'Aspetta una decisione' };
  if (a.status === 'not_pertinent') return { key: 'not_pertinent', label: 'Non pertinente' };
  if (a.status === 'risk_accepted') return { key: 'risk_accepted', label: 'Rischio accettato' };
  if (a.status === 'closed') return { key: 'closed', label: 'Chiuso con verifica' };
  if (a.status === 'declared_done') return { key: 'to_verify', label: 'Da verificare' };
  return { key: 'in_progress', label: 'Azione in corso' };
}
export const pertinencePending = (f: FindingRow) => !!f.pertinence && f.pertinence.outcome === null;
export const overdueDecision = (w: World, f: FindingRow) =>
  f.state === 'issued' && !f.decisionKind && !pertinencePending(f) && !!f.decisionDueDate && f.decisionDueDate < w.today && w.actionById.get(f.id)?.status === 'awaiting_decision';
export const maxDueOf = (w: World, f: FindingRow) => addDaysTo(f.decisionAt && f.decisionKind === 'action' ? instantDay(f.decisionAt)! : w.today, GRADE_TERM[f.grade] ?? 365);

export function findingPermissions(w: World, p: Pick<Principal, 'userId' | 'role'>, f: FindingRow) {
  const e = engagementOf(w, f);
  const a = w.actionById.get(f.id);
  const awaiting = f.state === 'issued' && a?.status === 'awaiting_decision' && !pertinencePending(f);
  const titled = p.userId === a?.ownerId || p.userId === sysOwner(w, e.systemId) || DECIDER_ROLES.includes(p.role);
  const acceptors = awaiting ? riskAcceptorsOf(w, f) : [];
  // SoD-AUD-3: chi verifica (auditor o membro della squadra) non decide sui propri rilievi
  const decides = awaiting && titled && p.role !== 'auditor' && !teamLinked(w, e, p.userId);
  const reviewer = f.pertinence?.reviewerId ?? null;
  return {
    canDecideAction: decides,
    canProposeNotPertinent: decides,
    canAcceptRisk: awaiting && !f.isLegalBreach && acceptors.some((u) => u.id === p.userId),
    riskAcceptanceNote: !awaiting
      ? null
      : f.isLegalBreach
        ? 'Si può accettare un rischio, non un inadempimento: questo rilievo riguarda un obbligo di legge.'
        : acceptors.length === 0
          ? 'Nessuno può accettare il rischio su questo rilievo: chi governa il programma è responsabile dell’impiego o ha deciso, e non c’è un organo di vertice. Restano la correzione e la non pertinenza.'
          : acceptors.some((u) => u.id === p.userId)
            ? null
            : p.role === 'caio'
              ? `Non puoi accettare il rischio su un impiego di cui sei responsabile o su cui hai deciso: lo può fare ${acceptors.map((u) => u.name).join(', ')}${acceptors[0].role === 'board' ? ' (organo di vertice)' : ''}. Tu puoi decidere la correzione o proporre la non pertinenza.`
              : `Accettare il rischio spetta a ${acceptors.map((u) => u.name).join(', ')}${acceptors[0].role === 'board' ? ' (organo di vertice)' : ' (CAIO)'}.`,
    canReviewPertinence: pertinencePending(f) && p.role === 'auditor' && !partiesInWorld(w, [f.pertinence!.proposedBy]).has(p.userId) && p.userId === reviewer,
  };
}

/** Chi decide su un rilievo all'emissione: il responsabile dell'impiego, altrimenti il primo CAIO attivo. */
export function deciderFor(w: World, systemId: string): string | null {
  const owner = sysOwner(w, systemId);
  const ou = owner ? w.userById.get(owner) : null;
  if (ou?.active && !['auditor', 'board'].includes(ou.role)) return ou.id;
  return assignableUsers(w).find((u) => u.role === 'caio')?.id ?? null;
}

/* ---------------------------------------------------------------- permessi della verifica */

export function engagementPermissions(w: World, p: Pick<Principal, 'userId' | 'role'>, e: EngagementRow) {
  const lead = p.userId === e.leadAuditorId;
  // T-198: chi è solo invitato non lavora sulla verifica finché non accetta (dichiarare vale come accettazione)
  const pending = isPendingMember(w, e, p.userId);
  const team = isTeam(w, e, p.userId) && !pending;
  const open = e.status !== 'closed' && e.status !== 'cancelled';
  const cr = criteriaOf(w, e);
  const stepOpen = !!openTask(w, e.stepTaskId);
  return {
    canDeclare: e.status === 'independence' && (team || pending) && !declarationsOf(w, e).some((d) => d.userId === p.userId),
    canManageTeam: lead && ['independence', 'criteria'].includes(e.status),
    canEditCriteria: lead && e.status === 'criteria' && !e.criteriaCommunicatedAt,
    canCommunicate: lead && e.status === 'criteria' && !e.criteriaCommunicatedAt && cr.length > 0,
    canEditSample: lead && e.status === 'criteria',
    canRecordOutcomes: team && e.status === 'fieldwork',
    canRequestEvidence: lead && ['criteria', 'fieldwork'].includes(e.status),
    canUploadDocument: open && ((team && ['criteria', 'fieldwork', 'reporting'].includes(e.status)) || requestsOf(w, e).some((r) => r.status === 'open' && r.assigneeId === p.userId)),
    canAddFindings: team && e.status === 'reporting',
    canIssueReport: lead && e.status === 'reporting',
    // chi conduce; dopo il rapporto anche l'auditor a cui è passato il seguito (chi conduceva è disattivato)
    canCompleteStep: (lead || (e.status === 'follow_up' && openTask(w, e.stepTaskId)?.assigneeId === p.userId)) && stepOpen && e.status !== 'reporting',
    /** T-183: valutare una dichiarazione con altri legami (CAIO senza conflitti, altrimenti il vertice). */
    canAssessIndependence: pendingAssessmentFor(w, e, p.userId),
    /** T-183: chi conduce esclude dalla squadra chi è in conflitto o ha legami da valutare (escludere non riduce la tutela). */
    canExcludeMembers: lead && e.status === 'independence',
    /** T-193: annullare la verifica con decisione motivata (CAIO non in conflitto, altrimenti il vertice), prima del rapporto. */
    canCancel: open && !e.reportIssuedAt && engagementCancellersOf(w, e).some((u) => u.id === p.userId),
    /** T-198: invito alla squadra — accetta, rifiuta (fino alla partenza del lavoro sul campo). */
    canAcceptInvitation: pending,
    canDeclineInvitation: canDeclineInvitation(w, e, p.userId),
    /** T-198: togliere persone dalla squadra con motivazione (CAIO non in conflitto, altrimenti il vertice). */
    canRemoveMembers: open && teamIds(w, e).length > 0 && engagementCancellersOf(w, e).some((u) => u.id === p.userId),
  };
}

export { auToday };
