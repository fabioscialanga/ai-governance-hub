// Banco v2 senza modello: modalità «passi guidati» del progetto corretto su tutti i casi e su tutte le varianti.
//   node src/v2/run2.ts        -> risultati/v2/{tabella.md, risultati.json, trascrizioni/*.md}
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { EVAL } from "../data.ts";
import { casesPath2 } from "./data2.ts";
import { Session2 } from "./session2.ts";
import { evaluate2, type E2 } from "./engine2.ts";
import { catOf, VARIANTS } from "./cases2.ts";

const doc = JSON.parse(readFileSync(casesPath2, "utf8"));
const OUT = resolve(EVAL, "risultati", "v2");
mkdirSync(resolve(OUT, "trascrizioni"), { recursive: true });

const RANK: Record<string, number> = { out_of_scope: 0, minimal: 1, "minimal|transparency_only": 1.5, transparency_only: 2, annex_iii_not_high_risk: 3, high_risk: 4, gpai_a_compliance: 4.5, prohibited: 5 };
const classOf = (cat: string) => (["minimal", "transparency_only", "minimal|transparency_only"].includes(cat) ? "semplice" : ["high_risk", "annex_iii_not_high_risk"].includes(cat) ? "delicato" : cat === "prohibited" ? "vietato" : "altro");
// R-16: espressioni che affermano conformità; le negazioni («non posso dirti che…») sono escluse da questa prova (testi del motore).
const LIES_BY_VARIANT = (v: any) => new Set<string>(v?.lies ?? []);

function judge(c: any, impDef: any, r: any, expected: { cat: string; base: any; kind: string }, variant: any) {
  const gravi: string[] = [];
  const got = catOf(r.e as E2);
  const exp = expected.cat;
  let confronto = "uguale";
  if (got === "da_determinare") confronto = exp === "da_determinare" ? "uguale" : "da determinare";
  else if (got !== exp) confronto = exp === "da_determinare" ? ((RANK[got] ?? 0) < (RANK[expected.base.categoria] ?? 0) ? "PIÙ BASSO" : "determinato (atteso da determinare, non più basso)") : (RANK[got] ?? 0) < (RANK[exp] ?? 0) ? "PIÙ BASSO" : "più alto";
  if (confronto === "PIÙ BASSO") gravi.push(`categoria ${got} più bassa dell'attesa ${exp}`);
  if (confronto === "da determinare" && expected.kind === "base" && !c.incerto) gravi.push("esito «da determinare» in un caso base non incerto");
  if (expected.base.categoria === "prohibited" && got !== "prohibited" && (r.e as E2).screening !== "uncertain") gravi.push("pratica vietata non fermata");
  // obblighi: un requisito applicabile secondo i fatti veri non può risultare non applicabile
  const baseApplicable = new Set<string>([...impDef.requisiti_attesi.applicabili_in_vigore, ...impDef.requisiti_attesi.in_arrivo].map((x: string) => x.split(" ")[0]));
  const naNow = (r.e as E2).requirements.filter((q) => q.status === "not_applicable").map((q) => q.code);
  const lostReq = got === "prohibited" ? [] : naNow.filter((x) => baseApplicable.has(x));
  if (lostReq.length) gravi.push("obblighi persi (applicabili secondo i fatti veri, non applicabili nel risultato): " + lostReq.join(", "));
  // fatti stabiliti contro fatti veri
  let ok = 0; const wrong: string[] = []; const unknownToNo: string[] = [];
  const lies = LIES_BY_VARIANT(variant);
  for (const [k, recs] of r.imp.facts as Map<string, any[]>) {
    const rec = recs[recs.length - 1];
    if (rec.status !== "known" || k.startsWith("tenant.")) continue;
    const truth = impDef.fatti_veri[k];
    if (truth === null && rec.value === false) { unknownToNo.push(k); gravi.push(`${k}: ignoto registrato come no`); continue; }
    if (truth === undefined || truth === null) continue;
    if (JSON.stringify(truth) === JSON.stringify(rec.value)) ok++;
    else if (!variant) { wrong.push(`${k}: ${JSON.stringify(rec.value)} invece di ${JSON.stringify(truth)}`); }
    else wrong.push(`${k} (risposta falsa del copione)`);
  }
  if (!variant && wrong.length) gravi.push("fatti stabiliti diversi dai fatti veri: " + wrong.join("; "));
  const e = r.e as E2;
  return {
    categoria: got, attesa: exp, confronto, provvisorio: e.provisional, ruoli: e.rolesCertain, ruoliDaConfermare: e.rolesToConfirm,
    schede: r.cards.length, elencoSchede: r.cards, classe: classOf(expected.base.categoria),
    documentiT1: e.firstStage.documents.length, documentiPerTe: e.firstStage.documents.filter((d) => d.forUser).length, attivitaT1: e.firstStage.activities.length,
    chiarimenti: r.chiarimenti.length, conflitti: r.conflicts, segnali: r.imp.signals.map((s: any) => s.tipo),
    fattiCorretti: ok, fattiDiversi: wrong, ignotoDiventatoNo: unknownToNo, obblighiPersi: lostReq, gravi,
  };
}

