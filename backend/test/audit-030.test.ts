/**
 * audit-0.3.0 / sorv-0.2.3 — correzioni della revisione di sicurezza (docs/sicurezza/06-verifica-owasp.md):
 * T-181 (ciclo del custode), T-182 (TLS verso il database, analisi come pg), T-183 (legami dichiarati: valutazione di
 * una persona ammessa, registro dei coinvolgimenti), T-184 (criteri di legge non si tolgono, segno dal server), T-185
 * (nessuno accetta il rischio su ciò di cui risponde), T-186 («ricorrente» riapre il rilievo), T-187 (scritture
 * serializzate e quote in parallelo), T-188 (non pertinenza atomica) e osservazioni del revisore (persone disattivate,
 * corpo della verifica, accept-risk da domani, perimetro del piano, trigger del piano approvato).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, multipart, SYSTEM, TENANT, TEST_ADMIN_DB, TEST_STORAGE, USER } from './helpers.js';
import { upgradeOversight } from '../src/seed/oversight-demo.js';
import { upgradeAssurance } from '../src/seed/assurance-demo.js';
import { ASSURANCE_IDS as AU } from '../src/seed/assurance.js';
import { setReferenceDate } from '../src/util/dates.js';
import { dbUrlProblems } from '../src/config.js';
import { currentPlan } from '../src/assurance/model.js';

let app: FastifyInstance;
let admin: pg.Pool;
const WIN = { windowFrom: '2026-12-10', windowTo: '2026-12-20' };
const decl = (o: Record<string, unknown> = {}) => ({ otherLinks: 'nessuno', competence: 'adequate', dataAccessTitle: 'internal_designation', dataAccessReference: 'Designazione interna del 30 novembre 2026', dataAccessDatedAt: '2026-11-30', ...o });
const LINKS = 'Sono sposata con la responsabile dell’impiego e ho un interesse economico nel fornitore.';

async function sql(q: string, params: unknown[] = []) {
  return (await admin.query(q, params)).rows;
}
const eng = async (id: string, user = USER.elena) => (await call(app, 'GET', `/audit/engagements/${id}`, user)).body;
const code = (r: { body: any }) => r.body?.error?.code as string | undefined;
const fld = (r: { status: number; body: any }) => `${r.status}:${r.body?.error?.details?.field ?? r.body?.error?.code ?? ''}`;
const complete = (task: string, user = USER.elena) => call(app, 'POST', `/tasks/${task}/complete`, user, {});
async function upload(engagementId: string, user: string, title = 'Prova del lavoro sul campo') {
  const mp = multipart({ title }, { name: 'prova.txt', content: Buffer.from(`Prova ${title}\n`) });
  const res = await app.inject({ method: 'POST', url: `/api/v1/audit/engagements/${engagementId}/documents`, headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
async function proof(actionId: string, user: string, text = 'Registro aggiornato') {
  const mp = multipart({}, { name: 'prova.txt', content: Buffer.from(`${text}\n`) });
  const res = await app.inject({ method: 'POST', url: `/api/v1/actions/${actionId}/proofs`, headers: { 'x-demo-user': user, 'content-type': mp.contentType }, payload: mp.payload });
  return { status: res.statusCode, body: JSON.parse(res.body) };
}
async function newEng(systemId: string) {
  const r = await call(app, 'POST', '/audit/engagements', USER.elena, { systemId, ...WIN });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.engagement.id as string;
}
type Drive = { stopAt?: 'criteria' | 'fieldwork' | 'reporting'; team?: string[]; replaceCriteria?: { description: string; expectedEvidence: string }[]; notMet?: (v: any) => string[]; findings?: Record<string, unknown>[] };
async function drive(E: string, o: Drive = {}) {
  let v = await eng(E);
  if (v.status === 'independence') {
    for (const u of o.team ?? []) expect((await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: u })).status).toBe(201);
    for (const u of [USER.elena, ...(o.team ?? [])]) expect((await call(app, 'POST', `/audit/engagements/${E}/independence`, u, decl())).status).toBe(200);
    expect((await complete(v.stepTaskId)).status).toBe(200);
    v = await eng(E);
  }
  if (o.stopAt === 'criteria') return { v, findings: [] as string[], doc: undefined as string | undefined };
  if (o.replaceCriteria) expect((await call(app, 'PUT', `/audit/engagements/${E}/criteria`, USER.elena, { criteria: o.replaceCriteria })).status).toBe(200);
  expect((await call(app, 'POST', `/audit/engagements/${E}/criteria/communicate`, USER.elena, {})).status).toBe(200);
  expect((await call(app, 'PUT', `/audit/engagements/${E}/sample`, USER.elena, { strata: [{ stratum: 'ordinary', size: 5, selectionRule: 'Casi a caso del mese' }], techniques: ['document_review', 'interview'] })).status).toBe(200);
  v = await eng(E);
  expect((await complete(v.stepTaskId)).status).toBe(200);
  v = await eng(E);
  if (o.stopAt === 'fieldwork') return { v, findings: [] as string[], doc: undefined as string | undefined };
  const d = await upload(E, USER.elena);
  expect(d.status).toBe(201);
  const doc = d.body.documentId as string;
  const nm = o.notMet?.(v) ?? [];
  for (const c of v.criteria) {
    const r = await call(app, 'PUT', `/audit/engagements/${E}/criteria/${encodeURIComponent(c.key)}/outcome`, USER.elena, nm.includes(c.key) ? { outcome: 'not_met', evidenceDocumentIds: [doc], note: 'Mancano le prove del criterio.' } : { outcome: 'met', evidenceDocumentIds: [doc] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  v = await eng(E);
  expect((await complete(v.stepTaskId)).status).toBe(200);
  v = await eng(E);
  if (o.stopAt === 'reporting') return { v, findings: [] as string[], doc };
  const findings: string[] = [];
  for (const f of o.findings ?? []) {
    const r = await call(app, 'POST', `/audit/engagements/${E}/findings`, USER.elena, { criterionKey: nm[0], evidenceDocumentIds: [doc], fact: 'Fatto riscontrato durante la verifica di prova, con la prova collegata.', proposedClosureCriterion: 'Misura applicata e documentata', title: 'Rilievo di prova', grade: 'nc', ...f });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    findings.push(r.body.finding.id);
  }
  const rep = await call(app, 'POST', `/audit/engagements/${E}/report`, USER.elena, { conclusions: 'Conclusioni della verifica di prova: vedi i rilievi.' });
  expect(rep.status, JSON.stringify(rep.body)).toBe(200);
  return { v: await eng(E), findings, doc };
}

beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
  await upgradeOversight(TEST_ADMIN_DB, TEST_STORAGE);
  setReferenceDate('2026-12-03');
  await upgradeAssurance(TEST_ADMIN_DB, TEST_STORAGE);
});
afterAll(async () => {
  await admin?.end();
  await app?.close();
});

describe('T-183 legami dichiarati e registro dei coinvolgimenti', () => {
  it('«sì» + descrizione → da valutare; il passo resta bloccato; solo il CAIO senza conflitti ammette, con salvaguardie; storia e attività', async () => {
    const E = await newEng(SYSTEM.supportoClienti);
    expect((await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: USER.chiara })).status).toBe(201);
    // risposta incoerente: no + descrizione, sì + «nessuno»
    expect(fld(await call(app, 'POST', `/audit/engagements/${E}/independence`, USER.chiara, decl({ hasOtherLinks: false, otherLinks: LINKS })))).toBe('400:otherLinks');
    expect(fld(await call(app, 'POST', `/audit/engagements/${E}/independence`, USER.chiara, decl({ hasOtherLinks: true, otherLinks: 'nessuno' })))).toBe('400:otherLinks');
    const ch = await call(app, 'POST', `/audit/engagements/${E}/independence`, USER.chiara, decl({ hasOtherLinks: true, otherLinks: LINKS }));
    expect(ch.status).toBe(200);
    expect(ch.body.declaration).toMatchObject({ outcome: 'to_assess', hasOtherLinks: true });
    expect((await call(app, 'POST', `/audit/engagements/${E}/independence`, USER.elena, decl({ hasOtherLinks: false, otherLinks: null }))).status).toBe(200);
    const v = await eng(E);
    const gate = await complete(v.stepTaskId);
    expect([gate.status, code(gate)]).toEqual([409, 'GATE_NOT_SATISFIED']);
    // il testo dei legami: squadra e chi valuta sì, il responsabile verificato no
    const dOf = (x: any) => x.independence.declarations.find((d: any) => d.userId === USER.chiara);
    expect(dOf(v)).toMatchObject({ otherLinks: LINKS, effectiveOutcome: 'to_assess', hasOtherLinks: true });
    expect(dOf(v).assessors.map((a: any) => a.id)).toEqual([USER.fserra]);
    expect(dOf(await eng(E, USER.laura)).otherLinks).toBeNull();
    expect(dOf(await eng(E, USER.fserra)).otherLinks).toBe(LINKS);
    // attività di valutazione al CAIO, chiusa dall'oggetto
    const [t] = await sql(`select id, assignee_id from tasks where status = 'open' and category = 'audit_independence_assessment' and subject_id = $1`, [E]);
    expect(t.assignee_id).toBe(USER.fserra);
    expect(code(await complete(t.id, USER.fserra))).toBe('COMPLETE_FROM_OBJECT');
    const fv = await eng(E, USER.fserra);
    expect(fv.nextStep.primaryAction).toMatchObject({ kind: 'assess_independence', userId: USER.chiara });
    expect(fv.permissions.canAssessIndependence).toBe(true);
    const assess = (user: string, body: Record<string, unknown>) => call(app, 'POST', `/audit/engagements/${E}/independence/${USER.chiara}/assessment`, user, body);
    const ok = { decision: 'admit', rationale: 'Il legame non tocca i criteri verificati: ammessa con un secondo esame.', safeguards: 'Secondo esame dei criteri sul fornitore da parte di Elena' };
    expect((await assess(USER.chiara, ok)).status).toBe(403);
    expect((await assess(USER.elena, ok)).body.error).toMatchObject({ code: 'SEGREGATION_OF_DUTIES', details: { rule: 'SoD-AUD-1' } });
    expect((await assess(USER.laura, ok)).status).toBe(403);
    expect(fld(await assess(USER.fserra, { ...ok, safeguards: 'poco' }))).toBe('400:safeguards');
    expect(fld(await assess(USER.fserra, { ...ok, extra: 1 }))).toBe('400:extra');
    const [a1, a2] = await Promise.all([assess(USER.fserra, ok), assess(USER.fserra, ok)]);
    expect([a1.status, a2.status].sort()).toEqual([200, 409]);
    expect(code(a1.status === 409 ? a1 : a2)).toBe('ALREADY_ASSESSED');
    const after = await eng(E);
    expect(dOf(after)).toMatchObject({ effectiveOutcome: 'admitted', assessment: { decision: 'admitted', assessedByRole: 'caio' } });
    expect(after.history.some((h: any) => h.action === 'audit.independence_assessed')).toBe(true);
    expect(after.independence.assessments).toHaveLength(1);
    expect((await sql(`select status from tasks where id = $1`, [t.id]))[0].status).toBe('done');
    expect((await complete(after.stepTaskId)).status).toBe(200);
    // la valutazione non si cancella né si riscrive (sola aggiunta)
    await expect(sql(`delete from audit_independence_assessments where engagement_id = $1`, [E])).rejects.toThrow();
  });

  it('chi conduce esclude chi ha legami: esce dalla squadra e il passo si chiude', async () => {
    const E = await newEng(SYSTEM.supportoClienti);
    expect((await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: USER.chiara })).status).toBe(201);
    expect((await call(app, 'POST', `/audit/engagements/${E}/independence`, USER.chiara, decl({ otherLinks: LINKS }))).body.declaration.outcome).toBe('to_assess');
    expect((await call(app, 'POST', `/audit/engagements/${E}/independence`, USER.elena, decl())).status).toBe(200);
    expect(fld(await call(app, 'POST', `/audit/engagements/${E}/independence/${USER.chiara}/assessment`, USER.elena, { decision: 'admit', rationale: 'Ammetto io la persona della mia squadra.', safeguards: 'Nessuna salvaguardia' }))).toBe('403:SEGREGATION_OF_DUTIES');
    const ex = await call(app, 'POST', `/audit/engagements/${E}/independence/${USER.chiara}/assessment`, USER.elena, { decision: 'exclude', rationale: 'Legame diretto con la responsabile.' });
    expect(ex.status).toBe(200);
    const v = await eng(E);
    expect(v.team.map((t: any) => t.userId)).not.toContain(USER.chiara);
    expect((await complete(v.stepTaskId)).status).toBe(200);
    // chi è stato escluso non rientra
    expect(fld(await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: USER.chiara }))).toBe('400:userId');
  });

  it('registro dei coinvolgimenti (T-189): chi registra per altri propone, una seconda persona conferma; revoca a due persone; mai il proprio; niente cancellazione', async () => {
    const body = { systemId: SYSTEM.analisiDocumenti, userId: USER.davide, kind: 'risk_assessor', label: 'Parere sulla valutazione del rischio', occurredOn: '2026-10-01' };
    expect((await call(app, 'POST', '/audit/involvements', USER.elena, body)).status).toBe(403);
    expect(fld(await call(app, 'POST', '/audit/involvements', USER.laura, { ...body, kind: 'amico' }))).toBe('400:kind');
    expect(fld(await call(app, 'POST', '/audit/involvements', USER.laura, { ...body, occurredOn: '2027-01-01' }))).toBe('400:occurredOn');
    const r = await call(app, 'POST', '/audit/involvements', USER.laura, body);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'proposed', selfDeclared: false, effective: false });
    expect(r.body.confirmers.map((x: any) => x.id)).toEqual([USER.fserra]);
    const id = r.body.id as string;
    expect((await call(app, 'GET', '/audit/involvements', USER.marco)).body).toEqual([]);
    // proposto: non conta, Davide entra ancora in squadra
    const E = await newEng(SYSTEM.analisiDocumenti);
    expect((await call(app, 'POST', `/audit/engagements/${E}/team`, USER.elena, { userId: USER.davide })).status).toBe(201);
    const E2 = await newEng(SYSTEM.analisiDocumenti);
    // chi propone non conferma; conferma il CAIO non in conflitto
    expect((await call(app, 'POST', `/audit/involvements/${id}/confirm`, USER.laura, { rationale: 'Confermo la mia proposta.' })).body.error).toMatchObject({ code: 'SEGREGATION_OF_DUTIES', details: { rule: 'SoD-AUD-5' } });
    const ok = await call(app, 'POST', `/audit/involvements/${id}/confirm`, USER.fserra, { rationale: 'Parere documentato nel verbale di ottobre.' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ status: 'confirmed', target: 'record' });
    const list = (await call(app, 'GET', `/audit/involvements?userId=${USER.davide}`, USER.fserra)).body;
    expect(list.find((x: any) => x.id === id)).toMatchObject({ kind: 'risk_assessor', status: 'confirmed', counts: true, revokedAt: null, proposedByName: 'Laura Conti', canRevoke: true });
    // ora conta: Davide non entra in squadra su quell'impiego
    expect((await call(app, 'POST', `/audit/engagements/${E2}/team`, USER.elena, { userId: USER.davide })).status).toBe(403);
    expect(fld(await call(app, 'POST', `/audit/involvements/${id}/revoke`, USER.fserra, { rationale: 'breve' }))).toBe('400:rationale');
    const [x1, x2] = await Promise.all([1, 2].map(() => call(app, 'POST', `/audit/involvements/${id}/revoke`, USER.fserra, { rationale: 'Registrato per errore sulla persona sbagliata.' })));
    expect([x1.status, x2.status].sort()).toEqual([202, 409]);
    // la revoca vale solo quando la conferma una seconda persona (qui il vertice: l'unico CAIO l'ha chiesta)
    expect((await call(app, 'POST', `/audit/engagements/${E2}/team`, USER.elena, { userId: USER.davide })).status).toBe(403);
    expect((await call(app, 'POST', `/audit/involvements/${id}/confirm`, USER.fserra, { rationale: 'Confermo la revoca che ho chiesto.' })).status).toBe(403);
    expect((await call(app, 'POST', `/audit/involvements/${id}/confirm`, USER.roberto, { rationale: 'Revoca motivata e verificata.' })).status).toBe(200);
    expect((await call(app, 'POST', `/audit/engagements/${E2}/team`, USER.elena, { userId: USER.davide })).status).toBe(201);
    // sul proprio coinvolgimento no
    const mine = await call(app, 'POST', '/audit/involvements', USER.fserra, { ...body, userId: USER.laura });
    expect((await call(app, 'POST', `/audit/involvements/${mine.body.id}/revoke`, USER.laura, { rationale: 'Mi tolgo il coinvolgimento da sola.' })).body.error).toMatchObject({ code: 'SEGREGATION_OF_DUTIES' });
    expect((await call(app, 'POST', `/audit/involvements/${mine.body.id}/confirm`, USER.laura, { rationale: 'Confermo da sola il mio.' })).body.error).toMatchObject({ code: 'SEGREGATION_OF_DUTIES' });
    await expect(sql(`delete from audit_involvements where id = $1`, [id])).rejects.toThrow();
    await expect(sql(`update audit_involvements set label = 'altro' where id = $1`, [mine.body.id])).rejects.toThrow();
    const ev = await sql(`select action from audit_events where entity_type = 'audit_involvement' and entity_id = $1 order by seq`, [id]);
    expect(ev.map((e) => e.action)).toEqual(['audit.involvement_proposed', 'audit.involvement_confirmed', 'audit.involvement_revocation_requested', 'audit.involvement_revoked']);
    void E;
  });
});

describe('T-184 criteri di legge', () => {
  it('il segno «di legge» è del server: non si toglie (resta in coda), non si riscrive senza chiave, non si forza dal client', async () => {
    const E = await newEng(SYSTEM.supportoClienti);
    const { v } = await drive(E, { stopAt: 'criteria' });
    const legal = v.criteria.filter((c: any) => c.legal);
    expect(legal.length).toBeGreaterThan(0);
    const rows = await sql(`select key, catalog_ref from audit_criteria where engagement_id = $1 and legal`, [E]);
    expect(rows.every((r) => !!r.catalog_ref)).toBe(true);
    expect(fld(await call(app, 'PUT', `/audit/engagements/${E}/criteria`, USER.elena, { criteria: [{ description: 'Criterio con segno di legge forzato', expectedEvidence: 'Documento', legal: true }] }))).toBe('400:criteria.0.legal');
    const again = legal.map((c: any) => ({ description: c.description, expectedEvidence: c.expectedEvidence }));
    expect(fld(await call(app, 'PUT', `/audit/engagements/${E}/criteria`, USER.elena, { criteria: again }))).toBe('400:criteria');
    const r = await call(app, 'PUT', `/audit/engagements/${E}/criteria`, USER.elena, { criteria: [{ description: 'Le istruzioni d’uso sono pubblicate e aggiornate', expectedEvidence: 'Istruzioni d’uso' }] });
    expect(r.status).toBe(200);
    expect(r.body.retainedLegalKeys.sort()).toEqual(legal.map((c: any) => c.key).sort());
    expect(r.body.criteria.filter((c: any) => c.legal).map((c: any) => c.description).sort()).toEqual(legal.map((c: any) => c.description).sort());
    expect(r.body.criteria[0]).toMatchObject({ legal: false, description: 'Le istruzioni d’uso sono pubblicate e aggiornate' });
  });
});

let smart: { E: string; findings: string[] } | null = null;
describe('T-185 accettazione del rischio', () => {
  it('il CAIO responsabile dell’impiego non accetta il rischio; lo fa il vertice; senza nessuno → non disponibile, restano le altre decisioni', async () => {
    const E = await newEng(SYSTEM.smartHub);
    const { findings } = await drive(E, {
      replaceCriteria: [{ description: 'Le istruzioni d’uso sono pubblicate e aggiornate', expectedEvidence: 'Istruzioni d’uso' }],
      notMet: (v) => [v.criteria[0].key],
      findings: [{}, { title: 'Secondo rilievo di prova' }, { title: 'Terzo rilievo di prova', grade: 'observation' }],
    });
    smart = { E, findings };
    const [f1, f2] = findings;
    const fv = (await call(app, 'GET', `/audit/findings/${f1}`, USER.fserra)).body;
    expect(fv.isLegalBreach).toBe(false);
    expect(fv.permissions.canAcceptRisk).toBe(false);
    expect(fv.riskAcceptors.map((x: any) => x.id)).toEqual([USER.roberto]);
    expect(fv.permissions.riskAcceptanceNote).toMatch(/Roberto Lombardi.*organo di vertice/);
    const ra = { decision: 'risk_acceptance', until: '2027-06-30', rationale: 'Accetto il rischio residuo per la continuità del servizio clienti interno.' };
    const own = await call(app, 'POST', `/audit/findings/${f1}/decision`, USER.fserra, ra);
    expect(own.body.error).toMatchObject({ code: 'SEGREGATION_OF_DUTIES', details: { rule: 'SoD-AUD-4' } });
    // il vertice: vede il rilievo su cui è chiamato e accetta
    const rv = await call(app, 'GET', `/audit/findings/${f1}`, USER.roberto);
    expect(rv.status).toBe(200);
    expect(rv.body.permissions.canAcceptRisk).toBe(true);
    expect((await call(app, 'POST', `/audit/findings/${f1}/decision`, USER.roberto, { ...ra, until: '2026-12-03' })).status).toBe(400);
    expect((await call(app, 'POST', `/audit/findings/${f1}/decision`, USER.roberto, ra)).status).toBe(200);
    const [ev] = await sql(`select summary from audit_events where entity_id = $1 and action = 'finding.risk_accepted'`, [f1]);
    expect(ev.summary).toMatch(/organo di vertice/);
    // senza vertice attivo: nessuno può → 409 con la spiegazione; correzione e non pertinenza restano
    await sql(`update users set active = false where id = $1`, [USER.roberto]);
    try {
      const none = await call(app, 'POST', `/audit/findings/${f2}/decision`, USER.fserra, ra);
      expect([none.status, code(none)]).toEqual([409, 'RISK_ACCEPTANCE_UNAVAILABLE']);
      const p = (await call(app, 'GET', `/audit/findings/${f2}`, USER.fserra)).body.permissions;
      expect(p).toMatchObject({ canAcceptRisk: false, canDecideAction: true, canProposeNotPertinent: true });
      expect(p.riskAcceptanceNote).toMatch(/Nessuno può accettare il rischio/);
    } finally {
      await sql(`update users set active = true where id = $1`, [USER.roberto]);
    }
    // il vertice non apre altri rilievi né le verifiche
    expect((await call(app, 'GET', `/audit/findings/${AU.findingObs}`, USER.roberto)).status).toBe(403);
    expect((await call(app, 'GET', `/audit/engagements/${E}`, USER.roberto)).status).toBe(403);
  });
});

describe('T-186 verifica «ricorrente»', () => {
  it('riapre la stessa azione del rilievo (segno di legge e verificatore conservati); il rilievo resta aperto; serve una prova nuova', async () => {
    const f = smart!.findings[1];
    expect((await call(app, 'POST', `/audit/findings/${f}/decision`, USER.fserra, { decision: 'action', dueDate: '2026-12-20', rationale: 'Correggo le istruzioni pubblicate.' })).status).toBe(200);
    expect((await proof(f, USER.fserra)).status).toBe(201);
    expect((await call(app, 'POST', `/actions/${f}/declare-done`, USER.fserra, { rationale: 'Istruzioni aggiornate e pubblicate.' })).status).toBe(200);
    const [before] = await sql(`select verifier_id, is_legal_breach from actions where id = $1`, [f]);
    const vr = await call(app, 'POST', `/actions/${f}/verify`, USER.elena, { outcome: 'recurrent', rationale: 'Il problema si ripresenta: le istruzioni non seguono le versioni.' });
    expect(vr.status).toBe(200);
    expect(vr.body).toMatchObject({ newActionId: f, reopened: true });
    const [a] = await sql(`select status, verifier_id, is_legal_breach, due_date::text from actions where id = $1`, [f]);
    expect(a).toMatchObject({ status: 'open', verifier_id: before.verifier_id, is_legal_breach: before.is_legal_breach });
    expect(a.due_date <= '2027-01-02').toBe(true);
    const fv = (await call(app, 'GET', `/audit/findings/${f}`, USER.fserra)).body;
    expect(fv).toMatchObject({ status: 'in_progress', recurrent: true });
    expect((await call(app, 'GET', `/actions/${f}`, USER.fserra)).body.auditFindingId ?? (await call(app, 'GET', `/actions/${f}`, USER.fserra)).body.action?.auditFindingId).toBe(f);
    // I-VER: aperto, non chiuso
    const ind = (await call(app, 'GET', '/audit/overview', USER.fserra)).body.indicators;
    expect(ind.find((i: any) => i.code === 'I-VER-2').note).toMatch(/ricorrenti: 1/);
    expect(code(await call(app, 'POST', `/actions/${f}/declare-done`, USER.fserra, { rationale: 'Di nuovo fatto.' }))).toBe('PROOF_REQUIRED');
    expect((await proof(f, USER.fserra, 'Nuova procedura di aggiornamento')).status).toBe(201);
    expect((await call(app, 'POST', `/actions/${f}/declare-done`, USER.fserra, { rationale: 'Procedura legata alle versioni.' })).status).toBe(200);
  });
});

describe('T-187 / T-188 scritture concorrenti', () => {
  it('comunicazione dei criteri in parallelo → 200 e 409; rapporto due volte → 409 REPORT_ISSUED', async () => {
    const E = await newEng(SYSTEM.analisiDocumenti);
    await drive(E, { stopAt: 'criteria' });
    const [m1, m2] = await Promise.all([1, 2].map(() => call(app, 'POST', `/audit/engagements/${E}/criteria/communicate`, USER.elena, {})));
    expect([m1.status, m2.status].sort()).toEqual([200, 409]);
    const again = await call(app, 'POST', `/audit/engagements/${smart!.E}/report`, USER.elena, { conclusions: 'Conclusioni ripetute per la seconda volta.' });
    expect([again.status, code(again)]).toEqual([409, 'REPORT_ISSUED']);
  });

  it('quota dei caricamenti in parallelo: al più 30 file per persona in 24 ore', async () => {
    const E = await newEng(SYSTEM.forecastVendite);
    await drive(E, { stopAt: 'fieldwork', team: [USER.chiara] });
    for (let i = 0; i < 26; i++) expect((await upload(E, USER.chiara, `Quota ${i}`)).status).toBe(201);
    const par = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => upload(E, USER.chiara, `Parallelo ${i}`)));
    expect(par.filter((r) => r.status === 201).length).toBe(4);
    expect(par.filter((r) => r.status === 429).every((r) => r.body.error.code === 'UPLOAD_QUOTA_EXCEEDED')).toBe(true);
    expect(par.every((r) => [201, 429].includes(r.status))).toBe(true);
  });

  it('non pertinenza: due esiti nello stesso istante → uno solo (200, 409); due decisioni → una sola', async () => {
    const f = smart!.findings[2];
    const np = await call(app, 'POST', `/audit/findings/${f}/decision`, USER.fserra, { decision: 'not_pertinent', rationale: 'Il criterio riguarda una procedura che per questo impiego non si applica: lo prova il registro.' });
    expect(np.status).toBe(202);
    const [p1, p2] = await Promise.all([false, true].map((accept) => call(app, 'POST', `/audit/findings/${f}/pertinence`, USER.elena, { accept, rationale: 'Valutazione della non pertinenza proposta.' })));
    expect([p1.status, p2.status].sort()).toEqual([200, 409]);
    const ev = await sql(`select action from audit_events where entity_id = $1 and action in ('finding.not_pertinent_accepted', 'finding.not_pertinent_rejected')`, [f]);
    expect(ev).toHaveLength(1);
    if (p1.status === 200) {
      // respinta: torna da decidere; due decisioni nello stesso istante → una sola
      const act = { decision: 'action', dueDate: '2026-12-20', rationale: 'Correggo la procedura entro dicembre.' };
      const [d1, d2] = await Promise.all([call(app, 'POST', `/audit/findings/${f}/decision`, USER.fserra, act), call(app, 'POST', `/audit/findings/${f}/decision`, USER.fserra, { ...act, dueDate: '2026-12-21' })]);
      expect([d1.status, d2.status].sort()).toEqual([200, 409]);
    }
  });
});

describe('Osservazioni del revisore', () => {
  it('corpo della verifica: una sola origine; il tipo solo con l’impiego', async () => {
    const [item] = await sql(`select id from audit_plan_items where plan_id = $1 limit 1`, [AU.plan2027]);
    expect(fld(await call(app, 'POST', '/audit/engagements', USER.elena, { planItemId: item.id, systemId: SYSTEM.smartHub, ...WIN }))).toBe('400:systemId');
    expect(fld(await call(app, 'POST', '/audit/engagements', USER.elena, { planItemId: item.id, kind: 'oversight_effectiveness', ...WIN }))).toBe('400:kind');
    expect(fld(await call(app, 'POST', '/audit/engagements', USER.elena, { ...WIN }))).toBe('400:systemId');
  });

  it('accept-risk dal registro azioni: DECIDE_FROM_FINDING prima dello stato; da domani; mai sulla propria azione', async () => {
    expect(code(await call(app, 'POST', `/actions/${AU.findingNc}/accept-risk`, USER.fserra, { rationale: 'Accetto il rischio dal registro.', until: '2027-01-10' }))).toBe('DECIDE_FROM_FINDING');
    const [mine, other] = await sql(`select id, owner_id from actions where tenant_id = $1 and status = 'open' and origin_type = 'oversight' and not is_legal_breach order by code limit 2`, [TENANT.alfa]);
    await sql(`update actions set owner_id = $2 where id = $1`, [mine.id, USER.fserra]);
    try {
      expect(code(await call(app, 'POST', `/actions/${mine.id}/accept-risk`, USER.fserra, { rationale: 'Accetto il rischio della mia azione.', until: '2027-01-10' }))).toBe('SEGREGATION_OF_DUTIES');
      expect((await call(app, 'GET', `/actions/${mine.id}`, USER.fserra)).body.allowedActions ?? []).not.toContain('accept_risk');
    } finally {
      await sql(`update actions set owner_id = $2 where id = $1`, [mine.id, mine.owner_id]);
    }
    expect(fld(await call(app, 'POST', `/actions/${other.id}/accept-risk`, USER.fserra, { rationale: 'Accetto il rischio fino a oggi.', until: '2026-12-03' }))).toBe('400:until');
  });

  it('piano corrente: anno in corso, altrimenti approvato, altrimenti il primo futuro (non l’anno più alto)', () => {
    const P = (year: number, status: string) => ({ year, status }) as any;
    expect(currentPlan({ today: '2027-03-01', plans: [P(2028, 'draft'), P(2027, 'approved')] } as any)!.year).toBe(2027);
    expect(currentPlan({ today: '2026-12-03', plans: [P(2028, 'draft'), P(2027, 'draft')] } as any)!.year).toBe(2027);
    expect(currentPlan({ today: '2026-12-03', plans: [P(2028, 'draft'), P(2025, 'approved')] } as any)!.year).toBe(2025);
  });

  it('piano: anno e pesi immutabili; le righe si aggiungono solo in bozza; il perimetro si aggiorna (registrato)', async () => {
    await expect(sql(`update audit_plans set year = 2030 where id = $1`, [AU.plan2027])).rejects.toThrow();
    await sql(`update ai_systems set lifecycle_status = 'active' where id = $1`, [SYSTEM.sistema008Pilot]);
    const pv = (await call(app, 'GET', `/audit/plans/${AU.plan2027}`, USER.elena)).body;
    expect(pv.missingFromPerimeter.map((s: any) => s.id)).toContain(SYSTEM.sistema008Pilot);
    expect(pv.nextStep.primaryAction.kind).toBe('refresh_perimeter');
    expect(pv.permissions).toMatchObject({ canRefreshPerimeter: true, canPropose: false });
    expect((await call(app, 'POST', `/audit/plans/${AU.plan2027}/perimeter/refresh`, USER.fserra, {})).status).toBe(403);
    const r = await call(app, 'POST', `/audit/plans/${AU.plan2027}/perimeter/refresh`, USER.elena, {});
    expect(r.status).toBe(200);
    expect(r.body.added).toContain(SYSTEM.sistema008Pilot);
    expect(r.body.plan.missingFromPerimeter).toEqual([]);
    expect(r.body.plan.history.some((h: any) => h.action === 'audit_plan.perimeter_updated')).toBe(true);
  });

  it('persona disattivata: le sue attività del presidio passano a chi è ammesso; chi conduce disattivato → la verifica passa a un altro auditor', async () => {
    const { recomputeAssignmentsAfterDisable } = await import('../src/domain/assignments.js');
    const { createDb } = await import('../src/db/client.js');
    const [t0] = await sql(`select id, assignee_id from tasks where status = 'open' and category = 'audit_finding_decision' and subject_id = $1`, [AU.findingObs]);
    expect(t0.assignee_id).toBe(USER.marco);
    const E = await newEng(SYSTEM.supportoClienti);
    // un secondo auditor a cui passano proposta del piano e seguito delle verifiche già refertate
    const IVO = '20000000-0000-4000-8000-0000000000a1';
    await sql(`insert into users (id, tenant_id, name, email, role) values ($1, $2, 'Ivo Neri', 'ivo.neri@alfa.example', 'auditor')`, [IVO, TENANT.alfa]);
    await sql(`update users set active = false where id = any($1::uuid[])`, [[USER.marco, USER.elena]]);
    try {
      const { db, pool } = createDb(TEST_ADMIN_DB);
      const n = await db.transaction(async (tx) => recomputeAssignmentsAfterDisable(tx as any, { userId: USER.fserra, tenantId: TENANT.alfa, role: 'caio', name: 'Franco' } as any));
      await pool.end();
      expect(n).toBeGreaterThan(0);
      const [t1] = await sql(`select assignee_id from tasks where id = $1`, [t0.id]);
      expect(t1.assignee_id).toBe(USER.fserra);
      expect((await sql(`select owner_id from actions where id = $1`, [AU.findingObs]))[0].owner_id).toBe(USER.fserra);
      // T-189: chi conduce è disattivato e c'è un altro auditor indipendente → la verifica passa a lui (non si annulla)
      expect((await sql(`select status, lead_auditor_id from audit_engagements where id = $1`, [E]))[0]).toEqual({ status: 'independence', lead_auditor_id: IVO });
      expect((await sql(`select count(*)::int as n from tasks where status = 'open' and assignee_id = any($1::uuid[]) and module = 'assurance'`, [[USER.marco, USER.elena]]))[0].n).toBe(0);
      expect((await sql(`select assignee_id from tasks where status = 'open' and category = 'audit_plan' and subject_id = $1`, [AU.plan2027]))[0].assignee_id).toBe(IVO);
      // verificatore della chiusura dell'azione dichiarata eseguita: non più la persona disattivata
      expect((await sql(`select verifier_id from actions where origin_type = 'audit_finding' and status = 'declared_done' and verifier_id = $1`, [USER.elena])).length).toBe(0);
    } finally {
      await sql(`update users set active = true where id = any($1::uuid[])`, [[USER.marco, USER.elena]]);
    }
  });
});

describe('T-181 → T-190 ciclo del rimando della Sorveglianza umana', () => {
  it('chi ha progettato in un giro qualsiasi non approva mai: approva il vertice come riserva, anche dopo il rimando', async () => {
    const opened = async (user: string, id: string, category: string) =>
      (await sql(`select id, assignee_id, note from tasks where status = 'open' and subject_id = $1 and category = $2`, [id, category]))[0] as { id: string; assignee_id: string; note: string | null } | undefined;
    const cr = await call(app, 'POST', `/systems/${SYSTEM.sistema007}/decision-points`, USER.fserra, { name: 'Ciclo del custode (prova)', whereFormed: 'Il motore nega il fido sotto soglia senza intervento umano', affects: 'Clienti', effectType: 'legal_or_similar', reversibility: 3, automatedWithoutReview: true });
    expect(cr.status, JSON.stringify(cr.body)).toBe(201);
    const id = cr.body.decisionPoint.id as string;
    expect((await call(app, 'PATCH', `/decision-points/${id}`, USER.marco, { category: 'A', categoryRationale: 'Come la proposta: effetti giuridici senza esame' })).status).toBe(200);
    expect((await complete((await opened(USER.marco, id, 'oversight_identify'))!.id, USER.marco)).status).toBe(200);
    const design = { controlModel: 'in_the_loop', doubleValidation: false, suspensionHolderId: USER.marco, technicalDisableAvailable: 'yes', minReviewSeconds: { ordinary: 60 }, minReviewSource: 'Prova a tempo sul campione', knownErrorRate: 0.05, knownErrorSource: 'Validazione del fornitore' };
    for (const u of [USER.fserra, USER.marco]) expect((await call(app, 'PUT', `/decision-points/${id}/design`, u, design)).status).toBe(200);
    expect((await call(app, 'POST', `/decision-points/${id}/assignments`, USER.marco, { userId: USER.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: 'Può cambiare l’esito', validFrom: '2026-11-01', qualificationRequired: true })).status).toBe(201);
    const note = { result: 'satisfied', note: 'Riscontro verificato sui documenti e sul colloquio con il revisore incaricato.' };
    const toApproval = async () => {
      expect((await complete((await opened(USER.marco, id, 'oversight_design'))!.id, USER.marco)).status).toBe(200);
      const at = (await opened(USER.laura, id, 'oversight_assessment'))!;
      expect((await call(app, 'PUT', `/decision-points/${id}/assessment`, at.assignee_id, { competence: note, authority: note, timeAndLoad: note, traceability: note })).status).toBe(200);
      expect((await complete(at.id, at.assignee_id)).status).toBe(200);
      return (await opened(USER.fserra, id, 'oversight_approval'))!;
    };
    const ap1 = await toApproval();
    // T-190: il CAIO ha progettato → approva il vertice come riserva, detto nella nota
    expect(ap1.assignee_id).toBe(USER.roberto);
    expect(ap1.note).toMatch(/Approva il vertice perché il CAIO \(.+\) ha progettato questo controllo/);
    expect((await call(app, 'POST', `/tasks/${ap1.id}/decision`, USER.fserra, { action: 'approve', rationale: 'Approvo il progetto che ho firmato.' })).status).toBe(403);
    expect((await call(app, 'POST', `/tasks/${ap1.id}/decision`, USER.roberto, { action: 'request_integration', rationale: 'Rimando alla progettazione perché la rifaccia il responsabile.' })).status).toBe(200);
    // il giro avanza, i contributi restano: Franco resta escluso
    expect((await sql(`select design_round, designer_id from decision_points where id = $1`, [id]))[0]).toEqual({ design_round: 1, designer_id: USER.marco }); // non azzerato (l'ultimo che ha salvato)
    expect((await call(app, 'PUT', `/decision-points/${id}/design`, USER.marco, { ...design, minReviewSeconds: { ordinary: 90 } })).status).toBe(200);
    const ap2 = await toApproval();
    expect(ap2.assignee_id).toBe(USER.roberto);
    expect((await call(app, 'POST', `/tasks/${ap2.id}/decision`, USER.fserra, { action: 'approve', rationale: 'Il progetto ora è solo del responsabile: approvo.' })).status).toBe(403);
    expect((await call(app, 'POST', `/tasks/${ap2.id}/decision`, USER.roberto, { action: 'approve', rationale: 'Approvo come vertice: il CAIO ha progettato il controllo.' })).status).toBe(200);
    // il giro non torna indietro
    await expect(sql(`update decision_points set design_round = 0 where id = $1`, [id])).rejects.toThrow();
  });
});

describe('T-182 indirizzo del database in produzione (analisi come pg)', () => {
  const ok = (u: string, env: NodeJS.ProcessEnv = {}) => expect(dbUrlProblems('DATABASE_URL', u, env), u).toEqual([]);
  const bad = (u: string, re: RegExp, env: NodeJS.ProcessEnv = {}) => expect(dbUrlProblems('DATABASE_URL', u, env).join(' | '), u).toMatch(re);
  it('host remoto: sslmode esplicito tra require, verify-ca, verify-full', () => {
    ok('postgres://app:segreto@db.example.com/agh?sslmode=verify-full');
    ok('postgres://app:segreto@db.example.com/agh?sslmode=require');
    ok('postgres://app:segreto@db.example.com/agh?sslmode=verify-ca');
    bad('postgres://app:segreto@db.example.com/agh', /sslmode esplicito/);
    bad('postgres://app:segreto@db.example.com/agh?ssl=true', /sslmode esplicito/);
    for (const m of ['allow', 'prefer', 'disable', 'no-verify']) bad(`postgres://app:segreto@db.example.com/agh?sslmode=${m}`, new RegExp(`sslmode=${m}`));
    bad('postgres://app:segreto@db.example.com/agh?ssl=false&sslmode=require', /ssl=false/);
    bad('postgres://app:segreto@db.example.com/agh?ssl=0&sslmode=verify-full', /ssl=0/);
    bad('postgres://app:segreto@db.example.com/agh?sslmode=require&uselibpqcompat=true', /uselibpqcompat/);
  });
  it('host effettivo: host= che sostituisce l’URL, più host, socket, PGHOST, IPv6', () => {
    bad('postgres://app:segreto@localhost/agh?host=db.example.com&sslmode=disable', /host= sostituisce.*\|.*sslmode=disable/);
    bad('postgres://app:segreto@localhost/agh?host=db.example.com&sslmode=verify-full', /host= sostituisce/);
    bad('postgres://app:segreto@localhost,db.example.com/agh', /sslmode esplicito/);
    ok('postgres://app:segreto@localhost,127.0.0.1/agh');
    ok('postgres:///agh?host=/var/run/postgresql');
    ok('socket:/var/run/postgresql?db=agh');
    ok('postgres://app:segreto@[::1]:5432/agh');
    bad('postgres://app:segreto@/agh', /sslmode esplicito/, { PGHOST: 'db.example.com' });
    ok('postgres://app:segreto@/agh', { PGHOST: '' });
    bad('postgres://app:segreto@db.example.com:5432,db2.example.com:5433/agh', /non valido/);
  });
  it('credenziali di sviluppo: analizzate su utente, password e host effettivi', () => {
    bad('postgres://agh_app:agh_app_dev@db.example.com/agh?sslmode=verify-full', /credenziali di sviluppo/);
    bad('postgres://agh_app:agh_app_dev@localhost/agh?host=db.example.com&sslmode=verify-full', /credenziali di sviluppo/);
    ok('postgres://agh_app:agh_app_dev@127.0.0.1:5433/agh');
  });
});
