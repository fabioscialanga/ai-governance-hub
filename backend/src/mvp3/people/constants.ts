/** Vocabolari del presidio «Persone e competenze» (doc 10-mvp3/01 §2). */

export const FAMILIES = ['build', 'operate', 'use', 'govern'] as const;
export const FAMILY_LABEL: Record<(typeof FAMILIES)[number], string> = {
  build: 'Chi costruisce',
  operate: 'Chi gestisce',
  use: 'Chi usa nei processi',
  govern: 'Chi governa e decide',
};
export const BASES = ['activity', 'oversight', 'decision', 'ownership', 'shadow_ai_use'] as const;
export const BASIS_LABEL: Record<(typeof BASES)[number], string> = {
  activity: 'attività svolta con il sistema',
  oversight: 'sorveglianza assegnata',
  decision: 'decisioni prese con l’aiuto del sistema',
  ownership: 'responsabilità dell’impiego',
  shadow_ai_use: 'uso di uno strumento non autorizzato',
};
export const EMPLOYMENT_TYPES = ['employee', 'agency_worker', 'contractor', 'vendor_staff'] as const;
export const END_REASONS = ['role_change', 'left', 'system_retired'] as const;

/** Metodi di verifica ammessi in una qualificazione. `self_assessment` non è mai una verifica (solo fonte del divario). */
export const METHODS = ['test', 'practical', 'observed_on_job', 'case_review'] as const;
export type Method = (typeof METHODS)[number];
/** Sorveglianti: osservazione sul lavoro o prova pratica su casi del sistema (D-M3-5, raccomandazione del piano). */
export const OVERSIGHT_METHODS: readonly Method[] = ['observed_on_job', 'practical'];
export const METHOD_LABEL: Record<Method, string> = {
  test: 'Prova scritta',
  practical: 'Prova pratica su casi del sistema',
  observed_on_job: 'Osservazione durante il lavoro',
  case_review: 'Discussione di un caso reale',
};

export const EVIDENCE_KINDS = [
  'independent_certification',
  'attestation_after_verification',
  'internal_documented_test',
  'attendance_only',
  'conference_or_briefing',
  'vendor_product_certification',
] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];
/** Prove che non contano mai (la politica del tenant non può ammetterle). */
export const NEVER_ADMITTED: readonly EvidenceKind[] = ['attendance_only', 'conference_or_briefing', 'vendor_product_certification'];
export const DOCUMENT_REQUIRED: readonly EvidenceKind[] = ['attestation_after_verification', 'internal_documented_test'];

export const DECAY_EVENTS = ['role_change', 'relevant_change_of_system', 'model_change', 'catalog_version_touching_role', 'oversight_found_ineffective'] as const;
export type DecayEvent = (typeof DECAY_EVENTS)[number];

export type PolicyParams = {
  admittedEvidence: EvidenceKind[];
  excludedEvidence: EvidenceKind[];
  decayEvents: DecayEvent[];
  /** validità massima per i sorveglianti di impieghi ad alto rischio (mesi) */
  oversightHighRiskValidityMonths: number;
  uncoveredCriticalMeasure: string;
  uncoveredCriticalMeasureMaxDays: number;
  /** la politica persegue un risultato più esigente dell'obbligo di misure dell'art. 4 AI Act */
  art4Statement: true;
};

/** Politica predefinita della piattaforma (versione 0): vale finché il tenant non ne approva una propria. */
export const DEFAULT_POLICY: PolicyParams = {
  admittedEvidence: ['independent_certification', 'attestation_after_verification', 'internal_documented_test'],
  excludedEvidence: ['attendance_only', 'conference_or_briefing', 'vendor_product_certification'],
  decayEvents: [...DECAY_EVENTS],
  oversightHighRiskValidityMonths: 12,
  uncoveredCriticalMeasure: 'Affiancamento obbligatorio di una persona qualificata nelle decisioni del ruolo, comunicato all’interessato e non disciplinare.',
  uncoveredCriticalMeasureMaxDays: 60,
  art4Statement: true,
};

/** Validità predefinita di un ruolo (mesi). */
export const DEFAULT_VALIDITY_MONTHS = 24;
/** Giorni prima della scadenza in cui una qualificazione è «in scadenza». */
export const EXPIRING_DAYS = 60;

/** Dati raccolti per ciascuna operazione: la scheda di rilevazione deve prevederli (minimizzazione). */
export const ITEMS = {
  person: ['display_name', 'employment_type', 'role_profile', 'basis'],
  personVendor: ['vendor_name'],
  system: ['system'],
  assessment: ['assessment_method', 'assessment_date', 'assessment_outcome', 'assessor', 'evidence_kind'],
  grant: ['qualification_validity'],
  participation: ['training_participation'],
};
