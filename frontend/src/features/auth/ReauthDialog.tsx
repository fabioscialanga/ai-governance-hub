import { useId, useRef, useState } from 'react';
import { ApiError, errorMessage } from '../../api/client';
import { reauthenticate, retryAfter } from '../../api/auth';
import { Modal } from '../../components/Modal';
import { durationText } from '../../lib/countdown';
import { FormError, OtpInput, PasswordInput } from './parts';
import { t, tp } from '../../i18n';

/**
 * «Conferma la tua identità» (auth-0.1.3): si apre sopra la pagina quando un'azione forte chiede un'autenticazione
 * recente. Quello che l'utente aveva compilato sotto resta com'è; dopo la conferma l'azione riparte da sola.
 * - `withCode`: il secondo fattore è attivo, quindi serve anche il codice (o un codice di recupero).
 * - `onConfirmed(recentAuthUntil)`: conferma riuscita; `onCancel`: l'azione non parte;
 * - `onSessionLost`: la sessione è scaduta nel frattempo (401).
 * - `title` / `description`: per i casi con un motivo proprio (auth-0.1.13: conferma delle nomine con il codice).
 * - `appCodeOnly`: niente codici di recupero (non valgono per confermare le nomine).
 */
export function ReauthDialog({
  withCode: withCodeInitially,
  onConfirmed,
  onCancel,
  onSessionLost,
  title = t('Conferma la tua identità'),
  description,
  appCodeOnly = false,
}: {
  title?: string;
  description?: string;
  appCodeOnly?: boolean;
  withCode: boolean;
  onConfirmed: (recentAuthUntil: string | null) => void;
  onCancel: () => void;
  onSessionLost: () => void;
}) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  // il server può chiedere il codice anche se la sessione letta prima non lo diceva (VALIDATION_ERROR su `code`)
  const [withCode, setWithCode] = useState(withCodeInitially);
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const errorId = useId();
  const recId = useId();

  async function submit() {
    if (sending.current) return;
    const clean = code.trim();
    if (!password) {
      setError(t('Scrivi la tua password.'));
      return;
    }
    if (withCode && (recovery ? clean.replace(/[\s-]/g, '').length < 8 : !/^\d{6}$/.test(clean))) {
      setError(recovery ? t('Scrivi anche uno dei codici di recupero.') : t('Scrivi anche il codice a 6 cifre che vedi adesso nell’app.'));
      return;
    }
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      const until = await reauthenticate(password, withCode ? clean : undefined);
      onConfirmed(until);
    } catch (err) {
      const wait = retryAfter(err);
      if (wait) {
        setPassword('');
        setCode('');
        setError(t('Troppi tentativi: per proteggere l’account riprova tra {when}.', { when: wait < 90 ? tp('{count} secondo|{count} secondi', wait) : durationText(Math.ceil(wait / 60)) }));
      } else if (err instanceof ApiError && err.status === 401) {
        onSessionLost();
      } else if (err instanceof ApiError && err.code === 'INVALID_CURRENT_PASSWORD') {
        setPassword('');
        setError(t('La password non è corretta: riprova.'));
      } else if (err instanceof ApiError && err.code === 'INVALID_CODE') {
        setCode('');
        setError(recovery ? t('Il codice di recupero non è valido o è già stato usato.') : t('Il codice non è corretto: scrivi quello che vedi adesso nell’app.'));
      } else if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && isCodeIssue(err)) {
        setWithCode(true);
        setError(t('Per il tuo account serve anche il codice a 6 cifre dell’app.'));
      } else {
        setError(errorMessage(err));
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal
      title={title}
      onClose={onCancel}
      busy={busy}
      description={
        description ??
        (withCode
          ? t('Per questa azione chiediamo di nuovo la password e il codice dell’app. Dopo la conferma l’azione parte da sola e per 5 minuti non te li chiediamo più. Quello che hai scritto resta com’è.')
          : t('Per questa azione chiediamo di nuovo la tua password. Dopo la conferma l’azione parte da sola e per 5 minuti non te la chiediamo più. Quello che hai scritto resta com’è.'))
      }
    >
      <form
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          // il modulo è dentro un portale: l'invio non deve arrivare ai moduli della pagina sotto
          e.stopPropagation();
          void submit();
        }}
      >
        <PasswordInput label={t('La tua password')} value={password} onChange={setPassword} autoComplete="current-password" invalid={!!error && !password} describedBy={error ? errorId : undefined} />
        {withCode &&
          (recovery ? (
            <div className="field">
              <label htmlFor={recId} className="field__label">
                {t('Codice di recupero')}
              </label>
              <input
                id={recId}
                className="input otp otp--recovery"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                aria-describedby={error ? errorId : undefined}
              />
            </div>
          ) : (
            <OtpInput value={code} onChange={setCode} describedBy={error ? errorId : undefined} label={t('Codice a 6 cifre dell’app')} disabled={busy} />
          ))}
        {withCode && !appCodeOnly && (
          <p className="auth__links">
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setRecovery((v) => !v);
                setCode('');
                setError('');
              }}
            >
              {recovery ? t('Usa il codice dell’app') : t('Non hai il telefono? Usa un codice di recupero')}
            </button>
          </p>
        )}
        <FormError id={errorId}>{error}</FormError>
        <div className="dialog__actions">
          <button type="submit" className="btn btn--primary" disabled={busy} aria-busy={busy || undefined}>
            {busy ? t('Sto verificando…') : t('Conferma e continua')}
          </button>
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            {t('Annulla')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function isCodeIssue(err: ApiError) {
  const issues = err.details.issues;
  return Array.isArray(issues) && issues.some((i) => typeof i === 'object' && i !== null && (i as { path?: unknown }).path === 'code');
}
