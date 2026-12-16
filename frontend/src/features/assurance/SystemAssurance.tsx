import { Link } from 'react-router';
import { normalizeAssuranceDashboard, useSystemAssurance } from '../../api/assurance';
import { useActiveModules, useMe } from '../../api/hooks';
import { longDate } from '../../lib/format';
import { auditHref, quarterText } from './assuranceText';

import { t, tp } from '../../i18n';
/**
 * Nella scheda dell'impiego: ultima verifica indipendente, rilievi aperti, posto nel piano, il passo per chi guarda.
 * Niente a presidio spento o con un server che non lo conosce (la chiamata non parte). HR e Procurement non la vedono.
 */
export function SystemAssurance({ systemId }: { systemId: string }) {
  const active = useActiveModules();
  const me = useMe();
  const role = me.data?.role ?? null;
  const on = !!active?.has('assurance') && !!role && !['hr', 'procurement'].includes(role);
  const q = useSystemAssurance(systemId, on);
  if (!on || q.isError || !q.data) return null;
  const s = q.data;
  const ns = s.nextStep;
  const href = auditHref(ns?.primaryAction ?? null);
  const pi = s.planItem;
  return (
    <section className="card ovs-system" aria-labelledby="aud-system-h">
      <div className="ovs-system__head">
        <div>
          <h2 id="aud-system-h" className="card__title">{t('Verifiche indipendenti')}</h2>
          <p className="small muted ovs-tight">{s.sentence}</p>
        </div>
        {ns?.primaryAction && href && <Link className="btn btn--sm btn--outline-blue" to={href}>{ns.primaryAction.label}</Link>}
      </div>
      {ns && (
        <p className="ovs-system__line">
          <strong>{ns.heading}.</strong> {ns.sentence}
        </p>
      )}
      {pi && (
        <p className="small ovs-tight">
          {t('Nel piano {year}', { year: pi.year })}{s.permissions.canOpenPlan ? <> (<Link to={`/verifiche/piano/${pi.planId}`}>{t('apri')}</Link>)</> : null}: {quarterText(pi.quarter)}
          {pi.inAchievableSet === false ? t(', oltre le giornate disponibili') : ''}{pi.leadAuditorName ? `, ${t('conduce {name}', { name: pi.leadAuditorName })}` : ''}
          {pi.reasons.length ? <span className="muted"> · {pi.reasons.join(', ')}</span> : null}
        </p>
      )}
      {s.engagements.length > 0 && (
        <ul className="plain-list small">
          {s.engagements.map((e) => (
            <li key={e.id}>
              {e.canOpen ? <Link to={`/verifiche/incarichi/${e.id}`}>{e.code}</Link> : e.code} · {e.kindLabel} · {e.stepLabel}
              {e.reportIssuedAt ? <span className="muted"> · {t('rapporto del {date}', { date: longDate(e.reportIssuedAt) })}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Riquadro della dashboard: copertura sempre con il divario, rilievi senza decisione; compare solo se il server manda il blocco. */
export function DashboardAssurance({ block }: { block: unknown }) {
  const b = normalizeAssuranceDashboard(block);
  if (!b) return null;
  const c = b.coverage;
  const parts: string[] = [];
  if (c) {
    parts.push(t('Verificati {verified} impieghi su {perimeter} nel {year}', { verified: c.verified, perimeter: c.perimeter, year: b.year }));
    parts.push(c.gap === null ? t('necessari {needed}, giornate non ancora indicate', { needed: c.needed }) : c.gap > 0 ? tp('1 necessario resta scoperto|{count} necessari restano scoperti', c.gap) : t('nessun necessario scoperto'));
  }
  const f = b.findings;
  const findings = [f.overdue ? tp('{count} rilievo senza decisione oltre il termine|{count} rilievi senza decisione oltre il termine', f.overdue) : null, f.awaitingDecision - f.overdue > 0 ? t('{count} da decidere', { count: f.awaitingDecision - f.overdue }) : null, f.toVerify ? t('{count} da verificare', { count: f.toVerify }) : null, f.recurrent ? tp('{count} ricorrente (lo stesso problema era già stato chiuso)|{count} ricorrenti (lo stesso problema era già stato chiuso)', f.recurrent) : null].filter(Boolean);
  // audit-0.5.0: verifiche ferme perché manca chi le conduce; decisioni prese dal vertice al posto del CAIO
  const susp = b.suspended > 0 ? ` ${tp('Una verifica è sospesa: manca un auditor indipendente che la conduca.|{count} verifiche sono sospese: manca un auditor indipendente che la conduca.', b.suspended)}` : '';
  const sentence = `${parts.join('; ')}${parts.length ? '.' : ''}${findings.length ? ` ${t('Rilievi: {list}.', { list: findings.join(', ') })}` : ''}${susp}`;
  const bf = b.boardFallback && b.boardFallback.count > 0 ? b.boardFallback : null;
  if (!sentence.trim() && !bf) return null;
  return (
    <section className={`card card--lg dash-inc${f.overdue || b.suspended ? ' is-warn' : ''}`} aria-labelledby="daud-title">
      <div className="dash-inc__head">
        <div>
          <h2 id="daud-title" className="card__title">{t('Verifiche indipendenti')}</h2>
          {sentence.trim() && <p style={{ margin: 0 }}>{sentence.trim()}</p>}
          {bf && (
            <p className="small muted" style={{ margin: '4px 0 0' }}>
              {tp('Negli ultimi 12 mesi il vertice ha deciso una volta al posto del CAIO, perché il CAIO era in conflitto|Negli ultimi 12 mesi il vertice ha deciso {count} volte al posto del CAIO, perché il CAIO era in conflitto', bf.count)}
              {bf.byKind.filter((k) => k.count > 0).length ? ` (${bf.byKind.filter((k) => k.count > 0).map((k) => `${k.label.toLowerCase()} ${k.count}`).join(', ')})` : ''}.
            </p>
          )}
        </div>
        <Link className="btn btn--outline-blue" to="/verifiche">{t('Apri le verifiche')}</Link>
      </div>
    </section>
  );
}
