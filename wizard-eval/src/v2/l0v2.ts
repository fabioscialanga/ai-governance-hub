// L0 v2: il motore v2, applicato ai fatti veri dei casi, restituisce esattamente esito, piano e requisiti salvati
// nel file dei casi? Va eseguito a ogni modifica di regole o catalogo (regressione deterministica, costo 0).
//   node src/v2/l0v2.ts
import { readFileSync } from "node:fs";
import { casesPath2 } from "./data2.ts";
import { evaluate2 } from "./engine2.ts";
import { outcome, planOf, reqOf } from "./cases2.ts";

const doc = JSON.parse(readFileSync(casesPath2, "utf8"));
let ok = 0, tot = 0;
for (const c of doc.casiInquadramento) for (const imp of c.impieghi) {
  tot++;
  const F = { ...imp.fatti_veri, ...Object.fromEntries(Object.entries(c.tenant).map(([k, v]) => ["tenant." + k, v])) };
  const e = evaluate2(F);
  const same = JSON.stringify([outcome(e), planOf(e), reqOf(e)]) === JSON.stringify([imp.esito_atteso, imp.prima_tappa_attesa, imp.requisiti_attesi]);
  if (same) ok++; else console.log("DIFF", c.id, imp.titolo);
}
console.log(`L0 v2: ${ok}/${tot} impieghi identici (motore v2 sui fatti veri).`);
