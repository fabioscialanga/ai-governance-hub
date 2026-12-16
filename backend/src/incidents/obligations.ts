/**
 * Comunicazioni dovute (A.5). Si deducono dagli OBBLIGHI dell'impiego (codici del catalogo AIA-73, AIA-26-5,
 * GDPR-33-34: applicabilità e decorrenza) e dalle risposte del triage, nella stessa transazione del triage. Non hanno
 * regole proprie: se il catalogo cambia regola, cambia il comportamento. Mai ricalcolate in silenzio (evento).
 */
import { and, eq } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { aiSystems, requirements, systemRequirements, tenants } from '../db/schema.js';
import { notificationObligations, incidents } from '../db/schema-mvp2.js';
import { evaluateRequirement, factsFor } from '../domain/applicability.js';
import { recordEvent } from '../audit/audit.js';
import type { Principal } from '../auth/types.js';
import { HOUR, itDayLong, now } from '../util/clock.js';
import { today } from '../util/dates.js';
import type { IncidentPolicy } from './policy.js';

type IncidentRow = typeof incidents.$inferSelect;
type SystemRow = typeof aiSystems.$inferSelect;
export type ObligationRow = typeof notificationObligations.$inferSelect;

export const REGIMES = ['aia_art73', 'aia_art26_5', 'gdpr_art33', 'gdpr_art34'] as const;
export type Regime = (typeof REGIMES)[number];
export const REGIME_LABELS: Record<string, string> = {
  aia_art73: 'AI Act art. 73 – autorità di vigilanza (fornitore)',
  aia_art26_5: 'AI Act art. 26(5) – fornitore e autorità (utilizzatore)',
  gdpr_art33: 'GDPR art. 33 – Garante privacy',
  gdpr_art34: 'GDPR art. 34 – persone interessate',
};
export const OBLIGATION_STATUS_LABELS: Record<string, string> = {
  to_assess: 'Da valutare',
  due: 'Da inviare',
  submitted: 'Inviata',
  not_required: 'Non dovuta',
  excluded_by_profile: 'Esclusa dal profilo dell’impiego',
  not_in_force: 'Non ancora in vigore',
};
const REQ: Record<Regime, string> = { aia_art73: 'AIA-73', aia_art26_5: 'AIA-26-5', gdpr_art33: 'GDPR-33-34', gdpr_art34: 'GDPR-33-34' };
const RECIPIENT: Record<Regime, string> = {
  aia_art73: 'Autorità di vigilanza del mercato competente (da verificare con un legale)',
  aia_art26_5: 'Fornitore del sistema e autorità di vigilanza del mercato (da verificare con un legale)',
  gdpr_art33: 'Garante per la protezione dei dati personali',
  gdpr_art34: 'Persone interessate dalla violazione',
};

type Profile = { applicability: 'applies' | 'excluded_by_profile' | 'not_in_force' | 'undetermined'; appliesFrom: string | null; unknownFacts: string[] };

/** Applicabilità dell'obbligo per l'impiego, dagli obblighi calcolati o, se il requisito non è ancora attivo nel prodotto, dal catalogo. */
async function requirementProfile(db: Executor, tenantId: string, system: SystemRow, code: string): Promise<Profile> {
  const [req] = await db.select().from(requirements).where(and(eq(requirements.tenantId, tenantId), eq(requirements.code, code)));
  if (!req) return { applicability: 'excluded_by_profile', appliesFrom: null, unknownFacts: [] };
  const [sr] = await db
    .select()
    .from(systemRequirements)
    .where(and(eq(systemRequirements.tenantId, tenantId), eq(systemRequirements.systemId, system.id), eq(systemRequirements.requirementId, req.id)));
  let app: string;
  let from: string;
  let unknownFacts: string[];
  if (sr) {
    app = sr.applicability;
    from = sr.appliesFrom;
    unknownFacts = sr.unknownFacts;
  } else {
    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    const out = evaluateRequirement(req, factsFor(t, system));
    app = out.applicability;
    from = out.appliesFrom;
    unknownFacts = out.unknownFacts;
  }
  if (app === 'not_applicable') return { applicability: 'excluded_by_profile', appliesFrom: from, unknownFacts: [] };
  if (app === 'undetermined') return { applicability: 'undetermined', appliesFrom: from, unknownFacts };
  if (from > today()) return { applicability: 'not_in_force', appliesFrom: from, unknownFacts: [] };
  return { applicability: 'applies', appliesFrom: from, unknownFacts: [] };
}

