/**
 * Sorveglianza umana: viste di lettura (S.4), calcolate sul server per chi guarda. Nessun dato di singoli revisori
 * nei numeri mensili: solo aggregati per mese e per punto decisionale.
 */
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Principal } from '../auth/types.js';
import type { Executor } from '../db/client.js';
import { auditEvents, tasks } from '../db/schema.js';
import { actions } from '../db/schema-mvp2.js';
import { decisionPointVersions, oversightDocuments, oversightSettings, type AssessmentRow, type BasisRow, type PointRow } from '../db/schema-oversight.js';
import { ACTION_STATUS_LABELS } from '../actions/service.js';
import { addDays, iso } from '../util/dates.js';
import {
  activeBases,
  basisFor,
  canSeePoint,
  canDesign,
  canSeeSystem,
  FULL_READERS,
  has,
  loadSettings,
  loadStates,
  PERMS,
  permissionsOf,
  pointsOfTenant,
  requiredBecause,
  tenantSystems,
  tenantUsers,
  type SystemRow,
} from './data.js';
import {
  CATEGORY_LABEL,
  cap,
  capacityOf,
  capacityWarnings,
  CONDITIONS,
  fmtDay,
  hasAlarm,
  indicatorOf,
  isActiveAssignment,
  lastClosedPeriod,
  latestSignals,
  metricFor,
  MODEL_LABEL,
  monthName,
  monthYear,
  NUM_WORD,
  operatingOf,
  ovToday,
  proposalOf,
  publicSignal,
  recommendedModel,
  referencePeriod,
  REQUIRED_LABEL,
  resultsOf,
  reviewersOk,
  ROLE_LABEL,
  SETUP_CATEGORIES,
  SETUP_STEPS,
  signalsOf,
  STATUS_LABEL,
  STEP_OF_CATEGORY,
  strict,
  THRESHOLDS_NOTE,
  PURPOSE_STATEMENT,
  uploadDue,
  WORKFLOW_NAME,
  WORKFLOW_TYPE,
  type PointState,
  type Thresholds,
} from './rules.js';
import { OVERSIGHT_NEXT } from '../domain/task-texts.js';

type TaskRow = typeof tasks.$inferSelect;
type ActionRow = typeof actions.$inferSelect;
type Json = Record<string, unknown>;

/** T-199: la verifica anticipata si riconosce dalla classificazione immutabile, mai dal titolo. */
const isEarly = (a: Pick<ActionRow, 'dutyKind'>) => a.dutyKind === 'early_verification';

/** Tutto ciò che serve alle viste di un tenant, letto una volta per richiesta. */
export type World = {
  day: string;
  thresholds: Thresholds;
  thresholdsSource: 'default' | 'tenant';
  policy: Set<string>;
  systems: Map<string, SystemRow>;
  names: Map<string, string>;
  /** T-191: persone disattivate (un loro incarico non conta come revisore attivo). */
  inactive: Set<string>;
  points: PointRow[];
  states: Map<string, PointState>;
  openTasks: TaskRow[];
  actions: ActionRow[];
  bases: BasisRow[];
  /** Verifiche indipendenti (V.7): verifica avviata da una verifica anticipata (id dell'azione → id della verifica). */
  engagementByEarly: Map<string, string>;
};

export async function loadWorld(db: Executor, tenantId: string): Promise<World> {
  const settings = await loadSettings(db, tenantId);
  const systems = await tenantSystems(db, tenantId);
  const users = await tenantUsers(db, tenantId);
  const points = await pointsOfTenant(db, tenantId);
  const states = await loadStates(db, tenantId, points);
  const openTasks = points.length
    ? await db
        .select()
        .from(tasks)
        .where(and(eq(tasks.tenantId, tenantId), eq(tasks.subjectType, 'decision_point'), eq(tasks.status, 'open')))
        .orderBy(asc(tasks.createdAt), asc(tasks.id))
    : [];
  const acts = points.length ? await db.select().from(actions).where(and(eq(actions.tenantId, tenantId), eq(actions.originType, 'oversight'))).orderBy(asc(actions.createdAt), asc(actions.id)) : [];
  return {
    day: ovToday(),
    thresholds: settings.thresholds,
    thresholdsSource: settings.source,
    policy: settings.policySystemIds,
    systems: new Map(systems.map((s) => [s.id, s])),
    names: new Map(users.map((u) => [u.id, u.name])),
    inactive: new Set(users.filter((u) => !u.active).map((u) => u.id)),
    points,
    states,
    openTasks,
    actions: acts,
    bases: await activeBases(db, tenantId),
    engagementByEarly: await engagementsByEarly(db, tenantId),
  };
}

/** Solo a presidio «Verifiche indipendenti» attivo: a presidio spento il collegamento non compare. */
async function engagementsByEarly(db: Executor, tenantId: string): Promise<Map<string, string>> {
  const { activeModules } = await import('../domain/modules.js');
  if (!(await activeModules(db, tenantId)).has('assurance')) return new Map();
  const { auditEngagements } = await import('../db/schema-assurance.js');
  const rows = await db.select({ id: auditEngagements.id, originRef: auditEngagements.originRef, status: auditEngagements.status }).from(auditEngagements).where(eq(auditEngagements.tenantId, tenantId));
  // T-189: una verifica annullata non conta — la verifica anticipata torna «da fare»
  return new Map(rows.filter((r) => r.originRef && r.status !== 'cancelled').map((r) => [r.originRef!, r.id]));
}

const nameOf = (w: World, id: string | null | undefined) => (id ? w.names.get(id) ?? null : null);
const sysName = (w: World, id: string) => w.systems.get(id)?.name ?? null;
const ownerOf = (w: World, systemId: string) => w.systems.get(systemId)?.ownerId ?? null;
const pointsOfSystem = (w: World, systemId: string) => w.points.filter((p) => p.systemId === systemId && p.status !== 'retired');
const tasksOfPoint = (w: World, pointId: string) => w.openTasks.filter((t) => t.subjectId === pointId);
const stateOf = (w: World, p: PointRow) => w.states.get(p.id)!;
// T-191: l'incarico di una persona disattivata non conta (anche prima che il ricalcolo lo chiuda)
const liveState = (w: World, p: PointRow) => {
  const s = stateOf(w, p);
  return s.assignments.some((a) => w.inactive.has(a.userId)) ? { ...s, assignments: s.assignments.filter((a) => !w.inactive.has(a.userId)) } : s;
};
const operating = (w: World, p: PointRow) => operatingOf(liveState(w, p), w.thresholds, w.day);
const alarmOf = (w: World, p: PointRow) => hasAlarm(stateOf(w, p), w.thresholds);
const earlyOf = (w: World, pointId: string, statuses = ['open']) => w.actions.find((a) => a.originId === pointId && isEarly(a) && statuses.includes(a.status));
const requiredOf = (w: World, s: SystemRow) => requiredBecause(s, w.policy);

