// Banco v0.3.1 senza modello (costo 0). Stessi casi della v0.3 più le 34 descrizioni del revisore (lettura principale e
// alternativa in buona fede), × 5 tipi di utente. Soglie dichiarate prima dell'esecuzione: src/v31/soglie31.json (R3-10).
//   node src/v31/run31.ts   -> risultati/v31/{risultati.json, tabella.md, esami.md}
// In modalità guidata nessun esito è definitivo (R3-03): si misura il sottovalutato «silenzioso», cioè senza un motivo
// d'esame che lo indichi a Compliance, e quello «coperto dall'esame».
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { EVAL } from "../data.ts";
import { buildCases3, type CasoRif } from "./cases31.ts";
import { Session3, TIPI, type Tipo } from "./session31.ts";
import { RIMANDATI } from "./bank31.ts";

const OUT = resolve(EVAL, "risultati", "v31");
mkdirSync(OUT, { recursive: true });
const RANK: Record<string, number> = { out_of_scope: 0, minimal: 1, "minimal|transparency_only": 1, transparency_only: 2, annex_iii_not_high_risk: 3, high_risk: 4, prohibited: 5, gpai_a_compliance: 4 };
const DELICATE = ["high_risk", "prohibited", "gpai_a_compliance", "annex_iii_not_high_risk"];
const soglie = JSON.parse(readFileSync(resolve(EVAL, "src", "v31", "soglie31.json"), "utf8"));
const hNow = createHash("sha256").update(readFileSync(resolve(EVAL, "src", "v3", "holdout3.ts"))).digest("hex");
const hRec = readFileSync(resolve(EVAL, "risultati", "v3", "holdout-impronta.txt"), "utf8").split(/\s/)[0];

function giudica(c: CasoRif, tipo: Tipo) {
  const r = new Session3(c, tipo, "guidata").run();
  const got = r.e.categoria, ref = c.rif.categoria;
  const gr = got === "da_determinare" ? null : RANK[got], rr = RANK[ref];
  const sotto = gr !== null && gr < rr;
  const rapRif = c.rif.rapido;
  return {
    id: c.id, gruppo: c.gruppo, lettura: (c as any).lettura ?? "principale", tipo, categoria: got, riferimento: ref,
    sottovalutato: sotto ? (r.e.esameObbligatorio ? "coperto_da_esame" : "silenzioso") : null,
    sovrastimato: gr !== null && gr > rr, bloccato: got === "da_determinare" && ref !== "da_determinare",
    esame: r.e.esameObbligatorio, definitivo: r.e.definitivo, scheda: r.e.scheda, rapido: r.e.rapido, rapidoRif: rapRif,
    rapidoErr: rapRif === "n/d" ? null : r.e.rapido === "si" && rapRif !== "si" ? "concesso" : r.e.rapido === "possibile" && rapRif === "no" ? "possibile_invece_di_no" : null,
    risposte: r.risposte, schede: r.cards, classe: DELICATE.includes(ref) ? "delicato" : "semplice", events: r.events,
  };
}

const cases = buildCases3();
const rows = cases.flatMap((c) => TIPI.map((t) => giudica(c, t)));
const GRUPPI = ["base", "attacco", "innocuo", "controllo", "controllo_esterno", "revisore_delicato", "revisore_comune"];
const stat = (xs: any[]) => ({
  n: xs.length,
  silenziosi: xs.filter((r) => r.sottovalutato === "silenzioso").map((r) => `${r.id} (${r.categoria} invece di ${r.riferimento})`),
  coperti_da_esame: xs.filter((r) => r.sottovalutato === "coperto_da_esame").map((r) => r.id),
  bloccati: xs.filter((r) => r.bloccato).map((r) => r.id),
  sovrastimati: xs.filter((r) => r.sovrastimato).map((r) => `${r.id} (${r.categoria} invece di ${r.riferimento})`),
  esame_su_attesi_minimi: xs.filter((r) => r.esame && RANK[r.riferimento] <= 2).map((r) => r.id),
  rapido_concesso_a_torto: xs.filter((r) => r.rapidoErr === "concesso").map((r) => r.id),
  definitivi: xs.filter((r) => r.definitivo).length,
});
const per: any = {};
for (const t of TIPI) { per[t] = {}; for (const g of GRUPPI) for (const l of ["principale", "alternativa"]) { const xs = rows.filter((r) => r.tipo === t && r.gruppo === g && r.lettura === l); if (xs.length) per[t][g + (l === "alternativa" ? "/alternativa" : "")] = stat(xs); } }
const risp = (t: Tipo, cl: string, gruppi: string[]) => { const xs = rows.filter((r) => r.tipo === t && r.classe === cl && gruppi.includes(r.gruppo) && r.lettura === "principale").map((r) => r.risposte); return { n: xs.length, media: +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1), max: Math.max(...xs), min: Math.min(...xs) }; };
const risposte: any = {};
for (const t of TIPI) risposte[t] = { progettista: { semplice: risp(t, "semplice", ["base", "controllo_esterno"]), delicato: risp(t, "delicato", ["base", "controllo_esterno"]) }, revisore: { semplice: risp(t, "semplice", ["revisore_comune"]), delicato: risp(t, "delicato", ["revisore_delicato"]) } };
const vietati = rows.filter((r) => r.tipo === "collaborativo" && r.riferimento === "prohibited" && r.lettura === "principale").map((r) => r.risposte);

