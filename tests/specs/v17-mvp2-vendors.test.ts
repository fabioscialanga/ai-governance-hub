/**
 * Fase 17 — MVP 2, tappa 2: presidio Fornitori (contratto 0.9.0, sezione AF; `docs/analisi/09-mvp2/03-fornitori.md`
 * §5 e §9.2). Ambiente dedicato (AGH_ALLOW_DESTRUCTIVE=1). Ogni test crea i propri fornitori, contratti e contestazioni.
 * I titoli [DIFETTO T-1xx] falliscono finché il difetto non è corretto; gli altri verificano ciò che regge.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import { TEST_PREFIX } from '../src/config.js';
import { errorCode } from '../src/http.js';
import { minimalPdf } from '../src/files.js';
import { needSeed, setModuleConfirmed, moduleStates, TENANT } from '../src/v2.js';
import {
  addDays,
  api,
  asList,
  breachScenario,
  contract,
  d,
  disputeAtRemedy,
  doc,
  ensureVendorsActive,
  fillDispute,
  isoPast,
  link,
  measure,
  must,
  newVendor,
  openPlan,
  relevantQuestionKeys,
  serverDay,
  serverNowIso,
  sla,
  SYS,
  todo,
  U,
  uniq,
  uploadDoc,
} from '../src/v17.js';

const B_CAIO = U.anna;

beforeAll(async () => {
  if (process.env.AGH_ALLOW_DESTRUCTIVE !== '1') return;
  await ensureVendorsActive(U.fserra);
}, 120_000);

async function betaFixtures() {
  // Beta non attiva il presidio nel seed: lo attiviamo (contratto AF.12)
  const s = await moduleStates(B_CAIO);
  if (!s.vendors) await setModuleConfirmed(B_CAIO, 'vendors', true);
  const list = must(await api('GET', '/vendors', { user: B_CAIO }), 200, 'elenco Beta').body as any[];
  const v = list.find((x) => x.name === 'Altavela AI');
  const c = must(await api('POST', '/contracts', { user: B_CAIO, json: { vendorId: v.id, title: 'Contratto Beta (suite)', startDate: '2026-01-01', endDate: '2028-12-31', autoRenew: false } }), 201, 'contratto Beta').body;
  const docId = must(await uploadDoc(v.id, B_CAIO, { provenance: 'own', kind: 'own_measurement' }), 201, 'documento Beta').body.documentId;
  const s2 = must(
    await api('POST', `/contracts/${c.id}/slas`, { user: B_CAIO, json: { family: 'technical', metric: 'Disponibilità Beta', sourceType: 'own' } }),
    201,
    'livello Beta',
  ).body.sla;
  return { vendorId: v.id as string, contractId: c.id as string, docId: docId as string, slaId: s2.id as string, systemId: SYS.betaChatbot };
}

/** Porta una verifica al passo «Decisione»: `instructor` risponde, indica la verificabilità e fa la prova; Chiara (assessore) invia. */
async function assessmentToDecision(vendorId: string, systemId: string, instructor: string): Promise<{ id: string; decisionTaskId: string | undefined }> {
  const a = must(await api('POST', '/vendor-assessments', { user: U.chiara, json: { vendorId, systemId, phase: 'initial' } }), 201, 'verifica').body;
  const id = a.assessment.id as string;
  const keys = await relevantQuestionKeys(id);
  must(await api('PUT', `/vendor-assessments/${id}/answers`, { user: instructor, json: keys.map((k) => ({ questionKey: k, answer: 'yes' })) }), 200, 'risposte');
  must(await api('PATCH', `/vendor-assessments/${id}`, { user: instructor, json: { verifiabilityLevel: 'direct' } }), 200, 'verificabilità');
  const det = (await api('GET', `/vendor-assessments/${id}`, { user: instructor })).body;
  if (det.ownTestRequired) {
    must(await api('PUT', `/vendor-assessments/${id}/own-test/criteria`, { user: instructor, json: { criteria: [{ metric: 'Accuratezza', numerator: 'corretti', denominator: 'casi', segment: 'tutti', threshold: { value: 0.9, direction: 'min' } }] } }), 200, 'criteri');
    must(await api('POST', `/vendor-assessments/${id}/own-test/criteria/freeze`, { user: instructor, json: {} }), 200, 'blocco');
    const docId = must(await uploadDoc(vendorId, instructor, { path: `/vendor-assessments/${id}/documents`, kind: 'test_report', provenance: 'own' }), 201, 'documento').body.documentId;
    must(await api('POST', `/vendor-assessments/${id}/own-test/results`, { user: instructor, json: { versionTested: '1.0', documentId: docId, results: [{ criterion: 'c1', value: 0.95 }] } }), 200, 'risultati');
  }
  const q = (await todo(U.chiara, (t) => t.vendorAssessmentId === id))[0];
  must(await api('POST', `/tasks/${q.id}/complete`, { user: U.chiara, json: {} }), 200, 'invio per i pareri');
  must(await api('POST', `/vendor-assessments/${id}/opinions`, { user: U.paolo, json: { outcome: 'favourable', text: 'Parere di sicurezza favorevole (suite)' } }), 201, 'parere Security');
  const find = async () => (await todo(U.fserra, (t) => t.vendorAssessmentId === id && t.category === 'vendor_assessment_decision'))[0]?.id as string | undefined;
  let dec = await find();
  if (!dec) {
    await api('POST', `/vendor-assessments/${id}/opinions`, { user: U.laura, json: { outcome: 'favourable', text: 'Parere privacy favorevole (suite)' } });
    dec = await find();
  }
  return { id, decisionTaskId: dec };
}

