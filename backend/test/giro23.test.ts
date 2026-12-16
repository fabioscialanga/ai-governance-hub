/**
 * Giro 23 — T-229 (Alta): la regola delle origini vale per OGNI atto in cui serve una persona diversa da chi chiede.
 * Per gli atti provati dall'esterno (presidi, politica incidenti, dichiarazione sul profilo, riesame del Wizard): la
 * «creatura» di chi chiede (creata da lui), la creatura della creatura (due anelli) e l'ORIGINE di chi chiede (verso
 * opposto) non ricevono l'attività; se l'attività è intestata a loro a mano e provano l'atto → 403 con il motivo.
 * Poi «manca una persona ammessa a decidere» (attività per chi governa gli accessi, 409 finché nessuno è ammesso),
 * i permessi dei collegamenti con la sola intestazione dimostrativa e la colonna `recorded_at` delle nomine (0053).
 *
 * I test condividono lo stato e girano in ordine.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, SYSTEM, TEST_ADMIN_DB, TENANT, USER } from './helpers.js';
import { setReferenceDate } from '../src/util/dates.js';
import { connectionRow } from '../src/connections/service.js';
import { DECIDER_MISSING } from '../src/domain/decider-missing.js';

const R = 'Motivazione di prova sufficientemente lunga.';
const REF = '2026-11-30';
let app: FastifyInstance;
let admin: pg.Pool;
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;

const edge = (user: string, origin: string, kind = 'create', at = '2026-11-20T10:00:00Z') =>
  q(`insert into account_origins (tenant_id, user_id, origin_user_id, kind, created_at) values ($1, $2, $3, $4, $5)`, [TENANT.alfa, user, origin, kind, at]);
async function person(name: string, role = 'compliance'): Promise<string> {
  const [u] = await q(`insert into users (tenant_id, name, email, role) values ($1, $2, $3, $4::user_role) returning id`, [TENANT.alfa, name, `${name.toLowerCase().replace(/\W+/g, '.')}@alfa.example`, role]);
  return u.id;
}
const openTask = async (category: string) => (await q(`select id, assignee_id, decision_parties from tasks where tenant_id = $1 and category = $2 and status = 'open' order by created_at desc limit 1`, [TENANT.alfa, category]))[0];
const assign = (taskId: string, userId: string) => q(`update tasks set assignee_id = $2 where id = $1`, [taskId, userId]);

/** persone di prova: nomi scelti per venire prima di Laura Conti (la scelta va al primo per nome non escluso) */
const P = { creature: '', grand: '', origin: '', wizCreature: '' };

beforeAll(async () => {
  setReferenceDate(REF);
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 3 });
  P.creature = await person('Aaab Creatura'); // creata da Franco
  P.grand = await person('Aaac Nipote'); // creata dalla creatura (due anelli)
  P.origin = await person('Aaad Origine'); // ha creato Franco (verso opposto)
  P.wizCreature = await person('Aaaa Wiz'); // creata da Giulia (autrice del Wizard) e nominata da Franco: prima per nome
  await edge(P.creature, USER.fserra);
  await edge(P.grand, P.creature);
  await edge(USER.fserra, P.origin);
  await edge(P.wizCreature, USER.giulia);
  await edge(P.wizCreature, USER.fserra, 'appointment');
}, 240_000);
afterAll(async () => {
  setReferenceDate(REF);
  await admin?.end();
  await app?.close();
});

/** Le tre persone legate a Franco provano la decisione con l'attività intestata a loro: 403 con il motivo in parole. */
async function linkedRefused(taskId: string, body: Record<string, unknown>, back: string) {
  const out: Record<string, string> = {};
  for (const [k, id] of [['creatura', P.creature], ['due anelli', P.grand], ['origine', P.origin]] as const) {
    await assign(taskId, id);
    const r = await call(app, 'POST', `/tasks/${taskId}/decision`, id, body);
    out[k] = `${r.status}${r.body?.error?.details?.partyReason ? ':motivo' : ''}`;
  }
  await assign(taskId, back);
  return out;
}

