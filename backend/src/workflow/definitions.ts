import type { WorkflowDefinitionInput } from './definition-schema.js';
import { incidentV2 } from './definitions-incident.js';
import { VENDOR_DEFINITIONS } from './definitions-vendors.js'; // MVP 2, tappa 2

/**
 * Definizioni di workflow fornite con il prodotto. Sono dati: il seed le scrive nella tabella
 * `workflow_definitions` di ogni tenant e il motore le legge da lì. Per aggiungere un workflow
 * basta aggiungere un oggetto a questo elenco (o inserire una riga nella tabella).
 */

/**
 * Obblighi di base che si chiudono con la decisione di approvazione (doc 04 §2.2, passo 7): la classificazione
 * (BASE-2) e la valutazione del rischio con accettazione del rischio residuo (BASE-3). I gate dei passi
 * precedenti non li richiedono già approvati, altrimenti l'onboarding non potrebbe arrivare alla decisione.
 */
const DECIDED_AT_APPROVAL = ['BASE-2', 'BASE-3'];

const standardDecisionActions = (returnTo: string) => ({
  approve: { transition: 'advance' as const },
  approve_with_conditions: { transition: 'advance' as const, requiresConditions: true },
  restrict_scope: {
    transition: 'advance' as const,
    effects: [{ type: 'set_system' as const, fields: { scopeRestriction: { fromDecision: 'conditions' as const } } }],
  },
  request_integration: { transition: 'return' as const, to: returnTo },
  suspend: {
    transition: 'terminate' as const,
    effects: [{ type: 'set_system' as const, fields: { lifecycleStatus: 'suspended' } }],
  },
});