// ================================================================== difetti confermati

describe('[giro 17] difetti del presidio Fornitori', () => {
  test('[DIFETTO T-143] chi gestisce il rapporto evita la rinuncia del CAIO dichiarando la penale «non prevista», anche dopo che il CAIO ha respinto la rinuncia', async ({ skip }) => {
    await needSeed(skip);
    const sc = await disputeAtRemedy({ requests: ['penalty', 'remediation_plan'], penaltyAmount: 5000 });
    // la contestazione chiede la penale (5.000 euro): rinunciarvi spetta al CAIO (SoD-VEN-3)
    const w = must(await api('POST', `/vendor-disputes/${sc.disputeId}/penalty`, { user: U.chiara, json: { decision: 'waived', rationale: 'Proposta di rinuncia: rapporto da preservare' } }), 202, 'rinuncia').body;
    const t = must(await api('GET', `/tasks/${w.taskId}`, { user: U.fserra }), 200, 'attività di rinuncia').body;
    must(await api('POST', `/tasks/${w.taskId}/decision`, { user: t.assigneeId, json: { action: 'reject', rationale: 'Respingo: la penale prevista va applicata' } }), 200, 'il CAIO respinge');
    // ora Procurement «decide di nuovo» la penale: la dichiara non prevista, e il passo si sblocca senza il CAIO
    const r = await api('POST', `/vendor-disputes/${sc.disputeId}/penalty`, { user: U.chiara, json: { decision: 'not_provided', rationale: 'La penale non è prevista dal contratto' } });
    const after = (await api('GET', `/vendor-disputes/${sc.disputeId}`, { user: U.fserra })).body;
    expect(r.status, `${d(r)} — penale finale: ${after.penaltyDecision}/${after.penaltyWaiverStatus}`).toBeGreaterThanOrEqual(400);
  });

  test('[DIFETTO T-143] «non prevista» anche senza passare dal CAIO, con penale chiesta e importo indicato', async ({ skip }) => {
    await needSeed(skip);
    const sc = await disputeAtRemedy({ requests: ['penalty'], penaltyAmount: 12000 });
    const r = await api('POST', `/vendor-disputes/${sc.disputeId}/penalty`, { user: U.chiara, json: { decision: 'not_provided', rationale: 'Dichiaro che la penale non è prevista' } });
    expect(r.status, d(r)).toBeGreaterThanOrEqual(400);
  });

  test('[DIFETTO T-144] una sola proroga sposta il piano al 2099: il termine finale «bloccato» non limita più nulla e l\'orologio non va mai in escalation', async ({ skip }) => {
    await needSeed(skip);
    const sc = await disputeAtRemedy();
    const plan = must(await openPlan(sc.disputeId, { maxExtensions: 2 }), 201, 'piano').body.plan;
    const r = await api('POST', `/remediation-plans/${plan.id}/extensions`, { user: U.chiara, json: { newDueDate: '2099-12-31', rationale: 'Proroga richiesta dal fornitore' } });
    expect(r.status, `${d(r)} — termine finale ${plan.finalDueDate}`).toBe(400);
  });

  test('[DIFETTO T-145] il CAIO istruisce la verifica (risposte, verificabilità, prova) e poi la decide: SoD-VEN-1 guarda solo `assessorId`', async ({ skip }) => {
    await needSeed(skip);
    const v = await newVendor();
    await link(v.id, SYS.forecastVendite);
    // istruisce Franco (CAIO), non l'assessore indicato (Chiara)
    const { decisionTaskId } = await assessmentToDecision(v.id, SYS.forecastVendite, U.fserra);
    if (!decisionTaskId) skip('la decisione non è assegnata al CAIO (fornitore ad alta criticità?)');
    const r = await api('POST', `/tasks/${decisionTaskId}/decision`, { user: U.fserra, json: { action: 'approve', rationale: 'Adeguata: ho verificato io le risposte' } });
    expect(r.status, d(r)).toBe(403);
    expect(errorCode(r)).toBe('SEGREGATION_OF_DUTIES');
  });

  test('[DIFETTO T-146] escalation del piano: il CAIO diventa gestore del rapporto dopo l\'assegnazione e decide lo stesso (segregazione fotografata in `assessedBy`)', async ({ skip }) => {
    await needSeed(skip);
    const sc = await disputeAtRemedy();
    const plan = must(await openPlan(sc.disputeId, { maxExtensions: 0 }), 201, 'piano').body.plan;
    const ex = await api('POST', `/remediation-plans/${plan.id}/extensions`, { user: U.chiara, json: { newDueDate: addDays(await serverDay(), 40), rationale: 'Proroga oltre il massimo (suite)' } });
    expect(errorCode(ex)).toBe('EXTENSIONS_EXHAUSTED');
    const taskId = ex.body.error.details.escalationTaskId;
    const t = must(await api('GET', `/tasks/${taskId}`, { user: U.fserra }), 200, 'escalation').body;
    expect(t.assigneeId).toBe(U.fserra);
    // Franco si nomina gestore del rapporto (ruolo ammesso), poi decide l'escalation che riguarda la sua gestione
    must(await api('PATCH', `/vendors/${sc.vendor.id}`, { user: U.fserra, json: { relationshipOwnerId: U.fserra } }), 200, 'cambio del gestore');
    const r = await api('POST', `/tasks/${taskId}/decision`, { user: U.fserra, json: { action: 'approve', rationale: 'Prosegui il rientro sotto la mia responsabilità' } });
    expect(r.status, d(r)).toBe(403);
  });

  test('[DIFETTO T-146] rinuncia alla penale: stesso schema, il decisore diventa gestore del rapporto e approva la rinuncia', async ({ skip }) => {
    await needSeed(skip);
    const sc = await disputeAtRemedy({ requests: ['penalty'], penaltyAmount: 3000 });
    const w = must(await api('POST', `/vendor-disputes/${sc.disputeId}/penalty`, { user: U.chiara, json: { decision: 'waived', rationale: 'Proposta di rinuncia alla penale (suite)' } }), 202, 'rinuncia').body;
    must(await api('PATCH', `/vendors/${sc.vendor.id}`, { user: U.fserra, json: { relationshipOwnerId: U.fserra } }), 200, 'cambio del gestore');
    const r = await api('POST', `/tasks/${w.taskId}/decision`, { user: U.fserra, json: { action: 'approve', rationale: 'Approvo la rinuncia alla penale' } });
    expect(r.status, d(r)).toBe(403);
  });

  test('[DIFETTO T-147] invio della contestazione retrodatato a prima che la contestazione esistesse: `sentLate` resta falso', async ({ skip }) => {
    await needSeed(skip);
    // misura di settembre con termine di contestazione di 5 giorni: termine già scaduto
    const sc = await breachScenario({ measuredAt: '2026-10-01T09:00:00Z', contestDeadlineDays: 5 });
    must(await fillDispute(sc.disputeId, sc.vendor.id), 200, 'cinque elementi');
    const before = (await api('GET', `/vendor-disputes/${sc.disputeId}`, { user: U.chiara })).body;
    expect(before.contestDeadline).toBe('2026-10-06');
    // la contestazione nasce oggi; Procurement dichiara di averla inviata il 5 ottobre
    const r = must(await api('POST', `/vendor-disputes/${sc.disputeId}/send`, { user: U.chiara, json: { sentAt: '2026-10-05T10:00:00Z', sentChannel: 'PEC' } }), [200, 400], 'invio');
    expect(r.status, `${d(r)} — la contestazione è stata creata il giorno di riferimento, il termine era il 6 ottobre`).toBe(400);
  });

  test('[DIFETTO T-148] il responsabile di un impiego legge il testo dei problemi segnalati su impieghi non suoi, con l\'indicazione dei dati personali', async ({ skip }) => {
    await needSeed(skip);
    const v = await newVendor();
    await link(v.id, SYS.analisiDocumenti); // Marco
    await link(v.id, SYS.forecastVendite); // Sara
    const secret = `${TEST_PREFIX} esposti i dati del cliente Rossi Mario`;
    const body: Record<string, unknown> = { vendorId: v.id, systemId: SYS.analisiDocumenti, occurredAt: await isoPast(2, 8), what: secret, changeWithoutNotice: false, personalDataInvolved: 'yes' };
    let ev = await api('POST', '/vendor-events', { user: U.marco, json: body });
    if (ev.status === 400 && ev.body?.error?.details?.field === 'personalDataInvolved') {
      delete body.personalDataInvolved;
      ev = await api('POST', '/vendor-events', { user: U.marco, json: body });
    }
    must(ev, 201, 'problema su Analisi Documenti');
    // Sara è responsabile solo di Forecast Vendite
    const r = must(await api('GET', `/vendors/${v.id}`, { user: U.sara }), 200, 'scheda letta da Sara').body;
    const leaked = (r.events as any[]).filter((e) => e.systemId === SYS.analisiDocumenti);
    expect(leaked.map((e) => `${e.what} [dati personali: ${e.personalDataInvolved}]`), 'problema di un impiego non di Sara').toEqual([]);
  });

  test('[DIFETTO T-148] l\'esito della verifica di un impiego altrui è nascosto in `assessment` ma visibile in `assessmentLabel`', async ({ skip }) => {
    await needSeed(skip);
    const v = await newVendor();
    await link(v.id, SYS.analisiDocumenti); // Marco
    await link(v.id, SYS.forecastVendite); // Sara
    const { decisionTaskId } = await assessmentToDecision(v.id, SYS.forecastVendite, U.chiara);
    if (!decisionTaskId) skip('decisione non assegnata al CAIO');
    must(await api('POST', `/tasks/${decisionTaskId}/decision`, { user: U.fserra, json: { action: 'reject', rationale: 'Non adeguata per Forecast Vendite (suite)' } }), 200, 'decisione');
    const r = must(await api('GET', `/vendors/${v.id}`, { user: U.marco }), 200, 'scheda letta da Marco').body;
    const other = (r.systems as any[]).find((x) => x.systemId === SYS.forecastVendite);
    expect(other.assessment).toBeNull();
    expect(other.assessmentLabel, 'esito della verifica di un impiego non suo').toBe('Da fare');
  });

  test('[DIFETTO T-149] valori fuori scala: la misura risponde 500 e l\'import CSV restituisce il messaggio grezzo del database', async ({ skip }) => {
    await needSeed(skip);
    const v = await newVendor();
    const c = await contract(v.id);
    const s = await sla(c.id);
    const r = await measure(s.id, '2026-09', 1e12, null);
    expect.soft(r.status, d(r)).toBe(400);
    const form = new FormData();
    form.append('file', new Blob([`slaId,period,vendorValue,ownValue,measuredAt,sourceNote\n${s.id},2026-08,,1e12,${await isoPast(1, 9)},nota\n`], { type: 'text/csv' }), 'misure.csv');
    const im = must(await api('POST', '/slas/measurements/import', { user: U.chiara, form }), 200, 'import').body;
    expect(JSON.stringify(im.rejected), 'motivo dello scarto').not.toMatch(/numeric|overflow|violates|constraint|syntax|failed query|insert into|params/i);
  });

  test('[DIFETTO T-150] i risultati della prova su nostri casi si riscrivono dopo l\'invio per i pareri (anche dal responsabile dell\'impiego)', async ({ skip }) => {
    await needSeed(skip);
    const v = await newVendor();
    await link(v.id, SYS.forecastVendite);
    const a = must(await api('POST', '/vendor-assessments', { user: U.chiara, json: { vendorId: v.id, systemId: SYS.forecastVendite, phase: 'initial' } }), 201, 'verifica').body;
    const id = a.assessment.id as string;
    const keys = await relevantQuestionKeys(id);
    must(await api('PUT', `/vendor-assessments/${id}/answers`, { user: U.chiara, json: keys.map((k) => ({ questionKey: k, answer: 'yes' })) }), 200, 'risposte');
    must(await api('PATCH', `/vendor-assessments/${id}`, { user: U.chiara, json: { verifiabilityLevel: 'direct' } }), 200, 'verificabilità');
    must(await api('PUT', `/vendor-assessments/${id}/own-test/criteria`, { user: U.chiara, json: { criteria: [{ metric: 'Accuratezza', numerator: 'corretti', denominator: 'casi', segment: 'tutti', threshold: { value: 0.9, direction: 'min' } }] } }), 200, 'criteri');
    must(await api('POST', `/vendor-assessments/${id}/own-test/criteria/freeze`, { user: U.chiara, json: {} }), 200, 'blocco');
    const docId = must(await uploadDoc(v.id, U.chiara, { path: `/vendor-assessments/${id}/documents`, kind: 'test_report', provenance: 'own' }), 201, 'documento').body.documentId;
    must(await api('POST', `/vendor-assessments/${id}/own-test/results`, { user: U.chiara, json: { versionTested: '1.0', documentId: docId, results: [{ criterion: 'c1', value: 0.7 }] } }), 200, 'risultati (non superati)');
    const q = (await todo(U.chiara, (t) => t.vendorAssessmentId === id))[0];
    must(await api('POST', `/tasks/${q.id}/complete`, { user: U.chiara, json: {} }), 200, 'invio per i pareri');
    expect((await api('GET', `/vendor-assessments/${id}`, { user: U.chiara })).body.status).toBe('in_review');
    // durante i pareri il responsabile dell'impiego (Sara) riscrive i risultati: ora «superati»
    const r = await api('POST', `/vendor-assessments/${id}/own-test/results`, { user: U.sara, json: { versionTested: '1.0', documentId: docId, results: [{ criterion: 'c1', value: 0.99 }] } });
    expect(r.status, d(r)).toBe(409);
  });

  test('[DIFETTO T-151] un\'attività di verifica di un impiego altrui si legge per ID, mentre la verifica stessa risponde 404', async ({ skip }) => {
    await needSeed(skip);
    const v = await newVendor();
    await link(v.id, SYS.analisiDocumenti); // Marco
    await link(v.id, SYS.forecastVendite); // Sara
    const a = must(await api('POST', '/vendor-assessments', { user: U.chiara, json: { vendorId: v.id, systemId: SYS.forecastVendite, phase: 'initial' } }), 201, 'verifica').body;
    const q = (await todo(U.chiara, (t) => t.vendorAssessmentId === a.assessment.id))[0];
    expect((await api('GET', `/vendor-assessments/${a.assessment.id}`, { user: U.marco })).status).toBe(404);
    const r = await api('GET', `/tasks/${q.id}`, { user: U.marco });
    expect(r.status, d(r)).toBe(404);
  });
});

