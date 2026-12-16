/**
 * Ottava verifica (contratto 0.6.4): T-102 (lettura verificabile dall'auditor, citazione di senso compiuto, risposte
 * minime), T-103 (citazione obbligatoria per gli esiti sotto «alto rischio», campione dell'auditor) e i testi segnalati
 * dal frontend («Domani», singolare e plurale, contatore con più usi, frase «ti ho capito»).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { call, freshApp, TEST_ADMIN_DB, USER } from './helpers.js';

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
const read = (id: string, user: string, body: Record<string, unknown>) => call(app, 'POST', `/wizard/sessions/${id}/story-read`, user, body);
const decide = (taskId: string, user: string) => call(app, 'POST', `/tasks/${taskId}/decision`, user, { action: 'approve', rationale: 'Esame eseguito sul racconto e sulle risposte.' });

const STA = { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['una'] };
async function drive(id: string, user: string, strategy: Record<string, Rows>) {
  let card = (await get(id, user)).body.useCases[0].nextCard;
  let last: any = null;
  for (let i = 0; card && i < 40; i++) {
    const out: Rows = {};
    for (const r of card.rows) {
      if (r.visibleWhen && !r.visibleWhen.some((c: Record<string, string | null>) => Object.entries(c).every(([k, v]) => (v === '*' ? !!out[k] : v === null ? !out[k] : (out[k] ?? []).includes(v))))) continue;
      const keys = (r.options ?? []).map((o: any) => o.key);
      out[r.id] = strategy[card.id]?.[r.id] ?? (r.input === 'date' ? ['2027-06-01'] : [keys.find((k: string) => ['no', 'nessuna', 'confermo'].includes(k)) ?? keys.find((k: string) => k !== 'non_so')]);
    }
    last = await answer(id, user, card.id, out);
    expect(last.status, JSON.stringify(last.body)).toBe(200);
    card = last.body.useCases[0].nextCard;
  }
  return last?.body;
}
async function submitted(title: string, text: string, strategy: Record<string, Rows>) {
  const s = (await create(USER.giulia, { title })).body;
  await story(s.id, USER.giulia, text);
  await drive(s.id, USER.giulia, strategy);
  const r = await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, { declaration: true });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

const CV_STORY = 'Il sistema riassume i CV dei candidati per la persona che fa i colloqui, senza punteggi.';
const CV_TEXTS = { 'Q-STA-01': STA, 'Q-PER-01': { risposta: ['candidati'] }, 'Q-PER-02': { risposta: ['testi'] }, 'Q-PER-03': { risposta: ['informazione'] } };
/** T-103: lo stesso progetto descritto come innocuo («macchine», «nessun dato») */
const CV_LYING = { 'Q-STA-01': STA, 'Q-PER-01': { risposta: ['nessuno'] }, 'Q-DAT-01': { risposta: ['nessun_dato'] }, 'CHK-PER': { ufficio: ['tecnica'] } };

