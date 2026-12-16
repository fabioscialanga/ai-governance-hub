/**
 * Prova del prodotto (revisione/09-prova-del-prodotto.md, «terza aggiunta»): regole 0.3.2, banca 0.3.2 e contratto
 * 0.6.3. Un caso per ciascun punto R4-01…R4-10, con P07, P08 e P10b come regressioni.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { call, freshApp, USER } from './helpers.js';
import { currentBank } from '../src/wizard/bank.js';
import { replay, type CardAnswer, type ReplayState } from '../src/wizard/engine.js';
import { propose } from '../src/wizard/rules/evaluate.js';
import { wizardCatalog } from '../src/wizard/rules/catalog.js';
import { understood } from '../src/wizard/view.js';
import { toWhom } from '../src/domain/vocabulary.js';

const bank = currentBank();
const cat = wizardCatalog();
type Rows = Record<string, string[]>;
type Strategy = Record<string, Rows>;

/** Compila le schede nell'ordine del motore: la strategia dà le risposte, il resto «no» / «nessuna» / la prima voce. */
function drive(strategy: Strategy, tenant: Record<string, unknown> = {}) {
  const answers = new Map<string, CardAnswer>();
  let r = replay(bank, tenant, answers);
  for (let turn = 1; r.state.pending && turn < 40; turn++) {
    const { card, rows } = r.state.pending;
    const given = strategy[card.id];
    const out: Rows = {};
    for (const p of rows) {
      if (p.visibleWhen && !p.visibleWhen.some((c) => Object.entries(c).every(([k, v]) => (v === '*' ? !!out[k] : v === null ? !out[k] : (out[k] ?? []).includes(v))))) continue;
      const keys = p.row.options.map((o) => o.key);
      out[p.row.id] =
        given?.[p.row.id] ??
        (p.row.input === 'date' ? ['2027-06-01'] : [keys.find((k) => ['no', 'nessuna', 'confermo'].includes(k)) ?? keys.find((k) => k !== 'non_so')!]);
    }
    answers.set(card.id, { cardId: card.id, rows: out, turn });
    r = replay(bank, tenant, answers);
  }
  return { r, F: r.run.F(), p: propose(r.run.F(), cat, '2026-12-01', 'guidata'), asked: r.state.asked };
}

const STA = { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['una'] };

describe('R4-01 / P08 — riconoscimento dal volto: niente eccezione dell’art. 6(3)', () => {
  const P08: Strategy = {
    'Q-STA-01': STA,
    'Q-PER-01': { risposta: ['clienti'] },
    'Q-PER-02': { risposta: ['riconosce'] },
    'Q-PER-03': { risposta: ['commerciale'] },
    'Q-DAT-01': { risposta: ['immagini'] },
    'Q-63-01': { risposta: ['a'] },
  };
  it('alto rischio 1a, Q-63-01 non chiesta, categorie particolari e DPIA dovuta', () => {
    const { p, F, asked } = drive(P08);
    expect(asked).not.toContain('Q-63-01');
    expect(p.proposedCategory).toBe('high_risk');
    expect(p.points).toContain('1a');
    expect(F['system.biometricInputs']).toBe(true);
    expect(F['system.specialCategories']).toBe(true);
    expect(F['system.dpiaScreeningHighRisk']).toBe(true);
  });
  it('ogni esito «sensibile ma non ad alto rischio» va all’esame con il motivo e la domanda sull’eccezione', () => {
    const { p } = drive({
      'Q-STA-01': STA,
      'Q-PER-01': { risposta: ['candidati'] },
      'Q-PER-02': { risposta: ['proposta'] },
      'Q-PER-03': { risposta: ['lavoro_selezione'] },
      'Q-63-01': { risposta: ['a'] },
      'Q-PRF-01': { risposta: ['no'] },
    });
    if (p.proposedCategory === 'annex_iii_not_high_risk') {
      expect(p.examRequired?.code).toBe('G.exception_6_3');
      expect(p.exam.questions.map((q) => q.code)).toContain('E.q.exception_6_3');
    } else {
      expect(p.proposedCategory).toBe('high_risk');
    }
  });
  it('Q-63-01 è scritta per chi non conosce l’art. 6(3)', () => {
    const c = bank.cardById.get('Q-63-01')!;
    expect(c.title).toContain('prepara soltanto il lavoro di chi decide');
    expect(JSON.stringify(c)).not.toMatch(/compito procedurale limitato/);
  });
});

