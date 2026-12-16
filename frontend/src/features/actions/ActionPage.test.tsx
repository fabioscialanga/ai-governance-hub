import { describe, expect, it } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { U } from '../../mocks/data';
import { INC, INC_TASK, incDb } from '../../mocks/incidents';
import { apiRequest, setDemoUser } from '../../api/client';

/** Chiama le API simulate come farebbe un altro utente. */
async function as<T>(userId: string, path: string, method = 'GET', body?: unknown): Promise<T> {
  setDemoUser(userId);
  try {
    return await apiRequest<T>(path, { method, body });
  } finally {
    setDemoUser(null);
  }
}

/** Porta INC-2026-001 fino alle azioni e crea un'azione di Laura, verificata da Franco (CAIO: un auditor verifica solo le azioni dei rilievi, audit-0.6.0), senza periodo di osservazione. */
async function newAction(): Promise<string> {
  const rca = await as<{ rootCauses: { id: string }[] }>(U.paolo, `/incidents/${INC.supporto}/rca`);
  await as(U.paolo, `/incidents/${INC.supporto}/rca`, 'PUT', {
    causeText: 'L’archivio da cui il chatbot prende le informazioni sulle consegne non è stato aggiornato dopo il cambio di corriere.',
    rootCauses: rca.rootCauses.map((c) => ({ ...c })),
    detectionText: 'Nessun controllo confrontava le risposte con lo stato reale delle consegne: il problema è emerso solo al terzo reclamo dei clienti.',
    detectionGaps: [{ text: 'Nessun confronto periodico tra risposte e sistema spedizioni' }],
    vendorInvolved: false,
  });
  await as(U.paolo, `/incidents/${INC.supporto}/rca/submit`, 'POST', {});
  await as(U.franco, `/tasks/${INC_TASK.rcaValidate}/decision`, 'POST', { action: 'approve', rationale: 'Cause concrete e lacuna chiara.' });
  const created = await as<{ action: { id: string } }>(U.paolo, '/actions', 'POST', {
    originType: 'incident', originId: INC.supporto, kind: 'corrective', addresses: 'cause', addressesRef: rca.rootCauses[0].id,
    title: 'Aggiornare l’archivio del chatbot a ogni modifica dei listini di consegna', ownerId: U.laura, dueDate: '2099-12-15',
    closureCriterion: 'Per un mese ogni modifica dei listini è recepita entro un giorno lavorativo', expectedEvidence: 'procedura approvata', verifierId: U.franco,
  });
  const id = created.action.id;
  const a = incDb.actions.get(id)!;
  a.observationDays = 0;
  // la prova si inserisce direttamente nei dati simulati (il caricamento multipart non passa dal fetch di Node nei test)
  a.proofs.push({ documentId: 'doc-1', filename: 'procedura.pdf', sha256: 'ab'.repeat(32), mimeType: 'application/pdf', sizeBytes: 9, uploadedBy: U.laura, uploadedAt: new Date().toISOString(), note: null });
  return id;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Pagina dell’azione', () => {
  it('se l’azione viene dichiarata eseguita mentre la pagina è aperta, chi verifica vede subito «Verifica»', async () => {
    const id = await newAction();
    const { client } = renderApp(`/azioni/${id}`, U.franco);
    expect(await screen.findByText(/^In attesa di Laura/, { selector: '.sh__actor' })).toBeInTheDocument();

    // Laura dichiara eseguita dopo che la pagina di Franco è stata aperta: la fine dell'osservazione è dopo il montaggio
    await pause(5);
    await as(U.laura, `/actions/${id}/declare-done`, 'POST', { rationale: 'Procedura approvata e applicata.', verifierId: U.franco });
    setDemoUser(U.franco); // l'app aperta resta di Franco
    await act(() => client.invalidateQueries());

    expect(await screen.findByRole('button', { name: 'Verifica' })).toBeInTheDocument();
    expect(screen.queryByText(/prima non si può verificare l’effetto/)).not.toBeInTheDocument();
  });

  it('quando finisce l’osservazione, tornando sulla finestra compare «Verifica» senza ricaricare', async () => {
    const id = await newAction();
    await as(U.laura, `/actions/${id}/declare-done`, 'POST', { rationale: 'Procedura approvata e applicata.', verifierId: U.franco });
    // l'osservazione finisce fra poco: la pagina si apre prima
    incDb.actions.get(id)!.declaredDoneAt = new Date(Date.now() + 1500).toISOString();
    renderApp(`/azioni/${id}`, U.franco);
    expect(await screen.findByText(/^Da verificare dal /, { selector: '.sh__actor' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verifica' })).not.toBeInTheDocument();

    await act(() => pause(1600));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(await screen.findByRole('button', { name: 'Verifica' })).toBeInTheDocument();
    expect(screen.getByText('Tocca a te: verificare', { selector: '.sh__actor' })).toBeInTheDocument();
  });

  it('cambiando utente dal menu non resta l’avviso dell’utente precedente', async () => {
    const id = await newAction();
    const { user } = renderApp(`/azioni/${id}`, U.laura);
    expect(await screen.findByText(/^Tocca a te/, { selector: '.sh__actor' })).toBeInTheDocument();

    await user.click(screen.getByText('Non ce la fai entro la scadenza?'));
    await user.click(screen.getByRole('button', { name: 'Chiedi un rinvio' }));
    const dialog = screen.getByRole('dialog', { name: 'Chiedi un rinvio' });
    fireEvent.change(within(dialog).getByLabelText('Nuova scadenza'), { target: { value: '2100-01-15' } });
    await user.type(within(dialog).getByLabelText('Motivazione (obbligatoria)'), 'Serve il parere del fornitore del chatbot.');
    await user.click(within(dialog).getByRole('button', { name: 'Chiedi il rinvio' }));
    // 0.10.0: chi approva il rinvio lo dice il server prima (`nextPostponement`), e il messaggio lo ripete
    const notice = /^Rinvio chiesto: ora decide [A-Z][a-z]+ [A-Z][a-z]+\. Nel frattempo vale la scadenza attuale\.$/;
    expect(await screen.findByText(notice)).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Utente demo'), U.elena);
    expect(await screen.findByText(/^In attesa di Laura/, { selector: '.sh__actor' })).toBeInTheDocument();
    expect(screen.queryByText(notice)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/fissato alla creazione/)).toBeInTheDocument());
    expect(screen.queryByText(notice)).not.toBeInTheDocument();
  });
});
