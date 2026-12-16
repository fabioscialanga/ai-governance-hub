/**
 * Usi non autorizzati (contratto shadow-0.1.0): scritture. Ogni atto su un caso passa dal punto unico
 * (`policy.decideShadowAct`), ogni scelta di persona da `policy.pickShadowAssignee`; ogni cambio di stato scrive la
 * storia del caso e il registro dell'organizzazione (`recordEvent`, mai insert diretti), SENZA chi ha segnalato.
 *
 * Anonimato (SH.5): una segnalazione si salva con il solo giorno e senza chi la manda (salvo il canale «dalle spese"),
 * e diventa visibile a chi gestisce i casi solo dal GIORNO DOPO (`refreshTenant`, «rilascio»): caso, attività, avvisi,
 * voci di storia e di registro nascono allora, con la data del giorno di ricezione. Così né l'ora, né l'ordine, né un
 * conteggio guardato prima e dopo permettono di accostare una segnalazione a chi era collegato in quel momento.
 */
import crypto from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { tasks } from '../db/schema.js';
import type { Principal } from '../auth/types.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, notFound, validationError } from '../errors.js';
import { enqueueNotification } from '../notifications/index.js';
import { addDays, today } from '../util/dates.js';
import { HOUR, now } from '../util/clock.js';
import { activeModules } from './modules.js';
import { assertAllowed, decideShadowAct, pickShadowAssignee, shadowParties, type ShadowAct, type ShadowPick, type ShadowWorld } from './policy.js';
import {
  CHANNEL_LABEL,
  K,
  KEEPS_TOOL,
  MEASURE_LABEL,
  MODULE,
  MONITORING_DAYS,
  NEED_ANSWER_LABEL,
  NEEDS_PROJECT,
  OUTCOME_LABEL,
  PLANE_LABEL,
  PLANE_OUTCOME_LABEL,
  PLANE_OUTCOMES,
  REPORTS_PER_DAY,
  RISK_LABEL,
  STEP_CATEGORY,
  STEP_DUE,
  STEP_LABEL,
  TASK_TEXT,
  TECHNICAL_CASES_PER_MONTH,
  USERS_LABEL,
  WRONG_CODES_PER_HOUR,
  blockRefusal,
  emptyContainment,
  emptyNeed,
  emptyRisk,
  needConditions,
  personalIdentifierField,
  relevantPlanes,
  resolutionConditions,
  riskConditions,
  toolKeyOf,
  unmetOf,
  type ContainmentData,
  type NeedData,
  type PlaneKey,
  type ResolutionData,
  type RiskData,
  type SourceData,
} from './shadow-rules.js';

/** Elenco di testi come `text[]` di PostgreSQL (il modello `sql` di Drizzle espanderebbe l'array in `($1, $2)`). */
export const textArray = (items: readonly string[]) =>
  sql`${`{${items.map((x) => `"${x.replace(/["\\]/g, '\\$&')}"`).join(',')}}`}::text[]`;

/* ------------------------------------------------------------------------------------------------ lettura del caso */

export type CaseRec = {
  id: string;
  tenantId: string;
  code: string;
  version: number;
  toolName: string;
  toolKey: string;
  toolUrlDomain: string | null;
  reportedOrgUnitId: string;
  orgUnitId: string;
  orgUnitConfirmed: boolean;
  channel: string;
  usersBand: string;
  step: string;
  detectedOn: string;
  createdOn: string;
  migrated: boolean;
  technicalPeriod: string | null;
  sourceStatus: 'waiting' | 'cleared' | 'not_cleared' | null;
  source: SourceData;
  sourceUploadedBy: string | null;
  sourceHrSignedBy: string | null;
  sourceDpoSignedBy: string | null;
  risk: RiskData;
  containment: ContainmentData;
  blockProposedBy: string | null;
  blockDecidedBy: string | null;
  need: NeedData;
  needDescribedBy: string | null;
  resolution: ResolutionData | null;
  resolutionDecidedBy: string | null;
  regularisationSystemId: string | null;
  monitoringUntil: string | null;
  recurrences: number;
  closedOn: string | null;
  closedBy: string | null;
};
type Row = Record<string, unknown>;
const rows = async <T = Row>(db: Executor, q: ReturnType<typeof sql>) => (await db.execute(q)).rows as T[];
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

function mapCase(r: Row): CaseRec {
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    code: String(r.code),
    version: Number(r.version),
    toolName: String(r.tool_name),
    toolKey: String(r.tool_key),
    toolUrlDomain: str(r.tool_url_domain),
    reportedOrgUnitId: String(r.reported_org_unit_id),
    orgUnitId: String(r.org_unit_id),
    orgUnitConfirmed: !!r.org_unit_confirmed,
    channel: String(r.channel),
    usersBand: String(r.users_band),
    step: String(r.step),
    detectedOn: String(r.detected_on),
    createdOn: String(r.created_on),
    migrated: !!r.migrated,
    technicalPeriod: str(r.technical_period),
    sourceStatus: (r.source_status as CaseRec['sourceStatus']) ?? null,
    source: (r.source as SourceData) ?? {},
    sourceUploadedBy: str(r.source_uploaded_by),
    sourceHrSignedBy: str(r.source_hr_signed_by),
    sourceDpoSignedBy: str(r.source_dpo_signed_by),
    risk: { ...emptyRisk(), ...((r.risk as RiskData) ?? {}) },
    containment: { ...emptyContainment(), ...((r.containment as ContainmentData) ?? {}) },
    blockProposedBy: str(r.block_proposed_by),
    blockDecidedBy: str(r.block_decided_by),
    need: { ...emptyNeed(), ...((r.need as NeedData) ?? {}) },
    needDescribedBy: str(r.need_described_by),
    resolution: (r.resolution as ResolutionData) ?? null,
    resolutionDecidedBy: str(r.resolution_decided_by),
    regularisationSystemId: str(r.regularisation_system_id),
    monitoringUntil: str(r.monitoring_until),
    recurrences: Number(r.recurrences ?? 0),
    closedOn: str(r.closed_on),
    closedBy: str(r.closed_by),
  };
}
export async function loadCase(db: Executor, tenantId: string, id: string): Promise<CaseRec | null> {
  const r = (await rows(db, sql`select * from shadow_ai_cases where tenant_id = ${tenantId} and id = ${id}`))[0];
  return r ? mapCase(r) : null;
}
export async function listCases(db: Executor, tenantId: string): Promise<CaseRec[]> {
  return (await rows(db, sql`select * from shadow_ai_cases where tenant_id = ${tenantId} order by code`)).map(mapCase);
}

export type OrgUnit = { id: string; name: string; responsibleId: string | null; active: boolean };
export async function orgUnits(db: Executor, tenantId: string): Promise<OrgUnit[]> {
  return (await rows(db, sql`select id, name, responsible_id, active from shadow_org_units where tenant_id = ${tenantId} order by name`)).map((r) => ({
    id: String(r.id),
    name: String(r.name),
    responsibleId: str(r.responsible_id),
    active: !!r.active,
  }));
}
export const unitOf = (units: OrgUnit[], id: string | null | undefined) => units.find((u) => u.id === id) ?? null;

/** Responsabile dell'area del caso: della confermata; prima della conferma, di quella proposta. */
export const areaResponsibleOf = (c: CaseRec, units: OrgUnit[]) => unitOf(units, c.orgUnitId)?.responsibleId ?? null;

export type ShadowTask = { id: string; category: string; assigneeId: string | null; status: string; dueDate: string | null; dueAt: Date | null; note: string | null; facts: { label: string; value: string; raw?: string }[]; subjectId: string | null; subjectType: string | null; createdAt: Date };
export async function caseTasks(db: Executor, tenantId: string, caseId: string, status: 'open' | 'any' = 'open'): Promise<ShadowTask[]> {
  const list = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.tenantId, tenantId), eq(tasks.subjectType, 'shadow_ai_case'), eq(tasks.subjectId, caseId), ...(status === 'open' ? [eq(tasks.status, 'open')] : [])));
  return list.map((t) => ({ id: t.id, category: t.category, assigneeId: t.assigneeId, status: t.status, dueDate: t.dueDate, dueAt: t.dueAt, note: t.note, facts: t.facts ?? [], subjectId: t.subjectId, subjectType: t.subjectType, createdAt: t.createdAt }));
}
export const isCustodianTask = (t: { facts: { raw?: string }[] }) => t.facts.some((f) => f.raw === 'shadow_custodian');
export const reserveOf = (t: { facts: { raw?: string; value: string }[] }) => t.facts.find((f) => f.raw === 'shadow_reserve' || f.raw === 'shadow_custodian')?.value ?? null;

export async function contributorsOf(db: Executor, tenantId: string, caseId: string): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const r of await rows<{ step: string; user_id: string }>(db, sql`select step, user_id from shadow_ai_contributions where tenant_id = ${tenantId} and case_id = ${caseId} order by on_day, user_id`)) {
    (out[r.step] ??= []).push(r.user_id);
  }
  return out;
}

