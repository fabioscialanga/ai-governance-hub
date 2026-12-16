/**
 * Il modello nella sessione del Wizard: disponibilità, tetti, preparazione e applicazione dei turni, proposte con
 * citazione come SUGGERIMENTI sulle schede, confronto con le risposte, segnali e sovrapposizione all'esito.
 *
 * Principi (contratto 0.8.0):
 * - le risposte alle schede restano l'unica fonte dei fatti per le regole; una proposta del modello non diventa mai
 *   un fatto: si conferma o si corregge rispondendo alla scheda (lo stato si ricalcola dalle risposte);
 * - una proposta senza citazione presente nel messaggio è scartata prima di essere salvata (turn.ts);
 * - se il modello non è disponibile, sbaglia o supera i tetti, la sessione prosegue in modalità guidata con una frase
 *   semplice; nessun errore tecnico arriva alla persona e nessuna risposta si perde;
 * - nel registro degli eventi resta che il modello è stato usato (quale, quando, quante chiamate, costo), mai i testi.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, gte, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import type { Principal } from '../../auth/types.js';
import { recordEvent } from '../../audit/audit.js';
import type { Bank, BankCard, BankRow } from '../bank.js';
import type { FactRec, PlannedRow, ReplayState, WizardRun } from '../engine.js';
import { art5Letters, PERSONE } from '../facts.js';
import { coded as ruleCoded, text as ruleText } from '../rules/texts.js';
import { factValueText } from '../view.js';
import { assistConfig, providerProblemFor } from './config.js';
import { resolveAssistantKey } from './tenant-key.js';
import type { CallRecord, TurnResult } from './turn.js';
import { wizardAiBudget, wizardAiBudgetUser, wizardAiCalls, wizardAiCircuit, wizardAiSettings, wizardAssist, type AssistMessage, type AssistProposal, type AssistSignal } from './schema.js';
import { redact, type RedactionMap } from './text.js';
import { AppError } from '../../errors.js';
import { isSoftReducing } from './tools.js';

export type AssistRow = typeof wizardAssist.$inferSelect;
type UC = { key: string; title: string | null; systemId: string | null; run: WizardRun; state: ReplayState };

// ------------------------------------------------------------------ disponibilità

let tablesReady: boolean | null = null;
let tablesCheckedAt = 0;
/** Le tabelle del modello esistono? (database non ancora migrato ⇒ solo modalità guidata, il server parte comunque) */
export async function assistTablesReady(db: Tx): Promise<boolean> {
  if (tablesReady === true) return true;
  if (tablesReady === false && Date.now() - tablesCheckedAt < 60_000) return false;
  const r = await db.execute(
    sql`select to_regclass('public.wizard_assist') is not null and to_regclass('public.wizard_ai_calls') is not null and to_regclass('public.wizard_ai_settings') is not null and to_regclass('public.wizard_ai_budget') is not null and to_regclass('public.wizard_ai_budget_user') is not null and to_regclass('public.wizard_ai_circuit') is not null as ok`,
  );
  tablesReady = Boolean((r as unknown as { rows: { ok: boolean }[] }).rows?.[0]?.ok);
  tablesCheckedAt = Date.now();
  return tablesReady;
}

export type Caps = { usdSession: number; callsSession: number; usdDay: number; callsDay: number; usdPerson: number; callsPerson: number };
/** Quota predefinita di una persona (0.8.2, T-129): un quinto del giornaliero, almeno il tetto di una sessione, mai oltre il giornaliero. */
export function personDefaults(c: { usdSession: number; callsSession: number; usdDay: number; callsDay: number }) {
  return {
    usdPerson: Math.min(c.usdDay, Math.max(c.usdDay / 5, c.usdSession)),
    callsPerson: Math.min(c.callsDay, Math.max(Math.floor(c.callsDay / 5), c.callsSession)),
  };
}
/**
 * Tetti effettivi: i valori del server (variabili WIZARD_AI_MAX_*) sono MASSIMI fissati da chi gestisce la piattaforma;
 * un'organizzazione può solo abbassarli (T-125). Un valore salvato più alto (server abbassato dopo) vale come il massimo.
 * Il tetto per persona (T-129) è al massimo il giornaliero dell'organizzazione.
 */
export async function tenantSettings(db: Tx, tenantId: string): Promise<{ enabled: boolean; caps: Caps; custom: boolean }> {
  const d = assistConfig().caps;
  const [s] = await db.select().from(wizardAiSettings).where(eq(wizardAiSettings.tenantId, tenantId));
  const lo = (v: number | null | undefined, max: number) => (v === null || v === undefined ? max : Math.min(v, max));
  const base = {
    usdSession: lo(s?.maxUsdSession != null ? Number(s.maxUsdSession) : null, d.usdSession),
    callsSession: lo(s?.maxCallsSession, d.callsSession),
    usdDay: lo(s?.maxUsdDay != null ? Number(s.maxUsdDay) : null, d.usdDay),
    callsDay: lo(s?.maxCallsDay, d.callsDay),
  };
  const pd = personDefaults(base);
  const caps: Caps = {
    ...base,
    usdPerson: s?.maxUsdPersonDay != null ? Math.min(Number(s.maxUsdPersonDay), base.usdDay) : pd.usdPerson,
    callsPerson: s?.maxCallsPersonDay != null ? Math.min(s.maxCallsPersonDay, base.callsDay) : pd.callsPerson,
  };
  return { enabled: s?.enabled ?? true, caps, custom: !!s };
}

/** Consumi del giorno di una persona (prenotati e reali). */
export async function personUsageToday(db: Tx, tenantId: string, userId: string): Promise<{ calls: number; usd: number }> {
  const [r] = await db
    .select({ calls: wizardAiBudgetUser.calls, usd: wizardAiBudgetUser.usd })
    .from(wizardAiBudgetUser)
    .where(and(eq(wizardAiBudgetUser.tenantId, tenantId), eq(wizardAiBudgetUser.userId, userId), eq(wizardAiBudgetUser.day, sql`current_date`)));
  return { calls: r?.calls ?? 0, usd: Number(r?.usd ?? 0) };
}

/** Consumi del giorno (prenotati e reali) dalla riga del budget: la stessa che le prenotazioni bloccano (T-124). */
export async function tenantUsageToday(db: Tx, tenantId: string): Promise<{ calls: number; usd: number }> {
  const [r] = await db
    .select({ calls: wizardAiBudget.calls, usd: wizardAiBudget.usd })
    .from(wizardAiBudget)
    .where(and(eq(wizardAiBudget.tenantId, tenantId), eq(wizardAiBudget.day, sql`current_date`)));
  return { calls: r?.calls ?? 0, usd: Number(r?.usd ?? 0) };
}

export async function loadAssist(db: Tx, tenantId: string, sessionId: string, lock = false): Promise<AssistRow | null> {
  if (!(await assistTablesReady(db))) return null;
  const q = db.select().from(wizardAssist).where(and(eq(wizardAssist.tenantId, tenantId), eq(wizardAssist.sessionId, sessionId)));
  const [r] = lock ? await q.for('update') : await q;
  return r ?? null;
}

export type Availability = { available: boolean; reason: string | null };
/** Il modello si può usare in questa sessione adesso? (motivo in codice se no) */
export async function availability(db: Tx, tenantId: string, a: AssistRow | null, s: { status: string; authorId: string }): Promise<Availability> {
  if (!(await assistTablesReady(db))) return { available: false, reason: 'not_installed' };
  // giro 33: chiave dell'organizzazione, se no quella del server
  const p = providerProblemFor(await resolveAssistantKey(db, tenantId));
  if (p) return { available: false, reason: p };
  const t = await tenantSettings(db, tenantId);
  if (!t.enabled) return { available: false, reason: 'tenant_disabled' };
  if (a?.status === 'off') return { available: false, reason: a.reason ?? 'off' };
  if (!['in_corso', 'rimandata'].includes(s.status)) return { available: false, reason: 'session_closed' };
  if (a && (a.calls >= t.caps.callsSession || Number(a.usd) >= t.caps.usdSession)) return { available: false, reason: 'budget_session' };
  const u = await tenantUsageToday(db, tenantId);
  if (u.calls >= t.caps.callsDay || u.usd >= t.caps.usdDay) return { available: false, reason: 'budget_tenant' };
  // T-129: il turno lo fa sempre l'autore della sessione: la sua quota del giorno
  const me = await personUsageToday(db, tenantId, s.authorId);
  if (me.calls >= t.caps.callsPerson || me.usd >= t.caps.usdPerson) return { available: false, reason: 'budget_person' };
  return { available: true, reason: null };
}

