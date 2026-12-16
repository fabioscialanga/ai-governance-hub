/**
 * Banca delle domande del Wizard come DATO versionato (doc 08-wizard/08 §2.1, A0.2).
 *
 * Il file `wizard-bank.json` contiene schede, righe, opzioni con chiavi stabili, testi, condizioni «Quando» nel
 * linguaggio delle regole del catalogo e la mappatura risposta → fatti, più le deduzioni D-… e i fatti derivati.
 * All'avvio la banca è caricata e validata come `validateTaxonomy`: ogni fatto citato esiste nel vocabolario, ogni
 * opzione ha una mappatura, ogni condizione usa operatori e valori ammessi. Una banca non valida ferma l'avvio.
 *
 * Versioni: la banca corrente è `wizard-bank.json`; le versioni precedenti si conservano in `banks/` con il nome
 * `wizard-bank-<versione>.json`. Una sessione registra la versione con cui è nata e continua con quella (CA-12).
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Condition } from '../catalog/taxonomy.js';
import { TENANT_FACT_KEYS, validFactValue, WIZARD_FACT_MAP } from './facts.js';

export type FactSet = Record<string, unknown>;
export type BankOption = {
  key: string;
  label: string;
  /** fatti stabiliti dall'opzione */
  set?: FactSet;
  /** fatti resi ignoti dall'opzione («non so») */
  unknown?: string[];
  /** non si combina con altre opzioni della stessa riga */
  exclusive?: boolean;
  /** l'opzione non applica la mappatura di base della riga */
  ignoreBase?: boolean;
  /** segnale registrato quando l'opzione è scelta (es. contrasto tra risposte, K-02) */
  signal?: string;
};
export type BankRow = {
  id: string;
  text: string;
  /** `choice`: voci chiuse · `date`: una data AAAA-MM-GG o «non so» · `lines`: righe di testo (Q-IMP-01) */
  input: 'choice' | 'date' | 'lines';
  multiple: boolean;
  facts: string[];
  when?: Condition;
  options: BankOption[];
  base?: { set?: FactSet; unknown?: string[] };
  /** la scelta si registra come elenco di voci in questo fatto (domande sulle persone) */
  list?: string;
  technical?: boolean;
};
export type BankCard = {
  id: string;
  priority: number;
  always: boolean;
  askEvenIfKnown: boolean;
  kind: 'single' | 'multi' | 'grid';
  phase: string;
  title: string;
  why: string;
  /** 0.3.5: rimando di legge del «perché» (fuori dal testo) */
  reference: string | null;
  facts: string[];
  when?: Condition;
  rows: BankRow[];
  check?: string;
  /** 0.3.3: `project` = si chiede una volta per tutto il progetto; `use` = per ogni lavoro (dal secondo: «vale lo stesso?») */
  scope: 'project' | 'use';
  /** 0.3.3: nel «vale lo stesso?» la scheda mostra per esteso che cosa si conferma (persone, usi vietati) */
  sameAsDetail: boolean;
};
export type DeductionRule = {
  id: string;
  text: string;
  targets: string[];
  value: 'tri' | 'or' | true | false;
  when?: Condition;
  unknownWhen?: Condition;
  of?: string[];
};
export type DerivedRule = { id: string; text: string; target: string; value: unknown; when: Condition };
export type Bank = {
  version: string;
  source: string;
  cards: BankCard[];
  cardById: Map<string, BankCard>;
  deductions: {
    inputDefaults: { fact: string; empty: Condition }[];
    guard: { id: string; text: string; when: Condition; unknown: string[] };
    rules: DeductionRule[];
  };
  derived: DerivedRule[];
  deferredFacts: Record<string, string>;
  /** testo originale (per l'endpoint del catalogo) */
  raw: unknown;
};

type RawJson = Record<string, any>;

const here = path.dirname(fileURLToPath(import.meta.url));
export const BANK_PATH = path.resolve(here, 'wizard-bank.json');
export const BANK_ARCHIVE_DIR = path.resolve(here, 'banks');

const TRI_LABELS: [string, string, boolean | null][] = [
  ['si', 'sì', true],
  ['no', 'no', false],
  ['non_so', 'non so', null],
];