/** Art. 26(5) pertinente (obbligo dell'impiego) e in vigore: decide se il triage pone la domanda sul rischio nell'uso conforme. */
export async function art26_5Status(db: Executor, tenantId: string, system: SystemRow) {
  const p = await requirementProfile(db, tenantId, system, 'AIA-26-5');
  const relevant = p.applicability !== 'excluded_by_profile';
  const inForce = (p.applicability === 'applies' || p.applicability === 'undetermined') && (p.appliesFrom ?? '0000') <= today();
  return { relevant, inForce, inForceFrom: relevant ? p.appliesFrom : null };
}

/** AIA-73 si applica all'impiego (l'organizzazione è fornitore di un sistema ad alto rischio, obbligo in vigore). */
export async function art73Applies(db: Executor, tenantId: string, system: SystemRow): Promise<boolean> {
  const p = await requirementProfile(db, tenantId, system, 'AIA-73');
  return p.applicability === 'applies' || p.applicability === 'undetermined';
}

function exclusionText(regime: Regime, system: SystemRow, tenantName: string): string {
  const highRisk = system.aiActCategory === 'high_risk';
  if (regime === 'aia_art73') {
    return highRisk ? `AI Act art. 73: ${tenantName} non è fornitore di questo sistema` : `AI Act art. 73: ${system.name} non è un sistema ad alto rischio`;
  }
  if (regime === 'aia_art26_5') {
    return highRisk ? `AI Act art. 26(5): ${tenantName} non è utilizzatore di questo sistema ad alto rischio` : `AI Act art. 26(5): ${system.name} non è un sistema ad alto rischio`;
  }
  return `${regime === 'gdpr_art33' ? 'GDPR art. 33' : 'GDPR art. 34'}: ${system.name} non tratta dati personali`;
}

const fmtShort = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const initialName = (n: string) => {
  const parts = n.split(' ');
  return parts.length > 1 ? `${parts[0][0]}. ${parts.slice(1).join(' ')}` : n;
};

type Computed = Pick<ObligationRow, 'applicability' | 'assessment' | 'status' | 'explanation' | 'deadlineAt' | 'deadlineKind' | 'requirementCode' | 'recipientSuggestion' | 'notRequiredRationale'>;

