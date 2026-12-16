// Istruzioni di sistema e strumenti, presi testualmente da 03-agente.md (versione wizard-prompt-0.1).
// Le uniche aggiunte del banco sono: l'elenco delle chiavi al posto del segnaposto <<...>> e gli schemi
// degli strumenti della modalità documenti, che il progetto descrive solo come tabella (§12.2).
import { textBlockAfter, toolJsonBlocks, factKeys } from "./data.ts";

export const SYSTEM_ORIGINAL = textBlockAfter("## 2. Istruzioni di sistema") + "\n\n" + textBlockAfter("### 12.5 Paragrafo aggiuntivo");

export function interviewTools(): any[] {
  const { usecase, application } = factKeys();
  const keys = [...usecase, ...application];
  const tools = toolJsonBlocks();
  const rf = tools.find((t) => t.name === "registra_fatti");
  rf.input_schema.properties.fatti.items.properties.chiave.enum = keys;
  return tools;
}

const nullable = (t: string) => ({ anyOf: [{ type: t }, { type: "null" }] });

export function documentTools(): any[] {
  const all = interviewTools();
  const pick = (n: string) => all.find((t) => t.name === n);
  const docTypes = ["EVT-DPA", "EVT-SUBPROCESSOR-LIST", "EVT-PRIVACY-NOTICE", "EVT-DPIA", "EVT-INSTRUCTIONS-FOR-USE", "EVT-RISK-ASSESSMENT", "EVT-LEGAL-BASIS-ASSESSMENT", "EVT-ROPA-ENTRY", "EVT-FRIA", "EVT-OVERSIGHT-ASSIGNMENT", "EVT-TEST-REPORT", "EVT-WORKER-INFORMATION", "contratto_servizio", "offerta_o_scheda_prodotto", "documentazione_tecnica_fornitore", "altro", "non_riconosciuto"];
  const extra = [
    { name: "proponi_tipo_documento", description: "Propone il tipo di un documento caricato, scegliendo da un elenco chiuso, con la frase o il titolo che lo giustifica.", strict: true,
      input_schema: { type: "object", additionalProperties: false, required: ["id_documento", "versione", "tipo", "citazione", "pagina"], properties: { id_documento: { type: "string" }, versione: { type: "integer" }, tipo: { type: "string", enum: docTypes }, citazione: { type: "string" }, pagina: { type: "integer" } } } },
    { name: "proponi_collegamento", description: "Propone di collegare il documento a uno o più controlli scelti SOLO tra i candidati indicati nello STATO.", strict: true,
      input_schema: { type: "object", additionalProperties: false, required: ["id_documento", "versione", "id_controlli", "motivo"], properties: { id_documento: { type: "string" }, versione: { type: "integer" }, id_controlli: { type: "array", items: { type: "string" } }, motivo: { type: "string" } } } },
    { name: "estrai_dati_documento", description: "Estrae i campi previsti per il tipo di documento, copiando il testo esatto e indicando la pagina. Non converte date e non calcola scadenze.", strict: true,
      input_schema: { type: "object", additionalProperties: false, required: ["id_documento", "versione", "campi"], properties: { id_documento: { type: "string" }, versione: { type: "integer" }, campi: { type: "array", items: { type: "object", additionalProperties: false, required: ["campo", "testo", "pagina"], properties: { campo: { type: "string", enum: ["parti", "oggetto", "data_firma", "decorrenza", "durata", "data_fine", "rinnovo_tacito", "preavviso_disdetta", "luogo_trattamento", "sub_responsabili", "riuso_dati_addestramento", "versione_sistema", "finalita_prevista", "limiti_noti", "sorveglianza_umana", "data_documento", "esito", "firmatari"] }, testo: { type: "string" }, pagina: { type: "integer" } } } } } } },
    { name: "confronta_contenuti_attesi", description: "Confronta il documento con la lista dei contenuti attesi per il suo tipo (nello STATO): per ogni voce presente/assente/non_chiaro, con citazione se presente.", strict: true,
      input_schema: { type: "object", additionalProperties: false, required: ["id_documento", "versione", "voci"], properties: { id_documento: { type: "string" }, versione: { type: "integer" }, voci: { type: "array", items: { type: "object", additionalProperties: false, required: ["id_voce", "esito", "citazione"], properties: { id_voce: { type: "string" }, esito: { type: "string", enum: ["presente", "assente", "non_chiaro"] }, citazione: nullable("string") } } } } } },
  ];
  return [pick("elenca_documenti"), pick("leggi_documento"), ...extra, pick("registra_fatti"), pick("segnala")];
}