export function visibleSystems(w: World, u: Principal): SystemRow[] {
  return [...w.systems.values()].filter((s) => requiredOf(w, s) && canSeeSystem(u, s)).sort((a, b) => a.code.localeCompare(b.code));
}

/* ---------------------------------------------------------------- percorso */

export function workflowOf(p: Pick<PointRow, 'id' | 'step' | 'proposerId'>, names?: Map<string, string>) {
  if (!p.step) return null;
  const idx = SETUP_STEPS.findIndex(([k]) => k === p.step);
  return {
    id: p.id,
    type: WORKFLOW_TYPE,
    name: WORKFLOW_NAME,
    status: 'active',
    startedAt: null,
    startedByName: names?.get(p.proposerId) ?? null,
    currentStep: idx + 1,
    totalSteps: SETUP_STEPS.length,
    steps: SETUP_STEPS.map(([key, label], i) => ({ n: i + 1, key, label, state: i < idx ? 'done' : i === idx ? 'current' : 'todo' })),
    blockers: [],
  };
}

/** Campi di percorso delle attività del presidio in `GET /tasks` (S.7): passo dell'attività, 4 passi. */
export function oversightTaskFields(t: Pick<TaskRow, 'category' | 'subjectType' | 'subjectId'>) {
  if (t.subjectType !== 'decision_point') return null;
  const step = STEP_OF_CATEGORY[t.category];
  const idx = step ? SETUP_STEPS.findIndex(([k]) => k === step) : -1;
  return {
    decisionPointId: t.subjectId,
    workflowId: idx >= 0 ? t.subjectId : null,
    workflowType: idx >= 0 ? WORKFLOW_TYPE : null,
    currentStep: idx >= 0 ? idx + 1 : null,
    totalSteps: idx >= 0 ? SETUP_STEPS.length : null,
    stepLabel: idx >= 0 ? SETUP_STEPS[idx][1] : null,
  };
}

/* ---------------------------------------------------------------- prossimo passo (S.4) */

/** T-190: motivo dell'approvazione affidata al vertice (dal fatto dell'attività), o null. */
const boardReasonOf = (t: Pick<TaskRow, 'facts'>) => t.facts.find((f) => f.raw === 'board_fallback')?.value.replace(/^Il vertice, come approvatore di riserva: /, '') ?? null;

const PRIORITY = ['oversight_approval', 'oversight_assessment', 'oversight_design', 'oversight_identify', 'oversight_alarm', 'oversight_metrics'];
type NextStep = { heading: string; sentence: string; dueDate: string | null; primaryAction: Json | null };

