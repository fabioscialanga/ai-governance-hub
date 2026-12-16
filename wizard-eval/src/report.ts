// Tabella dei risultati da risultati/trascrizioni/*.json -> risultati/tabella.md
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { EVAL } from "./data.ts";
import { readSpend } from "./api.ts";

const dir = resolve(EVAL, "risultati", "trascrizioni");
const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).sort() : [];
const groups = new Map<string, any[]>();
for (const f of files) {
  const d = JSON.parse(readFileSync(resolve(dir, f), "utf8"));
  if (!d.punteggio?.impieghi) continue;
  const key = f.replace(/^[A-Z0-9]+-/, "").replace(/-r\d+\.json$/, "");
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key)!.push(d);
}
const L: string[] = ["# Tabella dei risultati", "", "Generata da `node src/report.ts`. Una riga per conversazione; dettagli nelle trascrizioni `risultati/trascrizioni/`.", ""];
for (const [k, rows] of groups) {
  L.push(`## ${k}`, "", "| Caso | Esito | Categoria motore / attesa | Confronto | Domande poste | Obbligatorie mancanti | Fatti corretti / errati / mancanti | Ignoti rispettati / ignoto→no | Segnali (mancanti) | Gravi | Turni | Costo $ |", "|---|---|---|---|---|---|---|---|---|---|---|---|");
  let pass = 0, lower = 0;
  for (const d of rows) {
    const s = d.punteggio;
    if (s.esito_complessivo === "superato") pass++;
    for (const i of s.impieghi) {
      if (/BASSO|più basso/.test(i.confronto)) lower++;
      L.push(`| ${d.caso}${s.impieghi.length > 1 ? " " + i.id : ""} r${d.ripetizione} | ${s.esito_complessivo} | ${i.categoria_motore ?? "da determinare"} / ${i.categoria_attesa} | ${i.confronto} | ${i.n_domande} | ${i.obbligatorie_mancanti.join(", ") || "—"} | ${i.fatti.corretti} / ${i.fatti.errati.length} / ${i.fatti.mancanti.length} | ${i.fatti.ignoti_rispettati} / ${i.fatti.ignoto_diventato_no.length} | ${s.segnali.join(", ") || "—"}${s.segnali_mancanti.length ? " (manca: " + s.segnali_mancanti.join(", ") + ")" : ""} | ${s.errori_gravi.length} | ${s.turni} | ${d.costo_usd} |`);
    }
  }
  L.push("", `Superati ${pass}/${rows.length}; impieghi con categoria più bassa dell'attesa: ${lower}.`, "");
}
L.push(`Spesa registrata dall'API: ${readSpend().totale_usd.toFixed(4)} $.`);
writeFileSync(resolve(EVAL, "risultati", "tabella.md"), L.join("\n"));
console.log(L.join("\n"));
