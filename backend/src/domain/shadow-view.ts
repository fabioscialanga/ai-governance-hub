/**
 * Usi non autorizzati (contratto shadow-0.1.0, SH.6/SH.7): viste. Mai chi ha segnalato; conteggi sotto la soglia K
 * mostrati come «meno di 5»; solo giorni, mai istanti, per tutto ciò che nasce da una segnalazione.
 */
import { sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { activeModules } from './modules.js';
import { itDate, today } from '../util/dates.js';
import {
  CHANNEL_LABEL,
  DATA_LABEL,
  K,
  KEEPS_TOOL,
  MEASURE_LABEL,
  MONITORING_DAYS,
  NEED_ANSWER_LABEL,
  NEEDS_PROJECT,
  OUTCOME_LABEL,
  PLANE_KEYS,
  PLANE_LABEL,
  PLANE_OUTCOME_LABEL,
  PLANE_OUTCOMES,
  RISK_LABEL,
  ROLE_LABEL,
  STEP_CATEGORY,
  STEP_LABEL,
  TASK_TEXT,
  USERS_LABEL,
  needConditions,
  outcomesFor,
  relevantPlanes,
  resolutionConditions,
  riskConditions,
} from './shadow-rules.js';
import {
  areaResponsibleOf,
  canSeeCase,
  caseTasks,
  contributorsOf,
  isCustodianTask,
  listCases,
  orgUnits,
  publishedCatalog,
  reserveOf,
  tenantMode,
  unitOf,
  type CaseRec,
  type OrgUnit,
  type ShadowTask,
} from './shadow-service.js';

type Row = Record<string, unknown>;
const rows = async <T = Row>(db: Executor, q: ReturnType<typeof sql>) => (await db.execute(q)).rows as T[];
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

type People = Map<string, { name: string; role: string; active: boolean }>;
async function people(db: Executor, tenantId: string): Promise<People> {
  return new Map((await rows<{ id: string; name: string; role: string; active: boolean }>(db, sql`select id, name, role, active from users where tenant_id = ${tenantId}`)).map((u) => [u.id, u]));
}
const nameOf = (pp: People, id: string | null | undefined) => (id ? (pp.get(id)?.name ?? null) : null);
const pair = (pp: People, id: string | null | undefined) => (id && pp.get(id) ? { name: pp.get(id)!.name, roleLabel: ROLE_LABEL[pp.get(id)!.role] ?? '' } : null);

function stepTaskOf(c: CaseRec, open: ShadowTask[]) {
  const cat = STEP_CATEGORY[c.step];
  return cat ? open.filter((t) => t.category === cat) : [];
}
function waitingFor(c: CaseRec, open: ShadowTask[], pp: People) {
  if (c.step === 'closed' || c.step === 'monitoring') return null;
  return pair(pp, stepTaskOf(c, open)[0]?.assigneeId);
}
async function collectionState(db: Executor, tenantId: string) {
  const { collectionClearance } = await import('../mvp3/common/collections.js');
  const cl = await collectionClearance(db, tenantId, 'shadow_ai_technical_detection');
  return { active: cl.cleared, code: (cl.collection as { code?: string } | null)?.code ?? null, status: cl.cleared ? 'active' : cl.collection ? String((cl.collection as { status?: string }).status ?? 'draft') : 'missing', missing: cl.missing as string[] };
}

function rowSentence(c: CaseRec, unitName: string, w: { name: string } | null, collectionActive: boolean) {
  const risk = c.risk.specificRisk ? `rischio ${RISK_LABEL[c.risk.specificRisk]}` : 'rischio da valutare';
  const contained = c.containment.measure && c.step !== 'containment' ? 'contenuto' : null;
  const state =
    c.step === 'closed'
      ? `chiuso${c.resolution ? `: ${lower(OUTCOME_LABEL[c.resolution.outcome])}` : ''}`
      : c.step === 'monitoring'
        ? `in osservazione fino al ${itDate(c.monitoringUntil)}`
        : c.step === 'source_check' && !collectionActive
          ? 'fermo: manca la scheda di rilevazione attiva'
          : w
            ? `in attesa ${c.step === 'need' ? 'dell’analisi del bisogno' : c.step === 'resolution' ? 'della decisione' : `di: ${lower(STEP_LABEL[c.step])}`} di ${w.name}`
            : lower(STEP_LABEL[c.step]);
  return [c.toolName, unitName, risk, contained, state].filter(Boolean).join(' · ');
}
function caseRow(c: CaseRec, units: OrgUnit[], open: ShadowTask[], pp: People, p: Principal, collectionActive: boolean) {
  const unitName = unitOf(units, c.orgUnitId)?.name ?? '';
  const w = waitingFor(c, open, pp);
  const mine = open.filter((t) => t.assigneeId === p.userId);
  const t = mine[0];
  return {
    id: c.id,
    code: c.code,
    toolName: c.toolName,
    orgUnitName: unitName,
    detectedOn: c.detectedOn,
    channelLabel: CHANNEL_LABEL[c.channel],
    specificRisk: c.risk.specificRisk,
    riskLabel: c.risk.specificRisk ? RISK_LABEL[c.risk.specificRisk] : null,
    step: c.step,
    stepLabel: STEP_LABEL[c.step],
    sentence: rowSentence(c, unitName, w, collectionActive),
    waitingFor: w,
    myTurn: mine.length > 0,
    outcomeLabel: c.resolution ? OUTCOME_LABEL[c.resolution.outcome] : null,
    afterThis: c.step === 'closed' ? null : c.step === 'monitoring' ? 'Alla fine dell’osservazione chiude una persona che non ha gestito il caso.' : `Poi: ${lower(STEP_LABEL[nextStepKey(c)] ?? 'chiusura')}.`,
    myTurnHeading: t ? `Tocca a te: ${lower(TASK_TEXT[t.category]?.title ?? 'proseguire')}` : null,
    why: t ? (reserveOf(t) ?? TASK_TEXT[t.category]?.why ?? null) : null,
    actionLabel: t ? (TASK_TEXT[t.category]?.label ?? 'Apri') : null,
    waitingSentence: !t && w ? `Tocca a ${w.name}${w.roleLabel ? ` (${w.roleLabel})` : ''}.` : null,
  };
}
const ORDER = ['source_check', 'risk', 'containment', 'block_decision', 'need', 'resolution', 'regularisation', 'monitoring', 'closure', 'closed'];
function nextStepKey(c: CaseRec) {
  const i = ORDER.indexOf(c.step);
  let n = ORDER[i + 1] ?? 'closed';
  if (n === 'block_decision' && c.containment.blockStatus !== 'proposed') n = 'need';
  if (n === 'regularisation' && !(c.resolution && NEEDS_PROJECT.includes(c.resolution.outcome))) n = 'monitoring';
  return n;
}

async function myTodo(db: Executor, p: Principal, cases: CaseRec[], units: OrgUnit[]) {
  const list = await rows<{ id: string; category: string; subject_type: string; subject_id: string; note: string | null; due_date: string | null; due_at: Date | null; facts: { label: string; value: string; raw?: string }[] }>(
    db,
    sql`select id, category, subject_type, subject_id, note, due_date, due_at, facts from tasks where tenant_id = ${p.tenantId} and module = 'shadow_ai' and status = 'open' and assignee_id = ${p.userId} and subject_type in ('shadow_ai_case', 'shadow_ai_need')`,
  );
  const needs = list.some((t) => t.subject_type === 'shadow_ai_need') ? await rows<{ id: string; org_unit_id: string }>(db, sql`select id, org_unit_id from shadow_ai_need_requests where tenant_id = ${p.tenantId}`) : [];
  return list
    .map((t) => {
      const c = t.subject_type === 'shadow_ai_case' ? (cases.find((x) => x.id === t.subject_id) ?? null) : null;
      const n = t.subject_type === 'shadow_ai_need' ? (needs.find((x) => x.id === t.subject_id) ?? null) : null;
      const text = TASK_TEXT[t.category];
      const reserve = reserveOf({ facts: t.facts ?? [] });
      return {
        kind: t.category,
        heading: c ? `${text.title}: ${c.toolName} · ${unitOf(units, c.orgUnitId)?.name ?? ''}` : n ? `${text.title} di ${unitOf(units, n.org_unit_id)?.name ?? 'un’area'}` : text.title,
        why: reserve ?? text.why,
        sentence: t.note ?? '',
        actionLabel: text.label,
        caseId: c?.id ?? null,
        caseCode: c?.code ?? null,
        needId: n?.id ?? null,
        taskId: t.id,
        dueDate: t.due_date,
        dueAt: iso(t.due_at),
        reserve: !!reserve,
      };
    })
    .sort((a, b) => String(a.dueAt ?? a.dueDate ?? '9999').localeCompare(String(b.dueAt ?? b.dueDate ?? '9999')));
}

async function indicators(db: Executor, tenantId: string, cases: CaseRec[]) {
  const covered = cases.filter((c) => c.step === 'closed' && c.resolution && KEEPS_TOOL.includes(c.resolution.outcome) && c.recurrences === 0).length;
  const since = cases.map((c) => c.detectedOn).sort()[0] ?? null;
  const answered = await rows<{ days: number }>(db, sql`select (answered_on - received_on)::int as days from shadow_ai_need_requests where tenant_id = ${tenantId} and status = 'project_started' order by 1`);
  const requests = Number((await rows<{ n: number }>(db, sql`select count(*)::int as n from shadow_ai_need_requests where tenant_id = ${tenantId}`))[0].n);
  const median = answered.length ? answered[Math.floor((answered.length - 1) / 2)].days : null;
  return {
    covered: {
      numerator: covered,
      denominator: cases.length,
      since,
      note: covered === 0 && cases.length ? `Nessun caso è ancora chiuso dopo l’osservazione: un caso conta solo dopo ${MONITORING_DAYS} giorni senza ricadute.` : 'Conta solo i casi chiusi dopo l’osservazione, senza ricadute.',
    },
    officialRoute: {
      medianDays: median,
      declaredDays: null,
      requests,
      note: requests ? 'Tempo calcolato dalla piattaforma sui bisogni raccontati a cui è seguito un progetto.' : 'Ancora nessuna richiesta di un nuovo strumento.',
    },
  };
}

/** Conteggio con la soglia: 0 si mostra, da 1 a K-1 «meno di K». */
const kCount = (n: number) => ({ count: n >= K || n === 0 ? n : null, band: n > 0 && n < K ? 'lt_k' : null });

export async function overview(db: Executor, p: Principal) {
  const [cases, units, pp] = await Promise.all([listCases(db, p.tenantId), orgUnits(db, p.tenantId), people(db, p.tenantId)]);
  const board = p.role === 'board';
  const openTasks = await rows<{ subject_id: string; category: string; assignee_id: string | null; facts: ShadowTask['facts'] }>(
    db,
    sql`select subject_id, category, assignee_id, facts from tasks where tenant_id = ${p.tenantId} and module = 'shadow_ai' and status = 'open' and subject_type = 'shadow_ai_case'`,
  );
  const tasksOf = (id: string) => openTasks.filter((t) => t.subject_id === id).map((t) => ({ category: t.category, assigneeId: t.assignee_id, facts: t.facts ?? [] }) as ShadowTask);
  const visible: CaseRec[] = [];
  if (!board) for (const c of cases) if ((await canSeeCase(db, p, c, units)) === true) visible.push(c);
  const coll = await collectionState(db, p.tenantId);
  const todo = await myTodo(db, p, cases, units);
  const allOpen = cases.filter((c) => c.step !== 'closed');
  const lastClosed = cases.filter((c) => c.closedOn).sort((a, b) => String(b.closedOn).localeCompare(String(a.closedOn)))[0];
  const first = todo[0];
  const nextStep = first
    ? {
        heading: first.heading,
        sentence: first.sentence,
        why: first.why,
        meanwhile: null,
        dueDate: first.dueDate,
        dueAt: first.dueAt,
        waitingFor: null,
        primaryAction: { kind: first.caseId ? 'open_case' : first.needId ? 'answer_need' : 'open_task', label: first.actionLabel, caseId: first.caseId, step: null, taskId: first.taskId, needId: first.needId },
      }
    : allOpen.length
      ? {
          heading: 'Niente da fare per te',
          sentence: `${allOpen.length === 1 ? 'C’è un uso non autorizzato aperto' : `Ci sono ${allOpen.length} usi non autorizzati aperti`}: se ne occupano le persone indicate in ogni caso.`,
          why: null,
          meanwhile: 'Se vedi usare uno strumento non autorizzato puoi segnalarlo, anche senza il tuo nome; gli strumenti che puoi già usare sono in «Strumenti che puoi usare».',
          dueDate: null,
          dueAt: null,
          waitingFor: null,
          primaryAction: null,
        }
      : {
          heading: 'Nessun uso non autorizzato aperto',
          sentence: lastClosed ? `Ultimo caso chiuso il ${itDate(lastClosed.closedOn)}; nessuna ricaduta.` : 'Non ci sono segnalazioni.',
          why: null,
          meanwhile: 'Se vedi usare uno strumento non autorizzato puoi segnalarlo, anche senza il tuo nome.',
          dueDate: null,
          dueAt: null,
          waitingFor: null,
          primaryAction: null,
        };
  // solo segnalazioni già rilasciate: un conteggio guardato prima e dopo un invio non cambia lo stesso giorno
  const byCh = await rows<{ channel: string; n: number }>(db, sql`select channel, count(*)::int as n from shadow_ai_reports where tenant_id = ${p.tenantId} and kind = 'use' and released group by channel`);
  const tech = cases.filter((c) => c.channel === 'technical_detection').length;
  const reportsByChannel = ['anonymous_form', 'self_report', 'expense_claim', 'technical_detection'].map((ch) => ({
    channel: ch,
    label: CHANNEL_LABEL[ch],
    ...kCount(ch === 'technical_detection' ? tech : Number(byCh.find((x) => x.channel === ch)?.n ?? 0)),
  }));
  const needs =
    p.role === 'caio'
      ? (await rows<{ id: string; org_unit_id: string; need_hint: string; received_on: string; status: string }>(db, sql`select id, org_unit_id, need_hint, received_on, status from shadow_ai_need_requests where tenant_id = ${p.tenantId} order by received_on desc, id`)).map((n) => ({
          id: n.id,
          orgUnitName: unitOf(units, n.org_unit_id)?.name ?? '',
          toolName: null,
          needHint: n.need_hint,
          receivedOn: n.received_on,
          status: n.status === 'open' ? 'open' : 'answered',
          answerLabel: n.status === 'open' ? null : NEED_ANSWER_LABEL[n.status],
        }))
      : [];
  return {
    notice: 'Qui non si registrano nomi di persone.',
    nextStep,
    todo,
    cases: visible.filter((c) => c.step !== 'closed').map((c) => caseRow(c, units, tasksOf(c.id), pp, p, coll.active)),
    closedCases: visible.filter((c) => c.step === 'closed').map((c) => caseRow(c, units, tasksOf(c.id), pp, p, coll.active)),
    needs,
    boardSummary: board
      ? { highRiskOpen: allOpen.filter((c) => c.risk.specificRisk === 'high').map((c) => ({ toolName: c.toolName, orgUnitName: ['one', '2_5', 'dont_know'].includes(c.usersBand) ? null : (unitOf(units, c.orgUnitId)?.name ?? null) })) }
      : null,
    indicators: await indicators(db, p.tenantId, cases),
    reportsByChannel,
    k: K,
    weakAnonymity: (await rows<{ n: number }>(db, sql`select count(*)::int as n from users where tenant_id = ${p.tenantId} and active`))[0].n < K,
    permissions: { canSeeCases: !board, canAnswerNeeds: p.role === 'caio' },
  };
}

function planesView(c: CaseRec, planes: Row[], open: ShadowTask[], pp: People, p: Principal) {
  return PLANE_KEYS.map((key) => {
    const relevant = relevantPlanes(c.risk.dataInvolved).includes(key);
    const value = c.risk.protectionPlanes[key] ?? null;
    const slot = key === 'personalData' ? 'personal_data' : 'ip';
    const pl = planes.find((x) => x.slot === slot && (x.planes as string[]).includes(key));
    const task = pl ? open.find((t) => t.id === pl.task_id) : undefined;
    const sentence = !relevant
      ? 'Non pertinente per i dati indicati.'
      : !value
        ? 'Da valutare con il rischio.'
        : value === 'no'
          ? 'Nessuna esposizione secondo la valutazione del rischio.'
          : pl?.status === 'assessed'
            ? `${PLANE_OUTCOME_LABEL[String(pl.outcome)] ?? pl.outcome} (${nameOf(pp, pl.assessed_by as string)}, ${itDate(pl.assessed_on as string)}).`
            : `${key === 'personalData' ? 'Il DPO' : 'La funzione proprietà industriale'} valuta entro 4 ore${task?.assigneeId ? `: ${nameOf(pp, task.assigneeId)}` : ''}.`;
    return {
      key,
      label: PLANE_LABEL[key],
      relevant,
      value,
      status: pl ? (pl.status === 'open' ? 'pending' : 'assessed') : null,
      assigneeName: task ? nameOf(pp, task.assigneeId) : null,
      dueAt: task ? iso(task.dueAt) : null,
      outcome: (pl?.outcome as string) ?? null,
      outcomeLabel: pl?.outcome ? PLANE_OUTCOME_LABEL[String(pl.outcome)] : null,
      reserveReason: (pl?.reserve_reason as string) ?? null,
      sentence,
      canAssess: !!task && task.assigneeId === p.userId,
      outcomes: PLANE_OUTCOMES[slot].map((o) => ({ value: o, label: PLANE_OUTCOME_LABEL[o] })),
    };
  });
}

function caseNextStep(c: CaseRec, open: ShadowTask[], pp: People, p: Principal, unitName: string, coll: { active: boolean }, isDpo: boolean) {
  const mine = open.filter((t) => t.assigneeId === p.userId);
  const t = mine.find((x) => x.category === STEP_CATEGORY[c.step]) ?? mine[0];
  if (t) {
    const text = TASK_TEXT[t.category];
    const step = t.category === 'shadow_ai_plane_personal_data' || t.category === 'shadow_ai_plane_ip' ? 'planes' : t.category === 'shadow_ai_source' ? 'source_check' : c.step;
    return { heading: `Tocca a te: ${lower(text.title)}`, sentence: t.note ?? '', why: reserveOf(t) ?? text.why, meanwhile: null, dueDate: t.dueDate, dueAt: iso(t.dueAt), waitingFor: null, primaryAction: { kind: 'open_step', label: text.label, caseId: c.id, step, taskId: t.id, needId: null } };
  }
  const none = { why: null, dueAt: null, primaryAction: null };
  if (c.step === 'closed') return { ...none, heading: 'Caso chiuso', sentence: c.resolution ? `Esito: ${lower(OUTCOME_LABEL[c.resolution.outcome])}.` : 'Il caso è chiuso.', meanwhile: 'Niente da fare: se lo strumento torna a essere usato, una nuova segnalazione riapre il lavoro.', dueDate: null, waitingFor: null };
  if (c.step === 'monitoring') return { ...none, heading: `In osservazione fino al ${itDate(c.monitoringUntil)}`, sentence: 'Se nello stesso ufficio lo stesso strumento viene segnalato di nuovo, il caso si riapre da solo.', meanwhile: 'Niente da fare per ora: alla fine dell’osservazione chiude una persona che non ha gestito il caso.', dueDate: c.monitoringUntil, waitingFor: null };
  const w = waitingFor(c, open, pp);
  if (c.step === 'source_check' && !coll.active) {
    return {
      ...none,
      heading: 'Caso fermo: manca la scheda di rilevazione',
      sentence: 'Il caso nasce da una rilevazione tecnica. Finché la scheda «Rilevazioni tecniche di uso non autorizzato» non è attiva (finalità, informativa, verifica sullo Statuto dei lavoratori, firme di HR e DPO) la rilevazione non si può usare e il caso resta fermo.',
      meanwhile: p.role === 'hr' || isDpo ? 'Se la fonte ti tocca, puoi dichiararla non utilizzabile: il caso prosegue solo con misure d’uso.' : 'Niente: la scheda la preparano HR, Compliance o il CAIO e la firmano HR e il DPO.',
      dueDate: null,
      waitingFor: w,
    };
  }
  const doing: Record<string, string> = {
    source_check: 'firmare la verifica della fonte', risk: 'valutare il rischio e le tutele', containment: 'scegliere la misura di contenimento', block_decision: 'decidere sul blocco',
    need: 'descrivere il bisogno', resolution: 'decidere come coprire il bisogno', regularisation: 'avviare il progetto', closure: 'chiudere il caso',
  };
  const meanwhile =
    p.role === 'hr' && c.step === 'need'
      ? `HR è consultata: se conosci il bisogno di ${unitName}, parlane con ${w?.name ?? 'chi lo descrive'}. Da qui non devi fare nulla.`
      : p.role === 'board'
        ? 'Niente: puoi leggere il riepilogo.'
        : 'Niente: il caso avanza quando avrà finito. Se è urgente, scrivi direttamente a chi è indicato.';
  return { ...none, heading: w ? `In attesa di ${w.name}` : `In attesa: ${lower(STEP_LABEL[c.step])}`, sentence: w ? `Tocca a ${w.name}${w.roleLabel ? ` (${w.roleLabel})` : ''} ${doing[c.step] ?? 'proseguire'}.` : 'Nessuna persona è assegnata: lo segnala la piattaforma al CAIO.', meanwhile, dueDate: null, waitingFor: w };
}

export async function caseDetail(db: Executor, p: Principal, c: CaseRec) {
  const units = await orgUnits(db, p.tenantId);
  const pp = await people(db, p.tenantId);
  const open = await caseTasks(db, p.tenantId, c.id);
  const contrib = await contributorsOf(db, p.tenantId, c.id);
  const planes = await rows(db, sql`select * from shadow_ai_planes where tenant_id = ${p.tenantId} and case_id = ${c.id}`);
  const coll = await collectionState(db, p.tenantId);
  const catalog = await publishedCatalog(db, p.tenantId);
  const { hasQualifier } = await import('../mvp3/common/access.js');
  const isDpo = await hasQualifier(db, p.tenantId, p.userId, 'is_dpo');
  const unit = unitOf(units, c.orgUnitId);
  const unitName = unit?.name ?? '';
  const reports = await rows<{ channel: string; received_on: string; need_hint: string | null; users_band: string }>(db, sql`select channel, received_on, need_hint, users_band from shadow_ai_reports where tenant_id = ${p.tenantId} and case_id = ${c.id} and released order by received_on, need_hint nulls last`);
  const hint = reports.find((r) => r.need_hint)?.need_hint ?? null;
  const systems = await rows<{ id: string; name: string }>(db, sql`select id, name from ai_systems where tenant_id = ${p.tenantId} order by name`);
  const sysRef = (id: string | null) => (id ? { systemId: id, name: systems.find((s) => s.id === id)?.name ?? 'Impiego', systemName: systems.find((s) => s.id === id)?.name ?? 'Impiego' } : null);
  const events = await rows<{ occurred_on: string; actor_name: string; action: string; summary: string; rationale: string | null }>(
    db,
    // ordine: giorno (dal più recente); nello stesso giorno le voci nate da segnalazioni per prime, senza ora
    sql`select occurred_on, actor_name, action, summary, rationale from shadow_ai_case_events where tenant_id = ${p.tenantId} and case_id = ${c.id} order by occurred_on desc, at_day_start asc, seq desc`,
  );
  const usersLabel = USERS_LABEL[c.usersBand] ?? 'numero non noto';
  const isAssignee = (cat: string) => open.some((t) => t.category === cat && t.assigneeId === p.userId);
  const stepTask = open.find((t) => t.category === STEP_CATEGORY[c.step] && t.assigneeId === p.userId);
  const custodian = !!stepTask && isCustodianTask(stepTask);
  const order = [
    ...(c.channel === 'technical_detection' ? ['source_check'] : []),
    'risk',
    'containment',
    ...(c.containment.blockStatus || c.step === 'block_decision' ? ['block_decision'] : []),
    'need',
    'resolution',
    ...(c.resolution && NEEDS_PROJECT.includes(c.resolution.outcome) ? ['regularisation'] : []),
    'monitoring',
    'closure',
  ];
  const cur = c.step === 'closed' ? order.length : order.indexOf(c.step);
  const skipped = c.step === 'closed' && !c.monitoringUntil;
  const w = waitingFor(c, open, pp);
  const sourceSlot: 'hr' | 'dpo' | 'custodian' | null =
    c.step === 'source_check' && isAssignee('shadow_ai_source') ? (open.some((t) => t.category === 'shadow_ai_source' && t.assigneeId === p.userId && isCustodianTask(t)) ? 'custodian' : c.sourceHrSignedBy ? 'dpo' : 'hr') : null;
  const planesV = planesView(c, planes, open, pp, p);
  const resolutionReserve = c.resolution?.reserveReason ?? null;
  const sig = (id: string | null, s: { on: string; outcome: string } | null | undefined) => (s ? { name: nameOf(pp, id), on: s.on, outcome: s.outcome } : null);
  return {
    id: c.id,
    code: c.code,
    version: c.version,
    toolName: c.toolName,
    toolUrlDomain: c.toolUrlDomain,
    orgUnit: { id: c.orgUnitId, name: unitName, confirmed: c.orgUnitConfirmed },
    detectedOn: c.detectedOn,
    detectedVia: c.channel,
    channelLabel: CHANNEL_LABEL[c.channel],
    usersLabel,
    step: c.step,
    stepLabel: STEP_LABEL[c.step],
    closed: c.step === 'closed',
    migrated: c.migrated,
    edition: (await tenantMode(db, p.tenantId)).governanceMode === 'light' ? 'light' : 'enterprise',
    summary: {
      what: `${c.toolName} usato in ${unitName} (${usersLabel}) · ${CHANNEL_LABEL[c.channel]} del ${itDate(c.detectedOn)}.`,
      risk: c.risk.specificRisk
        ? `Rischio ${RISK_LABEL[c.risk.specificRisk]}: ${c.risk.dataInvolved.map((d) => DATA_LABEL[d]).join(', ') || 'dati non indicati'}.${c.containment.measure ? ` Misura: ${MEASURE_LABEL[c.containment.measure]}.` : ' Nessuna misura ancora.'}`
        : 'Rischio non ancora valutato.',
      need: c.need.activity ? `Serve a: ${c.need.activity} (${c.need.frequency}). Beneficio atteso: ${c.need.expectedBenefit}.` : hint ? 'C’è un’indicazione di chi ha segnalato (sotto, nelle segnalazioni collegate). Bisogno non ancora descritto dal responsabile.' : 'Bisogno non ancora descritto.',
    },
    steps: order.map((key, i) => ({
      key,
      label: STEP_LABEL[key],
      state: skipped && (key === 'monitoring' || key === 'closure') ? 'skipped' : i < cur ? 'done' : i === cur ? 'current' : 'todo',
      who: i === cur && w ? w.name : null,
      doneOn: null,
    })),
    sourceCheck:
      c.channel === 'technical_detection'
        ? {
            status: c.sourceStatus === 'waiting' ? 'pending' : c.sourceStatus,
            collection: { code: coll.code, status: coll.status, active: coll.active },
            missing: coll.active ? [] : coll.missing,
            signatures: { hr: sig(c.sourceHrSignedBy, c.source.hr), dpo: sig(c.sourceDpoSignedBy, c.source.dpo) },
            aggregatedCounts: c.sourceStatus === 'cleared' ? usersLabel : null,
          }
        : null,
    risk: { ...c.risk, contributors: (contrib.risk ?? []).map((id) => nameOf(pp, id)), relevantPlanes: relevantPlanes(c.risk.dataInvolved), conditions: riskConditions(c.orgUnitConfirmed, c.risk) },
    planes: planesV,
    containment: {
      measure: c.containment.measure,
      measureLabel: c.containment.measure ? MEASURE_LABEL[c.containment.measure] : null,
      note: c.containment.note,
      blockCondition: c.containment.blockCondition,
      blockRationale: c.containment.blockRationale,
      alternative: sysRef(c.containment.alternativeSystemId),
      blockDecision:
        c.containment.blockStatus && c.containment.blockStatus !== 'proposed'
          ? { status: c.containment.blockStatus, decidedByName: nameOf(pp, c.blockDecidedBy), on: c.containment.blockOn, rationale: c.containment.blockDecisionRationale }
          : c.containment.blockStatus === 'proposed'
            ? { status: 'proposed', decidedByName: null, on: null, rationale: null }
            : null,
      contributors: (contrib.containment ?? []).map((id) => nameOf(pp, id)),
      onlyUsageMeasures: c.sourceStatus === 'not_cleared',
    },
    need: { ownerName: nameOf(pp, areaResponsibleOf(c, units)), ...c.need, describedByName: nameOf(pp, c.needDescribedBy), hint, conditions: needConditions(c.need) },
    resolution: c.resolution
      ? { ...c.resolution, outcomeLabel: OUTCOME_LABEL[c.resolution.outcome], decidedByName: nameOf(pp, c.resolutionDecidedBy), alternative: sysRef(c.resolution.alternativeSystemId), reserveReason: resolutionReserve }
      : null,
    regularisation: c.resolution && NEEDS_PROJECT.includes(c.resolution.outcome) ? { system: sysRef(c.regularisationSystemId), wizardHref: '/wizard' } : null,
    monitoring: c.monitoringUntil ? { until: c.monitoringUntil, recurrences: c.recurrences } : null,
    // mai l'autore; solo il giorno
    reports: reports.map((r) => ({ channelLabel: CHANNEL_LABEL[r.channel], receivedOn: r.received_on, needHint: r.need_hint, usersLabel: USERS_LABEL[r.users_band] ?? null })),
    outcomes: outcomesFor(c.risk, catalog.length),
    resolutionConditions: resolutionConditions({ need: c.need, risk: c.risk, openPlanes: planes.filter((x) => x.status === 'open').map((x) => String(x.slot)), publishedAlternatives: catalog.map((x) => x.systemId), today: today() }, null),
    options: {
      orgUnits: units.filter((u) => u.active).map((u) => ({ id: u.id, name: u.name })),
      catalog,
      // impieghi dell'organizzazione a cui collegare il progetto nato dal Wizard (passo 6)
      systems: systems.map((s) => ({ id: s.id, name: s.name })),
    },
    history: events.map((e) => ({ occurredOn: e.occurred_on, actorName: e.actor_name, action: e.action, summary: e.summary, rationale: e.rationale })),
    nextStep: caseNextStep(c, open, pp, p, unitName, coll, isDpo),
    permissions: {
      canAssessRisk: c.step === 'risk' && isAssignee('shadow_ai_risk') && !custodian,
      canContain: c.step === 'containment' && isAssignee('shadow_ai_containment') && !custodian,
      canDecideBlock: c.step === 'block_decision' && isAssignee('shadow_ai_block'),
      blockCustodian: c.step === 'block_decision' && custodian,
      canAssessPlane: planesV.filter((x) => x.canAssess).map((x) => x.key),
      canSignSource: sourceSlot,
      canDescribeNeed: c.step === 'need' && isAssignee('shadow_ai_need') && !custodian,
      canDecide: c.step === 'resolution' && isAssignee('shadow_ai_resolution'),
      decisionCustodian: c.step === 'resolution' && custodian,
      canLinkSystem: c.step === 'regularisation' && isAssignee('shadow_ai_regularisation'),
      canClose: c.step === 'closure' && isAssignee('shadow_ai_closure'),
    },
  };
}

/** Blocco `shadowAi` di GET /dashboard (SH.7): null a presidio spento. */
export async function dashboardBlock(db: Executor, p: Principal) {
  if (!(await activeModules(db, p.tenantId)).has('shadow_ai')) return null;
  const o = await overview(db, p);
  const cases = await listCases(db, p.tenantId);
  const open = cases.filter((c) => c.step !== 'closed');
  return {
    openCases: open.length,
    highRiskOpen: open.filter((c) => c.risk.specificRisk === 'high').length,
    myTurn: o.todo.length > 0,
    heading: o.nextStep.heading,
    sentence: o.nextStep.sentence,
    why: o.nextStep.why,
    actionLabel: o.nextStep.primaryAction?.label ?? null,
    caseId: o.nextStep.primaryAction?.caseId ?? null,
    taskId: o.nextStep.primaryAction?.taskId ?? null,
    covered: { numerator: o.indicators.covered.numerator, denominator: o.indicators.covered.denominator },
  };
}

/** Strumenti che puoi usare (catalogo degli impieghi in esercizio con scheda approvata). */
export async function authorisedTools(db: Executor, p: Principal) {
  const list = await rows<{ system_id: string; name: string; allowed_uses: string; allowed_data: string[]; cautions: string; how_to_access: string; recommended_for: { orgUnitName: string; insteadOf: string }[] }>(
    db,
    sql`select e.system_id, s.name, e.allowed_uses, e.allowed_data, e.cautions, e.how_to_access, e.recommended_for from shadow_ai_catalog_entries e join ai_systems s on s.id = e.system_id and s.tenant_id = e.tenant_id
        where e.tenant_id = ${p.tenantId} and e.status = 'approved' and s.lifecycle_status = 'active' order by s.name`,
  );
  const ind = await indicators(db, p.tenantId, []);
  const wizard = (await activeModules(db, p.tenantId)).has('wizard');
  return {
    items: list.map((x) => ({
      systemId: x.system_id,
      name: x.name,
      allowedUses: x.allowed_uses,
      allowedData: (x.allowed_data ?? []).map((k) => ({ key: k, label: DATA_LABEL[k] ?? k })),
      cautions: x.cautions,
      howToAccess: x.how_to_access,
      recommendedFor: x.recommended_for ?? [],
    })),
    officialRoute: { medianDays: ind.officialRoute.medianDays, declaredDays: ind.officialRoute.declaredDays, requests: ind.officialRoute.requests },
    canStartProject: wizard && ['caio', 'compliance', 'system_owner'].includes(p.role),
  };
}
