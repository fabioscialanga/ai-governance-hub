import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { APPLICATION, call, freshApp, PROPOSAL, SYSTEM, TASK, USER } from './helpers.js';

const SCORE_EXPECTED = 80;

let app: FastifyInstance;
beforeAll(async () => {
  app = await freshApp();
});
afterAll(async () => {
  await app?.close();
});

describe('autenticazione e sessione', () => {
  it('senza header, con valori non validi o sconosciuti → 401', async () => {
    for (const h of [undefined, '', 'non-un-uuid', '29999999-0000-4000-8000-000000000999']) {
      const r = await call(app, 'GET', '/dashboard', h as any);
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('UNAUTHENTICATED');
    }
  });
  it('/me restituisce utente, ruolo e tenant derivati dal server', async () => {
    const r = await call(app, 'GET', '/me', USER.fserra);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: USER.fserra, role: 'caio', tenantName: 'Alfa S.p.A.' });
  });
  it('/demo-users elenca gli utenti dei due tenant senza autenticazione (solo sviluppo)', async () => {
    const r = await call(app, 'GET', '/demo-users');
    expect(r.status).toBe(200);
    expect(new Set(r.body.map((u: any) => u.tenantName))).toEqual(new Set(['Alfa S.p.A.', 'Beta S.r.l.']));
  });
  it('header di sicurezza sulle risposte', async () => {
    const r = await call(app, 'GET', '/me', USER.fserra);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['cache-control']).toBe('no-store');
  });
});

describe('dashboard (dati della demo)', () => {
  it('score calcolato con le regole score-1.2.0 e confronto con ottobre dichiarato non omogeneo', async () => {
    const r = await call(app, 'GET', '/dashboard', USER.fserra);
    expect(r.status).toBe(200);
    const g = r.body.governance;
    expect(g.rulesVersion).toBe('score-1.2.0');
    // ottobre era calcolato con score-1.0.0: non confrontabile, la serie riparte (doc 03 §4.3–4.4)
    expect(g.previousScore).toBeNull();
    expect(g.previousRulesVersion).toBe('score-1.0.0');
    expect(g.changeReasons.some((x: string) => x.startsWith('Regole di calcolo cambiate da score-1.0.0 a score-1.2.0'))).toBe(true);
    const comp = Object.fromEntries(g.components.map((c: any) => [c.key, [c.numerator, c.denominator, c.status]]));
    // contano solo profili completi con categoria CONFERMATA: escono SmartHub e 008 (fatti da chiarire) e Selezione CV (categoria proposta)
    expect(comp.inventory).toEqual([11, 17, 'active']);
    expect(comp.risk_approved).toEqual([10, 14, 'active']);
    expect(comp.human_oversight).toEqual([12, 14, 'active']);
    expect(comp.qualified_roles).toEqual([19, 25, 'informational']);
    const [n, d] = comp.requirements_covered;
    expect(n).toBeLessThan(d);
    expect(g.score).toBe(SCORE_EXPECTED);
  });
  // MVP 2 (0.7.0, AC.12): la validazione dell'analisi delle cause di Supporto Clienti è ora una DECISIONE di Franco
  // (correzione del difetto «due caselle sì/no»): le decisioni diventano quattro e l'incidente «attende» Franco.
  it('quattro decisioni (compresa la validazione dell’analisi), quattro workflow e quattordici impieghi', async () => {
    const r = await call(app, 'GET', '/dashboard', USER.fserra);
    expect(r.body.decisions.map((d: any) => d.title)).toEqual([
      'Accettare il rischio residuo di Analisi Documenti',
      'Confermare Selezione CV come sistema ad alto rischio',
      'Validare l’analisi delle cause dell’incidente su Supporto Clienti',
      'Avviare la preparazione del rinnovo con Altavela AI',
    ]);
    expect(r.body.workflows.map((w: any) => [w.title, w.currentStep, w.totalSteps, w.state])).toEqual([
      ['Onboarding · SmartHub Assist', 5, 8, 'blocked'],
      ['Modifica rilevante · Analisi Documenti', 6, 6, 'awaiting_you'],
      ['Incidente · Supporto Clienti', 5, 7, 'awaiting_you'],
      ['Usi non autorizzati · 3 casi rilevati', 4, 6, 'in_progress'],
      // MVP 2: secondo incidente dimostrativo, da classificare (attività a Paolo Greco)
      ['Incidente · Selezione CV', 2, 7, 'in_progress'],
    ]);
    expect(r.body.workflows[0].note).toBe('manca 1 prova, 1 obbligo da determinare');
    const p = r.body.portfolio;
    expect(p).toHaveLength(14);
    const by = (code: string) => p.find((x: any) => x.code === code);
    expect(by('013')).toMatchObject({ attention: 'decision', riskLevel: 'high', aiActCategory: 'minimal' });
    expect(by('011')).toMatchObject({ attention: 'decision', aiActCategory: 'high_risk' });
    // MVP 2: Supporto Clienti (012) ha ora una decisione di Franco (validazione dell'analisi delle cause)
    expect(['014', '006', '012', '005', '008'].map((c) => by(c).attention)).toEqual(['attention', 'attention', 'decision', 'attention', 'attention']);
    expect(r.body.proposals).toHaveLength(1);
    expect(r.body.proposals[0].id).toBe(PROPOSAL.sharedReviewer);
  });
});

