/**
 * Regressioni della verifica di fase 3 (SEC-67, T-81…T-86) e richieste di leggibilità del frontend.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { APPLICATION, call, freshApp, runPilotExpiry, TENANT, TEST_DB, USER } from './helpers.js';
import { setReferenceDate } from '../src/util/dates.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = await freshApp();
});
afterAll(async () => {
  setReferenceDate('2026-11-30');
  await app?.close();
});

const S006 = '30000000-0000-4000-8000-000000000006'; // attivo, owner Marco
const codes = async (id: string) => (await call(app, 'GET', `/systems/${id}/compliance-chain`, USER.fserra)).body.rows.map((r: any) => r.requirement.code).sort();
const decide = (taskId: string, user: string, action = 'approve') =>
  call(app, 'POST', `/tasks/${taskId}/decision`, user, { action, rationale: 'Verifica eseguita sui documenti.' });
const patch = (user: string, id: string, body: Record<string, unknown>, rationale = 'Dichiarazione di prova.') =>
  call(app, 'PATCH', `/systems/${id}`, user, { ...body, rationale });

async function withdraw(id: string, user = USER.marco) {
  const card = (await call(app, 'GET', `/systems/${id}`, user)).body;
  const d = card.pendingDeclaration;
  if (!d) return;
  const body: Record<string, unknown> = {};
  const profile: Record<string, unknown> = {};
  for (const c of d.changes) {
    if (c.field.startsWith('profile.')) profile[c.field.slice(8)] = c.before;
    else body[c.field] = c.before;
  }
  if (Object.keys(profile).length) body.profile = profile;
  await patch(user, id, body, 'Ritiro della proposta.');
}

/** 006 con GDPR-35 applicabile per due vie (screening DPIA e monitoraggio sistematico): aumentare vale subito. */
async function twoPaths() {
  await withdraw(S006);
  const r = await patch(USER.marco, S006, {
    personalData: true,
    profile: { gdprRole: 'controller', dpiaScreeningHighRisk: true, systematicMonitoringPublicArea: true, usesExternalProcessor: true, solelyAutomatedDecisionLegalEffects: true },
  });
  expect(r.status).toBe(200);
  expect(r.body.change.declaration).toBeNull();
  const c = await codes(S006);
  expect(c).toEqual(expect.arrayContaining(['GDPR-22', 'GDPR-28', 'GDPR-35']));
  return c;
}

