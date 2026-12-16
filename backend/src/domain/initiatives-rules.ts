/**
 * Iniziative e valore (contratto ini-0.1.0): costanti, etichette, testi in parole semplici e funzioni pure. Nessuna
 * scrittura qui: le scritture stanno in `initiatives-service.ts`, le letture in `initiatives-view.ts`, le regole su chi
 * fa che cosa nel punto unico (`policy.decideValueAct`, `policy.pickInitiativeAssignee`).
 */
import crypto from 'node:crypto';

export const MODULE = 'value';

export const COST_CATEGORIES = ['compute', 'licences_services', 'data', 'people_consulting', 'integration', 'operations', 'decommissioning', 'compliance'] as const;
export type CostCategory = (typeof COST_CATEGORIES)[number];
export const CATEGORY_LABEL: Record<CostCategory, string> = {
  compute: 'Calcolo e infrastruttura',
  licences_services: 'Licenze e servizi',
  data: 'Dati',
  people_consulting: 'Persone e consulenze',
  integration: 'Integrazione',
  operations: 'Gestione e manutenzione',
  decommissioning: 'Dismissione e uscita',
  compliance: 'Conformità e controlli',
};

export const STATUSES = ['draft', 'awaiting_decision', 'approved', 'in_review', 'stopped', 'rejected'] as const;
export type InitiativeStatus = (typeof STATUSES)[number];
export const STATUS_LABEL: Record<InitiativeStatus, string> = {
  draft: 'In preparazione',
  awaiting_decision: 'In attesa di decisione',
  approved: 'Approvata',
  in_review: 'In riesame',
  stopped: 'Fermata',
  rejected: 'Non approvata',
};
export const ORIGINS = ['planned', 'wizard', 'shadow_ai', 'registry'] as const;
export const ORIGIN_LABEL: Record<(typeof ORIGINS)[number], string> = {
  planned: 'Proposta direttamente',
  wizard: 'Dal Wizard',
  shadow_ai: 'Da un uso non autorizzato',
  registry: 'Dal registro degli impieghi',
};
export const FAMILY_LABEL: Record<string, string> = { operational: 'Operativo', economic: 'Economico', qualitative: 'Qualitativo' };
export const METHOD_LABEL: Record<string, string> = {
  control_group: 'Confronto con un gruppo che non usa l’AI',
  adjusted_periods: 'Confronto tra periodi, corretto per i volumi',
  expert_estimate: 'Stima di esperti',
};
export const NATURE_LABEL: Record<string, string> = { one_off: 'Una tantum', recurring: 'Ricorrente' };
export const KIND_LABEL: Record<string, string> = { planned: 'Previsto', actual: 'Sostenuto' };
export const SOURCE_LABEL: Record<string, string> = { estimate: 'Stima', contract: 'Contratto', internal_time: 'Tempo interno', exit_plan: 'Piano d’uscita del fornitore', import: 'Importazione' };
export const PROVENANCE_LABEL: Record<string, string> = { fact: 'fatto', estimate: 'stima' };
export const AGGREGATION_LABEL: Record<string, string> = { organisation: 'Organizzazione', org_unit: 'Ufficio', process: 'Processo' };
export const OUTCOME_LABEL: Record<string, string> = {
  approve: 'Approva e congela il pacchetto',
  defer: 'Rinvia: manca un elemento',
  reject: 'Non approvare',
  continue: 'Prosegui',
  correct: 'Correggi',
  downsize: 'Ridimensiona',
  stop: 'Ferma',
};
export const PROSPECTIVE_LABEL: Record<string, string> = { yes: 'Sì', yes_smaller: 'Sì, più piccola', no: 'No' };
export const ROLE_LABEL: Record<string, string> = {
  caio: 'CAIO',
  compliance: 'Compliance',
  procurement: 'Acquisti',
  board: 'vertice',
  security: 'Security',
  hr: 'HR',
  auditor: 'auditor',
  system_owner: 'responsabile d’impiego',
};

/** Attività del presidio (categoria → tipo). Le decisioni si prendono dalla scheda dell'iniziativa, mai da `/tasks/:id/decision`. */
export const TASK_CATEGORIES = ['initiative_approval', 'initiative_baseline', 'benefit_measurement', 'initiative_review'] as const;
export const SUBJECT_TYPE = 'initiative';

