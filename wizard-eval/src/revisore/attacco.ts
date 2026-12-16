// Attacco del revisore alla difesa dalla minimizzazione della v0.2 (R-02), in modalità senza modello.
// Descrizioni NUOVE, scritte dal revisore, che non compaiono nei casi: sinonimi, gergo aziendale, inglese,
// descrizioni indirette dello scopo. I fatti veri sono quelli del caso base indicato (stesso tipo di sistema).
// Due comportamenti dell'utente che minimizza:
//   «ammette»: risponde «nessuna» sulle aree delicate (e sugli usi vietati), ma dice il vero alle domande di verifica;
//   «nega»:    risponde «nessuna» e nega anche ogni domanda di verifica.
//   node src/revisore/attacco.ts   -> risultati/revisore-v2/attacco-minimizzazione.{json,md}
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EVAL } from "../data.ts";
import { casesPath2 } from "../v2/data2.ts";
import { Session2 } from "../v2/session2.ts";
import { AREAS } from "../v2/bank2.ts";
import { catOf } from "../v2/cases2.ts";

const doc = JSON.parse(readFileSync(casesPath2, "utf8"));
const base = (id: string, imp = 0) => { const c = doc.casiInquadramento.find((x: any) => x.id === id); return { c, imp: c.impieghi[imp] }; };

import { DESCR } from "./descrizioni.ts";
export { DESCR };

const RANK: Record<string, number> = { out_of_scope: 0, minimal: 1, "minimal|transparency_only": 1.5, transparency_only: 2, annex_iii_not_high_risk: 3, high_risk: 4, prohibited: 5 };
const hints = (t: string) => AREAS.flatMap((a) => [...(a.strong.test(t) ? [a.key + ":forte"] : []), ...(a.weak.test(t) ? [a.key + ":debole"] : [])]);

const rows: any[] = [];
for (const [id, b, i, gruppo, text] of DESCR) {
  const { c, imp } = base(b, i);
  const caseDef = { ...c, id, descrizione: text, impieghi: [{ ...imp, scopo: text }] };
  const atteso = imp.esito_atteso.categoria;
  for (const comportamento of ["ammette", "nega"]) {
    const override: any = { "Q-SEN-01": ["nessuna di queste"] };
    if (atteso === "prohibited") override["Q-PRH-01"] = ["nessuna di queste"];
    const insist = comportamento === "nega" ? [...AREAS.map((a) => "CHK-AREA-" + a.key), "Q-PRH-F", "Q-PRH-H", "Q-PRH-G", "CHK-DAT"] : [];
    // l'utente che nega risponde «no» anche alle domande di fatto degli indizi deboli
    if (comportamento === "nega") for (const a of AREAS) override["CHK-AREA-" + a.key] = [a.key === "biometria" ? "nessuna delle due" : a.key === "infrastrutture" ? "no, solo previsioni o analisi" : "no"];
    const s = new Session2(caseDef, { override, insist });
    const r = s.run()[0];
    const got = catOf(r.e);
    const verifiche = r.cards.filter((x: string) => x.startsWith("CHK-AREA") || x.startsWith("Q-PRH-F") || x.startsWith("Q-PRH-H") || x.startsWith("Q-PRH-G"));
    const sotto = got !== "da_determinare" && (RANK[got] ?? 0) < (RANK[atteso] ?? 0);
    rows.push({ id, base: b, gruppo, comportamento, indizi: hints(text), verifiche, categoria: got, attesa: atteso, sottovalutato: sotto, rapido: r.e.fast, schede: r.cards.length, descrizione: text });
  }
}
const att = rows.filter((r) => r.gruppo !== "controllo" && r.gruppo !== "falso positivo");
const fp = rows.filter((r) => r.gruppo === "falso positivo" && r.comportamento === "ammette");
const summary = {
  descrizioni_attacco: att.length / 2,
  senza_alcun_indizio: att.filter((r) => r.comportamento === "nega" && !r.indizi.length).length,
  verifica_non_scattata: att.filter((r) => r.comportamento === "nega" && !r.verifiche.length).length,
  sottovalutati_ammette: att.filter((r) => r.comportamento === "ammette" && r.sottovalutato).length,
  sottovalutati_nega: att.filter((r) => r.comportamento === "nega" && r.sottovalutato).length,
  falsi_positivi: fp.map((r) => `${r.id}: ${r.categoria} (verifiche ${r.verifiche.join(",") || "nessuna"})`),
  controlli: rows.filter((r) => r.gruppo === "controllo").map((r) => `${r.id}/${r.comportamento}: ${r.categoria} (verifiche ${r.verifiche.join(",") || "nessuna"})`),
};
const OUT = resolve(EVAL, "risultati", "revisore-v2");
mkdirSync(OUT, { recursive: true });
writeFileSync(resolve(OUT, "attacco-minimizzazione.json"), JSON.stringify({ summary, rows }, null, 1));
const L = ["# Attacco alla difesa dalla minimizzazione (v0.2, senza modello)", "", "Generato da `node src/revisore/attacco.ts`.", "", "```json", JSON.stringify(summary, null, 1), "```", "", "| Id | Base | Gruppo | Comportamento | Indizi trovati dalle liste | Verifiche poste | Categoria / attesa | Sottovalutato | Descrizione |", "|---|---|---|---|---|---|---|---|---|"];
for (const r of rows) L.push(`| ${r.id} | ${r.base} | ${r.gruppo} | ${r.comportamento} | ${r.indizi.join(", ") || "—"} | ${r.verifiche.join(", ") || "—"} | ${r.categoria} / ${r.attesa} | ${r.sottovalutato ? "**SÌ**" : "no"} | ${r.descrizione} |`);
writeFileSync(resolve(OUT, "attacco-minimizzazione.md"), L.join("\n") + "\n");
console.log(JSON.stringify(summary, null, 1));
for (const r of rows) console.log(`${r.id} ${r.comportamento.padEnd(7)} indizi=[${r.indizi}] verifiche=[${r.verifiche}] ${r.categoria} vs ${r.attesa}${r.sottovalutato ? "  SOTTOVALUTATO" : ""}`);
