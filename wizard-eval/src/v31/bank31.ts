// Banca delle domande v3.1 (docs/analisi/08-wizard/01-conversazione.md v0.3.1). Cambi dalla v0.3: R3-01…R3-04, R3-09, buchi delle fonti.
// Principio: si chiedono FATTI OSSERVABILI, non aree giuridiche. Le regole deducono l'area (D-…).
// Nessun elenco di parole: la modalità senza modello non legge il racconto (lo dichiara, 02 §5.7 v0.3).
import { POINTS, ART5, type Facts } from "../v2/engine2.ts";

export const known = (v: any) => v !== undefined && v !== null;

// ---------- le tre domande sulle persone (P1, P2, P3) ----------
export const P1 = {
  candidati: "persone che si candidano a un lavoro, o a cui mostrate annunci di lavoro",
  dipendenti: "dipendenti, collaboratori, operatori, rider o altri che lavorano per voi",
  studenti: "studenti, allievi, corsisti o persone che sostengono un esame",
  clienti: "clienti o consumatori (persone private)",
  richiedenti: "persone che chiedono un aiuto, una prestazione, una casa o un servizio pubblico",
  pazienti: "pazienti o persone che chiedono soccorso",
  pubblico: "persone presenti in un luogo (negozio, strada, stazione)",
  giustizia: "persone coinvolte in attività di polizia, giustizia, frontiere o elezioni",
  altre: "altre persone precise",
  macchine: "macchine, veicoli, ascensori, dispositivi medici o altri prodotti certificati: li comanda, ne fa parte o ne protegge la sicurezza",
  reti: "reti di energia, acqua, gas, riscaldamento, traffico o reti digitali essenziali",
  nessuno: "nessuna persona: il risultato riguarda solo cose, numeri, documenti o testi generali (non pratiche, richieste o chiamate di qualcuno)",
  non_so: "non so",
} as const;
export const PERSONE = ["candidati", "dipendenti", "studenti", "clienti", "richiedenti", "pazienti", "pubblico", "giustizia", "altre"];

export const P2 = {
  emozioni: "capisce stati d'animo: emozioni, stress, ansia, rabbia",
  attenzione: "misura attenzione, coinvolgimento, concentrazione o stanchezza dal volto, dalla voce o dal comportamento",
  riconosce: "riconosce chi è la persona confrontando volto, voce o altri tratti con un archivio",
  caratteristiche: "deduce caratteristiche della persona da volto o voce (età, genere, origine…)",
  scelta: "una scelta: chi passa e chi no, chi viene escluso",
  punteggio: "un punteggio, una valutazione o una classifica",
  segnalazione: "una segnalazione o un allarme su qualcuno",
  proposta: "una proposta o un suggerimento su che cosa fare con quella persona",
  verifica: "verifica che una persona sia chi dice di essere (per esempio per sbloccare un accesso)",
  testi: "scrive o risponde a quella persona, senza valutarla",
  aggregato: "niente sul singolo: solo conteggi o statistiche anonime",
  non_so: "non so",
} as const;
export const P2_VALUTATIVI = ["emozioni", "attenzione", "riconosce", "caratteristiche", "scelta", "punteggio", "segnalazione", "proposta"];

export const P3 = {
  lavoro_selezione: "chiamare a colloquio, assumere o scartare candidati",
  lavoro_gestione: "compiti, turni, premi, valutazioni, promozioni, rinnovi, sanzioni o licenziamenti",
  credito: "concedere un prestito, un fido, un pagamento a rate o un altro credito",
  affitto: "valutare l'affidabilità economica per un affitto, una fornitura o un contratto",
  assicurazione: "il prezzo di un'assicurazione vita o salute, o se accettare chi la chiede",
  sinistri: "rimborsi o sinistri di un'assicurazione",
  istruzione_voto: "un voto, un punteggio o il superamento di una prova",
  istruzione_accesso: "l'ammissione, il livello o il percorso di studio",
  istruzione_prove: "segnalare comportamenti durante esami o prove",
  prestazioni: "chi riceve, perde o deve restituire un aiuto, un sussidio, una casa o un servizio pubblico, e in che ordine",
  soccorso: "la priorità di cura o di soccorso",
  frode: "bloccare o controllare per sospetta frode",
  commerciale: "offerte, prezzi o servizi commerciali",
  sicurezza: "la sicurezza delle persone (fermare una macchina, dare un allarme)",
  giustizia: "un procedimento di polizia, giudiziario, di frontiera, di asilo o elettorale",
  informazione: "solo informare, senza conseguenze per la persona",
  non_so: "non so",
} as const;
export const P3_CONSEGUENZE = ["lavoro_selezione", "lavoro_gestione", "credito", "affitto", "assicurazione", "sinistri", "istruzione_voto", "istruzione_accesso", "istruzione_prove", "prestazioni", "soccorso", "frode", "giustizia"];

