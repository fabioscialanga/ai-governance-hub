/**
 * Dati simulati di «Cultura e adesione» (esperienze d'uso e risultati aggregati del questionario): contratto cul-0.1.2,
 * docs/contratto-api-cultura.md §15–§16. I testi delle esperienze e i numeri vengono dai dati dimostrativi del server
 * (fixtures/culture-seed.json). L'autore è tenuto solo qui, per «Le mie esperienze» e per escluderlo dal controllo:
 * nessuna risposta lo contiene (salvo «Mostra il mio nome»).
 * Regole riprodotte: SoD-CUL-1 (chi scrive non controlla), SoD-CUL-2 (chi carica non pubblica), SoD-CUL-3 (il controllo
 * non tocca il testo), dati personali rifiutati all'invio, niente ordinamenti, forma ridotta per il vertice.
 */
import { http, HttpResponse } from 'msw';
import { activeModules, db, newId, onReset, U, userById } from './data';
import { requestUser } from './auth';
import seedJsonRaw from './fixtures/culture-seed.json';
import { mt, translateFixture } from './i18n';

const seedJson = translateFixture(seedJsonRaw);

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type User = NonNullable<ReturnType<typeof userById>>;

const API = '*/api/v1';
const MODULE = 'culture';
export const CULTURE_FEATURES = ['experiences', 'survey_import'];
const ALFA = '10000000-0000-4000-8000-000000000001';
const OUTCOME_LABEL: Record<string, string> = { success: mt('È andata bene'), failure: mt('È andata male'), workaround: mt('Ho trovato un modo') };
const STATUS_LABEL: Record<string, string> = { submitted: mt('Inviata'), in_check: mt('In controllo'), returned: mt('Restituita'), published: mt('Pubblicata'), withdrawn: mt('Ritirata') };
const READERS = ['caio', 'hr', 'compliance', 'auditor', 'board'];
const CHECKERS = ['hr', 'compliance', 'caio'];
const TEXTS = {
  formWarning: mt('Non scrivere nomi di clienti o colleghi né dati riservati: prima della pubblicazione una persona controlla e, se serve, ti chiede di toglierli.'),
  showNameNote: mt('Se non la selezioni, nessuno vede chi l’ha scritta: nemmeno chi la controlla.'),
  why: mt('Chi usa gli strumenti ogni giorno sa cose che nessun corso insegna. Raccontare anche ciò che non ha funzionato evita che altri ripetano lo stesso errore.'),
  resultsNote: mt('Le risposte sono anonime e arrivano già sommate per area. Le aree con meno di 5 persone non compaiono da sole.'),
};
const PAGE = 20;

interface Exp {
  id: string; tenantId: string; code: string | null; title: string; activity: string; whatWasDone: string; outcome: string; advice: string; systemId: string | null; systemName: string | null; toolName: string | null;
  author: string | null; authorVisible: boolean; writtenOnBehalf: boolean; status: string; returnNote: string | null; submittedOn: string | null; publishedOn: string | null;
  checker: string | null; dueOn: string | null; version: number;
}
export const culDb = { exps: [] as Exp[], survey: null as null | { id: string; status: 'imported' | 'published'; uploadedBy: string } };

const fail = (status: number, code: string, message: string, details: Record<string, unknown> = {}) => HttpResponse.json({ error: { code, message, details } }, { status });
const ok = (x: unknown, status = 200) => HttpResponse.json(x as Json, { status });
const today = () => new Date().toISOString().slice(0, 10);
const isText = (x: unknown, min: number, max: number) => typeof x === 'string' && x.trim().length >= min && x.trim().length <= max;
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
      m = { key: MODULE, label: mt('Cultura e adesione'), description: mt('Esperienze d’uso raccontate e risultati aggregati del questionario, mai per persona.'), alwaysOn: false, active: tid === ALFA, changedAt: '2026-06-12T09:00:00.000Z', requiresSecondApproval: false, pendingChange: null, governance: false };
      mods.push(m);
    }
    m.features = [...new Set([...(m.features ?? []), ...(tid === ALFA ? CULTURE_FEATURES : ['experiences'])])];
  }
}
function seed() {
  seedModule();
  const s = seedJson as Json;
  culDb.exps = [
    ...s.published.map((e: Json): Exp => ({ ...e, tenantId: ALFA, authorVisible: !!e.authorName, writtenOnBehalf: e.countsInIndicator === false, status: 'published', returnNote: null, submittedOn: e.publishedOn, checker: null, dueOn: null, version: 1 })),
    ...s.pending.map((e: Json): Exp => ({ ...e, tenantId: ALFA, publishedOn: null, version: 1 })),
  ];
  culDb.survey = { id: s.overview.surveyId, status: 'imported', uploadedBy: U.davide };
}
seed();
onReset.push(seed);

