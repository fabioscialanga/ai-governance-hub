/**
 * MVP 2, tappa 1 — incidenti, azioni, comunicazioni dovute, politica, orologio delle scadenze.
 * Casi di `docs/analisi/09-mvp2/01-incidenti-e-azioni.md` §9 (A = accettazione, S = sicurezza), compresi i tentativi
 * di aggirare i gate. Le manipolazioni del tempo (periodo di osservazione, termini) passano dal database di test con
 * l'utente proprietario: mai dal client.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, multipart, SYSTEM, TASK, TENANT, TEST_ADMIN_DB, TEST_DB, USER, MIN_PDF } from './helpers.js';
import { createDb } from '../src/db/client.js';
import { runDeadlineJob } from '../src/jobs/deadlines.js';
import { setReferenceDate } from '../src/util/dates.js';
import { parseDefinition } from '../src/workflow/engine.js';
import { BUILTIN_DEFINITIONS, incident as incidentV1 } from '../src/workflow/definitions.js';
import { incidentV2 } from '../src/workflow/definitions-incident.js';
import { computeSeverity } from '../src/incidents/severity.js';
import { evalWhen } from '../src/workflow/when.js';

let app: FastifyInstance;
let admin: pg.Pool;
const ids: Record<string, string> = {};
const R = 'Motivazione di prova sufficientemente lunga.';

async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
async function incidentByCode(code: string, user = USER.fserra) {
  const r = await call(app, 'GET', '/incidents?status=all', user);
  return r.body.items.find((i: any) => i.code === code);
}
async function openTaskOf(incidentId: string, category: string) {
  const [t] = await sql(`select id, assignee_id from tasks where subject_id = $1 and category = $2 and status = 'open'`, [incidentId, category]);
  return t as { id: string; assignee_id: string | null } | undefined;
}
async function uploadProof(actionId: string, user: string, content: Buffer = Buffer.from('prova di esecuzione\n'), name = 'prova.txt') {
  const mp = multipart({ note: 'prova' }, { name, content });
  const res = await app.inject({ method: 'POST', url: `/api/v1/actions/${actionId}/proofs`, headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
/** «adesso» del server nei test: giorno di riferimento (30/11/2026) con l'ora reale */
const refNow = () => new Date(`2026-11-30T${new Date().toISOString().slice(11)}`);
const nowIso = (minus = 0) => new Date(refNow().getTime() - minus).toISOString();

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
  ids.inc000 = (await incidentByCode('INC-2026-000')).id;
  ids.inc001 = (await incidentByCode('INC-2026-001')).id;
  ids.inc002 = (await incidentByCode('INC-2026-002')).id;
});
afterAll(async () => {
  setReferenceDate('2026-11-30');
  await admin.end();
  await app.close();
});

describe('estensioni del motore (E1–E10): le definizioni v1 restano valide', () => {
  it('le definizioni esistenti e la v2 dell’incidente si caricano; set_subject su un campo non ammesso è un errore di definizione', () => {
    for (const d of BUILTIN_DEFINITIONS) expect(() => parseDefinition(d)).not.toThrow();
    expect(parseDefinition(incidentV1).version).toBe(1);
    const bad = structuredClone(incidentV2) as any;
    bad.steps[1].onEnter = [{ type: 'set_subject', fields: { severity: 's4' } }];
    expect(() => parseDefinition(bad)).toThrow(/non ammesso/);
    const badSubject = structuredClone(incidentV1) as any;
    badSubject.steps[1].onEnter = [{ type: 'set_subject', fields: { status: 'x' } }];
    expect(() => parseDefinition(badSubject)).toThrow(/set_subject/);
  });
  it('when: campo dell’oggetto, fatto dell’impiego, modalità del tenant', () => {
    const scope = { subject: { severity: 's2', art26_5InForce: false }, systemProfile: { affectsNaturalPersons: true }, tenantMode: 'enterprise' as const };
    expect(evalWhen({ subjectField: 'severity', op: 'in', value: ['s1', 's2'] }, scope)).toBe(true);
    expect(evalWhen({ subjectField: 'art26_5InForce', op: 'isTrue' }, scope)).toBe(false);
    expect(evalWhen({ systemFact: 'affectsNaturalPersons', op: 'isTrue' }, scope)).toBe(true);
    expect(evalWhen({ tenantMode: 'light', op: 'eq', value: 'light' }, { ...scope, tenantMode: 'light' })).toBe(true);
  });
  it('gravità: tabella dei casi (tre dimensioni, innalzamenti, forzature)', () => {
    expect(computeSeverity({ harmLevel: 2, extent: 3, reversibility: 2 }, {}).severity).toBe('s2');
    expect(computeSeverity({ harmLevel: 2, extent: 1, reversibility: 1 }, {}).severity).toBe('s3');
    expect(computeSeverity({ harmLevel: 4, extent: 4, reversibility: 4 }, {}).severity).toBe('s1');
    expect(computeSeverity({ harmLevel: 1, extent: 1, reversibility: 1 }, {}).severity).toBe('s4');
    expect(computeSeverity({ harmLevel: 1, extent: 1, reversibility: 1 }, { seriousIncidentCandidate: 'to_assess' }).severity).toBe('s1');
    expect(computeSeverity({ harmLevel: 1, extent: 1, reversibility: 1 }, { art26_5Risk: 'yes' }).severity).toBe('s1');
    expect(computeSeverity({ harmLevel: 1, extent: 1, reversibility: 1 }, { personalDataBreach: 'yes' }).severity).toBe('s2');
    expect(computeSeverity({ harmLevel: 2, extent: 3, reversibility: 2 }, {}).explanation).toMatch(/si alza di un livello/);
  });
});

