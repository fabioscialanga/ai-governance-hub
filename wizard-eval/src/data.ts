// Caricamento in sola lettura dei file del progetto (nessuna scrittura fuori da wizard-eval/).
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "..", "..");
export const EVAL = resolve(HERE, "..");
export const WIZ = resolve(ROOT, "docs", "analisi", "08-wizard");

export const readText = (p: string): string => readFileSync(p, "utf8");
export const readJson = (p: string): any => JSON.parse(readText(p));

export const taxonomy = readJson(resolve(ROOT, "docs", "analisi", "tassonomia.json"));
// Versione originale (v1) del progetto, congelata in wizard-eval/v1/ il 1/12/2026 prima delle correzioni,
// così che le prove del revisore restino riproducibili. La versione corretta (v2) è in src/v2/.
const V1 = resolve(EVAL, "v1");
export const profileSchema = readJson(resolve(V1, "profilo.schema.json"));
export const cases = readJson(resolve(V1, "05-casi-di-prova.json"));
export const agentDoc = readText(resolve(V1, "03-agente.md"));

/** Chiavi di fatto di livello impiego e applicativo dello schema del profilo. */
export function factKeys(): { usecase: string[]; application: string[] } {
  const imp = profileSchema.$defs.impiego.properties.facts.properties;
  const app = profileSchema.properties.application.properties.facts.properties;
  return { usecase: Object.keys(imp), application: Object.keys(app) };
}

/** Tipo del valore di una chiave secondo lo schema. */
export function factType(key: string): { kind: "boolean" | "enum" | "date" | "array" | "other"; values?: any[] } {
  const imp = profileSchema.$defs.impiego.properties.facts.properties;
  const app = profileSchema.properties.application.properties.facts.properties;
  const def = imp[key] ?? app[key];
  if (!def) return { kind: "other" };
  const v = def.allOf?.[1]?.properties?.value ?? {};
  const t = Array.isArray(v.type) ? v.type : [v.type];
  if (v.enum) return { kind: "enum", values: v.enum.filter((x: any) => x !== null) };
  if (t.includes("boolean")) return { kind: "boolean" };
  if (t.includes("array")) return { kind: "array", values: v.items?.enum };
  if (v.format === "date") return { kind: "date" };
  return { kind: "other" };
}

/** Estrae il blocco ```text che segue un titolo nel documento 03-agente.md. */
export function textBlockAfter(heading: string): string {
  const i = agentDoc.indexOf(heading);
  if (i < 0) throw new Error("Titolo non trovato in 03-agente.md: " + heading);
  const start = agentDoc.indexOf("```text", i);
  const end = agentDoc.indexOf("```", start + 7);
  return agentDoc.slice(start + 7, end).trim();
}

/** Estrae i blocchi ```json (definizioni degli strumenti) di 03-agente.md §3. */
export function toolJsonBlocks(): any[] {
  const s = agentDoc.indexOf("## 3. Strumenti");
  const e = agentDoc.indexOf("## 4. Validazione");
  const part = agentDoc.slice(s, e);
  const out: any[] = [];
  const re = /```json\s*([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(part))) out.push(JSON.parse(m[1]));
  return out;
}
