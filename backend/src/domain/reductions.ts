/**
 * T-202/T-203 (audit-0.9.0): categorie di attività di decisione che possono RIDURRE la tutela (abbassare la gravità,
 * dichiarare non dovuta una comunicazione, «non è un incidente», revocare o alleggerire una misura, confermare un
 * contenimento, approvare una prova, rinunciare a una penale, proseguire un piano di rientro in escalation). Le regole
 * stanno nel punto unico (`policy.ts`, `DECISION_RULES`); qui solo l'elenco, letto anche dalla vista delle decisioni di
 * riserva del vertice (`GET /audit/board-decisions`, tipo `protection_reduction`) senza dipendenze circolari.
 */
export const REDUCTION_CATEGORIES = [
  'severity_downgrade',
  'obligation_exclusion',
  'incident_not_incident',
  'containment_ratification',
  'containment_confirmation',
  'evidence_review',
  'penalty_waiver',
  'plan_escalation',
  'action_postponement',
  'action_review',
  'comparison_reference_lowering',
] as const;
export type ReductionCategory = (typeof REDUCTION_CATEGORIES)[number];
