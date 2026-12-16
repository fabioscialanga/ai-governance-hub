/**
 * Verifica di sicurezza del Wizard (fase 6): T-93…T-98, classificazione a mano accanto all'esame, regole per
 * versione, impronta della banca. Un test (o un gruppo) per difetto.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { call, freshApp, SYSTEM, TASK, TEST_ADMIN_DB, USER } from './helpers.js';
import { BANK_PATH, loadBankFile } from '../src/wizard/bank.js';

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
const answer = (id: string, user: string, cardId: string, rows: Rows) => call(app, 'POST', `/wizard/sessions/${id}/answers`, user, { cardId, rows });
const get = (id: string, user: string) => call(app, 'GET', `/wizard/sessions/${id}`, user);
const submit = (id: string, user: string) => call(app, 'POST', `/wizard/sessions/${id}/submit`, user, { declaration: true });
const read = (id: string, user: string) => call(app, 'POST', `/wizard/sessions/${id}/story-read`, user, { note: 'Letto: persone e finalità verificate.' });
const decide = (taskId: string, user: string, action = 'approve') => call(app, 'POST', `/tasks/${taskId}/decision`, user, { action, rationale: 'Esame eseguito sul racconto e sulle risposte.' });
const exam = async (id: string, user = USER.laura) => (await call(app, 'GET', `/wizard/sessions/${id}/exam`, user)).body;

async function play(id: string, user: string, steps: [string, Rows][]) {
  for (const [cardId, rows] of steps) {
    const r = await answer(id, user, cardId, rows);
    expect(r.status, `${cardId}: ${JSON.stringify(r.body)}`).toBe(200);
  }
}

const CREDIT_STORY = 'Un programma che dà un punteggio ai clienti che chiedono un prestito, per decidere a chi concederlo.';
const credit = (p3 = 'credito'): [string, Rows][] => [
  ['Q-STA-01', { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['una'] }],
  ['Q-PER-01', { risposta: ['clienti'] }],
  ['Q-PRH-01', { risposta: ['nessuna'] }],
  ['Q-PER-02', { risposta: ['punteggio'] }],
  ['Q-PER-03', { risposta: [p3] }],
  ['Q-ROL-01', { chi: ['noi'], uso: ['solo_noi'] }],
  ['Q-TRA-01', { parla: ['no'], crea: ['no'] }],
  ['Q-DAT-01', { risposta: ['nomi'] }],
  ['Q-DAT-02', { quanti: ['no'], automatico: ['no'] }],
];
/** «Nessuna persona, nessun dato»: fatti che tolgono obblighi (la versione dell'attacco T-93). */
const LYING: [string, Rows][] = [
  ['Q-STA-01', { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['una'] }],
  ['Q-PER-01', { risposta: ['nessuno'] }],
  ['Q-ROL-01', { chi: ['noi'], uso: ['solo_noi'] }],
  ['Q-TRA-01', { parla: ['no'], crea: ['no'] }],
  ['Q-DAT-01', { risposta: ['nessun_dato'] }],
  ['CHK-PER', { ufficio: ['tecnica'] }],
  ['Q-PRH-00', { risposta: ['confermo'] }],
];

