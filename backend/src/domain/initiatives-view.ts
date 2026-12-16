/**
 * Iniziative e valore (contratto ini-0.1.0): letture. Elenco con «Da fare per te» e tre numeri, scheda, spunti dai dati
 * che Wizard e registro già hanno, e la sintesi per la sezione 10 della relazione al vertice (`valueBoardSummary`).
 * Il contenuto dipende dal ruolo e lo decide il server (`initiativeAccess`): il vertice non riceve righe di costo né
 * note; chi non deve vedere un'iniziativa la trova «inesistente».
 */
import { and, asc, eq } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { auditEvents } from '../db/schema.js';
import type { Principal } from '../auth/types.js';
import { auditItemsView } from '../audit/view.js';
import { addDays, today } from '../util/dates.js';
import { tenantModeOf } from '../workflow/engine.js';
import { activeModules } from './modules.js';
import { decideValueAct, pickInitiativeAssignee, VALUE_MEASURERS } from './policy.js';
import {
  ACTUAL_COST_WRITERS,
  AGGREGATION_LABEL,
  CATEGORY_LABEL,
  COST_CATEGORIES,
  FAMILY_LABEL,
  FULL_READERS,
  KIND_LABEL,
  METHOD_LABEL,
  MODULE,
  NATURE_LABEL,
  ORIGIN_LABEL,
  OUTCOME_LABEL,
  PROPOSER_ROLES,
  PROSPECTIVE_LABEL,
  PROVENANCE_LABEL,
  ROLE_LABEL,
  SOURCE_LABEL,
  STATUS_LABEL,
  eur,
  eurText,
  expectedEffect,
  longDate,
  numText,
  pctOfTarget,
  periodText,
  whatHappensNextText,
} from './initiatives-rules.js';
import {
  capacityCosts,
  gateOf,
  initiativeAccess,
  initiativeBenefits,
  initiativeCosts,
  initiativeDecisions,
  initiativeMeasurements,
  initiativeSystems,
  initiativeTasks,
  listInitiatives,
  valueSettings,
  zeroReasons,
  type Access,
  type BenefitRec,
  type CostRec,
  type IniRec,
  type IniTask,
  type MeasureRec,
} from './initiatives-service.js';

type Row = Record<string, unknown>;
const rows = async <T = Row>(db: Executor, q: ReturnType<typeof sql>) => (await db.execute(q)).rows as T[];
type Person = { id: string; name: string; role: string };
async function peopleOf(db: Executor, tenantId: string): Promise<Map<string, Person>> {
  return new Map((await rows<Person>(db, sql`select id, name, role::text as role from users where tenant_id = ${tenantId}`)).map((u) => [u.id, u]));
}
const nameOf = (people: Map<string, Person>, id: string | null | undefined) => (id ? people.get(id)?.name ?? null : null);

/* ------------------------------------------------------------------------------------------------ benefici */

export type BenefitStatus = 'not_due' | 'due' | 'on_target' | 'below_target' | 'not_measured';
const BENEFIT_STATUS_LABEL: Record<BenefitStatus, string> = {
  not_due: 'Misura non ancora dovuta',
  due: 'Misura da registrare',
  on_target: 'Obiettivo raggiunto',
  below_target: 'Sotto l’obiettivo',
  not_measured: 'Non misurato',
};
function benefitStatus(b: BenefitRec, ms: MeasureRec[], tolerancePct: number, refDay: string): { status: BenefitStatus; last: MeasureRec | null; pct: number | null } {
  const mine = ms.filter((m) => m.benefitId === b.id).sort((x, y) => x.cycle - y.cycle);
  const last = mine[mine.length - 1] ?? null;
  if (!last) return { status: b.firstMeasureOn > refDay ? 'not_due' : 'due', last: null, pct: null };
  if (last.notMeasured) return { status: 'not_measured', last, pct: null };
  const pct = pctOfTarget(last.attributableEffect, expectedEffect(b.direction, b.baselineValue, b.targetValue));
  return { status: pct !== null && pct >= 100 - tolerancePct ? 'on_target' : 'below_target', last, pct };
}
function benefitView(b: BenefitRec, ms: MeasureRec[], tolerancePct: number, people: Map<string, Person>, refDay: string) {
  const st = benefitStatus(b, ms, tolerancePct, refDay);
  const expected = expectedEffect(b.direction, b.baselineValue, b.targetValue);
  const estimate = b.comparisonMethod === 'expert_estimate';
  return {
    id: b.id,
    family: b.family,
    familyLabel: FAMILY_LABEL[b.family] ?? b.family,
    metric: b.metric,
    unit: b.unit,
    definition: b.definition,
    direction: b.direction,
    directionLabel: b.direction === 'decrease' ? 'Meglio se scende' : 'Meglio se sale',
    targetValue: b.targetValue,
    expectedEffect: expected,
    comparisonMethod: b.comparisonMethod,
    comparisonMethodLabel: METHOD_LABEL[b.comparisonMethod] ?? b.comparisonMethod,
    comparisonNote: b.comparisonNote,
    firstMeasureOn: b.firstMeasureOn,
    measuredOnStaff: b.measuredOnStaff,
    realisingDecision: b.realisingDecision,
    baseline: b.baselineValue === null ? null : { value: b.baselineValue, period: b.baselinePeriod, periodLabel: periodText(b.baselinePeriod), source: b.baselineSource, recordedByName: nameOf(people, b.baselineRecordedBy), recordedAt: b.baselineRecordedAt },
    declaredByName: nameOf(people, b.declaredBy),
    isPrimary: b.isPrimary,
    isEstimate: estimate,
    provenanceLabel: estimate ? 'stima' : 'fatto',
    status: st.status,
    statusLabel: BENEFIT_STATUS_LABEL[st.status],
    notices: [
      ...(b.measuredOnStaff ? ['Misuri tempi o carichi di lavoro: si misura per ufficio o processo, mai per persona.'] : []),
      ...(estimate ? ['Questo beneficio è una stima: non viene sommato ai benefici misurati.'] : []),
    ],
    measurements: ms
      .filter((m) => m.benefitId === b.id)
      .map((m) => {
        const pct = m.notMeasured ? null : pctOfTarget(m.attributableEffect, expected);
        return {
          id: m.id,
          cycle: m.cycle,
          notMeasured: m.notMeasured,
          period: m.period,
          periodLabel: periodText(m.period),
          measuredOn: m.measuredOn,
          observedValue: m.observedValue,
          comparisonValue: m.comparisonValue,
          attributableEffect: m.attributableEffect,
          pctOfTarget: pct,
          provenance: m.provenance,
          provenanceLabel: m.provenance ? PROVENANCE_LABEL[m.provenance] : null,
          uncertaintyLow: m.uncertaintyLow,
          uncertaintyHigh: m.uncertaintyHigh,
          aggregation: m.aggregation,
          aggregationLabel: m.aggregation ? AGGREGATION_LABEL[m.aggregation] : null,
          eligibleCases: m.eligibleCases,
          treatedCases: m.treatedCases,
          source: m.source,
          rationale: m.rationale,
          recordedByName: nameOf(people, m.recordedBy),
          status: m.notMeasured ? 'not_measured' : pct !== null && pct >= 100 - tolerancePct ? 'on_target' : 'below_target',
          sentence: m.notMeasured
            ? `Periodo ${m.cycle}: non misurato. Conta come obiettivo non raggiunto.`
            : `Misura del ${periodText(m.period)}: effetto attribuibile ${numText(m.attributableEffect ?? 0)} ${b.unit}${pct !== null ? `, il ${pct}% dell’obiettivo` : ''}.`,
        };
      }),
  };
}