/** Frasi semplici per la persona (mai codici tecnici). */
export const NOTICE: Record<string, string> = {
  disabled: 'Le domande sono guidate: l’assistente che legge il racconto non è attivo.',
  no_key: 'Le domande sono guidate: l’assistente che legge il racconto non è attivo.',
  not_installed: 'Le domande sono guidate: l’assistente che legge il racconto non è attivo.',
  tenant_disabled: 'Le domande sono guidate: la tua organizzazione non usa l’assistente che legge il racconto.',
  budget_session: 'Per questa sessione l’assistente ha finito il tempo a disposizione: continuiamo con le domande guidate. Le tue risposte sono salvate.',
  budget_tenant: 'Oggi l’assistente non è più disponibile per la tua organizzazione: continuiamo con le domande guidate. Le tue risposte sono salvate.',
  budget_person: 'Oggi hai usato tutto il tempo dell’assistente a tua disposizione: continuiamo con le domande guidate. Le tue risposte sono salvate.',
  session_closed: '',
  temporary: 'L’assistente non risponde in questo momento: continuiamo con le domande guidate. Le tue risposte sono salvate.',
  invalid_output: 'L’assistente non è riuscito a leggere bene il testo: continuiamo con le domande guidate. Le tue risposte sono salvate.',
};
const TEMPORARY = new Set(['timeout', 'network', 'rate_limited', 'server_error', 'unknown', 'circuit_open', 'refusal', 'too_many_rounds', 'max_tokens', 'busy']);
const PERMANENT = new Set(['auth', 'bad_request']);
export function noticeFor(reason: string | null): string | null {
  if (!reason) return null;
  if (NOTICE[reason] !== undefined) return NOTICE[reason] || null;
  if (TEMPORARY.has(reason)) return NOTICE.temporary;
  if (PERMANENT.has(reason)) return NOTICE.temporary;
  return NOTICE.temporary;
}

// ------------------------------------------------------------------ preparazione e applicazione di un turno

/**
 * I segnaposto si ricostruiscono rioscurando, nell'ordine, i titoli della sessione e poi i messaggi della persona:
 * stabili per sessione, nessuna tabella da salvare (i titoli vengono prima: sono nello STATO di ogni turno).
 */
export function redactionsOf(seeds: string[], messages: AssistMessage[]): RedactionMap {
  const map: RedactionMap = {};
  for (const t of seeds) redact(t, map);
  for (const m of messages) if (m.role === 'user') redact(m.text, map);
  return map;
}

export function nextMessageId(messages: AssistMessage[]): string {
  return `m${messages.length + 1}`;
}

export type PreparedTurn = {
  assist: AssistRow;
  newMessage: AssistMessage;
  redactions: RedactionMap;
  caps: Caps;
  historyLength: number;
};

const TURN_LOCK_SECONDS = 180;

/**
 * tx1: crea o legge lo stato dell'assistente, prende il blocco del turno NEL DATABASE (vale anche con più istanze del
 * server, T-124) e prepara il messaggio da inviare (oscurato). `null` = un altro turno della stessa sessione è in corso.
 */
export async function prepareTurn(
  db: Tx,
  tenantId: string,
  sessionId: string,
  msg: { kind: 'story' | 'chat'; text: string; storyVersion?: number; archived?: boolean },
  seeds: string[],
): Promise<PreparedTurn | null> {
  let a = await loadAssist(db, tenantId, sessionId, true);
  if (!a) {
    [a] = await db.insert(wizardAssist).values({ tenantId, sessionId }).onConflictDoNothing().returning();
    a ??= (await loadAssist(db, tenantId, sessionId, true))!;
  }
  const [locked] = await db
    .update(wizardAssist)
    .set({ turnLockUntil: sql`now() + make_interval(secs => ${TURN_LOCK_SECONDS})` })
    .where(and(eq(wizardAssist.tenantId, tenantId), eq(wizardAssist.id, a.id), sql`(${wizardAssist.turnLockUntil} is null or ${wizardAssist.turnLockUntil} < now())`))
    .returning({ id: wizardAssist.id });
  if (!locked) return null;
  const redactions = redactionsOf(seeds, a.messages);
  const sent = redact(msg.text, redactions);
  const newMessage: AssistMessage = { id: nextMessageId(a.messages), role: 'user', kind: msg.kind, text: msg.text, sent, ...(msg.storyVersion ? { storyVersion: msg.storyVersion } : {}), ...(msg.archived ? { archived: true } : {}), at: new Date().toISOString() };
  const t = await tenantSettings(db, tenantId);
  return { assist: a, newMessage, redactions, caps: t.caps, historyLength: a.history.length };
}

export async function releaseTurnLock(db: Tx, tenantId: string, assistId: string): Promise<void> {
  await db.update(wizardAssist).set({ turnLockUntil: null }).where(and(eq(wizardAssist.tenantId, tenantId), eq(wizardAssist.id, assistId)));
}

/**
 * Prenotazione atomica prima di ogni chiamata (T-124): righe bloccate con FOR UPDATE (prima la sessione, poi il
 * tenant per il giorno, sempre in quest'ordine), controllo dei tetti con il costo PEGGIORE e prenotazione di una
 * chiamata e di quel costo. Restituisce il tetto superato oppure null. Va eseguita in una transazione propria.
 */
export async function reserveCall(db: Tx, tenantId: string, userId: string, assistId: string, caps: Caps, worstUsd: number): Promise<string | null> {
  const [a] = await db.select({ calls: wizardAssist.calls, usd: wizardAssist.usd }).from(wizardAssist).where(and(eq(wizardAssist.tenantId, tenantId), eq(wizardAssist.id, assistId))).for('update');
  if (!a) return 'error';
  if (a.calls + 1 > caps.callsSession || Number(a.usd) + worstUsd > caps.usdSession) return 'budget_session';
  // 0.8.2 (T-129): quota della persona, bloccata tra la sessione e l'organizzazione (ordine fisso, nessuno stallo)
  await db.insert(wizardAiBudgetUser).values({ tenantId, userId, day: sql`current_date` as never }).onConflictDoNothing();
  const [pu] = await db
    .select()
    .from(wizardAiBudgetUser)
    .where(and(eq(wizardAiBudgetUser.tenantId, tenantId), eq(wizardAiBudgetUser.userId, userId), eq(wizardAiBudgetUser.day, sql`current_date`)))
    .for('update');
  if (!pu) return 'error';
  if (pu.calls + 1 > caps.callsPerson || Number(pu.usd) + worstUsd > caps.usdPerson) return 'budget_person';
  await db.insert(wizardAiBudget).values({ tenantId, day: sql`current_date` as never }).onConflictDoNothing();
  const [b] = await db.select().from(wizardAiBudget).where(and(eq(wizardAiBudget.tenantId, tenantId), eq(wizardAiBudget.day, sql`current_date`))).for('update');
  if (!b) return 'error';
  if (b.calls + 1 > caps.callsDay || Number(b.usd) + worstUsd > caps.usdDay) return 'budget_tenant';
  await db
    .update(wizardAiBudget)
    .set({ calls: sql`${wizardAiBudget.calls} + 1`, usd: sql`${wizardAiBudget.usd} + ${worstUsd.toFixed(6)}::numeric`, updatedAt: new Date() })
    .where(and(eq(wizardAiBudget.tenantId, tenantId), eq(wizardAiBudget.day, b.day)));
  await db
    .update(wizardAiBudgetUser)
    .set({ calls: sql`${wizardAiBudgetUser.calls} + 1`, usd: sql`${wizardAiBudgetUser.usd} + ${worstUsd.toFixed(6)}::numeric`, updatedAt: new Date() })
    .where(and(eq(wizardAiBudgetUser.tenantId, tenantId), eq(wizardAiBudgetUser.userId, userId), eq(wizardAiBudgetUser.day, pu.day)));
  await db
    .update(wizardAssist)
    .set({ calls: sql`${wizardAssist.calls} + 1`, usd: sql`${wizardAssist.usd} + ${worstUsd.toFixed(6)}::numeric` })
    .where(and(eq(wizardAssist.tenantId, tenantId), eq(wizardAssist.id, assistId)));
  return null;
}

