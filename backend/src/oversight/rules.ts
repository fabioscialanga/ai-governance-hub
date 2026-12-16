/**
 * Regole del presidio «Sorveglianza umana» (sorv-0.2.0): vocabolario, proposta di categoria, segnali, mesi di
 * riferimento, «definita e operante», capacità. Funzioni pure: nessun accesso al database.
 *
 * Decisioni S.11 adottate come proposte (non ancora confermate dal proprietario): tenute qui come costanti, facili da
 * cambiare, senza allargarle (vedi `OVERSIGHT_DECISIONS`).
 */
import type { AssessmentRow, MetricRow, PointRow, Tiers } from '../db/schema-oversight.js';
import { fixedClock, romeDay } from '../util/clock.js';
import { today as refToday } from '../util/dates.js';

/** Giorno corrente coerente con l'orologio del server (data di riferimento o orologio fissato dal seed). */
export const ovToday = () => {
  const f = fixedClock();
  return f ? romeDay(f) : refToday();
};

/** Le decisioni S.11 adottate (D1–D14), in un solo posto. */
export const OVERSIGHT_DECISIONS = {
  /** D4: la verifica anticipata va all'auditor non coinvolto nel punto; senza auditor, al CAIO */
  earlyVerificationRoles: ['auditor', 'caio'] as const,
  earlyVerificationDays: 30,
  /** S.6: attività di valutazione dell'allarme a chi può sospendere */
  alarmTaskDays: 3,
  /** D9: azioni solo dalle condizioni «in parte», scadenza +60 giorni */
  partialActionDays: 60,
  /** D6: si caricano solo mesi chiusi; le correzioni sono versioni nuove */
  onlyClosedMonths: true,
  /** T-176 (sorv-0.2.1): i dati mensili si caricano al più per i 24 mesi chiusi precedenti */
  metricsMaxMonthsBack: 24,
  /** S.6: il promemoria dei dati scade il giorno 10 del mese successivo */
  uploadDueDay: 10,
  /** D13: nessuna notifica al CAIO sugli allarmi (lo vede nel riquadro e nella panoramica) */
  notifyCaioOnAlarm: false,
  /** D10: regole dello score con la componente calcolata dal presidio */
  scoreRulesVersion: 'score-1.3.0',
  /** D14: basi giuridiche solo indicate, «da verificare con un legale» */
  legalReviewNote: 'Da verificare con un legale.',
  /** passi del percorso: giorni per completarli */
  stepDays: 14,
  approvalDays: 7,
} as const;

export const DEFAULT_THRESHOLDS = { timeAttentionFactor: 1.2, deviationAttentionShare: 0.5, deviationAlarmShare: 0.2 };
export type Thresholds = typeof DEFAULT_THRESHOLDS;
export const THRESHOLDS_NOTE = 'Valori proposti dalla piattaforma, da tarare nel pilota: non sono soglie di legge.';
export const PURPOSE_STATEMENT = 'I tempi servono a valutare il presidio, non le persone';

export const CATEGORIES = ['A', 'B', 'C', 'D'] as const;
export const EFFECT_TYPES = ['legal_or_similar', 'significant', 'minor'] as const;
export const SUBJECT_MATTERS = ['employment', 'consumer_credit', 'other'] as const;
export const CONTROL_MODELS = ['in_the_loop', 'sampling', 'mixed'] as const;
export const OVERSIGHT_ROLES = ['primary_reviewer', 'second_reviewer', 'escalation_authority'] as const;
export const TIERS = ['all', 'threshold', 'sample', 'uncertainty'] as const;
export const RESULTS = ['satisfied', 'partial', 'not_satisfied'] as const;
export const TECH_DISABLE = ['yes', 'no', 'unknown'] as const;

