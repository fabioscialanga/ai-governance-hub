/**
 * Iniziative e valore (contratto ini-0.1.0): scritture. Ogni atto che rileva, misura, decide o rettifica al ribasso
 * passa dal punto unico (`policy.decideValueAct`); ogni persona a cui va un'attività la sceglie il punto unico
 * (`policy.pickInitiativeAssignee`, che usa `pickDecider` con le parti in causa e le loro origini). Ogni cambio di stato
 * scrive nel registro (`recordEvent`, mai insert diretti). Le regole più importanti le tiene anche il database
 * (migrazione 0045: congelamento, sola aggiunta, effetto calcolato, mai misure per persona): qui si controllano prima,
 * con errori spiegati.
 *
 * Gli stati si scrivono in SQL (mai come letterali `status: '…'`): la transizione la controlla il trigger
 * `agh_initiative_guard`.
 */
import { and, eq } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { tasks } from '../db/schema.js';
import type { Principal } from '../auth/types.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, forbidden, notFound, validationError } from '../errors.js';
import { enqueueNotification } from '../notifications/index.js';
import { addDays, addMonths, today } from '../util/dates.js';
import { now } from '../util/clock.js';
import { tenantModeOf } from '../workflow/engine.js';
import { assertAllowed, decideValueAct, pickInitiativeAssignee, type InitiativeScope } from './policy.js';
import {
  ACTUAL_COST_WRITERS,
  CAPACITY_WRITERS,
  CATEGORY_LABEL,
  COST_CATEGORIES,
  DEFAULT_SETTINGS,
  FULL_READERS,
  MODULE,
  OUTCOME_LABEL,
  PROPOSER_ROLES,
  PROSPECTIVE_LABEL,
  ROLE_LABEL,
  SUBJECT_TYPE,
  eur,
  eurText,
  gateChecks,
  isTechnicalActivityMetric,
  longDate,
  numText,
  packageHash,
  periodText,
  type CostCategory,
  type FrozenPackage,
  type GateCheck,
  type InitiativeStatus,
} from './initiatives-rules.js';

type Row = Record<string, unknown>;
const rows = async <T = Row>(db: Executor, q: ReturnType<typeof sql>) => (await db.execute(q)).rows as T[];
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const day = (v: unknown) => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

/* ------------------------------------------------------------------------------------------------ lettura di base */

export type IniRec = {
  id: string;
  tenantId: string;
  code: string;
  title: string;
  objectiveText: string;
  processName: string;
  withoutAi: string | null;
  origin: string;
  originRef: string | null;
  horizonYears: number;
  status: InitiativeStatus;
  deferCount: number;
  packageHash: string | null;
  packageFrozenAt: string | null;
  nextMeasureOn: string | null;
  measureCycle: number;
  proposedBy: string;
  version: number;
  createdAt: string;
  updatedAt: string;
};
function mapIni(r: Row): IniRec {
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    code: String(r.code),
    title: String(r.title),
    objectiveText: String(r.objective_text),
    processName: String(r.process_name),
    withoutAi: str(r.without_ai),
    origin: String(r.origin),
    originRef: str(r.origin_ref),
    horizonYears: Number(r.horizon_years),
    status: String(r.status) as InitiativeStatus,
    deferCount: Number(r.defer_count),
    packageHash: str(r.package_hash),
    packageFrozenAt: r.package_frozen_at ? new Date(r.package_frozen_at as string).toISOString() : null,
    nextMeasureOn: day(r.next_measure_on),
    measureCycle: Number(r.measure_cycle),
    proposedBy: String(r.proposed_by),
    version: Number(r.version),
    createdAt: new Date(r.created_at as string).toISOString(),
    updatedAt: new Date(r.updated_at as string).toISOString(),
  };
}
export async function loadInitiative(db: Executor, tenantId: string, id: string, lock = false): Promise<IniRec | null> {
  const r = (await rows(db, lock ? sql`select * from initiatives where tenant_id = ${tenantId} and id = ${id} for update` : sql`select * from initiatives where tenant_id = ${tenantId} and id = ${id}`))[0];
  return r ? mapIni(r) : null;
}
export async function listInitiatives(db: Executor, tenantId: string): Promise<IniRec[]> {
  return (await rows(db, sql`select * from initiatives where tenant_id = ${tenantId} order by code`)).map(mapIni);
}

export type IniSystem = { id: string; name: string; shortName: string | null; ownerId: string | null; lifecycleStatus: string; aiActCategory: string | null };
export async function initiativeSystems(db: Executor, tenantId: string, initiativeId: string): Promise<IniSystem[]> {
  return (
    await rows(
      db,
      sql`select s.id, s.name, s.short_name, s.owner_id, s.lifecycle_status::text as lifecycle_status, s.ai_act_category::text as ai_act_category
          from initiative_systems x join ai_systems s on s.id = x.system_id and s.tenant_id = x.tenant_id
          where x.tenant_id = ${tenantId} and x.initiative_id = ${initiativeId} order by s.name`,
    )
  ).map((r) => ({ id: String(r.id), name: String(r.name), shortName: str(r.short_name), ownerId: str(r.owner_id), lifecycleStatus: String(r.lifecycle_status), aiActCategory: str(r.ai_act_category) }));
}

export type CostRec = {
  id: string;
  scope: string;
  initiativeId: string | null;
  category: CostCategory;
  nature: string;
  kind: 'planned' | 'actual';
  period: string;
  amountEur: number;
  internalDays: number | null;
  rateEur: number | null;
  isEstimate: boolean;
  afterRetirement: boolean;
  source: string;
  note: string | null;
  correctsId: string | null;
  rationale: string | null;
  enteredBy: string;
  createdAt: string;
  /** false se una riga successiva la rettifica (smette di contare) */
  countsNow: boolean;
  correctedById: string | null;
};
function mapCost(r: Row): Omit<CostRec, 'countsNow' | 'correctedById'> {
  return {
    id: String(r.id),
    scope: String(r.scope),
    initiativeId: str(r.initiative_id),
    category: String(r.category) as CostCategory,
    nature: String(r.nature),
    kind: String(r.kind) as 'planned' | 'actual',
    period: String(r.period),
    amountEur: eur(r.amount_eur),
    internalDays: num(r.internal_days),
    rateEur: num(r.rate_eur),
    isEstimate: !!r.is_estimate,
    afterRetirement: !!r.after_retirement,
    source: String(r.source),
    note: str(r.note),
    correctsId: str(r.corrects_id),
    rationale: str(r.rationale),
    enteredBy: String(r.entered_by),
    createdAt: new Date(r.created_at as string).toISOString(),
  };
}
const withCorrections = (list: Omit<CostRec, 'countsNow' | 'correctedById'>[]): CostRec[] => {
  const by = new Map(list.filter((c) => c.correctsId).map((c) => [c.correctsId!, c.id]));
  return list.map((c) => ({ ...c, countsNow: !by.has(c.id), correctedById: by.get(c.id) ?? null }));
};
export async function initiativeCosts(db: Executor, tenantId: string, initiativeId: string): Promise<CostRec[]> {
  return withCorrections((await rows(db, sql`select * from initiative_costs where tenant_id = ${tenantId} and initiative_id = ${initiativeId} order by created_at, id`)).map(mapCost));
}
export async function capacityCosts(db: Executor, tenantId: string): Promise<CostRec[]> {
  return withCorrections((await rows(db, sql`select * from initiative_costs where tenant_id = ${tenantId} and scope = 'capacity' order by created_at, id`)).map(mapCost));
}
export async function zeroReasons(db: Executor, tenantId: string, initiativeId: string): Promise<Map<string, { reason: string; enteredBy: string }>> {
  return new Map(
    (await rows(db, sql`select category, reason, entered_by from initiative_zero_reasons where tenant_id = ${tenantId} and initiative_id = ${initiativeId}`)).map((r) => [
      String(r.category),
      { reason: String(r.reason), enteredBy: String(r.entered_by) },
    ]),
  );
}

export type BenefitRec = {
  id: string;
  initiativeId: string;
  family: string;
  metric: string;
  unit: string;
  definition: string;
  direction: 'decrease' | 'increase';
  targetValue: number;
  comparisonMethod: string;
  comparisonNote: string | null;
  firstMeasureOn: string;
  measuredOnStaff: boolean;
  realisingDecision: string | null;
  baselineValue: number | null;
  baselinePeriod: string | null;
  baselineSource: string | null;
  baselineRecordedBy: string | null;
  baselineRecordedAt: string | null;
  declaredBy: string;
  isPrimary: boolean;
  createdAt: string;
};
function mapBenefit(r: Row): BenefitRec {
  return {
    id: String(r.id),
    initiativeId: String(r.initiative_id),
    family: String(r.family),
    metric: String(r.metric),
    unit: String(r.unit),
    definition: String(r.definition),
    direction: String(r.direction) as 'decrease' | 'increase',
    targetValue: Number(r.target_value),
    comparisonMethod: String(r.comparison_method),
    comparisonNote: str(r.comparison_note),
    firstMeasureOn: day(r.first_measure_on)!,
    measuredOnStaff: !!r.measured_on_staff,
    realisingDecision: str(r.realising_decision),
    baselineValue: num(r.baseline_value),
    baselinePeriod: str(r.baseline_period),
    baselineSource: str(r.baseline_source),
    baselineRecordedBy: str(r.baseline_recorded_by),
    baselineRecordedAt: r.baseline_recorded_at ? new Date(r.baseline_recorded_at as string).toISOString() : null,
    declaredBy: String(r.declared_by),
    isPrimary: !!r.is_primary,
    createdAt: new Date(r.created_at as string).toISOString(),
  };
}
export async function initiativeBenefits(db: Executor, tenantId: string, initiativeId: string): Promise<BenefitRec[]> {
  return (await rows(db, sql`select * from initiative_benefits where tenant_id = ${tenantId} and initiative_id = ${initiativeId} order by is_primary desc, created_at, id`)).map(mapBenefit);
}

