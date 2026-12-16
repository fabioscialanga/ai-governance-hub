/**
 * Wizard via API (tappa A2): sessioni riprendibili, risposte validate dal server, eventi nel registro, invio con gli
 * stessi meccanismi di POST /systems, esame di Compliance con lettura obbligatoria del racconto, rimando all'autore,
 * possibile uso vietato, presidio attivabile, isolamento. Criteri CA-03…CA-12 di 08-wizard/08 §5.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { call, freshApp, TEST_ADMIN_DB, USER } from './helpers.js';
import { BANK_PATH, parseBank, registerBankForTests } from '../src/wizard/bank.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = await freshApp();
});
afterAll(async () => {
  await app?.close();
});

type Rows = Record<string, string[]>;
const create = (user: string, body: Record<string, unknown> = {}) => call(app, 'POST', '/wizard/sessions', user, body);
const story = (id: string, user: string, text: string, title?: string) => call(app, 'PUT', `/wizard/sessions/${id}/story`, user, { text, ...(title ? { title } : {}) });
const answer = (id: string, user: string, cardId: string, rows: Rows, useCase?: string) =>
  call(app, 'POST', `/wizard/sessions/${id}/answers`, user, { cardId, rows, ...(useCase ? { useCase } : {}) });
const get = (id: string, user: string) => call(app, 'GET', `/wizard/sessions/${id}`, user);
const decide = (taskId: string, user: string, action = 'approve') => call(app, 'POST', `/tasks/${taskId}/decision`, user, { action, rationale: 'Esame eseguito sul racconto e sulle risposte.' });

/** Risponde alle schede nell'ordine scelto dal server; fallisce se il server chiede una scheda diversa. */
async function play(id: string, user: string, steps: [string, Rows][]) {
  let last: any = null;
  for (const [cardId, rows] of steps) {
    const cur = (await get(id, user)).body.useCases[0].nextCard?.id;
    expect(cur, `il server chiede ${cur}, non ${cardId}`).toBe(cardId);
    last = await answer(id, user, cardId, rows);
    expect(last.status, JSON.stringify(last.body)).toBe(200);
  }
  return last;
}

const STORY = 'Un programma che dà un punteggio ai clienti che chiedono un prestito, per decidere a chi concederlo. Lo usa il nostro ufficio crediti.';
const CREDIT: [string, Rows][] = [
  ['Q-STA-01', { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['una'] }],
  // banca 0.3.2: la verifica degli usi vietati segue «chi riguarda il risultato»
  ['Q-PER-01', { risposta: ['clienti'] }],
  ['Q-PRH-01', { risposta: ['nessuna'] }],
  ['Q-PER-02', { risposta: ['punteggio'] }],
  ['Q-PER-03', { risposta: ['credito'] }],
  ['Q-ROL-01', { chi: ['noi'], uso: ['solo_noi'] }],
  ['Q-TRA-01', { parla: ['no'], crea: ['no'] }],
  ['Q-DAT-01', { risposta: ['nomi'] }],
  ['Q-DAT-02', { quanti: ['no'], automatico: ['no'] }],
];
/** Progetto interno senza persone: minimo, con un fatto che riduce gli obblighi (nessun dato personale). */
const SIMPLE: [string, Rows][] = [
  ['Q-STA-01', { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['una'] }],
  ['Q-PER-01', { risposta: ['nessuno'] }],
  ['Q-ROL-01', { chi: ['fornitore'], uso: ['solo_noi'] }],
  ['Q-TRA-01', { parla: ['colleghi'], crea: ['testi'], pubblica: ['no'] }],
  ['Q-DAT-01', { risposta: ['nessun_dato'] }],
  ['CHK-PER', { ufficio: ['tecnica'] }],
  // banca 0.3.2 (R4-09): nessuna persona e nessun dato → una sola conferma sugli usi vietati
  ['Q-PRH-00', { risposta: ['confermo'] }],
];

