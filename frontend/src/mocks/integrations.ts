/**
 * Dati simulati di «Collegamenti con altri sistemi» (avvisi in uscita verso la chat): contratto col-0.1.0,
 * docs/contratto-api-collegamenti.md §13 e §15. L'invio è simulato (come in demo sul server): nessuna rete.
 * Regole riprodotte: l'indirizzo non torna mai indietro (solo «…dominio · …4 cifre»), 405 sulla lettura; ogni modifica
 * riporta a «Da provare»; chi chiede o modifica non approva (SoD-COL-1); scollegare sempre, senza seconda persona;
 * letture e scollegamento ammessi a presidio spento, il resto 409 `MODULE_INACTIVE`; forma ridotta per Compliance e vertice.
 */
import { http, HttpResponse } from 'msw';
import { activeModules, db, newId, onReset, U, userById } from './data';
import { isMockAdmin, requestUser } from './auth';
import { locale } from '../i18n';
import { mt, mtp } from './i18n';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type User = NonNullable<ReturnType<typeof userById>>;

const API = '*/api/v1';
const MODULE = 'integrations';
export const INTEGRATIONS_FEATURE = 'outbound_chat';
const ALFA = '10000000-0000-4000-8000-000000000001';
const BASE = 'http://localhost:5173';
const EVENTS: Record<string, string> = {
  decision_waiting: mt('C’è una decisione da prendere'),
  deadline_soon: mt('Una scadenza arriva tra 3 giorni lavorativi'),
  overdue: mt('Una scadenza è passata'),
  incident_new: mt('È stato segnalato un incidente da classificare'),
};
const PREVIEW: Record<string, string> = {
  decision_waiting: mt('AI Governance Hub — C’è una decisione da prendere (Incidenti). Scadenza: 15 dicembre. Apri le tue attività: {BASE}/attivita', { BASE }),
  deadline_soon: mt('AI Governance Hub — Una scadenza arriva tra 3 giorni lavorativi (Incidenti). Apri: {BASE}/attivita', { BASE }),
  overdue: mt('AI Governance Hub — Una scadenza è passata (Incidenti). Apri: {BASE}/incidenti', { BASE }),
  incident_new: mt('AI Governance Hub — È stato segnalato un incidente da classificare. Apri: {BASE}/incidenti', { BASE }),
};
const TEST_TEXT = mt('AI Governance Hub — Messaggio di prova: il collegamento con questo canale funziona.');
const PROVIDERS: Record<string, { label: string; hosts: string[] }> = {
  teams: { label: 'Microsoft Teams', hosts: ['webhook.office.com', 'logic.azure.com'] },
  slack: { label: 'Slack', hosts: ['hooks.slack.com'] },
};
const STATUS_LABEL: Record<string, string> = { draft: mt('Da provare'), awaiting_approval: mt('In attesa di approvazione'), active: mt('Attivo'), paused: mt('In pausa'), rejected: mt('Non approvato'), revoked: mt('Scollegato') };
const ROLE_TEXT: Record<string, string> = { security: 'Security', caio: 'CAIO', compliance: 'Compliance', board: mt('vertice') };
const TEXTS = {
  secretNotice: mt('L’indirizzo è segreto: dopo il salvataggio non si potrà più leggere, solo sostituire.'),
  revokeConfirmation: mt('Scollegando, la piattaforma smette subito di inviare e cancella l’indirizzo del canale. Gli avvisi già inviati restano nel canale.'),
  whyItMatters: mt('Gli avvisi nella chat accorciano i tempi delle decisioni. Escono solo frasi fisse, senza nomi né contenuti, perché il canale è di un fornitore esterno e lo leggono molte persone.'),
};

interface Conn {
  id: string; tenantId: string; code: string; provider: string; label: string; host: string | null; fingerprint: string | null; events: string[]; status: string;
  changedByAll: string[]; requestedBy: string; approvedBy: string | null; lastTestOkAt: string | null; lastSentAt: string | null; failures: number; pausedReason: string | null;
  version: number; deciderId: string | null; dueDate: string | null; taskId: string | null;
}
interface Delivery { id: string; connectionId: string; eventKind: string; text: string; status: string; createdAt: string; sentAt: string | null }
export const colDb = { conns: [] as Conn[], deliveries: [] as Delivery[], tests: [] as { id: string; at: number }[] };

