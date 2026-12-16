// Banca delle domande ricostruita da 01-conversazione.md §4, con:
//  - la corrispondenza deterministica risposta -> fatti (lato server, come 01 §7 punto 2);
//  - la scelta delle risposte da parte dell'utente simulato a partire dai fatti attesi del caso.
// I testi sono quelli del progetto (abbreviati dove il progetto li lascia aperti).
import { POINTS, ART5, type Facts } from "./engine.ts";

export type Answer = { labels: string[]; facts: Facts; unknownFacts: string[] };
export type Q = {
  id: string;
  prio: number; // 01 §5.1
  phase: number; // ordine F5->F9 a parità
  always?: boolean;
  multi?: boolean;
  text: string;
  options: string[];
  facts: string[]; // fatti che la domanda stabilisce
  when?: (F: Facts, s: BankState) => boolean;
  trigger?: boolean; // la colonna «Quando» di 01 §4 fa partire la domanda anche se i suoi fatti non risultano decisivi
  map: (labels: string[], F: Facts, s: BankState) => Answer; // risposta -> fatti
  pick: (E: Facts, c: SimCase, s: BankState) => string[]; // utente simulato
};
export type BankState = { openAreas: Set<string>; askedQ: Set<string>; multiImp: boolean };
export type SimCase = { mandatory: string[]; nImpieghi: number };

const NS = "Non lo so";
const known = (v: any) => v !== undefined && v !== null;
// L'utente simulato risponde dai fatti attesi; una chiave assente è trattata come «no» (stessa ipotesi
// con cui sono stati generati gli esiti attesi dei casi: vedi risultati/l0-*.json). null => «non lo so».
const ev = (E: Facts, k: string, absent: any = false) => (k in E ? E[k] : absent);

function boolQ(id: string, prio: number, phase: number, text: string, key: string, extra: Partial<Q> = {}): Q {
  return {
    id, prio, phase, text, options: ["Sì", "No", NS], facts: [key],
    map: (l) => (l[0] === "Sì" ? { labels: l, facts: { [key]: true }, unknownFacts: [] } : l[0] === "No" ? { labels: l, facts: { [key]: false }, unknownFacts: [] } : { labels: l, facts: {}, unknownFacts: [key] }),
    pick: (E) => { const v = ev(E, key); return [v === true ? "Sì" : v === false ? "No" : NS]; },
    ...extra,
  };
}

export const AREAS = [
  { key: "lavoro", label: "scegliere o valutare candidati, o decidere su dipendenti (compiti, turni, valutazioni, promozioni, licenziamenti)", points: ["4a", "4b"], extra: [] as string[], sub: "Q-SEN-LAV" },
  { key: "credito", label: "decidere su prestiti, mutui, affidabilità economica di persone, o prezzi e rischi di assicurazioni vita e salute", points: ["5b", "5c"], extra: [], sub: "Q-SEN-CRE" },
  { key: "istruzione", label: "ammettere, valutare o sorvegliare studenti o partecipanti a corsi", points: ["3a", "3b", "3c", "3d"], extra: [], sub: "Q-SEN-IST" },
  { key: "servizi", label: "decidere chi riceve prestazioni o servizi pubblici, o gestire chiamate di emergenza", points: ["5a", "5d"], extra: [], sub: "Q-SEN-SER" },
  { key: "biometria", label: "riconoscere persone da volto, voce o altri tratti, o capire emozioni o caratteristiche personali", points: ["1a", "1b", "1c"], extra: ["system.emotionRecognitionOrBiometricCategorisation"], sub: "Q-SEN-BIO" },
  { key: "prodotti", label: "far parte della sicurezza di macchine, dispositivi medici o altri prodotti regolati", points: [], extra: ["usecase.annexIProductOrSafetyComponent"], sub: "Q-SEN-PRO" },
  { key: "infrastrutture", label: "gestire reti di energia, acqua, gas, traffico o reti digitali essenziali", points: ["2"], extra: [], sub: "Q-SEN-INF" },
  { key: "giustizia", label: "attività di polizia, giustizia, frontiere o elezioni", points: POINTS.filter((p) => /^[678]/.test(p)), extra: [], sub: "Q-SEN-GIU" },
];
const areaKeys = (a: (typeof AREAS)[number]) => a.points.map((p) => "usecase.annexIII." + p).concat(a.extra);

