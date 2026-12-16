import type { NarrativeTask, Story } from './taskStoryKit';
import { imperative, ownTitle, quoted, quotedInTitle, vendorOf } from './taskStoryKit';
import { t } from '../../i18n';
import { lowerFirst } from '../../lib/format';
import { plainTask } from '../system/NextStep';

/* ------------------------------------------------------------------------------------------------------------------
 * G2 · Le storie degli altri tipi di attività (oltre a quelle di taskText.ts), una voce per tipo.
 * Regole: il titolo è «{impiego}: {che cosa fai}» con il verbo all'imperativo (dal titolo del server, o scritto qui);
 * due righe di storia in parole comuni; «Cosa devi fare» solo dove il testo della tabella del dettaglio non basta;
 * un pulsante con un verbo preciso. Se manca un dato che il server non manda, la frase si scrive senza.
 * ---------------------------------------------------------------------------------------------------------------- */

/** Dove porta il pulsante principale per le attività che si portano avanti in una pagina propria (mai per le decisioni, che si prendono nel dettaglio). */
function objectHref(task: NarrativeTask): string | null {
  if (task.kind === 'decision') return null;
  if (task.vendorDisputeId) return task.vendorId ? `/fornitori/${task.vendorId}/contestazioni/${task.vendorDisputeId}` : `/fornitori/apri/contestazione/${task.vendorDisputeId}`;
  if (task.vendorAssessmentId) return task.vendorId ? `/fornitori/${task.vendorId}/verifiche/${task.vendorAssessmentId}` : `/fornitori/apri/verifica/${task.vendorAssessmentId}`;
  if (task.contractId) return task.vendorId ? `/fornitori/${task.vendorId}/rinnovo?contratto=${task.contractId}` : `/fornitori/apri/contratto/${task.contractId}`;
  if (task.vendorId) return `/fornitori/${task.vendorId}`;
  if (task.auditInvolvementId) return `/verifiche/coinvolgimenti?coinvolgimento=${task.auditInvolvementId}`;
  if (task.auditFindingId) return `/verifiche/rilievi/${task.auditFindingId}`;
  if (task.auditEngagementId) return `/verifiche/incarichi/${task.auditEngagementId}`;
  if (task.auditPlanId) return `/verifiche/piano/${task.auditPlanId}`;
  if (task.boardReportId) return `/board/report/${task.boardReportId}`;
  if (task.shadowCaseId) return `/shadow-ai/casi/${task.shadowCaseId}`;
  if (task.shadowNeedId) return '/shadow-ai';
  if (task.actionId) return `/azioni/${task.actionId}`;
  if (task.incidentId) return `/incidenti/${task.incidentId}`;
  return null;
}

/** Le attività di un'iniziativa si portano avanti dalla sua pagina (il server manda `initiativeId` quando l'attività la riguarda). */
function initiativeHref(task: NarrativeTask): string | null {
  const id = (task as { initiativeId?: string | null }).initiativeId;
  return id ? `/iniziative/${id}` : '/iniziative';
}

const seduta = (task: NarrativeTask) => /seduta del ([^:]+?)(?::|$)/i.exec(plainTask(task.title))?.[1] ?? null; // i18n-ok: riconosce la data nel titolo italiano del server