const fail = (status: number, code: string, message: string, details: Record<string, unknown> = {}) => HttpResponse.json({ error: { code, message, details } }, { status });
const ok = (x: unknown, status = 200) => HttpResponse.json(x as Json, { status });
const nameOf = (id: string | null) => (id ? userById(id)?.name ?? null : null);
const isText = (x: unknown, min = 10, max = 5000) => typeof x === 'string' && x.trim().length >= min && x.trim().length <= max;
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
/** Impronta di 4 cifre dell'indirizzo (per riconoscerlo senza vederlo). */
function fingerprint(url: string) {
  let h = 0;
  for (const ch of url) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (h & 0xffff).toString(16).padStart(4, '0');
}
/** Controlli dell'indirizzo (§15.5): il motivo, mai l'indirizzo. */
function destinationError(provider: string, raw: unknown): { reason: string } | { host: string } {
  if (typeof raw !== 'string' || !raw.trim()) return { reason: 'malformed' };
  if (raw.length > 2048) return { reason: 'too_long' };
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { reason: 'malformed' };
  }
  if (u.protocol !== 'https:') return { reason: 'not_https' };
  if (u.username || u.password) return { reason: 'userinfo' };
  if (u.port && u.port !== '443') return { reason: 'port' };
  if (/^[\d.]+$/.test(u.hostname) || u.hostname.startsWith('[')) return { reason: 'ip_literal' };
  const host = PROVIDERS[provider]?.hosts.find((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  return host ? { host: `…${host}` } : { reason: 'host_not_allowed' };
}
const REASON_TEXT: Record<string, string> = {
  malformed: mt('L’indirizzo non è scritto bene'), too_long: mt('L’indirizzo è troppo lungo'), not_https: mt('L’indirizzo deve iniziare con https://'),
  userinfo: mt('L’indirizzo non può contenere nome utente o password'), port: mt('L’indirizzo non può indicare una porta diversa'), ip_literal: mt('L’indirizzo deve essere un nome, non un numero'),
  host_not_allowed: mt('Questo indirizzo non è tra quelli ammessi per questa chat'),
};

function seedModule() {
  for (const tid of Object.keys(db.tenants)) {
    const mods = db.tenants[tid]?.modules;
    if (!mods) continue;
    let m = mods.find((x: Json) => x.key === MODULE);
    if (!m) {
      m = { key: MODULE, label: mt('Collegamenti con altri sistemi'), description: mt('Avvisi brevi nella chat aziendale, senza nomi; approvati da un’altra persona.'), alwaysOn: false, active: tid === ALFA, changedAt: '2026-12-01T09:00:00.000Z', requiresSecondApproval: false, pendingChange: null, governance: false };
      mods.push(m);
    }
    m.features = [...new Set([...(m.features ?? []), INTEGRATIONS_FEATURE])];
  }
}
function seed() {
  seedModule();
  const c1: Conn = {
    id: 'c0100000-0000-4000-8000-000000000001', tenantId: ALFA, code: 'COL-01', provider: 'teams', label: mt('Canale governo AI'), host: '…webhook.office.com', fingerprint: 'a91f',
    events: ['decision_waiting', 'overdue'], status: 'active', changedByAll: [], requestedBy: U.franco, approvedBy: U.paolo, lastTestOkAt: '2026-12-02T09:00:00.000Z',
    lastSentAt: '2026-12-09T08:12:00.000Z', failures: 0, pausedReason: null, version: 3, deciderId: null, dueDate: null, taskId: null,
  };
  const c2: Conn = {
    id: 'c0100000-0000-4000-8000-000000000002', tenantId: ALFA, code: 'COL-02', provider: 'slack', label: mt('Canale acquisti'), host: 'hooks.slack.com', fingerprint: '3c07',
    events: ['deadline_soon'], status: 'awaiting_approval', changedByAll: [U.franco], requestedBy: U.franco, approvedBy: null, lastTestOkAt: '2026-12-08T10:00:00.000Z',
    lastSentAt: null, failures: 0, pausedReason: null, version: 2, deciderId: U.paolo, dueDate: '2026-12-15', taskId: 'c0100000-0000-4000-8000-0000000000a2',
  };
  colDb.conns = [c1, c2];
  colDb.tests = [];
  colDb.deliveries = [
    { id: newId(), connectionId: c1.id, eventKind: 'decision_waiting', text: PREVIEW.decision_waiting, status: 'sent', createdAt: '2026-12-09T08:12:00.000Z', sentAt: '2026-12-09T08:12:00.000Z' },
    { id: newId(), connectionId: c1.id, eventKind: 'overdue', text: PREVIEW.overdue, status: 'sent', createdAt: '2026-12-05T07:30:00.000Z', sentAt: '2026-12-05T07:30:00.000Z' },
    { id: newId(), connectionId: c1.id, eventKind: 'test', text: TEST_TEXT, status: 'sent', createdAt: '2026-12-02T09:00:00.000Z', sentAt: '2026-12-02T09:00:00.000Z' },
  ];
}
seed();
onReset.push(seed);

const isOn = (tid: string) => activeModules(tid).includes(MODULE);
const reduced = (u: User) => ['compliance', 'board'].includes(u.role) && !isMockAdmin(u.id);
const canRead = (u: User) => isMockAdmin(u.id) || ['caio', 'security', 'compliance', 'board'].includes(u.role);

function whatHappensNext(c: Conn) {
  switch (c.status) {
    case 'draft': return mt('Invia il messaggio di prova: quando arriva nel canale, chiedi l’approvazione.');
    case 'awaiting_approval': return mt('{name} ({role}) decide entro il {date}. Finché non approva non parte nessun avviso.', { name: nameOf(c.deciderId), role: ROLE_TEXT[userById(c.deciderId)?.role ?? ''] ?? '', date: fmtDay(c.dueDate!) });
    case 'active': return mt('Gli avvisi scelti partono da soli. Puoi scollegare in qualunque momento.');
    case 'paused': return mt('Tre invii non sono riusciti ({reason}): controlla l’indirizzo del canale e riprendi.', { reason: c.pausedReason ?? mt('motivo non noto') });
    case 'rejected': return mt('Non approvato: modifica l’indirizzo o gli avvisi, poi prova di nuovo e chiedi l’approvazione.');
    default: return mt('Scollegato: l’indirizzo è stato cancellato. Per ricollegare serve un nuovo collegamento.');
  }
}
function row(c: Conn, u: User) {
  const events = c.events.map((k) => ({ key: k, label: EVENTS[k] }));
  if (reduced(u)) return { id: c.id, code: c.code, label: c.label, provider: c.provider, providerLabel: PROVIDERS[c.provider].label, events, status: c.status, statusLabel: STATUS_LABEL[c.status] };
  const admin = isMockAdmin(u.id);
  const on = isOn(c.tenantId);
  const revoked = c.status === 'revoked';
  const manage = admin && !revoked && on;
  const myTurn = c.status === 'awaiting_approval' && c.deciderId === u.id;
  const last = c.lastSentAt ? mt(' · ultimo avviso {when}', { when: new Date(c.lastSentAt).toLocaleString(locale(), { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) }) : '';
  return {
    id: c.id, code: c.code, label: c.label, provider: c.provider, providerLabel: PROVIDERS[c.provider].label,
    destinationHint: revoked ? null : `${c.host}${c.fingerprint ? ` · …${c.fingerprint}` : ''}`, events, status: c.status, statusLabel: STATUS_LABEL[c.status],
    sentence: `${c.label} · ${mt('chat aziendale ({provider})', { provider: PROVIDERS[c.provider].label })} · ${STATUS_LABEL[c.status].toLowerCase()}${last}`,
    lastSentAt: c.lastSentAt, lastTestOkAt: c.lastTestOkAt, failures: c.failures, pausedReason: c.pausedReason, whatHappensNext: whatHappensNext(c), myTurn,
    approvalTaskId: c.status === 'awaiting_approval' ? c.taskId : null, version: c.version,
    permissions: {
      canTest: manage, canChangeDestination: manage, canChangeEvents: manage, canSubmit: manage && c.status === 'draft', canDecide: myTurn && on,
      canResume: (admin || u.role === 'caio') && c.status === 'paused' && on, canRevoke: !revoked && (admin || ['caio', 'security'].includes(u.role)),
    },
  };
}

function list(u: User) {
  const on = isOn(u.tenantId);
  const all = colDb.conns.filter((c) => c.tenantId === u.tenantId).sort((a, b) => Number(a.status === 'revoked') - Number(b.status === 'revoked') || a.code.localeCompare(b.code));
  const live = all.filter((c) => c.status !== 'revoked');
  const admin = isMockAdmin(u.id);
  const mine = reduced(u) ? [] : live.filter((c) => c.status === 'awaiting_approval' && c.deciderId === u.id);
  const paused = live.filter((c) => c.status === 'paused');
  const waiting = live.filter((c) => c.status === 'awaiting_approval');
  const activeN = live.filter((c) => c.status === 'active').length;
  const parts: string[] = [];
  if (activeN) parts.push(mtp('{count} collegamento attivo|{count} collegamenti attivi', activeN));
  if (mine.length) parts.push(mtp('{count} aspetta la tua approvazione|{count} aspettano la tua approvazione', mine.length));
  if (paused.length) parts.push(mt('{pausedCount} in pausa', { pausedCount: paused.length }));
  if (!mine.length && waiting.length) parts.push(mt('{waitingCount} in attesa di approvazione', { waitingCount: waiting.length }));
  const headline = !on ? mt('Il presidio «Collegamenti con altri sistemi» è spento: non parte nessun avviso') : parts.length ? parts.join(' · ') : mt('Nessun collegamento con la chat aziendale');
  const nextAction = mine.length ? { key: 'decide', label: mt('Decidi il collegamento'), connectionId: mine[0].id }
    : admin && paused.length ? { key: 'check', label: mt('Controlla il collegamento'), connectionId: paused[0].id }
      : admin && !live.length && on ? { key: 'create', label: mt('Collega un canale della chat'), connectionId: null } : null;
  const actor = mine.length ? mt('Tocca a te') : waiting[0] ? mt('Tocca a {name}', { name: nameOf(waiting[0].deciderId) }) : null;
  return {
    status: { headline, actor, nextAction },
    items: all.map((c) => row(c, u)),
    configured: true,
    moduleActive: on,
    allowedProviders: reduced(u) ? [] : Object.entries(PROVIDERS).map(([provider, p]) => ({ provider, label: p.label, hostsHint: p.hosts.map((h) => (h.startsWith('hooks') ? h : `…${h}`)).join(', ') })),
    eventOptions: Object.keys(EVENTS).map((k) => ({ key: k, label: EVENTS[k], preview: PREVIEW[k] })),
    texts: TEXTS,
    permissions: { canCreate: admin && on && live.length < 5 },
  };
}

function ctx(request: Request): { error: Response } | { u: User } {
  const u = requestUser(request);
  if (!u) return { error: fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta')) };
  if (!canRead(u)) return { error: fail(403, 'FORBIDDEN', mt('I collegamenti li vedono amministratore, CAIO e Security')) };
  return { u };
}
function ctxOne(request: Request, id: string): { error: Response } | { u: User; c: Conn } {
  const x = ctx(request);
  if ('error' in x) return x;
  const c = colDb.conns.find((k) => k.id === id && k.tenantId === x.u.tenantId);
  if (!c) return { error: fail(404, 'NOT_FOUND', mt('Risorsa non trovata')) };
  return { u: x.u, c };
}
const inactive = () => fail(409, 'MODULE_INACTIVE', mt('Il presidio «Collegamenti con altri sistemi» non è attivo'), { module: MODULE });
const adminOnly = (u: User) => (isMockAdmin(u.id) ? null : fail(403, 'FORBIDDEN', mt('Solo l’amministratore degli accessi gestisce i collegamenti')));
const revokedErr = () => fail(409, 'CONNECTION_REVOKED', mt('Il collegamento è scollegato: per ricollegare se ne crea uno nuovo'));
const stale = () => fail(409, 'CONNECTION_STATE_CHANGED', mt('Il collegamento è cambiato nel frattempo: ricarica la pagina'));
const toDraft = (c: Conn, u: User) => {
  c.status = 'draft';
  c.deciderId = null;
  c.dueDate = null;
  c.taskId = null;
  if (!c.changedByAll.includes(u.id)) c.changedByAll.push(u.id);
  c.version += 1;
};

export const integrationsHandlers = [
  http.get(`${API}/integrations`, ({ request }) => {
    const x = ctx(request);
    if ('error' in x) return x.error;
    return ok(list(x.u));
  }),
  http.get(`${API}/integrations/:id/destination`, () => fail(405, 'METHOD_NOT_ALLOWED', mt('L’indirizzo del canale non si rilegge: si può solo sostituire'))),
  http.get(`${API}/integrations/:id`, ({ request, params }) => {
    const x = ctxOne(request, String(params.id));
    if ('error' in x) return x.error;
    const r = row(x.c, x.u);
    if (reduced(x.u)) return ok(r);
    return ok({
      ...r,
      deliveries: colDb.deliveries.filter((d) => d.connectionId === x.c.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50).map((d) => ({
        id: d.id, eventKind: d.eventKind, eventLabel: d.eventKind === 'test' ? mt('Messaggio di prova') : EVENTS[d.eventKind], text: d.text, status: d.status, attempts: 1, errorClass: null, errorLabel: null, createdAt: d.createdAt, sentAt: d.sentAt,
      })),
    });
  }),
  http.post(`${API}/integrations`, async ({ request }) => {
    const x = ctx(request);
    if ('error' in x) return x.error;
    const no = adminOnly(x.u);
    if (no) return no;
    if (!isOn(x.u.tenantId)) return inactive();
    const b = await body(request);
    if (!b) return fail(400, 'VALIDATION_ERROR', mt('Corpo non valido'));
    const extra = Object.keys(b).find((k) => !['provider', 'label', 'destinationUrl', 'events'].includes(k));
    if (extra) return fail(400, 'VALIDATION_ERROR', mt('Campo non previsto: {extra}', { extra }), { field: extra });
    if (!PROVIDERS[b.provider]) return fail(400, 'VALIDATION_ERROR', mt('Tipo di chat non previsto'), { field: 'provider' });
    if (!isText(b.label, 3, 60)) return fail(400, 'VALIDATION_ERROR', mt('Il nome va da 3 a 60 caratteri'), { field: 'label' });
    if (!Array.isArray(b.events) || !b.events.length || b.events.some((e: unknown) => typeof e !== 'string' || !EVENTS[e])) return fail(400, 'VALIDATION_ERROR', mt('Scegli almeno un avviso dall’elenco'), { field: 'events' });
    const d = destinationError(b.provider, b.destinationUrl);
    if ('reason' in d) return fail(400, 'DESTINATION_NOT_ALLOWED', REASON_TEXT[d.reason], { reason: d.reason, field: 'destinationUrl' });
    const live = colDb.conns.filter((c) => c.tenantId === x.u.tenantId && c.status !== 'revoked');
    if (live.length >= 5) return fail(409, 'CONNECTION_LIMIT', mt('Al massimo 5 collegamenti'));
    const n = colDb.conns.filter((c) => c.tenantId === x.u.tenantId).length + 1;
    const c: Conn = {
      id: newId(), tenantId: x.u.tenantId, code: `COL-${String(n).padStart(2, '0')}`, provider: b.provider, label: b.label.trim(), host: d.host, fingerprint: fingerprint(b.destinationUrl),
      events: [...new Set<string>(b.events)], status: 'draft', changedByAll: [x.u.id], requestedBy: x.u.id, approvedBy: null, lastTestOkAt: null, lastSentAt: null, failures: 0, pausedReason: null,
      version: 1, deciderId: null, dueDate: null, taskId: null,
    };
    colDb.conns.push(c);
    return ok(row(c, x.u), 201);
  }),
  http.put(`${API}/integrations/:id/destination`, async ({ request, params }) => {
    const x = ctxOne(request, String(params.id));
    if ('error' in x) return x.error;
    const no = adminOnly(x.u);
    if (no) return no;
    if (!isOn(x.u.tenantId)) return inactive();
    if (x.c.status === 'revoked') return revokedErr();
    const b = await body(request);
    if (!b || b.version !== x.c.version) return stale();
    const d = destinationError(x.c.provider, b.destinationUrl);
    if ('reason' in d) return fail(400, 'DESTINATION_NOT_ALLOWED', REASON_TEXT[d.reason], { reason: d.reason, field: 'destinationUrl' });
    Object.assign(x.c, { host: d.host, fingerprint: fingerprint(b.destinationUrl), lastTestOkAt: null });
    toDraft(x.c, x.u);
    return ok(row(x.c, x.u));
  }),
  http.put(`${API}/integrations/:id/events`, async ({ request, params }) => {
    const x = ctxOne(request, String(params.id));
    if ('error' in x) return x.error;
    const no = adminOnly(x.u);
    if (no) return no;
    if (!isOn(x.u.tenantId)) return inactive();
    if (x.c.status === 'revoked') return revokedErr();
    const b = await body(request);
    if (!b || b.version !== x.c.version) return stale();
    if (!Array.isArray(b.events) || !b.events.length || b.events.some((e: unknown) => typeof e !== 'string' || !EVENTS[e])) return fail(400, 'VALIDATION_ERROR', mt('Scegli almeno un avviso dall’elenco'), { field: 'events' });
    const added = b.events.some((e: string) => !x.c.events.includes(e));
    x.c.events = [...new Set<string>(b.events)];
    if (added) toDraft(x.c, x.u);
    else x.c.version += 1;
    return ok(row(x.c, x.u));
  }),
  http.post(`${API}/integrations/:id/test`, ({ request, params }) => {
    const x = ctxOne(request, String(params.id));
    if ('error' in x) return x.error;
    const no = adminOnly(x.u);
    if (no) return no;
    if (!isOn(x.u.tenantId)) return inactive();
    if (x.c.status === 'revoked') return revokedErr();
    const hourAgo = Date.now() - 3600_000;
    if (colDb.tests.filter((t) => t.id === x.c.id && t.at > hourAgo).length >= 3) return fail(429, 'TEST_RATE_LIMITED', mt('Al massimo 3 prove all’ora per collegamento'));
    colDb.tests.push({ id: x.c.id, at: Date.now() });
    const now = new Date().toISOString();
    x.c.lastTestOkAt = now;
    colDb.deliveries.push({ id: newId(), connectionId: x.c.id, eventKind: 'test', text: TEST_TEXT, status: 'sent', createdAt: now, sentAt: now });
    return ok({ delivered: true, errorClass: null, errorLabel: null, text: TEST_TEXT });
  }),
  http.post(`${API}/integrations/:id/submit`, async ({ request, params }) => {
    const x = ctxOne(request, String(params.id));
    if ('error' in x) return x.error;
    const no = adminOnly(x.u);
    if (no) return no;
    if (!isOn(x.u.tenantId)) return inactive();
    const b = await body(request);
    if (!b || b.version !== x.c.version) return stale();
    if (x.c.status !== 'draft') return fail(409, 'CONNECTION_STATE_CHANGED', mt('Si chiede l’approvazione solo di un collegamento «Da provare»'));
    const unmet = [
      ...(!x.c.lastTestOkAt ? [{ key: 'test_delivered', label: mt('Messaggio di prova arrivato dopo l’ultimo cambio') }] : []),
      ...(!x.c.events.length ? [{ key: 'events_listed', label: mt('Almeno un avviso scelto') }] : []),
    ];
    if (unmet.length) return fail(409, 'GATE_NOT_SATISFIED', mt('Prima della richiesta mancano dei passi'), { unmet });
    const decider = [U.paolo, U.franco].find((id) => !x.c.changedByAll.includes(id) && userById(id)?.tenantId === x.u.tenantId) ?? null;
    if (!decider) return fail(409, 'NO_DECIDER', mt('Non c’è nessuno che possa approvare: chi ha chiesto o modificato non approva'), { need: mt('una persona di Security o il CAIO che non abbia chiesto né modificato il collegamento') });
    Object.assign(x.c, { status: 'awaiting_approval', deciderId: decider, dueDate: addDays(5), taskId: newId() });
    x.c.version += 1;
    return ok({ status: 'awaiting_approval', taskId: x.c.taskId, deciderName: nameOf(decider), whatHappensNext: whatHappensNext(x.c) }, 202);
  }),
  http.post(`${API}/integrations/:id/decision`, async ({ request, params }) => {
    const x = ctxOne(request, String(params.id));
    if ('error' in x) return x.error;
    if (!isOn(x.u.tenantId)) return inactive();
    if (x.c.status !== 'awaiting_approval') return fail(409, 'DECISION_CLOSED', mt('La decisione è già stata presa'));
    if (x.c.changedByAll.includes(x.u.id)) return fail(403, 'SEGREGATION_OF_DUTIES', mt('Chi ha chiesto o modificato il collegamento non lo approva'), { rule: 'SoD-COL-1', partyReason: 'requester' });
    if (x.c.deciderId !== x.u.id) return fail(403, 'FORBIDDEN', mt('La decisione è assegnata a un’altra persona'));
    const b = await body(request);
    if (!b || !['approve', 'reject'].includes(b.decision)) return fail(400, 'VALIDATION_ERROR', mt('Scegli se approvare o no'), { field: 'decision' });
    if (!isText(b.rationale)) return fail(400, 'VALIDATION_ERROR', mt('Il motivo va da 10 a 5.000 caratteri'), { field: 'rationale' });
    if (b.decision === 'approve') Object.assign(x.c, { status: 'active', approvedBy: x.u.id, changedByAll: [] });
    else x.c.status = 'rejected';
    Object.assign(x.c, { deciderId: null, dueDate: null, taskId: null });
    x.c.version += 1;
    return ok({ status: x.c.status, whatHappensNext: whatHappensNext(x.c) });
  }),
  http.post(`${API}/integrations/:id/resume`, async ({ request, params }) => {
    const x = ctxOne(request, String(params.id));
    if ('error' in x) return x.error;
    if (!isMockAdmin(x.u.id) && x.u.role !== 'caio') return fail(403, 'FORBIDDEN', mt('Riprendono l’amministratore e il CAIO'));
    if (!isOn(x.u.tenantId)) return inactive();
    if (x.c.status !== 'paused') return fail(409, 'CONNECTION_STATE_CHANGED', mt('Il collegamento non è in pausa'));
    const b = await body(request);
    if (!b || !isText(b.rationale)) return fail(400, 'VALIDATION_ERROR', mt('Il motivo va da 10 a 5.000 caratteri'), { field: 'rationale' });
    Object.assign(x.c, { status: 'active', failures: 0, pausedReason: null });
    x.c.version += 1;
    return ok({ status: 'active', whatHappensNext: whatHappensNext(x.c) });
  }),
  http.post(`${API}/integrations/:id/revoke`, async ({ request, params }) => {
    const x = ctxOne(request, String(params.id));
    if ('error' in x) return x.error;
    if (!isMockAdmin(x.u.id) && !['caio', 'security'].includes(x.u.role)) return fail(403, 'FORBIDDEN', mt('Scollegano l’amministratore, il CAIO e Security'));
    if (x.c.status === 'revoked') return revokedErr();
    const b = await body(request);
    if (!b || !isText(b.rationale)) return fail(400, 'VALIDATION_ERROR', mt('Il motivo va da 10 a 5.000 caratteri'), { field: 'rationale' });
    let cancelled = 0;
    for (const d of colDb.deliveries) if (d.connectionId === x.c.id && d.status === 'queued') { d.status = 'cancelled'; cancelled++; }
    Object.assign(x.c, { status: 'revoked', host: null, fingerprint: null, deciderId: null, dueDate: null, taskId: null });
    x.c.version += 1;
    return ok({ status: 'revoked', cancelledDeliveries: cancelled, whatHappensNext: whatHappensNext(x.c) });
  }),
];
