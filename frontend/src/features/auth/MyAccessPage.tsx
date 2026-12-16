import { useId, useState } from 'react';
import { StatusHeader } from '../../components/StatusHeader';
import { Link } from 'react-router';
import { ApiError, errorMessage, REAUTH_CANCELLED } from '../../api/client';
import { disableMfa, logoutEverywhere, retryAfter } from '../../api/auth';
import { Modal } from '../../components/Modal';
import { whenText } from '../../lib/countdown';
import { durationText } from '../../lib/countdown';
import { useMe } from '../../api/hooks';
import { ROLE_LABELS, useSession } from '../../session/SessionContext';
import { MfaSetup } from './MfaSetup';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
import { ChangePasswordForm } from './PasswordPages';
import { FormError, OtpInput, PasswordInput } from './parts';
import { useNotificationPreferences, useSaveNotificationPreferences, type EmailPreference } from '../../api/notifications';

function DisableMfaForm({ onDone, onCancel, onStale }: { onDone: () => void; onCancel: () => void; onStale: (message: string) => void }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const errorId = useId();
  const recId = useId();
  return (
    <form
      className="stack"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const clean = code.trim();
        if (!password || (recovery ? clean.replace(/[\s-]/g, '').length < 8 : !/^\d{6}$/.test(clean))) {
          setError(recovery ? t('Per disattivarlo servono la password e uno dei codici di recupero.') : t('Per disattivarlo servono la password e il codice a 6 cifre dell’app.'));
          return;
        }
        setBusy(true);
        setError('');
        try {
          await disableMfa(password, clean);
          onDone();
        } catch (err) {
          setPassword('');
          setCode('');
          const wait = retryAfter(err);
          if (wait) setError(t('Troppi tentativi: per proteggere l’account riprova tra {when}.', { when: wait < 90 ? tp('{count} secondo|{count} secondi', wait) : durationText(Math.ceil(wait / 60)) }));
          else if (err instanceof ApiError && err.code === 'INVALID_CURRENT_PASSWORD') setError(t('La password non è corretta.'));
          else if (err instanceof ApiError && err.code === 'INVALID_CODE')
            setError(recovery ? t('Il codice di recupero non è valido o è già stato usato.') : t('Il codice non è corretto: scrivi quello che vedi adesso nell’app.'));
          else if (err instanceof ApiError && err.code === 'MFA_REQUIRED') setError(t('Per il tuo ruolo il secondo fattore è obbligatorio: non si può disattivare.'));
          // Già spento (per esempio azzerato dall'amministratore): si aggiorna la pagina.
          else if (err instanceof ApiError && err.code === 'MFA_NOT_ENABLED') onStale(t('Il secondo fattore risulta già disattivato (forse l’ha azzerato l’amministratore).'));
          else setError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="small">{t('Senza secondo fattore basta la password per entrare: l’account è meno protetto.')}</p>
      <PasswordInput label={t('Password')} value={password} onChange={setPassword} autoComplete="current-password" invalid={!!error} />
      {recovery ? (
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
            aria-invalid={!!error || undefined}
            aria-describedby={error ? errorId : undefined}
          />
        </div>
      ) : (
        <OtpInput value={code} onChange={setCode} invalid={!!error} describedBy={error ? errorId : undefined} label={t('Codice a 6 cifre dell’app')} />
      )}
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
      <FormError id={errorId}>{error}</FormError>
      <div className="auth__row">
        <button type="submit" className="btn btn--danger-text" disabled={busy}>
          {busy ? t('Disattivazione…') : t('Disattiva il secondo fattore')}
        </button>
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          {t('Annulla')}
        </button>
      </div>
    </form>
  );
}

/**
 * «Esci da tutti i dispositivi» (auth-0.1.3): conferma, poi (se serve) «Conferma la tua identità», poi la chiamata.
 * Questo browser resta collegato con una sessione nuova, che si rilegge.
 */
function LogoutEverywhereDialog({ onDone, onClose }: { onDone: (closed: number | null) => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal title={t('Uscire da tutti gli altri dispositivi?')} onClose={onClose} busy={busy}>
      <p>
        {t('Chiudiamo subito le sessioni aperte su altri computer, telefoni o browser, e quei dispositivi non saranno più riconosciuti: lì servirà di nuovo password e, se attivo, il codice dell’app. Qui resti collegato.')}
      </p>
      <p className="small muted">{t('Usalo se hai lasciato l’account aperto su un computer che non è tuo o se pensi che qualcuno conosca la tua password (in quel caso cambiala anche).')}</p>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog__actions">
        <button
          type="button"
          className="btn btn--primary"
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={async () => {
            setBusy(true);
            setError('');
            try {
              onDone(await logoutEverywhere());
            } catch (err) {
              setError(
                err instanceof ApiError && err.code === REAUTH_CANCELLED
                  ? t('Non hai confermato la tua identità: non abbiamo chiuso nessuna sessione. Per farlo, premi di nuovo e scrivi la password.')
                  : errorMessage(err),
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? t('Sto chiudendo le sessioni…') : t('Esci dagli altri dispositivi')}
        </button>
        <button type="button" className="btn" onClick={onClose} disabled={busy}>
          {t('Annulla')}
        </button>
      </div>
    </Modal>
  );
}

/** «Il mio accesso»: chi sei, quando scade la sessione, password e secondo fattore. */
export function MyAccessPage() {
  const { account, mode, demoAvailable, refreshSession, signOut, endSession } = useSession();
  const [panel, setPanel] = useState<'none' | 'password' | 'mfa-on' | 'mfa-off'>('none');
  const [done, setDone] = useState('');
  const [everywhere, setEverywhere] = useState(false);
  const me = useMe();

  if (!account) {
    return (
      <>
        <StatusHeader
          title={t('Il mio accesso')}
          status={
            <>
              <strong>{t('Stai usando la modalità dimostrativa.')}</strong>{' '}
              {mode === 'auth'
                ? t('Password, secondo fattore e sessione si gestiscono quando entri con il tuo account.')
                : t('Su questo server l’accesso con e-mail e password non è ancora attivo: si entra con un utente demo.')}
            </>
          }
          actor={
            mode === 'auth' && demoAvailable
              ? { who: 'you', does: t('entrare con il tuo account, se vuoi gestire password e secondo fattore') }
              : { who: 'none', label: t('Niente da fare qui nella demo'), meanwhile: tx('trovi le tue cose da fare in <link>Le mie attività</link>.', { link: (c) => <Link to="/attivita">{c}</Link> }) }
          }
          action={
            mode === 'auth' && demoAvailable ? (
              <Link to="/accedi?next=%2Fil-mio-accesso" className="btn btn--outline-blue">
                {t('Accedi con il tuo account')}
              </Link>
            ) : undefined
          }
        />
      </>
    );
  }

  const u = account.user;
  // Dopo password e secondo fattore il server sostituisce la sessione (cookie nuovo, token anti-CSRF nuovo) e chiude le
  // altre: si rilegge. Se per qualunque motivo la sessione nuova non c'è, si torna all'accesso invece di restare a metà.
  const reread = async () => {
    const s = await refreshSession().catch(() => null);
    if (!s) endSession('expired');
    return s;
  };
  const finish = async (message: string) => {
    setPanel('none');
    if (await reread()) setDone(message);
  };
  const OTHERS = ` ${t('Per sicurezza abbiamo chiuso le sessioni aperte su altri computer o browser: lì bisognerà accedere di nuovo. Qui resti collegato.')}`;

  return (
    <>
      <StatusHeader
        title={t('Il mio accesso')}
        status={account.mfa.enabled ? t('Il tuo account è protetto da password e secondo fattore. Qui cambi la password e chiudi le sessioni rimaste aperte altrove.') : `${t('Il tuo account è protetto solo dalla password.')}${account.mfa.required ? ` ${t('Per il tuo ruolo il secondo fattore è obbligatorio.')}` : ''}`}
        actor={
          account.mfa.enabled
            ? { who: 'none', label: t('Niente da fare'), meanwhile: t('se hai lasciato l’account aperto su un altro computer, chiudi le altre sessioni qui sotto.') }
            : { who: 'you', does: t('attivare il secondo fattore: un codice dal telefono oltre alla password') }
        }
        action={account.mfa.enabled ? undefined : <a className="btn btn--primary btn--cta" href="#acc-mfa">{t('Vai al secondo fattore')}</a>}
      />
      {done && (
        <p className="notice" role="status">
          {done}
        </p>
      )}

      <section className="card access-card" aria-labelledby="acc-who">
        <h2 id="acc-who" className="card__title">
          {t('Chi sei')}
        </h2>
        <dl className="access-facts">
          <dt>{t('Nome')}</dt>
          <dd>{u.name}</dd>
          <dt>{t('E-mail')}</dt>
          <dd>{u.email}</dd>
          <dt>{t('Organizzazione')}</dt>
          <dd>{u.tenantName}</dd>
          <dt>{t('Ruoli')}</dt>
          <dd>{u.roles.map((r) => ROLE_LABELS[r] ?? r).join(', ') || '—'}</dd>
        </dl>
        {me.data?.emailConfirmed === false && me.data.strictAccessGovernance !== true && (
          <p className="small muted">{t('Indirizzo non ancora confermato. Serve solo se accendi la doppia conferma; in quel caso si conferma con un collegamento consegnato a te di persona.')}</p>
        )}
      </section>

      <section className="card access-card" aria-labelledby="acc-session">
        <h2 id="acc-session" className="card__title">
          {t('La sessione')}
        </h2>
        <p>
          {t('Se non usi la piattaforma per {idle} ti scolleghiamo da soli (prima ti avvisiamo). In ogni caso la sessione finisce alle {end}: poi si accede di nuovo.', {
            idle: durationText(account.idleTimeoutSeconds / 60),
            end: whenText(account.expiresAt).replace(/^le /, ''),
          })}
        </p>
        <div>
          <button type="button" className="btn" onClick={() => void signOut()}>
            {t('Esci')}
          </button>
        </div>
        <p className="small" style={{ marginBottom: 0 }}>
          {t('Hai lasciato l’account aperto altrove? Chiudi le sessioni su tutti gli altri computer e telefoni: qui resti collegato.')}
        </p>
        <div>
          <button
            type="button"
            className="btn btn--outline-blue"
            onClick={() => {
              setDone('');
              setEverywhere(true);
            }}
          >
            {t('Esci da tutti i dispositivi')}
          </button>
        </div>
      </section>
      {everywhere && (
        <LogoutEverywhereDialog
          onClose={() => setEverywhere(false)}
          onDone={(closed) => {
            setEverywhere(false);
            void finish(
              closed === null || closed > 0
                ? t('Fatto: {closed} su altri dispositivi e nessun dispositivo è più riconosciuto. Qui resti collegato.', {
                    closed: closed === null ? t('abbiamo chiuso le sessioni') : tp('abbiamo chiuso {count} sessione|abbiamo chiuso {count} sessioni', closed),
                  })
                : t('Fatto: non c’erano altre sessioni aperte, e nessun dispositivo è più riconosciuto. Qui resti collegato.'),
            );
          }}
        />
      )}

      <EmailPreferences />

      <section className="card access-card" aria-labelledby="acc-pw">
        <h2 id="acc-pw" className="card__title">
          {t('Password')}
        </h2>
        {panel === 'password' ? (
          <>
            <ChangePasswordForm onDone={() => finish(`${t('Password cambiata. La prossima volta entra con quella nuova.')}${OTHERS}`)} />
            <div>
              <button type="button" className="link-btn" onClick={() => setPanel('none')}>
                {t('Annulla')}
              </button>
            </div>
          </>
        ) : (
          <div>
            <button
              type="button"
              className="btn btn--outline-blue"
              onClick={() => {
                setDone('');
                setPanel('password');
              }}
            >
              {t('Cambia la password')}
            </button>
          </div>
        )}
      </section>

      <section className="card access-card" aria-labelledby="acc-mfa">
        <h2 id="acc-mfa" className="card__title">
          {t('Secondo fattore')}
        </h2>
        <p>
          {account.mfa.enabled ? (
            <>
              <strong className="status-on">{t('Attivo.')}</strong> {t('Per entrare servono la password e il codice dell’app sul telefono.')}
            </>
          ) : (
            <>
              <strong className="status-off">{t('Non attivo.')}</strong> {t('Con il secondo fattore, chi scopre la tua password non può comunque entrare.')}
            </>
          )}
          {account.mfa.required && ` ${t('Per il tuo ruolo è obbligatorio.')}`}
        </p>
        {panel === 'mfa-on' && (
          <MfaSetup
            // La sessione è ruotata con l'attivazione: si rilegge subito (nuovo token anti-CSRF), anche se l'utente
            // si ferma sulla pagina dei codici di recupero.
            onEnabled={() => void reread()}
            onFinished={() => void finish(`${t('Secondo fattore attivo: dal prossimo accesso ti chiederemo il codice dell’app.')}${OTHERS}`)}
            onCancel={() => setPanel('none')}
          />
        )}
        {panel === 'mfa-off' && <DisableMfaForm onDone={() => void finish(`${t('Secondo fattore disattivato.')}${OTHERS}`)} onStale={(m) => void finish(m)} onCancel={() => setPanel('none')} />}
        {panel !== 'mfa-on' && panel !== 'mfa-off' && (
          <div>
            {!account.mfa.enabled ? (
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => {
                  setDone('');
                  setPanel('mfa-on');
                }}
              >
                {t('Attiva il secondo fattore')}
              </button>
            ) : (
              !account.mfa.required && (
                <button
                  type="button"
                  className="btn btn--danger-text"
                  onClick={() => {
                    setDone('');
                    setPanel('mfa-off');
                  }}
                >
                  {t('Disattiva il secondo fattore')}
                </button>
              )
            )}
          </div>
        )}
      </section>
    </>
  );
}

const EMAIL_CHOICES: { key: EmailPreference; label: string }[] = [
  { key: 'urgent', label: t('Solo le cose urgenti (predefinito)') },
  { key: 'daily', label: t('Un riepilogo al giorno (le urgenti subito)') },
  { key: 'all', label: t('Tutto') },
  { key: 'none', label: t('Niente') },
];

/** auth-0.1.12: che cosa mandare per e-mail. Gli avvisi di sicurezza arrivano sempre. */
function EmailPreferences() {
  const prefs = useNotificationPreferences();
  const save = useSaveNotificationPreferences();
  const [saved, setSaved] = useState(false);
  const name = useId();
  if (prefs.isError || !prefs.data) return null;
  const p = prefs.data;
  return (
    <section className="card access-card" aria-labelledby="acc-email">
      <h2 id="acc-email" className="card__title">
        {t('Avvisi per e-mail')}
      </h2>
      {!p.emailEnabled && (
        <p className="small muted" style={{ margin: 0 }}>
          {t('Per ora la piattaforma non manda e-mail: la scelta vale da quando l’invio sarà acceso. Gli avvisi li trovi comunque nella campanella.')}
        </p>
      )}
      <fieldset className="choice-list" disabled={save.isPending}>
        <legend className="field__label">{t('Mandami per e-mail')}</legend>
        {EMAIL_CHOICES.map((c) => (
          <label key={c.key} className="choice">
            <input
              type="radio"
              name={name}
              checked={p.email === c.key}
              onChange={() => {
                setSaved(false);
                save.mutate(c.key, { onSuccess: () => setSaved(true) });
              }}
            />
            <span>{c.label}</span>
          </label>
        ))}
      </fieldset>
      <p className="small muted" style={{ margin: 0 }}>{t('Gli avvisi di sicurezza (accessi, nomine e ruoli, registro) arrivano sempre, anche con «Niente».')}</p>
      {save.isError && <FormError>{errorMessage(save.error)}</FormError>}
      {saved && (
        <p className="small" role="status" style={{ margin: 0 }}>
          {t('Scelta salvata.')}
        </p>
      )}
    </section>
  );
}
