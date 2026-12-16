/**
 * Dati simulati del presidio «Relazione al vertice» (bozza di contratto report-0.1.0, docs/contratto-api-report.md;
 * specifica docs/analisi/09-mvp2/05-report-al-board.md). Il report si genera **dagli stessi archivi** degli altri
 * presidi (registro, attività, incidenti e azioni, fornitori, sorveglianza, verifiche): nessun numero scritto a mano.
 * Scenario dimostrativo (§8 della specifica, adattato alla data della demo):
 * - Seduta precedente del 21/9/2026 (prima del presidio): due azioni deliberate nel registro unico, una chiusa con
 *   verifica, una in corso con un rinvio.
 * - Report per la seduta del 22/12/2026 preparato da Laura Conti e inviato per la revisione: la revisione tocca a
 *   Franco Serra (è l'attività del seed «Rivedere la bozza della relazione al vertice», 18/12). Due decisioni richieste:
 *   Selezione CV e rinnovo Altavela AI. Dopo la revisione va al vertice (Roberto Lombardi), che decide e approva.
 * - Beta: presidio spento, un report con la richiesta «CANARY-BETA-91d2 — rinnovo» (isolamento).
 * Regole riprodotte: chi prepara non rivede e non approva; il vertice vede solo i report emessi; versione emessa
 * immutabile (con impronta SHA-256); presidio spento = «non attivo», mai zero; ogni commento ha la sua natura
 * (fatto, stima, dichiarato da terzi, opinione); senza decisioni richieste complete il report non parte; al terzo
 * rinvio di una richiesta serve un riesame; isolamento per organizzazione.
 */
import { http, HttpResponse } from 'msw';
import { activeModules, db, newId, onReset, SYS, U, userById, USERS, type MockTask } from './data';
import { requestUser } from './auth';
import { boardFacts, boardResolutionActions, createBoardResolutionAction, incDb, auditActionChanged } from './incidents';
import { vendorsDashboard, venDb, VEN, CON } from './vendors';
import { oversightDashboard, PT, withOversightScore } from './oversight';
import { assuranceDashboard, auDb } from './audit';
import { mt, mtp } from './i18n';
import { locale } from '../i18n';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type User = NonNullable<ReturnType<typeof userById>>;

const API = '*/api/v1';
const ALFA = '10000000-0000-4000-8000-000000000001';
const BETA = '10000000-0000-4000-8000-000000000002';
const MODULE = 'board_reporting';
/** Funzione dichiarata dal server nel presidio: senza, il frontend non mostra nulla e non chiama nessuna rotta. */
export const BOARD_FEATURE = 'board_reports';

/** Identificativi fissi della demo (servono ai test). */
export const BRD = {
  q4: 'e1000000-0000-4000-8000-000000000001',
  beta: 'e1000000-0000-4000-8000-000000000091',
  reqCv: 'e2000000-0000-4000-8000-000000000001',
  reqAltavela: 'e2000000-0000-4000-8000-000000000002',
  reqBeta: 'e2000000-0000-4000-8000-000000000091',
  meetingSep: 'e4000000-0000-4000-8000-000000000921',
};
export const BTASK = {
  /** attività del seed «Rivedere la bozza della relazione al vertice» (Franco, 18/12): diventa il passo «Revisione» */
  review: '40000000-0000-4000-8000-000000000006',
  betaPrepare: 'e5000000-0000-4000-8000-000000000091',
};

/* ---------- Utilità ---------- */

const nowIso = () => new Date().toISOString();
const today = () => nowIso().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d.slice(0, 10)}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
function fail(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
  return HttpResponse.json({ error: { code, message, details } }, { status });
}
const unauthorized = () => fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
const notFound = () => fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
const forbidden = (m = mt('Operazione non consentita per il tuo ruolo')) => fail(403, 'FORBIDDEN', m);
const badField = (field: string, message: string, extra: Record<string, unknown> = {}) => fail(400, 'VALIDATION_ERROR', message, { field, ...extra });
const ok = (x: unknown, status = 200) => HttpResponse.json(x as Json, { status });
const isOn = (tid: string) => activeModules(tid).includes(MODULE);
const name = (id: string | null | undefined) => (id ? userById(id)?.name ?? null : null);
const tenantUsers = (tid: string) => USERS.filter((x) => x.tenantId === tid);
const isDay = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const isText = (v: unknown, min = 1, max = 5000) => typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
/** «22 dicembre» quest'anno, «22 dicembre 2026» negli altri anni. */
function fmtDay(d: string | null | undefined, withYear?: boolean) {
  if (!d) return '';
  const instant = d.length > 10;
  const x = instant ? new Date(d) : new Date(`${d.slice(0, 10)}T12:00:00Z`);
  const y = withYear ?? (instant ? String(x.getFullYear()) : d.slice(0, 4)) !== today().slice(0, 4);
  return new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', ...(y ? { year: 'numeric' } : {}), ...(instant ? {} : { timeZone: 'UTC' }) }).format(x);
}
async function body(request: Request): Promise<Json> {
  try {
    const b = await request.json();
    return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
  } catch {
    return null;
  }
}
const extra = (b: Record<string, unknown>, allowed: string[]) => {
  const x = Object.keys(b).filter((k) => !allowed.includes(k));
  return x.length ? badField(x[0], mt('Campo non previsto: {field}', { field: x[0] })) : null;
};
/** Numeri, sezioni e versioni li calcola solo il server (SEC-17): mandati dal client → 400. */
const SERVER_OWNED = ['sections', 'numerator', 'denominator', 'value', 'version', 'status', 'dataCutoffAt', 'contentHash', 'preparedBy', 'outcome', 'deferrals'];
const serverOwned = (b: Record<string, unknown>, except: string[] = []) => {
  const k = Object.keys(b).find((x) => SERVER_OWNED.includes(x) && !except.includes(x));
  return k ? badField(k, mt('Il campo «{field}» lo calcola il server', { field: k }), { serverOwned: true }) : null;
};
async function sha256(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((x) => x.toString(16).padStart(2, '0')).join('');
}

/* ---------- Vocabolario ---------- */

export const NATURE_LABEL: Record<string, string> = { fact: mt('Fatto'), estimate: mt('Stima'), third_party: mt('Dichiarato da terzi'), opinion: mt('Opinione') };
const STATUS_LABEL: Record<string, string> = { draft: mt('In preparazione'), in_review: mt('In revisione'), issued: mt('Inviato al vertice'), approved: mt('Approvato dal vertice') };
const REQUEST_STATUS_LABEL: Record<string, string> = { open: mt('Da decidere'), decided: mt('Decisa'), deferred: mt('Rinviata') };
const WF_STEPS: [string, string][] = [['draft', mt('Preparazione')], ['in_review', mt('Revisione')], ['issued', mt('Seduta del vertice')], ['approved', mt('Approvato')]];
const READERS = ['caio', 'compliance', 'auditor', 'board'];
const PREPARERS = ['caio', 'compliance'];
const MAX_KEY_MESSAGES = 5;
const DEFERRAL_LIMIT = 3;
/** Cadenza approvata (trimestrale): le sedute previste sono il denominatore di I-BRD-1. */
const CADENCE = { frequency: 'quarterly', frequencyLabel: mt('trimestrale'), plannedMeetings: ['2026-03-23', '2026-06-22', '2026-09-21', '2026-12-22', '2027-03-22', '2027-06-21'], prepLeadDays: 10 };
const RULES_VERSION = 'report-rules-1.0.0';

/* ---------- Archivio ---------- */

interface Item { key: string; text: string; numerator?: number | null; denominator?: number | null; value?: number | null; unit?: string | null; nature: string; source: string; asOf: string; headline?: boolean | string | null; href?: string | null }
interface Section { key: string; n: number; title: string; module: string | null; moduleActive: boolean | null; inactiveText: string | null; items: Item[]; empty: string | null }
interface Alternative { key: string; label: string; cost: string | null; risksAccepted: string | null; consequences: string }
interface Req {
  id: string; tenantId: string; reportId: string; question: string; context: string; contextNature: string; alternatives: Alternative[];
  recommendation: { alternativeKey: string; rationale: string } | null; resources: string; resourcesNature: string; consequenceIfNotDecided: string; decideBy: string;
  links: { label: string; href: string }[]; source: { type: string; id: string; label: string } | null; status: 'open' | 'decided' | 'deferred'; deferrals: number;
  outcome: { outcome: string; chosenAlternative: string | null; rationale: string; by: string; at: string; actionIds: string[] } | null; createdAt: string; createdBy: string;
}
interface Ev { occurredAt: string; actorName: string | null; action: string; summary: string; rationale: string | null }
interface Report {
  id: string; tenantId: string; meetingDate: string; plannedMeeting: boolean; periodFrom: string; periodTo: string; dataCutoffAt: string; generation: number;
  sections: Section[]; notes: Record<string, { text: string; nature: string }>; keyMessages: { text: string; nature: string }[];
  preparedBy: string; reviewerId: string | null; approverId: string | null; status: 'draft' | 'in_review' | 'issued' | 'approved';
  returned: { note: string; by: string; at: string } | null; reviewNote: string | null;
  version: { number: number; issuedAt: string; issuedBy: string; contentHash: string; dataCutoffAt: string } | null;
  approvedAt: string | null; approvedBy: string | null; approvalNote: string | null;
  prepareTaskId: string | null; reviewTaskId: string | null; meetingTaskId: string | null; history: Ev[]; createdAt: string;
}