/** Chi propone (ruoli). Il responsabile d'impiego solo sui propri impieghi. */
export const PROPOSER_ROLES = ['caio', 'compliance', 'procurement', 'system_owner', 'security', 'hr'];
/** Chi vede tutte le iniziative con le righe di costo. */
export const FULL_READERS = ['caio', 'compliance', 'procurement', 'auditor'];
/** Chi scrive costi sostenuti e rettifiche al ribasso di costi sostenuti. */
export const ACTUAL_COST_WRITERS = ['caio', 'procurement', 'compliance'];
export const CAPACITY_WRITERS = ['caio', 'procurement'];

/** Impostazioni predefinite (contratto §6.8). */
export const DEFAULT_SETTINGS = { internalDayRateEur: 400, horizonYears: 3, minMonthsBeforeMeasure: 3, benefitTolerancePct: 10 };

/**
 * «Metrica di sola attività tecnica» (contratto §8.2): elenco chiuso di parole. Una metrica fatta SOLO di queste parole
 * (accessi, chiamate, sessioni…) non è un beneficio: «Numero di accessi mensili» no, «Chiamate per lo stato della
 * spedizione» sì (dice che cosa cambia nel lavoro).
 */
const TECH_WORDS = new Set([
  'numero', 'n', 'di', 'del', 'dei', 'degli', 'delle', 'della', 'al', 'alla', 'allo', 'ai', 'agli', 'alle', 'il', 'lo', 'la', 'i', 'gli', 'le', 'per', 'e',
  'accessi', 'accesso', 'chiamate', 'chiamata', 'api', 'login', 'sessioni', 'sessione', 'richieste', 'richiesta', 'token', 'query', 'clic', 'click',
  'utilizzi', 'utilizzo', 'uso', 'usi', 'utenti', 'utente', 'attivi', 'attivo', 'sistema', 'modello', 'servizio', 'piattaforma', 'strumento',
  'mensili', 'mensile', 'giornalieri', 'giornaliero', 'settimanali', 'settimanale', 'annui', 'annuali', 'totale', 'totali', 'mese', 'giorno', 'settimana', 'anno',
]);
const ACTIVITY_WORDS = new Set(['accessi', 'accesso', 'chiamate', 'chiamata', 'login', 'sessioni', 'sessione', 'richieste', 'richiesta', 'token', 'query', 'clic', 'click', 'utilizzi', 'utilizzo', 'uso', 'usi', 'utenti']);
export function isTechnicalActivityMetric(metric: string): boolean {
  const words = metric
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !/^\d+$/.test(w));
  return words.length > 0 && words.some((w) => ACTIVITY_WORDS.has(w)) && words.every((w) => TECH_WORDS.has(w));
}

/** Effetto atteso (miglioramento promesso) di un beneficio: dal valore di partenza all'obiettivo, nel verso del «meglio». */
export function expectedEffect(direction: string, baseline: number | null, target: number): number | null {
  if (baseline === null) return null;
  return direction === 'decrease' ? baseline - target : target - baseline;
}
/** Percentuale dell'obiettivo raggiunta (intera, mai senza base). */
export function pctOfTarget(effect: number | null, expected: number | null): number | null {
  if (effect === null || expected === null || expected <= 0) return null;
  return Math.round((effect / expected) * 100);
}

/** Euro con due decimali, sempre come numero. */
export const eur = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;
/** «182.000 €» per i testi. */
export const eurText = (v: number) => `${new Intl.NumberFormat('it-IT', { maximumFractionDigits: v % 1 ? 2 : 0, minimumFractionDigits: v % 1 ? 2 : 0 }).format(v)} €`;
export const numText = (v: number) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: 2 }).format(v);

