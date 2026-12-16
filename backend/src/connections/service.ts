/**
 * Collegamenti con altri sistemi (contratto col-0.1.0) — servizio. Versione minima: avvisi IN USCITA verso un canale
 * della chat aziendale, testo fisso senza nomi, indirizzo del canale cifrato e mai restituito, richiesta
 * dell'amministratore degli accessi approvata da un'altra persona (SoD-COL-1, punto unico `decideIntegrationAct`),
 * scollegamento a un clic (SoD-COL-4). Niente in ingresso.
 *
 * Il segreto (indirizzo completo del canale):
 * - si cifra qui (AES-256-GCM, chiave fuori dal database) e si scrive nelle sole colonne che agh_app NON può leggere;
 * - si legge solo con la funzione del database `agh_connection_secret` (che registra ogni lettura), solo per un invio o
 *   una prova, e vive in memoria per la durata della richiesta;
 * - non compare mai in una risposta, un evento, un errore o un log: a schermo solo «…dominio · …a91f».
 * Ogni cambio di stato scrive nel registro con `recordEvent` (catena delle impronte).
 */
import crypto from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { withTenant } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import { tasks } from '../db/schema.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, notFound, validationError } from '../errors.js';
import { enqueueNotification } from '../notifications/index.js';
import { activeModules, moduleLabel } from '../domain/modules.js';
import { decideIntegrationAct, pickConnectionApprover, type Decision } from '../domain/policy.js';
import { decide, registerDecisionPrecheck, registerStandaloneHandler, tenantModeOf, type EngineCtx, type TaskRow } from '../workflow/engine.js';
import { addDays, today } from '../util/dates.js';
import { now as clockNow, HOUR } from '../util/clock.js';
import { CHAT_PROVIDERS, outboundRuntime, type ChatProvider } from './config.js';
import { connectionAad, sealDestination } from './crypto.js';
import { DestinationError, validateDestination } from './destination.js';
import { ERROR_CLASS_LABEL, type ChatErrorClass, type ChatTransport, createChatTransport } from './transport.js';
import { readDestination } from './worker.js';
import {
  CHAT_EVENT_KINDS,
  EVENT_LABEL,
  PROVIDER_LABEL,
  REVOKE_CONFIRMATION,
  SECRET_NOTICE,
  STATUS_LABEL,
  TEST_TEXT,
  WHY_IT_MATTERS,
  previewText,
  whatHappensNext,
  type ChatEventKind,
  type ConnectionStatus,
} from './texts.js';
import './outbox.js';

export const MODULE = 'integrations';
export const MAX_CONNECTIONS = 5;
export const MAX_TESTS_PER_HOUR = 3;
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;

/** Colonne leggibili (mai `secret_ciphertext`/`secret_nonce`: agh_app non ha il permesso). */
const COLS = sql.raw(
  `id, code, provider, label, destination_host, secret_fingerprint, key_version, events::text[] as events, status, last_change_by, changed_by_all::text[] as changed_by_all,
   requested_by, approved_by, revoked_by, approval_task_id, last_test_ok_at, last_changed_at, last_sent_at, consecutive_failures, paused_reason, version, created_at, approved_at, revoked_at`,
);

export type ConnRow = {
  id: string; code: string; provider: ChatProvider; label: string; destination_host: string; secret_fingerprint: string | null; key_version: number;
  events: ChatEventKind[]; status: ConnectionStatus; last_change_by: string | null; changed_by_all: string[]; requested_by: string; approved_by: string | null;
  revoked_by: string | null; approval_task_id: string | null; last_test_ok_at: Date | null; last_changed_at: Date; last_sent_at: Date | null;
  consecutive_failures: number; paused_reason: ChatErrorClass | null; version: number; created_at: Date; approved_at: Date | null; revoked_at: Date | null;
};

/** `session`: accesso con e-mail e password (non la sola intestazione dimostrativa): serve per gli atti forti e per approvare. */
export type Viewer = { userId: string; role: string; isAdmin: boolean; session?: boolean };

const ROLE_TEXT: Record<string, string> = { caio: 'CAIO', compliance: 'Compliance', security: 'Security', board: 'vertice' };
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

/* ------------------------------------------------------------------ controlli comuni */

export async function isAdmin(db: Tx, userId: string): Promise<boolean> {
  return rows(await db.execute(sql`select 1 from auth_accounts where user_id = ${userId} and is_admin and disabled_at is null`)).length > 0;
}

export async function viewerOf(db: Tx, p: Principal): Promise<Viewer> {
  return { userId: p.userId, role: p.role, isAdmin: await isAdmin(db, p.userId), session: p.authMethod !== 'demo' };
}

/** Rifiuto dal punto unico: 403 nel formato comune (SoD con `details.rule`). */
export function assertAct(d: Decision): void {
  if (!d.allowed) throw new AppError(d.status ?? 403, d.code ?? 'FORBIDDEN', d.reason, d.details);
}

async function requireModule(db: Tx, tenantId: string): Promise<void> {
  if (!(await activeModules(db, tenantId)).has(MODULE)) {
    throw conflict('MODULE_INACTIVE', `Il presidio "${moduleLabel(MODULE)}" non è attivo per questa organizzazione`, { module: MODULE });
  }
}

function requireConfigured(): { key: Buffer; keyVersion: number; allowedHosts: Record<ChatProvider, string[]>; appBaseUrl: string } {
  const rt = outboundRuntime();
  if (!rt?.cfg.enabled || !rt.key) {
    throw conflict('OUTBOUND_NOT_CONFIGURED', 'L’uscita degli avvisi verso la chat non è configurata su questa installazione: chiedi a chi la gestisce', {});
  }
  return { key: rt.key, keyVersion: rt.cfg.keyVersion, allowedHosts: rt.cfg.allowedHosts, appBaseUrl: rt.cfg.appBaseUrl };
}

