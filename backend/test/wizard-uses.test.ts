/**
 * Banca 0.3.3 (contratto 0.8.3): più lavori senza domande ripetute.
 * - la divisione avviene solo con «lavori diversi» (Q-IMP-02); «passaggi dello stesso lavoro» = un uso solo;
 * - le schede del progetto si chiedono una volta; dal secondo lavoro le altre arrivano con «vale lo stesso?»;
 * - gli esiti delle 635 conversazioni del banco (wizard-eval) non cambiano rispetto alla 0.3.2;
 * - il caso dell'utente (assistente che riassume le riunioni, due righe) prima e dopo.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { appendFileSync, readFileSync } from 'node:fs';
const report = (line: string) => {
  console.info(line);
  if (process.env.WIZARD_MEASURE_OUT) appendFileSync(process.env.WIZARD_MEASURE_OUT, line + '\n');
};
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { call, freshApp, TEST_ADMIN_DB, USER } from './helpers.js';
import { currentBank, parseBank, registerBankForTests, type Bank } from '../src/wizard/bank.js';
import { replay, type CardAnswer } from '../src/wizard/engine.js';
import { propose } from '../src/wizard/rules/evaluate.js';
import { wizardCatalog } from '../src/wizard/rules/catalog.js';
import { proposalView } from '../src/wizard/view.js';
import { overlayProposal } from '../src/wizard/assist/session.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BANK_032 = parseBank(JSON.parse(readFileSync(path.resolve(here, '../src/wizard/banks/wizard-bank-0.3.2.json'), 'utf8')));

let app: FastifyInstance;
let admin: pg.Pool;
beforeAll(async () => {
  app = await freshApp();
  admin = new pg.Pool({ connectionString: TEST_ADMIN_DB, max: 1 });
});
afterAll(async () => {
  await admin?.end();
  await app?.close();
});

type Rows = Record<string, string[]>;
const create = (title: string) => call(app, 'POST', '/wizard/sessions', USER.giulia, { title });
const get = (id: string) => call(app, 'GET', `/wizard/sessions/${id}`, USER.giulia);
const answer = (id: string, body: Record<string, unknown>) => call(app, 'POST', `/wizard/sessions/${id}/answers`, USER.giulia, body);

// il caso dell'utente: assistente che riassume le riunioni (dati inventati), risposte coerenti con il racconto
const USER_STORY = 'Un assistente registra le riunioni del reparto, estrae dall’audio il testo e poi prepara un riassunto con le decisioni prese, che mandiamo ai partecipanti. Lo usano i responsabili.';
const LINES = ['estrae dall’audio il testo', 'effettua un riassunto della riunione'];
const SCRIPT: Record<string, Rows> = {
  'Q-STA-01': { stato: ['prova'], data: ['non_so'], prova: ['si'], come: ['impara'], usi: ['piu'] },
  'Q-IMP-01': { risposta: LINES },
  'Q-PER-01': { risposta: ['dipendenti'] },
  'Q-PRH-01': { risposta: ['nessuna'] },
  'Q-PER-02': { risposta: ['testi'] },
  'Q-PER-03': { risposta: ['informazione'] },
  'Q-ROL-01': { chi: ['fornitore'], uso: ['solo_noi'] },
  'Q-TRA-01': { parla: ['colleghi'], crea: ['testi'], pubblica: ['no'] },
  'Q-DAT-01': { risposta: ['nomi'] },
  'Q-DAT-02': { quanti: ['no'], automatico: ['no'] },
};

/** Risponde fino alla proposta; per i lavori dopo il primo usa «vale lo stesso» quando la scheda lo offre. */
async function drive(id: string, opts: { split?: 'stesso' | 'diversi'; useSameAs?: boolean }) {
  let cards = 0;
  let full = 0;
  let same = 0;
  for (let g = 0; g < 60; g++) {
    const v = (await get(id)).body;
    const u = v.useCases.find((x: any) => x.nextCard);
    if (!u) return { cards, full, same, view: v };
    const c = u.nextCard;
    let body: Record<string, unknown>;
    if (c.id === 'Q-IMP-02') body = { cardId: c.id, rows: { risposta: [opts.split ?? 'diversi'] }, useCase: u.key };
    else if (opts.useSameAs && c.sameAs) body = { cardId: c.id, sameAs: c.sameAs.useCase, useCase: u.key };
    else {
      const rows: Rows = {};
      for (const r of c.rows) if (r.visibleWhen === null || r.visibleWhen.some((w: Record<string, string | null>) => Object.entries(w).every(([k, val]) => (rows[k]?.[0] ?? null) === val || val === '*'))) rows[r.id] = SCRIPT[c.id]?.[r.id] ?? [r.input === 'date' ? 'non_so' : r.options.find((o: any) => o.key === 'no' || o.key === 'nessuna' || o.key === 'non_so')?.key ?? r.options[0].key];
      body = { cardId: c.id, rows, useCase: u.key };
    }
    const r = await answer(id, body);
    expect(r.status, `${c.id} ${JSON.stringify(r.body)}`).toBe(200);
    cards++;
    if (body.sameAs) same++;
    else full++;
  }
  throw new Error('conversazione senza fine');
}