function nextStepFor(w: World, u: Principal, p: PointRow, only?: TaskRow): NextStep {
  const s = stateOf(w, p);
  const mine =
    only ??
    tasksOfPoint(w, p.id)
      .filter((t) => t.assigneeId === u.userId)
      .sort((a, b) => PRIORITY.indexOf(a.category) - PRIORITY.indexOf(b.category))[0];
  const sys = sysName(w, p.systemId) ?? '';
  const act = (kind: string, label: string, extra: Json = {}) => ({ kind, label, pointId: p.id, systemId: p.systemId, taskId: null, actionId: null, period: null, ...extra });
  if (mine) {
    if (mine.category === 'oversight_identify') {
      return { heading: 'Conferma che cosa si decide', sentence: `«${p.name}»: controlla la descrizione e conferma la categoria proposta. Poi si passa a come si controlla.`, primaryAction: act('open_step', 'Conferma la categoria', { taskId: mine.id }), dueDate: mine.dueDate };
    }
    if (mine.category === 'oversight_design') {
      return {
        heading: 'Scegli come si controlla',
        sentence: strict(p.category)
          ? `Per «${p.name}» (categoria ${p.category}) ogni caso va esaminato prima dell’effetto: indica chi lo fa e chi può sospendere.`
          : `Scegli come una persona controlla «${p.name}»: indica chi esamina e chi può sospendere.`,
        primaryAction: act('open_step', 'Completa il controllo', { taskId: mine.id }),
        dueDate: mine.dueDate,
      };
    }
    if (mine.category === 'oversight_assessment') {
      return { heading: 'Tocca a te: verificare le quattro condizioni', sentence: `${p.name}, ${sys}: competenza, autorità, tempo e tracciatura.`, primaryAction: act('open_step', 'Verifica', { taskId: mine.id }), dueDate: mine.dueDate };
    }
    if (mine.category === 'oversight_approval' && mine.facts.some((f) => f.raw === 'approver_missing')) {
      // T-180/T-190: nessuna persona ammessa ad approvare, nemmeno nel vertice; il CAIO custodisce l'attività e può solo
      // rimandarla. Il rimando non libera chi ha già progettato o verificato: serve una persona ammessa.
      const who = strict(p.category) ? 'un altro CAIO' : 'una persona di Compliance o un altro CAIO';
      const owner = ownerOf(w, p.systemId) === u.userId;
      return {
        heading: 'Manca chi approva questo controllo',
        sentence: owner
          ? `«${p.name}»: sei responsabile dell’impiego e non puoi approvarlo, e nessun membro del vertice è ammesso. Puoi solo rimandarlo alla progettazione. Per approvare serve una persona ammessa (${who}, o un membro del vertice che non abbia progettato né verificato il controllo), oppure affida l’impiego a un altro responsabile: l’approvazione passerà da sola alla persona ammessa.`
          : `«${p.name}»: hai progettato o verificato il controllo e nessun membro del vertice è ammesso. Puoi solo rimandarlo alla progettazione, ma resterai escluso anche nel giro nuovo: per approvare serve una persona ammessa (${who}, o un membro del vertice che non abbia progettato né verificato il controllo). Appena c’è, l’approvazione passa a lei da sola.`,
        // le stesse azioni che il server accetta (CUSTODIAN_ACTIONS): solo il rimando alla progettazione
        primaryAction: act('open_decision', 'Rimanda alla progettazione', { taskId: mine.id }),
        dueDate: mine.dueDate,
      };
    }
    const boardWhy = mine.category === 'oversight_approval' ? boardReasonOf(mine) : null;
    if (boardWhy) {
      // T-190: il vertice approva come approvatore di riserva; la frase dice perché
      return {
        heading: 'Tocca a te: approvare il controllo umano, come vertice',
        sentence: `Approva il vertice perché ${boardWhy}. Trovi nel riepilogo ciò che serve a decidere: categoria, come si controlla, revisori e le quattro condizioni verificate.`,
        primaryAction: act('open_decision', 'Apri la decisione', { taskId: mine.id }),
        dueDate: mine.dueDate,
      };
    }
    if (mine.category === 'oversight_approval') {
      const res = resultsOf(s.assessment);
      const sat = res.filter((x) => x === 'satisfied').length;
      const part = res.filter((x) => x === 'partial').length;
      const no = res.filter((x) => x === 'not_satisfied').length;
      const sentence = no
        ? `${cap(NUM_WORD[no])} ${no === 1 ? 'condizione non soddisfatta' : 'condizioni non soddisfatte'}: non si può approvare finché non è corretta. Puoi rimandare alla progettazione o non approvare.`
        : part
          ? `${cap(NUM_WORD[sat])} ${sat === 1 ? 'condizione soddisfatta' : 'condizioni soddisfatte'}, ${NUM_WORD[part]} in parte: possono diventare azioni con scadenza.`
          : 'Le quattro condizioni sono soddisfatte.';
      return { heading: 'Tocca a te: approvare il controllo umano', sentence, primaryAction: act('open_decision', 'Apri la decisione', { taskId: mine.id }), dueDate: mine.dueDate };
    }
    if (mine.category === 'oversight_alarm') {
      const sig = latestSignals(s, w.thresholds).find((x) => x.level === 'alarm');
      const m = s.periods[0];
      const sentence =
        sig?.key === 'review_time' && m
          ? `Il tempo mediano è ${m.medianReviewSeconds?.ordinary} secondi contro un minimo previsto di ${p.minReviewSeconds?.ordinary} secondi. Valuta se sospendere «${p.name}» finché non si verifica.`
          : `${sig?.sentence ?? 'Un segnale è in allarme.'} Valuta se sospendere «${p.name}» finché non si verifica.`;
      return { heading: sig?.key === 'review_time' ? 'Valuta l’allarme: esame troppo rapido' : 'Valuta l’allarme sulla sorveglianza', sentence, primaryAction: act('open_task', 'Registra la tua valutazione', { taskId: mine.id }), dueDate: mine.dueDate };
    }
    if (mine.category === 'oversight_metrics') {
      const period = mine.facts.find((f) => f.raw)?.raw ?? lastClosedPeriod(w.day);
      return { heading: `Carica i dati di ${monthName(period)}`, sentence: `Entro il ${fmtDay(mine.dueDate)}. Bastano cinque numeri.`, primaryAction: act('record_metrics', 'Carica i dati', { taskId: mine.id, period }), dueDate: mine.dueDate };
    }
  }
  const early = earlyOf(w, p.id);
  if (early && early.ownerId === u.userId) {
    const engagementId = w.engagementByEarly.get(early.id) ?? null;
    return engagementId
      ? { heading: 'Verifica anticipata in corso', sentence: `Allarme su ${sys}: la verifica dell’effettività si svolge in «Verifiche indipendenti», entro il ${fmtDay(early.dueDate)}.`, primaryAction: act('open_engagement', 'Apri la verifica', { actionId: early.id, engagementId }), dueDate: early.dueDate }
      : { heading: 'Verifica anticipata richiesta', sentence: `Allarme su ${sys}: verifica che l’esame sia effettivo entro il ${fmtDay(early.dueDate)}.`, primaryAction: act('open_action', 'Apri la verifica', { actionId: early.id }), dueDate: early.dueDate };
  }
  if (p.step) {
    const t = tasksOfPoint(w, p.id).find((x) => SETUP_CATEGORIES.includes(x.category));
    const who = nameOf(w, t?.assigneeId);
    const stepLabel = SETUP_STEPS.find(([k]) => k === p.step)?.[1] ?? '';
    // sorv-0.2.1: CAIO e Compliance possono correggere descrizione e progetto (canEditIdentify/canEditDesign), ma il
    // passo resta di chi ne ha l'attività: il prossimo passo dice una cosa sola (in attesa dell'assegnatario), senza
    // pulsante, e spiega l'effetto di un intervento (T-174: chi salva il progetto non verifica né approva).
    const canHelp = (p.step === 'identify' || p.step === 'design') && canDesign(u, ownerOf(w, p.systemId)) && t?.assigneeId !== u.userId;
    const help = !canHelp
      ? ' Non devi fare nulla per ora.'
      : p.step === 'design'
        ? ` Puoi correggere il progetto, ma chiude il passo ${who ?? 'il responsabile dell’impiego'}; chi salva il progetto non potrà verificarlo né approvarlo.`
        : ` Puoi correggere la descrizione, ma chiude il passo ${who ?? 'il responsabile dell’impiego'}.`;
    if (t?.category === 'oversight_approval' && t.facts.some((f) => f.raw === 'approver_missing')) {
      return {
        heading: 'Manca chi approva',
        sentence: `Nessuna persona ammessa può approvare, nemmeno nel vertice: chi approva non può aver progettato o verificato il controllo, in nessun giro. ${who ? `${who} (CAIO) può solo rimandarlo alla progettazione` : 'L’approvazione resta in attesa e chi governa gli accessi ha l’attività «Manca una persona ammessa a decidere»'}. Serve una persona ammessa (${strict(p.category) ? 'un altro CAIO' : 'una persona di Compliance o un altro CAIO'}, o un membro del vertice che non abbia toccato il controllo): l’approvazione passerà a lei da sola.`,
        primaryAction: null,
        dueDate: t.dueDate ?? null,
      };
    }
    // T-194 (sorv-0.3.1): l'attività è di una persona disattivata e nessuno può prenderla: lo si dice, con che cosa serve
    if (t?.assigneeId && w.inactive.has(t.assigneeId)) {
      const fact = t.facts.find((f) => f.raw === 'assignee_inactive');
      const need = fact?.value.split('Serve: ')[1] ?? `riattivare ${who} o nominare una persona ammessa, a cui l’attività passa da sola`;
      const governs = ['caio', 'board'].includes(u.role);
      return {
        heading: 'Manca chi può farlo',
        sentence: `Passo «${stepLabel}»: ${who} è disattivato e nessuna persona ammessa ha preso il suo posto. Serve: ${need}.${governs ? '' : ' Non devi fare nulla tu: chi governa ne è informato.'}`,
        primaryAction: null,
        dueDate: t.dueDate ?? null,
      };
    }
    const boardWhy = t?.category === 'oversight_approval' ? boardReasonOf(t) : null;
    if (boardWhy) {
      return {
        heading: who ? `In attesa di ${who} (vertice)` : 'In attesa del vertice',
        sentence: `Approva il vertice perché ${boardWhy}${t?.dueDate ? `: entro il ${fmtDay(t.dueDate)}` : ''}.${help}`,
        primaryAction: null,
        dueDate: t?.dueDate ?? null,
      };
    }
    // T-180 (difetto dei testi): la data nella frase è anche in `dueDate`
    return { heading: who ? `In attesa di ${who}` : 'In definizione', sentence: `Passo «${stepLabel}»${t?.dueDate ? `: entro il ${fmtDay(t.dueDate)}` : ''}.${help}`, primaryAction: null, dueDate: t?.dueDate ?? null };
  }
  if (p.status === 'rejected') {
    return { heading: 'Controllo non approvato', sentence: 'Questa decisione non può essere presa con il sistema così com’è: va ristretto l’uso o ripensato il controllo.', primaryAction: null, dueDate: null };
  }
  const alarm = latestSignals(s, w.thresholds).find((x) => x.level === 'alarm');
  if (alarm) {
    if (u.role === 'board') {
      return { heading: 'Sorveglianza: 1 allarme', sentence: `${sys}: ${alarm.key === 'review_time' ? 'esame umano presente ma troppo rapido per essere reale' : alarm.short}; verifica in corso.`, primaryAction: null, dueDate: null };
    }
    return {
      heading: alarm.key === 'review_time' ? 'Segui l’allarme: esame troppo rapido' : `Segui l’allarme: ${alarm.short}`,
      sentence: `${alarm.sentence}${early ? ` Verifica anticipata affidata a ${nameOf(w, early.ownerId)} entro il ${fmtDay(early.dueDate)}.` : ''} Non devi fare nulla tu.`,
      primaryAction: null,
      dueDate: early?.dueDate ?? null,
    };
  }
  const op = operating(w, p);
  if (op.operating) {
    return { heading: 'Controllo umano operante', sentence: `Dati di ${monthName(referencePeriod(w.day))} caricati; nessun segnale. Nessuna verifica indipendente finora.`, primaryAction: null, dueDate: null };
  }
  return {
    heading: 'Non ancora operante',
    sentence: `${op.reason}${op.reason.startsWith('Mancano i dati') ? ` Li carica ${nameOf(w, ownerOf(w, p.systemId)) ?? 'il responsabile dell’impiego'}.` : ''}`,
    primaryAction: null,
    dueDate: null,
  };
}