export async function loadConnection(db: Tx, tenantId: string, id: string, lock = false): Promise<ConnRow> {
  const [c] = rows<ConnRow>(await db.execute(sql`select ${COLS} from integration_connections where tenant_id = ${tenantId} and id = ${id} ${lock ? sql`for update` : sql``}`));
  if (!c) throw notFound('Collegamento');
  return c;
}

function checkVersion(c: ConnRow, version: number): void {
  if (c.version !== version) throw conflict('CONNECTION_STATE_CHANGED', 'Il collegamento è stato modificato nel frattempo: ricarica la pagina', { version: c.version });
}
function notRevoked(c: ConnRow): void {
  if (c.status === 'revoked') throw conflict('CONNECTION_REVOKED', 'Il collegamento è scollegato: per ricollegare serve un nuovo collegamento');
}

function checkDestination(raw: string, provider: ChatProvider, allowed: Record<ChatProvider, string[]>) {
  try {
    return validateDestination(raw, provider, allowed);
  } catch (e) {
    if (e instanceof DestinationError) {
      // mai l'indirizzo nella risposta: solo il motivo
      throw new AppError(400, 'DESTINATION_NOT_ALLOWED', DESTINATION_MESSAGE[e.reason], { reason: e.reason, field: 'destinationUrl' });
    }
    throw validationError('Indirizzo del canale non valido', { reason: 'host_not_allowed', field: 'destinationUrl' });
  }
}

const DESTINATION_MESSAGE: Record<DestinationError['reason'], string> = {
  too_long: 'L’indirizzo del canale è troppo lungo',
  not_https: 'L’indirizzo del canale deve iniziare con https://',
  userinfo: 'L’indirizzo del canale non può contenere un nome utente o una password',
  port: 'L’indirizzo del canale non può indicare una porta diversa da quella standard',
  ip_literal: 'L’indirizzo del canale deve usare un nome, non un indirizzo numerico',
  host_not_allowed: 'L’indirizzo non appartiene ai servizi di chat ammessi su questa installazione',
};

/** Annulla l'attività di approvazione aperta (cambio o scollegamento) e le righe in coda. */
async function cancelPending(db: Tx, tenantId: string, c: ConnRow, why: string): Promise<number> {
  if (c.approval_task_id) {
    await db.execute(sql`
      update tasks set status = 'cancelled', outcome = 'superseded', outcome_rationale = ${why}, completed_at = ${clockNow()}
      where tenant_id = ${tenantId} and id = ${c.approval_task_id} and status = 'open'`);
  }
  const r = await db.execute(sql`
    update outbound_deliveries set status = 'cancelled', lease_until = null
    where tenant_id = ${tenantId} and connection_id = ${c.id} and status in ('queued', 'sending') returning id`);
  return rows(r).length;
}

const appendChanger = (c: ConnRow, userId: string) => (c.changed_by_all.includes(userId) ? c.changed_by_all : [...c.changed_by_all, userId]);
const uuidArray = (ids: string[]) => sql`array[${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)}]::uuid[]`;
const textArray = (xs: string[]) => (xs.length ? sql`array[${sql.join(xs.map((x) => sql`${x}`), sql`, `)}]::text[]` : sql`'{}'::text[]`);

/* ------------------------------------------------------------------ viste */

type TaskInfo = { id: string; assignee_id: string | null; due_date: string | null; status: string; name: string | null; role: string | null };

async function approvalTasks(db: Tx, tenantId: string, ids: string[]): Promise<Map<string, TaskInfo>> {
  if (!ids.length) return new Map();
  const list = rows<TaskInfo>(
    await db.execute(sql`
      select t.id, t.assignee_id, t.due_date::text as due_date, t.status::text as status, u.name, u.role::text as role
      from tasks t left join users u on u.id = t.assignee_id and u.tenant_id = t.tenant_id
      where t.tenant_id = ${tenantId} and t.id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`),
  );
  return new Map(list.map((t) => [t.id, t]));
}

export function connectionRow(c: ConnRow, v: Viewer, task: TaskInfo | null, moduleActive: boolean) {
  const awaiting = c.status === 'awaiting_approval' && task?.status === 'open';
  const myTurn = awaiting && task?.assignee_id === v.userId;
  const revoked = c.status === 'revoked';
  // giro 23: i permessi seguono gli atti — con la sola intestazione dimostrativa gli atti forti e l'approvazione rispondono 403
  const session = v.session !== false;
  const canManage = v.isAdmin && !revoked && moduleActive && session;
  const pausedReason = c.paused_reason ? ERROR_CLASS_LABEL[c.paused_reason] : null;
  const events = c.events.map((k) => ({ key: k, label: EVENT_LABEL[k] ?? k }));
  const sentence = `${c.label} · chat aziendale (${PROVIDER_LABEL[c.provider]}) · ${STATUS_LABEL[c.status].toLowerCase()}${c.last_sent_at ? ` · ultimo avviso ${new Date(c.last_sent_at).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}` : ''}`;
  return {
    id: c.id,
    code: c.code,
    label: c.label,
    provider: c.provider,
    providerLabel: PROVIDER_LABEL[c.provider],
    destinationHint: revoked ? null : `${c.destination_host}${c.secret_fingerprint ? ` · …${c.secret_fingerprint}` : ''}`,
    events,
    status: c.status,
    statusLabel: STATUS_LABEL[c.status],
    sentence,
    lastSentAt: iso(c.last_sent_at),
    lastTestOkAt: iso(c.last_test_ok_at),
    failures: c.consecutive_failures,
    pausedReason,
    whatHappensNext: whatHappensNext(c.status, { deciderName: awaiting ? task?.name : null, deciderRole: awaiting && task?.role ? ROLE_TEXT[task.role] ?? task.role : null, due: awaiting ? task?.due_date : null, pausedReason }),
    myTurn,
    approvalTaskId: awaiting ? task!.id : null,
    version: c.version,
    createdAt: iso(c.created_at),
    approvedAt: iso(c.approved_at),
    revokedAt: iso(c.revoked_at),
    permissions: {
      canTest: canManage,
      canChangeDestination: canManage,
      canChangeEvents: canManage,
      canSubmit: canManage && c.status === 'draft',
      canDecide: myTurn && moduleActive && session,
      canResume: (v.isAdmin || v.role === 'caio') && c.status === 'paused' && moduleActive && session,
      canRevoke: !revoked && (v.isAdmin || v.role === 'caio' || v.role === 'security'),
    },
  };
}