/** Espande `ref` e `$list` di una condizione della banca. */
function resolveCond(c: any, defs: Record<string, any>, lists: Record<string, unknown[]>, depth = 0): Condition {
  if (depth > 30) throw new Error('definizioni della banca ricorsive');
  if (!c || typeof c !== 'object') throw new Error(`condizione non valida: ${JSON.stringify(c)}`);
  if ('ref' in c) {
    if (!defs[c.ref]) throw new Error(`definizione sconosciuta nella banca: ${c.ref}`);
    return resolveCond(defs[c.ref], defs, lists, depth + 1);
  }
  if ('all' in c) return { all: c.all.map((x: any) => resolveCond(x, defs, lists, depth + 1)) };
  if ('any' in c) return { any: c.any.map((x: any) => resolveCond(x, defs, lists, depth + 1)) };
  if ('not' in c) return { not: resolveCond(c.not, defs, lists, depth + 1) };
  if ('always' in c) return { always: true };
  const out: any = { ...c };
  if (c.value && typeof c.value === 'object' && !Array.isArray(c.value) && '$list' in c.value) {
    const l = lists[c.value.$list];
    if (!l) throw new Error(`elenco sconosciuto nella banca: ${c.value.$list}`);
    out.value = [...l];
  }
  return out as Condition;
}

/** Carica e valida una banca dal suo JSON. Lancia un errore con l'elenco dei problemi se non è valida. */
export function parseBank(json: RawJson): Bank {
  const lists: Record<string, unknown[]> = json.lists ?? {};
  const defs: Record<string, any> = json.definitions ?? {};
  const sets: Record<string, BankOption[]> = json.optionSets ?? {};
  const rc = (c: any) => (c === undefined ? undefined : resolveCond(c, defs, lists));
  const cards: BankCard[] = (json.cards ?? []).map((c: RawJson) => ({
    id: c.id,
    priority: c.priority,
    always: c.always === true,
    askEvenIfKnown: c.askEvenIfKnown === true,
    kind: c.kind,
    phase: c.phase,
    title: c.title,
    why: c.why,
    reference: typeof c.reference === 'string' ? c.reference : null,
    facts: c.facts ?? [],
    when: rc(c.when),
    check: c.check,
    // banche precedenti alla 0.3.3: le schede descrittive del progetto sono quelle di stato e ruolo
    scope: c.scope === 'project' || c.scope === 'use' ? c.scope : ['Q-STA-01', 'Q-IMP-01', 'Q-AI-02', 'Q-ROL-01', 'Q-ROL-04', 'Q-ROL-05', 'Q-GPA-01'].includes(c.id) ? 'project' : 'use',
    sameAsDetail: c.sameAsDetail === true,
    rows: (c.rows ?? []).map((r: RawJson): BankRow => {
      let options: BankOption[] = [];
      let facts: string[] = r.facts ?? [];
      if (r.tri) {
        options = TRI_LABELS.map(([key, label, v]) => (v === null ? { key, label, unknown: [r.tri], exclusive: true } : { key, label, set: { [r.tri]: v } }));
        facts = [r.tri];
      } else if (r.optionSet) {
        const base = sets[r.optionSet];
        if (!base) throw new Error(`insieme di opzioni sconosciuto: ${r.optionSet}`);
        options = [...base.map((o) => ({ ...o })), ...(r.extraOptions ?? [])];
      } else options = r.options ?? [];
      return {
        id: r.id,
        text: r.text,
        input: r.input ?? 'choice',
        multiple: r.multiple === true,
        facts,
        when: rc(r.when),
        options,
        base: r.base,
        list: r.list,
        technical: r.technical === true,
      };
    }),
  }));
  // ordine stabile per priorità (a parità vale l'ordine nel file)
  cards.sort((a, b) => a.priority - b.priority);
  const d = json.deductions ?? {};
  const bank: Bank = {
    version: String(json.version),
    source: String(json.source ?? ''),
    cards,
    cardById: new Map(cards.map((c) => [c.id, c])),
    deductions: {
      inputDefaults: (d.inputDefaults ?? []).map((x: RawJson) => ({ fact: x.fact, empty: rc(x.empty)! })),
      guard: { id: d.guard.id, text: d.guard.text, when: rc(d.guard.when)!, unknown: d.guard.unknown },
      rules: (d.rules ?? []).map((r: RawJson) => ({ ...r, when: rc(r.when), unknownWhen: rc(r.unknownWhen) })),
    },
    derived: (json.derived ?? []).map((r: RawJson) => ({ ...r, when: rc(r.when)! })),
    deferredFacts: json.deferredFacts ?? {},
    raw: json,
  };
  validateBank(bank);
  return bank;
}