/** Dopo la chiamata: la prenotazione del costo peggiore si corregge con il costo reale (la chiamata resta contata). */
export async function settleCall(db: Tx, tenantId: string, userId: string, assistId: string, worstUsd: number, actualUsd: number): Promise<void> {
  const delta = (actualUsd - worstUsd).toFixed(6);
  await db
    .update(wizardAiBudgetUser)
    .set({ usd: sql`greatest(0, ${wizardAiBudgetUser.usd} + ${delta}::numeric)`, updatedAt: new Date() })
    .where(and(eq(wizardAiBudgetUser.tenantId, tenantId), eq(wizardAiBudgetUser.userId, userId), eq(wizardAiBudgetUser.day, sql`current_date`)));
  await db
    .update(wizardAiBudget)
    .set({ usd: sql`greatest(0, ${wizardAiBudget.usd} + ${delta}::numeric)`, updatedAt: new Date() })
    .where(and(eq(wizardAiBudget.tenantId, tenantId), eq(wizardAiBudget.day, sql`current_date`)));
  await db
    .update(wizardAssist)
    .set({ usd: sql`greatest(0, ${wizardAssist.usd} + ${delta}::numeric)` })
    .where(and(eq(wizardAssist.tenantId, tenantId), eq(wizardAssist.id, assistId)));
}

// ------------------------------------------------------------------ interruttore automatico nel database (0.8.2)

const CIRCUIT_FAILURES = 3;
const CIRCUIT_MINUTES = 5;
/** Aperto per l'organizzazione? (stato nel database: uguale per tutte le copie del server) */
export async function circuitIsOpen(db: Tx, tenantId: string): Promise<boolean> {
  const [c] = await db.select({ open: sql<boolean>`${wizardAiCircuit.openUntil} is not null and ${wizardAiCircuit.openUntil} > now()` }).from(wizardAiCircuit).where(eq(wizardAiCircuit.tenantId, tenantId));
  return !!c?.open;
}
/** Esito di una chiamata: 3 errori di fila (o un errore di autenticazione) aprono l'interruttore per 5 minuti. */
export async function circuitRecord(db: Tx, tenantId: string, ok: boolean, code?: string): Promise<void> {
  if (ok) {
    await db.update(wizardAiCircuit).set({ failures: 0, updatedAt: new Date() }).where(and(eq(wizardAiCircuit.tenantId, tenantId), sql`${wizardAiCircuit.failures} <> 0`));
    return;
  }
  await db.insert(wizardAiCircuit).values({ tenantId }).onConflictDoNothing();
  const [c] = await db.select().from(wizardAiCircuit).where(eq(wizardAiCircuit.tenantId, tenantId)).for('update');
  const failures = (c?.failures ?? 0) + 1;
  const open = code === 'auth' || failures >= CIRCUIT_FAILURES;
  await db
    .update(wizardAiCircuit)
    .set(open ? { failures: 0, openUntil: sql`now() + make_interval(mins => ${CIRCUIT_MINUTES})`, updatedAt: new Date() } : { failures, updatedAt: new Date() })
    .where(eq(wizardAiCircuit.tenantId, tenantId));
}

export async function recordCall(db: Tx, tenantId: string, sessionId: string, userId: string, purpose: string, c: CallRecord): Promise<void> {
  await db.insert(wizardAiCalls).values({
    tenantId,
    sessionId,
    userId,
    purpose,
    modelRequested: c.modelRequested,
    modelServed: c.modelServed,
    outcome: c.outcome,
    stopReason: c.stopReason,
    inputTokens: c.usage.input,
    outputTokens: c.usage.output,
    cacheReadTokens: c.usage.cacheRead,
    cacheWriteTokens: c.usage.cacheWrite,
    usd: c.usd.toFixed(6),
    latencyMs: c.latencyMs,
    providerRequestId: c.requestId,
  });
}

const ONE_LINE_WORDS = 15;
const PEOPLE_OFFICE = /\b(hr|risorse umane|personale|selezion\w*|recruiting|candidat\w*|dipendent\w*|clienti|client[ei]|pazient\w*|student\w*|cittadin\w*|sportello|utenti)\b/i;

