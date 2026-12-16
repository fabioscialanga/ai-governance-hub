/**
 * MVP 2 — presidio «Verifiche indipendenti» (docs/contratto-api-verifiche.md, audit-0.2.0). Seed dimostrativo non
 * distruttivo e idempotente, presidio spento in Beta, isolamento anche sugli ID annidati, schemi chiusi, indipendenza
 * (CAIO, coinvolgimenti registrati, tentativo bloccato nella storia), SoD-AUD-2/3, perimetro non restringibile,
 * criteri bloccati, gate dei passi, rapporto → azioni, decisioni, non pertinenza, effetti sulla Sorveglianza umana,
 * lavori automatici, dashboard e filtro del registro. Le manipolazioni che un utente non può fare (riassegnare
 * un'attività) passano dal database di test con l'utente proprietario: mai dal client.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, multipart, SYSTEM, TENANT, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, USER } from './helpers.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { upgradeAssurance } from '../src/seed/assurance-demo.js';
import { ASSURANCE_IDS as AU } from '../src/seed/assurance.js';
import { OVERSIGHT_IDS as PT } from '../src/seed/oversight.js';
import { setReferenceDate } from '../src/util/dates.js';
import { createDb } from '../src/db/client.js';
import { runDeadlineJob } from '../src/jobs/deadlines.js';

let app: FastifyInstance;
let admin: pg.Pool;
const RANDOM = '9f9f9f9f-0000-4000-8000-000000000001';
const LONG = 'Motivazione articolata di prova, oltre i trenta caratteri richiesti.';

async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
async function openTask(subjectId: string, category: string) {
  const [t] = await sql(`select id, assignee_id from tasks where status = 'open' and subject_id = $1 and category = $2`, [subjectId, category]);
  return t as { id: string; assignee_id: string } | undefined;
}
async function uploadDoc(engagementId: string, user: string, title = 'Procedura del controllo (prova)') {
  const mp = multipart({ title }, { name: 'procedura.txt', content: Buffer.from('Documento di prova (fittizio).\n') });
  const res = await app.inject({ method: 'POST', url: `/api/v1/audit/engagements/${engagementId}/documents`, headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
const eng = async (id: string, user = USER.elena) => (await call(app, 'GET', `/audit/engagements/${id}`, user)).body;

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
  await upgradeOversight(TEST_ADMIN_DB, TEST_STORAGE);
  // la storia dimostrativa arriva al 2 dicembre 2026
  setReferenceDate('2026-12-03');
  const log = await upgradeAssurance(TEST_ADMIN_DB, TEST_STORAGE);
  expect(log.join(' | ')).toMatch(/VER-2026-002/);
  expect((await upgradeAssurance(TEST_ADMIN_DB, TEST_STORAGE)).join(' | ')).toMatch(/già presenti/); // idempotente, non distruttivo
});
afterAll(async () => {
  await admin?.end();
  await app?.close();
});

describe('Seed dimostrativo e presidio spento', () => {
  it('Alfa: scenario V.11 con le ID fisse del mock', async () => {
    const an = await eng(AU.engAnalisi);
    expect(an).toMatchObject({ code: 'VER-2026-001', status: 'follow_up', verificationType: 'second_party' });
    const obs = (await call(app, 'GET', `/audit/findings/${AU.findingObs}`, USER.marco)).body;
    expect(obs).toMatchObject({ status: 'awaiting_decision', decisionDueDate: '2026-05-15', overdue: true, grade: 'observation' });
    const [nc] = await sql(`select status, verified_by, owner_id from actions where id = $1`, [AU.findingNc]);
    expect(nc).toMatchObject({ status: 'closed', verified_by: USER.elena, owner_id: USER.marco });
    const cv = await eng(AU.engCv);
    expect(cv).toMatchObject({ code: 'VER-2026-002', status: 'criteria', kind: 'oversight_effectiveness' });
    const plan = (await call(app, 'GET', `/audit/plans/${AU.plan2027}`, USER.elena)).body;
    expect(plan).toMatchObject({ year: 2027, status: 'draft' });
    expect(plan.items.find((i: any) => i.systemId === SYSTEM.selezioneCv).engagement.id).toBe(AU.engCv);
    expect(await openTask(AU.plan2027, 'audit_plan')).toMatchObject({ id: AU.taskPropose, assignee_id: USER.elena });
  });

  it('Beta (presidio spento): 409 MODULE_INACTIVE ovunque, senza il canarino; niente blocco in dashboard', async () => {
    for (const [m, u, b] of [
      ['GET', '/audit/overview', undefined],
      ['GET', `/audit/plans/${AU.planBeta}`, undefined],
      ['POST', '/audit/plans', { year: 2028 }],
      ['GET', `/systems/${SYSTEM.betaChatbot}/assurance`, undefined],
    ] as const) {
      const r = await call(app, m, u, USER.anna, b);
      expect(r.status, `${m} ${u}`).toBe(409);
      expect(r.body.error).toMatchObject({ code: 'MODULE_INACTIVE', details: { module: 'assurance' } });
      expect(r.raw).not.toContain('CANARY');
    }
    expect((await call(app, 'GET', '/dashboard', USER.anna)).body.assurance).toBeNull();
    expect((await call(app, 'GET', '/modules', USER.fserra)).body.find((m: any) => m.key === 'assurance')).toMatchObject({ active: true, requiresSecondApproval: true });
  });
});

describe('Isolamento e ruoli', () => {
  it('ID di Beta (anche annidati) = stessa risposta di un ID inesistente: 404', async () => {
    const [betaItem] = await sql(`select id from audit_plan_items where plan_id = $1 limit 1`, [AU.planBeta]);
    const pairs: [string, string][] = [
      [`/audit/plans/${AU.planBeta}`, `/audit/plans/${RANDOM}`],
      [`/systems/${SYSTEM.betaChatbot}/assurance`, `/systems/${RANDOM}/assurance`],
    ];
    for (const [a, b] of pairs) {
      const ra = await call(app, 'GET', a, USER.fserra);
      const rb = await call(app, 'GET', b, USER.fserra);
      expect(ra.status).toBe(404);
      expect(ra.body.error.code).toBe(rb.body.error.code);
      expect(ra.raw).not.toContain('CANARY');
    }
    const nested = await call(app, 'PATCH', `/audit/plans/${AU.plan2027}/items/${betaItem.id}`, USER.elena, { quarter: 'q2' });
    expect(nested.status).toBe(404);
    expect((await call(app, 'GET', `/audit/engagements/${RANDOM}`, USER.fserra)).status).toBe(404);
    expect((await call(app, 'GET', `/audit/findings/${RANDOM}`, USER.fserra)).status).toBe(404);
    const team = await call(app, 'POST', `/audit/engagements/${AU.engCv}/team`, USER.elena, { userId: USER.marta });
    expect(team.status).toBe(400);
  });

  it('ruoli: board solo il piano, HR e acquisti nulla, owner solo i propri impieghi', async () => {
    expect((await call(app, 'GET', `/audit/plans/${AU.plan2027}`, USER.roberto)).status).toBe(200);
    expect((await call(app, 'GET', `/audit/engagements/${AU.engCv}`, USER.roberto)).status).toBe(403);
    expect((await call(app, 'GET', `/audit/findings/${AU.findingObs}`, USER.roberto)).status).toBe(403);
    expect((await call(app, 'GET', '/audit/overview', USER.davide)).status).toBe(403);
    expect((await call(app, 'GET', '/audit/overview', USER.chiara)).status).toBe(403);
    expect((await call(app, 'GET', `/audit/plans/${AU.plan2027}`, USER.giulia)).status).toBe(403);
    expect((await call(app, 'GET', `/audit/engagements/${AU.engAnalisi}`, USER.giulia)).status).toBe(404);
    expect((await call(app, 'GET', `/audit/engagements/${AU.engCv}`, USER.giulia)).status).toBe(200);
    expect((await call(app, 'GET', '/dashboard', USER.davide)).body.assurance).toBeNull();
    const d = (await call(app, 'GET', '/dashboard', USER.fserra)).body.assurance;
    expect(d).toMatchObject({ year: 2027, findings: { awaitingDecision: 1, overdue: 1 } });
  });

  it('schemi chiusi e campi del server: 400', async () => {
    expect((await call(app, 'POST', '/audit/plans', USER.elena, { year: 2028, extra: 1 })).status).toBe(400);
    expect((await call(app, 'POST', '/audit/plans', USER.elena, { year: 2025 })).status).toBe(400);
    expect((await call(app, 'PUT', `/audit/plans/${AU.plan2027}/resources`, USER.elena, { internalDays: 10, externalDays: 5, coverage: 1 })).status).toBe(400);
    expect((await call(app, 'POST', `/audit/findings/${AU.findingObs}/decision`, USER.marco, { decision: 'action', dueDate: '2027-01-10', rationale: 'Correggo il registro.', countable: true })).status).toBe(400);
    expect((await call(app, 'PUT', `/audit/engagements/${AU.engCv}/sample`, USER.elena, { strata: [{ stratum: 'ordinary', size: 5 }], techniques: ['document_review'] })).status).toBe(400);
  });

  it('il perimetro non si restringe: DELETE di una riga del piano → 405', async () => {
    const [item] = await sql(`select id from audit_plan_items where plan_id = $1 limit 1`, [AU.plan2027]);
    const r = await call(app, 'DELETE', `/audit/plans/${AU.plan2027}/items/${item.id}`, USER.elena);
    expect(r.status).toBe(405);
    expect(r.body.error.code).toBe('PERIMETER_RESTRICTION_NOT_ALLOWED');
  });
});

describe('Indipendenza', () => {
  it('il CAIO non conduce verifiche: 403 INDEPENDENCE_CONFLICT con il motivo', async () => {
    const r = await call(app, 'POST', '/audit/engagements', USER.fserra, { systemId: SYSTEM.sistema007, windowFrom: '2026-12-14', windowTo: '2026-12-18' });
    expect(r.status).toBe(403);
    expect(r.body.error).toMatchObject({ code: 'INDEPENDENCE_CONFLICT', details: { conflicts: [{ kind: 'governs_the_programme' }] } });
  });

  it('coinvolgimento registrato (Elena sul sistema 007): 403 con la data', async () => {
    const r = await call(app, 'POST', '/audit/engagements', USER.elena, { systemId: SYSTEM.sistema007, windowFrom: '2026-12-14', windowTo: '2026-12-18' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('INDEPENDENCE_CONFLICT');
    expect(r.body.error.details.conflicts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'approver', date: '2026-03-03' })]));
  });

  it('squadra: Laura (parere sulla classificazione) bloccata, il tentativo resta nella storia', async () => {
    const r = await call(app, 'POST', `/audit/engagements/${AU.engCv}/team`, USER.elena, { userId: USER.laura });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('INDEPENDENCE_CONFLICT');
    const rows = await sql(`select action from audit_events where entity_id = $1 and action = 'audit.independence_conflict'`, [AU.engCv]);
    expect(rows).toHaveLength(1);
    expect((await eng(AU.engCv)).team).toEqual([]);
  });

  it('finestra nel passato o più lunga di un anno: 400', async () => {
    expect((await call(app, 'POST', '/audit/engagements', USER.elena, { systemId: SYSTEM.forecastVendite, windowFrom: '2026-11-01', windowTo: '2026-12-18' })).status).toBe(400);
    expect((await call(app, 'POST', '/audit/engagements', USER.elena, { systemId: SYSTEM.forecastVendite, windowFrom: '2026-12-14', windowTo: '2028-01-18' })).status).toBe(400);
  });
});

describe('Verifica di effettività su Selezione CV (VER-2026-002), dal passo «Criteri» alla chiusura', () => {
  const docs: string[] = [];
  const ids: Record<string, string> = {};

  it('criteri comunicati: 409 su VER-2026-001; gate del passo: 409 finché non sono comunicati', async () => {
    const locked = await call(app, 'PUT', `/audit/engagements/${AU.engAnalisi}/criteria`, USER.elena, { criteria: [{ description: 'Criterio aggiunto dopo la comunicazione', expectedEvidence: 'Documento' }] });
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe('CRITERIA_COMMUNICATED');
    const g = await call(app, 'POST', `/tasks/${AU.taskCvCriteria}/complete`, USER.elena, {});
    expect(g.status).toBe(409);
    expect(g.body.error.code).toBe('GATE_NOT_SATISFIED');
  });

  it('comunica, campione, completa il passo → lavoro sul campo', async () => {
    expect((await call(app, 'POST', `/audit/engagements/${AU.engCv}/criteria/communicate`, USER.elena, {})).status).toBe(200);
    expect((await call(app, 'POST', `/audit/engagements/${AU.engCv}/criteria/communicate`, USER.elena, {})).status).toBe(409);
    const s = await call(app, 'PUT', `/audit/engagements/${AU.engCv}/sample`, USER.elena, {
      strata: [
        { stratum: 'ordinary', size: 20, selectionRule: 'Esclusioni estratte a caso dal mese' },
        { stratum: 'edge', size: 5, selectionRule: 'Esclusioni con punteggio tra 38 e 40' },
      ],
      techniques: ['document_review', 'real_case_test'],
    });
    expect(s.status).toBe(200);
    expect((await call(app, 'POST', `/tasks/${AU.taskCvCriteria}/complete`, USER.elena, {})).status).toBe(200);
    expect((await eng(AU.engCv)).status).toBe('fieldwork');
  });

  it('documenti ed esiti (con prova; nota per i non soddisfatti)', async () => {
    for (const t of ['Procedura del controllo', 'Tempi d’esame del mese']) {
      const r = await uploadDoc(AU.engCv, USER.elena, t);
      expect(r.status).toBe(201);
      docs.push(r.body.documentId);
    }
    const crit = (await eng(AU.engCv)).criteria.map((c: any) => c.key) as string[];
    expect(crit).toHaveLength(10);
    const noProof = await call(app, 'PUT', `/audit/engagements/${AU.engCv}/criteria/OV-1/outcome`, USER.elena, { outcome: 'met', evidenceDocumentIds: [] });
    expect(noProof.status).toBe(400);
    const foreign = await call(app, 'PUT', `/audit/engagements/${AU.engCv}/criteria/OV-1/outcome`, USER.elena, { outcome: 'met', evidenceDocumentIds: [AU.docs[0]] });
    expect(foreign.status).toBe(400);
    for (const k of crit) {
      const notMet = k === 'OV-5' || k === 'OV-4';
      const r = await call(app, 'PUT', `/audit/engagements/${AU.engCv}/criteria/${k}/outcome`, USER.elena, { outcome: notMet ? 'not_met' : 'met', evidenceDocumentIds: [docs[notMet ? 1 : 0]], note: notMet ? 'Tempi mediani di 9 secondi contro 45 stimati.' : null });
      expect(r.status, k).toBe(200);
    }
    const ts = await openTask(AU.engCv, 'audit_step_fieldwork');
    expect((await call(app, 'POST', `/tasks/${ts!.id}/complete`, USER.elena, {})).status).toBe(200);
    expect((await eng(AU.engCv)).status).toBe('reporting');
  });

  it('rapporto: gate (criteri non soddisfatti senza rilievo), rilievi solo su criteri dichiarati, ritiro della bozza', async () => {
    const g = await call(app, 'POST', `/audit/engagements/${AU.engCv}/report`, USER.elena, { conclusions: 'Conclusioni di prova abbastanza lunghe.', effectivenessJudgement: 'effective_with_findings' });
    expect(g.status).toBe(409);
    expect(g.body.error.code).toBe('GATE_NOT_SATISFIED');
    const undeclared = await call(app, 'POST', `/audit/engagements/${AU.engCv}/findings`, USER.elena, { criterionKey: 'C-99', title: 'Rilievo fuori criterio', fact: 'Un fatto qualunque trovato sul campo.', evidenceDocumentIds: [docs[0]], grade: 'observation', proposedClosureCriterion: 'Chiusura di prova' });
    expect(undeclared.status).toBe(400);
    expect(undeclared.body.error.code).toBe('CRITERION_NOT_DECLARED');
    const f5 = await call(app, 'POST', `/audit/engagements/${AU.engCv}/findings`, USER.elena, { criterionKey: 'OV-5', title: 'Tempo d’esame troppo breve', fact: 'La mediana del tempo d’esame è 9 secondi contro i 45 stimati.', evidenceDocumentIds: [docs[1]], grade: 'nc', proposedClosureCriterion: 'Mediana del tempo d’esame entro il minimo stimato per un mese' });
    expect(f5.status).toBe(201);
    expect(f5.body.finding.isLegalBreach).toBe(true);
    ids.legal = f5.body.finding.id;
    const tmp = await call(app, 'POST', `/audit/engagements/${AU.engCv}/findings`, USER.elena, { criterionKey: 'OV-4', title: 'Bozza da ritirare', fact: 'Bozza scritta per errore e poi ritirata.', evidenceDocumentIds: [docs[1]], grade: 'improvement', proposedClosureCriterion: 'Nessuna, è una bozza' });
    expect(tmp.status).toBe(201);
    expect((await call(app, 'DELETE', `/audit/findings/${tmp.body.finding.id}`, USER.elena)).status).toBe(204);
    expect((await call(app, 'GET', `/audit/findings/${tmp.body.finding.id}`, USER.elena)).status).toBe(404);
    const f4 = await call(app, 'POST', `/audit/engagements/${AU.engCv}/findings`, USER.elena, { criterionKey: 'OV-4', title: 'Obiettivo per turno oltre la capacità', fact: 'L’obiettivo di 600 casi per turno supera la capacità di esame reale.', evidenceDocumentIds: [docs[1]], grade: 'observation', proposedClosureCriterion: 'Obiettivo per turno entro la capacità, comunicato' });
    expect(f4.status).toBe(201);
    ids.obs = f4.body.finding.id;
  });

  it('le bozze dei rilievi restano della squadra: non le vede l’owner, né in storia né nel registro', async () => {
    const h = (await eng(AU.engCv, USER.giulia)).history.map((x: any) => x.action);
    expect(h).not.toContain('audit.finding_drafted');
    expect(h).not.toContain('audit.finding_withdrawn');
    const t = await call(app, 'GET', `/systems/${SYSTEM.selezioneCv}/audit-trail?limit=100`, USER.giulia);
    expect(t.status).toBe(200);
    expect(t.body.items.map((x: any) => x.action)).not.toContain('audit.finding_drafted');
    const te = await call(app, 'GET', `/systems/${SYSTEM.selezioneCv}/audit-trail?limit=100`, USER.elena);
    expect(te.body.items.map((x: any) => x.action)).toContain('audit.finding_drafted');
  });

  it('prima del rapporto la verifica anticipata rimanda alla verifica (engagementId)', async () => {
    const r = await call(app, 'GET', `/decision-points/${PT.cv01}`, USER.fserra);
    const p = r.body.decisionPoint ?? r.body;
    expect(p.earlyVerification.engagementId).toBe(AU.engCv);
    expect(p.effectiveness).toBeNull();
  });

  it('rapporto emesso: rilievi → azioni da decidere, verifica anticipata eseguita, effettività sul punto', async () => {
    const r = await call(app, 'POST', `/audit/engagements/${AU.engCv}/report`, USER.elena, { conclusions: 'Il controllo esiste ma il tempo d’esame è insufficiente.', limitations: 'Solo dati aggregati.', effectivenessJudgement: 'effective_with_findings' });
    expect(r.status).toBe(200);
    expect(r.body.engagement.status).toBe('follow_up');
    const acts = await sql(`select id, status, owner_id, origin_type from actions where id = any($1)`, [[ids.legal, ids.obs]]);
    expect(acts).toHaveLength(2);
    for (const a of acts) expect(a).toMatchObject({ status: 'awaiting_decision', owner_id: USER.giulia, origin_type: 'audit_finding' });
    const [early] = await sql(`select status from actions where id = (select origin_ref from audit_engagements where id = $1)`, [AU.engCv]);
    expect(early.status).toBe('declared_done');
    const pr = await call(app, 'GET', `/decision-points/${PT.cv01}`, USER.fserra);
    const p = pr.body.decisionPoint ?? pr.body;
    expect(p.effectiveness).toMatchObject({ outcome: 'effective_with_findings', engagementId: AU.engCv });
    // il rapporto emesso non si riscrive (trigger)
    await expect(sql(`update audit_engagements set conclusions = 'altro' where id = $1`, [AU.engCv])).rejects.toThrow();
  });

  it('SoD-AUD-3: chi verifica non decide; il rischio lo accetta il CAIO e mai su un obbligo di legge', async () => {
    const own = await call(app, 'POST', `/audit/findings/${ids.obs}/decision`, USER.elena, { decision: 'action', ownerId: USER.giulia, dueDate: '2027-01-15', rationale: 'Decido io sul mio rilievo.' });
    expect(own.status).toBe(403);
    expect(own.body.error).toMatchObject({ code: 'SEGREGATION_OF_DUTIES', details: { rule: 'SoD-AUD-3' } });
    expect((await call(app, 'POST', `/audit/findings/${ids.obs}/decision`, USER.giulia, { decision: 'risk_acceptance', until: '2027-03-01', rationale: LONG })).status).toBe(403);
    const legal = await call(app, 'POST', `/audit/findings/${ids.legal}/decision`, USER.fserra, { decision: 'risk_acceptance', until: '2027-03-01', rationale: LONG });
    expect(legal.status).toBe(409);
    expect(legal.body.error.code).toBe('LEGAL_BREACH_NOT_ACCEPTABLE');
  });

  it('non pertinenza: 202 e valutazione dell’auditor; respinta → nuova decisione', async () => {
    const short = await call(app, 'POST', `/audit/findings/${ids.obs}/decision`, USER.giulia, { decision: 'not_pertinent', rationale: 'Troppo breve.' });
    expect(short.status).toBe(400);
    const np = await call(app, 'POST', `/audit/findings/${ids.obs}/decision`, USER.giulia, { decision: 'not_pertinent', rationale: LONG });
    expect(np.status).toBe(202);
    expect(np.body.taskId).toBeTruthy();
    expect((await call(app, 'POST', `/tasks/${np.body.taskId}/complete`, USER.elena, {})).body.error.code).toBe('COMPLETE_FROM_OBJECT');
    expect((await call(app, 'POST', `/audit/findings/${ids.obs}/decision`, USER.giulia, { decision: 'action', dueDate: '2027-01-15', rationale: 'Ci ripenso e correggo.' })).status).toBe(409);
    expect((await call(app, 'POST', `/audit/findings/${ids.obs}/pertinence`, USER.giulia, { accept: true, rationale: 'Mi do ragione da sola.' })).status).toBe(403);
    const rej = await call(app, 'POST', `/audit/findings/${ids.obs}/pertinence`, USER.elena, { accept: false, rationale: 'Il criterio OV-4 è stato dichiarato e comunicato.' });
    expect(rej.status).toBe(200);
    expect(await openTask(ids.obs, 'audit_finding_decision')).toMatchObject({ assignee_id: USER.giulia });
  });

  it('decisione «azione»: scadenza entro il termine del grado (400 con il massimo), poi verificatore = chi ha condotto', async () => {
    const far = await call(app, 'POST', `/audit/findings/${ids.legal}/decision`, USER.giulia, { decision: 'action', ownerId: USER.giulia, dueDate: '2028-06-01', rationale: 'Riportiamo i tempi entro il minimo.' });
    expect(far.status).toBe(400);
    expect(far.body.error.details.max).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const past = await call(app, 'POST', `/audit/findings/${ids.legal}/decision`, USER.giulia, { decision: 'action', ownerId: USER.giulia, dueDate: '2026-11-01', rationale: 'Riportiamo i tempi entro il minimo.' });
    expect(past.status).toBe(400);
    const auditorOwner = await call(app, 'POST', `/audit/findings/${ids.legal}/decision`, USER.giulia, { decision: 'action', ownerId: USER.elena, dueDate: '2027-01-31', rationale: 'Riportiamo i tempi entro il minimo.' });
    expect(auditorOwner.status).toBe(400);
    for (const id of [ids.legal, ids.obs]) {
      const ok = await call(app, 'POST', `/audit/findings/${id}/decision`, USER.giulia, { decision: 'action', ownerId: USER.giulia, dueDate: '2027-01-31', rationale: 'Riportiamo i tempi entro il minimo.' });
      expect(ok.status, id).toBe(200);
    }
    const [a] = await sql(`select status, verifier_id, original_due_date from actions where id = $1`, [ids.legal]);
    expect(a).toMatchObject({ status: 'open', verifier_id: USER.elena, original_due_date: '2027-01-31' });
    // l'azione da rilievo la verifica solo un auditor
    const view = (await call(app, 'GET', `/actions/${ids.legal}`, USER.giulia)).body;
    expect(view.action?.auditFindingId ?? view.auditFindingId).toBe(ids.legal);
  });

  it('seguito: ogni rilievo deciso → la verifica si chiude', async () => {
    const t = await openTask(AU.engCv, 'audit_step_follow_up');
    expect((await call(app, 'POST', `/tasks/${t!.id}/complete`, USER.elena, {})).status).toBe(200);
    expect((await eng(AU.engCv)).status).toBe('closed');
  });
});

describe('Verifica a richiesta su Forecast Vendite: squadra dopo i criteri (A15), richieste di prove', () => {
  let id = '';
  it('creazione (201, codice progressivo, passo «Indipendenza»), dichiarazione, passo completato', async () => {
    const r = await call(app, 'POST', '/audit/engagements', USER.elena, { systemId: SYSTEM.forecastVendite, windowFrom: '2026-12-14', windowTo: '2026-12-23' });
    expect(r.status).toBe(201);
    id = r.body.engagement.id;
    expect(r.body.engagement).toMatchObject({ code: 'VER-2026-003', status: 'independence' });
    const future = await call(app, 'POST', `/audit/engagements/${id}/independence`, USER.elena, { otherLinks: 'nessuno', competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna di prova', dataAccessDatedAt: '2026-12-20' });
    expect(future.status).toBe(400);
    const d = await call(app, 'POST', `/audit/engagements/${id}/independence`, USER.elena, { otherLinks: 'nessuno', competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna di prova', dataAccessDatedAt: '2026-12-01' });
    expect(d.status).toBe(200);
    expect(d.body.declaration.outcome).toBe('independent');
    expect((await call(app, 'POST', `/audit/engagements/${id}/independence`, USER.elena, { otherLinks: 'nessuno', competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna di prova', dataAccessDatedAt: '2026-12-01' })).status).toBe(409);
    const t = await openTask(id, 'audit_step_independence');
    expect((await call(app, 'POST', `/tasks/${t!.id}/complete`, USER.elena, {})).status).toBe(200);
    expect((await eng(id)).status).toBe('criteria');
  });

  it('un membro aggiunto al passo «Criteri» riporta la verifica a «Indipendenza» finché non dichiara', async () => {
    const r = await call(app, 'POST', `/audit/engagements/${id}/team`, USER.elena, { userId: USER.paolo });
    expect(r.status).toBe(201);
    expect((await eng(id)).status).toBe('independence');
    const t = await openTask(id, 'audit_step_independence');
    const g = await call(app, 'POST', `/tasks/${t!.id}/complete`, USER.elena, {});
    expect(g.status).toBe(409);
    expect((await call(app, 'POST', `/audit/engagements/${id}/independence`, USER.paolo, { otherLinks: 'nessuno', competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna di prova', dataAccessDatedAt: '2026-12-02' })).status).toBe(200);
    expect((await call(app, 'POST', `/tasks/${t!.id}/complete`, USER.elena, {})).status).toBe(200);
  });

  it('richiesta di prove al responsabile: carica solo per la richiesta aperta a lui, che si chiude', async () => {
    const past = await call(app, 'POST', `/audit/engagements/${id}/evidence-requests`, USER.elena, { title: 'Report delle previsioni', dueDate: '2026-11-01' });
    expect(past.status).toBe(400);
    expect((await uploadDoc(id, USER.sara)).status).toBe(403);
    const r = await call(app, 'POST', `/audit/engagements/${id}/evidence-requests`, USER.elena, { title: 'Report delle previsioni del trimestre', dueDate: '2026-12-15' });
    expect(r.status).toBe(201);
    expect(await openTask(id, 'audit_evidence_request')).toMatchObject({ id: r.body.taskId, assignee_id: USER.sara });
    expect((await call(app, 'POST', `/tasks/${r.body.taskId}/complete`, USER.sara, {})).body.error.code).toBe('COMPLETE_FROM_OBJECT');
    expect((await uploadDoc(id, USER.sara, 'Report del trimestre')).status).toBe(201);
    expect(await openTask(id, 'audit_evidence_request')).toBeUndefined();
    expect((await uploadDoc(id, USER.sara)).status).toBe(403);
  });

  it('registro dell’organizzazione: l’auditor vede le voci delle verifiche; chi non vede la verifica no', async () => {
    const all = await call(app, 'GET', '/audit-trail?limit=100', USER.elena);
    expect(all.status).toBe(200);
    expect(all.body.items.some((x: any) => x.action === 'audit.engagement_created')).toBe(true);
    const sys = await call(app, 'GET', `/systems/${SYSTEM.forecastVendite}/audit-trail?limit=100`, USER.davide);
    if (sys.status === 200) expect(sys.body.items.some((x: any) => String(x.action).startsWith('audit.'))).toBe(false);
  });
});

describe('Piano 2027: proposta e approvazione', () => {
  it('gate della proposta: risorse mancanti → 409; spostamento senza motivo → 400', async () => {
    const g = await call(app, 'POST', `/tasks/${AU.taskPropose}/complete`, USER.elena, {});
    expect(g.status).toBe(409);
    expect(g.body.error.code).toBe('GATE_NOT_SATISFIED');
    const [item] = await sql(`select id from audit_plan_items where plan_id = $1 and computed_rank = 1`, [AU.plan2027]);
    expect((await call(app, 'PATCH', `/audit/plans/${AU.plan2027}/items/${item.id}`, USER.elena, { adoptedRank: 3 })).status).toBe(400);
    expect((await call(app, 'PUT', `/audit/plans/${AU.plan2027}/resources`, USER.giulia, { internalDays: 30, externalDays: 10 })).status).toBe(403);
    const r = await call(app, 'PUT', `/audit/plans/${AU.plan2027}/resources`, USER.elena, { internalDays: 30, externalDays: 10 });
    expect(r.status).toBe(200);
    expect(r.body.coverage.daysAvailable).toBe(40);
  });

  it('proposta → approvazione al board; SoD-AUD-2: chi propone non approva (403 con la regola)', async () => {
    expect((await call(app, 'POST', `/tasks/${AU.taskPropose}/complete`, USER.elena, {})).status).toBe(200);
    const ap = await openTask(AU.plan2027, 'audit_plan_approval');
    expect(ap).toMatchObject({ assignee_id: USER.roberto });
    await sql(`update tasks set assignee_id = $1 where id = $2`, [USER.elena, ap!.id]);
    const sod = await call(app, 'POST', `/tasks/${ap!.id}/decision`, USER.elena, { action: 'approve', rationale: 'Approvo il mio piano.' });
    expect(sod.status).toBe(403);
    expect(sod.body.error.details.rule).toBe('SoD-AUD-2');
    await sql(`update tasks set assignee_id = $1 where id = $2`, [USER.roberto, ap!.id]);
    const ok = await call(app, 'POST', `/tasks/${ap!.id}/decision`, USER.roberto, { action: 'approve', rationale: 'Piano proporzionato alle risorse indicate.' });
    expect(ok.status).toBe(200);
    const plan = (await call(app, 'GET', `/audit/plans/${AU.plan2027}`, USER.roberto)).body;
    expect(plan.status).toBe('approved');
    expect(plan.approvalMode).toBe('board');
  });
});

describe('Lavori automatici (giro delle scadenze)', () => {
  it('escalation del rilievo senza decisione: una volta sola, il CAIO informato', async () => {
    const { db, pool } = createDb(TEST_DB);
    try {
      const r1 = await runDeadlineJob(db, { at: new Date('2026-12-04T07:00:00Z'), tenantId: TENANT.alfa });
      expect(r1.failed).toEqual([]);
      await runDeadlineJob(db, { at: new Date('2026-12-04T08:00:00Z'), tenantId: TENANT.alfa });
    } finally {
      await pool.end();
    }
    const ev = await sql(`select id from audit_events where entity_id = $1 and action = 'finding.decision_overdue'`, [AU.findingObs]);
    expect(ev).toHaveLength(1);
    const [f] = await sql(`select escalated_at from audit_findings where id = $1`, [AU.findingObs]);
    expect(f.escalated_at).not.toBeNull();
  });

  it('accettazione del rischio scaduta: il rilievo torna da decidere con una nuova attività', async () => {
    const acc = await call(app, 'POST', `/audit/findings/${AU.findingObs}/decision`, USER.fserra, { decision: 'risk_acceptance', until: '2026-12-10', rationale: LONG });
    expect(acc.status).toBe(200);
    const today = await call(app, 'POST', `/audit/findings/${AU.findingObs}/decision`, USER.fserra, { decision: 'risk_acceptance', until: '2026-12-10', rationale: LONG });
    expect(today.status).toBe(409);
    const { db, pool } = createDb(TEST_DB);
    try {
      expect((await runDeadlineJob(db, { at: new Date('2026-12-11T07:00:00Z'), tenantId: TENANT.alfa })).failed).toEqual([]);
    } finally {
      await pool.end();
    }
    const [a] = await sql(`select status from actions where id = $1`, [AU.findingObs]);
    expect(a.status).toBe('awaiting_decision');
    expect(await openTask(AU.findingObs, 'audit_finding_decision')).toBeTruthy();
    expect(await sql(`select id from audit_events where entity_id = $1 and action = 'finding.risk_acceptance_expired'`, [AU.findingObs])).toHaveLength(1);
  });
});