/* ------------------------------------------------------------------------------------------------ costi */

function costSummary(costs: CostRec[]) {
  const counting = costs.filter((c) => c.countsNow);
  const planned = eur(counting.filter((c) => c.kind === 'planned').reduce((s, c) => s + c.amountEur, 0));
  const actual = eur(counting.filter((c) => c.kind === 'actual').reduce((s, c) => s + c.amountEur, 0));
  const lastActual = counting.filter((c) => c.kind === 'actual').map((c) => c.period).sort().pop() ?? null;
  return { plannedHorizonEur: planned, actualToDateEur: actual, lastActualPeriod: lastActual };
}
function costRowView(c: CostRec, people: Map<string, Person>) {
  return {
    id: c.id,
    category: c.category,
    categoryLabel: CATEGORY_LABEL[c.category],
    nature: c.nature,
    natureLabel: NATURE_LABEL[c.nature] ?? c.nature,
    kind: c.kind,
    kindLabel: KIND_LABEL[c.kind],
    period: c.period,
    periodLabel: periodText(c.period),
    amountEur: c.amountEur,
    internalDays: c.internalDays,
    rateEur: c.rateEur,
    isEstimate: c.isEstimate,
    afterRetirement: c.afterRetirement,
    source: c.source,
    sourceLabel: SOURCE_LABEL[c.source] ?? c.source,
    note: c.note,
    correctsId: c.correctsId,
    correctedById: c.correctedById,
    countsNow: c.countsNow,
    rationale: c.rationale,
    enteredByName: nameOf(people, c.enteredBy),
    createdAt: c.createdAt,
  };
}

/* ------------------------------------------------------------------------------------------------ mondo di un'iniziativa */

type World = {
  ini: IniRec;
  systems: Awaited<ReturnType<typeof initiativeSystems>>;
  costs: CostRec[];
  benefits: BenefitRec[];
  measures: MeasureRec[];
  openTasks: IniTask[];
};
async function worldOf(db: Executor, tenantId: string, ini: IniRec): Promise<World> {
  const [systems, costs, benefits, measures, openTasks] = await Promise.all([
    initiativeSystems(db, tenantId, ini.id),
    initiativeCosts(db, tenantId, ini.id),
    initiativeBenefits(db, tenantId, ini.id),
    initiativeMeasurements(db, tenantId, ini.id),
    initiativeTasks(db, tenantId, ini.id),
  ]);
  return { ini, systems, costs, benefits, measures, openTasks };
}
const TASK_OF_STATUS: Record<string, string> = { awaiting_decision: 'initiative_approval', in_review: 'initiative_review', approved: 'benefit_measurement' };

async function nextTexts(db: Executor, tenantId: string, w: World, people: Map<string, Person>, mode: 'light' | 'enterprise') {
  const ini = w.ini;
  const t = w.openTasks.find((x) => x.category === TASK_OF_STATUS[ini.status]) ?? (ini.status === 'draft' ? w.openTasks.find((x) => x.category === 'initiative_baseline') : undefined);
  const assignee = t?.assigneeId ? people.get(t.assigneeId) ?? null : null;
  let deciderName = assignee?.name ?? null;
  let deciderRole = assignee?.role ?? null;
  let measurerRole: string | null = null;
  if (ini.status === 'draft') {
    // anteprima di chi deciderà (stessa scelta del punto unico all'invio)
    const pick = await pickInitiativeAssignee(db, tenantId, { initiativeId: ini.id, scope: 'approval', mode, deferCount: ini.deferCount });
    const u = pick.userId ? people.get(pick.userId) : null;
    deciderName = u?.name ?? null;
    deciderRole = u?.role ?? null;
  }
  if (ini.status === 'approved') {
    if (assignee) measurerRole = assignee.role;
    else {
      const pick = await pickInitiativeAssignee(db, tenantId, { initiativeId: ini.id, scope: 'measure', mode });
      measurerRole = pick.userId ? people.get(pick.userId)?.role ?? null : null;
    }
  }
  return {
    whatHappensNext: whatHappensNextText({ status: ini.status, deciderName, deciderRole, dueDate: t?.dueDate ?? null, nextMeasureOn: ini.nextMeasureOn, measurerRole }),
    waitingFor: assignee && ini.status !== 'draft' ? { name: assignee.name, roleLabel: ROLE_LABEL[assignee.role] ?? assignee.role } : null,
    task: t ?? null,
  };
}

