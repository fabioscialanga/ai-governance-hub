/**
 * Presidio Fornitori: vocabolario e regole PURE (nessun accesso ai dati), dalla specifica
 * `docs/analisi/09-mvp2/03-fornitori.md` §2. Tutto ciò che è «calcolato» qui lo calcola solo il server (SEC-17, SEC-20).
 */
import { addDays, addMonths } from '../util/dates.js';
import type { Exclusion, Threshold } from '../db/schema-vendors.js';

export const VENDOR_KINDS = ['model_provider', 'saas_vendor', 'integrator', 'cloud', 'other'] as const;
export const CRITICALITY = ['high', 'medium', 'low'] as const;
export const VENDOR_STATUSES = ['candidate', 'active', 'exiting', 'exited', 'rejected'] as const;
export const LINK_ROLES = ['solution_provider', 'model_provider', 'hosting', 'integrator'] as const;
export const PHASES = ['initial', 'new_use', 'periodic', 'renewal'] as const;
export const ANSWERS = ['yes', 'partial', 'no', 'not_applicable', 'no_answer'] as const;
export const RELIABILITY = ['A', 'B', 'C', 'D'] as const;
export const VERIFIABILITY = ['direct', 'third_party_by_vendor', 'third_party_by_us', 'questionnaire_and_own_tests', 'none'] as const;
export const DIMENSIONS = ['technical', 'legal_documents', 'security', 'data_use', 'data_provenance', 'subprocessors_transfers', 'change_and_exit'] as const;
export const DIMENSION_VALUES = ['adequate', 'gaps', 'inadequate', 'not_assessed'] as const;
export const CLAUSE_FAMILIES = ['change_notice', 'audit_rights', 'security_incident_notice', 'service_levels', 'exit', 'documentation_cooperation', 'liability_insurance'] as const;
export const CLAUSE_PRESENT = ['yes', 'partial', 'no', 'unknown'] as const;
export const SLA_FAMILIES = ['technical', 'outcome_quality', 'contractual_obligation'] as const;
export const SLA_SOURCES = ['vendor_only', 'own', 'mixed'] as const;
export const SLA_WINDOWS = ['day', 'week', 'month', 'quarter', 'event'] as const;
export const DISPUTE_REQUESTS = ['restore', 'remediation_plan', 'penalty', 'cause_report', 'written_reply'] as const;
export const DOC_KINDS = ['document', 'management_system_certification', 'vendor_report', 'own_measurement', 'test_report', 'contract', 'dpa', 'letter', 'other'] as const;
export const DOC_PROVENANCE = ['own', 'vendor', 'mixed', 'third_party'] as const;
export const DOC_PURPOSES = ['assessment', 'contract', 'dpa', 'sla', 'dispute', 'renewal', 'exit', 'event', 'other'] as const;
export const QUESTIONNAIRE_VERSION = 'q-2026.12';

export const KIND_LABELS: Record<string, string> = {
  model_provider: 'Fornitore del modello',
  saas_vendor: 'Fornitore SaaS',
  integrator: 'Integratore',
  cloud: 'Cloud',
  other: 'Altro',
};
export const ROLE_LABELS: Record<string, string> = {
  solution_provider: 'Soluzione',
  model_provider: 'Modello',
  hosting: 'Ospitalità (hosting)',
  integrator: 'Integrazione',
};
export const OUTCOME_LABELS: Record<string, string> = {
  fit: 'Adeguata',
  fit_with_conditions: 'Adeguata con condizioni',
  fit_for_limited_uses: 'Adeguata solo per alcuni usi',
  not_fit: 'Non adeguata',
};
export const DIMENSION_LABELS: Record<string, string> = {
  technical: 'Tecnica',
  legal_documents: 'Documenti dovuti',
  security: 'Sicurezza',
  data_use: 'Uso dei dati',
  data_provenance: 'Provenienza dei dati',
  subprocessors_transfers: 'Sub-fornitori e trasferimenti',
  change_and_exit: 'Modifiche e uscita',
};
export const CLAUSE_LABELS: Record<string, string> = {
  change_notice: 'Preavviso delle modifiche e facoltà di prova',
  audit_rights: 'Diritto di verifica',
  security_incident_notice: 'Sicurezza e notifica degli incidenti',
  service_levels: 'Livelli di servizio ed escalation',
  exit: 'Uscita e restituzione dei dati',
  documentation_cooperation: 'Documentazione dovuta e collaborazione',
  liability_insurance: 'Responsabilità e assicurazione',
};
/** numeri attesi perché la clausola sia «esigibile» (testo per l'interfaccia) */
export const CLAUSE_EXPECTED: Record<string, string> = {
  change_notice: 'giorni di preavviso',
  audit_rights: 'modalità e frequenza',
  security_incident_notice: 'ore di notifica',
  service_levels: 'almeno un livello allegato al contratto',
  exit: 'formato e tempi di restituzione',
  documentation_cooperation: 'elenco dei documenti',
  liability_insurance: '—',
};
export const SLA_FAMILY_LABELS: Record<string, string> = { technical: 'Tecnici', outcome_quality: 'Qualità delle risposte', contractual_obligation: 'Adempimenti' };
export const REQUEST_LABELS: Record<string, string> = {
  restore: 'ripristino del servizio',
  remediation_plan: 'piano di rientro',
  penalty: 'applicazione della penale',
  cause_report: 'relazione sulle cause',
  written_reply: 'risposta scritta',
};