export type MeasureRec = {
  id: string;
  benefitId: string;
  cycle: number;
  notMeasured: boolean;
  period: string | null;
  measuredOn: string;
  observedValue: number | null;
  comparisonValue: number | null;
  attributableEffect: number | null;
  provenance: string | null;
  uncertaintyLow: number | null;
  uncertaintyHigh: number | null;
  aggregation: string | null;
  eligibleCases: number | null;
  treatedCases: number | null;
  source: string | null;
  rationale: string | null;
  recordedBy: string;
  createdAt: string;
};
function mapMeasure(r: Row): MeasureRec {
  return {
    id: String(r.id),
    benefitId: String(r.benefit_id),
    cycle: Number(r.cycle),
    notMeasured: !!r.not_measured,
    period: str(r.period),
    measuredOn: day(r.measured_on)!,
    observedValue: num(r.observed_value),
    comparisonValue: num(r.comparison_value),
    attributableEffect: num(r.attributable_effect),
    provenance: str(r.provenance),
    uncertaintyLow: num(r.uncertainty_low),
    uncertaintyHigh: num(r.uncertainty_high),
    aggregation: str(r.aggregation),
    eligibleCases: num(r.eligible_cases),
    treatedCases: num(r.treated_cases),
    source: str(r.source),
    rationale: str(r.rationale),
    recordedBy: String(r.recorded_by),
    createdAt: new Date(r.created_at as string).toISOString(),
  };
}
export async function initiativeMeasurements(db: Executor, tenantId: string, initiativeId: string): Promise<MeasureRec[]> {
  return (
    await rows(
      db,
      sql`select m.* from benefit_measurements m join initiative_benefits b on b.id = m.benefit_id and b.tenant_id = m.tenant_id
          where m.tenant_id = ${tenantId} and b.initiative_id = ${initiativeId} order by m.cycle, m.measured_on, m.created_at`,
    )
  ).map(mapMeasure);
}

export type DecisionRec = {
  id: string;
  kind: 'approval' | 'review';
  outcome: string;
  prospectiveAnswer: string | null;
  missingElement: string | null;
  deferUntil: string | null;
  whatChanges: string | null;
  nextMeasureOn: string | null;
  stopPlan: { whatStops: string; systemsToConsiderRetiring: string[]; afterStopCostEur: number } | null;
  rationale: string;
  packageHash: string | null;
  cycle: number;
  taskId: string | null;
  decidedBy: string;
  decidedAt: string;
};
export async function initiativeDecisions(db: Executor, tenantId: string, initiativeId: string): Promise<DecisionRec[]> {
  return (await rows(db, sql`select * from initiative_decisions where tenant_id = ${tenantId} and initiative_id = ${initiativeId} order by decided_at, id`)).map((r) => ({
    id: String(r.id),
    kind: String(r.kind) as 'approval' | 'review',
    outcome: String(r.outcome),
    prospectiveAnswer: str(r.prospective_answer),
    missingElement: str(r.missing_element),
    deferUntil: day(r.defer_until),
    whatChanges: str(r.what_changes),
    nextMeasureOn: day(r.next_measure_on),
    stopPlan: (r.stop_plan as DecisionRec['stopPlan']) ?? null,
    rationale: String(r.rationale),
    packageHash: str(r.package_hash),
    cycle: Number(r.cycle),
    taskId: str(r.task_id),
    decidedBy: String(r.decided_by),
    decidedAt: new Date(r.decided_at as string).toISOString(),
  }));
}

export type IniTask = { id: string; category: string; kind: string; status: string; assigneeId: string | null; dueDate: string | null; outcome: string | null; createdAt: Date; facts: { label: string; value: string; raw?: string }[] };
export async function initiativeTasks(db: Executor, tenantId: string, initiativeId: string, status: 'open' | 'any' = 'open'): Promise<IniTask[]> {
  const list = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.tenantId, tenantId), eq(tasks.subjectType, SUBJECT_TYPE), eq(tasks.subjectId, initiativeId), ...(status === 'open' ? [eq(tasks.status, 'open')] : [])));
  return list.map((t) => ({ id: t.id, category: t.category, kind: t.kind, status: t.status, assigneeId: t.assigneeId, dueDate: t.dueDate, outcome: t.outcome, createdAt: t.createdAt, facts: t.facts ?? [] }));
}

export type ValueSettings = { internalDayRateEur: number; horizonYears: number; minMonthsBeforeMeasure: number; benefitTolerancePct: number; version: number; updatedBy: string | null; updatedAt: string | null };
export async function valueSettings(db: Executor, tenantId: string): Promise<ValueSettings> {
  const [r] = await rows(db, sql`select * from value_settings where tenant_id = ${tenantId}`);
  if (!r) return { ...DEFAULT_SETTINGS, version: 0, updatedBy: null, updatedAt: null };
  return {
    internalDayRateEur: eur(r.internal_day_rate_eur),
    horizonYears: Number(r.horizon_years),
    minMonthsBeforeMeasure: Number(r.min_months_before_measure),
    benefitTolerancePct: Number(r.benefit_tolerance_pct),
    version: Number(r.version),
    updatedBy: str(r.updated_by),
    updatedAt: r.updated_at ? new Date(r.updated_at as string).toISOString() : null,
  };
}

/* ------------------------------------------------------------------------------------------------ chi vede */

export type Access = 'full' | 'own' | 'summary';
/**
 * Chi vede un'iniziativa (contratto §4): caio, compliance, procurement, auditor tutto; chi l'ha proposta e chi ha (o ha
 * avuto) un'attività su di essa tutto; il vertice il quadro sintetico (senza righe di costo né note); il responsabile di
 * un impiego collegato i totali per voce. Gli altri: come inesistente (404).
 */
export async function initiativeAccess(db: Executor, p: Principal, ini: IniRec): Promise<Access | null> {
  if (FULL_READERS.includes(p.role)) return 'full';
  if (ini.proposedBy === p.userId) return 'full';
  // il vertice vede tutto solo mentre deve decidere (attività aperta); altrimenti il quadro sintetico
  const mine = await rows<{ status: string }>(db, sql`select status::text as status from tasks where tenant_id = ${p.tenantId} and subject_type = ${SUBJECT_TYPE} and subject_id = ${ini.id} and assignee_id = ${p.userId}`);
  if (p.role === 'board') return mine.some((t) => t.status === 'open') ? 'full' : 'summary';
  if (mine.length) return 'full';
  if (p.role === 'system_owner') {
    const own = await rows(db, sql`select 1 from initiative_systems x join ai_systems s on s.id = x.system_id and s.tenant_id = x.tenant_id where x.tenant_id = ${p.tenantId} and x.initiative_id = ${ini.id} and s.owner_id = ${p.userId} limit 1`);
    if (own.length) return 'own';
  }
  return null;
}
export async function visibleInitiative(db: Executor, p: Principal, id: string, lock = false): Promise<{ ini: IniRec; access: Access }> {
  const ini = await loadInitiative(db, p.tenantId, id, lock);
  const access = ini ? await initiativeAccess(db, p, ini) : null;
  if (!ini || !access) throw notFound('Iniziativa');
  return { ini, access };
}

/* ------------------------------------------------------------------------------------------------ errori del database */

/** Errore PostgreSQL (eventualmente avvolto da Drizzle in `cause`). */
function pgOf(err: unknown): { code?: string; constraint?: string; message?: string } | null {
  let e = err as { code?: unknown; cause?: unknown } | null;
  for (let i = 0; e && i < 4; e = e.cause as typeof e, i++) if (typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) return e as { code?: string; constraint?: string; message?: string };
  return null;
}
/**
 * Le reti del database (0045) con errori spiegati: il server controlla prima, ma una corsa tra due richieste o una
 * strada non prevista finisce qui, mai in un 500.
 */
export function valueDbError(err: unknown): AppError | null {
  const pg = pgOf(err);
  if (!pg) return null;
  const m = pg.message ?? '';
  if (pg.code === '23505' && pg.constraint === 'initiative_costs_corrected_once') return conflict('COST_CORRECTION_INVALID', 'Questa riga di costo è già stata rettificata: si rettifica una volta sola');
  if (pg.code === '23505' && pg.constraint === 'initiative_decisions_task_once') return conflict('DECISION_CLOSED', 'Questa decisione è già stata presa');
  if (pg.code === '23505' && pg.constraint === 'benefit_measurements_tenant_id_benefit_id_cycle_key') return conflict('MEASUREMENT_EXISTS', 'La misura di questo periodo è già registrata');
  if (pg.code === '23505' && pg.constraint === 'initiative_benefits_one_primary') return conflict('INITIATIVE_STATE_CHANGED', 'Il beneficio principale è cambiato mentre lavoravi: ricarica la pagina');
  if (m.includes('FROZEN_AFTER_APPROVAL')) return conflict('FROZEN_AFTER_APPROVAL', 'Questo valore è stato fissato all’approvazione e non si cambia');
  if (m.includes('COST_CORRECTION_INVALID')) return conflict('COST_CORRECTION_INVALID', 'La rettifica riguarda una riga della stessa iniziativa, voce e tipo');
  if (m.includes('BENEFIT_LIMIT')) return conflict('BENEFIT_LIMIT', 'Al massimo tre benefici per iniziativa: uno principale e due secondari');
  if (m.includes('TOO_EARLY')) return new AppError(400, 'TOO_EARLY', 'Non si misura prima della data fissata');
  if (m.includes('VALUE_SETTINGS_LOOSENING')) return conflict('VALUE_SETTINGS_LOOSENING', 'Abbassare questa soglia renderebbe i risultati più facili: nella versione attuale non si può');
  return null;
}

/* ------------------------------------------------------------------------------------------------ attività e avvisi */

