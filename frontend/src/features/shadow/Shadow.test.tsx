import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { renderApp } from '../../test/render';
import { expandMenu, findMenuLink, fullMenu } from '../../test/menu';
import { server } from '../../mocks/server';
import { db, onUserDisabled, SYS, U, USERS } from '../../mocks/data';
import { DEMO_CODES, OU, SH, shDb, shadowTestHooks } from '../../mocks/shadow';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function api(user: string, path: string, method = 'GET', body?: unknown) {
  const r = await fetch(`http://localhost/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Demo-User': user },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as Json };
}
const nameOf = (id: string) => USERS.find((u) => u.id === id)!.name;
const nav = () => screen.getByRole('navigation', { name: 'Navigazione principale' });
const getCase = async (user: string, id: string) => (await api(user, `/shadow-ai/cases/${id}`)).body;
const tasksOfCase = (id: string) => [...db.tasks.values()].filter((t) => t.detail.shadowCaseId === id);

const USE = { kind: 'use', toolName: 'Chatbot di riassunto gratuito', orgUnitId: OU.cc, whatWasEntered: ['customer_personal_data'], outputsUsedFor: ['internal_drafts'], usersEstimateBand: '2_5', needHint: 'riassumere le richieste lunghe dei clienti' };

/** Segnalazione anonima di Giulia: restituisce codice e id del caso. */
async function anonymousReport(extra: Json = {}) {
  const r = await api(U.giulia, '/shadow-ai/reports', 'POST', { ...USE, anonymous: true, ...extra });
  expect(r.status).toBe(201);
  const c = [...shDb.cases.values()].find((x) => x.toolName === (extra.toolName ?? USE.toolName))!;
  return { code: r.body.followUpCode as string, caseId: c.id };
}
const RISK_OK = { orgUnitId: OU.cc, dataInvolved: ['customer_personal_data'], outputsUsedFor: ['internal_drafts'], vendorLocation: 'eu', specificRisk: 'medium', noMarginChecks: { prohibitedPractice: 'no', highRiskWithRiskInUse: 'no' }, protectionPlanes: { personalData: 'yes' } };

/** Porta un caso nuovo fino all'esito, passo per passo, con le persone indicate dal server. */
async function toResolution(caseId: string) {
  let v = (await getCase(U.laura, caseId)).version;
  const risk = await api(U.laura, `/shadow-ai/cases/${caseId}/risk`, 'PUT', { ...RISK_OK, complete: true, version: v });
  expect(risk.status).toBe(200);
  expect(risk.body.step).toBe('containment');
  const plane = await api(U.laura, `/shadow-ai/cases/${caseId}/planes/personalData`, 'POST', { outcome: 'no_breach', rationale: 'Solo nomi di battesimo nelle richieste, nessun dato particolare', version: risk.body.version });
  expect(plane.status).toBe(200);
  v = plane.body.version;
  const cont = await api(U.paolo, `/shadow-ai/cases/${caseId}/containment`, 'PUT', { measure: 'data_restriction', note: 'Divieto di inserire dati dei clienti, comunicato all’ufficio', complete: true, version: v });
  expect(cont.status).toBe(200);
  expect(cont.body.step).toBe('need');
  const need = await api(U.sara, `/shadow-ai/cases/${caseId}/need`, 'PUT', { activity: 'Bozze di risposta alle richieste dei clienti per e-mail', frequency: 'ogni giorno', expectedBenefit: 'risposte più rapide', hrConsulted: true, complete: true, version: cont.body.version });
  expect(need.status).toBe(200);
  expect(need.body.step).toBe('resolution');
  return need.body.version as number;
}

afterEach(() => {
  server.events.removeAllListeners();
  vi.restoreAllMocks();
});

describe('Usi non autorizzati: menu, presidio e isolamento', () => {
  it('le voci compaiono per tutti in Alfa («Strumenti autorizzati» in «Persone e fornitori», «Usi non autorizzati» in «Incidenti e azioni», «Segnala un uso» in fondo)', async () => {
    for (const u of [U.franco, U.giulia, U.davide, U.roberto]) {
      const a = renderApp('/', u);
      // M18: menu per lavori (cinque voci in vista, il resto in «Tutti i presidi»); il vertice non ha «Strumenti»
      // M20: l'etichetta corta sta nel menu, il titolo lungo («Strumenti che puoi usare») nella pagina
      if (u === U.roberto) {
        expect(await findMenuLink('Usi non autorizzati')).toHaveAttribute('href', '/shadow-ai');
        expect(within(expandMenu()).queryByRole('link', { name: 'Strumenti autorizzati' })).not.toBeInTheDocument();
      } else {
        expect(await findMenuLink('Strumenti autorizzati')).toHaveAttribute('href', '/strumenti');
        expect(within(expandMenu()).getByRole('link', { name: 'Usi non autorizzati' })).toHaveAttribute('href', '/shadow-ai');
      }
      expect(screen.getByRole('link', { name: 'Segnala un uso' })).toHaveAttribute('href', '/shadow-ai/segnala');
      expect(within(nav()).queryByRole('link', { name: /Cultura e Shadow AI/ })).not.toBeInTheDocument();
      a.unmount();
    }
  });

  it('un server che conosce il presidio ma non ne dichiara la funzione: voci nascoste, pagina «in arrivo», nessuna chiamata alle rotte del presidio', async () => {
    const calls: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (/\/api\/v1\/(shadow-ai|authorised-tools)/.test(request.url)) calls.push(request.url);
    });
    server.use(
      http.get('*/api/v1/modules', () => HttpResponse.json([
        { key: 'registry', label: 'Registro', active: true, alwaysOn: true },
        { key: 'shadow_ai', label: 'Shadow AI', active: true, alwaysOn: false },
      ])),
    );
    renderApp('/shadow-ai/segnala', U.franco);
    const main = await screen.findByRole('main');
    expect(await within(main).findByText(/non è ancora disponibile su questa installazione/)).toBeInTheDocument();
    expect(within(await fullMenu()).queryByRole('link', { name: 'Usi non autorizzati' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Segnala un uso' })).not.toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('Beta (presidio spento): pagina «non attivo», 409 dal server; accenderlo chiede una seconda persona (202)', async () => {
    renderApp('/shadow-ai', U.anna);
    expect(await screen.findByText('Questo presidio non è attivo per la tua organizzazione.')).toBeInTheDocument();
    expect(within(await fullMenu()).queryByRole('link', { name: 'Usi non autorizzati' })).not.toBeInTheDocument();
    const r = await api(U.anna, '/shadow-ai/reports', 'POST', { ...USE, orgUnitId: OU.betaOps, anonymous: true });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('MODULE_INACTIVE');
    const on = await api(U.anna, '/modules/shadow_ai', 'PATCH', { active: true, rationale: 'Serve per raccogliere gli usi di strumenti non autorizzati' });
    expect(on.status).toBe(202);
    expect(on.body.active).toBe(false);
    expect((await api(U.anna, '/shadow-ai')).status).toBe(409);
  });

  it('isolamento: Alfa non vede il caso canarino di Beta (404) e nessuna lettura di Alfa lo contiene', async () => {
    expect((await api(U.franco, `/shadow-ai/cases/${SH.beta}`)).status).toBe(404);
    expect((await api(U.franco, `/shadow-ai/cases/${SH.beta}/close`, 'POST', { rationale: 'prova di isolamento', version: 1 })).status).toBe(404);
    for (const p of ['/shadow-ai', '/authorised-tools', '/shadow-ai/org-units', '/dashboard', '/tasks?filter=todo']) {
      expect(JSON.stringify((await api(U.franco, p)).body)).not.toContain('CANARY');
    }
    expect((await api(U.franco, `/shadow-ai/reports/status/${DEMO_CODES.sa1}`)).status).toBe(200);
  });

  it('il dashboard porta il riquadro e non più la riga v1 «Shadow AI»', async () => {
    const d = (await api(U.franco, '/dashboard')).body;
    expect(d.shadowAi.openCases).toBe(3);
    expect(d.workflows.some((w: Json) => w.type === 'shadow_ai')).toBe(false);
    renderApp('/', U.franco);
    const box = await screen.findByRole('region', { name: 'Usi non autorizzati di strumenti AI' });
    expect(within(box).getByText(/3 usi non autorizzati aperti/)).toBeInTheDocument();
  });
});

describe('Segnalazione anonima', () => {
  it('nessun identificativo di chi segnala: non nei dati, non nella storia, non nelle attività; l’ora è solo il giorno', async () => {
    const { code, caseId } = await anonymousReport();
    const report = [...shDb.reports.values()].find((r) => r.caseId === caseId)!;
    expect(report.reporterUserId).toBeNull();
    expect(code).toMatch(/^[A-Z0-9-]{16,}$/);
    const c = shDb.cases.get(caseId)!;
    const giulia = nameOf(U.giulia);
    const blobs = [JSON.stringify(c), JSON.stringify(report), JSON.stringify(tasksOfCase(caseId).map((t) => t.detail))];
    blobs.push(JSON.stringify(await getCase(U.laura, caseId)), JSON.stringify((await api(U.franco, '/shadow-ai')).body));
    for (const b of blobs) {
      expect(b).not.toContain(U.giulia);
      expect(b).not.toContain(giulia);
    }
    expect(c.history.at(-1)!.actorName).toBe('Segnalazione anonima');
    for (const t of tasksOfCase(caseId)) expect(t.detail.createdAt).toMatch(/T00:00:00\.000Z$/);
    // con il codice si segue l'esito; un codice sbagliato è 404
    const st = await api(U.rinaldi, `/shadow-ai/reports/status/${code}`);
    expect(st.status).toBe(200);
    expect(st.body.status).toBe('received');
    expect((await api(U.giulia, '/shadow-ai/reports/status/CODICE-INVENTATO-0000')).status).toBe(404);
  });

  it('niente e-mail, numeri o nomi di colleghi nei testi (400); al massimo 5 segnalazioni al giorno (429)', async () => {
    const mail = await api(U.giulia, '/shadow-ai/reports', 'POST', { ...USE, anonymous: true, needHint: 'chiedete a mario.rossi@example.com' });
    expect(mail.status).toBe(400);
    expect(mail.body.error.code).toBe('PERSONAL_IDENTIFIER_NOT_ALLOWED');
    const person = await api(U.giulia, '/shadow-ai/reports', 'POST', { ...USE, anonymous: true, needHint: `lo usa ${nameOf(U.sara)} ogni giorno` });
    expect(person.body.error.code).toBe('PERSONAL_IDENTIFIER_NOT_ALLOWED');
    for (let i = 0; i < 5; i++) expect((await api(U.giulia, '/shadow-ai/reports', 'POST', { ...USE, anonymous: true, toolName: `Strumento di prova ${'abcde'[i]}` })).status).toBe(201);
    const over = await api(U.giulia, '/shadow-ai/reports', 'POST', { ...USE, anonymous: true, toolName: 'Strumento di prova f' });
    expect(over.status).toBe(429);
  });

  it('dal modulo: pochi campi, anonimo di default, codice mostrato una volta; il codice dimostrativo mostra l’esito', async () => {
    const { user } = renderApp('/shadow-ai/segnala', U.giulia);
    expect(await screen.findByRole('heading', { level: 1, name: 'Segnala un uso' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Non collegare il mio nome/ })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Invia la segnalazione' }));
    expect(await screen.findByText('Scrivi come si chiama lo strumento, anche in modo approssimativo.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Quale strumento?'), 'Generatore di presentazioni online');
    await user.selectOptions(await screen.findByLabelText('In quale ufficio?'), 'Customer care');
    await user.click(screen.getByRole('checkbox', { name: 'Solo informazioni pubbliche' }));
    await user.click(screen.getByRole('checkbox', { name: 'Contenuti pubblicati' }));
    await user.click(screen.getByRole('radio', { name: 'Da 2 a 5' }));
    await user.click(screen.getByRole('button', { name: 'Invia la segnalazione' }));
    expect(await screen.findByText('Grazie, è arrivata.')).toBeInTheDocument();
    const code = screen.getByLabelText('Codice per seguire la segnalazione').textContent!;
    expect(code.length).toBeGreaterThan(15);
    const r = [...shDb.reports.values()].find((x) => x.toolName === 'Generatore di presentazioni online')!;
    expect(r.reporterUserId).toBeNull();
    await user.click(screen.getByText('Hai già un codice? Vedi a che punto è'));
    await user.type(screen.getByLabelText('Codice della segnalazione'), DEMO_CODES.sa2);
    await user.click(screen.getByRole('button', { name: 'Vedi l’esito' }));
    expect(await screen.findByText(/verrà autorizzato con alcune regole/)).toBeInTheDocument();
  });
});

describe('Gate e separazione dei compiti', () => {
  it('il rischio non si chiude con un «non so» (409 con le condizioni mancanti); con la versione vecchia il server rifiuta (409)', async () => {
    const { caseId } = await anonymousReport();
    const v = (await getCase(U.laura, caseId)).version;
    const r = await api(U.laura, `/shadow-ai/cases/${caseId}/risk`, 'PUT', { ...RISK_OK, vendorLocation: 'unknown', complete: true, version: v });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('GATE_NOT_SATISFIED');
    expect(r.body.error.details.unmet.map((u: Json) => u.key)).toEqual(['data_known']);
    const stale = await api(U.laura, `/shadow-ai/cases/${caseId}/risk`, 'PUT', { ...RISK_OK, complete: true, version: v });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('CASE_STATE_CHANGED');
  });

  it('il responsabile dell’area segnalata non valuta il rischio (parte in causa); la tutela dei dati personali va al DPO entro 4 ore', async () => {
    const { caseId } = await anonymousReport();
    const c0 = await getCase(U.sara, caseId);
    const sara = await api(U.sara, `/shadow-ai/cases/${caseId}/risk`, 'PUT', { ...RISK_OK, complete: true, version: c0.version });
    expect(sara.status).toBe(403);
    expect(sara.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    const done = await api(U.laura, `/shadow-ai/cases/${caseId}/risk`, 'PUT', { ...RISK_OK, complete: true, version: (await getCase(U.laura, caseId)).version });
    const plane = done.body.planes.find((p: Json) => p.key === 'personalData');
    expect(plane.status).toBe('pending');
    expect(plane.canAssess).toBe(true);
    const due = Date.parse(plane.dueAt) - Date.now();
    expect(due).toBeGreaterThan(3.9 * 3_600_000);
    expect(due).toBeLessThanOrEqual(4 * 3_600_000);
  });

  it('bloccare lo strumento senza alternativa autorizzata né rischio intollerabile motivato non si può (409 BLOCK_NOT_ALLOWED); il blocco non lo decide chi lo propone', async () => {
    const { caseId } = await anonymousReport();
    const risk = await api(U.laura, `/shadow-ai/cases/${caseId}/risk`, 'PUT', { ...RISK_OK, complete: true, version: (await getCase(U.laura, caseId)).version });
    let v = risk.body.version;
    const block = await api(U.paolo, `/shadow-ai/cases/${caseId}/containment`, 'PUT', { measure: 'technical_tool_block', note: 'Blocco dal proxy aziendale', complete: true, version: v });
    expect(block.status).toBe(409);
    expect(block.body.error.code).toBe('BLOCK_NOT_ALLOWED');
    expect(block.body.error.details.version).toBe(v); // il rifiuto non cambia lo stato del caso
    const short = await api(U.paolo, `/shadow-ai/cases/${caseId}/containment`, 'PUT', { measure: 'technical_tool_block', note: 'Blocco dal proxy aziendale', blockCondition: 'risk_not_tolerable', blockRationale: 'troppo rischioso', complete: true, version: v });
    expect(short.body.error.code).toBe('BLOCK_NOT_ALLOWED');
    const alt = await api(U.paolo, `/shadow-ai/cases/${caseId}/containment`, 'PUT', { measure: 'technical_tool_block', note: 'Blocco dal proxy aziendale', blockCondition: 'alternative_available', alternativeSystemId: SYS.supportoClienti, complete: true, version: v });
    expect(alt.status).toBe(200);
    expect(alt.body.step).toBe('block_decision');
    // Paolo ha proposto, Laura ha valutato il rischio: decide il CAIO
    expect((await api(U.paolo, `/shadow-ai/cases/${caseId}/block-decision`, 'POST', { decision: 'approve', rationale: 'Approvo il blocco proposto', version: alt.body.version })).body.error.code).toBe('SEGREGATION_OF_DUTIES');
    expect((await api(U.laura, `/shadow-ai/cases/${caseId}/block-decision`, 'POST', { decision: 'approve', rationale: 'Approvo il blocco proposto', version: alt.body.version })).body.error.code).toBe('SEGREGATION_OF_DUTIES');
    const ok = await api(U.franco, `/shadow-ai/cases/${caseId}/block-decision`, 'POST', { decision: 'approve', rationale: 'C’è già Supporto Clienti per lo stesso lavoro', version: alt.body.version });
    expect(ok.status).toBe(200);
    expect(ok.body.step).toBe('need');
  });

  it('l’analisi del bisogno la fa il responsabile dell’area, non HR; l’esito non si decide con le tutele aperte né in modo incoerente', async () => {
    const { caseId } = await anonymousReport();
    const risk = await api(U.laura, `/shadow-ai/cases/${caseId}/risk`, 'PUT', { ...RISK_OK, complete: true, version: (await getCase(U.laura, caseId)).version });
    const cont = await api(U.paolo, `/shadow-ai/cases/${caseId}/containment`, 'PUT', { measure: 'data_restriction', note: 'Divieto di inserire dati dei clienti', complete: true, version: risk.body.version });
    const needBody = { activity: 'Bozze di risposta alle richieste dei clienti per e-mail', frequency: 'ogni giorno', expectedBenefit: 'risposte più rapide', hrConsulted: true, complete: true, version: cont.body.version };
    const hr = await api(U.davide, `/shadow-ai/cases/${caseId}/need`, 'PUT', needBody);
    expect(hr.status).toBe(403);
    expect(hr.body.error.message).toMatch(/responsabile dell’area/);
    const need = await api(U.sara, `/shadow-ai/cases/${caseId}/need`, 'PUT', needBody);
    expect(need.body.step).toBe('resolution');
    const pending = await api(U.franco, `/shadow-ai/cases/${caseId}/resolution`, 'POST', { action: 'decide', outcome: 'authorised_alternative', alternativeSystemId: SYS.supportoClienti, rationale: 'C’è già uno strumento autorizzato', version: need.body.version });
    expect(pending.status).toBe(409);
    expect(pending.body.error.details.unmet.map((u: Json) => u.key)).toContain('planes_assessed');
    const plane = await api(U.laura, `/shadow-ai/cases/${caseId}/planes/personalData`, 'POST', { outcome: 'no_breach', rationale: 'Nessun dato particolare, pochi nomi', version: need.body.version });
    const lowRisk = await api(U.franco, `/shadow-ai/cases/${caseId}/resolution`, 'POST', { action: 'decide', outcome: 'accepted_low_risk', rationale: 'Il rischio mi sembra basso', version: plane.body.version });
    expect(lowRisk.status).toBe(409);
    expect(lowRisk.body.error.details.unmet[0].key).toBe('outcome_consistent');
    // Laura ha valutato il rischio: non decide l'esito (contributi, non «l'ultimo che scrive»)
    const laura = await api(U.laura, `/shadow-ai/cases/${caseId}/resolution`, 'POST', { action: 'decide', outcome: 'discontinued', needCoveredHow: 'Si usa il gestionale con i modelli di risposta già pronti', rationale: 'Vietiamolo e basta', version: plane.body.version });
    expect(laura.body.error.code).toBe('SEGREGATION_OF_DUTIES');
  });

  it('se il CAIO è parte in causa (area Direzione) l’esito lo decide il vertice di riserva, con il motivo visibile', async () => {
    const r = await api(U.giulia, '/shadow-ai/reports', 'POST', { ...USE, anonymous: true, toolName: 'Assistente per le agende', orgUnitId: OU.dir });
    expect(r.status).toBe(201);
    const caseId = [...shDb.cases.values()].find((x) => x.toolName === 'Assistente per le agende')!.id;
    const risk = await api(U.laura, `/shadow-ai/cases/${caseId}/risk`, 'PUT', { ...RISK_OK, orgUnitId: OU.dir, dataInvolved: ['public_info_only'], protectionPlanes: {}, specificRisk: 'low', complete: true, version: (await getCase(U.laura, caseId)).version });
    expect(risk.status).toBe(200);
    const cont = await api(U.paolo, `/shadow-ai/cases/${caseId}/containment`, 'PUT', { measure: 'usage_guidance', note: 'Solo appuntamenti senza dati di clienti', complete: true, version: risk.body.version });
    // il bisogno lo descrive il CAIO (responsabile della Direzione), che poi non decide
    const need = await api(U.franco, `/shadow-ai/cases/${caseId}/need`, 'PUT', { activity: 'Organizzare le agende delle riunioni di direzione', frequency: 'ogni settimana', expectedBenefit: 'meno tempo perso', hrConsulted: false, complete: true, version: cont.body.version });
    expect(need.body.step).toBe('resolution');
    const franco = await api(U.franco, `/shadow-ai/cases/${caseId}/resolution`, 'POST', { action: 'decide', outcome: 'accepted_low_risk', rationale: 'Rischio basso, si accetta', version: need.body.version });
    expect(franco.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    const board = await getCase(U.roberto, caseId);
    expect(board.permissions.canDecide).toBe(true);
    expect(board.nextStep.why).toMatch(/Decide il vertice perché il CAIO .* è responsabile dell’area segnalata/);
    const ok = await api(U.roberto, `/shadow-ai/cases/${caseId}/resolution`, 'POST', { action: 'decide', outcome: 'accepted_low_risk', rationale: 'Solo informazioni pubbliche: si accetta con le indicazioni', version: board.version });
    expect(ok.status).toBe(200);
    expect(ok.body.resolution.reserveReason).toMatch(/Decide il vertice/);
  });

  it('chi ha lavorato al caso non lo chiude; chiude una persona che non l’ha gestito', async () => {
    shadowTestHooks.endMonitoring(SH.sa2);
    const c = await getCase(U.elena, SH.sa2);
    expect(c.step).toBe('closure');
    expect(c.permissions.canClose).toBe(true);
    const laura = await api(U.laura, `/shadow-ai/cases/${SH.sa2}/close`, 'POST', { rationale: 'Nessuna ricaduta in Vendite', version: c.version });
    expect(laura.status).toBe(403);
    expect(laura.body.error.details.rule).toBe('SoD-SH-3');
    const ok = await api(U.elena, `/shadow-ai/cases/${SH.sa2}/close`, 'POST', { rationale: 'Nessuna nuova segnalazione in Vendite in 60 giorni', version: c.version });
    expect(ok.status).toBe(200);
    expect(ok.body.step).toBe('closed');
  });
});

describe('Fonte tecnica, persone disattivate, visibilità', () => {
  it('senza scheda di rilevazione attiva le rilevazioni tecniche non entrano (409) e il caso migrato resta fermo; si può solo dichiarare la fonte non utilizzabile', async () => {
    const before = shDb.cases.size;
    const imp = await api(U.paolo, '/shadow-ai/reports/technical', 'POST', { toolName: 'Assistente di programmazione', period: '2026-11', countsByOrgUnit: [{ orgUnitId: OU.it, distinctUsersBand: '6_20' }] });
    expect(imp.status).toBe(409);
    expect(imp.body.error.code).toBe('WORKER_DATA_COLLECTION_MISSING');
    expect(shDb.cases.size).toBe(before);
    expect((await getCase(U.franco, SH.sa3)).nextStep.heading).toBe('Caso fermo: manca la scheda di rilevazione');
    const c = await getCase(U.davide, SH.sa3);
    expect(c.sourceCheck.collection.active).toBe(false);
    expect(c.permissions.canSignSource).toBe('hr');
    const cleared = await api(U.davide, `/shadow-ai/cases/${SH.sa3}/source-check`, 'POST', { outcome: 'cleared', rationale: 'Mi sembra tutto in ordine', version: c.version });
    expect(cleared.status).toBe(409);
    expect(cleared.body.error.details.unmet[0].key).toBe('collection_active');
    const no = await api(U.davide, `/shadow-ai/cases/${SH.sa3}/source-check`, 'POST', { outcome: 'not_cleared', rationale: 'Manca la scheda: i conteggi non si usano', version: c.version });
    expect(no.status).toBe(200);
    expect(no.body.step).toBe('risk');
    expect(no.body.containment.onlyUsageMeasures).toBe(true);
  });

  it('con la scheda attiva: chi ha caricato non firma, e servono due persone diverse (HR e DPO)', async () => {
    shadowTestHooks.setCollection('10000000-0000-4000-8000-000000000001', 'active');
    const imp = await api(U.paolo, '/shadow-ai/reports/technical', 'POST', { toolName: 'Estensione di traduzione', period: '2026-11', countsByOrgUnit: [{ orgUnitId: OU.sales, distinctUsersBand: '6_20' }] });
    expect(imp.status).toBe(201);
    const id = imp.body.caseIds[0];
    let c = await getCase(U.paolo, id);
    expect((await api(U.paolo, `/shadow-ai/cases/${id}/source-check`, 'POST', { outcome: 'cleared', rationale: 'Carico e firmo io', version: c.version })).body.error.details.rule).toBe('SoD-SH-2');
    const hr = await api(U.davide, `/shadow-ai/cases/${id}/source-check`, 'POST', { outcome: 'cleared', rationale: 'Scheda attiva, informativa data', version: c.version });
    expect(hr.status).toBe(200);
    expect(hr.body.step).toBe('source_check');
    c = await getCase(U.laura, id);
    const dpo = await api(U.laura, `/shadow-ai/cases/${id}/source-check`, 'POST', { outcome: 'cleared', rationale: 'Finalità e conservazione rispettate', version: c.version });
    expect(dpo.body.step).toBe('risk');
  });

  it('persona disattivata: l’attività del bisogno passa al CAIO con il motivo, nessuna resta senza assegnatario', async () => {
    onUserDisabled(U.sara, U.franco);
    const open = tasksOfCase(SH.sa1).filter((t) => t.detail.status === 'open');
    expect(open).toHaveLength(1);
    expect(open[0].detail.assigneeId).toBe(U.franco);
    expect(JSON.stringify(open[0].detail.facts)).toMatch(/non è più attivo/);
    expect(shDb.cases.get(SH.sa1)!.history[0].action).toBe('shadow_ai.reassigned');
  });

  it('chi vede che cosa: il vertice ha solo il riepilogo (403 sul dettaglio), chi non c’entra non vede il caso (404), Procurement vede il caso che ha segnalato con il nome', async () => {
    const board = (await api(U.roberto, '/shadow-ai')).body;
    expect(board.cases).toEqual([]);
    expect(board.boardSummary.highRiskOpen).toEqual([{ toolName: 'Assistente di scrittura in versione gratuita', orgUnitName: null }]);
    expect((await api(U.roberto, `/shadow-ai/cases/${SH.sa1}`)).status).toBe(403);
    expect((await api(U.giulia, `/shadow-ai/cases/${SH.sa1}`)).status).toBe(404);
    expect((await api(U.chiara, `/shadow-ai/cases/${SH.sa2}`)).status).toBe(200);
    expect((await api(U.chiara, `/shadow-ai/cases/${SH.sa1}`)).status).toBe(404);
  });

  it('le attività si chiudono dalla pagina del caso (409 dal pannello), con il collegamento «Apri il caso»', async () => {
    const t = tasksOfCase(SH.sa1).find((x) => x.detail.status === 'open')!;
    const r = await api(U.sara, `/tasks/${t.detail.id}/complete`, 'POST', {});
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('COMPLETE_FROM_OBJECT');
    renderApp(`/attivita/${t.detail.id}`, U.sara);
    // il collegamento ha ora un verbo preciso della storia dell’attività: lo si riconosce dall’indirizzo
    const href = `/shadow-ai/casi/${SH.sa1}`;
    await waitFor(() => expect(screen.getAllByRole('link').some((l) => l.getAttribute('href') === href)).toBe(true));
  });
});

describe('Percorso completo e schermate', () => {
  it('panoramica: «Da fare per te» dice che cosa, perché e porta al caso in un clic; per chi non ha niente dice chi e che cosa fare intanto', async () => {
    const a = renderApp('/shadow-ai', U.sara);
    const todo = await screen.findByRole('region', { name: 'Da fare per te' });
    expect(within(todo).getAllByText(/Perché tocca a te:/)[0]).toBeInTheDocument();
    // il pulsante principale sta nell'intestazione (blocco 4), le righe ripetono l'azione
    const links = screen.getAllByRole('link', { name: /Descrivi il bisogno: Descrivere di che cosa c’è bisogno/ });
    expect(within(todo).getAllByRole('link', { name: /Descrivi il bisogno/ }).length).toBeGreaterThan(0);
    expect(links[0]).toHaveClass('btn--primary');
    for (const l of links) expect(l).toHaveAttribute('href', `/shadow-ai/casi/${SH.sa1}`);
    expect(screen.getByText('Qui non si registrano nomi di persone.')).toBeInTheDocument();
    a.unmount();
    renderApp('/shadow-ai', U.giulia);
    expect(await screen.findByText(/^Niente da fare per te/)).toBeInTheDocument();
    expect(screen.getByText(/Intanto:/)).toBeInTheDocument();
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Segnala un uso' })).toHaveClass('btn--primary');
  });

  it('segnalazione anonima → rischio → DPO → contenimento → bisogno → alternativa autorizzata → «Strumenti che puoi usare»', async () => {
    const { code, caseId } = await anonymousReport();
    const v = await toResolution(caseId);
    // la scheda del caso per il CAIO: esiti coerenti, «accettare» spento con il motivo
    const { user } = renderApp(`/shadow-ai/casi/${caseId}`, U.franco);
    expect(await screen.findByRole('heading', { level: 1, name: USE.toolName })).toBeInTheDocument();
    expect(screen.getByText(/^Tocca a te: decidere come coprire il bisogno/)).toBeInTheDocument();
    expect(screen.getByText(/l’esito lo decide il CAIO, che non ha valutato il rischio/)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Accettare/ })).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: /Indicare uno strumento già autorizzato/ }));
    await user.selectOptions(screen.getByLabelText('Strumento autorizzato'), 'Supporto Clienti');
    await user.click(screen.getByRole('button', { name: 'Registra la decisione' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), 'Supporto Clienti copre lo stesso lavoro con i dati al sicuro');
    await user.click(within(dialog).getByRole('button', { name: 'Registra la decisione' }));
    await waitFor(() => expect(shDb.cases.get(caseId)!.step).toBe('monitoring'));
    expect(shDb.cases.get(caseId)!.version).toBeGreaterThan(v);
    // chi usava lo strumento entra nella popolazione da formare (attività a HR, senza nomi)
    const pop = [...db.tasks.values()].find((t) => t.detail.shadowCaseId === caseId && t.detail.category === 'shadow_ai_population')!;
    expect(pop.detail.assigneeId).toBe(U.davide);
    // chi ha segnalato lo vede con il codice; tutti vedono l'alternativa indicata
    expect((await api(U.giulia, `/shadow-ai/reports/status/${code}`)).body.outcomeText).toMatch(/Supporto Clienti/);
    renderApp('/strumenti', U.chiara);
    const card = (await screen.findByRole('heading', { name: 'Supporto Clienti' })).closest('li')!;
    expect(within(card).getByText(/al posto di «Chatbot di riassunto gratuito»/)).toBeInTheDocument();
    expect(within(card).getByText('Quali dati puoi usare')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Racconta che cosa ti serve' })).toHaveAttribute('href', '/shadow-ai/segnala?tipo=bisogno');
  });

  it('autorizzare con regole apre il progetto: il link «Nuovo progetto» porta al Wizard', async () => {
    const { caseId } = await anonymousReport();
    const v = await toResolution(caseId);
    const r = await api(U.franco, `/shadow-ai/cases/${caseId}/resolution`, 'POST', { action: 'decide', outcome: 'regularised_with_conditions', conditions: ['Niente dati sanitari'], rationale: 'Bisogno reale: si autorizza con regole', version: v });
    expect(r.status).toBe(200);
    expect(r.body.step).toBe('regularisation');
    renderApp(`/shadow-ai/casi/${caseId}`, U.sara);
    const main = await screen.findByRole('main');
    expect(await within(main).findByRole('link', { name: 'Nuovo progetto' })).toHaveAttribute('href', '/wizard');
  });
});
