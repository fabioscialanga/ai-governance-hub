/**
 * audit-0.11.0 (giro 18, voce 6): testi del server per «che cosa succede se non lo fai» e «che cosa succede dopo».
 * Prima li scriveva il frontend per stato (parole sue); ora arrivano dal server, una sola fonte.
 * `consequenceIfIgnored` dell'attività resta quello scritto alla nascita, se c'è: questi sono i testi di riserva per
 * le attività che non lo hanno (soprattutto quelle che non sono decisioni).
 */

/** Che cosa succede se l'attività resta ferma, per categoria. */
const CONSEQUENCE_BY_CATEGORY: Record<string, string> = {
  action_todo: 'Se non la esegui, il problema che l’azione deve correggere resta aperto e ciò da cui nasce non si chiude.',
  action_verification: 'Se non la verifichi, l’azione resta «dichiarata eseguita» senza conferma e ciò da cui nasce non si chiude.',
  audit_finding_decision: 'Se non decidi, il rilievo resta senza decisione e l’azione per correggerlo non parte.',
  audit_pertinence_review: 'Se non la esamini, la richiesta di non pertinenza resta sospesa e il controllo non si chiude.',
  audit_plan: 'Se non lo prepari, il piano annuale delle verifiche resta in bozza e le verifiche non partono.',
  audit_step_criteria: 'Se non completi questo passo, la verifica resta ferma qui e la relazione non arriva al vertice.',
  audit_step_fieldwork: 'Se non completi questo passo, la verifica resta ferma qui e la relazione non arriva al vertice.',
  audit_step_follow_up: 'Se non completi questo passo, non si sa se i rilievi sono stati corretti.',
  audit_step_independence: 'Se non dichiari la tua indipendenza, non puoi lavorare sulla verifica e la squadra resta incompleta.',
  audit_step_reporting: 'Se non completi la relazione, i risultati della verifica non arrivano al vertice.',
  board_report: 'Se non la prepari, il vertice non riceve la relazione prevista.',
  change: 'Se non la completi, la modifica dell’impiego resta in sospeso e valgono i dati di prima.',
  documents: 'Se non li prepari, l’impiego resta senza i documenti richiesti e il percorso non avanza.',
  evidence: 'Se non carichi la prova, il controllo resta scoperto e il percorso dell’impiego non avanza.',
  evidence_review: 'Se non la esamini, la prova resta in attesa e il controllo non risulta coperto.',
  incident_actions: 'Se le azioni correttive non partono, l’incidente non si può chiudere.',
  incident_containment: 'Se il danno non è sotto controllo, l’incidente può aggravarsi; i termini delle comunicazioni corrono comunque.',
  incident_obligations: 'Se non decidi le comunicazioni, i termini previsti possono scadere.',
  incident_triage: 'Se non classifichi la gravità, non si sa chi avvisare né entro quando; i termini corrono comunque.',
  onboarding: 'Se non completi questo passo, l’impiego resta fermo nel percorso di avvio.',
  opinion: 'Se non dai il parere, la decisione resta ferma o si prende senza il tuo contributo.',
  oversight_alarm: 'Se non lo valuti, l’allarme resta aperto e non si sa se il controllo umano funziona.',
  oversight_approval: 'Se non decidi, il controllo umano descritto non vale e la decisione su persone resta senza regola.',
  oversight_assessment: 'Se non lo valuti, non si sa se il controllo umano sulle decisioni funziona davvero.',
  oversight_metrics: 'Se non inserisci i dati del periodo, non si vede se chi esamina controlla davvero o approva e basta.',
  person_reinsert: 'Se non decidi, la persona resta fuori dalle attività che le spetterebbero.',
  policy: 'Se non la completi, la politica resta in bozza e valgono le regole precedenti.',
  qualification: 'Se non la completi, la designazione non è confermata e non vale.',
  rca_write: 'Se non scrivi l’analisi delle cause, l’incidente non passa alle azioni correttive.',
  shadow_ai: 'Se non lo esamini, l’uso non autorizzato continua senza regole.',
  vendor_assessment: 'Se non fai la verifica, il fornitore si usa senza sapere che cosa manca per questo impiego.',
  vendor_dispute: 'Se non la segui, il termine per contestare al fornitore può scadere.',
  vendor_renewal: 'Se non la prepari, il contratto arriva alla scadenza senza una decisione su rinnovo, rinegoziazione o uscita.',
  wizard_prohibited_notice: 'È un avviso: se non lo apri, non sai che un possibile uso vietato aspetta una decisione.',
  wizard_return: 'Se non rispondi, la proposta resta ferma; senza attività la sessione scade dopo 30 giorni.',
};

