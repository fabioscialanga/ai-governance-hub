import { describe, expect, it } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { db, SYS, TASK, U, userById } from '../../mocks/data';
import { renderApp } from '../../test/render';

const factOf = (systemId: string, key: string) =>
  db.systems.get(systemId)!.card.profile.facts.find((f: { key: string }) => f.key === key);

/** Rinaldi (responsabile di Analisi Documenti) dichiara che nessun fornitore tratta dati per nostro conto. */
async function declareNoProcessor(user: ReturnType<typeof renderApp>['user']) {
  await user.click(await screen.findByRole('tab', { name: 'Che cos’è' }));
  await user.click(await screen.findByRole('button', { name: 'Modifica le risposte' }));
  const dialog = screen.getByRole('dialog', { name: 'Domande sull’impiego' });
  const q = within(dialog).getByRole('group', { name: /fornitore esterno tratta dati personali/ });
  await user.click(within(q).getByRole('radio', { name: 'No' }));
  await user.click(within(dialog).getByRole('button', { name: 'Continua (1)' }));
  const why = screen.getByRole('dialog', { name: 'Perché cambiano queste risposte' });
  await user.type(within(why).getByLabelText(/Motivazione/), 'Il fornitore non tratta più dati per nostro conto.');
  await user.click(within(why).getByRole('button', { name: 'Salva le risposte' }));
  return screen.findByRole('dialog', { name: 'Risposte in attesa di conferma' });
}

