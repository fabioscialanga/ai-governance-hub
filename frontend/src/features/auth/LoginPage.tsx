import { useEffect, useId, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import { ApiError, errorMessage, setDemoUser } from '../../api/client';
import { login, retryAfter, safeNext, verifyMfa } from '../../api/auth';
import { Loading } from '../../components/States';
import { ROLE_LABELS, useSession, type SignedOutReason } from '../../session/SessionContext';
import { MfaSetup } from './MfaSetup';
import { t, tp } from '../../i18n';
import { AuthLayout, FormError, IconField, mmss, OtpInput, PasswordInput, useSecondsLeft } from './parts';

type Step = { kind: 'credentials' } | { kind: 'mfa'; challengeId: string } | { kind: 'setup'; challengeId: string };

const REASON_TEXT: Record<SignedOutReason, string> = {
  expired: t('La sessione è scaduta: accedi di nuovo per continuare da dove eri.'),
  idle: t('Per sicurezza ti abbiamo scollegato dopo un periodo senza attività. Accedi di nuovo per continuare.'),
  logout: t('Sei uscito. Per rientrare, accedi di nuovo.'),
};

function loginError(err: unknown): string {
  if (err instanceof ApiError) {
    // Un solo messaggio per e-mail sconosciuta e password sbagliata: non si rivela chi ha un account.
    if (err.code === 'INVALID_CREDENTIALS' || err.status === 401) return t('E-mail o password non corretti. Controlla e riprova.');
    if (err.code === 'ACCOUNT_DISABLED' || err.status === 423) return t('Questo account è disattivato. Per riattivarlo rivolgiti all’amministratore della tua organizzazione.');
    if (err.status === 400) return t('Scrivi l’e-mail e la password.');
    if (err.code === 'CSRF_INVALID') return t('Per sicurezza la pagina va ricaricata prima di accedere. Ricaricala (tasto F5) e riprova; se succede ancora, avvisa chi gestisce la piattaforma.');
    if (err.status === 0) return errorMessage(err);
  }
  return t('Non è stato possibile accedere in questo momento. Riprova tra poco.');
}

function codeError(err: unknown, recovery: boolean): string {
  if (err instanceof ApiError && (err.code === 'INVALID_CODE' || err.status === 401)) {
    return recovery ? t('Questo codice di recupero non è valido o è già stato usato.') : t('Il codice non è corretto o è scaduto: scrivi quello che vedi adesso nell’app.');
  }
  return errorMessage(err);
}

/** Attesa dopo troppi tentativi: conto alla rovescia, il pulsante resta spento fino a zero. */
function useLock() {
  const [until, setUntil] = useState<number | null>(null);
  const left = useSecondsLeft(until);
  useEffect(() => {
    if (until && left === 0) setUntil(null);
  }, [until, left]);
  return { locked: !!until && left > 0, left, lockFor: (s: number) => setUntil(Date.now() + s * 1000) };
}

/**
 * Dopo molti tentativi sbagliati dalla stessa rete il server rallenta ogni accesso (fino a 8 secondi, auth-0.1.2) e,
 * con molti accessi insieme, li mette in coda (fino a 15 secondi in più, auth-0.1.3): l'attesa può arrivare a una
 * ventina di secondi. Dopo 3 secondi lo si dice, così il pulsante non sembra bloccato. Il client non ha timeout più
 * brevi: la richiesta resta in attesa della risposta del server.
 */
function useSlow(busy: boolean) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!busy) {
      setSlow(false);
      return;
    }
    const t = window.setTimeout(() => setSlow(true), 3000);
    return () => window.clearTimeout(t);
  }, [busy]);
  return slow;
}

function SlowNotice() {
  return (
    <p className="small muted" role="status">
      {t('Ci vuole qualche secondo in più del solito: per proteggere gli account, quando da questa rete arrivano molti tentativi il server li verifica uno alla volta. Può volerci fino a una ventina di secondi: non serve premere di nuovo.')}
    </p>
  );
}

function LockNotice({ left }: { left: number }) {
  return (
    <div className="auth__lock">
      <strong>{t('Troppi tentativi o troppi accessi insieme da questa rete.')}</strong> {t('Per proteggere gli account l’accesso è in pausa: potrai riprovare tra')}{' '}
      <span className="auth__timer" aria-hidden="true">
        {mmss(left)}
      </span>
      <span className="sr-only">{Math.ceil(left / 60) <= 1 ? t('meno di un minuto') : tp('{count} minuto|{count} minuti', Math.ceil(left / 60))}</span>.
    </div>
  );
}

