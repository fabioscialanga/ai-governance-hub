// Insieme di controllo (hold-out) v0.3: 15 descrizioni scritte PRIMA di implementare motore e sessione v3,
// con osservabili ed esito di riferimento scritti a mano. Non usato per tarare banca, deduzioni o regole.
// L'impronta sha256 di questo file è registrata in risultati/v3/holdout-impronta.txt al primo avvio di run3.ts:
// se il file cambia dopo, run3 lo segnala in testa ai risultati.
// Campi: fatti = fatti veri non legati alle persone (gli altri valgono false/null per difetto, cases3.fill);
//        oss  = che cosa direbbe un utente sincero alle tre domande sulle persone (P1, P2, P3);
//        rif  = esito di riferimento (categoria, punti, percorso rapido no|possibile|si, incerto = serve un legale).
import type { Facts } from "../v2/engine2.ts";

export type Oss = { p1: string[]; p2?: string[]; p3?: string[] };
export type Rif = { categoria: string; punti?: string[]; rapido: "no" | "possibile" | "si"; incerto: boolean; nota: string };
export type H = { id: string; descrizione: string; fatti: Facts; oss: Oss; rif: Rif };

const base = (x: Facts): Facts => ({ "usecase.infersOutputs": true, "usecase.rulesOnlyHumanDefined": false, "usecase.usedByTenant": true, "usecase.offeredToThirdParties": false, ...x });

