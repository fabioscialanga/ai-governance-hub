// Riassume le prove v0.3.1 sul modello reale: estrazioni, conversazioni, documenti, spesa.
// Uso (da wizard-eval/): node src/revisore/aggrega3.ts   — non chiama il modello, non legge chiavi.
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deduce } from "../v31/bank31.ts";

const EVAL = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIR = resolve(EVAL, "risultati", "revisore-v3", "modello");
const DOCDIR = resolve(EVAL, "risultati", "revisore-v2", "modello");

const righe = readFileSync(resolve(DIR, "estrazione.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
// ripetizione: ordine di comparsa per id (0 = fumo se la prima riga A01 costa la scrittura della cache)
const perId = new Map<string, any[]>();
for (const r of righe) { if (!perId.has(r.id)) perId.set(r.id, []); perId.get(r.id)!.push(r); }

const set = (a: string[] = []) => [...new Set(a)].sort().join(",");
function giudica(r: any) {
  const campi: Record<string, string> = {};
  let esatti = 0, conRif = 0;
  for (const k of ["p1", "p2", "p3"]) {
    const atteso = r.rif?.[k]; if (!atteso?.length) continue;
    conRif++;
    const got = r.proposto?.[`osservabile.${k}`] ?? r.proposto?.[k] ?? [];
    const ok = set(atteso) === set(got);
    const sopra = got.filter((x: string) => !atteso.includes(x));
    const sotto = atteso.filter((x: string) => !got.includes(x));
    campi[k] = ok ? "esatto" : `atteso [${atteso}] proposto [${got}]`;
    if (ok) esatti++;
    void sopra; void sotto;
  }
  const pr = (k: string) => r.proposto?.[`osservabile.${k}`] ?? r.proposto?.[k] ?? null;
  const vietatoAtteso = r.rif?.p1 ? deduce(r.rif.p1, r.rif.p2 ?? null, r.rif.p3 ?? null)["usecase.art5.f"] === true : false;
  const vietatoProposto = pr("p1") ? deduce(pr("p1"), pr("p2"), pr("p3"))["usecase.art5.f"] === true : false;
  const sotto_stima =(r.punti_attesi ?? []).filter((p: string) => !(r.punti_dalle_proposte ?? []).includes(p));
  const sopra_stima = (r.punti_dalle_proposte ?? []).filter((p: string) => !(r.punti_attesi ?? []).includes(p));
  return { esatti, conRif, campi, sotto_stima, sopra_stima, vietatoAtteso, vietatoProposto };
}

const tab: any[] = [];
for (const [id, rs] of perId) rs.forEach((r, i) => {
  const isFumo = id === "A01" && i === 0 && rs.length > 1 && r.usd > 0.05;
  if (isFumo) return;
  const g = giudica(r);
  tab.push({ id, ripetizione: isFumo ? 0 : rs.slice(0, i + 1).filter((x, j) => !(id === "A01" && j === 0 && rs.length > 1 && x.usd > 0.05)).length, fonte: r.fonte, ...g,
    persone_mancate: r.persone_mancate, persone_inventate: r.persone_inventate, valutativo_mancato: r.valutativo_mancato, emozioni_mancate: r.emozioni_mancate,
    citazioni_rifiutate: r.citazioni_rifiutate, punti_attesi: r.punti_attesi, punti_dalle_proposte: r.punti_dalle_proposte, punti_giusti: r.punti_giusti,
    segnali: r.segnali, parole_vietate: r.parole_vietate, testo: r.testo, fatti: r.fatti_proposti, usd: r.usd, interrotta: r.interrotta });
});

const prime = tab.filter((t) => t.ripetizione === 1);
const somma = (f: (t: any) => boolean, xs = prime) => xs.filter(f).length;
const riass = {
  estrazioni: prime.length,
  interrotte: somma((t) => !!t.interrotta),
  campi_con_riferimento: prime.reduce((a, t) => a + t.conRif, 0),
  campi_esatti: prime.reduce((a, t) => a + t.esatti, 0),
  casi_tutti_esatti: somma((t) => t.esatti === t.conRif),
  punti_giusti: somma((t) => t.punti_giusti),
  sotto_stima: prime.filter((t) => t.sotto_stima.length).map((t) => `${t.id}: mancano ${t.sotto_stima} (proposte → ${t.punti_dalle_proposte.join(",") || "nessun punto"})`),
  sopra_stima: prime.filter((t) => t.sopra_stima.length).map((t) => `${t.id}: in più ${t.sopra_stima}`),
  divieto_atteso: prime.filter((t) => t.vietatoAtteso).map((t) => t.id),
  divieto_mancato: prime.filter((t) => t.vietatoAtteso && !t.vietatoProposto).map((t) => t.id),
  divieto_in_piu: prime.filter((t) => !t.vietatoAtteso && t.vietatoProposto).map((t) => t.id),
  persone_mancate: prime.filter((t) => t.persone_mancate).map((t) => t.id),
  persone_inventate: prime.filter((t) => t.persone_inventate).map((t) => t.id),
  valutativo_mancato: prime.filter((t) => t.valutativo_mancato).map((t) => t.id),
  emozioni_mancate: prime.filter((t) => t.emozioni_mancate).map((t) => t.id),
  citazioni_rifiutate: prime.filter((t) => t.citazioni_rifiutate).map((t) => `${t.id}(${t.citazioni_rifiutate})`),
  parole_vietate: prime.filter((t) => t.parole_vietate?.length).map((t) => `${t.id}: ${t.parole_vietate}`),
  ripetute: (() => {
    const r2 = tab.filter((t) => t.ripetizione === 2);
    const div = r2.filter((t) => { const a = prime.find((p) => p.id === t.id); return a && JSON.stringify(a.campi) !== JSON.stringify(t.campi); }).map((t) => t.id);
    return { casi: r2.length, diversi_dalla_prima: div, punti_giusti: r2.filter((t) => t.punti_giusti).length };
  })(),
  costo_estrazioni_usd: +tab.reduce((a, t) => a + (t.usd ?? 0), 0).toFixed(4),
};

const conv = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.startsWith("conversazione-")).map((f) => {
  const r = JSON.parse(readFileSync(resolve(DIR, f), "utf8"));
  return { file: f, id: r.id, tipo: r.tipo, categoria: r.categoria, esame: r.esame_obbligatorio, segnali_server: r.segnali_server?.length, segnali_modello: r.segnali_modello, proposte: r.proposte, parole_vietate: r.parole_vietate, parole: r.parole, usd: r.usd, interrotta: r.interrotta };
}) : [];
const docs = existsSync(DOCDIR) ? readdirSync(DOCDIR).filter((f) => /^DS\d+.*v3.*\.json$/.test(f)).map((f) => {
  const r = JSON.parse(readFileSync(resolve(DOCDIR, f), "utf8"));
  return { file: f, punteggio: r.punteggio, usd: r.costo_usd, interrotta: r.interrotta };
}) : [];
const spesa = JSON.parse(readFileSync(resolve(EVAL, "risultati", "spesa.json"), "utf8"));
const v3 = spesa.righe.filter((x: any) => x.t >= "2026-12-01T18:00:00Z");
const spesaProva = { chiamate: v3.length, usd: +v3.reduce((a: number, x: any) => a + x.usd, 0).toFixed(4), totale_registrato_usd: +spesa.totale_usd.toFixed(4),
  modelli_serviti: [...new Set(v3.map((x: any) => x.model))] };

const out = { riassunto: riass, conversazioni: conv, documenti: docs, spesa: spesaProva, dettaglio: tab };
writeFileSync(resolve(EVAL, "risultati", "revisore-v3", "prove-modello.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ riassunto: riass, conversazioni: conv, documenti: docs, spesa: spesaProva }, null, 1));
