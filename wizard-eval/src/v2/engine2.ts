// Motore di regole v2 (progetto corretto dopo la revisione, docs/analisi/08-wizard/02-profilo-e-regole.md v0.2).
// Differenze dalla v1 (src/engine.ts, invariato):
//  - R-CAT-3: l'eccezione dell'art. 6(3) è una deroga: senza la sua dimostrazione (art63 ignoto o profilazione ignota)
//    un punto dell'Allegato III vero dà alto rischio (prudente). Solo art63 ∈ a–d con profilazione = no dà l'eccezione.
//  - R-ROL: utilizzatore = «lo usate voi» (fatto usecase.usedByTenant), non la data di avvio (R-07b).
//    Fornitore incerto (prodotto di terzi configurato con il vostro nome; offerto ad altri con il vostro nome):
//    ruolo «da confermare», valutato in modo prudente (obblighi del fornitore inclusi e marcati da confermare) (R-07a).
//    Cambio di ruolo art. 25: idem, «da confermare» e prudente (R-07c).
//  - R-GDPR: senza offerta a terzi il ruolo è titolare; Q-DAT-07 serve solo se il sistema è offerto ad altri (R-07d).
//  - R-GPAI: un fornitore di modello di uso generale ferma il Wizard e passa a Compliance (R-07e).
//  - R-FAST: niente costo né integrazioni (li verifica Compliance all'ingresso del percorso rapido) (R-07f).
//  - Prima tappa ridotta: un documento per l'utente (scheda), una nota di inquadramento unica per Compliance
//    (screening art. 5 + classificazione + ruolo), privacy e valutazioni d'impatto come documenti solo se applicabili,
//    altrimenti attività a chi può chiarire (R-06).
import { evalCond, req, withClassification, POINTS, ART5, TODAY, type TV, type Facts } from "../engine.ts";
import { taxonomy } from "../data.ts";
import { usecaseKeys, applicationKeys, factType2 } from "./data2.ts";

export { POINTS, ART5, TODAY };
export type { TV, Facts };

const and = (...xs: TV[]): TV => (xs.some((x) => x === false) ? false : xs.some((x) => x === null) ? null : true);
const or = (...xs: TV[]): TV => (xs.some((x) => x === true) ? true : xs.some((x) => x === null) ? null : false);
const not = (x: TV): TV => (x === null ? null : !x);
const isTrue = (v: any): TV => (v === undefined || v === null ? null : v === true);
export const known = (v: any) => v !== undefined && v !== null;

export type Ctx = { areaHintDenied?: boolean };

export type C2 = {
  meetsAi: TV; natureDoubt: boolean;
  screening: "negative" | "positive" | "uncertain"; prohibitedLetters: string[];
  stop: "prohibited" | "out_of_scope" | "gpai" | null;
  category: string | null; minimalOrTransparency: boolean; route: string | null; points: string[]; annexIToClarify: boolean;
  exceptionNotAssessed: boolean;
  roles: { provider: TV; deployer: TV; importer: TV; distributor: TV }; // valori usati per gli obblighi (prudenti)
  rolesCertain: string[]; rolesToConfirm: string[];
  art25: TV; art25ToConfirm: boolean;
  gdprRole: string | null;
  fast: TV;
  provisional: string[]; // perché l'esito è provvisorio (da confermare da Compliance / legale)
  reasons: { rule: string; text: string; facts: string[] }[];
};

