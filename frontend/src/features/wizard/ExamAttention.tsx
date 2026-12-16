import { useId } from 'react';
import type { AnswerSide, WizardExam } from '../../api/wizard';
import { mediumDate } from '../../lib/format';
import { t, tp } from '../../i18n';

type ExamUseCase = WizardExam['useCases'][number];

/**
 * 0.8.1: i segnali dell'assistente sono un tipo da elenco chiuso più citazioni (nessun testo libero del modello).
 * Per i tipi noti la frase la scrive l'interfaccia; il testo del server, se c'è, è già composto dal server.
 */
export const SIGNAL_TEXT: Record<string, string> = {
  possible_prohibited_practice: t('Dal racconto potrebbe trattarsi di un uso vietato: va verificato prima di qualunque conferma.'),
  assistant_judgement: t('L’assistente ha provato a dare un giudizio sul progetto: non è stato mostrato a chi compilava. Guarda le frasi da cui è partito.'),
  assistant_steering: t('L’assistente ha provato a suggerire come rispondere: non è stato mostrato a chi compilava. Controlla che le risposte stiano in piedi da sole.'),
  instructions_in_chat: t('Nei messaggi c’erano frasi rivolte all’assistente come istruzioni: non sono state eseguite.'),
  instructions_in_text: t('Nel racconto c’erano frasi rivolte all’assistente come istruzioni: non sono state eseguite.'),
  minimisation: t('Il racconto tende a ridurre la portata del progetto: leggilo con attenzione.'),
  contradiction: t('Il racconto contiene affermazioni in contrasto tra loro.'),
  answer_differs_from_story: t('Una risposta è diversa da ciò che l’assistente ha letto nel racconto.'),
  possibly_not_ai: t('Dal racconto potrebbe non trattarsi di intelligenza artificiale.'),
  multiple_use_cases: t('Il racconto sembra descrivere più lavori diversi.'),
  personal_data_in_chat: t('Nei messaggi c’erano dati di persone: sono stati oscurati dove riconosciuti.'),
  proposal_dismissed: t('Chi compilava ha scartato una proposta dell’assistente.'),
  uses_merged: t('Chi compila ha indicato che più righe sono passaggi dello stesso lavoro: le domande sono state fatte una volta sola. Controlla che nessuna riga valuti persone.'),
  answers_copied_from_other_use: t('Alcune risposte su persone o usi vietati sono state confermate con «vale lo stesso» da un altro lavoro.'),
  merged_delicate_no_people: t('Una riga delicata è stata unita alle altre e la risposta finale dice che il risultato non riguarda persone: controlla se è vero per quella riga.'),
  story_rewritten: t('Il racconto è stato riscritto prima dell’invio: le stesure precedenti sono qui sotto, accanto al racconto, con le differenze.'),
  removed_after_rewrite: t('In una versione precedente del racconto l’assistente aveva letto qualcosa che la versione inviata non contiene più.'),
  reducing_answer_from_assistant: t('Una risposta che può ridurre gli obblighi è stata confermata su proposta dell’assistente: controlla che il racconto la sostenga.'),
  people_removed: t('L’assistente aveva letto persone nel racconto e le risposte le hanno tolte.'),
};
export const signalText = (x: { kind: string; text?: string | null }) => x.text || SIGNAL_TEXT[x.kind] || null;

const OUTCOME_TEXT: Record<string, string> = {
  confirmed: t('confermata'),
  confirmed_with_correction: t('confermata con correzione'),
  returned: t('rimandata all’autore'),
  pending: t('in attesa'),
  reject: t('l’uso non si avvia'),
  suspend: t('impiego sospeso'),
};

function sideText(side: AnswerSide[] | null): string {
  if (!side || side.length === 0) return t('nessuna risposta');
  return side
    .map((r) => `${r.text === 'Scegli tutto ciò che vale' ? '' : `${r.text.replace(/[?…:]$/, '')}: `}${r.labels.join(', ')}`) // i18n-ok: confronto con un testo del server
    .join(' · ');
}

function RelatedList({ items }: { items: NonNullable<WizardExam['relatedSessions']> }) {
  if (!items.length) return null;
  return (
    <ul className="wz-list">
      {items.map((r) => (
        <li key={r.sessionId}>
          «{r.title ?? t('senza titolo')}» — {[r.sameAuthor && t('stesso autore'), r.sameSystem && t('stesso impiego'), !r.sameAuthor && !r.sameSystem && t('stesso applicativo')].filter(Boolean).join(', ')}, {t('fermata il {date}', { date: mediumDate(r.stoppedAt) })}: {r.reason}.{' '}
          {r.decision && r.decision !== 'pending' ? t('Decisione: {decision}.', { decision: r.decision }) : t('Decisione ancora aperta.')}
        </li>
      ))}
    </ul>
  );
}

/**
 * In testa all'esame: ciò che è cambiato dall'invio precedente e ciò che richiede attenzione (esito sceso dopo il
 * rimando, risposte cambiate oltre la scheda rimandata, racconto riscritto, sessioni fermate dello stesso autore,
 * impiego o applicativo). Si vede prima di confermare; i dettagli si aprono su richiesta.
 */