describe('registro per impieghi e applicativi (U1)', () => {
  it('lo stesso applicativo ospita due impieghi con inquadramenti diversi', async () => {
    const r = await call(app, 'GET', '/applications', USER.fserra);
    const hr = r.body.find((a: any) => a.id === APPLICATION.hrTechSuite);
    expect(hr.systems.map((s: any) => [s.code, s.aiActCategory])).toEqual([
      ['009', 'minimal'],
      ['011', 'high_risk'],
    ]);
    const list = await call(app, 'GET', `/systems?applicationId=${APPLICATION.hrTechSuite}`, USER.fserra);
    expect(list.body.map((s: any) => s.applicationName)).toEqual(['HR Tech Suite', 'HR Tech Suite']);
  });
  it('la scheda espone ruolo con data di verifica, categoria AI Act separata dal rischio e profilo con fatti ignoti', async () => {
    const r = await call(app, 'GET', `/systems/${SYSTEM.smartHub}`, USER.fserra);
    expect(r.body.role).toEqual({ aiActRoles: ['provider', 'deployer'], roleVerifiedAt: '2026-11-05' });
    expect(r.body.classification).toMatchObject({ aiActCategory: 'transparency_only', riskLevel: 'medium', aiActClassStatus: 'proposed' });
    expect(r.body.profile.openFacts).toEqual(['system.dpiaScreeningHighRisk']);
    expect(r.body.applicability).toMatchObject({ rulesVersion: '1.0.0', catalogVersion: '2026.11-1', provisional: true });
    const pilot = await call(app, 'GET', `/systems/${SYSTEM.sistema008Pilot}`, USER.fserra);
    expect(pilot.body).toMatchObject({ lifecycleStatus: 'pilot', pilotEndsOn: '2027-01-31', role: { aiActRoles: null, roleVerifiedAt: null } });
    expect(pilot.body.profile.openFacts).toEqual(['system.aiActRoles', 'system.usesExternalProcessor']);
  });
  it('una sperimentazione senza data di fine è rifiutata; il codice dell’impiego non si riassegna', async () => {
    expect((await call(app, 'POST', '/systems', USER.fserra, { name: '[TEST] pilota', lifecycleStatus: 'pilot' })).status).toBe(400);
    const created = await call(app, 'POST', '/systems', USER.fserra, { name: '[TEST] pilota ok', lifecycleStatus: 'pilot', pilotEndsOn: '2027-02-15' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ code: '015', lifecycleStatus: 'pilot', workflowId: null });
  });
});

