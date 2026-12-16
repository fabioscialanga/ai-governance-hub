/**
 * MVP 2, tappa 2 — presidio Fornitori. Casi di `docs/analisi/09-mvp2/03-fornitori.md` §9 (A = accettazione,
 * S = sicurezza), compresi i tentativi di aggirare gate e segregazione. Le manipolazioni di stato che un utente non può
 * fare (riassegnare un'attività per provare la segregazione, spegnere un presidio) passano dal database di test con
 * l'utente proprietario: mai dal client.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, multipart, SYSTEM, TASK, TENANT, TEST_ADMIN_DB, TEST_STORAGE, USER } from './helpers.js';
import { upgradeVendors } from '../src/seed/vendors-demo.js';
import { setReferenceDate } from '../src/util/dates.js';
import { parseDefinition } from '../src/workflow/engine.js';
import { VENDOR_DEFINITIONS } from '../src/workflow/definitions-vendors.js';
import { evalWhen } from '../src/workflow/when.js';
import { proposeEnforceable, renewalDates, slaBadge, suggestVendorName } from '../src/vendors/rules.js';

let app: FastifyInstance;
let admin: pg.Pool;
const ids: Record<string, string> = {};
const R = 'Motivazione di prova sufficientemente lunga.';

async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
async function upload(path: string, user: string, fields: Record<string, string>, content: Buffer = Buffer.from('documento di prova\n'), name = 'doc.txt') {
  const mp = multipart(fields, { name, content });
  const res = await app.inject({ method: 'POST', url: `/api/v1${path}`, headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
  return { status: res.statusCode, body: JSON.parse(res.body), raw: res.body };
}
async function openTask(where: string, params: unknown[]) {
  const [t] = await sql(`select id, assignee_id, category, step_key from tasks where status = 'open' and ${where}`, params);
  return t as { id: string; assignee_id: string | null; category: string; step_key: string | null } | undefined;
}
async function reassign(taskId: string, userId: string) {
  await sql('update tasks set assignee_id = $1 where id = $2', [userId, taskId]);
}
const isoNow = () => new Date(`2026-11-30T${new Date().toISOString().slice(11)}`).toISOString();

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
  // dati dimostrativi della tappa 2 (§8), con lo stesso script idempotente usato sul database dell'utente
  const log = await upgradeVendors(TEST_ADMIN_DB, TEST_STORAGE);
  expect(log.join(' | ')).toMatch(/Alfa: fornitori Altavela AI/);
  expect((await upgradeVendors(TEST_ADMIN_DB, TEST_STORAGE)).join(' | ')).toMatch(/già presenti/); // idempotente
  const list = (await call(app, 'GET', '/vendors', USER.chiara)).body;
  ids.altavela = list.find((v: any) => v.name === 'Altavela AI').id;
  ids.hrtech = list.find((v: any) => v.name === 'HR Tech S.r.l.').id;
  ids.cirrolux = list.find((v: any) => v.name === 'Cirrolux Cloud').id;
  const m = (await call(app, 'GET', `/vendors/${ids.altavela}`, USER.chiara)).body;
  ids.altavelaContract = m.contracts[0].id;
  ids.altavelaDispute = m.openDisputes[0].id;
  ids.shAssessment = m.systems[0].assessment.id;
  ids.availSla = m.slas.technical[0].id;
});
afterAll(async () => {
  setReferenceDate('2026-11-30');
  await admin.end();
  await app.close();
});

describe('motore e regole: le definizioni esistenti restano valide', () => {
  it('le tre definizioni dei fornitori si caricano; when.all combina condizioni', () => {
    for (const d of VENDOR_DEFINITIONS) expect(() => parseDefinition(d)).not.toThrow();
    const scope = { subject: { vendorCriticality: 'high' }, systemProfile: null, tenantMode: 'enterprise' as const };
    const both = { all: [{ tenantMode: 'enterprise' as const, op: 'eq' as const, value: 'enterprise' }, { subjectField: 'vendorCriticality', op: 'eq' as const, value: 'high' }] };
    expect(evalWhen(both, scope)).toBe(true);
    expect(evalWhen(both, { ...scope, subject: { vendorCriticality: 'medium' } })).toBe(false);
    expect(evalWhen(both, { ...scope, tenantMode: 'light' })).toBe(false);
  });
  it('regole pure: date del rinnovo, esigibilità, badge dei livelli, nomi suggeriti', () => {
    expect(renewalDates('2027-06-30', '2027-03-31')).toEqual({ renewalReferenceDate: '2027-03-31', renewalPrepStart: '2026-06-30', renewalPrepDue: '2026-09-30' });
    expect(renewalDates('2027-06-30', null)).toEqual({ renewalReferenceDate: '2027-06-30', renewalPrepStart: '2026-09-30', renewalPrepDue: '2026-12-30' });
    expect(proposeEnforceable('change_notice', 'yes', { noticeDays: 30 })).toBe(true);
    expect(proposeEnforceable('audit_rights', 'yes', null)).toBe(false);
    expect(proposeEnforceable('exit', 'partial', { days: 30 })).toBe(false);
    expect(suggestVendorName('Sviluppo interno su Altavela AI')).toBe('Altavela AI');
    expect(suggestVendorName('Sviluppo interno')).toBeNull();
    const base = { metric: 'x', definition: 'd', threshold: { value: 1, unit: '%', direction: 'min' as const }, method: 'm', window: 'month', exclusions: [], consequence: 'c', contestDeadlineDays: 15, sourceType: 'own' };
    expect(slaBadge(base).label).toBe('Esigibile');
    expect(slaBadge({ ...base, exclusions: null }).label).toBe('Incompleto: manca esclusioni');
    expect(slaBadge({ ...base, sourceType: 'vendor_only' }).label).toBe('Solo dichiarato dal fornitore');
  });
});

describe('dati dimostrativi (§8)', () => {
  it('Altavela: contestazione da fare entro il 15/12, rinnovo a Chiara, clausole e livelli con i badge attesi', async () => {
    const m = (await call(app, 'GET', `/vendors/${ids.altavela}`, USER.chiara)).body;
    expect(m.criticality.value).toBe('medium');
    expect(m.nextStep.heading).toBe('Tocca a te: contestare');
    expect(m.nextStep.sentence).toMatch(/novembre di Altavela AI è sotto soglia secondo la nostra misura\. Hai tempo fino al 15 dicembre/);
    expect(m.nextStep.primaryAction.label).toBe('Prepara la contestazione');
    const cl = Object.fromEntries(m.clauses.map((c: any) => [c.family, c.badges]));
    expect(cl.change_notice).toEqual(['Esigibile']);
    expect(cl.audit_rights).toEqual(['C’è ma senza numeri', 'Mai esercitato']);
    expect(cl.exit).toEqual(['C’è ma senza numeri', 'Mai esercitato']);
    expect(cl.documentation_cooperation).toEqual(['Non noto']);
    expect(m.slas.warnings[0]).toMatch(/Nessun livello sulla qualità degli esiti/);
    expect(m.exitPlan.factors.portability).toBe(3);
    expect(m.exitPlan.portabilityForced).toBe(true);
    expect(m.badges).toEqual(expect.arrayContaining(['renewal_due', 'breach_to_contest', 'right_never_exercised']));
    const c = (await call(app, 'GET', `/contracts/${ids.altavelaContract}`, USER.chiara)).body;
    expect(c.renewalReferenceDate).toBe('2027-06-30');
    expect(c.renewalPrepDue).toBe('2026-12-30');
    expect(c.renewal.sentence).toBe('Il contratto con Altavela AI scade il 30 giugno 2027. Il fascicolo va completato entro il 30 dicembre 2026; la decisione entro il 30 giugno 2027.');
    const dossierTask = await openTask(`subject_id = $1 and step_key = 'dossier'`, [ids.altavelaContract]);
    expect(dossierTask?.assignee_id).toBe(USER.chiara);
    // la vecchia attività dimostrativa sul rinnovo è sostituita dal percorso
    const [legacy] = await sql('select status from tasks where id = $1', [TASK.altavelaRenewal]);
    expect(legacy.status).toBe('cancelled');
    const nov = c.measurements.find((x: any) => x.period === '2026-11');
    expect(nov).toMatchObject({ ownValue: 99.1, vendorValue: 99.7, breach: true, breachBasis: 'own', contestDueDate: '2026-12-15' });
  });
  it('la verifica SmartHub × Altavela la decide Roberto perché Franco è responsabile dell’impiego', async () => {
    const t = await openTask(`subject_id = $1 and category = 'vendor_assessment_decision'`, [ids.shAssessment]);
    expect(t?.assignee_id).toBe(USER.roberto);
    const a = (await call(app, 'GET', `/vendor-assessments/${ids.shAssessment}`, USER.roberto)).body;
    expect(a.nextStep.heading).toBe('Tocca a te: decidere');
    expect(a.nextStep.sentence).toMatch(/una debole \(certificazione\)\. Nessun documento dovuto per legge mancante\./);
    expect(a.questions.find((q: any) => q.key === 'incident_notice').reliabilityExplanation).toMatch(/certificazione di sistema di gestione/);
    expect(a.opinions.map((o: any) => o.isDpo)).toContain(true);
  });
  it('HR Tech: verificato per Risposte HR, da verificare per Selezione CV (la verifica vale per l’impiego)', async () => {
    const h = (await call(app, 'GET', `/vendors/${ids.hrtech}`, USER.chiara)).body;
    const by = Object.fromEntries(h.systems.map((s: any) => [s.systemName, s.assessmentLabel]));
    expect(by['Risposte HR ai dipendenti']).toBe('Adeguata');
    expect(by['Selezione CV']).toBe('Da fare');
    const ms = (await call(app, 'GET', `/vendors/${ids.cirrolux}`, USER.chiara)).body;
    expect(ms.events[0]).toMatchObject({ changeWithoutNotice: true, relevantChangeWorkflowId: expect.any(String) });
  });
});

describe('fornitori, collegamenti e contratti (A1–A3)', () => {
  it('creazione: nome univoco, criticità diversa dalla proposta solo con motivazione', async () => {
    const r = await call(app, 'POST', '/vendors', USER.chiara, { name: 'Fornitore di prova', country: 'IT', kind: 'saas_vendor', relationshipOwnerId: USER.chiara });
    expect(r.status).toBe(201);
    expect(r.body.criticality).toMatchObject({ value: 'low', proposed: 'low' });
    ids.test = r.body.id;
    expect((await call(app, 'POST', '/vendors', USER.chiara, { name: 'fornitore DI prova', kind: 'other', relationshipOwnerId: USER.chiara })).body.error.code).toBe('VENDOR_NAME_TAKEN');
    const noWhy = await call(app, 'POST', '/vendors', USER.chiara, { name: 'Altro fornitore', kind: 'other', criticality: 'high', relationshipOwnerId: USER.chiara });
    expect(noWhy.status).toBe(400);
    expect(noWhy.body.error.details.field).toBe('criticalityRationale');
  });
  it('A1: collegare un impiego senza verifica crea l’attività a Procurement e l’evento vendor.new_use_detected', async () => {
    const r = await call(app, 'POST', `/vendors/${ids.test}/systems`, USER.chiara, { systemId: SYSTEM.smartHub, role: 'integrator', solutionName: 'Connettore documenti', solutionVersion: '1.0', rationale: R });
    expect(r.status).toBe(201);
    expect(r.body.assessmentRequested).toBe(true);
    const [t] = await sql('select assignee_id, category, module from tasks where id = $1', [r.body.taskId]);
    expect(t).toMatchObject({ assignee_id: USER.chiara, category: 'vendor_new_use', module: 'vendors' });
    const ev = await sql(`select summary from audit_events where action = 'vendor.new_use_detected' and entity_id = $1`, [ids.test]);
    expect(ev.length).toBe(1);
    const d = (await call(app, 'GET', `/vendors/${ids.test}`, USER.chiara)).body;
    expect(d.nextStep.heading).toBe('Verifica il nuovo uso');
    expect(d.nextStep.sentence).toBe('SmartHub Assist usa Fornitore di prova: la verifica fatta per altri usi non vale per questo.');
    // con una verifica decisa e valida per la coppia non serve una nuova richiesta
    const ok = await call(app, 'POST', `/vendors/${ids.hrtech}/systems`, USER.chiara, { systemId: SYSTEM.risposteHr, role: 'hosting', solutionName: 'HR Tech Cloud', solutionVersion: '5.2', rationale: R });
    expect(ok.status).toBe(201);
    expect(ok.body.assessmentRequested).toBe(false);
    expect((await call(app, 'POST', `/vendors/${ids.hrtech}/systems`, USER.chiara, { systemId: SYSTEM.risposteHr, role: 'hosting', solutionName: 'x', solutionVersion: '1', rationale: R })).body.error.code).toBe('LINK_EXISTS');
  });
  it('A2–A3: date del rinnovo dal termine di disdetta, se c’è; con la data già passata il rinnovo parte subito', async () => {
    const a2 = await call(app, 'POST', '/contracts', USER.chiara, { vendorId: ids.test, title: 'Contratto A2', startDate: '2025-07-01', endDate: '2027-06-30', noticeDeadline: '2027-03-31', autoRenew: true });
    expect(a2.status).toBe(201);
    expect(a2.body).toMatchObject({ renewalReferenceDate: '2027-03-31', renewalPrepStart: '2026-06-30', renewalPrepDue: '2026-09-30' });
    expect(a2.body.renewal.workflowId).toEqual(expect.any(String));
    const a3 = await call(app, 'POST', '/contracts', USER.chiara, { vendorId: ids.test, title: 'Contratto A3', startDate: '2025-07-01', endDate: '2027-06-30', autoRenew: false });
    expect(a3.body).toMatchObject({ renewalReferenceDate: '2027-06-30', renewalPrepStart: '2026-09-30', renewalPrepDue: '2026-12-30' });
    ids.testContract = a3.body.id;
    expect((await call(app, 'POST', '/contracts', USER.chiara, { vendorId: ids.test, title: 'x', startDate: '2026-01-01', endDate: '2025-01-01', autoRenew: false })).status).toBe(400);
  });
  it('fornitori suggeriti dagli applicativi e dagli impieghi, senza «Sviluppo interno» e senza quelli già registrati', async () => {
    const s = (await call(app, 'GET', '/vendors/suggestions', USER.chiara)).body as any[];
    const names = s.map((x) => x.name);
    expect(names).not.toContain('Altavela AI');
    expect(names.some((n) => /sviluppo interno/i.test(n))).toBe(false);
    expect(names).toContain('CreditTech S.p.A.');
  });
});

describe('verifica per impiego: attendibilità e prova su nostri casi (A4, A5, A8, S5)', () => {
  it('avvio, verifica già aperta → 409', async () => {
    const r = await call(app, 'POST', '/vendor-assessments', USER.chiara, { vendorId: ids.test, systemId: SYSTEM.smartHub, phase: 'new_use' });
    expect(r.status).toBe(201);
    ids.testAssessment = r.body.assessment.id;
    expect(r.body.assessment.sentence).toMatch(/^Verifica di Fornitore di prova per SmartHub Assist · \d+ domande · 0 con risposta$/);
    expect((await call(app, 'POST', '/vendor-assessments', USER.chiara, { vendorId: ids.test, systemId: SYSTEM.smartHub, phase: 'new_use' })).body.error.code).toBe('ASSESSMENT_IN_PROGRESS');
    // la richiesta di verifica per il nuovo uso è soddisfatta dall'avvio
    expect(await openTask(`category = 'vendor_new_use' and subject_id = $1 and system_id = $2`, [ids.test, SYSTEM.smartHub])).toBeUndefined();
  });
  it('A4: senza documento l’attendibilità proposta è D e non si alza', async () => {
    const r = await call(app, 'PUT', `/vendor-assessments/${ids.testAssessment}/answers`, USER.chiara, [{ questionKey: 'limits', answer: 'yes' }]);
    expect(r.status).toBe(200);
    const q = r.body.questions.find((x: any) => x.key === 'limits');
    expect(q).toMatchObject({ reliability: 'D', reliabilityProposed: 'D', reliabilityExplanation: 'D – nessun documento' });
    expect((await call(app, 'PUT', `/vendor-assessments/${ids.testAssessment}/answers`, USER.chiara, [{ questionKey: 'limits', answer: 'yes', reliability: 'B', reliabilityRationale: R }])).status).toBe(400);
    // una domanda non pertinente per l'impiego non si accetta
    expect((await call(app, 'PUT', `/vendor-assessments/${ids.testAssessment}/answers`, USER.chiara, [{ questionKey: 'instructions', answer: 'yes' }])).status).toBe(400);
  });
  it('A5: certificazione di sistema di gestione → B proposto; A senza motivazione → 400, con motivazione ammesso', async () => {
    const d = await upload(`/vendor-assessments/${ids.testAssessment}/documents`, USER.chiara, { title: 'Certificazione ISO 27001', kind: 'management_system_certification', provenance: 'vendor' });
    expect(d.status).toBe(201);
    expect(d.body.sha256).toMatch(/^[0-9a-f]{64}$/);
    const bad = await call(app, 'PUT', `/vendor-assessments/${ids.testAssessment}/answers`, USER.chiara, [{ questionKey: 'incident_notice', answer: 'yes', evidenceDocumentId: d.body.documentId, reliability: 'A' }]);
    expect(bad.status).toBe(400);
    expect(bad.body.error.details).toMatchObject({ field: 'reliabilityRationale', proposed: 'B' });
    const good = await call(app, 'PUT', `/vendor-assessments/${ids.testAssessment}/answers`, USER.chiara, [{ questionKey: 'incident_notice', answer: 'yes', evidenceDocumentId: d.body.documentId, reliability: 'A', reliabilityRationale: 'Rapporto di prova di penetrazione sulla soluzione allegato a parte.' }]);
    expect(good.status).toBe(200);
    expect(good.body.questions.find((x: any) => x.key === 'incident_notice')).toMatchObject({ reliability: 'A', reliabilityProposed: 'B' });
  });
  it('A8, S5: i risultati prima del congelamento dei criteri → 409; criteri bloccati → 409; criteriaFrozenAt dal client → 400', async () => {
    const crit = { criteria: [{ metric: 'Risposte corrette', numerator: 'risposte corrette', denominator: 'domande del campione', segment: 'tutti', threshold: { value: 0.9, direction: 'min' } }] };
    expect((await call(app, 'PUT', `/vendor-assessments/${ids.testAssessment}/own-test/criteria`, USER.chiara, { ...crit, criteriaFrozenAt: '2026-01-01T00:00:00Z' })).status).toBe(400);
    expect((await call(app, 'PUT', `/vendor-assessments/${ids.testAssessment}/own-test/criteria`, USER.chiara, crit)).status).toBe(200);
    const doc = await upload(`/vendors/${ids.test}/documents`, USER.chiara, { title: 'Report della prova su 200 casi', kind: 'test_report', provenance: 'own' });
    const early = await call(app, 'POST', `/vendor-assessments/${ids.testAssessment}/own-test/results`, USER.chiara, { versionTested: '1.0', documentId: doc.body.documentId, results: [{ criterion: 'c1', value: 0.93 }] });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('CRITERIA_NOT_FROZEN');
    const fr = await call(app, 'POST', `/vendor-assessments/${ids.testAssessment}/own-test/criteria/freeze`, USER.chiara, {});
    expect(fr.body.ownTest.criteriaFrozenAt).toEqual(expect.any(String));
    expect((await call(app, 'PUT', `/vendor-assessments/${ids.testAssessment}/own-test/criteria`, USER.chiara, crit)).body.error.code).toBe('CRITERIA_FROZEN');
    const ok = await call(app, 'POST', `/vendor-assessments/${ids.testAssessment}/own-test/results`, USER.chiara, { versionTested: '0.9', documentId: doc.body.documentId, results: [{ criterion: 'c1', value: 0.93, passed: false }] });
    expect(ok.status).toBe(400); // `passed` lo calcola il server
    const ok2 = await call(app, 'POST', `/vendor-assessments/${ids.testAssessment}/own-test/results`, USER.chiara, { versionTested: '0.9', documentId: doc.body.documentId, results: [{ criterion: 'c1', value: 0.93 }] });
    expect(ok2.status).toBe(200);
    expect(ok2.body.ownTest.results[0].passed).toBe(true);
    expect(ok2.body.warnings).toContain('La versione provata non è quella in uso');
    // T-150: una sola versione dei risultati per raccolta
    expect((await call(app, 'POST', `/vendor-assessments/${ids.testAssessment}/own-test/results`, USER.chiara, { versionTested: '0.9', documentId: doc.body.documentId, results: [{ criterion: 'c1', value: 0.99 }] })).body.error.code).toBe('OWN_TEST_RESULTS_RECORDED');
    // il database rifiuta comunque di cambiare i criteri congelati
    await expect(sql(`update vendor_assessments set own_test = jsonb_set(own_test, '{criteria}', '[]'::jsonb) where id = $1`, [ids.testAssessment])).rejects.toThrow(/già fissati/);
  });
});

describe('decisione sulla verifica: segregazione, uso limitato, concorrenza (A9, A10, S8)', () => {
  it('A9: chi ha istruito la verifica (Chiara) e il responsabile dell’impiego (Franco) ricevono 403 SEGREGATION_OF_DUTIES, anche per «Non adeguata»', async () => {
    const t = (await openTask(`subject_id = $1 and category = 'vendor_assessment_decision'`, [ids.shAssessment]))!;
    ids.shDecisionTask = t.id;
    await reassign(t.id, USER.chiara);
    for (const action of ['approve', 'reject']) {
      const r = await call(app, 'POST', `/tasks/${t.id}/decision`, USER.chiara, { action, rationale: R });
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    }
    await reassign(t.id, USER.fserra);
    const f = await call(app, 'POST', `/tasks/${t.id}/decision`, USER.fserra, { action: 'approve', rationale: R });
    expect(f.status).toBe(403);
    expect(f.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    const denied = await sql(`select count(*)::int as n from audit_events where action = 'security.segregation_denied' and entity_id = $1`, [t.id]);
    expect(denied[0].n).toBeGreaterThanOrEqual(3);
    await reassign(t.id, USER.roberto);
  });
  it('S8 + A10: due decisioni concorrenti → una sola riesce; «solo consultazione interna» non ammette un impiego che decide su persone', async () => {
    const body = { action: 'restrict_scope', rationale: R, conditions: ['solo consultazione interna'] };
    const rs = await Promise.all([call(app, 'POST', `/tasks/${ids.shDecisionTask}/decision`, USER.roberto, body), call(app, 'POST', `/tasks/${ids.shDecisionTask}/decision`, USER.roberto, body)]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    const a = (await call(app, 'GET', `/vendor-assessments/${ids.shAssessment}`, USER.fserra)).body;
    expect(a).toMatchObject({ status: 'decided', outcome: 'fit_for_limited_uses', allowedUses: 'solo consultazione interna' });
    expect(a.validUntil).toBe('2027-06-30'); // fino al rinnovo del contratto, prima dei 12 mesi
    const link = await call(app, 'POST', `/vendors/${ids.altavela}/systems`, USER.chiara, { systemId: SYSTEM.selezioneCv, role: 'model_provider', solutionName: 'Altavela Grande', solutionVersion: '2.1', rationale: R });
    expect(link.status).toBe(409);
    expect(link.body.error.code).toBe('USE_NOT_ALLOWED');
    const notified = await sql(`select count(*)::int as n from notifications where event = 'vendor.assessed'`);
    expect(notified[0].n).toBeGreaterThan(0);
  });
});

describe('verifica ad alto rischio con obblighi in vigore (A6, A7)', () => {
  it('A6: istruzioni per l’uso non consegnate → la decisione «approve» è bloccata da legal_documents', async () => {
    // l'obbligo dell'utilizzatore (AIA-26-1) di Selezione CV si considera in vigore per la prova
    await sql(`update system_requirements set applies_from = '2026-08-02' where system_id = $1 and requirement_id in (select id from requirements where code = 'AIA-26-1')`, [SYSTEM.selezioneCv]);
    const r = await call(app, 'POST', '/vendor-assessments', USER.chiara, { vendorId: ids.hrtech, systemId: SYSTEM.selezioneCv, phase: 'new_use' });
    expect(r.status).toBe(201);
    ids.cvAssessment = r.body.assessment.id;
    ids.cvWorkflow = r.body.workflowId;
    const keys = r.body.assessment.questions.map((q: any) => q.key);
    expect(keys).toEqual(expect.arrayContaining(['instructions', 'uncertainty', 'own_test', 'training_provenance']));
    expect(r.body.assessment.questions.find((q: any) => q.key === 'instructions').legallyDue).toBe(true);
    const answers = keys.map((k: string) => ({ questionKey: k, answer: k === 'instructions' ? 'no' : 'yes' }));
    expect((await call(app, 'PUT', `/vendor-assessments/${ids.cvAssessment}/answers`, USER.chiara, answers)).status).toBe(200);
    const dims = (await call(app, 'GET', `/vendor-assessments/${ids.cvAssessment}`, USER.chiara)).body.dimensionResults;
    expect(dims.find((d: any) => d.key === 'legal_documents').value).toBe('inadequate');
    // l'accertamento negativo non si «migliora» a mano
    expect((await call(app, 'PATCH', `/vendor-assessments/${ids.cvAssessment}`, USER.chiara, { dimensions: { legal_documents: { value: 'gaps', rationale: R } } })).body.error.code).toBe('LEGAL_FINDING');
    await call(app, 'PATCH', `/vendor-assessments/${ids.cvAssessment}`, USER.chiara, { verifiabilityLevel: 'third_party_by_us' });
    const doc = await upload(`/vendor-assessments/${ids.cvAssessment}/documents`, USER.chiara, { title: 'Prova su 300 CV storici', kind: 'test_report', provenance: 'own' });
    await call(app, 'PUT', `/vendor-assessments/${ids.cvAssessment}/own-test/criteria`, USER.giulia, { criteria: [{ metric: 'Tasso di selezione per genere', numerator: 'selezionate', denominator: 'candidate', segment: 'genere', threshold: { value: 0.8, direction: 'min' } }] });
    await call(app, 'POST', `/vendor-assessments/${ids.cvAssessment}/own-test/criteria/freeze`, USER.giulia, {});
    expect((await call(app, 'POST', `/vendor-assessments/${ids.cvAssessment}/own-test/results`, USER.giulia, { versionTested: '5.2', documentId: doc.body.documentId, results: [{ criterion: 'c1', value: 0.85 }] })).status).toBe(200);
    const q = (await openTask(`workflow_instance_id = $1 and step_key = 'questionnaire' and is_step_task`, [ids.cvWorkflow]))!;
    expect((await call(app, 'POST', `/tasks/${q.id}/complete`, USER.chiara, { rationale: 'Risposte raccolte.' })).status).toBe(200);
    expect((await call(app, 'POST', `/vendor-assessments/${ids.cvAssessment}/opinions`, USER.paolo, { outcome: 'favourable', text: 'Parere di sicurezza favorevole sulla soluzione.' })).body.stepCompleted).toBe(false);
    // Davide (HR) non dà pareri
    expect((await call(app, 'POST', `/vendor-assessments/${ids.cvAssessment}/opinions`, USER.davide, { outcome: 'favourable', text: 'Parere non ammesso per il ruolo.' })).status).toBe(404);
    expect((await call(app, 'POST', `/vendor-assessments/${ids.cvAssessment}/opinions`, USER.laura, { outcome: 'favourable', text: 'Parere privacy favorevole con DPIA aggiornata.' })).body.stepCompleted).toBe(true);
    const t = (await openTask(`workflow_instance_id = $1 and category = 'vendor_assessment_decision'`, [ids.cvWorkflow]))!;
    expect(t.assignee_id).toBe(USER.roberto); // HR Tech ad alta criticità: board prima del CAIO
    const d = await call(app, 'POST', `/tasks/${t.id}/decision`, USER.roberto, { action: 'approve', rationale: R });
    expect(d.status).toBe(409);
    expect(d.body.error.details.unmet.map((u: any) => u.key)).toContain('legal_documents');
    ids.cvDecisionTask = t.id;
  });
  it('A7: impiego che incide su persone con verificabilità «nessuna» → anche «approva con condizioni» è bloccata (condizione rigida)', async () => {
    expect((await call(app, 'POST', `/tasks/${ids.cvDecisionTask}/decision`, USER.roberto, { action: 'request_integration', rationale: R })).status).toBe(200);
    await call(app, 'PUT', `/vendor-assessments/${ids.cvAssessment}/answers`, USER.chiara, [{ questionKey: 'instructions', answer: 'yes' }]);
    await call(app, 'PATCH', `/vendor-assessments/${ids.cvAssessment}`, USER.chiara, { verifiabilityLevel: 'none' });
    const q = (await openTask(`workflow_instance_id = $1 and step_key = 'questionnaire' and is_step_task`, [ids.cvWorkflow]))!;
    expect((await call(app, 'POST', `/tasks/${q.id}/complete`, USER.chiara, {})).status).toBe(200);
    // il parere di Security resta valido; il DPO conferma il suo e il passo avanza
    expect((await call(app, 'POST', `/vendor-assessments/${ids.cvAssessment}/opinions`, USER.laura, { outcome: 'favourable', text: 'Confermo il parere privacy dopo le nuove risposte.' })).body.stepCompleted).toBe(true);
    const t = (await openTask(`workflow_instance_id = $1 and category = 'vendor_assessment_decision'`, [ids.cvWorkflow]))!;
    const d = await call(app, 'POST', `/tasks/${t.id}/decision`, USER.roberto, { action: 'approve_with_conditions', rationale: R, conditions: ['Prova indipendente entro 90 giorni'] });
    expect(d.status).toBe(409);
    expect(d.body.error.details.unmet.map((u: any) => u.key)).toContain('verifiable_for_persons');
  });
});

describe('livelli di servizio e misure (A11–A14, S5)', () => {
  it('A11: livello senza esclusioni → non esigibile; A12: solo dichiarato dal fornitore; S5: `usable` dal client → 400', async () => {
    const base = { family: 'outcome_quality', metric: 'Risposte corrette', definition: 'Quota di risposte corrette sul campione mensile', threshold: { value: 90, unit: '%', direction: 'min' }, method: 'Campione di 100 risposte', window: 'month', consequence: 'Penale del 5%', contestDeadlineDays: 15 };
    const a11 = await call(app, 'POST', `/contracts/${ids.testContract}/slas`, USER.chiara, { ...base, sourceType: 'own' });
    expect(a11.status).toBe(201);
    expect(a11.body.usable).toBe(false);
    expect(a11.body.badge.label).toBe('Incompleto: manca esclusioni');
    const a12 = await call(app, 'POST', `/contracts/${ids.testContract}/slas`, USER.chiara, { ...base, family: 'contractual_obligation', metric: 'Notifica incidenti', sourceType: 'vendor_only', exclusions: [] });
    expect(a12.body.badge).toMatchObject({ code: 'vendor_only', label: 'Solo dichiarato dal fornitore' });
    expect((await call(app, 'POST', `/contracts/${ids.testContract}/slas`, USER.chiara, { ...base, sourceType: 'own', exclusions: [], usable: true })).status).toBe(400);
  });
  it('A13: nostra misura 99,1 < 99,5 → violazione, termine = misura + 15 giorni, bozza di contestazione e attività', async () => {
    const s = await call(app, 'POST', `/contracts/${ids.testContract}/slas`, USER.chiara, {
      family: 'technical', metric: 'Disponibilità', definition: 'Minuti disponibili sul totale', threshold: { value: 99.5, unit: '%', direction: 'min' }, method: 'Sonda ogni 5 minuti', sourceType: 'mixed', window: 'month', exclusions: [{ label: 'Manutenzione annunciata', maxDurationMinutes: 240 }], consequence: 'Credito del 10%', contestDeadlineDays: 15,
    });
    ids.testSla = s.body.sla.id;
    expect(s.body.badge.label).toBe('Esigibile');
    const m = await call(app, 'POST', `/slas/${ids.testSla}/measurements`, USER.paolo, { period: '2026-10', vendorValue: 99.7, ownValue: 99.1, measuredAt: '2026-11-20T10:00:00+01:00', sourceNote: 'Rendiconto e nostra sonda' });
    expect(m.status).toBe(201);
    expect(m.body).toMatchObject({ breach: true, contestDueDate: '2026-12-05', deviation: -0.6 });
    ids.testDispute = m.body.disputeDraftId;
    const t = await openTask(`subject_id = $1 and step_key = 'contest'`, [ids.testDispute]);
    expect(t?.assignee_id).toBe(USER.chiara);
    expect((await call(app, 'POST', `/slas/${ids.testSla}/measurements`, USER.paolo, { period: '2026-10', ownValue: 99.9, measuredAt: '2026-11-21T10:00:00+01:00', sourceNote: 'x' })).body.error.code).toBe('MEASUREMENT_EXISTS');
  });
  it('A14: esclusioni non previste dal contratto o più ampie → 400 EXCLUSION_NOT_IN_CONTRACT; S5: `breach` dal client → 400', async () => {
    const one = await call(app, 'POST', `/slas/${ids.testSla}/measurements`, USER.paolo, { period: '2026-09', ownValue: 99.2, measuredAt: '2026-10-01T10:00:00+02:00', sourceNote: 'x', exclusionsApplied: [{ label: 'Guasto della rete' }] });
    expect(one.status).toBe(400);
    expect(one.body.error.code).toBe('EXCLUSION_NOT_IN_CONTRACT');
    const wider = await call(app, 'POST', `/slas/${ids.testSla}/measurements`, USER.paolo, { period: '2026-09', ownValue: 99.2, measuredAt: '2026-10-01T10:00:00+02:00', sourceNote: 'x', exclusionsApplied: [{ label: 'Manutenzione annunciata', maxDurationMinutes: 600 }] });
    expect(wider.body.error.code).toBe('EXCLUSION_NOT_IN_CONTRACT');
    expect((await call(app, 'POST', `/slas/${ids.testSla}/measurements`, USER.paolo, { period: '2026-09', ownValue: 99.2, measuredAt: '2026-10-01T10:00:00+02:00', sourceNote: 'x', breach: false })).status).toBe(400);
  });
});

describe('contestazione, penale e piano di rientro (A15, A17–A19, SoD-VEN-3, SoD-VEN-5)', () => {
  it('A15: con la sola prova del rendiconto del fornitore l’invio è bloccato (own_evidence); S5: `sentLate` dal client → 400', async () => {
    const vdoc = await upload(`/vendors/${ids.altavela}/documents`, USER.chiara, { title: 'Rendiconto di novembre del fornitore', kind: 'vendor_report', provenance: 'vendor', purpose: 'dispute' });
    const body = { fact: 'Disponibilità di novembre 99,1% secondo la nostra sonda contro la soglia del 99,5%.', evidenceDocumentIds: [vdoc.body.documentId], clauseRef: 'Livelli di servizio, allegato B', effect: 'Tre ore di indisponibilità per 120 utenti di SmartHub Assist.', requests: ['restore', 'penalty', 'remediation_plan'], requestDueDate: '2026-12-20', penaltyAmount: 1200 };
    expect((await call(app, 'PUT', `/vendor-disputes/${ids.altavelaDispute}`, USER.chiara, body)).status).toBe(200);
    const blocked = await call(app, 'POST', `/vendor-disputes/${ids.altavelaDispute}/send`, USER.chiara, { sentAt: isoNow(), sentChannel: 'PEC' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.details.unmet.map((u: any) => u.key)).toEqual(['own_evidence']);
    const own = await upload(`/vendors/${ids.altavela}/documents`, USER.paolo, { title: 'Estratto della nostra sonda di novembre', kind: 'own_measurement', provenance: 'own', purpose: 'dispute' });
    expect((await call(app, 'PUT', `/vendor-disputes/${ids.altavelaDispute}`, USER.chiara, { ...body, evidenceDocumentIds: [vdoc.body.documentId, own.body.documentId] })).status).toBe(200);
    const letter = (await call(app, 'GET', `/vendor-disputes/${ids.altavelaDispute}/letter`, USER.chiara)).body;
    expect(letter.text).toMatch(/1\. Fatto\.[\s\S]*5\. Richiesta\./);
    expect(letter.disclaimer).toMatch(/non è un testo legale/);
    expect((await call(app, 'POST', `/vendor-disputes/${ids.altavelaDispute}/send`, USER.chiara, { sentAt: isoNow(), sentChannel: 'PEC', sentLate: false })).status).toBe(400);
    // contestare spetta a Procurement (tabella §5: il CAIO no)
    expect((await call(app, 'POST', `/vendor-disputes/${ids.altavelaDispute}/send`, USER.fserra, { sentAt: isoNow(), sentChannel: 'PEC' })).status).toBe(403);
    // T-147: invio anteriore alla registrazione della contestazione → 400
    expect((await call(app, 'POST', `/vendor-disputes/${ids.altavelaDispute}/send`, USER.chiara, { sentAt: '2026-11-01T10:00:00+01:00', sentChannel: 'PEC' })).status).toBe(400);
    const sent = await call(app, 'POST', `/vendor-disputes/${ids.altavelaDispute}/send`, USER.chiara, { sentAt: isoNow(), sentChannel: 'PEC' });
    expect(sent.status).toBe(200);
    expect(sent.body.sentLate).toBe(false);
    expect((await call(app, 'PUT', `/vendor-disputes/${ids.altavelaDispute}`, USER.chiara, body)).body.error.code).toBe('DISPUTE_ALREADY_SENT');
    // T-152: anche il database rifiuta di riscrivere il testo inviato
    await expect(sql(`update vendor_disputes set fact = 'x' where id = $1`, [ids.altavelaDispute])).rejects.toThrow(/non si modificano/);
    expect((await call(app, 'POST', `/vendor-disputes/${ids.altavelaDispute}/reply`, USER.chiara, { receivedAt: isoNow(), summary: 'Il fornitore contesta la nostra misura e propone un credito parziale.' })).status).toBe(200);
  });
  it('A17, SoD-VEN-3: la rinuncia alla penale → 202 e decisione al CAIO; il passo resta bloccato; chi gestisce il rapporto non la decide', async () => {
    // T-143: con la penale chiesta, «non prevista» non si dichiara
    expect((await call(app, 'POST', `/vendor-disputes/${ids.altavelaDispute}/penalty`, USER.chiara, { decision: 'not_provided', rationale: R })).body.error.code).toBe('PENALTY_PROVIDED');
    const w = await call(app, 'POST', `/vendor-disputes/${ids.altavelaDispute}/penalty`, USER.chiara, { decision: 'waived', rationale: 'Primo disservizio in 17 mesi: proponiamo di non applicare la penale.' });
    expect(w.status).toBe(202);
    const [task] = await sql('select assignee_id, category, kind from tasks where id = $1', [w.body.taskId]);
    expect(task).toMatchObject({ assignee_id: USER.fserra, category: 'penalty_waiver', kind: 'decision' });
    const remedy = (await openTask(`subject_id = $1 and step_key = 'remedy'`, [ids.altavelaDispute]))!;
    const blocked = await call(app, 'POST', `/tasks/${remedy.id}/complete`, USER.chiara, {});
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.details.unmet.map((u: any) => u.key)).toContain('penalty_decided');
    const mv = (await call(app, 'GET', `/vendors/${ids.altavela}`, USER.fserra)).body;
    expect(mv.nextStep.heading).toBe('Rinuncia alla penale da decidere');
    expect(mv.nextStep.sentence).toBe('Chiara Bassi propone di non applicare la penale di novembre. Serve una tua decisione motivata.');
    await reassign(w.body.taskId, USER.chiara);
    const sod = await call(app, 'POST', `/tasks/${w.body.taskId}/decision`, USER.chiara, { action: 'approve', rationale: R });
    expect(sod.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    await reassign(w.body.taskId, USER.fserra);
    expect((await call(app, 'POST', `/tasks/${w.body.taskId}/decision`, USER.fserra, { action: 'approve', rationale: 'Rinuncia motivata: primo disservizio, piano di rientro richiesto.' })).status).toBe(200);
    const d = (await call(app, 'GET', `/vendor-disputes/${ids.altavelaDispute}`, USER.chiara)).body;
    expect(d).toMatchObject({ penaltyDecision: 'waived', penaltyWaiverStatus: 'approved' });
  });
  it('A18: piano con 2 proroghe; la terza → 409 EXTENSIONS_EXHAUSTED con escalation registrata al livello fissato', async () => {
    const p = await call(app, 'POST', `/vendor-disputes/${ids.altavelaDispute}/remediation-plan`, USER.chiara, {
      finalDueDate: '2027-01-31', maxExtensions: 2, escalationOnExhaust: 'caio', vendorContact: 'Referente tecnico del fornitore', internalReferentId: USER.marco,
      actions: [{ title: 'Ridondanza della regione di erogazione', closureCriterion: 'Disponibilità ≥ 99,5% per due mesi secondo la nostra sonda', expectedEvidence: 'Report della sonda di dicembre e gennaio', dueDate: '2027-01-15' }],
    });
    expect(p.status).toBe(201);
    ids.plan = p.body.plan.id;
    ids.planAction = p.body.actionIds[0];
    const [a] = await sql('select origin_type, executor_party, owner_id from actions where id = $1', [ids.planAction]);
    expect(a).toMatchObject({ origin_type: 'vendor_dispute', executor_party: 'vendor', owner_id: USER.marco });
    // rimedio completo → l'esito lo decide il CAIO
    const outcome = await openTask(`subject_id = $1 and category = 'vendor_dispute_outcome'`, [ids.altavelaDispute]);
    expect(outcome?.assignee_id).toBe(USER.fserra);
    ids.outcomeTask = outcome!.id;
    // T-144: niente proroghe oltre il tetto fissato all'apertura
    const far = await call(app, 'POST', `/remediation-plans/${ids.plan}/extensions`, USER.chiara, { newDueDate: '2099-12-31', rationale: R });
    expect(far.status).toBe(400);
    expect(far.body.error.details.maxDueDate).toEqual(expect.any(String));
    expect((await call(app, 'POST', `/remediation-plans/${ids.plan}/extensions`, USER.chiara, { actionId: ids.planAction, newDueDate: '2027-01-25', rationale: R })).status).toBe(200);
    const e2 = await call(app, 'POST', `/remediation-plans/${ids.plan}/extensions`, USER.chiara, { newDueDate: '2027-02-15', rationale: R });
    expect(e2.body.plan).toMatchObject({ extensionsUsed: 2, currentDueDate: '2027-02-15', finalDueDate: '2027-01-31' });
    const e3 = await call(app, 'POST', `/remediation-plans/${ids.plan}/extensions`, USER.chiara, { newDueDate: '2027-03-15', rationale: R });
    expect(e3.status).toBe(409);
    expect(e3.body.error.code).toBe('EXTENSIONS_EXHAUSTED');
    const [esc] = await sql('select status, category, assignee_id from tasks where id = $1', [e3.body.error.details.escalationTaskId]);
    expect(esc).toMatchObject({ status: 'open', category: 'plan_escalation', assignee_id: USER.fserra });
  });
  it('A19: termini del piano bloccati → 409 PLAN_TERMS_LOCKED (anche nel database)', async () => {
    const r = await call(app, 'PATCH', `/remediation-plans/${ids.plan}`, USER.chiara, { maxExtensions: 5 });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('PLAN_TERMS_LOCKED');
    expect((await call(app, 'PATCH', `/remediation-plans/${ids.plan}`, USER.chiara, { vendorContact: 'Nuovo referente' })).status).toBe(200);
    await expect(sql(`update vendor_remediation_plans set final_due_date = '2027-12-31' where id = $1`, [ids.plan])).rejects.toThrow(/bloccati/);
  });
  it('SoD-VEN-5: chi gestisce il rapporto non decide l’esito della contestazione', async () => {
    await reassign(ids.outcomeTask, USER.chiara);
    const r = await call(app, 'POST', `/tasks/${ids.outcomeTask}/decision`, USER.chiara, { action: 'reject', rationale: R });
    expect(r.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    await reassign(ids.outcomeTask, USER.fserra);
    // il rientro non è verificato: «Rientro verificato: chiudi» è bloccato
    const a = await call(app, 'POST', `/tasks/${ids.outcomeTask}/decision`, USER.fserra, { action: 'approve', rationale: R });
    expect(a.status).toBe(409);
    expect(a.body.error.details.unmet.map((u: any) => u.key)).toContain('return_verified');
  });
});

describe('invio oltre il termine (A16)', () => {
  it('A16: invio dopo il termine → 200 con sentLate = true, passo marcato incompleto, evento registrato', async () => {
    const own = await upload(`/vendors/${ids.test}/documents`, USER.chiara, { title: 'Nostra sonda di ottobre', kind: 'own_measurement', provenance: 'own', purpose: 'dispute' });
    await call(app, 'PUT', `/vendor-disputes/${ids.testDispute}`, USER.chiara, { fact: 'Disponibilità di ottobre 99,1% secondo la nostra sonda.', evidenceDocumentIds: [own.body.documentId], clauseRef: 'Livelli di servizio', effect: 'Indisponibilità per gli utenti interni.', requests: ['written_reply'], requestDueDate: '2026-12-20' });
    setReferenceDate('2026-12-10');
    try {
      const r = await call(app, 'POST', `/vendor-disputes/${ids.testDispute}/send`, USER.chiara, { sentAt: '2026-12-09T10:00:00+01:00', sentChannel: 'PEC' });
      expect(r.status).toBe(200);
      expect(r.body.sentLate).toBe(true);
      const d = (await call(app, 'GET', `/vendor-disputes/${ids.testDispute}`, USER.chiara)).body;
      expect(d.sentLate).toBe(true);
      expect(d.workflow.steps.find((s: any) => s.key === 'contest').state).toBe('blocked');
      const ev = await sql(`select rationale, summary from audit_events where action = 'vendor.dispute_sent_late' and entity_id = $1`, [ids.testDispute]);
      expect(ev.length).toBe(1);
      expect(ev[0].summary).toMatch(/OLTRE il termine del 2026-12-05/);
    } finally {
      setReferenceDate('2026-11-30');
    }
  });
});

describe('problemi segnalati (A20, A21)', () => {
  it('A20: dati personali «non so» → comunicazione GDPR art. 33 da valutare entro 72 ore dalla conoscenza; diventa incidente', async () => {
    const aware = '2026-11-29T10:00:00+01:00';
    const r = await call(app, 'POST', '/vendor-events', USER.paolo, { vendorId: ids.altavela, systemId: SYSTEM.smartHub, occurredAt: '2026-11-29T08:00:00+01:00', becameAwareAt: aware, what: 'Risposte con frammenti di documenti di altri reparti.', personalDataInvolved: 'unknown', changeWithoutNotice: false });
    expect(r.status).toBe(201);
    expect(r.body.obligations).toHaveLength(1);
    expect(r.body.obligations[0]).toMatchObject({ regime: 'gdpr_art33', status: 'to_assess' });
    expect(new Date(r.body.obligations[0].deadlineAt).getTime() - new Date(aware).getTime()).toBe(72 * 3_600_000);
    expect(r.body.proposals).toContain('promote_to_incident');
    // la domanda sui dati personali non vale per un impiego che non li tratta
    await call(app, 'POST', `/vendors/${ids.test}/systems`, USER.chiara, { systemId: SYSTEM.forecastVendite, role: 'integrator', solutionName: 'x', solutionVersion: '1', rationale: R });
    expect((await call(app, 'POST', '/vendor-events', USER.paolo, { vendorId: ids.test, systemId: SYSTEM.forecastVendite, occurredAt: '2026-11-29T08:00:00+01:00', what: 'Problema di prova.', personalDataInvolved: 'yes', changeWithoutNotice: false })).status).toBe(400);
    const p = await call(app, 'POST', `/vendor-events/${r.body.event.id}/promote`, USER.paolo);
    expect(p.status).toBe(201);
    const [inc] = await sql('select detected_by, became_aware_at from incidents where id = $1', [p.body.incidentId]);
    expect(inc.detected_by).toBe('vendor');
    const [o] = await sql('select status from notification_obligations where id = $1', [r.body.obligations[0].id]);
    expect(o.status).toBe('superseded');
    expect((await call(app, 'POST', `/vendor-events/${r.body.event.id}/promote`, USER.paolo)).body.error.code).toBe('ALREADY_PROMOTED');
  });
  it('A21: modifica senza preavviso → proposta di «Modifica rilevante» e violazione della clausola registrata', async () => {
    const r = await call(app, 'POST', '/vendor-events', USER.fserra, { vendorId: ids.altavela, systemId: SYSTEM.smartHub, occurredAt: '2026-11-28T08:00:00+01:00', what: 'Nuova versione del modello in uso senza preavviso.', personalDataInvolved: 'no', changeWithoutNotice: true });
    expect(r.status).toBe(201);
    expect(r.body.proposals).toEqual(expect.arrayContaining(['open_relevant_change', 'open_dispute']));
    const ev = await sql(`select summary from audit_events where action = 'vendor.clause_breach' and after->>'eventId' = $1`, [r.body.event.id]);
    expect(ev.length).toBe(1);
  });
});

describe('rinnovo e piano d’uscita (A22–A24, SoD-VEN-2)', () => {
  it('A22: fascicolo con 4 mesi di misure proprie → 409 sla_history', async () => {
    await call(app, 'POST', `/slas/${ids.availSla}/measurements`, USER.paolo, { period: '2026-08', vendorValue: 99.8, ownValue: 99.8, measuredAt: '2026-08-31T17:00:00+02:00', sourceNote: 'Rendiconto e nostra sonda' });
    const dossier = (await call(app, 'GET', `/contracts/${ids.altavelaContract}/renewal`, USER.chiara)).body;
    expect(dossier.ownMeasuresMonths).toBe(4);
    expect(dossier.nonWaivable.find((x: any) => x.key === 'outcome_quality_level').inCurrentContract).toBe(false);
    expect(dossier.missing).toEqual(expect.arrayContaining(['un livello sulla qualità delle risposte', 'una prova di esportazione dei dati']));
    const t = (await openTask(`subject_id = $1 and step_key = 'dossier'`, [ids.altavelaContract]))!;
    const r = await call(app, 'POST', `/tasks/${t.id}/complete`, USER.chiara, {});
    expect(r.status).toBe(409);
    const unmet = r.body.error.details.unmet;
    expect(unmet.map((u: any) => u.key)).toContain('sla_history');
    expect(unmet.find((u: any) => u.key === 'sla_history').detail).toMatch(/4 mesi su 6/);
    const m = (await call(app, 'GET', `/vendors/${ids.altavela}`, USER.chiara)).body;
    expect(m.nextStep.heading).toBe('Tocca a te: fascicolo del rinnovo');
    expect(m.nextStep.sentence).toMatch(/^Entro il 30 dicembre. Mancano: .*un livello sulla qualità delle risposte.*una prova di esportazione dei dati/);
  });
  it('A23: piano d’uscita senza prova di esportazione, portabilità 1 → forzata a 3 con spiegazione', async () => {
    const r = await call(app, 'PUT', `/vendors/${ids.test}/exit-plan`, USER.chiara, {
      factors: { exitCost: 1, alternatives: 1, portability: 1, integrationSpecificity: 1 },
      rationales: { exitCost: 'basso', alternatives: 'molte', portability: 'formati aperti', integrationSpecificity: 'standard' },
      alternativesList: [{ name: 'Alternativa A', coverage: 'completa', cost: 'simile', transitionTime: '1 mese' }],
    });
    expect(r.status).toBe(200);
    expect(r.body.portabilityForced).toBe(true);
    expect(r.body.exitPlan.factors.portability).toBe(3);
    expect(r.body.explanation).toMatch(/almeno 3/);
  });
  it('A24, SoD-VEN-2: un requisito non cedibile assente blocca «Rinnova»; «Rinnova a condizioni» solo nominandolo', async () => {
    const v = (await call(app, 'POST', '/vendors', USER.chiara, { name: 'Fornitore rinnovo', country: 'IT', kind: 'saas_vendor', relationshipOwnerId: USER.chiara })).body;
    await call(app, 'POST', `/vendors/${v.id}/systems`, USER.chiara, { systemId: SYSTEM.forecastVendite, role: 'solution_provider', solutionName: 'Previsioni', solutionVersion: '3', rationale: R });
    const c = (await call(app, 'POST', '/contracts', USER.chiara, { vendorId: v.id, title: 'Contratto breve', startDate: '2026-10-01', endDate: '2027-03-31', autoRenew: false })).body;
    expect(c.renewal.workflowId).toEqual(expect.any(String));
    const sla = (await call(app, 'POST', `/contracts/${c.id}/slas`, USER.chiara, { family: 'technical', metric: 'Disponibilità', definition: 'd', threshold: { value: 99, unit: '%', direction: 'min' }, method: 'sonda', sourceType: 'own', window: 'month', exclusions: [], consequence: 'credito', contestDeadlineDays: 10 })).body;
    await call(app, 'POST', `/slas/${sla.sla.id}/measurements`, USER.chiara, { period: '2026-11', ownValue: 99.9, measuredAt: '2026-11-29T10:00:00+01:00', sourceNote: 'sonda' });
    await call(app, 'PUT', `/vendors/${v.id}/exit-plan`, USER.chiara, { factors: { exitCost: 1, alternatives: 1, portability: 1, integrationSpecificity: 1 }, rationales: { exitCost: 'costo basso', alternatives: 'due alternative', portability: 'esportazione provata', integrationSpecificity: 'integrazione standard' }, lastExportTestAt: '2026-11-01', alternativesList: [{ name: 'Alt', coverage: 'piena', cost: 'pari', transitionTime: '1 mese' }] });
    const nw = { outcome_quality_level: 'absent', change_notice: 'present', verifiability: 'present', incident_notice_hours: 'present', exit_data_return: 'present' };
    expect((await call(app, 'PUT', `/contracts/${c.id}/renewal`, USER.chiara, { nonWaivable: { ...nw, unknown_key: 'present' } })).status).toBe(400);
    expect((await call(app, 'PUT', `/contracts/${c.id}/renewal`, USER.chiara, { nonWaivable: nw })).status).toBe(200);
    const dossier = (await openTask(`subject_id = $1 and step_key = 'dossier'`, [c.id]))!;
    const dc = await call(app, 'POST', `/tasks/${dossier.id}/complete`, USER.chiara, {});
    expect(dc.status, JSON.stringify(dc.body)).toBe(200);
    // pareri: Security e il responsabile dell'impiego servito (Sara), un'attività per ciascun responsabile
    const ownerTask = await openTask(`subject_id = $1 and category = 'opinion' and assignee_id = $2`, [c.id, USER.sara]);
    expect(ownerTask).toBeDefined();
    expect((await call(app, 'POST', `/contracts/${c.id}/renewal/opinions`, USER.paolo, { outcome: 'favourable', text: 'Nessuna obiezione di sicurezza al rinnovo.' })).body.stepCompleted).toBe(false);
    expect((await call(app, 'POST', `/contracts/${c.id}/renewal/opinions`, USER.sara, { outcome: 'favourable', text: 'Il servizio di previsione funziona bene.' })).body.stepCompleted).toBe(true);
    const t = (await openTask(`subject_id = $1 and category = 'vendor_renewal' and kind = 'decision'`, [c.id]))!;
    expect(t.assignee_id).toBe(USER.fserra); // non ad alta criticità: decide il CAIO, non chi ha preparato il fascicolo
    await reassign(t.id, USER.chiara);
    expect((await call(app, 'POST', `/tasks/${t.id}/decision`, USER.chiara, { action: 'approve', rationale: R })).body.error.code).toBe('SEGREGATION_OF_DUTIES');
    await reassign(t.id, USER.fserra);
    const a = await call(app, 'POST', `/tasks/${t.id}/decision`, USER.fserra, { action: 'approve', rationale: R });
    expect(a.status).toBe(409);
    expect(a.body.error.details.unmet.map((u: any) => u.key)).toContain('non_waivable_present');
    const unnamed = await call(app, 'POST', `/tasks/${t.id}/decision`, USER.fserra, { action: 'approve_with_conditions', rationale: R, conditions: ['Penale più alta'] });
    expect(unnamed.status).toBe(400);
    expect(unnamed.body.error.code).toBe('NON_WAIVABLE_NOT_NAMED');
    const ok = await call(app, 'POST', `/tasks/${t.id}/decision`, USER.fserra, { action: 'approve_with_conditions', rationale: R, conditions: ['Rinuncia motivata al livello sulla qualità degli esiti per 6 mesi', 'Verifica del fornitore per Forecast entro 60 giorni'] });
    expect(ok.status).toBe(200);
    expect(ok.body.waivedConditions.map((w: any) => w.key)).toContain('non_waivable_present');
    expect((await call(app, 'GET', `/contracts/${c.id}`, USER.fserra)).body.status).toBe('renewed');
  });
});

describe('contratto 0.9.2: richieste del frontend (aggiunte compatibili)', () => {
  it('permessi sulla contestazione con le regole del server; tetto delle proroghe nel piano', async () => {
    const d = (await call(app, 'GET', `/vendor-disputes/${ids.altavelaDispute}`, USER.chiara)).body;
    // inviata, risposta registrata, rinuncia approvata, piano aperto
    expect(d.permissions).toMatchObject({ canEdit: false, canSend: false, canReadLetter: true, canRecordReply: false, canDecidePenalty: false, penaltyOptions: [], canOpenPlan: false, canEditPlan: true, canExtendPlan: true });
    expect(d.plan.maxDueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(d.plan.maxDueDate > d.plan.finalDueDate).toBe(true);
    const f = (await call(app, 'GET', `/vendor-disputes/${ids.altavelaDispute}`, USER.fserra)).body.permissions;
    expect(f).toMatchObject({ canEdit: false, canSend: false, canExtendPlan: false, canEditPlan: false, canDecidePenalty: false });
    expect((await call(app, 'GET', `/vendor-disputes/${ids.altavelaDispute}`, USER.roberto)).body.permissions.canReadLetter).toBe(false);
    // la stessa regola del server: «non prevista» non è tra le opzioni quando la penale è chiesta
    const v = (await call(app, 'POST', '/vendors', USER.chiara, { name: 'Fornitore permessi', country: 'IT', kind: 'saas_vendor', relationshipOwnerId: USER.chiara })).body;
    await call(app, 'POST', `/vendors/${v.id}/systems`, USER.chiara, { systemId: SYSTEM.forecastVendite, role: 'solution_provider', solutionName: 'P', solutionVersion: '1', rationale: R });
    const c = (await call(app, 'POST', '/contracts', USER.chiara, { vendorId: v.id, title: 'Contratto permessi', startDate: '2026-01-01', endDate: '2028-12-31', autoRenew: false })).body;
    const sla = (await call(app, 'POST', `/contracts/${c.id}/slas`, USER.chiara, { family: 'technical', metric: 'Disponibilità', definition: 'd', threshold: { value: 99, unit: '%', direction: 'min' }, method: 'sonda', sourceType: 'own', window: 'month', exclusions: [], consequence: 'credito', contestDeadlineDays: 20 })).body;
    const m = (await call(app, 'POST', `/slas/${sla.sla.id}/measurements`, USER.chiara, { period: '2026-11', ownValue: 97, measuredAt: '2026-11-30T00:10:00+01:00', sourceNote: 'sonda' })).body;
    const draft = (await call(app, 'GET', `/vendor-disputes/${m.disputeDraftId}`, USER.chiara)).body.permissions;
    expect(draft).toMatchObject({ canEdit: true, canSend: true, canRecordReply: false, canDecidePenalty: false, canOpenPlan: false, canEditPlan: false });
    expect((await call(app, 'GET', `/vendor-disputes/${m.disputeDraftId}`, USER.paolo)).body.permissions).toMatchObject({ canEdit: false, canSend: false });
  });

  it('attività dei fornitori: vendorId valorizzato e contesto leggibile (niente «Contestazione ·»)', async () => {
    for (const u of [USER.chiara, USER.fserra]) {
      const list = (await call(app, 'GET', '/tasks', u)).body as any[];
      const vendorTasks = list.filter((t) => t.vendorAssessmentId || t.vendorDisputeId || t.contractId);
      expect(vendorTasks.length).toBeGreaterThan(0);
      for (const t of vendorTasks) {
        expect(t.vendorId, JSON.stringify(t)).toEqual(expect.any(String));
        expect(t.context).not.toMatch(/·\s*$/);
      }
    }
    const fserra = (await call(app, 'GET', '/tasks', USER.fserra)).body as any[];
    const outcome = fserra.find((t) => t.id === ids.outcomeTask);
    expect(outcome).toMatchObject({ vendorId: ids.altavela, vendorDisputeId: ids.altavelaDispute });
    // giro 19 (T-211): niente codice nel contesto generato (il codice della contestazione è nel suo campo)
    expect(outcome.context).toBe('Contestazione · Altavela AI');
    const chiara = (await call(app, 'GET', '/tasks', USER.chiara)).body as any[];
    const dossier = chiara.find((t) => t.contractId === ids.altavelaContract);
    expect(dossier.vendorId).toBe(ids.altavela);
    expect(dossier.context).toMatch(/^Rinnovo · Altavela AI · /);
    expect((await call(app, 'GET', `/tasks/${dossier.id}`, USER.chiara)).body.vendorId).toBe(ids.altavela);
  });

  it('fascicolo del rinnovo: stato del percorso, passo corrente, prossimo passo; open_renewal con taskId', async () => {
    const dossierTask = (await openTask(`subject_id = $1 and step_key = 'dossier'`, [ids.altavelaContract]))!;
    const r = (await call(app, 'GET', `/contracts/${ids.altavelaContract}/renewal`, USER.chiara)).body;
    expect(r).toMatchObject({ workflowStatus: 'active', currentStep: { key: 'dossier' }, editable: true });
    expect(r.workflow.steps.length).toBeGreaterThan(1);
    expect(r.nextStep.heading).toBe('Tocca a te: fascicolo del rinnovo');
    expect(r.nextStep.primaryAction).toMatchObject({ kind: 'complete_task', taskId: dossierTask.id });
    const f = (await call(app, 'GET', `/contracts/${ids.altavelaContract}/renewal`, USER.fserra)).body;
    expect(f.editable).toBe(true); // CAIO: può preparare il fascicolo
    expect(f.nextStep.heading).toBe('In attesa di Chiara Bassi');
    expect((await call(app, 'GET', `/contracts/${ids.altavelaContract}/renewal`, USER.paolo)).body.editable).toBe(false);
    const m = (await call(app, 'GET', `/vendors/${ids.altavela}`, USER.chiara)).body;
    expect(m.nextStep.primaryAction).toMatchObject({ kind: 'open_renewal', contractId: ids.altavelaContract, taskId: dossierTask.id });
  });

  it('stato esplicito della verifica (mai fatta, in corso, decisa, scaduta); nascosto sugli impieghi altrui; «tocca a me»', async () => {
    const v = (await call(app, 'POST', '/vendors', USER.chiara, { name: 'Fornitore stati', country: 'IT', kind: 'saas_vendor', relationshipOwnerId: USER.chiara })).body;
    ids.stateVendor = v.id;
    await call(app, 'POST', `/vendors/${v.id}/systems`, USER.chiara, { systemId: SYSTEM.analisiDocumenti, role: 'solution_provider', solutionName: 'A', solutionVersion: '1', rationale: R });
    await call(app, 'POST', `/vendors/${v.id}/systems`, USER.chiara, { systemId: SYSTEM.forecastVendite, role: 'solution_provider', solutionName: 'F', solutionVersion: '1', rationale: R });
    let det = (await call(app, 'GET', `/vendors/${v.id}`, USER.chiara)).body;
    expect(det.systems.map((s: any) => s.assessmentState)).toEqual(['not_started', 'not_started']);
    const a = await call(app, 'POST', '/vendor-assessments', USER.chiara, { vendorId: v.id, systemId: SYSTEM.analisiDocumenti, phase: 'initial' });
    expect(a.status).toBe(201);
    ids.stateAssessment = a.body.assessment.id;
    det = (await call(app, 'GET', `/vendors/${v.id}`, USER.chiara)).body;
    const an = det.systems.find((s: any) => s.systemId === SYSTEM.analisiDocumenti);
    expect(an).toMatchObject({ assessmentState: 'in_progress', assessmentStateLabel: 'In corso', assessmentLabel: 'In corso' });
    // il responsabile di Forecast (Sara) non vede lo stato della verifica di Analisi Documenti (T-148)
    const sara = (await call(app, 'GET', `/vendors/${v.id}`, USER.sara)).body;
    expect(sara.systems.find((s: any) => s.systemId === SYSTEM.analisiDocumenti)).toMatchObject({ assessmentState: null, assessmentStateLabel: null, assessmentLabel: 'Da fare' });
    expect(sara.systems.find((s: any) => s.systemId === SYSTEM.forecastVendite).assessmentState).toBe('not_started');
    const marco = (await call(app, 'GET', '/vendors', USER.marco)).body.find((x: any) => x.id === v.id);
    expect(marco.servedSystems.find((s: any) => s.systemId === SYSTEM.analisiDocumenti).assessmentState).toBe('in_progress');
    expect(marco.servedSystems.find((s: any) => s.systemId === SYSTEM.forecastVendite).assessmentState).toBeNull();
    // HR Tech: decisa e valida per Risposte HR; scheda dell'impiego con lo stesso stato
    const h = (await call(app, 'GET', `/vendors/${ids.hrtech}`, USER.chiara)).body;
    expect(h.systems.find((s: any) => s.systemName === 'Risposte HR ai dipendenti')).toMatchObject({ assessmentState: 'decided', assessmentLabel: 'Adeguata' });
    const block = (await call(app, 'GET', `/systems/${SYSTEM.analisiDocumenti}`, USER.fserra)).body.vendors.find((x: any) => x.vendorId === v.id);
    expect(block).toMatchObject({ assessmentOutcome: null, assessmentState: 'in_progress', assessmentId: ids.stateAssessment });
    // scaduta: decisa con validità passata
    await sql(`update vendor_assessments set status = 'decided', outcome = 'fit', valid_until = '2026-01-31', decided_at = now() where id = $1`, [ids.stateAssessment]);
    const after = (await call(app, 'GET', `/vendors/${v.id}`, USER.chiara)).body.systems.find((s: any) => s.systemId === SYSTEM.analisiDocumenti);
    expect(after).toMatchObject({ assessmentState: 'expired', assessmentLabel: 'Scaduta' });
    // «tocca a me»: Chiara ha attività sui fornitori, l'auditor no
    const cl = (await call(app, 'GET', '/vendors', USER.chiara)).body as any[];
    expect(cl.find((x) => x.id === ids.altavela)).toMatchObject({ myTurn: true });
    expect(cl.find((x) => x.id === ids.altavela).myOpenTasks).toBeGreaterThan(0);
    const el = (await call(app, 'GET', '/vendors', USER.elena)).body as any[];
    expect(el.every((x) => x.myTurn === false && x.nextStep.isMine === false)).toBe(true);
  });

  it('allegati alla segnalazione: documenti dello stesso fornitore; elenco dei documenti con la visibilità del fornitore', async () => {
    const doc = await upload(`/vendors/${ids.altavela}/documents`, USER.paolo, { title: 'Schermata dell’errore', kind: 'document', provenance: 'own', purpose: 'event' });
    expect(doc.status).toBe(201);
    const base = { vendorId: ids.altavela, systemId: SYSTEM.smartHub, occurredAt: '2026-11-29T09:00:00+01:00', what: 'Errore 500 per mezz’ora.', personalDataInvolved: 'no', changeWithoutNotice: false };
    const other = await upload(`/vendors/${ids.test}/documents`, USER.chiara, { title: 'Documento di un altro fornitore', kind: 'document', provenance: 'vendor' });
    const bad = await call(app, 'POST', '/vendor-events', USER.paolo, { ...base, documentIds: [other.body.documentId] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.field).toBe('documentIds');
    expect((await call(app, 'POST', '/vendor-events', USER.paolo, { ...base, documentIds: ['00000000-0000-4000-8000-000000000999'] })).status).toBe(400);
    const ok = await call(app, 'POST', '/vendor-events', USER.paolo, { ...base, documentIds: [doc.body.documentId] });
    expect(ok.status).toBe(201);
    expect(ok.body.event.documentIds).toEqual([doc.body.documentId]);
    const ev = (await call(app, 'GET', `/vendors/${ids.altavela}`, USER.chiara)).body.events.find((e: any) => e.id === ok.body.event.id);
    expect(ev.documents).toEqual([expect.objectContaining({ id: doc.body.documentId, title: 'Schermata dell’errore' })]);
    // elenco dei documenti
    const list = await call(app, 'GET', `/vendors/${ids.altavela}/documents`, USER.chiara);
    expect(list.status).toBe(200);
    expect(list.body.map((d: any) => d.id)).toContain(doc.body.documentId);
    expect(list.body[0]).toMatchObject({ id: expect.any(String), title: expect.any(String), sha256: expect.stringMatching(/^[0-9a-f]{64}$/), uploadedByName: expect.any(String) });
    const ev2 = (await call(app, 'GET', `/vendors/${ids.altavela}/documents?purpose=event`, USER.chiara)).body;
    expect(ev2.every((d: any) => d.purpose === 'event')).toBe(true);
    expect((await call(app, 'GET', `/vendors/${ids.altavela}/documents?purpose=x`, USER.chiara)).status).toBe(400);
    expect((await call(app, 'GET', `/vendors/${ids.altavela}/documents`, USER.roberto)).status).toBe(403);
    expect((await call(app, 'GET', `/vendors/${ids.altavela}/documents`, USER.davide)).status).toBe(404);
    expect((await call(app, 'GET', `/vendors/${ids.altavela}/documents`, USER.marco)).status).toBe(404);
    // il responsabile di un impiego non vede i documenti della verifica di un impiego altrui
    const ad = await upload(`/vendor-assessments/${ids.stateAssessment}/documents`, USER.chiara, { title: 'Questionario di Analisi Documenti', kind: 'document', provenance: 'vendor' });
    expect(ad.status).toBe(201);
    expect((await call(app, 'GET', `/vendors/${ids.stateVendor}/documents`, USER.sara)).body.map((d: any) => d.id)).not.toContain(ad.body.documentId);
    expect((await call(app, 'GET', `/vendors/${ids.stateVendor}/documents`, USER.marco)).body.map((d: any) => d.id)).toContain(ad.body.documentId);
  });

  it('storia del fornitore dal registro: paginata; il board vede la sintesi; il responsabile solo i propri impieghi', async () => {
    const h = await call(app, 'GET', `/vendors/${ids.altavela}/history?limit=100`, USER.chiara);
    expect(h.status).toBe(200);
    const actions = h.body.items.map((i: any) => i.action);
    expect(actions).toEqual(expect.arrayContaining(['vendor.dispute_sent', 'vendor.plan_opened', 'vendor.document_uploaded']));
    const seqs = h.body.items.map((i: any) => i.seq);
    expect([...seqs].sort((a: number, b: number) => b - a)).toEqual(seqs);
    const p1 = (await call(app, 'GET', `/vendors/${ids.altavela}/history?limit=2`, USER.chiara)).body;
    expect(p1.items).toHaveLength(2);
    expect(p1.nextBefore).toEqual(expect.any(Number));
    const p2 = (await call(app, 'GET', `/vendors/${ids.altavela}/history?limit=2&before=${p1.nextBefore}`, USER.chiara)).body;
    expect(p2.items[0].seq).toBeLessThan(p1.nextBefore);
    // nessun evento di altri fornitori
    const testIds = new Set([ids.test, ids.testDispute].filter(Boolean));
    expect(h.body.items.some((i: any) => testIds.has(i.entityId))).toBe(false);
    const board = (await call(app, 'GET', `/vendors/${ids.altavela}/history?limit=100`, USER.roberto)).body.items;
    expect(board.length).toBeGreaterThan(0);
    expect(board.every((i: any) => i.rationale === null && i.before === null && i.after === null)).toBe(true);
    expect((await call(app, 'GET', `/vendors/${ids.altavela}/history`, USER.davide)).status).toBe(404);
    expect((await call(app, 'GET', `/vendors/${ids.altavela}/history?limit=0`, USER.chiara)).status).toBe(400);
    const sara = (await call(app, 'GET', `/vendors/${ids.stateVendor}/history?limit=100`, USER.sara)).body.items;
    expect(sara.length).toBeGreaterThan(0);
    expect(sara.every((i: any) => i.systemId === SYSTEM.forecastVendite)).toBe(true);
    const marco = (await call(app, 'GET', `/vendors/${ids.stateVendor}/history?limit=100`, USER.marco)).body.items;
    expect(marco.some((i: any) => i.entityId === ids.stateAssessment || i.systemId === SYSTEM.analisiDocumenti)).toBe(true);
  });

  it('testi: niente «entro il termine entro il…»; 404 con la concordanza giusta', async () => {
    const { withDue } = await import('../src/vendors/view.js');
    expect(withDue('Inviare la contestazione al fornitore entro il termine', '2026-12-15')).toBe('Inviare la contestazione al fornitore entro il 15 dicembre');
    expect(withDue('Preparare il fascicolo', '2026-12-30')).toBe('Preparare il fascicolo entro il 30 dicembre');
    const missing = '00000000-0000-4000-8000-000000000999';
    expect((await call(app, 'GET', `/vendors/${missing}`, USER.chiara)).body.error.message).toBe('Fornitore non trovato');
    expect((await call(app, 'GET', `/contracts/${missing}`, USER.chiara)).body.error.message).toBe('Contratto non trovato');
    expect((await call(app, 'GET', `/vendor-assessments/${missing}`, USER.chiara)).body.error.message).toBe('Verifica non trovata');
    expect((await call(app, 'GET', `/vendor-disputes/${missing}`, USER.chiara)).body.error.message).toBe('Contestazione non trovata');
  });
});

describe('DPA: una prova, più usi (A25)', () => {
  it('A25: il DPA diventa prova `submitted` del controllo GDPR-28; chi l’ha caricata non può approvarla', async () => {
    expect((await call(app, 'POST', `/contracts/${ids.altavelaContract}/dpa/use-as-evidence`, USER.fserra, { systemIds: [SYSTEM.forecastVendite] })).status).toBe(400);
    const r = await call(app, 'POST', `/contracts/${ids.altavelaContract}/dpa/use-as-evidence`, USER.fserra, { systemIds: [SYSTEM.smartHub] });
    expect(r.status).toBe(201);
    const evId = r.body.evidenceIds[0];
    const ev = (await call(app, 'GET', `/evidence/${evId}`, USER.laura)).body;
    expect(ev.status).toBe('submitted');
    expect(ev.uploadedBy).toBe(USER.fserra);
    const self = await call(app, 'POST', `/evidence/${evId}/review`, USER.fserra, { outcome: 'approved', rationale: R });
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    expect((await call(app, 'POST', `/evidence/${evId}/review`, USER.laura, { outcome: 'approved', rationale: R })).status).toBe(200);
  });
});

describe('presidio spento (A26)', () => {
  it('A26: con `vendors` spento le rotte rispondono 409 MODULE_INACTIVE; GDPR-28 resta nella catena dell’impiego', async () => {
    await sql(`update tenant_modules set active = false where tenant_id = $1 and module = 'vendors'`, [TENANT.alfa]);
    try {
      const r = await call(app, 'GET', '/vendors', USER.chiara);
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('MODULE_INACTIVE');
      expect((await call(app, 'POST', '/vendors', USER.chiara, { name: 'X', kind: 'other', relationshipOwnerId: USER.chiara })).body.error.code).toBe('MODULE_INACTIVE');
      const s = (await call(app, 'GET', `/systems/${SYSTEM.smartHub}`, USER.fserra)).body;
      expect(s.vendors).toBeNull();
      expect(JSON.stringify(s)).toMatch(/GDPR/);
      expect((await call(app, 'GET', '/dashboard', USER.fserra)).body.vendors).toBeNull();
    } finally {
      await sql(`update tenant_modules set active = true where tenant_id = $1 and module = 'vendors'`, [TENANT.alfa]);
    }
    const s = (await call(app, 'GET', `/systems/${SYSTEM.smartHub}`, USER.fserra)).body;
    expect(s.vendors.map((v: any) => v.name)).toContain('Altavela AI');
    const dash = (await call(app, 'GET', '/dashboard', USER.fserra)).body.vendors;
    expect(dash).toMatchObject({ total: expect.any(Number), renewalsDue: expect.any(Number), breachesToContest: expect.any(Number), assessmentsMissing: expect.any(Number) });
  });
});

describe('sicurezza (S1–S7)', () => {
  it('S1: oggetti di Beta da Alfa → 404 identico; nessun canarino negli elenchi di Alfa', async () => {
    await sql(`insert into tenant_modules (tenant_id, module, active, changed_at) values ($1, 'vendors', true, now()) on conflict (tenant_id, module) do update set active = true`, [TENANT.beta]);
    const beta = (await call(app, 'GET', '/vendors', USER.irene)).body;
    expect(beta.map((v: any) => v.name)).toEqual(['Altavela AI']);
    ids.betaVendor = beta[0].id;
    const bd = (await call(app, 'GET', `/vendors/${ids.betaVendor}`, USER.irene)).body;
    ids.betaContract = bd.contracts[0].id;
    ids.betaSla = bd.slas.technical[0].id;
    const m = await call(app, 'POST', `/slas/${ids.betaSla}/measurements`, USER.irene, { period: '2026-10', ownValue: 95, measuredAt: '2026-11-02T10:00:00+01:00', sourceNote: 'sonda' });
    expect(m.status).toBe(201);
    ids.betaDispute = m.body.disputeDraftId;
    ids.betaMeasurement = m.body.measurement.id;
    const bdoc = await upload(`/vendors/${ids.betaVendor}/documents`, USER.irene, { title: 'Documento Beta', provenance: 'own' });
    ids.betaDoc = bdoc.body.documentId;
    const missing = await call(app, 'GET', `/vendors/0b0b0b0b-0000-4000-8000-000000000000`, USER.fserra);
    for (const [method, url, body] of [
      ['GET', `/vendors/${ids.betaVendor}`],
      ['PATCH', `/vendors/${ids.betaVendor}`, { note: 'x' }],
      ['GET', `/contracts/${ids.betaContract}`],
      ['GET', `/contracts/${ids.betaContract}/renewal`],
      ['PATCH', `/slas/${ids.betaSla}`, { metric: 'x' }],
      ['POST', `/slas/${ids.betaSla}/measurements`, { period: '2026-11', ownValue: 1, measuredAt: isoNow(), sourceNote: 'x' }],
      ['GET', `/vendor-disputes/${ids.betaDispute}`],
      ['GET', `/vendor-disputes/${ids.betaDispute}/letter`],
      ['GET', `/vendor-documents/${ids.betaDoc}/file`],
    ] as const) {
      const r = await call(app, method as any, url, USER.fserra, body);
      expect(r.status, `${method} ${url}`).toBe(404);
      expect(r.body.error.code).toBe(missing.body.error.code);
    }
    const lists = JSON.stringify([(await call(app, 'GET', '/vendors', USER.fserra)).body, (await call(app, 'GET', '/vendors/suggestions', USER.fserra)).body, (await call(app, 'GET', '/dashboard', USER.fserra)).body, (await call(app, 'GET', '/tasks', USER.chiara)).body]);
    expect(lists).not.toMatch(/CANARY-BETA-91d2/);
  });
  it('S2: identificativi di un altro tenant nel corpo → 400', async () => {
    const cases: [string, string, unknown][] = [
      ['POST', '/contracts', { vendorId: ids.betaVendor, title: 'x', startDate: '2026-01-01', endDate: '2027-01-01', autoRenew: false }],
      ['POST', `/vendors/${ids.altavela}/systems`, { systemId: SYSTEM.betaChatbot, role: 'integrator', solutionName: 'x', solutionVersion: '1', rationale: R }],
      ['POST', '/vendor-assessments', { vendorId: ids.altavela, systemId: SYSTEM.betaChatbot, phase: 'new_use' }],
      ['POST', '/vendor-events', { vendorId: ids.betaVendor, occurredAt: isoNow(), what: 'problema', changeWithoutNotice: false }],
      ['PUT', `/contracts/${ids.altavelaContract}/dpa`, { signedAt: '2026-03-03', documentId: ids.betaDoc, art28Items: { a: 'yes', b: 'yes', c: 'yes', d: 'yes', e: 'yes', f: 'yes', g: 'yes', h: 'yes' }, noTrainingOnOurData: 'yes' }],
    ];
    for (const [m, url, body] of cases) {
      const r = await call(app, m as any, url, m === 'POST' && url === '/vendor-events' ? USER.paolo : USER.chiara, body);
      expect(r.status, `${m} ${url}`).toBe(400);
    }
    const d = await call(app, 'POST', '/vendor-disputes', USER.chiara, { vendorId: ids.altavela, contractId: ids.betaContract, slaMeasurementId: ids.betaMeasurement });
    expect(d.status).toBe(400);
  });
  it('S3: HR, Auditor e board non creano fornitori, non contestano, non registrano misure', async () => {
    for (const u of [USER.davide, USER.elena, USER.roberto]) {
      expect((await call(app, 'POST', '/vendors', u, { name: 'Z', kind: 'other', relationshipOwnerId: USER.chiara })).status).toBe(403);
      expect((await call(app, 'POST', '/vendor-disputes', u, { vendorId: ids.altavela, contractId: ids.altavelaContract, slaMeasurementId: ids.betaMeasurement })).status).toBe(403);
      expect((await call(app, 'POST', `/slas/${ids.availSla}/measurements`, u, { period: '2026-12', ownValue: 99.9, measuredAt: isoNow(), sourceNote: 'x' })).status).toBe(403);
      expect((await call(app, 'POST', `/vendor-disputes/${ids.testDispute}/reply`, u, { receivedAt: isoNow(), summary: 'risposta' })).status).toBe(u === USER.davide ? 404 : 403);
    }
    expect((await call(app, 'GET', '/vendors', USER.davide)).status).toBe(403);
    // il responsabile di un impiego vede solo i fornitori dei suoi impieghi
    const giulia = (await call(app, 'GET', '/vendors', USER.giulia)).body.map((v: any) => v.name);
    expect(giulia).toContain('HR Tech S.r.l.');
    expect(giulia).not.toContain('Altavela AI');
    expect((await call(app, 'GET', `/vendors/${ids.altavela}`, USER.giulia)).status).toBe(404);
  });
  it('S4: CSV con celle =CMD(...): importate come testo, neutralizzate nell’esportazione; righe sbagliate scartate', async () => {
    const csv = `slaId,period,vendorValue,ownValue,measuredAt,sourceNote\n${ids.testSla},2026-07,99.9,99.8,2026-07-31T17:00:00+02:00,"=CMD(""calc"")"\n${ids.testSla},luglio,99,99,2026-07-31T17:00:00+02:00,x\n${ids.betaSla},2026-07,99,99,2026-07-31T17:00:00+02:00,x\n`;
    const mp = multipart({}, { name: 'misure.csv', content: Buffer.from(csv), type: 'text/csv' });
    const res = await app.inject({ method: 'POST', url: '/api/v1/slas/measurements/import', headers: { 'x-demo-user': USER.paolo, 'content-type': mp.contentType }, payload: mp.payload });
    const body = JSON.parse(res.body);
    expect(res.statusCode).toBe(200);
    expect(body.imported).toBe(1);
    expect(body.rejected.map((x: any) => x.line)).toEqual([3, 4]);
    const [row] = await sql(`select source_note from vendor_sla_measurements where sla_id = $1 and period = '2026-07'`, [ids.testSla]);
    expect(row.source_note).toBe('=CMD("calc")');
    const exp = await app.inject({ method: 'GET', url: `/api/v1/slas/${ids.testSla}/measurements.csv`, headers: { 'x-demo-user': USER.chiara } });
    expect(exp.statusCode).toBe(200);
    expect(exp.body).toContain(`"'=CMD(""calc"")"`);
    expect(exp.body).not.toMatch(/,=CMD/);
  });
  it('S6: documenti dei fornitori con le stesse regole di upload delle evidenze', async () => {
    const exe = await upload(`/vendors/${ids.altavela}/documents`, USER.chiara, { title: 'Programma' }, Buffer.from('MZ\x90\x00\x03\x00\x00\x00'), 'setup.exe');
    expect(exe.status).toBe(415);
    const big = await upload(`/vendors/${ids.altavela}/documents`, USER.chiara, { title: 'Troppo grande' }, Buffer.alloc(300 * 1024, 65), 'grande.txt');
    expect(big.status).toBe(413);
    const ok = await upload(`/vendors/${ids.altavela}/documents`, USER.chiara, { title: 'Allegato tecnico' }, Buffer.from('testo\n'), 'allegato.txt');
    expect(ok.status).toBe(201);
    const f = await app.inject({ method: 'GET', url: `/api/v1/vendor-documents/${ok.body.documentId}/file`, headers: { 'x-demo-user': USER.chiara } });
    expect(f.headers['x-document-sha256']).toBe(ok.body.sha256);
    expect((await app.inject({ method: 'GET', url: `/api/v1/vendor-documents/${ok.body.documentId}/file`, headers: { 'x-demo-user': USER.roberto } })).statusCode).toBe(403);
  });
  it('S7: decisioni, invii, rinunce e proroghe lasciano un evento con motivazione', async () => {
    const rows = await sql(
      `select action, rationale from audit_events where tenant_id = $1 and action in ('decision.recorded','vendor.penalty_waiver_requested','vendor.penalty_waived','vendor.plan_extended','vendor.plan_extension_refused','vendor.plan_opened','vendor.dispute_sent','vendor.dispute_sent_late')`,
      [TENANT.alfa],
    );
    const by = (a: string) => rows.filter((r: any) => r.action === a);
    for (const a of ['vendor.penalty_waiver_requested', 'vendor.penalty_waived', 'vendor.plan_extended', 'vendor.plan_extension_refused']) {
      expect(by(a).length, a).toBeGreaterThan(0);
      expect(by(a).every((r: any) => (r.rationale ?? '').length >= 10), a).toBe(true);
    }
    expect(by('vendor.dispute_sent').length + by('vendor.dispute_sent_late').length).toBeGreaterThanOrEqual(2);
    expect(by('decision.recorded').every((r: any) => (r.rationale ?? '').length >= 10)).toBe(true);
    // il registro resta in sola aggiunta anche per i documenti dei fornitori
    await expect(sql(`update vendor_documents set title = 'x' where tenant_id = $1`, [TENANT.alfa])).rejects.toThrow(/sola aggiunta/);
  });
  it('RLS: le tabelle dei fornitori hanno Row-Level Security forzata', async () => {
    const { VENDOR_TENANT_TABLES } = await import('../src/db/schema-vendors.js');
    for (const t of VENDOR_TENANT_TABLES) {
      const [r] = await sql(`select relrowsecurity, relforcerowsecurity from pg_class where relname = $1`, [t]);
      expect(r, t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    }
  });
});

describe('orologio delle scadenze', () => {
  it('avvia il rinnovo dei contratti con la data di preparazione passata, una sola volta', async () => {
    const { runDeadlineJob } = await import('../src/jobs/deadlines.js');
    const { createDb } = await import('../src/db/client.js');
    const { TEST_DB } = await import('./helpers.js');
    const { db, pool } = createDb(TEST_DB);
    try {
      // contratto registrato quando la preparazione era futura: simulato togliendo il percorso già avviato
      const [c] = await sql(`select id from vendor_contracts where title = 'Contratto A2'`);
      await sql(`update tasks set status = 'cancelled' where subject_id = $1 and status = 'open'`, [c.id]);
      await sql(`update workflow_instances set status = 'cancelled' where subject_id = $1`, [c.id]);
      await sql(`update vendor_contracts set renewal_workflow_id = null where id = $1`, [c.id]);
      await runDeadlineJob(db, { tenantId: TENANT.alfa });
      await runDeadlineJob(db, { tenantId: TENANT.alfa });
      const insts = await sql(`select count(*)::int as n from workflow_instances where subject_id = $1 and status = 'active'`, [c.id]);
      expect(insts[0].n).toBe(1);
    } finally {
      await pool.end();
    }
  });
});
