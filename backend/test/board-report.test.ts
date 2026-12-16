/**
 * Relazione al vertice (contratto `docs/contratto-api-report.md`, migrazione 0041): ciclo completo e attacchi.
 * Preparazione (Laura, Compliance) → revisione (Franco, CAIO, scelto dal server) → seduta (Roberto, vertice) →
 * approvazione; altro tenant, ruolo sbagliato, parte in causa (chi prepara non rivede né decide), vertice che legge
 * prima dell'invio, doppio invio concorrente, campi del server mandati dal cliente, immutabilità nel database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, TASK, TENANT, TEST_ADMIN_DB, USER } from './helpers.js';
import { boardHash } from '../src/domain/board-report.js';

let app: FastifyInstance;
let admin: pg.Pool;
const sql = async (q: string, params: unknown[] = []) => (await admin.query(q, params)).rows;

const MEETING = '2026-12-22';
const PERIOD = { meetingDate: MEETING, periodFrom: '2026-10-01', periodTo: '2026-12-21' };
const request = (question = 'Confermare l’alto rischio di Selezione CV e decidere l’uso fino agli adempimenti') => ({
  question,
  context: 'La classificazione è stata riaperta a novembre: i requisiti per l’alto rischio non sono ancora tutti in regola.',
  contextNature: 'fact',
  alternatives: [
    { label: 'Mantenere l’uso attuale', cost: 'nessuno', risksAccepted: 'Esclusioni automatiche non riesaminate', consequences: 'Nessun lavoro in più; il rischio resta' },
    { label: 'Sospendere l’esclusione automatica sotto soglia', cost: 'circa 25 giornate interne', risksAccepted: 'Tempi di selezione più lunghi', consequences: 'Ogni esclusione la decide una persona' },
    { label: 'Dismettere l’impiego', cost: 'da stimare', risksAccepted: 'Ritorno al processo manuale', consequences: 'Il rischio sparisce con l’impiego' },
  ],
  recommendation: { alternativeKey: 'B', rationale: 'Toglie il rischio maggiore senza fermare il servizio.' },
  resources: 'Circa 25 giornate interne',
  resourcesNature: 'estimate',
  consequenceIfNotDecided: 'Le esclusioni automatiche continuano senza riesame umano.',
  decideBy: '2027-01-31',
});

let reportId = '';
let req1 = '';
let req2 = '';

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
}, 180_000);
afterAll(async () => {
  await admin?.end();
  await app?.close();
});

describe('relazione al vertice: accesso e attivazione', () => {
  it('GET /modules dichiara la funzione servita (features)', async () => {
    const r = await call(app, 'GET', '/modules', USER.fserra);
    expect(r.status).toBe(200);
    const list = Array.isArray(r.body) ? r.body : r.body.modules;
    const br = list.find((m: any) => m.key === 'board_reporting');
    expect(br.features).toEqual(['board_reports']);
    expect(list.find((m: any) => m.key === 'registry').features).toEqual([]);
  });

  it('presidio spento (Beta): 409 MODULE_INACTIVE senza dati; ruolo che non legge: 403 con i lettori', async () => {
    const off = await call(app, 'GET', '/board/overview', USER.anna);
    expect(off.status).toBe(409);
    expect(off.body.error).toMatchObject({ code: 'MODULE_INACTIVE', details: { module: 'board_reporting' } });
    const so = await call(app, 'GET', '/board/overview', USER.marco);
    expect(so.status).toBe(403);
    expect(so.body.error.details.readers).toEqual(['caio', 'compliance', 'auditor', 'board']);
    expect((await call(app, 'POST', '/board/reports', USER.marco, PERIOD)).status).toBe(403);
  });

  it('panoramica per chi prepara: prossima seduta, periodo suggerito, nessuna relazione', async () => {
    const o = await call(app, 'GET', '/board/overview', USER.laura);
    expect(o.status).toBe(200);
    expect(o.body.nextMeeting).toMatchObject({ date: MEETING, prepareBy: '2026-12-12', reviewBy: '2026-12-18', reportId: null, suggestedPeriodFrom: '2026-09-22', suggestedPeriodTo: '2026-12-21' });
    expect(o.body.nextStep.primaryAction.kind).toBe('create_report');
    expect(o.body.permissions.canCreate).toBe(true);
    expect(o.body.indicators.map((i: any) => i.code)).toEqual(['I-BRD-1', 'I-BRD-2', 'I-BRD-3']);
    expect((await call(app, 'GET', '/board/overview', USER.elena)).body.permissions.canCreate).toBe(false);
  });
});

describe('preparazione', () => {
  it('campi del server e campi non previsti: 400 con il campo', async () => {
    const so = await call(app, 'POST', '/board/reports', USER.laura, { ...PERIOD, status: 'approved' });
    expect(so.status).toBe(400);
    expect(so.body.error.details).toMatchObject({ field: 'status', serverOwned: true });
    const sec = await call(app, 'POST', '/board/reports', USER.laura, { ...PERIOD, sections: [] });
    expect(sec.body.error.details).toMatchObject({ field: 'sections', serverOwned: true });
    const extra = await call(app, 'POST', '/board/reports', USER.laura, { ...PERIOD, approverId: USER.laura });
    expect(extra.status).toBe(400);
    expect(extra.body.error.details.field).toBe('approverId');
    const past = await call(app, 'POST', '/board/reports', USER.laura, { ...PERIOD, meetingDate: '2026-09-21', periodTo: '2026-09-20' });
    expect(past.body.error.details.field).toBe('meetingDate');
    expect((await call(app, 'POST', '/board/reports', USER.elena, PERIOD)).status).toBe(403);
  });

  it('Laura crea la bozza dai registri: dieci sezioni, attività a lei, quella vecchia del seed superata', async () => {
    const r = await call(app, 'POST', '/board/reports', USER.laura, PERIOD);
    expect(r.status).toBe(201);
    const rep = r.body.report;
    reportId = rep.id;
    expect(rep).toMatchObject({ status: 'draft', statusLabel: 'In preparazione', generation: 1, rulesVersion: 'report-rules-1.0.0', preparedById: USER.laura, reviewerName: 'Franco Serra', approverName: 'Roberto Lombardi' });
    expect(rep.title).toBe('Relazione al vertice · seduta del 22 dicembre 2026');
    expect(rep.sections.map((s: any) => s.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const oversight = rep.sections.find((s: any) => s.key === 'oversight');
    expect(oversight).toMatchObject({ moduleActive: false, items: [], inactiveText: 'Presidio non attivo: nessun dato gestito in piattaforma.' });
    const portfolio = rep.sections.find((s: any) => s.key === 'portfolio');
    expect(portfolio.moduleActive).toBe(true);
    expect(portfolio.items[0]).toMatchObject({ nature: 'fact', natureLabel: 'Fatto', source: 'Registro degli impieghi' });
    expect(typeof portfolio.items[0].numerator).toBe('number');
    expect(rep.permissions).toMatchObject({ canEdit: true, canSubmit: true, canReview: false, canDecide: false });
    expect(rep.checks.find((c: any) => c.key === 'requests').satisfied).toBe(false);
    expect(rep.history[0]).toMatchObject({ action: 'board_report.created' });
    const [old] = await sql('select status, outcome from tasks where id = $1', [TASK.boardReport]);
    expect(old).toMatchObject({ status: 'done', outcome: 'superseded_by_report' });
    const [t] = await sql(`select id, assignee_id, module, kind from tasks where subject_id = $1 and category = 'board_report' and status = 'open'`, [reportId]);
    expect(t).toMatchObject({ assignee_id: USER.laura, module: 'board_reporting', kind: 'action' });
    const task = await call(app, 'GET', `/tasks/${t.id}`, USER.laura);
    expect(task.body.boardReportId).toBe(reportId);
    expect(task.body.allowedActions).toEqual([]);
    const done = await call(app, 'POST', `/tasks/${t.id}/complete`, USER.laura, {});
    expect(done.status).toBe(409);
    expect(done.body.error.code).toBe('COMPLETE_FROM_OBJECT');
  });

  it('una relazione per seduta: 409 REPORT_EXISTS; due creazioni concorrenti per un’altra seduta → una sola', async () => {
    const dup = await call(app, 'POST', '/board/reports', USER.fserra, PERIOD);
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatchObject({ code: 'REPORT_EXISTS', details: { reportId } });
    const body = { meetingDate: '2027-03-22', periodFrom: '2026-12-23', periodTo: '2027-03-21' };
    const [a, b] = await Promise.all([call(app, 'POST', '/board/reports', USER.fserra, body), call(app, 'POST', '/board/reports', USER.laura, body)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect((await sql(`select count(*)::int as n from board_reports where meeting_date = '2027-03-22'`))[0].n).toBe(1);
  });

  it('il vertice non vede la bozza (404) e non la trova in panoramica', async () => {
    expect((await call(app, 'GET', `/board/reports/${reportId}`, USER.roberto)).status).toBe(404);
    const o = await call(app, 'GET', '/board/overview', USER.roberto);
    expect(o.body.reports.find((r: any) => r.id === reportId)).toBeUndefined();
    expect(o.body.nextMeeting.reportId).toBeNull();
    expect(o.body.nextMeeting.reportStatusLabel).toBe('In preparazione');
  });

  it('solo chi prepara modifica: CAIO 403, auditor 403', async () => {
    expect((await call(app, 'PATCH', `/board/reports/${reportId}`, USER.fserra, { periodFrom: '2026-09-22' })).status).toBe(403);
    expect((await call(app, 'PATCH', `/board/reports/${reportId}`, USER.elena, { periodFrom: '2026-09-22' })).status).toBe(403);
    const ok = await call(app, 'PATCH', `/board/reports/${reportId}`, USER.laura, { periodFrom: '2026-09-22' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ periodFrom: '2026-09-22', generation: 2 });
    const regen = await call(app, 'POST', `/board/reports/${reportId}/regenerate`, USER.laura, {});
    expect(regen.body.generation).toBe(3);
  });

  it('commenti e messaggi chiave: la natura è obbligatoria, al massimo cinque messaggi', async () => {
    const bad = await call(app, 'PUT', `/board/reports/${reportId}/notes`, USER.laura, { authorNotes: [{ sectionKey: 'score', text: 'Commento senza natura' }], keyMessages: [] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.field).toBe('authorNotes[0].nature');
    const six = Array.from({ length: 6 }, (_, i) => ({ text: `Messaggio chiave numero ${i + 1}`, nature: 'fact' }));
    expect((await call(app, 'PUT', `/board/reports/${reportId}/notes`, USER.laura, { authorNotes: [], keyMessages: six })).body.error.details.field).toBe('keyMessages');
    const sect = await call(app, 'PUT', `/board/reports/${reportId}/notes`, USER.laura, { authorNotes: [{ sectionKey: 'nope', text: 'Commento qualsiasi', nature: 'fact' }], keyMessages: [] });
    expect(sect.body.error.details).toMatchObject({ field: 'authorNotes[0].sectionKey', sectionKey: 'nope' });
    const ok = await call(app, 'PUT', `/board/reports/${reportId}/notes`, USER.laura, {
      authorNotes: [{ sectionKey: 'score', text: 'Il calo dipende dal nuovo perimetro.', nature: 'opinion' }],
      keyMessages: [
        { text: 'Due impieghi ad alto rischio da mettere in regola.', nature: 'fact' },
        { text: 'Servono circa 25 giornate per Selezione CV.', nature: 'estimate' },
      ],
    });
    expect(ok.status).toBe(200);
    expect(ok.body.sections.find((s: any) => s.key === 'score').authorNote).toEqual({ text: 'Il calo dipende dal nuovo perimetro.', nature: 'opinion', natureLabel: 'Opinione' });
    expect(ok.body.keyMessages[1]).toMatchObject({ nature: 'estimate', natureLabel: 'Stima' });
  });

  it('decisioni richieste: raccomandazione su un’alternativa esistente, termine non prima della seduta', async () => {
    const noKey = await call(app, 'POST', `/board/reports/${reportId}/requests`, USER.laura, { ...request(), recommendation: { alternativeKey: 'D', rationale: 'Alternativa che non esiste.' } });
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.details.field).toBe('recommendation.alternativeKey');
    const early = await call(app, 'POST', `/board/reports/${reportId}/requests`, USER.laura, { ...request(), decideBy: '2026-12-01' });
    expect(early.body.error.details.field).toBe('decideBy');
    const owned = await call(app, 'POST', `/board/reports/${reportId}/requests`, USER.laura, { ...request(), deferrals: 0 });
    expect(owned.body.error.details).toMatchObject({ field: 'deferrals', serverOwned: true });
    const link = await call(app, 'POST', `/board/reports/${reportId}/requests`, USER.laura, { ...request(), links: [{ label: 'Fuori', href: 'https://example.org' }] });
    expect(link.body.error.details.field).toBe('links[0].href');
    expect((await call(app, 'POST', `/board/reports/${reportId}/requests`, USER.fserra, request())).status).toBe(403);
    const a = await call(app, 'POST', `/board/reports/${reportId}/requests`, USER.laura, request());
    expect(a.status).toBe(201);
    req1 = a.body.request.id;
    expect(a.body.request).toMatchObject({ status: 'open', statusLabel: 'Da decidere', missing: [], recommendation: { alternativeKey: 'B', label: 'Sospendere l’esclusione automatica sotto soglia' } });
    expect(a.body.request.alternatives.map((x: any) => x.key)).toEqual(['A', 'B', 'C']);
    expect(a.body.report.id).toBe(reportId);
    const b = await call(app, 'POST', `/board/reports/${reportId}/requests`, USER.laura, request('Rinnovo del contratto con il fornitore del modello linguistico'));
    req2 = b.body.request.id;
    // l'alternativa raccomandata sparisce: la raccomandazione si azzera e la richiesta torna incompleta
    const two = await call(app, 'PATCH', `/board/requests/${req2}`, USER.laura, { alternatives: request().alternatives.slice(0, 1).concat(request().alternatives.slice(2)) });
    expect(two.status).toBe(200);
    expect(two.body.request.recommendation).toBeNull();
    expect(two.body.request.missing).toContain('la raccomandazione');
    const fixed = await call(app, 'PATCH', `/board/requests/${req2}`, USER.laura, { recommendation: { alternativeKey: 'A', rationale: 'Il rinnovo con tutele è la scelta prudente.' } });
    expect(fixed.body.request.missing).toEqual([]);
    // stesse alternative in altro ordine: la raccomandazione segue la sua alternativa
    const alts = fixed.body.request.alternatives.map(({ key, ...x }: any) => x);
    const moved = await call(app, 'PATCH', `/board/requests/${req2}`, USER.laura, { alternatives: [alts[1], alts[0]] });
    expect(moved.body.request.recommendation).toMatchObject({ alternativeKey: 'B', label: 'Mantenere l’uso attuale' });
    const c = await call(app, 'POST', `/board/reports/${reportId}/requests`, USER.laura, request('Richiesta da togliere prima dell’invio'));
    expect((await call(app, 'DELETE', `/board/requests/${c.body.request.id}`, USER.laura)).status).toBe(204);
  });
});

describe('revisione', () => {
  it('chi non prepara non invia; l’invio sceglie il revisore (il CAIO, perché prepara Compliance)', async () => {
    expect((await call(app, 'POST', `/board/reports/${reportId}/submit`, USER.fserra, {})).status).toBe(403);
    const s = await call(app, 'POST', `/board/reports/${reportId}/submit`, USER.laura, {});
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ status: 'in_review', reviewerName: 'Franco Serra' });
    const [t] = await sql(`select assignee_id from tasks where subject_id = $1 and category = 'board_report_review' and status = 'open'`, [reportId]);
    expect(t.assignee_id).toBe(USER.fserra);
    const fab = await call(app, 'GET', `/board/reports/${reportId}`, USER.fserra);
    expect(fab.body.nextStep).toMatchObject({ heading: 'Tocca a te: rivedere la bozza della relazione al vertice', tone: 'action', primaryAction: { kind: 'open_review' } });
  });

  it('in revisione nessuno modifica (409 REPORT_LOCKED); chi prepara non rivede (SoD-BRD-1); chi non è revisore 403', async () => {
    const locked = await call(app, 'PATCH', `/board/reports/${reportId}`, USER.laura, { periodFrom: '2026-10-01' });
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('REPORT_LOCKED');
    expect((await call(app, 'PATCH', `/board/requests/${req1}`, USER.laura, { resources: 'Trenta giornate' })).body.error.code).toBe('REPORT_LOCKED');
    const own = await call(app, 'POST', `/board/reports/${reportId}/review`, USER.laura, { decision: 'issue' });
    expect(own.status).toBe(403);
    expect(own.body.error).toMatchObject({ code: 'SEGREGATION_OF_DUTIES', details: { rule: 'SoD-BRD-1', reviewerName: 'Franco Serra' } });
    expect(own.body.error.message).not.toMatch(/SoD-/);
    const other = await call(app, 'POST', `/board/reports/${reportId}/review`, USER.elena, { decision: 'issue' });
    expect(other.status).toBe(403);
    expect(other.body.error.details.reviewerName).toBe('Franco Serra');
  });

  it('rimandare chiede il motivo; la bozza torna a chi prepara con le osservazioni', async () => {
    const short = await call(app, 'POST', `/board/reports/${reportId}/review`, USER.fserra, { decision: 'return', rationale: 'no' });
    expect(short.body.error.details.field).toBe('rationale');
    const back = await call(app, 'POST', `/board/reports/${reportId}/review`, USER.fserra, { decision: 'return', rationale: 'Aggiungi il costo stimato del rinnovo.' });
    expect(back.status).toBe(200);
    expect(back.body.status).toBe('draft');
    const laura = await call(app, 'GET', `/board/reports/${reportId}`, USER.laura);
    expect(laura.body.returned).toMatchObject({ note: 'Aggiungi il costo stimato del rinnovo.', byName: 'Franco Serra' });
    expect(laura.body.nextStep.sentence).toContain('Aggiungi il costo stimato del rinnovo.');
  });

  it('doppio invio concorrente: uno solo passa, l’altro trova la relazione già in revisione', async () => {
    const [a, b] = await Promise.all([call(app, 'POST', `/board/reports/${reportId}/submit`, USER.laura, {}), call(app, 'POST', `/board/reports/${reportId}/submit`, USER.laura, {})]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((x) => x.status === 409)!.body.error.code).toBe('REPORT_LOCKED');
    expect((await sql(`select count(*)::int as n from tasks where subject_id = $1 and category = 'board_report_review' and status = 'open'`, [reportId]))[0].n).toBe(1);
  });

  it('invio al vertice: versione 1 con impronta SHA-256 della fotografia; dopo, il contenuto non cambia', async () => {
    const i = await call(app, 'POST', `/board/reports/${reportId}/review`, USER.fserra, { decision: 'issue' });
    expect(i.status).toBe(200);
    expect(i.body).toMatchObject({ status: 'issued', statusLabel: 'Inviato al vertice', approverName: 'Roberto Lombardi' });
    expect(i.body.version.number).toBe(1);
    expect(i.body.version.contentHash).toMatch(/^[0-9a-f]{64}$/);
    const [v] = await sql('select snapshot, content_hash from board_report_versions where report_id = $1', [reportId]);
    expect(boardHash(v.snapshot)).toBe(v.content_hash);
    const again = await call(app, 'POST', `/board/reports/${reportId}/review`, USER.fserra, { decision: 'issue' });
    expect(again.body.error.code).toBe('REPORT_STATE_CHANGED');
    expect((await call(app, 'PUT', `/board/reports/${reportId}/notes`, USER.laura, { authorNotes: [], keyMessages: [] })).body.error.code).toBe('REPORT_LOCKED');
    // anche nel database: niente modifiche al contenuto, niente versioni riscritte
    await expect(sql(`update board_reports set sections = '[]'::jsonb where id = $1`, [reportId])).rejects.toThrow(/inviata/);
    await expect(sql('update board_report_versions set content_hash = $2 where report_id = $1', [reportId, 'f'.repeat(64)])).rejects.toThrow();
    await expect(sql(`update board_decision_requests set question = 'Domanda cambiata dopo l’invio' where id = $1`, [req1])).rejects.toThrow(/preparazione/);
  });
});

describe('seduta del vertice', () => {
  it('ora il vertice vede la relazione, con le persone selezionabili per le azioni', async () => {
    const r = await call(app, 'GET', `/board/reports/${reportId}`, USER.roberto);
    expect(r.status).toBe(200);
    expect(r.body.permissions).toMatchObject({ canDecide: true, canApprove: false, canEdit: false });
    expect(r.body.candidates.owners.some((p: any) => p.role === 'board' || p.role === 'auditor')).toBe(false);
    expect(r.body.nextStep.primaryAction.kind).toBe('decide');
    const dash = await call(app, 'GET', '/dashboard', USER.roberto);
    expect(dash.body.board).toMatchObject({ openRequests: 2, myTurn: true, reportId });
    expect((await call(app, 'GET', '/dashboard', USER.marco)).body.board).toBeNull();
  });

  it('chi ha preparato non decide (SoD-BRD-2); il CAIO non decide se c’è il vertice', async () => {
    const own = await call(app, 'POST', `/board/requests/${req1}/outcome`, USER.laura, { outcome: 'decided', chosenAlternative: 'B', rationale: 'Decido io che ho preparato.' });
    expect(own.status).toBe(403);
    expect(own.body.error.details.rule).toBe('SoD-BRD-2');
    const caio = await call(app, 'POST', `/board/requests/${req1}/outcome`, USER.fserra, { outcome: 'decided', chosenAlternative: 'B', rationale: 'Decido io come CAIO.' });
    expect(caio.status).toBe(403);
    expect(caio.body.error.details.approverName).toBe('Roberto Lombardi');
  });

  it('azioni decise: verificatore diverso dal responsabile (SoD-4), responsabile non vertice', async () => {
    const action = { title: 'Sospendere l’esclusione automatica sotto soglia', ownerId: USER.marco, verifierId: USER.marco, dueDate: '2027-01-31', closureCriterion: 'Nessuna esclusione automatica nei registri di gennaio.' };
    const same = await call(app, 'POST', `/board/requests/${req1}/outcome`, USER.roberto, { outcome: 'decided', chosenAlternative: 'B', rationale: 'Togliere il rischio maggiore subito.', actions: [action] });
    expect(same.status).toBe(400);
    expect(same.body.error.details).toMatchObject({ field: 'actions[0].verifierId', rule: 'SoD-4' });
    const board = await call(app, 'POST', `/board/requests/${req1}/outcome`, USER.roberto, { outcome: 'decided', chosenAlternative: 'B', rationale: 'Togliere il rischio maggiore subito.', actions: [{ ...action, ownerId: USER.roberto, verifierId: USER.laura }] });
    expect(board.status).toBe(400);
    expect(board.body.error.details.field).toBe('actions[0].ownerId');
    const noAlt = await call(app, 'POST', `/board/requests/${req1}/outcome`, USER.roberto, { outcome: 'decided', chosenAlternative: 'D', rationale: 'Alternativa che non esiste.' });
    expect(noAlt.body.error.details.field).toBe('chosenAlternative');
    const ok = await call(app, 'POST', `/board/requests/${req1}/outcome`, USER.roberto, { outcome: 'decided', chosenAlternative: 'B', rationale: 'Togliere il rischio maggiore subito.', actions: [{ ...action, verifierId: USER.laura }] });
    expect(ok.status).toBe(200);
    expect(ok.body.request).toMatchObject({ status: 'decided', outcome: { chosenAlternative: 'B', byName: 'Roberto Lombardi' } });
    const actionId = ok.body.request.outcome.actions[0].id;
    const a = await call(app, 'GET', `/actions/${actionId}`, USER.marco);
    expect(a.status).toBe(200);
    const detail = a.body.action ?? a.body;
    expect(detail).toMatchObject({ originType: 'board_resolution', originId: reportId, originLabel: 'da decisione del vertice', boardReportId: reportId, ownerId: USER.marco, verifierId: USER.laura });
    const again = await call(app, 'POST', `/board/requests/${req1}/outcome`, USER.roberto, { outcome: 'deferred', rationale: 'Ci ripensiamo alla prossima seduta.' });
    expect(again.body.error.code).toBe('REQUEST_DECIDED');
  });

  it('rinvii: due ammessi, al terzo serve un riesame (409 DEFERRAL_LIMIT_REACHED)', async () => {
    const d1 = await call(app, 'POST', `/board/requests/${req2}/outcome`, USER.roberto, { outcome: 'deferred', rationale: 'Servono le misure di dicembre.' });
    expect(d1.body.request).toMatchObject({ status: 'deferred', deferrals: 1, permissions: { canDefer: true, deferralsLeft: 1 } });
    const d2 = await call(app, 'POST', `/board/requests/${req2}/outcome`, USER.roberto, { outcome: 'deferred', rationale: 'Ancora in attesa delle misure.' });
    expect(d2.body.request.permissions).toMatchObject({ canDefer: false, deferralsLeft: 0 });
    expect(d2.body.request.permissions.deferBlockedReason).toBeTruthy();
    const d3 = await call(app, 'POST', `/board/requests/${req2}/outcome`, USER.roberto, { outcome: 'deferred', rationale: 'Terzo rinvio richiesto.' });
    expect(d3.status).toBe(409);
    expect(d3.body.error).toMatchObject({ code: 'DEFERRAL_LIMIT_REACHED', details: { deferrals: 2 } });
  });

  it('approva solo chi decide, mai chi ha preparato; poi la relazione non cambia più', async () => {
    const own = await call(app, 'POST', `/board/reports/${reportId}/approve`, USER.laura, {});
    expect(own.status).toBe(403);
    expect(own.body.error.details.rule).toBe('SoD-BRD-2');
    const ok = await call(app, 'POST', `/board/reports/${reportId}/approve`, USER.roberto, { note: 'Seduta chiusa.' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: 'approved', statusLabel: 'Approvato dal vertice', approval: { byName: 'Roberto Lombardi', note: 'Seduta chiusa.' } });
    expect(ok.body.history.map((h: any) => h.action)).toEqual(expect.arrayContaining(['board_report.issued', 'board_request.decided', 'board_request.deferred', 'board_report.approved']));
    expect((await call(app, 'POST', `/board/reports/${reportId}/approve`, USER.roberto, {})).body.error.code).toBe('REPORT_STATE_CHANGED');
    expect((await call(app, 'POST', `/board/requests/${req2}/outcome`, USER.roberto, { outcome: 'decided', chosenAlternative: 'A', rationale: 'Decisa dopo la chiusura.' })).body.error.code).toBe('REPORT_STATE_CHANGED');
    await expect(sql(`update board_reports set approval_note = 'cambiata' where id = $1`, [reportId])).rejects.toThrow(/approvata/);
    const [mt] = await sql(`select status from tasks where subject_id = $1 and category = 'board_meeting'`, [reportId]);
    expect(mt.status).toBe('done');
    const o = await call(app, 'GET', '/board/overview', USER.roberto);
    expect(o.body.reports.find((r: any) => r.id === reportId)).toMatchObject({ status: 'approved', version: 1, canOpen: true, requests: { total: 2, open: 0 } });
    expect(o.body.indicators.find((i: any) => i.code === 'I-BRD-1')).toMatchObject({ numerator: 1, denominator: 4 });
  });
});

describe('isolamento tra organizzazioni', () => {
  it('Beta con il presidio acceso non vede la relazione di Alfa (404); Alfa non vede quella di Beta', async () => {
    const on = await call(app, 'PATCH', '/modules/board_reporting', USER.anna, { active: true, rationale: 'Attivo il presidio per la prova di isolamento.' });
    expect(on.status).toBe(200);
    expect((await call(app, 'GET', `/board/reports/${reportId}`, USER.anna)).status).toBe(404);
    expect((await call(app, 'POST', `/board/reports/${reportId}/requests`, USER.anna, request())).status).toBe(404);
    expect((await call(app, 'POST', `/board/requests/${req2}/outcome`, USER.franco, { outcome: 'deferred', rationale: 'Tentativo da un’altra organizzazione.' })).status).toBe(404);
    const b = await call(app, 'POST', '/board/reports', USER.anna, PERIOD);
    expect(b.status).toBe(201);
    const q = await call(app, 'POST', `/board/reports/${b.body.report.id}/requests`, USER.anna, request('CANARY-BETA-91d2 — rinnovo del contratto'));
    expect(q.status).toBe(201);
    expect((await call(app, 'GET', `/board/reports/${b.body.report.id}`, USER.fserra)).status).toBe(404);
    const alfa = JSON.stringify((await call(app, 'GET', '/board/overview', USER.fserra)).body);
    expect(alfa).not.toContain('CANARY-BETA-91d2');
    expect((await call(app, 'DELETE', `/board/requests/${q.body.request.id}`, USER.laura)).status).toBe(404);
  });
});

describe('dati dimostrativi (script separato, idempotente)', () => {
  it('su un database appena seminato crea la seduta di settembre approvata e la relazione di dicembre in revisione', async () => {
    await app.close();
    app = await freshApp();
    const { upgradeBoard } = await import('../src/seed/board-report-demo.js');
    const log = await upgradeBoard(TEST_ADMIN_DB);
    expect(log.join('\n')).toContain('21/9/2026');
    const rows = await sql(`select meeting_date::text as d, status from board_reports where tenant_id = $1 order by meeting_date`, [TENANT.alfa]);
    expect(rows).toEqual([
      { d: '2026-09-21', status: 'approved' },
      { d: '2026-12-22', status: 'in_review' },
    ]);
    const acts = await sql(`select title, original_due_date::text as due from actions where origin_type = 'board_resolution' order by original_due_date`);
    expect(acts.map((a: any) => a.due)).toEqual(['2026-10-20', '2026-11-30']);
    const o = await call(app, 'GET', '/board/overview', USER.fserra);
    expect(o.body.todo.find((t: any) => t.kind === 'board_report_review')).toMatchObject({ waiting: false, reportId: expect.any(String) });
    expect(o.body.todo.find((t: any) => t.kind === 'board_action')).toMatchObject({ overdue: true, action: { kind: 'open_action' } });
    expect((await upgradeBoard(TEST_ADMIN_DB)).join('\n')).toContain('nessun dato aggiunto');
  }, 180_000);
});