export const systemOnboarding: WorkflowDefinitionInput = {
  key: 'system_onboarding',
  version: 1,
  name: 'Onboarding impiego AI',
  shortName: 'Onboarding',
  subject: 'system',
  module: 'registry',
  steps: [
    {
      key: 'draft',
      label: 'Bozza',
      kind: 'task',
      taskTitle: 'Creare la bozza del sistema',
      category: 'onboarding',
      assignee: { type: 'system_owner' },
      completeOnStart: true,
    },
    {
      key: 'census',
      label: 'Censimento',
      kind: 'task',
      taskTitle: 'Completare il censimento minimo',
      category: 'onboarding',
      assignee: { type: 'system_owner' },
      allowedRoles: ['caio', 'compliance'],
      onEnter: [{ type: 'set_system', fields: { lifecycleStatus: 'onboarding' } }],
      gate: [
        {
          key: 'minimum_census',
          type: 'system_fields_present',
          label: 'Censimento minimo completo (finalità, owner, tipologia, fornitore, categorie di dati)',
          params: { fields: ['purpose', 'ownerId', 'systemType', 'providerName', 'dataCategories'] },
        },
        {
          key: 'profile_facts_known',
          type: 'profile_facts_known',
          label: 'Profilo di applicabilità senza fatti ignoti (doc 02 §3.3)',
        },
      ],
    },
    {
      key: 'classification',
      label: 'Classificazione',
      kind: 'task',
      taskTitle: 'Proporre ruolo AI Act, categoria AI Act e livello di rischio',
      category: 'classification',
      assignee: { type: 'role', roles: ['compliance'] },
      allowedRoles: ['compliance', 'caio'],
      gate: [{ key: 'classification_proposed', type: 'classification_proposed', label: 'Ruolo AI Act, categoria AI Act e livello di rischio proposti' }],
    },
    {
      key: 'risk_assessment',
      label: 'Valutazione rischio',
      kind: 'task',
      taskTitle: 'Caricare la valutazione del rischio firmata',
      category: 'risk_assessment',
      assignee: { type: 'system_owner' },
      gate: [
        {
          key: 'risk_assessment_signed',
          type: 'evidence_signed_by_owner',
          label: "Valutazione del rischio firmata dall'owner",
          params: { kind: 'EVT-RISK-ASSESSMENT' },
        },
      ],
    },
    {
      key: 'controls_evidence',
      label: 'Controlli e prove',
      kind: 'task',
      taskTitle: 'Collegare le prove ai controlli applicabili',
      category: 'evidence',
      assignee: { type: 'system_owner' },
      dueInDays: 20,
      gate: [
        {
          key: 'all_requirements_evidenced',
          type: 'all_chains_complete',
          label: 'Una prova verificata per ogni obbligo in vigore',
          params: { excludeRequirements: DECIDED_AT_APPROVAL },
        },
      ],
    },
    {
      key: 'opinions',
      label: 'Pareri',
      kind: 'task',
      taskTitle: 'Esprimere il parere di conformità',
      category: 'opinion',
      assignee: { type: 'role', roles: ['compliance'] },
      allowedRoles: ['compliance', 'security'],
      gate: [{ key: 'all_chains_complete', type: 'all_chains_complete', label: 'Tutte le catene di conformità complete', params: { excludeRequirements: DECIDED_AT_APPROVAL } }],
    },
    {
      key: 'approval',
      label: 'Approvazione',
      kind: 'decision',
      taskTitle: "Approvare l'attivazione del sistema",
      category: 'onboarding_approval',
      assignee: { type: 'role', roles: ['caio', 'board'] },
      allowedRoles: ['caio', 'board'],
      segregationFrom: ['risk_assessment'],
      segregationEvidenceKinds: ['EVT-RISK-ASSESSMENT'],
      summaryTitle: "Approvare l'attivazione di {system}",
      consequenceIfIgnored: 'Se non decidi, {system} resta in onboarding e non può essere attivato.',
      gate: [
        { key: 'all_chains_complete', type: 'all_chains_complete', label: 'Tutte le catene di conformità complete', params: { excludeRequirements: DECIDED_AT_APPROVAL } },
        {
          key: 'risk_assessment_signed',
          type: 'evidence_signed_by_owner',
          label: "Valutazione del rischio firmata dall'owner",
          params: { kind: 'EVT-RISK-ASSESSMENT' },
        },
        { key: 'segregation', type: 'segregation_of_duties', label: 'Approvatore diverso da chi ha valutato' },
      ],
      actions: {
        ...standardDecisionActions('controls_evidence'),
        approve: {
          transition: 'advance',
          effects: [
            { type: 'set_system', fields: { aiActClassStatus: 'confirmed', lastReviewDate: { today: true } } },
            { type: 'approve_evidence', kind: 'EVT-RISK-ASSESSMENT' },
            { type: 'approve_evidence', kind: 'EVT-CLASSIFICATION-MEMO' },
          ],
        },
        approve_with_conditions: {
          transition: 'advance',
          requiresConditions: true,
          effects: [
            { type: 'set_system', fields: { aiActClassStatus: 'confirmed', lastReviewDate: { today: true } } },
            { type: 'approve_evidence', kind: 'EVT-RISK-ASSESSMENT' },
            { type: 'approve_evidence', kind: 'EVT-CLASSIFICATION-MEMO' },
          ],
        },
      },
    },
    {
      key: 'activation',
      label: 'Attivazione',
      kind: 'task',
      taskTitle: 'Attivare il sistema in esercizio',
      category: 'activation',
      assignee: { type: 'system_owner' },
      allowedRoles: ['caio'],
    },
  ],
  onComplete: [{ type: 'set_system', fields: { lifecycleStatus: 'active', activationDate: { today: true } } }],
};

