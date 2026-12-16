import { describe, expect, it } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { db, inactiveUsers, onUserDisabled, SYS, U, USERS } from '../../mocks/data';
import { AU, auDb } from '../../mocks/audit';
import { incDb } from '../../mocks/incidents';
import { ApiError } from '../../api/client';
import { normalizeInvolvements } from '../../api/assurance';
import { auditError, auditHref } from './assuranceText';

/* audit-0.4.0 (docs/contratto-api-verifiche.md, V.17): coinvolgimenti a due persone, passaggio di chi conduce,
 * verifica anticipata riaperta, attività del vertice, ricorrenze, quasi-duplicati dei criteri, persone disattivate. */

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
const DECL = { competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna del 1 dicembre 2026', dataAccessDatedAt: '2026-12-01', hasOtherLinks: false };
const PROPOSAL = (userId: string, systemId = SYS.selezioneCv) => ({ systemId, userId, kind: 'classification_proposer_or_assessor', label: 'ha dato il parere sulla classificazione', occurredOn: plus(today(), -5) });
const openTasks = (category: string) => [...db.tasks.values()].filter((t) => t.detail.category === category && t.detail.status === 'open');

describe('audit-0.4.0 · 1. coinvolgimenti a due persone (server finto)', () => {
  it('registrato da un altro nasce «proposto» e non conta; decide il vertice (nessun altro CAIO); l’attività porta al coinvolgimento', async () => {
    const r = await api(U.franco, '/audit/involvements', 'POST', PROPOSAL(U.paolo));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'proposed', selfDeclared: false, effective: false, affectedEngagements: [] });
    expect(r.body.confirmers.map((c: Json) => c.id)).toEqual([U.roberto]);
    const task = openTasks('audit_involvement_confirmation')[0];
    expect(task.detail).toMatchObject({ assigneeId: U.roberto, auditInvolvementId: r.body.id, allowedActions: [] });
    expect(task.detail.note).toMatch(/Decide una seconda persona: mai chi propone/);
    // l'attività si chiude dall'oggetto
    const c = await api(U.roberto, `/tasks/${task.detail.id}/complete`, 'POST', {});
    expect(c.body.error.code).toBe('COMPLETE_FROM_OBJECT');
    // la vista: non conta, chi può confermare, permessi dal server
    const [x] = normalizeInvolvements((await api(U.roberto, '/audit/involvements')).body).filter((i) => i.id === r.body.id);
    expect(x).toMatchObject({ status: 'proposed', counts: false, pending: 'record', canDecide: true, canRevoke: false, proposedByName: 'Franco Serra' });
    // Paolo (interessato) lo vede, non decide, può osservare
    const p = normalizeInvolvements((await api(U.paolo, '/audit/involvements')).body).find((i) => i.id === r.body.id);
    expect(p).toMatchObject({ canDecide: false, canObserve: true });
    // il vertice lo trova tra le sue cose da fare, con il collegamento al coinvolgimento
    const todo = (await api(U.roberto, '/audit/overview')).body.todo.find((t: Json) => t.kind === 'audit_involvement_confirmation');
    expect(todo.heading).toBe('Un coinvolgimento proposto aspetta la tua conferma');
    expect(todo.action).toMatchObject({ kind: 'open_involvement', involvementId: r.body.id, taskId: task.detail.id });
    expect(auditHref({ ...todo.action, planId: null, engagementId: null, findingId: null, actionId: null, planItemId: null, userId: null })).toBe(`/verifiche/coinvolgimenti?coinvolgimento=${r.body.id}`);
  });

  it('separazione: chi propone non conferma, l’interessato non decide, chi non è ammesso riceve 403 SoD-AUD-5 con chi decide', async () => {
    const r = await api(U.franco, '/audit/involvements', 'POST', PROPOSAL(U.paolo));
    const path = `/audit/involvements/${r.body.id}/confirm`;
    const why = { rationale: 'Risulta dal verbale della riunione.' };
    const self = await api(U.franco, path, 'POST', why);
    expect(self.status).toBe(403);
    expect(self.body.error).toMatchObject({ code: 'SEGREGATION_OF_DUTIES', details: { rule: 'SoD-AUD-5' } });
    expect(self.body.error.message).toMatch(/Chi propone un coinvolgimento non lo conferma/);
    expect((await api(U.paolo, path, 'POST', why)).body.error.message).toMatch(/La persona interessata non decide/);
    const other = await api(U.laura, path, 'POST', why);
    expect(other.body.error.details.confirmers.map((c: Json) => c.id)).toEqual([U.roberto]);
    expect(auditError(new ApiError(403, 'SEGREGATION_OF_DUTIES', other.body.error.message, other.body.error.details))).toBe('Non decidi tu su questo coinvolgimento: lo conferma o lo respinge Roberto Lombardi (organo di vertice). Tu non devi fare nulla.');
    // motivazione corta → 400 prima di tutto
    expect((await api(U.roberto, path, 'POST', { rationale: 'ok' })).body.error.details.field).toBe('rationale');
  });

  it('chi è parte verificata non propone (SoD-AUD-5); gli altri ruoli non propongono per altri (403) ma dichiarano i propri', async () => {
    const owner = db.systems.get(SYS.selezioneCv)!.listItem;
    const was = owner.ownerId;
    owner.ownerId = U.laura;
    try {
      const r = await api(U.laura, '/audit/involvements', 'POST', PROPOSAL(U.paolo));
      expect(r.status).toBe(403);
      expect(r.body.error.details.rule).toBe('SoD-AUD-5');
      expect(auditError(new ApiError(403, r.body.error.code, r.body.error.message, r.body.error.details))).toMatch(/^Non puoi farlo tu su questo impiego: ne rispondi/);
    } finally {
      owner.ownerId = was;
    }
    const g = await api(U.giulia, '/audit/involvements', 'POST', PROPOSAL(U.paolo));
    expect(g.status).toBe(403);
    expect(g.body.error.message).toMatch(/ognuno può dichiarare i propri/);
    const mine = await api(U.giulia, '/audit/involvements', 'POST', PROPOSAL(U.giulia, SYS.analisi));
    expect(mine.status).toBe(201);
    expect(mine.body).toMatchObject({ status: 'confirmed', selfDeclared: true, effective: true, confirmers: [] });
  });

  it('conferma → conta; respinto → resta nella storia e non conta; osservazione una volta sola', async () => {
    const a = await api(U.franco, '/audit/involvements', 'POST', PROPOSAL(U.paolo));
    const b = await api(U.laura, '/audit/involvements', 'POST', { ...PROPOSAL(U.paolo, SYS.analisi), label: 'ha approvato la valutazione del rischio' });
    expect((await api(U.paolo, `/audit/involvements/${a.body.id}/observation`, 'POST', { note: 'Il parere era sulla versione precedente.' })).status).toBe(200);
    const twice = await api(U.paolo, `/audit/involvements/${a.body.id}/observation`, 'POST', { note: 'Ancora una cosa da dire.' });
    expect(twice.body.error.code).toBe('ALREADY_NOTED');
    expect((await api(U.franco, `/audit/involvements/${a.body.id}/observation`, 'POST', { note: 'Non è mio.' })).status).toBe(403);
    const ok = await api(U.roberto, `/audit/involvements/${a.body.id}/confirm`, 'POST', { rationale: 'Risulta dal verbale.' });
    expect(ok.body).toMatchObject({ target: 'record', decision: 'confirm', status: 'confirmed' });
    // proposto da Laura (Compliance): decide il CAIO non in conflitto, Franco
    expect(b.body.confirmers.map((c: Json) => c.id)).toEqual([U.franco]);
    const no = await api(U.franco, `/audit/involvements/${b.body.id}/reject`, 'POST', { rationale: 'Non risulta da nessun documento.' });
    expect(no.body).toMatchObject({ target: 'record', decision: 'reject', status: 'rejected' });
    expect((await api(U.franco, `/audit/involvements/${b.body.id}/confirm`, 'POST', { rationale: 'Ci ho ripensato.' })).body.error.code).toBe('NOTHING_TO_DECIDE');
    const list = normalizeInvolvements((await api(U.franco, '/audit/involvements')).body);
    expect(list.find((x) => x.id === a.body.id)).toMatchObject({ counts: true, confirmedByName: 'Roberto Lombardi', subjectNote: 'Il parere era sulla versione precedente.' });
    expect(list.find((x) => x.id === b.body.id)).toMatchObject({ counts: false, status: 'rejected', decisionReason: 'Non risulta da nessun documento.' });
    // le attività di conferma si sono chiuse
    expect(openTasks('audit_involvement_confirmation')).toHaveLength(0);
    // revoca: un proposto non si revoca; un respinto nemmeno
    const c = await api(U.franco, '/audit/involvements', 'POST', { ...PROPOSAL(U.paolo, SYS.supportoClienti) });
    expect((await api(U.laura, `/audit/involvements/${c.body.id}/revoke`, 'POST', { rationale: 'Registrato sull’impiego sbagliato.' })).body.error.code).toBe('INVOLVEMENT_NOT_CONFIRMED');
    expect((await api(U.franco, `/audit/involvements/${b.body.id}/revoke`, 'POST', { rationale: 'Registrato sull’impiego sbagliato.' })).body.error.code).toBe('INVOLVEMENT_REJECTED');
  });

  it('revoca a due persone: 202, il coinvolgimento resta valido finché il vertice non conferma; respinta → resta valido', async () => {
    const seeded = 'c7000000-0000-4000-8000-000000000001'; // Laura su Selezione CV, confermato
    const req = await api(U.franco, `/audit/involvements/${seeded}/revoke`, 'POST', { rationale: 'Il parere riguardava un altro impiego.' });
    expect(req.status).toBe(202);
    expect(req.body.confirmers.map((c: Json) => c.id)).toEqual([U.roberto]);
    let x = normalizeInvolvements((await api(U.roberto, '/audit/involvements')).body).find((i) => i.id === seeded)!;
    expect(x).toMatchObject({ counts: true, pending: 'revocation', canDecide: true, revocationRequest: { requestedByName: 'Franco Serra', reason: 'Il parere riguardava un altro impiego.' } });
    expect((await api(U.roberto, `/audit/involvements/${seeded}/reject`, 'POST', { rationale: 'Il verbale dice il contrario.' })).body.status).toBe('confirmed');
    // il vertice ora non ha più niente da decidere: non lo vede più; il CAIO sì, e può chiederne di nuovo la revoca
    expect((await api(U.roberto, '/audit/involvements')).body).toEqual([]);
    x = normalizeInvolvements((await api(U.franco, '/audit/involvements')).body).find((i) => i.id === seeded)!;
    expect(x).toMatchObject({ counts: true, pending: null, revocationRequest: null, canRevoke: true });
    // di nuovo, e questa volta il vertice conferma
    await api(U.franco, `/audit/involvements/${seeded}/revoke`, 'POST', { rationale: 'Il parere riguardava un altro impiego.' });
    const done = await api(U.roberto, `/audit/involvements/${seeded}/confirm`, 'POST', { rationale: 'Verificato: era un altro impiego.' });
    expect(done.body).toMatchObject({ target: 'revocation', decision: 'confirm' });
    expect(done.body.revokedAt).toBeTruthy();
    x = normalizeInvolvements((await api(U.franco, '/audit/involvements')).body).find((i) => i.id === seeded)!;
    expect(x).toMatchObject({ counts: false, revocationReason: 'Il parere riguardava un altro impiego.', revokedByName: 'Roberto Lombardi' });
  });

  it('tetto: al più 10 proposte o revoche in attesa per chi le apre → 409 INVOLVEMENT_PENDING_LIMIT', async () => {
    const people = [U.paolo, U.davide, U.chiara, U.sara, U.rinaldi];
    const sys = [SYS.selezioneCv, SYS.analisi];
    let last = { status: 0, body: {} as Json };
    for (let i = 0; i < 11; i++) {
      last = await api(U.laura, '/audit/involvements', 'POST', { ...PROPOSAL(people[i % 5], sys[Math.floor(i / 5) % 2]), label: `ha dato il parere numero ${i + 1}` });
      if (last.status !== 201) break;
    }
    expect(last.status).toBe(409);
    expect(last.body.error).toMatchObject({ code: 'INVOLVEMENT_PENDING_LIMIT', details: { limit: 10 } });
    expect(auditError(new ApiError(409, 'INVOLVEMENT_PENDING_LIMIT', last.body.error.message, last.body.error.details))).toMatch(/Quando una seconda persona avrà deciso potrai proporne altre/);
    // auto-dichiarazione: niente tetto
    expect((await api(U.laura, '/audit/involvements', 'POST', PROPOSAL(U.laura, SYS.analisi))).status).toBe(201);
  });

  it('gli altri ruoli vedono solo ciò che li riguarda o che devono decidere (200, non 403)', async () => {
    expect((await api(U.giulia, '/audit/involvements')).body).toEqual([]);
    await api(U.franco, '/audit/involvements', 'POST', PROPOSAL(U.giulia, SYS.analisi));
    const g = (await api(U.giulia, '/audit/involvements')).body;
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ userId: U.giulia, canObserve: true, canDecide: false });
    expect((await api(U.roberto, '/audit/involvements')).body.map((x: Json) => x.userId)).toEqual([U.giulia]);
  });
});

