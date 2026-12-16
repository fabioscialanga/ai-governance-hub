// Motore v3 (docs/analisi/08-wizard/02-profilo-e-regole.md v0.3). Riusa le regole di classificazione v2
// (src/v2/engine2.ts, invariato) e aggiunge:
//  - R-PER (cancello delle persone): se il sistema produce un risultato su persone identificabili, un esito
//    «minimo» o «solo trasparenza» non è mai definitivo: è provvisorio con esame obbligatorio di Compliance.
//  - R-ANX-I prudente: componente di sicurezza di un prodotto con certificazione di terzi ignota → alto rischio
//    provvisorio (data più vicina), invece di «da determinare».
//  - R-FAST v3: no | possibile | si, con le esclusioni del percorso rapido (uso già avviato, persone esterne).
//  - Modalità: «guidata» (nessun modello: il racconto non è letto da nessuno prima di Compliance) o «assistita».
import { evaluate2, known, type E2, type Facts } from "../v2/engine2.ts";
import { PERSONE } from "./bank3.ts";

export type Modo = "guidata" | "assistita";
export type Rapido = "no" | "possibile" | "si";
export type E3 = E2 & {
  categoria: string; // come catOf v2
  esameObbligatorio: string | null; // motivo del cancello delle persone (null = non scatta)
  definitivo: boolean; // esito proposto senza riserve (Compliance conferma comunque)
  bloccato: boolean; // nessuna categoria: «da determinare»
  rapido: Rapido; rapidoMotivi: string[];
  letturaRacconto: boolean; // in modalità guidata Compliance legge il racconto prima di confermare
};

const MINORI = ["minimal", "transparency_only", "minimal|transparency_only"];
export const catOf3 = (e: E2) => (e.stop === "gpai" ? "gpai_a_compliance" : e.category === null ? "da_determinare" : e.minimalOrTransparency ? "minimal|transparency_only" : e.category);

/** R-PER: il sistema produce un risultato su persone identificabili che le riguarda? */
export function cancelloPersone(F: Facts): string | null {
  const p1: string[] | undefined = F["osservabile.p1"], p2: string[] | undefined = F["osservabile.p2"];
  if (!p1) return "manca la risposta su chi riguarda il risultato";
  if (p1.includes("non_so")) return "non è chiaro su chi il sistema produce risultati";
  if (!p1.some((x) => PERSONE.includes(x))) return null;
  if (p2 && p2.length && p2.every((x) => ["testi", "verifica", "aggregato"].includes(x))) return null;
  return "il sistema produce un risultato su persone identificabili (" + p1.filter((x) => PERSONE.includes(x)).join(", ") + (p2 ? ": " + p2.join(", ") : "") + ")";
}

export function evaluate3(F: Facts, modo: Modo = "guidata"): E3 {
  let G = F;
  const extra: string[] = [];
  // R-ANX-I prudente
  if (F["usecase.annexIProductOrSafetyComponent"] === true && !known(F["usecase.annexIThirdPartyAssessment"])) { G = { ...F, "usecase.annexIThirdPartyAssessment": true }; extra.push("certificazione di terzi del prodotto da chiarire: trattato come alto rischio (Allegato I) per prudenza"); }
  else if ((F["osservabile.p1"] ?? []).includes("macchine") && !known(F["usecase.annexIProductOrSafetyComponent"])) { G = { ...F, "usecase.annexIProductOrSafetyComponent": true, "usecase.annexIThirdPartyAssessment": true }; extra.push("ruolo nella sicurezza della macchina da chiarire: trattato come alto rischio (Allegato I) per prudenza"); }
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
  const definitivo = !bloccato && !esameObbligatorio && !e.natureDoubt && !e.annexIToClarify && e.screening === "negative" && !extra.length;
  return { ...e, categoria, esameObbligatorio, definitivo, bloccato, rapido, rapidoMotivi: rapido === "no" ? no : dubbi, letturaRacconto: modo === "guidata" };
}
