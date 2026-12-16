import { WhyItMatters } from '../../components/WhyItMatters';
import { choiceLabel, examplesText, guideOf, IF_UNCLEAR, type ExamChoice, type ServerExamQuestion } from './examQuestions';
import { t } from '../../i18n';

export interface ExamAnswerDraft {
  choice: ExamChoice | null;
  detail: string;
}

const CHOICES: ExamChoice[] = ['yes', 'no', 'unclear'];

/**
 * Una domanda guida dell'esame in parole semplici: risposta con un clic (Sì / No / Non si capisce dal racconto),
 * che cosa comporta la risposta, una riga facoltativa (o obbligatoria quando serve) e «Perché conta» apribile,
 * dove stanno i due esempi, le condizioni per esteso e il riferimento di legge (il solo posto in cui compare).
 * Tutti i testi vengono dal server; per le proposte congelate su banche vecchie, dalla riserva dichiarata.
 */
export function ExamQuestion({
  n,
  q,
  value,
  onChange,
  invalid,
  idBase,
}: {
  n: number;
  q: ServerExamQuestion;
  value: ExamAnswerDraft;
  onChange: (v: ExamAnswerDraft) => void;
  invalid?: string | null;
  idBase: string;
}) {
  const g = guideOf(q);
  const alarm: ExamChoice = g.yesIsAlarm === false ? 'no' : 'yes';
  const effect = value.choice === 'yes' ? g.ifYes : value.choice === 'no' ? g.ifNo : value.choice === 'unclear' ? IF_UNCLEAR : null;
  const asksStop = value.choice === 'unclear' || (value.choice === alarm && !g.soft);
  const detailRequired = !!value.choice && g.detailRequiredOn === value.choice;
  const ids = { legend: `${idBase}-l`, hint: `${idBase}-h`, detail: `${idBase}-d`, err: `${idBase}-e` };
  return (
    <fieldset className={`exq${invalid ? ' is-missing' : ''}`} id={idBase} tabIndex={-1} aria-describedby={[value.choice ? '' : ids.hint, invalid ? ids.err : ''].filter(Boolean).join(' ') || undefined}>
      <legend id={ids.legend} className="exq__title">
        <span className="exq__n">{n}</span> {g.title}
      </legend>
      {!value.choice && (
      <p id={ids.hint} className="exq__ifyes">
        <strong>{g.labels?.[alarm] ? t('Se rispondi «{label}»', { label: choiceLabel(g, alarm) }) : alarm === 'yes' ? t('Se sì') : t('Se no')}:</strong> {alarm === 'yes' ? g.ifYes : g.ifNo}
      </p>
      )}
      <div className="exq__opts">
        {CHOICES.map((c) => (
          <label key={c} className={`wz-opt exq__opt${value.choice === c ? ' is-on' : ''}${c === 'unclear' ? ' wz-opt--nonso' : ''}`}>
            <input type="radio" name={`${idBase}-c`} checked={value.choice === c} onChange={() => onChange({ ...value, choice: c })} />
            <span>{choiceLabel(g, c)}</span>
          </label>
        ))}
      </div>
      {effect && (
        <p className={`exq__effect${asksStop ? ' exq__effect--stop' : ''}`} role="status">
          <strong>{t('Che cosa comporta:')}</strong> {effect}
        </p>
      )}
      {value.choice && (
        <div className="field exq__detail">
          <label htmlFor={ids.detail} className="field__label">
            {detailRequired ? t('{label} (obbligatorio)', { label: g.detailLabel ?? t('Spiega in poche parole') }) : t('Da che cosa lo capisci nel racconto? (facoltativo)')}
          </label>
          <input
            id={ids.detail}
            className="input"
            value={value.detail}
            onChange={(e) => onChange({ ...value, detail: e.target.value })}
            aria-invalid={invalid && detailRequired ? 'true' : 'false'}
          />
        </div>
      )}
      {invalid && (
        <span id={ids.err} className="field__error">
          {invalid}
        </span>
      )}
      <WhyItMatters why={g.why} example={examplesText(g) ?? undefined} law={g.law || undefined} checkWithLawyer={g.checkWithLawyer}>
        {g.conditions && (
          <p className="why__law">
            <strong>{t('Le condizioni per intero:')}</strong> {g.conditions}
          </p>
        )}
        {g.toReview && <p className="why__law muted">{t('Testo {status}.', { status: g.toReview })}</p>}
        {!g.fromServer && g.title !== q.text && (
          <p className="why__law">
            <strong>{t('Testo della domanda nel registro:')}</strong> «{q.text}»
          </p>
        )}
      </WhyItMatters>
    </fieldset>
  );
}