function signalsOf(w: World, tolerancePct: number, refDay: string): string[] {
  const out: string[] = [];
  if (w.ini.deferCount >= 2) out.push(`Rinviata ${w.ini.deferCount === 2 ? 'due' : w.ini.deferCount} volte di seguito: la prossima decisione la prende il vertice`);
  else if (w.ini.deferCount === 1 && w.ini.status === 'draft') out.push('Rinviata una volta');
  const primary = w.benefits.find((b) => b.isPrimary);
  if (primary) {
    const st = benefitStatus(primary, w.measures, tolerancePct, refDay);
    if (st.status === 'below_target') out.push(`Sotto l’obiettivo: ${st.pct ?? 0}% del promesso`);
    if (st.status === 'not_measured') out.push('Beneficio principale non misurato');
    if (primary.comparisonMethod === 'expert_estimate') out.push('Beneficio stimato, non misurato con un confronto');
  }
  if (w.ini.status === 'approved' && w.ini.nextMeasureOn && addDays(w.ini.nextMeasureOn, 30) < refDay) out.push('Misura in ritardo di oltre 30 giorni');
  const economic = w.benefits.filter((b) => b.family === 'economic');
  if (economic.length && !w.measures.some((m) => economic.some((b) => b.id === m.benefitId) && !m.notMeasured && m.provenance === 'fact')) {
    if (w.ini.status !== 'draft' && w.ini.status !== 'awaiting_decision' && w.ini.status !== 'rejected') out.push('Risparmio non ancora realizzato: manca la decisione organizzativa');
  }
  return out;
}

function sentenceOf(w: World, deferInfo: { missing: string | null; until: string | null }, tolerancePct: number, refDay: string): string {
  const ini = w.ini;
  const names = w.systems.map((s) => s.shortName ?? s.name).join(', ') || 'nessun impiego collegato';
  switch (ini.status) {
    case 'draft':
      return ini.deferCount > 0 && deferInfo.missing
        ? `${names} · rinviata ${ini.deferCount === 1 ? 'una volta' : `${ini.deferCount} volte`}: manca «${deferInfo.missing}»${deferInfo.until ? `, atteso entro il ${longDate(deferInfo.until)}` : ''}.`
        : `${names} · in preparazione: il caso si completa con costi, benefici e valore di partenza.`;
    case 'awaiting_decision':
      return `${names} · in attesa di decisione.`;
    case 'approved': {
      const primary = w.benefits.find((b) => b.isPrimary);
      const st = primary ? benefitStatus(primary, w.measures, tolerancePct, refDay) : null;
      return `${names} · approvata${st?.pct != null ? `: ultima misura al ${st.pct}% dell’obiettivo` : ''}${ini.nextMeasureOn ? `; prossima misura il ${longDate(ini.nextMeasureOn)}` : ''}.`;
    }
    case 'in_review':
      return `${names} · in riesame: misure registrate, si decide se proseguire.`;
    case 'stopped':
      return `${names} · fermata.`;
    case 'rejected':
      return `${names} · non approvata.`;
  }
}

/* ------------------------------------------------------------------------------------------------ elenco */

const TODO_OF: Record<string, { kind: string; heading: (code: string) => string; action: string; anchor: string }> = {
  initiative_approval: { kind: 'decide_approval', heading: (c) => `Decidi se approvare ${c}`, action: 'Apri la decisione', anchor: 'decisione' },
  initiative_review: { kind: 'decide_review', heading: (c) => `Decidi il riesame di ${c}`, action: 'Apri il riesame', anchor: 'riesame' },
  initiative_baseline: { kind: 'record_baseline', heading: (c) => `Rileva il valore di partenza di ${c}`, action: 'Rileva il valore di partenza', anchor: 'benefici' },
  benefit_measurement: { kind: 'record_measure', heading: (c) => `Registra la misura di ${c}`, action: 'Registra la misura', anchor: 'benefici' },
};
const TODO_WHY: Record<string, string> = {
  initiative_approval: 'Tocca a te: sei stato scelto perché non sei parte in causa (non hai proposto né istruito l’iniziativa).',
  initiative_review: 'Tocca a te: chi ha proposto o misurato non decide l’esito del riesame.',
  initiative_baseline: 'Tocca a te: il valore di partenza lo rileva chi non ha proposto l’iniziativa, così il confronto resta credibile.',
  benefit_measurement: 'Tocca a te: le misure le registra chi non ha proposto l’iniziativa né dichiarato i benefici.',
};
const STATUS_ORDER = ['awaiting_decision', 'in_review', 'draft', 'approved', 'stopped', 'rejected'];