const on = (u: User) => activeModules(u.tenantId).includes(MODULE);
const tool = (e: Exp) => ({ systemId: e.systemId, systemName: e.systemName, toolName: e.toolName, ...(e.systemName ? { systemShortName: e.systemName } : {}) });
const view = (e: Exp) => ({
  id: e.id, code: e.code, title: e.title, activity: e.activity, whatWasDone: e.whatWasDone, outcome: e.outcome, outcomeLabel: OUTCOME_LABEL[e.outcome], advice: e.advice, ...tool(e),
  publishedOn: e.publishedOn, authorName: e.authorVisible && e.author ? userById(e.author)?.name ?? null : null, countsInIndicator: !e.writtenOnBehalf,
});
const inSemester = (d: string | null) => !!d && d >= '2026-07-01';
function checksFor(u: User) {
  return culDb.exps.filter((e) => e.tenantId === u.tenantId && e.status === 'in_check' && e.checker === u.id);
}
/** Dati personali evidenti (e-mail, telefono, codice fiscale, IBAN, nome di una persona dell'organizzazione). */
function personalField(b: Json): string | null {
  const names = Object.values(U).map((id) => userById(id)?.name).filter(Boolean) as string[];
  for (const f of ['title', 'activity', 'whatWasDone', 'advice', 'toolName']) {
    const t = typeof b[f] === 'string' ? b[f] : '';
    if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(t) || /\+?\d[\d\s]{7,}\d/.test(t) || /\b[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]\b/i.test(t) || /\bIT\d{2}[A-Z]\d{10}/i.test(t)) return f;
    if (names.some((n) => t.toLowerCase().includes(n.toLowerCase()) || t.toLowerCase().includes(n.split(' ').reverse().join(' ').toLowerCase()))) return f;
  }
  return null;
}
function validate(b: Json): Response | null {
  if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
  const allowed = ['title', 'activity', 'whatWasDone', 'outcome', 'advice', 'systemId', 'toolName', 'authorVisible', 'writtenOnBehalf', 'noConfidentialDeclared', 'version'];
  const extra = Object.keys(b).find((k) => !allowed.includes(k));
  if (extra) return fail(400, 'VALIDATION_ERROR', mt('Campo non previsto: {extra}', { extra }), { field: extra });
  if (!isText(b.title, 5, 100)) return fail(400, 'VALIDATION_ERROR', mt('Il titolo va da 5 a 100 caratteri'), { field: 'title' });
  if (!isText(b.activity, 10, 600)) return fail(400, 'VALIDATION_ERROR', mt('«Che cosa dovevi fare» va da 10 a 600 caratteri'), { field: 'activity' });
  if (!isText(b.whatWasDone, 10, 1500)) return fail(400, 'VALIDATION_ERROR', mt('«Che cosa hai fatto» va da 10 a 1.500 caratteri'), { field: 'whatWasDone' });
  if (!OUTCOME_LABEL[b.outcome]) return fail(400, 'VALIDATION_ERROR', mt('Scegli com’è andata'), { field: 'outcome' });
  if (!isText(b.advice, 10, 600)) return fail(400, 'VALIDATION_ERROR', mt('Il consiglio va da 10 a 600 caratteri'), { field: 'advice' });
  if (!b.systemId && !isText(b.toolName, 2, 80)) return fail(400, 'VALIDATION_ERROR', mt('Indica lo strumento'), { field: 'systemId' });
  if (b.noConfidentialDeclared !== true) return fail(400, 'VALIDATION_ERROR', mt('Conferma che non ci sono dati personali o riservati'), { field: 'noConfidentialDeclared' });
  const pf = personalField(b);
  if (pf) return fail(400, 'PERSONAL_IDENTIFIER_NOT_ALLOWED', mt('Nel testo c’è un dato personale (un nome, un’e-mail, un telefono, un codice): toglilo e rinvia'), { field: pf });
  return null;
}

