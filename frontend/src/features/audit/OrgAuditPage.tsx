import { useState } from 'react';
import { ApiError } from '../../api/client';
import { useMe, useOrgAudit } from '../../api/hooks';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { AuditList } from '../../components/AuditList';
import { StatusHeader } from '../../components/StatusHeader';
import { Link } from 'react-router';

import { t } from '../../i18n';
import { tx } from '../../i18n/rich';
/** Storia dell'organizzazione: gli eventi che non riguardano un singolo impiego (presidi, applicativi, tentativi respinti). */
export function OrgAuditPage() {
  const me = useMe();
  const allowed = me.data ? ['caio', 'auditor'].includes(me.data.role) : false;
  const [scope, setScope] = useState<'all' | 'organization'>('all');
  const q = useOrgAudit(allowed, scope);

  if (me.isPending) return <Loading lines={4} />;
  return (
    <>
      <StatusHeader
        title={t('Storia dell’organizzazione')}
        status={scope === 'organization' ? t('Qui vedi solo i fatti dell’organizzazione, fuori dai singoli impieghi (per esempio l’attivazione dei presidi): chi, quando, che cosa e perché. Non si può modificare né cancellare.') : t('Qui vedi tutto ciò che è successo nella piattaforma, anche fuori dai singoli impieghi (per esempio l’attivazione dei presidi): chi, quando, che cosa e perché. Non si può modificare né cancellare.')}
        actor={
          allowed
            ? { who: 'none', label: t('Niente da fare: è un registro da consultare'), meanwhile: t('scegli qui sotto se vedere tutto o solo i fatti dell’organizzazione.') }
            : { who: 'none', label: t('Niente da fare qui per il tuo ruolo'), meanwhile: tx('la storia di un impiego la trovi nella sua scheda, dal <link>registro</link>.', { link: (c) => <Link to="/sistemi">{c}</Link> }) }
        }
      >
        {allowed && (
          <div className="segmented" role="group" aria-label={t('Quali fatti mostrare')}>
            <button type="button" className="segmented__btn" aria-pressed={scope === 'all'} onClick={() => setScope('all')}>
              {t('Tutto')}
            </button>
            <button type="button" className="segmented__btn" aria-pressed={scope === 'organization'} onClick={() => setScope('organization')}>
              {t('Solo organizzazione')}
            </button>
          </div>
        )}
      </StatusHeader>
      <section className="card chain" aria-label={t('Eventi')}>
        {!allowed ? (
          <EmptyState title={t('Questa pagina è riservata al CAIO e agli auditor.')} />
        ) : q.isPending ? (
          <Loading lines={6} />
        ) : q.isError ? (
          q.error instanceof ApiError && q.error.status === 403 ? (
            <EmptyState title={t('Questa pagina è riservata al CAIO e agli auditor.')} />
          ) : (
            <ErrorState error={q.error} onRetry={() => void q.refetch()} />
          )
        ) : (
          (() => {
            const items = q.data.pages.flatMap((p) => p.items);
            if (items.length === 0) return <EmptyState title={t('Nessun fatto registrato finora.')}>{t('Comparirà qui ogni passo fatto nella piattaforma, con chi l’ha fatto e perché.')}</EmptyState>;
            return (
              <>
                <AuditList items={items} />
                {q.hasNextPage && (
                  <button type="button" className="btn" onClick={() => void q.fetchNextPage()} disabled={q.isFetchingNextPage}>
                    {q.isFetchingNextPage ? t('Caricamento…') : t('Mostra i fatti precedenti')}
                  </button>
                )}
              </>
            );
          })()
        )}
      </section>
    </>
  );
}