import { z } from 'zod';

/**
 * Schema delle definizioni di workflow. Una definizione è un DATO: passi, ruoli ammessi, gate
 * (condizioni con nome valutate dal server), azioni di decisione ed effetti. Aggiungere un workflow
 * significa scrivere una nuova definizione che rispetti questo schema, senza toccare il motore.
 */

export const ROLES = ['caio', 'system_owner', 'compliance', 'security', 'procurement', 'auditor', 'hr', 'board'] as const;
/** `reject`: respingere (es. un possibile uso vietato segnalato dal Wizard: l'uso non si avvia). Non è un'approvazione. */
export const DECISION_ACTIONS = ['approve', 'request_integration', 'approve_with_conditions', 'restrict_scope', 'suspend', 'reject'] as const;
export type DecisionAction = (typeof DECISION_ACTIONS)[number];
/** Azioni con effetto di approvazione: soggette a gate e segregazione (SEC-16). */
export const APPROVAL_ACTIONS: readonly DecisionAction[] = ['approve', 'approve_with_conditions', 'restrict_scope'];

/** MVP 2 (E1): oggetti di cui un percorso può occuparsi. Le definizioni v1 usano `system` e `none`. */
export const SUBJECTS = [
  'system',
  'none',
  'incident',
  'vendor_assessment',
  'vendor_dispute',
  'contract',
  'decision_point',
  'audit_plan',
  'audit_engagement',
  'board_report',
] as const;
export type SubjectType = (typeof SUBJECTS)[number];

/**
 * Riferimento a persone (E2, E9): `system_owner`, `action_owners` (responsabili delle azioni dell'oggetto),
 * `subject:<campo>` (utente scritto in un campo dell'oggetto), `step:<passo>` (chi ha completato il passo),
 * `role:<ruolo>` (tutti gli utenti attivi con quel ruolo: solo nelle notifiche).
 */
export const userRefSchema = z.union([
  z.enum(['assignee', 'system_owner', 'action_owners']),
  z.string().regex(/^(subject:[a-zA-Z0-9_]+|step:[a-z_]+|role:(caio|system_owner|compliance|security|procurement|auditor|hr|board))$/),
]);
export type UserRef = z.infer<typeof userRefSchema>;

/** E5: condizione su un campo dell'oggetto, un fatto del profilo dell'impiego o la modalità del tenant. */
export const simpleWhenSchema = z
  .object({
    subjectField: z.string().optional(),
    systemFact: z.string().optional(),
    tenantMode: z.enum(['light', 'enterprise']).optional(),
    op: z.enum(['eq', 'neq', 'in', 'notIn', 'isTrue', 'isFalse', 'present']),
    value: z.unknown().optional(),
  })
  .refine((w) => [w.subjectField, w.systemFact, w.tenantMode].filter((x) => x !== undefined).length === 1, {
    message: 'when: indicare esattamente uno tra subjectField, systemFact, tenantMode',
  });
export type SimpleWhen = z.infer<typeof simpleWhenSchema>;
/**
 * MVP 2, tappa 2 (C-ENG-05): `when.all[]` combina più condizioni semplici (tutte vere). Serve al rinnovo dei fornitori:
 * «modalità enterprise E fornitore ad alta criticità → decide il board». Le definizioni esistenti non cambiano.
 */
export const whenSchema = z.union([simpleWhenSchema, z.object({ all: z.array(simpleWhenSchema).min(1).max(5) }).strict()]);
export type When = z.infer<typeof whenSchema>;

/** E3: scadenza. Valori negativi = prima del riferimento. `policy` legge il termine dalla politica del tenant. */
export const dueSchema = z.object({
  hours: z.number().int().optional(),
  days: z.number().int().optional(),
  businessDays: z.number().int().optional(),
  policy: z.string().regex(/^[a-z_]+\.[a-zA-Z]+$/).optional(),
  from: z.union([z.literal('step_start'), z.string().regex(/^subject:[a-zA-Z0-9_]+$/)]).default('step_start'),
});
export type DueSpec = z.infer<typeof dueSchema>;

const offsetSchema = z.object({
  hours: z.number().int().positive().optional(),
  days: z.number().int().positive().optional(),
  businessDays: z.number().int().positive().optional(),
});
/** E4: regola di sollecito ed escalation, eseguita dall'orologio delle scadenze (E10). */
export const escalationRuleSchema = z.object({
  at: z.union([
    z.object({ beforeDue: offsetSchema }).strict(),
    z.object({ fractionOfDue: z.number().gt(0).lt(1) }).strict(),
    z.object({ atDue: z.literal(true) }).strict(),
    z.object({ afterDue: offsetSchema }).strict(),
  ]),
  notify: z.array(userRefSchema).default([]),
  raiseLevel: z.number().int().min(1).max(3).optional(),
  urgent: z.boolean().default(false),
});
export type EscalationRule = z.infer<typeof escalationRuleSchema>;
export const escalationSchema = z.union([z.literal('default'), z.literal('hourly'), z.array(escalationRuleSchema)]);