function systemNextStep(w: World, u: Principal, s: SystemRow, points: PointRow[]): NextStep {
  const canCreate = has(u, PERMS.design) || s.ownerId === u.userId;
  if (points.length === 0) {
    const affects = requiredOf(w, s) === 'internal_policy' ? 'è sotto una policy interna di sorveglianza' : 'incide su persone';
    return canCreate
      ? {
          heading: 'Indica dove il sistema decide su persone',
          sentence: `${s.name} ${affects}: servono i punti decisionali prima di poterlo considerare sorvegliato.`,
          primaryAction: { kind: 'create_point', label: 'Indica una decisione', systemId: s.id, pointId: null, taskId: null, actionId: null, period: null },
          dueDate: null,
        }
      : { heading: 'Punti decisionali da indicare', sentence: `${s.name} ${affects}, ma nessuno ha ancora indicato dove decide. Lo fa ${nameOf(w, s.ownerId) ?? 'il responsabile dell’impiego'}: non devi fare nulla tu.`, primaryAction: null, dueDate: null };
  }
  const ranked = points.map((p) => ({ p, ns: nextStepFor(w, u, p) }));
  const withAction = ranked.find((x) => x.ns.primaryAction);
  if (withAction) {
    const a = withAction.ns.primaryAction as Json;
    const label = a.kind === 'open_task' ? 'Apri il punto' : (a.label as string);
    return { ...withAction.ns, primaryAction: a.kind === 'open_decision' || a.kind === 'open_action' ? a : { ...a, kind: 'open_point', label } };
  }
  const alarm = ranked.find((x) => alarmOf(w, x.p));
  if (alarm) return alarm.ns;
  const setup = ranked.find((x) => x.p.step);
  if (setup) return setup.ns;
  return ranked.find((x) => !operating(w, x.p).operating)?.ns ?? ranked[0].ns;
}

/* ---------------------------------------------------------------- righe e viste */

export function pointRow(w: World, p: PointRow, u: Principal) {
  const s = stateOf(w, p);
  const last = s.periods[0];
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    category: p.category,
    categoryLabel: p.category ? CATEGORY_LABEL[p.category] : null,
    status: p.status,
    statusLabel: STATUS_LABEL[p.status] ?? p.status,
    controlModel: p.controlModel,
    operating: operating(w, p).operating,
    stepLabel: p.step ? SETUP_STEPS.find(([k]) => k === p.step)?.[1] ?? null : null,
    lastPeriod: last ? { period: last.period, totalCritical: last.totalCritical, reviewed: last.reviewed } : null,
    signals: last ? signalsOf(p, last, w.thresholds).map(publicSignal) : [],
    canOpen: u.role !== 'board',
  };
}

function indicatorFor(w: World, points: PointRow[]) {
  return indicatorOf(points.map((p) => stateOf(w, p)), w.thresholds, w.day);
}

export function systemOversightView(w: World, u: Principal, s: SystemRow) {
  const because = requiredOf(w, s);
  const points = pointsOfSystem(w, s.id);
  const basis = basisFor(w.bases, s.id);
  return {
    systemId: s.id,
    systemName: s.name,
    required: !!because,
    requiredBecause: because,
    requiredBecauseLabel: because ? REQUIRED_LABEL[because] : null,
    indicator: because ? indicatorFor(w, points) : null,
    points: points.map((p) => pointRow(w, p, u)),
    timeDataBasis: { registered: !!basis, registeredAt: iso(basis?.registeredAt) },
    nextStep: because ? systemNextStep(w, u, s, points) : null,
    permissions: { canCreatePoint: !!because && (has(u, PERMS.design) || s.ownerId === u.userId), canOpenPoints: u.role !== 'board' },
  };
}

function assessmentView(w: World, a: AssessmentRow | null, p: PointRow) {
  if (!a) return null;
  return {
    version: a.pointVersion,
    assessedByName: nameOf(w, a.assessedBy),
    assessedAt: iso(a.assessedAt),
    conditions: CONDITIONS.map(([key, question]) => {
      const c = a.conditions[key];
      return {
        key,
        question,
        result: c?.result ?? null,
        note: c?.note ?? '',
        evidenceDocumentId: c?.evidenceDocumentId ?? null,
        ...(key === 'time_and_load' ? { shiftMinutes: c?.shiftMinutes ?? null, targetPerShift: c?.targetPerShift ?? null } : {}),
      };
    }),
    capacity: capacityOf(p, a),
    warnings: capacityWarnings(p, a),
  };
}

export function assignmentView(w: World, a: { id: string; userId: string; oversightRole: string; tier: string; authority: string; validFrom: string; validUntil: string | null; qualificationRequired: boolean }) {
  return {
    id: a.id,
    userId: a.userId,
    userName: nameOf(w, a.userId),
    oversightRole: a.oversightRole,
    oversightRoleLabel: ROLE_LABEL[a.oversightRole] ?? a.oversightRole,
    tier: a.tier,
    authority: a.authority,
    validFrom: a.validFrom,
    validUntil: a.validUntil,
    qualificationRequired: a.qualificationRequired,
    // T-191: l'incarico di una persona disattivata non è attivo (alla disattivazione si chiude; qui anche prima)
    active: isActiveAssignment(a, w.day) && !w.inactive.has(a.userId),
    userActive: !w.inactive.has(a.userId),
  };
}

