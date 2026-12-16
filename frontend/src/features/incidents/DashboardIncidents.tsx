import { Link } from 'react-router';
import { asArray, isObj, num, str } from '../../api/normalize';
import { countdown, useNow } from '../../lib/countdown';
import { t, tp } from '../../i18n';

/**
 * Riquadro «Incidenti» della dashboard (AC.10): compare solo se il presidio è attivo (il server manda null).
 * In alto lo stato in una frase, poi i numeri; gli indicatori sono ripiegati.
 */
export function DashboardIncidents({ block }: { block: unknown }) {
  const now = useNow();
  if (!isObj(block)) return null;
  const open = num(block, 'open') ?? 0;
  const s1 = num(block, 'bySeverity.s1') ?? 0;
  const s2 = num(block, 'bySeverity.s2') ?? 0;
  const unclassified = num(block, 'bySeverity.unclassified') ?? 0;
  const overdue = num(block, 'containmentOverdue') ?? 0;
  const next = countdown(str(block, 'nextDeadlineAt'), now);
  const indicators = asArray(block.indicators).filter(isObj);
  const doubtful = num(block, 'doubtfulCases') ?? 0;
  const sentence =
    open === 0
      ? t('Nessun incidente aperto.')
      : `${tp('Un incidente aperto|{count} incidenti aperti', open)}${unclassified ? `, ${tp('uno ancora da classificare|{count} ancora da classificare', unclassified)}` : ''}${s1 + s2 ? t('; {n} di gravità alta o critica', { n: s1 + s2 }) : ''}.`;
  return (
    <section className={`card card--lg dash-inc${overdue ? ' is-warn' : ''}`} aria-labelledby="dinc-title">
      <div className="dash-inc__head">
        <div>
          <h2 id="dinc-title" className="card__title">{t('Incidenti')}</h2>
          <p style={{ margin: 0 }}>{sentence}</p>
          {overdue > 0 && <p className="dash-inc__warn">{tp('Un contenimento è oltre il termine: va sistemato subito.|{count} contenimenti sono oltre il termine: va sistemato subito.', overdue)}</p>}
          {next && <p className="small">{t('Prossima scadenza: {when}.', { when: next.full })}</p>}
        </div>
        <Link className="btn btn--outline-blue" to="/incidenti">{t('Apri gli incidenti')}</Link>
      </div>
      {indicators.length > 0 && (
        <details className="collapsible">
          <summary>{t('Come stiamo andando ({period})', { period: str(indicators[0], 'period') ?? t('quest’anno') })}</summary>
          <ul className="plain-list">
            {indicators.map((i) => (
              <li key={str(i, 'code') ?? ''}>
                {str(i, 'label')}: <strong>{num(i, 'value') ?? '—'} {str(i, 'unit') ?? ''}</strong>
                <span className="small muted"> {t('({num} su {den}{note})', { num: num(i, 'numerator') ?? 0, den: num(i, 'denominator') ?? 0, note: str(i, 'note') ? `; ${str(i, 'note')}` : '' })}</span>
              </li>
            ))}
          </ul>
          {doubtful > 0 && <p className="small">{t('Casi dubbi («non è un incidente»): {n}.', { n: doubtful })}</p>}
        </details>
      )}
    </section>
  );
}