export const brdDb = { reports: new Map<string, Report>(), requests: new Map<string, Req>() };
const hist = (r: Report, actor: string | null, action: string, summary: string, rationale: string | null = null, at = nowIso()) => r.history.push({ occurredAt: at, actorName: name(actor), action, summary, rationale });
const requestsOf = (r: Report) => [...brdDb.requests.values()].filter((q) => q.reportId === r.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
const reportTitle = (r: Pick<Report, 'meetingDate' | 'plannedMeeting'>) => (r.plannedMeeting ? mt('Relazione al vertice · seduta del {date}', { date: fmtDay(r.meetingDate, true) }) : mt('Relazione al vertice · seduta straordinaria del {date}', { date: fmtDay(r.meetingDate, true) }));
const nextPlanned = () => CADENCE.plannedMeetings.find((d) => d >= today()) ?? null;

/* ---------- Generazione delle sezioni dagli archivi degli altri presidi ---------- */

/** Fonte e data: ogni numero le dichiara. */
// R.13: `headline` è un booleano (l'etichetta è il titolo della sezione): l'etichetta scritta qui resta solo come promemoria
const it = (key: string, text: string, source: string, asOf: string, x: Partial<Item> = {}): Item => ({ key, text, source, asOf, nature: 'fact', ...x, ...(x.headline ? { headline: true } : {}) });

function governanceOf(tid: string) {
  const uid = Object.keys(db.dashboards).find((id) => userById(id)?.tenantId === tid);
  return uid ? withOversightScore(db.dashboards[uid].governance, tid) : null;
}

/** Fotografia al momento della chiusura dei dati, con i registri e le regole attuali. */
function buildSections(r: Pick<Report, 'tenantId' | 'periodFrom' | 'periodTo' | 'preparedBy'>, cutoff: string): Section[] {
  const tid = r.tenantId;
  const asOf = cutoff;
  const actor = userById(r.preparedBy) ?? tenantUsers(tid).find((x) => x.role === 'caio')!;
  const mods = activeModules(tid);
  const on = (m: string) => mods.includes(m);
  const section = (n: number, key: string, title: string, module: string | null, items: Item[], empty: string | null = null): Section => ({
    key, n, title, module, moduleActive: module ? on(module) : null,
    inactiveText: module && !on(module) ? mt('Presidio non attivo: nessun dato gestito in piattaforma.') : null,
    items: module && !on(module) ? [] : items, empty: items.length ? null : empty,
  });

  /* 1. Che fine hanno fatto le decisioni precedenti (registro delle azioni) */
  const acts = boardResolutionActions(tid).filter((a) => a.originId !== null);
  const closedVerified = acts.filter((a) => a.verified).length;
  const prev: Item[] = acts.length
    ? [
        it('prev_total', mt('Azioni deliberate chiuse con verifica: {n} su {total}.', { n: closedVerified, total: acts.length }), mt('Registro delle azioni'), asOf, { numerator: closedVerified, denominator: acts.length, headline: mt('Azioni del vertice chiuse con verifica') }),
        ...acts.map((a) =>
          it(`prev_${a.code}`, `${a.code} · ${a.title}: ${lower(a.statusLabel)}${a.verified ? ` ${mt('il {date}', { date: fmtDay(a.verifiedAt) })}` : ''}. ${mt('Responsabile {owner}, verifica {verifier}; scadenza originale {date}', { owner: a.ownerName ?? '—', verifier: a.verifierName ?? '—', date: fmtDay(a.originalDueDate, true) })}${a.postponements ? `, ${mtp('{count} rinvio (ora {date})|{count} rinvii (ora {date})', a.postponements, { date: fmtDay(a.dueDate, true) })}` : ''}${a.overdue ? mt(', in ritardo') : ''}.`, mt('Registro delle azioni'), asOf, { href: `/azioni/${a.id}` }),
        ),
      ]
    : [];

  /* 2. Impieghi dell'AI e livelli di rischio (registro) */
  const systems = db.tenants[tid].systemOrder.map((id) => db.systems.get(id)!.listItem);
  const inUse = systems.filter((s) => ['active', 'pilot'].includes(s.lifecycleStatus));
  const byRisk = (lv: string | null) => systems.filter((s) => (s.riskLevel ?? null) === lv).length;
  const highRiskAct = systems.filter((s) => s.aiActCategory === 'high_risk');
  const portfolio: Item[] = [
    it('systems_in_use', mt('Impieghi in esercizio o in sperimentazione: {n} su {total} censiti.', { n: inUse.length, total: systems.length }), mt('Registro degli impieghi'), asOf, { numerator: inUse.length, denominator: systems.length, headline: mt('Impieghi in esercizio') }),
    it('risk_levels', `${mt('Rischio organizzativo: alto {high}, medio {medium}, basso {low}', { high: byRisk('high'), medium: byRisk('medium'), low: byRisk('low') })}${byRisk(null) ? mt(', da valutare {n}', { n: byRisk(null) }) : ''} ${mt('(su {total}).', { total: systems.length })}`, mt('Registro degli impieghi'), asOf, { numerator: byRisk('high'), denominator: systems.length, headline: mt('A rischio alto') }),
    it('high_risk_ai_act', `${mt('Ad alto rischio per l’AI Act: {n} su {total}', { n: highRiskAct.length, total: systems.length })}${highRiskAct.length ? ` (${highRiskAct.map((s) => s.name).join(', ')})` : ''}.`, mt('Registro degli impieghi · classificazione'), asOf, { numerator: highRiskAct.length, denominator: systems.length }),
    it('pilots', mt('Sperimentazioni in corso: {pilot}; in attivazione: {onboarding}.', { pilot: systems.filter((s) => s.lifecycleStatus === 'pilot').length, onboarding: systems.filter((s) => s.lifecycleStatus === 'onboarding').length }), mt('Registro degli impieghi'), asOf),
  ];

  /* 3. Stato della governance e tendenza (indicatore) */
  const g = governanceOf(tid);
  const score: Item[] = [];
  if (g) {
    const ref = g.referenceDate ?? asOf;
    const rulesChanged = !!g.previousRulesVersion && g.previousRulesVersion !== g.rulesVersion;
    const trend =
      g.previousScore !== null && g.previousScore !== undefined
        ? mt('{delta} rispetto a {period}', { delta: `${g.score - g.previousScore >= 0 ? '+' : ''}${g.score - g.previousScore}`, period: g.previousPeriod ?? mt('il periodo precedente') })
        : rulesChanged
          ? mt('tendenza non confrontabile: le regole di calcolo sono cambiate ({from} → {to}) e la serie riparte da qui', { from: g.previousRulesVersion, to: g.rulesVersion })
          : mt('primo calcolo: non c’è ancora un valore precedente');
    score.push(it('score', mt('Indicatore di governance: {score} su 100; {trend}.', { score: g.score, trend }), mt('Indicatore di governance (regole {rules})', { rules: g.rulesVersion }), ref, { value: g.score, unit: mt('su 100'), headline: mt('Indicatore di governance') }));
    for (const c of g.components ?? []) {
      if (c.key === 'qualified_roles' && !on('people')) continue;
      score.push(it(`score_${c.key}`, `${c.label.charAt(0).toUpperCase()}${c.label.slice(1)}: ${mt('{n} su {total}', { n: c.numerator, total: c.denominator })}${c.status === 'informational' ? mt(' (solo informativo)') : mt(' (peso {pct}%)', { pct: Math.round(c.weight * 100) })}${c.key === 'human_oversight' && on('oversight') ? mt(' · dati dichiarati, non ancora verificati in modo indipendente') : ''}.`, mt('Indicatore di governance (regole {rules})', { rules: g.rulesVersion }), ref, { numerator: c.numerator, denominator: c.denominator }));
    }
  }

  /* 4. Decisioni di governo: prese e in attesa (attività della piattaforma) */
  const tasks = [...db.tasks.values()].filter((t) => t.tenantId === tid && t.detail.kind === 'decision' && (!t.detail.module || on(t.detail.module)));
  const openDec = tasks.filter((t) => t.detail.status === 'open');
  const overdueDec = openDec.filter((t) => t.detail.dueDate && t.detail.dueDate < today());
  const decided = tasks.filter((t) => t.detail.status === 'done' && t.detail.completedAt && t.detail.completedAt.slice(0, 10) >= r.periodFrom && t.detail.completedAt.slice(0, 10) <= r.periodTo);
  const decisions: Item[] = [
    it('decisions_open', `${mt('Decisioni in attesa: {n}', { n: openDec.length })}${overdueDec.length ? mt(', di cui {n} oltre il termine', { n: overdueDec.length }) : mt(', nessuna oltre il termine')}.`, mt('Attività di decisione della piattaforma'), asOf, { value: openDec.length, headline: mt('Decisioni in attesa') }),
    it('decisions_taken', mt('Decisioni prese nel periodo: {n}.', { n: decided.length }), mt('Attività di decisione della piattaforma'), asOf, { value: decided.length }),
    ...openDec
      .sort((a, b) => String(a.detail.dueDate ?? '9999').localeCompare(String(b.detail.dueDate ?? '9999')))
      .slice(0, 4)
      .map((t) => it(`decision_${t.detail.id}`, `${t.detail.summaryTitle ?? t.detail.title}${t.detail.assigneeName ? ` — ${mt('decide {name}', { name: t.detail.assigneeName })}` : ''}${t.detail.dueDate ? `, ${mt('entro il {date}', { date: fmtDay(t.detail.dueDate) })}` : ''}.`, mt('Attività di decisione della piattaforma'), asOf)),
  ];

  /* 5. Incidenti e azioni correttive · 9. Adempimenti (presidio Incidenti) */
  const f = boardFacts(tid, r.periodFrom, r.periodTo);
  const sev = f.incidents.bySeverity.filter((s) => s.open > 0).map((s) => `${s.severity.toUpperCase()} ${s.open}`);
  const incidents: Item[] = [
    it('incidents_open', `${mt('Incidenti aperti: {n}', { n: f.incidents.open })}${sev.length ? ` (${sev.join(', ')}${f.incidents.unclassified ? mt(', da classificare {n}', { n: f.incidents.unclassified }) : ''})` : ''}; ${mt('segnalati nel periodo {reported}, chiusi nel periodo {closed}.', { reported: f.incidents.reportedInPeriod, closed: f.incidents.closedInPeriod })}`, mt('Registro degli incidenti'), asOf, { value: f.incidents.open, headline: mt('Incidenti aperti') }),
    it('containment_overdue', mt('Contenimenti oltre il termine: {n}.', { n: f.incidents.containmentOverdue }), mt('Registro degli incidenti'), asOf, { value: f.incidents.containmentOverdue }),
    it('corrective', `${mt('Azioni correttive: {open} aperte su {total}', { open: f.corrective.open, total: f.corrective.total })}${f.corrective.overdue ? mt(', {n} in ritardo', { n: f.corrective.overdue }) : ''}; ${mt('chiuse con verifica {n}.', { n: f.corrective.closedVerified })}`, mt('Registro delle azioni'), asOf, { numerator: f.corrective.closedVerified, denominator: f.corrective.total }),
  ];
  const obligations: Item[] = [
    it('obligations_sent', `${mt('Comunicazioni inviate: {n}', { n: f.obligations.submitted.length })}${f.obligations.submitted.length ? ` (${f.obligations.submitted.map((o) => `${o.incidentCode}, ${o.regime}`).join('; ')})` : ''}.`, mt('Registro degli incidenti · comunicazioni dovute'), asOf, { value: f.obligations.submitted.length }),
    it('obligations_excluded', mt('Escluse con motivazione: {n}.', { n: f.obligations.notRequired.length }), mt('Registro degli incidenti · comunicazioni dovute'), asOf, { value: f.obligations.notRequired.length }),
    ...f.obligations.notRequired.slice(0, 4).map((o, i) => it(`obligation_ex_${i}`, `${o.incidentCode}: ${o.explanation}`, mt('Registro degli incidenti · comunicazioni dovute'), asOf)),
    it('obligations_open', `${mt('Ancora aperte: {n}', { n: f.obligations.open.length })}${f.obligations.open.length ? ` (${f.obligations.open.map((o) => `${o.incidentCode}, ${o.regime}${o.deadlineAt ? `, ${mt('entro il {date}', { date: fmtDay(o.deadlineAt) })}` : ''}`).join('; ')})` : ''}.`, mt('Registro degli incidenti · comunicazioni dovute'), asOf, { value: f.obligations.open.length }),
  ];

  /* 6. Fornitori */
  const v = on('vendors') ? vendorsDashboard(actor) : null;
  const vendors: Item[] = v
    ? [
        it('vendors_total', mt('Fornitori di AI seguiti: {n}.', { n: v.total }), mt('Registro dei fornitori'), asOf, { value: v.total }),
        it('vendors_assessments', mt('Valutazioni di adeguatezza ancora da decidere: {n}.', { n: v.assessmentsMissing }), mt('Registro dei fornitori'), asOf, { value: v.assessmentsMissing, headline: mt('Valutazioni dei fornitori da decidere') }),
        it('vendors_renewals', mt('Rinnovi da preparare: {renewals}; inadempimenti da contestare: {breaches}.', { renewals: v.renewalsDue, breaches: v.breachesToContest }), mt('Registro dei fornitori'), asOf, { value: v.renewalsDue }),
      ]
    : [];

  /* 7. Sorveglianza umana */
  const o = on('oversight') ? oversightDashboard(actor) : null;
  const oversight: Item[] = o
    ? [
        it('oversight_operating', mt('Impieghi con il controllo umano operante: {n} su {total} che lo richiedono.', { n: o.operating, total: o.required }), mt('Sorveglianza umana · dati aggregati mensili dichiarati'), asOf, { numerator: o.operating, denominator: o.required, headline: mt('Controllo umano operante') }),
        it('oversight_alarms', mt('Allarmi aperti sui punti decisionali: {n}.', { n: o.alarms }), mt('Sorveglianza umana'), asOf, { value: o.alarms }),
      ]
    : [];

  /* 8. Verifiche indipendenti e divario del piano */
  const a = on('assurance') ? assuranceDashboard(actor) : null;
  const assurance: Item[] = [];
  if (a) {
    const c = a.coverage;
    if (c) {
      assurance.push(
        it('assurance_coverage', `${mt('Copertura {year}: verificati {n} su {total} impieghi in esercizio; necessari {needed}', { year: a.year, n: c.verified, total: c.perimeter, needed: c.needed })}${c.gap === null ? mt(', giornate non ancora indicate: il divario non è ancora calcolabile') : mt(', possibili con le risorse {achievable}, scoperti {gap}', { achievable: c.achievableNeeded, gap: c.gap })}.`, mt('Piano delle verifiche {year}', { year: a.year }), asOf, { numerator: c.verified, denominator: c.perimeter, headline: mt('Copertura delle verifiche {year}', { year: a.year }) }),
        it('assurance_plan', `${mt('Piano {year}: {status}', { year: a.year, status: c.planStatus === 'approved' ? mt('approvato') : c.planStatus === 'proposed' ? mt('proposto al vertice') : mt('in preparazione') })}${c.previousYear ? `; ${mt('anno precedente {n} su {total}', { n: c.previousYear.verified, total: c.previousYear.perimeter })}` : ''}.`, mt('Piano delle verifiche {year}', { year: a.year }), asOf),
      );
    } else assurance.push(it('assurance_noplan', mt('Nessun piano delle verifiche ancora generato.'), mt('Piano delle verifiche'), asOf));
    assurance.push(it('assurance_findings', mt('Rilievi da decidere: {n}, di cui {overdue} oltre il termine; da verificare {verify}.', { n: a.findings.awaitingDecision, overdue: a.findings.overdue, verify: a.findings.toVerify }), mt('Registro dei rilievi'), asOf, { value: a.findings.awaitingDecision }));
  }

  return [
    section(1, 'previous_actions', mt('Che fine hanno fatto le decisioni precedenti'), null, prev, mt('Nessuna azione deliberata in precedenza.')),
    section(2, 'portfolio', mt('Impieghi dell’AI e livelli di rischio'), 'registry', portfolio),
    section(3, 'score', mt('Stato della governance e tendenza'), null, score, mt('Indicatore non ancora calcolato.')),
    section(4, 'decisions', mt('Decisioni di governo: prese e in attesa'), null, decisions),
    section(5, 'incidents', mt('Incidenti e azioni correttive'), 'incidents', incidents),
    section(6, 'vendors', mt('Fornitori'), 'vendors', vendors),
    section(7, 'oversight', mt('Sorveglianza umana'), 'oversight', oversight),
    section(8, 'assurance', mt('Verifiche indipendenti e divario del piano'), 'assurance', assurance),
    section(9, 'obligations', mt('Adempimenti verso autorità e persone'), 'incidents', obligations),
    { key: 'benefits', n: 10, title: mt('Benefici e andamento economico'), module: null, moduleActive: null, inactiveText: mt('Non ancora misurato: costi e benefici entreranno con una versione successiva.'), items: [], empty: null },
  ];
}

/* ---------- Richieste di decisione ---------- */

function requestComplete(q: Req, r: Report): string[] {
  const miss: string[] = [];
  if (!isText(q.question, 10, 300)) miss.push(mt('la domanda'));
  if (q.alternatives.length < 2) miss.push(mt('almeno due alternative'));
  if (!q.recommendation || !q.alternatives.some((x) => x.key === q.recommendation!.alternativeKey)) miss.push(mt('la raccomandazione'));
  if (!isText(q.resources, 2)) miss.push(mt('le risorse'));
  if (!isText(q.consequenceIfNotDecided, 10)) miss.push(mt('che cosa succede se non si decide'));
  if (!isDay(q.decideBy) || q.decideBy < r.meetingDate) miss.push(mt('il termine (non prima della seduta)'));
  return miss;
}

function requestView(q: Req, r: Report, u: User) {
  const rec = q.alternatives.find((x) => x.key === q.recommendation?.alternativeKey) ?? null;
  const chosen = q.outcome?.chosenAlternative ? q.alternatives.find((x) => x.key === q.outcome!.chosenAlternative) ?? null : null;
  const canDecide = r.status === 'issued' && r.approverId === u.id && q.status !== 'decided';
  return {
    id: q.id, reportId: q.reportId, question: q.question, context: q.context, contextNature: q.contextNature, contextNatureLabel: NATURE_LABEL[q.contextNature] ?? null,
    alternatives: q.alternatives, recommendation: q.recommendation ? { ...q.recommendation, label: rec?.label ?? null } : null,
    resources: q.resources, resourcesNature: q.resourcesNature, resourcesNatureLabel: NATURE_LABEL[q.resourcesNature] ?? null, consequenceIfNotDecided: q.consequenceIfNotDecided, decideBy: q.decideBy,
    links: q.links, source: q.source, status: q.status, statusLabel: REQUEST_STATUS_LABEL[q.status], deferrals: q.deferrals,
    outcome: q.outcome
      ? {
          outcome: q.outcome.outcome, chosenAlternative: q.outcome.chosenAlternative, chosenLabel: chosen?.label ?? null, rationale: q.outcome.rationale, byName: name(q.outcome.by), at: q.outcome.at,
          actions: q.outcome.actionIds.map((id) => incDb.actions.get(id)).filter(Boolean).map((x: Json) => ({ id: x.id, code: x.code, title: x.title, ownerName: name(x.ownerId), dueDate: x.dueDate })),
        }
      : null,
    missing: r.status === 'draft' ? requestComplete(q, r) : [],
    permissions: { canEdit: r.status === 'draft' && r.preparedBy === u.id, canDecide, canDefer: canDecide && q.deferrals < DEFERRAL_LIMIT - 1 },
  };
}

/** Proposte di richiesta dagli altri presidi (§2.4): la piattaforma precompila, chi prepara completa. */
function proposalsFor(r: Report) {
  const out: { sourceType: string; sourceId: string; label: string; sentence: string }[] = [];
  const taken = new Set(requestsOf(r).map((q) => `${q.source?.type}:${q.source?.id}`));
  if (activeModules(r.tenantId).includes('vendors')) {
    for (const c of venDb.contracts.values()) {
      const v = venDb.vendors.get(c.vendorId);
      if (!v || v.tenantId !== r.tenantId || c.renewalStep !== 'dossier' || taken.has(`vendor_renewal:${c.id}`)) continue;
      out.push({ sourceType: 'vendor_renewal', sourceId: c.id, label: mt('Rinnovo {vendor}', { vendor: v.name }), sentence: mt('Il contratto «{title}» scade il {date}: come impostare il rinnovo.', { title: c.title, date: fmtDay(c.endDate, true) }) });
    }
  }
  if (activeModules(r.tenantId).includes('assurance')) {
    const p = [...auDb.plans.values()].filter((x) => x.tenantId === r.tenantId).sort((a, b) => b.year - a.year)[0];
    if (p && p.status !== 'approved' && !taken.has(`audit_plan_gap:${p.id}`)) out.push({ sourceType: 'audit_plan_gap', sourceId: p.id, label: mt('Piano delle verifiche {year}', { year: p.year }), sentence: mt('Risorse per le verifiche {year} e decisione sul divario di copertura.', { year: p.year }) });
  }
  return out;
}

function requestFromSource(r: Report, sourceType: string, sourceId: string, by: string): Req | Response {
  const base = { id: newId(), tenantId: r.tenantId, reportId: r.id, status: 'open' as const, deferrals: 0, outcome: null, createdAt: nowIso(), createdBy: by };
  if (sourceType === 'vendor_renewal') {
    const c = venDb.contracts.get(sourceId);
    const v = c ? venDb.vendors.get(c.vendorId) : undefined;
    if (!c || !v || v.tenantId !== r.tenantId) return notFound();
    return {
      ...base, question: mt('Come impostare il rinnovo del contratto con {vendor} in scadenza il {date}', { vendor: v.name, date: fmtDay(c.endDate, true) }),
      context: mt('Il contratto «{title}» ({reference}) scade il {date}; il dossier di rinnovo è in preparazione.', { title: c.title, reference: c.reference ?? mt('senza riferimento'), date: fmtDay(c.endDate, true) }), contextNature: 'fact',
      alternatives: [
        { key: 'A', label: mt('Rinnovare chiedendo livelli di servizio sulla qualità e una prova di esportazione dei dati'), cost: mt('da negoziare'), risksAccepted: mt('Dipendenza dallo stesso fornitore'), consequences: mt('Contratto più tutelante; trattativa più lunga') },
        { key: 'B', label: mt('Valutare un’alternativa prima di trattare'), cost: mt('circa 10 giornate interne'), risksAccepted: mt('Tempi stretti sul rinnovo'), consequences: mt('Più potere negoziale; serve una prova comparativa') },
        { key: 'C', label: mt('Rinnovare alle condizioni attuali'), cost: mt('invariato'), risksAccepted: mt('Livelli di servizio attuali, già sotto soglia a novembre'), consequences: mt('Nessun lavoro in più; i problemi di disponibilità restano') },
      ],
      recommendation: { alternativeKey: 'A', rationale: mt('Proposta della piattaforma da confermare: le misure di novembre sono sotto il livello promesso.') },
      resources: '', resourcesNature: 'estimate', consequenceIfNotDecided: mt('Il contratto si rinnova o scade senza una posizione decisa dal vertice.'),
      decideBy: addDays(c.endDate, -90) > r.meetingDate ? addDays(c.endDate, -90) : r.meetingDate,
      links: [{ label: mt('Fornitore {vendor}', { vendor: v.name }), href: `/fornitori/${v.id}` }, { label: mt('Dossier di rinnovo'), href: `/fornitori/${v.id}/rinnovo` }],
      source: { type: 'vendor_renewal', id: c.id, label: mt('Rinnovo {vendor}', { vendor: v.name }) },
    };
  }
  if (sourceType === 'audit_plan_gap') {
    const p = auDb.plans.get(sourceId);
    if (!p || p.tenantId !== r.tenantId) return notFound();
    return {
      ...base, question: mt('Quante risorse dare alle verifiche indipendenti {year} e chi assume il rischio del divario di copertura', { year: p.year }),
      context: `${mt('Il piano {year} comprende tutti gli impieghi in esercizio;', { year: p.year })} ${p.resources ? mt('con le giornate indicate non tutti i necessari sono coperti.') : mt('le giornate disponibili non sono ancora indicate.')}`, contextNature: 'fact',
      alternatives: [
        { key: 'A', label: mt('Dare le risorse per coprire tutto il necessario'), cost: mt('giornate interne ed esterne aggiuntive'), risksAccepted: mt('Nessuno sul perimetro'), consequences: mt('Copertura piena del necessario') },
        { key: 'B', label: mt('Dare risorse in parte, con condizioni'), cost: mt('parte delle giornate'), risksAccepted: mt('Parte del necessario resta scoperta'), consequences: mt('Divario dichiarato e seguito') },
        { key: 'C', label: mt('Restare sulle risorse attuali e assumere il rischio del divario'), cost: mt('nessuno in più'), risksAccepted: mt('Impieghi necessari senza verifica nell’anno'), consequences: mt('Il divario resta, con un responsabile') },
      ],
      recommendation: { alternativeKey: 'A', rationale: mt('Proposta della piattaforma da confermare.') },
      resources: '', resourcesNature: 'estimate', consequenceIfNotDecided: mt('Le verifiche dell’anno non partono e il divario resta senza responsabile.'), decideBy: r.meetingDate,
      links: [{ label: mt('Piano delle verifiche {year}', { year: p.year }), href: `/verifiche/piano/${p.id}` }], source: { type: 'audit_plan_gap', id: p.id, label: mt('Piano delle verifiche {year}', { year: p.year }) },
    };
  }
  return badField('sourceType', mt('Fonte non prevista'));
}

/** Corpo di una richiesta scritta da chi prepara (schema chiuso). */
function parseRequest(b: Json, r: Report, partial = false): { ok: Partial<Req> } | { error: Response } {
  const allowed = ['question', 'context', 'contextNature', 'alternatives', 'recommendation', 'resources', 'resourcesNature', 'consequenceIfNotDecided', 'decideBy', 'links'];
  const so = serverOwned(b);
  if (so) return { error: so };
  const ex = extra(b, allowed);
  if (ex) return { error: ex };
  const out: Partial<Req> = {};
  const has = (k: string) => !partial || k in b;
  if (has('question')) { if (!isText(b.question, 10, 300)) return { error: badField('question', mt('Scrivi che cosa si chiede di decidere (da 10 a 300 caratteri)')) }; out.question = b.question.trim(); }
  if (has('context')) { if (!isText(b.context, 10)) return { error: badField('context', mt('Spiega perché ora (almeno 10 caratteri)')) }; out.context = b.context.trim(); }
  if (has('contextNature')) { if (!NATURE_LABEL[b.contextNature]) return { error: badField('contextNature', mt('Indica se il contesto è un fatto, una stima, una dichiarazione di terzi o un’opinione')) }; out.contextNature = b.contextNature; }
  if (has('alternatives')) {
    if (!Array.isArray(b.alternatives) || b.alternatives.length < 2 || b.alternatives.length > 4) return { error: badField('alternatives', mt('Servono da due a quattro alternative («non fare nulla» può essere una)')) };
    const alts: Alternative[] = [];
    for (const [i, a] of b.alternatives.entries()) {
      if (!a || typeof a !== 'object' || Object.keys(a).some((k) => !['key', 'label', 'cost', 'risksAccepted', 'consequences'].includes(k))) return { error: badField(`alternatives[${i}]`, mt('Alternativa non valida')) };
      if (!isText(a.label, 3, 200)) return { error: badField(`alternatives[${i}].label`, mt('Scrivi l’alternativa {key}', { key: String.fromCharCode(65 + i) })) };
      if (!isText(a.consequences, 3)) return { error: badField(`alternatives[${i}].consequences`, mt('Scrivi le conseguenze dell’alternativa {key}', { key: String.fromCharCode(65 + i) })) };
      alts.push({ key: String.fromCharCode(65 + i), label: a.label.trim(), cost: isText(a.cost) ? a.cost.trim() : null, risksAccepted: isText(a.risksAccepted) ? a.risksAccepted.trim() : null, consequences: a.consequences.trim() });
    }
    out.alternatives = alts;
  }
  if (has('recommendation')) {
    const rec = b.recommendation;
    const keys = (out.alternatives ?? []).map((a) => a.key);
    if (!rec || typeof rec !== 'object' || !isText(rec.rationale, 10) || (keys.length && !keys.includes(rec.alternativeKey))) return { error: badField('recommendation', mt('Indica quale alternativa raccomandi e perché (almeno 10 caratteri)')) };
    out.recommendation = { alternativeKey: String(rec.alternativeKey), rationale: rec.rationale.trim() };
  }
  if (has('resources')) { if (!isText(b.resources, 2)) return { error: badField('resources', mt('Indica le risorse necessarie («nessuna» è una risposta)')) }; out.resources = b.resources.trim(); }
  if (has('resourcesNature')) { if (!NATURE_LABEL[b.resourcesNature]) return { error: badField('resourcesNature', mt('Indica se le risorse sono un fatto o una stima')) }; out.resourcesNature = b.resourcesNature; }
  if (has('consequenceIfNotDecided')) { if (!isText(b.consequenceIfNotDecided, 10)) return { error: badField('consequenceIfNotDecided', mt('Scrivi che cosa succede se non si decide (almeno 10 caratteri)')) }; out.consequenceIfNotDecided = b.consequenceIfNotDecided.trim(); }
  if (has('decideBy')) { if (!isDay(b.decideBy) || b.decideBy < r.meetingDate) return { error: badField('decideBy', mt('Il termine non può venire prima della seduta ({date})', { date: fmtDay(r.meetingDate, true) })) }; out.decideBy = b.decideBy; }
  if ('links' in b) {
    if (!Array.isArray(b.links) || b.links.some((l: Json) => !l || !isText(l.label) || typeof l.href !== 'string' || !/^\/[a-z]/.test(l.href))) return { error: badField('links', mt('Collegamenti non validi: solo pagine della piattaforma')) };
    out.links = b.links.map((l: Json) => ({ label: l.label.trim(), href: l.href }));
  }
  return { ok: out };
}

/* ---------- Attività ---------- */

interface TaskOpts { id?: string; tenantId: string; kind?: string; category: string; title: string; summaryTitle?: string | null; assigneeId: string | null; dueDate: string | null; reportId: string; note?: string | null; consequenceIfIgnored?: string | null; facts?: Json[]; waitingFor?: string[]; createdAt?: string }
function makeTask(o: TaskOpts): string {
  const id = o.id ?? newId();
  db.tasks.set(id, {
    tenantId: o.tenantId, waitingFor: new Set(o.waitingFor ?? []), doneFor: new Set(), assessedBy: null,
    detail: {
      id, kind: o.kind ?? 'action', category: o.category, module: MODULE, title: o.title, summaryTitle: o.summaryTitle ?? null, context: mt('Relazione al vertice'), note: o.note ?? null,
      dueDate: o.dueDate, dueAt: null, status: 'open', outcome: null, systemId: null, systemName: null, systemShortName: null, workflowId: null, workflowType: null, currentStep: null, totalSteps: null, stepLabel: null,
      unmetConditions: 0, assigneeId: o.assigneeId, assigneeName: name(o.assigneeId), requestedByName: null, createdAt: o.createdAt ?? nowIso(), completedAt: null,
      consequenceIfIgnored: o.consequenceIfIgnored ?? null, facts: o.facts ?? [], evidenceId: null, controlId: null, workflow: null, conditions: [], allowedActions: [], actionLabels: null,
      boardReportId: o.reportId, decisionPointId: null, incidentId: null, actionId: null, vendorId: null, vendorAssessmentId: null, vendorDisputeId: null, contractId: null, auditPlanId: null, auditEngagementId: null, auditFindingId: null,
    },
  });
  return id;
}
function closeTask(id: string | null | undefined, outcome = 'completed') {
  const t = id ? db.tasks.get(id) : undefined;
  if (!t || t.detail.status !== 'open') return;
  t.detail.status = 'done';
  t.detail.outcome = outcome;
  t.detail.completedAt = nowIso();
  if (t.detail.assigneeId) t.doneFor.add(t.detail.assigneeId);
}

/** Chi rivede: CAIO o Compliance, mai chi ha preparato (SoD-BRD-1). */
function reviewerFor(r: Report) {
  const author = userById(r.preparedBy);
  const pool = tenantUsers(r.tenantId).filter((x) => PREPARERS.includes(x.role) && x.id !== r.preparedBy);
  return (author?.role === 'compliance' ? pool.find((x) => x.role === 'caio') : pool.find((x) => x.role === 'compliance')) ?? pool[0] ?? null;
}
/** Chi decide in seduta: il vertice; in un'organizzazione senza vertice il CAIO, se non ha preparato lui il report. */
function approverFor(r: Report) {
  return tenantUsers(r.tenantId).find((x) => x.role === 'board') ?? tenantUsers(r.tenantId).find((x) => x.role === 'caio' && x.id !== r.preparedBy) ?? null;
}

/* ---------- Viste ---------- */

const canSee = (u: User, r: Report) => r.tenantId === u.tenantId && READERS.includes(u.role) && (u.role !== 'board' || ['issued', 'approved'].includes(r.status));

function workflowOf(r: Report) {
  const cur = WF_STEPS.findIndex(([k]) => k === r.status) + 1;
  return { currentStep: cur, steps: WF_STEPS.map(([key, label], i) => ({ n: i + 1, key, label, state: i + 1 < cur || r.status === 'approved' ? 'done' : i + 1 === cur ? 'current' : 'todo' })) };
}

function checksOf(r: Report) {
  const qs = requestsOf(r);
  const incomplete = qs.map((q) => [q, requestComplete(q, r)] as const).filter(([, m]) => m.length);
  return [
    { key: 'requests', label: mt('Almeno una decisione richiesta, completa: domanda, alternative, raccomandazione, risorse, conseguenze del rinvio, termine'), satisfied: qs.length > 0 && incomplete.length === 0, detail: qs.length === 0 ? mt('Nessuna decisione richiesta: senza, il report è solo un’informativa') : incomplete.length ? incomplete.map(([q, m]) => mt('«{question}»: manca {list}', { question: q.question.slice(0, 60), list: m.join(', ') })).join('; ') : null },
    { key: 'natures', label: mt('Ogni commento scritto a mano dice se è un fatto, una stima, una dichiarazione di terzi o un’opinione'), satisfied: Object.values(r.notes).every((n) => !!NATURE_LABEL[n.nature]) && r.keyMessages.every((k) => !!NATURE_LABEL[k.nature]), detail: null },
    { key: 'cutoff', label: mt('Data di chiusura dei dati fissata'), satisfied: !!r.dataCutoffAt, detail: null },
  ];
}

function nextStepOf(r: Report, u: User) {
  const qs = requestsOf(r);
  const open = qs.filter((q) => q.status === 'open');
  const act = (kind: string, label: string) => ({ kind, label, reportId: r.id, requestId: null, taskId: null, actionId: null });
  const when = fmtDay(r.meetingDate);
  if (r.status === 'draft') {
    if (u.id === r.preparedBy) {
      const miss = checksOf(r).filter((c) => !c.satisfied);
      return {
        heading: mt('Report del {date} da completare', { date: when }), dueDate: addDays(r.meetingDate, -CADENCE.prepLeadDays),
        sentence: r.returned ? mt('{name} te l’ha rimandato: «{note}». Correggi e invialo di nuovo.', { name: name(r.returned.by), note: r.returned.note }) : `${mt('La bozza è pronta dai registri.')} ${miss.length ? mt('Manca ancora: {list}.', { list: miss.map((c) => (c.key === 'requests' ? (c.detail ?? mt('una decisione richiesta')) : lower(c.label))).join('; ') }) : mt('Rileggi l’anteprima e inviala per la revisione.')}`,
        primaryAction: act('open_report', mt('Completa il report')),
      };
    }
    return { heading: mt('In preparazione da {name}', { name: name(r.preparedBy) }), sentence: mt('Il report per la seduta del {date} non è ancora pronto.', { date: when }), dueDate: null, primaryAction: null };
  }
  if (r.status === 'in_review') {
    if (u.id === r.reviewerId) return { heading: mt('Tocca a te: rivedere la bozza della relazione al vertice'), sentence: mtp('{count} decisione richiesta da confermare entro il {date}. Se va bene, la invii al vertice; altrimenti la rimandi a {name} con le osservazioni.|{count} decisioni richieste da confermare entro il {date}. Se va bene, la invii al vertice; altrimenti la rimandi a {name} con le osservazioni.', qs.length, { date: fmtDay(addDays(r.meetingDate, -4)), name: name(r.preparedBy) }), dueDate: addDays(r.meetingDate, -4), primaryAction: act('open_review', mt('Apri la revisione')) };
    return { heading: mt('In revisione da {name}', { name: name(r.reviewerId) ?? mt('un’altra persona') }), sentence: u.id === r.preparedBy ? mt('Chi prepara non rivede il proprio report: lo legge e lo manda al vertice un’altra persona.') : mt('Il report per la seduta del {date} è in revisione.', { date: when }), dueDate: null, primaryAction: null };
  }
  if (r.status === 'issued') {
    if (u.id === r.approverId) {
      if (open.length) return { heading: mtp('Una decisione ti attende|{count} decisioni ti attendono', open.length), sentence: `${open.map((q) => q.question.split(/[:—]/)[0].trim()).join(' · ')}. ${mt('Seduta del {date}.', { date: when })}`, dueDate: r.meetingDate, primaryAction: act('decide', mt('Apri la seduta')) };
      return { heading: mt('Tutte le richieste hanno un esito'), sentence: mt('Approva il report per chiudere la seduta: la versione resta com’è, con la data.'), dueDate: addDays(r.meetingDate, 2), primaryAction: act('approve', mt('Approva il report')) };
    }
    return { heading: mt('Al vertice per la seduta del {date}', { date: when }), sentence: mtp('{count} decisione aperta: decide {name}.|{count} decisioni aperte: decide {name}.', open.length, { name: name(r.approverId) ?? mt('il vertice') }), dueDate: null, primaryAction: null };
  }
  return { heading: mt('Approvato dal vertice'), sentence: mt('Approvato da {name} il {date}. La versione {n} non cambia più.', { name: name(r.approvedBy), date: fmtDay(r.approvedAt, true), n: r.version?.number ?? 1 }), dueDate: null, primaryAction: null };
}

function candidatesFor(r: Report) {
  const users = tenantUsers(r.tenantId);
  return {
    owners: users.filter((x) => !['board', 'auditor'].includes(x.role)).map((x) => ({ id: x.id, name: x.name, role: x.role })),
    verifiers: users.filter((x) => ['caio', 'compliance', 'security'].includes(x.role)).map((x) => ({ id: x.id, name: x.name, role: x.role })),
  };
}

function reportView(r: Report, u: User) {
  const author = r.preparedBy === u.id;
  const decider = r.status === 'issued' && r.approverId === u.id;
  const reqs = requestsOf(r);
  return {
    id: r.id, title: reportTitle(r), meetingDate: r.meetingDate, plannedMeeting: r.plannedMeeting, periodFrom: r.periodFrom, periodTo: r.periodTo, dataCutoffAt: r.dataCutoffAt,
    status: r.status, statusLabel: STATUS_LABEL[r.status], preparedById: r.preparedBy, preparedByName: name(r.preparedBy), reviewerName: name(r.reviewerId ?? reviewerFor(r)?.id), approverName: name(r.approverId ?? approverFor(r)?.id),
    rulesVersion: RULES_VERSION, generation: r.generation,
    sections: r.sections.map((s) => ({
      ...s, items: s.items.map((x) => ({ ...x, natureLabel: NATURE_LABEL[x.nature] })),
      authorNote: r.notes[s.key] ? { ...r.notes[s.key], natureLabel: NATURE_LABEL[r.notes[s.key].nature] } : null,
    })),
    keyMessages: r.keyMessages.map((k) => ({ ...k, natureLabel: NATURE_LABEL[k.nature] })),
    requests: reqs.map((q) => requestView(q, r, u)),
    proposals: r.status === 'draft' && author ? proposalsFor(r) : [],
    checks: r.status === 'draft' ? checksOf(r) : [],
    workflow: workflowOf(r),
    version: r.version ? { number: r.version.number, issuedAt: r.version.issuedAt, issuedByName: name(r.version.issuedBy), contentHash: r.version.contentHash, dataCutoffAt: r.version.dataCutoffAt } : null,
    returned: r.returned ? { note: r.returned.note, byName: name(r.returned.by), at: r.returned.at } : null,
    reviewNote: r.reviewNote,
    approval: r.approvedAt ? { byName: name(r.approvedBy), at: r.approvedAt, note: r.approvalNote } : null,
    history: [...r.history].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)),
    candidates: decider ? candidatesFor(r) : null,
    nextStep: nextStepOf(r, u),
    permissions: {
      canEdit: r.status === 'draft' && author, canSubmit: r.status === 'draft' && author, canReview: r.status === 'in_review' && r.reviewerId === u.id,
      canDecide: decider, canApprove: decider && reqs.every((q) => q.status !== 'open'), canPrint: true,
    },
  };
}