/** Chi vede un caso (SH.2): ruoli di lettura; parti; chi ha (o ha avuto) un'attività; Procurement le sue spese. */
export async function canSeeCase(db: Executor, p: Principal, c: CaseRec, units: OrgUnit[]): Promise<boolean | 'board'> {
  const mine = (await rows(db, sql`select status from tasks where tenant_id = ${p.tenantId} and subject_type = 'shadow_ai_case' and subject_id = ${c.id} and assignee_id = ${p.userId}`)) as { status: string }[];
  if (p.role === 'board') return mine.some((t) => t.status === 'open') ? true : 'board';
  if (['caio', 'compliance', 'security', 'auditor', 'hr'].includes(p.role)) return true;
  if (mine.length) return true;
  if (areaResponsibleOf(c, units) === p.userId || unitOf(units, c.reportedOrgUnitId)?.responsibleId === p.userId) return true;
  if (p.role === 'procurement') {
    const own = await rows(db, sql`select 1 from shadow_ai_reports where tenant_id = ${p.tenantId} and case_id = ${c.id} and channel = 'expense_claim' and reporter_id = ${p.userId} limit 1`);
    return own.length > 0;
  }
  return false;
}
/** Caso visibile a chi chiede, altrimenti 404 (403 spiegato per il vertice). */
export async function visibleCase(db: Executor, p: Principal, id: string): Promise<{ c: CaseRec; units: OrgUnit[] }> {
  const c = await loadCase(db, p.tenantId, id);
  if (!c) throw notFound('Caso');
  const units = await orgUnits(db, p.tenantId);
  const v = await canSeeCase(db, p, c, units);
  if (v === 'board') throw new AppError(403, 'FORBIDDEN', 'Il vertice vede il quadro d’insieme; il dettaglio dei casi lo seguono CAIO, Compliance, Security e le verifiche interne');
  if (!v) throw notFound('Caso');
  return { c, units };
}

/* -------------------------------------------------------------------------------------------- scritture di base */

const JSONB = new Set(['source', 'risk', 'containment', 'need', 'resolution']);
/** Scrittura atomica: passa solo se la versione è quella letta (corsa tra due scritture → 409, nessuna scrittura). */
async function bump(db: Executor, c: CaseRec, fields: Record<string, unknown>): Promise<CaseRec> {
  const sets = Object.entries(fields).map(([k, v]) =>
    v === null || v === undefined ? sql`${sql.identifier(k)} = null` : JSONB.has(k) ? sql`${sql.identifier(k)} = ${JSON.stringify(v)}::jsonb` : sql`${sql.identifier(k)} = ${v}`,
  );
  const r = await rows(db, sql`update shadow_ai_cases set ${sql.join([...sets, sql`version = version + 1`], sql`, `)} where tenant_id = ${c.tenantId} and id = ${c.id} and version = ${c.version} returning *`);
  if (!r.length) throw changed();
  return mapCase(r[0]);
}
const changed = () => conflict('CASE_STATE_CHANGED', 'Il caso è cambiato mentre lo guardavi: ricarica la pagina');

type Actor = Principal | 'anonymous' | 'platform';
const actorName = (a: Actor) => (a === 'anonymous' ? 'Segnalazione anonima' : a === 'platform' ? 'Piattaforma' : a.name);
/** Voce della storia del caso (solo il giorno) e, per gli atti delle persone e della piattaforma, del registro. */
async function history(
  db: Executor,
  c: { id: string; tenantId: string },
  actor: Actor,
  action: string,
  summary: string,
  rationale: string | null = null,
  o: { onDay?: string; atDayStart?: boolean; audit?: boolean } = {},
): Promise<void> {
  const day = o.onDay ?? today();
  await db.execute(sql`insert into shadow_ai_case_events (tenant_id, case_id, occurred_on, at_day_start, actor_id, actor_name, action, summary, rationale)
    values (${c.tenantId}, ${c.id}, ${day}, ${!!o.atDayStart}, ${typeof actor === 'object' ? actor.userId : null}, ${actorName(actor)}, ${action}, ${summary.slice(0, 500)}, ${rationale})`);
  if (o.audit === false) return;
  // registro dell'organizzazione: mai la segnalazione in sé; gli atti nati da segnalazioni hanno solo la mezzanotte del giorno
  await recordEvent(db, typeof actor === 'object' ? actor : null, c.tenantId, {
    action,
    entityType: 'shadow_ai_case',
    entityId: c.id,
    systemId: null,
    summary: summary.slice(0, 500),
    rationale,
    ...(typeof actor === 'object' ? {} : { occurredAt: new Date(`${day}T00:00:00.000Z`) }),
  });
}
async function contribute(db: Executor, c: CaseRec, step: string, userId: string) {
  await db.execute(sql`insert into shadow_ai_contributions (tenant_id, case_id, step, user_id, on_day) values (${c.tenantId}, ${c.id}, ${step}, ${userId}, ${today()}) on conflict do nothing`);
}

async function closeTasks(db: Executor, tenantId: string, caseId: string, categories: string[], outcome: string, by: string | null, status: 'done' | 'cancelled' = 'done') {
  if (!categories.length) return;
  await db
    .update(tasks)
    .set({ status, outcome, completedBy: by, completedAt: now() })
    .where(and(eq(tasks.tenantId, tenantId), eq(tasks.subjectType, 'shadow_ai_case'), eq(tasks.subjectId, caseId), eq(tasks.status, 'open'), inArray(tasks.category, categories)));
}
const STEP_TASK_CATEGORIES = Object.values(STEP_CATEGORY);

async function createTask(
  db: Executor,
  tenantId: string,
  o: { c: CaseRec | null; unitName: string; category: string; pick: ShadowPick; note: string; dueDate: string; dueAt?: Date | null; createdOn?: string; needId?: string; complete?: boolean; extraFacts?: { label: string; value: string; raw?: string }[] },
): Promise<string> {
  const text = TASK_TEXT[o.category];
  const facts: { label: string; value: string; raw?: string }[] = [];
  if (o.c) facts.push({ label: 'Caso', value: `${o.c.code} · ${o.c.toolName} · ${o.unitName}` });
  facts.push({ label: 'Perché tocca a te', value: text.why });
  if (o.pick.reserveReason) facts.push({ label: 'Riserva', value: o.pick.reserveReason, raw: o.pick.custodian ? 'shadow_custodian' : 'shadow_reserve' });
  if (!o.pick.userId) facts.push({ label: 'Manca chi può farlo', value: `Serve: ${o.pick.need ?? 'una persona ammessa'}`, raw: 'shadow_missing' });
  facts.push(...(o.extraFacts ?? []));
  const [t] = await db
    .insert(tasks)
    .values({
      tenantId,
      kind: 'action',
      category: o.category,
      module: MODULE,
      title: text.title,
      summaryTitle: o.c ? `${text.title}: ${o.c.toolName} · ${o.unitName}` : `${text.title} di ${o.unitName}`,
      contextLabel: 'Usi non autorizzati',
      note: o.note,
      facts,
      dueDate: o.dueDate,
      dueAt: o.dueAt ?? null,
      subjectType: o.c ? 'shadow_ai_case' : 'shadow_ai_need',
      subjectId: o.c?.id ?? o.needId ?? null,
      assigneeId: o.pick.userId,
      requestedBy: null,
      allowedActions: o.complete ? ['complete'] : [],
      // nate da una segnalazione: solo il giorno (mezzanotte UTC), mai l'istante
      ...(o.createdOn ? { createdAt: new Date(`${o.createdOn}T00:00:00.000Z`) } : {}),
    })
    .returning({ id: tasks.id });
  if (o.pick.userId) {
    await enqueueNotification(db, tenantId, { userIds: [o.pick.userId], event: 'shadow_ai.task', title: o.c ? `${text.title}: ${o.c.toolName}` : text.title, link: { kind: 'task', id: t.id } });
  }
  return t.id;
}

/* ----------------------------------------------------------------------------------------------- passi e attività */

function stepNote(c: CaseRec, step: string, unitName: string, hint: string | null): string {
  switch (step) {
    case 'source_check':
      return `${c.toolName} è stato rilevato da strumenti tecnici in ${unitName}. Prima di usare la rilevazione va verificato che sia legittima (informativa, Statuto dei lavoratori): firmano HR e il DPO.`;
    case 'risk':
      return `${c.toolName} è usato in ${unitName} (${USERS_LABEL[c.usersBand] ?? 'numero non noto'}). Indica quali dati sono coinvolti, che rischio c’è e quali tutele servono.`;
    case 'containment':
      return `Scegli una misura proporzionata a ciò che si è fatto con ${c.toolName}: rivolta alla condotta, non al solo uso.`;
    case 'block_decision':
      return `È stato proposto di bloccare ${c.toolName} per ${unitName}. Se non decidi, resta in vigore la misura d’uso e lo strumento resta raggiungibile.`;
    case 'need':
      return `Nel tuo ufficio si usa ${c.toolName}${hint ? ` per «${hint}»` : ''}. Descrivi di che cosa c’è bisogno: serve a trovare un’alternativa, non a sanzionare.`;
    case 'resolution':
      return `Decidi come coprire il bisogno di ${unitName}: ${c.toolName}. Se non decidi, l’uso continua fuori dal registro.`;
    case 'regularisation':
      return 'Lo strumento è stato autorizzato: avvia il progetto nel Wizard e collegalo al caso.';
    case 'closure':
      return `L’osservazione di ${MONITORING_DAYS} giorni è finita: verifica che l’uso non si sia ripresentato e chiudi.`;
    default:
      return '';
  }
}

