/**
 * Contratto 0.9.6 (T-205): una riduzione della tutela in sospeso non blocca mai chi protegge.
 * Dalla 0.10.0 i testi arrivano dal server (`reduction` nelle attività, `details.meanwhile|protect|reopensAtText` nei
 * 409, `pendingRevision.meanwhile` negli incidenti): le tabelle qui sotto restano SOLO come riserva quando il campo
 * manca (server più vecchio, risposte senza testo). Stessi testi della tabella del contratto: non inventarli qui.
 */
import { locale, t } from '../i18n';

export const MEANWHILE: Record<string, string> = {
  severity_downgrade: t('la gravità più alta, con i suoi termini.'),
  obligation_exclusion: t('la comunicazione è dovuta: il termine corre e i solleciti partono.'),
  incident_not_incident: t('è un incidente: la classificazione prosegue.'),
  containment_ratification: t('la misura urgente resta in vigore.'),
  containment_confirmation: t('il contenimento non è confermato: il termine corre.'),
  penalty_waiver: t('la penale non è rinunciata.'),
  plan_escalation: t('il piano resta oltre il termine, senza proroga.'),
  action_postponement: t('la scadenza attuale.'),
  action_review: t('l’azione resta da eseguire con la scadenza attuale.'),
};

/** Che cosa resta quando la proposta decade perché nessuno può deciderla. */
export const AFTER_LAPSE: Record<string, string> = {
  severity_downgrade: t('resta la gravità più alta, con i suoi termini.'),
  obligation_exclusion: t('la comunicazione è ancora dovuta e il termine corre.'),
  incident_not_incident: t('resta un incidente: la classificazione prosegue.'),
  containment_ratification: t('la misura urgente resta in vigore.'),
  containment_confirmation: t('il contenimento è ancora da confermare e il termine corre.'),
  penalty_waiver: t('la penale non è rinunciata e va decisa di nuovo.'),
  action_postponement: t('resta la scadenza attuale.'),
  action_review: t('l’azione torna «da fare» con la scadenza attuale.'),
};

/** Frase per una risposta 202 con `lapsed: true` (mai «inviata, in attesa»). */
export function lapsedText(category: string): string {
  return t('La proposta non è stata approvata perché non c’è nessuno che possa deciderla. Resta tutto com’era: {rest}', { rest: AFTER_LAPSE[category] ?? t('vale quello che valeva prima.') });
}

/** Categorie per cui il server applica i nuovi 409 (0.9.7): mai un «riprova» su queste. */
export const NO_RETRY_CODES = ['NO_DECIDER', 'REDUCTION_REPEAT_LIMIT'];

/** La risposta del server dice che la proposta è già decaduta? */
export function isLapsed(res: unknown): boolean {
  return !!res && typeof res === 'object' && (res as { lapsed?: unknown }).lapsed === true;
}

/**
 * Contratto 0.9.7 (T-207): che cosa resta sempre possibile per alzare la tutela, per categoria. Serve quando una
 * riduzione non si può riproporre: la persona sa subito che la strada che protegge è aperta.
 */
export const PROTECT_TEXT: Record<string, string> = {
  severity_downgrade: t('alzare la gravità o disporre una misura di contenimento'),
  obligation_exclusion: t('inviare la comunicazione'),
  incident_not_incident: t('classificare l’incidente'),
  penalty_waiver: t('applicare la penale'),
  action_postponement: t('eseguire l’azione, allegare la prova e dichiararla eseguita'),
  action_review: t('eseguire l’azione, allegare la prova e dichiararla eseguita'),
};

/** Che cosa resta in vigore, detto come frase intera («Resta: …»). */
const stays = (category: string | null | undefined) => MEANWHILE[category ?? ''] ?? t('quello che valeva prima.');

/**
 * 409 NO_DECIDER (0.9.7): la stessa riduzione è già decaduta perché nessuno poteva deciderla e nessuno è ancora
 * ammesso. Mai un «riprova»: si dice che cosa manca, che finché non cambia non si ripropone e che cosa vale.
 * `need` è quello che il server dice che serve (per esempio «un CAIO attivo senza legami con l’incidente»).
 */
export function noDeciderText(category: string | null | undefined, need: string | null | undefined, server?: { meanwhile?: string | null }): string {
  const n = (need ?? '').trim().replace(/[.\s]+$/, '');
  const stay = server?.meanwhile ? server.meanwhile : t('Resta: {what}', { what: stays(category) });
  return t('Non c’è nessuno che possa deciderla: {need}. La stessa proposta è già decaduta per questo motivo: finché la situazione non cambia non si può riproporre. {stay}', {
    need: n ? t('serve {who}', { who: n }) : t('nessuna persona ammessa è disponibile adesso'),
    stay,
  });
}