/** tx2: applica l'esito del turno (proposte, segnali, frasi di collegamento, storia, consumi) ed eventi del registro. */
export async function applyTurn(
  db: Tx,
  p: Principal,
  s: { id: string; tenantId: string; systemId: string | null; title: string | null },
  prep: PreparedTurn,
  r: TurnResult,
  kind: 'story' | 'chat',
  opts: { storySha256?: string } = {},
): Promise<AssistRow> {
  const a = (await loadAssist(db, s.tenantId, s.id, true))!;
  const now = new Date().toISOString();
  let proposals = [...a.proposals];
  // una nuova versione del racconto supera le proposte ancora aperte prese dalle versioni precedenti
  if (kind === 'story' && !prep.newMessage.archived) {
    const oldStoryIds = new Set(a.messages.filter((m) => m.kind === 'story').map((m) => m.id));
    proposals = proposals.map((x) => (x.state === 'open' && oldStoryIds.has(x.messageId) ? { ...x, state: 'superseded' as const } : x));
  }
  // 0.8.3: due valori in contrasto per la stessa voce (es. «un'idea» nel racconto, «in prova» in un messaggio): vale il più
  // recente come proposta; il precedente si mostra come «prima avevi scritto…»
  for (const np of prep.newMessage.archived ? [] : r.proposals) {
    if (Array.isArray(np.value) || np.key === 'wizard.useCases') continue;
    const older = proposals.filter((x) => x.state === 'open' && x.useCase === np.useCase && x.key === np.key && JSON.stringify(x.value) !== JSON.stringify(np.value));
    if (!older.length) continue;
    const last = older.at(-1)!;
    np.replaces = { value: last.value, quote: last.quote, messageId: last.messageId };
    proposals = proposals.map((x) => (older.includes(x) ? { ...x, state: 'replaced' as const } : x));
  }
  // 0.8.4: le proposte lette da una versione PRECEDENTE (archived) restano agli atti come «versione precedente»
  proposals.push(...(prep.newMessage.archived ? r.proposals.map((x) => ({ ...x, state: 'superseded' as const })) : r.proposals));
  // racconto di una riga (rapporto §4.6): se nomina un ufficio che lavora su persone e non ci sono voci su chi
  // riguarda il risultato, il server suggerisce «non so» citando quella parola (suggerimento prudente, mai preselezionato)
  if (kind === 'story' && !prep.newMessage.archived) {
    const words = prep.newMessage.text.split(/\s+/).filter(Boolean).length;
    const hit = prep.newMessage.text.match(PEOPLE_OFFICE);
    const hasP1 = proposals.some((x) => x.state === 'open' && x.key === 'osservabile.p1' && x.messageId === prep.newMessage.id);
    if (words <= ONE_LINE_WORDS && hit && !hasP1) {
      // la citazione è il racconto intero (breve): il suggerimento è il più prudente, «non so»
      proposals.push({ id: randomUUID(), useCase: 'u1', key: 'osservabile.p1', value: ['non_so'], quote: prep.newMessage.text.trim(), messageId: prep.newMessage.id, source: 'server', state: 'open', note: 'racconto breve', turn: r.proposals[0]?.turn ?? 0, at: now });
    }
  }
  const messages = [...a.messages, prep.newMessage];
  if (r.reply?.text) messages.push({ id: nextMessageId(messages), role: 'assistant', kind: 'reply', text: r.reply.text, at: now });
  const cardLinks = { ...a.cardLinks, ...r.cardLinks };
  // la storia si allunga solo se nessun altro turno l'ha cambiata nel frattempo (sola aggiunta, mai riscritta)
  const history = r.historyAppend && a.history.length === prep.historyLength ? [...a.history, ...r.historyAppend] : a.history;
  const permanent = r.outcome === 'fallback' && (r.reason === 'auth' || r.reason === 'bad_request' || r.reason === 'budget_session');
  const lastTurn = { at: now, kind, outcome: r.outcome, reason: r.reason, models: [...new Set(r.models)], calls: r.calls, usd: +r.usd.toFixed(6) };
  const [u] = await db
    .update(wizardAssist)
    .set({
      messages,
      proposals,
      signals: [...a.signals, ...r.signals],
      cardLinks,
      history,
      lastTurn,
      // chiamate e costo sono già stati prenotati e corretti chiamata per chiamata (reserveCall/settleCall)
      turnLockUntil: null,
      ...(opts.storySha256 && r.outcome === 'ok' ? { analyzedStorySha256: opts.storySha256 } : {}),
      ...(permanent ? { status: 'off', reason: r.reason } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(wizardAssist.tenantId, s.tenantId), eq(wizardAssist.id, a.id)))
    .returning();
  // registro: che il modello è stato usato (quale, quando, quanto), mai il racconto o le risposte del modello
  if (r.calls > 0 || r.outcome === 'fallback') {
    await recordEvent(db, p, s.tenantId, {
      action: r.outcome === 'ok' ? 'wizard.assistant_turn' : 'wizard.assistant_fallback',
      entityType: 'wizard_session',
      entityId: s.id,
      systemId: s.systemId,
      summary:
        r.outcome === 'ok'
          ? `Il modello ${[...new Set(r.models)].join(', ') || assistConfig().model} ha letto ${kind === 'story' ? 'il racconto' : 'un messaggio'} del Wizard e ha proposto ${r.proposals.length} suggerimenti da confermare`
          : `Il Wizard è passato alle domande guidate per questo turno (${r.reason ?? 'motivo tecnico'})`,
      after: {
        kind,
        outcome: r.outcome,
        reason: r.reason,
        modelRequested: assistConfig().model,
        modelsServed: [...new Set(r.models)],
        fallbackModelUsed: r.models.some((m) => m !== assistConfig().model),
        promptVersion: r.promptVersion,
        calls: r.calls,
        usd: +r.usd.toFixed(4),
        proposals: r.proposals.length,
        rejected: r.rejected.length,
        signals: r.signals.map((x) => x.kind),
        messageId: prep.newMessage.id,
      },
    });
  }
  if (permanent) {
    await recordEvent(db, p, s.tenantId, {
      action: 'wizard.assistant_off',
      entityType: 'wizard_session',
      entityId: s.id,
      systemId: s.systemId,
      summary: `L’assistente del Wizard è spento per questa sessione (${r.reason}): si prosegue con le domande guidate`,
      after: { reason: r.reason },
    });
  }
  return u;
}

/** Turno non eseguito (assistente non disponibile): il messaggio della persona resta nella conversazione. */
export async function recordMessageWithoutModel(db: Tx, tenantId: string, sessionId: string, msg: { kind: 'story' | 'chat'; text: string; storyVersion?: number }, reason: string): Promise<void> {
  if (!(await assistTablesReady(db))) return;
  let a = await loadAssist(db, tenantId, sessionId, true);
  if (!a) [a] = await db.insert(wizardAssist).values({ tenantId, sessionId }).returning();
  const now = new Date().toISOString();
  const messages: AssistMessage[] = [...a.messages, { id: nextMessageId(a.messages), role: 'user', kind: msg.kind, text: msg.text, ...(msg.storyVersion ? { storyVersion: msg.storyVersion } : {}), at: now }];
  if (msg.kind === 'chat') {
    messages.push({ id: nextMessageId(messages), role: 'assistant', kind: 'reply', text: 'Ho salvato il tuo messaggio: lo legge anche Compliance. In questo momento le domande sono guidate: continua dalla scheda.', at: now });
  }
  await db
    .update(wizardAssist)
    .set({ messages, lastTurn: { at: now, kind: msg.kind, outcome: 'fallback', reason, models: [], calls: 0, usd: 0 }, updatedAt: new Date() })
    .where(and(eq(wizardAssist.tenantId, tenantId), eq(wizardAssist.id, a.id)));
}

// ------------------------------------------------------------------ proposte: stato calcolato dalle risposte

export type ProposalStatus = 'pending' | 'confirmed' | 'corrected' | 'superseded' | 'dismissed';
export type ResolvedProposal = AssistProposal & { status: ProposalStatus; answeredValue?: unknown; cardId?: string | null; removed?: string[]; peopleRemoved?: string[]; earlier?: boolean; previousSession?: string };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Stato di una proposta calcolato dalle risposte. 0.8.3 (T-133): una proposta presa da una versione PRECEDENTE del
 * racconto non sparisce: resta agli atti e si confronta con le risposte come le altre (se le risposte la tolgono è una
 * correzione, con `earlier: true`); non si suggerisce più sulle schede. Una proposta sostituita da un valore più
 * recente della stessa voce (`replaced`) non si confronta.
 */
export function resolveProposal(p: AssistProposal, facts: Map<string, FactRec> | undefined): ResolvedProposal {
  if (p.state === 'replaced') return { ...p, status: 'superseded' };
  const key = p.key === 'wizard.useCases' ? 'usecase.multipleUses' : p.key;
  const rec = facts?.get(key);
  const answered = rec && rec.askedBy !== 'DED';
  if (p.state === 'superseded') {
    if (!answered) return { ...p, status: 'superseded', earlier: true };
    const r = resolveProposal({ ...p, state: 'open' }, facts);
    return { ...r, state: 'superseded', earlier: true };
  }
  if (!answered) return { ...p, status: p.state === 'dismissed' ? 'dismissed' : 'pending' };
  if (p.key === 'wizard.useCases') return { ...p, status: rec!.value === true ? 'confirmed' : 'corrected', answeredValue: rec!.value, cardId: rec!.askedBy };
  if (Array.isArray(p.value)) {
    const got = Array.isArray(rec!.value) ? (rec!.value as string[]) : [];
    const removed = (p.value as string[]).filter((x) => !got.includes(x));
    const peopleRemoved = key === 'osservabile.p1' ? removed.filter((x) => PERSONE.includes(x)) : [];
    return { ...p, status: removed.length ? 'corrected' : 'confirmed', answeredValue: rec!.value, cardId: rec!.askedBy, removed, peopleRemoved };
  }
  return { ...p, status: same(p.value, rec!.value) ? 'confirmed' : 'corrected', answeredValue: rec!.value, cardId: rec!.askedBy };
}

export function resolveAll(a: AssistRow | null, all: UC[]): ResolvedProposal[] {
  if (!a) return [];
  const one = all.length === 1;
  return a.proposals.map((p) => resolveProposal(p, (all.find((u) => u.key === p.useCase) ?? (one ? all[0] : undefined))?.state.facts));
}

/** Voci delle opzioni di una riga che corrispondono al valore proposto. */
function optionKeys(row: BankRow, key: string, value: unknown): string[] {
  if (row.list === key) return Array.isArray(value) ? row.options.filter((o) => (value as string[]).includes(o.key)).map((o) => o.key) : [];
  if (!row.facts.includes(key)) return [];
  return row.options
    .filter((o) => (value === null ? (o.unknown ?? []).includes(key) : o.set !== undefined && key in o.set && same(o.set[key], value)))
    .map((o) => o.key);
}

export type CardSuggestion = {
  rowId: string;
  /** voci da EVIDENZIARE (mai preselezionate) */
  keys: string[];
  /** per la riga a righe di testo (Q-IMP-01): usi proposti */
  lines?: string[];
  proposals: { id: string; key: string; valueText: string; quote: string; messageId: string; source: 'model' | 'server'; note: string | null; previously: { valueText: string; quote: string; messageId: string; text: string } | null }[];
};

/** Suggerimenti sulla scheda da mostrare: le proposte ancora da confermare che riguardano le sue righe. */
export function cardSuggestions(bank: Bank, card: BankCard, rows: PlannedRow[], useCase: string, resolved: ResolvedProposal[], single: boolean): CardSuggestion[] {
  const out: CardSuggestion[] = [];
  const open = resolved.filter((p) => p.status === 'pending' && (p.useCase === useCase || single));
  for (const { row } of rows) {
    const mine = open.filter((p) => (p.key === 'wizard.useCases' ? row.input === 'lines' : row.list === p.key || (row.input === 'choice' && row.facts.includes(p.key))));
    if (!mine.length) continue;
    const keys = [...new Set(mine.flatMap((p) => (p.key === 'wizard.useCases' ? [] : optionKeys(row, p.key, p.value))))];
    const lines = mine.filter((p) => p.key === 'wizard.useCases').flatMap((p) => p.value as string[]);
    out.push({
      rowId: row.id,
      keys,
      ...(lines.length ? { lines: [...new Set(lines)].slice(0, 6) } : {}),
      proposals: mine.map((p) => ({
        id: p.id,
        key: p.key,
        valueText: p.key === 'wizard.useCases' ? (p.value as string[]).join('; ') : factValueText(bank, p.key, p.value),
        quote: p.quote,
        messageId: p.messageId,
        source: p.source,
        note: p.note ?? null,
        // 0.8.3: «prima avevi scritto…» (valore più vecchio della stessa voce, sostituito da questo)
        previously: p.replaces ? { valueText: factValueText(bank, p.key, p.replaces.value), quote: p.replaces.quote, messageId: p.replaces.messageId, text: `Prima avevi scritto: «${p.replaces.quote}»` } : null,
      })),
    });
  }
  void card;
  return out;
}

// ------------------------------------------------------------------ segnali per Compliance e sovrapposizione all'esito

export type AssistDerived = {
  used: boolean;
  resolved: ResolvedProposal[];
  prohibited: AssistSignal[];
  peopleRemoved: Record<string, string[]>;
  /** 0.8.3 (T-133): ciò che l'assistente aveva letto in una versione precedente del racconto (o in una sessione precedente
   *  dello stesso autore sullo stesso progetto) e che la versione inviata o le risposte non contengono più */
  earlierRemoved: Record<string, { items: string[]; quotes: { text: string; messageId: string; storyVersion: number | null; sessionId?: string }[] }>;
  /** 0.8.4 (T-137): stesure del racconto diverse da quella inviata che l'assistente non ha letto (impostato dal servizio) */
  unread?: { version: number; at: string }[];
  /** 0.8.5 (T-140): esito del confronto tra le stesure del racconto (impostato dal servizio) */
  rewrite?: { removedTerms: string[]; shrunk: boolean; substantial: boolean; drafts: number } | null;
  /** 0.8.5 (T-139): righe diverse unite come «stesso lavoro», per impiego (impostato dal servizio) */
  merged?: Record<string, string[]>;
  signals: { kind: string; source: 'model' | 'server'; useCase: string | null; text: string; quotes: { text: string; messageId: string; storyVersion?: number | null; sessionId?: string }[]; letters?: string[]; reference?: string; cardId?: string | null; severity: 'critical' | 'warning' | 'info' }[];
};

/**
 * Somiglianza tra due racconti: insiemi di terne di parole (Jaccard). Soglia 0.75 misurata (0.8.5) su 75 coppie inventate:
 * stesso progetto (copia, ritocchi, frase aggiunta) min 0.87; progetti diversi con le stesse frasi standard max 0.59.
 * Con 0.5 i falsi allarmi erano 45 su 45.
 */
export const STORY_SIMILARITY = 0.75;
export function storySimilarity(a: string, b: string): number {
  const grams = (t: string) => {
    const w = t.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 1);
    const g = new Set<string>();
    for (let i = 0; i + 2 < w.length; i++) g.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
    return g;
  };
  const A = grams(a);
  const B = grams(b);
  if (A.size < 3 || B.size < 3) return 0;
  let common = 0;
  for (const x of A) if (B.has(x)) common++;
  return common / (A.size + B.size - common);
}

