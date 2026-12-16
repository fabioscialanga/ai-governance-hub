/**
 * Dati simulati del presidio «Usi non autorizzati» (Shadow AI, MVP 3 tappa 2): bozza di contratto shadow-0.1.0,
 * docs/contratto-api-shadow.md; specifica docs/analisi/10-mvp3/03-impieghi-non-autorizzati.md.
 *
 * Il backend conosce già il presidio `shadow_ai` (workflow v1 «3 casi rilevati», senza gate): qui il presidio dichiara
 * in più la funzione `shadow_cases`, e solo allora il frontend mostra le schermate e chiama queste rotte.
 *
 * Regole riprodotte (SH.2–SH.5): segnalazione anche anonima senza alcun identificativo (né nei dati, né nelle attività,
 * né nella storia) e con il solo giorno; controllo degli identificativi nei testi; quote in memoria; codice di seguito
 * casuale; caso a passi con gate; tre piani di tutela con attività a 4 ore; blocco tecnico solo con una condizione;
 * analisi del bisogno al responsabile dell'area (mai a HR); esito coerente; contributori in sola aggiunta (mai «l'ultimo
 * che scrive»); parti in causa dall'area confermata; riserva del vertice visibile; custode con sola uscita «rimanda»;
 * persona disattivata → riassegnazione; transizioni atomiche con `version`; isolamento per organizzazione; presidio
 * spento → 409; soglia di numerosità 5 sui conteggi.
 */
import { http, HttpResponse } from 'msw';
import { activeModules, db, isActiveUser, newId, onReset, SYS, U, userById, userDisabledHooks, USERS, type MockTask } from './data';
import { requestUser } from './auth';
import { mt, mtp } from './i18n';
import { locale } from '../i18n';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type User = NonNullable<ReturnType<typeof userById>>;

const API = '*/api/v1';
const MODULE = 'shadow_ai';
/** Funzione dichiarata dal server nel presidio: senza, il frontend non mostra nulla e non chiama nessuna rotta. */
export const SHADOW_FEATURE = 'shadow_cases';
export const ALFA = '10000000-0000-4000-8000-000000000001';
export const BETA = '10000000-0000-4000-8000-000000000002';
const EDITION: Record<string, 'enterprise' | 'light'> = { [ALFA]: 'enterprise', [BETA]: 'light' };
const K = 5;
const MONITORING_DAYS = 60;
const REPORTS_PER_DAY = 5;
const WRONG_CODES_PER_HOUR = 20;

/** Identificativi fissi della demo (servono ai test). */
export const SH = {
  sa1: 'f1000000-0000-4000-8000-000000000001',
  sa2: 'f1000000-0000-4000-8000-000000000002',
  sa3: 'f1000000-0000-4000-8000-000000000003',
  beta: 'f1000000-0000-4000-8000-000000000091',
  need1: 'f2000000-0000-4000-8000-000000000001',
};
export const OU = {
  cc: 'f3000000-0000-4000-8000-000000000001',
  sales: 'f3000000-0000-4000-8000-000000000002',
  it: 'f3000000-0000-4000-8000-000000000003',
  hr: 'f3000000-0000-4000-8000-000000000004',
  admin: 'f3000000-0000-4000-8000-000000000005',
  legal: 'f3000000-0000-4000-8000-000000000006',
  dir: 'f3000000-0000-4000-8000-000000000007',
  betaOps: 'f3000000-0000-4000-8000-000000000091',
  betaDir: 'f3000000-0000-4000-8000-000000000092',
};
const SYS_MEETINGS = '30000000-0000-4000-8000-000000000008';
const MARTA = '20000000-0000-4000-8000-000000000103';
const ANNA = '20000000-0000-4000-8000-000000000101';

/* ---------- Utilità ---------- */

const nowIso = () => new Date().toISOString();
const today = () => nowIso().slice(0, 10);
const dayStart = (d: string) => `${d.slice(0, 10)}T00:00:00.000Z`;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d.slice(0, 10)}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const addHours = (iso: string, h: number) => new Date(Date.parse(iso) + h * 3_600_000).toISOString();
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
const isText = (v: unknown, min = 1, max = 5000) => typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;
const validRationale = (v: unknown) => isText(v, 10, 5000);
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const fmtDay = (d: string | null | undefined) =>
  d ? new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', ...(d.slice(0, 4) !== today().slice(0, 4) ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(new Date(`${d.slice(0, 10)}T12:00:00Z`)) : '';
async function body(request: Request): Promise<Json> {
  try {
    const b = await request.json();
    return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
  } catch {
    return null;
  }
}
const extra = (b: Record<string, unknown>, allowed: string[]) => {
  const x = Object.keys(b).find((k) => !allowed.includes(k));
  return x ? badField(x, mt('Campo non previsto: {field}', { field: x })) : null;
};
/** Impronta non reversibile (FNV-1a a 64 bit, sufficiente per il mock): mai il valore in chiaro. */
function fingerprint(text: string) {
  let h = 0xcbf29ce484222325n;
  for (const ch of text) {
    h ^= BigInt(ch.codePointAt(0)!);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16);
}
/** SH.14: codice di seguito di 52 caratteri senza simboli ambigui, a gruppi di 4 (64 caratteri con i trattini). */
function followUpCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // senza lettere ambigue
  const bytes = new Uint8Array(52);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  return chars.match(/.{1,4}/g)!.join('-');
}

/** SH.14: il server ignora trattini e spazi (anche i codici corti già consegnati restano validi). */
const codeKey = (code: string) => code.toUpperCase().replace(/[\s-]/g, '');

/* ---------- Vocabolario ---------- */

export const ROLE_LABEL: Record<string, string> = { caio: 'CAIO', compliance: 'Compliance', security: 'Security', auditor: mt('Internal audit'), hr: 'HR', system_owner: mt('responsabile'), procurement: 'Procurement', board: mt('vertice') };
const CHANNEL_LABEL: Record<string, string> = { self_report: mt('segnalazione con nome'), anonymous_form: mt('segnalazione anonima'), expense_claim: mt('dalle note spese'), technical_detection: mt('rilevazione tecnica') };
const DATA_LABEL: Record<string, string> = {
  customer_personal_data: mt('dati di clienti'), employee_data: mt('dati di colleghi'), special_categories: mt('dati sanitari o particolari'), confidential_business: mt('informazioni riservate'),
  source_code: mt('codice sorgente'), research_results: mt('risultati di ricerca o di progetto'), public_info_only: mt('solo informazioni pubbliche'), dont_know: mt('non si sa'),
};
const OUTPUT_LABEL: Record<string, string> = { internal_drafts: mt('bozze interne'), sent_to_customers: mt('testi mandati a clienti'), decisions_on_persons: mt('decisioni su persone'), published: mt('contenuti pubblicati'), dont_know: mt('non si sa') };
const USERS_LABEL: Record<string, string> = { one: mt('una persona'), '2_5': mt('da 2 a 5 persone'), '6_20': mt('da 6 a 20 persone'), over_20: mt('più di 20 persone'), dont_know: mt('numero di persone non noto') };
const RISK_LABEL: Record<string, string> = { high: mt('alto'), medium: mt('medio'), low: mt('basso') };
const MEASURE_LABEL: Record<string, string> = { usage_guidance: mt('indicazioni d’uso'), data_restriction: mt('divieto di inserire certi dati'), specific_use_block: mt('stop a un uso preciso'), technical_tool_block: mt('blocco tecnico dello strumento') };
const PLANE_LABEL: Record<string, string> = { personalData: mt('Dati personali'), tradeSecret: mt('Segreti aziendali'), patentability: mt('Proprietà intellettuale e brevetti') };
const PLANE_OUTCOME_LABEL: Record<string, string> = {
  no_breach: mt('Nessuna violazione di dati personali'), breach_not_notifiable: mt('Violazione possibile ma non da comunicare (rischio improbabile)'), breach_notifiable: mt('Violazione da comunicare all’autorità entro 72 ore'),
  no_exposure: mt('Nessuna esposizione'), exposure_contained: mt('Esposizione limitata, misure prese'), exposure_serious: mt('Esposizione seria: servono misure urgenti'),
};
const PLANE_OUTCOMES: Record<string, string[]> = { personalData: ['no_breach', 'breach_not_notifiable', 'breach_notifiable'], ip: ['no_exposure', 'exposure_contained', 'exposure_serious'] };
export const OUTCOME_LABEL: Record<string, string> = {
  regularised: mt('Autorizzare lo strumento'), regularised_with_conditions: mt('Autorizzare con regole'), trial: mt('Sperimentare fino a una data'), authorised_alternative: mt('Indicare uno strumento già autorizzato'),
  discontinued: mt('Vietare lo strumento'), suspended: mt('Sospendere l’uso'), accepted_low_risk: mt('Accettare: rischio basso'),
};
const OUTCOME_HELP: Record<string, string> = {
  regularised: mt('Lo strumento entra nel registro come nuovo progetto, passando dal Wizard.'),
  regularised_with_conditions: mt('Come sopra, con regole d’uso precise finché servono.'),
  trial: mt('Si prova per un periodo limitato (al massimo 6 mesi), con regole; alla scadenza si decide.'),
  authorised_alternative: mt('Si indica uno strumento già autorizzato che copre lo stesso bisogno.'),
  discontinued: mt('Lo strumento non si usa più; va detto come si copre il bisogno.'),
  suspended: mt('Per un uso ad alto rischio con un rischio in atto: si ferma subito.'),
  accepted_low_risk: mt('Solo se il rischio è basso e si usano solo informazioni pubbliche.'),
};
const STEP_LABEL: Record<string, string> = {
  source_check: mt('Verifica della fonte'), risk: mt('Valutazione del rischio e delle tutele'), containment: mt('Contenimento'), block_decision: mt('Decisione sul blocco'), need: mt('Analisi del bisogno'),
  resolution: mt('Decisione'), regularisation: mt('Avvio del progetto'), monitoring: mt('Osservazione'), closure: mt('Chiusura'), closed: mt('Chiuso'),
};
const PERSONAL = ['customer_personal_data', 'employee_data', 'special_categories'];
const TRADE = ['confidential_business', 'source_code'];
const PATENT = ['research_results', 'source_code'];
const READ_ALL = ['caio', 'compliance', 'security', 'auditor', 'hr'];
const KEEPS_TOOL = ['regularised', 'regularised_with_conditions', 'trial', 'authorised_alternative'];
const NEEDS_PROJECT = ['regularised', 'regularised_with_conditions', 'trial'];

/* ---------- Archivio ---------- */

interface OrgUnit { id: string; tenantId: string; name: string; responsibleId: string | null }
interface Report {
  id: string; tenantId: string; kind: 'use' | 'need'; channel: string; toolName: string | null; toolUrlDomain: string | null; orgUnitId: string;
  whatWasEntered: string[]; outputsUsedFor: string[]; usersEstimateBand: string | null; needHint: string | null;
  /** solo per le segnalazioni con nome: MAI per le anonime */
  reporterUserId: string | null; codeHash: string; receivedOn: string; caseId: string | null; needId: string | null;
}
interface Hist { occurredOn: string; actorName: string; action: string; summary: string; rationale: string | null }
interface Sig { userId: string; on: string; outcome: 'cleared' | 'not_cleared'; rationale: string }
interface Plane { status: 'pending' | 'assessed'; taskId: string | null; assigneeId: string | null; dueAt: string | null; outcome: string | null; rationale: string | null; assessedBy: string | null; assessedOn: string | null; reserveReason: string | null }
interface Case {
  id: string; tenantId: string; code: string; version: number; toolName: string; toolUrlDomain: string | null;
  reportedOrgUnitId: string; orgUnitId: string; orgUnitConfirmed: boolean; detectedOn: string; detectedVia: string; usersEstimateBand: string;
  step: string; migrated: boolean;
  sourceCheck: { status: 'pending' | 'cleared' | 'not_cleared'; hr: Sig | null; dpo: Sig | null; uploaderId: string | null } | null;
  risk: { dataInvolved: string[]; outputsUsedFor: string[]; vendorLocation: string | null; specificRisk: string | null; noMarginChecks: { prohibitedPractice: string | null; highRiskWithRiskInUse: string | null }; protectionPlanes: Record<string, string>; savedOn: string | null };
  planes: Record<string, Plane>;
  containment: { measure: string | null; note: string | null; blockCondition: string | null; blockRationale: string | null; alternativeSystemId: string | null; proposedBy: string | null; blockDecision: { status: 'pending' | 'approved' | 'rejected'; decidedBy: string | null; on: string | null; rationale: string | null } | null; savedOn: string | null };
  need: { activity: string | null; frequency: string | null; expectedBenefit: string | null; hrConsulted: boolean; describedBy: string | null; describedOn: string | null };
  resolution: { outcome: string; rationale: string; conditions: string[]; alternativeSystemId: string | null; trialEndsOn: string | null; needCoveredHow: string | null; decidedBy: string; decidedOn: string; reserveReason: string | null } | null;
  regularisationSystemId: string | null; monitoringUntil: string | null; recurrences: number; closedOn: string | null; closedBy: string | null;
  /** contributori in sola aggiunta per passo (SoD-SH-1/3/4): mai «l'ultimo che scrive» */
  contributors: Record<string, string[]>;
  /** attività aperte del passo corrente (più d'una nella verifica della fonte) */
  stepTasks: string[];
  history: Hist[];
}
interface NeedRequest { id: string; tenantId: string; orgUnitId: string; toolName: string | null; needHint: string; receivedOn: string; status: 'open' | 'answered'; answer: string | null; answerSystemId: string | null; answerRationale: string | null; taskId: string | null }
interface Catalog { systemId: string; tenantId: string; allowedUses: string; allowedData: string[]; cautions: string; howToAccess: string; published: boolean }

export const shDb = {
  orgUnits: new Map<string, OrgUnit>(),
  reports: new Map<string, Report>(),
  cases: new Map<string, Case>(),
  needs: new Map<string, NeedRequest>(),
  catalog: new Map<string, Catalog>(),
  /** scheda di rilevazione per le rilevazioni tecniche, per organizzazione (base comune MVP 3) */
  technicalCollection: new Map<string, { code: string; status: 'missing' | 'draft' | 'active' }>(),
  /** designazioni (qualificatori): DPO e funzione proprietà industriale */
  qualifiers: new Map<string, { dpo: string[]; ip: string[] }>(),
  seq: new Map<string, number>(),
};
/** Contatori in memoria su impronta (utente + sale del giorno): non fanno parte dell'archivio e non si salvano. */
const quota = { salt: followUpCode(), reports: new Map<string, number>(), lookups: new Map<string, { count: number; since: number }>() };
const quotaKey = (userId: string) => fingerprint(`${quota.salt}|${today()}|${userId}`);

/* ---------- Regole: chi vede, chi fa ---------- */

const unit = (id: string | null | undefined) => (id ? shDb.orgUnits.get(id) ?? null : null);
const unitName = (id: string | null | undefined) => unit(id)?.name ?? mt('area non indicata');
const responsibleOf = (c: Case) => unit(c.orgUnitId)?.responsibleId ?? null;
/** Parte in causa: responsabile dell'area CONFERMATA (prima della conferma, di quella proposta, solo per la conferma). */
const isParty = (c: Case, userId: string) => responsibleOf(c) === userId;
const contributed = (c: Case, step: string, userId: string) => (c.contributors[step] ?? []).includes(userId);
function addContributor(c: Case, step: string, userId: string) {
  c.contributors[step] = [...new Set([...(c.contributors[step] ?? []), userId])];
}
const dpoOf = (tid: string) => (shDb.qualifiers.get(tid)?.dpo ?? []).filter(isActiveUser);
const ipOf = (tid: string) => (shDb.qualifiers.get(tid)?.ip ?? []).filter(isActiveUser);
const byRole = (tid: string, ...roles: string[]) => roles.flatMap((r) => tenantUsers(tid).filter((x) => x.role === r && isActiveUser(x.id)).map((x) => x.id));

interface Assign { userId: string; reserveReason: string | null; custodian: boolean }

/** Chi decide un passo da CAIO (blocco, esito): ammessi → vertice di riserva → CAIO custode (solo «rimanda»). */
function pickDecider(c: Case, excluded: Map<string, string>): Assign | null {
  const caios = byRole(c.tenantId, 'caio');
  const ok = caios.find((id) => !excluded.has(id));
  if (ok) return { userId: ok, reserveReason: null, custodian: false };
  const why = caios.map((id) => mt('il CAIO {name} {why}', { name: name(id), why: excluded.get(id) })).join('; ') || mt('non c’è un CAIO attivo');
  const board = byRole(c.tenantId, 'board').find((id) => !excluded.has(id));
  if (board) return { userId: board, reserveReason: mt('Decide il vertice perché {why}.', { why }), custodian: false };
  if (caios[0]) return { userId: caios[0], reserveReason: mt('Nessuno può decidere: {why} e non c’è un membro del vertice ammesso. Puoi solo rimandare il caso al passo precedente.', { why }), custodian: true };
  return null;
}

