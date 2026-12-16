import type React from 'react';
import { Link } from 'react-router';
import { useAuthorisedTools } from '../../api/shadow';
import { EmptyState, ErrorState, Loading } from '../../components/States';
import { NotReadyYet, serverNotReady } from '../ComingSoonPage';
import { Explain } from './ShadowShared';
import { StatusHeader, type Actor as StatusActor } from '../../components/StatusHeader';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

/** «Strumenti che puoi usare» (§8.4): che cosa si può fare, non solo che cosa è vietato. Per tutti. */
export function ToolsPage() {
  const q = useAuthorisedTools();
  const header = (status: string, actor: StatusActor, action?: React.ReactNode) => (
    <StatusHeader title={t('Strumenti che puoi usare')} status={status} actor={actor} action={action} />
  );
  if (q.isPending) return <div className="inc-page">{header(t('Sto leggendo gli strumenti autorizzati…'), { who: 'none', label: t('Un attimo') })}<Loading label={t('Caricamento degli strumenti…')} /></div>;
  if (q.isError && serverNotReady(q.error)) return <NotReadyYet title={t('Strumenti che puoi usare')} />;
  if (q.isError)
    return (
      <div className="inc-page">
        {header(t('Non riesco a leggere gli strumenti autorizzati.'), { who: 'none', label: t('Riprova tra poco'), meanwhile: t('usa il pulsante qui sotto; se ti serve subito uno strumento, chiedi a Compliance.') })}
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  const v = q.data;
  const days = v.officialRoute.medianDays;
  return (
    <div className="inc-page sh-page">
      {header(
        v.items.length
          ? tp('Uno strumento AI è autorizzato: per ognuno trovi per che cosa usarlo, con quali dati e come accedere.|{count} strumenti AI sono autorizzati: per ognuno trovi per che cosa usarlo, con quali dati e come accedere.', v.items.length)
          : t('Ancora nessuno strumento AI è autorizzato per tutti.'),
        { who: 'none', label: t('Niente da fare: usali come indicato'), meanwhile: t('se ti serve qualcosa che non c’è, chiedilo con il pulsante.') },
        <Link className="btn btn--primary" to={v.canStartProject ? '/wizard' : '/shadow-ai/segnala?tipo=bisogno'}>
          {v.canStartProject ? t('Chiedi un nuovo strumento') : t('Racconta che cosa ti serve')}
        </Link>,
      )}
      <Explain title={t('Perché questa pagina')}>
        <p className="sh-tight">{t('Se uno strumento è qui, puoi usarlo per gli usi indicati, con i dati indicati. Se ti serve qualcosa che non c’è, chiedilo: è più rapido e sicuro che usare uno strumento non autorizzato.')}</p>
      </Explain>
      {v.items.length === 0 ? (
        <EmptyState title={t('Ancora nessuno strumento pubblicato.')}>{t('Le schede le propone chi è responsabile dello strumento e le approva Compliance. Intanto, se ti serve uno strumento, chiedilo con il pulsante qui sopra.')}</EmptyState>
      ) : (
        <ul className="sh-tools" aria-label={t('Strumenti autorizzati')}>
          {v.items.map((tool) => (
            <li key={tool.systemId} className="card sh-tool">
              <h2 className="card__title">{tool.name}</h2>
              {tool.recommendedFor.map((r) => (
                <p key={`${r.orgUnitName}-${r.insteadOf}`} className="sh-tool__reco small">
                  {tx('Indicato per <b>{unit}</b> al posto di «{instead}».', { unit: r.orgUnitName, instead: r.insteadOf, b: (c) => <strong>{c}</strong> })}
                </p>
              ))}
              <dl className="sh-tool__dl">
                <dt>{t('Per che cosa')}</dt>
                <dd>{tool.allowedUses}</dd>
                <dt>{t('Quali dati puoi usare')}</dt>
                <dd>{tool.allowedData.map((d) => d.label).join(', ') || '—'}</dd>
                <dt>{t('Attenzioni')}</dt>
                <dd>{tool.cautions}</dd>
                <dt>{t('Come accedere')}</dt>
                <dd>{tool.howToAccess}</dd>
              </dl>
            </li>
          ))}
        </ul>
      )}
      <section className="card sh-ask" aria-labelledby="sh-ask-h">
        <h2 id="sh-ask-h" className="card__title">{t('Ti serve qualcosa che non c’è?')}</h2>
        <p className="sh-tight">
          {days !== null ? t('Chiedilo: oggi una richiesta viene decisa in circa {days} giorni.', { days }) : t('Chiedilo.')}{' '}
          {v.canStartProject ? t('Puoi avviare tu il progetto nel Wizard.') : t('Racconta che cosa ti serve: risponde il CAIO.')}
        </p>
        <Link className="btn btn--outline-blue" to={v.canStartProject ? '/wizard' : '/shadow-ai/segnala?tipo=bisogno'}>
          {v.canStartProject ? t('Avvia la richiesta') : t('Fai la richiesta')}
        </Link>
      </section>
    </div>
  );
}
