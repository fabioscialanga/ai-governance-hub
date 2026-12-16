/**
 * Regressione: un gate basato su un documento non deve risultare soddisfatto da un'evidenza
 * non verificata, respinta, legata a un altro controllo o firmata da chi non è l'owner.
 * Riproduce il difetto segnalato dal frontend (Franco carica "Valutazione del rischio v1.4"
 * su Analisi Documenti e la condizione "firmata dall'owner" risultava soddisfatta).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, MIN_PDF, SYSTEM, TASK, upload, USER } from './helpers.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = await freshApp();
});
afterAll(async () => {
  await app?.close();
});

const S = SYSTEM.analisiDocumenti;
async function controlId(match: { kind?: string; ref?: string }) {
  const r = await call(app, 'GET', `/systems/${S}/controls`, USER.marco);
  const c = r.body.find((x: any) => (match.kind ? x.evidenceKind === match.kind : x.requirementCodes.includes(match.ref)));
  return c.id as string;
}
async function conditions(user = USER.fserra) {
  const r = await call(app, 'GET', `/tasks/${TASK.analisiApproval}`, user);
  return Object.fromEntries(r.body.conditions.map((c: any) => [c.key, c]));
}
const pdf = { name: 'doc.pdf', content: MIN_PDF };
const review = (id: string, outcome: 'approved' | 'rejected') =>
  call(app, 'POST', `/evidence/${id}/review`, USER.laura, { outcome, rationale: 'Revisione eseguita nel test di regressione.' });

describe('gate documentali: valgono solo evidenze verificate', () => {
  it('seed: manca solo la DPIA aggiornata', async () => {
    const c = await conditions();
    expect([c.risk_assessment_updated.satisfied, c.test_report_after_change.satisfied, c.dpia_updated.satisfied]).toEqual([true, true, false]);
  });

  it("valutazione del rischio caricata da chi non è l'owner: \"firmata dall'owner\" NON è soddisfatta", async () => {
    const up = await upload(app, S, USER.fserra, { controlId: await controlId({ kind: 'EVT-RISK-ASSESSMENT' }), title: 'Valutazione del rischio v1.4' }, pdf);
    expect(up.status).toBe(201);
    expect(up.body.status).toBe('submitted');
    const c = await conditions();
    expect(c.risk_assessment_updated.satisfied).toBe(false);
    expect(c.risk_assessment_updated.detail).toContain("non dall'owner");
    expect(c.segregation.satisfied).toBe(false);
    // la nuova versione firmata dall'owner ripristina la condizione
    const own = await upload(app, S, USER.marco, { controlId: await controlId({ kind: 'EVT-RISK-ASSESSMENT' }), title: 'Valutazione del rischio v1.5' }, pdf);
    const c2 = await conditions();
    expect(c2.risk_assessment_updated).toMatchObject({ satisfied: true, evidenceId: own.body.id });
  });

  it('report di test caricato ma non verificato: la condizione NON è soddisfatta finché un altro non lo approva', async () => {
    const up = await upload(app, S, USER.marco, { controlId: await controlId({ ref: 'POL-6' }), title: 'Report test integrativo' }, pdf);
    expect(up.status).toBe(201);
    let c = await conditions();
    expect(c.test_report_after_change.satisfied).toBe(false);
    expect(c.test_report_after_change.detail).toContain('non ancora verificata');
    expect((await review(up.body.id, 'approved')).status).toBe(200);
    c = await conditions();
    expect(c.test_report_after_change).toMatchObject({ satisfied: true, evidenceId: up.body.id });
  });

  it('DPIA caricata ma non verificata, poi una versione successiva respinta: la condizione resta NON soddisfatta', async () => {
    const dpia = await controlId({ ref: 'GDPR-35' });
    const v2 = await upload(app, S, USER.marco, { controlId: dpia, title: 'DPIA v2.0' }, pdf);
    let c = await conditions();
    expect(c.dpia_updated.satisfied).toBe(false);
    expect(c.dpia_updated.detail).toContain('non ancora verificata');
    const v3 = await upload(app, S, USER.marco, { controlId: dpia, title: 'DPIA v2.1' }, pdf);
    expect((await review(v3.body.id, 'rejected')).status).toBe(200);
    c = await conditions();
    expect(c.dpia_updated.satisfied).toBe(false);
    expect(c.dpia_updated.detail).toContain('respinta');
    // approvare una versione superata non conta: vale solo la versione corrente
    expect((await review(v2.body.id, 'approved')).status).toBe(200);
    expect((await conditions()).dpia_updated.satisfied).toBe(false);
    const approve = await call(app, 'POST', `/tasks/${TASK.analisiApproval}/decision`, USER.fserra, { action: 'approve', rationale: 'Provo ad approvare con la DPIA respinta.' });
    expect(approve.status).toBe(403); // Franco ha caricato una valutazione: segregazione prima del gate
  });

  it('la versione corrente approvata da un altro soddisfa la condizione; la catena resta coerente', async () => {
    const v4 = await upload(app, S, USER.marco, { controlId: await controlId({ ref: 'GDPR-35' }), title: 'DPIA v2.2' }, pdf);
    expect((await review(v4.body.id, 'approved')).status).toBe(200);
    const c = await conditions();
    expect(c.dpia_updated).toMatchObject({ satisfied: true, evidenceId: v4.body.id });
    const chain = await call(app, 'GET', `/systems/${S}/compliance-chain`, USER.fserra);
    const row = chain.body.rows.find((r: any) => r.requirement.code === 'GDPR-35');
    expect(row).toMatchObject({ status: 'complete', decision: { status: 'approved', approverName: 'Laura Conti' } });
  });
});