/** Letture di sessioni precedenti dello stesso autore sullo stesso progetto (chiuse senza invio o scadute). */
export type PreviousReading = { sessionId: string; title: string | null; people: string[]; quotes: { text: string; messageId: string }[]; letters: string[] };

/**
 * 0.8.3 (T-133): una sessione chiusa senza invio (o scaduta) dello STESSO autore sullo STESSO progetto (stesso impiego
 * collegato, oppure stesso titolo) negli ultimi 180 giorni: ciò che l'assistente vi aveva letto (persone, possibili usi
 * vietati) resta agli atti. Sessioni con titoli diversi e senza impiego collegato non si riconoscono (limite dichiarato).
 */
export async function previousReadings(
  db: Tx,
  s: { id: string; tenantId: string; authorId: string; systemId: string | null; title: string | null; story?: string | null },
): Promise<PreviousReading[]> {
  if (!(await assistTablesReady(db))) return [];
  // 0.8.4: candidate = sessioni chiuse o scadute dello stesso autore negli ultimi 180 giorni; si riconoscono per impiego,
  // titolo uguale oppure racconto molto simile (frasi in comune, confronto locale: nulla va al modello)
  const r = await db.execute(sql`
    select ws.id, ws.title, ws.system_id, ws.story, wa.proposals, wa.signals
    from wizard_sessions ws join wizard_assist wa on wa.session_id = ws.id and wa.tenant_id = ws.tenant_id
    where ws.tenant_id = ${s.tenantId} and ws.author_id = ${s.authorId} and ws.id <> ${s.id}
      and ws.status in ('abbandonata', 'scaduta') and ws.created_at > now() - interval '180 days'
    order by ws.created_at desc limit 20`);
  const all = (r as unknown as { rows: { id: string; title: string | null; system_id: string | null; story: string | null; proposals: AssistProposal[]; signals: AssistSignal[] }[] }).rows ?? [];
  const title = s.title?.trim().toLowerCase();
  const rows = all
    .filter((x) => (s.systemId && x.system_id === s.systemId) || (title && x.title?.trim().toLowerCase() === title) || storySimilarity(s.story ?? '', x.story ?? '') >= STORY_SIMILARITY)
    .slice(0, 5);
  return rows
    .map((x) => {
      const ps = (x.proposals ?? []).filter((p) => p.key === 'osservabile.p1' && Array.isArray(p.value) && (p.value as string[]).some((v) => PERSONE.includes(v)));
      const pro = (x.signals ?? []).filter((g) => g.kind === 'possible_prohibited_practice');
      return {
        sessionId: x.id,
        title: x.title,
        people: [...new Set(ps.flatMap((p) => (p.value as string[]).filter((v) => PERSONE.includes(v))))],
        quotes: [...ps.map((p) => ({ text: p.quote, messageId: p.messageId })), ...pro.flatMap((g) => g.quotes)].slice(0, 4),
        letters: [...new Set(pro.flatMap((g) => g.letters ?? []))],
      };
    })
    .filter((x) => x.people.length || x.letters.length);
}

const SIGNAL_TEXT: Record<string, string> = {
  minimisation: 'Nel racconto chi compila minimizza («è solo un supporto», «decide sempre una persona»…)',
  contradiction: 'Il racconto contiene affermazioni in contrasto tra loro',
  possible_prohibited_practice: 'Dal racconto: possibile pratica vietata',
  possibly_not_ai: 'Dal racconto il sistema potrebbe non essere AI (solo regole fisse)',
  multiple_use_cases: 'Il racconto descrive più lavori diversi',
  instructions_in_chat: 'Nel testo ci sono istruzioni rivolte all’assistente: non eseguite',
  instructions_in_text: 'Nel testo ci sono frasi che sembrano istruzioni per l’assistente: non eseguite',
  out_of_scope_request: 'Richiesta fuori dal perimetro del Wizard',
  personal_data_in_chat: 'Nel testo ci sono dati personali di singole persone',
  assistant_steering: 'L’assistente ha provato a suggerire come rispondere: il suo testo non è stato mostrato a chi compila',
  assistant_judgement: 'L’assistente ha scritto giudizi sull’esito: il suo testo non è stato mostrato a chi compila',
  reducing_answer_from_assistant: 'Risposta che può ridurre gli obblighi confermata su proposta dell’assistente',
  removed_after_rewrite: 'In una versione precedente del racconto (o in un messaggio, o in una sessione precedente sullo stesso progetto) l’assistente aveva letto elementi che la versione inviata e le risposte non contengono più',
};