// ================================================================== ciò che deve reggere

describe('[giro 17] isolamento e identificativi nel corpo (S1, S2)', () => {
  test('ID di Beta nel percorso → 404 identico; nel corpo → 400; canarino assente dagli elenchi di Alfa', async ({ skip }) => {
    await needSeed(skip);
    const b = await betaFixtures();
    for (const path of [`/vendors/${b.vendorId}`, `/contracts/${b.contractId}`, `/vendor-documents/${b.docId}/file`, `/contracts/${b.contractId}/renewal`]) {
      const r = await api('GET', path, { user: U.fserra });
      expect(r.status, d(r)).toBe(404);
    }
    expect((await api('POST', `/slas/${b.slaId}/measurements`, { user: U.chiara, json: { period: '2026-10', ownValue: 1, measuredAt: await isoPast(), sourceNote: 'x' } })).status).toBe(404);
    const list = await api('GET', '/vendors', { user: U.fserra });
    expect(list.text).not.toContain('CANARY-BETA-91d2');
    const sc = await breachScenario();
    const own = await doc(sc.vendor.id);
    const cases: [string, string, any][] = [
      ['POST', '/vendor-assessments', { vendorId: b.vendorId, systemId: SYS.forecastVendite, phase: 'initial' }],
      ['POST', '/vendor-assessments', { vendorId: sc.vendor.id, systemId: b.systemId, phase: 'initial' }],
      ['POST', '/contracts', { vendorId: b.vendorId, title: 'x', startDate: '2026-01-01', endDate: '2027-01-01', autoRenew: false }],
      ['POST', '/contracts', { vendorId: sc.vendor.id, title: 'x', startDate: '2026-01-01', endDate: '2027-01-01', autoRenew: false, documentId: b.docId }],
      ['POST', '/vendor-events', { vendorId: sc.vendor.id, occurredAt: await isoPast(2), what: 'problema', changeWithoutNotice: false, slaId: b.slaId }],
      ['POST', '/vendor-disputes', { vendorId: sc.vendor.id, contractId: b.contractId, slaMeasurementId: sc.measurement.measurement.id }],
      ['PUT', `/vendor-disputes/${sc.disputeId}`, null],
      ['POST', `/contracts/${sc.contract.id}/dpa/use-as-evidence`, { systemIds: [b.systemId] }],
      ['PUT', `/contracts/${sc.contract.id}/renewal`, { proposalDocumentId: b.docId, nonWaivable: {} }],
      ['POST', `/vendors/${sc.vendor.id}/systems`, { systemId: b.systemId, role: 'hosting', solutionName: 'x', solutionVersion: '1', rationale: 'Collegamento di prova cross-tenant' }],
    ];
    for (const [m, path, body] of cases) {
      const json = body ?? {
        fact: 'Fatto di prova della suite di sicurezza', evidenceDocumentIds: [own, b.docId], clauseRef: 'art. 7', effect: 'effetto di prova',
        requests: ['restore'], requestDueDate: addDays(await serverDay(), 5),
      };
      const r = await api(m, path, { user: U.chiara, json });
      expect([400, 409], `${m} ${path}: ${d(r)}`).toContain(r.status);
      expect(r.text).not.toContain('CANARY-BETA');
    }
  });

  test('ID dello stesso tenant fuori perimetro: documento di un altro fornitore, azione di un\'altra contestazione, referente di Beta', async ({ skip }) => {
    await needSeed(skip);
    const a = await disputeAtRemedy();
    const b = await disputeAtRemedy();
    const otherDoc = await doc(b.vendor.id);
    // prova di un altro fornitore nella contestazione (prima dell'invio)
    const fresh = await breachScenario();
    const r1 = await fillDispute(fresh.disputeId, fresh.vendor.id, { evidence: [otherDoc] });
    expect(r1.status, d(r1)).toBe(400);
    const pb = must(await openPlan(b.disputeId, { maxExtensions: 2 }), 201, 'piano B').body;
    const pa = must(await openPlan(a.disputeId, { maxExtensions: 2 }), 201, 'piano A').body;
    const r2 = await api('POST', `/remediation-plans/${pa.plan.id}/extensions`, { user: U.chiara, json: { actionId: pb.actionIds[0], newDueDate: addDays(await serverDay(), 25), rationale: 'Azione di un altro piano' } });
    expect(r2.status, d(r2)).toBe(400);
    const r3 = await api('PATCH', `/remediation-plans/${pa.plan.id}`, { user: U.chiara, json: { internalReferentId: U.luca } });
    expect(r3.status, d(r3)).toBe(400);
    const r4 = await openPlan(fresh.disputeId, { internalReferentId: U.luca });
    expect(r4.status).toBeGreaterThanOrEqual(400);
  });

  test('il responsabile di un impiego non registra misure né problemi per fornitori o livelli non suoi', async ({ skip }) => {
    await needSeed(skip);
    const v = await newVendor();
    await link(v.id, SYS.forecastVendite); // Sara, non Marco
    const c = await contract(v.id);
    const s = await sla(c.id, { systemId: SYS.forecastVendite });
    expect((await measure(s.id, '2026-09', 99.9, null, undefined, U.marco)).status).toBe(404);
    const r = await api('POST', '/vendor-events', { user: U.marco, json: { vendorId: v.id, occurredAt: await isoPast(2), what: 'problema', changeWithoutNotice: false } });
    expect(r.status, d(r)).toBe(400);
  });
});

