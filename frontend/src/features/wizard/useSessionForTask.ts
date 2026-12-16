import type { TaskDetail } from '../../api/types';

export const WIZARD_TASKS = ['wizard_review', 'wizard_prohibited', 'wizard_prohibited_notice', 'wizard_return'];

/** Sessione del Wizard da cui nasce un'attività (0.6.1: `wizardSessionId` sull'attività). */
export function useSessionForTask(task: TaskDetail | undefined) {
  const isWizard = !!task && WIZARD_TASKS.includes(task.category ?? '');
  return {
    sessionId: isWizard ? task!.wizardSessionId : null,
    loading: false,
    isAuthorSession: isWizard && task!.category === 'wizard_return',
  };
}
