/**
 * Caricamento e validazione del catalogo `docs/analisi/tassonomia.json` (doc 02 §2.3, passo 1):
 * codici univoci; ogni `ref`, `fact`, controllo, tipo di evidenza, fonte e preset deve esistere;
 * i valori nelle condizioni `eq/neq/in/notIn/contains` devono stare nel vocabolario dei fatti.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | { ref: string }
  | { always: true }
  | { fact: string; op: 'isTrue' | 'isFalse' | 'eq' | 'neq' | 'in' | 'notIn' | 'contains'; value?: unknown }
  /**
   * Operatori aggiunti per la banca del Wizard (doc 08-wizard/08 §3, A0.2):
   * - `includesAny`: l'elenco di voci contiene almeno una delle voci indicate (ignoto se l'elenco è ignoto);
   * - `countIn`: l'elenco contiene almeno `min` voci tra quelle indicate (ignoto se l'elenco è ignoto);
   * - `known` / `unknown`: il fatto è stabilito o no. Sono a DUE valori (mai ignoti): servono a scrivere
   *   come dato condizioni del tipo «il fatto non è ancora noto oppure è falso».
   */
  | { fact: string; op: 'includesAny'; value: unknown[] }
  | { fact: string; op: 'countIn'; value: unknown[]; min: number }
  | { fact: string; op: 'known' | 'unknown' };

export type ProfileFact = { key: string; type: 'boolean' | 'enum' | 'enumArray'; values?: string[]; description: string };
export type AppliesFrom = { date: string; note?: string } | { preset: string; note?: string };
export type Preset = { byFact: string; values: Record<string, string>; default: string };

export type CatalogRequirement = {
  code: string;
  framework: string;
  reference: { act: string; article?: string; paragraph?: string; points?: string[]; related?: string[] };
  title: string;
  summary: string;
  addressee: string;
  phase: string;
  appliesFrom: AppliesFrom;
  applicability: Condition;
  controls: string[];
  verification: { status: string; sourceId: string | null; note?: string };
  blocking?: string;
  note?: string;
  mvp: number;
};

export type CatalogControl = {
  code: string;
  title: string;
  description: string;
  defaultOwnerRole: string;
  frequency: string;
  testMethod: string;
  evidenceTypes: { code: string; mandatory: boolean }[];
  lightMode: string;
};

export type CatalogEvidenceType = { code: string; name: string; description: string; defaultValidityMonths: number | null; reviewerRole: string };

export type Taxonomy = {
  schemaVersion: string;
  taxonomyVersion: string;
  rulesVersion: string;
  sources: { id: string }[];
  profileFacts: ProfileFact[];
  definitions: Record<string, Condition>;
  appliesFromPresets: Record<string, Preset>;
  frameworks: { code: string; name: string }[];
  evidenceTypes: CatalogEvidenceType[];
  controls: CatalogControl[];
  requirements: CatalogRequirement[];
};

const here = path.dirname(fileURLToPath(import.meta.url));
/** Percorso predefinito: il catalogo mantenuto dall'analisi (`docs/analisi/tassonomia.json`). */
export const DEFAULT_TAXONOMY_PATH = path.resolve(here, '../../../docs/analisi/tassonomia.json');

const SUPPORTED_SCHEMA_MAJOR = 1;

export function loadTaxonomy(file = process.env.CATALOG_PATH || DEFAULT_TAXONOMY_PATH): Taxonomy {
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Taxonomy;
  validateTaxonomy(raw);
  return raw;
}

