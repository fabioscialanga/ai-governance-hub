/**
 * Relazione al vertice (0041): etichette e costanti senza dipendenze, lette anche da `routes/tasks.ts` e dai test.
 * Le parole vengono dal glossario: «Relazione al vertice», mai «report al board».
 */
export const BOARD_RULES_VERSION = 'report-rules-1.0.0';
export const BOARD_FEATURE = 'board_reports';
export const BOARD_MODULE = 'board_reporting';

export const BOARD_READERS = ['caio', 'compliance', 'auditor', 'board'] as const;
export const BOARD_PREPARER_ROLES = ['caio', 'compliance'] as const;

export const BOARD_STATUS_LABELS: Record<string, string> = {
  draft: 'In preparazione',
  in_review: 'In revisione',
  issued: 'Inviato al vertice',
  approved: 'Approvato dal vertice',
};
export const BOARD_REQUEST_STATUS_LABELS: Record<string, string> = { open: 'Da decidere', decided: 'Decisa', deferred: 'Rinviata' };
export const BOARD_NATURE_LABELS: Record<string, string> = { fact: 'Fatto', estimate: 'Stima', third_party: 'Dato di terzi', opinion: 'Opinione' };

/** Le attività della relazione si chiudono dalla relazione (409 COMPLETE_FROM_OBJECT su «completa»). */
export const BOARD_CLOSED_BY_OBJECT: Record<string, string> = {
  board_report: 'Questa attività si chiude inviando la relazione in revisione dalla pagina «Relazione al vertice»',
  board_report_review: 'Questa attività si chiude rivedendo la relazione: inviala al vertice o rimandala indietro',
  board_meeting: 'Questa attività si chiude registrando le decisioni e approvando la relazione',
};

/** Rinvii massimi di una richiesta: al terzo si decide (409 DEFERRAL_LIMIT_REACHED). */
export const BOARD_DEFERRAL_LIMIT = 3;

/**
 * Cadenza delle sedute ordinarie (B10: fissa nel codice in questa versione, una per trimestre). Preparazione 10 giorni
 * prima, revisione 4 giorni prima.
 */
export const BOARD_PLANNED_MEETINGS = ['2026-03-23', '2026-06-22', '2026-09-21', '2026-12-22', '2027-03-22', '2027-06-21', '2027-09-20', '2027-12-20'];
export const BOARD_PREP_LEAD_DAYS = 10;
export const BOARD_REVIEW_LEAD_DAYS = 4;