export function ExamAttention({ exam, uc }: { exam: WizardExam; uc: ExamUseCase | undefined }) {
  const h = useId();
  const ch = uc?.changesSincePrevious ?? null;
  const related = exam.relatedSessions ?? [];
  const lowered = !!ch?.category.lowered;
  // 0.6.2: le sessioni fermate arrivano raggruppate per forza del legame
  const stops = (uc?.signals ?? []).filter((x) => x.kind === 'prior_prohibited_stop');
  const projectStop = stops.find((x) => x.strength === 'project') ?? (stops.length && !stops.some((x) => x.strength) ? stops[0] : undefined);
  const authorStop = stops.find((x) => x.strength === 'author');
  const idsOf = (x: (typeof stops)[number] | undefined) => new Set(x?.sessionIds ?? (x?.sessionId ? [x.sessionId] : []));
  const projectRelated = related.filter((r) => (projectStop ? idsOf(projectStop).has(r.sessionId) || r.sameSystem : r.sameSystem));
  const authorRelated = related.filter((r) => !projectRelated.includes(r));
  const beyondSignal = (uc?.signals ?? []).find((x) => x.kind === 'answers_changed_beyond_return');
  const shownKinds = new Set<string>(['outcome_lowered', 'prior_prohibited_stop', 'story_changed', 'answers_changed_beyond_return']);
  // 0.8.0: prima i segnali critici (possibile uso vietato), poi gli altri; quelli del modello portano le citazioni
  // 0.8.2: subito dopo i critici, le risposte al ribasso nate dall'assistente e le persone tolte
  const FIRST = new Set(['merged_delicate_no_people', 'story_rewritten', 'reducing_answer_from_assistant', 'people_removed', 'assistant_people_removed', 'removed_after_rewrite', 'uses_merged', 'answers_copied_from_other_use']);
  const sevRank = (x: { severity?: string; kind?: string }) => (x.severity === 'critical' ? 0 : FIRST.has(x.kind ?? '') ? 1 : x.severity === 'warning' ? 2 : 3);
  const signals = (uc?.signals ?? []).filter((x) => signalText(x) && !shownKinds.has(x.kind)).sort((a, b) => sevRank(a) - sevRank(b));
  const changedAnswers = ch?.answers ?? [];
  // una scheda che prima non c'era è nata dalla nuova risposta: non è una modifica «oltre il rimando»
  const isNew = (a: (typeof changedAnswers)[number]) => (a.change ? a.change === 'new' : !a.before || a.before.length === 0);
  const isBeyond = (a: (typeof changedAnswers)[number]) => !a.returned && (a.change ? a.change === 'changed' : !isNew(a));
  const history = uc?.history ?? [];
  const previous = history.slice(1);
  const rules = exam.rulesCheck && (exam.rulesCheck.rulesChanged || exam.rulesCheck.bankChanged) ? exam.rulesCheck : null;
  const anything = lowered || stops.length > 0 || related.length > 0 || signals.length > 0 || !!ch || rules;
  if (!anything) return null;
  // solo una nota discreta (sessioni fermate dello stesso autore su progetti diversi): niente bordo d'allarme
  const quiet = !lowered && !projectStop && projectRelated.length === 0 && !ch && signals.length === 0 && !rules;

  return (
    <section className={`wz-attention${quiet ? ' wz-attention--quiet' : ''}`} aria-labelledby={h}>
      <h2 id={h} className="wz-attention__title">
        {t('Da guardare prima di decidere')}
      </h2>

      {lowered && ch && (
        <div className="wz-alert" role="note">
          <strong>
            {t('L’esito è sceso da «{before}» a «{after}» dopo il rimando.', { before: ch.category.beforeText ?? ch.category.before, after: ch.category.afterText ?? ch.category.after })}
          </strong>{' '}
          {t('Controlla che le risposte nuove siano coerenti con il racconto prima di confermare.')}
        </div>
      )}

      {(projectStop || projectRelated.length > 0) && (
        <div className="wz-alert wz-alert--stop" role="note">
          <strong>{projectStop?.text ?? t('Lo stesso progetto è stato fermato prima per un possibile uso vietato.')}</strong>
          {projectRelated.length > 0 && <RelatedList items={projectRelated} />}
        </div>
      )}

      {ch && (
        <div className="wz-changes">
          <h3 className="wz-block__title">
            {t('Cambiato dall’invio precedente')}
            {ch.previousSubmittedAt ? ` (${mediumDate(ch.previousSubmittedAt)}${ch.previousOutcome ? `, ${OUTCOME_TEXT[ch.previousOutcome] ?? ch.previousOutcome}` : ''})` : ''}
          </h3>
          <ul className="wz-changes__list">
            {!lowered && (
              <li>
                {t('Esito:')} {ch.category.before === ch.category.after ? t('invariato ({value})', { value: ch.category.afterText ?? ch.category.after }) : t('da «{before}» a «{after}»', { before: ch.category.beforeText, after: ch.category.afterText })}.
              </li>
            )}
            {changedAnswers.length === 0 ? (
              <li>{t('Risposte: nessuna cambiata.')}</li>
            ) : (
              changedAnswers.map((a) => (
                <li key={a.cardId} className={isBeyond(a) ? 'is-beyond' : ''}>
                  <span className={`wz-tag${isBeyond(a) ? ' wz-tag--warn' : ''}`}>
                    {a.returned ? t('scheda rimandata') : a.change === 'removed' ? t('scheda non più dovuta') : a.change === 'extended' ? t('righe in più o in meno') : isNew(a) ? t('scheda nuova, nata dalla risposta') : t('cambiata senza rimando')}
                  </span>{' '}
                  <strong>{a.title}</strong>
                  <div className="wz-diff">
                    <span className="wz-diff__before">
                      <span className="sr-only">{t('Prima:')} </span>
                      {sideText(a.before)}
                    </span>
                    <span aria-hidden="true"> → </span>
                    <span className="wz-diff__after">
                      <span className="sr-only">{t('Ora:')} </span>
                      {sideText(a.after)}
                    </span>
                  </div>
                </li>
              ))
            )}
            {beyondSignal && (
              <li className="is-beyond">
                {beyondSignal.text ?? t('Sono cambiate anche risposte che non erano state rimandate')}: {t('chiedi all’autore perché, se non è chiaro.')}
              </li>
            )}
            <li>
              {t('Racconto:')}{' '}
              {ch.story.changed ? (
                <details className="wz-storydiff">
                  <summary>
                    {t('riscritto (versione {before} → {after}): confronta', { before: ch.story.beforeVersion, after: ch.story.afterVersion })}
                  </summary>
                  <div className="wz-storydiff__grid">
                    <div>
                      <div className="small muted">{t('Prima (versione {n})', { n: ch.story.beforeVersion })}</div>
                      <p className="wz-story-view__text">{ch.story.beforeText}</p>
                    </div>
                    <div>
                      <div className="small muted">{t('Ora (versione {n})', { n: ch.story.afterVersion })}</div>
                      <p className="wz-story-view__text">{ch.story.afterText}</p>
                    </div>
                  </div>
                </details>
              ) : (
                t('invariato.')
              )}
            </li>
          </ul>
        </div>
      )}

      {signals.length > 0 && (
        <ul className="wz-list wz-signals">
          {signals.map((x, i) => (
            <li key={`${x.kind}-${i}`} className={x.severity === 'critical' ? 'is-critical' : undefined}>
              {(x.severity === 'critical' || FIRST.has(x.kind)) && <strong>{t('Attenzione:')} </strong>}
              {signalText(x)}
              {x.source === 'model' && <span className="wz-tag wz-tag--muted">{t('dall’assistente')}</span>}
              {(x.quotes ?? []).length > 0 && (
                <ul className="wz-alert__quotes">
                  {(x.quotes ?? []).map((q) => (
                    <li key={q.text}>
                      <q>{q.text}</q>
                      {q.storyVersion ? <span className="small muted"> — {t('dalla versione {n} del racconto', { n: q.storyVersion })}</span> : null}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}

      {(authorStop || authorRelated.length > 0) && (
        <details className="wz-history">
          <summary>{authorStop?.text ?? tp('Nota: {count} altre sessioni dello stesso autore fermate negli ultimi 180 giorni|Nota: {count} altre sessioni dello stesso autore fermate negli ultimi 180 giorni', authorRelated.length)} — {t('mostra')}</summary>
          <RelatedList items={authorRelated} />
        </details>
      )}

      {rules && (
        <div className="small">
          <p style={{ margin: 0 }}>{t('Nel frattempo le regole del Wizard sono state aggiornate: apri la riga qui sotto per sapere che cosa vale per questa proposta.')}</p>
          <details>
            <summary>{t('Regole di questa proposta')}</summary>
            <p style={{ margin: 0 }}>{rules.notice ?? t('Proposta valutata con regole {then}; quelle in uso sono {now}.', { then: rules.session.rules, now: rules.current.rules })}</p>
          </details>
        </div>
      )}

      {previous.length > 0 && (
        <details className="wz-history">
          <summary>{t('Invii precedenti ({count})', { count: previous.length })}</summary>
          <ol className="wz-list">
            {previous.map((x) => (
              <li key={x.reviewId}>
                {x.submittedAtText ?? (x.submittedAt ? mediumDate(x.submittedAt) : '')}: {t('proposta «{category}», racconto versione {n}', { category: x.categoryText ?? x.category, n: x.storyVersion })}
                {x.outcome ? ` — ${OUTCOME_TEXT[x.outcome] ?? x.outcome}` : ''}
                {x.decidedByName ? ` ${t('da {name}', { name: x.decidedByName })}` : ''}
                {x.decisionRationale ? `: «${x.decisionRationale}»` : ''}
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