const knownKey = (k: string) => WIZARD_FACT_MAP.has(k) || TENANT_FACT_KEYS.includes(k);

/** Validatore della banca (come `validateTaxonomy`): fatti, valori, operatori, chiavi, mappature. */
export function validateBank(b: Bank): void {
  const errors: string[] = [];
  if (!/^\d+\.\d+\.\d+$/.test(b.version)) errors.push(`versione della banca non valida: ${b.version}`);
  const checkCond = (c: Condition | undefined, where: string): void => {
    if (!c) return;
    if ('all' in c) return c.all.forEach((x) => checkCond(x, where));
    if ('any' in c) return c.any.forEach((x) => checkCond(x, where));
    if ('not' in c) return checkCond(c.not, where);
    if ('always' in c) return;
    if ('ref' in c) return void errors.push(`${where}: ref non espanso`);
    if (!knownKey(c.fact)) return void errors.push(`${where}: fatto sconosciuto ${c.fact}`);
    const f = WIZARD_FACT_MAP.get(c.fact);
    if (!f) return;
    const op = c.op;
    if ((op === 'isTrue' || op === 'isFalse') && f.type !== 'boolean') errors.push(`${where}: ${op} su fatto non booleano ${c.fact}`);
    if ((op === 'includesAny' || op === 'countIn' || op === 'contains') && f.type !== 'enumArray') errors.push(`${where}: ${op} su fatto non elenco ${c.fact}`);
    if (op === 'countIn' && !(typeof (c as { min?: unknown }).min === 'number')) errors.push(`${where}: countIn senza min`);
    const vals =
      op === 'in' || op === 'notIn' || op === 'includesAny' || op === 'countIn'
        ? ((c as { value: unknown[] }).value ?? [])
        : op === 'eq' || op === 'neq' || op === 'contains'
          ? [(c as { value?: unknown }).value]
          : [];
    if (f.values) for (const v of vals) if (!f.values.includes(String(v))) errors.push(`${where}: valore ${String(v)} non ammesso per ${c.fact}`);
  };
  const checkSet = (s: FactSet | undefined, where: string) => {
    for (const [k, v] of Object.entries(s ?? {})) {
      if (!WIZARD_FACT_MAP.has(k)) errors.push(`${where}: fatto sconosciuto ${k}`);
      else if (!validFactValue(k, v)) errors.push(`${where}: valore ${JSON.stringify(v)} non ammesso per ${k}`);
    }
  };
  const checkKeys = (ks: string[] | undefined, where: string) => {
    for (const k of ks ?? []) if (!WIZARD_FACT_MAP.has(k)) errors.push(`${where}: fatto sconosciuto ${k}`);
  };
  const ids = new Set<string>();
  for (const c of b.cards) {
    const w = `scheda ${c.id}`;
    if (ids.has(c.id)) errors.push(`${w}: id duplicato`);
    ids.add(c.id);
    if (!/^(Q|CHK)-[A-Z0-9]+(-[A-Za-z0-9]+)*$/.test(c.id)) errors.push(`${w}: id non valido`);
    if (typeof c.priority !== 'number') errors.push(`${w}: priorità mancante`);
    if (!['single', 'multi', 'grid'].includes(c.kind)) errors.push(`${w}: tipo ${c.kind} non valido`);
    if (!c.title || !c.why) errors.push(`${w}: testo o «perché te lo chiedo» mancanti`);
    if (!c.always && !c.when) errors.push(`${w}: né sempre né condizione «Quando»`);
    if (c.kind !== 'grid' && c.rows.length !== 1) errors.push(`${w}: una scheda non a griglia ha una riga sola`);
    checkKeys(c.facts, w);
    checkCond(c.when, w);
    const rowIds = new Set<string>();
    for (const r of c.rows) {
      const rw = `${w}, riga ${r.id}`;
      if (rowIds.has(r.id)) errors.push(`${rw}: id duplicato`);
      rowIds.add(r.id);
      if (!r.text) errors.push(`${rw}: testo mancante`);
      checkKeys(r.facts, rw);
      checkCond(r.when, rw);
      if (r.input === 'date') {
        if (r.facts.length !== 1 || WIZARD_FACT_MAP.get(r.facts[0])?.type !== 'date') errors.push(`${rw}: una riga data stabilisce un solo fatto data`);
        continue;
      }
      if (r.input === 'lines') continue;
      if (r.list) {
        const f = WIZARD_FACT_MAP.get(r.list);
        if (!f || f.type !== 'enumArray') errors.push(`${rw}: elenco ${r.list} non è un fatto a elenco`);
        else for (const o of r.options) if (!f.values!.includes(o.key)) errors.push(`${rw}: voce ${o.key} non ammessa per ${r.list}`);
      }
      if (!r.options.length) errors.push(`${rw}: nessuna opzione`);
      const keys = new Set<string>();
      for (const o of r.options) {
        const ow = `${rw}, opzione ${o.key}`;
        if (!/^[a-z0-9_]+$/.test(o.key)) errors.push(`${ow}: chiave non stabile`);
        if (keys.has(o.key)) errors.push(`${ow}: chiave duplicata`);
        keys.add(o.key);
        if (!o.label) errors.push(`${ow}: etichetta mancante`);
        checkSet(o.set, ow);
        checkKeys(o.unknown, ow);
        // ogni opzione ha una mappatura: propri fatti, la base della riga o l'elenco
        const effect = Object.keys(o.set ?? {}).length > 0 || (o.unknown ?? []).length > 0 || (!!r.base && !o.ignoreBase) || !!r.list;
        if (!effect) errors.push(`${ow}: nessuna mappatura verso i fatti`);
        // «non so» non diventa mai «no»
        if (o.key === 'non_so' && Object.values(o.set ?? {}).some((v) => v === false)) errors.push(`${ow}: «non so» non può produrre «no»`);
        if (o.key === 'non_so' && !r.list && !(o.unknown ?? []).length) errors.push(`${ow}: «non so» deve rendere ignoti dei fatti`);
      }
      checkSet(r.base?.set, `${rw}, base`);
      checkKeys(r.base?.unknown, `${rw}, base`);
    }
  }
  const dd = b.deductions;
  checkCond(dd.guard.when, `deduzione ${dd.guard.id}`);
  checkKeys(dd.guard.unknown, `deduzione ${dd.guard.id}`);
  for (const x of dd.inputDefaults) {
    checkKeys([x.fact], 'ingresso delle deduzioni');
    checkCond(x.empty, 'ingresso delle deduzioni');
  }
  for (const r of dd.rules) {
    const w = `deduzione ${r.id}`;
    checkKeys(r.targets, w);
    checkKeys(r.of, w);
    checkCond(r.when, w);
    checkCond(r.unknownWhen, w);
    if (!['tri', 'or', true, false].includes(r.value as never)) errors.push(`${w}: valore ${String(r.value)} non ammesso`);
    if (r.value !== 'or' && !r.when) errors.push(`${w}: condizione mancante`);
    if (r.value === 'tri' && !r.unknownWhen) errors.push(`${w}: una deduzione a tre valori dichiara quando resta ignota`);
    if (r.value === 'or' && !(r.of ?? []).length) errors.push(`${w}: «or» senza fatti`);
    for (const t of r.targets) if (typeof r.value === 'boolean' && !validFactValue(t, r.value)) errors.push(`${w}: valore non ammesso per ${t}`);
  }
  for (const r of b.derived) {
    checkKeys([r.target], `derivato ${r.id}`);
    checkCond(r.when, `derivato ${r.id}`);
    if (!validFactValue(r.target, r.value)) errors.push(`derivato ${r.id}: valore non ammesso`);
  }
  checkKeys(Object.keys(b.deferredFacts), 'fatti rimandati');
  if (errors.length) throw new Error(`Banca del Wizard non valida (${b.version}):\n- ${errors.join('\n- ')}`);
}