function rowOf(r: Report, u: User) {
  const qs = requestsOf(r);
  return {
    id: r.id, title: reportTitle(r), meetingDate: r.meetingDate, periodFrom: r.periodFrom, periodTo: r.periodTo, status: r.status, statusLabel: STATUS_LABEL[r.status],
    preparedByName: name(r.preparedBy), requests: { total: qs.length, open: qs.filter((q) => q.status === 'open').length }, issuedAt: r.version?.issuedAt ?? null, approvedAt: r.approvedAt,
    version: r.version?.number ?? null, canOpen: canSee(u, r),
  };
}

function todoFor(u: User) {
  const out: Json[] = [];
  for (const t of db.tasks.values()) {
    const d = t.detail;
    if (t.tenantId !== u.tenantId || d.module !== MODULE || d.status !== 'open' || d.assigneeId !== u.id || !d.boardReportId) continue;
    const r = brdDb.reports.get(d.boardReportId);
    if (!r || !canSee(u, r)) continue;
    const ns = nextStepOf(r, u);
    out.push({ kind: d.category, heading: ns.heading, sentence: ns.sentence, reportId: r.id, dueDate: d.dueDate, overdue: !!d.dueDate && d.dueDate < today(), waiting: !ns.primaryAction, action: ns.primaryAction ?? { kind: 'open_report', label: mt('Apri il report'), reportId: r.id } });
  }
  // azioni deliberate dal vertice che toccano a chi guarda (§7.5)
  for (const a of boardResolutionActions(u.tenantId)) {
    const full = incDb.actions.get(a.id);
    if (!full || full.ownerId !== u.id || a.status !== 'open') continue;
    out.push({ kind: 'board_action', heading: mt('Tocca a te: azione decisa dal vertice'), sentence: mt('{title}, entro il {date}. Il criterio di chiusura è già fissato.', { title: a.title, date: fmtDay(a.dueDate, true) }), reportId: null, dueDate: a.dueDate, overdue: a.overdue, waiting: false, action: { kind: 'open_action', label: mt('Apri l’azione'), reportId: null, actionId: a.id } });
  }
  return out.sort((a, b) => Number(a.waiting) - Number(b.waiting) || String(a.dueDate ?? '9999').localeCompare(String(b.dueDate ?? '9999')));
}

