/**
 * Politica incidenti del tenant (A.6, `01` §2.1). Sono termini interni dell'organizzazione, non termini di legge.
 * Finché il tenant non approva una versione valgono i valori predefiniti, con l'avviso «non ancora approvata».
 */
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Executor } from '../db/client.js';
import { tenantPolicies } from '../db/schema-mvp2.js';

export const SEVERITIES = ['s1', 's2', 's3', 's4'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const LEVELS = ['none', 'c0', 'c1', 'c2', 'c3', 'c4', 'c5'] as const;
export type Level = (typeof LEVELS)[number];

const due = z.object({ hours: z.number().int().positive().max(24 * 60).optional(), businessDays: z.number().int().positive().max(60).optional() }).strict()
  .refine((d) => (d.hours ? 1 : 0) + (d.businessDays ? 1 : 0) === 1, { message: 'indicare ore oppure giorni lavorativi' });
const perSev = <T extends z.ZodTypeAny>(t: T) => z.object({ s1: t, s2: t, s3: t, s4: t }).strict();

export const policyContentSchema = z
  .object({
    triage: z.object({ yesHours: z.number().int().min(1).max(72), unknownHours: z.number().int().min(1).max(72), noBusinessDays: z.number().int().min(1).max(10) }).strict(),
    containment: perSev(due.nullable()),
    minContainmentLevel: perSev(z.enum(LEVELS)),
    closureDays: perSev(z.number().int().min(1).max(365)),
    containmentSecondPerson: perSev(z.boolean()),
    observationDays: perSev(z.number().int().min(0).max(180)),
    autoEscalationAtHalfClosure: perSev(z.boolean()),
    art26_5InternalHours: z.number().int().min(1).max(168),
    art34InternalHours: z.number().int().min(1).max(168),
    obligationsStepHours: z.number().int().min(1).max(168),
  })
  .strict();
export type IncidentPolicy = z.infer<typeof policyContentSchema>;

export const DEFAULT_INCIDENT_POLICY: IncidentPolicy = {
  triage: { yesHours: 2, unknownHours: 8, noBusinessDays: 1 },
  containment: { s1: { hours: 8 }, s2: { hours: 24 }, s3: { businessDays: 5 }, s4: null },
  minContainmentLevel: { s1: 'c2', s2: 'c1', s3: 'c0', s4: 'none' },
  closureDays: { s1: 30, s2: 45, s3: 60, s4: 90 },
  containmentSecondPerson: { s1: true, s2: true, s3: false, s4: false },
  observationDays: { s1: 30, s2: 30, s3: 14, s4: 0 },
  autoEscalationAtHalfClosure: { s1: true, s2: true, s3: true, s4: false },
  art26_5InternalHours: 24,
  art34InternalHours: 72,
  obligationsStepHours: 24,
};

export type PolicyInUse = { version: number; content: IncidentPolicy; source: 'approved' | 'default' };

export async function incidentPolicy(db: Executor, tenantId: string): Promise<PolicyInUse> {
  const [row] = await db
    .select()
    .from(tenantPolicies)
    .where(and(eq(tenantPolicies.tenantId, tenantId), eq(tenantPolicies.kind, 'incident'), eq(tenantPolicies.status, 'active')))
    .orderBy(desc(tenantPolicies.version))
    .limit(1);
  if (!row) return { version: 0, content: DEFAULT_INCIDENT_POLICY, source: 'default' };
  const parsed = policyContentSchema.safeParse(row.content);
  return { version: row.version, content: parsed.success ? parsed.data : DEFAULT_INCIDENT_POLICY, source: 'approved' };
}

/** Politica con cui è nato un incidente (le istanze aperte conservano la loro versione). */
export async function incidentPolicyVersion(db: Executor, tenantId: string, version: number): Promise<IncidentPolicy> {
  if (version <= 0) return DEFAULT_INCIDENT_POLICY;
  const [row] = await db
    .select()
    .from(tenantPolicies)
    .where(and(eq(tenantPolicies.tenantId, tenantId), eq(tenantPolicies.kind, 'incident'), eq(tenantPolicies.version, version)));
  const parsed = row ? policyContentSchema.safeParse(row.content) : null;
  return parsed?.success ? parsed.data : DEFAULT_INCIDENT_POLICY;
}

const levelRank = (l: Level) => LEVELS.indexOf(l);
type DueLike = { hours?: number; businessDays?: number } | null;
/**
 * T-110: un termine in giorni lavorativi non ha una durata fissa (un giorno lavorativo dal venerdì sera vale 72 ore, con
 * le festività anche di più). Si confronta il caso PEGGIORE del nuovo termine con il caso MIGLIORE del vecchio: nel
 * dubbio è un allentamento. Con la stessa unità si confrontano direttamente i numeri.
 */
const minHours = (d: DueLike) => (!d ? Number.POSITIVE_INFINITY : d.hours ?? (d.businessDays ?? 0) * 24);
const maxHours = (d: DueLike) => {
  if (!d) return Number.POSITIVE_INFINITY;
  if (d.hours) return d.hours;
  const n = d.businessDays ?? 0;
  // ogni giorno lavorativo può valere 24 h; ogni fine settimana attraversato aggiunge 48 h; margine di una festività (24 h)
  return n * 24 + 48 * Math.ceil(n / 5) + 24;
};
function dueLonger(from: DueLike, to: DueLike): boolean {
  if (!to) return !!from; // togliere il termine è sempre un allentamento
  if (!from) return false;
  if (from.hours && to.hours) return to.hours > from.hours;
  if (from.businessDays && to.businessDays) return to.businessDays > from.businessDays;
  return maxHours(to) > minHours(from);
}

/** Allentamenti rispetto alla politica in uso (termini più lunghi, livelli più bassi, seconda persona tolta…). */
export function loosenings(from: IncidentPolicy, to: IncidentPolicy): string[] {
  const out: string[] = [];
  const S = (s: Severity) => s.toUpperCase();
  if (to.triage.yesHours > from.triage.yesHours || to.triage.unknownHours > from.triage.unknownHours || to.triage.noBusinessDays > from.triage.noBusinessDays) {
    out.push('termini di classificazione più lunghi');
  }
  for (const s of SEVERITIES) {
    if (dueLonger(from.containment[s], to.containment[s])) out.push(`contenimento ${S(s)} più lento (o non confrontabile: nel dubbio è un allentamento)`);
    if (levelRank(to.minContainmentLevel[s]) < levelRank(from.minContainmentLevel[s])) out.push(`livello minimo di contenimento ${S(s)} più basso`);
    if (to.closureDays[s] > from.closureDays[s]) out.push(`chiusura ${S(s)} più lunga`);
    if (from.containmentSecondPerson[s] && !to.containmentSecondPerson[s]) out.push(`conferma del contenimento ${S(s)} da una seconda persona tolta`);
    if (to.observationDays[s] < from.observationDays[s]) out.push(`osservazione delle azioni ${S(s)} più corta`);
    if (from.autoEscalationAtHalfClosure[s] && !to.autoEscalationAtHalfClosure[s]) out.push(`innalzamento automatico ${S(s)} tolto`);
  }
  if (to.art26_5InternalHours > from.art26_5InternalHours) out.push('termine interno art. 26(5) più lungo');
  if (to.art34InternalHours > from.art34InternalHours) out.push('termine interno art. 34 più lungo');
  if (to.obligationsStepHours > from.obligationsStepHours) out.push('verifica delle comunicazioni più lenta');
  return out;
}

const dueText = (d: { hours?: number; businessDays?: number } | null) =>
  !d ? 'facoltativo' : d.hours ? `${d.hours} h` : `${d.businessDays} ${d.businessDays === 1 ? 'giorno lavorativo' : 'gg lavorativi'}`;
export const LEVEL_LABELS: Record<Level, string> = {
  none: 'Nessuna misura',
  c0: 'Osservazione rafforzata',
  c1: 'Controllo umano rafforzato',
  c2: 'Uso ristretto',
  c3: 'Funzione disattivata',
  c4: 'Uso sospeso',
  c5: 'Ritorno alla versione precedente',
};

/** La tabella del §2 in parole, pronta da mostrare. */
export function policyTable(p: IncidentPolicy) {
  const row = (label: string, f: (s: Severity) => string) => ({ row: label, s1: f('s1'), s2: f('s2'), s3: f('s3'), s4: f('s4') });
  const triage = `${p.triage.yesHours} h se ci sono persone danneggiate o dati personali; ${p.triage.unknownHours} h se non si sa; ${p.triage.noBusinessDays} g. lav. se no`;
  return [
    row('Classificazione entro (dalla segnalazione)', () => triage),
    row('Contenimento entro (dalla rilevazione)', (s) => dueText(p.containment[s])),
    row('Livello minimo di contenimento', (s) => LEVEL_LABELS[p.minContainmentLevel[s]]),
    row('Chiusura entro (dalla rilevazione)', (s) => `${p.closureDays[s]} giorni`),
    row('Conferma del contenimento da una seconda persona', (s) => (p.containmentSecondPerson[s] ? 'sì' : 'no')),
    row('Periodo di osservazione delle azioni', (s) => (p.observationDays[s] ? `${p.observationDays[s]} giorni` : 'nessuno')),
    row('Innalzamento automatico a metà del termine di chiusura senza causa nota', (s) => (p.autoEscalationAtHalfClosure[s] ? 'sì' : 'no')),
    row('Termine interno art. 26(5) / art. 34', () => `${p.art26_5InternalHours} h / ${p.art34InternalHours} h`),
  ];
}
