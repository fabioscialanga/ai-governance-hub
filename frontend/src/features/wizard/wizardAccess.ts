import { useActiveModules, useMe } from '../../api/hooks';
import type { WizardSessionSummary } from '../../api/wizard';
import { t, tp } from '../../i18n';

export const WIZARD_ROLES = ['system_owner', 'compliance', 'caio'];

/** Chi può aprire una sessione nuova (ruolo e presidio). null = non si sa ancora. */
export function useWizardAccess(): { canStart: boolean; active: boolean; allowedRole: boolean; reviewer: boolean } | null {
  const me = useMe();
  const active = useActiveModules();
  if (!me.data || !active) return null;
  const allowedRole = WIZARD_ROLES.includes(me.data.role);
  return { canStart: allowedRole && active.has('wizard'), active: active.has('wizard'), allowedRole, reviewer: ['compliance', 'caio'].includes(me.data.role) };
}

export function resumeText(x: WizardSessionSummary): string {
  const s = resumeRaw(x);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function resumeRaw(x: WizardSessionSummary): string {
  if (x.status === 'rimandata') return t('Compliance ti chiede di rivedere una risposta');
  const left = x.questionsRemaining ?? x.remaining;
  if (left > 0) return tp('mancano circa {count} domanda|mancano circa {count} domande', left);
  if (x.answered === 0) return t('manca il racconto');
  return t('proposta pronta da mandare a Compliance');
}

