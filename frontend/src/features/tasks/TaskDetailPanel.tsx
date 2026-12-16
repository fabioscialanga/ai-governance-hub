import { NudgeButton } from '../../components/NudgeButton';
import { mayReopen, ReopenReductions } from '../../components/ReopenReductions';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { revealElement } from '../../lib/reveal';
import { AFTER_LAPSE, MEANWHILE, OUTCOME_TEXT } from '../../lib/pendingReduction';
import { plainLaw } from '../../lib/plainLaw';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useCatalogRequirements, useCompleteTask, useDecide, useEvidence, useMe, useProposals, useResolveProposal, useReviewEvidence, useShortNameOf, useSystem, useTask } from '../../api/hooks';
import { ApiError, downloadEvidenceFile, errorMessage, segregationText } from '../../api/client';
import type { DecisionAction, TaskCondition, TaskDetail } from '../../api/types';
import { ProposalCard } from '../../components/ProposalCard';
import { DeclarationSummary } from '../../components/DeclarationSummary';
import { MODULE_TEXT } from '../../lib/vocabulary';
import { RationaleDialog } from '../../components/RationaleDialog';
import { ErrorState, Loading } from '../../components/States';
import { Stepper } from '../../components/Stepper';
import { useSessionForTask } from '../wizard/useSessionForTask';
import { plainFromServerText } from '../wizard/examQuestions';
import { EVIDENCE_STATUS_LABEL, longDate, lowerFirst, mediumDate, VALIDITY_LABEL, workflowLabel } from '../../lib/format';
import { countdown } from '../../lib/countdown';
import { vendorTaskHref } from '../vendors/VendorLinks';
import { oversightError, oversightSodText } from '../oversight/oversightText';
import { useRecomputeApprover } from '../../api/oversight';
import { t } from '../../i18n';
import { tx } from '../../i18n/rich';
import { minutesText, plainSignal, taskNarrative, taskWhen } from './taskText';

export const ACTION_LABEL: Record<DecisionAction, string> = {
  approve: t('Approva'),
  request_integration: t('Richiedi integrazione'),
  approve_with_conditions: t('Approva con condizioni'),
  restrict_scope: t("Restringi l'ambito d'uso"),
  suspend: t('Sospendi il sistema'),
  reject: t('Respingi: l’uso non si avvia'),
};

const ACTION_ORDER: DecisionAction[] = ['approve', 'request_integration', 'approve_with_conditions', 'restrict_scope', 'suspend', 'reject'];

/** Azioni che il server ammette con condizioni "condizionabili" (waivable) ancora aperte. */
const WAIVING: DecisionAction[] = ['approve_with_conditions', 'restrict_scope'];

const ACTION_HELP: Record<DecisionAction, string> = {
  approve: t('Approvi la richiesta così com’è.'),
  request_integration: t('Il percorso torna a chi deve completare gli elementi mancanti.'),
  approve_with_conditions:
    t('Approvi a condizione che vengano rispettati i vincoli indicati. Le condizioni rinviabili ancora aperte diventano attività con un responsabile e una scadenza.'),
  restrict_scope: t('Il sistema potrà operare solo nell’ambito ridotto che descrivi nella motivazione.'),
  suspend: t('Il sistema viene sospeso fino a nuova decisione.'),
  reject: t('L’uso non si avvia: l’impiego collegato, se c’è, viene ritirato.'),
};