describe('obblighi dal catalogo per classe e ruolo (U2)', () => {
  it('Analisi Documenti: rischio organizzativo alto ma utilizzatore e non ad alto rischio AI Act → nessun obbligo del fornitore', async () => {
    const r = await call(app, 'GET', `/systems/${SYSTEM.analisiDocumenti}/compliance-chain`, USER.fserra);
    const codes = r.body.rows.map((x: any) => x.requirement.code);
    for (const c of ['AIA-9', 'AIA-10', 'AIA-11', 'AIA-12', 'AIA-13', 'AIA-14', 'AIA-15', 'AIA-26-2', 'AIA-27']) expect(codes).not.toContain(c);
    expect(codes).toEqual(expect.arrayContaining(['BASE-1', 'AIA-4', 'AIA-5', 'GDPR-35', 'POL-4', 'POL-6']));
  });
  it('Selezione CV: alto rischio Allegato III da utilizzatore → obblighi art. 26 applicabili ma non ancora in vigore', async () => {
    const r = await call(app, 'GET', `/systems/${SYSTEM.selezioneCv}/compliance-chain`, USER.fserra);
    const row = r.body.rows.find((x: any) => x.requirement.code === 'AIA-26-2');
    expect(row).toMatchObject({ applicability: 'applicable', appliesFrom: '2027-12-02', inForce: false, status: 'not_due' });
    expect(r.body.rows.find((x: any) => x.requirement.code === 'AIA-9')).toBeUndefined();
    expect(r.body.summary.notDue).toBeGreaterThan(0);
    expect(r.body.applicability.provisional).toBe(true);
  });
  it('un fatto ignoto rende l’obbligo da determinare (non coperto); chiarito il fatto, l’obbligo si ricalcola', async () => {
    let chain = await call(app, 'GET', `/systems/${SYSTEM.smartHub}/compliance-chain`, USER.fserra);
    const dpia = chain.body.rows.find((x: any) => x.requirement.code === 'GDPR-35');
    expect(dpia).toMatchObject({ applicability: 'undetermined', status: 'broken', unknownFacts: ['system.dpiaScreeningHighRisk'] });
    expect(dpia.gap.missing).toBe('Applicabilità da determinare');
    const before = chain.body.summary;
    const p = await call(app, 'PATCH', `/systems/${SYSTEM.smartHub}`, USER.fserra, {
      profile: { dpiaScreeningHighRisk: true },
      rationale: 'Screening DPIA eseguito: trattamento a rischio elevato.',
    });
    expect(p.status).toBe(200);
    expect(p.body.change.obligations.changed).toContain('GDPR-35');
    chain = await call(app, 'GET', `/systems/${SYSTEM.smartHub}/compliance-chain`, USER.fserra);
    expect(chain.body.rows.find((x: any) => x.requirement.code === 'GDPR-35')).toMatchObject({ applicability: 'applicable', status: 'broken' });
    expect(chain.body.summary.undetermined).toBe(before.undetermined - 1);
    // ripristino del fatto ignoto per gli altri test
    await call(app, 'PATCH', `/systems/${SYSTEM.smartHub}`, USER.fserra, { profile: { dpiaScreeningHighRisk: null }, rationale: 'Ripristino del dato per il test.' });
  });
  it('fatti del profilo validati sul vocabolario del catalogo', async () => {
    expect((await call(app, 'PATCH', `/systems/${SYSTEM.smartHub}`, USER.fserra, { profile: { inventato: true }, rationale: 'fatto inesistente' })).status).toBe(400);
    expect((await call(app, 'PATCH', `/systems/${SYSTEM.smartHub}`, USER.fserra, { profile: { gdprRole: 'imperatore' }, rationale: 'valore inesistente' })).status).toBe(400);
    const facts = await call(app, 'GET', '/catalog/profile-facts', USER.fserra);
    expect(facts.body.catalogVersion).toBe('2026.11-1');
    expect(facts.body.facts.some((f: any) => f.key === 'system.aiActRoles')).toBe(true);
  });
});

