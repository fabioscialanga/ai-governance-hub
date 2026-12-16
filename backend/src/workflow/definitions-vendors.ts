import type { WorkflowDefinitionInput } from './definition-schema.js';

/**
 * Percorsi del presidio Fornitori (`docs/analisi/09-mvp2/03-fornitori.md` §3). Scostamenti dalla specifica, tutti
 * prudenziali e annotati:
 * - `segregateAllActions`: chi ha istruito o gestisce il rapporto non può nemmeno rifiutare o rimandare (SoD-VEN-1/2/5);
 * - `reject` chiude il percorso come «completato con la decisione» (`terminateStatus: completed`), non sospeso (D15);
 * - le condizioni di «adeguata con condizioni» diventano azioni del registro unico (`conditionsAsTasks: false`);
 * - rinnovo: in enterprise decide il board solo per i fornitori ad alta criticità (`when.all`, C-ENG-05); altrimenti il
 *   CAIO, escluso chi gestisce il rapporto;
 * - il passo «Contestazione» lo può completare solo Procurement (tabella §5: «Contestare … — CAIO no»).
 */
export const vendorAssessment: WorkflowDefinitionInput = {
  key: 'vendor_assessment',
  // v2 (0.9.1, T-145): chi ha istruito la verifica (risposte, verificabilità, dimensioni, prova) non decide
  version: 2,
  module: 'vendors',
  name: 'Verifica del fornitore per un impiego',
  shortName: 'Verifica fornitore',
  subject: 'vendor_assessment',
  noteTemplate: '{vendorName} × {systemName}',
  steps: [
    { key: 'scope', label: 'Avvio', kind: 'task', taskTitle: 'Avviare la verifica', category: 'vendor', assignee: { type: 'none' }, completeOnStart: true },
    {
      key: 'questionnaire',
      label: 'Raccolta delle risposte',
      kind: 'task',
      taskTitle: 'Raccogliere le risposte del fornitore con i documenti',
      category: 'vendor_assessment',
      assignee: { type: 'subject_user', field: 'assessorId' },
      allowedRoles: ['procurement', 'caio'],
      due: { businessDays: 20, from: 'step_start' },
      escalation: 'default',
      onEnter: [{ type: 'set_subject', fields: { status: 'draft' } }],
      gate: [
        { key: 'answers_complete', type: 'vendor_answers_complete', label: 'Ogni domanda pertinente ha una risposta (anche «nessuna risposta»)' },
        { key: 'verifiability', type: 'subject_fields_present', label: 'Indicato quanto possiamo verificare la soluzione', params: { fields: ['verifiabilityLevel'] } },
        { key: 'own_test', type: 'vendor_own_test_valid', label: 'Prova su nostri casi reali, con criteri fissati prima dei risultati', when: { subjectField: 'affectsPersonsOrHighRisk', op: 'isTrue' } },
      ],
    },
    {
      key: 'opinions',
      label: 'Pareri',
      kind: 'task',
      taskTitle: 'Dare il parere di sicurezza sulla soluzione',
      category: 'opinion',
      assignee: { type: 'role', roles: ['security'] },
      allowedRoles: ['security'],
      due: { businessDays: 10, from: 'step_start' },
      onEnter: [
        { type: 'set_subject', fields: { status: 'in_review' } },
        {
          type: 'create_task',
          title: 'Dare il parere privacy sul fornitore',
          category: 'opinion',
          assignee: { type: 'role', roles: ['compliance'] },
          resolvesCondition: 'dpo_opinion',
          due: { businessDays: 10 },
          when: { subjectField: 'personalData', op: 'isTrue' },
        },
      ],
      gate: [
        { key: 'security_opinion', type: 'opinion_present', label: 'Parere di Security', params: { role: 'security' } },
        { key: 'dpo_opinion', type: 'opinion_present', label: 'Parere del DPO', params: { role: 'compliance', dpo: true }, when: { subjectField: 'personalData', op: 'isTrue' } },
      ],
    },
    {
      key: 'decision',
      label: 'Decisione',
      kind: 'decision',
      taskTitle: 'Decidere se la soluzione è adeguata per questo impiego',
      category: 'vendor_assessment_decision',
      assignee: {
        type: 'first_of',
        options: [
          { when: { subjectField: 'vendorCriticality', op: 'eq', value: 'high' }, assignee: { type: 'role', roles: ['board', 'caio'], exclude: ['system_owner', 'subject:assessorId'] } },
          { assignee: { type: 'role', roles: ['caio', 'board'], exclude: ['system_owner', 'subject:assessorId'] } },
        ],
      },
      allowedRoles: ['caio', 'board'],
      segregationFromUsers: ['subject:assessorId', 'subject:instructorIds', 'system_owner'],
      segregateAllActions: true,
      due: { businessDays: 10, from: 'step_start' },
      escalation: 'default',
      summaryTitle: 'Decidere se {vendorName} è adeguato per {systemName}',
      consequenceIfIgnored: 'Se non decidi, {systemName} usa una soluzione non verificata per il suo impiego.',
      actionLabels: {
        approve: 'Adeguata per questo impiego',
        approve_with_conditions: 'Adeguata con condizioni',
        restrict_scope: 'Adeguata solo per alcuni usi',
        reject: 'Non adeguata',
        request_integration: 'Rimanda alla raccolta',
      },
      gate: [
        { key: 'legal_documents', type: 'vendor_legal_documents_provided', label: 'Documenti dovuti per legge consegnati' },
        { key: 'verifiable_for_persons', type: 'vendor_verifiability_not_none', label: 'Per un impiego che incide su persone serve almeno un livello di verificabilità', when: { subjectField: 'affectsPersons', op: 'isTrue' } },
        { key: 'own_test', type: 'vendor_own_test_valid', label: 'Prova su nostri casi reali con criteri fissati prima', when: { subjectField: 'affectsPersonsOrHighRisk', op: 'isTrue' } },
        { key: 'dimension_gaps', type: 'vendor_no_inadequate_dimension', label: 'Nessuna dimensione giudicata inadeguata', waivable: true, waiverDays: 90 },
        { key: 'segregation', type: 'segregation_of_duties', label: 'Chi decide non ha istruito la verifica né è responsabile dell’impiego' },
      ],
      actions: {
        approve: { transition: 'advance', effects: [{ type: 'set_subject', fields: { outcome: 'fit', status: 'decided' } }] },
        approve_with_conditions: { transition: 'advance', requiresConditions: true, conditionsAsTasks: false, effects: [{ type: 'set_subject', fields: { outcome: 'fit_with_conditions', status: 'decided' } }] },
        restrict_scope: { transition: 'advance', requiresConditions: true, conditionsAsTasks: false, effects: [{ type: 'set_subject', fields: { outcome: 'fit_for_limited_uses', allowedUses: { fromDecision: 'conditions' }, status: 'decided' } }] },
        reject: { transition: 'terminate', terminateStatus: 'completed', effects: [{ type: 'set_subject', fields: { outcome: 'not_fit', status: 'decided' } }] },
        request_integration: { transition: 'return', to: 'questionnaire' },
      },
    },
  ],
  onComplete: [{ type: 'notify', event: 'vendor.assessed', to: ['subject:assessorId', 'system_owner'] }],
};

