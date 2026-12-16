/**
 * giro 18 (voce 9): SOLLECITO di un'attività aperta.
 *
 * Chi può sollecitare: chi ASPETTA l'attività (chi l'ha chiesta, chi ha proposto ciò che si decide, il responsabile
 * dell'impiego a cui si riferisce) oppure chi GOVERNA (CAIO, Compliance). Mai chi ce l'ha in carico, e solo se vede
 * l'attività.
 * Limiti (letti dalle righe di `task_nudges`, solo aggiunte):
 * - per attività: un sollecito ogni `NUDGE_TASK_HOURS` ore, da chiunque (409 NUDGE_TOO_SOON, con `nextAllowedAt`);
 * - per persona: chi sollecita può sollecitare la stessa persona al massimo `NUDGE_PER_PERSON_DAY` volte al giorno
 *   (409 NUDGE_PERSON_LIMIT);
 * - tetto giornaliero: al massimo `NUDGE_DAILY_CAP` solleciti al giorno per chi sollecita (409 NUDGE_DAILY_CAP).
 * Effetti: una riga, un evento `task.nudged` nel registro e un avviso a chi ha l'attività (link all'attività, testo pronto).
 *
 * Giro 19 (T-213):
 * - chi può sollecitare lo decide il punto unico (`decide(w, actor, 'task.nudge', …)` in `policy.ts`): la PARTE
 *   VERIFICATA non sollecita l'auditor sul lavoro di verifica (SoD-AUD-11), nemmeno chi aspetta l'attività;
 * - niente messaggio libero: solo una delle frasi predefinite `NUDGE_PHRASES` (si salva la chiave);
 * - chi governa (CAIO) non è bloccato 24 ore dal sollecito di un'altra persona: per lui conta solo il proprio.
 */
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import type { Tx, Executor } from '../db/client.js';
import { aiSystems, taskNudges, users, type tasks } from '../db/schema.js';
import type { Principal } from '../auth/types.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { AppError, conflict, forbidden } from '../errors.js';
import { now } from '../util/clock.js';

type TaskRow = typeof tasks.$inferSelect;

export const NUDGE_TASK_HOURS = 24;
export const NUDGE_PER_PERSON_DAY = 3;
export const NUDGE_DAILY_CAP = 10;
const HOUR = 3_600_000;
/** Frasi predefinite del sollecito (si salva la chiave; il testo è del server). */
export const NUDGE_PHRASES: Record<string, string> = {
  decision_needed: 'Serve una decisione.',
  deadline_close: 'La scadenza è vicina.',
  work_blocked: 'Il lavoro è fermo in attesa di questa attività.',
  info_ready: 'Le informazioni che servono sono pronte.',
};
export const phraseOf = (key: string | null | undefined) => (key ? NUDGE_PHRASES[key] ?? null : null);

const fmt = (d: Date) => d.toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

/** Perché chi guarda può (o non può) sollecitare: `null` se può (punto unico: `decide(…, 'task.nudge', …)`). */
async function whyNot(db: Executor, p: Principal, t: TaskRow): Promise<{ why: string; status: number; code: string; details?: Record<string, unknown> } | null> {
  if (t.status !== 'open') return { why: 'L’attività non è più aperta', status: 409, code: 'TASK_NOT_NUDGEABLE' };
  if (!t.assigneeId) return { why: 'L’attività non ha ancora una persona a cui è assegnata', status: 409, code: 'TASK_NOT_NUDGEABLE' };
  const [to] = await db.select({ active: users.active, role: users.role }).from(users).where(and(eq(users.tenantId, p.tenantId), eq(users.id, t.assigneeId)));
  if (!to?.active) return { why: 'La persona a cui è assegnata non è attiva', status: 403, code: 'FORBIDDEN' };
  let ownerId: string | null = null;
  if (t.systemId) {
    const [s] = await db.select({ ownerId: aiSystems.ownerId }).from(aiSystems).where(and(eq(aiSystems.tenantId, p.tenantId), eq(aiSystems.id, t.systemId)));
    ownerId = s?.ownerId ?? null;
  }
  const { decide } = await import('./policy.js');
  const { loadWorld } = await import('../assurance/model.js');
  const auditWork = t.module === 'assurance' || (t.subjectType ?? '').startsWith('audit_') || to.role === 'auditor';
  const w = await loadWorld(db, p.tenantId);
  const d = decide(w, p, 'task.nudge', { task: { assigneeId: t.assigneeId, requestedBy: t.requestedBy, assessedBy: t.assessedBy, systemId: t.systemId, ownerId, auditWork } });
  return d.allowed ? null : { why: d.reason, status: d.status ?? 403, code: d.code ?? 'FORBIDDEN', details: d.details };
}

/** Dati del sollecito per il dettaglio dell'attività (chi guarda vede anche se può sollecitare e da quando). */
export async function nudgeView(db: Executor, p: Principal, t: TaskRow) {
  const rows = await db.select().from(taskNudges).where(and(eq(taskNudges.tenantId, p.tenantId), eq(taskNudges.taskId, t.id))).orderBy(desc(taskNudges.createdAt));
  const last = rows[0] ?? null;
  const no = await whyNot(db, p, t);
  const why = no?.why ?? null;
  // T-213: per chi governa conta solo il proprio sollecito
  const mineLast = p.role === 'caio' ? rows.find((r) => r.fromUserId === p.userId) ?? null : last;
  const next = mineLast ? new Date(mineLast.createdAt.getTime() + NUDGE_TASK_HOURS * HOUR) : null;
  const soon = !!next && next.getTime() > now().getTime();
  let lastByName: string | null = null;
  if (last) {
    const [u] = await db.select({ name: users.name }).from(users).where(and(eq(users.tenantId, p.tenantId), eq(users.id, last.fromUserId)));
    lastByName = u?.name ?? null;
  }
  return {
    lastNudgeAt: last ? last.createdAt.toISOString() : null,
    lastNudgeByName: lastByName,
    nudgeCount: rows.length,
    canNudge: !why && !soon,
    nudgeAvailableAt: soon ? next!.toISOString() : null,
    nudgeBlockedReason: why ?? (soon ? `L’attività è già stata sollecitata: di nuovo dal ${fmt(next!)}` : null),
    lastNudgeMessage: phraseOf(last?.message),
    nudgePhrases: Object.entries(NUDGE_PHRASES).map(([key, text]) => ({ key, text })),
  };
}