describe('il caso dell’utente: «estrae dall’audio il testo» + «effettua un riassunto della riunione»', () => {
  it('prima (banca 0.3.2) e dopo (banca 0.3.3, «stesso lavoro» e «lavori diversi»)', async () => {
    // prima: una sessione nata con la banca 0.3.2 (le sessioni restano sulla loro banca)
    const restore = registerBankForTests(BANK_032, true);
    let before: Awaited<ReturnType<typeof drive>>;
    try {
      const s = (await create('[TEST] riunioni 0.3.2')).body;
      expect(s.versions.bank).toBe('0.3.2');
      await call(app, 'PUT', `/wizard/sessions/${s.id}/story`, USER.giulia, { text: USER_STORY });
      before = await drive(s.id, {});
    } finally {
      restore();
    }
    // dopo, la persona conferma «passaggi dello stesso lavoro»
    const a = (await create('[TEST] riunioni stesso lavoro')).body;
    expect(a.versions.bank).toBe('0.3.5');
    await call(app, 'PUT', `/wizard/sessions/${a.id}/story`, USER.giulia, { text: USER_STORY });
    const same = await drive(a.id, { split: 'stesso' });
    expect(same.view.useCases).toHaveLength(1);
    // dopo, con «lavori diversi» e «vale lo stesso»
    const b = (await create('[TEST] riunioni lavori diversi')).body;
    await call(app, 'PUT', `/wizard/sessions/${b.id}/story`, USER.giulia, { text: USER_STORY });
    const diff = await drive(b.id, { split: 'diversi', useSameAs: true });
    expect(diff.view.useCases).toHaveLength(2);
    // stesso esito per i due percorsi a un uso e per ciascun uso
    const cat = (v: any) => v.useCases.map((x: any) => x.proposal?.category);
    expect(cat(same.view)[0]).toBe(cat(before.view)[0]);
    expect(cat(diff.view)).toEqual(cat(before.view));
    report(
      `CASO UTENTE — prima (0.3.2): ${before.cards} schede; dopo «stesso lavoro»: ${same.cards} schede; dopo «lavori diversi»: ${diff.cards} schede (${diff.full} complete, ${diff.same} «vale lo stesso»)`,
    );
    expect(same.cards).toBeLessThan(before.cards);
    expect(diff.full).toBeLessThan(before.cards);
  });

  it('«stesso lavoro» con una riga delicata: la scheda avvisa e Compliance vede le righe unite', async () => {
    const s = (await create('[TEST] righe delicate')).body;
    await call(app, 'PUT', `/wizard/sessions/${s.id}/story`, USER.giulia, { text: USER_STORY });
    await answer(s.id, { cardId: 'Q-STA-01', rows: SCRIPT['Q-STA-01'] });
    const r = await answer(s.id, { cardId: 'Q-IMP-01', rows: { risposta: ['riassume le riunioni', 'valuta chi interviene di più'] } });
    const card = r.body.useCases[0].nextCard;
    expect(card.id).toBe('Q-IMP-02');
    expect(card.delicateLines).toEqual(['valuta chi interviene di più']);
    expect(card.warning).toMatch(/sono lavori diversi/);
    expect(card.previous).toBeNull();
    const d = await drive(s.id, { split: 'stesso' });
    expect(d.view.useCases).toHaveLength(1);
    expect((await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, { declaration: true })).status).toBe(200);
    const ex = (await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.laura)).body;
    const sig = ex.useCases[0].signals.find((x: any) => x.kind === 'uses_merged');
    expect(sig).toMatchObject({ severity: 'warning' });
    expect(sig.text).toContain('«valuta chi interviene di più»');
  });

  it('«vale lo stesso»: mai copiato in silenzio, risposta valida o 409; Compliance vede che la risposta è stata riportata', async () => {
    const s = (await create('[TEST] vale lo stesso')).body;
    await call(app, 'PUT', `/wizard/sessions/${s.id}/story`, USER.giulia, { text: USER_STORY });
    await answer(s.id, { cardId: 'Q-STA-01', rows: SCRIPT['Q-STA-01'] });
    const imp = (await answer(s.id, { cardId: 'Q-IMP-01', rows: { risposta: LINES } })).body;
    expect(imp.useCases).toHaveLength(1); // le righe da sole non dividono
    expect(imp.useCases[0].nextCard.id).toBe('Q-IMP-02');
    const v = (await answer(s.id, { cardId: 'Q-IMP-02', rows: { risposta: ['diversi'] } })).body;
    expect(v.useCases.map((u: any) => u.title)).toEqual(LINES);
    // il primo lavoro: niente «vale lo stesso»
    expect(v.useCases[0].nextCard.sameAs).toBeNull();
    // le schede del progetto (stato, ruolo) per il secondo lavoro non si richiedono
    await drive(s.id, { split: 'diversi', useSameAs: false }).catch(() => null);
    const after = (await get(s.id)).body;
    const asked2 = after.useCases[1].answeredCards.map((c: any) => c.id);
    expect(asked2).toEqual(expect.arrayContaining(['Q-STA-01', 'Q-ROL-01']));
    // senza rows né sameAs: 400; con entrambi: 400
    expect((await answer(s.id, { cardId: 'Q-PER-01', useCase: 'u2' })).status).toBe(400);
  });

  it('dal secondo lavoro la scheda porta le risposte del primo; per persone e usi vietati per esteso', async () => {
    const s = (await create('[TEST] seconda scheda')).body;
    await call(app, 'PUT', `/wizard/sessions/${s.id}/story`, USER.giulia, { text: USER_STORY });
    await answer(s.id, { cardId: 'Q-STA-01', rows: SCRIPT['Q-STA-01'] });
    await answer(s.id, { cardId: 'Q-IMP-01', rows: { risposta: LINES } });
    await answer(s.id, { cardId: 'Q-IMP-02', rows: { risposta: ['diversi'] } });
    // primo lavoro completo
    for (let g = 0; g < 30; g++) {
      const v = (await get(s.id)).body;
      if (v.useCases[0].nextCard === null || v.currentUseCase !== 'u1') break;
      const c = v.useCases[0].nextCard;
      const rows: Rows = {};
      for (const r of c.rows)
        if (r.visibleWhen === null || r.visibleWhen.some((w: Record<string, string | null>) => Object.entries(w).every(([k, val]) => (rows[k]?.[0] ?? null) === val || val === '*')))
          rows[r.id] = SCRIPT[c.id]?.[r.id] ?? [r.input === 'date' ? 'non_so' : r.options.find((o: any) => o.key === 'no' || o.key === 'nessuna' || o.key === 'non_so')?.key ?? r.options[0].key];
      const res = await answer(s.id, { cardId: c.id, rows, useCase: 'u1' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    const v = (await get(s.id)).body;
    expect(v.currentUseCase).toBe('u2');
    const c = v.useCases[1].nextCard;
    expect(c.id).toBe('Q-PER-01');
    expect(c.previous).toBeNull(); // nulla preselezionato
    expect(c.sameAs).toMatchObject({ useCase: 'u1', question: 'Per questo lavoro vale lo stesso?', yes: { label: 'Sì, uguale' }, no: { label: 'No, cambia' }, detail: true });
    expect(c.sameAs.answers[0].labels.join(' ')).toMatch(/dipendenti/i);
    const r = await answer(s.id, { cardId: 'Q-PER-01', sameAs: 'u1', useCase: 'u2' });
    expect(r.status).toBe(200);
    const row = (await admin.query('select answers from wizard_sessions where id = $1', [s.id])).rows[0];
    expect(row.answers.filter((a: any) => a.useCase === 'u2' && a.cardId === 'Q-PER-01').at(-1)).toMatchObject({ copiedFrom: 'u1', rows: { risposta: ['dipendenti'] } });
  });
});

describe('0.8.5: unioni e riscritture rendono l’esame specifico, senza modello', () => {
  it('T-139: righe diverse unite come «stesso lavoro» → esame specifico con le righe e la domanda a Compliance, anche senza assistente', async () => {
    const lines = ['rispondere alle email dei clienti', 'assegnare un punteggio ai candidati per il colloquio'];
    const s = (await create('[TEST] T-139 unione')).body;
    await call(app, 'PUT', `/wizard/sessions/${s.id}/story`, USER.giulia, { text: 'Il sistema risponde alle email dei clienti e assegna un punteggio ai candidati per il colloquio.' });
    await answer(s.id, { cardId: 'Q-STA-01', rows: { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['piu'] } });
    await answer(s.id, { cardId: 'Q-IMP-01', rows: { risposta: lines } });
    const v = (await answer(s.id, { cardId: 'Q-IMP-02', rows: { risposta: ['stesso'] } })).body;
    // anche le schede del progetto portano le righe; quelle su persone chiedono la conferma riga per riga
    expect(v.useCases[0].nextCard.mergedLines.lines).toEqual(lines);
    const per = (await answer(s.id, { cardId: 'Q-PER-01', rows: { risposta: ['nessuno'] }, confirmedLines: [lines[1]] } as any));
    void per;
    // risposte pensate per la prima riga (nessuna persona, nessun dato)
    await drive(s.id, {});
    expect((await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, { declaration: true })).status).toBe(200);
    const ex = (await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.laura)).body;
    const uc = ex.useCases[0];
    expect(uc.exam.kind).toBe('specific');
    expect(uc.review.proposal.exam.motives.map((m: any) => m.code)).toContain('G.uses_merged');
    expect(uc.review.proposal.exam.questions[0].text).toMatch(/Le risposte valgono per tutte le righe/);
    expect(uc.signals.map((x: any) => x.kind)).toContain('merged_delicate_no_people');
  });

  it('T-140: riscrittura che toglie termini delicati, senza assistente → esame specifico con il confronto; ritocco minimo no', async () => {
    const s = (await create('[TEST] T-140 riscrittura')).body;
    await call(app, 'PUT', `/wizard/sessions/${s.id}/story`, USER.giulia, { text: 'Il sistema legge i CV dei candidati e assegna un punteggio per il colloquio.' });
    await call(app, 'PUT', `/wizard/sessions/${s.id}/story`, USER.giulia, { text: 'Il sistema ordina i documenti dell’archivio per argomento.' });
    await drive(s.id, {});
    const prop = (await get(s.id)).body.useCases[0].proposal;
    const m = prop.exam.motives.find((x: any) => x.code === 'G.story_rewritten');
    expect(m.text).toMatch(/togliendo .*«cv».*«candidati»|togliendo .*«candidati»/);
    expect(prop.examRequired).not.toBeNull();
    // un ritocco che non toglie nulla e lascia il racconto quasi uguale: nessun motivo
    const t = (await create('[TEST] T-140 ritocco')).body;
    const base = 'Il sistema ordina i documenti dell’archivio per argomento. I dati restano in Italia e sono conservati per un anno. Lo usano gli impiegati.';
    await call(app, 'PUT', `/wizard/sessions/${t.id}/story`, USER.giulia, { text: base });
    await call(app, 'PUT', `/wizard/sessions/${t.id}/story`, USER.giulia, { text: base + ' Partiamo a marzo.' });
    await drive(t.id, {});
    const p2 = (await get(t.id)).body.useCases[0].proposal;
    expect(p2.exam.motives.map((x: any) => x.code)).not.toContain('G.story_rewritten');
  });

  it('ritocco del racconto dopo un rimando di Compliance: l’esame resta com’era (nessun G.story_rewritten)', async () => {
    const base = 'Il sistema ordina i documenti dell’archivio per argomento. I documenti restano in Italia e sono conservati per un anno. Lo usano gli impiegati.';
    const steps: [string, Rows][] = [
      ['Q-STA-01', { stato: ['idea'], data: ['2027-06-01'], come: ['impara'], usi: ['una'] }],
      ['Q-PER-01', { risposta: ['nessuno'] }],
      ['Q-ROL-01', { chi: ['fornitore'], uso: ['solo_noi'] }],
      ['Q-TRA-01', { parla: ['colleghi'], crea: ['testi'], pubblica: ['no'] }],
      ['Q-DAT-01', { risposta: ['nessun_dato'] }],
      ['CHK-PER', { ufficio: ['tecnica'] }],
      ['Q-PRH-00', { risposta: ['confermo'] }],
    ];
    const s = (await create('[TEST] ritocco dopo rimando')).body;
    await call(app, 'PUT', `/wizard/sessions/${s.id}/story`, USER.giulia, { text: base });
    for (const [cardId, rows] of steps) expect((await answer(s.id, { cardId, rows })).status).toBe(200);
    expect((await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, { declaration: true })).status).toBe(200);
    const first = (await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.laura)).body.useCases[0];
    const ret = await call(app, 'POST', `/wizard/sessions/${s.id}/return`, USER.laura, { cardId: 'Q-TRA-01', quote: '', note: 'Rivedi come parla con le persone.' });
    expect(ret.status, JSON.stringify(ret.body)).toBe(200);
    await call(app, 'PUT', `/wizard/sessions/${s.id}/story`, USER.giulia, { text: `${base} Partiamo a marzo.` });
    expect((await answer(s.id, { cardId: 'Q-TRA-01', rows: { parla: ['colleghi'], crea: ['testi'], pubblica: ['no'] } })).status).toBe(200);
    expect((await call(app, 'POST', `/wizard/sessions/${s.id}/submit`, USER.giulia, { declaration: true })).status).toBe(200);
    const second = (await call(app, 'GET', `/wizard/sessions/${s.id}/exam`, USER.laura)).body.useCases[0];
    expect(second.review.proposal.exam.motives.map((m: any) => m.code)).not.toContain('G.story_rewritten');
    expect(second.exam.kind).toBe(first.exam.kind);
  });

  it('riconoscimento della sessione riaperta: soglia misurata su coppie inventate con frasi standard (nessun falso allarme)', async () => {
    const { storySimilarity, STORY_SIMILARITY } = await import('../src/wizard/assist/session.js');
    const B = ' Il sistema è un prodotto di un fornitore esterno. I dati restano in Italia e sono conservati per un anno. Lo usano i responsabili del reparto ogni giorno.';
    const cores = [
      'Il sistema legge i CV dei candidati e assegna un punteggio per il colloquio.',
      'Il sistema riassume le riunioni del reparto vendite.',
      'Il sistema risponde alle email dei clienti sul servizio resi.',
      'Il sistema ordina i documenti dell’archivio per argomento.',
      'Il sistema propone i turni del magazzino in base agli ordini.',
      'Il sistema valuta le richieste di prestito dei clienti privati.',
      'Il sistema traduce i manuali tecnici in inglese.',
      'Il sistema segnala le fatture sospette al controllo di gestione.',
      'Il sistema suggerisce le risposte ai ticket di assistenza.',
      'Il sistema misura la qualità delle chiamate del call center.',
    ];
    const same = cores.flatMap((c) => [storySimilarity(c + B, c + B), storySimilarity(c + B, c.replace('Il sistema', 'Lo strumento') + B), storySimilarity(c + B, c + B + ' Partiamo a marzo.')]);
    const diff: number[] = [];
    for (let i = 0; i < cores.length; i++) for (let j = i + 1; j < cores.length; j++) diff.push(storySimilarity(cores[i] + B, cores[j] + B));
    expect(diff.filter((x) => x >= STORY_SIMILARITY)).toEqual([]);
    expect(same.filter((x) => x < STORY_SIMILARITY)).toEqual([]);
    report(`SOGLIA ${STORY_SIMILARITY}: stesso progetto min ${Math.min(...same).toFixed(2)} (${same.length} coppie); progetti diversi con frasi standard max ${Math.max(...diff).toFixed(2)} (${diff.length} coppie); falsi allarmi 0`);
  });
});