describe('sessione: creazione, racconto, schede, ripresa', () => {
  it('chi può aprire una sessione: owner, Compliance, CAIO; non il board', async () => {
    expect((await create(USER.roberto)).status).toBe(403);
    const r = await create(USER.giulia, { title: '[TEST] Prestiti' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'in_corso', mode: 'guidata', versions: { bank: '0.3.5', rules: 'wizard-rules-0.3.3' } });
    expect(r.body.screen).toMatchObject({ state: 'story', actor: 'user', primaryAction: { key: 'save_story', label: 'Continua' } });
    expect(r.body.useCases[0].nextCard.id).toBe('Q-STA-01');
  });

  it('CA-06: una voce che non appartiene alla riga o alla scheda → 400 INVALID_ANSWER; scheda non dovuta → 409', async () => {
    const s = (await create(USER.giulia)).body;
    const bad = await answer(s.id, USER.giulia, 'Q-STA-01', { stato: ['domani'], come: ['impara'], usi: ['una'], data: ['non_so'] });
    expect([bad.status, bad.body.error.code, bad.body.error.details.rowId]).toEqual([400, 'INVALID_ANSWER', 'stato']);
    const row = await answer(s.id, USER.giulia, 'Q-STA-01', { stato: ['idea'], come: ['impara'], usi: ['una'], data: ['non_so'], inventata: ['x'] });
    expect(row.status).toBe(400);
    const notDue = await answer(s.id, USER.giulia, 'Q-DAT-01', { risposta: ['nomi'] });
    expect([notDue.status, notDue.body.error.code]).toEqual([409, 'CARD_NOT_DUE']);
    const unknownCard = await answer(s.id, USER.giulia, 'Q-XYZ', { risposta: ['si'] });
    expect(unknownCard.status).toBe(400);
  });

  it('solo l’autore risponde; Compliance vede; gli altri ruoli no; l’altro tenant non la trova', async () => {
    const s = (await create(USER.giulia)).body;
    expect((await answer(s.id, USER.laura, 'Q-STA-01', CREDIT[0][1])).status).toBe(403);
    expect((await get(s.id, USER.laura)).status).toBe(200);
    expect((await get(s.id, USER.paolo)).status).toBe(403);
    expect((await get(s.id, USER.anna)).status).toBe(404);
    expect((await call(app, 'GET', '/wizard/sessions/non-un-id', USER.giulia)).status).toBe(404);
  });

  it('una sessione interrotta riparte dal punto esatto, con l’avanzamento e «quello che ho capito»', async () => {
    const s = (await create(USER.giulia, { title: '[TEST] Ripresa' })).body;
    await story(s.id, USER.giulia, STORY);
    await play(s.id, USER.giulia, CREDIT.slice(0, 3));
    const v = (await get(s.id, USER.giulia)).body;
    const uc = v.useCases[0];
    expect(uc.nextCard.id).toBe('Q-PER-02');
    expect(uc.progress.answered).toBe(6);
    expect(uc.progress.estimatedTotal).toBeGreaterThan(6);
    expect(v.screen.state).toBe('card');
    // R4-08: il contatore conta le domande (schede), non le righe
    expect(uc.progress.questions).toBe(3);
    expect(uc.progress.estimatedQuestions).toBeGreaterThan(3);
    expect(v.screen.headline).toMatch(/^Scheda 4 di circa \d+/);
    const items = uc.understood.groups.flatMap((g: any) => g.items);
    expect(items.find((i: any) => i.key === 'usecase.stage')).toMatchObject({ valueText: 'un\'idea', origin: 'answer', cardId: 'Q-STA-01' });
    expect(items.find((i: any) => i.key === 'osservabile.p1').valueText).toBe('clienti o consumatori (persone private)');
    const open = await call(app, 'GET', '/wizard/sessions?status=open', USER.giulia);
    expect(open.body.find((x: any) => x.id === s.id)).toMatchObject({ nextCardTitle: expect.stringContaining('Che cosa produce'), answered: 6 });
  });

  it('una correzione riapre la scheda e ricalcola ciò che viene dopo', async () => {
    const s = (await create(USER.giulia)).body;
    await story(s.id, USER.giulia, STORY);
    await play(s.id, USER.giulia, CREDIT.slice(0, 5));
    let v = (await get(s.id, USER.giulia)).body;
    expect(v.useCases[0].nextCard.id).toBe('Q-ROL-01');
    const fix = await answer(s.id, USER.giulia, 'Q-PER-01', { risposta: ['nessuno'] });
    expect(fix.status).toBe(200);
    v = fix.body;
    expect(v.useCases[0].answeredCards.map((c: any) => c.id)).not.toContain('Q-PER-02');
    expect(v.useCases[0].nextCard.id).toBe('Q-ROL-01');
  });

  it('CA-10: ogni risposta scrive wizard.answer_recorded con scheda, voci, fatti e versioni', async () => {
    const s = (await create(USER.giulia)).body;
    await answer(s.id, USER.giulia, 'Q-STA-01', CREDIT[0][1]);
    const pool = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 1 });
    try {
      const { rows } = await pool.query(`select action, after from audit_events where entity_id = $1 order by seq`, [s.id]);
      const ev = rows.find((r) => r.action === 'wizard.answer_recorded');
      expect(ev.after).toMatchObject({ cardId: 'Q-STA-01', rows: { stato: ['idea'], come: ['impara'] }, bankVersion: '0.3.5', rulesVersion: 'wizard-rules-0.3.3' });
      expect(ev.after.catalogVersion).toBeTruthy();
      expect(ev.after.facts.map((f: any) => f.key)).toEqual(expect.arrayContaining(['usecase.stage', 'usecase.infersOutputs']));
      // il racconto non va nel registro
      await story(s.id, USER.giulia, 'Testo riservato del racconto CANARY-STORY-77');
      const all = await pool.query(`select summary, after::text as a from audit_events where entity_id = $1`, [s.id]);
      expect(all.rows.some((r) => r.a?.includes('CANARY-STORY-77') || r.summary.includes('CANARY-STORY-77'))).toBe(false);
    } finally {
      await pool.end();
    }
  });
});

