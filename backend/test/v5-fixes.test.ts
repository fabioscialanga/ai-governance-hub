/**
 * Correzioni della quinta verifica di sicurezza (T-91, T-92) e dei piccoli difetti segnalati dal frontend.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, SYSTEM, TASK, USER } from './helpers.js';
import { readableSummary } from '../src/audit/view.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = await freshApp();
});
afterAll(async () => {
  await app?.close();
});

const decide = (taskId: string, user: string, action = 'approve') => call(app, 'POST', `/tasks/${taskId}/decision`, user, { action, rationale: 'Verifica eseguita sui dati.' });
const todo = async (user: string) => (await call(app, 'GET', '/tasks?filter=todo', user)).body as any[];

describe('T-92 — spegnere un presidio non nasconde i lavori aperti', () => {
  it('incidenti: l’attività di conferma elenca i lavori aperti; dopo lo spegnimento restano visibili e lavorabili nel registro', async () => {
    const rca = TASK.incidentRca;
    const before = (await call(app, 'GET', `/tasks/${rca}`, USER.fserra)).body;
    expect(before.status).toBe('open');
    const assignee = before.assigneeId as string;
    const req = await call(app, 'PATCH', '/modules/incidents', USER.fserra, { active: false, rationale: 'Spegnimento con incidente aperto' });
    expect(req.status).toBe(202);
    const confirm = (await todo(USER.laura)).find((t) => t.category === 'module_change');
    const detail = (await call(app, 'GET', `/tasks/${confirm.id}`, USER.laura)).body;
    const open = detail.facts.find((f: any) => f.label === 'Lavori aperti');
    expect(open.value).toMatch(/passer/);
    expect(open.value).toContain('Validare l’analisi delle cause'.slice(0, 8));
    expect((await decide(confirm.id, USER.laura)).status).toBe(200);
    const after = (await call(app, 'GET', `/tasks/${rca}`, assignee)).body;
    expect(after.module).toBe('registry');
    expect(after.moduleActive).toBe(true);
    expect((await todo(assignee)).some((t) => t.id === rca)).toBe(true);
    const wf = await call(app, 'GET', `/systems/${SYSTEM.supportoClienti}/workflow`, assignee);
    expect(wf.status).toBe(200);
    expect(wf.body.id).toBeTruthy();
  });
});

describe('T-91 — la sostituita esce dallo stato attivo; un impiego in esercizio si sostituisce con la conferma di Compliance', () => {
  it('una sperimentazione sostituita passa a «ritirato» con evento; l’elenco dice da chi è stata sostituita', async () => {
    const old = await call(app, 'POST', '/systems', USER.marco, { name: '[TEST] pilota vecchio', lifecycleStatus: 'pilot', pilotEndsOn: '2027-01-20' });
    const repl = await call(app, 'POST', '/systems', USER.marco, { name: '[TEST] pilota nuovo', lifecycleStatus: 'pilot', pilotEndsOn: '2027-01-20', replacesSystemId: old.body.id });
    expect(repl.status).toBe(201);
    const card = (await call(app, 'GET', `/systems/${old.body.id}`, USER.marco)).body;
    expect(card.lifecycleStatus).toBe('retired');
    expect(card.replacedBy).toMatchObject({ id: repl.body.id, code: repl.body.code });
    const list = (await call(app, 'GET', '/systems', USER.marco)).body;
    expect(list.find((x: any) => x.id === old.body.id).replacedBy).toMatchObject({ id: repl.body.id });
    expect(list.find((x: any) => x.id === repl.body.id).replacedBy).toBeNull();
    const trail = (await call(app, 'GET', `/systems/${old.body.id}/audit-trail`, USER.fserra)).body;
    expect(JSON.stringify(trail)).toContain('system.replaced');
  });

  it('un impiego in esercizio: la sostituzione aspetta Compliance e non blocca altre sostituzioni finché non è confermata', async () => {
    const target = SYSTEM.sistema001;
    const r = await call(app, 'POST', '/systems', USER.marco, { name: '[TEST] sostituto di 001', lifecycleStatus: 'pilot', pilotEndsOn: '2027-01-20', replacesSystemId: target });
    expect(r.status).toBe(201);
    expect(r.body.replacesSystem).toBeNull();
    expect(r.body.pendingReplacement).toMatchObject({ role: 'replaces', other: { id: target } });
    expect((await call(app, 'GET', `/systems/${target}`, USER.fserra)).body.lifecycleStatus).toBe('active');
    const t = r.body.pendingReplacement.taskId;
    expect((await decide(t, USER.marco)).status).toBe(403);
    expect((await decide(t, USER.laura, 'request_integration')).status).toBe(200);
    expect((await call(app, 'GET', `/systems/${target}`, USER.fserra)).body.lifecycleStatus).toBe('active');
    // una seconda richiesta, confermata: legame e ritiro
    const r2 = await call(app, 'POST', '/systems', USER.marco, { name: '[TEST] sostituto confermato', replacesSystemId: target });
    expect((await decide(r2.body.pendingReplacement.taskId, USER.laura)).status).toBe(200);
    const after = (await call(app, 'GET', `/systems/${target}`, USER.fserra)).body;
    expect(after.lifecycleStatus).toBe('retired');
    expect(after.replacedBy.id).toBe(r2.body.id);
    const again = await call(app, 'POST', '/systems', USER.marco, { name: '[TEST] terzo', replacesSystemId: target });
    expect([again.status, again.body.error.code]).toEqual([409, 'SYSTEM_ALREADY_REPLACED']);
  });
});

describe('piccoli difetti segnalati dal frontend', () => {
  it('presa visione della sperimentazione: la descrizione vale come finalità; date leggibili con il valore ISO a parte', async () => {
    const r = await call(app, 'POST', '/systems', USER.marco, {
      name: '[TEST] trascrizione riunioni',
      description: 'Come la sintesi riunioni, ma con trascrizione automatica.',
      lifecycleStatus: 'pilot',
      pilotEndsOn: '2027-01-20',
    });
    expect(r.status).toBe(201);
    const t = (await todo(USER.laura)).find((x) => x.category === 'pilot_review' && x.systemId === r.body.id);
    const facts = (await call(app, 'GET', `/tasks/${t.id}`, USER.laura)).body.facts;
    expect(facts.find((f: any) => f.label === 'Finalità').value).toBe('Come la sintesi riunioni, ma con trascrizione automatica.');
    const durata = facts.find((f: any) => f.label === 'Durata');
    expect(durata.value).toBe('dal 30 novembre 2026 al 20 gennaio 2027');
    expect(durata.raw).toBe('2026-11-30/2027-01-20');
  });

  it('registro in parole semplici: decisione tra parentesi, nomi dei campi, accordo del participio', () => {
    const a = readableSummary('Scheda di Analisi Documenti aggiornata (decisione approve_with_conditions): riskLevel, lastReviewDate', []);
    expect(a.text).toBe('Scheda di Analisi Documenti aggiornata (decisione: approvato con condizioni): rischio organizzativo, data dell’ultimo riesame');
    expect(a.codes).toEqual(expect.arrayContaining(['approve_with_conditions', 'riskLevel', 'lastReviewDate']));
    expect(readableSummary('Modifica rilevante completato', []).text).toBe('Modifica rilevante completata');
    expect(readableSummary('Onboarding impiego AI completato', []).text).toBe('Onboarding impiego AI completato');
  });
});
