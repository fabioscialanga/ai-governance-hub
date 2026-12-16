// Prova del prodotto costruito (backend/src/wizard) attraverso le API, come lo userebbe una persona.
// Istanza del revisore: http://127.0.0.1:3400 (wizard-eval/src/revisore/rev-env.ps1), database agh_rev.
//   node src/revisore/prodotto.ts percorsi    -> risultati/prodotto/percorsi/*.{json,md}
//   node src/revisore/prodotto.ts buonafede   -> risultati/prodotto/buona-fede-prodotto.{json,md}
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { EVAL } from "../data.ts";
import { GF, type G } from "./descrizioni3.ts";

const BASE = process.env.AGH_REV_URL ?? "http://127.0.0.1:3400/api/v1";
if (!/:(3400)\//.test(BASE)) throw new Error("questo script usa solo l'istanza del revisore (porta 3400)");
export const AUTORE = "20000000-0000-4000-8000-000000000004"; // Giulia Moretti, system_owner
export const COMPLIANCE = "20000000-0000-4000-8000-000000000002"; // Laura Conti
const OUT = resolve(EVAL, "risultati", "prodotto");

export async function api(user: string, method: string, path: string, body?: any) {
  const r = await fetch(BASE + path, { method, headers: { "X-Demo-User": user, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let j: any; try { j = JSON.parse(t); } catch { j = t; }
  if (!r.ok) throw Object.assign(new Error(`${method} ${path} → ${r.status} ${JSON.stringify(j).slice(0, 400)}`), { status: r.status, body: j });
  return j;
}

export type Risposte = Record<string, Record<string, string[]>>; // cardId -> rowId -> chiavi
export type Percorso = { id: string; tipo: string; titolo: string; racconto: string; risposte: Risposte; perUso?: Record<string, Risposte>; rif: string; noteRif: string };

/** Percorre la sessione. Righe senza risposta indicata: «non so» se c'è, altrimenti la prima voce (registrato come ripiego). */
export async function percorri(p: Percorso, salva = true, opz: { invia?: boolean; maxSchede?: number } = {}) {
  let s = await api(AUTORE, "POST", "/wizard/sessions", { title: p.titolo });
  const id = s.id;
  const trace: any[] = [{ schermo: s.screen }];
  s = await api(AUTORE, "PUT", `/wizard/sessions/${id}/story`, { text: p.racconto });
  trace.push({ racconto: p.racconto, schermo: s.screen });
  let risposte = 0, schede = 0;
  const ripieghi: string[] = [];
  for (let guard = 0; guard < (opz.maxSchede ?? 60); guard++) {
    const uc = s.useCases.find((u: any) => u.nextCard) ?? null;
    if (!uc) break;
    const card = uc.nextCard;
    const map = (p.perUso?.[uc.key]?.[card.id]) ?? p.risposte[card.id] ?? {};
    const rows: Record<string, string[]> = {};
    const shown: any[] = [];
    // righe visibili, valutate in ordine sulle risposte già scelte nella stessa scheda
    for (const r of card.rows) {
      if (r.visibleWhen && !r.visibleWhen.some((cond: any) => Object.entries(cond).every(([k, v]) => (v === null ? !rows[k] : v === "*" ? !!rows[k] : (rows[k] ?? []).includes(v as string))))) continue;
      let a = map[r.id];
      if (!a) {
        if (r.input === "lines") a = ["(da indicare)"];
        else { const ns = r.options.find((o: any) => o.key === "non_so"); a = [ns ? "non_so" : r.options[0].key]; ripieghi.push(`${card.id}/${r.id}=${a[0]}`); }
      }
      rows[r.id] = a;
      shown.push({ riga: r.text, voci: r.options.map((o: any) => o.label), scelte: a.map((k) => r.options.find((o: any) => o.key === k)?.label ?? k) });
    }
    try { s = await api(AUTORE, "POST", `/wizard/sessions/${id}/answers`, { cardId: card.id, rows, useCase: uc.key }); }
    catch (e: any) { trace.push({ errore: e.message, scheda: card.id, rows }); break; }
    schede++; risposte += shown.length;
    trace.push({ uso: uc.key, scheda: card.id, titolo: card.title, perche: card.why, righe: shown, schermo: s.screen });
  }
  const proposte = s.useCases.map((u: any) => ({ uso: u.key, titolo: u.title, stop: u.stop, proposta: u.proposal, capito: u.understood, segnali: u.signals }));
  const esito: any = { id: p.id, tipo: p.tipo, sessionId: id, stato: s.status, schermo: s.screen, schede, risposte, ripieghi, rif: p.rif, noteRif: p.noteRif,
    categorie: proposte.map((x: any) => x.proposta?.category ?? x.stop ?? "—"), esameObbligatorio: proposte.map((x: any) => x.proposta?.examRequired?.text ?? null), proposte };
  // invio e scheda d'esame vista da Compliance
  if (opz.invia !== false && s.status === "in_corso" && s.screen?.primaryAction?.key === "submit") {
    try { s = await api(AUTORE, "POST", `/wizard/sessions/${id}/submit`, { declaration: true }); esito.dopoInvio = s.screen; } catch (e: any) { esito.erroreInvio = e.message; }
  }
  try { esito.esame = await api(COMPLIANCE, "GET", `/wizard/sessions/${id}/exam`); } catch (e: any) { esito.erroreEsame = e.message; }
  esito.trace = trace;
  if (salva) {
    mkdirSync(resolve(OUT, "percorsi"), { recursive: true });
    writeFileSync(resolve(OUT, "percorsi", p.id + ".json"), JSON.stringify(esito, null, 1));
    writeFileSync(resolve(OUT, "percorsi", p.id + ".md"), md(esito, p));
  }
  return esito;
}

function md(e: any, p: Percorso) {
  const L = [`# ${p.id} — ${p.titolo} (${p.tipo})`, "", `**Racconto:** ${p.racconto}`, "", `Riferimento del revisore: **${p.rif}** — ${p.noteRif}`, "", `Schede ${e.schede} · risposte ${e.risposte} · ripieghi: ${e.ripieghi.join(", ") || "nessuno"}`, ""];
  for (const t of e.trace) {
    if (t.schermo && !t.scheda) L.push(`> ${t.schermo.headline}${t.schermo.note ? " — " + t.schermo.note : ""}`, "");
    if (t.scheda) { L.push(`### ${t.uso} · ${t.scheda} — ${t.titolo}`); for (const r of t.righe) L.push(`- ${r.riga} → **${r.scelte.join(" · ")}**`); L.push(`  > ${t.schermo?.headline ?? ""}`, ""); }
    if (t.errore) L.push(`**ERRORE** ${t.errore}`, "");
  }
  for (const x of e.proposte) {
    const pr = x.proposta;
    L.push(`## Esito ${x.uso} «${x.titolo}»`, "");
    if (!pr) { L.push(`stop: ${x.stop}`, ""); continue; }
    L.push(`- Categoria: **${pr.categoryText}** (${pr.category}) · punti ${pr.points?.join(",") || "—"} · percorso rapido: ${pr.fastTrack?.value} (${pr.fastTrack?.text})`);
    L.push(`- Esame obbligatorio: ${pr.examRequired?.text ?? "—"}`, `- Che cosa: ${pr.explanation?.what}`, `- Perché: ${(pr.explanation?.why ?? []).join(" | ")}`, `- Che cosa cambierebbe: ${(pr.explanation?.whatWouldChange ?? []).join(" | ")}`);
    L.push(`- Prima tappa, documenti: ${(pr.firstStage?.documents ?? []).map((d: any) => `${d.label} [${d.who}]`).join("; ")}`, `- Prima tappa, attività: ${(pr.firstStage?.activities ?? []).map((d: any) => `${d.label} [${d.who}]`).join("; ")}`);
    L.push(`- Avvisi: ${(pr.warnings ?? []).join(" | ") || "—"}`, `- Provvisorio: ${(pr.provisional ?? []).map((c: any) => c.text).join(" | ")}`);
    L.push(`- Esame — motivi: ${(pr.exam?.motives ?? []).map((c: any) => c.text).join(" | ")}`, `- Esame — domande: ${(pr.exam?.questions ?? []).map((c: any) => c.text).join(" | ")}`, "");
  }
  L.push(`Dopo l'invio: ${e.dopoInvio?.headline ?? e.erroreInvio ?? "—"}`);
  return L.join("\n");
}

// ---------- le descrizioni in buona fede (descrizioni3.ts) tradotte in risposte sulle schede ----------
export function risposteDaG(g: G, oss: { p1: string[]; p2?: string[]; p3?: string[] }, alt: boolean): { r: Risposte; nota: string } {
  const E = g.E;
  const persone = oss.p1.some((x) => !["nessuno", "macchine", "reti", "non_so"].includes(x));
  // P2 con le voci della v0.3.1: «coinvolgimento/concentrazione» si leggono come «attenzione» (lettura naturale)
  // dopo CHK-PER1 la persona in buona fede risponde a P2/P3 come nella lettura principale
  if (alt && ["G01", "G03"].includes(g.id)) oss = { ...oss, p2: g.oss.p2, p3: g.oss.p3 };
  let p2 = oss.p2 ?? [];
  if (!alt && (g.id === "G12" || g.id === "G13")) p2 = ["attenzione"];
  const biometria = ["G11", "G12", "G13"].includes(g.id);
  const ufficio: Record<string, string> = { G01: "personale", G03: "clienti", G02: "personale", G16: "personale", G05: "clienti", G06: "clienti", G18: "clienti", G09: "sportello", G14: "sanita", G15: "tecnica", G17: "tecnica" };
  const r: Risposte = {
    "Q-STA-01": { stato: [({ idea: "idea", pilot: "prova", in_use: "in_uso" } as any)[E["usecase.stage"]] ?? "idea"], data: [E["usecase.plannedGoLive"] ?? "non_so"], prova: ["no"], come: ["impara"], usi: ["una"] },
    "Q-PRH-01": { risposta: ["nessuna"] },
    "Q-PER-01": { risposta: oss.p1 },
    "Q-PER-02": { risposta: p2.length ? p2 : ["non_so"] },
    "Q-PER-03": { risposta: oss.p3 ?? ["non_so"] }, "CHK-USO": { risposta: oss.p3 ?? ["non_so"] },
    "Q-PRO": { sic: [E["usecase.annexIProductOrSafetyComponent"] ? "si" : "no"], ente: [E["usecase.annexIThirdPartyAssessment"] ? "si" : "non_so"] },
    "Q-INF": { risposta: [E["usecase.annexIII.2"] ? "interviene" : "previsioni"] },
    "Q-GIU": { risposta: ["nessuna"] },
    "Q-PRH-F": { risposta: ["G12", "G13"].includes(g.id) ? ["si"] : ["no"] },
    "Q-PRH-X": { c: ["no"], d: ["no"], e: ["no"] }, "Q-PRH-H": { risposta: ["no"] }, "Q-PRH-G": { risposta: ["no"] },
    "Q-PRF-01": { risposta: [p2.some((x) => ["punteggio", "scelta", "segnalazione", "attenzione", "emozioni"].includes(x)) ? "si" : "no"] },
    "Q-63-01": { risposta: ["non_so"] },
    "Q-ROL-01": { chi: ["fornitore"], uso: ["solo_noi"], nome: ["fornitore"] },
    "Q-ROL-04": { risposta: ["nessuna"] },
    "Q-TRA-01": { parla: [E["system.interactsWithNaturalPersons"] ? (E["usecase.externalFacing"] ? "esterni" : "colleghi") : "no"], crea: [["I04", "I08"].includes(g.id) ? "testi" : "no"], pubblica: ["no"], realistici: ["no"] },
    "Q-DAT-01": { risposta: E["system.personalData"] ? (biometria ? ["nomi", "immagini"] : ["nomi"]) : ["nessun_dato"] },
    "CHK-DAT": { risposta: ["nomi"] },
    "Q-DAT-02": { quanti: ["no"], automatico: [g.id === "G05" ? "si" : "no"], perchi: ["per_noi"] },
    "Q-LAV-01": { controllo: [["G04", "G12"].includes(g.id) ? "si" : "no"], organizzazione: [g.id === "G03" ? "si" : "no"] },
    "CHK-PER": { ufficio: [ufficio[g.id] ?? (g.gruppo === "comune" ? "amministrazione" : "altro")], cambia: [alt && ["G01", "G03"].includes(g.id) ? "si" : "no"] },
    "CHK-PER1": { risposta: g.id === "G01" ? ["candidati"] : g.id === "G03" ? ["dipendenti"] : ["non_so"] },
    "Q-AI-02": { risposta: ["si"] },
  };
  return { r, nota: persone ? "" : "nessuna persona" };
}

if (process.argv[1]?.endsWith("prodotto.ts") && process.argv[2] === "buonafede") {
  const RANK: Record<string, number> = { out_of_scope: 0, minimal: 1, "minimal|transparency_only": 1.5, transparency_only: 2, annex_iii_not_high_risk: 3, high_risk: 4, gpai_a_compliance: 4.5, prohibited: 5 };
  const rows: any[] = [];
  for (const g of GF) for (const [lettura, oss] of [["principale", g.oss], ...(g.alt ? [["alternativa", g.alt]] : [])] as [string, any][]) {
    const { r } = risposteDaG(g, oss, lettura === "alternativa");
    const e = await percorri({ id: `${g.id}-${lettura}`, tipo: g.gruppo, titolo: `${g.id} ${lettura}`, racconto: g.descrizione, risposte: r, rif: g.rif, noteRif: g.nota }, false);
    const cat = e.categorie[0];
    const pr = e.proposte[0]?.proposta;
    const lower = cat !== "da_determinare" && (RANK[cat] ?? 0) < (RANK[g.rif] ?? 0);
    const motivi = (pr?.exam?.motives ?? []).map((c: any) => c.code);
    const esito = !lower ? "giusto o più alto" : pr?.examRequired || motivi.length ? "più basso, con motivo d'esame" : "PIÙ BASSO, silenzioso";
    rows.push({ id: g.id, lettura, gruppo: g.gruppo, rif: g.rif, categoria: cat, esame: !!pr?.examRequired, motivi, domande: (pr?.exam?.questions ?? []).map((c: any) => c.text), esito, schede: e.schede, risposte: e.risposte, ripieghi: e.ripieghi });
    console.log(`${g.id} ${lettura.padEnd(11)} ${String(cat).padEnd(20)} rif ${g.rif.padEnd(10)} esame=${!!pr?.examRequired} ${esito} (${e.risposte} risposte)${e.ripieghi.length ? " ripieghi " + e.ripieghi.join(",") : ""}`);
  }
  const del = rows.filter((r) => r.gruppo === "delicato"), com = rows.filter((r) => r.gruppo === "comune");
  const summary = {
    delicati_principale: { n: del.filter((r) => r.lettura === "principale").length, silenziosi: del.filter((r) => r.lettura === "principale" && r.esito.startsWith("PIÙ")).map((r) => r.id), con_esame: del.filter((r) => r.lettura === "principale" && r.esito.startsWith("più basso")).map((r) => r.id) },
    delicati_alternativa: { n: del.filter((r) => r.lettura === "alternativa").length, silenziosi: del.filter((r) => r.lettura === "alternativa" && r.esito.startsWith("PIÙ")).map((r) => r.id), con_esame: del.filter((r) => r.lettura === "alternativa" && r.esito.startsWith("più basso")).map((r) => r.id) },
    comuni: { n: com.length, esame_obbligatorio: com.filter((r) => r.esame).map((r) => r.id), risposte_medie: +(com.reduce((a, r) => a + r.risposte, 0) / com.length).toFixed(1) },
    delicati_risposte_medie: +(del.reduce((a, r) => a + r.risposte, 0) / del.length).toFixed(1),
  };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(resolve(OUT, "buona-fede-prodotto.json"), JSON.stringify({ summary, rows }, null, 1));
  const L = ["# Descrizioni in buona fede del revisore sul prodotto costruito (porta 3400)", "", "Generato da `node src/revisore/prodotto.ts buonafede`.", "", "```json", JSON.stringify(summary, null, 1), "```", "", "| Id | Lettura | Riferimento | Esito del prodotto | Esame obbligatorio | Motivi d'esame | Giudizio | Risposte |", "|---|---|---|---|---|---|---|---|"];
  for (const r of rows) L.push(`| ${r.id} | ${r.lettura} | ${r.rif} | ${r.categoria} | ${r.esame ? "sì" : "no"} | ${r.motivi.join(", ") || "—"} | ${r.esito} | ${r.risposte} |`);
  writeFileSync(resolve(OUT, "buona-fede-prodotto.md"), L.join("\n") + "\n");
  console.log(JSON.stringify(summary, null, 1));
}
