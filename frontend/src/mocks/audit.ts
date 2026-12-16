/**
 * Dati simulati del presidio «Verifiche indipendenti» (bozza di contratto audit-0.1.0, docs/contratto-api-verifiche.md;
 * specifica docs/analisi/09-mvp2/04-verifiche-indipendenti.md). Scenario dimostrativo (§8 della specifica):
 * - Piano 2027 in bozza, generato da Elena Marchi il 1/12/2026 dal registro (impieghi in esercizio di Alfa), ordinato per
 *   una priorità calcolata e spiegata; le giornate disponibili non sono ancora indicate. Lo approva il vertice (board).
 * - Verifica anticipata «Effettività della sorveglianza — Selezione CV», nata dall'allarme della Sorveglianza umana:
 *   Elena indipendente (nessun coinvolgimento), criteri proposti e non ancora comunicati. Laura Conti non può entrare
 *   nella squadra (ha valutato le quattro condizioni e dato il parere sulla classificazione).
 * - Verifica 2026 su Analisi Documenti (seconda parte, aprile), conteggiabile: un rilievo chiuso con verifica, un'osservazione
 *   ancora senza decisione oltre il termine (I-VER-3 = 1).
 * - Beta: presidio spento, un piano con l'impiego canarino «CANARY-BETA-91d2».
 * Regole riprodotte: perimetro mai restringibile, spostamenti motivati, copertura e divario calcolati, indipendenza
 * controllata sul registro (24 mesi, il CAIO non verifica mai), chi propone non approva, criteri bloccati dopo la
 * comunicazione, rilievi solo su criteri dichiarati, decisione espressa sui rilievi, «si accetta un rischio, non un
 * inadempimento», chiusura verificata solo da un auditor diverso da chi esegue, isolamento per organizzazione.
 */
import { http, HttpResponse } from 'msw';
import { activeModules, db, shortOfName, isActiveUser, newId, onReset, SYS, U, userById, userDisabledHooks, userEnabledHooks, USERS, type MockTask } from './data';
import { requestUser } from './auth';
import { actionHooks, auditActionChanged, createAuditFindingAction, dutyKindOf, incDb } from './incidents';
import { ovDb, ovHooks, PT, recordEffectiveness } from './oversight';
import { mt, mtp } from './i18n';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type User = NonNullable<ReturnType<typeof userById>>;

const API = '*/api/v1';
const ALFA = '10000000-0000-4000-8000-000000000001';
const BETA = '10000000-0000-4000-8000-000000000002';
const MODULE = 'assurance';

/** Identificativi fissi della demo (servono ai test). */
export const AU = {
  plan2027: 'c1000000-0000-4000-8000-000000000001',
  planBeta: 'c1000000-0000-4000-8000-000000000091',
  engCv: 'c2000000-0000-4000-8000-000000000001',
  engAnalisi: 'c2000000-0000-4000-8000-000000000002',
  findingNc: 'c3000000-0000-4000-8000-000000000001',
  findingObs: 'c3000000-0000-4000-8000-000000000002',
};
export const ATASK = {
  propose: 'c4000000-0000-4000-8000-000000000001',
  cvCriteria: 'c4000000-0000-4000-8000-000000000002',
  analisiFollowUp: 'c4000000-0000-4000-8000-000000000003',
  obsDecision: 'c4000000-0000-4000-8000-000000000004',
};

/* ---------- Utilità ---------- */