export const CATEGORY_LABEL: Record<string, string> = {
  A: 'A – critica per legge',
  B: 'B – critica per criteri interni',
  C: 'C – non critica',
  D: 'D – da approfondire (trattata come A)',
};
export const STATUS_LABEL: Record<string, string> = {
  draft: 'In definizione',
  in_approval: 'In approvazione',
  approved: 'Approvato',
  rejected: 'Non approvato',
  needs_review: 'Da riesaminare',
  retired: 'Ritirato',
};
export const MODEL_LABEL: Record<string, string> = {
  in_the_loop: 'Nel ciclo: una persona esamina ogni caso prima dell’effetto',
  sampling: 'A campione: si controlla una parte dei casi dopo',
  mixed: 'Misto: alcuni casi sempre, gli altri a campione, gli incerti sempre',
};
export const ROLE_LABEL: Record<string, string> = {
  primary_reviewer: 'Revisore',
  second_reviewer: 'Secondo revisore',
  escalation_authority: 'Decide sui casi rinviati',
};
export const REQUIRED_LABEL: Record<string, string> = {
  affects_persons: 'incide su persone',
  high_risk: 'è ad alto rischio per l’AI Act',
  internal_policy: 'una policy interna chiede la sorveglianza',
};
export const CONDITIONS: [string, string][] = [
  ['competence', 'Chi controlla conosce il dominio, i limiti del sistema e il rischio di fidarsi troppo?'],
  ['authority', 'Chi controlla può cambiare l’esito senza chiedere permesso, e senza conseguenze peggiori che se conferma?'],
  ['time_and_load', 'Chi controlla ha davvero il tempo per esaminare ogni caso?'],
  ['traceability', 'Restano traccia dell’esito proposto, della decisione e del perché?'],
];
export const COND_SHORT: Record<string, string> = { competence: 'competenza', authority: 'autorità', time_and_load: 'tempo', traceability: 'tracciatura' };
export const SETUP_STEPS: [string, string][] = [
  ['identify', 'Quale decisione'],
  ['design', 'Come si controlla'],
  ['conditions', 'Quattro condizioni'],
  ['approval', 'Approvazione'],
];
export const SETUP_CATEGORIES = ['oversight_identify', 'oversight_design', 'oversight_assessment', 'oversight_approval'];
export const OVERSIGHT_CATEGORIES = [...SETUP_CATEGORIES, 'oversight_alarm', 'oversight_metrics'];
export const STEP_OF_CATEGORY: Record<string, string> = {
  oversight_identify: 'identify',
  oversight_design: 'design',
  oversight_assessment: 'conditions',
  oversight_approval: 'approval',
};
export const WORKFLOW_TYPE = 'decision_point_setup';
export const WORKFLOW_NAME = 'Punto decisionale sotto sorveglianza';

/* ---------------------------------------------------------------- formati */

const dayFmt = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const dayYearFmt = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthFmt = new Intl.DateTimeFormat('it-IT', { month: 'long', timeZone: 'UTC' });
export const fmtDay = (d: string | null | undefined) => (d ? dayFmt.format(new Date(`${d.slice(0, 10)}T12:00:00Z`)) : '');
export const fmtDayYear = (d: string) => dayYearFmt.format(new Date(`${d.slice(0, 10)}T12:00:00Z`));
export const monthName = (period: string) => monthFmt.format(new Date(`${period}-15T12:00:00Z`));
export const monthYear = (period: string) => `${monthName(period)} ${period.slice(0, 4)}`;
export const pct = (x: number) => `${String(Number((x * 100).toFixed(1))).replace('.', ',')}%`;
export const NUM_WORD = ['nessuna', 'una', 'due', 'tre', 'quattro'];
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
export const addDaysTo = (d: string, n: number) => {
  const x = new Date(`${d.slice(0, 10)}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

/* ---------------------------------------------------------------- periodi */

function monthsBack(day: string, n: number): string {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7)) - 1;
  const x = new Date(Date.UTC(y, m - n, 15));
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`;
}
/** Mese chiuso più recente (AAAA-MM). */
export const lastClosedPeriod = (day = ovToday()) => monthsBack(day, 1);
/** T-176: primo mese ammesso per i dati mensili (24 mesi chiusi; mai prima dell'entrata in esercizio dell'impiego). */
export function firstAllowedPeriod(day = ovToday(), activationDate: string | null = null): string {
  const floor = monthsBack(day, OVERSIGHT_DECISIONS.metricsMaxMonthsBack);
  const act = activationDate ? activationDate.slice(0, 7) : null;
  return act && act > floor ? act : floor;
}
/** Mese di riferimento: il mese precedente dopo il giorno 10, altrimenti due mesi prima (S.6). */
export const referencePeriod = (day = ovToday()) => (Number(day.slice(8, 10)) > OVERSIGHT_DECISIONS.uploadDueDay ? monthsBack(day, 1) : monthsBack(day, 2));
/** Termine di caricamento dei dati di un mese: il 10 del mese successivo. */
export function uploadDue(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m, OVERSIGHT_DECISIONS.uploadDueDay, 12)).toISOString().slice(0, 10);
}

/* ---------------------------------------------------------------- categoria */

export type Proposal = { category: string; basis: string; explanation: string };
type ProposalInput = Pick<PointRow, 'automatedWithoutReview' | 'effectType' | 'subjectMatter'>;