describe('presidi attivabili (U12)', () => {
  it('stato dei presidi esposto al client, con quelli sempre attivi', async () => {
    const a = await call(app, 'GET', '/modules', USER.fserra);
    const b = await call(app, 'GET', '/modules', USER.anna);
    const act = (r: any) => r.body.filter((m: any) => m.active).map((m: any) => m.key);
    expect(act(a)).toContain('incidents');
    expect(act(b)).toEqual(['registry', 'classification', 'evidence', 'change_management', 'wizard', 'navigator']);
    expect(a.body.find((m: any) => m.key === 'registry').alwaysOn).toBe(true);
    const me = await call(app, 'GET', '/me', USER.anna);
    expect(me.body.activeModules).toEqual(['change_management', 'classification', 'evidence', 'navigator', 'registry', 'wizard']);
  });
  it('un presidio non attivo non genera attività; attivarlo (solo CAIO, con motivazione) le fa comparire', async () => {
    let todo = await call(app, 'GET', '/tasks?filter=todo', USER.anna);
    expect(todo.body.some((t: any) => t.category === 'board_report')).toBe(false);
    expect((await call(app, 'PATCH', '/modules/board_reporting', USER.luca, { active: true, rationale: 'provo ad attivare' })).status).toBe(403);
    expect((await call(app, 'PATCH', '/modules/registry', USER.anna, { active: false, rationale: 'provo a spegnere il registro' })).status).toBe(409);
    const on = await call(app, 'PATCH', '/modules/board_reporting', USER.anna, { active: true, rationale: 'Avvio del reporting trimestrale al vertice.' });
    expect(on.body).toMatchObject({ key: 'board_reporting', active: true });
    todo = await call(app, 'GET', '/tasks?filter=todo', USER.anna);
    expect(todo.body.some((t: any) => t.category === 'board_report')).toBe(true);
    await call(app, 'PATCH', '/modules/board_reporting', USER.anna, { active: false, rationale: 'Ripristino dello stato del seed.' });
  });
  it('Beta senza presidio "people": la componente dei ruoli qualificati non compare nello score', async () => {
    const r = await call(app, 'GET', '/dashboard', USER.anna);
    expect(r.body.governance.components.map((c: any) => c.key)).not.toContain('qualified_roles');
  });
});

