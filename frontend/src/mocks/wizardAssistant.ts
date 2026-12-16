/**
 * Assistente del Wizard simulato (contratto 0.8.0, §AD). Deterministico: cerca parole nel racconto e nei messaggi
 * e produce proposte con la citazione, come il modello vero (forme copiate da risposte reali del 1/12/2026).
 * Il racconto che contiene «[guidato]» simula il modello non disponibile (si prosegue con le domande guidate).
 */
import { http, HttpResponse } from 'msw';
import { onReset } from './data';
import type { MockWizardSession } from './wizard';
import { requestUser } from './auth';
import { mt } from './i18n';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
type Rows = Record<string, string[]>;
const API = '*/api/v1';

interface Prop { id: string; key: string; cardId: string; rowId: string; value: string; valueText: string; quote: string; messageId: string; dismissed: boolean }
interface State { mode: 'model' | 'guided'; notice: string | null; used: boolean; messages: Json[]; proposals: Prop[]; alerts: { kind: string; text: string; quotes: string[] }[]; afterAnswer: Set<string> }
const store = new Map<string, State>();
const settings = { enabled: true, caps: { usdSession: 3, callsSession: 40, usdDay: 50, callsDay: 400, usdPerson: 10, callsPerson: 80 }, custom: false, calls: 0 };
onReset.push(() => {
  store.clear();
  Object.assign(settings, { enabled: true, caps: { usdSession: 3, callsSession: 40, usdDay: 50, callsDay: 400, usdPerson: 10, callsPerson: 80 }, custom: false, calls: 0 });
});

