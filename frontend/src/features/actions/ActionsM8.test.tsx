import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { U } from '../../mocks/data';
import { incDb } from '../../mocks/incidents';
import { AU } from '../../mocks/audit';

describe('Azioni con i testi del server (0.9.9)', () => {
  it('rilievo da decidere: chi non ne risponde legge di chi è la decisione e che può decidere anche lui', async () => {
    expect(incDb.actions.get(AU.findingObs)!.ownerId).toBe(U.rinaldi);
    renderApp(`/azioni/${AU.findingObs}`, U.franco);
    expect(await screen.findByText(/Decidi il rilievo se serve( —|:) Marco Rinaldi è oltre il termine|Segui il rilievo( —|:) lo decide Marco Rinaldi/i)).toBeInTheDocument();
    expect(screen.queryByText(/la tua decisione/)).not.toBeInTheDocument();
  });

  it('il responsabile legge «Decidi il rilievo»', async () => {
    renderApp(`/azioni/${AU.findingObs}`, U.rinaldi);
    expect(await screen.findByText(/decidi il rilievo/i)).toBeInTheDocument();
  });

  it('elenco: un rilievo da decidere conta come cosa da fare, non «niente da fare»', async () => {
    renderApp('/azioni', U.rinaldi);
    expect(await screen.findByText(/^Hai (un rilievo|\d+ rilievi) da decidere/)).toBeInTheDocument();
    expect(screen.queryByText('Non hai azioni da eseguire né da verificare.')).not.toBeInTheDocument();
    expect(within(document.body).getByRole('link', { name: 'Apri la decisione' })).toBeInTheDocument();
  });
});
