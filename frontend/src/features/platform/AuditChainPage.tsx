import { useState } from 'react';
import { Link } from 'react-router';
import { StatusHeader } from '../../components/StatusHeader';
import { ErrorState, Loading } from '../../components/States';
import { useMe } from '../../api/hooks';
import { downloadChainHead, useAuditChain } from '../../api/platform';
import { useSession } from '../../session/SessionContext';
import { CHAIN_BROKEN_TODO, chainHeadline, chainState, tableWord, when } from './platformText';

import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
const rowsText = (n: number) => tp('1 riga controllata|{count} righe controllate', n);

export const canSeeChain = (role: string | null | undefined, isAdmin: boolean) => role === 'caio' || role === 'auditor' || isAdmin;

/** «Registro non alterabile» (0.9.8): catena delle impronte, ultimo controllo, impronta da conservare fuori. */
export function AuditChainPage() {
  const me = useMe();
  const { isAdmin } = useSession();
  const allowed = canSeeChain(me.data?.role, isAdmin);
  const q = useAuditChain(allowed);
  const [dl, setDl] = useState<{ busy: boolean; err: string | null; done: boolean }>({ busy: false, err: null, done: false });

  if (me.isPending) return <Loading label={t('Caricamento…')} />;
  if (!allowed) {
    return (
      <StatusHeader
        title={t('Registro non alterabile')}
        status={t('Questa pagina la vedono il CAIO, l’auditor e chi amministra la piattaforma.')}
        actor={{ who: 'none', label: t('Niente da fare qui'), meanwhile: tx('torna alla <link>Dashboard</link>.', { link: (c) => <Link to="/">{c}</Link> }) }}
      />
    );
  }
  if (q.isPending) return <Loading label={t('Sto leggendo lo stato del registro…')} />;
  if (q.isError) {
    return (
      <div className="inc-page">
        <StatusHeader title={t('Registro non alterabile')} status={t('Non riesco a leggere lo stato del registro adesso.')} actor={{ who: 'none', label: t('Riprova tra poco'), meanwhile: t('il registro continua a essere controllato ogni notte.') }} />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  }

  const st = chainState(q.data);
  async function download() {
    setDl({ busy: true, err: null, done: false });
    try {
      await downloadChainHead();
      setDl({ busy: false, err: null, done: true });
    } catch (e) {
      setDl({ busy: false, err: e instanceof Error ? e.message : t('Download non riuscito.'), done: false });
    }
  }

  return (
    <div className="inc-page">
      <StatusHeader
        title={t('Registro non alterabile')}
        tone={st.kind === 'broken' ? 'warn' : st.kind === 'ok' ? 'done' : 'default'}
        status={chainHeadline(st)}
        actor={
          st.kind === 'broken'
            ? { who: 'you', does: t('avvisare subito chi amministra la piattaforma e la sicurezza, senza toccare nulla') }
            : { who: 'none', label: t('Niente da fare oggi'), meanwhile: t('una volta al mese scarica l’impronta e conservala fuori dalla piattaforma.') }
        }
        action={
          <button type="button" className={st.kind === 'broken' ? 'btn' : 'btn btn--primary btn--cta'} onClick={() => void download()} disabled={dl.busy}>
            {dl.busy ? t('Preparo il file…') : t('Scarica l’impronta da conservare fuori')}
          </button>
        }
      >
        {dl.done && <p className="small" role="status">{t('File scaricato: conservalo fuori dalla piattaforma (per esempio firmato e archiviato con i verbali).')}</p>}
        {dl.err && <p className="small notice notice--warn" role="alert">{dl.err}</p>}
      </StatusHeader>

      {st.kind === 'broken' && (
        <section className="card notice notice--warn" aria-labelledby="ch-todo" role="alert">
          <h2 id="ch-todo" className="card__title">{t('Che cosa fare adesso')}</h2>
          <p>{CHAIN_BROKEN_TODO}</p>
          {st.detail && <p className="small muted">{t('Dettaglio del controllo:')} {st.detail}</p>}
        </section>
      )}

      <section className="card" aria-labelledby="ch-what">
        <h2 id="ch-what" className="card__title">{t('Che cos’è')}</h2>
        <p>{t('Ogni riga della storia porta l’impronta della riga precedente, come gli anelli di una catena.')}</p>
        <p>{t('Se qualcuno modifica o cancella una riga, la catena si spezza in quel punto: il controllo di ogni notte lo trova e avvisa subito.')}</p>
        <p>{t('L’impronta conservata fuori dalla piattaforma serve a dimostrare, anche in futuro, che nulla è stato riscritto da allora.')}</p>
      </section>

      <section className="card" aria-labelledby="ch-why">
        <h2 id="ch-why" className="card__title">{t('Perché scaricare l’impronta, e ogni quanto')}</h2>
        <p>
          {tx('Chi ha accesso completo al database potrebbe riscrivere tutta la catena da capo, e il controllo interno non se ne accorgerebbe. Lo scopre solo il confronto con un’impronta tenuta altrove. Scaricala <b>una volta al mese</b> e prima di ogni verifica o relazione al vertice; conservala fuori dalla piattaforma (firmata, insieme ai verbali). È un piccolo file: non contiene dati delle persone.', { b: (c) => <strong>{c}</strong> })}
        </p>
      </section>

      <section className="card" aria-labelledby="ch-detail">
        <h2 id="ch-detail" className="card__title">{t('Ultimo controllo')}</h2>
        <ul>
          {q.data.chains.map((c) => (
            <li key={c.table}>
              <strong>{tableWord(c.table)}</strong>:{' '}
              {c.lastCheck
                ? c.lastCheck.ok
                  ? t('integra, {rows} {when}.', { rows: rowsText(c.lastCheck.rowsChecked ?? c.headSeq ?? 0), when: when(c.lastCheck.checkedAt) })
                  : c.lastCheck.brokenAtSeq !== null ? t('alterata dalla riga {seq}, controllo {when}.', { seq: c.lastCheck.brokenAtSeq, when: when(c.lastCheck.checkedAt) }) : t('alterata, controllo {when}.', { when: when(c.lastCheck.checkedAt) })
                : t('non ancora controllata.')}
              {c.headHash && (
                <details className="inline-code">
                  <summary>{t('Dettagli tecnici: l’impronta di oggi')}</summary>
                  <code style={{ wordBreak: 'break-all' }}>{c.headHash}</code>
                  {c.headAlg && <span className="small muted"> · {t('algoritmo {alg}', { alg: c.headAlg })}</span>}
                </details>
              )}
            </li>
          ))}
        </ul>
        {q.data.algorithmNote && (
          <details className="inline-code">
            <summary>{t('Dettagli tecnici: come si calcolano le impronte')}</summary>
            <p className="small" style={{ margin: '6px 0 0' }}>{q.data.algorithmNote}</p>
          </details>
        )}
      </section>
    </div>
  );
}