describe('dati dimostrativi e correzione dei due difetti', () => {
  it('INC-2026-001 è fermo all’analisi; per Franco (validatore) manca la seconda metà', async () => {
    const d = (await call(app, 'GET', `/incidents/${ids.inc001}`, USER.fserra)).body;
    expect(d.status).toBe('analysis');
    expect(d.severity.value).toBe('s2');
    expect(d.durations.detectionMinutes).toBe(120);
    expect(d.durations.containmentMinutes).toBe(300);
    expect(d.nextStep.heading).toBe('In attesa di Paolo Greco');
    expect(d.nextStep.sentence).toMatch(/seconda metà/);
    expect(d.nextStep.primaryAction).toBeNull();
    expect(d.workflow.totalSteps).toBe(7);
    const p = (await call(app, 'GET', `/incidents/${ids.inc001}`, USER.paolo)).body;
    expect(p.nextStep.heading).toMatch(/Tocca a te: perché è successo/);
    expect(p.nextStep.primaryAction.kind).toBe('write_rca');
  });
  it('difetto 2 corretto: la validazione è una decisione sui testi, non su caselle (A10)', async () => {
    const c = await call(app, 'POST', `/tasks/${TASK.incidentRca}/complete`, USER.fserra, { rationale: 'Causa trovata.' });
    expect(c.status).toBe(409);
    expect(c.body.error.code).toBe('DECISION_REQUIRED');
    const r = await call(app, 'POST', `/tasks/${TASK.incidentRca}/decision`, USER.fserra, { action: 'approve', rationale: R });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('GATE_NOT_SATISFIED');
    const keys = r.body.error.details.unmet.map((u: any) => u.key);
    expect(keys).toContain('rca_detection');
    expect(keys).toContain('rca_submitted');
    expect(keys).not.toContain('rca_cause');
    const detail = (await call(app, 'GET', `/tasks/${TASK.incidentRca}`, USER.fserra)).body;
    expect(detail.actionLabels.approve).toBe('Valida l’analisi');
    expect(detail.reasonCodes.map((x: any) => x.code)).toContain('generic_cause');
  });
  it('difetto 1 corretto: il responsabile del sistema non classifica (A2), il tentativo è registrato', async () => {
    const r = await call(app, 'POST', `/incidents/${ids.inc002}/triage`, USER.giulia, {
      family: 'harmful_outcome', harmLevel: 3, extent: 2, reversibility: 2, seriousIncidentCandidate: 'to_assess', personalDataBreach: 'no', incidentManagerId: USER.paolo, rationale: R,
    });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    const ev = await sql(`select summary from audit_events where action = 'security.segregation_denied' and entity_id = $1`, [ids.inc002]);
    expect(ev.length).toBe(1);
    const t = await openTaskOf(ids.inc002, 'incident_triage');
    expect(t?.assignee_id).toBe(USER.paolo);
  });
  it('S4: board e auditor non classificano', async () => {
    const body = { family: 'harmful_outcome', harmLevel: 3, extent: 2, reversibility: 2, seriousIncidentCandidate: 'to_assess', personalDataBreach: 'no', incidentManagerId: USER.paolo, rationale: R };
    expect((await call(app, 'POST', `/incidents/${ids.inc002}/triage`, USER.roberto, body)).status).toBe(404); // il board non vede un incidente non classificato
    expect((await call(app, 'POST', `/incidents/${ids.inc002}/triage`, USER.elena, body)).status).toBe(403);
  });
  it('S5/S10: gravità dal client e motivazione corta rifiutate', async () => {
    const base = { family: 'harmful_outcome', harmLevel: 3, extent: 2, reversibility: 2, seriousIncidentCandidate: 'to_assess', personalDataBreach: 'no', incidentManagerId: USER.paolo };
    expect((await call(app, 'POST', `/incidents/${ids.inc002}/triage`, USER.paolo, { ...base, rationale: R, severity: 's4' })).status).toBe(400);
    expect((await call(app, 'POST', `/incidents/${ids.inc002}/triage`, USER.paolo, { ...base, rationale: 'corta' })).status).toBe(400);
    // art. 26(5) non ancora in vigore per Selezione CV: la domanda non si pone (A7)
    const r = await call(app, 'POST', `/incidents/${ids.inc002}/triage`, USER.paolo, { ...base, rationale: R, art26_5Risk: 'no' });
    expect(r.status).toBe(400);
    expect(r.body.error.details.field).toBe('art26_5Risk');
  });
  it('A4/A7: «da valutare» forza S1; art. 73 escluso (utilizzatore), art. 26(5) non in vigore, board informato', async () => {
    const r = await call(app, 'POST', `/incidents/${ids.inc002}/triage`, USER.paolo, {
      family: 'harmful_outcome', harmLevel: 3, extent: 2, reversibility: 2, seriousIncidentCandidate: 'to_assess', personalDataBreach: 'no', incidentManagerId: USER.paolo, rationale: R,
    });
    expect(r.status).toBe(200);
    expect(r.body.incident.severity.value).toBe('s1');
    expect(r.body.incident.status).toBe('containing');
    const by = Object.fromEntries(r.body.obligations.map((o: any) => [o.regime, o]));
    expect(by.aia_art73.status).toBe('excluded_by_profile');
    expect(by.aia_art73.explanation).toMatch(/non è fornitore/);
    expect(by.aia_art26_5.status).toBe('not_in_force');
    expect(by.aia_art26_5.explanation).toMatch(/2 dicembre 2027/);
    expect(by.gdpr_art33.status).toBe('not_required');
    const notes = (await call(app, 'GET', '/notifications', USER.roberto)).body;
    expect(notes.items.some((n: any) => n.event === 'incident.board_information')).toBe(true);
    const board = await call(app, 'GET', `/incidents/${ids.inc002}`, USER.roberto);
    expect(board.status).toBe(200);
    expect(board.body.whatHappened).toBeNull();
    expect(board.body.nextStep.heading).toMatch(/Incidente S1 su Selezione CV/);
  });
  it('A20: abbassare la gravità chiede il livello superiore; i termini non cambiano', async () => {
    const before = (await call(app, 'GET', `/incidents/${ids.inc002}`, USER.fserra)).body;
    const r = await call(app, 'POST', `/incidents/${ids.inc002}/severity-revisions`, USER.paolo, { harmLevel: 1, extent: 1, reversibility: 1, seriousIncidentCandidate: 'no', rationale: R });
    expect(r.status).toBe(202);
    const task = (await call(app, 'GET', `/tasks/${r.body.taskId}`, USER.fserra)).body;
    expect(task.assigneeId).toBe(USER.fserra);
    expect(task.category).toBe('severity_downgrade');
    expect((await call(app, 'POST', `/tasks/${r.body.taskId}/decision`, USER.fserra, { action: 'approve', rationale: R })).status).toBe(200);
    const after = (await call(app, 'GET', `/incidents/${ids.inc002}`, USER.fserra)).body;
    expect(after.severity.value).toBe('s4');
    expect(after.severity.atTriage).toBe('s1');
    expect(after.times.containmentDueAt).toBe(before.times.containmentDueAt);
    expect(after.times.closureDueAt).toBe(before.times.closureDueAt);
  });
});