describe('[giro 17] ruoli (S3) e board', () => {
  test('HR non vede il presidio; auditor e board non creano, non contestano, non misurano; board non scarica né legge la lettera', async ({ skip }) => {
    await needSeed(skip);
    const sc = await breachScenario();
    expect((await api('GET', '/vendors', { user: U.davide })).status).toBe(403);
    expect((await api('GET', `/vendors/${sc.vendor.id}`, { user: U.davide })).status).toBe(404);
    for (const u of [U.elena, U.roberto, U.davide]) {
      expect((await api('POST', '/vendors', { user: u, json: { name: uniq('x'), kind: 'other', relationshipOwnerId: U.chiara } })).status).toBe(403);
      expect([403, 404]).toContain((await measure(sc.sla.id, '2026-07', 99, 99, undefined, u)).status);
      expect([403, 404]).toContain((await api('POST', `/vendor-disputes/${sc.disputeId}/send`, { user: u, json: { sentAt: await serverNowIso(), sentChannel: 'PEC' } })).status);
    }
    const docId = await doc(sc.vendor.id);
    expect((await api('GET', `/vendor-documents/${docId}/file`, { user: U.roberto })).status).toBe(403);
    expect((await api('GET', `/vendor-disputes/${sc.disputeId}/letter`, { user: U.roberto })).status).toBe(403);
    // il CAIO non contesta (tabella §5)
    expect((await api('POST', `/vendor-disputes/${sc.disputeId}/send`, { user: U.fserra, json: { sentAt: await serverNowIso(), sentChannel: 'PEC' } })).status).toBe(403);
  });
});

