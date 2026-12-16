import { useId, useState, type FormEvent } from 'react';
import {
  NATURES, useDeleteRequest, useRegenerate, useRequestFromSource, useSaveNotes, useSubmitReport, useUpdatePeriod,
  type BoardReport, type DecisionRequest, type Nature,
} from '../../api/board';
import { longDate, mediumDate } from '../../lib/format';
import { Choice } from '../oversight/OversightShared';
import { RequestEditor } from './BoardDialogs';
import { boardError, periodText, todayIso } from './boardText';
import { ReportDocument, SectionsDetail } from './ReportDocument';
import { t, tp } from '../../i18n';

const STEPS = [
  { key: 'period', label: t('Periodo') },
  { key: 'data', label: t('Dati') },
  { key: 'notes', label: t('Commenti') },
  { key: 'requests', label: t('Decisioni richieste') },
  { key: 'send', label: t('Anteprima e invio') },
] as const;
type StepKey = (typeof STEPS)[number]['key'];
const NATURE_OPTIONS = NATURES.map((n) => ({ value: n.value, label: n.label }));

function StepNav({ step, setStep, done }: { step: StepKey; setStep: (s: StepKey) => void; done: Record<StepKey, boolean> }) {
  return (
    <ol className="brd-steps" aria-label={t('Passi della preparazione')}>
      {STEPS.map((s, i) => (
        <li key={s.key}>
          <button type="button" className={`brd-steps__btn${s.key === step ? ' is-current' : ''}${done[s.key] ? ' is-done' : ''}`} aria-current={s.key === step ? 'step' : undefined} onClick={() => setStep(s.key)}>
            <span className="brd-steps__n">{i + 1}</span> {s.label}
            {done[s.key] && s.key !== step && <span className="sr-only"> · {t('fatto')}</span>}
          </button>
        </li>
      ))}
    </ol>
  );
}

