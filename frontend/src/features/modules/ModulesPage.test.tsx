import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { U } from '../../mocks/data';
import { renderApp } from '../../test/render';

describe('Presidi attivi', () => {
  it('il CAIO vede a che cosa serve ogni presidio e lo attiva con una motivazione; il menu si aggiorna', async () => {
    const { user } = renderApp('/presidi', U.anna);
    expect(await screen.findByRole('heading', { level: 1, name: 'Presidi attivi' })).toBeInTheDocument();
    expect(screen.getByText('Per gestire un problema: contenerlo, capirne le cause e correggerlo.')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Navigazione principale' });
    expect(within(nav).queryByRole('link', { name: 'Incidenti' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Attiva Incidenti' }));
    const dialog = screen.getByRole('dialog', { name: 'Attiva «Incidenti»' });
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'Iniziamo a tracciare gli incidenti.');
    await user.click(within(dialog).getByRole('button', { name: 'Attiva e registra' }));
    expect(await screen.findByText('«Incidenti» attivato.')).toBeInTheDocument();
    expect(await within(nav).findByRole('link', { name: 'Incidenti' })).toBeInTheDocument();
    // i presidi di base non si possono spegnere
    expect(screen.getAllByText('Sempre attivo: è la base della piattaforma.')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: /Disattiva Registro/ })).not.toBeInTheDocument();
  });

  it('spiega gli errori del server (MODULE_ALWAYS_ON)', async () => {
    server.use(
      http.patch('*/api/v1/modules/:key', () =>
        HttpResponse.json({ error: { code: 'MODULE_ALWAYS_ON', message: 'sempre attivo', details: {} } }, { status: 409 }),
      ),
    );
    const { user } = renderApp('/presidi', U.anna);
    await user.click(await screen.findByRole('button', { name: 'Attiva Fornitori' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'Proviamo ad attivarlo ora.');
    await user.click(within(dialog).getByRole('button', { name: 'Attiva e registra' }));
    expect(await within(dialog).findByText(/resta sempre attivo/)).toBeInTheDocument();
  });

  it('chi non è CAIO vede lo stato ma non può cambiarlo, e la voce di menu non c’è', async () => {
    renderApp('/presidi', U.laura);
    expect(await screen.findByText(/solo il CAIO può cambiarli/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Attiva|Disattiva) / })).not.toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Navigazione principale' });
    expect(within(nav).queryByRole('link', { name: 'Presidi attivi' })).not.toBeInTheDocument();
  });

  it('una pagina di un presidio non attivo lo dice invece di mostrare una voce morta', async () => {
    renderApp('/fornitori', U.anna);
    expect(await screen.findByText('Questo presidio non è attivo per la tua organizzazione.')).toBeInTheDocument();
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Presidi attivi' })).toBeInTheDocument();
  });
});