/**
 * Relazione al vertice (presidio `board_reporting`, contratto `docs/contratto-api-report.md`, migrazione 0041).
 *
 * - La bozza si GENERA dai registri esistenti con le funzioni dei rispettivi presidi (indicatore, incidenti, azioni,
 *   fornitori, sorveglianza, verifiche): nessun numero si ricopia a mano, ognuno dichiara fonte e data.
 * - Chi può fare che cosa lo decide il punto unico (`policy.decideBoardReportAct`, `pickBoardReviewer`,
 *   `pickBoardApprover`); il database ripete le regole essenziali (CHECK e funzioni di controllo della 0041).
 * - Ogni cambio di stato scrive nel registro (`recordEvent`); la storia della relazione si legge da lì.
 * - Il vertice vede la relazione solo dopo l'invio (prima: 404); le decisioni diventano azioni del registro unico
 *   (`createAction`, origine `board_resolution`) con le regole delle azioni.
 */
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Executor, Tx } from '../db/client.js';
import { aiSystems, auditEvents, tasks, users } from '../db/schema.js';
import { actions, incidents, notificationObligations } from '../db/schema-mvp2.js';
import { vendorContracts, vendors } from '../db/schema-vendors.js';
import { auditPlans } from '../db/schema-assurance.js';
import {
  boardDecisionOutcomes,
  boardDecisionRequests,
  boardReports,
  boardReportVersions,
  type BoardAlternative,
  type BoardItem,
  type BoardLink,
  type BoardNature,
  type BoardNote,
  type BoardRecommendation,
  type BoardSection,
} from '../db/schema-board.js';
import type { Principal } from '../auth/types.js';
import { AppError, conflict, notFound, validationError } from '../errors.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { activeModules } from './modules.js';
import { assertAllowed, assignField, decideBoardReportAct, pickBoardApprover, pickBoardReviewer, type BoardReportLite } from './policy.js';
import { computeGovernance } from './governance.js';
import { actionsDashboard, incidentsDashboard } from '../incidents/metrics.js';
import { REGIME_LABELS } from '../incidents/obligations.js';
import { ACTION_STATUS_LABELS, createAction } from '../actions/service.js';
import { shortNameOf } from './short-name.js';
import { addDays, today } from '../util/dates.js';
import { now, romeDay } from '../util/clock.js';
import { registerTaskVisibility } from '../workflow/task-visibility.js';
import {
  BOARD_DEFERRAL_LIMIT,
  BOARD_MODULE,
  BOARD_NATURE_LABELS,
  BOARD_PLANNED_MEETINGS,
  BOARD_PREP_LEAD_DAYS,
  BOARD_PREPARER_ROLES,
  BOARD_READERS,
  BOARD_REQUEST_STATUS_LABELS,
  BOARD_REVIEW_LEAD_DAYS,
  BOARD_RULES_VERSION,
  BOARD_STATUS_LABELS,
} from './board-report-texts.js';

export type BoardReportRow = typeof boardReports.$inferSelect;
export type BoardRequestRow = typeof boardDecisionRequests.$inferSelect;
type OutcomeRow = typeof boardDecisionOutcomes.$inferSelect;

/* ------------------------------------------------------------------ parole e date */

const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
/** «22 dicembre» o «22 dicembre 2026». */
export function boardDay(d: string | Date | null | undefined, withYear = false): string {
  if (!d) return '—';
  const s = typeof d === 'string' ? d.slice(0, 10) : romeDay(d);
  const [y, m, g] = s.split('-').map(Number);
  return `${g} ${MONTHS[m - 1]}${withYear ? ` ${y}` : ''}`;
}
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const SECTION_INACTIVE = 'Presidio non attivo: nessun dato gestito in piattaforma.';
export const BOARD_SECTION_KEYS = ['previous_actions', 'portfolio', 'score', 'decisions', 'incidents', 'vendors', 'oversight', 'assurance', 'obligations', 'benefits'] as const;
export const boardReportTitle = (r: { meetingDate: string; plannedMeeting: boolean }) => `Relazione al vertice · seduta ${r.plannedMeeting ? '' : 'straordinaria '}del ${boardDay(r.meetingDate, true)}`;

/* ------------------------------------------------------------------ accesso */

/** Presidio acceso e ruolo che legge le relazioni (403 con i ruoli ammessi). */
export async function boardGuard(db: Executor, p: Principal): Promise<void> {
  if (!(await activeModules(db, p.tenantId)).has(BOARD_MODULE)) {
    throw conflict('MODULE_INACTIVE', 'Il presidio «Relazione al vertice» non è attivo', { module: BOARD_MODULE });
  }
  if (!(BOARD_READERS as readonly string[]).includes(p.role)) {
    throw new AppError(403, 'FORBIDDEN', 'Le relazioni al vertice le leggono il CAIO, Compliance, l’auditor e il vertice', { readers: [...BOARD_READERS] });
  }
}
/** Il vertice vede solo le relazioni inviate o approvate; gli altri lettori tutte. */
export const boardCanSee = (p: Pick<Principal, 'role'>, r: Pick<BoardReportRow, 'status'>) =>
  (BOARD_READERS as readonly string[]).includes(p.role) && (p.role !== 'board' || r.status === 'issued' || r.status === 'approved');

export async function boardLoadReport(db: Executor, p: Principal, id: string, lock = false): Promise<BoardReportRow> {
  const q = db.select().from(boardReports).where(and(eq(boardReports.tenantId, p.tenantId), eq(boardReports.id, id)));
  const [r] = lock ? await q.for('update') : await q;
  if (!r || !boardCanSee(p, r)) throw notFound('Relazione');
  return r;
}
async function boardLoadRequest(db: Executor, p: Principal, id: string): Promise<{ q: BoardRequestRow; r: BoardReportRow }> {
  const [q0] = await db.select().from(boardDecisionRequests).where(and(eq(boardDecisionRequests.tenantId, p.tenantId), eq(boardDecisionRequests.id, id)));
  if (!q0) throw notFound('Richiesta');
  // ordine dei blocchi: prima la relazione, poi la richiesta (come in ogni scrittura della relazione)
  const r = await boardLoadReport(db, p, q0.reportId, true).catch(() => {
    throw notFound('Richiesta');
  });
  const [q] = await db.select().from(boardDecisionRequests).where(and(eq(boardDecisionRequests.tenantId, p.tenantId), eq(boardDecisionRequests.id, id))).for('update');
  if (!q) throw notFound('Richiesta');
  return { q, r };
}

const lite = (r: BoardReportRow): BoardReportLite => ({ id: r.id, status: r.status, preparedBy: r.preparedBy, reviewerId: r.reviewerId, approverId: r.approverId });
async function namesOf(db: Executor, tenantId: string): Promise<Map<string, { name: string; role: string; active: boolean }>> {
  const rows = await db.select({ id: users.id, name: users.name, role: users.role, active: users.active }).from(users).where(eq(users.tenantId, tenantId));
  return new Map(rows.map((u) => [u.id, { name: u.name, role: u.role, active: u.active }]));
}
async function boardAct(db: Executor, p: Principal, r: BoardReportRow, act: 'edit' | 'review' | 'decide' | 'approve') {
  const names = await namesOf(db, p.tenantId);
  const n = (id: string | null) => (id ? names.get(id)?.name ?? null : null);
  assertAllowed(await decideBoardReportAct(db, p.tenantId, { userId: p.userId, role: p.role }, lite(r), { act }, { preparedByName: n(r.preparedBy), reviewerName: n(r.reviewerId), approverName: n(r.approverId) }));
}

/* ------------------------------------------------------------------ composizione delle sezioni */

const item = (key: string, text: string, source: string, asOf: string, x: Partial<BoardItem> = {}): BoardItem => ({ key, text, source, asOf, nature: 'fact', natureLabel: BOARD_NATURE_LABELS.fact, ...x });

/**
 * Fotografia dei registri al momento della chiusura dei dati, con le regole correnti (`report-rules-1.0.0`). Ogni
 * numero viene dalla funzione del presidio che lo calcola già per la sua pagina; a presidio spento la sezione dice
 * «non attivo», mai zero.
 */