describe('audit-0.4.0 · 2. un coinvolgimento effettivo conta subito sulle verifiche aperte', () => {
  it('dichiarato da sé da chi è in squadra (anche già dichiarato indipendente): torna «non indipendente», chi valuta riceve l’attività di escluderlo', async () => {
    expect((await api(U.elena, `/audit/engagements/${AU.engCv}/team`, 'POST', { userId: U.paolo })).status).toBe(201);
    expect((await api(U.paolo, `/audit/engagements/${AU.engCv}/independence`, 'POST', DECL)).status).toBe(200);
    const r = await api(U.paolo, '/audit/involvements', 'POST', PROPOSAL(U.paolo));
    expect(r.body).toMatchObject({ status: 'confirmed', effective: true, affectedEngagements: ['VER-2026-002'] });
    const v = (await api(U.franco, `/audit/engagements/${AU.engCv}`)).body;
    expect(v.independence.declarations.find((d: Json) => d.userId === U.paolo).effectiveOutcome).toBe('not_independent');
    expect(v.nextStep).toMatchObject({ heading: 'Escludi Paolo Greco dalla verifica', primaryAction: { kind: 'exclude_member', userId: U.paolo } });
    const t = openTasks('audit_independence_assessment').find((x) => x.detail.auditEngagementId === AU.engCv)!;
    expect(t.detail.assigneeId).toBe(U.franco);
    expect(t.detail.title).toMatch(/Escludere Paolo Greco dalla verifica VER-2026-002/);
    expect(auDb.engagements.get(AU.engCv)!.history.some((h) => h.action === 'audit.independence_conflict_registered')).toBe(true);
    // il CAIO lo esclude; l'attività si chiude
    const ex = await api(U.franco, `/audit/engagements/${AU.engCv}/independence/${U.paolo}/assessment`, 'POST', { decision: 'exclude', rationale: 'Ha dato il parere sulla classificazione.' });
    expect(ex.status).toBe(200);
    expect(db.tasks.get(t.detail.id)!.detail.status).toBe('done');
    expect(auDb.engagements.get(AU.engCv)!.teamIds).not.toContain(U.paolo);
  });

  it('si esclude anche chi non ha ancora dichiarato, se il registro mostra un conflitto (senza dichiarazione: solo esclusione)', async () => {
    expect((await api(U.elena, `/audit/engagements/${AU.engCv}/team`, 'POST', { userId: U.paolo })).status).toBe(201);
    const path = `/audit/engagements/${AU.engCv}/independence/${U.paolo}/assessment`;
    // senza conflitto e senza dichiarazione: 400
    expect((await api(U.elena, path, 'POST', { decision: 'exclude', rationale: 'Meglio di no, per prudenza.' })).body.error.details.field).toBe('userId');
    await api(U.paolo, '/audit/involvements', 'POST', PROPOSAL(U.paolo));
    const v = (await api(U.elena, `/audit/engagements/${AU.engCv}`)).body;
    expect(v.nextStep.primaryAction).toMatchObject({ kind: 'exclude_member' });
    const ex = await api(U.elena, path, 'POST', { decision: 'exclude', rationale: 'Risulta il suo parere sulla classificazione.' });
    expect(ex.status).toBe(200);
    expect(ex.body.engagement.independence.assessments).toEqual([expect.objectContaining({ userId: U.paolo, decision: 'excluded' })]);
    // la pagina lo dice
    renderApp(`/verifiche/incarichi/${AU.engCv}`, U.elena);
    expect(await screen.findByText(/escluso dalla squadra prima di dichiarare/)).toBeInTheDocument();
  });

  it('dopo il passo «Indipendenza» la verifica ci torna', async () => {
    const e = auDb.engagements.get(AU.engCv)!;
    expect(e.status).toBe('criteria');
    e.teamIds.push(U.paolo);
    e.declarations.push({ ...DECL, userId: U.paolo, otherLinks: 'nessuno', competenceNote: null, autoCheck: [], outcome: 'independent', declaredAt: new Date().toISOString(), assessment: null });
    const r = await api(U.paolo, '/audit/involvements', 'POST', PROPOSAL(U.paolo));
    expect(r.body.affectedEngagements).toEqual(['VER-2026-002']);
    expect(e.status).toBe('independence');
    expect(e.history.some((h) => /La verifica torna al passo «Indipendenza»/.test(h.summary))).toBe(true);
  });
});