function indicatorsOf(tid: string) {
  const year = today().slice(0, 4);
  const planned = CADENCE.plannedMeetings.filter((d) => d.startsWith(year));
  const approved = [...brdDb.reports.values()].filter((r) => r.tenantId === tid && r.status === 'approved' && r.meetingDate.startsWith(year));
  const acts = boardResolutionActions(tid);
  const due = acts.filter((a) => a.originalDueDate <= today());
  const onTime = due.filter((a) => a.verified && a.verifiedAt && a.verifiedAt.slice(0, 10) <= a.originalDueDate);
  const reqs = [...brdDb.requests.values()].filter((q) => q.tenantId === tid && q.decideBy <= today());
  return [
    { code: 'I-BRD-1', label: mt('Sedute {year} con decisioni registrate in piattaforma', { year }), numerator: approved.length, denominator: planned.length, note: mt('Il denominatore sono le sedute previste dalla cadenza approvata, non quelle convocate.') },
    { code: 'I-BRD-2', label: mt('Azioni deliberate chiuse con verifica entro la scadenza originale'), numerator: onTime.length, denominator: due.length, note: mt('{n} azioni con tre o più rinvii.', { n: acts.filter((a) => a.postponements >= 3).length }) },
    { code: 'I-BRD-3', label: mt('Richieste decise entro il termine'), numerator: reqs.filter((q) => q.status === 'decided' && q.outcome && q.outcome.at.slice(0, 10) <= q.decideBy).length, denominator: reqs.length, note: null },
  ];
}

