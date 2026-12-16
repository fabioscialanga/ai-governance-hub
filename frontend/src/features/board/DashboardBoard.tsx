import { Link } from 'react-router';
import { isMyTurn } from '../../lib/myTurn';
import { normalizeDashboardBoard } from '../../api/board';
import { mediumDate } from '../../lib/format';
import { t, tp } from '../../i18n';

/** Riquadro della dashboard: compare solo se il server manda il blocco (presidio attivo, ruolo che legge i report). */
export function DashboardBoard({ block }: { block: unknown }) {
  const b = normalizeDashboardBoard(block);
  if (!b) return null;
  const facts = [
    b.nextMeeting ? `${t('Prossima seduta il {date}', { date: mediumDate(b.nextMeeting.date) })}${b.nextMeeting.reportStatusLabel ? t(', relazione {status}', { status: b.nextMeeting.reportStatusLabel.toLowerCase() }) : t(', relazione da preparare')}` : null,
    b.openRequests ? tp('{count} decisione aperta al vertice|{count} decisioni aperte al vertice', b.openRequests) : null,
    b.lateActions ? tp('{count} azione del vertice in ritardo o rinviata|{count} azioni del vertice in ritardo o rinviate', b.lateActions) : null,
  ].filter(Boolean);
  return (
    <section className={`card card--lg dash-inc${isMyTurn(b) ? ' is-warn' : ''}`} aria-labelledby="dbrd-title">
      <div className="dash-inc__head">
        <div>
          <h2 id="dbrd-title" className="card__title">{t('Relazione al vertice')}</h2>
          <p style={{ margin: 0 }}>{isMyTurn(b) ? <><strong>{b.heading}.</strong> </> : null}{facts.join('; ')}{facts.length ? '.' : ''}</p>
        </div>
        <Link className="btn btn--outline-blue" to={isMyTurn(b) && b.reportId ? `/board/report/${b.reportId}` : '/board'}>{isMyTurn(b) ? t('Apri la relazione') : t('Apri le relazioni')}</Link>
      </div>
    </section>
  );
}
