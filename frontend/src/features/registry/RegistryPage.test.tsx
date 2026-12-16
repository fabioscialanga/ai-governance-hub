import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { db, U } from '../../mocks/data';
import { renderApp } from '../../test/render';

describe('Registro degli impieghi', () => {
  it('mostra impiego, applicativo, categoria AI Act e rischio organizzativo separati, e filtra', async () => {
    const { user } = renderApp('/sistemi');
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(15); // intestazione + 14
    // il codice interno non è nella vista (la ricerca lo trova comunque): niente casella «Mostra il codice»
    expect(within(table).queryByRole('columnheader', { name: 'Codice' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Mostra il codice' })).not.toBeInTheDocument();
    const row = within(table).getByRole('row', { name: /Analisi Documenti/ });
    expect(row).toHaveTextContent('in Cirrolux Modelli (spazio aziendale)');
    expect(row).toHaveTextContent('rischio minimo');
    expect(row).toHaveTextContent('Alto');
    expect(within(table).getByRole('row', { name: /SmartHub Assist/ })).toHaveTextContent('1 da chiarire');

    await user.selectOptions(screen.getByLabelText('Categoria AI Act'), 'high_risk');
    expect(await screen.findByText('2 impieghi con i filtri attivi')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Categoria AI Act'), '');
    await user.selectOptions(screen.getByLabelText('Applicativo'), within(screen.getByLabelText('Applicativo')).getByRole('option', { name: 'HR Tech Suite' }));
    expect(await screen.findByText('2 impieghi con i filtri attivi')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByRole('link', { name: 'Selezione CV' })).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByRole('link', { name: 'Risposte HR ai dipendenti' })).toBeInTheDocument();
  });

  it('in cima dice che cosa aspetta chi guarda, con il pulsante; «che cosa manca» porta alla riga da sistemare', async () => {
    renderApp('/sistemi', U.franco);
    const you = await screen.findByRole('region', { name: /^(\d+ attività su \d+ impieghi|.+ · \d+ attività)$/ });
    const open = within(you).getAllByRole('link', { name: /^Apri/ });
    expect(open.length).toBeGreaterThan(0);
    expect(open[0].getAttribute('href')).toMatch(/^\/attivita\//);
    // il compito si dice una volta sola: l'intestazione dà solo il riassunto, senza un secondo «Apri la prima…»
    const actor = document.querySelector('.sh__actor')!;
    expect(actor.textContent).toMatch(/attività aspettan?o? te/);
    expect(screen.queryByRole('link', { name: /^Apri la prima (attività|decisione)$/ })).not.toBeInTheDocument();
    // una classificazione proposta che è già un passo in lista non si ripete
    const proposedH = within(you).queryByRole('heading', { name: /Classificazione da confermare \(\d+\)/ });
    const taskSystems = within(you).getAllByRole('listitem').map((li) => li.textContent ?? '');
    if (proposedH) for (const li of within(proposedH.parentElement!).getAllByRole('listitem')) expect(taskSystems.filter((t) => t.includes((li.textContent ?? '').split(' ·')[0].trim()))).toHaveLength(1);
    const table = await screen.findByRole('table');
    const row = within(table).getByRole('row', { name: /SmartHub Assist/ });
    expect(within(row).getByRole('link', { name: /da chiarire.*apri che cosa manca/ })).toHaveAttribute('href', expect.stringMatching(/\?sezione=manca$/));
    // i filtri meno usati sono ripiegati
    expect(screen.getByText('Altri filtri: rischio, applicativo, responsabile').closest('details')).not.toHaveAttribute('open');
  });

  it('chi non ha niente da fare lo legge subito', async () => {
    renderApp('/sistemi', U.roberto);
    expect(await screen.findByRole('heading', { name: /^(Niente aspetta te sugli impieghi|\d+ attività su|.+ · \d+ attività$)/ })).toBeInTheDocument();
  });

  it('mostra lo stato vuoto quando i filtri non trovano nulla', async () => {
    const { user } = renderApp('/sistemi');
    await screen.findByRole('table');
    await user.type(screen.getByLabelText('Cerca'), 'inesistente');
    expect(await screen.findByText('Nessun risultato per questi filtri.')).toBeInTheDocument();
  });

  it('ogni organizzazione vede solo i propri impieghi', async () => {
    renderApp('/sistemi', U.anna);
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(4); // intestazione + 3 (il terzo nasce dal Wizard del seed)
    expect(within(table).getByRole('link', { name: 'Chatbot Spedizioni' })).toBeInTheDocument();
  });

  it('registra un impiego in sperimentazione su un applicativo esistente (form essenziale)', async () => {
    const { user } = renderApp('/sistemi');
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Inserimento manuale' }));
    const dialog = screen.getByRole('dialog', { name: 'Registra un impiego dell’AI' });
    await user.click(within(dialog).getByRole('button', { name: 'Registra' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Il nome è obbligatorio.');
    await user.type(within(dialog).getByLabelText(/Nome dell’impiego/), 'Smistamento ticket');
    const app = within(dialog).getByLabelText('Applicativo che lo ospita');
    await user.selectOptions(app, within(app).getByRole('option', { name: /Cirrolux Modelli/ }));
    await user.click(within(dialog).getByRole('radio', { name: /Lo usiamo/ }));
    await user.click(within(dialog).getByRole('radio', { name: /Sperimentazione a tempo/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Registra' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Smistamento ticket' })).toBeInTheDocument();
    expect(screen.getByText(/In sperimentazione dal .+ al /)).toBeInTheDocument();
    // il ruolo dichiarato alla registrazione toglierebbe obblighi: vale dopo la conferma, intanto caso prudente
    expect(screen.getByText(/Impiego registrato\./).parentElement).toHaveTextContent('valgono dopo la conferma di Laura Conti');
    expect(await screen.findByRole('heading', { name: 'La tua dichiarazione aspetta la conferma di Laura Conti' })).toBeInTheDocument();
    expect(screen.getByText(/Intanto valgono gli obblighi del caso più prudente/)).toBeInTheDocument();
    const created = [...db.systems.values()].find((s) => s.listItem.name === 'Smistamento ticket')!;
    expect(created.listItem.applicationName).toBe('Cirrolux Modelli (spazio aziendale)');
    expect(created.listItem.lifecycleStatus).toBe('pilot');
  });

  it('PILOT_EXPIRED_UNDECIDED: dice quale sperimentazione blocca e chi deve decidere', async () => {
    server.use(
      http.post('*/api/v1/systems', () =>
        HttpResponse.json(
          { error: { code: 'PILOT_EXPIRED_UNDECIDED', message: 'x', details: { systemId: 's', code: '008', name: 'Sintesi riunioni', taskId: 't1' } } },
          { status: 409 },
        ),
      ),
    );
    const { user } = renderApp('/sistemi');
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Inserimento manuale' }));
    const dialog = screen.getByRole('dialog', { name: 'Registra un impiego dell’AI' });
    await user.type(within(dialog).getByLabelText(/Nome dell’impiego/), 'Nuova prova');
    await user.click(within(dialog).getByRole('radio', { name: /Sperimentazione a tempo/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Registra' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('«Sintesi riunioni» (008) è scaduta e aspetta la decisione del CAIO');
    expect(within(alert).getByRole('link', { name: 'Apri la decisione in sospeso' })).toHaveAttribute('href', '/attivita/t1');
  });
});