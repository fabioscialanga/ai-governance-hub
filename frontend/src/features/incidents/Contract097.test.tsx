import { afterEach, describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { renderApp } from '../../test/render';
import { server } from '../../mocks/server';
import { db, inactiveUsers, U } from '../../mocks/data';
import { INC, incDb } from '../../mocks/incidents';
import { ApiError, errorMessage } from '../../api/client';

/* Revisione della gravità (AC.2) e contratto 0.9.7 (T-206/T-207): NO_DECIDER, REDUCTION_REPEAT_LIMIT, SoD-RED-2. */

afterEach(() => inactiveUsers.clear());

async function openSeverity(user: ReturnType<typeof renderApp>['user']) {
  const summary = await screen.findByText('Gravità e perché', { selector: 'summary span' });
  await user.click(summary);
  await user.click(await screen.findByRole('button', { name: 'Rivedi la gravità' }));
  return screen.getByRole('form', { name: 'Rivedi la gravità' });
}

describe('Revisione della gravità', () => {
  it('più bassa: è una richiesta, decide un’altra persona; nel frattempo vale la più alta; chi l’ha chiesta legge perché non decide lui', async () => {
    const { user } = renderApp(`/incidenti/${INC.supporto}`, U.paolo);
    const form = await openSeverity(user);
    // le risposte di oggi sono già segnate; ogni risposta ha il suo esempio
    expect(within(form).getByRole('radio', { name: /^Molti \(fino a 1\.000\).*es\. tutte le candidature/ })).toBeChecked();
    await user.click(within(form).getByRole('radio', { name: /^Pochi \(fino a 50\)/ }));
    expect(within(form).getByText(/più bassa di oggi \(S2 – alta\)/)).toBeInTheDocument();
    expect(within(form).getByText(/la decide un’altra persona, non coinvolta nel caso\. Nel frattempo vale la gravità più alta, con i suoi termini\./)).toBeInTheDocument();
    await user.type(within(form).getByLabelText(/Che cosa è cambiato/), 'Dopo il controllo i clienti toccati sono 12, non 340.');
    await user.click(within(form).getByRole('button', { name: 'Chiedi la gravità più bassa' }));
    expect(await screen.findByText(/Richiesta registrata: la gravità più bassa \(S3 – media\) la decide un’altra persona/, { selector: '.sev-rev .notice' })).toBeInTheDocument();
    const inc = incDb.incidents.get(INC.supporto)!;
    expect(inc.severity).toBe('s2');
    const task = [...db.tasks.values()].find((t) => t.detail.category === 'severity_downgrade' && t.detail.incidentId === inc.id)!;
    expect(task.detail.assigneeId).toBe(U.franco);
    expect(screen.getByRole('link', { name: 'Vedi chi decide' })).toHaveAttribute('href', `/attivita/${task.detail.id}`);
  });

  it('la richiesta in attesa si legge dalla cronologia; chi la riceve ha «Tocca a te» con il pulsante; la parte in causa non ha pulsanti', async () => {
    const inc = incDb.incidents.get(INC.supporto)!;
    const r = await fetch(`http://localhost/api/v1/incidents/${inc.id}/severity-revisions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Demo-User': U.paolo },
      body: JSON.stringify({ harmLevel: 2, extent: 2, reversibility: 2, rationale: 'Clienti toccati molto meno del previsto.' }),
    });
    expect(r.status).toBe(202);
    const { taskId } = await r.json();
    // chi decide: il CAIO, con il pulsante in testa alla pagina dell'incidente
    const first = renderApp(`/incidenti/${inc.id}`, U.franco);
    expect(await screen.findByText('Tocca a te: decidere sulla gravità più bassa', { selector: '.sh__actor' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Decidi sulla gravità' })).toHaveAttribute('href', `/attivita/${taskId}`);
    first.unmount();
    // chi l'ha chiesta: niente pulsante di decisione nell'attività, la riga dice perché e chi decide
    renderApp(`/attivita/${taskId}`, U.paolo);
    expect(await screen.findByText(/Non puoi deciderla tu perché l’hai chiesta tu: questa scelta riduce la tutela, quindi la prende Franco Serra/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Autorizza la gravità più bassa' })).not.toBeInTheDocument();
  });

  it('più alta: vale subito', async () => {
    const { user } = renderApp(`/incidenti/${INC.supporto}`, U.paolo);
    const form = await openSeverity(user);
    await user.click(within(form).getByRole('radio', { name: /^Danno concreto/ }));
    expect(within(form).getByText(/più alta di oggi/)).toBeInTheDocument();
    await user.type(within(form).getByLabelText(/Che cosa è cambiato/), 'Alcuni clienti hanno perso un appuntamento medico.');
    await user.click(within(form).getByRole('button', { name: 'Alza la gravità' }));
    expect(await screen.findByText(/Gravità alzata a S1 – critica: vale subito/, { selector: '.sev-rev .notice' })).toBeInTheDocument();
    expect(incDb.incidents.get(INC.supporto)!.severity).toBe('s1');
  });

  it('senza nessuno che possa decidere la richiesta decade subito: si dice che resta tutto com’era e non si offre più di abbassarla', async () => {
    inactiveUsers.add(U.franco);
    inactiveUsers.add(U.roberto);
    const { user } = renderApp(`/incidenti/${INC.supporto}`, U.paolo);
    const form = await openSeverity(user);
    await user.click(within(form).getByRole('radio', { name: /^Pochi \(fino a 50\)/ }));
    await user.type(within(form).getByLabelText(/Che cosa è cambiato/), 'Clienti toccati molto meno del previsto.');
    await user.click(within(form).getByRole('button', { name: 'Chiedi la gravità più bassa' }));
    expect(await screen.findByText(/non c’è nessuno che possa deciderla\. Resta tutto com’era: resta la gravità più alta/, { selector: '.sev-rev .notice' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Rivedi la gravità' }));
    const again = screen.getByRole('form', { name: 'Rivedi la gravità' });
    await user.click(within(again).getByRole('radio', { name: /^Pochi \(fino a 50\)/ }));
    expect(within(again).getByRole('button', { name: 'Chiedi la gravità più bassa' })).toBeDisabled();
    // alzarla resta possibile
    await user.click(within(again).getByRole('radio', { name: /^Molti \(fino a 1\.000\)/ }));
    await user.click(within(again).getByRole('radio', { name: /^Danno concreto/ }));
    expect(within(again).getByRole('button', { name: 'Alza la gravità' })).toBeEnabled();
    // il server, a una nuova richiesta, risponde NO_DECIDER (nessuna nuova decadenza)
    const r = await fetch(`http://localhost/api/v1/incidents/${INC.supporto}/severity-revisions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Demo-User': U.paolo },
      body: JSON.stringify({ harmLevel: 2, extent: 2, reversibility: 2, rationale: 'Clienti toccati molto meno del previsto.' }),
    });
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe('NO_DECIDER');
  });
});