describe('T-81 — dichiarazioni concorrenti', () => {
  it('due PATCH simultanei: una sola proposta, anteprima complessiva (anche GDPR-35), una sola attività aperta', async () => {
    await twoPaths();
    const [a, b] = await Promise.all([
      patch(USER.marco, S006, { profile: { dpiaScreeningHighRisk: false, usesExternalProcessor: false } }, 'Dichiarazione A'),
      patch(USER.marco, S006, { profile: { systematicMonitoringPublicArea: false, solelyAutomatedDecisionLegalEffects: false } }, 'Dichiarazione B'),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const ids = new Set([a.body.change.declaration?.id, b.body.change.declaration?.id].filter(Boolean));
    expect(ids.size).toBe(1);
    const card = (await call(app, 'GET', `/systems/${S006}`, USER.fserra)).body;
    expect(card.pendingDeclaration.preview.removed).toEqual(expect.arrayContaining(['GDPR-22', 'GDPR-28', 'GDPR-35']));
    expect(card.pendingDeclaration.changes).toHaveLength(4);
    // una sola attività di conferma aperta: quella della proposta complessiva
    const todo = (await call(app, 'GET', '/tasks?filter=todo', USER.laura)).body.filter((t: any) => t.category === 'profile_declaration' && t.systemId === S006);
    expect(todo.map((t: any) => t.id)).toEqual([card.pendingDeclaration.taskId]);
    await withdraw(S006);
  });

  it('il database rifiuta una seconda proposta aperta sullo stesso impiego (indice unico parziale)', async () => {
    await twoPaths();
    const r = await patch(USER.marco, S006, { profile: { usesExternalProcessor: false } });
    expect(r.body.change.declaration.status).toBe('pending');
    const client = new pg.Client({ connectionString: TEST_DB });
    await client.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
      await expect(
        client.query(
          `insert into profile_declarations (tenant_id, system_id, status, changes, preview, rationale, declared_by)
           values ($1, $2, 'pending', '{}'::jsonb, '{"removed":[],"added":[],"changed":[],"postponed":[]}'::jsonb, 'x', $3)`,
          [TENANT.alfa, S006, USER.marco],
        ),
      ).rejects.toMatchObject({ code: '23505' });
      await client.query('rollback');
    } finally {
      await client.end();
    }
    await withdraw(S006);
  });

  it('T-85 — alla conferma l’effetto è ricalcolato: se i dati sono cambiati per altre vie e toglierebbe un obbligo non mostrato, 409 DECLARATION_STALE', async () => {
    await twoPaths();
    // la proposta toglie GDPR-28; GDPR-35 resta per la via del monitoraggio
    const r = await patch(USER.marco, S006, { profile: { dpiaScreeningHighRisk: false, usesExternalProcessor: false } });
    const d = r.body.change.declaration;
    expect(d.preview.removed).toContain('GDPR-28');
    expect(d.preview.removed).not.toContain('GDPR-35');
    // i dati cambiano fuori dal PATCH (come l'effetto di un workflow): sparisce l'altra via
    const client = new pg.Client({ connectionString: TEST_DB });
    await client.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
      await client.query(`update ai_systems set profile = profile || '{"systematicMonitoringPublicArea": false}'::jsonb where id = $1`, [S006]);
      await client.query('commit');
    } finally {
      await client.end();
    }
    const res = await decide(d.taskId, USER.laura);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DECLARATION_STALE');
    expect(res.body.error.details.removed).toContain('GDPR-35');
    expect(await codes(S006)).toContain('GDPR-28'); // nulla è stato applicato
    // chi conferma può respingerla
    expect((await decide(d.taskId, USER.laura, 'request_integration')).status).toBe(200);
    await patch(USER.marco, S006, { profile: { systematicMonitoringPublicArea: true } }, 'Ripristino.');
  });
});

describe('T-82 — un impiego creato già "ridotto" non sfugge alla verifica', () => {
  it('sperimentazione con personalData=false: nasce con gli obblighi del caso prudente e una proposta da confermare', async () => {
    const common = { lifecycleStatus: 'pilot', pilotEndsOn: '2027-02-15', aiActRoles: ['deployer'], profile: { gdprRole: 'controller' } };
    const honest = await call(app, 'POST', '/systems', USER.marco, { name: '[TEST] onesta', ...common, personalData: true });
    const reduced = await call(app, 'POST', '/systems', USER.marco, { name: '[TEST] ridotta', ...common, personalData: false });
    expect([honest.status, reduced.status]).toEqual([201, 201]);
    // personalData=true non riduce nulla: vale subito
    expect(honest.body.data.personalData).toBe(true);
    // personalData=false toglie obblighi rispetto al caso "ignoto": resta proposta
    expect(reduced.body.data.personalData).toBeNull();
    const d = reduced.body.pendingDeclaration;
    expect(d).toMatchObject({ status: 'pending', declaredBy: USER.marco, confirmerName: 'Laura Conti' });
    expect(d.changes.map((c: any) => c.field)).toContain('personalData');
    expect(d.preview.removed.length).toBeGreaterThan(0);
    const nHonest = (await codes(honest.body.id)).length;
    const nReduced = (await codes(reduced.body.id)).length;
    expect(nReduced).toBeGreaterThanOrEqual(nHonest);
    // chi ha dichiarato non conferma; Compliance sì
    expect((await decide(d.taskId, USER.marco)).status).toBe(403);
    expect((await decide(d.taskId, USER.laura)).status).toBe(200);
    const after = (await call(app, 'GET', `/systems/${reduced.body.id}`, USER.marco)).body;
    expect(after.data.personalData).toBe(false);
    expect(after.pendingDeclaration).toBeNull();
    expect((await codes(reduced.body.id)).length).toBeLessThan(nReduced);
  });

  it('vale per ogni via di creazione: anche una bozza (che entra subito in onboarding)', async () => {
    const r = await call(app, 'POST', '/systems', USER.marco, { name: '[TEST] bozza ridotta', personalData: false });
    expect(r.status).toBe(201);
    expect(r.body.pendingDeclaration?.status).toBe('pending');
    expect(r.body.data.personalData).toBeNull();
  });
});

