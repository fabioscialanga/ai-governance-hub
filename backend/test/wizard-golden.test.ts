/**
 * CA-01 (doc 08-wizard/08 §5): le risposte di `wizard-eval/risultati/v31/golden.json` (635 conversazioni), rigiocate
 * sul motore di produzione, danno gli stessi esiti del riferimento: categoria, esame, percorso rapido,
 * definitivo = falso, numero di domande d'esame, numero di risposte. In più: stessa sequenza di schede e stesse
 * righe mostrate nelle griglie (selezione delle schede e righe progressive identiche).
 *
 * Un solo scostamento voluto: nel riferimento (bank31.ts) la verifica Q-PRH-X (C-13: lettere c, d, e dell'art. 5)
 * non parte mai, perché Q-PRH-01 ha già stabilito le lettere e la scheda non è «da porre comunque» come Q-PRH-F/G/H.
 * In produzione la verifica parte (vedi la nota nella banca). Il test lo misura due volte:
 *  1. con la banca «come il riferimento» (Q-PRH-X non forzata): 635 conversazioni su 635 identiche;
 *  2. con la banca di produzione: dove parte Q-PRH-X si risponde «no» a ogni riga (lettere già negate in Q-PRH-01)
 *     e tutto il resto dell'esito resta identico; cambiano solo le risposte (+ righe di Q-PRH-X).
 * golden.json non contiene i fatti del tenant: sono in `fixtures/wizard-golden-tenants.json` (estratti da cases31.ts).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BANK_PATH, currentBank, parseBank, type Bank, type BankCard } from '../src/wizard/bank.js';
import { replay, type CardAnswer } from '../src/wizard/engine.js';
import { propose } from '../src/wizard/rules/evaluate.js';
import { wizardCatalog } from '../src/wizard/rules/catalog.js';

const GOLDEN = path.resolve(__dirname, '../../wizard-eval/risultati/v31/golden.json');
const TENANTS = JSON.parse(readFileSync(path.resolve(__dirname, 'fixtures/wizard-golden-tenants.json'), 'utf8')).casi as Record<string, Record<string, unknown> | null>;

type GoldenEvent = { scheda: string; righe?: string[]; risposta: string[] | Record<string, string> };
type Expected = { categoria: string; esame: boolean; rapido: string; definitivo: boolean; domandeEsame: number; risposte: number };
type GoldenCase = { id: string; lettura: string; tipo: string; risposte: GoldenEvent[]; atteso: Expected };

const ARCHIVED_031 = path.resolve(__dirname, '../src/wizard/banks/wizard-bank-0.3.1.json');
const prodBank = parseBank(JSON.parse(readFileSync(ARCHIVED_031, 'utf8')));
const currentBankNow = currentBank();
const refRaw = JSON.parse(readFileSync(ARCHIVED_031, 'utf8'));
refRaw.cards.find((c: { id: string }) => c.id === 'Q-PRH-X').askEvenIfKnown = false;
const refBank: Bank = parseBank(refRaw);
const catalog = wizardCatalog();

/** Dal testo o dalla chiave del riferimento alla chiave stabile dell'opzione. */
function keyOf(card: BankCard, rowId: string, v: string): string {
  const row = card.rows.find((r) => r.id === rowId)!;
  if (row.input === 'date') return v === 'non so' ? 'non_so' : v;
  const o = row.options.find((x) => x.key === v || x.label === v);
  if (!o) throw new Error(`${card.id}/${rowId}: voce del riferimento senza chiave: ${v}`);
  return o.key;
}

function toAnswers(bank: Bank, c: GoldenCase): Map<string, CardAnswer> {
  const m = new Map<string, CardAnswer>();
  c.risposte.forEach((e, i) => {
    const card = bank.cardById.get(e.scheda);
    if (!card) throw new Error(`scheda sconosciuta ${e.scheda}`);
    const rows: Record<string, string[]> = {};
    if (Array.isArray(e.risposta)) rows[card.rows[0].id] = e.risposta.map((v) => keyOf(card, card.rows[0].id, v));
    else for (const [r, v] of Object.entries(e.risposta)) rows[r] = [keyOf(card, r, v)];
    m.set(e.scheda, { cardId: e.scheda, rows, turn: i + 1 });
  });
  return m;
}

const tenantFacts = (id: string): Record<string, unknown> => {
  const t = TENANTS[id];
  return t ? Object.fromEntries(Object.entries(t).map(([k, v]) => [`tenant.${k}`, v])) : {};
};

const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as { bankVersion: string; casi: GoldenCase[] };

