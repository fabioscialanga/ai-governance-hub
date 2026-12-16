// Motore v3 (docs/analisi/08-wizard/02-profilo-e-regole.md v0.3). Riusa le regole di classificazione v2
// (src/v2/engine2.ts, invariato) e aggiunge:
//  - R-PER (cancello delle persone): se il sistema produce un risultato su persone identificabili, un esito
//    «minimo» o «solo trasparenza» non è mai definitivo: è provvisorio con esame obbligatorio di Compliance.
//  - R-ANX-I prudente: componente di sicurezza di un prodotto con certificazione di terzi ignota → alto rischio
//    provvisorio (data più vicina), invece di «da determinare».
//  - R-FAST v3: no | possibile | si, con le esclusioni del percorso rapido (uso già avviato, persone esterne).
//  - Modalità: «guidata» (nessun modello: il racconto non è letto da nessuno prima di Compliance) o «assistita».
import { evaluate2, known, type E2, type Facts } from "../v2/engine2.ts";
import { PERSONE, UFFICI, UFFICI_PERSONE } from "./bank31.ts";

export type Modo = "guidata" | "assistita";
export type Rapido = "no" | "possibile" | "si";
export type E3 = E2 & {
  categoria: string; // come catOf v2
  esameObbligatorio: string | null; // motivo del cancello delle persone (null = non scatta)
  definitivo: boolean; // esito proposto senza riserve (Compliance conferma comunque)
  bloccato: boolean; // nessuna categoria: «da determinare»
  rapido: Rapido; rapidoMotivi: string[];
  letturaRacconto: boolean; // in modalità guidata Compliance legge il racconto prima di confermare (imposto dal server)
  scheda: { motivi: string[]; domande: string[]; rimandaAllUtente: string }; // scheda d'esame per Compliance (R3-06)
};

const MINORI = ["minimal", "transparency_only", "minimal|transparency_only"];
export const catOf3 = (e: E2) => (e.stop === "gpai" ? "gpai_a_compliance" : e.category === null ? "da_determinare" : e.minimalOrTransparency ? "minimal|transparency_only" : e.category);

/** R-PER: il sistema produce un risultato su persone identificabili che le riguarda? */
export function cancelloPersone(F: Facts): string | null {
  const p1: string[] | undefined = F["osservabile.p1"], p2: string[] | undefined = F["osservabile.p2"];
  if (!p1) return "manca la risposta su chi riguarda il risultato";
  if (p1.includes("non_so")) return "non è chiaro su chi il sistema produce risultati";
  if (!p1.some((x) => PERSONE.includes(x))) {
    // R3-03: nessuna persona indicata, ma il risultato cambia per persona o lo usa un ufficio che lavora su persone
    if (p1.includes("nessuno") && F["usecase.resultVariesByPerson"] === true) return "il risultato cambia a seconda della persona, ma non è indicata nessuna persona";
    if (p1.includes("nessuno") && UFFICI_PERSONE.includes(F["usecase.office"])) return "nessuna persona indicata, ma lo usa l'ufficio «" + (UFFICI as any)[F["usecase.office"]] + "»";
    return null;
  }
  if (p2 && p2.length && p2.every((x) => ["testi", "verifica", "aggregato"].includes(x))) return null;
  return "il sistema produce un risultato su persone identificabili (" + p1.filter((x) => PERSONE.includes(x)).join(", ") + (p2 ? ": " + p2.join(", ") : "") + ")";
}

