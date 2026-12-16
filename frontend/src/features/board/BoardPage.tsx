import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { retireWords } from '../../lib/glossary';
import { Link, useNavigate } from 'react-router';
import { useBoardOverview, useCreateReport, type BoardOverview, type TodoItem } from '../../api/board';
import { ApiError } from '../../api/client';
import { Modal } from '../../components/Modal';
import { ErrorState, Loading } from '../../components/States';
import { NotReadyYet, serverNotReady } from '../ComingSoonPage';
import { Term } from '../../components/Term';
import { StatusHeader, type Actor } from '../../components/StatusHeader';
import { WhyItMatters } from '../../components/WhyItMatters';
import { nextActor } from '../../components/nextActor';
import { dayCountdown } from '../../lib/countdown';
import { mediumDate } from '../../lib/format';
import { boardError, boardHref, periodText, quarterOf, todayIso } from './boardText';
import { locale, t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';

/** «Tocca a te rivedere la bozza» (titolo del server) → «Rivedere la bozza»: chi agisce lo dice la riga sotto. */
function plainHeading(h: string) {
  const rest = h.replace(/^(Tocca a te|Your turn):?\s+(to\s+)?/i, '');
  return rest === h ? h : `${rest.charAt(0).toUpperCase()}${rest.slice(1)}`;
}

function TodoRow({ td }: { td: TodoItem }) {
  const due = dayCountdown(td.dueDate);
  const href = boardHref(td.action);
  const body = (
    <>
      <span className="inc-row__title">{retireWords(plainHeading(td.heading))}</span>
      <span className="ven-row__sentence">
        {td.waiting ? (
          <>{retireWords(td.sentence)} <strong>{td.actorLine && /^(Aspetta|Waiting)/.test(td.actorLine) ? t('{who}: tu non devi fare niente.', { who: td.actorLine }) : t('Ora tocca ad altri: tu non devi fare niente.')}</strong></>
        ) : (
          <>
            <strong>{t('Tocca a te: {what}.', { what: `${td.action.label.charAt(0).toLowerCase()}${td.action.label.slice(1)}` })}</strong> {retireWords(td.sentence)}
          </>
        )}
      </span>
      {href && !td.waiting && <span className="inc-row__go" aria-hidden="true">{td.action.label} →</span>}
    </>
  );
  return (
    <li className="inc-row">
      {href ? <Link to={href} className="inc-row__link" aria-label={`${td.heading}: ${td.action.label}`}>{body}</Link> : <div className="inc-row__link">{body}</div>}
      {td.dueDate && due && <span className={`inc-row__due${td.overdue || due.overdue ? ' is-overdue' : due.urgent ? ' is-urgent' : ''}`}>{td.overdue ? t('scaduto il') : t('entro il')} {mediumDate(td.dueDate)}</span>}
    </li>
  );
}

function CreateDialog({ o, onClose }: { o: BoardOverview; onClose: () => void }) {
  const create = useCreateReport();
  const navigate = useNavigate();
  const ids = { m: useId(), f: useId(), t: useId() };
  // la prima seduta prevista dalla cadenza che non ha ancora un report
  const taken = new Set(o.reports.map((r) => r.meetingDate));
  const proposed = o.cadence?.plannedMeetings.find((d) => d >= todayIso() && !taken.has(d)) ?? (o.nextMeeting && !taken.has(o.nextMeeting.date) ? o.nextMeeting.date : '');
  // R.13: se il server suggerisce il periodo della prossima seduta, si parte da quello
  const suggested = o.nextMeeting && proposed === o.nextMeeting.date && o.nextMeeting.suggestedPeriodFrom && o.nextMeeting.suggestedPeriodTo ? { from: o.nextMeeting.suggestedPeriodFrom, to: o.nextMeeting.suggestedPeriodTo } : null;
  const q = suggested ?? (proposed ? quarterOf(proposed) : { from: '', to: '' });
  const [meeting, setMeeting] = useState(proposed);
  const [from, setFrom] = useState(q.from);
  const [to, setTo] = useState(q.to);
  const [err, setErr] = useState<string | null>(null);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!meeting || meeting < todayIso()) return setErr(t('Indica la data della seduta (da oggi in poi).'));
    if (!from || !to || to < from) return setErr(t('La fine del periodo non può venire prima dell’inizio.'));
    setErr(null);
    create.mutate({ meetingDate: meeting, periodFrom: from, periodTo: to }, { onSuccess: (r) => { onClose(); if (r.id) navigate(`/board/report/${r.id}`); } });
  }
  return (
    <Modal title={t('Prepara la relazione')} onClose={onClose} busy={create.isPending} description={t('La piattaforma compone la bozza dai registri.')}>
      <form onSubmit={submit} noValidate className="report-form">
        <p style={{ marginTop: 0 }}>{t('La piattaforma compone la bozza con i dati di tutti i presidi attivi. Poi aggiungi i commenti e le decisioni da chiedere.')}</p>
        <div className="field">
          <label htmlFor={ids.m} className="field__label">{t('Data della seduta')}</label>
          <input id={ids.m} type="date" className="input" value={meeting} onChange={(e) => { setMeeting(e.target.value); if (e.target.value) { const x = quarterOf(e.target.value); setFrom(x.from); setTo(x.to); } }} />
          {o.cadence && <span className="field__hint">{t('Cadenza {frequency}: la proposta è la prossima seduta prevista.', { frequency: o.cadence.frequencyLabel })}</span>}
        </div>
        <div className="ovs-grid2">
          <div className="field">
            <label htmlFor={ids.f} className="field__label">{t('Periodo dal')}</label>
            <input id={ids.f} type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor={ids.t} className="field__label">{t('al')}</label>
            <input id={ids.t} type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>
        {(err || create.error) && (
          <div className="notice notice--warn" role="alert">
            {err ?? boardError(create.error)}
            {!err && create.error instanceof ApiError && create.error.code === 'REPORT_EXISTS' && typeof create.error.details.reportId === 'string' && (
              <> <Link to={`/board/report/${create.error.details.reportId}`}>{t('Apri quella relazione')}</Link></>
            )}
          </div>
        )}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={create.isPending}>{t('Annulla')}</button>
          <button type="submit" className="btn btn--primary" disabled={create.isPending}>{create.isPending ? t('Composizione…') : t('Componi la bozza')}</button>
        </div>
      </form>
    </Modal>
  );
}

