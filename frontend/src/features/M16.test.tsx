import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { renderApp } from '../test/render';
import { server } from '../mocks/server';
import { U } from '../mocks/data';
import { venDb } from '../mocks/vendors';

/** M16: il server di una funzione non c'è ancora (404 sulla rotta d'elenco, oppure 501): la pagina dice «In arrivo», senza errori. */
const NOT_READY = [
  ['/board', '*/api/v1/board/overview', 'Relazione al vertice'],
  ['/shadow-ai', '*/api/v1/shadow-ai', 'Usi non autorizzati'],
  ['/strumenti', '*/api/v1/authorised-tools', 'Strumenti che puoi usare'],
  ['/sicurezza', '*/api/v1/security-events', 'Sicurezza degli accessi'],
] as const;

describe('M16 · funzioni il cui server è in costruzione', () => {
  it.each(NOT_READY.flatMap(([path, route, title]) => [[path, route, title, 404], [path, route, title, 501]] as const))(
    '%s con %s → %s: «In arrivo» (stato %s)',
    async (path, route, title, status) => {
      server.use(
        http.get(route, () =>
          HttpResponse.json({ error: { code: status === 501 ? 'NOT_IMPLEMENTED' : 'NOT_FOUND', message: 'x', details: {} } }, { status }),
        ),
      );
      renderApp(path, U.franco);
      expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
      expect(await screen.findByText(/^In arrivo: non è ancora disponibile su questa installazione/)).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Riprova/ })).not.toBeInTheDocument();
    },
    15000,
  );
});

describe('M16 · nei dati finti nessun nome di azienda reale', () => {
  it('i fornitori dimostrativi hanno nomi di fantasia', () => {
    const names = [...venDb.vendors.values()].map((v) => `${v.name} ${v.legalName ?? ''}`).join(' | ');
    expect(names).toMatch(/Altavela AI/);
    expect(names).toMatch(/Cirrolux Cloud/);
    expect(names).not.toMatch(/Mistral|Microsoft|Azure|OpenAI|Google|Anthropic|Amazon/i);
  });
});