/** Proposta di categoria (S.3, D1): la piattaforma propone, una persona conferma. */
export function proposalOf(p: ProposalInput): Proposal {
  if (p.automatedWithoutReview && p.effectType === 'legal_or_similar') {
    return {
      category: 'A',
      basis: 'gdpr_art22',
      explanation: `Decisione basata solo sul trattamento automatizzato, con effetti giuridici o analogamente significativi sulle persone (GDPR art. 22). ${OVERSIGHT_DECISIONS.legalReviewNote}`,
    };
  }
  if (p.subjectMatter === 'employment' || p.subjectMatter === 'consumer_credit') {
    return {
      category: 'D',
      basis: 'pending_legal_review',
      explanation: `Da approfondire: potrebbe valere una norma italiana ${p.subjectMatter === 'employment' ? 'sul lavoro' : 'sul credito ai consumatori'}. Finché non si decide, si tratta come A. ${OVERSIGHT_DECISIONS.legalReviewNote}`,
    };
  }
  if (p.effectType === 'legal_or_similar' || p.effectType === 'significant') {
    return { category: 'B', basis: 'internal_criteria', explanation: 'Effetti rilevanti sulle persone: critica secondo i criteri interni.' };
  }
  return { category: 'C', basis: 'none', explanation: 'Effetti minori sulle persone: non critica.' };
}
export const strict = (c: string | null | undefined) => c === 'A' || c === 'D';
export const recommendedModel = (category: string | null) => (strict(category) ? 'in_the_loop' : category === 'B' ? 'mixed' : 'sampling');

const isText = (v: unknown, min = 1, max = 5000) => typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;

export function categoryOk(p: Pick<PointRow, 'category' | 'categoryRationale' | 'effectType' | 'automatedWithoutReview' | 'subjectMatter'>): boolean {
  if (!p.category || !isText(p.categoryRationale, 10)) return false;
  if (p.category === 'C' && p.effectType === 'legal_or_similar') return false;
  const prop = proposalOf(p).category;
  if (strict(prop) && !strict(p.category) && (p.categoryRationale ?? '').trim().length < 200) return false;
  return true;
}

export function tiersComplete(t: Tiers | null | undefined): boolean {
  const x = t ?? {};
  const unc = x.uncertainty as { available?: boolean; rule?: string; note?: string } | undefined;
  return (
    isText(x.threshold?.rule) &&
    isText(x.sample?.frequency) &&
    Number.isInteger(x.sample?.size) &&
    (x.sample?.size ?? 0) > 0 &&
    (unc?.available === true ? isText(unc.rule) : unc?.available === false && isText(unc.note))
  );
}

/* ---------------------------------------------------------------- incarichi e valutazioni */

type AssignmentLike = { userId: string; oversightRole: string; validFrom: string; validUntil: string | null };
export const isActiveAssignment = (a: AssignmentLike, day = ovToday()) => a.validFrom <= day && (!a.validUntil || a.validUntil > day);

/** Revisori attivi; con doppia validazione almeno un secondo revisore diverso dal primo. */
export function reviewersOk(p: Pick<PointRow, 'doubleValidation'>, assignments: AssignmentLike[], day = ovToday()): boolean {
  const act = assignments.filter((a) => isActiveAssignment(a, day));
  const primary = act.filter((a) => a.oversightRole === 'primary_reviewer');
  if (primary.length === 0) return false;
  if (!p.doubleValidation) return true;
  return act.filter((a) => a.oversightRole === 'second_reviewer').some((s) => primary.some((x) => x.userId !== s.userId));
}

export function assessedOk(a: Pick<AssessmentRow, 'conditions'> | null): boolean {
  return (
    !!a &&
    CONDITIONS.every(([k]) => {
      const c = a.conditions[k];
      if (!c || !(RESULTS as readonly string[]).includes(c.result)) return false;
      return c.evidenceDocumentId ? true : (c.note ?? '').trim().length >= (c.result === 'not_satisfied' ? 10 : 50);
    })
  );
}
export const resultsOf = (a: Pick<AssessmentRow, 'conditions'> | null) => (a ? Object.values(a.conditions).map((c) => c.result) : []);

/** Capacità d'esame per turno: floor(minuti × 60 / secondi minimi). */
export function capacityOf(p: Pick<PointRow, 'minReviewSeconds'>, a: Pick<AssessmentRow, 'conditions'> | null): number | null {
  const t = a?.conditions.time_and_load;
  const min = p.minReviewSeconds?.ordinary;
  return t?.shiftMinutes && min ? Math.floor((t.shiftMinutes * 60) / min) : null;
}
export function capacityWarnings(p: Pick<PointRow, 'minReviewSeconds'>, a: Pick<AssessmentRow, 'conditions'> | null): string[] {
  const capacity = capacityOf(p, a);
  const target = a?.conditions.time_and_load?.targetPerShift;
  return capacity !== null && target && target > capacity
    ? [`L’obiettivo di ${target} casi per turno non è compatibile con un esame reale: al massimo ${capacity}.`]
    : [];
}

