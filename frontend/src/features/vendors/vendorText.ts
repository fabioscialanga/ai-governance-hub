import { ApiError, errorMessage } from '../../api/client';
import type { VendorAction } from '../../api/vendors';
import { getLang, locale, t } from '../../i18n';

export const CRITICALITY_TEXT: Record<string, string> = { high: t('Criticità alta'), medium: t('Criticità media'), low: t('Criticità bassa') };

export const KIND_OPTIONS = [
  { value: 'model_provider', label: t('Fornitore del modello') },
  { value: 'saas_vendor', label: t('Fornitore SaaS') },
  { value: 'integrator', label: t('Integratore') },
  { value: 'cloud', label: t('Cloud') },
  { value: 'other', label: t('Altro') },
];

/** Segnali dell'elenco (AF.2, `badges`), in parole semplici. */
export const BADGE_TEXT: Record<string, string> = {
  renewal_due: t('Rinnovo da preparare'),
  breach_to_contest: t('Livello violato da contestare'),
  assessment_missing: t('Verifica da fare'),
  dpa_missing: t('Manca l’accordo sui dati'),
  right_never_exercised: t('Diritto mai esercitato'),
};

export const STATUS_TEXT: Record<string, string> = { candidate: t('Candidato'), active: t('Attivo'), exiting: t('In uscita'), exited: t('Uscito'), rejected: t('Rifiutato') };

export const ANSWER_OPTIONS = [
  { value: 'yes', label: t('Sì') },
  { value: 'partial', label: t('In parte') },
  { value: 'no', label: t('No') },
  { value: 'no_answer', label: t('Nessuna risposta') },
];
export const ANSWER_TEXT: Record<string, string> = { yes: t('Sì'), partial: t('In parte'), no: t('No'), no_answer: t('Nessuna risposta'), not_applicable: t('Non pertinente') };

export const VERIFIABILITY_OPTIONS = [
  { value: 'direct', label: t('Possiamo verificarla direttamente') },
  { value: 'third_party_by_vendor', label: t('Verifica di terzi incaricati dal fornitore') },
  { value: 'third_party_by_us', label: t('Verifica di terzi incaricati da noi') },
  { value: 'questionnaire_and_own_tests', label: t('Solo questionario e nostre prove') },
  { value: 'none', label: t('Non possiamo verificarla') },
];

export const OPINION_OPTIONS = [
  { value: 'favourable', label: t('Favorevole') },
  { value: 'favourable_with_notes', label: t('Favorevole con osservazioni') },
  { value: 'unfavourable', label: t('Contrario') },
];
export const OPINION_TEXT: Record<string, string> = Object.fromEntries(OPINION_OPTIONS.map((o) => [o.value, o.label]));

export const REQUEST_OPTIONS = [
  { value: 'restore', label: t('Ripristinare il livello concordato') },
  { value: 'remediation_plan', label: t('Un piano di rientro con scadenze') },
  { value: 'penalty', label: t('Applicare la penale prevista') },
  { value: 'cause_report', label: t('Una relazione sulle cause') },
  { value: 'written_reply', label: t('Una risposta scritta') },
];

export const PROVENANCE_TEXT: Record<string, string> = { own: t('nostra'), vendor: t('del fornitore'), mixed: t('mista'), third_party: t('di terzi') };

export const DISPUTE_STATUS_TEXT: Record<string, string> = {
  draft: t('Da inviare'),
  sent: t('Inviata, in attesa di risposta'),
  replied: t('Risposta ricevuta'),
  remedy_decided: t('Rimedio deciso'),
  closed: t('Chiusa'),
  escalated: t('Portata al livello superiore'),
};

export const PLAN_STATUS_TEXT: Record<string, string> = {
  on_time: t('nei tempi'),
  extended: t('prorogato'),
  extensions_exhausted: t('proroghe esaurite'),
  overdue: t('oltre il termine'),
  closed_verified: t('chiuso e verificato'),
};

export const EXIT_FACTORS: { key: 'exitCost' | 'alternatives' | 'portability' | 'integrationSpecificity'; label: string; help: string }[] = [
  { key: 'exitCost', label: t('Costo d’uscita'), help: t('1 = basso, 4 = molto alto') },
  { key: 'alternatives', label: t('Mancanza di alternative'), help: t('1 = molte alternative, 4 = nessuna') },
  { key: 'portability', label: t('Difficoltà a portare via i dati'), help: t('1 = facile, 4 = quasi impossibile') },
  { key: 'integrationSpecificity', label: t('Integrazioni su misura'), help: t('1 = standard, 4 = molto specifiche') },
];