describe('T-229: chi è legato per origine a chi chiede non riceve la decisione e non la prende', () => {
  it('presidio (module_change): la conferma va a Laura, non alla creatura, alla creatura della creatura né all’origine; se provano → 403', async () => {
    const r = await call(app, 'PATCH', '/modules/incidents', USER.fserra, { active: false, rationale: R });
    expect(r.status, r.raw).toBe(202);
    const t = await openTask('module_change');
    expect(t.assignee_id).toBe(USER.laura);
    expect(await linkedRefused(t.id, { action: 'approve', rationale: R }, USER.laura)).toEqual({ creatura: '403:motivo', 'due anelli': '403:motivo', origine: '403:motivo' });
    const d = await call(app, 'POST', `/tasks/${t.id}/decision`, P.creature, { action: 'approve', rationale: R });
    expect(d.body.error).toMatchObject({ code: 'FORBIDDEN' });
    // ritiro: il presidio resta acceso
    expect((await call(app, 'PATCH', '/modules/incidents', USER.fserra, { active: true, rationale: R })).status).toBe(200);
  });

  it('politica incidenti (incident_policy): approvazione a Laura; creatura, due anelli e origine → 403', async () => {
    const cur = (await call(app, 'GET', '/settings/policies/incident', USER.fserra)).body.active.content;
    const tighter = { ...cur, closureDays: { ...cur.closureDays, s4: Math.max(1, cur.closureDays.s4 - 1) } };
    const p = await call(app, 'POST', '/settings/policies/incident/proposals', USER.fserra, { content: tighter, rationale: R });
    expect(p.status, p.raw).toBe(202);
    const t = await openTask('incident_policy');
    expect(t.id).toBe(p.body.taskId);
    expect(t.assignee_id).toBe(USER.laura);
    expect(await linkedRefused(t.id, { action: 'approve', rationale: R }, USER.laura)).toEqual({ creatura: '403:motivo', 'due anelli': '403:motivo', origine: '403:motivo' });
    // chiusura: Laura respinge (resta la politica attuale)
    expect((await call(app, 'POST', `/tasks/${t.id}/decision`, USER.laura, { action: 'reject', rationale: R })).status).toBe(200);
  });

  it('dichiarazione sul profilo (profile_declaration): la conferma non va alle persone legate a chi dichiara; se provano → 403', async () => {
    const full = (await call(app, 'GET', `/systems/${SYSTEM.forecastVendite}`, USER.fserra)).body;
    const p = await call(app, 'PATCH', `/systems/${SYSTEM.forecastVendite}`, USER.fserra, { ownerId: USER.giulia, rationale: R, ...(full?.rowVersion !== undefined ? { rowVersion: full.rowVersion } : {}) });
    expect(p.status, p.raw).toBeLessThan(300);
    const t = await openTask('profile_declaration');
    expect(t, 'attività di conferma attesa').toBeTruthy();
    expect([P.creature, P.grand, P.origin]).not.toContain(t.assignee_id);
    expect(t.assignee_id).toBe(USER.laura);
    expect(await linkedRefused(t.id, { action: 'approve', rationale: R }, USER.laura)).toEqual({ creatura: '403:motivo', 'due anelli': '403:motivo', origine: '403:motivo' });
  });
});

/* ------------------------------------------------------------------------------------------------ Wizard */
type Rows = Record<string, string[]>;
const STA = { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['una'] };
async function drive(id: string, user: string, strategy: Record<string, Rows>) {
  let card = (await call(app, 'GET', `/wizard/sessions/${id}`, user)).body.useCases[0].nextCard;
  for (let i = 0; card && i < 40; i++) {
    const out: Rows = {};
    for (const r of card.rows) {
      if (r.visibleWhen && !r.visibleWhen.some((c: Record<string, string | null>) => Object.entries(c).every(([k, v]) => (v === '*' ? !!out[k] : v === null ? !out[k] : (out[k] ?? []).includes(v))))) continue;
      const keys = (r.options ?? []).map((o: any) => o.key);
      out[r.id] = strategy[card.id]?.[r.id] ?? (r.input === 'date' ? ['2027-06-01'] : [keys.find((k: string) => ['no', 'nessuna', 'confermo'].includes(k)) ?? keys.find((k: string) => k !== 'non_so')]);
    }
    const last = await call(app, 'POST', `/wizard/sessions/${id}/answers`, user, { cardId: card.id, rows: out });
    expect(last.status, JSON.stringify(last.body)).toBe(200);
    card = last.body.useCases[0].nextCard;
  }
}