export const conditionSpecSchema = z.object({
  key: z.string().min(1),
  type: z.string().min(1),
  label: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
  /** E5: se `when` è falso la condizione compare come «non richiesta» e non blocca */
  when: whenSchema.optional(),
  /**
   * Condizione "condizionabile" (C): blocca `approve`, ma con `approve_with_conditions`/`restrict_scope`
   * diventa una condizione della decisione con owner e scadenza. Default: rigida (H). Vedi docs/analisi/04-workflow.md §1.2.
   */
  waivable: z.boolean().optional(),
  /** giorni concessi per soddisfare la condizione quando è accettata come condizione della decisione */
  waiverDays: z.number().int().positive().max(90).optional(),
});

const effectValue = z.union([
  z.string(),
  z.null(),
  z.boolean(),
  z.object({ fromContext: z.string() }),
  z.object({ today: z.literal(true) }),
  /** E6: istante corrente del server (mai dal client) */
  z.object({ now: z.literal(true) }),
  /** l'utente che compie l'azione */
  z.object({ actor: z.literal(true) }),
  z.object({ fromDecision: z.enum(['rationale', 'conditions', 'reasonCode']) }),
]);
export type EffectValue = z.infer<typeof effectValue>;

const assigneeBase = z.discriminatedUnion('type', [
  z.object({ type: z.literal('system_owner') }),
  z.object({ type: z.literal('role'), roles: z.array(z.enum(ROLES)).min(1), exclude: z.array(userRefSchema).default([]) }),
  /** E2: utente scritto in un campo dell'oggetto del percorso (es. `incidentManagerId`) */
  z.object({ type: z.literal('subject_user'), field: z.string().min(1) }),
  z.object({ type: z.literal('none') }),
]);
const assigneeSchema = z.union([
  assigneeBase,
  /** E2: la prima opzione la cui condizione è vera (es. modalità enterprise → Auditor) */
  z.object({
    type: z.literal('first_of'),
    options: z.array(z.object({ when: whenSchema.optional(), assignee: assigneeBase })).min(1),
  }),
]);
export type AssigneeSpec = z.infer<typeof assigneeSchema>;

export const effectSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('set_system'),
    fields: z.record(z.string(), effectValue),
  }),
  /** E6: aggiorna l'oggetto del percorso; i campi ammessi sono in elenco chiuso per tipo di oggetto */
  z.object({
    type: z.literal('set_subject'),
    fields: z.record(z.string(), effectValue),
    when: whenSchema.optional(),
  }),
  /** E6: attività di supporto (es. «Scrivere l'analisi») che può chiudere una condizione con nome */
  z.object({
    type: z.literal('create_task'),
    title: z.string().min(1),
    category: z.string().min(1).optional(),
    assignee: assigneeBase,
    resolvesCondition: z.string().optional(),
    due: dueSchema.optional(),
    when: whenSchema.optional(),
  }),
  /** E6: notifica in app (e, con il binario T, e-mail); scrive anche un evento di registro `event` */
  z.object({
    type: z.literal('notify'),
    event: z.string().regex(/^[a-z_]+\.[a-z_]+$/),
    to: z.array(userRefSchema).min(1),
    urgent: z.boolean().default(false),
    when: whenSchema.optional(),
  }),
  /** E6: annulla il percorso (solo da attività fuori percorso o da decisioni) */
  z.object({ type: z.literal('cancel_workflow'), when: whenSchema.optional() }),
  /** E6: avvia un altro percorso sullo stesso oggetto */
  z.object({ type: z.literal('start_workflow'), key: z.string().regex(/^[a-z_]+$/), when: whenSchema.optional() }),
  /**
   * La decisione approva la versione corrente (firmata e non ancora approvata) dell'evidenza del tipo
   * indicato: es. l'approvazione del passo accetta la valutazione del rischio (04-workflow.md §2.2).
   * Chi decide è già escluso per segregazione dagli autori di quell'evidenza.
   */
  z.object({
    type: z.literal('approve_evidence'),
    kind: z.string().min(1),
  }),
]);
export type Effect = z.infer<typeof effectSchema>;

