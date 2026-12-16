import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { getLastActivity, markActivity } from '../../api/client';
import { fetchSession } from '../../api/auth';
import { Modal } from '../../components/Modal';
import { clock } from '../../lib/countdown';
import { useSession } from '../../session/SessionContext';
import { mmss } from './parts';
import { t, tp } from '../../i18n';

function nextParam(pathname: string, search: string) {
  const here = `${pathname}${search}`;
  return here === '/' ? '' : `?next=${encodeURIComponent(here)}`;
}

/**
 * Protezione delle pagine dell'app: con l'accesso vero attivo e senza modalità dimostrativa,
 * senza sessione si va a /accedi (conservando la destinazione). Col backend di prima non cambia nulla.
 */
export function RequireAccess({ children }: { children: ReactNode }) {
  const { mode, account, sessionPending, demoAvailable } = useSession();
  const { pathname, search } = useLocation();
  if (mode === 'auth') {
    if (sessionPending && !demoAvailable) {
      return (
        <div className="auth-wait" role="status" aria-live="polite">
          {t('Verifica dell’accesso…')}
        </div>
      );
    }
    if (account?.mustChangePassword) return <Navigate to={`/password/cambia${nextParam(pathname, search)}`} replace />;
    if (!account && !sessionPending && !demoAvailable) return <Navigate to={`/accedi${nextParam(pathname, search)}`} replace />;
  }
  return <>{children}</>;
}

/**
 * Avviso prima della scadenza della sessione. Il server chiude la sessione dopo `idleTimeoutSeconds`
 * senza richieste dell'utente (le richieste automatiche non contano) e comunque a `expiresAt`.
 */
export function SessionTimeout() {
  const { account, endSession, signOut } = useSession();
  const [left, setLeft] = useState<number | null>(null);
  const [absolute, setAbsolute] = useState(false);
  // L'avviso sulla durata massima si chiude una volta: non si può allungare.
  const [absoluteSeen, setAbsoluteSeen] = useState(false);
  const [busy, setBusy] = useState(false);

  const idle = account?.idleTimeoutSeconds ?? 0;
  const expiresAt = account ? Date.parse(account.expiresAt) : NaN;

  useEffect(() => {
    if (!account) return;
    // Si avvisa 2 minuti prima (o a metà, per durate molto brevi).
    const warnMs = Math.min(120_000, (idle * 1000) / 2);
    const tick = () => {
      const now = Date.now();
      const idleEnd = getLastActivity() + idle * 1000;
      const hardEnd = Number.isNaN(expiresAt) ? Infinity : expiresAt;
      const end = Math.min(idleEnd, hardEnd);
      const ms = end - now;
      if (ms <= 0) {
        setLeft(null);
        endSession(hardEnd <= idleEnd ? 'expired' : 'idle');
        return;
      }
      setAbsolute(hardEnd <= idleEnd);
      setLeft(ms <= Math.max(warnMs, hardEnd <= idleEnd ? 300_000 : 0) ? Math.ceil(ms / 1000) : null);
    };
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, [account, idle, expiresAt, endSession]);

  if (left === null || !account || (absolute && absoluteSeen)) return null;

  const stay = async () => {
    setBusy(true);
    try {
      // Una richiesta dell'utente allunga la sessione (contratto: GET /auth/session conta come attività).
      const s = await fetchSession();
      if (!s) endSession('expired');
      else markActivity();
    } catch {
      /* rete assente: si riprova col prossimo clic */
    } finally {
      setBusy(false);
      setLeft(null);
    }
  };

  if (absolute) {
    return (
      <Modal title={t('La sessione sta per finire')} onClose={() => setAbsoluteSeen(true)}>
        <p>
          {t('Per sicurezza ogni sessione dura al massimo qualche ora: questa finisce alle {time} (tra', { time: clock(account.expiresAt) })}{' '}
          <span aria-hidden="true">{mmss(left)}</span>
          <span className="sr-only">{tp('{count} minuto|{count} minuti', Math.ceil(left / 60))}</span>{t('). Salva quello che stai scrivendo: poi dovrai accedere di nuovo.')}
        </p>
        <div className="dialog__actions">
          <button type="button" className="btn btn--primary" onClick={() => setAbsoluteSeen(true)}>
            {t('Ho capito')}
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={t('Sei ancora qui?')} onClose={() => void stay()} busy={busy}>
      <p>
        {t('Da un po’ non usi la piattaforma: per sicurezza ti scolleghiamo tra')} <strong aria-hidden="true">{mmss(left)}</strong>
        <span className="sr-only">{left > 60 ? tp('{count} minuto|{count} minuti', Math.ceil(left / 60)) : t('meno di un minuto')}</span>{t('. Quello che non hai salvato andrebbe perso.')}
      </p>
      <div className="dialog__actions">
        <button type="button" className="btn btn--primary" onClick={() => void stay()} disabled={busy}>
          {t('Resta collegato')}
        </button>
        <button type="button" className="btn" onClick={() => void signOut()} disabled={busy}>
          {t('Esci')}
        </button>
      </div>
    </Modal>
  );
}