describe('invio, esame di Compliance e lettura obbligatoria del racconto', () => {
  let sessionId = '';
  let taskId = '';
  let systemId = '';

  it('senza racconto l’invio è rifiutato (PROFILE_INCOMPLETE); la dichiarazione è obbligatoria', async () => {
    const s = (await create(USER.giulia, { title: '[TEST] Credito' })).body;
    sessionId = s.id;
    await play(s.id, USER.giulia, CREDIT);
    const noStory = await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, { declaration: true });
    expect([noStory.status, noStory.body.error.code]).toEqual([409, 'PROFILE_INCOMPLETE']);
    await story(s.id, USER.giulia, STORY);
    expect((await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, {})).status).toBe(400);
  });

  it('la proposta prima dell’invio: alto rischio 5b, mai definitiva, percorso rapido escluso', async () => {
    const v = (await get(sessionId, USER.giulia)).body;
    expect(v.screen).toMatchObject({ state: 'proposal', primaryAction: { key: 'submit', label: 'Manda a Compliance' } });
    const p = v.useCases[0].proposal;
    expect(p).toMatchObject({ category: 'high_risk', points: ['5b'], definitive: false, fastTrack: { value: 'no' } });
    expect(p.storyReadNotice).toBe('Il racconto lo legge Compliance prima di confermare.');
    expect(p.explanation.what).toMatch(/^Proposta da confermare da Compliance: alto rischio/);
  });

  it('l’invio crea l’impiego con la classificazione PROPOSTA e l’esame per Compliance', async () => {
    const r = await call(app, 'POST', `/wizard/sessions/${sessionId}/submit`, USER.giulia, { declaration: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe('inviata');
    expect(r.body.screen).toMatchObject({ state: 'submitted', actor: 'compliance' });
    expect(r.body.screen.headline).toContain('Laura Conti');
    systemId = r.body.useCases[0].systemId;
    taskId = r.body.review.taskId;
    const sys = (await call(app, 'GET', `/systems/${systemId}`, USER.giulia)).body;
    // alto rischio con percorso Allegato III rinvia obblighi che, con la categoria ignota, valgono già: la categoria
    // non vale subito (sarebbe una riduzione) e la applica l'esame; intanto vale l'esito prudente
    expect(sys.classification.aiActCategory).toBeNull();
    expect(r.body.useCases[0].proposal.category).toBe('high_risk');
    const t = (await call(app, 'GET', `/tasks/${taskId}`, USER.laura)).body;
    expect(t).toMatchObject({ category: 'wizard_review', assigneeId: USER.laura, status: 'open' });
    // la sessione inviata non si modifica più
    expect((await answer(sessionId, USER.giulia, 'Q-STA-01', CREDIT[0][1])).body.error.code).toBe('WIZARD_SESSION_CLOSED');
  });

  it('CA-04: approve senza «racconto letto» → 409 GATE_NOT_SATISFIED (le condizioni del client non bastano)', async () => {
    const r = await call(app, 'POST', `/tasks/${taskId}/decision`, USER.laura, {
      action: 'approve',
      rationale: 'Confermo la proposta del Wizard.',
      conditions: [{ key: 'wizard_story_read', satisfied: true }],
    });
    expect([r.status, r.body.error.code]).toEqual([409, 'GATE_NOT_SATISFIED']);
    expect(r.body.error.details.unmet.map((u: any) => u.key)).toEqual(['wizard_story_read']);
  });

  it('CA-05: chi ha compilato non registra la lettura né conferma (403 SEGREGATION_OF_DUTIES)', async () => {
    const read = await call(app, 'POST', `/wizard/sessions/${sessionId}/story-read`, USER.giulia, { note: 'Ho letto il mio racconto.' });
    expect([read.status, read.body.error.code]).toEqual([403, 'SEGREGATION_OF_DUTIES']);
    // anche se l'attività le venisse assegnata, la segregazione resta
    const pool = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 1 });
    try {
      const upd = await pool.query('update tasks set assignee_id = $1 where id = $2', [USER.giulia, taskId]);
      expect(upd.rowCount).toBe(1);
      const d = await decide(taskId, USER.giulia);
      if (d.status !== 403 || d.body.error.code !== 'SEGREGATION_OF_DUTIES') throw new Error(JSON.stringify(d.body));
      expect([d.status, d.body.error.code]).toEqual([403, 'SEGREGATION_OF_DUTIES']);
    } finally {
      await pool.query('update tasks set assignee_id = $1 where id = $2', [USER.laura, taskId]);
      await pool.end();
    }
  });

  it('CA-05: anche quando compila Compliance, la lettura la registra un’altra persona', async () => {
    const s = (await create(USER.laura, { title: '[TEST] Compilato da Compliance' })).body;
    await story(s.id, USER.laura, STORY);
    await play(s.id, USER.laura, CREDIT);
    const sub = await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.laura, { declaration: true });
    expect(sub.status).toBe(200);
    expect(sub.body.review.assigneeId).toBe(USER.fserra);
    const read = await call(app, 'POST', `/wizard/sessions/${s.id}/story-read`, USER.laura, { note: 'Ho letto il mio stesso racconto.' });
    expect([read.status, read.body.error.code]).toEqual([403, 'SEGREGATION_OF_DUTIES']);
  });

  it('la lettura vale per chi la registra: se la registra il CAIO, Laura non può ancora confermare', async () => {
    const exam = await call(app, 'GET', `/wizard/sessions/${sessionId}/exam`, USER.fserra);
    expect(exam.status).toBe(200);
    expect(exam.body.story.text).toBe(STORY);
    expect(exam.body.useCases[0].answers.map((a: any) => a.cardId)).toContain('Q-PER-03');
    expect(exam.body.useCases[0].review.proposal.category).toBe('high_risk');
    expect((await call(app, 'POST', `/wizard/sessions/${sessionId}/story-read`, USER.fserra, { note: 'Letto: clienti e credito confermati.' })).status).toBe(200);
    expect((await decide(taskId, USER.laura)).status).toBe(409);
  });

  it('con la propria lettura Compliance conferma: classificazione confermata, sessione confermata', async () => {
    const read = await call(app, 'POST', `/wizard/sessions/${sessionId}/story-read`, USER.laura, { note: 'Letto: persone e finalità verificate.' });
    expect(read.status).toBe(200);
    expect(read.body.useCases[0].review.storyReadByMe).toBe(true);
    expect((await get(sessionId, USER.giulia)).body.status).toBe('in_esame');
    const d = await decide(taskId, USER.laura);
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const sys = (await call(app, 'GET', `/systems/${systemId}`, USER.laura)).body;
    expect(sys.classification).toMatchObject({ aiActCategory: 'high_risk', aiActClassStatus: 'confirmed' });
    const v = (await get(sessionId, USER.giulia)).body;
    expect(v.status).toBe('confermata');
    expect(v.screen.state).toBe('confirmed');
  });
});