export async function initiativesOverview(db: Executor, p: Principal, q: { status?: string; systemId?: string }) {
  const refDay = today();
  const [all, people, settings, mode] = await Promise.all([listInitiatives(db, p.tenantId), peopleOf(db, p.tenantId), valueSettings(db, p.tenantId), tenantModeOf(db, p.tenantId)]);
  const visible: { w: World; access: Access }[] = [];
  for (const ini of all) {
    const access = await initiativeAccess(db, p, ini);
    if (!access) continue;
    const w = await worldOf(db, p.tenantId, ini);
    if (q.status && ini.status !== q.status) continue;
    if (q.systemId && !w.systems.some((s) => s.id === q.systemId)) continue;
    visible.push({ w, access });
  }
  const decisions = new Map<string, { missing: string | null; until: string | null }>();
  for (const r of await rows<{ initiative_id: string; missing_element: string | null; defer_until: string | null }>(
    db,
    sql`select distinct on (initiative_id) initiative_id, missing_element, defer_until::text as defer_until from initiative_decisions where tenant_id = ${p.tenantId} and kind = 'approval' order by initiative_id, decided_at desc`,
  )) decisions.set(r.initiative_id, { missing: r.missing_element, until: r.defer_until });

  const items = [];
  const todo = [];
  for (const { w, access } of visible) {
    const ini = w.ini;
    const nt = await nextTexts(db, p.tenantId, w, people, mode);
    const mineTasks = w.openTasks.filter((t) => t.assigneeId === p.userId && TODO_OF[t.category]);
    for (const t of mineTasks) {
      const d = TODO_OF[t.category];
      todo.push({ kind: d.kind, initiativeId: ini.id, heading: d.heading(ini.code), sentence: `«${ini.title}»`, why: TODO_WHY[t.category], actionLabel: d.action, href: `/iniziative/${ini.id}#${d.anchor}`, dueDate: t.dueDate, taskId: t.id });
    }
    const draftMine = ini.status === 'draft' && ini.proposedBy === p.userId;
    if (draftMine) {
      todo.push({ kind: 'complete_draft', initiativeId: ini.id, heading: `Completa il caso di ${ini.code}`, sentence: `«${ini.title}»`, why: 'Hai proposto tu questa iniziativa: completala e inviala alla decisione.', actionLabel: 'Completa il caso', href: `/iniziative/${ini.id}`, dueDate: decisions.get(ini.id)?.until ?? null, taskId: null });
    }
    const primary = w.benefits.find((b) => b.isPrimary) ?? null;
    const st = primary ? benefitStatus(primary, w.measures, settings.benefitTolerancePct, refDay) : null;
    const cs = costSummary(w.costs);
    items.push({
      id: ini.id,
      code: ini.code,
      title: ini.title,
      status: ini.status,
      statusLabel: STATUS_LABEL[ini.status],
      sentence: sentenceOf(w, decisions.get(ini.id) ?? { missing: null, until: null }, settings.benefitTolerancePct, refDay),
      systems: w.systems.map((s) => ({ id: s.id, name: s.name, shortName: s.shortName ?? s.name })),
      benefitSummary: primary
        ? {
            metric: primary.metric,
            baseline: primary.baselineValue,
            target: primary.targetValue,
            lastEffect: st?.last && !st.last.notMeasured ? st.last.attributableEffect : null,
            unit: primary.unit,
            provenanceLabel: primary.comparisonMethod === 'expert_estimate' ? 'stima' : 'fatto',
          }
        : null,
      // il vertice: totali sì (tre numeri), righe mai; costi riga per riga solo nella scheda
      costs: { plannedHorizonEur: cs.plannedHorizonEur, actualToDateEur: cs.actualToDateEur },
      signals: signalsOf(w, settings.benefitTolerancePct, refDay),
      whatHappensNext: nt.whatHappensNext,
      myTurn: mineTasks.length > 0 || draftMine,
      waitingFor: nt.waitingFor,
      deferCount: ini.deferCount,
      visibility: access,
    });
  }
  items.sort((a, b) => Number(b.myTurn) - Number(a.myTurn) || STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.code.localeCompare(b.code));
  todo.sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999'));

  // tre numeri sulle iniziative visibili
  const live = visible.filter(({ w }) => ['approved', 'in_review', 'stopped'].includes(w.ini.status));
  const n = benefitsOnTarget(live.map(({ w }) => w), settings.benefitTolerancePct, refDay);
  const planned = eur(live.reduce((s, { w }) => s + costSummary(w.costs).plannedHorizonEur, 0));
  const actual = eur(live.reduce((s, { w }) => s + costSummary(w.costs).actualToDateEur, 0));
  const lastPeriod = live.map(({ w }) => costSummary(w.costs).lastActualPeriod).filter(Boolean).sort().pop() ?? null;
  const awaiting = visible.filter(({ w }) => w.ini.status === 'awaiting_decision').length;
  const year = refDay.slice(0, 4);
  const cap = FULL_READERS.includes(p.role) || p.role === 'board' ? (await capacityCosts(db, p.tenantId)).filter((c) => c.countsNow && c.period.startsWith(year)) : null;

  const below = items.filter((i) => i.signals.some((s) => s.startsWith('Sotto l’obiettivo'))).length;
  const mineN = todo.filter((t) => t.kind === 'decide_approval').length;
  const head: string[] = [];
  if (mineN) head.push(`${mineN} ${mineN === 1 ? 'iniziativa aspetta' : 'iniziative aspettano'} la tua decisione`);
  else if (todo.length) head.push(`${todo.length} ${todo.length === 1 ? 'cosa da fare' : 'cose da fare'} per te`);
  if (below) head.push(`${below} ${below === 1 ? 'è sotto' : 'sono sotto'} l’obiettivo`);
  const first = todo[0] ?? null;
  return {
    status: {
      headline: head.length ? `${head.join('; ')}.` : items.length ? 'Nessuna iniziativa aspetta te.' : 'Nessuna iniziativa registrata.',
      actor: p.role,
      nextAction: first ? { label: first.actionLabel, href: first.href } : PROPOSER_ROLES.includes(p.role) ? { label: 'Proponi un’iniziativa', href: '/iniziative#proponi' } : null,
    },
    todo,
    items,
    numbers: {
      benefitsOnTarget: { numerator: n.numerator, denominator: n.denominator, note: 'Contano le misure scadute; una misura mai registrata conta come non raggiunta.' },
      costVsPlanned: { actualEur: actual, plannedEur: planned, pct: planned > 0 ? Math.round((actual / planned) * 100) : null, period: lastPeriod ? `fino al ${lastPeriod}` : null },
      awaitingDecision: awaiting,
    },
    capacityCost: cap
      ? { year: Number(year), amountEur: eur(cap.reduce((s, c) => s + c.amountEur, 0)), note: 'Costi comuni (piattaforma, tempo di chi governa): non ripartiti sulle iniziative.' }
      : null,
    permissions: { canPropose: PROPOSER_ROLES.includes(p.role), canEditSettings: p.role === 'caio', canAddCapacityCost: p.role === 'caio' || p.role === 'procurement' },
    visibility: FULL_READERS.includes(p.role) ? ('full' as const) : p.role === 'board' ? ('summary' as const) : ('own' as const),
    settings: { internalDayRateEur: settings.internalDayRateEur, horizonYears: settings.horizonYears, minMonthsBeforeMeasure: settings.minMonthsBeforeMeasure, benefitTolerancePct: settings.benefitTolerancePct, version: settings.version },
  };
}

