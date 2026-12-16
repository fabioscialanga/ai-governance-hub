import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router';
import { apiRequest, getCsrfToken, markActivity, setCsrfToken, setDemoUser, setReauthHandler, setRecentAuthUntil, setSessionStaleHandler, setUnauthenticatedHandler } from '../api/client';
import { normalizeDemoUsers } from '../api/normalize';
import type { DemoUser } from '../api/types';
import { fetchAuthConfig, fetchSession, logout, type AuthConfig, type AuthSession } from '../api/auth';
import { ReauthDialog } from '../features/auth/ReauthDialog';
import { t } from '../i18n';

const STORAGE_KEY = 'agh.demoUser';

/**
 * Autenticazione provvisoria con utente demo: solo in sviluppo, in modalità mock o se il build lo chiede
 * esplicitamente (VITE_DEMO_AUTH=true). In un build di produzione normale il selettore e la chiamata
 * a /demo-users non sono nel bundle (threat model, punto 3).
 */
export const DEMO_AUTH = import.meta.env.DEV || import.meta.env.VITE_DEMO_AUTH === 'true';

/**
 * Come si entra:
 * - `loading`: non si sa ancora (GET /auth/config in corso);
 * - `legacy`: backend senza accesso vero (404): si entra con l'utente demo, esattamente come prima;
 * - `auth`: accesso con e-mail e password (contratto auth-0.1.0), con o senza modalità dimostrativa.
 */
export type AuthMode = 'loading' | 'legacy' | 'auth';

/** Perché si è arrivati alla pagina di accesso (messaggio da mostrare). */
export type SignedOutReason = 'expired' | 'idle' | 'logout';

interface SessionValue {
  /** Utente attivo (vero o demo): le query dei dati dipendono da questo. */
  userId: string | null;
  users: DemoUser[];
  usersStatus: 'pending' | 'error' | 'success';
  usersError: unknown;
  selectUser: (id: string) => void;
  mode: AuthMode;
  config: AuthConfig | null;
  /** Sessione vera (null se non c'è o se si usa l'utente demo). */
  account: AuthSession | null;
  /** In modalità auth: la sessione è ancora da verificare. */
  sessionPending: boolean;
  /** Gli utenti demo sono disponibili (backend di prima, oppure modalità dimostrativa del server). */
  demoAvailable: boolean;
  isAdmin: boolean;
  /** Rilegge la sessione dal server (dopo accesso, cambio password, attivazione del secondo fattore). */
  refreshSession: () => Promise<AuthSession | null>;
  /** Esce (POST /auth/logout) e porta alla pagina di accesso. */
  signOut: () => Promise<void>;
  /** Chiude la sessione lato schermo (scaduta) e porta alla pagina di accesso, conservando la destinazione. */
  endSession: (reason: SignedOutReason) => void;
  /** Motivo dell'ultima uscita (finché non si rientra). */
  signedOut: SignedOutReason | null;
}

const SessionContext = createContext<SessionValue | null>(null);

function readStored(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStored(id: string) {
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    /* archiviazione non disponibile: la scelta vale solo per questa sessione */
  }
}