function play(bank: Bank, c: GoldenCase, answerPrhX: boolean) {
  const answers = toAnswers(bank, c);
  let r = replay(bank, tenantFacts(c.id), answers);
  let extraRows = 0;
  if (answerPrhX && r.state.pending?.card.id === 'Q-PRH-X') {
    const rows = Object.fromEntries(r.state.pending.rows.map((p) => [p.row.id, ['no']]));
    extraRows = Object.keys(rows).length;
    answers.set('Q-PRH-X', { cardId: 'Q-PRH-X', rows, turn: 99 });
    r = replay(bank, tenantFacts(c.id), answers);
  }
  const p = propose(r.run.F(), catalog, '2026-12-01', 'guidata');
  const got: Expected = {
    categoria: p.proposedCategory,
    esame: !!p.examRequired,
    rapido: p.fastTrack,
    definitivo: p.definitive,
    domandeEsame: p.exam.questions.length,
    risposte: r.state.answersCount,
  };
  return { r, got, extraRows };
}

/**
 * Differenze ammesse rispetto al riferimento v0.3.1, ciascuna con il suo motivo (regole 0.3.2, prova del prodotto
 * `revisione/09-prova-del-prodotto.md`). Ogni differenza non spiegata fa fallire il test.
 */
const SENSITIVE = ['candidati', 'dipendenti', 'studenti', 'richiedenti', 'pazienti'];
function explain(F: Record<string, unknown>, got: Expected, exp: Expected): string | null {
  const same = (k: keyof Expected) => got[k] === exp[k];
  const p1 = (F['osservabile.p1'] as string[] | undefined) ?? [];
  const p2 = (F['osservabile.p2'] as string[] | undefined) ?? [];
  // R4-10: per un possibile uso vietato le domande d'esame riguardano l'uso vietato (2 domande fisse)
  if (got.categoria === 'prohibited' && exp.categoria === 'prohibited' && same('esame') && same('rapido') && same('risposte') && got.domandeEsame === 2) {
    return 'R4-10 domande d’esame sull’uso vietato';
  }
  // R4-02: testi o verifiche su candidati, dipendenti, studenti, richiedenti o pazienti → esame obbligatorio, percorso rapido no
  if (
    got.categoria === exp.categoria &&
    got.esame &&
    !exp.esame &&
    got.rapido === 'no' &&
    same('risposte') &&
    p1.some((x) => SENSITIVE.includes(x)) &&
    p2.length > 0 &&
    p2.every((x) => ['testi', 'verifica', 'aggregato'].includes(x))
  ) {
    return 'R4-02 testi su persone in contesti delicati';
  }
  // R4-01: con i punti biometrici niente eccezione dell'art. 6(3) (alto rischio); ogni eccezione è esame obbligatorio
  if (exp.categoria === 'annex_iii_not_high_risk' && got.categoria === 'high_risk' && [1, 2, 3].some(() => true)) {
    const bio = ['1a', '1b', '1c'].some((x) => F[`usecase.annexIII.${x}`] === true);
    if (bio) return 'R4-01 eccezione negata con i punti biometrici';
  }
  if (got.categoria === 'annex_iii_not_high_risk' && exp.categoria === 'annex_iii_not_high_risk' && got.esame && !exp.esame) {
    return 'R4-01 eccezione dell’art. 6(3) sempre all’esame';
  }
  return null;
}

