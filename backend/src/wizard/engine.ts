/**
 * Motore della sessione del Wizard in modalità guidata (doc 08-wizard/01 §5.1, 02 §2; riferimento
 * `wizard-eval/src/v31/session31.ts` senza l'utente simulato).
 *
 * La sessione è RIGIOCATA dalle risposte salvate: lo stato (fatti, schede già poste, scheda successiva) è funzione
 * pura di banca, risposte e fatti del tenant. Così una conversazione interrotta riparte dal punto esatto, una
 * correzione ricalcola tutto ciò che viene dopo e un esito si può sempre ricostruire.
 *
 * Regola di selezione (una sola): la prossima scheda è la prima, per priorità, che è «sempre» o ha la condizione
 * «Quando» vera, e ha un fatto non stabilito (per le griglie: una riga visibile con un fatto non stabilito); le
 * schede di verifica (`askEvenIfKnown`) si pongono anche se il fatto è già stabilito. Ogni scheda si pone una volta.
 * Precedenza: una risposta diretta prevale su una deduzione, tranne un uso vietato dedotto (`usecase.art5.*` vero).
 * Il racconto NON entra mai qui.
 */
import { evaluate, type Facts } from '../domain/applicability.js';
import { AppError } from '../errors.js';
import type { Bank, BankCard, BankOption, BankRow } from './bank.js';
import { validFactValue } from './facts.js';
import { classify, type Stop } from './rules/classify.js';
import { deduce } from './rules/deduce.js';
import type { WizardCatalog } from './rules/catalog.js';

export type FactOrigin = string; // id della scheda, oppure 'DED' (deduzione)
export type FactRec = { value: unknown; status: 'known' | 'unknown'; askedBy: FactOrigin; rule?: string; turn: number };
/** Risposta a una scheda: per ogni riga mostrata, le chiavi scelte (una data o righe di testo per le righe speciali). */
export type CardAnswer = { cardId: string; rows: Record<string, string[]>; turn: number };
export type Signal = { kind: string; cardId: string; keys: string[] };
/** Riga presentata all'interfaccia: `visibleWhen` null = sempre visibile; altrimenti visibile se le risposte alle
 *  righe precedenti della stessa scheda corrispondono a una delle combinazioni (null = riga non mostrata). */
export type PlannedRow = { row: BankRow; visibleWhen: Record<string, string | null>[] | null };
export type Pending = { card: BankCard; rows: PlannedRow[]; previous: Record<string, string[]> | null };

export type ReplayState = {
  facts: Map<string, FactRec>;
  asked: string[];
  shownRows: Record<string, string[]>;
  answersCount: number;
  signals: Signal[];
  pending: Pending | null;
  stop: Stop;
  /** righe di Q-IMP-01 (titoli degli usi), se date */
  titles: string[] | null;
};

const NULL_MEANS_ASK = new Set(['system.profiling', 'system.affectsNaturalPersons']);
const DATE_PLACEHOLDER = '$data';

export class WizardRun {
  facts = new Map<string, FactRec>();
  asked: string[] = [];
  shownRows: Record<string, string[]> = {};
  answersCount = 0;
  signals: Signal[] = [];
  titles: string[] | null = null;
  constructor(
    readonly bank: Bank,
    readonly tenantFacts: Facts,
  ) {}

  clone(): WizardRun {
    const r = new WizardRun(this.bank, this.tenantFacts);
    r.facts = new Map([...this.facts].map(([k, v]) => [k, { ...v }]));
    r.asked = [...this.asked];
    return r;
  }

  /** Fatti per le regole: solo i noti, più i fatti del tenant e i derivati della banca (C-02). */
  F(): Facts {
    const F: Facts = { ...this.tenantFacts };
    for (const [k, r] of this.facts) if (r.status === 'known') F[k] = r.value;
    for (const d of this.bank.derived) if (evaluate(d.when, F) === true) F[d.target] = d.value;
    return F;
  }

  est(k: string): boolean {
    return this.facts.has(k);
  }

  put(k: string, v: unknown, origin: FactOrigin, turn: number, rule?: string): void {
    this.facts.set(k, v === null || v === undefined ? { value: null, status: 'unknown', askedBy: origin, turn, rule } : { value: v, status: 'known', askedBy: origin, turn, rule });
  }

