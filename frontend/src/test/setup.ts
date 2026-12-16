// prima di tutto: la data di riferimento (i dati finti si costruiscono all'import)
import './clock';
import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { server } from '../mocks/server';
import { resetMockDb } from '../mocks/data';
import { __resetThemeForTests } from '../theme';
// Sotto carico la macchina è lenta: le attese dei test (findBy, waitFor) hanno più margine del secondo predefinito.
configure({ asyncUtilTimeout: 8000 });

import { setCsrfToken, setDemoUser, setUnauthenticatedHandler } from '../api/client';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  cleanup();
  server.resetHandlers();
  resetMockDb();
  setDemoUser(null);
  setCsrfToken(null);
  setUnauthenticatedHandler(null);
  window.localStorage.clear();
  // M20: il menu ricorda nella sessione quali gruppi sono aperti; ogni test parte dal menu chiuso
  window.sessionStorage.clear();
});
afterAll(() => server.close());

// jsdom non implementa matchMedia: per i test si simula uno schermo stretto.
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
