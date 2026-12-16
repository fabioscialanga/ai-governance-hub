import { describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { db, SYS, TASK, U, userById } from '../mocks/data';
import { renderApp } from '../test/render';

/** Apre il dialogo di registrazione e prepara una sperimentazione con il nome dato. */
async function openPilotForm(name: string, who = U.franco) {
  const r = renderApp('/sistemi', who);
  await screen.findByRole('table');
  await r.user.click(await screen.findByRole('button', { name: 'Inserimento manuale' })); // il pulsante arriva dopo la risposta sul Wizard
  const dialog = screen.getByRole('dialog', { name: 'Registra un impiego dell’AI' });
  await r.user.type(within(dialog).getByLabelText(/Nome dell’impiego/), name);
  await r.user.click(within(dialog).getByRole('radio', { name: /Sperimentazione a tempo/ }));
  return { ...r, dialog };
}

describe('Sostituzione di una sperimentazione (0.5.0)', () => {
  it('propone solo le sperimentazioni in corso, rispetta la loro scadenza e una sola sostituzione', async () => {
    const pilot = [...db.systems.values()].find((s) => s.listItem.lifecycleStatus === 'pilot')!.listItem;
    const { user, dialog } = await openPilotForm('Sintesi riunioni v2');
    const select = within(dialog).getByLabelText(/Sostituisce una sperimentazione in corso/);
    const options = within(select).getAllByRole('option');
    // "No" + le sole sperimentazioni in corso, con la loro scadenza
    const alfa = userById(U.franco)!.tenantId;
    const running = [...db.systems.values()].filter((s) => s.tenantId === alfa && s.listItem.lifecycleStatus === 'pilot');
    expect(options).toHaveLength(1 + running.length);
    expect(options[1]).toHaveTextContent(`${pilot.code} · ${pilot.name} (fino al`);
    await user.selectOptions(select, pilot.id);
    const date = within(dialog).getByLabelText('La sperimentazione finisce il') as HTMLInputElement;
    expect(date.value).toBe(pilot.pilotEndsOn); // la data proposta non va oltre la sostituita
    expect(date.max).toBe(pilot.pilotEndsOn);
    expect(within(dialog).getByText(/Al massimo fino al .*, la scadenza della sperimentazione che sostituisce/)).toBeInTheDocument();

    // oltre la scadenza della sostituita: errore chiaro prima di inviare
    const later = new Date(Date.parse(pilot.pilotEndsOn!) + 5 * 86_400_000).toISOString().slice(0, 10);
    fireEvent.change(date, { target: { value: later } });
    await user.click(within(dialog).getByRole('button', { name: 'Registra' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('non può durare oltre quella che sostituisce');

    fireEvent.change(date, { target: { value: pilot.pilotEndsOn } });
    await user.click(within(dialog).getByRole('button', { name: 'Registra' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sintesi riunioni v2' })).toBeInTheDocument();
    expect(screen.getByText(`impiego ${pilot.code} · ${pilot.name}`)).toBeInTheDocument();
    cleanup();

    // seconda sostituzione dello stesso impiego: 409 SYSTEM_ALREADY_REPLACED in parole semplici
    const again = await openPilotForm('Sintesi riunioni v3');
    await again.user.selectOptions(within(again.dialog).getByLabelText(/Sostituisce una sperimentazione in corso/), pilot.id);
    await again.user.click(within(again.dialog).getByRole('button', { name: 'Registra' }));
    const alert = await within(again.dialog).findByRole('alert');
    expect(alert).toHaveTextContent(`«${pilot.code} · ${pilot.name}» è già stato sostituito da «`);
    expect(alert).toHaveTextContent('un impiego si sostituisce una volta sola');
    expect(within(alert).getByRole('link', { name: 'Apri l’impiego che lo sostituisce' })).toBeInTheDocument();
  });
});

describe('Sostituzione con la decisione del CAIO ancora aperta', () => {
  it('PILOT_EXPIRED_UNDECIDED sulla sperimentazione da sostituire: prima decide il CAIO', async () => {
    const pilot = [...db.systems.values()].find((s) => s.listItem.lifecycleStatus === 'pilot')!.listItem;
    server.use(
      http.post('*/api/v1/systems', () =>
        HttpResponse.json(
          { error: { code: 'PILOT_EXPIRED_UNDECIDED', message: 'x', details: { systemId: pilot.id, code: pilot.code, name: pilot.name, taskId: 't9' } } },
          { status: 409 },
        ),
      ),
    );
    const { user, dialog } = await openPilotForm('Altra prova');
    await user.selectOptions(within(dialog).getByLabelText(/Sostituisce una sperimentazione in corso/), pilot.id);
    await user.click(within(dialog).getByRole('button', { name: 'Registra' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Questa sperimentazione non si può ancora sostituire.');
    expect(alert).toHaveTextContent('Prima decide il CAIO');
    expect(within(alert).getByRole('link', { name: 'Apri la decisione in sospeso' })).toHaveAttribute('href', '/attivita/t9');
  });
});

describe('Presa visione delle nuove sperimentazioni (0.5.0)', () => {
  it('Compliance vede chi l’ha avviata, per quanto, le altre recenti, e registra la presa visione', async () => {
    const { dialog, user } = await openPilotForm('Riassunto contratti', U.rinaldi);
    await user.click(within(dialog).getByRole('button', { name: 'Registra' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Riassunto contratti' })).toBeInTheDocument();
    cleanup();

    const task = [...db.tasks.values()].find((t) => t.detail.category === 'pilot_review' && t.detail.systemName === 'Riassunto contratti')!;
    expect(task.detail.assigneeId).toBe(U.laura);
    const r = renderApp(`/attivita/${task.detail.id}`, U.laura);
    expect((await screen.findAllByText(/prendi visione della nuova sperimentazione/)).length).toBeGreaterThanOrEqual(1); // titolo completo sotto il titolo breve dell’elenco
    expect(screen.getByText(/Non blocca niente: serve solo che tu la guardi/)).toBeInTheDocument();
    expect(screen.getByText('Responsabile').nextElementSibling).toHaveTextContent('Marco Rinaldi');
    expect(screen.getByText('Durata').nextElementSibling).toHaveTextContent(/^dal .+ al /);
    const others = screen.getByText('Altre sperimentazioni recenti').nextElementSibling as HTMLElement;
    expect(others).not.toHaveTextContent(/\d{4}-\d{2}-\d{2}/); // date in forma leggibile
    expect(within(others).getAllByRole('listitem').length).toBeGreaterThanOrEqual(1);
    await r.user.click(screen.getByRole('button', { name: 'Ho preso visione' }));
    const d = screen.getByRole('dialog', { name: 'Ho preso visione' });
    await r.user.type(within(d).getByLabelText(/Motivazione/), 'Non ripete sperimentazioni già fatte.');
    await r.user.click(within(d).getByRole('button', { name: 'Registra la presa visione' }));
    expect(await screen.findByText('Presa visione registrata.')).toBeInTheDocument();
    expect(task.detail.status).toBe('done');
  });
});

describe('Verifiche a presidio «Modifiche importanti» spento (0.5.0)', () => {
  it('la verifica aperta passa al registro: resta decidibile e la storia lo dice in parole semplici', async () => {
    const first = renderApp('/presidi', U.franco);
    await first.user.click(await screen.findByRole('button', { name: 'Disattiva Modifiche importanti' }));
    const dialog = screen.getByRole('dialog', { name: 'Disattiva «Modifiche importanti»' });
    expect(dialog).toHaveTextContent('le verifiche di modifica rilevante già aperte: passano al registro');
    await first.user.type(within(dialog).getByLabelText(/Motivazione/), 'Le modifiche le segue il registro.');
    await first.user.click(within(dialog).getByRole('button', { name: 'Chiedi la disattivazione' }));
    await screen.findByText(/Disattivazione richiesta da Franco Serra/);
    const mod = db.tenants[userById(U.franco)!.tenantId].modules.find((m: { key: string }) => m.key === 'change_management');
    cleanup();

    const second = renderApp(`/attivita/${mod.pendingChange.taskId}`, U.laura);
    await second.user.click(await screen.findByRole('button', { name: 'Conferma la disattivazione' }));
    const d2 = screen.getByRole('dialog', { name: 'Conferma la disattivazione' });
    await second.user.type(within(d2).getByLabelText(/Motivazione/), 'Confermo, le segue il registro.');
    await second.user.click(within(d2).getByRole('button', { name: 'Conferma la disattivazione e registra' }));
    await screen.findByText('Decisione registrata: Conferma la disattivazione.');
    expect(mod.active).toBe(false);
    cleanup();

    renderApp(`/attivita/${TASK.riskAcceptance}`, U.franco);
    expect(await screen.findByText(/decidi se accettare il rischio che resta dopo la modifica/)).toBeInTheDocument(); // titolo completo sotto il titolo breve dell’elenco
    expect(screen.queryByText(/che ora non è attivo/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Richiedi integrazione' })).toBeInTheDocument();
    cleanup();

    const sys = renderApp(`/sistemi/${SYS.analisi}`, U.franco);
    await sys.user.click(await screen.findByRole('tab', { name: 'Storia' }));
    expect((await screen.findAllByText(/La verifica della modifica rilevante resta aperta e si può ancora decidere/)).length).toBeGreaterThan(0);
  });
});