/** "2026-11" → "novembre 2026" */
export function periodText(p: string | null | undefined): string {
  if (!p || !/^\d{4}-\d{2}$/.test(p)) return p ?? '';
  return new Intl.DateTimeFormat(locale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${p}-15T12:00:00Z`));
}

/** 99.1 → "99,1%" (con l'unità del livello) */
export function valueText(v: number | null | undefined, unit: string | null | undefined = '%'): string {
  if (v === null || v === undefined) return '—';
  const n = getLang() === 'en' ? String(v) : String(v).replace('.', ',');
  return unit === '%' ? `${n}%` : unit ? `${n} ${unit}` : n;
}

/** Limiti numerici del server (0.9.1, T-149): misure e soglie ±10⁹; penale e costo d'uscita fino a 10¹¹. */
/** Termini numerici delle clausole: le chiavi sono libere (il seed e i moduli usano noticeDays, notificationHours…). */
const TERM_TEXT: Record<string, (x: string) => string> = {
  noticeDays: (x) => t('preavviso di {x} giorni', { x }),
  noticedays: (x) => t('preavviso di {x} giorni', { x }),
  noticeHours: (x) => t('preavviso di {x} ore', { x }),
  notificationHours: (x) => t('notifica entro {x} ore', { x }),
  breachNoticeHours: (x) => t('notifica delle violazioni entro {x} ore', { x }),
  subprocessorNoticeDays: (x) => t('preavviso di {x} giorni sui sub-fornitori', { x }),
  auditsPerYear: (x) => t('{x} verifiche all’anno', { x }),
  returnDays: (x) => t('dati restituiti entro {x} giorni', { x }),
  availability: (x) => t('disponibilità {x}', { x }),
  giorni: (x) => t('{x} giorni', { x }),
  ore: (x) => t('{x} ore', { x }),
  massimale: (x) => t('massimale {x} €', { x }),
};

/** Nome in italiano di una chiave tecnica: per quelle note un'etichetta, per le altre la chiave resa leggibile. */
export const TERM_LABEL: Record<string, string> = {
  noticeDays: t('Giorni di preavviso'),
  noticeHours: t('Ore di preavviso'),
  notificationHours: t('Ore per la notifica'),
  breachNoticeHours: t('Ore per notificare le violazioni'),
  subprocessorNoticeDays: t('Giorni di preavviso sui sub-fornitori'),
  auditsPerYear: t('Verifiche all’anno'),
  returnDays: t('Giorni per restituire i dati'),
  availability: t('Disponibilità'),
};
/** Etichette note (anche quelle suggerite per famiglia) → chiave da salvare. Calcolata alla prima chiamata. */
let labelToKey: Record<string, string> | null = null;
function labelsToKeys() {
  labelToKey ??= Object.fromEntries([
    ...Object.values(CLAUSE_TERM_HINT).map((h) => [h.label.toLowerCase(), h.key] as const),
    ...Object.entries(TERM_LABEL).map(([k, l]) => [l.toLowerCase(), k] as const),
  ]);
  return labelToKey;
}

/** «subprocessorNoticeDays» → «subprocessor notice days»; «contest_deadline» → «contest deadline». */
function readableKey(key: string) {
  const s = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  if (getLang() === 'en') return s || key;
  return s.replace(/\bdays\b/g, 'giorni').replace(/\bhours\b/g, 'ore') || key; // i18n-ok
}
export function termLabel(key: string): string {
  return TERM_LABEL[key] ?? Object.values(CLAUSE_TERM_HINT).find((h) => h.key === key)?.label ?? readableKey(key);
}
/** Dal nome scritto nel modulo alla chiave da salvare: le etichette note tornano alla loro chiave, le altre restano come sono. */
export function termKey(label: string): string {
  const v = label.trim();
  return labelsToKeys()[v.toLowerCase()] ?? v;
}
export function termText(key: string, value: string | number): string {
  const x = typeof value === 'number' ? (getLang() === 'en' ? String(value) : String(value).replace('.', ',')) : value;
  const f = TERM_TEXT[key];
  return f ? f(x) : `${termLabel(key)}: ${x}`;
}

export const MEASURE_LIMIT = 1e9;
export const AMOUNT_LIMIT = 1e11;

/** Testo quando lo stato della verifica non è visibile (impiego di un altro responsabile, T-148). */
export const ASSESSMENT_HIDDEN = t('Non è un tuo impiego');

/**
 * Etichetta della verifica nella tabella degli impieghi (0.9.2): lo stato esplicito del server. Per una verifica decisa
 * e valida `assessmentLabel` porta l'esito («Adeguata», …); altrimenti «Da fare», «In corso», «In decisione», «Scaduta».
 * Stato null = impiego di un altro responsabile: l'esito non si mostra né si deduce.
 */
export function assessmentCellLabel(s: { assessmentState: string | null; assessmentStateLabel: string | null; assessmentLabel: string | null }): string {
  if (!s.assessmentState) return ASSESSMENT_HIDDEN;
  if (s.assessmentState === 'decided') return s.assessmentLabel ?? s.assessmentStateLabel ?? t('Decisa e valida');
  return s.assessmentStateLabel ?? s.assessmentLabel ?? t('Da fare');
}

/* ---------- Moduli: contratto, clausole, DPA, livelli, prova ---------- */

/** Che cosa serve ciascuna famiglia di clausole, in parole semplici. */
export const CLAUSE_HELP: Record<string, string> = {
  change_notice: t('Il fornitore deve avvisarci prima di cambiare il modello o il servizio, e lasciarci il tempo di provarlo. Serve il numero di giorni di preavviso.'),
  audit_rights: t('Possiamo verificare (o far verificare) come lavora il fornitore. Serve dire come e quanto spesso.'),
  security_incident_notice: t('Il fornitore ci avvisa degli incidenti di sicurezza entro un numero di ore: senza ore non riusciamo a rispettare le 72 ore del Garante.'),
  service_levels: t('I livelli di servizio misurabili e che cosa succede se non sono rispettati. Basta almeno un livello esigibile allegato al contratto.'),
  exit: t('Come lasciamo il fornitore: in che formato e in quanto tempo ci restituisce i dati. Vale come esercitata l’ultima prova di esportazione del piano d’uscita.'),
  documentation_cooperation: t('Il fornitore ci dà i documenti che la legge ci chiede (istruzioni, informazioni tecniche) e collabora con le autorità.'),
  liability_insurance: t('Chi risponde dei danni e con quale copertura assicurativa.'),
};

/** Termine numerico suggerito per famiglia (le chiavi sono libere: il server conta solo che ci siano numeri). */
export const CLAUSE_TERM_HINT: Record<string, { key: string; label: string }> = {
  change_notice: { key: 'noticeDays', label: t('Giorni di preavviso') },
  audit_rights: { key: 'auditsPerYear', label: t('Verifiche all’anno') },
  security_incident_notice: { key: 'notificationHours', label: t('Ore per la notifica') },
  service_levels: { key: 'livelli allegati', label: t('Livelli allegati al contratto') },
  exit: { key: 'returnDays', label: t('Giorni per restituire i dati') },
  documentation_cooperation: { key: 'giorni', label: t('Giorni per consegnare i documenti') },
  liability_insurance: { key: 'massimale', label: t('Massimale (€)') },
};

export const PRESENT_OPTIONS = [
  { value: 'yes', label: t('C’è') },
  { value: 'partial', label: t('In parte') },
  { value: 'no', label: t('Manca') },
  { value: 'unknown', label: t('Non so') },
] as const;

/** Le otto lettere dell'art. 28(3) GDPR, in parole semplici. */
export const ART28_LETTERS: { key: string; label: string }[] = [
  { key: 'a', label: t('Tratta i dati solo su nostre istruzioni scritte') },
  { key: 'b', label: t('Chi tratta i dati è vincolato alla riservatezza') },
  { key: 'c', label: t('Adotta misure di sicurezza adeguate') },
  { key: 'd', label: t('Usa sub-fornitori solo con la nostra autorizzazione') },
  { key: 'e', label: t('Ci aiuta a rispondere alle richieste degli interessati') },
  { key: 'f', label: t('Ci aiuta con sicurezza, violazioni e valutazioni d’impatto') },
  { key: 'g', label: t('A fine servizio cancella o restituisce i dati') },
  { key: 'h', label: t('Ci dà le informazioni e permette le verifiche') },
];

export const TRANSFER_MECHANISMS = [
  { value: 'adequacy', label: t('Decisione di adeguatezza') },
  { value: 'scc', label: t('Clausole contrattuali tipo') },
  { value: 'bcr', label: t('Norme vincolanti d’impresa') },
  { value: 'derogation', label: t('Deroga (art. 49)') },
] as const;

export const SLA_FAMILY_OPTIONS = [
  { value: 'technical', label: t('Tecnico (disponibilità, tempi di risposta)') },
  { value: 'outcome_quality', label: t('Qualità delle risposte') },
  { value: 'contractual_obligation', label: t('Adempimento (preavvisi, documenti)') },
] as const;

export const SLA_SOURCE_OPTIONS = [
  { value: 'own', label: t('Lo misuriamo noi') },
  { value: 'mixed', label: t('Lo misuriamo noi e lo dichiara il fornitore') },
  { value: 'vendor_only', label: t('Lo dichiara solo il fornitore') },
] as const;

export const SLA_WINDOW_OPTIONS = [
  { value: 'day', label: t('Ogni giorno') },
  { value: 'week', label: t('Ogni settimana') },
  { value: 'month', label: t('Ogni mese') },
  { value: 'quarter', label: t('Ogni trimestre') },
  { value: 'event', label: t('A ogni evento (es. ogni modifica)') },
] as const;

/** Tipi di documento (AF.2) in parole semplici, per gli elenchi di scelta. */
export const DOC_KIND_TEXT: Record<string, string> = {
  document: t('documento'),
  management_system_certification: t('certificazione'),
  vendor_report: t('rendiconto del fornitore'),
  own_measurement: t('nostra misura'),
  test_report: t('rapporto di prova'),
  contract: t('contratto'),
  dpa: t('accordo sui dati'),
  letter: t('lettera'),
  other: t('altro'),
};

/**
 * Dove porta l'azione principale del «Prossimo passo» (AF.3). null = si fa nella pagina corrente.
 * Chiavi del server (view.ts): prepare_dispute, copy_letter, open_dispute, decide, open_decision, give_opinion,
 * open_renewal, start_assessment, open_assessment, complete_task, open_task.
 */
export function actionHref(a: VendorAction, vendorId: string): string | null {
  switch (a.kind) {
    case 'prepare_dispute':
    case 'copy_letter':
    case 'open_dispute':
      return a.disputeId ? `/fornitori/${vendorId}/contestazioni/${a.disputeId}` : null;
    case 'open_renewal':
      return `/fornitori/${vendorId}/rinnovo${a.contractId ? `?contratto=${a.contractId}` : ''}`;
    case 'open_assessment':
      return a.assessmentId ? `/fornitori/${vendorId}/verifiche/${a.assessmentId}` : a.taskId ? `/attivita/${a.taskId}` : null;
    case 'give_opinion':
      if (a.assessmentId) return `/fornitori/${vendorId}/verifiche/${a.assessmentId}#parere`;
      if (a.contractId) return `/fornitori/${vendorId}/rinnovo?contratto=${a.contractId}#parere`;
      return a.taskId ? `/attivita/${a.taskId}` : null;
    case 'open_decision':
    case 'decide':
      return a.taskId ? `/attivita/${a.taskId}` : null;
    default:
      return a.taskId ? `/attivita/${a.taskId}` : null;
  }
}