/* ---------------------------------------------------------------- segnali (S.6) */

export type Signal = { key: string; level: 'attention' | 'alarm'; short: string; sentence: string };
type MetricLike = Pick<MetricRow, 'reviewed' | 'deviations' | 'autoWithoutReview' | 'medianReviewSeconds' | 'uncertainCases' | 'uncertainDeviations'>;

export function signalsOf(p: Pick<PointRow, 'minReviewSeconds' | 'knownErrorRate' | 'category'>, m: MetricLike, th: Thresholds = DEFAULT_THRESHOLDS): Signal[] {
  const out: Signal[] = [];
  const min = p.minReviewSeconds?.ordinary;
  const med = m.medianReviewSeconds?.ordinary;
  if (min && med !== undefined && med !== null) {
    if (med < min) {
      out.push({ key: 'review_time', level: 'alarm', short: 'esame troppo rapido', sentence: `Tempo d’esame: ${med} secondi in mediana contro un minimo previsto di ${min}. Il tempo mediano è inferiore al minimo previsto. Verifica se il controllo è stato svolto in modo adeguato.` });
    } else if (med < min * th.timeAttentionFactor) {
      out.push({ key: 'review_time', level: 'attention', short: 'esame al limite del tempo minimo', sentence: `Tempo d’esame: ${med} secondi in mediana, appena sopra il minimo di ${min}. Controlla che l’esame resti reale.` });
    }
  }
  if (p.knownErrorRate && m.reviewed > 0) {
    const rate = m.deviations / m.reviewed;
    const base = `Esiti cambiati dalla persona: ${pct(rate)} dei casi esaminati, contro un errore noto del sistema del ${pct(p.knownErrorRate)}.`;
    if (rate < p.knownErrorRate * th.deviationAlarmShare) {
      out.push({ key: 'deviations', level: 'alarm', short: 'esiti quasi mai cambiati', sentence: `${base} Chi esamina conferma quasi sempre: il controllo rischia di essere solo di facciata.` });
    } else if (rate < p.knownErrorRate * th.deviationAttentionShare) {
      out.push({ key: 'deviations', level: 'attention', short: 'pochi esiti cambiati', sentence: `${base} Le correzioni sono meno di quante ci si aspetterebbe.` });
    }
  }
  if (strict(p.category) && m.autoWithoutReview > 0) {
    out.push({
      key: 'auto_without_review',
      level: 'alarm',
      short: 'casi decisi senza esame',
      sentence: `Casi senza esame: ${m.autoWithoutReview} decisioni prese in automatico senza che una persona le guardasse. Per questa categoria ogni caso va esaminato.`,
    });
  }
  if (m.uncertainCases && m.uncertainDeviations !== null && m.uncertainDeviations !== undefined && m.reviewed > m.uncertainCases) {
    const ru = m.uncertainDeviations / m.uncertainCases;
    const ro = (m.deviations - m.uncertainDeviations) / (m.reviewed - m.uncertainCases);
    if (ru <= ro) {
      out.push({ key: 'uncertain', level: 'attention', short: 'casi incerti poco corretti', sentence: `Casi incerti: cambiati ${pct(ru)} contro ${pct(ro)} dei casi ordinari. Proprio sugli incerti ci si aspettano più correzioni.` });
    }
  }
  return out;
}
export const publicSignal = ({ key, level, sentence }: Signal) => ({ key, level, sentence });

/* ---------------------------------------------------------------- operatività (S.6) */

export type PointState = {
  point: PointRow;
  assignments: AssignmentLike[];
  assessment: AssessmentRow | null;
  /** ultima versione di ogni mese caricato, dal più recente */
  periods: MetricRow[];
  /**
   * T-174: tutti i contributori della versione in preparazione (non solo l'ultimo che ha scritto): chi ha salvato il
   * progetto (o chiuso il passo 2) e chi ha salvato una verifica delle quattro condizioni.
   */
  contributors: Contributors;
};
export type Contributors = { designers: Set<string>; assessors: Set<string> };

/**
 * Versione in preparazione: quella che la prossima approvazione darà al punto (stessa regola di `approvalDecided`).
 * `lastApproved` = ultima versione approvata registrata (null se mai approvato).
 */