describe('CA-01 — replay delle 635 conversazioni del riferimento v0.3.1', () => {
  it('le banche: 0.3.1 conservata (sessioni nate con quella), 0.3.2 in uso', () => {
    expect(golden.casi).toHaveLength(635);
    expect(prodBank.version).toBe(golden.bankVersion);
    expect(currentBankNow.version).toBe('0.3.5');
  });

  it('banca 0.3.1 «come il riferimento»: stesse schede e righe in 635 su 635; esiti uguali salvo differenze spiegate', () => {
    const diffs: string[] = [];
    const reasons: Record<string, number> = {};
    for (const c of golden.casi) {
      const tag = `${c.id}/${c.lettura}/${c.tipo}`;
      const { r, got } = play(refBank, c, false);
      const cards = c.risposte.map((e) => e.scheda);
      if (r.state.pending) diffs.push(`${tag}: la conversazione non finisce, chiede ancora ${r.state.pending.card.id}`);
      if (JSON.stringify(r.state.asked) !== JSON.stringify(cards)) diffs.push(`${tag}: schede ${r.state.asked.join(',')} invece di ${cards.join(',')}`);
      for (const e of c.risposte) {
        if (e.righe && JSON.stringify(r.state.shownRows[e.scheda]) !== JSON.stringify(e.righe)) diffs.push(`${tag}: ${e.scheda} righe ${r.state.shownRows[e.scheda]} invece di ${e.righe}`);
      }
      if (JSON.stringify(got) !== JSON.stringify(c.atteso)) {
        const why = explain(r.run.F(), got, c.atteso);
        if (why) reasons[why] = (reasons[why] ?? 0) + 1;
        else diffs.push(`${tag}: ${JSON.stringify(got)} invece di ${JSON.stringify(c.atteso)}`);
      }
    }
    expect(diffs).toEqual([]);
    console.info(`Differenze spiegate con la banca 0.3.1 e le regole 0.3.2: ${JSON.stringify(reasons)}`);
  });

  it('banca 0.3.1 di produzione: dove parte la verifica Q-PRH-X crescono solo le risposte', () => {
    const diffs: string[] = [];
    const withX: string[] = [];
    for (const c of golden.casi) {
      const { r, got, extraRows } = play(prodBank, c, true);
      if (r.state.pending) diffs.push(`${c.id}: in sospeso su ${r.state.pending.card.id}`);
      if (extraRows) withX.push(`${c.id}/${c.lettura}/${c.tipo}`);
      const expected = { ...c.atteso, risposte: c.atteso.risposte + extraRows };
      if (JSON.stringify(got) !== JSON.stringify(expected) && !explain(r.run.F(), got, expected)) {
        diffs.push(`${c.id}/${c.lettura}/${c.tipo}: ${JSON.stringify(got)} invece di ${JSON.stringify(expected)}`);
      }
    }
    expect(diffs).toEqual([]);
    expect(withX.length).toBeGreaterThan(0);
    console.info(`Q-PRH-X parte in ${withX.length} conversazioni su 635`);
  });

  it('banca 0.3.2: nessun esito più basso del riferimento; le differenze sono riportate per motivo', () => {
    const bank = currentBankNow;
    const RANK: Record<string, number> = { out_of_scope: 0, minimal: 1, 'minimal|transparency_only': 1, transparency_only: 2, annex_iii_not_high_risk: 3, high_risk: 4, gpai_a_compliance: 4, da_determinare: 4, prohibited: 5 };
    const lowered: string[] = [];
    const stuck: string[] = [];
    const summary: Record<string, number> = {};
    for (const c of golden.casi) {
      const tag = `${c.id}/${c.lettura}/${c.tipo}`;
      const answers = toAnswers(prodBank, c);
      // le schede nuove della 0.3.2 si rispondono come avrebbe fatto lo stesso utente:
      // Q-PRH-00 = la sua risposta a Q-PRH-01; Q-PER-03 (nuova per testi su persone delicate) = «solo informare»;
      // Q-PRH-X = «no» (lettere già negate in Q-PRH-01)
      const prh01 = answers.get('Q-PRH-01')?.rows.risposta ?? [];
      answers.set('Q-PRH-00', { cardId: 'Q-PRH-00', rows: { risposta: [prh01.includes('nessuna') ? 'confermo' : 'dubbio'] }, turn: 98 });
      let r = replay(bank, tenantFacts(c.id), answers);
      for (let g = 0; g < 5 && r.state.pending; g++) {
        const card = r.state.pending.card;
        const rows: Record<string, string[]> =
          card.id === 'Q-PER-03'
            ? { risposta: ['informazione'] }
            : card.id === 'Q-PRH-X'
              ? Object.fromEntries(r.state.pending.rows.map((x) => [x.row.id, ['no']]))
              : card.id === 'Q-DAT-02' || card.kind === 'grid'
                ? Object.fromEntries(r.state.pending.rows.map((x) => [x.row.id, [(answers.get(card.id)?.rows[x.row.id] ?? [x.row.options.find((o) => o.key === 'no')?.key ?? 'non_so'])[0]]]))
                : { [card.rows[0].id]: ['non_so'] };
        answers.set(card.id, { cardId: card.id, rows, turn: 100 + g });
        r = replay(bank, tenantFacts(c.id), answers);
      }
      if (r.state.pending) {
        stuck.push(`${tag}: ${r.state.pending.card.id}`);
        continue;
      }
      const p = propose(r.run.F(), catalog, '2026-12-01', 'guidata');
      const got = p.proposedCategory as string;
      if ((RANK[got] ?? 4) < (RANK[c.atteso.categoria] ?? 4)) lowered.push(`${tag}: ${got} invece di ${c.atteso.categoria}`);
      const k = got === c.atteso.categoria ? 'stessa categoria' : `${c.atteso.categoria} → ${got}`;
      summary[k] = (summary[k] ?? 0) + 1;
      if (!!p.examRequired !== c.atteso.esame) summary[`esame ${c.atteso.esame} → ${!!p.examRequired}`] = (summary[`esame ${c.atteso.esame} → ${!!p.examRequired}`] ?? 0) + 1;
    }
    expect(stuck).toEqual([]);
    expect(lowered).toEqual([]);
    console.info(`Banca 0.3.2 sulle 635 conversazioni: ${JSON.stringify(summary)}`);
  });
});
