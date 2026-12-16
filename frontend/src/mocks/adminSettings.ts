/**
 * Rotte dei mock per «Configurazione» (contratto 0.34.0, docs/contratto-api.md): chiave dell'assistente del Wizard
 * (`/wizard/assistant/key`) e posta in uscita (`/mail-settings`). Stesse regole del server vero: solo l'amministratore,
 * sessione vera e autenticazione recente per cambiare, e NESSUNA risposta contiene mai la chiave o la password (il mock
 * stesso non le conserva: ricorda solo che ci sono).
 *
 * La prova della posta riesce, salvo che il nome del server cominci per «fallisce.» (allora risponde `ok: false` con
 * `EAUTH`, come un server che rifiuta la password): serve a vedere anche l'esito negativo.
 */
import { delay, http, HttpResponse } from 'msw';
import { adminSettingsGuard, isStrict } from './auth';
import { keySource, keyState, mailSource, mailState, mockAdminSettings, resetKey, resetMail, testTimes } from './adminState';
import { mt } from './i18n';

const API = '*/api/v1';
const WINDOW_MIN = 10;

function fail(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
  return HttpResponse.json({ error: { code, message, details } }, { status });
}
async function body(request: Request): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false }> {
  const text = await request.text().catch(() => '');
  if (!text.trim()) return { ok: true, value: {} };
  try {
    const b: unknown = JSON.parse(text);
    return b && typeof b === 'object' && !Array.isArray(b) ? { ok: true, value: b as Record<string, unknown> } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/* ---------- Chiave dell'assistente ---------- */

function keyView(tid: string) {
  const k = keyState(tid);
  const own = k.organizationKey;
  return {
    source: keySource(tid),
    organizationKey: own,
    organizationKeyUnreadable: own && k.unreadable,
    serverKey: mockAdminSettings.serverKey,
    canStore: mockAdminSettings.canStore,
    updatedAt: k.updatedAt,
    updatedBy: k.updatedBy,
    permissions: { canManage: true, canRemove: own },
  };
}

/** Controllo di sola forma, come il server: nessuna chiamata di prova al fornitore. */
function keyShape(v: unknown): string | null {
  if (typeof v !== 'string') return 'shape';
  if (v.length === 0) return 'empty';
  if (/\s/.test(v)) return 'whitespace';
  if (v.length > 512) return 'too_long';
  if (!/^[\x21-\x7e]+$/.test(v)) return 'characters';
  if (v.length < 8) return 'shape';
  return null;
}

/* ---------- Posta in uscita ---------- */

function mailView(tid: string) {
  const m = mailState(tid);
  const own = mailSource(tid) === 'organization' || (m.saved && m.passwordUnreadable);
  // contratto 0.35.0: la posta del server porta i collegamenti sempre; quella dell'organizzazione solo con la doppia conferma spenta
  const linksSource: 'server' | 'organization' | 'none' = mockAdminSettings.serverMail ? 'server' : mailSource(tid) === 'organization' && !isStrict(tid) ? 'organization' : 'none';
  return {
    enabled: mailSource(tid) !== 'none',
    source: mailSource(tid),
    serverMail: mockAdminSettings.serverMail,
    host: own ? m.host : null,
    port: own ? m.port : null,
    security: own ? m.security : null,
    username: own ? m.username : null,
    from: own ? m.from : null,
    replyTo: own ? m.replyTo : null,
    passwordSet: own && m.passwordSet,
    passwordUnreadable: own && m.passwordUnreadable,
    accessLinksByEmail: linksSource !== 'none',
    accessLinksSource: linksSource,
    canStore: mockAdminSettings.canStore,
    allowedPorts: mockAdminSettings.allowedPorts,
    updatedAt: m.updatedAt,
    updatedBy: m.updatedBy,
    lastTest: m.lastTest,
    permissions: { canManage: true, canRemove: m.saved, canTest: m.saved },
  };
}

const EMAIL = /^[^\s@<>",;:]+@[^\s@<>",;:]+\.[^\s@<>",;:]+$/;
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
const MAIL_FIELDS = ['host', 'port', 'security', 'username', 'password', 'from', 'replyTo'];

export const adminSettingsHandlers = [
  http.get(`${API}/wizard/assistant/key`, async ({ request }) => {
    const g = adminSettingsGuard(request, false);
    if ('error' in g) return g.error;
    await delay(0);
    return HttpResponse.json(keyView(g.user.tenantId));
  }),

  http.put(`${API}/wizard/assistant/key`, async ({ request }) => {
    const g = adminSettingsGuard(request, true);
    if ('error' in g) return g.error;
    const b = await body(request);
    if (!b.ok || Object.keys(b.value).length !== 1 || !('apiKey' in b.value)) return fail(400, 'VALIDATION_ERROR', mt('Il corpo deve contenere solo la chiave'), { field: 'apiKey', reason: 'shape' });
    const reason = keyShape(b.value.apiKey);
    // il messaggio non ripete mai il valore
    if (reason) return fail(400, 'VALIDATION_ERROR', mt('La chiave non ha la forma giusta'), { field: 'apiKey', reason });
    if (!mockAdminSettings.canStore) return fail(409, 'ASSISTANT_KEY_STORAGE_NOT_CONFIGURED', mt('Manca la chiave di cifratura della piattaforma: nulla è stato salvato'));
    const tid = g.user.tenantId;
    const k = keyState(tid);
    k.organizationKey = true;
    k.unreadable = false;
    k.updatedAt = new Date().toISOString();
    k.updatedBy = { id: g.user.id, name: g.user.name };
    return HttpResponse.json({ ...keyView(tid), warning: String(b.value.apiKey).startsWith('sk-ant-') ? null : 'unusual_prefix' });
  }),

  http.delete(`${API}/wizard/assistant/key`, ({ request }) => {
    const g = adminSettingsGuard(request, true);
    if ('error' in g) return g.error;
    const tid = g.user.tenantId;
    const removed = keyState(tid).organizationKey;
    resetKey(tid);
    return HttpResponse.json({ ...keyView(tid), removed });
  }),

  http.get(`${API}/mail-settings`, ({ request }) => {
    const g = adminSettingsGuard(request, false);
    if ('error' in g) return g.error;
    return HttpResponse.json(mailView(g.user.tenantId));
  }),

  http.put(`${API}/mail-settings`, async ({ request }) => {
    const g = adminSettingsGuard(request, true);
    if ('error' in g) return g.error;
    const parsed = await body(request);
    const v = (field: string, reason: string) => fail(400, 'VALIDATION_ERROR', mt('Valore non ammesso'), { field, reason });
    if (!parsed.ok) return v('body', 'shape');
    const b = parsed.value;
    const extra = Object.keys(b).find((k) => !MAIL_FIELDS.includes(k));
    if (extra) return v(extra, 'shape');
    const host = typeof b.host === 'string' ? b.host.trim() : '';
    if (!host || !HOST.test(host) || /^\d+(\.\d+){3}$/.test(host)) return v('host', 'host_invalid');
    if (typeof b.port !== 'number' || !mockAdminSettings.allowedPorts.includes(b.port)) return v('port', 'port_not_allowed');
    if (b.security !== 'starttls' && b.security !== 'tls') return v('security', 'security_invalid');
    if (typeof b.from !== 'string' || !EMAIL.test(b.from.trim())) return v('from', 'from_invalid');
    if (b.replyTo !== undefined && b.replyTo !== null && b.replyTo !== '' && (typeof b.replyTo !== 'string' || !EMAIL.test(b.replyTo.trim()))) return v('replyTo', 'reply_to_invalid');
    if (b.username !== undefined && typeof b.username !== 'string') return v('username', 'username_invalid');
    if (b.password !== undefined && b.password !== null && typeof b.password !== 'string') return v('password', 'password_invalid');
    const tid = g.user.tenantId;
    const m = mailState(tid);
    const username = typeof b.username === 'string' ? b.username.trim() : '';
    const keep = b.password === undefined || b.password === '';
    const noPassword = b.password === null;
    if (noPassword && username) return v('username', 'username_invalid');
    if (!noPassword && !keep && !username) return v('username', 'username_required');
    // lasciare la password com'è si può solo se server, porta e utente non cambiano
    const same = m.saved && m.passwordSet && !m.passwordUnreadable && m.host === host && m.port === b.port && (m.username ?? '') === username;
    if (!noPassword && keep) {
      if (username && !same) return fail(400, 'MAIL_PASSWORD_REQUIRED', mt('Cambiando server, porta o utente serve di nuovo la password'), { field: 'password' });
      if (username && !m.passwordSet) return v('password', 'password_invalid');
    }
    if (!mockAdminSettings.canStore) return fail(409, 'MAIL_SETTINGS_STORAGE_NOT_CONFIGURED', mt('Manca la chiave di cifratura della piattaforma: nulla è stato salvato'));
    m.saved = true;
    m.host = host;
    m.port = b.port;
    m.security = b.security;
    m.username = username || null;
    m.from = b.from.trim();
    m.replyTo = typeof b.replyTo === 'string' && b.replyTo.trim() ? b.replyTo.trim() : null;
    m.passwordSet = noPassword ? false : keep ? same && m.passwordSet : true;
    m.passwordUnreadable = false;
    m.updatedAt = new Date().toISOString();
    m.updatedBy = { id: g.user.id, name: g.user.name };
    m.lastTest = null;
    return HttpResponse.json(mailView(tid));
  }),

  http.delete(`${API}/mail-settings`, ({ request }) => {
    const g = adminSettingsGuard(request, true);
    if ('error' in g) return g.error;
    const tid = g.user.tenantId;
    const removed = mailState(tid).saved;
    resetMail(tid);
    return HttpResponse.json({ ...mailView(tid), removed });
  }),

  http.post(`${API}/mail-settings/test`, async ({ request }) => {
    const g = adminSettingsGuard(request, true);
    if ('error' in g) return g.error;
    const b = await body(request);
    if (!b.ok || Object.keys(b.value).length > 0) return fail(400, 'VALIDATION_ERROR', mt('La prova non vuole nessun campo'), { field: 'body', reason: 'shape' });
    const tid = g.user.tenantId;
    const m = mailState(tid);
    if (!m.saved || m.passwordUnreadable) return fail(409, 'MAIL_NOT_CONFIGURED', mt('Prima salva le impostazioni della posta'));
    if (!g.email) return fail(409, 'MAIL_TEST_NO_ADDRESS', mt('Il tuo accesso non ha un indirizzo e-mail'));
    const now = Date.now();
    const recent = (testTimes.get(tid) ?? []).filter((x) => now - x < WINDOW_MIN * 60_000);
    if (recent.length >= mockAdminSettings.testLimit) return fail(429, 'RATE_LIMITED', mt('Troppe prove ravvicinate'), { max: mockAdminSettings.testLimit, windowMinutes: WINDOW_MIN });
    testTimes.set(tid, [...recent, now]);
    const ok = !(m.host ?? '').startsWith('fallisce.');
    m.lastTest = { at: new Date(now).toISOString(), ok, error: ok ? null : 'EAUTH' };
    return HttpResponse.json({
      ok,
      error: ok ? null : { code: 'EAUTH', message: mt('Il server di posta non ha accettato le credenziali') },
      sentTo: g.email,
      settings: mailView(tid),
    });
  }),
];