export const vendorDispute: WorkflowDefinitionInput = {
  key: 'vendor_dispute',
  version: 1,
  module: 'vendors',
  name: 'Contestazione al fornitore',
  shortName: 'Contestazione',
  subject: 'vendor_dispute',
  noteTemplate: '{vendorName} · {clauseLabel}',
  steps: [
    { key: 'breach', label: 'Violazione rilevata', kind: 'task', taskTitle: 'Registrare la violazione', category: 'vendor', assignee: { type: 'none' }, completeOnStart: true },
    {
      key: 'contest',
      label: 'Contestazione',
      kind: 'task',
      taskTitle: 'Inviare la contestazione al fornitore entro il termine',
      category: 'vendor_dispute',
      assignee: { type: 'subject_user', field: 'relationshipOwnerId' },
      allowedRoles: ['procurement'],
      due: { from: 'subject:contestDeadlineAt' },
      escalation: [
        { at: { beforeDue: { businessDays: 5 } }, notify: ['assignee'] },
        { at: { beforeDue: { businessDays: 2 } }, notify: ['assignee', 'role:caio'], urgent: true },
        { at: { atDue: true }, notify: ['assignee', 'role:caio'], raiseLevel: 1 },
      ],
      gate: [
        { key: 'five_elements', type: 'dispute_five_elements', label: 'Fatto, prove, clausola, effetto e richiesta compilati' },
        { key: 'own_evidence', type: 'dispute_own_evidence', label: 'Almeno una prova non proveniente dal solo rendiconto del fornitore' },
        { key: 'sent', type: 'subject_fields_present', label: 'Invio registrato con data e canale', params: { fields: ['sentAt', 'sentChannel'] } },
      ],
      checks: [{ key: 'sent_in_time', type: 'dispute_sent_in_time', label: 'Inviata entro il termine contrattuale' }],
    },
    {
      key: 'reply',
      label: 'Risposta del fornitore',
      kind: 'task',
      taskTitle: 'Registrare la risposta del fornitore',
      category: 'vendor_dispute',
      assignee: { type: 'subject_user', field: 'relationshipOwnerId' },
      allowedRoles: ['procurement'],
      due: { from: 'subject:requestDueDateAt' },
      gate: [{ key: 'reply_or_expired', type: 'dispute_reply_or_expired', label: 'Risposta registrata, o termine di risposta scaduto' }],
    },
    {
      key: 'remedy',
      label: 'Rimedio',
      kind: 'task',
      taskTitle: 'Decidere penale e piano di rientro',
      category: 'vendor_dispute',
      assignee: { type: 'subject_user', field: 'relationshipOwnerId' },
      allowedRoles: ['procurement'],
      due: { businessDays: 10, from: 'step_start' },
      gate: [
        { key: 'penalty_decided', type: 'dispute_penalty_decided', label: 'Penale applicata, o rinuncia approvata dal CAIO', when: { subjectField: 'penaltyProvided', op: 'isTrue' } },
        { key: 'plan_terms', type: 'remediation_plan_terms_locked', label: 'Piano di rientro con termine finale e proroghe massime fissati', when: { subjectField: 'planRequested', op: 'isTrue' } },
      ],
    },
    {
      key: 'outcome',
      label: 'Esito',
      kind: 'decision',
      taskTitle: 'Decidere l’esito: rientro verificato, nuovi rimedi o uscita',
      category: 'vendor_dispute_outcome',
      assignee: { type: 'role', roles: ['caio'], exclude: ['subject:relationshipOwnerId'] },
      allowedRoles: ['caio', 'board'],
      segregationFromUsers: ['subject:relationshipOwnerId'],
      segregateAllActions: true,
      due: { from: 'subject:planFinalDueDateAt', days: 10 },
      escalation: 'default',
      onEnter: [{ type: 'set_subject', fields: { status: 'remedy_decided' } }],
      summaryTitle: 'Decidere l’esito della contestazione a {vendorName}',
      consequenceIfIgnored: 'Se non decidi, l’inadempimento del fornitore resta senza seguito e il livello concordato perde valore.',
      actionLabels: { approve: 'Rientro verificato: chiudi', request_integration: 'Servono altri rimedi', restrict_scope: 'Limita l’uso del fornitore', reject: 'Avvia l’uscita' },
      gate: [
        { key: 'return_verified', type: 'actions_verified_effective', label: 'Azioni del piano verificate con nostre misure da chi non gestisce il rapporto', params: { origin: 'vendor_dispute' }, when: { subjectField: 'planRequested', op: 'isTrue' } },
        { key: 'segregation', type: 'segregation_of_duties', label: 'Chi decide non gestisce il rapporto con il fornitore' },
      ],
      actions: {
        approve: { transition: 'advance', effects: [{ type: 'set_subject', fields: { status: 'closed' } }] },
        request_integration: { transition: 'return', to: 'remedy' },
        restrict_scope: { transition: 'advance', requiresConditions: true, conditionsAsTasks: false, effects: [{ type: 'set_subject', fields: { status: 'closed', outcomeNote: { fromDecision: 'conditions' } } }] },
        reject: { transition: 'terminate', terminateStatus: 'completed', effects: [{ type: 'set_subject', fields: { status: 'escalated', vendorStatus: 'exiting' } }] },
      },
    },
  ],
};

