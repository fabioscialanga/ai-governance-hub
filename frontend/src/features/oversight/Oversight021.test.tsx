import { describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { renderApp } from '../../test/render';
import { findMenuLink } from '../../test/menu';
import { server } from '../../mocks/server';
import { db, inactiveUsers, SYS, U, userById } from '../../mocks/data';
import { MOCK_PASSWORD, MOCK_TOTP, mockAuth, mockAuthState } from '../../mocks/auth';
import { DOC_QUOTA, documentQuotaProblem, firstAllowedPeriod, importMetricsCsv, lastClosedPeriod, OTASK, ovDb, PT } from '../../mocks/oversight';
import { ApiError } from '../../api/client';
import { ImportResult } from './PointDialogs';
import { oversightError, romeToday } from './oversightText';

/* sorv-0.2.1 (docs/contratto-api-sorveglianza.md, S.13): il frontend e il server finto seguono il backend aggiornato. */

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ALFA = '10000000-0000-4000-8000-000000000001';
const BETA = '10000000-0000-4000-8000-000000000002';

async function api(user: string, path: string, method = 'GET', body?: unknown) {
  const r = await fetch(`http://localhost/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Demo-User': user },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as Json };
}
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const prevMonth = (p: string) => {
  const [y, m] = p.split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 2, 15));
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`;
};
const NOTE = 'Riscontro verificato sui documenti e con un colloquio con i selezionatori del reparto.';
const ASSESS = { competence: { result: 'satisfied', note: NOTE }, authority: { result: 'satisfied', note: NOTE }, timeAndLoad: { result: 'satisfied', note: NOTE }, traceability: { result: 'satisfied', note: NOTE } };
const DESIGN = { controlModel: 'in_the_loop', doubleValidation: false, suspensionHolderId: U.giulia, technicalDisableAvailable: 'yes', minReviewSeconds: { ordinary: 30 }, minReviewSource: 'Prova su 30 casi', knownErrorRate: 0.05, knownErrorSource: 'Scheda del fornitore' };

/** Porta DP-011-02 al passo 2 (progettazione); restituisce l'attività del passo. */
async function cv02ToDesign(): Promise<string> {
  await api(U.giulia, `/decision-points/${PT.cv02}`, 'PATCH', { category: 'B', categoryRationale: 'Confermata la proposta: l’ordine incide su chi viene letto.' });
  expect((await api(U.giulia, `/tasks/${OTASK.cv02Identify}/complete`, 'POST', {})).status).toBe(200);
  await api(U.giulia, `/decision-points/${PT.cv02}/assignments`, 'POST', { userId: U.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Legge le candidature in fondo', validFrom: romeToday(), qualificationRequired: false });
  return (await api(U.giulia, `/decision-points/${PT.cv02}`)).body.nextStep.primaryAction.taskId;
}

describe('sorv-0.2.1 · 1. Accendere la Sorveglianza umana richiede una seconda persona', () => {
  it('server finto: 202 con pendingChange.active = true, il presidio resta spento finché Compliance non conferma', async () => {
    const mods = (await api(U.anna, '/modules')).body as Json[];
    expect(mods.find((m) => m.key === 'oversight')).toMatchObject({ active: false, activationRequiresSecondApproval: true, requiresSecondApproval: true });
    const r = await fetch('http://localhost/api/v1/modules/oversight', { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Demo-User': U.anna }, body: JSON.stringify({ active: true, rationale: 'Iniziamo il pilota della sorveglianza.' }) });
    expect(r.status).toBe(202);
    const m = await r.json();
    expect(m).toMatchObject({ active: false, pendingChange: { active: true, requestedBy: U.anna } });
    expect((await api(U.anna, '/me')).body.activeModules).not.toContain('oversight');
    expect(db.tasks.get(m.pendingChange.taskId)!.detail.title).toBe('Confermare l’attivazione del presidio "Sorveglianza umana"');
    const ok = await api(U.marta, `/tasks/${m.pendingChange.taskId}/decision`, 'POST', { action: 'approve', rationale: 'Confermo il pilota della sorveglianza.' });
    expect(ok.status).toBe(200);
    expect((await api(U.anna, '/me')).body.activeModules).toContain('oversight');
    expect(JSON.stringify(db.tenants[BETA].orgAudit)).toContain('module.activation_requested');
  });

  it('«Presidi attivi» lo dice prima, chiede l’attivazione e la seconda persona la conferma con parole giuste', async () => {
    const first = renderApp('/presidi', U.anna);
    // anche «Usi non autorizzati» (shadow-0.1.0) chiede la seconda persona per accendersi: l'avviso compare su entrambi
    expect((await screen.findAllByText(/Accenderlo assegna attività a più persone e cambia il punteggio di governo/)).length).toBeGreaterThanOrEqual(1);
    await first.user.click(await screen.findByRole('button', { name: 'Attiva Sorveglianza umana' }));
    const dialog = screen.getByRole('dialog', { name: 'Attiva «Sorveglianza umana»' });
    expect(dialog).toHaveTextContent('fino ad allora il presidio resta spento');
    await first.user.type(within(dialog).getByLabelText(/Motivazione/), 'Iniziamo il pilota della sorveglianza.');
    await first.user.click(within(dialog).getByRole('button', { name: 'Chiedi l’attivazione' }));
    expect(await screen.findByText(/Richiesta registrata: «Sorveglianza umana» resta spento finché una seconda persona non conferma l’attivazione/)).toBeInTheDocument();
    expect(await screen.findByText(/Attivazione richiesta da Anna/)).toBeInTheDocument();
    const mod = db.tenants[BETA].modules.find((x: Json) => x.key === 'oversight');
    expect(mod.active).toBe(false);
    cleanup();

    const { user } = renderApp(`/attivita/${mod.pendingChange.taskId}`, U.marta);
    await user.click(await screen.findByRole('button', { name: 'Conferma l’attivazione' }));
    const d2 = screen.getByRole('dialog', { name: 'Conferma l’attivazione' });
    await user.type(within(d2).getByLabelText(/Motivazione/), 'Confermo il pilota della sorveglianza.');
    await user.click(within(d2).getByRole('button', { name: 'Conferma l’attivazione e registra' }));
    expect(await screen.findByText('Decisione registrata: Conferma l’attivazione.')).toBeInTheDocument();
    expect(mod.active).toBe(true);
  });
});

describe('sorv-0.2.1 · 2. Policy interna letta dal server', () => {
  it('GET /settings/oversight/internal-policy: lettura piena per CAIO, Compliance, Security, Auditor; il permesso lo dice il server', async () => {
    const laura = await api(U.laura, '/settings/oversight/internal-policy');
    expect(laura.status).toBe(200);
    expect(laura.body).toMatchObject({
      internalPolicy: { systemIds: [SYS.supportoClienti], systems: [{ id: SYS.supportoClienti, name: 'Supporto Clienti', requiredBecause: 'internal_policy' }], updatedByName: 'Franco Serra', note: expect.stringContaining('canali con i clienti') },
      permissions: { canEditInternalPolicy: true },
    });
    for (const u of [U.paolo, U.elena]) expect((await api(u, '/settings/oversight/internal-policy')).body.permissions.canEditInternalPolicy).toBe(false);
    for (const u of [U.giulia, U.davide, U.roberto]) expect((await api(u, '/settings/oversight/internal-policy')).status).toBe(403);
    expect((await api(U.giulia, '/oversight')).body).toMatchObject({ internalPolicy: null, permissions: { canEditInternalPolicy: false } });
    expect((await api(U.franco, '/oversight')).body.internalPolicy.systemIds).toEqual([SYS.supportoClienti]);
  });

  it('un impiego in policy ma già nel perimetro per legge resta spuntato e non sparisce al salvataggio; nota, chi e quando si vedono', async () => {
    ovDb.policies.set(ALFA, { systemIds: [SYS.supportoClienti, SYS.selezioneCv], note: 'Delibera del comitato del 3 novembre.', updatedBy: U.laura, updatedAt: '2026-11-03T10:00:00.000Z' });
    const { user } = renderApp('/sorveglianza', U.laura);
    const summary = await screen.findByText('Policy interna');
    fireEvent.click(summary);
    const box = summary.closest('details') as HTMLElement;
    expect(box).toHaveTextContent('Selezione CV (già nel perimetro per legge)');
    expect(box).toHaveTextContent('Perché: «Delibera del comitato del 3 novembre.»');
    expect(box).toHaveTextContent('Ultima modifica di Laura Conti il 3 novembre 2026.');
    await user.click(within(box).getByRole('button', { name: 'Modifica la policy' }));
    const dialog = await screen.findByRole('dialog', { name: 'Policy interna di sorveglianza' });
    expect(await within(dialog).findByRole('checkbox', { name: /Selezione CV/ })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: /Supporto Clienti/ })).toBeChecked();
    expect(within(dialog).getByLabelText(/Perché/)).toHaveValue('Delibera del comitato del 3 novembre.');
    await user.click(within(dialog).getByRole('button', { name: 'Salva la policy' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Policy interna di sorveglianza' })).not.toBeInTheDocument());
    expect(ovDb.policies.get(ALFA)).toMatchObject({ systemIds: [SYS.supportoClienti, SYS.selezioneCv], note: 'Delibera del comitato del 3 novembre.' });
  });

  it('Security la legge senza pulsante; la finestra non dipende più dal ruolo ma dal permesso del server', async () => {
    renderApp('/sorveglianza', U.paolo);
    const summary = await screen.findByText('Policy interna');
    fireEvent.click(summary);
    const box = summary.closest('details') as HTMLElement;
    expect(box).toHaveTextContent('Supporto Clienti');
    expect(box).toHaveTextContent('La possono cambiare il CAIO e Compliance.');
    expect(within(box).queryByRole('button', { name: 'Modifica la policy' })).not.toBeInTheDocument();
  });
});

describe('sorv-0.2.1 · 3. La PUT della policy con una sessione non recente chiede di confermare l’identità', () => {
  async function signInFranco(user: UserEvent) {
    mockAuthState.account(U.franco)!.mfaEnabled = true;
    const field = await screen.findByLabelText('E-mail di lavoro');
    await user.type(field, 'franco.serra@alfa.example');
    await user.type(screen.getByLabelText('Password'), MOCK_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Accedi' }));
    await user.type(await screen.findByLabelText('Codice a 6 cifre'), MOCK_TOTP);
    await screen.findByText('Franco Serra', { selector: '.user-card__name' });
  }

  it('403 REAUTH_REQUIRED: finestra «Conferma la tua identità», poi la stessa PUT riparte da sola una volta', async () => {
    mockAuth.demoMode = false;
    const puts: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'PUT') puts.push(new URL(request.url).pathname);
    });
    const { user } = renderApp('/');
    await signInFranco(user);
    await user.click(await findMenuLink('Sorveglianza umana'));
    const summary = await screen.findByText('Policy interna');
    fireEvent.click(summary);
    await user.click(within(summary.closest('details') as HTMLElement).getByRole('button', { name: 'Modifica la policy' }));
    const dialog = await screen.findByRole('dialog', { name: 'Policy interna di sorveglianza' });
    await user.click(await within(dialog).findByRole('checkbox', { name: /Supporto Clienti/ }));
    mockAuthState.expireRecentAuth();
    await user.click(within(dialog).getByRole('button', { name: 'Salva la policy' }));

    const reauth = await screen.findByRole('dialog', { name: 'Conferma la tua identità' });
    expect(ovDb.policies.get(ALFA)!.systemIds).toEqual([SYS.supportoClienti]);
    await user.type(within(reauth).getByLabelText('La tua password'), MOCK_PASSWORD);
    await user.type(within(reauth).getByLabelText('Codice a 6 cifre dell’app'), MOCK_TOTP);
    await user.click(within(reauth).getByRole('button', { name: 'Conferma e continua' }));
    await waitFor(() => expect(ovDb.policies.get(ALFA)!.systemIds).toEqual([]));
    expect(puts.filter((p) => p === '/api/v1/settings/oversight/internal-policy')).toHaveLength(2);
    server.events.removeAllListeners();
  });

  it('in modalità dimostrativa il controllo non si applica', async () => {
    expect((await api(U.laura, '/settings/oversight/internal-policy', 'PUT', { systemIds: [] })).status).toBe(200);
  });
});

describe('sorv-0.2.1 · 4. Incarichi: si chiudono o si accorciano, non si riaprono', () => {
  it('server finto: ASSIGNMENT_CLOSED, ASSIGNMENT_END_NOT_EXTENDABLE e fine nel passato (anche alla creazione)', async () => {
    const today = romeToday();
    ovDb.assignments.push({ id: 'a0000000-0000-4000-8000-0000000000c1', tenantId: ALFA, decisionPointId: PT.cv01, userId: U.paolo, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Conferma o annulla', validFrom: '2026-11-01', validUntil: addDays(today, -1), qualificationRequired: false });
    const closed = await api(U.giulia, '/oversight-assignments/a0000000-0000-4000-8000-0000000000c1', 'PATCH', { validUntil: addDays(today, 30) });
    expect(closed.status).toBe(400);
    expect(closed.body.error.code).toBe('ASSIGNMENT_CLOSED');
    const davide = ovDb.assignments.find((a) => a.decisionPointId === PT.cv01 && a.userId === U.davide)!;
    const past = await api(U.giulia, `/oversight-assignments/${davide.id}`, 'PATCH', { validUntil: addDays(today, -1) });
    expect(past.status).toBe(400);
    expect(past.body.error.details.field).toBe('validUntil');
    expect((await api(U.giulia, `/oversight-assignments/${davide.id}`, 'PATCH', { validUntil: addDays(today, 10) })).status).toBe(200);
    const longer = await api(U.giulia, `/oversight-assignments/${davide.id}`, 'PATCH', { validUntil: addDays(today, 20) });
    expect(longer.status).toBe(400);
    expect(longer.body.error.code).toBe('ASSIGNMENT_END_NOT_EXTENDABLE');
    expect((await api(U.giulia, `/oversight-assignments/${davide.id}`, 'PATCH', { validUntil: addDays(today, 5) })).status).toBe(200);
    const created = await api(U.giulia, `/decision-points/${PT.cv01}/assignments`, 'POST', { userId: U.laura, oversightRole: 'escalation_authority', tier: 'all', authority: 'Decide i casi rinviati', validFrom: '2026-11-01', validUntil: addDays(today, -1), qualificationRequired: false });
    expect(created.status).toBe(400);
    expect(created.body.error.details.field).toBe('validUntil');
  });

  it('i messaggi dicono che cosa è successo e che cosa fare', () => {
    expect(oversightError(new ApiError(400, 'ASSIGNMENT_CLOSED', 'x', { field: 'validUntil' }))).toMatch(/già chiuso e non si riapre.*«Assegna una persona»/);
    expect(oversightError(new ApiError(400, 'ASSIGNMENT_END_NOT_EXTENDABLE', 'x', { field: 'validUntil' }))).toMatch(/si può solo anticipare.*incarico nuovo/);
    expect(oversightError(new ApiError(400, 'VALIDATION_ERROR', 'x', { field: 'validUntil' }))).toMatch(/non può essere nel passato/);
  });

  it('la pagina mostra gli incarichi chiusi senza offrire di riaprirli; un errore del server si legge in chiaro', async () => {
    ovDb.assignments.push({ id: 'a0000000-0000-4000-8000-0000000000c2', tenantId: ALFA, decisionPointId: PT.cv01, userId: U.paolo, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Conferma o annulla', validFrom: '2026-11-01', validUntil: addDays(romeToday(), -1), qualificationRequired: false });
    server.use(http.patch('*/api/v1/oversight-assignments/:id', () => HttpResponse.json({ error: { code: 'ASSIGNMENT_CLOSED', message: 'chiuso', details: { field: 'validUntil' } } }, { status: 400 })));
    const { user } = renderApp(`/sorveglianza/punti/${PT.cv01}`, U.giulia);
    const def = await screen.findByRole('region', { name: 'Come è definita' });
    const paolo = userById(U.paolo)!.name;
    const closed = within(def).getByText('Incarichi chiusi').closest('details') as HTMLElement;
    expect(closed).toHaveTextContent(paolo);
    expect(closed).toHaveTextContent('Un incarico chiuso non si riapre e non si allunga. Per incaricare di nuovo una persona usa «Assegna una persona»');
    expect(within(def).queryByRole('button', { name: `Togli l’incarico a ${paolo}` })).not.toBeInTheDocument();
    await user.click(within(def).getByRole('button', { name: 'Togli l’incarico a Davide Ruggiero' }));
    expect(await within(def).findByRole('alert')).toHaveTextContent('Questo incarico è già chiuso e non si riapre');
  });
});

describe('sorv-0.2.1 · 5. Dati mensili: al più 24 mesi indietro e non prima dell’entrata in esercizio', () => {
  it('server finto: 400 su period troppo vecchio, con il primo mese ammesso nel messaggio', async () => {
    const base = { totalCritical: 10, reviewed: 10, autoWithoutReview: 0, deviations: 1 };
    const old = await api(U.giulia, `/decision-points/${PT.cv01}/metrics`, 'POST', { ...base, period: prevMonth(firstAllowedPeriod()) });
    expect(old.status).toBe(400);
    expect(old.body.error.details.field).toBe('period');
    expect(old.body.error.message).toMatch(/Mese troppo vecchio.*al più 24 mesi indietro/);
    expect((await api(U.giulia, `/decision-points/${PT.cv01}/metrics`, 'POST', { ...base, period: firstAllowedPeriod() })).status).toBe(201);
    db.systems.get(SYS.selezioneCv)!.card.identity.activationDate = `${lastClosedPeriod()}-03`;
    const before = await api(U.giulia, `/decision-points/${PT.cv01}/metrics`, 'POST', { ...base, period: prevMonth(lastClosedPeriod()) });
    expect(before.status).toBe(400);
    expect(before.body.error.message).toMatch(/entrata in esercizio/);
  });

  it('il selettore del mese ha il minimo e lo dice; un mese più vecchio è fermato prima di inviare', async () => {
    const { user } = renderApp(`/sorveglianza/punti/${PT.sc01}`, U.laura);
    await screen.findByRole('heading', { level: 1, name: 'Risposte informative sullo stato delle richieste' });
    await user.click(screen.getByRole('button', { name: 'Carica i dati' }));
    const dialog = await screen.findByRole('dialog');
    const month = within(dialog).getByLabelText('Mese');
    await waitFor(() => expect(month).toHaveAttribute('min', firstAllowedPeriod()));
    expect(month).toHaveAttribute('max', lastClosedPeriod());
    expect(dialog).toHaveTextContent('al più 24 mesi indietro');
    fireEvent.change(month, { target: { value: prevMonth(firstAllowedPeriod()) } });
    for (const [label, v] of [['Decisioni in totale', '10'], ['Esaminate da una persona', '10'], ['Prese senza esame', '0'], ['Esiti cambiati da chi esamina', '1']]) await user.type(within(dialog).getByLabelText(label), v);
    const posts: string[] = [];
    server.events.on('request:start', ({ request }) => { if (request.method === 'POST') posts.push(new URL(request.url).pathname); });
    await user.click(within(dialog).getByRole('button', { name: 'Registra i dati' }));
    expect(await within(dialog).findByText(/Mese troppo vecchio: si caricano i dati da .* in poi \(al più 24 mesi indietro\)/)).toBeInTheDocument();
    expect(posts).toHaveLength(0);
    server.events.removeAllListeners();
  });
});

describe('sorv-0.2.1 · 6. CSV con punto e mese ripetuti: non si importa niente', () => {
  it('server finto: 200 con imported 0 e tutte le righe in rejected, con il motivo; nessun dato scritto', async () => {
    const before = ovDb.metrics.length;
    const head = 'pointCode,period,totalCritical,reviewed,autoWithoutReview,deviations';
    const p = lastClosedPeriod();
    const r = importMetricsCsv(userById(U.giulia)!, `${head}\nDP-011-01,${p},10,10,0,1\nDP-012-01,${p},10,10,0,1\ndp-011-01,${p},12,12,0,1`);
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.imported).toBe(0);
    expect(body.rejected.map((x: Json) => x.line)).toEqual([2, 3, 4]);
    expect(body.rejected[2].reason).toMatch(/Punto e mese già presenti alla riga 2/);
    expect(body.rejected[1].reason).toMatch(/^Non importata: il file contiene righe ripetute/);
    expect(ovDb.metrics.length).toBe(before);
  });

  it('la finestra lo dice chiaramente', () => {
    render(<ImportResult r={{ imported: 0, rejected: [{ line: 2, reason: 'Punto e mese ripetuti più avanti nel file: una sola riga per punto e mese. Nessuna riga del file è stata importata.' }, { line: 3, reason: 'Non importata: il file contiene righe ripetute per lo stesso punto e mese. Correggi il file e caricalo di nuovo.' }, { line: 4, reason: 'Punto e mese già presenti alla riga 2: una sola riga per punto e mese. Nessuna riga del file è stata importata.' }] }} />);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Nel file lo stesso mese compare più volte per la stessa decisione: non abbiamo importato niente.');
    expect(status).toHaveTextContent('Riga 4: Punto e mese già presenti alla riga 2');
    expect(status).not.toHaveTextContent('Riga 3');
    expect(status).not.toHaveTextContent('Importate 0 righe');
  });
});

describe('sorv-0.2.1 · 7. Quota dei documenti', () => {
  it('server finto: 429 UPLOAD_QUOTA_EXCEEDED oltre 30 file in 24 ore per persona', async () => {
    for (let i = 0; i < DOC_QUOTA.perUserFiles; i++) ovDb.documents.set(`d-${i}`, { id: `d-${i}`, tenantId: ALFA, title: 'x', filename: 'x.pdf', uploadedBy: U.laura, uploadedAt: new Date().toISOString(), sizeBytes: 10 });
    // la lettura del multipart è del server finto (in jsdom request.formData() non funziona): qui la regola
    expect(documentQuotaProblem(userById(U.giulia)!, 10)).toBeNull();
    const r = documentQuotaProblem(userById(U.laura)!, 10)!;
    expect(r.status).toBe(429);
    expect((await r.json()).error).toMatchObject({ code: 'UPLOAD_QUOTA_EXCEEDED', details: { scope: 'user', maxFiles: 30, maxBytes: 200 * 1024 * 1024 } });
  });

  it('il messaggio dice il limite e che cosa fare', () => {
    expect(oversightError(new ApiError(429, 'UPLOAD_QUOTA_EXCEEDED', 'x', { scope: 'user', maxFiles: 30, maxBytes: 200 * 1024 * 1024 }))).toBe('Hai caricato troppi documenti nelle ultime 24 ore (al massimo 30 file e 200 MB): questo non è stato caricato. Riprova domani, oppure chiedi a un collega di caricarlo.');
    expect(oversightError(new ApiError(429, 'UPLOAD_QUOTA_EXCEEDED', 'x', { scope: 'tenant', maxFiles: 5000, maxBytes: 5 * 1024 ** 3 }))).toMatch(/^L’organizzazione ha esaurito lo spazio per i documenti della sorveglianza \(al massimo 5000 file e 5 GB\).*amministratore/);
  });
});

describe('sorv-0.2.1 · 8. Separazione dei compiti: contano tutti i contributori', () => {
  it('chi ha salvato il progetto una volta non verifica, anche se dopo un altro lo risalva; il verificatore scelto è un altro', async () => {
    const design = await cv02ToDesign();
    expect((await api(U.laura, `/decision-points/${PT.cv02}/design`, 'PUT', DESIGN)).status).toBe(200);
    expect((await api(U.giulia, `/decision-points/${PT.cv02}/design`, 'PUT', DESIGN)).status).toBe(200);
    expect(ovDb.points.get(PT.cv02)!.designerId).toBe(U.giulia);
    expect((await api(U.giulia, `/tasks/${design}/complete`, 'POST', {})).status).toBe(200);
    const laura = (await api(U.laura, `/decision-points/${PT.cv02}`)).body;
    expect(laura.permissions.canAssess).toBe(false);
    const sod = await api(U.laura, `/decision-points/${PT.cv02}/assessment`, 'PUT', ASSESS);
    expect(sod.status).toBe(403);
    expect(sod.body.error.details.rule).toBe('SoD-OVS-1');
    // il passo 3 va a Security (Paolo), non a Laura
    const paolo = (await api(U.paolo, `/decision-points/${PT.cv02}`)).body;
    expect(paolo.permissions.canAssess).toBe(true);
    expect((await api(U.paolo, `/decision-points/${PT.cv02}/assessment`, 'PUT', ASSESS)).status).toBe(200);
    expect((await api(U.paolo, `/tasks/${paolo.nextStep.primaryAction.taskId}/complete`, 'POST', {})).status).toBe(200);
    // approva il CAIO: Laura (progettista) e Paolo (verificatore) sono esclusi
    const franco = (await api(U.franco, `/decision-points/${PT.cv02}`)).body;
    expect(franco.nextStep.primaryAction.kind).toBe('open_decision');
  });

  it('se tutti hanno lavorato al controllo approva il vertice (sorv-0.3.0); senza vertice la custodisce il CAIO, con una nota', async () => {
    const design = await cv02ToDesign();
    await api(U.franco, `/decision-points/${PT.cv02}/design`, 'PUT', DESIGN);
    await api(U.giulia, `/decision-points/${PT.cv02}/design`, 'PUT', DESIGN);
    expect((await api(U.giulia, `/tasks/${design}/complete`, 'POST', {})).status).toBe(200);
    const assess = (await api(U.laura, `/decision-points/${PT.cv02}`)).body.nextStep.primaryAction.taskId;
    await api(U.laura, `/decision-points/${PT.cv02}/assessment`, 'PUT', ASSESS);
    expect((await api(U.laura, `/tasks/${assess}/complete`, 'POST', {})).status).toBe(200);
    const approval = [...db.tasks.values()].find((t) => t.detail.decisionPointId === PT.cv02 && t.detail.category === 'oversight_approval')!;
    // sorv-0.3.0 (T-190): il vertice è l'approvatore di riserva
    expect(approval.detail.assigneeId).toBe(U.roberto);
    expect(approval.detail.note).toMatch(/^Approva il vertice perché/);
    // senza vertice attivo la custodisce il CAIO (vedi Oversight022.test.tsx)
    inactiveUsers.add(U.roberto);
    expect((await api(U.franco, `/decision-points/${PT.cv02}/recompute-approver`, 'POST', {})).status).toBeLessThan(300);
    expect(approval.detail.assigneeId).toBe(U.franco);
    expect(approval.detail.note).toMatch(/^Manca chi approva/);
  });

  it('i messaggi spiegano il perché, anche in «Le mie attività»', async () => {
    expect(oversightError(new ApiError(403, 'SEGREGATION_OF_DUTIES', 'x', { rule: 'SoD-OVS-1' }))).toMatch(/^Non puoi verificare tu le quattro condizioni: hai lavorato al progetto di questo controllo \(anche solo salvandolo una volta\)/);
    expect(oversightError(new ApiError(403, 'SEGREGATION_OF_DUTIES', 'x', { rule: 'SoD-OVS-2' }))).toMatch(/^Non puoi approvare tu questo controllo: in questa versione hai contribuito a progettarlo o a verificarlo/);
    // l'approvazione si decide in «Le mie attività»: lì il 403 si spiega con le parole della sorveglianza
    const design = await cv02ToDesign();
    await api(U.giulia, `/decision-points/${PT.cv02}/design`, 'PUT', DESIGN);
    await api(U.giulia, `/tasks/${design}/complete`, 'POST', {});
    const assess = (await api(U.laura, `/decision-points/${PT.cv02}`)).body.nextStep.primaryAction.taskId;
    await api(U.laura, `/decision-points/${PT.cv02}/assessment`, 'PUT', ASSESS);
    await api(U.laura, `/tasks/${assess}/complete`, 'POST', {});
    const approval = (await api(U.franco, `/decision-points/${PT.cv02}`)).body.nextStep.primaryAction.taskId;
    ovDb.points.get(PT.cv02)!.contributors.designers.push(U.franco); // Franco aveva salvato il progetto
    const { user } = renderApp(`/attivita/${approval}`, U.franco);
    await user.click(await screen.findByRole('button', { name: 'Approva' }));
    const dialog = screen.getByRole('dialog', { name: 'Approva' });
    await user.type(within(dialog).getByLabelText(/Motivazione/), 'Il controllo è proporzionato.');
    await user.click(within(dialog).getByRole('button', { name: /^Approva e registra/ }));
    expect(await within(dialog).findByText('Separazione dei compiti: decide un’altra persona.')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('Non puoi approvare tu questo controllo');
  });
});

describe('sorv-0.2.1 · 9. Registri: chi non ha lettura piena non vede le voci del presidio', () => {
  it('registro dell’impiego: il board non vede le voci dei punti, HR solo quelle dei punti dove esamina; il cursore non cambia', async () => {
    await api(U.giulia, `/decision-points/${PT.cv02}`, 'PATCH', { name: 'Ordine delle candidature mostrato al selezionatore (rivisto)' });
    const trail = (u: string, q = '') => api(u, `/systems/${SYS.selezioneCv}/audit-trail${q}`);
    const ofPoint = (items: Json[], id: string) => items.filter((e) => e.entityType === 'decision_point' && e.entityId === id);
    const franco = (await trail(U.franco)).body.items as Json[];
    expect(ofPoint(franco, PT.cv01).length).toBeGreaterThan(0);
    expect(ofPoint(franco, PT.cv02).length).toBeGreaterThan(0);
    const roberto = (await trail(U.roberto)).body.items as Json[];
    expect(roberto.filter((e) => e.entityType === 'decision_point')).toHaveLength(0);
    const davide = (await trail(U.davide)).body.items as Json[];
    expect(ofPoint(davide, PT.cv01).length).toBeGreaterThan(0);
    expect(ofPoint(davide, PT.cv02)).toHaveLength(0);
    // la voce più recente è del punto: per il board la pagina è vuota, ma il cursore va avanti
    const page = (await trail(U.roberto, '?limit=1')).body;
    expect(page.items).toHaveLength(0);
    expect(page.nextBefore).toEqual(expect.any(Number));
  });
});

describe('sorv-0.2.1 · 10. Passo di un altro: una cosa sola, senza «Tocca a te»', () => {
  it('server finto: «In attesa di Giulia» con la frase che spiega che si può correggere, senza pulsante', async () => {
    const laura = (await api(U.laura, `/decision-points/${PT.cv02}`)).body;
    expect(laura.permissions.canEditIdentify).toBe(true);
    expect(laura.nextStep).toMatchObject({ heading: 'In attesa di Giulia Moretti', primaryAction: null });
    expect(laura.nextStep.sentence).toMatch(/Puoi correggere la descrizione, ma chiude il passo Giulia Moretti\.$/);
    const elena = (await api(U.elena, `/decision-points/${PT.cv02}`)).body;
    expect(elena.nextStep.sentence).toMatch(/Non devi fare nulla per ora\.$/);
  });

  it('DP-011-02 visto dal CAIO: un solo messaggio, il modulo resta per correggere', async () => {
    renderApp(`/sorveglianza/punti/${PT.cv02}`, U.franco);
    const next = (await screen.findByText('In attesa di Giulia Moretti', { selector: '.sh__actor' })).closest('header') as HTMLElement;
    expect(next).toHaveTextContent('Puoi correggere la descrizione, ma chiude il passo Giulia Moretti.');
    expect(screen.queryByText(/Tocca a te/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Il passo lo chiude/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Salva la correzione' })).toBeInTheDocument();
  });
});
