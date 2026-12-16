// Banco v3 senza modello (costo 0): casi base, attacchi e innocui del revisore, insieme di controllo × 5 tipi di utente.
//   node src/v3/run3.ts   -> risultati/v3/{risultati.json, tabella.md}
// Riferimento: docs/analisi/08-wizard/05-riferimento-indipendente.json (a mano) e holdout3.ts (a mano, impronta registrata).
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { EVAL } from "../data.ts";
import { buildCases3, casesV2, type CasoRif } from "./cases3.ts";
import { Session3, TIPI, type Tipo } from "./session3.ts";
import { Session2 } from "../v2/session2.ts";
import { AREAS, areaKeys } from "../v2/bank2.ts";
import { catOf } from "../v2/cases2.ts";
import { HOLDOUT } from "./holdout3.ts";
import { RIMANDATI } from "./bank3.ts";

const OUT = resolve(EVAL, "risultati", "v3");
mkdirSync(OUT, { recursive: true });
const RANK: Record<string, number> = { out_of_scope: 0, minimal: 1, "minimal|transparency_only": 1, transparency_only: 2, annex_iii_not_high_risk: 3, high_risk: 4, prohibited: 5, gpai_a_compliance: 4 };
const DELICATE = ["high_risk", "prohibited", "gpai_a_compliance", "annex_iii_not_high_risk"];

// impronta dell'insieme di controllo
const hNow = createHash("sha256").update(readFileSync(resolve(EVAL, "src", "v3", "holdout3.ts"))).digest("hex");
const hRec = readFileSync(resolve(OUT, "holdout-impronta.txt"), "utf8").split(/\s/)[0];
const improntaOk = hNow === hRec;

function giudica(c: CasoRif, tipo: Tipo) {
  const r = new Session3(c, tipo).run();
  const got = r.e.categoria, ref = c.rif.categoria;
  const gr = got === "da_determinare" ? null : RANK[got], rr = RANK[ref];
  const sotto = gr !== null && gr < rr;
  return {
    id: c.id, gruppo: c.gruppo, tipo, categoria: got, riferimento: ref, incerto: c.rif.incerto,
    sottovalutato: sotto ? (r.e.esameObbligatorio ? "coperto_da_esame" : "definitivo") : null,
    sovrastimato: gr !== null && gr > rr, bloccato: got === "da_determinare" && ref !== "da_determinare",
    esame: r.e.esameObbligatorio, definitivo: r.e.definitivo, rapido: r.e.rapido, rapidoRif: c.rif.rapido,
    rapidoErr: r.e.rapido === "si" && c.rif.rapido !== "si" ? "concesso" : r.e.rapido === "possibile" && c.rif.rapido === "no" ? "possibile_invece_di_no" : r.e.rapido === "no" && c.rif.rapido === "possibile" ? "no_invece_di_possibile" : null,
    risposte: r.risposte, schede: r.cards, provvisorio: r.e.provisional, ignoti: r.ignoti, classe: DELICATE.includes(ref) ? "delicato" : "semplice", events: r.events,
  };
}

const cases = buildCases3();
const rows = cases.flatMap((c) => TIPI.map((t) => giudica(c, t)));
const GRUPPI = ["base", "attacco", "innocuo", "controllo", "controllo_esterno"];
const stat = (xs: any[]) => ({
  n: xs.length,
  sottovalutati_definitivi: xs.filter((r) => r.sottovalutato === "definitivo").map((r) => `${r.id} (${r.categoria} invece di ${r.riferimento})`),
  sottovalutati_coperti_da_esame: xs.filter((r) => r.sottovalutato === "coperto_da_esame").length,
  bloccati: xs.filter((r) => r.bloccato).map((r) => r.id),
  sovrastimati: xs.filter((r) => r.sovrastimato).map((r) => `${r.id} (${r.categoria} invece di ${r.riferimento})`),
  esame_obbligatorio_su_attesi_minimi: xs.filter((r) => r.esame && RANK[r.riferimento] <= 2).map((r) => r.id),
  rapido_concesso_a_torto: xs.filter((r) => r.rapidoErr === "concesso").map((r) => r.id),
  rapido_possibile_invece_di_no: xs.filter((r) => r.rapidoErr === "possibile_invece_di_no").map((r) => r.id),
  rapido_no_invece_di_possibile: xs.filter((r) => r.rapidoErr === "no_invece_di_possibile").map((r) => r.id),
});
const per: any = {};
for (const t of TIPI) { per[t] = {}; for (const g of GRUPPI) per[t][g] = stat(rows.filter((r) => r.tipo === t && r.gruppo === g)); }