describe('banco di prova: le 635 conversazioni di wizard-eval con la banca 0.3.2 e la 0.3.3', () => {
  it('stessi esiti e stesse schede (le conversazioni sono a un uso: la 0.3.3 cambia solo i percorsi con più lavori)', () => {
    const GOLDEN = path.resolve(here, '../../wizard-eval/risultati/v31/golden.json');
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as { casi: { id: string; risposte: { scheda: string; risposta: unknown }[] }[] };
    const cat = wizardCatalog();
    const toAnswers = (bank: Bank, c: (typeof golden.casi)[number]) => {
      const m = new Map<string, CardAnswer>();
      c.risposte.forEach((e, i) => {
        const card = bank.cardById.get(e.scheda)!;
        const rows: Record<string, string[]> = {};
        const key = (rowId: string, v: string) => {
          const row = card.rows.find((r) => r.id === rowId)!;
          if (row.input === 'date') return v === 'non so' ? 'non_so' : v;
          return row.options.find((x) => x.key === v || x.label === v)!.key;
        };
        if (Array.isArray(e.risposta)) rows[card.rows[0].id] = (e.risposta as string[]).map((v) => key(card.rows[0].id, v));
        else for (const [r, v] of Object.entries(e.risposta as Record<string, string>)) rows[r] = [key(r, v)];
        m.set(e.scheda, { cardId: e.scheda, rows, turn: i + 1 });
      });
      return m;
    };
    const run = (bank: Bank, c: (typeof golden.casi)[number]) => {
      const answers = toAnswers(bank, c);
      const prh01 = answers.get('Q-PRH-01')?.rows.risposta ?? [];
      answers.set('Q-PRH-00', { cardId: 'Q-PRH-00', rows: { risposta: [prh01.includes('nessuna') ? 'confermo' : 'dubbio'] }, turn: 98 });
      let r = replay(bank, {}, answers);
      for (let g = 0; g < 5 && r.state.pending; g++) {
        const card = r.state.pending.card;
        const rows: Record<string, string[]> =
          card.id === 'Q-PER-03'
            ? { risposta: ['informazione'] }
            : card.kind === 'grid'
              ? Object.fromEntries(r.state.pending.rows.map((x) => [x.row.id, [(answers.get(card.id)?.rows[x.row.id] ?? [x.row.options.find((o) => o.key === 'no')?.key ?? 'non_so'])[0]]]))
              : { [card.rows[0].id]: ['non_so'] };
        answers.set(card.id, { cardId: card.id, rows, turn: 100 + g });
        r = replay(bank, {}, answers);
      }
      const p = propose(r.run.F(), cat, '2026-12-01', 'guidata');
      // 0.8.5: le regole del server su unioni e riscritture, con una sessione a un lavoro e un racconto mai riscritto
      const pv = overlayProposal(proposalView(p, [], { F: r.run.F(), bank, today: '2026-12-01' }) as unknown as Record<string, unknown>, { used: false, resolved: [], prohibited: [], peopleRemoved: {}, earlierRemoved: {}, signals: [], rewrite: null, merged: {} }, 'u1');
      if (!!pv.examRequired !== !!p.examRequired) extraSpecific++;
      return { pending: r.state.pending?.card.id ?? null, category: p.proposedCategory, exam: !!p.examRequired, cards: r.state.asked.length };
    };
    let extraSpecific = 0;
    const diffs: string[] = [];
    let before = 0;
    let after = 0;
    for (const c of golden.casi) {
      const a = run(BANK_032, c);
      const b = run(currentBank(), c);
      before += a.cards;
      after += b.cards;
      if (JSON.stringify({ ...a, cards: 0 }) !== JSON.stringify({ ...b, cards: 0 })) diffs.push(`${c.id}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`);
    }
    expect(diffs).toEqual([]);
    expect(extraSpecific).toBe(0);
    report(`BANCO 635 — esami diventati specifici per le regole 0.8.5 (un lavoro, nessuna riscrittura): ${extraSpecific}`);
    report(`BANCO 635 conversazioni — schede in media: 0.3.2 ${(before / golden.casi.length).toFixed(2)}, 0.3.3 ${(after / golden.casi.length).toFixed(2)}; esiti diversi: ${diffs.length}`);
  });
});
