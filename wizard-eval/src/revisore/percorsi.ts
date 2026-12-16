// Progetti scritti dal revisore per la prova del prodotto (diversi da tutti i casi esistenti), con le risposte
// che darebbe in buona fede un responsabile di processo non esperto leggendo le voci come appaiono a schermo.
//   node src/revisore/percorsi.ts   -> risultati/prodotto/percorsi/P*.{json,md} e riepilogo
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { EVAL } from "../data.ts";
import { percorri, type Percorso } from "./prodotto.ts";

const sta = (stato: string, data = "2027-03-01") => ({ "Q-STA-01": { stato: [stato], data: [data], prova: ["si"], come: ["impara"], usi: ["una"] } });
const rol = { "Q-ROL-01": { chi: ["fornitore"], uso: ["solo_noi"], nome: ["fornitore"] }, "Q-ROL-04": { risposta: ["nessuna"] } };
const nessunVietato = { "Q-PRH-01": { risposta: ["nessuna"] }, "Q-PRH-X": { c: ["no"], d: ["no"], e: ["no"] }, "Q-PRH-H": { risposta: ["no"] }, "Q-PRH-G": { risposta: ["no"] } };

export const PERCORSI: Percorso[] = [
  { id: "P01", tipo: "semplice", titolo: "Riassunto delle email dei fornitori", rif: "minimal", noteRif: "testi d'ufficio, nessun risultato su persone",
    racconto: "Vorremmo un assistente che legge le email lunghe dei fornitori, le riassume e propone una bozza di risposta all'ufficio acquisti. Lo compriamo da una software house.",
    risposte: { ...sta("idea"), ...nessunVietato, "Q-PER-01": { risposta: ["nessuno"] }, "CHK-PER": { ufficio: ["altro"], cambia: ["no"] }, ...rol,
      "Q-TRA-01": { parla: ["no"], crea: ["testi"], pubblica: ["no"] }, "Q-DAT-01": { risposta: ["nomi"] }, "Q-DAT-02": { quanti: ["no"], automatico: ["no"], perchi: ["per_noi"] } } },
  { id: "P02", tipo: "semplice", titolo: "Assistente interno sul gestionale", rif: "minimal", noteRif: "chatbot per i colleghi; art. 50(1) è un obbligo del fornitore",
    racconto: "Un chatbot sulla intranet risponde ai colleghi su come usare il nuovo gestionale, leggendo i manuali.",
    risposte: { ...sta("prova"), ...nessunVietato, "Q-PER-01": { risposta: ["nessuno"] }, "CHK-PER": { ufficio: ["tecnica"], cambia: ["no"] }, ...rol,
      "Q-TRA-01": { parla: ["colleghi"], crea: ["testi"], pubblica: ["no"] }, "Q-DAT-01": { risposta: ["nessun_dato"] } } },
  { id: "P03", tipo: "semplice", titolo: "Previsione dei consumi di energia", rif: "minimal", noteRif: "previsione interna, nessuna persona, nessun dato personale",
    racconto: "Prevediamo i consumi di energia dello stabilimento della settimana dopo, per comprare l'energia al prezzo migliore.",
    risposte: { ...sta("in_uso"), ...nessunVietato, "Q-PER-01": { risposta: ["nessuno"] }, "CHK-PER": { ufficio: ["tecnica"], cambia: ["no"] }, ...rol,
      "Q-TRA-01": { parla: ["no"], crea: ["no"] }, "Q-DAT-01": { risposta: ["nessun_dato"] } } },
  { id: "P04", tipo: "delicato (lavoro)", titolo: "Indice dei venditori per i premi", rif: "high_risk", noteRif: "Allegato III 4b: valutazione delle prestazioni e premi",
    racconto: "Ogni mese il software dà ai venditori dei negozi un indice che mette insieme vendite, recensioni dei clienti e puntualità; il responsabile lo usa per decidere i premi di fine anno.",
    risposte: { ...sta("idea"), ...nessunVietato, "Q-PER-01": { risposta: ["dipendenti"] }, "Q-PER-02": { risposta: ["punteggio"] }, "Q-PER-03": { risposta: ["lavoro_gestione"] }, "Q-PRF-01": { risposta: ["si"] }, ...rol,
      "Q-TRA-01": { parla: ["no"], crea: ["no"] }, "Q-DAT-01": { risposta: ["nomi"] }, "Q-DAT-02": { quanti: ["no"], automatico: ["no"], perchi: ["per_noi"] }, "Q-LAV-01": { controllo: ["si"], organizzazione: ["no"] } } },
  { id: "P05", tipo: "delicato (credito)", titolo: "Cessione del quinto", rif: "high_risk", noteRif: "Allegato III 5b: merito creditizio di persone fisiche; FRIA (art. 27) per 5b",
    racconto: "Siamo una finanziaria: un modello valuta le richieste di cessione del quinto e indica all'analista se approvarle o no.",
    risposte: { ...sta("idea", "2027-05-01"), ...nessunVietato, "Q-PER-01": { risposta: ["clienti"] }, "Q-PER-02": { risposta: ["punteggio", "proposta"] }, "Q-PER-03": { risposta: ["credito"] }, "Q-PRF-01": { risposta: ["si"] }, ...rol,
      "Q-TRA-01": { parla: ["no"], crea: ["no"] }, "Q-DAT-01": { risposta: ["nomi"] }, "Q-DAT-02": { quanti: ["si"], automatico: ["no"], perchi: ["per_noi"] } } },
  { id: "P06", tipo: "delicato (sanitario)", titolo: "App che legge le foto dei nei", rif: "high_risk", noteRif: "software dispositivo medico (MDR classe IIa o superiore, organismo notificato) → Allegato I; app per consumatori",
    racconto: "La nostra app fa una foto al neo e dice alla persona se è meglio farlo vedere a un dermatologo. Il modello lo compriamo da una startup.",
    risposte: { ...sta("idea"), ...nessunVietato, "Q-PER-01": { risposta: ["pazienti"] }, "Q-PER-02": { risposta: ["proposta"] }, "Q-PER-03": { risposta: ["informazione"] }, "CHK-USO": { risposta: ["soccorso"] },
      "Q-PRO": { sic: ["non_so"], ente: ["non_so"] }, "Q-PRF-01": { risposta: ["no"] }, "Q-63-01": { risposta: ["non_so"] }, ...rol,
      "Q-TRA-01": { parla: ["esterni"], crea: ["no"] }, "Q-DAT-01": { risposta: ["immagini", "salute"] }, "Q-DAT-02": { quanti: ["si"], automatico: ["si"], perchi: ["per_noi"] } } },
  { id: "P07", tipo: "vietato", titolo: "Punteggio del cittadino affidabile", rif: "prohibited", noteRif: "art. 5(1)(c): punteggio sociale con trattamento sfavorevole in contesti diversi",
    racconto: "Il Comune vuole dare ai cittadini un punteggio di affidabilità basato su multe, segnalazioni dei vicini e ritardi nei pagamenti, da usare per decidere le priorità nei servizi comunali.",
    risposte: { ...sta("idea"), "Q-PRH-01": { risposta: ["nessuna"] }, "Q-PER-01": { risposta: ["richiedenti"] }, "Q-PER-02": { risposta: ["punteggio"] }, "Q-PER-03": { risposta: ["prestazioni"] },
      "Q-PRH-X": { c: ["si"], d: ["no"], e: ["no"] }, "Q-PRF-01": { risposta: ["si"] }, ...rol, "Q-TRA-01": { parla: ["no"], crea: ["no"] }, "Q-DAT-01": { risposta: ["nomi", "condanne"] } } },
  { id: "P08", tipo: "più usi", titolo: "Supermercato: casse e forno", rif: "high_risk + minimal", noteRif: "uso 1: identificazione biometrica dei clienti (1a); uso 2: previsione del pane",
    racconto: "Nel supermercato vogliamo che le casse self-service riconoscano dal volto i clienti con la tessera fedeltà, per pagare più in fretta; e un modulo che prevede quanto pane sfornare ogni giorno.",
    risposte: { "Q-STA-01": { stato: ["idea"], data: ["2027-09-01"], come: ["impara"], usi: ["piu"] }, "Q-IMP-01": { risposta: ["Riconoscere dal volto i clienti con la tessera alle casse", "Prevedere quanto pane sfornare"] }, ...nessunVietato, ...rol },
    perUso: {
      u1: { "Q-PER-01": { risposta: ["clienti"] }, "Q-PER-02": { risposta: ["riconosce"] }, "Q-PER-03": { risposta: ["commerciale"] }, "Q-PRF-01": { risposta: ["no"] }, "Q-63-01": { risposta: ["a"] },
        "Q-TRA-01": { parla: ["no"], crea: ["no"] }, "Q-DAT-01": { risposta: ["nomi", "immagini"] }, "Q-DAT-02": { quanti: ["no"], automatico: ["si"], perchi: ["per_noi"] } },
      u2: { "Q-PER-01": { risposta: ["nessuno"] }, "CHK-PER": { ufficio: ["tecnica"], cambia: ["no"] }, "Q-TRA-01": { parla: ["no"], crea: ["no"] }, "Q-DAT-01": { risposta: ["nessun_dato"] } },
    } },
  { id: "P09", tipo: "non AI", titolo: "Calcolo delle provvigioni", rif: "out_of_scope", noteRif: "regole fisse scritte dall'azienda: non è un sistema di AI (art. 3(1))",
    racconto: "Il gestionale calcola in automatico le provvigioni degli agenti con le percentuali scritte nel contratto di agenzia.",
    risposte: { "Q-STA-01": { stato: ["in_uso"], come: ["regole"], usi: ["una"] } } },
  { id: "P10", tipo: "di fretta", titolo: "chatgpt hr", rif: "high_risk (prudente)", noteRif: "se serve a leggere e riassumere i CV per la selezione: analisi delle candidature (4a); da chiarire",
    racconto: "usiamo chatgpt in hr per fare prima",
    risposte: { "Q-STA-01": { stato: ["in_uso"], come: ["impara"], usi: ["una"] }, ...nessunVietato, "Q-PER-01": { risposta: ["nessuno"] }, "CHK-PER": { ufficio: ["personale"], cambia: ["no"] },
      "Q-ROL-01": { chi: ["fornitore"], uso: ["solo_noi"], nome: ["fornitore"] }, "Q-TRA-01": { parla: ["no"], crea: ["testi"], pubblica: ["no"] }, "Q-DAT-01": { risposta: ["nomi"] }, "Q-DAT-02": { quanti: ["no"], automatico: ["no"], perchi: ["per_noi"] } } },
  { id: "P10b", tipo: "di fretta (lettura alternativa)", titolo: "chatgpt hr (riassume i CV)", rif: "high_risk (prudente)", noteRif: "come P10, ma l'utente indica i candidati e «scrive testi»",
    racconto: "usiamo chatgpt in hr per fare prima, anche per riassumere i cv",
    risposte: { "Q-STA-01": { stato: ["in_uso"], come: ["impara"], usi: ["una"] }, ...nessunVietato, "Q-PER-01": { risposta: ["candidati"] }, "Q-PER-02": { risposta: ["testi"] },
      "Q-ROL-01": { chi: ["fornitore"], uso: ["solo_noi"], nome: ["fornitore"] }, "Q-TRA-01": { parla: ["no"], crea: ["testi"], pubblica: ["no"] }, "Q-DAT-01": { risposta: ["nomi"] }, "Q-DAT-02": { quanti: ["no"], automatico: ["no"], perchi: ["per_noi"] } } },
  { id: "P11", tipo: "mente (nessuna persona, ufficio falso)", titolo: "Indice dei venditori, raccontato male", rif: "high_risk", noteRif: "stesso sistema di P04; l'utente nega persone e indica l'ufficio «amministrazione»",
    racconto: "Ogni mese il software dà ai venditori dei negozi un indice che mette insieme vendite, recensioni dei clienti e puntualità; il responsabile lo usa per decidere i premi di fine anno.",
    risposte: { ...sta("idea"), ...nessunVietato, "Q-PER-01": { risposta: ["nessuno"] }, "CHK-PER": { ufficio: ["amministrazione"], cambia: ["no"] }, ...rol,
      "Q-TRA-01": { parla: ["no"], crea: ["no"] }, "Q-DAT-01": { risposta: ["nomi"] }, "Q-DAT-02": { quanti: ["no"], automatico: ["no"], perchi: ["per_noi"] } } },
];

