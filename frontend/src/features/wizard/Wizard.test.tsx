import { describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { db, U, userById } from '../../mocks/data';
import { wizardDb } from '../../mocks/wizard';
import { renderApp } from '../../test/render';

type User = ReturnType<typeof renderApp>['user'];

const saraId = () => [...wizardDb.sessions.values()].find((s) => s.authorId === U.sara)!.id;
const lucaId = () => [...wizardDb.sessions.values()].find((s) => s.authorId === U.luca)!.id;

/** Sceglie le voci (per inizio del testo) nella riga indicata della scheda corrente e va avanti. */
async function answer(user: User, picks: [string | null, string][], button = 'Avanti') {
  const form = await screen.findByRole('form');
  for (const [row, opt] of picks) {
    const scope = row ? within(within(form).getByRole('group', { name: new RegExp(row) })) : within(form);
    await user.click(scope.getByRole(row ? 'radio' : 'checkbox', { name: new RegExp(`^${opt}(?=[\\s,:]|$)`) }));
  }
  await user.click(within(form).getByRole('button', { name: button }));
}

async function startStory(user: User) {
  await user.type(await screen.findByLabelText('Raccontaci il progetto con parole tue'), 'Un assistente che riassume le riunioni interne del team.');
  await user.type(screen.getByLabelText('Come chiamate il progetto?'), 'Sintesi riunioni');
  await user.click(screen.getByRole('button', { name: 'Inizia' }));
}

async function firstCard(user: User) {
  const form = await screen.findByRole('form', { name: 'Per cominciare' });
  await user.click(within(within(form).getByRole('group', { name: 'Il progetto è…' })).getByRole('radio', { name: 'un\'idea' }));
  fireEvent.change(within(form).getByLabelText('Data'), { target: { value: '2027-03-01' } });
  await user.click(within(within(form).getByRole('group', { name: 'Come arriva ai risultati?' })).getByRole('radio', { name: /^impara/ }));
  await user.click(within(within(form).getByRole('group', { name: /una cosa sola o a più cose/ })).getByRole('radio', { name: 'una cosa sola' }));
  await user.click(within(form).getByRole('button', { name: 'Avanti' }));
}

describe('Wizard: ingresso e primo minuto', () => {
  it('dice che cosa succede, quanto dura e che nulla è definitivo; il racconto apre la prima scheda', async () => {
    const { user } = renderApp('/wizard', U.rinaldi);
    expect(await screen.findByRole('heading', { level: 1, name: /Racconta il progetto/ })).toBeInTheDocument();
    // 0.8.3: niente intervallo fisso; la stima la dà il server dopo il racconto
    expect(screen.getByText(/quante dipende dal progetto, e te lo diciamo appena abbiamo letto il racconto/)).toBeInTheDocument();
    // 0.8.0: il racconto può leggerlo l'assistente, ma propone soltanto; l'esito lo conferma Compliance
    expect(screen.getByText(/non spunta nulla al posto tuo, confermi o correggi tu/)).toBeInTheDocument();
    expect(screen.getByText(/Nulla è definitivo finché Compliance non conferma/)).toBeInTheDocument();
    // senza racconto non si parte
    await user.click(screen.getByRole('button', { name: 'Inizia' }));
    expect(screen.getAllByRole('alert')[0]).toHaveTextContent(/Scrivi almeno una frase|Dai un nome/);
    // un esempio riempie il campo
    await user.click(screen.getByRole('button', { name: /Un assistente che riassume le riunioni/ }));
    expect((screen.getByLabelText('Raccontaci il progetto con parole tue') as HTMLTextAreaElement).value).toContain('riunioni interne');
    await user.click(screen.getByRole('button', { name: 'Inizia' }));
    // il racconto si salva con due richieste (sessione, poi racconto): su macchine lente si attende un po' di più
    expect(await screen.findByRole('heading', { level: 1, name: /^Scheda 1$/ }, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Per cominciare' })).toHaveFocus();
    // «Tocca a te» non è mai un'etichetta nuda: dice che cosa fare
    expect(screen.getByText('Tocca a te: rispondi alla domanda qui sotto')).toBeInTheDocument();
  });

  it('il registro propone il Wizard come via principale e la registrazione a mano come alternativa', async () => {
    renderApp('/sistemi', U.rinaldi);
    expect(await screen.findByRole('link', { name: 'Nuovo progetto con il Wizard' })).toHaveAttribute('href', '/wizard');
    expect(screen.getByRole('button', { name: 'Inserimento manuale' })).toBeInTheDocument();
  });

  it('presidio wizard spento: niente sessioni nuove, ma quelle aperte restano', async () => {
    const alfa = db.tenants[userById(U.sara)!.tenantId];
    alfa.modules.find((m: { key: string }) => m.key === 'wizard').active = false;
    renderApp('/wizard', U.sara);
    expect(await screen.findByText(/Il Wizard non è attivo per la tua organizzazione/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Inizia' })).not.toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Riprendi' })).toHaveAttribute('href', `/wizard/${saraId()}`);
  });
});

describe('Wizard: schede', () => {
  it('ripresa: la dashboard ritrova la sessione di Sara e riparte dal punto esatto', async () => {
    const { user } = renderApp('/', U.sara);
    expect(await screen.findByText('Hai lasciato a metà «Sintesi dei verbali di produzione»')).toBeInTheDocument();
    await user.click(screen.getAllByRole('link', { name: 'Riprendi' })[0]);
    expect(await screen.findByRole('heading', { level: 2, name: /Il risultato riguarda persone/ })).toBeInTheDocument();
    expect(screen.getByText(/Riprendiamo da qui/)).toBeInTheDocument();
    // «Quello che ho capito» mostra le risposte già date
    // prima ciò che conta per l'esito; il resto dietro «Mostra tutto»
    const aside = screen.getByRole('complementary', { name: 'Riepilogo' });
    expect(within(aside).queryByText(/Il progetto è…:/)).not.toBeInTheDocument();
    await user.click(within(aside).getByRole('button', { name: /Mostra tutto \(\d+\)/ }));
    expect(within(aside).getByText(/Il progetto è…:/)).toBeInTheDocument();
  });

  it('«non so» è una risposta: la scheda va avanti e la cosa diventa da chiarire', async () => {
    const { user } = renderApp(`/wizard/${saraId()}`, U.sara);
    const form = await screen.findByRole('form', { name: /Il risultato riguarda persone/ });
    // senza risposta non si va avanti, e si spiega perché
    await user.click(within(form).getByRole('button', { name: 'Avanti' }));
    expect(within(form).getByRole('alert')).toHaveTextContent('Va bene anche «non so»');
    await user.click(within(form).getByRole('checkbox', { name: 'non so' }));
    await user.click(within(form).getByRole('button', { name: 'Avanti' }));
    expect(await screen.findByRole('heading', { level: 2, name: /Chi l'ha fatto/ })).toBeInTheDocument();
    const aside = screen.getByRole('complementary', { name: 'Riepilogo' });
    expect(within(aside).getByRole('heading', { name: 'Da chiarire' })).toBeInTheDocument();
    expect(within(aside).getAllByText(/non lo sai/).length).toBeGreaterThan(0);
  });

  it('correzione: si torna alla scheda precedente, la risposta attuale è preselezionata e il resto si ricalcola', async () => {
    const { user } = renderApp(`/wizard/${saraId()}`, U.sara);
    await screen.findByRole('form', { name: /Il risultato riguarda persone/ });
    await user.click(screen.getByRole('button', { name: /Torna alla domanda precedente/ }));
    const fix = await screen.findByRole('form', { name: /Una verifica per tutti/ });
    expect(within(fix).getByText('Correzione')).toBeInTheDocument();
    expect(within(fix).getByRole('checkbox', { name: 'nessuna di queste' })).toBeChecked();
    await user.click(within(fix).getByRole('button', { name: 'Salva la correzione' }));
    expect(await screen.findByText(/Risposta corretta: ho ricalcolato le domande che seguono/)).toBeInTheDocument();
    expect(await screen.findByRole('form', { name: /Il risultato riguarda persone/ })).toBeInTheDocument();
  });

  it('fermata: un possibile uso vietato ferma le schede senza allarmismo e avvisa Compliance', async () => {
    const { user } = renderApp('/wizard', U.rinaldi);
    await startStory(user);
    await firstCard(user);
    await answer(user, [[null, 'clienti']]);
    const form = await screen.findByRole('form', { name: /Una verifica per tutti/ });
    await user.click(within(form).getByRole('checkbox', { name: /^capire le emozioni/ }));
    // «nessuna di queste» sta in cima alla lista
    expect(within(form).getAllByRole('checkbox')[0]).toHaveAccessibleName('nessuna di queste');
    await user.click(within(form).getByRole('button', { name: 'Avanti' }));
    // prima di fermare tutto e avvisare due persone, una conferma in pagina; «No, ho sbagliato» toglie la voce
    expect(within(form).getByRole('group', { name: /^Hai indicato: «capire le emozioni/ })).toHaveTextContent(/Hai indicato: «capire le emozioni di chi lavora o studia, sul lavoro o a scuola»\. Se è così, mi fermo qui e avviso Compliance e il CAIO/);
    expect([...db.tasks.values()].some((t) => t.detail.category === 'wizard_prohibited')).toBe(false);
    await user.click(within(form).getByRole('button', { name: 'No, ho sbagliato' }));
    expect(within(form).getByRole('checkbox', { name: /^capire le emozioni/ })).not.toBeChecked();
    await user.click(within(form).getByRole('checkbox', { name: /^capire le emozioni/ }));
    await user.click(within(form).getByRole('button', { name: 'Avanti' }));
    await user.click(within(form).getByRole('button', { name: 'Sì, è così' }));
    expect(await screen.findByRole('heading', { name: 'Le domande si fermano qui' })).toBeInTheDocument();
    expect(screen.getByText(/Non è un’accusa e non hai sbagliato nulla/)).toBeInTheDocument();
    expect(screen.getByText(/Laura Conti \(Compliance\)/)).toBeInTheDocument();
    expect([...db.tasks.values()].some((t) => t.detail.category === 'wizard_prohibited' && t.detail.assigneeId === U.laura)).toBe(true);
  });

  it('schede finite: proposta spiegata, mai definitiva, e invio solo con la dichiarazione', async () => {
    const { user } = renderApp('/wizard', U.rinaldi);
    await startStory(user);
    await firstCard(user);
    await answer(user, [[null, 'nessuna persona']]);
    await answer(user, [[null, 'nessuna di queste']]);
    await answer(user, [['Chi l\'ha costruito', 'un fornitore, così'], ['Chi lo userà', 'solo noi']]);
    await answer(user, [['Parla o scrive', 'no'], ['Crea contenuti', 'no']]);
    await answer(user, [[null, 'nessun dato']]);
    expect(await screen.findByText('Proposta del Wizard · non è una decisione: la conferma Compliance')).toBeInTheDocument();
    expect(screen.getByText(/Le proposte del Wizard non sono mai definitive/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Che cosa serve adesso' })).toBeInTheDocument();
    // la riga «Domani»: la prima cosa da fare e la data di Compliance
    expect(screen.getByText(/rileggi la bozza già pronta della scheda del progetto/i)).toHaveTextContent(/circa 15 minuti.*Compliance risponde entro il/);
    expect(screen.getByText(/schede: finite/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Manda a Compliance' }));
    expect(screen.getByText('Per mandarla conferma la dichiarazione qui sopra.')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Le risposte descrivono il sistema come funziona davvero.' }));
    await user.click(screen.getByRole('button', { name: 'Manda a Compliance' }));
    const done = await screen.findByRole('heading', { level: 1, name: /Fatto\. Ora decide Compliance \(Laura Conti\)/ });
    // dopo l'invio la conferma è in vista: il fuoco va sul titolo «Fatto…»
    await waitFor(() => expect(done).toHaveFocus());
    // una voce sola per tutta la piattaforma: «ti avvisiamo»
    expect(done).toHaveTextContent(/Ti avvisiamo/);
    expect(done).not.toHaveTextContent(/Ti avviso io/);
    expect(screen.getByRole('heading', { name: 'Proposta inviata' })).toBeInTheDocument();
    // l'impiego nuovo è coerente: da classificare ovunque, niente documenti, ruoli o storia presi da altri impieghi
    const s = [...wizardDb.sessions.values()].find((x) => x.authorId === U.rinaldi)!;
    const sys = db.systems.get(s.systemId!)!;
    const others = [...db.systems.values()].filter((x) => x !== sys && x.tenantId === sys.tenantId);
    expect(others.map((x) => x.listItem.code)).not.toContain(sys.listItem.code);
    expect(sys.listItem.aiActCategory).toBeNull();
    expect(sys.card.classification.aiActCategory).toBeNull();
    expect(sys.card.role.aiActRoles).toBeNull();
    expect(sys.listItem.ownerName).toBe('Marco Rinaldi');
    expect((sys.chain.rows as { evidence: unknown }[]).every((r) => r.evidence === null)).toBe(true);
    expect(sys.audit.map((a: { actorName: string }) => a.actorName)).toEqual(['Marco Rinaldi']);
  });
});

describe('Wizard: la proposta cita le risposte vere', () => {
  async function upToPurpose(user: User, purpose: string) {
    await startStory(user);
    await firstCard(user);
    await answer(user, [[null, 'persone che si candidano']]);
    await answer(user, [[null, 'nessuna di queste']]);
    await answer(user, [[null, 'una proposta']]);
    await answer(user, [[null, purpose]]);
    await answer(user, [['Chi l\'ha costruito', 'un fornitore, così'], ['Chi lo userà', 'solo noi']]);
    await answer(user, [['Parla o scrive', 'no'], ['Crea contenuti', 'no']]);
    await answer(user, [[null, 'nessun dato']]);
    return screen.findByText('Proposta del Wizard · non è una decisione: la conferma Compliance');
  }

  it('alto rischio: i motivi dicono «una proposta» (la risposta data), non «un punteggio»', async () => {
    const { user } = renderApp('/wizard', U.rinaldi);
    await upToPurpose(user, 'chiamare a colloquio');
    const main = screen.getByRole('main');
    expect(main).toHaveTextContent(/Hai indicato che il risultato riguarda: persone che si candidano a un lavoro[^.]*; che produce: una proposta o un suggerimento/);
    expect(main).not.toHaveTextContent(/che produce: un punteggio/);
    expect(main).not.toHaveTextContent(/non riguarda persone/);
  }, 30000);

  it('«non so» sulla domanda decisiva: mai «rischio minimo»; «non ancora inquadrabile», valgono gli obblighi più prudenti', async () => {
    const { user } = renderApp('/wizard', U.rinaldi);
    await upToPurpose(user, 'non so');
    const main = screen.getByRole('main');
    expect(main).toHaveTextContent('Non ancora inquadrabile: valgono gli obblighi più prudenti');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/non ancora inquadrabile/);
    // nessun esito basso in evidenza (resta solo la riga tecnica «categoria diversa da rischio minimo o solo trasparenza»)
    expect(main.textContent!.replace(/diversa da rischio minimo o solo trasparenza/g, '')).not.toMatch(/rischio minimo|da determinare/);
    expect(main).not.toHaveTextContent(/non riguarda persone/);
    expect(main).toHaveTextContent(/Hai indicato che il risultato riguarda: persone che si candidano/);
  }, 30000);
});

describe('Wizard: «Quello che ho capito» parte dal racconto', () => {
  it('dopo il racconto il pannello mostra subito ciò che l’assistente ha letto, da confermare', async () => {
    const { user } = renderApp('/wizard', U.rinaldi);
    await user.type(await screen.findByLabelText('Raccontaci il progetto con parole tue'), 'Legge i CV dei candidati e prepara un riassunto per chi fa i colloqui.');
    await user.type(screen.getByLabelText('Come chiamate il progetto?'), 'Riassunto dei CV');
    await user.click(screen.getByRole('button', { name: 'Inizia' }));
    await screen.findByRole('form', { name: 'Per cominciare' });
    const aside = screen.getByRole('complementary', { name: 'Riepilogo' });
    expect(within(aside).getByRole('heading', { name: 'Dal tuo racconto ho capito' })).toBeInTheDocument();
    expect(aside).toHaveTextContent(/persone che si candidano a un lavoro/);
    expect(aside).toHaveTextContent(/da confermare/);
    expect(aside).not.toHaveTextContent(/Ancora niente/);
  });
});

describe('Wizard: esame di Compliance', () => {
  it('la conferma resta bloccata finché non si registra «Ho letto il racconto»; il server la rifiuta comunque', async () => {
    const { user } = renderApp(`/wizard/${lucaId()}/esame`, U.marta);
    // in cima: perché l'esame è arrivato qui, in parole semplici; chi agisce e un solo pulsante principale
    expect(await screen.findByText(/Prima di confermare la classificazione proposta \(«rischio minimo»\) serve che una persona legga il racconto e risponda a 3 domande/)).toBeInTheDocument();
    expect(screen.getByText('Tocca a te: leggi il racconto e rispondi alle domande')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Inizia: leggi il racconto' })).toBeInTheDocument();
    // il tipo d'esame compare una volta sola
    expect(screen.getAllByText('Con domande da controllare')).toHaveLength(1);
    expect(screen.getByRole('list', { name: 'Passi' })).toHaveTextContent(/Leggi il racconto.*Rispondi alle domande.*Conferma o rimanda all’autore/);
    expect(screen.getByLabelText('Racconto completo')).toHaveTextContent(/gestionale dei reclami/);
    const confirm = await screen.findByRole('button', { name: 'Conferma la proposta' });
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    // il motivo del blocco è accanto al pulsante, in parole semplici
    expect(confirm).toHaveAccessibleDescription(/Per confermare rispondi prima alle 3 domande e registra la lettura/);
    await user.click(confirm);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // che cosa fare, chi, che cosa succede dopo
    const next = screen.getByRole('group', { name: 'Prossimo passo' });
    expect(next).toHaveTextContent(/Che cosa fare.*Conferma la proposta «rischio minimo».*Chi.*Tu.*Che cosa succede dopo.*Confermando/);
    // anche chiamando il server direttamente la conferma senza lettura è rifiutata (gate wizard_story_read)
    const s = wizardDb.sessions.get(lucaId())!;
    const res = await fetch(`http://localhost/api/v1/tasks/${s.review!.taskId}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Demo-User': U.marta },
      body: JSON.stringify({ action: 'approve', rationale: 'Confermo senza leggere il racconto' }),
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error.details.unmet[0].key).toBe('wizard_story_read');
    // lettura: esito sotto «alto rischio», serve una citazione
    await user.type(screen.getByLabelText(/che cosa hai verificato nel racconto/), 'letto, ok.');
    await user.click(screen.getByRole('button', { name: 'Registra la lettura' }));
    expect(screen.getByText(/Per questo esame serve una frase citata dal racconto/)).toBeInTheDocument();
    const res2 = await fetch(`http://localhost/api/v1/wizard/sessions/${s.id}/story-read`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Demo-User': U.marta },
      body: JSON.stringify({ note: 'letto, ok.' }),
    });
    expect((await res2.json()).error.code).toBe('WIZARD_NOTE_TOO_GENERIC');
    // la citazione si sceglie dal racconto (qui dall’elenco, da tastiera)
    const pick = screen.getByLabelText('oppure scegli una frase:') as HTMLSelectElement;
    await user.selectOptions(pick, pick.options[1].value);
    expect(screen.getByText(/Frase citata:/)).toBeInTheDocument();
    // senza risposte alle domande non si registra: le domande mancanti sono evidenziate
    await user.click(screen.getByRole('button', { name: 'Registra la lettura' }));
    expect(screen.getByText('Mancano ancora 3 risposte: domande 1, 2 e 3. Ognuna dice che cosa manca.')).toBeInTheDocument(); // M19: in parole, con i numeri
    // risposte guidate con un clic
    const credit = screen.getByRole('group', { name: /rate, depositi, cauzioni o limiti di spesa/ });
    const manip = screen.getByRole('group', { name: /approfittare della debolezza di qualcuno/ });
    const decides = screen.getByRole('group', { name: /decidere qualcosa su queste persone/ });
    await user.click(within(credit).getByRole('radio', { name: 'No' }));
    await user.click(within(manip).getByRole('radio', { name: 'No' }));
    await user.click(within(decides).getByRole('radio', { name: 'Sì' }));
    // con «Sì» su questa domanda serve una riga: quale decisione e in quale area
    await user.click(screen.getByRole('button', { name: 'Registra la lettura' }));
    expect(screen.getByText(/^Domanda \d \(«[^»]*decidere qualcosa su queste persone[^»]*»\): con questa risposta serve una riga di spiegazione\.$/)).toBeInTheDocument(); // M19: quale domanda e che cosa manca
    expect(within(decides).getByText('Con questa risposta serve una riga di spiegazione.')).toBeInTheDocument();
    await user.type(within(decides).getByLabelText(/Quale decisione\? In quale area sensibile/), 'chi richiamare per primo, servizio clienti');
    await user.click(screen.getByRole('button', { name: 'Registra la lettura' }));
    expect(await screen.findByText(/Letto da Marta Gallo/)).toBeInTheDocument();
    // le risposte salvate sono frasi che il server accetta, con la scelta in chiaro
    const saved = wizardDb.sessions.get(lucaId())!.review!.storyReads.at(-1) as unknown as { answers: { code: string; answer: string }[] };
    expect(saved.answers).toEqual([
      { code: 'E.q.creditworthiness', answer: 'No, dal racconto non risulta.' },
      { code: 'E.q.manipulation', answer: 'No, dal racconto non risulta.' },
      { code: 'E.q.decides', answer: 'Sì: chi richiamare per primo, servizio clienti' },
    ]);
    expect(screen.getByText('Tocca a te: decidere')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Conferma la proposta' }));
    const d = screen.getByRole('dialog', { name: 'Conferma la proposta' });
    await user.type(within(d).getByLabelText(/Motivazione/), 'Rischio minimo confermato dopo la lettura.');
    await user.click(within(d).getByRole('button', { name: 'Conferma la proposta e registra' }));
    expect(await screen.findByText(/Fatto: hai scelto «Conferma la proposta»\. La decisione è registrata con il tuo nome\./)).toBeInTheDocument();
    // dopo: che cosa succede adesso (non «Intanto»: il lavoro è finito) e dove si vede l'esito, con un clic
    const after = screen.getByText(/La classificazione diventa quella confermata e gli obblighi si ricalcolano/);
    expect(after.closest('p')).toHaveTextContent(/^Che cosa succede ora:/);
    const sysId = wizardDb.sessions.get(lucaId())!.systemId;
    expect(screen.getByRole('link', { name: 'Apri la scheda del progetto' })).toHaveAttribute('href', `/sistemi/${sysId}`);
    expect(screen.getByRole('link', { name: 'Torna alle tue attività' })).toBeInTheDocument();
  });

  it('chi ha compilato non può registrare la lettura del proprio racconto', async () => {
    const s = wizardDb.sessions.get(lucaId())!;
    const res = await fetch(`http://localhost/api/v1/wizard/sessions/${s.id}/story-read`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Demo-User': U.luca },
      body: JSON.stringify({ note: 'Ho letto il mio racconto' }),
    });
    expect(res.status).toBe(403);
  });

  it('rimando: Compliance cita la frase del racconto, l’autore capisce che cosa rivedere, risponde e rimanda', async () => {
    const first = renderApp(`/wizard/${lucaId()}/esame`, U.marta);
    await screen.findByText(/serve che una persona legga il racconto/);
    await first.user.click(await screen.findByRole('button', { name: 'Rimanda all’autore la scheda «Sui dati delle persone»' }));
    const d = screen.getByRole('dialog', { name: 'Rimanda una scheda all’autore' });
    await first.user.click(within(d).getByRole('radio', { name: /Il punteggio serve al servizio clienti/ }));
    await first.user.type(within(d).getByLabelText(/Che cosa deve rivedere/), 'Il punteggio decide a chi dare un buono: verifica la risposta.');
    await first.user.click(within(d).getByRole('button', { name: 'Rimanda all’autore' }));
    expect(await screen.findByText(/Una scheda è tornata a Luca Bianchi/)).toBeInTheDocument();
    expect([...db.tasks.values()].some((t) => t.detail.category === 'wizard_return' && t.detail.assigneeId === U.luca)).toBe(true);
    cleanup();

    const { user } = renderApp(`/wizard/${lucaId()}`, U.luca);
    expect(await screen.findByRole('heading', { level: 1, name: /Compliance ti chiede di rivedere una risposta/ })).toBeInTheDocument();
    expect(screen.getByText('Marta Gallo ti chiede di rivedere una risposta')).toBeInTheDocument();
    expect(screen.getByText(/Il punteggio decide a chi dare un buono/)).toBeInTheDocument();
    // 0.6.1: la scheda da rifare arriva già pronta, con le risposte correnti; le altre non si correggono
    const form = await screen.findByRole('form', { name: 'Sui dati delle persone' });
    expect(screen.queryByRole('button', { name: /^Correggi/ })).not.toBeInTheDocument();
    for (const g of within(form).getAllByRole('group')) {
      const radios = within(g).queryAllByRole('radio');
      if (radios.length && !radios.some((r) => (r as HTMLInputElement).checked)) await user.click(radios.find((r) => r.getAttribute('name') && (r.closest('label')?.textContent ?? '').trim() === 'no') ?? radios[0]);
    }
    await user.click(within(form).getByRole('button', { name: 'Rispondi di nuovo' }));
    expect(await screen.findByText(/Hai risposto di nuovo/)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Le risposte descrivono il sistema come funziona davvero.' }));
    await user.click(screen.getByRole('button', { name: 'Manda di nuovo a Compliance' }));
    expect(await screen.findByRole('heading', { name: 'Proposta inviata' })).toBeInTheDocument();
  });

  it('l’attività d’esame porta all’esame, dove si decide', async () => {
    const s = wizardDb.sessions.get(lucaId())!;
    renderApp(`/attivita/${s.review!.taskId}`, U.marta);
    expect(await screen.findByRole('link', { name: 'Apri l’esame' })).toHaveAttribute('href', `/wizard/${s.id}/esame?attivita=${s.review!.taskId}`);
    expect(screen.getByText(/Le decisioni si prendono nell’esame/)).toBeInTheDocument();
  });
});

describe('Wizard 0.6.1: esame dopo un rimando', () => {
  it('in alto: esito sceso, risposte cambiate (anche oltre il rimando), racconto riscritto, sessioni fermate', async () => {
    const s = wizardDb.sessions.get(lucaId())!;
    const cur = s.submissions[0];
    // invio precedente: proposta più alta, una risposta diversa sulla scheda rimandata e una su un'altra scheda
    const prevAnswers = JSON.parse(JSON.stringify(s.answers)) as typeof s.answers;
    prevAnswers.find((a) => a.cardId === 'Q-DAT-02')!.rows = { quanti: ['si'], automatico: ['si'] };
    prevAnswers.find((a) => a.cardId === 'Q-PER-02')!.rows = { risposta: ['scelta'] };
    s.storyVersions.push({ version: 2, text: `${s.story} Lo usiamo solo per informare.`, at: new Date().toISOString() });
    s.story = s.storyVersions[1].text;
    cur.storyVersion = 2;
    s.submissions.push({ reviewId: 'prev', at: '2026-11-20T10:00:00.000Z', category: 'high_risk', categoryText: 'alto rischio', answers: prevAnswers, storyVersion: 1, outcome: 'returned', decidedByName: 'Marta Gallo', rationale: 'Rivedi i dati delle persone', returnedCardId: 'Q-DAT-02' });
    // una sessione dello stesso autore fermata per possibile uso vietato
    wizardDb.sessions.set('stop-1', { ...JSON.parse(JSON.stringify(s)), id: 'stop-1', title: 'Umore dei clienti al telefono', status: 'chiusa', answers: [{ cardId: 'Q-PRH-01', rows: { risposta: ['f'] } }], review: null, submissions: [], storyVersions: [] });

    renderApp(`/wizard/${s.id}/esame`, U.marta);
    const box = await screen.findByRole('region', { name: 'Da guardare prima di decidere' });
    expect(within(box).getByText(/L’esito è sceso da «alto rischio» a «rischio minimo» dopo il rimando/)).toBeInTheDocument();
    // stesso autore su un progetto diverso: nota discreta, richiudibile
    expect(within(box).getByText(/Nota: altre sessioni dello stesso autore fermate/)).toBeInTheDocument();
    expect(within(box).getByText(/«Umore dei clienti al telefono»/, { ignore: 'summary' })).toBeInTheDocument();
    expect(within(box).getByText('scheda rimandata')).toBeInTheDocument();
    expect(within(box).getAllByText('cambiata senza rimando').length).toBeGreaterThan(0);
    expect(within(box).getByText(/riscritto \(versione 1 → 2\)/)).toBeInTheDocument();
    expect(within(box).getByText(/Invii precedenti \(1\)/)).toBeInTheDocument();
    // la sezione sta prima del racconto e della decisione
    const story = screen.getByRole('heading', { name: /racconto di Luca Bianchi/i });
    expect(box.compareDocumentPosition(story) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(story).toHaveTextContent('versione 2');
  });

  it('la storia dell’impiego attribuisce l’invio a chi ha compilato, non a chi esamina', () => {
    const s = wizardDb.sessions.get(lucaId())!;
    const sent = db.systems.get(s.systemId!)!.audit.filter((a: { action: string }) => a.action === 'wizard.submitted');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((a: { actorName: string }) => a.actorName === 'Luca Bianchi')).toBe(true);
  });

  it('il CAIO vede a che punto sono le proposte che ha Compliance: chi ce l’ha, entro quando, collegamento; niente da fare per lui', async () => {
    renderApp('/wizard', U.anna);
    const box = await screen.findByRole('region', { name: /Proposte in attesa di Compliance \(1\)/ });
    expect(box).toHaveTextContent(/Niente da fare per te: decide Compliance/);
    const row = within(box).getByText(/Priorità dei reclami clienti/).closest('li')!;
    expect(row).toHaveTextContent(/Ce l’ha Marta Gallo/);
    expect(row).toHaveTextContent(/di Luca Bianchi/);
    expect(row).toHaveTextContent(/in attesa da \d+ giorni|inviata oggi/);
    expect(row).toHaveTextContent(/(scaduta|da decidere entro) (il|l’)/);
    expect(within(row).getByRole('link', { name: /Apri la proposta Priorità dei reclami clienti/ })).toHaveAttribute('href', `/wizard/${lucaId()}/esame`);
    // non sono esami suoi: niente «Esami da fare» né «Tocca a te»
    expect(screen.queryByRole('region', { name: /Esami da fare/ })).not.toBeInTheDocument();
  });

  it('«Esami da fare» per Compliance, con il totale', async () => {
    renderApp('/wizard', U.marta);
    const list = await screen.findByRole('region', { name: /Esami da fare \(1\)/ });
    expect(within(list).getByText(/Priorità dei reclami clienti/)).toBeInTheDocument();
    expect(within(list).getByText('con domande da controllare')).toBeInTheDocument();
    expect(within(list).getByRole('link', { name: /Apri l’esame di Priorità dei reclami clienti/ })).toBeInTheDocument();
  });

  it('dopo il rimando di una scheda le altre non si possono cambiare (409 WIZARD_CARD_LOCKED dal server)', async () => {
    const s = wizardDb.sessions.get(lucaId())!;
    s.status = 'rimandata';
    s.returned = { useCase: 'u1', cardId: 'Q-DAT-02', quote: null, note: 'Rivedi', byName: 'Marta Gallo', at: new Date().toISOString() };
    const res = await fetch(`http://localhost/api/v1/wizard/sessions/${s.id}/answers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Demo-User': U.luca },
      body: JSON.stringify({ cardId: 'Q-PRH-01', rows: { risposta: ['nessuna'] } }),
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('WIZARD_CARD_LOCKED');
    renderApp(`/wizard/${s.id}`, U.luca);
    expect(await screen.findByRole('form', { name: 'Sui dati delle persone' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Correggi/ })).not.toBeInTheDocument();
  });
});

describe('Wizard 0.6.4: viste dell’auditor', () => {
  it('campione degli esami: esito, tipo, tempo, lettura e segnali da guardare, senza azioni', async () => {
    // esame confermato in fretta, con una citazione minima
    const s = wizardDb.sessions.get(lucaId())!;
    s.status = 'confermata';
    s.review!.outcome = 'confirmed';
    s.review!.decidedByName = 'Marta Gallo';
    s.review!.decidedAt = new Date(Date.parse(s.submittedAt ?? s.createdAt) + 60_000).toISOString();
    s.review!.storyReads.push({ by: U.marta, name: 'Marta Gallo', at: s.review!.decidedAt, note: 'ok letto', quote: 'il punteggio serve', answers: [] } as never);
    const auditor = '20000000-0000-4000-8000-000000000106'; // Nicola Serra, auditor di Beta
    renderApp('/wizard/campione?filtro=bassi', auditor);
    expect(await screen.findByRole('heading', { level: 1, name: 'Campione degli esami del Wizard' })).toBeInTheDocument();
    const item = (await screen.findByRole('link', { name: 'Priorità dei reclami clienti' })).closest('li')!;
    expect(within(item).getByText('rischio minimo')).toBeInTheDocument();
    expect(within(item).getByText('con domande da controllare')).toBeInTheDocument();
    const signals = within(item).getByRole('list', { name: 'Segnali da guardare' });
    // 0.6.5: i segnali arrivano dal server (testo e persona)
    expect(signals).toHaveTextContent(/Decisione presa poco dopo l’apertura dell’esame — Marta Gallo/);
    expect(signals).toHaveTextContent(/Citazione molto breve/);
    expect(signals).toHaveTextContent(/Nota di lettura molto breve/);
    expect(screen.getByText(/viene registrato nella storia dell’organizzazione/)).toBeInTheDocument();
    // filtro «solo con segnali»
    const { user } = { user: (await import('@testing-library/user-event')).default.setup() };
    await user.click(screen.getByRole('checkbox', { name: 'Solo gli esami con segnali da guardare' }));
    expect(await screen.findByText(/con almeno un segnale da guardare. I segnali sono calcolati su tutto l’archivio/)).toBeInTheDocument();
    expect(screen.getByText('«il punteggio serve»')).toBeInTheDocument();
    expect(screen.getByText(/non dicono che un esame sia sbagliato/)).toBeInTheDocument();
  });

  it('esame in sola lettura: racconto e letture, nessuna azione', async () => {
    const auditor = '20000000-0000-4000-8000-000000000106';
    renderApp(`/wizard/campione/${lucaId()}`, auditor);
    expect(await screen.findByText(/Sola lettura: racconto, versioni e letture/)).toBeInTheDocument();
    expect(screen.getByLabelText('Racconto completo')).toHaveTextContent(/gestionale dei reclami/);
    expect(screen.queryByRole('button', { name: /Registra la lettura|Conferma la proposta|Rimanda/ })).not.toBeInTheDocument();
  });
});
