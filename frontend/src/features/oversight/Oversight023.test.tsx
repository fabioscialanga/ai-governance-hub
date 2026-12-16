import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { db, inactiveUsers, SYS, U } from '../../mocks/data';
import { OTASK, ovDb, PT, recomputeApprover } from '../../mocks/oversight';
import { AU } from '../../mocks/audit';
import { incDb } from '../../mocks/incidents';
import { romeToday } from './oversightText';

/* sorv-0.2.3 (docs/contratto-api-sorveglianza.md, S.13): le uscite reali quando manca chi approva; il nuovo giro di progettazione. */

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function api(user: string, path: string, method = 'GET', body?: unknown) {
  const r = await fetch(`http://localhost/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Demo-User': user },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as Json };
}
const NOTE = 'Riscontro verificato sui documenti e con un colloquio con i selezionatori del reparto.';
const ASSESS = { competence: { result: 'satisfied', note: NOTE }, authority: { result: 'satisfied', note: NOTE }, timeAndLoad: { result: 'satisfied', note: NOTE }, traceability: { result: 'satisfied', note: NOTE } };
const DESIGN = { controlModel: 'in_the_loop', doubleValidation: false, suspensionHolderId: U.giulia, technicalDisableAvailable: 'yes', minReviewSeconds: { ordinary: 30 }, minReviewSource: 'Prova su 30 casi', knownErrorRate: 0.05, knownErrorSource: 'Scheda del fornitore' };

/**
 * DP-011-02 in approvazione senza persona ammessa (come in sorv-0.2.2): Franco e Giulia progettano, Laura verifica.
 * sorv-0.3.0 (T-190): il vertice è l'approvatore di riserva; per avere il custode serve un vertice non attivo.
 */
async function cv02WithoutApprover(category = 'B'): Promise<string> {
  inactiveUsers.add(U.roberto);
  await api(U.giulia, `/decision-points/${PT.cv02}`, 'PATCH', { category, categoryRationale: 'Confermata la proposta: l’ordine incide su chi viene letto.' });
  expect((await api(U.giulia, `/tasks/${OTASK.cv02Identify}/complete`, 'POST', {})).status).toBe(200);
  await api(U.giulia, `/decision-points/${PT.cv02}/assignments`, 'POST', { userId: U.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Legge le candidature in fondo', validFrom: romeToday(), qualificationRequired: false });
  const design = (await api(U.giulia, `/decision-points/${PT.cv02}`)).body.nextStep.primaryAction.taskId;
  await api(U.franco, `/decision-points/${PT.cv02}/design`, 'PUT', DESIGN);
  await api(U.giulia, `/decision-points/${PT.cv02}/design`, 'PUT', DESIGN);
  expect((await api(U.giulia, `/tasks/${design}/complete`, 'POST', {})).status).toBe(200);
  const assess = (await api(U.laura, `/decision-points/${PT.cv02}`)).body.nextStep.primaryAction.taskId;
  await api(U.laura, `/decision-points/${PT.cv02}/assessment`, 'PUT', ASSESS);
  expect((await api(U.laura, `/tasks/${assess}/complete`, 'POST', {})).status).toBe(200);
  return [...db.tasks.values()].find((t) => t.detail.decisionPointId === PT.cv02 && t.detail.category === 'oversight_approval' && t.detail.status === 'open')!.detail.id;
}

/** Rende Franco responsabile dell'impiego e ricalcola: la nota del custode diventa quella del «responsabile». */
function makeFrancoOwner(taskId: string) {
  const sys = db.systems.get(SYS.selezioneCv)!;
  sys.listItem.ownerId = U.franco;
  const t = db.tasks.get(taskId)!.detail;
  t.facts = (t.facts ?? []).filter((f: Json) => f.raw !== 'approver_missing');
  t.assigneeId = U.laura; // un assegnatario non più ammesso
  recomputeApprover(ovDb.points.get(PT.cv02)!);
}

describe('sorv-0.3.0 · testi del custode e nuovo giro (T-181, T-190)', () => {
  it('la nota dice l’uscita reale: il rimando non libera chi ha lavorato al controllo, serve una persona ammessa', async () => {
    const taskId = await cv02WithoutApprover();
    const t = (await api(U.franco, `/tasks/${taskId}`)).body;
    expect(t.note).toMatch(/^Manca chi approva.*nessun membro del vertice è ammesso\. Puoi solo rimandare alla progettazione: chi ha già progettato o verificato resta escluso anche nel giro nuovo/);
  });

  it('il rimando del custode apre un nuovo giro senza azzerare chi ha lavorato: resta escluso dall’approvazione', async () => {
    const taskId = await cv02WithoutApprover();
    const before = ovDb.points.get(PT.cv02)!.designRound ?? 0;
    expect((await api(U.franco, `/tasks/${taskId}/decision`, 'POST', { action: 'request_integration', rationale: 'Il progetto va rifatto da una persona che non l’ha visto.' })).status).toBe(200);
    const p = ovDb.points.get(PT.cv02)!;
    expect(p.step).toBe('design');
    expect(p.designRound).toBe(before + 1);
    // sorv-0.3.0: i contributori NON si azzerano (chi ha progettato o verificato non approva mai)
    expect(p.contributors.designers).toEqual(expect.arrayContaining([U.franco, U.giulia]));
    expect(p.contributors.assessors).toContain(U.laura);
    expect(p.history.some((h: Json) => /Rimandato alla progettazione dal custode: giro \d+\. Chi ha già progettato o verificato questa versione resta escluso dall’approvazione/.test(h.summary))).toBe(true);
  });

  it('CAIO custode e responsabile, categoria A/D: «Rimanda» resta (come il server) e la scheda dice le uscite vere', async () => {
    const taskId = await cv02WithoutApprover('A');
    makeFrancoOwner(taskId);
    const t = (await api(U.franco, `/tasks/${taskId}`)).body;
    expect(t.note).toMatch(/Il CAIO è responsabile dell’impiego e non può approvare.*affida l’impiego a un altro responsabile/);
    expect(t.allowedActions).toEqual(['request_integration']);
    const v = (await api(U.franco, `/decision-points/${PT.cv02}`)).body;
    expect(v.nextStep.primaryAction).toMatchObject({ kind: 'open_decision', label: 'Rimanda alla progettazione' });
    expect(v.nextStep.sentence).toMatch(/sei responsabile dell’impiego e non puoi approvarlo/);

    renderApp(`/sorveglianza/punti/${PT.cv02}`, U.franco);
    expect(await screen.findByText(/Affida l’impiego a un altro responsabile/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'scheda dell’impiego' })).toHaveAttribute('href', `/sistemi/${SYS.selezioneCv}`);
    expect(screen.getByRole('button', { name: 'Ricontrolla chi può approvare' })).toHaveClass('btn--primary');
  });

  it('in «Le mie attività» il CAIO responsabile legge le uscite vere: aggiungere chi approva, affidare l’impiego; «Rimanda» non lo libera', async () => {
    const taskId = await cv02WithoutApprover('A');
    makeFrancoOwner(taskId);
    renderApp(`/attivita/${taskId}`, U.franco);
    expect(await screen.findByText(/tu sei responsabile dell’impiego: fai aggiungere una persona che può approvare/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Approva/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ricontrolla chi può approvare' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'apri la scheda' })).toHaveAttribute('href', `/sistemi/${SYS.selezioneCv}`);
  });
});

describe('audit-0.3.0 · 7. registro azioni: verifica del rilievo a presidio spento; accettazione del rischio', () => {
  it('a presidio «Verifiche indipendenti» spento la verifica che chiude il rilievo non si offre e il server risponde 409 MODULE_INACTIVE', async () => {
    expect((await api(U.rinaldi, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'action', ownerId: U.giulia, dueDate: new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10), rationale: 'Aggiorniamo il registro delle modifiche' })).status).toBe(200);
    const a = incDb.actions.get(AU.findingObs)!;
    a.proofs.push({ documentId: 'p-1', filename: 'registro.xlsx', sha256: 'c'.repeat(64), mimeType: 'text/plain', sizeBytes: 10, uploadedBy: U.giulia, uploadedAt: new Date().toISOString(), note: null });
    expect((await api(U.giulia, `/actions/${a.id}/declare-done`, 'POST', { rationale: 'Registro aggiornato con il cambio di marzo.' })).status).toBe(200);
    expect((await api(U.elena, `/actions/${a.id}`)).body.allowedActions).toContain('verify');
    const mod = db.tenants[a.tenantId].modules.find((m: Json) => m.key === 'assurance');
    mod.active = false;
    try {
      expect((await api(U.elena, `/actions/${a.id}`)).body.allowedActions).not.toContain('verify');
      const r = await api(U.elena, `/actions/${a.id}/verify`, 'POST', { outcome: 'effective', rationale: 'Il registro è aggiornato con tutti i cambi.' });
      expect(r.status).toBe(409);
      expect(r.body.error).toMatchObject({ code: 'MODULE_INACTIVE', details: { module: 'assurance' } });
    } finally {
      mod.active = true;
    }
  });
});
