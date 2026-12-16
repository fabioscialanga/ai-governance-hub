/** Parole dell'interfaccia per «Persone e competenze» (il server manda codici). */
import { t } from '../../i18n';

export const SUPPRESSED_TEXT = t('Troppo pochi per essere mostrati');
export const SUPPRESSED_HELP = t('Meno di 5 persone: il dato non si mostra per proteggere la riservatezza. Non vuol dire zero.');

export const STATE_TEXT: Record<string, string> = {
  identified: t('Manca la verifica'),
  gap_assessed: t('Manca la verifica'),
  in_training: t('In formazione: manca la verifica'),
  in_assessment: t('Verifica registrata: da concedere'),
  qualified: t('Qualificata'),
  expiring: t('Qualificata, in scadenza'),
  expired: t('Qualificazione scaduta'),
  under_review: t('Da riesaminare'),
  uncovered_measure: t('Scoperta: misura temporanea in corso'),
  ended: t('Ruolo terminato'),
};

/** Azione principale della riga, secondo lo stato. */
export const STATE_ACTION: Record<string, 'assess' | 'grant' | 'review' | null> = {
  identified: 'assess',
  gap_assessed: 'assess',
  in_training: 'assess',
  in_assessment: 'grant',
  expired: 'assess',
  expiring: 'assess',
  under_review: 'review',
  uncovered_measure: 'assess',
  qualified: null,
  ended: null,
};

export const METHOD_TEXT: Record<string, string> = {
  test: t('Prova scritta'),
  practical: t('Prova pratica su casi del sistema'),
  observed_on_job: t('Osservazione durante il lavoro'),
  case_review: t('Discussione di un caso reale'),
};

export const EVIDENCE_TEXT: Record<string, { label: string; admitted: boolean }> = {
  internal_documented_test: { label: t('Verbale di una prova interna documentata'), admitted: true },
  attestation_after_verification: { label: t('Attestato rilasciato dopo una verifica'), admitted: true },
  independent_certification: { label: t('Certificazione indipendente'), admitted: true },
  attendance_only: { label: t('Attestato di sola frequenza'), admitted: false },
  conference_or_briefing: { label: t('Partecipazione a convegno o incontro informativo'), admitted: false },
  vendor_product_certification: { label: t('Certificazione di prodotto del fornitore'), admitted: false },
};

export const BASIS_TEXT: Record<string, string> = {
  activity: t('Attività svolta sul sistema'),
  oversight: t('Sorveglianza assegnata'),
  decision: t('Decide sulle persone usando il sistema'),
  ownership: t('Responsabile dell’impiego'),
  shadow_ai_use: t('Uso non autorizzato emerso'),
};

export const EMPLOYMENT_TEXT: Record<string, string> = {
  employee: t('Dipendente'),
  agency_worker: t('Somministrato'),
  contractor: t('Collaboratore'),
  vendor_staff: t('Personale di un fornitore'),
};

export const QUAL_STATUS_TEXT: Record<string, string> = {
  valid: t('valida'),
  expiring: t('in scadenza'),
  expired: t('scaduta'),
  under_review: t('in riesame (per ora non conta)'),
  revoked: t('revocata'),
  superseded: t('sostituita'),
};

export const COLLECTION_STATUS_TEXT: Record<string, string> = {
  draft: t('In bozza: la raccolta non può ancora partire'),
  active: t('Attiva: la raccolta è consentita'),
  suspended: t('Sospesa: nessuna nuova raccolta'),
  expired: t('Scaduta: va rivista (revisione annuale)'),
  superseded: t('Sostituita da una scheda più recente'),
};

export const ART4_TEXT: Record<string, string> = {
  not_applicable: t('Non applicabile: nessun controllo a distanza dei lavoratori'),
  agreement_in_place: t('Accordo sindacale in essere'),
  authorisation_in_place: t('Autorizzazione dell’Ispettorato in essere'),
  pending: t('In attesa di accordo o autorizzazione'),
  legal_review_required: t('Da valutare con un legale'),
};

export const FAMILY_TEXT: Record<string, string> = {
  build: t('Chi costruisce'),
  operate: t('Chi gestisce'),
  use: t('Chi usa nei processi'),
  govern: t('Chi governa'),
};