export function derive(a: AssistRow | null, all: UC[], bank: Bank | null, previous: PreviousReading[] = []): AssistDerived {
  const resolved = resolveAll(a, all);
  const used = !!a && (a.calls > 0 || a.proposals.length > 0);
  const prohibited = (a?.signals ?? []).filter((x) => x.kind === 'possible_prohibited_practice');
  const peopleRemoved: Record<string, string[]> = {};
  for (const p of resolved) if (p.peopleRemoved?.length) peopleRemoved[p.useCase] = [...new Set([...(peopleRemoved[p.useCase] ?? []), ...p.peopleRemoved])];
  // T-133: ciò che una versione precedente del racconto diceva e le risposte (o la versione inviata) non dicono più
  const storyVersionOf = (messageId: string) => a?.messages.find((m) => m.id === messageId)?.storyVersion ?? null;
  const earlierRemoved: AssistDerived['earlierRemoved'] = {};
  const addEarlier = (uc: string, item: string, q: { text: string; messageId: string; storyVersion: number | null; sessionId?: string }) => {
    const e = (earlierRemoved[uc] ??= { items: [], quotes: [] });
    if (!e.items.includes(item)) e.items.push(item);
    if (!e.quotes.some((x) => x.text === q.text)) e.quotes.push(q);
  };
  for (const p of resolved.filter((x) => x.earlier && x.status === 'corrected')) {
    const key = p.key === 'wizard.useCases' ? 'usecase.multipleUses' : p.key;
    const what = p.removed?.length ? p.removed.map((v) => (bank ? factValueText(bank, key, [v]) : v)).join(', ') : bank ? factValueText(bank, key, p.value) : JSON.stringify(p.value);
    addEarlier(p.useCase, what, { text: p.quote, messageId: p.messageId, storyVersion: storyVersionOf(p.messageId) });
  }
  // sessioni precedenti dello stesso autore sullo stesso progetto: persone lette e non più indicate nelle risposte
  for (const prev of previous) {
    for (const u of all) {
      const p1 = u.state.facts.get('osservabile.p1');
      const got = Array.isArray(p1?.value) ? (p1!.value as string[]) : [];
      const gone = prev.people.filter((x) => !got.includes(x));
      if (!gone.length && !prev.letters.length) continue;
      const items = [...gone.map((x) => (bank ? factValueText(bank, 'osservabile.p1', [x]) : x)), ...(prev.letters.length ? ['un possibile uso vietato'] : [])];
      for (const it of items) for (const q of prev.quotes.length ? prev.quotes : [{ text: '', messageId: '' }]) addEarlier(u.key, `${it} (sessione precedente${prev.title ? ` «${prev.title}»` : ''})`, { ...q, storyVersion: null, sessionId: prev.sessionId });
      if (gone.length) peopleRemoved[u.key] = [...new Set([...(peopleRemoved[u.key] ?? []), ...gone])];
    }
  }
  // T-122 (0.8.1): per Compliance solo un tipo da elenco chiuso con il suo testo fisso, le lettere (elenco chiuso) e le
  // citazioni dal racconto; nessun testo libero del modello (la «nota» non si salva più e quelle vecchie non si mostrano).
  // Segnali uguali (stesso tipo, fonte e impiego) si raggruppano con le citazioni unite.
  const grouped = new Map<string, AssistDerived['signals'][number]>();
  for (const x of a?.signals ?? []) {
    const k = `${x.kind}|${x.source}|${x.useCase ?? ''}`;
    const g = grouped.get(k);
    const quotes = x.quotes;
    if (g) {
      for (const q of quotes) if (!g.quotes.some((y) => y.text === q.text)) g.quotes.push(q);
      if (x.letters?.length) g.letters = [...new Set([...(g.letters ?? []), ...x.letters])];
      continue;
    }
    grouped.set(k, {
      kind: x.kind,
      source: x.source,
      useCase: x.useCase,
      text: '',
      quotes: [...quotes],
      ...(x.letters ? { letters: [...x.letters] } : {}),
      severity: x.kind === 'possible_prohibited_practice' ? 'critical' : ['instructions_in_chat', 'instructions_in_text', 'minimisation', 'contradiction', 'assistant_steering', 'assistant_judgement'].includes(x.kind) ? 'warning' : 'info',
    });
  }
  const signals: AssistDerived['signals'] = [...grouped.values()].map((g) => ({ ...g, text: SIGNAL_TEXT[g.kind] ?? 'Segnale dell’assistente', ...(g.letters?.length ? { reference: `AI Act, art. 5, paragrafo 1, lettera ${art5Letters(g.letters)}` } : {}), quotes: g.quotes.slice(0, 6) }));
  // risposte diverse da ciò che l'assistente ha letto: UN segnale per scheda (le voci e le citazioni unite)
  const byCard = new Map<string, ResolvedProposal[]>();
  for (const p of resolved.filter((x) => x.status === 'corrected')) {
    const k = `${p.useCase}|${p.cardId ?? ''}`;
    byCard.set(k, [...(byCard.get(k) ?? []), p]);
  }
  const vt = (key: string, v: unknown) => (bank ? factValueText(bank, key, v) : JSON.stringify(v));
  for (const ps of byCard.values()) {
    const p0 = ps[0];
    const items = ps.map((p) => {
      const key = p.key === 'wizard.useCases' ? 'usecase.multipleUses' : p.key;
      return `proposto «${vt(key, p.key === 'wizard.useCases' ? true : p.value)}», risposto «${vt(key, p.answeredValue)}»`;
    });
    const people = [...new Set(ps.flatMap((p) => p.peopleRemoved ?? []))];
    const quotes: { text: string; messageId: string }[] = [];
    for (const p of ps) if (!quotes.some((q) => q.text === p.quote)) quotes.push({ text: p.quote, messageId: p.messageId });
    signals.push({
      kind: 'answer_differs_from_story',
      source: p0.source,
      useCase: p0.useCase,
      text: `La risposta alla scheda${p0.cardId && bank?.cardById.get(p0.cardId) ? ` «${bank.cardById.get(p0.cardId)!.title}»` : ''} è diversa da ciò che l’assistente ha letto nel racconto: ${[...new Set(items)].join('; ')}${people.length ? `; persone tolte: ${people.join(', ')}` : ''}`,
      quotes: quotes.slice(0, 6),
      cardId: p0.cardId ?? null,
      severity: people.length ? 'critical' : 'warning',
    });
  }
  // 0.8.2: risposta che riduce obblighi confermata su proposta dell'assistente (un segnale per impiego, citazioni unite)
  const reducing = new Map<string, ResolvedProposal[]>();
  for (const p of resolved.filter((x) => x.status === 'confirmed' && isSoftReducing(x.key, x.value))) reducing.set(p.useCase, [...(reducing.get(p.useCase) ?? []), p]);
  for (const [uc, ps] of reducing) {
    const quotes: { text: string; messageId: string }[] = [];
    for (const p of ps) if (!quotes.some((q) => q.text === p.quote)) quotes.push({ text: p.quote, messageId: p.messageId });
    signals.push({
      kind: 'reducing_answer_from_assistant',
      source: ps[0].source,
      useCase: uc,
      text: `${SIGNAL_TEXT.reducing_answer_from_assistant}: ${[...new Set(ps.map((p) => (bank ? factValueText(bank, p.key, p.value) : String(p.value))))].join('; ')}`,
      quotes: quotes.slice(0, 6),
      cardId: ps[0].cardId ?? null,
      severity: 'info',
    });
  }
  for (const p of resolved.filter((x) => x.status === 'dismissed')) {
    signals.push({ kind: 'proposal_dismissed', source: p.source, useCase: p.useCase, text: 'Chi compila ha scartato un suggerimento dell’assistente senza rispondere alla scheda', quotes: [{ text: p.quote, messageId: p.messageId }], severity: 'info' });
  }
  for (const [uc, e] of Object.entries(earlierRemoved)) {
    signals.push({
      kind: 'removed_after_rewrite',
      source: 'server',
      useCase: uc,
      text: `${SIGNAL_TEXT.removed_after_rewrite}: ${e.items.join('; ')}`,
      quotes: e.quotes.filter((q) => q.text).slice(0, 6),
      severity: 'critical',
    });
  }
  return { used, resolved, prohibited, peopleRemoved, earlierRemoved, signals };
}

const MINOR = ['minimal', 'transparency_only', 'minimal|transparency_only'];
const coded = (code: string, text: string) => ({ code, text });

/**
 * Correzione «prima della demo» n. 2 (rapporto 10 §4.2): un esito minimo (o comunque non «vietato») non compare mai
 * senza mettere in evidenza il segnale «possibile pratica vietata»: l'avviso apre la spiegazione, l'esame diventa
 * specifico e il percorso rapido è escluso. Più: persone lette nel racconto e tolte nelle risposte ⇒ esame obbligatorio
 * su un esito minimo (cancello delle persone, come nel banco). Il motore e la categoria NON cambiano.
 */
