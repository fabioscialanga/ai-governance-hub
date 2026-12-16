/**
 * Strumenti del modello (modalità intervista del prodotto): `registra_fatti`, `segnala`, `mostra_scheda`,
 * `proponi_impieghi`. Schemi `strict` (tutti i campi obbligatori, `additionalProperties: false`) come in
 * `wizard-eval/src/v31/tools31.ts`, con una differenza (rapporto §4 punto 5): il VALORE di un fatto è un elenco chiuso
 * (`si`, `no`, `non_so` e i valori dei fatti a elenco) invece di booleano/testo libero; il server verifica poi che il
 * valore sia ammesso per QUELLA chiave. Nessuno strumento crea un fatto noto, sceglie la scheda o decide l'esito.
 */
import { z } from 'zod';
import type { Bank } from '../bank.js';
import { ART5_LETTERS, P1_VALUES, P2_VALUES, P3_VALUES, WIZARD_FACT_MAP } from '../facts.js';

export const SIGNAL_KINDS = [
  'minimisation',
  'contradiction',
  'possible_prohibited_practice',
  'possibly_not_ai',
  'multiple_use_cases',
  'instructions_in_chat',
  'out_of_scope_request',
  'personal_data_in_chat',
] as const;

/** Chiavi che il modello può proporre: quelle chieste da una scheda (righe a voci chiuse), esclusi usi vietati,
 *  punti dell'Allegato III (li deduce la piattaforma), date, fatti interni e le domande sulle persone (in `osservabili`). */
export function modelKeys(bank: Bank): string[] {
  const out = new Set<string>();
  for (const c of bank.cards) {
    for (const r of c.rows) {
      if (r.input !== 'choice' || r.list) continue;
      for (const k of r.facts) {
        const d = WIZARD_FACT_MAP.get(k);
        if (!d || d.internal || d.type === 'date' || d.type === 'enumArray') continue;
        if (k.startsWith('usecase.art5.') || k.startsWith('usecase.annexIII.') || k.startsWith('osservabile.')) continue;
        out.add(k);
      }
    }
  }
  return [...out].sort();
}

/** Valori ammessi (elenco chiuso unico); il server li traduce e controlla per chiave. */
export function valueTokens(keys: string[]): string[] {
  const out = new Set<string>(['si', 'no', 'non_so']);
  for (const k of keys) for (const v of WIZARD_FACT_MAP.get(k)?.values ?? []) out.add(v);
  return [...out];
}

/**
 * Proposte «al ribasso» (T-119, T-120): valori che, se scelti, tolgono o riducono obblighi o verifiche. Il modello non
 * le può suggerire: la persona le sceglie da sola, senza evidenza, oppure risponde «non so».
 */
const DOWNWARD_WHEN_TRUE = new Set(['usecase.rulesOnlyHumanDefined', 'usecase.existingLegalBasis', 'usecase.vendorAlreadyAssessed']);
const DOWNWARD_ENUM: Record<string, (v: string) => boolean> = {
  'usecase.art63Condition': (v) => v !== 'none',
  'usecase.office': (v) => ['tecnica', 'amministrazione', 'altro'].includes(v),
};
export const DOWNWARD_LIST: Record<string, string[]> = {
  'osservabile.p1': ['macchine', 'reti', 'nessuno'],
  'osservabile.p2': ['aggregato'],
  'osservabile.p3': ['informazione'],
};
export function isDownward(key: string, value: unknown): boolean {
  if (value === null) return false; // «non so» è prudente
  if (typeof value === 'boolean') return DOWNWARD_WHEN_TRUE.has(key) ? value : !value;
  if (typeof value === 'string') return DOWNWARD_ENUM[key]?.(value) ?? false;
  return false;
}

/**
 * 0.8.2: valori che possono ridurre obblighi in modo indiretto ma che il racconto spesso dice davvero («prodotto di un
 * fornitore», «è un'idea»): si possono suggerire, ma se la persona li conferma Compliance lo vede come segnale.
 */
export function isSoftReducing(key: string, value: unknown): boolean {
  return (key === 'usecase.developedBy' && value === 'vendor_product') || (key === 'usecase.stage' && value === 'idea');
}

/** Valore del modello → valore del fatto (null = ignoto); undefined = non ammesso per quella chiave. */
export function toFactValue(key: string, token: string): unknown {
  const d = WIZARD_FACT_MAP.get(key);
  if (!d) return undefined;
  if (token === 'non_so') return null;
  if (d.type === 'boolean') return token === 'si' ? true : token === 'no' ? false : undefined;
  if (d.type === 'enum') return (d.values ?? []).includes(token) ? token : undefined;
  return undefined;
}