// ------------------------------------------------------------------ registro delle versioni

const BANKS = new Map<string, Bank>();
let currentVersion: string | null = null;

/**
 * Impronte delle banche rilasciate (T-77 applicato alla banca, punto 9 della verifica): una banca si carica solo se
 * il suo contenuto ha l'impronta registrata qui per la sua versione. Cambiare la banca richiede un rilascio che
 * aggiorni anche questa tabella (e la revisione legale delle deduzioni). L'impronta è lo SHA-256 del testo con i
 * fine riga normalizzati a LF (indipendente da Git su Windows).
 */
export const BANK_FINGERPRINTS: Record<string, string> = {
  '0.3.1': '3269622cb59c005324bdb0c6a346ad0e07e7755e795e8470edffdc77d90be6ce',
  '0.3.2': 'e08b9589c6da5e58355668dcbe3dc2778c90f5edbc27c6304c9eb1919752a040',
  // 0.3.3: lavori diversi solo su conferma (Q-IMP-02), ambito delle schede; nessuna regola d'inquadramento cambia
  '0.3.3': '1055b6392f9c7567c658503377de87d8987804db4ce1cd093916074c2f817b27',
  // 0.3.4: art. 5 b bis)/b ter), descrizione della voce allargata (immagini, video, audio; parti intime e atti espliciti
  // senza consenso). Solo un testo: chiavi, condizioni e deduzioni identiche alla 0.3.3
  '0.3.4': '3c9ba7ea77b82c4ab974a1195cf8274b6dfe0a681065aee74484f4a025687434',
  // 0.3.5 (giro 18): solo testi. Il rimando di legge di due «perché» passa nel campo `reference` della scheda e la
  // voce del Wizard è al plurale; chiavi, condizioni e deduzioni identiche alla 0.3.4
  '0.3.5': 'b4b6be37a159e41bdb0a2b67476a57bacec364097411446bf667895c73e7065e',
};