export async function computeObligations(
  db: Executor,
  tenantId: string,
  inc: IncidentRow,
  system: SystemRow,
  policy: IncidentPolicy,
  classifierName: string,
): Promise<Record<Regime, Computed>> {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  const tenantName = (t?.name ?? 'L’organizzazione').replace(/ S\.p\.A\.| S\.r\.l\./, '');
  const aware = inc.becameAwareAt;
  const by = `${initialName(classifierName)}, ${fmtShort.format(inc.triagedAt ?? now()).replace(',', '')}`;
  const out = {} as Record<Regime, Computed>;
  for (const regime of REGIMES) {
    const prof = await requirementProfile(db, tenantId, system, REQ[regime]);
    const base = { requirementCode: REQ[regime], recipientSuggestion: RECIPIENT[regime], notRequiredRationale: null as string | null };
    if (prof.applicability === 'excluded_by_profile') {
      out[regime] = { ...base, applicability: 'excluded_by_profile', assessment: 'not_required', status: 'excluded_by_profile', explanation: exclusionText(regime, system, tenantName), deadlineAt: null, deadlineKind: null };
      continue;
    }
    if (prof.applicability === 'not_in_force') {
      const name = regime === 'aia_art73' ? 'AI Act art. 73' : regime === 'aia_art26_5' ? 'AI Act art. 26(5)' : 'GDPR';
      const annex = system.highRiskRoute === 'annex_iii' ? 'per i sistemi dell’Allegato III ' : '';
      out[regime] = {
        ...base,
        applicability: 'not_in_force',
        assessment: 'not_required',
        status: 'not_in_force',
        explanation: `${name}: ${annex}si applica dal ${itDayLong(prof.appliesFrom!)} ${prof.appliesFrom!.slice(0, 4)} (non ancora in vigore)`,
        deadlineAt: null,
        deadlineKind: null,
      };
      continue;
    }
    // si applica (o è da determinare: prudenza, ignoto non vale «non applicabile»)
    const undetermined = prof.applicability === 'undetermined';
    const note = undetermined ? ` Manca un fatto dell’impiego: ${prof.unknownFacts.map((f) => f.replace(/^(system|tenant)\./, '')).join(', ')}.` : '';
    let trigger: 'yes' | 'to_assess' | 'no';
    let deadlineAt: Date;
    let kind: 'legal' | 'internal';
    let noText: string;
    let yesText: string;
    if (regime === 'aia_art73') {
      trigger = inc.seriousIncidentCandidate === 'yes' ? 'yes' : inc.seriousIncidentCandidate === 'to_assess' ? 'to_assess' : 'no';
      deadlineAt = new Date(aware.getTime() + 15 * 24 * HOUR);
      kind = 'legal';
      yesText = 'AI Act art. 73: possibile incidente grave su un sistema di cui l’organizzazione è fornitore; entro 15 giorni dalla conoscenza (2 o 10 giorni nei casi dei par. 3 e 4: da verificare con un legale)';
      noText = `AI Act art. 73: il triage ha escluso un possibile incidente grave — ${by}`;
    } else if (regime === 'aia_art26_5') {
      const risk = inc.art26_5Risk === 'yes';
      trigger = inc.seriousIncidentCandidate === 'yes' || risk ? 'yes' : inc.seriousIncidentCandidate === 'to_assess' ? 'to_assess' : 'no';
      deadlineAt = new Date(aware.getTime() + policy.art26_5InternalHours * HOUR);
      kind = 'internal';
      yesText = `AI Act art. 26(5): informare senza indebito ritardo il fornitore e l’autorità (termine interno ${policy.art26_5InternalHours} h)`;
      noText = `AI Act art. 26(5): il triage ha escluso un possibile incidente grave e un rischio nell’uso conforme — ${by}`;
    } else if (regime === 'gdpr_art33') {
      trigger = inc.personalDataBreach === 'yes' ? 'yes' : inc.personalDataBreach === 'to_assess' ? 'to_assess' : 'no';
      deadlineAt = new Date(aware.getTime() + 72 * HOUR);
      kind = 'legal';
      yesText = 'GDPR art. 33: possibile violazione di dati personali, al Garante entro 72 ore dalla conoscenza';
      noText = `GDPR art. 33: il triage ha escluso una violazione di dati personali — ${by} (documentazione ex art. 33(5))`;
    } else {
      trigger =
        inc.personalDataBreach === 'yes' && inc.breachHighRisk === 'yes'
          ? 'yes'
          : inc.personalDataBreach === 'to_assess' || (inc.personalDataBreach === 'yes' && inc.breachHighRisk === 'to_assess')
            ? 'to_assess'
            : 'no';
      deadlineAt = new Date(aware.getTime() + policy.art34InternalHours * HOUR);
      kind = 'internal';
      yesText = `GDPR art. 34: violazione con rischio elevato per le persone, comunicazione agli interessati (termine interno ${policy.art34InternalHours} h)`;
      noText = inc.personalDataBreach === 'yes' ? `GDPR art. 34: il triage ha escluso un rischio elevato per le persone — ${by}` : `GDPR art. 34: il triage ha escluso una violazione di dati personali — ${by}`;
    }
    if (undetermined && trigger === 'no') trigger = 'to_assess';
    if (trigger === 'no') {
      out[regime] = { ...base, applicability: 'applies', assessment: 'not_required', status: 'not_required', explanation: noText, deadlineAt: null, deadlineKind: null, notRequiredRationale: noText };
    } else {
      out[regime] = {
        ...base,
        applicability: 'applies',
        assessment: trigger === 'yes' ? 'required' : 'to_assess',
        status: trigger === 'yes' ? 'due' : 'to_assess',
        explanation: (trigger === 'yes' ? yesText : `${yesText}. Da valutare: la risposta del triage è «da valutare».`) + note,
        deadlineAt,
        deadlineKind: kind,
      };
    }
  }
  return out;
}