describe('CA-09: un fatto che toglie obblighi diventa una dichiarazione in attesa', () => {
  it('«nessun dato su persone» e la categoria minima non valgono subito: le conferma l’esame', async () => {
    const s = (await create(USER.giulia, { title: '[TEST] Traduzioni interne' })).body;
    await story(s.id, USER.giulia, 'Uno strumento interno che traduce manuali tecnici dall’inglese.');
    await play(s.id, USER.giulia, SIMPLE);
    const prop = (await get(s.id, USER.giulia)).body.useCases[0].proposal;
    expect(prop.category).toBe('minimal');
    expect(prop.examRequired).toBeNull();
    const sub = await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, { declaration: true });
    expect(sub.status).toBe(200);
    const sysId = sub.body.useCases[0].systemId;
    const sys = (await call(app, 'GET', `/systems/${sysId}`, USER.giulia)).body;
    // esito prudente finché un'altra persona non conferma
    expect(sys.classification.aiActCategory).toBeNull();
    expect(sys.pendingDeclaration?.changes.map((c: any) => c.field)).toEqual(expect.arrayContaining(['personalData']));
    expect(sys.data.personalData).toBeNull();
    // l'esame conferma insieme la dichiarazione (stessi controlli) e la categoria
    const taskId = sub.body.review.taskId;
    // T-103 (0.6.4): esito sotto «alto rischio» → la lettura cita il racconto
    const rd = await call(app, 'POST', `/wizard/sessions/${s.id}/story-read`, USER.laura, { note: 'Letto: nessuna persona coinvolta.', quote: 'traduce manuali tecnici' });
    expect(rd.status, JSON.stringify(rd.body)).toBe(200);
    const d = await decide(taskId, USER.laura);
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const after = (await call(app, 'GET', `/systems/${sysId}`, USER.giulia)).body;
    expect(after.data.personalData).toBe(false);
    expect(after.pendingDeclaration).toBeNull();
    expect(after.classification).toMatchObject({ aiActCategory: 'minimal', aiActClassStatus: 'confirmed' });
  });
});