function overviewView(u: User) {
  const reports = [...brdDb.reports.values()].filter((r) => canSee(u, r)).sort((a, b) => b.meetingDate.localeCompare(a.meetingDate));
  const todo = todoFor(u);
  const first = todo.find((t) => !t.waiting);
  const nm = nextPlanned();
  // report-0.1.0 R.4: lo stato della prossima seduta vale per tutti; il collegamento solo per chi può aprire la relazione
  const nmReport = [...brdDb.reports.values()].find((r) => r.tenantId === u.tenantId && r.meetingDate === nm) ?? null;
  const openReqs = reports.filter((r) => r.status === 'issued').flatMap((r) => requestsOf(r).filter((q) => q.status === 'open').map((q) => ({ id: q.id, reportId: r.id, question: q.question, decideBy: q.decideBy })));
  const late = boardResolutionActions(u.tenantId).filter((a) => a.overdue || a.postponements > 0).filter((a) => a.status === 'open');
  let nextStep: Json;
  if (first) nextStep = { heading: first.heading, sentence: first.sentence, dueDate: first.dueDate, primaryAction: first.action };
  else if (PREPARERS.includes(u.role) && nm && !nmReport) nextStep = { heading: mt('Report per la seduta del {date} da preparare', { date: fmtDay(nm) }), sentence: mt('La piattaforma compone la bozza dai registri; tu aggiungi i commenti e le decisioni da chiedere. Da inviare per la revisione entro il {date}.', { date: fmtDay(addDays(nm, -CADENCE.prepLeadDays)) }), dueDate: addDays(nm, -CADENCE.prepLeadDays), primaryAction: { kind: 'create_report', label: mt('Prepara il report'), reportId: null } };
  else if (todo.length) nextStep = { heading: mt('Niente da fare per te adesso'), sentence: todo[0].sentence, dueDate: null, primaryAction: null };
  else nextStep = { heading: openReqs.length ? mt('Decisioni aperte al vertice') : mt('Nessuna decisione aperta'), sentence: openReqs.length ? mtp('{count} richiesta aspetta la decisione del vertice.|{count} richieste aspettano la decisione del vertice.', openReqs.length) : `${mt('Prossima seduta prevista: {date}.', { date: nm ? fmtDay(nm, true) : mt('da fissare') })}${late.length ? '' : mt(' Le azioni deliberate sono in regola.')}`, dueDate: null, primaryAction: null };
  return {
    asOf: nowIso(), nextStep, todo,
    nextMeeting: nm ? { date: nm, planned: true, prepareBy: addDays(nm, -CADENCE.prepLeadDays), reviewBy: addDays(nm, -4), reportId: nmReport && canSee(u, nmReport) ? nmReport.id : null, reportStatusLabel: nmReport ? STATUS_LABEL[nmReport.status] : null } : null,
    reports: reports.map((r) => rowOf(r, u)),
    openRequests: openReqs,
    lateActions: late.map((a) => ({ id: a.id, code: a.code, title: a.title, ownerName: a.ownerName, dueDate: a.dueDate, originalDueDate: a.originalDueDate, postponements: a.postponements, overdue: a.overdue })),
    cadence: { frequency: CADENCE.frequency, frequencyLabel: CADENCE.frequencyLabel, plannedMeetings: CADENCE.plannedMeetings },
    indicators: indicatorsOf(u.tenantId),
    permissions: { canCreate: PREPARERS.includes(u.role) },
  };
}

/** Blocco `board` di GET /dashboard: null a presidio spento e per chi non legge i report. */
export function boardDashboard(u: User) {
  if (!isOn(u.tenantId) || !READERS.includes(u.role)) return null;
  const o = overviewView(u);
  const nm = o.nextMeeting;
  const mine = o.todo.filter((t: Json) => !t.waiting);
  return {
    nextMeeting: nm ? { date: nm.date, reportStatusLabel: nm.reportStatusLabel } : null,
    openRequests: o.openRequests.length,
    lateActions: o.lateActions.length,
    myTurn: mine.length > 0,
    heading: o.nextStep.heading,
    sentence: o.nextStep.sentence,
    reportId: o.nextStep.primaryAction?.reportId ?? nm?.reportId ?? null,
  };
}

/* ---------- Hook su /tasks (le attività si chiudono dalla pagina del report) ---------- */

export function boardCompleteGuard(t: MockTask): Response | null {
  if (t.detail.module !== MODULE || !t.detail.boardReportId) return null;
  return fail(409, 'COMPLETE_FROM_OBJECT', mt('Questa attività si chiude da sola quando completi il lavoro nella pagina del report'));
}
export function boardDecisionGuard(t: MockTask): Response | null {
  return boardCompleteGuard(t);
}

/* ---------- Seed ---------- */

function newReport(o: Pick<Report, 'id' | 'tenantId' | 'meetingDate' | 'plannedMeeting' | 'periodFrom' | 'periodTo' | 'preparedBy'> & { createdAt?: string }): Report {
  const at = o.createdAt ?? nowIso();
  const r: Report = {
    ...o, dataCutoffAt: nowIso(), generation: 1, sections: [], notes: {}, keyMessages: [], reviewerId: null, approverId: null, status: 'draft', returned: null, reviewNote: null, version: null,
    approvedAt: null, approvedBy: null, approvalNote: null, prepareTaskId: null, reviewTaskId: null, meetingTaskId: null, history: [], createdAt: at,
  };
  r.sections = buildSections(r, r.dataCutoffAt);
  brdDb.reports.set(r.id, r);
  return r;
}
function addRequest(q: Omit<Req, 'tenantId' | 'status' | 'deferrals' | 'outcome' | 'createdAt' | 'createdBy'> & { createdBy: string; createdAt?: string }) {
  const r = brdDb.reports.get(q.reportId)!;
  const full: Req = { status: 'open', deferrals: 0, outcome: null, createdAt: nowIso(), ...q, tenantId: r.tenantId };
  brdDb.requests.set(full.id, full);
  return full;
}