async function openInitiativeTask(
  db: Executor,
  tenantId: string,
  o: {
    ini: IniRec;
    kind: 'decision' | 'action';
    category: string;
    title: string;
    note: string;
    facts?: { label: string; value: string; raw?: string }[];
    dueDate: string | null;
    assigneeId: string | null;
    requestedBy: string | null;
    deciderRoles?: readonly string[];
  },
): Promise<string> {
  const [t] = await db
    .insert(tasks)
    .values({
      tenantId,
      kind: o.kind,
      category: o.category,
      module: MODULE,
      title: o.title,
      summaryTitle: `${o.title}: «${o.ini.title}»`,
      contextLabel: 'Iniziative e valore',
      note: o.note,
      facts: [{ label: 'Iniziativa', value: `${o.ini.code} · ${o.ini.title}`, raw: 'initiative' }, ...(o.facts ?? [])],
      dueDate: o.dueDate,
      subjectType: SUBJECT_TYPE,
      subjectId: o.ini.id,
      assigneeId: o.assigneeId,
      requestedBy: o.requestedBy,
      ...(o.deciderRoles ? { deciderRoles: [...o.deciderRoles] } : {}),
      // le decisioni si prendono dalla scheda dell'iniziativa: nessuna azione dalla rotta generica delle attività
      ...(o.kind === 'decision' ? { allowedActions: [] as string[] } : {}),
    })
    .returning({ id: tasks.id });
  return t.id;
}
async function closeInitiativeTasks(db: Executor, p: Principal | null, ini: IniRec, category: string, outcome: string, rationale: string | null) {
  await db
    .update(tasks)
    .set({ status: 'done', outcome, outcomeRationale: rationale, completedBy: p?.userId ?? null, completedAt: now() })
    .where(and(eq(tasks.tenantId, ini.tenantId), eq(tasks.subjectType, SUBJECT_TYPE), eq(tasks.subjectId, ini.id), eq(tasks.category, category), eq(tasks.status, 'open')));
}
async function event(db: Executor, p: Principal | null, ini: IniRec | { id: string; tenantId: string }, action: string, summary: string, o: { rationale?: string | null; before?: unknown; after?: unknown; entityType?: string; entityId?: string } = {}) {
  await recordEvent(db, p, ini.tenantId, {
    action,
    entityType: o.entityType ?? SUBJECT_TYPE,
    entityId: o.entityId ?? ini.id,
    systemId: null,
    summary: summary.slice(0, 500),
    rationale: o.rationale ?? null,
    before: o.before ?? null,
    after: o.after ?? null,
  });
}
const plannedTotal = (costs: CostRec[]) => eur(costs.filter((c) => c.kind === 'planned' && c.countsNow).reduce((s, c) => s + c.amountEur, 0));
const roleName = (r: string | null | undefined) => (r ? ROLE_LABEL[r] ?? r : '');
async function personOf(db: Executor, tenantId: string, id: string | null): Promise<{ id: string; name: string; role: string } | null> {
  if (!id) return null;
  const [u] = await rows<{ id: string; name: string; role: string }>(db, sql`select id, name, role::text as role from users where tenant_id = ${tenantId} and id = ${id}`);
  return u ?? null;
}

/* ------------------------------------------------------------------------------------------------ controlli comuni */

function assertVersion(ini: IniRec, version: number) {
  if (ini.version !== version) throw conflict('INITIATIVE_STATE_CHANGED', 'L’iniziativa è cambiata mentre lavoravi: ricarica la pagina', { version: ini.version });
}
function assertDraft(ini: IniRec, what = 'Il caso si modifica solo in preparazione') {
  if (ini.status !== 'draft') {
    throw conflict('FROZEN_AFTER_APPROVAL', ini.packageFrozenAt ? `${what}: questo valore è stato fissato all’approvazione del ${longDate(ini.packageFrozenAt)}. Non si cambia: se serve, il riesame può correggere la strada, non l’obiettivo.` : `${what}: ora il caso è «${ini.status === 'awaiting_decision' ? 'in attesa di decisione' : 'chiuso'}».`);
  }
}
/** Chi può scrivere sulla bozza: chi l'ha proposta, il CAIO e, dove serve, altri ruoli di governo. */
function assertDraftWriter(p: Principal, ini: IniRec, extra: string[] = []) {
  if (ini.proposedBy === p.userId || p.role === 'caio' || extra.includes(p.role)) return;
  throw forbidden('Il caso lo completano chi l’ha proposto e il CAIO');
}
async function assertSystemsUsable(db: Executor, p: Principal, systemIds: string[]): Promise<void> {
  if (!systemIds.length) return;
  const found = await rows<{ id: string; owner_id: string | null; lifecycle_status: string }>(
    db,
    sql`select id, owner_id, lifecycle_status::text as lifecycle_status from ai_systems where tenant_id = ${p.tenantId} and id in (${sql.join(systemIds.map((x) => sql`${x}`), sql`, `)})`,
  );
  // impiego di un'altra organizzazione o inesistente: stesso messaggio (mai rivelare che esiste)
  for (const id of systemIds) {
    const s = found.find((x) => x.id === id);
    if (!s || s.lifecycle_status === 'retired') throw validationError('Impiego non trovato in questa organizzazione o ritirato', { field: 'systemIds' });
  }
  if (p.role === 'system_owner' && found.some((s) => s.owner_id !== p.userId)) throw forbidden('Puoi proporre iniziative solo sui tuoi impieghi');
}
async function assertOriginRef(db: Executor, tenantId: string, origin: string, ref: string | null | undefined) {
  if (origin === 'planned') {
    if (ref) throw validationError('Un’iniziativa proposta direttamente non ha un’origine da collegare', { field: 'originRef' });
    return;
  }
  if (!ref) throw validationError('Indica da dove nasce l’iniziativa', { field: 'originRef' });
  const q =
    origin === 'wizard'
      ? sql`select 1 from wizard_sessions where tenant_id = ${tenantId} and id = ${ref}`
      : origin === 'shadow_ai'
        ? sql`select 1 from shadow_ai_cases where tenant_id = ${tenantId} and id = ${ref}`
        : sql`select 1 from ai_systems where tenant_id = ${tenantId} and id = ${ref}`;
  if (!(await rows(db, q)).length) throw validationError('Origine non trovata in questa organizzazione', { field: 'originRef' });
}

/* ------------------------------------------------------------------------------------------------ creazione e bozza */

