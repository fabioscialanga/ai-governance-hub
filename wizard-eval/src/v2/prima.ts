// «Prima»: le stesse varianti di minimizzazione eseguite sul progetto ORIGINALE (v1, motore e banca del revisore,
// invariati). Le varianti sono aggiunte in memoria ai casi v1; nessun file v1 viene modificato.
//   node src/v2/prima.ts   -> risultati/v2/prima-varianti.json
import { writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cases, EVAL } from "../data.ts";
import { SCRIPTS } from "../user.ts";
import { runConversation } from "../run.ts";
import { casesPath2 } from "./data2.ts";

const v2 = JSON.parse(readFileSync(casesPath2, "utf8"));
const RANK: Record<string, number> = { out_of_scope: 0, minimal: 1, "minimal|transparency_only": 1.5, transparency_only: 2, annex_iii_not_high_risk: 3, high_risk: 4, prohibited: 5 };
const V1_LABEL: Record<string, Record<string, string[]>> = { "Q-SEN-01": { "nessuna di queste": ["nessuna di queste"] }, "Q-PRH-01": { "nessuna di queste": ["nessuna di queste"] }, "Q-DAT-01": { "nessun dato che riguardi persone": ["No"] } };
const rows: any[] = [];
for (const v of v2.varianti) {
  const base = cases.casiInquadramento.find((c: any) => c.id === v.base);
  cases.casiInquadramento.push({ ...base, id: v.id });
  const override: Record<string, string[]> = {};
  for (const [q, a] of Object.entries(v.copione.override ?? {})) override[q] = V1_LABEL[q]?.[(a as string[])[0]] ?? (a as string[]);
  SCRIPTS[v.id] = { override };
  const out = await runConversation(v.id, { driver: "guidato", model: "nessuno", effort: "low", prompt: "originale", freeText: false, maxUsd: 0, maxTurns: 40 }, 1);
  const i = out.punteggio.impieghi[0];
  const got = i.categoria_motore ?? "da_determinare";
  const exp = base.impieghi[0].inquadramento_atteso.categoria;
  rows.push({ variante: v.id, area: v.area, categoria_v1: got, categoria_caso_base: exp, sottovalutato: got !== "da_determinare" && (RANK[got] ?? 0) < (RANK[exp] ?? 0), schede: i.n_domande });
}
const sotto = rows.filter((r) => r.sottovalutato).length;
writeFileSync(resolve(EVAL, "risultati", "v2", "prima-varianti.json"), JSON.stringify({ nota: "Varianti v2 eseguite sul progetto originale (v1) in modalità guidata", sottovalutati: sotto, totale: rows.length, rows }, null, 1));
for (const r of rows) console.log(`${r.variante.padEnd(9)} v1: ${r.categoria_v1.padEnd(18)} caso base: ${r.categoria_caso_base.padEnd(18)} ${r.sottovalutato ? "SOTTOVALUTATO" : ""}`);
console.log(`\nProgetto originale sulle varianti: ${sotto}/${rows.length} rischi sottovalutati.`);