describe('scheda impiego SmartHub Assist', () => {
  it('catena di conformità calcolata dal catalogo: 19 obblighi, uno da determinare, uno non ancora in vigore', async () => {
    const r = await call(app, 'GET', `/systems/${SYSTEM.smartHub}/compliance-chain`, USER.fserra);
    expect(r.status).toBe(200);
    expect(r.body.summary).toEqual({ total: 19, applicable: 18, undetermined: 1, complete: 13, inReview: 3, broken: 2, notDue: 1 });
    const row = (code: string) => r.body.rows.find((x: any) => x.requirement.code === code);
    expect(row('AIA-50-1')).toMatchObject({ status: 'complete', evidence: { title: 'Schermata interfaccia v2.1' } });
    expect(row('GDPR-28')).toMatchObject({ status: 'complete', decision: { approverName: 'DPO' } });
    expect(row('POL-4')).toMatchObject({ status: 'broken', evidence: null, gap: { note: 'Procedura definita, nessuna registrazione' } });
    expect(row('AIA-25')).toMatchObject({ status: 'not_due', appliesFrom: '2027-12-02' });
  });
  it('workflow attivo bloccato al passo 5; l’attività sul fatto chiarito nel test precedente si è chiusa da sola', async () => {
    const r = await call(app, 'GET', `/systems/${SYSTEM.smartHub}/workflow`, USER.fserra);
    expect(r.body.steps.map((s: any) => s.state)).toEqual(['done', 'done', 'done', 'done', 'blocked', 'todo', 'todo', 'todo']);
    expect(r.body.blockers.map((b: any) => [b.title, b.ownerName, b.dueDate])).toEqual([['Collegare il registro degli interventi di sorveglianza', null, null]]);
    const t = await call(app, 'GET', `/tasks/${TASK.smartHubDpia}`, USER.fserra);
    expect(t.body).toMatchObject({ status: 'done', outcome: 'fact_resolved' });
  });
  it('registro modifiche in ordine cronologico inverso con limite massimo 100', async () => {
    const r = await call(app, 'GET', `/systems/${SYSTEM.smartHub}/audit-trail?limit=3`, USER.fserra);
    expect(r.status).toBe(200);
    // i primi eventi sono le modifiche fatte dai test precedenti (profilo e ricalcolo degli obblighi)
    expect(r.body.items.map((e: any) => e.action)).toEqual(['applicability.evaluated', 'system.updated', 'task.completed']);
    const seqs = r.body.items.map((e: any) => e.seq);
    expect([...seqs].sort((a, b) => b - a)).toEqual(seqs);
    const next = await call(app, 'GET', `/systems/${SYSTEM.smartHub}/audit-trail?limit=3&before=${r.body.nextBefore}`, USER.fserra);
    expect(next.body.items[0].seq).toBeLessThan(seqs[2]);
    expect((await call(app, 'GET', `/systems/${SYSTEM.smartHub}/audit-trail?limit=500`, USER.fserra)).status).toBe(400);
  });
  it('nessuna rotta modifica o cancella eventi del registro', async () => {
    for (const m of ['PUT', 'PATCH', 'DELETE'] as const) {
      const r = await call(app, m, `/systems/${SYSTEM.smartHub}/audit-trail`, USER.fserra, {});
      expect([404, 405]).toContain(r.status);
    }
  });
});

describe('attività', () => {
  it('Da fare: 5 attività (lo screening DPIA si è chiuso col fatto chiarito); In attesa di altri: 3', async () => {
    const todo = await call(app, 'GET', '/tasks?filter=todo', USER.fserra);
    expect(todo.body).toHaveLength(5);
    // MVP 2: la validazione dell'analisi delle cause è una decisione (prima era un'attività operativa)
    expect(todo.body.filter((t: any) => t.kind === 'decision')).toHaveLength(4);
    const waiting = await call(app, 'GET', '/tasks?filter=waiting', USER.fserra);
    expect(waiting.body).toHaveLength(3);
  });
  it('dettaglio della decisione con condizioni valutate dal server', async () => {
    const r = await call(app, 'GET', `/tasks/${TASK.analisiApproval}`, USER.fserra);
    expect(r.body.conditions.map((c: any) => [c.key, c.satisfied])).toEqual([
      ['risk_assessment_updated', true],
      ['test_report_after_change', true],
      ['segregation', true],
      ['dpia_updated', false],
    ]);
    expect(r.body.allowedActions).toEqual(['approve', 'request_integration', 'approve_with_conditions', 'restrict_scope', 'suspend']);
    expect(r.body.workflow.steps.map((s: any) => s.state)).toEqual(['done', 'done', 'done', 'done', 'blocked', 'current']);
  });
});

