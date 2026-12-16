import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { expandMenu, findMenuLink, fullMenu } from '../../test/menu';
import { findNextStep, getNextStep } from '../../test/plainWords';
import { db, SYS, U } from '../../mocks/data';
import { ASM, DSP, VEN, VTASK, venDb } from '../../mocks/vendors';

const venDisputeForTest = () => venDb.disputes.get(DSP.november)!;

describe('Fornitori: elenco e menu', () => {
  it('«Fornitori» è una voce vera di «menu»; HR non la vede', async () => {
    const first = renderApp('/', U.franco);
    expect(await findMenuLink('Fornitori')).toHaveAttribute('href', '/fornitori');
    first.unmount();

    renderApp('/', U.davide);
    await fullMenu();
    expect(within(expandMenu()).queryByRole('link', { name: 'Fornitori' })).not.toBeInTheDocument();
  });

  it('il caso demo si legge a colpo d’occhio: Altavela AI da contestare entro il 15 dicembre, con il rinnovo da preparare', async () => {
    renderApp('/fornitori', U.franco);
    expect(await screen.findByRole('heading', { level: 1, name: 'Fornitori' })).toBeInTheDocument();
    const altavela = await screen.findByRole('link', { name: /^Altavela AI:/ });
    // come il backend: «nome · frase breve» dall'attività più urgente (la contestazione da inviare)
    expect(altavela).toHaveTextContent('Disponibilità mensile dell’API di novembre sotto soglia secondo la nostra misura: contestare entro il 15 dicembre');
    expect(altavela).toHaveTextContent('tocca a Chiara Bassi: tu non devi fare niente · serve SmartHub Assist');
    expect(altavela).toHaveAccessibleName('Altavela AI: Disponibilità mensile dell’API di novembre sotto soglia secondo la nostra misura: contestare entro il 15 dicembre');
    expect(altavela).toHaveTextContent('Livello violato da contestare');
    expect(altavela).toHaveTextContent('Rinnovo da preparare');
    expect(altavela).toHaveAttribute('href', `/fornitori/${VEN.altavela}`);
    expect(screen.getByRole('link', { name: /^HR Tech S\.r\.l\.:/ })).toHaveTextContent('Verifica l’uso per Selezione CV');
    // nessuna attività aperta e nessun piano d'uscita: la frase lo dice (non «In regola»)
    expect(screen.getByRole('link', { name: /^Cirrolux Cloud:/ })).toHaveTextContent('Piano d’uscita da compilare');
    // Franco non ha nulla da fare: lo dice invece di lasciare un riquadro vuoto
    expect(screen.getByText(/Niente da fare per te sui fornitori/)).toBeInTheDocument();
    // il CAIO può aggiungere un fornitore
    expect(screen.getByRole('button', { name: 'Aggiungi un fornitore' })).toBeInTheDocument();
  });

  it('Chiara (Procurement) trova in «Da fare per te» la contestazione e la nuova verifica', async () => {
    renderApp('/fornitori', U.chiara);
    const mine = await screen.findByRole('list', { name: 'Da fare per te' });
    expect(within(mine).getByRole('link', { name: /^Altavela AI:/ })).toHaveTextContent('Tocca a te');
    expect(within(mine).getByRole('link', { name: /^HR Tech S\.r\.l\.:/ })).toHaveTextContent('Verifica l’uso per Selezione CV');
  });

  it('il responsabile di un impiego vede solo i fornitori dei propri impieghi e non può aggiungerne', async () => {
    renderApp('/fornitori', U.giulia);
    expect(await screen.findByRole('link', { name: /^HR Tech S\.r\.l\.:/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Altavela AI:/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Aggiungi un fornitore' })).not.toBeInTheDocument();
  });

  it('a presidio spento (Beta) la pagina lo dice', async () => {
    renderApp('/fornitori', U.anna);
    expect(await screen.findByText('Questo presidio non è attivo per la tua organizzazione.')).toBeInTheDocument();
  });

  it('«Aggiungi un fornitore»: chiede che cosa manca, poi apre la pagina del nuovo fornitore', async () => {
    const { user } = renderApp('/fornitori', U.chiara);
    await screen.findByRole('list', { name: 'Da fare per te' });
    await user.click(await screen.findByRole('button', { name: 'Aggiungi un fornitore' }));
    const dialog = screen.getByRole('dialog', { name: 'Aggiungi un fornitore' });
    await user.click(within(dialog).getByRole('button', { name: 'Registra il fornitore' }));
    expect(within(dialog).getByText('Scrivi il nome del fornitore.')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Nome del fornitore'), 'CreditTech S.p.A.');
    await user.selectOptions(within(dialog).getByLabelText('Che cosa ci fornisce?'), 'saas_vendor');
    await user.click(within(dialog).getByRole('button', { name: 'Registra il fornitore' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'CreditTech S.p.A.' })).toBeInTheDocument();
    expect(screen.getByText(/gestisce il rapporto Chiara Bassi/)).toBeInTheDocument();
  });
});

describe('Fornitori: pagina del fornitore', () => {
  it('Franco (CAIO): in attesa della decisione di Roberto; misura nostra e del fornitore, clausole e livelli con i badge', async () => {
    renderApp(`/fornitori/${VEN.altavela}`, U.franco);
    // come il backend: «Il tuo sistema dipende…» è solo per i responsabili di impiego; il CAIO vede chi deve agire
    expect(await screen.findByText('In attesa di Roberto Lombardi', { selector: '.sh__actor' })).toBeInTheDocument();
    const facts = screen.getByRole('list', { name: 'Situazione in breve' });
    expect(facts).toHaveTextContent('Disponibilità mensile dell’API di novembre: 99,1% secondo la nostra misura contro 99,7% dichiarato dal fornitore (soglia 99,5%): contestare entro il 15 dicembre 2026.');
    expect(facts).toHaveTextContent('fascicolo entro il 30 dicembre 2026, lo prepara Chiara Bassi');

    const table = screen.getByRole('table');
    expect(within(table).getByRole('link', { name: 'SmartHub Assist' })).toHaveAttribute('href', `/sistemi/${SYS.smarthub}`);
    expect(within(table).getByRole('link', { name: 'In decisione' })).toHaveAttribute('href', `/fornitori/${VEN.altavela}/verifiche/${ASM.smarthub}`);

    // il backend ripete l'etichetta principale tra i badge: compare una volta sola
    expect(screen.getAllByText('Mai esercitato')).toHaveLength(2);
    // l'accordo sul trattamento nel dettaglio del fornitore è solo una sintesi: niente conteggi inventati
    expect(screen.queryByText(/lettere su 0/)).not.toBeInTheDocument();
    expect(screen.getAllByText('C’è ma senza numeri').length).toBeGreaterThan(0);
    expect(screen.getByText('Nessun livello sulla qualità degli esiti: se le risposte peggiorano non avete strumenti')).toBeInTheDocument();
    const technical = screen.getByRole('region', { name: 'Tecnici' });
    expect(within(technical).getByText('Esigibile')).toBeInTheDocument();
    expect(within(technical).getByText(/Sotto soglia secondo la nostra misura: contestare entro il 15 dicembre 2026/)).toBeInTheDocument();
    // Franco è CAIO: può registrare misure e segnalare problemi, ma non contestare (lo fa Procurement)
    expect(within(technical).getByRole('button', { name: /Registra una misura/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Prepara la contestazione' })).not.toBeInTheDocument();
  });

  it('Chiara: «Tocca a te contestare», con il termine del 15 dicembre e il pulsante che porta alla contestazione', async () => {
    renderApp(`/fornitori/${VEN.altavela}`, U.chiara);
    expect(await screen.findByText('Tocca a te: contestare', { selector: '.sh__actor' })).toBeInTheDocument();
    expect(screen.getByText('La disponibilità mensile dell’API di novembre di Altavela AI è sotto soglia secondo la nostra misura. Hai tempo fino al 15 dicembre, poi il diritto rischia di perdersi.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Prepara la contestazione' })).toHaveAttribute('href', `/fornitori/${VEN.altavela}/contestazioni/${DSP.november}`);
  });

  it('il board vede la sintesi e non può segnalare problemi: la pagina dice a chi rivolgersi', async () => {
    renderApp(`/fornitori/${VEN.altavela}`, U.roberto);
    expect(await screen.findByText('Tocca a te: decidere', { selector: '.sh__actor' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Apri la decisione' })).toHaveAttribute('href', `/attivita/${VTASK.assessDecision}`);
    expect(screen.queryByRole('button', { name: 'Segnala un problema con questo fornitore' })).not.toBeInTheDocument();
    expect(screen.getByText(/avvisa Chiara Bassi/)).toBeInTheDocument();
  });

  it('registrare una misura sotto soglia: la frase dice chi la misura, il confronto e il termine; poi «Prepara la contestazione»', async () => {
    const { user } = renderApp(`/fornitori/${VEN.altavela}`, U.chiara);
    await user.click(await screen.findByRole('button', { name: 'Registra una misura: Disponibilità mensile dell’API' }));
    const dialog = screen.getByRole('dialog', { name: /Registra una misura/ });
    // il periodo di novembre è già misurato: le misure non si riscrivono
    fireEvent.change(within(dialog).getByLabelText('Periodo misurato'), { target: { value: '2026-11' } });
    await user.type(within(dialog).getByLabelText('Nostro valore (%)'), '99,0');
    await user.type(within(dialog).getByLabelText('Da dove viene il nostro valore?'), 'Sonda interna ogni 5 minuti');
    await user.click(within(dialog).getByRole('button', { name: 'Registra la misura' }));
    expect(await within(dialog).findByText(/Per questo periodo c’è già una misura/)).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText('Periodo misurato'), { target: { value: '2026-08' } });
    await user.type(within(dialog).getByLabelText('Valore del fornitore (%)'), '99,8');
    await user.clear(within(dialog).getByLabelText('Nostro valore (%)'));
    await user.type(within(dialog).getByLabelText('Nostro valore (%)'), '99,2');
    await user.click(within(dialog).getByRole('button', { name: 'Registra la misura' }));
    const done = await screen.findByRole('dialog', { name: 'Misura registrata' });
    expect(within(done).getByText(/^Sotto soglia secondo la nostra misura \(99,2% contro 99,5%\)\. Il fornitore dichiara 99,8%\. Va contestato entro il \d+ \w+\.$/)).toBeInTheDocument();
    expect(within(done).getByRole('link', { name: 'Prepara la contestazione' })).toHaveAttribute('href', expect.stringMatching(`/fornitori/${VEN.altavela}/contestazioni/`));
  });

  it('segnalare un problema: le due domande compaiono, poi il termine e le proposte (incidente, contestazione)', async () => {
    const { user } = renderApp(`/fornitori/${VEN.altavela}`, U.chiara);
    await user.click(await screen.findByRole('button', { name: 'Segnala un problema con questo fornitore' }));
    const dialog = screen.getByRole('dialog', { name: 'Segnala un problema con il fornitore' });
    await user.click(within(dialog).getByRole('button', { name: 'Registra il problema' }));
    expect(within(dialog).getByText('Scrivi che cosa è successo.')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Che cosa è successo?'), 'Risposte vuote dall’API per 40 minuti.');
    // SmartHub Assist tratta dati personali: la domanda compare
    await user.click(await within(dialog).findByLabelText('Non so'));
    await user.click(within(within(dialog).getByRole('group', { name: 'Il fornitore ha cambiato qualcosa senza avvisare?' })).getByLabelText('No'));
    await user.click(within(dialog).getByRole('button', { name: 'Registra il problema' }));
    const done = await screen.findByRole('dialog', { name: 'Problema registrato' });
    expect(within(done).getByText(/Se va contestato, il termine è il/)).toBeInTheDocument();
    expect(within(done).getByText(/la comunicazione al Garante va valutata entro/)).toBeInTheDocument();
    expect(within(done).getByRole('button', { name: 'Trasformalo in incidente' })).toBeInTheDocument();
    expect(within(done).getByRole('button', { name: 'Prepara la contestazione' })).toBeInTheDocument();
  });
});

describe('Fornitori: contestazione', () => {
  it('Chiara: conto alla rovescia, cinque elementi già in parte compilati, testo da copiare e invio registrato', async () => {
    const { user } = renderApp(`/fornitori/${VEN.altavela}/contestazioni/${DSP.november}`, U.chiara);
    expect(await screen.findByRole('heading', { level: 1, name: 'Contestazione a Altavela AI' })).toBeInTheDocument();
    expect(screen.getByText(/^Restano \d+ giorni per contestare$/)).toBeInTheDocument();
    expect(screen.getByText(/termine 15 dicembre 2026/)).toBeInTheDocument();
    const form = screen.getByRole('form', { name: 'I cinque elementi della contestazione' });
    expect((within(form).getByLabelText('Fatto') as HTMLTextAreaElement).value).toContain('99,1% secondo la nostra sonda');
    expect(within(form).getByLabelText(/Sonda di disponibilità/)).toBeChecked();

    // senza effetto e richieste non parte: lo dice in parole semplici
    await user.click(within(form).getByRole('button', { name: 'Registra l’invio' }));
    expect(within(form).getByText(/Scrivi l’effetto per noi/)).toBeInTheDocument();
    expect(within(form).getByText('Scegli almeno una richiesta.')).toBeInTheDocument();

    // il solo rendiconto del fornitore non basta
    await user.click(within(form).getByLabelText(/Sonda di disponibilità/));
    await user.click(within(form).getByRole('button', { name: 'Salva la bozza' }));
    expect(within(form).getByText(/il solo rendiconto del fornitore non basta/)).toBeInTheDocument();
    await user.click(within(form).getByLabelText(/Sonda di disponibilità/));

    await user.type(within(form).getByLabelText('Che effetto ha avuto?'), '4 ore e 20 minuti di servizio non disponibile, 1.200 richieste senza risposta.');
    await user.click(within(form).getByLabelText('Ripristinare il livello concordato'));
    await user.click(within(form).getByLabelText('Applicare la penale prevista'));
    fireEvent.change(within(form).getByLabelText('Risposta entro il'), { target: { value: '2099-01-15' } });
    await user.click(within(form).getByRole('button', { name: 'Copia il testo da inviare' }));

    const letter = await screen.findByRole('dialog', { name: 'Testo della contestazione' });
    expect((within(letter).getByLabelText('Testo da inviare') as HTMLTextAreaElement).value).toContain('Oggetto: contestazione CONT-2026-001');
    expect(within(letter).getByText(/non un testo legale/)).toBeInTheDocument();
    await user.click(within(letter).getByRole('button', { name: 'L’ho inviata: registra l’invio' }));

    const send = screen.getByRole('dialog', { name: 'Registra l’invio' });
    await user.click(within(send).getByRole('button', { name: 'Registra l’invio' }));
    expect(await screen.findByText('Invio registrato nei termini. Ora si aspetta la risposta del fornitore.')).toBeInTheDocument();
    expect(await screen.findByText(/^Inviata il .* via PEC\. Nei termini\.$/)).toBeInTheDocument();
    // dopo l'invio il server dà «Tocca a te» con l'attività: la pagina offre il passo giusto (registrare la risposta)
    expect(await findNextStep('Tocca a te')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Registra la risposta del fornitore' })).toBeInTheDocument();
  });

  it('invio con data anteriore alla registrazione: il 400 del server diventa una frase con la data', async () => {
    const { user } = renderApp(`/fornitori/${VEN.altavela}/contestazioni/${DSP.november}`, U.chiara);
    const form = await screen.findByRole('form', { name: 'I cinque elementi della contestazione' });
    await user.type(within(form).getByLabelText('Che effetto ha avuto?'), '4 ore di servizio non disponibile.');
    await user.click(within(form).getByLabelText('Ripristinare il livello concordato'));
    fireEvent.change(within(form).getByLabelText('Risposta entro il'), { target: { value: '2099-01-15' } });
    await user.click(within(form).getByRole('button', { name: 'Copia il testo da inviare' }));
    const letter = await screen.findByRole('dialog', { name: 'Testo della contestazione' });
    await user.click(within(letter).getByRole('button', { name: 'L’ho inviata: registra l’invio' }));
    const send = screen.getByRole('dialog', { name: 'Registra l’invio' });
    const when = within(send).getByLabelText('Quando l’hai inviata?') as HTMLInputElement;
    fireEvent.change(when, { target: { value: '2020-01-01T10:00' } });
    await user.click(within(send).getByRole('button', { name: 'Registra l’invio' }));
    expect(await within(send).findByText(/La data di invio non può essere precedente alla registrazione della contestazione \(\d+ \w+ \d{4}/)).toBeInTheDocument();
  });

  it('penale chiesta nella contestazione: «il contratto non la prevede» non si offre (eviterebbe il 409 PENALTY_PROVIDED)', async () => {
    const d = venDisputeForTest();
    Object.assign(d, { effect: 'Servizio non disponibile per 4 ore.', requests: ['restore', 'penalty'], requestDueDate: '2099-01-15', penaltyAmount: 1200, sentAt: '2026-12-02T09:00:00.000Z', sentChannel: 'PEC', status: 'replied', vendorReplyAt: '2026-12-03T09:00:00.000Z', vendorReplySummary: 'Il fornitore riconosce il disservizio.' });
    const { user } = renderApp(`/fornitori/${VEN.altavela}/contestazioni/${DSP.november}`, U.chiara);
    await screen.findByRole('heading', { level: 1, name: 'Contestazione a Altavela AI' });
    await user.click(screen.getByRole('button', { name: 'Decidi penale e piano di rientro' }));
    expect(await screen.findByText(/La contestazione chiede la penale \(1200 €\): si applica, oppure si propone la rinuncia/)).toBeInTheDocument();
    expect(screen.getByLabelText('Applicare la penale')).toBeInTheDocument();
    expect(screen.queryByLabelText('Il contratto non la prevede')).not.toBeInTheDocument();
  });

  it('Franco (CAIO) vede la contestazione in sola lettura: chi la invia e perché non tocca a lui', async () => {
    renderApp(`/fornitori/${VEN.altavela}/contestazioni/${DSP.november}`, U.franco);
    expect(await findNextStep('In attesa di Chiara Bassi')).toBeInTheDocument();
    expect(screen.getByText(/La contestazione la prepara e la invia Chiara Bassi/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copia il testo da inviare' })).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'I cinque elementi della contestazione' })).not.toBeInTheDocument();
  });

  it('da «Le mie attività» la contestazione si apre dalla pagina giusta', async () => {
    // 0.9.2: l'attività porta il vendorId: il link va dritto alla pagina della contestazione
    const { user } = renderApp(`/attivita/${VTASK.dispute}`, U.chiara);
    const href = `/fornitori/${VEN.altavela}/contestazioni/${DSP.november}`;
    // dopo il testo semplice dell’attività il pulsante ha un verbo preciso (non più «Apri la contestazione»): lo si riconosce dall’indirizzo
    const link = await waitFor(() => { const a = screen.getAllByRole('link').find((l) => l.getAttribute('href') === href); expect(a).toBeTruthy(); return a!; });
    expect(link).toHaveAttribute('href', href);
    await user.click(link);
    expect(await screen.findByRole('heading', { level: 1, name: 'Contestazione a Altavela AI' })).toBeInTheDocument();
  });
});

describe('Fornitori: rinnovo e verifica', () => {
  it('rinnovo: la frase con le date, il percorso dal fascicolo (0.9.2), che cosa manca e «Completa il fascicolo»', async () => {
    const { user } = renderApp(`/fornitori/${VEN.altavela}/rinnovo`, U.chiara);
    expect(await screen.findByText('Il contratto con Altavela AI scade il 30 giugno 2027. Il fascicolo va completato entro il 30 dicembre 2026; la decisione entro il 30 giugno 2027.')).toBeInTheDocument();
    expect(await findNextStep('Tocca a te: fascicolo del rinnovo')).toBeInTheDocument();
    expect(screen.getByText(/Mancano: un livello sulla qualità delle risposte; le nostre misure per 6 mesi \(ne abbiamo 3\); una prova di esportazione dei dati/)).toBeInTheDocument();
    expect(screen.getByText('Passo 2 di 4: Fascicolo.')).toBeInTheDocument();
    for (const box of ['Come è andata', 'Che cosa manca nel contratto', 'Alternative', 'Possiamo uscire?']) expect(screen.getByRole('region', { name: box })).toBeInTheDocument();
    // il fascicolo non è completo: il server propone «Completa il fascicolo» (non l'invio), senza cercare in GET /tasks
    expect(screen.getByRole('link', { name: 'Completa il fascicolo' })).toHaveAttribute('href', '#fascicolo');
    expect(screen.queryByRole('button', { name: 'Invia per i pareri' })).not.toBeInTheDocument();

    const missing = screen.getByRole('region', { name: 'Che cosa manca nel contratto' });
    const quality = within(missing).getByRole('group', { name: 'Nella proposta: Un livello sulla qualità degli esiti' });
    await user.click(within(quality).getByLabelText('Assente'));
    await user.click(within(missing).getByRole('button', { name: 'Salva l’esito sulla proposta' }));
    expect(await screen.findByText('Esito dei requisiti salvato.')).toBeInTheDocument();
  });

  it('verifica: Roberto decide e la pagina spiega perché tocca a lui; chi l’ha istruita non può decidere', async () => {
    const first = renderApp(`/fornitori/${VEN.altavela}/verifiche/${ASM.smarthub}`, U.roberto);
    expect(await screen.findByText('Verifica di Altavela AI per SmartHub Assist · 9 domande · 9 con risposta')).toBeInTheDocument();
    expect(getNextStep('Tocca a te decidere')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Decidi' })).toHaveAttribute('href', `/attivita/${VTASK.assessDecision}`);
    expect(screen.getByText(/B – è una certificazione di sistema di gestione: favorevole, ma non prova la soluzione/)).toBeInTheDocument();
    first.unmount();

    // SoD-VEN-1: se l'attività finisse a chi l'ha istruita, il server rifiuta e la pagina lo dice
    db.tasks.get(VTASK.assessDecision)!.detail.assigneeId = U.chiara;
    const { user } = renderApp(`/attivita/${VTASK.assessDecision}`, U.chiara);
    await user.click(await screen.findByRole('button', { name: 'Adeguata per questo impiego' }));
    const dialog = screen.getByRole('dialog', { name: 'Adeguata per questo impiego' });
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'Risposte complete e prove sufficienti.');
    await user.click(within(dialog).getByRole('button', { name: /e registra$/ }));
    expect(await within(dialog).findByText(/Segregazione dei ruoli/)).toBeInTheDocument();
  });

  it('nuovo uso: Chiara avvia la verifica di HR Tech per Selezione CV e risponde alle domande', async () => {
    const { user } = renderApp(`/fornitori/${VEN.hrtech}`, U.chiara);
    expect(await screen.findByText('Tocca a te: verifica il nuovo uso', { selector: '.sh__actor' })).toBeInTheDocument();
    expect(screen.getByText('Selezione CV usa HR Tech S.r.l.: la verifica fatta per altri usi non vale per questo.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Avvia la verifica' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Verifica per Selezione CV' })).toBeInTheDocument();
    expect(await findNextStep('Tocca a te: raccogliere le risposte')).toBeInTheDocument();
    const q = screen.getByRole('group', { name: /Risposta: La soluzione indica quanto è sicura di ciascun risultato/ });
    await user.click(within(q).getByLabelText('Nessuna risposta'));
    await waitFor(() => expect(within(q).getByLabelText('Nessuna risposta')).toBeChecked());
    expect(screen.getByText(/Verifica di HR Tech S\.r\.l\. per Selezione CV · \d+ domande · 1 con risposta/)).toBeInTheDocument();
    expect(screen.getByText(/Obbligatoria per questo impiego/)).toBeInTheDocument();
  });
});

describe('Fornitori: blocchi su dashboard e scheda dell’impiego', () => {
  it('dashboard: riquadro «Fornitori» in una frase, con il link', async () => {
    renderApp('/', U.franco);
    const card = await screen.findByRole('region', { name: 'Fornitori' });
    expect(within(card).getByText(/^3 fornitori: un livello violato da contestare, un rinnovo da preparare, \d+ impieghi serviti senza verifica decisa\.$/)).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Apri i fornitori' })).toHaveAttribute('href', '/fornitori');
  });

  it('scheda dell’impiego: chi lo fornisce e lo stato della verifica', async () => {
    renderApp(`/sistemi/${SYS.smarthub}`, U.franco);
    const link = await screen.findByRole('link', { name: 'Altavela AI' });
    expect(link).toHaveAttribute('href', `/fornitori/${VEN.altavela}`);
    // 0.9.2: lo stato esplicito della verifica, con il link alla verifica
    expect(link.closest('p')).toHaveTextContent('Fornitori: Altavela AI (modello, verifica: in decisione)');
    expect(screen.getByRole('link', { name: 'verifica: in decisione' })).toHaveAttribute('href', `/fornitori/${VEN.altavela}/verifiche/${ASM.smarthub}`);
  });
});