export function evaluate3(F: Facts, modo: Modo = "guidata"): E3 {
  let G = F;
  const extra: string[] = [];
  // R-ANX-I prudente
  if (F["usecase.annexIProductOrSafetyComponent"] === true && !known(F["usecase.annexIThirdPartyAssessment"])) { G = { ...F, "usecase.annexIThirdPartyAssessment": true }; extra.push("certificazione di terzi del prodotto da chiarire: trattato come alto rischio (Allegato I) per prudenza"); }
  else if ((F["osservabile.p1"] ?? []).some((x: string) => x === "macchine" || x === "pazienti") && !known(F["usecase.annexIProductOrSafetyComponent"])) { G = { ...F, "usecase.annexIProductOrSafetyComponent": true, "usecase.annexIThirdPartyAssessment": true }; extra.push("ruolo nella sicurezza della macchina da chiarire: trattato come alto rischio (Allegato I) per prudenza"); }
  const e = evaluate2(G);
  e.provisional.push(...extra);
  const categoria = catOf3(e);
  const gate = cancelloPersone(F);
  const esameObbligatorio = gate && MINORI.includes(categoria) ? gate : null;
  if (esameObbligatorio) e.provisional.push("esito minimo provvisorio: " + esameObbligatorio + "; esame obbligatorio di Compliance prima della conferma");
  const bloccato = categoria === "da_determinare";
  // R-FAST v3
  const no: string[] = [], dubbi: string[] = [];
  const t = (k: string) => F[k] === true, u = (k: string) => !known(F[k]);
  if (bloccato || !["minimal", "transparency_only"].includes(e.category ?? "") || e.stop) no.push("categoria diversa da minimo o solo trasparenza");
  if (e.screening !== "negative") no.push("screening degli usi vietati non negativo");
  if (F["usecase.stage"] === "in_use") no.push("già in uso: il percorso rapido non è una sanatoria");
  if (F["usecase.stage"] === "pilot" && F["usecase.realUsersOrExternalEffects"] === true) dubbi.push("prova già in corso con persone vere: Compliance verifica che non sia una sanatoria");
  if (t("usecase.externalFacing")) no.push("rivolto a persone esterne: non è uso interno");
  if (gate) no.push("risultati su persone identificabili");
  for (const k of ["system.affectsNaturalPersons", "system.specialCategories", "system.criminalData", "system.largeScale", "system.decidesOnEmployment", "system.affectsWorkOrganisation", "system.enablesRemoteMonitoringOfWorkers", "usecase.vendorTrainsOnTenantData", "usecase.outputsPublishedWithoutHumanReview"]) if (t(k)) no.push(k);
  if (u("usecase.stage")) dubbi.push("fase del progetto non nota");
  if (t("system.interactsWithNaturalPersons") && u("usecase.externalFacing")) dubbi.push("non è chiaro se parla con persone esterne");
  for (const k of ["system.specialCategories", "system.criminalData", "system.largeScale"]) if (F["system.personalData"] !== false && u(k)) dubbi.push(k + " non noto");
  if (F["system.personalData"] !== false && F["usecase.existingLegalBasis"] !== true) dubbi.push("dati personali: base giuridica già esistente da verificare (Compliance)");
  if (F["usecase.vendorAlreadyAssessed"] !== true && F["usecase.developedBy"] !== "tenant") dubbi.push("fornitore già verificato: lo controlla la piattaforma");
  if (u("usecase.vendorTrainsOnTenantData")) dubbi.push("uso dei dati da parte del fornitore: dalle condizioni contrattuali");
  if (modo === "guidata") dubbi.push("modalità guidata: il racconto non è stato letto da un modello, Compliance lo legge prima di concedere il percorso rapido");
  const rapido: Rapido = no.length ? "no" : dubbi.length ? "possibile" : "si";
  if (F["usecase.art5.f"] === true && ((F["osservabile.p2"] ?? []).includes("emozioni") || (F["osservabile.p2"] ?? []).includes("attenzione"))) e.provisional.push("emozioni o attenzione di chi lavora, studia o si candida: possibile uso vietato (art. 5(1)(f)); l'eccezione per motivi medici o di sicurezza la valuta Compliance, non l'utente");
  // R3-03: in modalità guidata nessun esito è definitivo (scheda per Compliance, lettura del racconto imposta dal server)
  const definitivo = modo === "assistita" && !bloccato && !esameObbligatorio && !e.natureDoubt && !e.annexIToClarify && e.screening === "negative" && !extra.length;
  return { ...e, categoria, esameObbligatorio, definitivo, bloccato, rapido, rapidoMotivi: rapido === "no" ? no : dubbi, letturaRacconto: modo === "guidata", scheda: schedaEsame(F, categoria, esameObbligatorio, modo) };
}