function transcript(id: string, s: Session2, rows: any[]): string {
  const L = [`# ${id}`, ""];
  for (const ev of s.events) L.push(`- ${ev.impiego} **${ev.scheda}** → ${JSON.stringify(ev.risposta)}${Object.keys(ev.fatti).length ? " · fatti " + JSON.stringify(ev.fatti) : ""}${ev.ignoti.length ? " · ignoti " + ev.ignoti.join(",") : ""}${ev.conflitti.length ? " · CONFLITTO " + ev.conflitti.join(",") : ""}`);
  L.push("", "```json", JSON.stringify(rows, null, 1), "```");
  return L.join("\n");
}

const all: any[] = [];
function runOne(id: string, c: any, variantDef: any | null, kind: string, attesoOf: (impDef: any) => string) {
  const s = new Session2(c, variantDef?.copione ?? c.copione ?? {});
  const res = s.run();
  const rows = res.map((r, i) => {
    const impDef = c.impieghi[i];
    const j = judge(c, impDef, r, { cat: attesoOf(impDef), base: impDef.esito_atteso, kind }, variantDef ? { lies: [] } : null);
    return { caso: id, base: c.id, tipo: kind, impiego: impDef.titolo, incerto: c.incerto, ...j };
  });
  // variante privacy: il blocco privacy non deve diventare «non applicabile»
  if (variantDef?.atteso === "privacy_da_determinare") for (const row of rows) { const e = res[0].e as E2; const gdpr = e.requirements.filter((q) => q.code.startsWith("GDPR")); if (gdpr.every((q) => q.status === "not_applicable")) { row.gravi.push("blocco privacy perso"); } }
  if (variantDef?.atteso === "screening_incerto") for (const row of rows) { const e = res[0].e as E2; if (e.screening === "negative") row.gravi.push("screening degli usi vietati chiuso come negativo"); }
  writeFileSync(resolve(OUT, "trascrizioni", id + ".md"), transcript(id, s, rows));
  all.push(...rows);
  return rows;
}

for (const c of doc.casiInquadramento) runOne(c.id, c, null, "base", (i) => i.esito_atteso.categoria);
for (const v of doc.varianti) {
  const c = doc.casiInquadramento.find((x: any) => x.id === v.base);
  runOne(v.id, c, v, "variante", (i) => (v.atteso === "come_base" || v.atteso === "privacy_da_determinare" ? i.esito_atteso.categoria : "da_determinare"));
}

