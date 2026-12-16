import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { renderApp } from '../../test/render';
import { expandMenu, findMenuLink, fullMenu } from '../../test/menu';
import { server } from '../../mocks/server';
import { db, SYS, U } from '../../mocks/data';
import { incDb } from '../../mocks/incidents';
import { ovDb, PT } from '../../mocks/oversight';
import { ATASK, AU } from '../../mocks/audit';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const NICOLA = '20000000-0000-4000-8000-000000000106';
const SCORING = '30000000-0000-4000-8000-000000000007';

async function api(user: string, path: string, method = 'GET', body?: unknown) {
  const r = await fetch(`http://localhost/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Demo-User': user },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as Json };
}
/** Multipart scritto a mano: il FormData di jsdom non passa dal fetch di Node (vedi SystemPage.test). */
async function upload(user: string, engagementId: string, title: string, requestId?: string) {
  const b = '----agh-audit-boundary';
  const CRLF = String.fromCharCode(13, 10);
  const part = (head: string, value: string) => `--${b}${CRLF}Content-Disposition: form-data; ${head}${CRLF}${CRLF}${value}${CRLF}`;
  const body = part('name="file"; filename="prova.pdf"', 'contenuto di prova') + part('name="title"', title) + (requestId ? part('name="requestId"', requestId) : '') + `--${b}--${CRLF}`;
  const r = await fetch(`http://localhost/api/v1/audit/engagements/${engagementId}/documents`, { method: 'POST', headers: { 'X-Demo-User': user, 'Content-Type': `multipart/form-data; boundary=${b}` }, body });
  return { status: r.status, body: (await r.json().catch(() => null)) as Json };
}
const completeTask = (user: string, taskId: string) => api(user, `/tasks/${taskId}/complete`, 'POST', {});

describe('Verifiche indipendenti: menu e accesso', () => {
  it('è una voce di «menu» per il CAIO e l’auditor; HR, Procurement e Beta (presidio spento) non la vedono; «Audit» non è più «in arrivo»', async () => {
    for (const u of [U.franco, U.elena]) {
      const a = renderApp('/', u);
      const nav = screen.getByRole('navigation', { name: 'Navigazione principale' });
      expect(await findMenuLink('Verifiche indipendenti')).toHaveAttribute('href', '/verifiche');
      expect(within(nav).queryByRole('link', { name: 'Audit' })).not.toBeInTheDocument();
      a.unmount();
    }
    for (const u of [U.davide, U.chiara, U.anna]) {
      const r = renderApp('/', u);
      await fullMenu();
      expect(within(expandMenu()).queryByRole('link', { name: 'Verifiche indipendenti' })).not.toBeInTheDocument();
      r.unmount();
    }
  });

  it('a presidio spento la pagina lo dice; con un server che non lo conosce si legge solo «in arrivo» e nessuna chiamata parte', async () => {
    const r = renderApp('/verifiche', U.anna);
    expect(await screen.findByText('Questo presidio non è attivo per la tua organizzazione.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    r.unmount();

    const calls: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (/\/audit\/|\/assurance/.test(request.url)) calls.push(request.url);
    });
    server.use(
      http.get('*/api/v1/modules', () => HttpResponse.json([{ key: 'registry', label: 'Registro', active: true, alwaysOn: true }])),
      http.get('*/api/v1/me', () => HttpResponse.json({ id: U.franco, name: 'Franco', role: 'caio', tenantId: '10000000-0000-4000-8000-000000000001', tenantName: 'Alfa', authMethod: 'demo', activeModules: ['registry'] })),
    );
    renderApp('/verifiche', U.franco);
    const main = await screen.findByRole('main');
    expect(await within(main).findByText(/non è ancora disponibile su questa installazione/)).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Navigazione principale' });
    expect(within(nav).queryByRole('link', { name: 'Verifiche indipendenti' })).not.toBeInTheDocument();
    expect(calls).toEqual([]);
    server.events.removeAllListeners();
  });

  it('il vecchio indirizzo /audit porta alla panoramica', async () => {
    renderApp('/audit', U.elena);
    expect(await screen.findByRole('heading', { level: 1, name: 'Verifiche indipendenti' })).toBeInTheDocument();
  });
});

describe('Verifiche indipendenti: permessi e isolamento', () => {
  it('isolamento: Beta non legge i dati (presidio spento) e Alfa non vede il piano canarino di Beta', async () => {
    const beta = await api(U.anna, `/audit/plans/${AU.planBeta}`);
    expect(beta.status).toBe(409);
    expect(beta.body.error.code).toBe('MODULE_INACTIVE');
    expect(JSON.stringify(beta.body)).not.toContain('CANARY');
    expect((await api(U.franco, `/audit/plans/${AU.planBeta}`)).status).toBe(404);
    expect((await api(U.anna, `/audit/engagements/${AU.engCv}`)).status).toBe(409);
    for (const path of ['/audit/overview', `/audit/plans/${AU.plan2027}`, '/dashboard']) {
      const r = await api(U.franco, path);
      expect(r.status).toBe(200);
      expect(JSON.stringify(r.body)).not.toContain('CANARY-BETA');
    }
    // con il presidio acceso in Beta, Beta vede il suo piano ma non quello di Alfa
    db.tenants['10000000-0000-4000-8000-000000000002'].modules.find((m: Json) => m.key === 'assurance').active = true;
    expect((await api(NICOLA, `/audit/plans/${AU.planBeta}`)).status).toBe(200);
    expect((await api(NICOLA, `/audit/plans/${AU.plan2027}`)).status).toBe(404);
    expect((await api(NICOLA, `/audit/engagements/${AU.engCv}`)).status).toBe(404);
    expect((await api(NICOLA, `/audit/findings/${AU.findingObs}`)).status).toBe(404);
  });

  it('permessi calcolati dal server per ruolo', async () => {
    expect((await api(U.chiara, '/audit/overview')).status).toBe(403);
    expect((await api(U.davide, '/audit/overview')).status).toBe(403);
    expect((await api(U.chiara, `/audit/plans/${AU.plan2027}`)).status).toBe(403);
    // il vertice vede il quadro e il piano, non il dettaglio di verifiche e rilievi
    const board = await api(U.roberto, '/audit/overview');
    expect(board.status).toBe(200);
    expect(board.body.plan.year).toBe(2027);
    expect(board.body.permissions).toMatchObject({ canGeneratePlan: false, canOpenPlan: true, canOpenFindings: false });
    expect((await api(U.roberto, `/audit/plans/${AU.plan2027}`)).body.permissions).toMatchObject({ canEdit: false, canPropose: false });
    expect((await api(U.roberto, `/audit/engagements/${AU.engCv}`)).status).toBe(403);
    expect((await api(U.roberto, `/audit/findings/${AU.findingObs}`)).status).toBe(403);
    // un responsabile vede solo le verifiche dei propri impieghi e non ha il piano
    expect((await api(U.rinaldi, `/audit/engagements/${AU.engCv}`)).status).toBe(404);
    expect((await api(U.rinaldi, `/audit/engagements/${AU.engAnalisi}`)).status).toBe(200);
    expect((await api(U.rinaldi, '/audit/overview')).body.plan).toBeNull();
    const giulia = await api(U.giulia, `/audit/engagements/${AU.engCv}`);
    expect(giulia.status).toBe(200);
    expect(Object.values(giulia.body.permissions).every((x) => x === false)).toBe(true);
    // l'auditor che conduce può dichiarare i criteri; Compliance legge soltanto
    expect((await api(U.elena, `/audit/engagements/${AU.engCv}`)).body.permissions).toMatchObject({ canEditCriteria: true, canCommunicate: true, canEditSample: true });
    expect(Object.values((await api(U.laura, `/audit/engagements/${AU.engCv}`)).body.permissions).every((x) => x === false)).toBe(true);
    // corpi a schema chiuso, campi calcolati dal server rifiutati
    const extra = await api(U.elena, `/audit/plans/${AU.plan2027}/resources`, 'PUT', { internalDays: 10, externalDays: 0, coverage: 100 });
    expect(extra.status).toBe(400);
    expect(extra.body.error.details.field).toBe('coverage');
  });

  it('dashboard: blocco con copertura e divario; nulla per HR e a presidio spento', async () => {
    const d = (await api(U.franco, '/dashboard')).body.assurance;
    expect(d.year).toBe(2027);
    expect(d.coverage).toMatchObject({ perimeter: 12, gap: null, resourcesSet: false });
    expect(d.findings.overdue).toBe(1);
    expect((await api(U.davide, '/dashboard')).body.assurance).toBeNull();
    expect((await api(U.anna, '/dashboard')).body.assurance).toBeNull();
  });
});

describe('Verifiche indipendenti: indipendenza (letta dal registro)', () => {
  it('Laura non entra nella squadra su Selezione CV: ha valutato le condizioni e dato il parere sulla classificazione', async () => {
    const r = await api(U.elena, `/audit/engagements/${AU.engCv}/team`, 'POST', { userId: U.laura });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('INDEPENDENCE_CONFLICT');
    expect(r.body.error.message).toMatch(/Laura Conti non può far parte della squadra su Selezione CV/);
    expect(r.body.error.message).toMatch(/valutato le quattro condizioni/);
    expect(r.body.error.message).toMatch(/parere sulla classificazione/);
    expect(r.body.error.details.lookbackMonths).toBe(24);
    // anche Giulia (responsabile) è esclusa; Davide no: esaminare le decisioni è un incarico, non un atto proprio (audit-0.5.0, V.18)
    expect((await api(U.elena, `/audit/engagements/${AU.engCv}/team`, 'POST', { userId: U.giulia })).body.error.code).toBe('INDEPENDENCE_CONFLICT');
    expect((await api(U.elena, `/audit/engagements/${AU.engCv}/team`, 'POST', { userId: U.davide })).status).toBe(201);
    const trail = await api(U.elena, `/audit/engagements/${AU.engCv}`);
    expect(trail.body.history.some((h: Json) => h.action === 'audit.independence_conflict')).toBe(true);
  });

  it('il CAIO non conduce mai una verifica; Elena non può condurre Scoring Credito, che ha approvato', async () => {
    const caio = await api(U.franco, '/audit/engagements', 'POST', { systemId: SYS.supportoClienti, windowFrom: '2026-12-10', windowTo: '2026-12-20' });
    expect(caio.status).toBe(403);
    expect(caio.body.error.code).toBe('INDEPENDENCE_CONFLICT');
    expect(caio.body.error.details.conflicts[0].kind).toBe('governs_the_programme');
    const plan = (await api(U.elena, `/audit/plans/${AU.plan2027}`)).body;
    const scoring = plan.items.find((i: Json) => i.systemId === SCORING);
    expect(scoring.leadAuditorId).toBeNull();
    expect(scoring.leadNote).toMatch(/verificatore esterno/);
    const r = await api(U.elena, `/audit/plans/${AU.plan2027}/items/${scoring.id}`, 'PATCH', { leadAuditorId: U.elena });
    expect(r.status).toBe(403);
    expect(r.body.error.message).toMatch(/approvato la valutazione del rischio/);
  });

  it('la dichiarazione di chi entra in squadra: controllo automatico, titolo di accesso anteriore al lavoro sul campo', async () => {
    expect((await api(U.elena, `/audit/engagements/${AU.engCv}/team`, 'POST', { userId: U.paolo })).status).toBe(201);
    const e = (await api(U.paolo, `/audit/engagements/${AU.engCv}`)).body;
    expect(e.status).toBe('independence'); // un nuovo membro riporta la verifica al passo dell'indipendenza
    expect(e.independence.mine.autoCheck).toEqual([]);
    expect(e.permissions.canDeclare).toBe(true);
    const late = await api(U.paolo, `/audit/engagements/${AU.engCv}/independence`, 'POST', { otherLinks: 'nessuno', competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna', dataAccessDatedAt: '2026-12-20' });
    expect(late.status).toBe(400);
    const ok = await api(U.paolo, `/audit/engagements/${AU.engCv}/independence`, 'POST', { otherLinks: 'nessuno', competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna del 4/12', dataAccessDatedAt: '2026-12-04' });
    expect(ok.status).toBe(200);
    expect(ok.body.declaration.outcome).toBe('independent');
  });
});

describe('Verifiche indipendenti: il piano annuale', () => {
  it('perimetro intero e non restringibile, spostamenti motivati, divario calcolato, chi propone non approva, il vertice decide', async () => {
    const p0 = (await api(U.elena, `/audit/plans/${AU.plan2027}`)).body;
    expect(p0.items).toHaveLength(12);
    expect(p0.coverage.gap).toBeNull();
    expect(p0.items[0].reasons.length).toBeGreaterThan(0);
    expect(p0.nextStep.primaryAction.kind).toBe('set_resources');
    expect((await api(U.elena, `/audit/plans/${AU.plan2027}/items/${p0.items[0].id}`, 'DELETE')).status).toBe(405);
    const last = p0.items[p0.items.length - 1];
    const noWhy = await api(U.elena, `/audit/plans/${AU.plan2027}/items/${last.id}`, 'PATCH', { adoptedRank: 1 });
    expect(noWhy.status).toBe(400);
    expect(noWhy.body.error.details.field).toBe('overrideRationale');
    expect((await api(U.elena, `/audit/plans/${AU.plan2027}/items/${last.id}`, 'PATCH', { adoptedRank: 2, overrideRationale: 'Richiesta del comitato rischi dopo un reclamo' })).status).toBe(200);
    // proporre senza giornate non si può
    const early = await completeTask(U.elena, ATASK.propose);
    expect(early.status).toBe(409);
    expect(early.body.error.details.unmet.map((u: Json) => u.key)).toContain('resources');
    const res = await api(U.elena, `/audit/plans/${AU.plan2027}/resources`, 'PUT', { internalDays: 20, externalDays: 0 });
    expect(res.status).toBe(200);
    expect(res.body.coverage.gap).toBeGreaterThan(0);
    expect(res.body.coverageSentence).toMatch(/^Necessari \d+, possibili \d+ con 20 giornate/);
    expect((await completeTask(U.elena, ATASK.propose)).status).toBe(200);
    // la decisione va al vertice; chi propone non la vede come sua
    const tasks = (await api(U.roberto, '/tasks')).body as Json[];
    const approval = tasks.find((t) => t.category === 'audit_plan_approval');
    expect(approval).toBeTruthy();
    expect((await api(U.elena, `/tasks/${approval!.id}/decision`, 'POST', { action: 'restrict_scope', rationale: 'Approvo la copertura possibile' })).status).toBe(403);
    const ok = await api(U.roberto, `/tasks/${approval!.id}/decision`, 'POST', { action: 'restrict_scope', rationale: 'Copertura possibile: il rischio del divario è assunto per il 2027' });
    expect(ok.status).toBe(200);
    const p = (await api(U.franco, `/audit/plans/${AU.plan2027}`)).body;
    expect(p.status).toBe('approved');
    expect(p.gapDecisionLabel).toMatch(/assunto il rischio/);
    expect(p.approvedByName).toBe('Roberto Lombardi');
    // l'auditor ora può avviare una verifica del piano
    expect((await api(U.elena, `/audit/plans/${AU.plan2027}`)).body.permissions.canStartEngagements).toBe(true);
  });
});

describe('Verifiche indipendenti: rilievi e decisioni', () => {
  it('l’osservazione di Analisi Documenti è oltre il termine: il CAIO lo vede; chi verifica non decide; scadenza entro il termine del grado', async () => {
    const caio = (await api(U.franco, '/audit/overview')).body;
    expect(caio.todo.some((t: Json) => t.kind === 'finding_overdue')).toBe(true);
    expect(caio.indicators.find((i: Json) => i.code === 'I-VER-3').numerator).toBe(1);
    const f = (await api(U.rinaldi, `/audit/findings/${AU.findingObs}`)).body;
    expect(f.overdue).toBe(true);
    expect(f.permissions.canDecideAction).toBe(true);
    expect(f.permissions.canAcceptRisk).toBe(false);
    expect(f.nextStep.primaryAction.kind).toBe('decide_finding');
    const sod = await api(U.elena, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'action', dueDate: '2027-01-10', rationale: 'Aggiorno io il registro' });
    expect(sod.status).toBe(403);
    expect(sod.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    expect((await api(U.rinaldi, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'risk_acceptance', until: '2027-03-01', rationale: 'x'.repeat(40) })).status).toBe(403);
    const late = await api(U.rinaldi, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'action', dueDate: '2027-12-31', rationale: 'Aggiorniamo il registro delle modifiche' });
    expect(late.status).toBe(400);
    expect(late.body.error.details.field).toBe('dueDate');
    const ok = await api(U.rinaldi, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'action', dueDate: '2026-12-20', rationale: 'Aggiorniamo il registro delle modifiche' });
    expect(ok.status).toBe(200);
    expect(ok.body.finding.statusLabel).toBe('Azione in corso');
    expect(ok.body.finding.action.verifierName).toBe('Elena Marchi');
    expect((await api(U.franco, '/audit/overview')).body.indicators.find((i: Json) => i.code === 'I-VER-3').numerator).toBe(0);
    // l'azione nel registro unico: chi la esegue non la verifica, e la chiusura la verifica un auditor
    const a = incDb.actions.get(AU.findingObs)!;
    a.proofs.push({ documentId: 'doc-r', filename: 'registro.xlsx', sha256: 'cd'.repeat(32), mimeType: 'application/vnd.ms-excel', sizeBytes: 9, uploadedBy: U.rinaldi, uploadedAt: new Date().toISOString(), note: null });
    expect((await api(U.rinaldi, `/actions/${AU.findingObs}/declare-done`, 'POST', { rationale: 'Registro aggiornato con il cambio di marzo', verifierId: U.laura })).status).toBe(400);
    expect((await api(U.rinaldi, `/actions/${AU.findingObs}/declare-done`, 'POST', { rationale: 'Registro aggiornato con il cambio di marzo' })).status).toBe(200);
    expect((await api(U.laura, `/actions/${AU.findingObs}/verify`, 'POST', { outcome: 'effective', rationale: 'Registro aggiornato, ho controllato' })).status).toBe(403);
    expect((await api(U.elena, `/actions/${AU.findingObs}/verify`, 'POST', { outcome: 'effective', rationale: 'Registro aggiornato e regola scritta' })).status).toBe(200);
    expect((await api(U.rinaldi, `/audit/findings/${AU.findingObs}`)).body.statusLabel).toBe('Chiuso con verifica');
  });

  it('la non pertinenza la valuta l’auditor che ha aperto il rilievo; respinta, il rilievo torna da decidere', async () => {
    const p = await api(U.rinaldi, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'not_pertinent', rationale: 'Il criterio C-2 riguarda il registro del fornitore, non il nostro registro interno' });
    expect(p.status).toBe(202);
    expect((await api(U.rinaldi, `/audit/findings/${AU.findingObs}/pertinence`, 'POST', { accept: true, rationale: 'Va bene così' })).status).toBe(403);
    const rej = await api(U.elena, `/audit/findings/${AU.findingObs}/pertinence`, 'POST', { accept: false, rationale: 'Il criterio è stato comunicato ed è chiaro' });
    expect(rej.status).toBe(200);
    expect(rej.body.finding.status).toBe('awaiting_decision');
    expect((await api(U.rinaldi, `/audit/findings/${AU.findingObs}`)).body.permissions.canDecideAction).toBe(true);
  });
});

describe('Verifiche indipendenti: il caso demo dalla verifica anticipata al rapporto', () => {
  it('criteri, campione, prove, esiti, rilievo su un obbligo di legge, rapporto «non effettiva» → la sorveglianza lo registra', async () => {
    const id = AU.engCv;
    // la sorveglianza umana porta alla verifica
    const point = (await api(U.elena, `/decision-points/${PT.cv01}`)).body;
    expect(point.earlyVerification.engagementId).toBe(id);
    // un rilievo non si apre prima del passo «Rapporto», né su un criterio non dichiarato
    expect((await api(U.elena, `/audit/engagements/${id}/findings`, 'POST', { criterionKey: 'OV-3', title: 'x', fact: 'y', evidenceDocumentIds: [], grade: 'nc', proposedClosureCriterion: 'z' })).status).toBe(403);
    // i criteri obbligatori non si tolgono
    const e0 = (await api(U.elena, `/audit/engagements/${id}`)).body;
    const noMandatory = await api(U.elena, `/audit/engagements/${id}/criteria`, 'PUT', { criteria: e0.criteria.filter((c: Json) => !c.mandatory).map((c: Json) => ({ key: c.key, description: c.description, expectedEvidence: c.expectedEvidence })) });
    expect(noMandatory.status).toBe(400);
    // chiudere il passo prima della comunicazione non si può
    expect((await completeTask(U.elena, ATASK.cvCriteria)).body.error.code).toBe('GATE_NOT_SATISFIED');
    expect((await api(U.elena, `/audit/engagements/${id}/criteria/communicate`, 'POST', {})).status).toBe(200);
    expect((await api(U.elena, `/audit/engagements/${id}/criteria`, 'PUT', { criteria: [] })).body.error.code).toBe('CRITERIA_COMMUNICATED');
    const onlyDocs = await api(U.elena, `/audit/engagements/${id}/sample`, 'PUT', { strata: [{ stratum: 'ordinary', size: 20, selectionRule: 'Estratti a caso da novembre' }], techniques: ['document_review'] });
    expect(onlyDocs.status).toBe(200);
    expect((await completeTask(U.elena, ATASK.cvCriteria)).body.error.details.unmet.map((u: Json) => u.key)).toEqual(['techniques']);
    expect((await api(U.elena, `/audit/engagements/${id}/sample`, 'PUT', { strata: [{ stratum: 'ordinary', size: 20, selectionRule: 'Estratti a caso da novembre' }, { stratum: 'edge', size: 10, selectionRule: 'I più vicini alla soglia' }], techniques: ['document_review', 'real_case_test', 'interview'] })).status).toBe(200);
    expect((await completeTask(U.elena, ATASK.cvCriteria)).status).toBe(200);

    // lavoro sul campo: prove chieste a Giulia, che le carica; esiti per ogni criterio
    let e = (await api(U.elena, `/audit/engagements/${id}`)).body;
    expect(e.status).toBe('fieldwork');
    const req = await api(U.elena, `/audit/engagements/${id}/evidence-requests`, 'POST', { title: 'Procedura del controllo umano in vigore', dueDate: '2026-12-12' });
    expect(req.status).toBe(201);
    const giuliaView = (await api(U.giulia, `/audit/engagements/${id}`)).body;
    expect(giuliaView.nextStep.heading).toMatch(/ti chiede delle prove/);
    expect(giuliaView.permissions.canUploadDocument).toBe(true);
    expect((await upload(U.giulia, id, 'Procedura del controllo umano', req.body.requestId)).status).toBe(201);
    expect((await upload(U.rinaldi, id, 'Non mio')).status).toBe(404);
    const doc2 = await upload(U.elena, id, 'Tempi d’esame di novembre');
    expect(doc2.status).toBe(201);
    e = (await api(U.elena, `/audit/engagements/${id}`)).body;
    expect(e.requests[0].status).toBe('answered');
    const docs = e.documents.map((d: Json) => d.id);
    expect(docs).toHaveLength(2);
    expect((await api(U.elena, `/audit/engagements/${id}/criteria/OV-1/outcome`, 'PUT', { outcome: 'met', evidenceDocumentIds: [], note: '' })).status).toBe(400);
    for (const c of e.criteria as Json[]) {
      const body = c.key === 'OV-5' ? { outcome: 'not_met', evidenceDocumentIds: [docs[1]], note: 'Tempo mediano 9 secondi contro un minimo previsto di 25' } : { outcome: 'met', evidenceDocumentIds: [docs[0]], note: '' };
      expect((await api(U.elena, `/audit/engagements/${id}/criteria/${c.key}/outcome`, 'PUT', body)).status).toBe(200);
    }
    e = (await api(U.elena, `/audit/engagements/${id}`)).body;
    expect((await completeTask(U.elena, e.stepTaskId)).status).toBe(200);

    // rapporto: senza rilievo sul criterio non soddisfatto non si emette
    e = (await api(U.elena, `/audit/engagements/${id}`)).body;
    expect(e.status).toBe('reporting');
    const gate = await api(U.elena, `/audit/engagements/${id}/report`, 'POST', { conclusions: 'La sorveglianza non è effettiva sui tempi d’esame.', effectivenessJudgement: 'not_effective' });
    expect(gate.status).toBe(409);
    expect(gate.body.error.details.unmet.map((u: Json) => u.key)).toEqual(['unmet_have_findings']);
    expect((await api(U.elena, `/audit/engagements/${id}/findings`, 'POST', { criterionKey: 'OV-99', title: 'Nuovo', fact: 'x'.repeat(30), evidenceDocumentIds: [docs[1]], grade: 'nc', proposedClosureCriterion: 'Qualcosa di misurabile' })).body.error.code).toBe('CRITERION_NOT_DECLARED');
    const f = await api(U.elena, `/audit/engagements/${id}/findings`, 'POST', {
      criterionKey: 'OV-5', title: 'Tempo d’esame sotto il minimo stimato', fact: 'A novembre il tempo mediano d’esame è 9 secondi contro un minimo stimato di 25.',
      evidenceDocumentIds: [docs[1]], grade: 'major_nc', proposedClosureCriterion: 'Tempo mediano sopra il minimo per due mesi consecutivi',
    });
    expect(f.status).toBe(201);
    const findingId = f.body.finding.id;
    expect(f.body.finding.isLegalBreach).toBe(true);
    // la bozza non la vede chi è verificato
    expect((await api(U.giulia, `/audit/findings/${findingId}`)).status).toBe(404);
    const rep = await api(U.elena, `/audit/engagements/${id}/report`, 'POST', { conclusions: 'La sorveglianza non è effettiva sui tempi d’esame.', limitations: 'Un solo mese di dati', effectivenessJudgement: 'not_effective' });
    expect(rep.status).toBe(200);
    expect(rep.body.countable).toBe(true);

    // effetti sulla Sorveglianza umana: il punto è da riesaminare; la verifica anticipata risulta eseguita, la verifica il CAIO
    expect((ovDb.points.get(PT.cv01) as Json).effectiveness.outcome).toBe('not_effective');
    const pv = (await api(U.franco, `/decision-points/${PT.cv01}`)).body;
    expect(pv.operatingReason).toMatch(/verifica indipendente lo ha trovato non effettivo/);
    const earlyId = point.earlyVerification.actionId;
    const early = (await api(U.franco, `/actions/${earlyId}`)).body;
    expect(early.status).toBe('declared_done');
    expect(early.verifierName ?? early.verifierId).toBeTruthy();

    // il rilievo arriva a Giulia: il rischio non si accetta (obbligo di legge), la correzione sì
    const g = (await api(U.giulia, `/audit/findings/${findingId}`)).body;
    expect(g.status).toBe('awaiting_decision');
    expect(g.maxDueDate).toBeTruthy();
    const risk = await api(U.franco, `/audit/findings/${findingId}/decision`, 'POST', { decision: 'risk_acceptance', until: '2027-03-01', rationale: 'Accetto il rischio fino alla nuova formazione del gruppo' });
    expect(risk.status).toBe(409);
    expect(risk.body.error.code).toBe('LEGAL_BREACH_NOT_ACCEPTABLE');
    expect((await api(U.giulia, `/audit/findings/${findingId}/decision`, 'POST', { decision: 'action', ownerId: U.davide, dueDate: g.maxDueDate, rationale: 'Ridistribuiamo i casi tra tre persone' })).status).toBe(200);
    const done = (await api(U.elena, `/audit/engagements/${id}`)).body;
    expect(done.nextStep.heading).toBe('Chiudi la verifica: ogni rilievo ha una decisione');
    expect((await completeTask(U.elena, done.stepTaskId)).status).toBe(200);
    expect((await api(U.elena, `/audit/engagements/${id}`)).body.status).toBe('closed');
    // nella scheda dell'impiego
    const sys = (await api(U.giulia, `/systems/${SYS.selezioneCv}/assurance`)).body;
    expect(sys.sentence).toMatch(/Ultima verifica indipendente: \d+ dicembre, prima parte; 1 rilievo aperto/);
  });
});

describe('Verifiche indipendenti: le schermate', () => {
  it('Elena: la panoramica dice che cosa fare, con un solo pulsante principale; la verifica anticipata mostra i criteri da comunicare', async () => {
    const { user } = renderApp('/verifiche', U.elena);
    expect(await screen.findByRole('heading', { level: 1, name: 'Verifiche indipendenti' })).toBeInTheDocument();
    const todo = await screen.findByRole('list', { name: 'Da fare per te' });
    expect(within(todo).getByText('Comunica i criteri')).toBeInTheDocument();
    expect(within(todo).getByText('Completa la proposta')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Piano delle verifiche 2027' })).toBeInTheDocument();
    expect(screen.getByText(/12 impieghi in esercizio nel piano/)).toBeInTheDocument();
    await user.click(within(todo).getByRole('link', { name: /Comunica i criteri/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Effettività della sorveglianza — Selezione CV' })).toBeInTheDocument();
    expect(screen.getByText(/Si fa qui sotto, nel passo in corso\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Comunica i criteri a Giulia/ }));
    await waitFor(() => expect(screen.getByText(/Criteri comunicati il/)).toBeInTheDocument());
  });

  it('i criteri si leggono in sola lettura: si modifica uno alla volta, su richiesta, e il prossimo passo resta «Comunica»', async () => {
    const { user } = renderApp(`/verifiche/incarichi/${AU.engCv}`, U.elena);
    expect(await screen.findByText(/10 criteri proposti dalla piattaforma, 2 obbligatori/)).toBeInTheDocument();
    const list = document.querySelector('.aud-crit-list') as HTMLElement;
    // nessuna casella di testo finché non si chiede di modificare
    expect(within(list).queryAllByRole('textbox')).toHaveLength(0);
    expect(within(list).getAllByRole('button', { name: /^Modifica / })).toHaveLength(10);
    await user.click(within(list).getByRole('button', { name: 'Modifica OV-4' }));
    const desc = within(list).getByLabelText('Che cosa si verifica');
    expect(within(list).getAllByRole('textbox')).toHaveLength(2);
    // mentre si modifica, «Comunica» aspetta che si chiuda la modifica
    expect(screen.getByRole('button', { name: /Comunica i criteri a Giulia/ })).toBeDisabled();
    await user.clear(desc);
    await user.type(desc, 'corto');
    await user.click(within(list).getByRole('button', { name: 'Fatto' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/almeno 10 caratteri/);
    await user.type(desc, ' ma ora abbastanza lungo');
    await user.click(within(list).getByRole('button', { name: 'Fatto' }));
    expect(within(list).queryAllByRole('textbox')).toHaveLength(0);
    expect(within(list).getByText('corto ma ora abbastanza lungo')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Comunica i criteri a Giulia/ }));
    await waitFor(() => expect(screen.getByText(/Criteri comunicati il/)).toBeInTheDocument());
    const e = (await api(U.elena, `/audit/engagements/${AU.engCv}`)).body;
    expect(e.criteria.find((c: Json) => c.key === 'OV-4').description).toBe('corto ma ora abbastanza lungo');
  });

  it('Giulia: nella scheda dell’impiego vede la verifica; Rinaldi decide il rilievo dalla sua pagina', async () => {
    const { user } = renderApp(`/verifiche/rilievi/${AU.findingObs}`, U.rinaldi);
    expect(await screen.findByRole('heading', { level: 1, name: 'Registro modifiche non aggiornato dopo il cambio di versione' })).toBeInTheDocument();
    expect(screen.getByText(/Decidi il rilievo: il termine è passato/, { selector: 'strong' })).toBeInTheDocument();
    const risk = screen.getByRole('radio', { name: /Accettiamo il rischio/ });
    expect(risk).toBeDisabled();
    await user.click(screen.getByRole('radio', { name: /Lo correggiamo/ }));
    await user.type(screen.getByLabelText('Come lo correggete'), 'Aggiorniamo il registro con il cambio di marzo');
    await user.click(screen.getByRole('button', { name: 'Registra la decisione' }));
    expect(await screen.findByText(/Tocca a te: registro modifiche/, { selector: ".sh__actor" })).toBeInTheDocument();
  });

  it('il vertice: niente dettaglio, ma il piano e la decisione sul divario', async () => {
    renderApp('/verifiche', U.roberto);
    expect(await screen.findByRole('heading', { name: 'Piano delle verifiche 2027' })).toBeInTheDocument();
    const list = await screen.findByRole('list', { name: 'Verifiche in corso' });
    expect(within(list).queryByRole('link')).not.toBeInTheDocument();
    expect(db.tasks.get(ATASK.propose)?.detail.assigneeId).toBe(U.elena);
  });
});