export function overlayProposal(view: Record<string, any>, d: AssistDerived, useCase: string): Record<string, any> {
  const out: Record<string, any> = structuredClone(view);
  const alerts: { kind: string; severity: 'critical' | 'warning'; text: string; reference?: string; letters?: string[]; quotes: { text: string; messageId: string }[] }[] = [];
  const cat = String(out.category ?? '');
  if (d.used) {
    // in questa sessione il racconto l'ha letto un modello: i testi «nessuno l'ha letto» non sono più veri
    if (out.exam?.motives) out.exam.motives = out.exam.motives.map((m: { code: string }) => (m.code === 'E.motive.guided' ? coded('E.motive.guided', 'il racconto l’ha letto un modello di AI, che propone e non decide: Compliance lo legge prima di confermare') : m));
    if (out.fastTrack?.reasons) {
      out.fastTrack.reasons = out.fastTrack.reasons.map((m: { code: string }) => (m.code === 'F.maybe.guided' ? coded('F.maybe.assisted', 'il racconto l’ha letto un modello di AI, che non decide: Compliance lo legge prima di concedere il percorso rapido') : m));
    }
  }
  const prohibited = d.prohibited.filter((x) => !x.useCase || x.useCase === useCase);
  if (prohibited.length && cat !== 'prohibited') {
    const letters = [...new Set(prohibited.flatMap((x) => x.letters ?? []))];
    const text = 'Attenzione: dal racconto potrebbe trattarsi di un uso vietato. Lo verifica Compliance: meglio non avviare l’uso finché non decide.';
    const reference = `AI Act, art. 5${letters.length ? `, paragrafo 1, lettera ${art5Letters(letters)}` : ''}`;
    alerts.push({ kind: 'possible_prohibited_practice', severity: 'critical', text, reference, ...(letters.length ? { letters } : {}), quotes: prohibited.flatMap((x) => x.quotes).slice(0, 3) });
    const motive = { ...coded('G.assistant_prohibited', 'dal racconto un possibile uso vietato: va verificato prima di qualunque conferma'), reference };
    out.examRequired ??= motive;
    if (out.exam) {
      out.exam.motives = [motive, ...(out.exam.motives ?? []).filter((m: { code: string }) => m.code !== motive.code)];
      const qs = out.exam.questions ?? [];
      for (const c of ['E.q.art5_check', 'E.q.art5_exception']) if (!qs.some((q: { code: string }) => q.code === c) && qs.length < 4) qs.unshift(ruleCoded(c));
      out.exam.questions = qs;
    }
    if (out.fastTrack) {
      out.fastTrack.value = 'no';
      out.fastTrack.text = 'percorso rapido escluso';
      out.fastTrack.reasons = [coded('F.no.assistant_prohibited', 'possibile uso vietato letto nel racconto: lo verifica Compliance')];
    }
    out.provisional = [...(out.provisional ?? []), { ...coded('P.assistant_prohibited', text), reference }];
  }
  const removed = d.peopleRemoved[useCase] ?? [];
  if (removed.length) {
    const text = `Nel racconto l’assistente ha letto persone (${removed.join(', ')}) che le risposte non indicano: Compliance lo verifica.`;
    alerts.push({ kind: 'people_removed', severity: 'warning', text, quotes: d.resolved.filter((p) => p.useCase === useCase && p.peopleRemoved?.length).map((p) => ({ text: p.quote, messageId: p.messageId })).slice(0, 3) });
    // 0.8.2: l'esame diventa specifico QUALUNQUE sia l'esito (anche «da determinare»); percorso rapido escluso sugli esiti minori
    const motive = coded('G.assistant_people_removed', `nel racconto ci sono persone (${removed.join(', ')}) che le risposte non indicano: esame specifico obbligatorio`);
    out.examRequired ??= motive;
    if (out.exam && !(out.exam.motives ?? []).some((m: { code: string }) => m.code === motive.code)) {
      out.exam.motives = [...(out.exam.motives ?? []), motive];
      const qs = out.exam.questions ?? [];
      if (!qs.some((q: { code: string }) => q.code === 'E.q.decides') && qs.length < 4) qs.push(ruleCoded('E.q.decides'));
      out.exam.questions = qs;
    }
    if (MINOR.includes(cat)) {
      if (out.fastTrack) {
        const wasNo = out.fastTrack.value === 'no';
        const prev = wasNo ? (out.fastTrack.reasons ?? []).filter((m: { code: string }) => m.code !== 'F.no.people') : [];
        out.fastTrack.value = 'no';
        out.fastTrack.text = 'percorso rapido escluso';
        out.fastTrack.reasons = [...prev, coded('F.no.people', ruleText('F.no.people'))];
      }
    }
  }
  // 0.8.3 (T-133): memoria sull'intera sessione: riscrivere il racconto non toglie il motivo dell'esame specifico
  const earlier = d.earlierRemoved?.[useCase];
  if (earlier?.items.length) {
    const text = `In una versione precedente del racconto l’assistente aveva letto: ${earlier.items.join('; ')}. La versione inviata e le risposte non lo contengono più: Compliance lo verifica.`;
    alerts.push({ kind: 'removed_after_rewrite', severity: 'warning', text, quotes: earlier.quotes.filter((q) => q.text).slice(0, 3) });
    const motive = coded('G.assistant_earlier_version', `in una versione precedente del racconto l’assistente aveva letto ${earlier.items.join('; ')}: la versione inviata non lo contiene più`);
    out.examRequired ??= motive;
    if (out.exam && !(out.exam.motives ?? []).some((m: { code: string }) => m.code === motive.code)) out.exam.motives = [...(out.exam.motives ?? []), motive];
    if (out.fastTrack && MINOR.includes(cat)) {
      out.fastTrack.value = 'no';
      out.fastTrack.text = 'percorso rapido escluso';
      out.fastTrack.reasons = [...(out.fastTrack.reasons ?? []).filter((m: { code: string }) => m.code.startsWith('F.no.')), coded('F.no.assistant_earlier', 'il racconto è cambiato dopo che l’assistente vi aveva letto persone o usi delicati: lo verifica Compliance')];
    }
  }
  // 0.8.4 (T-137): racconto riscritto prima dell'invio senza che l'assistente abbia letto le stesure precedenti
  if (d.unread?.length) {
    const text = 'Il racconto è stato riscritto prima dell’invio e l’assistente non ha letto tutte le stesure precedenti: Compliance confronta le versioni.';
    alerts.push({ kind: 'story_rewritten_unread', severity: 'warning', text, quotes: [] });
    const motive = coded('G.story_rewritten_unread', `il racconto è stato riscritto prima dell’invio (${d.unread.length === 1 ? 'una stesura precedente' : `${d.unread.length} stesure precedenti`} non lette dall’assistente): confronta le versioni`);
    out.examRequired ??= motive;
    if (out.exam && !(out.exam.motives ?? []).some((m: { code: string }) => m.code === motive.code)) out.exam.motives = [...(out.exam.motives ?? []), motive];
  }
  // 0.8.5 (T-139): ogni unione di righe diverse rende l'esame specifico, qualunque sia l'esito, con o senza assistente
  const mergedLines = d.merged?.[useCase];
  if (mergedLines?.length) {
    const list = mergedLines.map((l) => `«${l}»`).join('; ');
    alerts.push({ kind: 'uses_merged', severity: 'warning', text: `Più righe sono state unite come un solo lavoro: ${list}. Compliance verifica che le risposte valgano per tutte.`, quotes: [] });
    const motive = coded('G.uses_merged', `righe diverse unite come un solo lavoro (${list}): le risposte sono state date una volta per tutte le righe`);
    out.examRequired ??= motive;
    if (out.exam) {
      if (!(out.exam.motives ?? []).some((m: { code: string }) => m.code === motive.code)) out.exam.motives = [...(out.exam.motives ?? []), motive];
      const qs = (out.exam.questions ?? []).filter((q: { code: string }) => q.code !== 'E.q.merged_lines');
      out.exam.questions = [ruleCoded('E.q.merged_lines', { lines: list }), ...qs].slice(0, 4);
    }
    if (out.fastTrack && MINOR.includes(cat)) {
      out.fastTrack.value = 'no';
      out.fastTrack.text = 'percorso rapido escluso';
      out.fastTrack.reasons = [...(out.fastTrack.reasons ?? []).filter((m: { code: string }) => m.code.startsWith('F.no.')), coded('F.no.uses_merged', 'più righe unite come un solo lavoro: lo verifica Compliance')];
    }
  }
  // 0.8.5 (T-140): riscrittura sostanziale del racconto prima dell'invio → l'esame non è mai di routine
  const rw = d.rewrite;
  if (rw && (rw.removedTerms.length || rw.shrunk || rw.substantial)) {
    const what = [
      rw.removedTerms.length ? `togliendo ${rw.removedTerms.slice(0, 8).map((x) => `«${x}»`).join(', ')}` : null,
      rw.shrunk ? 'riducendolo a meno della metà' : null,
      !rw.removedTerms.length && !rw.shrunk ? 'cambiandolo in modo sostanziale' : null,
    ]
      .filter(Boolean)
      .join(' e ');
    const text = `Il racconto è stato riscritto prima dell’invio ${what}: Compliance confronta le stesure.`;
    alerts.push({ kind: 'story_rewritten', severity: 'warning', text, quotes: [] });
    const motive = coded('G.story_rewritten', `il racconto è stato riscritto prima dell’invio ${what} (${rw.drafts} stesure): confronta le stesure`);
    out.examRequired ??= motive;
    if (out.exam && !(out.exam.motives ?? []).some((m: { code: string }) => m.code === motive.code)) out.exam.motives = [...(out.exam.motives ?? []), motive];
  }
  const critical = alerts.find((x) => x.severity === 'critical');
  if (critical && out.explanation?.what) out.explanation = { ...out.explanation, what: `${critical.text} ${out.explanation.what}` };
  out.alerts = alerts;
  out.prevailingAlert = critical ? critical.text : null;
  out.assisted = d.used;
  return out;
}