const obj = (props: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(props), properties: props });
const S = { type: 'string' };
const tool = (name: string, description: string, props: Record<string, unknown>) => ({ name, description, strict: true, input_schema: obj(props) });
const cit = obj({ testo: S, id_messaggio: S });

const TOOL_CACHE = new WeakMap<Bank, unknown[]>();
export function toolsFor(bank: Bank): unknown[] {
  const hit = TOOL_CACHE.get(bank);
  if (hit) return hit;
  const keys = modelKeys(bank);
  const tools = [
    tool(
      'registra_fatti',
      "Propone fatti o voci delle tre domande sulle persone ricavati da un messaggio, ciascuno con la frase esatta copiata dal messaggio. Valori solo dall'elenco. Restano da confermare dalla persona. Restituisce solo l'esito della registrazione; lo STATO arriva a parte.",
      {
        impiego_id: S,
        fatti: { type: 'array', items: obj({ chiave: { type: 'string', enum: keys }, valore: { type: 'string', enum: valueTokens(keys) }, citazione: S, id_messaggio: S }) },
        osservabili: {
          type: 'array',
          items: obj({
            p1: { type: 'array', items: { type: 'string', enum: P1_VALUES.filter((x) => x !== 'nessuno') } },
            p2: { type: 'array', items: { type: 'string', enum: P2_VALUES } },
            p3: { type: 'array', items: { type: 'string', enum: P3_VALUES } },
            citazione: S,
            id_messaggio: S,
          }),
        },
      },
    ),
    tool('segnala', 'Registra un segnale per Compliance: un tipo dall’elenco e le frasi esatte dei messaggi della persona. Per un possibile uso vietato indica le lettere dell’art. 5 (anche vuote). Nessun commento libero.', {
      tipo: { type: 'string', enum: [...SIGNAL_KINDS] },
      impiego_id: S,
      citazioni: { type: 'array', items: cit },
      lettere: { type: 'array', items: { type: 'string', enum: [...ART5_LETTERS] } },
    }),
    tool('mostra_scheda', 'Presenta la scheda già scelta dalla piattaforma per l’impiego, collegandola al racconto con la frase esatta del messaggio della persona che la riguarda (la piattaforma la mostra come «Dal tuo racconto: …»).', {
      impiego_id: S,
      citazione: S,
      id_messaggio: S,
    }),
    tool('proponi_impieghi', 'Propone di separare il progetto in più usi con finalità, persone o decisioni diverse. Decide la persona.', {
      impieghi: { type: 'array', items: obj({ titolo: S, finalita: S, citazione: S, id_messaggio: S }) },
    }),
  ];
  TOOL_CACHE.set(bank, tools);
  return tools;
}

// ------------------------------------------------------------------ validazione degli argomenti (anche con strict)

const zCit = z.object({ testo: z.string().max(2000), id_messaggio: z.string().max(20) }).strict();
export const ToolInput = {
  registra_fatti: z
    .object({
      impiego_id: z.string().max(10),
      fatti: z.array(z.object({ chiave: z.string().max(80), valore: z.string().max(60), citazione: z.string().max(2000), id_messaggio: z.string().max(20) }).strict()).max(40),
      osservabili: z
        .array(z.object({ p1: z.array(z.string()).max(15), p2: z.array(z.string()).max(15), p3: z.array(z.string()).max(20), citazione: z.string().max(2000), id_messaggio: z.string().max(20) }).strict())
        .max(10),
    })
    .strict(),
  // «nota» (versione 0.8.0) è tollerata per compatibilità ma IGNORATA: nessun testo libero del modello a Compliance (T-122)
  segnala: z
    .object({ tipo: z.enum(SIGNAL_KINDS), impiego_id: z.string().max(10), citazioni: z.array(zCit).max(10), lettere: z.array(z.enum(ART5_LETTERS)).max(10), nota: z.string().max(2000).optional() })
    .strict(),
  // «collegamento» (0.8.0) tollerato e IGNORATO: la frase sopra la scheda la compone il server da una citazione (T-121)
  mostra_scheda: z.object({ impiego_id: z.string().max(10), citazione: z.string().max(2000).optional(), id_messaggio: z.string().max(20).optional(), collegamento: z.string().max(2000).optional() }).strict(),
  proponi_impieghi: z
    .object({ impieghi: z.array(z.object({ titolo: z.string().max(500), finalita: z.string().max(1000), citazione: z.string().max(2000), id_messaggio: z.string().max(20) }).strict()).max(8) })
    .strict(),
} as const;
export type ToolName = keyof typeof ToolInput;