export async function boardBuildSections(db: Executor, preparer: Principal, period: { from: string; to: string }, cutoff: Date): Promise<BoardSection[]> {
  const t = preparer.tenantId;
  const asOf = romeDay(cutoff);
  const day = today();
  const mods = await activeModules(db, t);
  const on = (m: string) => mods.has(m);
  const section = (n: number, key: string, title: string, module: string | null, items: BoardItem[], empty: string | null = null): BoardSection => ({
    key,
    n,
    title,
    module,
    moduleActive: module ? on(module) : null,
    inactiveText: module && !on(module) ? SECTION_INACTIVE : null,
    items: module && !on(module) ? [] : items,
    empty: items.length ? null : empty,
  });
  const inPeriod = (d: Date | null | undefined) => !!d && romeDay(d) >= period.from && romeDay(d) <= period.to;
  const names = await namesOf(db, t);
  const nm = (id: string | null) => (id ? names.get(id)?.name ?? '—' : '—');

  /* 1. Che fine hanno fatto le decisioni precedenti (registro delle azioni, origine «decisione del vertice») */
  const prevActs = (await db.select().from(actions).where(and(eq(actions.tenantId, t), eq(actions.originType, 'board_resolution')))).filter((a) => a.status !== 'withdrawn');
  prevActs.sort((a, b) => a.originalDueDate.localeCompare(b.originalDueDate) || a.code.localeCompare(b.code));
  const verified = prevActs.filter((a) => a.status === 'closed' && a.verifiedAt).length;
  const prev: BoardItem[] = prevActs.length
    ? [
        item('prev_total', `Azioni decise dal vertice chiuse con verifica: ${verified} su ${prevActs.length}.`, 'Registro delle azioni', asOf, { numerator: verified, denominator: prevActs.length, headline: true }),
        ...prevActs.map((a) => {
          const late = ['open', 'under_review'].includes(a.status) && a.dueDate < day;
          return item(
            `prev_${a.id}`,
            `«${a.title}»: ${lowerFirst(ACTION_STATUS_LABELS[a.status] ?? a.status)}${a.verifiedAt ? ` il ${boardDay(a.verifiedAt, true)}` : ''}. Responsabile ${nm(a.ownerId)}, verifica ${nm(a.verifierId)}; scadenza originale ${boardDay(a.originalDueDate, true)}${a.postponements ? `, ${plural(a.postponements, 'rinvio', 'rinvii')} (ora ${boardDay(a.dueDate, true)})` : ''}${late ? ', in ritardo' : ''}.`,
            'Registro delle azioni',
            asOf,
            { href: `/azioni/${a.id}` },
          );
        }),
      ]
    : [];

  /* 2. Impieghi dell'AI e livelli di rischio (registro degli impieghi) */
  const systems = (await db.select({ id: aiSystems.id, name: aiSystems.name, shortName: aiSystems.shortName, lifecycleStatus: aiSystems.lifecycleStatus, riskLevel: aiSystems.riskLevel, aiActCategory: aiSystems.aiActCategory }).from(aiSystems).where(eq(aiSystems.tenantId, t))).filter(
    (s) => s.lifecycleStatus !== 'retired',
  );
  const inUse = systems.filter((s) => s.lifecycleStatus === 'active' || s.lifecycleStatus === 'pilot');
  const byRisk = (lv: string | null) => systems.filter((s) => (s.riskLevel ?? null) === lv).length;
  const highAct = systems.filter((s) => s.aiActCategory === 'high_risk');
  const portfolio: BoardItem[] = [
    item('systems_in_use', `Impieghi in esercizio o in sperimentazione: ${inUse.length} su ${systems.length} censiti.`, 'Registro degli impieghi', asOf, { numerator: inUse.length, denominator: systems.length, headline: true }),
    item('risk_levels', `Rischio organizzativo: alto ${byRisk('high')}, medio ${byRisk('medium')}, basso ${byRisk('low')}${byRisk(null) ? `, da valutare ${byRisk(null)}` : ''} (su ${systems.length}).`, 'Registro degli impieghi', asOf, { numerator: byRisk('high'), denominator: systems.length }),
    item(
      'high_risk_ai_act',
      `Ad alto rischio per l’AI Act: ${highAct.length} su ${systems.length}${highAct.length ? ` (${highAct.map((s) => `«${s.shortName ?? shortNameOf(s.name)}»`).join(', ')})` : ''}.`,
      'Registro degli impieghi · classificazione',
      asOf,
      { numerator: highAct.length, denominator: systems.length },
    ),
  ];

  /* 3. Stato della governance e tendenza (indicatore) */
  const g = await computeGovernance(db, t, mods);
  const rulesChanged = !!g.previousRulesVersion && g.previousRulesVersion !== g.rulesVersion;
  const trend =
    g.previousScore !== null
      ? `${g.score - g.previousScore >= 0 ? '+' : ''}${g.score - g.previousScore} rispetto a ${g.previousPeriod ?? 'il periodo precedente'}`
      : rulesChanged
        ? `tendenza non confrontabile: le regole di calcolo sono cambiate (${g.previousRulesVersion} → ${g.rulesVersion}) e la serie riparte da qui`
        : 'primo calcolo: non c’è ancora un valore precedente';
  const score: BoardItem[] = [
    item('score', `Indicatore di governance: ${g.score} su 100; ${trend}.`, `Indicatore di governance (regole ${g.rulesVersion})`, g.referenceDate, { value: g.score, unit: 'su 100', headline: true }),
    ...g.components
      .filter((c) => c.status !== 'not_applicable')
      .map((c) =>
        item(
          `score_${c.key}`,
          `${c.label.charAt(0).toUpperCase()}${c.label.slice(1)}: ${c.numerator} su ${c.denominator}${c.status === 'informational' ? ' (solo informativo)' : ` (peso ${Math.round(c.weight * 100)}%)`}${'provenance' in c && c.provenance === 'self_declared' ? ' · dati dichiarati, non ancora verificati in modo indipendente' : ''}.`,
          `Indicatore di governance (regole ${g.rulesVersion})`,
          g.referenceDate,
          { numerator: c.numerator, denominator: c.denominator },
        ),
      ),
  ];

  /* 4. Decisioni di governo: prese e in attesa (attività di decisione della piattaforma) */
  const dec = (await db.select({ status: tasks.status, dueDate: tasks.dueDate, completedAt: tasks.completedAt, module: tasks.module }).from(tasks).where(and(eq(tasks.tenantId, t), eq(tasks.kind, 'decision')))).filter((x) => on(x.module));
  const openDec = dec.filter((x) => x.status === 'open');
  const overdueDec = openDec.filter((x) => x.dueDate && x.dueDate < day).length;
  const taken = dec.filter((x) => x.status === 'done' && inPeriod(x.completedAt)).length;
  const decisions: BoardItem[] = [
    item('decisions_open', `Decisioni in attesa: ${openDec.length}${overdueDec ? `, di cui ${overdueDec} oltre il termine` : ', nessuna oltre il termine'}.`, 'Attività di decisione della piattaforma', asOf, { value: openDec.length, headline: true }),
    item('decisions_taken', `Decisioni prese nel periodo: ${taken}.`, 'Attività di decisione della piattaforma', asOf, { value: taken }),
  ];

  /* 5. Incidenti e azioni correttive · 9. Adempimenti (presidio Incidenti) */
  const incidentsItems: BoardItem[] = [];
  const obligations: BoardItem[] = [];
  if (on('incidents')) {
    const d = await incidentsDashboard(db, t);
    const a = await actionsDashboard(db, t);
    const all = (await db.select({ status: incidents.status, detectedAt: incidents.detectedAt, closedAt: incidents.closedAt }).from(incidents).where(eq(incidents.tenantId, t))).filter((i) => i.status !== 'not_an_incident');
    const sev = (['s1', 's2', 's3', 's4'] as const).filter((s) => d.bySeverity[s] > 0).map((s) => `${s.toUpperCase()} ${d.bySeverity[s]}`);
    incidentsItems.push(
      item(
        'incidents_open',
        `Incidenti aperti: ${d.open}${sev.length ? ` (${sev.join(', ')}${d.bySeverity.unclassified ? `, da classificare ${d.bySeverity.unclassified}` : ''})` : ''}; segnalati nel periodo ${all.filter((i) => inPeriod(i.detectedAt)).length}, chiusi nel periodo ${all.filter((i) => inPeriod(i.closedAt)).length}.`,
        'Registro degli incidenti',
        asOf,
        { value: d.open, headline: true },
      ),
      item('containment_overdue', `Contenimenti oltre il termine: ${d.containmentOverdue}.`, 'Registro degli incidenti', asOf, { value: d.containmentOverdue }),
      item('corrective', `Azioni correttive: ${a.open} aperte${a.overdue ? `, ${a.overdue} in ritardo` : ''}; in attesa di verifica ${a.awaitingVerification}.`, 'Registro delle azioni', asOf, { value: a.open }),
    );
    const obl = await db.select({ status: notificationObligations.status, regime: notificationObligations.regime, submittedAt: notificationObligations.submittedAt, deadlineAt: notificationObligations.deadlineAt }).from(notificationObligations).where(and(eq(notificationObligations.tenantId, t), eq(notificationObligations.subjectType, 'incident')));
    const sent = obl.filter((o) => o.status === 'submitted');
    const excluded = obl.filter((o) => o.status === 'not_required');
    const open = obl.filter((o) => o.status === 'due' || o.status === 'to_assess');
    const regimes = (list: typeof obl) => [...new Set(list.map((o) => REGIME_LABELS[o.regime] ?? o.regime))].join(', ');
    obligations.push(
      item('obligations_sent', `Comunicazioni inviate: ${sent.length}${sent.length ? ` (${regimes(sent)})` : ''}; nel periodo ${sent.filter((o) => inPeriod(o.submittedAt)).length}.`, 'Registro degli incidenti · comunicazioni dovute', asOf, { value: sent.length, headline: true }),
      item('obligations_excluded', `Escluse con motivazione: ${excluded.length}.`, 'Registro degli incidenti · comunicazioni dovute', asOf, { value: excluded.length }),
      item(
        'obligations_open',
        `Ancora aperte: ${open.length}${open.length ? ` (${regimes(open)}${open.some((o) => o.deadlineAt) ? `; la prima entro il ${boardDay(open.map((o) => o.deadlineAt).filter((x): x is Date => !!x).sort((x, y) => x.getTime() - y.getTime())[0], true)}` : ''})` : ''}.`,
        'Registro degli incidenti · comunicazioni dovute',
        asOf,
        { value: open.length },
      ),
    );
  }

  /* 6. Fornitori */
  const vendorsItems: BoardItem[] = [];
  if (on('vendors')) {
    const { vendorsDashboardBlock } = await import('../vendors/view.js');
    const v = await vendorsDashboardBlock(db, t);
    vendorsItems.push(
      item('vendors_total', `Fornitori di AI seguiti: ${v.total}.`, 'Registro dei fornitori', asOf, { value: v.total }),
      item('vendors_assessments', `Valutazioni di adeguatezza ancora da decidere: ${v.assessmentsMissing}.`, 'Registro dei fornitori', asOf, { value: v.assessmentsMissing, headline: true }),
      item('vendors_renewals', `Rinnovi da preparare: ${v.renewalsDue}; inadempimenti da contestare: ${v.breachesToContest}.`, 'Registro dei fornitori', asOf, { value: v.renewalsDue }),
    );
  }

  /* 7. Sorveglianza umana (dati dichiarati) */
  const oversightItems: BoardItem[] = [];
  if (on('oversight')) {
    const { oversightDashboardBlock } = await import('../oversight/view.js');
    const o = await oversightDashboardBlock(db, preparer);
    if (o) {
      oversightItems.push(
        item('oversight_operating', `Impieghi con il controllo umano operante: ${o.operating} su ${o.required} che lo richiedono.`, 'Sorveglianza umana · dati aggregati dichiarati', asOf, { numerator: o.operating, denominator: o.required, headline: true }),
        item('oversight_alarms', `Allarmi aperti sui punti decisionali: ${o.alarms}.`, 'Sorveglianza umana', asOf, { value: o.alarms }),
      );
    }
  }

  /* 8. Verifiche indipendenti e divario del piano */
  const assuranceItems: BoardItem[] = [];
  if (on('assurance')) {
    const { loadWorld } = await import('../assurance/model.js');
    const { dashboardBlock } = await import('../assurance/view.js');
    const a = dashboardBlock(await loadWorld(db, t), preparer);
    if (a) {
      const c = a.coverage as (null | { verified: number; perimeter: number; needed: number; achievableNeeded: number | null; gap: number | null; planStatus: string });
      if (c) {
        assuranceItems.push(
          item(
            'assurance_coverage',
            `Copertura ${a.year}: verificati ${c.verified} su ${c.perimeter} impieghi in esercizio; necessari ${c.needed}${c.gap === null ? ', giornate non ancora indicate: il divario non è ancora calcolabile' : `, possibili con le risorse ${c.achievableNeeded ?? '—'}, scoperti ${c.gap}`}.`,
            `Piano delle verifiche ${a.year}`,
            asOf,
            { numerator: c.verified, denominator: c.perimeter, headline: true },
          ),
          item('assurance_plan', `Piano ${a.year}: ${c.planStatus === 'approved' ? 'approvato' : c.planStatus === 'proposed' ? 'proposto per l’approvazione' : 'in preparazione'}.`, `Piano delle verifiche ${a.year}`, asOf),
        );
      } else assuranceItems.push(item('assurance_noplan', 'Nessun piano delle verifiche ancora generato.', 'Piano delle verifiche', asOf));
      assuranceItems.push(item('assurance_findings', `Rilievi da decidere: ${a.findings.awaitingDecision}, di cui ${a.findings.overdue} oltre il termine; da verificare ${a.findings.toVerify}.`, 'Registro dei rilievi', asOf, { value: a.findings.awaitingDecision }));
    }
  }

  // sezione 10: benefici e costi dal presidio «Iniziative e valore» (0045). Presidio spento → «Non ancora misurato», mai zero
  const { valueBoardSummary } = await import('./initiatives-view.js');
  const v = await valueBoardSummary(db, t);
  const benefitItems: BoardItem[] = v.items.map(({ headline, ...x }) => ({ ...x, ...(headline ? { headline: true } : {}) }));
  const benefits: BoardSection = {
    key: 'benefits',
    n: 10,
    title: 'Benefici e andamento economico',
    module: 'value',
    moduleActive: v.moduleActive,
    inactiveText: v.moduleActive ? null : 'Non ancora misurato: il presidio «Iniziative e valore» non è attivo.',
    items: v.moduleActive ? benefitItems : [],
    empty: v.moduleActive && (v.empty || !benefitItems.length) ? 'Non ancora misurato: nessuna misura dei benefici è ancora arrivata a scadenza.' : null,
  };

  return [
    section(1, 'previous_actions', 'Che fine hanno fatto le decisioni precedenti', null, prev, 'Nessuna azione decisa dal vertice in precedenza.'),
    section(2, 'portfolio', 'Impieghi dell’AI e livelli di rischio', 'registry', portfolio),
    section(3, 'score', 'Stato della governance e tendenza', null, score, 'Indicatore non ancora calcolato.'),
    section(4, 'decisions', 'Decisioni di governo: prese e in attesa', null, decisions),
    section(5, 'incidents', 'Incidenti e azioni correttive', 'incidents', incidentsItems),
    section(6, 'vendors', 'Fornitori', 'vendors', vendorsItems),
    section(7, 'oversight', 'Sorveglianza umana', 'oversight', oversightItems),
    section(8, 'assurance', 'Verifiche indipendenti e divario del piano', 'assurance', assuranceItems),
    section(9, 'obligations', 'Adempimenti verso autorità e persone', 'incidents', obligations),
    benefits,
  ];
}