// ---------------------------------------------------------------- questionario breve (§2.3)

export type AssessmentFacts = {
  affectsPersons: boolean;
  highRisk: boolean;
  highRiskInForce: boolean;
  personalData: boolean;
  producesThirdPartyContent: boolean;
  vendorExtraEu: boolean;
  modelIsGpai: boolean;
};

export type Question = {
  key: string;
  text: string;
  dimension: (typeof DIMENSIONS)[number];
  legallyDue: boolean;
  /** riferimento normativo o nota «da verificare con un legale» */
  note: string | null;
  appliesWhen: (f: AssessmentFacts) => boolean;
};

export const QUESTIONS: Question[] = [
  { key: 'limits', text: 'Il fornitore ha descritto per iscritto i limiti della soluzione e quando peggiora?', dimension: 'technical', legallyDue: false, note: null, appliesWhen: () => true },
  { key: 'uncertainty', text: 'La soluzione indica quanto è sicura di ciascun risultato?', dimension: 'technical', legallyDue: false, note: null, appliesWhen: (f) => f.affectsPersons },
  { key: 'own_test', text: 'L’abbiamo provata su nostri casi reali, con criteri decisi prima?', dimension: 'technical', legallyDue: false, note: null, appliesWhen: () => true },
  {
    key: 'instructions',
    text: 'Abbiamo ricevuto le istruzioni per l’uso del sistema?',
    dimension: 'legal_documents',
    legallyDue: true,
    note: 'AI Act: istruzioni per l’uso (art. 13, lato fornitore; per l’utilizzatore art. 26(1))',
    appliesWhen: (f) => f.highRisk && f.highRiskInForce,
  },
  { key: 'incident_notice', text: 'Il fornitore ci avvisa degli incidenti di sicurezza entro un numero di ore stabilito?', dimension: 'security', legallyDue: false, note: null, appliesWhen: () => true },
  { key: 'locations_subprocessors', text: 'Sappiamo dove vengono trattati i dati e da quali sub-fornitori?', dimension: 'subprocessors_transfers', legallyDue: false, note: 'GDPR art. 28 tramite l’accordo sul trattamento dei dati', appliesWhen: (f) => f.personalData },
  { key: 'no_training', text: 'Il fornitore si impegna a non usare i nostri dati per addestrare o migliorare modelli?', dimension: 'data_use', legallyDue: false, note: null, appliesWhen: (f) => f.personalData },
  {
    key: 'training_provenance',
    text: 'Il fornitore ha documentato da dove vengono i dati di addestramento e a che titolo?',
    dimension: 'data_provenance',
    legallyDue: false,
    note: null,
    appliesWhen: (f) => f.affectsPersons || f.producesThirdPartyContent,
  },
  { key: 'change_notice', text: 'Il fornitore ci avvisa prima di cambiare il modello e ci lascia provare?', dimension: 'change_and_exit', legallyDue: false, note: null, appliesWhen: () => true },
  { key: 'export', text: 'Possiamo esportare i nostri dati e configurazioni in un formato riusabile?', dimension: 'change_and_exit', legallyDue: false, note: null, appliesWhen: () => true },
  {
    key: 'eu_representative',
    text: 'Il fornitore extra UE ha un rappresentante nell’Unione?',
    dimension: 'legal_documents',
    legallyDue: false,
    note: 'Da verificare con un legale (AI Act art. 22, non nel catalogo): domanda facoltativa, non un obbligo',
    appliesWhen: (f) => f.vendorExtraEu && f.highRisk,
  },
  {
    key: 'gpai_info',
    text: 'Per un modello per finalità generali di terzi, abbiamo le informazioni che il fornitore deve dare a chi lo integra?',
    dimension: 'legal_documents',
    legallyDue: false,
    note: 'Da verificare con un legale (lato ricevente non nel catalogo): domanda facoltativa, non un obbligo',
    appliesWhen: (f) => f.modelIsGpai,
  },
];

