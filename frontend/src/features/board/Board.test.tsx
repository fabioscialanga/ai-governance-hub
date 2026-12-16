import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { renderApp } from '../../test/render';
import { expandMenu, findMenuLink, fullMenu } from '../../test/menu';
import { server } from '../../mocks/server';
import { db, U } from '../../mocks/data';
import { incDb } from '../../mocks/incidents';
import { BRD, BTASK, brdDb } from '../../mocks/board';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const ALFA = '10000000-0000-4000-8000-000000000001';

async function api(user: string, path: string, method = 'GET', body?: unknown) {
  const r = await fetch(`http://localhost/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Demo-User': user },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as Json };
}
const issueQ4 = () => api(U.franco, `/board/reports/${BRD.q4}/review`, 'POST', { decision: 'issue' });
const section = (r: Json, key: string) => r.sections.find((s: Json) => s.key === key);
const item = (r: Json, sec: string, key: string) => section(r, sec).items.find((i: Json) => i.key === key);

afterEach(() => {
  server.events.removeAllListeners();
  vi.restoreAllMocks();
});

describe('Report al board: menu e accesso', () => {
  it('è una voce di «menu» per CAIO, Compliance, auditor e board; non per i responsabili degli impieghi né per Beta (presidio spento); non è più «in arrivo»', async () => {
    for (const u of [U.franco, U.laura, U.elena, U.roberto]) {
      const a = renderApp('/', u);
      expect(await findMenuLink('Relazione al vertice')).toHaveAttribute('href', '/board');
      a.unmount();
    }
    for (const u of [U.rinaldi, U.anna]) {
      const r = renderApp('/', u);
      await fullMenu();
      expect(within(expandMenu()).queryByRole('link', { name: 'Relazione al vertice' })).not.toBeInTheDocument();
      r.unmount();
    }
  });

  it('un server che conosce il presidio ma non dichiara la funzione: voce nascosta, pagina «in arrivo», nessuna chiamata a /board', async () => {
    const calls: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (/\/api\/v1\/board\//.test(request.url)) calls.push(request.url);
    });
    server.use(
      http.get('*/api/v1/modules', () => HttpResponse.json([
        { key: 'registry', label: 'Registro', active: true, alwaysOn: true },
        { key: 'board_reporting', label: 'Relazione al vertice', active: true, alwaysOn: false },
      ])),
    );
    renderApp('/board', U.franco);
    const main = await screen.findByRole('main');
    expect(await within(main).findByText(/non è ancora disponibile su questa installazione/)).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Navigazione principale' });
    await within(nav).findByRole('link', { name: 'Dashboard' });
    expect(within(nav).queryByRole('link', { name: 'Relazione al vertice' })).not.toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('a presidio spento (Beta) la pagina dice «non attivo» e il server risponde 409; Alfa non vede il report canarino di Beta', async () => {
    renderApp('/board', U.anna);
    expect(await screen.findByText('Questo presidio non è attivo per la tua organizzazione.')).toBeInTheDocument();
    const beta = await api(U.anna, '/board/overview');
    expect(beta.status).toBe(409);
    expect(beta.body.error.code).toBe('MODULE_INACTIVE');
    expect(JSON.stringify(beta.body)).not.toContain('CANARY');
    expect((await api(U.franco, `/board/reports/${BRD.beta}`)).status).toBe(404);
    expect((await api(U.franco, `/board/requests/${BRD.reqBeta}/outcome`, 'POST', { outcome: 'deferred', rationale: 'prova di isolamento' })).status).toBe(404);
    for (const path of ['/board/overview', `/board/reports/${BRD.q4}`, '/dashboard', '/tasks?filter=todo']) {
      const r = await api(U.franco, path);
      expect(JSON.stringify(r.body)).not.toContain('CANARY');
    }
  });

  it('i responsabili degli impieghi non leggono i report (403); senza utente 401', async () => {
    expect((await api(U.rinaldi, '/board/overview')).status).toBe(403);
    expect((await fetch('http://localhost/api/v1/board/overview')).status).toBe(401);
  });
});

describe('Report al board: regole del server', () => {
  it('i numeri vengono dagli archivi degli altri presidi, con fonte e data; un presidio spento dice «non attivo», non zero', async () => {
    const r = (await api(U.franco, `/board/reports/${BRD.q4}`)).body;
    const systems = db.tenants[ALFA].systemOrder.length;
    expect(item(r, 'portfolio', 'systems_in_use').denominator).toBe(systems);
    // sorv-0.2.0 (S.12, punto 15): con la Sorveglianza attiva le regole sono score-1.3.0 e il valore è quello della dashboard
    const gov = (await api(U.franco, '/dashboard')).body.governance;
    expect(gov.rulesVersion).toBe('score-1.3.0');
    expect(item(r, 'score', 'score').value).toBe(gov.score);
    expect(item(r, 'score', 'score').source).toContain('score-1.3.0');
    expect(item(r, 'score', 'score').text).toMatch(/non confrontabile/);
    for (const s of r.sections) for (const i of s.items) {
      expect(i.source).toBeTruthy();
      expect(i.asOf).toBeTruthy();
    }
    // stesso archivio: un incidente in più si vede alla rigenerazione
    const before = item(r, 'incidents', 'incidents_open').value;
    const anyInc = [...incDb.incidents.values()].find((i) => i.tenantId === ALFA)!;
    incDb.incidents.set('inc-prova', { ...anyInc, id: 'inc-prova', code: 'INC-PROVA', status: 'reported', severity: null, closedAt: null });
    // il report del seed è già in revisione (fermo): si prova su una bozza nuova
    const created = await api(U.franco, '/board/reports', 'POST', { meetingDate: '2027-03-22', periodFrom: '2027-01-01', periodTo: '2027-03-31' });
    expect(created.status).toBe(201);
    expect(item(created.body.report, 'incidents', 'incidents_open').value).toBe(before + 1);
    // presidio Sorveglianza spento: la sezione dice «non attivo» e non ha numeri
    db.tenants[ALFA].modules.find((m: Json) => m.key === 'oversight').active = false;
    const regen = (await api(U.franco, `/board/reports/${created.body.report.id}/regenerate`, 'POST', {})).body;
    expect(section(regen, 'oversight').moduleActive).toBe(false);
    expect(section(regen, 'oversight').items).toEqual([]);
    expect(section(regen, 'oversight').inactiveText).toMatch(/non attivo/);
    expect(section(regen, 'benefits').inactiveText).toMatch(/Non ancora misurato/);
  });

  it('chi prepara non rivede e non approva; il board vede solo i report emessi; la versione emessa non cambia più', async () => {
    // Laura ha preparato il report: la revisione non tocca a lei
    const self = await api(U.laura, `/board/reports/${BRD.q4}/review`, 'POST', { decision: 'issue' });
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    // finché è in revisione il board non lo vede
    expect((await api(U.roberto, `/board/reports/${BRD.q4}`)).status).toBe(404);
    expect((await api(U.roberto, '/board/overview')).body.reports).toEqual([]);
    const issued = await issueQ4();
    expect(issued.status).toBe(200);
    expect(issued.body.status).toBe('issued');
    expect(issued.body.version.number).toBe(1);
    expect(issued.body.version.contentHash).toMatch(/^[0-9a-f]{64}$/);
    // la revisione chiude l'attività del seed e apre quella della seduta per il board
    expect(db.tasks.get(BTASK.review)!.detail.status).toBe('done');
    const board = await api(U.roberto, `/board/reports/${BRD.q4}`);
    expect(board.status).toBe(200);
    expect(board.body.permissions.canDecide).toBe(true);
    // immutabile: niente più modifiche
    for (const [path, method, body] of [
      [`/board/reports/${BRD.q4}/notes`, 'PUT', { authorNotes: [], keyMessages: [] }],
      [`/board/reports/${BRD.q4}/regenerate`, 'POST', {}],
      [`/board/requests/${BRD.reqCv}`, 'PATCH', { resources: 'nessuna' }],
    ] as const) {
      const x = await api(U.laura, path, method, body);
      expect(x.status).toBe(409);
      expect(x.body.error.code).toBe('REPORT_LOCKED');
    }
    // chi ha preparato non registra le decisioni
    const own = await api(U.laura, `/board/requests/${BRD.reqCv}/outcome`, 'POST', { outcome: 'decided', chosenAlternative: 'B', rationale: 'provo a decidere io' });
    expect(own.status).toBe(403);
    // senza un esito per ogni richiesta non si approva
    const early = await api(U.roberto, `/board/reports/${BRD.q4}/approve`, 'POST', {});
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('GATE_NOT_SATISFIED');
  });

  it('decisione con azione: entra nel registro unico con origine board e verificatore diverso dal responsabile; terzo rinvio bloccato', async () => {
    await issueQ4();
    const sameOwner = await api(U.roberto, `/board/requests/${BRD.reqCv}/outcome`, 'POST', {
      outcome: 'decided', chosenAlternative: 'B', rationale: 'accolta la raccomandazione',
      actions: [{ title: 'Sospendere l’esclusione automatica', ownerId: U.franco, verifierId: U.franco, dueDate: '2027-01-31', closureCriterion: 'Configurazione cambiata e provata' }],
    });
    expect(sameOwner.status).toBe(400);
    const ok = await api(U.roberto, `/board/requests/${BRD.reqCv}/outcome`, 'POST', {
      outcome: 'decided', chosenAlternative: 'B', rationale: 'accolta la raccomandazione',
      actions: [{ title: 'Sospendere l’esclusione automatica', ownerId: U.giulia, verifierId: U.laura, dueDate: '2027-01-31', closureCriterion: 'Configurazione cambiata e provata su 20 candidature' }],
    });
    expect(ok.status).toBe(200);
    const actId = ok.body.request.outcome.actions[0].id;
    const act = incDb.actions.get(actId)!;
    expect(act.originType).toBe('board_resolution');
    expect(act.originId).toBe(BRD.q4);
    expect(act.verifierId).toBe(U.laura);
    expect((await api(U.giulia, `/actions/${actId}`)).status).toBe(200);
    // rinvii: due sì, il terzo no
    brdDb.requests.get(BRD.reqAltavela)!.deferrals = 2;
    const third = await api(U.roberto, `/board/requests/${BRD.reqAltavela}/outcome`, 'POST', { outcome: 'deferred', rationale: 'serve ancora tempo per la prova' });
    expect(third.status).toBe(409);
    expect(third.body.error.code).toBe('DEFERRAL_LIMIT_REACHED');
  });

  it('schema chiuso e campi del server: numeri, stato e versione dal client → 400; commento senza natura → 400', async () => {
    const created = (await api(U.franco, '/board/reports', 'POST', { meetingDate: '2027-03-22', periodFrom: '2027-01-01', periodTo: '2027-03-31' })).body.report;
    const forged = await api(U.franco, `/board/reports/${created.id}/notes`, 'PUT', { authorNotes: [], keyMessages: [], sections: [] });
    expect(forged.status).toBe(400);
    expect(forged.body.error.details.serverOwned).toBe(true);
    expect((await api(U.franco, '/board/reports', 'POST', { meetingDate: '2027-06-21', periodFrom: '2027-04-01', periodTo: '2027-06-30', status: 'approved' })).status).toBe(400);
    const noNature = await api(U.franco, `/board/reports/${created.id}/notes`, 'PUT', { authorNotes: [{ sectionKey: 'incidents', text: 'Commento senza natura' }], keyMessages: [] });
    expect(noNature.status).toBe(400);
    expect(noNature.body.error.details.field).toBe('authorNotes[0].nature');
    // nessuna decisione richiesta: non parte
    const submit = await api(U.franco, `/board/reports/${created.id}/submit`, 'POST', {});
    expect(submit.status).toBe(409);
    expect(submit.body.error.code).toBe('GATE_NOT_SATISFIED');
    // un'altra persona non tocca la bozza di Franco
    expect((await api(U.laura, `/board/reports/${created.id}/regenerate`, 'POST', {})).status).toBe(403);
    // seduta già coperta
    expect((await api(U.laura, '/board/reports', 'POST', { meetingDate: '2027-03-22', periodFrom: '2027-01-01', periodTo: '2027-03-31' })).body.error.code).toBe('REPORT_EXISTS');
  });

  it('l’attività del report si chiude dalla pagina del report, non da «Le mie attività»', async () => {
    const r = await api(U.franco, `/tasks/${BTASK.review}/complete`, 'POST', {});
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('COMPLETE_FROM_OBJECT');
  });
});

describe('Report al board: schermate', () => {
  it('chi rivede: «Da fare per te», poi la revisione e «Invia al vertice»', async () => {
    const user = userEvent.setup();
    renderApp('/board', U.franco);
    const todo = await screen.findByRole('list', { name: 'Da fare per te' });
    const row = within(todo).getByRole('link', { name: /Tocca a te: rivedere la bozza della relazione al vertice/ });
    await user.click(row);
    expect(await screen.findByRole('heading', { name: 'La tua revisione' })).toBeInTheDocument();
    expect(screen.getByText('Anteprima — come la leggerà il vertice')).toBeInTheDocument();
    // una sola azione principale
    const primary = screen.getAllByRole('button').filter((b) => b.className.includes('btn--primary'));
    expect(primary).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: /Invia al vertice \(Roberto/ }));
    expect(await screen.findByText(/Versione immutabile/)).toBeInTheDocument();
    expect(brdDb.reports.get(BRD.q4)!.status).toBe('issued');
  });

  it('il board: sintesi con le decisioni in cima, sceglie un’alternativa con un’azione, rinvia l’altra, approva e stampa', async () => {
    await issueQ4();
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    const user = userEvent.setup();
    renderApp(`/board/report/${BRD.q4}`, U.roberto);
    const dec = await screen.findByRole('heading', { name: 'Da decidere in questa seduta (2)' });
    // le decisioni vengono prima dei numeri
    const numbers = screen.getByRole('heading', { name: 'I numeri in breve' });
    expect(dec.compareDocumentPosition(numbers) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('list', { name: 'I numeri in breve' })).toHaveTextContent(/Fonte: Registro degli impieghi · dati al/);
    // il dettaglio è chiuso finché non lo si apre
    expect(screen.getByRole('button', { name: /Il dettaglio, sezione per sezione/ })).toHaveAttribute('aria-expanded', 'false');

    const cv = screen.getByRole('article', { name: /^Selezione CV/ });
    expect(within(cv).getByText('raccomandata')).toBeInTheDocument();
    await user.click(within(cv).getByRole('button', { name: 'Scegli B' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Perché, in breve'), 'toglie subito l’effetto sulle persone');
    await user.click(within(dialog).getByLabelText(/Ne nasce un’azione/));
    await user.type(within(dialog).getByLabelText('Che cosa deve succedere'), 'Sospendere lo scarto automatico dei candidati');
    await user.selectOptions(within(dialog).getByLabelText('Responsabile'), U.giulia);
    await user.selectOptions(within(dialog).getByLabelText('Chi verifica la chiusura'), U.laura);
    await user.type(within(dialog).getByLabelText('Quando si considera fatta'), 'Configurazione cambiata e provata su 20 candidature');
    await user.click(within(dialog).getByRole('button', { name: 'Decidi B' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText(/Deciso: B\./)).toBeInTheDocument();

    const altavela = screen.getByRole('article', { name: /^Rinnovo Altavela AI/ });
    await user.click(within(altavela).getByRole('button', { name: 'Rinvia con un motivo' }));
    const d2 = await screen.findByRole('dialog');
    await user.type(within(d2).getByLabelText('Perché si rinvia'), 'serve la prova comparativa con il fornitore alternativo');
    await user.click(within(d2).getByRole('button', { name: 'Rinvia' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(await screen.findByRole('button', { name: 'Approva il report' }));
    const d3 = await screen.findByRole('dialog');
    await user.click(within(d3).getByRole('button', { name: 'Approva' }));
    await waitFor(() => expect(document.querySelector('header.sh')).toHaveTextContent('Approvato dal vertice'));
    expect(brdDb.reports.get(BRD.q4)!.status).toBe('approved');
    // l'azione deliberata è nel registro unico
    expect([...incDb.actions.values()].some((a) => a.originId === BRD.q4 && a.originType === 'board_resolution' && a.ownerId === U.giulia)).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Stampa' }));
    expect(print).toHaveBeenCalled();
  });

  it('chi prepara: composizione guidata, dalla proposta della piattaforma all’invio per la revisione', async () => {
    const created = (await api(U.franco, '/board/reports', 'POST', { meetingDate: '2027-03-22', periodFrom: '2027-01-01', periodTo: '2027-03-31' })).body.report;
    const user = userEvent.setup();
    renderApp(`/board/report/${created.id}`, U.franco);
    expect(await screen.findByRole('heading', { name: 'Passo 1: Periodo' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Avanti: i dati' }));
    expect(await screen.findByRole('heading', { name: 'Passo 2: Dati' })).toBeInTheDocument();
    expect(screen.getByText(/Benefici e andamento economico/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Avanti: i commenti' }));

    // un messaggio senza natura non passa
    await user.type(await screen.findByLabelText('Messaggio 1'), 'Il rinnovo di Altavela AI va deciso entro marzo.');
    await user.click(screen.getByRole('button', { name: 'Salva e vai alle decisioni' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/fatto, una stima/);
    await user.click(within(screen.getByRole('group', { name: 'Il messaggio 1 è' })).getByLabelText('Fatto'));
    await user.click(screen.getByRole('button', { name: 'Salva e vai alle decisioni' }));
    expect(await screen.findByRole('heading', { name: 'Passo 4: Decisioni richieste' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Avanti: anteprima e invio' })).toBeDisabled();

    // proposta dalla piattaforma: precompilata, le risorse le indica chi prepara
    const proposal = screen.getByText('Rinnovo Altavela AI.').closest('li')!;
    await user.click(within(proposal).getByRole('button', { name: 'Aggiungi' }));
    expect(await screen.findByText(/Manca: le risorse/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Modifica' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Risorse necessarie'), 'circa 10 giornate interne');
    await user.click(within(dialog).getByRole('button', { name: 'Salva le modifiche' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Avanti: anteprima e invio' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Avanti: anteprima e invio' }));

    await user.click(await screen.findByRole('button', { name: 'Invia per la revisione a Laura Conti' }));
    await waitFor(() => expect(document.querySelector('header.sh')).toHaveTextContent('In revisione da Laura Conti'));
    expect(brdDb.reports.get(created.id)!.reviewerId).toBe(U.laura);
  });

  it('dashboard: il riquadro dice che cosa tocca a chi guarda', async () => {
    renderApp('/', U.franco);
    const box = await screen.findByRole('region', { name: 'Relazione al vertice' });
    expect(box).toHaveTextContent('Tocca a te: rivedere la bozza della relazione al vertice');
    expect(within(box).getByRole('link', { name: 'Apri la relazione' })).toHaveAttribute('href', `/board/report/${BRD.q4}`);
  });
});