/** Le storie sono scritte «chi governa → chi lavora → chi controlla»: i presidi nello stesso ordine del menu. */
export const MORE_STORIES: Record<string, Story> = {
  /* ----------------------------- Il controllo fatto da una persona (oltre a taskText.ts) ----------------------------- */
  oversight_assessment: {
    mine: (c) => (c.point ? t('verifica che il controllo sulla decisione {point} funzioni davvero', { point: quoted(c.point) }) : t('verifica che il controllo fatto da una persona funzioni davvero')),
    theirs: () => t('verificare che il controllo fatto da una persona funzioni davvero'),
    why: () => t('Senza questa verifica il controllo non può essere approvato.'),
    story: () => t('Una persona dovrebbe ricontrollare una decisione presa dal sistema. Prima di approvare il controllo si verifica che chi controlla abbia competenza, potere di decidere, tempo e un modo di lasciare traccia.'),
    todo: () => t('Verificare le quattro cose (competenza, potere di decidere, tempo, traccia di quello che fa chi controlla), ognuna con un riscontro. Non puoi farlo se hai progettato il controllo o sei responsabile dell’impiego.'),
    verb: () => t('Verifica le quattro condizioni'),
    href: (task) => (task.decisionPointId ? `/sorveglianza/punti/${task.decisionPointId}` : null),
  },
  oversight_approval: {
    mine: (c) => (c.point ? t('decidi se approvare il controllo sulla decisione {point}', { point: quoted(c.point) }) : t('decidi se approvare il controllo fatto da una persona su questa decisione')),
    theirs: () => t('approvare il controllo fatto da una persona su una decisione presa dal sistema'),
    why: () => t('Finché nessuno approva, la decisione continua senza un controllo fatto da una persona che valga.'),
    serverWhyFirst: true,
    story: () => t('Il controllo è pronto: è stato descritto, progettato e verificato. Prima che valga lo approva una persona che non ci ha lavorato.'),
    todo: () => t('Leggere come è stato pensato il controllo e le quattro verifiche, poi scegliere qui sotto. In ogni caso spiega perché.'),
    verb: () => t('Decidi sul controllo'),
  },

  /* ------------------------------ Registro, modifiche, classificazione ------------------------------ */
  risk_acceptance: {
    mine: () => t('decidi se accettare il rischio che resta dopo la modifica'),
    why: () => t('Finché nessuno decide, l’impiego va avanti con una valutazione del rischio non più valida.'),
    serverWhyFirst: true,
    story: () => t('L’impiego è stato modificato in modo importante. Dopo i controlli un po’ di rischio resta: tocca a te dire se si può accettare.'),
    todo: () => t('Guardare che cosa manca qui sotto e scegliere se accettare questo rischio. In ogni caso spiega perché.'),
    verb: () => t('Decidi sul rischio'),
  },
  classification: {
    mine: () => t('conferma la classificazione dell’impiego'),
    why: () => t('Finché non è confermata, valgono gli obblighi più prudenti e il lavoro resta provvisorio.'),
    serverWhyFirst: true,
    story: () => t('La legge europea sull’AI (AI Act) mette ogni impiego in una categoria di rischio, e da quella dipendono gli obblighi. La categoria proposta aspetta la tua conferma.'),
    todo: () => t('Leggere la classificazione proposta e confermarla, oppure chiedere un chiarimento. In ogni caso spiega perché.'),
    verb: () => t('Decidi sulla classificazione'),
  },
  fria_approval: {
    mine: () => t('decidi se approvare la valutazione sui diritti delle persone'),
    why: () => t('Finché non è approvata, la valutazione (FRIA) resta una bozza e l’impiego non può contarla.'),
    serverWhyFirst: true,
    story: () => t('Per questo impiego è stata scritta una valutazione dell’effetto sui diritti delle persone (FRIA). Va letta e approvata da chi non l’ha scritta.'),
    todo: () => t('Leggere la valutazione e approvarla, oppure chiedere che venga completata. In ogni caso spiega perché.'),
    verb: () => t('Decidi sulla valutazione'),
  },
  rca: {
    mine: () => t('convalida l’analisi delle cause dell’incidente'),
    why: () => t('Finché nessuno la convalida, le azioni correttive non possono partire e l’incidente resta aperto.'),
    serverWhyFirst: true,
    story: () => t('Dopo un incidente qualcuno ha scritto perché è successo e perché non ce ne siamo accorti prima. Una persona diversa deve controllare che l’analisi regga.'),
    todo: () => t('Leggere l’analisi e convalidarla, oppure rimandarla a chi l’ha scritta dicendo che cosa manca (serve sempre un motivo).'),
    verb: () => t('Controlla l’analisi'),
  },
  evidence: {
    mine: ownTitleOf,
    why: () => t('Finché il passo non è chiuso, il percorso per mettere in uso l’impiego resta fermo.'),
    story: () => t('È uno dei passi del percorso per mettere in uso l’impiego: ogni obbligo in vigore deve avere una prova verificata.'),
    verb: () => t('Completa questo passo'),
  },
  qualification: {
    mine: ownTitleOf,
    why: () => t('Una qualificazione scaduta non vale più per il ruolo che copre.'),
    story: () => t('Una persona ha un ruolo delicato e la sua qualificazione sta per scadere: va rinnovata con una nuova verifica.'),
    verb: () => t('Rinnova la qualificazione'),
    href: () => '/persone',
  },
  evidence_review: {
    mine: (c) => {
      const name = quotedInTitle(c.task);
      return name ? t('controlla il documento {name}', { name: quoted(name) }) : t('controlla il documento caricato');
    },
    why: () => t('Finché nessuno lo controlla, il documento non vale come prova.'),
    story: () => t('Qualcuno ha caricato un documento che dimostra che un controllo è a posto. Prima che valga, lo guarda una persona diversa da chi l’ha caricato.'),
    todo: () => t('Aprire il documento e dire se va bene o no. Se lo respingi, scrivi che cosa non va.'),
    verb: () => t('Controlla il documento'),
  },
  documents: {
    mine: ownTitleOf,
    why: () => t('Finché manca il documento, il controllo resta senza prova.'),
    story: () => t('Per dimostrare che un controllo è a posto serve un documento (per esempio la DPIA, cioè la valutazione d’impatto sulla protezione dei dati). Quando lo carichi, l’attività si chiude da sola.'),
    verb: () => t('Carica il documento'),
    href: (task) => (task.systemId ? `/sistemi/${task.systemId}` : null),
  },

  /* ---------------------------------------------- Wizard ---------------------------------------------- */
  wizard_return: {
    mine: () => t('correggi una risposta data al Wizard'),
    why: () => t('Finché la risposta non è corretta, chi esamina non può decidere la classificazione.'),
    story: () => t('Chi ha esaminato il tuo racconto ha rimandato una risposta: va ricontrollata o corretta prima di poter decidere.'),
    todo: () => t('Riaprire il Wizard, rileggere la risposta indicata, correggerla se serve e rimandare il racconto.'),
    verb: () => t('Riapri il Wizard e rispondi'),
    href: () => null,
  },
  wizard_prohibited: {
    mine: (c) => {
      const name = quotedInTitle(c.task);
      return name ? t('decidi su un possibile uso vietato: {name}', { name: quoted(name) }) : t('decidi su un possibile uso vietato dalla legge');
    },
    why: () => t('Finché nessuno decide, il progetto resta fermo.'),
    serverWhyFirst: true,
    story: () => t('Il Wizard ha trovato che questo progetto potrebbe essere uno degli usi dell’AI che la legge europea vieta. Per questo si è fermato.'),
    todo: () => t('Leggere il racconto del progetto e decidere se è davvero un uso vietato (e quindi non parte) o se può proseguire. In ogni caso spiega perché.'),
    verb: () => t('Esamina il possibile uso vietato'),
    href: () => null,
  },
  wizard_prohibited_notice: {
    mine: () => t('prendi visione di un progetto fermato'),
    why: () => t('Serve solo che tu lo sappia: la decisione spetta ad altri.'),
    story: () => t('Un progetto raccontato al Wizard è stato fermato perché potrebbe essere un uso vietato dalla legge europea.'),
    verb: () => t('Vedi il progetto fermato'),
    href: () => null,
  },

  /* ------------------------------ Presidi, dichiarazioni, sperimentazioni ------------------------------ */
  module_change: {
    mine: ownTitleOf,
    why: () => t('Finché nessuno decide, l’area di regole resta com’è.'),
    serverWhyFirst: true,
    story: () => t('Qualcuno ha chiesto di accendere o spegnere un’area di regole della piattaforma (un presidio). Le modifiche importanti le conferma una seconda persona.'),
    todo: () => t('Leggere che cosa viene chiesto e confermarlo o respingerlo qui sotto. In ogni caso spiega perché.'),
    verb: () => t('Decidi sul presidio'),
  },
  profile_declaration: {
    mine: ownTitleOf,
    why: () => t('Finché nessuno decide, il dato dichiarato non vale e restano gli obblighi più prudenti.'),
    serverWhyFirst: true,
    story: () => t('Qualcuno ha dichiarato un dato dell’impiego che toglie o rinvia degli obblighi (o cambia il ruolo o il responsabile). Vale solo se lo conferma un’altra persona.'),
    todo: () => t('Leggere la dichiarazione qui sotto e confermarla o respingerla. In ogni caso spiega perché.'),
    verb: () => t('Conferma o respingi la dichiarazione'),
  },
  pilot_review: {
    mine: () => t('prendi visione della nuova sperimentazione'),
    why: () => t('Una sperimentazione dura al massimo 180 giorni: serve che qualcuno ne sia a conoscenza fin dall’inizio.'),
    story: () => t('È partita una sperimentazione, cioè una prova di un uso dell’AI con una data di fine. Non blocca niente: serve solo che tu la guardi.'),
    todo: () => t('Guardare i dati della sperimentazione e le altre recenti, poi segnare di averne preso visione. Se vuoi, scrivi una nota.'),
    verb: () => t('Prendi visione della sperimentazione'),
  },
  pilot_expired: {
    mine: () => t('decidi che cosa fare della sperimentazione scaduta'),
    why: () => t('Finché nessuno decide, l’impiego resta sospeso.'),
    serverWhyFirst: true,
    story: () => t('La sperimentazione è finita e l’impiego è stato sospeso. O diventa un impiego vero, con il suo percorso, oppure si ritira.'),
    todo: () => t('Scegliere qui sotto: avviare il percorso per metterlo in uso stabile, oppure ritirare l’impiego. In ogni caso spiega perché.'),
    verb: () => t('Decidi sulla sperimentazione'),
  },

  /* ------------------------------------------ Persone e competenze ------------------------------------------ */
  person_link_confirmation: {
    mine: () => t('rispondi se la persona collegata a te sei tu'),
    why: () => t('Finché non rispondi, il collegamento non è sicuro.'),
    story: () => t('L’ufficio del personale ha collegato a te una persona dell’elenco delle persone e competenze. Solo tu puoi dire se è davvero così.'),
    verb: () => t('Rispondi: sono io o no'),
  },
  person_link_second_approval: {
    mine: () => t('conferma il collegamento di una persona a un utente'),
    story: () => t('L’ufficio del personale propone di collegare una persona a un utente con un nome diverso, e ce n’è un altro dal nome simile. Serve una seconda approvazione.'),
    verb: () => t('Decidi sul collegamento'),
  },
  person_contest_resolution: {
    mine: () => t('decidi se il ruolo è ancora occupato da una persona'),
    story: () => t('Un utente ha detto «non sono io» ed è stato staccato dalla persona collegata. Ora si decide se quel ruolo è ancora occupato da qualcuno.'),
    verb: () => t('Decidi sul ruolo'),
  },
  person_closure: {
    mine: () => t('decidi se chiudere una persona inserita con l’identità sbagliata'),
    story: () => t('L’ufficio del personale ha scoperto che l’identità di una persona è sbagliata e chiede di chiuderla. Ha qualificazioni valide, quindi decide una seconda persona.'),
    verb: () => t('Decidi sulla chiusura'),
  },
  person_reinsert: {
    mine: () => t('inserisci di nuovo la persona con l’identità corretta'),
    story: () => t('Una persona è stata chiusa perché l’identità era sbagliata. Va inserita di nuovo in «Persone e competenze» con quella giusta.'),
    verb: () => t('Inserisci la persona'),
    href: () => '/persone',
  },
  qualification_grant: {
    mine: ownTitleOf,
    story: () => t('Una persona ha superato una verifica per un ruolo delicato. Prima che la qualificazione valga, la concede chi non ha registrato la verifica.'),
    verb: () => t('Decidi sulla qualificazione'),
  },
  qualification_independence_review: {
    mine: () => t('riesamina una qualificazione che non conta più'),
    story: () => t('Tra chi ha verificato, registrato, confermato o concesso risulta esserci la persona stessa: la qualificazione non conta più.'),
    verb: () => t('Riesamina la qualificazione'),
    href: () => '/persone',
  },
  qualifier_confirmation: {
    mine: () => t('conferma la persona designata come DPO'),
    story: () => t('Il CAIO propone una persona come DPO (il responsabile della protezione dei dati). La nomina vale solo se la conferma una seconda persona.'),
    verb: () => t('Decidi sulla designazione'),
  },
  assessment_confirmation: {
    mine: () => t('conferma di aver condotto tu una verifica'),
    story: () => t('Qualcuno ha registrato una verifica indicando te come chi l’ha condotta. Conferma solo se l’hai fatta davvero.'),
    verb: () => t('Conferma la verifica'),
  },
  assessment_witness_confirmation: {
    mine: () => t('conferma come testimone che una verifica è stata fatta'),
    story: () => t('Una verifica è stata registrata dalla stessa persona che l’ha condotta, e chi è stato verificato non usa la piattaforma. Serve un testimone.'),
    verb: () => t('Conferma la verifica'),
  },
  replacement_confirmation: {
    mine: ownTitleOf,
    verb: () => t('Conferma la sostituzione'),
  },

  /* ------------------------------------------------- Incidenti ------------------------------------------------- */
  incident_containment: {
    mine: () => t('limita il danno con una misura proporzionata'),
    theirs: () => t('limitare il danno con una misura proporzionata'),
    why: () => t('Finché non c’è una misura, il danno può continuare.'),
    story: () => t('Un incidente è stato classificato. Ora va deciso che cosa fare subito per non peggiorare le cose: dalla misura più leggera alla più forte.'),
    verb: () => t('Scegli la misura'),
    href: objectHref,
  },
  containment_confirmation: {
    mine: () => t('conferma che il danno è sotto controllo'),
    why: () => t('Finché nessuno lo conferma, l’incidente non può passare al passo dopo.'),
    story: () => t('È stata presa una misura per limitare il danno di un incidente. Una persona diversa da chi l’ha decisa deve dire se basta.'),
    verb: () => t('Decidi sulla misura'),
  },
  containment_ratification: {
    mine: ownTitleOf,
    why: () => t('Finché non è ratificata, la misura urgente vale solo in via provvisoria.'),
    serverWhyFirst: true,
    story: () => t('Per un incidente è stata presa una misura urgente senza aspettare il CAIO. Entro 24 ore il CAIO deve dire se la conferma.'),
    verb: () => t('Decidi sulla misura urgente'),
  },
  incident_obligations: {
    mine: () => t('controlla le comunicazioni dovute per l’incidente'),
    theirs: () => t('controllare le comunicazioni dovute per l’incidente'),
    why: () => t('Una comunicazione dovuta e non fatta in tempo può costare cara all’azienda.'),
    story: () => t('Un incidente può obbligare ad avvisare qualcuno (per esempio un’autorità) entro un termine. Va controllato chi, a chi e quando.'),
    verb: () => t('Controlla le comunicazioni'),
    href: objectHref,
  },
  obligation_exclusion: {
    mine: ownTitleOf,
    story: () => t('Qualcuno propone che una comunicazione prevista per un incidente non sia dovuta. Deve approvarlo una persona diversa da chi lo propone.'),
    verb: () => t('Decidi sulla comunicazione'),
  },
  rca_write: {
    mine: (c) => (/^(Rivedere|Rivedi)/i.test(plainTask(c.task.title)) ? imperative(c.task.title) : t('scrivi perché è successo l’incidente e perché non ce ne siamo accorti prima')),
    theirs: () => t('scrivere perché è successo l’incidente e perché non ce ne siamo accorti prima'),
    why: () => t('Senza l’analisi non si capisce come evitare che succeda di nuovo.'),
    story: () => t('L’incidente è sotto controllo. Ora va scritto perché è successo e perché non ce ne siamo accorti prima: poi la controlla un’altra persona.'),
    verb: () => t('Scrivi l’analisi'),
    href: objectHref,
  },
  incident_actions: {
    mine: () => t('fai eseguire le azioni che evitano che l’incidente si ripeta'),
    theirs: () => t('far eseguire le azioni che evitano che l’incidente si ripeta'),
    why: () => t('Finché le azioni non sono fatte, lo stesso incidente può ripetersi.'),
    story: () => t('L’analisi delle cause ha indicato che cosa correggere. Ogni correzione è un’azione con una persona responsabile e una scadenza.'),
    verb: () => t('Segui le azioni'),
    href: objectHref,
  },
  incident_closure: {
    mine: () => t('verifica che le azioni abbiano funzionato e chiudi l’incidente'),
    why: () => t('Finché nessuno chiude, l’incidente resta aperto.'),
    serverWhyFirst: true,
    story: () => t('Le azioni correttive sono state eseguite. Resta da controllare che abbiano davvero funzionato, poi l’incidente si chiude.'),
    verb: () => t('Decidi sulla chiusura'),
  },
  incident_closure_overdue: {
    mine: ownTitleOf,
    story: () => t('Il termine per chiudere l’incidente è passato: va deciso come andare avanti.'),
    verb: () => t('Decidi come andare avanti'),
  },
  incident_not_incident: {
    mine: () => t('conferma che non è un incidente'),
    why: () => t('Finché nessuno decide, il percorso dell’incidente resta fermo.'),
    serverWhyFirst: true,
    story: () => t('Qualcuno ha segnalato un incidente e chi l’ha guardato propone che in realtà non lo sia. Deve confermarlo una persona diversa.'),
    todo: () => t('Leggere perché si propone di chiuderlo e scegliere qui sotto: confermare che non è un incidente, oppure farlo proseguire.'),
    verb: () => t('Decidi se è un incidente'),
  },
  severity_downgrade: {
    mine: () => t('decidi se abbassare la gravità dell’incidente'),
    why: () => t('Finché nessuno decide, resta la gravità più alta e con essa i termini più stretti.'),
    serverWhyFirst: true,
    story: () => t('Qualcuno chiede di abbassare la gravità di un incidente. Abbassarla allunga i termini, quindi deve autorizzarlo una persona diversa.'),
    verb: () => t('Decidi sulla gravità'),
  },
  incident_policy: {
    mine: () => t('approva le nuove regole per gli incidenti'),
    story: () => t('Qualcuno propone di cambiare le regole sugli incidenti (termini, livelli, chi decide). Le approva una persona diversa da chi le propone.'),
    verb: () => t('Decidi sulle regole'),
  },

  /* --------------------------------------------------- Azioni --------------------------------------------------- */
  action_verification: {
    mine: () => t('verifica che un’azione abbia funzionato'),
    theirs: () => t('verificare che un’azione abbia funzionato'),
    why: () => t('Finché nessuno verifica, non si sa se il problema è davvero risolto.'),
    story: () => t('Un’azione è stata eseguita. Una persona diversa da chi l’ha fatta deve controllare la prova e dire se ha funzionato.'),
    verb: () => t('Verifica l’azione'),
    href: objectHref,
  },
  action_review: {
    mine: ownTitleOf,
    why: () => t('Finché nessuno decide, l’azione resta in riesame (ma si può comunque eseguire).'),
    serverWhyFirst: true,
    story: () => t('Per questa azione è stato chiesto un terzo rinvio. Invece di concederlo, il CAIO decide se riscriverla, darle più risorse o ritirarla.'),
    verb: () => t('Decidi sull’azione'),
  },
  action_postponement: {
    mine: ownTitleOf,
    why: () => t('Finché nessuno decide, vale la scadenza di prima.'),
    serverWhyFirst: true,
    story: () => t('Chi deve eseguire un’azione chiede più tempo. Lo concede o lo nega una persona diversa da chi la esegue.'),
    verb: () => t('Decidi sul rinvio'),
  },

  /* -------------------------------------------------- Fornitori -------------------------------------------------- */
  vendor_new_use: {
    mine: (c) => {
      const v = vendorOf(c.task);
      return v ? t('verifica se {vendor} va bene per questo impiego', { vendor: v }) : t('verifica se il fornitore va bene per questo impiego');
    },
    why: () => t('Finché non è verificato, l’impiego usa un fornitore senza una verifica valida per questo uso.'),
    story: (c) => {
      const v = vendorOf(c.task);
      return v
        ? t('Questo impiego usa {vendor}, ma non risulta una verifica del fornitore fatta per questo uso. Prima va avviata.', { vendor: v })
        : t('Questo impiego usa un fornitore, ma non risulta una verifica fatta per questo uso. Prima va avviata.');
    },
    verb: () => t('Avvia la verifica'),
    href: objectHref,
  },
  vendor_assessment: {
    mine: ownTitleOf,
    why: () => t('Senza le risposte non si può decidere se il fornitore è adatto.'),
    story: () => t('Per decidere se un fornitore è adatto a un impiego servono le sue risposte e i suoi documenti. Li raccogli tu, poi la decisione la prende un’altra persona.'),
    verb: () => t('Raccogli le risposte'),
    href: objectHref,
  },
  opinion: {
    mine: ownTitleOf,
    why: () => t('Chi decide ha bisogno del tuo parere prima di scegliere.'),
    story: () => t('Per decidere su un fornitore serve il parere di chi si occupa di sicurezza (e, se ci sono dati personali, del DPO). Il tuo parere è una delle basi della decisione.'),
    verb: () => t('Scrivi il parere'),
    href: objectHref,
  },
  vendor_assessment_decision: {
    mine: (c) => {
      const v = vendorOf(c.task);
      return v ? t('decidi se {vendor} è adatto per questo impiego', { vendor: v }) : t('decidi se il fornitore è adatto per questo impiego');
    },
    why: () => t('Finché nessuno decide, l’impiego usa una soluzione non verificata.'),
    serverWhyFirst: true,
    story: () => t('La verifica del fornitore è pronta, con le risposte e i pareri. Manca la decisione di una persona che non l’ha istruita né è responsabile dell’impiego.'),
    todo: () => t('Leggere risposte e pareri qui sotto e scegliere se il fornitore va bene, a condizioni, solo per alcuni usi o per niente. In ogni caso spiega perché.'),
    verb: () => t('Decidi sul fornitore'),
  },
  vendor_dispute: {
    mine: (c) => {
      const title = plainTask(c.task.title);
      return /^Decidere penale/i.test(title) ? t('decidi su penale e piano di rientro') : ownTitle(c);
    },
    why: () => t('Oltre il termine il diritto di contestare rischia di perdersi.'),
    serverWhyFirst: true,
    story: (c) => {
      const title = plainTask(c.task.title);
      if (/^Registrare la risposta/i.test(title)) return t('Il fornitore ha ricevuto la contestazione. Ora va scritta qui la sua risposta, per decidere come andare avanti.');
      if (/^Decidere penale/i.test(title)) return t('Il fornitore ha risposto alla contestazione. Ora si decide se applicare la penale e come rimediare.');
      return t('Un livello di servizio promesso dal fornitore non è stato rispettato. Per far valere il contratto la contestazione va mandata entro il termine.');
    },
    verb: (c) => {
      const title = plainTask(c.task.title);
      if (/^Inviare/i.test(title)) return t('Invia la contestazione');
      if (/^Registrare la risposta/i.test(title)) return t('Registra la risposta');
      if (/^Decidere penale/i.test(title)) return t('Decidi su penale e rientro');
      return t('Apri la contestazione');
    },
    href: objectHref,
  },
  vendor_dispute_outcome: {
    mine: () => t('decidi come chiudere la contestazione al fornitore'),
    story: () => t('Il fornitore ha fatto quanto concordato per rientrare. Si decide se chiudere la contestazione, chiedere altri rimedi, limitare l’uso o avviare l’uscita.'),
    verb: () => t('Decidi sulla contestazione'),
  },
  penalty_waiver: {
    mine: () => t('decidi se rinunciare alla penale'),
    why: () => t('Finché nessuno decide, la contestazione non può andare avanti.'),
    serverWhyFirst: true,
    story: () => t('Chi gestisce il rapporto col fornitore propone di non applicare la penale prevista dal contratto. Deve approvarlo una persona diversa.'),
    verb: () => t('Decidi sulla penale'),
  },
  plan_escalation: {
    mine: () => t('decidi se proseguire il rientro o avviare l’uscita dal fornitore'),
    why: () => t('Finché nessuno decide, il fornitore resta in un rientro che non sta funzionando.'),
    serverWhyFirst: true,
    story: () => t('Le proroghe al piano di rientro del fornitore sono finite e le azioni non sono ancora a posto. Si decide se dargli altro tempo o iniziare a uscire dal contratto.'),
    verb: () => t('Decidi come proseguire'),
  },
  vendor_renewal: {
    mine: (c) => {
      const title = plainTask(c.task.title);
      if (/^Avviare la preparazione/i.test(title)) {
        const v = vendorOf(c.task);
        return v ? t('avvia la preparazione del rinnovo con {vendor}', { vendor: v }) : t('avvia la preparazione del rinnovo del contratto');
      }
      return ownTitle(c);
    },
    why: () => t('Senza preparazione si arriva al rinnovo senza lo storico dei livelli di servizio né alternative.'),
    serverWhyFirst: true,
    story: (c) => {
      const title = plainTask(c.task.title);
      if (/^Preparare il fascicolo/i.test(title)) return t('Il contratto con il fornitore sta per scadere. Si raccoglie in un fascicolo lo storico dei livelli di servizio, le nostre misure e le alternative.');
      if (/^Avviare/i.test(title)) return t('Il contratto con il fornitore si avvicina al rinnovo. Va avviata la preparazione, così chi deve decidere arriva con lo storico e le alternative.');
      return t('Il contratto con il fornitore sta per essere rinnovato. Si decide se rinnovarlo, a quali condizioni o se uscire.');
    },
    verb: (c) => {
      const title = plainTask(c.task.title);
      if (/^Preparare il fascicolo/i.test(title)) return t('Prepara il fascicolo');
      if (/^Avviare/i.test(title)) return t('Avvia la preparazione');
      return t('Decidi sul rinnovo');
    },
    href: objectHref,
  },

  /* ------------------------------------------- Verifiche indipendenti ------------------------------------------- */
  audit_plan: {
    mine: (c) => (/piano delle verifiche|proposta del piano/i.test(c.task.title) ? ownTitle(c) : t('prepara il piano annuale delle verifiche')),
    story: () => t('Ogni anno si decide quali impieghi far controllare da una verifica indipendente, e in che trimestre. Il piano proposto va completato e mandato al vertice.'),
    verb: () => t('Prepara il piano'),
    href: objectHref,
  },
  audit_plan_approval: {
    mine: ownTitleOf,
    why: () => t('Finché non è approvato, le verifiche dell’anno non partono.'),
    serverWhyFirst: true,
    story: () => t('Chi ha preparato il piano annuale delle verifiche lo propone. Va approvato da una persona diversa, guardando anche quanti impieghi restano scoperti.'),
    verb: () => t('Decidi sul piano'),
  },
  audit_step_independence: {
    mine: () => t('conferma l’indipendenza di chi verifica'),
    story: () => t('Prima di cominciare, chi verifica deve dichiarare di non avere legami con l’impiego e di poter accedere ai dati.'),
    verb: () => t('Conferma l’indipendenza'),
    href: objectHref,
  },
  audit_step_criteria: {
    mine: () => t('dichiara i criteri e scegli il campione da controllare'),
    story: () => t('La verifica dice prima su che cosa giudicherà (i criteri) e che cosa guarderà (il campione). I criteri vanno comunicati al responsabile dell’impiego.'),
    verb: () => t('Dichiara i criteri'),
    href: objectHref,
  },
  audit_step_fieldwork: {
    mine: () => t('raccogli le prove ed esamina il campione'),
    story: () => t('È il lavoro vero della verifica: per ogni criterio si guardano i casi del campione e si scrive l’esito, con la prova.'),
    verb: () => t('Raccogli le prove'),
    href: objectHref,
  },
  audit_step_reporting: {
    mine: () => t('scrivi i rilievi ed emetti il rapporto'),
    story: () => t('Finito il lavoro sul campo, ogni problema trovato diventa un rilievo e tutto va nel rapporto della verifica.'),
    verb: () => t('Scrivi i rilievi'),
    href: objectHref,
  },
  audit_step_follow_up: {
    mine: () => t('segui le decisioni sui rilievi e chiudi la verifica'),
    theirs: () => t('seguire le decisioni sui rilievi'),
    story: () => t('Per ogni rilievo il responsabile deve decidere che cosa fare. Quando tutti hanno una decisione, la verifica si chiude.'),
    verb: () => t('Segui i rilievi'),
    href: objectHref,
  },
  audit_team_invitation: {
    mine: () => t('accetta o rifiuta di far parte della squadra di una verifica'),
    story: () => t('Sei stato proposto per una verifica indipendente. Se non puoi (o hai legami con l’impiego), rifiuta.'),
    verb: () => t('Rispondi all’invito'),
    href: objectHref,
  },
  audit_evidence_request: {
    mine: ownTitleOf,
    why: () => t('Senza le prove la verifica non può concludere.'),
    story: () => t('Chi conduce la verifica ha chiesto dei documenti per poter giudicare. Caricali nella pagina della verifica.'),
    verb: () => t('Carica le prove'),
    href: objectHref,
  },
  audit_finding_decision: {
    mine: (c) => {
      const f = /:\s*(.+)$/.exec(plainTask(c.task.title))?.[1];
      return f ? t('decidi sul rilievo: {finding}', { finding: lowerFirst(f) }) : t('decidi sul rilievo di una verifica');
    },
    why: () => t('Finché non decidi, il rilievo resta senza risposta e la verifica non si chiude.'),
    story: () => t('Una verifica indipendente ha trovato un problema. Tocca al responsabile dire che cosa fa: un’azione per correggerlo, accettare il rischio o spiegare che non è pertinente.'),
    verb: () => t('Decidi sul rilievo'),
    href: objectHref,
  },
  audit_pertinence_review: {
    mine: ownTitleOf,
    story: () => t('Il responsabile dice che un rilievo non è pertinente. Una persona della verifica deve dire se ha ragione.'),
    verb: () => t('Valuta la pertinenza'),
    href: objectHref,
  },
  audit_independence_assessment: {
    mine: ownTitleOf,
    story: () => t('Chi dovrebbe verificare ha dichiarato dei legami con l’impiego, oppure risulta coinvolto. Si decide se può restare nella verifica.'),
    verb: () => t('Valuta i legami'),
    href: objectHref,
  },
  audit_involvement_confirmation: {
    mine: () => t('conferma o rifiuta un coinvolgimento con un impiego'),
    story: () => t('Qualcuno ha registrato che hai avuto a che fare con un impiego (l’hai progettato, gestito o altro). Conferma solo se è vero: serve a tenerti fuori dalle sue verifiche.'),
    verb: () => t('Rispondi sul coinvolgimento'),
    href: objectHref,
  },
  audit_risk_acceptance: {
    mine: ownTitleOf,
    why: () => t('Finché nessuno decide, il rilievo resta aperto.'),
    serverWhyFirst: true,
    story: () => t('Per un rilievo si propone di non correggere il problema e di accettarne il rischio. Lo decide una persona diversa da chi lo propone.'),
    verb: () => t('Decidi se accettare il rischio'),
  },
  audit_recurrence_escalation: {
    mine: ownTitleOf,
    why: () => t('Un problema che torna dopo essere stato corretto vuol dire che le azioni non bastano.'),
    serverWhyFirst: true,
    story: () => t('Lo stesso rilievo si è ripresentato più volte nonostante le azioni. Il vertice decide come intervenire.'),
    verb: () => t('Decidi come intervenire'),
  },
  audit_engagement_suspended: {
    mine: () => t('trova chi conduce la verifica sospesa'),
    why: () => t('Finché manca chi la conduce, la verifica resta ferma.'),
    story: () => t('Una verifica indipendente si è fermata perché non c’è più nessuno che la conduca.'),
    verb: () => t('Indica chi la conduce'),
    href: objectHref,
  },

  /* --------------------------------------------- Relazione al vertice --------------------------------------------- */
  board_report: {
    mine: (c) => (seduta(c.task) && /^Completare/i.test(plainTask(c.task.title)) ? t('completa la relazione per la seduta del {date}', { date: seduta(c.task) as string }) : ownTitle(c)),
    why: () => t('Senza relazione il vertice arriva alla seduta senza sapere come va l’AI e che cosa deve decidere.'),
    story: () => t('Prima di ogni seduta si prepara una relazione per il vertice: come va l’AI nell’azienda e quali decisioni gli servono.'),
    verb: () => t('Completa la relazione'),
    href: objectHref,
  },
  board_report_review: {
    mine: (c) => (seduta(c.task) ? t('rivedi la relazione per la seduta del {date}', { date: seduta(c.task) as string }) : t('rivedi la bozza della relazione al vertice')),
    theirs: (c) => (seduta(c.task) ? t('rivedere la relazione per la seduta del {date}', { date: seduta(c.task) as string }) : t('rivedere la bozza della relazione al vertice')),
    why: () => t('Una seconda lettura evita che il vertice riceva errori o omissioni.'),
    story: () => t('La relazione per il vertice è in bozza. Prima che parta, la rilegge una seconda persona: può correggerla o rimandarla a chi l’ha scritta.'),
    verb: () => t('Rivedi la bozza'),
    href: objectHref,
  },
  board_meeting: {
    mine: ownTitleOf,
    story: () => t('Il vertice si è riunito e ha preso delle decisioni. Vanno registrate qui, così diventano azioni con una persona responsabile.'),
    verb: () => t('Registra le decisioni'),
    href: objectHref,
  },

  /* ------------------------------------------- Usi non autorizzati ------------------------------------------- */
  shadow_ai_need_request: {
    mine: () => t('rispondi a chi racconta un bisogno'),
    story: () => t('Una persona ha raccontato un bisogno che oggi risolve con uno strumento AI non autorizzato. Non serve punire: serve darle una strada giusta.'),
    verb: () => t('Rispondi al bisogno'),
    href: objectHref,
  },
  shadow_ai_source: {
    mine: () => t('verifica che la rilevazione tecnica sia legittima'),
    why: () => t('Finché la rilevazione non è verificata, il caso resta fermo.'),
    story: () => t('Uno strumento AI non autorizzato è stato scoperto con strumenti tecnici. Prima di usare la rilevazione, due persone diverse (una delle risorse umane e il DPO) verificano che fosse lecita.'),
    verb: () => t('Verifica la rilevazione'),
    href: objectHref,
  },
  shadow_ai_need: {
    mine: () => t('descrivi di che cosa c’è bisogno'),
    why: () => t('Serve a trovare un’alternativa autorizzata, non a sanzionare.'),
    story: () => t('Nel tuo ufficio si usa uno strumento AI senza autorizzazione. Per trovare un’alternativa serve capire a che cosa serve davvero.'),
    verb: () => t('Descrivi il bisogno'),
    href: objectHref,
  },
  shadow_ai_population: {
    mine: ownTitleOf,
    story: () => t('Per dire quante persone usano uno strumento non autorizzato si guarda l’elenco della popolazione interessata.'),
    verb: () => t('Controlla l’elenco'),
    href: objectHref,
  },

  /* ---------------------------- Percorso dell'impiego: valutazione, modifiche, messa in uso ---------------------------- */
  risk_assessment: {
    mine: ownTitleOf,
    theirs: () => t('valutare il rischio dell’impiego'),
    why: () => t('Finché manca la valutazione, il percorso per mettere in uso l’impiego resta fermo.'),
    story: () => t('Prima di mettere in uso un impiego dell’AI (o dopo una modifica importante) qualcuno valuta quali rischi comporta e firma la valutazione.'),
    verb: () => t('Valuta il rischio'),
    href: (task) => (task.systemId ? `/sistemi/${task.systemId}` : null),
  },
  change: {
    mine: ownTitleOf,
    why: () => t('Finché il passo non è chiuso, non si sa se la modifica è importante e il percorso resta fermo.'),
    story: () => t('L’impiego è stato modificato. Per capire se la modifica conta, si registra che cosa è cambiato e si controlla che effetto ha.'),
    verb: () => t('Completa questo passo'),
    href: (task) => (task.systemId ? `/sistemi/${task.systemId}` : null),
  },
  test: {
    mine: ownTitleOf,
    why: () => t('Finché mancano i test, non si sa se l’impiego funziona ancora come deve dopo la modifica.'),
    story: () => t('Dopo una modifica importante si prova che l’impiego funzioni ancora come deve e si carica il rapporto dei test.'),
    verb: () => t('Carica il rapporto dei test'),
    href: (task) => (task.systemId ? `/sistemi/${task.systemId}` : null),
  },
  onboarding_approval: {
    mine: () => t('decidi se approvare la messa in uso dell’impiego'),
    theirs: () => t('approvare la messa in uso dell’impiego'),
    why: () => t('Finché nessuno decide, l’impiego non può essere messo in uso.'),
    serverWhyFirst: true,
    story: () => t('Tutti i passi del percorso sono stati fatti. Prima che l’impiego parta lo approva una persona diversa da chi ha valutato il rischio.'),
    todo: () => t('Guardare che cosa è stato fatto e che cosa manca, poi scegliere qui sotto. In ogni caso spiega perché.'),
    verb: () => t('Decidi sulla messa in uso'),
  },
  activation: {
    mine: () => t('metti in uso l’impiego'),
    theirs: () => t('mettere in uso l’impiego'),
    why: () => t('Finché nessuno lo attiva, l’impiego approvato resta fermo.'),
    story: () => t('L’impiego è stato approvato. Resta l’ultimo passo: attivarlo, cioè segnare che da oggi è in uso.'),
    verb: () => t('Metti in uso l’impiego'),
    href: (task) => (task.systemId ? `/sistemi/${task.systemId}` : null),
  },
  decision_condition: {
    mine: (c) => {
      const what = /:\s*(.+)$/.exec(plainTask(c.task.summaryTitle ?? c.task.title))?.[1];
      return what ? t('soddisfa la condizione posta all’approvazione: {what}', { what: lowerFirst(what) }) : t('soddisfa la condizione posta all’approvazione');
    },
    theirs: () => t('soddisfare la condizione posta all’approvazione'),
    why: () => t('Finché la condizione non è soddisfatta, l’approvazione resta a metà.'),
    story: () => t('L’impiego è stato approvato a una condizione: va fatta ancora una cosa, entro la data indicata.'),
    verb: () => t('Soddisfa la condizione'),
    href: (task) => (task.systemId ? `/sistemi/${task.systemId}` : null),
  },

  /* ------------------------------------------ Persone: politica formativa ------------------------------------------ */
  training_policy_approval: {
    mine: ownTitleOf,
    why: () => t('Finché nessuno decide, resta in vigore la politica formativa precedente.'),
    serverWhyFirst: true,
    story: () => t('Qualcuno propone una nuova versione della politica formativa, cioè le regole sulla formazione e sulle qualificazioni delle persone. La approva un altro CAIO, diverso da chi l’ha proposta.'),
    verb: () => t('Decidi sulla politica formativa'),
  },

  /* ------------------------------------------- Confronto, collegamenti ------------------------------------------- */
  comparison_reference_lowering: {
    mine: ownTitleOf,
    why: () => t('Finché nessuno decide, vale il riferimento di prima.'),
    story: () => t('Qualcuno propone di abbassare o ritirare un riferimento del confronto interno. Alzarlo si può fare subito; abbassarlo lo decide un’altra persona.'),
    verb: () => t('Decidi sul riferimento'),
  },
  integration_approval: {
    mine: () => t('decidi se approvare il collegamento verso la chat aziendale'),
    theirs: () => t('approvare il collegamento verso la chat aziendale'),
    why: () => t('Finché nessuno decide, dal collegamento non parte nessun avviso.'),
    serverWhyFirst: true,
    story: () => t('Qualcuno ha chiesto di mandare degli avvisi dalla piattaforma a un canale della chat aziendale. Gli avvisi sono frasi fisse, senza nomi di persone. Prima che parta lo approva una persona diversa da chi l’ha chiesto.'),
    todo: () => t('Leggere quali avvisi usciranno e verso quale canale, poi scegliere qui sotto. In ogni caso spiega perché.'),
    verb: () => t('Decidi sul collegamento'),
  },

  /* -------------------------------------------- Iniziative e valore -------------------------------------------- */
  initiative_approval: {
    mine: () => t('decidi se approvare l’iniziativa'),
    theirs: () => t('decidere se approvare l’iniziativa'),
    why: () => t('Finché nessuno decide, l’iniziativa resta in attesa.'),
    story: () => t('Qualcuno ha proposto una spesa per l’AI e il caso è completo, con costi e benefici attesi. La decide una persona che non l’ha proposta.'),
    todo: () => t('Leggere il caso nella pagina dell’iniziativa e scegliere se approvare, rinviare o non approvare. In ogni caso spiega perché.'),
    verb: () => t('Decidi sull’iniziativa'),
    href: initiativeHref,
  },
  initiative_baseline: {
    mine: () => t('rileva il valore di partenza dei benefici'),
    theirs: () => t('rilevare il valore di partenza dei benefici'),
    why: () => t('Senza il valore di partenza non si potrà dire se l’iniziativa porta davvero il vantaggio promesso.'),
    story: () => t('Per confrontare i benefici serve il valore di partenza. Lo rileva una persona che non ha proposto l’iniziativa, così il confronto resta credibile.'),
    verb: () => t('Rileva il valore di partenza'),
    href: initiativeHref,
  },
  benefit_measurement: {
    mine: () => t('registra la misura dei benefici'),
    theirs: () => t('registrare la misura dei benefici'),
    why: () => t('Senza la misura non si sa se l’iniziativa sta portando il vantaggio promesso.'),
    story: () => t('È arrivata la data della misura: si registra il valore osservato e quello di confronto, per ufficio o processo, mai per persona.'),
    verb: () => t('Registra la misura'),
    href: initiativeHref,
  },
  initiative_review: {
    mine: () => t('decidi il riesame dell’iniziativa'),
    theirs: () => t('decidere il riesame dell’iniziativa'),
    why: () => t('Finché nessuno decide, non si sa se l’iniziativa va avanti, cambia o si ferma.'),
    story: () => t('Le misure sono registrate. Sapendo quello che sappiamo oggi, la avvieremmo? Si sceglie se proseguire, correggere, ridimensionare o fermare: i costi già spesi non contano.'),
    verb: () => t('Decidi sul riesame'),
    href: initiativeHref,
  },

  /* ------------------------------------------------ Cultura e adesione ------------------------------------------------ */
  experience_check: {
    mine: () => t('controlla un’esperienza prima di pubblicarla'),
    theirs: () => t('controllare un’esperienza prima di pubblicarla'),
    why: () => t('Finché nessuno la controlla, l’esperienza non si può pubblicare.'),
    story: () => t('Una persona ha raccontato un’esperienza d’uso dell’AI. Prima di pubblicarla si controlla solo che non ci siano dati personali o riservati.'),
    todo: () => t('Leggere l’esperienza e pubblicarla com’è, oppure restituirla all’autore con una nota. Non si respinge per merito e il testo non si modifica.'),
    verb: () => t('Controlla l’esperienza'),
    href: () => '/cultura',
  },
  culture_survey_import_confirm: {
    mine: () => t('valida il caricamento dei risultati del questionario'),
    theirs: () => t('validare il caricamento dei risultati del questionario'),
    why: () => t('Finché non lo validi, i risultati del questionario non si possono caricare.'),
    story: () => t('Si vogliono caricare i risultati del questionario su cultura e adesione, già sommati per area. Prima il DPO controlla che la scheda di rilevazione sia adeguata.'),
    verb: () => t('Decidi sul caricamento'),
    href: () => '/cultura',
  },
  culture_survey_publish: {
    mine: ownTitleOf,
    theirs: () => t('pubblicare i risultati del questionario'),
    why: () => t('Finché nessuno li pubblica, la sintesi non la vede nessuno.'),
    story: () => t('I risultati sono già sommati per area e sopra la soglia di anonimato. Dopo la pubblicazione la sintesi la vedono tutti.'),
    verb: () => t('Pubblica i risultati'),
    href: () => '/cultura',
  },

  /* ------------------------------------- Verifiche indipendenti: manca chi verifica ------------------------------------- */
  audit_verifier_missing: {
    mine: () => t('trova chi può verificare l’esecuzione dell’azione'),
    theirs: () => t('trovare chi può verificare l’esecuzione dell’azione'),
    why: () => t('Finché nessuno verifica, la verifica anticipata resta aperta (il rapporto però è emesso e vale).'),
    serverWhyFirst: true,
    story: () => t('Il rapporto della verifica è stato emesso. Oggi però nessuno può controllare che l’azione sia stata eseguita: serve una persona ammessa, per esempio un CAIO senza legami con l’impiego o un membro del vertice.'),
    verb: () => t('Indica chi verifica'),
    href: objectHref,
  },

  /* -------------------------------------- Usi non autorizzati: gli altri passi del caso -------------------------------------- */
  shadow_ai_risk: {
    mine: () => t('valuta il rischio di uno strumento non autorizzato e le tutele'),
    theirs: () => t('valutare il rischio di uno strumento non autorizzato e le tutele'),
    why: () => t('Finché il rischio non è valutato, non si può decidere come contenerlo.'),
    story: () => t('Nell’organizzazione si usa uno strumento AI senza autorizzazione. Prima di decidere che cosa fare va capito che cosa rischia l’organizzazione e quali tutele servono.'),
    verb: () => t('Valuta il rischio'),
    href: objectHref,
  },
  shadow_ai_containment: {
    mine: () => t('scegli come contenere il rischio'),
    theirs: () => t('scegliere come contenere il rischio'),
    why: () => t('Finché non è scelta una misura, il rischio resta com’è.'),
    story: () => t('Uno strumento AI non autorizzato è in uso. Va scelta una misura per limitare il rischio mentre si cerca una soluzione.'),
    verb: () => t('Scegli la misura'),
    href: objectHref,
  },
  shadow_ai_block: {
    mine: () => t('decidi se bloccare lo strumento'),
    theirs: () => t('decidere se bloccare lo strumento'),
    why: () => t('Finché nessuno decide, lo strumento resta utilizzabile.'),
    story: () => t('È stato proposto di bloccare tecnicamente uno strumento AI non autorizzato. Lo decide il CAIO, non chi lo propone.'),
    verb: () => t('Decidi sul blocco'),
  },
  shadow_ai_plane_personal_data: {
    mine: () => t('valuta se sono stati esposti dati personali (entro 4 ore)'),
    theirs: () => t('valutare se sono stati esposti dati personali (entro 4 ore)'),
    why: () => t('Una violazione di dati personali ha termini stretti: serve una risposta in fretta.'),
    story: () => t('Qualcuno potrebbe aver messo dati personali in uno strumento AI non autorizzato. Il DPO deve dire presto, entro 4 ore, se si tratta di una violazione dei dati personali.'),
    verb: () => t('Valuta i dati personali'),
    href: objectHref,
  },
  shadow_ai_plane_ip: {
    mine: () => t('valuta se sono usciti segreti o risultati brevettabili (entro 4 ore)'),
    theirs: () => t('valutare se sono usciti segreti o risultati brevettabili (entro 4 ore)'),
    why: () => t('Il termine è di sole 4 ore: serve una risposta in fretta.'),
    story: () => t('In uno strumento AI non autorizzato potrebbero essere finiti segreti aziendali o risultati che si possono brevettare. La funzione che segue la proprietà industriale deve valutarlo entro 4 ore.'),
    verb: () => t('Valuta segreti e brevetti'),
    href: objectHref,
  },
  shadow_ai_resolution: {
    mine: () => t('decidi come coprire il bisogno'),
    theirs: () => t('decidere come coprire il bisogno'),
    why: () => t('Finché nessuno decide, il bisogno resta scoperto.'),
    story: () => t('Si è capito di che cosa le persone hanno bisogno. Ora il CAIO decide come coprirlo in un modo autorizzato.'),
    verb: () => t('Decidi come coprirlo'),
  },
  shadow_ai_regularisation: {
    mine: () => t('avvia il progetto per lo strumento autorizzato'),
    theirs: () => t('avviare il progetto per lo strumento autorizzato'),
    why: () => t('Finché il progetto non parte, lo strumento autorizzato non arriva e il bisogno resta scoperto.'),
    story: () => t('Si è deciso di coprire il bisogno con uno strumento autorizzato. Va avviato il suo progetto.'),
    verb: () => t('Avvia il progetto'),
    href: objectHref,
  },
  shadow_ai_closure: {
    mine: () => t('verifica che l’uso non si sia ripresentato e chiudi il caso'),
    theirs: () => t('verificare che l’uso non si sia ripresentato e chiudere il caso'),
    why: () => t('Finché nessuno chiude, il caso resta aperto.'),
    story: () => t('Il caso è stato gestito. Prima di chiuderlo va controllato che lo strumento non autorizzato non sia tornato in uso: chiude una persona che non ha gestito il caso.'),
    verb: () => t('Chiudi il caso'),
    href: objectHref,
  },
};

/** Il titolo del server in imperativo, per le voci che non hanno una frase migliore. */
function ownTitleOf(c: { task: NarrativeTask }): string {
  return imperative(c.task.summaryTitle ?? c.task.title);
}