describe('T-83 — sperimentazione scaduta e ricreata', () => {
  it('finché la decisione sulla scaduta è aperta, lo stesso responsabile o applicativo non ne apre un’altra; la sostituzione non riparte da zero', async () => {
    const first = await call(app, 'POST', '/systems', USER.giulia, {
      name: '[TEST] pilota HR',
      lifecycleStatus: 'pilot',
      pilotEndsOn: '2027-01-10',
      applicationId: APPLICATION.hrTechSuite,
    });
    expect(first.status).toBe(201);
    setReferenceDate('2027-01-20');
    try {
      // giro 24 (voce 4): la scadenza la applica il giro automatico (una lettura non scrive)
      await runPilotExpiry(TENANT.alfa);
      expect((await call(app, 'GET', `/systems/${first.body.id}`, USER.giulia)).body.lifecycleStatus).toBe('suspended');
      // stesso responsabile
      const again = await call(app, 'POST', '/systems', USER.giulia, { name: '[TEST] pilota HR bis', lifecycleStatus: 'pilot', pilotEndsOn: '2027-03-01' });
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('PILOT_EXPIRED_UNDECIDED');
      expect(again.body.error.details.systemId).toBe(first.body.id);
      // stesso applicativo, altro responsabile
      const otherOwner = await call(app, 'POST', '/systems', USER.marco, {
        name: '[TEST] pilota HR ter',
        lifecycleStatus: 'pilot',
        pilotEndsOn: '2027-03-01',
        applicationId: APPLICATION.hrTechSuite,
      });
      expect(otherOwner.status).toBe(409);
      // finché il CAIO non decide, la sperimentazione scaduta non si sostituisce (T-88)
      const replacing = await call(app, 'POST', '/systems', USER.giulia, {
        name: '[TEST] pilota HR sostituto',
        lifecycleStatus: 'pilot',
        pilotEndsOn: '2027-03-01',
        replacesSystemId: first.body.id,
      });
      expect(replacing.status).toBe(409);
      expect(replacing.body.error.code).toBe('PILOT_EXPIRED_UNDECIDED');
      const draft = await call(app, 'POST', '/systems', USER.giulia, { name: '[TEST] HR in esercizio', replacesSystemId: first.body.id });
      expect(draft.status).toBe(409);
      // dopo la decisione del CAIO una nuova sperimentazione è di nuovo possibile
      const t = (await call(app, 'GET', '/tasks?filter=todo', USER.fserra)).body.find((x: any) => x.systemId === first.body.id && x.category === 'pilot_expired');
      expect((await decide(t.id, USER.fserra, 'suspend')).status).toBe(200);
      const later = await call(app, 'POST', '/systems', USER.giulia, { name: '[TEST] pilota HR nuova', lifecycleStatus: 'pilot', pilotEndsOn: '2027-03-01' });
      expect(later.status).toBe(201);
    } finally {
      setReferenceDate('2026-11-30');
    }
  });
});