export function classify2(F: Facts, ctx: Ctx = {}): C2 {
  const reasons: C2["reasons"] = [];
  const provisional: string[] = [];
  // R-AI
  const inf = isTrue(F["usecase.infersOutputs"]), rules = isTrue(F["usecase.rulesOnlyHumanDefined"]), vend = isTrue(F["usecase.vendorDeclaresAi"]);
  let meetsAi: TV = or(inf, and(vend, not(rules)));
  if (meetsAi !== true) meetsAi = inf === false && rules === true ? false : null;
  const natureDoubt = meetsAi === null;
  if (natureDoubt) provisional.push("natura del sistema dubbia: trattato come sistema di AI per prudenza");

  // R-ROL v2
  const dev = F["usecase.developedBy"], name = isTrue(F["usecase.underTenantName"]), off = isTrue(F["usecase.offeredToThirdParties"]);
  const used = isTrue(F["usecase.usedByTenant"]);
  let providerCertain: TV, providerToConfirm = false;
  if (!known(dev)) providerCertain = null;
  else if (dev === "tenant" || dev === "commissioned") providerCertain = true;
  else if (dev === "vendor_product_customised") { if (name === true) { providerCertain = false; providerToConfirm = true; } else providerCertain = name === false ? (off === true ? null : false) : null; }
  else { providerCertain = false; if (off === true && name === true) providerToConfirm = true; }
  const providerEval: TV = providerToConfirm ? true : providerCertain;
  const roles = { provider: providerEval, deployer: used, importer: isTrue(F["usecase.importsFromOutsideEu"]), distributor: isTrue(F["usecase.distributesThirdPartySystem"]) };
  const rolesCertain = Object.entries({ provider: providerCertain, deployer: used, importer: roles.importer, distributor: roles.distributor }).filter(([, v]) => v === true).map(([k]) => k);
  const rolesToConfirm = providerToConfirm ? ["provider"] : [];
  if (providerToConfirm) provisional.push("ruolo di fornitore da confermare (interpretazione da verificare con un legale): obblighi del fornitore inclusi per prudenza");
  if (providerCertain === true) reasons.push({ rule: "R-ROL", text: "fornitore del sistema (sviluppato da voi o per voi)", facts: ["usecase.developedBy"] });
  if (used === true) reasons.push({ rule: "R-ROL", text: "utilizzatore (lo usate voi)", facts: ["usecase.usedByTenant"] });

  // R-AI → R-CAT-1 → R-GPAI → R-CAT-2/3/4
  let category: string | null = null, route: string | null = null, points: string[] = [], stop: C2["stop"] = null;
  let screening: C2["screening"] = "negative", annexIToClarify = false, minimalOrTransparency = false, exceptionNotAssessed = false;
  const letters = ART5.filter((l) => F["usecase.art5." + l] === true);
  const lettersUnknown = ART5.filter((l) => !known(F["usecase.art5." + l]));
  if (meetsAi === false) {
    category = "out_of_scope"; stop = "out_of_scope";
    reasons.push({ rule: "R-CAT-0", text: "non qualificato come sistema di AI", facts: ["usecase.infersOutputs", "usecase.rulesOnlyHumanDefined"] });
  } else if (letters.length) {
    screening = "positive"; category = "prohibited"; stop = "prohibited";
    reasons.push({ rule: "R-CAT-1", text: "possibile pratica vietata, art. 5 lettera " + letters.join(", "), facts: letters.map((l) => "usecase.art5." + l) });
  } else if (F["system.isGpaiModelProvider"] === true) {
    stop = "gpai"; category = null;
    if (lettersUnknown.length) screening = "uncertain";
    provisional.push("fornitore di modello di uso generale: fuori dal primo rilascio, passa a Compliance");
    reasons.push({ rule: "R-GPAI", text: "fornitore di un modello di uso generale (AI Act capo V)", facts: ["system.isGpaiModelProvider"] });
  } else {
    if (lettersUnknown.length) screening = "uncertain";
    const P = POINTS.filter((p) => F["usecase.annexIII." + p] === true);
    const U = POINTS.filter((p) => !known(F["usecase.annexIII." + p]));
    let r3: string | null;
    if (P.length) {
      const c = F["usecase.art63Condition"], prof = F["system.profiling"];
      if (["a", "b", "c", "d"].includes(c) && prof === false) r3 = "annex_iii_not_high_risk";
      else { r3 = "high_risk"; if (!known(c) || !known(prof)) exceptionNotAssessed = true; }
    } else r3 = U.length ? null : "none";
    const aI = F["usecase.annexIProductOrSafetyComponent"], tp = F["usecase.annexIThirdPartyAssessment"];
    if (aI === true && tp === true) { category = "high_risk"; route = "annex_i"; points = P; }
    else if ((aI === true && !known(tp)) || !known(aI)) {
      if (aI === true) annexIToClarify = true;
      if (r3 === "high_risk") { category = "high_risk"; route = "annex_iii"; points = P; } else category = null;
    } else {
      if (r3 === "high_risk" || r3 === "annex_iii_not_high_risk") { category = r3; route = "annex_iii"; points = P; }
      else if (r3 === null) category = null;
      else {
        const G = withClassification(F, { category: "minimal", route: null, point: null, roles, art25: false, gdprRole: null });
        const t = or(...["AIA-50-1", "AIA-50-2", "AIA-50-3", "AIA-50-4"].map((c) => evalCond(req(c).applicability, G)));
        if (t === true) category = "transparency_only";
        else if (t === false) category = "minimal";
        else { category = "minimal"; minimalOrTransparency = true; }
      }
    }
    if (screening === "uncertain") category = null; // gate rigido AIA-5: nessun esito con screening aperto
    if (annexIToClarify && category === "high_risk") provisional.push("percorso Allegato I da chiarire (data 2/8/2028 invece di 2/12/2027): si usa la data più vicina");
    if (exceptionNotAssessed && category === "high_risk") reasons.push({ rule: "R-CAT-3", text: "l'eccezione dell'art. 6(3) non è dimostrata: vale l'alto rischio finché Compliance non la documenta", facts: ["usecase.art63Condition", "system.profiling"] });
    if (category === "high_risk") reasons.push({ rule: "R-CAT-3", text: "alto rischio, " + (route === "annex_i" ? "Allegato I" : "Allegato III punto " + points.join(", ")), facts: points.map((p) => "usecase.annexIII." + p) });
  }
  // art. 25(1) prudente
  const highCand: TV = category === null ? (stop ? false : null) : category === "high_risk";
  const vendorDev: TV = known(dev) ? ["vendor_product", "vendor_product_customised"].includes(dev) : null;
  const art25Trigger = and(highCand, vendorDev, or(name, isTrue(F["usecase.substantialModification"]), isTrue(F["usecase.purposeDiffersFromVendor"])));
  const art25ToConfirm = art25Trigger === true;
  const art25: TV = art25Trigger;
  if (art25ToConfirm) provisional.push("possibile passaggio a fornitore (art. 25): da confermare; obblighi del fornitore inclusi per prudenza");
  // R-GDPR v2
  let gdprRole: string | null = null;
  const pd = F["system.personalData"], ob = F["usecase.dataProcessedOnBehalfOf"];
  if (pd === false) gdprRole = "none";
  else if (pd === true) {
    if (off === true) gdprRole = ob === "clients" ? "processor" : ob === "joint" ? "joint_controller" : ob === "self" ? "controller" : null;
    else if (off === false) gdprRole = ob === "joint" ? "joint_controller" : "controller";
  }
  // R-FAST v2 (senza costo e integrazioni)
  const n = (k: string) => not(isTrue(F[k]));
  let fast: TV = and(
    category === null ? null : ["minimal", "transparency_only"].includes(category),
    screening === "negative" ? true : screening === "positive" ? false : null,
    n("system.affectsNaturalPersons"), n("system.specialCategories"), n("system.criminalData"), n("system.largeScale"),
    n("system.decidesOnEmployment"), n("system.affectsWorkOrganisation"), n("system.enablesRemoteMonitoringOfWorkers"),
    n("usecase.vendorTrainsOnTenantData"), n("usecase.outputsPublishedWithoutHumanReview"),
  );
  if (ctx.areaHintDenied && fast === true) { fast = false; provisional.push("indizio di area delicata nel racconto escluso dall'utente: verifica di Compliance, niente percorso rapido"); }
  if (F["usecase.stage"] === "in_use" && category === "high_risk") provisional.push("sistema già in uso: il regime transitorio per i sistemi già in uso non è nel catalogo (da verificare con un legale); nessuna esenzione applicata");
  return { meetsAi, natureDoubt, screening, prohibitedLetters: letters, stop, category, minimalOrTransparency, route, points, annexIToClarify, exceptionNotAssessed, roles, rolesCertain, rolesToConfirm, art25, art25ToConfirm, gdprRole, fast, provisional, reasons };
}

