/**
 * Presidi (moduli) attivabili per tenant (decisione U12). Registro, classificazione ed evidenze sono il
 * presupposto di tutto e sono sempre attivi; gli altri si attivano uno alla volta. Un presidio non attivo
 * non genera obblighi di compilazione, attività né voci nei numeri.
 */
import { eq } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { tenantModules, users } from '../db/schema.js';
import { BUILTIN_DEFINITIONS } from '../workflow/definitions.js';
import { outboundEnabled } from '../connections/config.js';
import { cachedRead } from '../db/read-cache.js';

/**
 * `governance`: il presidio ha workflow o decisioni che fanno da controllo, oppure porta l'informazione al vertice
 * (report al board, T-86): disattivarlo richiede una seconda persona.
 */
export type ModuleDef = {
  key: string;
  label: string;
  description: string;
  alwaysOn: boolean;
  governance: boolean;
  /**
   * sorv-0.2.1: anche l'ATTIVAZIONE richiede la conferma di una seconda persona (contratto del presidio, S.1). Oggi solo
   * `oversight`: attivarlo fa entrare nello score la componente calcolata dal presidio e apre attività alle persone.
   */
  activationApproval?: boolean;
  /** funzioni servite dal server per il presidio (`GET /modules` → `features`); una funzione se dipende dalla configurazione */
  features?: string[] | (() => string[]);
};

export const MODULES: ModuleDef[] = [
  { key: 'registry', label: 'Registro degli impieghi', description: 'Censimento degli impieghi di AI e workflow di onboarding.', alwaysOn: true, governance: false },
  { key: 'classification', label: 'Classificazione e obblighi', description: 'Ruolo AI Act, categoria e obblighi applicabili calcolati dal catalogo.', alwaysOn: true, governance: false },
  { key: 'evidence', label: 'Controlli e prove', description: 'Catena requisito → controllo → prova → decisione e revisione delle prove.', alwaysOn: true, governance: false },
  { key: 'change_management', label: 'Modifiche rilevanti', description: 'Workflow di modifica rilevante aperto dalle modifiche ai campi rilevanti.', alwaysOn: false, governance: true },
  { key: 'incidents', label: 'Incidenti', description: 'Workflow di gestione degli incidenti.', alwaysOn: false, governance: true },
  {
    key: 'shadow_ai',
    label: 'Usi non autorizzati',
    description: 'Segnalazioni anche anonime degli strumenti AI usati senza autorizzazione: si limita il rischio e si copre il bisogno che rivelano.',
    alwaysOn: false,
    governance: true,
    // shadow-0.1.0 (SH.1): attivarlo apre attività alle persone e un canale di segnalazione: serve una seconda persona
    activationApproval: true,
    features: ['shadow_cases'],
  },
  { key: 'vendors', label: 'Fornitori', description: 'Attività sui fornitori (es. preparazione dei rinnovi).', alwaysOn: false, governance: true },
  { key: 'board_reporting', label: 'Relazione al vertice', description: 'Preparazione, revisione e approvazione della relazione al vertice e delle sue richieste di decisione.', alwaysOn: false, governance: true, features: ['board_reports'] },
  {
    key: 'oversight',
    label: 'Sorveglianza umana',
    description: 'Punti decisionali, controllo umano e dati aggregati mensili.',
    alwaysOn: false,
    governance: true,
    activationApproval: true,
  },
  {
    key: 'assurance',
    label: 'Verifiche indipendenti',
    description: 'Piano annuale, verifiche condotte da persone indipendenti, rilievi e loro chiusura.',
    alwaysOn: false,
    governance: true,
    // audit-0.2.0: come la sorveglianza, l'attivazione passa da una seconda persona (apre attività e cambia gli indicatori)
    activationApproval: true,
  },
  { key: 'people', label: 'Persone e qualificazioni', description: 'Qualificazioni dei ruoli critici (indicatore informativo e scadenze).', alwaysOn: false, governance: false },
  {
    key: 'wizard',
    label: 'Wizard',
    description: 'Nuovi progetti raccontati e inquadrati con schede guidate: proposta d’inquadramento da confermare da Compliance.',
    alwaysOn: false,
    governance: false,
  },
  { key: 'navigator', label: 'Navigator', description: 'Proposte del Navigator (in questo rilascio solo record di esempio).', alwaysOn: false, governance: false },
  // ini-0.1.0 (0045): costi e benefici delle iniziative di AI; misura il valore, non la conformità (fuori dal punteggio)
  { key: 'value', label: 'Iniziative e valore', description: 'Costi e benefici delle iniziative di AI: obiettivo fissato all’approvazione, misura e riesame da persone diverse.', alwaysOn: false, governance: false, features: ['initiatives'] },
  // conf-0.1.0 (0049): confronto interno degli indicatori nel tempo e tra gruppi di impieghi; nessun dato esce
  { key: 'benchmark', label: 'Confronto', description: 'Gli indicatori confrontati nel tempo e tra gruppi di impieghi, mai per persona: nessun dato esce dall’organizzazione.', alwaysOn: false, governance: false, features: ['internal_comparison'] },
  // cul-0.1.0 (0047): esperienze d'uso raccontate (autore nascosto) e risultati AGGREGATI di un questionario esterno (interruttore a parte, acceso solo con il DPO)
  { key: 'culture', label: 'Cultura e adesione', description: 'Esperienze d’uso raccontate dalle persone (senza il nome) e risultati del questionario già sommati per area: misura come le persone vedono gli strumenti AI, mai chi ha fatto che cosa.', alwaysOn: false, governance: false, features: ['experiences', 'survey_import'] },
  // col-0.1.0 (0046): avvisi brevi in uscita verso un canale della chat aziendale; solo notifica, nessuna tutela cambia
  {
    key: 'integrations',
    label: 'Collegamenti con altri sistemi',
    description: 'Avvisi brevi, senza nomi, verso un canale della chat aziendale quando c’è una decisione da prendere o una scadenza vicina. Ogni collegamento lo approva una seconda persona.',
    alwaysOn: false,
    governance: false,
    // l'uscita verso la chat c'è solo se la piattaforma è configurata (OUTBOUND_*)
    features: () => (outboundEnabled() ? ['outbound_chat'] : []),
  },
];