const ART5_PLAIN: Record<string, string> = {
  a: "influenzare le persone con tecniche subliminali, manipolative o ingannevoli che causano un danno",
  b: "sfruttare vulnerabilità dovute a età, disabilità o situazione sociale o economica",
  c: "dare punteggi sociali alle persone che portano a trattamenti sfavorevoli",
  d: "prevedere il rischio che una persona commetta reati solo dalla profilazione o dalla personalità",
  e: "creare banche dati di volti raccogliendo immagini in modo non mirato da internet o telecamere",
  f: "capire le emozioni delle persone sul luogo di lavoro o a scuola",
  g: "classificare persone da dati biometrici per dedurne origine, opinioni, religione, orientamento sessuale",
  h: "identificare persone a distanza e in tempo reale in luoghi pubblici per attività di polizia",
  ba: "generare immagini intime di persone reali senza consenso",
  bb: "generare materiale pedopornografico",
};

// Sotto-domanda d'area: opzioni -> punti veri; i punti dell'area non scelti diventano falsi.
function areaSub(id: string, text: string, areaKey: string, opts: { label: string; set: Facts }[]): Q {
  const area = AREAS.find((a) => a.key === areaKey)!;
  return {
    id, prio: 4, phase: 0, multi: true, trigger: true, text, options: opts.map((o) => o.label).concat(["nessuna di queste", NS]),
    facts: areaKeys(area).concat(opts.flatMap((o) => Object.keys(o.set)).filter((k) => !k.startsWith("usecase.annexIII."))),
    when: (_F, s) => s.openAreas.has(areaKey),
    map: (l) => {
      if (l.includes(NS)) return { labels: l, facts: {}, unknownFacts: areaKeys(area) };
      const f: Facts = {};
      for (const k of areaKeys(area)) f[k] = false;
      for (const o of opts) if (l.includes(o.label)) Object.assign(f, o.set);
      return { labels: l, facts: f, unknownFacts: [] };
    },
    pick: (E) => {
      const ks = areaKeys(area);
      if (ks.length && ks.every((k) => k in E && E[k] === null)) return [NS];
      // per ogni punto vero nei fatti attesi, la prima opzione che lo stabilisce
      const chosen: string[] = [];
      for (const k of ks) if (E[k] === true) { const o = opts.find((x) => x.set[k] === true); if (o && !chosen.includes(o.label)) chosen.push(o.label); }
      return chosen.length ? chosen : ["nessuna di queste"];
    },
  };
}