export type ReqStatus = "applicable" | "not_applicable" | "undetermined";
export type StageItem = { id: string; label: string; evidence: string[]; who: string; forUser: boolean };
export type E2 = C2 & {
  requirements: { code: string; status: ReqStatus; toConfirm: boolean; appliesFrom: string; inForce: boolean }[];
  firstStage: { documents: StageItem[]; activities: StageItem[] };
  warnings: string[];
};

function appliesFrom(r: any, route: string | null): string {
  if (r.appliesFrom.date) return r.appliesFrom.date;
  const p = taxonomy.appliesFromPresets[r.appliesFrom.preset];
  return (route && p.values[route]) || p.default;
}

function reqStatuses(F: Facts, c: { category: string | null; route: string | null; points: string[]; roles: any; art25: TV; gdprRole: string | null }) {
  const pts = c.points.length ? c.points : [null];
  const m = new Map<string, ReqStatus>();
  for (const r of taxonomy.requirements) {
    const vals = pts.map((p) => evalCond(r.applicability, withClassification(F, { category: c.category, route: c.route, point: p, roles: c.roles, art25: c.art25, gdprRole: c.gdprRole })));
    m.set(r.code, vals.some((v) => v === true) ? "applicable" : vals.some((v) => v === null) ? "undetermined" : "not_applicable");
  }
  return m;
}

