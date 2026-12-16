/**
 * Scadenze dalla politica incidenti (E3, `due.policy`). I termini sono calcolati una volta sola (alla segnalazione e al
 * triage, dalla gravità al triage) e salvati sull'incidente: non si spostano se la gravità scende.
 */
import type { Executor } from '../db/client.js';
import { addBusinessDays, addDuration, HOUR } from '../util/clock.js';
import type { IncidentPolicy, Severity } from './policy.js';

export async function incidentPolicyDue(_db: Executor, _tenantId: string, subject: Record<string, unknown>, key: string): Promise<Date | null> {
  const pick = (f: string) => (subject[f] instanceof Date ? (subject[f] as Date) : null);
  if (key === 'incident.triage') return pick('triageDueAt');
  if (key === 'incident.containment') return pick('containmentDueAt');
  if (key === 'incident.closure') return pick('closureDueAt');
  return null;
}

export function triageDue(p: IncidentPolicy, reportedAt: Date, urgency: string): Date {
  if (urgency === 'yes') return new Date(reportedAt.getTime() + p.triage.yesHours * HOUR);
  if (urgency === 'unknown') return new Date(reportedAt.getTime() + p.triage.unknownHours * HOUR);
  return addBusinessDays(reportedAt, p.triage.noBusinessDays);
}

export function containmentDue(p: IncidentPolicy, detectedAt: Date, sev: Severity): Date | null {
  const d = p.containment[sev];
  return d ? addDuration(detectedAt, d) : null;
}

export function closureDue(p: IncidentPolicy, detectedAt: Date, sev: Severity): Date {
  return new Date(detectedAt.getTime() + p.closureDays[sev] * 24 * HOUR);
}