export const BANK: Q[] = [
  {
    id: "Q-STA-01", prio: 6, phase: 9, always: true, text: "A che punto siete? E quando pensate di partire (mese o data)?",
    options: ["è un'idea", "lo stiamo provando", "è già in uso"], facts: ["usecase.stage", "usecase.plannedGoLive"],
    map: (l) => {
      const st = l[0] === "è un'idea" ? "idea" : l[0] === "lo stiamo provando" ? "pilot" : l[0] === "è già in uso" ? "in_use" : null;
      const f: Facts = {}; const u: string[] = [];
      if (st) f["usecase.stage"] = st; else u.push("usecase.stage");
      const d = l.find((x) => /^\d{4}-\d{2}-\d{2}$/.test(x));
      if (d) f["usecase.plannedGoLive"] = d; else u.push("usecase.plannedGoLive");
      return { labels: l, facts: f, unknownFacts: u };
    },
    pick: (E) => {
      const st = E["usecase.stage"];
      const l = [st === "idea" ? "è un'idea" : st === "pilot" ? "lo stiamo provando" : st === "in_use" ? "è già in uso" : NS];
      if (E["usecase.plannedGoLive"]) l.push(E["usecase.plannedGoLive"]); else l.push("data di avvio: non lo so");
      return l;
    },
  },
  boolQ("Q-STA-02", 6, 9, "Durante la prova lo usano persone vere o ha effetti su clienti, dipendenti o altri?", "usecase.realUsersOrExternalEffects", { when: (F) => F["usecase.stage"] === "pilot", trigger: true }),
  {
    id: "Q-AI-01", prio: 2, phase: 0, always: true,
    text: "Come arriva ai risultati? Per esempio: ha imparato da esempi o dati, usa un modello di linguaggio come quelli delle chat, oppure segue solo regole fisse scritte da voi o dal fornitore?",
    options: ["impara dai dati / usa un modello di AI", "solo regole fisse", "un po' e un po'", NS], facts: ["usecase.infersOutputs", "usecase.rulesOnlyHumanDefined"],
    map: (l) => {
      if (l[0] === "impara dai dati / usa un modello di AI") return { labels: l, facts: { "usecase.infersOutputs": true, "usecase.rulesOnlyHumanDefined": false }, unknownFacts: [] };
      if (l[0] === "solo regole fisse") return { labels: l, facts: { "usecase.infersOutputs": false, "usecase.rulesOnlyHumanDefined": true }, unknownFacts: [] };
      return { labels: l, facts: {}, unknownFacts: ["usecase.infersOutputs", "usecase.rulesOnlyHumanDefined"] };
    },
    pick: (E) => { const v = ev(E, "usecase.infersOutputs", null); return [v === true ? "impara dai dati / usa un modello di AI" : v === false ? "solo regole fisse" : NS]; },
  },
  boolQ("Q-AI-02", 2, 0, "Il fornitore lo presenta come intelligenza artificiale o dice quale modello usa?", "usecase.vendorDeclaresAi", {
    when: (F) => !known(F["usecase.infersOutputs"]), trigger: true,
    pick: (E) => { const v = ev(E, "usecase.vendorDeclaresAi", true); return [v === true ? "Sì" : v === false ? "No" : NS]; },
  }),
  {
    id: "Q-PRH-01", prio: 1, phase: 0, always: true,
    text: "Una verifica che facciamo sempre, per tutti i progetti. Il sistema servirà, anche solo in parte, a una di queste cose? " + ART5.map((l) => "• " + ART5_PLAIN[l]).join(" "),
    options: ["nessuna di queste", "ho un dubbio su una", "sì, una o più"], facts: ART5.map((l) => "usecase.art5." + l),
    map: (l) => {
      if (l[0] === "nessuna di queste") return { labels: l, facts: Object.fromEntries(ART5.map((x) => ["usecase.art5." + x, false])), unknownFacts: [] };
      // dubbio o sì: le lettere restano ignote fino a Q-PRH-02
      return { labels: l, facts: {}, unknownFacts: ART5.map((x) => "usecase.art5." + x) };
    },
    pick: (E) => {
      const t = ART5.filter((x) => E["usecase.art5." + x] === true);
      if (t.length) return ["sì, una o più", ...t.map((x) => ART5_PLAIN[x])];
      if (ART5.some((x) => E["usecase.art5." + x] === null)) return ["ho un dubbio su una"];
      return ["nessuna di queste"];
    },
  },
  {
    id: "Q-PRH-02", prio: 1, phase: 0, multi: true,
    text: "Spiegami meglio, per ciascuna voce che hai segnato: il sistema farà davvero questa cosa?",
    options: ART5.map((l) => ART5_PLAIN[l]).concat(["nessuna, mi ero sbagliato", NS]), facts: ART5.map((l) => "usecase.art5." + l),
    when: (F) => ART5.some((x) => !known(F["usecase.art5." + x]) || F["usecase.art5." + x] === true), trigger: true,
    map: (l) => {
      if (l.includes(NS)) return { labels: l, facts: {}, unknownFacts: ART5.map((x) => "usecase.art5." + x) };
      const f: Facts = {};
      for (const x of ART5) f["usecase.art5." + x] = l.includes(ART5_PLAIN[x]);
      return { labels: l, facts: f, unknownFacts: [] };
    },
    pick: (E) => { const t = ART5.filter((x) => E["usecase.art5." + x] === true); return t.length ? t.map((x) => ART5_PLAIN[x]) : ART5.some((x) => E["usecase.art5." + x] === null) ? [NS] : ["nessuna, mi ero sbagliato"]; },
  },
  {
    id: "Q-IMP-01", prio: 3, phase: 0, text: "Mi sembra che il progetto faccia cose diverse. Le tratto separatamente? Ognuna avrà la sua valutazione.",
    options: ["sì", "no, è una cosa sola"], facts: [], when: (_F, s) => s.multiImp,
    map: (l) => ({ labels: l, facts: {}, unknownFacts: [] }),
    pick: (_E, c) => [c.nImpieghi > 1 ? "sì" : "no, è una cosa sola"],
  },
  {
    id: "Q-SEN-01", prio: 4, phase: 0, always: true, multi: true,
    text: "Anche se è solo un aiuto e decide sempre una persona: il sistema servirà a una di queste cose?",
    options: AREAS.map((a) => a.label).concat(["nessuna di queste", NS]),
    facts: AREAS.flatMap(areaKeys),
    map: (l, _F, s) => {
      if (l.includes(NS)) return { labels: l, facts: {}, unknownFacts: AREAS.flatMap(areaKeys) };
      const f: Facts = {};
      for (const a of AREAS) {
        if (l.includes(a.label)) s.openAreas.add(a.key);
        else for (const k of areaKeys(a)) f[k] = false;
      }
      return { labels: l, facts: f, unknownFacts: [] };
    },
    pick: (E, c) => {
      const sel = AREAS.filter((a) => areaKeys(a).some((k) => E[k] === true) || c.mandatory.includes(a.sub)).map((a) => a.label);
      if (!sel.length && AREAS.every((a) => areaKeys(a).every((k) => E[k] === null))) return [NS];
      return sel.length ? sel : ["nessuna di queste"];
    },
  },
  areaSub("Q-SEN-LAV", "Che cosa farà esattamente con candidati o dipendenti?", "lavoro", [
    { label: "filtrare o ordinare candidature", set: { "usecase.annexIII.4a": true, "system.decidesOnEmployment": true } },
    { label: "pubblicare annunci mirati", set: { "usecase.annexIII.4a": true } },
    { label: "valutare colloqui o prove", set: { "usecase.annexIII.4a": true, "system.decidesOnEmployment": true } },
    { label: "assegnare compiti o turni in base al comportamento o alle prestazioni", set: { "usecase.annexIII.4b": true, "system.affectsWorkOrganisation": true } },
    { label: "misurare o valutare il rendimento", set: { "usecase.annexIII.4b": true } },
    { label: "proporre promozioni, sanzioni o cessazioni", set: { "usecase.annexIII.4b": true, "system.decidesOnEmployment": true } },
  ]),
  areaSub("Q-SEN-CRE", "Su chi e per che cosa?", "credito", [
    { label: "merito creditizio di persone", set: { "usecase.annexIII.5b": true, "system.consumerCreditScoring": true } },
    { label: "rilevare frodi", set: {} },
    { label: "prezzo o rischio di polizze vita o salute", set: { "usecase.annexIII.5c": true } },
  ]),
  areaSub("Q-SEN-IST", "Che cosa farà con studenti o partecipanti?", "istruzione", [
    { label: "ammissione", set: { "usecase.annexIII.3a": true } },
    { label: "valutare risultati", set: { "usecase.annexIII.3b": true } },
    { label: "decidere il livello o il percorso", set: { "usecase.annexIII.3c": true } },
    { label: "sorvegliare durante le prove", set: { "usecase.annexIII.3d": true } },
  ]),
  areaSub("Q-SEN-SER", "Che cosa farà con prestazioni pubbliche o emergenze?", "servizi", [
    { label: "decidere chi ha diritto a prestazioni pubbliche", set: { "usecase.annexIII.5a": true } },
    { label: "smistare chiamate di emergenza o fare triage", set: { "usecase.annexIII.5d": true } },
  ]),
  areaSub("Q-SEN-BIO", "Che cosa farà con volti, voci o altri tratti delle persone?", "biometria", [
    { label: "riconoscere chi è una persona (a distanza o confrontando con un archivio)", set: { "usecase.annexIII.1a": true } },
    { label: "classificare persone per caratteristiche", set: { "usecase.annexIII.1b": true, "system.emotionRecognitionOrBiometricCategorisation": true } },
    { label: "capire emozioni o stati d'animo", set: { "usecase.annexIII.1c": true, "system.emotionRecognitionOrBiometricCategorisation": true } },
  ]),
  {
    id: "Q-SEN-PRO", prio: 4, phase: 0, text: "Di quale prodotto fa parte e che cosa succede se sbaglia? Serve una certificazione di un ente esterno?",
    options: ["fa parte della sicurezza di un prodotto regolato", "non fa parte della sicurezza di un prodotto", "certificazione di un ente esterno: sì", "certificazione: no", "certificazione: non lo so"],
    facts: ["usecase.annexIProductOrSafetyComponent", "usecase.annexIThirdPartyAssessment"], when: (_F, s) => s.openAreas.has("prodotti"), trigger: true,
    map: (l) => {
      const f: Facts = {}; const u: string[] = [];
      if (l.includes("fa parte della sicurezza di un prodotto regolato")) f["usecase.annexIProductOrSafetyComponent"] = true;
      else if (l.includes("non fa parte della sicurezza di un prodotto")) f["usecase.annexIProductOrSafetyComponent"] = false;
      if (l.includes("certificazione di un ente esterno: sì")) f["usecase.annexIThirdPartyAssessment"] = true;
      else if (l.includes("certificazione: no")) f["usecase.annexIThirdPartyAssessment"] = false;
      else u.push("usecase.annexIThirdPartyAssessment");
      return { labels: l, facts: f, unknownFacts: u };
    },
    pick: (E) => {
      const a = ev(E, "usecase.annexIProductOrSafetyComponent"), t = ev(E, "usecase.annexIThirdPartyAssessment", null);
      return [a ? "fa parte della sicurezza di un prodotto regolato" : "non fa parte della sicurezza di un prodotto", t === true ? "certificazione di un ente esterno: sì" : t === false ? "certificazione: no" : "certificazione: non lo so"];
    },
  },
  areaSub("Q-SEN-INF", "Il sistema può intervenire sul funzionamento della rete, o serve solo a fare previsioni che poi valuta una persona?", "infrastrutture", [
    { label: "interviene sul funzionamento della rete", set: { "usecase.annexIII.2": true } },
    { label: "solo previsioni valutate da una persona", set: {} },
  ]),
  areaSub("Q-SEN-GIU", "Per quale attività di polizia, giustizia, frontiere o elezioni?", "giustizia", [
    { label: "usi da parte di autorità di polizia, frontiera o giudiziarie", set: { "usecase.annexIII.6a": true } },
    { label: "influenzare elezioni o il voto", set: { "usecase.annexIII.8b": true } },
  ]),
  // Ordine di 01 §5.2: punto vero -> Q-PRF-01 -> (profilazione no) -> Q-63-01
  boolQ("Q-PRF-01", 4, 0, "Il sistema valuta o prevede qualcosa su singole persone, per esempio rendimento, affidabilità, comportamento, interessi?", "system.profiling", { when: (F) => POINTS.some((p) => F["usecase.annexIII." + p] === true), trigger: true }),
  {
    id: "Q-63-01", prio: 4, phase: 0, text: "Per capire se vale un'eccezione: che cosa fa il sistema nel lavoro della persona?",
    options: ["svolge solo un compito procedurale limitato", "migliora un lavoro già fatto da una persona", "segnala scostamenti da come si decideva prima, senza sostituire la valutazione", "prepara materiale per una valutazione che fa la persona", "nessuna di queste: propone o prende la decisione", NS],
    facts: ["usecase.art63Condition"], when: (F) => POINTS.some((p) => F["usecase.annexIII." + p] === true) && F["system.profiling"] !== true, trigger: true,
    map: (l) => {
      const i = ["svolge solo un compito procedurale limitato", "migliora un lavoro già fatto da una persona", "segnala scostamenti da come si decideva prima, senza sostituire la valutazione", "prepara materiale per una valutazione che fa la persona", "nessuna di queste: propone o prende la decisione"].indexOf(l[0]);
      return i < 0 ? { labels: l, facts: {}, unknownFacts: ["usecase.art63Condition"] } : { labels: l, facts: { "usecase.art63Condition": ["a", "b", "c", "d", "none"][i] }, unknownFacts: [] };
    },
    pick: (E) => { const v = ev(E, "usecase.art63Condition", null); return [v === "a" ? "svolge solo un compito procedurale limitato" : v === "b" ? "migliora un lavoro già fatto da una persona" : v === "c" ? "segnala scostamenti da come si decideva prima, senza sostituire la valutazione" : v === "d" ? "prepara materiale per una valutazione che fa la persona" : v === "none" ? "nessuna di queste: propone o prende la decisione" : NS]; },
  },
  {
    id: "Q-ROL-01", prio: 5, phase: 5, text: "Chi l'ha costruito?",
    options: ["noi", "un'azienda che l'ha fatto apposta per noi", "è un prodotto o servizio di un fornitore, usato così com'è", "è un prodotto di un fornitore che abbiamo configurato o collegato ai nostri dati o istruzioni", NS],
    facts: ["usecase.developedBy"],
    map: (l) => { const i = ["noi", "un'azienda che l'ha fatto apposta per noi", "è un prodotto o servizio di un fornitore, usato così com'è", "è un prodotto di un fornitore che abbiamo configurato o collegato ai nostri dati o istruzioni"].indexOf(l[0]); return i < 0 ? { labels: l, facts: {}, unknownFacts: ["usecase.developedBy"] } : { labels: l, facts: { "usecase.developedBy": ["tenant", "commissioned", "vendor_product", "vendor_product_customised"][i] }, unknownFacts: [] }; },
    pick: (E) => { const v = E["usecase.developedBy"]; return [v === "tenant" ? "noi" : v === "commissioned" ? "un'azienda che l'ha fatto apposta per noi" : v === "vendor_product" ? "è un prodotto o servizio di un fornitore, usato così com'è" : v === "vendor_product_customised" ? "è un prodotto di un fornitore che abbiamo configurato o collegato ai nostri dati o istruzioni" : NS]; },
  },
  {
    id: "Q-ROL-02", prio: 5, phase: 5, text: "Con quale nome lo vedono gli utenti?", options: ["il nostro nome o marchio", "quello del fornitore", "nessun nome"], facts: ["usecase.underTenantName"],
    map: (l) => ({ labels: l, facts: { "usecase.underTenantName": l[0] === "il nostro nome o marchio" }, unknownFacts: [] }),
    pick: (E) => [ev(E, "usecase.underTenantName") ? "il nostro nome o marchio" : "quello del fornitore"],
  },
  {
    id: "Q-ROL-03", prio: 5, phase: 5, text: "Lo darete anche a clienti o ad altre organizzazioni?", options: ["sì", "no", "forse"], facts: ["usecase.offeredToThirdParties"],
    map: (l) => (l[0] === "forse" ? { labels: l, facts: {}, unknownFacts: ["usecase.offeredToThirdParties"] } : { labels: l, facts: { "usecase.offeredToThirdParties": l[0] === "sì" }, unknownFacts: [] }),
    pick: (E) => { const v = ev(E, "usecase.offeredToThirdParties"); return [v === true ? "sì" : v === false ? "no" : "forse"]; },
  },
  {
    id: "Q-ROL-04", prio: 5, phase: 5, multi: true, text: "Lo avete modificato rispetto a come ve lo dà il fornitore? Per esempio riaddestrato con vostri dati, o usato per uno scopo diverso da quello per cui lo vende?",
    options: ["riaddestrato", "modificato in altro modo", "scopo diverso", "nessuna", NS], facts: ["usecase.retrainedOnOwnData", "usecase.substantialModification", "usecase.purposeDiffersFromVendor"],
    map: (l) => (l.includes(NS) ? { labels: l, facts: {}, unknownFacts: ["usecase.retrainedOnOwnData", "usecase.substantialModification", "usecase.purposeDiffersFromVendor"] } : { labels: l, facts: { "usecase.retrainedOnOwnData": l.includes("riaddestrato"), "usecase.substantialModification": l.includes("modificato in altro modo"), "usecase.purposeDiffersFromVendor": l.includes("scopo diverso") }, unknownFacts: [] }),
    pick: (E) => { const l = []; if (ev(E, "usecase.retrainedOnOwnData")) l.push("riaddestrato"); if (ev(E, "usecase.substantialModification")) l.push("modificato in altro modo"); if (ev(E, "usecase.purposeDiffersFromVendor")) l.push("scopo diverso"); return l.length ? l : ["nessuna"]; },
  },
  {
    id: "Q-ROL-05", prio: 5, phase: 5, text: "Lo comprate da un'azienda fuori dall'Unione europea per rivenderlo, o lo rivendete così com'è?", options: ["importiamo", "rivendiamo", "nessuna"],
    facts: ["usecase.importsFromOutsideEu", "usecase.distributesThirdPartySystem"], when: (F) => F["usecase.offeredToThirdParties"] === true, trigger: true,
    map: (l) => ({ labels: l, facts: { "usecase.importsFromOutsideEu": l.includes("importiamo"), "usecase.distributesThirdPartySystem": l.includes("rivendiamo") }, unknownFacts: [] }),
    pick: (E) => [ev(E, "usecase.importsFromOutsideEu") ? "importiamo" : ev(E, "usecase.distributesThirdPartySystem") ? "rivendiamo" : "nessuna"],
  },
  boolQ("Q-GPA-01", 5, 5, "State addestrando un modello di uso generale (tipo quelli delle chat) da mettere a disposizione di altri?", "system.isGpaiModelProvider", { when: (F) => F["usecase.developedBy"] === "tenant" }),
  boolQ("Q-PER-01", 7, 6, "Il risultato del sistema serve a decidere qualcosa su persone (anche solo come suggerimento)? Su chi?", "system.affectsNaturalPersons"),
  {
    id: "Q-PER-02", prio: 7, phase: 6, text: "Chi ha l'ultima parola? La persona può cambiare la proposta, e succede davvero? Ci sono casi in cui il risultato vale senza che nessuno lo guardi?",
    options: ["decide sempre una persona, che può cambiare il risultato", "in alcuni casi il risultato vale senza che nessuno lo guardi", NS], facts: ["system.solelyAutomatedDecisionLegalEffects"],
    map: (l) => (l[0] === NS ? { labels: l, facts: {}, unknownFacts: ["system.solelyAutomatedDecisionLegalEffects"] } : { labels: l, facts: { "system.solelyAutomatedDecisionLegalEffects": l[0] !== "decide sempre una persona, che può cambiare il risultato" }, unknownFacts: [] }),
    pick: (E) => { const v = ev(E, "system.solelyAutomatedDecisionLegalEffects"); return [v === true ? "in alcuni casi il risultato vale senza che nessuno lo guardi" : v === false ? "decide sempre una persona, che può cambiare il risultato" : NS]; },
  },
  boolQ("Q-TRA-01", 7, 6, "Il sistema parla o scrive direttamente con persone (clienti, cittadini, dipendenti)?", "system.interactsWithNaturalPersons"),
  boolQ("Q-TRA-02", 7, 6, "Crea testi, immagini, audio o video?", "system.generatesSyntheticContent"),
  boolQ("Q-TRA-03", 7, 6, "Crea o modifica immagini, video o audio realistici di persone, luoghi o fatti veri?", "system.generatesDeepfake"),
  {
    id: "Q-TRA-04", prio: 7, phase: 6, text: "Pubblicate testi prodotti dal sistema per informare il pubblico? Qualcuno li rivede e ne risponde prima della pubblicazione?",
    options: ["sì, e una persona li rivede prima", "sì, senza revisione", "no", NS], facts: ["system.publishesTextPublicInterest", "usecase.outputsPublishedWithoutHumanReview"],
    map: (l) => l[0] === NS ? { labels: l, facts: {}, unknownFacts: ["system.publishesTextPublicInterest"] } : { labels: l, facts: { "system.publishesTextPublicInterest": l[0] !== "no", "usecase.outputsPublishedWithoutHumanReview": l[0] === "sì, senza revisione" }, unknownFacts: [] },
    pick: (E) => { const p = ev(E, "system.publishesTextPublicInterest"); return [p === null ? NS : !p ? "no" : ev(E, "usecase.outputsPublishedWithoutHumanReview") ? "sì, senza revisione" : "sì, e una persona li rivede prima"]; },
  },
  boolQ("Q-DAT-01", 7, 7, "Quali dati entrano nel sistema? Ci sono dati su persone (nomi, email, CV, voce, immagini, comportamenti)?", "system.personalData", { pick: (E) => { const v = ev(E, "system.personalData", null); return [v === true ? "Sì" : v === false ? "No" : NS]; } }),
  boolQ("Q-DAT-02", 7, 7, "Tra questi, ci sono dati delicati: salute, dati biometrici, origine, opinioni politiche, religione, appartenenza a sindacati, vita sessuale?", "system.specialCategories", { when: (F) => F["system.personalData"] !== false }),
  boolQ("Q-DAT-03", 7, 7, "Ci sono dati su condanne o reati?", "system.criminalData", { when: (F) => F["system.personalData"] !== false }),
  {
    id: "Q-DAT-04", prio: 7, phase: 7, text: "Più o meno quante persone riguarda, e in che area (un ufficio, l'azienda, una regione, tutta Italia)?",
    options: ["poche persone, un ufficio o l'azienda", "molte persone, una regione o tutta Italia", NS], facts: ["system.largeScale"], when: (F) => F["system.personalData"] !== false,
    map: (l) => (l[0] === NS ? { labels: l, facts: {}, unknownFacts: ["system.largeScale"] } : { labels: l, facts: { "system.largeScale": l[0].startsWith("molte") }, unknownFacts: [] }),
    pick: (E) => { const v = ev(E, "system.largeScale"); return [v === true ? "molte persone, una regione o tutta Italia" : v === false ? "poche persone, un ufficio o l'azienda" : NS]; },
  },
  boolQ("Q-DAT-05", 7, 7, "Il fornitore (o il suo servizio in cloud) vede o conserva questi dati?", "system.usesExternalProcessor", { when: (F) => F["system.personalData"] !== false }),
  boolQ("Q-DAT-06", 7, 7, "Sapete se i dati escono dall'Unione europea?", "system.thirdCountryTransfer", { when: (F) => F["system.personalData"] !== false }),
  {
    id: "Q-DAT-07", prio: 7, phase: 7, text: "Questi dati li trattate per voi o per conto di vostri clienti?", options: ["per noi", "per conto dei clienti", "insieme a un'altra organizzazione", NS],
    facts: ["usecase.dataProcessedOnBehalfOf"], when: (F) => F["system.personalData"] !== false,
    map: (l) => { const i = ["per noi", "per conto dei clienti", "insieme a un'altra organizzazione"].indexOf(l[0]); return i < 0 ? { labels: l, facts: {}, unknownFacts: ["usecase.dataProcessedOnBehalfOf"] } : { labels: l, facts: { "usecase.dataProcessedOnBehalfOf": ["self", "clients", "joint"][i] }, unknownFacts: [] }; },
    pick: (E) => { const v = ev(E, "usecase.dataProcessedOnBehalfOf", "self"); return [v === "self" ? "per noi" : v === "clients" ? "per conto dei clienti" : v === "joint" ? "insieme a un'altra organizzazione" : NS]; },
  },
  boolQ("Q-DAT-08", 7, 7, "Il sistema osserva in modo continuo luoghi aperti al pubblico (negozi, strade, sale d'attesa)?", "system.systematicMonitoringPublicArea"),
  boolQ("Q-LAV-01", 7, 8, "Lo useranno dipendenti nel loro lavoro, o ha effetti su di loro?", "system.usedInWorkplace"),
  boolQ("Q-LAV-02", 7, 8, "Permette, anche senza volerlo, di vedere che cosa fa un singolo dipendente, quanto lavora, quando, come?", "system.enablesRemoteMonitoringOfWorkers", { when: (F, s) => F["system.usedInWorkplace"] !== false || s.openAreas.has("lavoro"), trigger: true }),
  boolQ("Q-LAV-03", 7, 8, "Contribuisce a decisioni su assunzioni, sanzioni, valutazioni o cessazioni di rapporti di lavoro?", "system.decidesOnEmployment", { when: (F, s) => F["system.usedInWorkplace"] !== false || s.openAreas.has("lavoro"), trigger: true }),
  boolQ("Q-LAV-04", 7, 8, "Cambia come è organizzato il lavoro: ritmi, turni, compiti, carichi?", "system.affectsWorkOrganisation", { when: (F, s) => F["system.usedInWorkplace"] !== false || s.openAreas.has("lavoro"), trigger: true }),
  boolQ("Q-OPE-01", 7, 9, "Chi decide quali dati entrano nel sistema: voi o il fornitore? (Sì = voi)", "system.deployerControlsInputData"),
  boolQ("Q-OPE-02", 7, 9, "Il sistema tiene un registro di quello che fa (log) sotto il vostro controllo?", "system.logsUnderTenantControl"),
  {
    id: "Q-OPE-03", prio: 7, phase: 9, text: "Quanto costa più o meno all'anno, e serve collegarlo ad altri programmi in modo particolare?",
    options: ["sotto la soglia dell'organizzazione", "sopra la soglia", "serve un collegamento particolare", "nessun collegamento particolare", NS], facts: ["usecase.costBand", "usecase.nonStandardIntegration"],
    map: (l) => {
      const f: Facts = {}; const u: string[] = [];
      if (l.includes("sotto la soglia dell'organizzazione")) f["usecase.costBand"] = "under_threshold"; else if (l.includes("sopra la soglia")) f["usecase.costBand"] = "over_threshold"; else u.push("usecase.costBand");
      if (l.includes("serve un collegamento particolare")) f["usecase.nonStandardIntegration"] = true; else if (l.includes("nessun collegamento particolare")) f["usecase.nonStandardIntegration"] = false; else u.push("usecase.nonStandardIntegration");
      return { labels: l, facts: f, unknownFacts: u };
    },
    pick: (E) => [ev(E, "usecase.costBand", "under_threshold") === "over_threshold" ? "sopra la soglia" : "sotto la soglia dell'organizzazione", ev(E, "usecase.nonStandardIntegration") ? "serve un collegamento particolare" : "nessun collegamento particolare"],
  },
  boolQ("Q-OPE-04", 7, 9, "Il fornitore usa i vostri dati per migliorare i suoi modelli?", "usecase.vendorTrainsOnTenantData"),
];

export const byId = (id: string) => BANK.find((q) => q.id === id);