export function evaluate2(F: Facts, ctx: Ctx = {}): E2 {
  const c = classify2(F, ctx);
  const goLive = F["usecase.plannedGoLive"] && F["usecase.plannedGoLive"] > TODAY ? F["usecase.plannedGoLive"] : TODAY;
  const prudent = reqStatuses(F, c);
  // obblighi che dipendono solo dal ruolo «da confermare»: stessa valutazione senza le ipotesi prudenti
  const relaxed = c.rolesToConfirm.length || c.art25ToConfirm ? reqStatuses(F, { ...c, roles: { ...c.roles, provider: c.rolesToConfirm.length ? false : c.roles.provider }, art25: c.art25ToConfirm ? false : c.art25 }) : prudent;
  const requirements = taxonomy.requirements.map((r: any) => {
    const status = c.stop === "prohibited" || c.stop === "out_of_scope" ? "not_applicable" as ReqStatus : prudent.get(r.code)!;
    const af = appliesFrom(r, c.route);
    return { code: r.code, status, toConfirm: status === "applicable" && relaxed.get(r.code) !== "applicable", appliesFrom: af, inForce: af <= goLive };
  });
  const st = (code: string) => requirements.find((r: any) => r.code === code)!.status;
  const documents: StageItem[] = [], activities: StageItem[] = [];
  if (c.stop === "prohibited") activities.push({ id: "T1-ART5", label: "Esito dello screening degli usi vietati e decisione", evidence: ["EVT-PROHIBITED-SCREENING"], who: "Compliance e CAIO", forUser: false });
  else if (c.stop === "out_of_scope") documents.push({ id: "T1-NONAI", label: "Valutazione della natura del sistema (non è AI), con nuova verifica tra 12 mesi", evidence: ["EVT-NON-AI-ASSESSMENT"], who: "Compliance", forUser: false });
  else if (c.stop === "gpai") activities.push({ id: "T1-GPAI", label: "Esame del caso «modello di uso generale» (fuori dal primo rilascio)", evidence: [], who: "Compliance", forUser: false });
  else {
    documents.push({ id: "T1-SCHEDA", label: "Scheda del progetto (bozza pronta da rileggere)", evidence: ["EVT-REGISTRY-RECORD"], who: "tu", forUser: true });
    documents.push({ id: "T1-NOTA", label: "Nota di inquadramento: usi vietati, categoria e ruolo (bozza pronta)", evidence: ["EVT-PROHIBITED-SCREENING", "EVT-CLASSIFICATION-MEMO", "EVT-ROLE-ASSESSMENT"], who: "Compliance", forUser: false });
    const priv = [st("GDPR-30"), st("GDPR-6-9")];
    if (priv.includes("applicable")) documents.push({ id: "T1-PRIV", label: "Voce del registro dei trattamenti con la base giuridica (bozza pronta)", evidence: ["EVT-ROPA-ENTRY", "EVT-LEGAL-BASIS-ASSESSMENT"], who: "Compliance (privacy)", forUser: false });
    else if (priv.includes("undetermined")) activities.push({ id: "T1-PRIV?", label: "Chiarire se ci sono dati personali e chi li tratta", evidence: [], who: "Compliance (privacy)", forUser: false });
    if (st("GDPR-35") === "applicable") documents.push({ id: "T1-DPIA", label: "Avvio della valutazione d'impatto sulla protezione dei dati", evidence: ["EVT-DPIA"], who: "tu con il DPO", forUser: true });
    else if (st("GDPR-35") === "undetermined") activities.push({ id: "T1-DPIA?", label: "Screening: serve la valutazione d'impatto sulla protezione dei dati?", evidence: [], who: "DPO", forUser: false });
    if (st("AIA-27") === "applicable") documents.push({ id: "T1-FRIA", label: "Avvio della valutazione d'impatto sui diritti fondamentali", evidence: ["EVT-FRIA"], who: "Compliance con te", forUser: false });
    else if (st("AIA-27") === "undetermined") activities.push({ id: "T1-FRIA?", label: "Chiarire se serve la valutazione d'impatto sui diritti fondamentali", evidence: [], who: "Compliance", forUser: false });
    if (st("AIA-9") === "applicable" || st("AIA-17") === "applicable") documents.push({ id: "T1-RMSQMS", label: "Avvio del sistema di gestione dei rischi e della qualità del fornitore", evidence: ["EVT-RMS-DOC", "EVT-QMS-MANUAL"], who: "team di sviluppo", forUser: true });
  }
  const warnings: string[] = [];
  if (F["system.enablesRemoteMonitoringOfWorkers"] === true) warnings.push("Statuto dei lavoratori art. 4 (accordo sindacale o autorizzazione)");
  if (F["system.usedInWorkplace"] === true && (F["system.decidesOnEmployment"] === true || F["system.enablesRemoteMonitoringOfWorkers"] === true)) warnings.push("d.lgs. 152/1997 art. 1-bis (informazione ai lavoratori)");
  if (F["system.decidesOnEmployment"] === true) warnings.push("d.lgs. 179/2026 art. 41");
  if (F["system.affectsWorkOrganisation"] === true) warnings.push("d.lgs. 179/2026 art. 42");
  if (F["system.consumerCreditScoring"] === true) warnings.push("TUB art. 124-bis");
  return { ...c, requirements, firstStage: { documents, activities }, warnings };
}