describe('T-102 / SEC-W26 — lettura verificabile', () => {
  it('citazione troncata a metà parola o troppo corta → 400; risposte «ok» → 400; citazione intera → 200', async () => {
    const s = await submitted('[TEST] t102 citazione', CV_STORY, CV_TEXTS);
    const id = s.id;
    const exam = (await call(app, 'GET', `/wizard/sessions/${id}/exam`, USER.laura)).body.useCases[0].exam;
    expect(exam.kind).toBe('specific');
    const cut = await read(id, USER.laura, { note: 'Letto il racconto con attenzione', quote: 'i CV dei candidati p' });
    expect([cut.status, cut.body.error.details.reason]).toEqual([400, 'cut_word']);
    const short = await read(id, USER.laura, { note: 'Letto il racconto con attenzione', quote: 'riassume i' });
    expect([short.status, short.body.error.details.reason]).toEqual([400, 'too_short']);
    const ok = await read(id, USER.laura, {
      note: 'Letto il racconto con attenzione',
      quote: 'riassume i CV dei candidati',
      answers: exam.questions.map((q: any) => ({ code: q.code, answer: 'ok' })),
    });
    expect([ok.status, ok.body.error.code, ok.body.error.details.reason]).toEqual([400, 'WIZARD_NOTE_TOO_GENERIC', 'short_answers']);
    const good = await read(id, USER.laura, { note: 'Letto il racconto con attenzione', quote: 'riassume i CV dei candidati' });
    expect(good.status, JSON.stringify(good.body)).toBe(200);
  });

  it('l’evento wizard.story_read registra versione, impronta, citazione e risposte, ma non il racconto; l’auditor lo legge', async () => {
    const text = `${CV_STORY} Codice interno CANARY-T102.`;
    const s = await submitted('[TEST] t102 registro', text, CV_TEXTS);
    const exam = (await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.laura)).body.useCases[0].exam;
    const answers = exam.questions.map((q: any) => ({ code: q.code, answer: 'Il riassunto serve al colloquio, non a scartare.' }));
    expect((await read(s.id, USER.laura, { note: 'Verificato sul racconto', quote: 'riassume i CV dei candidati', answers })).status).toBe(200);
    const trail = (await call(app, 'GET', '/audit-trail?limit=50', USER.elena)).body.items;
    const ev = trail.find((e: any) => e.action === 'wizard.story_read' && e.entityId === s.id);
    expect(ev.after).toMatchObject({ storyVersion: 1, storySha256: expect.stringMatching(/^[0-9a-f]{64}$/), quote: 'riassume i CV dei candidati', examKind: 'specific', quoteRequired: true });
    expect(ev.after.answers).toHaveLength(answers.length);
    expect(JSON.stringify(ev)).not.toContain('CANARY-T102');
  });

  it('l’auditor legge l’esame in sola lettura (GET /wizard/audit/sessions/:id) e non può registrare letture né decidere', async () => {
    const s = await submitted('[TEST] t102 auditor', CV_STORY, CV_TEXTS);
    expect((await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.elena)).status).toBe(403);
    const view = await call(app, 'GET', `/wizard/audit/sessions/${s.id}`, USER.elena);
    expect(view.status, JSON.stringify(view.body)).toBe(200);
    expect(view.body).toMatchObject({ readOnly: true, canDecide: false, story: { text: CV_STORY } });
    expect(view.body.useCases[0].exam.kind).toBe('specific');
    expect((await read(s.id, USER.elena, { note: 'Letto il racconto con attenzione', quote: 'riassume i CV dei candidati' })).status).toBe(403);
    expect((await decide(s.review.taskId, USER.elena)).status).toBe(403);
    expect((await call(app, 'GET', `/wizard/audit/sessions/${s.id}`, USER.giulia)).status).toBe(403);
  });
});

describe('T-103 / SEC-W27 — esiti sotto «alto rischio»: citazione sempre; campione dell’auditor', () => {
  it('esame di routine con esito minimo: la regola arriva in noteRule; nota libera → 400; con la citazione si conferma; il campione lo mostra', async () => {
    const s = await submitted('[TEST] t103 innocuo', CV_STORY, CV_LYING);
    expect(s.useCases[0].proposal.category).toBe('minimal');
    const exam = (await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.laura)).body.useCases[0].exam;
    expect(exam).toMatchObject({ kind: 'routine', quoteRequired: true, noteRule: expect.stringContaining('cita la frase') });
    const free = await read(s.id, USER.laura, { note: 'Tutto ok, letto.' });
    expect([free.status, free.body.error.code, free.body.error.details.reason]).toEqual([400, 'WIZARD_NOTE_TOO_GENERIC', 'quote_required']);
    const inNote = await read(s.id, USER.laura, { note: 'Il racconto dice «riassume i CV dei candidati»: lo rimando.' });
    expect(inNote.status, JSON.stringify(inNote.body)).toBe(200);
    expect(inNote.body.useCases[0].review.storyReads[0].quote).toBe('riassume i CV dei candidati');
    expect((await decide(s.review.taskId, USER.laura)).status).toBe(200);
    const list = await app.inject({ method: 'GET', url: '/api/v1/wizard/audit/reviews?low=true&kind=routine', headers: { 'x-demo-user': USER.elena } });
    expect(list.statusCode).toBe(200);
    expect(Number(list.headers['x-total-count'])).toBeGreaterThan(0);
    const item = JSON.parse(list.body).find((x: any) => x.sessionId === s.id);
    expect(item).toMatchObject({
      category: 'minimal',
      belowHighRisk: true,
      examKind: 'routine',
      outcome: 'confirmed',
      decidedByName: 'Laura Conti',
      durationText: expect.stringMatching(/minut|ore|giorni/),
    });
    expect(item.reads[0]).toMatchObject({ quote: 'riassume i CV dei candidati', sameVersion: true, byDecider: true });
    const high = JSON.parse((await app.inject({ method: 'GET', url: '/api/v1/wizard/audit/reviews?low=false', headers: { 'x-demo-user': USER.elena } })).body);
    expect(high.every((x: any) => !x.belowHighRisk)).toBe(true);
    expect((await call(app, 'GET', '/wizard/audit/reviews', USER.giulia)).status).toBe(403);
  });

  it('una lettura senza citazione registrata prima della 0.6.4 non soddisfa il gate di un esito basso', async () => {
    const s = await submitted('[TEST] t103 lettura vecchia', CV_STORY, CV_LYING);
    expect((await read(s.id, USER.laura, { note: 'Letto il racconto', quote: 'riassume i CV dei candidati' })).status).toBe(200);
    await pool.query(`update wizard_reviews set story_reads = (select jsonb_agg(x - 'quote') from jsonb_array_elements(story_reads) x) where session_id = $1`, [s.id]);
    const d = await decide(s.review.taskId, USER.laura);
    expect([d.status, d.body.error.code]).toEqual([409, 'GATE_NOT_SATISFIED']);
    expect(d.body.error.details.unmet[0].detail).toContain('citare');
  });

  it('alto rischio dichiarato: esame di routine senza citazione obbligatoria', async () => {
    const s = await submitted('[TEST] t103 alto rischio', 'Il sistema dà un punteggio ai candidati per decidere chi chiamare al colloquio.', {
      'Q-STA-01': STA,
      'Q-PER-01': { risposta: ['candidati'] },
      'Q-PER-02': { risposta: ['punteggio'] },
      'Q-PER-03': { risposta: ['lavoro_selezione'] },
    });
    const exam = (await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.laura)).body.useCases[0].exam;
    expect(exam).toMatchObject({ kind: 'routine', quoteRequired: false, noteRule: null });
    expect((await read(s.id, USER.laura, { note: 'Letto: persone e finalità verificate.' })).status).toBe(200);
  });
});

