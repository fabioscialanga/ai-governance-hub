/**
 * T-178 (sorv-0.2.1): le voci di registro che riguardano il presidio «Sorveglianza umana» seguono le stesse regole di
 * visibilità del presidio (S.2) anche fuori dalle sue rotte: registro dell'impiego (`GET /systems/:id/audit-trail`) e
 * registro dell'organizzazione (`GET /audit-trail`).
 *
 * Voci del presidio:
 * - `entityType = decision_point` (ogni `oversight.*` del punto) → solo a chi vede il punto (`canSeePoint`);
 * - `entityType = time_data_basis` → ruoli di lettura piena e responsabile dell'impiego della base;
 * - altre voci `oversight.*` (documenti, policy interna, import CSV: senza impiego) → solo ruoli di lettura piena;
 * - attività e decisioni sulle attività di un punto (`task.completed`, `decision.recorded`, con motivazioni) → solo a
 *   chi vede l'attività (`canSeeTask`: assegnatario, richiedente, chi l'ha chiusa, o chi vede il punto);
 * - azioni nate dal presidio (`originType = oversight`) → solo a chi vede l'azione (`canSeeAction`).
 * Le altre voci non cambiano. I ruoli di lettura piena (CAIO, Compliance, Security, Auditor) vedono tutto.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { aiSystems, auditEvents, tasks } from '../db/schema.js';
import { actions } from '../db/schema-mvp2.js';
import { decisionPoints, oversightAssignments } from '../db/schema-oversight.js';
import { canSeeTask } from '../workflow/task-visibility.js';
import { canSeeAction } from '../actions/view.js';
import { canSeePoint, FULL_READERS, has } from './data.js';
import { canSeeEngagement, canSeeFinding, isPendingMember, isWorkingTeam, loadWorld as loadAssuranceWorld } from '../assurance/model.js';

type EventRow = typeof auditEvents.$inferSelect;

const OVERSIGHT_ENTITY = new Set(['decision_point', 'time_data_basis', 'oversight_document', 'oversight_settings', 'oversight_import']);
const isOversightEvent = (e: EventRow) => e.action.startsWith('oversight.') || OVERSIGHT_ENTITY.has(e.entityType);
const taskIdOf = (e: EventRow): string | null => {
  if (e.entityType === 'task') return e.entityId;
  if (e.entityType === 'decision') {
    const id = (e.after as { taskId?: unknown } | null)?.taskId;
    return typeof id === 'string' ? id : null;
  }
  return null;
};

export async function filterAuditForViewer(db: Executor, p: Principal, input: EventRow[]): Promise<EventRow[]> {
  // audit-0.2.0: prima le regole del presidio «Verifiche indipendenti» (valgono anche per i ruoli di lettura piena)
  const rows = await filterAssuranceAudit(db, p, input);
  if (rows.length === 0 || has(p, FULL_READERS)) return rows;
  const t = p.tenantId;
  const taskIds = [...new Set(rows.map(taskIdOf).filter((x): x is string => !!x))];
  const taskRows = taskIds.length ? await db.select().from(tasks).where(and(eq(tasks.tenantId, t), inArray(tasks.id, taskIds))) : [];
  const taskById = new Map(taskRows.map((x) => [x.id, x]));
  const actionIds = [...new Set(rows.filter((e) => e.entityType === 'action' && e.entityId).map((e) => e.entityId!))];
  const actionRows = actionIds.length ? await db.select().from(actions).where(and(eq(actions.tenantId, t), inArray(actions.id, actionIds), eq(actions.originType, 'oversight'))) : [];
  const actionById = new Map(actionRows.map((x) => [x.id, x]));
  const pointIds = [...new Set(rows.filter((e) => e.entityType === 'decision_point' && e.entityId).map((e) => e.entityId!))];
  const points = pointIds.length ? await db.select({ id: decisionPoints.id, systemId: decisionPoints.systemId }).from(decisionPoints).where(and(eq(decisionPoints.tenantId, t), inArray(decisionPoints.id, pointIds))) : [];
  const asg = pointIds.length ? await db.select().from(oversightAssignments).where(and(eq(oversightAssignments.tenantId, t), inArray(oversightAssignments.decisionPointId, pointIds))) : [];
  const systemIds = [...new Set([...points.map((x) => x.systemId), ...rows.map((e) => e.systemId).filter((x): x is string => !!x)])];
  const owners = new Map(
    (systemIds.length ? await db.select({ id: aiSystems.id, ownerId: aiSystems.ownerId }).from(aiSystems).where(and(eq(aiSystems.tenantId, t), inArray(aiSystems.id, systemIds))) : []).map((s) => [s.id, s.ownerId]),
  );
  const pointVisible = new Map<string, boolean>();
  for (const pt of points) pointVisible.set(pt.id, canSeePoint(p, owners.get(pt.systemId) ?? null, { assignments: asg.filter((a) => a.decisionPointId === pt.id) }));

  const out: EventRow[] = [];
  for (const e of rows) {
    if (isOversightEvent(e)) {
      if (e.entityType === 'decision_point') {
        if (e.entityId && pointVisible.get(e.entityId)) out.push(e);
      } else if (e.entityType === 'time_data_basis') {
        if (p.role === 'system_owner' && e.systemId && owners.get(e.systemId) === p.userId) out.push(e);
      }
      continue;
    }
    const tid = taskIdOf(e);
    const task = tid ? taskById.get(tid) : undefined;
    if (task && (task.subjectType === 'decision_point' || task.module === 'oversight')) {
      if (await canSeeTask(db, p, task)) out.push(e);
      continue;
    }
    const action = e.entityType === 'action' && e.entityId ? actionById.get(e.entityId) : undefined;
    if (action) {
      if (await canSeeAction(db, p, action)) out.push(e);
      continue;
    }
    out.push(e);
  }
  return out;
}

/**
 * Verifiche indipendenti (audit-0.2.0, V.9): le voci del presidio seguono la visibilità del presidio.
 * - `audit_engagement`: a chi vede la verifica; bozze di rilievo scritte o ritirate (`audit.finding_drafted|withdrawn`)
 *   solo alla squadra;
 * - `audit_plan`: ruoli di lettura piena e board;
 * - `audit_involvement` (audit-0.3.0): coinvolgimenti registrati o revocati, solo ruoli di lettura piena;
 * - azioni nate dai rilievi (`originType = audit_finding`): a chi vede il rilievo;
 * - attività e decisioni delle attività del presidio: a chi vede l'attività.
 */