export async function createObligations(db: Executor, tenantId: string, actor: Principal | null, inc: IncidentRow, system: SystemRow, policy: IncidentPolicy, classifierName: string) {
  const computed = await computeObligations(db, tenantId, inc, system, policy, classifierName);
  const rows: ObligationRow[] = [];
  for (const regime of REGIMES) {
    const c = computed[regime];
    const [row] = await db
      .insert(notificationObligations)
      .values({ tenantId, subjectType: 'incident', subjectId: inc.id, systemId: system.id, regime, clockStartAt: inc.becameAwareAt, ...c, createdAt: now(), updatedAt: now() })
      .returning();
    rows.push(row);
  }
  await recordEvent(db, actor, tenantId, {
    action: 'obligation.created',
    entityType: 'incident',
    entityId: inc.id,
    systemId: system.id,
    summary: `${inc.code}: comunicazioni dovute calcolate dagli obblighi dell’impiego (${rows.filter((r) => ['due', 'to_assess'].includes(r.status)).length} da fare)`,
    after: rows.map((r) => ({ regime: r.regime, status: r.status, deadlineAt: r.deadlineAt?.toISOString() ?? null })),
  });
  return rows;
}

/** Revisione della gravità o risposte cambiate: le comunicazioni non inviate si aggiornano con un evento. */
export async function refreshObligations(db: Executor, tenantId: string, actor: Principal | null, inc: IncidentRow, system: SystemRow, policy: IncidentPolicy, classifierName: string) {
  const computed = await computeObligations(db, tenantId, inc, system, policy, classifierName);
  const existing = await db
    .select()
    .from(notificationObligations)
    .where(and(eq(notificationObligations.tenantId, tenantId), eq(notificationObligations.subjectType, 'incident'), eq(notificationObligations.subjectId, inc.id)));
  for (const o of existing) {
    const c = computed[o.regime as Regime];
    if (!c || o.status === 'submitted' || o.proposedBy || o.status === c.status) continue;
    // una comunicazione già dovuta resta dovuta: si chiude solo con l'invio o con un'esclusione approvata
    if (o.status === 'due' && c.status !== 'due') continue;
    await db
      .update(notificationObligations)
      .set({ ...c, updatedAt: now() })
      .where(and(eq(notificationObligations.tenantId, tenantId), eq(notificationObligations.id, o.id)));
    await recordEvent(db, actor, tenantId, {
      action: 'obligation.updated',
      entityType: 'notification_obligation',
      entityId: o.id,
      systemId: system.id,
      summary: `${inc.code}: ${REGIME_LABELS[o.regime]} passa da «${OBLIGATION_STATUS_LABELS[o.status]}» a «${OBLIGATION_STATUS_LABELS[c.status]}» per le nuove risposte`,
      before: { status: o.status },
      after: { status: c.status, deadlineAt: c.deadlineAt?.toISOString() ?? null },
    });
  }
}