/** Chiave dei testi: la conferma di un presidio da accendere (sorv-0.2.1) ha parole sue, distinte dallo spegnimento. */
function textKey(task: Pick<TaskDetail, 'category' | 'title'>): string {
  if (task.category === 'module_change' && /l[’']attivazione|switching on/i.test(task.title ?? '')) return 'module_change_activation';
  return task.category ?? '';
}

/** Etichette specifiche per le decisioni di contratto 0.3.0 (dichiarazioni, presidi, sperimentazioni scadute). */
const CATEGORY_TEXT: Record<
  string,
  {
    labels: Partial<Record<DecisionAction, string>>;
    help: Partial<Record<DecisionAction, string>>;
    ask: string;
    complete?: { label: string; help: string; done: string };
    /** mostra comunque il riquadro «Cosa manca» con le condizioni non soddisfatte */
    showMissing?: boolean;
  }
> = {
  // MVP 2 · incidenti e azioni: il lavoro si fa sulla pagina dell'incidente o dell'azione.
  incident_triage: { labels: {}, help: {}, ask: t('Classificare l’incidente: tre domande sulla gravità, due sulle norme, il tipo di problema e chi lo segue fino alla chiusura. Si fa nella pagina dell’incidente.') },
  incident_containment: { labels: {}, help: {}, ask: t('Limitare il danno con la misura più leggera che basta, poi segnare quando è sotto controllo. Si fa nella pagina dell’incidente.') },
  containment_confirmation: {
    labels: {},
    help: { approve: t('Il contenimento risulta confermato da una seconda persona: il percorso può andare avanti.'), request_integration: t('Chi segue l’incidente deve scegliere una misura diversa.') },
    ask: t('Confermare, come seconda persona, che la misura di contenimento ha messo il danno sotto controllo. Non puoi confermare una misura disposta da te.'),
  },
  containment_ratification: {
    labels: {},
    help: { approve: t('La misura urgente resta in vigore.'), restrict_scope: t('Chi segue l’incidente la sostituisce con una misura più leggera.'), reject: t('La misura viene revocata.') },
    ask: t('Una misura forte è stata disposta in urgenza: ratificala, chiedi una misura più leggera o revocala. Va fatto entro 24 ore dall’applicazione.'),
  },
  incident_obligations: {
    labels: {},
    help: {},
    ask: t('Verificare le comunicazioni dovute (Garante, autorità, fornitore) nella pagina dell’incidente: registrare gli invii o motivare le esclusioni. Quando non manca nulla, registra la verifica qui.'),
    complete: { label: t('Registra la verifica'), help: t('Il passo «Comunicazioni dovute» si chiude e si passa all’analisi delle cause.'), done: t('Verifica delle comunicazioni registrata.') },
    showMissing: true,
  },
  rca_write: { labels: {}, help: {}, ask: t('Scrivere l’analisi delle cause in due parti: perché è successo e perché non ce ne siamo accorti prima. Poi inviarla: la valida un’altra persona.') },
  incident_actions: {
    labels: {},
    help: {},
    ask: t('Decidere le azioni correttive nella pagina dell’incidente (una per ogni causa e una per ogni lacuna nei controlli) e farle eseguire. Quando sono tutte eseguite con la prova, registra il completamento qui.'),
    complete: { label: t('Registra il completamento'), help: t('Il passo «Azioni correttive» si chiude: un’altra persona verificherà che abbiano funzionato e chiuderà l’incidente.'), done: t('Completamento registrato.') },
    showMissing: true,
  },
  assessment_confirmation: {
    labels: { approve: t('Sì, l’ho condotta io'), reject: t('No, non l’ho condotta') },
    help: {
      approve: t('La verifica conta e si passa alla decisione di concessione.'),
      reject: t('La verifica viene annullata e non conta più.'),
    },
    ask: t('Qualcuno ha registrato una verifica indicando te come chi l’ha condotta. Conferma solo se l’hai fatta davvero.'),
  },
  // mvp3-0.3.2: collegamento persona ↔ utente
  person_link_confirmation: {
    labels: { approve: t('Sì, sono io'), reject: t('No, non sono io') },
    help: {
      approve: t('Il collegamento resta (o diventa attivo): le qualificazioni di questa persona le vedi in «Le mie qualificazioni».'),
      reject: t('Se il collegamento era già attivo vieni staccato subito: qualificazioni revocate, lavoro aperto annullato, e una seconda persona decide se il ruolo è ancora occupato. Se era solo una proposta, la proposta si chiude. Tu resti escluso dalle sue verifiche e concessioni.'),
    },
    ask: t('HR ha collegato (o propone di collegare) a te una persona dell’elenco «Persone e competenze». Conferma solo se sei davvero tu; se non sei tu, dillo: è quello che serve.'),
  },
  // mvp3-0.4.1
  assessment_witness_confirmation: {
    labels: { approve: t('Confermo la verifica'), reject: t('Non la confermo') },
    help: {
      approve: t('La verifica conta e si passa alla decisione di concessione.'),
      reject: t('La verifica viene annullata e non conta più.'),
    },
    ask: t('Una verifica è stata condotta e registrata dalla stessa persona, e la persona verificata non è un utente della piattaforma: come testimone, confermala solo se ti risulta che sia stata fatta davvero.'),
  },
  person_contest_resolution: {
    labels: { approve: t('Il ruolo non è più occupato: chiudi la persona'), request_integration: t('La persona c’è: va chiarita di nuovo') },
    help: {
      approve: t('La persona si chiude: le sue righe escono dal conto. Se serve, HR ne inserisce una nuova con l’identità corretta.'),
      request_integration: t('La persona resta e HR deve chiarire di nuovo chi è (un altro utente, oppure «non è un utente»).'),
    },
    ask: t('L’utente collegato ha detto «non sono io» ed è già stato staccato. Decidi se il ruolo è ancora occupato da qualcuno: guarda i fatti qui sotto, soprattutto un’eventuale anomalia.'),
  },
  // mvp3-0.4.0
  person_closure: {
    labels: { approve: t('Chiudi la persona'), reject: t('Non chiudere') },
    help: {
      approve: t('La persona si chiude: ruoli terminati, qualificazioni revocate, lavoro aperto annullato. HR la inserisce di nuovo con l’identità corretta.'),
      reject: t('La persona resta com’è, con le sue qualificazioni.'),
    },
    ask: t('HR ha scoperto che l’identità di questa persona è sbagliata e chiede di chiuderla. Ha qualificazioni valide, quindi decide una seconda persona.'),
  },
  person_reinsert: {
    labels: {},
    help: {},
    ask: t('La persona è stata chiusa perché l’identità era sbagliata (l’utente collegato ha detto «non sono io», o è stata chiusa da HR). Inseriscila di nuovo in «Persone e competenze» con l’identità corretta, poi segna l’attività come completata.'),
  },
  qualification_independence_review: {
    labels: {},
    help: {},
    ask: t('La qualificazione non conta più: tra chi ha verificato, registrato, confermato o concesso risulta esserci la persona stessa. Chiudi il riesame in «Persone e competenze» con una nuova verifica o con la revoca: «resta valida» non è possibile.'),
  },
  person_link_second_approval: {
    labels: { approve: t('Conferma il collegamento'), reject: t('Respingi il collegamento') },
    help: {
      approve: t('Il collegamento diventa attivo quando ci sono tutte le conferme richieste.'),
      reject: t('La proposta si chiude e l’altra richiesta viene annullata.'),
    },
    ask: t('HR propone di collegare una persona a un utente dal nome diverso, e c’è un altro utente dal nome simile: serve una seconda approvazione. Controlla i fatti qui sotto.'),
  },
  qualifier_confirmation: {
    labels: { approve: t('Conferma la designazione'), reject: t('Respingi la designazione') },
    help: { approve: t('La persona diventa DPO designato e può firmare le schede di rilevazione.'), reject: t('La nomina non vale.') },
    ask: t('Il CAIO propone una persona come DPO: la nomina vale solo con la conferma di una seconda persona. Non puoi confermare se l’hai proposta tu o se sei la persona designata.'),
  },
  qualification_grant: {
    labels: { approve: t('Concedi la qualificazione'), request_integration: t('Serve un’altra verifica') },
    help: {
      approve: t('La qualificazione vale dal giorno della verifica per la durata prevista dal ruolo.'),
      request_integration: t('Non si concede: serve una nuova verifica con una prova ammessa.'),
    },
    ask: t('Decidere se concedere la qualificazione: controlla che la verifica sia superata con un metodo ammesso e che la prova non sia la sola frequenza. Non puoi concederla se hai registrato la verifica o sei la persona verificata.'),
    showMissing: true,
  },
  // sorv-0.1.0 · Sorveglianza umana: i passi si fanno nella pagina del punto decisionale; qui si decide l'approvazione.
  oversight_identify: { labels: {}, help: {}, ask: t('Descrivere dove si forma la decisione e confermare la categoria proposta. Si fa nella pagina del punto decisionale: il passo si chiude da lì.') },
  oversight_design: { labels: {}, help: {}, ask: t('Scegliere come una persona controlla questa decisione: chi esamina, in che modo e chi può sospendere. Si fa nella pagina del punto decisionale.') },
  oversight_assessment: { labels: {}, help: {}, ask: t('Verificare le quattro condizioni (competenza, autorità, tempo, tracciatura), ciascuna con un riscontro. Si fa nella pagina del punto decisionale. Non puoi farlo se hai progettato il controllo o sei responsabile dell’impiego.') },
  oversight_approval: {
    labels: { approve: t('Approva'), approve_with_conditions: t('Approva con condizioni'), request_integration: t('Rimanda alla progettazione'), reject: t('Non approvare') },
    help: {
      approve: t('Il controllo vale da subito: ogni mese si caricano i dati per vedere se è reale.'),
      approve_with_conditions: t('Le condizioni «in parte» diventano azioni con responsabile e scadenza; scrivi le tue condizioni, una per riga.'),
      request_integration: t('Torna al responsabile dell’impiego, che rivede come si controlla.'),
      reject: t('Questa decisione non può essere presa con il sistema così com’è: va ristretto l’uso o ripensato il controllo.'),
    },
    ask: t('Decidere se il controllo umano su questa decisione può valere. Per le categorie A e D approva solo il CAIO; non approva chi l’ha progettato o verificato.'),
    showMissing: true,
  },
  oversight_alarm: {
    labels: {},
    help: {},
    ask: t('I dati del mese dicono che il controllo potrebbe non essere reale. Guarda il segnale nella pagina del punto decisionale e valuta se sospendere l’uso del sistema per questa decisione finché non si verifica; poi registra la tua valutazione.'),
    complete: { label: t('Registra la valutazione'), help: t('La tua valutazione resta nella storia del punto decisionale. La verifica anticipata prosegue comunque.'), done: t('Valutazione registrata.') },
  },
  oversight_metrics: { labels: {}, help: {}, ask: t('Caricare i numeri del mese per questa decisione: bastano cinque numeri. Si fa nella pagina del punto decisionale; l’attività si chiude da sola.') },
  // audit-0.1.0 · Verifiche indipendenti: il lavoro si fa nella pagina della verifica o del rilievo; qui si chiudono i passi.
  audit_plan: {
    labels: {}, help: {},
    ask: t('Completare la proposta del piano: trimestri, chi verifica, giornate disponibili. Ogni spostamento rispetto all’ordine calcolato va motivato. Si prepara nella pagina del piano.'),
    complete: { label: t('Proponi al vertice'), help: t('Il piano va a chi approva con la copertura e il divario calcolati. Non puoi approvarlo tu.'), done: t('Piano proposto al vertice.') },
  },
  audit_plan_approval: {
    labels: {},
    help: {
      approve: t('Dai le risorse per coprire tutti gli impieghi necessari: le verifiche partono.'),
      approve_with_conditions: t('Dai risorse in parte: scrivi quali, una per riga. Il divario che resta è registrato.'),
      restrict_scope: t('Approvi la copertura possibile e assumi il rischio del divario: resta scritto nel piano.'),
      request_integration: t('Il piano torna all’auditor che lo ha proposto.'),
    },
    ask: t('Approvare il piano delle verifiche e decidere sul divario di copertura. Il perimetro comprende tutti gli impieghi in esercizio: non si restringe.'),
    showMissing: true,
  },
  audit_step_independence: { labels: {}, help: {}, ask: t('Confermare l’indipendenza di chi verifica e il titolo di accesso ai dati. Si fa nella pagina della verifica.'), complete: { label: t('Chiudi il passo'), help: t('Il server controlla che ogni verificatore abbia dichiarato senza conflitti.'), done: t('Passo completato.') } },
  audit_step_criteria: { labels: {}, help: {}, ask: t('Dichiarare e comunicare i criteri al responsabile, poi definire il campione. Si fa nella pagina della verifica.'), complete: { label: t('Chiudi il passo'), help: t('Servono i criteri comunicati, il campione e almeno una tecnica oltre l’esame dei documenti.'), done: t('Passo completato.') } },
  audit_step_fieldwork: { labels: {}, help: {}, ask: t('Raccogliere le prove ed esaminare il campione: ogni criterio ha un esito con la prova. Si fa nella pagina della verifica.'), complete: { label: t('Chiudi il passo'), help: t('Ogni criterio deve avere un esito con almeno una prova.'), done: t('Passo completato.') } },
  audit_step_reporting: { labels: {}, help: {}, ask: t('Scrivere i rilievi ed emettere il rapporto. Si fa nella pagina della verifica; l’attività si chiude da sola.') },
  audit_step_follow_up: { labels: {}, help: {}, ask: t('Seguire le decisioni sui rilievi; quando ognuno ha la sua, chiudere la verifica.'), complete: { label: t('Chiudi la verifica'), help: t('Ogni rilievo deve avere una decisione espressa.'), done: t('Verifica chiusa.') } },
  // audit-0.6.0 (T-198): invito nella squadra di una verifica
  audit_team_invitation: { labels: {}, help: {}, ask: t('Rispondere all’invito nella squadra di una verifica: accetta oppure rifiuta, nella pagina della verifica con «Apri la verifica». Finché sei in squadra non puoi ricevere incarichi su quell’impiego (responsabile, revisore, verificatore). Se rifiuti esci dalla squadra e avvisiamo chi conduce; si può rifiutare fino all’inizio del lavoro sul campo. L’attività si chiude da sola.') },
  audit_evidence_request: { labels: {}, help: {}, ask: t('Caricare i documenti chiesti da chi verifica. Si fa nella pagina della verifica; l’attività si chiude da sola.') },
  audit_finding_decision: { labels: {}, help: {}, ask: t('Decidere su un rilievo: lo correggete (con responsabile e scadenza) o spiegate perché non è pertinente. Si fa nella pagina del rilievo.') },
  audit_pertinence_review: { labels: {}, help: {}, ask: t('Valutare la non pertinenza proposta per un rilievo: accettarla o respingerla, motivando. Si fa nella pagina del rilievo.') },
  // audit-0.3.0 (T-183): legami dichiarati da chi verifica, da valutare (CAIO senza conflitti o il vertice)
  audit_independence_assessment: { labels: {}, help: {}, ask: t('Valutare i legami che una persona della squadra ha dichiarato con l’impiego verificato: ammetterla con motivazione e salvaguardie, oppure escluderla. Si fa nella pagina della verifica con «Valuta i legami»; l’attività si chiude da sola. Finché non decidi la verifica non prosegue.') },
  // audit-0.4.0 (T-189): coinvolgimenti a due persone, accettazione del rischio del vertice, rilievi che si ripresentano
  audit_involvement_confirmation: { labels: {}, help: {}, ask: t('Confermare o respingere, con una motivazione, un coinvolgimento proposto da un’altra persona (o la sua revoca): tocca a te perché decide una seconda persona, mai chi propone, chi è interessato o chi risponde dell’impiego. Si fa nel registro dei coinvolgimenti con «Apri il coinvolgimento»; l’attività si chiude da sola. Finché non decidi, la proposta non conta (o il coinvolgimento resta valido, se è una revoca).') },
  audit_risk_acceptance: { labels: {}, help: {}, ask: t('Valutare se accettare il rischio su un rilievo: tocca a te perché nessun CAIO può farlo (risponde dell’impiego, ha deciso o è stato in squadra). Si fa nella pagina del rilievo; l’attività si chiude da sola con qualsiasi decisione sul rilievo. Se non accetti, il responsabile decide come correggerlo.') },
  audit_recurrence_escalation: {
    labels: {}, help: {},
    ask: t('Un rilievo si è ripresentato più volte: la stessa correzione non tiene. Tocca a te perché la terza ricorrenza sale a chi governa il programma (o al vertice). Decidi come intervenire — per esempio cercare un’altra causa, cambiare responsabile, sospendere l’impiego — e scrivilo qui: la motivazione resta nella storia.'),
    complete: { label: t('Registra la decisione'), help: t('Scrivi che cosa decidi sul rilievo ricorrente (almeno 20 caratteri): resta nella storia del rilievo.'), done: t('Decisione sul rilievo ricorrente registrata.') },
  },
  incident_closure_overdue: { labels: {}, help: {}, ask: t('Il termine di chiusura è superato: indica nella pagina dell’incidente il motivo e la nuova data prevista. L’incidente non si chiude d’ufficio.') },
  action_todo: { labels: {}, help: {}, ask: t('Eseguire l’azione, allegare la prova e dichiararla eseguita: poi un’altra persona ne verificherà l’effetto.') },
  action_verification: { labels: {}, help: {}, ask: t('Verificare, dopo il periodo di osservazione, che l’azione abbia funzionato secondo il criterio di chiusura.') },
  rca: {
    labels: {},
    help: {
      approve: t('L’analisi diventa quella valida e si passa alle azioni correttive.'),
      request_integration: t('L’analisi torna all’autore con il motivo che scegli qui sotto.'),
    },
    ask: t('Validare l’analisi delle cause: controlla che le cause siano concrete, su cose che possiamo cambiare, e che sia spiegato perché i controlli non se ne sono accorti. Non puoi validare un’analisi scritta da te.'),
    showMissing: true,
  },
  incident_closure: {
    labels: {},
    help: { approve: t('L’incidente si chiude e si registrano i tempi.'), request_integration: t('L’incidente torna al passo delle azioni.') },
    ask: t('Verificare che le azioni abbiano funzionato e chiudere l’incidente. Non può chiuderlo chi lo ha gestito o ha eseguito le azioni.'),
    showMissing: true,
  },
  incident_not_incident: {
    labels: {},
    help: { approve: t('L’incidente esce dal percorso e resta tra i casi dubbi.'), reject: t('La classificazione prosegue normalmente.') },
    ask: t('Chi classificava propone che non si tratti di un incidente: conferma o fai proseguire. Serve una persona diversa da chi l’ha proposto.'),
  },
  obligation_exclusion: {
    labels: {},
    help: { approve: t('La comunicazione risulta non dovuta, con la motivazione registrata.'), reject: t('La comunicazione resta da fare.') },
    ask: t('Un collega propone che una comunicazione obbligatoria non sia dovuta: approva o respingi. Serve una persona diversa da chi l’ha proposto.'),
  },
  action_review: {
    labels: {},
    help: { approve: t('Scegli qui sotto come proseguire: riformularla, darle risorse con una nuova scadenza o ritirarla.') },
    ask: t('Per questa azione è stato chiesto un terzo rinvio: decidi se riformularla, darle risorse e una nuova scadenza, o ritirarla. Non puoi decidere su un’azione di cui sei responsabile.'),
  },
  severity_downgrade: {
    labels: {},
    help: { approve: t('La gravità scende; i termini restano quelli fissati alla classificazione.'), reject: t('La gravità resta quella attuale.') },
    ask: t('È stata chiesta una gravità più bassa per un incidente: autorizzala o mantieni quella attuale. Nel frattempo vale la gravità più alta, con i suoi termini; i termini non cambiano in nessun caso.'),
  },
  action_postponement: {
    labels: {},
    help: { approve: t('La scadenza si sposta; la scadenza originale resta nel registro.'), reject: t('La scadenza resta quella di prima.') },
    ask: t('Il responsabile di un’azione chiede di spostare la scadenza: approva o respingi. Dopo due rinvii decide il CAIO con un riesame.'),
  },
  pilot_review: {
    labels: {},
    help: {},
    ask: t('Prendere visione della nuova sperimentazione: guarda chi l’ha avviata, per quanto tempo e se somiglia a una delle altre sperimentazioni recenti (stesso uso con un altro nome, un altro applicativo o un’altra persona). Non blocca nulla: la sperimentazione prosegue comunque.'),
    complete: {
      label: t('Ho preso visione'),
      help: t('Registra che hai visto la nuova sperimentazione. Nella nota scrivi che cosa hai controllato (per esempio: non ripete sperimentazioni già fatte).'),
      done: t('Presa visione registrata.'),
    },
  },
  profile_declaration: {
    labels: { approve: t('Conferma la dichiarazione'), request_integration: t('Respingi la dichiarazione') },
    help: {
      approve: t('Le nuove risposte diventano valide e gli obblighi dell’impiego vengono ricalcolati.'),
      request_integration: t('Non cambia nulla: restano le risposte e gli obblighi di prima.'),
    },
    ask: t('Controllare la dichiarazione qui sotto e confermarla o respingerla. Se la confermi, gli obblighi cambiano come indicato; se la respingi, non cambia nulla. Non puoi confermare una dichiarazione fatta da te.'),
  },
  module_change: {
    labels: { approve: t('Conferma la disattivazione'), request_integration: t('Respingi la richiesta') },
    help: {
      approve: t('Il presidio si spegne: le sue attività e i suoi percorsi non compariranno più (restano conservati).'),
      request_integration: t('Il presidio resta attivo.'),
    },
    ask: t('Confermare o respingere la richiesta di spegnere un presidio. Serve una seconda persona perché spegnerlo nasconde attività di controllo. Finché non decidi, il presidio resta attivo.'),
  },
  // sorv-0.2.1: anche accendere un presidio può richiedere la seconda persona (oggi la Sorveglianza umana)
  module_change_activation: {
    labels: { approve: t('Conferma l’attivazione'), request_integration: t('Respingi la richiesta') },
    help: {
      approve: t('Il presidio si accende: inizia a generare attività per le persone coinvolte e la sua componente entra nel punteggio di governo.'),
      request_integration: t('Il presidio resta spento.'),
    },
    ask: t('Confermare o respingere la richiesta di accendere un presidio. Serve una seconda persona perché accenderlo assegna attività a più persone e cambia il punteggio di governo. Finché non decidi, il presidio resta spento.'),
  },
  pilot_expired: {
    labels: { approve: t('Metti in uso con il percorso completo'), suspend: t('Ritira l’impiego') },
    help: {
      approve: t('Parte il percorso di attivazione completo, con tutte le verifiche.'),
      suspend: t('L’impiego viene ritirato e non si può più usare.'),
    },
    ask: t('La sperimentazione è finita e l’impiego è sospeso: decidere se metterlo in uso con il percorso completo o ritirarlo.'),
  },
  wizard_review: {
    labels: { approve: t('Conferma la proposta'), request_integration: t('Rimanda all’autore') },
    help: {
      approve: t('La classificazione proposta diventa quella confermata. Serve prima la tua riga «Ho letto il racconto» nell’esame.'),
      request_integration: t('La sessione torna all’autore, che rivede le risposte e la rimanda.'),
    },
    ask: t('Apri l’esame: leggi il racconto di chi ha proposto il progetto, rispondi alle domande e registra la lettura; poi conferma la classificazione proposta o rimandala all’autore. Finché la lettura non è registrata, la conferma resta bloccata.'),
  },
  wizard_prohibited: {
    labels: { request_integration: t('Rimanda all’autore'), reject: t('L’uso non si avvia'), suspend: t('Sospendi l’impiego') },
    help: {
      request_integration: t('La sessione torna all’autore, che può rivedere le risposte.'),
      reject: t('Il progetto non parte: l’impiego collegato, se c’è, viene ritirato e la sessione si chiude.'),
      suspend: t('L’impiego collegato viene sospeso subito e la sessione si chiude.'),
    },
    ask: t('Il Wizard si è fermato perché le risposte indicano un possibile uso vietato. Leggi il racconto e le risposte nell’esame, poi decidi. Non spetta al Wizard: decidi tu.'),
  },
  wizard_prohibited_notice: {
    labels: {},
    help: {},
    ask: t('Solo per sapere: un progetto è stato fermato dal Wizard per un possibile uso vietato. La decisione spetta a un’altra persona; qui registri che l’hai visto.'),
    complete: { label: t('Ho preso visione'), help: t('Registra che sai del progetto fermato. Nella nota puoi scrivere se ne hai parlato con chi decide.'), done: t('Presa visione registrata.') },
  },
  wizard_return: {
    labels: {},
    help: {},
    ask: t('Compliance ti chiede di rivedere una risposta nel Wizard. Riapri la sessione: trovi la frase del tuo racconto, il motivo e la sola scheda da rivedere. Poi rimandi la proposta.'),
  },
  replacement_confirmation: {
    labels: { approve: t('Conferma la sostituzione'), request_integration: t('Non sostituire') },
    help: {
      approve: t('Il nuovo impiego sostituisce quello in esercizio, che viene ritirato.'),
      request_integration: t('I due impieghi restano separati: nessun legame di sostituzione.'),
    },
    ask: t('Un nuovo impiego dichiara di sostituirne uno in esercizio. Conferma se è davvero lo stesso uso (il vecchio verrà ritirato) oppure tienili separati.'),
  },
};

/** Collegamento alla sessione del Wizard da cui nasce l'attività. */
const WIZARD_LINK: Record<string, string> = {
  wizard_review: t('Apri l’esame'),
  wizard_prohibited: t('Apri l’esame'),
  wizard_prohibited_notice: t('Vedi la sessione'),
  wizard_return: t('Riapri il Wizard e rispondi'),
};

/** Esito di un'attività chiusa in parole semplici (il codice resta nel registro). */
function outcomeText(task: TaskDetail): string {
  const o = task.outcome ?? '';
  if (o === 'completed') return task.category === 'pilot_review' ? t('presa visione registrata') : t('completata');
  if (o === 'declaration_updated') return t('sostituita da una dichiarazione più recente');
  if (o === 'withdrawn') return t('richiesta ritirata');
  const label = CATEGORY_TEXT[textKey(task)]?.labels[o as DecisionAction] ?? ACTION_LABEL[o as DecisionAction];
  return label ? lowerFirst(label) : o;
}

/** Date ISO dentro i testi del backend (es. "dal 2026-11-03 al 2027-01-20") in forma leggibile. */
/** Presidio Fornitori (AF.1, 0.9.1 T-145/T-146): chi non può decidere, per categoria. */
const VENDOR_SOD: Record<string, string> = {
  vendor_assessment_decision: t('chi ha istruito la verifica (risposte, verificabilità, prova) e il responsabile dell’impiego non la decidono.'),
  vendor_renewal: t('chi ha preparato il fascicolo del rinnovo e chi gestisce il rapporto con il fornitore non decidono il rinnovo.'),
  penalty_waiver: t('chi gestisce il rapporto con il fornitore o ha proposto la rinuncia non la approva.'),
  plan_escalation: t('chi gestisce il rapporto con il fornitore non decide l’escalation del piano di rientro.'),
  vendor_dispute_outcome: t('chi gestisce il rapporto con il fornitore non decide l’esito della contestazione.'),
};

const readableDates = (v: string) => v.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (d) => mediumDate(d));

type Pending = { kind: 'decision'; action: DecisionAction } | { kind: 'complete' } | { kind: 'review'; outcome: 'approved' | 'rejected' };

function CheckIcon() {
  return (
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" className="cond__icon">
      <circle cx="10" cy="10" r="9" fill="#1D5FD0" />
      <path d="M6 10.5l2.5 2.5L14 7.5" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function MissingIcon() {
  return (
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" className="cond__icon">
      <circle cx="10" cy="10" r="8.25" stroke="#9A3D06" strokeWidth="1.5" strokeDasharray="3 2.5" />
      <path d="M10 6v5m0 2.6v.4" stroke="#9A3D06" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function Condition({ c, systemId }: { c: TaskCondition; systemId: string | null }) {
  return (
    <li className={`cond${c.satisfied ? '' : ' cond--missing'}`}>
      {c.satisfied ? <CheckIcon /> : <MissingIcon />}
      <div>
        <span className="sr-only">{c.satisfied ? t('Soddisfatta: ') : t('Non soddisfatta: ')}</span>
        <strong>
          {c.label}
          {!c.satisfied && t(': manca.')}
        </strong>
        {c.detail && <> {c.satisfied ? '· ' : ''}{c.detail}</>}
        {c.evidenceId && systemId && (
          <>
            {' · '}
            <Link to={`/sistemi/${systemId}`}>{t('apri')}</Link>
          </>
        )}
        {!c.satisfied && (
          <div className="cond__kind">
            {c.waivable
              ? t('Rinviabile: si può procedere con «Approva con condizioni» o «Restringi l’ambito», e diventa un’attività con scadenza.')
              : t('Vincolante: va soddisfatta prima di qualsiasi approvazione.')}
          </div>
        )}
      </div>
    </li>
  );
}

function unmetLabels(err: ApiError, task: TaskDetail): string[] {
  const unmet = Array.isArray(err.details.unmet) ? err.details.unmet : [];
  return unmet.map((u) => {
    if (typeof u === 'string') return task.conditions.find((c) => c.key === u)?.label ?? u;
    if (u && typeof u === 'object') {
      const o = u as Record<string, unknown>;
      const label = String(o.label ?? task.conditions.find((c) => c.key === o.key)?.label ?? o.key ?? t('condizione'));
      return o.detail ? `${label}: ${String(o.detail)}` : label;
    }
    return String(u);
  });
}

/** Traduce gli errori di dominio del server in un messaggio chiaro dentro il dialogo. */
function actionError(err: unknown, task: TaskDetail, reqLabel: (code: string) => string = (c) => c): ReactNode {
  if (err instanceof ApiError) {
    if (err.code === 'DECLARATION_STALE') {
      const list = (k: string) => (Array.isArray(err.details[k]) ? (err.details[k] as unknown[]).map(String) : []);
      const removed = list('removed');
      const postponed = list('postponed');
      return (
        <>
          <strong>{t('Nel frattempo i dati sono cambiati: confermando ora l’effetto sarebbe diverso da quello mostrato.')}</strong>
          {removed.length > 0 && <div>{t('Toglierebbe anche: {list}.', { list: removed.map(reqLabel).join('; ') })}</div>}
          {postponed.length > 0 && <div>{t('Rinvierebbe anche: {list}.', { list: postponed.map(reqLabel).join('; ') })}</div>}
          <div className="small" style={{ marginTop: 6 }}>
            {t('La proposta resta aperta: puoi respingerla, oppure chi l’ha fatta può ripresentarla sui dati aggiornati.')}
          </div>
        </>
      );
    }
    if (err.code === 'GATE_NOT_SATISFIED') {
      const labels = unmetLabels(err, task);
      return (
        <>
          <strong>{t("Il server ha bloccato l'operazione: il gate non è soddisfatto.")}</strong>
          {labels.length > 0 && (
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {labels.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          )}
          <div className="small" style={{ marginTop: 6 }}>
            {t('Le condizioni sono state aggiornate. Le condizioni vincolanti vanno soddisfatte; per quelle rinviabili puoi usare «Approva con condizioni».')}
          </div>
        </>
      );
    }
    // SoD-RED-1 (contratto 0.9.5): decisione che riduce la tutela presa da una parte in causa. Perché tu no e chi decide.
    // SoD-RED-2 (0.9.7): ruolo sotto il livello a cui la decisione era affidata, anche se l'attività è arrivata a te.
    if (err.code === 'SEGREGATION_OF_DUTIES' && (err.details.rule === 'SoD-RED-1' || err.details.rule === 'SoD-RED-2' || typeof err.details.partyReason === 'string')) {
      return <strong>{segregationText(err)}</strong>;
    }
    if (err.code === 'SEGREGATION_OF_DUTIES' && VENDOR_SOD[task.category ?? '']) {
      return (
        <>
          <strong>{t('Segregazione dei ruoli: {rule}', { rule: VENDOR_SOD[task.category ?? ''] })}</strong>
          <div>{err.message}</div>
          <div className="small" style={{ marginTop: 6 }}>{t('La regola vale per ogni scelta, anche per rifiutare o rimandare: decide un’altra persona.')}</div>
        </>
      );
    }
    if (err.code === 'SEGREGATION_OF_DUTIES' && (task.category ?? '').startsWith('oversight_')) {
      return (
        <>
          <strong>{t('Separazione dei compiti: decide un’altra persona.')}</strong>
          <div>{oversightSodText(err.details.rule)}</div>
          <div className="small" style={{ marginTop: 6 }}>{t('La regola vale per ogni scelta, anche per rimandare o non approvare.')}</div>
        </>
      );
    }
    if (err.code === 'SEGREGATION_OF_DUTIES') {
      return (
        <>
          <strong>{task.category === 'profile_declaration' ? t('Non puoi confermare una dichiarazione fatta da te: serve un’altra persona.') : t('Segregazione dei ruoli: non puoi approvare ciò che hai valutato o caricato tu.')}</strong>
          <div>{err.message}.</div>
          <div className="small" style={{ marginTop: 6 }}>{t('Serve una persona diversa da chi ha prodotto la valutazione o la prova.')}</div>
        </>
      );
    }
    // audit-0.3.0: alcune attività si chiudono solo nella pagina dell'oggetto (es. valutare i legami dichiarati)
    if (err.code === 'COMPLETE_FROM_OBJECT') {
      const to = task.auditFindingId ? `/verifiche/rilievi/${task.auditFindingId}` : task.auditEngagementId ? `/verifiche/incarichi/${task.auditEngagementId}` : task.auditPlanId ? `/verifiche/piano/${task.auditPlanId}` : task.shadowCaseId ? `/shadow-ai/casi/${task.shadowCaseId}` : task.shadowNeedId ? '/shadow-ai' : task.category === 'credentials_handover' ? '/utenti' : null;
      return (
        <>
          <strong>{t('Questa attività non si chiude da qui.')}</strong>
          <div>{err.message ? `${err.message.replace(/\.$/, '')}.` : t('Si chiude da sola quando fai il lavoro nella pagina collegata.')}</div>
          {to && <div style={{ marginTop: 6 }}><Link to={to}>{task.auditFindingId ? t('Apri il rilievo') : task.auditEngagementId ? t('Apri la verifica') : task.auditPlanId ? t('Apri il piano') : task.shadowCaseId ? t('Apri il caso') : task.category === 'credentials_handover' ? t('Apri Utenti e accessi') : t('Apri le richieste')}</Link></div>}
        </>
      );
    }
    if (err.code === 'MODULE_INACTIVE') {
      return (
        <>
          <strong>{t('Questa attività appartiene a un presidio che non è attivo.')}</strong>
          <div>{t('Finché il CAIO non lo riattiva (da «Presidi attivi»), non si può portare avanti.')}</div>
        </>
      );
    }
    if (err.code === 'FORBIDDEN') {
      return (
        <>
          <strong>{t('Non puoi eseguire questa azione.')}</strong>
          <div>{err.message}.</div>
        </>
      );
    }
    if (err.code === 'TASK_CLOSED' || err.code === 'EVIDENCE_ALREADY_REVIEWED' || err.code === 'WORKFLOW_STATE_CHANGED') {
      return (
        <>
          <strong>{t('Lo stato è cambiato nel frattempo.')}</strong>
          <div>{err.message}. {t('Ricarica l’attività.')}</div>
        </>
      );
    }
  }
  return errorMessage(err);
}

function DownloadButton({ evidenceId, filename }: { evidenceId: string; filename: string }) {
  const [state, setState] = useState<string | null>(null);
  return (
    <div className="small">
      <button
        type="button"
        className="link-btn"
        onClick={() => {
          setState(t('Download in corso…'));
          downloadEvidenceFile(evidenceId, filename).then(
            () => setState(null),
            (err) => setState(errorMessage(err)),
          );
        }}
      >
        {t('Scarica il file')}
      </button>
      {state && <span role="status"> {state}</span>}
    </div>
  );
}

/** Revisione di un'evidenza: si chiude con POST /evidence/:id/review. */
function EvidenceReview({ evidenceId }: { evidenceId: string }) {
  const ev = useEvidence(evidenceId);
  if (ev.isPending) return <Loading lines={2} label={t('Caricamento della prova…')} />;
  if (ev.isError) return <ErrorState error={ev.error} onRetry={() => void ev.refetch()} />;
  const e = ev.data;
  return (
    <div className="fact" style={{ flex: 'none' }}>
      <div className="fact__label">{t('Documento da verificare')}</div>
      <div className="fact__value">
        <strong>{e.title}</strong>
        {e.version !== null && ` · ${t('versione {n}', { n: e.version })}`}
        {' · '}
        {EVIDENCE_STATUS_LABEL[e.status] ?? e.status}
        {e.validity && ` · ${VALIDITY_LABEL[e.validity] ?? e.validity}`}
      </div>
      <div className="small muted">
        {[e.uploadedByName && t('caricata da {name}', { name: e.uploadedByName }), e.uploadedAt && mediumDate(e.uploadedAt), e.originalFilename]
          .filter(Boolean)
          .join(' · ')}
      </div>
      <DownloadButton evidenceId={e.id} filename={e.originalFilename ?? e.title} />
      {e.signedAsOwner !== null && (
        <div className="small">
          {e.signedAsOwner
            ? t('Caricato dal responsabile dell’impiego: vale come sua firma.')
            : t('Non caricato dal responsabile dell’impiego: non vale come «firmato dal responsabile», dove questa firma è richiesta.')}
        </div>
      )}
      {e.sha256 && (
        <details className="small">
          <summary>{t('Dettagli tecnici')}</summary>
          <div className="kv__hash">{t('Impronta del file (SHA-256):')} {e.sha256}</div>
        </details>
      )}
    </div>
  );
}

/** sorv-0.2.2 (T-180): l'approvazione è custodita dal CAIO perché nessuno è ammesso ad approvare. */
export function isApproverMissingTask(task: TaskDetail): boolean {
  return task.category === 'oversight_approval' && (task.facts.some((f) => f.raw === 'approver_missing') || /^Manca chi approva/i.test(task.summary ?? ''));
}

/** sorv-0.3.0 (T-190): l'approvazione è affidata al vertice come approvatore di riserva. */
export function isBoardFallbackTask(task: TaskDetail): boolean {
  return task.category === 'oversight_approval' && task.facts.some((f) => f.raw === 'board_fallback');
}

/** Il custode è anche responsabile dell'impiego: la nota del server dice «affida l’impiego…». */
export function isCustodianOwner(task: TaskDetail): boolean {
  return isApproverMissingTask(task) && /responsabile dell.impiego e non può approvare|affida l.impiego/i.test(task.summary ?? '');
}

function ApproverMissingNotice({ task }: { task: TaskDetail }) {
  const recompute = useRecomputeApprover(task.decisionPointId ?? '');
  const [result, setResult] = useState<string | null>(null);
  const ownerCase = isCustodianOwner(task);
  return (
    <div className="notice notice--warn ovs-blocked" role="status">
      <p style={{ marginTop: 0 }}>
        <strong>{t('Nessuno può approvare questo controllo.')}</strong> {task.summary ?? t('Chi approva non può aver progettato o verificato il controllo né essere responsabile dell’impiego, e oggi tutte le persone che possono approvarlo ci hanno lavorato.')}
      </p>
      <p>{t('L’attività è affidata a te, CAIO, perché non resti senza nessuno, ma non puoi approvarla. Che cosa puoi fare:')}</p>
      <ol className="ovs-blocked__list">
        <li>{tx('<b>Fai aggiungere una persona che possa approvare</b> (un altro CAIO; per le categorie B e C anche una persona di Compliance; oppure un membro del vertice che non abbia toccato il controllo), poi premi «Ricontrolla chi può approvare». L’attività passa a lei.', { b: (c) => <strong>{c}</strong> })}</li>
        {ownerCase && <li><strong>{t('Affida l’impiego a un altro responsabile')}</strong> {t('dalla scheda dell’impiego')}{task.systemId ? <> (<Link to={`/sistemi/${task.systemId}`}>{t('apri la scheda')}</Link>)</> : null}{t(': l’approvazione passa da sola alla persona ammessa.')}</li>}
        <li>{tx('<b>Rimanda alla progettazione</b> con il pulsante qui sotto, solo se il progetto va davvero rifatto: non ti libera, perché chi ha già progettato o verificato resta escluso anche nel giro nuovo.', { b: (c) => <strong>{c}</strong> })}</li>
      </ol>
      {task.decisionPointId && (
        <div className="ovs-step__actions">
          <button type="button" className="btn btn--primary" disabled={recompute.isPending}
            onClick={() => { setResult(null); recompute.mutate(undefined, { onSuccess: (r) => setResult(r.changed ? t('Fatto: ora c’è una persona che può approvare e l’attività è passata a lei.') : t('Ancora nessuno può approvare: fai aggiungere una persona che possa approvare e che non abbia lavorato al controllo, poi riprova.')) }); }}>
            {recompute.isPending ? t('Controllo…') : t('Ricontrolla chi può approvare')}
          </button>
        </div>
      )}
      {result && <p className="small" role="status" style={{ marginBottom: 0 }}>{result}</p>}
      {recompute.error ? <p className="small" role="alert" style={{ marginBottom: 0 }}>{oversightError(recompute.error)}</p> : null}
    </div>
  );
}

/**
 * T-191 (auth-0.1.5): la persona a cui era assegnata l'attività è stata disattivata. L'attività è ferma finché non la
 * prende un'altra persona: si dice a chi tocca e che cosa può fare chi guarda.
 */
/**
 * auth-0.1.6 / audit-0.5.0: «Manca chi può farlo». L'attività è ferma perché la persona assegnata è disattivata;
 * `assigneeMissing.need` dice chi serve. L'azione la vede chi può riassegnare (CAIO, amministratore); gli altri leggono che non devono fare nulla.
 */
function InactiveAssigneeNotice({ task }: { task: TaskDetail }) {
  const me = useMe();
  const role = me.data?.role ?? '';
  const need = task.assigneeMissing?.need ?? null;
  const fact = task.facts.find((f) => f.raw === 'assignee_inactive')?.value ?? null;
  const isAdmin = role === 'admin';
  const isCaio = role === 'caio';
  return (
    <div className="notice notice--warn" role="status">
      <p style={{ marginTop: 0 }}>
        <strong>{t('Manca chi può farlo.')}</strong>{' '}
        {fact ?? (task.assigneeName ? t('La persona a cui era assegnata ({name}) è stata disattivata.', { name: task.assigneeName }) : t('La persona a cui era assegnata è stata disattivata.'))}
        {need && fact && !fact.includes(need) ? ` ${t('Serve: {need}.', { need })}` : ''} {t('L’attività è ferma finché non la prende un’altra persona; se la persona viene riattivata, riprende da sola.')}
      </p>
      {isAdmin || isCaio ? (
        <p style={{ marginBottom: 0 }}>
          <strong>{t('Tocca a te: sbloccarla.')}</strong>{' '}
          {isCaio && task.systemId ? <>{tx('se l’attività spetta al responsabile dell’impiego, affida l’impiego a un altro responsabile dalla <link>scheda dell’impiego</link>', { link: (c) => <Link to={`/sistemi/${task.systemId}`}>{c}</Link> })}{isAdmin ? '; ' : t('. Altrimenti chiedi all’amministratore di dare il ruolo a un’altra persona.')}</> : null}
          {isAdmin ? tx('in <link>«Utenti e accessi»</link> riattiva la persona o dai il ruolo a un’altra persona.', { link: (c) => <Link to="/utenti">{c}</Link> }) : null}
          {isCaio && !task.systemId && !isAdmin ? t('chiedi all’amministratore di dare il ruolo a un’altra persona, in «Utenti e accessi».') : null}
        </p>
      ) : (
        <p style={{ marginBottom: 0 }}>
          {tx('La sbloccano il CAIO (affidando l’impiego a un altro responsabile) o l’amministratore (dando il ruolo a un’altra persona): ne sono stati avvisati. <b>Tu non devi fare nulla.</b>', { b: (c) => <strong>{c}</strong> })}
        </p>
      )}
    </div>
  );
}

/** La conseguenza del server parla a chi decide («Se non decidi…»): a chi guarda l'attività di un altro si dice in terza persona. */
function othersConsequence(t: string): string {
  return t
    .replace(/^Se non decidi\b/, 'Se nessuno decide') // i18n-ok: riscrive il testo italiano del server
    .replace(/^Se non lo fai\b/, 'Se non viene fatto') // i18n-ok: riscrive il testo italiano del server
    .replace(/^Finché non decidi\b/, 'Finché nessuno decide') // i18n-ok: riscrive il testo italiano del server
    .replace(/^Se non rispondi\b/, 'Se nessuno risponde');
}

export function TaskDetailPanel({ taskId, focusTitle = false }: { taskId: string; focusTitle?: boolean }) {
  const sn = useShortNameOf();
  const { data: task, isPending, isError, error, refetch } = useTask(taskId);
  // UX-05: con elenco e dettaglio impilati il fuoco va al titolo dell'attività aperta, una volta sola
  const titleRef = useRef<HTMLHeadingElement>(null);
  const focused = useRef(false);
  useEffect(() => {
    if (!focusTitle || focused.current || !task) return;
    focused.current = true;
    titleRef.current?.focus({ preventScroll: true });
  }, [focusTitle, task]);
  const me = useMe();
  const wizard = useSessionForTask(task);
  const isDeclaration = task?.category === 'profile_declaration';
  const declSystem = useSystem(isDeclaration && !task?.declaration ? task?.systemId ?? undefined : undefined);
  const reqs = useCatalogRequirements(isDeclaration);
  const reqLabel = (code: string) => {
    const r = reqs.data?.find((x) => x.code === code);
    return r ? `${r.reference} — ${r.title}` : code;
  };
  const fetchedProposals = useProposals(task?.systemId, !!task && task.proposals === null);
  const decide = useDecide(taskId);
  const complete = useCompleteTask(taskId);
  const review = useReviewEvidence(task?.evidenceId ?? '');
  // contratto 0.9.5 (SoD-RED-1): il responsabile dell'impiego non approva una prova del proprio impiego (può respingerla)
  const reviewSystem = useSystem(task?.kind === 'review' && task?.evidenceId ? task.systemId ?? undefined : undefined);
  const resolveProposal = useResolveProposal();
  const [pending, setPending] = useState<Pending | null>(null);
  const [conditionsText, setConditionsText] = useState('');
  const [linkedProposal, setLinkedProposal] = useState<string | null>(null);
  const [reasonCode, setReasonCode] = useState('');
  const reasonFieldId = useId();
  const [reviewOutcome, setReviewOutcome] = useState('');
  const [reviewDue, setReviewDue] = useState('');
  const [reviewTitle, setReviewTitle] = useState('');
  const [reviewCriterion, setReviewCriterion] = useState('');
  const reviewIds = { o: useId(), d: useId(), t: useId(), c: useId() };
  const [announce, setAnnounce] = useState('');
  const announceRef = useRef<HTMLDivElement>(null);
  // dopo un'azione l'esito va in vista (sul telefono i pulsanti sono in fondo a una pagina lunga)
  useEffect(() => { if (announce) revealElement(announceRef.current); }, [announce]);
  const blockId = useId();
  const condFieldId = useId();
  // UX-16: dal punto decisionale («Registra la tua valutazione») si arriva direttamente al modulo; annullando si torna al punto
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const fromPoint = params.get('valuta') === '1';
  const autoOpened = useRef(false);
  useEffect(() => {
    if (!fromPoint || autoOpened.current || !task) return;
    autoOpened.current = true;
    if (task.category === 'oversight_alarm' && task.allowedActions.includes('complete') && task.status !== 'done' && task.status !== 'cancelled') setPending({ kind: 'complete' });
  }, [fromPoint, task]);

  if (isPending) return <Loading label={t("Caricamento dell'attività…")} lines={6} />;
  if (isError) return <ErrorState error={error} onRetry={() => void refetch()} />;

  const labelFor = (a: DecisionAction) => task.actionLabels?.[a] ?? CATEGORY_TEXT[textKey(task)]?.labels[a] ?? ACTION_LABEL[a];
  const helpFor = (a: DecisionAction) => CATEGORY_TEXT[textKey(task)]?.help[a] ?? ACTION_HELP[a];

  const unmet = task.conditions.filter((c) => !c.satisfied);
  const hardUnmet = unmet.filter((c) => !c.waivable);
  const waivableUnmet = unmet.filter((c) => c.waivable);
  const gateBlocked = !task.gateSatisfied || unmet.length > 0;
  const examTask = task.category === 'wizard_review' || task.category === 'wizard_prohibited';
  // per l'esame del Wizard si decide nella pagina d'esame, dopo aver letto il racconto
  // sorv-0.3.0: il custode ha solo «Rimanda alla progettazione», anche quando è responsabile dell'impiego (come il server)
  const custodianOwner = task.status !== 'done' && task.status !== 'cancelled' && isCustodianOwner(task);
  const decisionActions = examTask && wizard.sessionId ? [] : ACTION_ORDER.filter((a) => task.allowedActions.includes(a) && !(isApproverMissingTask(task) && a !== 'request_integration'));
  const canComplete = task.allowedActions.includes('complete');
  const isReview = task.kind === 'review' && !!task.evidenceId && task.status !== 'done';
  const proposal = (task.proposals ?? fetchedProposals.data ?? []).find((p) => p.status === 'draft');
  const closed = task.status === 'done' || task.status === 'cancelled';
  // 0.9.0: le attività del presidio Fornitori portano alla pagina giusta (contestazione, verifica, rinnovo, fornitore)
  // sorv-0.1.0: le attività della Sorveglianza umana portano alla pagina del punto decisionale
  // sorv-0.3.0 (T-190): il vertice approvatore di riserva non apre il punto ma il riepilogo per decidere
  const boardFallback = isBoardFallbackTask(task);
  const pointLink = task.decisionPointId
    ? boardFallback
      ? { to: `/sorveglianza/punti/${task.decisionPointId}/approvazione`, label: t('Apri il riepilogo per decidere') }
      : { to: `/sorveglianza/punti/${task.decisionPointId}`, label: t('Apri il punto decisionale') }
    : null;
  // audit-0.1.0: le attività delle Verifiche indipendenti portano al rilievo, alla verifica o al piano
  // audit-0.4.0: il vertice che riceve un rilievo ricorrente non apre il rilievo (il server glielo nega): decide da qui
  const boardEscalation = task.category === 'audit_recurrence_escalation' && me.data?.role === 'board';
  const auditLink = boardEscalation
    ? null
    : task.auditInvolvementId
    ? { to: `/verifiche/coinvolgimenti?coinvolgimento=${task.auditInvolvementId}`, label: t('Apri il coinvolgimento'), page: t('del registro dei coinvolgimenti') }
    : task.auditFindingId
    ? { to: `/verifiche/rilievi/${task.auditFindingId}`, label: t('Apri il rilievo'), page: t('del rilievo') }
    : task.auditEngagementId
      ? { to: `/verifiche/incarichi/${task.auditEngagementId}`, label: t('Apri la verifica'), page: t('della verifica') }
      : task.auditPlanId
        ? { to: `/verifiche/piano/${task.auditPlanId}`, label: t('Apri il piano'), page: t('del piano') }
        : null;
  // report-0.1.0: le attività del Report al board portano alla pagina del report
  const boardLink = task.boardReportId ? { to: `/board/report/${task.boardReportId}`, label: t('Apri la relazione'), page: t('della relazione') } : null;
  // shadow-0.1.0: le attività degli Usi non autorizzati portano al caso (o alla panoramica, per le richieste di strumenti)
  const shadowLink = task.shadowCaseId
    ? { to: `/shadow-ai/casi/${task.shadowCaseId}`, label: t('Apri il caso'), page: t('del caso') }
    : task.shadowNeedId
      ? { to: '/shadow-ai', label: t('Apri le richieste'), page: t('degli usi non autorizzati') }
      : null;
  const vendorLink = vendorTaskHref(task) ?? pointLink ?? auditLink ?? boardLink ?? shadowLink;
  const objectPage = auditLink && vendorLink === auditLink ? auditLink.page : boardLink && vendorLink === boardLink ? boardLink.page : shadowLink && vendorLink === shadowLink ? shadowLink.page : pointLink && vendorLink === pointLink ? t('del punto decisionale') : t('del fornitore');

  /** Un'azione è disattivata se il gate la bloccherebbe comunque (il server resta l'autorità). */
  function blockedReason(a: DecisionAction): string | null {
    if (a === 'approve' && unmet.length > 0) return t('tutte le condizioni devono essere soddisfatte');
    if (WAIVING.includes(a) && hardUnmet.length > 0) return t('restano condizioni vincolanti non soddisfatte');
    return null;
  }

  function openDecision(a: DecisionAction, prefill = '', proposalId: string | null = null) {
    if (blockedReason(a)) return;
    decide.reset();
    const auto = a === 'approve_with_conditions' && !prefill
      ? waivableUnmet.map((c) => t('{label}: da completare entro la scadenza assegnata', { label: c.label })).join('\n')
      : prefill;
    setConditionsText(auto);
    setLinkedProposal(proposalId);
    setReasonCode('');
    setReviewOutcome('');
    setPending({ kind: 'decision', action: a });
  }

  function submit(rationale: string) {
    if (!pending) return;
    const onError = (err: unknown) => {
      if (err instanceof ApiError && ['GATE_NOT_SATISFIED', 'TASK_CLOSED', 'DECLARATION_STALE', 'DECLARATION_NOT_PENDING', 'MODULE_CHANGE_NOT_PENDING'].includes(err.code)) void refetch();
    };
    if (pending.kind === 'complete') {
      complete.mutate(rationale, {
        onSuccess: () => {
          setAnnounce(CATEGORY_TEXT[task?.category ?? '']?.complete?.done ?? t('Attività completata e registrata.'));
          setPending(null);
        },
        onError,
      });
      return;
    }
    if (pending.kind === 'review') {
      const outcome = pending.outcome;
      review.mutate(
        { outcome, rationale },
        {
          onSuccess: () => {
            setAnnounce(outcome === 'approved' ? t('Documento approvato e registrato.') : t('Documento respinto e registrato.'));
            setPending(null);
          },
          onError,
        },
      );
      return;
    }
    const action = pending.action;
    const conditions =
      action === 'approve_with_conditions' ? conditionsText.split('\n').map((s) => s.trim()).filter(Boolean) : undefined;
    const needsReason = (task?.reasonCodes.length ?? 0) > 0 && action === 'request_integration';
    const needsOutcome = (task?.outcomes.length ?? 0) > 0 && action === 'approve';
    decide.mutate(
      {
        action,
        rationale,
        ...(conditions ? { conditions } : {}),
        ...(needsReason && reasonCode ? { reasonCode } : {}),
        ...(needsOutcome && reviewOutcome
          ? {
              outcome: reviewOutcome,
              ...(reviewOutcome === 'resource' ? { newDueDate: reviewDue } : {}),
              ...(reviewOutcome === 'reformulate' ? { newTitle: reviewTitle.trim(), newClosureCriterion: reviewCriterion.trim() } : {}),
            }
          : {}),
      },
      {
        onSuccess: (r) => {
          // La proposta diventa "accettata" solo dopo che la decisione è stata registrata.
          if (linkedProposal) resolveProposal.mutate({ id: linkedProposal, outcome: 'accepted', rationale });
          // 0.10.1: chi decide ha il ruolo da poco: il server lo annota (e resta nel registro)
          const note = r && typeof r === 'object' && typeof (r as { deciderRoleNote?: unknown }).deciderRoleNote === 'string' ? (r as { deciderRoleNote: string }).deciderRoleNote : '';
          setAnnounce(`${t('Decisione registrata: {action}.', { action: labelFor(action) })}${note ? ` ${t('Nel registro è annotato che hai il ruolo da poco: «{note}».', { note })}` : ''}`);
          setPending(null);
        },
        onError,
      },
    );
  }

  const catText = CATEGORY_TEXT[textKey(task)];
  // 0.4.0: la proposta arriva con l'attività; per compatibilità si guarda anche la scheda dell'impiego.
  const declaration = task.declaration ?? (declSystem.data?.pendingDeclaration?.taskId === task.id ? declSystem.data.pendingDeclaration : null);
  const approverMissing = !closed && isApproverMissingTask(task);
  const boardWhy = boardFallback ? task.facts.find((f) => f.raw === 'board_fallback')?.value.replace(/^Il vertice, come approvatore di riserva: /, '') ?? null : null;
  // compito di un altro, senza azioni per chi guarda: si dice chi deve fare che cosa, non «che cosa ti si chiede»
  const notMine =
    !closed && !approverMissing && !!task.assigneeName && !!me.data && task.assigneeName !== me.data.name && decisionActions.length === 0 && !canComplete && !isReview;
  // G1: la storia in parole comuni (titolo, che cosa è successo, che cosa devi fare, pulsante) per i tipi di attività che conosciamo
  const narr = taskNarrative(task, { waiting: notMine });
  const primaryHere = !!narr && !notMine && !closed && !!narr.href;
  const when = taskWhen(task);
  const askSentence = approverMissing
    ? custodianOwner
      ? t('Nessuno può approvare questo controllo, nemmeno nel vertice, e tu sei responsabile dell’impiego: fai aggiungere una persona che può approvare (poi ricontrolla chi può farlo) oppure affida l’impiego a un altro responsabile. Puoi anche rimandarlo alla progettazione, ma non ti libera.')
      : t('Nessuno può approvare questo controllo, nemmeno nel vertice: fai aggiungere una persona che può approvare e poi ricontrolla chi può farlo. Puoi anche rimandarlo alla progettazione, ma chi ha progettato o verificato (tu compreso) resta escluso anche nel giro nuovo.')
    : boardFallback && !closed
    ? t('Decidere, come vertice, se il controllo umano su questa decisione può valere. Tocca a te perché approva il vertice: {why}. Nel riepilogo trovi l’essenziale per decidere in pochi minuti; le scelte sono anche qui sotto.', { why: boardWhy ?? t('chi approva di solito ha lavorato al controllo') })
    : notMine
    ? `${narr ? t('Tocca a {name}', { name: task.assigneeName }) : t('Tocca a {name}: {what}', { name: task.assigneeName, what: lowerFirst(task.summaryTitle ?? task.title) })}${task.dueDate ? ` ${t('(entro il {date})', { date: mediumDate(task.dueDate) })}` : ''}. ${t('Tu non devi fare niente: quando avrà finito, l’attività esce da questo elenco.')}`
    : narr?.todo && !closed && task.moduleActive
    ? narr.todo
    : catText && !closed
    ? task.category === 'person_link_confirmation'
        ? // mvp3-0.4.0: prima del clic si dice che cosa succede con «No, non sono io»
          `${catText.ask} ${/^Sei stato collegat/i.test(task.title)
            ? t('Se rispondi «No, non sono io», vieni staccato subito da questa persona: non vedrai più i suoi dati, le sue qualificazioni sono revocate e il lavoro aperto annullato. Poi una seconda persona decide se il ruolo è ancora occupato. Tu resterai escluso dalle sue verifiche.')
            : t('Se rispondi «No, non sono io», la proposta si chiude e non vieni collegato.')}`
        : catText.ask
    : closed && task.outcome === 'lapsed_no_decider'
    ? // 0.10.0: il testo della proposta decaduta lo dà il server (`reduction.outcomeText`); la tabella locale è la riserva
      `${t('Niente.')} ${task.reduction?.outcomeText ?? `${OUTCOME_TEXT.lapsed_no_decider}${AFTER_LAPSE[task.category ?? ''] ? ` ${t('Vale: {rule}', { rule: AFTER_LAPSE[task.category ?? ''] })}` : ''}`}`
    : closed && task.outcome === 'superseded' && (task.reduction || MEANWHILE[task.category ?? ''])
    ? `${t('Niente.')} ${task.reduction?.outcomeText ?? task.reduction?.superseded ?? OUTCOME_TEXT.superseded}`
    : closed && task.outcome === 'superseded'
    ? t('Niente: questa conferma non serve più, perché la verifica è stata sostituita da una più recente o la persona non ha più il ruolo.')
    : closed
    ? t('Niente: l’attività è chiusa.')
    : !task.moduleActive
      ? t('Niente finché il presidio di questa attività non viene riattivato.')
    : decisionActions.length > 0
      ? `${/^decidere\b/i.test(task.summaryTitle ?? task.title) ? '' : t('Decidere: ')}${(/^decidere\b/i.test(task.summaryTitle ?? task.title) ? (s: string) => s : lowerFirst)(task.summaryTitle ?? task.title)}. ${t('Le scelte possibili sono qui sotto; ognuna va motivata.')}`
      : isReview
        ? t('Controllare il documento caricato e approvarlo o respingerlo. Non puoi farlo se l’hai caricato tu.')
        : task.controlId
          ? t('Caricare il documento richiesto: l’attività si chiude da sola dopo il caricamento.')
          : canComplete
            ? t('Fare quanto richiesto («{title}») e poi segnare l’attività come completata.', { title: task.title })
            : vendorLink
              ? // Fornitori: niente pulsanti qui, si lavora nella pagina dell'oggetto (vale anche per chi ne è assegnatario)
                `«${task.title}»${task.assigneeName ? t(', a cura di {name}', { name: task.assigneeName }) : ''}${t(': si fa nella pagina {page}, con «{label}» qui sopra. L’attività si chiude da sola.', { page: objectPage, label: vendorLink.label })}`
            : t('Niente, per ora: {who}.', { who: task.assigneeName ? t('l’attività è di {name}', { name: task.assigneeName }) : t('l’attività non è assegnata a te') });

  // esame del Wizard: motivi e domande (testo del server, con i rimandi di legge) stanno nell'esame; qui ripiegati e in parole semplici
  const isExamFact = (f: { label: string }) => /^(Domanda \d+|Motivo d’esame)$/.test(f.label);
  const examFacts = examTask ? task.facts.filter(isExamFact) : [];
  const factLabel = (l: string) => (narr ? ({ Segnale: t('Cosa dicono i dati'), Periodo: t('Mese') } as Record<string, string>)[l] ?? l : l); // i18n-ok: riconosce le etichette italiane del server
  // chi aspetta un altro non deve leggere i dettagli del lavoro altrui (condizioni, motivi d'esame): bastano chi, entro quando e perché conta
  const quietForWaiting = !!narr && notMine && !closed;
  const shownFacts = narr?.facts === 'hide' || quietForWaiting ? [] : examTask ? task.facts.filter((f) => !isExamFact(f)) : task.facts;
  const activeMutation = pending?.kind === 'complete' ? complete : pending?.kind === 'review' ? review : decide;
  const wfName = task.workflow ? task.workflow.name ?? workflowLabel(task.workflow.type) : null;

  const actionsBody = (
    <>
        {decisionActions.length > 0 || canComplete || isReview ? (
          <>
            <div className="task-actions__buttons">
              {decisionActions.map((a) => {
                const reason = blockedReason(a);
                const primary = a === 'approve' ? !gateBlocked : a === 'request_integration' ? gateBlocked : false;
                return (
                  <button
                    key={a}
                    type="button"
                    className={`btn${primary ? ' btn--primary' : ''}${a === 'suspend' || a === 'reject' ? ' btn--danger-text' : ''}`}
                    aria-disabled={reason ? 'true' : undefined}
                    aria-describedby={blockId}
                    title={reason ? t('Non disponibile: {reason}', { reason }) : undefined}
                    onClick={() => openDecision(a)}
                  >
                    {labelFor(a)}
                  </button>
                );
              })}
              {canComplete && (
                <button
                  type="button"
                  className="btn btn--primary"
                  aria-describedby={blockId}
                  onClick={() => {
                    complete.reset();
                    setPending({ kind: 'complete' });
                  }}
                >
                  {catText?.complete?.label ?? t('Segna come completata')}
                </button>
              )}
              {isReview && (
                <>
                  {reviewSystem.data?.ownerId && reviewSystem.data.ownerId === me.data?.id ? (
                    <p className="who-decides" style={{ flexBasis: '100%' }}>
                      {t('Approvare questo documento non puoi farlo tu, perché sei il responsabile di questo impiego: lo approva Compliance o il CAIO (se nessuno può, il vertice). Puoi respingerlo, se non va bene.')}
                    </p>
                  ) : (
                    <button type="button" className="btn btn--primary" onClick={() => { review.reset(); setPending({ kind: 'review', outcome: 'approved' }); }}>
                      {t('Approva il documento')}
                    </button>
                  )}
                  <button type="button" className="btn btn--danger-text" onClick={() => { review.reset(); setPending({ kind: 'review', outcome: 'rejected' }); }}>
                    {t('Respingi')}
                  </button>
                </>
              )}
            </div>
            <div id={blockId} className="small" style={{ color: 'var(--c-text-2)' }}>
              {decisionActions.length > 0 && unmet.length > 0 && (
                <>
                  {t('«Approva» si attiva quando tutte le condizioni sono soddisfatte')} ({unmet.length}{' '}
                  {unmet.length === 1 ? t('non soddisfatta') : t('non soddisfatte')}
                  {hardUnmet.length === 0 ? t(', tutte rinviabili con «Approva con condizioni»') : ''}).{' '}
                </>
              )}
              {canComplete && !task.gateSatisfied && (
                <>{t('Se questa attività chiude il passo, si può completare solo quando non manca più nulla.')} </>
              )}
              {t('Ogni scelta richiede una motivazione e viene scritta nel registro.')}
            </div>
          </>
        ) : primaryHere ? null : (
          <div className="muted">
            {closed
              ? t('Attività chiusa.')
              : examTask && wizard.sessionId
                ? notMine
                  ? t('Decide {name} nell’esame, dopo aver letto il racconto.', { name: task.assigneeName })
                  : t('Le decisioni si prendono nell’esame, dopo aver letto il racconto: usa «Apri l’esame» qui sopra.')
              : !task.moduleActive
                ? t('Si potrà portare avanti quando il presidio sarà riattivato.')
              : task.incidentId || task.actionId
                ? t('Si porta avanti nella pagina {page}: usa il pulsante qui sopra.', { page: task.actionId ? t('dell’azione') : t('dell’incidente') })
              : vendorLink
                ? t('Si porta avanti nella pagina {page}: usa «{label}» qui sopra.', { page: objectPage, label: vendorLink.label })
                : `${t('Nessuna azione disponibile per te su questa attività.')}${task.assigneeName ? ` ${t('È assegnata a {name}.', { name: task.assigneeName })}` : ''}`}
          </div>
        )}
    </>
  );

  return (
    <div className="task-detail">
      <div>
        <div className="small muted">
          {narr ? (
            task.systemId && <Link to={`/sistemi/${task.systemId}`}>{t('Scheda dell’impiego')}</Link>
          ) : <>
          {wfName && <>{t('Percorso «{name}»', { name: wfName })}</>}
          {!wfName && task.context && <>{task.context}</>}
          {task.systemId && (
            <>
              {' · '}
              <Link to={`/sistemi/${task.systemId}`}>
                {wfName || !task.systemName || !task.context?.includes(task.systemName) ? (task.systemName ? sn(task.systemId, task.systemName, task.systemShortName) : t('Scheda dell’impiego')) : t('apri la scheda dell’impiego')}
              </Link>
            </>
          )}
          {wfName && task.startedAt && <> · {t('avviato il {date}', { date: longDate(task.startedAt).replace(/ \d{4}$/, '') })}</>}
          {task.startedByName && <>{wfName ? ` ${t('da')} ` : t(' · richiesta da ')}{task.startedByName}</>}
          </>}
        </div>
        {/* stesso titolo (e stesso verbo) della riga in elenco */}
        <h2 className="task-detail__title" id="task-detail-title" tabIndex={-1} ref={titleRef}>{narr ? narr.title : task.summaryTitle ?? task.title}</h2>
        {!narr && task.summaryTitle && task.summaryTitle !== task.title && <p className="task-detail__full">{task.title}</p>}
        {narr?.story && <p className="task-detail__story">{narr.story}</p>}
        {narr && !closed ? (
          <div className="small muted">
            {when && <span className={`task-detail__due${when.overdue ? ' is-overdue' : ''}`}>{when.text}</span>}
            {task.assigneeName && <>{when ? ' · ' : ''}{t('assegnata a {name}', { name: task.assigneeName })}</>}
          </div>
        ) : (
        <div className="small muted">
          {[
            task.dueAt && !closed ? t('Scadenza: {when}', { when: countdown(task.dueAt)?.full ?? '' }) : task.dueDate && t('Scadenza {date}', { date: mediumDate(task.dueDate) }),
            task.assigneeName && t('assegnata a {name}', { name: task.assigneeName }),
            closed && (task.outcome ? t('chiusa: {outcome}', { outcome: outcomeText(task) }) : t('chiusa')),
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
        )}
        {/* 0.10.1: chi deve decidere ha il ruolo da poco (testo del server: da quando e chi l'ha nominato) */}
        {task.assigneeRoleNote && !closed && (
          <p className="small" role="note" style={{ margin: '4px 0 0' }}>
            {task.assigneeName ? `${task.assigneeName} ${lowerFirst(task.assigneeRoleNote)}` : task.assigneeRoleNote}{/[.!?]$/.test(task.assigneeRoleNote) ? '' : '.'} {t('Nelle decisioni lo si annota nel registro.')}
          </p>
        )}
      </div>

      {!task.moduleActive && (
        <div className="notice notice--warn" role="status">
          {t('Questa attività appartiene al presidio «{module}», che ora non è attivo: resta visibile ma non si può portare avanti.', { module: MODULE_TEXT[task.module ?? '']?.label ?? task.module })}
        </div>
      )}

      <div className="ask" aria-label={t('In breve')}>
        <div className="ask__block">
          <div className="ask__label">{notMine ? t('Chi deve farlo') : t('Cosa devi fare')}</div>
          <p className="ask__text">{askSentence}</p>
          {narr?.minutes && !closed && !notMine && <p className="small task-ask__minutes">{minutesText(narr.minutes)}</p>}
          {primaryHere && narr?.href && (
            <Link className="btn btn--primary btn--cta task-ask__go" to={narr.href}>
              {narr.verb}
            </Link>
          )}
          {notMine && !closed && <NudgeButton task={task} />}
          {/* 0.9.8: una riduzione non approvata o decaduta; chi governa (mai chi l'ha chiesta) può riaprire le proposte sull'oggetto */}
          {closed && (task.reduction || MEANWHILE[task.category ?? '']) && ['reject', 'rejected', 'lapsed_no_decider'].includes(task.outcome ?? '') &&
            mayReopen(me.data?.role, !!me.data && (task.requestedByName === me.data.name || task.facts.some((f) => /^Chiest[ao] da$/i.test(f.label) && f.value === me.data?.name))) && (
              <ReopenReductions taskId={task.id} />
            )}
          {notMine && (task.reduction?.meanwhile || MEANWHILE[task.category ?? '']) && (
            // 0.9.5–0.9.7: una riduzione della tutela non la decide una parte in causa. Niente pulsante: perché tu no e chi decide.
            <p className="who-decides">
              {(task.requestedByName && task.requestedByName === me.data?.name) || task.facts.some((f) => /^Chiest[ao] da$/i.test(f.label) && f.value === me.data?.name)
                ? t('Non puoi deciderla tu perché l’hai chiesta tu: ')
                : t('Perché non tu: ')}
              {t('questa scelta riduce la tutela, quindi la prende {who} senza legami con il caso.', { who: task.assigneeName ?? t('una persona') })}{' '}
              {task.reduction?.meanwhile ?? t('Nel frattempo vale: {rule}', { rule: MEANWHILE[task.category ?? ''] })}
              {task.submittedAt ? ` ${t('Proposta il {date}.', { date: mediumDate(task.submittedAt) })}` : ''}
            </p>
          )}
        </div>
        {!closed && !approverMissing && !narr?.quietConditions && task.moduleActive && (!catText || catText.showMissing) && (task.kind === 'decision' || unmet.length > 0) && (
          <div className="ask__block">
            <div className="ask__label">{t('Cosa manca')}</div>
            {unmet.length === 0 ? (
              <p className="ask__text">{t('Niente: tutto ciò che serve per approvare è già a posto.')}</p>
            ) : (
              <ul className="ask__list">
                {unmet.map((u) => (
                  <li key={u.key}>
                    <strong>{u.label}</strong>
                    {u.waivable ? t(' — si può rinviare approvando con condizioni') : task.kind === 'decision' ? t(' — va fatto prima di approvare') : t(' — va fatto prima di chiudere il passo')}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {approverMissing && <ApproverMissingNotice task={task} />}
      {!closed && (!!task.assigneeMissing || task.facts.some((f) => f.raw === 'assignee_inactive')) && <InactiveAssigneeNotice task={task} />}

      {WIZARD_LINK[task.category ?? ''] && !closed && (
        <div className="wz-task-link">
          {wizard.sessionId && notMine && examTask && !wizard.isAuthorSession && !['caio', 'compliance'].includes(me.data?.role ?? '') ? (
            <span className="small">{t('L’esame lo vedono Compliance e il CAIO: tu aspetti la loro decisione.')}</span>
          ) : wizard.sessionId ? (
            <Link className={notMine ? 'btn' : 'btn btn--primary btn--cta'} to={task.category === 'wizard_return' || wizard.isAuthorSession ? `/wizard/${wizard.sessionId}` : `/wizard/${wizard.sessionId}/esame?attivita=${task.id}`}>
              {/* l'esame di un'altra persona si guarda, non si fa: il pulsante principale resta suo */}
              {notMine && examTask ? t('Vedi l’esame') : WIZARD_LINK[task.category ?? '']}
            </Link>
          ) : wizard.loading ? (
            <span className="muted">{t('Cerco la sessione del Wizard…')}</span>
          ) : (
            <span className="small">
              {t('Non trovo la sessione del Wizard collegata a questa attività')}
              {task.requestedByName ? t(': chiedi a {name} di mostrarti il racconto', { name: task.requestedByName }) : ''}. {t('Le decisioni restano disponibili qui sotto.')}
            </span>
          )}
        </div>
      )}

      {vendorLink && !closed && !primaryHere && (
        <div className="wz-task-link">
          <Link className={`btn${decisionActions.length === 0 && !canComplete ? ' btn--primary btn--cta' : ''}`} to={vendorLink.to}>
            {vendorLink.label}
          </Link>
        </div>
      )}

      {(task.incidentId || task.actionId) && !closed && !primaryHere && (
        <div className="wz-task-link">
          <Link
            className={`btn${decisionActions.length === 0 && !canComplete ? ' btn--primary btn--cta' : ''}`}
            to={task.actionId ? `/azioni/${task.actionId}` : `/incidenti/${task.incidentId}`}
          >
            {task.actionId ? t('Apri l’azione') : t('Apri l’incidente')}
          </Link>
        </div>
      )}

      {task.workflow && task.workflow.steps.length > 0 && (
        <Stepper
          steps={task.workflow.steps}
          currentStep={task.workflow.currentStep}
          label={t('Passi del percorso')}
          currentText={task.kind === 'decision' ? t('Tocca a te') : t('In corso')}
        />
      )}

      {narr?.why && !closed ? (
        <div className="notice"><strong>{t('Perché conta:')}</strong> {narr.why}</div>
      ) : (
        task.consequenceIfIgnored && !closed && <div className="notice">{notMine ? othersConsequence(task.consequenceIfIgnored) : task.consequenceIfIgnored}</div>
      )}

      {isDeclaration && declaration && (
        <div className="pending-card">
          <DeclarationSummary d={declaration} />
          {task.facts.find((x) => /motivazione/i.test(x.label)) && (
            <p className="small" style={{ margin: 0 }}>
              <strong>{t('Perché lo dichiara:')}</strong> {task.facts.find((x) => /motivazione/i.test(x.label))!.value}
            </p>
          )}
        </div>
      )}
      {isDeclaration && !declaration && !closed && declSystem.data && (
        <div className="notice">{t('La dichiarazione non è più in attesa sulla scheda dell’impiego: forse è stata ritirata.')}</div>
      )}

      {examTask && examFacts.length > 0 && !quietForWaiting && (
        <details className="wz-history">
          <summary>{t('Motivi e domande dell’esame ({count})', { count: examFacts.length })}</summary>
          <ul className="wz-list">
            {examFacts.map((f, i) => (
              <li key={`${i}-${f.label}`}>{/^Domanda/.test(f.label) ? plainFromServerText(f.value) : `${f.value.charAt(0).toUpperCase()}${f.value.slice(1)}`}</li>
            ))}
          </ul>
        </details>
      )}

      {shownFacts.length > 0 && !isDeclaration && (
        <dl className="facts">
          {shownFacts.map((f, i) => {
            // presa visione delle sperimentazioni: l'elenco delle altre recenti arriva come testo separato da "; "
            const list = task.category === 'pilot_review' && /altre sperimentazioni/i.test(f.label) && f.value !== 'nessuna' ? f.value.split('; ') : null;
            return (
              // mvp3-0.4.1: anomalie della contestazione in evidenza
              <div key={`${i}-${f.label}`} className={`fact${/^(anomalia|contestazione ripetuta)/i.test(f.label) ? ' fact--alert' : ''}`} style={list || /^(anomalia|contestazione ripetuta)/i.test(f.label) ? { flexBasis: '100%' } : undefined}>
                <dt className="fact__label">{factLabel(f.label)}</dt>
                <dd className="fact__value">
                  {list ? (
                    <ul className="decl__list">
                      {list.map((x) => (
                        <li key={x}>{plainLaw(readableDates(x))}</li>
                      ))}
                    </ul>
                  ) : (
                    narr && f.label === 'Segnale' ? plainSignal(f.value) : plainLaw(readableDates(f.value)) // i18n-ok: etichetta italiana del server
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      )}

      {isReview && task.evidenceId && <EvidenceReview evidenceId={task.evidenceId} />}

      {task.conditions.length > 0 && !(narr?.quietConditions && !closed) && !quietForWaiting && (
        <div className="conds">
          <h3 className="conds__title">{task.kind === 'decision' ? t('Cosa serve prima di approvare') : t('Cosa serve per completare il passo')}</h3>
          <ul className="conds__list">
            {task.conditions.map((c) => (
              <Condition key={c.key} c={c} systemId={task.systemId} />
            ))}
          </ul>
        </div>
      )}

      {task.controlId && task.systemId && !closed && (
        <div className="notice">
          {t('Questa attività si chiude da sola quando carichi il documento richiesto:')}{' '}
          <Link to={`/sistemi/${task.systemId}`}>{t('vai a «Obblighi e prove» di {name}', { name: task.systemName ? sn(task.systemId, task.systemName, task.systemShortName) : t('questo impiego') })}</Link>.
        </div>
      )}

      <div className="task-actions">
        {primaryHere && (decisionActions.length > 0 || canComplete || isReview) ? (
          <details className="task-more">
            <summary>{t('Altro')}</summary>
            {actionsBody}
          </details>
        ) : (
          actionsBody
        )}
        <div role="status" aria-live="polite" className="task-actions__announce" ref={announceRef}>
          {announce}
        </div>
      </div>

      {proposal && (
        <ProposalCard
          proposal={proposal}
          compact
          headingLevel={3}
          qualifier={t('non è una decisione')}
          extraAction={
            decisionActions.includes('approve_with_conditions') && !blockedReason('approve_with_conditions')
              ? {
                  label: t('Aggiungi come condizione'),
                  onClick: () => openDecision('approve_with_conditions', proposal.body || proposal.title, proposal.id),
                }
              : undefined
          }
        />
      )}

      {pending && (
        <RationaleDialog
          title={
            pending.kind === 'complete'
              ? catText?.complete?.label ?? t('Segna come completata')
              : pending.kind === 'review'
                ? pending.outcome === 'approved'
                  ? t('Approva il documento')
                  : t('Respingi il documento')
                : labelFor(pending.action)
          }
          description={
            <>
              {task.title}.{' '}
              {pending.kind === 'decision'
                ? helpFor(pending.action)
                : pending.kind === 'complete'
                  ? catText?.complete?.help ?? t('L’attività viene chiusa; se è l’attività principale del passo il percorso avanza.')
                  : t('Chi ha caricato una versione di questa prova non può revisionarla.')}
            </>
          }
          confirmLabel={
            pending.kind === 'complete'
              ? catText?.complete ? (task.category === 'oversight_alarm' ? catText.complete.label : t('Registra la presa visione')) : t('Completa e registra')
              : pending.kind === 'review'
                ? pending.outcome === 'approved' ? t('Approva e registra') : t('Respingi e registra')
                : t('{action} e registra', { action: labelFor(pending.action) })
          }
          danger={(pending.kind === 'decision' && pending.action === 'suspend') || (pending.kind === 'review' && pending.outcome === 'rejected')}
          pending={activeMutation.isPending}
          serverError={activeMutation.isError ? actionError(activeMutation.error, task, reqLabel) : undefined}
          validateExtra={
            pending.kind === 'decision' && pending.action === 'approve_with_conditions'
              ? () => (conditionsText.trim() ? null : t('Indica almeno una condizione.'))
              : pending.kind === 'decision' && pending.action === 'request_integration' && task.reasonCodes.length > 0
                ? () => (reasonCode ? null : t('Scegli il motivo del rinvio.'))
                : pending.kind === 'decision' && pending.action === 'approve' && task.outcomes.length > 0
                  ? () =>
                      !reviewOutcome
                        ? t('Scegli come proseguire.')
                        : reviewOutcome === 'resource' && !reviewDue
                          ? t('Indica la nuova scadenza.')
                          : reviewOutcome === 'reformulate' && (reviewTitle.trim().length < 5 || reviewCriterion.trim().length < 10)
                            ? t('Scrivi il nuovo titolo e il nuovo criterio di chiusura.')
                            : null
                  : undefined
          }
          summary={pending.kind === 'complete' && task.category === 'oversight_alarm' ? (r) => [
            { label: t('Progetto'), value: task.systemName ? sn(task.systemId, task.systemName, task.systemShortName) : t('Dato non disponibile') },
            { label: t('Periodo'), value: task.facts.find((f) => f.raw && /^\d{4}-\d{2}$/.test(f.raw))?.value ?? t('Dato non disponibile') },
            { label: t('Esito'), value: t('Allarme valutato: l’attività si chiude') },
            { label: t('Motivazione'), value: r },
            { label: t('Conseguenza'), value: catText?.complete?.help ?? '' },
          ] : undefined}
          onClose={() => {
            const back = fromPoint && pending.kind === 'complete' && task.decisionPointId;
            setPending(null);
            if (back) navigate(`/sorveglianza/punti/${task.decisionPointId}`);
          }}
          onSubmit={submit}
        >
          {pending.kind === 'decision' && pending.action === 'request_integration' && task.reasonCodes.length > 0 && (
            <fieldset className="field choice">
              <legend className="field__label" id={reasonFieldId}>
                {t('Perché la rimandi? (obbligatorio)')}
              </legend>
              <div className="choice__col">
                {task.reasonCodes.map((r) => (
                  <label key={r.code} className="check">
                    <input type="radio" name={reasonFieldId} value={r.code} checked={reasonCode === r.code} onChange={() => setReasonCode(r.code)} /> {r.label}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {pending.kind === 'decision' && pending.action === 'approve' && task.outcomes.length > 0 && (
            <>
              <fieldset className="field choice">
                <legend className="field__label">{t('Come prosegue l’azione? (obbligatorio)')}</legend>
                <div className="choice__col">
                  {task.outcomes.map((o) => (
                    <label key={o.code} className="check">
                      <input type="radio" name={reviewIds.o} value={o.code} checked={reviewOutcome === o.code} onChange={() => setReviewOutcome(o.code)} /> {o.label}
                    </label>
                  ))}
                </div>
              </fieldset>
              {reviewOutcome === 'resource' && (
                <div className="field">
                  <label htmlFor={reviewIds.d} className="field__label">{t('Nuova scadenza')}</label>
                  <input id={reviewIds.d} className="input" type="date" min={new Date().toISOString().slice(0, 10)} value={reviewDue} onChange={(e) => setReviewDue(e.target.value)} />
                </div>
              )}
              {reviewOutcome === 'reformulate' && (
                <>
                  <div className="field">
                    <label htmlFor={reviewIds.t} className="field__label">{t('Nuovo titolo')}</label>
                    <input id={reviewIds.t} className="input" value={reviewTitle} onChange={(e) => setReviewTitle(e.target.value)} />
                  </div>
                  <div className="field">
                    <label htmlFor={reviewIds.c} className="field__label">{t('Nuovo criterio di chiusura')}</label>
                    <textarea id={reviewIds.c} className="textarea" value={reviewCriterion} onChange={(e) => setReviewCriterion(e.target.value)} />
                  </div>
                </>
              )}
            </>
          )}
          {pending.kind === 'decision' && pending.action === 'approve_with_conditions' && (
            <div className="field">
              <label htmlFor={condFieldId} className="field__label">
                {t('Condizioni (una per riga, obbligatorie)')}
              </label>
              <span className="field__hint">
                {linkedProposal
                  ? t('Testo precompilato dalla proposta dell’assistente: modificalo prima di inviare.')
                  : waivableUnmet.length > 0
                    ? t('Precompilate con le condizioni rinviabili ancora aperte: modificale prima di inviare.')
                    : t('Scrivi i vincoli che accompagnano l’approvazione.')}
              </span>
              <textarea
                id={condFieldId}
                className="textarea"
                value={conditionsText}
                onChange={(e) => setConditionsText(e.target.value)}
              />
            </div>
          )}
        </RationaleDialog>
      )}
    </div>
  );
}
