/**
 * Dati simulati di «Iniziative e valore» (costi e benefici): bozza di contratto ini-0.1.0, docs/contratto-api-iniziative.md.
 * Il presidio `value` dichiara la funzione `initiatives`: solo allora il frontend mostra le schermate e chiama queste rotte.
 *
 * Regole riprodotte: separazione dei compiti SoD-INI-1…4 (chi propone, chi scrive costi o benefici e i responsabili degli
 * impieghi collegati non approvano, non rilevano il valore di partenza, non misurano; chi misura non decide il riesame);
 * gate dell'invio e dell'approvazione; congelamento all'approvazione; misura non prima della data; mai per persona;
 * effetto attribuibile calcolato qui (mai dal corpo); rinvii contati; presidio spento → 409; isolamento per organizzazione.
 * Nelle frasi non compaiono i codici (INI-…): a schermo si dice il titolo.
 */
import { http, HttpResponse } from 'msw';
import { activeModules, db, isActiveUser, newId, onReset, SYS, U, userById, USERS } from './data';
import { requestUser } from './auth';
import { locale } from '../i18n';
import { mt, mtp } from './i18n';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type User = NonNullable<ReturnType<typeof userById>>;

const API = '*/api/v1';
const MODULE = 'value';
export const INITIATIVES_FEATURE = 'initiatives';
const ALFA = '10000000-0000-4000-8000-000000000001';
const BETA = '10000000-0000-4000-8000-000000000002';
const EDITION: Record<string, 'enterprise' | 'light'> = { [ALFA]: 'enterprise', [BETA]: 'light' };
/** Scheda di rilevazione sulle misure del lavoro attiva (Alfa sì, Beta no). */
const STAFF_COLLECTION: Record<string, boolean> = { [ALFA]: true, [BETA]: false };
const MIN_MONTHS = 3;
const TOLERANCE_PCT = 10;
const DAY_RATE = 400;

export const INI = {
  pratiche: 'e5000000-0000-4000-8000-000000000001',
  cv: 'e5000000-0000-4000-8000-000000000002',
  clienti: 'e5000000-0000-4000-8000-000000000003',
  beta: 'e5000000-0000-4000-8000-000000000091',
  bPratiche: 'e5100000-0000-4000-8000-000000000001',
  bRisparmio: 'e5100000-0000-4000-8000-000000000002',
  bCv: 'e5100000-0000-4000-8000-000000000003',
  bClienti: 'e5100000-0000-4000-8000-000000000004',
  bBeta: 'e5100000-0000-4000-8000-000000000091',
};
const SYS_MEETINGS = '30000000-0000-4000-8000-000000000008';
const SYS_CHATBOT_BETA = '30000000-0000-4000-8000-000000000102';