describe('audit-0.4.0 · 3. chi conduce escluso: passaggio o annullamento', () => {
  it('con un altro auditor indipendente la verifica passa a lui (si torna all’indipendenza se non ha dichiarato)', async () => {
    const extra = { id: '20000000-0000-4000-8000-0000000000aa', name: 'Marta Esterna', role: 'auditor', jobTitle: 'Auditor esterna', tenantId: USERS.find((u) => u.id === U.elena)!.tenantId, tenantName: 'Alfa' };
    USERS.push(extra);
    try {
      await api(U.elena, '/audit/involvements', 'POST', PROPOSAL(U.elena));
      const r = await api(U.elena, `/audit/engagements/${AU.engCv}/independence/${U.elena}/assessment`, 'POST', { decision: 'exclude', rationale: 'Ho dato il parere sulla classificazione.' });
      expect(r.status).toBe(200);
      const e = auDb.engagements.get(AU.engCv)!;
      // la dichiarazione di Elena l'aveva riportata al passo «Indipendenza»: chi subentra dichiara lì
      expect(e.status).toBe('independence');
      expect(e.leadAuditorId).toBe(extra.id);
      const h = e.history.find((x) => x.action === 'audit.lead_handed_over')!;
      expect(h.summary).toBe('La verifica passa a Marta Esterna: Elena Marchi, che conduceva, è stato escluso per un legame o un conflitto');
      expect(db.tasks.get(e.stepTaskId!)!.detail.assigneeId).toBe(extra.id);
      renderApp(`/verifiche/incarichi/${AU.engCv}`, U.franco);
      expect(await screen.findByText('La verifica ha cambiato chi la conduce.')).toBeInTheDocument();
    } finally {
      USERS.splice(USERS.indexOf(extra), 1);
    }
  });

  // audit-0.5.0 (T-193): senza nessuno la verifica si SOSPENDE (non si annulla più da sola); l'annullamento è a parte (AssuranceV050)
  it('senza nessuno resta sospesa: niente si chiude e la verifica anticipata non torna da avviare', async () => {
    const e = auDb.engagements.get(AU.engCv)!;
    const early = incDb.actions.get(e.originRef!)!;
    await api(U.elena, '/audit/involvements', 'POST', PROPOSAL(U.elena));
    // il dialogo lo dice prima
    const { user } = renderApp(`/verifiche/incarichi/${AU.engCv}`, U.elena);
    await user.click(await screen.findByRole('button', { name: 'Escluditi dalla verifica' }));
    const dlg = await screen.findByRole('dialog');
    expect(dlg).toHaveTextContent(/passa a un altro auditor indipendente/);
    expect(dlg).toHaveTextContent(/Se non c’è nessuno, la verifica resta sospesa/);
    await user.type(within(dlg).getByLabelText('Perché lo escludi'), 'Ho dato il parere sulla classificazione.');
    await user.click(within(dlg).getByRole('button', { name: 'Escludi e passa la verifica' }));
    expect(e.status).toBe('suspended');
    expect(early.history.some((h: Json) => h.action === 'action.early_verification_reopened')).toBe(false);
    expect(e.history.some((h) => h.action === 'audit.engagement_suspended')).toBe(true);
  });
});

