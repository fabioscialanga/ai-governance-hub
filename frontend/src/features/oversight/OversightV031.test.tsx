import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { db, U } from '../../mocks/data';
import { AU, auDb } from '../../mocks/audit';
import { OTASK, ovDb, PT } from '../../mocks/oversight';
import { normalizeBoardFallbacks, normalizeDashboardBoardFallback } from '../../api/oversight';
import { romeToday } from './oversightText';

/* sorv-0.3.1 (docs/contratto-api-sorveglianza.md, S.13): chi verifica non riceve incarichi (T-192) e approvazioni
 * del vertice di riserva negli aggregati (T-195: GET /oversight/board-fallbacks, I-SOR-5, dashboard). */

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
const ASSIGN = (userId: string) => ({ userId, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Legge le candidature in fondo', validFrom: romeToday(), qualificationRequired: false });

/** DP-011-02 progettato anche dal CAIO e approvato dal vertice: un'approvazione di riserva «caio_designed». */
async function cv02ApprovedByBoard() {
  await api(U.giulia, `/decision-points/${PT.cv02}`, 'PATCH', { category: 'B', categoryRationale: 'Confermata la proposta: l’ordine incide su chi viene letto.' });
  expect((await api(U.giulia, `/tasks/${OTASK.cv02Identify}/complete`, 'POST', {})).status).toBe(200);
  await api(U.giulia, `/decision-points/${PT.cv02}/assignments`, 'POST', ASSIGN(U.davide));
  const design = (await api(U.giulia, `/decision-points/${PT.cv02}`)).body.nextStep.primaryAction.taskId;
  await api(U.franco, `/decision-points/${PT.cv02}/design`, 'PUT', DESIGN);
  expect((await api(U.giulia, `/tasks/${design}/complete`, 'POST', {})).status).toBe(200);
  const assess = (await api(U.laura, `/decision-points/${PT.cv02}`)).body.nextStep.primaryAction.taskId;
  await api(U.laura, `/decision-points/${PT.cv02}/assessment`, 'PUT', ASSESS);
  expect((await api(U.laura, `/tasks/${assess}/complete`, 'POST', {})).status).toBe(200);
  const t = [...db.tasks.values()].find((x) => x.detail.decisionPointId === PT.cv02 && x.detail.category === 'oversight_approval' && x.detail.status === 'open')!;
  expect(t.detail.assigneeId).toBe(U.roberto);
  expect((await api(U.roberto, `/tasks/${t.detail.id}/decision`, 'POST', { action: 'approve', rationale: 'Il controllo è proporzionato al rischio.' })).status).toBe(200);
}

describe('sorv-0.3.1 · T-192 chi verifica non riceve incarichi', () => {
  it('un auditor come revisore → 400 AUDITOR_NOT_ASSIGNABLE (SoD-AUD-6), con il testo accanto al campo «Persona»', async () => {
    const r = await api(U.giulia, `/decision-points/${PT.cv01}/assignments`, 'POST', ASSIGN(U.elena));
    expect(r.status).toBe(400);
    expect(r.body.error).toMatchObject({ code: 'AUDITOR_NOT_ASSIGNABLE', details: { field: 'userId', userId: U.elena, rule: 'SoD-AUD-6' } });
  });

  it('chi è nella squadra di una verifica aperta sull’impiego → 409 AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE (SoD-AUD-7), anche come titolare della sospensione', async () => {
    const e = auDb.engagements.get(AU.engCv)!;
    e.teamIds.push(U.paolo);
    const r = await api(U.giulia, `/decision-points/${PT.cv01}/assignments`, 'POST', ASSIGN(U.paolo));
    expect(r.status).toBe(409);
    expect(r.body.error).toMatchObject({ code: 'AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE', details: { field: 'userId', engagementCode: e.code, planned: false, rule: 'SoD-AUD-7' } });
    // titolare della sospensione: solo se cambia
    const p = ovDb.points.get(PT.cv02)!;
    p.step = 'design';
    const h = await api(U.giulia, `/decision-points/${PT.cv02}/design`, 'PUT', { ...DESIGN, suspensionHolderId: U.paolo });
    expect(h.status).toBe(409);
    expect(h.body.error.details.field).toBe('suspensionHolderId');
  });

  it('la pagina del punto mostra l’errore accanto al campo «Persona», con che cosa fare', async () => {
    const { user } = renderApp(`/sorveglianza/punti/${PT.cv01}`, U.giulia);
    await user.click(await screen.findByRole('button', { name: 'Assegna una persona' }));
    const form = screen.getByRole('form', { name: 'Assegna una persona' });
    const who = within(form).getByLabelText('Persona');
    await user.selectOptions(who, U.elena);
    await user.click(within(form).getByRole('button', { name: 'Assegna' }));
    expect(await within(form).findByText(/chi verifica non riceve incarichi operativi/)).toBeInTheDocument();
  });
});

describe('sorv-0.3.1 · T-195 approvazioni del vertice di riserva', () => {
  it('GET /oversight/board-fallbacks: casi con il perché; I-SOR-5 e il campo della dashboard', async () => {
    await cv02ApprovedByBoard();
    const r = await api(U.franco, '/oversight/board-fallbacks');
    expect(r.status).toBe(200);
    const b = normalizeBoardFallbacks(r.body);
    expect(b.byBoard).toBe(1);
    expect(b.caioDesigned).toBe(1);
    expect(b.approvals).toBeGreaterThanOrEqual(2);
    expect(b.share).toBeCloseTo(1 / b.approvals, 2);
    expect(b.cases[0]).toMatchObject({ decisionPointId: PT.cv02, reason: 'caio_designed', approvedByName: 'Roberto Lombardi' });
    expect((await api(U.giulia, '/oversight/board-fallbacks')).status).toBe(403);
    const o = (await api(U.franco, '/oversight')).body;
    const i5 = o.indicators.find((i: Json) => i.code === 'I-SOR-5');
    expect(i5).toMatchObject({ numerator: 1, denominator: b.approvals });
    const dash = normalizeDashboardBoardFallback((await api(U.franco, '/dashboard')).body.oversight.boardFallback);
    expect(dash).toMatchObject({ caioDesigned: 1, byBoard: 1 });
    expect(normalizeDashboardBoardFallback(undefined)).toBeNull();
  });

  it('la pagina della sorveglianza lo dice al CAIO, in parole, con il collegamento al punto', async () => {
    await cv02ApprovedByBoard();
    renderApp('/sorveglianza', U.franco);
    expect(await screen.findByText(/Approvati dal vertice al posto del CAIO/)).toBeInTheDocument();
    expect(screen.getByText(/perché il CAIO aveva progettato il controllo/)).toBeInTheDocument();
  });
});
