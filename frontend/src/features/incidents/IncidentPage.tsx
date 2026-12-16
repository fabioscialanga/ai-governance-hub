import { useMe, useShortNameOf } from '../../api/hooks';
import { isMyTurn } from '../../lib/myTurn';
import { Announce } from '../../components/Announce';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { PageError } from '../../components/PageError';
import { Link, useParams } from 'react-router';
import { useClosureOverdue, useIncident, useIncidentTimeline, type IncidentDetail } from '../../api/incidents';
import { errorMessage } from '../../api/client';
import { MIN_RATIONALE } from '../../components/RationaleDialog';
import { type NextTone } from '../../components/NextStepBox';
import { StatusHeader } from '../../components/StatusHeader';
import { nextActor } from '../../components/nextActor';
import { ResetPerViewer } from '../../components/ResetPerViewer';
import { ErrorState, Loading } from '../../components/States';
import { Stepper } from '../../components/Stepper';
import { clock, countdown, durationText, useNow } from '../../lib/countdown';
import { longDate, mediumDate } from '../../lib/format';
import { EXTENT_OPTIONS, HARM_OPTIONS, levelLabel, levelRank, REVERSIBILITY_OPTIONS } from '../../lib/severity';
import { ContainmentSection } from './ContainmentSection';
import { IncidentActionsSection } from './IncidentActionsSection';
import { ANSWER3_TEXT, DETECTED_BY_OPTIONS, INCIDENT_STATUS_TEXT } from './incidentText';
import { ObligationsSection } from './ObligationsSection';
import { RcaSection } from './RcaSection';
import { SeverityRevision } from './SeverityRevision';
import { TriagePanel } from './TriagePanel';
import { historyText } from '../../lib/auditText';
import { getLang, t } from '../../i18n';

type SectionKey = 'overdue' | 'triage' | 'what' | 'severity' | 'containment' | 'obligations' | 'rca' | 'actions' | 'timeline';

/** In quale sezione si fa l'azione principale indicata dal server. */
const ACTION_SECTION: Record<string, SectionKey> = {
  triage: 'triage',
  choose_containment: 'containment',
  suspend_and_inform: 'containment',
  mark_contained: 'containment',
  confirm_containment: 'containment',
  assess_obligations: 'obligations',
  write_rca: 'rca',
  create_actions: 'actions',
  explain_closure_overdue: 'overdue',
};
/** Azioni che si fanno nella pagina dell'azione o nel dettaglio dell'attività: senza attività si apre la sezione «Azioni». */
const ACTIONS_FALLBACK = ['declare_action', 'verify_action', 'complete_actions'];

const KIND_TEXT: Record<string, string> = { reminder: t('Promemoria'), overdue: t('Scaduto'), escalation: t('Passato al livello superiore') };

export function SeverityBadge({ value, label }: { value: string | null; label: string | null }) {
  if (!value) return <span className="badge">{t('Gravità non ancora valutata')}</span>;
  // la sigla («S2») non serve a chi legge: «gravità alta»; resta nel titolo per chi la cerca
  const plain = label?.replace(/^S\d\s*[–-]\s*/, '');
  return <span className={`sev sev--${value}`} title={label ?? undefined}>{plain && plain !== label ? t('gravità {level}', { level: plain }) : label ?? value.toUpperCase()}</span>;
}

function minutesBetween(a: string | null, b: string | null): number | null {
  if (!a || !b) return null;
  return Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60_000);
}

