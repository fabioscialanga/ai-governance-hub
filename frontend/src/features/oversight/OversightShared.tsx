import { useId, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { OversightAction, PointRow, Signal } from '../../api/oversight';
import { periodText } from './oversightText';
import { t } from '../../i18n';

/** Indirizzo dell'azione principale; null = si fa qui (pulsante). */
export function actionHref(a: OversightAction): string | null {
  if ((a.kind === 'open_point' || a.kind === 'open_step') && a.pointId) return `/sorveglianza/punti/${a.pointId}`;
  // UX-16: «Registra la tua valutazione» apre direttamente il modulo dell'attività
  if (a.kind === 'open_task' && a.taskId) return `/attivita/${a.taskId}?valuta=1`;
  if (a.kind === 'open_decision' && a.taskId) return `/attivita/${a.taskId}`;
  if (a.kind === 'open_action' && a.actionId) return `/azioni/${a.actionId}`;
  if (a.kind === 'open_engagement' && a.engagementId) return `/verifiche/incarichi/${a.engagementId}`;
  return null;
}

/** Scelta a pulsanti (radio), come nel triage degli incidenti. */
export function Choice<T extends string | number>({ legend, help, options, value, onChange, name, error, disabled }: {
  legend: string;
  help?: ReactNode;
  options: readonly { value: T; label: string; example?: string; disabled?: boolean; note?: string }[];
  value: T | null;
  onChange: (v: T) => void;
  name: string;
  error?: string | null;
  disabled?: boolean;
}) {
  const errId = useId();
  return (
    <fieldset className="field choice" aria-describedby={error ? errId : undefined} disabled={disabled}>
      <legend className="field__label">{legend}</legend>
      <div className="choice__row">
        {options.map((o) => (
          <label key={String(o.value)} className={`choice__pill${value === o.value ? ' is-on' : ''}${o.disabled ? ' is-disabled' : ''}`}>
            <input type="radio" name={name} value={String(o.value)} checked={value === o.value} disabled={o.disabled} onChange={() => onChange(o.value)} />
            <span>
              {o.label}
              {o.example && <span className="choice__example">{t('es. {example}', { example: o.example })}</span>}
              {o.note && <span className="choice__example">{o.note}</span>}
            </span>
          </label>
        ))}
      </div>
      {help}
      {error && (
        <span id={errId} className="field__error" role="alert">
          {error}
        </span>
      )}
    </fieldset>
  );
}

/**
 * Il segnale sul tempo d'esame si scrive dai numeri (UX-06): misura e soglia restano dati, la frase non anticipa la
 * conclusione («non è un esame reale») che spetta a chi valuta. Senza i numeri resta la frase del server.
 */
function reviewTimeSentence(s: Signal, rt?: { median: number | null; min: number | null }): string | null {
  if (s.key !== 'review_time' || !rt || rt.median === null || rt.min === null) return null;
  return s.level === 'alarm'
    ? t('Il tempo mediano ({median} s) è inferiore al minimo previsto ({min} s). Verifica se il controllo è stato svolto in modo adeguato.', { median: rt.median, min: rt.min })
    : t('Il tempo mediano ({median} s) è di poco sopra il minimo previsto ({min} s). Controlla che l’esame resti adeguato.', { median: rt.median, min: rt.min });
}

/** Segnali in una frase ciascuno; solo attenzione e allarme (§7.1). */
export function SignalList({ signals, label, reviewTime }: { signals: Signal[]; label?: string; reviewTime?: { median: number | null; min: number | null } }) {
  if (signals.length === 0) return null;
  return (
    <ul className="ovs-signals" aria-label={label ?? t('Segnali')}>
      {signals.map((s) => (
        <li key={`${s.key}-${s.level}`} className={`ovs-signal ovs-signal--${s.level}`}>
          <strong>{s.level === 'alarm' ? t('Allarme') : t('Da tenere d’occhio')}.</strong> {reviewTimeSentence(s, reviewTime) ?? s.sentence}
        </li>
      ))}
    </ul>
  );
}

/** Una riga per punto decisionale: nome, categoria in parole, stato, ultimo periodo (§7.1). */
export function PointList({ points, canOpen }: { points: PointRow[]; canOpen: boolean }) {
  return (
    <ul className="ovs-points">
      {points.map((p) => {
        const state = p.stepLabel ? t('In definizione: {step}', { step: p.stepLabel.toLowerCase() }) : p.statusLabel ?? p.status;
        const last = p.lastPeriod ? t('{period}: {reviewed} esaminate su {total}', { period: periodText(p.lastPeriod.period), reviewed: p.lastPeriod.reviewed, total: p.lastPeriod.totalCritical }) : p.status === 'approved' ? t('nessun dato caricato') : null;
        const body = (
          <>
            <span className="ovs-points__name">{p.name}</span>
            <span className="ovs-points__meta">
              {p.categoryLabel && <span className={`badge${p.category === 'A' || p.category === 'D' ? ' badge--high' : ''}`}>{p.categoryLabel}</span>}
              <span>{state}</span>
              {last && <span className="muted">· {last}</span>}
              {p.signals.some((s) => s.level === 'alarm') && <span className="badge badge--warn">{t('Allarme')}</span>}
            </span>
          </>
        );
        return (
          <li key={p.id}>
            {canOpen && p.canOpen ? (
              <Link to={`/sorveglianza/punti/${p.id}`} className="ovs-points__link" aria-label={`${p.name}: ${state}`}>
                {body}
              </Link>
            ) : (
              <div className="ovs-points__link">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Riga «Che cosa vede la piattaforma»: niente dati di singole persone (decisione U5). */
export function PrivacyNote() {
  return <p className="small muted ovs-privacy">{t('La piattaforma riceve solo numeri aggregati per mese e per decisione: non registra le scelte dei singoli e non fa classifiche per persona.')}</p>;
}