  /** Riga visibile: condizione vera e un fatto non stabilito (o scheda di verifica che si pone comunque). */
  rowVisible(row: BankRow, F: Facts, card?: BankCard): boolean {
    if (row.when && evaluate(row.when, F) !== true) return false;
    if (card?.askEvenIfKnown) return true;
    return row.facts.length > 0 && row.facts.some((k) => !this.est(k));
  }

  due(card: BankCard): boolean {
    if (this.asked.includes(card.id)) return false;
    const F = this.F();
    if (!card.always && !(card.when && evaluate(card.when, F) === true)) return false;
    if (card.kind === 'grid') return card.rows.some((r) => (!r.when || evaluate(r.when, F) === true) && (card.askEvenIfKnown || r.facts.some((k) => !this.est(k))));
    if (card.askEvenIfKnown) return true;
    return card.facts.some((k) => !this.est(k));
  }

  stop(): Stop {
    return classify(this.F(), emptyCatalog).stop;
  }

  next(): BankCard | null {
    if (this.stop()) return null;
    return this.bank.cards.find((c) => this.due(c)) ?? null;
  }

  /** Effetto di una riga sui fatti (mappatura risposta → fatti, solo lato server). */
  rowEffect(row: BankRow, keys: string[]): { set: [string, unknown][]; signals: string[] } {
    const set: [string, unknown][] = [];
    const signals: string[] = [];
    if (row.input === 'date') {
      set.push([row.facts[0], keys[0] === 'non_so' ? null : keys[0]]);
      return { set, signals };
    }
    if (row.input === 'lines') return { set, signals };
    if (row.list) {
      const order = row.options.map((o) => o.key);
      set.push([row.list, order.filter((k) => keys.includes(k))]);
      return { set, signals };
    }
    const opts = keys.map((k) => row.options.find((o) => o.key === k)!) as BankOption[];
    const apply = (s?: Record<string, unknown>, u?: string[]) => {
      for (const [k, v] of Object.entries(s ?? {})) set.push([k, v]);
      for (const k of u ?? []) set.push([k, null]);
    };
    if (row.base && !opts.some((o) => o.ignoreBase)) apply(row.base.set, row.base.unknown);
    for (const o of opts) {
      apply(o.set, o.unknown);
      if (o.signal) signals.push(o.signal);
    }
    return { set, signals };
  }

  /** Applica la risposta a una scheda (righe progressive per le griglie, deduzioni dopo le domande sulle persone). */
  apply(card: BankCard, answer: CardAnswer): void {
    const shown: string[] = [];
    if (card.kind === 'grid') {
      for (const row of card.rows) {
        if (!this.rowVisible(row, this.F(), card)) continue;
        const keys = answer.rows[row.id];
        if (!keys) throw new Error(`riga ${row.id} senza risposta`);
        shown.push(row.id);
        for (const [k, v] of this.rowEffect(row, keys).set) this.put(k, v, card.id, answer.turn);
      }
      this.answersCount += shown.length;
    } else {
      const row = card.rows[0];
      const keys = answer.rows[row.id] ?? [];
      shown.push(row.id);
      const eff = this.rowEffect(row, keys);
      for (const [k, v] of eff.set) this.put(k, v, card.id, answer.turn);
      for (const s of eff.signals) this.signals.push({ kind: s, cardId: card.id, keys: row.facts });
      if (row.input === 'lines') this.titles = keys;
      this.answersCount += 1;
      if (row.list) this.applyDeductions(answer.turn);
    }
    this.asked.push(card.id);
    this.shownRows[card.id] = shown;
  }

  applyDeductions(turn: number): void {
    for (const { key, value, rule } of deduce(this.bank, this.F())) {
      const prev = this.facts.get(key);
      if (prev && prev.askedBy !== 'DED' && !(key.startsWith('usecase.art5.') && value === true)) continue;
      if (value === null && NULL_MEANS_ASK.has(key)) {
        if (prev?.askedBy === 'DED') this.facts.delete(key);
        continue;
      }
      this.put(key, value, 'DED', turn, rule);
    }
  }

