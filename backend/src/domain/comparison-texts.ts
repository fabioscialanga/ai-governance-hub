/**
 * Testi e costanti del «Confronto» (contratto conf-0.1.0). Testi generati alla fonte, in parole semplici: a schermo si
 * dice sempre «confronto» (la chiave tecnica del presidio resta `benchmark`, mai nei testi).
 */
export const COMPARISON_MODULE = 'benchmark';
export const COMPARISON_FEATURE = 'internal_comparison';
/** Chi legge la pagina (gli altri ruoli: 403). I responsabili di impiego no: non si mettono in fila i colleghi. */
export const COMPARISON_READERS = ['caio', 'compliance', 'auditor', 'board'] as const;
/** Chi imposta, alza o propone di abbassare un riferimento. */
export const COMPARISON_SETTERS = ['caio', 'compliance'] as const;
/** Categoria dell'attività di decisione di un abbassamento (registro delle decisioni, `acts.ts`). */
export const LOWERING_CATEGORY = 'comparison_reference_lowering';
export const LOWERING_DUE_DAYS = 7;

/** SoD-CON-3: soglia di un gruppo visibile. */
export const MIN_SYSTEMS = 3;
export const MIN_OWNERS = 2;
/** Trimestri passati mostrati al più (parametro `periods`). */
export const DEFAULT_PERIODS = 4;
export const MAX_PERIODS = 8;

/** Regole dell'indicatore separato «impieghi pienamente documentati» (le altre seguono la versione dell'indicatore di governance). */
export const DOCUMENTED_RULES = 'documented-1.0.0';

export const INDICATOR_KEYS = ['inventory', 'risk_approved', 'requirements_covered', 'human_oversight', 'fully_documented'] as const;
export type IndicatorKey = (typeof INDICATOR_KEYS)[number];
export const INDICATOR_LABELS: Record<IndicatorKey, string> = {
  inventory: 'Impieghi censiti sugli attesi',
  risk_approved: 'Classificazione e rischio approvati',
  requirements_covered: 'Requisiti coperti da prova valida',
  human_oversight: 'Sorveglianza umana definita e operante',
  fully_documented: 'Impieghi pienamente documentati',
};

export const GROUP_KEYS = ['category', 'risk_level', 'lifecycle', 'sourcing', 'area'] as const;
export type GroupBy = (typeof GROUP_KEYS)[number];
export const GROUP_LABELS: Record<GroupBy, string> = {
  category: 'Categoria AI Act',
  risk_level: 'Livello di rischio',
  lifecycle: 'Fase',
  sourcing: 'Fornitore interno o esterno',
  area: 'Area',
};
/** Valori di ogni criterio nell'ordine fisso dell'elenco (mai per valore). L'area è in ordine alfabetico. */
export const GROUP_VALUES: Record<Exclude<GroupBy, 'area'>, [string, string][]> = {
  category: [
    ['prohibited', 'Pratica vietata'],
    ['high_risk', 'Alto rischio'],
    ['annex_iii_not_high_risk', 'Uso sensibile, non ad alto rischio'],
    ['transparency_only', 'Solo obblighi di trasparenza'],
    ['minimal', 'Rischio minimo'],
    ['out_of_scope', 'Fuori dall’AI Act'],
    ['unclassified', 'Da classificare'],
  ],
  risk_level: [
    ['high', 'Rischio alto'],
    ['medium', 'Rischio medio'],
    ['low', 'Rischio basso'],
    ['none', 'Senza livello'],
  ],
  lifecycle: [
    ['draft', 'In bozza'],
    ['pilot', 'In sperimentazione'],
    ['onboarding', 'In avvio'],
    ['active', 'In esercizio'],
    ['suspended', 'Sospeso'],
  ],
  sourcing: [
    ['internal', 'Sviluppato internamente'],
    ['external', 'Di un fornitore esterno'],
    ['unknown', 'Non indicato'],
  ],
};
export const OTHERS_KEY = 'others';
export const OTHERS_LABEL = 'Altri';
export const AREA_NONE_LABEL = 'Area non indicata';

export const KIND_LABELS = { internal_target: 'Obiettivo interno (dichiarato)', external_cited: 'Valore di una fonte esterna (dichiarato, non verificato dalla piattaforma)' } as const;

export const BOUNDARY_TEXT = 'Confronto interno: nessun dato esce dall’organizzazione e nessun dato di altre organizzazioni è usato. Il confronto con organizzazioni simili è in arrivo.';
export const NOTICE_TEXT = 'Il confronto è un riferimento, non un obiettivo da battere: un numero che migliora senza che il presidio migliori non serve.';
export const WHY_TEXT = 'Guardarsi nel tempo e tra gruppi di impieghi mostra dove il governo regge e dove no, senza confrontarsi con chi lavora in condizioni diverse.';
export const GROUPS_NOTE = `I gruppi con meno di ${MIN_SYSTEMS} impieghi o un solo responsabile confluiscono in «${OTHERS_LABEL}».`;
export const GROUPS_TOO_FEW = `Troppo pochi impieghi per confrontare gruppi senza riconoscere le persone: servono almeno ${MIN_SYSTEMS} impieghi e ${MIN_OWNERS} responsabili per gruppo.`;
export const VALUE_HIDDEN = 'Troppo pochi impieghi in questo gruppo per mostrare il valore senza riconoscere le persone.';
export const ONE_SNAPSHOT = 'Serve almeno un altro trimestre per confrontare nel tempo.';

const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
/** «17 dicembre 2026». */
export function dayText(d: string): string {
  const [y, m, g] = d.slice(0, 10).split('-').map(Number);
  return `${g} ${MONTHS[m - 1]} ${y}`;
}
/** 81 → «81%», 81.5 → «81,5%». */
export const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Number.isInteger(v) ? v : v.toFixed(1).replace('.', ',')}%`);

export const ROLE_TEXT: Record<string, string> = { caio: 'CAIO', compliance: 'Compliance', board: 'vertice', auditor: 'auditor' };

/** Frase di un indicatore (modelli fissi del contratto, §9). */
export function indicatorSentence(o: {
  value: number | null;
  previous: { value: number | null; comparable: boolean } | null;
  reference: { kind: 'internal_target' | 'external_cited'; value: number; sourceText: string | null } | null;
}): string {
  if (o.value === null) return 'Non ancora calcolabile: nessun impiego rientra in questo indicatore.';
  let s: string;
  if (o.previous && !o.previous.comparable) s = `${pct(o.value)}: non confrontabile con lo scorso trimestre perché le regole di calcolo sono cambiate`;
  else if (o.previous && o.previous.value !== null) s = `${pct(o.value)}, era ${pct(o.previous.value)} tre mesi fa`;
  else s = `${pct(o.value)}`;
  if (o.reference?.kind === 'internal_target') return `${s}; il vostro obiettivo interno è ${pct(o.reference.value)}.`;
  if (o.reference?.kind === 'external_cited') return `${s}; una fonte esterna citata da voi indica ${pct(o.reference.value)} (${o.reference.sourceText ?? 'fonte non indicata'}): valore dichiarato, non verificato dalla piattaforma.`;
  return `${s}.`;
}