export const vendorRenewal: WorkflowDefinitionInput = {
  key: 'vendor_renewal',
  // v2 (0.9.1, T-145): chi ha scritto il fascicolo (proposta, piano d'uscita) non decide
  version: 2,
  module: 'vendors',
  name: 'Rinnovo del contratto',
  shortName: 'Rinnovo',
  subject: 'contract',
  noteTemplate: '{vendorName} · riferimento {renewalReferenceDate}',
  steps: [
    { key: 'start', label: 'Avvio', kind: 'task', taskTitle: 'Avviare la preparazione del rinnovo', category: 'vendor_renewal', assignee: { type: 'none' }, completeOnStart: true },
    {
      key: 'dossier',
      label: 'Fascicolo',
      kind: 'task',
      taskTitle: 'Preparare il fascicolo del rinnovo: storico, misure, alternative',
      category: 'vendor_renewal',
      assignee: { type: 'subject_user', field: 'relationshipOwnerId' },
      allowedRoles: ['procurement', 'caio'],
      due: { from: 'subject:renewalPrepDueAt' },
      escalation: 'default',
      gate: [
        { key: 'sla_history', type: 'renewal_sla_history', label: 'Storico dei livelli con nostre misure per almeno 6 mesi (o tutta la durata)' },
        { key: 'alternatives', type: 'renewal_alternatives', label: 'Almeno un’alternativa valutata, o assenza motivata' },
        { key: 'exit_plan', type: 'exit_plan_recent', label: 'Piano d’uscita riesaminato negli ultimi 12 mesi' },
        { key: 'non_waivable', type: 'renewal_non_waivable_checked', label: 'Verificati sulla proposta i cinque requisiti non cedibili' },
      ],
    },
    {
      key: 'opinions',
      label: 'Pareri',
      kind: 'task',
      taskTitle: 'Dare il parere di sicurezza sul rinnovo',
      category: 'opinion',
      assignee: { type: 'role', roles: ['security'] },
      allowedRoles: ['security'],
      due: { businessDays: 10, from: 'step_start' },
      onEnter: [
        { type: 'create_task', title: 'Dare il parere sul rinnovo per il tuo sistema', category: 'opinion', assignee: { type: 'system_owner' }, resolvesCondition: 'owners_opinion', due: { businessDays: 10 } },
        { type: 'create_task', title: 'Dare il parere privacy sul rinnovo', category: 'opinion', assignee: { type: 'role', roles: ['compliance'] }, resolvesCondition: 'dpo_opinion', due: { businessDays: 10 }, when: { subjectField: 'personalData', op: 'isTrue' } },
      ],
      gate: [
        { key: 'security_opinion', type: 'opinion_present', label: 'Parere di Security', params: { role: 'security' } },
        { key: 'owners_opinion', type: 'opinion_present', label: 'Parere dei responsabili degli impieghi serviti', params: { role: 'system_owner', all: true } },
        { key: 'dpo_opinion', type: 'opinion_present', label: 'Parere del DPO', params: { role: 'compliance', dpo: true }, when: { subjectField: 'personalData', op: 'isTrue' } },
      ],
    },
    {
      key: 'decision',
      label: 'Decisione',
      kind: 'decision',
      taskTitle: 'Decidere il rinnovo',
      category: 'vendor_renewal',
      assignee: {
        type: 'first_of',
        options: [
          {
            when: { all: [{ tenantMode: 'enterprise', op: 'eq', value: 'enterprise' }, { subjectField: 'vendorCriticality', op: 'eq', value: 'high' }] },
            assignee: { type: 'role', roles: ['board'], exclude: ['subject:relationshipOwnerId'] },
          },
          { assignee: { type: 'role', roles: ['caio', 'board'], exclude: ['subject:relationshipOwnerId'] } },
        ],
      },
      allowedRoles: ['caio', 'board'],
      segregationFrom: ['dossier'],
      segregationFromUsers: ['subject:relationshipOwnerId', 'subject:instructorIds'],
      segregateAllActions: true,
      due: { from: 'subject:renewalReferenceDateAt' },
      escalation: [
        { at: { beforeDue: { days: 90 } }, notify: ['assignee', 'role:caio'], raiseLevel: 2 },
        { at: { beforeDue: { days: 30 } }, notify: ['assignee', 'role:caio', 'role:board'], urgent: true },
      ],
      summaryTitle: 'Decidere il rinnovo con {vendorName}',
      consequenceIfIgnored: 'Se non decidi, il contratto arriva a scadenza senza una scelta: rinnovo alle condizioni del fornitore o interruzione non preparata.',
      actionLabels: { approve: 'Rinnova', approve_with_conditions: 'Rinnova a condizioni', request_integration: 'Rimanda al fascicolo', reject: 'Non rinnovare: avvia l’uscita' },
      gate: [
        { key: 'non_waivable_present', type: 'renewal_non_waivable_present', label: 'I cinque requisiti non cedibili sono nella proposta', waivable: true, waiverDays: 60 },
        { key: 'assessments_current', type: 'renewal_assessments_current', label: 'Verifica per impiego aggiornata per ogni impiego servito', waivable: true, waiverDays: 60 },
        { key: 'segregation', type: 'segregation_of_duties', label: 'Chi decide non ha preparato il fascicolo' },
      ],
      actions: {
        approve: { transition: 'advance', effects: [{ type: 'set_subject', fields: { status: 'renewed' } }] },
        approve_with_conditions: { transition: 'advance', requiresConditions: true, conditionsAsTasks: false, effects: [{ type: 'set_subject', fields: { status: 'renewed' } }] },
        request_integration: { transition: 'return', to: 'dossier' },
        reject: { transition: 'terminate', terminateStatus: 'completed', effects: [{ type: 'set_subject', fields: { status: 'terminated', vendorStatus: 'exiting' } }] },
      },
    },
  ],
};

export const VENDOR_DEFINITIONS: WorkflowDefinitionInput[] = [vendorAssessment, vendorDispute, vendorRenewal];
