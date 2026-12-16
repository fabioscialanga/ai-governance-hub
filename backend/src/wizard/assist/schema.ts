/**
 * Tabelle del Wizard con il modello (migrazione `drizzle/0009_wizard_ai.sql`, contratto 0.8.0).
 *
 * - `wizard_assist`: stato dell'assistente per sessione (storia inviata al modello in sola aggiunta, messaggi visibili,
 *   proposte con citazione, segnali, frasi di collegamento, consumi). È un dato del tenant, come la sessione.
 * - `wizard_ai_calls`: registro tecnico di ogni chiamata al modello, SENZA contenuti (modello, token, costo, esito).
 * - `wizard_ai_settings`: impostazioni del tenant (modello acceso o spento, tetti di spesa e di chiamate).
 */
import { boolean, date, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants, wizardSessions } from '../../db/schema.js';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export type AssistMessage = {
  /** identificativo citabile («m1», «m2», …) */
  id: string;
  role: 'user' | 'assistant';
  /** story = racconto (o nuova versione), chat = messaggio scritto, reply = risposta dell'assistente */
  kind: 'story' | 'chat' | 'reply';
  /** testo originale (quello che vede la persona) */
  text: string;
  /** testo inviato al modello (dati personali oscurati); assente per le risposte */
  sent?: string;
  storyVersion?: number;
  /** 0.8.4 (T-137): versione PRECEDENTE del racconto letta all'invio (non è il racconto valido; resta agli atti) */
  archived?: boolean;
  at: string;
};

export type AssistProposal = {
  id: string;
  useCase: string;
  /** chiave del fatto (`osservabile.p1` per le voci delle domande sulle persone, `wizard.useCases` per la separazione in usi) */
  key: string;
  value: unknown;
  quote: string;
  messageId: string;
  source: 'model' | 'server';
  /** stato memorizzato: solo ciò che non si ricava dalle risposte (le conferme e le correzioni si calcolano) */
  /** superseded = presa da una versione precedente del racconto (resta agli atti) · replaced = sostituita da un valore più recente della stessa voce */
  state: 'open' | 'superseded' | 'dismissed' | 'replaced';
  /** 0.8.3: valore e citazione che questa proposta ha sostituito («prima avevi scritto…») */
  replaces?: { value: unknown; quote: string; messageId: string };
  note?: string;
  turn: number;
  at: string;
  /** proposta arrivata quando la scheda era già stata risposta (contrasto da far rivedere alla persona) */
  afterAnswer?: boolean;
  dismissedBy?: string;
  dismissedAt?: string;
};

export type AssistSignal = {
  id: string;
  kind: string;
  source: 'model' | 'server';
  useCase: string | null;
  quotes: { text: string; messageId: string }[];
  letters?: string[];
  note?: string;
  turn: number;
  at: string;
};

export type AssistLastTurn = {
  at: string;
  kind: 'story' | 'chat';
  outcome: 'ok' | 'fallback';
  reason: string | null;
  models: string[];
  calls: number;
  usd: number;
};

export const wizardAssist = pgTable(
  'wizard_assist',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    sessionId: uuid('session_id').notNull().references(() => wizardSessions.id),
    /** active · off (la sessione prosegue in modalità guidata: `reason` dice perché) */
    status: text('status').notNull().default('active'),
    reason: text('reason'),
    history: jsonb('history').$type<unknown[]>().notNull().default([]),
    messages: jsonb('messages').$type<AssistMessage[]>().notNull().default([]),
    proposals: jsonb('proposals').$type<AssistProposal[]>().notNull().default([]),
    signals: jsonb('signals').$type<AssistSignal[]>().notNull().default([]),
    cardLinks: jsonb('card_links').$type<Record<string, { cardId: string; text: string; turn: number }>>().notNull().default({}),
    lastTurn: jsonb('last_turn').$type<AssistLastTurn | null>(),
    analyzedStorySha256: text('analyzed_story_sha256'),
    /** chiamate e costo della sessione: prenotati prima di ogni chiamata (costo peggiore), corretti dopo (T-124) */
    calls: integer('calls').notNull().default(0),
    usd: numeric('usd', { precision: 12, scale: 6 }).notNull().default('0'),
    /** blocco del turno nel database (vale anche con più istanze del server, T-124) */
    turnLockUntil: ts('turn_lock_until'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('wizard_assist_session_uq').on(t.sessionId), index('wizard_assist_tenant_idx').on(t.tenantId)],
);

export const wizardAiCalls = pgTable(
  'wizard_ai_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    sessionId: uuid('session_id'),
    userId: uuid('user_id'),
    purpose: text('purpose').notNull(),
    modelRequested: text('model_requested').notNull(),
    modelServed: text('model_served'),
    outcome: text('outcome').notNull(),
    stopReason: text('stop_reason'),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    usd: numeric('usd', { precision: 12, scale: 6 }).notNull().default('0'),
    latencyMs: integer('latency_ms').notNull().default(0),
    providerRequestId: text('provider_request_id'),
    at: ts('at').notNull().defaultNow(),
  },
  (t) => [index('wizard_ai_calls_tenant_at_idx').on(t.tenantId, t.at), index('wizard_ai_calls_session_idx').on(t.sessionId)],
);

/** Consumi prenotati per tenant e giorno (T-124): la riga si blocca con FOR UPDATE prima di ogni chiamata. */
export const wizardAiBudget = pgTable(
  'wizard_ai_budget',
  {
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    day: date('day').notNull(),
    calls: integer('calls').notNull().default(0),
    usd: numeric('usd', { precision: 12, scale: 6 }).notNull().default('0'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: 'wizard_ai_budget_pk', columns: [t.tenantId, t.day] })],
);

/** Consumi prenotati per persona e giorno (0.8.2, T-129): una persona non esaurisce il tetto dell'organizzazione. */
export const wizardAiBudgetUser = pgTable(
  'wizard_ai_budget_user',
  {
    tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
    userId: uuid('user_id').notNull(),
    day: date('day').notNull(),
    calls: integer('calls').notNull().default(0),
    usd: numeric('usd', { precision: 12, scale: 6 }).notNull().default('0'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: 'wizard_ai_budget_user_pk', columns: [t.tenantId, t.userId, t.day] })],
);

/** Interruttore automatico per organizzazione nel database (0.8.2): vale per tutte le copie del server. */
export const wizardAiCircuit = pgTable('wizard_ai_circuit', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  failures: integer('failures').notNull().default(0),
  openUntil: ts('open_until'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const wizardAiSettings = pgTable('wizard_ai_settings', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id),
  enabled: boolean('enabled').notNull().default(true),
  maxUsdSession: numeric('max_usd_session', { precision: 10, scale: 2 }),
  maxCallsSession: integer('max_calls_session'),
  maxUsdDay: numeric('max_usd_day', { precision: 10, scale: 2 }),
  maxCallsDay: integer('max_calls_day'),
  maxUsdPersonDay: numeric('max_usd_person_day', { precision: 10, scale: 2 }),
  maxCallsPersonDay: integer('max_calls_person_day'),
  updatedBy: uuid('updated_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