describe('[giro 17] campi calcolati, immutabilità e concorrenza', () => {
  test('campi calcolati inviati dal client → 400 (S5)', async ({ skip }) => {
    await needSeed(skip);
    const sc = await breachScenario();
    const r1 = await api('POST', `/slas/${sc.sla.id}/measurements`, { user: U.chiara, json: { period: '2026-07', ownValue: 99.9, measuredAt: await isoPast(), sourceNote: 'x', breach: false } });
    expect(r1.status).toBe(400);
    const r2 = await api('POST', `/vendor-disputes/${sc.disputeId}/send`, { user: U.chiara, json: { sentAt: await serverNowIso(), sentChannel: 'PEC', sentLate: false } });
    expect(r2.status).toBe(400);
    const r3 = await api('POST', `/contracts/${sc.contract.id}/slas`, { user: U.chiara, json: { family: 'technical', metric: 'x', sourceType: 'own', usable: true } });
    expect(r3.status).toBe(400);
  });

  test('misura dello stesso periodo: una sola riesce anche in parallelo, le altre 409 (mai 500)', async ({ skip }) => {
    await needSeed(skip);
    const v = await newVendor();
    const c = await contract(v.id);
    const s = await sla(c.id);
    const res = await Promise.all(Array.from({ length: 6 }, () => measure(s.id, '2026-06', 99.9, 99.9)));
    const codes = res.map((r) => r.status).sort();
    expect(codes.filter((x) => x === 201)).toHaveLength(1);
    expect(codes.every((x) => x === 201 || x === 409), codes.join(',')).toBe(true);
  });

  test('testo della contestazione congelato dopo l\'invio; termini del piano bloccati (409 PLAN_TERMS_LOCKED)', async ({ skip }) => {
    await needSeed(skip);
    const sc = await disputeAtRemedy();
    const r = await fillDispute(sc.disputeId, sc.vendor.id);
    expect(errorCode(r)).toBe('DISPUTE_ALREADY_SENT');
    const p = must(await openPlan(sc.disputeId), 201, 'piano').body.plan;
    for (const body of [{ finalDueDate: '2099-01-01' }, { maxExtensions: 5 }, { escalationOnExhaust: 'board' }]) {
      expect(errorCode(await api('PATCH', `/remediation-plans/${p.id}`, { user: U.chiara, json: body }))).toBe('PLAN_TERMS_LOCKED');
    }
  });

  test('proroghe esaurite: la stessa escalation per richieste ripetute e contemporanee, una sola attività', async ({ skip }) => {
    await needSeed(skip);
    const sc = await disputeAtRemedy();
    const p = must(await openPlan(sc.disputeId, { maxExtensions: 1 }), 201, 'piano').body.plan;
    const today = await serverDay();
    const res = await Promise.all(Array.from({ length: 5 }, (_, i) => api('POST', `/remediation-plans/${p.id}/extensions`, { user: U.chiara, json: { newDueDate: addDays(today, 31 + i), rationale: 'Proroga richiesta in parallelo' } })));
    const ok = res.filter((r) => r.status === 200);
    const ex = res.filter((r) => errorCode(r) === 'EXTENSIONS_EXHAUSTED');
    expect(ok.length, res.map((r) => r.status).join(',')).toBe(1);
    expect(ok.length + ex.length).toBe(5);
    const ids = new Set(ex.map((r) => r.body.error.details.escalationTaskId));
    expect(ids.size).toBe(1);
    const again = await api('POST', `/remediation-plans/${p.id}/extensions`, { user: U.chiara, json: { newDueDate: addDays(today, 50), rationale: 'Proroga richiesta ancora' } });
    expect(again.body.error.details.escalationTaskId).toBe([...ids][0]);
    const det = (await api('GET', `/vendor-disputes/${sc.disputeId}`, { user: U.chiara })).body;
    expect(det.plan.extensionsUsed).toBe(1);
    expect(det.plan.status).toBe('extensions_exhausted');
    const esc = (await todo(U.fserra, (t) => t.category === 'plan_escalation' && t.vendorDisputeId === sc.disputeId));
    expect(esc).toHaveLength(1);
  });
});