export async function nudgeTask(db: Tx, p: Principal, t: TaskRow, messageKey: string | null) {
  const no = await whyNot(db, p, t);
  if (no) {
    if (no.status === 409) throw conflict(no.code, no.why);
    if (no.code === 'SEGREGATION_OF_DUTIES') throw new AppError(403, no.code, no.why, no.details ?? {});
    throw forbidden(no.why);
  }
  const message = phraseOf(messageKey);
  // un sollecito alla volta per attività: la riga dell'attività si blocca, due richieste insieme non passano entrambe
  await db.execute(sql`select 1 from tasks where tenant_id = ${p.tenantId} and id = ${t.id} for update`);
  const at = now();
  // T-213: chi governa (CAIO) non è bloccato dal sollecito di un'altra persona: per lui conta solo il proprio
  const [last] = await db
    .select()
    .from(taskNudges)
    .where(and(eq(taskNudges.tenantId, p.tenantId), eq(taskNudges.taskId, t.id), ...(p.role === 'caio' ? [eq(taskNudges.fromUserId, p.userId)] : [])))
    .orderBy(desc(taskNudges.createdAt))
    .limit(1);
  if (last && at.getTime() - last.createdAt.getTime() < NUDGE_TASK_HOURS * HOUR) {
    const next = new Date(last.createdAt.getTime() + NUDGE_TASK_HOURS * HOUR);
    throw conflict('NUDGE_TOO_SOON', `L’attività è già stata sollecitata il ${fmt(last.createdAt)}: si può sollecitare di nuovo dal ${fmt(next)}.`, {
      lastNudgeAt: last.createdAt.toISOString(),
      nextAllowedAt: next.toISOString(),
      hours: NUDGE_TASK_HOURS,
    });
  }
  const dayAgo = new Date(at.getTime() - 24 * HOUR);
  const mine = await db
    .select({ toUserId: taskNudges.toUserId, createdAt: taskNudges.createdAt })
    .from(taskNudges)
    .where(and(eq(taskNudges.tenantId, p.tenantId), eq(taskNudges.fromUserId, p.userId), gte(taskNudges.createdAt, dayAgo)))
    .orderBy(taskNudges.createdAt);
  if (mine.length >= NUDGE_DAILY_CAP) {
    const next = new Date(mine[mine.length - NUDGE_DAILY_CAP].createdAt.getTime() + 24 * HOUR);
    throw conflict('NUDGE_DAILY_CAP', `Hai già mandato ${NUDGE_DAILY_CAP} solleciti nelle ultime 24 ore: puoi mandarne un altro dal ${fmt(next)}.`, { cap: NUDGE_DAILY_CAP, nextAllowedAt: next.toISOString() });
  }
  const samePerson = mine.filter((x) => x.toUserId === t.assigneeId);
  if (samePerson.length >= NUDGE_PER_PERSON_DAY) {
    const next = new Date(samePerson[samePerson.length - NUDGE_PER_PERSON_DAY].createdAt.getTime() + 24 * HOUR);
    throw conflict('NUDGE_PERSON_LIMIT', `Hai già sollecitato questa persona ${NUDGE_PER_PERSON_DAY} volte nelle ultime 24 ore: puoi farlo di nuovo dal ${fmt(next)}.`, { limit: NUDGE_PER_PERSON_DAY, nextAllowedAt: next.toISOString() });
  }
  const [row] = await db.insert(taskNudges).values({ tenantId: p.tenantId, taskId: t.id, fromUserId: p.userId, toUserId: t.assigneeId!, message: messageKey, createdAt: at }).returning();
  const [me] = await db.select({ name: users.name }).from(users).where(and(eq(users.tenantId, p.tenantId), eq(users.id, p.userId)));
  const who = me?.name ?? 'Una persona';
  const due = t.dueDate ? ` La scadenza è il ${new Date(`${t.dueDate}T12:00:00Z`).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long' })}.` : '';
  await enqueueNotification(db, p.tenantId, {
    userIds: [t.assigneeId!],
    event: 'task.nudged',
    title: `${who} ti sollecita: «${t.title}»`.slice(0, 300),
    body: `${who} aspetta che tu porti avanti questa attività.${due}${message ? ` ${message}` : ''}`.slice(0, 1000),
    link: { kind: 'task', id: t.id },
  });
  await recordEvent(db, p, p.tenantId, {
    action: 'task.nudged',
    entityType: 'task',
    entityId: t.id,
    systemId: t.systemId,
    summary: `Sollecito per «${t.title}»`.slice(0, 1000),
    rationale: null,
    before: null,
    after: { nudgeId: row.id, toUserId: t.assigneeId, messageKey },
  });
  return { nudgeId: row.id, nudgedAt: row.createdAt.toISOString(), toUserId: t.assigneeId, nextAllowedAt: new Date(row.createdAt.getTime() + NUDGE_TASK_HOURS * HOUR).toISOString() };
}