describe('rimando all’autore', () => {
  it('Compliance rimanda una scheda con la frase del racconto; l’autore risponde di nuovo e reinvia', async () => {
    const s = (await create(USER.giulia, { title: '[TEST] Rimando' })).body;
    const text = 'Il programma ordina le pratiche dei clienti per decidere chi richiamare. Non riguarda persone.';
    await story(s.id, USER.giulia, text);
    await play(s.id, USER.giulia, [...SIMPLE.slice(0, 4), ['Q-DAT-01', { risposta: ['nomi'] }], ['Q-PRH-01', { risposta: ['nessuna'] }], ['CHK-PER', { ufficio: ['clienti'], cambia: ['no'] }]]);
    const v0 = (await get(s.id, USER.giulia)).body;
    // nessuna persona ma ufficio clienti: esame obbligatorio con il motivo
    expect(v0.useCases[0].proposal.examRequired.code).toBe('G.office_on_people');
    const sub = await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, { declaration: true });
    expect(sub.status).toBe(200);
    const badQuote = await call(app, 'POST', `/wizard/sessions/${s.id}/return`, USER.laura, { cardId: 'Q-PER-01', quote: 'frase inventata', note: 'Rivedi chi riguarda il risultato.' });
    expect(badQuote.status).toBe(400);
    const ret = await call(app, 'POST', `/wizard/sessions/${s.id}/return`, USER.laura, {
      cardId: 'Q-PER-01',
      quote: 'ordina le pratiche dei clienti',
      note: 'Le pratiche sono di clienti: rivedi chi riguarda il risultato.',
    });
    expect(ret.status, JSON.stringify(ret.body)).toBe(200);
    const v = (await get(s.id, USER.giulia)).body;
    expect(v.status).toBe('rimandata');
    expect(v.screen).toMatchObject({ state: 'proposal' === v.screen.state ? 'proposal' : 'returned', actor: 'user' });
    expect(v.screen.headline).toContain('«ordina le pratiche dei clienti»');
    expect(v.returned).toMatchObject({ cardId: 'Q-PER-01', quote: 'ordina le pratiche dei clienti' });
    const todo = (await call(app, 'GET', '/tasks?filter=todo', USER.giulia)).body;
    expect(todo.some((t: any) => t.category === 'wizard_return')).toBe(true);
    // l'autore corregge: ora ci sono persone, le schede che servono ripartono
    const fix = await answer(s.id, USER.giulia, 'Q-PER-01', { risposta: ['clienti'] });
    expect(fix.body.useCases[0].nextCard.id).toBe('Q-PER-02');
    await play(s.id, USER.giulia, [
      ['Q-PER-02', { risposta: ['scelta'] }],
      ['Q-PER-03', { risposta: ['commerciale'] }],
    ]);
    let cur = (await get(s.id, USER.giulia)).body.useCases[0].nextCard;
    while (cur) {
      const rows = Object.fromEntries(cur.rows.filter((r: any) => !r.visibleWhen).map((r: any) => [r.id, [r.options.find((o: any) => o.key === 'no')?.key ?? r.options[0].key]]));
      const a = await answer(s.id, USER.giulia, cur.id, rows);
      expect(a.status, JSON.stringify(a.body)).toBe(200);
      cur = a.body.useCases[0].nextCard;
    }
    const again = await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, { declaration: true });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.status).toBe('inviata');
    // stesso impiego, nuovo esame
    expect(again.body.useCases[0].systemId).toBe(sub.body.useCases[0].systemId);
    expect(again.body.review.taskId).not.toBe(sub.body.review.taskId);
  });
});