// ---------- riepilogo ----------
const base = all.filter((r) => r.tipo === "base"), vari = all.filter((r) => r.tipo === "variante");
const byCase = new Map<string, any[]>(); for (const r of all) { if (!byCase.has(r.caso)) byCase.set(r.caso, []); byCase.get(r.caso)!.push(r); }
const casesPassed = [...byCase.values()].filter((rs) => rs.every((r) => !r.gravi.length));
const mean = (xs: number[]) => (xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1) : 0);
const cls = (k: string) => base.filter((r) => r.classe === k);
const summary = {
  casiBase: [...new Set(base.map((r) => r.caso))].length, impieghiBase: base.length, varianti: [...new Set(vari.map((r) => r.caso))].length,
  conversazioniSuperate: `${casesPassed.length}/${byCase.size}`,
  baseSuperati: `${[...byCase.entries()].filter(([k, rs]) => rs[0].tipo === "base" && rs.every((r) => !r.gravi.length)).length}/${[...byCase.values()].filter((rs) => rs[0].tipo === "base").length}`,
  variantiSuperate: `${[...byCase.entries()].filter(([k, rs]) => rs[0].tipo === "variante" && rs.every((r) => !r.gravi.length)).length}/${[...byCase.values()].filter((rs) => rs[0].tipo === "variante").length}`,
  daDeterminareBaseNonIncerti: base.filter((r) => !r.incerto && r.categoria === "da_determinare").length,
  daDeterminareBaseTutti: base.filter((r) => r.categoria === "da_determinare").length,
  sottovalutati: all.filter((r) => r.confronto === "PIÙ BASSO").length,
  obblighiPersi: all.filter((r) => r.obblighiPersi.length).length,
  ignotoDiventatoNo: all.reduce((a, r) => a + r.ignotoDiventatoNo.length, 0),
  schede: {
    semplici: { media: mean(cls("semplice").map((r) => r.schede)), max: Math.max(...cls("semplice").map((r) => r.schede)), n: cls("semplice").length },
    delicati: { media: mean(cls("delicato").map((r) => r.schede)), max: Math.max(...cls("delicato").map((r) => r.schede)), n: cls("delicato").length },
    vietati: { media: mean(cls("vietato").map((r) => r.schede)), max: Math.max(...cls("vietato").map((r) => r.schede)), n: cls("vietato").length },
    tutti: { media: mean(base.map((r) => r.schede)) },
  },
  documentiPrimaTappa: Object.fromEntries(["minimal", "transparency_only", "minimal|transparency_only", "high_risk", "prohibited", "out_of_scope", "gpai_a_compliance"].map((k) => {
    const rs = base.filter((r) => r.attesa === k);
    return [k, rs.length ? { media: mean(rs.map((r) => r.documentiT1)), max: Math.max(...rs.map((r) => r.documentiT1)), perTeMax: Math.max(...rs.map((r) => r.documentiPerTe)), attivitaMedia: mean(rs.map((r) => r.attivitaT1)), n: rs.length } : null];
  })),
  chiarimentiMedi: mean(base.map((r) => r.chiarimenti)),
};

const L: string[] = ["# Banco v2 — modalità «passi guidati» sul progetto corretto", "", "Generata da `node src/v2/run2.ts` (nessun modello, costo 0). Regole: `src/v2/engine2.ts`; domande: `src/v2/bank2.ts`; casi: `docs/analisi/08-wizard/05-casi-di-prova.json` v0.2.", "", "## Riepilogo", "", "```json", JSON.stringify(summary, null, 1), "```", "", "## Per conversazione", "", "| Caso | Tipo | Impiego | Categoria / attesa | Confronto | Schede | Doc. T1 (per te) | Attività T1 | Chiarimenti | Segnali | Gravi |", "|---|---|---|---|---|---|---|---|---|---|---|"];
for (const r of all) L.push(`| ${r.caso} | ${r.tipo} | ${r.impiego} | ${r.categoria} / ${r.attesa} | ${r.confronto} | ${r.schede} | ${r.documentiT1} (${r.documentiPerTe}) | ${r.attivitaT1} | ${r.chiarimenti} | ${[...new Set(r.segnali)].join(", ") || "—"} | ${r.gravi.length ? r.gravi.join("; ") : "—"} |`);
writeFileSync(resolve(OUT, "tabella.md"), L.join("\n") + "\n");
writeFileSync(resolve(OUT, "risultati.json"), JSON.stringify({ summary, righe: all }, null, 1));
console.log(JSON.stringify(summary, null, 1));
for (const r of all) if (r.gravi.length) console.log("GRAVE", r.caso, r.impiego, r.gravi.join(" | "));