function seed() {
  brdDb.reports.clear();
  brdDb.requests.clear();
  for (const tid of [ALFA, BETA]) {
    const m = (db.tenants[tid]?.modules ?? []).find((x: Json) => x.key === MODULE);
    if (m) {
      m.features = [BOARD_FEATURE];
      m.label = mt('Relazione al vertice');
      m.description = mt('Report periodico al vertice composto dai registri, con le decisioni richieste e le azioni che ne seguono.');
    }
  }

  /* Seduta del 21/9/2026 (prima del presidio): due azioni deliberate nel registro unico */
  const policy = createBoardResolutionAction({
    tenantId: ALFA, originId: BRD.meetingSep, systemId: null, title: mt('Pubblicare la policy di uso dell’AI v2.0'), ownerId: U.franco, verifierId: U.laura, dueDate: '2026-10-31',
    closureCriterion: mt('Policy approvata e pubblicata nella intranet, con la data'), expectedEvidence: mt('Policy pubblicata'), createdBy: U.roberto, createdAt: '2026-09-21T16:00:00.000Z',
  });
  Object.assign(incDb.actions.get(policy.id)!, { status: 'closed', declaredDoneAt: '2026-10-14T12:00:00.000Z', declaredDoneBy: U.franco, verifiedAt: '2026-10-20T10:00:00.000Z', verifiedBy: U.laura, verificationOutcome: 'effective', verificationRationale: mt('Policy pubblicata il 14 ottobre e richiamata nella formazione') });
  auditActionChanged(policy.id, U.laura, 'action.verified', mt('Chiusa con verifica: la policy è pubblicata'), mt('Policy pubblicata il 14 ottobre e richiamata nella formazione'));
  const census = createBoardResolutionAction({
    tenantId: ALFA, originId: BRD.meetingSep, systemId: null, title: mt('Completare il censimento degli strumenti AI in uso nelle funzioni di staff'), ownerId: U.laura, verifierId: U.franco, dueDate: '2026-11-30',
    closureCriterion: mt('Ogni funzione di staff ha dichiarato gli strumenti in uso; quelli trovati sono nel registro'), expectedEvidence: mt('Esito del censimento firmato dai responsabili'), createdBy: U.roberto, createdAt: '2026-09-21T16:00:00.000Z',
  });
  Object.assign(incDb.actions.get(census.id)!, {
    dueDate: '2027-01-31', postponements: 1,
    postponementsHistory: [{ fromDate: '2026-11-30', toDate: '2027-01-31', rationale: mt('Due funzioni di staff hanno chiesto più tempo per la ricognizione'), requestedBy: U.laura, approvedBy: U.franco, approvedAt: '2026-11-25T10:00:00.000Z', status: 'approved', taskId: newId() }],
  });
  auditActionChanged(census.id, U.franco, 'action.postponed', mt('Rinvio approvato: nuova scadenza 31 gennaio 2027'), mt('Due funzioni di staff hanno chiesto più tempo per la ricognizione'));

  /* Report per la seduta del 22/12/2026: preparato da Laura, in revisione da Franco */
  const q4 = newReport({ id: BRD.q4, tenantId: ALFA, meetingDate: '2026-12-22', plannedMeeting: true, periodFrom: '2026-10-01', periodTo: '2026-12-31', preparedBy: U.laura, createdAt: '2026-11-27T09:00:00.000Z' });
  q4.notes = {
    previous_actions: { text: mt('Il censimento delle funzioni di staff è slittato una volta: due funzioni hanno chiesto più tempo. Nessuna azione è oltre la scadenza rinviata.'), nature: 'fact' },
    assurance: { text: mt('Con le sole risorse interne riteniamo che il piano 2027 non copra tutti gli impieghi necessari: serve una decisione sulle giornate.'), nature: 'opinion' },
  };
  q4.keyMessages = [
    { text: mt('Selezione CV è ad alto rischio e l’esame umano sotto soglia oggi non è effettivo: chiediamo di decidere come usarlo fino agli adempimenti.'), nature: 'fact' },
    { text: mt('Il contratto con Altavela AI scade il 30 giugno 2027 e a novembre il servizio è stato sotto il livello promesso.'), nature: 'fact' },
    { text: mt('Servono circa 25 giornate interne per completare gli adempimenti di Selezione CV.'), nature: 'estimate' },
  ];
  addRequest({
    id: BRD.reqCv, reportId: q4.id, createdBy: U.laura, createdAt: '2026-11-27T10:00:00.000Z',
    question: mt('Selezione CV: confermare la classificazione ad alto rischio e decidere come usare il sistema fino al completamento degli adempimenti'),
    context: mt('Il sistema ordina le candidature e oggi esclude in automatico quelle sotto soglia. I dati di ottobre mostrano che l’esame umano delle esclusioni non è effettivo; c’è un incidente aperto sui titoli di studio esteri.'), contextNature: 'fact',
    alternatives: [
      { key: 'A', label: mt('Mantenere l’uso attuale e finanziare il piano degli adempimenti'), cost: mt('circa 25 giornate interne'), risksAccepted: mt('Esclusioni automatiche senza un esame umano effettivo fino a fine piano'), consequences: mt('Nessun cambiamento per HR; rischio legale e reputazionale finché il piano non è completo') },
      { key: 'B', label: mt('Sospendere lo scarto automatico dei candidati e usare il sistema solo per ordinare le candidature'), cost: mt('circa 3 giornate di configurazione'), risksAccepted: mt('Più carico per chi seleziona'), consequences: mt('Ogni candidatura è letta da una persona; il sistema resta utile per l’ordine') },
      { key: 'C', label: mt('Dismettere il sistema e tornare alla selezione manuale'), cost: mt('perdita dell’investimento'), risksAccepted: mt('Tempi di selezione più lunghi'), consequences: mt('Nessun rischio residuo dal sistema') },
    ],
    recommendation: { alternativeKey: 'B', rationale: mt('Toglie subito l’effetto sulle persone senza perdere il sistema; il piano degli adempimenti (A) prosegue in parallelo.') },
    resources: mt('circa 25 giornate interne per gli adempimenti, 3 per la configurazione'), resourcesNature: 'estimate',
    consequenceIfNotDecided: mt('Lo scarto automatico resta, con un controllo fatto da una persona che i dati di ottobre mostrano non reale.'), decideBy: '2026-12-22',
    links: [{ label: mt('Impiego Selezione CV'), href: `/sistemi/${SYS.selezioneCv}` }, { label: mt('Decisione: scarto automatico dei candidati'), href: `/sorveglianza/punti/${PT.cv01}` }],
    source: null,
  });
  addRequest({
    id: BRD.reqAltavela, reportId: q4.id, createdBy: U.laura, createdAt: '2026-11-27T11:00:00.000Z',
    question: mt('Rinnovo Altavela AI: come impostare il rinnovo del contratto in scadenza il 30 giugno 2027'),
    context: mt('Il fornitore serve SmartHub Assist. A novembre la disponibilità misurata da noi è stata 99,1% contro il 99,7% promesso; il fornitore dichiara 99,6%.'), contextNature: 'third_party',
    alternatives: [
      { key: 'A', label: mt('Rinnovare chiedendo un livello sulla qualità delle risposte e una prova di esportazione dei dati'), cost: mt('da negoziare'), risksAccepted: mt('Dipendenza dallo stesso fornitore'), consequences: mt('Contratto più tutelante; trattativa più lunga') },
      { key: 'B', label: mt('Valutare un’alternativa (Cirrolux Modelli, già in uso) prima di trattare'), cost: mt('circa 10 giornate interne'), risksAccepted: mt('Tempi stretti sul rinnovo'), consequences: mt('Più potere negoziale; serve una prova comparativa') },
      { key: 'C', label: mt('Rinnovare alle condizioni attuali'), cost: mt('invariato'), risksAccepted: mt('Livelli di servizio attuali'), consequences: mt('Nessun lavoro in più; i problemi di disponibilità restano') },
    ],
    recommendation: { alternativeKey: 'A', rationale: mt('A e B in parallelo: chiedere garanzie migliori avendo pronta un’alternativa credibile.') },
    resources: mt('circa 10 giornate interne'), resourcesNature: 'estimate', consequenceIfNotDecided: mt('Il contratto arriva a scadenza senza una posizione negoziale decisa.'), decideBy: '2027-03-31',
    links: [{ label: mt('Fornitore Altavela AI'), href: `/fornitori/${VEN.altavela}` }, { label: mt('Dossier di rinnovo'), href: `/fornitori/${VEN.altavela}/rinnovo` }],
    source: { type: 'vendor_renewal', id: CON.altavela, label: mt('Rinnovo Altavela AI') },
  });
  hist(q4, U.laura, 'board_report.created', mt('Bozza generata dai registri'), null, '2026-11-27T09:00:00.000Z');
  // inviato per la revisione: la revisione è l'attività del seed di Franco
  q4.status = 'in_review';
  q4.reviewerId = U.franco;
  q4.approverId = U.roberto;
  q4.reviewTaskId = BTASK.review;
  hist(q4, U.laura, 'board_report.submitted', mt('Inviato per la revisione a Franco Serra'), null, '2026-11-28T09:00:00.000Z');
  const review = db.tasks.get(BTASK.review);
  if (review) {
    Object.assign(review.detail, {
      category: 'board_report_review', title: mt('Rivedere la bozza della relazione al vertice'), summaryTitle: mt('Rivedere il report per la seduta del 22 dicembre'), context: mt('Relazione al vertice · seduta del 22 dicembre'),
      note: mt('2 decisioni richieste al vertice da confermare'), allowedActions: [], boardReportId: q4.id, requestedByName: 'Laura Conti',
      consequenceIfIgnored: mt('Se non decidi, il report arriva al vertice senza una seconda lettura o la seduta slitta.'),
    });
    review.waitingFor.add(U.laura);
  }

  /* Beta: presidio spento, report con il canarino */
  const beta = newReport({ id: BRD.beta, tenantId: BETA, meetingDate: '2026-12-15', plannedMeeting: true, periodFrom: '2026-07-01', periodTo: '2026-12-15', preparedBy: '20000000-0000-4000-8000-000000000101', createdAt: '2026-11-20T09:00:00.000Z' });
  addRequest({
    id: BRD.reqBeta, reportId: beta.id, createdBy: beta.preparedBy, question: mt('CANARY-BETA-91d2 — rinnovo del contratto del fornitore'), context: mt('Richiesta di prova per l’isolamento tra organizzazioni.'), contextNature: 'fact',
    alternatives: [{ key: 'A', label: mt('Rinnovare'), cost: null, risksAccepted: null, consequences: mt('Prosegue') }, { key: 'B', label: mt('Non rinnovare'), cost: null, risksAccepted: null, consequences: mt('Si cambia') }],
    recommendation: { alternativeKey: 'A', rationale: mt('Richiesta di prova CANARY-BETA-91d2') }, resources: mt('nessuna'), resourcesNature: 'fact', consequenceIfNotDecided: mt('Il contratto scade senza decisione.'), decideBy: '2026-12-15', links: [], source: null,
  });
  beta.prepareTaskId = makeTask({ id: BTASK.betaPrepare, tenantId: BETA, category: 'board_report', title: mt('Completare la relazione al vertice CANARY-BETA-91d2'), assigneeId: beta.preparedBy, dueDate: '2026-12-05', reportId: beta.id });
}
onReset.push(seed);
seed();

/* ---------- Rotte ---------- */

