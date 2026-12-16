import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { db, U } from '../../mocks/data';
import { INC, incDb } from '../../mocks/incidents';
import { addJobFailure, breakChain } from '../../mocks/platform';
import { ApiError, errorMessage } from '../../api/client';
import { notificationHref, type AppNotification } from '../../api/notifications';
import { expectPlain, visibleText } from '../../test/plainWords';

const ALFA = '10000000-0000-4000-8000-000000000001';
const post = (user: string, path: string, body: unknown) =>
  fetch(`http://localhost/api/v1${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Demo-User': user }, body: JSON.stringify(body) });

describe('0.9.8 · giro automatico', () => {
  it('niente oggetti saltati: la Dashboard del CAIO non mostra la riga; la pagina dice che è tutto elaborato', async () => {
    const first = renderApp('/', U.franco);
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByText(/dal giro automatico/)).not.toBeInTheDocument();
    first.unmount();
    renderApp('/giro-automatico', U.franco);
    expect(await screen.findByText('Tutte le scadenze sono state elaborate: nessun oggetto in sospeso.')).toBeInTheDocument();
  });

  it('un oggetto saltato: riga chiara in Dashboard (che cosa, che cosa fare, chi avvisare) e pagina con l’elenco', async () => {
    addJobFailure({ tenantId: ALFA }, { caioIds: [U.franco] });
    const first = renderApp('/', U.franco);
    const row = await screen.findByText(/^Una scadenza non è stata elaborata dal giro automatico: decadenza delle proposte senza chi decide\./);
    const box = row.closest('section')!;
    expect(box).toHaveTextContent(/avvisa chi amministra la piattaforma/);
    expect(within(box).getByRole('link', { name: 'Vedi quali' })).toHaveAttribute('href', '/giro-automatico');
    first.unmount();
    renderApp('/giro-automatico', U.franco);
    expect(await screen.findByText('Non elaborati adesso')).toBeInTheDocument();
    expect(screen.getByText(/La proposta punta a una comunicazione che non esiste più/)).toBeInTheDocument();
    expectPlain(visibleText(document.body));
  });

  it('da più giri: dice di avvisare chi amministra, «Tocca a te»', async () => {
    addJobFailure({ tenantId: ALFA, consecutive: 3 });
    renderApp('/giro-automatico', U.franco);
    expect(await screen.findByText(/Tocca a te: avvisare chi amministra la piattaforma/)).toBeInTheDocument();
    expect(screen.getByText(/\(una da più giri\)/)).toBeInTheDocument();
  });

  it('chi non è CAIO non ha la voce nel menu e la pagina lo dice', async () => {
    renderApp('/giro-automatico', U.laura);
    expect(await screen.findByText('Questa pagina la vedono il CAIO e chi amministra la piattaforma.')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Navigazione principale' });
    expect(within(nav).queryByRole('link', { name: 'Giro automatico' })).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Registro non alterabile' })).not.toBeInTheDocument();
  });

  it('gli avvisi nuovi portano alle pagine giuste', () => {
    const n = (event: string): AppNotification => ({ id: '1', event, title: 't', body: null, urgent: true, link: null, createdAt: null, readAt: null, times: null, emailed: false });
    expect(notificationHref(n('job.items_failed'))).toBe('/giro-automatico');
    expect(notificationHref(n('audit.chain_broken'))).toBe('/registro');
  });
});

describe('0.9.8 · registro non alterabile', () => {
  beforeEach(() => {
    // jsdom non ha gli URL dei blob
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() });
  });
  afterEach(() => vi.restoreAllMocks());

  it('integro: stato in parole, che cos’è in tre righe, pulsante dell’impronta con perché e ogni quanto', async () => {
    const { user } = renderApp('/registro', U.franco);
    expect(await screen.findByText(/^Il registro è integro: ultimo controllo (il |l’)/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Che cos’è' }).parentElement!.querySelectorAll('p')).toHaveLength(3);
    expect(screen.getAllByText(/una volta al mese/).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Scarica l’impronta da conservare fuori' }));
    expect(await screen.findByText(/File scaricato: conservalo fuori dalla piattaforma/)).toBeInTheDocument();
    expect(URL.createObjectURL).toHaveBeenCalled();
    expectPlain(visibleText(document.body));
  });

  it('alterato: dalla riga N, che cosa fare; l’auditor lo vede anche in Dashboard', async () => {
    breakChain(ALFA, 412, { userIds: [U.elena] });
    const first = renderApp('/registro', U.elena);
    expect(await screen.findByText('Il registro risulta alterato dalla riga 412 (storia delle decisioni e dei fatti).')).toBeInTheDocument();
    expect(screen.getByText(/Non cancellare e non correggere nulla/)).toBeInTheDocument();
    first.unmount();
    renderApp('/', U.elena);
    expect(await screen.findByRole('link', { name: 'Che cosa fare' })).toHaveAttribute('href', '/registro');
  });

  it('chi non è CAIO, auditor o amministratore: la pagina lo dice', async () => {
    renderApp('/registro', U.rinaldi);
    expect(await screen.findByText('Questa pagina la vedono il CAIO, l’auditor e chi amministra la piattaforma.')).toBeInTheDocument();
  });
});

describe('0.9.8–0.9.9 · riaprire le proposte di riduzione', () => {
  async function refusedTask(): Promise<string> {
    const r = await post(U.paolo, `/incidents/${INC.supporto}/severity-revisions`, { harmLevel: 2, extent: 2, reversibility: 2, rationale: 'Clienti toccati molto meno del previsto.' });
    const { taskId } = await r.json();
    const d = await post(U.franco, `/tasks/${taskId}/decision`, { action: 'reject', rationale: 'I numeri non sono ancora verificati.' });
    expect(d.status).toBeLessThan(300);
    return taskId;
  }

  it('il CAIO riapre da una proposta respinta: motivazione di almeno 20 caratteri, che cosa comporta, poi il conteggio riparte', async () => {
    const taskId = await refusedTask();
    const { user } = renderApp(`/attivita/${taskId}`, U.franco);
    await user.click(await screen.findByRole('button', { name: 'Riapri le proposte su questo oggetto' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/Il conteggio delle proposte non approvate riparte da zero/);
    expect(dialog).toHaveTextContent(/al massimo una volta ogni 30 giorni/);
    await user.type(within(dialog).getByRole('textbox'), 'Troppo corto');
    await user.click(within(dialog).getByRole('button', { name: 'Riapri e registra' }));
    expect(within(dialog).getByText('Scrivi almeno 20 caratteri: la motivazione resta nel registro.')).toBeInTheDocument();
    await user.type(within(dialog).getByRole('textbox'), ', ora i dati sono verificati dal servizio clienti');
    await user.click(within(dialog).getByRole('button', { name: 'Riapri e registra' }));
    expect(await screen.findByText(/Proposte riaperte: il conteggio riparte da zero/)).toBeInTheDocument();
    await waitFor(() => expect(incDb.incidents.get(INC.supporto)!.reopenedAt).toBeTruthy());
  });

  it('chi ha proposto non ha il comando; il server risponde SoD-RED-3; la seconda riapertura entro 30 giorni → REOPEN_LIMIT in parole', async () => {
    const taskId = await refusedTask();
    renderApp(`/attivita/${taskId}`, U.paolo);
    await screen.findAllByRole('heading', { level: 2 });
    expect(screen.queryByRole('button', { name: 'Riapri le proposte su questo oggetto' })).not.toBeInTheDocument();
    const no = await post(U.paolo, '/reductions/reopen', { taskId, rationale: 'Vorrei riproporre la riduzione, i numeri sono cambiati.' });
    expect(no.status).toBe(403);
    const ok = await post(U.franco, '/reductions/reopen', { taskId, rationale: 'I dati sono stati verificati dal servizio clienti.' });
    expect(ok.status).toBe(200);
    const again = await post(U.franco, '/reductions/reopen', { taskId, rationale: 'I dati sono stati verificati dal servizio clienti.' });
    expect(again.status).toBe(409);
    const body = (await again.json()).error;
    const text = errorMessage(new ApiError(409, body.code, body.message, body.details));
    expect(text).toMatch(/^Le proposte su questo oggetto sono già state riaperte il .+: si riaprono al massimo una volta ogni 30 giorni, quindi di nuovo dal .+\. Intanto resta com’è\.$/);
    expect(db.tasks.get(taskId)).toBeTruthy();
  });
});

describe('0.9.9 · testi del server già puliti: niente doppi «:»', () => {
  it('«Tocca a te: decidi il rilievo: il termine è passato» diventa una frase con un «:» solo; i titoli tra «» restano', async () => {
    const { actorText } = await import('../../components/StatusHeader');
    expect(actorText({ who: 'you', does: 'decidi il rilievo: il termine è passato' })).toBe('Tocca a te: decidi il rilievo — il termine è passato');
    expect(actorText({ who: 'you', does: 'decidere su «Decidere sul rilievo: registro modifiche»' })).toBe('Tocca a te: decidere su «Decidere sul rilievo: registro modifiche»');
    expect(actorText({ who: 'you', does: 'verificare' })).toBe('Tocca a te: verificare');
  });
});