function PeriodStep({ r, onNext }: { r: BoardReport; onNext: () => void }) {
  const save = useUpdatePeriod(r.id);
  const ids = { m: useId(), f: useId(), t: useId() };
  const [meeting, setMeeting] = useState(r.meetingDate);
  const [from, setFrom] = useState(r.periodFrom);
  const [to, setTo] = useState(r.periodTo);
  const [err, setErr] = useState<string | null>(null);
  const changed = meeting !== r.meetingDate || from !== r.periodFrom || to !== r.periodTo;
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!changed) return onNext();
    if (!meeting || meeting < todayIso()) return setErr(t('La seduta non può essere nel passato.'));
    if (!from || !to || to < from) return setErr(t('La fine del periodo non può venire prima dell’inizio.'));
    setErr(null);
    save.mutate({ meetingDate: meeting, periodFrom: from, periodTo: to }, { onSuccess: onNext });
  }
  return (
    <form onSubmit={submit} noValidate className="report-form">
      <p className="brd-tight">{t('Seduta del {date}, periodo {period}. Se cambi le date, la piattaforma ricalcola i dati.', { date: longDate(r.meetingDate), period: periodText(r.periodFrom, r.periodTo) })}</p>
      <div className="brd-grid3">
        <div className="field">
          <label htmlFor={ids.m} className="field__label">{t('Data della seduta')}</label>
          <input id={ids.m} type="date" className="input" value={meeting} onChange={(e) => setMeeting(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={ids.f} className="field__label">{t('Periodo dal')}</label>
          <input id={ids.f} type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={ids.t} className="field__label">{t('al')}</label>
          <input id={ids.t} type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      </div>
      {(err || save.error) && <div className="notice notice--warn" role="alert">{err ?? boardError(save.error)}</div>}
      <div className="brd-step-actions">
        <button type="submit" className="btn btn--primary" disabled={save.isPending}>{changed ? t('Aggiorna le date e vai ai dati') : t('Avanti: i dati')}</button>
      </div>
    </form>
  );
}

function DataStep({ r, onNext }: { r: BoardReport; onNext: () => void }) {
  const regen = useRegenerate(r.id);
  return (
    <>
      <p className="brd-tight">
        {t('Questi numeri la piattaforma li prende dai registri dei presidi, con la fonte e la data: non si scrivono a mano.')} {t('Dati al')}{' '}
        <strong>{mediumDate(r.dataCutoffAt)}</strong>.{' '}
        <button type="button" className="link-btn" onClick={() => regen.mutate()} disabled={regen.isPending}>{regen.isPending ? t('Aggiornamento…') : t('Aggiorna i dati a oggi')}</button>
      </p>
      {regen.error && <div className="notice notice--warn" role="alert">{boardError(regen.error)}</div>}
      <SectionsDetail r={r} />
      <div className="brd-step-actions">
        <button type="button" className="btn btn--primary" onClick={onNext}>{t('Avanti: i commenti')}</button>
      </div>
    </>
  );
}

type NoteDraft = { text: string; nature: Nature | null };

function NotesStep({ r, onNext }: { r: BoardReport; onNext: () => void }) {
  const save = useSaveNotes(r.id);
  const base = useId();
  const [notes, setNotes] = useState<Record<string, NoteDraft>>(() =>
    Object.fromEntries(r.sections.map((s) => [s.key, { text: s.authorNote?.text ?? '', nature: (s.authorNote?.nature as Nature) ?? null }])),
  );
  const [msgs, setMsgs] = useState<NoteDraft[]>(() => (r.keyMessages.length ? r.keyMessages.map((k) => ({ text: k.text, nature: k.nature as Nature })) : [{ text: '', nature: null }]));
  const [err, setErr] = useState<string | null>(null);
  const setNote = (k: string, v: Partial<NoteDraft>) => setNotes((x) => ({ ...x, [k]: { ...x[k], ...v } }));
  const setMsg = (i: number, v: Partial<NoteDraft>) => setMsgs((x) => x.map((m, j) => (j === i ? { ...m, ...v } : m)));

  function submit(e: FormEvent) {
    e.preventDefault();
    const missing = r.sections.find((s) => notes[s.key]?.text.trim() && !notes[s.key].nature);
    if (missing) return setErr(t('Commento a «{title}»: indica se è un fatto, una stima, una dichiarazione di terzi o un’opinione.', { title: missing.title }));
    const filled = msgs.filter((m) => m.text.trim());
    if (filled.some((m) => !m.nature)) return setErr(t('Messaggi chiave: indica per ognuno se è un fatto, una stima, una dichiarazione di terzi o un’opinione.'));
    if (filled.some((m) => m.text.trim().length < 10)) return setErr(t('Ogni messaggio chiave ha almeno 10 caratteri.'));
    setErr(null);
    save.mutate(
      {
        authorNotes: r.sections.filter((s) => notes[s.key]?.text.trim()).map((s) => ({ sectionKey: s.key, text: notes[s.key].text.trim(), nature: notes[s.key].nature as Nature })),
        keyMessages: filled.map((m) => ({ text: m.text.trim(), nature: m.nature as Nature })),
      },
      { onSuccess: onNext },
    );
  }

  return (
    <form onSubmit={submit} noValidate className="report-form">
      <p className="brd-tight">{t('I numeri non si toccano: qui aggiungi ciò che il vertice deve sapere e i numeri non dicono. Ogni commento dice se è un fatto, una stima, una dichiarazione di terzi o un’opinione.')}</p>
      <fieldset className="brd-msgs-edit">
        <legend className="field__label">{t('Messaggi chiave (al massimo cinque, in cima alla sintesi)')}</legend>
        {msgs.map((m, i) => (
          <div key={i} className="brd-note-edit">
            <div className="field">
              <label htmlFor={`${base}-m${i}`} className="field__label">{t('Messaggio {n}', { n: i + 1 })}</label>
              <textarea id={`${base}-m${i}`} className="textarea" rows={2} value={m.text} onChange={(e) => setMsg(i, { text: e.target.value })} />
            </div>
            <Choice legend={t('Il messaggio {n} è', { n: i + 1 })} options={NATURE_OPTIONS} value={m.nature} onChange={(v) => setMsg(i, { nature: v })} name={`${base}-mn${i}`} />
            {msgs.length > 1 && <button type="button" className="link-btn" onClick={() => setMsgs((x) => x.filter((_, j) => j !== i))}>{t('Togli il messaggio {n}', { n: i + 1 })}</button>}
          </div>
        ))}
        {msgs.length < 5 && <button type="button" className="btn btn--sm" onClick={() => setMsgs((x) => [...x, { text: '', nature: null }])}>{t('+ Aggiungi un messaggio')}</button>}
      </fieldset>
      <details className="collapsible" open={r.sections.some((s) => s.authorNote)}>
        <summary>{t('Commenti alle sezioni')} <span className="inc-details__hint">{t('facoltativi, uno per sezione')}</span></summary>
        {r.sections.filter((s) => s.moduleActive !== false).map((s) => (
          <div key={s.key} className="brd-note-edit">
            <div className="field">
              <label htmlFor={`${base}-${s.key}`} className="field__label">{s.n}. {s.title}</label>
              <textarea id={`${base}-${s.key}`} className="textarea" rows={2} value={notes[s.key]?.text ?? ''} onChange={(e) => setNote(s.key, { text: e.target.value })} />
            </div>
            {notes[s.key]?.text.trim() && (
              <Choice legend={t('Il commento è')} options={NATURE_OPTIONS} value={notes[s.key].nature} onChange={(v) => setNote(s.key, { nature: v })} name={`${base}-${s.key}-n`} />
            )}
          </div>
        ))}
      </details>
      {(err || save.error) && <div className="notice notice--warn" role="alert">{err ?? boardError(save.error)}</div>}
      <div className="brd-step-actions">
        <button type="submit" className="btn btn--primary" disabled={save.isPending}>{save.isPending ? t('Salvataggio…') : t('Salva e vai alle decisioni')}</button>
      </div>
    </form>
  );
}

function RequestsStep({ r, onNext }: { r: BoardReport; onNext: () => void }) {
  const fromSource = useRequestFromSource(r.id);
  const del = useDeleteRequest();
  const [editing, setEditing] = useState<DecisionRequest | 'new' | null>(null);
  const incomplete = r.requests.filter((q) => q.missing.length);
  return (
    <>
      <p className="brd-tight">
        {t('Il vertice decide qui: domanda, alternative con costi e rischi, la tua raccomandazione, le risorse, che cosa succede se non decide e il termine. Senza almeno una decisione richiesta completa la relazione è solo un’informativa e non parte.')}
      </p>
      {r.requests.length === 0 ? <p className="muted">{t('Nessuna decisione richiesta ancora.')}</p> : (
        <ul className="brd-req-list" aria-label={t('Decisioni richieste')}>
          {r.requests.map((q, i) => (
            <li key={q.id} className={`brd-req-row${q.missing.length ? ' is-incomplete' : ''}`}>
              <div>
                <strong>{i + 1}. {q.question}</strong>
                <div className="small muted">
                  {tp('{count} alternative|{count} alternative', q.alternatives.length)}{q.recommendation ? ` · ${t('raccomandata {key}', { key: q.recommendation.alternativeKey })}` : ''} · {t('decidere entro il {date}', { date: mediumDate(q.decideBy) })}
                  {q.source ? ` · ${t('proposta da «{source}»', { source: q.source.label })}` : ''}
                </div>
                {q.missing.length > 0 && <div className="small aud-warn-text">{t('Manca: {list}.', { list: q.missing.join(', ') })}</div>}
              </div>
              {q.permissions.canEdit && (
                <div className="brd-req-row__tools">
                  <button type="button" className="btn btn--sm" onClick={() => setEditing(q)}>{t('Modifica')}</button>
                  <button type="button" className="link-btn" onClick={() => del.mutate(q.id)} disabled={del.isPending}>{t('Togli')}</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {r.proposals.length > 0 && (
        <div className="brd-proposals">
          <h3 className="ovs-sub">{t('Proposte dalla piattaforma')}</h3>
          <p className="small muted brd-tight">{t('Situazioni negli altri presidi che chiedono una decisione del vertice: la piattaforma precompila la scheda, tu la completi.')}</p>
          <ul className="plain-list">
            {r.proposals.map((p) => (
              <li key={`${p.sourceType}-${p.sourceId}`} className="brd-proposal">
                <span><strong>{p.label}.</strong> {p.sentence}</span>
                <button type="button" className="btn btn--sm btn--outline-blue" disabled={fromSource.isPending} onClick={() => fromSource.mutate({ sourceType: p.sourceType, sourceId: p.sourceId })}>{t('Aggiungi')}</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {(fromSource.error || del.error) && <div className="notice notice--warn" role="alert">{boardError(fromSource.error ?? del.error)}</div>}
      <p><button type="button" className="btn btn--sm" onClick={() => setEditing('new')}>{t('+ Nuova decisione richiesta')}</button></p>
      <div className="brd-step-actions">
        <button type="button" className="btn btn--primary" onClick={onNext} disabled={r.requests.length === 0 || incomplete.length > 0}>{t('Avanti: anteprima e invio')}</button>
        {(r.requests.length === 0 || incomplete.length > 0) && <span className="small muted">{r.requests.length === 0 ? t('Serve almeno una decisione richiesta.') : t('Completa le richieste segnate.')}</span>}
      </div>
      {editing && <RequestEditor r={r} q={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function SendStep({ r }: { r: BoardReport }) {
  const submit = useSubmitReport(r.id);
  const unmet = r.checks.filter((c) => !c.satisfied);
  return (
    <>
      <ul className="brd-checks" aria-label={t('Controlli prima dell’invio')}>
        {r.checks.map((c) => (
          <li key={c.key} className={c.satisfied ? 'is-ok' : 'is-missing'}>
            <span aria-hidden="true">{c.satisfied ? '✓' : '•'}</span> {c.label}
            {!c.satisfied && c.detail && <span className="small"> — {c.detail}</span>}
          </li>
        ))}
      </ul>
      <ReportDocument r={r} preview />
      {submit.error && <div className="notice notice--warn" role="alert">{boardError(submit.error)}</div>}
      <div className="brd-step-actions">
        <button type="button" className="btn btn--primary btn--cta" onClick={() => submit.mutate()} disabled={submit.isPending || unmet.length > 0 || !r.permissions.canSubmit}>
          {submit.isPending ? t('Invio…') : r.reviewerName ? t('Invia per la revisione a {name}', { name: r.reviewerName }) : t('Invia per la revisione')}
        </button>
        <span className="small muted">{t('Chi prepara non rivede: legge e manda al vertice un’altra persona.')}</span>
      </div>
    </>
  );
}

/** Composizione guidata (§7.3): periodo → dati già calcolati → commenti → decisioni richieste → anteprima e invio. */
export function Composer({ r }: { r: BoardReport }) {
  const initial: StepKey = r.returned ? 'notes' : r.requests.length ? 'send' : r.keyMessages.length ? 'requests' : 'period';
  const [step, setStep] = useState<StepKey>(initial);
  const done: Record<StepKey, boolean> = {
    period: true, data: true, notes: r.keyMessages.length > 0, requests: r.requests.length > 0 && r.requests.every((q) => q.missing.length === 0), send: false,
  };
  const go = (s: StepKey) => {
    setStep(s);
    document.getElementById('brd-compose')?.scrollIntoView?.({ block: 'start' });
  };
  const idx = STEPS.findIndex((s) => s.key === step);
  const next = () => go(STEPS[Math.min(idx + 1, STEPS.length - 1)].key);
  return (
    <section className="card ovs-section brd-compose" id="brd-compose" aria-labelledby="brd-compose-h">
      <StepNav step={step} setStep={go} done={done} />
      <h2 id="brd-compose-h" className="card__title" style={{ marginTop: 12 }}>{t('Passo {n}:', { n: idx + 1 })} {STEPS[idx].label}</h2>
      {step === 'period' && <PeriodStep r={r} onNext={next} />}
      {step === 'data' && <DataStep r={r} onNext={next} />}
      {step === 'notes' && <NotesStep r={r} onNext={next} />}
      {step === 'requests' && <RequestsStep r={r} onNext={next} />}
      {step === 'send' && <SendStep r={r} />}
    </section>
  );
}
