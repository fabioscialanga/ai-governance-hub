/**
 * Dati simulati del presidio «Sorveglianza umana» (contratto sorv-0.2.0, docs/contratto-api-sorveglianza.md;
 * specifica docs/analisi/09-mvp2/02-sorveglianza-umana.md). Il backend vero è la verità: qui si riproducono anche gli
 * scostamenti di S.12 (percorso a 4 passi con `workflowId` = id del punto, ordine di `allowedActions`, `tiers`
 * «non richiesta», `assessed` più severa, `validFrom` degli incarichi, SoD-OVS-2 prima del gate, policy interna come
 * impostazione dell'organizzazione, una sola voce di registro per la base dei tempi, controlli in più sui dati mensili,
 * limiti del CSV, un promemoria per punto e mese, `score-1.3.0` solo a presidio attivo, giorno nel fuso Europe/Rome).
 * Unica eccezione voluta: il collegamento con «Verifiche indipendenti» (audit-0.1.0, presidio che il backend non ha
 * ancora) resta qui; senza quel presidio `engagementId` è null e `provenance` resta `self_declared`, come sul server.
 * Scenario dimostrativo del §8:
 * - Selezione CV: DP-011-01 «Scarto automatico dei candidati», categoria A, approvato da Franco il 20/11 con condizioni
 *   (competenza e tempo «in parte» → due azioni), dati del periodo di riferimento 310/310 con mediana 9 s contro 45 →
 *   allarme, verifica anticipata a Elena entro il 30/12, attività di valutazione a Giulia (titolare della sospensione);
 *   DP-011-02 «Ordine delle candidature mostrato al selezionatore», categoria B, in bozza (primo passo a Giulia).
 * - Supporto Clienti: DP-012-01, categoria C, a campione, operante (sezione leggera; perimetro per policy interna).
 * - Scoring affidabilità clienti: nel perimetro (alto rischio, incide su persone) ma senza punti.
 * - Beta: presidio spento, nessuna base per i tempi, un punto canarino CANARY-BETA-91d2.
 * Regole riprodotte: perimetro, proposta di categoria, A/D non riducibili, C vietata con effetti giuridici, SoD-7,
 * SoD-OVS-1/2, quattro condizioni con capacità calcolata, dati aggregati a schema chiuso (nessun identificativo di
 * persona), base per i tempi, segnali e allarmi calcolati dal server, versioni dei dati, isolamento per organizzazione.
 * Nessun dato per singolo operatore: solo numeri aggregati per mese e per punto decisionale (decisione U5).
 */
import { http, HttpResponse } from 'msw';
import { activeModules, db, shortOfName, isActiveUser, newId, onReset, SYS, U, userById, userDisabledHooks, USERS, type MockTask } from './data';
import { requestUser, requireRecentAuth } from './auth';
import { createOversightAction, dutyKindOf, incDb, oversightActions } from './incidents';
import { mt, mtp } from './i18n';
import { locale } from '../i18n';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type User = NonNullable<ReturnType<typeof userById>>;

const API = '*/api/v1';
const ALFA = '10000000-0000-4000-8000-000000000001';
const BETA = '10000000-0000-4000-8000-000000000002';
const BETA_CHATBOT = '30000000-0000-4000-8000-000000000102';

export const PT = {
  cv01: 'b1000000-0000-4000-8000-000000000001',
  cv02: 'b1000000-0000-4000-8000-000000000002',
  sc01: 'b1000000-0000-4000-8000-000000000003',
  beta: 'b1000000-0000-4000-8000-000000000091',
};
export const OTASK = {
  cvMetrics: '42000000-0000-4000-8000-000000000001',
  cvAlarm: '42000000-0000-4000-8000-000000000002',
  cv02Identify: '42000000-0000-4000-8000-000000000003',
  scMetrics: '42000000-0000-4000-8000-000000000004',
};


/** Valori predefiniti dei segnali (§2.5): proposte da tarare nel pilota, non soglie di legge. */
export const DEFAULT_THRESHOLDS = { timeAttentionFactor: 1.2, deviationAttentionShare: 0.5, deviationAlarmShare: 0.2 };
const PURPOSE_STATEMENT = mt('I tempi servono a valutare il presidio, non le persone');

/* ---------- Utilità ---------- */

const nowIso = () => new Date().toISOString();
/** Il giorno si calcola nel fuso Europe/Rome, come sul server (S.12, punto 11). */
const romeDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const today = () => romeDay();
const addDays = (d: string, n: number) => new Date(Date.parse(`${d.slice(0, 10)}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const OVERSIGHT_NEXT: Record<string, string> = {
  create_point: mt('Si descrive come una persona controlla quella decisione, poi il controllo va approvato.'),
  early_verification: mt('Si capisce se il controllo umano funziona davvero, prima che il problema si allarghi.'),
  oversight_approval: mt('Il controllo diventa la regola per chi esamina le decisioni.'),
  oversight_alarm: mt('La valutazione decide se servono correzioni o una verifica.'),
  oversight_assessment: mt('La valutazione decide se servono correzioni o una verifica.'),
  oversight_metrics: mt('Con i dati si vede se chi esamina controlla davvero o approva e basta.'),
};

function fail(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
  return HttpResponse.json({ error: { code, message, details } }, { status });
}
const unauthorized = () => fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
const notFound = () => fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
const forbidden = (m = mt('Operazione non consentita per il tuo ruolo')) => fail(403, 'FORBIDDEN', m);
const badField = (field: string, message: string, extra: Record<string, unknown> = {}) => fail(400, 'VALIDATION_ERROR', message, { field, ...extra });
const isOn = (tid: string) => activeModules(tid).includes('oversight');
const name = (id: string | null | undefined) => (id ? userById(id)?.name ?? null : null);
const sysName = (id: string | null | undefined) => (id ? db.systems.get(id)?.listItem.name ?? null : null);
const sysOwner = (id: string) => db.systems.get(id)?.listItem.ownerId ?? null;
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const tenantUsers = (tid: string) => USERS.filter((x) => x.tenantId === tid);
const fmtDay = (d: string | null | undefined) => (d ? new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${d.slice(0, 10)}T12:00:00Z`)) : '');
const monthName = (period: string) => new Intl.DateTimeFormat(locale(), { month: 'long', timeZone: 'UTC' }).format(new Date(`${period}-15T12:00:00Z`));
const monthYear = (period: string) => `${monthName(period)} ${period.slice(0, 4)}`;
const pct = (x: number) => `${Number((x * 100).toFixed(1)).toLocaleString(locale(), { maximumFractionDigits: 1 })}%`;
const NUM_WORD = [mt('nessuna'), mt('una'), mt('due'), mt('tre'), mt('quattro')];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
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
const isDay = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const isText = (v: unknown, min = 1, max = 2000) => typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;
const isCount = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10_000_000;

