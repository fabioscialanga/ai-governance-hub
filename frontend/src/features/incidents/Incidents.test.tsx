import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { findMenuLink } from '../../test/menu';
import { db, SYS, TASK, U } from '../../mocks/data';
import { INC, INC_TASK, incDb } from '../../mocks/incidents';
import { apiRequest, setDemoUser } from '../../api/client';

/** Prepara lo stato chiamando le API simulate come farebbe un altro utente (prima di montare l'app). */
async function as<T>(userId: string, path: string, method = 'GET', body?: unknown): Promise<T> {
  setDemoUser(userId);
  try {
    return await apiRequest<T>(path, { method, body });
  } finally {
    setDemoUser(null);
  }
}

const DETECTION =
  'Nessun controllo confrontava le risposte con lo stato reale delle consegne; i reclami arrivano al customer care e non a chi gestisce il chatbot: il problema è emerso solo al terzo reclamo.';

/** Porta INC-2026-001 fino alle azioni: Paolo completa e invia l'analisi, Franco la valida. */
async function toActions() {
  const rca = await as<{ rootCauses: { id: string }[] }>(U.paolo, `/incidents/${INC.supporto}/rca`);
  await as(U.paolo, `/incidents/${INC.supporto}/rca`, 'PUT', {
    causeText: 'L’archivio da cui il chatbot prende le informazioni sulle consegne non è stato aggiornato dopo il cambio di corriere del 15 novembre.',
    rootCauses: rca.rootCauses.map((c) => ({ ...c })),
    detectionText: DETECTION,
    detectionGaps: [{ text: 'Nessun confronto periodico tra risposte e sistema spedizioni' }],
    vendorInvolved: false,
  });
  await as(U.paolo, `/incidents/${INC.supporto}/rca/submit`, 'POST', {});
  await as(U.franco, `/tasks/${INC_TASK.rcaValidate}/decision`, 'POST', { action: 'approve', rationale: 'Cause concrete e lacuna chiara.' });
  return as<{ rootCauses: { id: string }[]; detectionGaps: { id: string }[] }>(U.paolo, `/incidents/${INC.supporto}/rca`);
}