/** Le query che sopravvivono a un cambio di persona. */
const KEEP = new Set(['session-users', 'auth-config', 'auth-session']);

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [demoUserId, setDemoUserId] = useState<string | null>(null);
  // Perché si è appena usciti: la pagina di accesso lo spiega (anche se la guardia delle rotte arriva prima).
  const [signedOut, setSignedOut] = useState<SignedOutReason | null>(null);
  // Il percorso corrente serve solo al momento di uscire: in un ref, così il contesto non cambia a ogni navigazione.
  const hereRef = useRef('/');
  hereRef.current = `${location.pathname}${location.search}`;

  const configQuery = useQuery({
    queryKey: ['auth-config'],
    queryFn: ({ signal }) => fetchAuthConfig(signal),
    staleTime: Infinity,
    retry: false,
  });
  const config = configQuery.data ?? null;
  const mode: AuthMode = configQuery.isPending ? 'loading' : config ? 'auth' : 'legacy';
  const demoAvailable = DEMO_AUTH && (mode === 'legacy' || (mode === 'auth' && !!config?.demoMode));

  const sessionQuery = useQuery({
    queryKey: ['auth-session'],
    enabled: mode === 'auth',
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }) => {
      const s = await fetchSession(signal);
      // Con la sessione vera non si manda più l'header dell'utente demo; il token anti-CSRF resta solo in memoria.
      setCsrfToken(s?.csrfToken ?? null);
      setRecentAuthUntil(s?.recentAuthUntil ?? null);
      if (s) {
        setDemoUser(null);
        markActivity();
      }
      return s;
    },
  });
  const account = mode === 'auth' ? (sessionQuery.data ?? null) : null;
  const sessionPending = mode === 'auth' && sessionQuery.isPending;

  const usersQuery = useQuery({
    queryKey: ['session-users'],
    // Con DEMO_AUTH falso (build di produzione) il ramo con /demo-users viene eliminato dal bundle.
    queryFn: DEMO_AUTH
      ? async ({ signal }: { signal: AbortSignal }) => normalizeDemoUsers(await apiRequest<unknown>('/demo-users', { signal }))
      : async () => [],
    staleTime: Infinity,
    enabled: demoAvailable,
  });
  const users = useMemo(() => usersQuery.data ?? [], [usersQuery.data]);

  // Scelta iniziale dell'utente demo (solo se non c'è una sessione vera): salvato, altrimenti il CAIO, altrimenti il primo.
  useEffect(() => {
    if (demoUserId || users.length === 0 || !demoAvailable || sessionPending || account) return;
    const stored = readStored();
    const initial = users.find((u) => u.id === stored) ?? users.find((u) => u.role === 'caio') ?? users[0];
    setDemoUser(initial.id);
    setDemoUserId(initial.id);
  }, [users, demoUserId, demoAvailable, sessionPending, account]);

  const clearData = useCallback(() => {
    queryClient.removeQueries({ predicate: (q) => !KEEP.has(String(q.queryKey[0])) });
  }, [queryClient]);

  const selectUser = useCallback(
    (id: string) => {
      if (id === demoUserId) return;
      setDemoUser(id);
      writeStored(id);
      // I dati dipendono dall'utente (ruolo e tenant): si scarta la cache tranne l'elenco utenti.
      clearData();
      setDemoUserId(id);
    },
    [clearData, demoUserId],
  );

  const refreshSession = useCallback(async () => {
    const before = queryClient.getQueryData<AuthSession | null>(['auth-session']);
    // Si chiama dopo un passo dell'accesso riuscito: il cookie della sessione vera c'è già, quindi da qui in poi
    // nessuna richiesta deve portare anche l'utente demo (mai due identità nella stessa richiesta).
    setDemoUser(null);
    let s: AuthSession | null;
    try {
      s = await queryClient.fetchQuery({ queryKey: ['auth-session'], queryFn: ({ signal }) => fetchSession(signal), staleTime: 0 });
    } catch (err) {
      if (!before) setDemoUser(demoAvailable ? demoUserId : null);
      throw err;
    }
    setCsrfToken(s?.csrfToken ?? null);
    setRecentAuthUntil(s?.recentAuthUntil ?? null);
    if (s) {
      markActivity();
      setSignedOut(null);
    } else {
      // Nessuna sessione: se c'è la modalità dimostrativa torna valido l'utente demo scelto.
      setDemoUser(demoAvailable ? demoUserId : null);
    }
    if (s?.user.id !== before?.user.id) clearData();
    return s;
  }, [queryClient, clearData, demoAvailable, demoUserId]);

  const toSignIn = useCallback(
    (reason: SignedOutReason, keepDestination: boolean, cookieCleared: Promise<unknown>) => {
      setCsrfToken(null);
      setRecentAuthUntil(null);
      // Se resta la modalità dimostrativa, l'utente demo scelto torna valido, ma solo quando il server ha tolto il
      // cookie della sessione (risposta di POST /auth/logout): prima, le richieste ancora in volo porterebbero
      // insieme il cookie vecchio e l'utente demo.
      setDemoUser(null);
      if (demoAvailable && demoUserId) {
        const demoId = demoUserId;
        void cookieCleared.finally(() => {
          if (!getCsrfToken()) setDemoUser(demoId);
        });
      }
      const here = hereRef.current;
      const next = keepDestination && here !== '/' && !here.startsWith('/accedi') ? `?next=${encodeURIComponent(here)}` : '';
      setSignedOut(reason);
      navigate(`/accedi${next}`, { replace: true, state: { reason } });
      queryClient.setQueryData(['auth-session'], null);
      clearData();
    },
    [demoAvailable, demoUserId, queryClient, clearData, navigate],
  );

  const signOut = useCallback(async () => {
    try {
      await logout();
    } catch {
      /* la sessione potrebbe essere già chiusa: si esce comunque */
    }
    toSignIn('logout', false, Promise.resolve());
  }, [toSignIn]);

  const endSession = useCallback(
    (reason: SignedOutReason) => {
      // Si avvisa il server (se la sessione è già scaduta risponde 204 o 401: va bene così); toglie anche il cookie.
      toSignIn(reason, true, logout().catch(() => undefined));
    },
    [toSignIn],
  );

  // Con la sessione vera, ogni 401 UNAUTHENTICATED riporta alla pagina di accesso conservando la destinazione.
  const toSignInRef = useRef(toSignIn);
  toSignInRef.current = toSignIn;
  const hasAccount = !!account;
  useEffect(() => {
    if (!hasAccount) return;
    let fired = false;
    setUnauthenticatedHandler(() => {
      if (fired) return;
      fired = true;
      // La sessione è già chiusa sul server: POST /auth/logout serve a togliere il cookie rimasto nel browser.
      toSignInRef.current('expired', true, logout().catch(() => undefined));
    });
    return () => setUnauthenticatedHandler(null);
  }, [hasAccount]);

  // Token anti-CSRF superato (la sessione è ruotata, per esempio in un'altra scheda) o password provvisoria:
  // si rilegge la sessione, così il token torna buono e, se serve, la guardia porta a «Scegli la tua password».
  const refreshRef = useRef(refreshSession);
  refreshRef.current = refreshSession;
  useEffect(() => {
    if (!hasAccount) return;
    let busy = false;
    setSessionStaleHandler(() => {
      if (busy) return;
      busy = true;
      void refreshRef.current().catch(() => undefined).finally(() => {
        busy = false;
      });
    });
    return () => setSessionStaleHandler(null);
  }, [hasAccount]);

  // Conferma dell'identità (auth-0.1.3): il client chiede, qui si mostra la finestra e si risponde sì/no.
  const [reauth, setReauth] = useState<{ resolve: (ok: boolean) => void } | null>(null);
  useEffect(() => {
    if (!hasAccount) return;
    setReauthHandler(() => new Promise<boolean>((resolve) => setReauth({ resolve })));
    return () => {
      setReauthHandler(null);
      // sessione chiusa con la finestra aperta: l'azione in attesa non parte
      setReauth((r) => {
        r?.resolve(false);
        return null;
      });
    };
  }, [hasAccount]);
  const closeReauth = useCallback(
    (ok: boolean) => {
      setReauth((r) => {
        r?.resolve(ok);
        return null;
      });
    },
    [],
  );

  const userId = account ? account.user.id : demoAvailable && !sessionPending ? demoUserId : null;
  const isAdmin = !!account?.user.roles.includes('admin');

  const value = useMemo<SessionValue>(
    () => ({
      userId,
      users,
      usersStatus: usersQuery.status,
      usersError: usersQuery.error,
      selectUser,
      mode,
      config,
      account,
      sessionPending,
      demoAvailable,
      isAdmin,
      refreshSession,
      signOut,
      endSession,
      signedOut,
    }),
    [userId, users, usersQuery.status, usersQuery.error, selectUser, mode, config, account, sessionPending, demoAvailable, isAdmin, refreshSession, signOut, endSession, signedOut],
  );

  return (
    <SessionContext.Provider value={value}>
      {children}
      {reauth && account && (
        <ReauthDialog
          withCode={account.mfa.enabled}
          onConfirmed={(until) => {
            // la nuova scadenza vale subito per le prossime azioni forti (niente richieste inutili)
            setRecentAuthUntil(until);
            queryClient.setQueryData<AuthSession | null>(['auth-session'], (s) => (s ? { ...s, recentAuthUntil: until } : s));
            closeReauth(true);
          }}
          onCancel={() => closeReauth(false)}
          onSessionLost={() => {
            closeReauth(false);
            toSignInRef.current('expired', true, logout().catch(() => undefined));
          }}
        />
      )}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession va usato dentro SessionProvider');
  return ctx;
}

export const ROLE_LABELS: Record<string, string> = {
  caio: 'CAIO',
  system_owner: t('Responsabile d’impiego'),
  compliance: 'Compliance',
  security: 'Security',
  procurement: t('Acquisti'),
  auditor: 'Auditor',
  hr: 'HR',
  board: t('Vertice'),
  admin: t('Amministratore degli accessi'),
  access_admin: t('Amministratore degli accessi (senza ruolo di governo)'),
};
