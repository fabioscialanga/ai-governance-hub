import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderApp } from '../../test/render';
import { SYS, U } from '../../mocks/data';
import { AU, auDb } from '../../mocks/audit';
import { ApiError } from '../../api/client';
import { normalizeEngagement, normalizeFinding } from '../../api/assurance';
import { auditError } from './assuranceText';

/* audit-0.2.0 (docs/contratto-api-verifiche.md, V.14 e V.15): il frontend e il server finto seguono il backend. */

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

describe('audit-0.2.0 · regole più severe (server finto come il backend)', () => {
  it('1. una bozza ritirata non si cancella: sparisce (404) e la storia la vede solo la squadra', async () => {
    const e = auDb.engagements.get(AU.engCv)!;
    e.status = 'reporting';
    e.documents.push({ id: 'doc-t', title: 'Tempi d’esame', filename: 't.pdf', uploadedBy: U.elena, uploadedAt: new Date().toISOString(), requestId: null });
    const f = await api(U.elena, `/audit/engagements/${AU.engCv}/findings`, 'POST', {
      criterionKey: e.criteria[0].key, title: 'Rilievo da ritirare', fact: 'Un fatto scritto per prova, abbastanza lungo.', evidenceDocumentIds: ['doc-t'], grade: 'observation', proposedClosureCriterion: 'Qualcosa di misurabile',
    });
    expect(f.status).toBe(201);
    const id = f.body.finding.id;
    const del = await fetch(`http://localhost/api/v1/audit/findings/${id}`, { method: 'DELETE', headers: { 'X-Demo-User': U.elena } });
    expect(del.status).toBe(204);
    expect(auDb.findings.get(id)!.state).toBe('withdrawn');
    expect((await api(U.elena, `/audit/findings/${id}`)).status).toBe(404);
    const team = (await api(U.elena, `/audit/engagements/${AU.engCv}`)).body;
    expect(team.history.map((h: Json) => h.action)).toEqual(expect.arrayContaining(['audit.finding_drafted', 'audit.finding_withdrawn']));
    expect(team.findings).toHaveLength(0);
    const owner = (await api(U.giulia, `/audit/engagements/${AU.engCv}`)).body;
    expect(owner.history.some((h: Json) => ['audit.finding_drafted', 'audit.finding_withdrawn'].includes(h.action))).toBe(false);
    // la squadra legge che cosa fa «Ritira»
    renderApp(`/verifiche/incarichi/${AU.engCv}`, U.elena);
    expect(await screen.findByText(/Nessun rilievo nel rapporto|Le bozze le vede solo la squadra/)).toBeInTheDocument();
  });

  it('2. SoD-AUD-3: chi è nella squadra non decide, nemmeno il CAIO; il messaggio dice chi decide', async () => {
    auDb.engagements.get(AU.engAnalisi)!.teamIds.push(U.franco);
    const f = (await api(U.franco, `/audit/findings/${AU.findingObs}`)).body;
    expect(f.permissions).toMatchObject({ canDecideAction: false, canAcceptRisk: false });
    const r = await api(U.franco, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'risk_acceptance', until: plus(today(), 30), rationale: 'x'.repeat(40) });
    expect(r.status).toBe(403);
    expect(r.body.error.details.rule).toBe('SoD-AUD-3');
    expect(auditError(err(403, 'SEGREGATION_OF_DUTIES', { rule: 'SoD-AUD-3' }))).toMatch(/chi è nella squadra della verifica.*Decide il responsabile dell’impiego, oppure il CAIO/);
  });

  it('4. accettazione del rischio sul rilievo: da domani, non da oggi', async () => {
    const oggi = await api(U.franco, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'risk_acceptance', until: today(), rationale: 'Accettiamo il rischio fino al cambio del fornitore.' });
    expect(oggi.status).toBe(400);
    expect(oggi.body.error.details.field).toBe('until');
    expect(auditError(err(400, 'VALIDATION_ERROR', { field: 'until' }))).toBe('Fino a quando: scegli una data da domani a 12 mesi da oggi.');
    const ok = await api(U.franco, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'risk_acceptance', until: plus(today(), 1), rationale: 'Accettiamo il rischio fino al cambio del fornitore.' });
    expect(ok.status).toBe(200);
  });

  it('4bis. un’azione da rilievo, aperta: dal registro azioni il rischio non si accetta (409 DECIDE_FROM_FINDING)', async () => {
    expect((await api(U.rinaldi, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'action', dueDate: plus(today(), 10), rationale: 'Aggiorniamo il registro delle modifiche' })).status).toBe(200);
    const a = (await api(U.franco, `/actions/${AU.findingObs}`)).body;
    expect(a.status).toBe('open');
    expect(a.allowedActions).not.toContain('accept_risk');
    const reg = await api(U.franco, `/actions/${AU.findingObs}/accept-risk`, 'POST', { rationale: 'Accettiamo il rischio per ora.', until: plus(today(), 30) });
    expect(reg.status).toBe(409);
    expect(reg.body.error.code).toBe('DECIDE_FROM_FINDING');
    expect(auditError(err(409, 'DECIDE_FROM_FINDING'))).toMatch(/il rischio si accetta dalla pagina del rilievo/);
  });

  it('5. chi esegue l’azione non è un auditor né il board', async () => {
    const r = await api(U.rinaldi, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'action', ownerId: U.elena, dueDate: plus(today(), 10), rationale: 'Aggiorniamo il registro delle modifiche' });
    expect(r.status).toBe(400);
    expect(r.body.error.details.field).toBe('ownerId');
    expect(auditError(err(400, 'VALIDATION_ERROR', { field: 'ownerId' }))).toMatch(/non può essere un auditor né un componente del vertice/);
  });

  it('6. finestra al più 366 giorni; piano per l’anno in corso o successivo', async () => {
    const from = plus(today(), 1);
    const long = await api(U.elena, '/audit/engagements', 'POST', { systemId: SYS.smarthub, windowFrom: from, windowTo: plus(from, 367) });
    expect(long.status).toBe(400);
    expect(long.body.error.details.field).toBe('windowTo');
    const back = await api(U.elena, '/audit/engagements', 'POST', { systemId: SYS.smarthub, windowFrom: from, windowTo: plus(from, -1) });
    expect(back.body.error.details.field).toBe('windowTo');
    const old = await api(U.elena, '/audit/plans', 'POST', { year: Number(today().slice(0, 4)) - 1 });
    expect(old.status).toBe(400);
    expect(old.body.error.details.field).toBe('year');
    expect(auditError(err(400, 'VALIDATION_ERROR', { field: 'year' }))).toBe('Il piano si prepara per l’anno in corso o per uno successivo.');
  });

  it('9. non pertinenza accettata: resta, confermata, con chi l’ha valutata; la pagina dice «accettata»', async () => {
    expect((await api(U.rinaldi, `/audit/findings/${AU.findingObs}/decision`, 'POST', { decision: 'not_pertinent', rationale: 'Il criterio C-2 riguarda il registro del fornitore, non il nostro' })).status).toBe(202);
    const pending = (await api(U.rinaldi, `/audit/findings/${AU.findingObs}`)).body;
    expect(pending.pertinence).toMatchObject({ status: 'pending', reviewerName: 'Elena Marchi' });
    expect((await api(U.elena, `/audit/findings/${AU.findingObs}/pertinence`, 'POST', { accept: true, rationale: 'Il criterio non riguarda il registro interno' })).status).toBe(200);
    const done = (await api(U.franco, `/audit/findings/${AU.findingObs}`)).body;
    expect(done.pertinence).toMatchObject({ status: 'confirmed', reviewerName: 'Elena Marchi' });
    expect(normalizeFinding(done).pertinence?.status).toBe('confirmed');
    renderApp(`/verifiche/rilievi/${AU.findingObs}`, U.franco);
    expect(await screen.findByText(/accettata da Elena Marchi/)).toBeInTheDocument();
    expect(screen.queryByText(/respinta/)).not.toBeInTheDocument();
  });

  it('messaggi chiari per i nuovi errori', () => {
    expect(auditError(err(409, 'TEAM_LIMIT'))).toMatch(/La squadra è al completo/);
    expect(auditError(err(409, 'REQUEST_LIMIT'))).toMatch(/50 richieste di prove aperte/);
    expect(auditError(err(409, 'FINDING_LIMIT'))).toMatch(/100 rilievi/);
    expect(auditError(err(409, 'ORIGIN_CLOSED'))).toMatch(/non è più da fare/);
    expect(auditError(err(409, 'NO_APPROVER'))).toMatch(/Non c’è nessuno che possa approvare il piano/);
    expect(auditError(err(409, 'NO_REVIEWER'))).toMatch(/Non c’è un auditor attivo/);
    expect(auditError(err(429, 'UPLOAD_QUOTA_EXCEEDED', { scope: 'user' }))).toMatch(/nelle ultime 24 ore/);
    expect(auditError(err(429, 'UPLOAD_QUOTA_EXCEEDED', { scope: 'tenant' }))).toMatch(/L’organizzazione ha esaurito lo spazio/);
    expect(auditError(err(415, 'UNSUPPORTED_MEDIA_TYPE'))).toMatch(/Questo tipo di file non è ammesso/);
    expect(auditError(err(400, 'VALIDATION_ERROR', { field: 'windowTo' }, 'La finestra del lavoro sul campo dura al più un anno'))).toBe('La finestra del lavoro sul campo dura al più un anno.');
  });
});