/** Forma ridotta (Compliance, vertice): tipo, stato, avvisi. */
const reducedRow = (c: ConnRow) => ({
  id: c.id,
  code: c.code,
  label: c.label,
  provider: c.provider,
  providerLabel: PROVIDER_LABEL[c.provider],
  events: c.events.map((k) => ({ key: k, label: EVENT_LABEL[k] ?? k })),
  status: c.status,
  statusLabel: STATUS_LABEL[c.status],
});

export async function listConnections(db: Tx, p: Principal) {
  const v = await viewerOf(db, p);
  const d = await decideIntegrationAct(db, p.tenantId, p, { act: 'connection.read', isAdmin: v.isAdmin });
  assertAct(d);
  const reduced = d.details.reduced === true;
  const list = rows<ConnRow>(await db.execute(sql`select ${COLS} from integration_connections where tenant_id = ${p.tenantId} order by (status = 'revoked'), code`));
  const moduleActive = (await activeModules(db, p.tenantId)).has(MODULE);
  const rt = outboundRuntime();
  const configured = !!rt?.cfg.enabled;
  const tasksById = await approvalTasks(db, p.tenantId, list.map((c) => c.approval_task_id).filter((x): x is string => !!x));
  const items = list.map((c) => (reduced ? reducedRow(c) : connectionRow(c, v, c.approval_task_id ? tasksById.get(c.approval_task_id) ?? null : null, moduleActive)));
  const live = list.filter((c) => c.status !== 'revoked');
  const activeN = live.filter((c) => c.status === 'active').length;
  const mine = reduced ? [] : (items as ReturnType<typeof connectionRow>[]).filter((x) => x.myTurn);
  const paused = live.filter((c) => c.status === 'paused');
  const parts: string[] = [];
  if (activeN) parts.push(`${activeN} ${activeN === 1 ? 'collegamento attivo' : 'collegamenti attivi'}`);
  if (mine.length) parts.push(`${mine.length} ${mine.length === 1 ? 'aspetta' : 'aspettano'} la tua approvazione`);
  if (paused.length) parts.push(`${paused.length} in pausa`);
  const waiting = live.filter((c) => c.status === 'awaiting_approval' && c.approval_task_id && tasksById.get(c.approval_task_id)?.status === 'open');
  if (!mine.length && waiting.length) parts.push(`${waiting.length} in attesa di approvazione`);
  const headline = !moduleActive ? 'Il presidio «Collegamenti con altri sistemi» è spento: non parte nessun avviso' : parts.length ? parts.join(' · ') : 'Nessun collegamento con la chat aziendale';
  let nextAction: { key: string; label: string; connectionId: string | null } | null = null;
  // giro 23: con la sola intestazione dimostrativa nessuna azione forte è proposta (risponderebbe 403 session_required)
  if (v.session === false) nextAction = null;
  else if (mine.length) nextAction = { key: 'decide', label: 'Decidi il collegamento', connectionId: mine[0].id };
  else if (v.isAdmin && paused.length) nextAction = { key: 'check', label: 'Controlla il collegamento', connectionId: paused[0].id };
  else if (v.isAdmin && !live.length && moduleActive && configured) nextAction = { key: 'create', label: 'Collega un canale della chat', connectionId: null };
  const waitingTask = waiting[0]?.approval_task_id ? tasksById.get(waiting[0].approval_task_id) : null;
  const actor = mine.length ? 'Tocca a te' : waitingTask?.name ? `Tocca a ${waitingTask.name}` : null;
  return {
    status: { headline, actor, nextAction },
    items,
    configured,
    moduleActive,
    allowedProviders: reduced
      ? []
      : CHAT_PROVIDERS.map((pr) => ({
          provider: pr,
          label: PROVIDER_LABEL[pr],
          hostsHint: (rt?.cfg.allowedHosts[pr] ?? []).map((h) => (h.startsWith('*.') ? `…${h.slice(2)}` : h)).join(', '),
        })),
    eventOptions: CHAT_EVENT_KINDS.map((k) => ({ key: k, label: EVENT_LABEL[k], preview: previewText(k, rt?.cfg.appBaseUrl ?? '') })),
    texts: { secretNotice: SECRET_NOTICE, revokeConfirmation: REVOKE_CONFIRMATION, whyItMatters: WHY_IT_MATTERS },
    permissions: { canCreate: v.isAdmin && v.session !== false && moduleActive && configured && live.length < MAX_CONNECTIONS },
  };
}