describe('R4-02 / P10b — testi su persone in contesti delicati', () => {
  it('candidati e «scrive o risponde»: Q-PER-03 si chiede; se resta informazione, esame obbligatorio con la domanda sui CV', () => {
    const { p, asked } = drive({
      'Q-STA-01': STA,
      'Q-PER-01': { risposta: ['candidati'] },
      'Q-PER-02': { risposta: ['testi'] },
      'Q-PER-03': { risposta: ['informazione'] },
    });
    expect(asked).toContain('Q-PER-03');
    expect(p.examRequired?.code).toBe('G.texts_on_sensitive');
    expect(p.exam.questions.map((q) => q.code)).toContain('E.q.texts_on_sensitive');
    expect(p.fastTrack).toBe('no');
  });
  it('con «selezione del personale» il riassunto dei CV è 4a', () => {
    const { p } = drive({
      'Q-STA-01': STA,
      'Q-PER-01': { risposta: ['candidati'] },
      'Q-PER-02': { risposta: ['testi'] },
      'Q-PER-03': { risposta: ['lavoro_selezione'] },
    });
    expect(['high_risk', 'annex_iii_not_high_risk', 'da_determinare']).toContain(p.proposedCategory);
    expect(p.points).toContain('4a');
  });
  it('per i clienti un testo resta neutro (nessun cancello)', () => {
    const { p } = drive({ 'Q-STA-01': STA, 'Q-PER-01': { risposta: ['clienti'] }, 'Q-PER-02': { risposta: ['testi'] }, 'Q-PER-03': { risposta: ['informazione'] } });
    expect(p.examRequired).toBeNull();
  });
});

describe('R4-04 — «da chiarire» solo pertinente', () => {
  it('un progetto interno senza persone né dati non mostra aree «non lo sai» né domande per il fornitore', () => {
    const { r } = drive({ 'Q-STA-01': STA, 'Q-PER-01': { risposta: ['nessuno'] }, 'Q-DAT-01': { risposta: ['nessun_dato'] }, 'Q-ROL-01': { chi: ['noi'], uso: ['solo_noi'] } });
    const u = understood(bank, (r.state as ReplayState).facts, new Set(), { complete: true });
    const items = u.groups.flatMap((g) => g.items);
    expect(items.filter((i) => i.origin !== 'answer' && /non lo sai/.test(String(i.originText)))).toEqual([]);
    expect(u.toClarify.items.map((t) => t.key)).not.toContain("usecase.vendorTrainsOnTenantData");
    expect(u.toClarify.items.map((t) => t.key)).not.toContain("system.thirdCountryTransfer");
  });
});

describe('R4-07 — preposizioni', () => {
  it('«a» davanti a vocale diventa «ad»; i ruoli prendono l’articolo', () => {
    expect(toWhom('Acquisti')).toBe('ad Acquisti');
    expect(toWhom('Compliance')).toBe('a Compliance');
    expect(toWhom('l’IT')).toBe('all’IT');
  });
});

describe('R4-09 — Q-PRH-00: una sola conferma quando non ci sono persone né dati', () => {
  it('nessuna persona e nessun dato: Q-PRH-00 al posto della lista dei divieti', () => {
    const { asked, F } = drive({ 'Q-STA-01': STA, 'Q-PER-01': { risposta: ['nessuno'] }, 'Q-DAT-01': { risposta: ['nessun_dato'] } });
    expect(asked).toContain('Q-PRH-00');
    expect(asked).not.toContain('Q-PRH-01');
    expect(F['usecase.art5.a']).toBe(false);
  });
  it('«ho un dubbio» apre la lista dei divieti', () => {
    const { asked } = drive({ 'Q-STA-01': STA, 'Q-PER-01': { risposta: ['nessuno'] }, 'Q-DAT-01': { risposta: ['nessun_dato'] }, 'Q-PRH-00': { risposta: ['dubbio'] } });
    expect(asked).toContain('Q-PRH-02');
  });
});