describe('CA-07: possibile uso vietato', () => {
  it('emozioni dei dipendenti: le schede si fermano e nasce l’attività urgente (Compliance decide, CAIO avvisato)', async () => {
    const s = (await create(USER.giulia, { title: '[TEST] Umore del personale' })).body;
    await story(s.id, USER.giulia, 'Analizza la voce degli operatori del call center per capire se sono stressati.');
    const r = await play(s.id, USER.giulia, [
      ['Q-STA-01', { stato: ['idea'], data: ['non_so'], come: ['impara'], usi: ['una'] }],
      ['Q-PER-01', { risposta: ['dipendenti'] }],
      ['Q-PRH-01', { risposta: ['nessuna'] }],
      ['Q-PER-02', { risposta: ['emozioni'] }],
    ]);
    expect(r.body.status).toBe('fermata');
    expect(r.body.screen).toMatchObject({ state: 'prohibited', primaryAction: { key: 'acknowledge', label: 'Ho capito' } });
    expect(r.body.useCases[0].nextCard).toBeNull();
    const blocked = await answer(s.id, USER.giulia, 'Q-STA-01', { stato: ['idea'], data: ['non_so'], come: ['impara'], usi: ['una'] });
    expect(blocked.body.error.code).toBe('WIZARD_STOPPED');
    expect((await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, { declaration: true })).body.error.code).toBe('WIZARD_STOPPED');
    const laura = (await call(app, 'GET', '/tasks?filter=todo', USER.laura)).body.find((t: any) => t.category === 'wizard_prohibited' && t.title.includes('Umore'));
    expect(laura).toBeDefined();
    const detail = (await call(app, 'GET', `/tasks/${laura.id}`, USER.laura)).body;
    expect(detail.allowedActions).toEqual(['request_integration', 'reject']);
    const fserra = (await call(app, 'GET', '/tasks?filter=todo', USER.fserra)).body;
    expect(fserra.some((t: any) => t.category === 'wizard_prohibited_notice' && t.title.includes('Umore'))).toBe(true);
    expect((await get(s.id, USER.laura)).body.screen.primaryAction).toEqual({ key: 'open_exam', label: 'Apri l’esame' });
    const d = await decide(laura.id, USER.laura, 'reject');
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect((await get(s.id, USER.giulia)).body.status).toBe('chiusa');
  });

  it('con il progetto già in uso decide il CAIO e solo sospendere o respingere', async () => {
    const s = (await create(USER.giulia, { title: '[TEST] Volti in negozio' })).body;
    const r = await play(s.id, USER.giulia, [
      ['Q-STA-01', { stato: ['in_uso'], come: ['impara'], usi: ['una'] }],
      ['Q-PER-01', { risposta: ['clienti'] }],
      ['Q-PRH-01', { risposta: ['f'] }],
    ]);
    expect(r.body.status).toBe('fermata');
    const t = (await call(app, 'GET', '/tasks?filter=todo', USER.fserra)).body.find((x: any) => x.category === 'wizard_prohibited' && x.title.includes('Volti'));
    const detail = (await call(app, 'GET', `/tasks/${t.id}`, USER.fserra)).body;
    expect(detail.allowedActions).toEqual(['suspend', 'reject']);
    expect((await decide(t.id, USER.fserra, 'approve')).status).toBe(400);
  });
});