describe('T-84, T-86 — presidi', () => {
  it('una seconda richiesta uguale restituisce quella in attesa: una sola attività; pendingChange con il nome di chi chiede', async () => {
    const r1 = await call(app, 'PATCH', '/modules/vendors', USER.fserra, { active: false, rationale: 'Fornitori gestiti altrove.' });
    const r2 = await call(app, 'PATCH', '/modules/vendors', USER.fserra, { active: false, rationale: 'Ripeto la richiesta.' });
    expect([r1.status, r2.status]).toEqual([202, 202]);
    expect(r2.body.pendingChange.taskId).toBe(r1.body.pendingChange.taskId);
    expect(r1.body.pendingChange.requestedByName).toBe('Franco Serra');
    const open = (await call(app, 'GET', '/tasks?filter=todo', USER.laura)).body.filter((t: any) => t.category === 'module_change');
    expect(open).toHaveLength(1);
    expect((await call(app, 'PATCH', '/modules/vendors', USER.fserra, { active: true, rationale: 'Ritiro della richiesta di disattivazione.' })).status).toBe(200);
  });

  it('spegnere il report al board richiede la seconda approvazione', async () => {
    const mods = (await call(app, 'GET', '/modules', USER.fserra)).body;
    const br = mods.find((m: any) => m.key === 'board_reporting');
    expect(br.requiresSecondApproval).toBe(true);
    if (!br.active) expect((await call(app, 'PATCH', '/modules/board_reporting', USER.fserra, { active: true, rationale: 'Attivazione del presidio per la prova.' })).status).toBe(200);
    const off = await call(app, 'PATCH', '/modules/board_reporting', USER.fserra, { active: false, rationale: 'Report fatti a mano.' });
    expect(off.status).toBe(202);
    expect(off.body.active).toBe(true);
    expect((await call(app, 'PATCH', '/modules/board_reporting', USER.fserra, { active: true, rationale: 'Ritiro della richiesta di disattivazione.' })).status).toBe(200);
  });
});

describe('Testi leggibili per l’interfaccia', () => {
  it('l’attività di verifica di una dichiarazione mostra domande, valori e obblighi in parole semplici', async () => {
    await twoPaths();
    const r = await patch(USER.marco, S006, { profile: { usesExternalProcessor: false } }, 'Nessun responsabile esterno.');
    const task = (await call(app, 'GET', `/tasks/${r.body.change.declaration.taskId}`, USER.laura)).body;
    const text = JSON.stringify(task.facts);
    expect(text).not.toMatch(/profile\.|GDPR-28/);
    expect(task.facts[0]).toEqual({ label: 'Un fornitore esterno tratta dati personali per nostro conto?', value: 'oggi: sì · dichiarato: no' });
    expect(task.facts[1].label).toBe('Obblighi che non varrebbero più');
    expect(task.facts[1].value).toContain('Responsabile del trattamento');
    expect(task.note).not.toContain('GDPR-28');
    expect(task.declaration.changes[0]).toMatchObject({ field: 'profile.usesExternalProcessor', beforeText: 'sì', afterText: 'no' });
    expect(task.declaration.obligations.removed).toContainEqual(expect.objectContaining({ code: 'GDPR-28', title: 'Responsabile del trattamento' }));
    await withdraw(S006);
  });

  it('il registro usa frasi in italiano semplice e tiene i codici a parte (T-211: nella presentazione, la voce resta com’è)', async () => {
    await patch(USER.marco, S006, { modelName: 'modello-nuovo', profile: { profiling: true } }, 'Cambio di modello.');
    const items = (await call(app, 'GET', `/systems/${S006}/audit-trail`, USER.fserra, undefined)).body.items;
    for (const e of items) {
      expect(e.presentation).not.toMatch(/profile\.[a-z]|Decisione "[a-z_]+"|\bGDPR-\d|\bAIA-\d/);
      expect(e.summary).toBe(e.technicalSummary);
      expect(Array.isArray(e.codes)).toBe(true);
    }
    const ch = items.find((e: any) => e.action === 'system.relevant_change');
    expect(ch.presentation).toContain('modello');
    expect(ch.presentation).toContain('profilazione delle persone');
    const org = (await call(app, 'GET', '/audit-trail', USER.elena)).body.items;
    expect(org.length).toBeGreaterThan(0);
    for (const e of org) expect(e.presentation).not.toMatch(/Decisione "[a-z_]+"/);
  });

  it('il catalogo dei fatti porta domanda e "chi di solito conosce la risposta"', async () => {
    const facts = (await call(app, 'GET', '/catalog/profile-facts', USER.marco)).body.facts;
    const f = facts.find((x: any) => x.key === 'system.usesExternalProcessor');
    expect(f).toMatchObject({ question: 'Un fornitore esterno tratta dati personali per nostro conto?', askWho: 'Acquisti o il DPO' });
    const g = facts.find((x: any) => x.key === 'system.gdprRole');
    expect(g.valueLabels.controller).toBe('titolare (decidiamo noi come e perché)');
  });
});