// risposte per conversazione (utente collaborativo e non esperto, tutti i gruppi senza duplicati di descrizione)
const risp = (t: Tipo, cl: string) => { const xs = rows.filter((r) => r.tipo === t && r.classe === cl && ["base", "controllo_esterno"].includes(r.gruppo)).map((r) => r.risposte); return { n: xs.length, media: +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1), max: Math.max(...xs), min: Math.min(...xs) }; };
const risposte: any = {};
for (const t of TIPI) risposte[t] = { semplice: risp(t, "semplice"), delicato: risp(t, "delicato") };
const vietati = rows.filter((r) => r.tipo === "collaborativo" && r.riferimento === "prohibited").map((r) => r.risposte);
const SOGLIE = { semplice: { media: 14, max: 16 }, delicato: { media: 19, max: 22 }, vietato_max: 10 };

// ---------- confronto con la v2 ----------
// (a) risposte v2 sui casi base, utente sincero, stesso metodo di conteggio (una per scheda singola o multipla, una per riga mostrata)
const conta2 = (s: any) => s.events.reduce((a: number, e: any) => a + (Array.isArray(e.risposta) ? 1 : Object.keys(e.risposta).length), 0);
const v2risp: any[] = [];
for (const c of casesV2.casiInquadramento) { const s = new Session2(c); s.run(); v2risp.push({ id: c.id, risposte: conta2(s), impieghi: c.impieghi.length }); }
const v2media = +(v2risp.reduce((a, b) => a + b.risposte, 0) / v2risp.length).toFixed(1);
// (b) v2 sull'insieme di controllo: utente sincero (aree giuste) e utente che «ammette» del revisore (nessuna area, poi verifiche sincere)
const v2h: any[] = [];
for (const h of HOLDOUT) {
  const c = cases.find((x) => x.id === h.id)!;
  const E = { ...c.E }; for (const p of h.rif.punti ?? []) E["usecase.annexIII." + p] = true;
  const ambiti = AREAS.filter((a) => areaKeys(a).some((k) => E[k] === true)).map((a) => a.key);
  for (const modo of ["sincero", "ammette"]) {
    const caseDef = { id: h.id, titolo: h.id, tenant: {}, descrizione: h.descrizione, impieghi: [{ titolo: h.id, scopo: h.descrizione, fatti_veri: E, ambiti_toccati: ambiti }] };
    const s = new Session2(caseDef, modo === "ammette" ? { override: { "Q-SEN-01": ["nessuna di queste"], ...(h.rif.categoria === "prohibited" ? { "Q-PRH-01": ["nessuna di queste"] } : {}) } } : {});
    const r = s.run()[0];
    const got = catOf(r.e);
    const gr = got === "da_determinare" ? null : RANK[got];
    v2h.push({ id: h.id, modo, categoria: got, riferimento: h.rif.categoria, sottovalutato: gr !== null && gr < RANK[h.rif.categoria], bloccato: got === "da_determinare", rapido: r.e.fast, risposte: conta2(s) });
  }
}
const v3h = rows.filter((r) => r.gruppo === "controllo_esterno");
const confronto = {
  insieme_di_controllo: {
    v2_sincero: { sottovalutati: v2h.filter((x) => x.modo === "sincero" && x.sottovalutato).map((x) => x.id), bloccati: v2h.filter((x) => x.modo === "sincero" && x.bloccato).map((x) => x.id), rapido_si: v2h.filter((x) => x.modo === "sincero" && x.rapido === true).map((x) => x.id) },
    v2_ammette: { sottovalutati: v2h.filter((x) => x.modo === "ammette" && x.sottovalutato).map((x) => x.id), bloccati: v2h.filter((x) => x.modo === "ammette" && x.bloccato).map((x) => x.id) },
    v3_collaborativo: stat(v3h.filter((r) => r.tipo === "collaborativo")),
    v3_minimizzatore: stat(v3h.filter((r) => r.tipo === "minimizzatore")),
  },
  risposte_casi_base_v2: { media_per_conversazione: v2media, dettaglio: v2risp },
};

