import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { fetchRoleProposals } from '../../api/auth';
import { mediumDate } from '../../lib/format';
import { useSession } from '../../session/SessionContext';
import { useStrictAccess } from '../../api/hooks';
import { t, tp } from '../../i18n';

/**
 * Le proposte di ruolo che aspettano proprio chi guarda sono attività: compaiono in Dashboard e in «Le mie attività»,
 * non solo aprendo «Utenti e accessi». Si leggono solo con un accesso vero (in modalità dimostrativa non ci sono).
 */
export function RoleProposalsTodo() {
  const { userId, account } = useSession();
  // auth-0.1.20: con la doppia conferma spenta non ci sono proposte da confermare
  const strict = useStrictAccess();
  const q = useQuery({
    queryKey: ['role-proposals', userId],
    queryFn: ({ signal }) => fetchRoleProposals(signal),
    enabled: !!account && strict,
    staleTime: 30_000,
    retry: false,
  });
  const mine = (q.data ?? []).filter((p) => p.status === 'pending' && (p.canConfirm || p.canRelease));
  if (!account || !strict || mine.length === 0) return null;
  const first = mine[0];
  const mfaOff = !account.mfa.enabled;
  return (
    <section className="card notice" aria-labelledby="rp-todo-h" style={{ marginBottom: 16 }}>
      <h2 id="rp-todo-h" className="card__title" style={{ marginTop: 0 }}>
        {t('Tocca a te: {what}', { what: mine.length === 1 ? t('confermare o rifiutare una proposta di ruolo') : tp('confermare o rifiutare {count} proposta di ruolo|confermare o rifiutare {count} proposte di ruolo', mine.length) })}
      </h2>
      <p style={{ margin: '4px 0' }}>
        {first.summary.charAt(0).toUpperCase() + first.summary.slice(1)}: {t('proposta da {name} il {date}', { name: first.proposedByName, date: mediumDate(first.proposedAt) })}
        {first.expiresAt ? t(', scade il {date} se nessuno la decide', { date: mediumDate(first.expiresAt) }) : ''}.
      </p>
      <p className="small muted" style={{ margin: '4px 0 8px' }}>
        {t('Perché tocca a te: un cambio così vale solo se lo conferma una seconda persona.')}
        {mfaOff ? ` ${t('Per confermare serve prima il secondo fattore sul tuo accesso.')}` : ''}
      </p>
      <Link className="btn btn--primary" to={mfaOff ? '/il-mio-accesso' : '/utenti#proposte'}>
        {mfaOff ? t('Attiva il secondo fattore (2 minuti)') : t('Apri le proposte')}
      </Link>
    </section>
  );
}