export function relevantQuestions(f: AssessmentFacts): Question[] {
  return QUESTIONS.filter((q) => q.appliesWhen(f));
}

/** Attendibilità proposta (§2.3): senza documento D; certificazione di sistema di gestione B; altrimenti A. */
export function proposedReliability(doc: { kind: string } | null): 'A' | 'B' | 'D' {
  if (!doc) return 'D';
  if (doc.kind === 'management_system_certification') return 'B';
  return 'A';
}
export const RELIABILITY_ORDER: Record<string, number> = { A: 4, B: 3, C: 2, D: 1 };
export function reliabilityExplanation(level: string, doc: { kind: string } | null): string {
  if (!doc) return `${level} – nessun documento`;
  if (doc.kind === 'management_system_certification') return `${level} – è una certificazione di sistema di gestione: favorevole, ma non prova la soluzione`;
  return `${level} – documento allegato`;
}

/**
 * Esito per dimensione dalle risposte (§2.3): una domanda dovuta per legge con «no» o «nessuna risposta» rende
 * `legal_documents` inadeguata (accertamento negativo); altrimenti «sì»/«non applicabile» → adeguata, «in parte», «no»,
 * «nessuna risposta» → lacune; nessuna domanda pertinente → non valutata.
 */
export function computeDimensions(qs: Question[], answers: Map<string, { answer: string }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of DIMENSIONS) {
    const list = qs.filter((q) => q.dimension === d);
    const given = list.map((q) => ({ q, a: answers.get(q.key)?.answer })).filter((x) => x.a !== undefined);
    if (list.length === 0 || given.length === 0) {
      out[d] = 'not_assessed';
      continue;
    }
    if (given.some((x) => x.q.legallyDue && (x.a === 'no' || x.a === 'no_answer'))) out[d] = 'inadequate';
    else if (given.some((x) => x.a === 'no' || x.a === 'partial' || x.a === 'no_answer') || given.length < list.length) out[d] = 'gaps';
    else out[d] = 'adequate';
  }
  return out;
}

// ---------------------------------------------------------------- criticità (§2.1)

export function proposeCriticality(systems: { aiActCategory: string | null; affectsPersons: boolean; personalData: boolean }[]): 'high' | 'medium' | 'low' {
  if (systems.some((s) => s.aiActCategory === 'high_risk' || s.affectsPersons)) return 'high';
  if (systems.some((s) => s.personalData)) return 'medium';
  return 'low';
}

export const EU_COUNTRIES = new Set(['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE']);
/** `is_eu` calcolato; paese ignoto = null */
export function isEu(country: string | null | undefined): boolean | null {
  if (!country) return null;
  return EU_COUNTRIES.has(country.toUpperCase());
}

/** «Sviluppo interno» e simili non sono fornitori (§1); «Sviluppo interno su X» propone X. */
export function suggestVendorName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  const m = /^sviluppo interno su\s+(.+)$/i.exec(s);
  if (m) return m[1].trim();
  if (/^(sviluppo interno|interno|in house|da definire|n\/?a|nessuno|-)$/i.test(s)) return null;
  return s;
}

// ---------------------------------------------------------------- contratto (§2.4)

export function renewalDates(endDate: string, noticeDeadline: string | null, prepMonths = 9, dueMonths = 6) {
  const ref = noticeDeadline && noticeDeadline < endDate ? noticeDeadline : endDate;
  return { renewalReferenceDate: ref, renewalPrepStart: addMonths(ref, -prepMonths), renewalPrepDue: addMonths(ref, -dueMonths) };
}

function hasNumbers(t: Record<string, unknown> | null | undefined): boolean {
  if (!t) return false;
  return Object.values(t).some((v) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.trim().length > 0));
}
/** Esigibilità proposta: clausola presente e con i numeri attesi (per i livelli: almeno un livello allegato). */
export function proposeEnforceable(family: string, present: string, numericTerms: Record<string, unknown> | null | undefined, usableSlas = 0): boolean {
  if (present !== 'yes') return false;
  if (family === 'service_levels') return hasNumbers(numericTerms) || usableSlas > 0;
  if (family === 'liability_insurance') return true;
  return hasNumbers(numericTerms);
}
export function clauseBadge(c: { present: string; enforceable: boolean }): { code: string; label: string } {
  if (c.present === 'no') return { code: 'missing', label: 'Manca' };
  if (c.present === 'unknown') return { code: 'unknown', label: 'Non noto' };
  if (c.enforceable) return { code: 'enforceable', label: 'Esigibile' };
  return { code: 'no_numbers', label: 'C’è ma senza numeri' };
}

