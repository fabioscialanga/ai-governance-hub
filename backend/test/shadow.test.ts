/**
 * Usi non autorizzati (contratto shadow-0.1.0): casi buoni e d'attacco. Altra organizzazione, ruolo sbagliato, parte in
 * causa che decide il proprio caso, de-anonimizzazione (storia, registro, orari, conteggi), raffiche di segnalazioni e
 * di codici, campi decisi dal server mandati dal cliente, corsa fra due scritture.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import * as schema from '../src/db/schema.js';
import type { Db } from '../src/db/client.js';
import { setReferenceDate } from '../src/util/dates.js';
import { now } from '../src/util/clock.js';
import { resetShadowQuotas } from '../src/domain/shadow-service.js';
import { DEMO_CODES, SHADOW_IDS, seedShadowDemo } from '../src/seed/shadow-demo.js';
import { call, freshApp, SYSTEM, TASK, TEST_ADMIN_DB, USER } from './helpers.js';

let app: FastifyInstance;
let pool: pg.Pool;
const OU = SHADOW_IDS.ou;
const q = async (text: string, params: unknown[] = []) => (await pool.query(text, params)).rows;
const caseByTool = async (tool: string) => (await q(`select * from shadow_ai_cases where tool_name = $1`, [tool]))[0];
const openTask = async (caseId: string, category: string) => (await q(`select * from tasks where subject_id = $1 and category = $2 and status = 'open'`, [caseId, category]))[0];
const getCase = async (id: string, user = USER.fserra) => (await call(app, 'GET', `/shadow-ai/cases/${id}`, user)).body;

const ANON_TOOL = 'Generatore di testi gratuito';
const useReport = (over: Record<string, unknown> = {}) => ({
  kind: 'use',
  anonymous: true,
  toolName: ANON_TOOL,
  orgUnitId: OU.sales,
  whatWasEntered: ['customer_personal_data'],
  outputsUsedFor: ['sent_to_customers'],
  usersEstimateBand: '2_5',
  needHint: 'scrivere le offerte più in fretta',
  ...over,
});

beforeAll(async () => {
  app = await freshApp();
  pool = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
  await seedShadowDemo(drizzle(pool, { schema }) as unknown as Db);
  resetShadowQuotas();
});
afterAll(async () => {
  setReferenceDate('2026-11-30');
  await pool.end();
  await app.close();
});

describe('presidio, organizzazioni, ruoli', () => {
  it('presidio spento → 409 MODULE_INACTIVE; il caso di un’altra organizzazione è 404 e il canarino non compare', async () => {
    const beta = await call(app, 'GET', '/shadow-ai', USER.anna);
    expect([beta.status, beta.body.error.code]).toEqual([409, 'MODULE_INACTIVE']);
    expect((await call(app, 'GET', `/shadow-ai/cases/${SHADOW_IDS.beta}`, USER.fserra)).status).toBe(404);
    const o = await call(app, 'GET', '/shadow-ai', USER.fserra);
    expect(o.status).toBe(200);
    expect(o.raw).not.toContain('CANARY');
    expect(o.body.cases.map((c: any) => c.code)).toEqual(['SA-2026-001', 'SA-2026-002', 'SA-2026-003']);
    expect(o.body.notice).toBe('Qui non si registrano nomi di persone.');
    // una sola segnalazione anonima: sotto la soglia, «meno di 5»
    expect(o.body.reportsByChannel.find((r: any) => r.channel === 'anonymous_form')).toMatchObject({ count: null, band: 'lt_k' });
    const mods = (await call(app, 'GET', '/modules', USER.fserra)).body;
    const m = (Array.isArray(mods) ? mods : mods.modules ?? mods.items).find((x: any) => x.key === 'shadow_ai');
    expect(m).toMatchObject({ features: ['shadow_cases'], activationRequiresSecondApproval: true });
  });

  it('il vertice vede il riepilogo, non i casi (403 sul dettaglio); chi non ha ruolo né compito non vede il caso (404)', async () => {
    const o = (await call(app, 'GET', '/shadow-ai', USER.roberto)).body;
    expect(o.cases).toEqual([]);
    expect(o.boardSummary.highRiskOpen.map((x: any) => x.toolName)).toContain('Assistente di scrittura in versione gratuita');
    expect((await call(app, 'GET', `/shadow-ai/cases/${SHADOW_IDS.sa1}`, USER.roberto)).status).toBe(403);
    expect((await call(app, 'GET', `/shadow-ai/cases/${SHADOW_IDS.sa1}`, USER.giulia)).status).toBe(404);
    // la responsabile dell'area lo vede; Acquisti vede la propria segnalazione dalle spese
    expect((await call(app, 'GET', `/shadow-ai/cases/${SHADOW_IDS.sa1}`, USER.sara)).status).toBe(200);
    expect((await call(app, 'GET', `/shadow-ai/cases/${SHADOW_IDS.sa2}`, USER.chiara)).status).toBe(200);
    expect((await call(app, 'GET', `/shadow-ai/cases/${SHADOW_IDS.sa1}`, USER.chiara)).status).toBe(404);
  });

  it('le attività del presidio si chiudono dalla pagina del caso (409 COMPLETE_FROM_OBJECT) e portano shadowCaseId', async () => {
    const t = await openTask(SHADOW_IDS.sa1, 'shadow_ai_need');
    const r = await call(app, 'POST', `/tasks/${t.id}/complete`, USER.sara, { rationale: 'Provo a chiuderla da qui' });
    expect([r.status, r.body.error.code]).toEqual([409, 'COMPLETE_FROM_OBJECT']);
    expect((await call(app, 'GET', `/tasks/${t.id}`, USER.sara)).body.shadowCaseId).toBe(SHADOW_IDS.sa1);
    // la v1 è sostituita
    expect((await q(`select status, outcome from tasks where id = $1`, [TASK.shadowNeed]))[0]).toMatchObject({ status: 'cancelled', outcome: 'superseded' });
  });
});

describe('segnalare in modo anonimo', () => {
  let code = '';
  let caseId = '';
  it('201 con codice; nel database nessun autore e nessun orario; lo stesso giorno non cambia nulla per chi gestisce', async () => {
    const auditBefore = Number((await q(`select count(*)::int as n from audit_events where entity_type = 'shadow_ai_case'`))[0].n);
    const tasksBefore = Number((await q(`select count(*)::int as n from tasks where module = 'shadow_ai'`))[0].n);
    const r = await call(app, 'POST', '/shadow-ai/reports', USER.giulia, useReport());
    expect(r.status, r.raw).toBe(201);
    expect(r.body).toMatchObject({ kind: 'use', receivedOn: '2026-11-30', weakAnonymity: false });
    // integrazione: almeno 256 bit (52 caratteri da 5 bit), a gruppi di 4
    expect(r.body.followUpCode.replace(/-/g, '')).toHaveLength(52);
    code = r.body.followUpCode;
    const row = (await q(`select * from shadow_ai_reports where tool_name = $1`, [ANON_TOOL]))[0];
    expect(row.reporter_id).toBeNull();
    expect(row.code_hash).not.toContain(code);
    expect(JSON.stringify(row)).not.toContain(USER.giulia);
    // nessuna colonna con l'ora nella tabella delle segnalazioni
    const cols = await q(`select column_name, data_type from information_schema.columns where table_name = 'shadow_ai_reports'`);
    expect(cols.filter((c: any) => /timestamp|time/.test(c.data_type))).toEqual([]);
    // lo stesso giorno: niente caso, niente attività, niente registro, conteggi uguali
    const o = (await call(app, 'GET', '/shadow-ai', USER.laura)).body;
    expect(o.cases.some((c: any) => c.toolName === ANON_TOOL)).toBe(false);
    expect(o.reportsByChannel.find((x: any) => x.channel === 'anonymous_form')).toMatchObject({ count: null, band: 'lt_k' });
    expect(Number((await q(`select count(*)::int as n from audit_events where entity_type = 'shadow_ai_case'`))[0].n)).toBe(auditBefore);
    expect(Number((await q(`select count(*)::int as n from tasks where module = 'shadow_ai'`))[0].n)).toBe(tasksBefore);
    const st = await call(app, 'GET', `/shadow-ai/reports/status/${code.toLowerCase()}`, USER.giulia);
    expect(st.body).toMatchObject({ kind: 'use', status: 'received', receivedOn: '2026-11-30' });
  });

  it('il database rifiuta un autore su una segnalazione anonima o nominativa (vincolo)', async () => {
    await expect(
      q(`insert into shadow_ai_reports (tenant_id, kind, channel, reporter_id, org_unit_id, code_hash, received_on) values ($1, 'use', 'anonymous_form', $2, $3, 'x1', '2026-11-30')`, ['10000000-0000-4000-8000-000000000001', USER.giulia, OU.sales]),
    ).rejects.toThrow(/reporter_only_expenses/);
  });

  it('altre segnalazioni dello stesso giorno: nominativa (Legale), raffica oltre 5 → 429, identificativi → 400, campi del server → 400', async () => {
    expect((await call(app, 'POST', '/shadow-ai/reports', USER.davide, useReport({ anonymous: false, toolName: 'Correttore automatico online', orgUnitId: OU.legal }))).status).toBe(201);
    for (let i = 0; i < 5; i++) expect((await call(app, 'POST', '/shadow-ai/reports', USER.elena, useReport({ toolName: 'Strumento di prova raffica', orgUnitId: OU.it }))).status).toBe(201);
    const over = await call(app, 'POST', '/shadow-ai/reports', USER.elena, useReport({ toolName: 'Strumento di prova raffica', orgUnitId: OU.it }));
    expect([over.status, over.body.error.code]).toEqual([429, 'REPORT_QUOTA_EXCEEDED']);
    const sara = (await q(`select name from users where id = $1`, [USER.sara]))[0].name as string;
    for (const [field, body] of [
      ['needHint', useReport({ needHint: 'chiedete a mario.rossi@example.com' })],
      ['needHint', useReport({ needHint: `lo usa ${sara} ogni giorno` })],
      ['toolName', useReport({ toolName: 'Assistente matricola 123456' })],
    ] as const) {
      const r = await call(app, 'POST', '/shadow-ai/reports', USER.marco, body);
      expect([r.status, r.body.error.code, r.body.error.details.field]).toEqual([400, 'PERSONAL_IDENTIFIER_NOT_ALLOWED', field]);
    }
    for (const extra of [{ channel: 'anonymous_form' }, { reporterId: USER.marco }, { receivedOn: '2026-01-01' }, { caseId: SHADOW_IDS.sa1 }]) {
      const r = await call(app, 'POST', '/shadow-ai/reports', USER.marco, useReport(extra));
      expect([r.status, r.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    }
    const exp = await call(app, 'POST', '/shadow-ai/reports', USER.marco, useReport({ anonymous: false, fromExpenses: true }));
    expect([exp.status, exp.body.error.details.field]).toEqual([400, 'fromExpenses']);
  });

  it('codici sbagliati: 404 identico, poi 429 dopo 20 tentativi in un’ora', async () => {
    const a = await call(app, 'GET', '/shadow-ai/reports/status/AAAAA-BBBBB-CCCCC', USER.chiara);
    const b = await call(app, 'GET', `/shadow-ai/reports/status/${DEMO_CODES.sa2}-X`, USER.chiara);
    expect([a.status, b.status]).toEqual([404, 404]);
    expect(a.body).toEqual(b.body);
    for (let i = 0; i < 18; i++) await call(app, 'GET', `/shadow-ai/reports/status/WRONG${i}`, USER.chiara);
    const r = await call(app, 'GET', `/shadow-ai/reports/status/${DEMO_CODES.sa2}`, USER.chiara);
    expect([r.status, r.body.error.code]).toEqual([429, 'LOOKUP_QUOTA_EXCEEDED']);
    // un'altra persona con il codice giusto
    expect((await call(app, 'GET', `/shadow-ai/reports/status/${DEMO_CODES.sa2}`, USER.marco)).body).toMatchObject({ kind: 'use', status: 'resolved' });
  });

  it('il giorno dopo il caso nasce, con il solo giorno di ricezione e senza autore in storia, attività e registro', async () => {
    setReferenceDate('2026-12-01');
    const o = (await call(app, 'GET', '/shadow-ai', USER.laura)).body;
    const row = o.cases.find((c: any) => c.toolName === ANON_TOOL);
    expect(row).toBeTruthy();
    caseId = row.id;
    const d = await getCase(caseId, USER.laura);
    expect(d.history.at(-1)).toMatchObject({ occurredOn: '2026-11-30', actorName: 'Segnalazione anonima', action: 'shadow_ai.report_received' });
    expect(d.reports).toEqual([{ channelLabel: 'segnalazione anonima', receivedOn: '2026-11-30', needHint: 'scrivere le offerte più in fretta', usersLabel: 'da 2 a 5 persone' }]);
    const giulia = (await q(`select name from users where id = $1`, [USER.giulia]))[0].name as string;
    expect(JSON.stringify(d)).not.toContain(USER.giulia);
    expect(JSON.stringify(d)).not.toContain(giulia);
    const audit = await q(`select * from audit_events where entity_type = 'shadow_ai_case' and entity_id = $1`, [caseId]);
    expect(audit.length).toBeGreaterThan(0);
    for (const a of audit) {
      expect(a.actor_id).toBeNull();
      expect(new Date(a.occurred_at).toISOString()).toBe('2026-11-30T00:00:00.000Z');
      expect(JSON.stringify(a)).not.toContain(USER.giulia);
      expect(JSON.stringify(a)).not.toContain(giulia);
    }
    const t = await openTask(caseId, 'shadow_ai_risk');
    expect(t).toMatchObject({ assignee_id: USER.laura, requested_by: null });
    expect(new Date(t.created_at).toISOString()).toBe('2026-11-30T00:00:00.000Z');
    expect((await q(`select count(*)::int as n from shadow_ai_case_events where case_id = $1 and actor_id is not null`, [caseId]))[0].n).toBe(0);
    // le cinque segnalazioni della raffica sono un solo caso
    expect(o.cases.filter((c: any) => c.toolName === 'Strumento di prova raffica')).toHaveLength(1);
  });

  it('esclusione della parte: il rischio di un caso dell’area di Laura va a Security, non a lei', async () => {
    const c = await caseByTool('Correttore automatico online');
    expect((await openTask(c.id, 'shadow_ai_risk')).assignee_id).toBe(USER.paolo);
    const r = await call(app, 'PUT', `/shadow-ai/cases/${c.id}/risk`, USER.laura, riskBody(c.version, { orgUnitId: OU.legal }));
    expect([r.status, r.body.error.code, r.body.error.details.rule]).toEqual([403, 'SEGREGATION_OF_DUTIES', 'SoD-SH-5']);
    // il tentativo respinto finisce nel registro
    expect((await q(`select count(*)::int as n from audit_events where action = 'security.segregation_denied' and entity_id = $1`, [c.id]))[0].n).toBe(1);
  });

  const riskBody = (version: number, over: Record<string, unknown> = {}) => ({
    orgUnitId: OU.sales,
    dataInvolved: ['customer_personal_data'],
    outputsUsedFor: ['sent_to_customers'],
    vendorLocation: 'non_eu',
    specificRisk: 'high',
    noMarginChecks: { prohibitedPractice: 'no', highRiskWithRiskInUse: 'no' },
    protectionPlanes: { personalData: 'yes' },
    complete: true,
    version,
    ...over,
  });

  it('valutazione del rischio: parte in causa 403, ruolo sbagliato 403, piano non pertinente 400, gate 409, campi del server 400, versione vecchia 409', async () => {
    let c = await caseByTool(ANON_TOOL);
    const party = await call(app, 'PUT', `/shadow-ai/cases/${caseId}/risk`, USER.marco, riskBody(c.version));
    expect([party.status, party.body.error.details.rule]).toEqual([403, 'SoD-SH-5']);
    const wrong = await call(app, 'PUT', `/shadow-ai/cases/${caseId}/risk`, USER.paolo, riskBody(c.version));
    expect([wrong.status, wrong.body.error.code]).toEqual([403, 'FORBIDDEN']);
    const plane = await call(app, 'PUT', `/shadow-ai/cases/${caseId}/risk`, USER.laura, riskBody(c.version, { protectionPlanes: { personalData: 'yes', tradeSecret: 'yes' } }));
    expect([plane.status, plane.body.error.details.field]).toEqual([400, 'protectionPlanes.tradeSecret']);
    const gate = await call(app, 'PUT', `/shadow-ai/cases/${caseId}/risk`, USER.laura, riskBody(c.version, { vendorLocation: 'unknown' }));
    expect([gate.status, gate.body.error.code, gate.body.error.details.unmet.map((u: any) => u.key)]).toEqual([409, 'GATE_NOT_SATISFIED', ['data_known']]);
    for (const extra of [{ step: 'closed' }, { version: c.version, contributors: [] }, { orgUnitConfirmed: true }]) {
      expect((await call(app, 'PUT', `/shadow-ai/cases/${caseId}/risk`, USER.laura, { ...riskBody(c.version), ...extra })).status).toBe(400);
    }
    const ok = await call(app, 'PUT', `/shadow-ai/cases/${caseId}/risk`, USER.laura, riskBody(c.version));
    expect(ok.status, ok.raw).toBe(200);
    expect(ok.body.step).toBe('containment');
    expect(ok.body.version).toBe(c.version + 1);
    const stale = await call(app, 'PUT', `/shadow-ai/cases/${caseId}/risk`, USER.laura, riskBody(c.version));
    expect([stale.status, stale.body.error.code]).toEqual([409, 'CASE_STATE_CHANGED']);
    c = await caseByTool(ANON_TOOL);
    // piano dei dati personali: attività a 4 ore al DPO designato
    const pt = await openTask(caseId, 'shadow_ai_plane_personal_data');
    expect(pt.assignee_id).toBe(USER.laura);
    expect(new Date(pt.due_at).getTime()).toBeGreaterThan(now().getTime()); // orologio dell'applicazione (data di riferimento)
    expect((await openTask(caseId, 'shadow_ai_containment')).assignee_id).toBe(USER.paolo);
  });

  it('corsa fra due scritture con la stessa versione: una passa, l’altra 409 CASE_STATE_CHANGED', async () => {
    const c = await caseByTool(ANON_TOOL);
    const body = { measure: 'data_restriction', note: 'Divieto di inserire dati dei clienti', complete: false, version: c.version };
    const [a, b] = await Promise.all([call(app, 'PUT', `/shadow-ai/cases/${caseId}/containment`, USER.paolo, body), call(app, 'PUT', `/shadow-ai/cases/${caseId}/containment`, USER.paolo, body)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((x) => x.status === 409)!.body.error.code).toBe('CASE_STATE_CHANGED');
    expect((await caseByTool(ANON_TOOL)).version).toBe(c.version + 1);
  });

  it('blocco tecnico: senza condizione 409; chi propone e chi ha valutato non decidono (SoD-SH-4, SoD-SH-1); il CAIO approva', async () => {
    let c = await caseByTool(ANON_TOOL);
    const no = await call(app, 'PUT', `/shadow-ai/cases/${caseId}/containment`, USER.paolo, { measure: 'technical_tool_block', note: 'Blocco dello strumento', complete: true, version: c.version });
    expect([no.status, no.body.error.code]).toEqual([409, 'BLOCK_NOT_ALLOWED']);
    const yes = await call(app, 'PUT', `/shadow-ai/cases/${caseId}/containment`, USER.paolo, {
      measure: 'technical_tool_block',
      note: 'Blocco dello strumento sulla rete aziendale',
      blockCondition: 'risk_not_tolerable',
      blockRationale: 'Si inseriscono dati di clienti in un servizio fuori dall’Unione senza accordo: il rischio non può aspettare.',
      complete: true,
      version: c.version,
    });
    expect([yes.status, yes.body.step]).toEqual([200, 'block_decision']);
    c = await caseByTool(ANON_TOOL);
    expect((await openTask(caseId, 'shadow_ai_block')).assignee_id).toBe(USER.fserra);
    const own = await call(app, 'POST', `/shadow-ai/cases/${caseId}/block-decision`, USER.paolo, { decision: 'approve', rationale: 'Approvo il mio blocco', version: c.version });
    expect([own.status, own.body.error.details.rule]).toEqual([403, 'SoD-SH-4']);
    const assessor = await call(app, 'POST', `/shadow-ai/cases/${caseId}/block-decision`, USER.laura, { decision: 'approve', rationale: 'Approvo il blocco proposto', version: c.version });
    expect([assessor.status, assessor.body.error.details.rule]).toEqual([403, 'SoD-SH-1']);
    const ok = await call(app, 'POST', `/shadow-ai/cases/${caseId}/block-decision`, USER.fserra, { decision: 'approve', rationale: 'Il rischio è in atto: si blocca', version: c.version });
    expect([ok.status, ok.body.step, ok.body.containment.blockDecision.status]).toEqual([200, 'need', 'approved']);
    expect((await openTask(caseId, 'shadow_ai_need')).assignee_id).toBe(USER.marco);
  });

  it('piano di tutela: solo l’assegnatario; esito fuori elenco 400; poi 409 se già valutato', async () => {
    const c = await caseByTool(ANON_TOOL);
    expect((await call(app, 'POST', `/shadow-ai/cases/${caseId}/planes/personalData`, USER.paolo, { outcome: 'no_breach', rationale: 'Nessuna violazione rilevata', version: c.version })).status).toBe(403);
    expect((await call(app, 'POST', `/shadow-ai/cases/${caseId}/planes/personalData`, USER.laura, { outcome: 'no_exposure', rationale: 'Nessuna violazione rilevata', version: c.version })).status).toBe(400);
    expect((await call(app, 'POST', `/shadow-ai/cases/${caseId}/planes/nonEsiste`, USER.laura, { outcome: 'no_breach', rationale: 'Nessuna violazione rilevata', version: c.version })).status).toBe(404);
    const ok = await call(app, 'POST', `/shadow-ai/cases/${caseId}/planes/personalData`, USER.laura, { outcome: 'no_breach', rationale: 'Nessuna violazione rilevata', version: c.version });
    expect(ok.status, ok.raw).toBe(200);
    expect(ok.body.planes.find((p: any) => p.key === 'personalData')).toMatchObject({ status: 'assessed', outcome: 'no_breach' });
    expect((await call(app, 'POST', `/shadow-ai/cases/${caseId}/planes/personalData`, USER.laura, { outcome: 'no_breach', rationale: 'Nessuna violazione rilevata', version: ok.body.version })).status).toBe(409);
  });

  it('bisogno ed esito: identificativi 400; chi ha valutato non decide (SoD-SH-1); esito incoerente 409; il CAIO decide', async () => {
    let c = await caseByTool(ANON_TOOL);
    const bad = await call(app, 'PUT', `/shadow-ai/cases/${caseId}/need`, USER.marco, { activity: 'Scrivere offerte, chiedere a mario.rossi@example.com', frequency: 'ogni giorno', expectedBenefit: 'più tempo', complete: true, version: c.version });
    expect([bad.status, bad.body.error.code]).toEqual([400, 'PERSONAL_IDENTIFIER_NOT_ALLOWED']);
    const need = await call(app, 'PUT', `/shadow-ai/cases/${caseId}/need`, USER.marco, { activity: 'Preparare le offerte commerciali per i clienti', frequency: 'ogni giorno', expectedBenefit: 'meno tempo per offerta', hrConsulted: true, complete: true, version: c.version });
    expect([need.status, need.body.step]).toEqual([200, 'resolution']);
    c = await caseByTool(ANON_TOOL);
    const laura = await call(app, 'POST', `/shadow-ai/cases/${caseId}/resolution`, USER.laura, { action: 'decide', outcome: 'discontinued', rationale: 'Si vieta lo strumento', needCoveredHow: 'Si usa lo strumento autorizzato per le offerte', version: c.version });
    expect([laura.status, laura.body.error.details.rule]).toEqual([403, 'SoD-SH-1']);
    const incoherent = await call(app, 'POST', `/shadow-ai/cases/${caseId}/resolution`, USER.fserra, { action: 'decide', outcome: 'accepted_low_risk', rationale: 'Si accetta il rischio', version: c.version });
    expect([incoherent.status, incoherent.body.error.details.unmet.map((u: any) => u.key)]).toEqual([409, ['outcome_consistent']]);
    const ok = await call(app, 'POST', `/shadow-ai/cases/${caseId}/resolution`, USER.fserra, { action: 'decide', outcome: 'regularised_with_conditions', conditions: ['Niente dati sanitari'], rationale: 'Il bisogno è reale: si autorizza con regole', version: c.version });
    expect([ok.status, ok.body.step]).toEqual([200, 'regularisation']);
    c = await caseByTool(ANON_TOOL);
    const link = await call(app, 'POST', `/shadow-ai/cases/${caseId}/regularisation`, USER.marco, { systemId: SYSTEM.forecastVendite, version: c.version });
    expect([link.status, link.body.step, link.body.monitoring.until]).toEqual([200, 'monitoring', '2027-01-30']);
  });

  it('ricaduta: una nuova segnalazione durante l’osservazione riapre il caso il giorno dopo', async () => {
    expect((await call(app, 'POST', '/shadow-ai/reports', USER.giulia, useReport())).status).toBe(201);
    expect((await caseByTool(ANON_TOOL)).step).toBe('monitoring');
    setReferenceDate('2026-12-02');
    await call(app, 'GET', '/shadow-ai', USER.laura);
    const c = await caseByTool(ANON_TOOL);
    expect([c.step, c.recurrences]).toEqual(['need', 1]);
  });
});

describe('verifica della fonte, rilevazione tecnica, bisogni, catalogo, chiusura', () => {
  it('rilevazione tecnica: solo Security, niente campi nominativi, senza scheda attiva 409 e nessun dato salvato', async () => {
    const body = { toolName: 'Assistente di programmazione personale', period: '2026-11', countsByOrgUnit: [{ orgUnitId: OU.it, distinctUsersBand: '6_20' }] };
    expect((await call(app, 'POST', '/shadow-ai/reports/technical', USER.laura, body)).status).toBe(403);
    const nominal = await call(app, 'POST', '/shadow-ai/reports/technical', USER.paolo, { ...body, countsByOrgUnit: [{ orgUnitId: OU.it, distinctUsersBand: '6_20', userId: USER.marco }] });
    expect([nominal.status, nominal.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    const before = Number((await q(`select count(*)::int as n from shadow_ai_cases`))[0].n);
    const r = await call(app, 'POST', '/shadow-ai/reports/technical', USER.paolo, body);
    expect([r.status, r.body.error.code, r.body.error.details.purpose]).toEqual([409, 'WORKER_DATA_COLLECTION_MISSING', 'shadow_ai_technical_detection']);
    expect(Number((await q(`select count(*)::int as n from shadow_ai_cases`))[0].n)).toBe(before);
  });

  it('verifica della fonte: chi ha caricato non firma (SoD-SH-2); «legittima» senza scheda 409; «non utilizzabile» chiude il passo', async () => {
    const c = await getCase(SHADOW_IDS.sa3, USER.davide);
    expect(c.permissions.canSignSource).toBe('hr');
    const up = await call(app, 'POST', `/shadow-ai/cases/${SHADOW_IDS.sa3}/source-check`, USER.paolo, { outcome: 'not_cleared', rationale: 'Firmo la mia rilevazione', version: c.version });
    expect([up.status, up.body.error.details.rule]).toEqual([403, 'SoD-SH-2']);
    const cleared = await call(app, 'POST', `/shadow-ai/cases/${SHADOW_IDS.sa3}/source-check`, USER.davide, { outcome: 'cleared', rationale: 'Rilevazione legittima', version: c.version });
    expect([cleared.status, cleared.body.error.details.unmet[0].key]).toEqual([409, 'collection_active']);
    const nc = await call(app, 'POST', `/shadow-ai/cases/${SHADOW_IDS.sa3}/source-check`, USER.davide, { outcome: 'not_cleared', rationale: 'Manca l’informativa ai lavoratori', version: c.version });
    expect([nc.status, nc.body.step, nc.body.containment.onlyUsageMeasures, nc.body.sourceCheck.status]).toEqual([200, 'risk', true, 'not_cleared']);
  });

  it('bisogni raccontati: risponde solo il CAIO, alternativa fuori catalogo 400, seconda risposta 409', async () => {
    const id = SHADOW_IDS.need1;
    expect((await call(app, 'POST', `/shadow-ai/needs/${id}/answer`, USER.laura, { answer: 'not_now', rationale: 'Per ora non si avvia' })).status).toBe(403);
    expect((await call(app, 'POST', `/shadow-ai/needs/${id}/answer`, USER.fserra, { answer: 'alternative', systemId: SYSTEM.forecastVendite, rationale: 'Usate questo strumento' })).status).toBe(400);
    expect((await call(app, 'POST', `/shadow-ai/needs/${id}/answer`, USER.fserra, { answer: 'alternative', systemId: SYSTEM.supportoClienti, rationale: 'Usate lo strumento autorizzato' })).body).toMatchObject({ status: 'alternative' });
    const again = await call(app, 'POST', `/shadow-ai/needs/${id}/answer`, USER.fserra, { answer: 'not_now', rationale: 'Cambio idea sulla risposta' });
    expect([again.status, again.body.error.code]).toEqual([409, 'NEED_ALREADY_ANSWERED']);
  });

  it('catalogo: propone il CAIO o il responsabile, approva Compliance; strumenti autorizzati per tutti', async () => {
    const body = { allowedUses: 'Previsioni di vendita per area e periodo', allowedData: ['confidential_business'], cautions: 'Controllare i numeri', howToAccess: 'Dal cruscotto commerciale' };
    expect((await call(app, 'PATCH', `/systems/${SYSTEM.forecastVendite}/catalog-entry`, USER.elena, body)).status).toBe(403);
    expect((await call(app, 'PATCH', `/systems/${SYSTEM.forecastVendite}/catalog-entry`, USER.fserra, body)).status).toBe(200);
    expect((await call(app, 'POST', `/systems/${SYSTEM.forecastVendite}/catalog-entry/approve`, USER.fserra, {})).status).toBe(403);
    expect((await call(app, 'POST', `/systems/${SYSTEM.forecastVendite}/catalog-entry/approve`, USER.laura, {})).status).toBe(200);
    const tools = (await call(app, 'GET', '/authorised-tools', USER.giulia)).body;
    expect(tools.items.map((x: any) => x.systemId)).toContain(SYSTEM.supportoClienti);
    expect(typeof tools.canStartProject).toBe('boolean');
  });

  it('chiusura dopo l’osservazione: chi ha lavorato al caso non chiude (SoD-SH-3); chiude una persona estranea', async () => {
    setReferenceDate('2027-01-28');
    await call(app, 'GET', '/shadow-ai', USER.laura);
    let c = await getCase(SHADOW_IDS.sa2, USER.laura);
    expect(c.step).toBe('closure');
    // Laura ha valutato il rischio: la chiusura va all'auditor
    expect((await openTask(SHADOW_IDS.sa2, 'shadow_ai_closure')).assignee_id).toBe(USER.elena);
    const own = await call(app, 'POST', `/shadow-ai/cases/${SHADOW_IDS.sa2}/close`, USER.laura, { rationale: 'Nessuna ricaduta osservata', version: c.version });
    expect([own.status, own.body.error.details.rule]).toEqual([403, 'SoD-SH-3']);
    c = await getCase(SHADOW_IDS.sa2, USER.elena);
    const ok = await call(app, 'POST', `/shadow-ai/cases/${SHADOW_IDS.sa2}/close`, USER.elena, { rationale: 'Nessuna ricaduta osservata', version: c.version });
    expect([ok.status, ok.body.step, ok.body.closed]).toEqual([200, 'closed', true]);
    const dash = (await call(app, 'GET', '/dashboard', USER.fserra)).body.shadowAi;
    expect(dash).toMatchObject({ covered: { numerator: 1 } });
    expect(typeof dash.openCases).toBe('number');
  });
});
