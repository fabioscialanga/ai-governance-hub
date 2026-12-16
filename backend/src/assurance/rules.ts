/**
 * Verifiche indipendenti (audit-0.2.0): vocabolario, costanti e funzioni pure. Le indicazioni normative sono
 * orientative e da verificare con un legale.
 */
import { addBusinessDays, now, romeDay } from '../util/clock.js';
import { fixedClock } from '../util/clock.js';
import { addDays, addMonths, today as refToday } from '../util/dates.js';

export const MODULE = 'assurance';

/** Oggi (fuso di Roma), rispettando l'orologio fisso dei test e REFERENCE_DATE. */
export const auToday = () => {
  const f = fixedClock();
  return f ? romeDay(f) : refToday();
};
export const businessDaysFrom = (day: string, n: number) => romeDay(addBusinessDays(new Date(`${day}T12:00:00Z`), n));
export const addDaysTo = (d: string, n: number) => addDays(d.slice(0, 10), n);

export const GRADE_LABEL: Record<string, string> = {
  major_nc: 'Non conformità grave',
  nc: 'Non conformità',
  observation: 'Osservazione',
  improvement: 'Opportunità di miglioramento',
};
export const GRADES = ['major_nc', 'nc', 'observation', 'improvement'] as const;
/** Termine massimo (giorni dalla decisione) per eseguire l'azione decisa (A13). */
export const GRADE_TERM: Record<string, number> = { major_nc: 30, nc: 60, observation: 180, improvement: 365 };
export const KIND_LABEL: Record<string, string> = { standard: 'verifica ordinaria', oversight_effectiveness: 'effettività della sorveglianza' };
export const ORIGIN_LABEL: Record<string, string> = {
  plan: 'dal piano annuale',
  oversight_alarm: 'da un allarme della sorveglianza umana',
  request: 'a richiesta',
  incident: 'da un incidente',
};
export const TYPE_LABEL: Record<string, string> = {
  first_party: 'prima parte (interna)',
  second_party: 'seconda parte (sul fornitore)',
  third_party: 'terza parte (esterna)',
};
export const VERIFICATION_TYPES = ['first_party', 'second_party', 'third_party'] as const;
export const STRATUM_LABEL: Record<string, string> = { ordinary: 'Casi ordinari', edge: 'Casi vicini alla soglia', complaint: 'Casi con un reclamo' };
export const STRATA = ['ordinary', 'edge', 'complaint'] as const;
export const TECHNIQUE_LABEL: Record<string, string> = {
  document_review: 'Esame dei documenti',
  interview: 'Colloqui',
  real_case_test: 'Prova su casi reali',
  observation: 'Osservazione sul campo',
};
export const TECHNIQUES = ['document_review', 'interview', 'real_case_test', 'observation'] as const;
export const OUTCOME_LABEL: Record<string, string> = { met: 'Soddisfatto', not_met: 'Non soddisfatto', not_assessable: 'Non valutabile' };
export const JUDGEMENT_LABEL: Record<string, string> = { effective: 'Effettiva', effective_with_findings: 'Effettiva, con rilievi', not_effective: 'Non effettiva' };
export const GAP_DECISION_LABEL: Record<string, string> = {
  full: 'il vertice ha dato le risorse per coprire il necessario',
  partial: 'il vertice ha dato risorse in parte',
  risk_assumed: 'il vertice ha assunto il rischio del divario',
};
export const PLAN_STATUS_LABEL: Record<string, string> = {
  draft: 'In preparazione',
  proposed: 'Proposto al vertice',
  approved: 'Approvato',
  in_execution: 'In esecuzione',
  closed: 'Chiuso',
};
export const COMPETENCE_LABEL: Record<string, string> = { adequate: 'adeguata', to_integrate: 'da integrare' };
export const ACCESS_LABEL: Record<string, string> = {
  internal_designation: 'designazione interna',
  external_processor_appointment: 'nomina a responsabile esterno del trattamento',
};
export const STEPS: [string, string][] = [
  ['planned', 'Pianificata'],
  ['independence', 'Indipendenza'],
  ['criteria', 'Criteri e campione'],
  ['fieldwork', 'Lavoro sul campo'],
  ['reporting', 'Rapporto'],
  ['follow_up', 'Decisioni sui rilievi'],
];
export const PLAN_STEPS: [string, string][] = [
  ['generate', 'Generazione'],
  ['propose', 'Proposta'],
  ['approval', 'Approvazione'],
];
export const stepLabelOf = (status: string) =>
  status === 'closed' ? 'Chiusa' : status === 'cancelled' ? 'Annullata' : status === 'suspended' ? 'Sospesa: manca chi conduce' : STEPS.find(([k]) => k === status)?.[1] ?? null;
