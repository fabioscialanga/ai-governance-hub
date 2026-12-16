import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App';
import { ApiError } from './api/client';
import { SessionProvider } from './session/SessionContext';
import { DEMO_REFERENCE_DATE, installReferenceClock } from './lib/referenceClock';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/shell.css';
import './styles/dashboard.css';
import './styles/tasks.css';
import './styles/registry.css';
import './styles/system.css';
import './styles/guide.css';
import './styles/wizard.css';
import './styles/wizard-audit.css';
import './styles/incidents.css';
import './styles/vendors.css';
import './styles/oversight.css';
import './styles/assurance.css';
import './styles/board.css';
import './styles/risk.css';
import './styles/shadow.css';
import './styles/auth.css';
import './styles/thirdphase.css';
import './styles/security.css';
// M21: nuovo aspetto «viola» — vale solo con <html data-theme="viola"> (src/theme.ts); i fogli sopra sono il classico
import './styles/theme-viola/tokens.css';
import './styles/theme-viola/base.css';
import './styles/theme-viola/shell.css';
import './styles/theme-viola/pages.css';
import './styles/theme-viola/dashboard.css';
import './styles/theme-viola/wizard.css';
import './styles/theme-viola/auth.css';

async function enableMocks() {
  if (import.meta.env.VITE_API_MOCK !== 'true') return;
  // M19: i dati finti hanno date fisse; come il backend con REFERENCE_DATE, la demo senza backend vive in quel giorno
  // (VITE_REFERENCE_DATE=off per usare il calendario vero)
  const ref = import.meta.env.VITE_REFERENCE_DATE?.trim() || DEMO_REFERENCE_DATE;
  if (ref !== 'off') installReferenceClock(ref);
  const { worker } = await import('./mocks/browser');
  await worker.start({
    onUnhandledFrame: 'bypass',
    serviceWorker: { url: `${import.meta.env.BASE_URL}mockServiceWorker.js` },
    quiet: true,
  });
  console.info('[AI Governance Hub] Modalità senza backend: API servite dai mock (MSW).');
}

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        // Gli errori di dominio (4xx) non si ritentano.
        retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
      },
    },
  });
}

/** Avvio dell'app (dopo che la lingua è pronta: vedi main.tsx). */
export async function boot() {
  await enableMocks();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={createQueryClient()}>
        <BrowserRouter>
          <SessionProvider>
            <App />
          </SessionProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
}