const CATEGORIES = ['compute', 'licences_services', 'data', 'people_consulting', 'integration', 'operations', 'decommissioning', 'compliance'] as const;
const CAT_LABEL: Record<string, string> = {
  compute: mt('Calcolo e infrastruttura'), licences_services: mt('Licenze e servizi'), data: mt('Dati'), people_consulting: mt('Persone e consulenze'),
  integration: mt('Integrazione con i sistemi esistenti'), operations: mt('Gestione nel tempo'), decommissioning: mt('Uscita (spegnimento o cambio di fornitore)'), compliance: mt('Adempimenti e controlli'),
};
const STATUS_LABEL: Record<string, string> = {
  draft: mt('In preparazione'), awaiting_decision: mt('Aspetta la decisione'), approved: mt('Approvata: si misura'), in_review: mt('Al riesame'), stopped: mt('Fermata'), rejected: mt('Non approvata'),
};
const ROLE_LABEL: Record<string, string> = { caio: 'CAIO', compliance: 'Compliance', procurement: 'Procurement', board: mt('vertice'), system_owner: mt('responsabile'), security: 'Security', hr: 'HR', auditor: 'Internal audit' };
const TECH_ONLY = /^(numero di )?(accessi|chiamate|login|clic|click|utilizzi|richieste all[’']API)\b/i;

/* ---------- Archivio ---------- */

interface Ini {
  id: string; tenantId: string; code: string; title: string; objectiveText: string; withoutAi: string | null; processName: string;
  systemIds: string[]; origin: string; horizonYears: number; status: string; deferCount: number; deferNote: string | null;
  packageHash: string | null; frozenAt: string | null; nextMeasureOn: string | null; proposedBy: string; version: number;
  deciderId: string | null; createdAt: string; history: { at: string; presentation: string }[];
}
interface Cost { id: string; initiativeId: string; category: string; nature: string; kind: 'planned' | 'actual'; period: string; amountEur: number; enteredBy: string }
interface Benefit {
  id: string; initiativeId: string; family: string; metric: string; unit: string; definition: string; direction: 'decrease' | 'increase'; targetValue: number;
  comparisonMethod: string; comparisonNote: string | null; firstMeasureOn: string; measuredOnStaff: boolean; realisingDecision: string | null; isPrimary: boolean; declaredBy: string;
  baselineValue: number | null; baselinePeriod: string | null; baselineSource: string | null; baselineRecordedBy: string | null;
  measurements: { period: string; measuredOn: string; observedValue: number; comparisonValue: number; provenance: string; recordedBy: string; aggregation: string; source: string }[];
  notMeasured: boolean;
}
export const iniDb = {
  initiatives: new Map<string, Ini>(),
  costs: [] as Cost[],
  zero: new Map<string, { reason: string; enteredBy: string }>(),
  benefits: new Map<string, Benefit>(),
  capacity: new Map<string, number>(),
};

/* ---------- Utilità ---------- */

const nowIso = () => new Date().toISOString();
const today = () => nowIso().slice(0, 10);
const addMonths = (d: string, n: number) => {
  const x = new Date(`${d.slice(0, 10)}T12:00:00Z`);
  x.setUTCMonth(x.getUTCMonth() + n);
  return x.toISOString().slice(0, 10);
};
const fmtDay = (d: string | null | undefined) => (d ? new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d.slice(0, 10)}T12:00:00Z`)) : '');
const eur = (n: number) => `${new Intl.NumberFormat(locale(), { maximumFractionDigits: 0 }).format(n)} €`;
function fail(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
  return HttpResponse.json({ error: { code, message, details } }, { status });
}
const unauthorized = () => fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
const notFound = () => fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
const forbidden = (m = mt('Operazione non consentita per il tuo ruolo')) => fail(403, 'FORBIDDEN', m);
const badField = (field: string, message: string, extra: Record<string, unknown> = {}) => fail(400, 'VALIDATION_ERROR', message, { field, ...extra });
const ok = (x: unknown, status = 200) => HttpResponse.json(x as Json, { status });
const isOn = (tid: string) => activeModules(tid).includes(MODULE);
const inactive = () => fail(409, 'MODULE_INACTIVE', mt('Il presidio «Iniziative e valore» non è attivo'), { module: MODULE });
const nameOf = (id: string | null | undefined) => (id ? userById(id)?.name ?? null : null);
const personOf = (id: string | null | undefined) => (id && userById(id) ? { name: userById(id)!.name, roleLabel: ROLE_LABEL[userById(id)!.role] ?? '' } : null);
const isText = (v: unknown, min = 1, max = 5000) => typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;
const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
async function body(request: Request): Promise<Json> {
  try {
    const b = await request.json();
    return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
  } catch {
    return null;
  }
}
const extra = (b: Record<string, unknown>, allowed: string[], serverOwned: string[] = []) => {
  const own = Object.keys(b).find((k) => serverOwned.includes(k));
  if (own) return badField(own, mt('Il campo {own} lo calcola la piattaforma', { own }), { serverOwned: true });
  const x = Object.keys(b).find((k) => !allowed.includes(k));
  return x ? badField(x, mt('Campo non previsto: {x}', { x })) : null;
};
const sysName = (id: string) => db.systems.get(id)?.listItem.name ?? 'impiego';
const ownerOf = (id: string): string | null => db.systems.get(id)?.listItem.ownerId ?? null;
function hash(text: string) {
  let h = 0xcbf29ce484222325n;
  for (const ch of text) {
    h ^= BigInt(ch.codePointAt(0)!);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}
function log(i: Ini, presentation: string) {
  i.history.unshift({ at: nowIso(), presentation });
}
const benefitsOf = (i: Ini) => [...iniDb.benefits.values()].filter((b) => b.initiativeId === i.id).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
const costsOf = (i: Ini) => iniDb.costs.filter((c) => c.initiativeId === i.id);

/* ---------- Parti in causa e chi decide ---------- */

/** SoD-INI-1: chi ha proposto, chi ha scritto costi pianificati o benefici, i responsabili degli impieghi collegati. */
function partiesWithReason(i: Ini): Map<string, string> {
  const m = new Map<string, string>();
  m.set(i.proposedBy, mt('hai proposto tu questa iniziativa'));
  for (const sid of i.systemIds) {
    const o = ownerOf(sid);
    if (o && !m.has(o)) m.set(o, mt('sei responsabile di {system}, collegato a questa iniziativa', { system: sysName(sid) }));
  }
  for (const c of costsOf(i)) if (c.kind === 'planned' && !m.has(c.enteredBy)) m.set(c.enteredBy, mt('hai scritto i costi previsti di questa iniziativa'));
  for (const b of benefitsOf(i)) if (!m.has(b.declaredBy)) m.set(b.declaredBy, mt('hai dichiarato un beneficio di questa iniziativa'));
  return m;
}
/** SoD-INI-4: in più chi ha registrato una misura del periodo. */
function reviewParties(i: Ini) {
  const m = partiesWithReason(i);
  for (const b of benefitsOf(i)) for (const x of b.measurements) if (!m.has(x.recordedBy)) m.set(x.recordedBy, mt('hai registrato una misura di questa iniziativa'));
  return m;
}
function pickDecider(i: Ini, parties: Map<string, string>): string | null {
  const roles = EDITION[i.tenantId] === 'enterprise' ? ['board', 'caio'] : ['caio'];
  for (const role of roles) {
    const u = USERS.find((x) => x.tenantId === i.tenantId && x.role === role && isActiveUser(x.id) && !parties.has(x.id));
    if (u) return u.id;
  }
  return null;
}
const RECORDERS = ['compliance', 'caio', 'procurement'];
function recorderFor(i: Ini): string | null {
  const parties = partiesWithReason(i);
  for (const role of RECORDERS) {
    const u = USERS.find((x) => x.tenantId === i.tenantId && x.role === role && isActiveUser(x.id) && !parties.has(x.id));
    if (u) return u.id;
  }
  return null;
}
function sod(rule: string, reason: string, message: string) {
  return fail(403, 'SEGREGATION_OF_DUTIES', message, { rule, partyReason: reason });
}

/* ---------- Visibilità ---------- */

function visibility(u: User): 'full' | 'own' | 'summary' {
  if (['caio', 'compliance', 'procurement', 'auditor'].includes(u.role)) return 'full';
  if (u.role === 'board') return 'summary';
  return 'own';
}
function canSee(u: User, i: Ini) {
  if (i.tenantId !== u.tenantId) return false;
  const v = visibility(u);
  if (v !== 'own') return true;
  if (i.proposedBy === u.id) return true;
  return u.role === 'system_owner' && i.systemIds.some((s) => ownerOf(s) === u.id);
}

/* ---------- Calcoli ---------- */

function effect(b: Benefit, m: { observedValue: number; comparisonValue: number }) {
  return b.direction === 'decrease' ? m.comparisonValue - m.observedValue : m.observedValue - m.comparisonValue;
}
function promised(b: Benefit) {
  if (b.baselineValue === null) return null;
  return Math.abs(b.targetValue - b.baselineValue);
}
function pctOfTarget(b: Benefit, e: number) {
  const p = promised(b);
  return p ? Math.round((e / p) * 100) : null;
}
function benefitStatus(i: Ini, b: Benefit) {
  if (b.notMeasured) return 'not_measured';
  const last = b.measurements[0];
  if (last) {
    const pct = pctOfTarget(b, effect(b, last)) ?? 0;
    return pct >= 100 - TOLERANCE_PCT ? 'on_target' : 'below_target';
  }
  if (['approved', 'in_review'].includes(i.status) && b.firstMeasureOn <= today()) return 'due';
  return 'not_due';
}
function catLines(i: Ini) {
  return CATEGORIES.map((c) => {
    const rows = costsOf(i).filter((x) => x.category === c);
    const planned = rows.filter((x) => x.kind === 'planned');
    const actual = rows.filter((x) => x.kind === 'actual');
    const plannedEur = planned.length ? planned.reduce((s, x) => s + x.amountEur * (x.nature === 'recurring' ? i.horizonYears : 1), 0) : null;
    return { category: c, label: CAT_LABEL[c], plannedEur, actualEur: actual.length ? actual.reduce((s, x) => s + x.amountEur, 0) : null, zeroReason: iniDb.zero.get(`${i.id}:${c}`)?.reason ?? null, afterRetirementEur: 0 };
  });
}
function checks(i: Ini) {
  const lines = catLines(i);
  const missing = lines.filter((l) => l.plannedEur === null && !l.zeroReason).map((l) => l.label.toLowerCase());
  const exit = lines.find((l) => l.category === 'decommissioning')!;
  const bens = benefitsOf(i);
  const primary = bens.find((b) => b.isPrimary);
  const minDate = addMonths(today(), MIN_MONTHS);
  return [
    { key: 'objective', label: mt('Obiettivo scritto'), satisfied: isText(i.objectiveText, 10), detail: null },
    { key: 'without_ai', label: mt('Detto che cosa faremmo senza AI'), satisfied: isText(i.withoutAi, 10), detail: null },
    { key: 'eight_categories', label: mt('Ogni voce di costo ha una stima o un motivo per lo zero'), satisfied: missing.length === 0, detail: missing.length ? `Mancano: ${missing.join(', ')}.` : null },
    { key: 'exit_cost', label: mt('Costo di uscita stimato o motivato a zero'), satisfied: exit.plannedEur !== null || !!exit.zeroReason, detail: null },
    { key: 'primary_benefit', label: mt('Un beneficio principale con obiettivo e data di misura'), satisfied: !!primary, detail: null },
    { key: 'baseline_ready', label: mt('Valore di partenza registrato per ogni beneficio'), satisfied: bens.length > 0 && bens.every((b) => b.baselineValue !== null), detail: bens.some((b) => b.baselineValue === null) ? mt('Lo rileva una persona che non ha proposto l’iniziativa.') : null },
    { key: 'measure_date', label: mt('Prima misura almeno {months} mesi dopo l’approvazione', { months: MIN_MONTHS }), satisfied: bens.every((b) => i.status !== 'draft' && i.status !== 'awaiting_decision' ? true : b.firstMeasureOn >= minDate), detail: null },
    ...(bens.some((b) => b.measuredOnStaff) ? [{ key: 'staff_collection', label: mt('Scheda di rilevazione sulle misure del lavoro attiva'), satisfied: STAFF_COLLECTION[i.tenantId], detail: null }] : []),
  ];
}
const unmet = (i: Ini) => checks(i).filter((c) => !c.satisfied).map(({ key, label, detail }) => ({ key, label, detail }));

function whatHappensNext(i: Ini): string {
  const d = personOf(i.deciderId);
  switch (i.status) {
    case 'draft': {
      const who = personOf(pickDecider(i, partiesWithReason(i)));
      return mt('Quando le otto voci di costo e il valore di partenza sono completi, invii il caso: lo decide {who}.', { who: who ? `${who.name} (${who.roleLabel})` : mt('una persona che non ne fa parte') });
    }
    case 'awaiting_decision':
      return mt('{name} decide. Se approva, obiettivo e valore di partenza si fissano e non si cambiano più.', { name: d?.name ?? mt('Chi decide') });
    case 'approved':
      return mt('Il {nextMeasureOn} una persona che non ha proposto l’iniziativa registrerà la misura. Fino ad allora non serve fare nulla.', { nextMeasureOn: fmtDay(i.nextMeasureOn) });
    case 'in_review':
      return mt('{name} sceglie se proseguire, correggere, ridimensionare o fermare. I costi già spesi non contano per questa scelta.', { name: d?.name ?? mt('Chi decide') });
    case 'stopped':
      return mt('L’iniziativa è ferma. Gli impieghi collegati non si spengono da soli: ne valutano il ritiro i loro responsabili.');
    default:
      return mt('Non approvata. Resta nel registro; per riproporla serve una nuova iniziativa.');
  }
}

/** Il passo che tocca a chi guarda (uno solo). */
function myAction(u: User, i: Ini): { kind: string; label: string; heading: string } | null {
  const parties = partiesWithReason(i);
  if (i.status === 'draft') {
    const recorder = RECORDERS.includes(u.role) && !parties.has(u.id);
    if (recorder && benefitsOf(i).some((b) => b.baselineValue === null)) return { kind: 'record_baseline', label: mt('Rileva il valore di partenza'), heading: mt('Rileva il valore di partenza di «{title}»', { title: i.title }) };
    if (i.proposedBy === u.id || u.role === 'caio') {
      const open = unmet(i).filter((c) => c.key !== 'baseline_ready');
      if (open.length) return { kind: 'complete_draft', label: mt('Completa il caso'), heading: mt('Completa il caso «{title}»', { title: i.title }) };
      if (!unmet(i).length) return { kind: 'submit', label: mt('Invia per la decisione'), heading: mt('Invia «{title}» per la decisione', { title: i.title }) };
    }
    return null;
  }
  if (i.status === 'awaiting_decision' && i.deciderId === u.id) return { kind: 'decide_approval', label: mt('Approva o rinvia'), heading: mt('Decidi se approvare «{title}»', { title: i.title }) };
  if (i.status === 'approved' && RECORDERS.includes(u.role) && !parties.has(u.id) && benefitsOf(i).some((b) => benefitStatus(i, b) === 'due'))
    return { kind: 'record_measure', label: mt('Registra la misura'), heading: mt('Registra la misura di «{title}»', { title: i.title }) };
  if (i.status === 'in_review' && i.deciderId === u.id) return { kind: 'decide_review', label: mt('Decidi il riesame'), heading: mt('Decidi il riesame di «{title}»', { title: i.title }) };
  return null;
}
const WHY: Record<string, string> = {
  record_baseline: mt('Tocca a te perché non hai proposto l’iniziativa: il valore di partenza lo rileva chi non ne è parte, così il confronto resta credibile.'),
  complete_draft: mt('Tocca a te perché hai proposto l’iniziativa.'),
  submit: mt('Tocca a te perché hai proposto l’iniziativa: il caso è completo.'),
  decide_approval: mt('Tocca a te perché la piattaforma ti ha scelto come chi decide: non hai proposto né preparato l’iniziativa.'),
  record_measure: mt('Tocca a te perché non hai proposto l’iniziativa: la misura la registra chi non ne è parte.'),
  decide_review: mt('Tocca a te perché decidi l’esito del riesame: non hai proposto né misurato l’iniziativa.'),
};

function waitingFor(u: User, i: Ini) {
  if (myAction(u, i)) return null;
  if (i.status === 'awaiting_decision' || i.status === 'in_review') return personOf(i.deciderId);
  if (i.status === 'draft' && benefitsOf(i).some((b) => b.baselineValue === null) && benefitsOf(i).length) return personOf(recorderFor(i));
  if (i.status === 'draft') return personOf(i.proposedBy);
  return null;
}
function sentence(i: Ini): string {
  const prim = benefitsOf(i).find((b) => b.isPrimary);
  if (i.status === 'draft' && i.deferCount > 0) return mtp('Rinviata una volta: {note}.|Rinviata {count} volte: {note}.', i.deferCount, { note: i.deferNote ?? mt('manca un elemento') });
  if (i.status === 'draft') return unmet(i).length ? mtp('In preparazione: manca una cosa prima dell’invio.|In preparazione: mancano {count} cose prima dell’invio.', unmet(i).length) : mt('Pronta da inviare per la decisione.');
  if (i.status === 'awaiting_decision') return mt('Aspetta la decisione di {name}.', { name: nameOf(i.deciderId) ?? mt('chi decide') });
  if (i.status === 'in_review' && prim?.measurements[0]) {
    const m = prim.measurements[0];
    const e = effect(prim, m);
    return mt('Misura di {period}: {e} {unit} in meno rispetto al confronto, il {e2}% dell’obiettivo. Ora si decide come proseguire.', { period: m.period, e, unit: prim.unit, e2: pctOfTarget(prim, e) });
  }
  if (i.status === 'approved') return mt('Approvata: la prima misura è il {nextMeasureOn}.', { nextMeasureOn: fmtDay(i.nextMeasureOn) });
  if (i.status === 'stopped') return mt('Fermata dopo il riesame.');
  return mt('Non approvata.');
}

/* ---------- Viste ---------- */

function rowView(u: User, i: Ini) {
  const prim = benefitsOf(i).find((b) => b.isPrimary) ?? null;
  const last = prim?.measurements[0] ?? null;
  const lines = catLines(i);
  const showCosts = visibility(u) !== 'summary';
  return {
    id: i.id, code: i.code, title: i.title, status: i.status, statusLabel: STATUS_LABEL[i.status], sentence: sentence(i),
    systems: i.systemIds.map((id) => ({ id, name: sysName(id), shortName: sysName(id) })),
    benefitSummary: prim ? { metric: prim.metric, baseline: prim.baselineValue, target: prim.targetValue, lastEffect: last ? effect(prim, last) : null, unit: prim.unit, provenanceLabel: prim.comparisonMethod === 'expert_estimate' ? mt('stima') : mt('fatto') } : null,
    costs: showCosts ? { plannedHorizonEur: lines.reduce((s, l) => s + (l.plannedEur ?? 0), 0), actualToDateEur: lines.reduce((s, l) => s + (l.actualEur ?? 0), 0) } : null,
    signals: i.deferCount >= 2 ? [mt('Rinviata due volte: la prossima decisione la prende il vertice.')] : [],
    whatHappensNext: whatHappensNext(i),
    myTurn: !!myAction(u, i),
    waitingFor: waitingFor(u, i),
  };
}

function overview(u: User) {
  const mine = [...iniDb.initiatives.values()].filter((i) => canSee(u, i));
  const todo = mine.flatMap((i) => {
    const a = myAction(u, i);
    return a ? [{ kind: a.kind, initiativeId: i.id, heading: a.heading, sentence: sentence(i), why: WHY[a.kind], actionLabel: a.label, dueDate: null, taskId: null }] : [];
  });
  const order = ['awaiting_decision', 'in_review', 'draft', 'approved', 'stopped', 'rejected'];
  const items = mine
    .sort((a, b) => Number(!!myAction(u, b)) - Number(!!myAction(u, a)) || order.indexOf(a.status) - order.indexOf(b.status) || a.code.localeCompare(b.code))
    .map((i) => rowView(u, i));
  // benefici raggiunti sulle misure scadute (una misura mai registrata conta come non raggiunta)
  const due = mine.flatMap((i) => benefitsOf(i).filter((b) => ['on_target', 'below_target', 'not_measured', 'due'].includes(benefitStatus(i, b)) || (b.family === 'economic' && i.status === 'in_review')).map((b) => [i, b] as const));
  const onTarget = due.filter(([i, b]) => benefitStatus(i, b) === 'on_target').length;
  const planned = mine.flatMap((i) => costsOf(i).filter((c) => c.kind === 'planned' && ['approved', 'in_review', 'stopped'].includes(i.status) && c.period <= '2026')).reduce((s, c) => s + c.amountEur, 0);
  const actual = mine.flatMap((i) => costsOf(i).filter((c) => c.kind === 'actual')).reduce((s, c) => s + c.amountEur, 0);
  const awaiting = mine.filter((i) => i.status === 'awaiting_decision').length;
  const first = todo[0];
  const headline = todo.length
    ? `${mtp('Una iniziativa aspetta te|{count} iniziative aspettano te', todo.length)}${awaiting ? mtp('; una aspetta una decisione|; {count} aspettano una decisione', awaiting) : ''}.`
    : mine.length
      ? mt('Nessuna iniziativa aspetta te.')
      : mt('Non ci sono ancora iniziative che puoi vedere.');
  return {
    status: { headline, actor: u.role, nextAction: first ? { label: first.actionLabel, href: `/iniziative/${first.initiativeId}` } : null },
    todo,
    items,
    numbers: {
      benefitsOnTarget: due.length ? { numerator: onTarget, denominator: due.length, note: mt('Contano le misure scadute; una misura mai registrata conta come non raggiunta.') } : null,
      costVsPlanned: planned ? { actualEur: actual, plannedEur: planned, pct: Math.round((actual / planned) * 100), period: mt('fino al 2026') } : null,
      awaitingDecision: awaiting,
    },
    capacityCost: visibility(u) === 'full' && iniDb.capacity.has(u.tenantId) ? { year: 2026, amountEur: iniDb.capacity.get(u.tenantId)!, note: mt('Costi comuni (piattaforma, tempo di chi governa): non ripartiti sulle iniziative.') } : null,
    permissions: { canPropose: !['auditor', 'board'].includes(u.role), canEditSettings: u.role === 'caio' },
    visibility: visibility(u),
  };
}

function detailView(u: User, i: Ini) {
  const a = myAction(u, i);
  const parties = partiesWithReason(i);
  const draft = i.status === 'draft';
  const bens = benefitsOf(i);
  const recorder = RECORDERS.includes(u.role) && !parties.has(u.id);
  const canEdit = draft && (i.proposedBy === u.id || u.role === 'caio');
  return {
    ...rowView(u, i),
    objectiveText: i.objectiveText, withoutAi: i.withoutAi, processName: i.processName, horizonYears: i.horizonYears, origin: i.origin,
    proposedBy: personOf(i.proposedBy),
    decider: personOf(i.deciderId ?? (draft ? pickDecider(i, parties) : null)),
    deferCount: i.deferCount, deferNote: i.deferNote,
    package: i.frozenAt ? { frozenAt: i.frozenAt, hash: i.packageHash, decidedBy: nameOf(i.deciderId), items: [] } : null,
    costs: visibility(u) === 'summary' ? null : { byCategory: catLines(i), internalTimeNote: mt('Il tempo interno vale {DAY_RATE} € a giornata.', { DAY_RATE }) },
    benefits: bens.map((b) => ({
      id: b.id, family: b.family, metric: b.metric, unit: b.unit, definition: b.definition, direction: b.direction, targetValue: b.targetValue,
      comparisonMethod: b.comparisonMethod, comparisonNote: b.comparisonNote, firstMeasureOn: b.firstMeasureOn, measuredOnStaff: b.measuredOnStaff,
      realisingDecision: b.realisingDecision, baselineValue: b.baselineValue, baselinePeriod: b.baselinePeriod, baselineSource: b.baselineSource,
      baselineRecordedByName: nameOf(b.baselineRecordedBy), isPrimary: b.isPrimary, status: benefitStatus(i, b),
      measurements: b.measurements.map((m) => {
        const e = effect(b, m);
        return { period: m.period, measuredOn: m.measuredOn, observedValue: m.observedValue, comparisonValue: m.comparisonValue, attributableEffect: e, pctOfTarget: pctOfTarget(b, e), provenanceLabel: m.provenance === 'estimate' ? mt('stima') : mt('fatto') };
      }),
    })),
    checks: draft ? checks(i) : [],
    nextStep: {
      heading: a?.heading ?? (waitingFor(u, i) ? mt('Tocca a {name}', { name: waitingFor(u, i)!.name }) : STATUS_LABEL[i.status]),
      sentence: a ? WHY[a.kind] : whatHappensNext(i),
      primaryAction: a ? { kind: a.kind, label: a.label } : null,
      waitingFor: waitingFor(u, i),
    },
    history: visibility(u) === 'summary' ? [] : i.history,
    version: i.version,
    permissions: {
      canEdit,
      canSubmit: draft && (i.proposedBy === u.id || u.role === 'caio'),
      canRecordBaseline: Object.fromEntries(bens.map((b) => [b.id, draft && recorder && b.baselineValue === null])),
      canRecordMeasure: Object.fromEntries(bens.map((b) => [b.id, i.status === 'approved' && recorder && benefitStatus(i, b) === 'due'])),
      canDecide: i.status === 'awaiting_decision' && i.deciderId === u.id,
      canReview: i.status === 'in_review' && i.deciderId === u.id,
    },
  };
}

/* ---------- Dati dimostrativi ---------- */

function seedModule() {
  for (const [tid, active] of [[ALFA, true], [BETA, true]] as const) {
    const mods = db.tenants[tid]?.modules;
    if (!mods) continue;
    let m = mods.find((x: Json) => x.key === MODULE);
    if (!m) {
      m = { key: MODULE, label: mt('Iniziative e valore'), description: mt('Costi e benefici delle iniziative AI: obiettivo e confronto fissati prima, misure di un’altra persona.'), alwaysOn: false, active, changedAt: '2026-12-01T09:00:00.000Z', requiresSecondApproval: false, pendingChange: null, governance: false };
      mods.push(m);
    }
    m.features = [...new Set([...(m.features ?? []), INITIATIVES_FEATURE])];
  }
}

function seed() {
  iniDb.initiatives.clear();
  iniDb.costs = [];
  iniDb.zero.clear();
  iniDb.benefits.clear();
  iniDb.capacity.clear();
  seedModule();
  iniDb.capacity.set(ALFA, 38000);

  const base = (x: Partial<Ini> & Pick<Ini, 'id' | 'tenantId' | 'code' | 'title' | 'objectiveText' | 'processName' | 'systemIds' | 'proposedBy' | 'status'>): Ini => ({
    withoutAi: null, origin: 'planned', horizonYears: 3, deferCount: 0, deferNote: null, packageHash: null, frozenAt: null, nextMeasureOn: null, version: 1, deciderId: null, createdAt: '2025-09-01T09:00:00.000Z', history: [], ...x,
  });
  const cost = (initiativeId: string, category: string, amountEur: number, enteredBy: string, kind: 'planned' | 'actual' = 'planned', nature = 'one_off', period = '2026') =>
    iniDb.costs.push({ id: newId(), initiativeId, category, nature, kind, period, amountEur, enteredBy });

  /* Pratiche lavorate più in fretta (Analisi Documenti): approvata, misurata, al riesame */
  const p = base({
    id: INI.pratiche, tenantId: ALFA, code: 'INI-2026-01', title: mt('Pratiche lavorate più in fretta'), objectiveText: mt('Ridurre il tempo per lavorare una pratica, così l’ufficio regge i picchi senza straordinari.'),
    withoutAi: mt('Assumeremmo due persone a tempo determinato nei mesi di picco.'), processName: mt('Lavorazione delle pratiche'), systemIds: [SYS.analisi], proposedBy: U.rinaldi,
    status: 'in_review', frozenAt: '2025-10-14T10:00:00.000Z', packageHash: hash('pratiche-2025-10-14'), nextMeasureOn: '2026-09-30', deciderId: U.roberto,
  });
  iniDb.initiatives.set(p.id, p);
  for (const [c, v] of [['compute', 36000], ['licences_services', 54000], ['data', 12000], ['people_consulting', 24000], ['integration', 30000], ['operations', 14000], ['decommissioning', 6000], ['compliance', 6000]] as const) cost(p.id, c, v, U.rinaldi);
  cost(p.id, 'licences_services', 18000, U.chiara, 'actual');
  cost(p.id, 'compute', 11280, U.chiara, 'actual');
  cost(p.id, 'integration', 12000, U.chiara, 'actual');
  iniDb.benefits.set(INI.bPratiche, {
    id: INI.bPratiche, initiativeId: p.id, family: 'operational', metric: mt('Tempo medio per lavorare una pratica'), unit: mt('minuti'), definition: mt('Media mensile dal gestionale delle pratiche, solo pratiche chiuse.'),
    direction: 'decrease', targetValue: 30, comparisonMethod: 'control_group', comparisonNote: mt('Ufficio non ancora coinvolto'), firstMeasureOn: '2026-09-30', measuredOnStaff: true, realisingDecision: null,
    isPrimary: true, declaredBy: U.rinaldi, baselineValue: 42, baselinePeriod: mt('terzo trimestre 2025'), baselineSource: mt('Gestionale delle pratiche'), baselineRecordedBy: U.laura,
    measurements: [{ period: mt('terzo trimestre 2026'), measuredOn: '2026-10-05', observedValue: 31, comparisonValue: 40, provenance: 'fact', recordedBy: U.chiara, aggregation: 'org_unit', source: mt('Gestionale delle pratiche') }], notMeasured: false,
  });
  iniDb.benefits.set(INI.bRisparmio, {
    id: INI.bRisparmio, initiativeId: p.id, family: 'economic', metric: mt('Straordinari evitati nei mesi di picco'), unit: 'euro', definition: mt('Ore di straordinario pagate nei mesi di picco, dal sistema paghe.'),
    direction: 'decrease', targetValue: 0, comparisonMethod: 'adjusted_periods', comparisonNote: mt('Stessi mesi dell’anno prima, corretti per il numero di pratiche'), firstMeasureOn: '2026-09-30', measuredOnStaff: false,
    realisingDecision: mt('Rivedere il piano dei turni nei mesi di picco'), isPrimary: false, declaredBy: U.rinaldi, baselineValue: 18000, baselinePeriod: '2025', baselineSource: mt('Sistema paghe'), baselineRecordedBy: U.laura,
    measurements: [{ period: mt('terzo trimestre 2026'), measuredOn: '2026-10-05', observedValue: 18000, comparisonValue: 18000, provenance: 'fact', recordedBy: U.chiara, aggregation: 'organisation', source: mt('Sistema paghe: manca la decisione sui turni, il risparmio resta a zero') }], notMeasured: false,
  });
  p.history = [
    { at: '2026-10-05T09:00:00.000Z', presentation: mt('Chiara Bassi ha registrato la misura del terzo trimestre 2026: 9 minuti in meno rispetto al confronto, il 75% dell’obiettivo.') },
    { at: '2025-10-14T10:00:00.000Z', presentation: mt('Roberto Lombardi ha approvato l’iniziativa: obiettivo e misure sono fissati dal 14 ottobre 2025.') },
    { at: '2025-09-20T09:00:00.000Z', presentation: mt('Laura Conti ha rilevato il valore di partenza del tempo per pratica: 42 minuti (terzo trimestre 2025).') },
    { at: '2025-09-01T09:00:00.000Z', presentation: mt('Marco Rinaldi ha proposto l’iniziativa.') },
  ];

  /* Selezione CV: rinviata una volta, torna in bozza (manca il valore di partenza) */
  const cv = base({
    id: INI.cv, tenantId: ALFA, code: 'INI-2026-02', title: mt('Selezione dei candidati più rapida'), objectiveText: mt('Chiudere prima le selezioni del magazzino, senza perdere candidati validi.'),
    withoutAi: mt('Un selezionatore in più a tempo parziale.'), processName: mt('Selezione del personale'), systemIds: [SYS.selezioneCv], proposedBy: U.giulia,
    status: 'draft', deferCount: 1, deferNote: mt('manca il valore di partenza dei tempi di assunzione rilevato da chi non propone, atteso entro il 15 gennaio 2027'), version: 3, createdAt: '2026-10-20T09:00:00.000Z',
  });
  iniDb.initiatives.set(cv.id, cv);
  for (const [c, v] of [['compute', 4000], ['licences_services', 42000], ['people_consulting', 9000], ['integration', 8000], ['operations', 5000], ['decommissioning', 3000]] as const) cost(cv.id, c, v, U.giulia);
  iniDb.zero.set(`${cv.id}:data`, { reason: mt('I dati sono i CV che arrivano già oggi dal sito.'), enteredBy: U.giulia });
  iniDb.zero.set(`${cv.id}:compliance`, { reason: mt('Gli adempimenti li segue Compliance con il tempo già previsto.'), enteredBy: U.giulia });
  iniDb.benefits.set(INI.bCv, {
    id: INI.bCv, initiativeId: cv.id, family: 'operational', metric: mt('Giorni per chiudere una selezione'), unit: mt('giorni'), definition: mt('Dalla pubblicazione dell’annuncio alla firma, media mensile.'),
    direction: 'decrease', targetValue: 20, comparisonMethod: 'adjusted_periods', comparisonNote: mt('Stessi mesi dell’anno prima'), firstMeasureOn: addMonths(today(), 6), measuredOnStaff: false, realisingDecision: null,
    isPrimary: true, declaredBy: U.giulia, baselineValue: null, baselinePeriod: null, baselineSource: null, baselineRecordedBy: null, measurements: [], notMeasured: false,
  });
  cv.history = [
    { at: '2026-11-20T10:00:00.000Z', presentation: mt('Roberto Lombardi ha rinviato la decisione: manca il valore di partenza dei tempi di assunzione rilevato da chi non propone.') },
    { at: '2026-10-20T09:00:00.000Z', presentation: mt('Giulia Moretti ha proposto l’iniziativa.') },
  ];

  /* Assistente per i clienti (SmartHub Assist): proposta da Chiara, aspetta il vertice */
  const cl = base({
    id: INI.clienti, tenantId: ALFA, code: 'INI-2026-03', title: mt('Risposte ai clienti più veloci'), objectiveText: mt('Rispondere prima alle domande ricorrenti dei clienti, lasciando alle persone i casi difficili.'),
    withoutAi: mt('Rafforzeremmo il servizio clienti con due persone nei mesi di picco.'), processName: mt('Assistenza ai clienti'), systemIds: [SYS.smarthub], proposedBy: U.chiara,
    status: 'awaiting_decision', deciderId: U.roberto, version: 4, createdAt: '2026-11-02T09:00:00.000Z',
  });
  iniDb.initiatives.set(cl.id, cl);
  for (const [c, v] of [['compute', 15000], ['licences_services', 36000], ['data', 4000], ['people_consulting', 12000], ['integration', 10000], ['operations', 9000], ['decommissioning', 5000], ['compliance', 3000]] as const) cost(cl.id, c, v, U.chiara);
  iniDb.benefits.set(INI.bClienti, {
    id: INI.bClienti, initiativeId: cl.id, family: 'operational', metric: mt('Tempo di prima risposta a un cliente'), unit: mt('ore'), definition: mt('Ore lavorative dalla domanda alla prima risposta utile, media mensile dal sistema dei ticket.'),
    direction: 'decrease', targetValue: 4, comparisonMethod: 'adjusted_periods', comparisonNote: mt('Stessi mesi dell’anno prima, corretti per il numero di domande'), firstMeasureOn: addMonths(today(), 5), measuredOnStaff: false, realisingDecision: null,
    isPrimary: true, declaredBy: U.chiara, baselineValue: 9, baselinePeriod: mt('novembre 2026'), baselineSource: mt('Sistema dei ticket'), baselineRecordedBy: U.laura, measurements: [], notMeasured: false,
  });
  cl.history = [
    { at: '2026-12-01T09:00:00.000Z', presentation: mt('Chiara Bassi ha inviato il caso: lo decide Roberto Lombardi (vertice).') },
    { at: '2026-11-28T09:00:00.000Z', presentation: mt('Laura Conti ha rilevato il valore di partenza del tempo di prima risposta: 9 ore (novembre 2026).') },
    { at: '2026-11-02T09:00:00.000Z', presentation: mt('Chiara Bassi ha proposto l’iniziativa.') },
  ];

  /* Beta (light): bozza su Chatbot Spedizioni */
  const b = base({
    id: INI.beta, tenantId: BETA, code: 'INI-2026-01', title: mt('Meno chiamate sullo stato delle spedizioni'), objectiveText: mt('Ridurre le chiamate dei clienti che chiedono solo dove è la spedizione.'),
    withoutAi: mt('Una pagina di tracciamento migliore sul sito.'), processName: mt('Assistenza sulle spedizioni'), systemIds: [SYS_CHATBOT_BETA], proposedBy: U.anna, status: 'draft', createdAt: '2026-11-15T09:00:00.000Z',
  });
  iniDb.initiatives.set(b.id, b);
  for (const [c, v] of [['compute', 3000], ['licences_services', 9000], ['people_consulting', 2000], ['operations', 1500], ['decommissioning', 800], ['compliance', 500]] as const) cost(b.id, c, v, U.anna);
  iniDb.zero.set(`${b.id}:data`, { reason: mt('Usa solo lo stato delle spedizioni, già disponibile.'), enteredBy: U.anna });
  iniDb.zero.set(`${b.id}:integration`, { reason: mt('Il collegamento al gestionale c’è già.'), enteredBy: U.anna });
  iniDb.benefits.set(INI.bBeta, {
    id: INI.bBeta, initiativeId: b.id, family: 'operational', metric: mt('Chiamate per lo stato della spedizione'), unit: mt('chiamate al mese'), definition: mt('Chiamate classificate «dov’è la mia spedizione» nel centralino.'),
    direction: 'decrease', targetValue: 700, comparisonMethod: 'adjusted_periods', comparisonNote: mt('Periodi corretti per i volumi'), firstMeasureOn: addMonths(today(), 6), measuredOnStaff: false, realisingDecision: null,
    isPrimary: true, declaredBy: U.anna, baselineValue: 1200, baselinePeriod: mt('ottobre 2026'), baselineSource: mt('Centralino'), baselineRecordedBy: U.marta, measurements: [], notMeasured: false,
  });
  b.history = [{ at: '2026-11-15T09:00:00.000Z', presentation: mt('Anna Ricci ha proposto l’iniziativa.') }];
}
seed();
onReset.push(seed);

/* ---------- Rotte ---------- */

function ctx(request: Request): { error: Response } | { u: User } {
  const u = requestUser(request);
  if (!u) return { error: unauthorized() };
  if (!isOn(u.tenantId)) return { error: inactive() };
  return { u };
}
function ctxOne(request: Request, id: string): { error: Response } | { u: User; i: Ini } {
  const c = ctx(request);
  if ('error' in c) return c;
  const i = iniDb.initiatives.get(id);
  if (!i || !canSee(c.u, i)) return { error: notFound() };
  return { u: c.u, i };
}
const canWritePlanned = (u: User, i: Ini) => i.proposedBy === u.id || ['caio', 'compliance', 'procurement'].includes(u.role);
const PERIOD_RE = /^\d{4}(-Q[1-4])?$/;

export const initiativesHandlers = [
  http.get(`${API}/initiatives`, ({ request }) => {
    const c = ctx(request);
    if ('error' in c) return c.error;
    const url = new URL(request.url);
    if (url.searchParams.has('sort') || url.searchParams.has('order')) return badField('sort', mt('L’ordine lo decide la piattaforma'));
    return ok(overview(c.u));
  }),

  http.get(`${API}/initiatives/suggestions`, ({ request }) => {
    const c = ctx(request);
    if ('error' in c) return c.error;
    if (['auditor', 'board'].includes(c.u.role)) return forbidden(mt('Le iniziative le propongono le altre funzioni'));
    if (c.u.tenantId !== ALFA) return ok([]);
    const used = new Set([...iniDb.initiatives.values()].flatMap((i) => i.systemIds));
    if (used.has(SYS_MEETINGS)) return ok([]);
    if (c.u.role === 'system_owner' && ownerOf(SYS_MEETINGS) !== c.u.id) return ok([]);
    return ok([
      {
        source: { type: 'registry_system', id: SYS_MEETINGS, label: mt('Impiego in prova «Sintesi riunioni (sperimentazione)» (registro), senza iniziativa') },
        prefill: { title: mt('Sintesi delle riunioni commerciali'), objectiveText: null, processName: mt('Preparazione delle riunioni commerciali'), systemIds: [SYS_MEETINGS], origin: 'registry' },
        hints: [{ category: 'licences_services', text: mt('Il fornitore è indicato nel registro: ricorda il canone.') }],
        workplaceNotice: mt('Lo strumento è usato sul lavoro delle persone: se misuri tempi o carichi, serve la scheda di rilevazione.'),
      },
    ]);
  }),

  http.get(`${API}/initiatives/:id`, ({ request, params }) => {
    const c = ctxOne(request, String(params.id));
    if ('error' in c) return c.error;
    return ok(detailView(c.u, c.i));
  }),

  http.post(`${API}/initiatives`, async ({ request }) => {
    const c = ctx(request);
    if ('error' in c) return c.error;
    const u = c.u;
    if (['auditor', 'board'].includes(u.role)) return forbidden(mt('Le iniziative le propongono le altre funzioni'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const bad = extra(b, ['title', 'objectiveText', 'processName', 'origin', 'originRef', 'systemIds', 'horizonYears', 'fromSuggestion'], ['code', 'status']);
    if (bad) return bad;
    if (!isText(b.title, 3, 120)) return badField('title', mt('Il titolo va da 3 a 120 caratteri'));
    if (!isText(b.objectiveText, 10, 500)) return badField('objectiveText', mt('Scrivi a che cosa serve in almeno 10 caratteri'));
    if (!isText(b.processName, 2, 120)) return badField('processName', mt('Indica il processo che cambia'));
    if (!['planned', 'wizard', 'shadow_ai', 'registry'].includes(b.origin)) return badField('origin', mt('Origine non valida'));
    if (!Array.isArray(b.systemIds) || b.systemIds.length === 0) return badField('systemIds', mt('Scegli almeno un impiego'));
    for (const sid of b.systemIds) {
      const s = typeof sid === 'string' ? db.systems.get(sid) : undefined;
      if (!s || s.tenantId !== u.tenantId) return badField('systemIds', mt('Impiego non valido'));
      if (s.listItem.lifecycleStatus === 'retired') return badField('systemIds', mt('Un impiego ritirato non si collega'));
      if (u.role === 'system_owner' && s.listItem.ownerId !== u.id) return forbidden(mt('Puoi proporre iniziative solo sui tuoi impieghi'));
    }
    const n = [...iniDb.initiatives.values()].filter((x) => x.tenantId === u.tenantId).length + 1;
    const i: Ini = {
      id: newId(), tenantId: u.tenantId, code: `INI-2026-${String(n).padStart(2, '0')}`, title: b.title.trim(), objectiveText: b.objectiveText.trim(), withoutAi: null, processName: b.processName.trim(),
      systemIds: b.systemIds, origin: b.origin, horizonYears: isNum(b.horizonYears) && b.horizonYears >= 1 && b.horizonYears <= 5 ? b.horizonYears : 3, status: 'draft', deferCount: 0, deferNote: null,
      packageHash: null, frozenAt: null, nextMeasureOn: null, proposedBy: u.id, version: 1, deciderId: null, createdAt: nowIso(), history: [],
    };
    iniDb.initiatives.set(i.id, i);
    log(i, mt('{name} ha proposto l’iniziativa.', { name: u.name }));
    return ok(detailView(u, i), 201);
  }),

  http.patch(`${API}/initiatives/:id`, async ({ request, params }) => {
    const c = ctxOne(request, String(params.id));
    if ('error' in c) return c.error;
    const { u, i } = c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const bad = extra(b, ['title', 'objectiveText', 'withoutAi', 'processName', 'systemIds', 'horizonYears', 'version']);
    if (bad) return bad;
    if (!(i.proposedBy === u.id || u.role === 'caio')) return forbidden(mt('Il caso lo modifica chi l’ha proposto o il CAIO'));
    if (i.frozenAt || i.status !== 'draft') return fail(409, 'FROZEN_AFTER_APPROVAL', mt('Questo valore è stato fissato all’approvazione: non si cambia.'));
    if (b.version !== i.version) return fail(409, 'INITIATIVE_STATE_CHANGED', mt('Qualcuno ha cambiato l’iniziativa nel frattempo: ricarica e riprova.'));
    if (b.withoutAi !== undefined && !isText(b.withoutAi, 10, 500)) return badField('withoutAi', mt('Scrivi che cosa fareste senza AI in almeno 10 caratteri'));
    if (b.objectiveText !== undefined && !isText(b.objectiveText, 10, 500)) return badField('objectiveText', mt('Scrivi a che cosa serve in almeno 10 caratteri'));
    if (b.withoutAi !== undefined) i.withoutAi = b.withoutAi.trim();
    if (b.objectiveText !== undefined) i.objectiveText = b.objectiveText.trim();
    if (isText(b.title, 3, 120)) i.title = b.title.trim();
    i.version += 1;
    return ok(detailView(u, i));
  }),

  http.post(`${API}/initiatives/:id/costs`, async ({ request, params }) => {
    const c = ctxOne(request, String(params.id));
    if ('error' in c) return c.error;
    const { u, i } = c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const bad = extra(b, ['category', 'nature', 'kind', 'period', 'amountEur', 'internalDays', 'isEstimate', 'afterRetirement', 'source', 'note', 'correctsId', 'rationale']);
    if (bad) return bad;
    if (!CATEGORIES.includes(b.category)) return badField('category', mt('Voce di costo fuori elenco'));
    if (!['one_off', 'recurring'].includes(b.nature)) return badField('nature', mt('Indica se è una spesa una tantum o ricorrente'));
    if (!['planned', 'actual'].includes(b.kind)) return badField('kind', mt('Tipo di costo non valido'));
    if (typeof b.period !== 'string' || !PERIOD_RE.test(b.period)) return badField('period', mt('Periodo non valido (anno o trimestre)'));
    const hasAmount = b.amountEur !== undefined;
    const hasDays = b.internalDays !== undefined;
    if (hasAmount === hasDays) return badField('amountEur', mt('Indica l’importo oppure le giornate interne, non entrambi'));
    if ((hasAmount && (!isNum(b.amountEur) || b.amountEur < 0)) || (hasDays && (!isNum(b.internalDays) || b.internalDays < 0))) return badField(hasAmount ? 'amountEur' : 'internalDays', mt('L’importo non può essere negativo'));
    if (b.kind === 'planned') {
      if (i.status !== 'draft') return fail(409, 'FROZEN_AFTER_APPROVAL', mt('I costi previsti sono fissati all’approvazione: si aggiungono solo i costi sostenuti.'));
      if (!canWritePlanned(u, i)) return forbidden(mt('I costi previsti li scrive chi propone, il CAIO, Compliance o Procurement'));
    } else if (!['caio', 'procurement', 'compliance'].includes(u.role)) return forbidden(mt('I costi sostenuti li registrano il CAIO, Procurement o Compliance'));
    const amount = hasAmount ? Math.round(b.amountEur * 100) / 100 : Math.round(b.internalDays * DAY_RATE * 100) / 100;
    const row: Cost = { id: newId(), initiativeId: i.id, category: b.category, nature: b.nature, kind: b.kind, period: b.period, amountEur: amount, enteredBy: u.id };
    iniDb.costs.push(row);
    i.version += 1;
    log(i, `${b.kind === 'planned' ? mt('{name} ha aggiunto un costo previsto per «{category}»: {amount}', { name: u.name, category: CAT_LABEL[b.category].toLowerCase(), amount: eur(amount) }) : mt('{name} ha aggiunto un costo sostenuto per «{category}»: {amount}', { name: u.name, category: CAT_LABEL[b.category].toLowerCase(), amount: eur(amount) })}${b.nature === 'recurring' ? mt(' all’anno') : ''}.`);
    return ok({ id: row.id, category: row.category, amountEur: row.amountEur, kind: row.kind }, 201);
  }),

  http.put(`${API}/initiatives/:id/zero-reasons/:category`, async ({ request, params }) => {
    const c = ctxOne(request, String(params.id));
    if ('error' in c) return c.error;
    const { u, i } = c;
    const cat = String(params.category);
    if (!CATEGORIES.includes(cat as (typeof CATEGORIES)[number])) return badField('category', mt('Voce di costo fuori elenco'));
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const bad = extra(b, ['reason']);
    if (bad) return bad;
    if (i.status !== 'draft') return fail(409, 'FROZEN_AFTER_APPROVAL', mt('I costi sono fissati all’approvazione.'));
    if (!canWritePlanned(u, i)) return forbidden(mt('Il motivo lo scrive chi propone, il CAIO, Compliance o Procurement'));
    if (!isText(b.reason, 10, 300)) return badField('reason', mt('Una riga basta, ma almeno 10 caratteri'));
    iniDb.zero.set(`${i.id}:${cat}`, { reason: b.reason.trim(), enteredBy: u.id });
    i.version += 1;
    log(i, mt('{name} ha motivato a zero la voce «{category}».', { name: u.name, category: CAT_LABEL[cat].toLowerCase() }));
    return ok({ category: cat, reason: b.reason.trim() });
  }),

  http.post(`${API}/initiatives/:id/benefits`, async ({ request, params }) => {
    const c = ctxOne(request, String(params.id));
    if ('error' in c) return c.error;
    const { u, i } = c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const bad = extra(b, ['family', 'metric', 'unit', 'definition', 'direction', 'targetValue', 'comparisonMethod', 'comparisonNote', 'firstMeasureOn', 'measuredOnStaff', 'realisingDecision', 'isPrimary'], ['baselineValue', 'status']);
    if (bad) return bad;
    if (i.status !== 'draft') return fail(409, 'FROZEN_AFTER_APPROVAL', mt('I benefici sono fissati all’approvazione.'));
    if (!(i.proposedBy === u.id || ['caio', 'compliance'].includes(u.role))) return forbidden(mt('I benefici li dichiara chi propone, il CAIO o Compliance'));
    if (benefitsOf(i).length >= 3) return fail(409, 'BENEFIT_LIMIT', mt('Al massimo tre benefici: uno principale e due secondari.'));
    if (!['operational', 'economic', 'qualitative'].includes(b.family)) return badField('family', mt('Tipo di beneficio non valido'));
    if (!isText(b.metric, 3, 120)) return badField('metric', mt('Indica che cosa si misura'));
    if (TECH_ONLY.test(String(b.metric).trim())) return badField('metric', mt('Accessi e chiamate non sono un beneficio: indica che cosa migliora nel lavoro'));
    if (!isText(b.unit, 1, 20)) return badField('unit', mt('Indica l’unità (minuti, giorni, euro…)'));
    if (!isText(b.definition, 10, 500)) return badField('definition', mt('Scrivi come si misura e da quale fonte'));
    if (!['decrease', 'increase'].includes(b.direction)) return badField('direction', mt('Indica se meglio vuol dire meno o di più'));
    if (!isNum(b.targetValue)) return badField('targetValue', mt('Indica l’obiettivo con un numero'));
    if (!['control_group', 'adjusted_periods', 'expert_estimate'].includes(b.comparisonMethod)) return badField('comparisonMethod', mt('Scegli con che cosa si confronta'));
    if (!isDate(b.firstMeasureOn)) return badField('firstMeasureOn', mt('Indica la data della prima misura'));
    if (b.firstMeasureOn < addMonths(today(), MIN_MONTHS)) return badField('firstMeasureOn', mt('La prima misura va almeno {MIN_MONTHS} mesi dopo l’approvazione: prima i numeri non dicono ancora niente', { MIN_MONTHS }));
    if (typeof b.measuredOnStaff !== 'boolean') return badField('measuredOnStaff', mt('Indica se la misura riguarda il lavoro delle persone'));
    if (b.family === 'economic' && !isText(b.realisingDecision, 10, 500)) return badField('realisingDecision', mt('Per un beneficio in euro serve la decisione che lo trasforma in risparmio'));
    if (typeof b.isPrimary !== 'boolean') return badField('isPrimary', mt('Indica se è il beneficio principale'));
    if (b.isPrimary && benefitsOf(i).some((x) => x.isPrimary)) return badField('isPrimary', mt('C’è già un beneficio principale'));
    const ben: Benefit = {
      id: newId(), initiativeId: i.id, family: b.family, metric: b.metric.trim(), unit: b.unit.trim(), definition: b.definition.trim(), direction: b.direction, targetValue: b.targetValue,
      comparisonMethod: b.comparisonMethod, comparisonNote: isText(b.comparisonNote, 1, 500) ? b.comparisonNote.trim() : null, firstMeasureOn: b.firstMeasureOn, measuredOnStaff: b.measuredOnStaff,
      realisingDecision: isText(b.realisingDecision, 10, 500) ? b.realisingDecision.trim() : null, isPrimary: b.isPrimary, declaredBy: u.id,
      baselineValue: null, baselinePeriod: null, baselineSource: null, baselineRecordedBy: null, measurements: [], notMeasured: false,
    };
    iniDb.benefits.set(ben.id, ben);
    i.version += 1;
    log(i, mt('{uName} ha dichiarato il beneficio «{metric}».', { uName: u.name, metric: ben.metric }));
    return ok({ id: ben.id }, 201);
  }),

  http.post(`${API}/initiatives/:id/benefits/:bid/baseline`, async ({ request, params }) => {
    const c = ctxOne(request, String(params.id));
    if ('error' in c) return c.error;
    const { u, i } = c;
    const ben = iniDb.benefits.get(String(params.bid));
    if (!ben || ben.initiativeId !== i.id) return notFound();
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const bad = extra(b, ['value', 'period', 'source']);
    if (bad) return bad;
    if (!RECORDERS.includes(u.role)) return forbidden(mt('Il valore di partenza lo rilevano il CAIO, Compliance o Procurement'));
    const parties = partiesWithReason(i);
    if (parties.has(u.id)) return sod('SoD-INI-2', parties.get(u.id)!, mt('{reason}: il valore di partenza lo rileva un’altra persona, così il confronto resta credibile.', { reason: parties.get(u.id)!.charAt(0).toUpperCase() + parties.get(u.id)!.slice(1) }));
    if (i.status !== 'draft' || ben.baselineValue !== null) return fail(409, 'FROZEN_AFTER_APPROVAL', mt('Il valore di partenza è già fissato.'));
    if (ben.measuredOnStaff && !STAFF_COLLECTION[i.tenantId]) return fail(409, 'WORKER_DATA_COLLECTION_MISSING', mt('Questa misura riguarda il lavoro delle persone: prima serve la scheda di rilevazione attiva.'));
    if (!isNum(b.value)) return badField('value', mt('Indica il valore con un numero'));
    if (!isText(b.period, 2, 40)) return badField('period', mt('Indica il periodo (es. novembre 2026)'));
    if (!isText(b.source, 3, 200)) return badField('source', mt('Indica da dove viene il dato'));
    ben.baselineValue = b.value;
    ben.baselinePeriod = b.period.trim();
    ben.baselineSource = b.source.trim();
    ben.baselineRecordedBy = u.id;
    i.version += 1;
    log(i, mt('{uName} ha rilevato il valore di partenza di «{metric}»: {value} {unit} ({baselinePeriod}).', { uName: u.name, metric: ben.metric.toLowerCase(), value: b.value, unit: ben.unit, baselinePeriod: ben.baselinePeriod }));
    return ok(detailView(u, i).benefits.find((x) => x.id === ben.id));
  }),

  http.post(`${API}/initiatives/:id/submit`, async ({ request, params }) => {
    const c = ctxOne(request, String(params.id));
    if ('error' in c) return c.error;
    const { u, i } = c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const bad = extra(b, ['version']);
    if (bad) return bad;
    if (!(i.proposedBy === u.id || u.role === 'caio')) return forbidden(mt('Il caso lo invia chi l’ha proposto o il CAIO'));
    if (i.status !== 'draft' || b.version !== i.version) return fail(409, 'INITIATIVE_STATE_CHANGED', mt('Qualcuno ha cambiato l’iniziativa nel frattempo: ricarica e riprova.'));
    const miss = unmet(i);
    if (miss.length) return fail(409, 'GATE_NOT_SATISFIED', mt('Il caso non è ancora completo.'), { unmet: miss });
    const d = pickDecider(i, partiesWithReason(i));
    if (!d) return fail(409, 'NO_DECIDER', mt('Non c’è nessuno che possa decidere senza essere parte dell’iniziativa.'), { need: mt('una persona del vertice o un CAIO che non ne faccia parte') });
    i.status = 'awaiting_decision';
    i.deciderId = d;
    i.version += 1;
    const who = personOf(d)!;
    log(i, mt('{uName} ha inviato il caso: lo decide {whoName} ({roleLabel}).', { uName: u.name, whoName: who.name, roleLabel: who.roleLabel }));
    return ok({ status: i.status, taskId: newId(), deciderName: who.name, deciderRoleLabel: who.roleLabel, whatHappensNext: whatHappensNext(i) }, 202);
  }),

  http.post(`${API}/initiatives/:id/decision`, async ({ request, params }) => {
    const c = ctxOne(request, String(params.id));
    if ('error' in c) return c.error;
    const { u, i } = c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const bad = extra(b, ['decision', 'rationale', 'missingElement', 'deferUntil'], ['packageHash']);
    if (bad) return bad;
    const parties = partiesWithReason(i);
    if (parties.has(u.id)) return sod('SoD-INI-1', parties.get(u.id)!, mt('{reason}: l’approvazione la decide un’altra persona.', { reason: parties.get(u.id)!.charAt(0).toUpperCase() + parties.get(u.id)!.slice(1) }));
    if (i.status !== 'awaiting_decision') return fail(409, 'DECISION_CLOSED', mt('Questa decisione è già stata presa.'));
    if (i.deciderId !== u.id) return forbidden(mt('Questa decisione è assegnata a un’altra persona'));
    if (!['approve', 'defer', 'reject'].includes(b.decision)) return badField('decision', mt('Scegli una decisione'));
    if (!isText(b.rationale, 10, 5000)) return badField('rationale', mt('Scrivi il motivo in almeno 10 caratteri'));
    if (b.decision === 'defer') {
      if (!isText(b.missingElement, 10, 300)) return badField('missingElement', mt('Scrivi che cosa manca'));
      if (!isDate(b.deferUntil) || b.deferUntil <= today() || b.deferUntil > addMonths(today(), 3)) return badField('deferUntil', mt('La data va da domani a tre mesi'));
    }
    if (b.decision === 'approve') {
      const miss = unmet({ ...i, status: 'draft' });
      if (miss.length) return fail(409, 'GATE_NOT_SATISFIED', mt('Il caso non è completo: non si può approvare.'), { unmet: miss });
      i.status = 'approved';
      i.frozenAt = nowIso();
      i.packageHash = hash(`${i.id}:${i.objectiveText}:${benefitsOf(i).map((x) => `${x.metric}=${x.baselineValue}`).join('|')}`);
      i.deferCount = 0;
      i.deferNote = null;
      i.nextMeasureOn = benefitsOf(i).map((x) => x.firstMeasureOn).sort()[0] ?? null;
      log(i, mt('{uName} ha approvato l’iniziativa: obiettivo e misure sono fissati dal {today}.', { uName: u.name, today: fmtDay(today()) }));
    } else if (b.decision === 'reject') {
      i.status = 'rejected';
      i.deferCount = 0;
      log(i, mt('{uName} non ha approvato l’iniziativa.', { uName: u.name }));
    } else {
      i.status = 'draft';
      i.deferCount += 1;
      i.deferNote = mt('manca: {missing}, atteso entro il {deferUntil}', { missing: b.missingElement.trim(), deferUntil: fmtDay(b.deferUntil) });
      log(i, mt('{name} ha rinviato la decisione: manca {missing}.', { name: u.name, missing: b.missingElement.trim() }));
    }
    i.version += 1;
    return ok({ status: i.status, packageHash: i.packageHash, whatHappensNext: whatHappensNext(i) });
  }),

  http.post(`${API}/initiatives/:id/benefits/:bid/measurements`, async ({ request, params }) => {
    const c = ctxOne(request, String(params.id));
    if ('error' in c) return c.error;
    const { u, i } = c;
    const ben = iniDb.benefits.get(String(params.bid));
    if (!ben || ben.initiativeId !== i.id) return notFound();
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const bad = extra(b, ['period', 'measuredOn', 'observedValue', 'comparisonValue', 'provenance', 'uncertaintyLow', 'uncertaintyHigh', 'aggregation', 'eligibleCases', 'treatedCases', 'source'], ['attributableEffect', 'pctOfTarget']);
    if (bad) return bad;
    if (b.aggregation === 'person') return fail(400, 'PERSON_LEVEL_NOT_ALLOWED', mt('Si misura per ufficio o processo, mai per persona.'), { field: 'aggregation' });
    if (!RECORDERS.includes(u.role)) return forbidden(mt('Le misure le registrano il CAIO, Compliance o Procurement'));
    const parties = partiesWithReason(i);
    if (parties.has(u.id)) return sod('SoD-INI-3', parties.get(u.id)!, mt('{reason}: la misura la registra un’altra persona.', { reason: parties.get(u.id)!.charAt(0).toUpperCase() + parties.get(u.id)!.slice(1) }));
    if (i.status !== 'approved') return fail(409, 'INITIATIVE_STATE_CHANGED', mt('L’iniziativa non è nella fase di misura.'));
    if (!isText(b.period, 2, 40)) return badField('period', mt('Indica il periodo misurato'));
    if (!isDate(b.measuredOn)) return badField('measuredOn', mt('Indica la data della misura'));
    if (b.measuredOn < ben.firstMeasureOn) return fail(400, 'TOO_EARLY', mt('È presto: la prima misura è il {firstMeasureOn}.', { firstMeasureOn: fmtDay(ben.firstMeasureOn) }), { field: 'measuredOn', firstMeasureOn: ben.firstMeasureOn });
    if (!isNum(b.observedValue)) return badField('observedValue', mt('Indica il valore osservato'));
    if (!isNum(b.comparisonValue)) return badField('comparisonValue', mt('Indica il valore di confronto'));
    if (!['fact', 'estimate'].includes(b.provenance)) return badField('provenance', mt('Indica se è un dato misurato o una stima'));
    if (!['organisation', 'org_unit', 'process'].includes(b.aggregation)) return badField('aggregation', mt('Indica su che cosa è misurato'));
    if (!isText(b.source, 3, 200)) return badField('source', mt('Indica la fonte'));
    if (ben.measuredOnStaff && !STAFF_COLLECTION[i.tenantId]) return fail(409, 'WORKER_DATA_COLLECTION_MISSING', mt('Questa misura riguarda il lavoro delle persone: prima serve la scheda di rilevazione attiva.'));
    const m = { period: b.period.trim(), measuredOn: b.measuredOn, observedValue: b.observedValue, comparisonValue: b.comparisonValue, provenance: b.provenance, recordedBy: u.id, aggregation: b.aggregation, source: b.source.trim() };
    ben.measurements.unshift(m);
    const e = effect(ben, m);
    log(i, mt('{uName} ha registrato la misura di {period}: effetto attribuibile {e} {unit}, il {e2}% dell’obiettivo.', { uName: u.name, period: m.period, e, unit: ben.unit, e2: pctOfTarget(ben, e) ?? 0 }));
    if (benefitsOf(i).every((x) => x.measurements.length || x.notMeasured || x.firstMeasureOn > today())) {
      const d = pickDecider(i, reviewParties(i));
      i.status = 'in_review';
      i.deciderId = d;
    }
    i.version += 1;
    return ok({ measurement: m, attributableEffect: e, pctOfTarget: pctOfTarget(ben, e), status: benefitStatus(i, ben) }, 201);
  }),

  http.post(`${API}/initiatives/:id/review`, async ({ request, params }) => {
    const c = ctxOne(request, String(params.id));
    if ('error' in c) return c.error;
    const { u, i } = c;
    const b = await body(request);
    if (!b) return badField('body', mt('Corpo non valido'));
    const bad = extra(b, ['prospectiveAnswer', 'outcome', 'rationale', 'whatChanges', 'nextMeasureOn', 'stopPlan']);
    if (bad) return bad;
    const parties = reviewParties(i);
    if (parties.has(u.id)) return sod('SoD-INI-4', parties.get(u.id)!, mt('{reason}: l’esito del riesame lo decide un’altra persona.', { reason: parties.get(u.id)!.charAt(0).toUpperCase() + parties.get(u.id)!.slice(1) }));
    if (i.status !== 'in_review') return fail(409, 'REVIEW_NOT_OPEN', mt('Il riesame non è aperto.'));
    if (i.deciderId !== u.id) return forbidden(mt('Il riesame è assegnato a un’altra persona'));
    if (!['yes', 'yes_smaller', 'no'].includes(b.prospectiveAnswer)) return badField('prospectiveAnswer', mt('Rispondi prima: la avvieremmo oggi?'));
    if (!['continue', 'correct', 'downsize', 'stop'].includes(b.outcome)) return badField('outcome', mt('Scegli un esito'));
    if (!isText(b.rationale, 10, 5000)) return badField('rationale', mt('Scrivi il motivo in almeno 10 caratteri'));
    if (['correct', 'downsize'].includes(b.outcome)) {
      if (!isText(b.whatChanges, 10, 500)) return badField('whatChanges', mt('Scrivi che cosa cambia'));
      if (!isDate(b.nextMeasureOn) || b.nextMeasureOn < addMonths(today(), 1)) return badField('nextMeasureOn', mt('La prossima misura va almeno fra un mese'));
    }
    if (b.outcome === 'stop' && !isText(b.stopPlan?.whatStops, 10, 500)) return badField('stopPlan', mt('Scrivi che cosa si ferma'));
    const LABEL: Record<string, string> = { continue: mt('proseguire'), correct: mt('correggere la strada'), downsize: mt('ridimensionare'), stop: mt('fermare') };
    if (b.outcome === 'stop') i.status = 'stopped';
    else {
      i.status = 'approved';
      i.nextMeasureOn = b.outcome === 'continue' ? (isDate(b.nextMeasureOn) ? b.nextMeasureOn : addMonths(today(), 12)) : b.nextMeasureOn;
      for (const x of benefitsOf(i)) x.firstMeasureOn = i.nextMeasureOn!;
    }
    i.version += 1;
    log(i, mt('{uName} ha deciso il riesame: {outcome}.', { uName: u.name, outcome: LABEL[b.outcome] }));
    return ok({ status: i.status, whatHappensNext: whatHappensNext(i) });
  }),
];