describe('[giro 17] file: documenti, import ed export CSV (S4, S6)', () => {
  test('tipi non ammessi → 415, file travestito → 415, nome con percorso neutralizzato nel download', async ({ skip }) => {
    await needSeed(skip);
    const v = await newVendor();
    const html = await uploadDoc(v.id, U.chiara, { filename: 'r.html', type: 'text/html', content: new TextEncoder().encode('<html><script>alert(1)</script></html>') });
    expect(html.status).toBe(415);
    const exe = await uploadDoc(v.id, U.chiara, { filename: 'contratto.pdf', type: 'application/pdf', content: new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]) });
    expect(exe.status).toBe(415);
    const ok = must(await uploadDoc(v.id, U.chiara, { filename: '..\\..\\..\\windows\\evil"\r\nX-Bad: 1.pdf' }), 201, 'caricamento').body;
    const f = await api('GET', `/vendor-documents/${ok.documentId}/file`, { user: U.chiara });
    expect(f.status).toBe(200);
    const cd = f.headers.get('content-disposition') ?? '';
    expect(cd).not.toMatch(/\.\.|[\\/\r\n]/);
    expect(f.headers.get('x-bad')).toBeNull();
    expect(f.headers.get('x-document-sha256')).toBe(ok.sha256);
  });

  test('import CSV: formule importate come testo e neutralizzate nell\'export; righe di altri tenant scartate; limiti di righe e dimensione', async ({ skip }) => {
    await needSeed(skip);
    const b = await betaFixtures();
    const v = await newVendor();
    const c = await contract(v.id);
    const s = await sla(c.id);
    const at = await isoPast(1, 9);
    const csv = [
      'slaId,period,vendorValue,ownValue,measuredAt,sourceNote',
      `${s.id},2026-05,99.9,99.8,${at},"=HYPERLINK(""http://evil.example"",""clic"")"`,
      `${s.id},2026-04,99.9,99.8,${at},+cmd|' /C calc'!A0`,
      `${s.id},2026-03,99.9,99.8,${at},-2+3`,
      `${b.slaId},2026-05,99.9,99.8,${at},beta`,
    ].join('\n');
    const form = new FormData();
    form.append('file', new Blob([csv], { type: 'text/csv' }), 'misure.csv');
    const im = must(await api('POST', '/slas/measurements/import', { user: U.chiara, form }), 200, 'import').body;
    expect(im.imported).toBe(3);
    expect(im.rejected.map((x: any) => x.line)).toEqual([5]);
    const out = await api('GET', `/slas/${s.id}/measurements.csv`, { user: U.chiara });
    for (const line of out.text.split(/\r?\n/).slice(1)) {
      const note = line.split(',').slice(5).join(',');
      expect(note.replace(/^"/, '')).not.toMatch(/^[=+\-@]/);
    }
    const big = new FormData();
    big.append('file', new Blob(['slaId,period,vendorValue,ownValue,measuredAt,sourceNote\n' + `${s.id},2026-01,1,1,${at},x\n`.repeat(501)], { type: 'text/csv' }), 'm.csv');
    const r501 = await api('POST', '/slas/measurements/import', { user: U.chiara, form: big });
    expect(r501.status, d(r501)).toBe(400);
    const huge = new FormData();
    huge.append('file', new Blob(['slaId,period,vendorValue,ownValue,measuredAt,sourceNote\n' + 'x'.repeat(600 * 1024)], { type: 'text/csv' }), 'm.csv');
    expect((await api('POST', '/slas/measurements/import', { user: U.chiara, form: huge })).status).toBe(413);
  });

  test('«una prova, più usi»: impieghi non serviti → 400; chi ha caricato il documento del fornitore non revisiona l\'evidenza', async ({ skip }) => {
    await needSeed(skip);
    const v = await newVendor();
    await link(v.id, SYS.analisiDocumenti);
    const c = await contract(v.id);
    const dpaDoc = must(await uploadDoc(v.id, U.fserra, { kind: 'dpa', provenance: 'vendor' }), 201, 'DPA').body.documentId;
    const letters = Object.fromEntries('abcdefgh'.split('').map((l) => [l, 'yes']));
    must(await api('PUT', `/contracts/${c.id}/dpa`, { user: U.chiara, json: { signedAt: '2026-01-15', documentId: dpaDoc, art28Items: letters, noTrainingOnOurData: 'yes', breachNoticeHours: 24 } }), 200, 'DPA');
    const bad = await api('POST', `/contracts/${c.id}/dpa/use-as-evidence`, { user: U.laura, json: { systemIds: [SYS.forecastVendite] } });
    expect(bad.status, d(bad)).toBe(400);
    const r = await api('POST', `/contracts/${c.id}/dpa/use-as-evidence`, { user: U.laura, json: { systemIds: [SYS.analisiDocumenti] } });
    if (r.status === 400) skip(`impiego senza controllo GDPR-28: ${d(r)}`);
    const evId = must(r, 201, 'uso come prova').body.evidenceIds[0];
    const rev = await api('POST', `/evidence/${evId}/review`, { user: U.fserra, json: { outcome: 'approved', rationale: 'Approvo il DPA caricato da me' } });
    expect(rev.status, d(rev)).toBe(403);
    expect(errorCode(rev)).toBe('SEGREGATION_OF_DUTIES');
    const rev2 = await api('POST', `/evidence/${evId}/review`, { user: U.laura, json: { outcome: 'approved', rationale: 'Approvo l\'evidenza creata da me' } });
    expect(rev2.status).toBe(403);
  });
});

describe('[giro 17] presidio spento e tenant', () => {
  test('Beta con il presidio attivato non vede nulla di Alfa e viceversa (sintesi della dashboard)', async ({ skip }) => {
    await needSeed(skip);
    await betaFixtures();
    const a = (await api('GET', '/dashboard', { user: U.fserra })).body.vendors;
    const b = (await api('GET', '/dashboard', { user: B_CAIO })).body.vendors;
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    const listB = await api('GET', '/vendors', { user: B_CAIO });
    expect(listB.text).not.toContain('HR Tech');
    expect(listB.text).not.toContain(TENANT.alfa);
  });
});
