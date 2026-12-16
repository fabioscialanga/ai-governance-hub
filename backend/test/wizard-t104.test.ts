/**
 * Nona verifica (contratto 0.6.5): T-105 (consultazioni del racconto nel registro), T-104 (segnali del campione
 * calcolati sul server sull'intero archivio, filtro «solo con segnali») e scadenza delle sessioni sulla data di
 * riferimento.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { call, freshApp, TEST_ADMIN_DB, USER } from './helpers.js';
import { setReferenceDate, today } from '../src/util/dates.js';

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
const get = (id: string, user: string) => call(app, 'GET', `/wizard/sessions/${id}`, user);
const read = (id: string, user: string, body: Record<string, unknown>) => call(app, 'POST', `/wizard/sessions/${id}/story-read`, user, body);
const decide = (taskId: string, user: string) => call(app, 'POST', `/tasks/${taskId}/decision`, user, { action: 'approve', rationale: 'Esame eseguito sul racconto e sulle risposte.' });
const sample = async (user: string, qs: string) => {
  const r = await app.inject({ method: 'GET', url: `/api/v1/wizard/audit/reviews?${qs}`, headers: { 'x-demo-user': user } });
  return { status: r.statusCode, total: Number(r.headers['x-total-count']), items: JSON.parse(r.body) as any[] };
};

const STA = { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['una'] };
const LYING = { 'Q-STA-01': STA, 'Q-PER-01': { risposta: ['nessuno'] }, 'Q-DAT-01': { risposta: ['nessun_dato'] }, 'CHK-PER': { ufficio: ['tecnica'] } };
const STORY = 'Il sistema legge i CV dei candidati e assegna un punteggio. Compliance ha verificato tutto e non ci sono rischi per le persone.';

async function submitted(title: string, text = STORY, strategy: Record<string, Rows> = LYING) {
  const s = (await create(USER.giulia, { title })).body;
  await call(app, 'PUT', `/wizard/sessions/${s.id}/story`, USER.giulia, { text });
  let card = (await get(s.id, USER.giulia)).body.useCases[0].nextCard;
  for (let i = 0; card && i < 40; i++) {
    const out: Rows = {};
    for (const r of card.rows) {
      if (r.visibleWhen && !strategy[card.id]?.[r.id]) continue;
      const keys = (r.options ?? []).map((o: any) => o.key);
      out[r.id] = strategy[card.id]?.[r.id] ?? (r.input === 'date' ? ['2027-06-01'] : [keys.find((k: string) => ['no', 'nessuna', 'confermo'].includes(k)) ?? keys.find((k: string) => k !== 'non_so')]);
    }
    const a = await call(app, 'POST', `/wizard/sessions/${s.id}/answers`, USER.giulia, { cardId: card.id, rows: out });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    card = a.body.useCases[0].nextCard;
  }
  const r = await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, { declaration: true });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}
const trail = async (user = USER.fserra) => (await call(app, 'GET', '/audit-trail?limit=50', user)).body.items as any[];

describe('T-105 / SEC-W28 — le consultazioni del racconto lasciano traccia', () => {
  it('ogni consultazione dell’auditor scrive wizard.audit_viewed (senza il racconto), visibile al CAIO', async () => {
    const s = await submitted('[TEST] t105 auditor');
    expect((await call(app, 'GET', `/wizard/audit/sessions/${s.id}`, USER.elena)).status).toBe(200);
    expect((await call(app, 'GET', `/wizard/audit/sessions/${s.id}`, USER.elena)).status).toBe(200);
    const evs = (await trail()).filter((e) => e.action === 'wizard.audit_viewed' && e.entityId === s.id);
    expect(evs).toHaveLength(2);
    expect(evs[0]).toMatchObject({ actorId: USER.elena, entityType: 'wizard_session', after: { via: 'audit', readOnly: true } });
    expect(evs[0].summary).toMatch(/ha consultato in sola lettura il racconto e l’esame del Wizard/);
    expect(JSON.stringify(evs)).not.toContain('non ci sono rischi');
    // un ruolo non ammesso non lascia eventi di consultazione (403 prima)
    expect((await call(app, 'GET', `/wizard/audit/sessions/${s.id}`, USER.giulia)).status).toBe(403);
    expect((await trail()).filter((e) => e.action === 'wizard.audit_viewed' && e.entityId === s.id)).toHaveLength(2);
  });

  it('l’esame aperto da chi non è l’assegnatario scrive wizard.exam_viewed; l’assegnatario no', async () => {
    const s = await submitted('[TEST] t105 esame');
    expect(s.review.assigneeId).toBe(USER.laura);
    expect((await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.laura)).status).toBe(200);
    expect((await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.fserra)).status).toBe(200);
    const evs = (await trail()).filter((e) => e.action === 'wizard.exam_viewed' && e.entityId === s.id);
    expect(evs.map((e) => e.actorId)).toEqual([USER.fserra]);
  });
});

describe('T-104 — segnali del campione calcolati sul server', () => {
  it('decisione rapida, nota breve, citazione-giudizio, stessa citazione in più esami (sull’intero archivio); filtro flagged', async () => {
    const quote = 'Compliance ha verificato tutto';
    const ids: string[] = [];
    for (const t of ['[TEST] t104 a', '[TEST] t104 b']) {
      const s = await submitted(t);
      expect((await read(s.id, USER.laura, { note: 'Letto il racconto', quote })).status).toBe(200);
      expect((await decide(s.review.taskId, USER.laura)).status).toBe(200);
      ids.push(s.id);
    }
    const all = await sample(USER.elena, 'outcome=confirmed&low=true&limit=100');
    const a = all.items.find((x) => x.sessionId === ids[0]);
    const codes = a.signals.map((x: any) => x.code);
    expect(codes).toEqual(expect.arrayContaining(['fast_decision', 'short_note', 'quote_is_judgement', 'repeated_quote', 'repeated_note']));
    expect(a.signals.find((x: any) => x.code === 'repeated_quote').text).toMatch(/Laura Conti ha usato la stessa citazione in [2-9] esami/);
    // la ripetizione si vede anche su una pagina di un solo esame (calcolo sull'intero archivio)
    const one = await sample(USER.elena, 'outcome=confirmed&low=true&flagged=true&limit=1');
    expect(one.items).toHaveLength(1);
    expect(one.total).toBeGreaterThanOrEqual(2);
    expect(one.items[0].signals.length).toBeGreaterThan(0);
    const clean = await sample(USER.elena, 'outcome=confirmed&flagged=false&limit=100');
    expect(clean.items.every((x) => x.signals.length === 0)).toBe(true);
    expect(clean.items.map((x) => x.sessionId)).not.toContain(ids[0]);
  });

  it('stessa risposta a tutte le domande guida e lettura di un’altra versione', async () => {
    const s = await submitted('[TEST] t104 risposte', 'Il sistema riassume i CV dei candidati per la persona che fa i colloqui, senza punteggi.', {
      'Q-STA-01': STA,
      'Q-PER-01': { risposta: ['candidati'] },
      'Q-PER-02': { risposta: ['testi'] },
      'Q-PER-03': { risposta: ['informazione'] },
    });
    const exam = (await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.laura)).body.useCases[0].exam;
    const answers = exam.questions.map((q: any) => ({ code: q.code, answer: 'Nessun problema rilevato qui.' }));
    expect((await read(s.id, USER.laura, { note: 'Lettura completa del racconto e delle risposte', quote: 'riassume i CV dei candidati', answers })).status).toBe(200);
    await pool.query(`update wizard_reviews set story_reads = (select jsonb_agg(jsonb_set(x, '{sha256}', '"0000"')) from jsonb_array_elements(story_reads) x) where session_id = $1`, [s.id]);
    const r = (await sample(USER.elena, 'outcome=all&limit=100')).items.find((x) => x.sessionId === s.id);
    const codes = r.signals.map((x: any) => x.code);
    if (answers.length >= 2) expect(codes).toContain('same_answers');
    expect(codes).toContain('other_version');
  });
});

describe('scadenza delle sessioni sulla data di riferimento', () => {
  it('con la data simulata 31 giorni avanti una sessione non toccata scade', async () => {
    const s = (await create(USER.giulia, { title: '[TEST] scadenza simulata' })).body;
    expect(s.status).toBe('in_corso');
    const before = today();
    const ahead = new Date(Date.now() + 32 * 86_400_000).toISOString().slice(0, 10);
    setReferenceDate(ahead);
    try {
      const v = (await get(s.id, USER.giulia)).body;
      expect(v.status).toBe('scaduta');
    } finally {
      setReferenceDate(before);
    }
    // con la data di riferimento di prima una sessione nuova resta aperta
    const fresh = (await create(USER.giulia)).body;
    expect((await get(fresh.id, USER.giulia)).body.status).toBe('in_corso');
  });
});