export const relevantChange: WorkflowDefinitionInput = {
  key: 'relevant_change',
  version: 1,
  name: 'Modifica rilevante',
  shortName: 'Modifica rilevante',
  subject: 'system',
  module: 'change_management',
  steps: [
    {
      key: 'change_event',
      label: 'Modifica registrata',
      kind: 'task',
      taskTitle: 'Registrare la modifica',
      category: 'change',
      assignee: { type: 'system_owner' },
      completeOnStart: true,
    },
    {
      key: 'impact_check',
      label: 'Verifica impatto',
      kind: 'task',
      taskTitle: "Verificare l'impatto della modifica",
      category: 'change',
      assignee: { type: 'system_owner' },
      allowedRoles: ['compliance', 'caio'],
      dueInDays: 5,
    },
    {
      key: 'risk_reassessment',
      label: 'Rivalutazione rischio',
      kind: 'task',
      taskTitle: 'Rivalutare rischio e classificazione',
      category: 'risk_assessment',
      assignee: { type: 'system_owner' },
      gate: [
        {
          key: 'risk_assessment_updated',
          type: 'evidence_signed_by_owner',
          label: "Valutazione del rischio aggiornata firmata dall'owner",
          params: { kind: 'EVT-RISK-ASSESSMENT', sinceStart: true },
        },
      ],
    },
    {
      key: 'test',
      label: 'Test',
      kind: 'task',
      taskTitle: 'Eseguire i test dopo la modifica',
      category: 'test',
      assignee: { type: 'system_owner' },
      gate: [
        {
          key: 'test_report_after_change',
          type: 'evidence_approved',
          label: 'Report dei test dopo la modifica',
          params: { kind: 'EVT-TEST-REPORT', sinceStart: true },
        },
      ],
    },
    {
      key: 'documents_update',
      label: 'Aggiornamento documenti',
      kind: 'task',
      taskTitle: 'Aggiornare la documentazione del sistema',
      category: 'documents',
      assignee: { type: 'system_owner' },
      checks: [{ key: 'dpia_updated', type: 'evidence_approved', label: 'DPIA aggiornata', params: { kind: 'EVT-DPIA', sinceStart: true } }],
    },
    {
      key: 'new_approval',
      label: 'Nuova approvazione',
      kind: 'decision',
      taskTitle: 'Approvare il rischio residuo dopo la modifica',
      category: 'risk_acceptance',
      assignee: { type: 'role', roles: ['caio'] },
      allowedRoles: ['caio'],
      segregationFrom: ['risk_reassessment'],
      segregationEvidenceKinds: ['EVT-RISK-ASSESSMENT'],
      dueInDays: 7,
      summaryTitle: 'Accettare il rischio residuo di {system}',
      consequenceIfIgnored: 'Se non decidi, {system} opera con una valutazione del rischio non aggiornata.',
      gate: [
        {
          key: 'risk_assessment_updated',
          type: 'evidence_signed_by_owner',
          label: "Valutazione del rischio aggiornata firmata dall'owner",
          params: { kind: 'EVT-RISK-ASSESSMENT', sinceStart: true },
        },
        {
          key: 'test_report_after_change',
          type: 'evidence_approved',
          label: 'Report dei test dopo la modifica',
          params: { kind: 'EVT-TEST-REPORT', sinceStart: true },
        },
        { key: 'segregation', type: 'segregation_of_duties', label: 'Approvatore diverso da chi ha valutato' },
        {
          key: 'dpia_updated',
          type: 'evidence_approved',
          label: 'DPIA aggiornata',
          params: { kind: 'EVT-DPIA', sinceStart: true },
          waivable: true,
          waiverDays: 30,
        },
      ],
      actions: {
        ...standardDecisionActions('documents_update'),
        approve: {
          transition: 'advance',
          effects: [
            { type: 'set_system', fields: { riskLevel: { fromContext: 'proposedRiskLevel' }, lastReviewDate: { today: true } } },
            { type: 'approve_evidence', kind: 'EVT-RISK-ASSESSMENT' },
          ],
        },
        approve_with_conditions: {
          transition: 'advance',
          requiresConditions: true,
          effects: [
            { type: 'set_system', fields: { riskLevel: { fromContext: 'proposedRiskLevel' }, lastReviewDate: { today: true } } },
            { type: 'approve_evidence', kind: 'EVT-RISK-ASSESSMENT' },
          ],
        },
      },
    },
  ],
};

