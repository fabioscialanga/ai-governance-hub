import { useState } from 'react';
import { Link } from 'react-router';
import { useActiveModules, useMe } from '../../api/hooks';
import { at, isObj, num } from '../../api/normalize';
import { normalizeDashboardBoardFallback, useSystemOversight } from '../../api/oversight';
import { NewPointDialog } from './PointDialogs';
import { actionHref, PointList } from './OversightShared';
import { t, tp } from '../../i18n';

/**
 * Nella scheda dell'impiego (§7.2): se serve la sorveglianza, a che punto è e il passo per chi guarda.
 * Niente a presidio spento o con un server che non lo conosce (la chiamata non parte). HR e Procurement non la vedono.
 */
export function SystemOversight({ systemId }: { systemId: string }) {
  const active = useActiveModules();
  const me = useMe();
  const role = me.data?.role ?? null;
  const on = !!active?.has('oversight') && !!role && !['hr', 'procurement'].includes(role);
  const q = useSystemOversight(systemId, on);
  const [creating, setCreating] = useState(false);
  if (!on || q.isError || !q.data || !q.data.required) return null;
  const o = q.data;
  const ns = o.nextStep;
  const a = ns?.primaryAction ?? null;
  const ind = o.indicator;
  const href = a ? actionHref(a) : null;
  return (
    <section className="card ovs-system" aria-labelledby="ovs-system-h">
      <div className="ovs-system__head">
        <div>
          <h2 id="ovs-system-h" className="card__title">{t('Sorveglianza umana')}</h2>
          <p className="small muted ovs-tight">{t('Serve perché {reason}', { reason: o.requiredBecauseLabel ?? t('incide su persone') })}.</p>
        </div>
        {a && a.kind === 'create_point' ? (
          <button type="button" className="btn btn--sm btn--outline-blue" onClick={() => setCreating(true)}>{a.label}</button>
        ) : a && href ? (
          <Link className="btn btn--sm btn--outline-blue" to={href}>{a.label}</Link>
        ) : null}
      </div>
      {ns && (
        <p className="ovs-system__line">
          <strong>{ns.heading}.</strong> {ns.sentence}
        </p>
      )}
      {o.points.length > 0 && <PointList points={o.points} canOpen={o.permissions.canOpenPoints} />}
      {ind && ind.denominator > 0 && (
        <p className="small muted ovs-tight">
          {t('Decisioni critiche esaminate davvero: {n} su {total}', { n: ind.numerator, total: ind.denominator })}
          {ind.provenance === 'self_declared' ? t(' · dati dichiarati dall’organizzazione, non ancora verificati') : ind.provenance === 'independently_verified' ? t(' · verificato in modo indipendente') : ''}.
        </p>
      )}
      {creating && <NewPointDialog systemId={systemId} systemName={o.systemName} onClose={() => setCreating(false)} />}
    </section>
  );
}

/** Riquadro «Sorveglianza umana» della dashboard: una frase e un link; compare solo se il server manda il blocco. */
export function DashboardOversight({ block }: { block: unknown }) {
  if (!isObj(block)) return null;
  const required = num(block, 'required') ?? 0;
  const operating = num(block, 'operating') ?? 0;
  const alarms = num(block, 'alarms') ?? 0;
  if (required === 0) return null;
  const sentence = `${tp('{count} impiego su {required} con il controllo umano operante|{count} impieghi su {required} con il controllo umano operante', operating, { required })}${alarms ? `; ${tp('un allarme aperto|{count} allarmi aperti', alarms)}` : ''}.`;
  // sorv-0.3.1 (T-195): approvazioni del vertice al posto del CAIO, negli ultimi 12 mesi
  const bf = normalizeDashboardBoardFallback(at(block, 'boardFallback'));
  return (
    <section className={`card card--lg dash-inc${alarms ? ' is-warn' : ''}`} aria-labelledby="dovs-title">
      <div className="dash-inc__head">
        <div>
          <h2 id="dovs-title" className="card__title">{t('Sorveglianza umana')}</h2>
          <p style={{ margin: 0 }}>{sentence}</p>
          {bf && bf.byBoard > 0 && (
            <p className="small muted" style={{ margin: '4px 0 0' }}>
              {t('Negli ultimi 12 mesi il vertice ha approvato {n} su {total} controlli al posto del CAIO', { n: bf.byBoard, total: bf.approvals })}{bf.caioDesigned ? `, ${bf.caioDesigned === bf.byBoard ? (bf.byBoard === 1 ? t('perché il CAIO lo aveva progettato') : t('tutti perché il CAIO li aveva progettati')) : t('{n} perché il CAIO li aveva progettati', { n: bf.caioDesigned })}` : ''}.
            </p>
          )}
        </div>
        <Link className="btn btn--outline-blue" to="/sorveglianza">{t('Apri la sorveglianza')}</Link>
      </div>
    </section>
  );
}
