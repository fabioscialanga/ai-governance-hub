import { useShortNameOf } from '../../api/hooks';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { useCreateEngagement, type AuditAction, type Coverage, type EngagementRow, type FindingRow, type HistoryEntry } from '../../api/assurance';
import { Modal } from '../../components/Modal';
import { dayCountdown } from '../../lib/countdown';
import { mediumDate } from '../../lib/format';
import { auditError, auditHref, MAX_WINDOW_DAYS, plusDays, todayIso } from './assuranceText';
import { historyText } from '../../lib/auditText';

import { t, tp } from '../../i18n';
export function Section({ id, title, hint, children, className = '' }: { id: string; title: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ovs-section ${className}`} aria-labelledby={id}>
      <h2 id={id} className="card__title">{title}</h2>
      {hint && <p className="small muted ovs-tight">{hint}</p>}
      {children}
    </section>
  );
}

/** Il pulsante principale: un link quando il lavoro è altrove, niente quando il modulo è nella pagina. */
export function ActionLink({ a, className = 'btn btn--primary btn--cta', onLocal }: { a: AuditAction | null; className?: string; onLocal?: (a: AuditAction) => void }) {
  if (!a) return null;
  const href = auditHref(a);
  if (href) return <Link className={className} to={href}>{a.label}</Link>;
  if (onLocal) return <button type="button" className={className} onClick={() => onLocal(a)}>{a.label}</button>;
  return null;
}

/** Copertura sempre insieme al divario: mai un numero solo (§7.1). */
export function CoverageLine({ c, year, gapDecisionLabel }: { c: Coverage | null; year: number; gapDecisionLabel?: string | null }) {
  if (!c) return null;
  const pct = (n: number) => (c.perimeter ? Math.round((n / c.perimeter) * 100) : 0);
  return (
    <div className="aud-coverage">
      <div className="aud-coverage__bar" aria-hidden="true">
        <span className="aud-coverage__done" style={{ width: `${pct(c.verified)}%` }} />
        <span className="aud-coverage__plan" style={{ width: `${Math.max(0, pct(c.achievable) - pct(c.verified))}%` }} />
      </div>
      <ul className="aud-coverage__facts">
        <li><strong>{c.perimeter}</strong> {t('impieghi in esercizio, tutti nel piano')}</li>
        <li><strong>{c.needed}</strong> {t('necessari nel {year}', { year })}</li>
        <li>{c.gap === null ? <span className="muted">{t('possibili: giornate non ancora indicate')}</span> : <><strong>{c.achievableNeeded}</strong> {t('possibili con le risorse')}</>}</li>
        {c.gap !== null && <li className={c.gap > 0 ? 'aud-gap' : ''}><strong>{c.gap}</strong> {tp('necessario scoperto|necessari scoperti', c.gap)}{gapDecisionLabel ? ` · ${gapDecisionLabel}` : ''}</li>}
        <li><strong>{c.verified}</strong> {t('verificati finora')}{c.previousYear ? <span className="muted"> · {t('{year}: {verified} su {perimeter}', { year: c.previousYear.year, verified: c.previousYear.verified, perimeter: c.previousYear.perimeter })}</span> : null}</li>
      </ul>
    </div>
  );
}

export function GradeBadge({ grade, label }: { grade: string; label: string | null }) {
  const cls = grade === 'major_nc' ? ' badge--high' : grade === 'nc' ? ' badge--warn' : '';
  return <span className={`badge${cls}`}>{label ?? grade}</span>;
}

/** Rilievo ricorrente (audit-0.2.0): lo stesso criterio era già stato chiuso sullo stesso impiego, il grado è salito di uno. */
export function RecurrentBadge({ count = 0, escalated = false }: { count?: number; escalated?: boolean }) {
  // audit-0.4.0: quante volte si è ripresentato; dalla terza sale al CAIO (o al vertice)
  const times = count > 1 ? ` · ${t('{count} volte', { count })}` : '';
  return (
    <span className={`badge ${escalated ? 'badge--high' : 'badge--warn'} aud-recurrent`} title={escalated ? t('Si è ripresentato {count} volte: è salito al CAIO (o al vertice), che decide come intervenire.', { count }) : t('Il problema si è ripresentato dopo la correzione, oppure era già stato chiuso su questo impiego negli ultimi 24 mesi.')}>
      {t('ricorrente')}{times}{escalated ? t(' · in mano al CAIO o al vertice') : ''}
    </span>
  );
}

export function FindingList({ findings, label = t('Rilievi'), showSystem = true }: { findings: FindingRow[]; label?: string; showSystem?: boolean }) {
  const sn = useShortNameOf();
  return (
    <ul className="inc-list" aria-label={label}>
      {findings.map((f) => {
        const due = f.status === 'awaiting_decision' ? dayCountdown(f.decisionDueDate) : null;
        const body = (
          <>
            <span className="inc-row__title">{f.title}</span>
            <span className="ven-row__sentence">
              <GradeBadge grade={f.grade} label={f.gradeLabel} />{f.recurrent && <RecurrentBadge count={f.recurrenceCount} escalated={!!f.recurrenceEscalatedAt} />} {f.statusLabel ?? f.status}
              {showSystem && f.systemName ? ` · ${sn(f.systemId, f.systemName, f.systemShortName)}` : ''}
              {f.ownerName ? ` · ${f.ownerName}` : ''}
            </span>
          </>
        );
        return (
          <li key={f.id} className="inc-row">
            {f.canOpen ? <Link to={`/verifiche/rilievi/${f.id}`} className="inc-row__link">{body}</Link> : <div className="inc-row__link">{body}</div>}
            {f.decisionDueDate && f.status === 'awaiting_decision' && (
              <span className={`inc-row__due${f.overdue ? ' is-overdue' : due?.urgent ? ' is-urgent' : ''}`}>{f.overdue ? t('decisione scaduta il {date}', { date: mediumDate(f.decisionDueDate) }) : t('decidere entro il {date}', { date: mediumDate(f.decisionDueDate) })}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function EngagementList({ rows, label }: { rows: EngagementRow[]; label: string }) {
  const sn = useShortNameOf();
  return (
    <ul className="inc-list" aria-label={label}>
      {rows.map((e) => {
        const body = (
          <>
            <span className="inc-row__title">{e.kindLabel ? `${e.kindLabel.charAt(0).toUpperCase()}${e.kindLabel.slice(1)} · ` : ''}{(sn(e.systemId, e.systemName, e.systemShortName) || t('Impiego'))}</span>
            <span className="ven-row__sentence">{e.sentence}</span>
            {e.leadAuditorName && <span className="inc-row__state">{t('conduce {name}', { name: e.leadAuditorName })}</span>}
          </>
        );
        return (
          <li key={e.id} className="inc-row">
            {e.canOpen ? <Link to={`/verifiche/incarichi/${e.id}`} className="inc-row__link">{body}</Link> : <div className="inc-row__link">{body}</div>}
            {e.status === 'cancelled' ? <span className="inc-row__due">{t('Annullata')}</span>
              : e.status === 'suspended' ? <span className="inc-row__due aud-warn-text">{t('Sospesa: manca chi la conduce')}</span>
              : e.stepLabel && <span className="inc-row__due">{e.stepLabel}</span>}
          </li>
        );
      })}
    </ul>
  );
}

export function HistoryBox({ history }: { history: HistoryEntry[] }) {
  return (
    <details className="collapsible">
      <summary>{t('Storia')} <span className="inc-details__hint">{t('chi ha fatto che cosa, e perché')}</span></summary>
      {history.length === 0 ? (
        <p className="muted">{t('Nessun fatto registrato.')}</p>
      ) : (
        <ul className="ovs-history">
          {history.map((h, i) => (
            <li key={`${h.occurredAt}-${i}`}>
              <span className="small muted">{mediumDate(h.occurredAt)}{h.actorName ? ` · ${h.actorName}` : ''}</span>
              <span>{historyText(h)}</span>
              {h.rationale && <span className="small muted">«{h.rationale}»</span>}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

/** Avvio di una verifica: da una riga del piano approvato o da una verifica anticipata chiesta dalla sorveglianza. */
export function StartEngagementDialog({ title, sentence, planItemId, originRef, onClose }: { title: string; sentence: string; planItemId?: string; originRef?: string; onClose: () => void }) {
  const create = useCreateEngagement();
  const navigate = useNavigate();
  const ids = { from: useId(), to: useId() };
  const [from, setFrom] = useState(plusDays(todayIso(), 2));
  const [to, setTo] = useState(plusDays(todayIso(), 13));
  const [err, setErr] = useState<string | null>(null);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!from || !to || to < from) return setErr(t('Indica le date: la fine non può venire prima dell’inizio.'));
    if (from < todayIso()) return setErr(t('La finestra non può iniziare nel passato.'));
    if (to > plusDays(from, MAX_WINDOW_DAYS)) return setErr(t('Il lavoro sul campo dura al più un anno: avvicina la data di fine.'));
    setErr(null);
    create.mutate({ planItemId, originRef, windowFrom: from, windowTo: to }, { onSuccess: (eng) => { onClose(); if (eng.id) navigate(`/verifiche/incarichi/${eng.id}`); } });
  }
  return (
    <Modal title={title} onClose={onClose} busy={create.isPending} description={sentence}>
      <form onSubmit={submit} noValidate className="report-form">
        <p className="small" style={{ marginTop: 0 }}>{sentence}</p>
        <div className="ovs-grid2">
          <div className="field">
            <label htmlFor={ids.from} className="field__label">{t('Lavoro sul campo dal')}</label>
            <input id={ids.from} type="date" className="input" value={from} min={todayIso()} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor={ids.to} className="field__label">{t('al')}</label>
            <input id={ids.to} type="date" className="input" value={to} min={from} max={from ? plusDays(from, MAX_WINDOW_DAYS) : undefined} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>
        <p className="small muted">{t('Al più un anno di lavoro sul campo. Prima di iniziare la piattaforma controlla i tuoi coinvolgimenti con l’impiego negli ultimi 24 mesi.')}</p>
        {(err || create.error) && <div className="notice notice--warn" role="alert">{err ?? auditError(create.error)}</div>}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={create.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={create.isPending}>{create.isPending ? t('Avvio…') : t('Avvia la verifica')}</button>
        </div>
      </form>
    </Modal>
  );
}
