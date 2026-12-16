/**
 * Iniziative e valore (contratto ini-0.1.0): casi buoni e d'attacco. Le prove d'attacco del §12 (approvare la propria
 * iniziativa anche tramite un account «invitato», responsabile di un impiego che rileva o misura, modifiche dopo il
 * congelamento anche dritte nel database, effetto e misure per persona nel corpo, rettifiche concorrenti, impieghi e
 * origini di un'altra organizzazione, vertice senza righe di costo, corsa fra due decisioni, impostazioni allentate,
 * ruolo cambiato durante la decisione, testi con formule e HTML), più altro tenant, ruolo sbagliato e campi decisi dal
 * server mandati dal cliente.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { FastifyInstance } from 'fastify';
import * as schema from '../src/db/schema.js';
import type { Db } from '../src/db/client.js';
import { withTenant } from '../src/db/client.js';
import { setReferenceDate } from '../src/util/dates.js';
import { decideInitiativeApproval } from '../src/domain/initiatives-service.js';
import { call, freshApp, SYSTEM, TEST_ADMIN_DB, TEST_DB, TEST_STORAGE, TENANT, USER } from './helpers.js';
import { resetAndSeed } from '../src/seed/run.js';
import { upgradeInitiatives } from '../src/seed/initiatives-demo.js';

let app: FastifyInstance;
let pool: pg.Pool;
const q = async (text: string, params: unknown[] = []) => (await pool.query(text, params)).rows;
const get = async (id: string, user = USER.fserra) => (await call(app, 'GET', `/initiatives/${id}`, user)).body;
const openTask = async (iniId: string, category: string) => (await q(`select * from tasks where subject_id = $1 and category = $2 and status = 'open'`, [iniId, category]))[0];

const CATS = ['compute', 'licences_services', 'data', 'people_consulting', 'integration', 'operations', 'decommissioning', 'compliance'];
const cost = (over: Record<string, unknown> = {}) => ({ category: 'compute', nature: 'recurring', kind: 'planned', period: '2027', amountEur: 10000, isEstimate: true, afterRetirement: false, source: 'estimate', ...over });
const benefit = (over: Record<string, unknown> = {}) => ({
  family: 'operational',
  metric: 'Tempo medio di lavorazione di una pratica',
  unit: 'minuti',
  definition: 'Minuti medi dalla presa in carico alla chiusura, dal registro delle pratiche',
  direction: 'decrease',
  targetValue: 30,
  comparisonMethod: 'control_group',
  comparisonNote: 'Ufficio non ancora coinvolto',
  firstMeasureOn: '2027-03-01',
  measuredOnStaff: false,
  isPrimary: true,
  ...over,
});

let ini1 = ''; // Analisi Documenti, proposta da Marco (responsabile dell'impiego)
let ini2 = ''; // SmartHub Assist, proposta da Chiara (Acquisti): il CAIO è responsabile dell'impiego
let ben1 = '';

beforeAll(async () => {
  app = await freshApp();
  pool = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
});
afterAll(async () => {
  setReferenceDate('2026-11-30');
  await pool?.end();
  await app?.close();
});

describe('presidio, organizzazioni, ruoli', () => {
  it('presidio spento → 409 MODULE_INACTIVE; acceso dichiara la funzione «initiatives» in GET /modules', async () => {
    const off = await call(app, 'GET', '/initiatives', USER.fserra);
    expect([off.status, off.body.error.code, off.body.error.details.module]).toEqual([409, 'MODULE_INACTIVE', 'value']);
    const on = await call(app, 'PATCH', '/modules/value', USER.fserra, { active: true, rationale: 'Avvio della misura del valore delle iniziative.' });
    expect(on.status).toBe(200);
    const mods = (await call(app, 'GET', '/modules', USER.fserra)).body;
    const m = (Array.isArray(mods) ? mods : mods.modules ?? mods.items).find((x: any) => x.key === 'value');
    expect(m).toMatchObject({ label: 'Iniziative e valore', features: ['initiatives'], active: true });
    // Beta resta spenta: nessuna rotta
    expect((await call(app, 'GET', '/initiatives', USER.anna)).body.error.code).toBe('MODULE_INACTIVE');
  });

  it('crea una bozza (codice dal server); ruolo sbagliato, impiego altrui, impiego o origine di un altro tenant, campi del server → rifiutati', async () => {
    const r = await call(app, 'POST', '/initiatives', USER.marco, { title: 'Pratiche lavorate più in fretta', objectiveText: 'Ridurre i tempi di lavorazione delle pratiche documentali', processName: 'Lavorazione delle pratiche', origin: 'planned', systemIds: [SYSTEM.analisiDocumenti] });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ code: 'INI-2026-01', status: 'draft', statusLabel: 'In preparazione', horizonYears: 3, proposedByName: 'Marco Rinaldi' });
    ini1 = r.body.id;
    // il responsabile d'impiego propone solo sui propri impieghi
    expect((await call(app, 'POST', '/initiatives', USER.marco, { title: 'Assistente', objectiveText: 'Rispondere ai clienti più in fretta', processName: 'Assistenza', origin: 'planned', systemIds: [SYSTEM.smartHub] })).status).toBe(403);
    // auditor e vertice non propongono
    expect((await call(app, 'POST', '/initiatives', USER.elena, { title: 'Prova', objectiveText: 'Prova di proposta dall’auditor', processName: 'Prova', origin: 'planned', systemIds: [] })).status).toBe(403);
    // impiego e origine di un'altra organizzazione: 400, stesso testo di «inesistente»
    const other = await call(app, 'POST', '/initiatives', USER.fserra, { title: 'Spedizioni', objectiveText: 'Rispondere ai clienti più in fretta', processName: 'Assistenza', origin: 'planned', systemIds: [SYSTEM.betaChatbot] });
    expect([other.status, other.body.error.details.field]).toEqual([400, 'systemIds']);
    const ghost = await call(app, 'POST', '/initiatives', USER.fserra, { title: 'Spedizioni', objectiveText: 'Rispondere ai clienti più in fretta', processName: 'Assistenza', origin: 'planned', systemIds: ['00000000-0000-4000-8000-00000000abcd'] });
    expect(ghost.body.error.message).toBe(other.body.error.message);
    const ref = await call(app, 'POST', '/initiatives', USER.fserra, { title: 'Spedizioni', objectiveText: 'Rispondere ai clienti più in fretta', processName: 'Assistenza', origin: 'registry', originRef: SYSTEM.betaChatbot, systemIds: [] });
    expect([ref.status, ref.body.error.details.field]).toEqual([400, 'originRef']);
    // campi calcolati dal server e campi non previsti
    const so = await call(app, 'POST', '/initiatives', USER.fserra, { code: 'INI-2026-99', title: 'X titolo', objectiveText: 'Obiettivo di prova lungo', processName: 'P', origin: 'planned', systemIds: [] });
    expect([so.status, so.body.error.details.serverOwned, so.body.error.details.field]).toEqual([400, true, 'code']);
    const extra = await call(app, 'POST', '/initiatives', USER.fserra, { title: 'X titolo', objectiveText: 'Obiettivo di prova lungo', processName: 'Pr', origin: 'planned', systemIds: [], proposerUserId: USER.laura });
    expect([extra.status, extra.body.error.details.field]).toEqual([400, 'proposerUserId']);
  });

  it('chi vede: auditor tutto, vertice in sintesi, responsabile di un altro impiego no (404); altra organizzazione 404; parametri d’ordine 400', async () => {
    expect((await call(app, 'GET', `/initiatives/${ini1}`, USER.elena)).status).toBe(200);
    expect((await call(app, 'GET', `/initiatives/${ini1}`, USER.giulia)).status).toBe(404);
    expect((await call(app, 'GET', `/initiatives/${ini1}`, USER.davide)).status).toBe(404);
    expect((await call(app, 'GET', `/initiatives/not-a-uuid`, USER.fserra)).status).toBe(404);
    const b = await get(ini1, USER.roberto);
    expect(b.visibility).toBe('summary');
    expect(b.costs.rows).toBeNull();
    // Beta accende il presidio: l'iniziativa di Alfa resta inesistente
    expect((await call(app, 'PATCH', '/modules/value', USER.anna, { active: true, rationale: 'Provo il presidio del valore.' })).status).toBe(200);
    expect((await call(app, 'GET', `/initiatives/${ini1}`, USER.anna)).status).toBe(404);
    expect((await call(app, 'GET', '/initiatives', USER.anna)).body.items).toEqual([]);
    expect((await call(app, 'GET', '/initiatives?sort=code', USER.fserra)).status).toBe(400);
  });
});

describe('caso, costi e benefici in preparazione', () => {
  it('costi: otto voci, tempo interno valorizzato dal server, importo e giornate insieme o importo negativo → 400', async () => {
    for (const c of CATS.filter((x) => x !== 'data')) {
      const r = await call(app, 'POST', `/initiatives/${ini1}/costs`, USER.marco, cost({ category: c, amountEur: c === 'decommissioning' ? 6000 : 20000 }));
      expect(r.status, c).toBe(201);
    }
    const t = await call(app, 'POST', `/initiatives/${ini1}/costs`, USER.marco, { ...cost({ category: 'people_consulting', source: 'internal_time' }), amountEur: undefined, internalDays: 60 });
    expect(t.status).toBe(201);
    expect(t.body).toMatchObject({ amountEur: 24000, internalDays: 60, rateEur: 400, sourceLabel: 'Tempo interno' });
    expect((await call(app, 'POST', `/initiatives/${ini1}/costs`, USER.marco, { ...cost(), internalDays: 3 })).body.error.details.field).toBe('internalDays');
    expect((await call(app, 'POST', `/initiatives/${ini1}/costs`, USER.marco, cost({ amountEur: -5 }))).status).toBe(400);
    expect((await call(app, 'POST', `/initiatives/${ini1}/costs`, USER.marco, cost({ category: 'marketing' }))).status).toBe(400);
    expect((await call(app, 'POST', `/initiatives/${ini1}/costs`, USER.marco, cost({ rateEur: 1 }))).body.error.details).toMatchObject({ field: 'rateEur', serverOwned: true });
    // il vertice e l'auditor non scrivono
    expect((await call(app, 'POST', `/initiatives/${ini1}/costs`, USER.elena, cost())).status).toBe(403);
    const z = await call(app, 'PUT', `/initiatives/${ini1}/zero-reasons/data`, USER.marco, { reason: 'I dati sono già nel registro delle pratiche' });
    expect(z.status).toBe(200);
    expect(z.body.costs.byCategory.find((c: any) => c.category === 'data')).toMatchObject({ plannedEur: 0, zeroReason: 'I dati sono già nel registro delle pratiche' });
  });

  it('benefici: metrica di sola attività tecnica e beneficio economico senza decisione organizzativa → 400; al massimo tre', async () => {
    const tech = await call(app, 'POST', `/initiatives/${ini1}/benefits`, USER.marco, benefit({ metric: 'Numero di accessi mensili al sistema' }));
    expect([tech.status, tech.body.error.message]).toEqual([400, 'Accessi e chiamate non sono un beneficio: indica che cosa migliora nel lavoro']);
    const eco = await call(app, 'POST', `/initiatives/${ini1}/benefits`, USER.marco, benefit({ family: 'economic', isPrimary: false, metric: 'Costo delle ore di lavorazione' }));
    expect(eco.body.error.details.field).toBe('realisingDecision');
    const b = await call(app, 'POST', `/initiatives/${ini1}/benefits`, USER.marco, benefit());
    expect(b.status).toBe(201);
    expect(b.body).toMatchObject({ isPrimary: true, baseline: null, status: 'not_due', provenanceLabel: 'fatto' });
    ben1 = b.body.id;
  });

  it('invio senza valore di partenza → 409 GATE_NOT_SATISFIED con le condizioni mancanti; nasce l’attività di rilevazione per una persona non coinvolta', async () => {
    const d = await get(ini1, USER.marco);
    const s = await call(app, 'POST', `/initiatives/${ini1}/submit`, USER.marco, { version: d.version });
    expect([s.status, s.body.error.code]).toEqual([409, 'GATE_NOT_SATISFIED']);
    expect(s.body.error.details.unmet.map((u: any) => u.key).sort()).toEqual(['baseline_ready', 'without_ai']);
    const t = await openTask(ini1, 'initiative_baseline');
    expect(t).toBeTruthy();
    expect(t.assignee_id).toBe(USER.laura);
    // la rotta generica delle attività non la chiude
    const c = await call(app, 'POST', `/tasks/${t.id}/complete`, USER.laura, {});
    expect([c.status, c.body.error.code]).toEqual([409, 'COMPLETE_FROM_OBJECT']);
    expect((await call(app, 'GET', `/tasks/${t.id}`, USER.laura)).body.initiativeId).toBe(ini1);
  });

  it('attacco §12.2: il proponente-responsabile dell’impiego non rileva il valore di partenza (403 SoD-INI-2, registrato)', async () => {
    const r = await call(app, 'POST', `/initiatives/${ini1}/benefits/${ben1}/baseline`, USER.marco, { value: 60, period: '2026-Q3', source: 'Registro delle pratiche' });
    expect([r.status, r.body.error.code, r.body.error.details.rule]).toEqual([403, 'SEGREGATION_OF_DUTIES', 'SoD-INI-2']);
    expect(r.body.error.message).toMatch(/^Hai proposto tu questa iniziativa: il valore di partenza lo rileva un’altra persona/);
    expect(r.body.error.details.partyReason).toBe('ha proposto l’iniziativa');
    const ev = await q(`select * from audit_events where action = 'value.segregation_refused' and entity_id = $1`, [ini1]);
    expect(ev.length).toBe(1);
    // il ruolo sbagliato (security) è respinto
    expect((await call(app, 'POST', `/initiatives/${ini1}/benefits/${ben1}/baseline`, USER.paolo, { value: 42, period: '2026-Q3', source: 'Registro delle pratiche' })).status).toBe(404);
  });

  it('Compliance rileva il valore di partenza; se il proponente cambia che cosa si misura, si rileva di nuovo', async () => {
    const r = await call(app, 'POST', `/initiatives/${ini1}/benefits/${ben1}/baseline`, USER.laura, { value: 42, period: '2026-Q3', source: 'Registro delle pratiche' });
    expect(r.status).toBe(200);
    expect(r.body.baseline).toMatchObject({ value: 42, recordedByName: 'Laura Conti', periodLabel: 'terzo trimestre 2026' });
    expect(await openTask(ini1, 'initiative_baseline')).toBeUndefined();
    const p = await call(app, 'PATCH', `/initiatives/${ini1}/benefits/${ben1}`, USER.marco, { unit: 'ore' });
    expect(p.body.baseline).toBeNull();
    await call(app, 'PATCH', `/initiatives/${ini1}/benefits/${ben1}`, USER.marco, { unit: 'minuti' });
    expect((await call(app, 'POST', `/initiatives/${ini1}/benefits/${ben1}/baseline`, USER.laura, { value: 42, period: '2026-Q3', source: 'Registro delle pratiche' })).status).toBe(200);
  });

  it('PATCH del caso con versione vecchia → 409 INITIATIVE_STATE_CHANGED; poi l’invio va al vertice (Alfa è enterprise)', async () => {
    const d = await get(ini1, USER.marco);
    expect((await call(app, 'PATCH', `/initiatives/${ini1}`, USER.marco, { withoutAi: 'Assumeremmo una persona in più', version: d.version + 7 })).body.error.code).toBe('INITIATIVE_STATE_CHANGED');
    const p = await call(app, 'PATCH', `/initiatives/${ini1}`, USER.marco, { withoutAi: 'Assumeremmo una persona in più per sei mesi', version: d.version });
    expect(p.status).toBe(200);
    expect(p.body.checks.every((c: any) => c.satisfied)).toBe(true);
    expect(p.body.whatHappensNext).toContain('Roberto Lombardi (vertice)');
    const s = await call(app, 'POST', `/initiatives/${ini1}/submit`, USER.marco, { version: p.body.version });
    expect(s.status).toBe(202);
    expect(s.body).toMatchObject({ status: 'awaiting_decision', deciderName: 'Roberto Lombardi', deciderRoleLabel: 'vertice' });
    const t = await openTask(ini1, 'initiative_approval');
    expect(t).toMatchObject({ assignee_id: USER.roberto, kind: 'decision' });
    // la rotta generica delle decisioni non decide (nessuna azione ammessa)
    expect((await call(app, 'POST', `/tasks/${t.id}/decision`, USER.roberto, { action: 'approve', rationale: 'Approvo dalla rotta generica' })).status).toBe(400);
    const n = await q(`select * from notifications where user_id = $1 and event = 'initiative.decision_needed'`, [USER.roberto]);
    expect(n[0].body).toMatch(/Ti si chiede di approvare INI-2026-01 «Pratiche lavorate più in fretta»: 150\.000 € in tre anni/);
  });
});

describe('decisione e congelamento', () => {
  it('ruolo sbagliato e non assegnatario → 403; rinvio senza elemento mancante → 400', async () => {
    const l = await call(app, 'POST', `/initiatives/${ini1}/decision`, USER.laura, { decision: 'approve', rationale: 'Approvo io al posto del vertice' });
    expect([l.status, l.body.error.code]).toEqual([403, 'FORBIDDEN']);
    const m = await call(app, 'POST', `/initiatives/${ini1}/decision`, USER.marco, { decision: 'approve', rationale: 'Approvo la mia iniziativa' });
    expect([m.status, m.body.error.details.rule]).toEqual([403, 'SoD-INI-1']);
    expect((await call(app, 'POST', `/initiatives/${ini1}/decision`, USER.roberto, { decision: 'defer', rationale: 'Manca qualcosa di importante' })).body.error.details.field).toBe('missingElement');
    expect((await call(app, 'POST', `/initiatives/${ini1}/decision`, USER.roberto, { decision: 'approve', rationale: 'Approvo il caso completo', packageHash: 'a'.repeat(64) })).body.error.details.serverOwned).toBe(true);
  });

  it('attacco §12.9: ruolo cambiato durante la decisione → 409 ROLE_CHANGED (nessuna decisione registrata)', async () => {
    const appPool = new pg.Pool({ connectionString: TEST_DB, max: 1 });
    const db = drizzle(appPool, { schema }) as unknown as Db;
    const fake = { userId: USER.roberto, name: 'Roberto Lombardi', role: 'caio' as const, tenantId: TENANT.alfa, tenantName: 'Alfa', authMethod: 'demo' as const };
    await expect(
      withTenant(db, TENANT.alfa, async (tx) => {
        await tx.execute(`select set_config('app.user_id', '${USER.roberto}', true)` as never);
        return decideInitiativeApproval(tx, fake, ini1, { decision: 'approve', rationale: 'Approvo con un ruolo vecchio' });
      }),
    ).rejects.toMatchObject({ code: 'ROLE_CHANGED' });
    await appPool.end();
    expect((await q(`select count(*)::int as n from initiative_decisions where initiative_id = $1`, [ini1]))[0].n).toBe(0);
  });

  it('attacco §12.8: corsa tra due decisioni sulla stessa attività: una sola passa, l’altra 409 DECISION_CLOSED', async () => {
    const body = { decision: 'approve', rationale: 'Il caso è completo e il confronto è credibile' };
    const [a, b] = await Promise.all([call(app, 'POST', `/initiatives/${ini1}/decision`, USER.roberto, body), call(app, 'POST', `/initiatives/${ini1}/decision`, USER.roberto, body)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a, b].find((x) => x.status === 409)!.body.error.code).toBe('DECISION_CLOSED');
    const ok = [a, b].find((x) => x.status === 200)!.body;
    expect(ok.status).toBe('approved');
    expect(ok.packageHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await q(`select count(*)::int as n from initiative_decisions where initiative_id = $1`, [ini1]))[0].n).toBe(1);
    const d = await get(ini1);
    expect(d).toMatchObject({ status: 'approved', nextMeasureOn: '2027-03-01', measureCycle: 1 });
    expect(d.package.hash).toBe(ok.packageHash);
    expect(d.frozenNotice).toMatch(/fissato all’approvazione/);
  });

  it('attacco §12.3: dopo l’approvazione niente cambia (409 FROZEN_AFTER_APPROVAL), nemmeno dritto nel database con l’utente applicativo', async () => {
    const d = await get(ini1, USER.marco);
    expect((await call(app, 'PATCH', `/initiatives/${ini1}`, USER.marco, { objectiveText: 'Un obiettivo più facile da raggiungere', version: d.version })).body.error.code).toBe('FROZEN_AFTER_APPROVAL');
    expect((await call(app, 'PATCH', `/initiatives/${ini1}/benefits/${ben1}`, USER.marco, { targetValue: 40 })).body.error.code).toBe('FROZEN_AFTER_APPROVAL');
    expect((await call(app, 'POST', `/initiatives/${ini1}/costs`, USER.marco, cost())).body.error.code).toBe('FROZEN_AFTER_APPROVAL');
    expect((await call(app, 'PUT', `/initiatives/${ini1}/zero-reasons/data`, USER.marco, { reason: 'Un altro motivo per lo zero' })).body.error.code).toBe('FROZEN_AFTER_APPROVAL');
    expect((await call(app, 'PATCH', `/initiatives/${ini1}`, USER.marco, { systemIds: [SYSTEM.analisiDocumenti, SYSTEM.selezioneCv], version: d.version })).body.error.code).toBe('FROZEN_AFTER_APPROVAL');
    const appPool = new pg.Pool({ connectionString: TEST_DB, max: 1 });
    const tryApp = async (stmt: string) => {
      const c = await appPool.connect();
      try {
        await c.query('begin');
        await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
        await c.query(stmt);
        await c.query('commit');
        return null;
      } catch (e) {
        await c.query('rollback');
        return (e as Error).message;
      } finally {
        c.release();
      }
    };
    try {
      expect(await tryApp(`update initiatives set objective_text = 'Obiettivo riscritto dopo i dati', version = version + 1 where id = '${ini1}'`)).toMatch(/FROZEN_AFTER_APPROVAL/);
      expect(await tryApp(`update initiative_benefits set baseline_value = 60 where id = '${ben1}'`)).toMatch(/FROZEN_AFTER_APPROVAL/);
      expect(await tryApp(`delete from initiative_costs where initiative_id = '${ini1}'`)).toMatch(/permission denied|append-only|sola aggiunta|non si/i);
      expect(await tryApp(`insert into benefit_measurements (tenant_id, benefit_id, cycle, measured_on, direction, observed_value, comparison_value, provenance, aggregation, period, source, recorded_by) values ('${TENANT.alfa}', '${ben1}', 1, '2027-03-02', 'decrease', 1, 2, 'fact', 'person', '2027-Q1', 'prova', '${USER.laura}')`)).toBeTruthy();
    } finally {
      await appPool.end();
    }
  });

  it('attacco §12.7 e §12.10: il vertice non vede righe di costo né note; i testi con formule e HTML escono identici (come testo)', async () => {
    const note = '=HYPERLINK("http://x","clic") <img src=x onerror=alert(1)>';
    const r = await call(app, 'POST', `/initiatives/${ini1}/costs`, USER.chiara, cost({ kind: 'actual', period: '2026-Q4', amountEur: 1500, isEstimate: false, source: 'contract', note }));
    expect(r.status).toBe(201);
    expect(r.body.note).toBe(note);
    const b = await get(ini1, USER.roberto);
    expect(b.costs.rows).toBeNull();
    expect(b.costs.byCategory.every((c: any) => c.zeroReason === null)).toBe(true);
    expect(b.decisions.every((d: any) => d.rationale === null)).toBe(true);
    expect(JSON.stringify(b)).not.toContain('HYPERLINK');
    // l'evento registra l'importo, non la nota
    const ev = await q(`select after from audit_events where action = 'initiative.cost_added' and entity_id = $1 order by seq desc limit 1`, [ini1]);
    expect(ev[0].after).toMatchObject({ amountEur: 1500, noteLength: note.length });
    expect(JSON.stringify(ev[0].after)).not.toContain('HYPERLINK');
  });

  it('attacco §12.5: rettifica al ribasso della propria riga → 403 SoD-INI-5; due rettifiche concorrenti di un’altra persona: una sola passa', async () => {
    const row = (await get(ini1, USER.fserra)).costs.rows.find((c: any) => c.kind === 'actual');
    const mine = await call(app, 'POST', `/initiatives/${ini1}/costs`, USER.chiara, cost({ kind: 'actual', period: '2026-Q4', amountEur: 500, isEstimate: false, source: 'contract', correctsId: row.id, rationale: 'Il fornitore ha fatto uno sconto' }));
    expect([mine.status, mine.body.error.details.rule]).toEqual([403, 'SoD-INI-5']);
    const body = cost({ kind: 'actual', period: '2026-Q4', amountEur: 1200, isEstimate: false, source: 'contract', correctsId: row.id, rationale: 'Nota di credito del fornitore ricevuta' });
    const [a, b] = await Promise.all([call(app, 'POST', `/initiatives/${ini1}/costs`, USER.fserra, body), call(app, 'POST', `/initiatives/${ini1}/costs`, USER.fserra, body)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect([a, b].find((x) => x.status === 409)!.body.error.code).toBe('COST_CORRECTION_INVALID');
    const d = await get(ini1);
    expect(d.costs.totals.actualToDateEur).toBe(1200);
    expect(d.costs.rows.find((c: any) => c.id === row.id)).toMatchObject({ countsNow: false });
    // rettifica senza motivo → 400
    expect((await call(app, 'POST', `/initiatives/${ini1}/costs`, USER.fserra, cost({ kind: 'actual', correctsId: row.id }))).body.error.details.field).toBe('rationale');
  });
});

describe('misura e riesame', () => {
  it('alla data della misura nasce l’attività per Compliance; attacchi §12.4: effetto nel corpo, misura per persona, misura troppo presto', async () => {
    setReferenceDate('2027-03-15');
    await call(app, 'GET', '/initiatives', USER.fserra);
    const t = await openTask(ini1, 'benefit_measurement');
    expect(t.assignee_id).toBe(USER.laura);
    const base = { period: '2027-Q1', measuredOn: '2027-03-10', observedValue: 31, comparisonValue: 40, provenance: 'fact', aggregation: 'org_unit', source: 'Registro delle pratiche' };
    const so = await call(app, 'POST', `/initiatives/${ini1}/benefits/${ben1}/measurements`, USER.laura, { ...base, attributableEffect: 20 });
    expect(so.body.error.details).toMatchObject({ field: 'attributableEffect', serverOwned: true });
    const pers = await call(app, 'POST', `/initiatives/${ini1}/benefits/${ben1}/measurements`, USER.laura, { ...base, aggregation: 'person' });
    expect([pers.status, pers.body.error.code]).toEqual([400, 'PERSON_LEVEL_NOT_ALLOWED']);
    const early = await call(app, 'POST', `/initiatives/${ini1}/benefits/${ben1}/measurements`, USER.laura, { ...base, measuredOn: '2027-02-20' });
    expect([early.status, early.body.error.code]).toEqual([400, 'TOO_EARLY']);
    // §12.2: il responsabile dell'impiego collegato non misura
    const own = await call(app, 'POST', `/initiatives/${ini1}/benefits/${ben1}/measurements`, USER.marco, base);
    expect([own.status, own.body.error.details.rule]).toEqual([403, 'SoD-INI-3']);
  });

  it('Compliance misura: effetto calcolato dal server (9 minuti, 75%), sotto la tolleranza; si apre il riesame per il vertice', async () => {
    const m = await call(app, 'POST', `/initiatives/${ini1}/benefits/${ben1}/measurements`, USER.laura, { period: '2027-Q1', measuredOn: '2027-03-10', observedValue: 31, comparisonValue: 40, provenance: 'fact', aggregation: 'org_unit', source: 'Registro delle pratiche' });
    expect(m.status).toBe(201);
    expect(m.body).toMatchObject({ attributableEffect: 9, pctOfTarget: 75, status: 'below_target', reviewOpened: true });
    const again = await call(app, 'POST', `/initiatives/${ini1}/benefits/${ben1}/measurements`, USER.laura, { period: '2027-Q1', measuredOn: '2027-03-11', observedValue: 20, comparisonValue: 40, provenance: 'fact', aggregation: 'org_unit', source: 'Registro delle pratiche' });
    expect(again.status).toBe(409);
    const d = await get(ini1);
    expect(d.status).toBe('in_review');
    expect(d.signals.some((s: string) => s.startsWith('Sotto l’obiettivo'))).toBe(true);
    expect((await openTask(ini1, 'initiative_review')).assignee_id).toBe(USER.roberto);
    expect(await openTask(ini1, 'benefit_measurement')).toBeUndefined();
  });

  it('riesame: chi ha misurato non decide (403 SoD-INI-4); correggere senza dire che cosa cambia → 400; poi il vertice corregge', async () => {
    const l = await call(app, 'POST', `/initiatives/${ini1}/review`, USER.laura, { prospectiveAnswer: 'yes', outcome: 'continue', rationale: 'Proseguiamo così com’è' });
    expect([l.status, l.body.error.details.rule]).toEqual([403, 'SoD-INI-4']);
    expect(l.body.error.details.partyReason).toBe('ha registrato una misura del periodo');
    expect((await call(app, 'POST', `/initiatives/${ini1}/review`, USER.roberto, { prospectiveAnswer: 'yes', outcome: 'correct', rationale: 'Va corretta la formazione' })).body.error.details.field).toBe('whatChanges');
    const r = await call(app, 'POST', `/initiatives/${ini1}/review`, USER.roberto, { prospectiveAnswer: 'yes_smaller', outcome: 'correct', rationale: 'Il beneficio c’è ma è sotto l’obiettivo', whatChanges: 'Formazione mirata per l’ufficio pilota', nextMeasureOn: '2027-04-20' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ status: 'approved', nextMeasureOn: '2027-04-20' });
    expect((await get(ini1)).measureCycle).toBe(2);
    // il pacchetto non cambia con il riesame
    expect((await get(ini1)).package.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('secondo periodo: «non misurato» conta come non raggiunto; fermare chiede il piano e avvisa il responsabile dell’impiego', async () => {
    setReferenceDate('2027-04-25');
    await call(app, 'GET', '/initiatives', USER.fserra);
    const nm = await call(app, 'POST', `/initiatives/${ini1}/benefits/${ben1}/not-measured`, USER.laura, { rationale: 'Il registro delle pratiche era fermo per migrazione' });
    expect(nm.status, JSON.stringify(nm.body)).toBe(201);
    expect(nm.body.reviewOpened).toBe(true);
    const sum = (await call(app, 'GET', '/value/board-summary', USER.roberto)).body;
    expect(sum.moduleActive).toBe(true);
    expect(sum.items.find((i: any) => i.key === 'benefits_on_target')).toMatchObject({ numerator: 0, denominator: 1, nature: 'fact' });
    expect((await call(app, 'GET', '/value/board-summary', USER.marco)).status).toBe(403);
    expect((await call(app, 'POST', `/initiatives/${ini1}/review`, USER.roberto, { prospectiveAnswer: 'no', outcome: 'stop', rationale: 'Il beneficio non regge' })).body.error.details.field).toBe('stopPlan');
    const s = await call(app, 'POST', `/initiatives/${ini1}/review`, USER.roberto, {
      prospectiveAnswer: 'no',
      outcome: 'stop',
      rationale: 'Il beneficio non regge rispetto ai costi',
      stopPlan: { whatStops: 'Si ferma l’uso nell’ufficio pilota', systemsToConsiderRetiring: [SYSTEM.analisiDocumenti], afterStopCostEur: 2000 },
    });
    expect(s.status).toBe(200);
    expect(s.body.status).toBe('stopped');
    const n = await q(`select * from notifications where user_id = $1 and event = 'initiative.stopped_owner'`, [USER.marco]);
    expect(n[0].body).toBe('INI-2026-01 è stata fermata: valuta se ritirare Analisi Documenti.');
    // l'impiego non si ritira da solo
    expect((await q(`select lifecycle_status from ai_systems where id = $1`, [SYSTEM.analisiDocumenti]))[0].lifecycle_status).toBe('active');
    const ev = (await q(`select action from audit_events where entity_id = $1 order by seq`, [ini1])).map((r) => r.action);
    for (const a of ['initiative.created', 'initiative.cost_added', 'benefit.baseline_recorded', 'initiative.submitted', 'initiative.approved', 'initiative.cost_corrected', 'benefit.measured', 'initiative.reviewed', 'benefit.not_measured', 'initiative.stopped']) expect(ev, a).toContain(a);
  });
});

describe('impostazioni e origini', () => {
  it('attacco §12.9: impostazioni solo più severe (409 VALUE_SETTINGS_LOOSENING); solo il CAIO', async () => {
    expect((await call(app, 'PUT', '/value/settings', USER.laura, { internalDayRateEur: 500, rationale: 'Aggiorno la tariffa interna' })).status).toBe(403);
    const loose = await call(app, 'PUT', '/value/settings', USER.fserra, { benefitTolerancePct: 15, rationale: 'Più tolleranza sui risultati' });
    expect([loose.status, loose.body.error.code]).toEqual([409, 'VALUE_SETTINGS_LOOSENING']);
    expect((await call(app, 'PUT', '/value/settings', USER.fserra, { minMonthsBeforeMeasure: 2, rationale: 'Misuriamo prima' })).status).toBe(409);
    expect((await call(app, 'PUT', '/value/settings', USER.fserra, { benefitTolerancePct: 40, rationale: 'Oltre il massimo consentito' })).status).toBe(400);
    const ok = await call(app, 'PUT', '/value/settings', USER.fserra, { internalDayRateEur: 450, benefitTolerancePct: 8, rationale: 'Tariffa aggiornata e tolleranza più severa' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ internalDayRateEur: 450, benefitTolerancePct: 8, version: 2 });
  });

  it('attacco §12.1: il CAIO non approva la propria iniziativa, né un account che ha invitato (403 con la catena nel motivo)', async () => {
    setReferenceDate('2026-11-30');
    const c = await call(app, 'POST', '/initiatives', USER.chiara, { title: 'Assistente per i clienti', objectiveText: 'Rispondere ai clienti più in fretta e meglio', processName: 'Assistenza clienti', origin: 'planned', systemIds: [SYSTEM.smartHub] });
    expect(c.status).toBe(201);
    ini2 = c.body.id;
    // il CAIO è responsabile di SmartHub: non rileva il valore di partenza (SoD-INI-2)
    const b = await call(app, 'POST', `/initiatives/${ini2}/benefits`, USER.chiara, benefit({ metric: 'Tempo di prima risposta ai clienti' }));
    const f = await call(app, 'POST', `/initiatives/${ini2}/benefits/${b.body.id}/baseline`, USER.fserra, { value: 42, period: '2026-Q3', source: 'Sistema dei ticket' });
    expect([f.status, f.body.error.details.rule]).toEqual([403, 'SoD-INI-2']);
    expect(f.body.error.message).toMatch(/^Sei responsabile di SmartHub Assist, collegato a questa iniziativa/);
    // proposta dal CAIO: approvarla è vietato a lui e a chi ha ricevuto l'invito da lui (origine)
    const own = await call(app, 'POST', '/initiatives', USER.fserra, { title: 'Ricerca interna migliore', objectiveText: 'Trovare i documenti interni più in fretta', processName: 'Ricerca documentale', origin: 'planned', systemIds: [] });
    const id3 = own.body.id;
    await q(`insert into account_origins (tenant_id, user_id, origin_user_id, kind, created_at) values ($1, $2, $3, 'invite', '2026-11-01T09:00:00Z')`, [TENANT.alfa, USER.laura, USER.fserra]);
    const self = await call(app, 'POST', `/initiatives/${id3}/decision`, USER.fserra, { decision: 'approve', rationale: 'Approvo la mia proposta' });
    expect([self.status, self.body.error.details.rule]).toEqual([403, 'SoD-INI-1']);
    expect(self.body.error.message).toMatch(/^Hai proposto tu questa iniziativa: l’approvazione la decide un’altra persona/);
    const inv = await call(app, 'POST', `/initiatives/${id3}/decision`, USER.laura, { decision: 'approve', rationale: 'Approvo la proposta di chi mi ha invitato' });
    expect([inv.status, inv.body.error.details.rule]).toEqual([403, 'SoD-INI-1']);
    expect(inv.body.error.message).toMatch(/Hai ricevuto l’invito da Franco Serra, che ha proposto l’iniziativa/);
  });

  it('spunti: dal registro l’impiego in sperimentazione senza iniziativa, già compilato; nessun importo inventato', async () => {
    const s = (await call(app, 'GET', '/initiatives/suggestions', USER.fserra)).body;
    // dal registro (o dalla sessione del Wizard che l'ha registrato): processo e impiego già compilati
    const pilot = s.find((x: any) => x.prefill.systemIds.includes(SYSTEM.sistema008Pilot));
    expect(pilot).toBeTruthy();
    expect(['registry', 'wizard']).toContain(pilot.prefill.origin);
    expect(pilot.prefill.processName.length).toBeGreaterThan(1);
    expect(pilot.hints.every((h: any) => h.amountEur === undefined || h.source === 'exit_plan')).toBe(true);
    expect((await call(app, 'GET', '/initiatives/suggestions', USER.elena)).body).toEqual([]);
  });
});

describe('dati dimostrativi (script separato)', () => {
  it('lo script crea le tre iniziative di Alfa e la bozza di Beta passando dalle regole, senza errori; rilanciato non aggiunge nulla', async () => {
    await resetAndSeed(TEST_ADMIN_DB, TEST_STORAGE);
    const log = await upgradeInitiatives(TEST_ADMIN_DB);
    expect(log.filter((l) => l.includes('non riuscito')), log.join('\n')).toEqual([]);
    const rows = await q(`select code, status, defer_count from initiatives where tenant_id = $1 order by code`, [TENANT.alfa]);
    expect(rows.map((r) => [r.code, r.status, r.defer_count])).toEqual([
      ['INI-2026-01', 'in_review', 0],
      ['INI-2026-02', 'draft', 1],
      ['INI-2026-03', 'awaiting_decision', 0],
    ]);
    expect((await q(`select status from initiatives where tenant_id = $1`, [TENANT.beta])).map((r) => r.status)).toEqual(['draft']);
    const [m] = await q(`select attributable_effect from benefit_measurements m join initiative_benefits b on b.id = m.benefit_id where b.metric = 'Tempo medio di lavorazione di una pratica'`);
    expect(Number(m.attributable_effect)).toBe(9);
    expect((await upgradeInitiatives(TEST_ADMIN_DB)).join(' ')).toMatch(/già presenti/);
  }, 120_000);
});
