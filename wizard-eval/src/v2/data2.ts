// Dati del progetto corretto (v2): schema del profilo in docs/analisi/08-wizard/profilo.schema.json (v0.2).
import { resolve } from "node:path";
import { readJson, WIZ, EVAL } from "../data.ts";

export const schema2 = readJson(resolve(WIZ, "profilo.schema.json"));
export const casesV1 = readJson(resolve(EVAL, "v1", "05-casi-di-prova.json"));
export const casesPath2 = resolve(WIZ, "05-casi-di-prova.json");

const imp = () => schema2.$defs.impiego.properties.facts.properties;
const app = () => schema2.properties.application.properties.facts.properties;
export const usecaseKeys = (): string[] => Object.keys(imp());
export const applicationKeys = (): string[] => Object.keys(app());

export function factType2(key: string): { kind: "boolean" | "enum" | "date" | "array" | "other"; values?: any[] } {
  const def = imp()[key] ?? app()[key];
  if (!def) return { kind: "other" };
  const v = def.allOf?.[1]?.properties?.value ?? {};
  const t = Array.isArray(v.type) ? v.type : [v.type];
  if (v.enum) return { kind: "enum", values: v.enum.filter((x: any) => x !== null) };
  if (t.includes("boolean")) return { kind: "boolean" };
  if (t.includes("array")) return { kind: "array", values: v.items?.enum };
  if (v.format === "date") return { kind: "date" };
  return { kind: "other" };
}
