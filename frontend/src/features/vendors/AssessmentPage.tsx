import { useId, useState, type ReactNode } from 'react';
import { Announce } from '../../components/Announce';
import { PageError } from '../../components/PageError';
import { Link, useParams } from 'react-router';
import { useCompleteTask, useMe, useShortNameOf } from '../../api/hooks';
import { useAssessment, useAssessmentOpinion, usePatchAssessment, useSaveAnswers, useVendorInvalidate, type AssessmentDetail, type AssessmentQuestion } from '../../api/vendors';
import { DocumentPicker } from './DocumentPicker';
import { OwnTestSection } from './OwnTestSection';
import { NextStepHeader } from '../../components/NextStepHeader';
import { ResetPerViewer } from '../../components/ResetPerViewer';
import { MIN_RATIONALE } from '../../components/RationaleDialog';
import { Loading } from '../../components/States';
import { Stepper } from '../../components/Stepper';
import { longDate, mediumDate } from '../../lib/format';
import { ANSWER_OPTIONS, ANSWER_TEXT, OPINION_OPTIONS, OPINION_TEXT, PROVENANCE_TEXT, VERIFIABILITY_OPTIONS, vendorError } from './vendorText';
import { t, tc } from '../../i18n';
import { tx } from '../../i18n/rich';