/** Mese chiuso più recente (YYYY-MM) e periodo di riferimento: il mese il cui termine di caricamento (il 10 del mese dopo) è passato. */
function monthsBack(n: number) {
  const [y, m] = today().split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1 - n, 15));
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, '0')}`;
}
export const lastClosedPeriod = () => monthsBack(1);
/** Primo mese caricabile (sorv-0.2.1, T-176): al più 24 mesi chiusi indietro, mai prima dell'entrata in esercizio. */
export function firstAllowedPeriod(activationDate: string | null = null) {
  const floor = monthsBack(24);
  const act = activationDate ? activationDate.slice(0, 7) : null;
  return act && act > floor ? act : floor;
}
export const referencePeriod = () => (Number(today().slice(8, 10)) > 10 ? monthsBack(1) : monthsBack(2));
const uploadDue = (period: string) => {
  const [y, m] = period.split('-').map(Number);
  const x = new Date(Date.UTC(y, m, 10));
  return x.toISOString().slice(0, 10);
};

/* ---------- Vocabolario ---------- */

export const CATEGORY_LABEL: Record<string, string> = { A: mt('A – critica per legge'), B: mt('B – critica per criteri interni'), C: mt('C – non critica'), D: mt('D – da approfondire (trattata come A)') };
const STATUS_LABEL: Record<string, string> = { draft: mt('In definizione'), in_approval: mt('In approvazione'), approved: mt('Approvato'), rejected: mt('Non approvato'), needs_review: mt('Da riesaminare'), retired: mt('Ritirato') };
const MODEL_LABEL: Record<string, string> = { in_the_loop: mt('Nel ciclo: una persona esamina ogni caso prima dell’effetto'), sampling: mt('A campione: si controlla una parte dei casi dopo'), mixed: mt('Misto: alcuni casi sempre, gli altri a campione, gli incerti sempre') };
const ROLE_LABEL: Record<string, string> = { primary_reviewer: mt('Revisore'), second_reviewer: mt('Secondo revisore'), escalation_authority: mt('Decide sui casi rinviati') };
const REQUIRED_LABEL: Record<string, string> = { affects_persons: mt('incide su persone'), high_risk: mt('è ad alto rischio per l’AI Act'), internal_policy: mt('una policy interna chiede la sorveglianza') };
const CONDITIONS: [string, string][] = [
  ['competence', mt('Chi controlla conosce il dominio, i limiti del sistema e il rischio di fidarsi troppo?')],
  ['authority', mt('Chi controlla può cambiare l’esito senza chiedere permesso, e senza conseguenze peggiori che se conferma?')],
  ['time_and_load', mt('Chi controlla ha davvero il tempo per esaminare ogni caso?')],
  ['traceability', mt('Restano traccia dell’esito proposto, della decisione e del perché?')],
];
const COND_SHORT: Record<string, string> = { competence: mt('competenza'), authority: mt('autorità'), time_and_load: mt('tempo'), traceability: mt('tracciatura') };
const SETUP_STEPS: [string, string][] = [['identify', mt('Quale decisione')], ['design', mt('Come si controlla')], ['conditions', mt('Quattro condizioni')], ['approval', mt('Approvazione')]];
const SETUP_CATEGORIES = ['oversight_identify', 'oversight_design', 'oversight_assessment', 'oversight_approval'];

/* ---------- Archivio ---------- */

interface Point {
  id: string; tenantId: string; systemId: string; code: string; name: string; whereFormed: string; affects: string;
  effectType: 'legal_or_similar' | 'significant' | 'minor'; reversibility: number; volumePerMonth: number | null;
  automatedWithoutReview: boolean; subjectMatter: 'employment' | 'consumer_credit' | 'other';
  category: string | null; categoryBasis: string | null; categoryRationale: string | null;
  controlModel: string | null; tiers: Json; doubleValidation: boolean; suspensionHolderId: string | null; technicalDisableAvailable: string | null;
  minReviewSeconds: { ordinary?: number } | null; minReviewSource: string | null; knownErrorRate: number | null; knownErrorSource: string | null;
  status: string; step: string | null; version: number; proposerId: string; designerId: string | null; approvedBy: string | null; approvedAt: string | null;
  /**
   * Contributori della versione in preparazione (sorv-0.2.1, T-174), in sola aggiunta: chiunque abbia salvato il
   * progetto o chiuso il passo 2 (`designers`) e chiunque abbia salvato una verifica (`assessors`). Una nuova versione
   * (dopo un'approvazione) riparte da zero. `designerId` resta l'ultimo che ha salvato (solo informativo).
   */
  contributors: { designers: string[]; assessors: string[] };
  /** T-190: giro di progettazione corrente (0 = primo); ogni rimando alla progettazione apre il giro successivo (solo storia) */
  designRound?: number;
  approvalConditions: string[]; versions: { version: number; approvedAt: string; approvedBy: string; snapshot: Json; decisionAction?: string; boardReason?: 'caio_designed' | 'caio_assessed' | 'other' | null }[];
  effectiveness: { checkedAt: string; outcome: string; engagementId?: string | null } | null; needsReviewSince: string | null;
  history: { occurredAt: string; actorName: string | null; action: string; summary: string; rationale: string | null }[];
  createdAt: string;
}
interface Assignment { id: string; tenantId: string; decisionPointId: string; userId: string; oversightRole: string; tier: string; authority: string; validFrom: string; validUntil: string | null; qualificationRequired: boolean }
interface CondResult { result: string; note: string; evidenceDocumentId?: string | null; shiftMinutes?: number | null; targetPerShift?: number | null }
interface Assessment { id: string; decisionPointId: string; version: number; assessedBy: string; assessedAt: string; conditions: Record<string, CondResult> }
interface Metric {
  id: string; tenantId: string; decisionPointId: string; period: string; totalCritical: number; reviewed: number; autoWithoutReview: number; deviations: number;
  medianReviewSeconds: { ordinary?: number } | null; uncertainCases: number | null; uncertainDeviations: number | null; missingOrRepeatedReasons: number | null;
  source: string; importedBy: string; importedAt: string; version: number;
}
interface Basis { id: string; tenantId: string; scope: 'tenant' | 'system'; systemId: string | null; documentId: string; workersInformedAt: string; registeredBy: string; registeredAt: string; revokedAt: string | null; summary?: string }
/** Policy interna dell'organizzazione (D2, sorv-0.2.0): impieghi nel perimetro anche senza persone o alto rischio. */
interface Policy { systemIds: string[]; note: string | null; updatedBy: string | null; updatedAt: string | null }
interface Doc { id: string; tenantId: string; title: string; filename: string; uploadedBy: string; uploadedAt: string; sizeBytes: number }

/**
 * Collegamenti con il presidio «Verifiche indipendenti» (bozza audit-0.1.0): la verifica anticipata nata da un allarme
 * diventa una verifica condotta lì. Se il presidio non c'è (o è spento) il valore resta null e nulla cambia.
 */
export const ovHooks: {
  engagementForAction: (actionId: string, tenantId: string) => string | null;
  /** sorv-0.3.1 (T-192): la verifica aperta, sospesa o pianificata sull'impiego in cui la persona conduce o è in squadra */
  auditTeamOf: (tenantId: string, systemId: string, userId: string) => { engagementId: string | null; engagementCode: string | null; planned: boolean; lead?: boolean; membership?: Record<string, unknown> | null; howToResolve?: string; duty?: string } | null;
} = { engagementForAction: () => null, auditTeamOf: () => null };

/** sorv-0.3.1 (T-192): chi verifica non riceve incarichi (revisore, titolare della sospensione). */
function assignabilityFail(tenantId: string, systemId: string, userId: string, field: string): Response | null {
  const x = userById(userId);
  if (x?.role === 'auditor') return fail(400, 'AUDITOR_NOT_ASSIGNABLE', mt('Un auditor non riceve incarichi operativi'), { field, userId, rule: 'SoD-AUD-6' });
  const t = ovHooks.auditTeamOf(tenantId, systemId, userId);
  if (t) return fail(409, 'AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE', mt('Chi verifica l’impiego non riceve incarichi su di esso'), { field, userId, ...t, rule: 'SoD-AUD-7' });
  return null;
}

export const ovDb = {
  points: new Map<string, Point>(),
  assignments: [] as Assignment[],
  assessments: [] as Assessment[],
  metrics: [] as Metric[],
  bases: [] as Basis[],
  documents: new Map<string, Doc>(),
  policies: new Map<string, Policy>(),
};

function hist(p: Point, actor: User | string | null, action: string, summary: string, rationale: string | null = null, at = nowIso()) {
  const actorName = typeof actor === 'string' ? name(actor) : actor?.name ?? null;
  p.history.push({ occurredAt: at, actorName, action, summary, rationale });
  // stesso fatto nella storia dell'impiego (registro append-only)
  const s = db.systems.get(p.systemId);
  const who = typeof actor === 'string' ? userById(actor) : actor;
  if (!s) return;
  db.seq += 1;
  s.audit.unshift({
    id: newId(), seq: db.seq, occurredAt: at, actorId: who?.id ?? null, actorName: who?.name ?? null, actorRole: who?.role ?? null, authMethod: 'demo',
    action, entityType: 'decision_point', entityId: p.id, systemId: p.systemId, summary: `${p.code} · ${summary}`, technicalSummary: summary, codes: [], rationale, before: null, after: null,
  });
}

/* ---------- Regole ---------- */

/** Aggiunge un contributore (mai tolto: sola aggiunta, T-174). */
function addContributor(p: Point, kind: 'designers' | 'assessors', userId: string | null | undefined) {
  if (userId && !p.contributors[kind].includes(userId)) p.contributors[kind].push(userId);
}
/** Chi ha progettato la versione in preparazione: tutti i contributori al progetto (più l'ultimo che ha salvato). */
const designersOf = (p: Point) => new Set([...p.contributors.designers, ...(p.designerId ? [p.designerId] : [])]);

function fact(systemId: string, key: string): unknown {
  return db.systems.get(systemId)?.card.profile?.facts?.find((f: Json) => f.key === key)?.value ?? null;
}
/** Perimetro (§1): incide su persone, alto rischio o policy interna. */
export function requiredBecause(systemId: string): string | null {
  const s = db.systems.get(systemId);
  if (!s || s.listItem.lifecycleStatus === 'retired') return null;
  if (fact(systemId, 'system.affectsNaturalPersons') === true) return 'affects_persons';
  if (s.listItem.aiActCategory === 'high_risk') return 'high_risk';
  if (ovDb.policies.get(s.tenantId)?.systemIds.includes(systemId)) return 'internal_policy';
  return null;
}

/** Proposta di categoria (§2.2): la piattaforma propone, una persona conferma. */
function proposalOf(p: Pick<Point, 'automatedWithoutReview' | 'effectType' | 'subjectMatter'>) {
  if (p.automatedWithoutReview && p.effectType === 'legal_or_similar') {
    return { category: 'A', basis: 'gdpr_art22', explanation: mt('Decisione basata solo sul trattamento automatizzato, con effetti giuridici o analogamente significativi sulle persone (GDPR art. 22). Da verificare con un legale.') };
  }
  // S.12, punto 8: nessun riferimento ad articoli di legge per la proposta D, solo «da verificare con un legale»
  if (p.subjectMatter === 'employment' || p.subjectMatter === 'consumer_credit') {
    return {
      category: 'D', basis: 'pending_legal_review',
      explanation: p.subjectMatter === 'employment' ? mt('Da approfondire: potrebbe valere una norma italiana sul lavoro. Finché non si decide, si tratta come A. Da verificare con un legale.') : mt('Da approfondire: potrebbe valere una norma italiana sul credito ai consumatori. Finché non si decide, si tratta come A. Da verificare con un legale.'),
    };
  }
  if (p.effectType === 'legal_or_similar' || p.effectType === 'significant') return { category: 'B', basis: 'internal_criteria', explanation: mt('Effetti rilevanti sulle persone: critica secondo i criteri interni.') };
  return { category: 'C', basis: 'none', explanation: mt('Effetti minori sulle persone: non critica.') };
}
const strict = (c: string | null) => c === 'A' || c === 'D';
const recommended = (p: Point) => (strict(p.category) ? 'in_the_loop' : p.category === 'B' ? 'mixed' : 'sampling');

/** Incarico attivo oggi: iniziato (`validFrom` ≤ oggi) e non finito (`validUntil` escluso). S.12, punto 5. */
const isActiveAssignment = (a: Pick<Assignment, 'validFrom' | 'validUntil'>) => a.validFrom <= today() && (!a.validUntil || a.validUntil > today());
/** T-191: l'incarico di una persona disattivata non conta (alla disattivazione si chiude). */
const activeAssignments = (pid: string) => ovDb.assignments.filter((a) => a.decisionPointId === pid && isActiveAssignment(a) && isActiveUser(a.userId));
function reviewersOk(p: Point) {
  const act = activeAssignments(p.id);
  const primary = act.filter((a) => a.oversightRole === 'primary_reviewer');
  if (primary.length === 0) return false;
  if (!p.doubleValidation) return true;
  const second = act.filter((a) => a.oversightRole === 'second_reviewer');
  return second.some((s) => primary.some((x) => x.userId !== s.userId));
}
const latestAssessment = (pid: string) => ovDb.assessments.filter((a) => a.decisionPointId === pid).sort((a, b) => b.assessedAt.localeCompare(a.assessedAt))[0] ?? null;
const assessedOk = (a: Assessment | null) => !!a && CONDITIONS.every(([k]) => {
  const c = a.conditions[k];
  return !!c && ['satisfied', 'partial', 'not_satisfied'].includes(c.result) && c.note.trim().length >= (c.result === 'not_satisfied' ? 10 : 50);
});
const capacityOf = (p: Point, a: Assessment | null) => {
  const t = a?.conditions.time_and_load;
  const min = p.minReviewSeconds?.ordinary;
  return t?.shiftMinutes && min ? Math.floor((t.shiftMinutes * 60) / min) : null;
};
function tiersComplete(p: Point) {
  const t = p.tiers ?? {};
  return isText(t.threshold?.rule) && isText(t.sample?.frequency) && Number.isInteger(t.sample?.size) && t.sample.size > 0 && (t.uncertainty?.available === true ? isText(t.uncertainty?.rule) : t.uncertainty?.available === false && isText(t.uncertainty?.note));
}
const categoryOk = (p: Point) => {
  if (!p.category || !isText(p.categoryRationale, 10)) return false;
  if (p.category === 'C' && p.effectType === 'legal_or_similar') return false;
  const prop = proposalOf(p).category;
  if (strict(prop) && !strict(p.category) && (p.categoryRationale ?? '').trim().length < 200) return false;
  return true;
};
/** Come il motore del server: dettaglio solo quando la condizione non è soddisfatta (o «non richiesta»). */
const cond = (key: string, label: string, satisfied: boolean, detailIfNot: string | null = null, waivable = false) => ({ key, label, satisfied, waivable, detail: satisfied ? null : detailIfNot, evidenceId: null });
const notRequired = (key: string, label: string) => ({ key, label, satisfied: true, waivable: false, detail: mt('Non richiesta in questo caso'), evidenceId: null });

/**
 * Gate dei passi (S.5, sorv-0.2.0). `since` = apertura dell'attività del passo: la verifica delle quattro condizioni
 * vale solo se salvata dopo l'apertura del passo 3 e sulla versione corrente del punto (S.12, punto 4).
 */
function conditionsFor(category: string, p: Point, since: string | null = null) {
  if (category === 'oversight_identify') {
    return [
      cond('described', mt('Indicati dove si forma la decisione, chi ne riceve l’effetto e di che tipo è'), isText(p.whereFormed) && isText(p.affects) && !!p.effectType && !!p.reversibility, mt('Completa la descrizione della decisione')),
      cond('category', mt('Categoria confermata e coerente con i fatti dell’impiego'), categoryOk(p), p.category ? mt('La categoria scelta va motivata (meno prudente della proposta: almeno 200 caratteri)') : mt('Conferma la categoria proposta o scegline un’altra motivando')),
    ];
  }
  if (category === 'oversight_design') {
    const tiersLabel = mt('Fasce definite: soglia, campione e casi incerti (o assenza dell’indicatore annotata)');
    return [
      cond('model_consistent', mt('Per le categorie A e D, esame di ogni caso prima che abbia effetto'), !!p.controlModel && (!strict(p.category) || p.controlModel === 'in_the_loop'), p.controlModel ? mt('Per le categorie A e D ogni caso va esaminato prima dell’effetto') : mt('Scegli come una persona controlla')),
      // S.12, punto 3: con un modello non misto la condizione c'è, «non richiesta»
      p.controlModel === 'mixed' ? cond('tiers', tiersLabel, tiersComplete(p), mt('Completa soglia, campione e casi incerti')) : notRequired('tiers', tiersLabel),
      cond('holder', mt('Nominata la persona che può sospendere'), !!p.suspensionHolderId && !!p.technicalDisableAvailable, mt('Indica chi può sospendere e se lo stop tecnico è disponibile')),
      cond('reviewers', mt('Revisori assegnati; con doppia validazione, due persone diverse'), reviewersOk(p), p.doubleValidation ? mt('Servono un revisore e un secondo revisore diversi, con incarico attivo') : mt('Serve almeno un revisore con incarico attivo')),
    ];
  }
  if (category === 'oversight_assessment') {
    const a = latestAssessment(p.id);
    const fresh = !!a && a.version === p.version && (!since || a.assessedAt >= since);
    return [
      cond('assessed', mt('Le quattro condizioni valutate, ciascuna con un riscontro'), fresh && assessedOk(a), mt('Valuta le quattro condizioni, ciascuna con un riscontro')),
      cond('segregation', mt('Chi verifica non ha progettato il controllo né è responsabile del sistema'), !a || (a.assessedBy !== sysOwner(p.systemId) && !designersOf(p).has(a.assessedBy)), mt('Chi ha verificato ha progettato il controllo o è responsabile dell’impiego')),
    ];
  }
  if (category === 'oversight_approval') {
    const a = latestAssessment(p.id);
    const results = a ? Object.values(a.conditions).map((c) => c.result) : [];
    return [
      cond('no_unsatisfied', mt('Nessuna delle quattro condizioni «non soddisfatta»'), !!a && !results.includes('not_satisfied'), a ? mt('Una o più condizioni non sono soddisfatte: non si può approvare') : mt('Le quattro condizioni non sono state valutate')),
      cond('model_consistent', mt('Per le categorie A e D, esame di ogni caso prima che abbia effetto'), !strict(p.category) || p.controlModel === 'in_the_loop', mt('Per le categorie A e D ogni caso va esaminato prima dell’effetto')),
      cond('reviewers', mt('Revisori assegnati; con doppia validazione, due persone diverse'), reviewersOk(p), p.doubleValidation ? mt('Servono un revisore e un secondo revisore diversi, con incarico attivo') : mt('Serve almeno un revisore con incarico attivo')),
      cond('min_time', mt('Tempo minimo d’esame stimato e documentato'), !!p.minReviewSeconds?.ordinary && isText(p.minReviewSource), mt('Manca il tempo minimo d’esame con la fonte'), true),
      cond('error_rate', mt('Tasso di errore noto del sistema, con la fonte'), p.knownErrorRate !== null && isText(p.knownErrorSource), mt('Manca il tasso di errore noto con la fonte'), true),
      cond('no_partial', mt('Nessuna condizione soddisfatta solo «in parte»'), !results.includes('partial'), mt('Le condizioni «in parte» diventano azioni con responsabile e scadenza'), true),
      cond('segregation', mt('Chi approva non ha progettato né verificato il controllo'), true),
    ];
  }
  return [];
}

/* ---------- Segnali (§2.5), calcolati solo qui ---------- */

interface Signal { key: string; level: 'attention' | 'alarm'; short: string; sentence: string }
function signalsOf(p: Point, m: Metric): Signal[] {
  const out: Signal[] = [];
  const min = p.minReviewSeconds?.ordinary;
  const med = m.medianReviewSeconds?.ordinary;
  if (min && med != null) {
    if (med < min) out.push({ key: 'review_time', level: 'alarm', short: mt('esame troppo rapido'), sentence: mt('Tempo d’esame: {med} secondi in mediana contro un minimo previsto di {min}. Il tempo mediano è inferiore al minimo previsto. Verifica se il controllo è stato svolto in modo adeguato.', { med, min }) });
    else if (med < min * DEFAULT_THRESHOLDS.timeAttentionFactor) out.push({ key: 'review_time', level: 'attention', short: mt('esame al limite del tempo minimo'), sentence: mt('Tempo d’esame: {med} secondi in mediana, appena sopra il minimo di {min}. Controlla che l’esame resti reale.', { med, min }) });
  }
  if (p.knownErrorRate && m.reviewed > 0) {
    const rate = m.deviations / m.reviewed;
    const base = mt('Esiti cambiati dalla persona: {rate} dei casi esaminati, contro un errore noto del sistema del {known}.', { rate: pct(rate), known: pct(p.knownErrorRate) });
    if (rate < p.knownErrorRate * DEFAULT_THRESHOLDS.deviationAlarmShare) out.push({ key: 'deviations', level: 'alarm', short: mt('esiti quasi mai cambiati'), sentence: `${base} ${mt('Chi esamina conferma quasi sempre: il controllo rischia di essere solo di facciata.')}` });
    else if (rate < p.knownErrorRate * DEFAULT_THRESHOLDS.deviationAttentionShare) out.push({ key: 'deviations', level: 'attention', short: mt('pochi esiti cambiati'), sentence: `${base} ${mt('Le correzioni sono meno di quante ci si aspetterebbe.')}` });
  }
  if (strict(p.category) && m.autoWithoutReview > 0) {
    out.push({ key: 'auto_without_review', level: 'alarm', short: mt('casi decisi senza esame'), sentence: mt('Casi senza esame: {n} decisioni prese in automatico senza che una persona le guardasse. Per questa categoria ogni caso va esaminato.', { n: m.autoWithoutReview }) });
  }
  if (m.uncertainCases && m.uncertainDeviations != null && m.reviewed > m.uncertainCases) {
    const ru = m.uncertainDeviations / m.uncertainCases;
    const ro = (m.deviations - m.uncertainDeviations) / (m.reviewed - m.uncertainCases);
    if (ru <= ro) out.push({ key: 'uncertain', level: 'attention', short: mt('casi incerti poco corretti'), sentence: mt('Casi incerti: cambiati {uncertain} contro {ordinary} dei casi ordinari. Proprio sugli incerti ci si aspettano più correzioni.', { uncertain: pct(ru), ordinary: pct(ro) }) });
  }
  return out;
}

/** Ultima versione dei dati di un periodo; le precedenti restano (M-VER). */
const metricFor = (pid: string, period: string) => ovDb.metrics.filter((m) => m.decisionPointId === pid && m.period === period).sort((a, b) => b.version - a.version)[0] ?? null;
function periodsOf(pid: string) {
  const periods = [...new Set(ovDb.metrics.filter((m) => m.decisionPointId === pid).map((m) => m.period))].sort().reverse();
  return periods.map((x) => metricFor(pid, x)!).filter(Boolean);
}
const latestSignals = (p: Point) => {
  const m = periodsOf(p.id)[0];
  return m ? signalsOf(p, m) : [];
};
const hasAlarm = (p: Point) => latestSignals(p).some((s) => s.level === 'alarm');

/** «Definita e operante» (§6, condizioni 1–5). */
function operatingOf(p: Point): { operating: boolean; reason: string } {
  const ref = referencePeriod();
  if (p.status === 'needs_review' && p.effectiveness?.outcome === 'not_effective') return { operating: false, reason: mt('Da riesaminare: la verifica indipendente lo ha trovato non effettivo.') };
  if (p.status !== 'approved') return { operating: false, reason: p.status === 'rejected' ? mt('Il controllo non è stato approvato.') : mt('Il controllo non è ancora approvato.') };
  if (p.needsReviewSince && addDays(p.needsReviewSince, 30) < today()) return { operating: false, reason: mt('Da riesaminare da più di 30 giorni.') };
  const a = latestAssessment(p.id);
  if (a && Object.values(a.conditions).some((c) => c.result === 'not_satisfied')) return { operating: false, reason: mt('Una delle quattro condizioni non è soddisfatta.') };
  if (!reviewersOk(p)) return { operating: false, reason: mt('Mancano revisori attivi.') };
  const m = metricFor(p.id, ref);
  if (!m) return { operating: false, reason: mt('Mancano i dati di {month}.', { month: monthName(ref) }) };
  const alarm = signalsOf(p, m).find((s) => s.level === 'alarm');
  if (alarm) return { operating: false, reason: mt('Allarme: {what}.', { what: alarm.short }) };
  if (p.effectiveness?.outcome === 'not_effective') return { operating: false, reason: mt('L’ultima verifica indipendente lo ha trovato non effettivo.') };
  return { operating: true, reason: mt('Dati di {month} caricati; nessun allarme.', { month: monthName(ref) }) };
}

/** I-SOR-1 per un insieme di punti, sul periodo di riferimento (§6). */
function indicatorOf(points: Point[]) {
  const ref = referencePeriod();
  let numerator = 0;
  let denominator = 0;
  for (const p of points) {
    if (!p.category || p.category === 'C' || ['rejected', 'retired'].includes(p.status)) continue;
    const m = metricFor(p.id, ref);
    if (!m) {
      denominator += p.volumePerMonth ?? 0;
      continue;
    }
    denominator += m.totalCritical;
    const a = latestAssessment(p.id);
    const sig = signalsOf(p, m);
    const effective = p.status === 'approved' && !!a && !Object.values(a.conditions).some((c) => c.result === 'not_satisfied') && !sig.some((s) => s.key === 'review_time' && s.level === 'alarm') && !(strict(p.category) && m.autoWithoutReview > 0);
    if (effective) numerator += m.reviewed;
  }
  const verified = points.find((p) => p.effectiveness);
  return {
    numerator, denominator, period: ref,
    provenance: verified ? 'independently_verified' : 'self_declared',
    lastCheck: verified?.effectiveness ? { date: verified.effectiveness.checkedAt, outcome: verified.effectiveness.outcome } : null,
  };
}

const basisFor = (tid: string, systemId: string | null) =>
  ovDb.bases.find((b) => b.tenantId === tid && !b.revokedAt && (b.scope === 'tenant' || (b.scope === 'system' && b.systemId === systemId))) ?? null;

/* ---------- Attività ---------- */

interface TaskOpts { id?: string; kind?: string; category: string; title: string; summaryTitle?: string; assigneeId: string | null; dueDate: string | null; point: Point; allowedActions?: string[]; actionLabels?: Json; consequenceIfIgnored?: string | null; note?: string | null; facts?: Json[]; waitingFor?: string[]; createdAt?: string }

function workflowOf(p: Point) {
  if (!p.step) return null;
  const idx = SETUP_STEPS.findIndex(([k]) => k === p.step);
  // S.12, punto 1: nessuna istanza di workflow; l'id del percorso è l'id del punto
  return { id: p.id, type: 'decision_point_setup', name: mt('Punto decisionale sotto sorveglianza'), status: 'active', startedAt: null, startedByName: name(p.proposerId), currentStep: idx + 1, totalSteps: 4, steps: SETUP_STEPS.map(([key, label], i) => ({ n: i + 1, key, label, state: i < idx ? 'done' : i === idx ? 'current' : 'todo' })), blockers: [] };
}
function makeTask(o: TaskOpts): string {
  const id = o.id ?? newId();
  const p = o.point;
  const wf = SETUP_CATEGORIES.includes(o.category) ? workflowOf(p) : null;
  const createdAt = o.createdAt ?? nowIso();
  db.tasks.set(id, {
    tenantId: p.tenantId,
    waitingFor: new Set(o.waitingFor ?? []),
    doneFor: new Set(),
    assessedBy: null,
    detail: {
      id, kind: o.kind ?? 'action', category: o.category, module: 'oversight', title: o.title, summaryTitle: o.summaryTitle ?? null,
      context: mt('Sorveglianza umana · {system} · {point}', { system: sysName(p.systemId), point: p.name }), note: o.note ?? null, dueDate: o.dueDate, dueAt: null, status: 'open', outcome: null,
      systemId: p.systemId, systemName: sysName(p.systemId), systemShortName: shortOfName(sysName(p.systemId)), workflowId: wf?.id ?? null, workflowType: wf?.type ?? null, currentStep: wf?.currentStep ?? null, totalSteps: wf ? 4 : null,
      stepLabel: wf ? SETUP_STEPS[wf.currentStep - 1][1] : null, unmetConditions: 0, assigneeId: o.assigneeId, assigneeName: name(o.assigneeId), requestedByName: null,
      createdAt, completedAt: null, consequenceIfIgnored: o.consequenceIfIgnored ?? null, facts: o.facts ?? [], evidenceId: null, controlId: null,
      workflow: wf, conditions: conditionsFor(o.category, p, createdAt), allowedActions: o.allowedActions ?? ['complete'], actionLabels: o.actionLabels ?? {},
      decisionPointId: p.id, incidentId: null, actionId: null, vendorId: null, vendorAssessmentId: null, vendorDisputeId: null, contractId: null,
    },
  });
  return id;
}
const openTasksOf = (pid: string) => [...db.tasks.values()].filter((t) => t.detail.module === 'oversight' && t.detail.decisionPointId === pid && t.detail.status === 'open');
function closeTask(t: MockTask | undefined, outcome = 'completed') {
  if (!t || t.detail.status !== 'open') return;
  t.detail.status = 'done';
  t.detail.outcome = outcome;
  t.detail.completedAt = nowIso();
  if (t.detail.assigneeId) t.doneFor.add(t.detail.assigneeId);
}
/** Le condizioni del passo si ricalcolano dopo ogni scrittura (il server resta l'autorità). */
export function refreshOversightConditions() {
  for (const t of db.tasks.values()) {
    const d = t.detail;
    if (d.module !== 'oversight' || d.status !== 'open' || !SETUP_CATEGORIES.includes(d.category)) continue;
    const p = ovDb.points.get(d.decisionPointId);
    if (!p) continue;
    d.conditions = conditionsFor(d.category, p, d.createdAt);
    d.unmetConditions = d.conditions.filter((c: Json) => !c.satisfied).length;
  }
}

/** Persone attive dell'organizzazione (T-191: chi è disattivato non approva, non verifica, non decide). */
const liveUsers = (tid: string) => tenantUsers(tid).filter((x) => isActiveUser(x.id));
/** Chi verifica le quattro condizioni: Compliance, poi Security; mai il responsabile né chi ha progettato (SoD-OVS-1). */
function pickAssessor(p: Point) {
  const excluded = new Set<string | null>([sysOwner(p.systemId), ...designersOf(p)]);
  const users = liveUsers(p.tenantId);
  return users.find((x) => x.role === 'compliance' && !excluded.has(x.id))?.id ?? users.find((x) => x.role === 'security' && !excluded.has(x.id))?.id ?? null;
}
/**
 * SoD-OVS-2 (T-174, T-190): responsabile, chi ha contribuito al progetto e chi ha verificato le quattro condizioni, in
 * QUALSIASI giro della versione in preparazione (il rimando non libera nessuno), più l'ultimo verificatore.
 */
function approvalExcluded(p: Point) {
  const a = latestAssessment(p.id);
  return new Set<string | null>([sysOwner(p.systemId), ...designersOf(p), ...p.contributors.assessors, a?.assessedBy ?? null]);
}
const ROLE_NAME: Record<string, string> = { caio: mt('il CAIO'), compliance: 'Compliance' }; // i18n-ok
/** T-190: perché nessun approvatore ordinario è ammesso, in parole semplici (stesse frasi del backend). */
function whyNoOrdinaryApprover(p: Point) {
  const excluded = approvalExcluded(p);
  const a = latestAssessment(p.id);
  const parts: string[] = [];
  for (const role of strict(p.category) ? ['caio'] : ['compliance', 'caio']) {
    const people = liveUsers(p.tenantId).filter((x) => x.role === role);
    if (!people.length) {
      parts.push(role === 'caio' ? mt('non c’è un CAIO attivo') : mt('non c’è una persona di Compliance attiva'));
      continue;
    }
    for (const x of people) {
      if (!excluded.has(x.id)) continue;
      const why = x.id === sysOwner(p.systemId) ? mt('è responsabile dell’impiego') : designersOf(p).has(x.id) ? mt('ha progettato questo controllo') : p.contributors.assessors.includes(x.id) || x.id === a?.assessedBy ? mt('ha verificato questo controllo') : null;
      if (why) parts.push(`${ROLE_NAME[role]} (${x.name}) ${why}`);
    }
  }
  return parts.join('; ') || mt('nessuna persona ammessa tra chi approva di solito');
}
/**
 * Chi approva (T-190, sorv-0.3.0): `ordinary` (A e D il CAIO; B e C Compliance, poi il CAIO), altrimenti `board` (il
 * vertice come approvatore di riserva, con il motivo), altrimenti `custodian` (il CAIO custodisce e può solo rimandare).
 */
type ApproverChoice = { who: string | null; mode: 'ordinary' | 'board' | 'custodian'; reason: string | null };
function chooseApprover(p: Point): ApproverChoice {
  const excluded = approvalExcluded(p);
  const users = liveUsers(p.tenantId);
  const first = (role: string, ex: Set<string | null>) => users.find((x) => x.role === role && !ex.has(x.id))?.id ?? null;
  const ordinary = strict(p.category) ? first('caio', excluded) : first('compliance', excluded) ?? first('caio', excluded);
  if (ordinary) return { who: ordinary, mode: 'ordinary', reason: null };
  const reason = whyNoOrdinaryApprover(p);
  const board = first('board', excluded);
  if (board) return { who: board, mode: 'board', reason };
  return { who: first('caio', new Set()), mode: 'custodian', reason };
}
function approverFacts(c: ApproverChoice) {
  if (c.mode === 'board') return [{ label: mt('Approvatore'), value: mt('Il vertice, come approvatore di riserva: {reason}', { reason: c.reason }), raw: 'board_fallback' }];
  if (c.mode === 'custodian') return [{ label: mt('Approvatore'), value: mt('Manca: nessuna persona ammessa ({reason})', { reason: c.reason }), raw: 'approver_missing' }];
  return [];
}
function approverNote(p: Point, c: ApproverChoice) {
  if (c.mode === 'board') return mt('Approva il vertice perché {reason}. Chi ha progettato o verificato il controllo non lo approva mai: il vertice è l’approvatore di riserva.', { reason: c.reason });
  if (c.mode === 'custodian') return approverMissingNote(p, !!c.who && c.who === sysOwner(p.systemId), c.reason);
  return null;
}
function approverEvent(p: Point, c: ApproverChoice, reassigned: boolean) {
  if (c.mode === 'board') hist(p, null, 'oversight.approver_board_fallback', c.who ? mt('Approvazione affidata al vertice ({name}) come approvatore di riserva: {reason}', { name: name(c.who), reason: c.reason }) : mt('Approvazione affidata al vertice come approvatore di riserva: {reason}', { reason: c.reason }));
  else if (c.mode === 'custodian') hist(p, null, 'oversight.approver_missing', mt('Nessuna persona ammessa ad approvare ({reason}; nessun membro del vertice ammesso): attività custodita dal CAIO, che può solo rimandarla alla progettazione', { reason: c.reason }));
  else if (reassigned) hist(p, null, 'oversight.approver_assigned', mt('Approvazione affidata a {name}', { name: name(c.who) ?? mt('una persona ammessa') }));
}
const auditorFor = (p: Point) => {
  const excluded = new Set([...activeAssignments(p.id).map((a) => a.userId), p.suspensionHolderId]);
  const users = liveUsers(p.tenantId);
  return users.find((x) => x.role === 'auditor' && !excluded.has(x.id))?.id ?? users.find((x) => x.role === 'caio')?.id ?? null;
};

function startStep(p: Point, step: string, actor: User | string | null) {
  p.step = step;
  const owner = sysOwner(p.systemId);
  if (step === 'identify') {
    makeTask({ category: 'oversight_identify', title: mt('Descrivere dove si forma la decisione e confermarne la categoria'), assigneeId: owner, dueDate: addDays(today(), 14), point: p });
  } else if (step === 'design') {
    makeTask({ category: 'oversight_design', title: mt('Scegliere come una persona controlla questa decisione'), assigneeId: owner, dueDate: addDays(today(), 14), point: p });
  } else if (step === 'conditions') {
    const who = pickAssessor(p);
    makeTask({ category: 'oversight_assessment', title: mt('Verificare competenza, autorità, tempo e tracciatura'), assigneeId: who, dueDate: addDays(today(), 14), point: p, note: who ? null : mt('Nessuna persona disponibile diversa da progettista e responsabile: serve un verificatore esterno.') });
  } else if (step === 'approval') {
    p.status = 'in_approval';
    const c = chooseApprover(p);
    makeTask({
      kind: 'decision', category: 'oversight_approval', title: mt('Approvare il controllo umano su questa decisione'), summaryTitle: mt('Approvare il controllo umano su «{point}» ({system})', { point: p.name, system: sysName(p.systemId) }),
      // sorv-0.3.0: il vertice di riserva ha tutte le azioni; il custode solo il rimando (lo controlla il server)
      assigneeId: c.who, dueDate: addDays(today(), 7), point: p, allowedActions: c.mode === 'custodian' ? ['request_integration'] : ['approve', 'request_integration', 'approve_with_conditions', 'reject'], // S.12, punto 2: ordine del motore
      note: approverNote(p, c),
      actionLabels: { approve: mt('Approva'), approve_with_conditions: mt('Approva con condizioni'), request_integration: mt('Rimanda alla progettazione'), reject: mt('Non approvare: questa decisione non può essere presa con il sistema') },
      consequenceIfIgnored: mt('Se non decidi, {system} non può contare su questo controllo e la sorveglianza non conta come operante.', { system: sysName(p.systemId) }),
      facts: [
        { label: mt('Decisione'), value: `${p.name} (${CATEGORY_LABEL[p.category ?? ''] ?? '—'})` },
        { label: mt('Come si controlla'), value: MODEL_LABEL[p.controlModel ?? ''] ?? '—' },
        ...approverFacts(c),
      ],
      waitingFor: actor ? [typeof actor === 'string' ? actor : actor.id] : [],
    });
    approverEvent(p, c, false);
  }
}

/**
 * sorv-0.3.0 (T-190): la nota dice l'uscita reale. Il rimando NON libera chi ha già progettato o verificato: serve una
 * persona ammessa (un altro CAIO, Compliance per B e C, o un membro del vertice che non abbia toccato il controllo).
 */
function approverMissingNote(p: Point, custodianIsOwner = false, reason: string | null = null) {
  const why = reason ? ` (${reason})` : '';
  const who = strict(p.category) ? mt('un altro CAIO') : mt('una persona di Compliance o un altro CAIO');
  if (custodianIsOwner) {
    return mt('Manca chi approva{why}, e nessun membro del vertice è ammesso. Il CAIO è responsabile dell’impiego e non può approvare. Uscita: serve una persona ammessa ({who}, o un membro del vertice che non abbia progettato né verificato il controllo), oppure affida l’impiego a un altro responsabile; l’approvazione passerà da sola alla persona ammessa.', { why, who });
  }
  return mt('Manca chi approva{why}, e nessun membro del vertice è ammesso. Puoi solo rimandare alla progettazione: chi ha già progettato o verificato resta escluso anche nel giro nuovo. Per approvare serve una persona ammessa: {who}, o un membro del vertice che non abbia progettato né verificato il controllo; appena c’è, l’approvazione passa a lei da sola.', { why, who });
}
/** T-180: attività di approvazione custodita dal CAIO perché manca una persona ammessa (segnata nei fatti). */
export const isCustodianTask = (t: MockTask | undefined) => !!t && t.detail.module === 'oversight' && t.detail.category === 'oversight_approval' && (t.detail.facts ?? []).some((f: Json) => f.raw === 'approver_missing');
/** T-190: approvazione affidata al vertice come approvatore di riserva. */
export const isBoardFallbackTask = (t: MockTask | undefined) => !!t && t.detail.module === 'oversight' && t.detail.category === 'oversight_approval' && (t.detail.facts ?? []).some((f: Json) => f.raw === 'board_fallback');
const boardReasonOf = (t: MockTask | undefined) => (t?.detail.facts ?? []).find((f: Json) => f.raw === 'board_fallback')?.value.replace(/^(Il vertice, come approvatore di riserva|The board, as fallback approver): /, '') ?? null;
const modeOf = (t: MockTask) => (isCustodianTask(t) ? 'custodian' : isBoardFallbackTask(t) ? 'board' : 'ordinary');

/**
 * T-180/T-190: ricalcolo di chi approva un punto in approvazione (rotta recompute-approver, disattivazioni e, nel
 * backend, il giro delle scadenze). L'assegnatario resta se è ancora ammesso nello stesso modo; altrimenti l'attività
 * (stessa ID) passa a chi indica `chooseApprover`, con fatti, nota e azioni del nuovo modo. True se qualcosa è cambiato.
 */
export function recomputeApprover(p: Point): boolean {
  const t = openTasksOf(p.id).find((x) => x.detail.category === 'oversight_approval');
  if (!t) return false;
  const d = t.detail;
  const c = chooseApprover(p);
  if (c.mode === modeOf(t) && c.who === d.assigneeId) return false;
  // l'approvatore ordinario attuale resta se è ancora ammesso (non disattivato, non escluso)
  if (c.mode === 'ordinary' && modeOf(t) === 'ordinary' && d.assigneeId && isActiveUser(d.assigneeId) && !approvalExcluded(p).has(d.assigneeId)) return false;
  d.assigneeId = c.who;
  d.assigneeName = name(c.who);
  d.note = approverNote(p, c);
  d.allowedActions = c.mode === 'custodian' ? ['request_integration'] : ['approve', 'request_integration', 'approve_with_conditions', 'reject'];
  d.facts = [...(d.facts ?? []).filter((f: Json) => !['approver_missing', 'board_fallback'].includes(f.raw)), ...approverFacts(c)];
  approverEvent(p, c, true);
  return true;
}

/** Promemoria del caricamento (job E10): mese chiuso non ancora caricato → attività al responsabile, scadenza il 10. */
function ensureMetricsTask(p: Point, id?: string) {
  if (p.status !== 'approved') return;
  const period = lastClosedPeriod();
  if (metricFor(p.id, period)) return;
  // S.12, punto 13: uno per punto e per mese; un promemoria vecchio ancora aperto non blocca quello del mese nuovo
  if (openTasksOf(p.id).some((t) => t.detail.category === 'oversight_metrics' && t.detail.facts?.some((f: Json) => f.raw === period))) return;
  makeTask({
    id, category: 'oversight_metrics', title: mt('Caricare i dati di sorveglianza di {month}', { month: monthYear(period) }), assigneeId: sysOwner(p.systemId), dueDate: uploadDue(period), point: p, allowedActions: [],
    note: mt('Bastano cinque numeri: decisioni in totale, esaminate, prese senza esame, esiti cambiati, tempo mediano.'), facts: [{ label: mt('Periodo'), value: monthYear(period), raw: period }],
  });
}
/** Job mensile dei promemoria (per i test): un'attività per ogni punto approvato senza i dati dell'ultimo mese chiuso. */
export function runMetricsReminders() {
  for (const p of ovDb.points.values()) if (isOn(p.tenantId)) ensureMetricsTask(p);
}

/* ---------- Visibilità e permessi ---------- */

const FULL_READERS = ['caio', 'compliance', 'security', 'auditor'];
function canSeeSystem(u: User, systemId: string) {
  const s = db.systems.get(systemId);
  if (!s || s.tenantId !== u.tenantId) return false;
  if ([...FULL_READERS, 'board'].includes(u.role)) return true;
  return u.role === 'system_owner' && s.listItem.ownerId === u.id;
}
function canSeePoint(u: User, p: Point) {
  if (p.tenantId !== u.tenantId) return false;
  if (FULL_READERS.includes(u.role)) return true;
  if (u.role === 'system_owner') return sysOwner(p.systemId) === u.id;
  if (u.role === 'hr') return activeAssignments(p.id).some((a) => a.userId === u.id);
  return false;
}
function permissionsOf(u: User, p: Point) {
  const owner = sysOwner(p.systemId) === u.id;
  const designer = ['caio', 'compliance'].includes(u.role) || owner;
  return {
    canEditIdentify: designer && p.step === 'identify',
    canEditDesign: designer && p.step === 'design',
    canAssign: (u.role === 'caio' || owner) && !['rejected', 'retired'].includes(p.status),
    canAssess: ['compliance', 'security'].includes(u.role) && !owner && !designersOf(p).has(u.id) && p.step === 'conditions',
    canRecordMetrics: (['caio', 'compliance', 'security'].includes(u.role) || owner) && p.status === 'approved',
    canRegisterTimeBasis: ['caio', 'compliance', 'hr'].includes(u.role),
  };
}
const pointsOf = (systemId: string) => [...ovDb.points.values()].filter((p) => p.systemId === systemId && p.status !== 'retired').sort((a, b) => a.code.localeCompare(b.code));
const visibleSystems = (u: User) => db.tenants[u.tenantId].systemOrder.filter((id) => requiredBecause(id) && canSeeSystem(u, id));

/* ---------- Prossimo passo (§7.5) ---------- */

const PRIORITY = ['oversight_approval', 'oversight_assessment', 'oversight_design', 'oversight_identify', 'oversight_alarm', 'oversight_metrics'];
function nextStepFor(u: User, p: Point, only?: MockTask): Json {
  const mine = only ?? openTasksOf(p.id).filter((t) => t.detail.assigneeId === u.id).sort((a, b) => PRIORITY.indexOf(a.detail.category) - PRIORITY.indexOf(b.detail.category))[0];
  const sys = sysName(p.systemId);
  const act = (kind: string, label: string, extraFields: Json = {}) => ({ kind, label, pointId: p.id, systemId: p.systemId, taskId: null, actionId: null, period: null, ...extraFields });
  if (mine) {
    const d = mine.detail;
    if (d.category === 'oversight_identify') return { heading: mt('Conferma che cosa si decide'), sentence: mt('«{point}»: controlla la descrizione e conferma la categoria proposta. Poi si passa a come si controlla.', { point: p.name }), primaryAction: act('open_step', mt('Conferma la categoria'), { taskId: d.id }), dueDate: d.dueDate };
    if (d.category === 'oversight_design') {
      return {
        heading: mt('Scegli come si controlla'),
        sentence: strict(p.category) ? mt('Per «{point}» (categoria {category}) ogni caso va esaminato prima dell’effetto: indica chi lo fa e chi può sospendere.', { point: p.name, category: p.category }) : mt('Scegli come una persona controlla «{point}»: indica chi esamina e chi può sospendere.', { point: p.name }),
        primaryAction: act('open_step', mt('Completa il controllo'), { taskId: d.id }), dueDate: d.dueDate,
      };
    }
    if (d.category === 'oversight_assessment') return { heading: mt('Tocca a te: verificare le quattro condizioni'), sentence: mt('{point}, {system}: competenza, autorità, tempo e tracciatura.', { point: p.name, system: sys }), primaryAction: act('open_step', mt('Verifica'), { taskId: d.id }), dueDate: d.dueDate };
    if (d.category === 'oversight_approval' && isCustodianTask(mine)) {
      // T-180/T-190: nessuna persona ammessa, nemmeno nel vertice; il CAIO custodisce e può solo rimandare (anche se
      // responsabile dell'impiego: il pulsante c'è, come il server accetta). Il rimando non libera chi ha lavorato al controllo.
      const who = strict(p.category) ? mt('un altro CAIO') : mt('una persona di Compliance o un altro CAIO');
      return {
        heading: mt('Manca chi approva questo controllo'),
        sentence: sysOwner(p.systemId) === u.id
          ? mt('«{point}»: sei responsabile dell’impiego e non puoi approvarlo, e nessun membro del vertice è ammesso. Puoi solo rimandarlo alla progettazione. Per approvare serve una persona ammessa ({who}, o un membro del vertice che non abbia progettato né verificato il controllo), oppure affida l’impiego a un altro responsabile: l’approvazione passerà da sola alla persona ammessa.', { point: p.name, who })
          : mt('«{point}»: hai progettato o verificato il controllo e nessun membro del vertice è ammesso. Puoi solo rimandarlo alla progettazione, ma resterai escluso anche nel giro nuovo: per approvare serve una persona ammessa ({who}, o un membro del vertice che non abbia progettato né verificato il controllo). Appena c’è, l’approvazione passa a lei da sola.', { point: p.name, who }),
        primaryAction: act('open_decision', mt('Rimanda alla progettazione'), { taskId: d.id }),
        dueDate: d.dueDate,
      };
    }
    const boardWhy = d.category === 'oversight_approval' ? boardReasonOf(mine) : null;
    if (boardWhy) {
      // T-190: il vertice approva come approvatore di riserva; la frase dice perché
      return {
        heading: mt('Tocca a te: approvare il controllo umano, come vertice'),
        sentence: mt('Approva il vertice perché {reason}. Trovi nel riepilogo ciò che serve a decidere: categoria, come si controlla, revisori e le quattro condizioni verificate.', { reason: boardWhy }),
        primaryAction: act('open_decision', mt('Apri la decisione'), { taskId: d.id }),
        dueDate: d.dueDate,
      };
    }
    if (d.category === 'oversight_approval') {
      const a = latestAssessment(p.id);
      const res = a ? Object.values(a.conditions).map((c) => c.result) : [];
      const sat = res.filter((x) => x === 'satisfied').length;
      const part = res.filter((x) => x === 'partial').length;
      const no = res.filter((x) => x === 'not_satisfied').length;
      const sentence = no
        ? mtp('Una condizione non soddisfatta: non si può approvare finché non è corretta. Puoi rimandare alla progettazione o non approvare.|{word} condizioni non soddisfatte: non si può approvare finché non è corretta. Puoi rimandare alla progettazione o non approvare.', no, { word: cap(NUM_WORD[no]) })
        : part
          ? `${mtp('{word} condizione soddisfatta|{word} condizioni soddisfatte', sat, { word: cap(NUM_WORD[sat]) })}, ${mt('{word} in parte: possono diventare azioni con scadenza.', { word: NUM_WORD[part] })}`
          : mt('Le quattro condizioni sono soddisfatte.');
      return { heading: mt('Tocca a te: approvare il controllo umano'), sentence, primaryAction: act('open_decision', mt('Apri la decisione'), { taskId: d.id }), dueDate: d.dueDate };
    }
    if (d.category === 'oversight_alarm') {
      const s = latestSignals(p).find((x) => x.level === 'alarm');
      const m = periodsOf(p.id)[0];
      const sentence = s?.key === 'review_time' && m
        ? mt('Il tempo mediano è {med} secondi contro un minimo previsto di {min} secondi. Valuta se sospendere «{point}» finché non si verifica.', { med: m.medianReviewSeconds?.ordinary, min: p.minReviewSeconds?.ordinary, point: p.name })
        : `${s?.sentence ?? mt('Un segnale è in allarme.')} ${mt('Valuta se sospendere «{point}» finché non si verifica.', { point: p.name })}`;
      return { heading: s?.key === 'review_time' ? mt('Valuta l’allarme: esame troppo rapido') : mt('Valuta l’allarme sulla sorveglianza'), sentence, primaryAction: act('open_task', mt('Registra la tua valutazione'), { taskId: d.id }), dueDate: d.dueDate };
    }
    if (d.category === 'oversight_metrics') {
      const period = lastClosedPeriod();
      return { heading: mt('Carica i dati di {month}', { month: monthName(period) }), sentence: mt('Entro il {date}. Bastano cinque numeri.', { date: fmtDay(d.dueDate) }), primaryAction: act('record_metrics', mt('Carica i dati'), { taskId: d.id, period }), dueDate: d.dueDate };
    }
  }
  const early = incDb.actions && [...incDb.actions.values()].find((a) => a.originType === 'oversight' && a.originId === p.id && a.status === 'open' && dutyKindOf(a) === 'early_verification');
  if (early && early.ownerId === u.id) {
    const eng = ovHooks.engagementForAction(early.id, p.tenantId);
    return eng
      ? { heading: mt('Verifica anticipata in corso'), sentence: mt('Allarme su {system}: la verifica dell’effettività si svolge in «Verifiche indipendenti», entro il {date}.', { system: sys, date: fmtDay(early.dueDate) }), primaryAction: act('open_engagement', mt('Apri la verifica'), { actionId: early.id, engagementId: eng }), dueDate: early.dueDate }
      : { heading: mt('Verifica anticipata richiesta'), sentence: mt('Allarme su {system}: verifica che l’esame sia effettivo entro il {date}.', { system: sys, date: fmtDay(early.dueDate) }), primaryAction: act('open_action', mt('Apri la verifica'), { actionId: early.id }), dueDate: early.dueDate };
  }
  if (p.step) {
    const t = openTasksOf(p.id).find((x) => SETUP_CATEGORIES.includes(x.detail.category));
    const stepLabel = SETUP_STEPS.find(([k]) => k === p.step)?.[1] ?? '';
    // sorv-0.2.1: CAIO e Compliance possono correggere descrizione e progetto, ma il passo lo chiude l'assegnatario:
    // il prossimo passo dice una cosa sola, senza pulsante, e spiega l'effetto di un intervento
    const who = t?.detail.assigneeName ?? null;
    const canHelp = (p.step === 'identify' || p.step === 'design') && canDesign(u, p) && t?.detail.assigneeId !== u.id;
    const help = !canHelp
      ? mt(' Non devi fare nulla per ora.')
      : p.step === 'design'
        ? ` ${mt('Puoi correggere il progetto, ma chiude il passo {who}; chi salva il progetto non potrà verificarlo né approvarlo.', { who: who ?? mt('il responsabile dell’impiego') })}`
        : ` ${mt('Puoi correggere la descrizione, ma chiude il passo {who}.', { who: who ?? mt('il responsabile dell’impiego') })}`;
    if (isCustodianTask(t)) {
      return {
        heading: mt('Manca chi approva'),
        sentence: mt('Nessuna persona ammessa può approvare, nemmeno nel vertice: chi approva non può aver progettato o verificato il controllo, in nessun giro. {custodian}. Serve una persona ammessa ({who}, o un membro del vertice che non abbia toccato il controllo): l’approvazione passerà a lei da sola.', { custodian: who ? mt('{name} (CAIO) può solo rimandarlo alla progettazione', { name: who }) : mt('Serve un CAIO'), who: strict(p.category) ? mt('un altro CAIO') : mt('una persona di Compliance o un altro CAIO') }),
        primaryAction: null, dueDate: t?.detail.dueDate ?? null,
      };
    }
    const boardWhy = t?.detail.category === 'oversight_approval' ? boardReasonOf(t) : null;
    if (boardWhy) {
      return { heading: who ? mt('In attesa di {name} (vertice)', { name: who }) : mt('In attesa del vertice'), sentence: `${mt('Approva il vertice perché {reason}', { reason: boardWhy })}${t?.detail.dueDate ? `: ${mt('entro il {date}', { date: fmtDay(t.detail.dueDate) })}` : ''}.${help}`, primaryAction: null, dueDate: t?.detail.dueDate ?? null };
    }
    // sorv-0.2.2: la data nella frase è anche in dueDate
    return { heading: who ? mt('In attesa di {name}', { name: who }) : mt('In definizione'), sentence: `${mt('Passo «{step}»', { step: stepLabel })}${t?.detail.dueDate ? `: ${mt('entro il {date}', { date: fmtDay(t.detail.dueDate) })}` : ''}.${help}`, primaryAction: null, dueDate: t?.detail.dueDate ?? null };
  }
  if (p.status === 'rejected') return { heading: mt('Controllo non approvato'), sentence: mt('Questa decisione non può essere presa con il sistema così com’è: va ristretto l’uso o ripensato il controllo.'), primaryAction: null, dueDate: null };
  const alarm = latestSignals(p).find((s) => s.level === 'alarm');
  if (alarm) {
    if (u.role === 'board') return { heading: mt('Sorveglianza: 1 allarme'), sentence: mt('{system}: {what}; verifica in corso.', { system: sys, what: alarm.key === 'review_time' ? mt('esame umano presente ma troppo rapido per essere reale') : alarm.short }), primaryAction: null, dueDate: null };
    return {
      heading: alarm.key === 'review_time' ? mt('Segui l’allarme: esame troppo rapido') : mt('Segui l’allarme: {what}', { what: alarm.short }),
      sentence: `${alarm.sentence}${early ? ` ${mt('Verifica anticipata affidata a {name} entro il {date}.', { name: name(early.ownerId), date: fmtDay(early.dueDate) })}` : ''} ${mt('Non devi fare nulla tu.')}`, primaryAction: null, dueDate: null,
    };
  }
  const op = operatingOf(p);
  if (op.operating) {
    const ref = referencePeriod();
    return { heading: mt('Controllo umano operante'), sentence: `${mt('Dati di {month} caricati; nessun segnale.', { month: monthName(ref) })} ${p.effectiveness ? mt('Ultima verifica indipendente: {date}.', { date: fmtDay(p.effectiveness.checkedAt) }) : mt('Nessuna verifica indipendente finora.')}`, primaryAction: null, dueDate: null };
  }
  return { heading: mt('Non ancora operante'), sentence: `${op.reason}${op.reason === mt('Mancano i dati di {month}.', { month: monthName(referencePeriod()) }) ? ` ${mt('Li carica {name}.', { name: name(sysOwner(p.systemId)) ?? mt('il responsabile dell’impiego') })}` : ''}`, primaryAction: null, dueDate: null };
}

/** Prossimo passo a livello di impiego: la cosa più importante per chi guarda. */
function systemNextStep(u: User, systemId: string, points: Point[]): Json {
  const owner = sysOwner(systemId);
  const canCreate = ['caio', 'compliance'].includes(u.role) || owner === u.id;
  const sys = sysName(systemId);
  if (points.length === 0) {
    const affects = requiredBecause(systemId) === 'internal_policy' ? mt('è sotto una policy interna di sorveglianza') : mt('incide su persone');
    return canCreate
      ? { heading: mt('Indica dove il sistema decide su persone'), sentence: mt('{system} {why}: servono i punti decisionali prima di poterlo considerare sorvegliato.', { system: sys, why: affects }), primaryAction: { kind: 'create_point', label: mt('Indica una decisione'), systemId, pointId: null, taskId: null, actionId: null, period: null }, dueDate: null }
      : { heading: mt('Punti decisionali da indicare'), sentence: mt('{system} {why}, ma nessuno ha ancora indicato dove decide. Lo fa {name}: non devi fare nulla tu.', { system: sys, why: affects, name: name(owner) ?? mt('il responsabile dell’impiego') }), primaryAction: null, dueDate: null };
  }
  const ranked = points.map((p) => ({ p, ns: nextStepFor(u, p) }));
  const withAction = ranked.find((x) => x.ns.primaryAction);
  if (withAction) {
    const a = withAction.ns.primaryAction;
    // dalla scheda dell'impiego si va al punto (il lavoro si fa lì), tranne la decisione che si apre in «Le mie attività»
    const label = a.kind === 'open_task' ? mt('Apri il punto') : a.label;
    return { ...withAction.ns, primaryAction: a.kind === 'open_decision' || a.kind === 'open_action' ? a : { ...a, kind: 'open_point', label } };
  }
  const alarm = ranked.find((x) => hasAlarm(x.p));
  if (alarm) return alarm.ns;
  const setup = ranked.find((x) => x.p.step);
  if (setup) return setup.ns;
  if (points.every((p) => operatingOf(p).operating)) return ranked[0].ns;
  return ranked.find((x) => !operatingOf(x.p).operating)?.ns ?? ranked[0].ns;
}

/* ---------- Viste ---------- */

const POLICY_EDITORS = ['caio', 'compliance'];
/**
 * Policy interna (sorv-0.2.1): l'elenco COMPLETO degli impieghi segnati, anche quelli già nel perimetro per legge, con
 * il motivo per cui ciascuno è nel perimetro, la nota, chi e quando.
 */
function internalPolicyView(tenantId: string) {
  const pol = ovDb.policies.get(tenantId);
  const ids = pol?.systemIds ?? [];
  return {
    systemIds: ids,
    systems: ids.map((id) => db.systems.get(id)).filter((x): x is NonNullable<typeof x> => !!x).map((x) => ({ id: x.listItem.id, code: x.listItem.code ?? null, name: x.listItem.name, requiredBecause: requiredBecause(x.listItem.id) })),
    note: pol?.note ?? null,
    updatedByName: name(pol?.updatedBy),
    updatedAt: pol?.updatedAt ?? null,
  };
}

function pointRow(p: Point, u: User) {
  const last = periodsOf(p.id)[0];
  return {
    id: p.id, code: p.code, name: p.name, category: p.category, categoryLabel: p.category ? CATEGORY_LABEL[p.category] : null, status: p.status, statusLabel: STATUS_LABEL[p.status],
    controlModel: p.controlModel, operating: operatingOf(p).operating, stepLabel: p.step ? SETUP_STEPS.find(([k]) => k === p.step)?.[1] ?? null : null,
    lastPeriod: last ? { period: last.period, totalCritical: last.totalCritical, reviewed: last.reviewed } : null,
    signals: last ? signalsOf(p, last).map(({ key, level, sentence }) => ({ key, level, sentence })) : [],
    canOpen: u.role !== 'board',
  };
}

function systemOversightView(u: User, systemId: string) {
  const because = requiredBecause(systemId);
  const points = pointsOf(systemId);
  const basis = basisFor(u.tenantId, systemId);
  const owner = sysOwner(systemId);
  return {
    systemId, systemName: sysName(systemId), systemShortName: shortOfName(sysName(systemId)), required: !!because, requiredBecause: because, requiredBecauseLabel: because ? REQUIRED_LABEL[because] : null,
    indicator: because ? indicatorOf(points) : null,
    points: points.map((p) => pointRow(p, u)),
    timeDataBasis: { registered: !!basis, registeredAt: basis?.registeredAt ?? null },
    nextStep: because ? systemNextStep(u, systemId, points) : null,
    permissions: { canCreatePoint: !!because && (['caio', 'compliance'].includes(u.role) || owner === u.id), canOpenPoints: u.role !== 'board' },
  };
}

function assessmentView(a: Assessment | null, p: Point) {
  if (!a) return null;
  const capacity = capacityOf(p, a);
  const t = a.conditions.time_and_load;
  const warnings = capacity !== null && t?.targetPerShift && t.targetPerShift > capacity ? [mt('L’obiettivo di {target} casi per turno non è compatibile con un esame reale: al massimo {capacity}.', { target: t.targetPerShift, capacity })] : [];
  return {
    version: a.version, assessedByName: name(a.assessedBy), assessedAt: a.assessedAt,
    conditions: CONDITIONS.map(([key, question]) => ({ key, question, evidenceDocumentId: null, ...(a.conditions[key] ?? { result: null, note: '' }) })),
    capacity, warnings,
  };
}

/**
 * Storia del punto (S.12, punto 10): le sue voci più le basi dei tempi che lo riguardano (organizzazione o impiego),
 * registrate dopo la nascita del punto. La base ha una sola voce di registro: qui la si mostra in lettura.
 */
function historyOf(p: Point) {
  const own = p.history.map((h, i) => ({ h, i }));
  const bases = ovDb.bases
    .filter((b) => b.tenantId === p.tenantId && b.summary && (b.scope === 'tenant' || b.systemId === p.systemId) && b.registeredAt >= p.createdAt)
    .map((b, i) => ({ h: { occurredAt: b.registeredAt, actorName: name(b.registeredBy), action: 'oversight.time_basis_registered', summary: b.summary!, rationale: null }, i: own.length + i }));
  return [...own, ...bases].sort((a, b) => b.h.occurredAt.localeCompare(a.h.occurredAt) || b.i - a.i).map((x) => x.h);
}

/** T-191: avvisi sui revisori (persona disattivata, nessun revisore attivo su un punto approvato o in approvazione). */
function reviewerWarningsOf(p: Point): string[] {
  const out = ovDb.assignments
    .filter((a) => a.decisionPointId === p.id && !isActiveUser(a.userId) && isActiveAssignment(a))
    .map((a) => mt('{name} ({role}) è disattivato: il suo incarico non conta.', { name: name(a.userId) ?? mt('Una persona'), role: (ROLE_LABEL[a.oversightRole] ?? a.oversightRole).toLowerCase() }));
  if (['approved', 'in_approval'].includes(p.status) && !reviewersOk(p)) {
    out.push(p.status === 'approved' ? mt('Manca un revisore attivo: il controllo non conta come operante finché non ne incarichi un altro.') : mt('Manca un revisore attivo: incaricane uno prima dell’approvazione.'));
  }
  return out;
}

/**
 * T-190 (sorv-0.3.0): riepilogo per decidere l'approvazione (GET /decision-points/:id/approval-brief) — quello che serve
 * al vertice approvatore di riserva, e niente di più (niente documenti, dati mensili, persone candidabili).
 */
function approvalBriefView(p: Point, t: MockTask | undefined) {
  const a = assessmentView(latestAssessment(p.id), p);
  const names = (ids: Iterable<string>) => [...new Set(ids)].map((id) => name(id)).filter((x): x is string => !!x);
  const boardWhy = boardReasonOf(t);
  const custodian = isCustodianTask(t);
  return {
    pointId: p.id, code: p.code, name: p.name, systemId: p.systemId, systemName: sysName(p.systemId), systemShortName: shortOfName(sysName(p.systemId)), systemOwnerName: name(sysOwner(p.systemId)),
    whereFormed: p.whereFormed, affects: p.affects, effectType: p.effectType, reversibility: p.reversibility, volumePerMonth: p.volumePerMonth, automatedWithoutReview: p.automatedWithoutReview,
    category: p.category, categoryLabel: p.category ? CATEGORY_LABEL[p.category] : null, categoryRationale: p.categoryRationale,
    controlModel: p.controlModel, controlModelLabel: p.controlModel ? MODEL_LABEL[p.controlModel] : null, tiers: p.tiers, doubleValidation: p.doubleValidation,
    suspensionHolderName: name(p.suspensionHolderId), technicalDisableAvailable: p.technicalDisableAvailable,
    minReviewSeconds: p.minReviewSeconds, minReviewSource: p.minReviewSource, knownErrorRate: p.knownErrorRate, knownErrorSource: p.knownErrorSource,
    status: p.status, statusLabel: STATUS_LABEL[p.status] ?? p.status, version: p.version, designRound: (p.designRound ?? 0) + 1,
    reviewers: activeAssignments(p.id).map((x) => ({ userName: name(x.userId), oversightRole: x.oversightRole, oversightRoleLabel: ROLE_LABEL[x.oversightRole] ?? x.oversightRole })),
    assessment: a ? { ...a, conditions: a.conditions.map((c: Json) => ({ ...c, evidenceDocumentId: null, hasEvidence: !!c.evidenceDocumentId })) } : null,
    contributors: { designers: names(designersOf(p)), assessors: names(p.contributors.assessors) },
    approval: t
      ? {
          taskId: t.detail.id, assigneeName: name(t.detail.assigneeId), dueDate: t.detail.dueDate,
          mode: custodian ? 'custodian' : boardWhy ? 'board' : 'ordinary',
          reason: boardWhy ?? (custodian ? (t.detail.facts ?? []).find((f: Json) => f.raw === 'approver_missing')?.value ?? null : null),
          sentence: boardWhy ? mt('Approva il vertice perché {reason}.', { reason: boardWhy }) : custodian ? mt('Manca chi approva: il CAIO può solo rimandare alla progettazione.') : null,
        }
      : null,
    history: historyOf(p).filter((h) => h.action.startsWith('oversight.') && h.action !== 'oversight.time_basis_registered').map((h) => ({ occurredAt: h.occurredAt, actorName: h.actorName, action: h.action, summary: h.summary })),
  };
}

function pointView(p: Point, u: User) {
  const perms = permissionsOf(u, p);
  const prop = proposalOf(p);
  const early = [...incDb.actions.values()].find((a) => a.originType === 'oversight' && a.originId === p.id && dutyKindOf(a) === 'early_verification' && a.status !== 'withdrawn');
  const lastClosed = lastClosedPeriod();
  const basis = basisFor(p.tenantId, p.systemId);
  const op = operatingOf(p);
  return {
    id: p.id, code: p.code, name: p.name, systemId: p.systemId, systemName: sysName(p.systemId), systemShortName: shortOfName(sysName(p.systemId)), systemOwnerName: name(sysOwner(p.systemId)),
    whereFormed: p.whereFormed, affects: p.affects, effectType: p.effectType, reversibility: p.reversibility, volumePerMonth: p.volumePerMonth,
    automatedWithoutReview: p.automatedWithoutReview, subjectMatter: p.subjectMatter,
    category: p.category, categoryLabel: p.category ? CATEGORY_LABEL[p.category] : null, categoryBasis: p.categoryBasis, categoryRationale: p.categoryRationale,
    categoryProposal: { ...prop, categoryLabel: CATEGORY_LABEL[prop.category] },
    controlModel: p.controlModel, controlModelLabel: p.controlModel ? MODEL_LABEL[p.controlModel] : null, recommendedModel: recommended(p), allowedModels: strict(p.category) ? ['in_the_loop'] : ['in_the_loop', 'sampling', 'mixed'],
    tiers: p.tiers, doubleValidation: p.doubleValidation, suspensionHolderId: p.suspensionHolderId, suspensionHolderName: name(p.suspensionHolderId),
    technicalDisableAvailable: p.technicalDisableAvailable, minReviewSeconds: p.minReviewSeconds, minReviewSource: p.minReviewSource, knownErrorRate: p.knownErrorRate, knownErrorSource: p.knownErrorSource,
    status: p.status, statusLabel: STATUS_LABEL[p.status], version: p.version, approvedByName: name(p.approvedBy), approvedAt: p.approvedAt, approvalConditions: p.approvalConditions,
    operating: op.operating, operatingReason: op.reason,
    assignments: ovDb.assignments.filter((a) => a.decisionPointId === p.id).map((a) => ({
      id: a.id, userId: a.userId, userName: name(a.userId), oversightRole: a.oversightRole, oversightRoleLabel: ROLE_LABEL[a.oversightRole], tier: a.tier, authority: a.authority,
      // T-191: l'incarico di una persona disattivata non è attivo
      validFrom: a.validFrom, validUntil: a.validUntil, qualificationRequired: a.qualificationRequired, active: isActiveAssignment(a) && isActiveUser(a.userId), userActive: isActiveUser(a.userId),
    })),
    reviewerWarnings: reviewerWarningsOf(p),
    assessment: assessmentView(latestAssessment(p.id), p),
    periods: periodsOf(p.id).slice(0, 6).map((m) => {
      const rate = m.reviewed > 0 ? m.deviations / m.reviewed : null;
      return {
        period: m.period, totalCritical: m.totalCritical, reviewed: m.reviewed, autoWithoutReview: m.autoWithoutReview, deviations: m.deviations, deviationRate: rate,
        medianReviewSeconds: m.medianReviewSeconds, uncertainCases: m.uncertainCases, uncertainDeviations: m.uncertainDeviations, missingOrRepeatedReasons: m.missingOrRepeatedReasons,
        estimatedMissedErrors: p.knownErrorRate !== null && rate !== null ? Math.max(0, Number((p.knownErrorRate - rate).toFixed(4))) : null,
        source: m.source, importedAt: m.importedAt, version: m.version, signals: signalsOf(p, m).map(({ key, level, sentence }) => ({ key, level, sentence })),
      };
    }),
    nextUpload: p.status === 'approved' && !metricFor(p.id, lastClosed) ? { period: lastClosed, dueDate: uploadDue(lastClosed) } : null,
    earlyVerification: early ? { actionId: early.id, code: early.code, status: early.status, ownerName: name(early.ownerId), dueDate: early.dueDate, engagementId: ovHooks.engagementForAction(early.id, p.tenantId) } : null,
    effectiveness: p.effectiveness ? { checkedAt: p.effectiveness.checkedAt, outcome: p.effectiveness.outcome, engagementId: p.effectiveness.engagementId ?? null } : null,
    actions: oversightActions(p.id),
    versions: p.versions.map((v) => ({ version: v.version, approvedAt: v.approvedAt, approvedByName: name(v.approvedBy) })),
    workflow: workflowOf(p),
    history: historyOf(p),
    timeDataBasis: { registered: !!basis, registeredAt: basis?.registeredAt ?? null, purposeStatement: PURPOSE_STATEMENT },
    candidates: perms.canEditDesign || perms.canAssign ? tenantUsers(p.tenantId).filter((x) => !['board'].includes(x.role)).map((x) => ({ id: x.id, name: x.name, role: x.role })) : [],
    nextStep: nextStepFor(u, p),
    permissions: perms,
  };
}

function overviewView(u: User) {
  const sysIds = visibleSystems(u);
  const allPoints = sysIds.flatMap((id) => pointsOf(id));
  const todo: Json[] = [];
  for (const t of [...db.tasks.values()].filter((x) => x.tenantId === u.tenantId && x.detail.module === 'oversight' && x.detail.status === 'open' && x.detail.assigneeId === u.id)) {
    const p = ovDb.points.get(t.detail.decisionPointId);
    if (!p) continue;
    const ns = nextStepFor(u, p, t);
    todo.push({ kind: t.detail.category, heading: ns.heading, sentence: `${ns.sentence}`, systemName: sysName(p.systemId), systemShortName: shortOfName(sysName(p.systemId)), pointId: p.id, pointName: p.name, taskId: t.detail.id, actionId: null, systemId: p.systemId, dueDate: t.detail.dueDate });
  }
  for (const a of [...incDb.actions.values()].filter((x) => x.tenantId === u.tenantId && x.originType === 'oversight' && x.ownerId === u.id && x.status === 'open' && /^Verifica anticipata/.test(x.title))) {
    const p = ovDb.points.get(a.originId ?? '');
    if (!p) continue;
    const ns = nextStepFor(u, p);
    todo.push({ kind: 'early_verification', heading: ns.heading, sentence: ns.sentence, systemName: sysName(p.systemId), systemShortName: shortOfName(sysName(p.systemId)), pointId: p.id, pointName: p.name, taskId: null, actionId: a.id, engagementId: ovHooks.engagementForAction(a.id, p.tenantId), systemId: p.systemId, dueDate: a.dueDate });
  }
  for (const id of sysIds) {
    if (pointsOf(id).length === 0 && (sysOwner(id) === u.id)) {
      todo.push({ kind: 'create_point', heading: mt('Indica dove il sistema decide su persone'), sentence: mt('{system} {why}: servono i punti decisionali.', { system: sysName(id), why: requiredBecause(id) === 'internal_policy' ? mt('è sotto una policy interna di sorveglianza') : mt('incide su persone') }), systemName: sysName(id), systemShortName: shortOfName(sysName(id)), pointId: null, pointName: null, taskId: null, actionId: null, systemId: id, dueDate: null });
    }
  }
  todo.sort((a, b) => String(a.dueDate ?? '9999').localeCompare(String(b.dueDate ?? '9999')));
  // 0.10.0: come `OVERSIGHT_NEXT` del server
  for (const x of todo) x.whatHappensNext = OVERSIGHT_NEXT[String(x.kind)] ?? null;
  const systems = sysIds.map((id) => {
    const pts = pointsOf(id);
    const rows = pts.map((p) => pointRow(p, u));
    const alarmP = pts.find(hasAlarm);
    const setupP = pts.find((p) => p.step);
    const allOp = pts.length > 0 && pts.every((p) => operatingOf(p).operating);
    const early = alarmP ? [...incDb.actions.values()].find((a) => a.originType === 'oversight' && a.originId === alarmP.id && a.status === 'open' && dutyKindOf(a) === 'early_verification') : undefined;
    let level = 'ok';
    let sentence: string;
    if (pts.length === 0) {
      level = 'todo';
      sentence = mt('Nessuna decisione indicata: servono i punti decisionali.');
    } else if (alarmP) {
      level = 'alarm';
      const s = latestSignals(alarmP).find((x) => x.level === 'alarm')!;
      sentence = `${mt('Allarme su «{point}»: {what}.', { point: alarmP.name, what: s.short })}${early ? ` ${mt('Verifica anticipata entro il {date}.', { date: fmtDay(early.dueDate) })}` : ''}`;
    } else if (setupP) {
      level = 'todo';
      const t = openTasksOf(setupP.id).find((x) => SETUP_CATEGORIES.includes(x.detail.category));
      sentence = `${mt('«{point}» in definizione: passo «{step}»', { point: setupP.name, step: SETUP_STEPS.find(([k]) => k === setupP.step)?.[1] })}${t?.detail.assigneeName ? mt(', tocca a {name}', { name: t.detail.assigneeName }) : ''}.`;
    } else if (allOp) {
      sentence = mt('Controllo umano operante: dati di {month} caricati, nessun segnale.', { month: monthName(referencePeriod()) });
    } else {
      level = 'attention';
      sentence = operatingOf(pts.find((p) => !operatingOf(p).operating)!).reason;
    }
    if (level === 'ok' && pts.some((p) => latestSignals(p).some((s) => s.level === 'attention'))) {
      level = 'attention';
      sentence = mt('Operante, con un segnale da tenere d’occhio: {what}.', { what: latestSignals(pts.find((p) => latestSignals(p).length)!)[0].short });
    }
    const approved = pts.find((p) => p.status === 'approved' && !metricFor(p.id, lastClosedPeriod()));
    return {
      systemId: id, systemName: sysName(id), systemShortName: shortOfName(sysName(id)), ownerName: name(sysOwner(id)), requiredBecause: requiredBecause(id), requiredBecauseLabel: REQUIRED_LABEL[requiredBecause(id) ?? ''] ?? null,
      level, sentence, operating: allOp, points: rows,
      nextUpload: approved ? { period: lastClosedPeriod(), dueDate: uploadDue(lastClosedPeriod()) } : null,
    };
  });
  const order: Record<string, number> = { alarm: 0, todo: 1, attention: 2, ok: 3 };
  systems.sort((a, b) => order[a.level] - order[b.level]);
  const abd = allPoints.filter((p) => p.category && p.category !== 'C' && !['rejected', 'retired'].includes(p.status));
  const ind1 = indicatorOf(allPoints);
  const basis = basisFor(u.tenantId, null);
  const earlyOpen = [...incDb.actions.values()].filter((a) => a.tenantId === u.tenantId && a.originType === 'oversight' && a.status === 'open' && dutyKindOf(a) === 'early_verification' && allPoints.some((p) => p.id === a.originId)).length;
  return {
    asOf: nowIso(), period: referencePeriod(),
    todo: u.role === 'board' ? [] : todo,
    systems,
    indicators: [
      { code: 'I-SOR-1', label: mt('Decisioni critiche esaminate davvero'), numerator: ind1.numerator, denominator: ind1.denominator, value: ind1.denominator ? Number(((ind1.numerator / ind1.denominator) * 100).toFixed(1)) : null, note: `${mt('Periodo: {month}. Approssimazione a livello di punto decisionale, con dati aggregati.', { month: monthYear(ind1.period) })} ${ind1.provenance === 'self_declared' ? mt('Autodichiarato: nessuna verifica indipendente.') : mt('Verificato in modo indipendente.')}`, provenance: ind1.provenance },
      { code: 'I-SOR-2', label: mt('Punti critici approvati'), numerator: abd.filter((p) => p.status === 'approved' && !p.needsReviewSince).length, denominator: abd.length, value: null, note: mt('Categorie A, B e D.'), provenance: null },
      { code: 'I-SOR-3', label: mt('Impieghi con i punti decisionali indicati'), numerator: sysIds.filter((id) => pointsOf(id).length > 0).length, denominator: sysIds.length, value: null, note: mt('Un impiego senza punti resta nel conteggio.'), provenance: null },
      { code: 'I-SOR-4', label: mt('Segnali in allarme · verifiche anticipate aperte'), numerator: allPoints.filter(hasAlarm).length, denominator: null, value: earlyOpen, note: mt('Segnali, non obiettivi.'), provenance: null },
      // sorv-0.3.1 (T-195)
      (() => {
        const bf = boardFallbacks(u.tenantId);
        return { code: 'I-SOR-5', label: mt('Controlli approvati dal vertice perché il CAIO li ha progettati (12 mesi)'), numerator: bf.caioDesigned, denominator: bf.approvals, value: bf.share === null ? null : Number((bf.share * 100).toFixed(1)), note: mt('Un segnale sull’organizzazione: se è alto, il CAIO progetta spesso i controlli che dovrebbe approvare.'), provenance: null };
      })(),
    ],
    thresholds: { ...DEFAULT_THRESHOLDS, source: 'default', note: mt('Valori proposti dalla piattaforma, da tarare nel pilota: non sono soglie di legge.') },
    timeDataBasis: basis ? { registered: true, scope: basis.scope, registeredAt: basis.registeredAt, registeredByName: name(basis.registeredBy), workersInformedAt: basis.workersInformedAt, documentTitle: ovDb.documents.get(basis.documentId)?.title ?? null, purposeStatement: PURPOSE_STATEMENT } : { registered: false, scope: null, registeredAt: null, registeredByName: null, workersInformedAt: null, documentTitle: null, purposeStatement: PURPOSE_STATEMENT },
    // sorv-0.2.1: la policy interna solo per i ruoli di lettura piena; il permesso di cambiarla lo calcola il server
    internalPolicy: FULL_READERS.includes(u.role) ? internalPolicyView(u.tenantId) : null,
    permissions: { canOpenPoints: u.role !== 'board', canRegisterTimeBasis: ['caio', 'compliance', 'hr'].includes(u.role), canEditInternalPolicy: POLICY_EDITORS.includes(u.role) },
  };
}

/* ---------- Blocchi su rotte esistenti ---------- */

/**
 * Chi vede le voci del presidio nei registri (sorv-0.2.1, T-178, S.8): le voci di un punto solo a chi vede il punto;
 * le basi dei tempi ai ruoli di lettura piena e al responsabile di quell'impiego; le altre voci `oversight.*`
 * (documenti, policy, import) ai soli ruoli di lettura piena; completamento delle attività di un punto solo a chi vede
 * l'attività. Le altre voci non cambiano.
 */
export function oversightAuditVisible(u: User, e: Json): boolean {
  if (!e) return false;
  if (e.entityType === 'decision_point') {
    const p = ovDb.points.get(String(e.entityId ?? ''));
    return !!p && canSeePoint(u, p);
  }
  if (e.entityType === 'time_data_basis') return FULL_READERS.includes(u.role) || (!!e.systemId && sysOwner(e.systemId) === u.id);
  if (e.entityType === 'task') {
    const t = db.tasks.get(String(e.entityId ?? ''));
    if (!t || t.detail.module !== 'oversight') return true;
    const p = ovDb.points.get(t.detail.decisionPointId);
    return t.detail.assigneeId === u.id || (!!p && canSeePoint(u, p));
  }
  if (typeof e.action === 'string' && e.action.startsWith('oversight.')) return FULL_READERS.includes(u.role);
  return true;
}

/* ---------- sorv-0.3.1 (T-195): approvazioni del vertice di riserva negli ultimi 12 mesi ---------- */

const BOARD_REASON_LABEL: Record<string, string> = {
  caio_designed: mt('il CAIO aveva progettato il controllo'),
  caio_assessed: mt('il CAIO aveva verificato le quattro condizioni'),
  other: mt('il CAIO non poteva approvare per un altro motivo'),
};
export function boardFallbacks(tenantId: string) {
  const to = new Date();
  const fromD = new Date(to);
  fromD.setUTCMonth(fromD.getUTCMonth() - 12);
  const periodFrom = fromD.toISOString().slice(0, 10);
  const rows = [...ovDb.points.values()].filter((p) => p.tenantId === tenantId)
    .flatMap((p) => p.versions.filter((v) => v.approvedAt.slice(0, 10) >= periodFrom).map((v) => ({ p, v })));
  const byBoardRows = rows.filter(({ v }) => userById(v.approvedBy)?.role === 'board');
  const approvals = rows.length;
  const caioDesigned = byBoardRows.filter(({ v }) => v.boardReason === 'caio_designed').length;
  const share = approvals ? Number((caioDesigned / approvals).toFixed(3)) : null;
  const sentence = !approvals
    ? mt('Nessun controllo approvato negli ultimi 12 mesi.')
    : byBoardRows.length === 0
      ? mtp('Negli ultimi 12 mesi un controllo è stato approvato, nessuno dal vertice al posto del CAIO.|Negli ultimi 12 mesi {count} controlli sono stati approvati, nessuno dal vertice al posto del CAIO.', approvals)
      : `${mt('Negli ultimi 12 mesi il vertice ha approvato {n} su {total} controlli al posto del CAIO', { n: byBoardRows.length, total: approvals })}${caioDesigned ? mtp('; in {count} caso perché il CAIO li aveva progettati|; in {count} casi perché il CAIO li aveva progettati', caioDesigned) : ''}.`;
  return {
    periodFrom, periodTo: to.toISOString().slice(0, 10), approvals, byBoard: byBoardRows.length, caioDesigned, share, sentence,
    cases: byBoardRows.map(({ p, v }) => ({
      versionId: `${p.id}:${v.version}`, decisionPointId: p.id, code: p.code ?? null, name: p.name, version: v.version, systemId: p.systemId, systemName: sysName(p.systemId), systemShortName: shortOfName(sysName(p.systemId)),
      approvedAt: v.approvedAt, approvedByName: name(v.approvedBy), decisionAction: v.decisionAction ?? 'approve', reason: v.boardReason ?? 'other', reasonLabel: BOARD_REASON_LABEL[v.boardReason ?? 'other'],
    })).sort((a, b) => b.approvedAt.localeCompare(a.approvedAt) || a.versionId.localeCompare(b.versionId)),
  };
}

/** `oversight` di GET /dashboard: null a presidio spento o per chi non vede la sorveglianza. */
export function oversightDashboard(u: User) {
  if (!isOn(u.tenantId) || ['hr', 'procurement'].includes(u.role)) return null;
  const ids = visibleSystems(u);
  return {
    required: ids.length,
    operating: ids.filter((id) => {
      const pts = pointsOf(id);
      return pts.length > 0 && pts.every((p) => operatingOf(p).operating);
    }).length,
    alarms: ids.flatMap((id) => pointsOf(id)).filter(hasAlarm).length,
    // sorv-0.3.1 (T-195)
    boardFallback: (() => {
      const bf = boardFallbacks(u.tenantId);
      return { caioDesigned: bf.caioDesigned, byBoard: bf.byBoard, approvals: bf.approvals, share: bf.share, periodFrom: bf.periodFrom };
    })(),
  };
}
export const oversightOn = (tid: string) => isOn(tid);

/**
 * Indicatore di governance (S.12, punto 15): a presidio attivo le regole diventano `score-1.3.0` e la componente
 * «Sorveglianza umana» conta gli impieghi nel perimetro con il controllo definito e operante (un impiego senza punti
 * conta come scoperto), con `provenance`. A presidio spento la governance resta quella di prima (`score-1.2.0`).
 */
export function withOversightScore(gov: Json, tenantId: string): Json {
  if (!gov || !isOn(tenantId)) return gov;
  const ids = db.tenants[tenantId]?.systemOrder.filter((id) => requiredBecause(id)) ?? [];
  const operating = ids.filter((id) => {
    const pts = pointsOf(id);
    return pts.length > 0 && pts.every((p) => operatingOf(p).operating);
  }).length;
  const components = (gov.components ?? []).map((c: Json) =>
    c.key === 'human_oversight'
      ? { ...c, label: mt('impieghi con controllo umano definito e operante'), numerator: operating, denominator: ids.length, provenance: 'self_declared' }
      : c,
  );
  const active = components.filter((c: Json) => c.status !== 'informational' && c.denominator > 0);
  const weight = active.reduce((s: number, c: Json) => s + (c.weight ?? 0), 0);
  const score = weight > 0 ? Math.round((active.reduce((s: number, c: Json) => s + (c.weight ?? 0) * (c.numerator / c.denominator), 0) / weight) * 100) : gov.score;
  const from = gov.rulesVersion;
  return {
    ...gov,
    score,
    rulesVersion: 'score-1.3.0',
    components,
    changeReasons: (gov.changeReasons ?? []).map((r: string) => (from ? r.split(from).join('score-1.3.0') : r)),
  };
}

/* ---------- Dati aggregati ---------- */

const METRIC_FIELDS = ['period', 'totalCritical', 'reviewed', 'autoWithoutReview', 'deviations', 'medianReviewSeconds', 'uncertainCases', 'uncertainDeviations', 'missingOrRepeatedReasons'];
/** Controlli dello schema chiuso (§2.5): l'errore è { status, code, message, field }. */
function checkMetrics(p: Point, b: Json): { status: number; code: string; message: string; field: string } | null {
  const bad = (field: string, message: string) => ({ status: 400, code: 'VALIDATION_ERROR', message, field });
  const x = Object.keys(b).filter((k) => !METRIC_FIELDS.includes(k));
  if (x.length) return bad(x[0], mt('Campo non previsto: {field}. Si caricano solo numeri aggregati, mai dati di singole persone.', { field: x[0] }));
  if (typeof b.period !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(b.period)) return bad('period', mt('Indica il mese (AAAA-MM).'));
  if (b.period > lastClosedPeriod()) return bad('period', mt('Si caricano solo mesi già chiusi.'));
  // sorv-0.2.1 (T-176): al più 24 mesi chiusi indietro, mai prima dell'entrata in esercizio dell'impiego
  const activation: string | null = db.systems.get(p.systemId)?.card?.identity?.activationDate ?? null;
  const first = firstAllowedPeriod(activation);
  if (b.period < first) return bad('period', `${mt('Mese troppo vecchio: si caricano i dati da {month} in poi', { month: monthYear(first) })}${activation && activation.slice(0, 7) === first ? mt(' (entrata in esercizio dell’impiego)') : mt(' (al più 24 mesi indietro)')}.`);
  for (const k of ['totalCritical', 'reviewed', 'autoWithoutReview', 'deviations']) if (!isCount(b[k])) return bad(k, mt('Scrivi un numero intero, zero o più.'));
  for (const k of ['uncertainCases', 'uncertainDeviations', 'missingOrRepeatedReasons']) if (b[k] != null && !isCount(b[k])) return bad(k, mt('Scrivi un numero intero, zero o più.'));
  if (b.reviewed + b.autoWithoutReview !== b.totalCritical) return bad('totalCritical', mt('Le decisioni esaminate ({reviewed}) più quelle senza esame ({auto}) devono dare il totale ({total}).', { reviewed: b.reviewed, auto: b.autoWithoutReview, total: b.totalCritical }));
  if (b.deviations > b.reviewed) return bad('deviations', mt('Gli esiti cambiati non possono essere più delle decisioni esaminate.'));
  if (b.uncertainCases != null && b.uncertainCases > b.totalCritical) return bad('uncertainCases', mt('I casi incerti non possono essere più del totale.'));
  if (b.uncertainDeviations != null && (b.uncertainCases == null || b.uncertainDeviations > b.uncertainCases)) return bad('uncertainDeviations', mt('Gli esiti cambiati sui casi incerti non possono essere più dei casi incerti.'));
  // S.12, punto 11: controlli in più del server
  if (b.uncertainDeviations != null && b.uncertainDeviations > b.deviations) return bad('uncertainDeviations', mt('Gli esiti cambiati sui casi incerti non possono essere più degli esiti cambiati.'));
  if (b.missingOrRepeatedReasons != null && b.missingOrRepeatedReasons > b.reviewed) return bad('missingOrRepeatedReasons', mt('Le motivazioni mancanti o ripetute non possono essere più delle decisioni esaminate.'));
  if (b.medianReviewSeconds != null) {
    const ms = b.medianReviewSeconds;
    if (typeof ms !== 'object' || Array.isArray(ms) || Object.keys(ms).some((k) => !['ordinary', 'aboveThreshold', 'uncertain'].includes(k)) || Object.values(ms).some((v) => !Number.isInteger(v) || (v as number) < 0 || (v as number) > 86_400)) {
      return bad('medianReviewSeconds', mt('Tempo mediano non valido: secondi interi per tipo di caso.'));
    }
    if (!basisFor(p.tenantId, p.systemId)) return { status: 409, code: 'TIME_DATA_BASIS_MISSING', message: mt('Per caricare i tempi registra prima la base: chi è informato e perché.'), field: 'medianReviewSeconds' };
  }
  // sorv-0.2.2: al più 5 versioni per punto e mese
  const prevVersion = metricFor(p.id, b.period)?.version ?? 0;
  if (prevVersion >= MAX_METRICS_VERSIONS) {
    return { status: 409, code: 'METRICS_VERSION_LIMIT', message: mt('I dati di {month} sono già stati caricati {max} volte per questo punto: non si possono caricare altre versioni. Se i numeri sono ancora sbagliati, annotalo e chiedi al CAIO di valutarlo.', { month: monthYear(b.period), max: MAX_METRICS_VERSIONS }), field: 'period' };
  }
  return null;
}
const MAX_METRICS_VERSIONS = 5;

function applyMetrics(p: Point, b: Json, u: User, source: string, at = nowIso()) {
  const prev = metricFor(p.id, b.period);
  const m: Metric = {
    id: newId(), tenantId: p.tenantId, decisionPointId: p.id, period: b.period, totalCritical: b.totalCritical, reviewed: b.reviewed, autoWithoutReview: b.autoWithoutReview, deviations: b.deviations,
    medianReviewSeconds: b.medianReviewSeconds ?? null, uncertainCases: b.uncertainCases ?? null, uncertainDeviations: b.uncertainDeviations ?? null, missingOrRepeatedReasons: b.missingOrRepeatedReasons ?? null,
    source, importedBy: u.id, importedAt: at, version: (prev?.version ?? 0) + 1,
  };
  ovDb.metrics.push(m);
  hist(p, u, 'oversight.metrics_imported', `${mt('Caricati i dati di {month}', { month: monthYear(m.period) })}${prev ? ` ${mt('(versione {n}: la precedente resta leggibile)', { n: m.version })}` : ''}`, null, at);
  const signals = signalsOf(p, m);
  const actionsCreated: Json[] = [];
  for (const t of openTasksOf(p.id)) if (t.detail.category === 'oversight_metrics' && t.detail.facts?.some((f: Json) => f.raw === m.period)) closeTask(t);
  if (signals.some((s) => s.level === 'alarm')) {
    const hasEarly = [...incDb.actions.values()].some((a) => a.originType === 'oversight' && a.originId === p.id && ['open', 'declared_done'].includes(a.status) && dutyKindOf(a) === 'early_verification');
    if (!hasEarly) {
      const owner = auditorFor(p);
      if (owner) {
        const a = createOversightAction({
          tenantId: p.tenantId, pointId: p.id, systemId: p.systemId, title: mt('Verifica anticipata dell’effettività: {point}', { point: lower(p.name) }), ownerId: owner, dueDate: addDays(at, 30), dutyKind: 'early_verification',
          closureCriterion: mt('Esame effettivo verificato su un campione di casi del periodo, con l’esito registrato'), expectedEvidence: mt('Rapporto di verifica con il campione esaminato'), createdBy: u.id, createdAt: at, kind: 'detective',
        });
        actionsCreated.push({ ...a, kind: 'early_verification' });
        hist(p, null, 'oversight.early_verification_requested', mt('Allarme: verifica anticipata {code} affidata a {name}', { code: a.code, name: name(owner) }), null, at);
      }
    }
    if (p.suspensionHolderId && !openTasksOf(p.id).some((t) => t.detail.category === 'oversight_alarm')) {
      const s = signals.find((x) => x.level === 'alarm')!;
      makeTask({
        category: 'oversight_alarm', title: mt('Valutare se sospendere: {point}', { point: p.name.charAt(0).toLowerCase() + p.name.slice(1) }), assigneeId: p.suspensionHolderId, dueDate: addDays(at, 3), point: p, createdAt: at,
        consequenceIfIgnored: mt('Finché nessuno valuta, la decisione continua a essere presa con un controllo che i dati dicono non reale.'),
        facts: [{ label: mt('Segnale'), value: s.sentence }, { label: mt('Periodo'), value: monthYear(m.period), raw: m.period }],
      });
    }
  }
  refreshOversightConditions();
  return { metrics: { ...m, importedByName: name(m.importedBy) }, signals: signals.map(({ key, level, sentence }) => ({ key, level, sentence })), actionsCreated };
}

/* ---------- Seed (§8) ---------- */

function addPoint(p: Partial<Point> & Pick<Point, 'id' | 'tenantId' | 'systemId' | 'code' | 'name' | 'whereFormed' | 'affects' | 'effectType' | 'reversibility' | 'proposerId'>): Point {
  const full: Point = {
    volumePerMonth: null, automatedWithoutReview: false, subjectMatter: 'other', category: null, categoryBasis: null, categoryRationale: null, controlModel: null, tiers: null, doubleValidation: false,
    suspensionHolderId: null, technicalDisableAvailable: null, minReviewSeconds: null, minReviewSource: null, knownErrorRate: null, knownErrorSource: null, status: 'draft', step: null, version: 1,
    designerId: null, approvedBy: null, approvedAt: null, approvalConditions: [], versions: [], effectiveness: null, needsReviewSince: null, history: [], createdAt: nowIso(),
    contributors: { designers: [], assessors: [] }, ...p,
  };
  ovDb.points.set(full.id, full);
  return full;
}
const snapshot = (p: Point) => ({ name: p.name, whereFormed: p.whereFormed, category: p.category, controlModel: p.controlModel, tiers: p.tiers, doubleValidation: p.doubleValidation, suspensionHolderId: p.suspensionHolderId, minReviewSeconds: p.minReviewSeconds, knownErrorRate: p.knownErrorRate });

function seed() {
  ovDb.points.clear();
  ovDb.assignments.length = 0;
  ovDb.assessments.length = 0;
  ovDb.metrics.length = 0;
  ovDb.bases.length = 0;
  ovDb.documents.clear();
  ovDb.policies.clear();

  /* Policy interna dell'organizzazione (D2): Supporto Clienti in Alfa, il chatbot in Beta */
  ovDb.policies.set(ALFA, { systemIds: [SYS.supportoClienti], note: mt('Policy interna dimostrativa: sorveglianza anche sui canali con i clienti.'), updatedBy: U.franco, updatedAt: '2026-10-01T09:00:00.000Z' });
  ovDb.policies.set(BETA, { systemIds: [BETA_CHATBOT], note: null, updatedBy: U.anna, updatedAt: '2026-10-01T09:00:00.000Z' });

  // Presidio nell'elenco dei presidi (attivo in Alfa, spento in Beta)
  for (const [tid, active] of [[ALFA, true], [BETA, false]] as const) {
    const mods = db.tenants[tid]?.modules;
    if (mods && !mods.some((m: Json) => m.key === 'oversight')) {
      mods.push({ key: 'oversight', label: mt('Sorveglianza umana'), description: mt('Punti decisionali, controllo umano e dati aggregati mensili.'), alwaysOn: false, active, changedAt: '2026-12-01T09:00:00.000Z', requiresSecondApproval: true, activationRequiresSecondApproval: true, pendingChange: null });
    }
  }

  /* Base per i tempi (Alfa, 2/10/2026) */
  const docId = 'b2000000-0000-4000-8000-000000000001';
  ovDb.documents.set(docId, { id: docId, tenantId: ALFA, title: mt('Informativa ai selezionatori sulla raccolta dei tempi d’esame (esempio)'), filename: 'informativa-tempi-esame.pdf', uploadedBy: U.laura, uploadedAt: '2026-10-02T09:00:00.000Z', sizeBytes: 120_000 });
  ovDb.bases.push({ id: newId(), tenantId: ALFA, scope: 'tenant', systemId: null, documentId: docId, workersInformedAt: '2026-09-30', registeredBy: U.laura, registeredAt: '2026-10-02T09:10:00.000Z', revokedAt: null, summary: mt('Registrata la base per i dati sui tempi per tutta l’organizzazione: persone informate il 30 settembre 2026 («Informativa ai selezionatori sulla raccolta dei tempi d’esame (esempio)»)') });

  const ref = referencePeriod();

  /* DP-011-01 · Scarto automatico dei candidati (A, approvato con condizioni, allarme) */
  const cv1 = addPoint({
    id: PT.cv01, tenantId: ALFA, systemId: SYS.selezioneCv, code: 'DP-011-01', name: mt('Scarto automatico dei candidati'),
    whereFormed: mt('Le candidature con punteggio sotto 40 non arrivano al selezionatore: la soglia decide.'), affects: mt('Candidati'), effectType: 'legal_or_similar', reversibility: 3,
    volumePerMonth: 300, automatedWithoutReview: true, category: 'A', categoryBasis: 'gdpr_art22', categoryRationale: mt('Confermata la proposta: lo scarto sotto soglia è deciso solo dal sistema e preclude il colloquio.'),
    controlModel: 'in_the_loop', doubleValidation: false, suspensionHolderId: U.giulia, technicalDisableAvailable: 'yes',
    minReviewSeconds: { ordinary: 45 }, minReviewSource: mt('Stima di settembre 2026 su 40 casi cronometrati, approvata da Laura Conti'), knownErrorRate: 0.04, knownErrorSource: mt('Prova su 200 candidature, settembre 2026'),
    status: 'approved', version: 1, proposerId: U.giulia, designerId: U.giulia, approvedBy: U.franco, approvedAt: '2026-11-20T15:00:00.000Z',
    approvalConditions: [mt('Formazione sui limiti del sistema per i selezionatori non formati'), mt('Riportare l’obiettivo di casi per turno entro la capacità')], createdAt: '2026-11-03T10:00:00.000Z',
    contributors: { designers: [U.giulia], assessors: [U.laura] },
  });
  cv1.history.push(
    { occurredAt: '2026-11-03T10:00:00.000Z', actorName: name(U.giulia), action: 'oversight.point_created', summary: mt('Punto decisionale indicato; proposta A – critica per legge'), rationale: null },
    { occurredAt: '2026-11-10T10:00:00.000Z', actorName: name(U.giulia), action: 'oversight.design_saved', summary: mt('Controllo nel ciclo: il selezionatore esamina ogni esclusione prima della comunicazione'), rationale: null },
    { occurredAt: '2026-11-18T16:00:00.000Z', actorName: name(U.laura), action: 'oversight.conditions_assessed', summary: mt('Quattro condizioni: 2 soddisfatte, 2 in parte, 0 non soddisfatte'), rationale: null },
    { occurredAt: '2026-11-20T15:00:00.000Z', actorName: name(U.franco), action: 'oversight.point_approved', summary: mt('Approvato con condizioni (versione 1)'), rationale: mt('Il controllo è nel ciclo; competenza e carico vanno corretti con le due azioni.') },
  );
  cv1.versions.push({ version: 1, approvedAt: cv1.approvedAt!, approvedBy: U.franco, snapshot: snapshot(cv1) });
  ovDb.assignments.push({ id: newId(), tenantId: ALFA, decisionPointId: cv1.id, userId: U.davide, oversightRole: 'primary_reviewer', tier: 'all', authority: mt('Conferma, modifica o annulla l’esclusione; può rinviare il caso al responsabile'), validFrom: '2026-11-20', validUntil: null, qualificationRequired: true });
  ovDb.assessments.push({
    id: newId(), decisionPointId: cv1.id, version: 1, assessedBy: U.laura, assessedAt: '2026-11-18T16:00:00.000Z',
    conditions: {
      competence: { result: 'partial', note: mt('Due selezionatori su cinque non hanno seguito la formazione sui limiti del sistema e sul rischio di fidarsi troppo del punteggio.') },
      authority: { result: 'satisfied', note: mt('Il selezionatore può riammettere la candidatura senza autorizzazioni; la procedura interna non prevede conseguenze per chi cambia l’esito.') },
      time_and_load: { result: 'partial', note: mt('Turno di 420 minuti con obiettivo di 600 casi: con 45 secondi a caso l’esame reale arriva al massimo a 560 casi.'), shiftMinutes: 420, targetPerShift: 600 },
      traceability: { result: 'satisfied', note: mt('Il sistema registra punteggio proposto, decisione del selezionatore e motivo, per ogni candidatura, conservati dodici mesi.') },
    },
  });
  // Condizioni «in parte» → azioni (20/11)
  createOversightAction({ tenantId: ALFA, pointId: cv1.id, systemId: SYS.selezioneCv, title: mt('Formare sui limiti del sistema i selezionatori non ancora formati'), ownerId: U.davide, dueDate: '2027-01-31', closureCriterion: mt('Tutti i selezionatori che esaminano le esclusioni hanno completato la formazione'), expectedEvidence: mt('Registro presenze della formazione'), createdBy: U.franco, createdAt: '2026-11-20T15:00:00.000Z' });
  createOversightAction({ tenantId: ALFA, pointId: cv1.id, systemId: SYS.selezioneCv, title: mt('Riportare l’obiettivo di casi per turno entro la capacità'), ownerId: U.giulia, dueDate: '2027-01-20', closureCriterion: mt('Obiettivo per turno non oltre 560 casi, comunicato ai selezionatori'), expectedEvidence: mt('Nuova disposizione organizzativa'), createdBy: U.franco, createdAt: '2026-11-20T15:00:00.000Z' });
  // Dati del periodo di riferimento: 310 su 310, mediana 9 s → allarme tempo e allarme scostamenti
  applyMetrics(cv1, { period: ref, totalCritical: 310, reviewed: 310, autoWithoutReview: 0, deviations: 1, medianReviewSeconds: { ordinary: 9 } }, userById(U.giulia)!, 'manual', '2026-11-30T10:00:00.000Z');
  // attività fisse per i test
  const alarm = openTasksOf(cv1.id).find((t) => t.detail.category === 'oversight_alarm');
  if (alarm) {
    db.tasks.delete(alarm.detail.id);
    alarm.detail.id = OTASK.cvAlarm;
    db.tasks.set(OTASK.cvAlarm, alarm);
  }
  ensureMetricsTask(cv1, OTASK.cvMetrics);

  /* DP-011-02 · Ordine delle candidature (B proposta, in bozza: primo passo a Giulia) */
  const cv2 = addPoint({
    id: PT.cv02, tenantId: ALFA, systemId: SYS.selezioneCv, code: 'DP-011-02', name: mt('Ordine delle candidature mostrato al selezionatore'),
    whereFormed: mt('Il selezionatore vede le candidature in ordine di punteggio: chi è in fondo alla lista rischia di non essere mai letto.'), affects: mt('Candidati'), effectType: 'significant', reversibility: 2,
    proposerId: U.giulia, createdAt: '2026-12-01T09:30:00.000Z',
  });
  cv2.history.push({ occurredAt: '2026-12-01T09:30:00.000Z', actorName: name(U.giulia), action: 'oversight.point_created', summary: mt('Punto decisionale indicato; proposta B – critica per criteri interni'), rationale: null });
  cv2.step = 'identify';
  makeTask({ id: OTASK.cv02Identify, category: 'oversight_identify', title: mt('Descrivere dove si forma la decisione e confermarne la categoria'), assigneeId: U.giulia, dueDate: '2026-12-15', point: cv2, createdAt: '2026-12-01T09:30:00.000Z' });

  /* DP-012-01 · Supporto Clienti (C, a campione, operante) */
  const sc = addPoint({
    id: PT.sc01, tenantId: ALFA, systemId: SYS.supportoClienti, code: 'DP-012-01', name: mt('Risposte informative sullo stato delle richieste'),
    whereFormed: mt('Il chatbot risponde da solo alle domande sullo stato di ordini e richieste; i reclami passano a un operatore.'), affects: mt('Clienti'), effectType: 'minor', reversibility: 1,
    volumePerMonth: 1200, category: 'C', categoryBasis: 'none', categoryRationale: mt('Risposte informative, senza effetti rilevanti: confermata la proposta.'),
    controlModel: 'sampling', tiers: { sample: { frequency: mt('settimanale'), size: 15 } }, suspensionHolderId: U.laura, technicalDisableAvailable: 'yes',
    minReviewSeconds: { ordinary: 30 }, minReviewSource: mt('Stima di ottobre 2026 del customer care'), knownErrorRate: 0.05, knownErrorSource: mt('Controllo a campione di settembre 2026 su 100 risposte'),
    status: 'approved', proposerId: U.laura, designerId: U.laura, approvedBy: U.franco, approvedAt: '2026-10-20T11:00:00.000Z', createdAt: '2026-10-08T09:00:00.000Z',
    contributors: { designers: [U.laura], assessors: [U.paolo] },
  });
  sc.history.push(
    { occurredAt: '2026-10-08T09:00:00.000Z', actorName: name(U.laura), action: 'oversight.point_created', summary: mt('Punto decisionale indicato; proposta C – non critica'), rationale: null },
    { occurredAt: '2026-10-15T10:00:00.000Z', actorName: name(U.paolo), action: 'oversight.conditions_assessed', summary: mt('Quattro condizioni: 4 soddisfatte, 0 in parte, 0 non soddisfatte'), rationale: null },
  );
  sc.history.push({ occurredAt: '2026-10-20T11:00:00.000Z', actorName: name(U.franco), action: 'oversight.point_approved', summary: mt('Approvato (versione 1)'), rationale: mt('Controllo a campione proporzionato a risposte solo informative.') });
  sc.versions.push({ version: 1, approvedAt: sc.approvedAt!, approvedBy: U.franco, snapshot: snapshot(sc) });
  ovDb.assignments.push({ id: newId(), tenantId: ALFA, decisionPointId: sc.id, userId: U.paolo, oversightRole: 'primary_reviewer', tier: 'sample', authority: mt('Corregge le risposte sbagliate e segnala i casi ricorrenti'), validFrom: '2026-10-20', validUntil: null, qualificationRequired: false });
  ovDb.assessments.push({
    id: newId(), decisionPointId: sc.id, version: 1, assessedBy: U.paolo, assessedAt: '2026-10-15T10:00:00.000Z',
    conditions: {
      competence: { result: 'satisfied', note: mt('Il customer care conosce i flussi degli ordini e ha ricevuto una nota sui limiti del chatbot e sulle risposte da non dare.') },
      authority: { result: 'satisfied', note: mt('L’operatore corregge la risposta e richiama il cliente senza autorizzazioni; nessuna conseguenza per chi corregge.') },
      time_and_load: { result: 'satisfied', note: mt('Quindici risposte a settimana da controllare, in un’ora dedicata del venerdì: il tempo basta.'), shiftMinutes: 60, targetPerShift: 15 },
      traceability: { result: 'satisfied', note: mt('Domanda, risposta del chatbot ed eventuale correzione restano nello storico del ticket per dodici mesi.') },
    },
  });
  applyMetrics(sc, { period: ref, totalCritical: 1180, reviewed: 60, autoWithoutReview: 1120, deviations: 2, medianReviewSeconds: { ordinary: 40 } }, userById(U.laura)!, 'manual', '2026-11-28T09:00:00.000Z');
  ensureMetricsTask(sc, OTASK.scMetrics);

  /* Beta: punto canarino, presidio spento, nessuna base per i tempi */
  const b = addPoint({
    id: PT.beta, tenantId: BETA, systemId: BETA_CHATBOT, code: 'DP-002-01', name: mt('Smistamento automatico dei reclami CANARY-BETA-91d2'),
    whereFormed: mt('Il chatbot decide a quale ufficio inoltrare il reclamo.'), affects: mt('Clienti'), effectType: 'minor', reversibility: 1, volumePerMonth: 400,
    category: 'C', categoryBasis: 'none', categoryRationale: mt('Smistamento interno senza effetti sulle persone.'), controlModel: 'sampling', tiers: { sample: { frequency: mt('mensile'), size: 20 } },
    suspensionHolderId: '20000000-0000-4000-8000-000000000102', technicalDisableAvailable: 'yes', minReviewSeconds: { ordinary: 20 }, minReviewSource: mt('Stima interna'),
    status: 'approved', proposerId: '20000000-0000-4000-8000-000000000102', designerId: '20000000-0000-4000-8000-000000000102', approvedBy: '20000000-0000-4000-8000-000000000101', approvedAt: '2026-11-02T10:00:00.000Z', createdAt: '2026-10-25T10:00:00.000Z',
  });
  ovDb.assignments.push({ id: newId(), tenantId: BETA, decisionPointId: b.id, userId: '20000000-0000-4000-8000-000000000103', oversightRole: 'primary_reviewer', tier: 'sample', authority: mt('Corregge l’instradamento'), validFrom: '2026-11-02', validUntil: null, qualificationRequired: false });
  refreshOversightConditions();
}

/* ---------- Decisioni e completamenti (hook su /tasks/:id/decision e /tasks/:id/complete) ---------- */

export function oversightCompleteGuard(t: MockTask): Response | null {
  const d = t.detail;
  if (d.module !== 'oversight') return null;
  if (d.kind === 'decision') return fail(409, 'DECISION_REQUIRED', mt('Questa attività è una decisione: scegli una delle decisioni previste'));
  if (d.category === 'oversight_metrics') return fail(409, 'COMPLETE_FROM_OBJECT', mt('Questa attività si chiude da sola quando carichi i dati del periodo'));
  const STEP_OF: Record<string, string> = { oversight_identify: 'identify', oversight_design: 'design', oversight_assessment: 'conditions' };
  const p = ovDb.points.get(d.decisionPointId);
  if (STEP_OF[d.category] && p && p.step !== STEP_OF[d.category]) return fail(409, 'WORKFLOW_STATE_CHANGED', mt('Il punto decisionale non è più a questo passo'));
  refreshOversightConditions();
  return null;
}

export function oversightCompleted(t: MockTask) {
  const d = t.detail;
  if (d.module !== 'oversight') return;
  const p = ovDb.points.get(d.decisionPointId);
  if (!p) return;
  const actor = d.assigneeId;
  if (d.category === 'oversight_identify') {
    hist(p, actor, 'oversight.step_completed', mt('Categoria confermata: {category}', { category: CATEGORY_LABEL[p.category ?? ''] }), null);
    startStep(p, 'design', actor);
  } else if (d.category === 'oversight_design') {
    p.designerId = p.designerId ?? actor;
    addContributor(p, 'designers', actor);
    hist(p, actor, 'oversight.step_completed', mt('Controllo progettato: {model}', { model: MODEL_LABEL[p.controlModel ?? ''] }), null);
    startStep(p, 'conditions', actor);
  } else if (d.category === 'oversight_assessment') {
    hist(p, actor, 'oversight.step_completed', mt('Quattro condizioni verificate: inviato per l’approvazione'), null);
    startStep(p, 'approval', actor);
  } else if (d.category === 'oversight_alarm') {
    hist(p, actor, 'oversight.alarm_reviewed', mt('Allarme valutato dal titolare della sospensione'), null);
  }
  refreshOversightConditions();
}

/**
 * Controlli dell'approvazione prima del gate (S.12, punto 7): punto ancora in approvazione, SoD-OVS-2 (per ogni
 * decisione) e Compliance esclusa dall'approvare A e D. Chiamato da POST /tasks/:id/decision dopo i controlli comuni.
 */
export function oversightDecisionPrecheck(t: MockTask, u: User, action: string): Response | null {
  const d = t.detail;
  if (d.module !== 'oversight' || d.category !== 'oversight_approval') return null;
  const p = ovDb.points.get(d.decisionPointId);
  if (!p) return fail(404, 'NOT_FOUND', mt('Punto decisionale non trovato'));
  if (p.step !== 'approval') return fail(409, 'WORKFLOW_STATE_CHANGED', mt('Il punto decisionale non è più in approvazione'));
  refreshOversightConditions(); // il gate si valuta sullo stato di adesso, come sul server
  // T-180: il CAIO custode (anche se escluso, anche se responsabile dell'impiego) può solo rimandare alla progettazione
  if (isCustodianTask(t) && action === 'request_integration' && d.assigneeId === u.id) return null;
  if (isCustodianTask(t)) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Nessuna persona ammessa può approvare questo controllo: si può solo rimandare alla progettazione'), { rule: 'SoD-OVS-2', taskId: d.id });
  // T-190: il vertice decide solo l'approvazione di riserva che gli è affidata
  if (u.role === 'board' && (!isBoardFallbackTask(t) || d.assigneeId !== u.id)) return forbidden(mt('Il vertice approva un controllo umano solo come approvatore di riserva, quando l’attività è affidata a lui'));
  if (approvalExcluded(p).has(u.id)) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha progettato o verificato il controllo, o è responsabile dell’impiego, non lo approva'), { rule: 'SoD-OVS-2', taskId: d.id });
  if (u.role === 'compliance' && strict(p.category) && ['approve', 'approve_with_conditions'].includes(action)) return forbidden(mt('Le decisioni di categoria A e D le approva il CAIO'));
  return null;
}

export function oversightDecision(t: MockTask, u: User, action: string, rationale: string, conditions: unknown): Response | null {
  const d = t.detail;
  if (d.module !== 'oversight' || d.category !== 'oversight_approval') return null;
  const p = ovDb.points.get(d.decisionPointId);
  if (!p) return fail(404, 'NOT_FOUND', mt('Punto decisionale non trovato'));
  const a = latestAssessment(p.id);
  const pre = oversightDecisionPrecheck(t, u, action);
  if (pre) return pre;
  // le condizioni superate restano nella risposta; nessuna attività «condizione» (restano nel punto)
  const waived = action === 'approve_with_conditions' ? (d.conditions ?? []).filter((c: Json) => !c.satisfied && c.waivable).map((c: Json) => ({ key: c.key, label: c.label })) : [];
  const respond = () => {
    closeTask(t, action);
    refreshOversightConditions();
    return HttpResponse.json({ decision: { id: newId(), action, rationale, conditions: Array.isArray(conditions) ? conditions.map(String) : [], decidedBy: u.id, decidedAt: nowIso() }, task: { id: d.id, status: 'done', outcome: action }, waivedConditions: waived, workflow: null });
  };
  if (action === 'approve' || action === 'approve_with_conditions') {
    p.status = 'approved';
    p.step = null;
    p.approvedBy = u.id;
    p.approvedAt = nowIso();
    p.approvalConditions = Array.isArray(conditions) ? conditions.map(String) : [];
    p.version = p.versions.length ? p.version + 1 : p.version;
    // sorv-0.3.1 (T-195): un'approvazione del vertice di riserva e il perché (il CAIO ha progettato o verificato il controllo)
    const caioOf = (ids: Iterable<string | null>) => [...ids].some((x) => !!x && userById(x)?.role === 'caio');
    const boardReason = u.role !== 'board' ? null : caioOf(designersOf(p)) ? 'caio_designed' : caioOf([...p.contributors.assessors, a?.assessedBy ?? null]) ? 'caio_assessed' : 'other';
    p.versions.push({ version: p.version, approvedAt: p.approvedAt, approvedBy: u.id, snapshot: snapshot(p), decisionAction: action, boardReason });
    // T-174: la versione successiva riparte da zero con i contributori
    p.contributors = { designers: [], assessors: [] };
    hist(p, u, 'oversight.point_approved', action === 'approve' ? mt('Approvato (versione {n})', { n: p.version }) : mt('Approvato con condizioni (versione {n})', { n: p.version }), rationale);
    // le condizioni «in parte» diventano azioni con responsabile e scadenza (§2.4)
    for (const [key, c] of Object.entries(a?.conditions ?? {})) {
      if (c.result !== 'partial') continue;
      const hr = tenantUsers(p.tenantId).find((x) => x.role === 'hr')?.id;
      const owner = key === 'competence' && hr ? hr : sysOwner(p.systemId)!;
      const r = createOversightAction({ tenantId: p.tenantId, pointId: p.id, systemId: p.systemId, title: mt('Correggere la condizione «{condition}»: {point}', { condition: COND_SHORT[key], point: lower(p.name) }), ownerId: owner, dueDate: addDays(today(), 60), closureCriterion: mt('La condizione «{condition}» risulta soddisfatta alla prossima verifica', { condition: COND_SHORT[key] }), expectedEvidence: mt('Documento che mostra la correzione'), createdBy: u.id });
      hist(p, u, 'oversight.action_created', mt('Azione {code} per la condizione «{condition}»', { code: r.code, condition: COND_SHORT[key] }), null);
    }
    ensureMetricsTask(p);
    return respond();
  }
  if (action === 'request_integration') {
    p.status = 'draft';
    // T-190 (sorv-0.3.0): il rimando apre il giro successivo, ma non libera nessuno: i contributi di tutti i giri della
    // versione in preparazione restano (sola aggiunta) e chi ha progettato o verificato resta escluso dall'approvazione
    p.designRound = (p.designRound ?? 0) + 1;
    hist(p, u, 'oversight.returned_to_design', `${mt('Rimandato alla progettazione')}${isCustodianTask(t) ? mt(' dal custode') : ''}: ${mt('giro {n}. Chi ha già progettato o verificato questa versione resta escluso dall’approvazione', { n: p.designRound + 1 })}`, rationale);
    startStep(p, 'design', u);
    return respond();
  }
  if (action === 'reject') {
    p.status = 'rejected';
    p.step = null;
    hist(p, u, 'oversight.point_rejected', mt('Non approvato: questa decisione non può essere presa con il sistema così com’è'), rationale);
    return respond();
  }
  return fail(400, 'ACTION_NOT_ALLOWED', mt('Azione non prevista per questa attività'));
}

seed();
onReset.push(seed);

/**
 * T-191 (sorv-0.3.0): alla disattivazione gli incarichi di revisione della persona si chiudono oggi (voce
 * `oversight.assignment_ended`), le sue attività passano al CAIO (descrizione, progettazione, dati, allarme) o a un nuovo
 * verificatore (quattro condizioni) e l'approvazione si ricalcola.
 */
function oversightAfterDisable(userId: string, actorId: string) {
  const u = userById(userId);
  if (!u || !isOn(u.tenantId)) return;
  for (const a of ovDb.assignments) {
    if (a.userId !== userId || a.tenantId !== u.tenantId || (a.validUntil && a.validUntil <= today())) continue;
    const end = a.validFrom > today() ? a.validFrom : today();
    a.validUntil = end;
    const p = ovDb.points.get(a.decisionPointId);
    if (p) hist(p, actorId, 'oversight.assignment_ended', mt('Fine dell’assegnazione di {name} dal {date}: la persona è disattivata. Se non c’è un altro revisore attivo il controllo non conta come operante: manca un revisore attivo', { name: name(userId), date: fmtDay(end) }), null);
  }
  const caio = liveUsers(u.tenantId).find((x) => x.role === 'caio')?.id ?? null;
  for (const t of db.tasks.values()) {
    const d = t.detail;
    if (t.tenantId !== u.tenantId || d.module !== 'oversight' || d.status !== 'open') continue;
    const p = ovDb.points.get(d.decisionPointId);
    if (!p) continue;
    if (d.category === 'oversight_approval') {
      if (d.assigneeId === userId || !isActiveUser(d.assigneeId)) recomputeApprover(p);
      continue;
    }
    if (d.assigneeId !== userId) continue;
    const to = d.category === 'oversight_assessment' ? pickAssessor(p) : caio;
    if (!to) continue;
    d.assigneeId = to;
    d.assigneeName = name(to);
    hist(p, actorId, 'oversight.assignee_recomputed', mt('Attività «{title}» affidata a {to}: {name} è disattivato', { title: d.title, to: name(to), name: name(userId) }), null);
  }
  refreshOversightConditions();
}
userDisabledHooks.push(oversightAfterDisable);

/* ---------- Rotte ---------- */

function guard(request: Request): User | Response {
  const u = requestUser(request);
  if (!u) return unauthorized();
  if (!isOn(u.tenantId)) return fail(409, 'MODULE_INACTIVE', mt('Il presidio Sorveglianza umana non è attivo'), { module: 'oversight' });
  return u;
}
function pointFor(u: User, id: string): Point | Response {
  const p = ovDb.points.get(id);
  if (!p || p.tenantId !== u.tenantId) return notFound();
  if (['board', 'procurement'].includes(u.role)) return forbidden(mt('Il dettaglio dei punti decisionali non è disponibile per il tuo ruolo'));
  if (!canSeePoint(u, p)) return notFound();
  return p;
}
const canDesign = (u: User, p: Point) => ['caio', 'compliance'].includes(u.role) || sysOwner(p.systemId) === u.id;
const EFFECTS = ['legal_or_similar', 'significant', 'minor'];
const SUBJECTS = ['employment', 'consumer_credit', 'other'];

function identifyCheck(b: Json, creating: boolean): Response | null {
  if (creating || b.name !== undefined) if (!isText(b.name, 3, 200)) return badField('name', mt('Scrivi che cosa viene deciso (da 3 a 200 caratteri).'));
  if (creating || b.whereFormed !== undefined) if (!isText(b.whereFormed, 10, 2000)) return badField('whereFormed', mt('Scrivi dove si decide davvero (almeno 10 caratteri).'));
  if (creating || b.affects !== undefined) if (!isText(b.affects, 2, 200)) return badField('affects', mt('Scrivi chi riceve l’effetto della decisione.'));
  if (creating || b.effectType !== undefined) if (!EFFECTS.includes(b.effectType)) return badField('effectType', mt('Scegli che effetto ha la decisione.'));
  if (creating || b.reversibility !== undefined) if (![1, 2, 3, 4].includes(b.reversibility)) return badField('reversibility', mt('Scegli quanto si può rimediare (da 1 a 4).'));
  if (b.volumePerMonth != null && !isCount(b.volumePerMonth)) return badField('volumePerMonth', mt('Scrivi un numero intero di decisioni al mese.'));
  if (b.automatedWithoutReview !== undefined && typeof b.automatedWithoutReview !== 'boolean') return badField('automatedWithoutReview', mt('Valore non valido.'));
  if (b.subjectMatter !== undefined && !SUBJECTS.includes(b.subjectMatter)) return badField('subjectMatter', mt('Valore non valido.'));
  return null;
}
const ok = (x: unknown, status = 200) => HttpResponse.json(x as Json, { status });
/** Limiti del CSV dei dati mensili (S.12, punto 12) e limite generale degli upload (oltre: 413). */
export const CSV_MAX_BYTES = 512 * 1024;
const UPLOAD_LIMIT = 20 * 1024 * 1024;
/** Quota dei documenti della sorveglianza (sorv-0.2.1), come sul server. */
export const DOC_QUOTA = { perUserFiles: 30, perUserBytes: 200 * 1024 * 1024, perTenantFiles: 5000, perTenantBytes: 5 * 1024 * 1024 * 1024 };
/** Quota superata? (sorv-0.2.1) 429 `UPLOAD_QUOTA_EXCEEDED`, prima per persona (24 ore), poi per organizzazione. */
export function documentQuotaProblem(u: User, size: number): Response | null {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const mine = [...ovDb.documents.values()].filter((d) => d.tenantId === u.tenantId && d.uploadedBy === u.id && d.uploadedAt >= since);
  if (mine.length + 1 > DOC_QUOTA.perUserFiles || mine.reduce((n, d) => n + d.sizeBytes, 0) + size > DOC_QUOTA.perUserBytes) {
    return fail(429, 'UPLOAD_QUOTA_EXCEEDED', mt('Hai caricato troppi documenti nelle ultime 24 ore (al più {files} file e {mb} MB): riprova più tardi.', { files: DOC_QUOTA.perUserFiles, mb: DOC_QUOTA.perUserBytes / 1024 / 1024 }), { scope: 'user', maxFiles: DOC_QUOTA.perUserFiles, maxBytes: DOC_QUOTA.perUserBytes });
  }
  const all = [...ovDb.documents.values()].filter((d) => d.tenantId === u.tenantId);
  if (all.length + 1 > DOC_QUOTA.perTenantFiles || all.reduce((n, d) => n + d.sizeBytes, 0) + size > DOC_QUOTA.perTenantBytes) {
    return fail(429, 'UPLOAD_QUOTA_EXCEEDED', mt('L’organizzazione ha raggiunto lo spazio massimo per i documenti della sorveglianza: chiedi all’amministratore.'), { scope: 'tenant', maxFiles: DOC_QUOTA.perTenantFiles, maxBytes: DOC_QUOTA.perTenantBytes });
  }
  return null;
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Voce del registro dell'organizzazione (systemId null) o dell'impiego. */
function orgEvent(u: User, action: string, entityType: string, entityId: string | null, summary: string, rationale: string | null = null, systemId: string | null = null, at = nowIso()) {
  db.seq += 1;
  const row = { id: newId(), seq: db.seq, occurredAt: at, actorId: u.id, actorName: u.name, actorRole: u.role, authMethod: 'demo', action, entityType, entityId, systemId, summary, technicalSummary: summary, codes: [], rationale, before: null, after: null };
  if (systemId) db.systems.get(systemId)?.audit.unshift(row);
  else db.tenants[u.tenantId]?.orgAudit.unshift(row);
}


/** Import del CSV dei dati mensili (S.5 e S.12, punto 12), separato dalla lettura del multipart per i test. */
export function importMetricsCsv(u: User, text: string): Response {
  if (new TextEncoder().encode(text).length > CSV_MAX_BYTES) return badField('file', mt('File troppo grande: al massimo {kb} KB.', { kb: CSV_MAX_BYTES / 1024 }));
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length < 2) return badField('file', mt('Il file è vuoto: serve l’intestazione e almeno una riga.'));
  if (lines.length > 501) return badField('file', mt('Al massimo 500 righe.'));
  const sep = lines[0].includes(';') ? ';' : ',';
  const head = lines[0].split(sep).map((h) => h.trim());
  const ALLOWED = ['pointCode', 'period', 'totalCritical', 'reviewed', 'autoWithoutReview', 'deviations', 'medianReviewSecondsOrdinary', 'uncertainCases', 'uncertainDeviations', 'missingOrRepeatedReasons'];
  const unknown = head.filter((h) => !ALLOWED.includes(h)).slice(0, 20).map((c) => c.slice(0, 60));
  if (unknown.length) return fail(400, 'VALIDATION_ERROR', mt('Colonne non previste: {columns}. Si caricano solo numeri aggregati, mai nomi o identificativi di persone.', { columns: unknown.join(', ') }), { field: 'columns', columns: unknown });
  const dup = head.find((h, i) => head.indexOf(h) !== i);
  if (dup) return fail(400, 'VALIDATION_ERROR', mt('Colonna ripetuta: {column}.', { column: dup }), { field: 'columns', columns: [dup] });
  const missing = ALLOWED.slice(0, 6).filter((h) => !head.includes(h));
  if (missing.length) return fail(400, 'VALIDATION_ERROR', mt('Mancano le colonne: {columns}.', { columns: missing.join(', ') }), { field: 'columns', columns: missing });
  let imported = 0;
  const rejected: { line: number; reason: string }[] = [];
  // sorv-0.2.1 (T-177): una sola riga per punto e mese; con righe ripetute non si importa NULLA e lo si dice riga per riga
  const firstLine = new Map<string, number>();
  const duplicates = new Map<number, number>();
  lines.slice(1).forEach((line, i) => {
    const cells = line.split(sep).map((c) => c.trim());
    const key = `${(cells[head.indexOf('pointCode')] ?? '').toUpperCase()}\u0000${cells[head.indexOf('period')] ?? ''}`;
    const seen = firstLine.get(key);
    if (seen === undefined) firstLine.set(key, i + 2);
    else duplicates.set(i + 2, seen);
  });
  if (duplicates.size) {
    const firstDup = [...duplicates.values()];
    for (let i = 0; i < lines.length - 1; i++) {
      const line = i + 2;
      rejected.push({
        line,
        reason: duplicates.has(line)
          ? mt('Punto e mese già presenti alla riga {line}: una sola riga per punto e mese. Nessuna riga del file è stata importata.', { line: duplicates.get(line) })
          : firstDup.includes(line)
            ? mt('Punto e mese ripetuti più avanti nel file: una sola riga per punto e mese. Nessuna riga del file è stata importata.')
            : mt('Non importata: il file contiene righe ripetute per lo stesso punto e mese. Correggi il file e caricalo di nuovo.'),
      });
    }
    orgEvent(u, 'oversight.metrics_csv_imported', 'oversight_import', null, mt('Sorveglianza umana: file CSV dei dati mensili rifiutato ({n} righe ripetute per lo stesso punto e mese); nessuna riga importata', { n: duplicates.size }));
    return ok({ imported: 0, rejected });
  }
  lines.slice(1).forEach((line, i) => {
    const cells = line.split(sep).map((c) => c.trim());
    const row: Record<string, string> = Object.fromEntries(head.map((h, j) => [h, cells[j] ?? '']));
    const p = [...ovDb.points.values()].find((x) => x.tenantId === u.tenantId && x.code === row.pointCode);
    if (!p || !canSeePoint(u, p)) return void rejected.push({ line: i + 2, reason: mt('Punto decisionale non trovato') });
    if (!permissionsOf(u, p).canRecordMetrics) return void rejected.push({ line: i + 2, reason: p.status !== 'approved' ? mt('Punto non approvato') : mt('Non puoi caricare dati per questo punto') });
    const n = (k: string) => (row[k] === undefined || row[k] === '' ? undefined : /^\d+$/.test(row[k]) ? Number(row[k]) : NaN);
    const b: Json = { period: row.period };
    for (const k of ['totalCritical', 'reviewed', 'autoWithoutReview', 'deviations', 'uncertainCases', 'uncertainDeviations', 'missingOrRepeatedReasons']) if (n(k) !== undefined) b[k] = n(k);
    if (n('medianReviewSecondsOrdinary') !== undefined) b.medianReviewSeconds = { ordinary: n('medianReviewSecondsOrdinary') };
    const e = checkMetrics(p, b);
    if (e) return void rejected.push({ line: i + 2, reason: e.message });
    applyMetrics(p, b, u, 'csv');
    imported += 1;
  });
  orgEvent(u, 'oversight.metrics_csv_imported', 'oversight_import', null, mt('Sorveglianza umana: importate {n} righe di dati mensili da CSV ({rejected} scartate)', { n: imported, rejected: rejected.length }));
  return ok({ imported, rejected });
}

export const oversightHandlers = [
  http.get(`${API}/oversight`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (!['caio', 'compliance', 'security', 'auditor', 'board', 'system_owner'].includes(u.role)) return forbidden();
    return ok(overviewView(u));
  }),

  // sorv-0.3.1 (T-195): i dati del rapporto al vertice
  http.get(`${API}/oversight/board-fallbacks`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (!['caio', 'compliance', 'security', 'auditor', 'board'].includes(u.role)) return forbidden();
    return ok(boardFallbacks(u.tenantId));
  }),

  http.get(`${API}/systems/:id/oversight`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const s = db.systems.get(String(params.id));
    if (!s || s.tenantId !== u.tenantId) return notFound();
    if (['hr', 'procurement'].includes(u.role)) return forbidden();
    if (!canSeeSystem(u, s.listItem.id)) return notFound();
    return ok(systemOversightView(u, s.listItem.id));
  }),

  http.post(`${API}/systems/:id/decision-points`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const s = db.systems.get(String(params.id));
    if (!s || s.tenantId !== u.tenantId) return notFound();
    const sid = s.listItem.id;
    if (!(['caio', 'compliance'].includes(u.role) || s.listItem.ownerId === u.id)) return forbidden(mt('Indicano le decisioni il CAIO, Compliance o il responsabile dell’impiego'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['name', 'whereFormed', 'affects', 'effectType', 'reversibility', 'volumePerMonth', 'automatedWithoutReview', 'subjectMatter']);
    if (ex) return ex;
    const bad = identifyCheck(b, true);
    if (bad) return bad;
    if (!requiredBecause(sid)) return fail(409, 'OVERSIGHT_NOT_REQUIRED', mt('Questo impiego non decide su persone: non serve un controllo umano specifico'));
    const n = pointsOf(sid).length + [...ovDb.points.values()].filter((p) => p.systemId === sid && p.status === 'retired').length + 1;
    const p = addPoint({
      id: newId(), tenantId: u.tenantId, systemId: sid, code: `DP-${s.listItem.code}-${String(n).padStart(2, '0')}`, name: b.name.trim(), whereFormed: b.whereFormed.trim(), affects: b.affects.trim(),
      effectType: b.effectType, reversibility: b.reversibility, volumePerMonth: b.volumePerMonth ?? null, automatedWithoutReview: b.automatedWithoutReview ?? false, subjectMatter: b.subjectMatter ?? 'other', proposerId: u.id,
    });
    const prop = proposalOf(p);
    hist(p, u, 'oversight.point_created', mt('Punto decisionale indicato; proposta {category}', { category: CATEGORY_LABEL[prop.category] }));
    startStep(p, 'identify', u);
    refreshOversightConditions();
    return ok({ decisionPoint: pointView(p, u), categoryProposal: { ...prop, categoryLabel: CATEGORY_LABEL[prop.category] }, workflowId: p.id }, 201);
  }),

  http.get(`${API}/decision-points/:id`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const p = pointFor(u, String(params.id));
    if (p instanceof Response) return p;
    return ok(pointView(p, u));
  }),

  // sorv-0.2.2 (T-180): il CAIO ricalcola chi approva dopo aver cambiato persone o ruoli
  // T-190 (sorv-0.3.0): il riepilogo per decidere; il vertice lo apre solo quando gli spetta l'approvazione di riserva
  http.get(`${API}/decision-points/:id/approval-brief`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const p = ovDb.points.get(String(params.id));
    if (!p || p.tenantId !== u.tenantId) return notFound();
    const t = openTasksOf(p.id).find((x) => x.detail.category === 'oversight_approval');
    if (u.role === 'board') {
      if (!t || t.detail.assigneeId !== u.id) return forbidden(mt('Il riepilogo di un punto decisionale è disponibile per il vertice solo quando gli spetta l’approvazione di riserva'));
    } else {
      const v = pointFor(u, p.id);
      if (v instanceof Response) return v;
    }
    return ok(approvalBriefView(p, t));
  }),

  http.post(`${API}/decision-points/:id/recompute-approver`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const p = pointFor(u, String(params.id));
    if (p instanceof Response) return p;
    if (u.role !== 'caio') return forbidden(mt('Ricalcola chi approva il CAIO'));
    const b = (await body(request)) ?? {};
    const ex = extra(b, []);
    if (ex) return ex;
    if (p.step !== 'approval') return fail(409, 'POINT_LOCKED', mt('Il punto non è in approvazione'));
    const changed = recomputeApprover(p);
    return ok({ changed, decisionPoint: pointView(p, u) });
  }),

  http.patch(`${API}/decision-points/:id`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const p = pointFor(u, String(params.id));
    if (p instanceof Response) return p;
    if (!canDesign(u, p)) return forbidden();
    if (p.step !== 'identify') return fail(409, 'POINT_LOCKED', mt('La descrizione e la categoria si cambiano solo al passo «Quale decisione»'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['name', 'whereFormed', 'affects', 'effectType', 'reversibility', 'volumePerMonth', 'automatedWithoutReview', 'subjectMatter', 'category', 'categoryRationale']);
    if (ex) return ex;
    const bad = identifyCheck(b, false);
    if (bad) return bad;
    const next = { ...p, ...b } as Point;
    if (b.category !== undefined) {
      if (!['A', 'B', 'C', 'D'].includes(b.category)) return badField('category', mt('Categoria non valida.'));
      if (!isText(b.categoryRationale, 10, 5000)) return badField('categoryRationale', mt('Spiega perché questa categoria (almeno 10 caratteri).'));
    }
    if (next.category === 'C' && next.effectType === 'legal_or_similar') return badField('category', mt('Una decisione con effetti giuridici o analoghi non può essere «non critica».'), { proposed: proposalOf(next).category });
    const prop = proposalOf(next);
    if (b.category !== undefined && strict(prop.category) && !strict(b.category) && b.categoryRationale.trim().length < 200) {
      return badField('categoryRationale', mt('Scegliere una categoria meno prudente della proposta richiede una motivazione di almeno 200 caratteri.'), { proposed: prop.category });
    }
    for (const k of ['name', 'whereFormed', 'affects', 'categoryRationale']) if (typeof b[k] === 'string') (b as Json)[k] = b[k].trim();
    Object.assign(p, b);
    if (b.category !== undefined) p.categoryBasis = b.category === prop.category ? prop.basis : b.category === 'C' ? 'none' : 'internal_criteria';
    hist(p, u, 'oversight.point_updated', b.category ? `${mt('Categoria scelta: {category}', { category: CATEGORY_LABEL[b.category] })}${b.category === prop.category ? mt(' (come la proposta)') : mt(' (proposta: {category})', { category: prop.category })}` : mt('Descrizione aggiornata'), b.categoryRationale ?? null);
    refreshOversightConditions();
    return ok(pointView(p, u));
  }),

  http.put(`${API}/decision-points/:id/design`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const p = pointFor(u, String(params.id));
    if (p instanceof Response) return p;
    if (!canDesign(u, p)) return forbidden();
    if (p.step !== 'design') return fail(409, 'POINT_LOCKED', mt('Il controllo si progetta solo al passo «Come si controlla»'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['controlModel', 'tiers', 'doubleValidation', 'suspensionHolderId', 'technicalDisableAvailable', 'minReviewSeconds', 'minReviewSource', 'knownErrorRate', 'knownErrorSource']);
    if (ex) return ex;
    if (!['in_the_loop', 'sampling', 'mixed'].includes(b.controlModel)) return badField('controlModel', mt('Scegli come una persona controlla.'));
    if (strict(p.category) && b.controlModel !== 'in_the_loop') return fail(409, 'CATEGORY_A_NOT_REDUCIBLE', mt('Per le decisioni di categoria A e D ogni caso va esaminato prima dell’effetto: niente campione né soglie.'), { category: p.category });
    if (typeof b.doubleValidation !== 'boolean') return badField('doubleValidation', mt('Indica se serve una seconda persona.'));
    if (b.suspensionHolderId != null && !tenantUsers(u.tenantId).some((x) => x.id === b.suspensionHolderId)) return badField('suspensionHolderId', mt('Persona non valida.'));
    // sorv-0.3.1 (T-192): solo se il titolare cambia
    if (b.suspensionHolderId != null && b.suspensionHolderId !== p.suspensionHolderId) {
      const na = assignabilityFail(u.tenantId, p.systemId, b.suspensionHolderId, 'suspensionHolderId');
      if (na) return na;
    }
    if (b.technicalDisableAvailable != null && !['yes', 'no', 'unknown'].includes(b.technicalDisableAvailable)) return badField('technicalDisableAvailable', mt('Valore non valido.'));
    if (b.minReviewSeconds != null && (typeof b.minReviewSeconds !== 'object' || !Number.isInteger(b.minReviewSeconds.ordinary) || b.minReviewSeconds.ordinary < 1 || b.minReviewSeconds.ordinary > 86_400 || Object.keys(b.minReviewSeconds).some((k) => !['ordinary', 'aboveThreshold', 'uncertain'].includes(k)))) return badField('minReviewSeconds', mt('Tempo minimo non valido: secondi interi.'));
    if (b.knownErrorRate != null && (typeof b.knownErrorRate !== 'number' || b.knownErrorRate < 0 || b.knownErrorRate > 1)) return badField('knownErrorRate', mt('Il tasso di errore va da 0 a 1.'));
    if (b.tiers != null && (typeof b.tiers !== 'object' || Array.isArray(b.tiers))) return badField('tiers', mt('Fasce non valide.'));
    Object.assign(p, {
      controlModel: b.controlModel, tiers: b.tiers ?? null, doubleValidation: b.doubleValidation, suspensionHolderId: b.suspensionHolderId ?? null, technicalDisableAvailable: b.technicalDisableAvailable ?? null,
      minReviewSeconds: b.minReviewSeconds ?? null, minReviewSource: b.minReviewSource ?? null, knownErrorRate: b.knownErrorRate ?? null, knownErrorSource: b.knownErrorSource ?? null, designerId: u.id,
    });
    addContributor(p, 'designers', u.id); // T-174: in sola aggiunta
    hist(p, u, 'oversight.design_saved', mt('Controllo: {model}', { model: MODEL_LABEL[p.controlModel!] }));
    refreshOversightConditions();
    return ok(pointView(p, u));
  }),

  http.post(`${API}/decision-points/:id/assignments`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const p = pointFor(u, String(params.id));
    if (p instanceof Response) return p;
    if (!permissionsOf(u, p).canAssign) return forbidden(mt('Assegnano i revisori il CAIO o il responsabile dell’impiego'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['userId', 'oversightRole', 'tier', 'authority', 'validFrom', 'validUntil', 'qualificationRequired']);
    if (ex) return ex;
    const person = tenantUsers(u.tenantId).find((x) => x.id === b.userId);
    if (!person || person.role === 'board') return badField('userId', mt('Persona non valida.'));
    if (!['primary_reviewer', 'second_reviewer', 'escalation_authority'].includes(b.oversightRole)) return badField('oversightRole', mt('Ruolo non valido.'));
    if (!['all', 'threshold', 'sample', 'uncertainty'].includes(b.tier)) return badField('tier', mt('Fascia non valida.'));
    if (!isText(b.authority, 3, 500)) return badField('authority', mt('Scrivi che cosa può fare questa persona.'));
    if (!isDay(b.validFrom)) return badField('validFrom', mt('Data non valida.'));
    if (b.validUntil != null && (!isDay(b.validUntil) || b.validUntil < b.validFrom)) return badField('validUntil', mt('La fine non può precedere l’inizio.'));
    // sorv-0.2.1 (T-175): niente incarichi con la fine già nel passato
    if (b.validUntil != null && b.validUntil < today()) return badField('validUntil', mt('La fine dell’incarico non può essere nel passato.'));
    if (typeof b.qualificationRequired !== 'boolean') return badField('qualificationRequired', mt('Valore non valido.'));
    const na = assignabilityFail(u.tenantId, p.systemId, b.userId, 'userId');
    if (na) return na;
    const act = activeAssignments(p.id);
    const otherRole = b.oversightRole === 'primary_reviewer' ? 'second_reviewer' : b.oversightRole === 'second_reviewer' ? 'primary_reviewer' : null;
    if (otherRole && act.some((a) => a.oversightRole === otherRole && a.userId === b.userId)) {
      return fail(400, 'SAME_PERSON_DOUBLE_VALIDATION', mt('Primo e secondo revisore devono essere due persone diverse.'), { rule: 'SoD-7', field: 'userId' });
    }
    const a: Assignment = { id: newId(), tenantId: u.tenantId, decisionPointId: p.id, userId: b.userId, oversightRole: b.oversightRole, tier: b.tier, authority: b.authority.trim(), validFrom: b.validFrom, validUntil: b.validUntil ?? null, qualificationRequired: b.qualificationRequired };
    ovDb.assignments.push(a);
    hist(p, u, 'oversight.assignment_added', `${ROLE_LABEL[a.oversightRole]}: ${person.name}`);
    refreshOversightConditions();
    return ok({ assignment: { ...a, userName: person.name, oversightRoleLabel: ROLE_LABEL[a.oversightRole], active: isActiveAssignment(a) } }, 201);
  }),

  http.patch(`${API}/oversight-assignments/:id`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const a = ovDb.assignments.find((x) => x.id === params.id && x.tenantId === u.tenantId);
    if (!a) return notFound();
    const p = pointFor(u, a.decisionPointId);
    if (p instanceof Response) return p;
    if (!permissionsOf(u, p).canAssign) return forbidden();
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['validUntil']);
    if (ex) return ex;
    if (!isDay(b.validUntil)) return badField('validUntil', mt('Data non valida.'));
    if (b.validUntil < a.validFrom) return badField('validUntil', mt('La fine non può precedere l’inizio.'));
    // sorv-0.2.1 (T-175): un incarico si chiude o se ne anticipa la fine; non si riapre né si allunga
    const day = today();
    if (a.validUntil && a.validUntil <= day) return fail(400, 'ASSIGNMENT_CLOSED', mt('Questo incarico è già chiuso e non si riapre: per incaricare di nuovo la persona crea un incarico nuovo.'), { field: 'validUntil', validUntil: a.validUntil });
    if (b.validUntil < day) return badField('validUntil', mt('La fine dell’incarico non può essere nel passato: al più presto oggi.'));
    if (a.validUntil && b.validUntil > a.validUntil) return fail(400, 'ASSIGNMENT_END_NOT_EXTENDABLE', mt('La fine di un incarico si può solo anticipare: per prolungarlo crea un incarico nuovo.'), { field: 'validUntil', validUntil: a.validUntil });
    if (b.validUntil > day) {
      const otherRole = a.oversightRole === 'primary_reviewer' ? 'second_reviewer' : a.oversightRole === 'second_reviewer' ? 'primary_reviewer' : null;
      if (otherRole && ovDb.assignments.some((x) => x.id !== a.id && x.decisionPointId === a.decisionPointId && x.oversightRole === otherRole && x.userId === a.userId && (!x.validUntil || x.validUntil > day))) {
        return fail(400, 'SAME_PERSON_DOUBLE_VALIDATION', mt('Primo e secondo revisore devono essere due persone diverse.'), { rule: 'SoD-7', field: 'userId' });
      }
    }
    a.validUntil = b.validUntil;
    hist(p, u, 'oversight.assignment_ended', b.validUntil <= day ? mt('Fine dell’assegnazione di {name} dal {date}', { name: name(a.userId), date: fmtDay(b.validUntil) }) : mt('Fine fissata dell’assegnazione di {name} dal {date}', { name: name(a.userId), date: fmtDay(b.validUntil) }));
    refreshOversightConditions();
    return ok({ assignment: { ...a, userName: name(a.userId), oversightRoleLabel: ROLE_LABEL[a.oversightRole], active: isActiveAssignment(a) } });
  }),

  http.put(`${API}/decision-points/:id/assessment`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const p = pointFor(u, String(params.id));
    if (p instanceof Response) return p;
    if (!['compliance', 'security'].includes(u.role)) return forbidden(mt('Le quattro condizioni le verificano Compliance o Security'));
    if (u.id === sysOwner(p.systemId) || designersOf(p).has(u.id)) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha progettato il controllo o è responsabile dell’impiego non verifica le quattro condizioni'), { rule: 'SoD-OVS-1' });
    if (p.step !== 'conditions') return fail(409, 'POINT_LOCKED', mt('Le quattro condizioni si verificano al passo «Quattro condizioni»'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['competence', 'authority', 'timeAndLoad', 'traceability']);
    if (ex) return ex;
    const out: Record<string, CondResult> = {};
    for (const [key, field] of [['competence', 'competence'], ['authority', 'authority'], ['time_and_load', 'timeAndLoad'], ['traceability', 'traceability']] as const) {
      const c = b[field];
      if (!c || typeof c !== 'object') return badField(field, mt('Rispondi a tutte e quattro le domande.'));
      const ex2 = Object.keys(c).filter((k) => !['result', 'note', 'evidenceDocumentId', ...(field === 'timeAndLoad' ? ['shiftMinutes', 'targetPerShift'] : [])].includes(k));
      if (ex2.length) return badField(`${field}.${ex2[0]}`, mt('Campo non previsto: {field}', { field: ex2[0] }));
      if (!['satisfied', 'partial', 'not_satisfied'].includes(c.result)) return badField(`${field}.result`, mt('Scegli Sì, In parte o No.'));
      const min = c.result === 'not_satisfied' ? 10 : 50;
      if (!isText(c.note, min, 5000) && !c.evidenceDocumentId) return badField(`${field}.note`, mt('Scrivi il riscontro: almeno {min} caratteri.', { min }));
      if (field === 'timeAndLoad') {
        if (c.shiftMinutes != null && (!Number.isInteger(c.shiftMinutes) || c.shiftMinutes < 1 || c.shiftMinutes > 1440)) return badField('timeAndLoad.shiftMinutes', mt('Durata del turno non valida (minuti).'));
        if (c.targetPerShift != null && (!Number.isInteger(c.targetPerShift) || c.targetPerShift < 0)) return badField('timeAndLoad.targetPerShift', mt('Obiettivo non valido.'));
      }
      out[key] = { result: c.result, note: String(c.note ?? '').trim(), evidenceDocumentId: c.evidenceDocumentId ?? null, ...(field === 'timeAndLoad' ? { shiftMinutes: c.shiftMinutes ?? null, targetPerShift: c.targetPerShift ?? null } : {}) };
    }
    const assessment: Assessment = { id: newId(), decisionPointId: p.id, version: p.version, assessedBy: u.id, assessedAt: nowIso(), conditions: out };
    ovDb.assessments.push(assessment);
    addContributor(p, 'assessors', u.id); // T-174: in sola aggiunta
    const counts = ['satisfied', 'partial', 'not_satisfied'].map((r) => Object.values(out).filter((c) => c.result === r).length);
    hist(p, u, 'oversight.conditions_assessed', mt('Quattro condizioni: {sat} soddisfatte, {part} in parte, {no} non soddisfatte', { sat: counts[0], part: counts[1], no: counts[2] }));
    refreshOversightConditions();
    const view = assessmentView(assessment, p)!;
    return ok({ assessment: view, capacity: view.capacity, warnings: view.warnings });
  }),

  http.post(`${API}/decision-points/:id/metrics`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const p = pointFor(u, String(params.id));
    if (p instanceof Response) return p;
    if (!permissionsOf(u, p).canRecordMetrics) return p.status !== 'approved' && (['caio', 'compliance', 'security'].includes(u.role) || sysOwner(p.systemId) === u.id) ? fail(409, 'POINT_NOT_APPROVED', mt('I dati si caricano solo per i punti approvati')) : forbidden(mt('Caricano i dati il CAIO, Compliance, Security o il responsabile dell’impiego'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const e = checkMetrics(p, b);
    if (e) return fail(e.status, e.code, e.message, { field: e.field, ...(e.code === 'METRICS_VERSION_LIMIT' ? { period: b.period, maxVersions: MAX_METRICS_VERSIONS } : {}) });
    return ok(applyMetrics(p, b, u, 'manual'), 201);
  }),

  http.post(`${API}/oversight/metrics/import`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (!['caio', 'compliance', 'security', 'system_owner'].includes(u.role)) return forbidden();
    let text = '';
    let size = 0;
    try {
      const f = (await request.formData()).get('file');
      if (!f || typeof f === 'string') return badField('file', mt('File mancante (campo "file")'));
      size = f.size;
      // S.12, punto 12: oltre il limite generale degli upload il server risponde 413 (come per le evidenze)
      if (size > UPLOAD_LIMIT) return fail(413, 'PAYLOAD_TOO_LARGE', mt('File troppo grande'));
      if (size > CSV_MAX_BYTES) return badField('file', mt('File troppo grande: al massimo {kb} KB.', { kb: CSV_MAX_BYTES / 1024 }));
      text = await f.text();
    } catch {
      return badField('file', mt('Serve un file CSV'));
    }
    return importMetricsCsv(u, text);
  }),

  http.post(`${API}/oversight/documents`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (!['caio', 'compliance', 'hr', 'security', 'system_owner'].includes(u.role)) return forbidden();
    try {
      const form = await request.formData();
      const f = form.get('file');
      const title = String(form.get('title') ?? '').trim();
      if (!f || typeof f === 'string' || !title) return badField('title', mt('Servono il file e il titolo'));
      const quota = documentQuotaProblem(u, f.size);
      if (quota) return quota;
      const id = newId();
      ovDb.documents.set(id, { id, tenantId: u.tenantId, title, filename: f.name, uploadedBy: u.id, uploadedAt: nowIso(), sizeBytes: f.size });
      return ok({ documentId: id, title, sha256: 'cd'.repeat(32) }, 201);
    } catch {
      return badField('file', mt('Serve un file'));
    }
  }),

  http.put(`${API}/settings/oversight/time-data-basis`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (!['caio', 'compliance', 'hr'].includes(u.role)) return forbidden(mt('Registrano la base il CAIO, Compliance o HR'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['scope', 'systemId', 'documentId', 'workersInformedAt']);
    if (ex) return ex;
    if (!['tenant', 'system'].includes(b.scope)) return badField('scope', mt('Indica se vale per tutta l’organizzazione o per un impiego.'));
    if (b.scope === 'system' && !(typeof b.systemId === 'string' && db.systems.get(b.systemId)?.tenantId === u.tenantId)) return badField('systemId', mt('Impiego non valido.'));
    if (b.scope === 'tenant' && b.systemId) return badField('systemId', mt('Con l’ambito «organizzazione» non si indica un impiego.'));
    const d = ovDb.documents.get(b.documentId);
    if (!d || d.tenantId !== u.tenantId) return badField('documentId', mt('Documento non valido.'));
    if (!isDay(b.workersInformedAt) || b.workersInformedAt > today()) return badField('workersInformedAt', mt('Indica quando le persone sono state informate (non nel futuro).'));
    const at = nowIso();
    for (const x of ovDb.bases) if (x.tenantId === u.tenantId && !x.revokedAt && x.scope === b.scope && (x.systemId ?? null) === (b.scope === 'system' ? b.systemId : null)) x.revokedAt = at;
    const informed = new Date(`${b.workersInformedAt}T12:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    const systemId = b.scope === 'system' ? (b.systemId as string) : null;
    const where = systemId ? mt('per {system}', { system: db.systems.get(systemId)?.listItem?.name ?? mt('questo impiego') }) : mt('per tutta l’organizzazione');
    const summary = mt('Registrata la base per i dati sui tempi {where}: persone informate il {date} («{title}»)', { where, date: informed, title: d.title });
    const basis: Basis = { id: newId(), tenantId: u.tenantId, scope: b.scope, systemId, documentId: d.id, workersInformedAt: b.workersInformedAt, registeredBy: u.id, registeredAt: at, revokedAt: null, summary };
    ovDb.bases.push(basis);
    // S.12, punto 10: UNA voce di registro per l'ambito (registro dell'impiego o dell'organizzazione); la storia dei
    // punti la mostra in lettura (historyOf), senza copie per punto.
    orgEvent(u, 'oversight.time_basis_registered', 'time_data_basis', basis.id, summary, null, systemId, at);
    const { summary: _s, ...out } = basis; // eslint-disable-line @typescript-eslint/no-unused-vars
    return ok({ basis: { ...out, registeredByName: u.name, documentTitle: d.title, purposeStatement: PURPOSE_STATEMENT } });
  }),

  /** sorv-0.2.1: lettura della policy interna (elenco completo, nota, chi e quando): CAIO, Compliance, Security, Auditor. */
  http.get(`${API}/settings/oversight/internal-policy`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (!FULL_READERS.includes(u.role)) return forbidden(mt('La policy interna di sorveglianza non è visibile per il tuo ruolo'));
    return ok({ internalPolicy: internalPolicyView(u.tenantId), permissions: { canEditInternalPolicy: POLICY_EDITORS.includes(u.role) } });
  }),

  /** sorv-0.2.0 (D2): impieghi nel perimetro per policy interna, impostazione dell'organizzazione. */
  http.put(`${API}/settings/oversight/internal-policy`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (!POLICY_EDITORS.includes(u.role)) return forbidden(mt('La policy interna di sorveglianza la impostano il CAIO o Compliance'));
    // sorv-0.2.1: con una sessione vera serve un'autenticazione recente (in modalità dimostrativa non si applica)
    const stale = requireRecentAuth();
    if (stale) return stale;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['systemIds', 'note']);
    if (ex) return ex;
    if (!Array.isArray(b.systemIds) || b.systemIds.length > 500 || b.systemIds.some((x: unknown) => typeof x !== 'string' || !UUID_RE.test(x))) return badField('systemIds', mt('Valore non valido: systemIds.'));
    if (b.note != null && (typeof b.note !== 'string' || b.note.trim().length > 2000)) return badField('note', mt('Valore non valido: note.'));
    const ids = [...new Set((b.systemIds as string[]).map((x) => x.toLowerCase()))];
    if (ids.some((id) => db.systems.get(id)?.tenantId !== u.tenantId)) return badField('systemIds', mt('Impiego non valido.'));
    const note = typeof b.note === 'string' ? b.note.trim() : null;
    ovDb.policies.set(u.tenantId, { systemIds: ids, note, updatedBy: u.id, updatedAt: nowIso() });
    orgEvent(u, 'oversight.internal_policy_updated', 'oversight_settings', u.tenantId, mtp('Sorveglianza umana: policy interna aggiornata ({count} impiego nel perimetro per policy)|Sorveglianza umana: policy interna aggiornata ({count} impieghi nel perimetro per policy)', ids.length), note);
    refreshOversightConditions();
    return ok({ internalPolicy: internalPolicyView(u.tenantId) });
  }),
];