// ---------------------------------------------------------------- livelli di servizio (§2.6, §2.7)

export type SlaLike = {
  metric: string | null;
  definition: string | null;
  threshold: Threshold | null;
  method: string | null;
  window: string | null;
  exclusions: Exclusion[] | null;
  consequence: string | null;
  contestDeadlineDays: number | null;
  sourceType: string;
};
const SLA_ELEMENT_LABELS: [keyof SlaLike, string][] = [
  ['definition', 'definizione'],
  ['threshold', 'soglia'],
  ['method', 'metodo'],
  ['window', 'finestra'],
  ['exclusions', 'esclusioni'],
  ['consequence', 'conseguenza'],
  ['contestDeadlineDays', 'termine di contestazione'],
];
/** I sette elementi: grandezza e definizione, soglia, metodo, finestra, esclusioni (anche `[]`), conseguenza, termine. */
export function slaMissing(s: SlaLike): string[] {
  const out: string[] = [];
  for (const [k, label] of SLA_ELEMENT_LABELS) {
    const v = s[k];
    if (k === 'exclusions') {
      if (v === null || v === undefined) out.push(label);
    } else if (v === null || v === undefined || v === '') out.push(label);
  }
  if (!s.metric) out.unshift('grandezza');
  return out;
}
export function slaBadge(s: SlaLike): { code: 'usable' | 'incomplete' | 'vendor_only'; label: string; missing: string[] } {
  const missing = slaMissing(s);
  if (missing.length) return { code: 'incomplete', label: `Incompleto: manca ${missing.join(', ')}`, missing };
  if (s.sourceType === 'vendor_only') return { code: 'vendor_only', label: 'Solo dichiarato dal fornitore', missing };
  return { code: 'usable', label: 'Esigibile', missing };
}

export function isBreach(t: Threshold | null, value: number | null): boolean {
  if (!t || value === null || value === undefined) return false;
  return t.direction === 'min' ? value < t.value : value > t.value;
}

/** Le esclusioni applicate non possono essere più ampie di quelle del contratto (§2.7). */
export function exclusionsOutsideContract(applied: Exclusion[] | null | undefined, contract: Exclusion[] | null): string[] {
  if (!applied || applied.length === 0) return [];
  const list = contract ?? [];
  const bad: string[] = [];
  for (const a of applied) {
    const c = list.find((x) => x.label.trim().toLowerCase() === a.label.trim().toLowerCase());
    if (!c) bad.push(a.label);
    else if (a.maxDurationMinutes !== undefined && c.maxDurationMinutes !== undefined && a.maxDurationMinutes > c.maxDurationMinutes) bad.push(a.label);
  }
  return bad;
}

export function contestDueDate(measuredDay: string, days: number | null): string | null {
  return days === null || days === undefined ? null : addDays(measuredDay, days);
}

// ---------------------------------------------------------------- rinnovo (§3.3)

export const NON_WAIVABLE: { key: string; label: string; tokens: string[] }[] = [
  { key: 'outcome_quality_level', label: 'Un livello sulla qualità degli esiti', tokens: ['outcome_quality_level', 'qualità'] },
  { key: 'change_notice', label: 'Il preavviso delle modifiche con facoltà di prova', tokens: ['change_notice', 'preavviso'] },
  { key: 'verifiability', label: 'La verificabilità nella forma praticabile', tokens: ['verifiability', 'verificabilità'] },
  { key: 'incident_notice_hours', label: 'La notifica degli incidenti con termini in ore', tokens: ['incident_notice_hours', 'notifica degli incidenti'] },
  { key: 'exit_data_return', label: 'L’uscita con restituzione dei dati utilizzabile', tokens: ['exit_data_return', 'uscita', 'restituzione'] },
];

/** Portabilità senza prova di esportazione: almeno 3 (§2.11: un’uscita non provata si considera difficile). */
export function forcedPortability(declared: number, lastExportTestAt: string | null | undefined): number {
  return lastExportTestAt ? declared : Math.max(3, declared);
}

/** Csv: una cella che inizia con = + - @ (o tab/ritorno) viene neutralizzata con un apice (SEC-59). */
export function neutralizeCell(v: string): string {
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}