describe('T-229: riesame del Wizard', () => {
  it('wizard_review: non va alla creatura di chi ha compilato; intestato a lei, la lettura e la decisione → 403', async () => {
    const s = (await call(app, 'POST', '/wizard/sessions', USER.giulia, { title: '[TEST] giro23 riesame' })).body;
    await call(app, 'PUT', `/wizard/sessions/${s.id}/story`, USER.giulia, { text: 'Il sistema riassume i CV dei candidati per la persona che fa i colloqui, senza punteggi.' });
    await drive(s.id, USER.giulia, { 'Q-STA-01': STA, 'Q-PER-01': { risposta: ['candidati'] }, 'Q-PER-02': { risposta: ['testi'] }, 'Q-PER-03': { risposta: ['informazione'] } });
    const sub = await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, { declaration: true });
    expect(sub.status, sub.raw).toBe(200);
    const t = await openTask('wizard_review');
    expect(t, 'riesame atteso').toBeTruthy();
    // la prima per nome (creatura di Giulia) è saltata: va alla successiva, che non ha legami con Giulia
    expect(t.assignee_id).not.toBe(P.wizCreature);
    expect(t.assignee_id).toBe(P.creature);
    await assign(t.id, P.wizCreature);
    const read = await call(app, 'POST', `/wizard/sessions/${s.id}/story-read`, P.wizCreature, { note: 'Letto il racconto con attenzione', quote: 'riassume i CV dei candidati' });
    const d = await call(app, 'POST', `/tasks/${t.id}/decision`, P.wizCreature, { action: 'approve', rationale: R });
    await assign(t.id, P.creature);
    expect([read.status, d.status]).toEqual([403, 403]);
  });
});

