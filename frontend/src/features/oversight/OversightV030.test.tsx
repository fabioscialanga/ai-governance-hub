import { describe, expect, it } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { db, INACTIVE_FACT, onUserDisabled, U } from '../../mocks/data';
import { OTASK, ovDb, PT } from '../../mocks/oversight';
import { romeToday } from './oversightText';

/* sorv-0.3.0 (docs/contratto-api-sorveglianza.md, S.13): vertice come approvatore di riserva (T-190) e disattivazione (T-191). */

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

/** DP-011-02 fino all'approvazione, con CAIO (Franco) e Compliance (Laura) che ci hanno lavorato: approva il vertice. */
async function cv02ToBoardApproval() {
  await api(U.giulia, `/decision-points/${PT.cv02}`, 'PATCH', { category: 'B', categoryRationale: 'Confermata la proposta: l’ordine incide su chi viene letto.' });
  expect((await api(U.giulia, `/tasks/${OTASK.cv02Identify}/complete`, 'POST', {})).status).toBe(200);
  await api(U.giulia, `/decision-points/${PT.cv02}/assignments`, 'POST', { userId: U.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Legge le candidature in fondo', validFrom: romeToday(), qualificationRequired: false });
  const design = (await api(U.giulia, `/decision-points/${PT.cv02}`)).body.nextStep.primaryAction.taskId;
  await api(U.franco, `/decision-points/${PT.cv02}/design`, 'PUT', DESIGN);
  await api(U.giulia, `/decision-points/${PT.cv02}/design`, 'PUT', DESIGN);
  expect((await api(U.giulia, `/tasks/${design}/complete`, 'POST', {})).status).toBe(200);
  const assess = (await api(U.laura, `/decision-points/${PT.cv02}`)).body.nextStep.primaryAction.taskId;
  await api(U.laura, `/decision-points/${PT.cv02}/assessment`, 'PUT', ASSESS);
  expect((await api(U.laura, `/tasks/${assess}/complete`, 'POST', {})).status).toBe(200);
  return [...db.tasks.values()].find((t) => t.detail.decisionPointId === PT.cv02 && t.detail.category === 'oversight_approval' && t.detail.status === 'open')!;
}

describe('sorv-0.3.0 · T-190 il vertice come approvatore di riserva', () => {
  it('server finto: l’attività va al vertice con il fatto «board_fallback»; il riepilogo si apre a lui, a chi vede il punto, non agli altri del vertice', async () => {
    const t = await cv02ToBoardApproval();
    expect(t.detail.assigneeId).toBe(U.roberto);
    expect(t.detail.facts.some((f: Json) => f.raw === 'board_fallback')).toBe(true);
    const brief = await api(U.roberto, `/decision-points/${PT.cv02}/approval-brief`);
    expect(brief.status).toBe(200);
    expect(brief.body.approval).toMatchObject({ taskId: t.detail.id, mode: 'board', assigneeName: 'Roberto Lombardi' });
    expect(brief.body.approval.sentence).toMatch(/^Approva il vertice perché/);
    expect(brief.body.contributors.designers).toEqual(expect.arrayContaining(['Franco Serra', 'Giulia Moretti']));
    expect(brief.body.contributors.assessors).toEqual(['Laura Conti']);
    // il riepilogo non porta documenti: solo se una prova c'è
    expect(JSON.stringify(brief.body)).not.toContain('evidenceDocumentId":"');
    expect((await api(U.franco, `/decision-points/${PT.cv02}/approval-brief`)).status).toBe(200);
    // su un punto dove non deve approvare, il vertice riceve 403
    expect((await api(U.roberto, `/decision-points/${PT.cv01}/approval-brief`)).status).toBe(403);
  });

  it('dall’attività il vertice apre il riepilogo, legge perché tocca a lui e chi ci ha lavorato, poi approva', async () => {
    const t = await cv02ToBoardApproval();
    const first = renderApp(`/attivita/${t.detail.id}`, U.roberto);
    const link = await screen.findByRole('link', { name: 'Apri il riepilogo per decidere' });
    expect(link).toHaveAttribute('href', `/sorveglianza/punti/${PT.cv02}/approvazione`);
    first.unmount();
    cleanup();

    const { user } = renderApp(`/sorveglianza/punti/${PT.cv02}/approvazione`, U.roberto);
    expect(await screen.findByRole('heading', { level: 1, name: /^Approvazione come vertice:/ })).toBeInTheDocument();
    const ask = document.querySelector('header.sh') as HTMLElement;
    expect(ask).toHaveTextContent(/Decidi tu perché approva il vertice: .*Chi ha progettato o verificato un controllo non lo approva mai\./);
    const who = screen.getByRole('region', { name: 'Chi ci ha lavorato (e quindi non approva)' });
    expect(who).toHaveTextContent('Quattro condizioni verificate da: Laura Conti');
    await user.click(await screen.findByRole('button', { name: 'Approva' }));
    const dlg = screen.getByRole('dialog', { name: 'Approva' });
    await user.type(within(dlg).getByLabelText(/Motivazione/), 'Il controllo è proporzionato al rischio.');
    await user.click(within(dlg).getByRole('button', { name: /^Approva e registra/ }));
    expect(await screen.findByText(/Decisione registrata: Approva\./)).toBeInTheDocument();
    expect(ovDb.points.get(PT.cv02)!.status).toBe('approved');
    expect(ovDb.points.get(PT.cv02)!.approvedBy).toBe(U.roberto);
    expect(document.querySelector('header.sh')).toHaveTextContent('Niente: la tua decisione è registrata.');
    expect(screen.queryByRole('button', { name: 'Approva' })).not.toBeInTheDocument();
  });

  it('un vertice che non deve approvare legge che non tocca a lui e che non deve fare nulla', async () => {
    renderApp(`/sorveglianza/punti/${PT.cv01}/approvazione`, U.roberto);
    expect(await screen.findByText('Questa approvazione non è affidata a te.')).toBeInTheDocument();
    expect(screen.getByText(/Non devi fare nulla\./)).toBeInTheDocument();
  });
});

describe('sorv-0.3.0 · T-191 revisore disattivato', () => {
  it('server finto: l’incarico si chiude con «oversight.assignment_ended» e il punto dice che manca un revisore attivo', async () => {
    onUserDisabled(U.davide, U.franco);
    const p = (await api(U.franco, `/decision-points/${PT.cv01}`)).body;
    const a = p.assignments.find((x: Json) => x.userName === 'Davide Russo' || x.userId === U.davide);
    expect(a).toMatchObject({ active: false, userActive: false, validUntil: romeToday() });
    expect(p.reviewerWarnings).toContain('Manca un revisore attivo: il controllo non conta come operante finché non ne incarichi un altro.');
    expect(ovDb.points.get(PT.cv01)!.history.some((h: Json) => h.action === 'oversight.assignment_ended')).toBe(true);
  });

  it('la pagina del punto avvisa e dice che cosa fare (CAIO) o che non c’è niente da fare (altri)', async () => {
    onUserDisabled(U.davide, U.franco);
    renderApp(`/sorveglianza/punti/${PT.cv01}`, U.franco);
    expect(await screen.findByText('Manca un revisore attivo: il controllo non conta come operante finché non ne incarichi un altro.')).toBeInTheDocument();
    expect(screen.getByText(/Che cosa fare: incarica un’altra persona in/)).toBeInTheDocument();
  });

  it('un’attività di un altro presidio rimasta alla persona disattivata porta il fatto «assignee_inactive» e lo spiega', async () => {
    const t = [...db.tasks.values()].find((x) => x.detail.status === 'open' && x.detail.assigneeId === U.laura && x.detail.module !== 'oversight')!;
    expect(t).toBeTruthy();
    onUserDisabled(U.laura, U.franco);
    expect(t.detail.facts.some((f: Json) => f.raw === INACTIVE_FACT)).toBe(true);
    renderApp(`/attivita/${t.detail.id}`, U.franco);
    // auth-0.1.6: «Manca chi può farlo», con il fatto e l'azione per chi può riassegnare (il CAIO)
    expect(await screen.findByText('Manca chi può farlo.')).toBeInTheDocument();
    expect(screen.getAllByText(/è disattivat[oa]\. Serve:/).length).toBeGreaterThan(0);
    expect(screen.getByText('Tocca a te: sbloccarla.')).toBeInTheDocument();
    expect(t.detail.assigneeMissing).toMatchObject({ reason: 'assignee_inactive' });
  });
});