/** Sceglie chi riceve il passo, dal punto unico, con le esclusioni del caso. */
async function assigneeFor(db: Executor, c: CaseRec, units: OrgUnit[], step: string, signer?: 'hr' | 'dpo'): Promise<ShadowPick> {
  const resp = areaResponsibleOf(c, units);
  const contrib = await contributorsOf(db, c.tenantId, c.id);
  const ex = (ids: (string | null)[], why: string) => ids.map((id) => [id, why] as [string | null, string]);
  switch (step) {
    case 'source_check': {
      const parties = await shadowParties(db, c.tenantId, resp, [
        [c.sourceUploadedBy, 'ha caricato la rilevazione tecnica'],
        ...ex([c.sourceHrSignedBy, c.sourceDpoSignedBy], 'ha già firmato la verifica della fonte'),
      ]);
      return signer === 'dpo'
        ? pickShadowAssignee(db, c.tenantId, { qualifier: 'is_dpo', parties, reserve: [], verb: 'Firma', custodian: true })
        : pickShadowAssignee(db, c.tenantId, { roles: ['hr'], parties, reserve: [], verb: 'Firma', custodian: true });
    }
    case 'risk':
      return pickShadowAssignee(db, c.tenantId, { roles: ['compliance', 'security'], parties: await shadowParties(db, c.tenantId, resp), reserve: ['caio'], verb: 'Valuta', custodian: true });
    case 'containment':
      return pickShadowAssignee(db, c.tenantId, { roles: ['security', 'compliance'], parties: await shadowParties(db, c.tenantId, resp), reserve: ['caio'], verb: 'Sceglie la misura', custodian: true });
    case 'block_decision':
      return pickShadowAssignee(db, c.tenantId, {
        roles: ['caio'],
        parties: await shadowParties(db, c.tenantId, resp, [[c.blockProposedBy, 'ha proposto il blocco'], ...ex(contrib.risk ?? [], 'ha valutato il rischio di questo caso')]),
        reserve: ['board'],
        verb: 'Decide',
        custodian: true,
      });
    case 'need':
      return pickShadowAssignee(db, c.tenantId, { person: resp, personMissing: 'il responsabile dell’area non è indicato o non è più attivo', parties: new Map(), reserve: ['caio'], verb: 'Descrive il bisogno', custodian: false });
    case 'resolution':
      return pickShadowAssignee(db, c.tenantId, {
        roles: ['caio'],
        parties: await shadowParties(db, c.tenantId, resp, ex(contrib.risk ?? [], 'ha valutato il rischio di questo caso')),
        reserve: ['board'],
        verb: 'Decide',
        custodian: true,
      });
    case 'regularisation':
      return pickShadowAssignee(db, c.tenantId, { person: resp, personMissing: 'il responsabile dell’area non è indicato o non è più attivo', parties: new Map(), reserve: ['caio'], verb: 'Avvia il progetto', custodian: false });
    case 'closure':
      return pickShadowAssignee(db, c.tenantId, {
        roles: ['compliance', 'auditor'],
        parties: await shadowParties(db, c.tenantId, resp, [
          ...ex([...(contrib.risk ?? []), ...(contrib.containment ?? []), ...(contrib.need ?? [])], 'ha lavorato a questo caso'),
          ...ex([c.blockDecidedBy, c.resolutionDecidedBy], 'ha deciso su questo caso'),
        ]),
        reserve: ['caio', 'board'],
        verb: 'Chiude',
        custodian: false,
      });
    default:
      return { userId: null, reserveReason: null, custodian: false, need: null };
  }
}

async function hintOf(db: Executor, c: CaseRec): Promise<string | null> {
  const r = (await rows<{ need_hint: string }>(db, sql`select need_hint from shadow_ai_reports where tenant_id = ${c.tenantId} and case_id = ${c.id} and released and need_hint is not null order by received_on limit 1`))[0];
  return r?.need_hint ?? null;
}

/** Entra in un passo: chiude le attività dei passi precedenti e apre quella del nuovo, con la riserva scritta. */
async function enterStep(db: Executor, c: CaseRec, units: OrgUnit[], step: string, actor: Actor, o: { createdOn?: string; by?: string | null; outcome?: string } = {}): Promise<void> {
  await closeTasks(db, c.tenantId, c.id, STEP_TASK_CATEGORIES, o.outcome ?? 'completed', o.by ?? null);
  if (!STEP_CATEGORY[step]) return;
  const unitName = unitOf(units, c.orgUnitId)?.name ?? 'area';
  const pick = await assigneeFor(db, c, units, step, step === 'source_check' ? (c.sourceHrSignedBy ? 'dpo' : 'hr') : undefined);
  await createTask(db, c.tenantId, { c, unitName, category: STEP_CATEGORY[step], pick, note: stepNote(c, step, unitName, step === 'need' ? await hintOf(db, c) : null), dueDate: addDays(today(), STEP_DUE[step] ?? 7), createdOn: o.createdOn });
  if (pick.reserveReason) await history(db, c, actor === 'anonymous' ? 'platform' : actor, 'shadow_ai.reserve_assigned', `${STEP_LABEL[step]}: ${pick.reserveReason}`, null, { onDay: o.createdOn });
}

/* ------------------------------------------------------------------------- rilascio, osservazione, riassegnazione */

async function nextCode(db: Executor, tenantId: string, day: string): Promise<string> {
  const year = day.slice(0, 4);
  const r = (await rows<{ n: number | null }>(db, sql`select max(substring(code from 9)::int) as n from shadow_ai_cases where tenant_id = ${tenantId} and code ~ ${`^SA-${year}-[0-9]+$`}`))[0];
  return `SA-${year}-${String((r?.n ?? 0) + 1).padStart(3, '0')}`;
}

async function insertCase(db: Executor, tenantId: string, o: { toolName: string; toolUrlDomain: string | null; orgUnitId: string; channel: string; usersBand: string; data: string[]; outputs: string[]; day: string; step: string; technical?: { uploadedBy: string; period: string } }): Promise<CaseRec> {
  const code = await nextCode(db, tenantId, o.day);
  const r = await rows(
    db,
    sql`insert into shadow_ai_cases (tenant_id, code, tool_name, tool_key, tool_url_domain, reported_org_unit_id, org_unit_id, channel, users_band, step, detected_on, created_on, risk, containment, need, source_status, source_uploaded_by, technical_period)
        values (${tenantId}, ${code}, ${o.toolName}, ${toolKeyOf(o.toolName)}, ${o.toolUrlDomain}, ${o.orgUnitId}, ${o.orgUnitId}, ${o.channel}, ${o.usersBand}, ${o.step}, ${o.day}, ${o.day},
                ${JSON.stringify(emptyRisk(o.data, o.outputs))}::jsonb, ${JSON.stringify(emptyContainment())}::jsonb, ${JSON.stringify(emptyNeed())}::jsonb,
                ${o.technical ? 'waiting' : null}, ${o.technical?.uploadedBy ?? null}, ${o.technical?.period ?? null})
        returning *`,
  );
  return mapCase(r[0]);
}

/**
 * Lavoro in sospeso dell'organizzazione, fatto all'inizio di ogni rotta del presidio (sotto un lucchetto per
 * organizzazione): rilascio delle segnalazioni dei giorni precedenti, fine dell'osservazione, riassegnazione delle
 * attività di persone disattivate.
 */