export type CreateBody = { title: string; objectiveText: string; processName: string; origin: 'planned' | 'wizard' | 'shadow_ai' | 'registry'; originRef?: string | null; systemIds: string[]; horizonYears?: number };
export async function createInitiative(db: Executor, p: Principal, b: CreateBody): Promise<IniRec> {
  if (!PROPOSER_ROLES.includes(p.role)) throw forbidden('Il tuo ruolo non propone iniziative');
  const systemIds = [...new Set(b.systemIds)];
  await assertSystemsUsable(db, p, systemIds);
  await assertOriginRef(db, p.tenantId, b.origin, b.originRef);
  const settings = await valueSettings(db, p.tenantId);
  const year = today().slice(0, 4);
  // numerazione per anno, serializzata dal lock consultivo della transazione
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'ini:' + p.tenantId}))`);
  const [{ n }] = await rows<{ n: number }>(db, sql`select count(*)::int as n from initiatives where tenant_id = ${p.tenantId} and code like ${`INI-${year}-%`}`);
  const code = `INI-${year}-${String(n + 1).padStart(2, '0')}`;
  const [r] = await rows(
    db,
    sql`insert into initiatives (tenant_id, code, title, objective_text, process_name, origin, origin_ref, horizon_years, proposed_by)
        values (${p.tenantId}, ${code}, ${b.title}, ${b.objectiveText}, ${b.processName}, ${b.origin}, ${b.originRef ?? null}, ${b.horizonYears ?? settings.horizonYears}, ${p.userId})
        returning *`,
  );
  const ini = mapIni(r);
  for (const s of systemIds) await db.execute(sql`insert into initiative_systems (tenant_id, initiative_id, system_id) values (${p.tenantId}, ${ini.id}, ${s})`);
  await event(db, p, ini, 'initiative.created', `${p.name} ha proposto l’iniziativa ${ini.code} «${ini.title}»`, { after: { code: ini.code, origin: ini.origin, systems: systemIds.length, horizonYears: ini.horizonYears } });
  return ini;
}

export type PatchBody = { title?: string; objectiveText?: string; withoutAi?: string; processName?: string; systemIds?: string[]; horizonYears?: number; version: number };
export async function patchInitiativeDraft(db: Executor, p: Principal, id: string, b: PatchBody): Promise<IniRec> {
  const { ini } = await visibleInitiative(db, p, id, true);
  assertDraftWriter(p, ini);
  assertDraft(ini);
  assertVersion(ini, b.version);
  const changed: string[] = [];
  if (b.systemIds) {
    const next = [...new Set(b.systemIds)];
    await assertSystemsUsable(db, p, next);
    const cur = (await initiativeSystems(db, p.tenantId, ini.id)).map((s) => s.id);
    for (const s of cur.filter((x) => !next.includes(x))) await db.execute(sql`delete from initiative_systems where tenant_id = ${p.tenantId} and initiative_id = ${ini.id} and system_id = ${s}`);
    for (const s of next.filter((x) => !cur.includes(x))) await db.execute(sql`insert into initiative_systems (tenant_id, initiative_id, system_id) values (${p.tenantId}, ${ini.id}, ${s})`);
    if (cur.length !== next.length || next.some((x) => !cur.includes(x))) changed.push('impieghi');
  }
  const f = (k: keyof PatchBody, label: string) => {
    if (b[k] !== undefined) changed.push(label);
  };
  f('title', 'titolo');
  f('objectiveText', 'obiettivo');
  f('withoutAi', 'che cosa faremmo senza AI');
  f('processName', 'processo');
  f('horizonYears', 'orizzonte');
  const [r] = await rows(
    db,
    sql`update initiatives set
          title = ${b.title ?? ini.title}, objective_text = ${b.objectiveText ?? ini.objectiveText}, without_ai = ${b.withoutAi ?? ini.withoutAi},
          process_name = ${b.processName ?? ini.processName}, horizon_years = ${b.horizonYears ?? ini.horizonYears}, version = version + 1
        where tenant_id = ${p.tenantId} and id = ${ini.id} returning *`,
  );
  if (changed.length) await event(db, p, ini, 'initiative.updated', `${p.name} ha aggiornato ${ini.code}: ${changed.join(', ')}`, { after: { fields: changed } });
  return mapIni(r);
}

/* ------------------------------------------------------------------------------------------------ costi */

export type CostBody = {
  category: CostCategory;
  nature: 'one_off' | 'recurring';
  kind: 'planned' | 'actual';
  period: string;
  amountEur?: number;
  internalDays?: number;
  isEstimate: boolean;
  afterRetirement: boolean;
  source: 'estimate' | 'contract' | 'internal_time' | 'exit_plan' | 'import';
  note?: string | null;
  correctsId?: string | null;
  rationale?: string | null;
};
async function writeCost(db: Executor, p: Principal, ini: IniRec | null, b: CostBody): Promise<CostRec> {
  if ((b.amountEur === undefined) === (b.internalDays === undefined)) {
    throw validationError('Indica l’importo in euro oppure le giornate di tempo interno (una sola delle due)', { field: b.amountEur === undefined ? 'amountEur' : 'internalDays' });
  }
  if (b.correctsId && !b.rationale) throw validationError('Una rettifica va motivata (almeno 10 caratteri)', { field: 'rationale' });
  if (!b.correctsId && b.rationale) throw validationError('La motivazione serve solo per una rettifica', { field: 'rationale' });
  const settings = await valueSettings(db, p.tenantId);
  const rate = b.internalDays !== undefined ? settings.internalDayRateEur : null;
  const amount = b.internalDays !== undefined ? eur(b.internalDays * settings.internalDayRateEur) : eur(b.amountEur);
  const source = b.internalDays !== undefined ? 'internal_time' : b.source;
  let original: CostRec | null = null;
  if (b.correctsId) {
    // due rettifiche concorrenti della stessa riga: la seconda aspetta qui e trova la prima (una sola passa)
    await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'inicost:' + b.correctsId}))`);
    const [o] = (await rows(db, sql`select * from initiative_costs where tenant_id = ${p.tenantId} and id = ${b.correctsId}`)).map(mapCost);
    if (!o || (ini ? o.initiativeId !== ini.id : o.scope !== 'capacity') || o.kind !== b.kind || o.category !== b.category) {
      throw conflict('COST_CORRECTION_INVALID', 'La rettifica riguarda una riga della stessa iniziativa, voce e tipo');
    }
    const already = await rows(db, sql`select 1 from initiative_costs where tenant_id = ${p.tenantId} and corrects_id = ${o.id} limit 1`);
    if (already.length) throw conflict('COST_CORRECTION_INVALID', 'Questa riga di costo è già stata rettificata: si rettifica una volta sola (rettifica, se serve, la riga nuova)');
    original = { ...o, countsNow: true, correctedById: null };
    // SoD-INI-5 dal punto unico: la rettifica al ribasso la scrive un'altra persona
    assertAllowed(await decideValueAct(db, p.tenantId, p, { act: 'cost.correct', initiativeId: ini?.id ?? null, original: { id: o.id, enteredBy: o.enteredBy, kind: o.kind, amountEur: o.amountEur }, newAmountEur: amount }));
  }
  const [r] = await rows(
    db,
    sql`insert into initiative_costs (tenant_id, scope, initiative_id, category, nature, kind, period, amount_eur, internal_days, rate_eur, is_estimate, after_retirement, source, note, corrects_id, rationale, entered_by)
        values (${p.tenantId}, ${ini ? 'initiative' : 'capacity'}, ${ini?.id ?? null}, ${b.category}, ${b.nature}, ${b.kind}, ${b.period}, ${amount}, ${b.internalDays ?? null}, ${rate},
                ${b.isEstimate}, ${b.afterRetirement}, ${source}, ${b.note ?? null}, ${b.correctsId ?? null}, ${b.rationale ?? null}, ${p.userId})
        returning *`,
  );
  const row = { ...mapCost(r), countsNow: true, correctedById: null };
  const target = ini ?? { id: row.id, tenantId: p.tenantId };
  const what = `${CATEGORY_LABEL[b.category]}, ${b.kind === 'planned' ? 'previsto' : 'sostenuto'} ${periodText(b.period)}: ${eurText(amount)}${b.internalDays !== undefined ? ` (${numText(b.internalDays)} giornate × ${eurText(rate!)})` : ''}`;
  // gli importi vanno nell'evento; le note libere no (solo la loro lunghezza)
  const after = { category: b.category, kind: b.kind, period: b.period, amountEur: amount, internalDays: b.internalDays ?? null, rateEur: rate, scope: ini ? 'initiative' : 'capacity', noteLength: b.note?.length ?? 0 };
  if (original) {
    await event(db, p, target, 'initiative.cost_corrected', `${p.name} ha rettificato un costo${ini ? ` di ${ini.code}` : ' della capacità'}: ${what} (prima ${eurText(original.amountEur)})`, {
      rationale: b.rationale ?? null,
      before: { costId: original.id, amountEur: original.amountEur },
      after: { ...after, costId: row.id, correctsId: original.id },
      entityType: ini ? SUBJECT_TYPE : 'value_capacity_cost',
    });
  } else {
    await event(db, p, target, 'initiative.cost_added', `${p.name} ha aggiunto un costo${ini ? ` a ${ini.code}` : ' della capacità'}: ${what}`, { after: { ...after, costId: row.id }, entityType: ini ? SUBJECT_TYPE : 'value_capacity_cost' });
  }
  return row;
}
export async function addInitiativeCost(db: Executor, p: Principal, id: string, b: CostBody): Promise<CostRec> {
  const { ini } = await visibleInitiative(db, p, id, true);
  if (b.kind === 'planned') {
    assertDraftWriter(p, ini, ['compliance', 'procurement']);
    assertDraft(ini, 'I costi previsti si scrivono solo in preparazione');
  } else {
    if (!ACTUAL_COST_WRITERS.includes(p.role)) throw forbidden('I costi sostenuti li scrivono il CAIO, Acquisti o Compliance');
    if (ini.status === 'rejected') throw conflict('INITIATIVE_CLOSED', 'L’iniziativa non è stata approvata: non si registrano costi');
  }
  return writeCost(db, p, ini, b);
}
export async function addCapacityCost(db: Executor, p: Principal, b: CostBody): Promise<CostRec> {
  if (!CAPACITY_WRITERS.includes(p.role)) throw forbidden('Il costo della capacità lo scrivono il CAIO o Acquisti');
  return writeCost(db, p, null, b);
}

export async function putInitiativeZeroReason(db: Executor, p: Principal, id: string, category: CostCategory, reason: string) {
  const { ini } = await visibleInitiative(db, p, id, true);
  assertDraftWriter(p, ini, ['compliance', 'procurement']);
  assertDraft(ini);
  await db.execute(
    sql`insert into initiative_zero_reasons (tenant_id, initiative_id, category, reason, entered_by) values (${p.tenantId}, ${ini.id}, ${category}, ${reason}, ${p.userId})
        on conflict (tenant_id, initiative_id, category) do update set reason = excluded.reason, entered_by = excluded.entered_by`,
  );
  await event(db, p, ini, 'initiative.zero_reason', `${p.name} ha motivato la voce «${CATEGORY_LABEL[category]}» a zero in ${ini.code}`, { after: { category, reasonLength: reason.length } });
  return { category, reason };
}

/* ------------------------------------------------------------------------------------------------ benefici */

export type BenefitBody = {
  family: 'operational' | 'economic' | 'qualitative';
  metric: string;
  unit: string;
  definition: string;
  direction: 'decrease' | 'increase';
  targetValue: number;
  comparisonMethod: 'control_group' | 'adjusted_periods' | 'expert_estimate';
  comparisonNote?: string | null;
  firstMeasureOn: string;
  measuredOnStaff: boolean;
  realisingDecision?: string | null;
  isPrimary: boolean;
};
function checkBenefit(b: Partial<BenefitBody>, current?: BenefitRec) {
  if (b.metric !== undefined && isTechnicalActivityMetric(b.metric)) {
    throw validationError('Accessi e chiamate non sono un beneficio: indica che cosa migliora nel lavoro', { field: 'metric' });
  }
  const family = b.family ?? current?.family;
  const realising = b.realisingDecision !== undefined ? b.realisingDecision : current?.realisingDecision;
  if (family === 'economic' && !realising) {
    throw validationError('Per un beneficio economico scrivi quale decisione organizzativa lo trasforma in risparmio', { field: 'realisingDecision' });
  }
}
export async function addInitiativeBenefit(db: Executor, p: Principal, id: string, b: BenefitBody): Promise<BenefitRec> {
  const { ini } = await visibleInitiative(db, p, id, true);
  assertDraftWriter(p, ini, ['compliance']);
  assertDraft(ini);
  checkBenefit(b);
  const existing = await initiativeBenefits(db, p.tenantId, ini.id);
  if (existing.length >= 3) throw conflict('BENEFIT_LIMIT', 'Al massimo tre benefici per iniziativa: uno principale e due secondari');
  if (b.isPrimary) await db.execute(sql`update initiative_benefits set is_primary = false where tenant_id = ${p.tenantId} and initiative_id = ${ini.id} and is_primary`);
  const [r] = await rows(
    db,
    sql`insert into initiative_benefits (tenant_id, initiative_id, family, metric, unit, definition, direction, target_value, comparison_method, comparison_note, first_measure_on, measured_on_staff, realising_decision, declared_by, is_primary)
        values (${p.tenantId}, ${ini.id}, ${b.family}, ${b.metric}, ${b.unit}, ${b.definition}, ${b.direction}, ${b.targetValue}, ${b.comparisonMethod}, ${b.comparisonNote ?? null},
                ${b.firstMeasureOn}, ${b.measuredOnStaff}, ${b.realisingDecision ?? null}, ${p.userId}, ${b.isPrimary})
        returning *`,
  );
  const ben = mapBenefit(r);
  await event(db, p, ini, 'benefit.declared', `${p.name} ha dichiarato il beneficio «${ben.metric}» di ${ini.code}${ben.isPrimary ? ' (principale)' : ''}`, {
    after: { benefitId: ben.id, family: ben.family, direction: ben.direction, targetValue: ben.targetValue, firstMeasureOn: ben.firstMeasureOn, comparisonMethod: ben.comparisonMethod },
  });
  return ben;
}
export async function patchInitiativeBenefit(db: Executor, p: Principal, id: string, benefitId: string, b: Partial<BenefitBody>): Promise<BenefitRec> {
  const { ini } = await visibleInitiative(db, p, id, true);
  assertDraftWriter(p, ini, ['compliance']);
  assertDraft(ini);
  const cur = (await initiativeBenefits(db, p.tenantId, ini.id)).find((x) => x.id === benefitId);
  if (!cur) throw new AppError(404, 'NOT_FOUND', 'Beneficio non trovato');
  checkBenefit(b, cur);
  // se cambia CHE COSA si misura, il valore di partenza rilevato non vale più: si rileva di nuovo (da un'altra persona)
  const resetsBaseline = cur.baselineValue !== null && (['metric', 'unit', 'definition', 'direction'] as const).some((k) => b[k] !== undefined && b[k] !== cur[k]);
  if (b.isPrimary) await db.execute(sql`update initiative_benefits set is_primary = false where tenant_id = ${p.tenantId} and initiative_id = ${ini.id} and is_primary and id <> ${cur.id}`);
  const v = <K extends keyof BenefitBody>(k: K) => (b[k] !== undefined ? b[k] : (cur as unknown as BenefitBody)[k]);
  // giro 21 (T-220): chi cambia davvero il beneficio (non chi ripete gli stessi valori) diventa parte in causa: non ne
  // rileva il valore di partenza, non lo misura e non approva (SoD-INI-1/2/3). Chi l'ha dichiarato lo è già.
  const changes = (Object.keys(b) as (keyof BenefitBody)[]).some((k) => b[k] !== undefined && String(b[k] ?? '') !== String((cur as unknown as BenefitBody)[k] ?? ''));
  const addsEditor = changes && p.userId !== cur.declaredBy;
  const [r] = await rows(
    db,
    sql`update initiative_benefits set family = ${v('family')}, metric = ${v('metric')}, unit = ${v('unit')}, definition = ${v('definition')}, direction = ${v('direction')},
          target_value = ${v('targetValue')}, comparison_method = ${v('comparisonMethod')}, comparison_note = ${v('comparisonNote') ?? null}, first_measure_on = ${v('firstMeasureOn')},
          measured_on_staff = ${v('measuredOnStaff')}, realising_decision = ${v('realisingDecision') ?? null}, is_primary = ${v('isPrimary')}
          ${resetsBaseline ? sql`, baseline_value = null, baseline_period = null, baseline_source = null, baseline_recorded_by = null, baseline_recorded_at = null` : sql``}
          ${addsEditor ? sql`, edited_by = case when ${p.userId}::uuid = any(edited_by) then edited_by else array_append(edited_by, ${p.userId}::uuid) end` : sql``}
        where tenant_id = ${p.tenantId} and id = ${cur.id} returning *`,
  );
  const ben = mapBenefit(r);
  await event(db, p, ini, 'benefit.updated', `${p.name} ha aggiornato il beneficio «${ben.metric}» di ${ini.code}${resetsBaseline ? ': il valore di partenza va rilevato di nuovo' : ''}`, {
    after: { benefitId: ben.id, fields: Object.keys(b), baselineReset: resetsBaseline },
  });
  return ben;
}

