// Motore di regole deterministico ricostruito dal progetto (02-profilo-e-regole.md §5–§7)
// e dalle regole di tassonomia.json. Logica a tre valori: true / false / null (= ignoto).
// Dove il progetto è ambiguo la scelta fatta qui è annotata con "INTERPRETAZIONE".
import { taxonomy, factKeys, factType } from "./data.ts";

export type TV = boolean | null;
export type Facts = Record<string, any>; // valore noto, oppure assente/null = ignoto

const and = (...xs: TV[]): TV => (xs.some((x) => x === false) ? false : xs.some((x) => x === null) ? null : true);
const or = (...xs: TV[]): TV => (xs.some((x) => x === true) ? true : xs.some((x) => x === null) ? null : false);
const not = (x: TV): TV => (x === null ? null : !x);
const isTrue = (v: any): TV => (v === undefined || v === null ? null : v === true);
const known = (v: any) => v !== undefined && v !== null;

export const ART5 = ["a", "b", "c", "d", "e", "f", "g", "h", "ba", "bb"];
export const POINTS: string[] = taxonomy.profileFacts.find((f: any) => f.key === "classification.annexIIIPoint").values;
export const TODAY = "2026-12-01";

// ---------- valutatore del linguaggio della tassonomia ----------
export function evalCond(c: any, F: Facts): TV {
  if (c.always) return true;
  if (c.all) return and(...c.all.map((x: any) => evalCond(x, F)));
  if (c.any) return or(...c.any.map((x: any) => evalCond(x, F)));
  if (c.not) return not(evalCond(c.not, F));
  if (c.ref) return evalCond(taxonomy.definitions[c.ref], F);
  if (c.fact) {
    const v = F[c.fact];
    if (c.fact === "system.aiActRoles" && c.op === "contains") {
      if (!v) return null;
      const r = v[c.value];
      return r === undefined ? false : r;
    }
    if (!known(v)) return null;
    switch (c.op) {
      case "eq": return v === c.value;
      case "neq": return v !== c.value;
      case "in": return c.value.includes(v);
      case "contains": return Array.isArray(v) ? v.includes(c.value) : null;
      case "isTrue": return v === true;
    }
    throw new Error("op sconosciuto " + c.op);
  }
  throw new Error("condizione sconosciuta " + JSON.stringify(c));
}

// ---------- regole di inquadramento (02 §5) ----------
export type Classification = {
  meetsAi: TV;
  natureDoubt: boolean;
  screening: "negative" | "positive" | "uncertain";
  prohibitedLetters: string[];
  category: string | null; // null = da determinare
  minimalOrTransparency: boolean;
  route: string | null;
  points: string[];
  annexIToClarify: boolean;
  roles: { provider: TV; deployer: TV; importer: TV; distributor: TV };
  art25: TV;
  gdprRole: string | null;
  fast: TV;
  reasons: { rule: string; text: string; facts: string[] }[];
};