function CredentialsForm({ onStep }: { onStep: (s: Step) => void }) {
  const { refreshSession } = useSession();
  const location = useLocation();
  const prefill = (location.state as { email?: string } | null)?.email ?? '';
  const [email, setEmail] = useState(prefill);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useLock();
  const errorId = useId();
  const emailId = useId();
  const emailRef = useRef<HTMLInputElement>(null);
  // Un solo invio alla volta anche con doppio clic o Invio ripetuto (lo stato `busy` arriva al render successivo).
  const sending = useRef(false);
  const slow = useSlow(busy);

  async function submit() {
    if (sending.current || busy || lock.locked) return;
    if (!email.trim() || !password) {
      setError(t('Scrivi l’e-mail e la password.'));
      (email.trim() ? null : emailRef.current)?.focus();
      return;
    }
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      const r = await login(email.trim(), password);
      setPassword('');
      if (r.status === 'ok') await refreshSession();
      else onStep({ kind: r.status === 'mfa_required' ? 'mfa' : 'setup', challengeId: r.challengeId });
    } catch (err) {
      setPassword('');
      const wait = retryAfter(err);
      if (wait) {
        lock.lockFor(wait);
        setError('');
      } else {
        setError(loginError(err));
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      className="stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="field">
        <label htmlFor={emailId} className="field__label">
          {t('E-mail di lavoro')}
        </label>
        <IconField icon="mail">
        <input
          ref={emailRef}
          id={emailId}
          className="input"
          type="email"
          name="username"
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
      <PasswordInput label={t('Password')} name="password" value={password} onChange={setPassword} autoComplete="current-password" invalid={!!error} describedBy={error ? errorId : undefined} />
      <FormError id={errorId}>{lock.locked ? <LockNotice left={lock.left} /> : error}</FormError>
      <button type="submit" className={`btn btn--primary btn--lg auth__submit${busy ? ' is-busy' : ''}`} disabled={busy || lock.locked} aria-busy={busy || undefined}>
        {busy && <span className="auth__spinner" aria-hidden="true" />}
        {busy ? (slow ? t('Sto verificando…') : t('Sto entrando…')) : t('Accedi')}
      </button>
      {slow && <SlowNotice />}
      <p className="auth__links">
        <Link to="/password/dimenticata">{t('Password dimenticata?')}</Link>
      </p>
    </form>
  );
}

function MfaForm({ challengeId, onRestart }: { challengeId: string; onRestart: (message: string) => void }) {
  const { refreshSession } = useSession();
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useLock();
  const errorId = useId();
  const recId = useId();
  const sending = useRef(false);
  const slow = useSlow(busy);

  async function submit(value = code) {
    if (sending.current || busy || lock.locked) return;
    const clean = value.trim();
    if (recovery ? clean.length < 6 : !/^\d{6}$/.test(clean)) {
      setError(recovery ? t('Scrivi uno dei codici di recupero che hai salvato.') : t('Scrivi le 6 cifre che vedi nell’app.'));
      return;
    }
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      await verifyMfa(challengeId, clean);
      await refreshSession();
    } catch (err) {
      setCode('');
      if (err instanceof ApiError && err.code === 'CHALLENGE_EXPIRED') {
        onRestart(t('È passato troppo tempo: inserisci di nuovo e-mail e password.'));
        return;
      }
      const wait = retryAfter(err);
      if (wait) lock.lockFor(wait);
      else setError(codeError(err, recovery));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      className="stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {recovery ? (
        <>
          <p>{t('Scrivi uno dei codici di recupero che hai salvato quando hai attivato il secondo fattore. Ogni codice vale una volta sola.')}</p>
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
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus
            />
          </div>
        </>
      ) : (
        <>
          <p>{t('Apri l’app di autenticazione sul telefono e scrivi il codice a 6 cifre di AI Governance Hub.')}</p>
          <OtpInput value={code} onChange={setCode} onComplete={(c) => void submit(c)} invalid={!!error} describedBy={error ? errorId : undefined} disabled={busy || lock.locked} />
        </>
      )}
      <FormError id={errorId}>{lock.locked ? <LockNotice left={lock.left} /> : error}</FormError>
      <button type="submit" className={`btn btn--primary btn--lg auth__submit${busy ? ' is-busy' : ''}`} disabled={busy || lock.locked} aria-busy={busy || undefined}>
        {busy && <span className="auth__spinner" aria-hidden="true" />}
        {busy ? t('Sto verificando…') : t('Verifica')}
      </button>
      {slow && <SlowNotice />}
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
          {recovery ? t('Usa il codice dell’app') : t('Usa un codice di recupero')}
        </button>
        <button type="button" className="link-btn" onClick={() => onRestart('')}>
          {t('Torna all’inizio')}
        </button>
      </p>
    </form>
  );
}

