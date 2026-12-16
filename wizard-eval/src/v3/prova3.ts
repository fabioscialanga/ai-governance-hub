// Prova rapida: node src/v3/prova3.ts [tipo]
import { buildCases3 } from "./cases3.ts";
import { Session3, type Tipo } from "./session3.ts";
const tipo = (process.argv[2] ?? "collaborativo") as Tipo;
for (const c of buildCases3()) {
  const r = new Session3(c, tipo).run();
  console.log(`${c.id.padEnd(7)} ${c.gruppo.padEnd(17)} ${r.e.categoria.padEnd(26)} rif ${c.rif.categoria.padEnd(26)} esame=${r.e.esameObbligatorio ? "S" : "-"} def=${r.e.definitivo ? "S" : "-"} rapido=${r.e.rapido}/${c.rif.rapido} risp=${r.risposte} [${r.cards.join(" ")}]`);
}