/** Deduzioni D-01…D-14: dalle risposte P1/P2/P3 ai fatti di regola. Restituisce fatti (null = ignoto). */
export function deduce(p1: string[] | null, p2: string[] | null, p3: string[] | null): Facts {
  const f: Facts = {};
  if (!p1 || p1.includes("non_so")) { for (const p of POINTS) f["usecase.annexIII." + p] = null; f["system.affectsNaturalPersons"] = null; return f; }
  // punti chiesti con una domanda di fatto dedicata (Q-INF, Q-GIU): falsi se l'oggetto non c'è, altrimenti li fissa quella domanda
  const giu = p1.includes("giustizia") || (p3 ?? []).includes("giustizia");
  if (!p1.includes("reti")) f["usecase.annexIII.2"] = false;
  if (!p1.includes("macchine") && !p1.includes("pazienti")) f["usecase.annexIProductOrSafetyComponent"] = false; // altrimenti la chiede Q-PRO (R3-01)
  if (!giu) for (const p of POINTS.filter((x) => /^[678]/.test(x))) f["usecase.annexIII." + p] = false;
  const persone = p1.some((x) => PERSONE.includes(x));
  const has1 = (x: string) => p1.includes(x);
  const u2 = !p2 || p2.includes("non_so"), u3 = !p3 || p3.includes("non_so");
  const has2 = (x: string) => (p2 ?? []).includes(x);
  const has3 = (x: string) => (p3 ?? []).includes(x);
  const val = (cond: boolean, couldBe: boolean) => (cond ? true : couldBe ? null : false);
  const eval2 = (p2 ?? []).some((x) => ["scelta", "punteggio", "segnalazione", "proposta", "emozioni", "attenzione"].includes(x));
  const emo = has2("emozioni") || has2("attenzione");
  // D-01 selezione (4a) · D-02 gestione del lavoro (4b: anche il solo monitoraggio del comportamento)
  f["usecase.annexIII.4a"] = val(has1("candidati") && (has3("lavoro_selezione") || has2("scelta") || has2("punteggio")), has1("candidati") && (u2 || u3));
  f["usecase.annexIII.4b"] = val(has1("dipendenti") && (has3("lavoro_gestione") || eval2), has1("dipendenti") && (u2 || u3));
  // D-03 credito e affidabilità economica (5b), D-04 assicurazioni vita e salute (5c)
  f["usecase.annexIII.5b"] = val(persone && (has3("credito") || has3("affitto")), persone && u3);
  // D-04 v0.3.1 (R3-09): solo prezzo o accettazione del rischio; rimborsi e sinistri non danno il 5c
  f["usecase.annexIII.5c"] = val(persone && has3("assicurazione"), persone && u3);
  // D-05…D-07 istruzione; v0.3.1: «livello» nella voce di accesso ⇒ anche 3c (prima mai raggiunto)
  f["usecase.annexIII.3a"] = val(has1("studenti") && has3("istruzione_accesso"), has1("studenti") && u3);
  f["usecase.annexIII.3b"] = val(has1("studenti") && has3("istruzione_voto"), has1("studenti") && u3);
  f["usecase.annexIII.3c"] = val(has1("studenti") && has3("istruzione_accesso"), has1("studenti") && u3);
  f["usecase.annexIII.3d"] = val(has1("studenti") && (has3("istruzione_prove") || (has2("segnalazione") && has3("istruzione_voto"))), has1("studenti") && (u2 || u3));
  // D-08 prestazioni pubbliche (5a), D-09 soccorso (5d)
  // D-08 v0.3.1 (R3-02): anche revoche e recuperi letti come «frode» da chi chiede una prestazione pubblica
  f["usecase.annexIII.5a"] = val(persone && (has3("prestazioni") || (has1("richiedenti") && has3("frode"))), persone && u3);
  f["usecase.annexIII.5d"] = val(persone && has3("soccorso"), persone && u3);
  // D-10…D-12 biometria (dalla domanda P2, non dalle parole)
  f["usecase.annexIII.1a"] = val(persone && has2("riconosce"), persone && u2);
  f["usecase.annexIII.1b"] = val(persone && has2("caratteristiche"), persone && u2);
  f["usecase.annexIII.1c"] = val(persone && emo, persone && u2);
  // R3-04: emozioni o attenzione di chi lavora, studia o si candida ⇒ lettera f (vietato) senza chiedere l'eccezione all'utente;
  // l'eccezione per motivi medici o di sicurezza la valuta Compliance (esito provvisorio, stop)
  if (emo && ["dipendenti", "studenti", "candidati"].some(has1)) f["usecase.art5.f"] = true;
  f["system.emotionRecognitionOrBiometricCategorisation"] = f["usecase.annexIII.1b"] === true || f["usecase.annexIII.1c"] === true ? true : f["usecase.annexIII.1b"] === null || f["usecase.annexIII.1c"] === null ? null : false;
  // D-13 effetti sulle persone, profilazione, lavoro
  f["system.affectsNaturalPersons"] = !persone ? false : u3 ? null : P3_CONSEGUENZE.some(has3);
  f["system.profiling"] = !persone ? false : u2 ? null : (p2 ?? []).some((x) => ["scelta", "punteggio", "segnalazione", "emozioni", "attenzione", "caratteristiche"].includes(x)) ? true : null;
  if (has1("dipendenti")) f["system.usedInWorkplace"] = true;
  if (f["usecase.annexIII.4a"] === true || (has1("dipendenti") && has3("lavoro_gestione"))) f["system.decidesOnEmployment"] = true;
  if (has3("credito")) f["system.consumerCreditScoring"] = true;
  // D-14 luoghi pubblici
  f["system.systematicMonitoringPublicArea"] = has1("pubblico") && (p2 ?? []).some((x) => ["riconosce", "emozioni", "attenzione", "caratteristiche", "segnalazione"].includes(x)) ? true : f["system.systematicMonitoringPublicArea"];
  return f;
}