function DemoBox({ next }: { next: string }) {
  const { users, usersStatus, selectUser, userId } = useSession();
  const navigate = useNavigate();
  const id = useId();
  const [choice, setChoice] = useState('');
  const value = choice || userId || users.find((u) => u.role === 'caio')?.id || users[0]?.id || '';
  return (
    <details className="auth__demo">
      <summary>
        <span className="auth__demo-tag">{t('Modalità dimostrativa')}</span>
        <span>{t('Solo per provare: entra come una persona finta della demo')}</span>
      </summary>
      <div className="auth__demo-body">
        <p className="small">{t('Nessun account serve: scegli una persona e guarda la piattaforma con i suoi occhi. I dati sono finti.')}</p>
        {usersStatus === 'pending' && <p className="small muted" role="status">{t('Caricamento delle persone della demo…')}</p>}
        {usersStatus === 'error' && <p className="small" role="alert">{t('Le persone della demo non sono disponibili in questo momento.')}</p>}
        {usersStatus === 'success' && users.length > 0 && (
          <form
            className="auth__demo-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!value) return;
              selectUser(value);
              navigate(next, { replace: true });
            }}
          >
            <label htmlFor={id} className="sr-only">
              {t('Persona della demo')}
            </label>
            <select id={id} className="select" value={value} onChange={(e) => setChoice(e.target.value)}>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} · {ROLE_LABELS[u.role] ?? u.role}
                  {u.tenantName ? ` · ${u.tenantName}` : ''}
                </option>
              ))}
            </select>
            <button type="submit" className="btn btn--outline-blue">
              {t('Entra come questa persona')}
            </button>
          </form>
        )}
      </div>
    </details>
  );
}

/** /accedi: e-mail e password, poi (se serve) il secondo fattore. */
export function LoginPage() {
  const { mode, account, sessionPending, demoAvailable, refreshSession, signedOut } = useSession();
  const [params] = useSearchParams();
  const location = useLocation();
  const next = safeNext(params.get('next'));
  const reason = (location.state as { reason?: SignedOutReason } | null)?.reason ?? signedOut ?? undefined;
  const [step, setStep] = useState<Step>({ kind: 'credentials' });
  const [notice, setNotice] = useState('');

  if (mode === 'loading' || sessionPending) {
    return (
      <AuthLayout title={t('Accedi')}>
        <Loading lines={3} label={t('Verifica dell’accesso…')} />
      </AuthLayout>
    );
  }
  if (mode === 'legacy') {
    return (
      <AuthLayout title={t('Accesso')} lead={t('Su questo server l’accesso con e-mail e password non è ancora attivo: si entra con un utente demo.')}>
        <Link to="/" className="btn btn--primary btn--lg">
          {t('Vai alla piattaforma')}
        </Link>
      </AuthLayout>
    );
  }
  if (account) return <Navigate to={account.mustChangePassword ? `/password/cambia${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}` : next} replace />;

  const restart = (message: string) => {
    setNotice(message);
    setStep({ kind: 'credentials' });
  };

  if (step.kind === 'setup') {
    return (
      <AuthLayout stepKey="setup" eyebrow={t('Ultimo passo')} title={t('Attiva il secondo fattore')} lead={t('Per il tuo ruolo l’accesso richiede, oltre alla password, un codice generato dal telefono. Serve una volta sola: ci vogliono due minuti.')}>
        {/* L'attivazione apre già la sessione: dopo «Li ho salvati» la si rilegge e si entra. */}
        {/* Il cookie della sessione arriva con l'attivazione: da lì nessuna richiesta porta più l'utente demo. */}
        <MfaSetup challengeId={step.challengeId} onEnabled={() => setDemoUser(null)} onFinished={() => void refreshSession()} onCancel={() => restart('')} />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      stepKey={step.kind}
      eyebrow={step.kind === 'mfa' ? t('Ancora un passo') : true}
      title={step.kind === 'mfa' ? t('Secondo fattore') : t('Accedi')}
      lead={step.kind === 'mfa' ? undefined : t('Entra con l’e-mail di lavoro e la tua password.')}
      aside={demoAvailable && step.kind === 'credentials' ? <DemoBox next={next} /> : undefined}
    >
      {(notice || (reason && step.kind === 'credentials')) && (
        <p className="notice" role="status">
          {notice || REASON_TEXT[reason!]}
        </p>
      )}
      {step.kind === 'credentials' ? <CredentialsForm onStep={setStep} /> : <MfaForm challengeId={step.challengeId} onRestart={restart} />}
    </AuthLayout>
  );
}