/**
 * 409 REDUCTION_REPEAT_LIMIT (0.9.7): tre proposte non approvate in 30 giorni. Si dice il limite, quando si riapre
 * (il server non dà la data esatta: la finestra è mobile) e che alzare la tutela resta sempre possibile.
 */
export function repeatLimitText(
  category: string | null | undefined,
  count: number | null | undefined,
  windowDays: number | null | undefined,
  server?: { meanwhile?: string | null; protect?: string | null; reopensAtText?: string | null },
): string {
  const n = typeof count === 'number' && count > 0 ? count : 3;
  const days = typeof windowDays === 'number' && windowDays > 0 ? windowDays : 30;
  const protect = server?.protect ?? PROTECT_TEXT[category ?? ''];
  // 0.10.0: il server dice da quando si può riproporre («3 gennaio 2027»)
  const when = server?.reopensAtText
    ? t('Si potrà riproporre dal {date}, oppure prima se chi governa (il CAIO senza legami con il caso, altrimenti il vertice) riapre le proposte con un motivo.', { date: server.reopensAtText })
    : t('Si potrà di nuovo quando la più vecchia di quelle proposte avrà più di {days} giorni, oppure se chi governa (il CAIO senza legami con il caso, altrimenti il vertice) riapre le proposte con un motivo.', { days });
  const stay = server?.meanwhile ? server.meanwhile : t('Resta: {what}', { what: stays(category) });
  const raise = protect ? t('Alzare la tutela resta sempre possibile: per esempio {protect}.', { protect }) : t('Alzare la tutela resta sempre possibile.');
  return `${t('Questa riduzione è già stata proposta {n} volte negli ultimi {days} giorni senza essere approvata: per ora non si può riproporre.', { n, days })} ${when} ${stay} ${raise}`;
}

/** 409 REOPEN_LIMIT (0.9.9): una riapertura per oggetto ogni 30 giorni. */
export function reopenLimitText(lastReopenedAt: string | null, reopenableAt: string | null, windowDays: number | null): string {
  const d = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(locale(), { day: 'numeric', month: 'long' }) : null);
  const days = windowDays && windowDays > 0 ? windowDays : 30;
  const last = d(lastReopenedAt);
  const next = d(reopenableAt);
  const first = last ? t('Le proposte su questo oggetto sono già state riaperte il {date}', { date: last }) : t('Le proposte su questo oggetto sono già state riaperte');
  const again = next ? t(': si riaprono al massimo una volta ogni {days} giorni, quindi di nuovo dal {date}.', { days, date: next }) : t(': si riaprono al massimo una volta ogni {days} giorni.', { days });
  return `${first}${again} ${t('Intanto resta com’è.')}`;
}

/** Esiti di attività ed eventi nuovi (0.9.6), detti in parole. */
export const OUTCOME_TEXT: Record<string, string> = {
  lapsed_no_decider: t('Non approvata: manca chi può decidere. Resta tutto com’era.'),
  superseded: t('Superata: nel frattempo qualcuno ha fatto il passo che protegge.'),
};
export const EVENT_TEXT: Record<string, string> = {
  'decision.lapsed_no_decider': t('Proposta decaduta: nessuno poteva deciderla, resta tutto com’era'),
  'task.reassigned_after_deactivation': t('Attività passata a un’altra persona perché chi la aveva è stato disattivato'),
  'obligation.exclusion_superseded': t('Proposta di esclusione superata: la comunicazione è stata inviata o riportata a «dovuta»'),
  'vendor.penalty_waiver_superseded': t('Rinuncia alla penale superata: la penale è stata applicata'),
  'action.reduction_superseded': t('Rinvio o riesame superato: l’azione è stata dichiarata eseguita'),
  'incident.severity_downgrade_superseded': t('Abbassamento della gravità superato da una nuova classificazione'),
  // 0.9.7
  'decision.reduction_insistence': t('La stessa riduzione è stata proposta più volte senza essere approvata: informato il vertice'),
  // 0.9.8
  'decision.reduction_reopened': t('Proposte riaperte con un motivo: il conteggio riparte da zero'),
  'job.item_failed': t('Il giro automatico non è riuscito a elaborare questo oggetto: gli altri sono andati avanti'),
  'audit.chain_broken': t('Controllo del registro: righe alterate'),
  'task.not_returned': t('Attività non restituita alla persona riattivata: nel frattempo non può più deciderla, la segue chi la regola ammette'),
  'wizard.session_closed': t('Sessione del Wizard chiusa senza invio'),
  'wizard.session_closed_by_other': t('Sessione del Wizard chiusa da un’altra persona, con il motivo'),
  // revisione della gravità
  'incident.severity_revised': t('Gravità rivista'),
  'incident.severity_downgrade_requested': t('Chiesto di abbassare la gravità: decide un’altra persona'),
  'incident.severity_downgrade_approved': t('Gravità più bassa autorizzata'),
  'incident.severity_downgrade_rejected': t('Gravità più bassa non autorizzata: resta quella di prima'),
};
