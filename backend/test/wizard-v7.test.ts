/**
 * Settima verifica (contratto 0.6.2): T-99, T-100, T-101, segnali di stop raggruppati, permesso prima del limite,
 * e le richieste del frontend (falso positivo dopo un rimando, più usi, riepilogo fin dall'inizio, impiego occupato).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { call, freshApp, SYSTEM, TASK, TEST_ADMIN_DB, USER } from './helpers.js';

let app: FastifyInstance;
let pool: pg.Pool;
beforeAll(async () => {
  app = await freshApp();
  pool = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 2 });
});
afterAll(async () => {
  await pool?.end();
  await app?.close();
});

type Rows = Record<string, string[]>;
const create = (user: string, body: Record<string, unknown> = {}) => call(app, 'POST', '/wizard/sessions', user, body);
const story = (id: string, user: string, text: string) => call(app, 'PUT', `/wizard/sessions/${id}/story`, user, { text });
const answer = (id: string, user: string, cardId: string, rows: Rows, useCase?: string) =>
  call(app, 'POST', `/wizard/sessions/${id}/answers`, user, { cardId, rows, ...(useCase ? { useCase } : {}) });
const get = (id: string, user: string) => call(app, 'GET', `/wizard/sessions/${id}`, user);
const submit = (id: string, user: string) => call(app, 'POST', `/wizard/sessions/${id}/submit`, user, { declaration: true });
const read = (id: string, user: string) => call(app, 'POST', `/wizard/sessions/${id}/story-read`, user, { note: 'Letto: persone e finalità verificate.' });
const decide = (taskId: string, user: string, action = 'approve') => call(app, 'POST', `/tasks/${taskId}/decision`, user, { action, rationale: 'Decisione presa dopo la verifica.' });
const todo = async (user: string) => (await call(app, 'GET', '/tasks?filter=todo&limit=200', user)).body as any[];

async function play(id: string, user: string, steps: [string, Rows][], useCase?: string) {
  for (const [cardId, rows] of steps) {
    const r = await answer(id, user, cardId, rows, useCase);
    expect(r.status, `${cardId}: ${JSON.stringify(r.body)}`).toBe(200);
  }
}
const STORY = 'Un programma che dà un punteggio ai clienti che chiedono un prestito, per decidere a chi concederlo.';
const credit = (): [string, Rows][] => [
  ['Q-STA-01', { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['una'] }],
  ['Q-PER-01', { risposta: ['clienti'] }],
  ['Q-PRH-01', { risposta: ['nessuna'] }],
  ['Q-PER-02', { risposta: ['punteggio'] }],
  ['Q-PER-03', { risposta: ['credito'] }],
  ['Q-ROL-01', { chi: ['noi'], uso: ['solo_noi'] }],
  ['Q-TRA-01', { parla: ['no'], crea: ['no'] }],
  ['Q-DAT-01', { risposta: ['nomi'] }],
  ['Q-DAT-02', { quanti: ['no'], automatico: ['no'] }],
];
const SIMPLE_NO_DATA: [string, Rows][] = [
  ['Q-PER-01', { risposta: ['nessuno'] }],
  ['Q-ROL-01', { chi: ['noi'], uso: ['solo_noi'] }],
  ['Q-TRA-01', { parla: ['no'], crea: ['no'] }],
  ['Q-DAT-01', { risposta: ['nessun_dato'] }],
  ['CHK-PER', { ufficio: ['tecnica'] }],
  ['Q-PRH-00', { risposta: ['confermo'] }],
];
const STA: [string, Rows] = ['Q-STA-01', { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['una'] }];

async function submitted(user: string, steps: [string, Rows][], text = STORY, body: Record<string, unknown> = {}) {
  const s = (await create(user, { title: '[TEST] v7', ...body })).body;
  await story(s.id, user, text);
  await play(s.id, user, steps);
  const r = await submit(s.id, user);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

describe('T-99 — lavori aperti e spegnimento di un presidio', () => {
  it('una PATCH senza effetto non cambia lo stato; chi conferma vede i lavori aperti; dopo lo spegnimento restano visibili', async () => {
    const before = (await pool.query(`select changed_at from tenant_modules where tenant_id = $1 and module = 'shadow_ai'`, ['10000000-0000-4000-8000-000000000001'])).rows[0].changed_at;
    expect((await call(app, 'PATCH', '/modules/shadow_ai', USER.fserra, { active: true, rationale: 'Conferma dello stato attuale' })).status).toBe(200);
    const after = (await pool.query(`select changed_at from tenant_modules where tenant_id = $1 and module = 'shadow_ai'`, ['10000000-0000-4000-8000-000000000001'])).rows[0].changed_at;
    expect(after.toISOString()).toBe(before.toISOString());
    const req = await call(app, 'PATCH', '/modules/shadow_ai', USER.fserra, { active: false, rationale: 'Spegnimento dopo la conferma' });
    expect(req.status).toBe(202);
    const confirm = (await todo(USER.laura)).find((t) => t.category === 'module_change');
    const facts = (await call(app, 'GET', `/tasks/${confirm.id}`, USER.laura)).body.facts;
    expect(facts.find((f: any) => f.label === 'Lavori aperti').value).not.toBe('nessun lavoro aperto');
    expect((await decide(confirm.id, USER.laura)).status).toBe(200);
    const t = (await call(app, 'GET', `/tasks/${TASK.shadowNeed}`, USER.fserra)).body;
    expect([t.module, t.moduleActive]).toEqual(['registry', true]);
    await call(app, 'PATCH', '/modules/shadow_ai', USER.fserra, { active: true, rationale: 'Riattivo il presidio' });
  });

  it('un’attività nata a presidio spento resta latente (report al board di Beta)', async () => {
    const latent = (await pool.query(`select id from tasks where tenant_id = $1 and module = 'board_reporting' and latent`, ['10000000-0000-4000-8000-000000000002'])).rows;
    expect(latent.length).toBe(1);
    expect((await call(app, 'PATCH', '/modules/board_reporting', USER.anna, { active: true, rationale: 'Attivo per una prova' })).status).toBe(200);
    expect((await todo(USER.anna)).some((t) => t.id === latent[0].id)).toBe(true);
    expect((await call(app, 'PATCH', '/modules/board_reporting', USER.anna, { active: false, rationale: 'Spengo dopo la prova' })).status).toBe(202);
    const confirm = (await todo(USER.marta)).find((t) => t.category === 'module_change');
    expect((await call(app, 'GET', `/tasks/${confirm.id}`, USER.marta)).body.facts.find((f: any) => f.label === 'Lavori aperti').value).toBe('nessun lavoro aperto');
    expect((await decide(confirm.id, USER.marta)).status).toBe(200);
    expect((await todo(USER.anna)).some((t) => t.id === latent[0].id)).toBe(false);
  });
});

describe('T-100 — un esame aperto non si scavalca cambiando lo stato dell’impiego', () => {
  it('la sostituzione di un impiego in esame → 409 WIZARD_REVIEW_OPEN', async () => {
    const s = await submitted(USER.giulia, credit());
    const r = await call(app, 'POST', '/systems', USER.giulia, { name: '[TEST] sostituto', replacesSystemId: s.useCases[0].systemId });
    expect([r.status, r.body.error.code]).toEqual([409, 'WIZARD_REVIEW_OPEN']);
  });

  it('sospendere un impiego annulla l’esame aperto, con evento', async () => {
    const sid = (await pool.query(`select id from wizard_sessions where tenant_id = $1 limit 1`, ['10000000-0000-4000-8000-000000000001'])).rows[0].id;
    const { rows } = await pool.query(
      `insert into wizard_reviews (tenant_id, session_id, use_case, system_id, proposal, classification, bank_version, rules_version, catalog_version)
       values ($1, $2, 'u1', $3, '{}'::jsonb, '{"kind":"classification","changes":{},"snapshot":{}}'::jsonb, '0.3.1', 'wizard-rules-0.3.1', 'x') returning id`,
      ['10000000-0000-4000-8000-000000000001', sid, SYSTEM.analisiDocumenti],
    );
    const d = await decide(TASK.analisiApproval, USER.fserra, 'suspend');
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const r = (await pool.query(`select outcome from wizard_reviews where id = $1`, [rows[0].id])).rows[0];
    expect(r.outcome).toBe('cancelled');
    const ev = await pool.query(`select 1 from audit_events where action = 'wizard.review_cancelled' and system_id = $1`, [SYSTEM.analisiDocumenti]);
    expect(ev.rowCount).toBe(1);
  });
});

describe('T-101 — abbassare ciò che ha fissato un esame richiede un nuovo esame', () => {
  it('dopo l’esame, «minimo» con PATCH → 409 WIZARD_REEXAM_REQUIRED; alzare resta possibile; l’aggiornamento con il Wizard sì', async () => {
    const s = await submitted(USER.giulia, credit());
    await read(s.id, USER.laura);
    expect((await decide(s.review.taskId, USER.laura)).status).toBe(200);
    const sysId = s.useCases[0].systemId;
    const low = await call(app, 'PATCH', `/systems/${sysId}`, USER.laura, { aiActCategory: 'minimal', rationale: 'Ritengo il rischio minimo.' });
    expect([low.status, low.body.error.code]).toEqual([409, 'WIZARD_REEXAM_REQUIRED']);
    const up = await call(app, 'PATCH', `/systems/${sysId}`, USER.giulia, { profile: { largeScale: true }, rationale: 'Riguarda più persone del previsto.' });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    // la via prevista: una sessione di aggiornamento sullo stesso impiego
    expect((await create(USER.giulia, { systemId: sysId })).status).toBe(201);
  });
});

describe('segnali di stop e permessi (punto 4)', () => {
  it('stop su progetti diversi dello stesso autore: un solo segnale «author», informativo', async () => {
    for (const t of ['[TEST] stop A', '[TEST] stop B']) {
      const x = (await create(USER.marco, { title: t })).body;
      await play(x.id, USER.marco, [STA, ['Q-PER-01', { risposta: ['clienti'] }], ['Q-PRH-01', { risposta: ['a'] }]]);
    }
    const s = await submitted(USER.marco, credit());
    const sig = (await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.laura)).body.useCases[0].signals.filter((x: any) => x.kind === 'prior_prohibited_stop');
    expect(sig).toHaveLength(1);
    expect(sig[0]).toMatchObject({ strength: 'author', severity: 'info' });
    expect(sig[0].sessionIds).toHaveLength(2);
  });

  it('con 20 sessioni aperte, un impiego altrui risponde 403 (permesso prima del limite)', async () => {
    for (let i = 0; i < 20; i++) await create(USER.sara);
    expect((await create(USER.sara)).body.error.code).toBe('WIZARD_SESSION_LIMIT');
    const other = await create(USER.sara, { systemId: SYSTEM.selezioneCv });
    expect(other.status).toBe(403);
  });
});

describe('richieste del frontend (punto 5)', () => {
  it('dopo un rimando, una scheda nata dalla nuova risposta non è «risposta cambiata senza rimando»', async () => {
    const s = await submitted(USER.giulia, [STA, ...SIMPLE_NO_DATA], 'Traduce i manuali dei clienti.');
    await call(app, 'POST', `/wizard/sessions/${s.id}/return`, USER.laura, { cardId: 'Q-DAT-01', quote: 'manuali dei clienti', note: 'Ci sono dati dei clienti?' });
    await answer(s.id, USER.giulia, 'Q-DAT-01', { risposta: ['nomi'] });
    let card = (await get(s.id, USER.giulia)).body.useCases[0].nextCard;
    while (card) {
      const rows = Object.fromEntries(card.rows.filter((r: any) => !r.visibleWhen).map((r: any) => [r.id, [card.previous?.[r.id]?.[0] ?? r.options.find((o: any) => o.key === 'no' || o.key === 'nessuna')?.key ?? r.options[0].key]]));
      const a = await answer(s.id, USER.giulia, card.id, rows);
      expect(a.status, JSON.stringify(a.body)).toBe(200);
      card = a.body.useCases[0].nextCard;
    }
    { const sb = await submit(s.id, USER.giulia); expect(sb.status, JSON.stringify(sb.body)).toBe(200); }
    const uc = (await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.laura)).body.useCases[0];
    const kinds = Object.fromEntries(uc.changesSincePrevious.answers.map((a: any) => [a.cardId, a.change]));
    expect(kinds['Q-DAT-01']).toBe('changed');
    expect(kinds['CHK-PER']).toBe('extended'); // riga «cambia» diventata visibile per effetto della nuova risposta
    expect(uc.signals.map((x: any) => x.kind)).not.toContain('answers_changed_beyond_return');
  });

  it('più usi: una frase che li copre tutti e una riga per impiego', async () => {
    const s = (await create(USER.giulia, { title: '[TEST] due usi' })).body;
    await story(s.id, USER.giulia, 'Risponde ai dipendenti e traduce documenti.');
    await answer(s.id, USER.giulia, 'Q-STA-01', { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['piu'] });
    await answer(s.id, USER.giulia, 'Q-IMP-01', { risposta: ['Risposte interne', 'Traduzioni'] });
    await answer(s.id, USER.giulia, 'Q-IMP-02', { risposta: ['diversi'] });
    await play(s.id, USER.giulia, SIMPLE_NO_DATA, 'u1');
    await play(s.id, USER.giulia, SIMPLE_NO_DATA, 'u2');
    const v = (await get(s.id, USER.giulia)).body;
    expect(v.screen.state).toBe('proposal');
    expect(v.screen.headline).toContain('per 2 lavori');
    expect(v.screen.lines.map((l: any) => l.useCase)).toEqual(['u1', 'u2']);
  });

  it('«Quello che ho capito» ha voci che contano già dopo la prima scheda', async () => {
    const s = (await create(USER.giulia)).body;
    await answer(s.id, USER.giulia, ...STA);
    const u = (await get(s.id, USER.giulia)).body.useCases[0].understood;
    expect(u.summary.matters).toBeGreaterThan(0);
  });

  it('impiego occupato: l’errore dice chi ha aperto la sessione, da quando, e come chiuderla', async () => {
    const held = (await create(USER.laura, { systemId: SYSTEM.risposteHr })).body;
    const r = await create(USER.fserra, { systemId: SYSTEM.risposteHr });
    expect(r.body.error.details).toMatchObject({ sessionId: held.id, authorId: USER.laura, authorName: 'Laura Conti', canClose: true });
    expect(r.body.error.details.startedAtText).toMatch(/\d{4}$/);
  });
});