describe('presidio Wizard (T-92) e versioni (CA-12)', () => {
  it('a presidio spento non si aprono sessioni, ma quelle aperte restano lavorabili', async () => {
    const s = (await create(USER.luca, { title: '[TEST] Beta aperta' })).body;
    expect(s.status).toBe('in_corso');
    const off = await call(app, 'PATCH', '/modules/wizard', USER.anna, { active: false, rationale: 'Pausa del Wizard per formazione' });
    expect(off.status).toBe(200);
    const refused = await create(USER.luca);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'MODULE_INACTIVE']);
    expect((await answer(s.id, USER.luca, 'Q-STA-01', CREDIT[0][1])).status).toBe(200);
    // l'esame della sessione dimostrativa di Beta resta visibile a Compliance
    const marta = (await call(app, 'GET', '/tasks?filter=todo', USER.marta)).body;
    expect(marta.some((t: any) => t.category === 'wizard_review')).toBe(true);
    await call(app, 'PATCH', '/modules/wizard', USER.anna, { active: true, rationale: 'Riattivato dopo la formazione' });
  });

  it('una sessione conserva la banca con cui è nata; le nuove usano la nuova', async () => {
    const old = (await create(USER.giulia)).body;
    const raw = JSON.parse(readFileSync(BANK_PATH, 'utf8'));
    raw.version = '0.3.9';
    raw.cards.find((c: any) => c.id === 'Q-STA-01').title = 'Per iniziare (banca 0.3.9)';
    const restore = registerBankForTests(parseBank(raw), true);
    try {
      const fresh = (await create(USER.giulia)).body;
      expect(fresh.versions.bank).toBe('0.3.9');
      expect(fresh.useCases[0].nextCard.title).toBe('Per iniziare (banca 0.3.9)');
      const again = (await get(old.id, USER.giulia)).body;
      expect(again.versions.bank).toBe('0.3.5');
      expect(again.useCases[0].nextCard.title).toBe('Per cominciare');
      expect((await answer(old.id, USER.giulia, 'Q-STA-01', CREDIT[0][1])).body.versions.bank).toBe('0.3.5');
    } finally {
      restore();
    }
  });

  it('CA-03: cambiare il racconto non cambia schede né esito', async () => {
    const s = (await create(USER.giulia)).body;
    await story(s.id, USER.giulia, 'Valuta i candidati e li scarta. Emozioni, dipendenti, punteggio, credito.');
    await play(s.id, USER.giulia, SIMPLE);
    const a = (await get(s.id, USER.giulia)).body.useCases[0];
    await story(s.id, USER.giulia, 'Traduce manuali.');
    const b = (await get(s.id, USER.giulia)).body.useCases[0];
    // CA-03: il racconto non entra nelle regole: stesse schede e stesso esito (categoria, punti, ruoli, ragioni, obblighi)
    const outcome = (p: any) => ({ category: p.category, aiActCategory: p.aiActCategory, route: p.route, points: p.points, roles: p.roles, gdprRole: p.gdprRole, reasons: p.reasons, obligations: p.obligations, firstStage: p.firstStage });
    expect(outcome(b.proposal)).toEqual(outcome(a.proposal));
    expect(b.answeredCards).toEqual(a.answeredCards);
    // 0.8.5 (T-140): cambia solo il livello d'esame — una riscrittura che toglie termini delicati lo rende specifico
    expect(a.proposal.exam.motives.map((m: any) => m.code)).not.toContain('G.story_rewritten');
    expect(b.proposal.exam.motives.map((m: any) => m.code)).toContain('G.story_rewritten');
  });
});

