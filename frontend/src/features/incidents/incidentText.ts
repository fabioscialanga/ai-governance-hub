/** Parole dell'interfaccia per incidenti e azioni (il server manda codici; qui la loro forma leggibile). */
import { getLang, t } from '../../i18n';

export const FAMILY_OPTIONS = [
  { value: 'degradation', label: t('Peggioramento del sistema o dei dati'), example: t('risposte sbagliate perché i dati di partenza non sono aggiornati') },
  { value: 'harmful_outcome', label: t('Esito dannoso per le persone'), example: t('candidati scartati in modo ingiusto') },
  { value: 'attack', label: t('Attacco o abuso'), example: t('qualcuno induce il sistema a rivelare dati riservati') },
];

export const DETECTED_BY_OPTIONS = [
  { value: 'user_report', label: t('Lo ha notato chi usa il sistema') },
  { value: 'complaint', label: t('Reclamo di un cliente o di una persona coinvolta') },
  { value: 'monitoring', label: t('Controlli o monitoraggio') },
  { value: 'control', label: t('Una verifica interna') },
  { value: 'vendor', label: t('Ce lo ha detto il fornitore') },
  { value: 'audit', label: t('Audit') },
  { value: 'other', label: t('Altro') },
];

export const URGENCY_OPTIONS = [
  { value: 'yes', label: t('Sì') },
  { value: 'no', label: t('No') },
  { value: 'unknown', label: t('Non so') },
] as const;

export const ANSWER3 = [
  { value: 'yes', label: t('Sì') },
  { value: 'no', label: t('No') },
  { value: 'to_assess', label: t('Da valutare (entro 24 ore)') },
] as const;

export const ANSWER3_TEXT: Record<string, string> = { yes: t('sì'), no: 'no', to_assess: t('da valutare') };

export const INCIDENT_STATUS_TEXT: Record<string, string> = {
  reported: t('Segnalato'),
  triage: t('Da classificare'),
  containing: t('Da contenere'),
  contained: t('Contenuto · comunicazioni in verifica'),
  analysis: t('Contenuto · cause in analisi'),
  reopened: t('Riaperto · cause in analisi'),
  actions: t('Azioni correttive in corso'),
  closure_check: t('Verifica di chiusura'),
  closed: t('Chiuso'),
  not_an_incident: t('Non è un incidente'),
};

export const OBLIGATION_STATUS_TEXT: Record<string, string> = {
  to_assess: t('da valutare'),
  due: t('da inviare'),
  submitted: t('inviata'),
  not_required: t('non dovuta'),
  excluded_by_profile: t('esclusa'),
  not_in_force: t('non ancora in vigore'),
  pending_exclusion: t('esclusione in attesa di approvazione'),
};

export const ACTION_KIND_TEXT: Record<string, string> = {
  corrective: t('correttiva'),
  preventive: t('preventiva'),
  detective: t('di rilevazione'),
  remediation: t('di rimedio'),
  condition: t('condizione'),
  board: t('del vertice'),
  improvement: t('di miglioramento'),
};

export const ACTION_STATUS_TEXT: Record<string, string> = {
  awaiting_decision: t('Da decidere'),
  open: t('Da fare'),
  declared_done: t('Dichiarata eseguita'),
  closed: t('Chiusa con verifica'),
  under_review: t('In riesame'),
  risk_accepted: t('Rischio accettato'),
  not_pertinent: t('Non pertinente'),
  withdrawn: t('Ritirata'),
};

export const VERIFY_OUTCOMES = [
  { value: 'effective', label: t('Ha funzionato'), help: t('Il criterio di chiusura è rispettato: l’azione si chiude.') },
  { value: 'not_done', label: t('Non è finita'), help: t('Torna al responsabile con una nuova scadenza.') },
  { value: 'cause_not_found', label: t('Non ha funzionato: la causa non era quella'), help: t('L’analisi delle cause si riapre a un livello superiore.') },
  { value: 'recurrent', label: t('Il problema si è ripresentato'), help: t('Si chiude questa azione e se ne apre una nuova collegata; il CAIO viene informato.') },
] as const;

export const VERIFY_OUTCOME_TEXT: Record<string, string> = {
  effective: t('ha funzionato'),
  not_done: t('non era finita'),
  cause_not_found: t('non ha funzionato (la causa non era quella)'),
  recurrent: t('il problema si è ripresentato'),
};

export const RETURN_REASONS = [
  { value: 'generic_cause', label: t('Causa troppo generica') },
  { value: 'missing_detection_analysis', label: t('Manca perché non ce ne siamo accorti') },
  { value: 'cause_not_actionable', label: t('Causa su cui non possiamo agire') },
  { value: 'insufficient_evidence', label: t('Mancano prove') },
  { value: 'other', label: t('Altro') },
];

export const RETURN_REASON_TEXT: Record<string, string> = Object.fromEntries(RETURN_REASONS.map((r) => [r.value, r.label.toLowerCase()]));

/** Formule generiche che raramente sono una causa su cui agire (solo suggerimento, non blocca). */
const GENERIC = ['errore umano', 'mancanza di risorse', 'pressione sui tempi', 'distrazione', 'disattenzione', 'mancanza di tempo']; // i18n-ok: parole cercate nel testo italiano

const GENERIC_EN = ['human error', 'lack of resources', 'time pressure', 'distraction', 'carelessness', 'lack of time'];

export function genericCauseHint(text: string): string | null {
  const low = text.toLowerCase();
  const hit = GENERIC.find((g) => low.includes(g)) ?? (getLang() === 'en' ? GENERIC_EN.find((g) => low.includes(g)) : undefined);
  if (!hit) return null;
  const word = hit.charAt(0).toUpperCase() + hit.slice(1);
  return hit === 'errore umano' || hit === 'human error'
    ? t('«{word}» è raramente una causa su cui agire: che cosa ha reso possibile l’errore?', { word })
    : t('«{word}» è raramente una causa su cui agire: che cosa ha reso possibile il problema?', { word });
}

/** Ruoli in parole per le righe «chi». */
export const ROLE_TEXT: Record<string, string> = {
  caio: t('CAIO'),
  system_owner: t('responsabile dell’impiego'),
  compliance: t('Compliance'),
  security: t('Security'),
  procurement: t('Procurement'),
  auditor: t('Auditor'),
  hr: t('HR'),
  board: t('Vertice'),
};

/** Ruoli che possono verificare l'efficacia di un'azione (doc 01 §5.2). */
export const VERIFIER_ROLES = ['caio', 'compliance', 'security', 'auditor'];
/** Ruoli che possono essere responsabili di un'azione. */
export const OWNER_ROLES = ['caio', 'system_owner', 'compliance', 'security', 'procurement', 'hr'];
