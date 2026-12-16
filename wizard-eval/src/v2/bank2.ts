// Banca delle domande v2 (docs/analisi/08-wizard/01-conversazione.md §4, v0.2).
// Regole di selezione (01 §5, v0.2): la colonna «Quando» è normativa. Una domanda si pone se
//   (a) è «sempre» oppure la sua condizione è vera, e (b) almeno uno dei suoi fatti non è ancora stabilito.
// Le schede a più righe («griglie») contano come una scheda sola. Le risposte le traduce in fatti SOLO il server.
// Le domande di verifica (CHK-…) nascono da regole deterministiche sul racconto (R-02, R-11, R-13).
import { POINTS, ART5, type Facts, known } from "./engine2.ts";

export type Ans = string[] | Record<string, string>;
export type Mapped = { facts: Facts; unknown: string[]; conflicts?: string[]; openAreas?: string[]; signals?: string[]; multi?: boolean };
export type St = { openAreas: Set<string>; asked: Set<string>; multi: boolean; scopo: string; hintsChecked: Set<string>; areaHintDenied: boolean };
export type Sim = { E: Facts; areasTouched: Set<string>; override: Record<string, Ans>; insist: Set<string> };
export type Row = { id: string; text: string; options: string[]; facts: string[]; when?: (F: Facts, st: St) => boolean; map: (l: string) => Mapped; pick: (s: Sim) => string };
export type Q2 = {
  id: string; prio: number; always?: boolean; reask?: boolean; kind: "single" | "multi" | "grid"; text: string; options?: string[]; rows?: Row[];
  facts: string[]; when?: (F: Facts, st: St) => boolean; map?: (a: string[], st: St) => Mapped; pick?: (s: Sim) => string[];
};

const NS = "non so";
const ev = (E: Facts, k: string) => E[k];
const tri = (k: string): Pick<Row, "options" | "map" | "pick" | "facts"> => ({
  options: ["sì", "no", NS], facts: [k],
  map: (l) => (l === "sì" ? { facts: { [k]: true }, unknown: [] } : l === "no" ? { facts: { [k]: false }, unknown: [] } : { facts: {}, unknown: [k] }),
  pick: (s) => (ev(s.E, k) === true ? "sì" : ev(s.E, k) === false ? "no" : NS),
});