/* ------------------------------------------------------------------------------------------------ manca una persona */
describe('T-229: nessuna persona ammessa → la decisione resta in attesa con l’attività «manca una persona ammessa a decidere»', () => {
  let policyTask = '';
  let missingTask = '';
  it('Laura legata a Franco, unico CAIO Franco: la politica incidenti resta senza assegnatario (mai un ripiego su una persona esclusa)', async () => {
    await edge(USER.laura, USER.fserra);
    // chi governa gli accessi e non è parte: Paolo diventa amministratore degli accessi (solo per la prova)
    await q(`update auth_accounts set is_admin = true where user_id = $1`, [USER.paolo]);
    const cur = (await call(app, 'GET', '/settings/policies/incident', USER.fserra)).body.active.content;
    const p = await call(app, 'POST', '/settings/policies/incident/proposals', USER.fserra, { content: { ...cur, closureDays: { ...cur.closureDays, s4: Math.max(1, cur.closureDays.s4 - 1) } }, rationale: R });
    expect(p.status, p.raw).toBe(202);
    policyTask = p.body.taskId;
    const t = (await q(`select assignee_id, decision_parties, facts from tasks where id = $1`, [policyTask]))[0];
    expect(t.assignee_id).toBeNull();
    expect((t.decision_parties as [string, string][]).map((x) => x[0])).toContain(USER.fserra);
    expect(JSON.stringify(t.facts)).toContain('Nessuna persona ammessa a decidere');
    const [m] = await q(`select id, assignee_id, title, facts from tasks where resolves_condition = $1 and status = 'open'`, [`decider:${policyTask}`]);
    expect(m.assignee_id).toBe(USER.paolo);
    expect(m.title).toMatch(/^Manca una persona ammessa a decidere/);
    expect(JSON.stringify(m.facts)).toMatch(/Chi è escluso e perché/);
    missingTask = m.id;
    const mine = (await call(app, 'GET', '/tasks?filter=todo&limit=100', USER.paolo)).body as any[];
    expect(mine.find((x) => x.id === missingTask)?.category).toBe(DECIDER_MISSING);
    const view = (await call(app, 'GET', `/tasks/${policyTask}`, USER.fserra)).body;
    expect(view.assigneeId ?? null).toBeNull();
    expect(view.assigneeMissing, JSON.stringify(view).slice(0, 400)).toBeTruthy();
    const ev = await q(`select 1 from audit_events where action = 'decision.decider_missing' and entity_id = $1`, [policyTask]);
    expect(ev.length).toBe(1);
  });

  it('completare l’attività senza nessuno ammesso → 200 e nasce un’attività «manca» nuova (giro 25: chi completa diventa parte); con una persona ammessa la decisione le arriva', async () => {
    const r = await call(app, 'POST', `/tasks/${missingTask}/complete`, USER.paolo, {});
    expect(r.status, r.raw).toBe(200);
    const t0 = (await q(`select assignee_id, decision_parties from tasks where id = $1`, [policyTask]))[0];
    expect(t0.assignee_id).toBeNull();
    // giro 25 (T-232, punto 3): chi ha completato è ora parte della decisione
    expect((t0.decision_parties as [string, string][]).map((x) => x[0])).toEqual(expect.arrayContaining([USER.fserra, USER.paolo]));
    const [m2] = await q(`select id, assignee_id from tasks where resolves_condition = $1 and status = 'open'`, [`decider:${policyTask}`]);
    expect(m2?.id).toBeTruthy();
    expect(m2.id).not.toBe(missingTask);
    expect(m2.assignee_id).not.toBe(USER.paolo);
    // oltre i 12 mesi i legami non contano più: ora c'è una persona ammessa
    setReferenceDate('2028-01-20');
    try {
      const who = m2.assignee_id ?? (await q(`select id from users where tenant_id = (select tenant_id from tasks where id = $1) and active and role = 'caio' and id <> $2 order by id limit 1`, [policyTask, USER.fserra]))[0].id;
      const ok = await call(app, 'POST', `/tasks/${m2.id}/complete`, who, {});
      expect(ok.status, ok.raw).toBe(200);
      const t = (await q(`select assignee_id from tasks where id = $1`, [policyTask]))[0];
      expect(t.assignee_id).toBeTruthy();
      expect([USER.fserra, USER.paolo, who]).not.toContain(t.assignee_id);
    } finally {
      setReferenceDate(REF);
    }
  });
});

/* ------------------------------------------------------------------------------------------------ richiesta 6 e 0053 */
describe('giro 23: permessi dei collegamenti e registro delle nomine', () => {
  const conn = {
    id: 'c', code: 'COL-1', label: 'Chat', provider: 'teams', destination_host: 'example.org', secret_fingerprint: 'abcd', events: [], status: 'awaiting_approval',
    last_sent_at: null, last_test_ok_at: null, consecutive_failures: 0, paused_reason: null, version: 1, created_at: new Date(), approved_at: null, revoked_at: null,
  } as any;
  const task = { id: 't', assignee_id: USER.paolo, due_date: '2026-12-10', status: 'open', name: 'Paolo Greco', role: 'security' };
  it('canDecide (e gli atti forti) false con la sola intestazione dimostrativa, true con una sessione vera', () => {
    const demo = connectionRow(conn, { userId: USER.paolo, role: 'security', isAdmin: true, session: false }, task, true);
    const real = connectionRow(conn, { userId: USER.paolo, role: 'security', isAdmin: true, session: true }, task, true);
    expect(demo.permissions).toMatchObject({ canDecide: false, canTest: false, canChangeDestination: false });
    expect(real.permissions).toMatchObject({ canDecide: true, canTest: true, canChangeDestination: true });
  });

  it('0053: recorded_at delle nomine lo scrive il database (now()), non il chiamante', async () => {
    const cols = await q(`select column_default from information_schema.columns where table_name = 'role_appointments' and column_name = 'recorded_at'`);
    expect(cols[0]?.column_default).toMatch(/now\(\)/);
    const tcol = await q(`select 1 from information_schema.columns where table_name = 'tasks' and column_name = 'decision_parties'`);
    expect(tcol.length).toBe(1);
  });
});