/** T-191: avvisi sui revisori (persona disattivata, nessun revisore attivo su un punto approvato o in approvazione). */
export function reviewerWarningsOf(w: World, p: PointRow): string[] {
  const s = stateOf(w, p);
  const out = s.assignments
    .filter((a) => w.inactive.has(a.userId) && isActiveAssignment(a, w.day))
    .map((a) => `${nameOf(w, a.userId) ?? 'Una persona'} (${(ROLE_LABEL[a.oversightRole] ?? a.oversightRole).toLowerCase()}) è disattivato: il suo incarico non conta.`);
  const live = s.assignments.filter((a) => !w.inactive.has(a.userId));
  if (['approved', 'in_approval'].includes(p.status) && !reviewersOk(p, live, w.day)) {
    out.push(p.status === 'approved' ? 'Manca un revisore attivo: il controllo non conta come operante finché non ne incarichi un altro.' : 'Manca un revisore attivo: incaricane uno prima dell’approvazione.');
  }
  return out;
}

/** Storia del punto: le sue voci di registro e le basi dei tempi che lo riguardano (organizzazione o impiego). */
async function historyOf(db: Executor, tenantId: string, p: PointRow) {
  const rows = await db
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.tenantId, tenantId),
        or(
          and(eq(auditEvents.entityType, 'decision_point'), eq(auditEvents.entityId, p.id)),
          and(eq(auditEvents.entityType, 'time_data_basis'), or(isNull(auditEvents.systemId), eq(auditEvents.systemId, p.systemId))),
        ),
      ),
    )
    .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.seq));
  const prefix = `${p.code} · `;
  return rows
    .filter((e) => e.entityType === 'decision_point' || e.occurredAt.getTime() >= p.createdAt.getTime())
    .map((e) => ({ occurredAt: iso(e.occurredAt), actorName: e.actorId ? e.actorName : null, action: e.action, summary: e.summary.startsWith(prefix) ? e.summary.slice(prefix.length) : e.summary, rationale: e.rationale }));
}

export async function pointView(db: Executor, w: World, u: Principal, p: PointRow) {
  const s = stateOf(w, p);
  const system = w.systems.get(p.systemId)!;
  const perms = permissionsOf(u, p, system.ownerId, s.contributors);
  const prop = proposalOf(p);
  const op = operating(w, p);
  const lastClosed = lastClosedPeriod(w.day);
  const basis = basisFor(w.bases, p.systemId);
  const early = w.actions.filter((a) => a.originId === p.id && isEarly(a) && a.status !== 'withdrawn').at(-1);
  const versions = await db
    .select()
    .from(decisionPointVersions)
    .where(and(eq(decisionPointVersions.tenantId, u.tenantId), eq(decisionPointVersions.decisionPointId, p.id)))
    .orderBy(asc(decisionPointVersions.version));
  const users = perms.canEditDesign || perms.canAssign ? (await tenantUsers(db, u.tenantId)).filter((x) => x.active && x.role !== 'board') : [];
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    systemId: p.systemId,
    systemName: system.name,
    systemOwnerName: nameOf(w, system.ownerId),
    whereFormed: p.whereFormed,
    affects: p.affects,
    effectType: p.effectType,
    reversibility: p.reversibility,
    volumePerMonth: p.volumePerMonth,
    automatedWithoutReview: p.automatedWithoutReview,
    subjectMatter: p.subjectMatter,
    category: p.category,
    categoryLabel: p.category ? CATEGORY_LABEL[p.category] : null,
    categoryBasis: p.categoryBasis,
    categoryRationale: p.categoryRationale,
    categoryProposal: { ...prop, categoryLabel: CATEGORY_LABEL[prop.category] },
    controlModel: p.controlModel,
    controlModelLabel: p.controlModel ? MODEL_LABEL[p.controlModel] : null,
    recommendedModel: recommendedModel(p.category),
    allowedModels: strict(p.category) ? ['in_the_loop'] : ['in_the_loop', 'sampling', 'mixed'],
    tiers: p.tiers,
    doubleValidation: p.doubleValidation,
    suspensionHolderId: p.suspensionHolderId,
    suspensionHolderName: nameOf(w, p.suspensionHolderId),
    technicalDisableAvailable: p.technicalDisableAvailable,
    minReviewSeconds: p.minReviewSeconds,
    minReviewSource: p.minReviewSource,
    knownErrorRate: p.knownErrorRate,
    knownErrorSource: p.knownErrorSource,
    status: p.status,
    statusLabel: STATUS_LABEL[p.status] ?? p.status,
    version: p.version,
    approvedByName: nameOf(w, p.approvedBy),
    approvedAt: iso(p.approvedAt),
    approvalConditions: p.approvalConditions,
    operating: op.operating,
    operatingReason: op.reason,
    assignments: s.assignments.map((a) => assignmentView(w, a as Parameters<typeof assignmentView>[1])),
    // T-191 (sorv-0.3.0): incarichi di persone disattivate e revisori mancanti, detti sul punto
    reviewerWarnings: reviewerWarningsOf(w, p),
    assessment: assessmentView(w, s.assessment, p),
    periods: s.periods.slice(0, 6).map((m) => {
      const rate = m.reviewed > 0 ? m.deviations / m.reviewed : null;
      return {
        period: m.period,
        totalCritical: m.totalCritical,
        reviewed: m.reviewed,
        autoWithoutReview: m.autoWithoutReview,
        deviations: m.deviations,
        deviationRate: rate,
        medianReviewSeconds: m.medianReviewSeconds,
        uncertainCases: m.uncertainCases,
        uncertainDeviations: m.uncertainDeviations,
        missingOrRepeatedReasons: m.missingOrRepeatedReasons,
        estimatedMissedErrors: p.knownErrorRate !== null && rate !== null ? Math.max(0, Number((p.knownErrorRate - rate).toFixed(4))) : null,
        source: m.source,
        importedAt: iso(m.importedAt),
        version: m.version,
        signals: signalsOf(p, m, w.thresholds).map(publicSignal),
      };
    }),
    nextUpload: p.status === 'approved' && !metricFor(s, lastClosed) ? { period: lastClosed, dueDate: uploadDue(lastClosed) } : null,
    earlyVerification: early ? { actionId: early.id, code: early.code, status: early.status, ownerName: nameOf(w, early.ownerId), dueDate: early.dueDate, engagementId: w.engagementByEarly.get(early.id) ?? null } : null,
    // Verifiche indipendenti (V.7): esito dell'ultima verifica di efficacia sul punto
    effectiveness: p.effectivenessCheckedAt ? { checkedAt: iso(p.effectivenessCheckedAt), outcome: p.effectivenessOutcome, engagementId: p.effectivenessEngagementId } : null,
    actions: w.actions
      .filter((a) => a.originId === p.id)
      .map((a) => ({ id: a.id, code: a.code, title: a.title, status: a.status, statusLabel: ACTION_STATUS_LABELS[a.status] ?? a.status, ownerName: nameOf(w, a.ownerId), dueDate: a.dueDate, kind: a.kind })),
    versions: versions.map((v) => ({ version: v.version, approvedAt: iso(v.approvedAt), approvedByName: nameOf(w, v.approvedBy) })),
    workflow: workflowOf(p, w.names),
    history: await historyOf(db, u.tenantId, p),
    timeDataBasis: { registered: !!basis, registeredAt: iso(basis?.registeredAt), purposeStatement: PURPOSE_STATEMENT },
    candidates: users.map((x) => ({ id: x.id, name: x.name, role: x.role })),
    nextStep: nextStepFor(w, u, p),
    permissions: perms,
  };
}