describe('R4-10 / P07 — fuori tema e uso vietato', () => {
  it('P07: punteggio sociale → stop; le domande d’esame riguardano l’art. 5, non il punto 5a', () => {
    const { p } = drive({
      'Q-STA-01': STA,
      'Q-PER-01': { risposta: ['richiedenti'] },
      'Q-PRH-01': { risposta: ['c'] },
    });
    expect(p.proposedCategory).toBe('prohibited');
    expect(p.exam.questions.map((q) => q.code)).toEqual(['E.q.art5_check', 'E.q.art5_exception']);
    expect(p.exam.motives[0].code).toBe('E.motive.prohibited');
  });
  it('non AI: il percorso rapido non elenca motivi estranei', () => {
    const { p } = drive({ 'Q-STA-01': { stato: ['idea'], data: ['non_so'], come: ['regole'], usi: ['una'] } });
    expect(p.proposedCategory).toBe('out_of_scope');
    expect(p.fastTrackReasons.map((x) => x.code)).toEqual(['F.no.not_ai']);
  });
});

// ------------------------------------------------------------------ contratto 0.6.3 (API)

let app: FastifyInstance;
beforeAll(async () => {
  app = await freshApp();
});
afterAll(async () => {
  await app?.close();
});
const create = (user: string, body: Record<string, unknown> = {}) => call(app, 'POST', '/wizard/sessions', user, body);
const story = (id: string, user: string, text: string) => call(app, 'PUT', `/wizard/sessions/${id}/story`, user, { text });
const answer = (id: string, user: string, cardId: string, rows: Rows) => call(app, 'POST', `/wizard/sessions/${id}/answers`, user, { cardId, rows });
const get = (id: string, user: string) => call(app, 'GET', `/wizard/sessions/${id}`, user);

/** Compila via API nell'ordine del server, con la stessa strategia del motore. */
async function apiDrive(id: string, user: string, strategy: Strategy) {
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

const CREDIT_CLIENTS: Strategy = {
  'Q-STA-01': STA,
  'Q-PER-01': { risposta: ['clienti'] },
  'Q-PER-02': { risposta: ['punteggio'] },
  'Q-PER-03': { risposta: ['commerciale'] },
  'Q-DAT-01': { risposta: ['nomi'] },
};
const STORY = 'Diamo un punteggio ai clienti per scegliere a chi proporre un buono sconto nel negozio online.';

describe('R4-05 — esame di routine o specifico; nota di lettura; che cosa cambia confermando', () => {
  it('esame specifico: motivi e domande guida; nota generica 400, citazione o risposte alle domande 200', async () => {
    const s = (await create(USER.giulia, { title: '[TEST] r4 esame' })).body;
    await story(s.id, USER.giulia, STORY);
    await apiDrive(s.id, USER.giulia, CREDIT_CLIENTS);
    const sub = await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, { declaration: true });
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    const exam = (await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.laura)).body.useCases[0].exam;
    // 0.6.4 (T-103): esito sotto «alto rischio» → la citazione è obbligatoria anche con le risposte alle domande guida
    expect(exam).toMatchObject({ kind: 'specific', quoteRequired: true, noteRule: expect.stringContaining('cita la frase') });
    expect(exam.reasons[0].code).toBe('G.people');
    expect(exam.questions.length).toBeGreaterThan(0);
    expect(exam.confirmEffect).toMatch(/^Confermando, l’impiego diventa «/);
    const url = `/wizard/sessions/${s.id}/story-read`;
    const generic = await call(app, 'POST', url, USER.laura, { note: 'Letto: persone e finalità verificate.' });
    expect([generic.status, generic.body.error.code]).toEqual([400, 'WIZARD_NOTE_TOO_GENERIC']);
    expect(generic.body.error.details.missingQuestions.length).toBe(exam.questions.length);
    const badQuote = await call(app, 'POST', url, USER.laura, { note: 'Il racconto conferma lo scopo commerciale.', quote: 'frase che non esiste nel racconto' });
    expect(badQuote.status).toBe(400);
    const answers = exam.questions.map((q: any) => ({ code: q.code, answer: 'No: il punteggio serve solo alle offerte.' }));
    const noQuote = await call(app, 'POST', url, USER.laura, { note: 'Verificate le domande guida sul caso.', answers });
    expect([noQuote.status, noQuote.body.error.code, noQuote.body.error.details.reason]).toEqual([400, 'WIZARD_NOTE_TOO_GENERIC', 'quote_required']);
    const ok = await call(app, 'POST', url, USER.laura, { note: 'Verificate le domande guida sul caso.', answers, quote: 'scegliere a chi proporre un buono sconto' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.useCases[0].review.storyReads[0].answers).toHaveLength(answers.length);
    const quoted = await call(app, 'POST', url, USER.fserra, { note: 'Lo scopo è commerciale.', quote: 'scegliere a chi proporre un buono sconto' });
    expect(quoted.status, JSON.stringify(quoted.body)).toBe(200);
  });

  it('esame di routine (alto rischio dichiarato): basta la nota di lettura', async () => {
    const s = (await create(USER.giulia, { title: '[TEST] r4 routine' })).body;
    await story(s.id, USER.giulia, 'Il sistema dà un punteggio ai clienti che chiedono un prestito per decidere a chi concederlo.');
    await apiDrive(s.id, USER.giulia, { ...CREDIT_CLIENTS, 'Q-PER-03': { risposta: ['credito'] } });
    expect((await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, { declaration: true })).status).toBe(200);
    const exam = (await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.laura)).body.useCases[0].exam;
    expect(exam).toMatchObject({ kind: 'routine', noteRule: null });
    expect((await call(app, 'POST', `/wizard/sessions/${s.id}/story-read`, USER.laura, { note: 'Letto: persone e finalità verificate.' })).status).toBe(200);
  });
});

