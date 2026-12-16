import { describe, expect, it } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { db, TASK, U, userById } from '../../mocks/data';

const userTenant = (id: string) => userById(id)!.tenantId;
import { renderApp } from '../../test/render';

describe('Le mie attività', () => {
  it('elenca le attività raggruppate e filtra per stato', async () => {
    const { user } = renderApp('/attivita');
    expect(await screen.findByRole('heading', { name: 'Richiedono una tua decisione' })).toBeInTheDocument();
    const list = screen.getByRole('region', { name: 'Elenco attività' });
    // 7 con la richiesta di strumento raccontata da Vendite (Usi non autorizzati, shadow-0.1.0)
    expect(within(list).getAllByRole('link')).toHaveLength(7);
    expect(screen.getByRole('button', { name: 'Da fare · 7' })).toHaveAttribute('aria-pressed', 'true');
    // Blocco 3: ogni riga dice che cosa, perché, entro quando, e ha il verbo del pulsante
    const first = within(list).getAllByRole('link')[0];
    expect(first).toHaveTextContent('Analisi Documenti: decidi se accettare il rischio che resta dopo la modifica');
    expect(first).toHaveTextContent(/Perché: Se non decidi/);
    expect(first).toHaveTextContent(/(Scaduta|Entro) (il|l’)/);
    expect(first).toHaveTextContent(/Decidi sul rischio$/);
    // niente passi né codici interni nella riga
    expect(list).not.toHaveTextContent(/Passo \d+ di \d+/);
    expect(list).not.toHaveTextContent(/\b(AZ|DP|SA)-\d/);

    await user.click(screen.getByRole('button', { name: /In attesa di altri/ }));
    expect(await within(list).findByText('Analisi Documenti: caricare la valutazione d’impatto privacy (DPIA) aggiornata')).toBeInTheDocument();
    expect(within(list).getAllByText('Tocca a Marco Rinaldi: tu non devi fare niente.').length).toBeGreaterThan(0);
  });

  it('Blocco 3: in «In attesa di altri» il dettaglio dice chi deve farlo e che tu non devi fare niente', async () => {
    const { user } = renderApp('/attivita?filtro=waiting');
    const list = await screen.findByRole('region', { name: 'Elenco attività' });
    await user.click(await within(list).findByText('Analisi Documenti: caricare la valutazione d’impatto privacy (DPIA) aggiornata'));
    const brief = await screen.findByLabelText('In breve');
    expect(brief).toHaveTextContent('Chi deve farlo');
    expect(brief).not.toHaveTextContent('Cosa devi fare');
    expect(brief).toHaveTextContent(/Tocca a Marco Rinaldi.*Tu non devi fare niente/);
  });

  it('Blocco 3: l’intestazione dice quante cose ci sono e da quale cominciare', async () => {
    renderApp('/attivita');
    expect(await screen.findByText(/^7 attività da completare\. Prima le decisioni, poi le scadenze\.$/)).toBeInTheDocument();
    // G1: «Tocca a te» non ripete il titolo della prima scheda: dice da dove partire
    const row = screen.getByText(/^Tocca a te: /, { selector: '.sh__actor' });
    expect(row).toHaveTextContent(/parti dalla prima dell’elenco|parti da quella/);
    expect(row).not.toHaveTextContent('rischio residuo');
  });

  it('"Approva" è disattivato se una condizione non è soddisfatta; le condizioni rinviabili sono spiegate', async () => {
    const { user } = renderApp(`/attivita/${TASK.riskAcceptance}`);
    const approve = await screen.findByRole('button', { name: 'Approva' });
    expect(approve).toHaveAttribute('aria-disabled', 'true');
    // In alto, in parole semplici: che cosa ti si chiede e che cosa manca
    const brief = screen.getByLabelText('In breve');
    expect(brief).toHaveTextContent('Cosa devi fare');
    expect(brief).toHaveTextContent('DPIA aggiornata — si può rinviare approvando con condizioni');
    expect(approve).toHaveAccessibleDescription(/si attiva quando tutte le condizioni sono soddisfatte/);
    expect(screen.getByText(/Rinviabile: si può procedere con «Approva con condizioni»/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approva con condizioni' })).not.toHaveAttribute('aria-disabled');
    await user.click(approve);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('"Approva con condizioni" supera le condizioni rinviabili e registra la decisione', async () => {
    const { user } = renderApp(`/attivita/${TASK.riskAcceptance}`);
    await user.click(await screen.findByRole('button', { name: 'Approva con condizioni' }));
    const dialog = screen.getByRole('dialog', { name: 'Approva con condizioni' });
    expect((within(dialog).getByLabelText(/^Condizioni/) as HTMLTextAreaElement).value).toContain('DPIA aggiornata');
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'Approvo: la DPIA va aggiornata entro 30 giorni.');
    await user.click(within(dialog).getByRole('button', { name: 'Approva con condizioni e registra' }));
    expect(await screen.findByText('Decisione registrata: Approva con condizioni.')).toBeInTheDocument();
    expect(db.tasks.get(TASK.riskAcceptance)!.detail.status).toBe('done');
    // la conferma è in fondo ai pulsanti: va in vista e prende il fuoco (sul telefono la pagina è lunga)
    await waitFor(() => expect(document.activeElement).toHaveTextContent('Decisione registrata: Approva con condizioni.'));
  });

  it('con un’attività aperta c’è «← Torna alle N attività» per tornare all’elenco (sul telefono si vede una cosa alla volta)', async () => {
    renderApp(`/attivita/${TASK.riskAcceptance}`);
    expect(await screen.findByRole('link', { name: /^← (Torna alle \d+ attività|Torna all’attività)$/ })).toHaveAttribute('href', '/attivita');
  });

  it('ogni azione chiede una motivazione obbligatoria prima di inviare', async () => {
    const { user } = renderApp(`/attivita/${TASK.riskAcceptance}`);
    await user.click(await screen.findByRole('button', { name: 'Richiedi integrazione' }));
    const dialog = screen.getByRole('dialog', { name: 'Richiedi integrazione' });
    await user.click(within(dialog).getByRole('button', { name: 'Richiedi integrazione e registra' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('La motivazione è obbligatoria.');
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'Serve la DPIA aggiornata al nuovo modello.');
    await user.click(within(dialog).getByRole('button', { name: 'Richiedi integrazione e registra' }));
    expect(await screen.findByText('Decisione registrata: Richiedi integrazione.')).toBeInTheDocument();
  });

  it('mostra il motivo del 409 GATE_NOT_SATISFIED restituito dal server (forma reale di details.unmet)', async () => {
    server.use(
      http.post('*/api/v1/tasks/:id/decision', () =>
        HttpResponse.json(
          {
            error: {
              code: 'GATE_NOT_SATISFIED',
              message: 'Condizioni del gate non soddisfatte: la transizione è bloccata',
              details: { unmet: [{ key: 'dpia_updated', label: 'DPIA aggiornata', detail: 'Versione in archivio precedente al workflow.' }] },
            },
          },
          { status: 409 },
        ),
      ),
    );
    const { user } = renderApp(`/attivita/${TASK.vendorRenewal}`);
    const approve = await screen.findByRole('button', { name: 'Approva' });
    expect(approve).not.toHaveAttribute('aria-disabled');
    await user.click(approve);
    const dialog = screen.getByRole('dialog', { name: 'Approva' });
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'Storico SLA sufficiente per partire.');
    await user.click(within(dialog).getByRole('button', { name: 'Approva e registra' }));
    const alert = (await within(dialog).findByText(/il gate non è soddisfatto/)).closest('[role="alert"]');
    expect(alert).toHaveTextContent('DPIA aggiornata: Versione in archivio precedente al workflow.');
  });

  // Contratto 0.7.0 (AC.12): «Validare l'analisi delle cause» (TASK.rca) è diventata una decisione; il caso
  // dell'attività operativa bloccata dal gate si prova sull'altra attività operativa del seed (screening DPIA).
  it('un’attività operativa si completa con "complete"; il 409 del gate viene spiegato', async () => {
    const { user } = renderApp(`/attivita/${TASK.dpiaScreening}`);
    await user.click(await screen.findByRole('button', { name: 'Segna come completata' }));
    const dialog = screen.getByRole('dialog', { name: 'Segna come completata' });
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'Screening DPIA completato dal team.');
    await user.click(within(dialog).getByRole('button', { name: 'Completa e registra' }));
    const alert = (await within(dialog).findByText(/il gate non è soddisfatto/)).closest('[role="alert"]');
    expect(alert).toHaveTextContent('evidenza verificata per ogni obbligo in vigore');
  });

  it('mostra il motivo del 403 SEGREGATION_OF_DUTIES (chi ha valutato non approva)', async () => {
    const { user } = renderApp(`/attivita/${TASK.fria}`, U.laura);
    await user.click(await screen.findByRole('button', { name: 'Approva' }));
    const dialog = screen.getByRole('dialog', { name: 'Approva' });
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'FRIA completa, approvo la valutazione.');
    await user.click(within(dialog).getByRole('button', { name: 'Approva e registra' }));
    expect(await within(dialog).findByText(/Segregazione dei ruoli/)).toBeInTheDocument();
    expect(db.tasks.get(TASK.fria)!.detail.status).toBe('open');
  });

  it('un’attività di un presidio disattivato resta visibile ma non si può portare avanti', async () => {
    const alfa = db.tenants[userTenant(U.franco)];
    alfa.modules.find((m) => m.key === 'vendors').active = false;
    renderApp(`/attivita/${TASK.vendorRenewal}`);
    expect(await screen.findByText(/presidio «Fornitori», che ora non è attivo/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approva' })).not.toBeInTheDocument();
  });

  it('un’attività di revisione mostra l’evidenza e si chiude con la revisione (POST /evidence/:id/review)', async () => {
    const { user } = renderApp('/attivita/40000000-0000-4000-8000-000000000010', U.laura);
    expect(await screen.findByText('Documento da verificare')).toBeInTheDocument();
    expect(await screen.findByText(/caricata da Davide Ruggiero/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Approva il documento' }));
    const dialog = screen.getByRole('dialog', { name: 'Approva il documento' });
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'Registro completo e coerente con il percorso.');
    await user.click(within(dialog).getByRole('button', { name: 'Approva e registra' }));
    expect(await screen.findByText('Documento approvato e registrato.')).toBeInTheDocument();
  });

  it('"Aggiungi come condizione" precompila le condizioni ma non invia nulla da sola', async () => {
    const { user } = renderApp(`/attivita/${TASK.riskAcceptance}`);
    const proposal = await screen.findByRole('region', { name: /Proposta dell’assistente/ });
    expect(within(proposal).getByText(/non è una decisione/)).toBeInTheDocument();
    await user.click(within(proposal).getByRole('button', { name: 'Aggiungi come condizione' }));
    const dialog = screen.getByRole('dialog', { name: 'Approva con condizioni' });
    expect((within(dialog).getByLabelText(/^Condizioni/) as HTMLTextAreaElement).value).toContain('clausole di recesso');
    expect(Object.values(db.tenants).flatMap((t) => t.proposals).find((p) => p.title.includes('clausole di recesso'))!.status).toBe('draft');
  });
});

describe('Le mie attività: paginazione (0.6.1)', () => {
  it('mostra il totale e carica le altre pagine con il cursore', async () => {
    const all = Array.from({ length: 60 }, (_, i) => ({
      id: `e0000000-0000-4000-8000-${String(i).padStart(12, '0')}`, kind: i < 3 ? 'decision' : 'action', category: 'evidence', module: 'registry',
      title: `Attività numero ${i + 1}`, summaryTitle: null, context: 'Prova', note: null, dueDate: '2026-12-20', status: 'open', outcome: null,
      systemId: null, systemName: null, workflowId: null, workflowType: null, currentStep: null, totalSteps: null, stepLabel: null, unmetConditions: 0,
      assigneeId: U.franco, assigneeName: 'Franco Serra', requestedByName: null, wizardSessionId: null, createdAt: null, completedAt: null,
    }));
    server.use(
      http.get('*/api/v1/tasks', ({ request }) => {
        const url = new URL(request.url);
        const start = Number(url.searchParams.get('cursor') ?? 0);
        const limit = Number(url.searchParams.get('limit') ?? 100);
        const headers: Record<string, string> = { 'X-Total-Count': String(all.length) };
        if (start + limit < all.length) headers['X-Next-Cursor'] = String(start + limit);
        return HttpResponse.json(all.slice(start, start + limit), { headers });
      }),
    );
    const { user } = renderApp('/attivita');
    expect(await screen.findByText('Ne vedi 50 su 60: prima le decisioni, poi per scadenza.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Da fare · 60/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Mostra altre 10' }));
    expect(await screen.findByText('Attività numero 60')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mostra altre/ })).not.toBeInTheDocument();
  });
});
