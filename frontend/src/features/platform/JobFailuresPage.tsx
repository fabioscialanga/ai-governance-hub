import { Link } from 'react-router';
import { StatusHeader } from '../../components/StatusHeader';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { useMe } from '../../api/hooks';
import { useJobFailures } from '../../api/platform';
import { useSession } from '../../session/SessionContext';
import { FAILURE_WHAT_TO_DO, failureHref, failureText, failuresHeadline, when, withArticle } from './platformText';

import { t } from '../../i18n';
import { tx } from '../../i18n/rich';
export const canSeeJobs = (role: string | null | undefined, isAdmin: boolean) => role === 'caio' || isAdmin;

/** «Giro automatico» (0.9.8): gli oggetti che il giro ogni 5 minuti non è riuscito a elaborare. CAIO e amministratore. */
export function JobFailuresPage() {
  const me = useMe();
  const { isAdmin } = useSession();
  const allowed = canSeeJobs(me.data?.role, isAdmin);
  const q = useJobFailures(allowed);

  if (me.isPending) return <Loading label={t('Caricamento…')} />;
  if (!allowed) {
    return (
      <StatusHeader
        title={t('Giro automatico')}
        status={t('Questa pagina la vedono il CAIO e chi amministra la piattaforma.')}
        actor={{ who: 'none', label: t('Niente da fare qui'), meanwhile: tx('torna alla <link>Dashboard</link>.', { link: (c) => <Link to="/">{c}</Link> }) }}
      />
    );
  }
  if (q.isPending) return <Loading label={t('Sto leggendo lo stato del giro automatico…')} />;
  if (q.isError) {
    return (
      <div className="inc-page">
        <StatusHeader title={t('Giro automatico')} status={t('Non riesco a leggere lo stato del giro automatico adesso.')} actor={{ who: 'none', label: t('Riprova tra poco'), meanwhile: t('il giro continua a lavorare anche se questa pagina non si apre.') }} />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  }

  const open = q.data.items.filter((i) => i.open);
  const closed = q.data.items.filter((i) => !i.open);
  return (
    <div className="inc-page">
      <StatusHeader
        title={t('Giro automatico')}
        tone={q.data.persistent ? 'warn' : open.length ? 'default' : 'done'}
        status={open.length ? failuresHeadline(q.data.open, q.data.persistent, open[0]) : t('Tutte le scadenze sono state elaborate: nessun oggetto in sospeso.')}
        actor={
          open.length
            ? q.data.persistent
              ? { who: 'you', does: t('avvisare chi amministra la piattaforma: un oggetto non si elabora da più giri e va corretto') }
              : { who: 'none', label: t('Per ora aspetta il prossimo giro'), meanwhile: t('se l’oggetto resta qui per più giri, avvisa chi amministra la piattaforma.') }
            : { who: 'none', label: t('Niente da fare'), meanwhile: t('ti avvisiamo se un oggetto non viene elaborato.') }
        }
      >
        <p className="small muted">
          {t('Ogni 5 minuti la piattaforma fa scattare da sola scadenze e passaggi (solleciti, decadenze, avvisi). Se un oggetto ha un dato anomalo viene saltato e registrato qui, e gli altri vanno avanti.')}
        </p>
      </StatusHeader>

      {open.length > 0 && (
        <section className="card" aria-labelledby="jf-open">
          <h2 id="jf-open" className="card__title">{t('Non elaborati adesso')}</h2>
          <p className="small">{FAILURE_WHAT_TO_DO}</p>
          <ul className="inc-list">
            {open.map((f) => {
              const href = failureHref(f);
              return (
                <li key={f.id} className="card" style={{ padding: 12 }}>
                  <strong>{failureText(f)}</strong>
                  {f.persistent && <span className="sh__badge sh__badge--warn" style={{ marginLeft: 8 }}>{t('da {count} giri', { count: f.consecutive })}</span>}
                  <div className="small">
                    {t('Su {what}', { what: f.entityType ? withArticle(f.entityType) : t('un oggetto') })}
                    {href ? <> · <Link to={href}>{t('apri')}</Link></> : null}
                    {f.firstFailedAt ? ` · ${t('la prima volta {when}', { when: when(f.firstFailedAt) })}` : ''}
                    {f.lastFailedAt && f.lastFailedAt !== f.firstFailedAt ? t(', l’ultima {when}', { when: when(f.lastFailedAt) }) : ''}
                  </div>
                  {f.message && <div className="small muted">{t('Che cosa è andato storto:')} {f.message}</div>}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {open.length === 0 && closed.length === 0 && (
        <EmptyState title={t('Nessun oggetto saltato negli ultimi 30 giorni.')}>
          {tx('Se succede, lo trovi qui e in <link>Dashboard</link>.', { link: (c) => <Link to="/">{c}</Link> })}
        </EmptyState>
      )}
      {closed.length > 0 && (
        <details className="collapsible">
          <summary>{t('Tornati a posto negli ultimi 30 giorni ({count})', { count: closed.length })}</summary>
          <ul>
            {closed.map((f) => (
              <li key={f.id} className="small">
                {t('{what}, su {entity}: elaborato di nuovo {when}', { what: failureText(f), entity: withArticle(f.entityType), when: when(f.resolvedAt) || '' })}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