export const versionInProgress = (p: Pick<PointRow, 'version'>, lastApproved: number | null) => (lastApproved === null ? p.version : Math.max(p.version, lastApproved + 1));

export const metricFor = (s: PointState, period: string) => s.periods.find((m) => m.period === period) ?? null;
export const latestSignals = (s: PointState, th: Thresholds) => (s.periods[0] ? signalsOf(s.point, s.periods[0], th) : []);
export const hasAlarm = (s: PointState, th: Thresholds) => latestSignals(s, th).some((x) => x.level === 'alarm');

/** «Definita e operante» per punto: approvato, condizioni non «no», revisori attivi, dati del mese di riferimento, nessun allarme. */
export function operatingOf(s: PointState, th: Thresholds, day = ovToday()): { operating: boolean; reason: string } {
  const p = s.point;
  const ref = referencePeriod(day);
  if (p.status !== 'approved') {
    return { operating: false, reason: p.status === 'rejected' ? 'Il controllo non è stato approvato.' : p.status === 'needs_review' ? 'Il controllo è da riesaminare.' : 'Il controllo non è ancora approvato.' };
  }
  if (p.needsReviewSince && addDaysTo(p.needsReviewSince, 30) < day) return { operating: false, reason: 'Da riesaminare da più di 30 giorni.' };
  if (resultsOf(s.assessment).includes('not_satisfied')) return { operating: false, reason: 'Una delle quattro condizioni non è soddisfatta.' };
  if (!reviewersOk(p, s.assignments, day)) return { operating: false, reason: 'Mancano revisori attivi.' };
  const m = metricFor(s, ref);
  if (!m) return { operating: false, reason: `Mancano i dati di ${monthName(ref)}.` };
  const alarm = signalsOf(p, m, th).find((x) => x.level === 'alarm');
  if (alarm) return { operating: false, reason: `Allarme: ${alarm.short}.` };
  return { operating: true, reason: `Dati di ${monthName(ref)} caricati; nessun allarme.` };
}

/** I-SOR-1 su un insieme di punti, sul mese di riferimento: decisioni critiche esaminate davvero. */
export function indicatorOf(states: PointState[], th: Thresholds, day = ovToday()) {
  const ref = referencePeriod(day);
  let numerator = 0;
  let denominator = 0;
  for (const s of states) {
    const p = s.point;
    if (!p.category || p.category === 'C' || ['rejected', 'retired'].includes(p.status)) continue;
    const m = metricFor(s, ref);
    if (!m) {
      denominator += p.volumePerMonth ?? 0;
      continue;
    }
    denominator += m.totalCritical;
    const sig = signalsOf(p, m, th);
    const effective =
      p.status === 'approved' &&
      !!s.assessment &&
      !resultsOf(s.assessment).includes('not_satisfied') &&
      !sig.some((x) => x.key === 'review_time' && x.level === 'alarm') &&
      !(strict(p.category) && m.autoWithoutReview > 0);
    if (effective) numerator += m.reviewed;
  }
  // Verifiche indipendenti (V.7): «verificato» solo se ogni punto conteggiato ha una verifica di efficacia positiva
  // nell'ultimo anno; altrimenti resta «dichiarato». lastCheck = la verifica più recente.
  const counted = states.map((s) => s.point).filter((p) => p.status !== 'retired');
  const checks = counted.map((p) => p.effectivenessCheckedAt).filter((d): d is Date => !!d);
  const lastCheck = checks.length ? new Date(Math.max(...checks.map((d) => d.getTime()))).toISOString() : null;
  const yearAgo = new Date(`${addDaysTo(day, -365)}T00:00:00Z`).getTime();
  const verified =
    counted.length > 0 &&
    counted.every((p) => !!p.effectivenessCheckedAt && p.effectivenessCheckedAt.getTime() >= yearAgo && (p.effectivenessOutcome === 'effective' || p.effectivenessOutcome === 'effective_with_findings'));
  return { numerator, denominator, period: ref, provenance: verified ? ('independently_verified' as const) : ('self_declared' as const), lastCheck };
}

/** Istantanea del controllo approvato (versioni). */
export function snapshotOf(p: PointRow) {
  return {
    name: p.name,
    whereFormed: p.whereFormed,
    category: p.category,
    controlModel: p.controlModel,
    tiers: p.tiers,
    doubleValidation: p.doubleValidation,
    suspensionHolderId: p.suspensionHolderId,
    minReviewSeconds: p.minReviewSeconds,
    knownErrorRate: p.knownErrorRate,
  };
}
