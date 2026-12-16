/**
 * T-107: chi può vedere un'attività creata da MVP 3. Registrato nel punto d'aggancio del motore
 * (`registerTaskVisibility({ category }, …)` di `src/workflow/task-visibility.ts`): per categoria il criterio decide da
 * solo, anche per l'assegnatario; con `false` la rotta risponde 404, come per un'attività inesistente.
 *
 *  - `qualification_grant` (concessione) e `assessment_confirmation` (conferma del verificatore, T-114): contengono lo
 *    pseudonimo e il ruolo di una persona → solo chi deve deciderla (assegnatario, o chi l'ha decisa), gli utenti HR e
 *    l'interessato (utente collegato alla persona). Mai board, procurement, security, compliance, owner, auditor o altri,
 *    nemmeno chi ha registrato la verifica.
 *  - `qualifier_confirmation` (designazione del DPO o di un altro qualificatore, T-118): chi deve confermare, chi ha
 *    proposto, la persona designata, CAIO e Compliance.
 *  - `training_policy_approval`: nessun dato su persone → non registrata (regola di MVP 1).
 */
import { and, eq } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import type { tasks } from '../db/schema.js';
import { registerTaskVisibility } from '../workflow/task-visibility.js';
import { canMvp3 } from './common/access.js';
import { assessmentConfirmations, grantRequests, learningAssessments, persons, personRoles, userQualifiers } from './schema.js';

type TaskLike = Pick<typeof tasks.$inferSelect, 'id' | 'tenantId' | 'category' | 'assigneeId' | 'requestedBy' | 'assessedBy'> & { completedBy?: string | null };

export const MVP3_TASK_CATEGORIES = [
  'qualification_grant',
  'assessment_confirmation',
  'training_policy_approval',
  'qualifier_confirmation',
  'person_link_confirmation',
  'person_link_second_approval',
  'person_closure',
  'person_reinsert',
  'qualification_independence_review',
  'person_contest_resolution',
  'assessment_witness_confirmation',
] as const;

/** Utente collegato alla persona a cui si riferisce un'attività di concessione o di conferma (l'interessato). */
async function subjectUserId(db: Executor, tenantId: string, task: TaskLike): Promise<string | null> {
  let personRoleId: string | null = null;
  if (task.category === 'qualification_grant') {
    const [g] = await db
      .select({ pr: grantRequests.personRoleId })
      .from(grantRequests)
      .where(and(eq(grantRequests.tenantId, tenantId), eq(grantRequests.taskId, task.id)));
    personRoleId = g?.pr ?? null;
  } else {
    const [c] = await db
      .select({ pr: learningAssessments.personRoleId })
      .from(assessmentConfirmations)
      .innerJoin(learningAssessments, and(eq(learningAssessments.id, assessmentConfirmations.assessmentId), eq(learningAssessments.tenantId, assessmentConfirmations.tenantId)))
      .where(and(eq(assessmentConfirmations.tenantId, tenantId), eq(assessmentConfirmations.taskId, task.id)));
    personRoleId = c?.pr ?? null;
  }
  if (!personRoleId) return null;
  const [p] = await db
    .select({ userId: persons.userId })
    .from(personRoles)
    .innerJoin(persons, and(eq(persons.id, personRoles.personId), eq(persons.tenantId, personRoles.tenantId)))
    .where(and(eq(personRoles.tenantId, tenantId), eq(personRoles.id, personRoleId)));
  return p?.userId ?? null;
}

export async function canSeeMvp3Task(db: Executor, p: Principal, task: TaskLike): Promise<boolean | null> {
  if (!(MVP3_TASK_CATEGORIES as readonly string[]).includes(task.category)) return null;
  if (task.tenantId !== p.tenantId) return false;
  const decider = task.assigneeId === p.userId || (!!task.completedBy && task.completedBy === p.userId);
  switch (task.category) {
    case 'qualification_grant':
    case 'assessment_confirmation':
    case 'assessment_witness_confirmation':
      if (decider || p.role === 'hr') return true;
      return (await subjectUserId(db, p.tenantId, task)) === p.userId;
    case 'person_link_confirmation':
    case 'person_link_second_approval':
    case 'person_closure':
    case 'person_reinsert':
    case 'qualification_independence_review':
    case 'person_contest_resolution':
      // T-132: il collegamento persona ↔ utente lo vedono chi deve decidere, chi l'ha proposto e HR
      return decider || task.requestedBy === p.userId || p.role === 'hr';
    case 'training_policy_approval':
      return decider || task.requestedBy === p.userId || canMvp3(p, 'people.policy.read');
    case 'qualifier_confirmation': {
      // T-118: chi deve confermare, chi ha proposto, la persona designata, CAIO e Compliance
      if (decider || task.requestedBy === p.userId || p.role === 'caio' || p.role === 'compliance') return true;
      const [q] = await db
        .select({ userId: userQualifiers.userId })
        .from(userQualifiers)
        .where(and(eq(userQualifiers.tenantId, p.tenantId), eq(userQualifiers.taskId, task.id)));
      return q?.userId === p.userId;
    }
    default:
      return false;
  }
}

/**
 * Etichette dei pulsanti delle attività di MVP 3 (`actionLabels` di `GET /tasks/:id`). `routes/tasks.ts` le legge da una
 * tabella interna non esportata (`LABELS_BY_CATEGORY`): finché chi mantiene quel file non le unisce (o non espone un
 * punto di registrazione), il frontend può usare questi testi, riportati anche nel contratto mvp3.
 */
export const MVP3_ACTION_LABELS: Record<string, Record<string, string>> = {
  assessment_confirmation: { approve: 'Sì, l’ho condotta io', reject: 'No, non l’ho condotta' },
  qualification_grant: { approve: 'Concedi la qualificazione', request_integration: 'Serve una nuova verifica' },
  qualifier_confirmation: { approve: 'Conferma la designazione', reject: 'Respingi la designazione' },
  training_policy_approval: { approve: 'Approva la politica', request_integration: 'Rimanda a chi l’ha proposta' },
  person_link_confirmation: { approve: 'Sì, sono io', reject: 'No, non sono io' },
  person_link_second_approval: { approve: 'Conferma il collegamento', reject: 'Respingi il collegamento' },
  person_closure: { approve: 'Chiudi la persona', reject: 'Non chiudere' },
  assessment_witness_confirmation: { approve: 'Confermo la verifica', reject: 'Non la confermo' },
  person_contest_resolution: { approve: 'Il ruolo non è più occupato: chiudi la persona', request_integration: 'La persona c’è: va chiarita di nuovo' },
};

for (const category of [
  'qualification_grant',
  'assessment_confirmation',
  'qualifier_confirmation',
  'person_link_confirmation',
  'person_link_second_approval',
  'person_closure',
  'person_reinsert',
  'qualification_independence_review',
  'person_contest_resolution',
  'assessment_witness_confirmation',
] as const) {
  registerTaskVisibility({ category }, async (db, p, task) => (await canSeeMvp3Task(db, p, task)) === true);
}