describe('Incidenti', () => {
  it('la voce di menu e «Segnala un problema» compaiono solo con il presidio attivo', async () => {
    renderApp('/', U.franco);
    const nav = screen.getByRole('navigation', { name: 'Navigazione principale' });
    expect(await within(nav).findByRole('link', { name: 'Incidenti' })).toHaveAttribute('href', '/incidenti');
    expect(await findMenuLink('Azioni')).toHaveAttribute('href', '/azioni');
    expect(screen.getByRole('button', { name: 'Segnala un problema' })).toBeInTheDocument();
  });

  it('senza il presidio (Beta) la pagina spiega che non è attivo e non c’è il pulsante di segnalazione', async () => {
    renderApp('/incidenti', U.anna);
    expect(await screen.findByText('Questo presidio non è attivo per la tua organizzazione.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Segnala un problema' })).not.toBeInTheDocument();
  });

  it('«Segnala un problema»: quattro campi, errori in parole semplici, conferma con chi classifica', async () => {
    const { user } = renderApp('/', U.davide);
    await user.click(await screen.findByRole('button', { name: 'Segnala un problema' }));
    const dialog = screen.getByRole('dialog', { name: 'Segnala un problema' });
    await user.click(within(dialog).getByRole('button', { name: 'Invia la segnalazione' }));
    expect(within(dialog).getByText('Scegli l’impiego dell’AI su cui hai notato il problema.')).toBeInTheDocument();
    expect(within(dialog).getByText(/«Non so» va bene/)).toBeInTheDocument();

    await waitFor(() => expect(within(dialog).getAllByRole('option').length).toBeGreaterThan(5));
    await user.selectOptions(within(dialog).getByLabelText('Su quale impiego dell’AI?'), SYS.supportoClienti);
    await user.type(within(dialog).getByLabelText('Che cosa è successo?'), 'Il chatbot ha dato a un dipendente un numero di telefono sbagliato.');
    await user.click(within(dialog).getByLabelText('Non so'));
    await user.click(within(dialog).getByRole('button', { name: 'Invia la segnalazione' }));

    const done = await screen.findByRole('dialog', { name: 'Segnalazione inviata' });
    expect(within(done).getByText(/la segnalazione su .* è registrata/)).toBeInTheDocument();
    expect(done.textContent).not.toMatch(/INC-/);
    expect(within(done).getByText(/La sta classificando Paolo Greco \(Security\) entro le/)).toBeInTheDocument();
    expect(within(done).getByRole('link', { name: 'Apri l’incidente' })).toBeInTheDocument();
  });

  it('Selezione CV: Paolo vede il conto alla rovescia e classifica; l’art. 26(5) risulta non ancora in vigore', async () => {
    const { user } = renderApp(`/incidenti/${INC.selezioneCv}`, U.paolo);
    expect(await screen.findByText('Tocca a te: classificare', { selector: '.sh__actor' })).toBeInTheDocument();
    expect(screen.getByText(/Scadenza: entro le .* \(mancano 6 ore\)/)).toBeInTheDocument();
    // la sezione della classificazione si apre da sola
    const form = screen.getByRole('form', { name: 'Classificazione dell’incidente' });
    expect(within(form).queryByText(/anche usandolo secondo le istruzioni/)).not.toBeInTheDocument();
    expect(within(form).getByText(/non vale ancora per questo impiego \(dal 2 dicembre 2027\)/)).toBeInTheDocument();

    await user.click(within(form).getByLabelText(/^Danno concreto: una decisione sbagliata con conseguenze/));
    await user.click(within(form).getByLabelText(/^Pochi \(fino a 50\)/));
    await user.click(within(form).getByLabelText(/^Sì, in breve/));
    expect(within(form).getByText('S2 – alta')).toBeInTheDocument();
    const group = (name: RegExp) => within(within(form).getByRole('group', { name }));
    await user.click(group(/incidente grave secondo l’AI Act/).getByLabelText('Da valutare (entro 24 ore)'));
    expect(within(form).getByText('S1 – critica')).toBeInTheDocument();
    await user.click(group(/Dati personali persi/).getByLabelText('No'));
    await user.click(within(form).getByLabelText(/Esito dannoso per le persone/));
    await user.type(within(form).getByLabelText(/Perché queste risposte/), 'Candidature estere penalizzate in modo sistematico.');
    await user.click(within(form).getByRole('button', { name: 'Conferma la classificazione' }));

    expect(await screen.findByText(/Classificazione registrata: S1 – critica/)).toBeInTheDocument();
    expect(await screen.findByText('Tocca a te: limitare il danno', { selector: '.sh__actor' })).toBeInTheDocument();
  });

  it('chi è responsabile del sistema non può classificare: la pagina lo dice invece di mostrare il pulsante', async () => {
    renderApp(`/incidenti/${INC.selezioneCv}`, U.giulia);
    expect(await screen.findByText('Segnalazione ricevuta', { selector: '.sh__actor' })).toBeInTheDocument();
    expect(screen.getByText(/Non puoi classificarlo tu perché sei responsabile di Selezione CV/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Classifica' })).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Classificazione dell’incidente' })).not.toBeInTheDocument();
  });

  it('Supporto Clienti: Franco aspetta Paolo, la pagina dice che manca la seconda metà; tre tempi misurati', async () => {
    renderApp(`/incidenti/${INC.supporto}`, U.franco);
    expect(await screen.findByText('In attesa di Paolo Greco', { selector: '.sh__actor' })).toBeInTheDocument();
    expect(screen.getByText(/Manca la seconda metà dell’analisi: perché i controlli non l’hanno rilevato prima/)).toBeInTheDocument();
    const times = screen.getByLabelText('I tre tempi dell’incidente');
    expect(within(times).getByText('dopo 2 ore')).toBeInTheDocument();
    expect(within(times).getByText('dopo 5 ore')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Valida/ })).not.toBeInTheDocument();
  });

  it('Paolo scrive l’analisi: se manca la seconda parte lo dice al clic, poi la invia', async () => {
    const { user } = renderApp(`/incidenti/${INC.supporto}`, U.paolo);
    expect(await screen.findByText('Tocca a te: perché è successo?', { selector: '.sh__actor' })).toBeInTheDocument();
    const send = await screen.findByRole('button', { name: 'Invia per la validazione' });
    await user.click(send);
    expect(await screen.findByText(/Manca la seconda parte: perché i controlli non l’hanno rilevato prima/)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Perché non ce ne siamo accorti prima'), DETECTION);
    await user.click(screen.getByRole('button', { name: 'Aggiungi una lacuna' }));
    await user.type(screen.getByLabelText('Lacune nei controlli 1'), 'I reclami non arrivano a chi gestisce il chatbot');
    await user.click(screen.getByRole('button', { name: 'Invia per la validazione' }));
    expect(await screen.findByText('Analisi inviata: ora la valida un’altra persona.')).toBeInTheDocument();
    expect(await screen.findByText('In attesa di Franco Serra', { selector: '.sh__actor' })).toBeInTheDocument();
  });

  it('validazione dell’analisi (AC.12): è una decisione; «Rimanda all’autore» chiede il motivo', async () => {
    const { user } = renderApp(`/attivita/${TASK.rca}`, U.franco);
    expect(await screen.findByRole('button', { name: 'Valida l’analisi' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Segna come completata' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Rimanda all’autore' }));
    const dialog = screen.getByRole('dialog', { name: 'Rimanda all’autore' });
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'Manca del tutto la seconda parte.');
    await user.click(within(dialog).getByRole('button', { name: 'Rimanda all’autore e registra' }));
    expect(within(dialog).getByText('Scegli il motivo del rinvio.')).toBeInTheDocument();
    await user.click(within(dialog).getByLabelText('Manca perché non ce ne siamo accorti'));
    await user.click(within(dialog).getByRole('button', { name: 'Rimanda all’autore e registra' }));
    expect(await screen.findByText('Decisione registrata: Rimanda all’autore.')).toBeInTheDocument();
  });

  it('azioni: chi le ha eseguite non le verifica, e la pagina dice chi può; il verificatore aspetta la fine dell’osservazione', async () => {
    const rca = await toActions();
    const created = await as<{ action: { id: string } }>(U.paolo, '/actions', 'POST', {
      originType: 'incident', originId: INC.supporto, kind: 'corrective', addresses: 'cause', addressesRef: rca.rootCauses[0].id,
      title: 'Aggiornare l’archivio del chatbot a ogni modifica dei listini di consegna', ownerId: U.laura, dueDate: '2099-12-15',
      closureCriterion: 'Per un mese ogni modifica dei listini è recepita entro un giorno lavorativo', expectedEvidence: 'procedura approvata e registro di dicembre', verifierId: U.franco,
    });
    const id = created.action.id;
    // la prova si inserisce direttamente nei dati simulati (il caricamento multipart non passa dal fetch di Node nei test)
    incDb.actions.get(id)!.proofs.push({ documentId: 'doc-1', filename: 'procedura.pdf', sha256: 'ab'.repeat(32), mimeType: 'application/pdf', sizeBytes: 9, uploadedBy: U.laura, uploadedAt: new Date().toISOString(), note: null });
    await as(U.laura, `/actions/${id}/declare-done`, 'POST', { rationale: 'Procedura approvata e applicata.' });

    const first = renderApp(`/azioni/${id}`, U.laura);
    expect(await screen.findByText(/Non puoi verificare questa azione perché l’hai eseguita tu: può farlo Franco Serra/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verifica' })).not.toBeInTheDocument();
    expect(screen.getByText(/fissato alla creazione, non si modifica/)).toBeInTheDocument();
    first.unmount();

    renderApp(`/azioni/${id}`, U.franco);
    expect(await screen.findByText(/^Da verificare dal /, { selector: '.sh__actor' })).toBeInTheDocument();
    expect(screen.getByText(/prima non si può verificare l’effetto/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verifica' })).not.toBeInTheDocument();
  });

  it('registro delle azioni e «Le mie attività»: Laura trova la sua azione con scadenza e verificatore', async () => {
    const rca = await toActions();
    await as(U.paolo, '/actions', 'POST', {
      originType: 'incident', originId: INC.supporto, kind: 'detective', addresses: 'detection_gap', addressesRef: rca.detectionGaps[0].id,
      title: 'Confrontare ogni settimana 20 risposte con il sistema spedizioni', ownerId: U.laura, dueDate: '2099-12-15',
      closureCriterion: 'Quattro confronti settimanali registrati senza scostamenti', expectedEvidence: 'registro dei confronti', verifierId: U.franco,
    });
    const page = renderApp('/azioni', U.laura);
    const list = await screen.findByRole('list', { name: 'Da fare da me' });
    expect(within(list).getByText(/^Confrontare ogni settimana 20 risposte/)).toBeInTheDocument();
    expect(within(list).getByText(/^dall’incidente «.+» · responsabile Laura Conti · verifica Franco Serra/)).toBeInTheDocument();
    page.unmount();

    renderApp('/attivita', U.laura);
    // G1: il titolo dice «esegui l’azione «…»» (la storia in parole comuni)
    expect(await screen.findByText(/esegui l’azione «confrontare ogni settimana 20 risposte con il sistema spedizioni»/)).toBeInTheDocument();
  });

  it('a presidio spento l’incidente resta leggibile in sola lettura, senza menu né pulsanti', async () => {
    const mod = db.tenants['10000000-0000-4000-8000-000000000001'].modules.find((m: { key: string }) => m.key === 'incidents');
    mod.active = false;
    renderApp(`/incidenti/${INC.supporto}`, U.paolo);
    expect(await screen.findByText(/l’incidente resta consultabile ma non si può portare avanti/)).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Navigazione principale' });
    expect(within(nav).queryByRole('link', { name: 'Incidenti' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Segnala un problema' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invia per la validazione' })).not.toBeInTheDocument();
  });

  it('«Le mie attività» mostra il termine in ore per la classificazione («mancano 6 ore»)', async () => {
    renderApp('/attivita', U.paolo);
    const card = (await screen.findByText('Selezione CV: classifica la gravità dell’incidente e scegli chi lo segue')).closest('a')!;
    expect(card).toHaveTextContent('mancano 6 ore');
    expect(card).toHaveTextContent('Classifica l’incidente');
  });
});

describe('Notifiche e dashboard', () => {
  it('la campanella mostra le notifiche da leggere e porta alla pagina giusta', async () => {
    const { user } = renderApp('/', U.paolo);
    const bell = await screen.findByRole('button', { name: /Notifiche: \d+ da leggere/ });
    await user.click(bell);
    const dialog = screen.getByRole('dialog', { name: 'Notifiche' });
    await user.click(within(dialog).getByRole('button', { name: /Classificare la gravità/ }));
    // la notifica porta all'attività, che a sua volta porta all'incidente
    expect(await screen.findByRole('link', { name: 'Classifica l’incidente' })).toHaveAttribute('href', `/incidenti/${INC.selezioneCv}`);
  });

  it('dashboard: riquadro Incidenti con lo stato in una frase', async () => {
    renderApp('/', U.franco);
    const card = await screen.findByRole('region', { name: 'Incidenti' });
    expect(within(card).getByText(/2 incidenti aperti, uno ancora da classificare; 1 di gravità alta o critica\./)).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Apri gli incidenti' })).toHaveAttribute('href', '/incidenti');
  });
});