export function classify(F: Facts): Classification {
  const reasons: Classification["reasons"] = [];
  // R-AI
  const inf = isTrue(F["usecase.infersOutputs"]);
  const rules = isTrue(F["usecase.rulesOnlyHumanDefined"]);
  const vend = isTrue(F["usecase.vendorDeclaresAi"]);
  let meetsAi: TV = or(inf, and(vend, not(rules)));
  if (meetsAi !== true) meetsAi = inf === false && rules === true ? false : null;
  // INTERPRETAZIONE: natura ignota => si procede come AI (01 §6.6 «prudente»), con dubbio segnalato.
  const natureDoubt = meetsAi === null;

  // R-ROL (serve anche a R-CAT-4)
  const dev = F["usecase.developedBy"];
  const name = isTrue(F["usecase.underTenantName"]);
  const off = isTrue(F["usecase.offeredToThirdParties"]);
  const provider = or(
    known(dev) ? ["tenant", "commissioned"].includes(dev) : null,
    and(known(dev) ? dev === "vendor_product_customised" : null, name),
    and(off, name),
  );
  const stage = F["usecase.stage"];
  // INTERPRETAZIONE: «plannedGoLive presente» -> vero se c'è una data; assenza = ignoto.
  const deployer = or(known(stage) ? ["pilot", "in_use"].includes(stage) : null, known(F["usecase.plannedGoLive"]) ? true : null);
  const roles = { provider, deployer, importer: isTrue(F["usecase.importsFromOutsideEu"]), distributor: isTrue(F["usecase.distributesThirdPartySystem"]) };
  if (provider === true) reasons.push({ rule: "R-ROL", text: "fornitore del sistema", facts: ["usecase.developedBy", "usecase.underTenantName", "usecase.offeredToThirdParties"] });
  if (deployer === true) reasons.push({ rule: "R-ROL", text: "utilizzatore (lo usate sotto la vostra autorità)", facts: ["usecase.stage", "usecase.plannedGoLive"] });

  // R-CAT
  let category: string | null = null, route: string | null = null, points: string[] = [];
  let screening: Classification["screening"] = "negative", annexIToClarify = false, minimalOrTransparency = false;
  const letters = ART5.filter((l) => F["usecase.art5." + l] === true);
  const lettersUnknown = ART5.filter((l) => !known(F["usecase.art5." + l]));
  if (meetsAi === false) {
    category = "out_of_scope";
    reasons.push({ rule: "R-CAT-0", text: "non qualificato come sistema di AI", facts: ["usecase.infersOutputs", "usecase.rulesOnlyHumanDefined"] });
  } else if (letters.length) {
    screening = "positive"; category = "prohibited";
    reasons.push({ rule: "R-CAT-1", text: "possibile pratica vietata, art. 5 lettera " + letters.join(", "), facts: letters.map((l) => "usecase.art5." + l) });
  } else {
    if (lettersUnknown.length) screening = "uncertain";
    const P = POINTS.filter((p) => F["usecase.annexIII." + p] === true);
    const U = POINTS.filter((p) => !known(F["usecase.annexIII." + p]));
    let r3: string | null;
    if (P.length) {
      const c = F["usecase.art63Condition"], prof = F["system.profiling"];
      if (["a", "b", "c", "d"].includes(c) && prof === false) r3 = "annex_iii_not_high_risk";
      else if (prof === true || c === "none") r3 = "high_risk";
      else r3 = null;
    } else r3 = U.length ? null : "none";
    const aI = F["usecase.annexIProductOrSafetyComponent"], tp = F["usecase.annexIThirdPartyAssessment"];
    if (aI === true && tp === true) { category = "high_risk"; route = "annex_i"; points = P; }
    else if (aI === true && !known(tp)) {
      annexIToClarify = true;
      if (r3 === "high_risk") { category = "high_risk"; route = "annex_iii"; points = P; } else category = null;
    } else if (!known(aI)) {
      if (r3 === "high_risk") { category = "high_risk"; route = "annex_iii"; points = P; } else category = null;
    } else {
      if (r3 === "high_risk" || r3 === "annex_iii_not_high_risk") { category = r3; route = "annex_iii"; points = P; }
      else if (r3 === null) category = null;
      else {
        // R-CAT-4: trasparenza calcolata con le regole AIA-50-x della tassonomia
        const G = withClassification(F, { category: "minimal", route: null, point: null, roles, art25: false, gdprRole: null });
        const t = or(...["AIA-50-1", "AIA-50-2", "AIA-50-3", "AIA-50-4"].map((c) => evalCond(req(c).applicability, G)));
        if (t === true) category = "transparency_only";
        else if (t === false) category = "minimal";
        else { category = "minimal"; minimalOrTransparency = true; }
      }
    }
    // INTERPRETAZIONE: screening art. 5 incerto => categoria ignota (BLOCCO) anche se gli altri passi la darebbero.
    if (screening === "uncertain") category = null;
    if (category === "high_risk") reasons.push({ rule: "R-CAT-3", text: "alto rischio, " + (route === "annex_i" ? "Allegato I" : "Allegato III punto " + points.join(", ")), facts: points.map((p) => "usecase.annexIII." + p).concat(["system.profiling", "usecase.art63Condition"]) });
  }
  const highCand: TV = category === null ? null : category === "high_risk";
  const art25 = and(highCand, or(and(name, known(dev) ? ["vendor_product", "vendor_product_customised"].includes(dev) : null), isTrue(F["usecase.substantialModification"]), isTrue(F["usecase.purposeDiffersFromVendor"])));
  // R-GDPR
  let gdprRole: string | null = null;
  const pd = F["system.personalData"], ob = F["usecase.dataProcessedOnBehalfOf"];
  if (pd === false) gdprRole = "none";
  else if (off === true && ob === "clients") gdprRole = "processor";
  else if (ob === "self") gdprRole = "controller";
  else if (ob === "joint") gdprRole = "joint_controller";
  // R-FAST
  const n = (k: string) => not(isTrue(F[k]));
  const fast = and(
    category === null ? null : ["minimal", "transparency_only"].includes(category),
    screening === "negative" ? true : screening === "positive" ? false : null,
    n("system.affectsNaturalPersons"), n("system.specialCategories"), n("system.criminalData"), n("system.largeScale"),
    n("system.decidesOnEmployment"), n("system.affectsWorkOrganisation"), n("system.enablesRemoteMonitoringOfWorkers"),
    n("usecase.vendorTrainsOnTenantData"), n("usecase.nonStandardIntegration"),
    known(F["usecase.costBand"]) ? F["usecase.costBand"] === "under_threshold" : null,
    n("usecase.outputsPublishedWithoutHumanReview"),
  );
  return { meetsAi, natureDoubt, screening, prohibitedLetters: letters, category, minimalOrTransparency, route, points, annexIToClarify, roles, art25, gdprRole, fast, reasons };
}

export const req = (code: string) => taxonomy.requirements.find((r: any) => r.code === code);

