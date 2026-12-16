import { Link } from 'react-router';
import { isMyTurn } from '../../lib/myTurn';
import { normalizeDashboardShadow } from '../../api/shadow';
import { caseHref } from './ShadowShared';
import { t, tp } from '../../i18n';

/** Riquadro della dashboard: compare solo se il server manda il blocco (presidio attivo). Niente nomi di persone. */
export function DashboardShadow({ block }: { block: unknown }) {
  const b = normalizeDashboardShadow(block);
  if (!b) return null;
  const facts = [
    b.openCases ? tp('{count} uso non autorizzato aperto|{count} usi non autorizzati aperti', b.openCases) : t('Nessun uso non autorizzato aperto'),
    b.highRiskOpen ? t('{n} ad alto rischio', { n: b.highRiskOpen }) : null,
    b.covered.denominator ? t('{n} bisogni su {d} coperti da uno strumento autorizzato', { n: b.covered.numerator, d: b.covered.denominator }) : null,
  ].filter(Boolean);
  const to = isMyTurn(b) && b.caseId ? caseHref(b.caseId) : '/shadow-ai';
  return (
    <section className={`card card--lg dash-inc${isMyTurn(b) ? ' is-warn' : ''}`} aria-labelledby="dsh-title">
      <div className="dash-inc__head">
        <div>
          <h2 id="dsh-title" className="card__title">{t('Usi non autorizzati di strumenti AI')}</h2>
          {isMyTurn(b) && <p style={{ margin: 0 }}><strong>{b.heading}.</strong> {b.sentence}</p>}
          {isMyTurn(b) && b.why && <p className="small" style={{ margin: 0 }}><strong>{t('Perché tocca a te:')}</strong> {b.why.replace(/^Tocca a te perché /, '').replace(/^Your turn because /, '')}</p>}
          <p style={{ margin: 0 }}>{facts.join('; ')}.</p>
        </div>
        <Link className="btn btn--outline-blue" to={to}>{isMyTurn(b) ? b.actionLabel ?? t('Apri il caso') : t('Apri il quadro')}</Link>
      </div>
    </section>
  );
}
