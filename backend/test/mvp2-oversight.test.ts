/**
 * MVP 2 — presidio «Sorveglianza umana» (docs/contratto-api-sorveglianza.md, sorv-0.2.0). Ruoli e visibilità (S.2),
 * separazione dei compiti (SoD-OVS-1/2, SoD-7), isolamento Alfa/Beta anche sugli ID annidati, percorso completo a 4
 * passi, regole dei dati mensili e del CSV, lavori automatici, presidio spento, dashboard e score-1.3.0.
 * Le manipolazioni che un utente non può fare (riassegnare un'attività, spegnere il presidio) passano dal database di
 * test con l'utente proprietario: mai dal client.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, multipart, SYSTEM, TENANT, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, USER } from './helpers.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { OVERSIGHT_IDS as PT } from '../src/seed/oversight.js';
import { createDb } from '../src/db/client.js';
import { runDeadlineJob } from '../src/jobs/deadlines.js';
import { lastClosedPeriod, proposalOf, referencePeriod, signalsOf, DEFAULT_THRESHOLDS } from '../src/oversight/rules.js';
import { metricsProblem } from '../src/oversight/service.js';

let app: FastifyInstance;
let admin: pg.Pool;
const R = 'Motivazione di prova sufficientemente lunga.';
const LONG = 'Riscontro documentato con colloqui, procedure e registri: la condizione è verificata sul campo.';
const ids: Record<string, string> = {};

async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
async function openTask(pointId: string, category: string) {
  const [t] = await sql(`select id, assignee_id from tasks where status = 'open' and subject_type = 'decision_point' and subject_id = $1 and category = $2`, [pointId, category]);
  return t as { id: string; assignee_id: string | null } | undefined;
}
async function setModule(tenantId: string, active: boolean) {
  await sql(`update tenant_modules set active = $1 where tenant_id = $2 and module = 'oversight'`, [active, tenantId]);
}
async function uploadDoc(user: string, title = 'Informativa di prova') {
  const mp = multipart({ title }, { name: 'informativa.txt', content: Buffer.from('Documento di prova (fittizio).\n') });
  const res = await app.inject({ method: 'POST', url: '/api/v1/oversight/documents', headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
async function importCsv(user: string, text: string | Buffer) {
  const mp = multipart({}, { name: 'dati.csv', content: Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8'), type: 'text/csv' });
  const res = await app.inject({ method: 'POST', url: '/api/v1/oversight/metrics/import', headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
const cond = (result = 'satisfied', extra: Record<string, unknown> = {}) => ({ result, note: LONG, ...extra });
const allSatisfied = { competence: cond(), authority: cond(), timeAndLoad: cond('satisfied', { shiftMinutes: 420, targetPerShift: 100 }), traceability: cond() };

/** Porta un nuovo punto sullo Scoring (Marco) fino all'approvazione: ritorna id del punto e dell'attività d'approvazione. */
async function newPointToApproval(name: string, opts: { category?: 'B' | 'C' } = {}) {
  const created = await call(app, 'POST', `/systems/${SYSTEM.sistema007}/decision-points`, USER.marco, {
    name,
    whereFormed: 'Il punteggio decide il limite di fido proposto al cliente.',
    affects: 'Clienti',
    effectType: opts.category === 'C' ? 'minor' : 'significant',
    reversibility: 2,
  });
  expect(created.status).toBe(201);
  const id = created.body.decisionPoint.id;
  const cat = opts.category ?? 'B';
  expect((await call(app, 'PATCH', `/decision-points/${id}`, USER.marco, { category: cat, categoryRationale: 'Confermo la proposta della piattaforma.' })).status).toBe(200);
  expect((await call(app, 'POST', `/tasks/${(await openTask(id, 'oversight_identify'))!.id}/complete`, USER.marco, {})).status).toBe(200);
  expect(
    (
      await call(app, 'PUT', `/decision-points/${id}/design`, USER.marco, {
        controlModel: 'sampling',
        doubleValidation: false,
        suspensionHolderId: USER.marco,
        technicalDisableAvailable: 'yes',
        minReviewSeconds: { ordinary: 30 },
        minReviewSource: 'Stima interna di prova',
        knownErrorRate: 0.05,
        knownErrorSource: 'Prova interna',
      })
    ).status,
  ).toBe(200);
  expect((await call(app, 'POST', `/decision-points/${id}/assignments`, USER.marco, { userId: USER.paolo, oversightRole: 'primary_reviewer', tier: 'sample', authority: 'Corregge gli esiti', validFrom: '2026-11-01', qualificationRequired: false })).status).toBe(201);
  expect((await call(app, 'POST', `/tasks/${(await openTask(id, 'oversight_design'))!.id}/complete`, USER.marco, {})).status).toBe(200);
  const assess = await openTask(id, 'oversight_assessment');
  expect(assess!.assignee_id).toBe(USER.laura);
  expect((await call(app, 'PUT', `/decision-points/${id}/assessment`, USER.laura, allSatisfied)).status).toBe(200);
  expect((await call(app, 'POST', `/tasks/${assess!.id}/complete`, USER.laura, {})).status).toBe(200);
  const approval = await openTask(id, 'oversight_approval');
  return { id, approvalTaskId: approval!.id, approver: approval!.assignee_id };
}

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
  const log = await upgradeOversight(TEST_ADMIN_DB, TEST_STORAGE);
  expect(log.join(' | ')).toMatch(/DP-011-01/);
  expect((await upgradeOversight(TEST_ADMIN_DB, TEST_STORAGE)).join(' | ')).toMatch(/già presenti/); // idempotente, non distruttivo
});
afterAll(async () => {
  await admin.end();
  await app.close();
});

describe('Presidio: attivazione e presidio spento', () => {
  it('compare in GET /modules (seconda approvazione) e in activeModules solo dove è attivo', async () => {
    const mods = (await call(app, 'GET', '/modules', USER.fserra)).body;
    const ov = mods.find((m: any) => m.key === 'oversight');
    expect(ov).toMatchObject({ active: true, requiresSecondApproval: true, alwaysOn: false });
    expect((await call(app, 'GET', '/modules', USER.anna)).body.find((m: any) => m.key === 'oversight').active).toBe(false);
    expect((await call(app, 'GET', '/me', USER.fserra)).body.activeModules).toContain('oversight');
    expect((await call(app, 'GET', '/me', USER.anna)).body.activeModules).not.toContain('oversight');
  });
  it('Beta (presidio spento): tutte le rotte rispondono 409 MODULE_INACTIVE senza dati', async () => {
    for (const [m, u, b] of [
      ['GET', '/oversight', undefined],
      ['GET', `/systems/${SYSTEM.betaChatbot}/oversight`, undefined],
      ['GET', `/decision-points/${PT.beta}`, undefined],
      ['POST', `/decision-points/${PT.beta}/metrics`, { period: '2026-10', totalCritical: 1, reviewed: 1, autoWithoutReview: 0, deviations: 0 }],
      ['PUT', '/settings/oversight/time-data-basis', { scope: 'tenant', documentId: PT.beta, workersInformedAt: '2026-10-01' }],
    ] as const) {
      const r = await call(app, m, u, USER.anna, b);
      expect(r.status, `${m} ${u}`).toBe(409);
      expect(r.body.error).toMatchObject({ code: 'MODULE_INACTIVE', details: { module: 'oversight' } });
      expect(r.raw).not.toContain('CANARY');
    }
    expect((await call(app, 'GET', '/dashboard', USER.anna)).body.oversight).toBeNull();
  });
});