/** «Relazione al vertice» (§7.1): che cosa tocca a me; poi la prossima seduta, le richieste aperte, le azioni in ritardo, le relazioni. */
export function BoardPage() {
  const q = useBoardOverview();
  const [creating, setCreating] = useState(false);

  const header = (lead: ReactNode | null, action?: ReactNode, actor?: Actor) => (
    <StatusHeader
      title={t('Relazione al vertice')}
      status={lead ?? <><Term k="vertice">{t('Il vertice')}</Term> {t('decide con i numeri dei registri, e le sue decisioni diventano azioni seguite.')}</>}
      actor={actor ?? { who: 'none', label: t('Sto leggendo la situazione') }}
      action={action}
    />
  );

  if (q.isPending) return <div className="inc-page">{header(null)}<Loading label={t('Caricamento delle relazioni…')} /></div>;
  if (q.isError && serverNotReady(q.error)) return <NotReadyYet title={t('Relazione al vertice')} />;
  if (q.isError) {
    const forbidden = (q.error as { status?: number }).status === 403;
    return (
      <div className="inc-page">
        {header(
          null,
          undefined,
          forbidden
            ? { who: 'none', label: t('Niente da fare qui per il tuo ruolo'), meanwhile: t('trovi le tue cose da fare in «Le mie attività».') }
            : { who: 'none', label: t('Non riesco a leggere le relazioni'), meanwhile: t('riprova tra poco con il pulsante qui sotto.') },
        )}
        {forbidden ? (
          <div role="alert" className="state state--error">
            <div className="state__title">{t('Non disponibile per il tuo ruolo.')}</div>
            <div>{t('Le relazioni al vertice le leggono il CAIO, Compliance, l’auditor e il vertice.')}</div>
          </div>
        ) : (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        )}
      </div>
    );
  }
  const o = q.data;
  const ns = o.nextStep;
  const pa = ns.primaryAction;
  const href = boardHref(pa);
  const action = pa ? (
    href ? <Link className="btn btn--primary btn--cta" to={href}>{pa.label}</Link>
      : pa.kind === 'create_report' && o.permissions.canCreate ? <button type="button" className="btn btn--primary btn--cta" onClick={() => setCreating(true)}>{pa.label}</button> : null
  ) : null;
  const lead = <>{retireWords(ns.sentence)}{ns.whatHappensNext ? <span className="small muted"> {ns.whatHappensNext}</span> : null}</>;
  const actor = nextActor(retireWords(ns.heading || t('Nessuna relazione da preparare adesso')), !!action, null);
  // «Tocca a te: azione decisa dal vertice» non dice che cosa fare: allora il verbo del pulsante («apri l’azione decisa dal vertice»)
  // il controllo del verbo vale per l’italiano; in inglese il titolo del server dice già che cosa fare
  if (actor.who === 'you' && pa?.label && locale().startsWith('it') && !/^\p{L}+(?:are|ere|ire|i|a)\b/iu.test(actor.does)) {
    const last = pa.label.trim().split(/[\s’']+/).pop()!.toLowerCase();
    const first = actor.does.split(/\s+/)[0].toLowerCase();
    const verb = `${pa.label.charAt(0).toLowerCase()}${pa.label.slice(1)}`;
    actor.does = last === first ? `${verb}${actor.does.slice(first.length)}` : `${verb} (${actor.does})`;
  }
  if (actor.who !== 'you') actor.meanwhile = <>{tx('ti avvisiamo quando serve un tuo passo; le altre cose da fare sono in <link>Le mie attività</link>.', { link: (c) => <Link to="/attivita">{c}</Link> })}</>;
  const nm = o.nextMeeting;

  return (
    <div className="inc-page brd-page">
      {header(lead, action ?? undefined, actor)}
      <WhyItMatters
        why={t('Il vertice risponde di come l’organizzazione usa l’AI: deve ricevere numeri veri a intervalli regolari e le sue decisioni devono diventare azioni che qualcuno esegue e verifica.')}
        example={t('La relazione trimestrale mostra due incidenti e un fornitore da contestare: il vertice decide di ridurre l’uso del chatbot, e la decisione diventa un’azione con una scadenza.')}
        law={t('AI Act, art. 4 (alfabetizzazione) e obblighi di governance di chi usa sistemi AI; doveri di vigilanza degli amministratori')}
        checkWithLawyer
      />

      {o.todo.length > 0 && (
        <section className="inc-todo has-items" aria-labelledby="brd-todo-h">
          <h2 id="brd-todo-h" className="card__title">{t('Da fare per te')}</h2>
          <ul className="inc-list" aria-label={t('Da fare per te')}>
            {o.todo.map((td, i) => <TodoRow key={`${td.kind}-${i}`} td={td} />)}
          </ul>
        </section>
      )}

      {nm && (
        <section className="card ovs-section" aria-labelledby="brd-next-h">
          <h2 id="brd-next-h" className="card__title">{t('Prossima seduta: {date}', { date: mediumDate(nm.date) })}</h2>
          <p className="ovs-tight">
            {nm.reportId ? <>{t('Report:')} <Link to={`/board/report/${nm.reportId}`}>{nm.reportStatusLabel?.toLowerCase() ?? t('apri')}</Link>. </> : nm.reportStatusLabel ? `${t('Relazione {status}.', { status: nm.reportStatusLabel.toLowerCase() })} ` : t('Relazione non ancora preparata. ')}
            {nm.prepareBy ? t('Da inviare per la revisione entro il {date}', { date: mediumDate(nm.prepareBy) }) : ''}{nm.reviewBy ? t(', al vertice entro il {date}.', { date: mediumDate(nm.reviewBy) }) : ''}
          </p>
        </section>
      )}

      {o.openRequests.length > 0 && (
        <section aria-labelledby="brd-open-h">
          <h2 id="brd-open-h" className="eyebrow">{t('Decisioni aperte al vertice')}</h2>
          <ul className="inc-list" aria-label={t('Decisioni aperte al vertice')}>
            {o.openRequests.map((r) => (
              <li key={r.id} className="inc-row">
                <Link to={`/board/report/${r.reportId}`} className="inc-row__link"><span className="inc-row__title">{r.question}</span></Link>
                {r.decideBy && <span className="inc-row__due">{t('entro il {date}', { date: mediumDate(r.decideBy) })}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {o.lateActions.length > 0 && (
        <section aria-labelledby="brd-late-h">
          <h2 id="brd-late-h" className="eyebrow">{t('Azioni del vertice in ritardo o rinviate')}</h2>
          <ul className="inc-list" aria-label={t('Azioni del vertice in ritardo o rinviate')}>
            {o.lateActions.map((a) => (
              <li key={a.id} className="inc-row">
                <Link to={`/azioni/${a.id}`} className="inc-row__link">
                  <span className="inc-row__title">{a.title}</span>
                  <span className="ven-row__sentence">{a.ownerName ?? '—'} · {t('scadenza originale {date}', { date: mediumDate(a.originalDueDate) })}{a.postponements ? ` · ${tp('un rinvio|{count} rinvii', a.postponements)}, ${t('ora {date}', { date: mediumDate(a.dueDate) })}` : ''}</span>
                </Link>
                {a.overdue && <span className="inc-row__due is-overdue">{t('in ritardo')}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="brd-list-h">
        <h2 id="brd-list-h" className="eyebrow">{t('Report')}</h2>
        {o.permissions.canCreate && pa?.kind !== 'create_report' && (
          <p className="brd-tight">
            <button type="button" className="link-btn" onClick={() => setCreating(true)}>{t('Prepara una relazione per un’altra seduta')}</button>
          </p>
        )}
        {o.reports.length === 0 ? <p className="muted">{t('Nessun report ancora.')}</p> : (
          <ul className="inc-list" aria-label={t('Relazioni')}>
            {o.reports.map((r) => (
              <li key={r.id} className="inc-row">
                {(() => {
                  const inner = (
                    <>
                      <span className="inc-row__title">{r.title}</span>
                      <span className="ven-row__sentence">
                        {t('Periodo {period}', { period: periodText(r.periodFrom, r.periodTo) })} · {tp('{count} decisione richiesta|{count} decisioni richieste', r.requestsTotal)}{r.requestsOpen ? `, ${t('{n} aperte', { n: r.requestsOpen })}` : ''}
                        {r.version ? ` · ${t('versione {n}', { n: r.version })}` : ''}
                      </span>
                    </>
                  );
                  return r.canOpen ? <Link to={`/board/report/${r.id}`} className="inc-row__link">{inner}</Link> : <div className="inc-row__link">{inner}</div>;
                })()}
                <span className={`badge${r.status === 'approved' ? ' badge--brand' : r.status === 'issued' ? ' badge--warn' : ''}`}>{r.statusLabel}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <details className="collapsible">
        <summary>{t('Indicatori')} <span className="inc-details__hint">{t('per il quadro d’insieme, non sono obiettivi')}</span></summary>
        <ul className="plain-list">
          {o.indicators.map((i) => (
            <li key={i.code}>
              {i.label}: <strong>{t('{n} su {total}', { n: i.numerator, total: i.denominator })}</strong>
              {i.note && <div className="small muted">{i.note}</div>}
            </li>
          ))}
        </ul>
      </details>

      <p className="small muted">{t('Il report aiuta il vertice a esercitare la supervisione: le indicazioni normative sono orientative e da verificare con un legale.')}</p>

      {creating && <CreateDialog o={o} onClose={() => setCreating(false)} />}
    </div>
  );
}