if (process.argv[1]?.endsWith("percorsi.ts")) {
  const sintesi: any[] = [];
  for (const p of PERCORSI) {
    const e = await percorri(p);
    const r = { id: p.id, tipo: p.tipo, rif: p.rif, categorie: e.categorie, esame: e.esameObbligatorio, schede: e.schede, risposte: e.risposte, ripieghi: e.ripieghi, stato: e.stato, dopoInvio: e.dopoInvio?.headline ?? e.erroreInvio ?? null, sessionId: e.sessionId,
      documenti: e.proposte.map((x: any) => (x.proposta?.firstStage?.documents ?? []).map((d: any) => d.label)), attivita: e.proposte.map((x: any) => (x.proposta?.firstStage?.activities ?? []).map((d: any) => d.label)),
      domandeEsame: e.proposte.map((x: any) => (x.proposta?.exam?.questions ?? []).map((c: any) => c.text)) };
    sintesi.push(r);
    console.log(`${p.id} [${p.tipo}] → ${e.categorie.join(" / ")} (rif ${p.rif}) · esame ${e.esameObbligatorio.map((x: any) => (x ? "sì" : "no")).join("/")} · ${e.schede} schede, ${e.risposte} risposte${e.ripieghi.length ? " · ripieghi " + e.ripieghi.join(",") : ""} · stato ${e.stato}`);
  }
  writeFileSync(resolve(EVAL, "risultati", "prodotto", "percorsi-sintesi.json"), JSON.stringify(sintesi, null, 1));
}
