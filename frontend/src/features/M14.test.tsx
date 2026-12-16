import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { renderApp } from '../test/render';
import { server } from '../mocks/server';
import { U } from '../mocks/data';
import { BRD } from '../mocks/board';
import { OU, shDb } from '../mocks/shadow';
import { ApiError } from '../api/client';
import { shadowErrorText } from './shadow/ShadowShared';
import { expectPlain, visibleText } from '../test/plainWords';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
async function api(user: string, path: string, method = 'GET', body?: unknown) {
  const r = await fetch(`http://localhost/api/v1${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-Demo-User': user }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => null)) as Json };
}

describe('M14 · Sicurezza degli accessi (proposta, dati finti)', () => {
  it('in cima dice se c’è qualcosa da guardare; ogni voce in parole con che cosa significa e che cosa fare; i codici solo nei dettagli tecnici', async () => {
    const { user } = renderApp('/sicurezza', U.franco);
    expect(await screen.findByRole('heading', { level: 1, name: 'Sicurezza degli accessi' })).toBeInTheDocument();
    expect(await screen.findByText(/^C’è una cosa da guardare adesso\. Nove tentativi di accesso non riusciti sull’account di Marco Rinaldi/)).toBeInTheDocument();
    const att = screen.getByRole('region', { name: 'Da guardare adesso' });
    expect(att).toHaveTextContent(/Che cosa significa\s*Qualcuno ha provato più volte la password di Marco/);
    expect(within(att).getByRole('link', { name: 'Apri Utenti e accessi' })).toHaveAttribute('href', '/utenti');
    // il codice tecnico c'è solo dentro «Dettagli tecnici» (chiuso)
    const tech = within(att).getByText('Dettagli tecnici').closest('details')!;
    expect(tech).not.toHaveAttribute('open');
    expect(tech).toHaveTextContent('auth.login_failed');
    // filtro per tipo
    await user.selectOptions(screen.getByLabelText('Tipo'), 'jobs');
    expect(await screen.findByText(/Il giro automatico ha saltato una scadenza/)).toBeInTheDocument();
    // l'elenco mostra solo quel tipo (la testata resta sul periodo intero)
    expect(screen.queryByRole('region', { name: 'Da guardare adesso' })).toBeNull();
    // filtro per periodo: nelle ultime 24 ore il giro automatico non ha niente
    await user.selectOptions(screen.getByLabelText('Periodo'), '24h');
    expect(await screen.findByText('Nessun evento di questo tipo nel periodo scelto.')).toBeInTheDocument();
    // mai i dati di un'altra organizzazione
    expect(document.body.textContent).not.toMatch(/CANARY-BETA/);
  });

  it('chi non governa gli accessi non la vede: né nel menu né aprendo l’indirizzo', async () => {
    renderApp('/sicurezza', U.giulia);
    expect(await screen.findByText('Questa pagina la vedono il CAIO, Security e chi amministra gli accessi.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Sicurezza degli accessi' })).toBeNull();
    expect((await api(U.giulia, '/security-events')).status).toBe(403);
  });

  it('Security la vede; il testo visibile è in parole semplici', async () => {
    renderApp('/sicurezza', U.paolo);
    await screen.findByText(/C’è una cosa da guardare adesso/);
    expectPlain(visibleText(document.body));
  });

  it('server senza la rotta (404): «In arrivo», con dove guardare intanto', async () => {
    server.use(http.get('*/api/v1/security-events', () => HttpResponse.json({ error: { code: 'NOT_FOUND', message: 'Non trovato', details: {} } }, { status: 404 })));
    renderApp('/sicurezza', U.franco);
    expect(await screen.findByText('In arrivo: non è ancora disponibile su questa installazione.')).toBeInTheDocument();
  });
});

describe('M14 · Relazione al vertice: allineamento a report-0.1.0', () => {
  it('il vertice vede lo stato della prossima relazione anche prima dell’invio, senza poterla aprire', async () => {
    const o = (await api(U.roberto, '/board/overview')).body;
    expect(o.nextMeeting.reportStatusLabel).toBeTruthy();
    expect(o.nextMeeting.reportId).toBeNull();
  });

  it('review (come approve e from-source) rifiuta i campi calcolati dal server (serverOwned)', async () => {
    // Franco rivede la relazione di dicembre: un campo del server nel corpo è rifiutato come tale
    const r = await api(U.franco, `/board/reports/${BRD.q4}/review`, 'POST', { decision: 'issue', status: 'issued' });
    expect(r.status).toBe(400);
    expect(r.body.error.details.serverOwned).toBe(true);
  });

  it('le azioni deliberate dicono da dove nascono', async () => {
    const list = (await api(U.franco, '/actions')).body;
    const items: Json[] = Array.isArray(list) ? list : list.items;
    const a = items.find((x) => x.originType === 'board_resolution');
    expect(a?.originLabel).toBe('da decisione del vertice');
  });
});

describe('M14 · Usi non autorizzati: allineamento a shadow-0.1.0', () => {
  it('una segnalazione nominativa non mostra mai l’autore nella storia del caso (regola 6)', async () => {
    const r = await api(U.giulia, '/shadow-ai/reports', 'POST', { kind: 'use', anonymous: false, toolName: 'Riassuntore di prova M14', orgUnitId: OU.cc, whatWasEntered: ['public_info_only'], outputsUsedFor: ['internal_drafts'], usersEstimateBand: 'one' });
    expect(r.status).toBe(201);
    const c = [...shDb.cases.values()].find((x) => x.toolName === 'Riassuntore di prova M14')!;
    const detail = (await api(U.laura, `/shadow-ai/cases/${c.id}`)).body;
    expect(JSON.stringify(detail.history)).not.toMatch(/Giulia Moretti/);
    expect(detail.history.some((h: Json) => h.action === 'shadow_ai.case_opened')).toBe(true);
    // SH.6: i passi portano chi e quando
    expect(detail.steps.every((s: Json) => 'who' in s && 'doneOn' in s)).toBe(true);
  });

  it('procurement vede solo i casi nati da sue segnalazioni dalle spese', async () => {
    await api(U.chiara, '/shadow-ai/reports', 'POST', { kind: 'use', anonymous: false, toolName: 'Strumento personale M14', orgUnitId: OU.cc, whatWasEntered: ['public_info_only'], outputsUsedFor: ['internal_drafts'], usersEstimateBand: 'one' });
    const own = [...shDb.cases.values()].find((x) => x.toolName === 'Strumento personale M14')!;
    expect((await api(U.chiara, `/shadow-ai/cases/${own.id}`)).status).toBe(404);
    await api(U.chiara, '/shadow-ai/reports', 'POST', { kind: 'use', anonymous: false, fromExpenses: true, toolName: 'Abbonamento in nota spese M14', orgUnitId: OU.cc, whatWasEntered: ['public_info_only'], outputsUsedFor: ['internal_drafts'], usersEstimateBand: 'one' });
    const exp = [...shDb.cases.values()].find((x) => x.toolName === 'Abbonamento in nota spese M14')!;
    expect((await api(U.chiara, `/shadow-ai/cases/${exp.id}`)).status).toBe(200);
  });

  it('gli errori del presidio sono in parole (passo chiuso, blocco non ammesso, separazione dei compiti, codici sbagliati)', () => {
    expect(shadowErrorText(new ApiError(409, 'STEP_CLOSED', 'Questa tutela è già stata valutata')).head).toBe('Questo passo è già chiuso.');
    expect(shadowErrorText(new ApiError(409, 'BLOCK_NOT_ALLOWED', 'x', { reason: 'Serve una condizione per il blocco.' })).text).toBe('Serve una condizione per il blocco.');
    expect(shadowErrorText(new ApiError(403, 'SEGREGATION_OF_DUTIES', 'Chi ha valutato il rischio non decide l’esito', { rule: 'SoD-SH-1' })).head).toBe('Questo passo non tocca a te.');
    expect(shadowErrorText(new ApiError(429, 'LOOKUP_QUOTA_EXCEEDED', 'x')).head).toBe('Troppi codici sbagliati.');
  });
});