/* ------------------------------------------------------------------------------------------------ valore di partenza */

async function assertStaffCollection(db: Executor, tenantId: string, ben: BenefitRec) {
  if (!ben.measuredOnStaff) return;
  const { assertCollectionCleared } = await import('../mvp3/common/collections.js');
  await assertCollectionCleared(db, tenantId, 'benefit_measurement_on_staff');
}

export async function recordInitiativeBaseline(db: Executor, p: Principal, id: string, benefitId: string, b: { value: number; period: string; source: string }): Promise<BenefitRec> {
  const { ini } = await visibleInitiative(db, p, id, true);
  const ben = (await initiativeBenefits(db, p.tenantId, ini.id)).find((x) => x.id === benefitId);
  if (!ben) throw new AppError(404, 'NOT_FOUND', 'Beneficio non trovato');
  // punto unico (SoD-INI-2): ruolo, poi parti in causa con le origini
  assertAllowed(await decideValueAct(db, p.tenantId, p, { act: 'baseline.record', initiativeId: ini.id, benefitId: ben.id }));
  assertDraft(ini, 'Il valore di partenza si rileva prima dell’invio');
  // giro 21 (T-220): il valore di partenza rilevato non si sovrascrive (si azzera solo cambiando che cosa si misura)
  if (ben.baselineValue !== null) {
    throw conflict('BASELINE_ALREADY_RECORDED', 'Il valore di partenza di questo beneficio è già stato rilevato e non si sovrascrive. Se è cambiato che cosa si misura, aggiorna il beneficio: il valore torna da rilevare, da un’altra persona.', { benefitId: ben.id });
  }
  await assertStaffCollection(db, p.tenantId, ben);
  const [r] = await rows(
    db,
    sql`update initiative_benefits set baseline_value = ${b.value}, baseline_period = ${b.period}, baseline_source = ${b.source}, baseline_recorded_by = ${p.userId}, baseline_recorded_at = now()
        where tenant_id = ${p.tenantId} and id = ${ben.id} returning *`,
  );
  const out = mapBenefit(r);
  await event(db, p, ini, 'benefit.baseline_recorded', `${p.name} ha rilevato il valore di partenza di «${out.metric}»: ${numText(b.value)} ${out.unit} (${periodText(b.period)})`, {
    before: ben.baselineValue === null ? null : { value: ben.baselineValue, period: ben.baselinePeriod },
    after: { benefitId: out.id, value: b.value, period: b.period, sourceLength: b.source.length },
  });
  // tutti i valori di partenza rilevati: l'attività di rilevazione si chiude da sola
  const all = await initiativeBenefits(db, p.tenantId, ini.id);
  if (all.every((x) => x.baselineValue !== null)) await closeInitiativeTasks(db, p, ini, 'initiative_baseline', 'completed', null);
  return out;
}

/** Attività «rileva il valore di partenza» (all'invio di una bozza che non lo ha): una sola aperta per iniziativa. */
export async function openBaselineTask(db: Executor, tenantId: string, iniId: string, requestedBy: string | null): Promise<string | null> {
  const ini = await loadInitiative(db, tenantId, iniId);
  if (!ini || ini.status !== 'draft') return null;
  if ((await initiativeTasks(db, tenantId, ini.id)).some((t) => t.category === 'initiative_baseline')) return null;
  const missing = (await initiativeBenefits(db, tenantId, ini.id)).filter((b) => b.baselineValue === null);
  if (!missing.length) return null;
  const pick = await pickInitiativeAssignee(db, tenantId, { initiativeId: ini.id, scope: 'baseline', mode: await tenantModeOf(db, tenantId) });
  const id = await openInitiativeTask(db, tenantId, {
    ini,
    kind: 'action',
    category: 'initiative_baseline',
    title: 'Rileva il valore di partenza',
    note: `Prima dell’invio serve il valore di partenza di ${missing.map((b) => `«${b.metric}»`).join(', ')}, rilevato da chi non ha proposto l’iniziativa: così il confronto resta credibile.${pick.userId ? '' : ` Manca chi può farlo: serve ${pick.need ?? 'una persona di Compliance, il CAIO o Acquisti non coinvolta'}.`}`,
    facts: pick.userId ? [] : [{ label: 'Manca chi può farlo', value: pick.need ?? 'una persona non coinvolta', raw: 'value_no_assignee' }],
    dueDate: addDays(today(), 14),
    assigneeId: pick.userId,
    requestedBy,
  });
  if (pick.userId) await enqueueNotification(db, tenantId, { userIds: [pick.userId], event: 'initiative.baseline_needed', title: `Rileva il valore di partenza di ${ini.code}`, body: `Serve il valore di partenza di ${missing.map((b) => `«${b.metric}»`).join(', ')} per «${ini.title}».`, link: { kind: 'task', id } });
  return id;
}

/* ------------------------------------------------------------------------------------------------ invio e gate */

export async function gateOf(db: Executor, tenantId: string, ini: IniRec, refDay = today()): Promise<GateCheck[]> {
  const [costs, zero, benefits, systems, settings] = await Promise.all([
    initiativeCosts(db, tenantId, ini.id),
    zeroReasons(db, tenantId, ini.id),
    initiativeBenefits(db, tenantId, ini.id),
    initiativeSystems(db, tenantId, ini.id),
    valueSettings(db, tenantId),
  ]);
  const vendors = systems.length
    ? await rows<{ name: string }>(
        db,
        sql`select distinct v.name from vendor_system_links l join vendors v on v.id = l.vendor_id and v.tenant_id = l.tenant_id
            where l.tenant_id = ${tenantId} and l.system_id in (${sql.join(systems.map((s) => sql`${s.id}`), sql`, `)}) and (l.valid_until is null or l.valid_until >= ${refDay})
              and not exists (select 1 from vendor_exit_plans e where e.tenant_id = l.tenant_id and e.vendor_id = l.vendor_id)
            order by v.name`,
      )
    : [];
  let staffCollectionActive = true;
  if (benefits.some((b) => b.measuredOnStaff)) {
    const { collectionClearance } = await import('../mvp3/common/collections.js');
    staffCollectionActive = (await collectionClearance(db, tenantId, 'benefit_measurement_on_staff')).cleared;
  }
  return gateChecks({
    objectiveText: ini.objectiveText,
    withoutAi: ini.withoutAi,
    proposedBy: ini.proposedBy,
    costs,
    zeroReasons: new Set(zero.keys()),
    benefits,
    vendorWithoutExitPlan: vendors.map((v) => v.name),
    prohibitedSystems: systems.filter((s) => s.aiActCategory === 'prohibited').map((s) => s.name),
    staffCollectionActive,
    minMonths: settings.minMonthsBeforeMeasure,
    earliestMeasureOn: addMonths(refDay, settings.minMonthsBeforeMeasure),
  });
}
function gateError(unmet: GateCheck[]): AppError {
  return conflict('GATE_NOT_SATISFIED', `Il caso non è ancora completo: ${unmet.map((u) => u.label.toLowerCase()).join('; ')}`, {
    unmet: unmet.map((u) => ({ key: u.key, label: u.label, detail: u.detail })),
  });
}