describe('audit-0.4.0 · 4-5. attività del vertice e ricorrenze', () => {
  it('alla terza ricorrenza il rilievo sale al CAIO (o al vertice), con l’attività che si completa motivando (≥ 20)', async () => {
    expect((await api(U.rinaldi, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'action', ownerId: U.giulia, dueDate: plus(today(), 10), rationale: 'Aggiorniamo il registro delle modifiche' })).status).toBe(200);
    const f = auDb.findings.get(AU.findingObs)!;
    const a = incDb.actions.get(AU.findingObs)!;
    // il CAIO ha fatto parte della verifica: sale al vertice
    auDb.engagements.get(AU.engAnalisi)!.excludedIds = [U.franco];
    f.recurrenceCount = 2;
    f.recurrent = true;
    a.proofs.push({ documentId: 'p-9', filename: 'registro.xlsx', sha256: 'c'.repeat(64), mimeType: 'text/plain', sizeBytes: 10, uploadedBy: U.giulia, uploadedAt: new Date().toISOString(), note: null });
    expect((await api(U.giulia, `/actions/${a.id}/declare-done`, 'POST', { rationale: 'Registro aggiornato con il cambio di marzo.' })).status).toBe(200);
    expect((await api(U.elena, `/actions/${a.id}/verify`, 'POST', { outcome: 'recurrent', rationale: 'Il registro si è fermato di nuovo al cambio di versione.' })).status).toBe(200);
    expect(f.recurrenceCount).toBe(3);
    expect(f.recurrenceEscalatedAt).toBeTruthy();
    const t = openTasks('audit_recurrence_escalation')[0];
    expect(t.detail).toMatchObject({ assigneeId: U.roberto, auditFindingId: f.id });
    expect(a.history.some((h: Json) => h.action === 'finding.recurrence_escalated')).toBe(true);
    const row = (await api(U.franco, `/audit/findings/${f.id}`)).body;
    expect(row).toMatchObject({ recurrenceCount: 3 });
    // il vertice lo trova tra le cose da fare
    const todo = (await api(U.roberto, '/audit/overview')).body.todo.find((x: Json) => x.kind === 'audit_recurrence_escalation');
    expect(todo.heading).toBe('Un rilievo si ripresenta: decidi come intervenire');
    // si completa con una motivazione di almeno 20 caratteri
    expect((await api(U.roberto, `/tasks/${t.detail.id}/complete`, 'POST', { rationale: 'Troppo corta' })).body.error.details.field).toBe('rationale');
    expect((await api(U.roberto, `/tasks/${t.detail.id}/complete`, 'POST', { rationale: 'Cambiamo il responsabile del registro e cerchiamo la causa vera.' })).status).toBe(200);
    // la pagina del rilievo lo dice
    renderApp(`/verifiche/rilievi/${f.id}`, U.franco);
    expect(await screen.findByText(/Si è ripresentato 3 volte: la correzione da sola non tiene/)).toBeInTheDocument();
  });

  it('in «Le mie attività» il vertice legge che cosa decidere e non riceve un collegamento a un rilievo che non può aprire', async () => {
    const f = auDb.findings.get(AU.findingObs)!;
    auDb.engagements.get(AU.engAnalisi)!.excludedIds = [U.franco];
    f.recurrenceCount = 2;
    expect((await api(U.rinaldi, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'action', ownerId: U.giulia, dueDate: plus(today(), 10), rationale: 'Aggiorniamo il registro delle modifiche' })).status).toBe(200);
    const a = incDb.actions.get(AU.findingObs)!;
    a.proofs.push({ documentId: 'p-9', filename: 'registro.xlsx', sha256: 'c'.repeat(64), mimeType: 'text/plain', sizeBytes: 10, uploadedBy: U.giulia, uploadedAt: new Date().toISOString(), note: null });
    await api(U.giulia, `/actions/${a.id}/declare-done`, 'POST', { rationale: 'Registro aggiornato con il cambio di marzo.' });
    await api(U.elena, `/actions/${a.id}/verify`, 'POST', { outcome: 'recurrent', rationale: 'Il registro si è fermato di nuovo al cambio di versione.' });
    const t = openTasks('audit_recurrence_escalation')[0];
    renderApp(`/attivita/${t.detail.id}`, U.roberto);
    expect(await screen.findByText(/la terza ricorrenza sale a chi governa il programma \(o al vertice\)/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Apri il rilievo' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Registra la decisione' })).toBeInTheDocument();
  });

  it('accettazione del rischio che spetta solo al vertice: attività audit_risk_acceptance, chiusa da qualsiasi decisione', async () => {
    // il CAIO risponde dell'impiego: accetta il rischio solo il vertice
    const sys = db.systems.get(SYS.analisi)!.listItem;
    const was = sys.ownerId;
    sys.ownerId = U.franco;
    try {
      await api(U.franco, `/audit/findings/${AU.findingObs}`); // una lettura qualunque: il server riallinea le attività alla prossima scrittura
      expect((await api(U.elena, `/audit/engagements/${AU.engAnalisi}`)).status).toBe(200);
      // una scrittura qualsiasi ricalcola le attività
      await api(U.franco, '/audit/involvements', 'POST', PROPOSAL(U.franco, SYS.supportoClienti));
      const t = openTasks('audit_risk_acceptance')[0];
      expect(t.detail).toMatchObject({ assigneeId: U.roberto, auditFindingId: AU.findingObs });
      expect((await api(U.roberto, `/tasks/${t.detail.id}/complete`, 'POST', {})).body.error.code).toBe('COMPLETE_FROM_OBJECT');
      const dec = await api(U.franco, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'action', ownerId: U.giulia, dueDate: plus(today(), 10), rationale: 'Aggiorniamo il registro delle modifiche' });
      expect(dec.status).toBe(200);
      expect(db.tasks.get(t.detail.id)!.detail.status).toBe('done');
    } finally {
      sys.ownerId = was;
    }
  });
});