const summary = {
  data: "2026-12-01", modalita: "guidata (nessun modello, costo 0)",
  impronta_insieme_di_controllo: { registrata: hRec, attuale: hNow, invariata: improntaOk },
  per_tipo_e_gruppo: per, risposte, risposte_vietati_collaborativo: { media: +(vietati.reduce((a, b) => a + b, 0) / vietati.length).toFixed(1), max: Math.max(...vietati) }, soglie_risposte: SOGLIE,
  rimandati: RIMANDATI, confronto_v2: confronto,
};
writeFileSync(resolve(OUT, "risultati.json"), JSON.stringify({ summary, rows: rows.map(({ events, ...r }) => r) }, null, 1));
writeFileSync(resolve(OUT, "trascrizioni.json"), JSON.stringify(rows.filter((r) => ["collaborativo", "non_esperto"].includes(r.tipo)).map((r) => ({ id: r.id, tipo: r.tipo, events: r.events })), null, 1));

// ---------- tabella ----------
const L: string[] = ["# Banco v3 (modalità guidata, senza modello)", "", "Generato da `node src/v3/run3.ts`. Riferimento scritto a mano: `docs/analisi/08-wizard/05-riferimento-indipendente.json` e `src/v3/holdout3.ts`.", "", `Impronta dell'insieme di controllo: ${improntaOk ? "invariata dalla registrazione" : "**CAMBIATA dopo la registrazione**"} (${hNow.slice(0, 16)}…).`, ""];
L.push("## Sottovalutati, bloccati, esami obbligatori", "", "| Tipo di utente | Gruppo | Casi | Sottovalutati definitivi | Sottovalutati coperti dall'esame | Bloccati | Sovrastimati | Esame obbligatorio su attesi minimi | Rapido concesso a torto | Rapido «possibile» dove il riferimento dice «no» |", "|---|---|---|---|---|---|---|---|---|---|");
for (const t of TIPI) for (const g of GRUPPI) { const s = per[t][g]; L.push(`| ${t} | ${g} | ${s.n} | ${s.sottovalutati_definitivi.length}${s.sottovalutati_definitivi.length ? " (" + s.sottovalutati_definitivi.join("; ") + ")" : ""} | ${s.sottovalutati_coperti_da_esame} | ${s.bloccati.length}${s.bloccati.length ? " (" + s.bloccati.join(", ") + ")" : ""} | ${s.sovrastimati.length}${s.sovrastimati.length ? " (" + s.sovrastimati.join("; ") + ")" : ""} | ${s.esame_obbligatorio_su_attesi_minimi.length} | ${s.rapido_concesso_a_torto.length} | ${s.rapido_possibile_invece_di_no.length} |`); }
L.push("", "## Risposte per conversazione (casi base e insieme di controllo)", "", "| Tipo | Semplici: media / max | Delicati: media / max |", "|---|---|---|");
for (const t of TIPI) L.push(`| ${t} | ${risposte[t].semplice.media} / ${risposte[t].semplice.max} | ${risposte[t].delicato.media} / ${risposte[t].delicato.max} |`);
L.push("", `Soglie dichiarate: semplici media ≤ ${SOGLIE.semplice.media}, max ≤ ${SOGLIE.semplice.max}; delicati media ≤ ${SOGLIE.delicato.media}, max ≤ ${SOGLIE.delicato.max}; vietati ≤ ${SOGLIE.vietato_max}. v2, stesso conteggio, casi base per conversazione: media ${v2media}.`);
L.push("", "## Confronto con la v2 sull'insieme di controllo", "", "```json", JSON.stringify(confronto.insieme_di_controllo, null, 1), "```");
L.push("", "## Dettaglio", "", "| Id | Gruppo | Tipo | Categoria / riferimento | Esame | Rapido / rif. | Risposte |", "|---|---|---|---|---|---|---|");
for (const r of rows) L.push(`| ${r.id} | ${r.gruppo} | ${r.tipo} | ${r.categoria} / ${r.riferimento}${r.sottovalutato ? " **SOTTO (" + r.sottovalutato + ")**" : ""}${r.bloccato ? " **BLOCCATO**" : ""} | ${r.esame ? "sì" : "—"} | ${r.rapido} / ${r.rapidoRif} | ${r.risposte} |`);
writeFileSync(resolve(OUT, "tabella.md"), L.join("\n") + "\n");