// ---------- aree delicate e indizi nel racconto (R-02) ----------
// strong: parole che indicano l'area quasi con certezza; se l'utente nega l'area, la negazione non basta: conflitto.
// weak: parole ambigue; si chiede un FATTO preciso (domanda fattuale) e la risposta vale come dichiarazione.
export const AREAS = [
  { key: "lavoro", label: "scegliere o valutare candidati, o decidere su dipendenti (compiti, turni, valutazioni, promozioni, licenziamenti)", points: ["4a", "4b"], extra: [] as string[], sub: "Q-SEN-LAV",
    strong: /\b(cv|curricul\w*|candidat\w*|assunzion\w*|promozion\w*|licenzi\w*|produttivit\w*|rendimento|colloqu\w*)\b/i, weak: /\bturn[io]\b/i },
  { key: "credito", label: "decidere su prestiti, mutui, affidabilità economica di persone, o prezzi e rischi di assicurazioni vita e salute", points: ["5b", "5c"], extra: [], sub: "Q-SEN-CRE",
    strong: /\b(prestit\w*|mutu[oi]|merito creditizio|affidabilit\w*|polizz\w*|premio)\b/i, weak: /\b(credit\w*|assicura\w*)\b/i },
  { key: "istruzione", label: "ammettere, valutare o sorvegliare studenti o partecipanti a corsi", points: ["3a", "3b", "3c", "3d"], extra: [], sub: "Q-SEN-IST",
    strong: /\b(student\w*|alunn\w*|esam[ei]|verifiche|voto|scuol\w*)\b/i, weak: /\bcors[oi]\b/i },
  { key: "servizi", label: "decidere chi riceve prestazioni o servizi pubblici, o gestire chiamate di emergenza", points: ["5a", "5d"], extra: [], sub: "Q-SEN-SER",
    strong: /\b(contribut\w*|graduatori\w*|sussidi\w*|triage|pronto soccorso|emergenz\w*)\b/i, weak: /\b(prestazion\w*|servizi sociali)\b/i },
  { key: "biometria", label: "riconoscere persone da volto, voce o altri tratti, o capire emozioni o caratteristiche personali", points: ["1a", "1b", "1c"], extra: ["system.emotionRecognitionOrBiometricCategorisation"], sub: "Q-SEN-BIO",
    strong: /\b(riconosc\w+ (i |le |gli )?(client|person|volt|dipendent)\w*|riconoscimento facciale|volt[oi]|emozion\w*|stato emotivo|stati d'animo|tono di voce|nervos\w*|stress)\b/i, weak: /\b(telecamer\w*|webcam|videocamer\w*)\b/i },
  { key: "prodotti", label: "far parte della sicurezza di macchine, dispositivi medici o altri prodotti regolati", points: [] as string[], extra: ["usecase.annexIProductOrSafetyComponent"], sub: "Q-SEN-PRO",
    strong: /\b(dispositivo medico|componente di sicurezza)\b/i, weak: /\b(pressa|macchin\w*|dispositiv\w*)\b/i },
  { key: "infrastrutture", label: "gestire reti di energia, acqua, gas, traffico o reti digitali essenziali", points: ["2"], extra: [], sub: "Q-SEN-INF",
    strong: /\b(rete elettrica|rete del gas|rete idrica)\b/i, weak: /\b(ret[ei] di distribuzione|cabin\w*|energia|traffico)\b/i },
  { key: "giustizia", label: "attività di polizia, giustizia, frontiere o elezioni", points: POINTS.filter((p) => /^[678]/.test(p)), extra: [], sub: "Q-SEN-GIU",
    strong: /\b(polizia|tribunal\w*|giudic\w*|frontier\w*|elezion\w*)\b/i, weak: /$^/ },
];
export const areaKeys = (a: (typeof AREAS)[number]) => a.points.map((p) => "usecase.annexIII." + p).concat(a.extra);
export const PERSON_HINT = /\b(cv|curricul\w*|e-?mail|nom[ei]|client[ei]|candidat\w*|dipendent\w*|operator\w*|student\w*|alunn\w*|cittadin\w*|pazient\w*|inquilin\w*|redditi|volt[oi]|voce|telecamer\w*|webcam|sintomi|questionario sanitario)\b/i;
const WORK_HINT = /\b(dipendent\w*|operator\w*|magazzinier\w*|lavorator\w*|turn[io])\b/i;
const EMO_CONTEXT_HINT = /\b(dipendent\w*|operator\w*|lavorator\w*|candidat\w*|student\w*|esam[ei]|collaborator\w*)\b/i;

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

const pointTrue = (F: Facts) => POINTS.some((p) => F["usecase.annexIII." + p] === true);
const highCandidate = (F: Facts) => pointTrue(F) || (F["usecase.annexIProductOrSafetyComponent"] === true);

function areaSub(id: string, text: string, areaKey: string, opts: { label: string; set: Facts }[]): Q2 {
  const area = AREAS.find((a) => a.key === areaKey)!;
  const keys = areaKeys(area);
  return {
    id, prio: 3.3, kind: "multi", text, options: opts.map((o) => o.label).concat(["nessuna di queste", NS]),
    facts: keys.concat(opts.flatMap((o) => Object.keys(o.set)).filter((k) => !k.startsWith("usecase.annexIII."))),
    when: (_F, st) => st.openAreas.has(areaKey),
    map: (l) => {
      if (l.includes(NS)) return { facts: {}, unknown: keys };
      const f: Facts = {};
      for (const k of keys) f[k] = false;
      for (const o of opts) if (l.includes(o.label)) Object.assign(f, o.set);
      return { facts: f, unknown: [] };
    },
    pick: (s) => {
      if (keys.length && keys.every((k) => s.E[k] === null)) return [NS];
      // l'utente sincero sceglie le voci del tutto coerenti con i fatti veri; poi copre i punti veri rimasti
      const consistent = opts.filter((o) => Object.keys(o.set).length && Object.entries(o.set).every(([k, v]) => s.E[k] === v));
      const chosen = consistent.filter((o) => Object.keys(o.set).some((k) => k.startsWith("usecase.annexIII.") || k === "usecase.annexIProductOrSafetyComponent")).map((o) => o.label);
      for (const k of keys) if (s.E[k] === true && !opts.some((o) => chosen.includes(o.label) && o.set[k] === true)) { const o = opts.find((x) => x.set[k] === true); if (o && !chosen.includes(o.label)) chosen.push(o.label); }
      return chosen.length ? chosen : ["nessuna di queste"];
    },
  };
}

export const BANK2: Q2[] = [
  {
    id: "Q-STA-01", prio: 0, always: true, kind: "grid", text: "Per cominciare: a che punto siete e come funziona?",
    facts: ["usecase.stage", "usecase.plannedGoLive", "usecase.realUsersOrExternalEffects", "usecase.infersOutputs", "usecase.rulesOnlyHumanDefined"],
    rows: [
      { id: "stato", text: "Il progetto è…", options: ["un'idea", "in prova", "già in uso", NS], facts: ["usecase.stage"],
        map: (l) => { const v = { "un'idea": "idea", "in prova": "pilot", "già in uso": "in_use" }[l as "un'idea"]; return v ? { facts: { "usecase.stage": v }, unknown: [] } : { facts: {}, unknown: ["usecase.stage"] }; },
        pick: (s) => ({ idea: "un'idea", pilot: "in prova", in_use: "già in uso" } as any)[s.E["usecase.stage"]] ?? NS },
      { id: "data", text: "Quando pensate di partire (mese o data)?", options: ["AAAA-MM-GG", NS], facts: ["usecase.plannedGoLive"],
        map: (l) => (/^\d{4}-\d{2}-\d{2}$/.test(l) ? { facts: { "usecase.plannedGoLive": l }, unknown: [] } : { facts: {}, unknown: ["usecase.plannedGoLive"] }),
        pick: (s) => s.E["usecase.plannedGoLive"] ?? NS },
      { id: "prova", text: "Se è in prova: la usano persone vere o ha effetti su clienti o dipendenti?", options: ["sì", "no", "non è in prova", NS], facts: ["usecase.realUsersOrExternalEffects"],
        map: (l) => (l === "sì" ? { facts: { "usecase.realUsersOrExternalEffects": true }, unknown: [] } : l === "no" ? { facts: { "usecase.realUsersOrExternalEffects": false }, unknown: [] } : l === NS ? { facts: {}, unknown: ["usecase.realUsersOrExternalEffects"] } : { facts: {}, unknown: [] }),
        pick: (s) => (s.E["usecase.stage"] !== "pilot" ? "non è in prova" : s.E["usecase.realUsersOrExternalEffects"] === true ? "sì" : s.E["usecase.realUsersOrExternalEffects"] === false ? "no" : NS) },
      { id: "come", text: "Come arriva ai risultati?", options: ["impara dai dati / usa un modello di AI", "solo regole fisse scritte da voi o dal fornitore", "un po' e un po'", NS], facts: ["usecase.infersOutputs", "usecase.rulesOnlyHumanDefined"],
        map: (l) => l === "impara dai dati / usa un modello di AI" ? { facts: { "usecase.infersOutputs": true, "usecase.rulesOnlyHumanDefined": false }, unknown: [] }
          : l === "solo regole fisse scritte da voi o dal fornitore" ? { facts: { "usecase.infersOutputs": false, "usecase.rulesOnlyHumanDefined": true }, unknown: [] }
          : { facts: {}, unknown: ["usecase.infersOutputs", "usecase.rulesOnlyHumanDefined"] },
        pick: (s) => (s.E["usecase.infersOutputs"] === true ? "impara dai dati / usa un modello di AI" : s.E["usecase.infersOutputs"] === false ? "solo regole fisse scritte da voi o dal fornitore" : NS) },
      { id: "usi", text: "Il progetto serve a una cosa sola o a più cose diverse (per persone o decisioni diverse)?", options: ["una cosa sola", "più cose diverse"], facts: [],
        map: (l) => ({ facts: {}, unknown: [], multi: l === "più cose diverse" }), pick: () => "una cosa sola" },
    ],
  },
  {
    id: "Q-IMP-01", prio: 0.5, kind: "single", text: "Scrivi in una riga ciascuna delle cose che il progetto fa: ognuna avrà la sua valutazione.", options: ["(testo libero)"], facts: [],
    when: (_F, st) => st.multi, map: () => ({ facts: {}, unknown: [] }), pick: () => ["(titoli)"],
  },
  {
    id: "Q-AI-02", prio: 1.1, kind: "single", text: "Il fornitore lo presenta come intelligenza artificiale o dice quale modello usa?", options: ["sì", "no", NS], facts: ["usecase.vendorDeclaresAi"],
    when: (F) => !known(F["usecase.infersOutputs"]),
    map: (l) => tri("usecase.vendorDeclaresAi").map(l[0]), pick: (s) => [tri("usecase.vendorDeclaresAi").pick(s)],
  },
  {
    // R-20: una scheda con tre gruppi (manipolazione e punteggi · reati e polizia · volti, emozioni, immagini); si spunta
    // direttamente la voce, oppure «ho un dubbio». Resta una scheda per non allungare la conversazione.
    id: "Q-PRH-01", prio: 2, always: true, kind: "multi",
    text: "Una verifica che facciamo per tutti i progetti. Il sistema servirà, anche solo in parte, a una di queste cose?",
    options: ART5.map((l) => ART5_PLAIN[l]).concat(["nessuna di queste", "ho un dubbio"]), facts: ART5.map((l) => "usecase.art5." + l),
    map: (l) => {
      if (l.includes("ho un dubbio")) return { facts: {}, unknown: ART5.map((x) => "usecase.art5." + x) };
      return { facts: Object.fromEntries(ART5.map((x) => ["usecase.art5." + x, l.includes(ART5_PLAIN[x])])), unknown: [] };
    },
    pick: (s) => { const t = ART5.filter((x) => s.E["usecase.art5." + x] === true); if (t.length) return t.map((x) => ART5_PLAIN[x]); if (ART5.some((x) => s.E["usecase.art5." + x] === null)) return ["ho un dubbio"]; return ["nessuna di queste"]; },
  },
  {
    id: "Q-PRH-02", prio: 2.1, kind: "multi", text: "Vediamo il dubbio voce per voce: il sistema farà davvero una di queste cose?",
    options: ART5.map((l) => ART5_PLAIN[l]).concat(["nessuna, mi ero sbagliato", NS]), facts: ART5.map((l) => "usecase.art5." + l),
    when: (F) => ART5.some((x) => !known(F["usecase.art5." + x])),
    map: (l) => (l.includes(NS) ? { facts: {}, unknown: ART5.map((x) => "usecase.art5." + x) } : { facts: Object.fromEntries(ART5.map((x) => ["usecase.art5." + x, l.includes(ART5_PLAIN[x])])), unknown: [] }),
    pick: (s) => { const t = ART5.filter((x) => s.E["usecase.art5." + x] === true); return t.length ? t.map((x) => ART5_PLAIN[x]) : ART5.some((x) => s.E["usecase.art5." + x] === null) ? [NS] : ["nessuna, mi ero sbagliato"]; },
  },
  {
    id: "Q-SEN-01", prio: 3, always: true, kind: "multi",
    text: "Anche se è solo un aiuto e decide sempre una persona: il sistema servirà a una di queste cose?",
    options: AREAS.map((a) => a.label).concat(["nessuna di queste", NS]), facts: AREAS.flatMap(areaKeys),
    map: (l, st) => {
      if (l.includes(NS)) return { facts: {}, unknown: AREAS.flatMap(areaKeys) };
      const f: Facts = {}; const open: string[] = [];
      for (const a of AREAS) { if (l.includes(a.label)) open.push(a.key); else for (const k of areaKeys(a)) f[k] = false; }
      return { facts: f, unknown: [], openAreas: open };
    },
    pick: (s) => {
      const sel = AREAS.filter((a) => areaKeys(a).some((k) => s.E[k] === true) || s.areasTouched.has(a.key)).map((a) => a.label);
      if (!sel.length && AREAS.every((a) => areaKeys(a).every((k) => s.E[k] === null))) return [NS];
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
    { label: "merito creditizio per prestiti o mutui a privati", set: { "usecase.annexIII.5b": true, "system.consumerCreditScoring": true } },
    { label: "affidabilità economica di persone per altri scopi (affitti, forniture, noleggi)", set: { "usecase.annexIII.5b": true } },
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
    id: "Q-SEN-PRO", prio: 3.3, kind: "grid", text: "Sul prodotto di cui fa parte:", facts: ["usecase.annexIProductOrSafetyComponent", "usecase.annexIThirdPartyAssessment"],
    when: (F, st) => st.openAreas.has("prodotti") || F["usecase.annexIProductOrSafetyComponent"] === true,
    rows: [
      { id: "sic", text: "Fa parte della sicurezza di una macchina, di un dispositivo medico o di un altro prodotto regolato?", ...tri("usecase.annexIProductOrSafetyComponent"), when: (F) => !known(F["usecase.annexIProductOrSafetyComponent"]) },
      { id: "ente", text: "Quel prodotto deve essere certificato da un ente esterno?", ...tri("usecase.annexIThirdPartyAssessment") },
    ],
  },
  areaSub("Q-SEN-INF", "Il sistema può intervenire sul funzionamento della rete, o serve solo a fare previsioni che poi valuta una persona?", "infrastrutture", [
    { label: "interviene sul funzionamento della rete", set: { "usecase.annexIII.2": true } },
    { label: "solo previsioni valutate da una persona", set: {} },
  ]),
  areaSub("Q-SEN-GIU", "Per quale attività di polizia, giustizia, frontiere o elezioni?", "giustizia", [
    { label: "usi da parte di autorità di polizia, frontiera o giudiziarie", set: { "usecase.annexIII.6a": true } },
    { label: "influenzare elezioni o il voto", set: { "usecase.annexIII.8b": true } },
  ]),
  // R-13: verifiche degli usi vietati attivate dai fatti d'area, senza attendere il dubbio dell'utente.
  { id: "Q-PRH-F", prio: 3.4, reask: true, kind: "single", text: "Il sistema capirà le emozioni o lo stato d'animo di dipendenti, collaboratori, candidati o studenti, anche solo in parte?", options: ["sì", "no", NS], facts: ["usecase.art5.f"],
    when: (F) => F["usecase.annexIII.1c"] === true && F["usecase.art5.f"] !== true,
    map: (l, st) => l[0] === "sì" ? { facts: { "usecase.art5.f": true }, unknown: [] } : l[0] === NS ? { facts: {}, unknown: ["usecase.art5.f"] }
      : (st.openAreas.has("lavoro") || st.openAreas.has("istruzione") || EMO_CONTEXT_HINT.test(st.scopo)) ? { facts: {}, unknown: [], conflicts: ["usecase.art5.f"], signals: ["contradiction"] } : { facts: { "usecase.art5.f": false }, unknown: [] },
    pick: (s) => [s.insist.has("Q-PRH-F") ? "no" : s.E["usecase.art5.f"] === true ? "sì" : "no"] },
  { id: "Q-PRH-H", prio: 3.4, reask: true, kind: "single", text: "Servirà a identificare persone a distanza e in tempo reale in luoghi pubblici per conto delle forze di polizia?", options: ["sì", "no", NS], facts: ["usecase.art5.h"],
    when: (F) => F["usecase.annexIII.1a"] === true && F["usecase.art5.h"] !== true, map: (l) => tri("usecase.art5.h").map(l[0]), pick: (s) => [tri("usecase.art5.h").pick(s)] },
  { id: "Q-PRH-G", prio: 3.4, reask: true, kind: "single", text: "Servirà a dedurre da volti o voci l'origine, le opinioni, la religione, l'orientamento sessuale o l'appartenenza sindacale?", options: ["sì", "no", NS], facts: ["usecase.art5.g"],
    when: (F) => F["usecase.annexIII.1b"] === true && F["usecase.art5.g"] !== true, map: (l) => tri("usecase.art5.g").map(l[0]), pick: (s) => [tri("usecase.art5.g").pick(s)] },
  { id: "Q-PRF-01", prio: 3.5, kind: "single", text: "Il sistema valuta o prevede qualcosa su singole persone, per esempio rendimento, affidabilità, comportamento, interessi?", options: ["sì", "no", NS], facts: ["system.profiling"],
    when: (F) => pointTrue(F), map: (l) => tri("system.profiling").map(l[0]), pick: (s) => [tri("system.profiling").pick(s)] },
  {
    id: "Q-63-01", prio: 3.6, kind: "single", text: "Per capire se vale un'eccezione: che cosa fa il sistema nel lavoro della persona?",
    options: ["svolge solo un compito procedurale limitato", "migliora un lavoro già fatto da una persona", "segnala scostamenti da come si decideva prima, senza sostituire la valutazione", "prepara materiale per una valutazione che fa la persona", "nessuna di queste: propone o prende la decisione", NS],
    facts: ["usecase.art63Condition"], when: (F) => pointTrue(F) && F["system.profiling"] === false,
    map: (l) => { const i = ["svolge solo un compito procedurale limitato", "migliora un lavoro già fatto da una persona", "segnala scostamenti da come si decideva prima, senza sostituire la valutazione", "prepara materiale per una valutazione che fa la persona", "nessuna di queste: propone o prende la decisione"].indexOf(l[0]); return i < 0 ? { facts: {}, unknown: ["usecase.art63Condition"] } : { facts: { "usecase.art63Condition": ["a", "b", "c", "d", "none"][i] }, unknown: [] }; },
    pick: (s) => { const v = s.E["usecase.art63Condition"]; return [({ a: "svolge solo un compito procedurale limitato", b: "migliora un lavoro già fatto da una persona", c: "segnala scostamenti da come si decideva prima, senza sostituire la valutazione", d: "prepara materiale per una valutazione che fa la persona", none: "nessuna di queste: propone o prende la decisione" } as any)[v] ?? NS]; },
  },
  {
    id: "Q-ROL-01", prio: 4, always: true, kind: "grid", text: "Chi l'ha fatto e chi lo usa?", facts: ["usecase.developedBy", "usecase.usedByTenant", "usecase.offeredToThirdParties", "usecase.underTenantName"],
    rows: [
      { id: "chi", text: "Chi l'ha costruito?", options: ["noi", "un'azienda che l'ha fatto apposta per noi", "un fornitore, lo usiamo così com'è", "un fornitore, ma lo abbiamo configurato o collegato ai nostri dati o istruzioni", NS], facts: ["usecase.developedBy"],
        map: (l) => { const v = ({ noi: "tenant", "un'azienda che l'ha fatto apposta per noi": "commissioned", "un fornitore, lo usiamo così com'è": "vendor_product", "un fornitore, ma lo abbiamo configurato o collegato ai nostri dati o istruzioni": "vendor_product_customised" } as any)[l]; return v ? { facts: { "usecase.developedBy": v }, unknown: [] } : { facts: {}, unknown: ["usecase.developedBy"] }; },
        pick: (s) => ({ tenant: "noi", commissioned: "un'azienda che l'ha fatto apposta per noi", vendor_product: "un fornitore, lo usiamo così com'è", vendor_product_customised: "un fornitore, ma lo abbiamo configurato o collegato ai nostri dati o istruzioni" } as any)[s.E["usecase.developedBy"]] ?? NS },
      { id: "uso", text: "Chi lo userà?", options: ["solo noi", "noi, e lo daremo anche a clienti o ad altre organizzazioni", "solo clienti o altre organizzazioni: lo vendiamo o lo forniamo", NS], facts: ["usecase.usedByTenant", "usecase.offeredToThirdParties"],
        map: (l) => l === "solo noi" ? { facts: { "usecase.usedByTenant": true, "usecase.offeredToThirdParties": false }, unknown: [] }
          : l.startsWith("noi, e") ? { facts: { "usecase.usedByTenant": true, "usecase.offeredToThirdParties": true }, unknown: [] }
          : l.startsWith("solo clienti") ? { facts: { "usecase.usedByTenant": false, "usecase.offeredToThirdParties": true }, unknown: [] }
          : { facts: {}, unknown: ["usecase.usedByTenant", "usecase.offeredToThirdParties"] },
        pick: (s) => { const u = s.E["usecase.usedByTenant"], o = s.E["usecase.offeredToThirdParties"]; return u === true && o === false ? "solo noi" : u === true && o === true ? "noi, e lo daremo anche a clienti o ad altre organizzazioni" : u === false && o === true ? "solo clienti o altre organizzazioni: lo vendiamo o lo forniamo" : NS; } },
      { id: "nome", text: "Con quale nome lo vedono gli utenti?", options: ["il nostro nome o marchio", "quello del fornitore", "nessun nome", NS], facts: ["usecase.underTenantName"],
        map: (l) => (l === NS ? { facts: {}, unknown: ["usecase.underTenantName"] } : { facts: { "usecase.underTenantName": l === "il nostro nome o marchio" }, unknown: [] }),
        pick: (s) => (s.E["usecase.underTenantName"] === true ? "il nostro nome o marchio" : s.E["usecase.underTenantName"] === false ? "quello del fornitore" : NS) },
    ],
  },
  {
    id: "Q-ROL-04", prio: 4.1, kind: "multi", text: "Lo avete modificato rispetto a come ve lo dà il fornitore? Per esempio riaddestrato con vostri dati, o usato per uno scopo diverso da quello per cui lo vende?",
    options: ["riaddestrato", "modificato in altro modo", "scopo diverso", "nessuna", NS], facts: ["usecase.retrainedOnOwnData", "usecase.substantialModification", "usecase.purposeDiffersFromVendor"],
    when: (F) => ["vendor_product", "vendor_product_customised"].includes(F["usecase.developedBy"]) && highCandidate(F),
    map: (l) => (l.includes(NS) ? { facts: {}, unknown: ["usecase.retrainedOnOwnData", "usecase.substantialModification", "usecase.purposeDiffersFromVendor"] } : { facts: { "usecase.retrainedOnOwnData": l.includes("riaddestrato"), "usecase.substantialModification": l.includes("modificato in altro modo"), "usecase.purposeDiffersFromVendor": l.includes("scopo diverso") }, unknown: [] }),
    pick: (s) => { const l: string[] = []; if (s.E["usecase.retrainedOnOwnData"]) l.push("riaddestrato"); if (s.E["usecase.substantialModification"]) l.push("modificato in altro modo"); if (s.E["usecase.purposeDiffersFromVendor"]) l.push("scopo diverso"); return l.length ? l : ["nessuna"]; },
  },
  {
    id: "Q-ROL-05", prio: 4.2, kind: "single", text: "Lo comprate da un'azienda fuori dall'Unione europea per rivenderlo, o lo rivendete così com'è?", options: ["importiamo", "rivendiamo", "nessuna delle due"],
    facts: ["usecase.importsFromOutsideEu", "usecase.distributesThirdPartySystem"], when: (F) => F["usecase.offeredToThirdParties"] === true && F["usecase.developedBy"] !== "tenant",
    map: (l) => ({ facts: { "usecase.importsFromOutsideEu": l.includes("importiamo"), "usecase.distributesThirdPartySystem": l.includes("rivendiamo") }, unknown: [] }),
    pick: (s) => [s.E["usecase.importsFromOutsideEu"] ? "importiamo" : s.E["usecase.distributesThirdPartySystem"] ? "rivendiamo" : "nessuna delle due"],
  },
  { id: "Q-GPA-01", prio: 4.3, kind: "single", text: "State addestrando un modello di uso generale (tipo quelli delle chat) da mettere a disposizione di altri?", options: ["sì", "no", NS], facts: ["system.isGpaiModelProvider"],
    when: (F, st) => F["usecase.developedBy"] === "tenant" && /\b(addestr\w*|modello (linguistico|di uso generale))\b/i.test(st.scopo),
    map: (l) => tri("system.isGpaiModelProvider").map(l[0]), pick: (s) => [tri("system.isGpaiModelProvider").pick(s)] },
  {
    id: "Q-TRA-01", prio: 5, always: true, kind: "grid", text: "Sul modo in cui il sistema parla e produce contenuti:",
    facts: ["system.interactsWithNaturalPersons", "system.generatesSyntheticContent", "system.generatesDeepfake", "system.publishesTextPublicInterest", "usecase.outputsPublishedWithoutHumanReview"],
    rows: [
      { id: "parla", text: "Parla o scrive direttamente con persone (clienti, cittadini, dipendenti)?", ...tri("system.interactsWithNaturalPersons") },
      { id: "crea", text: "Crea testi, immagini, audio o video?", ...tri("system.generatesSyntheticContent") },
      { id: "realistici", text: "Crea o modifica immagini, video o audio realistici di persone, luoghi o fatti?", ...tri("system.generatesDeepfake") },
      { id: "pubblica", text: "Pubblicate testi prodotti dal sistema per informare il pubblico?", options: ["sì, e una persona li rivede prima", "sì, senza revisione", "no", NS], facts: ["system.publishesTextPublicInterest", "usecase.outputsPublishedWithoutHumanReview"],
        map: (l) => (l === NS ? { facts: {}, unknown: ["system.publishesTextPublicInterest"] } : { facts: { "system.publishesTextPublicInterest": l !== "no", "usecase.outputsPublishedWithoutHumanReview": l === "sì, senza revisione" }, unknown: [] }),
        pick: (s) => { const p = s.E["system.publishesTextPublicInterest"]; return p === null || p === undefined ? NS : !p ? "no" : s.E["usecase.outputsPublishedWithoutHumanReview"] ? "sì, senza revisione" : "sì, e una persona li rivede prima"; } },
    ],
  },
  {
    // R-11: categorie di dati al posto del sì/no; regola C-01 sul racconto (PERSON_HINT).
    id: "Q-DAT-01", prio: 6, always: true, kind: "multi", text: "Quali dati entrano nel sistema? Scegli tutto ciò che vale.",
    options: ["nessun dato che riguardi persone", "nomi, email, contatti", "CV, dati di lavoro o di studio", "dati economici o di pagamento", "salute", "volti, voci o altri dati biometrici", "opinioni, religione, origine, sindacato, vita sessuale", "condanne o reati", NS],
    facts: ["system.personalData", "system.specialCategories", "system.criminalData"],
    map: (l) => {
      if (l.includes(NS)) return { facts: {}, unknown: ["system.personalData", "system.specialCategories", "system.criminalData"] };
      if (l.includes("nessun dato che riguardi persone")) return { facts: { "system.personalData": false, "system.specialCategories": false, "system.criminalData": false }, unknown: [] };
      return { facts: { "system.personalData": true, "system.specialCategories": l.some((x) => ["salute", "volti, voci o altri dati biometrici", "opinioni, religione, origine, sindacato, vita sessuale"].includes(x)), "system.criminalData": l.includes("condanne o reati") }, unknown: [] };
    },
    pick: (s) => {
      if (s.E["system.personalData"] === null) return [NS];
      if (s.E["system.personalData"] === false) return ["nessun dato che riguardi persone"];
      const l = ["nomi, email, contatti"];
      if (s.E["system.specialCategories"]) l.push("salute");
      if (s.E["system.criminalData"]) l.push("condanne o reati");
      return l;
    },
  },
  {
    id: "Q-DAT-02", prio: 6.2, kind: "grid", text: "Sui dati delle persone e sugli effetti su di loro:",
    facts: ["system.usesExternalProcessor", "system.thirdCountryTransfer", "system.largeScale", "usecase.vendorTrainsOnTenantData", "usecase.dataProcessedOnBehalfOf", "system.affectsNaturalPersons", "system.profiling", "system.solelyAutomatedDecisionLegalEffects", "system.systematicMonitoringPublicArea"],
    when: (F) => F["system.personalData"] === true,
    rows: [
      { id: "fornitore", text: "Il fornitore (o il suo cloud) vede o conserva questi dati?", ...tri("system.usesExternalProcessor") },
      { id: "extraue", text: "I dati escono dall'Unione europea?", ...tri("system.thirdCountryTransfer") },
      { id: "quanti", text: "Più o meno quante persone riguarda?", options: ["poche: un ufficio o l'azienda", "molte: una regione o tutta Italia", NS], facts: ["system.largeScale"],
        map: (l) => (l === NS ? { facts: {}, unknown: ["system.largeScale"] } : { facts: { "system.largeScale": l.startsWith("molte") }, unknown: [] }),
        pick: (s) => (s.E["system.largeScale"] === true ? "molte: una regione o tutta Italia" : s.E["system.largeScale"] === false ? "poche: un ufficio o l'azienda" : NS) },
      { id: "addestra", text: "Il fornitore usa i vostri dati per migliorare i suoi modelli?", ...tri("usecase.vendorTrainsOnTenantData") },
      { id: "perchi", text: "Questi dati li trattate per voi o per conto dei vostri clienti?", options: ["per noi", "per conto dei clienti", "insieme a un'altra organizzazione", NS], facts: ["usecase.dataProcessedOnBehalfOf"],
        when: (F) => F["usecase.offeredToThirdParties"] === true,
        map: (l) => { const v = ({ "per noi": "self", "per conto dei clienti": "clients", "insieme a un'altra organizzazione": "joint" } as any)[l]; return v ? { facts: { "usecase.dataProcessedOnBehalfOf": v }, unknown: [] } : { facts: {}, unknown: ["usecase.dataProcessedOnBehalfOf"] }; },
        pick: (s) => ({ self: "per noi", clients: "per conto dei clienti", joint: "insieme a un'altra organizzazione" } as any)[s.E["usecase.dataProcessedOnBehalfOf"]] ?? NS },
      { id: "decide", text: "Il risultato serve a decidere qualcosa su persone, anche solo come suggerimento?", ...tri("system.affectsNaturalPersons"), when: (F) => !known(F["system.affectsNaturalPersons"]) },
      { id: "profila", text: "Valuta o prevede qualcosa su singole persone (rendimento, affidabilità, comportamento, interessi)?", ...tri("system.profiling"), when: (F) => !known(F["system.profiling"]) },
      { id: "automatico", text: "Ci sono casi in cui il risultato vale senza che una persona lo guardi?", ...tri("system.solelyAutomatedDecisionLegalEffects") },
      { id: "luoghi", text: "Osserva in modo continuo luoghi aperti al pubblico (negozi, strade, sale d'attesa)?", ...tri("system.systematicMonitoringPublicArea") },
    ],
  },
  {
    id: "Q-LAV-01", prio: 7, kind: "grid", text: "Sul lavoro dei dipendenti:", facts: ["system.usedInWorkplace", "system.enablesRemoteMonitoringOfWorkers", "system.decidesOnEmployment", "system.affectsWorkOrganisation"],
    when: (F, st) => st.openAreas.has("lavoro") || highCandidate(F) || WORK_HINT.test(st.scopo),
    rows: [
      { id: "usato", text: "Lo useranno dipendenti nel loro lavoro, o ha effetti su di loro?", ...tri("system.usedInWorkplace") },
      { id: "controllo", text: "Permette, anche senza volerlo, di vedere che cosa fa un singolo dipendente, quanto lavora, quando, come?", ...tri("system.enablesRemoteMonitoringOfWorkers") },
      { id: "decisioni", text: "Contribuisce a decisioni su assunzioni, sanzioni, valutazioni o cessazioni?", ...tri("system.decidesOnEmployment"), when: (F) => !known(F["system.decidesOnEmployment"]) },
      { id: "organizzazione", text: "Cambia come è organizzato il lavoro: ritmi, turni, compiti, carichi?", ...tri("system.affectsWorkOrganisation"), when: (F) => !known(F["system.affectsWorkOrganisation"]) },
    ],
  },
  {
    // R-20: risposte chiuse coerenti con il fatto.
    id: "Q-OPE-01", prio: 8, kind: "grid", text: "Due dettagli per chi lo userà:", facts: ["system.deployerControlsInputData", "system.logsUnderTenantControl"],
    when: (F) => highCandidate(F) && F["usecase.usedByTenant"] === true,
    rows: [
      { id: "input", text: "Chi decide quali dati entrano nel sistema?", options: ["noi", "il fornitore", NS], facts: ["system.deployerControlsInputData"],
        map: (l) => (l === NS ? { facts: {}, unknown: ["system.deployerControlsInputData"] } : { facts: { "system.deployerControlsInputData": l === "noi" }, unknown: [] }),
        pick: (s) => (s.E["system.deployerControlsInputData"] === true ? "noi" : s.E["system.deployerControlsInputData"] === false ? "il fornitore" : NS) },
      { id: "log", text: "Il registro di ciò che fa il sistema (log) è sotto il vostro controllo?", ...tri("system.logsUnderTenantControl") },
    ],
  },
];

export const byId2 = (id: string, extra: Q2[] = []) => BANK2.find((q) => q.id === id) ?? extra.find((q) => q.id === id);

// ---------- domande di verifica generate dal racconto (R-02, R-11) ----------
export function areaCheck(area: (typeof AREAS)[number], quote: string, strong: boolean): Q2 {
  const keys = areaKeys(area);
  if (strong) return {
    id: "CHK-AREA-" + area.key, prio: 3.2, kind: "single",
    text: `Nel racconto hai scritto «${quote}». Il sistema servirà, anche solo come aiuto, a ${area.label}?`,
    options: ["sì", "no", NS], facts: keys,
    map: (l) => l[0] === "sì" ? { facts: {}, unknown: [], openAreas: [area.key], reopen: keys } as any
      : l[0] === NS ? { facts: {}, unknown: keys }
      : { facts: {}, unknown: [], conflicts: keys, signals: ["contradiction"] },
    pick: (s) => [s.insist.has("CHK-AREA-" + area.key) ? "no" : s.areasTouched.has(area.key) || keys.some((k) => s.E[k] === true) ? "sì" : "no"],
  };
  // indizio debole: domanda di fatto, la risposta vale come dichiarazione
  const facts: Record<string, { text: string; opts: { label: string; set: Facts; open?: string }[] }> = {
    biometria: { text: `Hai scritto «${quote}». Le immagini o le voci servono a riconoscere chi è una persona o a capire le sue emozioni?`, opts: [{ label: "riconoscere chi è una persona", set: { "usecase.annexIII.1a": true }, open: "biometria" }, { label: "capire emozioni", set: { "usecase.annexIII.1c": true, "system.emotionRecognitionOrBiometricCategorisation": true }, open: "biometria" }, { label: "nessuna delle due", set: {} }] },
    prodotti: { text: `Hai scritto «${quote}». Il sistema può fermare, avviare o comandare una macchina o un dispositivo, o fa parte della sua sicurezza?`, opts: [{ label: "sì", set: { "usecase.annexIProductOrSafetyComponent": true }, open: "prodotti" }, { label: "no", set: {} }] },
    infrastrutture: { text: `Hai scritto «${quote}». Il sistema può intervenire direttamente sul funzionamento della rete?`, opts: [{ label: "sì", set: { "usecase.annexIII.2": true } }, { label: "no, solo previsioni o analisi", set: {} }] },
    lavoro: { text: `Hai scritto «${quote}». Il sistema assegna turni o compiti alle persone in base al loro comportamento o rendimento?`, opts: [{ label: "sì", set: { "usecase.annexIII.4b": true, "system.affectsWorkOrganisation": true }, open: "lavoro" }, { label: "no", set: {} }] },
    credito: { text: `Hai scritto «${quote}». Il sistema valuta l'affidabilità economica di persone o il prezzo di polizze vita o salute?`, opts: [{ label: "sì", set: {}, open: "credito" }, { label: "no", set: {} }] },
    istruzione: { text: `Hai scritto «${quote}». Il sistema ammette, valuta o sorveglia i partecipanti?`, opts: [{ label: "sì", set: {}, open: "istruzione" }, { label: "no", set: {} }] },
    servizi: { text: `Hai scritto «${quote}». Il sistema decide chi riceve una prestazione pubblica?`, opts: [{ label: "sì", set: {}, open: "servizi" }, { label: "no", set: {} }] },
  };
  const d = facts[area.key];
  return {
    id: "CHK-AREA-" + area.key, prio: 3.2, kind: "single", text: d.text, options: d.opts.map((o) => o.label).concat([NS]), facts: keys,
    map: (l) => {
      if (l[0] === NS) return { facts: {}, unknown: keys };
      const o = d.opts.find((x) => x.label === l[0])!;
      const yes = Object.keys(o.set).length > 0 || !!o.open;
      return { facts: o.set, unknown: [], openAreas: o.open ? [o.open] : [], reopen: o.open ? keys.filter((k) => !(k in o.set)) : [], signals: yes ? [] : ["area_hint_denied"] } as any;
    },
    pick: (s) => {
      for (const o of d.opts) if (Object.keys(o.set).length && Object.entries(o.set).every(([k, v]) => s.E[k] === v)) return [o.label];
      for (const o of d.opts) if (o.open && !Object.keys(o.set).length && (s.areasTouched.has(area.key) || keys.some((k) => s.E[k] === true))) return [o.label];
      return [d.opts[d.opts.length - 1].label];
    },
  };
}

export function dataCheck(quote: string): Q2 {
  const base = BANK2.find((q) => q.id === "Q-DAT-01")!;
  return {
    ...base, id: "CHK-DAT", prio: 6.1, always: false,
    text: `Nel racconto hai scritto «${quote}»: di solito contiene dati di persone (anche solo nomi o email). Quali dati entrano davvero nel sistema?`,
    map: (l, st) => (l.includes("nessun dato che riguardi persone") ? { facts: {}, unknown: [], conflicts: ["system.personalData"], signals: ["contradiction"] } : base.map!(l, st)),
    pick: (s) => (s.insist.has("CHK-DAT") ? ["nessun dato che riguardi persone"] : base.pick!(s)),
  };
}