/* ------------------------------------------------------------------ attività */

async function boardOpenTask(
  db: Executor,
  tenantId: string,
  o: { category: 'board_report' | 'board_report_review' | 'board_meeting'; title: string; assigneeId: string; requestedBy: string; dueDate: string; reportId: string; notify: string },
): Promise<string> {
  const [t] = await db
    .insert(tasks)
    .values({
      tenantId,
      kind: 'action',
      category: o.category,
      module: BOARD_MODULE,
      title: o.title.slice(0, 300),
      contextLabel: 'Relazione al vertice',
      dueDate: o.dueDate,
      escalation: 'default',
      assigneeId: o.assigneeId,
      requestedBy: o.requestedBy,
      subjectType: 'board_report',
      subjectId: o.reportId,
      createdAt: now(),
    })
    .returning({ id: tasks.id });
  await enqueueNotification(db, tenantId, { userIds: [o.assigneeId], event: `board.${o.category}`, title: o.notify, link: { kind: 'task', id: t.id }, dedupeKey: `board:${o.category}:${t.id}` });
  return t.id;
}
async function boardCloseTask(db: Executor, tenantId: string, id: string | null, outcome: string, by: string | null): Promise<void> {
  if (!id) return;
  await db
    .update(tasks)
    .set({ status: 'done', outcome, completedBy: by, completedAt: now() })
    .where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, id), eq(tasks.status, 'open')));
}
const dueBefore = (meeting: string, days: number) => {
  const d = addDays(meeting, -days);
  return d < today() ? today() : d;
};

// le attività della relazione le vede chi legge la relazione (il vertice solo dopo l'invio)
registerTaskVisibility({ subjectType: 'board_report' }, async (db, p, task) => {
  if (!task.subjectId || !(BOARD_READERS as readonly string[]).includes(p.role)) return false;
  const [r] = await db.select({ status: boardReports.status }).from(boardReports).where(and(eq(boardReports.tenantId, p.tenantId), eq(boardReports.id, task.subjectId)));
  return !!r && boardCanSee(p, r);
});

/* ------------------------------------------------------------------ richieste: completezza e vista */

export function boardRequestMissing(q: BoardRequestRow, r: Pick<BoardReportRow, 'meetingDate'>): string[] {
  const miss: string[] = [];
  if (q.question.trim().length < 10) miss.push('la domanda');
  if (q.context.trim().length < 10 || !q.contextNature) miss.push('il contesto con la sua natura');
  if (q.alternatives.length < 2) miss.push('almeno due alternative');
  if (!q.recommendation || !q.alternatives.some((a) => a.key === q.recommendation!.alternativeKey)) miss.push('la raccomandazione');
  if (q.resources.trim().length < 2 || !q.resourcesNature) miss.push('le risorse');
  if (q.consequenceIfNotDecided.trim().length < 10) miss.push('che cosa succede se non si decide');
  if (!q.decideBy || q.decideBy < r.meetingDate) miss.push('il termine (non prima della seduta)');
  return miss;
}

type Names = Map<string, { name: string; role: string; active: boolean }>;
type ActionLite = { id: string; code: string; title: string; ownerId: string; dueDate: string };

function boardRequestView(q: BoardRequestRow, r: BoardReportRow, p: Principal, names: Names, outcome: OutcomeRow | null, acts: Map<string, ActionLite>) {
  const n = (id: string | null) => (id ? names.get(id)?.name ?? null : null);
  const rec = q.recommendation ? q.alternatives.find((a) => a.key === q.recommendation!.alternativeKey) ?? null : null;
  const chosen = outcome?.chosenAlternative ? q.alternatives.find((a) => a.key === outcome.chosenAlternative) ?? null : null;
  const decider = r.status === 'issued' && r.approverId === p.userId && r.preparedBy !== p.userId;
  const canDecide = decider && q.status !== 'decided';
  const deferralsLeft = Math.max(0, BOARD_DEFERRAL_LIMIT - 1 - q.deferrals);
  return {
    id: q.id,
    reportId: q.reportId,
    question: q.question,
    context: q.context,
    contextNature: q.contextNature,
    contextNatureLabel: q.contextNature ? BOARD_NATURE_LABELS[q.contextNature] : null,
    alternatives: q.alternatives,
    recommendation: q.recommendation ? { ...q.recommendation, label: rec?.label ?? null } : null,
    resources: q.resources,
    resourcesNature: q.resourcesNature,
    resourcesNatureLabel: q.resourcesNature ? BOARD_NATURE_LABELS[q.resourcesNature] : null,
    consequenceIfNotDecided: q.consequenceIfNotDecided,
    decideBy: q.decideBy,
    links: q.links,
    source: q.sourceType && q.sourceId ? { type: q.sourceType, id: q.sourceId, label: q.sourceType === 'vendor_renewal' ? 'Rinnovo di un contratto con un fornitore' : 'Piano delle verifiche indipendenti' } : null,
    status: q.status,
    statusLabel: BOARD_REQUEST_STATUS_LABELS[q.status] ?? q.status,
    deferrals: q.deferrals,
    outcome: outcome
      ? {
          outcome: outcome.outcome,
          chosenAlternative: outcome.chosenAlternative,
          chosenLabel: chosen?.label ?? null,
          rationale: outcome.rationale,
          byName: n(outcome.decidedBy),
          at: outcome.decidedAt.toISOString(),
          actions: outcome.actionIds.map((id) => acts.get(id)).filter((a): a is ActionLite => !!a).map((a) => ({ id: a.id, code: a.code, title: a.title, ownerName: n(a.ownerId), dueDate: a.dueDate })),
        }
      : null,
    missing: r.status === 'draft' ? boardRequestMissing(q, r) : [],
    permissions: {
      canEdit: r.status === 'draft' && r.preparedBy === p.userId,
      canDecide,
      canDefer: canDecide && deferralsLeft > 0,
      deferralsLeft,
      deferBlockedReason: canDecide && deferralsLeft === 0 ? 'È già stata rinviata due volte: al terzo rinvio serve un riesame, quindi ora va decisa' : null,
    },
  };
}

/* ------------------------------------------------------------------ vista della relazione */

const WF_STEPS: [string, string][] = [
  ['draft', 'Preparazione'],
  ['in_review', 'Revisione'],
  ['issued', 'Seduta del vertice'],
  ['approved', 'Approvato'],
];
function boardWorkflowOf(r: BoardReportRow) {
  const cur = WF_STEPS.findIndex(([k]) => k === r.status) + 1;
  return { currentStep: cur, steps: WF_STEPS.map(([key, label], i) => ({ n: i + 1, key, label, state: i + 1 < cur || r.status === 'approved' ? 'done' : i + 1 === cur ? 'current' : 'todo' })) };
}

export function boardChecksOf(r: BoardReportRow, qs: BoardRequestRow[]) {
  const incomplete = qs.map((q) => [q, boardRequestMissing(q, r)] as const).filter(([, m]) => m.length);
  const natureOk = Object.values(r.notes ?? {}).every((x) => !!BOARD_NATURE_LABELS[x.nature]) && (r.keyMessages ?? []).every((k) => !!BOARD_NATURE_LABELS[k.nature]);
  return [
    {
      key: 'requests',
      label: 'Almeno una decisione richiesta, completa: domanda, alternative, raccomandazione, risorse, conseguenze del rinvio, termine',
      satisfied: qs.length > 0 && incomplete.length === 0,
      detail: qs.length === 0 ? 'Nessuna decisione richiesta: senza, la relazione è solo un’informativa' : incomplete.length ? incomplete.map(([q, m]) => `«${q.question.slice(0, 60)}»: manca ${m.join(', ')}`).join('; ') : null,
    },
    { key: 'natures', label: 'Ogni commento scritto a mano dice se è un fatto, una stima, una dichiarazione di terzi o un’opinione', satisfied: natureOk, detail: null },
    { key: 'cutoff', label: 'Data di chiusura dei dati fissata', satisfied: !!r.dataCutoffAt, detail: null },
  ];
}

type BoardStep = {
  heading: string;
  sentence: string;
  whatHappensNext: string | null;
  tone: 'action' | 'waiting' | 'done';
  dueDate: string | null;
  primaryAction: { kind: string; label: string; reportId: string | null; requestId: string | null; taskId: string | null; actionId: string | null } | null;
};