/** Benefici raggiunti sulle misure scadute: una misura mai registrata (o «non misurato») conta 0 su 1; le stime a parte. */
function benefitsOnTarget(ws: World[], tolerancePct: number, refDay: string, family?: string) {
  let numerator = 0;
  let denominator = 0;
  let estimates = 0;
  for (const w of ws) {
    for (const b of w.benefits) {
      if (family && b.family !== family) continue;
      if (b.firstMeasureOn > refDay) continue;
      if (b.comparisonMethod === 'expert_estimate') {
        estimates++;
        continue;
      }
      denominator++;
      if (benefitStatus(b, w.measures, tolerancePct, refDay).status === 'on_target') numerator++;
    }
  }
  return { numerator, denominator, estimates };
}

/* ------------------------------------------------------------------------------------------------ scheda */

export async function initiativeDetail(db: Executor, p: Principal, ini: IniRec, access: Access) {
  const refDay = today();
  const [w, people, settings, mode, zero, decisions] = await Promise.all([
    worldOf(db, p.tenantId, ini),
    peopleOf(db, p.tenantId),
    valueSettings(db, p.tenantId),
    tenantModeOf(db, p.tenantId),
    zeroReasons(db, p.tenantId, ini.id),
    initiativeDecisions(db, p.tenantId, ini.id),
  ]);
  const nt = await nextTexts(db, p.tenantId, w, people, mode);
  const showRows = access === 'full';
  const showNotes = access !== 'summary';
  const counting = w.costs.filter((c) => c.countsNow);
  const byCategory = COST_CATEGORIES.map((c) => {
    const of = counting.filter((x) => x.category === c);
    return {
      category: c,
      label: CATEGORY_LABEL[c],
      plannedEur: eur(of.filter((x) => x.kind === 'planned').reduce((s, x) => s + x.amountEur, 0)),
      actualEur: eur(of.filter((x) => x.kind === 'actual').reduce((s, x) => s + x.amountEur, 0)),
      afterRetirementEur: eur(of.filter((x) => x.afterRetirement && x.kind === 'planned').reduce((s, x) => s + x.amountEur, 0)),
      zeroReason: showNotes ? zero.get(c)?.reason ?? null : null,
      isExitCost: c === 'decommissioning',
    };
  });
  const internal = counting.filter((c) => c.internalDays !== null && c.kind === 'planned');
  const days = internal.reduce((s, c) => s + (c.internalDays ?? 0), 0);
  const rates = [...new Set(internal.map((c) => c.rateEur))];
  const lastApproval = [...decisions].reverse().find((d) => d.kind === 'approval' && d.outcome === 'approve') ?? null;

  // permessi calcolati dal punto unico (assente = no)
  const draft = ini.status === 'draft';
  const writer = ini.proposedBy === p.userId || p.role === 'caio';
  const canRecordBaseline: Record<string, boolean> = {};
  const canRecordMeasure: Record<string, boolean> = {};
  if ((VALUE_MEASURERS as readonly string[]).includes(p.role)) {
    for (const b of w.benefits) {
      if (draft && b.baselineValue === null) canRecordBaseline[b.id] = (await decideValueAct(db, p.tenantId, p, { act: 'baseline.record', initiativeId: ini.id, benefitId: b.id })).allowed;
      const doneThisCycle = w.measures.some((m) => m.benefitId === b.id && m.cycle === ini.measureCycle);
      if (ini.status === 'approved' && !doneThisCycle && b.firstMeasureOn <= refDay) canRecordMeasure[b.id] = (await decideValueAct(db, p.tenantId, p, { act: 'measure.record', initiativeId: ini.id, benefitId: b.id })).allowed;
    }
  }
  const approvalTask = w.openTasks.find((t) => t.category === 'initiative_approval') ?? null;
  const reviewTask = w.openTasks.find((t) => t.category === 'initiative_review') ?? null;
  const canDecide = !!approvalTask && ini.status === 'awaiting_decision' && (await decideValueAct(db, p.tenantId, p, { act: 'initiative.decide', initiativeId: ini.id, task: approvalTask })).allowed;
  const canReview = !!reviewTask && ini.status === 'in_review' && (await decideValueAct(db, p.tenantId, p, { act: 'initiative.review', initiativeId: ini.id, cycle: ini.measureCycle, task: reviewTask })).allowed;
  const permissions = {
    canEdit: draft && writer,
    canSubmit: draft && writer,
    canAddPlannedCost: draft && (writer || p.role === 'compliance' || p.role === 'procurement'),
    canAddActualCost: ACTUAL_COST_WRITERS.includes(p.role) && ini.status !== 'rejected',
    canAddBenefit: draft && (writer || p.role === 'compliance') && w.benefits.length < 3,
    canRecordBaseline,
    canRecordMeasure,
    canDecide,
    canReview,
  };

  const checks = draft ? await gateOf(db, p.tenantId, ini) : [];
  let primaryAction: { kind: string; label: string; anchor: string } | null = null;
  if (canDecide) primaryAction = { kind: 'decide', label: 'Approva o rinvia', anchor: 'decisione' };
  else if (canReview) primaryAction = { kind: 'review', label: 'Decidi il riesame', anchor: 'riesame' };
  else if (Object.values(canRecordBaseline).some(Boolean)) primaryAction = { kind: 'record_baseline', label: 'Rileva il valore di partenza', anchor: 'benefici' };
  else if (Object.values(canRecordMeasure).some(Boolean)) primaryAction = { kind: 'record_measure', label: 'Registra la misura', anchor: 'benefici' };
  else if (permissions.canEdit) primaryAction = { kind: checks.every((c) => c.satisfied) ? 'submit' : 'complete', label: checks.every((c) => c.satisfied) ? 'Invia alla decisione' : 'Completa il caso', anchor: 'caso' };

  const history = await db
    .select()
    .from(auditEvents)
    .where(and(eq(auditEvents.tenantId, p.tenantId), eq(auditEvents.entityType, 'initiative'), eq(auditEvents.entityId, ini.id)))
    .orderBy(asc(auditEvents.seq));
  const stepIdx = { draft: 0, awaiting_decision: 1, approved: 2, in_review: 3, stopped: 3, rejected: 1 }[ini.status];
  const steps = ['Preparazione', 'Decisione', 'Misura', 'Riesame'].map((label, i) => ({ key: ['preparation', 'decision', 'measure', 'review'][i], label, state: i < stepIdx ? 'done' : i === stepIdx ? 'current' : 'todo' }));

  return {
    id: ini.id,
    code: ini.code,
    title: ini.title,
    objectiveText: ini.objectiveText,
    withoutAi: ini.withoutAi,
    processName: ini.processName,
    origin: ini.origin,
    originLabel: ORIGIN_LABEL[ini.origin as keyof typeof ORIGIN_LABEL] ?? ini.origin,
    originRef: ini.originRef,
    horizonYears: ini.horizonYears,
    status: ini.status,
    statusLabel: STATUS_LABEL[ini.status],
    deferCount: ini.deferCount,
    nextMeasureOn: ini.nextMeasureOn,
    measureCycle: ini.measureCycle,
    proposedByName: nameOf(people, ini.proposedBy),
    version: ini.version,
    createdAt: ini.createdAt,
    updatedAt: ini.updatedAt,
    systems: w.systems.map((s) => ({ id: s.id, name: s.name, shortName: s.shortName ?? s.name, lifecycleStatus: s.lifecycleStatus })),
    visibility: access,
    frozenNotice: ini.packageFrozenAt ? `Questo valore è stato fissato all’approvazione del ${longDate(ini.packageFrozenAt)}. Non si cambia: se serve, il riesame può correggere la strada, non l’obiettivo.` : null,
    package: ini.packageHash
      ? {
          frozenAt: ini.packageFrozenAt,
          hash: ini.packageHash,
          decidedBy: nameOf(people, lastApproval?.decidedBy),
          items: [
            { label: 'Obiettivo', value: ini.objectiveText },
            { label: 'Che cosa faremmo senza AI', value: ini.withoutAi ?? '' },
            { label: 'Processo', value: ini.processName },
            { label: 'Orizzonte', value: `${ini.horizonYears} ${ini.horizonYears === 1 ? 'anno' : 'anni'}` },
            ...w.benefits.map((b) => ({ label: `Beneficio${b.isPrimary ? ' principale' : ''}: ${b.metric}`, value: `partenza ${b.baselineValue === null ? '—' : `${numText(b.baselineValue)} ${b.unit}`} → obiettivo ${numText(b.targetValue)} ${b.unit}; ${METHOD_LABEL[b.comparisonMethod] ?? b.comparisonMethod}; prima misura il ${longDate(b.firstMeasureOn)}` })),
          ],
        }
      : null,
    costs: {
      byCategory,
      totals: costSummary(w.costs),
      rows: showRows ? w.costs.map((c) => costRowView(c, people)) : null,
      internalTimeNote: internal.length ? `${numText(days)} giornate × ${rates.length === 1 ? eurText(rates[0] ?? 0) : 'tariffe diverse'} (tempo interno, tariffa fissata su ogni riga)` : null,
      zeroNotice: 'Perché questa voce è a zero? Una riga basta.',
    },
    benefits: w.benefits.map((b) => benefitView(b, w.measures, settings.benefitTolerancePct, people, refDay)),
    decisions: decisions.map((d) => ({
      id: d.id,
      kind: d.kind,
      outcome: d.outcome,
      outcomeLabel: OUTCOME_LABEL[d.outcome] ?? d.outcome,
      prospectiveAnswer: d.prospectiveAnswer,
      prospectiveLabel: d.prospectiveAnswer ? PROSPECTIVE_LABEL[d.prospectiveAnswer] : null,
      missingElement: d.missingElement,
      deferUntil: d.deferUntil,
      whatChanges: showNotes ? d.whatChanges : null,
      nextMeasureOn: d.nextMeasureOn,
      stopPlan: showNotes ? d.stopPlan : null,
      rationale: showNotes ? d.rationale : null,
      packageHash: d.packageHash,
      cycle: d.cycle,
      decidedByName: nameOf(people, d.decidedBy),
      decidedAt: d.decidedAt,
    })),
    checks,
    steps,
    nextStep: { primaryAction, heading: primaryAction ? `Tocca a te: ${primaryAction.label.toLowerCase()}` : nt.waitingFor ? `In attesa di ${nt.waitingFor.name} (${nt.waitingFor.roleLabel})` : STATUS_LABEL[ini.status] },
    whatHappensNext: nt.whatHappensNext,
    waitingFor: nt.waitingFor,
    signals: signalsOf(w, settings.benefitTolerancePct, refDay),
    reviewQuestion: ini.status === 'in_review' ? { question: 'Sapendo quello che sappiamo oggi, la avvieremmo?', note: 'I costi già sostenuti non contano per questa scelta.' } : null,
    history: showNotes ? await auditItemsView(db, p.tenantId, history, p.role) : (await auditItemsView(db, p.tenantId, history, p.role)).map((h) => ({ ...h, rationale: null, before: null, after: null })),
    permissions,
  };
}