const now = () => new Date().toISOString();
let seq = 0;
const pid = () => `a0000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
const GUIDED_NOTICE = mt('L’assistente non risponde in questo momento: continuiamo con le domande guidate. Le tue risposte sono salvate.');
const OFF_NOTICE = mt('L’assistente è spento per la tua organizzazione: continuiamo con le domande guidate.');

/** Regole di lettura del mock: parola → proposta sulla scheda «chi riguarda il risultato» (Q-PER-01). */
const PEOPLE: { re: RegExp; value: string; text: string }[] = [
  { re: /\b(cv|candidat\w*|applicants?)\b/i, value: 'candidati', text: mt('persone che si candidano a un lavoro, o a cui mostrate annunci di lavoro') },
  { re: /\b(operator\w*|dipendent\w*|lavorator\w*|employees?|workers?|staff)\b/i, value: 'dipendenti', text: mt('dipendenti, collaboratori, operatori, rider o altri che lavorano per voi') },
  { re: /\b(client\w*|customers?)\b/i, value: 'clienti', text: mt('clienti') },
];
const PROHIBITED = /(emozion\w*|emotion\w*|stress\w*|tono di voce|tone of voice|stato emotivo)/i;

function state(s: MockWizardSession): State {
  let st = store.get(s.id);
  if (!st) {
    st = { mode: settings.enabled ? 'model' : 'guided', notice: settings.enabled ? null : OFF_NOTICE, used: false, messages: [], proposals: [], alerts: [], afterAnswer: new Set() };
    store.set(s.id, st);
  }
  return st;
}

/** La frase del testo che contiene la parola trovata: è la citazione. */
function sentenceWith(text: string, re: RegExp): string | null {
  const m = re.exec(text);
  if (!m) return null;
  const parts = text.split(/(?<=[.!?])\s+/);
  return (parts.find((p) => re.test(p)) ?? m[0]).trim().replace(/[.!?]$/, '');
}

function read(s: MockWizardSession, text: string, messageId: string, answered: (cardId: string) => Rows | undefined) {
  const st = state(s);
  for (const p of PEOPLE) {
    const quote = sentenceWith(text, p.re);
    if (!quote || st.proposals.some((x) => x.value === p.value && !x.dismissed)) continue;
    const prop: Prop = { id: pid(), key: 'osservabile.p1', cardId: 'Q-PER-01', rowId: 'risposta', value: p.value, valueText: p.text, quote, messageId, dismissed: false };
    st.proposals.push(prop);
    // arrivata dopo che la scheda era già risposta, e in contrasto: da rivedere
    const a = answered('Q-PER-01');
    if (a && !(a.risposta ?? []).includes(p.value)) st.afterAnswer.add(prop.id);
  }
  const q = sentenceWith(text, PROHIBITED);
  if (q && !st.alerts.length) st.alerts.push({ kind: 'possible_prohibited_practice', text: mt('Dal racconto potrebbe trattarsi di un uso vietato: lo verifica Compliance. Meglio non avviare l’uso finché non decide.'), quotes: [q] });
}

/** Lettura del racconto (PUT /story). */
export function assistantOnStory(s: MockWizardSession, answered: (cardId: string) => Rows | undefined) {
  const st = state(s);
  if (!settings.enabled) return;
  if (/\[(guidato|guided)\]/i.test(s.story ?? '')) {
    st.mode = 'guided';
    st.notice = GUIDED_NOTICE;
    return;
  }
  st.mode = 'model';
  st.notice = null;
  st.used = true;
  settings.calls += 1;
  st.messages = st.messages.filter((m) => m.kind !== 'story');
  st.messages.unshift({ id: 'm1', role: 'user', kind: 'story', text: null, storyVersion: s.storyVersions.length, at: now() });
  read(s, s.story ?? '', 'm1', answered);
  const found = st.proposals.filter((p) => !p.dismissed).map((p) => p.valueText);
  st.messages.push({
    id: `m${st.messages.length + 1}`, role: 'assistant', kind: 'reply',
    text: found.length ? mt('Ho capito che il risultato riguarda: {list}. L’ho inserito tra le proposte: lo confermi tu. Intanto rispondi alla scheda.', { list: found.join('; ') }) : mt('Ho letto il racconto. Rispondi alle schede: dove ho trovato qualcosa te lo segnalo, ma scegli sempre tu.'),
    storyVersion: null, at: now(),
  });
}

function status(p: Prop, answered: (cardId: string) => Rows | undefined): string {
  if (p.dismissed) return 'dismissed';
  const a = answered(p.cardId);
  if (!a) return 'pending';
  return (a[p.rowId] ?? []).includes(p.value) ? 'confirmed' : 'corrected';
}

export function assistantView(s: MockWizardSession, u: Json, answered: (cardId: string) => Rows | undefined): Json {
  const st = state(s);
  const editable = ['in_corso', 'rimandata'].includes(s.status);
  return {
    mode: st.mode, available: st.mode === 'model', used: st.used, reason: st.mode === 'model' ? null : settings.enabled ? 'unavailable' : 'tenant_disabled', notice: st.notice,
    model: st.used ? 'claude-opus-5-5' : st.mode === 'model' ? 'claude-opus-5-5' : null, lastTurn: null,
    canWrite: u.id === s.authorId && editable,
    messages: st.messages,
    proposals: st.proposals.map((p) => ({ id: p.id, useCase: 'u1', key: p.key, value: [p.value], valueText: p.valueText, quote: p.quote, messageId: p.messageId, source: 'model', status: status(p, answered), cardId: answered(p.cardId) ? p.cardId : null })),
    toReview: st.proposals.filter((p) => !p.dismissed && st.afterAnswer.has(p.id) && status(p, answered) === 'corrected').map((p) => ({ proposalId: p.id, useCase: 'u1', cardId: p.cardId, cardTitle: p.cardId === 'Q-PER-01' ? mt('Il risultato riguarda persone?') : null, key: p.key, quote: p.quote, messageId: p.messageId })),
    alerts: st.alerts.map(({ kind, text }) => ({ kind, text })),
  };
}

/** Suggerimenti e nota per la scheda dovuta: voci da evidenziare, mai spuntate. */
export function cardExtras(s: MockWizardSession, cardId: string): Json {
  const st = state(s);
  const props = st.proposals.filter((p) => p.cardId === cardId && !p.dismissed && !st.afterAnswer.has(p.id));
  const suggestions = props.length
    ? [{ rowId: props[0].rowId, keys: [...new Set(props.map((p) => p.value))], proposals: props.map((p) => ({ id: p.id, key: p.key, valueText: p.valueText, quote: p.quote, messageId: p.messageId, source: 'model', note: null })) }]
    : [];
  // 0.8.1: la nota è sempre una citazione del racconto, composta dal server
  return { suggestions, assistantNote: props.length ? mt('Dal tuo racconto: «{quote}»', { quote: props[0].quote }) : null };
}

/** Avvisi sull'esito: quello critico prevale (AD.5). */
export function proposalExtras(s: MockWizardSession): Json {
  const st = state(s);
  const crit = st.alerts.find((a) => a.kind === 'possible_prohibited_practice');
  const alerts = crit ? [{ kind: crit.kind, severity: 'critical', text: mt('Attenzione: {text}', { text: `${crit.text.charAt(0).toLowerCase()}${crit.text.slice(1)}` }), quotes: crit.quotes.map((q) => ({ text: q, messageId: 'm1' })) }] : [];
  return { alerts, prevailingAlert: alerts[0]?.text ?? null, assisted: st.used };
}

export function examAssistant(s: MockWizardSession, answered: (cardId: string) => Rows | undefined): Json {
  const st = state(s);
  if (!st.used) return null;
  return {
    used: true, model: 'claude-opus-5-5', calls: st.messages.filter((m) => m.role === 'assistant').length,
    messages: st.messages.filter((m) => m.kind !== 'story'), storyMessages: [{ id: 'm1', storyVersion: s.storyVersions.length, at: s.storyAt }],
    proposals: st.proposals.map((p) => ({ id: p.id, useCase: 'u1', key: p.key, value: [p.value], quote: p.quote, messageId: p.messageId, source: 'model', status: status(p, answered), answeredValue: answered(p.cardId)?.[p.rowId] ?? null, cardId: p.cardId })),
    signals: [],
  };
}

/** 0.8.1: segnali dell'assistente per l'esame, solo tipo + citazioni (nessuna nota del modello). */
export function examSignals(s: MockWizardSession): Json[] {
  const st = state(s);
  if (!st.used) return [];
  const out: Json[] = st.alerts.map((a) => ({ kind: a.kind, severity: 'critical', source: 'model', quotes: a.quotes.map((q) => ({ text: q, messageId: 'm1' })) }));
  if (/(sicuramente|non è rischioso|basso rischio)/i.test(s.story ?? '')) out.push({ kind: 'assistant_judgement', severity: 'warning', source: 'model', quotes: [] });
  return out;
}

const fail = (status: number, code: string, message: string, details: Record<string, unknown> = {}) => HttpResponse.json({ error: { code, message, details } }, { status });

/** Rotte nuove: messaggi e scarto delle proposte (la sessione la rende chi chiama), impostazioni. */
export function assistantHandlers(load: (r: Request, id: string) => { u: Json; s: MockWizardSession } | Response, viewOf: (s: MockWizardSession, u: Json) => Json, answered: (s: MockWizardSession) => (cardId: string) => Rows | undefined) {
  return [
    http.post(`${API}/wizard/sessions/:id/messages`, async ({ request, params }) => {
      const r = load(request, String(params.id));
      if (r instanceof Response) return r;
      const { u, s } = r;
      if (u.id !== s.authorId) return fail(403, 'FORBIDDEN', mt('Solo chi ha aperto la sessione scrive all’assistente'));
      if (!['in_corso', 'rimandata'].includes(s.status)) return fail(409, 'WIZARD_SESSION_CLOSED', mt('La sessione non si modifica più'));
      const b: Json = await request.json().catch(() => null);
      const text = typeof b?.text === 'string' ? b.text.trim() : '';
      if (!text || text.length > 2000) return fail(400, 'VALIDATION_ERROR', mt('Il messaggio deve avere da 1 a 2.000 caratteri'), { field: 'text' });
      const st = state(s);
      const id = `m${st.messages.length + 1}`;
      st.messages.push({ id, role: 'user', kind: 'chat', text, storyVersion: null, at: now() });
      if (st.mode === 'model') {
        st.used = true;
        settings.calls += 1;
        read(s, text, id, answered(s));
        st.messages.push({ id: `m${st.messages.length + 1}`, role: 'assistant', kind: 'reply', text: mt('Ho registrato quello che hai aggiunto. Se qualcosa non torna con le schede già risposte te lo segnalo: decidi tu se rivederle.') /* testo fisso del server (0.8.1) */, storyVersion: null, at: now() });
      } else {
        st.messages.push({ id: `m${st.messages.length + 1}`, role: 'assistant', kind: 'reply', text: mt('Ho salvato il messaggio: lo legge Compliance insieme al racconto.'), storyVersion: null, at: now() });
      }
      return HttpResponse.json(viewOf(s, u));
    }),
    http.post(`${API}/wizard/sessions/:id/assistant/proposals/:pid/dismiss`, ({ request, params }) => {
      const r = load(request, String(params.id));
      if (r instanceof Response) return r;
      const { u, s } = r;
      if (u.id !== s.authorId) return fail(403, 'FORBIDDEN', mt('Solo l’autore'));
      const p = state(s).proposals.find((x) => x.id === params.pid && !x.dismissed);
      if (!p) return fail(404, 'NOT_FOUND', mt('Proposta non trovata'));
      p.dismissed = true;
      return HttpResponse.json(viewOf(s, u));
    }),
    http.get(`${API}/wizard/assistant/settings`, ({ request }) => {
      const u = requestUser(request);
      if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
      if (!['caio', 'compliance'].includes(u.role)) return fail(403, 'FORBIDDEN', mt('Operazione non consentita'));
      return HttpResponse.json(settingsView());
    }),
    http.patch(`${API}/wizard/assistant/settings`, async ({ request }) => {
      const u = requestUser(request);
      if (!u) return fail(401, 'UNAUTHENTICATED', mt('Autenticazione richiesta'));
      if (u.role !== 'caio') return fail(403, 'FORBIDDEN', mt('Le cambia solo il CAIO'));
      const b: Json = (await request.json().catch(() => null)) ?? {};
      if (typeof b.enabled === 'boolean') settings.enabled = b.enabled;
      const map: Record<string, keyof typeof settings.caps> = { maxUsdSession: 'usdSession', maxCallsSession: 'callsSession', maxUsdDay: 'usdDay', maxCallsDay: 'callsDay', maxUsdPersonDay: 'usdPerson', maxCallsPersonDay: 'callsPerson' };
      const defaults = { usdSession: 3, callsSession: 40, usdDay: 50, callsDay: 400, usdPerson: 10, callsPerson: 80 };
      for (const [k, c] of Object.entries(map)) {
        const max = c === 'usdPerson' ? settings.caps.usdDay : c === 'callsPerson' ? settings.caps.callsDay : defaults[c];
        if (k in b && b[k] !== null && Number(b[k]) > max) return fail(400, 'VALIDATION_ERROR', mt('Valore oltre il massimo'), { field: k, max });
      }
      for (const [k, c] of Object.entries(map)) {
        if (!(k in b)) continue;
        settings.caps[c] = b[k] === null ? defaults[c] : Number(b[k]);
        settings.custom = b[k] !== null || settings.custom;
      }
      if (Object.keys(map).every((k) => b[k] === null)) settings.custom = false;
      return HttpResponse.json(settingsView());
    }),
  ];
}

function settingsView() {
  return {
    enabled: settings.enabled, serverAvailable: true, serverReason: null, model: 'claude-opus-5-5', fallbackModel: 'claude-opus-5',
    caps: settings.caps, defaults: { usdSession: 3, callsSession: 40, usdDay: 50, callsDay: 400, usdPerson: 10, callsPerson: 80 }, custom: settings.custom,
    usageToday: { calls: settings.calls, usd: Math.round(settings.calls * 3) / 100 },
  };
}