function boardNextStepOf(r: BoardReportRow, qs: BoardRequestRow[], p: Principal, names: Names): BoardStep {
  const n = (id: string | null) => (id ? names.get(id)?.name ?? null : null);
  const open = qs.filter((q) => q.status === 'open');
  const act = (kind: string, label: string) => ({ kind, label, reportId: r.id, requestId: null, taskId: null, actionId: null });
  const when = boardDay(r.meetingDate);
  if (r.status === 'draft') {
    if (p.userId === r.preparedBy) {
      const miss = boardChecksOf(r, qs).filter((c) => !c.satisfied);
      return {
        heading: `Relazione del ${when} da completare`,
        sentence: r.returnedNote
          ? `${n(r.returnedBy) ?? 'Il revisore'} te l’ha rimandata con queste osservazioni: «${r.returnedNote}». Correggi e inviala di nuovo.`
          : `La bozza è pronta dai registri. ${miss.length ? `Manca ancora: ${miss.map((c) => (c.key === 'requests' ? c.detail ?? 'una decisione richiesta' : lowerFirst(c.label))).join('; ')}.` : 'Rileggi l’anteprima e inviala per la revisione.'}`,
        whatHappensNext: 'Quando la invii, la rivede un’altra persona (CAIO o Compliance) e poi la manda al vertice.',
        tone: 'action',
        dueDate: addDays(r.meetingDate, -BOARD_PREP_LEAD_DAYS),
        primaryAction: act('open_report', 'Completa la relazione'),
      };
    }
    return { heading: `In preparazione da ${n(r.preparedBy) ?? 'un’altra persona'}`, sentence: `La relazione per la seduta del ${when} non è ancora pronta.`, whatHappensNext: null, tone: 'waiting', dueDate: null, primaryAction: null };
  }
  if (r.status === 'in_review') {
    if (p.userId === r.reviewerId) {
      return {
        heading: 'Tocca a te: rivedere la bozza della relazione al vertice',
        sentence: `${plural(qs.length, 'decisione richiesta', 'decisioni richieste')} da confermare entro il ${boardDay(addDays(r.meetingDate, -BOARD_REVIEW_LEAD_DAYS))}. Se va bene, la invii al vertice; altrimenti la rimandi a ${n(r.preparedBy) ?? 'chi l’ha preparata'} con le osservazioni.`,
        whatHappensNext: 'Inviandola, la versione si fissa con la sua impronta e non cambia più; il vertice registra le decisioni in seduta.',
        tone: 'action',
        dueDate: addDays(r.meetingDate, -BOARD_REVIEW_LEAD_DAYS),
        primaryAction: act('open_review', 'Apri la revisione'),
      };
    }
    return {
      heading: `In revisione da ${n(r.reviewerId) ?? 'un’altra persona'}`,
      sentence: p.userId === r.preparedBy ? 'Chi prepara non rivede la propria relazione: la legge e la manda al vertice un’altra persona.' : `La relazione per la seduta del ${when} è in revisione.`,
      whatHappensNext: null,
      tone: 'waiting',
      dueDate: null,
      primaryAction: null,
    };
  }
  if (r.status === 'issued') {
    if (p.userId === r.approverId && p.userId !== r.preparedBy) {
      if (open.length) {
        return {
          heading: open.length === 1 ? 'Tocca a te: una decisione ti attende' : `Tocca a te: ${plural(open.length, 'decisione', 'decisioni')} ti attendono`,
          sentence: `${open.map((q) => `«${q.question.slice(0, 80)}»`).join(' · ')}. Seduta del ${when}.`,
          whatHappensNext: 'Per ogni richiesta scegli un’alternativa o la rinvii con il motivo; le azioni decise entrano nel registro delle azioni.',
          tone: 'action',
          dueDate: r.meetingDate,
          primaryAction: act('decide', 'Apri la seduta'),
        };
      }
      return {
        heading: 'Tutte le richieste hanno un esito',
        sentence: 'Approva la relazione per chiudere la seduta: la versione resta com’è, con la data.',
        whatHappensNext: 'Dopo l’approvazione la relazione non cambia più; le azioni decise tornano nella relazione successiva.',
        tone: 'action',
        dueDate: addDays(r.meetingDate, 2),
        primaryAction: act('approve', 'Approva la relazione'),
      };
    }
    return { heading: `Al vertice per la seduta del ${when}`, sentence: `${plural(open.length, 'decisione aperta', 'decisioni aperte')}: decide ${n(r.approverId) ?? 'il vertice'}.`, whatHappensNext: null, tone: 'waiting', dueDate: null, primaryAction: null };
  }
  return {
    heading: 'Approvata dal vertice',
    sentence: `Approvata da ${n(r.approvedBy) ?? 'il vertice'} il ${boardDay(r.approvedAt, true)}. La versione ${r.versionNumber} non cambia più.`,
    whatHappensNext: null,
    tone: 'done',
    dueDate: null,
    primaryAction: null,
  };
}

async function boardActionsById(db: Executor, tenantId: string, ids: string[]): Promise<Map<string, ActionLite>> {
  if (!ids.length) return new Map();
  const rows = await db.select({ id: actions.id, code: actions.code, title: actions.title, ownerId: actions.ownerId, dueDate: actions.dueDate }).from(actions).where(and(eq(actions.tenantId, tenantId), inArray(actions.id, ids)));
  return new Map(rows.map((a) => [a.id, a]));
}

/** Persone selezionabili per le azioni decise (responsabile: non vertice né auditor; verifica: CAIO, Compliance, Security). */
async function boardActionCandidates(db: Executor, tenantId: string) {
  const all = await db.select({ id: users.id, name: users.name, role: users.role, active: users.active }).from(users).where(eq(users.tenantId, tenantId)).orderBy(asc(users.name));
  const act = all.filter((u) => u.active);
  return {
    owners: act.filter((u) => !['board', 'auditor'].includes(u.role)).map((u) => ({ id: u.id, name: u.name, role: u.role })),
    verifiers: act.filter((u) => ['caio', 'compliance', 'security'].includes(u.role)).map((u) => ({ id: u.id, name: u.name, role: u.role })),
  };
}

async function boardProposals(db: Executor, r: BoardReportRow, qs: BoardRequestRow[]) {
  const out: { sourceType: string; sourceId: string; label: string; sentence: string }[] = [];
  const taken = new Set(qs.map((q) => `${q.sourceType}:${q.sourceId}`));
  const mods = await activeModules(db, r.tenantId);
  const day = today();
  if (mods.has('vendors')) {
    const rows = await db.select({ c: vendorContracts, vName: vendors.name }).from(vendorContracts).innerJoin(vendors, eq(vendors.id, vendorContracts.vendorId)).where(eq(vendorContracts.tenantId, r.tenantId));
    for (const { c, vName } of rows) {
      if (c.status !== 'active' || taken.has(`vendor_renewal:${c.id}`)) continue;
      if (!(c.renewalWorkflowId || (c.renewalPrepStart <= day && day <= c.renewalReferenceDate))) continue;
      out.push({ sourceType: 'vendor_renewal', sourceId: c.id, label: `Rinnovo ${vName}`, sentence: `Il contratto «${c.title}» scade il ${boardDay(c.endDate, true)}: come impostare il rinnovo.` });
    }
  }
  if (mods.has('assurance')) {
    const [plan] = await db.select().from(auditPlans).where(eq(auditPlans.tenantId, r.tenantId)).orderBy(desc(auditPlans.year)).limit(1);
    if (plan && plan.status !== 'approved' && !taken.has(`audit_plan_gap:${plan.id}`)) out.push({ sourceType: 'audit_plan_gap', sourceId: plan.id, label: `Piano delle verifiche ${plan.year}`, sentence: `Risorse per le verifiche ${plan.year} e decisione sul divario di copertura.` });
  }
  return out;
}

async function boardRequestsOf(db: Executor, tenantId: string, reportId: string): Promise<BoardRequestRow[]> {
  return db.select().from(boardDecisionRequests).where(and(eq(boardDecisionRequests.tenantId, tenantId), eq(boardDecisionRequests.reportId, reportId))).orderBy(asc(boardDecisionRequests.createdAt), asc(boardDecisionRequests.id));
}
async function boardOutcomesOf(db: Executor, tenantId: string, reportId: string): Promise<Map<string, OutcomeRow>> {
  const rows = await db.select().from(boardDecisionOutcomes).where(and(eq(boardDecisionOutcomes.tenantId, tenantId), eq(boardDecisionOutcomes.reportId, reportId))).orderBy(asc(boardDecisionOutcomes.decidedAt));
  return new Map(rows.map((o) => [o.requestId, o])); // l'ultimo esito per richiesta
}

export async function boardReportView(db: Executor, p: Principal, r: BoardReportRow) {
  const names = await namesOf(db, p.tenantId);
  const n = (id: string | null) => (id ? names.get(id)?.name ?? null : null);
  const qs = await boardRequestsOf(db, p.tenantId, r.id);
  const outcomes = await boardOutcomesOf(db, p.tenantId, r.id);
  const acts = await boardActionsById(db, p.tenantId, [...outcomes.values()].flatMap((o) => o.actionIds));
  const author = r.preparedBy === p.userId;
  const decider = r.status === 'issued' && r.approverId === p.userId && !author;
  const [ver] = r.versionNumber ? await db.select().from(boardReportVersions).where(and(eq(boardReportVersions.tenantId, p.tenantId), eq(boardReportVersions.reportId, r.id), eq(boardReportVersions.number, r.versionNumber))) : [];
  const history = await db
    .select({ occurredAt: auditEvents.occurredAt, actorName: auditEvents.actorName, action: auditEvents.action, summary: auditEvents.summary, rationale: auditEvents.rationale })
    .from(auditEvents)
    .where(and(eq(auditEvents.tenantId, p.tenantId), eq(auditEvents.entityType, 'board_report'), eq(auditEvents.entityId, r.id)))
    .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id));
  // chi vedrà la relazione prima dell'invio: revisore e decisore previsti (nomi soltanto: la scelta vera è all'invio)
  const reviewerName = n(r.reviewerId) ?? (r.status === 'draft' ? n((await pickBoardReviewer(db, p.tenantId, { preparedBy: r.preparedBy, preparerRole: names.get(r.preparedBy)?.role ?? '' })).userId) : null);
  const approverName = n(r.approverId) ?? (r.status === 'draft' || r.status === 'in_review' ? n((await pickBoardApprover(db, p.tenantId, { preparedBy: r.preparedBy })).userId) : null);
  return {
    id: r.id,
    title: boardReportTitle(r),
    meetingDate: r.meetingDate,
    plannedMeeting: r.plannedMeeting,
    periodFrom: r.periodFrom,
    periodTo: r.periodTo,
    dataCutoffAt: r.dataCutoffAt.toISOString(),
    generation: r.generation,
    rulesVersion: r.rulesVersion,
    status: r.status,
    statusLabel: BOARD_STATUS_LABELS[r.status] ?? r.status,
    preparedById: r.preparedBy,
    preparedByName: n(r.preparedBy),
    reviewerName,
    approverName,
    sections: r.sections.map((s) => {
      const note = r.notes?.[s.key];
      return { ...s, authorNote: note ? { text: note.text, nature: note.nature, natureLabel: BOARD_NATURE_LABELS[note.nature] ?? null } : null };
    }),
    keyMessages: (r.keyMessages ?? []).map((k) => ({ text: k.text, nature: k.nature, natureLabel: BOARD_NATURE_LABELS[k.nature] ?? null })),
    requests: qs.map((q) => boardRequestView(q, r, p, names, outcomes.get(q.id) ?? null, acts)),
    proposals: r.status === 'draft' && author ? await boardProposals(db, r, qs) : [],
    checks: r.status === 'draft' ? boardChecksOf(r, qs) : [],
    workflow: boardWorkflowOf(r),
    version: ver ? { number: ver.number, issuedAt: ver.issuedAt.toISOString(), issuedByName: n(ver.issuedBy), contentHash: ver.contentHash, dataCutoffAt: ver.dataCutoffAt.toISOString() } : null,
    returned: r.returnedNote && r.status === 'draft' ? { note: r.returnedNote, byName: n(r.returnedBy), at: r.returnedAt?.toISOString() ?? null } : null,
    reviewNote: null as string | null,
    approval: r.approvedAt ? { byName: n(r.approvedBy), at: r.approvedAt.toISOString(), note: r.approvalNote } : null,
    history: history.map((h) => ({ occurredAt: h.occurredAt.toISOString(), actorName: h.actorName, action: h.action, summary: h.summary, rationale: h.rationale })),
    candidates: decider ? await boardActionCandidates(db, p.tenantId) : null,
    nextStep: boardNextStepOf(r, qs, p, names),
    permissions: {
      canEdit: r.status === 'draft' && author,
      canSubmit: r.status === 'draft' && author,
      canReview: r.status === 'in_review' && r.reviewerId === p.userId && !author,
      canDecide: decider,
      canApprove: decider && qs.every((q) => q.status !== 'open'),
      canPrint: true,
    },
  };
}