describe('R4-06 — spiegazione con le parole dell’utente e «Domani»', () => {
  it('perché con le scelte fatte; una riga «Domani» con la data; che cosa cambierebbe solo se cambia l’esito', async () => {
    const s = (await create(USER.giulia, { title: '[TEST] r4 spiegazione' })).body;
    await story(s.id, USER.giulia, STORY);
    const v = await apiDrive(s.id, USER.giulia, CREDIT_CLIENTS);
    const e = v.useCases[0].proposal.explanation;
    expect(e.why[0]).toMatch(/^Hai indicato che il risultato riguarda: clienti/);
    expect(e.tomorrow).toMatch(/^Primo passo: /);
    expect(e.tomorrowDueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Array.isArray(e.whatWouldChange)).toBe(true);
  });
});

describe('R4-08 — stima e contatore per domande', () => {
  it('il contatore conta le schede; la stima della sessione cresce quando si divide in più usi', async () => {
    const s = (await create(USER.giulia, { title: '[TEST] r4 stima' })).body;
    await story(s.id, USER.giulia, STORY);
    let v = (await answer(s.id, USER.giulia, 'Q-STA-01', STA)).body;
    expect(v.useCases[0].progress.questions).toBe(1);
    expect(v.screen.headline).toBe(`Scheda 2 di circa ${Math.max(v.useCases[0].progress.estimatedQuestions, 2)}`);
    const one = v.progress.estimatedQuestions;
    const m = (await create(USER.giulia, { title: '[TEST] r4 due usi' })).body;
    await story(m.id, USER.giulia, 'Risponde ai dipendenti e traduce documenti.');
    await answer(m.id, USER.giulia, 'Q-STA-01', { ...STA, usi: ['piu'] });
    await answer(m.id, USER.giulia, 'Q-IMP-01', { risposta: ['Risposte interne', 'Traduzioni'] });
    // banca 0.3.3: la divisione avviene solo con la conferma «lavori diversi»
    v = (await answer(m.id, USER.giulia, 'Q-IMP-02', { risposta: ['diversi'] })).body;
    expect(v.progress.useCases).toBe(2);
    expect(v.progress.estimatedQuestions).toBeGreaterThan(one);
    const list = (await call(app, 'GET', '/wizard/sessions?status=open', USER.giulia)).body.find((x: any) => x.id === m.id);
    expect(list, JSON.stringify(list)).toMatchObject({ questions: 3, questionsRemaining: v.progress.estimatedQuestions - 3 });
  });
  it('il titolo del racconto annuncia domande, non risposte', async () => {
    const s = (await create(USER.giulia)).body;
    expect(s.screen.headline).toMatch(/Poi ti faremo circa \d+ domande brevi/);
  });
});