/**
 * Esito di una verifica indipendente dell'effettività (bozza audit-0.1.0, §3.3 di 04-verifiche-indipendenti):
 * «effettiva» (anche con rilievi) aggiorna l'etichetta «verificato»; «non effettiva» rimette il punto da riesaminare e
 * il controllo non conta più come operante.
 */
export function recordEffectiveness(pointId: string, outcome: 'effective' | 'effective_with_findings' | 'not_effective', actorId: string, engagementCode: string, at = nowIso(), engagementId: string | null = null) {
  const p = ovDb.points.get(pointId);
  if (!p) return;
  p.effectiveness = { checkedAt: at, outcome, engagementId };
  const text = outcome === 'not_effective' ? mt('controllo non effettivo: il punto va riesaminato') : outcome === 'effective' ? mt('controllo effettivo') : mt('controllo effettivo, con rilievi');
  if (outcome === 'not_effective') {
    p.status = 'needs_review';
    p.needsReviewSince = at.slice(0, 10);
  }
  hist(p, actorId, 'oversight.effectiveness_verified', mt('Verifica indipendente {code}: {text}', { code: engagementCode, text }), null, at);
}

/** Per i test: i punti di un impiego. */
export const pointsOfSystem = (systemId: string) => pointsOf(systemId);
export { incDb };