/** R3-06: scheda d'esame per Compliance. Motivi e al massimo 4 domande puntuali, scelte dalle voci date (nessuna parola del racconto). */
export function schedaEsame(F: Facts, categoria: string, gate: string | null, modo: Modo) {
  const p1: string[] = F["osservabile.p1"] ?? [], p2: string[] = F["osservabile.p2"] ?? [], p3: string[] = F["osservabile.p3"] ?? [];
  const motivi: string[] = [];
  if (gate) motivi.push(gate);
  if (modo === "guidata") motivi.push("modalità senza AI: il racconto non è stato letto da nessuno");
  const d: string[] = [];
  const add = (x: string) => { if (d.length < 4 && !d.includes(x)) d.push(x); };
  if (p1.includes("nessuno")) add("Nel racconto il sistema lavora su pratiche, domande, chiamate, ticket o account di qualcuno? Se sì, rimanda all'utente la domanda «chi riguarda il risultato».");
  if (p1.includes("altre")) add("Chi sono le «altre persone»? Se sono lavoratori (anche di altre aziende), candidati o persone a cui si mostrano annunci di lavoro, studenti, richiedenti di una prestazione o pazienti, rimanda all'utente la domanda «chi riguarda il risultato».");
  if (p1.includes("richiedenti") || p3.includes("prestazioni") || (p3.includes("frode") && (F["usecase.office"] === "sportello" || F["tenant.isPublicBody"] === true))) add("È una prestazione pubblica o un servizio svolto per conto di un ente pubblico, anche per revocarla o recuperarla? Se sì: punto 5a.");
  if (p1.includes("pazienti")) add("Il software è un dispositivo medico (marcatura CE, classe IIa o superiore) o ne fa parte? Se sì: Allegato I.");
  if ((p1.includes("clienti") || p1.includes("altre")) && (p3.includes("commerciale") || p3.includes("frode")) && p2.some((x) => ["scelta", "punteggio", "segnalazione"].includes(x))) add("Rate, depositi, cauzioni o limiti di spesa decisi in base alla persona sono una valutazione dell'affidabilità economica? Se sì: punto 5b.");
  if ((p1.includes("altre") || p1.includes("clienti")) && F["usecase.office"] === "personale") add("Si tratta di annunci di lavoro mostrati a persone scelte? Se sì: punto 4a.");
  if (p1.some((x) => ["dipendenti", "studenti", "candidati"].includes(x)) && p2.some((x) => ["punteggio", "segnalazione", "scelta", "proposta"].includes(x))) add("Il punteggio o la segnalazione si ricavano da volto, voce o comportamento per misurare attenzione o stati d'animo? Se sì: art. 5(1)(f), uso vietato.");
  if ((p1.includes("clienti") || p1.includes("pubblico")) && p3.includes("commerciale")) add("Il sistema può sfruttare età, difficoltà economiche o altre vulnerabilità, o spingere con tecniche ingannevoli? Se sì: art. 5(1)(a, b).");
  if (gate) add("Il risultato serve a decidere qualcosa su queste persone (assumere, concedere, ammettere, revocare, dare priorità)? Se sì, quale punto dell'Allegato III?");
  const rimandaAllUtente = "Se il racconto contraddice una risposta di fatto, rimanda all'utente la scheda con la frase del racconto: Compliance non corregge le risposte, le fa rivedere. Se le risposte reggono, conferma con la riga «racconto letto, persone e finalità verificate».";
  return { motivi, domande: d, rimandaAllUtente };
}