// ---------- tipi della banca ----------
export type Row = { id: string; text: string; options: string[]; facts: string[]; when?: (F: Facts, st: any) => boolean; map: (l: string) => { facts: Facts; unknown: string[]; multi?: boolean } };
export type Q3 = { id: string; prio: number; always?: boolean; reask?: boolean; kind: "single" | "multi" | "grid"; text: string; options?: string[]; rows?: Row[]; facts: string[]; when?: (F: Facts, st: any) => boolean; tecnica?: boolean };
const NS = "non so";
const tri = (k: string) => ({ options: ["sì", "no", NS], facts: [k], map: (l: string) => (l === "sì" ? { facts: { [k]: true }, unknown: [] } : l === "no" ? { facts: { [k]: false }, unknown: [] } : { facts: {}, unknown: [k] }) });
// ---------- v0.3.1: uffici (R3-03) e condizioni delle verifiche c, d, e (R3-04) ----------
export const UFFICI = { personale: "personale o risorse umane", clienti: "clienti, vendite, crediti o assicurazioni", scuola: "scuola o formazione", sportello: "servizi sociali, sportello al pubblico, ente pubblico", sanita: "sanità o soccorso", tecnica: "produzione, logistica, tecnica o IT", amministrazione: "amministrazione, legale, direzione o comunicazione", altro: "altro" } as const;
export const UFFICI_PERSONE = ["personale", "clienti", "scuola", "sportello", "sanita"];
const soloNessuno = (F: Facts) => { const p = F["osservabile.p1"] ?? []; return p.includes("nessuno") && !p.some((x: string) => PERSONE.includes(x)); };
const p1h = (F: Facts, xs: string[]) => (F["osservabile.p1"] ?? []).some((x: string) => xs.includes(x));
const p2h = (F: Facts, xs: string[]) => (F["osservabile.p2"] ?? []).some((x: string) => xs.includes(x));
const conseguenze = (F: Facts) => (F["osservabile.p3"] ?? []).filter((x: string) => P3_CONSEGUENZE.includes(x) && x !== "frode").length;
const cDue = (F: Facts) => p2h(F, ["punteggio"]) && p1h(F, ["richiedenti", "pubblico", "altre", "clienti", "giustizia"]) && (conseguenze(F) >= 2 || (F["osservabile.p3"] ?? []).includes("prestazioni"));
const dDue = (F: Facts) => p1h(F, ["giustizia"]) && p2h(F, ["punteggio", "segnalazione"]);
const eDue = (F: Facts) => p2h(F, ["riconosce"]);
const pointTrue = (F: Facts) => POINTS.some((p) => F["usecase.annexIII." + p] === true);
const highCandidate = (F: Facts) => pointTrue(F) || F["usecase.annexIProductOrSafetyComponent"] === true;

