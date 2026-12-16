/**
 * T-107: chi può leggere un'attività. Un'attività riguarda un oggetto (incidente, azione, concessione di MVP 3…): se
 * l'oggetto non è visibile a chi chiede, l'attività non esiste per lui (404, come per un altro tenant).
 *
 * Punto d'aggancio per tipo di oggetto (`subjectType`) o per categoria. Ogni presidio registra il proprio criterio:
 * - per tipo di oggetto: l'assegnatario, chi ha chiesto e chi ha chiuso l'attività la vedono sempre; gli altri secondo
 *   il criterio dell'oggetto;
 * - per categoria: il criterio registrato decide da solo (anche per l'assegnatario), per i casi in cui l'attività
 *   contiene dati riservati anche a chi ci lavora (es. pseudonimi di MVP 3).
 * Senza criterio registrato vale la regola di MVP 1 (attività leggibile nel tenant).
 */
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import type { tasks } from '../db/schema.js';

type TaskRow = typeof tasks.$inferSelect;
export type TaskVisibilityCheck = (db: Executor, p: Principal, task: TaskRow) => Promise<boolean>;

const BY_SUBJECT = new Map<string, TaskVisibilityCheck>();
const BY_CATEGORY = new Map<string, TaskVisibilityCheck>();

export function registerTaskVisibility(key: { subjectType?: string; category?: string }, fn: TaskVisibilityCheck): void {
  if (key.subjectType) BY_SUBJECT.set(key.subjectType, fn);
  if (key.category) BY_CATEGORY.set(key.category, fn);
}

export async function canSeeTask(db: Executor, p: Principal, task: TaskRow): Promise<boolean> {
  // giro 24 (T-230): l'amministratore degli accessi senza ruolo di governo vede solo le attività affidate a lui
  if (p.role === 'access_admin') return task.assigneeId === p.userId || task.completedBy === p.userId;
  const byCategory = BY_CATEGORY.get(task.category);
  if (byCategory) return byCategory(db, p, task);
  if (task.assigneeId === p.userId || task.requestedBy === p.userId || task.completedBy === p.userId) return true;
  const bySubject = task.subjectType ? BY_SUBJECT.get(task.subjectType) : undefined;
  return bySubject ? bySubject(db, p, task) : true;
}