export async function submitInitiative(db: Executor, p: Principal, id: string, version: number) {
  const { ini } = await visibleInitiative(db, p, id, true);
  assertDraftWriter(p, ini);
  if (ini.status !== 'draft') throw conflict('INITIATIVE_STATE_CHANGED', 'L’iniziativa non è in preparazione: ricarica la pagina');
  assertVersion(ini, version);
  const unmet = (await gateOf(db, p.tenantId, ini)).filter((c) => !c.satisfied);
  if (unmet.length) {
    const e = gateError(unmet);
    // all'invio di una bozza senza valore di partenza nasce l'attività di rilevazione (anche se l'invio è respinto)
    if (unmet.some((u) => u.key === 'baseline_ready')) e.afterRollback = async (tx: Executor) => void (await openBaselineTask(tx, p.tenantId, ini.id, p.userId));
    throw e;
  }
  const mode = await tenantModeOf(db, p.tenantId);
  const pick = await pickInitiativeAssignee(db, p.tenantId, { initiativeId: ini.id, scope: 'approval', mode, deferCount: ini.deferCount });
  if (!pick.userId) throw conflict('NO_DECIDER', `Manca chi può decidere: serve ${pick.need ?? 'una persona non coinvolta'}`, { need: pick.need, why: pick.why });
  const decider = (await personOf(db, p.tenantId, pick.userId))!;
  await db.execute(sql`update initiatives set status = 'awaiting_decision', version = version + 1 where tenant_id = ${p.tenantId} and id = ${ini.id}`);
  const costs = await initiativeCosts(db, p.tenantId, ini.id);
  const total = plannedTotal(costs);
  const due = addDays(today(), 14);
  const taskId = await openInitiativeTask(db, p.tenantId, {
    ini,
    kind: 'decision',
    category: 'initiative_approval',
    title: 'Decidi se approvare l’iniziativa',
    note: `Il caso è completo: ${eurText(total)} in ${ini.horizonYears} ${ini.horizonYears === 1 ? 'anno' : 'anni'}. Se approvi, obiettivo, valore di partenza e metodo si fissano e non si cambiano più. Decidi dalla scheda dell’iniziativa.`,
    facts: [
      { label: 'Costo previsto', value: eurText(total) },
      ...(ini.deferCount >= 2 ? [{ label: 'Attenzione', value: `Rinviata ${ini.deferCount} volte di seguito`, raw: 'deferred_twice' }] : []),
    ],
    dueDate: due,
    assigneeId: pick.userId,
    requestedBy: p.userId,
    deciderRoles: pick.roles ?? [],
  });
  await enqueueNotification(db, p.tenantId, {
    userIds: [pick.userId],
    event: 'initiative.decision_needed',
    title: `Decidi se approvare ${ini.code}`,
    body: `Ti si chiede di approvare ${ini.code} «${ini.title}»: ${eurText(total)} in ${ini.horizonYears === 3 ? 'tre' : ini.horizonYears} ${ini.horizonYears === 1 ? 'anno' : 'anni'}. Il caso è completo.`,
    link: { kind: 'task', id: taskId },
  });
  await event(db, p, ini, 'initiative.submitted', `${p.name} ha inviato ${ini.code} alla decisione: decide ${decider.name} (${roleName(decider.role)})`, {
    after: { taskId, deciderId: decider.id, plannedEur: total, deferCount: ini.deferCount },
  });
  return { taskId, decider, dueDate: due };
}

/* ------------------------------------------------------------------------------------------------ decisione */

async function assertRoleUnchanged(db: Executor, p: Principal) {
  const [me] = (await db.execute(sql`select role::text as role, active from users where tenant_id = ${p.tenantId} and id = ${p.userId} for share`)).rows as { role: string; active: boolean }[];
  if (!me?.active || me.role !== p.role) throw conflict('ROLE_CHANGED', 'Il tuo ruolo è cambiato mentre decidevi: ricarica la pagina; la decisione non è stata registrata');
}
/** Ultima attività della categoria (aperta o già chiusa, bloccata): chi l'ha ricevuta e se è ancora da decidere. */
async function latestTaskFor(db: Executor, tenantId: string, iniId: string, category: string): Promise<{ id: string; assigneeId: string | null; open: boolean } | null> {
  const [t] = await rows<{ id: string; assignee_id: string | null; status: string }>(
    db,
    sql`select id, assignee_id, status::text as status from tasks where tenant_id = ${tenantId} and subject_type = ${SUBJECT_TYPE} and subject_id = ${iniId} and category = ${category} order by created_at desc, id limit 1 for update`,
  );
  return t ? { id: t.id, assigneeId: t.assignee_id, open: t.status === 'open' } : null;
}