export const MODULE_KEYS = new Set(MODULES.map((m) => m.key));
export function moduleLabel(key: string): string {
  return MODULES.find((m) => m.key === key)?.label ?? key;
}
export const ALWAYS_ON = MODULES.filter((m) => m.alwaysOn).map((m) => m.key);

export async function activeModules(db: Executor, tenantId: string): Promise<Set<string>> {
  const rows = await cachedRead(db, `tenantModules:${tenantId}`, () => db.select().from(tenantModules).where(eq(tenantModules.tenantId, tenantId)));
  const s = new Set(ALWAYS_ON);
  for (const r of rows) if (r.active) s.add(r.module);
  return s;
}

export async function moduleStates(db: Executor, tenantId: string) {
  const rows = await db.select().from(tenantModules).where(eq(tenantModules.tenantId, tenantId));
  const people = rows.some((r) => r.pendingRequestedBy)
    ? await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.tenantId, tenantId))
    : [];
  return MODULES.map((m) => {
    const r = rows.find((x) => x.module === m.key);
    return {
      key: m.key,
      label: m.label,
      description: m.description,
      alwaysOn: m.alwaysOn,
      active: m.alwaysOn || !!r?.active,
      changedAt: r ? r.changedAt.toISOString() : null,
      requiresSecondApproval: m.governance,
      // sorv-0.2.1 (additivo): anche l'attivazione passa da una seconda persona (202 con pendingChange.active = true)
      activationRequiresSecondApproval: !!m.activationApproval,
      // funzioni servite dal server per il presidio (report R.1; `[]` se nessuna)
      features: typeof m.features === 'function' ? m.features() : [...(m.features ?? [])],
      pendingChange:
        r && r.pendingActive !== null && r.pendingActive !== undefined
          ? {
              active: r.pendingActive,
              requestedBy: r.pendingRequestedBy,
              requestedByName: people.find((u) => u.id === r.pendingRequestedBy)?.name ?? null,
              requestedAt: r.pendingRequestedAt ? r.pendingRequestedAt.toISOString() : null,
              rationale: r.pendingRationale,
              taskId: r.pendingTaskId,
            }
          : null,
    };
  });
}

/** Presidio di ciascun workflow, letto dalle definizioni (dato `module` della definizione). */
const DEFINITION_MODULE: Record<string, string> = Object.fromEntries(
  BUILTIN_DEFINITIONS.map((d) => [d.key, (d as { module: string }).module]),
);
export function moduleOfDefinition(key: string): string {
  return DEFINITION_MODULE[key] ?? 'registry';
}

/** Presidio di un'attività fuori workflow, dalla categoria. */
export const CATEGORY_MODULE: Record<string, string> = {
  vendor_renewal: 'vendors',
  // MVP 2, tappa 2: decisioni fuori percorso del presidio Fornitori
  penalty_waiver: 'vendors',
  plan_escalation: 'vendors',
  vendor_new_use: 'vendors',
  board_report: 'board_reporting',
  qualification: 'people',
  classification: 'classification',
  fria_approval: 'classification',
  evidence_review: 'evidence',
  perimeter: 'registry',
  // MVP 2: Sorveglianza umana (attività dei passi, allarme, promemoria dei dati)
  oversight_identify: 'oversight',
  oversight_design: 'oversight',
  oversight_assessment: 'oversight',
  oversight_approval: 'oversight',
  oversight_alarm: 'oversight',
  oversight_metrics: 'oversight',
  // MVP 2: Verifiche indipendenti (piano, passi della verifica, richieste di prove, decisioni sui rilievi)
  audit_plan: 'assurance',
  audit_plan_approval: 'assurance',
  audit_step_independence: 'assurance',
  audit_step_criteria: 'assurance',
  audit_step_fieldwork: 'assurance',
  audit_step_reporting: 'assurance',
  audit_step_follow_up: 'assurance',
  audit_evidence_request: 'assurance',
  audit_finding_decision: 'assurance',
  audit_pertinence_review: 'assurance',
  policy: 'registry',
  // conf-0.1.0: abbassamento o ritiro di un riferimento del confronto
  comparison_reference_lowering: 'benchmark',
};
