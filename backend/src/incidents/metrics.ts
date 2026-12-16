/**
 * Indicatori degli incidenti e delle azioni (`01` §6): sempre con numeratore, denominatore, periodo e versione delle
 * regole. Non sono componenti dello score. Esclusi i «non è un incidente» (contati a parte come casi dubbi).
 * I termini usati sono quelli della gravità AL TRIAGE: abbassare la gravità non migliora il numero.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { auditEvents, users } from '../db/schema.js';
import { actions, incidentRcas, incidents, notificationObligations } from '../db/schema-mvp2.js';
import { addBusinessDays, HOUR, now, romeDay } from '../util/clock.js';

export const METRIC_RULES = 'incident-metrics-1.0.0';
type Indicator = { code: string; label: string; numerator: number; denominator: number; value: number | null; unit: string; period: string; rulesVersion: string; note: string | null };

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const r1 = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);

export async function incidentsDashboard(db: Executor, tenantId: string) {
  const t = now();
  const year = romeDay(t).slice(0, 4);
  const from = new Date(`${year}-01-01T00:00:00Z`).getTime();
  const period = `anno ${year} fino a oggi`;
  const all = await db.select().from(incidents).where(eq(incidents.tenantId, tenantId));
  const real = all.filter((i) => i.status !== 'not_an_incident');
  const open = real.filter((i) => i.status !== 'closed');
  const inP = (d: Date | null) => !!d && d.getTime() >= from && d.getTime() <= t.getTime();
  const ind = (code: string, label: string, numerator: number, denominator: number, value: number | null, unit: string, note: string | null = null): Indicator => ({
    code,
    label,
    numerator,
    denominator,
    value,
    unit,
    period,
    rulesVersion: METRIC_RULES,
    note,
  });
  const detected = real.filter((i) => inP(i.detectedAt));
  const withFirst = detected.filter((i) => i.firstEffectAt);
  const detH = withFirst.map((i) => (i.detectedAt.getTime() - i.firstEffectAt!.getTime()) / HOUR);
  const contained = real.filter((i) => inP(i.containedAt));
  const contH = contained.map((i) => (i.containedAt!.getTime() - i.detectedAt.getTime()) / HOUR);
  const closed = real.filter((i) => i.status === 'closed' && inP(i.closedAt));
  const closeD = closed.map((i) => (i.closedAt!.getTime() - (i.firstEffectAt ?? i.detectedAt).getTime()) / (24 * HOUR));
  const contDue = real.filter((i) => inP(i.containmentDueAt));
  const contOk = contDue.filter((i) => i.containedAt && i.containedAt.getTime() <= i.containmentDueAt!.getTime());
  const closeDue = real.filter((i) => inP(i.closureDueAt));
  const closeOk = closeDue.filter((i) => i.closedAt && i.closedAt.getTime() <= i.closureDueAt!.getTime());
  const ids = real.map((i) => i.id);
  const rcaEvents = ids.length
    ? await db
        .select({ action: auditEvents.action })
        .from(auditEvents)
        .where(and(eq(auditEvents.tenantId, tenantId), inArray(auditEvents.action, ['incident.rca_submitted', 'incident.rca_returned']), inArray(auditEvents.entityId, ids)))
    : [];
  const submitted = rcaEvents.filter((e) => e.action === 'incident.rca_submitted').length;
  const returned = rcaEvents.filter((e) => e.action === 'incident.rca_returned').length;
  const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : null);

  const indicators: Indicator[] = [
    ind('I-INC-1', 'Tempo di rilevazione (mediana)', withFirst.length, detected.length, r1(median(detH)), 'ore', `${withFirst.length} su ${detected.length} con primo effetto noto`),
    ind('I-INC-2', 'Tempo di contenimento (mediana)', contained.length, contained.length, r1(median(contH)), 'ore'),
    ind('I-INC-3', 'Tempo di chiusura (mediana)', closed.length, closed.length, r1(median(closeD)), 'giorni', 'dal primo effetto (se ignoto dalla rilevazione)'),
    ind('I-INC-4', 'Contenimenti nei termini', contOk.length, contDue.length, pct(contOk.length, contDue.length), '%', 'termini dalla gravità al triage'),
    ind('I-INC-5', 'Incidenti chiusi nei termini', closeOk.length, closeDue.length, pct(closeOk.length, closeDue.length), '%', 'compresi gli aperti oltre il termine'),
    ind('I-INC-6', 'Analisi delle cause rimandate', returned, submitted, pct(returned, submitted), '%', 'segnale di qualità, non obiettivo'),
  ];

  // segnali (non numeri da migliorare)
  const signals: { code: string; text: string; incidentIds: string[] }[] = [];
  const groups = new Map<string, typeof open>();
  for (const i of open) {
    if (!i.family) continue;
    const k = `${i.systemId}:${i.family}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  for (const g of groups.values()) {
    const close = g.filter((a) => g.some((b) => b.id !== a.id && Math.abs(a.detectedAt.getTime() - b.detectedAt.getTime()) <= 7 * 24 * HOUR));
    if (close.length >= 2) signals.push({ code: 'possible_split', text: `Potrebbero essere lo stesso problema: ${close.map((x) => `«${x.title}»`).join(', ')}. Vuoi collegarli?`, incidentIds: close.map((x) => x.id) });
  }
  const rcas = ids.length ? await db.select().from(incidentRcas).where(and(eq(incidentRcas.tenantId, tenantId), inArray(incidentRcas.incidentId, ids))) : [];
  const stale = open.filter((i) => (i.severity === 's1' || i.severity === 's2') && t.getTime() - i.detectedAt.getTime() > 30 * 24 * HOUR && rcas.find((r) => r.incidentId === i.id)?.status !== 'validated');
  if (stale.length) signals.push({ code: 'rca_not_validated_30d', text: `Incidenti S1/S2 con analisi non validata da più di 30 giorni: ${stale.map((x) => `«${x.title}»`).join(', ')}`, incidentIds: stale.map((x) => x.id) });

  const by = (s: string) => open.filter((i) => i.severity === s).length;
  const obls = ids.length
    ? await db.select().from(notificationObligations).where(and(eq(notificationObligations.tenantId, tenantId), eq(notificationObligations.subjectType, 'incident'), inArray(notificationObligations.status, ['due', 'to_assess'])))
    : [];
  const deadlines = [
    ...open.flatMap((i) => [i.status === 'triage' ? i.triageDueAt : null, !i.containedAt ? i.containmentDueAt : null]),
    ...obls.map((o) => o.deadlineAt),
  ].filter((d): d is Date => !!d && d.getTime() >= t.getTime());
  deadlines.sort((a, b) => a.getTime() - b.getTime());
  return {
    open: open.length,
    bySeverity: { s1: by('s1'), s2: by('s2'), s3: by('s3'), s4: by('s4'), unclassified: open.filter((i) => !i.severity).length },
    containmentOverdue: open.filter((i) => !i.containedAt && i.containmentDueAt && i.containmentDueAt.getTime() < t.getTime()).length,
    nextDeadlineAt: deadlines[0]?.toISOString() ?? null,
    times: { detectionMedianHours: r1(median(detH)), containmentMedianHours: r1(median(contH)), closureMedianDays: r1(median(closeD)), sample: real.length },
    doubtfulCases: all.length - real.length,
    indicators,
    signals,
  };
}

export async function actionsDashboard(db: Executor, tenantId: string) {
  const t = now();
  const today = romeDay(t);
  const year = today.slice(0, 4);
  const period = `anno ${year} fino a oggi`;
  const list = await db.select().from(actions).where(eq(actions.tenantId, tenantId));
  const dueInPeriod = list.filter((a) => a.originalDueDate >= `${year}-01-01` && a.originalDueDate <= today && a.status !== 'withdrawn');
  const onTime = dueInPeriod.filter((a) => a.status === 'closed' && a.verifiedAt && romeDay(a.verifiedAt) <= a.originalDueDate);
  const waiting = list.filter((a) => a.status === 'declared_done' && a.declaredDoneAt && addBusinessDays(a.declaredDoneAt, 15).getTime() < t.getTime());
  const open = list.filter((a) => ['open', 'under_review'].includes(a.status));
  return {
    open: open.length,
    overdue: open.filter((a) => a.dueDate < today).length,
    awaitingVerification: list.filter((a) => a.status === 'declared_done').length,
    indicators: [
      {
        code: 'I-AZ-1',
        label: 'Azioni chiuse con verifica nei termini',
        numerator: onTime.length,
        denominator: dueInPeriod.length,
        value: dueInPeriod.length ? Math.round((onTime.length / dueInPeriod.length) * 1000) / 10 : null,
        unit: '%',
        period,
        rulesVersion: METRIC_RULES,
        note: `sulla scadenza originale; azioni con 3 o più rinvii: ${list.filter((a) => a.postponements >= 2 && a.status === 'under_review').length + list.filter((a) => a.postponements >= 3).length}`,
      },
      {
        code: 'I-AZ-2',
        label: 'Dichiarate eseguite in attesa di verifica da più di 15 giorni lavorativi',
        numerator: waiting.length,
        denominator: list.filter((a) => a.status === 'declared_done').length,
        value: waiting.length,
        unit: 'azioni',
        period,
        rulesVersion: METRIC_RULES,
        note: '«dichiarata eseguita» non vuol dire chiusa',
      },
    ],
  };
}

/** Riquadro «Incidenti» nella scheda dell'impiego. */
export async function systemIncidentsBlock(db: Executor, tenantId: string, systemId: string) {
  const rows = await db.select().from(incidents).where(and(eq(incidents.tenantId, tenantId), eq(incidents.systemId, systemId)));
  const open = rows.filter((i) => !['closed', 'not_an_incident'].includes(i.status));
  const sevs = open.map((i) => i.severity).filter((s): s is string => !!s).sort();
  const lastClosed = rows.filter((i) => i.closedAt).sort((a, b) => b.closedAt!.getTime() - a.closedAt!.getTime())[0];
  const mgr = open.find((i) => i.incidentManagerId)?.incidentManagerId;
  let managerName: string | null = null;
  if (mgr) [{ name: managerName }] = await db.select({ name: users.name }).from(users).where(and(eq(users.tenantId, tenantId), eq(users.id, mgr)));
  return { open: open.length, highestOpenSeverity: sevs[0] ?? null, lastClosedAt: lastClosed?.closedAt?.toISOString() ?? null, managerName };
}
