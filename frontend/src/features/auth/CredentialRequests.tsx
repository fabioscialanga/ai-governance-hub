import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { cancelRoleProposal, fetchMyCredentialRequests, type RoleProposal } from '../../api/auth';
import { errorMessage } from '../../api/client';
import { whenText } from '../../lib/countdown';
import { useSession } from '../../session/SessionContext';
import { locale, t } from '../../i18n';

/** Che cosa è stato chiesto sulle mie credenziali, detto a me. */
function whatForMe(p: RoleProposal): string {
  if (p.kind === 'disable') return t('disattivare il tuo accesso');
  return p.kind === 'mfa_reset' ? t('azzerare il tuo secondo fattore') : t('mandarti un nuovo collegamento di accesso (con quello si sceglie una nuova password)');
}

/**
 * auth-0.1.11 (T-218): «Qualcuno ha chiesto di reimpostare il tuo accesso». Si vede in cima a ogni pagina, subito dopo
 * l'accesso, finché la richiesta è in attesa: un clic la annulla. Solo con un accesso vero (la rotta non vale per gli
 * utenti demo).
 */
export function CredentialRequestsBanner() {
  const { account } = useSession();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['my-credential-requests', account?.user.id],
    queryFn: ({ signal }) => fetchMyCredentialRequests(signal),
    enabled: !!account,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
    retry: false,
  });
  const [done, setDone] = useState('');
  const m = useMutation({
    mutationFn: (p: RoleProposal) => cancelRoleProposal(p.id, 'Annullata dalla persona interessata: non l’ha chiesta lei'), // i18n-ok: motivo salvato nel registro
    onSuccess: (p) => {
      setDone(t('Richiesta annullata: nessuno potrà {what}. {name} e chi governa sono avvisati. Se non l’avevi chiesta tu, parlane con il vertice.', { what: p.kind === 'mfa_reset' ? t('azzerare il tuo secondo fattore') : t('usare quel collegamento'), name: p.proposedByName }));
      void qc.invalidateQueries({ queryKey: ['my-credential-requests'] });
    },
  });
  if (!account) return null;
  const items = q.data ?? [];
  if (!items.length && !done) return null;
  return (
    <section className="notice notice--warn credential-requests" role="alert" aria-labelledby="cred-req-h" style={{ marginBottom: 16 }}>
      {done && !items.length ? (
        <p style={{ margin: 0 }} role="status">{done}</p>
      ) : (
        <>
          <h2 id="cred-req-h" style={{ margin: '0 0 6px', fontSize: '1.05rem' }}>
            {t('Qualcuno ha chiesto di reimpostare il tuo accesso: se non sei stato tu a chiederlo, annulla.')}
          </h2>
          <ul className="plain-list">
            {items.map((p) => (
              <li key={p.id} style={{ marginBottom: 8 }}>
                <p style={{ margin: '0 0 6px' }}>
                  {t('{name} ha chiesto il {date} di {what}.', { name: p.proposedByName, date: new Date(p.proposedAt).toLocaleDateString(locale(), { day: 'numeric', month: 'long' }), what: whatForMe(p) })}{' '}
                  {p.releaseAt
                    ? t('Nessuna seconda persona può confermarla: se non la annulli, dal{when} {name} potrà completarla.', { when: whenText(p.releaseAt), name: p.proposedByName })
                    : t('Diventa valida solo se la conferma una seconda persona.')}
                </p>
                {p.canCancel && (
                  <button type="button" className="btn btn--primary btn--sm" disabled={m.isPending} onClick={() => m.mutate(p)}>
                    {m.isPending ? t('Annullo…') : t('Annulla la richiesta')}
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p className="small" style={{ margin: 0 }}>{t('Se l’hai chiesta tu (per esempio hai perso il telefono), non fare niente.')}</p>
          {m.isError && <p className="small" role="alert">{errorMessage(m.error)}</p>}
        </>
      )}
    </section>
  );
}