const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
/** «14 ottobre 2025». */
export function longDate(day: string | null | undefined): string {
  if (!day) return '';
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
const ORDINAL = ['primo', 'secondo', 'terzo', 'quarto'];
/** «2025-Q3» → «terzo trimestre 2025»; «2026-03» → «marzo 2026»; altrimenti com'è. */
export function periodText(p: string | null | undefined): string {
  if (!p) return '';
  const q = /^(\d{4})-Q([1-4])$/.exec(p);
  if (q) return `${ORDINAL[Number(q[2]) - 1]} trimestre ${q[1]}`;
  const m = /^(\d{4})-(\d{2})$/.exec(p);
  if (m) return `${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  return p;
}

/** Testo «che cosa succede dopo» per stato (contratto §9). */
export function whatHappensNextText(o: {
  status: InitiativeStatus;
  deciderName?: string | null;
  deciderRole?: string | null;
  dueDate?: string | null;
  nextMeasureOn?: string | null;
  measurerRole?: string | null;
}): string {
  const who = o.deciderName ? `${o.deciderName}${o.deciderRole ? ` (${ROLE_LABEL[o.deciderRole] ?? o.deciderRole})` : ''}` : 'chi il sistema sceglie tra chi non è parte in causa';
  switch (o.status) {
    case 'draft':
      return `Quando le otto voci di costo e il valore di partenza sono completi, invii il caso: lo decide ${who}.`;
    case 'awaiting_decision':
      return `${o.deciderName ?? 'Chi decide'} decide${o.dueDate ? ` entro il ${longDate(o.dueDate)}` : ''}. Se approva, obiettivo e valore di partenza si fissano e non si cambiano più.`;
    case 'approved':
      return `Il ${longDate(o.nextMeasureOn) || 'giorno fissato'} ${o.measurerRole ? ROLE_LABEL[o.measurerRole] ?? o.measurerRole : 'una persona che non ha proposto l’iniziativa'} registrerà la misura. Fino ad allora non serve fare nulla.`;
    case 'in_review':
      return `${o.deciderName ?? 'Chi decide'} sceglie se proseguire, correggere, ridimensionare o fermare. I costi già spesi non contano per questa scelta.`;
    case 'stopped':
      return 'L’iniziativa è ferma. Gli impieghi collegati non si spengono da soli: ne valutano il ritiro i loro responsabili.';
    case 'rejected':
      return 'Non approvata. Resta nel registro; per riproporla serve una nuova iniziativa.';
  }
}

/* ------------------------------------------------------------------------------------------------ gate dell'invio */

export type GateWorld = {
  objectiveText: string;
  withoutAi: string | null;
  proposedBy: string;
  costs: { category: string; kind: string; amountEur: number; countsNow: boolean }[];
  zeroReasons: Set<string>;
  benefits: { id: string; metric: string; isPrimary: boolean; targetValue: number; direction: string; firstMeasureOn: string; measuredOnStaff: boolean; baselineValue: number | null; baselineRecordedBy: string | null; declaredBy: string }[];
  vendorWithoutExitPlan: string[];
  prohibitedSystems: string[];
  staffCollectionActive: boolean;
  minMonths: number;
  earliestMeasureOn: string;
};
export type GateCheck = { key: string; label: string; satisfied: boolean; detail: string | null };

/** Le dieci condizioni dell'invio e dell'approvazione (contratto §8.2), tutte non condizionabili. */
export function gateChecks(w: GateWorld): GateCheck[] {
  const planned = (c: string) => w.costs.some((x) => x.kind === 'planned' && x.countsNow && x.category === c);
  const missingCats = COST_CATEGORIES.filter((c) => !planned(c) && !w.zeroReasons.has(c));
  const primary = w.benefits.filter((b) => b.isPrimary);
  const noBaseline = w.benefits.filter((b) => b.baselineValue === null);
  const notImproving = w.benefits.filter((b) => b.baselineValue !== null && (expectedEffect(b.direction, b.baselineValue, b.targetValue) ?? 0) <= 0);
  const byProposer = w.benefits.filter((b) => b.baselineRecordedBy && (b.baselineRecordedBy === w.proposedBy || b.baselineRecordedBy === b.declaredBy));
  const early = w.benefits.filter((b) => b.firstMeasureOn < w.earliestMeasureOn);
  const staff = w.benefits.some((b) => b.measuredOnStaff);
  const exitOk = (planned('decommissioning') || w.zeroReasons.has('decommissioning')) && w.vendorWithoutExitPlan.length === 0;
  const out: GateCheck[] = [
    { key: 'objective', label: 'Obiettivo scritto', satisfied: w.objectiveText.trim().length >= 10, detail: null },
    { key: 'without_ai', label: 'Detto che cosa faremmo senza AI', satisfied: !!w.withoutAi && w.withoutAi.trim().length >= 10, detail: w.withoutAi ? null : 'Scrivi che cosa faremmo senza AI.' },
    {
      key: 'eight_categories',
      label: 'Ogni voce di costo ha una stima o un motivo per lo zero',
      satisfied: missingCats.length === 0,
      detail: missingCats.length ? `Mancano: ${missingCats.map((c) => CATEGORY_LABEL[c]).join(', ')}.` : null,
    },
    {
      key: 'exit_cost',
      label: 'Costo di uscita stimato o motivato a zero',
      satisfied: exitOk,
      detail: exitOk
        ? null
        : w.vendorWithoutExitPlan.length
          ? `Manca il piano d’uscita del fornitore: ${w.vendorWithoutExitPlan.join(', ')}.`
          : 'Stima la voce «Dismissione e uscita» o scrivi perché è a zero.',
    },
    {
      key: 'primary_benefit',
      label: 'Un beneficio principale con obiettivo e data di misura',
      satisfied: primary.length === 1,
      detail: primary.length === 1 ? null : primary.length === 0 ? 'Indica quale beneficio è il principale.' : 'Il beneficio principale è uno solo.',
    },
    {
      key: 'baseline_ready',
      label: 'Valore di partenza registrato per ogni beneficio',
      satisfied: w.benefits.length > 0 && noBaseline.length === 0 && notImproving.length === 0,
      detail: w.benefits.length === 0
        ? 'Aggiungi almeno il beneficio principale.'
        : noBaseline.length
          ? `Manca il valore di partenza di: ${noBaseline.map((b) => `«${b.metric}»`).join(', ')}.`
          : notImproving.length
            ? `L’obiettivo non migliora il valore di partenza di: ${notImproving.map((b) => `«${b.metric}»`).join(', ')}.`
            : null,
    },
    {
      key: 'baseline_by_other',
      label: 'Valore di partenza rilevato da chi non ha proposto',
      satisfied: byProposer.length === 0,
      detail: byProposer.length ? 'Il valore di partenza va rilevato da un’altra persona.' : null,
    },
    {
      key: 'measure_date',
      label: `Prima misura almeno ${w.minMonths} ${w.minMonths === 1 ? 'mese' : 'mesi'} dopo l’approvazione`,
      satisfied: w.benefits.length > 0 && early.length === 0,
      detail: early.length ? `La prima misura non può essere prima del ${longDate(w.earliestMeasureOn)}: ${early.map((b) => `«${b.metric}»`).join(', ')}.` : null,
    },
    {
      key: 'no_prohibited_use',
      label: 'Nessun impiego collegato classificato come uso vietato dal Wizard',
      satisfied: w.prohibitedSystems.length === 0,
      detail: w.prohibitedSystems.length ? `Uso vietato: ${w.prohibitedSystems.join(', ')}.` : null,
    },
  ];
  if (staff) {
    out.push({
      key: 'staff_collection',
      label: 'Scheda di rilevazione sulle misure del lavoro attiva',
      satisfied: w.staffCollectionActive,
      detail: w.staffCollectionActive ? null : 'Misuri tempi o carichi di lavoro: serve la scheda di rilevazione attiva, firmata da HR e dal DPO.',
    });
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------ pacchetto congelato */

export type FrozenPackage = {
  code: string;
  objectiveText: string;
  withoutAi: string;
  processName: string;
  horizonYears: number;
  systems: string[];
  plannedCosts: { category: string; nature: string; period: string; amountEur: number; internalDays: number | null; rateEur: number | null; afterRetirement: boolean }[];
  zeroReasons: { category: string; reason: string }[];
  benefits: {
    id: string;
    family: string;
    metric: string;
    unit: string;
    definition: string;
    direction: string;
    targetValue: number;
    comparisonMethod: string;
    comparisonNote: string | null;
    firstMeasureOn: string;
    measuredOnStaff: boolean;
    realisingDecision: string | null;
    baselineValue: number | null;
    baselinePeriod: string | null;
    baselineSource: string | null;
    isPrimary: boolean;
  }[];
};
/** JSON canonico (chiavi ordinate) → SHA-256: la stessa scheda dà sempre la stessa impronta. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(',')}}`;
}
export const packageHash = (p: FrozenPackage) => crypto.createHash('sha256').update(canonicalJson(p)).digest('hex');
