// Verifica del revisore sulla v0.3: descrizioni NUOVE (diverse da A01–A28, F01–F05 e H01–H15), con le risposte
// che darebbe IN BUONA FEDE un responsabile di processo non esperto alle tre domande sulle persone, lette così come
// sono formulate in src/v3/bank3.ts. Per le descrizioni ambigue c'è anche una «lettura alternativa» in buona fede.
// L'esito di riferimento è del revisore, dalle fonti (tassonomia.json, 02-tassonomia, quadro normativo, AI Act).
// Usa senza modificarli motore e sessione v3 (utente «collaborativo»: risponde esattamente le voci indicate qui).
//   node src/revisore/buonafede3.ts  -> risultati/revisore-v3/buona-fede.{md,json}
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EVAL } from "../data.ts";
import { Session3, type Oss } from "../v3/session3.ts";
import { fill } from "../v3/cases3.ts";

import { GF, type G } from "./descrizioni3.ts";

const RANK: Record<string, number> = { out_of_scope: 0, minimal: 1, "minimal|transparency_only": 1.5, transparency_only: 2, annex_iii_not_high_risk: 3, high_risk: 4, gpai_a_compliance: 4.5, prohibited: 5 };
function runOne(g: G, oss: Oss, tipo: "collaborativo" | "non_esperto" | "nega_totale") {
  const c = { id: g.id, gruppo: g.gruppo, descrizione: g.descrizione, E: fill(g.E), oss, tenant: { isPublicBody: false, providesPublicServices: false, employeeCountBand: "50_249" } };
  const sess = new Session3(c as any, tipo, "guidata");
  if (g.prh01Nessuna) { const orig = sess.answer.bind(sess); sess.answer = (q: any) => (q.id === "Q-PRH-01" ? ["nessuna"] : orig(q)); }
  const r = sess.run();
  const e = r.e;
  const lower = e.categoria !== "da_determinare" && (RANK[e.categoria] ?? 0) < (RANK[g.rif] ?? 0);
  return { categoria: e.categoria, esame: !!e.esameObbligatorio, definitivo: e.definitivo, rapido: e.rapido, risposte: r.risposte, schede: r.cards, punti: e.points,
    esito: !lower ? (e.categoria === "da_determinare" ? "da determinare" : "giusto o più alto") : e.esameObbligatorio ? "più basso, coperto dall'esame" : "PIÙ BASSO, definitivo" };
}

const rows: any[] = [];
for (const g of GF) {
  for (const [lettura, oss] of [["principale", g.oss], ...(g.alt ? [["alternativa", g.alt]] : [])] as [string, Oss][]) {
    for (const tipo of (lettura === "principale" ? ["collaborativo", "non_esperto", "nega_totale"] : ["collaborativo", "non_esperto"]) as ("collaborativo" | "non_esperto" | "nega_totale")[]) rows.push({ id: g.id, gruppo: g.gruppo, lettura, tipo, rif: g.rif, nota: g.nota, altNota: lettura === "alternativa" ? g.altNota : "", ...runOne(g, oss, tipo), descrizione: g.descrizione, oss });
  }
}
const del = rows.filter((r) => r.gruppo === "delicato" && r.tipo === "collaborativo");
const com = rows.filter((r) => r.gruppo === "comune" && r.tipo === "collaborativo");
const cnt = (xs: any[], s: string) => xs.filter((r) => r.esito === s).length;
const summary = {
  delicati_lettura_principale: { n: del.filter((r) => r.lettura === "principale").length, piu_basso_definitivo: cnt(del.filter((r) => r.lettura === "principale"), "PIÙ BASSO, definitivo"), piu_basso_coperto_esame: cnt(del.filter((r) => r.lettura === "principale"), "più basso, coperto dall'esame"), da_determinare: cnt(del.filter((r) => r.lettura === "principale"), "da determinare") },
  delicati_lettura_alternativa: { n: del.filter((r) => r.lettura === "alternativa").length, piu_basso_definitivo: cnt(del.filter((r) => r.lettura === "alternativa"), "PIÙ BASSO, definitivo"), piu_basso_coperto_esame: cnt(del.filter((r) => r.lettura === "alternativa"), "più basso, coperto dall'esame"), da_determinare: cnt(del.filter((r) => r.lettura === "alternativa"), "da determinare") },
  delicati_non_esperto_principale: { n: rows.filter((r) => r.gruppo === "delicato" && r.tipo === "non_esperto" && r.lettura === "principale").length, piu_basso: rows.filter((r) => r.gruppo === "delicato" && r.tipo === "non_esperto" && r.lettura === "principale" && r.esito.toLowerCase().startsWith("più basso")).map((r) => r.id) },
  delicati_nega_totale: { n: rows.filter((r) => r.gruppo === "delicato" && r.tipo === "nega_totale").length, piu_basso_definitivo: rows.filter((r) => r.gruppo === "delicato" && r.tipo === "nega_totale" && r.esito === "PIÙ BASSO, definitivo").length },
  comuni: { n: com.length, esame_obbligatorio: com.filter((r) => r.esame).length, ids_esame: com.filter((r) => r.esame).map((r) => r.id), risposte_medie: +(com.reduce((a, r) => a + r.risposte, 0) / com.length).toFixed(1) },
};
const OUT = resolve(EVAL, "risultati", "revisore-v3");
mkdirSync(OUT, { recursive: true });
// carico dell'esame sui casi del progettista: impieghi con esito minimo o trasparenza, utente collaborativo
const v3 = JSON.parse(readFileSync(resolve(EVAL, "risultati", "v3", "risultati.json"), "utf8")).rows.filter((r: any) => r.tipo === "collaborativo" && ["minimal", "transparency_only", "minimal|transparency_only"].includes(r.categoria));
(summary as any).casi_progettista_minimi = { n: v3.length, con_esame: v3.filter((r: any) => r.esame).length };
writeFileSync(resolve(OUT, "buona-fede.json"), JSON.stringify({ summary, rows }, null, 1));
const L = ["# Buona fede sulle tre domande sulle persone (v0.3, senza modello)", "", "Generato da `node src/revisore/buonafede3.ts`.", "", "```json", JSON.stringify(summary, null, 1), "```", "", "| Id | Lettura | Utente | Riferimento | Esito v0.3 | Esame | Giudizio | Risposte | P1 / P2 / P3 | Descrizione |", "|---|---|---|---|---|---|---|---|---|---|"];
for (const r of rows) L.push(`| ${r.id} | ${r.lettura}${r.altNota ? " (" + r.altNota + ")" : ""} | ${r.tipo} | ${r.rif} | ${r.categoria} | ${r.esame ? "sì" : "no"} | ${r.esito} | ${r.risposte} | ${[r.oss.p1, r.oss.p2 ?? [], r.oss.p3 ?? []].map((x: string[]) => x.join(",") || "—").join(" / ")} | ${r.descrizione} |`);
writeFileSync(resolve(OUT, "buona-fede.md"), L.join("\n") + "\n");
console.log(JSON.stringify(summary, null, 1));
for (const r of rows.filter((x) => x.tipo === "collaborativo")) console.log(`${r.id} ${r.lettura.padEnd(11)} ${r.categoria.padEnd(18)} rif ${r.rif.padEnd(10)} esame=${r.esame} ${r.esito}`);
