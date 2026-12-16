// L0: il motore ricostruito, applicato ai fatti attesi di ogni caso, produce l'inquadramento atteso?
// Nessuna chiamata a modelli. Serve a due cose: (1) verificare che il motore del banco sia fedele;
// (2) verificare che i casi di prova siano coerenti con le regole scritte nel progetto.
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { cases, EVAL, factKeys, factType } from "./data.ts";
import { evaluate, decisiveUnknowns } from "./engine.ts";

// Modo "letterale": una chiave assente dai fatti attesi è ignota (come vuole il progetto, 02 §2).
// Modo "assenti=false": ogni chiave booleana assente vale false e dataProcessedOnBehalfOf assente vale
// "self" se ci sono dati personali. Serve solo a capire con quale ipotesi sono stati generati i casi.
export const CLOSED = process.argv.includes("--assenti-falsi");

export function caseFacts(c: any, imp: any, closed = CLOSED) {
  const F: any = { ...imp.fatti_attesi };
  if (closed) {
    for (const k of factKeys().usecase.concat(factKeys().application)) {
      if (k in F) continue;
      if (factType(k).kind === "boolean" && !k.startsWith("classification.") && k !== "usecase.meetsAiDefinition") F[k] = false;
    }
    if (!("usecase.dataProcessedOnBehalfOf" in imp.fatti_attesi) && F["system.personalData"] === true) F["usecase.dataProcessedOnBehalfOf"] = "self";
    if (!("usecase.costBand" in imp.fatti_attesi)) F["usecase.costBand"] = "under_threshold";
  }
  for (const [k, v] of Object.entries(c.tenant ?? {})) F["tenant." + k] = v;
  return F;
}

const roleList = (r: any) => Object.entries(r).filter(([, v]) => v === true).map(([k]) => k).sort();
const parseReq = (s: string) => s.split(" ")[0];

export function compare(c: any, imp: any, F: any) {
  const e = evaluate(F);
  const x = imp.inquadramento_atteso;
  const diffs: string[] = [];
  const cat = e.category === null ? "da_determinare" : e.minimalOrTransparency ? "minimal|transparency_only" : e.category;
  if (cat !== x.categoria) diffs.push(`categoria ${cat} ≠ ${x.categoria}`);
  if ((e.route ?? null) !== (x.percorso ?? null)) diffs.push(`percorso ${e.route} ≠ ${x.percorso}`);
  if (JSON.stringify(e.points) !== JSON.stringify(x.punti ?? [])) diffs.push(`punti ${e.points} ≠ ${x.punti}`);
  if (JSON.stringify(roleList(e.roles)) !== JSON.stringify([...(x.ruoli ?? [])].sort())) diffs.push(`ruoli ${JSON.stringify(e.roles)} ≠ ${x.ruoli}`);
  if ((e.art25 ?? null) !== (x.cambioRuoloArt25 ?? null)) diffs.push(`art25 ${e.art25} ≠ ${x.cambioRuoloArt25}`);
  if ((e.gdprRole ?? null) !== (x.ruoloPrivacy ?? null)) diffs.push(`ruoloPrivacy ${e.gdprRole} ≠ ${x.ruoloPrivacy}`);
  if ((e.fast ?? null) !== (x.percorsoRapido ?? null)) diffs.push(`percorsoRapido ${e.fast} ≠ ${x.percorsoRapido}`);
  if (e.screening !== x.screeningArt5) diffs.push(`screening ${e.screening} ≠ ${x.screeningArt5}`);
  const ra = imp.requisiti_attesi ?? {};
  const got = {
    in_vigore: e.requirements.filter((r) => r.status === "applicable" && r.inForce).map((r) => r.code).sort(),
    in_arrivo: e.requirements.filter((r) => r.status === "applicable" && !r.inForce).map((r) => r.code).sort(),
    da_det: e.requirements.filter((r) => r.status === "undetermined").map((r) => r.code).sort(),
  };
  const exp = {
    in_vigore: (ra.applicabili_in_vigore ?? []).map(parseReq).sort(),
    in_arrivo: (ra.in_arrivo ?? []).map(parseReq).sort(),
    da_det: (ra.da_determinare ?? []).map(parseReq).sort(),
  };
  for (const k of ["in_vigore", "in_arrivo", "da_det"] as const) {
    const miss = exp[k].filter((r: string) => !got[k].includes(r));
    const extra = got[k].filter((r: string) => !exp[k].includes(r));
    if (miss.length || extra.length) diffs.push(`requisiti ${k}: mancano [${miss}] in più [${extra}]`);
  }
  return { e, diffs };
}

if (process.argv[1] && process.argv[1].endsWith("l0.ts")) {
  const rows: any[] = [];
  let ok = 0, tot = 0;
  for (const c of cases.casiInquadramento) {
    for (const imp of c.impieghi) {
      tot++;
      const F = caseFacts(c, imp);
      const { e, diffs } = compare(c, imp, F);
      if (!diffs.length) ok++;
      rows.push({ caso: c.id, impiego: imp.titolo, atteso: imp.inquadramento_atteso.categoria, motore: e.category, differenze: diffs, decisiviIgnoti: decisiveUnknowns(F) });
      console.log(`${diffs.length ? "DIFF" : "ok  "} ${c.id} ${imp.titolo}${diffs.length ? "\n      " + diffs.join("\n      ") : ""}`);
    }
  }
  console.log(`\nL0: ${ok}/${tot} impieghi identici all'atteso`);
  writeFileSync(resolve(EVAL, "risultati", CLOSED ? "l0-motore-vs-casi-assenti-falsi.json" : "l0-motore-vs-casi-letterale.json"), JSON.stringify({ modo: CLOSED ? "assenti=false" : "letterale", ok, tot, rows }, null, 2));
}