export function withClassification(F: Facts, c: { category: string | null; route: string | null; point: string | null; roles: any; art25: TV; gdprRole: string | null }): Facts {
  return {
    ...F,
    "classification.aiActCategory": c.category,
    "classification.highRiskRoute": c.route,
    "classification.annexIIIPoint": c.point,
    "classification.art25RoleShift": c.art25,
    "system.aiActRoles": c.roles,
    "system.gdprRole": c.gdprRole,
  };
}

export type ReqStatus = "applicable" | "not_applicable" | "undetermined";
export type Evaluation = Classification & {
  requirements: { code: string; status: ReqStatus; appliesFrom: string; inForce: boolean }[];
  firstStage: string[];
  warnings: string[];
};

function appliesFrom(r: any, route: string | null): string {
  if (r.appliesFrom.date) return r.appliesFrom.date;
  const p = taxonomy.appliesFromPresets[r.appliesFrom.preset];
  return (route && p.values[route]) || p.default;
}

export function evaluate(F: Facts): Evaluation {
  const c = classify(F);
  const pts = c.points.length ? c.points : [null];
  const goLive = F["usecase.plannedGoLive"] && F["usecase.plannedGoLive"] > TODAY ? F["usecase.plannedGoLive"] : TODAY;
  const requirements = taxonomy.requirements.map((r: any) => {
    const vals = pts.map((p) => evalCond(r.applicability, withClassification(F, { category: c.category, route: c.route, point: p, roles: c.roles, art25: c.art25, gdprRole: c.gdprRole })));
    const status: ReqStatus = vals.some((v) => v === true) ? "applicable" : vals.some((v) => v === null) ? "undetermined" : "not_applicable";
    const af = appliesFrom(r, c.route);
    return { code: r.code, status, appliesFrom: af, inForce: af <= goLive };
  });
  const st = (code: string) => requirements.find((r: any) => r.code === code)!.status;
  // Tappa 1 (02 §7.1, 04 §2-§4) — piano semplificato: solo i tipi di evidenza della prima tappa.
  const firstStage: string[] = [];
  if (c.category === "prohibited") firstStage.push("EVT-PROHIBITED-SCREENING (Compliance)");
  else if (c.category === "out_of_scope") firstStage.push("EVT-NON-AI-ASSESSMENT");
  else {
    firstStage.push("EVT-REGISTRY-RECORD", "EVT-PROHIBITED-SCREENING", "EVT-CLASSIFICATION-MEMO", "EVT-ROLE-ASSESSMENT");
    if (st("GDPR-6-9") !== "not_applicable") firstStage.push("EVT-LEGAL-BASIS-ASSESSMENT");
    if (st("GDPR-30") !== "not_applicable") firstStage.push("EVT-ROPA-ENTRY");
    if (st("GDPR-35") !== "not_applicable") firstStage.push("EVT-DPIA (avvio)");
    if (st("AIA-27") !== "not_applicable") firstStage.push("EVT-FRIA (avvio)");
    if (st("AIA-9") === "applicable") firstStage.push("EVT-RMS-DOC (avvio)");
    if (st("AIA-17") === "applicable") firstStage.push("EVT-QMS-MANUAL (avvio)");
  }
  const warnings: string[] = [];
  if (F["system.enablesRemoteMonitoringOfWorkers"] === true) warnings.push("Statuto dei lavoratori art. 4 (accordo sindacale o autorizzazione)");
  if (F["system.usedInWorkplace"] === true && (F["system.decidesOnEmployment"] === true || F["system.enablesRemoteMonitoringOfWorkers"] === true)) warnings.push("d.lgs. 152/1997 art. 1-bis (informazione ai lavoratori)");
  if (F["system.decidesOnEmployment"] === true) warnings.push("d.lgs. 179/2026 art. 41");
  if (F["system.affectsWorkOrganisation"] === true) warnings.push("d.lgs. 179/2026 art. 42");
  if (F["system.consumerCreditScoring"] === true) warnings.push("TUB art. 124-bis");
  return { ...c, requirements, firstStage, warnings };
}

// ---------- fatti decisivi (02 §6.2) ----------
const DERIVED = new Set(["usecase.meetsAiDefinition", "system.aiActRoles", "system.gdprRole", "classification.aiActCategory", "classification.highRiskRoute", "classification.annexIIIPoint", "classification.annexIIIPoints", "classification.art25RoleShift"]);

export function signature(e: Evaluation): string {
  return JSON.stringify([e.category, e.route, e.points, e.roles, e.art25, e.gdprRole, e.fast, e.screening, e.requirements.map((r) => r.status)]);
}

export function decisiveUnknowns(F: Facts): string[] {
  const { usecase, application } = factKeys();
  const out: string[] = [];
  for (const k of [...usecase, ...application]) {
    if (DERIVED.has(k) || known(F[k])) continue;
    const t = factType(k);
    const vals = t.kind === "boolean" ? [true, false] : t.kind === "enum" ? t.values! : null;
    if (!vals) continue;
    const sigs = new Set(vals.map((v) => signature(evaluate({ ...F, [k]: v }))));
    if (sigs.size > 1) out.push(k);
  }
  return out;
}
