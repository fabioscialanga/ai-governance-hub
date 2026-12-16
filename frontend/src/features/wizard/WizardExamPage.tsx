import { useId, useMemo, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { revealPageTop } from '../../lib/reveal';
import { ApiError } from '../../api/client';
import { Link, useParams, useSearchParams } from 'react-router';
import { useDecide, useTask } from '../../api/hooks';
import { useReturnCard, useStoryRead, useWizardAuditSession, useWizardExam, type ExamAnswer, type WizardExam } from '../../api/wizard';

type ExamUseCase = WizardExam['useCases'][number];
import type { DecisionAction } from '../../api/types';
import { Modal } from '../../components/Modal';
import { NextStepLine } from '../../components/NextStepLine';
import { RationaleDialog } from '../../components/RationaleDialog';
import { StatusHeader, type Actor, type StatusStep } from '../../components/StatusHeader';
import { ErrorState, Loading } from '../../components/States';
import { WhyItMatters } from '../../components/WhyItMatters';
import { lowerFirst, mediumDate, onDate } from '../../lib/format';
import { ProposalView } from './ProposalView';
import { ExamAttention } from './ExamAttention';
import { ExamAssistant } from './ExamAssistant';
import { ExamQuestion, type ExamAnswerDraft } from './ExamQuestion';
import { answerAsksToStop, choiceOf, composeAnswer, guideOf, plainQuestion } from './examQuestions';
import { StoryDrafts } from './StoryDrafts';
import { plainServerText, sentencesOf, wizardError } from './wizardText';
import { t, tp } from '../../i18n';

/** Motivi d'esame nati dall'assistente, se il server non manda il testo. */
const REASON_TEXT: Record<string, string> = {
  'G.assistant_people_removed': t('L’assistente ha letto nel racconto persone che le risposte hanno tolto: va verificato chi riguarda davvero il risultato.'),
  'G.assistant_earlier_version': t('In una versione precedente del racconto l’assistente aveva letto qualcosa che la versione inviata non contiene più.'),
  'G.uses_merged': t('Chi compila ha unito righe diverse come passaggi dello stesso lavoro: controlla che le risposte valgano per tutte le righe.'),
  'G.story_rewritten': t('Il racconto è stato riscritto in modo sostanziale prima dell’invio: confronta le stesure qui sotto.'),
  'G.story_rewritten_unread': t('Il racconto è stato riscritto prima dell’invio e l’assistente non ha potuto rileggere le stesure precedenti: confrontale tu.'),
  'G.assistant_prohibited': t('Dal racconto un possibile uso vietato: va verificato prima di qualunque conferma.'),
};
const CRITICAL = /assistant|uses_merged|story_rewritten/;

/** Parole delle decisioni sull'esame (stesso significato delle azioni del contratto). */
const EXAM_ACTION: Record<string, { label: string; help: string; after: string; danger?: boolean }> = {
  approve: {
    label: t('Conferma la proposta'),
    help: t('La classificazione proposta diventa quella confermata e gli obblighi si ricalcolano. Confermi dopo aver letto il racconto.'),
    after: t('La classificazione diventa quella confermata e gli obblighi si ricalcolano: l’autore trova nella scheda del progetto che cosa gli resta da fare.'),
  },
  request_integration: {
    label: t('Rimanda all’autore'),
    help: t('La sessione torna all’autore, che rivede le risposte e la rimanda. Per indicare una scheda precisa usa «Rimanda questa scheda» accanto alle risposte.'),
    after: t('La sessione torna all’autore, che rivede le risposte e la rimanda: l’esame ti torna tra le attività.'),
  },
  reject: { label: t('L’uso non si avvia'), help: t('Il progetto non parte: l’impiego collegato, se c’è, viene ritirato e la sessione si chiude.'), after: t('Il progetto non parte: l’impiego collegato, se c’è, viene ritirato e la sessione si chiude.'), danger: true },
  suspend: { label: t('Sospendi l’impiego'), help: t('L’impiego collegato viene sospeso subito e la sessione si chiude.'), after: t('L’impiego collegato viene sospeso subito e la sessione si chiude.'), danger: true },
};

function ReturnDialog({ exam, answer, onClose }: { exam: WizardExam; answer: ExamAnswer; onClose: () => void }) {
  const ret = useReturnCard(exam.sessionId);
  const ids = { note: useId(), q: useId(), err: useId() };
  const sentences = sentencesOf(exam.story.text ?? '');
  const [quote, setQuote] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (note.trim().length < 10) {
      setErr(t('Spiega all’autore che cosa rivedere (almeno 10 caratteri).'));
      document.getElementById(ids.note)?.focus();
      return;
    }
    setErr(null);
    ret.mutate({ cardId: answer.cardId, quote, note: note.trim() }, { onSuccess: onClose });
  }
  return (
    <Modal title={t('Rimanda una scheda all’autore')} description={t('Scheda «{title}». {author} la vedrà con la frase del racconto e la tua nota, e risponderà solo a questa.', { title: answer.title, author: exam.author.name })} onClose={onClose} busy={ret.isPending}>
      <form onSubmit={submit} noValidate className="form-grid">
        <fieldset className="question">
          <legend>{t('Quale frase del racconto non torna con le risposte?')}</legend>
          <div className="wz-quotes">
            <label className={`wz-opt${quote === '' ? ' is-on' : ''}`}>
              <input type="radio" name={ids.q} checked={quote === ''} onChange={() => setQuote('')} />
              <span>{t('Nessuna frase in particolare')}</span>
            </label>
            {sentences.map((s) => (
              <label key={s} className={`wz-opt${quote === s ? ' is-on' : ''}`}>
                <input type="radio" name={ids.q} checked={quote === s} onChange={() => setQuote(s)} />
                <span>«{s}»</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="field">
          <label htmlFor={ids.note} className="field__label">
            {t('Che cosa deve rivedere (obbligatorio)')}
          </label>
          <textarea id={ids.note} className="textarea" value={note} onChange={(e) => setNote(e.target.value)} aria-invalid={err ? 'true' : 'false'} aria-describedby={err ? ids.err : undefined} />
          {err && (
            <span id={ids.err} className="field__error" role="alert">
              {err}
            </span>
          )}
        </div>
        {ret.isError && (
          <div className="notice notice--warn" role="alert">
            {wizardError(ret.error)}
          </div>
        )}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={ret.isPending}>
            {t('Annulla')}
          </button>
          <button type="submit" className="btn btn--primary" disabled={ret.isPending}>
            {ret.isPending ? t('Invio…') : t('Rimanda all’autore')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Normalizzazione come sul server: maiuscole, spazi e virgolette non contano. */
const norm = (s: string) => s.toLowerCase().replace(/[«»"“”'’]/g, '').replace(/\s+/g, ' ').trim();
const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
const wordsOf = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

type QuoteProblem = 'too_short' | 'not_in_story' | 'cut_word' | null;

/** Stesse regole del server (0.6.4): almeno 3 parole e 15 caratteri, nel racconto, senza parole tagliate. */
export function quoteProblem(quote: string, story: string): QuoteProblem {
  const q = quote.trim();
  if (wordsOf(q) < 3 || q.length < 15) return 'too_short';
  const i = story.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return norm(story).includes(norm(q)) ? null : 'not_in_story';
  if (isWordChar(story[i - 1]) && isWordChar(q[0])) return 'cut_word';
  if (isWordChar(story[i + q.length]) && isWordChar(q[q.length - 1])) return 'cut_word';
  return null;
}

const QUOTE_TEXT: Record<string, string> = {
  too_short: t('La frase è troppo corta: servono almeno 3 parole intere (15 caratteri).'),
  not_in_story: t('Questa frase non compare nel racconto: selezionala direttamente nel testo qui sopra.'),
  cut_word: t('La frase taglia una parola all’inizio o alla fine: usa parole intere.'),
  quote_required: t('Per questo esame serve una frase citata dal racconto.'),
};

const answerOk = (a: string) => wordsOf(a) >= 3 && a.trim().length >= 15;

/** Allarga una selezione alle parole intere, dentro il testo del racconto. */
function wholeWords(story: string, start: number, end: number): string {
  let s = start;
  let e = end;
  while (s > 0 && isWordChar(story[s - 1]) && isWordChar(story[s])) s--;
  while (e < story.length && isWordChar(story[e]) && isWordChar(story[e - 1])) e++;
  let text = story.slice(s, e).trim().replace(/^[\s,;:.]+|[\s,;:]+$/g, '');
  // se finisce al confine della frase si tiene così; altrimenti non chiude su una parola breve
  // («…riunioni interne del» → «…riunioni interne»), purché restino almeno 3 parole
  if (!/[.!?]$/.test(text)) {
    let parts = text.split(/\s+/);
    while (parts.length > 3 && parts[parts.length - 1].replace(/[^\p{L}\p{N}]/gu, '').length <= 3) parts = parts.slice(0, -1);
    text = parts.join(' ').replace(/[\s,;:]+$/g, '');
  }
  return text;
}

/** Le domande guida nell'ordine di lettura (0.8.5: quella sulle righe unite per prima). */
function orderedQuestions(card: ExamUseCase['exam']) {
  return [...(card?.questions ?? [])].sort((a, b) => Number(b.code === 'E.q.merged_lines') - Number(a.code === 'E.q.merged_lines'));
}

/**
 * Passi 1 e 2 dell'esame in un solo modulo: il racconto (con la frase da citare, quando serve) e le domande guida.
 * La regola arriva dal server (`exam.noteRule`, `quoteRequired`): per gli esiti sotto «alto rischio» si cita una frase
 * del racconto selezionandola (la selezione si allarga da sola alle parole intere); per gli esami mirati si risponde
 * a ogni domanda guida con un clic (Sì / No / Non si capisce dal racconto), più una riga quando serve.
 */
function StoryRead({
  exam,
  uc,
  storyRef,
  storyPanel,
  onDone,
  onStarted,
}: {
  exam: WizardExam;
  uc: ExamUseCase;
  storyRef: RefObject<HTMLDivElement | null>;
  storyPanel: ReactNode;
  onDone?: () => void;
  onStarted?: (started: boolean) => void;
}) {
  const read = useStoryRead(exam.sessionId);
  const card = uc.exam ?? null;
  const specific = card?.kind === 'specific';
  const quoteRequired = !!card?.quoteRequired;
  const withQuote = !!card?.noteRule || specific;
  const questions = useMemo(() => (specific ? orderedQuestions(card) : []), [specific, card]);
  const story = exam.story.text ?? '';
  const ids = { note: useId(), err: useId(), hint: useId(), quote: useId(), pick: useId(), rule: useId(), q: useId() };
  const [note, setNote] = useState('');
  const [answers, setAnswers] = useState<Record<string, ExamAnswerDraft>>({});
  const [quote, setQuote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  // M19: l'errore compare accanto a ciò che va sistemato (la frase citata, le domande o la riga finale), non solo in fondo
  const [errAt, setErrAt] = useState<'quote' | 'questions' | 'note'>('note');
  const [bad, setBad] = useState<string[]>([]);
  const sentences = sentencesOf(story).filter((x) => wordsOf(x) >= 3 && x.length >= 15);
  const problem = quote ? quoteProblem(quote, story) : null;
  const qid = (code: string) => `${ids.q}-${code.replace(/[^a-z0-9]/gi, '_')}`;

  function setAnswer(code: string, v: ExamAnswerDraft) {
    setAnswers((a) => ({ ...a, [code]: v }));
    setBad((b) => b.filter((x) => x !== code));
    onStarted?.(true);
  }

  function takeSelection() {
    const sel = window.getSelection?.();
    const el = storyRef.current;
    if (!sel || sel.rangeCount === 0 || !el || !sel.toString().trim()) {
      setErrAt('quote');
      setErr(t('Seleziona prima una frase nel racconto qui sopra (trascina con il mouse, o Maiusc+frecce), poi premi «Cita la frase selezionata». Da tastiera puoi anche sceglierla dall’elenco.'));
      return;
    }
    const r = sel.getRangeAt(0);
    if (!el.contains(r.commonAncestorContainer)) {
      setErrAt('quote');
      setErr(t('La selezione è fuori dal racconto: seleziona una frase nel riquadro del racconto.'));
      return;
    }
    // posizione della selezione nel testo del racconto, poi parole intere
    const pre = document.createRange();
    pre.selectNodeContents(el);
    pre.setEnd(r.startContainer, r.startOffset);
    const start = pre.toString().length;
    const text = wholeWords(story, start, start + r.toString().length);
    setErr(null);
    setQuote(text.slice(0, 500));
    onStarted?.(true);
    window.setTimeout(() => document.getElementById(ids.quote)?.focus(), 0);
  }

  /** Problema della singola domanda, se c'è. */
  function questionProblem(code: string): string | null {
    const a = answers[code];
    if (!a?.choice) return t('Scegli una risposta.');
    const q = questions.find((x) => x.code === code);
    const g = q ? guideOf(q) : undefined;
    if (g?.detailRequiredOn === a.choice && !a.detail.trim()) return t('Con questa risposta serve una riga di spiegazione.');
    if (!answerOk(composeAnswer(g, a.choice, a.detail))) return t('Scrivi qualche parola in più nella riga di spiegazione.');
    return null;
  }

  const missing = questions.filter((q) => questionProblem(q.code));
  const quoteOk = !!quote && !problem;

  function submit(e: FormEvent) {
    e.preventDefault();
    const fail = (msg: string, focusId: string, which: string[] = [], at: 'quote' | 'questions' | 'note' = 'note') => {
      setErrAt(at);
      setErr(msg);
      setBad(which);
      document.getElementById(focusId)?.focus();
    };
    if (quote && problem) return fail(QUOTE_TEXT[problem], ids.quote, [], 'quote');
    if (quoteRequired && !quoteOk) return fail(`${QUOTE_TEXT.quote_required} ${t('Selezionala nel racconto e premi «Cita la frase selezionata», oppure sceglila dall’elenco.')}`, ids.pick, [], 'quote');
    if (missing.length) {
      // in parole: quale domanda e che cosa manca (prima: «è evidenziata qui sopra», in fondo alla pagina)
      const nOf = (code: string) => questions.findIndex((q) => q.code === code) + 1;
      const one = missing[0];
      return fail(
        missing.length === 1
          ? t('Domanda {n} («{title}»): {problem}', { n: nOf(one.code), title: guideOf(one).title.replace(/\?$/, ''), problem: lowerFirst(questionProblem(one.code) ?? t('manca la risposta.')) })
          : t('Mancano ancora {count} risposte: domande {list}. Ognuna dice che cosa manca.', { count: missing.length, list: missing.map((q) => nOf(q.code)).join(', ').replace(/, (\d+)$/, ` ${t('e')} $1`) }),
        qid(missing[0].code),
        missing.map((q) => q.code),
        'questions',
      );
    }
    if (note.trim().length < 10) return fail(t('Scrivi almeno 10 caratteri: che cosa hai verificato nel racconto.'), ids.note);
    setErr(null);
    setBad([]);
    const given = questions.map((q) => ({ code: q.code, answer: composeAnswer(guideOf(q), answers[q.code].choice!, answers[q.code].detail) }));
    read.mutate(
      {
        note: note.trim(),
        ...(quoteOk ? { quote: quote.trim() } : {}),
        ...(given.length ? { answers: given } : {}),
      },
      {
        onSuccess: () => onDone?.(),
        onError: (e2) => {
          if (!(e2 instanceof ApiError)) return;
          const d = e2.details;
          const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : String((x as { code?: string }).code ?? ''))) : []);
          if (e2.code === 'WIZARD_NOTE_TOO_GENERIC') setBad([...list(d.missingQuestions), ...list(d.shortAnswers)]);
        },
      },
    );
  }

  const serverError = read.isError
    ? read.error instanceof ApiError && typeof read.error.details.reason === 'string' && QUOTE_TEXT[read.error.details.reason]
      ? QUOTE_TEXT[read.error.details.reason]
      : read.error instanceof ApiError && read.error.details.reason === 'short_answers'
        ? t('Ogni risposta alle domande deve essere almeno una frase (3 parole).')
        : wizardError(read.error)
    : null;

  return (
    <form className="wz-exam-form" noValidate onSubmit={submit} aria-label={t('Lettura del racconto')}>
      <section className="wz-panel exam-step" aria-labelledby="ex-story">
        {storyPanel}
        {withQuote && (
          <div className="wz-read__quote">
            <h3 className="wz-block__title">
              {quoteRequired ? t('Scegli la frase del racconto che mostra che cosa fa il progetto') : t('Se vuoi, cita la frase del racconto che conta di più')}
            </h3>
            <p className="small" style={{ margin: 0 }} id={ids.rule}>
              {quoteRequired
                ? t('Obbligatoria: almeno 3 parole intere. Seleziona la frase nel riquadro e premi il pulsante, oppure sceglila dall’elenco.')
                : t('Facoltativa: almeno 3 parole intere. Seleziona la frase nel riquadro e premi il pulsante, oppure sceglila dall’elenco.')}
            </p>
            <div className="wz-read__quote-actions">
              <button type="button" className="btn" onClick={takeSelection}>
                {t('Cita la frase selezionata')}
              </button>
              {sentences.length > 0 && (
                <>
                  <label htmlFor={ids.pick} className="small muted">
                    {t('oppure scegli una frase:')}
                  </label>
                  <select id={ids.pick} className="select" value={sentences.includes(quote) ? quote : ''} onChange={(e) => { setQuote(e.target.value); onStarted?.(true); }} aria-describedby={ids.rule}>
                    <option value="">—</option>
                    {sentences.map((x) => (
                      <option key={x} value={x}>
                        {x.length > 90 ? `${x.slice(0, 90)}…` : x}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </div>
            {quote && (
              <p id={ids.quote} className={`wz-read__quoted${problem ? ' is-bad' : ''}`} tabIndex={-1}>
                <span className="sr-only">{t('Frase citata:')} </span>«{quote}»{' '}
                <button type="button" className="link-btn" onClick={() => setQuote('')}>
                  {t('togli')}
                </button>
                {problem && <span className="field__error"> {QUOTE_TEXT[problem]}</span>}
              </p>
            )}
            {err && errAt === 'quote' && (
              <p className="field__error" role="alert">
                {err}
              </p>
            )}
            {card?.noteRule && (
              <WhyItMatters
                why={
                  quoteRequired
                    ? t('La proposta non è ad alto rischio e le regole automatiche non leggono il racconto: la frase citata resta nel registro come prova che una persona l’ha letto e ha capito di che cosa si tratta.')
                    : t('La frase citata resta nel registro con il tuo nome: mostra da che cosa hai capito il progetto.')
                }
                example={t('cita la frase che dice a che cosa serve il risultato e chi lo usa, non una frase di contorno (la data di avvio, il nome del fornitore).')}
              >
                <p className="why__law">
                  <strong>{t('Regola dell’esame:')}</strong> {card.noteRule}
                </p>
              </WhyItMatters>
            )}
          </div>
        )}
      </section>

      <section className="wz-panel exam-step" aria-labelledby="ex-answer">
        <h2 id="ex-answer" className="wz-panel__title" tabIndex={-1}>
          <span className="exam-step__n" aria-hidden="true">2</span> {questions.length ? tp('Rispondi alla domanda|Rispondi alle {count} domande', questions.length) : t('Registra la lettura')}
        </h2>
        <p className="small muted" style={{ margin: 0 }}>
          {questions.length
            ? t('Rispondi in base a ciò che dice il racconto, non a ciò che sai del progetto. «Non si capisce dal racconto» è una risposta valida.')
            : t('Una riga tua dice che hai letto il racconto e che cosa hai verificato: resta nel registro con il tuo nome.')}
        </p>
        {questions.map((q, i) => (
          <ExamQuestion
            key={q.code}
            n={i + 1}
            q={q}
            idBase={qid(q.code)}
            value={answers[q.code] ?? { choice: null, detail: '' }}
            onChange={(v) => setAnswer(q.code, v)}
            invalid={bad.includes(q.code) ? questionProblem(q.code) ?? t('Controlla questa risposta.') : null}
          />
        ))}
        <div className="field">
          <label htmlFor={ids.note} className="field__label">
            {t('In una frase: che cosa hai verificato nel racconto (obbligatorio)')}
          </label>
          <span id={ids.hint} className="field__hint">
            {t('Scrivi che cosa hai controllato, non la conclusione che ti aspetti. Per esempio: «Ho controllato a che cosa serve il punteggio e quali dati entrano». La riga resta nel registro con il tuo nome.')}
          </span>
          <textarea
            id={ids.note}
            className="textarea"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            aria-describedby={[ids.hint, err ? ids.err : ''].filter(Boolean).join(' ')}
            aria-invalid={err && note.trim().length < 10 ? 'true' : 'false'}
          />
        </div>
        {err && errAt !== 'quote' && (
          <span id={ids.err} className="field__error" role="alert">
            {err}
          </span>
        )}
        {serverError && (
          <div className="notice notice--warn" role="alert">
            {serverError}
          </div>
        )}
        <div className="exam-submit">
          <button type="submit" className="btn btn--primary btn--cta" disabled={read.isPending}>
            {read.isPending ? t('Registrazione…') : t('Registra la lettura')}
          </button>
          <span className="small muted">{t('Dopo: si attiva la conferma, nel passo 3.')}</span>
        </div>
      </section>
    </form>
  );
}

/** Esame del Wizard. Con `audit` è la vista in sola lettura per chi controlla (GET /wizard/audit/sessions/:id). */
export function WizardExamPage({ audit = false }: { audit?: boolean }) {
  const [params] = useSearchParams();
  // cambiando lavoro (più esami nello stesso progetto) lo stato locale riparte da zero
  return <WizardExamInner key={`${params.get('lavoro') ?? ''}|${params.get('attivita') ?? ''}`} audit={audit} />;
}

/** La prima frase dello stato: perché questo esame è arrivato qui, in parole semplici. */
function whyHere(exam: WizardExam, uc: ExamUseCase | undefined, stopped: boolean): string {
  const card = uc?.exam ?? null;
  const p = uc?.review?.proposal ?? null;
  if (stopped) return t('Le risposte indicano un possibile uso vietato e il progetto è fermo.');
  if (card?.kind === 'specific') {
    const first = [...card.reasons].sort((a, b) => Number(CRITICAL.test(b.code)) - Number(CRITICAL.test(a.code)))[0];
    const why = first ? plainServerText(first.text || REASON_TEXT[first.code] || '').trim() : '';
    const sentence = why ? `${why.charAt(0).toUpperCase()}${why.slice(1)}${/[.!?]$/.test(why) ? '' : '.'}` : t('C’è un motivo preciso per controllare questo progetto.');
    return sentence;
  }
  return p?.categoryText
    ? t('{author} ha descritto il progetto e il Wizard propone «{category}».', { author: exam.author.name, category: p.categoryText })
    : t('{author} ha descritto il progetto e il Wizard propone una classificazione.', { author: exam.author.name });
}

function WizardExamInner({ audit = false }: { audit?: boolean }) {
  const { sessionId } = useParams();
  const [params] = useSearchParams();
  const examQ = useWizardExam(sessionId, !audit);
  const auditQ = useWizardAuditSession(sessionId, audit);
  const q = audit ? auditQ : examQ;
  // più lavori: ogni lavoro ha il suo esame (e la sua attività); si apre quello dell'attività, altrimenti il primo
  const wanted = params.get('attivita');
  const uc = q.data?.useCases.find((u) => (params.get('lavoro') ? u.key === params.get('lavoro') : !!wanted && u.review?.taskId === wanted)) ?? q.data?.useCases[0];
  const taskId = audit ? undefined : params.get('attivita') ?? uc?.review?.taskId ?? undefined;
  const task = useTask(taskId);
  const decide = useDecide(taskId ?? '');
  const [pending, setPending] = useState<DecisionAction | null>(null);
  const [returning, setReturning] = useState<ExamAnswer | null>(null);
  const [announce, setAnnounce] = useState('');
  // 0.6.4: una lettura registrata senza citazione su un esito basso non basta più: si registra di nuovo
  const [forceRead, setForceRead] = useState(false);
  // 0.6.5: dopo la decisione non si ricarica l'esame (ogni apertura successiva sarebbe registrata come consultazione)
  const [decidedLocal, setDecidedLocal] = useState<DecisionAction | null>(null);
  const [started, setStarted] = useState(false);
  const storyRef = useRef<HTMLDivElement>(null);

  if (q.isPending) return <Loading lines={6} label={t('Caricamento dell’esame…')} />;
  if (q.isError)
    return (
      <>
        <h1 className="page-title">{t('Esame della proposta')}</h1>
        <ErrorState error={q.error} title={wizardError(q.error)} onRetry={() => void q.refetch()} />
      </>
    );
  const exam = q.data;
  const review = uc?.review ?? null;
  const examCard = uc?.exam ?? null;
  const specific = examCard?.kind === 'specific';
  const questions = orderedQuestions(examCard);
  const readByMe = !!review?.storyReadByMe && !forceRead;
  const stopped = exam.status === 'fermata' || review?.proposal?.stop === 'prohibited';
  const decided = !!decidedLocal || !!review?.decidedAt || ['confermata', 'chiusa', 'rimandata'].includes(exam.status);
  const actions = (task.data?.allowedActions ?? []).filter((a): a is DecisionAction => a in EXAM_ACTION);
  const canAct = !audit && !exam.readOnly && exam.canDecide && !decided && task.data?.status === 'open';
  const reading = canAct && !readByMe;
  const p = review?.proposal ?? null;
  const author = exam.author.name;

  // le risposte dell'ultima lettura che chiedono di non confermare (Sì su un punto delicato, «non si capisce»)
  const lastRead = review?.storyReads[review.storyReads.length - 1];
  const guideFor = (code: string) => guideOf(examCard?.questions.find((x) => x.code === code) ?? { code, text: code });
  const alarms = (lastRead?.answers ?? []).filter((a) => answerAsksToStop(guideFor(a.code), choiceOf(guideFor(a.code), a.answer)));

  const goTo = (id: string) => {
    const el = document.getElementById(id);
    el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    el?.focus({ preventScroll: true });
  };

  const decidedText = review?.decidedByName
    ? t('Esame concluso da {name}{when}.', { name: review.decidedByName, when: review.decidedAt ? ` ${onDate(review.decidedAt)}` : '' })
    : t('Esame concluso: la sessione è {status}.', { status: exam.status });
  let status: ReactNode;
  let actor: Actor;
  let action: ReactNode = null;
  let steps: StatusStep[] | undefined;
  if (decidedLocal) {
    status = t('Fatto: hai scelto «{choice}». La decisione è registrata con il tuo nome.', { choice: EXAM_ACTION[decidedLocal]?.label ?? decidedLocal });
    actor = { who: 'none', label: t('Niente altro da fare per te'), meanwhile: EXAM_ACTION[decidedLocal]?.after, meanwhileLabel: t('Che cosa succede ora:') };
    action = (
      <>
        {uc?.systemId ? (
          <Link className="btn btn--primary" to={`/sistemi/${uc.systemId}`}>
            {t('Apri la scheda del progetto')}
          </Link>
        ) : null}
        <Link className={`btn ${uc?.systemId ? 'btn--ghost' : 'btn--primary'}`} to="/attivita">
          {t('Torna alle tue attività')}
        </Link>
      </>
    );
  } else if (audit || exam.readOnly) {
    status = review?.decidedByName
      ? t('Sola lettura: racconto, versioni e letture come le ha viste chi ha esaminato (esame concluso da {name}{when}).', { name: review.decidedByName, when: review.decidedAt ? ` ${onDate(review.decidedAt)}` : '' })
      : t('Sola lettura: racconto, versioni e letture come le ha viste chi ha esaminato.');
    actor = { who: 'none', label: t('Niente da fare per te'), meanwhile: audit ? t('questa consultazione viene registrata nella storia dell’organizzazione: chi e quando, senza il testo del racconto.') : undefined };
  } else if (exam.status === 'rimandata') {
    status = t('Una scheda è tornata a {author}: quando risponde e rimanda la proposta, l’esame riparte da qui.', { author });
    actor = { who: 'other', name: author, does: t('rivedere la scheda rimandata'), meanwhile: t('niente da fare per te: quando la rimanda, l’esame ti torna tra le attività.') };
  } else if (decided) {
    status = decidedText;
    actor = { who: 'none', label: t('Esame concluso') };
  } else if (!exam.canDecide) {
    status = t('Puoi leggere l’esame; la decisione spetta a {who}.', { who: task.data?.assigneeName ?? t('chi l’ha ricevuto') });
    actor = { who: 'other', name: task.data?.assigneeName ?? t('chi ha ricevuto l’esame'), does: t('leggere il racconto e decidere'), meanwhile: t('niente da fare per te: puoi leggere il racconto e le risposte.') };
  } else if (reading) {
    const n = questions.length;
    status = (
      <>
        {whyHere(exam, uc, stopped)}{' '}
        {stopped
          ? t('Leggi il racconto e le risposte, poi decidi se l’uso può proseguire.')
          : specific
            ? t('Prima di confermare la classificazione proposta{category} serve che una persona legga il racconto{questions}.', {
                category: p?.categoryText ? ` («${p.categoryText}»)` : '',
                questions: n ? tp(' e risponda a una domanda| e risponda a {count} domande', n) : '',
              })
            : t('Prima di confermarla leggi il racconto e controlla che le risposte tornino.')}
      </>
    );
    actor = { who: 'you', does: specific && n ? t('leggi il racconto e rispondi alle domande') : t('leggi il racconto') };
    action = (
      <button type="button" className="btn btn--primary btn--cta" onClick={() => goTo('ex-story-box')}>
        {started ? t('Continua dal racconto') : t('Inizia: leggi il racconto')}
      </button>
    );
  } else if (canAct) {
    status = stopped ? t('Hai letto il racconto: ora decidi se l’uso può proseguire.') : t('Hai letto il racconto: ora conferma la proposta o rimandala all’autore.');
    actor = { who: 'you', does: t('decidere') };
    action = (
      <button type="button" className="btn btn--primary btn--cta" onClick={() => goTo('ex-decide')}>
        {t('Vai alla decisione')}
      </button>
    );
  } else {
    status = t('L’attività collegata non è aperta: non ci sono decisioni da prendere qui.');
    actor = { who: 'none', label: t('Niente da fare per te') };
  }
  if (canAct) {
    const two = specific && questions.length ? t('Rispondi alle domande') : t('Registra la lettura');
    steps = [
      { label: t('Leggi il racconto'), state: readByMe || started ? 'done' : 'current' },
      { label: two, state: readByMe ? 'done' : started ? 'current' : 'todo' },
      { label: stopped ? t('Decidi') : t('Conferma o rimanda all’autore'), state: readByMe ? 'current' : 'todo' },
    ];
  }

  // «Esame mirato» è una parola interna: il badge dice che cosa cambia per chi esamina
  const badge = stopped ? { text: t('Possibile uso vietato'), tone: 'warn' as const } : specific ? { text: t('Con domande da controllare'), tone: 'specific' as const } : examCard ? { text: t('Controllo semplice'), tone: 'calm' as const } : undefined;
  const reasons = [...(examCard?.reasons ?? [])].sort((a, b) => Number(CRITICAL.test(b.code)) - Number(CRITICAL.test(a.code)));
  const showReasons = specific && (reasons.length > 1 || reasons.some((r) => CRITICAL.test(r.code)));

  const storyPanel = (
    <>
      <h2 id="ex-story" className="wz-panel__title">
        {canAct ? (
          <>
            <span className="exam-step__n" aria-hidden="true">1</span> {t('Leggi il racconto di {author}', { author })}
          </>
        ) : (
          <>{t('Il racconto di {author}', { author })}</>
        )}
        {exam.story.version ? <span className="wz-version"> · {t('versione {n}', { n: exam.story.version })}</span> : null}
      </h2>
      <p className="small muted" style={{ margin: 0 }}>
        {exam.assistant?.used
          ? t('Leggilo per intero: l’assistente l’ha letto e proposto risposte, ma la lettura che conta è la tua.')
          : t('Leggilo per intero: nessuna regola e nessun programma l’ha letto prima di te.')}
        {(uc?.history?.length ?? 0) > 1 ? ` ${t('La lettura vale per questa versione: dopo ogni nuovo invio va registrata di nuovo.')}` : ''}
      </p>
      <div className="wz-story-full" id="ex-story-box" tabIndex={0} aria-label={t('Racconto completo')} ref={storyRef}>
        {exam.story.text ?? t('Nessun racconto.')}
      </div>
      <StoryDrafts versions={exam.story.versions ?? []} />
      {(exam.story.versions?.length ?? 0) > 1 && (
        <details className="wz-history">
          <summary>{t('Tutte le versioni del racconto ({count})', { count: exam.story.versions!.length })}</summary>
          <ol className="wz-list">
            {exam.story.versions!.map((v) => (
              <li key={v.version}>
                <strong>{t('Versione {n}', { n: v.version })}</strong> · {mediumDate(v.at)}
                <p className="wz-story-view__text">{v.text}</p>
              </li>
            ))}
          </ol>
        </details>
      )}
      {review && review.storyReads.length > 0 && (
        <ul className="wz-reads">
          {review.storyReads.map((r) => (
            <li key={`${r.by}-${r.at}`}>
              <span className="wz-mark wz-mark--known" aria-hidden="true">✓</span> {t('Letto da {name} {when}', { name: r.name, when: onDate(r.at) })}
              {r.version ? ` ${t('(versione {n})', { n: r.version })}` : ''}: «{r.note}»{r.quote ? ` · ${t('cita: «{quote}»', { quote: r.quote })}` : ''}
              {r.answers && r.answers.length > 0 && (
                <ul className="wz-list">
                  {r.answers.map((a) => (
                    <li key={a.code}>
                      {guideFor(a.code).title} — <strong>{a.answer}</strong>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );

  const confirmBlocked = !readByMe;
  const gateText = specific && questions.length ? tp('Per confermare rispondi prima alla domanda e registra la lettura (passo 2).|Per confermare rispondi prima alle {count} domande e registra la lettura (passo 2).', questions.length) : t('Per confermare registra prima la lettura del racconto (passo 2).');

  return (
    <div className="wz wz-exam">
      <StatusHeader
        crumbs={
          <>
            {audit ? <Link to="/wizard/campione">{t('Campione degli esami')}</Link> : <Link to="/attivita">{t('Le mie attività')}</Link>} / <span aria-current="page">{t('Esame della proposta di {author}', { author })}</span>
          </>
        }
        badge={badge}
        title={exam.title ?? t('Progetto')}
        status={status}
        actor={actor}
        action={action}
        steps={steps}
        tone={stopped ? 'warn' : decided ? 'done' : 'default'}
      />

      {exam.useCases.length > 1 && (
        <nav className="wz-ucpager" aria-label={t('Lavori di questo progetto')}>
          <strong>{t('Stai esaminando il lavoro {n} di {total}.', { n: exam.useCases.findIndex((u) => u.key === uc?.key) + 1, total: exam.useCases.length })}</strong>{' '}<span className="small muted">{t('Ognuno ha il suo esame:')}</span>{' '}
          {exam.useCases.map((u, i) => (
            <span key={u.key}>
              {i > 0 && ' · '}
              {u.key === uc?.key ? (
                <strong aria-current="true">«{u.title}»</strong>
              ) : (
                <Link to={`?lavoro=${encodeURIComponent(u.key)}${u.review?.taskId ? `&attivita=${encodeURIComponent(u.review.taskId)}` : ''}`}>«{u.title}»</Link>
              )}
            </span>
          ))}
        </nav>
      )}

      {showReasons && (
        <section className="wz-focus" aria-labelledby="ex-focus">
          <h2 id="ex-focus" className="wz-focus__title">
            {t('Perché questo caso va controllato')}
          </h2>
          <ul className="wz-focus__reasons">
            {/* 0.8.2: i motivi nati dall'assistente (uso vietato letto, persone tolte) vengono per primi */}
            {reasons.map((r) => (
              <li key={r.code} className={CRITICAL.test(r.code) ? 'is-critical' : undefined}>
                {plainServerText(r.text || REASON_TEXT[r.code] || r.code)}
              </li>
            ))}
          </ul>
          {/* 0.10.0: il riferimento di legge è separato dal testo del motivo: solo qui dentro */}
          {reasons.some((r) => r.reference) && (
            <WhyItMatters
              why={t('Questi motivi li prepara il Wizard dalle risposte e dal racconto: servono a sapere dove guardare. Il riferimento di legge serve a controllare.')}
              law={[...new Set(reasons.map((r) => r.reference).filter(Boolean))].join('; ')}
              checkWithLawyer
            />
          )}
        </section>
      )}
      {examCard && !specific && !stopped && (
        <WhyItMatters
          label={t('Perché un esame di routine')}
          why={examCard.kindText.replace(/^Esame di routine:\s*/i, '').replace(/^./, (c) => c.toUpperCase()) + '.'}
          example={t('Un progetto che riassume documenti interni senza riguardare persone.')}
        />
      )}

      <ExamAttention exam={exam} uc={uc} />
      <ExamAssistant exam={exam} />

      {canAct && reading && uc ? (
        <StoryRead
          exam={exam}
          uc={uc}
          storyRef={storyRef}
          storyPanel={storyPanel}
          onStarted={setStarted}
          onDone={() => {
            setForceRead(false);
            setAnnounce(t('Lettura registrata. Ora puoi decidere: passo 3.'));
            window.setTimeout(() => goTo('ex-decide'), 0);
          }}
        />
      ) : (
        <section className="wz-panel exam-step" aria-labelledby="ex-story">
          {storyPanel}
          {!canAct && specific && questions.length > 0 && (
            <details className="wz-history">
              <summary>{t('Le domande dell’esame ({count})', { count: questions.length })}</summary>
              <ol className="wz-list">
                {questions.map((x) => (
                  <li key={x.code}>{plainQuestion(x)}</li>
                ))}
              </ol>
            </details>
          )}
        </section>
      )}

      {canAct && actions.length > 0 && (
        <section className="wz-panel wz-decide exam-step" aria-labelledby="ex-decide-h" id="ex-decide" tabIndex={-1}>
          <h2 id="ex-decide-h" className="wz-panel__title">
            <span className="exam-step__n" aria-hidden="true">3</span> {stopped ? t('Decidi') : t('Conferma o rimanda all’autore')}
          </h2>
          {alarms.length > 0 && (
            <div className="notice notice--warn" role="note">
              <strong>{tp('Nella lettura hai risposto che un punto non torna:|Nella lettura hai risposto che {count} punti non tornano:', alarms.length)}</strong>{' '}
              {alarms.map((a) => `«${guideFor(a.code).title}» — ${a.answer}`).join(' · ')}. {t('Invece di confermare, rimanda all’autore la scheda che non torna.')}
            </div>
          )}
          {(() => {
            const line = (
              <NextStepLine
                what={stopped ? t('Decidi se l’uso può proseguire') : t('Conferma la proposta{category}, oppure rimandala all’autore se il racconto dice altro', { category: p?.categoryText ? ` «${p.categoryText}»` : '' })}
                who={t('Tu')}
                after={examCard?.confirmEffect && actions.includes('approve') ? <span id="ex-effect">{examCard.confirmEffect}</span> : EXAM_ACTION[actions[0]]?.after}
              />
            );
            // M19: finché la lettura non è registrata il passo 3 resta corto (sul telefono l'esame era lungo quasi cinque schermate)
            return confirmBlocked && !stopped ? (
              <details className="wz-more">
                <summary>{t('Che cosa fare qui, chi e che cosa succede confermando')}</summary>
                {line}
              </details>
            ) : (
              line
            );
          })()}
          <div className="task-actions__buttons exam-actions">
            {actions.map((a) => {
              const blocked = a === 'approve' && confirmBlocked;
              return (
                <span key={a} className="exam-action">
                  <button
                    type="button"
                    className={`btn${a === 'approve' && !blocked ? ' btn--primary' : ''}${EXAM_ACTION[a].danger ? ' btn--danger-text' : ''}`}
                    aria-disabled={blocked ? 'true' : undefined}
                    aria-describedby={[blocked ? 'ex-gate' : '', a === 'approve' && examCard?.confirmEffect ? 'ex-effect' : ''].filter(Boolean).join(' ') || undefined}
                    onClick={() => {
                      if (blocked) {
                        goTo(specific && questions.length ? 'ex-answer' : 'ex-story-box');
                        setAnnounce(gateText);
                        return;
                      }
                      decide.reset();
                      setPending(a);
                    }}
                  >
                    {EXAM_ACTION[a].label}
                  </button>
                  {blocked && (
                    <span className="exam-gate" id="ex-gate">
                      {gateText}
                    </span>
                  )}
                </span>
              );
            })}
          </div>
          {uc && !stopped && <p className="small muted" style={{ margin: 0 }}>{t('Per rimandare una scheda precisa apri «Le risposte di {author}» qui sotto e usa «Rimanda questa scheda».', { author })}</p>}
        </section>
      )}
      <div role="status" aria-live="polite" className="task-actions__announce">
        {announce}
      </div>

      {uc && (
        <details className="wz-panel wz-fold" open={stopped}>
          <summary>
            <span className="wz-panel__title">{t('Le risposte di {author}', { author })}</span>
            <span className="small muted"> · {tp('{count} schede|{count} schede', uc.answers.length)}{canAct && !stopped ? t(': aprile per controllarle o rimandarne una') : ''}</span>
          </summary>
          <p className="small muted">{t('Se il racconto contraddice una risposta, rimanda quella scheda: l’autore la rivede, tu non correggi le sue risposte.')}</p>
          <ol className="wz-exam-answers">
            {uc.answers.map((a) => (
              <li key={a.cardId}>
                <div className="wz-exam-answers__title">
                  {a.title}
                  {a.copiedFrom && <span className="wz-tag wz-copied">{t('confermata con «vale lo stesso» da «{from}»', { from: exam.useCases.find((u) => u.key === a.copiedFrom)?.title ?? a.copiedFrom })}</span>}
                  {a.mirroredFrom && <span className="wz-tag wz-tag--muted wz-copied">{t('risposta del progetto, data una volta')}</span>}
                </div>
                <dl>
                  {a.rows.map((r) => (
                    <div key={r.rowId}>
                      <dt>{r.text === 'Scegli tutto ciò che vale' /* i18n-ok: testo del server */ ? t('Risposta:') : /[?…:]$/.test(r.text) ? r.text : `${r.text}:`}</dt>
                      <dd>{r.labels.map((l) => (/^\d{4}-\d{2}-\d{2}$/.test(l) ? mediumDate(l) : l)).join('; ')}</dd>
                    </div>
                  ))}
                </dl>
                {canAct && !stopped && (
                  <button type="button" className="btn" onClick={() => setReturning(a)} aria-label={t('Rimanda all’autore la scheda «{title}»', { title: a.title })}>
                    {t('Rimanda questa scheda')}
                  </button>
                )}
              </li>
            ))}
          </ol>
        </details>
      )}

      {p && (
        <details className="wz-panel wz-fold">
          <summary>
            <span className="wz-panel__title">{t('La proposta del Wizard')}</span>
            <span className="small muted"> · {p.categoryText}</span>
          </summary>
          <ProposalView p={p} toClarify={uc?.understood.toClarify.items ?? []} headingLevel={3} compact />
        </details>
      )}

      {pending && (
        <RationaleDialog
          title={EXAM_ACTION[pending].label}
          description={
            lastRead?.note && review?.storyReadByMe
              ? `${EXAM_ACTION[pending].help} ${t('Abbiamo ripreso la frase che hai scritto nella lettura: non serve riscriverla, correggila solo se vuoi aggiungere qualcosa.')}`
              : EXAM_ACTION[pending].help
          }
          initialRationale={review?.storyReadByMe ? lastRead?.note ?? '' : ''}
          confirmLabel={t('{action} e registra', { action: EXAM_ACTION[pending].label })}
          danger={!!EXAM_ACTION[pending].danger}
          pending={decide.isPending}
          serverError={decide.isError ? wizardError(decide.error) : undefined}
          onClose={() => setPending(null)}
          onSubmit={(rationale) =>
            decide.mutate(
              { action: pending, rationale },
              {
                onError: (e) => {
                  if (e instanceof ApiError && e.code === 'GATE_NOT_SATISFIED') {
                    setForceRead(true);
                    setPending(null);
                    setAnnounce(t('La lettura registrata non basta per questo esame: registrala di nuovo con la frase citata dal racconto.'));
                    window.setTimeout(() => goTo('ex-story-box'), 0);
                  }
                },
                onSuccess: () => {
                  setAnnounce(t('Decisione registrata: {action}.', { action: EXAM_ACTION[pending].label }));
                  setPending(null);
                  setDecidedLocal(pending);
                  // l'esito («Fatto: hai scelto…») è in cima: ci si torna e il fuoco va sul titolo
                  revealPageTop();
                },
              },
            )
          }
        />
      )}
      {returning && (
        <ReturnDialog
          exam={exam}
          answer={returning}
          onClose={() => {
            setReturning(null);
            // la risposta del rimando aggiorna già l’esame in cache: nessuna nuova apertura
          }}
        />
      )}
    </div>
  );
}