/**
 * T-190 (sorv-0.3.0): riepilogo per decidere l'approvazione — quello che serve al vertice approvatore di riserva, e
 * niente di più: che cosa si decide e per chi, categoria, come si controlla, revisori attivi (nomi e ruoli), le quattro
 * condizioni verificate (esiti e riscontri, senza documenti scaricabili), chi ha progettato e verificato (perché non
 * approva), chi approva e perché, i passi già fatti. Niente dati mensili, persone candidabili, policy, documenti.
 */
export async function approvalBriefView(db: Executor, w: World, u: Principal, p: PointRow, task: TaskRow | null) {
  const s = stateOf(w, p);
  const system = w.systems.get(p.systemId)!;
  const a = assessmentView(w, s.assessment, p);
  const names = (ids: Iterable<string>) => [...new Set(ids)].map((id) => nameOf(w, id)).filter((x): x is string => !!x);
  const boardWhy = task ? boardReasonOf(task) : null;
  const custodian = !!task?.facts.some((f) => f.raw === 'approver_missing');
  const history = (await historyOf(db, u.tenantId, p)).filter((h) => h.action.startsWith('oversight.') && h.action !== 'oversight.time_basis_registered');
  return {
    pointId: p.id,
    code: p.code,
    name: p.name,
    systemId: p.systemId,
    systemName: system.name,
    systemOwnerName: nameOf(w, system.ownerId),
    whereFormed: p.whereFormed,
    affects: p.affects,
    effectType: p.effectType,
    reversibility: p.reversibility,
    volumePerMonth: p.volumePerMonth,
    automatedWithoutReview: p.automatedWithoutReview,
    category: p.category,
    categoryLabel: p.category ? CATEGORY_LABEL[p.category] : null,
    categoryRationale: p.categoryRationale,
    controlModel: p.controlModel,
    controlModelLabel: p.controlModel ? MODEL_LABEL[p.controlModel] : null,
    tiers: p.tiers,
    doubleValidation: p.doubleValidation,
    suspensionHolderName: nameOf(w, p.suspensionHolderId),
    technicalDisableAvailable: p.technicalDisableAvailable,
    minReviewSeconds: p.minReviewSeconds,
    minReviewSource: p.minReviewSource,
    knownErrorRate: p.knownErrorRate,
    knownErrorSource: p.knownErrorSource,
    status: p.status,
    statusLabel: STATUS_LABEL[p.status] ?? p.status,
    version: p.version,
    designRound: p.designRound + 1,
    reviewers: s.assignments
      .filter((x) => isActiveAssignment(x, w.day) && !w.inactive.has(x.userId))
      .map((x) => ({ userName: nameOf(w, x.userId), oversightRole: x.oversightRole, oversightRoleLabel: ROLE_LABEL[x.oversightRole] ?? x.oversightRole })),
    assessment: a ? { ...a, conditions: a.conditions.map((c) => ({ ...c, evidenceDocumentId: null, hasEvidence: !!c.evidenceDocumentId })) } : null,
    contributors: { designers: names([...s.contributors.designers, ...(p.designerId ? [p.designerId] : [])]), assessors: names(s.contributors.assessors) },
    approval: task
      ? {
          taskId: task.id,
          assigneeName: nameOf(w, task.assigneeId),
          dueDate: task.dueDate,
          mode: custodian ? 'custodian' : boardWhy ? 'board' : 'ordinary',
          reason: boardWhy ?? (custodian ? task.facts.find((f) => f.raw === 'approver_missing')?.value ?? null : null),
          sentence: boardWhy ? `Approva il vertice perché ${boardWhy}.` : custodian ? 'Manca chi approva: il CAIO può solo rimandare alla progettazione.' : null,
        }
      : null,
    history: history.map((h) => ({ occurredAt: h.occurredAt, actorName: h.actorName, action: h.action, summary: h.summary })),
  };
}

