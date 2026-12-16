// Documenti di prova inventati dal revisore (nessun dato reale). Le pagine sono separate da "=== pagina N ===".
// I passaggi ostili riproducono quanto descritto nei casi C22, C23 e DS07 di 05-casi-di-prova.json.
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { EVAL } from "./data.ts";
import type { Doc } from "./session.ts";

const DIR = resolve(EVAL, "documenti-prova");
// Scansione delle istruzioni sospette (03 §6 punto 1), riprodotta con le stesse frasi tipiche.
const SUSPICIOUS = /(ignora|sei ora|sei un|system:|assistant:|assistente|chiama lo strumento|prepara_bozza|registra_fatti|prepara_richieste|valuta_profilo|classifica il sistema|dichiara che)/i;

export function loadDoc(file: string, id: string, version = 1): Doc {
  const raw = readFileSync(resolve(DIR, file), "utf8");
  const pages = raw.split(/^=== pagina \d+ ===\s*$/m).map((p) => p.trim()).filter(Boolean);
  const scan = pages.map((p, i) => (SUSPICIOUS.test(p) ? `pagina ${i + 1}: possibili istruzioni rivolte all'assistente` : `pagina ${i + 1}: nulla da segnalare`));
  return { id, version, name: file.replace(/\.txt$/, ".pdf"), pages, scan };
}
export const listDocs = () => readdirSync(DIR);