describe('audit-0.4.0 · 6. quasi-duplicati dei criteri', () => {
  it('stesse parole in un altro ordine, senza accenti o con lettere cirilliche → 400 criteria', async () => {
    const e = auDb.engagements.get(AU.engCv)!;
    const base = e.criteria.map((c) => ({ key: c.key, description: c.description, expectedEvidence: c.expectedEvidence }));
    const first = e.criteria[0].description;
    const shuffled = first.split(' ').reverse().join(' ');
    const r1 = await api(U.elena, `/audit/engagements/${AU.engCv}/criteria`, 'PUT', { criteria: [...base, { description: shuffled, expectedEvidence: 'Prova' }] });
    expect(r1.status).toBe(400);
    expect(r1.body.error.details.field).toBe('criteria');
    expect(r1.body.error.message).toMatch(/esiste già: indicalo con la sua chiave/);
    const two = [{ description: 'Le istruzioni d’uso sono aggiornate', expectedEvidence: 'Istruzioni' }, { description: 'LE ISTRUZIONI D’USO SONO AGGIORNАTE!', expectedEvidence: 'Istruzioni' }]; // «А» cirillica
    const r2 = await api(U.elena, `/audit/engagements/${AU.engCv}/criteria`, 'PUT', { criteria: [...base, ...two] });
    expect(r2.status).toBe(400);
    expect(r2.body.error.message).toBe('Due criteri hanno lo stesso testo');
  });
});