describe('un incidente dall’inizio alla chiusura', () => {
  it('A27: date in ordine sbagliato o nel futuro → 400 con il campo', async () => {
    const base = { systemId: SYSTEM.supportoClienti, title: 'Prova', whatHappened: 'Qualcosa è successo al sistema.', detectedBy: 'user_report', urgencyHint: 'unknown' };
    const a = await call(app, 'POST', '/incidents', USER.davide, { ...base, detectedAt: nowIso(3_600_000), firstEffectAt: nowIso(60_000) });
    expect(a.status).toBe(400);
    expect(a.body.error.details.field).toBe('firstEffectAt');
    const b = await call(app, 'POST', '/incidents', USER.davide, { ...base, detectedAt: new Date(refNow().getTime() + 86_400_000 * 40).toISOString() });
    expect(b.status).toBe(400);
  });
  it('S2: impiego di un altro tenant → 400, nessun collegamento', async () => {
    const r = await call(app, 'POST', '/incidents', USER.davide, { systemId: SYSTEM.betaChatbot, title: 'Prova', whatHappened: 'Qualcosa è successo.', detectedAt: nowIso(60_000), detectedBy: 'other', urgencyHint: 'no' });
    expect(r.status).toBe(400);
    expect(r.body.error.details.field).toBe('systemId');
  });
  it('A1: un utente HR segnala; la classificazione va a Security/Compliance/CAIO ≠ responsabile, entro 8 h', async () => {
    const detected = nowIso(30 * 60_000);
    const r = await call(app, 'POST', '/incidents', USER.davide, {
      systemId: SYSTEM.supportoClienti,
      title: 'Il chatbot mostra l’indirizzo di un altro cliente',
      whatHappened: 'TESTO-RISERVATO-7781: un cliente ha visto nella chat l’indirizzo di consegna di un altro cliente.',
      detectedAt: detected,
      detectedBy: 'user_report',
      urgencyHint: 'unknown',
    });
    expect(r.status).toBe(201);
    ids.incA = r.body.incident.id;
    expect(r.body.incident.code).toBe('INC-2026-003');
    const t = await openTaskOf(ids.incA, 'incident_triage');
    expect(t?.assignee_id).toBe(USER.paolo);
    expect(t?.assignee_id).not.toBe(USER.laura);
    const task = (await call(app, 'GET', `/tasks/${t!.id}`, USER.paolo)).body;
    const reported = new Date(r.body.incident.times.reportedAt).getTime();
    expect(new Date(task.dueAt).getTime() - reported).toBe(8 * 3_600_000);
    expect(task.incidentId).toBe(ids.incA);
  });
  it('S9: il nome del segnalante solo a CAIO, Compliance e responsabile dell’incidente', async () => {
    expect((await call(app, 'GET', `/incidents/${ids.incA}`, USER.laura)).body.people.reporterName).toBe('Davide Ruggiero');
    expect((await call(app, 'GET', `/incidents/${ids.incA}`, USER.fserra)).body.people.reporterName).toBe('Davide Ruggiero');
    expect((await call(app, 'GET', `/incidents/${ids.incA}`, USER.paolo)).body.people.reporterName).toBeNull();
    expect((await call(app, 'GET', `/incidents/${ids.incA}`, USER.elena)).body.people.reporterName).toBeNull();
    const list = (await call(app, 'GET', '/incidents', USER.chiara)).body;
    expect(JSON.stringify(list)).not.toContain('Davide');
    expect((await call(app, 'GET', `/incidents/${ids.incA}`, USER.chiara)).status).toBe(404);
  });
  it('A3/A5: triage con violazione di dati: almeno S2, Garante entro 72 h dalla conoscenza (termine di legge)', async () => {
    const r = await call(app, 'POST', `/incidents/${ids.incA}/triage`, USER.paolo, {
      family: 'harmful_outcome', harmLevel: 1, extent: 1, reversibility: 1, seriousIncidentCandidate: 'no', personalDataBreach: 'yes', breachHighRisk: 'to_assess', incidentManagerId: USER.paolo, rationale: R,
    });
    expect(r.status).toBe(200);
    const inc = r.body.incident;
    expect(inc.severity.value).toBe('s2');
    expect(new Date(inc.times.containmentDueAt).getTime() - new Date(inc.times.detectedAt).getTime()).toBe(24 * 3_600_000);
    const o33 = r.body.obligations.find((o: any) => o.regime === 'gdpr_art33');
    expect(o33.status).toBe('due');
    expect(o33.deadlineKind).toBe('legal');
    expect(new Date(o33.deadlineAt).getTime() - new Date(inc.times.becameAwareAt).getTime()).toBe(72 * 3_600_000);
    expect(r.body.obligations.find((o: any) => o.regime === 'gdpr_art34').status).toBe('to_assess');
    ids.o33 = o33.id;
    ids.o34 = r.body.obligations.find((o: any) => o.regime === 'gdpr_art34').id;
    // il CAIO è informato (S2) e l'evento è nel registro
    const ev = await sql(`select action from audit_events where entity_id = $1 and action = 'incident.escalated'`, [ids.incA]);
    expect(ev.length).toBe(1);
  });
  it('contenimento: sotto il minimo non si segna contenuto; «nessuna misura» solo per S4; C3 senza urgenza → 403', async () => {
    expect((await call(app, 'POST', `/incidents/${ids.incA}/contained`, USER.paolo, { containedAt: nowIso(60_000), rationale: R })).status).toBe(409);
    expect((await call(app, 'POST', `/incidents/${ids.incA}/containments`, USER.paolo, { level: 'none', description: 'Nessuna misura adottata.', proportionalityRationale: 'Non serve fare nulla.', appliedAt: nowIso(60_000) })).status).toBe(400);
    expect((await call(app, 'POST', `/incidents/${ids.incA}/containments`, USER.paolo, { level: 'c3', description: 'Disattivata la funzione indirizzi.', proportionalityRationale: 'Serve spegnere la funzione.', appliedAt: nowIso(60_000) })).status).toBe(403);
    expect((await call(app, 'POST', `/incidents/${ids.incA}/containments`, USER.elena, { level: 'c1', description: 'Doppia verifica delle risposte.', proportionalityRationale: 'Basta la doppia verifica.', appliedAt: nowIso(60_000) })).status).toBe(403);
  });
  it('A8/S6: per S2 la conferma è di una seconda persona; due conferme concorrenti → una sola riesce', async () => {
    const c = await call(app, 'POST', `/incidents/${ids.incA}/containments`, USER.paolo, {
      level: 'c1', description: 'Una persona controlla le risposte con dati di consegna prima dell’invio.', proportionalityRationale: 'Il problema riguarda solo le risposte con indirizzi.', appliedAt: nowIso(10 * 60_000),
    });
    expect(c.status).toBe(201);
    ids.cA = c.body.containment.id;
    expect((await call(app, 'POST', `/incidents/${ids.incA}/contained`, USER.paolo, { containedAt: nowIso(5 * 60_000), rationale: R })).status).toBe(200);
    const self = await call(app, 'POST', `/incidents/${ids.incA}/containments/${ids.cA}/confirm`, USER.paolo, { rationale: R });
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    const [a, b] = await Promise.all([
      call(app, 'POST', `/incidents/${ids.incA}/containments/${ids.cA}/confirm`, USER.fserra, { rationale: R }),
      call(app, 'POST', `/incidents/${ids.incA}/containments/${ids.cA}/confirm`, USER.fserra, { rationale: R }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((await call(app, 'GET', `/incidents/${ids.incA}`, USER.fserra)).body.status).toBe('contained');
  });
  it('comunicazioni: il passo non si chiude con una comunicazione da valutare; l’esclusione la approva un’altra persona', async () => {
    const step = await openTaskOf(ids.incA, 'incident_obligations');
    expect(step?.assignee_id).toBe(USER.fserra); // Compliance è la responsabile del sistema: esclusa
    const blocked = await call(app, 'POST', `/tasks/${step!.id}/complete`, USER.fserra, { rationale: R });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.details.unmet.map((u: any) => u.key)).toContain('obligations_resolved');
    const ex = await call(app, 'PATCH', `/notification-obligations/${ids.o34}`, USER.laura, { assessment: 'not_required', rationale: 'Nessun rischio elevato: un solo cliente, indirizzo senza altri dati.' });
    expect(ex.status).toBe(202);
    const t = (await call(app, 'GET', `/tasks/${ex.body.approvalTaskId}`, USER.fserra)).body;
    expect(t.assigneeId).not.toBe(USER.laura);
    expect((await call(app, 'POST', `/tasks/${ex.body.approvalTaskId}/decision`, USER.laura, { action: 'approve', rationale: R })).status).toBe(403);
    expect((await call(app, 'POST', `/tasks/${ex.body.approvalTaskId}/decision`, t.assigneeId, { action: 'approve', rationale: R })).status).toBe(200);
    // invio al Garante: istante nel futuro → 400; poi registrato
    expect((await call(app, 'POST', `/notification-obligations/${ids.o33}/submit`, USER.laura, { submittedAt: new Date(refNow().getTime() + 3_600_000 * 48).toISOString(), recipient: 'Garante', channel: 'portale', factsEstablished: 'Un indirizzo visto da un altro cliente.' })).status).toBe(400);
    const s = await call(app, 'POST', `/notification-obligations/${ids.o33}/submit`, USER.laura, { submittedAt: nowIso(60_000), recipient: 'Garante per la protezione dei dati personali', channel: 'portale', reference: 'GPDP-1', factsEstablished: 'Un indirizzo di consegna visto da un altro cliente.' });
    expect(s.status).toBe(200);
    expect((await call(app, 'POST', `/tasks/${step!.id}/complete`, USER.fserra, { rationale: R })).status).toBe(200);
    expect((await call(app, 'GET', `/incidents/${ids.incA}`, USER.fserra)).body.status).toBe('analysis');
  });
  it('analisi: «manca la seconda parte», rinvio con motivo codificato, validazione da un’altra persona (A10–A12)', async () => {
    const part = await call(app, 'PUT', `/incidents/${ids.incA}/rca`, USER.paolo, {
      causeText: 'La sessione del chatbot riusava la cache del cliente precedente quando due richieste arrivavano nello stesso secondo dallo stesso nodo.',
      rootCauses: [{ text: 'Cache delle sessioni condivisa tra clienti sullo stesso nodo', canAct: true }],
      detectionText: '',
      detectionGaps: [],
    });
    expect(part.status).toBe(200);
    expect(part.body.missing).toEqual(['detectionText', 'detectionGaps']);
    const sub = await call(app, 'POST', `/incidents/${ids.incA}/rca/submit`, USER.paolo, {});
    expect(sub.status).toBe(409);
    expect(sub.body.error.code).toBe('RCA_INCOMPLETE');
    expect(sub.body.error.message).toMatch(/seconda parte/);
    expect((await call(app, 'PUT', `/incidents/${ids.incA}/rca`, USER.laura, { causeText: 'x', rootCauses: [], detectionText: 'y', detectionGaps: [] })).status).toBe(403);
    const full = {
      causeText: 'La sessione del chatbot riusava la cache del cliente precedente quando due richieste arrivavano nello stesso secondo dallo stesso nodo.',
      rootCauses: [{ id: part.body.rootCauses[0].id, text: 'Cache delle sessioni condivisa tra clienti sullo stesso nodo', canAct: true }],
      detectionText: 'Nessun controllo confrontava il cliente della sessione con i dati mostrati; i log non registravano la sessione di origine dei dati di consegna.',
      detectionGaps: [{ text: 'Nessun controllo di coerenza tra sessione e dati mostrati' }],
    };
    expect((await call(app, 'PUT', `/incidents/${ids.incA}/rca`, USER.paolo, full)).status).toBe(200);
    expect((await call(app, 'POST', `/incidents/${ids.incA}/rca/submit`, USER.paolo, {})).status).toBe(200);
    expect((await call(app, 'PUT', `/incidents/${ids.incA}/rca`, USER.paolo, full)).body.error.code).toBe('RCA_LOCKED');
    const v = await openTaskOf(ids.incA, 'rca');
    expect(v?.assignee_id).toBe(USER.fserra);
    const noReason = await call(app, 'POST', `/tasks/${v!.id}/decision`, USER.fserra, { action: 'request_integration', rationale: R });
    expect(noReason.status).toBe(400);
    expect((await call(app, 'POST', `/tasks/${v!.id}/decision`, USER.fserra, { action: 'request_integration', rationale: R, reasonCode: 'nonsense' })).status).toBe(400);
    expect((await call(app, 'POST', `/tasks/${v!.id}/decision`, USER.fserra, { action: 'request_integration', rationale: R, reasonCode: 'generic_cause' })).status).toBe(200);
    const rca = (await call(app, 'GET', `/incidents/${ids.incA}/rca`, USER.paolo)).body;
    expect(rca.status).toBe('returned');
    expect(rca.returnReasonLabel).toBe('Causa troppo generica');
    expect((await openTaskOf(ids.incA, 'rca_write'))?.assignee_id).toBe(USER.paolo);
    expect((await call(app, 'POST', `/incidents/${ids.incA}/rca/submit`, USER.paolo, {})).status).toBe(200);
    // A11: l'autore, anche se gli fosse assegnata la validazione, non può validare
    const v2 = await openTaskOf(ids.incA, 'rca');
    await sql(`update tasks set assignee_id = $1 where id = $2`, [USER.paolo, v2!.id]);
    const sod = await call(app, 'POST', `/tasks/${v2!.id}/decision`, USER.paolo, { action: 'approve', rationale: R });
    expect(sod.status).toBe(403);
    expect(sod.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    await sql(`update tasks set assignee_id = $1 where id = $2`, [USER.fserra, v2!.id]);
    expect((await call(app, 'POST', `/tasks/${v2!.id}/decision`, USER.fserra, { action: 'approve', rationale: R })).status).toBe(200);
    const d = (await call(app, 'GET', `/incidents/${ids.incA}`, USER.fserra)).body;
    expect(d.status).toBe('actions');
    expect(d.rca.status).toBe('validated');
  });
  it('azioni: copertura di cause e lacune, prova obbligatoria, criterio bloccato, verificatore ≠ responsabile (A13–A16, A19, S8)', async () => {
    const rca = (await call(app, 'GET', `/incidents/${ids.incA}/rca`, USER.paolo)).body;
    const base = { originType: 'incident', originId: ids.incA, dueDate: '2026-12-15', expectedEvidence: 'Registro delle prove' };
    expect((await call(app, 'POST', '/actions', USER.laura, { ...base, kind: 'corrective', addresses: 'cause', addressesRef: rca.rootCauses[0].id, title: 'Separare la cache per cliente', ownerId: USER.laura, closureCriterion: 'Nessuna sessione condivisa per un mese.' })).status).toBe(403);
    expect((await call(app, 'POST', '/actions', USER.paolo, { ...base, kind: 'corrective', addresses: 'cause', addressesRef: 'inesistente', title: 'Separare la cache per cliente', ownerId: USER.laura, closureCriterion: 'Nessuna sessione condivisa per un mese.' })).status).toBe(400);
    expect((await call(app, 'POST', '/actions', USER.paolo, { ...base, kind: 'corrective', addresses: 'cause', addressesRef: rca.rootCauses[0].id, title: 'Separare la cache per cliente', ownerId: USER.anna, closureCriterion: 'Nessuna sessione condivisa per un mese.' })).status).toBe(400);
    expect((await call(app, 'POST', '/actions', USER.paolo, { ...base, kind: 'corrective', addresses: 'cause', addressesRef: rca.rootCauses[0].id, title: 'Separare la cache per cliente', ownerId: USER.laura, verifierId: USER.laura, closureCriterion: 'Nessuna sessione condivisa per un mese.' })).status).toBe(403);
    const a1 = await call(app, 'POST', '/actions', USER.paolo, { ...base, kind: 'corrective', addresses: 'cause', addressesRef: rca.rootCauses[0].id, title: 'Separare la cache delle sessioni per cliente', ownerId: USER.laura, closureCriterion: 'Per un mese nessuna sessione mostra dati di un altro cliente, verificato sui log.' });
    expect(a1.status).toBe(201);
    ids.a1 = a1.body.action.id;
    expect(a1.body.action.isLegalBreach).toBe(true);
    expect(a1.body.action.observationDays).toBe(30);
    const step = await openTaskOf(ids.incA, 'incident_actions');
    const blocked = await call(app, 'POST', `/tasks/${step!.id}/complete`, USER.paolo, { rationale: R });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.details.unmet.map((u: any) => u.key)).toContain('gaps_covered');
    const a2 = await call(app, 'POST', '/actions', USER.paolo, { ...base, kind: 'detective', addresses: 'detection_gap', addressesRef: rca.detectionGaps[0].id, title: 'Controllare ogni giorno 20 sessioni a campione', ownerId: USER.paolo, closureCriterion: 'Controllo giornaliero eseguito per un mese, con registro.' });
    expect(a2.status).toBe(201);
    ids.a2 = a2.body.action.id;
    const noProof = await call(app, 'POST', `/actions/${ids.a1}/declare-done`, USER.laura, { rationale: R, verifierId: USER.fserra });
    expect(noProof.status).toBe(409);
    expect(noProof.body.error.code).toBe('PROOF_REQUIRED');
    expect((await call(app, 'PATCH', `/actions/${ids.a1}`, USER.paolo, { closureCriterion: 'Più facile', rationale: R })).body.error.code).toBe('CLOSURE_CRITERION_LOCKED');
    expect((await uploadProof(ids.a1, USER.laura, Buffer.from('<html><script>x</script></html>'), 'p.html')).status).toBe(415);
    expect((await uploadProof(ids.a1, USER.elena)).status).toBe(403);
    const up = await uploadProof(ids.a1, USER.laura);
    expect(up.status).toBe(201);
    expect(up.body.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await call(app, 'POST', `/actions/${ids.a1}/declare-done`, USER.laura, { rationale: R, verifierId: USER.paolo })).status).toBe(403); // gestisce l'incidente
    // T-196 (audit-0.6.0): l'auditor verifica solo le azioni nate da un rilievo — qui è un'azione dell'incidente
    const au = await call(app, 'POST', `/actions/${ids.a1}/declare-done`, USER.laura, { rationale: R, verifierId: USER.elena });
    expect([au.status, au.body.error?.code, au.body.error?.details?.field]).toEqual([400, 'AUDITOR_NOT_ASSIGNABLE', 'verifierId']);
    expect((await call(app, 'POST', `/actions/${ids.a1}/declare-done`, USER.laura, { rationale: R, verifierId: USER.fserra })).status).toBe(200);
    const early = await call(app, 'POST', `/actions/${ids.a1}/verify`, USER.fserra, { outcome: 'effective', rationale: R });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('OBSERVATION_PERIOD_RUNNING');
    expect(early.body.error.details.availableFrom).toBeTruthy();
    const self = await call(app, 'POST', `/actions/${ids.a1}/verify`, USER.laura, { outcome: 'effective', rationale: R });
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    const mine = (await call(app, 'GET', '/actions?filter=to_verify', USER.fserra)).body.items;
    expect(mine.some((a: any) => a.id === ids.a1)).toBe(true);
    // l'auditor non vede da verificare le azioni operative
    expect((await call(app, 'GET', '/actions?filter=to_verify', USER.elena)).body.items.some((a: any) => a.id === ids.a1)).toBe(false);
    const fromLaura = (await call(app, 'GET', '/actions?filter=to_verify', USER.laura)).body.items;
    expect(fromLaura.some((a: any) => a.id === ids.a1)).toBe(false);
  });
  it('A18: rischio non accettabile su un obbligo di legge; solo il CAIO accetta il rischio', async () => {
    expect((await call(app, 'POST', `/actions/${ids.a2}/accept-risk`, USER.laura, { rationale: R, until: '2027-03-01' })).status).toBe(403);
    const r = await call(app, 'POST', `/actions/${ids.a2}/accept-risk`, USER.fserra, { rationale: R, until: '2027-03-01' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('LEGAL_BREACH_NOT_ACCEPTABLE');
  });
  it('A17: al terzo rinvio niente rinvio semplice: riesame del CAIO', async () => {
    let due = '2026-12-15';
    for (const next of ['2026-12-20', '2026-12-28']) {
      const r = await call(app, 'POST', `/actions/${ids.a2}/postpone`, USER.paolo, { newDueDate: next, rationale: R });
      expect(r.status).toBe(202);
      const t = (await call(app, 'GET', `/tasks/${r.body.approvalTaskId}`, USER.fserra)).body;
      expect(t.assigneeId).not.toBe(USER.paolo);
      expect((await call(app, 'POST', `/tasks/${r.body.approvalTaskId}/decision`, USER.paolo, { action: 'approve', rationale: R })).status).toBe(403);
      expect((await call(app, 'POST', `/tasks/${r.body.approvalTaskId}/decision`, t.assigneeId, { action: 'approve', rationale: R })).status).toBe(200);
      due = next;
    }
    const a = (await call(app, 'GET', `/actions/${ids.a2}`, USER.paolo)).body;
    expect(a.dueDate).toBe(due);
    expect(a.originalDueDate).toBe('2026-12-15');
    const third = await call(app, 'POST', `/actions/${ids.a2}/postpone`, USER.paolo, { newDueDate: '2027-01-15', rationale: R });
    expect(third.status).toBe(409);
    expect(third.body.error.code).toBe('POSTPONEMENT_LIMIT_REACHED');
    const review = (await call(app, 'GET', `/tasks/${third.body.error.details.reviewTaskId}`, USER.fserra)).body;
    expect(review.category).toBe('action_review');
    expect(review.outcomes.map((o: any) => o.code)).toEqual(['reformulate', 'resource', 'withdraw']);
    expect((await call(app, 'GET', `/actions/${ids.a2}`, USER.paolo)).body.status).toBe('under_review');
    expect((await call(app, 'POST', `/tasks/${review.id}/decision`, USER.fserra, { action: 'approve', rationale: R })).status).toBe(400);
    expect((await call(app, 'POST', `/tasks/${review.id}/decision`, USER.fserra, { action: 'approve', rationale: R, outcome: 'resource', newDueDate: '2027-01-10' })).status).toBe(200);
    const after = (await call(app, 'GET', `/actions/${ids.a2}`, USER.paolo)).body;
    expect(after.status).toBe('open');
    expect(after.dueDate).toBe('2027-01-10');
    expect(after.originalDueDate).toBe('2026-12-15');
  });
  it('A21/A22: verifica dopo l’osservazione, misure revocate, chiude chi non ha gestito l’incidente', async () => {
    expect((await uploadProof(ids.a2, USER.paolo)).status).toBe(201);
    expect((await call(app, 'POST', `/actions/${ids.a2}/declare-done`, USER.paolo, { rationale: R, verifierId: USER.fserra })).status).toBe(200);
    // passo «Azioni»: per S2 serve la valutazione del rischio aggiornata dal responsabile dell'impiego
    const step = await openTaskOf(ids.incA, 'incident_actions');
    const blocked = await call(app, 'POST', `/tasks/${step!.id}/complete`, USER.paolo, { rationale: R });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.details.unmet.map((u: any) => u.key)).toEqual(['risk_reassessed']);
    const ctrls = (await call(app, 'GET', `/systems/${SYSTEM.supportoClienti}/controls`, USER.laura)).body;
    const ra = ctrls.find((c: any) => c.evidenceKind === 'EVT-RISK-ASSESSMENT');
    const mp = multipart({ controlId: ra.id, title: 'Valutazione del rischio dopo INC-2026-003' }, { name: 'rischio.pdf', content: MIN_PDF });
    const upl = await app.inject({ method: 'POST', url: `/api/v1/systems/${SYSTEM.supportoClienti}/evidence`, headers: { 'x-demo-user': USER.laura, 'content-type': mp.contentType }, payload: mp.payload });
    expect(upl.statusCode).toBe(201);
    expect((await call(app, 'POST', `/tasks/${step!.id}/complete`, USER.paolo, { rationale: R })).status).toBe(200);
    expect((await call(app, 'GET', `/incidents/${ids.incA}`, USER.fserra)).body.status).toBe('closure_check');
    // trascorso il periodo di osservazione (30 giorni per S2)
    await sql(`update actions set declared_done_at = declared_done_at - interval '31 days' where id = any($1)`, [[ids.a1, ids.a2]]);
    // T-196: l'auditor non verifica un'azione operativa nemmeno con il ruolo (403, SoD-AUD-6)
    expect((await call(app, 'POST', `/actions/${ids.a1}/verify`, USER.elena, { outcome: 'effective', rationale: R })).status).toBe(403);
    expect((await call(app, 'POST', `/actions/${ids.a1}/verify`, USER.fserra, { outcome: 'effective', rationale: R })).status).toBe(200);
    expect((await call(app, 'POST', `/actions/${ids.a2}/verify`, USER.fserra, { outcome: 'effective', rationale: R })).status).toBe(200);
    const closure = await openTaskOf(ids.incA, 'incident_closure');
    expect(closure?.assignee_id).toBe(USER.elena);
    const gate = await call(app, 'POST', `/tasks/${closure!.id}/decision`, USER.elena, { action: 'approve', rationale: R });
    expect(gate.status).toBe(409);
    expect(gate.body.error.details.unmet.map((u: any) => u.key)).toEqual(['containment_resolved']);
    expect((await call(app, 'POST', `/incidents/${ids.incA}/containments/${ids.cA}/lift`, USER.paolo, { mode: 'made_permanent', rationale: R })).status).toBe(200);
    // A22: il responsabile dell'incidente non chiude, nemmeno se l'attività gli fosse assegnata
    await sql(`update tasks set assignee_id = $1 where id = $2`, [USER.paolo, closure!.id]);
    const sod = await call(app, 'POST', `/tasks/${closure!.id}/decision`, USER.paolo, { action: 'approve', rationale: R });
    expect(sod.status).toBe(403);
    expect(sod.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    await sql(`update tasks set assignee_id = $1 where id = $2`, [USER.elena, closure!.id]);
    const ok = await call(app, 'POST', `/tasks/${closure!.id}/decision`, USER.elena, { action: 'approve', rationale: R });
    expect(ok.status).toBe(200);
    const d = (await call(app, 'GET', `/incidents/${ids.incA}`, USER.fserra)).body;
    expect(d.status).toBe('closed');
    expect(d.times.closedAt).toBeTruthy();
    expect(d.durations.closureMinutes).toBeGreaterThan(0);
    const notes = (await call(app, 'GET', '/notifications', USER.davide)).body.items;
    expect(notes.some((n: any) => n.event === 'incident.closed')).toBe(true);
    expect(JSON.stringify(notes)).not.toContain('TESTO-RISERVATO-7781');
  });
  it('S7/S12: ogni passo ha il suo evento; i testi riservati non entrano nel registro', async () => {
    const tl = (await call(app, 'GET', `/incidents/${ids.incA}/timeline`, USER.fserra)).body.items.map((e: any) => e.action);
    for (const a of ['incident.reported', 'incident.classified', 'incident.containment_applied', 'incident.containment_confirmed', 'incident.contained', 'obligation.submitted', 'incident.rca_submitted', 'incident.rca_returned', 'incident.rca_validated', 'action.created', 'action.declared_done', 'action.verified', 'incident.closed']) {
      expect(tl).toContain(a);
    }
    const leaks = await sql(`select count(*)::int as n from audit_events where summary like '%TESTO-RISERVATO-7781%' or coalesce(after::text,'') like '%TESTO-RISERVATO-7781%' or coalesce(rationale,'') like '%cache del cliente precedente%' or coalesce(after::text,'') like '%cache del cliente precedente%'`);
    expect(leaks[0].n).toBe(0);
  });
});

describe('«non è un incidente», politica, notifiche', () => {
  it('A26: proposto da Paolo, confermato da un’altra persona: percorso annullato, caso dubbio', async () => {
    const r = await call(app, 'POST', '/incidents', USER.sara, { systemId: SYSTEM.forecastVendite, title: 'Previsione strana', whatHappened: 'Previsione di vendita molto alta per un giorno festivo.', detectedAt: nowIso(60_000), detectedBy: 'user_report', urgencyHint: 'no' });
    const id = r.body.incident.id;
    const p = await call(app, 'POST', `/incidents/${id}/not-an-incident`, USER.paolo, { rationale: 'È l’effetto previsto della promozione del festivo.' });
    expect(p.status).toBe(202);
    const t = (await call(app, 'GET', `/tasks/${p.body.taskId}`, USER.laura)).body;
    expect(t.assigneeId).toBe(USER.laura);
    expect(t.actionLabels.approve).toBe('Confermo: non è un incidente');
    expect((await call(app, 'POST', `/tasks/${p.body.taskId}/decision`, USER.laura, { action: 'approve', rationale: R })).status).toBe(200);
    const d = (await call(app, 'GET', `/incidents/${id}`, USER.fserra)).body;
    expect(d.status).toBe('not_an_incident');
    expect(d.workflow.status).toBe('cancelled');
    const doubtful = (await call(app, 'GET', '/incidents?status=doubtful', USER.fserra)).body.items;
    expect(doubtful.some((i: any) => i.id === id)).toBe(true);
    const open = (await call(app, 'GET', '/incidents', USER.fserra)).body.items;
    expect(open.some((i: any) => i.id === id)).toBe(false);
  });
  it('politica: Alfa approvata (v1); un allentamento in enterprise lo approva il board; chi propone non approva', async () => {
    const a = (await call(app, 'GET', '/settings/policies/incident', USER.laura)).body;
    expect(a.notice).toMatch(/Versione 1, approvata da Franco Serra/);
    expect(a.table.length).toBeGreaterThan(5);
    const b = (await call(app, 'GET', '/settings/policies/incident', USER.anna)).body;
    expect(b.notice).toBe('Politica in uso: valori predefiniti, non ancora approvati');
    const content = { ...a.inUse, closureDays: { ...a.inUse.closureDays, s1: 40 } };
    expect((await call(app, 'POST', '/settings/policies/incident/proposals', USER.paolo, { content, rationale: R })).status).toBe(403);
    const pr = await call(app, 'POST', '/settings/policies/incident/proposals', USER.laura, { content, rationale: R });
    expect(pr.status).toBe(202);
    expect(pr.body.isLoosening).toBe(true);
    expect((await call(app, 'POST', '/settings/policies/incident/proposals', USER.laura, { content, rationale: R })).body.error.code).toBe('POLICY_PROPOSAL_PENDING');
    const t = (await call(app, 'GET', `/tasks/${pr.body.taskId}`, USER.roberto)).body;
    expect(t.assigneeId).toBe(USER.roberto);
    expect((await call(app, 'POST', `/tasks/${pr.body.taskId}/decision`, USER.roberto, { action: 'approve', rationale: R })).status).toBe(200);
    expect((await call(app, 'GET', '/settings/policies/incident', USER.laura)).body.active.version).toBe(2);
  });
  it('notifiche: solo le proprie, segnate come lette', async () => {
    const n = (await call(app, 'GET', '/notifications?unread=true', USER.paolo)).body;
    expect(n.unreadCount).toBeGreaterThan(0);
    const other = n.items[0].id;
    expect((await call(app, 'POST', `/notifications/${other}/read`, USER.laura, {})).status).toBe(404);
    expect((await call(app, 'POST', `/notifications/${other}/read`, USER.paolo, {})).status).toBe(200);
    const all = await call(app, 'POST', '/notifications/read-all', USER.paolo, {});
    expect(all.status).toBe(200);
    expect((await call(app, 'GET', '/notifications?unread=true', USER.paolo)).body.unreadCount).toBe(0);
  });
  it('richieste del frontend: persone selezionabili con le esclusioni, chi agisce e «tocca a me», eventi con il tipo', async () => {
    const ver = (await call(app, 'GET', `/people?purpose=action_verifier&actionId=${ids.a1}`, USER.paolo)).body.items;
    const by = (id: string) => ver.find((u: any) => u.id === id);
    expect(by(USER.laura).excluded).toBe(true); // responsabile dell'azione
    expect(by(USER.paolo).excluded).toBe(true); // gestisce l'incidente
    expect(by(USER.davide).excluded).toBe(true); // ruolo non abilitato
    // T-196: l'auditor verifica solo le azioni nate da un rilievo: per un'azione dell'incidente è escluso, con il motivo
    expect(by(USER.elena).excluded).toBe(true);
    expect(by(USER.fserra).excluded).toBe(false);
    expect(JSON.stringify(ver)).not.toMatch(/@|CANARY|Anna Ricci/);
    const own = (await call(app, 'GET', '/people?purpose=action_owner', USER.paolo)).body.items;
    expect(own.find((u: any) => u.id === USER.elena).excluded).toBe(true);
    expect((await call(app, 'GET', '/people?purpose=altro', USER.paolo)).status).toBe(400);
    const d = (await call(app, 'GET', `/incidents/${ids.inc001}`, USER.fserra)).body;
    expect(d.nextStep.actorName).toBe('Paolo Greco');
    expect(d.nextStep.dueAt).toBeTruthy();
    expect(d.myTurn).toBe(true); // Franco ha la validazione (bloccata) assegnata
    const list = (await call(app, 'GET', '/incidents', USER.paolo)).body.items;
    expect(list.find((i: any) => i.id === ids.inc001).myTurn).toBe(true);
    expect((await call(app, 'GET', '/incidents', USER.elena)).body.items.find((i: any) => i.id === ids.inc001).myTurn).toBe(false);
  });
  it('dashboard e scheda dell’impiego: riquadri con numeratore, denominatore e versione delle regole', async () => {
    const d = (await call(app, 'GET', '/dashboard', USER.fserra)).body;
    expect(d.incidents.open).toBeGreaterThan(0);
    const i5 = d.incidents.indicators.find((x: any) => x.code === 'I-INC-5');
    expect(i5.rulesVersion).toBe('incident-metrics-1.0.0');
    expect(typeof i5.numerator).toBe('number');
    expect(d.incidents.doubtfulCases).toBe(1);
    expect(d.actions.indicators.map((x: any) => x.code)).toEqual(['I-AZ-1', 'I-AZ-2']);
    const s = (await call(app, 'GET', `/systems/${SYSTEM.supportoClienti}`, USER.laura)).body;
    expect(s.incidents.open).toBe(1);
    expect((await call(app, 'GET', '/me', USER.fserra)).body.governanceMode).toBe('enterprise');
  });
});

describe('isolamento tra tenant (S1–S3) e orologio delle scadenze (A23, S11)', () => {
  it('S1: risorse di Alfa per Beta = 404, anche con corpo non valido', async () => {
    const [act] = await sql(`select id from actions where tenant_id = $1 limit 1`, [TENANT.alfa]);
    const [obl] = await sql(`select id from notification_obligations where tenant_id = $1 limit 1`, [TENANT.alfa]);
    expect((await call(app, 'GET', `/incidents/${ids.inc001}`, USER.anna)).status).toBe(404);
    expect((await call(app, 'GET', `/incidents/${ids.inc001}/rca`, USER.anna)).status).toBe(404);
    expect((await call(app, 'POST', `/incidents/${ids.inc001}/triage`, USER.anna, { bad: true })).status).toBe(404);
    expect((await call(app, 'GET', `/actions/${act.id}`, USER.anna)).status).toBe(404);
    expect((await call(app, 'PATCH', `/notification-obligations/${obl.id}`, USER.anna, { bad: true })).status).toBe(404);
    expect((await call(app, 'GET', '/incidents/non-un-id', USER.fserra)).status).toBe(404);
  });
  it('S3: gli elenchi di Alfa non contengono il canarino di Beta; Beta lo vede (in sola lettura a presidio spento)', async () => {
    const alfa = JSON.stringify((await call(app, 'GET', '/incidents?status=all', USER.fserra)).body);
    expect(alfa).not.toContain('CANARY-BETA-91d2');
    const beta = (await call(app, 'GET', '/incidents?status=all', USER.anna)).body;
    expect(JSON.stringify(beta)).toContain('CANARY-BETA-91d2');
    expect((await call(app, 'GET', `/incidents/${beta.items[0].id}`, USER.anna)).body.readOnly).toBe(true);
    expect((await call(app, 'POST', '/incidents', USER.anna, { systemId: SYSTEM.betaChatbot, title: 'x', whatHappened: 'Qualcosa è successo.', detectedAt: nowIso(60_000), detectedBy: 'other', urgencyHint: 'no' })).body.error.code).toBe('MODULE_INACTIVE');
  });
  it('A23/S11: l’orologio innalza a metà termine senza causa nota, una volta sola; per tenant', async () => {
    const { db, pool } = createDb(TEST_DB);
    try {
      const beforeAlfa = (await sql(`select count(*)::int as n from deadline_events where tenant_id = $1`, [TENANT.alfa]))[0].n;
      await runDeadlineJob(db, { at: new Date('2026-12-20T10:00:00Z'), tenantId: TENANT.beta });
      expect((await sql(`select count(*)::int as n from deadline_events where tenant_id = $1`, [TENANT.alfa]))[0].n).toBe(beforeAlfa);
      const first = await runDeadlineJob(db, { at: new Date('2026-12-20T10:00:00Z') });
      expect(first.effects).toBeGreaterThan(0);
      const inc = (await call(app, 'GET', `/incidents/${ids.inc001}`, USER.fserra)).body;
      expect(inc.escalationLevel).toBe(1);
      const ev = await sql(`select count(*)::int as n from audit_events where entity_id = $1 and action = 'incident.auto_escalated'`, [ids.inc001]);
      expect(ev[0].n).toBe(1);
      const second = await runDeadlineJob(db, { at: new Date('2026-12-20T10:00:00Z') });
      expect(second.effects).toBe(0);
      expect((await call(app, 'GET', `/incidents/${ids.inc001}`, USER.fserra)).body.escalationLevel).toBe(1);
      // nessun effetto scritto con un tenant diverso da quello dell'oggetto
      const mixed = await sql(`select count(*)::int as n from deadline_events d join incidents i on i.id = d.entity_id where d.tenant_id <> i.tenant_id`);
      expect(mixed[0].n).toBe(0);
      const overdue = await sql(`select count(*)::int as n from audit_events where action = 'task.overdue' and tenant_id = $1`, [TENANT.alfa]);
      expect(overdue[0].n).toBeGreaterThan(0);
      // la cronologia dice esplicitamente che cosa è sollecito, ritardo o escalation
      const tl = (await call(app, 'GET', `/incidents/${ids.inc001}/timeline`, USER.fserra)).body.items;
      expect(tl.find((e: any) => e.action === 'incident.auto_escalated').kind).toBe('escalation');
      expect(tl.find((e: any) => e.action === 'incident.reported').kind).toBeNull();
    } finally {
      await pool.end();
    }
  });
});

describe('decimo giro di sicurezza (T-106…T-110, T-116) e richieste del frontend', () => {
  const triageBody = (harm: number) => ({ family: 'degradation', harmLevel: harm, extent: 1, reversibility: 1, seriousIncidentCandidate: 'no', personalDataBreach: 'no', incidentManagerId: USER.paolo, rationale: R });
  const reportOn = async (user: string, systemId = SYSTEM.forecastVendite) =>
    (await call(app, 'POST', '/incidents', user, { systemId, title: 'Prova di sicurezza', whatHappened: 'Qualcosa di strano nelle previsioni.', detectedAt: nowIso(60_000), detectedBy: 'other', urgencyHint: 'no' })).body.incident.id as string;

  it('T-106: chi segnala non compare in cronologia né nei registri per chi non può vederlo', async () => {
    const id = await reportOn(USER.chiara);
    expect((await call(app, 'POST', `/incidents/${id}/triage`, USER.paolo, triageBody(3))).status).toBe(200); // S2
    // Paolo è il responsabile dell'incidente: come nel dettaglio (01 §5.2) vede il segnalante
    for (const u of [USER.roberto, USER.elena]) {
      const tl = (await call(app, 'GET', `/incidents/${id}/timeline`, u)).body.items;
      expect(JSON.stringify(tl)).not.toContain('Chiara Bassi');
      expect(tl.find((e: any) => e.action === 'incident.reported').actorName).toBe('Una persona dell’organizzazione');
    }
    expect(JSON.stringify((await call(app, 'GET', `/incidents/${id}/timeline`, USER.laura)).body)).toContain('Chiara Bassi');
    const org = JSON.stringify((await call(app, 'GET', '/audit-trail?scope=all&limit=100', USER.elena)).body);
    expect(org).not.toContain('Chiara Bassi');
    const sys = (await call(app, 'GET', `/systems/${SYSTEM.forecastVendite}/audit-trail?limit=100`, USER.sara)).body.items;
    expect(JSON.stringify(sys.filter((e: any) => e.entityId === id))).not.toContain('Chiara Bassi');
    const caio = (await call(app, 'GET', '/audit-trail?scope=all&limit=100', USER.fserra)).body.items;
    expect(caio.find((e: any) => e.action === 'incident.reported' && e.entityId === id).actorName).toBe('Chiara Bassi');
  });
  it('T-107: un’attività di un incidente non visibile non si legge; T-108: /people non rivela chi gestisce un incidente nascosto', async () => {
    const id = await reportOn(USER.davide);
    const t = await openTaskOf(id, 'incident_triage');
    for (const u of [USER.roberto, USER.chiara, USER.giulia]) expect((await call(app, 'GET', `/tasks/${t!.id}`, u)).status).toBe(404);
    expect((await call(app, 'GET', `/tasks/${t!.id}`, USER.paolo)).status).toBe(200);
    expect((await call(app, 'GET', `/people?purpose=action_verifier&incidentId=${id}`, USER.roberto)).status).toBe(404);
    const mgr = (await call(app, 'GET', '/people?purpose=incident_manager', USER.paolo)).body.items;
    expect(mgr.find((u: any) => u.id === USER.roberto).excluded).toBe(true);
    expect(mgr.find((u: any) => u.id === USER.elena).excluded).toBe(true);
    expect(mgr.find((u: any) => u.id === USER.giulia).excluded).toBe(false);
    expect((await call(app, 'POST', `/incidents/${id}/triage`, USER.paolo, { ...triageBody(2), incidentManagerId: USER.elena })).status).toBe(400);
  });
  it('T-109: una richiesta di gravità più bassa decade se la gravità cambia; T-110: ore → giorni lavorativi è un allentamento', async () => {
    const id = await reportOn(USER.davide);
    await call(app, 'POST', `/incidents/${id}/triage`, USER.paolo, triageBody(2)); // S3
    const down = await call(app, 'POST', `/incidents/${id}/severity-revisions`, USER.paolo, { harmLevel: 1, extent: 1, reversibility: 1, rationale: R });
    expect(down.status).toBe(202);
    const up = await call(app, 'POST', `/incidents/${id}/severity-revisions`, USER.paolo, { harmLevel: 4, extent: 3, reversibility: 3, rationale: R });
    expect(up.body.incident.severity.value).toBe('s1');
    const t = (await call(app, 'GET', `/tasks/${down.body.taskId}`, USER.fserra)).body;
    expect(t.status).toBe('cancelled');
    expect((await call(app, 'POST', `/tasks/${down.body.taskId}/decision`, t.assigneeId, { action: 'approve', rationale: R })).status).toBe(409);
    expect((await call(app, 'GET', `/incidents/${id}`, USER.fserra)).body.severity.value).toBe('s1');
    expect((await call(app, 'GET', `/incidents/${id}/timeline`, USER.fserra)).body.items.some((e: any) => e.action === 'incident.severity_downgrade_superseded')).toBe(true);
    const { loosenings, DEFAULT_INCIDENT_POLICY } = await import('../src/incidents/policy.js');
    const to = structuredClone(DEFAULT_INCIDENT_POLICY);
    to.containment.s2 = { businessDays: 1 };
    expect(loosenings(DEFAULT_INCIDENT_POLICY, to).length).toBeGreaterThan(0);
    const back = structuredClone(DEFAULT_INCIDENT_POLICY);
    back.containment.s3 = { hours: 24 }; // da 5 gg lavorativi a 24 h: più stretto
    expect(loosenings(DEFAULT_INCIDENT_POLICY, back)).toEqual([]);
  });
  it('frontend: il responsabile del sistema che segnala sa perché non classifica; filtro delle azioni per incidente', async () => {
    const id = await reportOn(USER.sara);
    const s = (await call(app, 'GET', `/incidents/${id}`, USER.sara)).body;
    expect(s.nextStep.sentence).toMatch(/Non puoi classificarlo tu perché sei responsabile/);
    const acts = (await call(app, 'GET', `/actions?filter=all&originId=${ids.incA}`, USER.fserra)).body.items;
    expect(acts.length).toBe(2);
    expect((await call(app, 'GET', `/actions?filter=all&originId=${ids.incA}`, USER.anna)).status).toBe(404);
    const tl = (await call(app, 'GET', `/incidents/${ids.inc001}`, USER.paolo)).body;
    expect(JSON.stringify(tl.nextStep)).not.toMatch(/workflow|versione in archivio/);
  });
  it('orologio: un errore su un tenant non ferma il giro degli altri', async () => {
    const { db, pool } = createDb(TEST_DB);
    const { __deadlineTestHooks } = await import('../src/jobs/deadlines.js');
    try {
      __deadlineTestHooks.failTenant = TENANT.alfa;
      const r = await runDeadlineJob(db, { at: new Date('2027-03-01T10:00:00Z') });
      expect(r.failed).toEqual([TENANT.alfa]);
      expect(r.tenants).toBe(2);
    } finally {
      __deadlineTestHooks.failTenant = null;
      await pool.end();
    }
  });
});

describe('presidio spento e art. 26(5) (A24, A6)', () => {
  it('A24: a presidio spento non si segnala; l’obbligo GDPR-33-34 resta nella catena e lo score non sale', async () => {
    const before = (await call(app, 'GET', '/dashboard', USER.fserra)).body.governance.score;
    // T-116: una richiesta di gravità più bassa aperta prima dello spegnimento non si approva a presidio spento
    const inc = (await call(app, 'POST', '/incidents', USER.davide, { systemId: SYSTEM.forecastVendite, title: 'T-116', whatHappened: 'Previsioni sbagliate per un giorno.', detectedAt: nowIso(60_000), detectedBy: 'other', urgencyHint: 'no' })).body.incident.id;
    await call(app, 'POST', `/incidents/${inc}/triage`, USER.paolo, { family: 'degradation', harmLevel: 2, extent: 1, reversibility: 1, seriousIncidentCandidate: 'no', personalDataBreach: 'no', incidentManagerId: USER.paolo, rationale: R });
    const down = await call(app, 'POST', `/incidents/${inc}/severity-revisions`, USER.paolo, { harmLevel: 1, extent: 1, reversibility: 1, rationale: R });
    expect(down.status).toBe(202);
    const req = await call(app, 'PATCH', '/modules/incidents', USER.fserra, { active: false, rationale: 'Prova di spegnimento del presidio incidenti' });
    expect(req.status).toBe(202);
    const confirm = (await call(app, 'GET', '/tasks?filter=todo', USER.laura)).body.find((t: any) => t.category === 'module_change');
    expect((await call(app, 'POST', `/tasks/${confirm.id}/decision`, USER.laura, { action: 'approve', rationale: R })).status).toBe(200);
    const r = await call(app, 'POST', '/incidents', USER.davide, { systemId: SYSTEM.supportoClienti, title: 'x', whatHappened: 'Qualcosa è successo.', detectedAt: nowIso(60_000), detectedBy: 'other', urgencyHint: 'no' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('MODULE_INACTIVE');
    const chain = (await call(app, 'GET', `/systems/${SYSTEM.supportoClienti}/compliance-chain`, USER.laura)).body;
    expect(chain.rows.some((x: any) => x.requirement.code === 'GDPR-33-34')).toBe(true);
    const d = (await call(app, 'GET', '/dashboard', USER.fserra)).body;
    expect(d.incidents).toBeNull();
    expect(d.governance.score).toBeLessThanOrEqual(before);
    expect((await call(app, 'GET', `/incidents/${ids.inc001}`, USER.fserra)).body.readOnly).toBe(true);
    const dt = (await call(app, 'GET', `/tasks/${down.body.taskId}`, USER.fserra)).body;
    const ap = await call(app, 'POST', `/tasks/${down.body.taskId}/decision`, dt.assigneeId, { action: 'approve', rationale: R });
    expect(ap.status).toBe(409);
    expect(ap.body.error.code).toBe('MODULE_INACTIVE');
    expect((await call(app, 'GET', `/incidents/${inc}`, USER.fserra)).body.severity.value).toBe('s3');
    expect((await call(app, 'PATCH', '/modules/incidents', USER.fserra, { active: true, rationale: 'Riattivazione dopo la prova' })).status).toBe(200);
  });
  it('A6: con art. 26(5) in vigore e rischio nell’uso conforme si ammette solo la sospensione', async () => {
    setReferenceDate('2028-01-10');
    try {
      const r = await call(app, 'POST', '/incidents', USER.giulia, { systemId: SYSTEM.selezioneCv, title: 'Esclusioni anomale', whatHappened: 'Molte candidature escluse senza motivo apparente.', detectedAt: new Date(Date.now() - 600_000).toISOString().replace(/^\d{4}-\d{2}-\d{2}/, '2028-01-10'), detectedBy: 'control', urgencyHint: 'yes' });
      expect(r.status).toBe(201);
      const id = r.body.incident.id;
      expect(r.body.incident.legal.art26_5.inForce).toBe(true);
      const tr = await call(app, 'POST', `/incidents/${id}/triage`, USER.paolo, { family: 'harmful_outcome', harmLevel: 2, extent: 2, reversibility: 2, seriousIncidentCandidate: 'no', personalDataBreach: 'no', art26_5Risk: 'yes', incidentManagerId: USER.paolo, rationale: R });
      expect(tr.status).toBe(200);
      expect(tr.body.incident.severity.value).toBe('s1');
      expect(tr.body.obligations.find((o: any) => o.regime === 'aia_art26_5').status).toBe('due');
      const at = new Date(Date.now() - 300_000).toISOString().replace(/^\d{4}-\d{2}-\d{2}/, '2028-01-10');
      const c2 = await call(app, 'POST', `/incidents/${id}/containments`, USER.paolo, { level: 'c2', description: 'Soglia più prudente sulle esclusioni.', proportionalityRationale: 'Riduce le esclusioni automatiche.', appliedAt: at });
      expect(c2.status).toBe(409);
      expect(c2.body.error.code).toBe('ART26_5_SUSPENSION_REQUIRED');
      const c4 = await call(app, 'POST', `/incidents/${id}/containments`, USER.fserra, { level: 'c4', description: 'Uso sospeso: le candidature si valutano a mano.', proportionalityRationale: 'Unica misura ammessa con il rischio nell’uso conforme.', appliedAt: at });
      expect(c4.status).toBe(201);
      expect((await call(app, 'GET', `/systems/${SYSTEM.selezioneCv}`, USER.fserra)).body.lifecycleStatus).toBe('suspended');
    } finally {
      setReferenceDate('2026-11-30');
    }
  });
});