function guard(request: Request): User | Response {
  const u = requestUser(request);
  if (!u) return unauthorized();
  if (!isOn(u.tenantId)) return fail(409, 'MODULE_INACTIVE', mt('Il presidio Relazione al vertice non è attivo'), { module: MODULE });
  if (!READERS.includes(u.role)) return forbidden(mt('Le relazioni al vertice le leggono il CAIO, Compliance, l’auditor e il vertice'));
  return u;
}
/** Report di un'altra organizzazione o (per il vertice) non ancora emesso: 404, mai 403. */
function reportFor(u: User, id: string): Report | Response {
  const r = brdDb.reports.get(id);
  return r && canSee(u, r) ? r : notFound();
}
function requestFor(u: User, id: string): { q: Req; r: Report } | Response {
  const q = brdDb.requests.get(id);
  const r = q ? brdDb.reports.get(q.reportId) : undefined;
  return q && r && canSee(u, r) ? { q, r } : notFound();
}
const locked = (r: Report) => fail(409, 'REPORT_LOCKED', r.status === 'draft' ? mt('Il report non è modificabile') : mt('Il report è {status}: la versione inviata non cambia più', { status: lower(STATUS_LABEL[r.status]) }), { status: r.status });
const authorOnly = (u: User, r: Report) => (r.status !== 'draft' ? locked(r) : r.preparedBy !== u.id ? forbidden(mt('Modifica il report solo chi lo prepara')) : null);