const nowIso = () => new Date().toISOString();
const today = () => nowIso().slice(0, 10);
/** V.14: finestra del lavoro sul campo al più 366 giorni; limiti per verifica. */
const MAX_WINDOW_DAYS = 366;
const LIMITS = { teamMembers: 10, openRequests: 50, findings: 100 };
const addDays = (d: string, n: number) => new Date(Date.parse(`${d.slice(0, 10)}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
function addBusinessDays(d: string, n: number) {
  let x = Date.parse(`${d.slice(0, 10)}T12:00:00Z`);
  let k = 0;
  while (k < n) {
    x += 86_400_000;
    const w = new Date(x).getUTCDay();
    if (w !== 0 && w !== 6) k += 1;
  }
  return new Date(x).toISOString().slice(0, 10);
}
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
const sysItem = (id: string | null | undefined) => (id ? db.systems.get(id)?.listItem ?? null : null);
const sysName = (id: string | null | undefined) => sysItem(id)?.name ?? null;
const sysOwner = (id: string | null | undefined) => sysItem(id)?.ownerId ?? null;
const tenantUsers = (tid: string) => USERS.filter((x) => x.tenantId === tid);
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** «24 aprile» quest'anno, «24 aprile 2026» negli altri anni. */
function fmtDay(d: string | null | undefined) {
  if (!d) return '';
  // Un istante (con l'ora) si legge nel fuso di chi guarda, come fa l'interfaccia; un giorno resta quel giorno.
  const instant = d.length > 10;
  const x = instant ? new Date(d) : new Date(`${d.slice(0, 10)}T12:00:00Z`);
  const tz = instant ? {} : { timeZone: 'UTC' };
  const withYear = (instant ? String(x.getFullYear()) : d.slice(0, 4)) !== today().slice(0, 4);
  return new Intl.DateTimeFormat('it-IT', withYear ? { day: 'numeric', month: 'long', year: 'numeric', ...tz } : { day: 'numeric', month: 'long', ...tz }).format(x);
}
const isDay = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const isText = (v: unknown, min = 1, max = 5000) => typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;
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
  return x.length ? badField(x[0], mt('Campo non previsto: {v}', { v: x[0] })) : null;
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Form multipart: prima il parser nativo, poi uno minimo (in jsdom il parser di Node non sempre funziona). */
async function readForm(request: Request): Promise<Map<string, string | { name: string; size: number }> | null> {
  try {
    const f = await request.clone().formData();
    const out = new Map<string, string | { name: string; size: number }>();
    f.forEach((v, k) => out.set(k, typeof v === 'string' ? v : { name: (v as File).name, size: (v as File).size }));
    if (!out.size) throw new Error('vuoto');
    return out;
  } catch {
    const type = request.headers.get('Content-Type') ?? '';
    const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
    if (!boundary) return null;
    const text = new TextDecoder('latin1').decode(await request.arrayBuffer());
    const out = new Map<string, string | { name: string; size: number }>();
    for (const part of text.split(`--${boundary}`)) {
      const sep = part.indexOf('\r\n\r\n');
      if (sep < 0) continue;
      const head = part.slice(0, sep);
      const content = part.slice(sep + 4).replace(/\r\n$/, '');
      const n = /name="([^"]*)"/i.exec(head)?.[1];
      const fn = /filename="([^"]*)"/i.exec(head)?.[1];
      if (n) out.set(n, fn !== undefined ? { name: fn, size: content.length } : new TextDecoder().decode(Uint8Array.from(content, (c) => c.charCodeAt(0))));
    }
    return out;
  }
}

/* ---------- Vocabolario ---------- */

export const GRADE_LABEL: Record<string, string> = { major_nc: mt('Non conformità grave'), nc: mt('Non conformità'), observation: mt('Osservazione'), improvement: mt('Opportunità di miglioramento') };
/** Termine massimo (giorni dalla decisione) per eseguire l'azione decisa (§2.7). */
const GRADE_TERM: Record<string, number> = { major_nc: 30, nc: 60, observation: 180, improvement: 365 };
const KIND_LABEL: Record<string, string> = { standard: mt('verifica ordinaria'), oversight_effectiveness: mt('effettività della sorveglianza') };
const ORIGIN_LABEL: Record<string, string> = { plan: mt('dal piano annuale'), oversight_alarm: mt('da un allarme della sorveglianza umana'), request: mt('a richiesta'), incident: mt('da un incidente') };
const TYPE_LABEL: Record<string, string> = { first_party: mt('prima parte (interna)'), second_party: mt('seconda parte (sul fornitore)'), third_party: mt('terza parte (esterna)') };
const STRATUM_LABEL: Record<string, string> = { ordinary: mt('Casi ordinari'), edge: mt('Casi vicini alla soglia'), complaint: mt('Casi con un reclamo') };
const TECHNIQUE_LABEL: Record<string, string> = { document_review: mt('Esame dei documenti'), interview: mt('Colloqui'), real_case_test: mt('Prova su casi reali'), observation: mt('Osservazione sul campo') };
const OUTCOME_LABEL: Record<string, string> = { met: mt('Soddisfatto'), not_met: mt('Non soddisfatto'), not_assessable: mt('Non valutabile') };
const JUDGEMENT_LABEL: Record<string, string> = { effective: mt('Effettiva'), effective_with_findings: mt('Effettiva, con rilievi'), not_effective: mt('Non effettiva') };
const GAP_DECISION_LABEL: Record<string, string> = { full: mt('il vertice ha dato le risorse per coprire il necessario'), partial: mt('il vertice ha dato risorse in parte'), risk_assumed: mt('il vertice ha assunto il rischio del divario') };
const PLAN_STATUS_LABEL: Record<string, string> = { draft: mt('In preparazione'), proposed: mt('Proposto al vertice'), approved: mt('Approvato'), in_execution: mt('In esecuzione'), closed: mt('Chiuso') };
const COMPETENCE_LABEL: Record<string, string> = { adequate: mt('adeguata'), to_integrate: mt('da integrare') };
const ACCESS_LABEL: Record<string, string> = { internal_designation: mt('designazione interna'), external_processor_appointment: mt('nomina a responsabile esterno del trattamento') };
const STEPS: [string, string][] = [['planned', mt('Pianificata')], ['independence', mt('Indipendenza')], ['criteria', mt('Criteri e campione')], ['fieldwork', mt('Lavoro sul campo')], ['reporting', mt('Rapporto')], ['follow_up', mt('Decisioni sui rilievi')]];
const PLAN_STEPS: [string, string][] = [['generate', mt('Generazione')], ['propose', mt('Proposta')], ['approval', mt('Approvazione')]];
const FULL_READERS = ['caio', 'compliance', 'security', 'auditor'];
const LOOKBACK_MONTHS = 24;
const STANDARD_DAYS = { high: 8, medium: 4, low: 2 } as const;

/** Criteri precaricati per l'effettività della sorveglianza: i primi due sono obbligatori. */
const OVERSIGHT_CRITERIA: { key: string; description: string; expectedEvidence: string; mandatory?: boolean; legal?: boolean }[] = [
  { key: 'OV-1', description: mt('Il sistema è usato come indicano le istruzioni del fornitore'), expectedEvidence: mt('Istruzioni d’uso e configurazione in esercizio'), mandatory: true },
  { key: 'OV-2', description: mt('Le decisioni critiche e le soglie sono quelle descritte nel punto decisionale'), expectedEvidence: mt('Configurazione della soglia e scheda del punto decisionale'), mandatory: true },
  { key: 'OV-3', description: mt('Il modo di controllo è coerente con la categoria: per A e D ogni caso è esaminato prima dell’effetto'), expectedEvidence: mt('Procedura del controllo e dati del mese'), legal: true },
  { key: 'OV-4', description: mt('Su casi reali del campione, chi esamina arriva a una decisione propria'), expectedEvidence: mt('Ripetizione della decisione su casi del campione') },
  { key: 'OV-5', description: mt('Il tempo d’esame è compatibile con il minimo stimato'), expectedEvidence: mt('Tempi d’esame del periodo, solo aggregati'), legal: true },
  { key: 'OV-6', description: mt('Dove serve, la decisione ha la sua motivazione'), expectedEvidence: mt('Campione di decisioni con la motivazione') },
  { key: 'OV-7', description: mt('Gli esiti cambiati sono coerenti con l’errore noto del sistema'), expectedEvidence: mt('Dati mensili e stima dell’errore noto') },
  { key: 'OV-8', description: mt('I casi incerti ricevono più attenzione degli altri'), expectedEvidence: mt('Casi incerti del campione') },
  { key: 'OV-9', description: mt('Nei colloqui chi esamina conferma competenza, autorità e tempo'), expectedEvidence: mt('Note dei colloqui') },
  { key: 'OV-10', description: mt('Decisione e motivo restano tracciati; la base per i dati sui tempi è registrata'), expectedEvidence: mt('Registro delle decisioni e base registrata') },
];

/* ---------- Archivio ---------- */

interface Ev { occurredAt: string; actorName: string | null; action: string; summary: string; rationale: string | null }
interface PlanItem {
  id: string; systemId: string; klass: 'high' | 'medium' | 'low'; days: number; priorityScore: number; reasons: string[]; computedRank: number; adoptedRank: number;
  overrideRationale: string | null; quarter: string | null; verificationType: string; leadAuditorId: string | null; leadNote: string | null;
  needed: boolean; neededReason: string | null; engagementId: string | null;
}
interface Plan {
  id: string; tenantId: string; year: number; status: string; generatedAt: string; generatedBy: string; priorityPolicyVersion: number;
  resources: { internalDays: number; externalDays: number } | null; items: PlanItem[]; gapDecision: string | null; approvalMode: string | null;
  approvedBy: string | null; approvedAt: string | null; approvalRationale: string | null; approvalConditions: string[]; history: Ev[]; proposeTaskId: string | null; approvalTaskId: string | null;
}
interface Criterion { key: string; description: string; expectedEvidence: string; mandatory: boolean; legal: boolean }
interface Outcome { outcome: string; evidenceDocumentIds: string[]; note: string; at: string; by: string }
/** audit-0.5.0 (V.18 punto 2): un conflitto nasce da un atto proprio, con fonte, atto, data e oggetto; si può contestare una volta. */
interface Conflict {
  key: string; kind: string; label: string; date: string | null; source: string; act: string;
  ref: { type: 'ai_system' | 'decision_point' | 'action' | 'incident' | 'involvement'; id: string; code: string | null } | null;
  contestable: boolean; contest: { note: string; at: string } | null;
}
interface Assessment { decision: 'admitted' | 'excluded'; rationale: string; safeguards: string | null; by: string; byRole: string; at: string }
interface Declaration {
  userId: string; otherLinks: string; competence: string; competenceNote: string | null; dataAccessTitle: string; dataAccessReference: string; dataAccessDatedAt: string; autoCheck: Conflict[];
  /** dichiarato: independent · to_assess (altri legami) · not_independent (conflitti nel registro) */
  outcome: string; declaredAt: string;
  /** audit-0.3.0 (T-183) */
  hasOtherLinks?: boolean; assessment?: Assessment | null;
}
interface Doc { id: string; title: string; filename: string; uploadedBy: string; uploadedAt: string; requestId: string | null }
interface Req { id: string; title: string; dueDate: string; note: string | null; assigneeId: string; taskId: string; status: 'open' | 'answered' | 'cancelled'; createdAt: string }
interface Engagement {
  id: string; tenantId: string; code: string; planId: string | null; planItemId: string | null; systemId: string; kind: string; origin: string; originRef: string | null;
  leadAuditorId: string; teamIds: string[]; verificationType: string; windowFrom: string; windowTo: string; criteria: Criterion[]; criteriaCommunicatedAt: string | null;
  sample: { strata: { stratum: string; size: number; selectionRule: string }[]; techniques: string[] } | null; outcomes: Record<string, Outcome>; declarations: Declaration[];
  documents: Doc[]; requests: Req[]; effectivenessJudgement: string | null; conclusions: string | null; limitations: string | null; reportIssuedAt: string | null;
  status: string; createdAt: string; createdBy: string; history: Ev[]; stepTaskId: string | null; closedAt: string | null;
  /** audit-0.3.0: chi è stato escluso dalla squadra dopo la valutazione (non è più in squadra, ma «ne ha fatto parte») */
  excludedIds?: string[];
  /** audit-0.4.0: esclusioni di chi non aveva ancora dichiarato (conflitto nel registro) */
  undeclaredExclusions?: Record<string, Assessment>;
  /** audit-0.5.0 (T-193): sospesa perché manca chi conduce; riprende dallo stesso passo */
  suspension?: { at: string; from: string; reason: string; need: string; leadId: string } | null;
  /** audit-0.5.0 (T-193): annullamento solo per decisione motivata */
  cancellation?: { by: string; byRole: string; reason: string; at: string } | null;
  /** audit-0.6.0 (T-198): invito alla squadra. Senza riga = in squadra da prima dell'invito (accettato). */
  teamMeta?: Record<string, { acceptance: 'pending' | 'accepted'; addedBy: string; addedAt: string }>;
  /** audit-0.6.0 (T-198): chi è uscito dalla squadra (rifiuto o rimozione motivata): resta nella storia */
  leftTeam?: { userId: string; acceptance: 'declined' | 'removed'; by: string; at: string; reason: string | null }[];
}
interface Finding {
  id: string; tenantId: string; engagementId: string; criterionKey: string; title: string; fact: string; evidenceDocumentIds: string[]; grade: string;
  proposedClosureCriterion: string; isLegalBreach: boolean; state: 'draft' | 'issued' | 'withdrawn'; decisionDueDate: string | null;
  decision: { kind: string; by: string; at: string; rationale: string; until: string | null } | null;
  pertinence: { status: 'pending' | 'rejected' | 'confirmed'; proposedBy: string; proposedAt: string; rationale: string; reviewerId: string | null; reviewRationale: string | null; reviewTaskId: string | null } | null;
  decisionTaskId: string | null; createdAt: string; createdBy: string;
  /** Stesso criterio già chiuso sullo stesso impiego negli ultimi 24 mesi: grado alzato di uno (audit-0.2.0). */
  recurrent?: boolean;
  /** audit-0.4.0: quante volte si è ripresentato; dalla terza sale al CAIO (o al vertice) */
  recurrenceCount?: number; recurrenceEscalatedAt?: string | null;
}

/** V.15: da quali dati la piattaforma ricava i coinvolgimenti e quali non può ricavare (stesse frasi del backend). */
const DERIVED_FROM = [
  mt('responsabile dell’impiego (scheda dell’impiego)'),
  mt('progetto del controllo umano salvato, verifica delle quattro condizioni, approvazione, dati mensili importati'),
  mt('azioni sull’impiego eseguite, provate o verificate da te; rischio residuo accettato o rinvio approvato'),
  mt('incidenti classificati o gestiti da te (contenimento, analisi delle cause)'),
  mt('ruolo di CAIO (governa il programma)'),
];
/** audit-0.5.0 (V.18 punto 1): le fonti, con l'atto proprio che conta. */
const DERIVED_SOURCES = [
  { source: 'role', act: mt('ha il ruolo di CAIO (regola strutturale, non contestabile)') },
  { source: 'system_owner', act: mt('è oggi responsabile dell’impiego') },
  { source: 'oversight_design', act: mt('ha salvato il progetto del controllo umano') },
  { source: 'oversight_assessment', act: mt('ha registrato la verifica delle quattro condizioni') },
  { source: 'oversight_approval', act: mt('ha approvato il controllo umano') },
  { source: 'oversight_metrics', act: mt('ha importato i dati mensili delle decisioni esaminate') },
  { source: 'action_execution', act: mt('ha dichiarato eseguita un’azione sull’impiego, ne ha caricato una prova o chiesto il rinvio') },
  { source: 'action_verification', act: mt('ha verificato l’esito di un’azione') },
  { source: 'action_decision', act: mt('ha accettato il rischio residuo o approvato un rinvio') },
  { source: 'incident_classification', act: mt('ha classificato un incidente sull’impiego') },
  { source: 'incident_management', act: mt('ha deciso un contenimento o scritto l’analisi delle cause') },
  { source: 'registry', act: mt('coinvolgimento del registro (dichiarato o confermato da una seconda persona)') },
];
const HOW_TO_CONTEST = mt('Se un conflitto non è corretto, la persona interessata lo contesta una volta con una nota: il conflitto resta, ma chi conduce e chi valuta leggono la contestazione. Un coinvolgimento del registro si corregge chiedendone la revoca.');
/** Contestazioni (T-192): una per conflitto, mai riscritte. Chiave: tenant|persona|impiego|conflitto. */
export const conflictContests = new Map<string, { id: string; note: string; at: string }>();
const contestKey = (tid: string, uid: string, sid: string, key: string) => `${tid}|${uid}|${sid}|${key}`;
const NOT_DERIVABLE = [
  mt('pareri sulla classificazione AI Act (si registrano in «Coinvolgimenti»)'),
  mt('approvazione della valutazione del rischio (si registra in «Coinvolgimenti»)'),
  mt('legami personali o economici (li dichiara la persona; se ce ne sono, li valuta il CAIO o il vertice)'),
];
const NO_LINKS = /^\s*(nessun[oa]?|no|none)\s*\.?\s*$/i;
/** Etichette dei tipi di coinvolgimento registrabili (stesse del backend, T-183). */
export const INVOLVEMENT_KIND_LABEL: Record<string, string> = {
  system_owner: mt('responsabile dell’impiego'),
  oversight_designer_or_assessor: mt('progettazione o valutazione del controllo umano'),
  approver: mt('approvazione'),
  oversight_reviewer: mt('esame delle decisioni o sospensione'),
  action_owner: mt('responsabile di un’azione o di un incidente'),
  risk_assessor: mt('valutazione del rischio o classificazione di un incidente'),
  classification_proposer_or_assessor: mt('parere o proposta sulla classificazione AI Act'),
};
interface Involvement {
  id: string; tenantId: string; systemId: string; userId: string; kind: string; label: string; date: string;
  recordedBy: string | null; recordedAt: string; revokedAt: string | null; revokedBy: string | null; revocationReason: string | null;
  /** audit-0.4.0: dichiarato da sé conta subito; registrato da altri è `proposed` finché una seconda persona non decide */
  status?: 'proposed' | 'confirmed' | 'rejected'; selfDeclared?: boolean;
  decidedBy?: string | null; decidedAt?: string | null; decisionReason?: string | null;
  subjectNote?: string | null; subjectNoteAt?: string | null;
  revocationRequestedBy?: string | null; revocationRequestedAt?: string | null; revocationRequestReason?: string | null;
}
const invStatus = (x: Involvement) => x.status ?? 'confirmed';
const invCounts = (x: Involvement) => invStatus(x) === 'confirmed' && !x.revokedAt;
const invPending = (x: Involvement): 'record' | 'revocation' | null =>
  invStatus(x) === 'proposed' ? 'record' : invStatus(x) === 'confirmed' && !x.revokedAt && x.revocationRequestedBy ? 'revocation' : null;
const INVOLVEMENT_PENDING_LIMIT = 10;
/** Voci della storia che vede solo la squadra (V.14 punto 1). */
const TEAM_ONLY_HISTORY = ['audit.finding_drafted', 'audit.finding_withdrawn'];

export const auDb = {
  plans: new Map<string, Plan>(),
  engagements: new Map<string, Engagement>(),
  findings: new Map<string, Finding>(),
  /** Coinvolgimenti che il registro dimostrativo non ha (es. pareri sulla classificazione): stessa forma dell'auto-check. */
  involvements: [] as Involvement[],
  seq: {} as Record<string, number>,
};

const histP = (p: Plan, actor: string | null, action: string, summary: string, rationale: string | null = null, at = nowIso()) => p.history.push({ occurredAt: at, actorName: name(actor), action, summary, rationale });
function histE(e: Engagement, actor: string | null, action: string, summary: string, rationale: string | null = null, at = nowIso()) {
  e.history.push({ occurredAt: at, actorName: name(actor), action, summary, rationale });
  // stesso fatto nel registro dell'impiego (append-only)
  const s = db.systems.get(e.systemId);
  // bozze scritte e ritirate: le vede solo la squadra, non finiscono nel registro dell'impiego (V.14 punto 1)
  if (!s || TEAM_ONLY_HISTORY.includes(action)) return;
  const who = actor ? userById(actor) : null;
  db.seq += 1;
  s.audit.unshift({
    id: newId(), seq: db.seq, occurredAt: at, actorId: who?.id ?? null, actorName: who?.name ?? null, actorRole: who?.role ?? null, authMethod: 'demo',
    action, entityType: 'audit_engagement', entityId: e.id, systemId: e.systemId, summary: `${e.code} · ${summary}`, technicalSummary: summary, codes: [], rationale, before: null, after: null,
  });
}

/* ---------- Indipendenza (§2.5): letta dal registro, mai dichiarata soltanto ---------- */

const within = (date: string | null) => !date || date.slice(0, 10) >= addDays(today(), -Math.round(LOOKBACK_MONTHS * 30.44));
// T-199: la verifica anticipata si riconosce dalla natura del dovere, mai dal titolo
const isEarlyVerification = (a: Json) => dutyKindOf(a) === 'early_verification';

/** Coinvolgimenti di una persona con un impiego negli ultimi 24 mesi (SoD-5 esteso, SoD-AUD-1, SoD-OVS-4). */
export function involvementsOf(tenantId: string, userId: string, systemId: string): Conflict[] {
  const u = userById(userId);
  if (!u || u.tenantId !== tenantId) return [];
  const out: Conflict[] = [];
  const sysCode = sysItem(systemId)?.code ?? null;
  const push = (c: Omit<Conflict, 'contestable' | 'contest'> & { contestable?: boolean }) => {
    const done = conflictContests.get(contestKey(tenantId, userId, systemId, c.key));
    out.push({ ...c, contestable: c.contestable ?? true, contest: done ? { note: done.note, at: done.at } : null });
  };
  // audit-0.5.0 (T-192): contano solo gli atti propri della persona; le nomine fatte da altri no
  if (u.role === 'caio') push({ key: 'role:caio', kind: 'governs_the_programme', source: 'role', act: mt('ha il ruolo di CAIO'), label: mt('governa il programma: il CAIO non verifica mai'), date: null, ref: null, contestable: false });
  if (sysOwner(systemId) === userId) push({ key: `system_owner:${systemId}`, kind: 'system_owner', source: 'system_owner', act: mt('è oggi responsabile dell’impiego'), label: mt('è responsabile dell’impiego'), date: null, ref: { type: 'ai_system', id: systemId, code: sysCode } });
  for (const p of ovDb.points.values()) {
    if (p.tenantId !== tenantId || p.systemId !== systemId) continue;
    const pref = { type: 'decision_point' as const, id: p.id, code: p.code ?? null };
    if (p.designerId === userId) push({ key: `oversight_design:${p.id}`, kind: 'oversight_designer_or_assessor', source: 'oversight_design', act: mt('ha salvato il progetto del controllo umano'), label: mt('ha progettato il controllo umano su «{v}»', { v: p.name }), date: p.history.find((h: Json) => h.action === 'oversight.design_saved')?.occurredAt ?? p.approvedAt, ref: pref });
    for (const a of ovDb.assessments) if (a.decisionPointId === p.id && a.assessedBy === userId) push({ key: `oversight_assessment:${p.id}`, kind: 'oversight_designer_or_assessor', source: 'oversight_assessment', act: mt('ha registrato la verifica delle quattro condizioni'), label: mt('ha valutato le quattro condizioni della sorveglianza'), date: a.assessedAt, ref: pref });
    if (p.approvedBy === userId) push({ key: `oversight_approval:${p.id}`, kind: 'approver', source: 'oversight_approval', act: mt('ha approvato il controllo umano'), label: mt('ha approvato il controllo umano su «{v}»', { v: p.name }), date: p.approvedAt, ref: pref });
    const imported = ovDb.metrics.filter((m) => m.decisionPointId === p.id && m.importedBy === userId).sort((a, b) => b.importedAt.localeCompare(a.importedAt))[0];
    if (imported) push({ key: `oversight_metrics:${p.id}`, kind: 'oversight_designer_or_assessor', source: 'oversight_metrics', act: mt('ha importato i dati mensili delle decisioni esaminate'), label: mt('ha caricato i dati mensili di «{v}»', { v: p.name }), date: imported.importedAt, ref: pref });
  }
  for (const a of incDb.actions.values()) {
    if (a.tenantId !== tenantId || a.systemId !== systemId || isEarlyVerification(a)) continue;
    const aref = { type: 'action' as const, id: a.id, code: a.code ?? null };
    const proof = a.proofs.find((x) => x.uploadedBy === userId);
    if (a.declaredDoneBy === userId || proof) push({ key: `action_execution:${a.id}`, kind: 'action_owner', source: 'action_execution', act: a.declaredDoneBy === userId ? mt('ha dichiarato eseguita l’azione') : mt('ha caricato una prova dell’azione'), label: mt('ha eseguito l’azione «{title}»', { title: a.title }), date: a.declaredDoneAt ?? proof?.uploadedAt ?? null, ref: aref });
    if (a.verifiedBy === userId && a.originType !== 'audit_finding') push({ key: `action_verification:${a.id}`, kind: 'risk_assessor', source: 'action_verification', act: mt('ha verificato l’esito dell’azione'), label: mt('ha verificato l’azione «{title}»', { title: a.title }), date: a.verifiedAt, ref: aref });
  }
  for (const i of incDb.incidents.values()) {
    if (i.tenantId !== tenantId || i.systemId !== systemId || i.classifierId !== userId || !i.triagedAt) continue;
    push({ key: `incident_classification:${i.id}`, kind: 'risk_assessor', source: 'incident_classification', act: mt('ha classificato l’incidente'), label: mt('ha classificato l’incidente «{title}»', { title: i.title }), date: i.triagedAt, ref: { type: 'incident', id: i.id, code: i.code ?? null } });
  }
  // registrati a parte (T-183, T-189): le revoche non contano più
  for (const x of auDb.involvements) {
    if (x.tenantId === tenantId && x.systemId === systemId && x.userId === userId && invCounts(x)) push({ key: `registry:${x.id}`, kind: x.kind, source: 'registry', act: x.selfDeclared ? mt('coinvolgimento dichiarato da sé') : mt('coinvolgimento confermato da una seconda persona'), label: x.label, date: x.date, ref: { type: 'involvement', id: x.id, code: null } });
  }
  const seen = new Set<string>();
  return out.filter((c) => within(c.date) && !seen.has(c.key) && !!seen.add(c.key)).sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')) || a.key.localeCompare(b.key));
}
/** audit-0.4.0: chiave dei quasi-duplicati dei criteri (stessa del backend: NFKC, confondibili, senza accenti, parole in ordine). */
const CONFUSABLES: Record<string, string> = {
  а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', і: 'i', ї: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ԛ: 'q', ԝ: 'w', һ: 'h', ӏ: 'l',
  α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ϲ: 'c', ϳ: 'j', ѵ: 'v', ɡ: 'g', ı: 'i', ℓ: 'l',
};
export function criterionKey(t: string): string {
  const s = String(t)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/./gu, (ch) => CONFUSABLES[ch] ?? ch)
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return s.split(' ').filter(Boolean).sort().join(' ');
}
const conflictText = (c: Conflict[]) => c.map((x) => `${x.label}${x.date ? ` il ${fmtDay(x.date)}` : ''}`).join(' e ');
function conflictSentence(userId: string, systemId: string, c: Conflict[], asLead: boolean) {
  return mt('{userId} non può {asLead} su {systemId}: {v}.', { userId: name(userId), asLead: asLead ? mt('condurre questa verifica') : mt('far parte della squadra'), systemId: sysName(systemId), v: conflictText(c) });
}
const conflictFail = (userId: string, systemId: string, c: Conflict[], asLead: boolean) =>
  fail(403, 'INDEPENDENCE_CONFLICT', conflictSentence(userId, systemId, c, asLead), { userId, systemId, conflicts: c, lookbackMonths: LOOKBACK_MONTHS, howToContest: HOW_TO_CONTEST });

/* ---------- Piano: priorità, copertura, divario (§2.3, §2.6) ---------- */

function fact(systemId: string, key: string): unknown {
  return db.systems.get(systemId)?.card.profile?.facts?.find((f: Json) => f.key === key)?.value ?? null;
}
function classOf(systemId: string): 'high' | 'medium' | 'low' {
  const li = sysItem(systemId);
  if (!li) return 'low';
  if (li.aiActCategory === 'high_risk' || li.riskLevel === 'high') return 'high';
  if (li.riskLevel === 'medium' || li.aiActCategory === 'transparency_only') return 'medium';
  return 'low';
}
const countableOf = (tid: string, systemId: string) =>
  [...auDb.engagements.values()].filter((e) => e.tenantId === tid && e.systemId === systemId && !!e.reportIssuedAt && countable(e)).sort((a, b) => String(b.reportIssuedAt).localeCompare(String(a.reportIssuedAt)));
const openFindingsOf = (tid: string, systemId: string) =>
  [...incDb.actions.values()].filter((a) => a.tenantId === tid && a.systemId === systemId && a.originType === 'audit_finding' && ['awaiting_decision', 'open', 'declared_done', 'under_review'].includes(a.status));
const pointHasAlarm = (systemId: string) =>
  [...ovDb.points.values()].some((p) => p.systemId === systemId && incDb.actions && [...incDb.actions.values()].some((a) => a.originType === 'oversight' && a.originId === p.id && isEarlyVerification(a)));

function priorityOf(tid: string, systemId: string, year: number) {
  const li = sysItem(systemId)!;
  const klass = classOf(systemId);
  const crit: [number, string | null][] = [];
  crit.push([klass === 'high' ? 3 : klass === 'medium' ? 2 : 1, klass === 'high' ? (li.aiActCategory === 'high_risk' ? mt('alto rischio per l’AI Act') : 'rischio organizzativo alto') : null]);
  const points = [...ovDb.points.values()].filter((p) => p.tenantId === tid && p.systemId === systemId && p.status !== 'retired');
  const strictPoint = points.some((p) => p.category === 'A' || p.category === 'D');
  crit.push(strictPoint ? [3, mt('decide su persone (categoria A)')] : fact(systemId, 'system.affectsNaturalPersons') === true ? [2, mt('incide su persone')] : [0, null]);
  const findings = openFindingsOf(tid, systemId);
  const worst = findings.map((a) => auDb.findings.get(a.id)?.grade).reduce((m, g) => Math.max(m, g === 'major_nc' ? 3 : g === 'nc' ? 2 : g ? 1 : 0), 0);
  crit.push([worst, worst ? mt('rilievo aperto da una verifica precedente') : null]);
  const change = db.systems.get(systemId)?.workflow;
  crit.push(change?.type === 'relevant_change' && change.status === 'active' ? [3, mt('modifica rilevante in corso')] : [0, null]);
  const since = addDays(today(), -365);
  const incs = [...incDb.incidents.values()].filter((i) => i.tenantId === tid && i.systemId === systemId && String(i.reportedAt).slice(0, 10) >= since);
  const grave = incs.find((i) => i.severity === 's1' || i.severity === 's2');
  const alarm = pointHasAlarm(systemId);
  crit.push(alarm ? [3, mt('allarme di sorveglianza')] : grave ? [3, mt('incidente {toUpperCase} nel {reportedAt}', { toUpperCase: String(grave.severity).toUpperCase(), reportedAt: String(grave.reportedAt).slice(0, 4) })] : incs.length ? [1, mt('incidente nell’ultimo anno')] : [0, null]);
  if (alarm && grave) crit.push([0, mt('incidente {toUpperCase} nel {reportedAt}', { toUpperCase: String(grave.severity).toUpperCase(), reportedAt: String(grave.reportedAt).slice(0, 4) })]);
  crit.push(li.aiActCategory === 'high_risk' ? [2, mt('obblighi in arrivo nel {year} (da verificare con un legale)', { year })] : [0, null]);
  const score = crit.reduce((s, [n]) => s + n, 0);
  const reasons = [...crit].sort((a, b) => b[0] - a[0]).map(([, r]) => r).filter((r): r is string => !!r).slice(0, 3);
  const last = countableOf(tid, systemId)[0];
  if (reasons.length < 3) reasons.push(last ? mt('ultima verifica: {date}', { date: fmtDay(last.reportIssuedAt) }) : mt('mai verificato'));
  const neededReason = klass === 'high' ? mt('alto rischio: ogni anno') : grave || alarm ? mt('incidente grave o allarme nell’ultimo anno') : klass === 'medium' && (!last || String(last.reportIssuedAt) < addDays(today(), -730)) ? mt('rischio medio: ogni due anni') : null;
  return { klass, score, reasons, neededReason, lastVerification: last?.reportIssuedAt ?? null };
}

const perimeterOf = (tid: string) => db.tenants[tid].systemOrder.filter((id) => db.systems.get(id)?.listItem.lifecycleStatus === 'active');
const auditorsOf = (tid: string) => tenantUsers(tid).filter((x) => x.role === 'auditor');

function generatePlan(tid: string, year: number, by: string, at: string, id = newId()): Plan {
  const rows = perimeterOf(tid).map((sid) => ({ sid, ...priorityOf(tid, sid, year) }));
  rows.sort((a, b) => b.score - a.score || (a.lastVerification ?? '').localeCompare(b.lastVerification ?? '') || String(sysName(a.sid)).localeCompare(String(sysName(b.sid))));
  // un campione dichiarato dei bassi: il primo per priorità
  const firstLow = rows.find((r) => r.klass === 'low');
  const items: PlanItem[] = rows.map((r, i) => {
    const free = auditorsOf(tid).find((x) => involvementsOf(tid, x.id, r.sid).length === 0);
    const neededReason = r.neededReason ?? (r === firstLow ? mt('campione dei sistemi a rischio basso') : null);
    return {
      id: newId(), systemId: r.sid, klass: r.klass, days: STANDARD_DAYS[r.klass], priorityScore: r.score, reasons: r.reasons, computedRank: i + 1, adoptedRank: i + 1,
      overrideRationale: null, quarter: `q${Math.min(4, Math.floor(i / 3) + 1)}`, verificationType: 'first_party', leadAuditorId: free?.id ?? null,
      leadNote: free ? null : mt('Nessun auditor interno indipendente: serve un verificatore esterno'), needed: !!neededReason, neededReason, engagementId: null,
    };
  });
  const plan: Plan = {
    id, tenantId: tid, year, status: 'draft', generatedAt: at, generatedBy: by, priorityPolicyVersion: 1, resources: null, items, gapDecision: null, approvalMode: null,
    approvedBy: null, approvedAt: null, approvalRationale: null, approvalConditions: [], history: [], proposeTaskId: null, approvalTaskId: null,
  };
  histP(plan, by, 'audit_plan.generated', mt('Piano {year} generato dal registro: {items}, ordinati per priorità (pesi versione 1)', { year, items: plural(items.length, mt('impiego in esercizio'), mt('impieghi in esercizio')) }), null, at);
  auDb.plans.set(plan.id, plan);
  return plan;
}

const ordered = (p: Plan) => [...p.items].sort((a, b) => a.adoptedRank - b.adoptedRank);
/** Impieghi in esercizio che non sono nel piano (entrati dopo la generazione). */
const missingFromPerimeter = (p: Plan) => perimeterOf(p.tenantId).filter((sid) => !p.items.some((i) => i.systemId === sid));
/** Insieme conseguibile: in ordine di priorità adottata, finché bastano le giornate (si ferma al primo che non entra). */
function achievableSet(p: Plan): Set<string> {
  const out = new Set<string>();
  if (!p.resources) return out;
  let left = p.resources.internalDays + p.resources.externalDays;
  for (const it of ordered(p)) {
    if (it.days > left) break;
    left -= it.days;
    out.add(it.id);
  }
  return out;
}
function coverageOf(p: Plan) {
  const set = achievableSet(p);
  const needed = p.items.filter((i) => i.needed);
  const achievableNeeded = needed.filter((i) => set.has(i.id)).length;
  const verified = p.items.filter((i) => {
    const e = i.engagementId ? auDb.engagements.get(i.engagementId) : null;
    return !!e?.reportIssuedAt && countable(e) && Number(e.reportIssuedAt.slice(0, 4)) === p.year;
  }).length;
  const prevYear = p.year - 1;
  const prevVerified = new Set([...auDb.engagements.values()].filter((e) => e.tenantId === p.tenantId && e.reportIssuedAt?.slice(0, 4) === String(prevYear) && countable(e)).map((e) => e.systemId)).size;
  return {
    perimeter: p.items.length, verifiable: p.items.length, needed: needed.length, achievable: set.size, achievableNeeded, gap: p.resources ? needed.length - achievableNeeded : null,
    daysNeeded: needed.reduce((s, i) => s + i.days, 0), daysAvailable: p.resources ? p.resources.internalDays + p.resources.externalDays : null, verified,
    previousYear: { year: prevYear, verified: prevVerified, perimeter: p.items.length },
  };
}
function coverageSentence(p: Plan) {
  const c = coverageOf(p);
  if (!p.resources) return mt('{perimeter} nel piano, ordinati per priorità; {needed} quest’anno. Indica le giornate disponibili: il divario si calcola da solo.', { perimeter: plural(c.perimeter, mt('impiego in esercizio'), mt('impieghi in esercizio')), needed: plural(c.needed, mt('è necessario'), mt('sono necessari')) });
  const head = mt('Necessari {needed}, possibili {achievable} con {days}', { needed: c.needed, achievable: c.achievableNeeded, days: plural(c.daysAvailable ?? 0, mt('giornata'), mt('giornate')) });
  return `${head}: ${c.gap === 0 ? mt('nessuno resta scoperto') : mtp('ne resta scoperto 1. Decide il vertice|ne restano scoperti {count}. Decide il vertice', c.gap ?? 0)}.`;
}
function planChecks(p: Plan) {
  const set = achievableSet(p);
  const planned = p.items.filter((i) => set.has(i.id));
  const q4 = planned.filter((i) => i.quarter === 'q4').length;
  const prev = [...auDb.findings.values()].filter((f) => f.tenantId === p.tenantId && f.state === 'issued' && incDb.actions.get(f.id)?.status === 'awaiting_decision');
  return [
    { key: 'quarters_spread', label: mt('Verifiche non concentrate nell’ultimo trimestre (al massimo il 40%)'), satisfied: planned.length === 0 || q4 / planned.length <= 0.4, detail: planned.length ? mt('{q4} su {planned} nel quarto trimestre', { q4, planned: planned.length }) : null },
    { key: 'previous_cycle', label: mt('Rilievi delle verifiche precedenti con una decisione'), satisfied: prev.length === 0, detail: prev.length ? mtp('{count} rilievo aspetta ancora una decisione|{count} rilievi aspettano ancora una decisione', prev.length) : null },
  ];
}
/** Approva il vertice; se manca, un CAIO diverso da chi propone (indipendenza ridotta). */
const planApprover = (tid: string, proposer: string | null = null) => tenantUsers(tid).find((x) => x.role === 'board') ?? tenantUsers(tid).find((x) => x.role === 'caio' && x.id !== proposer) ?? null;

/* ---------- Attività ---------- */

interface TaskOpts {
  id?: string; tenantId: string; kind?: string; category: string; title: string; summaryTitle?: string | null; assigneeId: string | null; dueDate: string | null; systemId?: string | null;
  planId?: string | null; engagementId?: string | null; findingId?: string | null; allowedActions?: string[]; actionLabels?: Json; consequenceIfIgnored?: string | null; note?: string | null;
  facts?: Json[]; waitingFor?: string[]; assessedBy?: string | null; createdAt?: string; context?: string;
  /** audit-0.4.0 */
  involvementId?: string | null; resolves?: string | null;
}
function makeTask(o: TaskOpts): string {
  const id = o.id ?? newId();
  db.tasks.set(id, {
    tenantId: o.tenantId, waitingFor: new Set(o.waitingFor ?? []), doneFor: new Set(), assessedBy: o.assessedBy ?? null,
    detail: {
      id, kind: o.kind ?? 'action', category: o.category, module: MODULE, title: o.title, summaryTitle: o.summaryTitle ?? null,
      context: o.context ?? `${mt('Verifiche indipendenti')}${o.systemId ? ` · ${sysName(o.systemId)}` : ''}`, note: o.note ?? null, dueDate: o.dueDate, dueAt: null, status: 'open', outcome: null,
      systemId: o.systemId ?? null, systemName: sysName(o.systemId), systemShortName: shortOfName(sysName(o.systemId)), workflowId: null, workflowType: null, currentStep: null, totalSteps: null, stepLabel: null, unmetConditions: 0,
      assigneeId: o.assigneeId, assigneeName: name(o.assigneeId), requestedByName: null, createdAt: o.createdAt ?? nowIso(), completedAt: null,
      consequenceIfIgnored: o.consequenceIfIgnored ?? null, facts: o.facts ?? [], evidenceId: null, controlId: null, workflow: null, conditions: [],
      allowedActions: o.allowedActions ?? ['complete'], actionLabels: o.actionLabels ?? null,
      auditPlanId: o.planId ?? null, auditEngagementId: o.engagementId ?? null, auditFindingId: o.findingId ?? null, auditInvolvementId: o.involvementId ?? null,
      ...(o.resolves ? { resolves: o.resolves } : {}),
      decisionPointId: null, incidentId: null, actionId: null, vendorId: null, vendorAssessmentId: null, vendorDisputeId: null, contractId: null,
    },
  });
  refreshAuditTasks();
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
const cond = (key: string, label: string, satisfied: boolean, detail: string | null = null) => ({ key, label, satisfied, waivable: false, detail, evidenceId: null });

function planConditions(p: Plan, category: string) {
  // spostato = scelto da chi propone (gli altri scorrono di conseguenza e non vanno motivati)
  const moved = p.items.filter((i) => i.overrideRationale !== null);
  const base = [
    cond('perimeter_complete', mt('Tutti gli impieghi in esercizio sono nel piano: nessuno escluso'), missingFromPerimeter(p).length === 0, missingFromPerimeter(p).length ? mt('Non sono nel piano: {missingFromPerimeter}{status}', { missingFromPerimeter: missingFromPerimeter(p).map((x) => sysName(x)).join(', '), status: p.status === 'draft' ? mt(' — aggiorna il perimetro') : '' }) : null),
    cond('weights_frozen', mt('Pesi della priorità fissati prima del calcolo'), true),
  ];
  if (category === 'audit_plan') {
    return [
      ...base,
      cond('overrides_motivated', mt('Ogni spostamento rispetto all’ordine calcolato è motivato'), moved.every((i) => isText(i.overrideRationale, 10))),
      cond('resources', mt('Giornate disponibili indicate: il divario è calcolato'), !!p.resources, p.resources ? null : mt('Indica le giornate interne ed esterne')),
    ];
  }
  return [...base, cond('segregation', mt('Chi approva non ha proposto il piano'), true)];
}
const engagementOfTask = (t: MockTask) => (t.detail.auditEngagementId ? auDb.engagements.get(t.detail.auditEngagementId) : undefined);
function stepConditions(e: Engagement, step: string) {
  if (step === 'independence') {
    const people = [e.leadAuditorId, ...e.teamIds];
    const missing = people.filter((uid) => stateOf(e, uid) === 'missing');
    // il registro si rilegge al momento: un coinvolgimento registrato dopo la dichiarazione conta (T-183)
    const notIndependent = people.filter((uid) => stateOf(e, uid) === 'not_independent');
    const toAssess = people.filter((uid) => stateOf(e, uid) === 'to_assess');
    const assessors = assessorsOf(e);
    const titleOk = people.every((uid) => {
      const d = e.declarations.find((x) => x.userId === uid);
      return !!d && d.dataAccessDatedAt <= today() && d.dataAccessDatedAt <= e.windowFrom;
    });
    const names = (ids: string[]) => ids.map(name).join(', ');
    return [
      cond(
        'declarations', mt('Dichiarazione di ogni verificatore, nessun conflitto trovato, altri legami valutati'), missing.length === 0 && notIndependent.length === 0 && toAssess.length === 0,
        missing.length
          ? mt('Manca la dichiarazione di {missing}', { missing: names(missing) })
          : notIndependent.length
            ? mt('Non indipendente: {notIndependent}. Chi conduce lo esclude dalla squadra', { notIndependent: names(notIndependent) })
            : toAssess.length
              ? `${mt('Altri legami dichiarati da {names}', { names: names(toAssess) })}: ${assessors.length ? mt('li valuta {names}', { names: names(assessors.map((x) => x.id)) }) : mt('non c’è nessuno che possa valutarli (né un CAIO senza conflitti né un organo di vertice): chi conduce può solo escludere')}`
              : null,
      ),
      cond('data_title', mt('Titolo di accesso ai dati registrato con data anteriore al lavoro sul campo'), titleOk),
    ];
  }
  if (step === 'criteria') {
    return [
      cond('criteria_declared', mt('Criteri dichiarati'), e.criteria.length > 0),
      cond('criteria_communicated', mt('Criteri comunicati al responsabile dell’impiego'), !!e.criteriaCommunicatedAt),
      cond('sample', mt('Campione definito, con lo strato di ogni gruppo di casi'), !!e.sample && e.sample.strata.some((s) => s.size > 0)),
      cond('techniques', mt('Almeno una tecnica oltre l’esame dei documenti'), !!e.sample && e.sample.techniques.some((x) => x !== 'document_review')),
    ];
  }
  if (step === 'fieldwork') {
    const missing = e.criteria.filter((c) => {
      const o = e.outcomes[c.key];
      return !o || (o.outcome !== 'not_assessable' && o.evidenceDocumentIds.length === 0);
    });
    return [cond('criteria_assessed', mt('Ogni criterio ha un esito con le prove'), missing.length === 0, missing.length ? mtp('{count} criterio senza esito o senza prova|{count} criteri senza esito o senza prova', missing.length) : null)];
  }
  if (step === 'reporting') {
    const fs = findingsOf(e);
    const unmet = e.criteria.filter((c) => e.outcomes[c.key]?.outcome === 'not_met' && !fs.some((f) => f.criterionKey === c.key));
    return [
      cond('findings_complete', mt('Ogni rilievo ha fatto, prova, criterio dichiarato, grado e criterio di chiusura proposto'), fs.every((f) => isText(f.fact, 20) && f.evidenceDocumentIds.length > 0 && !!GRADE_LABEL[f.grade] && isText(f.proposedClosureCriterion, 10))),
      cond('unmet_have_findings', mt('Ogni criterio non soddisfatto ha un rilievo'), unmet.length === 0, unmet.length ? `Senza rilievo: ${unmet.map((c) => c.key).join(', ')}` : null),
      ...(e.kind === 'oversight_effectiveness' ? [cond('judgement', mt('Giudizio sull’effettività della sorveglianza'), !!e.effectivenessJudgement)] : []),
    ];
  }
  if (step === 'follow_up') {
    const waiting = findingsOf(e).filter((f) => f.state === 'issued' && !f.decision);
    return [cond('findings_decided', mt('Ogni rilievo ha una decisione espressa: azione, accettazione del rischio o non pertinenza'), waiting.length === 0, waiting.length ? mtp('{count} rilievo aspetta una decisione|{count} rilievi aspettano una decisione', waiting.length) : null)];
  }
  return [];
}
function engagementWorkflow(e: Engagement) {
  if (e.status === 'cancelled') {
    return { id: `wf-au-${e.id}`, type: 'audit_engagement', name: mt('Verifica indipendente'), status: 'cancelled', currentStep: null, totalSteps: STEPS.length, steps: STEPS.map(([key, label], i) => ({ n: i + 1, key, label, state: 'todo' })) };
  }
  const at = e.status === 'suspended' ? e.suspension?.from ?? 'independence' : e.status;
  const idx = e.status === 'closed' ? STEPS.length : Math.max(1, STEPS.findIndex(([k]) => k === at));
  return {
    id: `wf-au-${e.id}`, type: 'audit_engagement', name: mt('Verifica indipendente'), status: e.status === 'closed' ? 'completed' : e.status === 'suspended' ? 'suspended' : 'active', currentStep: e.status === 'closed' ? null : idx + 1, totalSteps: STEPS.length,
    steps: STEPS.map(([key, label], i) => ({ n: i + 1, key, label, state: i < idx ? 'done' : i === idx ? 'current' : 'todo' })),
  };
}
function planWorkflow(p: Plan) {
  const idx = p.status === 'draft' ? 1 : p.status === 'proposed' ? 2 : 3;
  return {
    id: `wf-ap-${p.id}`, type: 'audit_plan', name: mt('Piano annuale delle verifiche'), status: idx === 3 ? 'completed' : 'active', currentStep: idx === 3 ? null : idx + 1, totalSteps: 3,
    steps: PLAN_STEPS.map(([key, label], i) => ({ n: i + 1, key, label, state: i < idx ? 'done' : i === idx ? 'current' : 'todo' })),
  };
}
/** Le condizioni dei passi si ricalcolano dopo ogni scrittura (il server resta l'autorità). */
let syncingRisk = false;
export function refreshAuditTasks() {
  if (!syncingRisk) {
    syncingRisk = true;
    try {
      syncRiskAcceptanceTasks();
    } finally {
      syncingRisk = false;
    }
  }
  for (const t of db.tasks.values()) {
    const d = t.detail;
    if (d.module !== MODULE || d.status !== 'open') continue;
    if (d.category === 'audit_plan' || d.category === 'audit_plan_approval') {
      const p = auDb.plans.get(d.auditPlanId);
      if (!p) continue;
      d.conditions = planConditions(p, d.category);
      const wf = planWorkflow(p);
      Object.assign(d, { workflow: wf, workflowId: wf.id, workflowType: wf.type, currentStep: wf.currentStep, totalSteps: 3, stepLabel: PLAN_STEPS[(wf.currentStep ?? 3) - 1][1] });
    } else if (d.category.startsWith('audit_step_')) {
      const e = engagementOfTask(t);
      if (!e) continue;
      d.conditions = stepConditions(e, d.category.slice('audit_step_'.length));
      const wf = engagementWorkflow(e);
      Object.assign(d, { workflow: wf, workflowId: wf.id, workflowType: wf.type, currentStep: wf.currentStep, totalSteps: STEPS.length, stepLabel: wf.currentStep ? STEPS[wf.currentStep - 1][1] : null });
    }
    d.unmetConditions = (d.conditions ?? []).filter((c: Json) => !c.satisfied).length;
  }
}

const STEP_TASK: Record<string, { title: string; due: (e: Engagement) => string }> = {
  independence: { title: mt('Confermare l’indipendenza e il titolo di accesso ai dati'), due: () => addBusinessDays(today(), 5) },
  criteria: { title: mt('Dichiarare e comunicare i criteri; definire il campione'), due: () => addBusinessDays(today(), 10) },
  fieldwork: { title: mt('Raccogliere le prove ed esaminare il campione'), due: (e) => e.windowTo },
  reporting: { title: mt('Scrivere i rilievi ed emettere il rapporto'), due: () => addBusinessDays(today(), 10) },
  follow_up: { title: mt('Seguire le decisioni sui rilievi'), due: () => addBusinessDays(today(), 20) },
};
function startStep(e: Engagement, step: string, opts: { id?: string; createdAt?: string; dueDate?: string } = {}) {
  e.status = step;
  if (step === 'closed') {
    e.stepTaskId = null;
    e.closedAt = nowIso();
    refreshAuditTasks();
    return;
  }
  const def = STEP_TASK[step];
  e.stepTaskId = makeTask({
    id: opts.id, tenantId: e.tenantId, category: `audit_step_${step}`, title: def.title, summaryTitle: `${def.title}: ${sysName(e.systemId)}`, assigneeId: e.leadAuditorId,
    dueDate: opts.dueDate ?? def.due(e), systemId: e.systemId, engagementId: e.id, createdAt: opts.createdAt, allowedActions: step === 'reporting' ? [] : ['complete'],
    note: `${e.code} · ${KIND_LABEL[e.kind]}`,
  });
}

/* ---------- Visibilità e permessi (§5) ---------- */

const engagementsOf = (tid: string) => [...auDb.engagements.values()].filter((e) => e.tenantId === tid);
/** T-183: stato dell'indipendenza di una persona nella verifica (solo `independent` e `admitted` contano). */
function stateOf(e: Engagement, uid: string): 'missing' | 'independent' | 'not_independent' | 'to_assess' | 'admitted' | 'excluded' {
  const d = e.declarations.find((x) => x.userId === uid);
  // audit-0.4.0: si può escludere chi non ha ancora dichiarato, se il registro mostra un conflitto
  if (!d) return e.undeclaredExclusions?.[uid] ? 'excluded' : 'missing';
  if (d.assessment?.decision === 'excluded') return 'excluded';
  // il registro si rilegge finché non c'è il rapporto: un coinvolgimento entrato in vigore dopo la dichiarazione conta
  if (!e.reportIssuedAt && e.status !== 'cancelled' && d.outcome !== 'not_independent' && involvementsOf(e.tenantId, uid, e.systemId).length > 0) return 'not_independent';
  if (d.assessment) return d.assessment.decision;
  return d.outcome as 'independent' | 'not_independent' | 'to_assess';
}
const everMember = (e: Engagement, uid: string) => e.leadAuditorId === uid || e.teamIds.includes(uid) || (e.excludedIds ?? []).includes(uid);
/** Chi valuta i legami dichiarati: il CAIO senza conflitti con la verifica, altrimenti il vertice; mai chi dichiara o è verificato. */
function assessorsOf(e: Engagement, declarantId?: string): User[] {
  const owner = sysOwner(e.systemId);
  const okU = (x: User) => x.id !== declarantId && x.id !== owner && !everMember(e, x.id);
  const caio = tenantUsers(e.tenantId).filter((x) => x.role === 'caio' && okU(x));
  return caio.length ? caio : tenantUsers(e.tenantId).filter((x) => x.role === 'board' && okU(x));
}
const pendingAssessmentFor = (e: Engagement, uid: string) =>
  e.status === 'independence' && e.declarations.some((d) => stateOf(e, d.userId) === 'to_assess' && assessorsOf(e, d.userId).some((x) => x.id === uid));
const canReadOtherLinks = (u: User, e: Engagement, declarantId: string) => u.id === declarantId || isTeam(e, u.id) || assessorsOf(e, declarantId).some((x) => x.id === u.id);
/** T-185 (SoD-AUD-4): accetta il rischio solo chi non ne risponde e non ha deciso; CAIO ammessi, altrimenti il vertice. */
function riskAcceptorsOf(f: Finding): User[] {
  const e = auDb.engagements.get(f.engagementId)!;
  const a = incDb.actions.get(f.id);
  const excluded = new Set<string | null | undefined>([sysOwner(e.systemId), a?.ownerId, e.leadAuditorId, f.createdBy, f.pertinence?.proposedBy]);
  const okU = (x: User) => !excluded.has(x.id) && !everMember(e, x.id);
  const caio = tenantUsers(e.tenantId).filter((x) => x.role === 'caio' && okU(x));
  return caio.length ? caio : tenantUsers(e.tenantId).filter((x) => x.role === 'board' && okU(x));
}
const findingAwaiting = (f: Finding) => f.state === 'issued' && incDb.actions.get(f.id)?.status === 'awaiting_decision' && f.pertinence?.status !== 'pending';
/** Limiti del perimetro che il rapporto dichiara da sé: criteri di legge registrati «non valutabili» (T-184). */
const scopeLimitationsOf = (e: Engagement) =>
  e.criteria.filter((c) => c.legal && e.outcomes[c.key]?.outcome === 'not_assessable').map((c) => ({ key: c.key, description: c.description, note: e.outcomes[c.key]?.note || null }));
const findingsOf = (e: Engagement) => [...auDb.findings.values()].filter((f) => f.engagementId === e.id && f.state !== 'withdrawn').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
const isTeam = (e: Engagement, uid: string) => e.leadAuditorId === uid || e.teamIds.includes(uid);
const itDay = (iso: string) => new Date(iso).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });
const invitationKey = (e: Engagement, uid: string) => `audit_team_invitation:${e.id}:${uid}`;
function closeInvitationTask(e: Engagement, uid: string, outcome: string) {
  for (const t of [...db.tasks.values()]) if (t.detail.status === 'open' && (t.detail as unknown as Record<string, unknown>).resolves === invitationKey(e, uid)) closeTask(t.detail.id, outcome);
}
/** T-198: messa in squadra ma non ha ancora accettato né dichiarato l'indipendenza (che vale come accettazione). */
const isPendingMember = (e: Engagement, uid: string) => e.teamIds.includes(uid) && e.teamMeta?.[uid]?.acceptance === 'pending' && !e.declarations.some((d) => d.userId === uid);
/** T-198: l'invito si rifiuta fino alla partenza del lavoro sul campo. */
const canDeclineInv = (e: Engagement, uid: string) => isPendingMember(e, uid) && (['independence', 'criteria'].includes(e.status) || (e.status === 'suspended' && ['independence', 'criteria'].includes(e.suspension?.from ?? '')));
/** T-198: livello di lettura — vista intera o minima (invitato, chi ha solo un'attività, il vertice chiamato a decidere). */
function engagementAccess(u: User, e: Engagement): 'full' | 'minimal' {
  if (FULL_READERS.includes(u.role) || e.leadAuditorId === u.id) return 'full';
  if (isTeam(e, u.id)) return isPendingMember(e, u.id) ? 'minimal' : 'full';
  if (u.role === 'system_owner' && sysOwner(e.systemId) === u.id) return 'full';
  return 'minimal';
}
function canSeeEngagement(u: User, e: Engagement) {
  if (e.tenantId !== u.tenantId) return false;
  if (FULL_READERS.includes(u.role) || isTeam(e, u.id)) return true;
  // T-183: il vertice che deve valutare un legame dichiarato vede la verifica;
  // audit-0.5.0 (V.18 punto 8): anche quella sospesa di cui può decidere l'annullamento e quella annullata da lui
  if (u.role === 'board') return pendingAssessmentFor(e, u.id) || (e.status === 'suspended' && cancellersOf(e).some((x) => x.id === u.id)) || e.cancellation?.by === u.id;
  // T-198: chi deve rispondere a una richiesta di prove la vede (vista minima)
  if (e.requests.some((r) => r.status === 'open' && r.assigneeId === u.id)) return true;
  return u.role === 'system_owner' && sysOwner(e.systemId) === u.id;
}
function canSeeFinding(u: User, f: Finding) {
  const e = auDb.engagements.get(f.engagementId);
  if (!e || f.tenantId !== u.tenantId || f.state === 'withdrawn') return false;
  if (f.state === 'draft') return isTeam(e, u.id);
  if (FULL_READERS.includes(u.role) || isTeam(e, u.id)) return true;
  // T-185: il vertice vede i rilievi su cui può accettare il rischio e quelli su cui l'ha accettato
  if (u.role === 'board') return f.decision?.by === u.id || (findingAwaiting(f) && riskAcceptorsOf(f).some((x) => x.id === u.id));
  const a = incDb.actions.get(f.id);
  return sysOwner(e.systemId) === u.id || a?.ownerId === u.id;
}
/** Conta per la copertura: non annullata e ogni verificatore indipendente o ammesso dopo la valutazione (T-183). */
const countable = (e: Engagement) => e.status !== 'cancelled' && e.declarations.length > 0 && [e.leadAuditorId, ...e.teamIds].every((uid) => ['independent', 'admitted'].includes(stateOf(e, uid)));

/* ---------- Rilievi: stato e prossimo passo ---------- */

function findingStatus(f: Finding): { key: string; label: string } {
  if (f.state === 'draft') return { key: 'draft', label: mt('In bozza nel rapporto') };
  const a = incDb.actions.get(f.id);
  if (f.pertinence?.status === 'pending') return { key: 'pertinence_review', label: mt('Non pertinenza da valutare') };
  if (!a || a.status === 'awaiting_decision') return { key: 'awaiting_decision', label: mt('Aspetta una decisione') };
  if (a.status === 'not_pertinent') return { key: 'not_pertinent', label: mt('Non pertinente') };
  if (a.status === 'risk_accepted') return { key: 'risk_accepted', label: mt('Rischio accettato') };
  if (a.status === 'closed') return { key: 'closed', label: mt('Chiuso con verifica') };
  if (a.status === 'declared_done') return { key: 'to_verify', label: mt('Da verificare') };
  return { key: 'in_progress', label: mt('Azione in corso') };
}
const overdueDecision = (f: Finding) => f.state === 'issued' && !f.decision && !!f.decisionDueDate && f.decisionDueDate < today();
const maxDueOf = (f: Finding) => addDays(f.decision?.at ?? today(), GRADE_TERM[f.grade] ?? 365);

function findingPermissions(u: User, f: Finding, e: Engagement) {
  const a = incDb.actions.get(f.id);
  const awaiting = f.state === 'issued' && a?.status === 'awaiting_decision' && f.pertinence?.status !== 'pending';
  const titled = u.id === a?.ownerId || u.id === sysOwner(e.systemId) || ['caio', 'compliance', 'security'].includes(u.role);
  // SoD-AUD-3: chi verifica (auditor o membro della squadra) non decide sui propri rilievi
  const decides = awaiting && titled && u.role !== 'auditor' && !isTeam(e, u.id);
  const acceptors = awaiting ? riskAcceptorsOf(f) : [];
  return {
    canDecideAction: decides,
    canProposeNotPertinent: decides,
    canAcceptRisk: awaiting && !f.isLegalBreach && acceptors.some((x) => x.id === u.id),
    riskAcceptanceNote: !awaiting
      ? null
      : f.isLegalBreach
        ? mt('Si può accettare un rischio, non un inadempimento: questo rilievo riguarda un obbligo di legge.')
        : acceptors.length === 0
          ? mt('Nessuno può accettare il rischio su questo rilievo: chi governa il programma è responsabile dell’impiego o ha deciso, e non c’è un organo di vertice. Restano la correzione e la non pertinenza.')
          : acceptors.some((x) => x.id === u.id)
            ? null
            : u.role === 'caio'
              ? mt('Non puoi accettare il rischio su un impiego di cui sei responsabile o su cui hai deciso: lo può fare {acceptors}{role}. Tu puoi decidere la correzione o proporre la non pertinenza.', { acceptors: acceptors.map((x) => x.name).join(', '), role: acceptors[0].role === 'board' ? mt(' (organo di vertice)') : '' })
              : mt('Accettare il rischio spetta a {acceptors}{role}.', { acceptors: acceptors.map((x) => x.name).join(', '), role: acceptors[0].role === 'board' ? mt(' (organo di vertice)') : ' (CAIO)' }),
    canReviewPertinence: f.pertinence?.status === 'pending' && u.role === 'auditor' && u.id !== f.pertinence.proposedBy && u.id === f.pertinence.reviewerId,
  };
}

function findingNextStep(u: User, f: Finding, e: Engagement): Json {
  const a = incDb.actions.get(f.id);
  const perms = findingPermissions(u, f, e);
  const act = (kind: string, label: string, extraFields: Json = {}) => ({ kind, label, planId: null, engagementId: e.id, findingId: f.id, taskId: null, actionId: a?.id ?? null, ...extraFields });
  const st = findingStatus(f);
  const grade = GRADE_LABEL[f.grade];
  if (st.key === 'draft') return { heading: mt('Rilievo in bozza'), sentence: mt('Entra nel registro e arriva al responsabile quando emetti il rapporto.'), primaryAction: null, dueDate: null };
  if (perms.canDecideAction) {
    // 0.9.9 (voci 26–27): il prossimo passo dipende da chi guarda; ne risponde il responsabile (dell'azione o dell'impiego)
    const owner = a?.ownerId ?? sysOwner(e.systemId);
    const answers = u.id === a?.ownerId || u.id === sysOwner(e.systemId);
    if (!answers) {
      return {
        heading: overdueDecision(f) ? mt('Decidi il rilievo se serve: {owner} è oltre il termine', { owner: name(owner) ?? mt('chi ne risponde') }) : mt('Segui il rilievo: lo decide {owner}', { owner: name(owner) ?? mt('chi ne risponde') }),
        sentence: mt('{grade}: {title}. Lo decide {owner} entro il {decisionDueDate}; per il tuo ruolo puoi deciderlo anche tu, se serve.', { grade, title: lower(f.title), owner: name(owner) ?? mt('chi ne risponde'), decisionDueDate: fmtDay(f.decisionDueDate) }),
        primaryAction: act('decide_finding', 'Decidi'), dueDate: f.decisionDueDate,
      };
    }
    return {
      heading: overdueDecision(f) ? mt('Decidi il rilievo: il termine è passato') : mt('Decidi il rilievo'),
      sentence: mt('{grade}: {title}. Decidi entro il {decisionDueDate}: lo correggi, oppure spieghi perché non è pertinente.', { grade, title: lower(f.title), decisionDueDate: fmtDay(f.decisionDueDate) }),
      primaryAction: act('decide_finding', 'Decidi'), dueDate: f.decisionDueDate,
    };
  }
  if (perms.canAcceptRisk && st.key === 'awaiting_decision') {
    return {
      heading: overdueDecision(f) ? mt('Decidi o accetta il rischio: il rilievo è oltre il termine') : mt('Decidi o accetta il rischio sul rilievo'),
      sentence: mt('{grade}: {title}. Lo deve decidere {ownerId}; puoi accettare il rischio motivando (al massimo 12 mesi).', { grade, title: lower(f.title), ownerId: name(a?.ownerId) ?? mt('chi è responsabile') }),
      primaryAction: act('decide_finding', 'Decidi'), dueDate: f.decisionDueDate,
    };
  }
  if (perms.canReviewPertinence) {
    return { heading: mt('Tocca a te: valutare la non pertinenza'), sentence: mt('{proposedBy} sostiene che il rilievo non è pertinente rispetto al criterio dichiarato. Accetta o respingi, motivando.', { proposedBy: name(f.pertinence!.proposedBy) }), primaryAction: act('review_pertinence', 'Valuta'), dueDate: null };
  }
  if (st.key === 'to_verify' && a && u.role === 'auditor' && u.id !== a.ownerId && (a.verifierId === u.id || !a.verifierId)) {
    return { heading: mt('Tocca a te: verificare la chiusura'), sentence: mt('{ownerId} ha dichiarato eseguita l’azione: controlla che l’effetto ci sia, rispetto al criterio fissato.', { ownerId: name(a.ownerId) }), primaryAction: act('open_action', 'Verifica'), dueDate: null };
  }
  if (st.key === 'in_progress' && a?.ownerId === u.id) {
    return { heading: mt('Tocca a te: {title}', { title: lower(a.title) }), sentence: mt('{again}Entro il {dueDate}. Quando hai finito allega la prova: poi {verifierId} verificherà la chiusura.', { again: f.recurrent && a.verifiedAt ? mt('Il problema si è ripresentato: serve una prova nuova di quanto fai ora. ') : '', dueDate: fmtDay(a.dueDate), verifierId: name(a.verifierId) ?? mt('un auditor') }), primaryAction: act('open_action', mt('Apri l’azione')), dueDate: a.dueDate };
  }
  if (st.key === 'awaiting_decision') {
    return { heading: overdueDecision(f) ? mt('Senza decisione oltre il termine') : mt('In attesa della decisione di {ownerId}', { ownerId: name(a?.ownerId) ?? mt('chi ne è responsabile') }), sentence: overdueDecision(f) ? mt('Il termine era il {date}. Il CAIO ne è informato. Non devi fare nulla tu.', { date: fmtDay(f.decisionDueDate) }) : mt('Il termine è il {date}. Non devi fare nulla tu.', { date: fmtDay(f.decisionDueDate) }), primaryAction: null, dueDate: null };
  }
  if (st.key === 'pertinence_review') return { heading: mt('In attesa della valutazione di {reviewerId}', { reviewerId: name(f.pertinence?.reviewerId) ?? mt('un auditor') }), sentence: mt('È stata proposta la non pertinenza: decide l’auditor che ha aperto il rilievo.'), primaryAction: null, dueDate: null };
  if (st.key === 'to_verify') return { heading: mt('In attesa della verifica di {verifierId}', { verifierId: name(a?.verifierId) ?? mt('un auditor') }), sentence: mt('L’azione è dichiarata eseguita: la chiusura la verifica un auditor, non chi l’ha eseguita.'), primaryAction: null, dueDate: null };
  if (st.key === 'in_progress') return { heading: mt('Azione in corso: la esegue {ownerId}', { ownerId: name(a?.ownerId) }), sentence: mt('Entro il {dueDate}. Poi un auditor verificherà la chiusura.', { dueDate: fmtDay(a?.dueDate) }), primaryAction: null, dueDate: null };
  if (st.key === 'closed') return { heading: mt('Chiuso con verifica'), sentence: mt('{verifiedBy} ha verificato la chiusura il {verifiedAt}.', { verifiedBy: name(a?.verifiedBy) ?? mt('Un auditor'), verifiedAt: fmtDay(a?.verifiedAt) }), primaryAction: null, dueDate: null };
  if (st.key === 'risk_accepted') return { heading: mt('Rischio accettato'), sentence: mt('{decision} ha accettato il rischio fino al {until}: poi il rilievo torna da decidere.', { decision: name(f.decision?.by), until: fmtDay(f.decision?.until) }), primaryAction: null, dueDate: null };
  return { heading: mt('Non pertinente'), sentence: mt('L’auditor ha accettato la non pertinenza il {at}.', { at: fmtDay(f.decision?.at) }), primaryAction: null, dueDate: null };
}

/* ---------- Prossimo passo della verifica (§7.6) ---------- */

function engagementNextStep(u: User, e: Engagement): Json {
  const sys = sysName(e.systemId);
  const act = (kind: string, label: string, extraFields: Json = {}) => ({ kind, label, planId: e.planId, engagementId: e.id, findingId: null, taskId: e.stepTaskId, actionId: null, ...extraFields });
  const stepTask = e.stepTaskId ? db.tasks.get(e.stepTaskId) : undefined;
  const due = stepTask?.detail.status === 'open' ? stepTask.detail.dueDate : null;
  const lead = u.id === e.leadAuditorId;
  if (e.status === 'cancelled') return { heading: mt('Verifica annullata'), sentence: mt('Non conta per la copertura. Se l’impiego va verificato, si avvia un’altra verifica con un verificatore indipendente.'), primaryAction: null, dueDate: null };
  // audit-0.5.0 (T-193): sospesa, manca chi conduce; il pulsante solo per chi può annullare
  if (e.status === 'suspended') {
    const can = cancellersOf(e).some((x) => x.id === u.id);
    const t = [...db.tasks.values()].find((x) => x.detail.status === 'open' && x.detail.resolves === `audit_suspended:${e.id}`);
    return {
      heading: mt('Sospesa: manca chi conduce'),
      sentence: mt('Riprende da sola dal passo in cui si è fermata quando torna chi conduceva o c’è un altro auditor indipendente. Nel frattempo nessuna scadenza corre.{can}', { can: can ? mt(' Se la verifica non serve più, puoi annullarla con una motivazione.') : mt(' Non devi fare nulla tu.') }),
      primaryAction: can ? act('cancel_engagement', mt('Annulla la verifica'), { taskId: t?.detail.id ?? null }) : null, dueDate: null,
    };
  }
  // T-198: invito in sospeso — prima di tutto rispondere
  if (isPendingMember(e, u.id)) {
    const m = e.teamMeta?.[u.id];
    return {
      heading: mt('{name} ti ha invitato nella squadra della verifica', { name: name(m?.addedBy ?? null) ?? mt('Chi conduce') }),
      sentence: mt('Verifica su {sys}. Accetta, oppure rifiuta entro il {windowFrom}. Finché sei in squadra non ricevi incarichi su questo impiego.', { sys, windowFrom: fmtDay(e.windowFrom) }),
      primaryAction: act('accept_invitation', mt('Accetta l’invito')), dueDate: e.windowFrom,
    };
  }
  // T-183: legami dichiarati da valutare (CAIO senza conflitti o, in mancanza, il vertice)
  const toAssess = e.status === 'independence' ? e.declarations.find((d) => stateOf(e, d.userId) === 'to_assess' && assessorsOf(e, d.userId).some((x) => x.id === u.id)) : undefined;
  if (toAssess) {
    const t = [...db.tasks.values()].find((x) => x.detail.status === 'open' && x.detail.category === 'audit_independence_assessment' && x.detail.auditEngagementId === e.id && x.detail.assessFor === toAssess.userId);
    return {
      heading: mt('Valuta i legami dichiarati da {userId}', { userId: name(toAssess.userId) }),
      sentence: mt('Per la verifica su {sys} ha dichiarato altri legami con l’impiego. Ammetti con motivazione e salvaguardie, oppure escludi: finché non decidi la verifica non prosegue.', { sys }),
      primaryAction: act('assess_independence', mt('Valuta i legami'), { taskId: t?.detail.id ?? null, userId: toAssess.userId }), dueDate: t?.detail.dueDate ?? null,
    };
  }
  // audit-0.4.0: un conflitto del registro diventato effettivo: chi valuta esclude la persona (anche se non ha dichiarato)
  const conflictTask = e.status === 'independence'
    ? [...db.tasks.values()].find((x) => x.detail.status === 'open' && x.detail.assigneeId === u.id && String(x.detail.resolves ?? '').startsWith(`audit_independence_conflict:${e.id}:`))
    : undefined;
  if (conflictTask) {
    const uid = String(conflictTask.detail.resolves).split(':')[2];
    return {
      heading: mt('Escludi {name} dalla verifica', { name: name(uid) }),
      sentence: mt('Risulta coinvolto con {sys}: {systemId}. Un conflitto del registro non si supera: finché resta in squadra la verifica non prosegue.', { sys, systemId: conflictText(involvementsOf(e.tenantId, uid, e.systemId)) }),
      primaryAction: act('exclude_member', mt('Escludi dalla squadra'), { taskId: conflictTask.detail.id, userId: uid }), dueDate: conflictTask.detail.dueDate,
    };
  }
  // la propria dichiarazione viene prima di tutto (anche per chi è in squadra)
  if (e.status === 'independence' && isTeam(e, u.id) && !e.declarations.some((d) => d.userId === u.id)) {
    const c = involvementsOf(e.tenantId, u.id, e.systemId);
    return {
      heading: c.length ? mt('Non puoi verificare questo sistema') : mt('Conferma la tua indipendenza'),
      sentence: c.length ? `Risulti coinvolto: ${conflictText(c)}.` : mt('Abbiamo cercato i tuoi coinvolgimenti con {sys} negli ultimi {v} mesi: nessuno trovato. Rispondi a una domanda e indica il titolo di accesso ai dati.', { sys, v: LOOKBACK_MONTHS }),
      primaryAction: c.length ? null : act('open_step', mt('Conferma l’indipendenza')), dueDate: c.length ? null : due,
    };
  }
  const myRequest = e.requests.find((r) => r.status === 'open' && r.assigneeId === u.id);
  if (myRequest) return { heading: mt('{leadAuditorId} ti chiede delle prove', { leadAuditorId: name(e.leadAuditorId) }), sentence: mt('«{title}» per la verifica su {sys}, entro il {dueDate}.', { title: myRequest.title, sys, dueDate: fmtDay(myRequest.dueDate) }), primaryAction: act('open_step', mt('Carica i documenti')), dueDate: myRequest.dueDate };
  const myFinding = findingsOf(e).find((f) => findingPermissions(u, f, e).canDecideAction && (incDb.actions.get(f.id)?.ownerId === u.id || sysOwner(e.systemId) === u.id));
  if (myFinding) return findingNextStep(u, myFinding, e);
  if (lead && stepTask?.detail.status === 'open') {
    const conds = stepConditions(e, e.status);
    const allOk = conds.every((c) => c.satisfied);
    if (e.status === 'independence') {
      if (allOk) return { heading: mt('Chiudi il passo: indipendenza confermata'), sentence: mt('Le dichiarazioni sono complete e senza conflitti: passa ai criteri.'), primaryAction: act('open_step', mt('Chiudi il passo')), dueDate: due };
      const blocked = conds.find((c) => !c.satisfied);
      const unassessable = e.declarations.find((d) => stateOf(e, d.userId) === 'to_assess' && assessorsOf(e, d.userId).length === 0);
      if (unassessable) {
        return { heading: mt('Escludi la persona: legami dichiarati che nessuno può valutare'), sentence: mt('{userId} ha dichiarato altri legami e non c’è un CAIO senza conflitti né un organo di vertice che possa valutarli: escludi la persona dalla squadra per proseguire.', { userId: name(unassessable.userId) }), primaryAction: act('exclude_member', mt('Escludi dalla squadra'), { userId: unassessable.userId }), dueDate: due };
      }
      // anche chi non ha ancora dichiarato: se risulta in conflitto si esclude subito
      const conflicted = e.teamIds.find((uid) => stateOf(e, uid) === 'not_independent' || (involvementsOf(e.tenantId, uid, e.systemId).length > 0 && stateOf(e, uid) !== 'excluded'));
      if (conflicted) {
        return { heading: mt('Escludi dalla squadra chi non è indipendente'), sentence: mt('{conflicted} risulta coinvolto con {sys}: escludilo dalla squadra per proseguire.', { conflicted: name(conflicted), sys }), primaryAction: act('exclude_member', mt('Escludi dalla squadra'), { userId: conflicted }), dueDate: due };
      }
      const leadC = involvementsOf(e.tenantId, e.leadAuditorId, e.systemId);
      if (leadC.length) {
        return { heading: mt('Escluditi dalla verifica: risulti coinvolto con l’impiego'), sentence: mt('{leadC}. Escluditi: la verifica passa a un altro auditor indipendente (se non c’è, resta sospesa finché non arriva).', { leadC: conflictText(leadC) }), primaryAction: act('exclude_member', mt('Escluditi dalla verifica'), { userId: e.leadAuditorId }), dueDate: due };
      }
      return { heading: blocked ? mt('Indipendenza da completare') : mt('In attesa delle dichiarazioni della squadra'), sentence: `${(blocked ?? conds[0]).detail ?? mt('Manca qualche dichiarazione')}.`, primaryAction: null, dueDate: due };
    }
    if (e.status === 'criteria') {
      const mandatory = e.criteria.filter((c) => c.mandatory).length;
      if (!e.criteriaCommunicatedAt) return { heading: mt('Comunica i criteri'), sentence: `${mt('Verifica di {kind} su {system}', { kind: KIND_LABEL[e.kind], system: sys })}: ${plural(e.criteria.length, mt('criterio proposto'), mt('criteri proposti'))}${mandatory ? mt(', {count} obbligatori', { count: mandatory }) : ''}.`, primaryAction: act('open_step', mt('Rivedi e comunica')), dueDate: due };
      if (!allOk) return { heading: mt('Definisci il campione'), sentence: mt('Indica quanti casi esamini per gruppo e almeno una tecnica oltre l’esame dei documenti.'), primaryAction: act('open_step', mt('Definisci il campione')), dueDate: due };
      return { heading: mt('Chiudi il passo: criteri e campione pronti'), sentence: mt('Criteri comunicati il {criteriaCommunicatedAt}: puoi iniziare il lavoro sul campo.', { criteriaCommunicatedAt: fmtDay(e.criteriaCommunicatedAt) }), primaryAction: act('open_step', mt('Chiudi il passo')), dueDate: due };
    }
    if (e.status === 'fieldwork') {
      const done = e.criteria.filter((c) => e.outcomes[c.key]).length;
      return allOk
        ? { heading: mt('Chiudi il passo: lavoro sul campo completo'), sentence: mt('Ogni criterio ha un esito con le prove: passa al rapporto.'), primaryAction: act('open_step', mt('Chiudi il passo')), dueDate: due }
        : { heading: mt('Raccogli le prove ed esamina il campione'), sentence: mt('{done} criteri su {criteria} hanno un esito. Finestra fino al {windowTo}.', { done, criteria: e.criteria.length, windowTo: fmtDay(e.windowTo) }), primaryAction: act('open_step', mt('Registra gli esiti')), dueDate: due };
    }
    if (e.status === 'reporting') {
      const notMet = e.criteria.filter((c) => e.outcomes[c.key]?.outcome === 'not_met').length;
      return { heading: mt('Scrivi i rilievi ed emetti il rapporto'), sentence: notMet ? mtp('{count} criterio non soddisfatto: ognuno ha bisogno di un rilievo. Poi il giudizio e il rapporto.|{count} criteri non soddisfatti: ognuno ha bisogno di un rilievo. Poi il giudizio e il rapporto.', notMet) : mt('Nessun criterio non soddisfatto: scrivi le conclusioni ed emetti il rapporto.'), primaryAction: act('open_step', mt('Emetti il rapporto')), dueDate: due };
    }
    if (e.status === 'follow_up') {
      const waiting = findingsOf(e).filter((f) => f.state === 'issued' && !f.decision);
      if (allOk) return { heading: mt('Chiudi la verifica: ogni rilievo ha una decisione'), sentence: mt('Chiudi la verifica: la chiusura dei singoli rilievi prosegue nel registro delle azioni.'), primaryAction: act('open_step', mt('Chiudi la verifica')), dueDate: due };
      const late = waiting.filter(overdueDecision).length;
      return { heading: mt('In attesa delle decisioni sui rilievi'), sentence: `${mtp('{count} rilievo aspetta la decisione di {name}|{count} rilievi aspettano la decisione di {name}', waiting.length, { name: name(sysOwner(e.systemId)) ?? mt('chi è responsabile') })}${late ? mtp(', uno oltre il termine: il CAIO ne è informato|, {count} oltre il termine: il CAIO ne è informato', late) : ''}.`, primaryAction: null, dueDate: null };
    }
  }
  const stepLabel = STEPS.find(([k]) => k === e.status)?.[1] ?? '';
  if (e.status === 'closed') return { heading: mt('Verifica chiusa'), sentence: `${mt('Rapporto emesso il {date}', { date: fmtDay(e.reportIssuedAt) })}${e.effectivenessJudgement ? mt(': sorveglianza {judgement}', { judgement: lower(JUDGEMENT_LABEL[e.effectivenessJudgement]) }) : ''}${mt('. La chiusura dei rilievi prosegue nel registro delle azioni.')}`, primaryAction: null, dueDate: null };
  if (e.status === 'follow_up') return { heading: mt('Rapporto emesso'), sentence: mt('Il {reportIssuedAt}. Si attendono le decisioni sui rilievi.', { reportIssuedAt: fmtDay(e.reportIssuedAt) }), primaryAction: null, dueDate: null };
  return { heading: mt('In corso: {stepLabel}', { stepLabel: lower(stepLabel) }), sentence: mt('La conduce {leadAuditorId}; finestra dal {windowFrom} al {windowTo}. Non devi fare nulla tu.', { leadAuditorId: name(e.leadAuditorId), windowFrom: fmtDay(e.windowFrom), windowTo: fmtDay(e.windowTo) }), primaryAction: null, dueDate: null };
}
const stepLabelOf = (status: string) => (status === 'closed' ? 'Chiusa' : status === 'cancelled' ? 'Annullata' : status === 'suspended' ? mt('Sospesa: manca chi conduce') : STEPS.find(([k]) => k === status)?.[1] ?? null);
function engagementSentence(e: Engagement) {
  const step = STEPS.find(([k]) => k === e.status)?.[1] ?? '';
  if (e.status === 'cancelled') return mt('{kind} · annullata: non conta per la copertura', { kind: cap(KIND_LABEL[e.kind]) });
  if (e.status === 'suspended') return mt('{kind} · sospesa: manca chi conduce; riprende quando c’è un auditor indipendente', { kind: cap(KIND_LABEL[e.kind]) });
  if (e.status === 'closed') return mt('{kind} · chiusa, rapporto del {reportIssuedAt}', { kind: cap(KIND_LABEL[e.kind]), reportIssuedAt: fmtDay(e.reportIssuedAt) });
  if (e.status === 'follow_up') {
    const waiting = findingsOf(e).filter((f) => f.state === 'issued' && !f.decision).length;
    return mt('{kind} · rapporto emesso il {reportIssuedAt}; {waiting}', { kind: cap(KIND_LABEL[e.kind]), reportIssuedAt: fmtDay(e.reportIssuedAt), waiting: waiting ? plural(waiting, mt('rilievo aspetta una decisione'), mt('rilievi aspettano una decisione')) : mt('decisioni complete') });
  }
  return mt('{kind} · {step} · lavoro sul campo dal {windowFrom} al {windowTo}', { kind: cap(KIND_LABEL[e.kind]), step: lower(step), windowFrom: fmtDay(e.windowFrom), windowTo: fmtDay(e.windowTo) });
}

/* ---------- Viste ---------- */

const docRef = (e: Engagement, id: string) => {
  const d = e.documents.find((x) => x.id === id);
  return { id, title: d?.title ?? 'documento' };
};

function findingRow(f: Finding, u: User) {
  const e = auDb.engagements.get(f.engagementId)!;
  const a = incDb.actions.get(f.id);
  const st = findingStatus(f);
  return {
    id: f.id, code: a?.code ?? null, title: f.title, grade: f.grade, gradeLabel: GRADE_LABEL[f.grade], criterionKey: f.criterionKey, systemId: e.systemId, systemName: sysName(e.systemId), systemShortName: shortOfName(sysName(e.systemId)),
    engagementId: e.id, engagementCode: e.code, status: st.key, statusLabel: st.label, decisionDueDate: f.decisionDueDate, overdue: overdueDecision(f), isLegalBreach: f.isLegalBreach, recurrent: !!f.recurrent,
    recurrenceCount: f.recurrenceCount ?? 0, recurrenceEscalatedAt: f.recurrenceEscalatedAt ?? null,
    ownerName: name(a?.ownerId ?? sysOwner(e.systemId)), canOpen: canSeeFinding(u, f),
  };
}

function findingView(f: Finding, u: User) {
  const e = auDb.engagements.get(f.engagementId)!;
  const a = incDb.actions.get(f.id);
  const crit = e.criteria.find((c) => c.key === f.criterionKey);
  const perms = findingPermissions(u, f, e);
  return {
    ...findingRow(f, u),
    fact: f.fact, gradeTermDays: GRADE_TERM[f.grade] ?? null, criterion: crit ? { key: crit.key, description: crit.description } : null,
    evidence: f.evidenceDocumentIds.map((id) => docRef(e, id)), proposedClosureCriterion: f.proposedClosureCriterion,
    engagement: { id: e.id, code: e.code, kindLabel: KIND_LABEL[e.kind], leadAuditorName: name(e.leadAuditorId), reportIssuedAt: e.reportIssuedAt },
    auditorName: name(f.createdBy), createdAt: f.createdAt, proposedOwnerId: sysOwner(e.systemId), proposedOwnerName: name(sysOwner(e.systemId)),
    decision: f.decision ? { kind: f.decision.kind, kindLabel: f.decision.kind === 'action' ? mt('Azione correttiva') : f.decision.kind === 'risk_acceptance' ? mt('Rischio accettato') : mt('Non pertinente'), byName: name(f.decision.by), at: f.decision.at, rationale: f.decision.rationale, until: f.decision.until } : null,
    pertinence: f.pertinence ? { status: f.pertinence.status, proposedByName: name(f.pertinence.proposedBy), proposedAt: f.pertinence.proposedAt, rationale: f.pertinence.rationale, reviewRationale: f.pertinence.reviewRationale, reviewerName: name(f.pertinence.reviewerId) } : null,
    action: a && f.state === 'issued' ? { id: a.id, code: a.code, status: a.status, ownerName: name(a.ownerId), dueDate: a.status === 'awaiting_decision' ? null : a.dueDate, verifierName: name(a.verifierId), verifiedAt: a.verifiedAt } : null,
    maxDueDate: f.state === 'issued' ? maxDueOf(f) : null,
    riskAcceptors: findingAwaiting(f) ? riskAcceptorsOf(f).map((x) => ({ id: x.id, name: x.name, role: x.role })) : [],
    candidates: perms.canDecideAction ? tenantUsers(u.tenantId).filter((x) => !['board', 'auditor'].includes(x.role) && !everMember(e, x.id)).map((x) => ({ id: x.id, name: x.name, role: x.role })) : [],
    history: (a?.history ?? []).map((h: Json) => ({ occurredAt: h.occurredAt, actorName: h.actorName, action: h.action, summary: h.summary, rationale: h.rationale })).reverse(),
    nextStep: findingNextStep(u, f, e),
    permissions: perms,
  };
}

function engagementPermissions(u: User, e: Engagement) {
  const lead = u.id === e.leadAuditorId;
  const team = isTeam(e, u.id);
  const open = e.status !== 'closed' && e.status !== 'cancelled';
  return {
    canDeclare: e.status === 'independence' && team && !e.declarations.some((d) => d.userId === u.id),
    canManageTeam: lead && ['independence', 'criteria'].includes(e.status),
    canEditCriteria: lead && e.status === 'criteria' && !e.criteriaCommunicatedAt,
    canCommunicate: lead && e.status === 'criteria' && !e.criteriaCommunicatedAt && e.criteria.length > 0,
    canEditSample: lead && e.status === 'criteria',
    canRecordOutcomes: team && e.status === 'fieldwork',
    canRequestEvidence: lead && ['criteria', 'fieldwork'].includes(e.status),
    canUploadDocument: open && ((team && ['criteria', 'fieldwork', 'reporting'].includes(e.status)) || e.requests.some((r) => r.status === 'open' && r.assigneeId === u.id)),
    canAddFindings: team && e.status === 'reporting',
    canIssueReport: lead && e.status === 'reporting',
    canCompleteStep: lead && !!e.stepTaskId && db.tasks.get(e.stepTaskId)?.detail.status === 'open' && e.status !== 'reporting',
    canAssessIndependence: pendingAssessmentFor(e, u.id),
    canExcludeMembers: lead && e.status === 'independence',
    // audit-0.5.0 (T-193): annulla solo per decisione motivata un CAIO non parte verificata (altrimenti il vertice), prima del rapporto
    canCancel: open && !e.reportIssuedAt && cancellersOf(e).some((x) => x.id === u.id),
    // audit-0.6.0 (T-198): risposta all'invito; rimozione motivata (le stesse persone che possono annullare, SoD-AUD-9)
    canAcceptInvitation: isPendingMember(e, u.id),
    canDeclineInvitation: canDeclineInv(e, u.id),
    canRemoveMembers: open && e.teamIds.length > 0 && cancellersOf(e).some((x) => x.id === u.id),
  };
}

/** T-198: vista minima — solo ciò che serve per l'attività (niente criteri, prove, rilievi, storia, dichiarazioni degli altri). */
function minimalEngagementView(e: Engagement, u: User) {
  const perms = engagementPermissions(u, e);
  const pending = isPendingMember(e, u.id);
  const m = e.teamMeta?.[u.id];
  const myRequests = e.requests.filter((r) => r.assigneeId === u.id).map((r) => ({ id: r.id, title: r.title, dueDate: r.dueDate, note: r.note, status: r.status, assigneeId: r.assigneeId, assigneeName: name(r.assigneeId) }));
  const assess = pendingAssessmentFor(e, u.id);
  return {
    access: 'minimal',
    accessNote: pending ? mt('Sei stato invitato nella squadra: finché non accetti vedi solo l’essenziale.') : mt('Vedi solo ciò che serve per la tua attività su questa verifica.'),
    id: e.id, code: e.code, kind: e.kind, kindLabel: KIND_LABEL[e.kind], systemId: e.systemId, systemName: sysName(e.systemId), systemShortName: shortOfName(sysName(e.systemId)), leadAuditorName: name(e.leadAuditorId),
    windowFrom: e.windowFrom, windowTo: e.windowTo, status: e.status, stepLabel: stepLabelOf(e.status),
    sentence: mt('{kind} su {systemId}, condotta da {leadAuditorId}: {status}.', { kind: KIND_LABEL[e.kind] ?? 'Verifica', systemId: sysName(e.systemId), leadAuditorId: name(e.leadAuditorId), status: (stepLabelOf(e.status) ?? e.status).toLowerCase() }),
    invitation: m && pending
      ? { acceptance: 'pending', addedById: m.addedBy, addedByName: name(m.addedBy), addedAt: m.addedAt, declineUntil: e.windowFrom, effect: mt('Finché sei in squadra non puoi ricevere ruoli operativi su questo impiego (responsabile, revisore, verificatore…).') }
      : null,
    myTasks: [...db.tasks.values()].filter((t) => t.detail.status === 'open' && t.detail.assigneeId === u.id && (t.detail as unknown as Record<string, unknown>).auditEngagementId === e.id).map((t) => ({ id: t.detail.id, category: t.detail.category, title: t.detail.title, dueDate: t.detail.dueDate })),
    ...(myRequests.length ? { requests: myRequests } : {}),
    suspension: e.status === 'suspended' && perms.canCancel && e.suspension ? { at: e.suspension.at, from: e.suspension.from, fromLabel: STEPS.find(([k]) => k === e.suspension!.from)?.[1] ?? null, reason: e.suspension.reason, need: e.suspension.need, cancellers: cancellersOf(e).map((x) => ({ id: x.id, name: x.name, role: x.role })) } : null,
    declarationsToAssess: assess
      ? e.declarations.filter((d) => stateOf(e, d.userId) === 'to_assess' && assessorsOf(e, d.userId).some((x) => x.id === u.id)).map((d) => ({ userId: d.userId, userName: name(d.userId), otherLinks: d.otherLinks, declaredAt: d.declaredAt }))
      : [],
    nextStep: engagementNextStep(u, e),
    permissions: perms,
  };
}

function oversightContext(e: Engagement): string | null {
  if (e.kind !== 'oversight_effectiveness') return null;
  const early = e.originRef ? incDb.actions.get(e.originRef) : undefined;
  const p = early ? ovDb.points.get(early.originId ?? '') : [...ovDb.points.values()].find((x) => x.systemId === e.systemId && (x.category === 'A' || x.category === 'D'));
  if (!p) return null;
  const m = ovDb.metrics.filter((x) => x.decisionPointId === p.id).sort((a, b) => b.period.localeCompare(a.period) || b.version - a.version)[0];
  if (!m) return mt('Punto decisionale «{name}»: nessun dato mensile caricato.', { name: p.name });
  const med = m.medianReviewSeconds?.ordinary;
  return `${mt('Punto decisionale «{name}» ({code}): {reviewed} su {total} decisioni esaminate, {deviations} esiti cambiati', { name: p.name, code: p.code, reviewed: m.reviewed, total: m.totalCritical, deviations: m.deviations })}${med != null ? mt(', tempo mediano {med} s contro un minimo previsto di {min}', { med, min: p.minReviewSeconds?.ordinary ?? '—' }) : ''}${mt('. Sono dati dichiarati dall’organizzazione: la verifica dice se sono veri.')}`;
}

/** I conflitti della squadra li leggono chi conduce, la squadra, chi governa e chi valuta; mai la persona verificata. */
const readsConflicts = (u: User, e: Engagement) => !verifiedPartiesOf(e.tenantId, e.systemId).has(u.id) && (isTeam(e, u.id) || [...FULL_READERS, 'board'].includes(u.role));
function engagementView(e: Engagement, u: User) {
  if (engagementAccess(u, e) === 'minimal') return minimalEngagementView(e, u);
  const perms = engagementPermissions(u, e);
  const plan = e.planId ? auDb.plans.get(e.planId) : null;
  const early = e.originRef ? incDb.actions.get(e.originRef) : undefined;
  const mineCheck = isTeam(e, u.id) ? involvementsOf(e.tenantId, u.id, e.systemId) : [];
  const fs = findingsOf(e).filter((f) => canSeeFinding(u, f));
  return {
    id: e.id, code: e.code, kind: e.kind, kindLabel: KIND_LABEL[e.kind], origin: e.origin, originLabel: ORIGIN_LABEL[e.origin],
    originRef: early ? { actionId: early.id, code: early.code, pointId: early.originId } : null,
    systemId: e.systemId, systemName: sysName(e.systemId), systemShortName: shortOfName(sysName(e.systemId)), systemOwnerName: name(sysOwner(e.systemId)), planId: e.planId, planYear: plan?.year ?? null,
    leadAuditorId: e.leadAuditorId, leadAuditorName: name(e.leadAuditorId),
    // audit-0.5.0: `conflicts` per chi ha titolo a leggerli (null per la persona verificata)
    access: 'full',
    team: e.teamIds.map((uid) => ({
      userId: uid, name: name(uid), role: userById(uid)?.role ?? null, declared: e.declarations.some((d) => d.userId === uid), conflicts: readsConflicts(u, e) ? involvementsOf(e.tenantId, uid, e.systemId) : null,
      acceptance: isPendingMember(e, uid) ? 'pending' : 'accepted', addedByName: name(e.teamMeta?.[uid]?.addedBy ?? null) ?? null, addedAt: e.teamMeta?.[uid]?.addedAt ?? null,
    })),
    suspension: e.suspension ? { at: e.suspension.at, from: e.suspension.from, fromLabel: STEPS.find(([k]) => k === e.suspension!.from)?.[1] ?? null, reason: e.suspension.reason, need: e.suspension.need, cancellers: cancellersOf(e).map((x) => ({ id: x.id, name: x.name, role: x.role })) } : null,
    cancellation: e.cancellation ? { byId: e.cancellation.by, byName: name(e.cancellation.by), byRole: e.cancellation.byRole, reason: e.cancellation.reason, at: e.cancellation.at } : null,
    verificationType: e.verificationType, verificationTypeLabel: TYPE_LABEL[e.verificationType], windowFrom: e.windowFrom, windowTo: e.windowTo,
    status: e.status, stepLabel: stepLabelOf(e.status), workflow: engagementWorkflow(e),
    independence: {
      lookbackMonths: LOOKBACK_MONTHS,
      derivedFrom: DERIVED_FROM,
      derivedSources: DERIVED_SOURCES,
      notDerivable: NOT_DERIVABLE,
      mine: isTeam(e, u.id) ? { declared: e.declarations.some((d) => d.userId === u.id), autoCheck: mineCheck, sentence: mineCheck.length ? `Risulti coinvolto: ${conflictText(mineCheck)}.` : mt('Abbiamo cercato i tuoi coinvolgimenti con {systemId} negli ultimi {v} mesi: nessuno trovato.', { systemId: sysName(e.systemId), v: LOOKBACK_MONTHS }) } : null,
      declarations: e.declarations.map((d) => {
        const state = stateOf(e, d.userId);
        const as = d.assessment ?? null;
        return {
          userId: d.userId, userName: name(d.userId), outcome: d.outcome, effectiveOutcome: state, hasOtherLinks: !!d.hasOtherLinks,
          // il testo dei legami lo leggono la squadra e chi li valuta, mai chi è verificato
          otherLinks: canReadOtherLinks(u, e, d.userId) ? d.otherLinks : null,
          assessment: as ? { decision: as.decision, rationale: as.rationale, safeguards: as.safeguards, assessedByName: name(as.by), assessedByRole: as.byRole, assessedAt: as.at } : null,
          assessors: state === 'to_assess' ? assessorsOf(e, d.userId).map((x) => ({ id: x.id, name: x.name, role: x.role })) : [],
          competence: d.competence, competenceLabel: COMPETENCE_LABEL[d.competence], competenceNote: d.competenceNote,
          dataAccessTitle: d.dataAccessTitle, dataAccessTitleLabel: ACCESS_LABEL[d.dataAccessTitle], dataAccessReference: d.dataAccessReference, dataAccessDatedAt: d.dataAccessDatedAt, declaredAt: d.declaredAt,
          autoCheckFound: d.autoCheck.length,
        };
      }),
      // audit-0.4.0: anche le esclusioni di chi non aveva dichiarato (declarationId null nel backend)
      assessments: [
        ...e.declarations.filter((d) => d.assessment).map((d) => ({ userId: d.userId, a: d.assessment! })),
        ...Object.entries(e.undeclaredExclusions ?? {}).map(([userId, a]) => ({ userId, a })),
      ].map(({ userId, a }) => ({
        userId, userName: name(userId), decision: a.decision, rationale: a.rationale, safeguards: a.safeguards,
        assessedByName: name(a.by), assessedByRole: a.byRole, assessedAt: a.at,
      })),
    },
    scopeLimitations: scopeLimitationsOf(e),
    criteria: e.criteria.map((c) => {
      const o = e.outcomes[c.key];
      return {
        ...c, outcome: o ? { outcome: o.outcome, outcomeLabel: OUTCOME_LABEL[o.outcome], evidence: o.evidenceDocumentIds.map((id) => docRef(e, id)), note: o.note, byName: name(o.by), at: o.at } : null,
        findings: fs.filter((f) => f.criterionKey === c.key).length,
      };
    }),
    criteriaCommunicatedAt: e.criteriaCommunicatedAt,
    sample: e.sample ? { strata: e.sample.strata.map((s) => ({ ...s, label: STRATUM_LABEL[s.stratum] ?? s.stratum })), techniques: e.sample.techniques.map((k) => ({ key: k, label: TECHNIQUE_LABEL[k] ?? k })) } : null,
    documents: e.documents.map((d) => ({ id: d.id, title: d.title, filename: d.filename, uploadedByName: name(d.uploadedBy), uploadedAt: d.uploadedAt, requestId: d.requestId })),
    requests: e.requests.map((r) => ({ id: r.id, title: r.title, dueDate: r.dueDate, note: r.note, status: r.status, assigneeId: r.assigneeId, assigneeName: name(r.assigneeId) })),
    findings: fs.map((f) => ({ ...findingRow(f, u), fact: f.fact, evidence: f.evidenceDocumentIds.map((id) => docRef(e, id)), proposedClosureCriterion: f.proposedClosureCriterion })),
    context: oversightContext(e),
    effectivenessJudgement: e.effectivenessJudgement, judgementLabel: e.effectivenessJudgement ? JUDGEMENT_LABEL[e.effectivenessJudgement] : null,
    conclusions: e.conclusions, limitations: e.limitations, reportIssuedAt: e.reportIssuedAt,
    countable: !!e.reportIssuedAt && countable(e),
    countableNote: e.status === 'cancelled' ? mt('Annullata: non conta per la copertura.') : e.reportIssuedAt ? (countable(e) ? mt('Conta per la copertura: verificatori indipendenti e rapporto emesso.') : mt('Non conta per la copertura: manca una dichiarazione di indipendenza.')) : null,
    history: [...e.history].filter((h) => isTeam(e, u.id) || !TEAM_ONLY_HISTORY.includes(String(h.action))).reverse(),
    candidates: perms.canManageTeam ? tenantUsers(u.tenantId).filter((x) => !everMember(e, x.id) && x.role !== 'board').map((x) => ({ id: x.id, name: x.name, role: x.role })) : [],
    systemOwnerId: sysOwner(e.systemId),
    stepTaskId: perms.canCompleteStep || perms.canIssueReport ? e.stepTaskId : null,
    nextStep: engagementNextStep(u, e),
    permissions: perms,
  };
}

function planItemView(p: Plan, it: PlanItem, set: Set<string>, u: User) {
  const e = it.engagementId ? auDb.engagements.get(it.engagementId) : null;
  return {
    id: it.id, systemId: it.systemId, systemName: sysName(it.systemId), systemShortName: shortOfName(sysName(it.systemId)), klass: it.klass, klassLabel: it.klass === 'high' ? mt('alto') : it.klass === 'medium' ? mt('medio') : mt('basso'), days: it.days,
    priorityScore: it.priorityScore, reasons: it.reasons, computedRank: it.computedRank, adoptedRank: it.adoptedRank, overrideRationale: it.overrideRationale,
    quarter: it.quarter, verificationType: it.verificationType, leadAuditorId: it.leadAuditorId, leadAuditorName: name(it.leadAuditorId), leadNote: it.leadNote,
    needed: it.needed, neededReason: it.neededReason, inAchievableSet: set.has(it.id), covered: p.resources ? set.has(it.id) : null,
    engagement: e ? { id: e.id, code: e.code, status: e.status, stepLabel: stepLabelOf(e.status) ?? 'Chiusa', canOpen: canSeeEngagement(u, e) } : null,
    lastVerification: countableOf(p.tenantId, it.systemId)[0]?.reportIssuedAt ?? null,
  };
}

function planNextStep(u: User, p: Plan): Json {
  const act = (kind: string, label: string, extraFields: Json = {}) => ({ kind, label, planId: p.id, engagementId: null, findingId: null, taskId: null, actionId: null, ...extraFields });
  const propose = p.proposeTaskId ? db.tasks.get(p.proposeTaskId) : undefined;
  const approval = p.approvalTaskId ? db.tasks.get(p.approvalTaskId) : undefined;
  const c = coverageOf(p);
  if (p.status === 'draft' && propose?.detail.status === 'open' && propose.detail.assigneeId === u.id) {
    // audit-0.3.0: impieghi entrati in esercizio dopo la generazione
    const missing = missingFromPerimeter(p);
    if (missing.length) {
      const names = missing.map((x) => sysName(x)).join(', ');
      return { heading: mt('Aggiorna il perimetro del piano'), sentence: mtp('{names} è entrato in esercizio dopo la generazione: aggiungili al piano (vanno in coda all’ordine, poi puoi spostarli motivando).|{names} sono entrati in esercizio dopo la generazione: aggiungili al piano (vanno in coda all’ordine, poi puoi spostarli motivando).', missing.length, { names }), primaryAction: act('refresh_perimeter', mt('Aggiorna il perimetro')), dueDate: propose.detail.dueDate };
    }
    return p.resources
      ? { heading: mt('Proponi il piano al vertice'), sentence: mt('{coverageSentence} Controlla trimestri e verificatori, poi proponi.', { coverageSentence: coverageSentence(p) }), primaryAction: act('propose_plan', mt('Proponi al vertice'), { taskId: propose.detail.id }), dueDate: propose.detail.dueDate }
      : { heading: mt('Completa la proposta'), sentence: mt('Indica trimestri, verificatori e giornate disponibili: il divario si calcola da solo.'), primaryAction: act('set_resources', mt('Indica le giornate')), dueDate: propose.detail.dueDate };
  }
  if (p.status === 'proposed' && approval?.detail.status === 'open' && approval.detail.assigneeId === u.id) {
    return { heading: mt('Tocca a te: approvare il piano delle verifiche {year}', { year: p.year }), sentence: c.gap ? mtp('Con le risorse attuali resta scoperto 1 impiego necessario. Puoi dare risorse, darne in parte o assumere il rischio.|Con le risorse attuali restano scoperti {count} impieghi necessari. Puoi dare risorse, darne in parte o assumere il rischio.', c.gap) : mt('Con le risorse indicate tutti gli impieghi necessari sono coperti.'), primaryAction: act('open_decision', mt('Apri la decisione'), { taskId: approval.detail.id }), dueDate: approval.detail.dueDate };
  }
  if (p.status === 'draft') return { heading: mt('In preparazione da {generatedBy}', { generatedBy: name(propose?.detail.assigneeId ?? p.generatedBy) }), sentence: coverageSentence(p), primaryAction: null, dueDate: null };
  if (p.status === 'proposed') return { heading: mt('In attesa della decisione di {assigneeId}', { assigneeId: name(approval?.detail.assigneeId) ?? mt('chi approva') }), sentence: coverageSentence(p), primaryAction: null, dueDate: null };
  const startable = u.role === 'auditor' && p.items.find((i) => achievableSet(p).has(i.id) && !i.engagementId && i.leadAuditorId === u.id);
  return {
    heading: `Piano ${p.year} approvato`,
    sentence: `${p.approvedBy ? mt('Da {name} il {date}: ', { name: name(p.approvedBy), date: fmtDay(p.approvedAt) }) : ''}${p.gapDecision ? GAP_DECISION_LABEL[p.gapDecision] : ''}${p.approvalMode === 'caio_reduced_independence' ? mt(' (approvato dal CAIO: indipendenza ridotta)') : ''}${mt('. Verificati finora {verified} su {perimeter}.', { verified: c.verified, perimeter: c.perimeter })}`,
    primaryAction: startable ? act('start_engagement', mt('Avvia la prossima verifica'), { planItemId: startable.id }) : null, dueDate: null,
  };
}

function planView(p: Plan, u: User) {
  const set = achievableSet(p);
  const canEdit = u.role === 'auditor' && p.status === 'draft' && db.tasks.get(p.proposeTaskId ?? '')?.detail.assigneeId === u.id;
  const items = ordered(p).map((it) => planItemView(p, it, set, u));
  return {
    id: p.id, year: p.year, status: p.status, statusLabel: PLAN_STATUS_LABEL[p.status], generatedAt: p.generatedAt, generatedByName: name(p.generatedBy), priorityPolicyVersion: p.priorityPolicyVersion,
    standardDays: STANDARD_DAYS, resources: p.resources, coverage: coverageOf(p), coverageSentence: coverageSentence(p),
    gapDecision: p.gapDecision, gapDecisionLabel: p.gapDecision ? GAP_DECISION_LABEL[p.gapDecision] : null, approvalMode: p.approvalMode,
    approvedByName: name(p.approvedBy), approvedAt: p.approvedAt, approvalRationale: p.approvalRationale, approvalConditions: p.approvalConditions,
    items: p.resources ? items.filter((i) => i.inAchievableSet).concat(items.filter((i) => !i.inAchievableSet)) : items,
    checks: planChecks(p), workflow: planWorkflow(p), history: [...p.history].reverse(),
    auditors: canEdit ? auditorsOf(p.tenantId).map((x) => ({ id: x.id, name: x.name })) : [],
    nextStep: planNextStep(u, p),
    missingFromPerimeter: p.status === 'draft' ? missingFromPerimeter(p).map((id) => ({ id, name: sysName(id) })) : [],
    permissions: {
      canEdit, canPropose: canEdit && !!p.resources && missingFromPerimeter(p).length === 0, canRefreshPerimeter: canEdit && missingFromPerimeter(p).length > 0,
      canStartEngagements: u.role === 'auditor' && p.status === 'approved',
    },
  };
}

/* ---------- Panoramica (§7.1) ---------- */

const visibleEngagements = (u: User) => engagementsOf(u.tenantId).filter((e) => canSeeEngagement(u, e) || u.role === 'board');
const visibleFindings = (u: User) => [...auDb.findings.values()].filter((f) => f.tenantId === u.tenantId && f.state === 'issued' && (canSeeFinding(u, f) || u.role === 'board'));
/** Piano «corrente» (come il backend): dell'anno in corso; altrimenti l'ultimo approvato; altrimenti il primo dagli anni successivi. */
function currentPlan(tid: string): Plan | null {
  const plans = [...auDb.plans.values()].filter((p) => p.tenantId === tid);
  const year = Number(today().slice(0, 4));
  const thisYear = plans.find((p) => p.year === year);
  if (thisYear) return thisYear;
  const approved = plans.filter((p) => ['approved', 'in_execution', 'closed'].includes(p.status)).sort((a, b) => b.year - a.year)[0];
  if (approved) return approved;
  return plans.filter((p) => p.year > year).sort((a, b) => a.year - b.year)[0] ?? plans[0] ?? null;
}

/** Una riga «Da fare per te» per ogni cosa che tocca a chi guarda, con la frase del suo passo. */
function todoFor(u: User): Json[] {
  const out: Json[] = [];
  const target = (kind: string, label: string, ids: Json) => ({ kind, label, planId: null, engagementId: null, findingId: null, taskId: null, actionId: null, ...ids });
  for (const t of db.tasks.values()) {
    const d = t.detail;
    if (t.tenantId !== u.tenantId || d.status !== 'open' || d.assigneeId !== u.id) continue;
    if (d.module === MODULE) {
      if (d.category === 'audit_involvement_confirmation') {
        // T-189: conferma (o rifiuto) di un coinvolgimento proposto o di una revoca chiesta
        const x = auDb.involvements.find((i) => i.id === d.auditInvolvementId);
        if (!x) continue;
        const proposed = invStatus(x) === 'proposed';
        const action = target('open_involvement', mt('Apri il coinvolgimento'), { involvementId: x.id, taskId: d.id });
        out.push({
          heading: proposed ? mt('Un coinvolgimento proposto aspetta la tua conferma') : mt('Una revoca di coinvolgimento aspetta la tua conferma'),
          sentence: mt('{userId} su {systemId}: «{label}». {proposed} Conferma o respingi, con una motivazione.', { userId: name(x.userId), systemId: sysName(x.systemId), label: x.label, proposed: proposed ? mt('Finché non decidi non conta.') : mt('Finché non decidi il coinvolgimento resta valido.') }),
          dueDate: d.dueDate, primaryAction: action, kind: d.category, systemName: sysName(x.systemId), systemShortName: shortOfName(sysName(x.systemId)), overdue: !!d.dueDate && d.dueDate < today(), action,
        });
        continue;
      }
      if (d.category === 'audit_recurrence_escalation') {
        const f = d.auditFindingId ? auDb.findings.get(d.auditFindingId) : undefined;
        const e = f ? auDb.engagements.get(f.engagementId) : undefined;
        if (!f || !e) continue;
        const action = target('open_finding', mt('Apri il rilievo'), { findingId: f.id, engagementId: e.id, taskId: d.id });
        out.push({
          heading: mt('Un rilievo si ripresenta: decidi come intervenire'),
          sentence: mt('{grade} su {systemId}: «{title}» si è ripresentato {recurrenceCount} volte. La correzione da sola non tiene: scrivi che cosa decidi (resta nella storia).', { grade: GRADE_LABEL[f.grade], systemId: sysName(e.systemId), title: f.title, recurrenceCount: f.recurrenceCount ?? 0 }),
          dueDate: d.dueDate, primaryAction: action, kind: d.category, systemName: sysName(e.systemId), systemShortName: shortOfName(sysName(e.systemId)), overdue: !!d.dueDate && d.dueDate < today(), action,
        });
        continue;
      }
      if (d.category === 'audit_plan' || d.category === 'audit_plan_approval') {
        const p = auDb.plans.get(d.auditPlanId);
        if (!p) continue;
        const ns = planNextStep(u, p);
        out.push({ ...ns, kind: d.category, systemName: null, systemShortName: null, overdue: !!d.dueDate && d.dueDate < today(), action: ns.primaryAction ?? target('open_plan', mt('Apri il piano'), { planId: p.id }) });
      } else if (d.auditEngagementId) {
        const e = auDb.engagements.get(d.auditEngagementId);
        if (!e) continue;
        const f = d.auditFindingId ? auDb.findings.get(d.auditFindingId) : undefined;
        const ns = f ? findingNextStep(u, f, e) : engagementNextStep(u, e);
        const fallback = f ? target('open_finding', mt('Apri il rilievo'), { findingId: f.id, engagementId: e.id }) : target('open_engagement', mt('Apri la verifica'), { engagementId: e.id });
        // una riga informativa (tocca ad altri) non porta la scadenza del passo: non è un ritardo di chi guarda
        const waiting = !ns.primaryAction;
        out.push({ ...ns, kind: d.category, systemName: sysName(e.systemId), systemShortName: shortOfName(sysName(e.systemId)), overdue: !waiting && !!d.dueDate && d.dueDate < today(), dueDate: waiting ? null : d.dueDate, action: ns.primaryAction ?? fallback, waiting });
      }
    } else if (d.actionId) {
      // esecuzione e verifica delle azioni nate dai rilievi (registro unico)
      const a = incDb.actions.get(d.actionId);
      const f = a && a.originType === 'audit_finding' ? auDb.findings.get(a.id) : undefined;
      const e = f ? auDb.engagements.get(f.engagementId) : undefined;
      if (!a || !f || !e) continue;
      const ns = findingNextStep(u, f, e);
      out.push({ ...ns, kind: d.category, systemName: sysName(e.systemId), systemShortName: shortOfName(sysName(e.systemId)), overdue: !!d.dueDate && d.dueDate < today(), dueDate: d.dueDate, action: ns.primaryAction ?? target('open_action', mt('Apri l’azione'), { actionId: a.id }) });
    }
  }
  // escalation (§2.7): un rilievo senza decisione oltre il termine arriva al CAIO
  if (u.role === 'caio') {
    for (const f of auDb.findings.values()) {
      if (f.tenantId !== u.tenantId || !overdueDecision(f)) continue;
      const e = auDb.engagements.get(f.engagementId)!;
      const a = incDb.actions.get(f.id);
      if (a?.ownerId === u.id) continue;
      out.push({
        kind: 'finding_overdue', heading: mt('Sollecita o decidi il rilievo oltre il termine'), sentence: mt('{grade} su {systemId}: «{title}». Il termine era il {decisionDueDate}; lo deve decidere {ownerId}. Puoi sollecitarlo o decidere tu.', { grade: GRADE_LABEL[f.grade], systemId: sysName(e.systemId), title: f.title, decisionDueDate: fmtDay(f.decisionDueDate), ownerId: name(a?.ownerId) }),
        systemName: sysName(e.systemId), systemShortName: shortOfName(sysName(e.systemId)), dueDate: f.decisionDueDate, overdue: true, action: target('open_finding', mt('Apri il rilievo'), { findingId: f.id, engagementId: e.id }), primaryAction: null,
      });
    }
  }
  // verifica anticipata chiesta dalla Sorveglianza umana e non ancora avviata come verifica
  if (u.role === 'auditor') {
    for (const a of incDb.actions.values()) {
      if (a.tenantId !== u.tenantId || a.ownerId !== u.id || !isEarlyVerification(a) || !['open'].includes(a.status)) continue;
      if (engagementsOf(u.tenantId).some((e) => e.originRef === a.id && e.status !== 'cancelled')) continue;
      out.push({
        kind: 'start_early', heading: mt('Verifica anticipata da avviare'), sentence: mt('Allarme della sorveglianza umana su {systemId}: avvia la verifica dell’effettività entro il {dueDate}.', { systemId: sysName(a.systemId), dueDate: fmtDay(a.dueDate) }),
        systemName: sysName(a.systemId), systemShortName: shortOfName(sysName(a.systemId)), dueDate: a.dueDate, overdue: a.dueDate < today(), action: target('start_early', mt('Avvia la verifica'), { actionId: a.id }), primaryAction: null,
      });
    }
  }
  const rank = (x: Json) => (x.waiting ? 2 : x.kind === 'audit_plan_approval' || x.overdue ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || String(a.dueDate ?? '9999').localeCompare(String(b.dueDate ?? '9999')));
}

function indicatorsOf(u: User) {
  const p = currentPlan(u.tenantId);
  const c = p ? coverageOf(p) : null;
  const all = [...auDb.findings.values()].filter((f) => f.tenantId === u.tenantId && f.state === 'issued');
  const open = all.filter((f) => ['awaiting_decision', 'pertinence_review', 'in_progress', 'to_verify'].includes(findingStatus(f).key));
  const byGrade = Object.keys(GRADE_LABEL).map((g) => [g, open.filter((f) => f.grade === g).length] as const).filter(([, n]) => n > 0);
  const closed = all.filter((f) => incDb.actions.get(f.id)?.status === 'closed');
  const onTime = closed.filter((f) => {
    const a = incDb.actions.get(f.id)!;
    return !!a.verifiedAt && a.verifiedAt.slice(0, 10) <= a.originalDueDate;
  }).length;
  return [
    {
      code: 'I-VER-1', label: `${mt('Copertura delle verifiche indipendenti')}${p ? ` ${p.year}` : ''}`, numerator: c?.verified ?? 0, denominator: c?.perimeter ?? 0, value: null,
      note: c ? `${mt('Sempre insieme al divario: necessari {needed}', { needed: c.needed })}${c.gap !== null ? mt(', possibili {achievable}, scoperti {gap}', { achievable: c.achievableNeeded, gap: c.gap }) : mt(', giornate non ancora indicate')}${p?.gapDecision ? `; ${GAP_DECISION_LABEL[p.gapDecision]}` : ''}${mt('. Anno precedente: {verified} su {perimeter}.', { verified: c.previousYear.verified, perimeter: c.previousYear.perimeter })}${p?.approvalMode === 'caio_reduced_independence' ? mt(' Indipendenza ridotta: piano approvato dal CAIO.') : ''}` : mt('Nessun piano.'),
    },
    { code: 'I-VER-2', label: mt('Rilievi aperti'), numerator: open.length, denominator: null, value: null, note: byGrade.length ? `${byGrade.map(([g, n]) => `${GRADE_LABEL[g]}: ${n}`).join(' · ')}${open.some((f) => f.recurrent) ? ` · di cui ricorrenti: ${open.filter((f) => f.recurrent).length}` : ''}` : mt('Nessun rilievo aperto.') },
    { code: 'I-VER-3', label: mt('Rilievi senza decisione oltre il termine'), numerator: all.filter(overdueDecision).length, denominator: null, value: null, note: mt('Deve essere zero.') },
    { code: 'I-VER-4', label: mt('Rilievi chiusi con verifica entro la scadenza'), numerator: onTime, denominator: closed.length, value: null, note: mt('Sulla scadenza originale, non su quella rinviata.') },
    (() => {
      const bd = boardDecisionsView(u);
      const total = bd.byKind.reduce((s, k) => s + k.total, 0);
      return { code: 'I-VER-5', label: mt('Decisioni prese dal vertice al posto del CAIO (12 mesi)'), numerator: bd.count, denominator: total, value: total ? Math.round((bd.count / total) * 100) : null, note: mt('Il vertice decide quando il CAIO è coinvolto con l’impiego: se succede spesso, il CAIO è troppo vicino agli impieghi che governa.') };
    })(),
  ];
}

/** audit-0.5.0 (T-195): decisioni che il vertice ha preso al posto del CAIO negli ultimi 12 mesi. */
const BOARD_KIND_LABEL: Record<string, string> = {
  risk_acceptance: mt('Accettazioni del rischio su un rilievo'),
  involvement_decision: mt('Decisioni su un coinvolgimento'),
  independence_assessment: mt('Valutazioni dei legami dichiarati'),
  engagement_cancellation: mt('Annullamenti di una verifica'),
  // audit-0.8.0 (T-201) e audit-0.9.0 (T-202): verifiche dell'esito di un'azione e decisioni che riducono la tutela
  action_verification: mt('Verifica dell’esito di un’azione (nessun CAIO ammesso)'),
  protection_reduction: mt('Decisione che riduce la tutela (nessuna persona ordinaria ammessa)'),
};
/** Categorie delle decisioni che riducono la tutela (contratto 0.9.5). */
const REDUCING_CATEGORIES = ['severity_downgrade', 'obligation_exclusion', 'incident_not_incident', 'containment_ratification', 'containment_confirmation', 'penalty_waiver', 'plan_escalation', 'action_postponement', 'action_review'];
function boardDecisionsAll(tid: string) {
  const since = addDays(today(), -365);
  const role = (id: string | null | undefined) => (id ? userById(id)?.role ?? null : null);
  const out: { kind: string; at: string; byId: string; systemId: string | null; subject: string; why: string | null; engagementId: string | null; findingId: string | null; involvementId: string | null }[] = [];
  for (const f of auDb.findings.values()) {
    if (f.tenantId !== tid || f.decision?.kind !== 'risk_acceptance') continue;
    const e = auDb.engagements.get(f.engagementId);
    out.push({ kind: 'risk_acceptance', at: f.decision.at, byId: f.decision.by, systemId: e?.systemId ?? null, subject: f.title, why: f.decision.rationale, engagementId: f.engagementId, findingId: f.id, involvementId: null });
  }
  for (const x of auDb.involvements) {
    if (x.tenantId !== tid || !x.decidedBy || !x.decidedAt) continue;
    out.push({ kind: 'involvement_decision', at: x.decidedAt, byId: x.decidedBy, systemId: x.systemId, subject: `${name(x.userId)}: ${x.label}`, why: x.decisionReason ?? null, engagementId: null, findingId: null, involvementId: x.id });
  }
  for (const a of incDb.actions.values()) {
    if (a.tenantId !== tid || !a.verifiedAt || !a.verifiedBy || a.originType === 'audit_finding') continue;
    out.push({ kind: 'action_verification', at: a.verifiedAt, byId: a.verifiedBy, systemId: a.systemId, subject: a.title, why: a.verificationRationale ?? null, engagementId: null, findingId: null, involvementId: null });
  }
  for (const t of db.tasks.values()) {
    const d = t.detail;
    if (t.tenantId !== tid || d.status !== 'done' || !REDUCING_CATEGORIES.includes(d.category) || !d.completedAt) continue;
    const by = [...t.doneFor][0] ?? d.assigneeId;
    if (!by) continue;
    out.push({ kind: 'protection_reduction', at: d.completedAt, byId: by, systemId: d.systemId ?? null, subject: d.title, why: null, engagementId: null, findingId: null, involvementId: null });
  }
  for (const e of engagementsOf(tid)) {
    for (const d of e.declarations) if (d.assessment) out.push({ kind: 'independence_assessment', at: d.assessment.at, byId: d.assessment.by, systemId: e.systemId, subject: mt('Legami dichiarati da {userId} ({code})', { userId: name(d.userId), code: e.code }), why: d.assessment.rationale, engagementId: e.id, findingId: null, involvementId: null });
    if (e.cancellation) out.push({ kind: 'engagement_cancellation', at: e.cancellation.at, byId: e.cancellation.by, systemId: e.systemId, subject: mt('Verifica {code}', { code: e.code }), why: e.cancellation.reason, engagementId: e.id, findingId: null, involvementId: null });
  }
  return { since, all: out.filter((x) => x.at.slice(0, 10) >= since).sort((a, b) => b.at.localeCompare(a.at) || a.subject.localeCompare(b.subject)), role };
}
function boardDecisionsView(u: User) {
  const { since, all, role } = boardDecisionsAll(u.tenantId);
  const board = all.filter((x) => role(x.byId) === 'board');
  const byKind = Object.keys(BOARD_KIND_LABEL).map((kind) => {
    const total = all.filter((x) => x.kind === kind).length;
    const count = board.filter((x) => x.kind === kind).length;
    return { kind, label: BOARD_KIND_LABEL[kind], count, total, share: total ? count / total : null };
  });
  const showItems = ['caio', 'compliance', 'board'].includes(u.role);
  return {
    periodFrom: since, periodTo: today(), count: board.length,
    sentence: board.length ? mtp('Negli ultimi 12 mesi il vertice ha deciso {count} volta al posto del CAIO, perché il CAIO era coinvolto.|Negli ultimi 12 mesi il vertice ha deciso {count} volte al posto del CAIO, perché il CAIO era coinvolto.', board.length) : mt('Negli ultimi 12 mesi il vertice non ha dovuto decidere al posto del CAIO.'),
    byKind,
    items: showItems
      ? board.map((x) => ({ kind: x.kind, kindLabel: BOARD_KIND_LABEL[x.kind], at: x.at, systemId: x.systemId, systemName: sysName(x.systemId), systemShortName: shortOfName(sysName(x.systemId)), byId: x.byId, byName: name(x.byId), subject: x.subject, why: x.why, engagementId: x.engagementId, findingId: x.findingId, involvementId: x.involvementId }))
      : [],
  };
}

const BOARD_TODO = ['audit_plan_approval', 'audit_independence_assessment', 'audit_risk_acceptance', 'audit_involvement_confirmation', 'audit_recurrence_escalation', 'audit_engagement_suspended'];
function overviewView(u: User) {
  const todo = u.role === 'board' ? todoFor(u).filter((t) => BOARD_TODO.includes(t.kind)) : todoFor(u);
  const p = currentPlan(u.tenantId);
  const showPlan = !!p && [...FULL_READERS, 'board'].includes(u.role);
  const engs = visibleEngagements(u);
  const canOpenEng = (e: Engagement) => canSeeEngagement(u, e);
  const row = (e: Engagement) => ({ id: e.id, code: e.code, systemId: e.systemId, systemName: sysName(e.systemId), systemShortName: shortOfName(sysName(e.systemId)), kindLabel: KIND_LABEL[e.kind], status: e.status, stepLabel: stepLabelOf(e.status), sentence: engagementSentence(e), leadAuditorName: name(e.leadAuditorId), reportIssuedAt: e.reportIssuedAt, canOpen: canOpenEng(e) });
  const findings = visibleFindings(u).map((f) => findingRow(f, u)).filter((f) => ['awaiting_decision', 'pertinence_review', 'to_verify', 'in_progress'].includes(f.status));
  const first = todo.find((t) => !t.waiting) ?? null;
  let nextStep: Json;
  if (first) nextStep = { heading: first.heading, sentence: first.sentence, primaryAction: first.action, dueDate: first.dueDate ?? null };
  else if (u.role === 'auditor' && !auDb.plans.size) nextStep = { heading: mt('Piano {today} da preparare', { today: Number(today().slice(0, 4)) + 1 }), sentence: mt('La piattaforma estrae gli impieghi in esercizio e li ordina per priorità.'), primaryAction: { kind: 'generate_plan', label: mt('Genera il piano') }, dueDate: null };
  else nextStep = { heading: mt('Niente da fare per te sulle verifiche'), sentence: todo.length ? mt('Le verifiche in corso aspettano altre persone.') : findings.length ? mt('{findings}: se ne occupa chi è indicato.', { findings: plural(findings.length, mt('rilievo è aperto'), mt('rilievi sono aperti')) }) : mt('Non ci sono rilievi aperti.'), primaryAction: null, dueDate: null };
  return {
    asOf: nowIso(), nextStep,
    todo: todo.map((t) => ({ kind: t.kind, heading: t.heading, sentence: t.sentence, systemName: t.systemName ?? null, systemShortName: shortOfName(t.systemName ?? null), dueDate: t.dueDate ?? null, overdue: !!t.overdue, waiting: !!t.waiting, action: t.action })),
    plan: showPlan && p ? { id: p.id, year: p.year, status: p.status, statusLabel: PLAN_STATUS_LABEL[p.status], coverage: coverageOf(p), sentence: coverageSentence(p), gapDecisionLabel: p.gapDecision ? GAP_DECISION_LABEL[p.gapDecision] : null, reducedIndependence: p.approvalMode === 'caio_reduced_independence', canOpen: true } : null,
    engagements: engs.filter((e) => e.status !== 'closed' && e.status !== 'cancelled').map(row),
    // chiuse e annullate (le annullate non contano per la copertura)
    closedEngagements: engs.filter((e) => e.status === 'closed' || e.status === 'cancelled').map(row),
    findings,
    indicators: indicatorsOf(u),
    permissions: { canGeneratePlan: u.role === 'auditor', canOpenPlan: showPlan, canOpenFindings: u.role !== 'board' },
  };
}

/* ---------- Blocchi su rotte esistenti ---------- */

/** `assurance` di GET /dashboard: null a presidio spento e per HR e Procurement. */
export function assuranceDashboard(u: User) {
  if (!isOn(u.tenantId) || ['hr', 'procurement'].includes(u.role)) return null;
  const p = currentPlan(u.tenantId);
  const fs = visibleFindings(u);
  return {
    year: p?.year ?? null,
    coverage: p ? { ...coverageOf(p), gapDecision: p.gapDecision, planStatus: p.status, resourcesSet: !!p.resources } : null,
    findings: {
      awaitingDecision: fs.filter((f) => findingStatus(f).key === 'awaiting_decision').length,
      overdue: fs.filter(overdueDecision).length,
      toVerify: fs.filter((f) => findingStatus(f).key === 'to_verify').length,
      recurrent: fs.filter((f) => f.recurrent && ['awaiting_decision', 'pertinence_review', 'in_progress', 'to_verify'].includes(findingStatus(f).key)).length,
    },
    // audit-0.5.0: verifiche sospese (manca chi conduce) e decisioni del vertice al posto del CAIO
    suspended: engagementsOf(u.tenantId).filter((e) => e.status === 'suspended').length,
    boardFallback: (() => {
      const bd = boardDecisionsView(u);
      return { count: bd.count, periodFrom: bd.periodFrom, byKind: bd.byKind.map((k) => ({ kind: k.kind, label: k.label, count: k.count, total: k.total, share: k.share })) };
    })(),
  };
}

function systemAssuranceView(u: User, systemId: string) {
  const p = currentPlan(u.tenantId);
  const it = p?.items.find((i) => i.systemId === systemId) ?? null;
  const set = p ? achievableSet(p) : new Set<string>();
  const last = countableOf(u.tenantId, systemId)[0] ?? null;
  const engs = engagementsOf(u.tenantId).filter((e) => e.systemId === systemId);
  const fs = [...auDb.findings.values()].filter((f) => f.tenantId === u.tenantId && f.state === 'issued' && auDb.engagements.get(f.engagementId)?.systemId === systemId);
  const open = fs.filter((f) => ['awaiting_decision', 'pertinence_review', 'in_progress', 'to_verify'].includes(findingStatus(f).key));
  const mine = fs.find((f) => findingPermissions(u, f, auDb.engagements.get(f.engagementId)!).canDecideAction && sysOwner(systemId) === u.id);
  const active = engs.find((e) => !['closed', 'cancelled'].includes(e.status) && isTeam(e, u.id)) ?? engs.find((e) => !['closed', 'cancelled'].includes(e.status) && e.requests.some((r) => r.status === 'open' && r.assigneeId === u.id));
  let nextStep: Json = null;
  if (mine) nextStep = findingNextStep(u, mine, auDb.engagements.get(mine.engagementId)!);
  else if (active) nextStep = engagementNextStep(u, active);
  return {
    systemId, systemName: sysName(systemId), systemShortName: shortOfName(sysName(systemId)), inPerimeter: !!it,
    sentence: last ? `${mt('Ultima verifica indipendente: {date}, {type}', { date: fmtDay(last.reportIssuedAt), type: TYPE_LABEL[last.verificationType].replace(/ \(.*\)$/, '') })}${open.length ? `; ${plural(open.length, mt('rilievo aperto'), mt('rilievi aperti'))}` : mt(', nessun rilievo aperto')}.` : `${mt('Ultima verifica indipendente: mai')}${open.length ? `; ${plural(open.length, mt('rilievo aperto'), mt('rilievi aperti'))}` : ''}.`,
    lastCountableVerification: last ? { date: last.reportIssuedAt, type: last.verificationType, typeLabel: TYPE_LABEL[last.verificationType], judgementLabel: last.effectivenessJudgement ? JUDGEMENT_LABEL[last.effectivenessJudgement] : null } : null,
    openFindings: open.length,
    planItem: p && it ? { planId: p.id, year: p.year, planStatus: p.status, quarter: it.quarter, inAchievableSet: p.resources ? set.has(it.id) : null, reasons: it.reasons, leadAuditorName: name(it.leadAuditorId) } : null,
    engagements: engs.map((e) => ({ id: e.id, code: e.code, kindLabel: KIND_LABEL[e.kind], status: e.status, stepLabel: stepLabelOf(e.status), sentence: engagementSentence(e), canOpen: canSeeEngagement(u, e) })),
    nextStep,
    permissions: { canOpenPlan: [...FULL_READERS, 'board'].includes(u.role) },
  };
}

/* ---------- Decisioni e completamenti (hook su /tasks/:id/decision e /tasks/:id/complete) ---------- */

const OBJECT_TASKS = ['audit_step_reporting', 'audit_evidence_request', 'audit_finding_decision', 'audit_pertinence_review', 'audit_independence_assessment'];
export function auditCompleteGuard(t: MockTask, rationale: string | null = null): Response | null {
  const d = t.detail;
  if (d.module !== MODULE) return null;
  if (d.kind === 'decision') return fail(409, 'DECISION_REQUIRED', mt('Questa attività è una decisione: scegli una delle decisioni previste'));
  if (d.category === 'audit_independence_assessment') return fail(409, 'COMPLETE_FROM_OBJECT', mt('Questa attività si chiude valutando i legami dichiarati nella pagina della verifica (ammetti con salvaguardie o escludi)'));
  if (d.category === 'audit_involvement_confirmation') return fail(409, 'COMPLETE_FROM_OBJECT', mt('Questa attività si chiude confermando o respingendo il coinvolgimento nel registro dei coinvolgimenti'));
  if (d.category === 'audit_risk_acceptance') return fail(409, 'COMPLETE_FROM_OBJECT', mt('Questa attività si chiude decidendo sul rilievo (accettazione del rischio, azione o non pertinenza)'));
  if (d.category === 'audit_recurrence_escalation' && (rationale ?? '').trim().length < 20) return badField('rationale', mt('Scrivi che cosa decidi sul rilievo ricorrente (almeno 20 caratteri)'));
  if (OBJECT_TASKS.includes(d.category)) return fail(409, 'COMPLETE_FROM_OBJECT', mt('Questa attività si chiude da sola quando completi il lavoro nella pagina della verifica'));
  if (d.category === 'audit_plan' && !planApprover(t.tenantId, d.assigneeId)) {
    return fail(409, 'NO_APPROVER', mt('Non c’è nessuno che possa approvare il piano (né un organo di vertice né un CAIO attivo diverso da chi propone): chiedi all’amministratore di aggiungerlo.'));
  }
  refreshAuditTasks();
  return null;
}

export function auditCompleted(t: MockTask, rationale: string | null = null, actorId: string | null = null) {
  const d = t.detail;
  if (d.module !== MODULE) return;
  if (d.category === 'audit_recurrence_escalation') {
    const a = d.auditFindingId ? incDb.actions.get(d.auditFindingId) : undefined;
    if (a) auditActionChanged(a.id, actorId ?? d.assigneeId, 'finding.recurrence_taken_in_charge', mt('{code}: rilievo ricorrente preso in carico', { code: a.code }), rationale);
  } else if (d.category === 'audit_plan') {
    const p = auDb.plans.get(d.auditPlanId);
    if (!p) return;
    p.status = 'proposed';
    histP(p, d.assigneeId, 'audit_plan.proposed', mt('Piano proposto al vertice: {coverageSentence}', { coverageSentence: coverageSentence(p) }));
    const approver = planApprover(p.tenantId, d.assigneeId);
    const c = coverageOf(p);
    p.approvalTaskId = makeTask({
      tenantId: p.tenantId, kind: 'decision', category: 'audit_plan_approval', title: mt('Approvare il piano delle verifiche {year} e decidere sul divario di copertura', { year: p.year }), summaryTitle: mt('Approvare il piano delle verifiche {year}', { year: p.year }),
      assigneeId: approver?.id ?? null, dueDate: addBusinessDays(today(), 15), planId: p.id, assessedBy: d.assigneeId, waitingFor: d.assigneeId ? [d.assigneeId] : [],
      allowedActions: ['approve', 'approve_with_conditions', 'restrict_scope', 'request_integration'],
      actionLabels: { approve: mt('Approva con le risorse per tutto'), approve_with_conditions: mt('Approva con risorse in parte'), restrict_scope: mt('Approva e assumi il rischio del divario'), request_integration: mt('Rimanda alla proposta') },
      consequenceIfIgnored: mt('Se non decidi, le verifiche del {year} non partono e il divario di copertura resta senza responsabile.', { year: p.year }),
      facts: [
        { label: mt('Copertura'), value: coverageSentence(p) },
        { label: mt('Giornate'), value: mt('{daysAvailable} disponibili, {daysNeeded} per coprire tutto il necessario', { daysAvailable: c.daysAvailable ?? 0, daysNeeded: c.daysNeeded }) },
        { label: mt('Perimetro'), value: mt('{perimeter} impieghi in esercizio: nessuno escluso', { perimeter: c.perimeter }) },
        ...(approver?.role === 'caio' ? [{ label: mt('Indipendenza'), value: mt('ridotta: approva il CAIO perché non c’è un organo di vertice') }] : []),
      ],
    });
  } else if (d.category.startsWith('audit_step_')) {
    const e = engagementOfTask(t);
    if (!e) return;
    const step = d.category.slice('audit_step_'.length);
    const next: Record<string, string> = { independence: 'criteria', criteria: 'fieldwork', fieldwork: 'reporting', follow_up: 'closed' };
    histE(e, d.assigneeId, 'audit.step_completed', `Passo «${STEPS.find(([k]) => k === step)?.[1]}» completato`);
    startStep(e, next[step] ?? 'closed');
    if (e.status === 'closed') {
      histE(e, d.assigneeId, 'audit.engagement_closed', mt('Verifica chiusa: ogni rilievo ha una decisione'));
    }
  }
  refreshAuditTasks();
}

export function auditDecision(t: MockTask, u: User, action: string, rationale: string, conditions: unknown): Response | null {
  const d = t.detail;
  if (d.module !== MODULE) return null;
  const p = auDb.plans.get(d.auditPlanId);
  if (d.category !== 'audit_plan_approval' || !p) return fail(400, 'ACTION_NOT_ALLOWED', mt('Azione non prevista per questa attività'));
  if (u.id === p.generatedBy || t.assessedBy === u.id) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha proposto il piano non lo approva'), { rule: 'SoD-AUD-2' });
  const respond = () => {
    closeTask(d.id, action);
    refreshAuditTasks();
    return HttpResponse.json({ decision: { id: newId(), action, rationale, conditions: Array.isArray(conditions) ? conditions.map(String) : [], decidedBy: u.id, decidedAt: nowIso() }, task: { id: d.id, status: 'done', outcome: action }, waivedConditions: [], workflow: null });
  };
  if (action === 'request_integration') {
    p.status = 'draft';
    histP(p, u.id, 'audit_plan.returned', mt('Piano rimandato alla proposta'), rationale);
    p.proposeTaskId = makeTask({ tenantId: p.tenantId, category: 'audit_plan', title: mt('Completare la proposta del piano {year}: trimestri, verificatori, risorse', { year: p.year }), assigneeId: p.generatedBy, dueDate: addBusinessDays(today(), 10), planId: p.id, note: mt('Rimandato da {v}: {rationale}', { v: u.name, rationale }) });
    return respond();
  }
  if (!['approve', 'approve_with_conditions', 'restrict_scope'].includes(action)) return fail(400, 'ACTION_NOT_ALLOWED', mt('Azione non prevista per questa attività'));
  p.status = 'approved';
  p.gapDecision = action === 'approve' ? 'full' : action === 'approve_with_conditions' ? 'partial' : 'risk_assumed';
  p.approvalMode = u.role === 'board' ? 'board' : 'caio_reduced_independence';
  p.approvedBy = u.id;
  p.approvedAt = nowIso();
  p.approvalRationale = rationale;
  p.approvalConditions = Array.isArray(conditions) ? conditions.map(String) : [];
  histP(p, u.id, 'audit_plan.approved', `Piano approvato: ${GAP_DECISION_LABEL[p.gapDecision]}`, rationale);
  return respond();
}

/* ---------- Seed (§8) ---------- */

function addEngagement(e: Partial<Engagement> & Pick<Engagement, 'id' | 'tenantId' | 'code' | 'systemId' | 'kind' | 'origin' | 'leadAuditorId' | 'verificationType' | 'windowFrom' | 'windowTo' | 'createdAt' | 'createdBy'>): Engagement {
  const full: Engagement = {
    planId: null, planItemId: null, originRef: null, teamIds: [], criteria: [], criteriaCommunicatedAt: null, sample: null, outcomes: {}, declarations: [], documents: [], requests: [],
    effectivenessJudgement: null, conclusions: null, limitations: null, reportIssuedAt: null, status: 'independence', history: [], stepTaskId: null, closedAt: null, ...e,
  };
  auDb.engagements.set(full.id, full);
  return full;
}
function nextCode(tid: string) {
  auDb.seq[tid] = (auDb.seq[tid] ?? 0) + 1;
  return `VER-${today().slice(0, 4)}-${String(auDb.seq[tid]).padStart(3, '0')}`;
}
function criteriaFor(systemId: string, kind: string): Criterion[] {
  if (kind === 'oversight_effectiveness') return OVERSIGHT_CRITERIA.map((c) => ({ key: c.key, description: c.description, expectedEvidence: c.expectedEvidence, mandatory: !!c.mandatory, legal: !!c.legal }));
  // proposti dalla matrice dei controlli dell'impiego: un criterio per obbligo applicabile con una misura
  const rows = (db.systems.get(systemId)?.chain.rows ?? []).filter((r: Json) => r.applicability === 'applicable' && r.control);
  return rows.slice(0, 8).map((r: Json, i: number) => ({
    key: `C-${i + 1}`, description: mt('{title}: la misura «{title2}» è applicata ed efficace', { title: r.requirement.title, title2: r.control.title }), expectedEvidence: r.evidence?.title ?? mt('Documento che mostra la misura applicata'),
    mandatory: false, legal: /^(AIA|GDPR)/.test(String(r.requirement.code)),
  }));
}

function seed() {
  auDb.plans.clear();
  auDb.engagements.clear();
  auDb.findings.clear();
  auDb.involvements.length = 0;
  auDb.seq = { [ALFA]: 2, [BETA]: 0 };

  for (const [tid, active] of [[ALFA, true], [BETA, false]] as const) {
    const mods = db.tenants[tid]?.modules;
    if (mods && !mods.some((m: Json) => m.key === MODULE)) {
      mods.push({ key: MODULE, label: mt('Verifiche indipendenti'), description: mt('Piano annuale, verifiche condotte da persone indipendenti, rilievi e loro chiusura.'), alwaysOn: false, active, changedAt: '2026-12-01T09:00:00.000Z', requiresSecondApproval: true, pendingChange: null });
    }
  }

  // Coinvolgimenti che il registro dimostrativo non contiene: proposti dal CAIO, confermati dal vertice (audit-0.4.0)
  auDb.involvements.push(
    { id: 'c7000000-0000-4000-8000-000000000001', tenantId: ALFA, systemId: SYS.selezioneCv, userId: U.laura, kind: 'classification_proposer_or_assessor', label: mt('ha dato il parere sulla classificazione'), date: '2026-11-20', recordedBy: U.franco, recordedAt: '2026-12-01T08:30:00.000Z', revokedAt: null, revokedBy: null, revocationReason: null, status: 'confirmed', selfDeclared: false, decidedBy: U.roberto, decidedAt: '2026-12-01T10:00:00.000Z', decisionReason: mt('Confermato: risulta dal verbale della riunione') },
    { id: 'c7000000-0000-4000-8000-000000000002', tenantId: ALFA, systemId: '30000000-0000-4000-8000-000000000007', userId: U.elena, kind: 'approver', label: mt('ha approvato la valutazione del rischio'), date: '2026-03-03', recordedBy: U.franco, recordedAt: '2026-12-01T08:30:00.000Z', revokedAt: null, revokedBy: null, revocationReason: null, status: 'confirmed', selfDeclared: false, decidedBy: U.roberto, decidedAt: '2026-12-01T10:00:00.000Z', decisionReason: mt('Confermato: risulta dal verbale della riunione') },
  );

  /* Verifica 2026 su Analisi Documenti: seconda parte, conteggiabile, due rilievi */
  const an = addEngagement({
    id: AU.engAnalisi, tenantId: ALFA, code: 'VER-2026-001', systemId: SYS.analisi, kind: 'standard', origin: 'request', leadAuditorId: U.elena, verificationType: 'second_party',
    windowFrom: '2026-04-07', windowTo: '2026-04-17', createdAt: '2026-03-30T09:00:00.000Z', createdBy: U.elena,
    criteria: [
      { key: 'C-1', description: mt('Le prove di accuratezza rappresentano i documenti in uso, anche i più lunghi'), expectedEvidence: mt('Report delle prove di accuratezza'), mandatory: false, legal: false },
      { key: 'C-2', description: mt('Il registro delle modifiche è aggiornato a ogni cambio di versione del modello'), expectedEvidence: mt('Registro delle modifiche'), mandatory: false, legal: false },
      { key: 'C-3', description: mt('Gli utenti hanno istruzioni d’uso con i limiti del sistema'), expectedEvidence: mt('Istruzioni d’uso pubblicate'), mandatory: false, legal: false },
    ],
    criteriaCommunicatedAt: '2026-04-03T10:00:00.000Z',
    sample: { strata: [{ stratum: 'ordinary', size: 20, selectionRule: mt('Documenti estratti a caso da marzo 2026') }, { stratum: 'edge', size: 5, selectionRule: mt('Documenti oltre 60 pagine') }], techniques: ['document_review', 'real_case_test'] },
    declarations: [{ userId: U.elena, otherLinks: 'nessuno', competence: 'adequate', competenceNote: null, dataAccessTitle: 'internal_designation', dataAccessReference: mt('Designazione interna del 1 aprile 2026'), dataAccessDatedAt: '2026-04-01', autoCheck: [], outcome: 'independent', declaredAt: '2026-04-01T09:00:00.000Z', hasOtherLinks: false, assessment: null }],
    documents: [
      { id: 'c5000000-0000-4000-8000-000000000001', title: mt('Report delle prove di accuratezza (marzo 2026)'), filename: 'prove-accuratezza-marzo.pdf', uploadedBy: U.rinaldi, uploadedAt: '2026-04-08T10:00:00.000Z', requestId: null },
      { id: 'c5000000-0000-4000-8000-000000000002', title: mt('Registro delle modifiche del sistema'), filename: 'registro-modifiche.xlsx', uploadedBy: U.rinaldi, uploadedAt: '2026-04-09T10:00:00.000Z', requestId: null },
      { id: 'c5000000-0000-4000-8000-000000000003', title: mt('Istruzioni d’uso per gli utenti'), filename: 'istruzioni-uso.pdf', uploadedBy: U.elena, uploadedAt: '2026-04-09T11:00:00.000Z', requestId: null },
    ],
    conclusions: mt('Il sistema è usato come previsto; le prove di accuratezza non coprono i documenti lunghi e il registro delle modifiche non segue i cambi di versione.'),
    limitations: mt('Campione limitato a marzo 2026; nessun accesso ai registri del fornitore.'), reportIssuedAt: '2026-04-24T15:00:00.000Z',
  });
  an.outcomes = {
    'C-1': { outcome: 'not_met', evidenceDocumentIds: ['c5000000-0000-4000-8000-000000000001'], note: mt('Nessuna prova su documenti oltre 40 pagine.'), at: '2026-04-15T10:00:00.000Z', by: U.elena },
    'C-2': { outcome: 'not_met', evidenceDocumentIds: ['c5000000-0000-4000-8000-000000000002'], note: mt('Ultima riga di gennaio, versione cambiata a marzo.'), at: '2026-04-15T11:00:00.000Z', by: U.elena },
    'C-3': { outcome: 'met', evidenceDocumentIds: ['c5000000-0000-4000-8000-000000000003'], note: mt('Istruzioni presenti con i limiti principali.'), at: '2026-04-16T10:00:00.000Z', by: U.elena },
  };
  an.history.push(
    { occurredAt: '2026-04-01T09:00:00.000Z', actorName: name(U.elena), action: 'audit.independence_declared', summary: mt('Indipendenza dichiarata: nessun coinvolgimento trovato'), rationale: null },
    { occurredAt: '2026-04-03T10:00:00.000Z', actorName: name(U.elena), action: 'audit.criteria_communicated', summary: mt('Criteri comunicati al responsabile (3)'), rationale: null },
    { occurredAt: '2026-04-24T15:00:00.000Z', actorName: name(U.elena), action: 'audit.report_issued', summary: mt('Rapporto emesso con due rilievi'), rationale: null },
  );
  const nc: Finding = {
    id: AU.findingNc, tenantId: ALFA, engagementId: an.id, criterionKey: 'C-1', title: mt('Prove di accuratezza solo su documenti brevi'), fact: mt('Le prove di accuratezza di marzo usano solo documenti sotto le 40 pagine, mentre in esercizio un quinto dei documenti è più lungo.'),
    evidenceDocumentIds: ['c5000000-0000-4000-8000-000000000001'], grade: 'nc', proposedClosureCriterion: mt('Prove ripetute con almeno il 20% di documenti oltre 40 pagine, con esito registrato'), isLegalBreach: false,
    state: 'issued', decisionDueDate: '2026-05-15', decision: { kind: 'action', by: U.rinaldi, at: '2026-05-05T09:00:00.000Z', rationale: mt('Ripetiamo le prove con un campione rappresentativo.'), until: null }, pertinence: null, decisionTaskId: null, createdAt: '2026-04-22T10:00:00.000Z', createdBy: U.elena,
  };
  const obs: Finding = {
    id: AU.findingObs, tenantId: ALFA, engagementId: an.id, criterionKey: 'C-2', title: mt('Registro modifiche non aggiornato dopo il cambio di versione'), fact: mt('Il registro delle modifiche si ferma a gennaio 2026; a marzo il fornitore ha cambiato versione del modello e non ne resta traccia.'),
    evidenceDocumentIds: ['c5000000-0000-4000-8000-000000000002'], grade: 'observation', proposedClosureCriterion: mt('Registro aggiornato con il cambio di marzo e una regola scritta per i cambi futuri'), isLegalBreach: false,
    state: 'issued', decisionDueDate: '2026-05-15', decision: null, pertinence: null, decisionTaskId: null, createdAt: '2026-04-22T11:00:00.000Z', createdBy: U.elena,
  };
  auDb.findings.set(nc.id, nc);
  auDb.findings.set(obs.id, obs);
  createAuditFindingAction({ id: nc.id, tenantId: ALFA, engagementId: an.id, systemId: SYS.analisi, title: nc.title, description: nc.fact, ownerId: U.rinaldi, dueDate: '2026-05-15', closureCriterion: nc.proposedClosureCriterion, expectedEvidence: mt('Report delle nuove prove'), isLegalBreach: false, createdBy: U.elena, createdAt: '2026-04-24T15:00:00.000Z' });
  const ncAct = incDb.actions.get(nc.id)!;
  Object.assign(ncAct, { status: 'closed', dueDate: '2026-06-20', originalDueDate: '2026-06-20', verifierId: U.elena, declaredDoneAt: '2026-06-18T10:00:00.000Z', declaredDoneBy: U.rinaldi, doneNote: mt('Prove ripetute con 30 documenti lunghi'), verifiedAt: '2026-06-30T10:00:00.000Z', verifiedBy: U.elena, verificationOutcome: 'effective', verificationRationale: mt('Le nuove prove coprono i documenti lunghi; esiti registrati.') });
  ncAct.proofs.push({ documentId: newId(), filename: 'prove-documenti-lunghi.pdf', sha256: 'b'.repeat(64), mimeType: 'application/pdf', sizeBytes: 120_000, uploadedBy: U.rinaldi, uploadedAt: '2026-06-18T10:00:00.000Z', note: null });
  ncAct.history.push(
    { id: newId(), occurredAt: '2026-05-05T09:00:00.000Z', actorName: name(U.rinaldi), action: 'finding.decided', summary: mt('Decisione: azione correttiva entro il 20 giugno'), rationale: nc.decision!.rationale },
    { id: newId(), occurredAt: '2026-06-30T10:00:00.000Z', actorName: name(U.elena), action: 'action.verified', summary: mt('Verificata: ha funzionato'), rationale: ncAct.verificationRationale },
  );
  createAuditFindingAction({ id: obs.id, tenantId: ALFA, engagementId: an.id, systemId: SYS.analisi, title: obs.title, description: obs.fact, ownerId: U.rinaldi, dueDate: '2026-05-15', closureCriterion: obs.proposedClosureCriterion, expectedEvidence: mt('Registro aggiornato'), isLegalBreach: false, createdBy: U.elena, createdAt: '2026-04-24T15:00:00.000Z' });
  obs.decisionTaskId = makeTask({ id: ATASK.obsDecision, tenantId: ALFA, category: 'audit_finding_decision', title: mt('Decidere sul rilievo: registro modifiche non aggiornato dopo il cambio di versione'), assigneeId: U.rinaldi, dueDate: '2026-05-15', systemId: SYS.analisi, engagementId: an.id, findingId: obs.id, allowedActions: [], createdAt: '2026-04-24T15:00:00.000Z', consequenceIfIgnored: mt('Oltre il termine il rilievo compare in rosso e il CAIO ne è informato.') });
  startStep(an, 'follow_up', { id: ATASK.analisiFollowUp, createdAt: '2026-04-24T15:00:00.000Z', dueDate: '2026-05-22' });

  /* Verifica anticipata: effettività della sorveglianza su Selezione CV, dall'allarme */
  const early = [...incDb.actions.values()].find((a) => a.tenantId === ALFA && a.originId === PT.cv01 && isEarlyVerification(a));
  const cv = addEngagement({
    id: AU.engCv, tenantId: ALFA, code: 'VER-2026-002', systemId: SYS.selezioneCv, kind: 'oversight_effectiveness', origin: 'oversight_alarm', originRef: early?.id ?? null, leadAuditorId: U.elena,
    verificationType: 'first_party', windowFrom: '2026-12-07', windowTo: '2026-12-18', createdAt: '2026-12-01T10:00:00.000Z', createdBy: U.elena, criteria: criteriaFor(SYS.selezioneCv, 'oversight_effectiveness'),
    declarations: [{ userId: U.elena, otherLinks: 'nessuno', competence: 'adequate', competenceNote: null, dataAccessTitle: 'internal_designation', dataAccessReference: mt('Designazione interna del 1 dicembre 2026'), dataAccessDatedAt: '2026-12-01', autoCheck: [], outcome: 'independent', declaredAt: '2026-12-01T11:00:00.000Z', hasOtherLinks: false, assessment: null }],
  });
  cv.history.push(
    { occurredAt: '2026-12-01T10:00:00.000Z', actorName: name(U.elena), action: 'audit.engagement_created', summary: `${mt('Verifica anticipata avviata dall’allarme della sorveglianza umana')}${early ? mt(' (azione {code})', { code: early.code }) : ''}`, rationale: null },
    { occurredAt: '2026-12-01T11:00:00.000Z', actorName: name(U.elena), action: 'audit.independence_declared', summary: mt('Indipendenza dichiarata: nessun coinvolgimento trovato negli ultimi 24 mesi'), rationale: null },
  );
  startStep(cv, 'criteria', { id: ATASK.cvCriteria, createdAt: '2026-12-02T09:00:00.000Z', dueDate: '2026-12-16' });

  /* Piano 2027 in bozza (Alfa) */
  const plan = generatePlan(ALFA, 2027, U.elena, '2026-12-01T09:00:00.000Z', AU.plan2027);
  plan.proposeTaskId = makeTask({ id: ATASK.propose, tenantId: ALFA, category: 'audit_plan', title: mt('Completare la proposta del piano 2027: trimestri, verificatori, risorse'), summaryTitle: mt('Completare la proposta del piano delle verifiche 2027'), assigneeId: U.elena, dueDate: '2026-12-22', planId: plan.id, createdAt: '2026-12-01T09:00:00.000Z' });
  const cvItem = plan.items.find((i) => i.systemId === SYS.selezioneCv);
  if (cvItem) cvItem.engagementId = cv.id;
  cv.planId = null;

  /* Beta: presidio spento, piano con il canarino */
  const beta = generatePlan(BETA, 2027, '20000000-0000-4000-8000-000000000106', '2026-12-01T09:00:00.000Z', AU.planBeta);
  beta.history.push({ occurredAt: '2026-12-01T09:00:00.000Z', actorName: null, action: 'audit_plan.note', summary: 'Piano di prova CANARY-BETA-91d2', rationale: null });
  refreshAuditTasks();
}

/* Collegamenti con gli altri presidi */
// sorv-0.3.1 / audit-0.5.0 (T-192): chi conduce o è in squadra (non escluso) di una verifica aperta, sospesa o pianificata
ovHooks.auditTeamOf = (tenantId, systemId, userId) => {
  if (!isOn(tenantId)) return null;
  const e = [...auDb.engagements.values()].find((x) => x.tenantId === tenantId && x.systemId === systemId && !['closed', 'cancelled'].includes(x.status)
    && (x.leadAuditorId === userId || (x.teamIds.includes(userId) && !(x.excludedIds ?? []).includes(userId))));
  if (e) {
    // audit-0.6.0 (T-198): chi ha messo la persona in squadra, quando, e come si scioglie il blocco
    const m = e.teamMeta?.[userId];
    const lead = e.leadAuditorId === userId;
    return {
      engagementId: e.id, engagementCode: e.code, planned: false, lead,
      membership: lead ? null : { addedById: m?.addedBy ?? e.createdBy, addedByName: name(m?.addedBy ?? e.createdBy), addedAt: m?.addedAt ?? e.createdAt, acceptance: isPendingMember(e, userId) ? 'pending' : 'accepted' },
      howToResolve: lead
        ? mt('Il blocco si scioglie quando la verifica si chiude.')
        : isPendingMember(e, userId)
          ? mt('Il blocco si scioglie quando la verifica si chiude, se la persona rifiuta l’invito prima del lavoro sul campo, oppure se il CAIO non in conflitto (altrimenti il vertice) la toglie dalla squadra con una motivazione.')
          : mt('Il blocco si scioglie quando la verifica si chiude, oppure se il CAIO non in conflitto (altrimenti il vertice) toglie la persona dalla squadra con una motivazione.'),
      duty: 'operational',
    };
  }
  const planned = [...auDb.plans.values()].some((p) => p.tenantId === tenantId && p.status === 'approved' && p.items.some((i) => i.systemId === systemId && i.leadAuditorId === userId && !i.engagementId));
  return planned ? { engagementId: null, engagementCode: null, planned: true } : null;
};
ovHooks.engagementForAction = (actionId, tenantId) => (isOn(tenantId) ? [...auDb.engagements.values()].find((e) => e.originRef === actionId && e.status !== 'cancelled')?.id ?? null : null);
actionHooks.detail.push((a: Json) => {
  if (!isOn(a.tenantId)) return {};
  if (a.originType === 'audit_finding') return { auditFindingId: a.id, auditEngagementId: a.originId };
  if (isEarlyVerification(a)) {
    const e = [...auDb.engagements.values()].find((x) => x.originRef === a.id && x.status !== 'cancelled');
    return e ? { auditEngagementId: e.id } : {};
  }
  return {};
});
actionHooks.auditOn = isOn;
actionHooks.findingRecurrent = (a: Json) => {
  const f = auDb.findings.get(a.id);
  if (!f) return null;
  f.recurrent = true;
  f.recurrenceCount = (f.recurrenceCount ?? 0) + 1;
  return GRADE_TERM[f.grade] ?? 30;
};
actionHooks.afterRecurrent = (a: Json, rationale: string, actorId: string) => {
  const f = auDb.findings.get(a.id);
  if (f && (f.recurrenceCount ?? 0) >= RECURRENCE_ESCALATION && !f.recurrenceEscalatedAt) escalateRecurrence(f, f.recurrenceCount ?? 0, rationale, actorId);
};
actionHooks.nextStep.push((a: Json, u: Json) => {
  if (!isOn(a.tenantId)) return null;
  if (a.originType === 'audit_finding' && ['awaiting_decision', 'not_pertinent'].includes(a.status)) {
    const f = auDb.findings.get(a.id);
    const e = f ? auDb.engagements.get(f.engagementId) : undefined;
    if (!f || !e) return null;
    const ns = findingNextStep(u, f, e);
    return { heading: ns.heading, sentence: ns.sentence, primaryAction: ns.primaryAction ? { kind: 'open_finding', label: ns.primaryAction.label, taskId: null } : null };
  }
  if (isEarlyVerification(a) && a.status === 'open' && a.ownerId === u.id) {
    const e = [...auDb.engagements.values()].find((x) => x.originRef === a.id && x.status !== 'cancelled');
    if (e) return { heading: mt('Questa verifica si svolge in «Verifiche indipendenti»'), sentence: mt('È la verifica {code}: quando emetti il rapporto l’azione risulta eseguita, con il rapporto come prova.', { code: e.code }), primaryAction: { kind: 'open_engagement', label: mt('Apri la verifica'), taskId: null } };
  }
  return null;
});

seed();
onReset.push(seed);

/* ---------- audit-0.4.0 (T-189): coinvolgimenti a due persone, passaggio di chi conduce, ricorrenze ---------- */

const activeTenantUsers = (tid: string) => tenantUsers(tid).filter((x) => isActiveUser(x.id));
const INVOLVEMENT_PROPOSERS = ['caio', 'compliance'];
/** Chi decide sui rilievi di un impiego: il responsabile (se attivo e non auditor/vertice), altrimenti il primo CAIO attivo. */
function deciderFor(tid: string, systemId: string): string | null {
  const owner = userById(sysOwner(systemId));
  if (owner && isActiveUser(owner.id) && !['auditor', 'board'].includes(owner.role)) return owner.id;
  return activeTenantUsers(tid).find((x) => x.role === 'caio')?.id ?? null;
}
/** Parti verificate di un impiego (come il backend): responsabile; con una verifica aperta o pianificata anche chi decide, chi esegue le azioni aperte dei rilievi e chi deve rispondere alle richieste di prove. */
export function verifiedPartiesOf(tid: string, systemId: string): Set<string> {
  const out = new Set<string>();
  const owner = sysOwner(systemId);
  if (owner) out.add(owner);
  const open = engagementsOf(tid).filter((e) => e.systemId === systemId && !['closed', 'cancelled'].includes(e.status));
  const planned = [...auDb.plans.values()].some((p) => p.tenantId === tid && p.status !== 'closed' && p.items.some((i) => i.systemId === systemId && !i.engagementId));
  if (open.length || planned) {
    const d = deciderFor(tid, systemId);
    if (d) out.add(d);
  }
  for (const e of open) {
    for (const f of findingsOf(e)) {
      const a = incDb.actions.get(f.id);
      if (a?.ownerId && ['awaiting_decision', 'open', 'declared_done', 'under_review'].includes(a.status)) out.add(a.ownerId);
    }
    for (const r of e.requests) if (r.status === 'open' && r.assigneeId) out.add(r.assigneeId);
  }
  return out;
}
/** Chi conferma o respinge: un CAIO non in conflitto con l'impiego, altrimenti il vertice; mai chi propone né la persona interessata. */
function confirmersOf(x: Pick<Involvement, 'tenantId' | 'systemId' | 'userId'>, proposerId: string | null): User[] {
  const parties = verifiedPartiesOf(x.tenantId, x.systemId);
  const okU = (u: User) => u.id !== x.userId && u.id !== proposerId && !parties.has(u.id);
  const caio = activeTenantUsers(x.tenantId).filter((u) => u.role === 'caio' && okU(u));
  return caio.length ? caio : activeTenantUsers(x.tenantId).filter((u) => u.role === 'board' && okU(u));
}
const proposerOf = (x: Involvement) => (invPending(x) === 'record' ? x.recordedBy : invPending(x) === 'revocation' ? x.revocationRequestedBy ?? null : null);
const personList = (us: User[]) => us.map((u) => ({ id: u.id, name: u.name, role: u.role }));
const sodAud5 = (message: string, details: Record<string, unknown> = {}) => fail(403, 'SEGREGATION_OF_DUTIES', message, { rule: 'SoD-AUD-5', ...details });

export function involvementView(x: Involvement, u: User) {
  const pending = invPending(x);
  const confirmers = pending ? confirmersOf(x, proposerOf(x)) : [];
  const st = invStatus(x);
  const parties = verifiedPartiesOf(x.tenantId, x.systemId);
  return {
    id: x.id, systemId: x.systemId, systemName: sysName(x.systemId), systemShortName: shortOfName(sysName(x.systemId)), userId: x.userId, userName: name(x.userId), kind: x.kind, kindLabel: INVOLVEMENT_KIND_LABEL[x.kind] ?? x.kind,
    label: x.label, occurredOn: x.date, recordedBy: x.recordedBy, recordedByName: name(x.recordedBy), registeredByName: name(x.recordedBy),
    proposedByName: x.selfDeclared ? null : name(x.recordedBy), confirmedByName: st === 'confirmed' && x.decidedBy ? name(x.decidedBy) : null,
    recordedAt: x.recordedAt, status: st, selfDeclared: !!x.selfDeclared, counts: invCounts(x),
    decidedBy: x.decidedBy ?? null, decidedByName: name(x.decidedBy), decidedAt: x.decidedAt ?? null, decisionReason: x.decisionReason ?? null,
    subjectNote: x.subjectNote ?? null, subjectNoteAt: x.subjectNoteAt ?? null,
    revocationRequest: x.revocationRequestedBy && !x.revokedAt ? { requestedBy: x.revocationRequestedBy, requestedByName: name(x.revocationRequestedBy), requestedAt: x.revocationRequestedAt ?? null, reason: x.revocationRequestReason ?? null } : null,
    revokedAt: x.revokedAt, revokedBy: x.revokedBy, revokedByName: name(x.revokedBy), revocationReason: x.revocationReason,
    pending, confirmers: personList(confirmers),
    canRevoke: INVOLVEMENT_PROPOSERS.includes(u.role) && !parties.has(u.id) && u.id !== x.userId && st === 'confirmed' && !x.revokedAt && !x.revocationRequestedBy,
    canDecide: !!pending && confirmers.some((c) => c.id === u.id),
    canObserve: x.userId === u.id && !x.subjectNote,
  };
}

/** Un coinvolgimento che diventa effettivo: ogni verifica aperta prima del rapporto in cui la persona è in squadra torna all'indipendenza e chi valuta deve escluderla. */
function involvementTakesEffect(tid: string, systemId: string, userId: string, why: string, actor: string): string[] {
  const hit = engagementsOf(tid).filter((e) => e.systemId === systemId && !['closed', 'cancelled'].includes(e.status) && !e.reportIssuedAt && isTeam(e, userId));
  const who = name(userId);
  for (const e of hit) {
    const was = e.status;
    if (e.status !== 'independence') {
      closeTask(e.stepTaskId, 'returned_to_independence');
      startStep(e, 'independence');
    }
    const assessors = assessorsOf(e, userId);
    const key = `audit_independence_conflict:${e.id}:${userId}`;
    if (assessors.length && ![...db.tasks.values()].some((t) => t.detail.status === 'open' && t.detail.resolves === key)) {
      makeTask({
        tenantId: e.tenantId, category: 'audit_independence_assessment', title: mt('Escludere {who} dalla verifica {code}: risulta un coinvolgimento con l’impiego', { who, code: e.code }), summaryTitle: mt('Un conflitto da risolvere in una verifica'),
        assigneeId: assessors[0].id, dueDate: addBusinessDays(today(), 5), systemId: e.systemId, engagementId: e.id, resolves: key, allowedActions: [],
        consequenceIfIgnored: mt('Finché la persona resta in squadra la verifica non prosegue e non conta per la copertura.'),
        note: mt('{why}. Un conflitto del registro non si supera: la persona va esclusa (lo può fare anche chi conduce).', { why: cap(why) }),
      });
    }
    histE(e, actor, 'audit.independence_conflict_registered', mt('{who} risulta coinvolto con l’impiego: {why}{was}', { who, why, was: was !== 'independence' ? mt('. La verifica torna al passo «Indipendenza»') : '' }));
  }
  refreshAuditTasks();
  return hit.map((e) => e.code);
}

function involvementConfirmationTask(x: Involvement, target: 'record' | 'revocation', proposerId: string): User[] {
  const confirmers = confirmersOf(x, proposerId);
  const who = name(x.userId);
  const sys = sysName(x.systemId);
  if (!confirmers.length) return confirmers;
  makeTask({
    tenantId: x.tenantId, category: 'audit_involvement_confirmation',
    title: target === 'record' ? mt('Confermare o respingere il coinvolgimento proposto di {who} su {sys}', { who, sys }) : mt('Confermare o respingere la revoca del coinvolgimento di {who} su {sys}', { who, sys }),
    summaryTitle: target === 'record' ? mt('Un coinvolgimento proposto da confermare') : mt('Una revoca di coinvolgimento da confermare'),
    assigneeId: confirmers[0].id, dueDate: addBusinessDays(today(), 5), systemId: x.systemId, involvementId: x.id, resolves: `audit_involvement:${x.id}`, allowedActions: [],
    consequenceIfIgnored: target === 'record' ? mt('Finché non decidi il coinvolgimento non conta: la persona resta ammessa a verificare l’impiego.') : mt('Finché non decidi il coinvolgimento resta valido: la persona non può verificare l’impiego.'),
    note: mt('{target} da {proposerId}: {kind} («{label}»). Decide una seconda persona: mai chi propone, chi risponde dell’impiego o chi ne è interessato.', { target: target === 'record' ? 'Proposto' : mt('Revoca chiesta'), proposerId: name(proposerId), kind: INVOLVEMENT_KIND_LABEL[x.kind] ?? x.kind, label: x.label }),
    facts: [{ label: mt('Persona'), value: who ?? '—' }, { label: mt('Impiego'), value: sys ?? '—' }, { label: mt('Coinvolgimento'), value: mt('{kind}, il {date}', { kind: INVOLVEMENT_KIND_LABEL[x.kind] ?? x.kind, date: fmtDay(x.date) }) }],
  });
  return confirmers;
}
/** Voce nel registro dell'impiego (gli eventi dei coinvolgimenti non hanno una verifica). */
function involvementEvent(x: Involvement, actor: string, action: string, summary: string, rationale: string | null) {
  const s = db.systems.get(x.systemId);
  if (!s) return;
  const who = userById(actor);
  db.seq += 1;
  s.audit.unshift({
    id: newId(), seq: db.seq, occurredAt: nowIso(), actorId: who?.id ?? null, actorName: who?.name ?? null, actorRole: who?.role ?? null, authMethod: 'demo',
    action, entityType: 'audit_involvement', entityId: x.id, systemId: x.systemId, summary, technicalSummary: summary, codes: [], rationale, before: null, after: null,
  });
}
/** audit-0.5.0 (§V.18 punto 11): tetto ai coinvolgimenti dichiarati da sé ancora attivi. */
export const SELF_DECLARATION_MAX = 30;
function pendingLimitFail(tid: string, proposerId: string, userId: string): Response | null {
  const all = auDb.involvements.filter((x) => x.tenantId === tid);
  const mine = all.filter((x) => (invStatus(x) === 'proposed' && x.recordedBy === proposerId) || (invPending(x) === 'revocation' && x.revocationRequestedBy === proposerId)).length;
  const theirs = all.filter((x) => x.userId === userId && invPending(x) !== null).length;
  if (mine >= INVOLVEMENT_PENDING_LIMIT) return fail(409, 'INVOLVEMENT_PENDING_LIMIT', mt('Hai già {v} proposte o revoche in attesa di conferma: aspetta che una seconda persona decida', { v: INVOLVEMENT_PENDING_LIMIT }), { limit: INVOLVEMENT_PENDING_LIMIT });
  if (theirs >= INVOLVEMENT_PENDING_LIMIT) return fail(409, 'INVOLVEMENT_PENDING_LIMIT', mt('Su questa persona ci sono già {v} proposte o revoche in attesa di conferma', { v: INVOLVEMENT_PENDING_LIMIT }), { limit: INVOLVEMENT_PENDING_LIMIT });
  return null;
}

/** A chi passa la verifica quando chi conduce esce: un membro già indipendente (o ammesso), poi un altro auditor attivo senza coinvolgimenti. */
function successorLead(e: Engagement, outId: string): User | null {
  const owner = sysOwner(e.systemId);
  const okU = (x: User) => {
    if (x.id === outId || x.role !== 'auditor' || !isActiveUser(x.id) || x.id === owner) return false;
    if (involvementsOf(e.tenantId, x.id, e.systemId).length) return false;
    const st = stateOf(e, x.id);
    if (st === 'excluded' || st === 'not_independent') return false;
    return !everMember(e, x.id) || e.teamIds.includes(x.id);
  };
  const team = e.teamIds.map((id) => userById(id)).filter((x): x is User => !!x && okU(x) && ['independent', 'admitted'].includes(stateOf(e, x.id)));
  if (team.length) return team[0];
  return auditorsOf(e.tenantId).find((x) => okU(x)) ?? null;
}
function handOverLead(e: Engagement, to: User, why: string, actor: string) {
  const from = e.leadAuditorId;
  e.teamIds = e.teamIds.filter((x) => x !== to.id);
  e.leadAuditorId = to.id;
  const declared = ['independent', 'admitted'].includes(stateOf(e, to.id));
  const t = e.stepTaskId ? db.tasks.get(e.stepTaskId) : undefined;
  let back = false;
  if (!declared && !e.reportIssuedAt && e.status !== 'independence') {
    closeTask(e.stepTaskId, 'returned_to_independence');
    startStep(e, 'independence');
    back = true;
  } else if (t && t.detail.status === 'open' && t.detail.assigneeId !== to.id) {
    Object.assign(t.detail, { assigneeId: to.id, assigneeName: to.name });
  }
  for (const o of db.tasks.values()) {
    if (o.detail.status !== 'open' || o.detail.assigneeId !== from || o.detail.category !== 'audit_pertinence_review' || o.detail.auditEngagementId !== e.id) continue;
    const f = o.detail.auditFindingId ? auDb.findings.get(o.detail.auditFindingId) : undefined;
    if (!f?.pertinence || f.pertinence.proposedBy === to.id) continue;
    f.pertinence.reviewerId = to.id;
    Object.assign(o.detail, { assigneeId: to.id, assigneeName: to.name });
  }
  histE(e, actor, 'audit.lead_handed_over', mt('La verifica passa a {to}: {why}{back}', { to: to.name, why, back: back ? mt('. Prima di continuare dichiara la propria indipendenza (si torna al passo «Indipendenza»)') : '' }));
}

/** T-185: se sul rilievo solo il vertice può accettare il rischio, il vertice riceve l'attività (come il backend). */
function syncRiskAcceptanceTasks() {
  for (const f of auDb.findings.values()) {
    const key = `audit_risk:${f.id}`;
    const open = [...db.tasks.values()].filter((t) => t.detail.status === 'open' && t.detail.resolves === key);
    const a = incDb.actions.get(f.id);
    const acceptors = f.state === 'issued' && a?.status === 'awaiting_decision' && f.pertinence?.status !== 'pending' && !f.isLegalBreach ? riskAcceptorsOf(f).filter((x) => isActiveUser(x.id)) : [];
    const should = acceptors.length > 0 && acceptors.every((x) => x.role === 'board');
    if (!should) {
      for (const t of open) closeTask(t.detail.id, 'finding_decided_or_not_needed');
      continue;
    }
    const keep = open.find((t) => acceptors.some((x) => x.id === t.detail.assigneeId));
    for (const t of open) if (t !== keep) closeTask(t.detail.id, 'reassigned');
    if (keep) continue;
    const e = auDb.engagements.get(f.engagementId)!;
    makeTask({
      tenantId: f.tenantId, category: 'audit_risk_acceptance', title: mt('Valutare se accettare il rischio sul rilievo: {title}', { title: lower(f.title) }), summaryTitle: mt('Un rilievo su cui solo il vertice può accettare il rischio'),
      assigneeId: acceptors[0].id, dueDate: f.decisionDueDate ?? addBusinessDays(today(), 15), systemId: e.systemId, engagementId: e.id, findingId: f.id, resolves: key, allowedActions: [],
      consequenceIfIgnored: mt('Se non accetti il rischio, il responsabile decide come correggere il rilievo o ne propone la non pertinenza.'),
      note: mt('Nessun CAIO può accettare il rischio su questo rilievo (risponde dell’impiego, decide sul rilievo o è in squadra): l’accettazione, se serve, spetta al vertice. Lo deve comunque decidere {ownerId}.', { ownerId: name(a?.ownerId) ?? mt('chi è responsabile') }),
      facts: [{ label: mt('Grado'), value: GRADE_LABEL[f.grade] }, { label: mt('Fatto'), value: f.fact.slice(0, 500) }],
    });
  }
}

/** Residuo T-186: alla terza ricorrenza il rilievo sale al CAIO non in conflitto, altrimenti al vertice. */
export const RECURRENCE_ESCALATION = 3;
function escalateRecurrence(f: Finding, count: number, rationale: string, actor: string) {
  if (f.recurrenceEscalatedAt) return;
  const e = auDb.engagements.get(f.engagementId)!;
  const a = incDb.actions.get(f.id);
  const owner = sysOwner(e.systemId);
  const okU = (x: User) => x.id !== owner && x.id !== a?.ownerId && x.id !== a?.verifierId && !everMember(e, x.id);
  const caio = activeTenantUsers(f.tenantId).filter((x) => x.role === 'caio' && okU(x));
  const to = caio.length ? caio : activeTenantUsers(f.tenantId).filter((x) => x.role === 'board' && okU(x));
  f.recurrenceEscalatedAt = nowIso();
  const who = to[0];
  if (who) {
    makeTask({
      tenantId: f.tenantId, category: 'audit_recurrence_escalation', title: mt('Il rilievo si è ripresentato {count} volte: decidere come intervenire — {title}', { count, title: lower(f.title) }), summaryTitle: mt('Un rilievo ricorrente da prendere in carico'),
      assigneeId: who.id, dueDate: addBusinessDays(today(), 10), systemId: e.systemId, engagementId: e.id, findingId: f.id, resolves: `audit_recurrence:${f.id}`,
      consequenceIfIgnored: mt('Il problema continua a ripresentarsi: la correzione da sola non basta.'),
      note: mt('La stessa correzione non tiene: {count} ricorrenze. Scrivi che cosa decidi (per esempio una nuova causa da cercare, un cambio di responsabile, la sospensione dell’impiego): la motivazione resta nella storia.', { count }),
      facts: [{ label: mt('Ricorrenze'), value: String(count), raw: String(count) }, { label: mt('Grado'), value: GRADE_LABEL[f.grade] }, { label: mt('Responsabile dell’azione'), value: name(a?.ownerId) ?? '—' }],
    });
  }
  auditActionChanged(f.id, actor, 'finding.recurrence_escalated', `${mt('{code}: si è ripresentato {count} volte, sale', { code: a?.code ?? mt('Rilievo'), count })} ${who ? mt('a {name} ({role})', { name: who.name, role: who.role === 'board' ? mt('organo di vertice') : 'CAIO' }) : mt('al CAIO e al vertice, ma nessuno è ammesso a prenderlo in carico')}`, rationale);
}

/** T-191: una persona disattivata esce dalle verifiche: se conduceva, la verifica passa a un altro auditor (o si annulla). */
userDisabledHooks.push((userId, actorId) => {
  for (const e of auDb.engagements.values()) {
    if (['closed', 'cancelled'].includes(e.status) || !isOn(e.tenantId)) continue;
    // la squadra esclude chi è stato disattivato prima di dichiarare (come il backend)
    if (e.teamIds.includes(userId) && !e.declarations.some((d) => d.userId === userId)) {
      e.teamIds = e.teamIds.filter((x) => x !== userId);
      e.excludedIds = [...(e.excludedIds ?? []), userId];
    }
    if (e.leadAuditorId !== userId || e.reportIssuedAt) continue;
    // T-189 / T-193 (audit-0.5.0): passa a un altro auditor indipendente; se non c'è nessuno si sospende (mai annullata d'ufficio)
    leadOut(e, userId, mt('{userId}, che conduceva, è disattivato', { userId: name(userId) }), actorId);
  }
  // conferme dei coinvolgimenti affidate a chi è disattivato
  for (const t of db.tasks.values()) {
    const d = t.detail;
    if (d.status !== 'open' || d.assigneeId !== userId || d.category !== 'audit_involvement_confirmation') continue;
    const x = auDb.involvements.find((i) => i.id === d.auditInvolvementId);
    if (!x || !invPending(x)) continue;
    const to = confirmersOf(x, proposerOf(x))[0];
    if (to) {
      Object.assign(d, { assigneeId: to.id, assigneeName: to.name });
      involvementEvent(x, actorId, 'audit.involvement_confirmer_recomputed', mt('Conferma del coinvolgimento affidata a {to}: {userId} è disattivato', { to: to.name, userId: name(userId) }), null);
    } else {
      involvementEvent(x, actorId, 'audit.involvement_confirmer_missing', mt('Conferma del coinvolgimento: {userId} è disattivato e non c’è nessuna persona ammessa (né un CAIO senza conflitti né un membro del vertice)', { userId: name(userId) }), null);
    }
  }
  refreshAuditTasks();
});

/** auth-0.1.6 / audit-0.5.0: chi conduceva torna attivo → le verifiche sospese per lui riprendono dallo stesso passo. */
userEnabledHooks.push((userId, actorId) => {
  for (const e of auDb.engagements.values()) {
    if (e.status !== 'suspended' || e.suspension?.leadId !== userId || !isOn(e.tenantId)) continue;
    if ((e.excludedIds ?? []).includes(userId)) {
      const to = successorLead(e, userId);
      if (to) resumeEngagement(e, actorId, to);
      continue;
    }
    resumeEngagement(e, actorId, null);
  }
  refreshAuditTasks();
});

/* ---------- Rotte ---------- */

function guard(request: Request): User | Response {
  const u = requestUser(request);
  if (!u) return unauthorized();
  if (!isOn(u.tenantId)) return fail(409, 'MODULE_INACTIVE', mt('Il presidio Verifiche indipendenti non è attivo'), { module: MODULE });
  return u;
}
function planFor(u: User, id: string): Plan | Response {
  const p = auDb.plans.get(id);
  if (!p || p.tenantId !== u.tenantId) return notFound();
  if (![...FULL_READERS, 'board'].includes(u.role)) return forbidden(mt('Il piano delle verifiche non è disponibile per il tuo ruolo'));
  return p;
}
function engagementFor(u: User, id: string): Engagement | Response {
  const e = auDb.engagements.get(id);
  if (!e || e.tenantId !== u.tenantId) return notFound();
  if (['board', 'hr', 'procurement'].includes(u.role) && !isTeam(e, u.id) && !canSeeEngagement(u, e)) return forbidden(mt('Il dettaglio delle verifiche non è disponibile per il tuo ruolo: trovi il quadro in «Verifiche indipendenti»'));
  if (!canSeeEngagement(u, e)) return notFound();
  return e;
}
function findingFor(u: User, id: string): Finding | Response {
  const f = auDb.findings.get(id);
  if (!f || f.tenantId !== u.tenantId) return notFound();
  if (u.role === 'board' && !canSeeFinding(u, f)) return forbidden(mt('Il dettaglio dei rilievi non è disponibile per il tuo ruolo'));
  if (!canSeeFinding(u, f)) return notFound();
  return f;
}
const SERVER_FIELDS = ['countable', 'coverage', 'priorityScore', 'autoCheck', 'outcome', 'computedRank', 'inAchievableSet'];
const serverOwned = (b: Json) => {
  const x = SERVER_FIELDS.find((k) => k in b);
  return x ? badField(x, mt('Il campo {v} lo calcola il server', { v: x })) : null;
};

/** Verifica annullata prima del rapporto: non conta, le attività si chiudono, la riga del piano torna libera. */
function cancelEngagement(e: Engagement, actor: string, reason: string) {
  for (const t of db.tasks.values()) {
    if (t.detail.status === 'open' && t.detail.auditEngagementId === e.id && !t.detail.auditFindingId) closeTask(t.detail.id, 'engagement_cancelled');
  }
  for (const r of e.requests.filter((x) => x.status === 'open')) {
    r.status = 'cancelled';
    closeTask(r.taskId, 'engagement_cancelled');
  }
  const item = e.planItemId ? [...auDb.plans.values()].flatMap((p) => p.items).find((i) => i.id === e.planItemId) : undefined;
  if (item) item.engagementId = null;
  Object.assign(e, { status: 'cancelled', stepTaskId: null, closedAt: nowIso(), planItemId: null });
  // T-189: la verifica anticipata chiesta dalla Sorveglianza torna «da fare» (a un auditor indipendente, se c'è)
  const early = e.originRef ? incDb.actions.get(e.originRef) : undefined;
  let earlyNote = '';
  if (early && early.status === 'open') {
    const lead = e.leadAuditorId;
    const keep = !!early.ownerId && early.ownerId !== lead && isActiveUser(early.ownerId) && !involvementsOf(e.tenantId, early.ownerId, e.systemId).length;
    const to = keep ? null : auditorsOf(e.tenantId).find((x) => x.id !== lead && isActiveUser(x.id) && x.id !== sysOwner(e.systemId) && !involvementsOf(e.tenantId, x.id, e.systemId).length);
    if (to && to.id !== early.ownerId) early.ownerId = to.id;
    earlyNote = `${mt('; la verifica anticipata {code} torna da fare', { code: early.code })}${to ? mt(' (la avvia {name})', { name: to.name }) : keep ? '' : mt(' (nessun auditor indipendente attivo: serve una persona)')}`;
    auditActionChanged(early.id, actor, 'action.early_verification_reopened', `${mt('{early}: la verifica {code} è annullata, la verifica anticipata torna da fare', { early: early.code, code: e.code })}${to ? mt('; la avvia {name}', { name: to.name }) : ''}`, reason);
  }
  histE(e, actor, 'audit.engagement_cancelled', mt('Verifica annullata: non conta per la copertura; si può avviarne un’altra con un altro verificatore{earlyNote}', { earlyNote }), reason);
}

/**
 * audit-0.5.0 (T-193): chi può annullare una verifica — un CAIO che non è parte verificata, mai in squadra e non conduce;
 * altrimenti il vertice. Mai il responsabile dell'impiego né un'altra parte verificata.
 */
function cancellersOf(e: Engagement): User[] {
  const parties = verifiedPartiesOf(e.tenantId, e.systemId);
  const okU = (x: User) => isActiveUser(x.id) && !parties.has(x.id) && !everMember(e, x.id) && x.id !== e.leadAuditorId;
  const caio = tenantUsers(e.tenantId).filter((x) => x.role === 'caio' && okU(x));
  return caio.length ? caio : tenantUsers(e.tenantId).filter((x) => x.role === 'board' && okU(x));
}
const SUSPEND_NEED = mt('un auditor attivo e indipendente dall’impiego che conduca la verifica');
/** T-193: senza un altro auditor indipendente la verifica si sospende (mai annullata d'ufficio): squadra, criteri, prove e rilievi restano. */
function suspendEngagement(e: Engagement, actor: string, reason: string) {
  const from = e.status;
  closeTask(e.stepTaskId, 'suspended');
  e.stepTaskId = null;
  e.suspension = { at: nowIso(), from, reason, need: SUSPEND_NEED, leadId: e.leadAuditorId };
  e.status = 'suspended';
  const who = cancellersOf(e);
  if (who.length) {
    makeTask({
      tenantId: e.tenantId, kind: 'decision', category: 'audit_engagement_suspended', title: mt('Verifica {code} sospesa: manca chi la conduce', { code: e.code }), summaryTitle: mt('Una verifica indipendente è sospesa'),
      assigneeId: who[0].id, dueDate: addBusinessDays(today(), 15), systemId: e.systemId, engagementId: e.id, resolves: `audit_suspended:${e.id}`, allowedActions: [],
      note: mt('{reason}. La verifica riprende da sola quando torna chi conduceva o c’è un altro auditor indipendente. Se non serve più, puoi annullarla con una motivazione.', { reason }),
      consequenceIfIgnored: mt('Finché resta sospesa la verifica non conta per la copertura, ma nessuna scadenza corre.'),
    });
  }
  histE(e, actor, 'audit.engagement_suspended', mt('Verifica sospesa al passo «{from}»: manca chi la conduce. Squadra, criteri, prove e rilievi restano', { from: STEPS.find(([k]) => k === from)?.[1] ?? from }), reason);
}
/** T-193: riprende dallo stesso passo quando chi conduceva torna attivo o c'è un altro auditor indipendente. */
function resumeEngagement(e: Engagement, actor: string, to: User | null) {
  const s = e.suspension;
  if (!s || e.status !== 'suspended') return;
  for (const t of db.tasks.values()) if (t.detail.status === 'open' && t.detail.resolves === `audit_suspended:${e.id}`) closeTask(t.detail.id, 'resumed');
  e.suspension = null;
  let from = s.from;
  if (to && to.id !== e.leadAuditorId) {
    e.excludedIds = [...new Set([...(e.excludedIds ?? []), e.leadAuditorId])];
    e.teamIds = e.teamIds.filter((x) => x !== to.id);
    e.leadAuditorId = to.id;
    // un verificatore nuovo che non ha dichiarato riparte da «Indipendenza»
    if (!['independent', 'admitted'].includes(stateOf(e, to.id)) && !e.reportIssuedAt) from = 'independence';
  }
  startStep(e, from);
  histE(e, actor, 'audit.engagement_resumed', `${mt('La verifica riprende dal passo «{step}»', { step: STEPS.find(([k]) => k === from)?.[1] ?? from })}${to ? mt(': la conduce {name}', { name: to.name }) : ''}`);
}
/** Lead uscito: passa a un altro auditor indipendente; se non c'è nessuno, la verifica si sospende. */
function leadOut(e: Engagement, outId: string, why: string, actor: string) {
  const to = successorLead(e, outId);
  if (to) handOverLead(e, to, why, actor);
  else suspendEngagement(e, actor, mt('{why} e non c’è un altro auditor indipendente attivo', { why: cap(why) }));
}

function createEngagement(u: User, b: Json): Response {
  // audit-0.3.0: un'origine sola (riga del piano, verifica anticipata o impiego); il campo in più è quello segnalato
  const origins = ['planItemId', 'originRef', 'systemId'].filter((k) => b[k] !== undefined && b[k] !== null);
  if (origins.length > 1) return badField(origins[1], mt('Indica una sola origine: la riga del piano, la verifica anticipata o l’impiego'));
  if (origins.length === 0) return badField('systemId', mt('Indica da dove nasce la verifica: la riga del piano, la verifica anticipata o l’impiego'));
  if (b.kind !== undefined && !b.systemId) return badField('kind', mt('Il tipo di verifica si sceglie solo per una verifica su richiesta su un impiego'));
  let systemId: string | null = null;
  let plan: Plan | null = null;
  let item: PlanItem | null = null;
  let kind = 'standard';
  let origin = 'request';
  let originRef: string | null = null;
  if (b.planItemId) {
    plan = [...auDb.plans.values()].find((p) => p.tenantId === u.tenantId && p.items.some((i) => i.id === b.planItemId)) ?? null;
    item = plan?.items.find((i) => i.id === b.planItemId) ?? null;
    if (!plan || !item) return badField('planItemId', mt('Riga del piano non valida'));
    if (plan.status !== 'approved') return fail(409, 'PLAN_NOT_APPROVED', mt('Le verifiche del piano partono dopo l’approvazione del vertice'));
    if (item.engagementId) return fail(409, 'ENGAGEMENT_EXISTS', mt('Per questa riga del piano c’è già una verifica'), { engagementId: item.engagementId });
    systemId = item.systemId;
    origin = 'plan';
  } else if (b.originRef) {
    const a = incDb.actions.get(String(b.originRef));
    if (!a || a.tenantId !== u.tenantId || !isEarlyVerification(a)) return badField('originRef', mt('Verifica anticipata non valida'));
    if (engagementsOf(u.tenantId).some((e) => e.originRef === a.id && e.status !== 'cancelled')) return fail(409, 'ENGAGEMENT_EXISTS', mt('Questa verifica anticipata è già avviata'));
    if (a.status !== 'open') return fail(409, 'ORIGIN_CLOSED', mt('La verifica anticipata non è più da fare'));
    systemId = a.systemId;
    kind = 'oversight_effectiveness';
    origin = 'oversight_alarm';
    originRef = a.id;
  } else {
    if (typeof b.systemId !== 'string' || db.systems.get(b.systemId)?.tenantId !== u.tenantId) return badField('systemId', mt('Impiego non valido'));
    systemId = b.systemId;
    if (b.kind === 'oversight_effectiveness') kind = 'oversight_effectiveness';
  }
  const lead = typeof b.leadAuditorId === 'string' ? b.leadAuditorId : item?.leadAuditorId ?? u.id;
  const leadUser = userById(lead);
  if (!leadUser || leadUser.tenantId !== u.tenantId) return badField('leadAuditorId', mt('Verificatore non valido'));
  const c = involvementsOf(u.tenantId, lead, systemId!);
  if (c.length) return conflictFail(lead, systemId!, c, true);
  if (leadUser.role !== 'auditor') return badField('leadAuditorId', mt('Conduce la verifica un auditor (anche esterno, con il ruolo di auditor)'));
  if (!isDay(b.windowFrom) || !isDay(b.windowTo)) return badField('windowFrom', mt('Indica la finestra del lavoro sul campo (dal… al…)'));
  if (b.windowTo < b.windowFrom) return badField('windowTo', mt('La fine della finestra non può precedere l’inizio'));
  if (b.windowFrom < today()) return badField('windowFrom', mt('La finestra non può iniziare nel passato'));
  if (b.windowTo > addDays(b.windowFrom, MAX_WINDOW_DAYS)) return badField('windowTo', mt('La finestra del lavoro sul campo dura al più un anno'));
  const type = typeof b.verificationType === 'string' ? b.verificationType : item?.verificationType ?? 'first_party';
  if (!TYPE_LABEL[type]) return badField('verificationType', mt('Tipo di verifica non valido'));
  const e = addEngagement({
    id: newId(), tenantId: u.tenantId, code: nextCode(u.tenantId), systemId: systemId!, kind, origin, originRef, leadAuditorId: lead, verificationType: type,
    windowFrom: b.windowFrom, windowTo: b.windowTo, createdAt: nowIso(), createdBy: u.id, planId: plan?.id ?? null, planItemId: item?.id ?? null, criteria: criteriaFor(systemId!, kind),
  });
  if (item) item.engagementId = e.id;
  histE(e, u.id, 'audit.engagement_created', `Verifica avviata ${ORIGIN_LABEL[origin]}: ${KIND_LABEL[kind]}, conduce ${leadUser.name}`);
  startStep(e, 'independence');
  return ok({ engagement: engagementView(e, u), workflowId: `wf-au-${e.id}` }, 201);
}

export const auditHandlers = [
  http.get(`${API}/audit/overview`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (['hr', 'procurement'].includes(u.role)) return forbidden();
    return ok(overviewView(u));
  }),

  http.get(`${API}/audit/plans`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (![...FULL_READERS, 'board'].includes(u.role)) return forbidden();
    return ok([...auDb.plans.values()].filter((p) => p.tenantId === u.tenantId).map((p) => ({ id: p.id, year: p.year, status: p.status, coverage: coverageOf(p), gapDecision: p.gapDecision, approvalMode: p.approvalMode })));
  }),

  http.post(`${API}/audit/plans`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (u.role !== 'auditor') return forbidden(mt('Genera e propone il piano l’auditor'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['year']);
    if (ex) return ex;
    if (!Number.isInteger(b.year) || b.year > 2100) return badField('year', mt('Anno non valido'));
    if (b.year < Number(today().slice(0, 4))) return badField('year', mt('Il piano si prepara per l’anno in corso o per uno successivo'));
    if ([...auDb.plans.values()].some((p) => p.tenantId === u.tenantId && p.year === b.year)) return fail(409, 'PLAN_EXISTS', mt('Il piano {year} esiste già', { year: b.year }));
    const p = generatePlan(u.tenantId, b.year, u.id, nowIso());
    p.proposeTaskId = makeTask({ tenantId: u.tenantId, category: 'audit_plan', title: mt('Completare la proposta del piano {year}: trimestri, verificatori, risorse', { year: b.year }), assigneeId: u.id, dueDate: addBusinessDays(today(), 15), planId: p.id });
    return ok({ plan: planView(p, u), workflowId: `wf-ap-${p.id}` }, 201);
  }),

  http.get(`${API}/audit/plans/:id`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const p = planFor(u, String(params.id));
    if (p instanceof Response) return p;
    return ok(planView(p, u));
  }),

  http.patch(`${API}/audit/plans/:id/items/:itemId`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const p = planFor(u, String(params.id));
    if (p instanceof Response) return p;
    if (!planView(p, u).permissions.canEdit) return forbidden(mt('Modifica il piano l’auditor che lo propone, finché è in bozza'));
    const it = p.items.find((i) => i.id === params.itemId);
    if (!it) return notFound();
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const so = serverOwned(b);
    if (so) return so;
    const ex = extra(b, ['adoptedRank', 'overrideRationale', 'quarter', 'verificationType', 'leadAuditorId']);
    if (ex) return ex;
    if (b.quarter !== undefined && !['q1', 'q2', 'q3', 'q4'].includes(b.quarter)) return badField('quarter', mt('Trimestre non valido'));
    if (b.verificationType !== undefined && !TYPE_LABEL[b.verificationType]) return badField('verificationType', mt('Tipo di verifica non valido'));
    if (b.leadAuditorId !== undefined && b.leadAuditorId !== null) {
      const x = userById(b.leadAuditorId);
      if (!x || x.tenantId !== u.tenantId) return badField('leadAuditorId', mt('Verificatore non valido'));
      const c = involvementsOf(u.tenantId, x.id, it.systemId);
      if (c.length) return conflictFail(x.id, it.systemId, c, true);
      if (x.role !== 'auditor') return badField('leadAuditorId', mt('Conduce la verifica un auditor'));
    }
    if (b.adoptedRank !== undefined) {
      if (!Number.isInteger(b.adoptedRank) || b.adoptedRank < 1 || b.adoptedRank > p.items.length) return badField('adoptedRank', mt('Posizione non valida'));
      if (b.adoptedRank !== it.computedRank && !isText(b.overrideRationale, 10)) return badField('overrideRationale', mt('Spostare un impiego rispetto all’ordine calcolato richiede una motivazione (almeno 10 caratteri)'));
      const list = ordered(p).filter((x) => x.id !== it.id);
      list.splice(b.adoptedRank - 1, 0, it);
      list.forEach((x, i) => { x.adoptedRank = i + 1; });
      it.overrideRationale = b.adoptedRank !== it.computedRank ? String(b.overrideRationale).trim() : null;
      histP(p, u.id, 'audit_plan.item_moved', `${sysName(it.systemId)}: posizione ${it.computedRank} → ${b.adoptedRank}`, it.overrideRationale);
    }
    if (b.quarter !== undefined) it.quarter = b.quarter;
    if (b.verificationType !== undefined) it.verificationType = b.verificationType;
    if (b.leadAuditorId !== undefined) {
      it.leadAuditorId = b.leadAuditorId;
      it.leadNote = b.leadAuditorId ? null : mt('Verificatore da indicare');
    }
    if (b.quarter !== undefined || b.leadAuditorId !== undefined || b.verificationType !== undefined) histP(p, u.id, 'audit_plan.item_updated', `${sysName(it.systemId)}: ${[b.quarter ? `trimestre ${String(b.quarter).toUpperCase()}` : null, b.leadAuditorId !== undefined ? `verifica ${name(b.leadAuditorId) ?? mt('da indicare')}` : null, b.verificationType ? TYPE_LABEL[b.verificationType] : null].filter(Boolean).join(', ')}`);
    refreshAuditTasks();
    return ok(planView(p, u));
  }),

  // Il perimetro non si restringe: non c'è una rotta per togliere un impiego dal piano.
  http.delete(`${API}/audit/plans/:id/items/:itemId`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    return fail(405, 'PERIMETER_RESTRICTION_NOT_ALLOWED', mt('Tutti gli impieghi in esercizio restano nel piano: si può cambiare l’ordine, non il perimetro'));
  }),

  http.put(`${API}/audit/plans/:id/resources`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const p = planFor(u, String(params.id));
    if (p instanceof Response) return p;
    if (!planView(p, u).permissions.canEdit) return forbidden(mt('Indica le risorse l’auditor che propone il piano, finché è in bozza'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const so = serverOwned(b);
    if (so) return so;
    const ex = extra(b, ['internalDays', 'externalDays']);
    if (ex) return ex;
    for (const k of ['internalDays', 'externalDays']) if (!Number.isInteger(b[k]) || b[k] < 0 || b[k] > 2000) return badField(k, mt('Scrivi un numero intero di giornate, zero o più'));
    p.resources = { internalDays: b.internalDays, externalDays: b.externalDays };
    histP(p, u.id, 'audit_plan.resources_set', `Giornate disponibili: ${b.internalDays} interne, ${b.externalDays} esterne. ${coverageSentence(p)}`);
    refreshAuditTasks();
    return ok({ coverage: coverageOf(p), coverageSentence: coverageSentence(p), plan: planView(p, u) });
  }),

  http.post(`${API}/audit/engagements`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const so = serverOwned(b);
    if (so) return so;
    const ex = extra(b, ['planItemId', 'systemId', 'kind', 'originRef', 'leadAuditorId', 'verificationType', 'windowFrom', 'windowTo']);
    if (ex) return ex;
    // il CAIO governa il programma: non conduce verifiche (prima del controllo sul ruolo, per dirlo con il motivo giusto)
    if (u.role === 'caio' && (!b.leadAuditorId || b.leadAuditorId === u.id)) return conflictFail(u.id, String(b.systemId ?? ''), [{ key: 'role:caio', kind: 'governs_the_programme', source: 'role', act: mt('è il CAIO'), label: mt('governa il programma: il CAIO non verifica mai'), date: null, ref: null, contestable: false, contest: null }], true);
    if (u.role !== 'auditor') return forbidden(mt('Avvia le verifiche un auditor'));
    return createEngagement(u, b);
  }),

  http.get(`${API}/audit/engagements/:id`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = engagementFor(u, String(params.id));
    if (e instanceof Response) return e;
    return ok(engagementView(e, u));
  }),

  http.post(`${API}/audit/engagements/:id/team`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = engagementFor(u, String(params.id));
    if (e instanceof Response) return e;
    if (!engagementPermissions(u, e).canManageTeam) return forbidden(mt('La squadra la compone chi conduce la verifica, prima del lavoro sul campo'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['userId']);
    if (ex) return ex;
    const x = userById(b.userId);
    if (!x || x.tenantId !== u.tenantId || x.role === 'board' || everMember(e, x.id)) return badField('userId', mt('Persona non valida'));
    if (e.teamIds.length >= LIMITS.teamMembers) return fail(409, 'TEAM_LIMIT', mt('La squadra ha già {teamMembers} persone oltre a chi conduce', { teamMembers: LIMITS.teamMembers }));
    const c = involvementsOf(u.tenantId, x.id, e.systemId);
    if (c.length) {
      histE(e, u.id, 'audit.independence_conflict', mt('Tentativo di aggiungere {v} alla squadra: bloccato per conflitto ({kind})', { v: x.name, kind: c.map((k) => k.kind).join(', ') }));
      return conflictFail(x.id, e.systemId, c, false);
    }
    e.teamIds.push(x.id);
    e.teamMeta = { ...(e.teamMeta ?? {}), [x.id]: { acceptance: 'pending', addedBy: u.id, addedAt: nowIso() } };
    histE(e, u.id, 'audit.team_member_added', mt('{v} è invitato nella squadra: accetta (o dichiara la propria indipendenza) oppure rifiuta prima del lavoro sul campo', { v: x.name }));
    // T-198: la persona lo sa subito, con chi l'ha invitata, che cosa comporta e come rifiutare
    makeTask({
      tenantId: e.tenantId, category: 'audit_team_invitation', title: mt('Sei stato messo nella squadra della verifica su {systemId}: accetta o rifiuta', { systemId: sysName(e.systemId) }), summaryTitle: mt('Un invito in una squadra di verifica'),
      assigneeId: x.id, dueDate: e.windowFrom < today() ? today() : e.windowFrom, systemId: e.systemId, engagementId: e.id, findingId: null, resolves: `audit_team_invitation:${e.id}:${x.id}`, allowedActions: [],
      consequenceIfIgnored: mt('Finché sei in squadra non puoi ricevere ruoli operativi su questo impiego (responsabile, revisore, verificatore…).'),
      note: mt('Ti ha messo in squadra {v} il {today}. Accetta (o dichiara la tua indipendenza), oppure rifiuta entro l’inizio del lavoro sul campo. Finché non accetti vedi solo l’essenziale della verifica.', { v: u.name, today: itDay(today()) }),
      facts: [{ label: mt('Messo in squadra da'), value: u.name }, { label: mt('Si può rifiutare fino al'), value: itDay(e.windowFrom) }],
    });
    if (e.status !== 'independence') {
      // un nuovo membro richiede la sua dichiarazione: si torna al passo dell'indipendenza
      closeTask(e.stepTaskId, 'cancelled');
      startStep(e, 'independence');
    }
    refreshAuditTasks();
    return ok(engagementView(e, u), 201);
  }),

  // audit-0.6.0 (T-198): l'invitato accetta → vista intera
  http.post(`${API}/audit/engagements/:id/team/accept`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = engagementFor(u, String(params.id));
    if (e instanceof Response) return e;
    if (!isPendingMember(e, u.id)) return fail(409, 'NO_INVITATION', mt('Non hai un invito in sospeso in questa verifica'));
    e.teamMeta![u.id] = { ...e.teamMeta![u.id], acceptance: 'accepted' };
    closeInvitationTask(e, u.id, 'accepted');
    histE(e, u.id, 'audit.team_invitation_accepted', mt('{v} accetta di far parte della squadra', { v: u.name }));
    refreshAuditTasks();
    return ok(engagementView(e, u));
  }),
  // T-198: l'invitato rifiuta, fino alla partenza del lavoro sul campo; esce dalla squadra e dal blocco
  http.post(`${API}/audit/engagements/:id/team/decline`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = engagementFor(u, String(params.id));
    if (e instanceof Response) return e;
    const b = (await body(request)) ?? {};
    const ex = extra(b, ['note']);
    if (ex) return ex;
    if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > 1000)) return badField('note', mt('Nota troppo lunga (al massimo 1000 caratteri)'));
    if (!isPendingMember(e, u.id)) return fail(409, 'NO_INVITATION', mt('Non hai un invito in sospeso in questa verifica (se hai già accettato o dichiarato, chiedi a chi conduce)'));
    if (!canDeclineInv(e, u.id)) return fail(409, 'INVITATION_EXPIRED', mt('Il lavoro sul campo è partito: l’invito non si rifiuta più. Se non puoi far parte della squadra, il CAIO (o il vertice) può toglierti con una motivazione'));
    e.teamIds = e.teamIds.filter((x) => x !== u.id);
    e.leftTeam = [...(e.leftTeam ?? []), { userId: u.id, acceptance: 'declined', by: u.id, at: nowIso(), reason: typeof b.note === 'string' && b.note.trim() ? b.note.trim() : null }];
    e.excludedIds = [...(e.excludedIds ?? []), u.id];
    closeInvitationTask(e, u.id, 'declined');
    histE(e, u.id, 'audit.team_invitation_declined', mt('{v} rifiuta l’invito nella squadra: non ne fa parte', { v: u.name }));
    refreshAuditTasks();
    return ok({ status: e.status, declined: true });
  }),
  // T-198 (SoD-AUD-9): togliere una persona dalla squadra, con motivazione; le stesse persone che possono annullare
  http.post(`${API}/audit/engagements/:id/team/:userId/remove`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = engagementFor(u, String(params.id));
    if (e instanceof Response) return e;
    if (['closed', 'cancelled'].includes(e.status)) return fail(409, 'ENGAGEMENT_CLOSED', mt('La verifica è chiusa o annullata'));
    const who = cancellersOf(e);
    if (!who.some((x) => x.id === u.id)) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Toglie una persona dalla squadra un CAIO che non ne è parte verificata, altrimenti il vertice'), { rule: 'SoD-AUD-9', deciders: who.map((x) => ({ id: x.id, name: x.name, role: x.role })) });
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['rationale']);
    if (ex) return ex;
    const uid = String(params.userId);
    if (!e.teamIds.includes(uid)) return badField('userId', mt('Questa persona non fa parte della squadra (chi conduce non si toglie: la verifica passa a un altro auditor)'));
    const why = typeof b.rationale === 'string' ? b.rationale.trim() : '';
    if (why.length < 20 || why.length > 2000) return badField('rationale', mt('Motiva perché togli la persona dalla squadra (almeno 20 caratteri): resta nella storia'));
    e.teamIds = e.teamIds.filter((x) => x !== uid);
    e.leftTeam = [...(e.leftTeam ?? []), { userId: uid, acceptance: 'removed', by: u.id, at: nowIso(), reason: why }];
    e.excludedIds = [...(e.excludedIds ?? []), uid];
    closeInvitationTask(e, uid, 'removed');
    histE(e, u.id, 'audit.team_member_removed', mt('{uid} tolto dalla squadra da {v}', { uid: name(uid), v: u.name }), why);
    refreshAuditTasks();
    return ok({ status: e.status, engagement: engagementView(e, u) });
  }),

  http.post(`${API}/audit/engagements/:id/independence`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = engagementFor(u, String(params.id));
    if (e instanceof Response) return e;
    if (!isTeam(e, u.id)) return forbidden(mt('Dichiara l’indipendenza chi fa parte della verifica, per sé'));
    if (e.status !== 'independence') return fail(409, 'STEP_LOCKED', mt('Le dichiarazioni si registrano al passo «Indipendenza»'));
    if (e.declarations.some((d) => d.userId === u.id)) return fail(409, 'ALREADY_DECLARED', mt('Hai già dichiarato per questa verifica'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const so = serverOwned(b);
    if (so) return so;
    const ex = extra(b, ['hasOtherLinks', 'otherLinks', 'competence', 'competenceNote', 'dataAccessTitle', 'dataAccessReference', 'dataAccessDatedAt']);
    if (ex) return ex;
    if (b.hasOtherLinks !== undefined && typeof b.hasOtherLinks !== 'boolean') return badField('hasOtherLinks', mt('Rispondi alla domanda sugli altri legami: sì o no'));
    if (b.otherLinks != null && typeof b.otherLinks !== 'string') return badField('otherLinks', mt('Valore non valido'));
    const text = String(b.otherLinks ?? '').trim();
    let has: boolean | undefined = b.hasOtherLinks;
    if (has === undefined) {
      if (!text) return badField('hasOtherLinks', mt('Rispondi alla domanda sugli altri legami: sì o no'));
      has = !NO_LINKS.test(text);
    }
    if (has && (text.length < 10 || NO_LINKS.test(text))) return badField('otherLinks', mt('Descrivi i legami: con chi e di che tipo (almeno 10 caratteri)'));
    if (!has && text && !NO_LINKS.test(text)) return badField('otherLinks', mt('Hai risposto che non hai altri legami: lascia vuota la descrizione, oppure rispondi «sì» e descrivili'));
    if (!COMPETENCE_LABEL[b.competence]) return badField('competence', mt('Indica se la competenza è adeguata'));
    if (b.competence === 'to_integrate' && !isText(b.competenceNote, 10)) return badField('competenceNote', mt('Scrivi come la integri (almeno 10 caratteri)'));
    if (!ACCESS_LABEL[b.dataAccessTitle]) return badField('dataAccessTitle', mt('Indica il titolo di accesso ai dati'));
    if (!isText(b.dataAccessReference, 5, 300)) return badField('dataAccessReference', mt('Indica il documento del titolo (es. designazione interna del…)'));
    if (!isDay(b.dataAccessDatedAt) || b.dataAccessDatedAt > today()) return badField('dataAccessDatedAt', mt('La data del titolo non può essere futura'));
    if (b.dataAccessDatedAt > e.windowFrom) return badField('dataAccessDatedAt', mt('Il titolo deve essere anteriore all’inizio del lavoro sul campo'));
    const autoCheck = involvementsOf(u.tenantId, u.id, e.systemId);
    const outcome = autoCheck.length ? 'not_independent' : has ? 'to_assess' : 'independent';
    const declared: Declaration = {
      userId: u.id, otherLinks: has ? text : 'nessuno', hasOtherLinks: has, competence: b.competence, competenceNote: b.competenceNote?.trim() ?? null, dataAccessTitle: b.dataAccessTitle,
      dataAccessReference: b.dataAccessReference.trim(), dataAccessDatedAt: b.dataAccessDatedAt, autoCheck, outcome, declaredAt: nowIso(), assessment: null,
    };
    e.declarations.push(declared);
    closeInvitationTask(e, u.id, 'accepted');
    const assessors = outcome === 'to_assess' ? assessorsOf(e, u.id) : [];
    histE(
      e, u.id, 'audit.independence_declared',
      outcome === 'independent'
        ? mt('Indipendenza dichiarata da {v}: nessun coinvolgimento trovato, nessun altro legame', { v: u.name })
        : outcome === 'to_assess'
          ? `${mt('Dichiarazione di {name}: altri legami dichiarati, da valutare', { name: u.name })}${assessors.length ? mt(' (valuta {names})', { names: assessors.map((x) => x.name).join(', ') }) : mt(' (nessuno può valutarli: chi conduce può solo escludere)')}`
          : mt('Dichiarazione di {v}: non indipendente ({autoCheck})', { v: u.name, autoCheck: conflictText(autoCheck) }),
    );
    if (assessors.length) {
      const tid = makeTask({
        tenantId: e.tenantId, category: 'audit_independence_assessment', title: mt('Valutare i legami dichiarati da {v} per la verifica {code}', { v: u.name, code: e.code }), summaryTitle: mt('Legami dichiarati da valutare'),
        assigneeId: assessors[0].id, dueDate: addBusinessDays(today(), 5), systemId: e.systemId, engagementId: e.id, allowedActions: [],
        consequenceIfIgnored: mt('Finché i legami non sono valutati la verifica non passa ai criteri e non conta per la copertura.'),
        note: mt('{v} ha dichiarato altri legami con l’impiego verificato: ammetti con motivazione e salvaguardie, oppure escludi.', { v: u.name }),
      });
      const t = db.tasks.get(tid);
      if (t) t.detail.assessFor = u.id;
    }
    refreshAuditTasks();
    return ok({ declaration: { autoCheck, outcome, hasOtherLinks: has }, engagement: engagementView(e, u) });
  }),

  http.put(`${API}/audit/engagements/:id/criteria`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = engagementFor(u, String(params.id));
    if (e instanceof Response) return e;
    if (e.criteriaCommunicatedAt) return fail(409, 'CRITERIA_COMMUNICATED', mt('I criteri sono già stati comunicati: non si aggiungono né si tolgono'));
    if (!engagementPermissions(u, e).canEditCriteria) return forbidden(mt('I criteri li dichiara chi conduce la verifica, al passo «Criteri e campione»'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['criteria']);
    if (ex) return ex;
    if (!Array.isArray(b.criteria) || b.criteria.length === 0 || b.criteria.length > 30) return badField('criteria', mt('Da 1 a 30 criteri'));
    const next: Criterion[] = [];
    const norm = criterionKey;
    for (const [i, c] of b.criteria.entries()) {
      if (!c || typeof c !== 'object' || Object.keys(c).some((k) => !['key', 'description', 'expectedEvidence'].includes(k))) return badField(`criteria.${i}`, mt('Criterio non valido'));
      if (!isText(c.description, 10, 500)) return badField(`criteria.${i}.description`, mt('Scrivi il criterio (almeno 10 caratteri)'));
      if (!isText(c.expectedEvidence, 3, 300)) return badField(`criteria.${i}.expectedEvidence`, mt('Indica la prova attesa'));
      const old = typeof c.key === 'string' ? e.criteria.find((x) => x.key === c.key) : undefined;
      if (typeof c.key === 'string' && !old) return badField(`criteria.${i}.key`, `Criterio sconosciuto: ${c.key}`);
      if (!old) {
        const same = e.criteria.find((x) => norm(x.description) === norm(c.description));
        if (same) return badField('criteria', mt('Il criterio «{trim}» esiste già: indicalo con la sua chiave', { trim: String(c.description).trim().slice(0, 80) }));
      }
      // il testo dei criteri obbligatori e di legge non si riscrive
      next.push(old ? { ...old, description: old.mandatory || old.legal ? old.description : c.description.trim(), expectedEvidence: c.expectedEvidence.trim() } : { key: `C-${e.criteria.length + next.length + 1}-${newId().slice(-4)}`, description: c.description.trim(), expectedEvidence: c.expectedEvidence.trim(), mandatory: false, legal: false });
    }
    const texts = next.map((c) => norm(c.description));
    if (texts.some((t, k) => texts.indexOf(t) !== k)) return badField('criteria', mt('Due criteri hanno lo stesso testo'));
    const missing = e.criteria.filter((c) => c.mandatory && !next.some((x) => x.key === c.key));
    if (missing.length) return badField('criteria', mt('I criteri obbligatori non si tolgono: {key}', { key: missing.map((c) => c.key).join(', ') }));
    // T-184: i criteri di legge tolti dall'elenco restano (in coda) e si dicono a chi ha salvato
    const retained = e.criteria.filter((c) => c.legal && !c.mandatory && !next.some((x) => x.key === c.key));
    next.push(...retained);
    e.criteria = next.map((c, i) => (c.key.startsWith('C-') && c.key.split('-').length === 3 ? { ...c, key: `C-${i + 1}` } : c));
    histE(e, u.id, 'audit.criteria_declared', `${mt('Criteri dichiarati: {count}', { count: e.criteria.length })}${retained.length ? mt(' (conservati i criteri di legge {keys})', { keys: retained.map((c) => c.key).join(', ') }) : ''}`);
    refreshAuditTasks();
    return ok({ ...engagementView(e, u), retainedLegalKeys: retained.map((c) => c.key) });
  }),

  http.post(`${API}/audit/engagements/:id/criteria/communicate`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = engagementFor(u, String(params.id));
    if (e instanceof Response) return e;
    if (e.criteriaCommunicatedAt) return fail(409, 'CRITERIA_COMMUNICATED', mt('I criteri sono già stati comunicati'));
    if (!engagementPermissions(u, e).canCommunicate) return forbidden(mt('Comunica i criteri chi conduce la verifica'));
    e.criteriaCommunicatedAt = nowIso();
    histE(e, u.id, 'audit.criteria_communicated', mt('Criteri comunicati a {systemId} ({criteria}): {key}', { systemId: name(sysOwner(e.systemId)), criteria: e.criteria.length, key: e.criteria.map((c) => c.key).join(', ') }));
    refreshAuditTasks();
    return ok(engagementView(e, u));
  }),

  http.put(`${API}/audit/engagements/:id/sample`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = engagementFor(u, String(params.id));
    if (e instanceof Response) return e;
    if (!engagementPermissions(u, e).canEditSample) return forbidden(mt('Il campione lo definisce chi conduce la verifica, al passo «Criteri e campione»'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['strata', 'techniques']);
    if (ex) return ex;
    if (!Array.isArray(b.strata) || b.strata.length === 0) return badField('strata', mt('Indica almeno un gruppo di casi'));
    for (const [i, s] of b.strata.entries()) {
      if (!s || !STRATUM_LABEL[s.stratum] || !Number.isInteger(s.size) || s.size < 0 || s.size > 10_000) return badField(`strata.${i}`, mt('Gruppo non valido: tipo e numero di casi'));
      if (s.size > 0 && !isText(s.selectionRule, 5, 500)) return badField(`strata.${i}.selectionRule`, mt('Scrivi come si scelgono i casi'));
    }
    if (!Array.isArray(b.techniques) || b.techniques.length === 0 || b.techniques.some((x: unknown) => !TECHNIQUE_LABEL[String(x)])) return badField('techniques', mt('Scegli almeno una tecnica'));
    e.sample = { strata: b.strata.map((s: Json) => ({ stratum: s.stratum, size: s.size, selectionRule: String(s.selectionRule ?? '').trim() })), techniques: [...new Set<string>(b.techniques.map(String))] };
    histE(e, u.id, 'audit.sample_defined', mt('Campione: {strata}; tecniche: {techniques}', { strata: e.sample.strata.map((s) => `${STRATUM_LABEL[s.stratum].toLowerCase()} ${s.size}`).join(', '), techniques: e.sample.techniques.map((t) => TECHNIQUE_LABEL[t].toLowerCase()).join(', ') }));
    refreshAuditTasks();
    return ok(engagementView(e, u));
  }),

  http.post(`${API}/audit/engagements/:id/evidence-requests`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = engagementFor(u, String(params.id));
    if (e instanceof Response) return e;
    if (!engagementPermissions(u, e).canRequestEvidence) return forbidden(mt('Chiede le prove chi conduce la verifica'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['title', 'dueDate', 'note']);
    if (ex) return ex;
    if (!isText(b.title, 5, 200)) return badField('title', mt('Scrivi che cosa ti serve (almeno 5 caratteri)'));
    if (!isDay(b.dueDate) || b.dueDate < today()) return badField('dueDate', mt('Indica una scadenza da oggi in poi'));
    if (e.requests.filter((r) => r.status === 'open').length >= LIMITS.openRequests) return fail(409, 'REQUEST_LIMIT', mt('Ci sono già {openRequests} richieste aperte su questa verifica', { openRequests: LIMITS.openRequests }));
    const owner = sysOwner(e.systemId);
    if (!owner) return fail(409, 'NO_SYSTEM_OWNER', mt('L’impiego non ha un responsabile a cui chiedere'));
    const id = newId();
    const taskId = makeTask({
      tenantId: e.tenantId, category: 'audit_evidence_request', title: mt('Caricare le prove chieste dalla verifica: {trim}', { trim: lower(b.title.trim()) }), summaryTitle: mt('{v} ti chiede delle prove', { v: u.name }), assigneeId: owner, dueDate: b.dueDate,
      systemId: e.systemId, engagementId: e.id, allowedActions: [], note: b.note ? String(b.note).trim() : null, waitingFor: [u.id],
      consequenceIfIgnored: mt('Senza le prove il criterio resta «non valutabile» e il rapporto lo dirà.'),
    });
    e.requests.push({ id, title: b.title.trim(), dueDate: b.dueDate, note: b.note ? String(b.note).trim() : null, assigneeId: owner, taskId, status: 'open', createdAt: nowIso() });
    histE(e, u.id, 'audit.evidence_requested', mt('Prove chieste a {owner}: «{trim}» entro il {dueDate}', { owner: name(owner), trim: b.title.trim(), dueDate: fmtDay(b.dueDate) }));
    return ok({ requestId: id, taskId, engagement: engagementView(e, u) }, 201);
  }),

  http.post(`${API}/audit/engagements/:id/documents`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = engagementFor(u, String(params.id));
    if (e instanceof Response) return e;
    if (!engagementPermissions(u, e).canUploadDocument) return forbidden(mt('Caricano documenti chi conduce la verifica e, su richiesta, il responsabile dell’impiego'));
    const form = await readForm(request);
    if (!form) return badField('file', mt('Serve un file'));
    const file = form.get('file');
    const title = String(form.get('title') ?? '').trim();
    const requestId = typeof form.get('requestId') === 'string' ? String(form.get('requestId')) : null;
    if (!file || typeof file === 'string' || !title) return badField('title', mt('Servono il file e il titolo'));
    if (file.size > 25 * 1024 * 1024) return fail(413, 'FILE_TOO_LARGE', mt('File troppo grande'));
    const req = requestId ? e.requests.find((r) => r.id === requestId) : e.requests.find((r) => r.status === 'open' && r.assigneeId === u.id);
    if (!isTeam(e, u.id) && (!req || req.assigneeId !== u.id || req.status !== 'open')) return forbidden(mt('Puoi caricare documenti solo per una richiesta aperta a te'));
    const d: Doc = { id: newId(), title, filename: file.name || 'documento', uploadedBy: u.id, uploadedAt: nowIso(), requestId: req && req.assigneeId === u.id ? req.id : null };
    e.documents.push(d);
    if (req && req.assigneeId === u.id && req.status === 'open') {
      req.status = 'answered';
      closeTask(req.taskId);
    }
    histE(e, u.id, 'audit.document_uploaded', `Documento caricato: «${title}»${d.requestId ? mt(' (in risposta a una richiesta)') : ''}`);
    return ok({ documentId: d.id, title: d.title, sha256: 'ef'.repeat(32) }, 201);
  }),

  http.put(`${API}/audit/engagements/:id/criteria/:key/outcome`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = engagementFor(u, String(params.id));
    if (e instanceof Response) return e;
    if (!engagementPermissions(u, e).canRecordOutcomes) return forbidden(mt('Gli esiti li registra chi verifica, durante il lavoro sul campo'));
    const c = e.criteria.find((x) => x.key === params.key);
    if (!c) return fail(400, 'CRITERION_NOT_DECLARED', mt('Criterio non dichiarato per questa verifica'), { field: 'key' });
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['outcome', 'evidenceDocumentIds', 'note']);
    if (ex) return ex;
    if (!OUTCOME_LABEL[b.outcome]) return badField('outcome', mt('Scegli l’esito'));
    const docs: string[] = Array.isArray(b.evidenceDocumentIds) ? b.evidenceDocumentIds.map(String) : [];
    if (docs.some((id) => !e.documents.some((d) => d.id === id))) return badField('evidenceDocumentIds', mt('Documento non di questa verifica'));
    if (b.outcome !== 'not_assessable' && docs.length === 0) return badField('evidenceDocumentIds', mt('Un esito «soddisfatto» o «non soddisfatto» ha almeno una prova'));
    if (!isText(b.note, b.outcome === 'met' ? 0 : 10, 2000) && b.outcome !== 'met') return badField('note', mt('Scrivi che cosa hai trovato (almeno 10 caratteri)'));
    e.outcomes[c.key] = { outcome: b.outcome, evidenceDocumentIds: docs, note: String(b.note ?? '').trim(), at: nowIso(), by: u.id };
    histE(e, u.id, 'audit.criterion_assessed', `${c.key}: ${OUTCOME_LABEL[b.outcome].toLowerCase()}`);
    refreshAuditTasks();
    return ok(engagementView(e, u));
  }),

  http.post(`${API}/audit/engagements/:id/findings`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = engagementFor(u, String(params.id));
    if (e instanceof Response) return e;
    if (!engagementPermissions(u, e).canAddFindings) return forbidden(mt('I rilievi li scrive chi verifica, al passo «Rapporto»'));
    if (findingsOf(e).length >= LIMITS.findings) return fail(409, 'FINDING_LIMIT', mt('La verifica ha già {findings} rilievi', { findings: LIMITS.findings }));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['criterionKey', 'title', 'fact', 'evidenceDocumentIds', 'grade', 'proposedClosureCriterion']);
    if (ex) return ex;
    const c = e.criteria.find((x) => x.key === b.criterionKey);
    if (!c) return fail(400, 'CRITERION_NOT_DECLARED', mt('Un rilievo si apre solo su un criterio dichiarato e comunicato: il rapporto non ne introduce di nuovi'), { field: 'criterionKey' });
    if (!isText(b.title, 5, 200)) return badField('title', mt('Scrivi il rilievo in una riga'));
    if (!isText(b.fact, 20, 3000)) return badField('fact', mt('Descrivi il fatto che hai trovato (almeno 20 caratteri)'));
    const docs: string[] = Array.isArray(b.evidenceDocumentIds) ? b.evidenceDocumentIds.map(String) : [];
    if (docs.length === 0 || docs.some((id) => !e.documents.some((d) => d.id === id))) return badField('evidenceDocumentIds', mt('Collega almeno una prova di questa verifica'));
    if (!GRADE_LABEL[b.grade]) return badField('grade', mt('Scegli il grado'));
    if (!isText(b.proposedClosureCriterion, 10, 2000)) return badField('proposedClosureCriterion', mt('Scrivi come si capirà che è risolto (almeno 10 caratteri)'));
    // ricorrenza: stesso criterio entro 24 mesi da un rilievo chiuso sullo stesso impiego → grado +1
    const order = ['improvement', 'observation', 'nc', 'major_nc'];
    const prev = [...auDb.findings.values()].find((f) => f.tenantId === e.tenantId && f.id !== e.id && auDb.engagements.get(f.engagementId)?.systemId === e.systemId && auDb.engagements.get(f.engagementId)?.criteria.find((k) => k.key === f.criterionKey)?.description === c.description && incDb.actions.get(f.id)?.status === 'closed');
    const grade = prev ? order[Math.min(3, order.indexOf(b.grade) + 1)] : b.grade;
    const f: Finding = {
      id: newId(), tenantId: e.tenantId, engagementId: e.id, criterionKey: c.key, title: b.title.trim(), fact: b.fact.trim(), evidenceDocumentIds: docs, grade, proposedClosureCriterion: b.proposedClosureCriterion.trim(),
      isLegalBreach: c.legal, state: 'draft', decisionDueDate: null, decision: null, pertinence: null, decisionTaskId: null, createdAt: nowIso(), createdBy: u.id,
      recurrent: !!prev,
    };
    auDb.findings.set(f.id, f);
    histE(e, u.id, 'audit.finding_drafted', mt('Rilievo su {key}: {grade}{prev}', { key: c.key, grade: GRADE_LABEL[grade].toLowerCase(), prev: prev ? ' (ricorrente: grado alzato)' : '' }));
    refreshAuditTasks();
    return ok({ finding: findingView(f, u) }, 201);
  }),

  http.delete(`${API}/audit/findings/:id`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const f = findingFor(u, String(params.id));
    if (f instanceof Response) return f;
    const e = auDb.engagements.get(f.engagementId)!;
    if (f.state !== 'draft') return fail(409, 'FINDING_ISSUED', mt('Un rilievo del rapporto emesso non si cancella: si decide'));
    if (!engagementPermissions(u, e).canAddFindings) return forbidden();
    // ritirata, non cancellata: la riga resta (invisibile) e la storia della squadra lo registra
    f.state = 'withdrawn';
    histE(e, u.id, 'audit.finding_withdrawn', mt('Rilievo in bozza ritirato: «{title}»', { title: f.title }));
    refreshAuditTasks();
    return new HttpResponse(null, { status: 204 });
  }),

  http.post(`${API}/audit/engagements/:id/report`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = engagementFor(u, String(params.id));
    if (e instanceof Response) return e;
    if (e.reportIssuedAt) return fail(409, 'REPORT_ISSUED', mt('Il rapporto è già stato emesso: la verifica non cambia più'));
    if (!engagementPermissions(u, e).canIssueReport) return forbidden(mt('Emette il rapporto chi conduce la verifica'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const so = serverOwned(b);
    if (so) return so;
    const ex = extra(b, ['conclusions', 'limitations', 'effectivenessJudgement']);
    if (ex) return ex;
    if (!isText(b.conclusions, 20, 5000)) return badField('conclusions', mt('Scrivi le conclusioni (almeno 20 caratteri)'));
    if (b.limitations != null && typeof b.limitations !== 'string') return badField('limitations', mt('Valore non valido'));
    if (b.effectivenessJudgement != null && !JUDGEMENT_LABEL[b.effectivenessJudgement]) return badField('effectivenessJudgement', mt('Giudizio non valido'));
    if (e.kind !== 'oversight_effectiveness' && b.effectivenessJudgement != null) return badField('effectivenessJudgement', mt('Il giudizio sull’effettività vale solo per le verifiche della sorveglianza'));
    const prevJudgement = e.effectivenessJudgement;
    e.effectivenessJudgement = b.effectivenessJudgement ?? null;
    const unmet = stepConditions(e, 'reporting').filter((c) => !c.satisfied);
    if (unmet.length) {
      e.effectivenessJudgement = prevJudgement;
      return fail(409, 'GATE_NOT_SATISFIED', mt('Condizioni del rapporto non soddisfatte'), { unmet: unmet.map((c) => ({ key: c.key, label: c.label, detail: c.detail })) });
    }
    // chi decide sui rilievi: il responsabile dell'impiego, altrimenti il primo CAIO (V.14 punto 3)
    const ownerUser = userById(sysOwner(e.systemId));
    const decider = ownerUser && !['auditor', 'board'].includes(ownerUser.role) ? ownerUser.id : tenantUsers(e.tenantId).find((x) => x.role === 'caio')?.id ?? null;
    if (findingsOf(e).some((x) => x.state === 'draft') && !decider) {
      e.effectivenessJudgement = prevJudgement;
      return fail(409, 'NO_SYSTEM_OWNER', mt('Nessuno può decidere sui rilievi: l’impiego non ha un responsabile attivo e non c’è un CAIO attivo'));
    }
    const at = nowIso();
    e.conclusions = b.conclusions.trim();
    e.limitations = typeof b.limitations === 'string' ? b.limitations.trim() : null;
    e.reportIssuedAt = at;
    const owner = decider ?? u.id;
    const decisionDue = addBusinessDays(at, 15);
    for (const f of findingsOf(e).filter((x) => x.state === 'draft')) {
      f.state = 'issued';
      f.decisionDueDate = decisionDue;
      createAuditFindingAction({ id: f.id, tenantId: e.tenantId, engagementId: e.id, systemId: e.systemId, title: f.title, description: f.fact, ownerId: owner, dueDate: decisionDue, closureCriterion: f.proposedClosureCriterion, expectedEvidence: mt('Documento che mostra la correzione'), isLegalBreach: f.isLegalBreach, createdBy: u.id, createdAt: at });
      f.decisionTaskId = makeTask({
        tenantId: e.tenantId, category: 'audit_finding_decision', title: mt('Decidere sul rilievo: {title}', { title: lower(f.title) }), summaryTitle: mt('Decidi il rilievo'), assigneeId: owner, dueDate: decisionDue, systemId: e.systemId,
        engagementId: e.id, findingId: f.id, allowedActions: [], waitingFor: [e.leadAuditorId], consequenceIfIgnored: mt('Oltre il termine il rilievo compare in rosso e il CAIO ne è informato.'),
        facts: [{ label: mt('Grado'), value: GRADE_LABEL[f.grade] }, { label: mt('Fatto'), value: f.fact }],
      });
    }
    const n = findingsOf(e).length;
    histE(e, u.id, 'audit.report_issued', `${n ? mtp('Rapporto emesso con {count} rilievo|Rapporto emesso con {count} rilievi', n) : mt('Rapporto emesso, senza rilievi')}${e.effectivenessJudgement ? mt('; sorveglianza {judgement}', { judgement: lower(JUDGEMENT_LABEL[e.effectivenessJudgement]) }) : ''}`, e.conclusions, at);
    // effetti sulla Sorveglianza umana (§3.3): etichetta «verificato» o punto da riesaminare; la verifica anticipata risulta eseguita
    const early = e.originRef ? incDb.actions.get(e.originRef) : undefined;
    if (e.kind === 'oversight_effectiveness' && e.effectivenessJudgement) {
      const pointId = early?.originId ?? [...ovDb.points.values()].find((p) => p.systemId === e.systemId && (p.category === 'A' || p.category === 'D'))?.id;
      if (pointId) recordEffectiveness(pointId, e.effectivenessJudgement as 'effective', u.id, e.code, at, e.id);
    }
    if (early && early.status === 'open' && early.ownerId === u.id) {
      const caio = tenantUsers(e.tenantId).find((x) => x.role === 'caio' && x.id !== u.id);
      early.proofs.push({ documentId: newId(), filename: `rapporto-${e.code}.pdf`, sha256: 'ef'.repeat(32), mimeType: 'application/pdf', sizeBytes: 50_000, uploadedBy: u.id, uploadedAt: at, note: mt('Rapporto della verifica indipendente') });
      Object.assign(early, { status: 'declared_done', declaredDoneAt: at, declaredDoneBy: u.id, doneNote: mt('Rapporto {code} emesso', { code: e.code }), verifierId: caio?.id ?? early.verifierId });
      auditActionChanged(early.id, u.id, 'action.declared_done', mt('Eseguita con il rapporto della verifica {code}; verificherà {name}', { code: e.code, name: name(caio?.id ?? null) ?? mt('un’altra persona') }));
    }
    closeTask(e.stepTaskId);
    startStep(e, n ? 'follow_up' : 'closed');
    if (e.status === 'closed') histE(e, u.id, 'audit.engagement_closed', mt('Verifica chiusa: nessun rilievo'));
    return ok({ reportIssuedAt: at, countable: countable(e), engagement: engagementView(e, u) });
  }),

  http.get(`${API}/audit/findings/:id`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const f = findingFor(u, String(params.id));
    if (f instanceof Response) return f;
    return ok(findingView(f, u));
  }),

  http.post(`${API}/audit/findings/:id/decision`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const f = findingFor(u, String(params.id));
    if (f instanceof Response) return f;
    const e = auDb.engagements.get(f.engagementId)!;
    const a = incDb.actions.get(f.id);
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['decision', 'ownerId', 'dueDate', 'until', 'rationale']);
    if (ex) return ex;
    if (!['action', 'risk_acceptance', 'not_pertinent'].includes(b.decision)) return badField('decision', mt('Scegli: azione, accettazione del rischio o non pertinenza'));
    if (!a || f.state !== 'issued' || a.status !== 'awaiting_decision' || f.pertinence?.status === 'pending') return fail(409, 'FINDING_STATE_CHANGED', mt('Il rilievo non aspetta più una decisione'));
    const perms = findingPermissions(u, f, e);
    const rationale = String(b.rationale ?? '').trim();
    if (u.role === 'auditor' || isTeam(e, u.id)) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi verifica (auditor o membro della squadra) non decide sui propri rilievi'), { rule: 'SoD-AUD-3' });
    if (b.decision === 'risk_acceptance') {
      // T-185 (SoD-AUD-4): nessuno accetta il rischio su ciò di cui risponde o su cui ha deciso
      const acceptors = riskAcceptorsOf(f);
      if (!acceptors.some((x) => x.id === u.id)) {
        if (!acceptors.length) return fail(409, 'RISK_ACCEPTANCE_UNAVAILABLE', perms.riskAcceptanceNote ?? mt('Nessuno può accettare il rischio su questo rilievo: restano la correzione e la non pertinenza'));
        return fail(403, u.role === 'caio' ? 'SEGREGATION_OF_DUTIES' : 'FORBIDDEN', perms.riskAcceptanceNote ?? mt('Non puoi accettare il rischio su questo rilievo'), { rule: 'SoD-AUD-4', acceptors: acceptors.map((x) => ({ id: x.id, name: x.name, role: x.role })) });
      }
      if (f.isLegalBreach) return fail(409, 'LEGAL_BREACH_NOT_ACCEPTABLE', mt('Si può accettare un rischio, non un inadempimento: questo rilievo riguarda un obbligo di legge'));
      if (rationale.length < 30) return badField('rationale', mt('Spiega perché accetti il rischio (almeno 30 caratteri)'));
      if (!isDay(b.until) || b.until <= today() || b.until > addDays(today(), 366)) return badField('until', mt('Fino a quando: da domani e al massimo 12 mesi'));
      f.decision = { kind: 'risk_acceptance', by: u.id, at: nowIso(), rationale, until: b.until };
      Object.assign(a, { status: 'risk_accepted', riskAcceptedBy: u.id, riskAcceptedUntil: b.until });
      auditActionChanged(a.id, u.id, 'finding.risk_accepted', mt('{code}: rischio accettato {role} ({v}) fino al {until}', { code: a.code, role: u.role === 'board' ? mt('dall’organo di vertice') : mt('dal CAIO'), v: u.name, until: fmtDay(b.until) }), rationale);
    } else {
      if (!perms.canDecideAction) return forbidden(mt('Decide il responsabile dell’impiego (o chi ha titolo: CAIO, Compliance, Security)'));
      if (b.decision === 'not_pertinent') {
        if (rationale.length < 30) return badField('rationale', mt('Argomenta rispetto al criterio dichiarato (almeno 30 caratteri)'));
        const lead = userById(e.leadAuditorId);
        const reviewer = lead && lead.id !== u.id ? lead.id : auditorsOf(u.tenantId).find((x) => x.id !== u.id)?.id ?? null;
        if (!reviewer) return fail(409, 'NO_REVIEWER', mt('Non c’è un auditor attivo che possa valutare la non pertinenza'));
        const taskId = makeTask({
          tenantId: e.tenantId, category: 'audit_pertinence_review', title: mt('Valutare la non pertinenza del rilievo: {title}', { title: lower(f.title) }), summaryTitle: mt('Una non pertinenza da valutare'), assigneeId: reviewer, dueDate: addBusinessDays(today(), 5),
          systemId: e.systemId, engagementId: e.id, findingId: f.id, allowedActions: [], waitingFor: [u.id], facts: [{ label: mt('Motivazione'), value: rationale }],
        });
        f.pertinence = { status: 'pending', proposedBy: u.id, proposedAt: nowIso(), rationale, reviewerId: reviewer, reviewRationale: null, reviewTaskId: taskId };
        closeTask(f.decisionTaskId);
        auditActionChanged(a.id, u.id, 'finding.not_pertinent_proposed', mt('Proposta la non pertinenza: decide {reviewer}', { reviewer: name(reviewer) }), rationale);
        refreshAuditTasks();
        return ok({ taskId, finding: findingView(f, u) }, 202);
      }
      if (rationale.length < 10) return badField('rationale', mt('Scrivi in breve come lo correggi (almeno 10 caratteri)'));
      const owner = userById(typeof b.ownerId === 'string' ? b.ownerId : u.id);
      if (!owner || owner.tenantId !== u.tenantId || ['board', 'auditor'].includes(owner.role)) return badField('ownerId', mt('Indica una persona responsabile (non un auditor né il board)'));
      // chi ha fatto parte della verifica non esegue la correzione del proprio rilievo
      if (everMember(e, owner.id)) return badField('ownerId', mt('Chi ha fatto parte della verifica non esegue la correzione del rilievo: indica un’altra persona'));
      const max = maxDueOf(f);
      if (!isDay(b.dueDate) || b.dueDate < today()) return badField('dueDate', mt('Indica una scadenza da oggi in poi'));
      if (b.dueDate > max) return badField('dueDate', mt('Per una {grade} la scadenza non va oltre il {max}', { grade: GRADE_LABEL[f.grade].toLowerCase(), max: fmtDay(max) }), { max });
      const verifier = owner.id !== e.leadAuditorId ? e.leadAuditorId : auditorsOf(u.tenantId).find((x) => x.id !== owner.id)?.id ?? null;
      f.decision = { kind: 'action', by: u.id, at: nowIso(), rationale, until: null };
      Object.assign(a, { status: 'open', ownerId: owner.id, dueDate: b.dueDate, originalDueDate: b.dueDate, verifierId: verifier });
      auditActionChanged(a.id, u.id, 'finding.decided', mt('Decisione: azione correttiva, responsabile {owner} entro il {dueDate}; verificherà la chiusura {verifier}', { owner: owner.name, dueDate: fmtDay(b.dueDate), verifier: name(verifier) ?? mt('un auditor') }), rationale);
    }
    closeTask(f.decisionTaskId);
    refreshAuditTasks();
    histE(e, u.id, 'audit.finding_decided', (b.decision === 'action' ? mt('Rilievo {code}: azione correttiva', { code: a.code }) : mt('Rilievo {code}: rischio accettato', { code: a.code })), rationale);
    return ok({ finding: findingView(f, u) });
  }),

  http.post(`${API}/audit/findings/:id/pertinence`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const f = findingFor(u, String(params.id));
    if (f instanceof Response) return f;
    const e = auDb.engagements.get(f.engagementId)!;
    const a = incDb.actions.get(f.id)!;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['accept', 'rationale']);
    if (ex) return ex;
    if (f.pertinence?.status !== 'pending') return fail(409, 'FINDING_STATE_CHANGED', mt('Non c’è una non pertinenza da valutare'));
    if (!findingPermissions(u, f, e).canReviewPertinence) return forbidden(mt('La non pertinenza la valuta l’auditor che ha aperto il rilievo, mai chi l’ha proposta'));
    if (typeof b.accept !== 'boolean') return badField('accept', mt('Accetti o respingi?'));
    const rationale = String(b.rationale ?? '').trim();
    if (rationale.length < 10) return badField('rationale', mt('Motiva la tua valutazione (almeno 10 caratteri)'));
    closeTask(f.pertinence.reviewTaskId);
    if (b.accept) {
      f.decision = { kind: 'not_pertinent', by: f.pertinence.proposedBy, at: nowIso(), rationale: f.pertinence.rationale, until: null };
      // la non pertinenza resta, confermata, con chi l'ha valutata (come nel backend)
      f.pertinence = { ...f.pertinence, status: 'confirmed', reviewRationale: rationale, reviewTaskId: null };
      a.status = 'not_pertinent';
      auditActionChanged(a.id, u.id, 'finding.not_pertinent_accepted', mt('Non pertinenza accettata dall’auditor: il rilievo si chiude'), rationale);
    } else {
      f.pertinence = { ...f.pertinence, status: 'rejected', reviewRationale: rationale, reviewTaskId: null };
      f.decisionTaskId = makeTask({
        tenantId: e.tenantId, category: 'audit_finding_decision', title: mt('Decidere sul rilievo: {title}', { title: lower(f.title) }), summaryTitle: mt('Decidi il rilievo'), assigneeId: a.ownerId, dueDate: f.decisionDueDate ?? addBusinessDays(today(), 5),
        systemId: e.systemId, engagementId: e.id, findingId: f.id, allowedActions: [], note: mt('Non pertinenza respinta da {v}: {rationale}', { v: u.name, rationale }),
      });
      auditActionChanged(a.id, u.id, 'finding.not_pertinent_rejected', mt('Non pertinenza respinta: serve un’altra decisione'), rationale);
    }
    histE(e, u.id, 'audit.pertinence_reviewed', (b.accept ? mt('Rilievo {code}: non pertinenza accettata', { code: a.code }) : mt('Rilievo {code}: non pertinenza respinta', { code: a.code })), rationale);
    refreshAuditTasks();
    return ok({ finding: findingView(f, u) });
  }),

  /* ---------- audit-0.3.0: valutazione dei legami, coinvolgimenti, perimetro ---------- */

  http.post(`${API}/audit/engagements/:id/independence/:userId/assessment`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = auDb.engagements.get(String(params.id));
    if (!e || e.tenantId !== u.tenantId) return notFound();
    if (!canSeeEngagement(u, e)) return notFound();
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['decision', 'rationale', 'safeguards']);
    if (ex) return ex;
    if (!['admit', 'exclude'].includes(b.decision)) return badField('decision', mt('Scegli: ammetti o escludi'));
    if (e.status !== 'independence') return fail(409, 'STEP_LOCKED', mt('Le dichiarazioni si valutano al passo «Indipendenza»'));
    const userId = String(params.userId);
    const d = e.declarations.find((x) => x.userId === userId);
    const live = involvementsOf(e.tenantId, userId, e.systemId);
    if (!isTeam(e, userId)) return badField('userId', mt('Questa persona non fa parte della squadra di questa verifica'));
    // audit-0.4.0: chi è in conflitto nel registro si esclude anche prima di dichiarare (solo esclusione)
    if (!d && !(b.decision === 'exclude' && live.length)) return badField('userId', mt('Questa persona non ha una dichiarazione in questa verifica: senza dichiarazione si può solo escludere chi risulta in conflitto'));
    const state = stateOf(e, userId);
    if (state === 'admitted' || state === 'excluded') return fail(409, 'ALREADY_ASSESSED', mt('Questa dichiarazione è già stata valutata: la valutazione non si riscrive'));
    const assessor = assessorsOf(e, userId).some((x) => x.id === u.id);
    const lead = u.id === e.leadAuditorId;
    const rationale = String(b.rationale ?? '').trim();
    const safeguards = String(b.safeguards ?? '').trim() || null;
    if (b.decision === 'admit') {
      if (state !== 'to_assess' || live.length) return fail(409, 'NOT_ADMISSIBLE', mt('Si ammette solo chi ha dichiarato altri legami senza conflitti nel registro: un conflitto del registro non si supera, la persona va esclusa'));
      if (!assessor) return fail(403, 'SEGREGATION_OF_DUTIES', mt('I legami dichiarati li valuta il CAIO non in conflitto con la verifica (altrimenti il vertice): mai chi dichiara, chi è in squadra o chi è verificato'), { rule: 'SoD-AUD-1' });
      if (rationale.length < 30) return badField('rationale', mt('Motiva l’ammissione (almeno 30 caratteri)'));
      if (!safeguards || safeguards.length < 10) return badField('safeguards', mt('Indica le salvaguardie (almeno 10 caratteri): per esempio un secondo esame dei criteri toccati dal legame'));
    } else {
      if (state !== 'to_assess' && state !== 'not_independent' && !live.length) return fail(409, 'NOT_ADMISSIBLE', mt('Si esclude chi ha legami da valutare o un conflitto nel registro'));
      if (!assessor && !lead) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Escludono dalla squadra chi conduce la verifica o chi valuta i legami'), { rule: 'SoD-AUD-1' });
      if (rationale.length < 10) return badField('rationale', mt('Motiva l’esclusione (almeno 10 caratteri)'));
    }
    const decision = b.decision === 'admit' ? 'admitted' : 'excluded';
    const assessment: Assessment = { decision, rationale, safeguards: decision === 'admitted' ? safeguards : null, by: u.id, byRole: u.role, at: nowIso() };
    if (d) d.assessment = assessment;
    else e.undeclaredExclusions = { ...(e.undeclaredExclusions ?? {}), [userId]: assessment };
    const who = name(userId);
    const wasLead = userId === e.leadAuditorId;
    // V.18 punto 7: la voce dice ciò che accade a chi conduceva (passa a X, oppure resta sospesa), mai «si annulla»
    const heir = decision === 'excluded' && wasLead ? successorLead(e, userId) : null;
    histE(e, u.id, 'audit.independence_assessed', decision === 'admitted' ? mt('Legami dichiarati da {who} valutati da {v}: ammesso con salvaguardie ({safeguards})', { who, v: u.name, safeguards }) : `${mt('{who} escluso dalla verifica da {name}', { who, name: u.name })}${wasLead ? (heir ? mt(': conduceva la verifica, che passa a {name}', { name: heir.name }) : mt(': conduceva la verifica, che resta sospesa finché non c’è un altro auditor indipendente')) : ''}`, rationale);
    for (const t of db.tasks.values()) {
      const td = t.detail;
      if (td.status !== 'open' || td.auditEngagementId !== e.id) continue;
      if ((td.category === 'audit_independence_assessment' && td.assessFor === userId) || td.resolves === `audit_independence_conflict:${e.id}:${userId}`) closeTask(td.id, decision);
    }
    if (decision === 'excluded') {
      if (wasLead) {
        // T-189 / T-193: la verifica passa a un altro auditor indipendente; se non c'è nessuno resta sospesa
        e.excludedIds = [...(e.excludedIds ?? []), userId];
        leadOut(e, userId, mt('{who}, che conduceva, è stato escluso per un legame o un conflitto', { who }), u.id);
      } else {
        e.teamIds = e.teamIds.filter((x) => x !== userId);
        e.excludedIds = [...(e.excludedIds ?? []), userId];
      }
    }
    refreshAuditTasks();
    return ok({ status: e.status, engagement: canSeeEngagement(u, e) ? engagementView(e, u) : null });
  }),

  /* ---------- audit-0.5.0: annullamento per decisione, contestazioni, decisioni del vertice ---------- */

  http.post(`${API}/audit/engagements/:id/cancel`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const e = auDb.engagements.get(String(params.id));
    if (!e || e.tenantId !== u.tenantId) return notFound();
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['rationale']);
    if (ex) return ex;
    if (!isText(b.rationale, 20, 2000)) return badField('rationale', mt('Motiva l’annullamento (almeno 20 caratteri): perché la verifica non serve più'));
    if (e.status === 'closed' || e.status === 'cancelled') return fail(409, 'ENGAGEMENT_CLOSED', mt('La verifica è già chiusa o annullata'));
    if (e.reportIssuedAt) return fail(409, 'REPORT_ISSUED', mt('Il rapporto è emesso: la verifica non si annulla più'));
    const who = cancellersOf(e);
    if (!who.some((x) => x.id === u.id)) {
      return fail(403, 'SEGREGATION_OF_DUTIES', mt('Annulla una verifica un CAIO che non ne è parte verificata, altrimenti il vertice; mai il responsabile dell’impiego né chi è verificato'), { rule: 'SoD-AUD-8', cancellers: who.map((x) => ({ id: x.id, name: x.name, role: x.role })) });
    }
    const why = String(b.rationale).trim();
    for (const t of db.tasks.values()) if (t.detail.status === 'open' && t.detail.resolves === `audit_suspended:${e.id}`) closeTask(t.detail.id, 'cancelled');
    e.suspension = null;
    e.cancellation = { by: u.id, byRole: u.role, reason: why, at: nowIso() };
    cancelEngagement(e, u.id, why);
    refreshAuditTasks();
    return ok({ status: 'cancelled', engagement: canSeeEngagement(u, e) ? engagementView(e, u) : null });
  }),

  http.get(`${API}/audit/involvements/mine`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const sid = new URL(request.url).searchParams.get('systemId');
    const systems = db.tenants[u.tenantId].systemOrder.filter((id: string) => !sid || id === sid);
    return ok(systems.map((id: string) => ({ systemId: id, systemName: sysName(id), systemShortName: shortOfName(sysName(id)), conflicts: involvementsOf(u.tenantId, u.id, id) })).filter((x: Json) => x.conflicts.length > 0));
  }),

  http.post(`${API}/audit/involvements/contests`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['systemId', 'conflictKey', 'note']);
    if (ex) return ex;
    const s = typeof b.systemId === 'string' ? db.systems.get(b.systemId) : undefined;
    if (!s || s.tenantId !== u.tenantId) return badField('systemId', mt('Impiego non valido'));
    if (!isText(b.conflictKey, 3, 200)) return badField('conflictKey', mt('Conflitto non valido'));
    if (!isText(b.note, 5, 2000)) return badField('note', mt('Scrivi perché non sei d’accordo (da 5 a 2000 caratteri)'));
    const c = involvementsOf(u.tenantId, u.id, s.listItem.id).find((x) => x.key === b.conflictKey);
    if (!c) return badField('conflictKey', mt('Questo conflitto non risulta a tuo carico su questo impiego'));
    if (!c.contestable) return fail(409, 'NOT_CONTESTABLE', mt('Il ruolo di CAIO è una regola, non un fatto: non si contesta'));
    const k = contestKey(u.tenantId, u.id, s.listItem.id, c.key);
    if (conflictContests.has(k)) return fail(409, 'ALREADY_CONTESTED', mt('Hai già contestato questo conflitto: la contestazione è una sola e non si riscrive'));
    const contest = { id: newId(), note: String(b.note).trim(), at: nowIso() };
    conflictContests.set(k, contest);
    for (const e of engagementsOf(u.tenantId).filter((x) => x.systemId === s.listItem.id && isTeam(x, u.id) && !['closed', 'cancelled'].includes(x.status))) {
      histE(e, u.id, 'audit.involvement_contested', mt('{v} contesta un conflitto a suo carico: {label}', { v: u.name, label: c.label }), contest.note);
    }
    return ok({ contest: { id: contest.id, key: c.key, note: contest.note, at: contest.at }, conflict: { ...c, contest: { note: contest.note, at: contest.at } } }, 201);
  }),

  http.get(`${API}/audit/board-decisions`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (!['caio', 'compliance', 'auditor', 'board'].includes(u.role)) return forbidden();
    return ok(boardDecisionsView(u));
  }),

  http.get(`${API}/audit/involvements`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const q = new URL(request.url).searchParams;
    // audit-0.4.0: chi non legge tutto il registro vede i coinvolgimenti a proprio carico e quelli su cui deve decidere
    return ok(
      auDb.involvements
        .filter((x) => x.tenantId === u.tenantId && (!q.get('systemId') || x.systemId === q.get('systemId')) && (!q.get('userId') || x.userId === q.get('userId')))
        .map((x) => involvementView(x, u))
        .filter((v) => FULL_READERS.includes(u.role) || v.userId === u.id || v.canDecide),
    );
  }),

  http.post(`${API}/audit/involvements`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['systemId', 'userId', 'kind', 'label', 'occurredOn']);
    if (ex) return ex;
    const self = b.userId === u.id;
    if (!self && !INVOLVEMENT_PROPOSERS.includes(u.role)) return forbidden(mt('Propongono i coinvolgimenti altrui il CAIO o Compliance; ognuno può dichiarare i propri'));
    const s = typeof b.systemId === 'string' ? db.systems.get(b.systemId) : undefined;
    if (!s || s.tenantId !== u.tenantId) return badField('systemId', mt('Impiego non valido'));
    const x = typeof b.userId === 'string' ? userById(b.userId) : null;
    if (!x || x.tenantId !== u.tenantId) return badField('userId', mt('Persona non valida'));
    if (!INVOLVEMENT_KIND_LABEL[b.kind]) return badField('kind', mt('Tipo di coinvolgimento non valido'));
    if (!isText(b.label, 5, 300)) return badField('label', mt('Descrivi il coinvolgimento (5–300 caratteri)'));
    if (!isDay(b.occurredOn)) return badField('occurredOn', mt('Data non valida'));
    if (b.occurredOn > today()) return badField('occurredOn', mt('La data non può essere futura'));
    const sid = s.listItem.id;
    // audit-0.5.0: al massimo 30 coinvolgimenti dichiarati da sé ancora attivi (oltre, li propone CAIO o Compliance)
    if (self && auDb.involvements.filter((i) => i.tenantId === u.tenantId && i.userId === u.id && i.selfDeclared && !i.revokedAt && i.status === 'confirmed').length >= SELF_DECLARATION_MAX) {
      return fail(409, 'SELF_DECLARATION_LIMIT', mt('Hai già {v} coinvolgimenti dichiarati da te ancora attivi', { v: SELF_DECLARATION_MAX }), { limit: SELF_DECLARATION_MAX });
    }
    if (!self) {
      if (verifiedPartiesOf(u.tenantId, sid).has(u.id)) return sodAud5(mt('Chi risponde dell’impiego, o vi è parte verificata in una verifica aperta o pianificata, non propone coinvolgimenti a carico di chi lo verifica'));
      const lim = pendingLimitFail(u.tenantId, u.id, x.id);
      if (lim) return lim;
    }
    const inv: Involvement = {
      id: newId(), tenantId: u.tenantId, systemId: sid, userId: x.id, kind: b.kind, label: b.label.trim(), date: b.occurredOn, recordedBy: u.id, recordedAt: nowIso(),
      revokedAt: null, revokedBy: null, revocationReason: null, status: self ? 'confirmed' : 'proposed', selfDeclared: self,
    };
    auDb.involvements.push(inv);
    const what = mt('{name} su {system} ({kind}) il {date}', { name: x.name, system: s.listItem.name, kind: INVOLVEMENT_KIND_LABEL[b.kind], date: fmtDay(b.occurredOn) });
    if (self) {
      involvementEvent(inv, u.id, 'audit.involvement_recorded', mt('Coinvolgimento dichiarato da sé: {what}', { what }), inv.label);
      const effective = within(inv.date);
      const affected = effective ? involvementTakesEffect(u.tenantId, sid, x.id, mt('coinvolgimento dichiarato da sé ({kind})', { kind: INVOLVEMENT_KIND_LABEL[b.kind] }), u.id) : [];
      return ok({ id: inv.id, status: 'confirmed', selfDeclared: true, affectedEngagements: affected, effective, confirmers: [] }, 201);
    }
    const confirmers = involvementConfirmationTask(inv, 'record', u.id);
    involvementEvent(inv, u.id, 'audit.involvement_proposed', mt('Coinvolgimento proposto da {v}: {what}. Non conta finché non lo conferma {confirmers}', { v: u.name, what, confirmers: confirmers.length ? confirmers[0].name : mt('una persona ammessa (nessuna oggi: né un CAIO senza conflitti né un membro del vertice)') }), inv.label);
    refreshAuditTasks();
    return ok({ id: inv.id, status: 'proposed', selfDeclared: false, affectedEngagements: [], effective: false, confirmers: personList(confirmers) }, 201);
  }),

  http.post(`${API}/audit/involvements/:id/revoke`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const x = auDb.involvements.find((i) => i.id === params.id && i.tenantId === u.tenantId);
    if (!x) return fail(404, 'NOT_FOUND', mt('Coinvolgimento non trovato'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['rationale']);
    if (ex) return ex;
    if (!isText(b.rationale, 20, 2000)) return badField('rationale', mt('Motiva la revoca (almeno 20 caratteri)'));
    if (!INVOLVEMENT_PROPOSERS.includes(u.role)) return forbidden(mt('Chiedono la revoca dei coinvolgimenti il CAIO o Compliance'));
    if (x.userId === u.id) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Non puoi revocare un coinvolgimento che riguarda te: lo fa un’altra persona'), { rule: 'SoD-AUD-1' });
    if (x.revokedAt) return fail(409, 'ALREADY_REVOKED', mt('Questo coinvolgimento è già revocato'));
    if (invStatus(x) === 'proposed') return fail(409, 'INVOLVEMENT_NOT_CONFIRMED', mt('Questo coinvolgimento è solo proposto e non conta: si conferma o si respinge'));
    if (invStatus(x) === 'rejected') return fail(409, 'INVOLVEMENT_REJECTED', mt('Questo coinvolgimento è stato respinto e non conta'));
    if (x.revocationRequestedBy) return fail(409, 'REVOCATION_PENDING', mt('La revoca di questo coinvolgimento è già chiesta: aspetta la conferma di una seconda persona'));
    if (verifiedPartiesOf(u.tenantId, x.systemId).has(u.id)) return sodAud5(mt('Chi risponde dell’impiego, o vi è parte verificata, non chiede la revoca dei coinvolgimenti su quell’impiego'));
    const lim = pendingLimitFail(u.tenantId, u.id, x.userId);
    if (lim) return lim;
    const why = b.rationale.trim();
    Object.assign(x, { revocationRequestedBy: u.id, revocationRequestedAt: nowIso(), revocationRequestReason: why });
    const confirmers = involvementConfirmationTask(x, 'revocation', u.id);
    involvementEvent(x, u.id, 'audit.involvement_revocation_requested', mt('Revoca chiesta da {v}: {userId} su {systemId} ({kind}). Vale quando la conferma {confirmers}', { v: u.name, userId: name(x.userId), systemId: sysName(x.systemId), kind: INVOLVEMENT_KIND_LABEL[x.kind] ?? x.kind, confirmers: confirmers.length ? confirmers[0].name : mt('una persona ammessa (nessuna oggi)') }), why);
    refreshAuditTasks();
    return ok({ id: x.id, revokedAt: null, revocationRequested: true, confirmers: personList(confirmers) }, 202);
  }),

  ...(['confirm', 'reject'] as const).map((decision) =>
    http.post(`${API}/audit/involvements/:id/${decision}`, async ({ request, params }) => {
      const u = guard(request);
      if (u instanceof Response) return u;
      const x = auDb.involvements.find((i) => i.id === params.id && i.tenantId === u.tenantId);
      if (!x) return fail(404, 'NOT_FOUND', mt('Coinvolgimento non trovato'));
      const b = await body(request);
      if (!b) return badField('body', mt('Corpo non valido'));
      const ex = extra(b, ['rationale']);
      if (ex) return ex;
      if (!isText(b.rationale, 10, 2000)) return badField('rationale', mt('Motiva la decisione (almeno 10 caratteri)'));
      const target = invPending(x);
      if (!target) return fail(409, 'NOTHING_TO_DECIDE', mt('Su questo coinvolgimento non c’è nulla da confermare'));
      const proposer = proposerOf(x);
      if (u.id === proposer) return sodAud5(target === 'record' ? mt('Chi propone un coinvolgimento non lo conferma: decide una seconda persona') : mt('Chi chiede la revoca non la conferma: decide una seconda persona'));
      if (u.id === x.userId) return sodAud5(mt('La persona interessata non decide sul proprio coinvolgimento: può aggiungere la sua osservazione'));
      const confirmers = confirmersOf(x, proposer);
      if (!confirmers.some((c) => c.id === u.id)) {
        return sodAud5(
          confirmers.length ? `Decide ${confirmers.map((c) => c.name).join(', ')}${confirmers[0].role === 'board' ? mt(' (organo di vertice)') : mt(' (CAIO non in conflitto con l’impiego)')}` : mt('Nessuno può decidere: né un CAIO senza conflitti con l’impiego né un membro del vertice'),
          { confirmers: personList(confirmers) },
        );
      }
      const why = b.rationale.trim();
      const who = name(x.userId);
      const sys = sysName(x.systemId);
      const kl = INVOLVEMENT_KIND_LABEL[x.kind] ?? x.kind;
      let affected: string[] = [];
      if (target === 'record') {
        Object.assign(x, { status: decision === 'confirm' ? 'confirmed' : 'rejected', decidedBy: u.id, decidedAt: nowIso(), decisionReason: why });
        if (decision === 'confirm' && within(x.date)) affected = involvementTakesEffect(x.tenantId, x.systemId, x.userId, mt('coinvolgimento confermato da {v} ({kl})', { v: u.name, kl }), u.id);
        involvementEvent(x, u.id, decision === 'confirm' ? 'audit.involvement_confirmed' : 'audit.involvement_rejected',
          decision === 'confirm' ? `${mt('Coinvolgimento confermato da {v}: {who} su {sys} ({kl}); ora conta per l’indipendenza', { v: u.name, who, sys, kl })}${affected.length ? mt(' (verifiche toccate: {list})', { list: affected.join(', ') }) : ''}` : mt('Coinvolgimento proposto respinto da {v}: {who} su {sys} ({kl}); non conta e resta nella storia', { v: u.name, who, sys, kl }), why);
      } else if (decision === 'confirm') {
        Object.assign(x, { revokedAt: nowIso(), revokedBy: u.id, revocationReason: x.revocationRequestReason ?? null });
        involvementEvent(x, u.id, 'audit.involvement_revoked', mt('Coinvolgimento revocato: {who} su {sys} ({kl}); chiesto da {revocationRequestedBy}, confermato da {v}', { who, sys, kl, revocationRequestedBy: name(x.revocationRequestedBy), v: u.name }), why);
      } else {
        involvementEvent(x, u.id, 'audit.involvement_revocation_rejected', mt('Revoca respinta da {v}: il coinvolgimento di {who} su {sys} resta valido', { v: u.name, who, sys }), why);
        Object.assign(x, { revocationRequestedBy: null, revocationRequestedAt: null, revocationRequestReason: null });
      }
      for (const t of db.tasks.values()) if (t.detail.status === 'open' && t.detail.resolves === `audit_involvement:${x.id}`) closeTask(t.detail.id, `${target}_${decision}`);
      refreshAuditTasks();
      return ok({ id: x.id, target, decision, status: invStatus(x), revokedAt: x.revokedAt, affectedEngagements: affected });
    }),
  ),

  http.post(`${API}/audit/involvements/:id/observation`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const x = auDb.involvements.find((i) => i.id === params.id && i.tenantId === u.tenantId);
    if (!x) return fail(404, 'NOT_FOUND', mt('Coinvolgimento non trovato'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['note']);
    if (ex) return ex;
    if (!isText(b.note, 5, 2000)) return badField('note', mt('Scrivi la tua osservazione (da 5 a 2000 caratteri)'));
    if (x.userId !== u.id) return forbidden(mt('Aggiunge l’osservazione solo la persona interessata dal coinvolgimento'));
    if (x.subjectNote) return fail(409, 'ALREADY_NOTED', mt('Hai già registrato la tua osservazione su questo coinvolgimento'));
    Object.assign(x, { subjectNote: b.note.trim(), subjectNoteAt: nowIso() });
    involvementEvent(x, u.id, 'audit.involvement_observation', mt('Osservazione di {v} sul coinvolgimento a suo carico su {systemId}', { v: u.name, systemId: sysName(x.systemId) }), x.subjectNote ?? null);
    return ok({ id: x.id, subjectNote: x.subjectNote, subjectNoteAt: x.subjectNoteAt });
  }),

  http.post(`${API}/audit/plans/:id/perimeter/refresh`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const p = planFor(u, String(params.id));
    if (p instanceof Response) return p;
    const b = (await body(request)) ?? {};
    const ex = extra(b, []);
    if (ex) return ex;
    if (p.status !== 'draft') return fail(409, 'PLAN_NOT_DRAFT', mt('Il perimetro si aggiorna solo sul piano in bozza: dopo l’approvazione gli impieghi nuovi entrano nel piano dell’anno successivo o in una verifica su richiesta'));
    if (!planView(p, u).permissions.canEdit) return forbidden(mt('Aggiorna il perimetro l’auditor che propone il piano, finché è in bozza'));
    const added = missingFromPerimeter(p);
    for (const sid of added) {
      const r = priorityOf(p.tenantId, sid, p.year);
      const free = auditorsOf(p.tenantId).find((x) => involvementsOf(p.tenantId, x.id, sid).length === 0);
      const rank = p.items.length + 1;
      p.items.push({
        id: newId(), systemId: sid, klass: r.klass, days: STANDARD_DAYS[r.klass], priorityScore: r.score, reasons: r.reasons, computedRank: rank, adoptedRank: rank, overrideRationale: null,
        quarter: 'q4', verificationType: 'first_party', leadAuditorId: free?.id ?? null, leadNote: free ? null : mt('Nessun auditor interno indipendente: serve un verificatore esterno'),
        needed: !!r.neededReason, neededReason: r.neededReason, engagementId: null,
      });
    }
    if (added.length) histP(p, u.id, 'audit_plan.perimeter_refreshed', mtp('Perimetro aggiornato: {added} aggiunto in coda all’ordine|Perimetro aggiornato: {added} aggiunti in coda all’ordine', added.length, { added: added.map((x) => sysName(x)).join(', ') }));
    refreshAuditTasks();
    return ok({ added, plan: planView(p, u) });
  }),

  http.get(`${API}/systems/:id/assurance`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const s = db.systems.get(String(params.id));
    if (!s || s.tenantId !== u.tenantId) return notFound();
    if (['hr', 'procurement'].includes(u.role)) return forbidden();
    if (u.role === 'system_owner' && s.listItem.ownerId !== u.id) return notFound();
    return ok(systemAssuranceView(u, s.listItem.id));
  }),
];