export function validateTaxonomy(t: Taxonomy): void {
  const errors: string[] = [];
  const major = Number(String(t.schemaVersion).split('.')[0]);
  if (!Number.isFinite(major) || major > SUPPORTED_SCHEMA_MAJOR) errors.push(`schemaVersion ${t.schemaVersion} non supportata`);
  const dup = (list: { code: string }[], what: string) => {
    const seen = new Set<string>();
    for (const x of list) {
      if (seen.has(x.code)) errors.push(`${what} duplicato: ${x.code}`);
      seen.add(x.code);
    }
    return seen;
  };
  const evt = dup(t.evidenceTypes, 'tipo di evidenza');
  const ctl = dup(t.controls, 'controllo');
  dup(t.requirements, 'requisito');
  const facts = new Map(t.profileFacts.map((f) => [f.key, f]));
  const fw = new Set(t.frameworks.map((f) => f.code));
  const sources = new Set(t.sources.map((s) => s.id));

  const checkCond = (c: Condition, where: string): void => {
    if ('all' in c) return c.all.forEach((x) => checkCond(x, where));
    if ('any' in c) return c.any.forEach((x) => checkCond(x, where));
    if ('not' in c) return checkCond(c.not, where);
    if ('ref' in c) {
      if (!t.definitions[c.ref]) errors.push(`${where}: ref sconosciuto ${c.ref}`);
      return;
    }
    if ('always' in c) return;
    const f = facts.get(c.fact);
    if (!f) return void errors.push(`${where}: fatto sconosciuto ${c.fact}`);
    if (c.op === 'known' || c.op === 'unknown') return;
    const vals =
      c.op === 'in' || c.op === 'notIn' || c.op === 'includesAny' || c.op === 'countIn'
        ? (c.value as unknown[])
        : c.op === 'isTrue' || c.op === 'isFalse'
          ? []
          : [(c as { value?: unknown }).value];
    if ((c.op === 'includesAny' || c.op === 'countIn') && f.type !== 'enumArray') errors.push(`${where}: ${c.op} su fatto non enumArray ${c.fact}`);
    if ((c.op === 'isTrue' || c.op === 'isFalse') && f.type !== 'boolean') errors.push(`${where}: ${c.op} su fatto non booleano ${c.fact}`);
    if (c.op === 'contains' && f.type !== 'enumArray') errors.push(`${where}: contains su fatto non enumArray ${c.fact}`);
    if (f.values) for (const v of vals) if (!f.values.includes(String(v))) errors.push(`${where}: valore ${String(v)} non ammesso per ${c.fact}`);
  };
  for (const [name, def] of Object.entries(t.definitions)) checkCond(def, `definizione ${name}`);
  for (const c of t.controls) for (const e of c.evidenceTypes) if (!evt.has(e.code)) errors.push(`controllo ${c.code}: tipo di evidenza ${e.code} assente`);
  for (const r of t.requirements) {
    if (!fw.has(r.framework)) errors.push(`requisito ${r.code}: framework ${r.framework} assente`);
    if (!r.controls?.length) errors.push(`requisito ${r.code}: nessun controllo`);
    for (const c of r.controls ?? []) if (!ctl.has(c)) errors.push(`requisito ${r.code}: controllo ${c} assente`);
    if (r.verification?.sourceId && !sources.has(r.verification.sourceId)) errors.push(`requisito ${r.code}: fonte ${r.verification.sourceId} assente`);
    if ('preset' in r.appliesFrom && !t.appliesFromPresets[r.appliesFrom.preset]) errors.push(`requisito ${r.code}: preset ${r.appliesFrom.preset} assente`);
    checkCond(r.applicability, `requisito ${r.code}`);
  }
  for (const [name, p] of Object.entries(t.appliesFromPresets)) if (!facts.has(p.byFact)) errors.push(`preset ${name}: fatto ${p.byFact} assente`);
  if (errors.length) throw new Error(`Catalogo non valido:\n- ${errors.join('\n- ')}`);
}

/** Riferimento leggibile, es. "AI Act art. 26(2)", "GDPR art. 35". */
export function formatReference(r: CatalogRequirement): string {
  const act = r.framework === 'AI_ACT' ? 'AI Act' : r.framework === 'GDPR' ? 'GDPR' : r.reference.act;
  if (!r.reference.article) return act;
  return `${act} art. ${r.reference.article}${r.reference.paragraph ? `(${r.reference.paragraph})` : ''}`;
}

/** Controlli che rendono operante la sorveglianza umana (componente `human_oversight` dello score). */
export const OVERSIGHT_CONTROLS = new Set(['CTL-HO-01', 'CTL-HO-02']);
