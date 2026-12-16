/**
 * Regressioni della verifica di fase 4 (T-87…T-90).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, runPilotExpiry, TENANT, USER } from './helpers.js';
import { setReferenceDate } from '../src/util/dates.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = await freshApp();
});
afterAll(async () => {
  setReferenceDate('2026-11-30');
  await app?.close();
});

const S003 = '30000000-0000-4000-8000-000000000003'; // attivo, owner Marco
const count = async (id: string) => (await call(app, 'GET', `/systems/${id}/compliance-chain`, USER.fserra)).body.rows.length;
const decide = (taskId: string, user: string, action = 'approve') =>
  call(app, 'POST', `/tasks/${taskId}/decision`, user, { action, rationale: 'Verifica eseguita sui documenti.' });
const todo = async (user: string) => (await call(app, 'GET', '/tasks?filter=todo', user)).body as any[];

describe('T-87 — classificazione AI Act indicata alla creazione', () => {
  it('"out_of_scope" alla creazione: obblighi del caso prudente e proposta da confermare da un’altra persona', async () => {
    const base = await call(app, 'POST', '/systems', USER.laura, { name: '[TEST] base' });
    const red = await call(app, 'POST', '/systems', USER.laura, { name: '[TEST] fuori ambito', aiActCategory: 'out_of_scope', riskLevel: 'low' });
    expect([base.status, red.status]).toEqual([201, 201]);
    expect(red.body.classification.aiActCategory).toBeNull();
    expect(red.body.classification.riskLevel).toBe('low'); // il rischio organizzativo non tocca gli obblighi
    const d = red.body.pendingDeclaration;
    expect(d).toMatchObject({ status: 'pending', confirmerName: 'Franco Serra' });
    expect(d.changes.map((c: any) => c.field)).toEqual(['aiActCategory']);
    expect(d.changes[0].afterText).toBe('fuori dall’AI Act');
    const nBase = await count(base.body.id);
    const nRed = await count(red.body.id);
    expect(nRed).toBeGreaterThanOrEqual(nBase);
    // chi l'ha indicata non conferma; il CAIO sì
    expect((await decide(d.taskId, USER.laura)).status).toBe(403);
    expect((await decide(d.taskId, USER.fserra)).status).toBe(200);
    const after = (await call(app, 'GET', `/systems/${red.body.id}`, USER.fserra)).body;
    expect(after.classification).toMatchObject({ aiActCategory: 'out_of_scope', aiActClassStatus: 'proposed' });
    expect(await count(red.body.id)).toBeLessThan(nRed);
  });

  it('anche percorso e punto dell’Allegato III, art. 25 e ruolo passano dalla stessa regola', async () => {
    const r = await call(app, 'POST', '/systems', USER.laura, {
      name: '[TEST] classificazione completa',
      aiActCategory: 'minimal',
      art25RoleShift: false,
      aiActRoles: ['deployer'],
    });
    expect(r.status).toBe(201);
    const fields = (r.body.pendingDeclaration?.changes ?? []).map((c: any) => c.field);
    // ciò che riduce gli obblighi resta proposta e non è applicato
    for (const f of fields) {
      if (f === 'aiActCategory') expect(r.body.classification.aiActCategory).toBeNull();
      if (f === 'aiActRoles') expect(r.body.role.aiActRoles).toBeNull();
      if (f === 'art25RoleShift') expect(r.body.classification.art25RoleShift).toBeNull();
    }
    expect(fields).toContain('aiActCategory');
  });
});

describe('T-88 — sostituire una sperimentazione', () => {
  it('la sostituta non va oltre la scadenza dell’originale e un impiego si sostituisce una sola volta', async () => {
    const orig = await call(app, 'POST', '/systems', USER.giulia, { name: '[TEST] pilota originale', lifecycleStatus: 'pilot', pilotEndsOn: '2027-01-10' });
    expect(orig.status).toBe(201);
    const tooLong = await call(app, 'POST', '/systems', USER.giulia, {
      name: '[TEST] sostituta lunga',
      lifecycleStatus: 'pilot',
      pilotEndsOn: '2027-02-01',
      replacesSystemId: orig.body.id,
    });
    expect(tooLong.status).toBe(400);
    const ok = await call(app, 'POST', '/systems', USER.giulia, {
      name: '[TEST] sostituta',
      lifecycleStatus: 'pilot',
      pilotEndsOn: '2027-01-05',
      replacesSystemId: orig.body.id,
    });
    expect(ok.status).toBe(201);
    expect(ok.body.replacesSystem).toMatchObject({ id: orig.body.id });
    expect(ok.body.pilotStartedOn).toBe(orig.body.pilotStartedOn);
    const again = await call(app, 'POST', '/systems', USER.giulia, { name: '[TEST] seconda sostituta', replacesSystemId: orig.body.id });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('SYSTEM_ALREADY_REPLACED');
  });

  it('scaduta: senza decisione del CAIO 409; dopo l’avvio dell’onboarding non si sostituisce con un’altra sperimentazione', async () => {
    const orig = await call(app, 'POST', '/systems', USER.marco, { name: '[TEST] pilota che scade', lifecycleStatus: 'pilot', pilotEndsOn: '2027-01-10' });
    setReferenceDate('2027-01-20');
    try {
      // giro 24 (voce 4): la scadenza la applica il giro automatico (una lettura non scrive)
      await runPilotExpiry(TENANT.alfa);
      expect((await call(app, 'GET', `/systems/${orig.body.id}`, USER.marco)).body.lifecycleStatus).toBe('suspended');
      const r1 = await call(app, 'POST', '/systems', USER.marco, { name: '[TEST] sostituta', replacesSystemId: orig.body.id });
      expect(r1.status).toBe(409);
      expect(r1.body.error.code).toBe('PILOT_EXPIRED_UNDECIDED');
      const t = (await todo(USER.fserra)).find((x) => x.systemId === orig.body.id && x.category === 'pilot_expired');
      expect((await decide(t.id, USER.fserra, 'approve')).status).toBe(200);
      const r2 = await call(app, 'POST', '/systems', USER.marco, {
        name: '[TEST] sostituta sperimentale',
        lifecycleStatus: 'pilot',
        pilotEndsOn: '2027-02-15',
        replacesSystemId: orig.body.id,
      });
      expect(r2.status).toBe(400);
    } finally {
      setReferenceDate('2026-11-30');
    }
  });
});

describe('T-89 — ogni nuova sperimentazione è visibile a Compliance', () => {
  it('nasce un’attività di presa visione per Compliance con le altre sperimentazioni recenti; non blocca', async () => {
    const p = await call(app, 'POST', '/systems', USER.marco, { name: '[TEST] pilota da guardare', lifecycleStatus: 'pilot', pilotEndsOn: '2027-01-30' });
    expect(p.status).toBe(201);
    expect(p.body.lifecycleStatus).toBe('pilot');
    const t = (await todo(USER.laura)).find((x) => x.systemId === p.body.id && x.category === 'pilot_review');
    expect(t).toBeDefined();
    const detail = (await call(app, 'GET', `/tasks/${t.id}`, USER.laura)).body;
    expect(detail.facts.map((f: any) => f.label)).toContain('Altre sperimentazioni recenti');
    expect(detail.allowedActions).toEqual(['complete']);
    expect((await call(app, 'POST', `/tasks/${t.id}/complete`, USER.laura, { rationale: 'Nessuna sovrapposizione.' })).status).toBe(200);
  });
});

describe('T-90 — una verifica di modifica rilevante non diventa invisibile spegnendo il presidio', () => {
  it('la verifica già aperta passa al registro: visibile, riusata dalla nuova modifica e decidibile', async () => {
    const first = await call(app, 'PATCH', `/systems/${S003}`, USER.marco, { modelName: 'modello-a', rationale: 'Cambio di modello a presidio attivo.' });
    expect(first.status).toBe(200);
    const wfId = first.body.change.workflowId;
    expect(wfId).toBeTruthy();
    // spegnimento con doppia approvazione
    const req = await call(app, 'PATCH', '/modules/change_management', USER.fserra, { active: false, rationale: 'Presidio spento per la prova.' });
    expect(req.status).toBe(202);
    expect((await decide(req.body.pendingChange.taskId, USER.laura)).status).toBe(200);
    try {
      const wf = await call(app, 'GET', `/systems/${S003}/workflow`, USER.marco);
      expect(wf.body?.id).toBe(wfId);
      const second = await call(app, 'PATCH', `/systems/${S003}`, USER.marco, { modelName: 'modello-b', rationale: 'Altro cambio a presidio spento.' });
      expect(second.body.change.workflowId).toBe(wfId);
      expect((await call(app, 'GET', `/systems/${S003}/workflow`, USER.marco)).body?.id).toBe(wfId);
      // le attività aperte della verifica sono nel registro e azionabili
      const all = [...(await todo(USER.fserra)), ...(await todo(USER.marco)), ...(await todo(USER.laura))].filter((x) => x.systemId === S003);
      expect(all.length).toBeGreaterThan(0);
      const detail = (await call(app, 'GET', `/tasks/${all[0].id}`, USER.fserra)).body;
      expect(detail.moduleActive).toBe(true);
      const audit = (await call(app, 'GET', `/systems/${S003}/audit-trail`, USER.fserra)).body.items.map((e: any) => e.action);
      expect(audit).toContain('workflow.moved_to_registry');
    } finally {
      expect((await call(app, 'PATCH', '/modules/change_management', USER.fserra, { active: true, rationale: 'Riattivazione del presidio.' })).status).toBe(200);
    }
  });
});