describe('audit-0.2.0 · campi in più', () => {
  it('12. indipendenza: che cosa la piattaforma ha controllato da sola e che cosa no', async () => {
    const v = (await api(U.elena, `/audit/engagements/${AU.engCv}`)).body;
    // audit-0.5.0 (V.18 punto 1): solo atti propri (non più incarichi di revisore, titolarità della sospensione, azioni assegnate)
    expect(v.independence.derivedFrom).toHaveLength(5);
    expect(v.independence.notDerivable).toEqual(['pareri sulla classificazione AI Act (si registrano in «Coinvolgimenti»)', 'approvazione della valutazione del rischio (si registra in «Coinvolgimenti»)', 'legami personali o economici (li dichiara la persona; se ce ne sono, li valuta il CAIO o il vertice)']);
    const n = normalizeEngagement(v);
    expect(n.independence.notDerivable).toHaveLength(3);
    expect(normalizeEngagement({ id: 'x' }).independence.derivedFrom).toEqual([]);
    renderApp(`/verifiche/incarichi/${AU.engCv}`, U.elena);
    const col = (await screen.findByText('Che cosa la piattaforma ha controllato da sola')).closest('.aud-sources') as HTMLElement;
    expect(within(col).getByText('ruolo di CAIO (governa il programma)')).toBeInTheDocument();
    expect(within(col).getByText('Che cosa non può vedere: lo dichiari tu')).toBeInTheDocument();
    expect(within(col).getByText('legami personali o economici (li dichiara la persona; se ce ne sono, li valuta il CAIO o il vertice)')).toBeInTheDocument();
  });

  it('13. rilievo ricorrente: etichetta nella pagina e nella dashboard', async () => {
    auDb.findings.get(AU.findingObs)!.recurrent = true;
    expect((await api(U.franco, `/audit/findings/${AU.findingObs}`)).body.recurrent).toBe(true);
    expect((await api(U.franco, '/dashboard')).body.assurance.findings.recurrent).toBe(1);
    renderApp(`/verifiche/rilievi/${AU.findingObs}`, U.rinaldi);
    expect(await screen.findByText('ricorrente')).toBeInTheDocument();
  });

  it('il CAIO accetta il rischio da domani: la data minima del modulo è domani', async () => {
    const { user } = renderApp(`/verifiche/rilievi/${AU.findingObs}`, U.franco);
    await user.click(await screen.findByRole('radio', { name: /Accettiamo il rischio/ }));
    expect(screen.getByLabelText('Fino al')).toHaveAttribute('min', plus(today(), 1));
  });
});