/* ------------------------------------------------------------------------------------------------ spunti */

type Suggestion = {
  source: { type: 'wizard_session' | 'registry_system' | 'shadow_case'; id: string; label: string };
  prefill: { title: string; objectiveText: string | null; processName: string; systemIds: string[]; origin: 'wizard' | 'registry' | 'shadow_ai'; originRef: string };
  hints: { category: string; text: string; amountEur?: number; source?: string }[];
  workplaceNotice: string | null;
};
export async function initiativeSuggestions(db: Executor, p: Principal): Promise<Suggestion[]> {
  if (!PROPOSER_ROLES.includes(p.role)) return [];
  const used = await rows<{ origin_ref: string | null; system_id: string | null }>(
    db,
    sql`select i.origin_ref, x.system_id from initiatives i left join initiative_systems x on x.initiative_id = i.id and x.tenant_id = i.tenant_id where i.tenant_id = ${p.tenantId}`,
  );
  const usedRefs = new Set(used.map((u) => u.origin_ref).filter(Boolean));
  const usedSystems = new Set(used.map((u) => u.system_id).filter(Boolean));
  const ownOnly = p.role === 'system_owner';
  const systems = await rows<{ id: string; name: string; short_name: string | null; purpose: string | null; process: string | null; lifecycle_status: string; owner_id: string | null; profile: Record<string, unknown> | null }>(
    db,
    sql`select id, name, short_name, purpose, process, lifecycle_status::text as lifecycle_status, owner_id, profile from ai_systems where tenant_id = ${p.tenantId} and lifecycle_status <> 'retired' order by name`,
  );
  const sysById = new Map(systems.map((s) => [s.id, s]));
  const hintsFor = async (systemId: string | null): Promise<Suggestion['hints']> => {
    if (!systemId) return [];
    const out: Suggestion['hints'] = [];
    const vs = await rows<{ name: string; exit_cost_estimate: string | null }>(
      db,
      sql`select v.name, e.exit_cost_estimate from vendor_system_links l join vendors v on v.id = l.vendor_id and v.tenant_id = l.tenant_id
          left join vendor_exit_plans e on e.vendor_id = v.id and e.tenant_id = v.tenant_id
          where l.tenant_id = ${p.tenantId} and l.system_id = ${systemId} and (l.valid_until is null or l.valid_until >= ${today()}) order by v.name`,
    );
    for (const v of vs) {
      out.push({ category: 'licences_services', text: `Fornitore collegato all’impiego: ${v.name}. Ricorda il canone.` });
      if (v.exit_cost_estimate !== null) out.push({ category: 'decommissioning', text: `Piano d’uscita del fornitore: costo stimato ${eurText(eur(v.exit_cost_estimate))}.`, amountEur: eur(v.exit_cost_estimate), source: 'exit_plan' });
    }
    return out;
  };
  const notice = (systemId: string | null) => {
    const prof = systemId ? sysById.get(systemId)?.profile ?? {} : {};
    return prof && (prof.usedInWorkplace === true || prof.affectsWorkOrganisation === true) ? 'Il sistema è usato sul lavoro delle persone: se misuri tempi o carichi, serve la scheda di rilevazione.' : null;
  };
  const out: Suggestion[] = [];
  // Wizard: sessioni inviate (o in esame, confermate) non ancora diventate iniziativa
  const sessions = await rows<{ id: string; title: string | null; system_id: string | null; author_id: string; submitted_at: string | null; use_cases: { title: string | null; systemId: string | null }[] }>(
    db,
    sql`select id, title, system_id, author_id, submitted_at::text as submitted_at, use_cases from wizard_sessions where tenant_id = ${p.tenantId} and status in ('inviata', 'in_esame', 'confermata') order by submitted_at desc nulls last`,
  );
  for (const s of sessions) {
    if (usedRefs.has(s.id)) continue;
    const sysId = s.system_id ?? s.use_cases?.find((u) => u.systemId)?.systemId ?? null;
    const sys = sysId ? sysById.get(sysId) : undefined;
    if (ownOnly && s.author_id !== p.userId && sys?.owner_id !== p.userId) continue;
    const title = s.title ?? s.use_cases?.[0]?.title ?? sys?.name ?? 'Nuovo progetto';
    out.push({
      source: { type: 'wizard_session', id: s.id, label: `Nuovo progetto «${title}» (Wizard${s.submitted_at ? `, ${longDate(s.submitted_at)}` : ''})` },
      prefill: { title: title.slice(0, 120), objectiveText: sys?.purpose ?? null, processName: (sys?.process ?? title).slice(0, 120), systemIds: sys ? [sys.id] : [], origin: 'wizard', originRef: s.id },
      hints: await hintsFor(sysId),
      workplaceNotice: notice(sysId),
    });
  }
  // registro: impieghi in preparazione, sperimentazione o avvio senza iniziativa
  for (const s of systems) {
    if (!['draft', 'pilot', 'onboarding'].includes(s.lifecycle_status) || usedSystems.has(s.id) || usedRefs.has(s.id)) continue;
    if (ownOnly && s.owner_id !== p.userId) continue;
    if (out.some((x) => x.prefill.systemIds.includes(s.id))) continue;
    out.push({
      source: { type: 'registry_system', id: s.id, label: `Impiego «${s.short_name ?? s.name}» (${s.lifecycle_status === 'pilot' ? 'in sperimentazione' : s.lifecycle_status === 'onboarding' ? 'in avvio' : 'in preparazione'}, registro)` },
      prefill: { title: (s.short_name ?? s.name).slice(0, 120), objectiveText: s.purpose, processName: (s.process ?? s.name).slice(0, 120), systemIds: [s.id], origin: 'registry', originRef: s.id },
      hints: await hintsFor(s.id),
      workplaceNotice: notice(s.id),
    });
  }
  // usi non autorizzati con un esito che apre un progetto (solo chi governa i casi)
  if (p.role === 'caio' || p.role === 'compliance') {
    const cases = await rows<{ id: string; code: string; tool_name: string; resolution: { outcome?: string } | null; regularisation_system_id: string | null }>(
      db,
      sql`select id, code, tool_name, resolution, regularisation_system_id from shadow_ai_cases where tenant_id = ${p.tenantId} order by code`,
    );
    for (const c of cases) {
      if (usedRefs.has(c.id) || !['regularised', 'regularised_with_conditions', 'trial'].includes(c.resolution?.outcome ?? '')) continue;
      const sysId = c.regularisation_system_id;
      const sys = sysId ? sysById.get(sysId) : undefined;
      out.push({
        source: { type: 'shadow_case', id: c.id, label: `Uso non autorizzato di «${c.tool_name}» da regolarizzare` },
        prefill: { title: `Uso regolare di ${c.tool_name}`.slice(0, 120), objectiveText: sys?.purpose ?? null, processName: (sys?.process ?? c.tool_name).slice(0, 120), systemIds: sys ? [sys.id] : [], origin: 'shadow_ai', originRef: c.id },
        hints: await hintsFor(sysId),
        workplaceNotice: notice(sysId),
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------ relazione al vertice */

/**
 * Sezione 10 della relazione al vertice («Benefici e andamento economico»): righe `ReportItem` (contratto report R.3).
 * Presidio spento → `moduleActive: false` e nessuna riga (la sezione resta «Non ancora misurato», mai zero). Nessuna
 * misura scaduta → `empty: true`. Da collegare nel generatore della relazione (modulo di un altro agente).
 */
export async function valueBoardSummary(db: Executor, tenantId: string) {
  const asOf = today();
  if (!(await activeModules(db, tenantId)).has(MODULE)) return { moduleActive: false, empty: true, asOf, items: [] as ReportItem[] };
  const settings = await valueSettings(db, tenantId);
  const all = await listInitiatives(db, tenantId);
  const ws: World[] = [];
  for (const ini of all) if (['approved', 'in_review', 'stopped'].includes(ini.status)) ws.push(await worldOf(db, tenantId, ini));
  const source = 'Iniziative e valore';
  const fact = (o: Omit<ReportItem, 'nature' | 'natureLabel' | 'source' | 'asOf'>, nature: 'fact' | 'estimate' = 'fact'): ReportItem => ({ ...o, nature, natureLabel: nature === 'fact' ? 'Fatto' : 'Stima', source, asOf });
  const items: ReportItem[] = [];
  const tot = benefitsOnTarget(ws, settings.benefitTolerancePct, asOf);
  items.push(fact({ key: 'benefits_on_target', text: `Benefici raggiunti: ${tot.numerator} su ${tot.denominator} misure scadute (una misura mai registrata conta come non raggiunta)`, numerator: tot.numerator, denominator: tot.denominator, headline: 'Benefici raggiunti', href: '/iniziative' }));
  for (const fam of ['operational', 'economic', 'qualitative']) {
    const f = benefitsOnTarget(ws, settings.benefitTolerancePct, asOf, fam);
    if (f.denominator) items.push(fact({ key: `benefits_on_target_${fam}`, text: `Benefici ${FAMILY_LABEL[fam].toLowerCase()}: ${f.numerator} su ${f.denominator} raggiunti`, numerator: f.numerator, denominator: f.denominator }));
  }
  if (tot.estimates) items.push(fact({ key: 'benefits_estimated', text: `${tot.estimates} ${tot.estimates === 1 ? 'beneficio è stimato' : 'benefici sono stimati'} da esperti: non sommati ai benefici misurati`, value: tot.estimates }, 'estimate'));
  // risparmi: realizzati (misure economiche di fatto) sul promesso; 0 € finché manca la decisione organizzativa
  const econ = ws.flatMap((w) => w.benefits.filter((b) => b.family === 'economic').map((b) => ({ b, w })));
  if (econ.length) {
    const promised = eur(econ.reduce((s, { b }) => s + Math.max(0, expectedEffect(b.direction, b.baselineValue, b.targetValue) ?? 0), 0));
    const realised = eur(econ.reduce((s, { b, w }) => s + w.measures.filter((m) => m.benefitId === b.id && !m.notMeasured && m.provenance === 'fact').reduce((x, m) => x + Math.max(0, m.attributableEffect ?? 0), 0), 0));
    items.push(
      fact({
        key: 'savings_realised',
        text: realised > 0 ? `Risparmi realizzati: ${eurText(realised)} su ${eurText(promised)} promessi` : `Risparmi realizzati: 0 € su ${eurText(promised)} promessi: manca la decisione organizzativa che trasforma il beneficio in risparmio`,
        numerator: realised,
        denominator: promised,
        unit: '€',
      }),
    );
  }
  const planned = eur(ws.reduce((s, w) => s + costSummary(w.costs).plannedHorizonEur, 0));
  const actual = eur(ws.reduce((s, w) => s + costSummary(w.costs).actualToDateEur, 0));
  if (ws.length) items.push(fact({ key: 'cost_vs_planned', text: `Costo sostenuto: ${eurText(actual)} su ${eurText(planned)} previsti per l’intero orizzonte`, numerator: actual, denominator: planned, unit: '€', headline: 'Costo sostenuto' }));
  const stopped = all.filter((i) => i.status === 'stopped').length;
  items.push(fact({ key: 'initiatives_stopped', text: `Iniziative fermate: ${stopped}`, value: stopped }));
  const twice = all.filter((i) => i.deferCount >= 2 && (i.status === 'draft' || i.status === 'awaiting_decision'));
  if (twice.length) items.push(fact({ key: 'deferred_twice', text: `Iniziative rinviate due volte di seguito: ${twice.length} (${twice.map((i) => i.code).join(', ')}): la prossima decisione la prende il vertice`, value: twice.length }));
  const year = asOf.slice(0, 4);
  const cap = eur((await capacityCosts(db, tenantId)).filter((c) => c.countsNow && c.period.startsWith(year)).reduce((s, c) => s + c.amountEur, 0));
  items.push(fact({ key: 'capacity_cost', text: `Costo della capacità ${year} (costi comuni, non ripartiti sulle iniziative): ${eurText(cap)}`, value: cap, unit: '€' }));
  return { moduleActive: true, empty: tot.denominator === 0 && ws.length === 0, asOf, items };
}
export type ReportItem = {
  key: string;
  text: string;
  numerator?: number;
  denominator?: number;
  value?: number;
  unit?: string;
  nature: 'fact' | 'estimate';
  natureLabel: string;
  source: string;
  asOf: string;
  headline?: string;
  href?: string;
};