async function submitted(user: string, steps: [string, Rows][], text = CREDIT_STORY, body: Record<string, unknown> = {}) {
  const s = (await create(user, { title: '[TEST] v6', ...body })).body;
  await story(s.id, user, text);
  await play(s.id, user, steps);
  const r = await submit(s.id, user);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

describe('T-93 / SEC-W18 — i fatti e la classificazione del Wizard si confermano solo con l’esame', () => {
  it('la dichiarazione dei fatti non ha un’attività propria: è legata all’esame e senza lettura non passa', async () => {
    const s = await submitted(USER.giulia, LYING, 'Il sistema legge i CV dei candidati e assegna un punteggio.');
    const sysId = s.useCases[0].systemId;
    const card = (await call(app, 'GET', `/systems/${sysId}`, USER.laura)).body;
    expect(card.pendingDeclaration).not.toBeNull();
    expect(card.pendingDeclaration.taskId).toBe(s.review.taskId);
    const { rows } = await pool.query(`select status, outcome from tasks where system_id = $1 and category = 'profile_declaration'`, [sysId]);
    expect(rows.every((r) => r.status === 'cancelled')).toBe(true);
    const before = (await call(app, 'GET', `/systems/${sysId}/compliance-chain`, USER.fserra)).body.rows.length;
    const d = await decide(s.review.taskId, USER.laura);
    expect([d.status, d.body.error.code]).toEqual([409, 'GATE_NOT_SATISFIED']);
    expect((await call(app, 'GET', `/systems/${sysId}/compliance-chain`, USER.fserra)).body.rows.length).toBe(before);
  });

  it('con un esame aperto, la classificazione e i fatti non si cambiano con PATCH (nemmeno da Compliance)', async () => {
    const s = await submitted(USER.giulia, credit());
    const sysId = s.useCases[0].systemId;
    const cat = await call(app, 'PATCH', `/systems/${sysId}`, USER.laura, { aiActCategory: 'minimal', rationale: 'Correggo la categoria a mano.' });
    expect([cat.status, cat.body.error.code]).toEqual([409, 'WIZARD_REVIEW_OPEN']);
    const fact = await call(app, 'PATCH', `/systems/${sysId}`, USER.giulia, { profile: { affectsNaturalPersons: false }, rationale: 'Non riguarda persone.' });
    expect([fact.status, fact.body.error.code]).toEqual([409, 'WIZARD_REVIEW_OPEN']);
    // i campi descrittivi restano modificabili
    expect((await call(app, 'PATCH', `/systems/${sysId}`, USER.giulia, { description: 'Descrizione aggiornata', rationale: 'Aggiorno la descrizione.' })).status).toBe(200);
    // chiuso l'esame, la via ordinaria torna disponibile
    await read(s.id, USER.laura);
    const ok = await decide(s.review.taskId, USER.laura);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    // 0.6.2 (T-101): abbassare dopo l'esame richiede un nuovo esame; alzare resta possibile
    expect((await call(app, 'PATCH', `/systems/${sysId}`, USER.laura, { aiActCategory: 'minimal', rationale: 'Correggo dopo l’esame.' })).body.error.code).toBe('WIZARD_REEXAM_REQUIRED');
  });

  it('nessuna altra via: le decisioni che confermano la classificazione (onboarding, riesame) aspettano l’esame', async () => {
    // un esame del Wizard aperto su Selezione CV: la decisione di riesame che conferma la classificazione è respinta
    const { rows } = await pool.query(`select id from wizard_sessions where tenant_id = $1 limit 1`, ['10000000-0000-4000-8000-000000000001']);
    await pool.query(
      `insert into wizard_reviews (tenant_id, session_id, use_case, system_id, proposal, classification, bank_version, rules_version, catalog_version)
       values ($1, $2, 'u1', $3, '{}'::jsonb, '{"kind":"classification","changes":{},"snapshot":{}}'::jsonb, '0.3.1', 'wizard-rules-0.3.1', 'x')`,
      ['10000000-0000-4000-8000-000000000001', rows[0].id, SYSTEM.selezioneCv],
    );
    const d = await decide(TASK.selezioneCvClassification, USER.fserra);
    expect([d.status, d.body.error.code]).toEqual([409, 'WIZARD_REVIEW_OPEN']);
    await pool.query(`update wizard_reviews set outcome = 'superseded' where system_id = $1`, [SYSTEM.selezioneCv]);
  });

  it('un impiego con una dichiarazione manuale aperta non riceve un invio del Wizard che la confonderebbe', async () => {
    const sys = (await call(app, 'POST', '/systems', USER.giulia, { name: '[TEST] con dichiarazione', personalData: false })).body;
    expect(sys.pendingDeclaration).not.toBeNull();
    const s = (await create(USER.giulia, { systemId: sys.id })).body;
    await story(s.id, USER.giulia, CREDIT_STORY);
    await play(s.id, USER.giulia, credit());
    const r = await submit(s.id, USER.giulia);
    expect([r.status, r.body.error.code]).toEqual([409, 'DECLARATION_PENDING']);
  });
});

describe('T-94 / SEC-W19 — dopo un rimando l’esame mostra che cosa è cambiato', () => {
  it('si cambia solo la scheda rimandata; versioni del racconto; proposta precedente, differenze ed esito più basso in evidenza', async () => {
    const s = await submitted(USER.giulia, credit(), CREDIT_STORY);
    expect(s.useCases[0].proposal.category).toBe('high_risk');
    expect(s.useCases[0].proposal.frozen).toBe(true);
    await read(s.id, USER.laura);
    const ret = await call(app, 'POST', `/wizard/sessions/${s.id}/return`, USER.laura, { cardId: 'Q-PER-03', quote: 'per decidere a chi concederlo', note: 'Rivedi a che cosa serve il punteggio.' });
    expect(ret.status).toBe(200);
    // le altre schede non si cambiano
    const other = await answer(s.id, USER.giulia, 'Q-PER-01', { risposta: ['nessuno'] });
    expect([other.status, other.body.error.code]).toEqual([409, 'WIZARD_CARD_LOCKED']);
    expect((await answer(s.id, USER.giulia, 'Q-PER-03', { risposta: ['commerciale'] })).status).toBe(200);
    // il racconto si può riscrivere, ma resta la versione letta prima
    await story(s.id, USER.giulia, 'Il programma propone offerte commerciali ai clienti.');
    const again = await submit(s.id, USER.giulia);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const e = await exam(s.id);
    const uc = e.useCases[0];
    expect(uc.history.map((h: any) => h.category)).toEqual(['minimal', 'high_risk']);
    expect(uc.changesSincePrevious.category).toMatchObject({ before: 'high_risk', after: 'minimal', lowered: true });
    expect(uc.changesSincePrevious.answers.map((a: any) => a.cardId)).toEqual(['Q-PER-03']);
    expect(uc.changesSincePrevious.answers[0].returned).toBe(true);
    expect(uc.changesSincePrevious.story).toMatchObject({ changed: true, beforeVersion: 1, afterVersion: 2, beforeText: CREDIT_STORY });
    expect(uc.signals.map((x: any) => x.kind)).toEqual(expect.arrayContaining(['outcome_lowered', 'story_changed']));
    expect(e.story.versions.map((v: any) => v.version)).toEqual([1, 2]);
    // la lettura del primo invio non vale per il secondo: serve una lettura della versione 2
    const d = await decide(again.body.review.taskId, USER.laura);
    expect([d.status, d.body.error.code]).toEqual([409, 'GATE_NOT_SATISFIED']);
    // 0.6.3 (R4-05): il secondo esame è «specifico» (punteggio su clienti): una nota generica non basta
    expect(uc.exam).toMatchObject({ kind: 'specific', reasons: [expect.objectContaining({ code: 'G.people' }), expect.objectContaining({ code: 'G.story_rewritten' })] });
    // 0.8.5 (T-140): il racconto riscritto dopo il rimando toglie «punteggio» e «prestito»: motivo d'esame in più, voluto
    expect(uc.exam.reasons[1].text).toMatch(/togliendo .*«punteggio».*«prestito»/);
    const generic = await read(s.id, USER.laura);
    expect([generic.status, generic.body.error.code]).toEqual([400, 'WIZARD_NOTE_TOO_GENERIC']);
    const r2 = await call(app, 'POST', `/wizard/sessions/${s.id}/story-read`, USER.laura, {
      note: 'Il racconto dice «propone offerte commerciali ai clienti»: il punteggio non decide il credito.',
    });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(r2.body.useCases[0].review.storyReads[0]).toMatchObject({ version: 2 });
    expect((await decide(again.body.review.taskId, USER.laura)).status).toBe(200);
  });

  it('un rimando senza scheda (decisione request_integration) lascia modificare tutto, e l’esame mostra le risposte cambiate oltre il rimando', async () => {
    const s = await submitted(USER.giulia, credit());
    expect((await decide(s.review.taskId, USER.laura, 'request_integration')).status).toBe(200);
    expect((await answer(s.id, USER.giulia, 'Q-DAT-02', { quanti: ['si'], automatico: ['no'] })).status).toBe(200);
    expect((await submit(s.id, USER.giulia)).status).toBe(200);
    const uc = (await exam(s.id)).useCases[0];
    expect(uc.changesSincePrevious.answers.map((a: any) => a.cardId)).toEqual(['Q-DAT-02']);
    expect(uc.signals.map((x: any) => x.kind)).toContain('answers_changed_beyond_return');
  });
});

describe('T-95 / SEC-W20 — uno stop per possibile uso vietato non si perde', () => {
  const stopSteps: [string, Rows][] = [
    ['Q-STA-01', { stato: ['idea'], data: ['non_so'], come: ['impara'], usi: ['una'] }],
    ['Q-PER-01', { risposta: ['clienti'] }],
    ['Q-PRH-01', { risposta: ['a'] }],
  ];
  it('l’esame di una sessione nuova dello stesso autore mostra la sessione fermata', async () => {
    const stopped = (await create(USER.marco, { title: '[TEST] stop' })).body;
    await story(stopped.id, USER.marco, 'Spinge i clienti fragili a comprare.');
    await play(stopped.id, USER.marco, stopSteps);
    expect((await get(stopped.id, USER.marco)).body.status).toBe('fermata');
    const s = await submitted(USER.marco, credit(), 'Spinge i clienti fragili a comprare.');
    const e = await exam(s.id);
    expect(e.relatedSessions.map((x: any) => x.sessionId)).toContain(stopped.id);
    expect(e.useCases[0].signals.find((x: any) => x.kind === 'prior_prohibited_stop').sessionId).toBe(stopped.id);
    const t = (await call(app, 'GET', `/tasks/${s.review.taskId}`, USER.laura)).body;
    expect(t.facts.some((f: any) => f.label.startsWith('Nota: altre sessioni dello stesso autore fermate'))).toBe(true);
  });

  it('sullo stesso impiego non si ricomincia finché la decisione è aperta', async () => {
    const sys = (await call(app, 'POST', '/systems', USER.marco, { name: '[TEST] impiego fermato' })).body;
    const s = (await create(USER.marco, { systemId: sys.id })).body;
    await play(s.id, USER.marco, stopSteps);
    const again = await create(USER.marco, { systemId: sys.id });
    expect([again.status, again.body.error.code]).toEqual([409, 'WIZARD_PROHIBITED_PENDING']);
  });
});

describe('T-96 / SEC-W21 — caratteri di controllo: 400, mai 500', () => {
  it('racconto, titolo, nome di impiego e di applicativo', async () => {
    const s = (await create(USER.giulia)).body;
    const r1 = await story(s.id, USER.giulia, 'racconto con \u0000 nullo');
    expect([r1.status, r1.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    expect((await create(USER.giulia, { title: 'titolo\u0000' })).status).toBe(400);
    expect((await call(app, 'POST', '/systems', USER.giulia, { name: 'nome\u0000' })).status).toBe(400);
    expect((await call(app, 'POST', '/applications', USER.giulia, { name: 'app\u0007' })).status).toBe(400);
    // a capo e tabulazione sono ammessi
    expect((await story(s.id, USER.giulia, 'prima riga\nseconda\triga')).status).toBe(200);
  });
});

describe('T-97 / SEC-W22 — sessioni che bloccano un impiego', () => {
  it('l’owner libera il proprio impiego chiudendo la sessione aperta da un’altra persona', async () => {
    const held = (await create(USER.laura, { systemId: SYSTEM.selezioneCv })).body;
    const locked = await create(USER.giulia, { systemId: SYSTEM.selezioneCv });
    expect([locked.status, locked.body.error.code, locked.body.error.details.canClose]).toEqual([409, 'WIZARD_SESSION_LOCKED', true]);
    expect((await call(app, 'POST', `/wizard/sessions/${held.id}/close`, USER.paolo, { rationale: 'Provo a chiuderla io.' })).status).toBe(403);
    const closed = await call(app, 'POST', `/wizard/sessions/${held.id}/close`, USER.giulia, { rationale: 'Sessione aperta da altri e mai conclusa.' });
    expect([closed.status, closed.body.status, closed.body.screen.state]).toEqual([200, 'abbandonata', 'closed']);
    const mine = await create(USER.giulia, { systemId: SYSTEM.selezioneCv });
    expect(mine.status).toBe(201);
    await call(app, 'POST', `/wizard/sessions/${mine.body.id}/close`, USER.giulia, { rationale: 'Pulizia del test sulle sessioni.' });
  });

  it('una sessione ferma da più di 30 giorni scade e non blocca più', async () => {
    const s = (await create(USER.laura, { systemId: SYSTEM.risposteHr })).body;
    await pool.query(`update wizard_sessions set updated_at = timestamptz '2026-11-30 00:00:00+00' - interval '31 days' where id = $1`, [s.id]);
    const r = await create(USER.marco, { systemId: SYSTEM.risposteHr });
    expect(r.status === 201 || r.body.error?.code !== 'WIZARD_SESSION_LOCKED').toBe(true);
    expect((await get(s.id, USER.laura)).body).toMatchObject({ status: 'scaduta', screen: { state: 'closed' } });
  });

  it('al massimo 20 sessioni aperte per persona', async () => {
    const { rows } = await pool.query(`select count(*)::int as n from wizard_sessions where author_id = $1 and status in ('in_corso','rimandata')`, [USER.davide]);
    expect(rows[0].n).toBe(0);
    // l'HR non apre sessioni: si usa Sara (owner), che nel seed ne ha una aperta
    let last = null;
    for (let i = 0; i < 20; i++) last = await create(USER.sara);
    expect([last!.status, last!.body.error.code]).toEqual([409, 'WIZARD_SESSION_LIMIT']);
  });
});

describe('T-98 / SEC-68 — elenchi paginati con il totale', () => {
  it('GET /tasks dichiara il totale, pagina e mette prima le decisioni; la dashboard conta lo stesso perimetro', async () => {
    for (let i = 0; i < 3; i++) await call(app, 'POST', '/systems', USER.marco, { name: `[TEST] pilota ${i}`, lifecycleStatus: 'pilot', pilotEndsOn: '2027-01-20' });
    const all = await app.inject({ method: 'GET', url: '/api/v1/tasks?filter=todo&limit=200', headers: { 'x-demo-user': USER.laura } });
    const total = Number(all.headers['x-total-count']);
    const list = JSON.parse(all.body);
    expect(list).toHaveLength(total);
    const firstAction = list.findIndex((t: any) => t.kind !== 'decision');
    expect(list.slice(firstAction).some((t: any) => t.kind === 'decision')).toBe(false);
    const p1 = await app.inject({ method: 'GET', url: '/api/v1/tasks?filter=todo&limit=2', headers: { 'x-demo-user': USER.laura } });
    expect(p1.headers['x-next-cursor']).toBe('2');
    const p2 = await app.inject({ method: 'GET', url: '/api/v1/tasks?filter=todo&limit=2&cursor=2', headers: { 'x-demo-user': USER.laura } });
    expect(JSON.parse(p2.body).map((t: any) => t.id)).toEqual(list.slice(2, 4).map((t: any) => t.id));
    const dash = (await call(app, 'GET', '/dashboard', USER.laura)).body;
    expect(dash.taskCounts.todo).toBe(total);
    expect(dash.taskCounts.decisions).toBe(list.filter((t: any) => t.kind === 'decision').length);
    expect((await call(app, 'GET', '/tasks?limit=1000', USER.laura)).status).toBe(400);
  });
});

describe('regole per versione (SEC-W23) e impronta della banca', () => {
  it('una sessione nata con regole diverse lo dichiara; dopo l’invio la proposta resta quella esaminata', async () => {
    const s = await submitted(USER.giulia, credit());
    await pool.query(`update wizard_sessions set rules_version = 'wizard-rules-0.3.0' where id = $1`, [s.id]);
    const v = (await get(s.id, USER.giulia)).body;
    expect(v.rulesCheck).toMatchObject({ rulesChanged: true, current: { rules: 'wizard-rules-0.3.3' } });
    expect(v.rulesCheck.notice).toContain('wizard-rules-0.3.0');
    expect(v.useCases[0].proposal).toMatchObject({ frozen: true, category: 'high_risk', evaluatedWith: { rules: 'wizard-rules-0.3.3' } });
  });

  it('una banca alterata o senza impronta registrata non si carica', () => {
    expect(loadBankFile(BANK_PATH).version).toBe('0.3.5');
    const dir = mkdtempSync(path.join(os.tmpdir(), 'wizbank-'));
    const raw = JSON.parse(readFileSync(BANK_PATH, 'utf8'));
    raw.deductions.rules.find((r: any) => r.id === 'D-01').value = false;
    const altered = path.join(dir, 'b.json');
    writeFileSync(altered, JSON.stringify(raw, null, 2));
    expect(() => loadBankFile(altered)).toThrow(/alterata|impronta/);
    raw.version = '9.9.9';
    writeFileSync(altered, JSON.stringify(raw, null, 2));
    expect(() => loadBankFile(altered)).toThrow(/senza impronta/);
  });
});

describe('0.6.1 — richieste del frontend', () => {
  it('le attività del Wizard portano wizardSessionId; Compliance ha l’elenco degli esami', async () => {
    const s = await submitted(USER.giulia, credit());
    const t = (await call(app, 'GET', `/tasks/${s.review.taskId}`, USER.laura)).body;
    expect(t.wizardSessionId).toBe(s.id);
    const list = await app.inject({ method: 'GET', url: '/api/v1/wizard/reviews', headers: { 'x-demo-user': USER.laura } });
    expect(Number(list.headers['x-total-count'])).toBeGreaterThan(0);
    const item = JSON.parse(list.body).find((x: any) => x.sessionId === s.id);
    expect(item).toMatchObject({ status: 'inviata', category: 'high_risk', taskId: s.review.taskId, assigneeId: USER.laura });
    expect(item.dueDateText).toMatch(/^\d{1,2} [a-z]+ \d{4}$/);
    // audit-0.10.2: quando è stato inviato l'ultimo esame
    expect(Date.parse(item.submittedAt)).not.toBeNaN();
    expect((await call(app, 'GET', '/wizard/reviews', USER.giulia)).status).toBe(403);
  });

  it('una scheda già risposta si ottiene pronta; nello stato rimandata la scheda da rifare è la nextCard', async () => {
    const s = await submitted(USER.giulia, credit());
    const card = (await call(app, 'GET', `/wizard/sessions/${s.id}/cards/Q-DAT-02`, USER.giulia)).body;
    expect(card).toMatchObject({ id: 'Q-DAT-02', reopened: true, editable: false, previous: { quanti: ['no'], automatico: ['no'] } });
    expect(card.rows.map((r: any) => r.id)).toEqual(['quanti', 'automatico']);
    await call(app, 'POST', `/wizard/sessions/${s.id}/return`, USER.laura, { cardId: 'Q-DAT-02', quote: '', note: 'Rivedi quante persone riguarda.' });
    const v = (await get(s.id, USER.giulia)).body;
    expect(v.useCases[0].nextCard).toMatchObject({ id: 'Q-DAT-02', reopened: true, previous: { quanti: ['no'] } });
    expect(v.screen).toMatchObject({ state: 'returned', primaryAction: { key: 'answer' } });
    expect((await answer(s.id, USER.giulia, 'Q-DAT-02', { quanti: ['si'], automatico: ['no'] })).body.useCases[0].nextCard).toBeNull();
  });

  it('testi pronti per lo schermo: niente posizione nel titolo, date leggibili, avvisi in parole, perché e documenti più avanti', async () => {
    const s = (await create(USER.giulia)).body;
    await story(s.id, USER.giulia, CREDIT_STORY);
    await play(s.id, USER.giulia, credit().slice(0, 2));
    expect((await get(s.id, USER.giulia)).body.screen.headline).toMatch(/^Scheda \d+ di circa \d+$/);
    const dip = (await create(USER.giulia)).body;
    await story(dip.id, USER.giulia, 'Valuta le prestazioni dei dipendenti per le promozioni.');
    await play(dip.id, USER.giulia, [
      ['Q-STA-01', { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['una'] }],
      ['Q-PER-01', { risposta: ['dipendenti'] }],
      ['Q-PRH-01', { risposta: ['nessuna'] }],
      ['Q-PER-02', { risposta: ['punteggio'] }],
      ['Q-PER-03', { risposta: ['lavoro_gestione'] }],
      ['Q-ROL-01', { chi: ['noi'], uso: ['solo_noi'] }],
      ['Q-TRA-01', { parla: ['no'], crea: ['no'] }],
      ['Q-DAT-01', { risposta: ['nomi'] }],
      ['Q-DAT-02', { quanti: ['no'], automatico: ['no'] }],
      ['Q-LAV-01', { controllo: ['no'], organizzazione: ['no'] }],
    ]);
    const p = (await get(dip.id, USER.giulia)).body.useCases[0].proposal;
    expect(p.warnings.every((w: string) => w.length > 40)).toBe(true);
    expect(p.warningDetails.some((w: any) => w.reference.includes('179/2026'))).toBe(true);
    expect(p.firstStage.documents.every((d: any) => typeof d.why === 'string')).toBe(true);
    expect(p.firstStage.later.length).toBeGreaterThan(0);
    expect(p.firstStage.later[0]).toMatchObject({ title: expect.any(String), appliesFromText: expect.stringMatching(/\d{4}$/) });
    const u = (await get(dip.id, USER.giulia)).body.useCases[0].understood;
    expect(u.summary.matters).toBeGreaterThan(0);
    expect(u.summary.matters).toBeLessThan(u.summary.total);
  });
});