/** I tre tempi misurati (§7.2): rilevazione, contenimento, chiusura. */
function TimesStrip({ inc }: { inc: IncidentDetail }) {
  const now = useNow();
  const tm = inc.times;
  const det = minutesBetween(tm.firstEffectAt, tm.detectedAt);
  const cont = minutesBetween(tm.detectedAt, tm.containedAt);
  const closeArt = getLang() === 'en' ? '' : tm.closureDueAt && /^(8|11) /.test(longDate(tm.closureDueAt)) ? 'l’' : 'il '; // i18n-ok: articolo italiano
  const items: { label: string; value: string; note?: string; warn?: boolean }[] = [
    det !== null
      ? { label: t('Rilevato'), value: t('dopo {time}', { time: durationText(det) }), note: tm.firstEffectEstimated ? t('inizio stimato') : t('dal primo effetto') }
      : { label: t('Rilevato'), value: tm.detectedAt ? `${mediumDate(tm.detectedAt)}, ${clock(tm.detectedAt)}` : '—', note: t('inizio non noto') },
    cont !== null
      ? { label: t('Contenuto'), value: t('dopo {time}', { time: durationText(cont) }), warn: !!tm.containmentDueAt && tm.containedAt! > tm.containmentDueAt, note: tm.containmentDueAt && tm.containedAt! > tm.containmentDueAt ? t('oltre il termine') : t('nei termini') }
      : { label: t('Contenuto'), value: t('non ancora'), note: tm.containmentDueAt ? t('entro {date}', { date: `${mediumDate(tm.containmentDueAt)}, ${clock(tm.containmentDueAt)}` }) : undefined, warn: !!tm.containmentDueAt && tm.containmentDueAt < now.toISOString() },
    tm.closedAt
      ? { label: t('Chiuso'), value: t('in {time}', { time: durationText(minutesBetween(tm.firstEffectAt ?? tm.detectedAt, tm.closedAt) ?? 0) }), note: tm.closureDueAt && tm.closedAt > tm.closureDueAt ? t('oltre il termine') : t('nei termini') }
      : { label: t('Aperto da'), value: durationText(minutesBetween(tm.detectedAt, now.toISOString()) ?? 0), note: tm.closureDueAt ? t('chiusura entro {date}', { date: `${closeArt}${longDate(tm.closureDueAt).replace(/ \d{4}$/, '')}` }) : undefined, warn: !!tm.closureDueAt && tm.closureDueAt < now.toISOString() },
  ];
  return (
    <dl className="times" aria-label={t('I tre tempi dell’incidente')}>
      {items.map((x) => (
        <div key={x.label} className={`times__item${x.warn ? ' is-warn' : ''}`}>
          <dt>{x.label}</dt>
          <dd>
            {x.value}
            {x.note && <span className="times__note">{x.note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Section({ k, title, hint, open, onToggle, children, refFor }: { k: SectionKey; title: string; hint?: string | null; open: boolean; onToggle: (k: SectionKey, v: boolean) => void; children: ReactNode; refFor: (k: SectionKey, el: HTMLDetailsElement | null) => void }) {
  return (
    <details className="collapsible inc-details" open={open} onToggle={(e) => onToggle(k, (e.target as HTMLDetailsElement).open)} ref={(el) => refFor(k, el)} id={`sez-${k}`}>
      <summary>
        <span>{title}</span>
        {hint && <span className="inc-details__hint">{hint}</span>}
      </summary>
      {open && children}
    </details>
  );
}

function Timeline({ id }: { id: string }) {
  const q = useIncidentTimeline(id);
  if (q.isPending) return <Loading lines={2} label={t('Caricamento della cronologia…')} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <ol className="timeline">
      {q.data.map((e) => (
        <li key={e.id}>
          <span className="timeline__when">
            {mediumDate(e.occurredAt)} {clock(e.occurredAt)}
          </span>{' '}
          {historyText(e)}
          {e.actorName ? ` — ${e.actorName}` : ''}
          {e.rationale && <div className="small muted">«{e.rationale}»</div>}
        </li>
      ))}
    </ol>
  );
}

/** Promemoria, ritardi e passaggi di livello registrati dall'orologio delle scadenze (dalla cronologia). */
function Reminders({ id }: { id: string }) {
  const q = useIncidentTimeline(id);
  // il server marca gli eventi dell'orologio delle scadenze con `kind` (modifica 12)
  const list = (q.data ?? []).filter((e) => !!e.kind).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, 3);
  if (list.length === 0) return null;
  return (
    <section className="reminders" aria-labelledby="rem-h">
      <h2 id="rem-h" className="eyebrow">{t('Solleciti e passaggi di livello')}</h2>
      <ul>
        {list.map((e) => (
          <li key={e.id} className={e.kind === 'escalation' || e.kind === 'overdue' ? 'is-escalation' : ''}>
            <span className="timeline__when">{mediumDate(e.occurredAt)} {clock(e.occurredAt)}</span> <strong>{KIND_TEXT[e.kind ?? ''] ?? ''}:</strong> {historyText(e)}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Termine di chiusura superato: l'incidente non si chiude d'ufficio, si registrano motivo e nuova data (AC.2). */
function ClosureOverdueForm({ inc, onDone }: { inc: IncidentDetail; onDone: (m: string) => void }) {
  const send = useClosureOverdue(inc.id);
  const ids = { r: useId(), d: useId() };
  const [reason, setReason] = useState('');
  const [date, setDate] = useState('');
  const [err, setErr] = useState<string | null>(null);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (reason.trim().length < MIN_RATIONALE) return setErr(t('Scrivi il motivo (almeno {n} caratteri).', { n: MIN_RATIONALE }));
    if (!date) return setErr(t('Indica la nuova data prevista di chiusura.'));
    setErr(null);
    send.mutate({ reason: reason.trim(), expectedDate: date }, { onSuccess: () => onDone(t('Motivo e nuova data registrati.')) });
  }
  return (
    <form className="inc-section" onSubmit={submit} noValidate aria-label={t('Motivo del ritardo e nuova data')}>
      <p>{t('Il termine di chiusura{date} è superato. L’incidente non si chiude d’ufficio: scrivi perché e quando pensi di chiuderlo. Nell’indicatore resta comunque «fuori termine».', { date: inc.times.closureDueAt ? ` (${mediumDate(inc.times.closureDueAt)})` : '' })}</p>
      <div className="field">
        <label htmlFor={ids.r} className="field__label">{t('Perché non è chiuso nei termini')}</label>
        <textarea id={ids.r} className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={ids.d} className="field__label">{t('Nuova data prevista')}</label>
        <input id={ids.d} className="input" type="date" min={new Date().toISOString().slice(0, 10)} value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      {(err || send.isError) && <p className="notice notice--warn" role="alert">{err ?? errorMessage(send.error)}</p>}
      <div>
        <button type="submit" className="btn btn--primary" disabled={send.isPending}>{send.isPending ? t('Invio…') : t('Registra motivo e data')}</button>
      </div>
    </form>
  );
}

export function IncidentPage() {
  const { incidentId } = useParams();
  // cambiando utente o incidente la pagina riparte da zero: nessun avviso dell'utente precedente
  return (
    <ResetPerViewer ids={[incidentId]}>
      <IncidentView />
    </ResetPerViewer>
  );
}

/**
 * UX-12: chi aspetta la classificazione legge a chi è assegnata e il termine, al passato se è superato. Data, ora e
 * ritardo vengono dallo stesso termine (`nextStep.dueAt`); il perché «non tu» resta per il responsabile dell'impiego.
 */
function triageWaitText(inc: IncidentDetail, meId: string | null, now: Date): string | null {
  const ns = inc.nextStep;
  if (inc.status !== 'triage' || isMyTurn(inc) || !ns?.actorName || (meId && ns.actorId === meId)) return null;
  // contratto 0.28.0 (giro 26): il server dice già «Assegnato a … Termine …»: si usa la sua frase, non se ne fa una seconda
  if (/Assegnato a /.test(ns.sentence ?? '') && /Termine/.test(ns.sentence ?? '')) return ns.sentence;
  const esc = ns.actorName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const role = new RegExp(`${esc}\\s*\\(([^)]+)\\)`).exec(ns.sentence ?? '')?.[1] ?? null;
  const why = meId && inc.system.ownerId === meId ? t('Non puoi classificarlo tu perché sei responsabile di {system}.', { system: inc.system.name }) : null;
  const who = role ? t('Assegnato a {name} ({role}).', { name: ns.actorName, role }) : t('Assegnato a {name}.', { name: ns.actorName });
  const cd = countdown(ns.dueAt, now);
  const term = !ns.dueAt || !cd ? null : termText(ns.dueAt, cd, now);
  return [why, who, term].filter(Boolean).join(' ');
}

/** «Termine: oggi alle 16:40 (mancano 6 ore).» oppure «Termine scaduto il 30 nov 2026 alle 16:40 (da 10 giorni).»: data, ora e ritardo dalla stessa scadenza. */
function termText(iso: string, cd: { overdue: boolean; left: string; text: string }, now: Date): string {
  const time = clock(iso);
  const tomorrow = new Date(now.getTime() + 86_400_000);
  const day = mediumDate(iso) === mediumDate(now.toISOString())
    ? t('oggi alle {time}', { time })
    : mediumDate(iso) === mediumDate(tomorrow.toISOString())
      ? t('domani alle {time}', { time })
      : t('il {date} alle {time}', { date: mediumDate(iso), time });
  return cd.overdue ? t('Termine scaduto {day} (da {left}).', { day, left: cd.left }) : t('Termine: {day} ({left}).', { day, left: cd.text });
}

function IncidentView() {
  const sn = useShortNameOf();
  const { incidentId } = useParams();
  const q = useIncident(incidentId);
  const [open, setOpen] = useState<Partial<Record<SectionKey, boolean>>>({});
  const [announce, setAnnounce] = useState('');
  const refs = useRef<Partial<Record<SectionKey, HTMLDetailsElement | null>>>({});
  const kind = q.data?.nextStep?.primaryAction?.kind ?? null;
  const lastKind = useRef<string | null>(null);
  const now = useNow();
  const me = useMe();

  // La sezione in cui tocca a me agire si apre da sola (anche quando il passo cambia).
  useEffect(() => {
    if (!q.data || kind === lastKind.current) return;
    lastKind.current = kind;
    const sec = kind ? ACTION_SECTION[kind] : undefined;
    if (sec) setOpen((o) => ({ ...o, [sec]: true }));
  }, [q.data, kind]);

  if (q.isPending) return <Loading lines={6} label={t('Caricamento dell’incidente…')} />;
  if (q.isError) return <PageError title={t('Incidente')} error={q.error} onRetry={() => void q.refetch()} back={{ to: '/incidenti', label: t('Incidenti') }} />;
  const inc = q.data;
  // chi vede solo la sintesi (board, persone non coinvolte) riceve il racconto vuoto
  const full = inc.whatHappened !== '';
  const ns = inc.nextStep;
  // in sola lettura (presidio spento o incidente chiuso) non si propone nessuna azione
  const pa = inc.readOnly ? null : ns?.primaryAction ?? null;

  const toggle = (k: SectionKey, v: boolean) => setOpen((o) => (o[k] === v ? o : { ...o, [k]: v }));
  const goTo = (k: SectionKey) => {
    setOpen((o) => ({ ...o, [k]: true }));
    window.setTimeout(() => {
      const el = refs.current[k];
      el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      el?.querySelector<HTMLElement>('summary')?.focus();
    }, 0);
  };
  const done = (msg: string) => setAnnounce(msg);

  let action: ReactNode = null;
  if (pa) {
    const sec = ACTION_SECTION[pa.kind];
    if (sec) {
      action = (
        <button type="button" className="btn btn--primary btn--cta" onClick={() => goTo(sec)}>
          {pa.label}
        </button>
      );
    } else if (pa.taskId) {
      action = (
        <Link className="btn btn--primary btn--cta" to={`/attivita/${pa.taskId}`}>
          {pa.label}
        </Link>
      );
    } else if (pa.actionId) {
      action = (
        <Link className="btn btn--primary btn--cta" to={`/azioni/${pa.actionId}`}>
          {pa.label}
        </Link>
      );
    } else if (ACTIONS_FALLBACK.includes(pa.kind)) {
      action = (
        <button type="button" className="btn btn--primary btn--cta" onClick={() => goTo('actions')}>
          {pa.label}
        </button>
      );
    }
  }
  const tone: NextTone = pa ? 'you' : inc.status === 'closed' || inc.status === 'not_an_incident' ? 'calm' : 'waiting';
  const measure = inc.containments.filter((c) => !c.liftedAt).sort((a, b) => levelRank(b.level) - levelRank(a.level))[0];
  const statusText = inc.statusLabel ?? INCIDENT_STATUS_TEXT[inc.status] ?? inc.status;
  const oblHint = inc.obligationsSummary.due > 0 ? t('{n} da fare', { n: inc.obligationsSummary.due }) : inc.status === 'triage' ? null : t('nessuna da fare');
  const actHint = inc.actionsSummary.total ? t('{closed} chiuse su {total}', { closed: inc.actionsSummary.closed, total: inc.actionsSummary.total }) : null;
  const showSec = (k: SectionKey) => !!open[k];
  const dueCd = countdown(ns?.dueAt, now);
  const triageText = triageWaitText(inc, me.data?.id ?? null, now);
  const reg = (k: SectionKey, el: HTMLDetailsElement | null) => {
    refs.current[k] = el;
  };

  return (
    <div className="inc-page">
      <StatusHeader
        crumbs={<><Link to="/incidenti">{t('Incidenti')}</Link> / <span aria-current="page">{t('questo incidente')}</span></>}
        badge={{ text: statusText, tone: inc.status === 'closed' ? 'calm' : inc.escalationLevel > 0 || dueCd?.overdue ? 'warn' : 'specific' }}
        title={inc.title}
        status={triageText ?? ns?.sentence ?? statusText}
        actor={
          ns
            ? nextActor(ns.heading, isMyTurn(inc), isMyTurn(inc) ? null : ns.detail ?? t('niente da fare per te; ti avvisiamo quando cambia qualcosa.'))
            : { who: 'none', label: statusText }
        }
        action={action ?? undefined}
        tone={dueCd?.overdue && tone !== 'calm' ? 'warn' : tone === 'calm' ? 'done' : 'default'}
      >
        <p className="small muted">
          {inc.system.id ? <Link to={`/sistemi/${inc.system.id}`}>{sn(inc.system.id, inc.system.name)}</Link> : sn(inc.system.id, inc.system.name)}
          {' · '}
          <SeverityBadge value={inc.severity.value} label={inc.severity.label} />
          {inc.escalationLevel > 0 && <>{t(' · portato al livello superiore ({n})', { n: inc.escalationLevel })}</>}
        </p>
        {/* la scadenza si dice una volta: se la frase in alto la contiene già, niente riga a parte */}
        {dueCd && !inc.readOnly && !triageText?.includes(clock(ns!.dueAt!)) && (
          <p className={`next__clock${dueCd.urgent ? ' is-urgent' : ''}`}>
            {dueCd.overdue ? t('Termine scaduto da {left}', { left: dueCd.left }) : t('Scadenza: {when}', { when: dueCd.full })}
          </p>
        )}
        {[
          inc.people.incidentManager ? t('Lo segue {name}.', { name: inc.people.incidentManager.name }) : inc.status === 'triage' && !triageText ? t('Lo classifica {name}.', { name: inc.people.classifier?.name ?? t('una persona di Security o Compliance') }) : null,
          measure ? t('Misura in vigore: {measure}.', { measure: (measure.levelLabel ?? levelLabel(measure.level)).toLowerCase() }) : null,
        ]
          .filter((f): f is string => !!f && !(triageText ?? ns?.sentence ?? '').includes(f.replace(/\.$/, '').split(':')[0]))
          .map((f) => (
            <p key={f} className="small">{f}</p>
          ))}
      </StatusHeader>

      {inc.readOnly && inc.status !== 'closed' && (
        <p className="notice notice--warn">{t('Il presidio Incidenti non è attivo: l’incidente resta consultabile ma non si può portare avanti finché il CAIO non lo riattiva.')}</p>
      )}

      <Announce text={announce} />

      <TimesStrip inc={inc} />

      {full && <Reminders id={inc.id} />}

      {inc.related.length > 0 && (
        <p className="notice">
          {t('Potrebbero essere lo stesso problema:')} {inc.related.map((r, i) => (
            <span key={r.id}>
              {i > 0 && ', '}
              «<Link to={`/incidenti/${r.id}`}>{r.title}</Link>»
            </span>
          ))}{' '}
          {t('(stesso impiego e stesso tipo di problema, segnalati a pochi giorni di distanza).')}
        </p>
      )}

      {inc.workflow && inc.workflow.steps.length > 0 && (
        <div className="inc-steps">
          <Stepper steps={inc.workflow.steps} currentStep={inc.workflow.currentStep} label={t('Il percorso dell’incidente')} />
        </div>
      )}

      {inc.closureOverdue && (
        <p className="notice">
          {t('Termine di chiusura superato. Motivo registrato: «{reason}»{date}.', { reason: inc.closureOverdue.reason, date: inc.closureOverdue.expectedDate ? t('; nuova data prevista {date}', { date: mediumDate(inc.closureOverdue.expectedDate) }) : '' })}
        </p>
      )}

      <div className="inc-sections">
        {(inc.allowedActions.includes('explain_closure_overdue') || pa?.kind === 'explain_closure_overdue') && (
          <Section k="overdue" title={t('Termine di chiusura superato')} hint={t('da fare da te')} open={showSec('overdue')} onToggle={toggle} refFor={reg}>
            <ClosureOverdueForm inc={inc} onDone={done} />
          </Section>
        )}
        {inc.allowedActions.includes('triage') && (
          <Section k="triage" title={t('Classificazione')} hint={t('da fare da te')} open={showSec('triage')} onToggle={toggle} refFor={reg}>
            <TriagePanel incident={inc} onDone={done} />
          </Section>
        )}
        {full && (
          <Section k="what" title={t('Che cosa è successo')} open={showSec('what')} onToggle={toggle} refFor={reg}>
            <div className="inc-section">
              <p>{inc.whatHappened}</p>
              <dl className="kv kv--inline">
                {inc.people.reporter && (
                  <div>
                    <dt>{t('Segnalato da')}</dt>
                    <dd>{inc.people.reporter.name}{inc.times.reportedAt ? t(', {date} alle {time}', { date: mediumDate(inc.times.reportedAt), time: clock(inc.times.reportedAt) }) : ''}</dd>
                  </div>
                )}
                {inc.detectedBy && (
                  <div>
                    <dt>{t('Come ce ne siamo accorti')}</dt>
                    <dd>{DETECTED_BY_OPTIONS.find((o) => o.value === inc.detectedBy)?.label ?? inc.detectedBy}</dd>
                  </div>
                )}
                {inc.times.firstEffectAt && (
                  <div>
                    <dt>{t('Iniziato')}</dt>
                    <dd>{t('{date} alle {time}', { date: mediumDate(inc.times.firstEffectAt), time: clock(inc.times.firstEffectAt) })}{inc.times.firstEffectEstimated ? t(' (stima)') : ''}</dd>
                  </div>
                )}
                {inc.times.detectedAt && (
                  <div>
                    <dt>{t('Notato')}</dt>
                    <dd>{t('{date} alle {time}', { date: mediumDate(inc.times.detectedAt), time: clock(inc.times.detectedAt) })}</dd>
                  </div>
                )}
                {inc.familyLabel && (
                  <div>
                    <dt>{t('Tipo di problema')}</dt>
                    <dd>{inc.familyLabel}</dd>
                  </div>
                )}
              </dl>
            </div>
          </Section>
        )}
        <Section k="severity" title={t('Gravità e perché')} hint={inc.allowedActions.includes('revise_severity') && inc.severity.label ? t('{label} · si può rivedere', { label: inc.severity.label }) : inc.severity.label} open={showSec('severity')} onToggle={toggle} refFor={reg}>
          <div className="inc-section">
            {inc.severity.value ? (
              <>
                <p>{inc.severity.explanation ?? inc.severity.label}</p>
                <ul className="plain-list">
                  <li>{t('Gravità per le persone:')} {HARM_OPTIONS.find((o) => o.value === inc.severity.dims.harmLevel)?.label.toLowerCase() ?? '—'}</li>
                  <li>{t('Persone o casi toccati:')} {EXTENT_OPTIONS.find((o) => o.value === inc.severity.dims.extent)?.label.toLowerCase() ?? '—'}</li>
                  <li>{t('Si può rimediare:')} {REVERSIBILITY_OPTIONS.find((o) => o.value === inc.severity.dims.reversibility)?.label.toLowerCase() ?? '—'}</li>
                  <li>{t('Possibile incidente grave (AI Act):')} {ANSWER3_TEXT[inc.legal.seriousIncidentCandidate ?? ''] ?? '—'}</li>
                  <li>{t('Violazione di dati personali:')} {ANSWER3_TEXT[inc.legal.personalDataBreach ?? ''] ?? '—'}</li>
                </ul>
                {inc.people.classifier && <p className="small muted">{t('Classificato da {name}{when}. I termini restano quelli fissati alla classificazione.', { name: inc.people.classifier.name, when: inc.times.triagedAt ? t(' il {date} alle {time}', { date: mediumDate(inc.times.triagedAt), time: clock(inc.times.triagedAt) }) : '' })}</p>}
                <SeverityRevision incident={inc} onDone={done} />
              </>
            ) : (
              <p>{t('Non ancora classificato{who}.', { who: inc.people.classifier ? t(': se ne occupa {name}', { name: inc.people.classifier.name }) : '' })}</p>
            )}
          </div>
        </Section>
        {full && inc.status !== 'triage' && (
          <Section k="containment" title={t('Misure di contenimento')} hint={measure ? (measure.levelLabel ?? levelLabel(measure.level)) : inc.status === 'containing' ? t('da decidere') : null} open={showSec('containment')} onToggle={toggle} refFor={reg}>
            <ContainmentSection incident={inc} onDone={done} autoForm={pa?.kind === 'choose_containment' || pa?.kind === 'suspend_and_inform'} />
          </Section>
        )}
        {full && (
          <Section k="obligations" title={t('Comunicazioni dovute')} hint={oblHint} open={showSec('obligations')} onToggle={toggle} refFor={reg}>
            <ObligationsSection incident={inc} onDone={done} />
          </Section>
        )}
        {full && inc.rca && (
          <Section k="rca" title={t('Analisi delle cause')} hint={inc.rca.status === 'validated' ? t('validata') : inc.rca.status === 'submitted' ? t('da validare') : inc.rca.status === 'returned' ? t('rimandata') : t('in scrittura')} open={showSec('rca')} onToggle={toggle} refFor={reg}>
            <RcaSection key={`${inc.rca.status}-${inc.rca.version}`} incident={inc} onDone={done} />
          </Section>
        )}
        {full && (inc.actionsSummary.total > 0 || inc.allowedActions.includes('create_action') || inc.status === 'actions') && (
          <Section k="actions" title={t('Azioni')} hint={actHint} open={showSec('actions')} onToggle={toggle} refFor={reg}>
            <IncidentActionsSection incident={inc} onDone={done} autoForm={pa?.kind === 'create_actions'} />
          </Section>
        )}
        {full && (
          <Section k="timeline" title={t('Cronologia')} open={showSec('timeline')} onToggle={toggle} refFor={reg}>
            <Timeline id={inc.id} />
          </Section>
        )}
      </div>
    </div>
  );
}