export async function buildFrozenPackage(db: Executor, tenantId: string, ini: IniRec): Promise<FrozenPackage> {
  const [costs, zero, benefits, systems] = await Promise.all([initiativeCosts(db, tenantId, ini.id), zeroReasons(db, tenantId, ini.id), initiativeBenefits(db, tenantId, ini.id), initiativeSystems(db, tenantId, ini.id)]);
  return {
    code: ini.code,
    objectiveText: ini.objectiveText,
    withoutAi: ini.withoutAi ?? '',
    processName: ini.processName,
    horizonYears: ini.horizonYears,
    systems: systems.map((s) => s.id).sort(),
    plannedCosts: costs
      .filter((c) => c.kind === 'planned' && c.countsNow)
      .map((c) => ({ category: c.category, nature: c.nature, period: c.period, amountEur: c.amountEur, internalDays: c.internalDays, rateEur: c.rateEur, afterRetirement: c.afterRetirement }))
      .sort((a, b) => `${a.category}${a.period}${a.amountEur}`.localeCompare(`${b.category}${b.period}${b.amountEur}`)),
    zeroReasons: [...zero.entries()].map(([category, z]) => ({ category, reason: z.reason })).sort((a, b) => a.category.localeCompare(b.category)),
    benefits: benefits
      .map((b) => ({
        id: b.id,
        family: b.family,
        metric: b.metric,
        unit: b.unit,
        definition: b.definition,
        direction: b.direction,
        targetValue: b.targetValue,
        comparisonMethod: b.comparisonMethod,
        comparisonNote: b.comparisonNote,
        firstMeasureOn: b.firstMeasureOn,
        measuredOnStaff: b.measuredOnStaff,
        realisingDecision: b.realisingDecision,
        baselineValue: b.baselineValue,
        baselinePeriod: b.baselinePeriod,
        baselineSource: b.baselineSource,
        isPrimary: b.isPrimary,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

export type DecisionBody = { decision: 'approve' | 'defer' | 'reject'; rationale: string; missingElement?: string; deferUntil?: string };
export async function decideInitiativeApproval(db: Executor, p: Principal, id: string, b: DecisionBody) {
  const { ini } = await visibleInitiative(db, p, id, true);
  await assertRoleUnchanged(db, p);
  const task = await latestTaskFor(db, p.tenantId, ini.id, 'initiative_approval');
  // punto unico (SoD-INI-1, poi «tocca a te»): prima di dire se la decisione è ancora aperta
  assertAllowed(await decideValueAct(db, p.tenantId, p, { act: 'initiative.decide', initiativeId: ini.id, task }));
  if (!task || !task.open || ini.status !== 'awaiting_decision') throw conflict('DECISION_CLOSED', 'Questa decisione è già stata presa');
  if (b.decision === 'defer') {
    const tomorrow = addDays(today(), 1);
    if (!b.missingElement || b.missingElement.length < 10 || b.missingElement.length > 300) throw validationError('Scrivi che cosa manca (da 10 a 300 caratteri)', { field: 'missingElement' });
    if (!b.deferUntil || b.deferUntil < tomorrow || b.deferUntil > addDays(today(), 90)) throw validationError('Indica entro quando va completato: tra domani e 90 giorni', { field: 'deferUntil' });
  } else if (b.missingElement !== undefined || b.deferUntil !== undefined) {
    throw validationError('Elemento mancante e data servono solo per il rinvio', { field: b.missingElement !== undefined ? 'missingElement' : 'deferUntil' });
  }
  const decider = (await personOf(db, p.tenantId, p.userId))!;
  let hash: string | null = null;
  let nextMeasure: string | null = null;
  if (b.decision === 'approve') {
    // il gate si ricontrolla all'atto: nel frattempo può essere scaduta una scheda o cambiata una data
    const unmet = (await gateOf(db, p.tenantId, ini)).filter((c) => !c.satisfied);
    if (unmet.length) throw gateError(unmet);
    const pkg = await buildFrozenPackage(db, p.tenantId, ini);
    hash = packageHash(pkg);
    nextMeasure = pkg.benefits.map((x) => x.firstMeasureOn).sort()[0] ?? null;
    await db.execute(
      sql`update initiatives set status = 'approved', package_hash = ${hash}, package_frozen_at = now(), next_measure_on = ${nextMeasure}, measure_cycle = 1, defer_count = 0, version = version + 1
          where tenant_id = ${p.tenantId} and id = ${ini.id}`,
    );
  } else if (b.decision === 'reject') {
    await db.execute(sql`update initiatives set status = 'rejected', defer_count = 0, version = version + 1 where tenant_id = ${p.tenantId} and id = ${ini.id}`);
  } else {
    await db.execute(sql`update initiatives set status = 'draft', defer_count = defer_count + 1, version = version + 1 where tenant_id = ${p.tenantId} and id = ${ini.id}`);
  }
  await db.execute(
    sql`insert into initiative_decisions (tenant_id, initiative_id, kind, outcome, missing_element, defer_until, rationale, package_hash, cycle, task_id, decided_by)
        values (${p.tenantId}, ${ini.id}, 'approval', ${b.decision}, ${b.missingElement ?? null}, ${b.deferUntil ?? null}, ${b.rationale}, ${hash}, 0, ${task.id}, ${p.userId})`,
  );
  await closeInitiativeTasks(db, p, ini, 'initiative_approval', b.decision, b.rationale);
  if (b.decision === 'approve') {
    await event(db, p, ini, 'initiative.approved', `${decider.name} ha approvato ${ini.code}: obiettivo e misure sono fissati dal ${longDate(today())}`, { rationale: b.rationale, after: { packageHash: hash, nextMeasureOn: nextMeasure } });
  } else if (b.decision === 'reject') {
    await event(db, p, ini, 'initiative.rejected', `${decider.name} non ha approvato ${ini.code}`, { rationale: b.rationale, after: { outcome: 'reject' } });
  } else {
    const deferCount = ini.deferCount + 1;
    await event(db, p, ini, 'initiative.deferred', `${decider.name} ha rinviato ${ini.code}: manca «${b.missingElement}», entro il ${longDate(b.deferUntil)}`, { rationale: b.rationale, after: { deferCount, deferUntil: b.deferUntil } });
    await enqueueNotification(db, p.tenantId, { userIds: [ini.proposedBy], event: 'initiative.deferred', title: `${ini.code} è stata rinviata`, body: `Manca: «${b.missingElement}». Completa il caso entro il ${longDate(b.deferUntil)} e invialo di nuovo.` });
    if (deferCount >= 2) {
      const heads = await rows<{ id: string }>(db, sql`select id from users where tenant_id = ${p.tenantId} and active and role in ('caio', 'board')`);
      await enqueueNotification(db, p.tenantId, {
        userIds: heads.map((h) => h.id),
        event: 'initiative.deferred_twice',
        title: `${ini.code} rinviata due volte`,
        body: `La decisione su ${ini.code} è stata rinviata ${deferCount === 2 ? 'due' : deferCount} volte: la prossima la prende il vertice.`,
        dedupeKey: `ini-deferred-${ini.id}-${deferCount}`,
      });
    }
  }
  return { status: b.decision === 'approve' ? ('approved' as const) : b.decision === 'reject' ? ('rejected' as const) : ('draft' as const), packageHash: hash, nextMeasureOn: nextMeasure, deferCount: b.decision === 'defer' ? ini.deferCount + 1 : 0 };
}

/* ------------------------------------------------------------------------------------------------ misure */

/** Benefici dovuti nel ciclo corrente: quelli la cui prima misura è arrivata. */
const dueBenefits = (benefits: BenefitRec[], refDay: string) => benefits.filter((b) => b.firstMeasureOn <= refDay);

export type MeasureBody = {
  period: string;
  measuredOn: string;
  observedValue: number;
  comparisonValue: number;
  provenance: 'fact' | 'estimate';
  uncertaintyLow?: number | null;
  uncertaintyHigh?: number | null;
  aggregation: string;
  eligibleCases?: number | null;
  treatedCases?: number | null;
  source: string;
};
async function measurementPrelude(db: Executor, p: Principal, id: string, benefitId: string) {
  const { ini } = await visibleInitiative(db, p, id, true);
  const ben = (await initiativeBenefits(db, p.tenantId, ini.id)).find((x) => x.id === benefitId);
  if (!ben) throw new AppError(404, 'NOT_FOUND', 'Beneficio non trovato');
  // punto unico (SoD-INI-3)
  assertAllowed(await decideValueAct(db, p.tenantId, p, { act: 'measure.record', initiativeId: ini.id, benefitId: ben.id }));
  if (ini.status !== 'approved') throw conflict('MEASURE_NOT_OPEN', ini.status === 'in_review' ? 'Le misure di questo periodo sono complete: ora si decide il riesame' : 'Si misura solo un’iniziativa approvata');
  const existing = await rows(db, sql`select 1 from benefit_measurements where tenant_id = ${p.tenantId} and benefit_id = ${ben.id} and cycle = ${ini.measureCycle} limit 1`);
  if (existing.length) throw conflict('MEASUREMENT_EXISTS', 'La misura di questo periodo è già registrata: le misure non si riscrivono');
  return { ini, ben };
}
/** Dopo ogni misura: se ogni beneficio dovuto ha la sua riga del periodo, si apre il riesame. */
async function afterMeasurement(db: Executor, p: Principal, ini: IniRec) {
  const benefits = await initiativeBenefits(db, p.tenantId, ini.id);
  const due = dueBenefits(benefits, today());
  const done = new Set((await rows<{ benefit_id: string }>(db, sql`select m.benefit_id from benefit_measurements m join initiative_benefits b on b.id = m.benefit_id and b.tenant_id = m.tenant_id where m.tenant_id = ${p.tenantId} and b.initiative_id = ${ini.id} and m.cycle = ${ini.measureCycle}`)).map((r) => r.benefit_id));
  if (!due.length || due.some((b) => !done.has(b.id))) return null;
  await db.execute(sql`update initiatives set status = 'in_review', version = version + 1 where tenant_id = ${p.tenantId} and id = ${ini.id}`);
  await closeInitiativeTasks(db, p, ini, 'benefit_measurement', 'completed', null);
  return openReviewTask(db, p.tenantId, { ...ini, status: 'in_review' }, p.userId);
}
async function openReviewTask(db: Executor, tenantId: string, ini: IniRec, requestedBy: string | null) {
  const mode = await tenantModeOf(db, tenantId);
  const pick = await pickInitiativeAssignee(db, tenantId, { initiativeId: ini.id, scope: 'review', mode, deferCount: ini.deferCount, cycle: ini.measureCycle });
  const taskId = await openInitiativeTask(db, tenantId, {
    ini,
    kind: 'decision',
    category: 'initiative_review',
    title: 'Decidi il riesame dell’iniziativa',
    note: `Le misure del periodo sono registrate. Sapendo quello che sappiamo oggi, la avvieremmo? Scegli se proseguire, correggere, ridimensionare o fermare: i costi già sostenuti non contano per questa scelta.${pick.userId ? '' : ` Manca chi può decidere: serve ${pick.need ?? 'una persona non coinvolta'}.`}`,
    facts: pick.userId ? [] : [{ label: 'Manca chi può decidere', value: pick.need ?? 'una persona non coinvolta', raw: 'value_no_assignee' }],
    dueDate: addDays(today(), 30),
    assigneeId: pick.userId,
    requestedBy,
    deciderRoles: pick.roles ?? [],
  });
  if (pick.userId) await enqueueNotification(db, tenantId, { userIds: [pick.userId], event: 'initiative.review_needed', title: `Decidi il riesame di ${ini.code}`, body: `Le misure di «${ini.title}» sono registrate: scegli se proseguire, correggere, ridimensionare o fermare.`, link: { kind: 'task', id: taskId } });
  return taskId;
}

export async function recordBenefitMeasurement(db: Executor, p: Principal, id: string, benefitId: string, b: MeasureBody) {
  const { ini, ben } = await measurementPrelude(db, p, id, benefitId);
  if (b.aggregation === 'person') throw new AppError(400, 'PERSON_LEVEL_NOT_ALLOWED', 'Si misura per ufficio o processo, mai per persona', { field: 'aggregation' });
  if (!['organisation', 'org_unit', 'process'].includes(b.aggregation)) throw validationError('Livello della misura non previsto: organizzazione, ufficio o processo', { field: 'aggregation' });
  const minDay = ini.measureCycle > 1 && ini.nextMeasureOn && ini.nextMeasureOn > ben.firstMeasureOn ? ini.nextMeasureOn : ben.firstMeasureOn;
  if (b.measuredOn < minDay) throw new AppError(400, 'TOO_EARLY', `Non si misura prima del ${longDate(minDay)}: misurare troppo presto, nel momento dell’entusiasmo, dà risultati che non reggono`, { field: 'measuredOn', earliest: minDay });
  if (b.measuredOn > today()) throw validationError('La data della misura non può essere nel futuro', { field: 'measuredOn' });
  if (b.uncertaintyLow != null && b.uncertaintyHigh != null && b.uncertaintyLow > b.uncertaintyHigh) throw validationError('L’intervallo d’incertezza va dal valore più basso al più alto', { field: 'uncertaintyLow' });
  if (b.treatedCases != null && b.eligibleCases != null && b.treatedCases > b.eligibleCases) throw validationError('I casi trattati non possono superare quelli possibili', { field: 'treatedCases' });
  await assertStaffCollection(db, p.tenantId, ben);
  const [r] = await rows(
    db,
    sql`insert into benefit_measurements (tenant_id, benefit_id, cycle, period, measured_on, direction, observed_value, comparison_value, provenance, uncertainty_low, uncertainty_high, aggregation, eligible_cases, treated_cases, source, recorded_by)
        values (${p.tenantId}, ${ben.id}, ${ini.measureCycle}, ${b.period}, ${b.measuredOn}, ${ben.direction}, ${b.observedValue}, ${b.comparisonValue}, ${b.provenance},
                ${b.uncertaintyLow ?? null}, ${b.uncertaintyHigh ?? null}, ${b.aggregation}, ${b.eligibleCases ?? null}, ${b.treatedCases ?? null}, ${b.source}, ${p.userId})
        returning *`,
  );
  const m = mapMeasure(r);
  const expected = ben.baselineValue === null ? null : ben.direction === 'decrease' ? ben.baselineValue - ben.targetValue : ben.targetValue - ben.baselineValue;
  const pct = expected && expected > 0 && m.attributableEffect !== null ? Math.round((m.attributableEffect / expected) * 100) : null;
  await event(db, p, ini, 'benefit.measured', `Misura del ${periodText(b.period)} di «${ben.metric}»: effetto attribuibile ${numText(m.attributableEffect ?? 0)} ${ben.unit}${pct !== null ? `, il ${pct}% dell’obiettivo` : ''}${b.provenance === 'estimate' ? ' (stima)' : ''}`, {
    after: { benefitId: ben.id, measurementId: m.id, cycle: m.cycle, attributableEffect: m.attributableEffect, pctOfTarget: pct, provenance: b.provenance, aggregation: b.aggregation },
  });
  const reviewTaskId = await afterMeasurement(db, p, ini);
  return { measurement: m, benefit: ben, pctOfTarget: pct, reviewTaskId };
}
export async function recordBenefitNotMeasured(db: Executor, p: Principal, id: string, benefitId: string, rationale: string) {
  const { ini, ben } = await measurementPrelude(db, p, id, benefitId);
  if (today() < ben.firstMeasureOn) throw new AppError(400, 'TOO_EARLY', `La misura non è ancora dovuta: è fissata per il ${longDate(ben.firstMeasureOn)}`, { field: 'measuredOn', earliest: ben.firstMeasureOn });
  const [r] = await rows(
    db,
    sql`insert into benefit_measurements (tenant_id, benefit_id, cycle, not_measured, measured_on, direction, rationale, recorded_by)
        values (${p.tenantId}, ${ben.id}, ${ini.measureCycle}, true, ${today()}, ${ben.direction}, ${rationale}, ${p.userId}) returning *`,
  );
  const m = mapMeasure(r);
  await event(db, p, ini, 'benefit.not_measured', `${p.name} ha registrato che «${ben.metric}» non è stato misurato in questo periodo: conta come obiettivo non raggiunto`, { rationale, after: { benefitId: ben.id, measurementId: m.id, cycle: m.cycle } });
  const reviewTaskId = await afterMeasurement(db, p, ini);
  return { measurement: m, benefit: ben, reviewTaskId };
}

/* ------------------------------------------------------------------------------------------------ riesame */

export type ReviewBody = {
  prospectiveAnswer: 'yes' | 'yes_smaller' | 'no';
  outcome: 'continue' | 'correct' | 'downsize' | 'stop';
  rationale: string;
  whatChanges?: string;
  nextMeasureOn?: string;
  stopPlan?: { whatStops: string; systemsToConsiderRetiring: string[]; afterStopCostEur: number };
};
export async function decideInitiativeReview(db: Executor, p: Principal, id: string, b: ReviewBody) {
  const { ini } = await visibleInitiative(db, p, id, true);
  await assertRoleUnchanged(db, p);
  const task = await latestTaskFor(db, p.tenantId, ini.id, 'initiative_review');
  // punto unico (SoD-INI-4, poi «tocca a te»)
  assertAllowed(await decideValueAct(db, p.tenantId, p, { act: 'initiative.review', initiativeId: ini.id, cycle: ini.measureCycle, task }));
  if (!task || !task.open || ini.status !== 'in_review') throw conflict('REVIEW_NOT_OPEN', 'Il riesame non è aperto: è già stato deciso o le misure non sono complete');
  const minNext = addMonths(today(), 1);
  let next: string | null = null;
  if (b.outcome === 'correct' || b.outcome === 'downsize') {
    if (!b.whatChanges || b.whatChanges.length < 10) throw validationError('Scrivi che cosa cambia (almeno 10 caratteri)', { field: 'whatChanges' });
    if (!b.nextMeasureOn) throw validationError('Indica la data della prossima misura', { field: 'nextMeasureOn' });
    next = b.nextMeasureOn;
  } else if (b.outcome === 'continue') {
    next = b.nextMeasureOn ?? addMonths(today(), 12);
  }
  if (next && next < minNext) throw validationError(`La prossima misura va almeno a un mese da oggi (dal ${longDate(minNext)})`, { field: 'nextMeasureOn' });
  if (b.outcome !== 'stop' && b.stopPlan) throw validationError('Il piano di chiusura serve solo per fermare', { field: 'stopPlan' });
  if (b.outcome === 'stop' && b.nextMeasureOn) throw validationError('Un’iniziativa fermata non ha una prossima misura', { field: 'nextMeasureOn' });
  if (b.outcome === 'continue' && b.whatChanges) throw validationError('Per proseguire non serve dire che cosa cambia: scegli «Correggi»', { field: 'whatChanges' });
  const systems = await initiativeSystems(db, p.tenantId, ini.id);
  if (b.outcome === 'stop') {
    if (!b.stopPlan) throw validationError('Per fermare serve il piano: che cosa si ferma, quali impieghi valutare di ritirare, il costo dopo lo stop', { field: 'stopPlan' });
    const bad = b.stopPlan.systemsToConsiderRetiring.filter((s) => !systems.some((x) => x.id === s));
    if (bad.length) throw validationError('Gli impieghi da valutare sono quelli collegati all’iniziativa', { field: 'stopPlan.systemsToConsiderRetiring' });
  }
  const decider = (await personOf(db, p.tenantId, p.userId))!;
  if (b.outcome === 'stop') {
    await db.execute(sql`update initiatives set status = 'stopped', next_measure_on = null, version = version + 1 where tenant_id = ${p.tenantId} and id = ${ini.id}`);
  } else {
    await db.execute(sql`update initiatives set status = 'approved', next_measure_on = ${next}, measure_cycle = measure_cycle + 1, version = version + 1 where tenant_id = ${p.tenantId} and id = ${ini.id}`);
  }
  await db.execute(
    sql`insert into initiative_decisions (tenant_id, initiative_id, kind, outcome, prospective_answer, what_changes, next_measure_on, stop_plan, rationale, package_hash, cycle, task_id, decided_by)
        values (${p.tenantId}, ${ini.id}, 'review', ${b.outcome}, ${b.prospectiveAnswer}, ${b.whatChanges ?? null}, ${next}, ${b.stopPlan ? JSON.stringify(b.stopPlan) : null}::jsonb,
                ${b.rationale}, ${ini.packageHash}, ${ini.measureCycle}, ${task.id}, ${p.userId})`,
  );
  await closeInitiativeTasks(db, p, ini, 'initiative_review', b.outcome, b.rationale);
  await event(db, p, ini, 'initiative.reviewed', `${decider.name} ha deciso il riesame di ${ini.code}: ${OUTCOME_LABEL[b.outcome].toLowerCase()} (la rifaremmo? ${PROSPECTIVE_LABEL[b.prospectiveAnswer].toLowerCase()})`, {
    rationale: b.rationale,
    after: { outcome: b.outcome, prospectiveAnswer: b.prospectiveAnswer, cycle: ini.measureCycle, nextMeasureOn: next, afterStopCostEur: b.stopPlan?.afterStopCostEur ?? null },
  });
  if (b.outcome === 'stop') {
    await event(db, p, ini, 'initiative.stopped', `${ini.code} è stata fermata: gli impieghi collegati non si spengono da soli`, { after: { systemsToConsiderRetiring: b.stopPlan!.systemsToConsiderRetiring } });
    for (const s of systems.filter((x) => b.stopPlan!.systemsToConsiderRetiring.includes(x.id) && x.ownerId)) {
      await enqueueNotification(db, p.tenantId, {
        userIds: [s.ownerId!],
        event: 'initiative.stopped_owner',
        title: `${ini.code} è stata fermata`,
        body: `${ini.code} è stata fermata: valuta se ritirare ${s.shortName ?? s.name}.`,
        dedupeKey: `ini-stopped-${ini.id}-${s.id}`,
      });
    }
  }
  return { status: b.outcome === 'stop' ? ('stopped' as const) : ('approved' as const), nextMeasureOn: next };
}

/* ------------------------------------------------------------------------------------------------ impostazioni */

export type SettingsBody = { internalDayRateEur?: number; horizonYears?: number; minMonthsBeforeMeasure?: number; benefitTolerancePct?: number; rationale: string };
export async function updateValueSettings(db: Executor, p: Principal, b: SettingsBody): Promise<ValueSettings> {
  if (p.role !== 'caio') throw forbidden('Le impostazioni del valore le cambia il CAIO');
  await db.execute(sql`insert into value_settings (tenant_id) values (${p.tenantId}) on conflict do nothing`);
  const [cur] = await rows(db, sql`select * from value_settings where tenant_id = ${p.tenantId} for update`);
  const before = { internalDayRateEur: eur(cur.internal_day_rate_eur), horizonYears: Number(cur.horizon_years), minMonthsBeforeMeasure: Number(cur.min_months_before_measure), benefitTolerancePct: Number(cur.benefit_tolerance_pct) };
  const next = { ...before, ...Object.fromEntries(Object.entries(b).filter(([k, v]) => k !== 'rationale' && v !== undefined)) } as typeof before;
  const loosened: string[] = [];
  if (next.internalDayRateEur < before.internalDayRateEur) loosened.push('internalDayRateEur');
  if (next.minMonthsBeforeMeasure < before.minMonthsBeforeMeasure) loosened.push('minMonthsBeforeMeasure');
  if (next.benefitTolerancePct > before.benefitTolerancePct) loosened.push('benefitTolerancePct');
  if (loosened.length) throw conflict('VALUE_SETTINGS_LOOSENING', 'Abbassare questa soglia renderebbe i risultati più facili: nella versione attuale non si può', { fields: loosened, field: loosened[0] });
  await db.execute(
    sql`update value_settings set internal_day_rate_eur = ${next.internalDayRateEur}, horizon_years = ${next.horizonYears}, min_months_before_measure = ${next.minMonthsBeforeMeasure},
          benefit_tolerance_pct = ${next.benefitTolerancePct}, version = version + 1, updated_by = ${p.userId} where tenant_id = ${p.tenantId}`,
  );
  await recordEvent(db, p, p.tenantId, { action: 'value.settings_changed', entityType: 'value_settings', entityId: null, summary: `${p.name} ha reso più severe le impostazioni del valore`, rationale: b.rationale, before, after: next });
  return valueSettings(db, p.tenantId);
}

/* ------------------------------------------------------------------------------------------------ giro delle misure */

/**
 * Attività «registra la misura» quando arriva la data (contratto §8.2): si chiama dalle letture del presidio e dal giro
 * quotidiano (riga da collegare in `jobs/deadlines.ts`: `await refreshInitiatives(db, tenantId)`). Idempotente: una sola
 * attività aperta per iniziativa e periodo.
 */
export async function refreshInitiatives(db: Executor, tenantId: string): Promise<number> {
  const ref = today();
  const due = (await rows(db, sql`select * from initiatives where tenant_id = ${tenantId} and status = 'approved' and next_measure_on is not null and next_measure_on <= ${ref}`)).map(mapIni);
  let opened = 0;
  for (const ini of due) {
    const open = await initiativeTasks(db, tenantId, ini.id);
    if (open.some((t) => t.category === 'benefit_measurement')) continue;
    const done = await rows(db, sql`select 1 from tasks where tenant_id = ${tenantId} and subject_type = ${SUBJECT_TYPE} and subject_id = ${ini.id} and category = 'benefit_measurement' and facts @> ${JSON.stringify([{ raw: `cycle:${ini.measureCycle}` }])}::jsonb limit 1`);
    if (done.length) continue;
    const pick = await pickInitiativeAssignee(db, tenantId, { initiativeId: ini.id, scope: 'measure', mode: await tenantModeOf(db, tenantId) });
    const taskId = await openInitiativeTask(db, tenantId, {
      ini,
      kind: 'action',
      category: 'benefit_measurement',
      title: 'Registra la misura dei benefici',
      note: `È arrivata la data della misura di ${ini.code}: registra il valore osservato e quello di confronto, per ufficio o processo, mai per persona.${pick.userId ? '' : ` Manca chi può farlo: serve ${pick.need ?? 'una persona non coinvolta'}.`}`,
      facts: [{ label: 'Periodo di misura', value: String(ini.measureCycle), raw: `cycle:${ini.measureCycle}` }, ...(pick.userId ? [] : [{ label: 'Manca chi può farlo', value: pick.need ?? 'una persona non coinvolta', raw: 'value_no_assignee' }])],
      dueDate: addDays(ini.nextMeasureOn ?? ref, 30),
      assigneeId: pick.userId,
      requestedBy: null,
    });
    if (pick.userId) {
      await enqueueNotification(db, tenantId, {
        userIds: [pick.userId],
        event: 'initiative.measure_due',
        title: `Misura di ${ini.code}`,
        body: `È arrivata la data della ${ini.measureCycle === 1 ? 'prima ' : ''}misura di ${ini.code}: registra il valore osservato e quello di confronto.`,
        link: { kind: 'task', id: taskId },
        dedupeKey: `ini-measure-${ini.id}-${ini.measureCycle}`,
      });
    }
    await recordEvent(db, null, tenantId, { action: 'initiative.measure_due', entityType: SUBJECT_TYPE, entityId: ini.id, summary: `È arrivata la data della misura di ${ini.code}`, after: { cycle: ini.measureCycle, taskId } });
    opened++;
  }
  return opened;
}

export type { InitiativeScope };
