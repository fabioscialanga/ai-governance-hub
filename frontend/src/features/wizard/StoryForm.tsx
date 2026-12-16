import { WhyItMatters } from '../../components/WhyItMatters';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useDictation } from './useDictation';
import { t } from '../../i18n';

export const STORY_EXAMPLES: { short: string; label: string; text: string }[] = [
  {
    short: t('Riunioni'),
    label: t('Un assistente che riassume le riunioni'),
    text: t('Vorremmo un assistente che ascolta le riunioni interne del team e scrive un riassunto con le decisioni prese e le cose da fare. Lo useremmo solo noi, con un servizio di un fornitore.'),
  },
  {
    short: t('Selezione CV'),
    label: t('Un programma che legge i CV'),
    text: t('Ci serve un programma che legga i CV che arrivano dal sito e ci dica quali sono più adatti per i posti in magazzino. Lo vende un’azienda che ci ha fatto una demo.'),
  },
  {
    short: t('Previsione ordini'),
    label: t('Uno strumento che prevede gli ordini'),
    text: t('Vorremmo uno strumento che, partendo dagli ordini degli ultimi anni, preveda quanti prodotti ordineranno i negozi nel prossimo mese, per pianificare il magazzino.'),
  },
];

export const MAX_STORY = 10_000;

/**
 * Il racconto libero: due o tre frasi bastano. Nessuna regola lo legge: lo legge Compliance prima di confermare.
 */
/** Riscrittura che toglie molto: testo dimezzato o più di un terzo delle parole di prima sparite. */
function bigRewrite(before: string, after: string): boolean {
  if (!after.trim() || before.trim() === after.trim()) return false;
  if (after.trim().length < before.trim().length / 2) return true;
  const words = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3));
  const prev = words(before);
  const now = words(after);
  const gone = [...prev].filter((w) => !now.has(w)).length;
  return prev.size > 0 && gone / prev.size > 1 / 3;
}