describe('gate e decisioni', () => {
  const url = `/tasks/${TASK.analisiApproval}/decision`;
  it('approve con condizioni non soddisfatte → 409 GATE_NOT_SATISFIED con details.unmet', async () => {
    const r = await call(app, 'POST', url, USER.fserra, { action: 'approve', rationale: 'Rischio residuo accettabile dopo i test.' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('GATE_NOT_SATISFIED');
    expect(r.body.error.details.unmet.map((u: any) => u.key)).toEqual(['dpia_updated']);
  });
  it('approve_with_conditions senza condizioni esplicite: 400 (non è una scorciatoia al gate)', async () => {
    const r = await call(app, 'POST', url, USER.fserra, { action: 'approve_with_conditions', rationale: 'Approvo con condizioni.', conditions: [] });
    expect(r.status).toBe(400);
  });
  it('condizioni dichiarate dal client non aprono il gate', async () => {
    const r = await call(app, 'POST', url, USER.fserra, {
      action: 'approve',
      rationale: 'Dichiaro tutto soddisfatto.',
      conditions: [{ key: 'dpia_updated', satisfied: true }],
    });
    expect(r.status).toBe(409);
  });
  it('motivazione assente o troppo corta → 400; azione non valida → 400', async () => {
    expect((await call(app, 'POST', url, USER.fserra, { action: 'approve' })).status).toBe(400);
    expect((await call(app, 'POST', url, USER.fserra, { action: 'approve', rationale: '   ok   ' })).status).toBe(400);
    expect((await call(app, 'POST', url, USER.fserra, { action: 'force', rationale: 'Motivazione lunga abbastanza.' })).status).toBe(400);
    expect((await call(app, 'POST', url, USER.fserra, { action: 'approve', rationale: 'Motivazione lunga abbastanza.', extra: 1 })).status).toBe(400);
  });
  it('chi non è assegnatario non decide (403)', async () => {
    const r = await call(app, 'POST', url, USER.laura, { action: 'approve', rationale: 'Provo ad approvare al posto del CAIO.' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('FORBIDDEN');
  });
  it('chi ha eseguito la valutazione non può approvarla → 403 SEGREGATION_OF_DUTIES (e il tentativo è registrato)', async () => {
    const r = await call(app, 'POST', `/tasks/${TASK.sodFria007}/decision`, USER.laura, { action: 'approve', rationale: 'Approvo la FRIA che ho redatto.' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    const beta = await call(app, 'POST', `/tasks/${TASK.betaSodApproval}/decision`, USER.anna, { action: 'approve', rationale: 'Approvo la mia rivalutazione.' });
    expect(beta.status).toBe(403);
    expect(beta.body.error.code).toBe('SEGREGATION_OF_DUTIES');
    const trail = await call(app, 'GET', `/systems/${SYSTEM.betaChatbot}/audit-trail?limit=5`, USER.anna);
    expect(trail.body.items.some((e: any) => e.action === 'security.segregation_denied')).toBe(true);
  });
});

describe('approvazione con condizioni (consuma il task del seed)', () => {
  it('la condizione condizionabile (DPIA) diventa una condizione con owner e scadenza a 30 giorni', async () => {
    const r = await call(app, 'POST', `/tasks/${TASK.analisiApproval}/decision`, USER.fserra, {
      action: 'approve_with_conditions',
      rationale: 'Rischio residuo accettabile; la DPIA va aggiornata entro 30 giorni.',
      conditions: ['Doppia validazione anche sulle clausole di recesso'],
    });
    expect(r.status).toBe(200);
    expect(r.body.waivedConditions.map((w: any) => w.key)).toEqual(['dpia_updated']);
    expect(r.body.workflow.status).toBe('completed');
    const marco = await call(app, 'GET', '/tasks?filter=todo', USER.marco);
    const cond = marco.body.find((t: any) => t.id === TASK.analisiDpiaUpdate);
    expect(cond.category).toBe('decision_condition');
    expect(cond.dueDate <= '2026-12-30').toBe(true);
    expect(marco.body.some((t: any) => t.title === 'Condizione: Doppia validazione anche sulle clausole di recesso')).toBe(true);
  });
});

describe('isolamento tra tenant', () => {
  it('le risorse di un altro tenant rispondono 404 come le inesistenti', async () => {
    const foreign = [
      `/systems/${SYSTEM.smartHub}`,
      `/systems/${SYSTEM.smartHub}/compliance-chain`,
      `/systems/${SYSTEM.smartHub}/workflow`,
      `/systems/${SYSTEM.smartHub}/audit-trail`,
      `/tasks/${TASK.analisiApproval}`,
    ];
    for (const u of foreign) {
      const r = await call(app, 'GET', u, USER.anna);
      expect(r.status, u).toBe(404);
      expect(r.body.error.code).toBe('NOT_FOUND');
    }
    const post = await call(app, 'POST', `/tasks/${TASK.analisiApproval}/decision`, USER.anna, { bogus: true });
    expect(post.status).toBe(404);
    const patch = await call(app, 'PATCH', `/systems/${SYSTEM.smartHub}`, USER.anna, { name: 'x', rationale: 'tentativo cross-tenant' });
    expect(patch.status).toBe(404);
    const prop = await call(app, 'POST', `/proposals/${PROPOSAL.sharedReviewer}/resolve`, USER.anna, { outcome: 'accepted', rationale: 'tentativo cross-tenant' });
    expect(prop.status).toBe(404);
  });
  it('elenchi e dashboard non contengono dati dell\'altro tenant (canarini)', async () => {
    const a = await call(app, 'GET', '/dashboard', USER.fserra);
    const b = await call(app, 'GET', '/dashboard', USER.anna);
    expect(a.raw).not.toContain('CANARY-BETA');
    expect(b.raw).not.toContain('CANARY-ALFA');
    expect(b.body.portfolio).toHaveLength(3); // i due impieghi di Beta più quello nato dalla sessione dimostrativa del Wizard
    const sysA = await call(app, 'GET', '/systems', USER.fserra);
    expect(sysA.raw).toContain('CANARY-ALFA');
    expect(sysA.raw).not.toContain('CANARY-BETA');
    const filtered = await call(app, 'GET', `/systems?ownerId=${'20000000-0000-4000-8000-000000000102'}`, USER.fserra);
    expect(filtered.body).toEqual([]);
  });
  it('un tenantId inviato dal client non ha effetto', async () => {
    const r = await call(app, 'GET', `/systems?tenantId=${'10000000-0000-4000-8000-000000000002'}`, USER.fserra);
    expect(r.status).toBe(400);
  });
});

describe('autorizzazione per ruolo', () => {
  it('board e auditor non creano né modificano sistemi', async () => {
    for (const u of [USER.roberto, USER.elena]) {
      expect((await call(app, 'POST', '/systems', u, { name: 'Tentativo' })).status).toBe(403);
      expect((await call(app, 'PATCH', `/systems/${SYSTEM.smartHub}`, u, { name: 'x', rationale: 'tentativo non ammesso' })).status).toBe(403);
    }
  });
  it('un system owner non può impostare la classificazione del proprio sistema', async () => {
    const r = await call(app, 'PATCH', `/systems/${SYSTEM.smartHub}`, USER.fserra, { riskLevel: 'medium', rationale: 'conferma della proposta esistente' });
    // Franco è caio: può proporre (qui senza cambiare il valore); Giulia, owner di Selezione CV, no
    expect(r.status).toBe(200);
    const g = await call(app, 'PATCH', `/systems/${SYSTEM.selezioneCv}`, USER.giulia, { riskLevel: 'low', rationale: 'provo a classificare da sola' });
    expect(g.status).toBe(403);
  });
  it('un system owner modifica solo i propri sistemi', async () => {
    const r = await call(app, 'PATCH', `/systems/${SYSTEM.smartHub}`, USER.marco, { name: 'Altro', rationale: 'non è un mio sistema' });
    expect(r.status).toBe(403);
  });
});

describe('proposte del Navigator', () => {
  it('elenco per sistema con fonti', async () => {
    const r = await call(app, 'GET', `/proposals?systemId=${SYSTEM.smartHub}`, USER.fserra);
    expect(r.body).toHaveLength(1);
    expect(r.body[0].sources.length).toBeGreaterThan(0);
  });
});