const actionSpecSchema = z.object({
  transition: z.enum(['advance', 'return', 'terminate']),
  to: z.string().optional(),
  requiresConditions: z.boolean().optional(),
  effects: z.array(effectSchema).default([]),
  /**
   * MVP 2, tappa 2 (D15): stato finale del percorso con `terminate`. Default `suspended` (comportamento di MVP 1);
   * `completed` per un rifiuto che chiude il percorso con una decisione (es. «Non adeguata», «Non rinnovare»), con gli
   * effetti di `onComplete`.
   */
  terminateStatus: z.enum(['suspended', 'completed']).optional(),
  /**
   * MVP 2, tappa 2: con `false` le condizioni dichiarate dalla decisione NON diventano attività generiche al
   * responsabile dell'impiego: le gestisce l'oggetto (es. azioni del registro unico con origine la verifica).
   */
  conditionsAsTasks: z.boolean().optional(),
});

export const stepSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  kind: z.enum(['task', 'decision']),
  taskTitle: z.string().min(1),
  category: z.string().min(1),
  assignee: assigneeSchema,
  /** ruoli che possono agire sul passo quando il task non ha assegnatario */
  allowedRoles: z.array(z.enum(ROLES)).default([]),
  dueInDays: z.number().int().positive().default(10),
  completeOnStart: z.boolean().optional(),
  /** condizioni bloccanti per lasciare il passo (task) o per approvare (decisione) */
  gate: z.array(conditionSpecSchema).default([]),
  /** verifiche non bloccanti: se non soddisfatte il passo concluso appare "blocked" (incompleto) */
  checks: z.array(conditionSpecSchema).default([]),
  /** chi ha completato questi passi non può decidere questo passo */
  segregationFrom: z.array(z.string()).default([]),
  /** chi ha caricato evidenze di questi tipi dall'avvio del workflow non può decidere questo passo */
  segregationEvidenceKinds: z.array(z.string()).default([]),
  actions: z.partialRecord(z.enum(DECISION_ACTIONS), actionSpecSchema).optional(),
  onEnter: z.array(effectSchema).default([]),
  summaryTitle: z.string().optional(),
  consequenceIfIgnored: z.string().optional(),
  /** E3: scadenza in ore/giorni/giorni lavorativi o dalla politica del tenant; se presente sostituisce `dueInDays` */
  due: dueSchema.optional(),
  /**
   * E4: solleciti ed escalation. Facoltativo: le definizioni v1 non ne hanno (l'orologio delle scadenze non tocca
   * le attività già esistenti di MVP 1).
   */
  escalation: escalationSchema.optional(),
  /** E9: persone dell'oggetto escluse dalla decisione per segregazione (es. `subject:rcaAuthorId`) */
  segregationFromUsers: z.array(userRefSchema).default([]),
  /** E7: etichette dei pulsanti delle azioni di decisione */
  actionLabels: z.partialRecord(z.enum(DECISION_ACTIONS), z.string().min(1).max(80)).optional(),
  /** categoria dell'attività di decisione per le motivazioni codificate (`reasonCode`) richieste al rinvio */
  requireReasonCodeOn: z.array(z.enum(DECISION_ACTIONS)).default([]),
  /**
   * MVP 2, tappa 2: la segregazione vale per OGNI azione del passo, non solo per le approvazioni (es. chi ha istruito la
   * verifica non può nemmeno dichiararla «Non adeguata»). Default false: le definizioni esistenti non cambiano.
   */
  segregateAllActions: z.boolean().default(false),
});
export type StepDef = z.infer<typeof stepSchema>;

export const workflowDefinitionSchema = z
  .object({
    key: z.string().regex(/^[a-z_]+$/),
    version: z.number().int().positive(),
    name: z.string().min(1),
    shortName: z.string().min(1),
    subject: z.enum(SUBJECTS),
    /** presidio a cui appartiene il workflow (vedi domain/modules.ts) */
    module: z.string().min(1),
    noteTemplate: z.string().optional(),
    steps: z.array(stepSchema).min(1),
    onComplete: z.array(effectSchema).default([]),
  })
  .superRefine((d, ctx) => {
    const keys = new Set(d.steps.map((s) => s.key));
    if (keys.size !== d.steps.length) ctx.addIssue({ code: 'custom', message: 'chiavi di passo duplicate' });
    for (const s of d.steps) {
      if (s.kind === 'decision' && (!s.actions || Object.keys(s.actions).length === 0)) {
        ctx.addIssue({ code: 'custom', message: `il passo decisionale ${s.key} non ha azioni` });
      }
      for (const a of Object.values(s.actions ?? {})) {
        if (a?.transition === 'return' && (!a.to || !keys.has(a.to))) {
          ctx.addIssue({ code: 'custom', message: `azione di ritorno del passo ${s.key} con destinazione non valida` });
        }
      }
      for (const f of s.segregationFrom) {
        if (!keys.has(f)) ctx.addIssue({ code: 'custom', message: `segregationFrom ${f} sconosciuto` });
      }
    }
  });

export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>;
export type WorkflowDefinitionInput = z.input<typeof workflowDefinitionSchema>;
