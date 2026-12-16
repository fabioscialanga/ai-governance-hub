import { Fragment, type ReactNode } from 'react';
import { useSession } from '../session/SessionContext';

/**
 * Fa ripartire da zero la pagina quando cambia l'utente (anche col cambio utente della modalità dimostrativa,
 * che non ricarica) o l'oggetto mostrato: messaggi di esito, errori e dialoghi aperti dall'utente precedente
 * non restano a schermo per quello nuovo.
 */
export function ResetPerViewer({ ids, children }: { ids: (string | null | undefined)[]; children: ReactNode }) {
  const { userId } = useSession();
  return <Fragment key={[userId ?? '', ...ids.map((x) => x ?? '')].join('|')}>{children}</Fragment>;
}
