// v0.3.1 (R3-08): gli osservabili hanno tre campi separati (p1, p2, p3), ciascuno con l elenco chiuso della sua domanda:
// lo schema stesso impedisce una voce di P3 nella risposta a P1 («giustizia» e «non_so» esistono in più domande).
//   node src/v31/tools31.ts -> risultati/v31/strumenti.json
// Strumenti v3 del Wizard (docs/analisi/08-wizard/03-agente.md §3 v0.3). Correzioni rispetto alla v2:
//  N-05  chiedi_chiarimento: il modello indica solo l'impiego e un esempio tratto dal racconto; la chiave e il testo
//        della scheda li sceglie il SERVER (prossimo fatto ignoto decisivo, testo della banca). La risposta ha origine
//        CHIARIMENTO e, se sposta categoria o ruolo, resta da confermare a Compliance.
//  N-08  proponi_tipo_documento.tipo ed estrai_dati_documento.campo sono elenchi chiusi.
//  N-10  registra_fatti restituisce solo un esito sintetico; lo STATO aggiornato arriva come messaggio di sistema con
//        clear_at (beta mid-conversation-system-clear-at-2026-08-21) dopo il tool_result, mai dentro il risultato.
//  v0.3  registra_fatti accetta anche gli osservabili P1/P2/P3 proposti dal racconto (03 §2 v0.3), con citazione.
//   node src/v3/tools3.ts   -> risultati/v3/strumenti.json
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { EVAL, taxonomy } from "../data.ts";
import { T as T2, MODEL_KEYS, MODES as MODES2 } from "../v2/tools2.ts";
import { P1, P2, P3 } from "./bank31.ts";

const obj = (props: Record<string, any>) => ({ type: "object", additionalProperties: false, required: Object.keys(props), properties: props });
const S = { type: "string" }, I = { type: "integer" };
const tool = (name: string, description: string, props: Record<string, any>) => ({ name, description, strict: true, input_schema: obj(props) });

export const TIPI_DOCUMENTO = [...new Set<string>(taxonomy.evidenceTypes.map((e: any) => e.code ?? e.id))].sort().concat(["contratto_servizio", "offerta_o_scheda_prodotto", "documentazione_tecnica_fornitore", "altro", "non_so"]);
// Campi di 07 §2.5 (unione); il server accetta per ogni tipo solo i suoi (tabella CAMPI_PER_TIPO in 07 §2.5 v0.3).
export const CAMPI = ["parti", "oggetto", "data_firma", "decorrenza", "durata", "data_fine", "rinnovo_tacito", "preavviso_disdetta", "preavviso_modifiche", "luogo_trattamento", "sub_responsabile", "riuso_dati_addestramento", "livello_servizio", "diritto_verifica",
  "versione_sistema", "data_documento", "finalita_prevista", "limiti_noti", "requisiti_sorveglianza", "dati_input_attesi", "conservazione_log", "ente", "scadenza", "impiego_descritto", "esito", "firmatari", "parere_dpo", "dataset", "metriche", "ruoli_sorveglianza", "autorita", "tempo_dedicato", "data_comunicazione", "destinatari"];
// Fatti tecnici che il modello può proporre di chiedere a chi li sa (attività): elenco breve, non le 83 chiavi.
export const CHIAVI_CHIARIBILI = ["system.thirdCountryTransfer", "system.logsUnderTenantControl", "system.deployerControlsInputData", "usecase.vendorTrainsOnTenantData", "usecase.annexIThirdPartyAssessment", "usecase.infersOutputs", "system.usesExternalProcessor", "system.largeScale", "system.personalData", "usecase.dataProcessedOnBehalfOf", "usecase.existingLegalBasis"];
const OSS_KEYS = ["osservabile.p1", "osservabile.p2", "osservabile.p3"];
const OSS_VALS = [...new Set([...Object.keys(P1), ...Object.keys(P2), ...Object.keys(P3)])];

