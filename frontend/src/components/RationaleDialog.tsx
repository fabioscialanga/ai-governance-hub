import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Modal } from './Modal';
import { t } from '../i18n';

export const MIN_RATIONALE = 10;

interface RationaleDialogProps {
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  /** Campi aggiuntivi (es. le condizioni) resi prima della motivazione. */
  children?: ReactNode;
  /** Validazione dei campi aggiuntivi: restituisce un messaggio se non validi. */
  validateExtra?: () => string | null;
  initialRationale?: string;
  /** Messaggio d'errore dal server, mostrato dentro il dialogo. */
  serverError?: ReactNode;
  pending?: boolean;
  danger?: boolean;
  /** Lunghezza minima della motivazione (default 10; la riapertura delle proposte ne chiede 20). */
  minLength?: number;
  /**
   * UX-08: riepilogo prima dell'invio (progetto, periodo, esito, motivazione, conseguenza). Se c'è, il primo pulsante
   * porta al riepilogo e la scelta parte solo da lì; «Torna e modifica» riporta al testo, che resta com'era.
   */
  summary?: (rationale: string) => { label: string; value: ReactNode }[];
  onSubmit: (rationale: string) => void;
  onClose: () => void;
}

/**
 * Richiesta di motivazione obbligatoria prima di ogni azione che modifica la governance.
 * La motivazione viene scritta nel registro delle decisioni dal backend.
 */
export function RationaleDialog({
  title,
  description,
  confirmLabel,
  children,
  validateExtra,
  initialRationale = '',
  serverError,
  pending = false,
  danger = false,
  minLength = MIN_RATIONALE,
  summary,
  onSubmit,
  onClose,
}: RationaleDialogProps) {
  const [reviewing, setReviewing] = useState(false);
  // un doppio clic manda una sola richiesta: il blocco si toglie solo quando la richiesta è finita (errore compreso)
  const sent = useRef(false);
  useEffect(() => {
    if (!pending) sent.current = false;
  }, [pending]);
  const send = (text: string) => {
    if (sent.current || pending) return;
    sent.current = true;
    onSubmit(text);
  };
  const fieldId = useId();
  const hintId = useId();
  const errorId = useId();
  const [rationale, setRationale] = useState(initialRationale);
  const [error, setError] = useState<string | null>(null);
  const [extraErrorMsg, setExtraError] = useState<string | null>(null);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const extraError = validateExtra?.() ?? null;
    const trimmed = rationale.trim();
    if (!trimmed) {
      setExtraError(extraError);
      setError(t('La motivazione è obbligatoria.'));
      return;
    }
    if (trimmed.length < minLength) {
      setExtraError(extraError);
      setError(t('Scrivi almeno {min} caratteri: la motivazione resta nel registro.', { min: minLength }));
      return;
    }
    setError(null);
    setExtraError(extraError);
    if (extraError) return;
    if (summary && !reviewing) {
      setReviewing(true);
      return;
    }
    send(trimmed);
  }

  if (summary && reviewing) {
    return (
      <Modal title={title} description={t('Controlla il riepilogo: la scelta viene registrata solo quando confermi.')} onClose={onClose} busy={pending}>
        <form onSubmit={handleSubmit} noValidate className="rationale-review">
          <dl className="rationale-review__list" aria-label={t('Riepilogo')}>
            {summary(rationale.trim()).map((r) => (
              <div key={r.label} className="rationale-review__row">
                <dt>{r.label}</dt>
                <dd>{r.value}</dd>
              </div>
            ))}
          </dl>
          {serverError && (
            <div className="notice notice--warn" role="alert">
              {serverError}
            </div>
          )}
          <div className="dialog__actions">
            <button type="button" className="btn" onClick={() => setReviewing(false)} disabled={pending}>
              {t('Torna e modifica')}
            </button>
            <button type="submit" className={danger ? 'btn btn--danger-text' : 'btn btn--primary'} aria-disabled={pending ? 'true' : undefined} disabled={pending}>
              {pending ? t('Invio in corso…') : confirmLabel}
            </button>
          </div>
        </form>
      </Modal>
    );
  }

  return (
    <Modal title={title} description={description} onClose={onClose} busy={pending}>
      <form onSubmit={handleSubmit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {children}
        {extraErrorMsg && (
          <span className="field__error" role="alert">
            {extraErrorMsg}
          </span>
        )}
        <div className="field">
          <label htmlFor={fieldId} className="field__label">
            {t('Motivazione (obbligatoria)')}
          </label>
          <span id={hintId} className="field__hint">
            {t("Viene registrata con il tuo nome, la data e l'esito nella storia, che non si può modificare né cancellare.")}
          </span>
          <textarea
            id={fieldId}
            className="textarea"
            value={rationale}
            onChange={(e) => setRationale(e.target.value)}
            aria-invalid={error ? 'true' : 'false'}
            aria-describedby={`${hintId}${error ? ` ${errorId}` : ''}`}
            required
          />
          {error && (
            <span id={errorId} className="field__error" role="alert">
              {error}
            </span>
          )}
        </div>
        {serverError && (
          <div className="notice notice--warn" role="alert">
            {serverError}
          </div>
        )}
        <div className="dialog__actions">
          <button type="button" className="btn" onClick={onClose} disabled={pending}>
            {t('Annulla')}
          </button>
          <button
            type="submit"
            className={danger ? 'btn btn--danger-text' : 'btn btn--primary'}
            aria-disabled={pending ? 'true' : undefined}
            disabled={pending}
          >
            {pending ? t('Invio in corso…') : summary ? t('Rileggi prima di registrare') : confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}