export const incident: WorkflowDefinitionInput = {
  key: 'incident',
  version: 1,
  name: 'Incidente',
  shortName: 'Incidente',
  subject: 'system',
  module: 'incidents',
  noteTemplate: 'rilevato in {detectedInHours} h, contenuto in {containedInHours} h',
  steps: [
    { key: 'report', label: 'Segnalazione', kind: 'task', taskTitle: "Segnalare l'incidente", category: 'incident', assignee: { type: 'system_owner' }, completeOnStart: true },
    { key: 'triage', label: 'Triage', kind: 'task', taskTitle: "Classificare gravità e impatto", category: 'incident', assignee: { type: 'system_owner' }, allowedRoles: ['security', 'caio'], dueInDays: 1 },
    { key: 'containment', label: 'Contenimento', kind: 'task', taskTitle: 'Applicare il contenimento graduato', category: 'incident', assignee: { type: 'system_owner' }, allowedRoles: ['security'], dueInDays: 1 },
    { key: 'escalation', label: 'Escalation', kind: 'task', taskTitle: 'Valutare l’escalation', category: 'incident', assignee: { type: 'role', roles: ['caio'] }, dueInDays: 2 },
    {
      key: 'rca',
      label: 'Analisi delle cause',
      kind: 'task',
      taskTitle: "Validare l'analisi delle cause",
      category: 'rca',
      assignee: { type: 'role', roles: ['caio'] },
      gate: [
        { key: 'root_cause', type: 'context_flag', label: 'Causa dell’evento identificata', params: { field: 'rootCauseIdentified' } },
        { key: 'detection_gap', type: 'context_flag', label: 'Spiegato perché i controlli non l’hanno rilevato', params: { field: 'detectionGapExplained' } },
      ],
    },
    { key: 'capa', label: 'Azioni correttive', kind: 'task', taskTitle: 'Pianificare azioni correttive e preventive', category: 'incident', assignee: { type: 'system_owner' } },
    { key: 'closure', label: 'Verifica di chiusura', kind: 'task', taskTitle: 'Verificare l’efficacia e chiudere', category: 'incident', assignee: { type: 'role', roles: ['auditor'] } },
  ],
};

export const shadowAi: WorkflowDefinitionInput = {
  key: 'shadow_ai',
  version: 1,
  name: 'Usi non autorizzati',
  shortName: 'Usi non autorizzati',
  subject: 'none',
  module: 'shadow_ai',
  steps: [
    { key: 'detection', label: 'Rilevazione', kind: 'task', taskTitle: 'Registrare i casi rilevati', category: 'shadow_ai', assignee: { type: 'role', roles: ['security'] }, completeOnStart: true },
    { key: 'risk', label: 'Valutazione del rischio', kind: 'task', taskTitle: 'Valutare il rischio specifico', category: 'shadow_ai', assignee: { type: 'role', roles: ['compliance'] } },
    { key: 'containment', label: 'Contenimento', kind: 'task', taskTitle: 'Contenere il rischio', category: 'shadow_ai', assignee: { type: 'role', roles: ['security'] } },
    { key: 'need_analysis', label: 'Analisi del bisogno', kind: 'task', taskTitle: 'Analizzare il bisogno non coperto', category: 'shadow_ai', assignee: { type: 'role', roles: ['hr'] } },
    { key: 'alternative', label: 'Alternativa o regolarizzazione', kind: 'task', taskTitle: 'Proporre un’alternativa autorizzata', category: 'shadow_ai', assignee: { type: 'role', roles: ['caio'] } },
    { key: 'monitoring', label: 'Monitoraggio', kind: 'task', taskTitle: 'Monitorare l’adozione', category: 'shadow_ai', assignee: { type: 'role', roles: ['security'] } },
  ],
};

export { incidentV2 };
/** `incident` v1 resta per le istanze già aperte; i nuovi incidenti usano la v2 (versione attiva più alta). */
export const BUILTIN_DEFINITIONS: WorkflowDefinitionInput[] = [systemOnboarding, relevantChange, incident, incidentV2, shadowAi, ...VENDOR_DEFINITIONS];