/** Parole semplici per le porte e la segregazione (AF.1, AF.10). */
const UNMET_TEXT: Record<string, string> = {
  five_elements: t('mancano alcuni dei cinque elementi (fatto, prove, clausola, effetto, richiesta): completali e salva'),
  own_evidence: t('serve almeno una prova nostra o mista: il solo rendiconto del fornitore non basta'),
  answers_complete: t('manca la risposta ad alcune domande (anche «Nessuna risposta» va bene)'),
  verifiability: t('va indicato quanto possiamo verificare la soluzione'),
  own_test: t('manca la prova su nostri casi reali, con criteri bloccati prima dei risultati'),
  sla_history: t('servono nostre misure per almeno 6 mesi su ogni livello periodico'),
  alternatives: t('serve almeno un’alternativa valutata, o il motivo per cui non ce ne sono'),
  exit_plan: t('il piano d’uscita va riesaminato (l’ultimo riesame ha più di 12 mesi)'),
  non_waivable: t('va indicato, per ciascuno dei cinque requisiti non cedibili, se è nella proposta del fornitore'),
  non_waivable_present: t('un requisito non cedibile manca nella proposta: si può rinnovare solo «a condizioni», nominandolo'),
};

/** Nomi dei campi in parole semplici, per gli errori di validazione del server. */
const FIELD_TEXT: Record<string, string> = {
  vendorValue: t('il valore del fornitore'),
  ownValue: t('il nostro valore'),
  'threshold.value': t('la soglia'),
  penaltyAmount: t('l’importo della penale'),
  exitCostEstimate: t('il costo d’uscita stimato'),
  newDueDate: t('la nuova scadenza'),
  sentAt: t('la data di invio'),
  receivedAt: t('la data della risposta'),
  requestDueDate: t('la data entro cui chiedi una risposta'),
  finalDueDate: t('il termine finale'),
  endDate: t('la scadenza del contratto'),
  startDate: t('l’inizio del contratto'),
  noticeDeadline: t('il termine di disdetta'),
  documentId: t('il documento'),
  documentIds: t('gli allegati'),
  systemIds: t('gli impieghi scelti'),
  systemId: t('l’impiego'),
  signedAt: t('la data di firma'),
  art28Items: t('le lettere dell’art. 28'),
  lastExercisedAt: t('la data dell’ultimo esercizio del diritto'),
  'threshold.unit': t('l’unità della soglia'),
  contestDeadlineDays: t('i giorni per contestare'),
  decadenceDays: t('i giorni di decadenza'),
  criteria: t('i criteri'),
  results: t('i risultati'),
  versionTested: t('la versione provata'),
  family: t('la famiglia'),
};