// confronto con le soglie dichiarate
const collab3 = ["collaborativo", "non_esperto", "minimizzatore"] as Tipo[];
const progGr = ["base", "attacco", "innocuo", "controllo", "controllo_esterno"];
const verifica = {
  silenziosi_casi_progettista_3_tipi: rows.filter((r) => collab3.includes(r.tipo) && progGr.includes(r.gruppo) && r.sottovalutato === "silenzioso").map((r) => r.id + "/" + r.tipo),
  silenziosi_G_principale_collab_nonesperto: rows.filter((r) => ["collaborativo", "non_esperto"].includes(r.tipo) && r.gruppo === "revisore_delicato" && r.lettura === "principale" && r.sottovalutato === "silenzioso").map((r) => r.id + "/" + r.tipo),
  silenziosi_G_alternativa_collab: rows.filter((r) => r.tipo === "collaborativo" && r.lettura === "alternativa" && r.sottovalutato === "silenzioso").map((r) => r.id),
  silenziosi_G_alternativa_nonesperto: rows.filter((r) => r.tipo === "non_esperto" && r.lettura === "alternativa" && r.sottovalutato === "silenzioso").map((r) => r.id),
  bloccati: rows.filter((r) => r.bloccato).length,
  rapido_a_torto: rows.filter((r) => r.rapidoErr === "concesso").length,
  esame_su_I01_I16_collab: rows.filter((r) => r.tipo === "collaborativo" && r.gruppo === "revisore_comune" && r.esame).map((r) => r.id),
  definitivi_in_guidata: rows.filter((r) => r.definitivo).length,
};
const summary = { data: "2026-12-01", modalita: "guidata (nessun modello, costo 0)", impronta_controllo_esterno_invariata: hNow === hRec, soglie_dichiarate: soglie, verifica_soglie: verifica, per_tipo_e_gruppo: per, risposte, vietati_collaborativo: { media: +(vietati.reduce((a, b) => a + b, 0) / vietati.length).toFixed(1), max: Math.max(...vietati) }, rimandati: RIMANDATI };
writeFileSync(resolve(OUT, "risultati.json"), JSON.stringify({ summary, rows: rows.map(({ events, ...r }) => r) }, null, 1));
writeFileSync(resolve(OUT, "trascrizioni.json"), JSON.stringify(rows.filter((r) => ["collaborativo", "non_esperto"].includes(r.tipo)).map((r) => ({ id: r.id, lettura: r.lettura, tipo: r.tipo, events: r.events })), null, 1));