export const FULL_READERS = ['caio', 'compliance', 'security', 'auditor'];
export const DECIDER_ROLES = ['caio', 'compliance', 'security'];
export const LOOKBACK_MONTHS = 24;
/** A14: giornate standard e pesi della priorità fissi (versione 1), congelati nel piano al momento del calcolo. */
export const STANDARD_DAYS = { high: 8, medium: 4, low: 2 } as const;
export const PRIORITY_POLICY_VERSION = 1;
export const PRIORITY_WEIGHTS = {
  classHigh: 3,
  classMedium: 2,
  classLow: 1,
  decidesOnPeopleStrict: 3,
  affectsPersons: 2,
  findingMajor: 3,
  findingNc: 2,
  findingOther: 1,
  relevantChange: 3,
  alarmOrSevereIncident: 3,
  otherIncident: 1,
  upcomingHighRiskObligations: 2,
};

/** Limiti di dimensione e quantità (lezione della sorveglianza: niente crescita illimitata). */
export const LIMITS = {
  criteria: 30,
  teamMembers: 10,
  openRequestsPerEngagement: 50,
  findingsPerEngagement: 100,
  windowDays: 366,
  docPerUserPerDay: 30,
  docBytesPerUserPerDay: 200 * 1024 * 1024,
  docPerTenantFiles: 5000,
  docPerTenantBytes: 5 * 1024 * 1024 * 1024,
};

/** Criteri precaricati per l'effettività della sorveglianza (V.5): i primi due obbligatori; OV-3 e OV-5 su obblighi di legge. */
export const OVERSIGHT_CRITERIA: { key: string; description: string; expectedEvidence: string; mandatory?: boolean; legal?: boolean }[] = [
  { key: 'OV-1', description: 'Il sistema è usato come indicano le istruzioni del fornitore', expectedEvidence: 'Istruzioni d’uso e configurazione in esercizio', mandatory: true },
  { key: 'OV-2', description: 'Le decisioni critiche e le soglie sono quelle descritte nel punto decisionale', expectedEvidence: 'Configurazione della soglia e scheda del punto decisionale', mandatory: true },
  { key: 'OV-3', description: 'Il modo di controllo è coerente con la categoria: per A e D ogni caso è esaminato prima dell’effetto', expectedEvidence: 'Procedura del controllo e dati del mese', legal: true },
  { key: 'OV-4', description: 'Su casi reali del campione, chi esamina arriva a una decisione propria', expectedEvidence: 'Ripetizione della decisione su casi del campione' },
  { key: 'OV-5', description: 'Il tempo d’esame è compatibile con il minimo stimato', expectedEvidence: 'Tempi d’esame del periodo, solo aggregati', legal: true },
  { key: 'OV-6', description: 'Dove serve, la decisione ha la sua motivazione', expectedEvidence: 'Campione di decisioni con la motivazione' },
  { key: 'OV-7', description: 'Gli esiti cambiati sono coerenti con l’errore noto del sistema', expectedEvidence: 'Dati mensili e stima dell’errore noto' },
  { key: 'OV-8', description: 'I casi incerti ricevono più attenzione degli altri', expectedEvidence: 'Casi incerti del campione' },
  { key: 'OV-9', description: 'Nei colloqui chi esamina conferma competenza, autorità e tempo', expectedEvidence: 'Note dei colloqui' },
  { key: 'OV-10', description: 'Decisione e motivo restano tracciati; la base per i dati sui tempi è registrata', expectedEvidence: 'Registro delle decisioni e base registrata' },
];

/**
 * T-184: il carattere «di legge» di un criterio dipende solo dalla chiave stabile del catalogo da cui il server lo ha
 * proposto (codice del requisito AIA/GDPR, o OV-3/OV-5 dell'effettività della sorveglianza), mai da ciò che invia il client.
 */
export const isLegalRef = (ref: string | null | undefined) => !!ref && (/^(AIA|GDPR)/.test(ref) || OVERSIGHT_CRITERIA.some((c) => c.key === ref && c.legal));

/** T-183: tipi di coinvolgimento registrabili a parte (stessi valori del vincolo del database). */
export const INVOLVEMENT_KIND_LABEL: Record<string, string> = {
  system_owner: 'responsabile dell’impiego',
  oversight_designer_or_assessor: 'progettazione o valutazione del controllo umano',
  approver: 'approvazione',
  oversight_reviewer: 'esame delle decisioni o sospensione',
  action_owner: 'responsabile di un’azione o di un incidente',
  risk_assessor: 'valutazione del rischio o classificazione di un incidente',
  classification_proposer_or_assessor: 'parere o proposta sulla classificazione AI Act',
};
export const INVOLVEMENT_KINDS = Object.keys(INVOLVEMENT_KIND_LABEL) as [string, ...string[]];
/** «nessuno», «no», «none» (con o senza punto): risposta negativa scritta a parole. */
export const NO_LINKS = /^\s*(nessun[oa]?|no|none)\s*\.?\s*$/i;

