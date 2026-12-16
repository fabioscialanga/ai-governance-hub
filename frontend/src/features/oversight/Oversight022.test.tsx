import { describe, expect, it } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { db, inactiveUsers, U, userById } from '../../mocks/data';
import { lastClosedPeriod, OTASK, ovDb, PT, recordEffectiveness } from '../../mocks/oversight';
import { ApiError } from '../../api/client';
import { normalizePoint } from '../../api/oversight';
import { oversightError, romeToday } from './oversightText';

/* sorv-0.2.2 (docs/contratto-api-sorveglianza.md, S.13): approvazione senza persona ammessa, limite delle versioni, collegamento con le verifiche. */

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
 * Porta DP-011-02 in approvazione con tutti gli ammessi esclusi: Franco (CAIO) e Giulia progettano, Laura (Compliance)
 * verifica. sorv-0.3.0 (T-190): il vertice è l'approvatore di riserva; per avere il custode serve un vertice non attivo.
 */
async function cv02WithoutApprover(): Promise<string> {
  inactiveUsers.add(U.roberto);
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
  return [...db.tasks.values()].find((t) => t.detail.decisionPointId === PT.cv02 && t.detail.category === 'oversight_approval' && t.detail.status === 'open')!.detail.id;
}

describe('sorv-0.2.2 · 1. Approvazione senza persona ammessa (T-180)', () => {
  it('server finto: senza vertice la custodisce il primo CAIO, che può solo rimandare; approvare → 400 ACTION_NOT_ALLOWED', async () => {
    const taskId = await cv02WithoutApprover();
    const t = (await api(U.franco, `/tasks/${taskId}`)).body;
    expect(t.assigneeId).toBe(U.franco);
    expect(t.allowedActions).toEqual(['request_integration']);
    expect(t.note).toMatch(/^Manca chi approva/);
    expect(t.facts.some((f: Json) => f.raw === 'approver_missing')).toBe(true);
    const no = await api(U.franco, `/tasks/${taskId}/decision`, 'POST', { action: 'approve', rationale: 'Approvo comunque il controllo.' });
    // sorv-0.3.0: il custode ha solo «Rimanda»: come il motore del backend, un'azione non prevista → 400 prima dei controlli
    expect(no.status).toBe(400);
    expect(no.body.error.code).toBe('ACTION_NOT_ALLOWED');
    // il prossimo passo: per il CAIO il blocco con l'uscita, per gli altri solo l'attesa (con la scadenza)
    const franco = (await api(U.franco, `/decision-points/${PT.cv02}`)).body;
    expect(franco.nextStep).toMatchObject({ heading: 'Manca chi approva questo controllo', primaryAction: { kind: 'open_decision', label: 'Rimanda alla progettazione', taskId } });
    const giulia = (await api(U.giulia, `/decision-points/${PT.cv02}`)).body;
    expect(giulia.nextStep.heading).toBe('Manca chi approva');
    expect(giulia.nextStep.primaryAction).toBeNull();
    expect(giulia.nextStep.dueDate).toBe(t.dueDate);
    // rimandare alla progettazione si può
    const back = await api(U.franco, `/tasks/${taskId}/decision`, 'POST', { action: 'request_integration', rationale: 'Il progetto va rifatto da una persona che non l’ha visto.' });
    expect(back.status).toBe(200);
    expect(ovDb.points.get(PT.cv02)!.step).toBe('design');
  });

  it('«Ricontrolla chi può approvare»: solo il CAIO; senza nessuno ammesso non cambia; con una persona di Compliance nuova l’attività passa a lei', async () => {
    const taskId = await cv02WithoutApprover();
    expect((await api(U.giulia, `/decision-points/${PT.cv02}/recompute-approver`, 'POST', {})).status).toBe(403);
    expect((await api(U.franco, `/decision-points/${PT.cv02}/recompute-approver`, 'POST', { force: true })).status).toBe(400);
    const same = await api(U.franco, `/decision-points/${PT.cv02}/recompute-approver`, 'POST', {});
    expect(same.status).toBe(200);
    expect(same.body.changed).toBe(false);
    expect(same.body.decisionPoint.id).toBe(PT.cv02);
    const davide = userById(U.davide)!;
    const role = davide.role;
    davide.role = 'compliance';
    try {
      const moved = await api(U.franco, `/decision-points/${PT.cv02}/recompute-approver`, 'POST', {});
      expect(moved.body.changed).toBe(true);
      const t = db.tasks.get(taskId)!.detail;
      expect(t.assigneeId).toBe(U.davide);
      expect(t.facts.some((f: Json) => f.raw === 'approver_missing')).toBe(false);
      expect((await api(U.davide, `/tasks/${taskId}`)).body.allowedActions).toContain('approve');
    } finally {
      davide.role = role;
    }
    // un punto non in approvazione
    const locked = await api(U.franco, `/decision-points/${PT.cv01}/recompute-approver`, 'POST', {});
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('POINT_LOCKED');
  });

  it('la pagina del punto spiega il blocco e dà le due uscite al CAIO; agli altri dice che se ne occupa il CAIO', async () => {
    const taskId = await cv02WithoutApprover();
    const { user } = renderApp(`/sorveglianza/punti/${PT.cv02}`, U.franco);
    expect(await screen.findByText('L’approvazione è ferma: nessuno può approvare questo controllo.')).toBeInTheDocument();
    expect(screen.getByText(/Oggi chi approva di solito \(il CAIO o Compliance\) ci ha lavorato e nessun membro del vertice può fare da riserva/)).toBeInTheDocument();
    const box = screen.getByText('L’approvazione è ferma: nessuno può approvare questo controllo.').closest('.ovs-blocked') as HTMLElement;
    // sorv-0.2.3: «Rimanda» resta solo nel riquadro del prossimo passo (un pulsante principale), non è ripetuto nel blocco
    expect(within(box).queryByRole('link', { name: 'Rimanda alla progettazione' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Rimanda alla progettazione' }).every((l) => l.getAttribute('href') === `/attivita/${taskId}`)).toBe(true);
    expect(within(box).getByText(/non ti libera, perché chi ha già progettato o verificato resta escluso anche nel giro nuovo/)).toBeInTheDocument();
    await user.click(within(box).getByRole('button', { name: 'Ricontrolla chi può approvare' }));
    expect(await within(box).findByText(/Ancora nessuno può approvare: fai aggiungere una persona di Compliance o un altro CAIO/)).toBeInTheDocument();
    cleanup();

    renderApp(`/sorveglianza/punti/${PT.cv02}`, U.giulia);
    expect(await screen.findByText(/Se ne occupa il CAIO \(lo dice il riquadro in alto\)/)).toBeInTheDocument();
    expect(screen.getByText(/per sbloccarlo serve una persona ammessa .* Tu non devi fare nulla/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ricontrolla chi può approvare' })).not.toBeInTheDocument();
  });

  it('in «Le mie attività» il CAIO legge perché è ferma e trova solo «Rimanda alla progettazione», più il ricontrollo', async () => {
    const taskId = await cv02WithoutApprover();
    renderApp(`/attivita/${taskId}`, U.franco);
    expect(await screen.findByText('Nessuno può approvare questo controllo.')).toBeInTheDocument();
    expect(screen.getByText(/Nessuno può approvare questo controllo, nemmeno nel vertice: fai aggiungere una persona che può approvare/)).toBeInTheDocument();
    expect(screen.getAllByText(/^Manca chi approva/).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Rimanda alla progettazione/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Approva/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ricontrolla chi può approvare' })).toBeInTheDocument();
  });
});

describe('sorv-0.2.2 · 2. Dati dello stesso mese: al più 5 versioni', () => {
  it('la sesta versione → 409 METRICS_VERSION_LIMIT con il mese; il messaggio dice che cosa fare', async () => {
    const period = lastClosedPeriod();
    const row = { period, totalCritical: 100, reviewed: 100, autoWithoutReview: 0, deviations: 8 };
    let last = { status: 0, body: {} as Json };
    for (let i = 0; i < 6; i++) {
      last = await api(U.giulia, `/decision-points/${PT.cv01}/metrics`, 'POST', row);
      if (last.status !== 201) break;
    }
    expect(last.status).toBe(409);
    expect(last.body.error).toMatchObject({ code: 'METRICS_VERSION_LIMIT', details: { field: 'period', period, maxVersions: 5 } });
    expect(Math.max(...ovDb.metrics.filter((m) => m.decisionPointId === PT.cv01 && m.period === period).map((m) => m.version))).toBe(5);
    const msg = oversightError(new ApiError(409, 'METRICS_VERSION_LIMIT', last.body.error.message, last.body.error.details));
    expect(msg).toMatch(/sono già stati caricati 5 volte, il massimo: questa versione non è stata salvata\. Se servono altre correzioni, chiedi al CAIO/);
  });
});

describe('sorv-0.2.2 · 3. Collegamento con «Verifiche indipendenti» e scadenze', () => {
  it('effectiveness nel punto: si legge e porta alla verifica', async () => {
    recordEffectiveness(PT.cv01, 'effective_with_findings', U.elena, 'VER-2026-002', '2026-12-04T10:00:00.000Z', 'c2000000-0000-4000-8000-000000000001');
    const p = (await api(U.franco, `/decision-points/${PT.cv01}`)).body;
    expect(p.effectiveness).toEqual({ checkedAt: '2026-12-04T10:00:00.000Z', outcome: 'effective_with_findings', engagementId: 'c2000000-0000-4000-8000-000000000001' });
    expect(normalizePoint(p).effectiveness?.outcome).toBe('effective_with_findings');
    expect(normalizePoint({ id: 'x', effectiveness: null }).effectiveness).toBeNull();
    expect(normalizePoint({ id: 'x', effectiveness: { outcome: 'boh' } }).effectiveness?.outcome).toBeNull();
    renderApp(`/sorveglianza/punti/${PT.cv01}`, U.franco);
    const line = (await screen.findByText(/Verificato in modo indipendente/)).closest('p') as HTMLElement;
    expect(line).toHaveTextContent('il controllo funziona, con rilievi da sistemare');
    expect(within(line).getByRole('link', { name: 'Apri la verifica' })).toHaveAttribute('href', '/verifiche/incarichi/c2000000-0000-4000-8000-000000000001');
  });

  it('la verifica anticipata già avviata: «Verifica anticipata in corso» con il collegamento alla verifica', async () => {
    const p = (await api(U.elena, `/decision-points/${PT.cv01}`)).body;
    expect(p.earlyVerification.engagementId).toBeTruthy();
    expect(p.nextStep.heading).toBe('Verifica anticipata in corso');
    expect(p.nextStep.primaryAction).toMatchObject({ kind: 'open_engagement', engagementId: p.earlyVerification.engagementId });
    expect(p.nextStep.dueDate).toBe(p.earlyVerification.dueDate);
  });

  it('«In attesa di …» porta la scadenza anche in dueDate', async () => {
    const p = (await api(U.franco, `/decision-points/${PT.cv02}`)).body;
    expect(p.nextStep.heading).toMatch(/^In attesa di/);
    expect(p.nextStep.sentence).toMatch(/entro il/);
    expect(p.nextStep.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