describe('audit-0.4.0 · 8. persone disattivate (T-191)', () => {
  it('disattivare chi conduce senza un altro auditor sospende la verifica (audit-0.5.0); la conferma di un coinvolgimento passa alla prossima persona ammessa', async () => {
    const r = await api(U.franco, '/audit/involvements', 'POST', PROPOSAL(U.paolo));
    // prima decide il vertice (nessun altro CAIO); il vertice viene disattivato → nessuno è ammesso, e la storia lo dice
    onUserDisabled(U.roberto, U.franco); // come POST /users/:id/disable (che chiede una sessione d'amministratore recente)
    const x = auDb.involvements.find((i) => i.id === r.body.id)!;
    expect(x.status).toBe('proposed');
    expect(db.systems.get(SYS.selezioneCv)!.audit.some((h: Json) => h.action === 'audit.involvement_confirmer_missing' || h.action === 'audit.involvement_confirmer_recomputed')).toBe(true);
    inactiveUsers.delete(U.roberto);
    onUserDisabled(U.elena, U.franco);
    expect(auDb.engagements.get(AU.engCv)!.status).toBe('suspended');
    cleanup();
  });
});

describe('audit-0.4.0 · 8b. chi conduce disattivato oltre l’indipendenza: passa e si torna al passo «Indipendenza»', () => {
  it('con un altro auditor: la verifica passa a lui e torna all’indipendenza (non ha dichiarato)', () => {
    const extra = { id: '20000000-0000-4000-8000-0000000000ab', name: 'Marta Esterna', role: 'auditor', jobTitle: null, tenantId: USERS.find((u) => u.id === U.elena)!.tenantId, tenantName: 'Alfa' };
    USERS.push(extra);
    try {
      const e = auDb.engagements.get(AU.engCv)!;
      expect(e.status).toBe('criteria');
      onUserDisabled(U.elena, U.franco);
      expect(e.leadAuditorId).toBe(extra.id);
      expect(e.status).toBe('independence');
      expect(e.history.find((h) => h.action === 'audit.lead_handed_over')!.summary).toBe('La verifica passa a Marta Esterna: Elena Marchi, che conduceva, è disattivato. Prima di continuare dichiara la propria indipendenza (si torna al passo «Indipendenza»)');
    } finally {
      USERS.splice(USERS.indexOf(extra), 1);
    }
  });
});