const ASSURANCE_ENTITY = new Set(['audit_engagement', 'audit_plan', 'audit_involvement']);
/** T-183: il registro dei coinvolgimenti lo leggono solo i ruoli di lettura piena (come GET /audit/involvements). */
const INVOLVEMENT_READERS = ['caio', 'compliance', 'security', 'auditor'];
const DRAFT_ONLY = new Set(['audit.finding_drafted', 'audit.finding_withdrawn']);
const PLAN_READERS = ['caio', 'compliance', 'security', 'auditor', 'board'];
export async function filterAssuranceAudit(db: Executor, p: Principal, rows: EventRow[]): Promise<EventRow[]> {
  if (rows.length === 0) return rows;
  const actionIds = [...new Set(rows.filter((e) => e.entityType === 'action' && e.entityId).map((e) => e.entityId!))];
  const findingActions = actionIds.length ? await db.select({ id: actions.id }).from(actions).where(and(eq(actions.tenantId, p.tenantId), inArray(actions.id, actionIds), eq(actions.originType, 'audit_finding'))) : [];
  const taskIds = [...new Set(rows.map(taskIdOf).filter((x): x is string => !!x))];
  const auTasks = taskIds.length ? await db.select().from(tasks).where(and(eq(tasks.tenantId, p.tenantId), inArray(tasks.id, taskIds), eq(tasks.module, 'assurance'))) : [];
  const relevant = rows.some((e) => ASSURANCE_ENTITY.has(e.entityType)) || findingActions.length > 0 || auTasks.length > 0;
  if (!relevant) return rows;
  const w = await loadAssuranceWorld(db, p.tenantId);
  const fa = new Set(findingActions.map((x) => x.id));
  const taskById = new Map(auTasks.map((x) => [x.id, x]));
  const out: EventRow[] = [];
  for (const e of rows) {
    if (e.entityType === 'audit_engagement') {
      const eng = w.engagements.find((x) => x.id === e.entityId);
      if (!eng) continue;
      // T-198: chi è solo invitato in squadra non legge la storia della verifica finché non accetta
      if (DRAFT_ONLY.has(e.action) ? isWorkingTeam(w, eng, p.userId) : canSeeEngagement(w, p, eng) && !isPendingMember(w, eng, p.userId)) out.push(e);
      continue;
    }
    if (e.entityType === 'audit_plan') {
      if (PLAN_READERS.includes(p.role)) out.push(e);
      continue;
    }
    if (e.entityType === 'audit_involvement') {
      if (INVOLVEMENT_READERS.includes(p.role)) out.push(e);
      continue;
    }
    if (e.entityType === 'action' && e.entityId && fa.has(e.entityId)) {
      const f = w.findings.find((x) => x.id === e.entityId);
      if (f && canSeeFinding(w, p, f)) out.push(e);
      continue;
    }
    const tid = taskIdOf(e);
    const task = tid ? taskById.get(tid) : undefined;
    if (task) {
      if (await canSeeTask(db, p, task)) out.push(e);
      continue;
    }
    out.push(e);
  }
  return out;
}