export async function getConnection(db: Tx, p: Principal, id: string) {
  const v = await viewerOf(db, p);
  const d = await decideIntegrationAct(db, p.tenantId, p, { act: 'connection.read', isAdmin: v.isAdmin });
  assertAct(d);
  const c = await loadConnection(db, p.tenantId, id);
  if (d.details.reduced === true) return reducedRow(c);
  const moduleActive = (await activeModules(db, p.tenantId)).has(MODULE);
  const t = c.approval_task_id ? (await approvalTasks(db, p.tenantId, [c.approval_task_id])).get(c.approval_task_id) ?? null : null;
  const deliveries = rows<{ id: string; event_kind: string; text: string; link_path: string | null; status: string; attempts: number; error_class: ChatErrorClass | null; created_at: Date; sent_at: Date | null }>(
    await db.execute(sql`
      select id, event_kind, text, link_path, status, attempts, error_class, created_at, sent_at from outbound_deliveries
      where tenant_id = ${p.tenantId} and connection_id = ${c.id} order by created_at desc, id limit 50`),
  );
  return {
    ...connectionRow(c, v, t, moduleActive),
    deliveries: deliveries.map((x) => ({
      id: x.id,
      eventKind: x.event_kind,
      eventLabel: x.event_kind === 'test' ? 'Messaggio di prova' : x.event_kind === 'overflow' ? 'Riepilogo delle novità oltre il limite' : EVENT_LABEL[x.event_kind as ChatEventKind] ?? x.event_kind,
      text: x.text,
      status: x.status,
      attempts: x.attempts,
      errorClass: x.error_class,
      errorLabel: x.error_class ? ERROR_CLASS_LABEL[x.error_class] : null,
      createdAt: iso(x.created_at),
      sentAt: iso(x.sent_at),
    })),
  };
}

/* ------------------------------------------------------------------ richiesta e modifiche (amministratore) */

export type CreateInput = { provider: ChatProvider; label: string; destinationUrl: string; events: ChatEventKind[] };