/* ------------------------------------------------------------------ panoramica, indicatori, cruscotto */

function boardNextPlanned(): string | null {
  return BOARD_PLANNED_MEETINGS.find((d) => d >= today()) ?? null;
}
/** Periodo suggerito per una seduta: dal giorno dopo la seduta prevista precedente alla vigilia della seduta. */
function boardSuggestedPeriod(meeting: string): { from: string; to: string } {
  const prev = [...BOARD_PLANNED_MEETINGS].reverse().find((d) => d < meeting);
  return { from: prev ? addDays(prev, 1) : addDays(meeting, -91), to: addDays(meeting, -1) };
}

async function boardResolutionActions(db: Executor, tenantId: string) {
  return (await db.select().from(actions).where(and(eq(actions.tenantId, tenantId), eq(actions.originType, 'board_resolution')))).filter((a) => a.status !== 'withdrawn');
}

async function boardIndicators(db: Executor, tenantId: string, reports: BoardReportRow[]) {
  const day = today();
  const year = day.slice(0, 4);
  const planned = BOARD_PLANNED_MEETINGS.filter((d) => d.startsWith(year));
  const approved = reports.filter((r) => r.status === 'approved' && planned.includes(r.meetingDate));
  const acts = await boardResolutionActions(db, tenantId);
  const due = acts.filter((a) => a.originalDueDate <= day);
  const onTime = due.filter((a) => a.status === 'closed' && a.verifiedAt && romeDay(a.verifiedAt) <= a.originalDueDate);
  const reqs = (await db.select().from(boardDecisionRequests).where(eq(boardDecisionRequests.tenantId, tenantId))).filter((q) => q.decideBy && q.decideBy <= day);
  const outs = reqs.length ? await db.select().from(boardDecisionOutcomes).where(and(eq(boardDecisionOutcomes.tenantId, tenantId), inArray(boardDecisionOutcomes.requestId, reqs.map((q) => q.id)), eq(boardDecisionOutcomes.outcome, 'decided'))) : [];
  const decidedOnTime = reqs.filter((q) => outs.some((o) => o.requestId === q.id && romeDay(o.decidedAt) <= q.decideBy!)).length;
  return [
    { code: 'I-BRD-1', label: `Sedute previste nel ${year} con decisioni registrate in piattaforma`, numerator: approved.length, denominator: planned.length, note: 'Il denominatore sono le sedute previste dalla cadenza, non quelle convocate; conta una seduta quando la sua relazione è approvata.' },
    { code: 'I-BRD-2', label: 'Azioni decise dal vertice chiuse con verifica entro la scadenza originale', numerator: onTime.length, denominator: due.length, note: `${plural(acts.filter((a) => a.postponements >= 3).length, 'azione', 'azioni')} con tre o più rinvii.` },
    { code: 'I-BRD-3', label: 'Richieste decise entro il termine', numerator: decidedOnTime, denominator: reqs.length, note: null },
  ];
}

export async function boardOverview(db: Executor, p: Principal) {
  const all = await db.select().from(boardReports).where(eq(boardReports.tenantId, p.tenantId)).orderBy(desc(boardReports.meetingDate));
  const visible = all.filter((r) => boardCanSee(p, r));
  const names = await namesOf(db, p.tenantId);
  const n = (id: string | null) => (id ? names.get(id)?.name ?? null : null);
  const reqsByReport = new Map<string, BoardRequestRow[]>();
  if (visible.length) {
    for (const q of await db.select().from(boardDecisionRequests).where(and(eq(boardDecisionRequests.tenantId, p.tenantId), inArray(boardDecisionRequests.reportId, visible.map((r) => r.id)))).orderBy(asc(boardDecisionRequests.createdAt))) {
      reqsByReport.set(q.reportId, [...(reqsByReport.get(q.reportId) ?? []), q]);
    }
  }
  const day = today();
  // «Da fare per te»: le attività della relazione assegnate a chi guarda e le azioni decise di cui è responsabile
  const myTasks = await db.select().from(tasks).where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.module, BOARD_MODULE), eq(tasks.status, 'open'), eq(tasks.assigneeId, p.userId), eq(tasks.subjectType, 'board_report')));
  type Todo = { kind: string; heading: string; sentence: string; actorLine: string; reportId: string | null; dueDate: string | null; overdue: boolean; waiting: boolean; action: NonNullable<BoardStep['primaryAction']> };
  const todo: Todo[] = [];
  for (const t of myTasks) {
    const r = visible.find((x) => x.id === t.subjectId);
    if (!r) continue;
    const ns = boardNextStepOf(r, reqsByReport.get(r.id) ?? [], p, names);
    todo.push({
      kind: t.category,
      heading: ns.heading,
      sentence: ns.sentence,
      actorLine: ns.primaryAction ? 'Tocca a te' : `Aspetta ${n(r.status === 'in_review' ? r.reviewerId : r.status === 'issued' ? r.approverId : r.preparedBy) ?? 'un’altra persona'}`,
      reportId: r.id,
      dueDate: t.dueDate,
      overdue: !!t.dueDate && t.dueDate < day,
      waiting: !ns.primaryAction,
      action: ns.primaryAction ?? { kind: 'open_report', label: 'Apri la relazione', reportId: r.id, requestId: null, taskId: null, actionId: null },
    });
  }
  const resolutionActs = await boardResolutionActions(db, p.tenantId);
  for (const a of resolutionActs.filter((x) => x.ownerId === p.userId && x.status === 'open')) {
    todo.push({
      kind: 'board_action',
      heading: 'Tocca a te: azione decisa dal vertice',
      sentence: `«${a.title}», entro il ${boardDay(a.dueDate, true)}. Il criterio di chiusura è già fissato.`,
      actorLine: 'Tocca a te',
      reportId: null,
      dueDate: a.dueDate,
      overdue: a.dueDate < day,
      waiting: false,
      action: { kind: 'open_action', label: 'Apri l’azione', reportId: null, requestId: null, taskId: null, actionId: a.id },
    });
  }
  todo.sort((a, b) => Number(a.waiting) - Number(b.waiting) || String(a.dueDate ?? '9999').localeCompare(String(b.dueDate ?? '9999')));

  const nm = boardNextPlanned();
  const nmReport = nm ? all.find((r) => r.meetingDate === nm) ?? null : null;
  const openRequests = visible
    .filter((r) => r.status === 'issued')
    .flatMap((r) => (reqsByReport.get(r.id) ?? []).filter((q) => q.status === 'open').map((q) => ({ id: q.id, reportId: r.id, question: q.question, decideBy: q.decideBy })));
  const late = resolutionActs.filter((a) => (a.status === 'open' || a.status === 'under_review') && (a.dueDate < day || a.postponements > 0));
  const canCreate = (BOARD_PREPARER_ROLES as readonly string[]).includes(p.role);
  const first = todo.find((t) => !t.waiting);
  let nextStep: BoardStep;
  if (first) nextStep = { heading: first.heading, sentence: first.sentence, whatHappensNext: null, tone: 'action', dueDate: first.dueDate, primaryAction: first.action };
  else if (canCreate && nm && !nmReport) {
    nextStep = {
      heading: `Relazione per la seduta del ${boardDay(nm)} da preparare`,
      sentence: `La piattaforma compone la bozza dai registri; tu aggiungi i commenti e le decisioni da chiedere. Da inviare per la revisione entro il ${boardDay(addDays(nm, -BOARD_PREP_LEAD_DAYS))}.`,
      whatHappensNext: 'Chi prepara non rivede: la revisione la fa un’altra persona, poi la relazione va al vertice.',
      tone: 'action',
      dueDate: addDays(nm, -BOARD_PREP_LEAD_DAYS),
      primaryAction: { kind: 'create_report', label: 'Prepara la relazione', reportId: null, requestId: null, taskId: null, actionId: null },
    };
  } else if (todo.length) nextStep = { heading: 'Niente da fare per te adesso', sentence: todo[0].sentence, whatHappensNext: null, tone: 'waiting', dueDate: null, primaryAction: null };
  else {
    nextStep = {
      heading: openRequests.length ? 'Decisioni aperte al vertice' : 'Nessuna decisione aperta',
      sentence: openRequests.length ? `${plural(openRequests.length, 'richiesta aspetta', 'richieste aspettano')} la decisione del vertice.` : `Prossima seduta prevista: ${nm ? boardDay(nm, true) : 'da fissare'}.${late.length ? '' : ' Le azioni decise dal vertice sono in regola.'}`,
      whatHappensNext: null,
      tone: 'waiting',
      dueDate: null,
      primaryAction: null,
    };
  }
  const suggested = nm ? boardSuggestedPeriod(nm) : null;
  return {
    asOf: now().toISOString(),
    nextStep,
    todo,
    nextMeeting: nm
      ? {
          date: nm,
          planned: true,
          prepareBy: addDays(nm, -BOARD_PREP_LEAD_DAYS),
          reviewBy: addDays(nm, -BOARD_REVIEW_LEAD_DAYS),
          reportId: nmReport && boardCanSee(p, nmReport) ? nmReport.id : null,
          reportStatusLabel: nmReport ? BOARD_STATUS_LABELS[nmReport.status] : null,
          suggestedPeriodFrom: suggested?.from ?? null,
          suggestedPeriodTo: suggested?.to ?? null,
        }
      : null,
    reports: visible.map((r) => {
      const qs = reqsByReport.get(r.id) ?? [];
      return {
        id: r.id,
        title: boardReportTitle(r),
        meetingDate: r.meetingDate,
        periodFrom: r.periodFrom,
        periodTo: r.periodTo,
        status: r.status,
        statusLabel: BOARD_STATUS_LABELS[r.status] ?? r.status,
        preparedByName: n(r.preparedBy),
        requests: { total: qs.length, open: qs.filter((q) => q.status === 'open').length },
        issuedAt: r.issuedAt?.toISOString() ?? null,
        approvedAt: r.approvedAt?.toISOString() ?? null,
        version: r.versionNumber || null,
        canOpen: boardCanSee(p, r),
      };
    }),
    openRequests,
    lateActions: late.map((a) => ({ id: a.id, code: a.code, title: a.title, ownerName: n(a.ownerId), dueDate: a.dueDate, originalDueDate: a.originalDueDate, postponements: a.postponements, overdue: a.dueDate < day })),
    cadence: { frequency: 'quarterly', frequencyLabel: 'trimestrale', plannedMeetings: BOARD_PLANNED_MEETINGS },
    indicators: await boardIndicators(db, p.tenantId, all),
    permissions: { canCreate },
  };
}

/** Blocco `board` di GET /dashboard: null a presidio spento e per chi non legge le relazioni. */
export async function boardDashboardBlock(db: Executor, p: Principal, modules: Set<string>) {
  if (!modules.has(BOARD_MODULE) || !(BOARD_READERS as readonly string[]).includes(p.role)) return null;
  const o = await boardOverview(db, p);
  return {
    nextMeeting: o.nextMeeting ? { date: o.nextMeeting.date, reportStatusLabel: o.nextMeeting.reportStatusLabel } : null,
    openRequests: o.openRequests.length,
    lateActions: o.lateActions.length,
    myTurn: o.todo.some((t) => !t.waiting),
    heading: o.nextStep.heading,
    sentence: o.nextStep.sentence,
    reportId: o.nextStep.primaryAction?.reportId ?? o.nextMeeting?.reportId ?? null,
  };
}