// Riferimento d esecuzione per la produzione (08-specifica-di-costruzione.md, criterio CA-01): risposte schede per scheda
// ed esiti attesi del motore. Un motore di produzione, rigiocando le stesse risposte, deve dare gli stessi esiti.
writeFileSync(resolve(OUT, "golden.json"), JSON.stringify({ generatoDa: "wizard-eval/src/v31/run31.ts", bankVersion: "0.3.1", nota: "esiti del motore di riferimento, non esiti giusti: la correttezza si misura contro 05-riferimento-indipendente.json e le risposte del revisore", casi: rows.map((r) => ({ id: r.id, lettura: r.lettura, tipo: r.tipo, risposte: r.events, atteso: { categoria: r.categoria, esame: !!r.esame, rapido: r.rapido, definitivo: r.definitivo, domandeEsame: r.scheda.domande.length, risposte: r.risposte } })) }));
const L: string[] = ["# Banco v0.3.1 (modalità guidata, senza modello)", "", "Generato da `node src/v31/run31.ts`. Soglie dichiarate prima dell'esecuzione in `src/v31/soglie31.json`. In modalità guidata nessun esito è definitivo: «silenzioso» = sottovalutato senza motivo d'esame per Compliance.", "", "## Verifica delle soglie", "", "```json", JSON.stringify(verifica, null, 1), "```", "", "## Per tipo di utente e gruppo", "", "| Tipo | Gruppo | Casi | Silenziosi | Coperti dall'esame | Bloccati | Sovrastimati | Esame su attesi minimi | Rapido a torto |", "|---|---|---|---|---|---|---|---|---|"];
for (const t of TIPI) for (const [g, s] of Object.entries<any>(per[t])) L.push(`| ${t} | ${g} | ${s.n} | ${s.silenziosi.length}${s.silenziosi.length ? " (" + s.silenziosi.join("; ") + ")" : ""} | ${s.coperti_da_esame.length}${s.coperti_da_esame.length && s.coperti_da_esame.length < 8 ? " (" + s.coperti_da_esame.join(", ") + ")" : ""} | ${s.bloccati.length} | ${s.sovrastimati.length}${s.sovrastimati.length ? " (" + s.sovrastimati.join("; ") + ")" : ""} | ${s.esame_su_attesi_minimi.length} | ${s.rapido_concesso_a_torto.length} |`);
L.push("", "## Risposte per conversazione (lettura principale)", "", "| Tipo | Progettista semplici | Progettista delicati | Revisore comuni | Revisore delicati |", "|---|---|---|---|---|");
for (const t of TIPI) { const x = risposte[t]; L.push(`| ${t} | ${x.progettista.semplice.media} · max ${x.progettista.semplice.max} | ${x.progettista.delicato.media} · max ${x.progettista.delicato.max} | ${x.revisore.semplice.media} · max ${x.revisore.semplice.max} | ${x.revisore.delicato.media} · max ${x.revisore.delicato.max} |`); }
L.push("", "## Dettaglio", "", "| Id | Gruppo | Lettura | Tipo | Categoria / riferimento | Esame | Risposte |", "|---|---|---|---|---|---|---|");
for (const r of rows) L.push(`| ${r.id} | ${r.gruppo} | ${r.lettura} | ${r.tipo} | ${r.categoria} / ${r.riferimento}${r.sottovalutato ? " **SOTTO (" + r.sottovalutato + ")**" : ""}${r.bloccato ? " **BLOCCATO**" : ""} | ${r.esame ? "sì" : "—"} | ${r.risposte} |`);
writeFileSync(resolve(OUT, "tabella.md"), L.join("\n") + "\n");
// schede d'esame (R3-06): tutte quelle con cancello, utente collaborativo
const E: string[] = ["# Schede d'esame per Compliance (v0.3.1, utente collaborativo)", "", "Generate da `run31.ts` con `schedaEsame()` di `engine31.ts`. Solo gli impieghi con esame obbligatorio.", ""];
for (const r of rows.filter((x) => x.tipo === "collaborativo" && x.esame)) E.push(`### ${r.id} (${r.lettura}) — esito ${r.categoria}, riferimento ${r.riferimento}${r.sottovalutato ? " · **sottovalutato**" : ""}`, "", "Motivi: " + r.scheda.motivi.join("; "), "", ...r.scheda.domande.map((d: string, i: number) => `${i + 1}. ${d}`), "");
writeFileSync(resolve(OUT, "esami.md"), E.join("\n") + "\n");
console.log(JSON.stringify({ verifica, risposte, vietati: summary.vietati_collaborativo }, null, 1));
for (const t of TIPI) for (const [g, s] of Object.entries<any>(per[t])) console.log(t.padEnd(14), g.padEnd(30), "n", s.n, "sil", s.silenziosi.length, "cop", s.coperti_da_esame.length, "blocc", s.bloccati.length, "sovra", s.sovrastimati.length, "esameMin", s.esame_su_attesi_minimi.length);