export function bankFingerprint(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

/** Legge, verifica l'impronta e valida una banca da file. */
export function loadBankFile(file: string): Bank {
  const text = readFileSync(file, 'utf8');
  const b = parseBank(JSON.parse(text));
  const expected = BANK_FINGERPRINTS[b.version];
  const got = bankFingerprint(text);
  if (!expected) throw new Error(`Banca del Wizard ${b.version} (${path.basename(file)}) senza impronta registrata: non si carica`);
  if (expected !== got) throw new Error(`Banca del Wizard ${b.version} (${path.basename(file)}) alterata: impronta ${got} diversa da quella registrata`);
  return b;
}

function loadAll(): void {
  if (currentVersion) return;
  const cur = loadBankFile(process.env.WIZARD_BANK_PATH || BANK_PATH);
  BANKS.set(cur.version, cur);
  currentVersion = cur.version;
  if (existsSync(BANK_ARCHIVE_DIR)) {
    for (const f of readdirSync(BANK_ARCHIVE_DIR)) {
      if (!/^wizard-bank-.+\.json$/.test(f)) continue;
      const b = loadBankFile(path.join(BANK_ARCHIVE_DIR, f));
      if (!BANKS.has(b.version)) BANKS.set(b.version, b);
    }
  }
}

/** Banca in uso per le nuove sessioni. */
export function currentBank(): Bank {
  loadAll();
  return BANKS.get(currentVersion!)!;
}

/** Banca di una versione registrata su una sessione (null se non più disponibile). */
export function bankVersion(version: string): Bank | null {
  loadAll();
  return BANKS.get(version) ?? null;
}

/** Solo test: registra una banca e, se richiesto, la rende quella corrente. */
export function registerBankForTests(b: Bank, makeCurrent = false): () => void {
  loadAll();
  const prev = currentVersion;
  BANKS.set(b.version, b);
  if (makeCurrent) currentVersion = b.version;
  return () => {
    currentVersion = prev;
    if (b.version !== prev) BANKS.delete(b.version);
  };
}