// ---------- decisività (02 §6.2 v0.2): firma ridotta e combinazioni ----------
const DERIVED = new Set(["usecase.meetsAiDefinition", "system.aiActRoles", "system.gdprRole", "classification.aiActCategory", "classification.highRiskRoute", "classification.annexIIIPoint", "classification.annexIIIPoints", "classification.art25RoleShift"]);

/** Firma «per decidere»: inquadramento, ruolo, percorso rapido e prima tappa. */
export function signature2(e: E2): string {
  return JSON.stringify([e.category, e.route, e.points, e.roles, e.rolesToConfirm, e.art25, e.gdprRole, e.fast, e.screening, e.stop, e.firstStage.documents.map((d) => d.id), e.firstStage.activities.map((d) => d.id)]);
}
/** Firma completa: in più lo stato di tutti i requisiti (per le attività di chiarimento). */
export function fullSignature(e: E2): string { return signature2(e) + JSON.stringify(e.requirements.map((r) => r.status)); }

function valuesOf(k: string): any[] | null {
  const t = factType2(k);
  return t.kind === "boolean" ? [true, false] : t.kind === "enum" ? t.values! : null;
}

/** Fatti ignoti che, da soli o a coppie, cambiano la firma indicata. */
export function decisiveUnknowns2(F: Facts, ctx: Ctx = {}, sig: (e: E2) => string = signature2, onlyKeys?: string[]): string[] {
  const keys = (onlyKeys ?? [...usecaseKeys(), ...applicationKeys()]).filter((k) => !DERIVED.has(k) && !known(F[k]) && valuesOf(k));
  const base = new Set<string>();
  const out = new Set<string>();
  for (const k of keys) { const s = new Set(valuesOf(k)!.map((v) => sig(evaluate2({ ...F, [k]: v }, ctx)))); if (s.size > 1) out.add(k); else base.add(k); }
  // coppie: solo tra fatti che da soli non risultano decisivi (R-01: fatti che contano solo in combinazione)
  const rest = [...base];
  if (rest.length <= 40) for (let i = 0; i < rest.length; i++) for (let j = i + 1; j < rest.length; j++) {
    const a = rest[i], b = rest[j], s = new Set<string>();
    for (const va of valuesOf(a)!) for (const vb of valuesOf(b)!) s.add(sig(evaluate2({ ...F, [a]: va, [b]: vb }, ctx)));
    if (s.size > 1) { out.add(a); out.add(b); }
  }
  return [...out];
}