describe('Dichiarazioni che riducono obblighi', () => {
  it('chi dichiara vede che la risposta è registrata ma attende conferma, da chi e che cosa vale intanto', async () => {
    const { user } = renderApp(`/sistemi/${SYS.analisi}`, U.rinaldi);
    const done = await declareNoProcessor(user);
    expect(done).toHaveTextContent('vale solo dopo la conferma di Laura Conti');
    expect(done).toHaveTextContent('Intanto valgono le risposte e gli obblighi di prima');
    expect(done).toHaveTextContent('da «sì» a «no»');
    expect(await within(done).findByText(/GDPR art\. 28 — /)).toBeInTheDocument();
    await user.click(within(done).getByRole('button', { name: 'Chiudi' }));
    expect(await screen.findByRole('heading', { name: 'La tua dichiarazione aspetta la conferma di Laura Conti' })).toBeInTheDocument();
    // finché non si conferma vale il dato di prima
    expect(factOf(SYS.analisi, 'system.usesExternalProcessor').value).toBe(true);
    expect(factOf(SYS.analisi, 'system.usesExternalProcessor').pendingValue).toBe(false);
  });

  it('un’altra persona conferma: gli obblighi si ricalcolano', async () => {
    const first = renderApp(`/sistemi/${SYS.analisi}`, U.rinaldi);
    await declareNoProcessor(first.user);
    cleanup();
    const taskId = db.systems.get(SYS.analisi)!.card.pendingDeclaration.taskId;
    const { user } = renderApp(`/attivita/${taskId}`, U.laura);
    expect(await screen.findByText(/Leggere la dichiarazione qui sotto/)).toBeInTheDocument();
    expect(await screen.findByText(/Perché lo dichiara:/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Conferma la dichiarazione' }));
    const dialog = screen.getByRole('dialog', { name: 'Conferma la dichiarazione' });
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'Verificato con il fornitore.');
    await user.click(within(dialog).getByRole('button', { name: 'Conferma la dichiarazione e registra' }));
    expect(await screen.findByText('Decisione registrata: Conferma la dichiarazione.')).toBeInTheDocument();
    expect(factOf(SYS.analisi, 'system.usesExternalProcessor').value).toBe(false);
    expect(db.systems.get(SYS.analisi)!.chain.rows.some((r: { requirement: { code: string } }) => r.requirement.code === 'GDPR-28')).toBe(false);
  });

  it('il rifiuto non cambia nulla; il ritiro annulla la proposta', async () => {
    const first = renderApp(`/sistemi/${SYS.analisi}`, U.rinaldi);
    await declareNoProcessor(first.user);
    cleanup();
    const taskId = db.systems.get(SYS.analisi)!.card.pendingDeclaration.taskId;
    const { user } = renderApp(`/attivita/${taskId}`, U.laura);
    await user.click(await screen.findByRole('button', { name: 'Respingi la dichiarazione' }));
    const dialog = screen.getByRole('dialog', { name: 'Respingi la dichiarazione' });
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'Il fornitore tratta ancora i dati.');
    await user.click(within(dialog).getByRole('button', { name: 'Respingi la dichiarazione e registra' }));
    expect(await screen.findByText('Decisione registrata: Respingi la dichiarazione.')).toBeInTheDocument();
    expect(factOf(SYS.analisi, 'system.usesExternalProcessor').value).toBe(true);
    expect(db.systems.get(SYS.analisi)!.card.pendingDeclaration).toBeNull();

    cleanup();
    const again = renderApp(`/sistemi/${SYS.analisi}`, U.rinaldi);
    const res = await declareNoProcessor(again.user);
    await again.user.click(within(res).getByRole('button', { name: 'Chiudi' }));
    await again.user.click(await screen.findByRole('button', { name: 'Ritira la dichiarazione' }));
    const w = screen.getByRole('dialog', { name: 'Ritira la dichiarazione' });
    await again.user.type(within(w).getByLabelText(/Motivazione/), 'Mi sono sbagliato, c’è ancora.');
    await again.user.click(within(w).getByRole('button', { name: 'Ritira e registra' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ritira la dichiarazione' })).not.toBeInTheDocument());
    expect(db.systems.get(SYS.analisi)!.card.pendingDeclaration).toBeNull();
  });

  it('due dichiarazioni successive si uniscono nella stessa proposta, con una nuova verifica', async () => {
    const first = renderApp(`/sistemi/${SYS.analisi}`, U.rinaldi);
    await declareNoProcessor(first.user);
    const d1 = db.systems.get(SYS.analisi)!.card.pendingDeclaration;
    const firstTask = d1.taskId;
    cleanup();
    const { user } = renderApp(`/sistemi/${SYS.analisi}`, U.rinaldi);
    await user.click(await screen.findByRole('tab', { name: 'Che cos’è' }));
    await user.click(await screen.findByRole('button', { name: 'Modifica le risposte' }));
    const dialog = screen.getByRole('dialog', { name: 'Domande sull’impiego' });
    await user.click(within(within(dialog).getByRole('group', { name: /dialoga direttamente con le persone/ })).getByRole('radio', { name: 'Sì' }));
    await user.click(within(dialog).getByRole('button', { name: 'Continua (1)' }));
    const why = screen.getByRole('dialog', { name: 'Perché cambiano queste risposte' });
    await user.type(within(why).getByLabelText(/Motivazione/), 'Ora risponde anche ai clienti.');
    await user.click(within(why).getByRole('button', { name: 'Salva le risposte' }));
    await screen.findByRole('dialog', { name: /Risposte/ });
    const d2 = db.systems.get(SYS.analisi)!.card.pendingDeclaration;
    expect(d2.id).toBe(d1.id);
    expect(db.tasks.get(firstTask)!.detail.outcome).toBe('declaration_updated');
  });

  it('spiega DECLARATION_STALE in parole semplici', async () => {
    const first = renderApp(`/sistemi/${SYS.analisi}`, U.rinaldi);
    await declareNoProcessor(first.user);
    cleanup();
    server.use(
      http.post('*/api/v1/tasks/:id/decision', () =>
        HttpResponse.json({ error: { code: 'DECLARATION_STALE', message: 'stale', details: { removed: ['GDPR-35'], postponed: [] } } }, { status: 409 }),
      ),
    );
    const taskId = db.systems.get(SYS.analisi)!.card.pendingDeclaration.taskId;
    const { user } = renderApp(`/attivita/${taskId}`, U.laura);
    await user.click(await screen.findByRole('button', { name: 'Conferma la dichiarazione' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'Verificato con il fornitore.');
    await user.click(within(dialog).getByRole('button', { name: 'Conferma la dichiarazione e registra' }));
    expect(await within(dialog).findByText(/Nel frattempo i dati sono cambiati/)).toBeInTheDocument();
    expect(await within(dialog).findByText(/Toglierebbe anche: GDPR art\. 35 — /)).toBeInTheDocument();
    expect(within(dialog).getByText(/La proposta resta aperta/)).toBeInTheDocument();
  });

  it('una risposta che scioglie un dubbio vale subito e chiude da sola l’attività collegata', async () => {
    const { user } = renderApp(`/sistemi/${SYS.smarthub}`);
    await user.click(await screen.findByRole('button', { name: 'Rispondi alle domande' }));
    const dialog = screen.getByRole('dialog', { name: 'Domande sull’impiego' });
    await user.click(within(within(dialog).getByRole('group', { name: /prima verifica privacy/i })).getByRole('radio', { name: 'Sì' }));
    await user.click(within(dialog).getByRole('button', { name: 'Continua (1)' }));
    const why = screen.getByRole('dialog', { name: 'Perché cambiano queste risposte' });
    await user.type(within(why).getByLabelText(/Motivazione/), 'Screening DPIA completato dal DPO.');
    await user.click(within(why).getByRole('button', { name: 'Salva le risposte' }));
    const done = await screen.findByRole('dialog', { name: 'Risposte salvate' });
    expect(done).toHaveTextContent('Le risposte valgono già');
    expect(done).toHaveTextContent('si è chiusa da sola');
    expect(db.tasks.get(TASK.dpiaScreening)!.detail.outcome).toBe('fact_resolved');
  });
});

describe('Disattivare un presidio richiede una seconda persona', () => {
  it('il CAIO chiede, il presidio resta attivo; Compliance conferma e il presidio si spegne', async () => {
    const first = renderApp('/presidi', U.franco);
    await first.user.click(await screen.findByRole('button', { name: 'Disattiva Incidenti' }));
    const dialog = screen.getByRole('dialog', { name: 'Disattiva «Incidenti»' });
    expect(dialog).toHaveTextContent('va confermata da una seconda persona');
    await first.user.type(within(dialog).getByLabelText(/Motivazione/), 'Usiamo il ticketing aziendale.');
    await first.user.click(within(dialog).getByRole('button', { name: 'Chiedi la disattivazione' }));
    expect(await screen.findByText(/Richiesta registrata: «Incidenti» resta attivo/)).toBeInTheDocument();
    expect(await screen.findByText(/Disattivazione richiesta da Franco Serra/)).toBeInTheDocument();
    const alfa = db.tenants[userById(U.franco)!.tenantId];
    const mod = alfa.modules.find((m: { key: string }) => m.key === 'incidents');
    expect(mod.active).toBe(true);
    cleanup();

    const { user } = renderApp(`/attivita/${mod.pendingChange.taskId}`, U.laura);
    await user.click(await screen.findByRole('button', { name: 'Conferma la disattivazione' }));
    const d2 = screen.getByRole('dialog', { name: 'Conferma la disattivazione' });
    await user.type(within(d2).getByLabelText(/Motivazione/), 'Confermo il passaggio al ticketing.');
    await user.click(within(d2).getByRole('button', { name: 'Conferma la disattivazione e registra' }));
    expect(await screen.findByText('Decisione registrata: Conferma la disattivazione.')).toBeInTheDocument();
    expect(mod.active).toBe(false);
  });

  it('la storia dell’organizzazione è per CAIO e auditor', async () => {
    renderApp('/storia', U.franco);
    expect(await screen.findByRole('heading', { level: 1, name: 'Storia dell’organizzazione' })).toBeInTheDocument();
    expect((await screen.findAllByRole('listitem')).length).toBeGreaterThan(3);
    cleanup();
    renderApp('/storia', U.laura);
    expect(await screen.findByText('Questa pagina è riservata al CAIO e agli auditor.')).toBeInTheDocument();
  });
});