function overview(u: User) {
  const o = (seedJson as Json).overview;
  const sv = culDb.survey;
  const published = culDb.exps.filter((e) => e.tenantId === u.tenantId && e.status === 'published' && inSemester(e.publishedOn));
  const canPublish = !!sv && sv.status === 'imported' && ['caio', 'compliance'].includes(u.role) && sv.uploadedBy !== u.id;
  const headline = !sv ? mt('Nessun risultato caricato per questo semestre.')
    : sv.status === 'published' ? mt('I risultati del {periodLabel} sono pubblicati: {respondents} risposte su {invited} ({pct}%).', { periodLabel: o.periodLabel, respondents: o.responseRate.respondents, invited: o.responseRate.invited, pct: o.responseRate.pct })
      : o.status.headline;
  const base = {
    status: { headline, actor: canPublish ? u.role : sv?.status === 'imported' ? 'caio' : null, nextAction: canPublish ? { label: mt('Pubblica i risultati'), href: '/cultura#pubblica' } : null },
    period: o.period, periodLabel: o.periodLabel, surveyId: sv?.id ?? null, surveyStatus: sv?.status ?? null, questionSetVersion: o.questionSetVersion, surveyImportEnabled: true,
    canPublish, canUpload: u.role === 'hr' && !sv,
    perceptions: o.perceptions, responseRate: o.responseRate, byArea: o.byArea,
    experiences: { publishedInPeriod: published.length, failures: published.filter((e) => e.outcome === 'failure').length, countingInPeriod: published.filter((e) => !e.writtenOnBehalf).length, awaitingCheck: culDb.exps.filter((e) => e.tenantId === u.tenantId && e.status === 'in_check').length },
    signals: [], k: 5, visibility: 'aggregate', texts: { why: o.texts.why, resultsNote: o.texts.resultsNote },
  };
  if (u.role === 'board') return base;
  return { ...base, byQuestion: o.byQuestion, canDiscard: !!sv && sv.status === 'imported' && (sv.uploadedBy === u.id || u.role === 'caio' || u.role === 'hr'), canReplace: u.role === 'hr' && sv?.status === 'published' };
}