export async function createConnection(db: Tx, p: Principal, input: CreateInput) {
  const v = await viewerOf(db, p);
  assertAct(await decideIntegrationAct(db, p.tenantId, p, { act: 'connection.manage', isAdmin: v.isAdmin }));
  await requireModule(db, p.tenantId);
  const rt = requireConfigured();
  const dest = checkDestination(input.destinationUrl, input.provider, rt.allowedHosts);
  // massimo 5 collegamenti non scollegati (lock per organizzazione: due richieste insieme non superano il tetto)
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'agh-connections:' + p.tenantId}))`);
  const [{ n }] = rows<{ n: number }>(await db.execute(sql`select count(*)::int as n from integration_connections where tenant_id = ${p.tenantId} and status <> 'revoked'`));
  if (n >= MAX_CONNECTIONS) throw conflict('CONNECTION_LIMIT', `Al massimo ${MAX_CONNECTIONS} collegamenti per organizzazione: scollegane uno prima di aggiungerne un altro`, { max: MAX_CONNECTIONS });
  const [{ next }] = rows<{ next: number }>(
    await db.execute(sql`select coalesce(max(substring(code from 5)::int), 0) + 1 as next from integration_connections where tenant_id = ${p.tenantId}`),
  );
  const code = `COL-${String(next).padStart(2, '0')}`;
  const id = crypto.randomUUID();
  const sealed = sealDestination(rt.key, dest.url, connectionAad(rt.keyVersion, p.tenantId, id));
  const at = clockNow();
  const events = [...new Set(input.events)];
  await db.execute(sql`
    insert into integration_connections (id, tenant_id, code, kind, provider, label, destination_host, secret_ciphertext, secret_nonce, secret_fingerprint, key_version,
      events, status, last_change_by, changed_by_all, requested_by, last_changed_at, created_at)
    values (${id}, ${p.tenantId}, ${code}, 'chat_channel', ${input.provider}, ${input.label}, ${dest.hostHint}, ${sealed.ciphertext}, ${sealed.nonce}, ${dest.fingerprint}, ${rt.keyVersion},
      ${textArray(events)}, 'draft', ${p.userId}, ${uuidArray([p.userId])}, ${p.userId}, ${at}, ${at})`);
  await recordEvent(db, p, p.tenantId, {
    action: 'integration.requested',
    entityType: 'integration_connection',
    entityId: id,
    summary: `Collegamento ${code} «${input.label}» chiesto verso un canale della chat aziendale (${PROVIDER_LABEL[input.provider]}, ${dest.hostHint})`,
    after: { code, provider: input.provider, destinationHint: dest.hostHint, fingerprint: dest.fingerprint, events, status: 'draft' },
  });
  return getConnection(db, p, id);
}

export async function replaceDestination(db: Tx, p: Principal, id: string, input: { destinationUrl: string; version: number }) {
  const v = await viewerOf(db, p);
  assertAct(await decideIntegrationAct(db, p.tenantId, p, { act: 'connection.manage', isAdmin: v.isAdmin }));
  const c = await loadConnection(db, p.tenantId, id, true);
  notRevoked(c);
  await requireModule(db, p.tenantId);
  const rt = requireConfigured();
  checkVersion(c, input.version);
  const dest = checkDestination(input.destinationUrl, c.provider, rt.allowedHosts);
  const sealed = sealDestination(rt.key, dest.url, connectionAad(rt.keyVersion, p.tenantId, c.id));
  const cancelled = await cancelPending(db, p.tenantId, c, 'Indirizzo del canale sostituito: serve una nuova approvazione');
  const at = clockNow();
  // SoD-COL-2: un indirizzo nuovo riporta in bozza (nuova prova e nuova approvazione); chi cambia non approverà
  await db.execute(sql`
    update integration_connections set secret_ciphertext = ${sealed.ciphertext}, secret_nonce = ${sealed.nonce}, secret_fingerprint = ${dest.fingerprint},
      key_version = ${rt.keyVersion}, destination_host = ${dest.hostHint}, status = 'draft', last_test_ok_at = null, approval_task_id = null,
      approved_by = null, approved_at = null, paused_reason = null, consecutive_failures = 0, last_change_by = ${p.userId},
      changed_by_all = ${uuidArray(appendChanger(c, p.userId))}, version = version + 1, last_changed_at = ${at}
    where tenant_id = ${p.tenantId} and id = ${c.id}`);
  await recordEvent(db, p, p.tenantId, {
    action: 'integration.destination_replaced',
    entityType: 'integration_connection',
    entityId: c.id,
    summary: `Collegamento ${c.code}: indirizzo del canale sostituito (impronta …${dest.fingerprint}); torna da provare e da approvare`,
    before: { status: c.status, fingerprint: c.secret_fingerprint },
    after: { status: 'draft', fingerprint: dest.fingerprint, destinationHint: dest.hostHint, cancelledDeliveries: cancelled },
  });
  return getConnection(db, p, c.id);
}

export async function changeEvents(db: Tx, p: Principal, id: string, input: { events: ChatEventKind[]; version: number }) {
  const v = await viewerOf(db, p);
  assertAct(await decideIntegrationAct(db, p.tenantId, p, { act: 'connection.manage', isAdmin: v.isAdmin }));
  const c = await loadConnection(db, p.tenantId, id, true);
  notRevoked(c);
  await requireModule(db, p.tenantId);
  requireConfigured();
  checkVersion(c, input.version);
  const next = [...new Set(input.events)];
  const added = next.filter((e) => !c.events.includes(e));
  const removed = c.events.filter((e) => !next.includes(e));
  if (!added.length && !removed.length) return getConnection(db, p, c.id);
  // SoD-COL-2: un avviso in più (o un collegamento non approvato) torna in bozza e chiede una nuova approvazione;
  // toglierne uno riduce ciò che esce e lascia lo stato com'è
  const toDraft = added.length > 0 || c.status === 'rejected';
  let cancelled = 0;
  if (toDraft) cancelled = await cancelPending(db, p.tenantId, c, 'Avvisi del collegamento cambiati: serve una nuova approvazione');
  else if (removed.length) {
    const r = await db.execute(sql`
      update outbound_deliveries set status = 'cancelled', lease_until = null
      where tenant_id = ${p.tenantId} and connection_id = ${c.id} and status = 'queued' and event_kind = any(${textArray(removed)}) returning id`);
    cancelled = rows(r).length;
  }
  const at = clockNow();
  await db.execute(sql`
    update integration_connections set events = ${textArray(next)}, last_change_by = ${p.userId}, changed_by_all = ${uuidArray(appendChanger(c, p.userId))},
      version = version + 1, last_changed_at = ${at}
      ${toDraft ? sql`, status = 'draft', approval_task_id = null, approved_by = null, approved_at = null, paused_reason = null, consecutive_failures = 0` : sql``}
    where tenant_id = ${p.tenantId} and id = ${c.id}`);
  await recordEvent(db, p, p.tenantId, {
    action: 'integration.events_changed',
    entityType: 'integration_connection',
    entityId: c.id,
    summary: `Collegamento ${c.code}: avvisi cambiati${added.length ? ` (aggiunti: ${added.map((k) => EVENT_LABEL[k]).join(', ')})` : ''}${removed.length ? ` (tolti: ${removed.map((k) => EVENT_LABEL[k]).join(', ')})` : ''}${toDraft ? '; torna da approvare' : ''}`,
    before: { events: c.events, status: c.status },
    after: { events: next, status: toDraft ? 'draft' : c.status, cancelledDeliveries: cancelled },
  });
  return getConnection(db, p, c.id);
}

/* ------------------------------------------------------------------ prova (anche per la ripresa) */

type TestPrep = { connectionId: string; code: string; deliveryId: string; url: string; host: string; provider: ChatProvider } | { connectionId: string; code: string; deliveryId: string; secretMissing: true };

async function prepareTest(db: Tx, p: Principal, c: ConnRow, key: Buffer): Promise<TestPrep> {
  const hourAgo = new Date(clockNow().getTime() - HOUR);
  const [{ n }] = rows<{ n: number }>(
    await db.execute(sql`select count(*)::int as n from outbound_deliveries where tenant_id = ${p.tenantId} and connection_id = ${c.id} and event_kind = 'test' and created_at > ${hourAgo}`),
  );
  if (n >= MAX_TESTS_PER_HOUR) throw new AppError(429, 'TEST_RATE_LIMITED', `Al massimo ${MAX_TESTS_PER_HOUR} messaggi di prova all’ora per collegamento: riprova più tardi`, { max: MAX_TESTS_PER_HOUR });
  const at = clockNow();
  const [d] = rows<{ id: string }>(
    await db.execute(sql`
      insert into outbound_deliveries (tenant_id, connection_id, event_kind, text, link_path, status, attempts, next_attempt_at, created_at)
      values (${p.tenantId}, ${c.id}, 'test', ${TEST_TEXT}, null, 'sending', 1, ${at}, ${at}) returning id`),
  );
  const url = await readDestination(db, p.tenantId, c.id, 'prova', key);
  if (!url) return { connectionId: c.id, code: c.code, deliveryId: d.id, secretMissing: true };
  return { connectionId: c.id, code: c.code, deliveryId: d.id, url, host: new URL(url).hostname, provider: c.provider };
}

async function runTest(prep: TestPrep, transport: ChatTransport): Promise<{ ok: true } | { ok: false; errorClass: ChatErrorClass }> {
  if ('secretMissing' in prep) return { ok: false, errorClass: 'secret_unavailable' };
  try {
    const r = await transport.send({ url: prep.url, host: prep.host, provider: prep.provider, text: TEST_TEXT });
    return r.ok ? { ok: true } : { ok: false, errorClass: r.errorClass };
  } catch {
    return { ok: false, errorClass: 'refused' };
  }
}

async function recordTest(db: Tx, p: Principal, prep: TestPrep, result: { ok: true } | { ok: false; errorClass: ChatErrorClass }, purpose: 'test' | 'resume'): Promise<void> {
  const at = clockNow();
  if (result.ok) {
    await db.execute(sql`update outbound_deliveries set status = 'sent', sent_at = ${at} where tenant_id = ${p.tenantId} and id = ${prep.deliveryId} and status = 'sending'`);
    await db.execute(sql`update integration_connections set last_test_ok_at = ${at} where tenant_id = ${p.tenantId} and id = ${prep.connectionId} and status <> 'revoked'`);
  } else {
    await db.execute(sql`update outbound_deliveries set status = 'failed', error_class = ${result.errorClass} where tenant_id = ${p.tenantId} and id = ${prep.deliveryId} and status = 'sending'`);
  }
  await recordEvent(db, p, p.tenantId, {
    action: 'integration.test_sent',
    entityType: 'integration_connection',
    entityId: prep.connectionId,
    summary: `Collegamento ${prep.code}: messaggio di prova${purpose === 'resume' ? ' per la ripresa' : ''} ${result.ok ? 'arrivato' : `non arrivato (${ERROR_CLASS_LABEL[result.errorClass]})`}`,
    after: { delivered: result.ok, errorClass: result.ok ? null : result.errorClass, purpose },
  });
}

/** Trasporto delle prove: quello iniettato (test) o quello della configurazione. */
let testTransport: ChatTransport | null = null;
export function setChatTransport(t: ChatTransport | null): void {
  testTransport = t;
}
export function chatTransport(): ChatTransport | null {
  if (testTransport) return testTransport;
  const rt = outboundRuntime();
  return rt ? createChatTransport(rt.cfg) : null;
}

type RunTx = <T>(fn: (tx: Tx, p: Principal) => Promise<T>) => Promise<T>;

/** Prova: transazione 1 (limite, riga, lettura del segreto) → invio fuori dal database → transazione 2 (esito). */
export async function testConnection(run: RunTx, id: string) {
  const prep = await run(async (db, p) => {
    const v = await viewerOf(db, p);
    assertAct(await decideIntegrationAct(db, p.tenantId, p, { act: 'connection.manage', isAdmin: v.isAdmin }));
    const c = await loadConnection(db, p.tenantId, id, true);
    notRevoked(c);
    await requireModule(db, p.tenantId);
    const rt = requireConfigured();
    return prepareTest(db, p, c, rt.key);
  });
  const transport = chatTransport();
  const result = transport ? await runTest(prep, transport) : ({ ok: false, errorClass: 'refused' } as const);
  await run((db, p) => recordTest(db, p, prep, result, 'test'));
  return { delivered: result.ok, errorClass: result.ok ? null : result.errorClass, errorLabel: result.ok ? null : ERROR_CLASS_LABEL[result.errorClass], text: TEST_TEXT };
}

/* ------------------------------------------------------------------ invio all'approvazione */

export async function submitConnection(db: Tx, p: Principal, id: string, input: { version: number }) {
  const v = await viewerOf(db, p);
  assertAct(await decideIntegrationAct(db, p.tenantId, p, { act: 'connection.manage', isAdmin: v.isAdmin }));
  const c = await loadConnection(db, p.tenantId, id, true);
  notRevoked(c);
  await requireModule(db, p.tenantId);
  requireConfigured();
  checkVersion(c, input.version);
  if (c.status !== 'draft') throw conflict('CONNECTION_STATE_CHANGED', 'Si chiede l’approvazione solo di un collegamento da provare (in bozza)', { status: c.status });
  const unmet = gateUnmet(c);
  if (unmet.length) throw conflict('GATE_NOT_SATISFIED', 'Prima di chiedere l’approvazione mancano dei passi', { unmet });
  const mode = await tenantModeOf(db, p.tenantId);
  const pick = await pickConnectionApprover(db, p.tenantId, { id: c.id, requestedBy: c.requested_by, changedByAll: c.changed_by_all }, mode);
  if (!pick.userId) throw conflict('NO_DECIDER', 'Non c’è nessuno che possa approvare il collegamento: chi chiede o modifica non approva', { need: pick.need, why: pick.why });
  const due = addDays(today(), 5);
  const eventsText = c.events.map((k) => EVENT_LABEL[k]).join('; ');
  const [task] = await db
    .insert(tasks)
    .values({
      tenantId: p.tenantId,
      kind: 'decision',
      category: 'integration_approval',
      module: MODULE,
      title: `Approvare il collegamento «${c.label}» verso un canale della chat aziendale`,
      summaryTitle: `Approvare il collegamento ${c.code} verso la chat aziendale`,
      contextLabel: 'Collegamenti con altri sistemi',
      consequenceIfIgnored: 'Finché non decidi, dal collegamento non parte nessun avviso.',
      facts: [
        { label: 'Avvisi che usciranno (frasi fisse, senza nomi)', value: eventsText.slice(0, 500) },
        { label: 'Destinazione', value: `${PROVIDER_LABEL[c.provider]} · ${c.destination_host}${c.secret_fingerprint ? ` · …${c.secret_fingerprint}` : ''}` },
      ],
      assigneeId: pick.userId,
      requestedBy: p.userId,
      assessedBy: c.last_change_by ?? c.requested_by,
      deciderRoles: [...pick.roles],
      dueDate: due,
      allowedActions: ['approve', 'reject'],
      subjectType: 'integration_connection',
      subjectId: c.id,
    })
    .returning({ id: tasks.id });
  await db.execute(sql`
    update integration_connections set status = 'awaiting_approval', approval_task_id = ${task.id}, version = version + 1, last_changed_at = ${clockNow()}
    where tenant_id = ${p.tenantId} and id = ${c.id}`);
  await enqueueNotification(db, p.tenantId, {
    userIds: [pick.userId],
    event: 'integration.decision_needed',
    title: `Ti si chiede di approvare il collegamento «${c.label}» verso un canale della chat aziendale. Usciranno solo ${c.events.length} ${c.events.length === 1 ? 'tipo' : 'tipi'} di avviso, senza nomi.`,
    urgent: false,
    link: { kind: 'task', id: task.id },
  });
  const [who] = rows<{ name: string; role: string }>(await db.execute(sql`select name, role::text as role from users where tenant_id = ${p.tenantId} and id = ${pick.userId}`));
  await recordEvent(db, p, p.tenantId, {
    action: 'integration.submitted',
    entityType: 'integration_connection',
    entityId: c.id,
    summary: `Collegamento ${c.code} inviato per l’approvazione a ${who?.name ?? 'una persona ammessa'}`,
    after: { status: 'awaiting_approval', taskId: task.id, deciderId: pick.userId, mode: pick.mode, roles: pick.roles },
  });
  return {
    status: 'awaiting_approval' as const,
    taskId: task.id,
    deciderName: who?.name ?? null,
    whatHappensNext: whatHappensNext('awaiting_approval', { deciderName: who?.name, deciderRole: who ? ROLE_TEXT[who.role] ?? who.role : null, due }),
  };
}

function gateUnmet(c: Pick<ConnRow, 'last_test_ok_at' | 'events'>): { key: string; label: string }[] {
  const unmet: { key: string; label: string }[] = [];
  if (!c.last_test_ok_at) unmet.push({ key: 'test_delivered', label: 'Messaggio di prova arrivato dopo l’ultimo cambio' });
  if (!c.events.length) unmet.push({ key: 'events_listed', label: 'Almeno un avviso scelto' });
  return unmet;
}

/* ------------------------------------------------------------------ decisione (SoD-COL-1) */

async function connectionOfTask(db: Tx, tenantId: string, task: TaskRow, lock: boolean): Promise<ConnRow> {
  if (task.subjectType !== 'integration_connection' || !task.subjectId) throw conflict('DECISION_CLOSED', 'L’attività non riguarda un collegamento');
  return loadConnection(db, tenantId, task.subjectId, lock);
}

/** Controllo della decisione dal punto unico, valido anche per `POST /tasks/:id/decision`. */
async function approvalAct(ctx: EngineCtx, task: Pick<TaskRow, 'id' | 'assigneeId' | 'deciderRoles'>, c: ConnRow): Promise<Decision> {
  return decideIntegrationAct(ctx.db, ctx.tenantId, ctx.actor!, {
    act: 'connection.approve',
    connection: { id: c.id, requestedBy: c.requested_by, changedByAll: c.changed_by_all },
    task: { id: task.id, assigneeId: task.assigneeId, deciderRoles: task.deciderRoles },
  });
}

registerDecisionPrecheck('integration_approval', async (ctx, task) => {
  const c = await connectionOfTask(ctx.db, ctx.tenantId, task, false);
  assertAct(await approvalAct(ctx, task, c));
});

registerStandaloneHandler('integration_approval', async (ctx, task, input) => {
  const actor = ctx.actor!;
  const c = await connectionOfTask(ctx.db, ctx.tenantId, task, true);
  if (c.status !== 'awaiting_approval' || c.approval_task_id !== task.id) throw conflict('DECISION_CLOSED', 'Il collegamento non è più in attesa di questa approvazione');
  await requireModule(ctx.db, ctx.tenantId);
  assertAct(await approvalAct(ctx, task, c));
  const at = clockNow();
  if (input.action === 'approve') {
    const unmet = gateUnmet(c);
    if (unmet.length) throw conflict('GATE_NOT_SATISFIED', 'Il collegamento non ha più i passi necessari per essere approvato', { unmet });
    await ctx.db.execute(sql`
      update integration_connections set status = 'active', approved_by = ${actor.userId}, approved_at = ${at}, consecutive_failures = 0, paused_reason = null,
        version = version + 1, last_changed_at = ${at}
      where tenant_id = ${ctx.tenantId} and id = ${c.id}`);
    await recordEvent(ctx.db, actor, ctx.tenantId, {
      action: 'integration.approved',
      entityType: 'integration_connection',
      entityId: c.id,
      summary: `Collegamento ${c.code} approvato: gli avvisi scelti partono verso il canale`,
      rationale: input.rationale,
      after: { status: 'active', taskId: task.id, events: c.events },
    });
  } else {
    await ctx.db.execute(sql`
      update integration_connections set status = 'rejected', version = version + 1, last_changed_at = ${at}
      where tenant_id = ${ctx.tenantId} and id = ${c.id}`);
    await recordEvent(ctx.db, actor, ctx.tenantId, {
      action: 'integration.rejected',
      entityType: 'integration_connection',
      entityId: c.id,
      summary: `Collegamento ${c.code} non approvato: non parte nessun avviso`,
      rationale: input.rationale,
      after: { status: 'rejected', taskId: task.id },
    });
  }
});

export class SegregationRefused extends AppError {}

export async function decideConnection(db: Tx, p: Principal, id: string, input: { decision: 'approve' | 'reject'; rationale: string }) {
  const c = await loadConnection(db, p.tenantId, id);
  const v = await viewerOf(db, p);
  assertAct(await decideIntegrationAct(db, p.tenantId, p, { act: 'connection.read', isAdmin: v.isAdmin }));
  if (c.status !== 'awaiting_approval' || !c.approval_task_id) throw conflict('DECISION_CLOSED', 'Il collegamento non è in attesa di approvazione');
  const [t] = await db.select().from(tasks).where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.id, c.approval_task_id)));
  if (!t || t.status !== 'open') throw conflict('DECISION_CLOSED', 'La decisione è già stata presa');
  const d = await decideIntegrationAct(db, p.tenantId, p, {
    act: 'connection.approve',
    connection: { id: c.id, requestedBy: c.requested_by, changedByAll: c.changed_by_all },
    task: { id: t.id, assigneeId: t.assigneeId, deciderRoles: t.deciderRoles },
  });
  if (!d.allowed) {
    if (d.code === 'SEGREGATION_OF_DUTIES') throw new SegregationRefused(403, 'SEGREGATION_OF_DUTIES', d.reason, d.details);
    assertAct(d);
  }
  await decide({ db, tenantId: p.tenantId, actor: p }, t.id, { action: input.decision, rationale: input.rationale, conditions: [] });
  const after = await loadConnection(db, p.tenantId, c.id);
  return { status: after.status, whatHappensNext: whatHappensNext(after.status) };
}

/** Rifiuto per segregazione registrato in una transazione separata (la richiesta si annulla). */
export async function recordSegregationRefused(db: Tx, p: Principal, connectionId: string, e: AppError): Promise<void> {
  await recordEvent(db, p, p.tenantId, {
    action: 'integration.segregation_refused',
    entityType: 'integration_connection',
    entityId: connectionId,
    summary: `Approvazione del collegamento respinta per separazione dei compiti: ${e.message}`.slice(0, 500),
    after: { code: e.code, rule: (e.details.rule as string | undefined) ?? null, partyReason: (e.details.partyReason as string | undefined) ?? null },
  });
}

/* ------------------------------------------------------------------ ripresa e scollegamento */

export async function resumeConnection(run: RunTx, id: string, input: { rationale: string }) {
  const prep = await run(async (db, p) => {
    const v = await viewerOf(db, p);
    assertAct(await decideIntegrationAct(db, p.tenantId, p, { act: 'connection.resume', isAdmin: v.isAdmin }));
    const c = await loadConnection(db, p.tenantId, id, true);
    notRevoked(c);
    if (c.status !== 'paused') throw conflict('CONNECTION_STATE_CHANGED', 'Si riprende solo un collegamento in pausa', { status: c.status });
    await requireModule(db, p.tenantId);
    const rt = requireConfigured();
    return prepareTest(db, p, c, rt.key);
  });
  const transport = chatTransport();
  const result = transport ? await runTest(prep, transport) : ({ ok: false, errorClass: 'refused' } as const);
  const out = await run(async (db, p) => {
    await recordTest(db, p, prep, result, 'resume');
    if (!result.ok) return null;
    const c = await loadConnection(db, p.tenantId, id, true);
    if (c.status !== 'paused') throw conflict('CONNECTION_STATE_CHANGED', 'Il collegamento non è più in pausa', { status: c.status });
    const at = clockNow();
    await db.execute(sql`
      update integration_connections set status = 'active', consecutive_failures = 0, paused_reason = null, version = version + 1, last_changed_at = ${at}
      where tenant_id = ${p.tenantId} and id = ${c.id}`);
    await recordEvent(db, p, p.tenantId, {
      action: 'integration.resumed',
      entityType: 'integration_connection',
      entityId: c.id,
      summary: `Collegamento ${c.code} ripreso dopo la pausa: la prova è arrivata`,
      rationale: input.rationale,
      after: { status: 'active' },
    });
    return { status: 'active' as const, whatHappensNext: whatHappensNext('active') };
  });
  if (!out) {
    const ec = (result as { errorClass: ChatErrorClass }).errorClass;
    throw conflict('GATE_NOT_SATISFIED', `La prova non è arrivata (${ERROR_CLASS_LABEL[ec]}): il collegamento resta in pausa`, {
      unmet: [{ key: 'test_delivered', label: 'Messaggio di prova arrivato' }],
      errorClass: ec,
    });
  }
  return out;
}

export async function revokeConnection(db: Tx, p: Principal, id: string, input: { rationale: string }) {
  const v = await viewerOf(db, p);
  assertAct(await decideIntegrationAct(db, p.tenantId, p, { act: 'connection.revoke', isAdmin: v.isAdmin }));
  const c = await loadConnection(db, p.tenantId, id, true);
  notRevoked(c);
  // C-08: nella stessa transazione segreto cancellato, coda annullata, attività di approvazione chiusa
  const cancelled = await cancelPending(db, p.tenantId, c, 'Collegamento scollegato');
  const at = clockNow();
  await db.execute(sql`
    update integration_connections set status = 'revoked', secret_ciphertext = null, secret_nonce = null, revoked_by = ${p.userId}, revoked_at = ${at},
      approval_task_id = null, version = version + 1, last_changed_at = ${at}
    where tenant_id = ${p.tenantId} and id = ${c.id}`);
  await recordEvent(db, p, p.tenantId, {
    action: 'integration.revoked',
    entityType: 'integration_connection',
    entityId: c.id,
    summary: `Collegamento ${c.code} scollegato: l’indirizzo del canale è stato cancellato${cancelled ? `, ${cancelled} ${cancelled === 1 ? 'avviso annullato' : 'avvisi annullati'}` : ''}`,
    rationale: input.rationale,
    before: { status: c.status },
    after: { status: 'revoked', cancelledDeliveries: cancelled },
  });
  return { status: 'revoked' as const, cancelledDeliveries: cancelled, whatHappensNext: whatHappensNext('revoked') };
}

/** Per i giri da riga di comando e i test: transazione legata al tenant. */
export const inTenant = <T>(db: Db, tenantId: string, fn: (tx: Tx) => Promise<T>) => withTenant(db, tenantId, fn);