  /**
   * Righe di una griglia come le vede l'interfaccia: per ogni riga, le combinazioni di risposte alle righe precedenti
   * della stessa scheda che la rendono visibile (calcolate simulando le righe progressive, ridotte alle righe che contano).
   */
  planRows(card: BankCard): PlannedRow[] {
    if (card.kind !== 'grid') return [{ row: card.rows[0], visibleWhen: null }];
    const combos: { row: string; asg: Record<string, string | null>; visible: boolean }[] = [];
    const walk = (idx: number, run: WizardRun, asg: Record<string, string | null>) => {
      if (idx >= card.rows.length) return;
      const row = card.rows[idx];
      const visible = run.rowVisible(row, run.F(), card);
      combos.push({ row: row.id, asg, visible });
      if (!visible) return walk(idx + 1, run, { ...asg, [row.id]: null });
      const keys = row.input === 'date' ? [DATE_PLACEHOLDER, 'non_so'] : row.options.map((o) => o.key);
      for (const k of keys) {
        const next = run.clone();
        for (const [f, v] of next.rowEffect(row, [k === DATE_PLACEHOLDER ? '2030-01-01' : k]).set) next.put(f, v, card.id, 0);
        walk(idx + 1, next, { ...asg, [row.id]: k });
      }
    };
    walk(0, this.clone(), {});
    const out: PlannedRow[] = [];
    for (const row of card.rows) {
      const cs = combos.filter((c) => c.row === row.id);
      if (!cs.some((c) => c.visible)) continue;
      if (cs.every((c) => c.visible)) {
        out.push({ row, visibleWhen: null });
        continue;
      }
      // righe precedenti da cui dipende la visibilità (riduzione greedy)
      let deps = Object.keys(cs[0].asg);
      for (const d of [...deps]) {
        const trial = deps.filter((x) => x !== d);
        const sig = new Map<string, boolean>();
        let consistent = true;
        for (const c of cs) {
          const key = JSON.stringify(trial.map((t) => c.asg[t] ?? null));
          if (sig.has(key) && sig.get(key) !== c.visible) {
            consistent = false;
            break;
          }
          sig.set(key, c.visible);
        }
        if (consistent) deps = trial;
      }
      const seen = new Set<string>();
      const when: Record<string, string | null>[] = [];
      for (const c of cs.filter((x) => x.visible)) {
        const e = Object.fromEntries(deps.map((d) => [d, c.asg[d] === DATE_PLACEHOLDER ? '*' : c.asg[d] ?? null]));
        const k = JSON.stringify(e);
        if (!seen.has(k)) {
          seen.add(k);
          when.push(e);
        }
      }
      out.push({ row, visibleWhen: when });
    }
    return out;
  }

  state(pending: Pending | null): ReplayState {
    return {
      facts: this.facts,
      asked: this.asked,
      shownRows: this.shownRows,
      answersCount: this.answersCount,
      signals: this.signals,
      pending,
      stop: this.stop(),
      titles: this.titles,
    };
  }
}

/** Le regole di stop non leggono i requisiti del catalogo: basta un catalogo vuoto per `classify().stop`. */
const emptyCatalog: WizardCatalog = {
  taxonomyVersion: '',
  rulesVersion: '',
  requirements: [],
  byCode: new Map([
    ['AIA-50-1', { code: 'AIA-50-1', phase: '', applicability: { always: true }, appliesFrom: {}, title: '', reference: '', evidence: [] }],
    ['AIA-50-2', { code: 'AIA-50-2', phase: '', applicability: { always: true }, appliesFrom: {}, title: '', reference: '', evidence: [] }],
    ['AIA-50-3', { code: 'AIA-50-3', phase: '', applicability: { always: true }, appliesFrom: {}, title: '', reference: '', evidence: [] }],
    ['AIA-50-4', { code: 'AIA-50-4', phase: '', applicability: { always: true }, appliesFrom: {}, title: '', reference: '', evidence: [] }],
  ]),
};

/**
 * Rigioca le risposte di un impiego. `answers` contiene l'ultima risposta per scheda; una scheda che non è più
 * dovuta resta nello storico ma non si applica. Con `stopBefore` si ferma prima di quella scheda (correzioni).
 */
export function replay(bank: Bank, tenantFacts: Facts, answers: Map<string, CardAnswer>, opts: { stopBefore?: string; maxCards?: number } = {}): { run: WizardRun; state: ReplayState } {
  const run = new WizardRun(bank, tenantFacts);
  for (let g = 0; g < (opts.maxCards ?? 60); g++) {
    const card = run.next();
    if (!card) break;
    if (opts.stopBefore === card.id) return { run, state: run.state({ card, rows: run.planRows(card), previous: answers.get(card.id)?.rows ?? null }) };
    const a = answers.get(card.id);
    if (!a || !answerCovers(run, card, a)) {
      return { run, state: run.state({ card, rows: run.planRows(card), previous: a?.rows ?? null }) };
    }
    run.apply(card, a);
  }
  return { run, state: run.state(null) };
}