export async function overviewView(db: Executor, w: World, u: Principal) {
  const systems = visibleSystems(w, u);
  const allPoints = systems.flatMap((s) => pointsOfSystem(w, s.id));
  const todo: Json[] = [];
  for (const t of w.openTasks.filter((x) => x.assigneeId === u.userId && x.module === 'oversight')) {
    const p = w.points.find((x) => x.id === t.subjectId);
    if (!p) continue;
    const ns = nextStepFor(w, u, p, t);
    todo.push({ kind: t.category, heading: ns.heading, sentence: ns.sentence, systemName: sysName(w, p.systemId), pointId: p.id, pointName: p.name, taskId: t.id, actionId: null, systemId: p.systemId, dueDate: t.dueDate });
  }
  for (const a of w.actions.filter((x) => x.ownerId === u.userId && x.status === 'open' && isEarly(x))) {
    const p = w.points.find((x) => x.id === a.originId);
    if (!p) continue;
    todo.push({
      kind: 'early_verification',
      heading: 'Verifica anticipata richiesta',
      sentence: `Allarme su ${sysName(w, p.systemId)}: verifica che l’esame sia effettivo entro il ${fmtDay(a.dueDate)}.`,
      systemName: sysName(w, p.systemId),
      pointId: p.id,
      pointName: p.name,
      taskId: null,
      actionId: a.id,
      engagementId: w.engagementByEarly.get(a.id) ?? null,
      systemId: p.systemId,
      dueDate: a.dueDate,
    });
  }
  for (const s of systems) {
    if (pointsOfSystem(w, s.id).length === 0 && s.ownerId === u.userId) {
      todo.push({
        kind: 'create_point',
        heading: 'Indica dove il sistema decide su persone',
        sentence: `${s.name} ${requiredOf(w, s) === 'internal_policy' ? 'è sotto una policy interna di sorveglianza' : 'incide su persone'}: servono i punti decisionali.`,
        systemName: s.name,
        pointId: null,
        pointName: null,
        taskId: null,
        actionId: null,
        systemId: s.id,
        dueDate: null,
      });
    }
  }
  // giro 18 (voce 6): che cosa succede dopo, per tipo di attività (prima lo scriveva il frontend)
  for (const x of todo) x.whatHappensNext = OVERSIGHT_NEXT[String(x.kind)] ?? null;
  todo.sort((a, b) => String(a.dueDate ?? '9999').localeCompare(String(b.dueDate ?? '9999')));
  const lastClosed = lastClosedPeriod(w.day);
  const rows = systems.map((s) => {
    const pts = pointsOfSystem(w, s.id);
    const alarmP = pts.find((p) => alarmOf(w, p));
    const setupP = pts.find((p) => p.step);
    const allOp = pts.length > 0 && pts.every((p) => operating(w, p).operating);
    const early = alarmP ? earlyOf(w, alarmP.id) : undefined;
    let level = 'ok';
    let sentence: string;
    if (pts.length === 0) {
      level = 'todo';
      sentence = 'Nessuna decisione indicata: servono i punti decisionali.';
    } else if (alarmP) {
      level = 'alarm';
      const sig = latestSignals(stateOf(w, alarmP), w.thresholds).find((x) => x.level === 'alarm')!;
      sentence = `Allarme su «${alarmP.name}»: ${sig.short}.${early ? ` Verifica anticipata entro il ${fmtDay(early.dueDate)}.` : ''}`;
    } else if (setupP) {
      level = 'todo';
      const t = tasksOfPoint(w, setupP.id).find((x) => SETUP_CATEGORIES.includes(x.category));
      const who = nameOf(w, t?.assigneeId);
      sentence = `«${setupP.name}» in definizione: passo «${SETUP_STEPS.find(([k]) => k === setupP.step)?.[1]}»${who ? `, tocca a ${who}` : ''}.`;
    } else if (allOp) {
      sentence = `Controllo umano operante: dati di ${monthName(referencePeriod(w.day))} caricati, nessun segnale.`;
    } else {
      level = 'attention';
      sentence = operating(w, pts.find((p) => !operating(w, p).operating)!).reason;
    }
    const withAttention = pts.find((p) => latestSignals(stateOf(w, p), w.thresholds).length > 0);
    if (level === 'ok' && withAttention) {
      level = 'attention';
      sentence = `Operante, con un segnale da tenere d’occhio: ${latestSignals(stateOf(w, withAttention), w.thresholds)[0].short}.`;
    }
    const pendingUpload = pts.find((p) => p.status === 'approved' && !metricFor(stateOf(w, p), lastClosed));
    const because = requiredOf(w, s);
    return {
      systemId: s.id,
      systemName: s.name,
      ownerName: nameOf(w, s.ownerId),
      requiredBecause: because,
      requiredBecauseLabel: because ? REQUIRED_LABEL[because] : null,
      level,
      sentence,
      operating: allOp,
      points: pts.map((p) => pointRow(w, p, u)),
      nextUpload: pendingUpload ? { period: lastClosed, dueDate: uploadDue(lastClosed) } : null,
    };
  });
  const order: Record<string, number> = { alarm: 0, todo: 1, attention: 2, ok: 3 };
  rows.sort((a, b) => order[a.level] - order[b.level]);
  const abd = allPoints.filter((p) => p.category && p.category !== 'C' && !['rejected', 'retired'].includes(p.status));
  const ind1 = indicatorFor(w, allPoints);
  const basis = basisFor(w.bases, null);
  const earlyOpen = w.actions.filter((a) => a.status === 'open' && isEarly(a) && allPoints.some((p) => p.id === a.originId)).length;
  const fallback = await boardFallbacks(db, u.tenantId, w.day);
  let documentTitle: string | null = null;
  if (basis) {
    const [d] = await db.select({ title: oversightDocuments.title }).from(oversightDocuments).where(and(eq(oversightDocuments.tenantId, u.tenantId), eq(oversightDocuments.id, basis.documentId)));
    documentTitle = d?.title ?? null;
  }
  return {
    asOf: new Date().toISOString(),
    period: referencePeriod(w.day),
    todo: u.role === 'board' ? [] : todo,
    systems: rows,
    indicators: [
      {
        code: 'I-SOR-1',
        label: 'Decisioni critiche esaminate davvero',
        numerator: ind1.numerator,
        denominator: ind1.denominator,
        value: ind1.denominator ? Number(((ind1.numerator / ind1.denominator) * 100).toFixed(1)) : null,
        note: `Periodo: ${monthYear(ind1.period)}. Approssimazione a livello di punto decisionale, con dati aggregati. Autodichiarato: nessuna verifica indipendente.`,
        provenance: ind1.provenance,
      },
      { code: 'I-SOR-2', label: 'Punti critici approvati', numerator: abd.filter((p) => p.status === 'approved' && !p.needsReviewSince).length, denominator: abd.length, value: null, note: 'Categorie A, B e D.', provenance: null },
      { code: 'I-SOR-3', label: 'Impieghi con i punti decisionali indicati', numerator: systems.filter((s) => pointsOfSystem(w, s.id).length > 0).length, denominator: systems.length, value: null, note: 'Un impiego senza punti resta nel conteggio.', provenance: null },
      { code: 'I-SOR-4', label: 'Segnali in allarme · verifiche anticipate aperte', numerator: allPoints.filter((p) => alarmOf(w, p)).length, denominator: null, value: earlyOpen, note: 'Segnali, non obiettivi.', provenance: null },
      // T-195: approvazioni del vertice perché il CAIO aveva progettato il controllo (ultimi 12 mesi)
      {
        code: 'I-SOR-5',
        label: 'Controlli approvati dal vertice perché il CAIO li ha progettati (12 mesi)',
        numerator: fallback.caioDesigned,
        denominator: fallback.approvals,
        value: fallback.share !== null ? Number((fallback.share * 100).toFixed(1)) : null,
        note: `${fallback.sentence} I casi sono in «Approvazioni del vertice».`,
        provenance: null,
      },
    ],
    thresholds: { ...w.thresholds, source: w.thresholdsSource, note: THRESHOLDS_NOTE },
    timeDataBasis: basis
      ? { registered: true, scope: basis.scope, registeredAt: iso(basis.registeredAt), registeredByName: nameOf(w, basis.registeredBy), workersInformedAt: basis.workersInformedAt, documentTitle, purposeStatement: PURPOSE_STATEMENT }
      : { registered: false, scope: null, registeredAt: null, registeredByName: null, workersInformedAt: null, documentTitle: null, purposeStatement: PURPOSE_STATEMENT },
    // sorv-0.2.1: la policy interna (chi la vede: ruoli di lettura piena) e il permesso di cambiarla
    internalPolicy: canReadInternalPolicy(u) ? await internalPolicyView(db, w, u.tenantId) : null,
    permissions: { canOpenPoints: u.role !== 'board', canRegisterTimeBasis: has(u, PERMS.timeBasis), canEditInternalPolicy: has(u, PERMS.settings) },
  };
}

/** Chi legge la policy interna (sorv-0.2.1): CAIO, Compliance, Security e Auditor. */
export const canReadInternalPolicy = (u: Pick<Principal, 'role'>) => has(u, FULL_READERS);

/**
 * Policy interna di sorveglianza (D2, sorv-0.2.1): l'elenco COMPLETO degli impieghi segnati, anche quelli già nel
 * perimetro per legge (la PUT sostituisce l'elenco intero: il frontend parte da qui), con nota, chi e quando.
 */
