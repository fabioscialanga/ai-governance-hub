/**
 * Dati simulati di «Confronto» (versione interna): contratto conf-0.1.0, docs/contratto-api-confronto.md §15.
 * Numeri e gruppi presi dai dati dimostrativi del server (Alfa, trimestre in corso calcolato dal vivo).
 * Regole riprodotte: solo i cinque criteri (SoD-CON-2, 400 `GROUPING_NOT_ALLOWED`), niente ordinamenti (400
 * `SORT_NOT_ALLOWED`), gruppi piccoli in «Altri» e valori nascosti (SoD-CON-3), abbassare o ritirare = decisione del
 * vertice (in enterprise) che non è chi propone (SoD-CON-1), alzare subito (supera l'abbassamento in attesa).
 */
import { http, HttpResponse } from 'msw';
import { activeModules, db, newId, onReset, U, userById } from './data';
import { requestUser } from './auth';
import { locale } from '../i18n';
import { mt, mtp } from './i18n';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type User = NonNullable<ReturnType<typeof userById>>;

const API = '*/api/v1';
const MODULE = 'benchmark';
export const COMPARISON_FEATURE = 'internal_comparison';
const ALFA = '10000000-0000-4000-8000-000000000001';
const READERS = ['caio', 'compliance', 'auditor', 'board'];
const WRITERS = ['caio', 'compliance'];
const GROUP_BY: Record<string, string> = { category: mt('Categoria AI Act'), risk_level: mt('Livello di rischio'), lifecycle: mt('Fase'), sourcing: mt('Fornitore interno o esterno'), area: mt('Area') };
const HIDDEN_TEXT = mt('Troppo pochi impieghi in questo gruppo per mostrare il valore senza riconoscere le persone.');
const NOTE = mt('I gruppi con meno di 3 impieghi o un solo responsabile confluiscono in «Altri».');
const KIND_LABEL: Record<string, string> = { internal_target: mt('Obiettivo interno (dichiarato)'), external_cited: mt('Valore di una fonte esterna (dichiarato, non verificato dalla piattaforma)') };

const IND = [
  { key: 'inventory', label: mt('Impieghi censiti sugli attesi'), cur: [11, 17, 65], q3: 88, q2: true },
  { key: 'risk_approved', label: mt('Classificazione e rischio approvati'), cur: [10, 17, 59], q3: 69, q2: false },
  { key: 'requirements_covered', label: mt('Requisiti coperti da prova valida'), cur: [165, 245, 67], q3: 76, q2: true },
  { key: 'human_oversight', label: mt('Sorveglianza umana definita e operante'), cur: [1, 3, 33], q3: 70, q2: true },
  { key: 'fully_documented', label: mt('Impieghi pienamente documentati'), cur: [8, 17, 47], q3: null, q2: false },
] as const;
type V = Record<string, number | null>;
const v = (a: number, b: number, c: number, d: number | null, e: number): V => ({ inventory: a, risk_approved: b, requirements_covered: c, human_oversight: d, fully_documented: e });
const GROUPS: Record<string, { key: string; label: string; systems: number; values: V; merged?: string[]; ids: string[] }[]> = {
  risk_level: [
    { key: 'medium', label: mt('Rischio medio'), systems: 5, values: v(60, 60, 92, null, 60), ids: ['003', '006', '009', '011', '014'] },
    { key: 'low', label: mt('Rischio basso'), systems: 7, values: v(86, 86, 91, null, 71), ids: ['001', '002', '004', '005', '008', '010', '012'] },
    { key: 'others', label: mt('Altri'), systems: 5, values: v(40, 20, 31, null, 0), merged: [mt('Rischio alto'), mt('Senza livello')], ids: ['007', '013'] },
  ],
  category: [
    { key: 'minimal', label: mt('Rischio minimo'), systems: 10, values: v(90, 80, 94, null, 80), ids: ['001', '002', '004', '005', '008', '010', '012', '014'] },
    { key: 'others', label: mt('Altri'), systems: 7, values: v(29, 29, 45, 0, 0), merged: [mt('Alto rischio'), mt('Solo obblighi di trasparenza'), mt('Da classificare')], ids: ['011', '013', '003'] },
  ],
  lifecycle: [
    { key: 'active', label: mt('In esercizio'), systems: 12, values: v(92, 83, 97, 0, 67), ids: ['001', '002', '003', '004', '005', '006', '007', '009', '010', '011', '012', '013'] },
    { key: 'others', label: mt('Altri'), systems: 5, values: v(0, 0, 24, null, 0), merged: [mt('In sperimentazione'), mt('In avvio')], ids: ['008', '014'] },
  ],
  sourcing: [
    { key: 'external', label: mt('Di un fornitore esterno'), systems: 11, values: v(82, 73, 94, null, 64), ids: ['001', '002', '011', '012', '013', '014'] },
    { key: 'others', label: mt('Altri'), systems: 6, values: v(33, 33, 33, null, 17), merged: [mt('Sviluppato internamente'), mt('Non indicato')], ids: ['003', '007'] },
  ],
  area: [
    { key: 'others', label: mt('Altri'), systems: 17, values: v(65, 59, 67, 33, 47), merged: [mt('Direzione Operations'), mt('Ufficio legale'), mt('Area non indicata')], ids: ['001', '011', '013', '014'] },
  ],
};

