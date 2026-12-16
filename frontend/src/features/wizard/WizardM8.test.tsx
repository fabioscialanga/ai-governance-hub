import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { U } from '../../mocks/data';
import { wizardDb } from '../../mocks/wizard';
import { renderApp } from '../../test/render';
import { apiRequest, setDemoUser } from '../../api/client';

/** Nuova sessione di Marco Rinaldi con il racconto già scritto: si apre sulla prima scheda. */
async function newSession(): Promise<string> {
  setDemoUser(U.rinaldi);
  try {
    const s = await apiRequest<{ id: string }>('/wizard/sessions', { method: 'POST', body: { title: 'Risposte alle email' } });
    await apiRequest(`/wizard/sessions/${s.id}/story`, { method: 'PUT', body: { text: 'Un assistente legge le email dei clienti e propone una risposta all’operatore, che la controlla e la manda.' } });
    return s.id;
  } finally {
    setDemoUser(null);
  }
}

describe('Wizard: domanda in più nella stessa scheda', () => {
  it('si vede, ha il fuoco, si annuncia; il pulsante dice che cosa manca invece di dare errore', async () => {
    const id = await newSession();
    const { user } = renderApp(`/wizard/${id}`, U.rinaldi);
    const form = (await screen.findByText('Il progetto è…')).closest('form')!;
    expect(within(form).queryByText('Quando pensate di partire?')).not.toBeInTheDocument();
    await user.click(within(form).getByRole('radio', { name: 'in prova' }));
    // comparsa visibile, con il segno e l'annuncio
    const legend = await within(form).findByText('Quando pensate di partire?');
    const row = legend.closest('fieldset')!;
    expect(row).toHaveClass('wz-row--new');
    expect(within(form).getAllByText('Domanda in più, comparsa con la tua risposta').length).toBeGreaterThan(0);
    expect(screen.getByText(/^(È comparsa una domanda|Sono comparse domande) in più: «Quando pensate di partire\?»/)).toBeInTheDocument();
    // fuoco da tastiera sulla domanda nuova
    await waitFor(() => expect(row.contains(document.activeElement)).toBe(true));
    // il pulsante dice che cosa manca; premerlo porta alla domanda, senza errore
    const btn = within(form).getByRole('button', { name: 'Rispondi ancora a: «Quando pensate di partire?»' });
    await user.click(btn);
    expect(within(form).queryByText(/Manca la risposta/)).not.toBeInTheDocument();
    expect(row.contains(document.activeElement)).toBe(true);
    // con la risposta il segno sparisce; risposte tutte le domande nuove, il pulsante torna «Avanti»
    await user.click(within(row).getByLabelText(/non so/i));
    await waitFor(() => expect(row).not.toHaveClass('wz-row--new'));
    for (const other of [...form.querySelectorAll('fieldset.wz-row--new')]) await user.click(within(other as HTMLElement).getAllByRole('radio')[0]);
    expect(within(form).getByRole('button', { name: 'Avanti' })).toBeInTheDocument();
    expect(within(form).queryByText('Domanda in più, comparsa con la tua risposta')).not.toBeInTheDocument();
    expect(within(form).queryByRole('button', { name: /^Rispondi ancora a/ })).not.toBeInTheDocument();
  });
});

describe('Wizard: proposta prima dell’invio', () => {
  it('un solo pulsante principale («Vai all’invio»); il dopo è ripiegato e la bozza è un collegamento', async () => {
    // la sessione di Luca riportata a «proposta da mandare» (risposte complete, non ancora inviata)
    const s = [...wizardDb.sessions.values()].find((x) => x.authorId === U.luca)!;
    Object.assign(s, { status: 'in_corso', review: null, submittedAt: null, systemId: null });
    const { user } = renderApp(`/wizard/${s.id}`, U.luca);
    const go = await screen.findByRole('button', { name: /Vai all’invio/ });
    const proposal = document.querySelector('.wz-proposal, .wz-panel') ? document.querySelector('main')! : document.body;
    // prima dell'invio, sopra il pannello d'invio, l'unico pulsante principale è «Vai all'invio»
    const submitPanel = document.getElementById('wz-submit')!;
    const primaries = [...proposal.querySelectorAll('.btn--primary')].filter((b) => !submitPanel.contains(b) && !b.closest('nav, aside, .sidebar'));
    expect(primaries.map((b) => b.textContent?.trim())).toEqual([go.textContent?.trim()]);
    const after = screen.getByText('Che cosa succede dopo l’invio').closest('details')!;
    expect(after).not.toHaveAttribute('open');
    await user.click(screen.getByText('Che cosa succede dopo l’invio'));
    const read = within(after).getByRole('button', { name: 'Leggi la bozza adesso' });
    expect(read).not.toHaveClass('btn--primary');
    await user.click(read);
    expect(within(after).getByText(/Anteprima della scheda del progetto/)).toBeInTheDocument();
  });
});
