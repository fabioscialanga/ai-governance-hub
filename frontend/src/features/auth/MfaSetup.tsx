import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, errorMessage } from '../../api/client';
import { enableMfa, isOtpauthUri, retryAfter, setupMfa } from '../../api/auth';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
import { CopyButton, FormError, OtpInput, PasswordInput, QrCode } from './parts';

/** Chiave in gruppi di 4 caratteri: più facile da ricopiare a mano. */
function grouped(secret: string) {
  return secret.replace(/\s/g, '').replace(/(.{4})/g, '$1 ').trim();
}

function setupError(err: unknown) {
  if (err instanceof ApiError) {
    if (err.code === 'INVALID_CURRENT_PASSWORD') return t('La password non è corretta: il codice non è stato controllato. Riscrivi la password e il codice che vedi adesso.');
    if (err.code === 'VALIDATION_ERROR' && JSON.stringify(err.details).includes('currentPassword')) return t('Scrivi la tua password attuale.');
    if (err.code === 'INVALID_CODE') return t('Il codice non è corretto. Controlla che l’ora del telefono sia giusta e scrivi il codice che vedi adesso.');
    if (err.code === 'CHALLENGE_EXPIRED') return t('È passato troppo tempo: torna all’accesso e inserisci di nuovo e-mail e password.');
    if (err.code === 'MFA_SETUP_MISSING') return t('La chiave mostrata è scaduta (vale 30 minuti): annulla e ricomincia l’attivazione per averne una nuova.');
    if (err.code === 'MFA_ALREADY_ENABLED') return t('Il secondo fattore è già attivo su questo account.');
    if (err.status === 429) { const w = retryAfter(err) ?? 60; return t('Troppi codici sbagliati: per sicurezza aspetta {when}, poi scrivi il codice che vedi in quel momento nell’app.', { when: w >= 90 ? tp('{count} minuto|{count} minuti', Math.ceil(w / 60)) : tp('{count} secondo|{count} secondi', w) }); }
  }
  return errorMessage(err);
}

/**
 * Attivazione del secondo fattore: codice QR (o chiave da copiare), verifica con un codice,
 * poi i codici di recupero mostrati una sola volta.
 * Con `challengeId` è il passo obbligato dell'accesso; senza, si attiva da «Il mio accesso».
 */