/** La risposta salvata copre tutte le righe che oggi sarebbero visibili? (dopo una correzione può non bastare) */
function answerCovers(run: WizardRun, card: BankCard, a: CardAnswer): boolean {
  if (card.kind !== 'grid') return !!a.rows[card.rows[0].id];
  const sim = run.clone();
  for (const row of card.rows) {
    if (!sim.rowVisible(row, sim.F(), card)) continue;
    const keys = a.rows[row.id];
    if (!keys) return false;
    for (const [k, v] of sim.rowEffect(row, keys).set) sim.put(k, v, card.id, 0);
  }
  return true;
}

// ------------------------------------------------------------------ validazione delle risposte

const badAnswer = (message: string, details: Record<string, unknown>) => new AppError(400, 'INVALID_ANSWER', message, details);
const MAX_LINES = 6;

/**
 * Valida la risposta a una scheda contro la banca (elenco chiuso di voci per riga) e restituisce le sole righe
 * mostrate, nell'ordine. Una chiave che non appartiene alla riga, una riga che non appartiene alla scheda, una riga
 * visibile senza risposta, più voci su una riga a scelta singola o una voce esclusiva combinata → 400.
 */
export function validateAnswer(run: WizardRun, card: BankCard, rows: Record<string, unknown>): Record<string, string[]> {
  const ids = new Set(card.rows.map((r) => r.id));
  for (const k of Object.keys(rows)) if (!ids.has(k)) throw badAnswer(`La riga «${k}» non appartiene alla scheda ${card.id}`, { cardId: card.id, rowId: k });
  const sim = run.clone();
  const out: Record<string, string[]> = {};
  for (const row of card.rows) {
    const visible = card.kind === 'grid' ? sim.rowVisible(row, sim.F(), card) : true;
    const raw = rows[row.id];
    if (!visible) continue;
    if (raw === undefined) throw badAnswer(`Manca la risposta alla riga «${row.text}»`, { cardId: card.id, rowId: row.id, reason: 'missing' });
    if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string')) throw badAnswer('La risposta a una riga è un elenco di chiavi', { cardId: card.id, rowId: row.id });
    const keys = [...new Set(raw as string[])];
    if (row.input === 'date') {
      const v = keys[0];
      if (keys.length !== 1 || (v !== 'non_so' && !validFactValue(row.facts[0], v))) {
        throw badAnswer('Indica una data nel formato AAAA-MM-GG oppure «non so»', { cardId: card.id, rowId: row.id, reason: 'date' });
      }
    } else if (row.input === 'lines') {
      const lines = keys.map((x) => x.trim()).filter(Boolean);
      if (lines.length < 2 || lines.length > MAX_LINES || lines.some((l) => l.length > 120)) {
        throw badAnswer(`Scrivi da 2 a ${MAX_LINES} righe, una per uso, di al massimo 120 caratteri`, { cardId: card.id, rowId: row.id, reason: 'lines' });
      }
      out[row.id] = lines;
      continue;
    } else {
      if (keys.length === 0) throw badAnswer(`Manca la risposta alla riga «${row.text}»`, { cardId: card.id, rowId: row.id, reason: 'missing' });
      for (const k of keys) {
        if (!row.options.some((o) => o.key === k)) {
          throw badAnswer(`La voce «${k}» non appartiene alla riga «${row.text}»`, { cardId: card.id, rowId: row.id, key: k, allowed: row.options.map((o) => o.key) });
        }
      }
      if (!row.multiple && keys.length > 1) throw badAnswer('Questa riga ammette una sola risposta', { cardId: card.id, rowId: row.id, reason: 'single' });
      const excl = keys.filter((k) => row.options.find((o) => o.key === k)?.exclusive);
      if (excl.length && keys.length > 1) throw badAnswer(`«${row.options.find((o) => o.key === excl[0])!.label}» non si combina con altre voci`, { cardId: card.id, rowId: row.id, key: excl[0], reason: 'exclusive' });
    }
    out[row.id] = keys;
    for (const [k, v] of sim.rowEffect(row, keys).set) sim.put(k, v, card.id, 0);
  }
  return out;
}