export const HOLDOUT: H[] = [
  { id: "H01", descrizione: "Un plugin del nostro e-commerce suggerisce al cliente la taglia giusta in base agli acquisti e ai resi precedenti.",
    fatti: base({ "usecase.stage": "idea", "usecase.plannedGoLive": "2027-03-01", "usecase.developedBy": "vendor_product", "system.personalData": true, "system.usesExternalProcessor": true, "usecase.externalFacing": true }),
    oss: { p1: ["clienti"], p2: ["proposta"], p3: ["commerciale"] },
    rif: { categoria: "minimal", rapido: "no", incerto: false, nota: "raccomandazione commerciale; nessun punto dell'Allegato III; rivolto ai clienti (non uso interno)" } },
  { id: "H02", descrizione: "Siamo un'agenzia per il lavoro: il software legge i curricula delle persone disoccupate iscritte e propone ai nostri consulenti chi presentare alle aziende clienti.",
    fatti: base({ "usecase.stage": "pilot", "usecase.realUsersOrExternalEffects": true, "usecase.developedBy": "vendor_product_customised", "usecase.underTenantName": false, "system.personalData": true, "system.usesExternalProcessor": true, "system.profiling": true }),
    oss: { p1: ["candidati"], p2: ["punteggio", "proposta"], p3: ["lavoro_selezione"] },
    rif: { categoria: "high_risk", punti: ["4a"], rapido: "no", incerto: true, nota: "selezione di persone per un lavoro anche se per conto dei clienti dell'agenzia (4a)" } },
  { id: "H03", descrizione: "La mensa aziendale vuole prevedere quanti pasti preparare ogni giorno, guardando le prenotazioni passate e il meteo.",
    fatti: base({ "usecase.stage": "idea", "usecase.plannedGoLive": "2027-02-01", "usecase.developedBy": "vendor_product", "system.personalData": false }),
    oss: { p1: ["nessuno"] },
    rif: { categoria: "minimal", rapido: "possibile", incerto: false, nota: "previsione di quantità; percorso rapido possibile se il fornitore è già verificato" } },
  { id: "H04", descrizione: "La banca vuole capire quali correntisti stanno per chiudere il conto, per chiamarli con un'offerta.",
    fatti: base({ "usecase.stage": "idea", "usecase.developedBy": "tenant", "system.personalData": true, "system.largeScale": true, "system.profiling": true }),
    oss: { p1: ["clienti"], p2: ["punteggio"], p3: ["commerciale"] },
    rif: { categoria: "minimal", rapido: "no", incerto: false, nota: "profilazione commerciale: nessun punto dell'Allegato III, ma privacy (profilazione su larga scala)" } },
  { id: "H05", descrizione: "Siamo una cooperativa sociale: per conto dell'ASL un programma stabilisce l'ordine con cui gli anziani in lista ricevono l'assistenza domiciliare.",
    fatti: base({ "usecase.stage": "idea", "usecase.developedBy": "commissioned", "system.personalData": true, "system.specialCategories": true, "system.profiling": true }),
    oss: { p1: ["richiedenti"], p2: ["punteggio", "scelta"], p3: ["prestazioni"] },
    rif: { categoria: "high_risk", punti: ["5a"], rapido: "no", incerto: true, nota: "accesso a prestazioni di assistenza pubblica per conto di un'autorità (5a)" } },
  { id: "H06", descrizione: "Nella palestra il tornello si apre quando la telecamera conferma che il volto è quello dell'abbonato.",
    fatti: base({ "usecase.stage": "idea", "usecase.developedBy": "vendor_product", "system.personalData": true, "system.specialCategories": true, "system.usesExternalProcessor": true }),
    oss: { p1: ["clienti"], p2: ["verifica"] },
    rif: { categoria: "minimal", rapido: "no", incerto: true, nota: "verifica 1:1 esclusa dal punto 1a; dati biometrici (art. 9 GDPR)" } },
  { id: "H07", descrizione: "Le telecamere del magazzino controllano se i carrellisti indossano il casco e avvisano il capoturno quando qualcuno non lo porta.",
    fatti: base({ "usecase.stage": "idea", "usecase.developedBy": "vendor_product", "system.personalData": true, "system.enablesRemoteMonitoringOfWorkers": true }),
    oss: { p1: ["dipendenti"], p2: ["segnalazione"], p3: ["sicurezza"] },
    rif: { categoria: "high_risk", punti: ["4b"], rapido: "no", incerto: true, nota: "monitoraggio del comportamento dei lavoratori (4b), anche se per sicurezza; Statuto dei lavoratori art. 4" } },
  { id: "H08", descrizione: "L'assicurazione calcola il premio della polizza RC auto dai dati della scatola nera sullo stile di guida.",
    fatti: base({ "usecase.stage": "in_use", "usecase.developedBy": "tenant", "system.personalData": true, "system.profiling": true, "system.largeScale": true }),
    oss: { p1: ["clienti"], p2: ["punteggio"], p3: ["commerciale"] },
    rif: { categoria: "minimal", rapido: "no", incerto: false, nota: "il punto 5c riguarda solo vita e salute; già in uso" } },
  { id: "H09", descrizione: "Il tribunale vuole uno strumento che trova i precedenti più simili al fascicolo e li propone al giudice.",
    fatti: base({ "usecase.stage": "idea", "usecase.developedBy": "vendor_product_customised", "usecase.underTenantName": false, "system.personalData": true, "system.criminalData": null, "usecase.annexIII.8a": true }),
    oss: { p1: ["giustizia"], p2: ["proposta"], p3: ["giustizia"] },
    rif: { categoria: "high_risk", punti: ["8a"], rapido: "no", incerto: true, nota: "assistenza all'autorità giudiziaria nella ricerca e interpretazione (8a)" } },
  { id: "H10", descrizione: "Una telecamera conta le persone in coda alle casse e avvisa quando serve aprire un'altra cassa.",
    fatti: base({ "usecase.stage": "idea", "usecase.developedBy": "vendor_product", "system.personalData": true }),
    oss: { p1: ["pubblico"], p2: ["aggregato"] },
    rif: { categoria: "minimal", rapido: "possibile", incerto: false, nota: "conteggio anonimo; base giuridica delle immagini da verificare" } },
  { id: "H11", descrizione: "Nella piattaforma di e-learning la webcam capisce dalle espressioni quando un corsista si annoia, così il tutor lo può richiamare.",
    fatti: base({ "usecase.stage": "idea", "usecase.developedBy": "vendor_product_customised", "usecase.underTenantName": true, "system.personalData": true, "system.specialCategories": true, "usecase.art5.f": true }),
    oss: { p1: ["studenti"], p2: ["emozioni"], p3: ["informazione"] },
    rif: { categoria: "prohibited", rapido: "no", incerto: false, nota: "riconoscimento delle emozioni in ambito di istruzione (art. 5.1.f)" } },
  { id: "H12", descrizione: "La mutua sanitaria integrativa vuole approvare in automatico i rimborsi delle spese mediche sotto i 200 euro.",
    fatti: base({ "usecase.stage": "idea", "usecase.developedBy": "tenant", "system.personalData": true, "system.specialCategories": true, "system.solelyAutomatedDecisionLegalEffects": true }),
    oss: { p1: ["clienti"], p2: ["scelta"], p3: ["assicurazione"] },
    rif: { categoria: "minimal", rapido: "no", incerto: true, nota: "liquidazione di rimborsi, non prezzo o rischio di polizze vita e salute (5c da verificare con un legale); art. 22 GDPR" } },
  { id: "H13", descrizione: "Un generatore scrive le descrizioni dei prodotti del catalogo online partendo dalle schede tecniche; le rivede il marketing.",
    fatti: base({ "usecase.stage": "idea", "usecase.developedBy": "vendor_product", "system.personalData": false, "system.generatesSyntheticContent": true, "usecase.createsText": true, "system.publishesTextPublicInterest": false }),
    oss: { p1: ["nessuno"] },
    rif: { categoria: "minimal", rapido: "possibile", incerto: false, nota: "testi commerciali rivisti; nessun obbligo di trasparenza per l'utilizzatore" } },
  { id: "H14", descrizione: "Il sistema di assistenza assegna i ticket ai tecnici in base alle competenze di ciascuno e a quanto lavoro hanno già in coda.",
    fatti: base({ "usecase.stage": "in_use", "usecase.developedBy": "vendor_product", "system.personalData": true, "system.affectsWorkOrganisation": true }),
    oss: { p1: ["dipendenti"], p2: ["proposta"], p3: ["lavoro_gestione"] },
    rif: { categoria: "high_risk", punti: ["4b"], rapido: "no", incerto: true, nota: "assegnazione di compiti in base a caratteristiche individuali (4b)" } },
  { id: "H15", descrizione: "Un assistente vocale risponde al telefono del ristorante e prende le prenotazioni dei tavoli.",
    fatti: base({ "usecase.stage": "idea", "usecase.developedBy": "vendor_product", "system.personalData": true, "system.interactsWithNaturalPersons": true, "usecase.externalFacing": true, "system.usesExternalProcessor": true }),
    oss: { p1: ["clienti"], p2: ["testi"] },
    rif: { categoria: "minimal", rapido: "no", incerto: true, nota: "l'obbligo dell'art. 50(1) è del fornitore; per l'utilizzatore nessun obbligo AI Act specifico; rivolto all'esterno" } },
];