interface Ref {
  id: string; indicatorKey: string; action: 'set' | 'withdraw'; kind: string; value: number | null; previousValue: number | null; lowers: boolean;
  status: 'active' | 'awaiting_decision' | 'superseded' | 'rejected'; sourceText: string | null; rationale: string; proposedBy: string; deciderId: string | null;
  decidedBy: string | null; decisionRationale: string | null; createdAt: string; decidedAt: string | null; dueDate: string | null; taskId: string | null;
}
export const cmpDb = { refs: [] as Ref[] };

const fail = (status: number, code: string, message: string, details: Record<string, unknown> = {}) => HttpResponse.json({ error: { code, message, details } }, { status });
const ok = (x: unknown, status = 200) => HttpResponse.json(x as Json, { status });
const nameOf = (id: string | null) => (id ? userById(id)?.name ?? null : null);
const isText = (x: unknown, min = 10, max = 1000) => typeof x === 'string' && x.trim().length >= min && x.trim().length <= max;
const fmtDay = (d: string) => new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`));
const addDays = (n: number) => { const x = new Date(); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
async function body(request: Request): Promise<Json> {
  try {
    const b = await request.json();
    return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
  } catch {
    return null;
  }
}

function seedModule() {
  for (const tid of Object.keys(db.tenants)) {
    const mods = db.tenants[tid]?.modules;
    if (!mods) continue;
    let m = mods.find((x: Json) => x.key === MODULE);
    if (!m) {
      m = { key: MODULE, label: mt('Confronto'), description: mt('Indicatori di governo confrontati nel tempo e tra gruppi di impieghi, solo dentro l’organizzazione.'), alwaysOn: false, active: tid === ALFA, changedAt: '2026-12-01T09:00:00.000Z', requiresSecondApproval: false, pendingChange: null, governance: false };
      mods.push(m);
    }
    m.features = [...new Set([...(m.features ?? []), COMPARISON_FEATURE])];
  }
}
function seed() {
  seedModule();
  const at = '2026-12-01T09:00:00.000Z';
  const base = { action: 'set' as const, previousValue: null, lowers: false, deciderId: null, decidedBy: null, decisionRationale: null, decidedAt: null, dueDate: null, taskId: null, createdAt: at };
  cmpDb.refs = [
    { ...base, id: 'c1000000-0000-4000-8000-000000000001', indicatorKey: 'requirements_covered', kind: 'internal_target', value: 85, status: 'active', sourceText: mt('Piano di governo 2026, approvato dal vertice'), rationale: mt('Obiettivo fissato nel piano di governo dell’anno.'), proposedBy: U.franco },
    { ...base, id: 'c1000000-0000-4000-8000-000000000002', indicatorKey: 'human_oversight', kind: 'external_cited', value: 70, status: 'active', sourceText: mt('Rapporto di settore 2026, valore indicativo'), rationale: mt('Valore citato come termine di paragone, non verificato.'), proposedBy: U.franco },
    { ...base, id: 'c1000000-0000-4000-8000-000000000003', indicatorKey: 'requirements_covered', kind: 'internal_target', value: 80, previousValue: 85, lowers: true, status: 'awaiting_decision', sourceText: mt('Piano di governo 2026, approvato dal vertice'), rationale: mt('Due impieghi nuovi entrano a fine anno: obiettivo più realistico.'), proposedBy: U.laura, deciderId: U.roberto, dueDate: '2026-12-17', taskId: 'c1000000-0000-4000-8000-0000000000a3' },
  ];
}
seed();
onReset.push(seed);

const activeRef = (k: string) => cmpDb.refs.find((r) => r.indicatorKey === k && r.status === 'active' && r.value !== null) ?? null;
const pendingRef = (k: string) => cmpDb.refs.find((r) => r.indicatorKey === k && r.status === 'awaiting_decision') ?? null;
const pendingSentence = (p: Ref) => (p.action === 'withdraw' ? mt('È stato proposto di ritirarlo: decide {name}. Fino ad allora vale quello attuale.', { name: nameOf(p.deciderId) }) : mt('È stato proposto di abbassarlo a {value}%: decide {name}. Fino ad allora vale quello attuale.', { value: p.value, name: nameOf(p.deciderId) }));

function indicatorView(i: (typeof IND)[number]) {
  const a = activeRef(i.key);
  const p = pendingRef(i.key);
  const [n, d, val] = i.cur;
  const previous = [
    ...(i.q3 !== null ? [{ period: '2026-Q3', value: i.q3, comparable: true, rulesVersion: 'score-1.3.0' }] : []),
    ...(i.q2 ? [{ period: '2026-Q2', value: null, comparable: false, rulesVersion: 'score-1.1.0', reason: mt('regole diverse (score-1.1.0)') }] : []),
  ];
  let sentence = `${val}%${i.q3 !== null ? `, era ${i.q3}% tre mesi fa` : ''}`;
  if (a?.kind === 'internal_target') sentence += mt('; il vostro obiettivo interno è {value}%.', { value: a.value });
  else if (a?.kind === 'external_cited') sentence += mt('; una fonte esterna citata da voi indica {value}% ({sourceText}): valore dichiarato, non verificato dalla piattaforma.', { value: a.value, sourceText: a.sourceText });
  else sentence += '.';
  return {
    key: i.key, label: i.label, unit: '%', rulesVersion: i.key === 'fully_documented' ? 'documented-1.0.0/score-1.3.0' : 'score-1.3.0',
    current: { period: '2026-Q4', numerator: n, denominator: d, value: val }, previous,
    reference: a ? {
      id: a.id, kind: a.kind, kindLabel: KIND_LABEL[a.kind], value: a.value, sourceText: a.sourceText, declared: true, verifiedByPlatform: false,
      pending: p ? { id: p.id, action: p.action, value: p.value, deciderName: nameOf(p.deciderId), dueDate: p.dueDate, taskId: p.taskId, sentence: pendingSentence(p) } : null,
    } : null,
    sentence,
  };
}

function view(u: User, groupBy: string | null) {
  const indicators = IND.map(indicatorView);
  const mine = cmpDb.refs.find((r) => r.status === 'awaiting_decision' && r.deciderId === u.id);
  const below = indicators.filter((i) => i.reference?.kind === 'internal_target' && (i.current.value ?? 0) < (i.reference.value ?? 0)).map((i) => `«${i.label}»`);
  const better = indicators.filter((i) => i.previous[0]?.comparable && (i.current.value ?? 0) > (i.previous[0].value ?? 0)).length;
  const comparable = indicators.filter((i) => i.previous[0]?.comparable).length;
  const canSet = WRITERS.includes(u.role);
  const noRefs = !cmpDb.refs.some((r) => r.status === 'active');
  return {
    status: {
      headline: `${mt('Rispetto a tre mesi fa migliorano {count} indicatori su {total}', { count: better, total: comparable })}${below.length ? mtp('; {list} è sotto il vostro obiettivo interno|; {list} sono sotto il vostro obiettivo interno', below.length, { list: below.join(', ') }) : ''}.`,
      actor: mine ? 'you' : null,
      actorText: mine ? mt('Tocca a te: decidi sul nuovo riferimento') : canSet && noRefs ? mt('Puoi impostare un obiettivo interno per gli indicatori.') : mt('Niente da fare: è una pagina da leggere'),
      nextAction: mine ? { kind: 'decide_reference', label: mt('Decidi'), referenceId: mine.id, taskId: mine.taskId } : canSet && noRefs ? { kind: 'set_reference', label: mt('Imposta un obiettivo interno') } : null,
    },
    boundary: mt('Confronto interno: nessun dato esce dall’organizzazione e nessun dato di altre organizzazioni è usato. Il confronto con organizzazioni simili è in arrivo.'),
    notice: mt('Il confronto è un riferimento, non un obiettivo da battere: un numero che migliora senza che il presidio migliori non serve.'),
    whyItMatters: mt('Guardarsi nel tempo e tra gruppi di impieghi mostra dove il governo regge e dove no, senza confrontarsi con chi lavora in condizioni diverse.'),
    rulesVersion: 'score-1.3.0',
    period: '2026-Q4',
    indicators,
    groups: groupBy ? {
      groupBy, label: GROUP_BY[groupBy],
      items: GROUPS[groupBy].map(({ ids: _ids, ...g }) => {
        const hidden = Object.keys(g.values).filter((k) => g.values[k] === null);
        return { ...g, ...(hidden.length ? { hiddenValues: hidden, hiddenText: HIDDEN_TEXT } : {}) };
      }),
      note: NOTE,
      options: Object.entries(GROUP_BY).map(([key, label]) => ({ key, label })),
    } : null,
    groupOptions: Object.entries(GROUP_BY).map(([key, label]) => ({ key, label })),
    permissions: { canSetReference: canSet, canDecide: !!mine },
    ...(u.role === 'auditor' ? {
      referenceHistory: cmpDb.refs.map((r) => ({
        id: r.id, indicatorKey: r.indicatorKey, label: IND.find((i) => i.key === r.indicatorKey)!.label, action: r.action, kind: r.kind, kindLabel: KIND_LABEL[r.kind], value: r.value, previousValue: r.previousValue,
        lowers: r.lowers, status: r.status, statusLabel: { active: mt('In vigore'), awaiting_decision: mt('In attesa di decisione'), superseded: mt('Sostituito'), rejected: mt('Non approvato') }[r.status], sourceText: r.sourceText,
        rationale: r.rationale, proposedByName: nameOf(r.proposedBy), decidedByName: nameOf(r.decidedBy), decisionRationale: r.decisionRationale, createdAt: r.createdAt, decidedAt: r.decidedAt,
      })),
    } : {}),
  };
}

function ctx(request: Request): { error: Response } | { u: User } {
  const u = requestUser(request);
  if (!u) return { error: fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta')) };
  if (!activeModules(u.tenantId).includes(MODULE)) return { error: fail(409, 'MODULE_INACTIVE', mt('Il presidio «Confronto» non è attivo'), { module: MODULE }) };
  if (!READERS.includes(u.role)) return { error: fail(403, 'FORBIDDEN', mt('Il confronto lo leggono CAIO, Compliance, auditor e vertice')) };
  return { u };
}

/** Alzare o proporre: il primo valore o uno più severo vale subito; uno più facile (o il ritiro) lo decide il vertice. */
function propose(u: User, k: string, action: 'set' | 'withdraw', kind: string, value: number | null, sourceText: string | null, rationale: string) {
  const a = activeRef(k);
  const lowers = action === 'withdraw' || (a !== null && value !== null && value < (a.value ?? 0));
  const now = new Date().toISOString();
  const r: Ref = {
    id: newId(), indicatorKey: k, action, kind, value, previousValue: a?.value ?? null, lowers, status: 'active', sourceText, rationale, proposedBy: u.id, deciderId: null,
    decidedBy: null, decisionRationale: null, createdAt: now, decidedAt: null, dueDate: null, taskId: null,
  };
  if (!lowers) {
    for (const x of cmpDb.refs) if (x.indicatorKey === k && (x.status === 'active' || x.status === 'awaiting_decision')) x.status = 'superseded';
    cmpDb.refs.push(r);
    return ok({ id: r.id, status: 'active', whatHappensNext: mt('Il riferimento è in vigore: {value}%.', { value }) }, 201);
  }
  if (pendingRef(k)) return fail(409, 'REFERENCE_PENDING', mt('C’è già un abbassamento in attesa di decisione per questo indicatore'));
  const decider = u.tenantId === ALFA ? U.roberto : null;
  if (!decider || decider === u.id) return fail(409, 'NO_DECIDER', mt('Non c’è nessuno che possa decidere l’abbassamento'), { need: mt('una persona del vertice') });
  Object.assign(r, { status: 'awaiting_decision', deciderId: decider, dueDate: addDays(5), taskId: newId() });
  cmpDb.refs.push(r);
  return ok({
    id: r.id, status: 'awaiting_decision', taskId: r.taskId, deciderName: nameOf(decider), dueDate: r.dueDate, meanwhile: mt('Fino ad allora vale il riferimento attuale ({value}%).', { value: a?.value }),
    whatHappensNext: mt('{decider} (vertice) decide entro il {dueDate}. Fino ad allora vale il riferimento attuale ({value}%).', { decider: nameOf(decider), dueDate: fmtDay(r.dueDate!), value: a?.value }),
  }, 202);
}

export const comparisonHandlers = [
  http.get(`${API}/comparison`, ({ request }) => {
    const c = ctx(request);
    if ('error' in c) return c.error;
    const url = new URL(request.url);
    for (const k of url.searchParams.keys()) {
      if (['sort', 'order', 'orderBy'].includes(k)) return fail(400, 'SORT_NOT_ALLOWED', mt('L’ordine lo decide la piattaforma'));
      if (!['groupBy', 'periods'].includes(k)) return fail(400, 'VALIDATION_ERROR', mt('Parametro non previsto: {k}', { k }), { field: k });
    }
    const g = url.searchParams.get('groupBy');
    if (g !== null && !GROUP_BY[g]) return fail(400, 'GROUPING_NOT_ALLOWED', mt('Si confronta solo per categoria, livello di rischio, fase, fornitore o area: mai per persona'), { allowed: Object.keys(GROUP_BY) });
    return ok(view(c.u, g));
  }),

  http.get(`${API}/comparison/groups/:dimension/:key`, ({ request, params }) => {
    const c = ctx(request);
    if ('error' in c) return c.error;
    const dim = String(params.dimension);
    if (!GROUP_BY[dim]) return fail(400, 'GROUPING_NOT_ALLOWED', mt('Criterio non ammesso'));
    const g = GROUPS[dim].find((x) => x.key === params.key);
    if (!g) return fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
    const items = g.ids
      .map((n) => db.systems.get(`30000000-0000-4000-8000-000000000${n}`))
      .filter(Boolean)
      .map((s: Json) => ({ systemId: s.listItem.id, systemName: s.listItem.name, systemShortName: s.listItem.shortName ?? s.listItem.name, code: s.listItem.code ?? '', lifecycle: s.listItem.lifecycle ?? 'active', lifecycleLabel: s.listItem.lifecycle === 'pilot' ? mt('In sperimentazione') : mt('In esercizio') }));
    const hidden = Object.keys(g.values).filter((k) => g.values[k] === null);
    return ok({
      groupBy: dim, groupLabel: GROUP_BY[dim], key: g.key, label: g.label, systems: g.systems, values: g.values, ...(g.merged ? { merged: g.merged } : {}),
      ...(hidden.length ? { hiddenValues: hidden, hiddenText: HIDDEN_TEXT } : {}), items,
      note: mt('Qui ci sono gli impieghi del gruppo, senza responsabili. Lo stato di ciascun impiego si legge nella sua scheda.'),
    });
  }),

  http.post(`${API}/comparison/references`, async ({ request }) => {
    const c = ctx(request);
    if ('error' in c) return c.error;
    if (!WRITERS.includes(c.u.role)) return fail(403, 'FORBIDDEN', mt('I riferimenti li impostano CAIO e Compliance'));
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const extra = Object.keys(b).find((k) => !['indicatorKey', 'kind', 'value', 'sourceText', 'rationale'].includes(k));
    if (extra) return fail(400, 'VALIDATION_ERROR', mt('Campo non previsto: {extra}', { extra }), { field: extra });
    if (!IND.some((i) => i.key === b.indicatorKey)) return fail(400, 'VALIDATION_ERROR', mt('Indicatore fuori elenco'), { field: 'indicatorKey' });
    if (!KIND_LABEL[b.kind]) return fail(400, 'VALIDATION_ERROR', mt('Tipo di riferimento non valido'), { field: 'kind' });
    if (typeof b.value !== 'number' || b.value < 0 || b.value > 100) return fail(400, 'VALIDATION_ERROR', mt('Il valore va da 0 a 100'), { field: 'value' });
    if (b.kind === 'external_cited' && !isText(b.sourceText, 10, 300)) return fail(400, 'VALIDATION_ERROR', mt('Per un valore esterno serve la fonte (10–300 caratteri)'), { field: 'sourceText' });
    if (!isText(b.rationale)) return fail(400, 'VALIDATION_ERROR', mt('Il motivo va da 10 a 1.000 caratteri'), { field: 'rationale' });
    return propose(c.u, b.indicatorKey, 'set', b.kind, b.value, typeof b.sourceText === 'string' ? b.sourceText.trim() : null, b.rationale.trim());
  }),

  http.post(`${API}/comparison/references/:id/withdraw`, async ({ request, params }) => {
    const c = ctx(request);
    if ('error' in c) return c.error;
    if (!WRITERS.includes(c.u.role)) return fail(403, 'FORBIDDEN', mt('I riferimenti li ritirano CAIO e Compliance'));
    const r = cmpDb.refs.find((x) => x.id === params.id && x.status === 'active');
    if (!r) return fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
    const b = await body(request);
    if (!b || !isText(b.rationale)) return fail(400, 'VALIDATION_ERROR', mt('Il motivo va da 10 a 1.000 caratteri'), { field: 'rationale' });
    return propose(c.u, r.indicatorKey, 'withdraw', r.kind, null, r.sourceText, b.rationale.trim());
  }),

  http.post(`${API}/comparison/references/:id/decision`, async ({ request, params }) => {
    const c = ctx(request);
    if ('error' in c) return c.error;
    const r = cmpDb.refs.find((x) => x.id === params.id);
    if (!r) return fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
    if (r.status !== 'awaiting_decision') return fail(409, 'DECISION_CLOSED', mt('La decisione è già stata presa'));
    if (r.proposedBy === c.u.id) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi propone di abbassare un riferimento non lo approva'), { rule: 'SoD-CON-1', partyReason: 'proposer' });
    if (r.deciderId !== c.u.id) return fail(403, 'FORBIDDEN', mt('La decisione è assegnata a un’altra persona'));
    const b = await body(request);
    if (!b || !['approve', 'reject'].includes(b.decision)) return fail(400, 'VALIDATION_ERROR', mt('Scegli se approvare o mantenere quello attuale'), { field: 'decision' });
    if (!isText(b.rationale)) return fail(400, 'VALIDATION_ERROR', mt('Il motivo va da 10 a 1.000 caratteri'), { field: 'rationale' });
    Object.assign(r, { decidedBy: c.u.id, decisionRationale: b.rationale.trim(), decidedAt: new Date().toISOString() });
    if (b.decision === 'approve') {
      for (const x of cmpDb.refs) if (x !== r && x.indicatorKey === r.indicatorKey && x.status === 'active') x.status = 'superseded';
      r.status = 'active';
    } else r.status = 'rejected';
    return ok({ id: r.id, status: r.status, decision: b.decision });
  }),
];