export function StoryForm({
  initialTitle = '',
  initialText = '',
  previousText = null,
  askTitle = true,
  submitLabel,
  pending,
  error,
  onSubmit,
  secondary,
  autoFocus = true,
}: {
  initialTitle?: string;
  initialText?: string;
  /** 0.8.5: stesura già salvata; se la nuova toglie molto, una riga neutra dice che le stesure restano a Compliance */
  previousText?: string | null;
  askTitle?: boolean;
  submitLabel: string;
  pending: boolean;
  error: ReactNode;
  onSubmit: (v: { title: string; text: string }) => void;
  secondary?: ReactNode;
  autoFocus?: boolean;
}) {
  const ids = { title: useId(), text: useId(), hint: useId(), err: useId(), titleErr: useId(), count: useId(), dictNote: useId() };
  const [title, setTitle] = useState(initialTitle);
  const [text, setText] = useState(initialText);
  const [errors, setErrors] = useState<{ title?: string; text?: string }>({});
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [replacing, setReplacing] = useState<(typeof STORY_EXAMPLES)[number] | null>(null);
  function applyExample(ex: (typeof STORY_EXAMPLES)[number]) {
    setReplacing(null);
    setText(ex.text);
    if (askTitle && !title) setTitle(ex.label.replace(/^(Un|Uno|Una|An|A) /, '').replace(/^./, (c) => c.toUpperCase()));
    textRef.current?.focus();
  }
  // Dettatura: ogni frase riconosciuta si aggiunge in fondo al racconto, che resta modificabile.
  const dictation = useDictation((spoken) => {
    if (!spoken) return;
    setText((prev) => {
      const base = prev.trimEnd();
      const piece = spoken.charAt(0).toUpperCase() + spoken.slice(1) + (/[.!?…]$/.test(spoken) ? "" : ".");
      return (base ? base + " " + piece : piece).slice(0, MAX_STORY);
    });
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const next: typeof errors = {};
    if (askTitle && !title.trim()) next.title = t('Dai un nome al progetto: bastano poche parole.');
    if (!text.trim()) next.text = t('Scrivi almeno una frase: che cosa vorreste fare e per chi.');
    setErrors(next);
    if (next.title || next.text) {
      document.getElementById(next.title ? ids.title : ids.text)?.focus();
      return;
    }
    onSubmit({ title: title.trim(), text: text.trim() });
  }

  return (
    <form className="wz-story" onSubmit={submit} noValidate>
      {import.meta.env.VITE_API_MOCK === 'true' && (
        <p className="notice" role="note">{t('In questa demo le risposte sono di esempio: non analizzano davvero il tuo testo. L’assistente vero si accende installando la piattaforma con la propria chiave.')}</p>
      )}
      <div className="field">
        <label htmlFor={ids.text} className="field__label">
          {t('Raccontaci il progetto con parole tue')}
        </label>
        <span id={ids.hint} className="field__hint">
          {t('Che cosa vorreste fare, per chi, e chi fornisce il programma: due o tre frasi bastano. Non scrivere nomi di persone né dati sulla salute.')}
        </span>
        <textarea
          id={ids.text}
          ref={textRef}
          className="textarea wz-story__text"
          value={text}
          maxLength={MAX_STORY}
          autoFocus={autoFocus}
          aria-invalid={errors.text ? 'true' : 'false'}
          aria-describedby={[ids.hint, errors.text ? ids.err : '', ids.count].filter(Boolean).join(' ')}
          onChange={(e) => setText(e.target.value)}
        />
        {dictation.supported && (
          <div className="wz-dictate">
            <button
              type="button"
              className={`btn btn--sm wz-dictate__btn${dictation.listening ? " is-on" : ""}`}
              aria-pressed={dictation.listening}
              aria-describedby={ids.dictNote}
              onClick={dictation.listening ? dictation.stop : dictation.start}
            >
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3.5a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0v-5a3 3 0 0 1 3-3ZM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
              </svg>
              {dictation.listening ? t('Ferma la dettatura') : t('Detta a voce')}
            </button>
            {/* UX-23: l'avviso sta accanto al microfono, prima di attivarlo; la spiegazione estesa resta qui sotto */}
            <span id={ids.dictNote} className="wz-dictate__note">{t('La dettatura può usare un servizio esterno. Evita nomi e dati sanitari.')}</span>
            <span className="wz-dictate__status" role="status">
              {dictation.listening ? (dictation.interim ? t('Sto scrivendo: «{text}»', { text: dictation.interim }) : t('Ti ascolto: parla pure, scrivo io.')) : ''}
            </span>
            {dictation.error && (
              <span className="field__error" role="alert">
                {dictation.error}
              </span>
            )}
          </div>
        )}
        <WhyItMatters
          label={t('Perché niente nomi né dati sulla salute')}
          why={t('Per capire il progetto non servono: bastano i ruoli (per esempio «i candidati», «i clienti»). Email, telefoni, IBAN e codici fiscali vengono oscurati prima dell’invio all’assistente, ma è una riduzione del rischio, non una garanzia.')}
          example={t('Invece di «il CV di Mario Rossi» scrivi «i CV dei candidati».')}
        >
          {dictation.supported && <p>{t('Se detti a voce, la voce viene trascritta dal servizio di riconoscimento del browser, che la invia al suo fornitore: valgono le stesse cautele. Poi rileggi e correggi.')}</p>}
        </WhyItMatters>
        {previousText && bigRewrite(previousText, text) && (
          <span className="field__hint wz-story__rewrite" role="note">
            {t('Puoi riscrivere quanto vuoi. Le stesure precedenti restano comunque visibili a Compliance, che le confronta con questa.')}
          </span>
        )}
        <span id={ids.count} className="wz-story__count">
          {text.length > MAX_STORY * 0.9 ? t('{n} su {max} caratteri', { n: text.length, max: MAX_STORY }) : ''}
        </span>
        {errors.text && (
          <span id={ids.err} className="field__error" role="alert">
            {errors.text}
          </span>
        )}
      </div>
      {/* UX-22: esempi sempre a portata; se c'è già un testo, prima di sostituirlo si chiede */}
      <div className="wz-examples">
        <span className="small muted">{t('Non sai da dove partire? Prova con un esempio e modificalo:')}</span>
        <ul>
          {STORY_EXAMPLES.map((ex) => (
            <li key={ex.label}>
              <button type="button" className="wz-chip" title={ex.label} onClick={() => (text.trim() && text !== ex.text ? setReplacing(ex) : applyExample(ex))}>
                {ex.short}
                <span className="sr-only">: {ex.label}</span>
              </button>
            </li>
          ))}
        </ul>
        {replacing && (
          <div className="notice wz-examples__confirm" role="alertdialog" aria-label={t('Sostituire il testo?')}>
            <p className="wz-examples__q">{t('Vuoi sostituire il testo che hai scritto con l’esempio «{name}»? Il tuo testo andrà perso.', { name: replacing.short })}</p>
            <div className="wz-examples__confirm-actions">
              <button type="button" className="btn btn--sm btn--primary" onClick={() => applyExample(replacing)}>{t('Sì, usa l’esempio')}</button>
              <button type="button" className="btn btn--sm" onClick={() => setReplacing(null)}>{t('No, tieni il mio testo')}</button>
            </div>
          </div>
        )}
        <span className="small muted">{t('Gli esempi sono dati dimostrativi: adattali al tuo progetto.')}</span>
      </div>
      {askTitle && (
        <div className="field">
          <label htmlFor={ids.title} className="field__label">
            {t('Come chiamate il progetto?')}
          </label>
          <input
            id={ids.title}
            className="input"
            value={title}
            maxLength={200}
            placeholder={t('Es. Sintesi delle riunioni')}
            autoComplete="off"
            aria-invalid={errors.title ? 'true' : 'false'}
            aria-describedby={errors.title ? ids.titleErr : undefined}
            onChange={(e) => setTitle(e.target.value)}
          />
          {errors.title && (
            <span id={ids.titleErr} className="field__error" role="alert">
              {errors.title}
            </span>
          )}
        </div>
      )}
      {error && (
        <div className="notice notice--warn" role="alert">
          {error}
        </div>
      )}
      <div className="wz-card__actions">
        <div className="wz-card__secondary">{secondary}</div>
        <button type="submit" className="btn btn--primary btn--cta" disabled={pending}>
          {pending ? t('Salvataggio…') : submitLabel}
        </button>
      </div>
    </form>
  );
}
