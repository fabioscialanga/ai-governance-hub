import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AuditList } from '../../components/AuditList';
import { normalizeAudit } from '../../api/normalize';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { renderApp } from '../../test/render';
import { U } from '../../mocks/data';
import { ASM, CON, DSP, SLA_ID, VEN, venDb } from '../../mocks/vendors';

const today = () => new Date().toISOString().slice(0, 10);

describe('Fornitori 0.9.2: dati del server al posto delle regole provvisorie', () => {
  it('elenco: «Da fare per te» viene da myTurn/myOpenTasks, non dal confronto dei nomi', async () => {
    renderApp('/fornitori', U.chiara);
    const mine = await screen.findByRole('list', { name: 'Da fare per te' }, { timeout: 5000 });
    // Chiara ha due attività aperte su Altavela AI (contestazione e fascicolo del rinnovo)
    expect(within(mine).getByRole('link', { name: /^Altavela AI:/ })).toHaveTextContent('Tocca a te (2 attività)');
  });

  it('contestazione: i permessi arrivano dal server; Franco (CAIO) non può scrivere né copiare il testo', async () => {
    renderApp(`/fornitori/${VEN.altavela}/contestazioni/${DSP.november}`, U.roberto);
    expect(await screen.findByRole('heading', { level: 1, name: 'Contestazione a Altavela AI' })).toBeInTheDocument();
    // il board: niente modulo, niente testo da copiare (canReadLetter false)
    expect(screen.queryByRole('form', { name: 'I cinque elementi della contestazione' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copia il testo da inviare' })).not.toBeInTheDocument();
  });

  it('contestazione: le prove si scelgono anche tra i documenti già caricati del fornitore', async () => {
    const { user } = renderApp(`/fornitori/${VEN.altavela}/contestazioni/${DSP.november}`, U.chiara);
    const form = await screen.findByRole('form', { name: 'I cinque elementi della contestazione' });
    const pick = await within(form).findByLabelText('Scegli tra i documenti già caricati per questo fornitore');
    await user.selectOptions(pick, within(pick).getByRole('option', { name: /Certificato ISO\/IEC 27001/ }));
    expect(within(form).getByLabelText(/Certificato ISO\/IEC 27001/)).toBeChecked();
  });

  it('piano di rientro: il tetto della proroga (maxDueDate) si vede prima dell’errore', async () => {
    const d = venDb.disputes.get(DSP.november)!;
    Object.assign(d, {
      effect: 'Servizio non disponibile per 4 ore.', requests: ['restore', 'remediation_plan'], requestDueDate: '2099-01-15', sentAt: '2026-12-02T09:00:00.000Z', sentChannel: 'PEC', status: 'replied',
      vendorReplyAt: '2026-12-03T09:00:00.000Z', vendorReplySummary: 'Il fornitore propone un piano.',
      plan: { id: 'plan-1', openedAt: '2026-12-03T10:00:00.000Z', finalDueDate: '2027-01-31', currentDueDate: '2027-01-31', maxExtensions: 2, extensionsUsed: 0, escalationOnExhaust: 'caio', vendorContact: 'Mario Rossi', internalReferentId: U.chiara, status: 'on_time', escalationTaskId: null, extensions: [] },
    });
    const { user } = renderApp(`/fornitori/${VEN.altavela}/contestazioni/${DSP.november}`, U.chiara);
    await screen.findByRole('heading', { level: 1, name: 'Contestazione a Altavela AI' });
    const plan = screen.getByText('Piano di rientro').closest('details')!;
    // 59 giorni di piano → tetto = 31/1 + 59 giorni = 31 marzo 2027
    expect(within(plan).getByText(/Al massimo fino al 31 marzo 2027: è il tetto fissato all’apertura del piano\. Proroghe rimaste: 2\./)).toBeInTheDocument();
    const date = within(plan).getByLabelText('Concedi una proroga fino al');
    expect(date).toHaveAttribute('max', '2027-03-31');
    fireEvent.change(date, { target: { value: '2027-05-01' } });
    await user.type(within(plan).getByLabelText('Perché'), 'Il fornitore chiede più tempo per il rilascio.');
    await user.click(within(plan).getByRole('button', { name: 'Concedi la proroga' }));
    expect(await within(plan).findByText(/non può andare oltre il 31 marzo 2027/)).toBeInTheDocument();
  });

  it('pagina del fornitore: la «Storia» si apre e pagina all’indietro, nell’ordine del registro', async () => {
    const { user } = renderApp(`/fornitori/${VEN.altavela}`, U.franco);
    await screen.findByRole('heading', { level: 1, name: 'Altavela AI' });
    await user.click(screen.getByText('Storia'));
    expect(await screen.findByText('Aperta la bozza di contestazione CONT-2026-001: contestare entro il 15 dicembre')).toBeInTheDocument();
    expect(screen.getByText('Registrato il fornitore Altavela AI')).toBeInTheDocument();
  });

  it('segnalare un problema con un allegato già caricato; sulla pagina l’allegato si vede', async () => {
    const { user } = renderApp(`/fornitori/${VEN.cirrolux}`, U.chiara);
    // il problema già registrato porta il suo allegato
    await user.click(await screen.findByText('Problemi segnalati'));
    expect(screen.getByRole('button', { name: 'Schermata: versione del modello cambiata il 10 novembre' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Segnala un problema con questo fornitore' }));
    const dialog = screen.getByRole('dialog', { name: 'Segnala un problema con il fornitore' });
    await user.selectOptions(within(dialog).getByLabelText('Su quale impiego?'), within(dialog).getAllByRole('option')[1]);
    await user.type(within(dialog).getByLabelText('Che cosa è successo?'), 'Tempi di risposta oltre 10 secondi per un’ora.');
    const pick = await within(dialog).findByRole('combobox', { name: 'Allegati (facoltativi)' });
    await user.selectOptions(pick, within(pick).getByRole('option', { name: /Schermata: versione del modello/ }));
    expect(within(dialog).getByRole('list', { name: 'Documenti scelti' })).toHaveTextContent('Schermata: versione del modello');
    const pd = within(dialog).queryByRole('group', { name: 'Ha toccato dati personali?' });
    if (pd) await user.click(within(pd).getByLabelText('No'));
    await user.click(within(within(dialog).getByRole('group', { name: 'Il fornitore ha cambiato qualcosa senza avvisare?' })).getByLabelText('No'));
    await user.click(within(dialog).getByRole('button', { name: 'Registra il problema' }));
    await screen.findByRole('dialog', { name: 'Problema registrato' });
    const e = venDb.events.at(-1)!;
    expect(e.documentIds).toHaveLength(1);
  });
});

describe('Fornitori 0.9.2: moduli di contratto, clausole, accordo e livelli', () => {
  it('il board non vede i moduli; Chiara (Procurement) sì', async () => {
    const first = renderApp(`/fornitori/${VEN.altavela}`, U.roberto);
    await screen.findByRole('heading', { level: 1, name: 'Altavela AI' });
    expect(screen.queryByRole('button', { name: 'Nuovo contratto' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Modifica le clausole' })).not.toBeInTheDocument();
    first.unmount();
    renderApp(`/fornitori/${VEN.altavela}`, U.chiara);
    expect(await screen.findByRole('button', { name: 'Nuovo contratto' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nuovo livello di servizio' })).toBeInTheDocument();
  });

  it('nuovo contratto: le date sbagliate si dicono prima di inviare, poi si registra', async () => {
    const { user } = renderApp(`/fornitori/${VEN.cirrolux}`, U.chiara);
    await user.click(await screen.findByRole('button', { name: 'Nuovo contratto' }));
    const dialog = screen.getByRole('dialog', { name: 'Nuovo contratto' });
    await user.type(within(dialog).getByLabelText('Titolo'), 'Cirrolux Modelli 2027');
    fireEvent.change(within(dialog).getByLabelText('Inizio'), { target: { value: '2027-01-01' } });
    fireEvent.change(within(dialog).getByLabelText('Scadenza'), { target: { value: '2026-12-31' } });
    await user.click(within(dialog).getByRole('button', { name: 'Registra il contratto' }));
    expect(within(dialog).getByText('La scadenza non può essere prima dell’inizio.')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Scadenza'), { target: { value: '2029-12-31' } });
    await user.click(within(dialog).getByRole('button', { name: 'Registra il contratto' }));
    expect(await screen.findByText('Contratto registrato. Le date del rinnovo le calcola la piattaforma.')).toBeInTheDocument();
    expect(await screen.findByText('Cirrolux Modelli 2027')).toBeInTheDocument();
    const c = [...venDb.contracts.values()].find((x) => x.title === 'Cirrolux Modelli 2027')!;
    // nessun campo calcolato dal server nel corpo
    expect(Object.keys(c)).not.toContain('renewalReferenceDate');
  });

  it('modifica del contratto: si manda solo ciò che cambia', async () => {
    const { user } = renderApp(`/fornitori/${VEN.altavela}`, U.chiara);
    await user.click(await screen.findByRole('button', { name: 'Modifica il contratto' }));
    const dialog = await screen.findByRole('dialog', { name: 'Modifica il contratto' });
    const notice = await within(dialog).findByLabelText('Termine per la disdetta (facoltativo)');
    fireEvent.change(notice, { target: { value: '2027-03-31' } });
    await user.click(within(dialog).getByRole('button', { name: 'Salva' }));
    expect(await screen.findByText('Contratto aggiornato.')).toBeInTheDocument();
    expect(venDb.contracts.get(CON.altavela)!.noticeDeadline).toBe('2027-03-31');
  });

  it('clausole: scegliere diversamente dalla proposta chiede il perché; con il perché si salva', async () => {
    const { user } = renderApp(`/fornitori/${VEN.altavela}`, U.chiara);
    await user.click(await screen.findByRole('button', { name: 'Modifica le clausole' }));
    const dialog = screen.getByRole('dialog', { name: 'Clausole chiave del contratto' });
    const audit = within(dialog).getByRole('group', { name: 'Diritto di verifica' });
    expect(within(audit).getByText(/Possiamo verificare \(o far verificare\)/)).toBeInTheDocument();
    expect(within(audit).getByText(/Proposta della piattaforma:/)).toHaveTextContent('non si può far valere');
    await user.click(within(audit).getByLabelText('Non sono d’accordo con la proposta'));
    await user.click(within(dialog).getByRole('button', { name: 'Salva le clausole' }));
    expect(within(audit).getByText(/Scrivi perché non sei d’accordo/)).toBeInTheDocument();
    await user.type(within(audit).getByLabelText('Perché'), 'Verifica annuale concordata per e-mail con il fornitore.');
    await user.click(within(dialog).getByRole('button', { name: 'Salva le clausole' }));
    expect(await screen.findByText('Clausole salvate (1).')).toBeInTheDocument();
    const row = venDb.contracts.get(CON.altavela)!.clauses.find((x: { family: string }) => x.family === 'audit_rights');
    expect(row).toMatchObject({ enforceable: true, enforceableRationale: 'Verifica annuale concordata per e-mail con il fornitore.' });
  });

  it('accordo sui dati: si salva con il documento e mostra gli avvisi; poi «usa come prova»', async () => {
    const { user } = renderApp(`/fornitori/${VEN.altavela}`, U.chiara);
    await user.click(await screen.findByText('Accordo sul trattamento dei dati (DPA)'));
    await user.click(screen.getByRole('button', { name: 'Modifica l’accordo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Accordo sul trattamento dei dati' });
    const hours = await within(dialog).findByLabelText('Ore per avvisarci di una violazione dei dati');
    await user.clear(hours);
    await user.type(hours, '96');
    await user.click(within(dialog).getByRole('button', { name: 'Salva l’accordo' }));
    const done = await screen.findByRole('dialog', { name: 'Accordo salvato' });
    expect(within(done).getByText('Il termine del fornitore non lascia tempo per le 72 ore del Garante')).toBeInTheDocument();
    await user.click(within(done).getByRole('button', { name: 'Chiudi' }));

    await user.click(screen.getByRole('button', { name: 'Usa come prova sugli impieghi' }));
    const ev = screen.getByRole('dialog', { name: 'Usa l’accordo come prova' });
    await user.click(within(ev).getByRole('button', { name: 'Usa come prova' }));
    expect(await screen.findByText('Accordo aggiunto come prova su 1 impiego.')).toBeInTheDocument();
  });

  it('livello di servizio: l’unità della soglia è obbligatoria; registrato, dice se si può usare per contestare', async () => {
    const { user } = renderApp(`/fornitori/${VEN.altavela}`, U.chiara);
    await user.click(await screen.findByRole('button', { name: 'Nuovo livello di servizio' }));
    const dialog = screen.getByRole('dialog', { name: 'Nuovo livello di servizio' });
    await user.selectOptions(within(dialog).getByLabelText('Tipo'), 'outcome_quality');
    await user.type(within(dialog).getByLabelText('Che cosa si misura'), 'Risposte corrette su un campione mensile');
    await user.type(within(dialog).getByLabelText('Valore'), '95');
    await user.click(within(dialog).getByRole('button', { name: 'Registra il livello' }));
    expect(within(dialog).getByText('Indica l’unità della soglia (es. %, ms, ore).')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Unità'), '%');
    await user.click(within(dialog).getByRole('button', { name: 'Registra il livello' }));
    const done = await screen.findByRole('dialog', { name: 'Livello registrato' });
    expect(within(done).getByText(/Non si può ancora usare per contestare\. Incompleto: manca definizione/)).toBeInTheDocument();
    const s = [...venDb.slas.values()].find((x) => x.metric === 'Risposte corrette su un campione mensile')!;
    expect(s).toMatchObject({ family: 'outcome_quality', sourceType: 'own', threshold: { value: 95, unit: '%', direction: 'min' }, exclusions: null });
  });

  it('livello esistente: «Modifica» manda solo i campi cambiati', async () => {
    const { user } = renderApp(`/fornitori/${VEN.altavela}`, U.chiara);
    await user.click(await screen.findByRole('button', { name: 'Modifica il livello: Disponibilità mensile dell’API' }));
    const dialog = screen.getByRole('dialog', { name: 'Modifica il livello di servizio' });
    const contest = within(dialog).getByLabelText('Giorni per contestare');
    await user.clear(contest);
    await user.type(contest, '20');
    await user.click(within(dialog).getByRole('button', { name: 'Salva' }));
    expect(await screen.findByRole('dialog', { name: 'Livello aggiornato' })).toHaveTextContent('Si può usare per contestare');
    expect(venDb.slas.get(SLA_ID.availability)!.contestDeadlineDays).toBe(20);
  });
});

describe('Fornitori 0.9.2: prova su nostri casi', () => {
  it('criteri → blocca (con conferma) → risultati una volta (con conferma), con il rapporto allegato', async () => {
    const a = venDb.assessments.get(ASM.smarthub)!;
    Object.assign(a, { status: 'draft', step: 'questionnaire' });
    const { user } = renderApp(`/fornitori/${VEN.altavela}/verifiche/${ASM.smarthub}`, U.chiara);
    const section = await screen.findByRole('region', { name: 'Prova su nostri casi' });
    await user.click(within(section).getByText('Prepara la prova: fissa i criteri'));
    await user.type(await within(section).findByLabelText('Che cosa si misura'), 'Risposte corrette');
    await user.type(within(section).getByLabelText('Su quali casi'), '200 richieste reali di ottobre');
    await user.type(within(section).getByLabelText('Numeratore'), 'risposte giudicate corrette');
    await user.type(within(section).getByLabelText('Denominatore'), 'richieste provate');
    await user.type(within(section).getByLabelText('Valore'), '90');
    await user.click(within(section).getByRole('button', { name: 'Salva i criteri' }));
    expect(await screen.findByText(/Criteri della prova salvati/)).toBeInTheDocument();

    await user.click(await within(section).findByRole('button', { name: 'Blocca i criteri' }));
    expect(within(section).getByText(/Bloccati i criteri, non si cambiano più/)).toBeInTheDocument();
    await user.click(within(section).getByRole('button', { name: 'Sì, blocca i criteri' }));
    expect(await screen.findByText(/Criteri bloccati: ora fai la prova/)).toBeInTheDocument();

    const results = await within(section).findByRole('form', { name: 'Risultati della prova' });
    await user.type(within(results).getByLabelText(/Risposte corrette \(200 richieste reali di ottobre\): soglia almeno 90/), '93');
    const pick = await within(results).findByRole('combobox', { name: 'Rapporto della prova' });
    await user.click(within(results).getByRole('button', { name: 'Mostra tutti i documenti del fornitore' }));
    await waitFor(() => expect(within(pick).getAllByRole('option').length).toBeGreaterThan(1));
    await user.selectOptions(pick, within(pick).getAllByRole('option')[1]);
    await user.click(within(results).getByRole('button', { name: 'Registra i risultati' }));
    expect(within(results).getByText(/I risultati si registrano una volta sola/)).toBeInTheDocument();
    await user.click(within(results).getByRole('button', { name: 'Sì, registra i risultati' }));
    expect(await screen.findByText('Risultati della prova registrati.')).toBeInTheDocument();
    expect(await within(section).findByText(/1 criteri superati su 1/)).toBeInTheDocument();
    expect(within(section).queryByRole('form', { name: 'Risultati della prova' })).not.toBeInTheDocument();
    expect(a.ownTest.resultsAt <= new Date().toISOString()).toBe(true);
    expect(a.ownTest.criteriaFrozenAt.slice(0, 10)).toBe(today());
  });

  it('il board non vede i moduli della prova', async () => {
    renderApp(`/fornitori/${VEN.altavela}/verifiche/${ASM.smarthub}`, U.roberto);
    const section = await screen.findByRole('region', { name: 'Prova su nostri casi' });
    expect(within(section).queryByRole('button', { name: 'Salva i criteri' })).not.toBeInTheDocument();
    expect(within(section).queryByText('Prepara la prova: fissa i criteri')).not.toBeInTheDocument();
  });
});

describe('Fornitori 0.9.3: permessi dal server e piccoli difetti', () => {
  it('Compliance vede «Usa come prova sugli impieghi» perché il server lo consente (canUseDpaAsEvidence)', async () => {
    const { user } = renderApp(`/fornitori/${VEN.altavela}`, U.laura);
    await user.click(await screen.findByText('Accordo sul trattamento dei dati (DPA)'));
    expect(await screen.findByRole('button', { name: 'Usa come prova sugli impieghi' })).toBeInTheDocument();
  });

  it('il board non vede i collegamenti per scaricare i file (canDownloadFiles false)', async () => {
    const { user } = renderApp(`/fornitori/${VEN.cirrolux}`, U.roberto);
    await user.click(await screen.findByText('Problemi segnalati'));
    expect(screen.getByText(/Schermata: versione del modello cambiata il 10 novembre/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Schermata: versione del modello cambiata il 10 novembre' })).not.toBeInTheDocument();
  });

  it('documento non visibile: il 404 del download diventa una frase chiara', async () => {
    server.use(http.get('*/api/v1/vendor-documents/:id/file', () => HttpResponse.json({ error: { code: 'NOT_FOUND', message: 'Documento non trovato', details: {} } }, { status: 404 })));
    const { user } = renderApp(`/fornitori/${VEN.cirrolux}`, U.chiara);
    await user.click(await screen.findByText('Problemi segnalati'));
    await user.click(screen.getByRole('button', { name: 'Schermata: versione del modello cambiata il 10 novembre' }));
    expect(await screen.findByText(/Questo documento non è tra quelli che puoi vedere/)).toBeInTheDocument();
  });

  it('verifica: cambiare la risposta tiene la prova; «Togli» la toglie davvero (manda null)', async () => {
    const a = venDb.assessments.get(ASM.smarthub)!;
    Object.assign(a, { status: 'draft', step: 'questionnaire' });
    const before = a.answers.find((x: { key: string }) => x.key === 'limits')!.documentId;
    expect(before).toBeTruthy();
    const { user } = renderApp(`/fornitori/${VEN.altavela}/verifiche/${ASM.smarthub}`, U.chiara);
    const li = (await screen.findAllByText('Cambia il documento di prova'))[0].closest('li')!;
    await user.click(within(li).getByLabelText('In parte'));
    await waitFor(() => expect(a.answers.find((x: { key: string }) => x.key === 'limits')!.answer).toBe('partial'));
    expect(a.answers.find((x: { key: string }) => x.key === 'limits')!.documentId).toBe(before);
    await user.click(within(li).getByText('Cambia il documento di prova'));
    await user.click(await within(li).findByRole('button', { name: /^Togli / }));
    await waitFor(() => expect(a.answers.find((x: { key: string }) => x.key === 'limits')!.documentId).toBeNull());
  });


  it('Storia nell’ordine di registrazione: la data è quella del fatto e si dice quando è stato registrato più tardi', () => {
    const ev = (id: string, seq: number, occurredAt: string, summary: string, recordedAt: string | null = null) => ({
      id, seq, occurredAt, recordedAt, actorName: null, actorRole: null, action: 'x', summary, technicalSummary: null, codes: [], rationale: null,
    });
    render(
      <AuditList
        registrationOrder
        items={[
          ev('a', 3, '2026-09-30T10:00:00.000Z', 'Avviato il rinnovo'),
          ev('b', 2, '2026-11-26T10:00:00.000Z', 'Misura sotto soglia'),
          ev('c', 1, '2026-08-01T10:00:00.000Z', 'Contratto registrato', '2026-08-03T10:00:00.000Z'),
        ]}
      />,
    );
    const rows = screen.getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent(/fatto del 30 set(tembre)? 2026/);
    expect(rows[0]).toHaveTextContent('registrato più tardi, dopo fatti più recenti');
    expect(rows[1]).not.toHaveTextContent('registrato');
    expect(rows[2]).toHaveTextContent(/registrato il 3 ago(sto)? 2026/);
  });
  it('0.9.4 recordedAt: letto dalla risposta; mostrato quando differisce dal fatto; uguale al fatto vale «non noto»', () => {
    const page = normalizeAudit({ items: [{ id: 'x', seq: 1, occurredAt: '2026-01-01T10:00:00.000Z', recordedAt: '2026-01-05T10:00:00.000Z', action: 'a', summary: 'S' }], nextBefore: null });
    expect(page.items[0].recordedAt).toBe('2026-01-05T10:00:00.000Z');
    const ev = (id: string, seq: number, occurredAt: string, summary: string, recordedAt: string) => ({
      id, seq, occurredAt, recordedAt, actorName: null, actorRole: null, action: 'x', summary, technicalSummary: null, codes: [], rationale: null,
    });
    render(
      <AuditList
        registrationOrder
        items={[
          // riga di prima della migrazione: recordedAt = occurredAt, ma registrata dopo fatti più recenti
          ev('a', 2, '2026-09-30T10:00:00.000Z', 'Avviato il rinnovo', '2026-09-30T10:00:00.000Z'),
          ev('b', 1, '2026-11-26T10:00:00.000Z', 'Misura sotto soglia', '2026-11-26T10:00:00.000Z'),
        ]}
      />,
    );
    const rows = screen.getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('registrato più tardi, dopo fatti più recenti');
    expect(rows[1]).not.toHaveTextContent('registrato');
  });

  it('0.9.4: nella pagina del fornitore la storia dice quando un fatto è stato registrato più tardi', async () => {
    const r = await fetch(`http://localhost/api/v1/vendors/${VEN.altavela}/history?limit=100`, { headers: { 'X-Demo-User': U.franco } });
    const body = await r.json();
    expect(body.items.every((h: { recordedAt?: string }) => typeof h.recordedAt === 'string')).toBe(true);
    const { user } = renderApp(`/fornitori/${VEN.altavela}`, U.franco);
    await screen.findByRole('heading', { level: 1, name: 'Altavela AI' }, { timeout: 5000 });
    await user.click(screen.getByText('Storia'));
    const row = (await screen.findByText('Registrato il contratto «Servizi API 2025–2027»', undefined, { timeout: 5000 })).closest('li')!;
    expect(row).toHaveTextContent(/fatto del 25 giu(gno)? 2025/);
    expect(row).toHaveTextContent(/registrato il 2 lug(lio)? 2025/);
  });
});