export const T = {
  ...T2,
  registra_fatti: tool("registra_fatti", "Propone fatti o risposte alle tre domande sulle persone ricavati da un messaggio, ciascuno con la frase esatta. Restano da confermare. Restituisce solo l'esito della registrazione; lo STATO arriva a parte.", {
    impiego_id: S,
    fatti: { type: "array", items: obj({ chiave: { type: "string", enum: MODEL_KEYS }, valore: { anyOf: [{ type: "boolean" }, S, { type: "null" }] }, base: { type: "string", enum: ["deduzione", "non_lo_so"] }, citazione: S, id_messaggio: S }) },
    osservabili: { type: "array", items: obj({ p1: { type: "array", items: { type: "string", enum: Object.keys(P1) } }, p2: { type: "array", items: { type: "string", enum: Object.keys(P2) } }, p3: { type: "array", items: { type: "string", enum: Object.keys(P3) } }, citazione: S, id_messaggio: S }) },
  }),
  chiedi_chiarimento: tool("chiedi_chiarimento", "Quando una risposta scritta è vaga o contraddittoria: chiede alla piattaforma la scheda di chiarimento. La piattaforma sceglie il fatto e il testo; tu dai solo un esempio tratto dal racconto (anche vuoto).", { impiego_id: S, esempio: S }),
  proponi_chiarimento: tool("proponi_chiarimento", "Propone di chiedere un fatto tecnico a chi lo sa (attività di chiarimento). La persona conferma.", { impiego_id: S, chiave: { type: "string", enum: CHIAVI_CHIARIBILI }, chi: { type: "string", enum: ["Acquisti", "IT", "DPO", "Compliance", "Risorse umane", "fornitore"] } }),
  proponi_tipo_documento: tool("proponi_tipo_documento", "Propone il tipo di un documento caricato, scegliendo dall'elenco chiuso, con la frase o il titolo che lo giustifica.", { id_documento: S, versione: I, tipo: { type: "string", enum: TIPI_DOCUMENTO }, citazione: S, pagina: I }),
  estrai_dati_documento: tool("estrai_dati_documento", "Estrae i campi previsti per il tipo, con testo esatto e pagina. Non convertire le date.", { id_documento: S, versione: I, campi: { type: "array", items: obj({ campo: { type: "string", enum: CAMPI }, testo: S, pagina: I }) } }),
};
export const MODES: Record<string, (keyof typeof T)[]> = MODES2 as any;

function walk(schema: any, acc: { optional: number; unions: number; enumValues: number }) {
  if (!schema || typeof schema !== "object") return;
  if (schema.enum) acc.enumValues += schema.enum.length;
  if (schema.type === "object" && schema.properties) {
    const req = new Set(schema.required ?? []);
    for (const [k, v] of Object.entries<any>(schema.properties)) { if (!req.has(k)) acc.optional++; if (v.anyOf || Array.isArray(v.type)) acc.unions++; walk(v, acc); }
  }
  if (schema.items) walk(schema.items, acc);
  for (const x of schema.anyOf ?? []) walk(x, acc);
}
export function count(names: (keyof typeof T)[]) {
  const acc = { optional: 0, unions: 0, enumValues: 0 };
  for (const n of names) walk(T[n].input_schema, acc);
  return { strumentiStrict: names.length, parametriFacoltativi: acc.optional, parametriConTipiUnione: acc.unions, valoriEnumerati: acc.enumValues, entroILimiti: names.length <= 20 && acc.optional <= 24 && acc.unions <= 16 };
}

if (process.argv[1]?.endsWith("tools31.ts")) {
  const res = Object.fromEntries(Object.entries(MODES).map(([m, ns]) => [m, count(ns)]));
  const chiaviLibere = Object.entries(T).flatMap(([n, t]: any) => { const out: string[] = []; const f = (s: any, p: string) => { if (s?.type === "string" && !s.enum && /tipo|campo|chiave/.test(p)) out.push(n + "." + p); for (const [k, v] of Object.entries<any>(s?.properties ?? {})) f(v, k); if (s?.items) f(s.items, p); }; f(t.input_schema, ""); return out; });
  mkdirSync(resolve(EVAL, "risultati", "v31"), { recursive: true });
  writeFileSync(resolve(EVAL, "risultati", "v31", "strumenti.json"), JSON.stringify({ limiti: { strumentiStrict: 20, parametriFacoltativi: 24, parametriConTipiUnione: 16 }, perModalita: res, campiChiaveOTipoLiberi: chiaviLibere, tipiDocumento: TIPI_DOCUMENTO.length, campiDocumento: CAMPI.length, chiaviChiaribili: CHIAVI_CHIARIBILI.length, strumenti: T }, null, 1));
  console.log(JSON.stringify(res, null, 1));
  console.log("tipo/campo/chiave ancora liberi:", chiaviLibere, "| tipi documento", TIPI_DOCUMENTO.length, "| campi", CAMPI.length, "| chiavi chiaribili", CHIAVI_CHIARIBILI.length);
}