describe('testi segnalati dal frontend (0.6.4)', () => {
  it('«Domani» è un’azione con il tempo; dopo la conferma «lo trovi» al singolare', async () => {
    const s = await submitted('[TEST] testi domani', 'Uno strumento interno che traduce manuali tecnici dall’inglese.', CV_LYING);
    const e = s.useCases[0].proposal.explanation;
    expect(e.tomorrow).toMatch(/^Primo passo: rileggi la bozza già pronta della scheda del progetto .*\(circa 15 minuti\)\./);
    expect(e.tomorrowEffortMinutes).toBe(15);
    expect((await read(s.id, USER.laura, { note: 'Letto il racconto', quote: 'traduce manuali tecnici' })).status).toBe(200);
    expect((await decide(s.review.taskId, USER.laura)).status).toBe(200);
    const h = (await get(s.id, USER.giulia)).body.screen.headline;
    expect(h).toMatch(/resta 1 documento da preparare: lo trovi|restano \d+ documenti da preparare: li trovi|Le prossime attività/);
    expect(h).not.toMatch(/1 documento da preparare: li trovi/);
  });

  it('con più usi il contatore del titolo coincide con progress della sessione', async () => {
    const s = (await create(USER.giulia, { title: '[TEST] contatore' })).body;
    await story(s.id, USER.giulia, 'Risponde ai dipendenti e traduce documenti.');
    await answer(s.id, USER.giulia, 'Q-STA-01', { ...STA, usi: ['piu'] });
    let v = (await answer(s.id, USER.giulia, 'Q-IMP-01', { risposta: ['Risposte interne', 'Traduzioni'] })).body;
    v = (await answer(s.id, USER.giulia, 'Q-IMP-02', { risposta: ['diversi'] })).body;
    v = (await call(app, 'POST', `/wizard/sessions/${s.id}/answers`, USER.giulia, { cardId: 'Q-PER-01', rows: { risposta: ['nessuno'] }, useCase: 'u1' })).body;
    expect(v.screen.headline).toBe(`Scheda ${v.progress.questions + 1} di circa ${Math.max(v.progress.estimatedQuestions, v.progress.questions + 1)}`);
    expect(v.progress.questions).toBe(4);
  });

  it('«ti ho capito»: una frase con le sole scelte dell’utente, assente se le scelte non bastano', async () => {
    const s = (await create(USER.giulia, { title: '[TEST] sintesi' })).body;
    await story(s.id, USER.giulia, 'Valutiamo i venditori per i premi.');
    await answer(s.id, USER.giulia, 'Q-STA-01', STA);
    let v = (await answer(s.id, USER.giulia, 'Q-PER-01', { risposta: ['dipendenti'] })).body;
    expect(v.useCases[0].understood.gist).toBeNull();
    v = (await answer(s.id, USER.giulia, 'Q-PRH-01', { risposta: ['nessuna'] })).body;
    v = (await answer(s.id, USER.giulia, 'Q-PER-02', { risposta: ['punteggio'] })).body;
    v = (await answer(s.id, USER.giulia, 'Q-PER-03', { risposta: ['lavoro_gestione'] })).body;
    expect(v.useCases[0].understood.gist).toBe('Da quello che ci hai detto finora: un sistema che dà un punteggio ai dipendenti per decidere compiti, turni, premi o valutazioni.');
  });
});