/** Assegnatario del passo, con il motivo della riserva quando l'ordinario non è ammesso. */
function pickFor(c: Case, step: string): Assign | null {
  const tid = c.tenantId;
  const party = responsibleOf(c);
  const reported = unit(c.reportedOrgUnitId)?.responsibleId ?? null;
  const firstCaio = (reason: string): Assign | null => {
    const caio = byRole(tid, 'caio').find((id) => id !== party);
    return caio ? { userId: caio, reserveReason: reason, custodian: false } : null;
  };
  if (step === 'risk') {
    const pool = byRole(tid, 'compliance', 'security').filter((id) => id !== party && id !== reported);
    return pool[0] ? { userId: pool[0], reserveReason: null, custodian: false } : firstCaio(mt('Valuta il CAIO perché nessuna persona di Compliance o Security è ammessa (sono responsabili dell’area segnalata o non sono attive).'));
  }
  if (step === 'containment') {
    const pool = byRole(tid, 'security', 'compliance').filter((id) => id !== party);
    return pool[0] ? { userId: pool[0], reserveReason: null, custodian: false } : firstCaio(mt('Contiene il CAIO perché nessuna persona di Security o Compliance è ammessa.'));
  }
  if (step === 'need' || step === 'regularisation') {
    if (party && isActiveUser(party)) return { userId: party, reserveReason: null, custodian: false };
    const caio = byRole(tid, 'caio')[0];
    const why = party ? mt('{name}, responsabile di {unit}, non è più attivo', { name: name(party), unit: unitName(c.orgUnitId) }) : mt('{unit} non ha un responsabile indicato', { unit: unitName(c.orgUnitId) });
    return caio ? { userId: caio, reserveReason: mt('Se ne occupa il CAIO perché {why}.', { why }), custodian: false } : null;
  }
  if (step === 'block_decision') {
    const ex = new Map<string, string>();
    for (const id of byRole(tid, 'caio', 'board')) {
      if (id === party) ex.set(id, mt('è responsabile dell’area segnalata ({unit})', { unit: unitName(c.orgUnitId) }));
      else if (contributed(c, 'risk', id)) ex.set(id, mt('ha valutato il rischio di questo caso'));
      else if (c.containment.proposedBy === id) ex.set(id, mt('ha proposto il blocco'));
    }
    return pickDecider(c, ex);
  }
  if (step === 'resolution') {
    const ex = new Map<string, string>();
    for (const id of byRole(tid, 'caio', 'board')) {
      if (id === party) ex.set(id, mt('è responsabile dell’area segnalata ({unit})', { unit: unitName(c.orgUnitId) }));
      else if (contributed(c, 'risk', id)) ex.set(id, mt('ha valutato il rischio di questo caso'));
    }
    return pickDecider(c, ex);
  }
  if (step === 'closure') {
    const involved = (id: string) => id === party || ['risk', 'containment', 'need', 'block', 'resolution'].some((s) => contributed(c, s, id));
    const pool = byRole(tid, 'compliance', 'auditor').filter((id) => !involved(id));
    if (pool[0]) return { userId: pool[0], reserveReason: null, custodian: false };
    const caio = byRole(tid, 'caio').find((id) => !involved(id));
    if (caio) return { userId: caio, reserveReason: mt('Chiude il CAIO perché Compliance e audit hanno già lavorato su questo caso.'), custodian: false };
    const board = byRole(tid, 'board').find((id) => !involved(id));
    return board ? { userId: board, reserveReason: mt('Chiude il vertice perché tutte le altre persone ammesse hanno già lavorato su questo caso.'), custodian: false } : null;
  }
  return null;
}

/** Chi firma la verifica della fonte: HR e DPO attivi, distinti, mai chi ha caricato la rilevazione. */
function pickSigner(c: Case, as: 'hr' | 'dpo'): Assign | null {
  const sc = c.sourceCheck!;
  const other = as === 'hr' ? sc.dpo?.userId : sc.hr?.userId;
  const pool = (as === 'hr' ? byRole(c.tenantId, 'hr') : dpoOf(c.tenantId)).filter((id) => id !== sc.uploaderId && id !== other);
  if (pool[0]) return { userId: pool[0], reserveReason: null, custodian: false };
  const caio = byRole(c.tenantId, 'caio')[0];
  return caio ? { userId: caio, reserveReason: as === 'hr' ? mt('Manca una persona di HR ammessa: il CAIO può solo dichiarare la fonte non utilizzabile.') : mt('Manca un DPO designato e attivo: il CAIO può solo dichiarare la fonte non utilizzabile.'), custodian: true } : null;
}

function canSeeCase(u: User, c: Case) {
  if (c.tenantId !== u.tenantId) return false;
  const assigned = [...db.tasks.values()].some((t) => t.detail.shadowCaseId === c.id && t.detail.assigneeId === u.id);
  if (u.role === 'board') return [...db.tasks.values()].some((t) => t.detail.shadowCaseId === c.id && t.detail.assigneeId === u.id && t.detail.status === 'open');
  if (READ_ALL.includes(u.role)) return true;
  if (isParty(c, u.id) || assigned) return true;
  return u.role === 'procurement' && [...shDb.reports.values()].some((r) => r.caseId === c.id && r.reporterUserId === u.id && r.channel === 'expense_claim');
}

/* ---------- Attività ---------- */

interface TaskText { title: string; why: (c: Case | null, u: string) => string; label: string }
const TASK_TEXT: Record<string, TaskText> = {
  shadow_ai_source: { title: mt('Verificare che la rilevazione tecnica sia legittima'), why: () => mt('Tocca a te perché la verifica della fonte la firmano due persone diverse: una di HR e il DPO.'), label: mt('Verifica la fonte') },
  shadow_ai_risk: { title: mt('Valutare il rischio e le tutele'), why: (_c, u) => mt('Tocca a te perché valuti i rischi per {who} e non sei responsabile dell’area segnalata.', { who: ROLE_LABEL[userById(u)?.role ?? ''] ?? mt('l’organizzazione') }), label: mt('Valuta il rischio') },
  shadow_ai_containment: { title: mt('Scegliere come contenere il rischio'), why: () => mt('Tocca a te perché le misure di contenimento le applica Security (o Compliance) e non sei responsabile dell’area segnalata.'), label: mt('Scegli la misura') },
  shadow_ai_block: { title: mt('Decidere il blocco tecnico dello strumento'), why: () => mt('Tocca a te perché bloccare uno strumento lo decide il CAIO, non chi lo propone.'), label: mt('Apri la decisione') },
  shadow_ai_plane_personal_data: { title: mt('Valutare se c’è una violazione di dati personali (entro 4 ore)'), why: () => mt('Tocca a te perché sei il DPO designato.'), label: mt('Valuta i dati personali') },
  shadow_ai_plane_ip: { title: mt('Valutare l’esposizione di segreti o risultati brevettabili (entro 4 ore)'), why: () => mt('Tocca a te perché sei la funzione proprietà industriale.'), label: mt('Valuta segreti e brevetti') },
  shadow_ai_need: { title: mt('Descrivere di che cosa c’è bisogno'), why: (c) => mt('Tocca a te perché sei responsabile di {unit}: chi conosce il lavoro sa che cosa serve.', { unit: c ? unitName(c.orgUnitId) : mt('quest’area') }), label: mt('Descrivi il bisogno') },
  shadow_ai_resolution: { title: mt('Decidere come coprire il bisogno'), why: () => mt('Tocca a te perché l’esito lo decide il CAIO, che non ha valutato il rischio.'), label: mt('Apri la decisione') },
  shadow_ai_regularisation: { title: mt('Avviare il progetto per lo strumento autorizzato'), why: (c) => mt('Tocca a te perché sei responsabile di {unit}.', { unit: c ? unitName(c.orgUnitId) : mt('quest’area') }), label: mt('Avvia il progetto') },
  shadow_ai_closure: { title: mt('Verificare che l’uso non si sia ripresentato e chiudere'), why: () => mt('Tocca a te perché chiude una persona che non ha gestito il caso.'), label: mt('Chiudi il caso') },
  shadow_ai_need_request: { title: mt('Rispondere a un bisogno raccontato'), why: () => mt('Tocca a te perché i nuovi strumenti li decide il CAIO.'), label: mt('Rispondi') },
  shadow_ai_population: { title: mt('Indicare chi va formato sull’uso dello strumento'), why: () => mt('Tocca a te perché la popolazione da formare la indica HR.'), label: mt('Apri l’attività') },
};

