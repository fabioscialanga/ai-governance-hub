import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { db, SYS, U } from '../../mocks/data';
import { AU, auDb } from '../../mocks/audit';
import { incDb } from '../../mocks/incidents';
import { ApiError } from '../../api/client';
import { normalizeEngagement } from '../../api/assurance';
import { auditError } from './assuranceText';

/* audit-0.3.0 (docs/contratto-api-verifiche.md, V.16 e V.5): il frontend e il server finto seguono il backend. */

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function api(user: string, path: string, method = 'GET', body?: unknown) {
  const r = await fetch(`http://localhost/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Demo-User': user },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as Json };
}
const today = () => new Date().toISOString().slice(0, 10);
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const err = (status: number, code: string, details: Json = {}, message = '') => new ApiError(status, code, message, details);
const DECL = { competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna del 1 dicembre 2026', dataAccessDatedAt: '2026-12-01' };
const LINKS = 'Ho lavorato due anni nel reparto che usa il sistema, fino al 2025.';

/** Paolo (Security) entra nella squadra di VER-2026-002 e dichiara altri legami: la verifica torna al passo «Indipendenza». */
async function paoloWithLinks() {
  expect((await api(U.elena, `/audit/engagements/${AU.engCv}/team`, 'POST', { userId: U.paolo })).status).toBe(201);
  const d = await api(U.paolo, `/audit/engagements/${AU.engCv}/independence`, 'POST', { ...DECL, hasOtherLinks: true, otherLinks: LINKS });
  expect(d.status).toBe(200);
  return d.body;
}

describe('audit-0.3.0 · 1. dichiarazione Sì/No e valutazione dei legami', () => {
  it('server finto: «Sì» senza descrizione → 400; «No» con una descrizione → 400; con i legami la dichiarazione è da valutare', async () => {
    expect((await api(U.elena, `/audit/engagements/${AU.engCv}/team`, 'POST', { userId: U.paolo })).status).toBe(201);
    const empty = await api(U.paolo, `/audit/engagements/${AU.engCv}/independence`, 'POST', { ...DECL, hasOtherLinks: true });
    expect(empty.status).toBe(400);
    expect(empty.body.error.details.field).toBe('otherLinks');
    const contra = await api(U.paolo, `/audit/engagements/${AU.engCv}/independence`, 'POST', { ...DECL, hasOtherLinks: false, otherLinks: LINKS });
    expect(contra.body.error.details.field).toBe('otherLinks');
    const okD = await api(U.paolo, `/audit/engagements/${AU.engCv}/independence`, 'POST', { ...DECL, hasOtherLinks: true, otherLinks: LINKS });
    expect(okD.body.declaration).toMatchObject({ outcome: 'to_assess', hasOtherLinks: true });
    // un'attività di valutazione per il CAIO non coinvolto
    const task = [...db.tasks.values()].find((t) => t.detail.category === 'audit_independence_assessment' && t.detail.status === 'open');
    expect(task?.detail.assigneeId).toBe(U.franco);
    const v = (await api(U.franco, `/audit/engagements/${AU.engCv}`)).body;
    expect(v.permissions.canAssessIndependence).toBe(true);
    expect(v.nextStep.primaryAction).toMatchObject({ kind: 'assess_independence', userId: U.paolo });
    const n = normalizeEngagement(v);
    const paolo = n.independence.declarations.find((d) => d.userId === U.paolo)!;
    expect(paolo).toMatchObject({ effectiveOutcome: 'to_assess', hasOtherLinks: true, otherLinks: LINKS });
    expect(paolo.assessors.map((a) => a.id)).toEqual([U.franco]);
    // chi non è squadra né valuta non legge la descrizione: «riservato»
    const giulia = normalizeEngagement((await api(U.giulia, `/audit/engagements/${AU.engCv}`)).body);
    expect(giulia.independence.declarations.find((d) => d.userId === U.paolo)?.otherLinks).toBeNull();
  });

  it('ammettere: motivazione ≥30 e salvaguardie; chi non valuta → 403 SoD-AUD-1; la valutazione non si riscrive', async () => {
    await paoloWithLinks();
    const path = `/audit/engagements/${AU.engCv}/independence/${U.paolo}/assessment`;
    const lead = await api(U.elena, path, 'POST', { decision: 'admit', rationale: 'x'.repeat(40), safeguards: 'Secondo esame dei criteri' });
    expect(lead.status).toBe(403);
    expect(lead.body.error.details.rule).toBe('SoD-AUD-1');
    expect((await api(U.franco, path, 'POST', { decision: 'admit', rationale: 'Troppo breve', safeguards: 'Secondo esame' })).body.error.details.field).toBe('rationale');
    expect((await api(U.franco, path, 'POST', { decision: 'admit', rationale: 'Il legame è finito da oltre un anno e non riguarda chi decide.' })).body.error.details.field).toBe('safeguards');
    const ok = await api(U.franco, path, 'POST', { decision: 'admit', rationale: 'Il legame è finito da oltre un anno e non riguarda chi decide.', safeguards: 'Elena riesamina i criteri sulla selezione' });
    expect(ok.status).toBe(200);
    expect(ok.body.engagement.independence.assessments).toHaveLength(1);
    const again = await api(U.franco, path, 'POST', { decision: 'exclude', rationale: 'Ci ho ripensato, meglio escluderlo.' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_ASSESSED');
    expect(auditError(err(409, 'ALREADY_ASSESSED'))).toMatch(/valutat/);
    expect(auditError(err(403, 'SEGREGATION_OF_DUTIES', { rule: 'SoD-AUD-1' }))).toMatch(/Non puoi farlo tu/);
  });

  it('escludere chi conduce, senza un altro auditor indipendente, sospende la verifica (audit-0.5.0); annullarla è una decisione del CAIO con il motivo', async () => {
    // un coinvolgimento proposto dal CAIO e confermato dal vertice (audit-0.4.0) rende Elena non indipendente
    expect((await api(U.elena, `/audit/engagements/${AU.engCv}/team`, 'POST', { userId: U.paolo })).status).toBe(201);
    const inv = await api(U.franco, '/audit/involvements', 'POST', { systemId: SYS.selezioneCv, userId: U.elena, kind: 'approver', label: 'ha approvato la valutazione del rischio', occurredOn: plus(today(), -10) });
    expect(inv.status).toBe(201);
    expect(inv.body).toMatchObject({ status: 'proposed', affectedEngagements: [] });
    const conf = await api(U.roberto, `/audit/involvements/${inv.body.id}/confirm`, 'POST', { rationale: 'Risulta dal verbale di approvazione.' });
    expect(conf.status).toBe(200);
    expect(conf.body.affectedEngagements).toContain('VER-2026-002');
    const r = await api(U.elena, `/audit/engagements/${AU.engCv}/independence/${U.elena}/assessment`, 'POST', { decision: 'exclude', rationale: 'Ho approvato la valutazione del rischio di questo impiego.' });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('suspended');
    expect(auDb.engagements.get(AU.engCv)!.status).toBe('suspended');
    const v = (await api(U.franco, `/audit/engagements/${AU.engCv}`)).body;
    expect(v.nextStep.primaryAction).toMatchObject({ kind: 'cancel_engagement' });
    const c = await api(U.franco, `/audit/engagements/${AU.engCv}/cancel`, 'POST', { rationale: 'Nessun auditor indipendente disponibile fino al 2027.' });
    expect(c.status).toBe(200);
    renderApp(`/verifiche/incarichi/${AU.engCv}`, U.franco);
    expect((await screen.findAllByText('Annullata')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Nessun auditor indipendente disponibile fino al 2027/).length).toBeGreaterThan(0);
  });

  it('pagina: il CAIO legge «Tocca a te valutare», apre la valutazione e ammette; il lead vede «In attesa che…»', async () => {
    await paoloWithLinks();
    const { user } = renderApp(`/verifiche/incarichi/${AU.engCv}`, U.franco);
    expect(await screen.findByText(/Tocca a te: valutare i legami dichiarati da Paolo/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Valuta i legami di Paolo/ }));
    const dlg = await screen.findByRole('dialog', { name: /Valuta i legami dichiarati da Paolo/ });
    expect(dlg).toHaveTextContent(LINKS);
    await user.click(within(dlg).getByLabelText(/Ammetti con salvaguardie/));
    await user.type(within(dlg).getByLabelText('Perché lo ammetti'), 'Il legame è finito da oltre un anno e non riguarda chi decide.');
    await user.type(within(dlg).getByLabelText('Salvaguardie'), 'Elena riesamina i criteri sulla selezione');
    await user.click(within(dlg).getByRole('button', { name: /Ammetti/ }));
    expect(await screen.findByText(/Valutazioni dei legami/)).toBeInTheDocument();
    expect(auDb.engagements.get(AU.engCv)!.declarations.find((d) => d.userId === U.paolo)!.assessment?.decision).toBe('admitted');
  });

  it('se il CAIO ha fatto parte della verifica, valuta il vertice: il board vede la verifica e l’attività', async () => {
    auDb.engagements.get(AU.engCv)!.excludedIds = [U.franco];
    await paoloWithLinks();
    const task = [...db.tasks.values()].find((t) => t.detail.category === 'audit_independence_assessment' && t.detail.status === 'open');
    expect(task?.detail.assigneeId).toBe(U.roberto);
    const v = await api(U.roberto, `/audit/engagements/${AU.engCv}`);
    expect(v.status).toBe(200);
    expect(v.body.permissions.canAssessIndependence).toBe(true);
    // l'attività si completa dalla verifica, non con «completa»
    const c = await api(U.roberto, `/tasks/${task!.detail.id}/complete`, 'POST', {});
    expect(c.status).toBe(409);
    expect(c.body.error.code).toBe('COMPLETE_FROM_OBJECT');
  });
});

describe('audit-0.3.0 · 2. Coinvolgimenti registrati (con le regole di audit-0.4.0)', () => {
  it('server finto: la revoca è una richiesta (202) a due persone; non si revoca un coinvolgimento proprio né due volte', async () => {
    const list = await api(U.franco, '/audit/involvements');
    expect(list.body.length).toBeGreaterThanOrEqual(2);
    // audit-0.4.0: gli altri ruoli ricevono 200 con ciò che li riguarda (Giulia: niente)
    const g = await api(U.giulia, '/audit/involvements');
    expect(g.status).toBe(200);
    expect(g.body).toEqual([]);
    const mine = list.body.find((x: Json) => x.userId === U.laura);
    expect((await api(U.laura, `/audit/involvements/${mine.id}/revoke`, 'POST', { rationale: 'Il parere non riguardava questo impiego.' })).body.error.details.rule).toBe('SoD-AUD-1');
    expect((await api(U.franco, `/audit/involvements/${mine.id}/revoke`, 'POST', { rationale: 'corto' })).body.error.details.field).toBe('rationale');
    const req = await api(U.franco, `/audit/involvements/${mine.id}/revoke`, 'POST', { rationale: 'Il parere non riguardava questo impiego.' });
    expect(req.status).toBe(202);
    expect(req.body).toMatchObject({ revokedAt: null, revocationRequested: true });
    const twice = await api(U.franco, `/audit/involvements/${mine.id}/revoke`, 'POST', { rationale: 'Il parere non riguardava questo impiego.' });
    expect(twice.body.error.code).toBe('REVOCATION_PENDING');
    expect((await api(U.roberto, `/audit/involvements/${mine.id}/confirm`, 'POST', { rationale: 'Il verbale lo conferma.' })).status).toBe(200);
    const again = await api(U.franco, `/audit/involvements/${mine.id}/revoke`, 'POST', { rationale: 'Il parere non riguardava questo impiego.' });
    expect(again.body.error.code).toBe('ALREADY_REVOKED');
  });

  it('pagina: «In vigore», azioni di dichiarazione e di proposta per CAIO e Compliance', async () => {
    renderApp('/verifiche/coinvolgimenti', U.franco);
    expect(await screen.findByRole('heading', { name: /Coinvolgimenti con gli impieghi/ })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'In vigore' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Proponi il coinvolgimento di un’altra persona/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Dichiara un tuo coinvolgimento/ })).toBeInTheDocument();
  });

  it('dalla panoramica le funzioni che lo leggono trovano il collegamento', async () => {
    renderApp('/verifiche', U.franco);
    expect(await screen.findByRole('link', { name: /Coinvolgimenti registrati/ })).toHaveAttribute('href', '/verifiche/coinvolgimenti');
  });
});

describe('audit-0.3.0 · 4. criteri di legge trattenuti; testo doppio → 400', () => {
  it('server finto: togliere un criterio di legge non lo toglie (retainedLegalKeys); due criteri uguali → 400', async () => {
    const e = auDb.engagements.get(AU.engCv)!;
    const legal = e.criteria.filter((c) => c.legal);
    const own = e.criteria.filter((c) => !c.legal).map((c) => ({ key: c.key, description: c.description, expectedEvidence: c.expectedEvidence }));
    if (legal.length) {
      const r = await api(U.elena, `/audit/engagements/${AU.engCv}/criteria`, 'PUT', { criteria: own.length ? own : [{ description: 'Le istruzioni d’uso sono aggiornate', expectedEvidence: 'Istruzioni' }] });
      expect(r.status).toBe(200);
      expect(r.body.retainedLegalKeys).toEqual(legal.map((c) => c.key));
    }
    const dup = await api(U.elena, `/audit/engagements/${AU.engCv}/criteria`, 'PUT', { criteria: [{ description: 'Criterio ripetuto uguale', expectedEvidence: 'Prova' }, { description: 'Criterio ripetuto uguale', expectedEvidence: 'Prova' }] });
    expect(dup.status).toBe(400);
  });
});

describe('audit-0.3.0 · 5. chi accetta il rischio (SoD-AUD-4)', () => {
  it('il CAIO che ha fatto parte della verifica non accetta: 403 con chi può farlo (il board); il messaggio lo nomina', async () => {
    auDb.engagements.get(AU.engAnalisi)!.excludedIds = [U.franco];
    const f = (await api(U.franco, `/audit/findings/${AU.findingObs}`)).body;
    expect(f.permissions.canAcceptRisk).toBe(false);
    expect(f.riskAcceptors.map((x: Json) => x.id)).toEqual([U.roberto]);
    const r = await api(U.franco, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'risk_acceptance', until: plus(today(), 30), rationale: 'Accettiamo il rischio fino al cambio del fornitore.' });
    expect(r.status).toBe(403);
    expect(r.body.error.details).toMatchObject({ rule: 'SoD-AUD-4', acceptors: [{ id: U.roberto }] });
    expect(auditError(err(403, 'SEGREGATION_OF_DUTIES', r.body.error.details))).toMatch(/Roberto/);
    // il board decide: vede il rilievo e accetta
    const board = await api(U.roberto, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'risk_acceptance', until: plus(today(), 30), rationale: 'Accettiamo il rischio fino al cambio del fornitore.' });
    expect(board.status).toBe(200);
  });

  it('senza nessuno ammesso → 409 RISK_ACCEPTANCE_UNAVAILABLE con un messaggio che indica le strade rimaste', () => {
    expect(auditError(err(409, 'RISK_ACCEPTANCE_UNAVAILABLE'))).toMatch(/correzione|non pertinenza/);
  });

  it('il board trova «Rilievi su cui decidi tu» nella panoramica', async () => {
    auDb.engagements.get(AU.engAnalisi)!.excludedIds = [U.franco];
    renderApp('/verifiche', U.roberto);
    expect(await screen.findByText(/Rilievi su cui decidi tu/)).toBeInTheDocument();
  });
});

describe('audit-0.3.0 · 6. esito ricorrente: la stessa azione si riapre e serve una prova nuova', () => {
  it('server finto: ricorrente → reopened, rilievo «ricorrente»; ridichiarare senza prova nuova → 409 PROOF_REQUIRED', async () => {
    expect((await api(U.rinaldi, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'action', ownerId: U.giulia, dueDate: plus(today(), 20), rationale: 'Aggiorniamo il registro delle modifiche' })).status).toBe(200);
    const a = incDb.actions.get(AU.findingObs)!;
    a.proofs.push({ documentId: 'p-1', filename: 'registro.xlsx', sha256: 'c'.repeat(64), mimeType: 'text/plain', sizeBytes: 10, uploadedBy: U.giulia, uploadedAt: new Date(Date.now() - 60_000).toISOString(), note: null });
    expect((await api(U.giulia, `/actions/${a.id}/declare-done`, 'POST', { rationale: 'Registro aggiornato con il cambio di marzo.' })).status).toBe(200);
    const v = await api(U.elena, `/actions/${a.id}/verify`, 'POST', { outcome: 'recurrent', rationale: 'Il registro manca ancora il cambio di novembre.' });
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ reopened: true, newActionId: a.id });
    expect(a.status).toBe('open');
    expect(auDb.findings.get(AU.findingObs)!.recurrent).toBe(true);
    const again = await api(U.giulia, `/actions/${a.id}/declare-done`, 'POST', { rationale: 'Registro aggiornato di nuovo.' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('PROOF_REQUIRED');
    expect(again.body.error.message).toMatch(/allega una prova nuova/);
    a.proofs.push({ documentId: 'p-2', filename: 'registro-2.xlsx', sha256: 'd'.repeat(64), mimeType: 'text/plain', sizeBytes: 10, uploadedBy: U.giulia, uploadedAt: new Date(Date.now() + 1000).toISOString(), note: null });
    expect((await api(U.giulia, `/actions/${a.id}/declare-done`, 'POST', { rationale: 'Registro aggiornato di nuovo.' })).status).toBe(200);
  });

  it('pagina dell’azione: chi la esegue legge «Il problema si è ripresentato: va rifatto»', async () => {
    expect((await api(U.rinaldi, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'action', ownerId: U.giulia, dueDate: plus(today(), 20), rationale: 'Aggiorniamo il registro delle modifiche' })).status).toBe(200);
    const a = incDb.actions.get(AU.findingObs)!;
    a.proofs.push({ documentId: 'p-1', filename: 'registro.xlsx', sha256: 'c'.repeat(64), mimeType: 'text/plain', sizeBytes: 10, uploadedBy: U.giulia, uploadedAt: new Date(Date.now() - 60_000).toISOString(), note: null });
    await api(U.giulia, `/actions/${a.id}/declare-done`, 'POST', { rationale: 'Registro aggiornato con il cambio di marzo.' });
    await api(U.elena, `/actions/${a.id}/verify`, 'POST', { outcome: 'recurrent', rationale: 'Il registro manca ancora il cambio di novembre.' });
    renderApp(`/azioni/${a.id}`, U.giulia);
    expect(await screen.findByText(/Tocca a te: rifare l’intervento, il problema si è ripresentato/)).toBeInTheDocument();
  });
});

describe('audit-0.3.0 · 7. regole delle azioni', () => {
  it('il CAIO responsabile dell’azione non accetta il rischio: niente comando e 403 dal server', async () => {
    const a = [...incDb.actions.values()].find((x) => x.status === 'open' && x.originType !== 'audit_finding' && !x.isLegalBreach)!;
    a.ownerId = U.franco;
    const v = (await api(U.franco, `/actions/${a.id}`)).body;
    expect(v.allowedActions).not.toContain('accept_risk');
    const r = await api(U.franco, `/actions/${a.id}/accept-risk`, 'POST', { rationale: 'Accettiamo il rischio per ora.', until: plus(today(), 30) });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('SEGREGATION_OF_DUTIES');
  });

  it('accettazione del rischio: un ruolo diverso dal CAIO → 403 prima di tutto; da domani, al più 12 mesi', async () => {
    const a = [...incDb.actions.values()].find((x) => x.status === 'open' && x.originType !== 'audit_finding' && !x.isLegalBreach && x.ownerId !== U.franco)!;
    expect((await api(U.laura, `/actions/nessuna/accept-risk`, 'POST', { rationale: 'Accettiamo il rischio per ora.', until: plus(today(), 30) })).status).toBe(403);
    const oggi = await api(U.franco, `/actions/${a.id}/accept-risk`, 'POST', { rationale: 'Accettiamo il rischio per ora.', until: today() });
    expect(oggi.status).toBe(400);
    expect(oggi.body.error.details.field).toBe('until');
  });

  it('chi ha fatto parte della verifica non esegue la correzione: ownerId → 400 e il messaggio lo dice', async () => {
    auDb.engagements.get(AU.engAnalisi)!.excludedIds = [U.paolo];
    const r = await api(U.rinaldi, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'action', ownerId: U.paolo, dueDate: plus(today(), 10), rationale: 'Aggiorniamo il registro delle modifiche' });
    expect(r.status).toBe(400);
    expect(r.body.error.details.field).toBe('ownerId');
    expect(auditError(err(400, 'VALIDATION_ERROR', { field: 'ownerId' }, r.body.error.message))).toMatch(/fatto parte della verifica/);
  });
});

describe('audit-0.3.0 · 8. perimetro del piano', () => {
  it('un impiego entrato dopo la generazione: avviso, «Aggiorna il perimetro», aggiunto in coda', async () => {
    const p = auDb.plans.get(AU.plan2027)!;
    const removed = p.items.pop()!;
    const v = (await api(U.elena, `/audit/plans/${AU.plan2027}`)).body;
    expect(v.missingFromPerimeter.map((x: Json) => x.id ?? x.systemId ?? x)).toHaveLength(1);
    expect(v.permissions.canRefreshPerimeter).toBe(true);
    const { user } = renderApp(`/verifiche/piano/${AU.plan2027}`, U.elena);
    expect(await screen.findByText(/sono entrati in esercizio dopo la generazione del piano|è entrato in esercizio dopo la generazione del piano/)).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Aggiorna il perimetro' })[0]);
    expect(await screen.findByText(/aggiunt/i)).toBeInTheDocument();
    expect(p.items.some((i) => i.systemId === removed.systemId)).toBe(true);
    const again = await api(U.giulia, `/audit/plans/${AU.plan2027}/perimeter/refresh`, 'POST', {});
    expect([403, 404]).toContain(again.status);
  });
});

describe('audit-0.3.0 · 9–10. limiti del perimetro, conflitti e origine unica', () => {
  it('POST engagements con due origini → 400 sul campo in più', async () => {
    const r = await api(U.elena, '/audit/engagements', 'POST', { planItemId: auDb.plans.get(AU.plan2027)!.items[0].id, systemId: SYS.smarthub, windowFrom: plus(today(), 1), windowTo: plus(today(), 10) });
    expect(r.status).toBe(400);
    expect(r.body.error.details.field).toBe('systemId');
  });

  it('un 409 di concorrenza dice che i dati sono stati ricaricati', () => {
    expect(auditError(err(409, 'CONFLICT'))).toMatch(/ricaricat/i);
    expect(auditError(err(409, 'PLAN_NOT_DRAFT'))).toMatch(/bozza/);
    expect(auditError(err(409, 'REPORT_ISSUED'))).toMatch(/rapporto/i);
  });

  it('i criteri di legge «non valutabili» compaiono come limiti del perimetro', async () => {
    const e = auDb.engagements.get(AU.engCv)!;
    const legal = e.criteria.find((c) => c.legal);
    if (!legal) return;
    e.outcomes[legal.key] = { outcome: 'not_assessable', evidenceDocumentIds: [], note: 'Registri del fornitore non disponibili', at: new Date().toISOString(), by: U.elena };
    const v = normalizeEngagement((await api(U.elena, `/audit/engagements/${AU.engCv}`)).body);
    expect(v.scopeLimitations.map((x) => x.key)).toEqual([legal.key]);
  });
});