describe('0.9.7 · errori in parole', () => {
  it('NO_DECIDER: chi manca, che non si ripropone finché non cambia, che cosa resta', () => {
    const t = errorMessage(new ApiError(409, 'NO_DECIDER', 'x', { category: 'severity_downgrade', need: 'un CAIO attivo senza legami con l’incidente', lapsedTaskId: 't' }));
    expect(t).toBe('Non c’è nessuno che possa deciderla: serve un CAIO attivo senza legami con l’incidente. La stessa proposta è già decaduta per questo motivo: finché la situazione non cambia non si può riproporre. Resta: la gravità più alta, con i suoi termini.');
  });

  it('REDUCTION_REPEAT_LIMIT: il limite, quando si riapre, che alzare la tutela resta possibile', () => {
    const t = errorMessage(new ApiError(409, 'REDUCTION_REPEAT_LIMIT', 'x', { category: 'obligation_exclusion', count: 3, windowDays: 30 }));
    expect(t).toMatch(/già stata proposta 3 volte negli ultimi 30 giorni senza essere approvata: per ora non si può riproporre/);
    expect(t).toMatch(/Si potrà di nuovo quando la più vecchia di quelle proposte avrà più di 30 giorni, oppure se chi governa .* riapre le proposte con un motivo/);
    expect(t).toMatch(/Alzare la tutela resta sempre possibile: per esempio inviare la comunicazione\./);
  });

  it('SoD-RED-2 sulla decisione: riservata a chi, non puoi anche se è arrivata a te, chi decide', async () => {
    const inc = incDb.incidents.get(INC.supporto)!;
    const r = await fetch(`http://localhost/api/v1/incidents/${inc.id}/severity-revisions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Demo-User': U.paolo },
      body: JSON.stringify({ harmLevel: 2, extent: 2, reversibility: 2, rationale: 'Clienti toccati molto meno del previsto.' }),
    });
    const { taskId } = await r.json();
    // l'attività è stata assegnata a mano a Compliance, sotto il livello fissato alla nascita
    db.tasks.get(taskId)!.detail.assigneeId = U.laura;
    db.tasks.get(taskId)!.detail.assigneeName = 'Laura Conti';
    server.use(
      http.post('*/api/v1/tasks/:id/decision', () =>
        HttpResponse.json({ error: { code: 'SEGREGATION_OF_DUTIES', message: 'Abbassare la gravità di un incidente: il ruolo è sotto il livello a cui la decisione era affidata (CAIO o Vertice). Decide una persona ammessa dalla regola iniziale.', details: { rule: 'SoD-RED-2', taskId, category: 'severity_downgrade', why: 'il ruolo è sotto il livello a cui la decisione era affidata (CAIO o Vertice)' } } }, { status: 403 }),
      ),
    );
    const { user } = renderApp(`/attivita/${taskId}`, U.laura);
    await user.click(await screen.findByRole('button', { name: 'Mantieni la gravità' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), 'La gravità resta quella di prima.');
    await user.click(within(dialog).getByRole('button', { name: /e registra$/ }));
    await waitFor(() => expect(dialog).toHaveTextContent('Questa decisione è riservata a CAIO o vertice: non puoi prenderla tu anche se l’attività è arrivata a te.'));
    expect(dialog).toHaveTextContent(/La prende una persona con quel ruolo senza legami con il caso/);
    expect(dialog.textContent).not.toMatch(/SoD-/);
  });
});
