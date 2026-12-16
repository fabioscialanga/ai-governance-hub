import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { renderApp } from '../../test/render';
import { expandMenu, findMenuLink, fullMenu } from '../../test/menu';
import { server } from '../../mocks/server';
import { SYS, U, userById } from '../../mocks/data';
import { CSV_MAX_BYTES, importMetricsCsv, OTASK, PT, ovDb, lastClosedPeriod, runMetricsReminders } from '../../mocks/oversight';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function api(user: string, path: string, method = 'GET', body?: unknown) {
  const r = await fetch(`http://localhost/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Demo-User': user },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as Json };
}

describe('Sorveglianza umana: menu e accesso', () => {
  it('è una voce di «menu» per il CAIO; HR e Procurement non la vedono; in Beta (presidio spento) non c’è', async () => {
    const a = renderApp('/', U.franco);
    expect(await findMenuLink('Sorveglianza umana')).toHaveAttribute('href', '/sorveglianza');
    a.unmount();
    for (const u of [U.davide, U.chiara, U.anna]) {
      const r = renderApp('/', u);
      await fullMenu();
      expect(within(expandMenu()).queryByRole('link', { name: 'Sorveglianza umana' })).not.toBeInTheDocument();
      r.unmount();
    }
  });

  it('a presidio spento la pagina lo dice, senza errori', async () => {
    renderApp('/sorveglianza', U.anna);
    expect(await screen.findByText('Questo presidio non è attivo per la tua organizzazione.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('con un server che non conosce il presidio (oggi il backend vero) tutti i ruoli leggono solo «in arrivo», senza «non è attivo» né errori', async () => {
    server.use(http.get('*/api/v1/modules', () => HttpResponse.json([{ key: 'registry', label: 'Registro', active: true, alwaysOn: true }])));
    for (const u of [U.anna, U.marta, U.luca]) {
      const r = renderApp('/sorveglianza', u);
      const main = await screen.findByRole('main');
      expect(await within(main).findByText(/non è ancora disponibile su questa installazione, non c’è niente da fare per ora/)).toHaveTextContent('In arrivo:');
      expect(within(main).queryByText(/non è attivo per la tua organizzazione/)).not.toBeInTheDocument();
      expect(within(main).queryByText(/chiedi al CAIO/)).not.toBeInTheDocument();
      expect(within(main).queryByRole('link', { name: 'Presidi attivi' })).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      r.unmount();
    }
  });

  it('registrare la base per i dati sui tempi: una sola voce di registro per l’ambito, la storia dei punti la mostra (sorv-0.2.0)', async () => {
    const docId = 'b2000000-0000-4000-8000-000000000001';
    const before = (await api(U.davide, `/decision-points/${PT.cv01}`)).body.history.length;
    const r = await api(U.davide, '/settings/oversight/time-data-basis', 'PUT', { scope: 'tenant', documentId: docId, workersInformedAt: '2026-11-30' });
    expect(r.status).toBe(200);
    const point = await api(U.laura, `/decision-points/${PT.cv01}`);
    expect(point.body.history).toHaveLength(before + 1);
    const last = point.body.history.find((h: Json) => h.action === 'oversight.time_basis_registered');
    expect(last.summary).toMatch(/Registrata la base per i dati sui tempi per tutta l’organizzazione: persone informate il 30 novembre 2026/);
    expect(last.actorName).toBe('Davide Ruggiero');
    // ambito organizzazione: una voce nel registro dell'organizzazione, nessuna copia nel registro dell'impiego (S.12, punto 10)
    const sysTrail = await api(U.franco, `/systems/${SYS.selezioneCv}/audit-trail`);
    expect(JSON.stringify(sysTrail.body)).not.toContain('oversight.time_basis_registered');
    const org = await api(U.franco, '/audit-trail?scope=organization');
    expect(JSON.stringify(org.body).split('oversight.time_basis_registered').length - 1).toBe(1);

    // base per un solo impiego: solo i suoi punti, una voce nel registro di quell'impiego
    const sc = (await api(U.laura, `/decision-points/${PT.sc01}`)).body.history.length;
    const cv = (await api(U.laura, `/decision-points/${PT.cv01}`)).body.history.length;
    expect((await api(U.laura, '/settings/oversight/time-data-basis', 'PUT', { scope: 'system', systemId: SYS.supportoClienti, documentId: docId, workersInformedAt: '2026-12-01' })).status).toBe(200);
    expect((await api(U.laura, `/decision-points/${PT.sc01}`)).body.history).toHaveLength(sc + 1);
    expect((await api(U.laura, `/decision-points/${PT.cv01}`)).body.history).toHaveLength(cv);
    const scTrail = await api(U.franco, `/systems/${SYS.supportoClienti}/audit-trail`);
    expect(JSON.stringify(scTrail.body).split('oversight.time_basis_registered').length - 1).toBe(1);
    // un ambito «organizzazione» non porta un impiego
    expect((await api(U.laura, '/settings/oversight/time-data-basis', 'PUT', { scope: 'tenant', systemId: SYS.supportoClienti, documentId: docId, workersInformedAt: '2026-12-01' })).status).toBe(400);
  });

  it('isolamento: Beta non vede i punti di Alfa e Alfa non vede il punto canarino di Beta', async () => {
    const beta = await api(U.anna, `/decision-points/${PT.cv01}`);
    expect(beta.status).toBe(409); // presidio spento in Beta: nessun dato esce
    expect(JSON.stringify(beta.body)).not.toContain('Esclusione automatica');
    const alfa = await api(U.franco, `/decision-points/${PT.beta}`);
    expect(alfa.status).toBe(404);
    const overview = await api(U.franco, '/oversight');
    expect(overview.status).toBe(200);
    expect(JSON.stringify(overview.body)).not.toContain('CANARY-BETA');
  });

  it('permessi per ruolo: Procurement e HR senza panoramica, il board senza dettaglio, HR solo sui punti dove esamina', async () => {
    expect((await api(U.chiara, '/oversight')).status).toBe(403);
    expect((await api(U.davide, '/oversight')).status).toBe(403);
    expect((await api(U.roberto, '/oversight')).status).toBe(200);
    expect((await api(U.roberto, `/decision-points/${PT.cv01}`)).status).toBe(403);
    expect((await api(U.chiara, `/decision-points/${PT.cv01}`)).status).toBe(403);
    // Davide esamina le esclusioni di Selezione CV: vede quel punto, non quello di Supporto Clienti
    expect((await api(U.davide, `/decision-points/${PT.cv01}`)).status).toBe(200);
    expect((await api(U.davide, `/decision-points/${PT.sc01}`)).status).toBe(404);
    // un responsabile vede solo i propri impieghi
    const rinaldi = await api(U.rinaldi, `/decision-points/${PT.cv01}`);
    expect(rinaldi.status).toBe(404);
    const giulia = await api(U.giulia, `/decision-points/${PT.cv01}`);
    expect(giulia.body.permissions).toMatchObject({ canRecordMetrics: true, canAssess: false, canAssign: true, canRegisterTimeBasis: false });
    const laura = await api(U.laura, `/decision-points/${PT.cv01}`);
    expect(laura.body.permissions).toMatchObject({ canRecordMetrics: true, canAssign: false, canRegisterTimeBasis: true });
    const elena = await api(U.elena, `/decision-points/${PT.cv01}`);
    expect(elena.body.permissions).toMatchObject({ canRecordMetrics: false, canAssign: false, canEditDesign: false });
  });
});

describe('Sorveglianza umana: il caso demo', () => {
  it('la panoramica mette prima Selezione CV in allarme, con la verifica anticipata; il CAIO non ha niente da fare', async () => {
    renderApp('/sorveglianza', U.franco);
    expect(await screen.findByRole('heading', { level: 1, name: 'Sorveglianza umana' })).toBeInTheDocument();
    expect(await screen.findByText((_, el) => !!el?.matches('.sh__status') && el.textContent === 'Un impiego ha un allarme: se ne occupa chi è indicato.')).toBeInTheDocument();
    expect(screen.getByText('Niente da fare per te sulla sorveglianza', { selector: '.sh__actor' })).toBeInTheDocument();
    const cards = screen.getAllByRole('listitem').filter((li) => li.classList.contains('ovs-sys'));
    expect(cards[0]).toHaveTextContent('Selezione CV');
    expect(cards[0]).toHaveTextContent('Allarme su «Scarto automatico dei candidati»: esame troppo rapido. Verifica anticipata entro il 30 dicembre.');
    expect(within(cards[0]).getByRole('link', { name: /^Scarto automatico dei candidati:/ })).toHaveAttribute('href', `/sorveglianza/punti/${PT.cv01}`);
    // un impiego che incide su persone ma senza punti resta nel conteggio
    expect(screen.getByText('Nessuna decisione indicata: servono i punti decisionali.')).toBeInTheDocument();
    // nessun dato per persona
    expect(document.querySelector('.ovs-page')?.textContent).not.toContain('Davide');
  });

  it('Giulia trova in «Da fare per te» l’allarme, i dati da caricare e la decisione da confermare', async () => {
    renderApp('/sorveglianza', U.giulia);
    const mine = await screen.findByRole('list', { name: 'Da fare per te' });
    const rows = within(mine).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(mine).toHaveTextContent('Valuta l’allarme: esame troppo rapido');
    expect(mine).toHaveTextContent('Ordine delle candidature mostrato al selezionatore');
    expect(within(mine).getByRole('link', { name: /Valuta l’allarme: esame troppo rapido.*Registra la tua valutazione/ })).toHaveAttribute('href', `/attivita/${OTASK.cvAlarm}?valuta=1`);
    // un solo pulsante principale, sulla prima cosa da fare
    expect(screen.getAllByRole('link', { name: 'Registra la tua valutazione' })).toHaveLength(1);
  });

  it('la pagina del punto in allarme dice che cosa fare, se il controllo è reale e come è definito', async () => {
    renderApp(`/sorveglianza/punti/${PT.cv01}`, U.giulia);
    expect(await screen.findByRole('heading', { level: 1, name: 'Scarto automatico dei candidati' })).toBeInTheDocument();
    const next = document.querySelector('header.sh') as HTMLElement;
    expect(within(next).getByText('Tocca a te: registra la tua valutazione', { selector: '.sh__actor' })).toBeInTheDocument();
    // G1: la frase in parole comuni al posto di «Valuta l’allarme: esame troppo rapido. Il tempo mediano è…»
    expect(next).toHaveTextContent('un esame dura in media 9 secondi, mentre ne servirebbero almeno 45');
    expect(within(next).getByRole('link', { name: 'Registra la tua valutazione' })).toHaveAttribute('href', `/attivita/${OTASK.cvAlarm}?valuta=1`);
    const op = screen.getByRole('region', { name: 'I numeri del controllo' });
    expect(op).toHaveTextContent('310 su 310 decisioni esaminate da una persona');
    expect(within(op).getByRole('list', { name: /^Segnali di/ })).toHaveTextContent('Il tempo mediano (9 s) è inferiore al minimo previsto (45 s). Verifica se il controllo è stato svolto in modo adeguato.');
    expect(within(op).getByRole('link', { name: 'Verifica anticipata' })).toBeInTheDocument();
    const def = screen.getByRole('region', { name: 'Come è definita' });
    expect(def).toHaveTextContent('Giulia Moretti');
    expect(def).toHaveTextContent('Davide Ruggiero · Revisore');
    expect(def).toHaveTextContent('formazione richiesta');
    expect(screen.getByRole('region', { name: 'Azioni collegate' })).toHaveTextContent('Riportare l’obiettivo di casi per turno entro la capacità');
  });

  it('il board vede il quadro ma non apre i punti', async () => {
    renderApp('/sorveglianza', U.roberto);
    expect(await screen.findByText(/Selezione CV/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Scarto automatico dei candidati:/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Da fare per te' })).not.toBeInTheDocument();
  });

  it('la scheda dell’impiego ha la sezione con il prossimo passo; la dashboard il riquadro', async () => {
    const a = renderApp(`/sistemi/${SYS.selezioneCv}`, U.giulia);
    // nel riepilogo una riga con lo stato; il dettaglio nella scheda «Controlli umani e verifiche»
    expect(await screen.findByText(/^Sorveglianza umana: /)).toBeInTheDocument();
    await a.user.click(await screen.findByRole('tab', { name: 'Controlli umani e verifiche' }));
    const sec = await screen.findByRole('region', { name: 'Sorveglianza umana' });
    expect(sec).toHaveTextContent('Serve perché');
    expect(within(sec).getByRole('link', { name: /^Scarto automatico dei candidati:/ })).toBeInTheDocument();
    a.unmount();
    renderApp('/', U.franco);
    const box = await screen.findByRole('region', { name: 'Sorveglianza umana' });
    expect(box).toHaveTextContent('allarme aperto');
    expect(within(box).getByRole('link', { name: 'Apri la sorveglianza' })).toHaveAttribute('href', '/sorveglianza');
  });

  it('in «Le mie attività» l’attività porta al punto decisionale', async () => {
    renderApp(`/attivita/${OTASK.cv02Identify}`, U.giulia);
    const link = await screen.findByRole('link', { name: 'Descrivi la decisione' });
    expect(link).toHaveAttribute('href', `/sorveglianza/punti/${PT.cv02}`);
  });
});

describe('Sorveglianza umana: regole del server finto', () => {
  it('una decisione di categoria A non si controlla a campione (409) e C non è ammessa con effetti giuridici (400)', async () => {
    // si riporta il punto al passo di progettazione con un nuovo punto di Selezione CV
    const created = await api(U.giulia, `/systems/${SYS.selezioneCv}/decision-points`, 'POST', {
      name: 'Rifiuto automatico dei candidati senza titolo', whereFormed: 'Il sistema scarta in automatico chi non ha il titolo richiesto.', affects: 'Candidati',
      effectType: 'legal_or_similar', reversibility: 3, automatedWithoutReview: true,
    });
    expect(created.status).toBe(201);
    expect(created.body.categoryProposal.category).toBe('A');
    const id = created.body.decisionPoint.id;
    const badC = await api(U.giulia, `/decision-points/${id}`, 'PATCH', { category: 'C', categoryRationale: 'Ci sembra poco rilevante per il candidato.' });
    expect(badC.status).toBe(400);
    const okA = await api(U.giulia, `/decision-points/${id}`, 'PATCH', { category: 'A', categoryRationale: 'Confermata la proposta: decisione solo automatizzata con effetti giuridici.' });
    expect(okA.status).toBe(200);
    const task = okA.body.nextStep.primaryAction.taskId;
    expect((await api(U.giulia, `/tasks/${task}/complete`, 'POST', {})).status).toBe(200);
    const sampling = await api(U.giulia, `/decision-points/${id}/design`, 'PUT', { controlModel: 'sampling', doubleValidation: false });
    expect(sampling.status).toBe(409);
    expect(sampling.body.error.code).toBe('CATEGORY_A_NOT_REDUCIBLE');
  });

  it('doppia validazione con la stessa persona: 400 SAME_PERSON_DOUBLE_VALIDATION', async () => {
    const assign = (role: string) => api(U.giulia, `/decision-points/${PT.cv01}/assignments`, 'POST', { userId: U.davide, oversightRole: role, tier: 'all', authority: 'Conferma o annulla', validFrom: '2026-12-04', qualificationRequired: true });
    const r = await assign('second_reviewer');
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('SAME_PERSON_DOUBLE_VALIDATION');
  });

  it('flusso completo su «Ordine delle candidature»: categoria, controllo, quattro condizioni, approvazione del CAIO', async () => {
    const id = PT.cv02;
    const cat = await api(U.giulia, `/decision-points/${id}`, 'PATCH', { category: 'B', categoryRationale: 'Confermata la proposta: l’ordine incide su chi viene letto per primo.' });
    expect(cat.status).toBe(200);
    expect((await api(U.giulia, `/tasks/${OTASK.cv02Identify}/complete`, 'POST', {})).status).toBe(200);
    // progettazione: misto con le tre fasce, chi sospende, un revisore
    let p = (await api(U.giulia, `/decision-points/${id}`)).body;
    expect(p.workflow.currentStep).toBe(2);
    const designTask = p.nextStep.primaryAction.taskId;
    const early = await api(U.giulia, `/tasks/${designTask}/complete`, 'POST', {});
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('GATE_NOT_SATISFIED');
    expect((await api(U.giulia, `/decision-points/${id}/design`, 'PUT', {
      controlModel: 'mixed', doubleValidation: false, suspensionHolderId: U.giulia, technicalDisableAvailable: 'yes',
      tiers: { threshold: { rule: 'Punteggio sotto 50' }, sample: { frequency: 'settimanale', size: 20 }, uncertainty: { available: false, note: 'Il sistema non segnala i casi incerti: chiesto al fornitore' } },
    })).status).toBe(200);
    expect((await api(U.giulia, `/decision-points/${id}/assignments`, 'POST', { userId: U.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Riordina e legge le candidature in fondo', validFrom: '2026-12-04', qualificationRequired: true })).status).toBe(201);
    expect((await api(U.giulia, `/tasks/${designTask}/complete`, 'POST', {})).status).toBe(200);
    // le quattro condizioni: Giulia (responsabile e progettista) non può; le verifica Laura
    const sod = await api(U.giulia, `/decision-points/${id}/assessment`, 'PUT', {});
    expect(sod.status).toBe(403);
    p = (await api(U.laura, `/decision-points/${id}`)).body;
    expect(p.permissions.canAssess).toBe(true);
    const note = 'Riscontro verificato sui documenti e con un colloquio con i selezionatori del reparto.';
    expect((await api(U.laura, `/decision-points/${id}/assessment`, 'PUT', {
      competence: { result: 'satisfied', note }, authority: { result: 'satisfied', note }, timeAndLoad: { result: 'partial', note, shiftMinutes: 420, targetPerShift: 100 }, traceability: { result: 'satisfied', note },
    })).status).toBe(200);
    expect((await api(U.laura, `/tasks/${p.nextStep.primaryAction.taskId}/complete`, 'POST', {})).status).toBe(200);
    // approvazione: la fa il CAIO (Laura ha verificato); senza tempo minimo e tasso d'errore serve «con condizioni»
    p = (await api(U.franco, `/decision-points/${id}`)).body;
    expect(p.nextStep.primaryAction.kind).toBe('open_decision');
    const approvalTask = p.nextStep.primaryAction.taskId;
    const plain = await api(U.franco, `/tasks/${approvalTask}/decision`, 'POST', { action: 'approve', rationale: 'Il controllo misto è proporzionato.' });
    expect(plain.status).toBe(409);
    const ok = await api(U.franco, `/tasks/${approvalTask}/decision`, 'POST', { action: 'approve_with_conditions', rationale: 'Il controllo misto è proporzionato.', conditions: ['Stimare il tempo minimo entro gennaio'] });
    expect(ok.status).toBe(200);
    p = (await api(U.giulia, `/decision-points/${id}`)).body;
    expect(p.status).toBe('approved');
    expect(p.actions.some((a: Json) => /tempo/.test(a.title))).toBe(true);
  });

  it('chi ha progettato il controllo non verifica le quattro condizioni (SoD-OVS-1)', async () => {
    const p = ovDb.points.get(PT.cv02)!;
    p.step = 'conditions';
    p.designerId = U.laura;
    const r = await api(U.laura, `/decision-points/${PT.cv02}/assessment`, 'PUT', {});
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('SEGREGATION_OF_DUTIES');
  });

  it('i dati: schema chiuso, niente identificativi di persone, mese chiuso, base per i tempi; un allarme apre la verifica', async () => {
    const period = lastClosedPeriod();
    const extra = await api(U.giulia, `/decision-points/${PT.cv01}/metrics`, 'POST', { period, totalCritical: 10, reviewed: 10, autoWithoutReview: 0, deviations: 0, reviewerId: U.davide });
    expect(extra.status).toBe(400);
    const sum = await api(U.giulia, `/decision-points/${PT.cv01}/metrics`, 'POST', { period, totalCritical: 10, reviewed: 8, autoWithoutReview: 1, deviations: 0 });
    expect(sum.status).toBe(400);
    expect(sum.body.error.details.field).toBe('totalCritical');
    ovDb.bases.length = 0;
    const noBasis = await api(U.giulia, `/decision-points/${PT.cv01}/metrics`, 'POST', { period, totalCritical: 300, reviewed: 300, autoWithoutReview: 0, deviations: 12, medianReviewSeconds: { ordinary: 60 } });
    expect(noBasis.status).toBe(409);
    expect(noBasis.body.error.code).toBe('TIME_DATA_BASIS_MISSING');
    // senza tempi si carica: il promemoria del mese si chiude
    const ok = await api(U.giulia, `/decision-points/${PT.cv01}/metrics`, 'POST', { period, totalCritical: 300, reviewed: 300, autoWithoutReview: 0, deviations: 12 });
    expect(ok.status).toBe(201);
    const tasks = await api(U.giulia, `/tasks/${OTASK.cvMetrics}`);
    expect(tasks.body.status).toBe('done');
  });

  it('dalla pagina si caricano i dati del mese e si vede il risultato in una frase', async () => {
    const { user } = renderApp(`/sorveglianza/punti/${PT.sc01}`, U.laura);
    await screen.findByRole('heading', { level: 1, name: 'Risposte informative sullo stato delle richieste' });
    await user.click(screen.getByRole('button', { name: 'Carica i dati' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Decisioni in totale'), '1000');
    await user.type(within(dialog).getByLabelText('Esaminate da una persona'), '50');
    await user.type(within(dialog).getByLabelText('Prese senza esame'), '900');
    await user.type(within(dialog).getByLabelText('Esiti cambiati da chi esamina'), '2');
    fireEvent.submit(within(dialog).getByRole('button', { name: 'Registra i dati' }).closest('form')!);
    expect(await within(dialog).findByText(/Esaminate \(50\) più senza esame \(900\) devono dare il totale \(1000\)/)).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText('Prese senza esame'));
    await user.type(within(dialog).getByLabelText('Prese senza esame'), '950');
    await user.click(within(dialog).getByRole('button', { name: 'Registra i dati' }));
    expect(await screen.findByText(/^Dati di .* registrati/)).toBeInTheDocument();
    await waitFor(() => expect(ovDb.metrics.some((m) => m.decisionPointId === PT.sc01 && m.totalCritical === 1000)).toBe(true));
  });
});

/* ---------- sorv-0.2.0: il server finto si comporta come il backend vero (S.12 «Scostamenti dal mock») ---------- */

const NOTE = 'Riscontro verificato sui documenti e con un colloquio con i selezionatori del reparto.';
const ASSESS = { competence: { result: 'satisfied', note: NOTE }, authority: { result: 'satisfied', note: NOTE }, timeAndLoad: { result: 'satisfied', note: NOTE, shiftMinutes: 420, targetPerShift: 100 }, traceability: { result: 'satisfied', note: NOTE } };
const DESIGN_B = {
  controlModel: 'in_the_loop', doubleValidation: false, suspensionHolderId: U.giulia, technicalDisableAvailable: 'yes',
  minReviewSeconds: { ordinary: 30 }, minReviewSource: 'Prova su 30 casi', knownErrorRate: 0.05, knownErrorSource: 'Scheda del fornitore',
};
const tomorrow = () => new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);

/** Porta DP-011-02 fino al passo indicato; restituisce l'id dell'attività del passo. */
async function cv02To(step: 'design' | 'conditions' | 'approval'): Promise<string> {
  const id = PT.cv02;
  await api(U.giulia, `/decision-points/${id}`, 'PATCH', { category: 'B', categoryRationale: 'Confermata la proposta: l’ordine incide su chi viene letto.' });
  await api(U.giulia, `/tasks/${OTASK.cv02Identify}/complete`, 'POST', {});
  let p = (await api(U.giulia, `/decision-points/${id}`)).body;
  if (step === 'design') return p.nextStep.primaryAction.taskId;
  await api(U.giulia, `/decision-points/${id}/design`, 'PUT', DESIGN_B);
  await api(U.giulia, `/decision-points/${id}/assignments`, 'POST', { userId: U.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Legge le candidature in fondo', validFrom: '2026-12-01', qualificationRequired: false });
  expect((await api(U.giulia, `/tasks/${p.nextStep.primaryAction.taskId}/complete`, 'POST', {})).status).toBe(200);
  p = (await api(U.laura, `/decision-points/${id}`)).body;
  if (step === 'conditions') return p.nextStep.primaryAction.taskId;
  expect((await api(U.laura, `/decision-points/${id}/assessment`, 'PUT', ASSESS)).status).toBe(200);
  expect((await api(U.laura, `/tasks/${p.nextStep.primaryAction.taskId}/complete`, 'POST', {})).status).toBe(200);
  return (await api(U.franco, `/decision-points/${id}`)).body.nextStep.primaryAction.taskId;
}

describe('Sorveglianza umana: scostamenti del backend riprodotti (sorv-0.2.0)', () => {
  it('percorso senza istanza: workflowId = id del punto; `tiers` «non richiesta» con un modello non misto', async () => {
    const created = await api(U.giulia, `/systems/${SYS.selezioneCv}/decision-points`, 'POST', {
      name: 'Promemoria ai candidati', whereFormed: 'Il sistema invia in automatico i promemoria dei colloqui.', affects: 'Candidati', effectType: 'minor', reversibility: 1,
    });
    expect(created.status).toBe(201);
    expect(created.body.workflowId).toBe(created.body.decisionPoint.id);
    const task = await api(U.giulia, `/tasks/${OTASK.cv02Identify}`);
    expect(task.body.workflow.id).toBe(PT.cv02);
    expect(task.body.workflow.type).toBe('decision_point_setup');
    const designTask = await cv02To('design');
    await api(U.giulia, `/decision-points/${PT.cv02}/design`, 'PUT', { controlModel: 'sampling', doubleValidation: false });
    const d = await api(U.giulia, `/tasks/${designTask}`);
    const tiers = d.body.conditions.find((c: Json) => c.key === 'tiers');
    expect(tiers).toMatchObject({ satisfied: true, detail: 'Non richiesta in questo caso' });
  });

  it('approvazione: ordine del motore in allowedActions; SoD-OVS-2 prima del gate; condizioni superate nella risposta', async () => {
    const approval = await cv02To('approval');
    const t = await api(U.franco, `/tasks/${approval}`);
    expect(t.body.allowedActions).toEqual(['approve', 'request_integration', 'approve_with_conditions', 'reject']);
    // se Franco avesse progettato il controllo: 403 con la regola, anche se il gate non è soddisfatto
    ovDb.points.get(PT.cv02)!.designerId = U.franco;
    ovDb.points.get(PT.cv02)!.minReviewSource = null;
    const sod = await api(U.franco, `/tasks/${approval}/decision`, 'POST', { action: 'approve', rationale: 'Il controllo è proporzionato.' });
    expect(sod.status).toBe(403);
    expect(sod.body.error.details.rule).toBe('SoD-OVS-2');
    ovDb.points.get(PT.cv02)!.designerId = U.giulia;
    const ok = await api(U.franco, `/tasks/${approval}/decision`, 'POST', { action: 'approve_with_conditions', rationale: 'Il controllo è proporzionato.', conditions: ['Documentare la stima del tempo minimo'] });
    expect(ok.status).toBe(200);
    expect(ok.body.waivedConditions).toEqual([{ key: 'min_time', label: 'Tempo minimo d’esame stimato e documentato' }]);
    expect((await api(U.giulia, `/decision-points/${PT.cv02}`)).body.approvalConditions).toEqual(['Documentare la stima del tempo minimo']);
  });

  it('dopo «Rimanda alla progettazione» la verifica delle quattro condizioni va rifatta', async () => {
    const approval = await cv02To('approval');
    expect((await api(U.franco, `/tasks/${approval}/decision`, 'POST', { action: 'request_integration', rationale: 'Manca la seconda persona sui casi dubbi.' })).status).toBe(200);
    let p = (await api(U.giulia, `/decision-points/${PT.cv02}`)).body;
    expect(p.workflow.currentStep).toBe(2);
    expect((await api(U.giulia, `/tasks/${p.nextStep.primaryAction.taskId}/complete`, 'POST', {})).status).toBe(200);
    p = (await api(U.laura, `/decision-points/${PT.cv02}`)).body;
    const assessTask = p.nextStep.primaryAction.taskId;
    const stale = await api(U.laura, `/tasks/${assessTask}/complete`, 'POST', {});
    expect(stale.status).toBe(409);
    expect(stale.body.error.details.unmet.map((u: Json) => u.key)).toContain('assessed');
    expect((await api(U.laura, `/decision-points/${PT.cv02}/assessment`, 'PUT', ASSESS)).status).toBe(200);
    expect((await api(U.laura, `/tasks/${assessTask}/complete`, 'POST', {})).status).toBe(200);
  });

  it('un incarico che inizia più avanti non conta oggi (validFrom)', async () => {
    const designTask = await cv02To('design');
    await api(U.giulia, `/decision-points/${PT.cv02}/design`, 'PUT', DESIGN_B);
    const r = await api(U.giulia, `/decision-points/${PT.cv02}/assignments`, 'POST', { userId: U.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Legge le candidature', validFrom: tomorrow(), qualificationRequired: false });
    expect(r.status).toBe(201);
    expect(r.body.assignment.active).toBe(false);
    const done = await api(U.giulia, `/tasks/${designTask}/complete`, 'POST', {});
    expect(done.status).toBe(409);
    expect(done.body.error.details.unmet.map((u: Json) => u.key)).toEqual(['reviewers']);
  });

  it('policy interna: CAIO e Compliance la impostano; il perimetro cambia; altri ruoli e impieghi di altri: no', async () => {
    expect((await api(U.giulia, '/settings/oversight/internal-policy', 'PUT', { systemIds: [] })).status).toBe(403);
    expect((await api(U.laura, '/settings/oversight/internal-policy', 'PUT', { systemIds: ['30000000-0000-4000-8000-000000000102'] })).status).toBe(400);
    expect((await api(U.laura, '/settings/oversight/internal-policy', 'PUT', { systemIds: [], extra: 1 })).status).toBe(400);
    const off = await api(U.laura, '/settings/oversight/internal-policy', 'PUT', { systemIds: [], note: 'Revisione della policy' });
    expect(off.status).toBe(200);
    // sorv-0.2.1: la PUT risponde con la vista completa
    expect(off.body).toEqual({ internalPolicy: { systemIds: [], systems: [], note: 'Revisione della policy', updatedByName: 'Laura Conti', updatedAt: expect.any(String) } });
    expect(JSON.stringify((await api(U.franco, '/oversight')).body)).not.toContain('Supporto Clienti');
    const on = await api(U.franco, '/settings/oversight/internal-policy', 'PUT', { systemIds: [SYS.supportoClienti, SYS.supportoClienti.toUpperCase()] });
    expect(on.body.internalPolicy.systemIds).toEqual([SYS.supportoClienti]);
    const sys = (await api(U.franco, '/oversight')).body.systems.find((x: Json) => x.systemId === SYS.supportoClienti);
    expect(sys.requiredBecause).toBe('internal_policy');
    const org = await api(U.franco, '/audit-trail?scope=organization');
    expect(JSON.stringify(org.body)).toContain('oversight.internal_policy_updated');
  });

  it('dati mensili: controlli in più del server; i periodi espongono missingOrRepeatedReasons', async () => {
    const period = lastClosedPeriod();
    const base = { period, totalCritical: 100, reviewed: 100, autoWithoutReview: 0 };
    const unc = await api(U.giulia, `/decision-points/${PT.cv01}/metrics`, 'POST', { ...base, deviations: 2, uncertainCases: 10, uncertainDeviations: 3 });
    expect(unc.status).toBe(400);
    expect(unc.body.error.details.field).toBe('uncertainDeviations');
    const reasons = await api(U.giulia, `/decision-points/${PT.cv01}/metrics`, 'POST', { period, totalCritical: 100, reviewed: 50, autoWithoutReview: 50, deviations: 2, missingOrRepeatedReasons: 51 });
    expect(reasons.status).toBe(400);
    expect(reasons.body.error.details.field).toBe('missingOrRepeatedReasons');
    expect((await api(U.giulia, `/decision-points/${PT.cv01}/metrics`, 'POST', { ...base, deviations: 5, missingOrRepeatedReasons: 7 })).status).toBe(201);
    const p = (await api(U.giulia, `/decision-points/${PT.cv01}`)).body;
    expect(p.periods.find((m: Json) => m.period === period).missingOrRepeatedReasons).toBe(7);
  });

  it('CSV: colonna ripetuta → 400 su tutto il file; oltre 512 KB → 400; ogni import va nel registro', async () => {
    // la lettura del multipart è del server finto; qui si prova la regola sul testo del file
    const send = async (text: string) => {
      const r = importMetricsCsv(userById(U.giulia)!, text);
      return { status: r.status, body: (await r.json()) as Json };
    };
    const head = 'pointCode,period,totalCritical,reviewed,autoWithoutReview,deviations';
    const dup = await send(`${head},deviations\nDP-011-01,${lastClosedPeriod()},10,10,0,1,1`);
    expect(dup.status).toBe(400);
    expect(dup.body.error.details).toMatchObject({ field: 'columns', columns: ['deviations'] });
    const big = await send(`${head}\n${'x'.repeat(CSV_MAX_BYTES)}`);
    expect(big.status).toBe(400);
    expect(big.body.error.details.field).toBe('file');
    const ok = await send(`${head}\nDP-011-01,${lastClosedPeriod()},10,10,0,1\nDP-012-01,${lastClosedPeriod()},10,10,0,1`);
    expect(ok.body).toEqual({ imported: 1, rejected: [{ line: 3, reason: 'Punto decisionale non trovato' }] });
    expect(JSON.stringify((await api(U.franco, '/audit-trail?scope=organization')).body)).toContain('oversight.metrics_csv_imported');
  });

  it('promemoria: uno per punto e per mese; uno vecchio ancora aperto non blocca il nuovo', async () => {
    const old = (await api(U.giulia, `/tasks/${OTASK.cvMetrics}`)).body;
    expect(old.facts.some((f: Json) => f.raw === lastClosedPeriod())).toBe(true);
    runMetricsReminders();
    let mine = (await api(U.giulia, '/tasks')).body.filter((t: Json) => t.category === 'oversight_metrics' && t.systemId === SYS.selezioneCv);
    expect(mine).toHaveLength(1);
    // il promemoria aperto è di un mese precedente: il job crea quello del mese nuovo
    const { db } = await import('../../mocks/data');
    db.tasks.get(OTASK.cvMetrics)!.detail.facts = [{ label: 'Periodo', value: 'gennaio 2026', raw: '2026-01' }];
    runMetricsReminders();
    mine = (await api(U.giulia, '/tasks')).body.filter((t: Json) => t.category === 'oversight_metrics' && t.systemId === SYS.selezioneCv);
    expect(mine).toHaveLength(2);
  });

  it('indicatore: score-1.3.0 con «definito e operante» solo a presidio attivo; la proposta D non cita articoli', async () => {
    const alfa = (await api(U.franco, '/dashboard')).body.governance;
    expect(alfa.rulesVersion).toBe('score-1.3.0');
    expect(alfa.components.find((c: Json) => c.key === 'human_oversight')).toMatchObject({ numerator: 1, denominator: 3, provenance: 'self_declared' });
    const beta = (await api(U.anna, '/dashboard')).body.governance;
    expect(beta.rulesVersion).toBe('score-1.2.0');
    const d = await api(U.giulia, `/systems/${SYS.selezioneCv}/decision-points`, 'POST', {
      name: 'Turni proposti ai selezionatori', whereFormed: 'Il sistema propone i turni dei selezionatori.', affects: 'Selezionatori', effectType: 'significant', reversibility: 2, subjectMatter: 'employment',
    });
    expect(d.body.categoryProposal.category).toBe('D');
    expect(d.body.categoryProposal.explanation).toMatch(/Da verificare con un legale\.$/);
    expect(d.body.categoryProposal.explanation).not.toMatch(/art\./);
  });

  it('la policy interna si vede e si modifica dalla panoramica (CAIO); Giulia (senza lettura piena) non la vede', async () => {
    const a = renderApp('/sorveglianza', U.franco);
    const summary = await screen.findByText('Policy interna');
    fireEvent.click(summary);
    const box = summary.closest('details')!;
    expect(box).toHaveTextContent('Supporto Clienti');
    fireEvent.click(within(box as HTMLElement).getByRole('button', { name: 'Modifica la policy' }));
    const dialog = await screen.findByRole('dialog', { name: 'Policy interna di sorveglianza' });
    expect(await within(dialog).findByRole('checkbox', { name: /Supporto Clienti/ })).toBeChecked();
    // sorv-0.2.1: Selezione CV incide su persone; si può segnare anche in policy, ma oggi non c'è
    expect(within(dialog).getByRole('checkbox', { name: /Selezione CV/ })).not.toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: /Selezione CV/ }).closest('label')).toHaveTextContent('Già nel perimetro perché incide su persone');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Supporto Clienti/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Salva la policy' }));
    await waitFor(() => expect(ovDb.policies.get('10000000-0000-4000-8000-000000000001')?.systemIds).toEqual([]));
    a.unmount();
    renderApp('/sorveglianza', U.giulia);
    await screen.findByRole('list', { name: 'Da fare per te' });
    expect(screen.queryByText('Policy interna')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Modifica la policy' })).not.toBeInTheDocument();
  });
});