export const cultureHandlers = [
  http.get(`${API}/experiences`, ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    if (!on(u)) return fail(409, 'MODULE_INACTIVE', mt('Il presidio «Cultura e adesione» non è attivo'), { module: MODULE });
    const url = new URL(request.url);
    for (const k of url.searchParams.keys()) if (!['systemId', 'outcome', 'cursor'].includes(k)) return fail(400, 'VALIDATION_ERROR', mt('Parametro non previsto: {k}', { k }), { field: k });
    const outcome = url.searchParams.get('outcome');
    const systemId = url.searchParams.get('systemId');
    const cursor = Number(url.searchParams.get('cursor') ?? '0') || 0;
    const all = culDb.exps
      .filter((e) => e.tenantId === u.tenantId && e.status === 'published' && (!outcome || e.outcome === outcome) && (!systemId || e.systemId === systemId))
      .sort((a, b) => (b.publishedOn ?? '').localeCompare(a.publishedOn ?? ''));
    const sem = culDb.exps.filter((e) => e.tenantId === u.tenantId && e.status === 'published' && inSemester(e.publishedOn));
    const failures = sem.filter((e) => e.outcome === 'failure').length;
    const mine = CHECKERS.includes(u.role) ? checksFor(u).length : 0;
    const sv = culDb.survey;
    const rs = (seedJson as Json).resultsSummary;
    return ok({
      items: all.slice(cursor, cursor + PAGE).map(view),
      nextCursor: cursor + PAGE < all.length ? String(cursor + PAGE) : null,
      resultsSummary: sv?.status === 'published' ? { ...rs, period: '2026-S2', periodLabel: mt('secondo semestre 2026'), perceptions: 60, responseRate: { respondents: 238, invited: 412, pct: 58 } } : rs,
      summary: {
        headline: mt('{semCount} esperienze pubblicate in questo semestre, {failures} andate male: servono anche quelle.', { semCount: sem.length, failures }), publishedInPeriod: sem.length, failuresInPeriod: failures, checksForMe: mine,
        nextAction: mine ? { label: mt('Controlla le esperienze ({count})', { count: mine }), href: '/esperienze#controlli' } : { label: mt('Racconta un’esperienza'), href: '/esperienze#racconta' },
      },
      texts: TEXTS,
    });
  }),

  http.get(`${API}/me/experiences`, ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    if (!on(u)) return fail(409, 'MODULE_INACTIVE', mt('Il presidio «Cultura e adesione» non è attivo'), { module: MODULE });
    const items = culDb.exps.filter((e) => e.author === u.id && e.status !== 'withdrawn').map((e) => ({
      ...view(e), authorVisible: e.authorVisible, writtenOnBehalf: e.writtenOnBehalf, status: e.status === 'submitted' ? 'in_check' : e.status, statusLabel: STATUS_LABEL[e.status === 'submitted' ? 'in_check' : e.status],
      returnNote: e.returnNote, submittedOn: e.submittedOn, canEdit: e.status === 'returned', canWithdraw: e.status !== 'withdrawn', version: e.version,
      whatHappensNext: e.status === 'returned' ? mt('Ti abbiamo restituito il racconto: {returnNote}. Correggilo e rinvialo, oppure ritiralo.', { returnNote: e.returnNote })
        : e.status === 'published' ? mt('È pubblicata. Puoi ritirarla quando vuoi.')
          : mt('Entro 5 giorni lavorativi una persona controlla che non ci siano dati personali o riservati. Poi la pubblichiamo senza il tuo nome.'),
    }));
    return ok({ items, retentionNote: mt('Puoi ritirare la tua esperienza quando vuoi. Dopo 24 mesi dalla pubblicazione resta pubblicata ma non è più collegata a te, e non si può più ritirare.') });
  }),

  http.post(`${API}/experiences`, async ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    if (!on(u)) return fail(409, 'MODULE_INACTIVE', mt('Il presidio «Cultura e adesione» non è attivo'), { module: MODULE });
    const b = await body(request);
    const bad = validate(b);
    if (bad) return bad;
    if (b.version !== undefined) return fail(400, 'VALIDATION_ERROR', mt('Campo non previsto: version'), { field: 'version' });
    const sysName = b.systemId ? db.systems.get(b.systemId)?.listItem.name ?? null : null;
    if (b.systemId && !sysName) return fail(400, 'VALIDATION_ERROR', mt('Strumento non trovato'), { field: 'systemId' });
    const checker = [U.laura, U.davide, U.franco].find((id) => id !== u.id) ?? null;
    const e: Exp = {
      id: newId(), tenantId: u.tenantId, code: null, title: b.title.trim(), activity: b.activity, whatWasDone: b.whatWasDone, outcome: b.outcome, advice: b.advice, systemId: b.systemId ?? null, systemName: sysName,
      toolName: b.systemId ? null : b.toolName.trim(), author: u.id, authorVisible: b.authorVisible === true, writtenOnBehalf: b.writtenOnBehalf === true, status: 'submitted', returnNote: null,
      submittedOn: today(), publishedOn: null, checker, dueOn: null, version: 1,
    };
    culDb.exps.push(e);
    return ok({ id: e.id, code: null, status: 'submitted', whatHappensNext: e.authorVisible ? mt('Entro 5 giorni lavorativi una persona controlla che non ci siano dati personali o riservati. Poi la pubblichiamo con il tuo nome, come hai scelto.') : mt('Entro 5 giorni lavorativi una persona controlla che non ci siano dati personali o riservati. Poi la pubblichiamo senza il tuo nome.') }, 201);
  }),

  http.put(`${API}/experiences/:id`, async ({ request, params }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const e = culDb.exps.find((x) => x.id === params.id && x.author === u.id);
    if (!e) return fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
    if (e.status !== 'returned') return fail(409, 'EXPERIENCE_STATE_CHANGED', mt('Si corregge solo un racconto restituito'));
    const b = await body(request);
    const bad = validate(b);
    if (bad) return bad;
    if (b.version !== e.version) return fail(409, 'EXPERIENCE_STATE_CHANGED', mt('Il racconto è cambiato nel frattempo'));
    Object.assign(e, { title: b.title.trim(), activity: b.activity, whatWasDone: b.whatWasDone, outcome: b.outcome, advice: b.advice, authorVisible: b.authorVisible === true, writtenOnBehalf: b.writtenOnBehalf === true, status: 'in_check', returnNote: null, version: e.version + 1 });
    if (b.systemId) Object.assign(e, { systemId: b.systemId, systemName: db.systems.get(b.systemId)?.listItem.name ?? e.systemName, toolName: null });
    else Object.assign(e, { systemId: null, systemName: null, toolName: b.toolName.trim() });
    return ok({ id: e.id, status: 'in_check', whatHappensNext: mt('Una persona controlla di nuovo il racconto. Poi lo pubblichiamo.') });
  }),

  http.post(`${API}/experiences/:id/withdraw`, ({ request, params }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const e = culDb.exps.find((x) => x.id === params.id && x.author === u.id && x.status !== 'withdrawn');
    if (!e) return fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
    e.status = 'withdrawn';
    return ok({ id: e.id, status: 'withdrawn' });
  }),

  http.get(`${API}/culture/experience-checks`, ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    if (!CHECKERS.includes(u.role)) return fail(403, 'FORBIDDEN', mt('I controlli li fanno HR, Compliance e CAIO'));
    return ok({
      items: checksFor(u).map((e) => ({ ...view(e), authorName: undefined, submittedOn: e.submittedOn, writtenOnBehalf: e.writtenOnBehalf, authorShown: false, taskId: `t-${e.id}`, dueOn: e.dueOn })),
      guidance: mt('Verifica solo che non ci siano dati personali o riservati. Non si respinge per merito e il testo non si modifica.'),
    });
  }),

  http.post(`${API}/experiences/:id/check`, async ({ request, params }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const e = culDb.exps.find((x) => x.id === params.id && x.tenantId === u.tenantId);
    if (!e) return fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
    if (e.author === u.id) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Non puoi controllare questa esperienza.'), { rule: 'SoD-CUL-1' });
    if (e.checker !== u.id) return fail(403, 'FORBIDDEN', mt('Non puoi controllare questa esperienza.'));
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const textFields = ['title', 'activity', 'whatWasDone', 'outcome', 'advice', 'text', 'body', 'story', 'toolName', 'systemId', 'content'].filter((k) => k in b);
    if (textFields.length) return fail(400, 'EXPERIENCE_TEXT_NOT_EDITABLE', mt('Il testo resta di chi l’ha scritto: pubblicalo com’è o restituiscilo con una nota'), { rule: 'SoD-CUL-3', fields: textFields });
    if (e.status !== 'in_check') return fail(409, 'EXPERIENCE_STATE_CHANGED', mt('L’esperienza è cambiata nel frattempo'));
    if (b.decision === 'return') {
      if (!isText(b.note, 10, 500)) return fail(400, 'VALIDATION_ERROR', mt('Scrivi all’autore che cosa togliere (10–500 caratteri)'), { field: 'note' });
      Object.assign(e, { status: 'returned', returnNote: b.note.trim(), checker: null });
      return ok({ status: 'returned', whatHappensNext: mt('Il racconto torna all’autore con la tua nota: lo corregge e lo rinvia, oppure lo ritira.') });
    }
    if (b.decision !== 'publish') return fail(400, 'VALIDATION_ERROR', mt('Scegli se pubblicare o restituire'), { field: 'decision' });
    const n = culDb.exps.filter((x) => x.code).length + 1;
    Object.assign(e, { status: 'published', publishedOn: today(), checker: null, code: e.code ?? `ESP-${String(n).padStart(3, '0')}` });
    return ok({ status: 'published', whatHappensNext: mt('È pubblicata, senza il nome di chi l’ha scritta.') });
  }),

  http.get(`${API}/culture/overview`, ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    if (!on(u)) return fail(409, 'MODULE_INACTIVE', mt('Il presidio «Cultura e adesione» non è attivo'), { module: MODULE });
    if (!READERS.includes(u.role)) return fail(403, 'FORBIDDEN', mt('I risultati per area li vedono HR, CAIO, Compliance, auditor e vertice'));
    const url = new URL(request.url);
    for (const k of url.searchParams.keys()) if (k !== 'period') return fail(400, 'VALIDATION_ERROR', mt('Parametro non previsto: {k}', { k }), { field: k });
    return ok(overview(u));
  }),

  http.get(`${API}/culture/question-library`, ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    return ok((seedJson as Json).qlib);
  }),

  http.get(`${API}/culture/settings`, ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const alfa = u.tenantId === ALFA;
    return ok({
      features: { experiences: true, surveyImport: alfa }, mode: alfa ? 'enterprise' : 'light',
      surveyImport: {
        enabled: alfa, pending: null, lastDecision: alfa ? { decision: 'approved', decidedOn: '2026-06-12', decidedByName: 'Laura Conti' } : null, disabledOn: null,
        canRequest: false, canConfirm: false, canDisable: alfa && ['caio', 'hr', 'compliance'].includes(u.role),
        statusText: alfa ? mt('Il caricamento dei risultati aggregati del questionario è acceso.') : mt('In questa organizzazione si raccolgono solo le esperienze: le aree sono troppo piccole per restare anonime.'),
      },
    });
  }),

  http.post(`${API}/culture/surveys/:id/publish`, ({ request, params }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const sv = culDb.survey;
    if (!sv || sv.id !== params.id || u.tenantId !== ALFA) return fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
    if (sv.uploadedBy === u.id) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha caricato i risultati non li pubblica'), { rule: 'SoD-CUL-2' });
    if (!['caio', 'compliance'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('I risultati li pubblicano CAIO e Compliance'));
    if (sv.status !== 'imported') return fail(409, 'SURVEY_STATE_CHANGED', mt('I risultati sono già pubblicati'));
    sv.status = 'published';
    return ok({ status: 'published', whatHappensNext: mt('I risultati sono visibili a tutti nella pagina «Esperienze d’uso».') });
  }),

  http.post(`${API}/culture/surveys/:id/discard`, async ({ request, params }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    const sv = culDb.survey;
    if (!sv || sv.id !== params.id || u.tenantId !== ALFA) return fail(404, 'NOT_FOUND', mt('Risorsa non trovata'));
    if (sv.uploadedBy !== u.id && !['caio', 'hr'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Scarta chi ha caricato o il CAIO'));
    if (sv.status !== 'imported') return fail(409, 'SURVEY_STATE_CHANGED', mt('I risultati pubblicati non si scartano: si sostituiscono'));
    const b = await body(request);
    if (!b || !isText(b.rationale, 10, 5000)) return fail(400, 'VALIDATION_ERROR', mt('Scrivi il motivo (almeno 10 caratteri)'), { field: 'rationale' });
    culDb.survey = null;
    return ok({ status: 'discarded' });
  }),

  http.post(`${API}/culture/surveys/import`, ({ request }) => {
    const u = requestUser(request);
    if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
    if (u.role !== 'hr') return fail(403, 'FORBIDDEN', mt('I risultati li carica HR'));
    if (culDb.survey) return fail(409, 'SURVEY_EXISTS', mt('Il semestre ha già dei risultati: per correggerli si sostituiscono'));
    // Nel mock non si legge il file: si accetta un caricamento di esempio (aree e numeri dei dati dimostrativi).
    culDb.survey = { id: newId(), status: 'imported', uploadedBy: u.id };
    return ok({
      surveyId: culDb.survey.id, status: 'imported', period: '2026-S2', areas: (seedJson as Json).overview.byArea.map((a: Json) => ({ name: a.area, invited: a.invited, respondents: a.respondents })),
      totals: { invited: 412, respondents: 238 }, preview: { text: mt('Riconosciute 5 aree, 238 risposte.'), perceptions: 60, ignoredColumns: [] },
      whatHappensNext: mt('Franco Serra (CAIO) può pubblicare i risultati. Fino ad allora li vedono solo HR, CAIO, Compliance, auditor e vertice.'),
    }, 201);
  }),
];