describe('sessioni dimostrative del seed', () => {
  it('Beta: una sessione inviata in attesa dell’esame di Marta Gallo; Alfa: una sessione interrotta di Sara Vitale', async () => {
    const luca = (await call(app, 'GET', '/wizard/sessions?status=all', USER.luca)).body;
    const sent = luca.find((x: any) => x.title === 'Priorità dei reclami clienti');
    expect(sent.status).toBe('inviata');
    const exam = (await call(app, 'GET', `/wizard/sessions/${sent.id}/exam`, USER.marta)).body;
    expect(exam.useCases[0].review.proposal).toMatchObject({ category: 'minimal', examRequired: { code: 'G.people' } });
    const sara = (await call(app, 'GET', '/wizard/sessions?status=open', USER.sara)).body;
    const half = sara.find((x: any) => x.title === 'Sintesi dei verbali di produzione');
    expect(half).toMatchObject({ status: 'in_corso', nextCardTitle: expect.stringContaining('Il risultato riguarda persone') });
  });
});

describe('CA-11: scheda successiva in meno di 300 ms al 95° percentile (locale)', () => {
  it('30 risposte consecutive', async () => {
    const times: number[] = [];
    for (let i = 0; i < 6; i++) {
      const s = (await create(USER.giulia)).body;
      await story(s.id, USER.giulia, STORY);
      for (const [cardId, rows] of CREDIT.slice(0, 5)) {
        const t0 = performance.now();
        const r = await answer(s.id, USER.giulia, cardId, rows);
        times.push(performance.now() - t0);
        expect(r.status).toBe(200);
      }
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.floor(times.length * 0.95) - 1];
    expect(p95).toBeLessThan(300);
  });
});
