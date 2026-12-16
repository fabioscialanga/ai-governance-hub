import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { App } from '../App';
import { SessionProvider } from '../session/SessionContext';
import { U } from '../mocks/data';

/** Monta l'intera app su un percorso, con l'utente demo indicato (di default il CAIO). */
export function renderApp(path = '/', userId: string = U.franco) {
  window.localStorage.setItem('agh.demoUser', userId);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } },
  });
  const user = userEvent.setup();
  const utils = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <SessionProvider>
          <App />
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...utils, user, client };
}