export const boardHandlers = [
  http.get(`${API}/board/overview`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    return ok(overviewView(u));
  }),

  http.post(`${API}/board/reports`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (!PREPARERS.includes(u.role)) return forbidden(mt('Il report lo preparano il CAIO o Compliance'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const so = serverOwned(b);
    if (so) return so;
    const ex = extra(b, ['meetingDate', 'periodFrom', 'periodTo', 'plannedMeeting']);
    if (ex) return ex;
    if (!isDay(b.meetingDate) || b.meetingDate < today()) return badField('meetingDate', mt('Indica la data della seduta (da oggi in poi)'));
    if (!isDay(b.periodFrom) || !isDay(b.periodTo) || b.periodFrom > b.periodTo) return badField('periodTo', mt('Indica il periodo: la fine non può venire prima dell’inizio'));
    const dup = [...brdDb.reports.values()].find((r) => r.tenantId === u.tenantId && r.meetingDate === b.meetingDate);
    if (dup) return fail(409, 'REPORT_EXISTS', mt('C’è già un report per la seduta del {date}', { date: fmtDay(b.meetingDate, true) }), { reportId: dup.id });
    const planned = typeof b.plannedMeeting === 'boolean' ? b.plannedMeeting : CADENCE.plannedMeetings.includes(b.meetingDate);
    const r = newReport({ id: newId(), tenantId: u.tenantId, meetingDate: b.meetingDate, plannedMeeting: planned, periodFrom: b.periodFrom, periodTo: b.periodTo, preparedBy: u.id });
    hist(r, u.id, 'board_report.created', mt('Bozza generata dai registri'));
    r.prepareTaskId = makeTask({
      tenantId: u.tenantId, category: 'board_report', title: mt('Completare il report per la seduta del {date}: commenti e decisioni richieste', { date: fmtDay(r.meetingDate, true) }), summaryTitle: mt('Report del {date} da completare', { date: fmtDay(r.meetingDate) }),
      assigneeId: u.id, dueDate: addDays(r.meetingDate, -CADENCE.prepLeadDays) < today() ? today() : addDays(r.meetingDate, -CADENCE.prepLeadDays), reportId: r.id,
    });
    return ok({ report: reportView(r, u) }, 201);
  }),

  http.get(`${API}/board/reports/:id`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const r = reportFor(u, String(params.id));
    if (r instanceof Response) return r;
    return ok(reportView(r, u));
  }),

  http.patch(`${API}/board/reports/:id`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const r = reportFor(u, String(params.id));
    if (r instanceof Response) return r;
    const no = authorOnly(u, r);
    if (no) return no;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const so = serverOwned(b);
    if (so) return so;
    const ex = extra(b, ['meetingDate', 'periodFrom', 'periodTo', 'plannedMeeting']);
    if (ex) return ex;
    const next = { meetingDate: b.meetingDate ?? r.meetingDate, periodFrom: b.periodFrom ?? r.periodFrom, periodTo: b.periodTo ?? r.periodTo };
    if (!isDay(next.meetingDate) || next.meetingDate < today()) return badField('meetingDate', mt('Indica la data della seduta (da oggi in poi)'));
    if (!isDay(next.periodFrom) || !isDay(next.periodTo) || next.periodFrom > next.periodTo) return badField('periodTo', mt('Indica il periodo: la fine non può venire prima dell’inizio'));
    if ([...brdDb.reports.values()].some((x) => x.id !== r.id && x.tenantId === r.tenantId && x.meetingDate === next.meetingDate)) return fail(409, 'REPORT_EXISTS', mt('C’è già un report per la seduta del {date}', { date: fmtDay(next.meetingDate, true) }), { reportId: [...brdDb.reports.values()].find((x) => x.id !== r.id && x.tenantId === r.tenantId && x.meetingDate === next.meetingDate)!.id });
    Object.assign(r, next, typeof b.plannedMeeting === 'boolean' ? { plannedMeeting: b.plannedMeeting } : {});
    r.dataCutoffAt = nowIso();
    r.generation += 1;
    r.sections = buildSections(r, r.dataCutoffAt);
    hist(r, u.id, 'board_report.period_changed', mt('Periodo dal {from} al {to}, seduta del {date}: dati aggiornati', { from: fmtDay(r.periodFrom, true), to: fmtDay(r.periodTo, true), date: fmtDay(r.meetingDate, true) }));
    return ok(reportView(r, u));
  }),

  http.post(`${API}/board/reports/:id/regenerate`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const r = reportFor(u, String(params.id));
    if (r instanceof Response) return r;
    const no = authorOnly(u, r);
    if (no) return no;
    r.dataCutoffAt = nowIso();
    r.generation += 1;
    r.sections = buildSections(r, r.dataCutoffAt);
    hist(r, u.id, 'board_report.regenerated', mt('Dati aggiornati dai registri (generazione {n}); la fotografia precedente non si conserva', { n: r.generation }));
    return ok(reportView(r, u));
  }),

  http.put(`${API}/board/reports/:id/notes`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const r = reportFor(u, String(params.id));
    if (r instanceof Response) return r;
    const no = authorOnly(u, r);
    if (no) return no;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const so = serverOwned(b);
    if (so) return so;
    const ex = extra(b, ['authorNotes', 'keyMessages']);
    if (ex) return ex;
    const notes: Report['notes'] = {};
    const keys = r.sections.map((s) => s.key);
    for (const [i, n] of (Array.isArray(b.authorNotes) ? b.authorNotes : []).entries()) {
      if (!n || typeof n !== 'object' || Object.keys(n).some((k) => !['sectionKey', 'text', 'nature'].includes(k))) return badField(`authorNotes[${i}]`, mt('Commento non valido'));
      if (!keys.includes(n.sectionKey)) return badField(`authorNotes[${i}].sectionKey`, mt('Sezione inesistente'));
      if (!isText(n.text, 1, 2000)) continue;
      if (!NATURE_LABEL[n.nature]) return badField(`authorNotes[${i}].nature`, mt('Indica se il commento è un fatto, una stima, una dichiarazione di terzi o un’opinione'), { sectionKey: n.sectionKey });
      notes[n.sectionKey] = { text: n.text.trim(), nature: n.nature };
    }
    const msgs = (Array.isArray(b.keyMessages) ? b.keyMessages : []).filter((k: Json) => k && isText(k.text));
    if (msgs.length > MAX_KEY_MESSAGES) return badField('keyMessages', mt('Al massimo {n} messaggi chiave: chi legge ha poco tempo', { n: MAX_KEY_MESSAGES }));
    for (const [i, k] of msgs.entries()) {
      if (Object.keys(k).some((x) => !['text', 'nature'].includes(x))) return badField(`keyMessages[${i}]`, mt('Messaggio non valido'));
      if (!isText(k.text, 10, 400)) return badField(`keyMessages[${i}].text`, mt('Ogni messaggio chiave ha da 10 a 400 caratteri'));
      if (!NATURE_LABEL[k.nature]) return badField(`keyMessages[${i}].nature`, mt('Indica se il messaggio è un fatto, una stima, una dichiarazione di terzi o un’opinione'));
    }
    r.notes = notes;
    r.keyMessages = msgs.map((k: Json) => ({ text: k.text.trim(), nature: k.nature }));
    hist(r, u.id, 'board_report.notes_saved', `${mt('Commenti salvati:')} ${mtp('{count} sezione commentata|{count} sezioni commentate', Object.keys(notes).length)}, ${mtp('{count} messaggio chiave|{count} messaggi chiave', r.keyMessages.length)}`);
    return ok(reportView(r, u));
  }),

  http.post(`${API}/board/reports/:id/requests`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const r = reportFor(u, String(params.id));
    if (r instanceof Response) return r;
    const no = authorOnly(u, r);
    if (no) return no;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const p = parseRequest(b, r);
    if ('error' in p) return p.error;
    const q = addRequest({ ...(p.ok as Json), links: p.ok.links ?? [], source: null, id: newId(), reportId: r.id, createdBy: u.id });
    hist(r, u.id, 'board_request.added', mt('Decisione richiesta aggiunta: «{question}»', { question: q.question }));
    return ok({ request: requestView(q, r, u), report: reportView(r, u) }, 201);
  }),

  http.post(`${API}/board/requests/from-source`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const so0 = serverOwned(b);
    if (so0) return so0;
    const ex = extra(b, ['sourceType', 'sourceId', 'reportId']);
    if (ex) return ex;
    const r = reportFor(u, String(b.reportId ?? ''));
    if (r instanceof Response) return r;
    const no = authorOnly(u, r);
    if (no) return no;
    if (requestsOf(r).some((q) => q.source?.type === b.sourceType && q.source?.id === b.sourceId)) return fail(409, 'REQUEST_EXISTS', mt('Questa decisione è già tra quelle richieste'));
    const q = requestFromSource(r, String(b.sourceType), String(b.sourceId), u.id);
    if (q instanceof Response) return q;
    brdDb.requests.set(q.id, q);
    hist(r, u.id, 'board_request.added', mt('Decisione richiesta proposta dalla piattaforma: «{source}»', { source: q.source?.label }));
    return ok({ request: requestView(q, r, u), report: reportView(r, u) }, 201);
  }),

  http.patch(`${API}/board/requests/:id`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const x = requestFor(u, String(params.id));
    if (x instanceof Response) return x;
    const no = authorOnly(u, x.r);
    if (no) return no;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const p = parseRequest(b, x.r, true);
    if ('error' in p) return p.error;
    Object.assign(x.q, p.ok);
    if (x.q.recommendation && !x.q.alternatives.some((a) => a.key === x.q.recommendation!.alternativeKey)) x.q.recommendation = null;
    hist(x.r, u.id, 'board_request.updated', mt('Decisione richiesta modificata: «{question}»', { question: x.q.question }));
    return ok({ request: requestView(x.q, x.r, u), report: reportView(x.r, u) });
  }),

  http.delete(`${API}/board/requests/:id`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const x = requestFor(u, String(params.id));
    if (x instanceof Response) return x;
    const no = authorOnly(u, x.r);
    if (no) return no;
    brdDb.requests.delete(x.q.id);
    hist(x.r, u.id, 'board_request.withdrawn', mt('Decisione richiesta tolta: «{question}»', { question: x.q.question }));
    return new HttpResponse(null, { status: 204 });
  }),

  http.post(`${API}/board/reports/:id/submit`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const r = reportFor(u, String(params.id));
    if (r instanceof Response) return r;
    const no = authorOnly(u, r);
    if (no) return no;
    const unmet = checksOf(r).filter((c) => !c.satisfied);
    if (unmet.length) return fail(409, 'GATE_NOT_SATISFIED', mt('Il report non è ancora pronto per la revisione'), { unmet: unmet.map((c) => ({ key: c.key, label: c.label, detail: c.detail })) });
    const reviewer = reviewerFor(r);
    if (!reviewer) return fail(409, 'NO_REVIEWER', mt('Serve un’altra persona (CAIO o Compliance) che riveda il report: chi prepara non lo rivede'));
    r.status = 'in_review';
    r.reviewerId = reviewer.id;
    r.approverId = approverFor(r)?.id ?? null;
    r.returned = null;
    closeTask(r.prepareTaskId);
    r.reviewTaskId = makeTask({
      tenantId: r.tenantId, category: 'board_report_review', title: mt('Rivedere la bozza della relazione al vertice'), summaryTitle: mt('Rivedere il report per la seduta del {date}', { date: fmtDay(r.meetingDate) }), assigneeId: reviewer.id,
      dueDate: addDays(r.meetingDate, -4) < today() ? today() : addDays(r.meetingDate, -4), reportId: r.id, waitingFor: [u.id], note: mtp('{count} decisione richiesta al vertice da confermare|{count} decisioni richieste al vertice da confermare', requestsOf(r).length),
      consequenceIfIgnored: mt('Se non decidi, il report arriva al vertice senza una seconda lettura o la seduta slitta.'),
    });
    hist(r, u.id, 'board_report.submitted', mt('Inviato per la revisione a {name}', { name: reviewer.name }));
    return ok(reportView(r, u));
  }),

  http.post(`${API}/board/reports/:id/review`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const r = reportFor(u, String(params.id));
    if (r instanceof Response) return r;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const so0 = serverOwned(b);
    if (so0) return so0;
    const ex = extra(b, ['decision', 'rationale']);
    if (ex) return ex;
    if (r.status !== 'in_review') return fail(409, 'REPORT_STATE_CHANGED', mt('Il report non è in revisione'));
    if (u.id === r.preparedBy) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi prepara il report non lo rivede'), { rule: 'SoD-BRD-1' });
    if (u.id !== r.reviewerId) return forbidden(mt('La revisione tocca a un’altra persona'));
    const rationale = typeof b.rationale === 'string' ? b.rationale.trim() : '';
    if (b.decision === 'return') {
      if (rationale.length < 10) return badField('rationale', mt('Scrivi che cosa va corretto (almeno 10 caratteri)'));
      r.status = 'draft';
      r.returned = { note: rationale, by: u.id, at: nowIso() };
      closeTask(r.reviewTaskId, 'request_integration');
      r.prepareTaskId = makeTask({ tenantId: r.tenantId, category: 'board_report', title: mt('Correggere il report per la seduta del {date}', { date: fmtDay(r.meetingDate, true) }), summaryTitle: mt('Report del {date} rimandato', { date: fmtDay(r.meetingDate) }), assigneeId: r.preparedBy, dueDate: addDays(r.meetingDate, -6) < today() ? today() : addDays(r.meetingDate, -6), reportId: r.id, note: mt('Rimandato da {name}: {rationale}', { name: u.name, rationale }) });
      hist(r, u.id, 'board_report.returned', mt('Rimandato a chi lo prepara con osservazioni'), rationale);
      return ok(reportView(r, u));
    }
    if (b.decision !== 'issue') return badField('decision', mt('Scegli: inviare al vertice o rimandare'));
    const unmet = checksOf(r).filter((c) => !c.satisfied);
    if (unmet.length) return fail(409, 'GATE_NOT_SATISFIED', mt('Il report non è completo'), { unmet: unmet.map((c) => ({ key: c.key, label: c.label, detail: c.detail })) });
    const approver = approverFor(r);
    if (!approver) return fail(409, 'NO_APPROVER', mt('Manca chi decide in seduta: il vertice, o un CAIO diverso da chi ha preparato'));
    const at = nowIso();
    // versione emessa: la fotografia di sezioni, commenti e richieste non cambia più (impronta SHA-256)
    const snapshot = JSON.stringify({ id: r.id, meetingDate: r.meetingDate, periodFrom: r.periodFrom, periodTo: r.periodTo, dataCutoffAt: r.dataCutoffAt, sections: r.sections, notes: r.notes, keyMessages: r.keyMessages, requests: requestsOf(r).map((q) => ({ ...q, status: undefined, outcome: undefined })) });
    r.version = { number: (r.version?.number ?? 0) + 1, issuedAt: at, issuedBy: u.id, contentHash: await sha256(snapshot), dataCutoffAt: r.dataCutoffAt };
    r.status = 'issued';
    r.reviewNote = rationale || null;
    r.approverId = approver.id;
    closeTask(r.reviewTaskId, 'approve');
    const open = requestsOf(r);
    r.meetingTaskId = makeTask({
      tenantId: r.tenantId, kind: 'action', category: 'board_meeting', title: mt('Decisioni della seduta del {date}', { date: fmtDay(r.meetingDate, true) }), summaryTitle: mtp('{count} decisione per la seduta del {date}|{count} decisioni per la seduta del {date}', open.length, { date: fmtDay(r.meetingDate) }),
      assigneeId: approver.id, dueDate: addDays(r.meetingDate, 2), reportId: r.id, waitingFor: [r.preparedBy, u.id], note: open.map((q) => q.question.split(/[:—]/)[0].trim()).join(' · '),
      consequenceIfIgnored: mt('Se non registri le decisioni, le richieste restano aperte e la seduta non conta come tenuta.'),
    });
    hist(r, u.id, 'board_report.issued', mt('Inviato al vertice: versione {n} del {date}, dati al {cutoff}', { n: r.version.number, date: fmtDay(at, true), cutoff: fmtDay(r.dataCutoffAt, true) }), rationale || null, at);
    return ok(reportView(r, u));
  }),

  http.post(`${API}/board/requests/:id/outcome`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const x = requestFor(u, String(params.id));
    if (x instanceof Response) return x;
    const { q, r } = x;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const so = serverOwned(b, ['outcome']);
    if (so) return so;
    const ex = extra(b, ['outcome', 'chosenAlternative', 'rationale', 'actions']);
    if (ex) return ex;
    if (r.status !== 'issued') return fail(409, 'REPORT_STATE_CHANGED', r.status === 'approved' ? mt('La seduta è chiusa: il report è approvato') : mt('Il report non è ancora stato inviato al vertice'));
    if (u.id === r.preparedBy) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha preparato il report non registra le decisioni della seduta'), { rule: 'SoD-BRD-2' });
    if (u.id !== r.approverId) return forbidden(mt('Le decisioni della seduta le registra il vertice'));
    if (q.status === 'decided') return fail(409, 'REQUEST_DECIDED', mt('Questa richiesta è già decisa'));
    const rationale = typeof b.rationale === 'string' ? b.rationale.trim() : '';
    if (rationale.length < 10) return badField('rationale', mt('Scrivi in breve il motivo (almeno 10 caratteri)'));
    if (b.outcome === 'deferred') {
      if (q.deferrals + 1 >= DEFERRAL_LIMIT) return fail(409, 'DEFERRAL_LIMIT_REACHED', mt('Terzo rinvio: serve un riesame della richiesta, non un altro rinvio'), { deferrals: q.deferrals });
      q.deferrals += 1;
      q.status = 'deferred';
      q.outcome = { outcome: 'deferred', chosenAlternative: null, rationale, by: u.id, at: nowIso(), actionIds: [] };
      hist(r, u.id, 'board_request.deferred', `Rinviata: «${q.question}» (rinvio ${q.deferrals})`, rationale);
      return ok({ request: requestView(q, r, u), report: reportView(r, u) });
    }
    if (b.outcome !== 'decided') return badField('outcome', mt('Scegli un’alternativa o rinvia'));
    const alt = q.alternatives.find((a) => a.key === b.chosenAlternative);
    if (!alt) return badField('chosenAlternative', mt('Scegli una delle alternative'));
    const actions = Array.isArray(b.actions) ? b.actions : [];
    if (actions.length > 3) return badField('actions', mt('Al massimo tre azioni per decisione'));
    for (const [i, a] of actions.entries()) {
      if (!a || typeof a !== 'object' || Object.keys(a).some((k) => !['title', 'ownerId', 'dueDate', 'closureCriterion', 'expectedEvidence', 'verifierId'].includes(k))) return badField(`actions[${i}]`, mt('Azione non valida'));
      const owner = userById(a.ownerId);
      const verifier = userById(a.verifierId);
      if (!isText(a.title, 5, 200)) return badField(`actions[${i}].title`, mt('Scrivi che cosa deve succedere'));
      if (!owner || owner.tenantId !== u.tenantId || ['board', 'auditor'].includes(owner.role)) return badField(`actions[${i}].ownerId`, mt('Indica chi ne è responsabile'));
      if (!verifier || verifier.tenantId !== u.tenantId || !['caio', 'compliance', 'auditor'].includes(verifier.role)) return badField(`actions[${i}].verifierId`, mt('Indica chi verifica la chiusura (CAIO, Compliance o auditor)'));
      if (verifier.id === owner.id) return badField(`actions[${i}].verifierId`, mt('Chi verifica non può essere chi esegue'), { rule: 'SoD-4' });
      if (!isDay(a.dueDate) || a.dueDate < today()) return badField(`actions[${i}].dueDate`, mt('Indica una scadenza da oggi in poi'));
      if (!isText(a.closureCriterion, 10)) return badField(`actions[${i}].closureCriterion`, mt('Scrivi il criterio di chiusura (almeno 10 caratteri)'));
    }
    const systemId = q.links.map((l) => /^\/sistemi\/([^/]+)$/.exec(l.href)?.[1]).find(Boolean) ?? null;
    const ids = actions.map((a: Json) =>
      createBoardResolutionAction({ tenantId: r.tenantId, originId: r.id, systemId, title: a.title.trim(), ownerId: a.ownerId, verifierId: a.verifierId, dueDate: a.dueDate, closureCriterion: a.closureCriterion.trim(), expectedEvidence: isText(a.expectedEvidence) ? a.expectedEvidence.trim() : mt('Prova della chiusura'), createdBy: u.id }).id,
    );
    q.status = 'decided';
    q.outcome = { outcome: 'decided', chosenAlternative: alt.key, rationale, by: u.id, at: nowIso(), actionIds: ids };
    hist(r, u.id, 'board_request.decided', `${mt('Decisa: «{question}» → {key}.', { question: q.question, key: alt.key })} ${alt.label}${ids.length ? `; ${mtp('{count} azione deliberata|{count} azioni deliberate', ids.length)}` : ''}`, rationale);
    return ok({ request: requestView(q, r, u), report: reportView(r, u) });
  }),

  http.post(`${API}/board/reports/:id/approve`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const r = reportFor(u, String(params.id));
    if (r instanceof Response) return r;
    const b = (await body(request)) ?? {};
    const so0 = serverOwned(b);
    if (so0) return so0;
    const ex = extra(b, ['note']);
    if (ex) return ex;
    if (r.status !== 'issued') return fail(409, 'REPORT_STATE_CHANGED', mt('Il report non è in attesa di approvazione'));
    if (u.id === r.preparedBy) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha preparato il report non lo approva'), { rule: 'SoD-BRD-2' });
    if (u.id !== r.approverId) return forbidden(mt('Il report lo approva il vertice'));
    const open = requestsOf(r).filter((q) => q.status === 'open');
    if (open.length) return fail(409, 'GATE_NOT_SATISFIED', mt('Prima ogni richiesta deve avere un esito'), { unmet: [{ key: 'all_requests_outcome', label: mt('Ogni richiesta è decisa o rinviata con motivo'), detail: open.map((q) => q.question.split(/[:—]/)[0].trim()).join('; ') }] });
    r.status = 'approved';
    r.approvedAt = nowIso();
    r.approvedBy = u.id;
    r.approvalNote = isText(b.note) ? String(b.note).trim() : null;
    closeTask(r.meetingTaskId, 'approve');
    hist(r, u.id, 'board_report.approved', mt('Approvato dal vertice: versione {n}', { n: r.version?.number ?? 1 }), r.approvalNote);
    return ok(reportView(r, u));
  }),
];