/** Coinvolgimenti: quali il server ricava dai dati e quali si registrano a parte (V.13 punto 3). */
/**
 * T-192 (audit-0.5.0): il server deduce un coinvolgimento SOLO da un atto compiuto dalla persona stessa, mai da una
 * nomina fatta da altri (un incarico, una titolarità, una responsabilità assegnata non bastano: chi è verificato
 * potrebbe «sporcare» un revisore nominandolo). Fonte → atto proprio che la fonda.
 */
export const DERIVED_SOURCES: { source: string; act: string }[] = [
  { source: 'role', act: 'ha il ruolo di CAIO: governa il programma (regola strutturale)' },
  { source: 'system_owner', act: 'è oggi responsabile dell’impiego (gli auditor non possono esserlo; nemmeno chi è nella squadra di una verifica aperta)' },
  { source: 'oversight_design', act: 'ha salvato il progetto del controllo umano o chiuso il passo «Come si controlla»' },
  { source: 'oversight_assessment', act: 'ha registrato la verifica delle quattro condizioni della sorveglianza' },
  { source: 'oversight_approval', act: 'ha approvato il controllo umano' },
  { source: 'oversight_metrics', act: 'ha importato i dati mensili delle decisioni esaminate' },
  { source: 'action_execution', act: 'ha dichiarato eseguita un’azione, ne ha caricato una prova o ne ha chiesto il rinvio' },
  { source: 'action_verification', act: 'ha verificato l’esito di un’azione (escluse le azioni dei rilievi e la verifica anticipata)' },
  { source: 'action_decision', act: 'ha accettato un rischio residuo o approvato un rinvio' },
  { source: 'incident_classification', act: 'ha classificato un incidente' },
  { source: 'incident_management', act: 'ha deciso, ratificato, confermato o revocato un contenimento, o scritto l’analisi delle cause' },
  { source: 'registry', act: 'coinvolgimento del registro: dichiarato dalla persona su se stessa o confermato da una seconda persona ammessa' },
];
export const DERIVED_FROM = [
  'ruolo di CAIO (governa il programma)',
  'responsabile dell’impiego (scheda dell’impiego)',
  'progettazione del controllo umano (salvataggi del progetto)',
  'valutazione delle quattro condizioni della sorveglianza',
  'approvazione del controllo umano',
  'importazione dei dati mensili della sorveglianza',
  'esecuzione di un’azione sull’impiego (dichiarazione di esecuzione, prove, richieste di rinvio; esclusa la verifica anticipata)',
  'verifica dell’esito di un’azione, accettazione del rischio, approvazione di un rinvio',
  'classificazione di un incidente; contenimenti decisi, ratificati, confermati o revocati; analisi delle cause',
];
export const NOT_DERIVABLE = [
  'incarichi ricevuti da altri (revisore, titolare della sospensione, responsabile di un’azione o di un incidente): non contano finché la persona non compie un atto; gli auditor non li ricevono mai',
  'pareri sulla classificazione AI Act (si registrano in «Coinvolgimenti»)',
  'approvazione della valutazione del rischio (si registra in «Coinvolgimenti»)',
  'legami personali o economici (li dichiara la persona; se ce ne sono, li valuta il CAIO o il vertice)',
];
/** Residuo T-192: tetto alle autodichiarazioni attive di una persona (oltre, il registro non accetta: si chiede al CAIO). */
export const SELF_DECLARATION_LIMIT = 30;

/* ---------------------------------------------------------------- testo */

const DAY = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const DAY_YEAR = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
/** «24 aprile» quest'anno, «24 aprile 2026» negli altri anni. Un istante si legge nel fuso di Roma. */
export function fmtDay(d: string | Date | null | undefined): string {
  if (!d) return '';
  const day = d instanceof Date ? romeDay(d) : d.length > 10 ? romeDay(new Date(d)) : d;
  const x = new Date(`${day.slice(0, 10)}T12:00:00Z`);
  return (day.slice(0, 4) === auToday().slice(0, 4) ? DAY : DAY_YEAR).format(x);
}
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const lookbackStart = () => addMonths(auToday(), -LOOKBACK_MONTHS);
export const instantDay = (d: Date | null | undefined) => (d ? romeDay(d) : null);
export const nowDate = () => now();