export function MfaSetup({
  challengeId,
  onEnabled,
  onFinished,
  onCancel,
}: {
  challengeId?: string;
  /** Subito dopo l'attivazione (il server ha già ruotato o aperto la sessione), prima che l'utente salvi i codici. */
  onEnabled?: () => void;
  onFinished: () => void;
  onCancel?: () => void;
}) {
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [code, setCode] = useState('');
  // Dalla sessione («Il mio accesso») il server chiede anche la password attuale (auth-0.1.2).
  const [password, setPassword] = useState('');
  const needsPassword = !challengeId;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const errorId = useId();
  const keyId = useId();
  const codesTitle = useRef<HTMLHeadingElement>(null);
  const started = useRef(false);

  useEffect(() => {
    // Una sola richiesta anche con StrictMode: ogni chiamata genera una chiave nuova.
    if (started.current) return;
    started.current = true;
    setupMfa(challengeId).then(setSetup, setLoadError);
  }, [challengeId]);

  useEffect(() => {
    if (codes) codesTitle.current?.focus();
  }, [codes]);

  async function verify(value = code) {
    if (busy) return;
    if (needsPassword && !password) {
      setError(t('Scrivi la tua password attuale, poi il codice a 6 cifre.'));
      return;
    }
    if (!/^\d{6}$/.test(value)) {
      setError(t('Scrivi le 6 cifre che vedi nell’app.'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      setCodes(await enableMfa(value, challengeId, needsPassword ? password : undefined));
      setPassword('');
      onEnabled?.();
    } catch (err) {
      setError(setupError(err));
      setCode('');
      if (err instanceof ApiError && (err.code === 'INVALID_CURRENT_PASSWORD' || err.status === 400)) setPassword('');
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div className="stack">
        <FormError>{setupError(loadError)}</FormError>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            {t('Indietro')}
          </button>
        )}
      </div>
    );
  }
  if (!setup) return <p role="status">{t('Preparazione della chiave…')}</p>;

  if (codes) {
    const text = codes.join('\n');
    return (
      <div className="stack">
        <h2 className="auth__step-title" tabIndex={-1} ref={codesTitle}>
          {t('Secondo fattore attivo: salva i codici di recupero')}
        </h2>
        <p>
          {tx('Se perdi il telefono, ognuno di questi codici ti fa entrare <b>una volta sola</b>. Li vedi solo adesso: copiali o scaricali e conservali in un posto sicuro (non nella stessa e-mail della password).', { b: (c) => <strong>{c}</strong> })}
        </p>
        <ul className="recovery" aria-label={t('Codici di recupero')}>
          {codes.map((c) => (
            <li key={c}>
              <code>{c}</code>
            </li>
          ))}
        </ul>
        <div className="auth__row">
          <CopyButton text={text} label={t('Copia i codici')} />
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => {
              const url = URL.createObjectURL(new Blob([`AI Governance Hub - ${t('codici di recupero')}\n\n${text}\n`], { type: 'text/plain' }));
              const a = document.createElement('a');
              a.href = url;
              a.download = `${t('codici-di-recupero')}.txt`;
              document.body.appendChild(a);
              a.click();
              a.remove();
              window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}
          >
            {t('Scarica')}
          </button>
        </div>
        <label className="check">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
          {t('Li ho salvati in un posto sicuro')}
        </label>
        <button type="button" className="btn btn--primary btn--lg" disabled={!saved} onClick={onFinished}>
          {t('Continua')}
        </button>
      </div>
    );
  }

  const validUri = isOtpauthUri(setup.otpauthUri);
  return (
    <form
      className="stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void verify();
      }}
    >
      <ol className="auth__steps">
        <li>
          {t('Apri un’app di autenticazione sul telefono (per esempio Google Authenticator, Microsoft Authenticator o FreeOTP) e scegli «Aggiungi account».')}
        </li>
        <li>{t('Inquadra il codice QR. Se non puoi, scrivi la chiave qui sotto.')}</li>
        <li>{needsPassword ? t('Scrivi la tua password e il codice a 6 cifre che l’app ti mostra.') : t('Scrivi il codice a 6 cifre che l’app ti mostra.')}</li>
      </ol>
      <div className="mfa-key">
        {validUri && <QrCode value={setup.otpauthUri} />}
        <div className="mfa-key__text">
          <span id={keyId} className="field__label">
            {t('Chiave da scrivere a mano')}
          </span>
          <code className="mfa-key__secret" aria-describedby={keyId}>
            {grouped(setup.secret)}
          </code>
          <CopyButton text={setup.secret} label={t('Copia la chiave')} />
        </div>
      </div>
      {needsPassword && (
        <div className="stack">
          <PasswordInput label={t('La tua password attuale')} value={password} onChange={setPassword} autoComplete="current-password" invalid={!!error && !password} />
          <p className="small muted" style={{ margin: 0 }}>
            {t('Te la chiediamo per sicurezza: così nessuno può cambiare la protezione del tuo account da un computer lasciato acceso.')}
          </p>
        </div>
      )}
      {/* Si invia da solo a codice completo solo se non manca la password. */}
      <OtpInput value={code} onChange={setCode} onComplete={(c) => (!needsPassword || password) && void verify(c)} invalid={!!error} describedBy={error ? errorId : undefined} disabled={busy} />
      <FormError id={errorId}>{error}</FormError>
      <div className="auth__row">
        <button type="submit" className="btn btn--primary btn--lg" disabled={busy}>
          {busy ? t('Verifica…') : t('Verifica e attiva')}
        </button>
        {onCancel && (
          <button type="button" className="btn btn--lg" onClick={onCancel} disabled={busy}>
            {t('Annulla')}
          </button>
        )}
      </div>
    </form>
  );
}