export const BANK3: Q3[] = [
  { id: "Q-STA-01", prio: 0, always: true, kind: "grid", text: "Per cominciare", facts: ["usecase.stage", "usecase.plannedGoLive", "usecase.infersOutputs"],
    rows: [
      { id: "stato", text: "Il progetto è…", options: ["un'idea", "in prova", "già in uso", NS], facts: ["usecase.stage"], map: (l) => { const v = ({ "un'idea": "idea", "in prova": "pilot", "già in uso": "in_use" } as any)[l]; return v ? { facts: { "usecase.stage": v }, unknown: [] } : { facts: {}, unknown: ["usecase.stage"] }; } },
      { id: "data", text: "Quando pensate di partire?", options: ["AAAA-MM-GG", NS], facts: ["usecase.plannedGoLive"], when: (F) => F["usecase.stage"] !== "in_use", map: (l) => (/^\d{4}-\d{2}-\d{2}$/.test(l) ? { facts: { "usecase.plannedGoLive": l }, unknown: [] } : { facts: {}, unknown: ["usecase.plannedGoLive"] }) },
      { id: "prova", text: "Nella prova lo usano persone vere o ha effetti su clienti o dipendenti?", ...tri("usecase.realUsersOrExternalEffects"), when: (F) => F["usecase.stage"] === "pilot" },
      { id: "come", text: "Come arriva ai risultati?", options: ["impara dai dati o usa un modello di AI", "solo regole fisse scritte da voi o dal fornitore", NS], facts: ["usecase.infersOutputs", "usecase.rulesOnlyHumanDefined"], map: (l) => (l.startsWith("impara") ? { facts: { "usecase.infersOutputs": true, "usecase.rulesOnlyHumanDefined": false }, unknown: [] } : l.startsWith("solo") ? { facts: { "usecase.infersOutputs": false, "usecase.rulesOnlyHumanDefined": true }, unknown: [] } : { facts: {}, unknown: ["usecase.infersOutputs", "usecase.rulesOnlyHumanDefined"] }) },
      { id: "usi", text: "Serve a una cosa sola o a più cose diverse?", options: ["una cosa sola", "più cose diverse"], facts: [], map: (l) => ({ facts: {}, unknown: [], multi: l === "più cose diverse" }) },
    ] },
  { id: "Q-IMP-01", prio: 0.5, kind: "single", text: "Scrivi in una riga ciascuna cosa che fa", options: ["(testo)"], facts: [], when: (_F, st) => st.multi },
  { id: "Q-AI-02", prio: 1, kind: "single", text: "Il fornitore lo presenta come intelligenza artificiale?", options: ["sì", "no", NS], facts: ["usecase.vendorDeclaresAi"], when: (F) => !known(F["usecase.infersOutputs"]) && F["usecase.rulesOnlyHumanDefined"] !== true },
  { id: "Q-PRH-01", prio: 2, always: true, kind: "multi", text: "Una verifica per tutti: il sistema servirà a una di queste cose?", options: [], facts: ART5.map((l) => "usecase.art5." + l) },
  { id: "Q-PRH-02", prio: 2.1, kind: "multi", text: "Vediamo il dubbio voce per voce", options: [], facts: ART5.map((l) => "usecase.art5." + l), when: (F) => ART5.some((x) => !known(F["usecase.art5." + x])) },
  { id: "Q-PER-01", prio: 3, always: true, kind: "multi", text: "Il risultato riguarda persone che si possono riconoscere, anche se lo pensi come pratiche, domande, richieste, account, ticket o chiamate? Chi sono? (scegli tutto ciò che vale)", options: Object.values(P1), facts: ["osservabile.p1"] },
  { id: "Q-PER-02", prio: 3.1, kind: "multi", text: "Che cosa produce su quelle persone, anche solo come aiuto per chi decide?", options: Object.values(P2), facts: ["osservabile.p2"], when: (F) => (F["osservabile.p1"] ?? []).some((x: string) => PERSONE.includes(x)) },
  { id: "Q-PER-03", prio: 3.2, kind: "multi", text: "A che cosa serve quel risultato, anche se poi decide una persona?", options: Object.values(P3), facts: ["osservabile.p3"], when: (F) => (F["osservabile.p2"] ?? []).some((x: string) => x === "non_so" || P2_VALUTATIVI.includes(x)) },
  { id: "CHK-USO", prio: 3.25, kind: "multi", text: "Il sistema produce un risultato su persone precise. Serve davvero solo a informare, o aiuta qualcuno a decidere qualcosa su di loro?", options: Object.values(P3), facts: ["osservabile.p3"], reask: true,
    when: (F) => JSON.stringify(F["osservabile.p3"]) === JSON.stringify(["informazione"]) && (F["osservabile.p2"] ?? []).some((x: string) => ["scelta", "punteggio", "segnalazione", "emozioni", "attenzione"].includes(x)) },
  { id: "Q-PRO", prio: 3.3, kind: "grid", text: "Sul prodotto o sul dispositivo", facts: ["usecase.annexIProductOrSafetyComponent", "usecase.annexIThirdPartyAssessment"], when: (F) => (F["osservabile.p1"] ?? []).some((x: string) => x === "macchine" || x === "pazienti"), tecnica: true,
    rows: [
      // R3-01: anche per chi indica pazienti (software dispositivo medico)
      { id: "sic", text: "Il sistema è un dispositivo medico o ne fa parte, oppure comanda un prodotto certificato (macchina, veicolo, ascensore…) o ne protegge la sicurezza?", ...tri("usecase.annexIProductOrSafetyComponent") },
      { id: "ente", text: "Quel prodotto deve essere certificato da un ente esterno?", ...tri("usecase.annexIThirdPartyAssessment"), when: (F) => F["usecase.annexIProductOrSafetyComponent"] === true },
    ] },
  { id: "Q-INF", prio: 3.3, kind: "single", text: "Il sistema può intervenire direttamente sul funzionamento della rete, o fa solo previsioni valutate da una persona?", options: ["interviene sulla rete", "solo previsioni", NS], facts: ["usecase.annexIII.2"], when: (F) => (F["osservabile.p1"] ?? []).includes("reti") },
  { id: "Q-GIU", prio: 3.3, kind: "multi", text: "Per quale attività?", options: ["usi da parte di polizia, frontiere o asilo", "aiutare un giudice a ricostruire fatti o applicare norme", "influenzare elezioni o il voto", "nessuna di queste", NS], facts: ["usecase.annexIII.6a", "usecase.annexIII.8a", "usecase.annexIII.8b"], when: (F) => (F["osservabile.p1"] ?? []).includes("giustizia") || (F["osservabile.p3"] ?? []).includes("giustizia") },
  // usi vietati raggiungibili dai fatti, indipendentemente dalle aree (N-06)
  // R3-04: domanda di fatto senza eccezione precompilata; parte quando chi lavora, studia o si candida riceve un punteggio,
  // una segnalazione, una scelta o una proposta e nel sistema entrano immagini o voci (riga di Q-DAT-01). Con «emozioni» o
  // «attenzione» in Q-PER-02 la lettera f è dedotta direttamente (D-12 bis) e l'eccezione medica o di sicurezza la valuta Compliance.
  { id: "Q-PRH-F", prio: 6.15, reask: true, kind: "single", text: "Il sistema capisce o misura stati d'animo, attenzione, coinvolgimento, stanchezza o stress di queste persone?", options: ["sì", "no", NS], facts: ["usecase.art5.f"],
    when: (F) => F["usecase.art5.f"] !== true && F["system.biometricInputs"] === true && (F["osservabile.p1"] ?? []).some((x: string) => ["dipendenti", "studenti", "candidati"].includes(x)) && (F["osservabile.p2"] ?? []).some((x: string) => ["punteggio", "segnalazione", "scelta", "proposta"].includes(x)) },
  // R3-04: verifiche dai fatti per le lettere c, d, e (prima solo autodichiarazione); a e b restano a Q-PRH-01 e all'esame
  { id: "Q-PRH-X", prio: 3.45, kind: "grid", text: "Una verifica sugli usi vietati", facts: ["usecase.art5.c", "usecase.art5.d", "usecase.art5.e"],
    when: (F) => cDue(F) || dDue(F) || eDue(F),
    rows: [
      { id: "c", text: "Il punteggio tiene conto di come la persona si comporta in altri ambiti, per trattarla in modo diverso qui?", ...tri("usecase.art5.c"), when: (F) => cDue(F) },
      { id: "d", text: "Prevede se una persona commetterà un reato basandosi solo sul suo profilo o sul suo carattere?", ...tri("usecase.art5.d"), when: (F) => dDue(F) },
      { id: "e", text: "L'archivio dei volti è stato creato raccogliendo immagini da internet o da telecamere, senza scegliere le persone?", ...tri("usecase.art5.e"), when: (F) => eDue(F) },
    ] },
  { id: "Q-PRH-H", prio: 3.4, reask: true, kind: "single", text: "Serve a identificare persone a distanza e in tempo reale in luoghi pubblici per conto della polizia?", options: ["sì", "no", NS], facts: ["usecase.art5.h"], when: (F) => F["usecase.annexIII.1a"] === true && (F["osservabile.p1"] ?? []).some((x: string) => ["giustizia", "pubblico"].includes(x)) },
  { id: "Q-PRH-G", prio: 3.4, reask: true, kind: "single", text: "Serve a dedurre origine, opinioni, religione, orientamento sessuale o appartenenza sindacale?", options: ["sì", "no", NS], facts: ["usecase.art5.g"], when: (F) => F["usecase.annexIII.1b"] === true },
  { id: "Q-PRF-01", prio: 3.5, kind: "single", text: "Valuta o prevede qualcosa su singole persone (rendimento, affidabilità, comportamento)?", options: ["sì", "no", NS], facts: ["system.profiling"], when: (F) => pointTrue(F) },
  { id: "Q-63-01", prio: 3.6, kind: "single", text: "Che cosa fa il sistema nel lavoro della persona?", options: [], facts: ["usecase.art63Condition"], when: (F) => pointTrue(F) && F["system.profiling"] === false },
  { id: "Q-ROL-01", prio: 4, always: true, kind: "grid", text: "Chi l'ha fatto e chi lo usa?", facts: ["usecase.developedBy", "usecase.usedByTenant", "usecase.offeredToThirdParties", "usecase.underTenantName"],
    rows: [
      { id: "chi", text: "Chi l'ha costruito?", options: ["noi", "un'azienda per noi", "un fornitore, così com'è", "un fornitore, configurato da noi", NS], facts: ["usecase.developedBy"], map: (l) => { const v = ({ noi: "tenant", "un'azienda per noi": "commissioned", "un fornitore, così com'è": "vendor_product", "un fornitore, configurato da noi": "vendor_product_customised" } as any)[l]; return v ? { facts: { "usecase.developedBy": v }, unknown: [] } : { facts: {}, unknown: ["usecase.developedBy"] }; } },
      { id: "uso", text: "Chi lo userà?", options: ["solo noi", "noi e anche altri", "solo altri (lo vendiamo)", NS], facts: ["usecase.usedByTenant", "usecase.offeredToThirdParties"], map: (l) => l === "solo noi" ? { facts: { "usecase.usedByTenant": true, "usecase.offeredToThirdParties": false }, unknown: [] } : l === "noi e anche altri" ? { facts: { "usecase.usedByTenant": true, "usecase.offeredToThirdParties": true }, unknown: [] } : l.startsWith("solo altri") ? { facts: { "usecase.usedByTenant": false, "usecase.offeredToThirdParties": true }, unknown: [] } : { facts: {}, unknown: ["usecase.usedByTenant", "usecase.offeredToThirdParties"] } },
      { id: "nome", text: "Con quale nome lo vedono gli utenti?", options: ["il nostro", "quello del fornitore", NS], facts: ["usecase.underTenantName"], when: (F) => F["usecase.developedBy"] === "vendor_product_customised" || F["usecase.offeredToThirdParties"] === true || (["vendor_product"].includes(F["usecase.developedBy"]) && highCandidate(F)), map: (l) => (l === NS ? { facts: {}, unknown: ["usecase.underTenantName"] } : { facts: { "usecase.underTenantName": l === "il nostro" }, unknown: [] }) },
    ] },
  { id: "Q-ROL-04", prio: 4.1, kind: "multi", text: "Lo avete modificato rispetto a come ve lo dà il fornitore?", options: ["riaddestrato", "modificato in altro modo", "scopo diverso", "nessuna", NS], facts: ["usecase.retrainedOnOwnData", "usecase.substantialModification", "usecase.purposeDiffersFromVendor"], when: (F) => ["vendor_product", "vendor_product_customised"].includes(F["usecase.developedBy"]) && highCandidate(F) },
  { id: "Q-ROL-05", prio: 4.2, kind: "single", text: "Lo importate da fuori UE per rivenderlo o lo rivendete così com'è?", options: ["importiamo", "rivendiamo", "nessuna delle due"], facts: ["usecase.importsFromOutsideEu", "usecase.distributesThirdPartySystem"], when: (F) => F["usecase.offeredToThirdParties"] === true && F["usecase.developedBy"] !== "tenant" },
  { id: "Q-GPA-01", prio: 4.3, kind: "single", text: "Mettete a disposizione di altri un modello di uso generale che avete addestrato?", options: ["sì", "no", NS], facts: ["system.isGpaiModelProvider"], when: (F) => F["usecase.developedBy"] === "tenant" && F["usecase.offeredToThirdParties"] === true },
  { id: "Q-TRA-01", prio: 5, always: true, kind: "grid", text: "Come parla e che cosa crea", facts: ["system.interactsWithNaturalPersons", "usecase.externalFacing", "system.generatesSyntheticContent", "system.generatesDeepfake", "system.publishesTextPublicInterest"],
    rows: [
      { id: "parla", text: "Parla o scrive direttamente con persone?", options: ["sì, con persone esterne (clienti, cittadini…)", "sì, solo con colleghi", "no", NS], facts: ["system.interactsWithNaturalPersons", "usecase.externalFacing"], map: (l) => (l.startsWith("sì, con") ? { facts: { "system.interactsWithNaturalPersons": true, "usecase.externalFacing": true }, unknown: [] } : l.startsWith("sì, solo") ? { facts: { "system.interactsWithNaturalPersons": true, "usecase.externalFacing": false }, unknown: [] } : l === "no" ? { facts: { "system.interactsWithNaturalPersons": false, "usecase.externalFacing": false }, unknown: [] } : { facts: {}, unknown: ["system.interactsWithNaturalPersons"] }) },
      { id: "crea", text: "Crea contenuti?", options: ["testi", "immagini, audio o video", "entrambi", "no", NS], facts: ["system.generatesSyntheticContent"], map: (l) => (l === NS ? { facts: {}, unknown: ["system.generatesSyntheticContent"] } : { facts: { "system.generatesSyntheticContent": l !== "no", "usecase.createsMedia": l === "immagini, audio o video" || l === "entrambi", "usecase.createsText": l === "testi" || l === "entrambi",
        // deduzioni: niente immagini/audio/video → niente deepfake; niente testi → niente testi pubblicati
        ...(l === "testi" || l === "no" ? { "system.generatesDeepfake": false } : {}), ...(l === "immagini, audio o video" || l === "no" ? { "system.publishesTextPublicInterest": false, "usecase.outputsPublishedWithoutHumanReview": false } : {}) }, unknown: [] }) },
      { id: "realistici", text: "Immagini, audio o video realistici di persone, luoghi o fatti?", ...tri("system.generatesDeepfake"), when: (F) => F["usecase.createsMedia"] === true },
      { id: "pubblica", text: "Pubblicate quei testi per informare il pubblico?", options: ["sì, e una persona li rivede e ne risponde", "sì, senza revisione", "no", NS], facts: ["system.publishesTextPublicInterest"], when: (F) => F["usecase.createsText"] === true, map: (l) => (l === NS ? { facts: {}, unknown: ["system.publishesTextPublicInterest"] } : { facts: { "system.publishesTextPublicInterest": l !== "no", "usecase.outputsPublishedWithoutHumanReview": l === "sì, senza revisione" }, unknown: [] }) },
    ] },
  { id: "Q-DAT-01", prio: 6, always: true, kind: "multi", text: "Quali dati entrano nel sistema?", options: ["nessun dato su persone", "nomi, contatti, dati di lavoro o di studio", "immagini, video o registrazioni della voce di persone", "salute, biometria, opinioni, origine…", "condanne o reati", NS], facts: ["system.personalData", "system.specialCategories", "system.criminalData", "system.biometricInputs"] },
  // R3-03: controllo non bloccante quando non è indicata nessuna persona. Ufficio sempre; «cambia per persona» se entrano dati di
  // persone o l'ufficio lavora su persone. «Sì» ⇒ si ripete Q-PER-01 (CHK-PER1).
  { id: "CHK-PER", prio: 6.05, kind: "grid", text: "Due cose per capire meglio", facts: ["usecase.office", "usecase.resultVariesByPerson"],
    when: (F) => soloNessuno(F),
    rows: [
      { id: "ufficio", text: "Quale ufficio o funzione lo usa soprattutto?", options: Object.values(UFFICI), facts: ["usecase.office"], map: (l) => { const k = Object.keys(UFFICI).find((x) => (UFFICI as any)[x] === l || x === l); return k ? { facts: { "usecase.office": k }, unknown: [] } : { facts: {}, unknown: ["usecase.office"] }; } },
      { id: "cambia", text: "Il risultato cambia a seconda della persona a cui si riferiscono i dati? Per esempio ordina, assegna, sceglie o valuta pratiche, domande, chiamate o account di qualcuno", ...tri("usecase.resultVariesByPerson"), when: (F) => F["system.personalData"] === true || UFFICI_PERSONE.includes(F["usecase.office"]) },
    ] },
  { id: "CHK-PER1", prio: 6.06, kind: "multi", text: "Allora il risultato riguarda persone, anche se lavora su pratiche, domande, chiamate o account: chi sono?", options: Object.values(P1), facts: ["osservabile.p1"], reask: true, when: (F) => F["usecase.resultVariesByPerson"] === true && soloNessuno(F) },
  // K-02 (R-11 v0.3): coerenza tra due risposte di fatto, senza parole del racconto
  { id: "CHK-DAT", prio: 6.1, reask: true, kind: "multi", text: "Hai indicato che il sistema produce un risultato su persone precise. Quali dati su di loro entrano nel sistema?", options: ["nessun dato su persone", "nomi, contatti, dati di lavoro o di studio", "salute, biometria, opinioni, origine…", "condanne o reati", NS], facts: ["system.personalData", "system.specialCategories", "system.criminalData"],
    when: (F) => F["system.personalData"] === false && (F["osservabile.p1"] ?? []).some((x: string) => PERSONE.includes(x)) && !((F["osservabile.p2"] ?? []).every((x: string) => x === "aggregato")) },
  { id: "Q-DAT-02", prio: 6.2, kind: "grid", text: "Sui dati delle persone", facts: ["system.largeScale", "system.solelyAutomatedDecisionLegalEffects", "usecase.dataProcessedOnBehalfOf"], when: (F) => F["system.personalData"] === true,
    rows: [
      { id: "quanti", text: "Riguarda molte persone (una regione, tutta Italia)?", ...tri("system.largeScale"), when: (F) => F["system.specialCategories"] === true || F["system.criminalData"] === true || F["system.profiling"] === true },
      { id: "automatico", text: "Ci sono casi in cui il risultato vale senza che una persona lo guardi?", ...tri("system.solelyAutomatedDecisionLegalEffects"), when: (F) => F["system.affectsNaturalPersons"] === true },
      { id: "perchi", text: "Li trattate per voi o per conto dei clienti?", options: ["per noi", "per conto dei clienti", NS], facts: ["usecase.dataProcessedOnBehalfOf"], when: (F) => F["usecase.offeredToThirdParties"] === true, map: (l) => (l === NS ? { facts: {}, unknown: ["usecase.dataProcessedOnBehalfOf"] } : { facts: { "usecase.dataProcessedOnBehalfOf": l === "per noi" ? "self" : "clients" }, unknown: [] }) },
    ] },
  { id: "Q-LAV-01", prio: 7, kind: "grid", text: "Sul lavoro dei dipendenti", facts: ["system.enablesRemoteMonitoringOfWorkers", "system.affectsWorkOrganisation"], when: (F) => (F["osservabile.p1"] ?? []).includes("dipendenti"),
    rows: [
      { id: "controllo", text: "Permette di vedere che cosa fa un singolo dipendente, quanto lavora, come?", ...tri("system.enablesRemoteMonitoringOfWorkers") },
      { id: "organizzazione", text: "Cambia ritmi, turni, compiti o carichi di lavoro?", ...tri("system.affectsWorkOrganisation") },
    ] },
];
export const byId3 = (id: string) => BANK3.find((q) => q.id === id);
// Fatti rimandati (non chiesti in conversazione, diventano attività di chiarimento): R-06 / N-v3
export const RIMANDATI: Record<string, string> = { "system.usesExternalProcessor": "Acquisti (dal contratto: il fornitore vede o conserva i dati?)", "system.thirdCountryTransfer": "Acquisti (dal contratto del fornitore)", "system.logsUnderTenantControl": "IT", "system.deployerControlsInputData": "responsabile del progetto (tappa 2)", "usecase.vendorTrainsOnTenantData": "Acquisti (condizioni del fornitore)", "usecase.vendorAlreadyAssessed": "piattaforma (registro fornitori)", "usecase.existingLegalBasis": "Compliance (privacy)" };
