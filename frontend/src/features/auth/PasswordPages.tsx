import { useEffect, useId, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ApiError, errorMessage } from '../../api/client';
import { changePassword, DEFAULT_MAX_LENGTH, DEFAULT_MIN_LENGTH, fetchToken, forgotPassword, resetPassword, retryAfter, safeNext, weakPasswordText } from '../../api/auth';
import { Loading } from '../../components/States';
import { whenText } from '../../lib/countdown';
import { useSession } from '../../session/SessionContext';
import { t, tp } from '../../i18n';
import { tx } from '../../i18n/rich';
import { AuthLayout, BackToSignIn, FormError, IconField, NewPasswordFields, newPasswordProblem, PasswordInput } from './parts';

/* ---------- /password/dimenticata ---------- */

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const id = useId();
  const errorId = useId();
  const doneRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (sent) doneRef.current?.focus();
  }, [sent]);

  if (sent) {
    return (
      <AuthLayout stepKey="sent" eyebrow={t('Fatto')} title={t('Richiesta registrata')}>
        <p ref={doneRef} tabIndex={-1} role="status" className="notice">
          {t('Se l’indirizzo è registrato riceverai un’e-mail: un collegamento per scegliere la nuova password, oppure la conferma della richiesta.')}
        </p>
        <p className="small muted">{t('Il collegamento vale 30 minuti e si usa una volta sola. Non è arrivato niente? Avvisa l’amministratore della tua organizzazione.')}</p>
        <BackToSignIn />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout stepKey="forgot" eyebrow={t('Nessun problema')} title={t('Password dimenticata')} lead={t('Scrivi l’e-mail di lavoro: ti arriva un collegamento per sceglierne una nuova, oppure la richiesta va all’amministratore della tua organizzazione.')}>
      <form
        className="stack"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
            setError(t('Scrivi un indirizzo e-mail completo, per esempio nome.cognome@ente.it.'));
            return;
          }
          setBusy(true);
          setError('');
          try {
            await forgotPassword(email.trim());
            setSent(true);
          } catch (err) {
            const wait = retryAfter(err);
            setError(wait ? t('Troppe richieste: riprova tra {n} minuti.', { n: Math.ceil(wait / 60) }) : errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="field">
          <label htmlFor={id} className="field__label">
            {t('E-mail di lavoro')}
          </label>
          <IconField icon="mail">
            <input
              id={id}
              className="input"
              type="email"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={!!error || undefined}
              aria-describedby={error ? errorId : undefined}
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus
            />
          </IconField>
        </div>
        <FormError id={errorId}>{error}</FormError>
        <button type="submit" className="btn btn--primary btn--lg auth__submit" disabled={busy}>
          {busy ? t('Invio…') : t('Chiedi una nuova password')}
        </button>
      </form>
      <BackToSignIn />
    </AuthLayout>
  );
}

/* ---------- /password/imposta/:token (invito e reimpostazione) ---------- */

export function SetPasswordPage() {
  const { token = '' } = useParams();
  const { config, mode } = useSession();
  const minLength = config?.passwordPolicy.minLength ?? DEFAULT_MIN_LENGTH;
  const maxLength = config?.passwordPolicy.maxLength ?? DEFAULT_MAX_LENGTH;
  const navigate = useNavigate();
  const info = useQuery({ queryKey: ['auth-token', token], queryFn: ({ signal }) => fetchToken(token, signal), retry: false, staleTime: Infinity, gcTime: 0, enabled: mode === 'auth' });
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  // auth-0.1.18: codice di attivazione (l'altra metà del collegamento), quando il collegamento lo chiede
  const [code, setCode] = useState('');
  const [locked, setLocked] = useState(false);
  const errorId = useId();
  const emailId = useId();
  const codeId = useId();

  if (mode === 'legacy') return <Navigate to="/" replace />;
  if (mode === 'loading' || info.isPending) {
    return (
      <AuthLayout title={t('Scegli la password')}>
        <Loading lines={3} label={t('Verifica del collegamento…')} />
      </AuthLayout>
    );
  }
  if (info.isError) {
    const err = info.error;
    const expired = err instanceof ApiError && (err.status === 410 || err.code === 'TOKEN_EXPIRED');
    const purpose = err instanceof ApiError ? err.details.purpose : undefined;
    return (
      <AuthLayout eyebrow={t('Collegamento')} title={expired ? t('Il collegamento è scaduto') : t('Collegamento non valido')}>
        <div role="alert" className="notice notice--warn">
          {expired
            ? t('Per sicurezza i collegamenti valgono solo per poco tempo, e questo non è più valido.')
            : t('Il collegamento non è valido: forse è incompleto (controlla di averlo copiato tutto) o è già stato usato.')}
        </div>
        <h2 className="auth__step-title">{t('Che cosa fare')}</h2>
        <ul className="auth__todo">
          {purpose !== 'reset' && <li>{tx('Se è un <b>invito</b>: chiedi all’amministratore della tua organizzazione di mandartene uno nuovo.', { b: (c) => <strong>{c}</strong> })}</li>}
          {purpose !== 'invite' && (
            <li>
              {tx('Se volevi <b>reimpostare la password</b>: <link>chiedi di nuovo</link> oppure rivolgiti all’amministratore della tua organizzazione, che può generarti un nuovo collegamento.', { b: (c) => <strong>{c}</strong>, link: (c) => <Link to="/password/dimenticata">{c}</Link> })}
            </li>
          )}
          <li>
            {tx('Se hai già scelto la password: <link>vai all’accesso</link>.', { link: (c) => <Link to="/accedi">{c}</Link> })}
          </li>
        </ul>
      </AuthLayout>
    );
  }

  const tok = info.data;
  const invite = tok.purpose === 'invite';
  const needsCode = !!tok.activationCode?.required;

  // auth-0.1.18: al quinto codice sbagliato il collegamento si annulla (409 ACTIVATION_CODE_LOCKED)
  if (locked) {
    return (
      <AuthLayout eyebrow={t('Collegamento')} title={t('Collegamento annullato')}>
        <div role="alert" className="notice notice--warn">
          {t('Il codice di attivazione è stato sbagliato troppe volte: per sicurezza il collegamento è stato annullato e chi governa ne è stato avvisato.')}
        </div>
        <h2 className="auth__step-title">{t('Che cosa fare')}</h2>
        <ul className="auth__todo">
          <li>{t('Chiedi all’amministratore della tua organizzazione un nuovo collegamento: con il collegamento arriverà anche un nuovo codice.')}</li>
        </ul>
      </AuthLayout>
    );
  }

  if (done) {
    return (
      <AuthLayout stepKey="done" eyebrow={t('Fatto')} title={t('Password impostata')}>
        <p className="notice" role="status">
          {tx('Fatto: da ora entri con <b>{email}</b> e la password che hai scelto.', { b: (c) => <strong>{c}</strong>, email: tok.email })}
        </p>
        <button type="button" className="btn btn--primary btn--lg auth__submit" onClick={() => navigate('/accedi', { replace: true, state: { email: tok.email } })}>
          {t('Vai all’accesso')}
        </button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      eyebrow={invite ? t('Invito') : t('Nuova password')}
      title={invite ? t('Benvenuto: scegli la tua password') : t('Scegli una nuova password')}
      lead={invite ? t('Sei stato invitato in AI Governance Hub. Scegli la password con cui entrerai d’ora in poi.') : t('Scrivi la nuova password due volte. Quella vecchia smetterà di funzionare.')}
    >
      <form
        className="stack"
        noValidate
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          const problem = newPasswordProblem(pw, confirm, minLength, maxLength);
          if (problem) {
            setError(problem);
            return;
          }
          if (needsCode && code.replace(/[\s-]/g, '').length === 0) {
            setError(t('Scrivi il codice di attivazione: senza, il collegamento non basta.'));
            return;
          }
          setBusy(true);
          setError('');
          try {
            await resetPassword(token, pw, needsCode ? code.trim() : undefined);
            setPw('');
            setConfirm('');
            setDone(true);
          } catch (err) {
            if (err instanceof ApiError && (err.status === 410 || err.status === 404)) {
              void info.refetch();
              return;
            }
            if (err instanceof ApiError && err.code === 'ACTIVATION_CODE_LOCKED') {
              setLocked(true);
              return;
            }
            setError(activationCodeError(err) ?? weakPasswordText(err) ?? errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="field">
          <label htmlFor={emailId} className="field__label">
            {t('Il tuo account')}
          </label>
          <IconField icon="mail">
            <input id={emailId} className="input" type="email" name="username" autoComplete="username" value={tok.email} readOnly />
          </IconField>
          {tok.expiresAt && <span className="field__hint">{t('Il collegamento vale fino al{when}.', { when: whenText(tok.expiresAt) })}</span>}
        </div>
        {needsCode && (
          <div className="field">
            <label htmlFor={codeId} className="field__label">{t('Codice di attivazione')}</label>
            <input id={codeId} className="input activation-code-input" name="activation-code" autoComplete="one-time-code" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} placeholder="XXXX-XXXX-XXXX" maxLength={20} aria-describedby={`${codeId}-h`} />
            <span id={`${codeId}-h`} className="field__hint">
              {tok.activationCode?.via === 'email'
                ? t('Il codice ti è arrivato per e-mail, a parte. Servono entrambi: il collegamento da solo non apre l’accesso.')
                : tok.activationCode?.holderName
                  ? t('Te lo dà {name}, a parte (per esempio a voce). Servono entrambi: il collegamento da solo non apre l’accesso.', { name: tok.activationCode.holderName })
                  : t('Te lo dà chi ha chiesto il tuo accesso, a parte. Servono entrambi: il collegamento da solo non apre l’accesso.')}
            </span>
          </div>
        )}
        <NewPasswordFields minLength={minLength} maxLength={maxLength} value={pw} confirm={confirm} onChange={setPw} onConfirm={setConfirm} invalid={!!error} />
        <FormError id={errorId}>{error}</FormError>
        <button type="submit" className="btn btn--primary btn--lg auth__submit" disabled={busy}>
          {busy ? t('Salvataggio…') : t('Salva la password')}
        </button>
      </form>
    </AuthLayout>
  );
}

/** auth-0.1.18: errori del codice di attivazione, in parole (con i tentativi rimasti). */
export function activationCodeError(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  if (err.code === 'ACTIVATION_CODE_REQUIRED') return t('Serve anche il codice di attivazione: scrivilo nel campo qui sopra.');
  if (err.code === 'ACTIVATION_CODE_INVALID') {
    const left = typeof err.details.attemptsLeft === 'number' ? err.details.attemptsLeft : null;
    return left === null
      ? t('Il codice di attivazione non è giusto: controllalo e riprova.')
      : tp('Il codice di attivazione non è giusto: ti resta un tentativo, poi il collegamento si annulla.|Il codice di attivazione non è giusto: ti restano {count} tentativi, poi il collegamento si annulla.|Il codice di attivazione non è giusto.', left);
  }
  return null;
}

/* ---------- Cambio password (pagina obbligata al primo ingresso e «Il mio accesso») ---------- */

export function ChangePasswordForm({ onDone, submitLabel = t('Cambia la password') }: { onDone: () => void | Promise<void>; submitLabel?: string }) {
  const { config } = useSession();
  const minLength = config?.passwordPolicy.minLength ?? DEFAULT_MIN_LENGTH;
  const maxLength = config?.passwordPolicy.maxLength ?? DEFAULT_MAX_LENGTH;
  const [current, setCurrent] = useState('');
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const errorId = useId();
  return (
    <form
      className="stack"
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        if (!current) {
          setError(t('Scrivi la password attuale.'));
          return;
        }
        const problem = newPasswordProblem(pw, confirm, minLength, maxLength);
        if (problem) {
          setError(problem);
          return;
        }
        setBusy(true);
        setError('');
        try {
          await changePassword(current, pw);
          setCurrent('');
          setPw('');
          setConfirm('');
          await onDone();
        } catch (err) {
          setCurrent('');
          const wait = retryAfter(err);
          if (wait) setError(t('Troppi tentativi: per proteggere l’account riprova tra {when}.', { when: wait < 90 ? tp('{count} secondo|{count} secondi', wait) : tp('{count} minuto|{count} minuti', Math.ceil(wait / 60)) }));
          else if (err instanceof ApiError && err.code === 'INVALID_CURRENT_PASSWORD') setError(t('La password attuale non è corretta.'));
          else setError(weakPasswordText(err) ?? errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <PasswordInput label={t('Password attuale')} value={current} onChange={setCurrent} autoComplete="current-password" invalid={!!error && !current} />
      <NewPasswordFields minLength={minLength} maxLength={maxLength} value={pw} confirm={confirm} onChange={setPw} onConfirm={setConfirm} invalid={!!error && !!current} />
      <FormError id={errorId}>{error}</FormError>
      <button type="submit" className="btn btn--primary btn--lg auth__submit" disabled={busy}>
        {busy ? t('Salvataggio…') : submitLabel}
      </button>
    </form>
  );
}

/** /password/cambia: al primo ingresso con una password provvisoria, prima di tutto si sceglie la propria. */
export function ForcedChangePasswordPage() {
  const { mode, account, sessionPending, refreshSession, signOut } = useSession();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  if (mode === 'loading' || sessionPending) {
    return (
      <AuthLayout title={t('Scegli la tua password')}>
        <Loading lines={3} label={t('Verifica dell’accesso…')} />
      </AuthLayout>
    );
  }
  if (!account) return <Navigate to="/accedi" replace />;
  if (!account.mustChangePassword) return <Navigate to={next} replace />;
  return (
    <AuthLayout title={t('Scegli la tua password')} lead={t('Ciao {name}: stai usando una password provvisoria. Prima di entrare scegline una tua, che conoscerai solo tu.', { name: account.user.name })}>
      <ChangePasswordForm submitLabel={t('Salva ed entra')} onDone={async () => void (await refreshSession())} />
      <p className="auth__foot">
        <button type="button" className="link-btn" onClick={() => void signOut()}>
          {t('Esci senza cambiarla')}
        </button>
      </p>
    </AuthLayout>
  );
}