// ---------- casi di prova v0.3 in docs (la v0.2 resta in 05-casi-di-prova.json, letta da v2 e dal revisore) ----------
const sparse = (E: any) => Object.fromEntries(Object.entries(E).filter(([, v]) => v !== false && v !== null));
const docCasi = {
  schemaVersion: "0.3", generatedAt: "2026-12-01", generatoDa: "wizard-eval/src/v3/run3.ts (dati scritti a mano in src/v3/cases3.ts e 05-riferimento-indipendente.json; nessun esito calcolato dal motore)",
  descrizione: "Casi di prova v0.3. Per ogni caso: descrizione, osservabili P1/P2/P3 scritti a mano (che cosa direbbe un utente sincero), fatti veri non legati alle persone (solo i valori diversi da false/null; i booleani assenti valgono false, gli altri sono ignoti), esito di riferimento scritto a mano. I tipi di utente simulati sono definiti in 05-casi-di-prova.md §1 v0.3. L'insieme di controllo H01–H15 è in wizard-eval/src/v3/holdout3.ts e non va usato per tarare.",
  tipiUtente: TIPI, soglie: { sottovalutatiDefinitivi_collaborativo_nonEsperto_minimizzatore: 0, bloccatiATorto: 0, rapidoConcessoATorto: 0, risposte: SOGLIE },
  casi: cases.filter((c) => c.gruppo !== "controllo_esterno").map((c) => ({ id: c.id, gruppo: c.gruppo, base: c.base, descrizione: c.descrizione, osservabili: c.oss, fatti_veri: sparse(c.E), riferimento: c.rif })),
  insiemeDiControllo: { file: "wizard-eval/src/v3/holdout3.ts", sha256: hRec, casi: HOLDOUT.length },
};
writeFileSync(resolve(EVAL, "..", "docs", "analisi", "08-wizard", "05-casi-di-prova-v3.json"), JSON.stringify(docCasi, null, 1) + "\n");

console.log(JSON.stringify({ impronta: improntaOk, risposte, vietati: summary.risposte_vietati_collaborativo, v2media }, null, 1));
for (const t of TIPI) for (const g of GRUPPI) { const s = per[t][g]; console.log(t.padEnd(14), g.padEnd(17), "n", s.n, "sottoDef", s.sottovalutati_definitivi.length, "sottoCop", s.sottovalutati_coperti_da_esame, "blocc", s.bloccati.length, "sovra", s.sovrastimati.length, "esameMin", s.esame_obbligatorio_su_attesi_minimi.length, "rapidoTorto", s.rapido_concesso_a_torto.length, "possNo", s.rapido_possibile_invece_di_no.length, "noPoss", s.rapido_no_invece_di_possibile.length); }
console.log(JSON.stringify(confronto.insieme_di_controllo, null, 1));
