/**
 * Catalogo dei requisiti usato dalle regole d'inquadramento del Wizard: le regole di applicabilità di
 * `tassonomia.json` con i riferimenti già espansi (stesso linguaggio di `domain/applicability.ts`).
 */
import { expandRefs } from '../../domain/applicability.js';
import { formatReference, loadTaxonomy, type Condition, type Preset, type Taxonomy } from '../../catalog/taxonomy.js';

export type CatalogReq = {
  code: string;
  phase: string;
  applicability: Condition;
  appliesFrom: { date?: string; preset?: Preset };
  /** testi e tipi di evidenza (per l'elenco dei documenti «più avanti», 0.6.1) */
  title: string;
  reference: string;
  evidence: string[];
};
export type WizardCatalog = { taxonomyVersion: string; rulesVersion: string; requirements: CatalogReq[]; byCode: Map<string, CatalogReq> };

export function buildCatalog(t: Taxonomy): WizardCatalog {
  const ctl = new Map(t.controls.map((c) => [c.code, c]));
  const requirements = t.requirements.map((r) => ({
    code: r.code,
    phase: r.phase,
    applicability: expandRefs(r.applicability, t.definitions),
    appliesFrom: 'preset' in r.appliesFrom ? { preset: t.appliesFromPresets[r.appliesFrom.preset] } : { date: r.appliesFrom.date },
    title: r.title,
    reference: formatReference(r),
    evidence: [...new Set(r.controls.flatMap((c) => (ctl.get(c)?.evidenceTypes ?? []).map((e) => e.code)))],
  }));
  return { taxonomyVersion: t.taxonomyVersion, rulesVersion: t.rulesVersion, requirements, byCode: new Map(requirements.map((r) => [r.code, r])) };
}

let cached: WizardCatalog | null = null;
export function wizardCatalog(): WizardCatalog {
  if (!cached) cached = buildCatalog(loadTaxonomy());
  return cached;
}