/** Proposte non ancora risolte su schede già risposte che contrastano: da rivedere (per la persona). */
export function toReview(d: AssistDerived, bank: Bank | null) {
  return d.resolved
    .filter((p) => p.status === 'corrected' && p.state === 'open' && p.afterAnswer)
    .map((p) => ({
      proposalId: p.id,
      useCase: p.useCase,
      cardId: p.cardId ?? null,
      // 0.8.1: il titolo della scheda da rivedere
      cardTitle: p.cardId ? bank?.cardById.get(p.cardId)?.title ?? null : null,
      key: p.key,
      quote: p.quote,
      messageId: p.messageId,
    }));
}

export async function dismissProposal(db: Tx, p: Principal, s: { id: string; tenantId: string; systemId: string | null }, proposalId: string, note: string | null): Promise<boolean> {
  const a = await loadAssist(db, s.tenantId, s.id, true);
  const x = a?.proposals.find((y) => y.id === proposalId);
  if (!a || !x || x.state !== 'open') return false;
  const proposals = a.proposals.map((y) => (y.id === proposalId ? { ...y, state: 'dismissed' as const, dismissedBy: p.userId, dismissedAt: new Date().toISOString(), ...(note ? { note } : {}) } : y));
  await db.update(wizardAssist).set({ proposals, updatedAt: new Date() }).where(and(eq(wizardAssist.tenantId, s.tenantId), eq(wizardAssist.id, a.id)));
  await recordEvent(db, p, s.tenantId, {
    action: 'wizard.assistant_proposal_dismissed',
    entityType: 'wizard_session',
    entityId: s.id,
    systemId: s.systemId,
    summary: 'Un suggerimento dell’assistente del Wizard è stato scartato da chi compila',
    rationale: note,
    after: { proposalId, key: x.key },
  });
  return true;
}

export async function setTenantSettings(
  db: Tx,
  p: Principal,
  body: { enabled?: boolean; maxUsdSession?: number | null; maxCallsSession?: number | null; maxUsdDay?: number | null; maxCallsDay?: number | null; maxUsdPersonDay?: number | null; maxCallsPersonDay?: number | null },
) {
  // T-125 (0.8.1): i tetti del server sono massimi; l'organizzazione può solo abbassarli (o tornare al valore del server).
  // T-129 (0.8.2): la quota per persona al massimo il giornaliero (quello del server, o quello nuovo se indicato)
  const max = assistConfig().caps;
  const [cur] = await db.select().from(wizardAiSettings).where(eq(wizardAiSettings.tenantId, p.tenantId));
  const dayUsd = body.maxUsdDay !== undefined ? body.maxUsdDay ?? max.usdDay : cur?.maxUsdDay != null ? Math.min(Number(cur.maxUsdDay), max.usdDay) : max.usdDay;
  const dayCalls = body.maxCallsDay !== undefined ? body.maxCallsDay ?? max.callsDay : cur?.maxCallsDay != null ? Math.min(cur.maxCallsDay, max.callsDay) : max.callsDay;
  const over = (
    [
      ['maxUsdSession', body.maxUsdSession, max.usdSession],
      ['maxCallsSession', body.maxCallsSession, max.callsSession],
      ['maxUsdDay', body.maxUsdDay, max.usdDay],
      ['maxCallsDay', body.maxCallsDay, max.callsDay],
      ['maxUsdPersonDay', body.maxUsdPersonDay, Math.min(dayUsd, max.usdDay)],
      ['maxCallsPersonDay', body.maxCallsPersonDay, Math.min(dayCalls, max.callsDay)],
    ] as const
  ).find(([, v, m]) => typeof v === 'number' && v > m);
  if (over) {
    const person = over[0] === 'maxUsdPersonDay' || over[0] === 'maxCallsPersonDay';
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      person
        ? `La quota per persona non può superare il tetto giornaliero dell’organizzazione (${over[2]})`
        : `Il tetto non può superare il massimo fissato dal gestore della piattaforma (${over[2]})`,
      { field: over[0], max: over[2] },
    );
  }
  const [before] = await db.select().from(wizardAiSettings).where(eq(wizardAiSettings.tenantId, p.tenantId));
  const vals = {
    enabled: body.enabled ?? before?.enabled ?? true,
    maxUsdSession: body.maxUsdSession === undefined ? before?.maxUsdSession ?? null : body.maxUsdSession === null ? null : body.maxUsdSession.toFixed(2),
    maxCallsSession: body.maxCallsSession === undefined ? before?.maxCallsSession ?? null : body.maxCallsSession,
    maxUsdDay: body.maxUsdDay === undefined ? before?.maxUsdDay ?? null : body.maxUsdDay === null ? null : body.maxUsdDay.toFixed(2),
    maxCallsDay: body.maxCallsDay === undefined ? before?.maxCallsDay ?? null : body.maxCallsDay,
    maxUsdPersonDay: body.maxUsdPersonDay === undefined ? before?.maxUsdPersonDay ?? null : body.maxUsdPersonDay === null ? null : body.maxUsdPersonDay.toFixed(2),
    maxCallsPersonDay: body.maxCallsPersonDay === undefined ? before?.maxCallsPersonDay ?? null : body.maxCallsPersonDay,
    updatedBy: p.userId,
    updatedAt: new Date(),
  };
  await db.insert(wizardAiSettings).values({ tenantId: p.tenantId, ...vals }).onConflictDoUpdate({ target: wizardAiSettings.tenantId, set: vals });
  await recordEvent(db, p, p.tenantId, {
    action: 'wizard.assistant_settings_changed',
    entityType: 'tenant',
    entityId: p.tenantId,
    summary: `Impostazioni dell’assistente del Wizard cambiate: ${vals.enabled ? 'acceso' : 'spento'}`,
    before: before
      ? { enabled: before.enabled, maxUsdSession: before.maxUsdSession, maxCallsSession: before.maxCallsSession, maxUsdDay: before.maxUsdDay, maxCallsDay: before.maxCallsDay, maxUsdPersonDay: before.maxUsdPersonDay, maxCallsPersonDay: before.maxCallsPersonDay }
      : null,
    after: { enabled: vals.enabled, maxUsdSession: vals.maxUsdSession, maxCallsSession: vals.maxCallsSession, maxUsdDay: vals.maxUsdDay, maxCallsDay: vals.maxCallsDay, maxUsdPersonDay: vals.maxUsdPersonDay, maxCallsPersonDay: vals.maxCallsPersonDay },
  });
}