describe('Letture e ruoli (S.2)', () => {
  it('CAIO: panoramica di tutto il tenant, allarme in cima, indicatori, soglie e base dei tempi; nessun canarino di Beta', async () => {
    const r = await call(app, 'GET', '/oversight', USER.fserra);
    expect(r.status).toBe(200);
    expect(r.raw).not.toContain('CANARY-BETA');
    const o = r.body;
    expect(o.period).toBe(referencePeriod('2026-11-30'));
    expect(o.systems.map((s: any) => s.systemName)).toEqual(['Selezione CV', 'Scoring affidabilità clienti', 'Supporto Clienti']);
    expect(o.systems[0]).toMatchObject({ level: 'alarm', requiredBecause: 'affects_persons' });
    expect(o.systems[0].sentence).toMatch(/Allarme su «Esclusione automatica sotto soglia»: esame troppo rapido\. Verifica anticipata entro il 30 dicembre\./);
    expect(o.systems[1]).toMatchObject({ level: 'todo', requiredBecause: 'affects_persons' });
    expect(o.systems[2]).toMatchObject({ level: 'ok', operating: true, requiredBecause: 'internal_policy', requiredBecauseLabel: 'una policy interna chiede la sorveglianza' });
    expect(o.indicators.map((i: any) => i.code)).toEqual(['I-SOR-1', 'I-SOR-2', 'I-SOR-3', 'I-SOR-4', 'I-SOR-5']);
    expect(o.indicators[0]).toMatchObject({ numerator: 0, denominator: 310, provenance: 'self_declared' });
    expect(o.indicators[2]).toMatchObject({ numerator: 2, denominator: 3 });
    expect(o.indicators[3]).toMatchObject({ numerator: 1, value: 1 });
    expect(o.thresholds).toMatchObject({ ...DEFAULT_THRESHOLDS, source: 'default' });
    expect(o.timeDataBasis).toMatchObject({ registered: true, scope: 'tenant', registeredByName: 'Laura Conti', workersInformedAt: '2026-09-30', purposeStatement: 'I tempi servono a valutare il presidio, non le persone' });
    expect(o.permissions).toEqual({ canOpenPoints: true, canRegisterTimeBasis: true, canEditInternalPolicy: true });
  });
  it('responsabile: solo i propri impieghi, con le proprie attività; auditor: la verifica anticipata', async () => {
    const g = (await call(app, 'GET', '/oversight', USER.giulia)).body;
    expect(g.systems.map((s: any) => s.systemName)).toEqual(['Selezione CV']);
    expect(g.todo.map((t: any) => t.kind).sort()).toEqual(['oversight_alarm', 'oversight_identify']);
    const m = (await call(app, 'GET', '/oversight', USER.marco)).body;
    expect(m.systems.map((s: any) => s.systemName)).toEqual(['Scoring affidabilità clienti']);
    expect(m.todo).toEqual([expect.objectContaining({ kind: 'create_point', systemId: SYSTEM.sistema007 })]);
    const e = (await call(app, 'GET', '/oversight', USER.elena)).body;
    expect(e.todo).toEqual([expect.objectContaining({ kind: 'early_verification', pointId: PT.cv01, dueDate: '2026-12-30' })]);
    expect(e.permissions.canRegisterTimeBasis).toBe(false);
  });
  it('board: quadro sintetico senza attività né dettaglio (403); HR: solo i punti dove è revisore; procurement: 403', async () => {
    const b = (await call(app, 'GET', '/oversight', USER.roberto)).body;
    expect(b.todo).toEqual([]);
    expect(b.permissions.canOpenPoints).toBe(false);
    expect(b.systems[0].points[0].canOpen).toBe(false);
    expect((await call(app, 'GET', `/systems/${SYSTEM.selezioneCv}/oversight`, USER.roberto)).body.permissions.canOpenPoints).toBe(false);
    expect((await call(app, 'GET', `/decision-points/${PT.cv01}`, USER.roberto)).status).toBe(403);
    expect((await call(app, 'GET', '/oversight', USER.davide)).status).toBe(403);
    expect((await call(app, 'GET', `/systems/${SYSTEM.selezioneCv}/oversight`, USER.davide)).status).toBe(403);
    expect((await call(app, 'GET', `/decision-points/${PT.cv01}`, USER.davide)).status).toBe(200);
    expect((await call(app, 'GET', `/decision-points/${PT.cv02}`, USER.davide)).status).toBe(404);
    for (const u of ['/oversight', `/systems/${SYSTEM.selezioneCv}/oversight`, `/decision-points/${PT.cv01}`]) expect((await call(app, 'GET', u, USER.chiara)).status).toBe(403);
  });
  it('responsabile di un altro impiego, altro tenant, ID non valido: 404 identico', async () => {
    expect((await call(app, 'GET', `/decision-points/${PT.cv01}`, USER.marco)).status).toBe(404);
    expect((await call(app, 'GET', `/systems/${SYSTEM.selezioneCv}/oversight`, USER.marco)).status).toBe(404);
    expect((await call(app, 'GET', `/decision-points/${PT.beta}`, USER.fserra)).status).toBe(404);
    expect((await call(app, 'GET', `/systems/${SYSTEM.betaChatbot}/oversight`, USER.fserra)).status).toBe(404);
    expect((await call(app, 'GET', '/decision-points/non-un-id', USER.fserra)).status).toBe(404);
    expect((await call(app, 'PATCH', `/decision-points/${PT.beta}`, USER.fserra, { name: 'Tentativo' })).status).toBe(404);
    expect((await call(app, 'POST', `/decision-points/${PT.beta}/metrics`, USER.fserra, { period: '2026-10', totalCritical: 1, reviewed: 1, autoWithoutReview: 0, deviations: 0 })).status).toBe(404);
  });
  it('dettaglio del punto in allarme: segnali, verifica anticipata, azioni, capacità, versioni, storia', async () => {
    const d = (await call(app, 'GET', `/decision-points/${PT.cv01}`, USER.fserra)).body;
    expect(d).toMatchObject({ code: 'DP-011-01', category: 'A', status: 'approved', operating: false, systemOwnerName: 'Giulia Moretti', suspensionHolderName: 'Giulia Moretti' });
    expect(d.operatingReason).toBe('Allarme: esame troppo rapido.');
    expect(d.periods[0].signals.map((s: any) => [s.key, s.level])).toEqual([
      ['review_time', 'alarm'],
      ['deviations', 'alarm'],
    ]);
    expect(d.periods[0]).not.toHaveProperty('importedBy');
    expect(d.earlyVerification).toMatchObject({ ownerName: 'Elena Marchi', dueDate: '2026-12-30', status: 'open' });
    expect(d.actions.map((a: any) => a.ownerName).sort()).toEqual(['Davide Ruggiero', 'Elena Marchi', 'Giulia Moretti']);
    expect(d.assessment).toMatchObject({ capacity: 560, assessedByName: 'Laura Conti' });
    expect(d.assessment.warnings[0]).toMatch(/600 casi per turno.*560/);
    expect(d.versions).toEqual([expect.objectContaining({ version: 1, approvedByName: 'Franco Serra' })]);
    expect(d.history.map((h: any) => h.action)).toEqual(
      expect.arrayContaining(['oversight.point_created', 'oversight.design_saved', 'oversight.conditions_assessed', 'oversight.point_approved', 'oversight.action_created', 'oversight.metrics_imported', 'oversight.early_verification_requested']),
    );
    expect(d.history.find((h: any) => h.action === 'oversight.point_approved').rationale).toMatch(/nel ciclo/);
    expect(d.history.every((h: any) => !h.summary.startsWith('DP-011-01 ·'))).toBe(true);
    expect(d.permissions).toMatchObject({ canAssign: true, canRecordMetrics: true, canAssess: false });
    // il revisore HR vede il punto ma non ha candidati né permessi di scrittura
    const hr = (await call(app, 'GET', `/decision-points/${PT.cv01}`, USER.davide)).body;
    expect(hr.candidates).toEqual([]);
    expect(Object.values(hr.permissions).filter(Boolean)).toEqual([true]); // solo canRegisterTimeBasis
    expect((await call(app, 'GET', `/decision-points/${PT.sc01}`, USER.fserra)).body).toMatchObject({ operating: true, categoryLabel: 'C – non critica' });
  });
  it('scheda impiego: perimetro, indicatore e prossimo passo; impiego fuori perimetro → required false', async () => {
    const s = (await call(app, 'GET', `/systems/${SYSTEM.sistema007}/oversight`, USER.marco)).body;
    expect(s).toMatchObject({ required: true, requiredBecause: 'affects_persons', points: [], permissions: { canCreatePoint: true } });
    expect(s.nextStep.primaryAction).toMatchObject({ kind: 'create_point', systemId: SYSTEM.sistema007 });
    const cv = (await call(app, 'GET', `/systems/${SYSTEM.selezioneCv}/oversight`, USER.giulia)).body;
    expect(cv.indicator).toMatchObject({ provenance: 'self_declared', lastCheck: null });
    expect(cv.nextStep.primaryAction.kind).toBe('open_point');
    const sys = (await call(app, 'GET', '/systems', USER.fserra)).body;
    const outside = (sys.items ?? sys).find((x: any) => x.name === 'Analisi Documenti');
    const o = (await call(app, 'GET', `/systems/${outside.id}/oversight`, USER.fserra)).body;
    expect(o).toMatchObject({ required: false, requiredBecause: null, indicator: null, nextStep: null });
  });
  it('attività: decisionPointId, percorso a 4 passi e visibilità legata al punto', async () => {
    const list = (await call(app, 'GET', '/tasks', USER.giulia)).body;
    const ident = list.find((t: any) => t.category === 'oversight_identify');
    expect(ident).toMatchObject({ module: 'oversight', decisionPointId: PT.cv02, workflowType: 'decision_point_setup', currentStep: 1, totalSteps: 4, stepLabel: 'Quale decisione' });
    // giro 19 (T-211): il contesto porta il nome del punto (non più il codice tolto in uscita)
    expect(ident.context).toBe('Sorveglianza umana · Selezione CV · Ordine delle candidature mostrato al selezionatore');
    const alarm = list.find((t: any) => t.category === 'oversight_alarm');
    expect(alarm).toMatchObject({ decisionPointId: PT.cv01, workflowType: null });
    const det = (await call(app, 'GET', `/tasks/${ident.id}`, USER.giulia)).body;
    expect(det.workflow).toMatchObject({ type: 'decision_point_setup', currentStep: 1, totalSteps: 4 });
    expect(det.conditions.map((c: any) => c.key)).toEqual(['described', 'category']);
    expect(det.allowedActions).toEqual(['complete']);
    expect((await call(app, 'GET', `/tasks/${ident.id}`, USER.marco)).status).toBe(404);
    expect((await call(app, 'GET', `/tasks/${ident.id}`, USER.roberto)).status).toBe(404);
    expect((await call(app, 'GET', `/tasks/${ident.id}`, USER.anna)).status).toBe(404);
    const notif = (await call(app, 'GET', '/notifications', USER.giulia)).body;
    expect(JSON.stringify(notif)).toMatch(/Valuta se sospendere/);
  });
});