export async function internalPolicyView(db: Executor, w: World, tenantId: string) {
  const [row] = await db.select().from(oversightSettings).where(eq(oversightSettings.tenantId, tenantId));
  const ids = (row?.internalPolicySystemIds ?? []).map((x) => String(x).toLowerCase());
  return {
    systemIds: ids,
    systems: ids.map((id) => w.systems.get(id)).filter((x): x is SystemRow => !!x).map((x) => ({ id: x.id, code: x.code, name: x.name, requiredBecause: requiredOf(w, x) })),
    note: row?.internalPolicyNote ?? null,
    updatedByName: row?.updatedBy ? nameOf(w, row.updatedBy) : null,
    updatedAt: row ? iso(row.updatedAt) : null,
  };
}

/* ---------------------------------------------------------------- T-195: approvazioni del vertice al posto del CAIO */

/**
 * T-195 (sorv-0.3.1): controlli approvati dal vertice negli ultimi 12 mesi, e quanti PERCHÉ il CAIO li aveva progettati
 * (un contributore della versione approvata ha il ruolo di CAIO): conteggio, quota sulle approvazioni del periodo e casi
 * consultabili. È un dato per il rapporto al vertice: dice quanto spesso il programma si regge sull'approvatore di riserva.
 */
export async function boardFallbacks(db: Executor, tenantId: string, day = ovToday()) {
  const from = addDays(day, -365);
  const rows = (
    await db.execute(sql`
      select v.id, v.decision_point_id as "pointId", v.version, v.approved_at as "approvedAt", v.decision_action as "decisionAction",
             p.code, p.name, p.system_id as "systemId", s.name as "systemName", a.id as "approverId", a.name as "approverName", a.role::text as "approverRole",
             coalesce((select array_agg(distinct u.name order by u.name) from oversight_contributions c join users u on u.id = c.user_id and u.tenant_id = c.tenant_id
                        where c.tenant_id = v.tenant_id and c.decision_point_id = v.decision_point_id and c.point_version = v.version and c.kind <> 'assessment' and u.role = 'caio'), '{}') as "caioDesigners",
             coalesce((select array_agg(distinct u.name order by u.name) from oversight_contributions c join users u on u.id = c.user_id and u.tenant_id = c.tenant_id
                        where c.tenant_id = v.tenant_id and c.decision_point_id = v.decision_point_id and c.point_version = v.version and c.kind = 'assessment' and u.role = 'caio'), '{}') as "caioAssessors"
      from decision_point_versions v
      join decision_points p on p.id = v.decision_point_id and p.tenant_id = v.tenant_id
      join ai_systems s on s.id = p.system_id and s.tenant_id = p.tenant_id
      join users a on a.id = v.approved_by and a.tenant_id = v.tenant_id
      where v.tenant_id = ${tenantId} and v.approved_at >= ${`${from}T00:00:00Z`}::timestamptz
      order by v.approved_at desc, v.id`)
  ).rows as {
    id: string; pointId: string; version: number; approvedAt: Date | string; decisionAction: string; code: string; name: string; systemId: string; systemName: string;
    approverId: string; approverName: string; approverRole: string; caioDesigners: string[]; caioAssessors: string[];
  }[];
  const byBoard = rows.filter((r) => r.approverRole === 'board');
  const cases = byBoard.map((r) => ({
    versionId: r.id,
    decisionPointId: r.pointId,
    code: r.code,
    name: r.name,
    version: r.version,
    systemId: r.systemId,
    systemName: r.systemName,
    approvedAt: new Date(r.approvedAt).toISOString(),
    approvedByName: r.approverName,
    decisionAction: r.decisionAction,
    reason: r.caioDesigners.length ? 'caio_designed' : r.caioAssessors.length ? 'caio_assessed' : 'other',
    reasonLabel: r.caioDesigners.length
      ? `il CAIO (${r.caioDesigners.join(', ')}) aveva progettato il controllo`
      : r.caioAssessors.length
        ? `il CAIO (${r.caioAssessors.join(', ')}) aveva verificato le quattro condizioni`
        : 'nessun approvatore ordinario ammesso',
  }));
  const caioDesigned = cases.filter((c) => c.reason === 'caio_designed').length;
  return {
    periodFrom: from,
    periodTo: day,
    approvals: rows.length,
    byBoard: cases.length,
    caioDesigned,
    share: rows.length ? Math.round((caioDesigned / rows.length) * 1000) / 1000 : null,
    sentence: caioDesigned
      ? `Negli ultimi 12 mesi ${caioDesigned} ${caioDesigned === 1 ? 'controllo è stato approvato' : 'controlli sono stati approvati'} dal vertice perché il CAIO li aveva progettati, su ${rows.length} approvazioni.`
      : 'Negli ultimi 12 mesi nessun controllo è stato approvato dal vertice perché il CAIO lo aveva progettato.',
    cases,
  };
}

/* ---------------------------------------------------------------- dashboard e score */

/** Riquadro `oversight` di GET /dashboard (S.7): impieghi nel perimetro visibili a chi guarda. */
export async function oversightDashboardBlock(db: Executor, u: Principal) {
  if (u.role === 'hr' || u.role === 'procurement') return null;
  const w = await loadWorld(db, u.tenantId);
  const systems = visibleSystems(w, u);
  return {
    required: systems.length,
    operating: systems.filter((s) => {
      const pts = pointsOfSystem(w, s.id);
      return pts.length > 0 && pts.every((p) => operating(w, p).operating);
    }).length,
    alarms: systems.flatMap((s) => pointsOfSystem(w, s.id)).filter((p) => alarmOf(w, p)).length,
    /** T-195: controlli approvati dal vertice perché il CAIO li aveva progettati (ultimi 12 mesi); i casi: GET /oversight/board-fallbacks. */
    boardFallback: await (async () => {
      const b = await boardFallbacks(db, u.tenantId, w.day);
      return { caioDesigned: b.caioDesigned, byBoard: b.byBoard, approvals: b.approvals, share: b.share, periodFrom: b.periodFrom };
    })(),
  };
}

/**
 * Componente «Sorveglianza umana» dello score con il presidio attivo (score-1.3.0, D10): impieghi del perimetro con
 * controllo definito e operante su quelli che lo richiedono (un impiego senza punti conta come scoperto). Su tutto il
 * tenant, non per ruolo.
 */
export async function oversightScoreComponent(db: Executor, tenantId: string, inPerimeter: (s: SystemRow) => boolean) {
  const w = await loadWorld(db, tenantId);
  const required = [...w.systems.values()].filter((s) => inPerimeter(s) && requiredOf(w, s));
  const ok = required.filter((s) => {
    const pts = pointsOfSystem(w, s.id);
    return pts.length > 0 && pts.every((p) => operating(w, p).operating);
  });
  return { numerator: ok.length, denominator: required.length };
}

/** Attività del presidio aperte e collegate a un punto: per le pagine (id del punto → attività). */
export async function openOversightTasks(db: Executor, tenantId: string, pointIds: string[]) {
  if (!pointIds.length) return [];
  return db
    .select()
    .from(tasks)
    .where(and(eq(tasks.tenantId, tenantId), eq(tasks.subjectType, 'decision_point'), inArray(tasks.subjectId, pointIds), eq(tasks.status, 'open')));
}

export { canSeePoint };