const CLAUSE_NAME: Record<string, string> = {
  change_notice: t('Preavviso delle modifiche'),
  audit_rights: t('Diritto di verifica'),
  security_incident_notice: t('Notifica degli incidenti'),
  service_levels: t('Livelli di servizio'),
  exit: t('Uscita e restituzione dei dati'),
  documentation_cooperation: t('Documentazione e collaborazione'),
  liability_insurance: t('Responsabilità e assicurazione'),
};

const itDate = (iso: string, withTime = false) => {
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}), timeZone: iso.length === 10 ? 'UTC' : undefined }).format(d);
};

/** Messaggi del 400 di validazione: prima i casi noti (0.9.1), poi il primo campo indicato. */
function validationText(err: ApiError): string {
  const det = err.details as Record<string, unknown>;
  // T-144: proroga oltre il tetto fissato all'apertura del piano
  if (det.field === 'newDueDate' && typeof det.maxDueDate === 'string') {
    const final = typeof det.finalDueDate === 'string' ? t(' del {date}', { date: itDate(det.finalDueDate) }) : '';
    return t('La proroga non può andare oltre il {date}: è il tetto fissato all’apertura del piano (termine finale{final} più la durata del piano). Scegli una data entro quel giorno.', { date: itDate(det.maxDueDate), final });
  }
  // T-147: invio anteriore alla registrazione della contestazione
  if (det.field === 'sentAt' && typeof det.createdAt === 'string') {
    return t('La data di invio non può essere precedente alla registrazione della contestazione ({date}). Indica quando l’hai davvero inviata.', { date: itDate(det.createdAt, true) });
  }
  // esigibilità di una clausola diversa da quella proposta dalla piattaforma
  if (det.field === 'enforceableRationale' && typeof det.proposed === 'boolean') {
    const fam = typeof det.family === 'string' ? t(' per «{name}»', { name: CLAUSE_NAME[det.family] ?? det.family }) : '';
    return t('La piattaforma propone «{choice}»{fam}. Se scegli diversamente, scrivi perché (almeno 10 caratteri), oppure lascia decidere alla piattaforma.', { choice: det.proposed ? t('si può far valere') : t('non si può far valere'), fam });
  }
  if (det.field === 'documentIds') return t('Uno degli allegati non è un documento di questo fornitore (o non esiste più): toglilo e riprova.');
  if (det.field === 'systemIds') return t('Non si può usare l’accordo come prova per uno degli impieghi scelti: {message}.', { message: err.message });
  const issues = Array.isArray(det.issues) ? (det.issues as { path?: string; message?: string }[]) : [];
  const path = typeof det.field === 'string' ? det.field : issues[0]?.path ?? '';
  const key = path.split('.').slice(-2).join('.') in FIELD_TEXT ? path.split('.').slice(-2).join('.') : path.split('.').pop() ?? '';
  const name = FIELD_TEXT[key];
  if (name && ['vendorValue', 'ownValue', 'threshold.value'].includes(key) && issues.some((i) => /less than|greater than|too_big|too_small/i.test(i.message ?? ''))) {
    return t('Controlla {name}: deve stare tra −1.000.000.000 e 1.000.000.000.', { name });
  }
  if (name && ['penaltyAmount', 'exitCostEstimate'].includes(key) && issues.length) {
    return t('Controlla {name}: deve essere tra 0 e 100.000.000.000 di euro.', { name });
  }
  if (name) return t('Controlla {name}: {problem}.', { name, problem: typeof det.field === 'string' ? err.message : t('il valore non è accettato') });
  if (typeof det.field === 'string') return t('Controlla il campo indicato: {message}', { message: err.message });
  return errorMessage(err);
}