describe('Percorso completo (decision_point_setup) con separazione dei compiti', () => {
  it('passo 1: proposta A, gate, motivazione lunga se meno prudente, C vietata con effetti giuridici, schema chiuso', async () => {
    expect((await call(app, 'POST', `/systems/${SYSTEM.sistema007}/decision-points`, USER.giulia, { name: 'x' })).status).toBe(404); // non è il suo impiego
    expect((await call(app, 'POST', `/systems/${SYSTEM.sistema007}/decision-points`, USER.paolo, { name: 'x' })).status).toBe(403);
    const bad = await call(app, 'POST', `/systems/${SYSTEM.sistema007}/decision-points`, USER.marco, { name: 'Rifiuto del fido', whereFormed: 'corto', affects: 'Clienti', effectType: 'minor', reversibility: 2 });
    expect(bad.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'whereFormed' } });
    const extra = await call(app, 'POST', `/systems/${SYSTEM.sistema007}/decision-points`, USER.marco, { name: 'Rifiuto del fido', whereFormed: 'Il punteggio decide il rifiuto del fido.', affects: 'Clienti', effectType: 'minor', reversibility: 2, category: 'C' });
    expect(extra.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'category' } });
    const outside = (await call(app, 'GET', '/systems', USER.fserra)).body;
    const ad = (outside.items ?? outside).find((x: any) => x.name === 'Analisi Documenti');
    expect((await call(app, 'POST', `/systems/${ad.id}/decision-points`, USER.fserra, { name: 'Smistamento', whereFormed: 'Il sistema smista i documenti.', affects: 'Nessuno', effectType: 'minor', reversibility: 1 })).body.error.code).toBe('OVERSIGHT_NOT_REQUIRED');

    const r = await call(app, 'POST', `/systems/${SYSTEM.sistema007}/decision-points`, USER.marco, {
      name: 'Rifiuto automatico del fido',
      whereFormed: 'Sotto un punteggio di 300 la richiesta di fido è rifiutata senza che nessuno la guardi.',
      affects: 'Clienti',
      effectType: 'legal_or_similar',
      reversibility: 3,
      volumePerMonth: 120,
      automatedWithoutReview: true,
      subjectMatter: 'consumer_credit',
    });
    expect(r.status).toBe(201);
    expect(r.body.categoryProposal).toMatchObject({ category: 'A', basis: 'gdpr_art22' });
    expect(r.body.categoryProposal.explanation).toMatch(/Da verificare con un legale/);
    expect(r.body.decisionPoint).toMatchObject({ code: 'DP-007-01', status: 'draft', workflow: { currentStep: 1 } });
    expect(r.body.workflowId).toBe(r.body.decisionPoint.id);
    ids.flow = r.body.decisionPoint.id;
    const t = await openTask(ids.flow, 'oversight_identify');
    expect(t!.assignee_id).toBe(USER.marco);
    const g = await call(app, 'POST', `/tasks/${t!.id}/complete`, USER.marco, {});
    expect(g.status).toBe(409);
    expect(g.body.error.code).toBe('GATE_NOT_SATISFIED');
    expect(g.body.error.details.unmet.map((u: any) => u.key)).toEqual(['category']);
    const less = await call(app, 'PATCH', `/decision-points/${ids.flow}`, USER.marco, { category: 'B', categoryRationale: 'Secondo noi è meno grave.' });
    expect(less.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'categoryRationale', proposed: 'A' } });
    const c = await call(app, 'PATCH', `/decision-points/${ids.flow}`, USER.marco, { category: 'C', categoryRationale: 'x'.repeat(250) });
    expect(c.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'category' } });
    expect((await call(app, 'PATCH', `/decision-points/${ids.flow}`, USER.marco, { nonPrevisto: 1 })).body.error.details.field).toBe('nonPrevisto');
    expect((await call(app, 'PATCH', `/decision-points/${ids.flow}`, USER.davide, { name: 'Tentativo HR' })).status).toBe(404);
    const ok = await call(app, 'PATCH', `/decision-points/${ids.flow}`, USER.marco, { category: 'A', categoryRationale: 'Confermo la proposta: decide solo il sistema.' });
    expect(ok.body).toMatchObject({ category: 'A', categoryBasis: 'gdpr_art22' });
    expect((await call(app, 'POST', `/tasks/${t!.id}/complete`, USER.marco, {})).status).toBe(200);
    expect((await call(app, 'PATCH', `/decision-points/${ids.flow}`, USER.marco, { name: 'Troppo tardi' })).body.error.code).toBe('POINT_LOCKED');
  });
  it('passo 2: A non riducibile, revisori distinti (SoD-7), persone di altri tenant o del board rifiutate', async () => {
    expect((await call(app, 'PUT', `/decision-points/${ids.flow}/design`, USER.laura, { controlModel: 'sampling', doubleValidation: false })).body.error.code).toBe('CATEGORY_A_NOT_REDUCIBLE');
    expect((await call(app, 'PUT', `/decision-points/${ids.flow}/design`, USER.laura, { controlModel: 'in_the_loop', doubleValidation: true, suspensionHolderId: USER.anna })).body.error.details.field).toBe('suspensionHolderId');
    const d = await call(app, 'PUT', `/decision-points/${ids.flow}/design`, USER.laura, {
      controlModel: 'in_the_loop',
      doubleValidation: true,
      suspensionHolderId: USER.marco,
      technicalDisableAvailable: 'yes',
      minReviewSeconds: { ordinary: 60 },
      minReviewSource: 'Cronometraggio di prova su 30 richieste',
      knownErrorRate: 0.03,
      knownErrorSource: 'Prova interna su 500 richieste',
    });
    expect(d.status).toBe(200);
    expect(d.body.allowedModels).toEqual(['in_the_loop']);
    const t = await openTask(ids.flow, 'oversight_design');
    const g = await call(app, 'POST', `/tasks/${t!.id}/complete`, USER.marco, {});
    expect(g.body.error.details.unmet.map((u: any) => u.key)).toEqual(['reviewers']);
    expect((await call(app, 'POST', `/decision-points/${ids.flow}/assignments`, USER.laura, { userId: USER.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Esamina ogni rifiuto', validFrom: '2026-11-01', qualificationRequired: true })).status).toBe(403); // assegnano CAIO e responsabile
    for (const u of [USER.roberto, USER.anna, '00000000-0000-4000-8000-000000000000']) {
      expect((await call(app, 'POST', `/decision-points/${ids.flow}/assignments`, USER.marco, { userId: u, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Esamina', validFrom: '2026-11-01', qualificationRequired: false })).body.error.details.field).toBe('userId');
    }
    const a1 = await call(app, 'POST', `/decision-points/${ids.flow}/assignments`, USER.marco, { userId: USER.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Esamina ogni rifiuto', validFrom: '2026-11-01', qualificationRequired: true });
    expect(a1.status).toBe(201);
    expect(a1.body.assignment).toMatchObject({ userName: 'Davide Ruggiero', oversightRoleLabel: 'Revisore', active: true });
    const same = await call(app, 'POST', `/decision-points/${ids.flow}/assignments`, USER.marco, { userId: USER.davide, oversightRole: 'second_reviewer', tier: 'all', authority: 'Seconda lettura', validFrom: '2026-11-15', qualificationRequired: true });
    expect(same.status).toBe(400);
    expect(same.body.error).toMatchObject({ code: 'SAME_PERSON_DOUBLE_VALIDATION', details: { rule: 'SoD-7', field: 'userId' } });
    expect((await call(app, 'POST', `/decision-points/${ids.flow}/assignments`, USER.marco, { userId: USER.paolo, oversightRole: 'second_reviewer', tier: 'all', authority: 'Seconda lettura', validFrom: '2026-11-01', qualificationRequired: false })).status).toBe(201);
    ids.a1 = a1.body.assignment.id;
    expect((await call(app, 'POST', `/tasks/${t!.id}/complete`, USER.marco, {})).status).toBe(200);
    // chi verifica: Compliance, ma Laura ha progettato → Security
    expect((await openTask(ids.flow, 'oversight_assessment'))!.assignee_id).toBe(USER.paolo);
    expect((await call(app, 'PUT', `/decision-points/${ids.flow}/design`, USER.laura, { controlModel: 'in_the_loop', doubleValidation: false })).body.error.code).toBe('POINT_LOCKED');
  });
  it('passo 3: SoD-OVS-1, nota minima, campi chiusi, capacità calcolata', async () => {
    const sod = await call(app, 'PUT', `/decision-points/${ids.flow}/assessment`, USER.laura, allSatisfied);
    expect(sod.status).toBe(403);
    expect(sod.body.error).toMatchObject({ code: 'SEGREGATION_OF_DUTIES', details: { rule: 'SoD-OVS-1' } });
    expect((await call(app, 'PUT', `/decision-points/${ids.flow}/assessment`, USER.marco, allSatisfied)).status).toBe(403);
    expect((await call(app, 'PUT', `/decision-points/${ids.flow}/assessment`, USER.paolo, { ...allSatisfied, competence: { result: 'satisfied', note: 'breve' } })).body.error.details.field).toBe('competence.note');
    expect((await call(app, 'PUT', `/decision-points/${ids.flow}/assessment`, USER.paolo, { ...allSatisfied, competence: { ...cond(), reviewerName: 'x' } })).body.error.details.field).toBe('competence.reviewerName');
    expect((await call(app, 'PUT', `/decision-points/${ids.flow}/assessment`, USER.paolo, { ...allSatisfied, competence: { result: 'satisfied', evidenceDocumentId: PT.beta } })).body.error.details.field).toBe('competence.evidenceDocumentId');
    const r = await call(app, 'PUT', `/decision-points/${ids.flow}/assessment`, USER.paolo, {
      ...allSatisfied,
      competence: cond('partial'),
      timeAndLoad: cond('satisfied', { shiftMinutes: 480, targetPerShift: 600 }),
    });
    expect(r.status).toBe(200);
    expect(r.body.capacity).toBe(480);
    expect(r.body.warnings[0]).toMatch(/600 casi per turno.*480/);
    const t = await openTask(ids.flow, 'oversight_assessment');
    expect((await call(app, 'POST', `/tasks/${t!.id}/complete`, USER.paolo, {})).status).toBe(200);
    expect((await call(app, 'GET', `/decision-points/${ids.flow}`, USER.fserra)).body).toMatchObject({ status: 'in_approval', workflow: { currentStep: 4 } });
  });
  it('passo 4: per A approva il CAIO; SoD-OVS-2 e Compliance su A/D bloccati prima del gate; «in parte» → azione', async () => {
    const t = await openTask(ids.flow, 'oversight_approval');
    expect(t!.assignee_id).toBe(USER.fserra);
    expect((await call(app, 'POST', `/tasks/${t!.id}/complete`, USER.fserra, {})).body.error.code).toBe('DECISION_REQUIRED');
    // chi ha progettato non approva (riassegnazione solo dal database, per provare il controllo)
    await sql('update tasks set assignee_id = $1 where id = $2', [USER.laura, t!.id]);
    const sod = await call(app, 'POST', `/tasks/${t!.id}/decision`, USER.laura, { action: 'approve_with_conditions', rationale: R, conditions: ['Formazione'] });
    expect(sod.status).toBe(403);
    expect(sod.body.error).toMatchObject({ code: 'SEGREGATION_OF_DUTIES', details: { rule: 'SoD-OVS-2' } });
    // T-174: anche se designer_id dice un altro (cambiato dal database), Laura resta tra chi ha progettato questa
    // versione (contributi in sola aggiunta): ancora SoD-OVS-2
    await sql('update decision_points set designer_id = $1 where id = $2', [USER.fserra, ids.flow]);
    const comp = await call(app, 'POST', `/tasks/${t!.id}/decision`, USER.laura, { action: 'approve_with_conditions', rationale: R, conditions: ['Formazione'] });
    expect(comp.status).toBe(403);
    expect(comp.body.error).toMatchObject({ code: 'SEGREGATION_OF_DUTIES', details: { rule: 'SoD-OVS-2' } });
    await sql('update decision_points set designer_id = $1 where id = $2', [USER.laura, ids.flow]);
    await sql('update tasks set assignee_id = $1 where id = $2', [USER.fserra, t!.id]);
    const det = (await call(app, 'GET', `/tasks/${t!.id}`, USER.fserra)).body;
    expect([...det.allowedActions].sort()).toEqual(['approve', 'approve_with_conditions', 'reject', 'request_integration']);
    expect(det.actionLabels.reject).toMatch(/Non approvare/);
    expect(det.conditions.find((c: any) => c.key === 'no_partial')).toMatchObject({ satisfied: false, waivable: true });
    const gate = await call(app, 'POST', `/tasks/${t!.id}/decision`, USER.fserra, { action: 'approve', rationale: R });
    expect(gate.status).toBe(409);
    expect(gate.body.error.details.unmet.map((u: any) => u.key)).toEqual(['no_partial']);
    const before = (await sql(`select count(*)::int as n from tasks where category in ('condition', 'decision_condition')`))[0].n;
    const ok = await call(app, 'POST', `/tasks/${t!.id}/decision`, USER.fserra, { action: 'approve_with_conditions', rationale: R, conditions: ['Formare i revisori sui limiti del punteggio'] });
    expect(ok.status).toBe(200);
    expect(ok.body.waivedConditions.map((w: any) => w.key)).toEqual(['no_partial']);
    expect((await sql(`select count(*)::int as n from tasks where category in ('condition', 'decision_condition')`))[0].n).toBe(before);
    const d = (await call(app, 'GET', `/decision-points/${ids.flow}`, USER.fserra)).body;
    expect(d).toMatchObject({ status: 'approved', version: 1, workflow: null, approvalConditions: ['Formare i revisori sui limiti del punteggio'] });
    expect(d.actions).toEqual([expect.objectContaining({ ownerName: 'Davide Ruggiero', kind: 'corrective', status: 'open' })]);
    expect(d.versions).toHaveLength(1);
    expect(d.nextUpload).toEqual({ period: '2026-10', dueDate: '2026-11-10' });
    expect(await openTask(ids.flow, 'oversight_metrics')).toBeTruthy();
    const act = (await call(app, 'GET', `/actions/${d.actions[0].id}`, USER.fserra)).body;
    expect(act).toMatchObject({ originType: 'oversight', originId: ids.flow, originLabel: 'da sorveglianza umana' });
    const due = (await sql('select due_date from actions where id = $1', [d.actions[0].id]))[0].due_date;
    expect(due).toBe('2027-01-29'); // +60 giorni dal 30/11
  });
  it('rimando alla progettazione e mancata approvazione', async () => {
    const p1 = await newPointToApproval('Limite di fido proposto');
    expect(p1.approver).toBe(USER.fserra); // Laura (Compliance) ha verificato: approva il CAIO
    expect((await call(app, 'POST', `/tasks/${p1.approvalTaskId}/decision`, USER.fserra, { action: 'request_integration', rationale: R })).status).toBe(200);
    expect((await call(app, 'GET', `/decision-points/${p1.id}`, USER.marco)).body).toMatchObject({ status: 'draft', workflow: { currentStep: 2 } });
    expect(await openTask(p1.id, 'oversight_design')).toBeTruthy();
    // la verifica del giro precedente non vale per il nuovo passo 3
    expect((await call(app, 'POST', `/tasks/${(await openTask(p1.id, 'oversight_design'))!.id}/complete`, USER.marco, {})).status).toBe(200);
    const g = await call(app, 'POST', `/tasks/${(await openTask(p1.id, 'oversight_assessment'))!.id}/complete`, USER.laura, {});
    expect(g.body.error.details.unmet.map((u: any) => u.key)).toEqual(['assessed']);
    const p2 = await newPointToApproval('Sollecito automatico', { category: 'C' });
    expect((await call(app, 'POST', `/tasks/${p2.approvalTaskId}/decision`, USER.fserra, { action: 'reject', rationale: R })).status).toBe(200);
    const d = (await call(app, 'GET', `/decision-points/${p2.id}`, USER.marco)).body;
    expect(d).toMatchObject({ status: 'rejected', operating: false });
    expect(d.nextStep.heading).toBe('Controllo non approvato');
    expect(d.history.map((h: any) => h.action)).toContain('oversight.point_rejected');
  });
  it('incarichi: fine con validUntil (mai prima dell’inizio), registro, isolamento dell’ID', async () => {
    expect((await call(app, 'PATCH', `/oversight-assignments/${ids.a1}`, USER.marco, { validUntil: '2026-10-01' })).body.error.details.field).toBe('validUntil');
    expect((await call(app, 'PATCH', `/oversight-assignments/${ids.a1}`, USER.laura, { validUntil: '2026-12-31' })).status).toBe(403);
    expect((await call(app, 'PATCH', `/oversight-assignments/${ids.a1}`, USER.giulia, { validUntil: '2026-12-31' })).status).toBe(404);
    const [betaAsg] = await sql('select id from oversight_assignments where tenant_id = $1', [TENANT.beta]);
    expect((await call(app, 'PATCH', `/oversight-assignments/${betaAsg.id}`, USER.fserra, { validUntil: '2026-12-31' })).status).toBe(404);
    const r = await call(app, 'PATCH', `/oversight-assignments/${ids.a1}`, USER.marco, { validUntil: '2026-12-31', userId: USER.paolo });
    expect(r.body.error.details.field).toBe('userId');
    const ok = await call(app, 'PATCH', `/oversight-assignments/${ids.a1}`, USER.marco, { validUntil: '2026-12-31' });
    expect(ok.body.assignment).toMatchObject({ validUntil: '2026-12-31', active: true });
  });
});

describe('Dati mensili, segnali, allarme e CSV', () => {
  it('regole: schema chiuso (mai dati di persone), somma, esiti, solo mesi chiusi, punto approvato', async () => {
    const base = { period: '2026-10', totalCritical: 100, reviewed: 100, autoWithoutReview: 0, deviations: 5, medianReviewSeconds: { ordinary: 90 } };
    const p = await call(app, 'POST', `/decision-points/${ids.flow}/metrics`, USER.marco, { ...base, reviewerName: 'Mario' });
    expect(p.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'reviewerName' } });
    expect(p.body.error.message).toMatch(/mai dati di singole persone/);
    expect((await call(app, 'POST', `/decision-points/${ids.flow}/metrics`, USER.marco, { ...base, medianReviewSeconds: { ordinary: 90, byReviewer: { a: 1 } } })).body.error.details.field).toBe('medianReviewSeconds.byReviewer');
    expect((await call(app, 'POST', `/decision-points/${ids.flow}/metrics`, USER.marco, { ...base, totalCritical: 99 })).body.error.details.field).toBe('totalCritical');
    expect((await call(app, 'POST', `/decision-points/${ids.flow}/metrics`, USER.marco, { ...base, deviations: 101 })).body.error.details.field).toBe('deviations');
    expect((await call(app, 'POST', `/decision-points/${ids.flow}/metrics`, USER.marco, { ...base, period: '2026-11' })).body.error.details.field).toBe('period');
    expect((await call(app, 'POST', `/decision-points/${ids.flow}/metrics`, USER.marco, { ...base, reviewed: -1, totalCritical: -1 })).body.error.details.field).toBe('totalCritical');
    expect((await call(app, 'POST', `/decision-points/${PT.cv02}/metrics`, USER.giulia, base)).body.error.code).toBe('POINT_NOT_APPROVED');
    expect((await call(app, 'POST', `/decision-points/${ids.flow}/metrics`, USER.elena, base)).status).toBe(403);
    const ok = await call(app, 'POST', `/decision-points/${ids.flow}/metrics`, USER.marco, base);
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ metrics: { version: 1, source: 'manual', importedByName: 'Marco Rinaldi' }, signals: [], actionsCreated: [] });
    expect(ok.body.metrics).not.toHaveProperty('importedBy');
    expect(await openTask(ids.flow, 'oversight_metrics')).toBeUndefined(); // il promemoria si chiude da solo
  });
  it('allarme: verifica anticipata all’auditor non coinvolto (+30) e attività a chi può sospendere (+3), una volta sola; nuova versione del mese', async () => {
    const alarm = { period: '2026-10', totalCritical: 100, reviewed: 98, autoWithoutReview: 2, deviations: 5, medianReviewSeconds: { ordinary: 90 } };
    const r = await call(app, 'POST', `/decision-points/${ids.flow}/metrics`, USER.marco, alarm);
    expect(r.status).toBe(201);
    expect(r.body.metrics.version).toBe(2);
    expect(r.body.signals).toEqual([expect.objectContaining({ key: 'auto_without_review', level: 'alarm' })]);
    expect(r.body.actionsCreated).toEqual([expect.objectContaining({ kind: 'early_verification' })]);
    const ev = (await sql('select owner_id, due_date, origin_type, kind from actions where id = $1', [r.body.actionsCreated[0].id]))[0];
    expect(ev).toMatchObject({ owner_id: USER.elena, due_date: '2026-12-30', origin_type: 'oversight', kind: 'detective' });
    const t = await openTask(ids.flow, 'oversight_alarm');
    expect(t!.assignee_id).toBe(USER.marco);
    const n = (await sql(`select urgent from notifications where user_id = $1 and title like 'Hai un’attività: Valuta se sospendere%' order by created_at desc limit 1`, [USER.marco]))[0];
    expect(n.urgent).toBe(true);
    // D13: nessuna notifica al CAIO sugli allarmi
    expect((await sql(`select count(*)::int as n from notifications where user_id = $1 and title like '%sospendere%'`, [USER.fserra]))[0].n).toBe(0);
    const again = await call(app, 'POST', `/decision-points/${ids.flow}/metrics`, USER.marco, alarm);
    expect(again.body.actionsCreated).toEqual([]);
    expect((await sql(`select count(*)::int as n from tasks where subject_id = $1 and category = 'oversight_alarm' and status = 'open'`, [ids.flow]))[0].n).toBe(1);
    const d = (await call(app, 'GET', `/decision-points/${ids.flow}`, USER.marco)).body;
    expect(d.periods[0].version).toBe(3);
    expect(d.operating).toBe(false);
    expect((await sql(`select count(*)::int as n from oversight_metrics where decision_point_id = $1 and period = '2026-10'`, [ids.flow]))[0].n).toBe(3); // le versioni precedenti restano
    // il titolare della sospensione registra la valutazione
    expect((await call(app, 'POST', `/tasks/${t!.id}/complete`, USER.marco, { rationale: 'Sospesi i rifiuti automatici in attesa della verifica.' })).status).toBe(200);
    expect((await call(app, 'GET', `/decision-points/${ids.flow}`, USER.marco)).body.history.map((h: any) => h.action)).toContain('oversight.alarm_reviewed');
    // l'auditor vede l'attività dell'azione
    expect((await call(app, 'GET', '/tasks', USER.elena)).body.some((x: any) => x.actionId === r.body.actionsCreated[0].id)).toBe(true);
  });
  it('tempi senza base registrata → 409 TIME_DATA_BASIS_MISSING; nuova base con documento, revoca della precedente', async () => {
    await sql(`update oversight_time_bases set revoked_at = now() where tenant_id = $1 and revoked_at is null`, [TENANT.alfa]);
    const miss = await call(app, 'POST', `/decision-points/${ids.flow}/metrics`, USER.marco, { period: '2026-09', totalCritical: 10, reviewed: 10, autoWithoutReview: 0, deviations: 1, medianReviewSeconds: { ordinary: 80 } });
    expect(miss.status).toBe(409);
    expect(miss.body.error).toMatchObject({ code: 'TIME_DATA_BASIS_MISSING', details: { field: 'medianReviewSeconds' } });
    expect((await call(app, 'POST', `/decision-points/${ids.flow}/metrics`, USER.marco, { period: '2026-09', totalCritical: 10, reviewed: 10, autoWithoutReview: 0, deviations: 1 })).status).toBe(201);
    expect((await call(app, 'GET', '/oversight', USER.fserra)).body.timeDataBasis.registered).toBe(false);
    expect((await uploadDoc(USER.roberto)).status).toBe(403);
    const doc = await uploadDoc(USER.davide, 'Informativa HR sui tempi');
    expect(doc.status).toBe(201);
    expect(doc.body).toMatchObject({ title: 'Informativa HR sui tempi' });
    expect(doc.body.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await call(app, 'PUT', '/settings/oversight/time-data-basis', USER.marco, { scope: 'tenant', documentId: doc.body.documentId, workersInformedAt: '2026-11-20' })).status).toBe(403);
    expect((await call(app, 'PUT', '/settings/oversight/time-data-basis', USER.davide, { scope: 'tenant', documentId: doc.body.documentId, workersInformedAt: '2027-01-01' })).body.error.details.field).toBe('workersInformedAt');
    expect((await call(app, 'PUT', '/settings/oversight/time-data-basis', USER.davide, { scope: 'system', systemId: SYSTEM.betaChatbot, documentId: doc.body.documentId, workersInformedAt: '2026-11-20' })).body.error.details.field).toBe('systemId');
    expect((await call(app, 'PUT', '/settings/oversight/time-data-basis', USER.davide, { scope: 'tenant', documentId: PT.beta, workersInformedAt: '2026-11-20' })).body.error.details.field).toBe('documentId');
    const b = await call(app, 'PUT', '/settings/oversight/time-data-basis', USER.davide, { scope: 'tenant', documentId: doc.body.documentId, workersInformedAt: '2026-11-20' });
    expect(b.status).toBe(200);
    expect(b.body.basis).toMatchObject({ scope: 'tenant', systemId: null, registeredByName: 'Davide Ruggiero', documentTitle: 'Informativa HR sui tempi' });
    const again = await call(app, 'PUT', '/settings/oversight/time-data-basis', USER.laura, { scope: 'tenant', documentId: doc.body.documentId, workersInformedAt: '2026-11-21' });
    expect(again.status).toBe(200);
    expect((await sql(`select count(*)::int as n from oversight_time_bases where tenant_id = $1 and revoked_at is null`, [TENANT.alfa]))[0].n).toBe(1);
    expect((await sql(`select count(*)::int as n from oversight_time_bases where tenant_id = $1`, [TENANT.alfa]))[0].n).toBe(3); // revocate, non cancellate
    // una sola voce di registro per l'organizzazione, visibile nella storia dei punti nati prima
    const ev = await sql(`select system_id from audit_events where tenant_id = $1 and action = 'oversight.time_basis_registered' and entity_id = $2`, [TENANT.alfa, b.body.basis.id]);
    expect(ev).toEqual([{ system_id: null }]);
    expect((await call(app, 'GET', `/decision-points/${PT.cv01}`, USER.fserra)).body.history.map((h: any) => h.action)).toContain('oversight.time_basis_registered');
  });
  it('CSV: colonne con nomi di persone rifiutate in blocco; righe per punto con esito; isolamento; limiti', async () => {
    const before = (await sql('select count(*)::int as n from oversight_metrics'))[0].n;
    const bad = await importCsv(USER.laura, 'pointCode,period,totalCritical,reviewed,autoWithoutReview,deviations,reviewerName\nDP-012-01,2026-09,10,10,0,1,Mario Rossi\n');
    expect(bad.status).toBe(400);
    expect(bad.body.error.details).toMatchObject({ field: 'columns', columns: ['reviewerName'] });
    expect(JSON.stringify(bad.body)).not.toContain('Mario Rossi');
    expect((await sql('select count(*)::int as n from oversight_metrics'))[0].n).toBe(before);
    expect((await importCsv(USER.laura, 'pointCode;period\nDP-012-01;2026-09\n')).body.error.details).toMatchObject({ field: 'columns', columns: ['totalCritical', 'reviewed', 'autoWithoutReview', 'deviations'] });
    const csv = [
      'pointCode;period;totalCritical;reviewed;autoWithoutReview;deviations;medianReviewSecondsOrdinary',
      'DP-012-01;2026-09;1000;50;950;2;41',
      'DP-011-02;2026-09;10;10;0;0;',
      'DP-002-01;2026-09;10;10;0;0;',
      'DP-999-99;2026-09;10;10;0;0;',
      'DP-012-01;2026-08;10;9;0;0;',
      'DP-012-01;2027-01;10;10;0;0;',
      'DP-012-01;2026-07;dieci;10;0;0;',
    ].join('\n');
    const r = await importCsv(USER.laura, csv);
    expect(r.status).toBe(200);
    expect(r.body.imported).toBe(1);
    expect(r.body.rejected.map((x: any) => x.line)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(r.body.rejected[0].reason).toBe('Punto non approvato');
    expect(r.body.rejected[1].reason).toBe('Punto decisionale non trovato'); // Beta: come inesistente
    expect(r.body.rejected[2].reason).toBe('Punto decisionale non trovato');
    expect(r.body.rejected[3].reason).toMatch(/devono dare il totale/);
    expect(r.body.rejected[4].reason).toMatch(/mesi già chiusi/);
    expect(JSON.stringify(r.body)).not.toContain('dieci');
    const m = (await sql(`select source, imported_by from oversight_metrics where decision_point_id = $1 and period = '2026-09'`, [PT.sc01]))[0];
    expect(m).toMatchObject({ source: 'csv', imported_by: USER.laura });
    // il responsabile importa solo per i propri impieghi
    expect((await importCsv(USER.marco, 'pointCode,period,totalCritical,reviewed,autoWithoutReview,deviations\nDP-012-01,2026-06,10,10,0,1\n')).body.rejected[0].reason).toBe('Punto decisionale non trovato');
    expect((await importCsv(USER.elena, 'pointCode,period,totalCritical,reviewed,autoWithoutReview,deviations\nDP-012-01,2026-06,10,10,0,1\n')).status).toBe(403);
    const big = 'pointCode,period,totalCritical,reviewed,autoWithoutReview,deviations\n' + 'DP-012-01,2026-06,10,10,0,1\n'.repeat(501);
    expect((await importCsv(USER.laura, big)).status).toBe(400);
    const huge = Buffer.alloc(600 * 1024, 'a');
    expect((await importCsv(USER.laura, huge)).status).toBe(413); // oltre il limite generale degli upload (prima di quello del CSV)
  });
  it('nessun dato di persone nei dati mensili; sola aggiunta e niente DELETE per l’utente dell’applicazione', async () => {
    const cols = (await sql(`select column_name from information_schema.columns where table_name = 'oversight_metrics'`)).map((r: any) => r.column_name);
    expect(cols.filter((c: string) => /user|reviewer|operator|person|name/.test(c))).toEqual([]);
    await expect(sql(`update oversight_metrics set deviations = 0 where decision_point_id = $1`, [PT.cv01])).rejects.toThrow();
    await expect(sql(`update oversight_assessments set conditions = '{}'::jsonb where decision_point_id = $1`, [PT.cv01])).rejects.toThrow();
    await expect(sql(`update decision_points set code = 'DP-X' where id = $1`, [PT.cv01])).rejects.toThrow();
    const appPool = new pg.Pool({ connectionString: TEST_DB, max: 1 });
    try {
      const c = await appPool.connect();
      try {
        await c.query('begin');
        await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
        expect((await c.query('select count(*)::int as n from decision_points')).rows[0].n).toBeGreaterThan(0);
        expect((await c.query('select count(*)::int as n from decision_points where tenant_id = $1', [TENANT.beta])).rows[0].n).toBe(0); // RLS
        await expect(c.query('delete from oversight_metrics')).rejects.toThrow(/permission denied/);
        await c.query('rollback');
      } finally {
        c.release();
      }
    } finally {
      await appPool.end();
    }
  });
});

describe('Lavori automatici, dashboard, score e presidio spento', () => {
  it('promemoria mensile: attività al responsabile con scadenza il 10, idempotente, solo a presidio attivo', async () => {
    const { db, pool } = createDb(TEST_DB);
    try {
      const at = new Date('2026-12-02T08:00:00Z');
      await runDeadlineJob(db, { at });
      const rows = await sql(`select subject_id, assignee_id, due_date, title from tasks where category = 'oversight_metrics' and status = 'open' and title like '%novembre 2026'`);
      const bySubject = Object.fromEntries(rows.map((r: any) => [r.subject_id, r]));
      expect(bySubject[PT.cv01]).toMatchObject({ assignee_id: USER.giulia, due_date: '2026-12-10' });
      expect(bySubject[PT.sc01]).toMatchObject({ assignee_id: USER.laura, due_date: '2026-12-10' });
      expect(bySubject[PT.beta]).toBeUndefined();
      await runDeadlineJob(db, { at });
      expect((await sql(`select count(*)::int as n from tasks where category = 'oversight_metrics' and status = 'open' and title like '%novembre 2026'`))[0].n).toBe(rows.length);
      expect(lastClosedPeriod('2026-12-02')).toBe('2026-11');
    } finally {
      await pool.end();
    }
  });
  it('dashboard: riquadro per ruolo; score-1.3.0 con provenance autodichiarata', async () => {
    const d = (await call(app, 'GET', '/dashboard', USER.fserra)).body;
    expect(d.oversight).toMatchObject({ required: 3, operating: 1, alarms: 2 });
    expect(d.oversight.boardFallback).toMatchObject({ approvals: expect.any(Number), caioDesigned: expect.any(Number) });
    expect(d.governance.rulesVersion).toBe('score-1.3.0');
    const h = d.governance.components.find((c: any) => c.key === 'human_oversight');
    expect(h).toMatchObject({ numerator: 1, denominator: 3, provenance: 'self_declared' });
    expect((await call(app, 'GET', '/dashboard', USER.giulia)).body.oversight).toMatchObject({ required: 1, operating: 0, alarms: 1 });
    expect((await call(app, 'GET', '/dashboard', USER.davide)).body.oversight).toBeNull();
    expect((await call(app, 'GET', '/dashboard', USER.chiara)).body.oversight).toBeNull();
  });
  it('presidio spento: rotte 409, attività non completabili, dashboard e score come prima', async () => {
    await setModule(TENANT.alfa, false);
    try {
      expect((await call(app, 'GET', '/oversight', USER.fserra)).body.error.code).toBe('MODULE_INACTIVE');
      expect((await call(app, 'POST', `/decision-points/${PT.sc01}/metrics`, USER.laura, { period: '2026-05', totalCritical: 1, reviewed: 1, autoWithoutReview: 0, deviations: 0 })).body.error.code).toBe('MODULE_INACTIVE');
      const t = await openTask(PT.cv02, 'oversight_identify');
      expect((await call(app, 'POST', `/tasks/${t!.id}/complete`, USER.giulia, {})).body.error.code).toBe('MODULE_INACTIVE');
      expect((await call(app, 'GET', '/tasks', USER.giulia)).body.some((x: any) => x.module === 'oversight')).toBe(false);
      const d = (await call(app, 'GET', '/dashboard', USER.fserra)).body;
      expect(d.oversight).toBeNull();
      expect(d.governance.rulesVersion).toBe('score-1.2.0');
      expect(d.governance.components.find((c: any) => c.key === 'human_oversight')).not.toHaveProperty('provenance');
    } finally {
      await setModule(TENANT.alfa, true);
    }
  });
  it('policy interna dell’organizzazione: solo CAIO/Compliance, impieghi del tenant; cambia il perimetro', async () => {
    expect((await call(app, 'PUT', '/settings/oversight/internal-policy', USER.marco, { systemIds: [] })).status).toBe(403);
    expect((await call(app, 'PUT', '/settings/oversight/internal-policy', USER.fserra, { systemIds: [SYSTEM.betaChatbot] })).body.error.details.field).toBe('systemIds');
    const r = await call(app, 'PUT', '/settings/oversight/internal-policy', USER.fserra, { systemIds: [], note: 'Nessun impiego per policy' });
    expect(r.status).toBe(200);
    expect((await call(app, 'GET', `/systems/${SYSTEM.supportoClienti}/oversight`, USER.fserra)).body.required).toBe(false);
    expect((await call(app, 'GET', '/oversight', USER.fserra)).body.systems).toHaveLength(2);
    expect((await call(app, 'PUT', '/settings/oversight/internal-policy', USER.laura, { systemIds: [SYSTEM.supportoClienti] })).status).toBe(200);
    expect((await call(app, 'GET', `/systems/${SYSTEM.supportoClienti}/oversight`, USER.fserra)).body.requiredBecause).toBe('internal_policy');
  });
});

describe('Regole pure', () => {
  it('proposta di categoria, segnali e regole dei dati', () => {
    expect(proposalOf({ automatedWithoutReview: true, effectType: 'legal_or_similar', subjectMatter: 'other' }).category).toBe('A');
    expect(proposalOf({ automatedWithoutReview: false, effectType: 'minor', subjectMatter: 'employment' })).toMatchObject({ category: 'D', basis: 'pending_legal_review' });
    expect(proposalOf({ automatedWithoutReview: false, effectType: 'significant', subjectMatter: 'other' }).category).toBe('B');
    expect(proposalOf({ automatedWithoutReview: false, effectType: 'minor', subjectMatter: 'other' }).category).toBe('C');
    const p = { minReviewSeconds: { ordinary: 45 }, knownErrorRate: 0.04, category: 'A' };
    const m = { reviewed: 100, deviations: 3, autoWithoutReview: 0, medianReviewSeconds: { ordinary: 50 }, uncertainCases: 10, uncertainDeviations: 0 };
    expect(signalsOf(p, m).map((s) => `${s.key}:${s.level}`)).toEqual(['review_time:attention', 'uncertain:attention']);
    expect(signalsOf(p, { ...m, deviations: 1 }).map((s) => `${s.key}:${s.level}`)).toContain('deviations:attention');
    expect(referencePeriod('2026-12-05')).toBe('2026-10');
    expect(referencePeriod('2026-12-11')).toBe('2026-11');
    expect(metricsProblem({ period: '2026-10', totalCritical: 5, reviewed: 5, autoWithoutReview: 0, deviations: 1, uncertainCases: 2, uncertainDeviations: 3 }, true, '2026-11-30')?.field).toBe('uncertainDeviations');
  });
});