const CONSEQUENCE_BY_KIND: Record<string, string> = {
  decision: 'Se non decidi, la richiesta resta ferma e ciò che ne dipende non parte.',
  review: 'Se non la esamini, ciò che aspetta il tuo esame resta in attesa.',
  action: 'Se non lo fai, il lavoro resta fermo a questo passo.',
};

/** `consequenceIfIgnored` dell'attività: quello scritto alla nascita, altrimenti il testo di riserva (giro 18, voce 6). */
export function consequenceOf(t: { kind: string; category: string; consequenceIfIgnored: string | null }): string | null {
  return t.consequenceIfIgnored ?? CONSEQUENCE_BY_CATEGORY[t.category] ?? CONSEQUENCE_BY_KIND[t.kind] ?? null;
}

/** Incidenti: che cosa succede dopo il passo dello stato attuale. */
export const INCIDENT_NEXT: Record<string, string> = {
  reported: 'Dalla gravità dipendono i tempi e chi va avvisato.',
  triage: 'Dalla gravità dipendono i tempi e chi va avvisato.',
  containing: 'Confermato il contenimento, si decidono le comunicazioni e si cercano le cause.',
  contained: 'Decise le comunicazioni, si cercano le cause.',
  analysis: 'Dalle cause nascono le azioni correttive.',
  reopened: 'Rivista l’analisi, dalle cause nascono le azioni correttive.',
  actions: 'Quando le azioni sono verificate, l’incidente si può chiudere.',
  closure_check: 'Fatto il controllo, l’incidente si chiude e resta nel registro.',
};

/** Fornitori: che cosa succede dopo, secondo il segnale principale della riga. */
export const VENDOR_NEXT: Record<string, string> = {
  breach_to_contest: 'Il fornitore riceve la contestazione e ha un termine per rispondere.',
  renewal_due: 'Si decide se rinnovare, rinegoziare o uscire, prima della scadenza del contratto.',
  assessment_missing: 'Con la verifica fatta il fornitore si può usare, o si sa che cosa manca.',
  dpa_missing: 'Con l’accordo sui dati firmato il fornitore può trattare dati personali.',
  right_never_exercised: 'Si sa se il diritto previsto dal contratto funziona davvero.',
};

/** Sorveglianza umana: che cosa succede dopo, per tipo di attività. */
export const OVERSIGHT_NEXT: Record<string, string> = {
  create_point: 'Si descrive come una persona controlla quella decisione, poi il controllo va approvato.',
  early_verification: 'Si capisce se il controllo umano funziona davvero, prima che il problema si allarghi.',
  oversight_approval: 'Il controllo diventa la regola per chi esamina le decisioni.',
  oversight_alarm: 'La valutazione decide se servono correzioni o una verifica.',
  oversight_assessment: 'La valutazione decide se servono correzioni o una verifica.',
  oversight_metrics: 'Con i dati si vede se chi esamina controlla davvero o approva e basta.',
};

/** Azioni: che cosa succede dopo, per stato (con il nome di chi verifica, se c'è). */
export function actionNext(status: string, verifierName: string | null): string | null {
  if (status === 'open') return verifierName ? `Eseguita l’azione, ${verifierName} controlla che abbia funzionato.` : 'Eseguita l’azione, una persona senza legami controlla che abbia funzionato.';
  if (status === 'declared_done') return 'Se la verifica va bene l’azione si chiude, altrimenti torna a chi l’ha eseguita.';
  if (status === 'under_review') return 'Deciso il riesame, l’azione riprende o si chiude.';
  if (status === 'awaiting_decision') return 'Decisa la proposta, l’azione parte con chi la esegue e una data.';
  return null;
}