function Question({ q, editable, assessmentId, vendorId }: { q: AssessmentQuestion; editable: boolean; assessmentId: string; vendorId: string }) {
  const save = useSaveAnswers(assessmentId);
  const name = useId();
  const weak = q.reliability === 'C' || q.reliability === 'D' || q.reliability === 'B';
  return (
    <li className={`ven-q${q.answer ? '' : ' is-open'}`}>
      <div className="ven-q__text">
        {q.text}
        {q.legallyDue && <span className="badge badge--warn" style={{ marginLeft: 6 }}>{t('Dovuta per legge')}</span>}
        {q.dimensionLabel && <span className="small muted"> · {q.dimensionLabel}</span>}
      </div>
      {q.note && <div className="small muted">{q.note}</div>}
      {editable ? (
        <fieldset className="choice">
          <legend className="sr-only">{t('Risposta: {text}', { text: q.text })}</legend>
          <div className="choice__row">
            {ANSWER_OPTIONS.map((o) => (
              <label key={o.value} className={`choice__pill${q.answer === o.value ? ' is-on' : ''}`}>
                <input type="radio" name={name} checked={q.answer === o.value} disabled={save.isPending} onChange={() => save.mutate([{ questionKey: q.key, answer: o.value, evidenceDocumentId: q.evidence?.documentId ?? null, note: q.answerNote }])} />
                {o.label}
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <div>
          {tx('Risposta: <b>{answer}</b>', { answer: q.answer ? ANSWER_TEXT[q.answer] ?? q.answer : t('non ancora data'), b: (c) => <strong>{c}</strong> })}
          {q.answeredByName && <span className="small muted"> · {t('registrata da {name}', { name: q.answeredByName })}</span>}
        </div>
      )}
      <div className="small">
        {q.evidence ? <>{t('Prova: {title}', { title: q.evidence.title })}{q.evidence.provenance ? t(' (fonte {source})', { source: PROVENANCE_TEXT[q.evidence.provenance] ?? q.evidence.provenance }) : ''}. </> : q.answer ? t('Nessun documento allegato. ') : ''}
        {q.answer && (q.reliabilityExplanation || q.reliability) && (
          <span className={weak ? 'ven-weak' : undefined}>{t('Attendibilità: {value}.', { value: q.reliabilityExplanation ?? q.reliability })}</span>
        )}
      </div>
      {editable && q.answer && (
        <details className="hint-more">
          <summary>{q.evidence ? t('Cambia il documento di prova') : t('Allega un documento di prova')}</summary>
          <DocumentPicker
            vendorId={vendorId}
            assessmentId={assessmentId}
            purpose="assessment"
            kind="document"
            label={t('Documento che sostiene la risposta')}
            hint={t('Con un documento l’attendibilità sale; una certificazione del sistema di gestione vale al massimo B.')}
            value={q.evidence ? [q.evidence.documentId] : []}
            // Togliere il documento manda `null`: la prova sparisce davvero (e l'attendibilità torna D).
            onChange={(ids) => save.mutate([{ questionKey: q.key, answer: q.answer!, evidenceDocumentId: ids[0] ?? null, note: q.answerNote }])}
          />
        </details>
      )}
      {save.isError && <p className="field__error" role="alert">{vendorError(save.error)}</p>}
    </li>
  );
}

function Verifiability({ a, editable }: { a: AssessmentDetail; editable: boolean }) {
  const patch = usePatchAssessment(a.id);
  const id = useId();
  const label = VERIFIABILITY_OPTIONS.find((o) => o.value === a.verifiabilityLevel)?.label;
  return (
    <div className="field">
      <label htmlFor={id} className="field__label">{t('Quanto possiamo verificare la soluzione?')}</label>
      {editable ? (
        <select id={id} className="select" value={a.verifiabilityLevel ?? ''} disabled={patch.isPending} onChange={(e) => e.target.value && patch.mutate({ verifiabilityLevel: e.target.value })}>
          <option value="">{t('— scegli —')}</option>
          {VERIFIABILITY_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      ) : (
        <p id={id} style={{ margin: 0 }}>{label ?? t('Non ancora indicato')}</p>
      )}
      {a.facts.affectsPersons && <span className="field__hint">{t('L’impiego incide su persone: «Non possiamo verificarla» blocca la decisione.')}</span>}
      {patch.isError && <span className="field__error" role="alert">{vendorError(patch.error)}</span>}
    </div>
  );
}

function OpinionForm({ a, onDone }: { a: AssessmentDetail; onDone: (m: string) => void }) {
  const send = useAssessmentOpinion(a.id);
  const base = useId();
  const [outcome, setOutcome] = useState('');
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      id="parere"
      className="card"
      noValidate
      aria-label={t('Il tuo parere')}
      onSubmit={(e) => {
        e.preventDefault();
        if (!outcome) return setErr(t('Scegli il tuo parere.'));
        if (text.trim().length < MIN_RATIONALE) return setErr(t('Scrivi le tue osservazioni (almeno {count} caratteri).', { count: MIN_RATIONALE }));
        setErr(null);
        send.mutate({ outcome, text: text.trim() }, { onSuccess: () => onDone(t('Parere registrato.')) });
      }}
    >
      <h2 className="card__title">{t('Il tuo parere')}</h2>
      <fieldset className="field choice">
        <legend className="field__label">{t('Parere')}</legend>
        <div className="choice__row">
          {OPINION_OPTIONS.map((o) => (
            <label key={o.value} className={`choice__pill${outcome === o.value ? ' is-on' : ''}`}>
              <input type="radio" name={base} checked={outcome === o.value} onChange={() => setOutcome(o.value)} />
              {o.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="field">
        <label htmlFor={`${base}-t`} className="field__label">{t('Osservazioni')}</label>
        <textarea id={`${base}-t`} className="textarea" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {(err || send.isError) && <p className="notice notice--warn" role="alert">{err ?? vendorError(send.error)}</p>}
      <div><button type="submit" className="btn btn--primary" disabled={send.isPending}>{t('Registra il parere')}</button></div>
    </form>
  );
}

/** Verifica per un impiego (§7.3): capire se la soluzione va bene per questo impiego. */
export function AssessmentPage() {
  const { assessmentId } = useParams();
  // cambiando utente o verifica la pagina riparte da zero: nessun avviso dell'utente precedente
  return (
    <ResetPerViewer ids={[assessmentId]}>
      <AssessmentView />
    </ResetPerViewer>
  );
}

function AssessmentView() {
  const sn = useShortNameOf();
  const { vendorId, assessmentId } = useParams();
  const q = useAssessment(assessmentId);
  const me = useMe();
  const invalidate = useVendorInvalidate();
  const [announce, setAnnounce] = useState('');
  // 0.9.2: l'attività della raccolta arriva nel «Prossimo passo» (`complete_task` con `taskId`): niente ricerca in GET /tasks.
  const pa0 = q.data?.nextStep?.primaryAction ?? null;
  const myTaskId = pa0?.kind === 'complete_task' && pa0.taskId ? pa0.taskId : null;
  const myTask = myTaskId ? { id: myTaskId } : null;
  const complete = useCompleteTask(myTaskId ?? '');

  if (q.isPending) return <Loading lines={6} label={tc('fornitore', 'Caricamento della verifica…')} />;
  if (q.isError)
    return <PageError title={t('Verifica del fornitore')} error={q.error} onRetry={() => void q.refetch()} back={{ to: '/fornitori', label: t('Fornitori') }} />;
  const a = q.data;
  const vid = a.vendorId || vendorId || '';
  const role = me.data?.role;
  const editable = a.status === 'draft' && !!me.data && (['caio', 'procurement', 'security'].includes(role ?? '') || me.data.id === a.assessorId);
  const ns = a.nextStep;
  const pa = ns?.primaryAction ?? null;
  const notify = (m: string) => setAnnounce(m);

  let action: ReactNode = null;
  if (myTask) {
    action = (
      <button
        type="button"
        className="btn btn--primary btn--cta"
        disabled={complete.isPending}
        onClick={() => complete.mutate('Risposte del fornitore raccolte con i documenti.', { onSuccess: () => { invalidate(); notify(t('Verifica inviata per i pareri di Security e, se servono, del DPO.')); } })} // i18n-ok: nota salvata nel registro
      >
        {t('Invia per i pareri')}
      </button>
    );
  } else if (pa?.kind === 'open_decision' && pa.taskId) {
    action = <Link className="btn btn--primary btn--cta" to={`/attivita/${pa.taskId}`}>{t('Decidi')}</Link>;
  } else if (pa?.kind === 'give_opinion') {
    action = (
      <button type="button" className="btn btn--primary btn--cta" onClick={() => document.getElementById('parere')?.querySelector<HTMLElement>('input')?.focus()}>
        {pa.label}
      </button>
    );
  }
  const answered = a.questions.filter((x) => x.answer).length;

  return (
    <div className="inc-page">
      <NextStepHeader
        crumbs={<><Link to="/fornitori">{t('Fornitori')}</Link> / <Link to={`/fornitori/${vid}`}>{a.vendorName}</Link> / <span aria-current="page">{t('Verifica per {name}', { name: sn(a.systemId, a.systemName, a.systemShortName) })}</span></>}
        title={t('Verifica per {name}', { name: sn(a.systemId, a.systemName, a.systemShortName) })}
        heading={myTask ? t('Tocca a te: raccogliere le risposte') : ns?.heading ?? a.sentence}
        sentence={myTask ? (answered < a.questions.length ? t('Mancano {missing} risposte su {total}: anche «Nessuna risposta» va bene, così si vede che cosa il fornitore non ha dato.', { missing: a.questions.length - answered, total: a.questions.length }) : t('Tutte le domande hanno una risposta: indica quanto possiamo verificare la soluzione e invia per i pareri.')) : ns?.sentence ?? a.sentence}
        tone={action ? 'you' : a.status === 'decided' ? 'calm' : 'waiting'}
        action={action}
        actionLabel={pa?.kind === 'open_decision' ? t('decidere se la soluzione va bene per questo impiego') : pa?.label}
        facts={[a.assessorName ? t('La istruisce {name}.', { name: a.assessorName }) : null, a.status !== 'decided' ? t('Decide una persona diversa da chi la istruisce e dal responsabile dell’impiego.') : a.validUntil ? t('Vale fino al {date}.', { date: longDate(a.validUntil) }) : null]}
      >
        <p className="small muted">{a.vendorName}{a.solutionName ? ` · ${a.solutionName}${a.solutionVersion ? ` ${a.solutionVersion}` : ''}` : ''}</p>
        {ns && <p className="small">{a.sentence}</p>}
      </NextStepHeader>
      {complete.isError && <p className="notice notice--warn" role="alert">{vendorError(complete.error)}</p>}
      <Announce text={announce} />

      {a.workflow && a.workflow.steps.length > 0 && (
        <div className="inc-steps">
          <Stepper steps={a.workflow.steps} currentStep={a.workflow.currentStep} label={t('Il percorso della verifica')} />
        </div>
      )}

      {a.status === 'decided' && (
        <p className="notice">
          {tx('Esito: <b>{outcome}</b>', { outcome: a.outcomeLabel ?? a.outcome, b: (c) => <strong>{c}</strong> })}
          {a.decidedAt ? t(', deciso il {date}', { date: mediumDate(a.decidedAt) }) : ''}
          {a.allowedUses ? t('. Usi ammessi: {uses}', { uses: a.allowedUses }) : ''}.
        </p>
      )}

      {pa?.kind === 'give_opinion' && <OpinionForm a={a} onDone={notify} />}

      <section className="card" aria-labelledby="q-h">
        <h2 id="q-h" className="card__title">{t('Le domande')}</h2>
        <p className="small muted" style={{ marginTop: 4 }}>{t('Solo le domande pertinenti per questo impiego. L’attendibilità la propone la piattaforma: senza documento è D; una certificazione di sistema di gestione vale al massimo B.')}</p>
        {editable && <p className="small">{t('Chi scrive risposte, verificabilità o risultati della prova istruisce la verifica: poi non potrà deciderla.')}</p>}
        <ul className="ven-qs">
          {a.questions.map((x) => (
            <Question key={x.key} q={x} editable={editable} assessmentId={a.id} vendorId={vid} />
          ))}
        </ul>
        <Verifiability a={a} editable={editable} />
      </section>

      {/* Prova su nostri casi: scrive chi ha il permesso del server (0.9.3, `permissions.canRunOwnTest`: chi istruisce,
          il valutatore o il responsabile dell'impiego, verifica non decisa). */}
      <OwnTestSection a={a} canWrite={a.permissions.canRunOwnTest} onDone={notify} />

      {a.opinions.length > 0 && (
        <details className="collapsible">
          <summary>{t('Pareri ({count})', { count: a.opinions.length })}</summary>
          <ul className="plain-list">
            {a.opinions.map((o) => (
              <li key={o.id}>
                <strong>{o.authorName ?? o.role}</strong>
                {o.isDpo ? ' (DPO)' : o.role === 'security' ? ' (Security)' : ''}: {OPINION_TEXT[o.outcome ?? ''] ?? o.outcome}
                <div className="small muted">«{o.text}»</div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