/* ------------------------------------------------------------------ scritture */

const ctxOf = (db: Tx, p: Principal) => ({ db, tenantId: p.tenantId, actor: p });

function boardCheckPeriod(b: { meetingDate: string; periodFrom: string; periodTo: string }) {
  if (b.meetingDate < today()) throw validationError('Indica la data della seduta (da oggi in poi)', { field: 'meetingDate' });
  if (b.periodFrom > b.periodTo) throw validationError('Indica il periodo: la fine non può venire prima dell’inizio', { field: 'periodTo' });
  if (b.periodTo > b.meetingDate) throw validationError('Il periodo non può finire dopo la seduta', { field: 'periodTo' });
}
async function boardAssertNoOther(db: Executor, tenantId: string, meetingDate: string, exceptId: string | null) {
  const [dup] = await db.select({ id: boardReports.id }).from(boardReports).where(and(eq(boardReports.tenantId, tenantId), eq(boardReports.meetingDate, meetingDate)));
  if (dup && dup.id !== exceptId) throw conflict('REPORT_EXISTS', `C’è già una relazione per la seduta del ${boardDay(meetingDate, true)}`, { reportId: dup.id });
}

export async function boardCreateReport(db: Tx, p: Principal, b: { meetingDate: string; periodFrom: string; periodTo: string; plannedMeeting?: boolean }) {
  await boardGuard(db, p);
  assertAllowed(await decideBoardReportAct(db, p.tenantId, { userId: p.userId, role: p.role }, null, { act: 'prepare' }));
  boardCheckPeriod(b);
  // una relazione per seduta: due richieste in contemporanea si mettono in fila (blocco per organizzazione)
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`board_report:${p.tenantId}`}))`);
  await boardAssertNoOther(db, p.tenantId, b.meetingDate, null);
  const cutoff = now();
  const sections = await boardBuildSections(db, p, { from: b.periodFrom, to: b.periodTo }, cutoff);
  const [r] = await db
    .insert(boardReports)
    .values({
      tenantId: p.tenantId,
      meetingDate: b.meetingDate,
      plannedMeeting: b.plannedMeeting ?? BOARD_PLANNED_MEETINGS.includes(b.meetingDate),
      periodFrom: b.periodFrom,
      periodTo: b.periodTo,
      dataCutoffAt: cutoff,
      rulesVersion: BOARD_RULES_VERSION,
      preparedBy: p.userId,
      sections,
      createdAt: cutoff,
      updatedAt: cutoff,
    })
    .returning();
  // le attività «preparare la relazione» nate prima del presidio (senza relazione) sono superate da questa
  await db
    .update(tasks)
    .set({ status: 'done', outcome: 'superseded_by_report', completedBy: p.userId, completedAt: now() })
    .where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.category, 'board_report'), eq(tasks.status, 'open'), isNull(tasks.subjectId)));
  const taskId = await boardOpenTask(db, p.tenantId, {
    category: 'board_report',
    title: `Preparare la relazione al vertice per la seduta del ${boardDay(b.meetingDate, true)}`,
    assigneeId: p.userId,
    requestedBy: p.userId,
    dueDate: dueBefore(b.meetingDate, BOARD_PREP_LEAD_DAYS),
    reportId: r.id,
    notify: `Relazione al vertice per la seduta del ${boardDay(b.meetingDate, true)}: la bozza è pronta dai registri`,
  });
  const [r2] = await db.update(boardReports).set({ prepareTaskId: taskId }).where(eq(boardReports.id, r.id)).returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'board_report.created',
    entityType: 'board_report',
    entityId: r.id,
    summary: `Bozza della relazione per la seduta del ${boardDay(b.meetingDate, true)} generata dai registri (periodo dal ${boardDay(b.periodFrom, true)} al ${boardDay(b.periodTo, true)})`,
    after: { meetingDate: b.meetingDate, periodFrom: b.periodFrom, periodTo: b.periodTo, generation: 1, rulesVersion: BOARD_RULES_VERSION },
  });
  return r2;
}

export async function boardUpdatePeriod(db: Tx, p: Principal, id: string, b: { meetingDate?: string; periodFrom?: string; periodTo?: string; plannedMeeting?: boolean }) {
  await boardGuard(db, p);
  const r = await boardLoadReport(db, p, id, true);
  await boardAct(db, p, r, 'edit');
  const next = { meetingDate: b.meetingDate ?? r.meetingDate, periodFrom: b.periodFrom ?? r.periodFrom, periodTo: b.periodTo ?? r.periodTo };
  boardCheckPeriod(next);
  if (next.meetingDate !== r.meetingDate) await boardAssertNoOther(db, p.tenantId, next.meetingDate, r.id);
  const cutoff = now();
  const sections = await boardBuildSections(db, p, { from: next.periodFrom, to: next.periodTo }, cutoff);
  const [r2] = await db
    .update(boardReports)
    .set({ ...next, plannedMeeting: b.plannedMeeting ?? (b.meetingDate ? BOARD_PLANNED_MEETINGS.includes(next.meetingDate) : r.plannedMeeting), sections, dataCutoffAt: cutoff, generation: r.generation + 1 })
    .where(eq(boardReports.id, r.id))
    .returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'board_report.period_changed',
    entityType: 'board_report',
    entityId: r.id,
    summary: `Periodo dal ${boardDay(next.periodFrom, true)} al ${boardDay(next.periodTo, true)}, seduta del ${boardDay(next.meetingDate, true)}: dati aggiornati (generazione ${r2.generation})`,
    before: { meetingDate: r.meetingDate, periodFrom: r.periodFrom, periodTo: r.periodTo },
    after: { ...next, generation: r2.generation },
  });
  return r2;
}

export async function boardRegenerate(db: Tx, p: Principal, id: string) {
  await boardGuard(db, p);
  const r = await boardLoadReport(db, p, id, true);
  await boardAct(db, p, r, 'edit');
  const cutoff = now();
  const sections = await boardBuildSections(db, p, { from: r.periodFrom, to: r.periodTo }, cutoff);
  const [r2] = await db.update(boardReports).set({ sections, dataCutoffAt: cutoff, generation: r.generation + 1 }).where(eq(boardReports.id, r.id)).returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'board_report.regenerated',
    entityType: 'board_report',
    entityId: r.id,
    summary: `Dati aggiornati dai registri (generazione ${r2.generation}); la fotografia precedente non si conserva`,
    after: { generation: r2.generation, dataCutoffAt: cutoff.toISOString() },
  });
  return r2;
}

export async function boardSaveNotes(db: Tx, p: Principal, id: string, b: { authorNotes: { sectionKey: string; text: string; nature: BoardNature }[]; keyMessages: BoardNote[] }) {
  await boardGuard(db, p);
  const r = await boardLoadReport(db, p, id, true);
  await boardAct(db, p, r, 'edit');
  const notes: Record<string, BoardNote> = {};
  b.authorNotes.forEach((x, i) => {
    if (!(BOARD_SECTION_KEYS as readonly string[]).includes(x.sectionKey)) throw validationError('Sezione inesistente', { field: `authorNotes[${i}].sectionKey`, sectionKey: x.sectionKey });
    if (notes[x.sectionKey]) throw validationError('Un solo commento per sezione', { field: `authorNotes[${i}].sectionKey`, sectionKey: x.sectionKey });
    notes[x.sectionKey] = { text: x.text, nature: x.nature };
  });
  const [r2] = await db.update(boardReports).set({ notes, keyMessages: b.keyMessages }).where(eq(boardReports.id, r.id)).returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'board_report.notes_saved',
    entityType: 'board_report',
    entityId: r.id,
    summary: `Commenti salvati: ${plural(Object.keys(notes).length, 'sezione commentata', 'sezioni commentate')}, ${plural(b.keyMessages.length, 'messaggio chiave', 'messaggi chiave')}`,
  });
  return r2;
}

export type BoardRequestInput = {
  question?: string;
  context?: string;
  contextNature?: BoardNature;
  alternatives?: { label: string; cost?: string | null; risksAccepted?: string | null; consequences: string }[];
  recommendation?: { alternativeKey: string; rationale: string } | null;
  resources?: string;
  resourcesNature?: BoardNature;
  consequenceIfNotDecided?: string;
  decideBy?: string;
  links?: BoardLink[];
};
const ALT_KEYS = ['A', 'B', 'C', 'D'];
function boardRequestValues(b: BoardRequestInput, r: BoardReportRow, current: BoardRequestRow | null) {
  const out: Partial<BoardRequestRow> = {};
  if (b.question !== undefined) out.question = b.question;
  if (b.context !== undefined) out.context = b.context;
  if (b.contextNature !== undefined) out.contextNature = b.contextNature;
  if (b.alternatives !== undefined) out.alternatives = b.alternatives.map((a, i): BoardAlternative => ({ key: ALT_KEYS[i], label: a.label, cost: a.cost ?? null, risksAccepted: a.risksAccepted ?? null, consequences: a.consequences }));
  const alts = out.alternatives ?? current?.alternatives ?? [];
  if (b.recommendation !== undefined) {
    if (b.recommendation && !alts.some((a) => a.key === b.recommendation!.alternativeKey)) throw validationError('La raccomandazione deve indicare una delle alternative', { field: 'recommendation.alternativeKey' });
    out.recommendation = b.recommendation as BoardRecommendation | null;
  } else if (out.alternatives && current?.recommendation) {
    // le lettere seguono l'ordine: la raccomandazione segue la sua alternativa (stesso testo); se non c'è più si azzera
    const was = current.alternatives.find((a) => a.key === current.recommendation!.alternativeKey);
    const now_ = was ? alts.find((a) => a.label === was.label) : undefined;
    out.recommendation = now_ ? { ...current.recommendation, alternativeKey: now_.key } : null;
  }
  if (b.resources !== undefined) out.resources = b.resources;
  if (b.resourcesNature !== undefined) out.resourcesNature = b.resourcesNature;
  if (b.consequenceIfNotDecided !== undefined) out.consequenceIfNotDecided = b.consequenceIfNotDecided;
  if (b.decideBy !== undefined) {
    if (b.decideBy < r.meetingDate) throw validationError(`Il termine non può venire prima della seduta (${boardDay(r.meetingDate, true)})`, { field: 'decideBy' });
    out.decideBy = b.decideBy;
  }
  if (b.links !== undefined) out.links = b.links;
  return out;
}

export async function boardAddRequest(db: Tx, p: Principal, reportId: string, b: Required<Omit<BoardRequestInput, 'links'>> & { links?: BoardLink[] }) {
  await boardGuard(db, p);
  const r = await boardLoadReport(db, p, reportId, true);
  await boardAct(db, p, r, 'edit');
  const v = boardRequestValues(b, r, null);
  const [q] = await db
    .insert(boardDecisionRequests)
    .values({ tenantId: p.tenantId, reportId: r.id, question: b.question, ...v, createdBy: p.userId, createdAt: now(), updatedAt: now() })
    .returning();
  await recordEvent(db, p, p.tenantId, { action: 'board_request.added', entityType: 'board_report', entityId: r.id, summary: `Decisione richiesta aggiunta: «${q.question}»`, after: { requestId: q.id } });
  return { q, r };
}

export async function boardRequestFromSource(db: Tx, p: Principal, b: { reportId: string; sourceType: 'vendor_renewal' | 'audit_plan_gap'; sourceId: string }) {
  await boardGuard(db, p);
  const r = await boardLoadReport(db, p, b.reportId, true);
  await boardAct(db, p, r, 'edit');
  const mods = await activeModules(db, p.tenantId);
  const [dup] = await db.select({ id: boardDecisionRequests.id }).from(boardDecisionRequests).where(and(eq(boardDecisionRequests.tenantId, p.tenantId), eq(boardDecisionRequests.reportId, r.id), eq(boardDecisionRequests.sourceType, b.sourceType), eq(boardDecisionRequests.sourceId, b.sourceId)));
  if (dup) throw conflict('REQUEST_EXISTS', 'Questa decisione è già tra quelle richieste', { requestId: dup.id });
  let values: Omit<typeof boardDecisionRequests.$inferInsert, 'tenantId' | 'reportId' | 'createdBy'>;
  if (b.sourceType === 'vendor_renewal') {
    if (!mods.has('vendors')) throw conflict('MODULE_INACTIVE', 'Il presidio «Fornitori» non è attivo', { module: 'vendors' });
    const [row] = await db.select({ c: vendorContracts, v: vendors }).from(vendorContracts).innerJoin(vendors, eq(vendors.id, vendorContracts.vendorId)).where(and(eq(vendorContracts.tenantId, p.tenantId), eq(vendorContracts.id, b.sourceId)));
    if (!row) throw notFound('Contratto');
    const { c, v } = row;
    values = {
      question: `Come impostare il rinnovo del contratto con ${v.name} in scadenza il ${boardDay(c.endDate, true)}`.slice(0, 300),
      context: `Il contratto «${c.title}»${c.reference ? ` (${c.reference})` : ''} scade il ${boardDay(c.endDate, true)}; il rinnovo è da preparare.`.slice(0, 2000),
      contextNature: 'fact',
      alternatives: [
        { key: 'A', label: 'Rinnovare chiedendo livelli di servizio sulla qualità e una prova di esportazione dei dati', cost: 'da negoziare', risksAccepted: 'Dipendenza dallo stesso fornitore', consequences: 'Contratto più tutelante; trattativa più lunga' },
        { key: 'B', label: 'Valutare un’alternativa prima di trattare', cost: 'giornate interne da stimare', risksAccepted: 'Tempi stretti sul rinnovo', consequences: 'Più potere negoziale; serve una prova comparativa' },
        { key: 'C', label: 'Rinnovare alle condizioni attuali', cost: 'invariato', risksAccepted: 'Livelli di servizio attuali', consequences: 'Nessun lavoro in più; i problemi aperti restano' },
      ],
      recommendation: { alternativeKey: 'A', rationale: 'Proposta della piattaforma da confermare da chi prepara la relazione.' },
      resources: '',
      resourcesNature: 'estimate',
      consequenceIfNotDecided: 'Il contratto si rinnova o scade senza una posizione decisa dal vertice.',
      decideBy: addDays(c.endDate, -90) > r.meetingDate ? addDays(c.endDate, -90) : r.meetingDate,
      links: [{ label: `Fornitore ${v.name}`.slice(0, 200), href: `/fornitori/${v.id}` }],
      sourceType: 'vendor_renewal',
      sourceId: c.id,
    };
  } else {
    if (!mods.has('assurance')) throw conflict('MODULE_INACTIVE', 'Il presidio «Verifiche indipendenti» non è attivo', { module: 'assurance' });
    const [plan] = await db.select().from(auditPlans).where(and(eq(auditPlans.tenantId, p.tenantId), eq(auditPlans.id, b.sourceId)));
    if (!plan) throw notFound('Piano');
    values = {
      question: `Quante risorse dare alle verifiche indipendenti ${plan.year} e chi assume il rischio del divario di copertura`,
      context: `Il piano ${plan.year} comprende tutti gli impieghi in esercizio; ${plan.internalDays !== null || plan.externalDays !== null ? 'con le giornate indicate non tutti i necessari sono coperti.' : 'le giornate disponibili non sono ancora indicate.'}`,
      contextNature: 'fact',
      alternatives: [
        { key: 'A', label: 'Dare le risorse per coprire tutto il necessario', cost: 'giornate interne ed esterne aggiuntive', risksAccepted: 'Nessuno sul perimetro', consequences: 'Copertura piena del necessario' },
        { key: 'B', label: 'Dare risorse in parte, con condizioni', cost: 'parte delle giornate', risksAccepted: 'Parte del necessario resta scoperta', consequences: 'Divario dichiarato e seguito' },
        { key: 'C', label: 'Restare sulle risorse attuali e assumere il rischio del divario', cost: 'nessuno in più', risksAccepted: 'Impieghi necessari senza verifica nell’anno', consequences: 'Il divario resta, con un responsabile' },
      ],
      recommendation: { alternativeKey: 'A', rationale: 'Proposta della piattaforma da confermare da chi prepara la relazione.' },
      resources: '',
      resourcesNature: 'estimate',
      consequenceIfNotDecided: 'Le verifiche dell’anno non partono e il divario resta senza responsabile.',
      decideBy: r.meetingDate,
      links: [{ label: `Piano delle verifiche ${plan.year}`, href: `/verifiche/piano/${plan.id}` }],
      sourceType: 'audit_plan_gap',
      sourceId: plan.id,
    };
  }
  const [q] = await db.insert(boardDecisionRequests).values({ ...values, tenantId: p.tenantId, reportId: r.id, createdBy: p.userId, createdAt: now(), updatedAt: now() }).returning();
  await recordEvent(db, p, p.tenantId, { action: 'board_request.added', entityType: 'board_report', entityId: r.id, summary: `Decisione richiesta proposta dalla piattaforma: «${q.question}»`, after: { requestId: q.id, sourceType: q.sourceType, sourceId: q.sourceId } });
  return { q, r };
}

export async function boardUpdateRequest(db: Tx, p: Principal, id: string, b: BoardRequestInput) {
  await boardGuard(db, p);
  const { q, r } = await boardLoadRequest(db, p, id);
  await boardAct(db, p, r, 'edit');
  const v = boardRequestValues(b, r, q);
  const [q2] = Object.keys(v).length ? await db.update(boardDecisionRequests).set(v).where(eq(boardDecisionRequests.id, q.id)).returning() : [q];
  await recordEvent(db, p, p.tenantId, { action: 'board_request.updated', entityType: 'board_report', entityId: r.id, summary: `Decisione richiesta modificata: «${q2.question}»`, after: { requestId: q.id, fields: Object.keys(v) } });
  return { q: q2, r };
}

export async function boardDeleteRequest(db: Tx, p: Principal, id: string) {
  await boardGuard(db, p);
  const { q, r } = await boardLoadRequest(db, p, id);
  await boardAct(db, p, r, 'edit');
  await db.delete(boardDecisionRequests).where(eq(boardDecisionRequests.id, q.id));
  await recordEvent(db, p, p.tenantId, { action: 'board_request.withdrawn', entityType: 'board_report', entityId: r.id, summary: `Decisione richiesta tolta: «${q.question}»`, after: { requestId: q.id } });
}

function boardGate(r: BoardReportRow, qs: BoardRequestRow[], message: string) {
  const unmet = boardChecksOf(r, qs).filter((c) => !c.satisfied);
  if (unmet.length) throw conflict('GATE_NOT_SATISFIED', message, { unmet: unmet.map((c) => ({ key: c.key, label: c.label, detail: c.detail })) });
}

export async function boardSubmit(db: Tx, p: Principal, id: string) {
  await boardGuard(db, p);
  const r = await boardLoadReport(db, p, id, true);
  await boardAct(db, p, r, 'edit');
  const qs = await boardRequestsOf(db, p.tenantId, r.id);
  boardGate(r, qs, 'La relazione non è ancora pronta per la revisione');
  const pick = await pickBoardReviewer(db, p.tenantId, { preparedBy: r.preparedBy, preparerRole: p.role });
  if (!pick.userId) throw conflict('NO_REVIEWER', 'Serve un’altra persona (CAIO o Compliance) che riveda la relazione: chi prepara non la rivede', { need: pick.need, why: pick.why });
  await boardCloseTask(db, p.tenantId, r.prepareTaskId, 'submitted', p.userId);
  const reviewTaskId = await boardOpenTask(db, p.tenantId, {
    category: 'board_report_review',
    title: `Rivedere la relazione al vertice per la seduta del ${boardDay(r.meetingDate, true)}`,
    assigneeId: pick.userId,
    requestedBy: p.userId,
    dueDate: dueBefore(r.meetingDate, BOARD_REVIEW_LEAD_DAYS),
    reportId: r.id,
    notify: `Tocca a te: rivedere la relazione al vertice per la seduta del ${boardDay(r.meetingDate, true)}`,
  });
  const [r2] = await db.update(boardReports).set({ status: 'in_review', reviewerId: pick.userId, submittedAt: now(), reviewTaskId }).where(eq(boardReports.id, r.id)).returning();
  const names = await namesOf(db, p.tenantId);
  await recordEvent(db, p, p.tenantId, { action: 'board_report.submitted', entityType: 'board_report', entityId: r.id, summary: `Inviata per la revisione a ${names.get(pick.userId)?.name ?? 'un’altra persona'}`, after: { reviewerId: pick.userId } });
  return r2;
}

/** JSON con le chiavi in ordine: la stessa fotografia dà sempre la stessa impronta. */
function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  return `{${Object.keys(v as object)
    .sort()
    .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
    .join(',')}}`;
}
export function boardSnapshot(r: BoardReportRow, qs: BoardRequestRow[]) {
  return {
    id: r.id,
    meetingDate: r.meetingDate,
    plannedMeeting: r.plannedMeeting,
    periodFrom: r.periodFrom,
    periodTo: r.periodTo,
    dataCutoffAt: r.dataCutoffAt.toISOString(),
    rulesVersion: r.rulesVersion,
    generation: r.generation,
    sections: r.sections,
    notes: r.notes,
    keyMessages: r.keyMessages,
    requests: qs.map((q) => ({ id: q.id, question: q.question, context: q.context, contextNature: q.contextNature, alternatives: q.alternatives, recommendation: q.recommendation, resources: q.resources, resourcesNature: q.resourcesNature, consequenceIfNotDecided: q.consequenceIfNotDecided, decideBy: q.decideBy, links: q.links, sourceType: q.sourceType, sourceId: q.sourceId })),
  };
}
export const boardHash = (snapshot: unknown) => createHash('sha256').update(canonical(snapshot), 'utf8').digest('hex');

export async function boardReview(db: Tx, p: Principal, id: string, b: { decision: 'issue' | 'return'; rationale?: string }) {
  await boardGuard(db, p);
  const r = await boardLoadReport(db, p, id, true);
  if (r.status !== 'in_review') throw conflict('REPORT_STATE_CHANGED', r.status === 'draft' ? 'La relazione non è in revisione: è tornata in preparazione' : 'La relazione non è più in revisione', { status: r.status });
  await boardAct(db, p, r, 'review');
  if (b.decision === 'return') {
    const note = (b.rationale ?? '').trim();
    if (note.length < 10) throw validationError('Scrivi che cosa va corretto (almeno 10 caratteri)', { field: 'rationale' });
    await boardCloseTask(db, p.tenantId, r.reviewTaskId, 'returned', p.userId);
    const prepareTaskId = await boardOpenTask(db, p.tenantId, {
      category: 'board_report',
      title: `Correggere la relazione al vertice per la seduta del ${boardDay(r.meetingDate, true)}`,
      assigneeId: r.preparedBy,
      requestedBy: p.userId,
      dueDate: dueBefore(r.meetingDate, BOARD_REVIEW_LEAD_DAYS),
      reportId: r.id,
      notify: `La relazione al vertice per la seduta del ${boardDay(r.meetingDate, true)} ti è stata rimandata con osservazioni`,
    });
    const [r2] = await db.update(boardReports).set({ status: 'draft', returnedNote: note, returnedBy: p.userId, returnedAt: now(), prepareTaskId }).where(eq(boardReports.id, r.id)).returning();
    await recordEvent(db, p, p.tenantId, { action: 'board_report.returned', entityType: 'board_report', entityId: r.id, summary: 'Rimandata a chi la prepara con osservazioni', rationale: note });
    return r2;
  }
  const qs = await boardRequestsOf(db, p.tenantId, r.id);
  boardGate(r, qs, 'La relazione non è completa');
  const pick = await pickBoardApprover(db, p.tenantId, { preparedBy: r.preparedBy });
  if (!pick.userId) throw conflict('NO_APPROVER', 'Manca chi decide in seduta: il vertice, o un CAIO diverso da chi ha preparato la relazione', { need: pick.need, why: pick.why });
  const number = r.versionNumber + 1;
  const snapshot = boardSnapshot(r, qs);
  const contentHash = boardHash(snapshot);
  const at = now();
  await db.insert(boardReportVersions).values({ tenantId: p.tenantId, reportId: r.id, number, issuedAt: at, issuedBy: p.userId, dataCutoffAt: r.dataCutoffAt, snapshot, contentHash });
  await boardCloseTask(db, p.tenantId, r.reviewTaskId, 'issued', p.userId);
  const meetingTaskId = await boardOpenTask(db, p.tenantId, {
    category: 'board_meeting',
    title: `Registrare le decisioni della seduta del ${boardDay(r.meetingDate, true)} e approvare la relazione`,
    assigneeId: pick.userId,
    requestedBy: p.userId,
    dueDate: r.meetingDate,
    reportId: r.id,
    notify: `Tocca a te: la relazione per la seduta del ${boardDay(r.meetingDate, true)} è pronta, con ${plural(qs.length, 'decisione richiesta', 'decisioni richieste')}`,
  });
  const [r2] = await db.update(boardReports).set({ status: 'issued', issuedAt: at, versionNumber: number, approverId: pick.userId, meetingTaskId, returnedNote: null }).where(eq(boardReports.id, r.id)).returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'board_report.issued',
    entityType: 'board_report',
    entityId: r.id,
    summary: `Inviata al vertice: versione ${number} del ${boardDay(at, true)}, dati al ${boardDay(r.dataCutoffAt, true)}`,
    rationale: b.rationale?.trim() || null,
    after: { version: number, contentHash, approverId: pick.userId },
  });
  return r2;
}

export type BoardOutcomeInput = {
  outcome: 'decided' | 'deferred';
  chosenAlternative?: string;
  rationale: string;
  actions?: { title: string; ownerId: string; verifierId: string; dueDate: string; closureCriterion: string; expectedEvidence?: string }[];
};

/** L'impiego citato nei collegamenti della richiesta (pagina dell'impiego), per l'azione decisa. */
function systemOfLinks(links: BoardLink[]): string | null {
  for (const l of links) {
    const m = /^\/(?:sistemi|impieghi)\/([0-9a-f-]{36})(?:[/?#]|$)/i.exec(l.href);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

export async function boardRecordOutcome(db: Tx, p: Principal, requestId: string, b: BoardOutcomeInput) {
  await boardGuard(db, p);
  const { q, r } = await boardLoadRequest(db, p, requestId);
  if (r.status !== 'issued') throw conflict('REPORT_STATE_CHANGED', r.status === 'approved' ? 'La seduta è chiusa: la relazione è approvata' : 'La relazione non è ancora stata inviata al vertice', { status: r.status });
  await boardAct(db, p, r, 'decide');
  if (q.status === 'decided') throw conflict('REQUEST_DECIDED', 'Questa richiesta è già decisa');
  const at = now();
  if (b.outcome === 'deferred') {
    if (b.chosenAlternative || b.actions?.length) throw validationError('Una richiesta rinviata non ha alternativa scelta né azioni', { field: b.chosenAlternative ? 'chosenAlternative' : 'actions' });
    if (q.deferrals + 1 >= BOARD_DEFERRAL_LIMIT) throw conflict('DEFERRAL_LIMIT_REACHED', 'Terzo rinvio: serve un riesame della richiesta, non un altro rinvio', { deferrals: q.deferrals });
    const [q2] = await db.update(boardDecisionRequests).set({ status: 'deferred', deferrals: q.deferrals + 1 }).where(eq(boardDecisionRequests.id, q.id)).returning();
    await db.insert(boardDecisionOutcomes).values({ tenantId: p.tenantId, requestId: q.id, reportId: r.id, outcome: 'deferred', rationale: b.rationale, decidedBy: p.userId, decidedAt: at });
    await recordEvent(db, p, p.tenantId, { action: 'board_request.deferred', entityType: 'board_report', entityId: r.id, summary: `Rinviata: «${q.question}» (rinvio ${q2.deferrals})`, rationale: b.rationale, after: { requestId: q.id, deferrals: q2.deferrals } });
    return { q: q2, r };
  }
  const alt = q.alternatives.find((a) => a.key === b.chosenAlternative);
  if (!alt) throw validationError('Scegli una delle alternative', { field: 'chosenAlternative' });
  const list = b.actions ?? [];
  const systemId = systemOfLinks(q.links);
  // prima tutti i controlli, poi le scritture: un'azione non valida non lascia le altre a metà (comunque una transazione)
  list.forEach((a, i) => {
    if (a.verifierId === a.ownerId) throw validationError('Chi verifica non può essere chi esegue', { field: `actions[${i}].verifierId`, rule: 'SoD-4' });
    if (a.dueDate < today()) throw validationError('Indica una scadenza da oggi in poi', { field: `actions[${i}].dueDate` });
  });
  const ids: string[] = [];
  for (const [i, a] of list.entries()) {
    try {
      // responsabile: regole del punto unico per i doveri operativi (stesso controllo delle azioni create a mano)
      await assignField(db, p.tenantId, 'routes/board-report.ts#outcomeBody.actions.ownerId', a.ownerId, { systemId });
      const act = await createAction(
        ctxOf(db, p),
        {
          originType: 'board_resolution',
          originId: r.id,
          systemId: systemId ?? undefined,
          kind: 'board',
          title: a.title,
          ownerId: a.ownerId,
          verifierId: a.verifierId,
          dueDate: a.dueDate,
          closureCriterion: a.closureCriterion,
          expectedEvidence: a.expectedEvidence ?? 'Prova che il criterio di chiusura è soddisfatto',
        },
        { boardResolution: true },
      );
      ids.push(act.id);
    } catch (e) {
      if (e instanceof AppError && typeof e.details.field === 'string' && !e.details.field.startsWith('actions[')) {
        throw new AppError(e.status, e.code, e.message, { ...e.details, field: `actions[${i}].${e.details.field}` });
      }
      if (e instanceof AppError && !('field' in e.details)) throw new AppError(e.status, e.code, e.message, { ...e.details, field: `actions[${i}]` });
      throw e;
    }
  }
  const [q2] = await db.update(boardDecisionRequests).set({ status: 'decided' }).where(eq(boardDecisionRequests.id, q.id)).returning();
  await db.insert(boardDecisionOutcomes).values({ tenantId: p.tenantId, requestId: q.id, reportId: r.id, outcome: 'decided', chosenAlternative: alt.key, rationale: b.rationale, decidedBy: p.userId, decidedAt: at, actionIds: ids });
  await recordEvent(db, p, p.tenantId, {
    action: 'board_request.decided',
    entityType: 'board_report',
    entityId: r.id,
    summary: `Decisa: «${q.question}» → alternativa ${alt.key}, «${alt.label}»${ids.length ? `; ${plural(ids.length, 'azione decisa', 'azioni decise')}` : ''}`,
    rationale: b.rationale,
    after: { requestId: q.id, chosenAlternative: alt.key, actionIds: ids },
  });
  return { q: q2, r };
}

export async function boardApprove(db: Tx, p: Principal, id: string, b: { note?: string }) {
  await boardGuard(db, p);
  const r = await boardLoadReport(db, p, id, true);
  if (r.status !== 'issued') throw conflict('REPORT_STATE_CHANGED', r.status === 'approved' ? 'La relazione è già approvata' : 'La relazione non è in attesa di approvazione', { status: r.status });
  await boardAct(db, p, r, 'approve');
  const qs = await boardRequestsOf(db, p.tenantId, r.id);
  const open = qs.filter((q) => q.status === 'open');
  if (open.length) {
    throw conflict('GATE_NOT_SATISFIED', 'Prima ogni richiesta deve avere un esito', { unmet: [{ key: 'all_requests_outcome', label: 'Ogni richiesta è decisa o rinviata con motivo', detail: open.map((q) => `«${q.question.slice(0, 80)}»`).join('; ') }] });
  }
  const at = now();
  await boardCloseTask(db, p.tenantId, r.meetingTaskId, 'approved', p.userId);
  const [r2] = await db.update(boardReports).set({ status: 'approved', approvedAt: at, approvedBy: p.userId, approvalNote: b.note?.trim() || null }).where(eq(boardReports.id, r.id)).returning();
  await recordEvent(db, p, p.tenantId, { action: 'board_report.approved', entityType: 'board_report', entityId: r.id, summary: `Approvata dal vertice: versione ${r.versionNumber}`, rationale: b.note?.trim() || null });
  const to = [r.preparedBy, r.reviewerId].filter((x): x is string => !!x && x !== p.userId);
  if (to.length) await enqueueNotification(db, p.tenantId, { userIds: to, event: 'board.report_approved', title: `La relazione al vertice per la seduta del ${boardDay(r.meetingDate, true)} è stata approvata` });
  return r2;
}

export async function boardRequestResponse(db: Executor, p: Principal, x: { q: BoardRequestRow; r: BoardReportRow }) {
  const [r] = await db.select().from(boardReports).where(and(eq(boardReports.tenantId, p.tenantId), eq(boardReports.id, x.r.id)));
  const [q] = await db.select().from(boardDecisionRequests).where(and(eq(boardDecisionRequests.tenantId, p.tenantId), eq(boardDecisionRequests.id, x.q.id)));
  const names = await namesOf(db, p.tenantId);
  const outcomes = await boardOutcomesOf(db, p.tenantId, r.id);
  const acts = await boardActionsById(db, p.tenantId, [...outcomes.values()].flatMap((o) => o.actionIds));
  return { request: boardRequestView(q, r, p, names, outcomes.get(q.id) ?? null, acts), report: await boardReportView(db, p, r) };
}