describe('audit-0.4.0 · pagina «Coinvolgimenti»', () => {
  it('il vertice apre il coinvolgimento dall’attività, legge perché tocca a lui e conferma con una motivazione', async () => {
    const r = await api(U.franco, '/audit/involvements', 'POST', PROPOSAL(U.paolo));
    const task = openTasks('audit_involvement_confirmation')[0];
    const { user } = renderApp(`/attivita/${task.detail.id}`, U.roberto);
    const link = await screen.findByRole('link', { name: 'Rispondi sul coinvolgimento' });
    expect(link).toHaveAttribute('href', `/verifiche/coinvolgimenti?coinvolgimento=${r.body.id}`);
    expect(screen.getByText(/tocca a te perché decide una seconda persona, mai chi propone/)).toBeInTheDocument();
    cleanup();

    renderApp(`/verifiche/coinvolgimenti?coinvolgimento=${r.body.id}`, U.roberto);
    const list = await screen.findByRole('list', { name: 'Coinvolgimenti da decidere per te' });
    const row = within(list).getByText(/Paolo Greco · Selezione CV/).closest('li')!;
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(row).toHaveTextContent('Proposta da confermare: Franco Serra lo propone. Finché non decidi non conta.');
    expect(screen.getByText(/Decidi tu perché chi propone non conferma mai/)).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Conferma' }));
    const dlg = await screen.findByRole('dialog', { name: 'Conferma il coinvolgimento proposto' });
    expect(dlg).toHaveTextContent(/Da ora conta: la persona non potrà verificare l’impiego per 24 mesi/);
    await user.type(within(dlg).getByLabelText('Motivazione'), 'Risulta dal verbale della riunione.');
    await user.click(within(dlg).getByRole('button', { name: 'Conferma' }));
    await screen.findByText('Niente da decidere per te.');
    expect(auDb.involvements.find((x) => x.id === r.body.id)!.status).toBe('confirmed');
  });

  it('chi propone legge che ora decide il vertice e che non deve fare nulla; la persona interessata può aggiungere la sua osservazione', async () => {
    const { user } = renderApp('/verifiche/coinvolgimenti', U.franco);
    await user.click(await screen.findByRole('button', { name: 'Proponi il coinvolgimento di un’altra persona' }));
    const dlg = await screen.findByRole('dialog', { name: 'Proponi il coinvolgimento di un’altra persona' });
    await user.selectOptions(within(dlg).getByLabelText('Impiego'), SYS.analisi);
    await user.selectOptions(await within(dlg).findByLabelText('Persona coinvolta'), U.giulia);
    await user.selectOptions(within(dlg).getByLabelText('Tipo di coinvolgimento'), 'approver');
    await user.type(within(dlg).getByLabelText('Che cosa ha fatto'), 'ha approvato la valutazione del rischio');
    await user.click(within(dlg).getByRole('button', { name: 'Proponi' }));
    const done = await screen.findByRole('dialog', { name: 'Proposta registrata: ora decide una seconda persona' });
    expect(done).toHaveTextContent('Non conta ancora.');
    expect(done).toHaveTextContent(/Ora tocca a Roberto Lombardi \(organo di vertice\).*Tu non devi fare nulla/);
    await user.click(within(done).getByRole('button', { name: 'Chiudi' }));
    const waiting = await screen.findByRole('list', { name: 'Coinvolgimenti in attesa di conferma' });
    expect(waiting).toHaveTextContent('Può confermarlo o respingerlo Roberto Lombardi (organo di vertice).');
    expect(waiting).toHaveTextContent('L’hai chiesto tu: chi propone non conferma. Non devi fare nulla.');
    cleanup();

    const g = renderApp('/verifiche/coinvolgimenti', U.giulia);
    expect(await screen.findByText('Ti riguarda.')).toBeInTheDocument();
    await g.user.click(screen.getAllByRole('button', { name: 'Aggiungi la tua osservazione' })[0]);
    const obs = await screen.findByRole('dialog', { name: 'Aggiungi la tua osservazione' });
    await g.user.type(within(obs).getByLabelText('La tua osservazione'), 'Ho approvato solo la prima versione.');
    await g.user.click(within(obs).getByRole('button', { name: 'Registra l’osservazione' }));
    expect(await screen.findByText(/Osservazione di te: «Ho approvato solo la prima versione\.»/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Aggiungi la tua osservazione' })).not.toBeInTheDocument();
    // chi non propone non ha il pulsante di proposta
    expect(screen.queryByRole('button', { name: /Proponi il coinvolgimento/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dichiara un tuo coinvolgimento' })).toBeInTheDocument();
  });

  it('la richiesta di revoca dice che vale solo con la conferma di una seconda persona', async () => {
    const { user } = renderApp('/verifiche/coinvolgimenti', U.franco);
    const list = await screen.findByRole('list', { name: 'Coinvolgimenti in vigore' });
    await user.click(within(list).getByRole('button', { name: /Chiedi la revoca del coinvolgimento di Laura Conti/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Chiedi la revoca del coinvolgimento' });
    expect(dlg).toHaveTextContent(/vale solo quando la conferma una seconda persona/);
    await user.type(within(dlg).getByLabelText('Perché va revocato'), 'Il parere riguardava un altro impiego.');
    await user.click(within(dlg).getByRole('button', { name: 'Chiedi la revoca' }));
    const waiting = await screen.findByRole('list', { name: 'Coinvolgimenti in attesa di conferma' });
    expect(waiting).toHaveTextContent(/Revoca chiesta: da Franco Serra/);
  });

  it('i messaggi d’errore nuovi sono in parole semplici', () => {
    expect(auditError(new ApiError(409, 'REVOCATION_PENDING', 'x'))).toMatch(/^La revoca di questo coinvolgimento è già chiesta/);
    expect(auditError(new ApiError(409, 'INVOLVEMENT_NOT_CONFIRMED', 'x'))).toMatch(/non si revoca, si conferma o si respinge/);
    expect(auditError(new ApiError(409, 'INVOLVEMENT_REJECTED', 'x'))).toMatch(/respinto e non conta/);
    expect(auditError(new ApiError(409, 'NOTHING_TO_DECIDE', 'x'))).toMatch(/qualcun altro ha già deciso/);
    expect(auditError(new ApiError(409, 'ALREADY_NOTED', 'x'))).toMatch(/se ne aggiunge una sola/);
  });
});