function makeTask(c: Case | null, o: { tenantId: string; category: string; kind?: string; assignee: Assign; dueDate: string | null; dueAt?: string | null; note: string; createdAt?: string; needId?: string; consequence?: string | null; complete?: boolean }) {
  const id = newId();
  const text = TASK_TEXT[o.category];
  const facts: Json[] = [{ label: mt('Perché tocca a te'), value: text.why(c, o.assignee.userId) }];
  if (c) facts.unshift({ label: mt('Caso'), value: `${c.code} · ${c.toolName} · ${unitName(c.orgUnitId)}` });
  if (o.assignee.reserveReason) facts.push({ label: mt('Riserva'), value: o.assignee.reserveReason, raw: o.assignee.custodian ? 'shadow_custodian' : 'shadow_reserve' });
  db.tasks.set(id, {
    tenantId: o.tenantId, waitingFor: new Set(), doneFor: new Set(), assessedBy: null,
    detail: {
      id, kind: o.kind ?? 'action', category: o.category, module: MODULE, title: text.title,
      summaryTitle: c ? `${text.title}: ${c.toolName} · ${unitName(c.orgUnitId)}` : text.title,
      context: mt('Usi non autorizzati'), note: o.note,
      dueDate: o.dueDate, dueAt: o.dueAt ?? null, status: 'open', outcome: null, systemId: null, systemName: null, systemShortName: null, workflowId: null, workflowType: null, currentStep: null, totalSteps: null, stepLabel: null,
      unmetConditions: 0, assigneeId: o.assignee.userId, assigneeName: name(o.assignee.userId), requestedByName: null, createdAt: o.createdAt ?? nowIso(), completedAt: null,
      consequenceIfIgnored: o.consequence ?? null, facts, evidenceId: null, controlId: null, workflow: null, conditions: [], allowedActions: o.complete ? ['complete'] : [], actionLabels: null,
      shadowCaseId: c?.id ?? null, shadowNeedId: o.needId ?? null, shadowReserve: !!o.assignee.reserveReason,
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
const openTask = (id: string | null | undefined) => {
  const t = id ? db.tasks.get(id) : undefined;
  return t && t.detail.status === 'open' ? t : null;
};
const stepAssignee = (c: Case) => c.stepTasks.map((id) => openTask(id)).filter(Boolean).map((t) => t!.detail.assigneeId as string);

function hist(c: Case, actor: User | null | 'anonymous' | 'system', action: string, summary: string, rationale: string | null = null, on = today()) {
  const actorName = actor === 'anonymous' ? mt('Segnalazione anonima') : actor === 'system' ? mt('Piattaforma') : actor ? actor.name : mt('Piattaforma');
  c.history.unshift({ occurredOn: on, actorName, action, summary, rationale });
}

const STEP_CATEGORY: Record<string, string> = { risk: 'shadow_ai_risk', containment: 'shadow_ai_containment', block_decision: 'shadow_ai_block', need: 'shadow_ai_need', resolution: 'shadow_ai_resolution', regularisation: 'shadow_ai_regularisation', closure: 'shadow_ai_closure' };
const STEP_DUE: Record<string, number> = { risk: 7, containment: 2, block_decision: 2, need: 28, resolution: 14, regularisation: 20, closure: 10 };

function stepNote(c: Case, step: string) {
  const hint = [...shDb.reports.values()].find((r) => r.caseId === c.id && r.needHint)?.needHint;
  switch (step) {
    case 'risk': return mt('{tool} è usato in {unit} ({users}). Indica quali dati sono coinvolti, che rischio c’è e quali tutele servono.', { tool: c.toolName, unit: unitName(c.orgUnitId), users: USERS_LABEL[c.usersEstimateBand] ?? mt('numero non noto') });
    case 'containment': return mt('Scegli una misura proporzionata a ciò che si è fatto con {tool}: rivolta alla condotta, non al solo uso.', { tool: c.toolName });
    case 'block_decision': return mt('È stato proposto di bloccare {tool} per {unit}. Se non decidi, resta in vigore la misura d’uso e lo strumento resta raggiungibile.', { tool: c.toolName, unit: unitName(c.orgUnitId) });
    case 'need': return hint ? mt('Nel tuo ufficio si usa {tool} per «{hint}». Descrivi di che cosa c’è bisogno: serve a trovare un’alternativa, non a sanzionare.', { tool: c.toolName, hint }) : mt('Nel tuo ufficio si usa {tool}. Descrivi di che cosa c’è bisogno: serve a trovare un’alternativa, non a sanzionare.', { tool: c.toolName });
    case 'resolution': return mt('Decidi come coprire il bisogno di {unit}: {tool}. Se non decidi, l’uso continua fuori dal registro.', { unit: unitName(c.orgUnitId), tool: c.toolName });
    case 'regularisation': return mt('Lo strumento è stato autorizzato: avvia il progetto nel Wizard e collegalo al caso.');
    case 'closure': return mt('L’osservazione di {days} giorni è finita: verifica che l’uso non si sia ripresentato e chiudi.', { days: MONITORING_DAYS });
    default: return '';
  }
}

/** Apre l'attività del passo corrente (chiude quelle del passo precedente). */
function enterStep(c: Case, step: string, actor: User | 'anonymous' | 'system', createdAt?: string) {
  for (const id of c.stepTasks) closeTask(id, 'completed');
  c.stepTasks = [];
  c.step = step;
  if (step === 'monitoring') {
    c.monitoringUntil = addDays(today(), MONITORING_DAYS);
    return;
  }
  if (step === 'closed') return;
  if (step === 'source_check') {
    for (const as of ['hr', 'dpo'] as const) {
      const p = pickSigner(c, as);
      if (!p) continue;
      c.stepTasks.push(makeTask(c, { tenantId: c.tenantId, category: 'shadow_ai_source', assignee: p, dueDate: addDays(today(), 5), note: mt('{tool} è stato rilevato da strumenti tecnici in {unit}. Prima di usare la rilevazione va verificato che sia legittima (informativa, Statuto dei lavoratori): firmano HR e il DPO.', { tool: c.toolName, unit: unitName(c.orgUnitId) }), createdAt }));
    }
    return;
  }
  const p = pickFor(c, step);
  if (!p) return;
  const kind = step === 'block_decision' || step === 'resolution' ? 'decision' : 'action';
  c.stepTasks.push(makeTask(c, { tenantId: c.tenantId, category: STEP_CATEGORY[step], kind, assignee: p, dueDate: addDays(today(), STEP_DUE[step] ?? 7), note: stepNote(c, step), createdAt, consequence: step === 'resolution' ? mt('Se non decidi, l’uso continua fuori dal registro e il caso resta tra gli usi non censiti.') : step === 'block_decision' ? mt('Se non decidi, resta in vigore solo la misura d’uso.') : null }));
  if (p.reserveReason) hist(c, actor === 'anonymous' ? 'system' : actor, 'shadow_ai.reserve_assigned', `${STEP_LABEL[step]}: ${p.reserveReason}`);
}

/* ---------- Gate ---------- */

interface Cond { key: string; label: string; satisfied: boolean; detail: string | null }
const relevantPlanes = (data: string[]) => [
  ...(data.some((d) => PERSONAL.includes(d)) ? ['personalData'] : []),
  ...(data.some((d) => TRADE.includes(d)) ? ['tradeSecret'] : []),
  ...(data.some((d) => PATENT.includes(d)) ? ['patentability'] : []),
];
function riskConditions(c: Case): Cond[] {
  const r = c.risk;
  const unknown = [
    !r.dataInvolved.length || r.dataInvolved.includes('dont_know') ? mt('dati coinvolti') : null,
    !r.outputsUsedFor.length || r.outputsUsedFor.includes('dont_know') ? mt('uso dei risultati') : null,
    !r.vendorLocation || r.vendorLocation === 'unknown' ? mt('dove ha sede il fornitore') : null,
    !r.specificRisk ? mt('livello di rischio') : null,
  ].filter(Boolean);
  const nm = r.noMarginChecks;
  const planes = relevantPlanes(r.dataInvolved).filter((p) => !r.protectionPlanes[p]);
  return [
    { key: 'area_confirmed', label: mt('Area confermata'), satisfied: c.orgUnitConfirmed, detail: c.orgUnitConfirmed ? null : mt('Conferma o correggi l’area indicata da chi ha segnalato.') },
    { key: 'data_known', label: mt('Dati, uso dei risultati, fornitore e rischio valutati (nessun «non so»)'), satisfied: unknown.length === 0, detail: unknown.length ? mt('Manca: {what}.', { what: unknown.join(', ') }) : null },
    { key: 'no_margin', label: mt('Escluse pratiche vietate e uso ad alto rischio con rischio in atto'), satisfied: !!nm.prohibitedPractice && !!nm.highRiskWithRiskInUse, detail: nm.prohibitedPractice && nm.highRiskWithRiskInUse ? null : mt('Rispondi alle due domande «senza margine».') },
    { key: 'planes_set', label: mt('Tutele valutate per i dati coinvolti'), satisfied: planes.length === 0, detail: planes.length ? mt('Indica: {what}.', { what: planes.map((p) => PLANE_LABEL[p].toLowerCase()).join(', ') }) : null },
  ];
}
function blockAllowed(c: Case, b: { blockCondition?: unknown; blockRationale?: unknown; alternativeSystemId?: unknown }): string | null {
  if (c.sourceCheck?.status === 'not_cleared') return mt('La rilevazione tecnica non è utilizzabile: si possono applicare solo misure d’uso, non il blocco.');
  if (b.blockCondition === 'risk_not_tolerable') return isText(b.blockRationale, 50, 2000) ? null : mt('Spiega in almeno 50 caratteri perché il rischio non può aspettare che il bisogno sia coperto.');
  if (b.blockCondition === 'alternative_available') {
    const entry = typeof b.alternativeSystemId === 'string' ? shDb.catalog.get(b.alternativeSystemId) : undefined;
    return entry && entry.tenantId === c.tenantId && entry.published ? null : mt('Indica lo strumento autorizzato che le persone possono usare al posto di questo.');
  }
  return mt('Bloccare lo strumento è ammesso solo se il rischio non può aspettare la soluzione del bisogno, oppure se un’alternativa autorizzata è già disponibile. Altrimenti scegli una misura d’uso.');
}
function needConditions(c: Case): Cond[] {
  const n = c.need;
  const ok = isText(n.activity, 20, 1000) && isText(n.frequency, 2, 200) && isText(n.expectedBenefit, 5, 1000);
  return [{ key: 'need_described', label: mt('Bisogno descritto: attività, frequenza, beneficio atteso'), satisfied: ok, detail: ok ? null : mt('Descrivi l’attività (almeno 20 caratteri), quanto spesso si fa e che cosa migliora.') }];
}
function outcomesFor(c: Case) {
  const nm = c.risk.noMarginChecks;
  const prohibited = nm.prohibitedPractice === 'yes';
  const highRisk = nm.highRiskWithRiskInUse === 'yes';
  const publishedAlt = [...shDb.catalog.values()].some((x) => x.tenantId === c.tenantId && x.published);
  return Object.keys(OUTCOME_LABEL).map((value) => {
    let reason: string | null = null;
    if (prohibited && value !== 'discontinued') reason = mt('Lo strumento è usato per una pratica vietata: si può solo vietarlo.');
    else if (highRisk && !['suspended', 'discontinued'].includes(value)) reason = mt('Uso ad alto rischio con un rischio in atto: si può solo sospendere o vietare.');
    else if (value === 'suspended' && !highRisk) reason = mt('La sospensione serve solo per un uso ad alto rischio con un rischio in atto.');
    else if (value === 'accepted_low_risk' && !(c.risk.specificRisk === 'low' && c.risk.dataInvolved.every((d) => d === 'public_info_only'))) reason = mt('Solo con rischio basso e solo informazioni pubbliche.');
    else if (value === 'authorised_alternative' && !publishedAlt) reason = mt('Non c’è ancora uno strumento autorizzato nel catalogo.');
    return { value, label: OUTCOME_LABEL[value], help: OUTCOME_HELP[value], allowed: !reason, reason };
  });
}
function resolutionConditions(c: Case, b: Json | null): Cond[] {
  const planesOpen = Object.entries(c.planes).filter(([, p]) => p.status === 'pending').map(([k]) => k);
  const out: Cond[] = [
    ...needConditions(c),
    { key: 'planes_assessed', label: mt('Tutele valutate da DPO e proprietà industriale'), satisfied: planesOpen.length === 0, detail: planesOpen.length ? mt('In attesa: {what}.', { what: planesOpen.map((p) => (p === 'personalData' ? mt('dati personali (DPO)') : mt('segreti e brevetti'))).join(', ') }) : null },
  ];
  if (b) {
    const o = outcomesFor(c).find((x) => x.value === b.outcome);
    let detail: string | null = !o ? mt('Scegli un esito.') : o.reason;
    if (!detail && b.outcome === 'authorised_alternative') {
      const e = typeof b.alternativeSystemId === 'string' ? shDb.catalog.get(b.alternativeSystemId) : undefined;
      if (!e || e.tenantId !== c.tenantId || !e.published) detail = mt('Indica lo strumento autorizzato da usare al posto di questo.');
    }
    if (!detail && ['regularised_with_conditions', 'trial'].includes(b.outcome) && !(Array.isArray(b.conditions) && b.conditions.some((x: unknown) => isText(x, 3, 500)))) detail = mt('Scrivi almeno una regola d’uso.');
    if (!detail && b.outcome === 'trial') {
      const max = addDays(today(), 183);
      if (typeof b.trialEndsOn !== 'string' || b.trialEndsOn <= today() || b.trialEndsOn > max) detail = mt('La sperimentazione finisce tra domani e 6 mesi: indica la data.');
    }
    if (!detail && b.outcome === 'discontinued' && !isText(b.needCoveredHow, 20, 1000)) detail = mt('Spiega come si copre il bisogno senza lo strumento (almeno 20 caratteri).');
    out.push({ key: 'outcome_consistent', label: mt('Esito coerente con rischio e dati coinvolti'), satisfied: !detail, detail });
  }
  return out;
}
const unmetOf = (conds: Cond[]) => conds.filter((x) => !x.satisfied).map(({ key, label, detail }) => ({ key, label, detail }));
const gateFail = (conds: Cond[]) => fail(409, 'GATE_NOT_SATISFIED', mt('Condizioni non soddisfatte: il passo non si chiude'), { unmet: unmetOf(conds) });

/* ---------- Identificativi nei testi ---------- */

const ID_PATTERNS: RegExp[] = [
  /[^\s@]+@[^\s@]+\.[^\s@]+/, // e-mail
  /(?:\+|\b)\d[\d\s.-]{7,}\d\b/, // telefono
  /\b[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]\b/i, // codice fiscale
  /\bmatr(?:icola|\.)?\s*[:n°#]*\s*\w*\d/i, // matricola
];
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
function personalIdentifier(tid: string, fields: Record<string, unknown>): string | null {
  for (const [field, v] of Object.entries(fields)) {
    const values = Array.isArray(v) ? v : [v];
    for (const x of values) {
      if (typeof x !== 'string' || !x.trim()) continue;
      if (ID_PATTERNS.some((re) => re.test(x))) return field;
      const t = ` ${norm(x)} `;
      for (const p of tenantUsers(tid)) {
        const parts = norm(p.name).split(' ');
        if (t.includes(` ${parts.join(' ')} `) || t.includes(` ${[...parts].reverse().join(' ')} `)) return field;
      }
    }
  }
  return null;
}
const identifierFail = (field: string) => fail(400, 'PERSONAL_IDENTIFIER_NOT_ALLOWED', mt('Hai scritto un indirizzo e-mail, un numero o il nome di una persona: toglilo, qui non servono.'), { field });

/* ---------- Viste ---------- */

const statusOfCase = (c: Case) => (c.step === 'closed' ? 'resolved' : c.resolution ? 'resolved' : c.step === 'risk' || c.step === 'source_check' ? 'received' : 'in_progress');
function waitingFor(c: Case) {
  const ids = stepAssignee(c);
  const id = ids[0];
  return id ? { name: name(id) ?? '—', roleLabel: ROLE_LABEL[userById(id)?.role ?? ''] ?? '' } : null;
}
function rowSentence(c: Case) {
  const w = waitingFor(c);
  const risk = c.risk.specificRisk ? mt('rischio {level}', { level: RISK_LABEL[c.risk.specificRisk] }) : mt('rischio da valutare');
  const contained = c.containment.measure ? mt('contenuto') : null;
  const state = c.step === 'closed'
    ? (c.resolution ? mt('chiuso: {outcome}', { outcome: lower(OUTCOME_LABEL[c.resolution.outcome]) }) : mt('chiuso'))
    : c.step === 'monitoring'
      ? mt('in osservazione fino al {date}', { date: fmtDay(c.monitoringUntil) })
      : c.step === 'source_check' && collectionOf(c.tenantId).status !== 'active'
        ? mt('fermo: manca la scheda di rilevazione attiva')
        : w ? (c.step === 'need' ? mt('in attesa dell’analisi del bisogno di {name}', { name: w.name }) : c.step === 'resolution' ? mt('in attesa della decisione di {name}', { name: w.name }) : mt('in attesa di: {step} di {name}', { step: lower(STEP_LABEL[c.step]), name: w.name })) : lower(STEP_LABEL[c.step]);
  return [c.toolName, unitName(c.orgUnitId), risk, contained, state].filter(Boolean).join(' · ');
}
function caseRow(c: Case, u: User) {
  return {
    id: c.id, code: c.code, toolName: c.toolName, orgUnitName: unitName(c.orgUnitId), detectedOn: c.detectedOn, channelLabel: CHANNEL_LABEL[c.detectedVia],
    specificRisk: c.risk.specificRisk, riskLabel: c.risk.specificRisk ? RISK_LABEL[c.risk.specificRisk] : null, step: c.step, stepLabel: STEP_LABEL[c.step],
    sentence: rowSentence(c), waitingFor: c.step === 'closed' || c.step === 'monitoring' ? null : waitingFor(c),
    myTurn: [...db.tasks.values()].some((t) => t.detail.shadowCaseId === c.id && t.detail.status === 'open' && t.detail.assigneeId === u.id),
    outcomeLabel: c.resolution ? OUTCOME_LABEL[c.resolution.outcome] : null,
  };
}
const collectionOf = (tid: string) => shDb.technicalCollection.get(tid) ?? { code: 'SCH-?', status: 'missing' as const };

function todoOf(u: User) {
  return [...db.tasks.values()]
    .filter((t) => t.tenantId === u.tenantId && t.detail.module === MODULE && t.detail.status === 'open' && t.detail.assigneeId === u.id && (t.detail.shadowCaseId || t.detail.shadowNeedId))
    .map((t) => {
      const d = t.detail;
      const c = d.shadowCaseId ? shDb.cases.get(d.shadowCaseId) ?? null : null;
      const n = d.shadowNeedId ? shDb.needs.get(d.shadowNeedId) ?? null : null;
      const text = TASK_TEXT[d.category];
      const reserve = (d.facts ?? []).find((f: Json) => f.raw === 'shadow_reserve' || f.raw === 'shadow_custodian')?.value ?? null;
      return {
        kind: d.category, heading: c ? `${text.title}: ${c.toolName} · ${unitName(c.orgUnitId)}` : n ? mt('{title} di {unit}', { title: text.title, unit: unitName(n.orgUnitId) }) : text.title,
        why: reserve ?? text.why(c, u.id), sentence: d.note, actionLabel: text.label, caseId: c?.id ?? null, caseCode: c?.code ?? null, needId: n?.id ?? null,
        taskId: d.id, dueDate: d.dueDate, dueAt: d.dueAt ?? null, reserve: !!reserve,
      };
    })
    .sort((a, b) => String(a.dueAt ?? a.dueDate ?? '9999').localeCompare(String(b.dueAt ?? b.dueDate ?? '9999')));
}

function indicators(tid: string) {
  const all = [...shDb.cases.values()].filter((c) => c.tenantId === tid);
  const covered = all.filter((c) => c.step === 'closed' && c.resolution && KEEPS_TOOL.includes(c.resolution.outcome) && c.recurrences === 0).length;
  return {
    covered: { numerator: covered, denominator: all.length, since: '2026-09-01', note: covered === 0 && all.length ? mt('Nessun caso è ancora chiuso dopo l’osservazione: un caso conta solo dopo {days} giorni senza ricadute.', { days: MONITORING_DAYS }) : mt('Conta solo i casi chiusi dopo l’osservazione, senza ricadute.') },
    officialRoute: tid === ALFA ? { medianDays: 19, declaredDays: 10, requests: 4, note: mt('Tempo calcolato dalla piattaforma sulle richieste degli ultimi 6 mesi, accanto a quello dichiarato.') } : { medianDays: null, declaredDays: null, requests: 0, note: mt('Ancora nessuna richiesta di un nuovo strumento.') },
  };
}

function overview(u: User) {
  const cases = [...shDb.cases.values()].filter((c) => c.tenantId === u.tenantId).map((c) => tick(c));
  const board = u.role === 'board';
  const visible = board ? [] : cases.filter((c) => canSeeCase(u, c));
  const open = visible.filter((c) => c.step !== 'closed').sort((a, b) => a.code.localeCompare(b.code));
  const closed = visible.filter((c) => c.step === 'closed');
  const todo = todoOf(u);
  const allOpen = cases.filter((c) => c.step !== 'closed');
  const lastClosed = cases.filter((c) => c.closedOn).sort((a, b) => String(b.closedOn).localeCompare(String(a.closedOn)))[0];
  const first = todo[0];
  const nextStep = first
    ? { heading: first.heading, sentence: first.sentence, why: first.why, meanwhile: null, dueDate: first.dueDate, dueAt: first.dueAt, waitingFor: null, primaryAction: { kind: first.caseId ? 'open_case' : first.needId ? 'answer_need' : 'open_task', label: first.actionLabel, caseId: first.caseId, step: null, taskId: first.taskId, needId: first.needId } }
    : allOpen.length
      ? { heading: mt('Niente da fare per te'), sentence: mtp('C’è un uso non autorizzato aperto: se ne occupano le persone indicate in ogni caso.|Ci sono {count} usi non autorizzati aperti: se ne occupano le persone indicate in ogni caso.', allOpen.length), why: null, meanwhile: mt('Se vedi usare uno strumento non autorizzato puoi segnalarlo, anche senza il tuo nome; gli strumenti che puoi già usare sono in «Strumenti che puoi usare».'), dueDate: null, dueAt: null, waitingFor: null, primaryAction: null }
      : { heading: mt('Nessun uso non autorizzato aperto'), sentence: lastClosed ? mt('Ultimo caso chiuso il {date}; nessuna ricaduta.', { date: fmtDay(lastClosed.closedOn) }) : mt('Non ci sono segnalazioni.'), why: null, meanwhile: mt('Se vedi usare uno strumento non autorizzato puoi segnalarlo, anche senza il tuo nome.'), dueDate: null, dueAt: null, waitingFor: null, primaryAction: null };
  const byChannel = ['anonymous_form', 'self_report', 'expense_claim', 'technical_detection'].map((ch) => {
    const n = [...shDb.reports.values()].filter((r) => r.tenantId === u.tenantId && r.channel === ch && r.kind === 'use').length;
    return { channel: ch, label: CHANNEL_LABEL[ch], count: n >= K || n === 0 ? n : null, band: n > 0 && n < K ? 'lt_k' : null };
  });
  return {
    notice: mt('Qui non si registrano nomi di persone.'),
    nextStep, todo,
    cases: open.map((c) => caseRow(c, u)),
    closedCases: closed.map((c) => caseRow(c, u)),
    needs: u.role === 'caio' ? [...shDb.needs.values()].filter((n) => n.tenantId === u.tenantId).map((n) => ({ id: n.id, orgUnitName: unitName(n.orgUnitId), toolName: n.toolName, needHint: n.needHint, receivedOn: n.receivedOn, status: n.status, answerLabel: n.answer ? NEED_ANSWER_LABEL[n.answer] : null })) : [],
    boardSummary: board
      ? { highRiskOpen: allOpen.filter((c) => c.risk.specificRisk === 'high').map((c) => ({ toolName: c.toolName, orgUnitName: ['one', '2_5'].includes(c.usersEstimateBand) ? null : unitName(c.orgUnitId) })) }
      : null,
    indicators: indicators(u.tenantId),
    reportsByChannel: byChannel,
    k: K,
    weakAnonymity: tenantUsers(u.tenantId).filter((x) => isActiveUser(x.id)).length < K,
    permissions: { canSeeCases: !board, canAnswerNeeds: u.role === 'caio' },
  };
}
const NEED_ANSWER_LABEL: Record<string, string> = { project_started: mt('Progetto avviato nel Wizard'), alternative: mt('Indicato uno strumento già autorizzato'), not_now: mt('Non per ora') };

function caseNextStep(c: Case, u: User) {
  const mine = [...db.tasks.values()].filter((t) => t.detail.shadowCaseId === c.id && t.detail.status === 'open' && t.detail.assigneeId === u.id);
  const t = mine.find((x) => c.stepTasks.includes(x.detail.id)) ?? mine[0];
  if (t) {
    const d = t.detail;
    const text = TASK_TEXT[d.category];
    const reserve = (d.facts ?? []).find((f: Json) => f.raw === 'shadow_reserve' || f.raw === 'shadow_custodian')?.value ?? null;
    const step = d.category === 'shadow_ai_plane_personal_data' || d.category === 'shadow_ai_plane_ip' ? 'planes' : d.category === 'shadow_ai_source' ? 'source_check' : c.step;
    return { heading: mt('Tocca a te: {what}', { what: lower(text.title) }), sentence: d.note, why: reserve ?? text.why(c, u.id), meanwhile: null, dueDate: d.dueDate, dueAt: d.dueAt ?? null, waitingFor: null, primaryAction: { kind: 'open_step', label: text.label, caseId: c.id, step, taskId: d.id, needId: null } };
  }
  if (c.step === 'closed') return { heading: mt('Caso chiuso'), sentence: c.resolution ? mt('Esito: {outcome}.', { outcome: lower(OUTCOME_LABEL[c.resolution.outcome]) }) : mt('Il caso è chiuso.'), why: null, meanwhile: mt('Niente da fare: se lo strumento torna a essere usato, una nuova segnalazione riapre il lavoro.'), dueDate: null, dueAt: null, waitingFor: null, primaryAction: null };
  if (c.step === 'monitoring') return { heading: mt('In osservazione fino al {date}', { date: fmtDay(c.monitoringUntil) }), sentence: mt('Se nello stesso ufficio lo stesso strumento viene segnalato di nuovo, il caso si riapre da solo.'), why: null, meanwhile: mt('Niente da fare per ora: alla fine dell’osservazione chiude una persona che non ha gestito il caso.'), dueDate: c.monitoringUntil, dueAt: null, waitingFor: null, primaryAction: null };
  if (c.step === 'source_check' && collectionOf(c.tenantId).status !== 'active') {
    return {
      heading: mt('Caso fermo: manca la scheda di rilevazione'), sentence: mt('Il caso nasce da una rilevazione tecnica. Finché la scheda «Rilevazioni tecniche di uso non autorizzato» non è attiva (finalità, informativa, verifica sullo Statuto dei lavoratori, firme di HR e DPO) la rilevazione non si può usare e il caso resta fermo.'),
      why: null, meanwhile: u.role === 'hr' || dpoOf(c.tenantId).includes(u.id) ? mt('Puoi dichiarare la fonte non utilizzabile: il caso prosegue solo con misure d’uso.') : mt('Niente: la scheda la preparano HR, Compliance o il CAIO e la firmano HR e il DPO.'), dueDate: null, dueAt: null, waitingFor: waitingFor(c), primaryAction: null,
    };
  }
  const w = waitingFor(c);
  const doing: Record<string, string> = {
    source_check: mt('firmare la verifica della fonte'), risk: mt('valutare il rischio e le tutele'), containment: mt('scegliere la misura di contenimento'), block_decision: mt('decidere sul blocco'),
    need: mt('descrivere il bisogno'), resolution: mt('decidere come coprire il bisogno'), regularisation: mt('avviare il progetto'), closure: mt('chiudere il caso'),
  };
  const meanwhile = u.role === 'hr' && c.step === 'need'
    ? mt('HR è consultata: se conosci il bisogno di {unit}, parlane con {who}. Da qui non devi fare nulla.', { unit: unitName(c.orgUnitId), who: w?.name ?? mt('chi lo descrive') })
    : u.role === 'board'
      ? mt('Niente: puoi leggere il riepilogo.')
      : mt('Niente: il caso avanza quando avrà finito. Se è urgente, scrivi direttamente a chi è indicato.');
  return { heading: w ? mt('In attesa di {name}', { name: w.name }) : mt('In attesa: {step}', { step: lower(STEP_LABEL[c.step]) }), sentence: w ? (w.roleLabel ? mt('Tocca a {name} ({role}) {doing}.', { name: w.name, role: w.roleLabel, doing: doing[c.step] ?? mt('proseguire') }) : mt('Tocca a {name} {doing}.', { name: w.name, doing: doing[c.step] ?? mt('proseguire') })) : mt('Nessuna persona è assegnata.'), why: null, meanwhile, dueDate: null, dueAt: null, waitingFor: w, primaryAction: null };
}

function stepsOf(c: Case) {
  const order = [
    ...(c.sourceCheck ? ['source_check'] : []), 'risk', 'containment',
    ...(c.containment.blockDecision || c.step === 'block_decision' ? ['block_decision'] : []),
    'need', 'resolution',
    ...(c.resolution && NEEDS_PROJECT.includes(c.resolution.outcome) ? ['regularisation'] : []),
    'monitoring', 'closure',
  ];
  const cur = c.step === 'closed' ? order.length : order.indexOf(c.step);
  const skipped = c.step === 'closed' && !c.monitoringUntil;
  const w = c.step !== 'closed' && c.step !== 'monitoring' ? waitingFor(c) : null;
  return order.map((key, i) => ({
    key, label: STEP_LABEL[key],
    state: skipped && (key === 'monitoring' || key === 'closure') ? 'skipped' : i < cur ? 'done' : i === cur ? 'current' : 'todo',
    // il mock non tiene la data di chiusura di ogni passo: null (il contratto la prevede)
    who: i === cur && w ? w.name : null, doneOn: null,
  }));
}

function planesView(c: Case, u: User) {
  return (['personalData', 'tradeSecret', 'patentability'] as const).map((key) => {
    const relevant = relevantPlanes(c.risk.dataInvolved).includes(key);
    const value = c.risk.protectionPlanes[key] ?? null;
    const slot = key === 'personalData' ? 'personalData' : 'ip';
    const p = c.planes[slot];
    const task = openTask(p?.taskId);
    const sentence = !relevant
      ? mt('Non pertinente per i dati indicati.')
      : !value
        ? mt('Da valutare con il rischio.')
        : value === 'no'
          ? mt('Nessuna esposizione secondo la valutazione del rischio.')
          : p?.status === 'assessed'
            ? `${PLANE_OUTCOME_LABEL[p.outcome ?? ''] ?? p.outcome} (${name(p.assessedBy)}, ${fmtDay(p.assessedOn)}).`
            : task ? mt('{who} valuta entro 4 ore: {name}.', { who: key === 'personalData' ? mt('Il DPO') : mt('La funzione proprietà industriale'), name: name(task.detail.assigneeId) }) : mt('{who} valuta entro 4 ore.', { who: key === 'personalData' ? mt('Il DPO') : mt('La funzione proprietà industriale') });
    return {
      key, label: PLANE_LABEL[key], relevant, value, status: p ? p.status : value && value !== 'no' ? 'pending' : null, assigneeName: task ? name(task.detail.assigneeId) : null,
      dueAt: task ? task.detail.dueAt : null, outcome: p?.outcome ?? null, outcomeLabel: p?.outcome ? PLANE_OUTCOME_LABEL[p.outcome] : null, reserveReason: p?.reserveReason ?? null, sentence,
      canAssess: !!task && task.detail.assigneeId === u.id, outcomes: PLANE_OUTCOMES[slot].map((o) => ({ value: o, label: PLANE_OUTCOME_LABEL[o] })),
    };
  });
}

function caseView(c: Case, u: User) {
  const tasksOf = (cat: string) => c.stepTasks.map(openTask).filter((t) => t && t.detail.category === cat).map((t) => t!);
  const isAssignee = (cat: string) => tasksOf(cat).some((t) => t.detail.assigneeId === u.id);
  const custodian = tasksOf(STEP_CATEGORY[c.step] ?? '').some((t) => t.detail.assigneeId === u.id && (t.detail.facts ?? []).some((f: Json) => f.raw === 'shadow_custodian'));
  const sc = c.sourceCheck;
  const coll = collectionOf(c.tenantId);
  const hint = [...shDb.reports.values()].filter((r) => r.caseId === c.id && r.needHint).map((r) => r.needHint)[0] ?? null;
  const alt = (id: string | null) => (id ? { systemId: id, name: db.systems.get(id)?.listItem.name ?? mt('Impiego') } : null);
  const usersLabel = USERS_LABEL[c.usersEstimateBand] ?? mt('numero non noto');
  const riskText = c.risk.specificRisk
    ? `${mt('Rischio {level}: {data}.', { level: RISK_LABEL[c.risk.specificRisk], data: c.risk.dataInvolved.map((d) => DATA_LABEL[d]).join(', ') || mt('dati non indicati') })} ${c.containment.measure ? (c.containment.note ? mt('Misura: {measure} («{note}»).', { measure: MEASURE_LABEL[c.containment.measure], note: c.containment.note }) : mt('Misura: {measure}.', { measure: MEASURE_LABEL[c.containment.measure] })) : mt('Nessuna misura ancora.')}`
    : mt('Rischio non ancora valutato.');
  const signSlot: 'hr' | 'dpo' | null = sc && c.step === 'source_check'
    ? tasksOf('shadow_ai_source').some((t) => t.detail.assigneeId === u.id)
      ? (u.role === 'hr' && !sc.hr ? 'hr' : dpoOf(c.tenantId).includes(u.id) && !sc.dpo ? 'dpo' : u.role === 'caio' ? (!sc.hr ? 'hr' : 'dpo') : null)
      : null
    : null;
  return {
    id: c.id, code: c.code, version: c.version, toolName: c.toolName, toolUrlDomain: c.toolUrlDomain,
    orgUnit: { id: c.orgUnitId, name: unitName(c.orgUnitId), confirmed: c.orgUnitConfirmed },
    detectedOn: c.detectedOn, detectedVia: c.detectedVia, channelLabel: CHANNEL_LABEL[c.detectedVia], usersLabel, step: c.step, stepLabel: STEP_LABEL[c.step], closed: c.step === 'closed', migrated: c.migrated,
    summary: {
      what: mt('{tool} usato in {unit} ({users}) · {channel} del {date}.', { tool: c.toolName, unit: unitName(c.orgUnitId), users: usersLabel, channel: CHANNEL_LABEL[c.detectedVia], date: fmtDay(c.detectedOn) }),
      risk: riskText,
      need: c.need.activity ? mt('Serve a: {activity} ({frequency}). Beneficio atteso: {benefit}.', { activity: c.need.activity, frequency: c.need.frequency, benefit: c.need.expectedBenefit }) : hint ? mt('Bisogno indicato da chi ha segnalato: «{hint}». Non ancora descritto dal responsabile.', { hint }) : mt('Bisogno non ancora descritto.'),
    },
    steps: stepsOf(c),
    sourceCheck: sc
      ? {
          status: sc.status, collection: { code: coll.code, status: coll.status, active: coll.status === 'active' },
          missing: coll.status === 'active' ? [] : [coll.status === 'missing' ? mt('Manca la scheda «Rilevazioni tecniche di uso non autorizzato».') : mt('La scheda {code} è in bozza.', { code: coll.code }), mt('Servono le firme di HR e del DPO sulla scheda.')],
          signatures: { hr: sc.hr ? { name: name(sc.hr.userId), on: sc.hr.on, outcome: sc.hr.outcome } : null, dpo: sc.dpo ? { name: name(sc.dpo.userId), on: sc.dpo.on, outcome: sc.dpo.outcome } : null },
          aggregatedCounts: sc.status === 'cleared' ? usersLabel : null,
        }
      : null,
    risk: { ...c.risk, contributors: (c.contributors.risk ?? []).map((id) => name(id)), relevantPlanes: relevantPlanes(c.risk.dataInvolved), conditions: riskConditions(c) },
    planes: planesView(c, u),
    containment: {
      measure: c.containment.measure, measureLabel: c.containment.measure ? MEASURE_LABEL[c.containment.measure] : null, note: c.containment.note,
      blockCondition: c.containment.blockCondition, blockRationale: c.containment.blockRationale, alternative: alt(c.containment.alternativeSystemId),
      blockDecision: c.containment.blockDecision ? { status: c.containment.blockDecision.status, decidedByName: name(c.containment.blockDecision.decidedBy), on: c.containment.blockDecision.on, rationale: c.containment.blockDecision.rationale } : null,
      contributors: (c.contributors.containment ?? []).map((id) => name(id)), onlyUsageMeasures: sc?.status === 'not_cleared',
    },
    need: { ownerName: name(responsibleOf(c)), ...c.need, describedByName: name(c.need.describedBy), hint, conditions: needConditions(c) },
    resolution: c.resolution
      ? { ...c.resolution, outcomeLabel: OUTCOME_LABEL[c.resolution.outcome], decidedByName: name(c.resolution.decidedBy), alternative: alt(c.resolution.alternativeSystemId) }
      : null,
    regularisation: c.resolution && NEEDS_PROJECT.includes(c.resolution.outcome) ? { system: alt(c.regularisationSystemId), wizardHref: '/wizard' } : null,
    monitoring: c.monitoringUntil ? { until: c.monitoringUntil, recurrences: c.recurrences } : null,
    reports: [...shDb.reports.values()].filter((r) => r.caseId === c.id).map((r) => ({ channelLabel: CHANNEL_LABEL[r.channel], receivedOn: r.receivedOn, needHint: r.needHint, usersLabel: r.usersEstimateBand ? USERS_LABEL[r.usersEstimateBand] : null })),
    outcomes: outcomesFor(c),
    resolutionConditions: resolutionConditions(c, null),
    options: {
      orgUnits: [...shDb.orgUnits.values()].filter((o) => o.tenantId === c.tenantId).map((o) => ({ id: o.id, name: o.name })),
      catalog: [...shDb.catalog.values()].filter((x) => x.tenantId === c.tenantId && x.published).map((x) => ({ systemId: x.systemId, name: db.systems.get(x.systemId)?.listItem.name ?? mt('Impiego') })),
      systems: db.tenants[c.tenantId].systemOrder.map((id) => ({ id, name: db.systems.get(id)!.listItem.name })),
    },
    history: c.history,
    nextStep: caseNextStep(c, u),
    permissions: {
      canAssessRisk: c.step === 'risk' && isAssignee('shadow_ai_risk') && !custodian,
      canContain: c.step === 'containment' && isAssignee('shadow_ai_containment') && !custodian,
      canDecideBlock: c.step === 'block_decision' && isAssignee('shadow_ai_block'),
      blockCustodian: c.step === 'block_decision' && custodian,
      canAssessPlane: planesView(c, u).filter((p) => p.canAssess).map((p) => p.key),
      canSignSource: signSlot,
      canDescribeNeed: c.step === 'need' && isAssignee('shadow_ai_need'),
      canDecide: c.step === 'resolution' && isAssignee('shadow_ai_resolution'),
      decisionCustodian: c.step === 'resolution' && custodian,
      canLinkSystem: c.step === 'regularisation' && isAssignee('shadow_ai_regularisation'),
      canClose: c.step === 'closure' && isAssignee('shadow_ai_closure'),
    },
    edition: EDITION[c.tenantId] ?? 'enterprise',
  };
}

/** Orologio (nel backend è il giro delle scadenze): fine dell'osservazione → passo di chiusura. */
function tick(c: Case) {
  if (c.step === 'monitoring' && c.monitoringUntil && c.monitoringUntil <= today()) {
    enterStep(c, 'closure', 'system');
    c.version += 1;
  }
  return c;
}

/* ---------- Effetti ---------- */

function afterResolution(c: Case, u: User) {
  const r = c.resolution!;
  // Competenze: chi usava lo strumento entra nella popolazione rilevante (la indica HR: la piattaforma non conosce i nomi)
  if (KEEPS_TOOL.includes(r.outcome) && activeModules(c.tenantId).includes('people')) {
    const hr = byRole(c.tenantId, 'hr')[0];
    if (hr) {
      makeTask(c, {
        tenantId: c.tenantId, category: 'shadow_ai_population', assignee: { userId: hr, reserveReason: null, custodian: false }, dueDate: addDays(today(), 30), complete: true,
        note: mt('In {unit} si usava {tool}. Le persone che lo usavano entrano nella popolazione da formare con la base «Uso non autorizzato emerso»: aggiungile in Persone e competenze. La piattaforma non conosce i loro nomi.', { unit: unitName(c.orgUnitId), tool: c.toolName }),
      });
    }
  }
  if (NEEDS_PROJECT.includes(r.outcome)) enterStep(c, 'regularisation', u);
  else if (EDITION[c.tenantId] === 'light' && c.risk.specificRisk === 'low') {
    enterStep(c, 'closed', u);
    c.closedOn = today();
    hist(c, 'system', 'shadow_ai.closed', mt('Chiuso all’esito: in light i casi a rischio basso non hanno osservazione'));
  } else enterStep(c, 'monitoring', u);
}

function newCase(tid: string, o: { toolName: string; toolUrlDomain: string | null; orgUnitId: string; detectedVia: string; usersEstimateBand: string; dataInvolved: string[]; outputsUsedFor: string[]; detectedOn: string; technical?: { uploaderId: string } }): Case {
  const n = (shDb.seq.get(tid) ?? 0) + 1;
  shDb.seq.set(tid, n);
  const c: Case = {
    id: newId(), tenantId: tid, code: `SA-${o.detectedOn.slice(0, 4)}-${String(n).padStart(3, '0')}`, version: 1, toolName: o.toolName, toolUrlDomain: o.toolUrlDomain,
    reportedOrgUnitId: o.orgUnitId, orgUnitId: o.orgUnitId, orgUnitConfirmed: false, detectedOn: o.detectedOn, detectedVia: o.detectedVia, usersEstimateBand: o.usersEstimateBand, step: 'risk', migrated: false,
    sourceCheck: o.technical ? { status: 'pending', hr: null, dpo: null, uploaderId: o.technical.uploaderId } : null,
    risk: { dataInvolved: o.dataInvolved.filter((d) => d !== 'dont_know'), outputsUsedFor: o.outputsUsedFor.filter((d) => d !== 'dont_know'), vendorLocation: null, specificRisk: null, noMarginChecks: { prohibitedPractice: null, highRiskWithRiskInUse: null }, protectionPlanes: {}, savedOn: null },
    planes: {}, containment: { measure: null, note: null, blockCondition: null, blockRationale: null, alternativeSystemId: null, proposedBy: null, blockDecision: null, savedOn: null },
    need: { activity: null, frequency: null, expectedBenefit: null, hrConsulted: false, describedBy: null, describedOn: null },
    resolution: null, regularisationSystemId: null, monitoringUntil: null, recurrences: 0, closedOn: null, closedBy: null, contributors: {}, stepTasks: [], history: [],
  };
  shDb.cases.set(c.id, c);
  return c;
}

/* ---------- Seed ---------- */

function seedCase(c: Case) {
  shDb.cases.set(c.id, c);
  const n = Number(c.code.slice(-3));
  shDb.seq.set(c.tenantId, Math.max(shDb.seq.get(c.tenantId) ?? 0, n));
}
function seedReport(r: Omit<Report, 'id' | 'codeHash' | 'needId'> & { code: string; needId?: string | null }) {
  const { code, ...rest } = r;
  shDb.reports.set(newId(), { ...rest, id: newId(), codeHash: fingerprint(codeKey(code)), needId: r.needId ?? null });
}
const blankCase = (o: Partial<Case> & Pick<Case, 'id' | 'tenantId' | 'code' | 'toolName' | 'orgUnitId' | 'detectedOn' | 'detectedVia' | 'usersEstimateBand' | 'step'>): Case => ({
  version: 1, toolUrlDomain: null, reportedOrgUnitId: o.orgUnitId, orgUnitConfirmed: true, migrated: false, sourceCheck: null,
  risk: { dataInvolved: [], outputsUsedFor: [], vendorLocation: null, specificRisk: null, noMarginChecks: { prohibitedPractice: null, highRiskWithRiskInUse: null }, protectionPlanes: {}, savedOn: null },
  planes: {}, containment: { measure: null, note: null, blockCondition: null, blockRationale: null, alternativeSystemId: null, proposedBy: null, blockDecision: null, savedOn: null },
  need: { activity: null, frequency: null, expectedBenefit: null, hrConsulted: false, describedBy: null, describedOn: null },
  resolution: null, regularisationSystemId: null, monitoringUntil: null, recurrences: 0, closedOn: null, closedBy: null, contributors: {}, stepTasks: [], history: [],
  ...o,
});

/** Codici dei casi dimostrativi (per provare «Segui la tua segnalazione»). */
export const DEMO_CODES = { sa1: 'DEMO-SA01-ANON-CODE', sa2: 'DEMO-SA02-SPESE-CODE' };

function seed() {
  for (const k of Object.keys(shDb) as (keyof typeof shDb)[]) (shDb[k] as Map<string, unknown>).clear();
  quota.reports.clear();
  quota.lookups.clear();
  quota.salt = followUpCode();
  for (const tid of [ALFA, BETA]) {
    const m = (db.tenants[tid]?.modules ?? []).find((x: Json) => x.key === MODULE);
    if (m) {
      m.features = [...new Set([...(m.features ?? []), SHADOW_FEATURE])];
      m.label = mt('Usi non autorizzati');
      m.description = mt('Segnalazioni anche anonime degli strumenti AI usati senza autorizzazione: si limita il rischio e si copre il bisogno che rivelano.');
      m.activationRequiresSecondApproval = true;
    }
    // il riquadro v1 «Shadow AI · 3 casi rilevati» è sostituito dai casi (SH.7)
  }
  const units: [string, string, string, string | null][] = [
    [OU.cc, ALFA, mt('Customer care'), U.sara], [OU.sales, ALFA, mt('Vendite'), U.rinaldi], [OU.it, ALFA, mt('Sistemi informativi'), U.paolo], [OU.hr, ALFA, mt('Risorse umane'), U.davide],
    [OU.admin, ALFA, mt('Amministrazione e acquisti'), U.chiara], [OU.legal, ALFA, mt('Legale e compliance'), U.laura], [OU.dir, ALFA, mt('Direzione'), U.franco],
    [OU.betaOps, BETA, mt('Operazioni'), U.luca], [OU.betaDir, BETA, mt('Direzione'), ANNA],
  ];
  for (const [id, tenantId, nm, responsibleId] of units) shDb.orgUnits.set(id, { id, tenantId, name: nm, responsibleId });
  shDb.qualifiers.set(ALFA, { dpo: [U.laura], ip: [] });
  shDb.qualifiers.set(BETA, { dpo: [MARTA], ip: [] });
  shDb.technicalCollection.set(ALFA, { code: 'SCH-003', status: 'missing' });
  shDb.technicalCollection.set(BETA, { code: 'SCH-B03', status: 'missing' });
  shDb.catalog.set(SYS.supportoClienti, {
    systemId: SYS.supportoClienti, tenantId: ALFA, published: true,
    allowedUses: mt('Bozze di risposta ai clienti, riepilogo delle richieste, ricerca nella base di conoscenza.'),
    allowedData: ['customer_personal_data', 'public_info_only'],
    cautions: mt('Rileggi sempre la bozza prima di inviarla. Non inserire dati sanitari o particolari.'),
    howToAccess: mt('Dal gestionale dell’assistenza, pulsante «Suggerisci risposta». Accesso già attivo per Customer care.'),
  });
  shDb.catalog.set(SYS.analisi, {
    systemId: SYS.analisi, tenantId: ALFA, published: true,
    allowedUses: mt('Riassunto e confronto di documenti e contratti interni, estrazione di scadenze.'),
    allowedData: ['confidential_business', 'public_info_only'],
    cautions: mt('I risultati vanno controllati da chi conosce il documento. Non usarlo per decisioni su persone.'),
    howToAccess: mt('Chiedi l’accesso al tuo responsabile: lo abilita Sistemi informativi in un giorno lavorativo.'),
  });

  /* SA-2026-001 · Customer care · anonima · alto · contenuto · bisogno a Sara Vitale */
  const sa1 = blankCase({
    id: SH.sa1, tenantId: ALFA, code: 'SA-2026-001', toolName: mt('Assistente di scrittura in versione gratuita'), orgUnitId: OU.cc, detectedOn: '2026-11-24', detectedVia: 'anonymous_form', usersEstimateBand: '2_5', step: 'need', version: 4,
    risk: { dataInvolved: ['customer_personal_data'], outputsUsedFor: ['internal_drafts', 'sent_to_customers'], vendorLocation: 'non_eu', specificRisk: 'high', noMarginChecks: { prohibitedPractice: 'no', highRiskWithRiskInUse: 'no' }, protectionPlanes: { personalData: 'yes' }, savedOn: '2026-11-25' },
    planes: { personalData: { status: 'assessed', taskId: null, assigneeId: U.laura, dueAt: null, outcome: 'breach_not_notifiable', rationale: mt('Nomi e numeri d’ordine di pochi clienti, nessun dato particolare: rischio per le persone improbabile.'), assessedBy: U.laura, assessedOn: '2026-11-25', reserveReason: null } },
    containment: { measure: 'data_restriction', note: mt('Divieto di inserire dati dei clienti, comunicato all’area'), blockCondition: null, blockRationale: null, alternativeSystemId: null, proposedBy: null, blockDecision: null, savedOn: '2026-11-25' },
    contributors: { risk: [U.laura], containment: [U.paolo] },
  });
  sa1.history = [
    { occurredOn: '2026-11-28', actorName: mt('Piattaforma'), action: 'shadow_ai.migrated', summary: mt('Caso nato dall’istanza «3 casi rilevati»: l’analisi del bisogno passa da HR al responsabile dell’area (HR resta consultata)'), rationale: null },
    { occurredOn: '2026-11-25', actorName: 'Paolo Greco', action: 'shadow_ai.containment_saved', summary: mt('Misura: divieto di inserire certi dati'), rationale: mt('Divieto di inserire dati dei clienti, comunicato all’area') },
    { occurredOn: '2026-11-25', actorName: 'Laura Conti', action: 'shadow_ai.plane_assessed', summary: mt('Dati personali: violazione possibile ma non da comunicare'), rationale: mt('Nomi e numeri d’ordine di pochi clienti, nessun dato particolare: rischio per le persone improbabile.') },
    { occurredOn: '2026-11-25', actorName: 'Laura Conti', action: 'shadow_ai.risk_saved', summary: mt('Rischio alto: dati di clienti; area confermata (Customer care)'), rationale: null },
    { occurredOn: '2026-11-24', actorName: mt('Segnalazione anonima'), action: 'shadow_ai.report_received', summary: mt('Segnalazione ricevuta'), rationale: null },
  ];
  seedCase(sa1);
  sa1.stepTasks = [makeTask(sa1, { tenantId: ALFA, category: 'shadow_ai_need', assignee: { userId: U.sara, reserveReason: null, custodian: false }, dueDate: '2026-12-10', note: stepNote(sa1, 'need'), createdAt: '2026-11-28T09:00:00.000Z' })];
  seedReport({ tenantId: ALFA, kind: 'use', channel: 'anonymous_form', toolName: sa1.toolName, toolUrlDomain: null, orgUnitId: OU.cc, whatWasEntered: ['customer_personal_data'], outputsUsedFor: ['sent_to_customers'], usersEstimateBand: '2_5', needHint: mt('rispondere più in fretta alle email dei clienti'), reporterUserId: null, receivedOn: '2026-11-24', caseId: SH.sa1, code: DEMO_CODES.sa1 });

  /* SA-2026-002 · Vendite · dalle spese · medio · autorizzato con regole · in osservazione */
  const sa2 = blankCase({
    id: SH.sa2, tenantId: ALFA, code: 'SA-2026-002', toolName: mt('Estensione di trascrizione delle riunioni'), orgUnitId: OU.sales, detectedOn: '2026-11-20', detectedVia: 'expense_claim', usersEstimateBand: '6_20', step: 'monitoring', version: 7,
    risk: { dataInvolved: ['confidential_business'], outputsUsedFor: ['internal_drafts'], vendorLocation: 'non_eu', specificRisk: 'medium', noMarginChecks: { prohibitedPractice: 'no', highRiskWithRiskInUse: 'no' }, protectionPlanes: { tradeSecret: 'yes' }, savedOn: '2026-11-21' },
    planes: { ip: { status: 'assessed', taskId: null, assigneeId: U.franco, dueAt: null, outcome: 'exposure_contained', rationale: mt('Contenuti di offerte già inviate; nessun progetto riservato.'), assessedBy: U.franco, assessedOn: '2026-11-21', reserveReason: mt('Manca la funzione proprietà industriale designata: valuta il CAIO.') } },
    containment: { measure: 'usage_guidance', note: mt('Niente riunioni con clienti registrate fino all’accordo sul trattamento dei dati'), blockCondition: null, blockRationale: null, alternativeSystemId: null, proposedBy: null, blockDecision: null, savedOn: '2026-11-21' },
    need: { activity: mt('Sintesi delle riunioni commerciali interne e delle azioni da seguire'), frequency: mt('ogni giorno, 3–4 riunioni'), expectedBenefit: mt('circa mezz’ora al giorno per venditore, meno dimenticanze'), hrConsulted: true, describedBy: U.rinaldi, describedOn: '2026-11-24' },
    resolution: { outcome: 'regularised_with_conditions', rationale: mt('Il bisogno è reale e ricorrente: si autorizza con regole e si porta lo strumento nel registro.'), conditions: [mt('Niente riunioni con clienti finché non c’è l’accordo sul trattamento dei dati')], alternativeSystemId: null, trialEndsOn: null, needCoveredHow: null, decidedBy: U.franco, decidedOn: '2026-11-28', reserveReason: null },
    regularisationSystemId: SYS_MEETINGS, monitoringUntil: '2027-01-27',
    contributors: { risk: [U.laura], containment: [U.paolo], need: [U.rinaldi], resolution: [U.franco] },
  });
  sa2.history = [
    { occurredOn: '2026-11-30', actorName: 'Marco Rinaldi', action: 'shadow_ai.regularisation_linked', summary: mt('Collegato l’impiego «Sintesi riunioni (sperimentazione)»: inizia l’osservazione di 60 giorni'), rationale: null },
    { occurredOn: '2026-11-28', actorName: 'Franco Serra', action: 'shadow_ai.resolved', summary: mt('Esito: autorizzare con regole'), rationale: mt('Il bisogno è reale e ricorrente: si autorizza con regole e si porta lo strumento nel registro.') },
    { occurredOn: '2026-11-24', actorName: 'Marco Rinaldi', action: 'shadow_ai.need_described', summary: mt('Bisogno descritto'), rationale: null },
    { occurredOn: '2026-11-21', actorName: 'Laura Conti', action: 'shadow_ai.risk_saved', summary: mt('Rischio medio: informazioni riservate'), rationale: null },
    { occurredOn: '2026-11-20', actorName: mt('Piattaforma'), action: 'shadow_ai.report_received', summary: mt('Segnalazione ricevuta dalle note spese'), rationale: null },
  ];
  seedCase(sa2);
  seedReport({ tenantId: ALFA, kind: 'use', channel: 'expense_claim', toolName: sa2.toolName, toolUrlDomain: null, orgUnitId: OU.sales, whatWasEntered: ['confidential_business'], outputsUsedFor: ['internal_drafts'], usersEstimateBand: '6_20', needHint: null, reporterUserId: U.chiara, receivedOn: '2026-11-20', caseId: SH.sa2, code: DEMO_CODES.sa2 });

  /* SA-2026-003 · Sistemi informativi · rilevazione tecnica · fermo alla verifica della fonte */
  const sa3 = blankCase({
    id: SH.sa3, tenantId: ALFA, code: 'SA-2026-003', toolName: mt('Assistente di programmazione personale'), orgUnitId: OU.it, detectedOn: '2026-11-26', detectedVia: 'technical_detection', usersEstimateBand: '6_20', step: 'source_check', migrated: true, orgUnitConfirmed: false,
    sourceCheck: { status: 'pending', hr: null, dpo: null, uploaderId: U.paolo },
    containment: { measure: null, note: mt('Comunicata all’area la misura generale «non inserire codice proprietario»'), blockCondition: null, blockRationale: null, alternativeSystemId: null, proposedBy: null, blockDecision: null, savedOn: null },
  });
  sa3.history = [
    { occurredOn: '2026-11-28', actorName: mt('Piattaforma'), action: 'shadow_ai.migrated', summary: mt('Caso nato dall’istanza «3 casi rilevati»: la rilevazione tecnica aspetta la verifica della fonte; i conteggi non sono conservati'), rationale: null },
    { occurredOn: '2026-11-26', actorName: 'Paolo Greco', action: 'shadow_ai.report_received', summary: mt('Rilevazione tecnica aggregata (da 6 a 20 persone)'), rationale: null },
  ];
  seedCase(sa3);
  sa3.stepTasks = [
    makeTask(sa3, { tenantId: ALFA, category: 'shadow_ai_source', assignee: { userId: U.davide, reserveReason: null, custodian: false }, dueDate: '2026-12-10', note: mt('L’assistente di programmazione è stato rilevato dal proxy aziendale in Sistemi informativi. Prima di usare la rilevazione va verificato che sia legittima: manca la scheda di rilevazione attiva, quindi il caso è fermo.'), createdAt: '2026-11-28T09:00:00.000Z' }),
    makeTask(sa3, { tenantId: ALFA, category: 'shadow_ai_source', assignee: { userId: U.laura, reserveReason: null, custodian: false }, dueDate: '2026-12-10', note: mt('Come DPO firmi la verifica della fonte dopo HR. Manca la scheda di rilevazione attiva: il caso è fermo.'), createdAt: '2026-11-28T09:00:00.000Z' }),
  ];

  /* Bisogno raccontato (Vendite): risponde il CAIO */
  const need: NeedRequest = { id: SH.need1, tenantId: ALFA, orgUnitId: OU.sales, toolName: null, needHint: mt('Tradurre le offerte in inglese e tedesco senza aspettare l’agenzia'), receivedOn: '2026-12-02', status: 'open', answer: null, answerSystemId: null, answerRationale: null, taskId: null };
  shDb.needs.set(need.id, need);
  need.taskId = makeTask(null, { tenantId: ALFA, category: 'shadow_ai_need_request', assignee: { userId: U.franco, reserveReason: null, custodian: false }, dueDate: '2026-12-16', note: mt('Una persona di {unit} racconta: «{hint}». Puoi avviare un nuovo progetto, indicare uno strumento già autorizzato o rispondere «non per ora».', { unit: unitName(need.orgUnitId), hint: need.needHint }), needId: need.id, createdAt: '2026-12-02T00:00:00.000Z' });

  /* Beta (light, presidio spento): caso chiuso con il canarino */
  const b = blankCase({
    id: SH.beta, tenantId: BETA, code: 'SA-2026-001', toolName: 'Traduttore online CANARY-BETA-SA', orgUnitId: OU.betaOps, detectedOn: '2026-10-10', detectedVia: 'self_report', usersEstimateBand: '2_5', step: 'closed',
    risk: { dataInvolved: ['public_info_only'], outputsUsedFor: ['published'], vendorLocation: 'eu', specificRisk: 'low', noMarginChecks: { prohibitedPractice: 'no', highRiskWithRiskInUse: 'no' }, protectionPlanes: {}, savedOn: '2026-10-12' },
    containment: { measure: 'usage_guidance', note: mt('Solo testi già pubblici'), blockCondition: null, blockRationale: null, alternativeSystemId: null, proposedBy: null, blockDecision: null, savedOn: '2026-10-12' },
    need: { activity: mt('Tradurre le pagine pubbliche del sito delle spedizioni'), frequency: mt('una volta al mese'), expectedBenefit: mt('niente attese per le traduzioni'), hrConsulted: false, describedBy: U.luca, describedOn: '2026-10-14' },
    resolution: { outcome: 'accepted_low_risk', rationale: mt('Solo testi pubblici, rischio basso: si accetta con l’indicazione d’uso.'), conditions: [], alternativeSystemId: null, trialEndsOn: null, needCoveredHow: null, decidedBy: ANNA, decidedOn: '2026-10-20', reserveReason: null },
    closedOn: '2026-10-20', contributors: { risk: [MARTA], containment: [MARTA], need: [U.luca], resolution: [ANNA] },
  });
  b.history = [{ occurredOn: '2026-10-20', actorName: 'Anna Ricci', action: 'shadow_ai.resolved', summary: mt('Esito: accettare, rischio basso (chiuso all’esito: edizione light)'), rationale: null }];
  seedCase(b);
}
onReset.push(seed);
seed();

/* ---------- Agganci per gli altri file del mock ---------- */

/** Blocco `shadowAi` di GET /dashboard (SH.7): null a presidio spento. */
export function shadowDashboard(u: User) {
  if (!isOn(u.tenantId)) return null;
  const o = overview(u);
  const open = [...shDb.cases.values()].filter((c) => c.tenantId === u.tenantId && c.step !== 'closed');
  return {
    openCases: open.length, highRiskOpen: open.filter((c) => c.risk.specificRisk === 'high').length, myTurn: o.todo.length > 0,
    heading: o.nextStep.heading, sentence: o.nextStep.sentence, why: o.nextStep.why, actionLabel: o.nextStep.primaryAction?.label ?? null,
    caseId: o.nextStep.primaryAction?.caseId ?? null, taskId: o.nextStep.primaryAction?.taskId ?? null,
    covered: { numerator: o.indicators.covered.numerator, denominator: o.indicators.covered.denominator },
  };
}
/** Con la funzione dichiarata, la riga v1 «Shadow AI · 3 casi rilevati» non compare più tra i percorsi. */
export function shadowReplacesV1(tenantId: string) {
  return !!(db.tenants[tenantId]?.modules ?? []).find((m: Json) => m.key === MODULE && (m.features ?? []).includes(SHADOW_FEATURE));
}
/** Le attività del presidio si chiudono dalla pagina del caso (come Fornitori e Verifiche). */
export function shadowCompleteGuard(t: MockTask): Response | null {
  const d = t.detail;
  if (d.module !== MODULE || !(d.shadowCaseId || d.shadowNeedId) || d.category === 'shadow_ai_population') return null;
  return fail(409, 'COMPLETE_FROM_OBJECT', mt('Questa attività si chiude da sola quando fai il lavoro nella pagina del caso'));
}
/** Solo per i test e la demo: attiva la scheda di rilevazione tecnica, designa la funzione proprietà industriale, accorcia l'osservazione. */
export const shadowTestHooks = {
  setCollection(tid: string, status: 'missing' | 'draft' | 'active') {
    shDb.technicalCollection.set(tid, { code: collectionOf(tid).code, status });
  },
  setIpOfficer(tid: string, userId: string) {
    shDb.qualifiers.set(tid, { dpo: shDb.qualifiers.get(tid)?.dpo ?? [], ip: [userId] });
  },
  endMonitoring(caseId: string) {
    const c = shDb.cases.get(caseId);
    if (c) c.monitoringUntil = addDays(today(), -1);
  },
};

/** Persona disattivata (T-191): le attività aperte dei casi passano al prossimo ammesso, con il motivo. */
userDisabledHooks.push((userId) => {
  for (const c of shDb.cases.values()) {
    for (const [i, id] of c.stepTasks.entries()) {
      const t = openTask(id);
      if (!t || t.detail.assigneeId !== userId) continue;
      const p = t.detail.category === 'shadow_ai_source' ? pickSigner(c, (t.detail.facts ?? []).length && userById(userId)?.role === 'hr' ? 'hr' : 'dpo') : pickFor(c, c.step);
      if (!p || p.userId === userId) continue;
      closeTask(id, 'reassigned');
      c.stepTasks[i] = makeTask(c, { tenantId: c.tenantId, category: t.detail.category, kind: t.detail.kind, assignee: { ...p, reserveReason: p.reserveReason ?? mt('Riassegnata: {name} non è più attivo.', { name: name(userId) }) }, dueDate: t.detail.dueDate, note: t.detail.note });
      hist(c, 'system', 'shadow_ai.reassigned', mt('{step}: passa a {to} perché {from} non è più attivo', { step: STEP_LABEL[c.step], to: name(p.userId), from: name(userId) }));
      c.version += 1;
    }
    for (const p of Object.values(c.planes)) {
      const t = openTask(p.taskId);
      if (!t || t.detail.assigneeId !== userId) continue;
      const caio = byRole(c.tenantId, 'caio')[0];
      if (!caio) continue;
      closeTask(p.taskId, 'reassigned');
      p.taskId = makeTask(c, { tenantId: c.tenantId, category: t.detail.category, assignee: { userId: caio, reserveReason: mt('Riassegnata: {name} non è più attivo.', { name: name(userId) }), custodian: false }, dueDate: t.detail.dueDate, dueAt: t.detail.dueAt, note: t.detail.note });
      p.assigneeId = caio;
      c.version += 1;
    }
  }
});

/* ---------- Rotte ---------- */

function guard(request: Request): User | Response {
  const u = requestUser(request);
  if (!u) return unauthorized();
  if (!isOn(u.tenantId)) return fail(409, 'MODULE_INACTIVE', mt('Il presidio Usi non autorizzati non è attivo'), { module: MODULE });
  return u;
}
function caseFor(u: User, id: string): Case | Response {
  const c = shDb.cases.get(id);
  if (!c || c.tenantId !== u.tenantId) return notFound();
  if (!canSeeCase(u, c)) return u.role === 'board' ? forbidden(mt('Il vertice vede il quadro d’insieme; il dettaglio dei casi lo seguono CAIO, Compliance, Security e audit')) : notFound();
  return tick(c);
}
/** Scrittura su un caso: versione attesa (transizioni atomiche) e passo. */
function writable(c: Case, b: Json, step: string | null): Response | null {
  if (typeof b?.version !== 'number') return badField('version', mt('Manca la versione del caso letta'));
  if (b.version !== c.version) return fail(409, 'CASE_STATE_CHANGED', mt('Il caso è cambiato mentre lo guardavi: ricarica la pagina'), { version: c.version });
  if (step && c.step !== step) return fail(409, 'STEP_CLOSED', mt('Questo passo non è aperto: il caso è a «{step}»', { step: STEP_LABEL[c.step] }), { step: c.step });
  return null;
}
function segregation(c: Case, u: User, rule: string, message: string) {
  hist(c, u, 'shadow_ai.segregation_refused', mt('Tentativo respinto ({rule})', { rule }));
  return fail(403, 'SEGREGATION_OF_DUTIES', message, { rule });
}
const assignedTo = (c: Case, u: User, cat: string) => c.stepTasks.map(openTask).find((t) => t && t.detail.category === cat && t.detail.assigneeId === u.id) ?? null;
const view = (c: Case, u: User) => ok(caseView(c, u));
const ARR = (v: unknown, allowed: string[]) => Array.isArray(v) && v.every((x) => typeof x === 'string' && allowed.includes(x));

export const shadowHandlers = [
  http.get(`${API}/shadow-ai`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    return ok(overview(u));
  }),

  http.get(`${API}/shadow-ai/org-units`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    return ok([...shDb.orgUnits.values()].filter((o) => o.tenantId === u.tenantId).map((o) => ({ id: o.id, name: o.name })));
  }),

  http.post(`${API}/shadow-ai/reports`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['kind', 'anonymous', 'toolName', 'toolUrlDomain', 'orgUnitId', 'whatWasEntered', 'outputsUsedFor', 'usersEstimateBand', 'needHint', 'fromExpenses']);
    if (ex) return ex;
    if (b.kind !== 'use' && b.kind !== 'need') return badField('kind', mt('Indica se segnali un uso o racconti un bisogno'));
    if (typeof b.anonymous !== 'boolean') return badField('anonymous', mt('Indica se la segnalazione è anonima'));
    const ou = typeof b.orgUnitId === 'string' ? unit(b.orgUnitId) : null;
    if (!ou || ou.tenantId !== u.tenantId) return badField('orgUnitId', mt('Scegli l’ufficio'));
    if (b.kind === 'use' || b.toolName !== undefined) {
      if (!isText(b.toolName, 2, 120)) return badField('toolName', mt('Scrivi come si chiama lo strumento (da 2 a 120 caratteri)'));
    }
    if (b.toolUrlDomain !== undefined && b.toolUrlDomain !== null && !(typeof b.toolUrlDomain === 'string' && /^[a-z0-9.-]{3,120}$/i.test(b.toolUrlDomain))) return badField('toolUrlDomain', mt('Indica solo il dominio (es. esempio.com)'));
    if (b.kind === 'use') {
      if (!ARR(b.whatWasEntered, Object.keys(DATA_LABEL)) || !b.whatWasEntered.length) return badField('whatWasEntered', mt('Scegli che cosa ci si inserisce'));
      if (!ARR(b.outputsUsedFor, Object.keys(OUTPUT_LABEL)) || !b.outputsUsedFor.length) return badField('outputsUsedFor', mt('Scegli che cosa si fa con le risposte'));
      if (!Object.keys(USERS_LABEL).includes(b.usersEstimateBand)) return badField('usersEstimateBand', mt('Scegli quante persone lo usano, più o meno'));
      if (b.needHint !== undefined && b.needHint !== null && !isText(b.needHint, 0, 500)) return badField('needHint', mt('Al massimo 500 caratteri'));
    } else {
      if (!isText(b.needHint, 10, 500)) return badField('needHint', mt('Racconta che cosa ti serve (da 10 a 500 caratteri)'));
      if (b.whatWasEntered !== undefined || b.outputsUsedFor !== undefined || b.usersEstimateBand !== undefined) return badField('whatWasEntered', mt('Per un bisogno non servono queste risposte'));
    }
    if (b.fromExpenses !== undefined && (b.fromExpenses !== true || u.role !== 'procurement' || b.anonymous)) return badField('fromExpenses', mt('Le segnalazioni dalle note spese le fa Procurement, con il nome'));
    const idField = personalIdentifier(u.tenantId, { toolName: b.toolName, needHint: b.needHint });
    if (idField) return identifierFail(idField);
    // quota in memoria su impronta: niente identificativi salvati
    const qk = quotaKey(u.id);
    const used = quota.reports.get(qk) ?? 0;
    if (used >= REPORTS_PER_DAY) return fail(429, 'REPORT_QUOTA_EXCEEDED', mt('Hai già inviato {n} segnalazioni oggi: riprova domani.', { n: REPORTS_PER_DAY }), { limit: REPORTS_PER_DAY });
    quota.reports.set(qk, used + 1);

    const anonymous = b.anonymous === true;
    const day = today();
    const code = followUpCode();
    const channel = anonymous ? 'anonymous_form' : b.fromExpenses ? 'expense_claim' : 'self_report';
    const report: Report = {
      id: newId(), tenantId: u.tenantId, kind: b.kind, channel, toolName: b.toolName ? String(b.toolName).trim() : null, toolUrlDomain: b.toolUrlDomain ?? null, orgUnitId: ou.id,
      whatWasEntered: b.whatWasEntered ?? [], outputsUsedFor: b.outputsUsedFor ?? [], usersEstimateBand: b.usersEstimateBand ?? null, needHint: b.needHint ? String(b.needHint).trim() : null,
      reporterUserId: anonymous ? null : u.id, codeHash: fingerprint(codeKey(code)), receivedOn: day, caseId: null, needId: null,
    };
    // shadow-0.1.0 SH.5 regola 6: neanche una segnalazione nominativa mostra l'autore a chi gestisce il caso
    const actor = anonymous ? ('anonymous' as const) : ('system' as const);
    const created = anonymous ? dayStart(day) : undefined;
    if (b.kind === 'need') {
      const n: NeedRequest = { id: newId(), tenantId: u.tenantId, orgUnitId: ou.id, toolName: report.toolName, needHint: report.needHint!, receivedOn: day, status: 'open', answer: null, answerSystemId: null, answerRationale: null, taskId: null };
      shDb.needs.set(n.id, n);
      const caio = byRole(u.tenantId, 'caio')[0];
      if (caio) n.taskId = makeTask(null, { tenantId: u.tenantId, category: 'shadow_ai_need_request', assignee: { userId: caio, reserveReason: null, custodian: false }, dueDate: addDays(day, 14), note: mt('Una persona di {unit} racconta: «{hint}». Puoi avviare un nuovo progetto, indicare uno strumento già autorizzato o rispondere «non per ora».', { unit: ou.name, hint: n.needHint }), needId: n.id, createdAt: created });
      report.needId = n.id;
      shDb.reports.set(report.id, report);
      return ok({ followUpCode: code, kind: 'need', receivedOn: day, message: mt('Grazie. Il CAIO ti risponderà: con questo codice puoi vedere la risposta.'), weakAnonymity: anonymous && tenantUsers(u.tenantId).filter((x) => isActiveUser(x.id)).length < K }, 201);
    }
    // stesso strumento × stessa area entro 30 giorni → si unisce; durante l'osservazione → ricaduta
    const tool = norm(report.toolName!);
    const same = [...shDb.cases.values()].find((c) => c.tenantId === u.tenantId && c.orgUnitId === ou.id && norm(c.toolName) === tool && c.step !== 'closed' && (c.step === 'monitoring' || c.detectedOn >= addDays(day, -30)));
    if (same) {
      report.caseId = same.id;
      shDb.reports.set(report.id, report);
      hist(same, actor, 'shadow_ai.report_received', mt('Nuova segnalazione dello stesso strumento ({channel})', { channel: CHANNEL_LABEL[channel] }), null, day);
      if (same.step === 'monitoring') {
        same.recurrences += 1;
        hist(same, 'system', 'shadow_ai.reopened', mt('Ricaduta durante l’osservazione: il caso torna all’analisi del bisogno'), null, day);
        same.monitoringUntil = null;
        enterStep(same, 'need', 'system', created);
      }
      same.version += 1;
    } else {
      const c = newCase(u.tenantId, { toolName: report.toolName!, toolUrlDomain: report.toolUrlDomain, orgUnitId: ou.id, detectedVia: channel, usersEstimateBand: report.usersEstimateBand ?? 'dont_know', dataInvolved: report.whatWasEntered, outputsUsedFor: report.outputsUsedFor, detectedOn: day });
      report.caseId = c.id;
      shDb.reports.set(report.id, report);
      hist(c, actor, 'shadow_ai.report_received', anonymous ? mt('Segnalazione ricevuta') : mt('Segnalazione ricevuta ({channel})', { channel: CHANNEL_LABEL[channel] }), null, day);
      hist(c, 'system', 'shadow_ai.case_opened', mt('Caso aperto dalla segnalazione'), null, day);
      enterStep(c, 'risk', actor, created);
    }
    return ok({ followUpCode: code, kind: 'use', receivedOn: day, message: mt('Grazie. Con questo codice puoi vedere come prosegue. Non è collegato al tuo nome.'), weakAnonymity: anonymous && tenantUsers(u.tenantId).filter((x) => isActiveUser(x.id)).length < K }, 201);
  }),

  http.get(`${API}/shadow-ai/reports/status/:code`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const lk = quotaKey(u.id);
    const q = quota.lookups.get(lk);
    const fresh = q && Date.now() - q.since < 3_600_000 ? q : { count: 0, since: Date.now() };
    if (fresh.count >= WRONG_CODES_PER_HOUR) return fail(429, 'LOOKUP_QUOTA_EXCEEDED', mt('Troppi codici sbagliati: riprova tra un’ora.'));
    const h = fingerprint(codeKey(String(params.code)));
    const r = [...shDb.reports.values()].find((x) => x.codeHash === h && x.tenantId === u.tenantId);
    if (!r) {
      quota.lookups.set(lk, { count: fresh.count + 1, since: fresh.since });
      return notFound();
    }
    if (r.kind === 'need') {
      const n = r.needId ? shDb.needs.get(r.needId) : undefined;
      const answered = n?.status === 'answered';
      return ok({
        kind: 'need', status: answered ? 'resolved' : 'received', statusLabel: answered ? mt('Risposta data') : mt('Ricevuto'), receivedOn: r.receivedOn,
        outcomeText: answered ? (n!.answer === 'alternative' ? mt('Puoi usare uno strumento già autorizzato: {name}.', { name: db.systems.get(n!.answerSystemId ?? '')?.listItem.name ?? mt('vedi «Strumenti che puoi usare»') }) : n!.answer === 'project_started' ? mt('È stato avviato un progetto per uno strumento che copra il tuo bisogno.') : mt('Per ora non si avvia un nuovo strumento. Il bisogno resta registrato.')) : mt('Il CAIO deve ancora rispondere.'),
      });
    }
    const c = r.caseId ? shDb.cases.get(r.caseId) : undefined;
    const status = c ? statusOfCase(tick(c)) : 'received';
    const res = c?.resolution;
    const outcomeText = res
      ? res.outcome === 'authorised_alternative'
        ? mt('Al posto di questo strumento puoi usare {name}: lo trovi in «Strumenti che puoi usare».', { name: db.systems.get(res.alternativeSystemId ?? '')?.listItem.name ?? mt('uno strumento autorizzato') })
        : NEEDS_PROJECT.includes(res.outcome)
          ? mt('Lo strumento verrà autorizzato con alcune regole: le trovi presto in «Strumenti che puoi usare».')
          : res.outcome === 'accepted_low_risk'
            ? mt('Il rischio è basso: si può continuare a usarlo con le indicazioni date all’ufficio.')
            : mt('Lo strumento non si può usare; il bisogno è stato preso in carico.')
      : status === 'received'
        ? mt('La segnalazione è arrivata: stiamo valutando i rischi.')
        : mt('Stiamo capendo di che cosa ha bisogno l’ufficio per trovare una soluzione.');
    return ok({ kind: 'use', status, statusLabel: status === 'resolved' ? mt('Deciso') : status === 'in_progress' ? mt('In corso') : mt('Ricevuta'), receivedOn: r.receivedOn, outcomeText });
  }),

  http.post(`${API}/shadow-ai/reports/technical`, async ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    if (u.role !== 'security') return forbidden(mt('Le rilevazioni tecniche aggregate le carica Security'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const nominal = ['userId', 'email', 'ip', 'name', 'userName', 'users'].find((k) => k in b || (Array.isArray(b.countsByOrgUnit) && b.countsByOrgUnit.some((x: Json) => x && typeof x === 'object' && k in x)));
    if (nominal) return badField(nominal, mt('Qui arrivano solo conteggi per area: niente nomi, indirizzi o identificativi di persone'));
    const ex = extra(b, ['toolName', 'toolUrlDomain', 'period', 'countsByOrgUnit']);
    if (ex) return ex;
    const coll = collectionOf(u.tenantId);
    if (coll.status !== 'active') {
      return fail(409, 'WORKER_DATA_COLLECTION_MISSING', mt('Manca la scheda di rilevazione attiva per le rilevazioni tecniche: nessun dato è stato salvato'), {
        purpose: 'shadow_ai_technical_detection', collectionId: null, missing: [coll.status === 'missing' ? mt('Manca la scheda «Rilevazioni tecniche di uso non autorizzato».') : mt('La scheda {code} è in bozza.', { code: coll.code }), mt('Servono le firme di HR e del DPO.')],
      });
    }
    if (!isText(b.toolName, 2, 120)) return badField('toolName', mt('Indica lo strumento'));
    if (typeof b.period !== 'string' || !/^\d{4}-\d{2}$/.test(b.period)) return badField('period', mt('Periodo nel formato AAAA-MM'));
    if (!Array.isArray(b.countsByOrgUnit) || !b.countsByOrgUnit.length || b.countsByOrgUnit.length > 50) return badField('countsByOrgUnit', mt('Da 1 a 50 aree'));
    const month = today().slice(0, 7);
    const thisMonth = [...shDb.cases.values()].filter((c) => c.tenantId === u.tenantId && c.detectedVia === 'technical_detection' && c.step !== 'closed' && c.detectedOn.startsWith(month)).length;
    if (thisMonth + b.countsByOrgUnit.length > 200) return fail(429, 'REPORT_QUOTA_EXCEEDED', mt('Troppi casi aperti dalle rilevazioni tecniche questo mese (al più 200): nessun dato è stato salvato'));
    const ids: string[] = [];
    for (const x of b.countsByOrgUnit) {
      const o = x && typeof x === 'object' ? unit(x.orgUnitId) : null;
      if (!o || o.tenantId !== u.tenantId || !Object.keys(USERS_LABEL).includes(x.distinctUsersBand)) return badField('countsByOrgUnit', mt('Area o fascia non valida'));
      const c = newCase(u.tenantId, { toolName: String(b.toolName).trim(), toolUrlDomain: b.toolUrlDomain ?? null, orgUnitId: o.id, detectedVia: 'technical_detection', usersEstimateBand: x.distinctUsersBand, dataInvolved: [], outputsUsedFor: [], detectedOn: today(), technical: { uploaderId: u.id } });
      hist(c, u, 'shadow_ai.report_received', mt('Rilevazione tecnica aggregata ({users})', { users: USERS_LABEL[x.distinctUsersBand] }));
      enterStep(c, 'source_check', u);
      ids.push(c.id);
    }
    return ok({ caseIds: ids }, 201);
  }),

  http.get(`${API}/shadow-ai/cases/:id`, ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = caseFor(u, String(params.id));
    return c instanceof Response ? c : view(c, u);
  }),

  http.post(`${API}/shadow-ai/cases/:id/source-check`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = caseFor(u, String(params.id));
    if (c instanceof Response) return c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['outcome', 'rationale', 'version']);
    if (ex) return ex;
    if (!c.sourceCheck) return fail(409, 'STEP_CLOSED', mt('Questo caso non nasce da una rilevazione tecnica'));
    const w = writable(c, b, 'source_check');
    if (w) return w;
    if (b.outcome !== 'cleared' && b.outcome !== 'not_cleared') return badField('outcome', mt('Esito non valido'));
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    const sc = c.sourceCheck;
    if (sc.uploaderId === u.id) return segregation(c, u, 'SoD-SH-2', mt('Chi ha caricato la rilevazione non firma la verifica della fonte'));
    const task = assignedTo(c, u, 'shadow_ai_source');
    const slot: 'hr' | 'dpo' | null = u.role === 'hr' && !sc.hr ? 'hr' : dpoOf(c.tenantId).includes(u.id) && !sc.dpo ? 'dpo' : null;
    const custodian = task && (task.detail.facts ?? []).some((f: Json) => f.raw === 'shadow_custodian');
    if (!task || (!slot && !custodian)) {
      if ((sc.hr?.userId === u.id || sc.dpo?.userId === u.id)) return segregation(c, u, 'SoD-SH-2', mt('Le due firme devono essere di persone diverse: hai già firmato'));
      return forbidden(mt('La verifica della fonte la firmano una persona di HR e il DPO'));
    }
    if (custodian && b.outcome === 'cleared') return forbidden(mt('Senza HR o DPO ammessi puoi solo dichiarare la fonte non utilizzabile'));
    if (b.outcome === 'cleared' && collectionOf(c.tenantId).status !== 'active') {
      return fail(409, 'GATE_NOT_SATISFIED', mt('Manca la scheda di rilevazione attiva: la fonte non si può verificare e il caso resta fermo'), {
        unmet: [{ key: 'collection_active', label: mt('Scheda di rilevazione per le rilevazioni tecniche attiva'), detail: mt('La preparano HR, Compliance o il CAIO; la firmano HR e il DPO.') }],
      });
    }
    const sig: Sig = { userId: u.id, on: today(), outcome: b.outcome, rationale: String(b.rationale).trim() };
    if (slot === 'hr' || (custodian && !sc.hr)) sc.hr = sig;
    else sc.dpo = sig;
    closeTask(task.detail.id, b.outcome);
    c.version += 1;
    hist(c, u, 'shadow_ai.source_signed', b.outcome === 'cleared' ? mt('Fonte verificata: legittima') : mt('Fonte non utilizzabile'), sig.rationale);
    if (b.outcome === 'not_cleared') {
      sc.status = 'not_cleared';
      for (const id of c.stepTasks) closeTask(id, 'superseded');
      hist(c, 'system', 'shadow_ai.source_signed', mt('I conteggi tecnici sono scartati: il caso prosegue solo con misure d’uso'));
      enterStep(c, 'risk', u);
    } else if (sc.hr?.outcome === 'cleared' && sc.dpo?.outcome === 'cleared') {
      sc.status = 'cleared';
      enterStep(c, 'risk', u);
    }
    return view(c, u);
  }),

  http.put(`${API}/shadow-ai/cases/:id/risk`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = caseFor(u, String(params.id));
    if (c instanceof Response) return c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['orgUnitId', 'dataInvolved', 'outputsUsedFor', 'vendorLocation', 'specificRisk', 'noMarginChecks', 'protectionPlanes', 'areaRationale', 'complete', 'version']);
    if (ex) return ex;
    const w = writable(c, b, 'risk');
    if (w) return w;
    const task = assignedTo(c, u, 'shadow_ai_risk');
    if (!task) {
      if (isParty(c, u.id) || unit(c.reportedOrgUnitId)?.responsibleId === u.id) return segregation(c, u, 'SoD-SH-5', mt('Sei responsabile dell’area segnalata: il rischio lo valuta un’altra persona'));
      return forbidden(mt('Il rischio lo valuta la persona indicata nel caso'));
    }
    const ou = typeof b.orgUnitId === 'string' ? unit(b.orgUnitId) : null;
    if (!ou || ou.tenantId !== c.tenantId) return badField('orgUnitId', mt('Conferma o correggi l’area'));
    if (ou.id !== c.reportedOrgUnitId && !isText(b.areaRationale, 10, 1000)) return badField('areaRationale', mt('Spiega perché l’area è diversa da quella segnalata'));
    if (ou.responsibleId === u.id) return segregation(c, u, 'SoD-SH-5', mt('Non puoi confermare un’area di cui sei responsabile'));
    if (!ARR(b.dataInvolved, Object.keys(DATA_LABEL))) return badField('dataInvolved', mt('Dati non validi'));
    if (!ARR(b.outputsUsedFor, Object.keys(OUTPUT_LABEL))) return badField('outputsUsedFor', mt('Uso dei risultati non valido'));
    if (b.vendorLocation !== null && !['eu', 'non_eu', 'unknown'].includes(b.vendorLocation)) return badField('vendorLocation', mt('Valore non valido'));
    if (b.specificRisk !== null && !['high', 'medium', 'low'].includes(b.specificRisk)) return badField('specificRisk', mt('Valore non valido'));
    const tri = (v: unknown) => v === null || v === 'no' || v === 'yes' || v === 'unclear';
    if (!b.noMarginChecks || typeof b.noMarginChecks !== 'object' || !tri(b.noMarginChecks.prohibitedPractice) || !tri(b.noMarginChecks.highRiskWithRiskInUse) || Object.keys(b.noMarginChecks).some((k) => !['prohibitedPractice', 'highRiskWithRiskInUse'].includes(k))) return badField('noMarginChecks', mt('Verifiche non valide'));
    const planes = b.protectionPlanes && typeof b.protectionPlanes === 'object' ? b.protectionPlanes : null;
    if (!planes) return badField('protectionPlanes', mt('Tutele non valide'));
    const rel = relevantPlanes(b.dataInvolved);
    for (const [k, v] of Object.entries(planes)) {
      if (!['personalData', 'tradeSecret', 'patentability'].includes(k) || !tri(v)) return badField(`protectionPlanes.${k}`, mt('Tutela non valida'));
      if (!rel.includes(k)) return badField(`protectionPlanes.${k}`, mt('«{plane}» non è pertinente per i dati indicati', { plane: PLANE_LABEL[k] }));
    }
    const prevArea = c.orgUnitId;
    c.orgUnitId = ou.id;
    c.orgUnitConfirmed = true;
    c.risk = { dataInvolved: b.dataInvolved, outputsUsedFor: b.outputsUsedFor, vendorLocation: b.vendorLocation, specificRisk: b.specificRisk, noMarginChecks: { prohibitedPractice: b.noMarginChecks.prohibitedPractice, highRiskWithRiskInUse: b.noMarginChecks.highRiskWithRiskInUse }, protectionPlanes: Object.fromEntries(Object.entries(planes).filter(([, v]) => v)) as Record<string, string>, savedOn: today() };
    addContributor(c, 'risk', u.id);
    if (prevArea !== ou.id) hist(c, u, 'shadow_ai.area_changed', mt('Area corretta: da {from} a {to}', { from: unitName(prevArea), to: ou.name }), String(b.areaRationale).trim());
    if (b.complete === true) {
      const conds = riskConditions(c);
      if (conds.some((x) => !x.satisfied)) {
        c.version += 1;
        return gateFail(conds);
      }
      hist(c, u, 'shadow_ai.risk_saved', mt('Rischio {level}: {data}; area confermata ({unit})', { level: RISK_LABEL[c.risk.specificRisk!], data: c.risk.dataInvolved.map((d) => DATA_LABEL[d]).join(', '), unit: ou.name }));
      // tre piani di tutela: attività a 4 ore
      const pp = c.risk.protectionPlanes;
      const due = addHours(nowIso(), 4);
      if (pp.personalData === 'yes' || pp.personalData === 'unclear') {
        const dpo = dpoOf(c.tenantId)[0];
        const caio = byRole(c.tenantId, 'caio')[0];
        const p: Assign = dpo ? { userId: dpo, reserveReason: null, custodian: false } : { userId: caio, reserveReason: mt('Manca il DPO designato: valuta il CAIO finché non ne designate uno.'), custodian: false };
        const tid = makeTask(c, { tenantId: c.tenantId, category: 'shadow_ai_plane_personal_data', assignee: p, dueDate: today(), dueAt: due, note: mt('In {tool} sono stati inseriti {data}. Valuta se c’è una violazione di dati personali da comunicare (regole da verificare con un legale).', { tool: c.toolName, data: c.risk.dataInvolved.filter((d) => PERSONAL.includes(d)).map((d) => DATA_LABEL[d]).join(', ') }) });
        c.planes.personalData = { status: 'pending', taskId: tid, assigneeId: p.userId, dueAt: due, outcome: null, rationale: null, assessedBy: null, assessedOn: null, reserveReason: p.reserveReason };
        hist(c, 'system', 'shadow_ai.plane_task_created', `${mt('Dati personali: attività a {name} entro 4 ore', { name: name(p.userId) })}${p.reserveReason ? ` (${p.reserveReason})` : ''}`);
      }
      if (['yes', 'unclear'].includes(pp.tradeSecret) || ['yes', 'unclear'].includes(pp.patentability)) {
        const ip = ipOf(c.tenantId)[0];
        const caio = byRole(c.tenantId, 'caio')[0];
        const p: Assign = ip ? { userId: ip, reserveReason: null, custodian: false } : { userId: caio, reserveReason: mt('Manca la funzione proprietà industriale designata: valuta il CAIO finché non ne designate una.'), custodian: false };
        const tid = makeTask(c, { tenantId: c.tenantId, category: 'shadow_ai_plane_ip', assignee: p, dueDate: today(), dueAt: due, note: mt('In {tool} sono stati inseriti {data}. Valuta se segreti aziendali o risultati brevettabili sono esposti.', { tool: c.toolName, data: c.risk.dataInvolved.filter((d) => TRADE.includes(d) || PATENT.includes(d)).map((d) => DATA_LABEL[d]).join(', ') }) });
        c.planes.ip = { status: 'pending', taskId: tid, assigneeId: p.userId, dueAt: due, outcome: null, rationale: null, assessedBy: null, assessedOn: null, reserveReason: p.reserveReason };
        hist(c, 'system', 'shadow_ai.plane_task_created', `${mt('Segreti e brevetti: attività a {name} entro 4 ore', { name: name(p.userId) })}${p.reserveReason ? ` (${p.reserveReason})` : ''}`);
      }
      enterStep(c, 'containment', u);
    }
    c.version += 1;
    return view(c, u);
  }),

  http.post(`${API}/shadow-ai/cases/:id/planes/:plane`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = caseFor(u, String(params.id));
    if (c instanceof Response) return c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['outcome', 'rationale', 'version']);
    if (ex) return ex;
    const w = writable(c, b, null);
    if (w) return w;
    const slot = params.plane === 'personalData' ? 'personalData' : params.plane === 'ip' || params.plane === 'tradeSecret' || params.plane === 'patentability' ? 'ip' : null;
    const p = slot ? c.planes[slot] : undefined;
    if (!slot || !p) return notFound();
    if (p.status === 'assessed') return fail(409, 'STEP_CLOSED', mt('Questa tutela è già stata valutata'));
    const t = openTask(p.taskId);
    if (!t || t.detail.assigneeId !== u.id) return forbidden(mt('Questa valutazione la fa la persona indicata'));
    if (!PLANE_OUTCOMES[slot].includes(b.outcome)) return badField('outcome', mt('Esito non valido'));
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    const idField = personalIdentifier(c.tenantId, { rationale: b.rationale });
    if (idField) return identifierFail(idField);
    Object.assign(p, { status: 'assessed', outcome: b.outcome, rationale: String(b.rationale).trim(), assessedBy: u.id, assessedOn: today() });
    closeTask(p.taskId, b.outcome);
    hist(c, u, 'shadow_ai.plane_assessed', `${slot === 'personalData' ? mt('Dati personali') : mt('Segreti e brevetti')}: ${lower(PLANE_OUTCOME_LABEL[b.outcome])}`, p.rationale);
    c.version += 1;
    return view(c, u);
  }),

  http.put(`${API}/shadow-ai/cases/:id/containment`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = caseFor(u, String(params.id));
    if (c instanceof Response) return c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['measure', 'note', 'blockCondition', 'blockRationale', 'alternativeSystemId', 'complete', 'version']);
    if (ex) return ex;
    const w = writable(c, b, 'containment');
    if (w) return w;
    if (!assignedTo(c, u, 'shadow_ai_containment')) return isParty(c, u.id) ? segregation(c, u, 'SoD-SH-5', mt('Sei responsabile dell’area segnalata: la misura la sceglie un’altra persona')) : forbidden(mt('La misura la sceglie la persona indicata nel caso'));
    if (!Object.keys(MEASURE_LABEL).includes(b.measure)) return badField('measure', mt('Scegli una misura'));
    if (!isText(b.note, 10, 1000)) return badField('note', mt('Descrivi la misura in almeno 10 caratteri'));
    const idField = personalIdentifier(c.tenantId, { note: b.note, blockRationale: b.blockRationale });
    if (idField) return identifierFail(idField);
    if (b.measure === 'technical_tool_block') {
      const why = blockAllowed(c, b);
      if (why) {
        // il rifiuto resta nella storia ma non cambia lo stato: la versione non sale (il modulo aperto resta valido)
        hist(c, u, 'shadow_ai.block_refused', mt('Blocco tecnico non ammesso: manca la condizione'));
        return fail(409, 'BLOCK_NOT_ALLOWED', why, { reason: why, version: c.version });
      }
    } else if (b.blockCondition !== undefined && b.blockCondition !== null) return badField('blockCondition', mt('La condizione serve solo per il blocco tecnico'));
    c.containment = { ...c.containment, measure: b.measure, note: String(b.note).trim(), blockCondition: b.measure === 'technical_tool_block' ? b.blockCondition : null, blockRationale: b.blockRationale ?? null, alternativeSystemId: b.blockCondition === 'alternative_available' ? b.alternativeSystemId : null, savedOn: today() };
    addContributor(c, 'containment', u.id);
    if (b.complete === true) {
      hist(c, u, 'shadow_ai.containment_saved', mt('Misura: {measure}', { measure: MEASURE_LABEL[b.measure] }), c.containment.note);
      if (b.measure === 'technical_tool_block') {
        c.containment.proposedBy = u.id;
        c.containment.blockDecision = { status: 'pending', decidedBy: null, on: null, rationale: null };
        enterStep(c, 'block_decision', u);
      } else enterStep(c, 'need', u);
    }
    c.version += 1;
    return view(c, u);
  }),

  http.post(`${API}/shadow-ai/cases/:id/block-decision`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = caseFor(u, String(params.id));
    if (c instanceof Response) return c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['decision', 'rationale', 'version']);
    if (ex) return ex;
    const w = writable(c, b, 'block_decision');
    if (w) return w;
    const task = assignedTo(c, u, 'shadow_ai_block');
    if (!task) {
      if (contributed(c, 'risk', u.id)) return segregation(c, u, 'SoD-SH-1', mt('Hai valutato il rischio di questo caso: il blocco lo decide un’altra persona'));
      if (c.containment.proposedBy === u.id) return segregation(c, u, 'SoD-SH-4', mt('Hai proposto il blocco: lo decide un’altra persona'));
      if (isParty(c, u.id)) return segregation(c, u, 'SoD-SH-5', mt('Sei responsabile dell’area segnalata: il blocco lo decide un’altra persona'));
      return forbidden(mt('Il blocco lo decide la persona indicata nel caso'));
    }
    if (b.decision !== 'approve' && b.decision !== 'reject') return badField('decision', mt('Decisione non valida'));
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    const custodian = (task.detail.facts ?? []).some((f: Json) => f.raw === 'shadow_custodian');
    if (custodian && b.decision === 'approve') return segregation(c, u, 'SoD-SH-1', mt('Non sei ammesso a decidere il blocco: puoi solo rimandare al contenimento'));
    if (b.decision === 'approve') {
      const why = blockAllowed(c, c.containment);
      if (why) return fail(409, 'BLOCK_NOT_ALLOWED', why, { reason: why });
    }
    c.containment.blockDecision = { status: b.decision === 'approve' ? 'approved' : 'rejected', decidedBy: u.id, on: today(), rationale: String(b.rationale).trim() };
    addContributor(c, 'block', u.id);
    hist(c, u, 'shadow_ai.block_decided', b.decision === 'approve' ? mt('Blocco tecnico approvato') : mt('Blocco non approvato: si sceglie un’altra misura'), c.containment.blockDecision.rationale);
    if (b.decision === 'approve') enterStep(c, 'need', u);
    else {
      c.containment.measure = null;
      enterStep(c, 'containment', u);
    }
    c.version += 1;
    return view(c, u);
  }),

  http.put(`${API}/shadow-ai/cases/:id/need`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = caseFor(u, String(params.id));
    if (c instanceof Response) return c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['activity', 'frequency', 'expectedBenefit', 'hrConsulted', 'complete', 'version']);
    if (ex) return ex;
    const w = writable(c, b, 'need');
    if (w) return w;
    if (!assignedTo(c, u, 'shadow_ai_need')) return forbidden(u.role === 'hr' ? mt('HR è consultata: il bisogno lo descrive il responsabile dell’area') : mt('Il bisogno lo descrive il responsabile dell’area'));
    for (const k of ['activity', 'frequency', 'expectedBenefit']) if (b[k] !== null && b[k] !== undefined && !isText(b[k], 0, 1000)) return badField(k, mt('Testo troppo lungo'));
    const idField = personalIdentifier(c.tenantId, { activity: b.activity, frequency: b.frequency, expectedBenefit: b.expectedBenefit });
    if (idField) return identifierFail(idField);
    c.need = { activity: b.activity?.trim() || null, frequency: b.frequency?.trim() || null, expectedBenefit: b.expectedBenefit?.trim() || null, hrConsulted: b.hrConsulted === true, describedBy: u.id, describedOn: today() };
    addContributor(c, 'need', u.id);
    if (b.complete === true) {
      const conds = needConditions(c);
      if (conds.some((x) => !x.satisfied)) {
        c.version += 1;
        return gateFail(conds);
      }
      hist(c, u, 'shadow_ai.need_described', mt('Bisogno descritto'));
      enterStep(c, 'resolution', u);
    }
    c.version += 1;
    return view(c, u);
  }),

  http.post(`${API}/shadow-ai/cases/:id/resolution`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = caseFor(u, String(params.id));
    if (c instanceof Response) return c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['action', 'outcome', 'rationale', 'conditions', 'alternativeSystemId', 'trialEndsOn', 'needCoveredHow', 'version']);
    if (ex) return ex;
    const w = writable(c, b, 'resolution');
    if (w) return w;
    const task = assignedTo(c, u, 'shadow_ai_resolution');
    if (!task) {
      if (contributed(c, 'risk', u.id)) return segregation(c, u, 'SoD-SH-1', mt('Hai valutato il rischio di questo caso: l’esito lo decide un’altra persona'));
      if (isParty(c, u.id)) return segregation(c, u, 'SoD-SH-5', mt('Sei responsabile dell’area segnalata: l’esito lo decide un’altra persona'));
      return forbidden(mt('L’esito lo decide la persona indicata nel caso'));
    }
    if (b.action !== 'decide' && b.action !== 'return_to_need') return badField('action', mt('Azione non valida'));
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    const custodian = (task.detail.facts ?? []).some((f: Json) => f.raw === 'shadow_custodian');
    if (b.action === 'return_to_need') {
      hist(c, u, 'shadow_ai.returned_to_need', mt('Rimandato all’analisi del bisogno'), String(b.rationale).trim());
      enterStep(c, 'need', u);
      c.version += 1;
      return view(c, u);
    }
    if (custodian) return segregation(c, u, 'SoD-SH-1', mt('Non sei ammesso a decidere l’esito: puoi solo rimandare all’analisi del bisogno'));
    if (b.conditions !== undefined && !(Array.isArray(b.conditions) && b.conditions.length <= 10 && b.conditions.every((x: unknown) => isText(x, 3, 500)))) return badField('conditions', mt('Regole non valide (da 3 a 500 caratteri, al massimo 10)'));
    const idField = personalIdentifier(c.tenantId, { rationale: b.rationale, conditions: b.conditions, needCoveredHow: b.needCoveredHow });
    if (idField) return identifierFail(idField);
    const conds = resolutionConditions(c, b);
    if (conds.some((x) => !x.satisfied)) return gateFail(conds);
    const reserve = (task.detail.facts ?? []).find((f: Json) => f.raw === 'shadow_reserve')?.value ?? null;
    c.resolution = {
      outcome: b.outcome, rationale: String(b.rationale).trim(), conditions: (b.conditions ?? []).map((x: string) => x.trim()), alternativeSystemId: b.outcome === 'authorised_alternative' ? b.alternativeSystemId : null,
      trialEndsOn: b.outcome === 'trial' ? b.trialEndsOn : null, needCoveredHow: b.outcome === 'discontinued' ? String(b.needCoveredHow).trim() : null, decidedBy: u.id, decidedOn: today(), reserveReason: reserve,
    };
    addContributor(c, 'resolution', u.id);
    hist(c, u, 'shadow_ai.resolved', `${mt('Esito: {outcome}', { outcome: lower(OUTCOME_LABEL[b.outcome]) })}${reserve ? ` ${mt('(decisione di riserva)')}` : ''}`, c.resolution.rationale);
    if (b.outcome === 'authorised_alternative') {
      const e = shDb.catalog.get(b.alternativeSystemId);
      if (e) hist(c, 'system', 'shadow_ai.alternative_communicated', mt('Indicato {name}: compare in «Strumenti che puoi usare» per {unit}', { name: db.systems.get(e.systemId)?.listItem.name, unit: unitName(c.orgUnitId) }));
    }
    afterResolution(c, u);
    c.version += 1;
    return view(c, u);
  }),

  http.post(`${API}/shadow-ai/cases/:id/regularisation`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = caseFor(u, String(params.id));
    if (c instanceof Response) return c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['systemId', 'version']);
    if (ex) return ex;
    const w = writable(c, b, 'regularisation');
    if (w) return w;
    if (!assignedTo(c, u, 'shadow_ai_regularisation')) return forbidden(mt('Il progetto lo avvia il responsabile dell’area'));
    const s = typeof b.systemId === 'string' ? db.systems.get(b.systemId) : undefined;
    if (!s || s.tenantId !== c.tenantId) return badField('systemId', mt('Scegli un impiego del registro'));
    c.regularisationSystemId = s.listItem.id;
    hist(c, u, 'shadow_ai.regularisation_linked', mt('Collegato l’impiego «{name}»', { name: s.listItem.name }));
    if (EDITION[c.tenantId] === 'light' && c.risk.specificRisk === 'low') {
      enterStep(c, 'closed', u);
      c.closedOn = today();
    } else enterStep(c, 'monitoring', u);
    c.version += 1;
    return view(c, u);
  }),

  http.post(`${API}/shadow-ai/cases/:id/close`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const c = caseFor(u, String(params.id));
    if (c instanceof Response) return c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['rationale', 'version']);
    if (ex) return ex;
    const w = writable(c, b, 'closure');
    if (w) return w;
    const involved = isParty(c, u.id) || ['risk', 'containment', 'need', 'block', 'resolution'].some((s) => contributed(c, s, u.id));
    if (involved) return segregation(c, u, 'SoD-SH-3', mt('Hai lavorato a questo caso: lo chiude una persona che non l’ha gestito'));
    if (!assignedTo(c, u, 'shadow_ai_closure')) return forbidden(mt('Il caso lo chiude la persona indicata'));
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    if (c.recurrences > 0 && c.history.some((h) => h.action === 'shadow_ai.reopened' && h.occurredOn >= (c.resolution?.decidedOn ?? ''))) {
      return fail(409, 'GATE_NOT_SATISFIED', mt('Lo stesso strumento è stato segnalato di nuovo nella stessa area'), { unmet: [{ key: 'no_recurrence', label: mt('Nessuna nuova segnalazione dello stesso strumento nella stessa area'), detail: null }] });
    }
    enterStep(c, 'closed', u);
    c.closedOn = today();
    c.closedBy = u.id;
    hist(c, u, 'shadow_ai.closed', mt('Caso chiuso dopo l’osservazione, senza ricadute'), String(b.rationale).trim());
    c.version += 1;
    return view(c, u);
  }),

  http.post(`${API}/shadow-ai/needs/:id/answer`, async ({ request, params }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const n = shDb.needs.get(String(params.id));
    if (!n || n.tenantId !== u.tenantId) return notFound();
    if (u.role !== 'caio') return forbidden(mt('Ai bisogni raccontati risponde il CAIO'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const ex = extra(b, ['answer', 'systemId', 'rationale']);
    if (ex) return ex;
    if (n.status === 'answered') return fail(409, 'NEED_ALREADY_ANSWERED', mt('A questo bisogno è già stata data una risposta'));
    if (!['project_started', 'alternative', 'not_now'].includes(b.answer)) return badField('answer', mt('Risposta non valida'));
    if (!validRationale(b.rationale)) return badField('rationale', mt('La motivazione deve avere almeno 10 caratteri'));
    if (b.answer === 'alternative') {
      const e = typeof b.systemId === 'string' ? shDb.catalog.get(b.systemId) : undefined;
      if (!e || e.tenantId !== u.tenantId || !e.published) return badField('systemId', mt('Scegli uno strumento del catalogo'));
    }
    Object.assign(n, { status: 'answered', answer: b.answer, answerSystemId: b.answer === 'alternative' ? b.systemId : null, answerRationale: String(b.rationale).trim() });
    closeTask(n.taskId, b.answer);
    return ok({ id: n.id, status: n.status, answerLabel: NEED_ANSWER_LABEL[b.answer] });
  }),

  http.get(`${API}/authorised-tools`, ({ request }) => {
    const u = guard(request);
    if (u instanceof Response) return u;
    const recommended = (systemId: string) =>
      [...shDb.cases.values()]
        .filter((c) => c.tenantId === u.tenantId && c.resolution?.outcome === 'authorised_alternative' && c.resolution.alternativeSystemId === systemId)
        .map((c) => ({ orgUnitName: unitName(c.orgUnitId), insteadOf: c.toolName }));
    const items = [...shDb.catalog.values()]
      .filter((x) => x.tenantId === u.tenantId && x.published && db.systems.get(x.systemId)?.listItem.lifecycleStatus === 'active')
      .map((x) => ({ systemId: x.systemId, name: db.systems.get(x.systemId)!.listItem.name, allowedUses: x.allowedUses, allowedData: x.allowedData.map((k) => ({ key: k, label: DATA_LABEL[k] })), cautions: x.cautions, howToAccess: x.howToAccess, recommendedFor: recommended(x.systemId) }));
    const ind = indicators(u.tenantId).officialRoute;
    return ok({ items, officialRoute: { medianDays: ind.medianDays, declaredDays: ind.declaredDays, requests: ind.requests }, canStartProject: ['caio', 'compliance', 'system_owner'].includes(u.role) });
  }),
];