/**
 * giro 18 (voce 12): testi delle riduzioni della tutela per categoria (tabella T-205 del contratto), dal server.
 * `meanwhile`: che cosa vale mentre la proposta attende; `afterLapse`: che cosa resta se decade perché nessuno può
 * deciderla; `superseded`: perché è superata quando qualcuno fa il passo che protegge; `protect`: che cosa resta
 * sempre possibile per alzare la tutela.
 */
export type ReductionTexts = { meanwhile: string; afterLapse: string | null; superseded: string | null; protect: string | null };
export const REDUCTION_TEXTS: Record<string, ReductionTexts> = {
  severity_downgrade: {
    meanwhile: 'Nel frattempo vale la gravità più alta, con i suoi termini.',
    afterLapse: 'Resta la gravità più alta, con i suoi termini.',
    superseded: 'Superata: nel frattempo la gravità è stata classificata di nuovo.',
    protect: 'alzare la gravità o disporre una misura di contenimento',
  },
  obligation_exclusion: {
    meanwhile: 'Nel frattempo la comunicazione è dovuta: il termine corre e i solleciti partono.',
    afterLapse: 'La comunicazione è ancora dovuta e il termine corre.',
    superseded: 'Superata: la comunicazione è stata inviata o riportata a «dovuta».',
    protect: 'inviare la comunicazione',
  },
  incident_not_incident: {
    meanwhile: 'Nel frattempo è un incidente: la classificazione prosegue.',
    afterLapse: 'Resta un incidente: la classificazione prosegue.',
    superseded: null,
    protect: 'classificare l’incidente',
  },
  containment_ratification: {
    meanwhile: 'Nel frattempo la misura urgente resta in vigore.',
    afterLapse: 'La misura urgente resta in vigore.',
    superseded: null,
    protect: null,
  },
  containment_confirmation: {
    meanwhile: 'Nel frattempo il contenimento non è confermato: il termine corre.',
    afterLapse: 'Il contenimento è ancora da confermare e il termine corre.',
    superseded: null,
    protect: null,
  },
  penalty_waiver: {
    meanwhile: 'Nel frattempo la penale non è rinunciata.',
    afterLapse: 'La penale non è rinunciata e va decisa di nuovo.',
    superseded: 'Superata: la penale è stata applicata.',
    protect: 'applicare la penale',
  },
  plan_escalation: {
    meanwhile: 'Nel frattempo il piano resta oltre il termine, senza proroga.',
    afterLapse: null,
    superseded: null,
    protect: null,
  },
  action_postponement: {
    meanwhile: 'Nel frattempo vale la scadenza attuale.',
    afterLapse: 'Resta la scadenza attuale.',
    superseded: 'Superata: l’azione è stata dichiarata eseguita.',
    protect: 'eseguire l’azione, allegare la prova e dichiararla eseguita',
  },
  action_review: {
    meanwhile: 'Nel frattempo l’azione resta da eseguire con la scadenza attuale.',
    afterLapse: 'L’azione torna «da fare» con la scadenza attuale.',
    superseded: 'Superata: l’azione è stata dichiarata eseguita.',
    protect: 'eseguire l’azione, allegare la prova e dichiararla eseguita',
  },
  comparison_reference_lowering: {
    meanwhile: 'Nel frattempo vale il riferimento attuale del confronto.',
    afterLapse: 'Resta il riferimento attuale del confronto.',
    superseded: 'Superata: nel frattempo il riferimento è stato alzato o confermato.',
    protect: 'alzare il riferimento o lasciarlo com’è',
  },
};

/** Esito in parole di una proposta di riduzione chiusa (decaduta o superata), altrimenti null. */
export function reductionOutcomeText(category: string, outcome: string | null): string | null {
  const r = REDUCTION_TEXTS[category];
  if (!r || !outcome) return null;
  if (outcome === 'lapsed_no_decider') return `Non approvata: manca chi può decidere. ${r.afterLapse ?? 'Resta tutto com’era.'}`;
  if (outcome === 'superseded') return r.superseded ?? 'Superata: nel frattempo qualcuno ha fatto il passo che protegge.';
  return null;
}