export async function refreshTenant(db: Executor, tenantId: string): Promise<void> {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`shadow_ai:${tenantId}`}))`);
  const day = today();
  const pending = await rows(db, sql`select * from shadow_ai_reports where tenant_id = ${tenantId} and not released and received_on < ${day} order by received_on, id`);
  const units = pending.length ? await orgUnits(db, tenantId) : [];
  for (const r of pending) await releaseReport(db, tenantId, r, units);
  // fine dell'osservazione → chiusura
  for (const c of (await rows(db, sql`select * from shadow_ai_cases where tenant_id = ${tenantId} and step = 'monitoring' and monitoring_until <= ${day}`)).map(mapCase)) {
    const u = await orgUnits(db, tenantId);
    const next = await bump(db, c, { step: 'closure' });
    await history(db, next, 'platform', 'shadow_ai.monitoring_over', `Finita l’osservazione di ${MONITORING_DAYS} giorni: si verifica e si chiude`);
    await enterStep(db, next, u, 'closure', 'platform');
  }
  await reassignInactive(db, tenantId);
}

async function releaseReport(db: Executor, tenantId: string, r: Row, units: OrgUnit[]): Promise<void> {
  const day = String(r.received_on);
  const unit = unitOf(units, String(r.org_unit_id));
  const unitName = unit?.name ?? 'area';
  const channel = String(r.channel);
  const reportActor: Actor = channel === 'anonymous_form' ? 'anonymous' : 'platform';
  if (r.kind === 'need') {
    const n = (await rows(db, sql`insert into shadow_ai_need_requests (tenant_id, org_unit_id, need_hint, received_on) values (${tenantId}, ${r.org_unit_id}, ${r.need_hint}, ${day}) returning id`))[0];
    const pick = await pickShadowAssignee(db, tenantId, { roles: ['caio'], parties: new Map(), reserve: [], verb: 'Risponde', custodian: false });
    await createTask(db, tenantId, {
      c: null,
      unitName,
      category: 'shadow_ai_need_request',
      pick,
      needId: String(n.id),
      note: `Una persona di ${unitName} racconta: «${r.need_hint}». Puoi avviare un nuovo progetto, indicare uno strumento già autorizzato o rispondere «non per ora».`,
      dueDate: addDays(today(), 14),
      createdOn: day,
    });
    await db.execute(sql`update shadow_ai_reports set released = true, need_id = ${n.id} where tenant_id = ${tenantId} and id = ${r.id}`);
    return;
  }
  // stesso strumento × stessa area entro 30 giorni (o durante l'osservazione) → si unisce; in osservazione è una ricaduta
  const same = (
    await rows(
      db,
      sql`select * from shadow_ai_cases where tenant_id = ${tenantId} and tool_key = ${r.tool_key} and org_unit_id = ${r.org_unit_id} and step <> 'closed'
          and (step = 'monitoring' or detected_on >= ${addDays(day, -30)}) order by detected_on desc limit 1`,
    )
  ).map(mapCase)[0];
  let caseId: string;
  if (same) {
    caseId = same.id;
    await history(db, same, reportActor, 'shadow_ai.report_received', `Nuova segnalazione dello stesso strumento (${CHANNEL_LABEL[channel]})`, null, { onDay: day, atDayStart: true, audit: false });
    if (same.step === 'monitoring') {
      const next = await bump(db, same, { step: 'need', recurrences: same.recurrences + 1, monitoring_until: null });
      await history(db, next, 'platform', 'shadow_ai.reopened', 'Ricaduta durante l’osservazione: il caso torna all’analisi del bisogno', null, { onDay: day, atDayStart: true });
      await enterStep(db, next, units, 'need', 'platform', { createdOn: day, outcome: 'superseded' });
    }
  } else {
    const c = await insertCase(db, tenantId, {
      toolName: String(r.tool_name),
      toolUrlDomain: str(r.tool_url_domain),
      orgUnitId: String(r.org_unit_id),
      channel,
      usersBand: String(r.users_band),
      data: (r.data_entered as string[]) ?? [],
      outputs: (r.outputs_used_for as string[]) ?? [],
      day,
      step: 'risk',
    });
    caseId = c.id;
    await history(db, c, reportActor, 'shadow_ai.report_received', channel === 'anonymous_form' ? 'Segnalazione ricevuta' : `Segnalazione ricevuta (${CHANNEL_LABEL[channel]})`, null, { onDay: day, atDayStart: true, audit: false });
    await history(db, c, 'platform', 'shadow_ai.case_opened', `Caso aperto da una segnalazione: ${c.toolName} · ${unitName}`, null, { onDay: day, atDayStart: true });
    await enterStep(db, c, units, 'risk', 'platform', { createdOn: day });
  }
  await db.execute(sql`update shadow_ai_reports set released = true, case_id = ${caseId} where tenant_id = ${tenantId} and id = ${r.id}`);
}

const PLANE_CATEGORY = { personal_data: 'shadow_ai_plane_personal_data', ip: 'shadow_ai_plane_ip' } as const;
async function reassignInactive(db: Executor, tenantId: string): Promise<void> {
  const stale = await rows<{ id: string; category: string; subject_id: string | null; subject_type: string | null; assignee_id: string; due_date: string | null; due_at: Date | null; note: string | null }>(
    db,
    sql`select t.id, t.category, t.subject_id, t.subject_type, t.assignee_id, t.due_date, t.due_at, t.note from tasks t join users u on u.id = t.assignee_id
        where t.tenant_id = ${tenantId} and t.module = ${MODULE} and t.status = 'open' and not u.active and t.category <> 'shadow_ai_population'`,
  );
  if (!stale.length) return;
  const units = await orgUnits(db, tenantId);
  const REASSIGNED = { label: 'Riassegnata', value: 'Riassegnata: la persona precedente non è più attiva', raw: 'shadow_reassigned' };
  for (const t of stale) {
    if (t.subject_type === 'shadow_ai_need') {
      const pick = await pickShadowAssignee(db, tenantId, { roles: ['caio'], parties: new Map(), reserve: [], verb: 'Risponde', custodian: false });
      if (!pick.userId || pick.userId === t.assignee_id) continue;
      await db.update(tasks).set({ status: 'cancelled', outcome: 'reassigned', completedAt: now() }).where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, t.id)));
      await createTask(db, tenantId, { c: null, unitName: 'un’area', category: t.category, pick, needId: t.subject_id ?? undefined, note: t.note ?? '', dueDate: t.due_date ?? addDays(today(), 7), extraFacts: [REASSIGNED] });
      continue;
    }
    const c = t.subject_id ? await loadCase(db, tenantId, t.subject_id) : null;
    if (!c) continue;
    const slot = t.category === PLANE_CATEGORY.personal_data ? 'personal_data' : t.category === PLANE_CATEGORY.ip ? 'ip' : null;
    const pick = slot ? await planeAssignee(db, c, units, slot) : await assigneeFor(db, c, units, c.step, t.category === 'shadow_ai_source' ? (c.sourceHrSignedBy ? 'dpo' : 'hr') : undefined);
    if (!pick.userId || pick.userId === t.assignee_id) continue;
    await db.update(tasks).set({ status: 'cancelled', outcome: 'reassigned', completedAt: now() }).where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, t.id)));
    const unitName = unitOf(units, c.orgUnitId)?.name ?? 'area';
    const id = await createTask(db, tenantId, { c, unitName, category: t.category, pick, note: t.note ?? '', dueDate: t.due_date ?? addDays(today(), 7), dueAt: t.due_at, extraFacts: [REASSIGNED] });
    if (slot) await db.execute(sql`update shadow_ai_planes set task_id = ${id}, reserve_reason = ${pick.reserveReason} where tenant_id = ${tenantId} and case_id = ${c.id} and slot = ${slot}`);
    const next = await bump(db, c, {});
    await history(db, next, 'platform', 'shadow_ai.reassigned', `${slot ? PLANE_LABEL[slot === 'ip' ? 'tradeSecret' : 'personalData'] : STEP_LABEL[c.step]}: riassegnata perché la persona precedente non è più attiva`);
  }
}

/* ----------------------------------------------------------------------------------------------- segnalazioni */

/** Quote in memoria, su impronta HMAC con un sale casuale del processo: nessun identificativo salvato. */
const SALT = crypto.randomBytes(32);
const quota = { day: '', reports: new Map<string, number>(), lookups: new Map<string, { count: number; since: number }>() };
const qkey = (userId: string, scope: string) => crypto.createHmac('sha256', SALT).update(`${scope}|${userId}`).digest('base64url');
/** Solo per i test: azzera le quote in memoria. */
export function resetShadowQuotas() {
  quota.reports.clear();
  quota.lookups.clear();
}
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/**
 * Codice per seguire una segnalazione anonima: 52 caratteri dell'alfabeto senza simboli ambigui (52 × 5 = 260 bit; 256 è
 * multiplo di 32, quindi nessuna distorsione), a gruppi di 4 con il trattino. Si salva solo l'impronta: i codici più
 * corti già consegnati restano validi (la ricerca è per impronta del testo normalizzato).
 */
export const FOLLOW_UP_CODE_CHARS = 52;
export function followUpCode(): string {
  const bytes = crypto.randomBytes(FOLLOW_UP_CODE_CHARS);
  const s = [...bytes].map((b) => CODE_ALPHABET[b % 32]).join('');
  return s.match(/.{1,4}/g)!.join('-');
}
export const codeHash = (code: string) => crypto.createHash('sha256').update(code.toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');

export async function tenantNames(db: Executor, tenantId: string): Promise<string[]> {
  return (await rows<{ name: string }>(db, sql`select name from users where tenant_id = ${tenantId}`)).map((r) => r.name);
}
export async function assertNoIdentifiers(db: Executor, tenantId: string, fields: Record<string, unknown>) {
  const f = personalIdentifierField(fields, await tenantNames(db, tenantId));
  if (f) throw new AppError(400, 'PERSONAL_IDENTIFIER_NOT_ALLOWED', 'Hai scritto un indirizzo e-mail, un numero o il nome di una persona: toglilo, qui non servono.', { field: f });
}
async function activeUsers(db: Executor, tenantId: string) {
  return Number((await rows<{ n: number }>(db, sql`select count(*)::int as n from users where tenant_id = ${tenantId} and active`))[0].n);
}

export type ReportBody = {
  kind: 'use' | 'need';
  anonymous: boolean;
  toolName?: string;
  toolUrlDomain?: string | null;
  orgUnitId: string;
  whatWasEntered?: string[];
  outputsUsedFor?: string[];
  usersEstimateBand?: string;
  needHint?: string | null;
  fromExpenses?: true;
};
/**
 * Riceve una segnalazione. Non scrive storia, registro, attività o avvisi: tutto nasce al rilascio del giorno dopo.
 * Con `anonymous` non si salva nessun identificativo di chi segnala; neanche per la nominativa (resta solo il canale),
 * salvo «dalle spese» (Procurement), che le serve per seguire le proprie segnalazioni.
 */
export async function submitReport(db: Executor, p: Principal, b: ReportBody) {
  const units = await orgUnits(db, p.tenantId);
  const unit = unitOf(units, b.orgUnitId);
  if (!unit || !unit.active) throw validationError('Scegli l’ufficio', { field: 'orgUnitId' });
  if (b.fromExpenses && (p.role !== 'procurement' || b.anonymous)) throw validationError('Le segnalazioni dalle note spese le fa Acquisti, con il nome', { field: 'fromExpenses' });
  await assertNoIdentifiers(db, p.tenantId, { toolName: b.toolName, needHint: b.needHint });
  const day = today();
  if (quota.day !== day) {
    quota.day = day;
    quota.reports.clear();
  }
  const k = qkey(p.userId, `report|${day}`);
  const used = quota.reports.get(k) ?? 0;
  if (used >= REPORTS_PER_DAY) throw new AppError(429, 'REPORT_QUOTA_EXCEEDED', `Hai già inviato ${REPORTS_PER_DAY} segnalazioni oggi: riprova domani.`, { limit: REPORTS_PER_DAY });
  const code = followUpCode();
  const channel = b.anonymous ? 'anonymous_form' : b.fromExpenses ? 'expense_claim' : 'self_report';
  await db.execute(sql`insert into shadow_ai_reports (tenant_id, kind, channel, reporter_id, tool_name, tool_key, tool_url_domain, org_unit_id, data_entered, outputs_used_for, users_band, need_hint, code_hash, received_on)
    values (${p.tenantId}, ${b.kind}, ${channel}, ${channel === 'expense_claim' ? p.userId : null}, ${b.toolName?.trim() || null}, ${b.toolName ? toolKeyOf(b.toolName) : null}, ${b.toolUrlDomain ?? null},
            ${unit.id}, ${textArray(b.whatWasEntered ?? [])}, ${textArray(b.outputsUsedFor ?? [])}, ${b.usersEstimateBand ?? 'dont_know'}, ${b.needHint?.trim() || null}, ${codeHash(code)}, ${day})`);
  quota.reports.set(k, used + 1);
  const weakAnonymity = b.anonymous && (await activeUsers(db, p.tenantId)) < K;
  return {
    followUpCode: code,
    kind: b.kind,
    receivedOn: day,
    message:
      b.kind === 'need'
        ? 'Grazie. Il CAIO la vedrà da domani e ti risponderà: con questo codice puoi vedere la risposta. Non è collegato al tuo nome.'
        : 'Grazie. Chi gestisce gli usi non autorizzati la vedrà da domani, così l’ora dell’invio non porta a te. Con questo codice puoi vedere come prosegue: non è collegato al tuo nome.',
    weakAnonymity,
    details: { weakAnonymity },
  };
}

export async function reportStatus(db: Executor, p: Principal, code: string) {
  const nowMs = Date.now();
  const k = qkey(p.userId, 'lookup');
  const q = quota.lookups.get(k);
  const fresh = q && nowMs - q.since < HOUR ? q : { count: 0, since: nowMs };
  if (fresh.count >= WRONG_CODES_PER_HOUR) throw new AppError(429, 'LOOKUP_QUOTA_EXCEEDED', 'Troppi codici sbagliati: riprova tra un’ora.');
  const r = (await rows(db, sql`select kind, received_on, case_id, need_id from shadow_ai_reports where tenant_id = ${p.tenantId} and code_hash = ${codeHash(code)}`))[0];
  if (!r) {
    quota.lookups.set(k, { count: fresh.count + 1, since: fresh.since });
    throw notFound('Segnalazione');
  }
  const receivedOn = String(r.received_on);
  if (r.kind === 'need') {
    const n = r.need_id ? (await rows(db, sql`select status, answer_system_id from shadow_ai_need_requests where tenant_id = ${p.tenantId} and id = ${r.need_id}`))[0] : undefined;
    const answered = !!n && n.status !== 'open';
    const alt = answered && n!.answer_system_id ? await systemName(db, p.tenantId, String(n!.answer_system_id)) : null;
    return {
      kind: 'need',
      status: answered ? 'resolved' : 'received',
      statusLabel: answered ? 'Risposta data' : 'Ricevuto',
      receivedOn,
      outcomeText: !answered
        ? 'Il CAIO deve ancora rispondere.'
        : n!.status === 'alternative'
          ? `Puoi usare uno strumento già autorizzato: ${alt ?? 'vedi «Strumenti che puoi usare»'}.`
          : n!.status === 'project_started'
            ? 'È stato avviato un progetto per uno strumento che copra il tuo bisogno.'
            : 'Per ora non si avvia un nuovo strumento. Il bisogno resta registrato.',
    };
  }
  const c = r.case_id ? await loadCase(db, p.tenantId, String(r.case_id)) : null;
  const status = !c ? 'received' : c.step === 'closed' || c.resolution ? 'resolved' : c.step === 'risk' || c.step === 'source_check' ? 'received' : 'in_progress';
  const res = c?.resolution;
  const outcomeText = res
    ? res.outcome === 'authorised_alternative'
      ? `Al posto di questo strumento puoi usare ${(res.alternativeSystemId && (await systemName(db, p.tenantId, res.alternativeSystemId))) || 'uno strumento autorizzato'}: lo trovi in «Strumenti che puoi usare».`
      : NEEDS_PROJECT.includes(res.outcome)
        ? 'Lo strumento verrà autorizzato con alcune regole: le trovi presto in «Strumenti che puoi usare».'
        : res.outcome === 'accepted_low_risk'
          ? 'Il rischio è basso: si può continuare a usarlo con le indicazioni date all’ufficio.'
          : 'Lo strumento non si può usare; il bisogno è stato preso in carico.'
    : status === 'received'
      ? 'La segnalazione è arrivata: stiamo valutando i rischi.'
      : 'Stiamo capendo di che cosa ha bisogno l’ufficio per trovare una soluzione.';
  return { kind: 'use', status, statusLabel: status === 'resolved' ? 'Deciso' : status === 'in_progress' ? 'In corso' : 'Ricevuta', receivedOn, outcomeText };
}

export async function systemName(db: Executor, tenantId: string, id: string): Promise<string | null> {
  const r = (await rows<{ name: string }>(db, sql`select name from ai_systems where tenant_id = ${tenantId} and id = ${id}`))[0];
  return r?.name ?? null;
}
/** Impieghi del catalogo con scheda approvata e in esercizio (le alternative ammesse). */
export async function publishedCatalog(db: Executor, tenantId: string): Promise<{ systemId: string; name: string }[]> {
  return (
    await rows<{ system_id: string; name: string }>(
      db,
      sql`select e.system_id, s.name from shadow_ai_catalog_entries e join ai_systems s on s.id = e.system_id and s.tenant_id = e.tenant_id
          where e.tenant_id = ${tenantId} and e.status = 'approved' and s.lifecycle_status = 'active' order by s.name`,
    )
  ).map((r) => ({ systemId: r.system_id, name: r.name }));
}

export type TechnicalBody = { toolName: string; toolUrlDomain?: string | null; period: string; countsByOrgUnit: { orgUnitId: string; distinctUsersBand: string }[] };
/** Rilevazione tecnica aggregata (Security, atto nominativo): un caso per area, fermo alla verifica della fonte. */
export async function importTechnical(db: Executor, p: Principal, b: TechnicalBody) {
  assertAllowed(await decideShadowAct(db, p.tenantId, p, null, { act: 'technical.import' }));
  const { collectionClearance } = await import('../mvp3/common/collections.js');
  const cl = await collectionClearance(db, p.tenantId, 'shadow_ai_technical_detection');
  if (!cl.cleared) {
    throw conflict('WORKER_DATA_COLLECTION_MISSING', 'Manca la scheda di rilevazione attiva per le rilevazioni tecniche: nessun dato è stato salvato', {
      purpose: 'shadow_ai_technical_detection',
      collectionId: cl.collection?.id ?? null,
      missing: cl.missing,
    });
  }
  const units = await orgUnits(db, p.tenantId);
  const ids = new Set<string>();
  for (const x of b.countsByOrgUnit) {
    if (!unitOf(units, x.orgUnitId)?.active) throw validationError('Area non valida', { field: 'countsByOrgUnit' });
    if (ids.has(x.orgUnitId)) throw validationError('Ogni area una volta sola', { field: 'countsByOrgUnit' });
    ids.add(x.orgUnitId);
  }
  await assertNoIdentifiers(db, p.tenantId, { toolName: b.toolName });
  const month = today().slice(0, 7);
  const n = Number((await rows<{ n: number }>(db, sql`select count(*)::int as n from shadow_ai_cases where tenant_id = ${p.tenantId} and channel = 'technical_detection' and to_char(created_on, 'YYYY-MM') = ${month}`))[0].n);
  if (n + b.countsByOrgUnit.length > TECHNICAL_CASES_PER_MONTH) throw new AppError(429, 'REPORT_QUOTA_EXCEEDED', `Troppi casi dalle rilevazioni tecniche questo mese (al più ${TECHNICAL_CASES_PER_MONTH}): nessun dato è stato salvato`, { limit: TECHNICAL_CASES_PER_MONTH });
  const caseIds: string[] = [];
  for (const x of b.countsByOrgUnit) {
    const c = await insertCase(db, p.tenantId, {
      toolName: b.toolName.trim(),
      toolUrlDomain: b.toolUrlDomain ?? null,
      orgUnitId: x.orgUnitId,
      channel: 'technical_detection',
      usersBand: x.distinctUsersBand,
      data: [],
      outputs: [],
      day: today(),
      step: 'source_check',
      technical: { uploadedBy: p.userId, period: b.period },
    });
    await history(db, c, p, 'shadow_ai.report_received', `Rilevazione tecnica aggregata del periodo ${b.period} (${USERS_LABEL[x.distinctUsersBand]})`);
    await enterStep(db, c, units, 'source_check', p);
    caseIds.push(c.id);
  }
  return { caseIds };
}

/* --------------------------------------------------------------------------------------------- atti sul caso */

/** Mondo del caso per il punto unico: contributori, firme, attività aperta del passo per chi agisce. */
async function worldOf(db: Executor, p: Principal, c: CaseRec, units: OrgUnit[], categories: string[]): Promise<ShadowWorld & { taskId: string | null }> {
  const open = (await caseTasks(db, c.tenantId, c.id)).filter((t) => categories.includes(t.category));
  const t = open.find((x) => x.assigneeId === p.userId) ?? open[0] ?? null;
  return {
    caseId: c.id,
    areaResponsible: areaResponsibleOf(c, units),
    sourceUploadedBy: c.sourceUploadedBy,
    hrSignedBy: c.sourceHrSignedBy,
    dpoSignedBy: c.sourceDpoSignedBy,
    blockProposedBy: c.blockProposedBy,
    contributors: await contributorsOf(db, c.tenantId, c.id),
    deciders: [c.blockDecidedBy, c.resolutionDecidedBy],
    task: t ? { assigneeId: t.assigneeId, custodian: isCustodianTask(t) } : null,
    taskId: t?.id ?? null,
  };
}
/** Caso visibile, versione letta, passo aperto. */
async function prepare(db: Executor, p: Principal, id: string, version: number, step: string | null) {
  const { c, units } = await visibleCase(db, p, id);
  if (version !== c.version) throw conflict('CASE_STATE_CHANGED', 'Il caso è cambiato mentre lo guardavi: ricarica la pagina', { version: c.version });
  if (step && c.step !== step) throw conflict('STEP_CLOSED', `Questo passo non è aperto: il caso è a «${STEP_LABEL[c.step]}»`, { step: c.step });
  return { c, units };
}
const gateFail = (unmet: { key: string; label: string; detail: string | null }[]) => conflict('GATE_NOT_SATISFIED', 'Condizioni non soddisfatte: il passo non si chiude', { unmet });
async function decide(db: Executor, p: Principal, w: ShadowWorld, a: ShadowAct) {
  assertAllowed(await decideShadowAct(db, p.tenantId, p, w, a));
}

export async function signSource(db: Executor, p: Principal, id: string, b: { outcome: 'cleared' | 'not_cleared'; rationale: string; version: number }) {
  const { c, units } = await prepare(db, p, id, b.version, 'source_check');
  if (c.channel !== 'technical_detection') throw conflict('STEP_CLOSED', 'Questo caso non nasce da una rilevazione tecnica');
  const w = await worldOf(db, p, c, units, ['shadow_ai_source']);
  const { hasQualifier } = await import('../mvp3/common/access.js');
  const isDpo = await hasQualifier(db, p.tenantId, p.userId, 'is_dpo');
  const as: 'hr' | 'dpo' = c.sourceHrSignedBy ? 'dpo' : 'hr';
  await decide(db, p, w, { act: 'source.sign', as, outcome: b.outcome, isDpo });
  if (b.outcome === 'cleared') {
    const { collectionClearance } = await import('../mvp3/common/collections.js');
    if (!(await collectionClearance(db, p.tenantId, 'shadow_ai_technical_detection')).cleared) {
      throw gateFail([{ key: 'collection_active', label: 'Scheda di rilevazione per le rilevazioni tecniche attiva', detail: 'La preparano HR, Compliance o il CAIO; la firmano HR e il DPO.' }]);
    }
  }
  const sig = { on: today(), outcome: b.outcome, rationale: b.rationale };
  const source: SourceData = { ...c.source, [as]: sig };
  const fields: Record<string, unknown> = { source, [as === 'hr' ? 'source_hr_signed_by' : 'source_dpo_signed_by']: p.userId };
  await contribute(db, c, 'source_check', p.userId);
  if (b.outcome === 'not_cleared') {
    // una sola firma «non utilizzabile» chiude il passo: i conteggi si scartano, si prosegue con sole misure d'uso
    const next = await bump(db, c, { ...fields, source_status: 'not_cleared', users_band: 'dont_know', step: 'risk' });
    await history(db, next, p, 'shadow_ai.source_signed', 'Fonte non utilizzabile: i conteggi tecnici sono scartati e il caso prosegue solo con misure d’uso', b.rationale);
    await enterStep(db, next, units, 'risk', p, { by: p.userId, outcome: 'not_cleared' });
    return next;
  }
  if (as === 'hr') {
    const next = await bump(db, c, fields);
    await history(db, next, p, 'shadow_ai.source_signed', 'Prima firma (HR): fonte legittima. Manca la firma del DPO', b.rationale);
    await enterStep(db, next, units, 'source_check', p, { by: p.userId, outcome: 'cleared' });
    return next;
  }
  const next = await bump(db, c, { ...fields, source_status: 'cleared', step: 'risk' });
  await history(db, next, p, 'shadow_ai.source_signed', 'Seconda firma (DPO): fonte verificata, legittima', b.rationale);
  await enterStep(db, next, units, 'risk', p, { by: p.userId, outcome: 'cleared' });
  return next;
}

export type RiskBody = {
  orgUnitId: string;
  dataInvolved: string[];
  outputsUsedFor: string[];
  vendorLocation: 'eu' | 'non_eu' | 'unknown' | null;
  specificRisk: 'high' | 'medium' | 'low' | null;
  noMarginChecks: RiskData['noMarginChecks'];
  protectionPlanes: RiskData['protectionPlanes'];
  areaRationale?: string | null;
  complete: boolean;
  version: number;
};
export async function saveRisk(db: Executor, p: Principal, id: string, b: RiskBody) {
  const { c, units } = await prepare(db, p, id, b.version, 'risk');
  const unit = unitOf(units, b.orgUnitId);
  if (!unit || !unit.active) throw validationError('Conferma o correggi l’area', { field: 'orgUnitId' });
  const w = await worldOf(db, p, c, units, ['shadow_ai_risk']);
  await decide(db, p, w, { act: 'risk.save', newAreaResponsible: unit.responsibleId });
  const rel = relevantPlanes(b.dataInvolved);
  for (const k of Object.keys(b.protectionPlanes) as PlaneKey[]) {
    if (b.protectionPlanes[k] && !rel.includes(k)) throw validationError(`«${PLANE_LABEL[k]}» non è pertinente per i dati indicati`, { field: `protectionPlanes.${k}` });
  }
  const areaChanged = unit.id !== c.orgUnitId;
  if (unit.id !== c.reportedOrgUnitId && areaChanged && !(b.areaRationale && b.areaRationale.trim().length >= 10)) throw validationError('Spiega perché l’area è diversa da quella segnalata', { field: 'areaRationale' });
  const risk: RiskData = {
    dataInvolved: b.dataInvolved,
    outputsUsedFor: b.outputsUsedFor,
    vendorLocation: b.vendorLocation,
    specificRisk: b.specificRisk,
    noMarginChecks: b.noMarginChecks,
    protectionPlanes: Object.fromEntries(Object.entries(b.protectionPlanes).filter(([, v]) => v)) as RiskData['protectionPlanes'],
    savedOn: today(),
  };
  if (b.complete) {
    const unmet = unmetOf(riskConditions(true, risk));
    if (unmet.length) throw gateFail(unmet);
  }
  await contribute(db, c, 'risk', p.userId);
  let next = await bump(db, c, { risk, org_unit_id: unit.id, org_unit_confirmed: true, ...(b.complete ? { step: 'containment' } : {}) });
  if (areaChanged) await history(db, next, p, 'shadow_ai.area_changed', `Area corretta: ${unit.name}`, b.areaRationale ?? null);
  await history(db, next, p, 'shadow_ai.risk_saved', `${b.complete ? 'Rischio valutato' : 'Bozza della valutazione'}: ${risk.specificRisk ? `rischio ${RISK_LABEL[risk.specificRisk]}` : 'rischio da definire'}; area confermata (${unit.name})`);
  if (!b.complete) {
    // l'area cambiata può cambiare chi è parte in causa: l'attività aperta si risceglie se ora tocca a una parte
    if (areaChanged && unit.responsibleId === w.task?.assigneeId) await enterStep(db, next, units, 'risk', p, { outcome: 'superseded' });
    return next;
  }
  // piani di tutela: un'attività a 4 ore per ogni piano «sì» o «da chiarire»
  const personal = risk.protectionPlanes.personalData && risk.protectionPlanes.personalData !== 'no';
  const ip = (['tradeSecret', 'patentability'] as const).filter((k) => risk.protectionPlanes[k] && risk.protectionPlanes[k] !== 'no');
  const unitName = unit.name;
  for (const [slot, planes] of [...(personal ? [['personal_data', ['personalData']] as const] : []), ...(ip.length ? [['ip', ip] as const] : [])]) {
    const pick = await planeAssignee(db, next, units, slot);
    const taskId = await createTask(db, p.tenantId, {
      c: next,
      unitName,
      category: PLANE_CATEGORY[slot],
      pick,
      note: slot === 'personal_data' ? `${next.toolName} in ${unitName}: valuta se c’è stata una violazione di dati personali e se va comunicata.` : `${next.toolName} in ${unitName}: valuta se segreti aziendali o risultati brevettabili sono stati esposti.`,
      dueDate: today(),
      dueAt: new Date(now().getTime() + 4 * HOUR),
    });
    await db.execute(sql`insert into shadow_ai_planes (tenant_id, case_id, slot, planes, task_id, reserve_reason) values (${p.tenantId}, ${next.id}, ${slot}, ${textArray([...planes])}, ${taskId}, ${pick.reserveReason})`);
    await history(db, next, p, 'shadow_ai.plane_task_created', `${slot === 'personal_data' ? 'Dati personali' : 'Segreti e brevetti'}: valutazione entro 4 ore${pick.reserveReason ? ` (${pick.reserveReason})` : ''}`);
  }
  await enterStep(db, next, units, 'containment', p, { by: p.userId });
  next = (await loadCase(db, p.tenantId, next.id))!;
  return next;
}
async function planeAssignee(db: Executor, c: CaseRec, units: OrgUnit[], slot: 'personal_data' | 'ip'): Promise<ShadowPick> {
  return pickShadowAssignee(db, c.tenantId, { qualifier: slot === 'personal_data' ? 'is_dpo' : 'is_ip_officer', parties: await shadowParties(db, c.tenantId, areaResponsibleOf(c, units)), reserve: ['caio'], verb: 'Valuta', custodian: false });
}

export type ContainmentBody = { measure: string; note: string; blockCondition?: string | null; blockRationale?: string | null; alternativeSystemId?: string | null; complete: boolean; version: number };
export async function saveContainment(db: Executor, p: Principal, id: string, b: ContainmentBody) {
  const { c, units } = await prepare(db, p, id, b.version, 'containment');
  const w = await worldOf(db, p, c, units, ['shadow_ai_containment']);
  await decide(db, p, w, { act: 'containment.save' });
  await assertNoIdentifiers(db, p.tenantId, { note: b.note, blockRationale: b.blockRationale });
  const catalog = await publishedCatalog(db, p.tenantId);
  if (b.alternativeSystemId && !catalog.some((x) => x.systemId === b.alternativeSystemId)) throw validationError('Lo strumento indicato non è nel catalogo degli strumenti autorizzati', { field: 'alternativeSystemId' });
  if (b.measure === 'technical_tool_block') {
    const reason = blockRefusal({ sourceNotCleared: c.sourceStatus === 'not_cleared', blockCondition: b.blockCondition, blockRationale: b.blockRationale, alternativeInCatalog: !!b.alternativeSystemId });
    if (reason) throw conflict('BLOCK_NOT_ALLOWED', reason, { reason });
  }
  const block = b.measure === 'technical_tool_block';
  const containment: ContainmentData = {
    ...c.containment,
    measure: b.measure,
    note: b.note,
    blockCondition: block ? (b.blockCondition ?? null) : null,
    blockRationale: block ? (b.blockRationale ?? null) : null,
    alternativeSystemId: b.alternativeSystemId ?? null,
    savedOn: today(),
    ...(block && b.complete ? { blockStatus: 'proposed', blockOn: null, blockDecisionRationale: null } : {}),
  };
  await contribute(db, c, 'containment', p.userId);
  const step = !b.complete ? null : block ? 'block_decision' : 'need';
  const next = await bump(db, c, { containment, ...(step ? { step } : {}), ...(block && b.complete ? { block_proposed_by: p.userId, block_decided_by: null } : {}) });
  await history(db, next, p, 'shadow_ai.containment_saved', `${b.complete ? 'Misura' : 'Bozza della misura'}: ${MEASURE_LABEL[b.measure]}${block && b.complete ? ' (blocco proposto: lo decide un’altra persona)' : ''}`, b.note);
  if (step) await enterStep(db, next, units, step, p, { by: p.userId });
  return next;
}

export async function decideBlock(db: Executor, p: Principal, id: string, b: { decision: 'approve' | 'reject'; rationale: string; version: number }) {
  const { c, units } = await prepare(db, p, id, b.version, 'block_decision');
  const w = await worldOf(db, p, c, units, ['shadow_ai_block']);
  await decide(db, p, w, { act: 'block.decide', decision: b.decision });
  await contribute(db, c, 'block_decision', p.userId);
  const containment: ContainmentData = { ...c.containment, blockStatus: b.decision === 'approve' ? 'approved' : 'rejected', blockOn: today(), blockDecisionRationale: b.rationale };
  const step = b.decision === 'approve' ? 'need' : 'containment';
  const next = await bump(db, c, { containment, block_decided_by: p.userId, step });
  await history(db, next, p, b.decision === 'approve' ? 'shadow_ai.block_decided' : 'shadow_ai.block_refused', b.decision === 'approve' ? 'Blocco tecnico approvato' : 'Blocco non approvato: si torna al contenimento', b.rationale);
  await enterStep(db, next, units, step, p, { by: p.userId, outcome: b.decision });
  return next;
}

export async function assessPlane(db: Executor, p: Principal, id: string, plane: string, b: { outcome: string; rationale: string; version: number }) {
  const slot = plane === 'personalData' || plane === 'personal_data' ? 'personal_data' : plane === 'tradeSecret' || plane === 'patentability' || plane === 'ip' ? 'ip' : null;
  if (!slot) throw notFound('Piano di tutela');
  const { c, units } = await prepare(db, p, id, b.version, null);
  const pl = (await rows(db, sql`select * from shadow_ai_planes where tenant_id = ${p.tenantId} and case_id = ${c.id} and slot = ${slot}`))[0];
  if (!pl) throw notFound('Piano di tutela');
  if (pl.status !== 'open') throw conflict('STEP_CLOSED', 'Questa tutela è già stata valutata');
  if (!PLANE_OUTCOMES[slot].includes(b.outcome)) throw validationError('Esito non valido per questa tutela', { field: 'outcome' });
  const w = await worldOf(db, p, c, units, [PLANE_CATEGORY[slot]]);
  await decide(db, p, w, { act: 'plane.assess' });
  const next = await bump(db, c, {});
  await db.execute(sql`update shadow_ai_planes set status = 'assessed', outcome = ${b.outcome}, rationale = ${b.rationale}, assessed_by = ${p.userId}, assessed_on = ${today()} where tenant_id = ${p.tenantId} and id = ${pl.id}`);
  await closeTasks(db, p.tenantId, c.id, [PLANE_CATEGORY[slot]], b.outcome, p.userId);
  await history(db, next, p, 'shadow_ai.plane_assessed', `${slot === 'personal_data' ? 'Dati personali' : 'Segreti e brevetti'}: ${PLANE_OUTCOME_LABEL[b.outcome].toLowerCase()}${b.outcome === 'breach_notifiable' ? '. Da comunicare entro 72 ore: verificare con un legale' : ''}`, b.rationale);
  return next;
}

export async function describeNeed(db: Executor, p: Principal, id: string, b: { activity: string; frequency: string; expectedBenefit: string; hrConsulted?: boolean; complete: boolean; version: number }) {
  const { c, units } = await prepare(db, p, id, b.version, 'need');
  const w = await worldOf(db, p, c, units, ['shadow_ai_need']);
  await decide(db, p, w, { act: 'need.describe' });
  await assertNoIdentifiers(db, p.tenantId, { activity: b.activity, frequency: b.frequency, expectedBenefit: b.expectedBenefit });
  const need: NeedData = { activity: b.activity, frequency: b.frequency, expectedBenefit: b.expectedBenefit, hrConsulted: !!b.hrConsulted, describedOn: today() };
  if (b.complete) {
    const unmet = unmetOf(needConditions(need));
    if (unmet.length) throw gateFail(unmet);
  }
  await contribute(db, c, 'need', p.userId);
  const next = await bump(db, c, { need, need_described_by: p.userId, ...(b.complete ? { step: 'resolution' } : {}) });
  await history(db, next, p, 'shadow_ai.need_described', b.complete ? 'Bisogno descritto' : 'Bozza del bisogno');
  if (b.complete) await enterStep(db, next, units, 'resolution', p, { by: p.userId });
  return next;
}

async function openPlanes(db: Executor, tenantId: string, caseId: string) {
  return (await rows<{ slot: string }>(db, sql`select slot from shadow_ai_planes where tenant_id = ${tenantId} and case_id = ${caseId} and status = 'open'`)).map((r) => r.slot);
}
export type ResolutionBody = { action: 'decide' | 'return_to_need'; outcome?: string; rationale: string; conditions?: string[]; alternativeSystemId?: string | null; trialEndsOn?: string | null; needCoveredHow?: string | null; version: number };
export async function resolveCase(db: Executor, p: Principal, id: string, b: ResolutionBody) {
  const { c, units } = await prepare(db, p, id, b.version, 'resolution');
  const w = await worldOf(db, p, c, units, ['shadow_ai_resolution']);
  await decide(db, p, w, { act: 'resolution', action: b.action });
  if (b.action === 'return_to_need') {
    await contribute(db, c, 'resolution', p.userId);
    const next = await bump(db, c, { step: 'need' });
    await history(db, next, p, 'shadow_ai.returned_to_need', 'Rimandato all’analisi del bisogno', b.rationale);
    await enterStep(db, next, units, 'need', p, { by: p.userId, outcome: 'return_to_need' });
    return next;
  }
  await assertNoIdentifiers(db, p.tenantId, { conditions: b.conditions, needCoveredHow: b.needCoveredHow });
  const catalog = await publishedCatalog(db, p.tenantId);
  const conds = resolutionConditions({ need: c.need, risk: c.risk, openPlanes: await openPlanes(db, p.tenantId, c.id), publishedAlternatives: catalog.map((x) => x.systemId), today: today() }, b);
  const unmet = unmetOf(conds);
  if (unmet.length) throw gateFail(unmet);
  const reserve = w.taskId ? reserveOf((await caseTasks(db, p.tenantId, c.id)).find((t) => t.id === w.taskId) ?? { facts: [] }) : null;
  const resolution: ResolutionData = {
    outcome: b.outcome!,
    rationale: b.rationale,
    conditions: (b.conditions ?? []).map((x) => x.trim()).filter(Boolean),
    alternativeSystemId: b.outcome === 'authorised_alternative' ? (b.alternativeSystemId ?? null) : null,
    trialEndsOn: b.outcome === 'trial' ? (b.trialEndsOn ?? null) : null,
    needCoveredHow: b.outcome === 'discontinued' ? (b.needCoveredHow ?? null) : null,
    decidedOn: today(),
    reserveReason: reserve,
  };
  await contribute(db, c, 'resolution', p.userId);
  const { governanceMode } = await tenantMode(db, p.tenantId);
  const step = NEEDS_PROJECT.includes(resolution.outcome) ? 'regularisation' : governanceMode === 'light' && c.risk.specificRisk === 'low' ? 'closed' : 'monitoring';
  const next = await bump(db, c, {
    resolution,
    resolution_decided_by: p.userId,
    step,
    ...(step === 'monitoring' ? { monitoring_until: addDays(today(), MONITORING_DAYS) } : {}),
    ...(step === 'closed' ? { closed_on: today(), closed_by: p.userId } : {}),
  });
  await history(db, next, p, 'shadow_ai.resolved', `Esito: ${OUTCOME_LABEL[resolution.outcome].toLowerCase()}`, b.rationale);
  if (step === 'closed') await history(db, next, 'platform', 'shadow_ai.closed', 'Chiuso all’esito: in light i casi a rischio basso non hanno osservazione');
  await enterStep(db, next, units, step, p, { by: p.userId, outcome: resolution.outcome });
  // Competenze: con il presidio «people» attivo, HR indica chi va formato (la piattaforma non conosce i nomi)
  if (KEEPS_TOOL.includes(resolution.outcome) && (await activeModules(db, p.tenantId)).has('people')) {
    const unitName = unitOf(units, next.orgUnitId)?.name ?? 'area';
    const pick = await pickShadowAssignee(db, p.tenantId, { roles: ['hr'], parties: new Map(), reserve: ['caio'], verb: 'Indica la popolazione', custodian: false });
    await createTask(db, p.tenantId, {
      c: next,
      unitName,
      category: 'shadow_ai_population',
      pick,
      complete: true,
      dueDate: addDays(today(), 30),
      note: `In ${unitName} si usava ${next.toolName}. Le persone che lo usavano entrano nella popolazione da formare con la base «Uso non autorizzato emerso»: aggiungile in Persone e competenze. La piattaforma non conosce i loro nomi.`,
    });
  }
  return next;
}
async function tenantMode(db: Executor, tenantId: string) {
  const r = (await rows<{ governance_mode: string }>(db, sql`select governance_mode from tenants where id = ${tenantId}`))[0];
  return { governanceMode: r?.governance_mode ?? 'enterprise' };
}
export { tenantMode };

export async function linkRegularisation(db: Executor, p: Principal, id: string, b: { systemId: string; version: number }) {
  const { c, units } = await prepare(db, p, id, b.version, 'regularisation');
  const w = await worldOf(db, p, c, units, ['shadow_ai_regularisation']);
  await decide(db, p, w, { act: 'regularisation.link' });
  const name = await systemName(db, p.tenantId, b.systemId);
  if (!name) throw validationError('Impiego non trovato in questa organizzazione', { field: 'systemId' });
  await contribute(db, c, 'regularisation', p.userId);
  const next = await bump(db, c, { regularisation_system_id: b.systemId, step: 'monitoring', monitoring_until: addDays(today(), MONITORING_DAYS) });
  await history(db, next, p, 'shadow_ai.regularisation_linked', `Collegato l’impiego «${name}»: inizia l’osservazione di ${MONITORING_DAYS} giorni`);
  await enterStep(db, next, units, 'monitoring', p, { by: p.userId });
  return next;
}

export async function closeCase(db: Executor, p: Principal, id: string, b: { rationale: string; version: number }) {
  const { c, units } = await prepare(db, p, id, b.version, 'closure');
  const w = await worldOf(db, p, c, units, ['shadow_ai_closure']);
  await decide(db, p, w, { act: 'close' });
  const unmet = [
    ...(c.monitoringUntil && c.monitoringUntil > today() ? [{ key: 'monitoring_over', label: 'Osservazione finita', detail: `L’osservazione finisce il ${c.monitoringUntil}.` }] : []),
  ];
  if (unmet.length) throw gateFail(unmet);
  await contribute(db, c, 'closure', p.userId);
  const next = await bump(db, c, { step: 'closed', closed_on: today(), closed_by: p.userId });
  await history(db, next, p, 'shadow_ai.closed', 'Caso chiuso: l’uso non si è ripresentato', b.rationale);
  await enterStep(db, next, units, 'closed', p, { by: p.userId });
  return next;
}

export async function answerNeed(db: Executor, p: Principal, id: string, b: { answer: 'project_started' | 'alternative' | 'not_now'; systemId?: string | null; rationale: string }) {
  const n = (await rows(db, sql`select * from shadow_ai_need_requests where tenant_id = ${p.tenantId} and id = ${id} for update`))[0];
  if (!n) throw notFound('Bisogno');
  assertAllowed(await decideShadowAct(db, p.tenantId, p, null, { act: 'need_request.answer', assigneeId: null }));
  if (n.status !== 'open') throw conflict('NEED_ALREADY_ANSWERED', 'A questo bisogno è già stata data una risposta');
  if (b.answer === 'alternative' && !(b.systemId && (await publishedCatalog(db, p.tenantId)).some((x) => x.systemId === b.systemId))) throw validationError('Indica uno strumento del catalogo degli strumenti autorizzati', { field: 'systemId' });
  if (b.answer === 'project_started' && b.systemId && !(await systemName(db, p.tenantId, b.systemId))) throw validationError('Impiego non trovato in questa organizzazione', { field: 'systemId' });
  await db.execute(sql`update shadow_ai_need_requests set status = ${b.answer}, answer_rationale = ${b.rationale}, answer_system_id = ${b.systemId ?? null}, answered_by = ${p.userId}, answered_on = ${today()} where tenant_id = ${p.tenantId} and id = ${id}`);
  await db
    .update(tasks)
    .set({ status: 'done', outcome: b.answer, completedBy: p.userId, completedAt: now() })
    .where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.subjectType, 'shadow_ai_need'), eq(tasks.subjectId, id), eq(tasks.status, 'open')));
  await recordEvent(db, p, p.tenantId, { action: 'shadow_ai.need_answered', entityType: 'shadow_ai_need', entityId: id, summary: `Risposta a un bisogno raccontato: ${NEED_ANSWER_LABEL[b.answer].toLowerCase()}`, rationale: b.rationale });
  return { id, status: b.answer, answerLabel: NEED_ANSWER_LABEL[b.answer] };
}

/* --------------------------------------------------------------------------------------------------- catalogo */

export type CatalogBody = { allowedUses: string; allowedData: string[]; cautions: string; howToAccess: string; recommendedFor?: { orgUnitName: string; insteadOf: string }[] };
export async function proposeCatalogEntry(db: Executor, p: Principal, systemId: string, b: CatalogBody) {
  const s = (await rows<{ owner_id: string | null; name: string }>(db, sql`select owner_id, name from ai_systems where tenant_id = ${p.tenantId} and id = ${systemId}`))[0];
  if (!s) throw notFound('Impiego');
  assertAllowed(await decideShadowAct(db, p.tenantId, p, null, { act: 'catalog.propose', systemOwnerId: s.owner_id }));
  await assertNoIdentifiers(db, p.tenantId, { allowedUses: b.allowedUses, cautions: b.cautions, howToAccess: b.howToAccess });
  await db.execute(sql`insert into shadow_ai_catalog_entries (tenant_id, system_id, allowed_uses, allowed_data, cautions, how_to_access, recommended_for, status, proposed_by, proposed_on)
    values (${p.tenantId}, ${systemId}, ${b.allowedUses}, ${textArray(b.allowedData)}, ${b.cautions}, ${b.howToAccess}, ${JSON.stringify(b.recommendedFor ?? [])}::jsonb, 'proposed', ${p.userId}, ${today()})
    on conflict (tenant_id, system_id) do update set allowed_uses = excluded.allowed_uses, allowed_data = excluded.allowed_data, cautions = excluded.cautions, how_to_access = excluded.how_to_access,
      recommended_for = excluded.recommended_for, status = 'proposed', proposed_by = excluded.proposed_by, proposed_on = excluded.proposed_on, approved_by = null, approved_on = null`);
  await recordEvent(db, p, p.tenantId, { action: 'shadow_ai.catalog_proposed', entityType: 'ai_system', entityId: systemId, systemId, summary: `Proposta la scheda del catalogo per «${s.name}»: la approva Compliance` });
  return { systemId, status: 'proposed' };
}
export async function approveCatalogEntry(db: Executor, p: Principal, systemId: string, b: { rationale?: string | null }) {
  const e = (await rows<{ status: string; proposed_by: string }>(db, sql`select status, proposed_by from shadow_ai_catalog_entries where tenant_id = ${p.tenantId} and system_id = ${systemId} for update`))[0];
  if (!e) throw notFound('Scheda del catalogo');
  assertAllowed(await decideShadowAct(db, p.tenantId, p, null, { act: 'catalog.approve', proposedBy: e.proposed_by }));
  if (e.status === 'approved') throw conflict('ALREADY_APPROVED', 'La scheda è già approvata');
  await db.execute(sql`update shadow_ai_catalog_entries set status = 'approved', approved_by = ${p.userId}, approved_on = ${today()} where tenant_id = ${p.tenantId} and system_id = ${systemId}`);
  const name = await systemName(db, p.tenantId, systemId);
  await recordEvent(db, p, p.tenantId, { action: 'shadow_ai.catalog_approved', entityType: 'ai_system', entityId: systemId, systemId, summary: `Approvata la scheda del catalogo per «${name}»`, rationale: b.rationale ?? null });
  return { systemId, status: 'approved' };
}