/**
 * Segregazione dei compiti (AF.1, 0.9.1 T-145/T-146): il server rifiuta chi ha istruito la verifica o il fascicolo,
 * chi gestisce il rapporto con il fornitore e il responsabile dell'impiego. Il messaggio del server dice quale regola.
 */
export function sodText(err: ApiError): string {
  return t('Non puoi farlo tu, per la separazione dei compiti: {reason}. Chi ha istruito la verifica o preparato il fascicolo del rinnovo, chi gestisce il rapporto con il fornitore e il responsabile dell’impiego non decidono: decide un’altra persona.', { reason: err.message.replace(/\s*\(SoD-VEN-\d\)\.?$/, '').replace(/\.$/, '') });
}

export function vendorError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'SEGREGATION_OF_DUTIES') return sodText(err);
    if (err.code === 'FORBIDDEN') return t('Il tuo ruolo non può fare questa operazione sui fornitori.');
    if (err.code === 'GATE_NOT_SATISFIED' && Array.isArray(err.details.unmet)) {
      const parts = (err.details.unmet as { key?: string; label?: string }[]).map((u) => UNMET_TEXT[u.key ?? ''] ?? u.label ?? u.key ?? '');
      return t('Non ancora: {parts}.', { parts: parts.join('; ') });
    }
    if (err.code === 'PENALTY_PROVIDED') return t('La contestazione chiede la penale: non si può dire che il contratto non la prevede. Applicala, oppure proponi la rinuncia (la decide il CAIO, con una motivazione).');
    if (err.code === 'RENEWAL_DOSSIER_FROZEN') return t('Il fascicolo del rinnovo è chiuso: è già passato ai pareri o alla decisione. Si riapre solo se chi decide sceglie «Rimanda al fascicolo».');
    if (err.code === 'OWN_TEST_RESULTS_RECORDED') return t('I risultati della prova su nostri casi sono già registrati per questa raccolta: una nuova prova si carica solo dopo «Rimanda alla raccolta».');
    if (err.code === 'ASSESSMENT_NOT_EDITABLE') return t('La verifica è già passata ai pareri o alla decisione: risposte e prova non si modificano più.');
    if (err.code === 'CRITERIA_FROZEN') return t('I criteri della prova sono già bloccati: non si cambiano più, così la prova non si adatta ai risultati.');
    if (err.code === 'CRITERIA_NOT_FROZEN') return t('Prima blocca i criteri, poi carica i risultati: così la prova non si adatta all’esito.');
    if (err.code === 'DPA_MISSING') return t('Il contratto non ha ancora un accordo sul trattamento dei dati: registralo prima di usarlo come prova.');
    if (err.code === 'UNSUPPORTED_FILE_TYPE') return t('Tipo di file non ammesso: carica un PDF, DOCX, XLSX, PNG, JPEG, TXT o CSV.');
    if (err.code === 'FILE_TOO_LARGE') return t('Il file è troppo grande: riducilo o caricane uno più piccolo.');
    if (err.code === 'NOT_FOUND') return t('Non trovato, oppure non è visibile con il tuo ruolo (il responsabile di un impiego vede solo le verifiche e le attività dei propri impieghi).');
    if (err.code === 'VALIDATION_ERROR') return validationText(err);
  }
  return errorMessage(err);
}
