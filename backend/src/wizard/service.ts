/**
 * Servizio del Wizard (tappa A2): sessioni, risposte, invio, esame di Compliance con lettura obbligatoria del racconto.
 *
 * Garanzie:
 * - le risposte le traduce in fatti SOLO il server, con la banca della versione registrata sulla sessione;
 * - i fatti raccolti entrano nell'impiego con gli stessi meccanismi di `POST /systems` e `PATCH /systems/:id`
 *   (`submitChanges`): ciò che toglie o rinvia obblighi resta una dichiarazione in attesa di un'altra persona;
 * - la classificazione proposta vale subito solo se non riduce gli obblighi; altrimenti la applica l'esame;
 * - in modalità guidata l'esito non è mai definitivo: `approve` dell'esame richiede la riga «racconto letto»
 *   registrata da chi conferma (condizione rigida `wizard_story_read`), e chi ha compilato non legge né conferma;
 * - un uso vietato possibile ferma le schede e crea subito l'attività urgente (01 §6.5);
 * - ogni passo scrive un evento nel registro; nessun dato applicativo nei log.
 */
import { createHash } from 'node:crypto';
import { partiesOf, partyReasonOf, pickDecider, type DeciderPick, type Parties } from '../domain/policy.js';
import { openDeciderMissing } from '../domain/decider-missing.js';
import { and, asc, desc, eq, gte, inArray, lt, ne, or, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { aiSystems, applications, auditEvents, profileDeclarations, tasks, tenants, users, wizardFacts, wizardReviews, wizardSessions } from '../db/schema.js';
import type { Principal } from '../auth/types.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, forbidden, notFound } from '../errors.js';
import { addDays, referenceNow, today } from '../util/dates.js';
import { evaluate, evaluateSystem, type Facts } from '../domain/applicability.js';
import { activeModules, moduleLabel } from '../domain/modules.js';
import { applyChanges, lockSystem, pendingDeclaration, previewObligations, resolveDeclaration, submitChanges } from '../domain/declarations.js';
import { userNames } from '../domain/compliance.js';
import { AI_ACT_CATEGORY_TEXT, dateText } from '../domain/vocabulary.js';
import { applyEffects, decide, getSystem, registerStandaloneHandler, startWorkflow, type EngineCtx } from '../workflow/engine.js';
import { CONDITION_TYPES } from '../workflow/gates.js';
import { bankVersion, currentBank, type Bank } from './bank.js';
import { art5Letters } from './facts.js';
import { replay, validateAnswer, type CardAnswer, type ReplayState, type WizardRun } from './engine.js';
import { PERSONE } from './facts.js';
import { WIZARD_RULES_VERSION } from './rules/classify.js';
import { wizardCatalog } from './rules/catalog.js';
import { propose, type Proposal } from './rules/evaluate.js';
import { CATEGORY_TEXT, cardView, decisiveUnknowns, estimateCards, estimateTotal, factValueText, proposalView, understood } from './view.js';

/** Valore di una proposta dell'assistente in parole (come nei suggerimenti sulle schede): mai il codice grezzo. */
function proposalValueText(bank: Bank | null, key: string, v: unknown): string {
  if (key === 'wizard.useCases') return Array.isArray(v) ? (v as string[]).join('; ') : String(v ?? '');
  return bank ? factValueText(bank, key, v) : Array.isArray(v) ? (v as unknown[]).map(String).join(', ') : String(v ?? '');
}
import { assistConfig } from './assist/config.js';
import { availability, cardSuggestions, derive, loadAssist, noticeFor, overlayProposal, previousReadings, STORY_SIMILARITY, storySimilarity, toReview, type AssistDerived, type AssistRow } from './assist/session.js';
import { shortNameOf } from '../domain/short-name.js';

export type SessionRow = typeof wizardSessions.$inferSelect;
type ReviewRow = typeof wizardReviews.$inferSelect;

export const OPEN_STATUSES = ['in_corso', 'fermata', 'inviata', 'in_esame', 'rimandata'];
const AUTHOR_EDITABLE = ['in_corso', 'rimandata'];
const REVIEWER_ROLES = ['compliance', 'caio'];
/** Esito di un esame in parole (giro 18, voce 28). */
const EXAM_OUTCOME_TEXT: Record<string, string> = {
  pending: 'da esaminare',
  returned: 'rimandato all’autore: si attendono le risposte riviste',
  confirmed: 'confermato da Compliance',
  confirmed_with_correction: 'confermato con l’inquadramento corretto da Compliance',
  rejected: 'possibile uso vietato: deciso da Compliance',
  superseded: 'sostituito da un invio più recente',
  cancelled: 'annullato: l’impiego non è più attivo',
};

const STATUS_TEXT: Record<string, string> = {
  in_corso: 'in corso',
  fermata: 'ferma: possibile uso vietato',
  inviata: 'inviata a Compliance',
  in_esame: 'in esame da Compliance',
  rimandata: 'rimandata all’autore',
  confermata: 'confermata da Compliance',
  chiusa: 'chiusa',
  scaduta: 'scaduta per inattività',
  abbandonata: 'chiusa senza invio',
};

/** T-97, SEC-W22: una sessione non inviata e ferma da tanto scade; ogni persona ha un limite di sessioni aperte. */
export const SESSION_TTL_DAYS = 30;
export const MAX_OPEN_SESSIONS_PER_USER = 20;
const EXPIRABLE = ['in_corso', 'rimandata'];
// 0.6.5: «adesso» segue la data di riferimento (REFERENCE_DATE) come il resto del backend
const isExpired = (s: SessionRow) => EXPIRABLE.includes(s.status) && referenceNow().getTime() - s.updatedAt.getTime() > SESSION_TTL_DAYS * 86_400_000;

/** Categoria per «più alto / più basso» (un esito ignoto conta come alto: è prudente). */
const RANK: Record<string, number> = {
  out_of_scope: 0,
  minimal: 1,
  'minimal|transparency_only': 1,
  transparency_only: 2,
  annex_iii_not_high_risk: 3,
  high_risk: 4,
  gpai_a_compliance: 4,
  da_determinare: 4,
  prohibited: 5,
};

const sha256 = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');

/** Versioni del racconto (le sessioni nate prima delle versioni hanno solo `story`: diventa la versione 1). */
export function storyVersionsOf(s: SessionRow) {
  if (s.storyVersions.length) return s.storyVersions;
  return s.story ? [{ version: 1, text: s.story, sha256: sha256(s.story), at: (s.storyUpdatedAt ?? s.createdAt).toISOString(), by: s.authorId }] : [];
}
/** 0.8.4 (T-137): ogni testo salvato del racconto, dalla prima stesura, con la versione (comprese le stesure riscritte). */
export function storyTexts(s: SessionRow): { version: number; text: string; sha256: string; at: string; draft: boolean }[] {
  const out: { version: number; text: string; sha256: string; at: string; draft: boolean }[] = [];
  for (const v of storyVersionsOf(s)) {
    for (const d of (v as { drafts?: { text: string; sha256: string; at: string }[] }).drafts ?? []) out.push({ version: v.version, text: d.text, sha256: d.sha256, at: d.at, draft: true });
    out.push({ version: v.version, text: v.text, sha256: v.sha256, at: v.at, draft: false });
  }
  return out;
}

/** Testi del racconto diversi da quello attuale che l'assistente non ha mai letto (per l'esame e per la lettura all'invio). */
export function unreadStoryTexts(s: SessionRow, a: AssistRow | null) {
  const read = new Set((a?.messages ?? []).filter((m) => m.kind === 'story').map((m) => sha256(m.text)));
  const cur = currentStory(s)?.sha256;
  const seen = new Set<string>();
  return storyTexts(s).filter((x) => x.sha256 !== cur && !read.has(x.sha256) && !seen.has(x.sha256) && seen.add(x.sha256));
}

export const currentStory = (s: SessionRow) => storyVersionsOf(s).at(-1) ?? null;

// ------------------------------------------------------------------ accesso

export async function loadSession(db: Tx, tenantId: string, id: string, lock = false): Promise<SessionRow> {
  const q = db.select().from(wizardSessions).where(and(eq(wizardSessions.tenantId, tenantId), eq(wizardSessions.id, id)));
  const [s] = lock ? await q.for('update') : await q;
  if (!s) throw notFound('Sessione del Wizard');
  if (isExpired(s)) return expire(db, s);
  return s;
}

/** Scadenza (alla lettura): la sessione non blocca più l'impiego e non si riprende; resta consultabile. */
async function expire(db: Tx, s: SessionRow): Promise<SessionRow> {
  const [u] = await db
    .update(wizardSessions)
    .set({ status: 'scaduta', closedKind: 'expired', closedAt: new Date(), closedBy: null, closedReason: `nessuna attività per ${SESSION_TTL_DAYS} giorni` })
    .where(and(eq(wizardSessions.tenantId, s.tenantId), eq(wizardSessions.id, s.id), inArray(wizardSessions.status, EXPIRABLE)))
    .returning();
  if (!u) return s;
  await recordEvent(db, null, s.tenantId, {
    action: 'wizard.session_expired',
    entityType: 'wizard_session',
    entityId: s.id,
    systemId: s.systemId,
    summary: `Sessione del Wizard${s.title ? ` «${s.title}»` : ''} scaduta dopo ${SESSION_TTL_DAYS} giorni senza attività`,
    before: { status: s.status },
    after: { status: 'scaduta' },
  });
  return u;
}

/** Fa scadere le sessioni inattive del tenant (prima di contare i blocchi e i limiti). */
async function expireStale(db: Tx, tenantId: string): Promise<void> {
  const stale = await db
    .select()
    .from(wizardSessions)
    .where(
      and(
        eq(wizardSessions.tenantId, tenantId),
        inArray(wizardSessions.status, EXPIRABLE),
        lt(wizardSessions.updatedAt, new Date(referenceNow().getTime() - SESSION_TTL_DAYS * 86_400_000)),
      ),
    );
  for (const s of stale) await expire(db, s);
}

/** Chi vede una sessione: l'autore, Compliance e il CAIO del tenant. */
export function assertCanView(p: Principal, s: SessionRow): void {
  if (s.authorId !== p.userId && !REVIEWER_ROLES.includes(p.role)) throw forbidden('Solo chi ha compilato, Compliance e il CAIO vedono questa sessione');
}
export function assertAuthor(p: Principal, s: SessionRow): void {
  if (s.authorId !== p.userId) throw forbidden('Solo chi ha compilato la sessione può rispondere e inviarla');
}
export function assertEditable(s: SessionRow): void {
  if (s.status === 'fermata') throw conflict('WIZARD_STOPPED', 'La sessione è ferma per un possibile uso vietato: decide Compliance');
  if (!AUTHOR_EDITABLE.includes(s.status)) throw conflict('WIZARD_SESSION_CLOSED', `La sessione è ${STATUS_TEXT[s.status] ?? s.status}: non si modifica più`, { status: s.status });
}
/** Il presidio Wizard spento impedisce di aprire sessioni nuove; quelle già aperte restano lavorabili (T-92). */
export async function assertWizardActive(db: Tx, tenantId: string): Promise<void> {
  if (!(await activeModules(db, tenantId)).has('wizard')) {
    throw conflict('MODULE_INACTIVE', `Il presidio "${moduleLabel('wizard')}" non è attivo per questa organizzazione`, { module: 'wizard' });
  }
}

function bankOf(s: SessionRow): Bank {
  const b = bankVersion(s.bankVersion);
  if (!b) throw new AppError(409, 'WIZARD_BANK_RETIRED', `La banca delle domande ${s.bankVersion} di questa sessione non è più disponibile`, { bankVersion: s.bankVersion });
  return b;
}

async function tenantFactsOf(db: Tx, tenantId: string): Promise<Facts> {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  return { 'tenant.isPublicBody': t.isPublicBody, 'tenant.providesPublicServices': t.providesPublicServices, 'tenant.employeeCountBand': t.employeeCountBand };
}

function answersOf(s: SessionRow, useCase: string): Map<string, CardAnswer> {
  const m = new Map<string, CardAnswer>();
  for (const a of s.answers) if (a.useCase === useCase) m.set(a.cardId, { cardId: a.cardId, rows: a.rows, turn: a.turn });
  return m;
}

export type UseCaseRun = { key: string; title: string | null; systemId: string | null; run: WizardRun; state: ReplayState };
/**
 * Avanzamento della sessione intera (R4-08): le schede risposte prima della divisione in più usi (copiate in ogni
 * impiego con lo stesso turno) contano una volta sola; la stima somma ciò che resta in ciascun impiego.
 */
function sessionProgress(s: SessionRow, all: UseCaseRun[]) {
  const seen = new Set<string>();
  for (const u of all) {
    for (const id of u.state.asked) {
      const a = s.answers.filter((x) => x.useCase === u.key && x.cardId === id).at(-1);
      seen.add(a ? `${id}@${a.turn}` : `${u.key}:${id}`);
    }
  }
  const remaining = all.reduce((n, u) => n + (u.state.pending ? Math.max(1, estimateCards(u.run, u.state) - u.state.asked.length) : 0), 0);
  return { questions: seen.size, estimatedQuestions: seen.size + remaining, remaining, useCases: all.length };
}

export async function runAll(db: Tx, s: SessionRow): Promise<UseCaseRun[]> {
  const bank = bankOf(s);
  const tf = await tenantFactsOf(db, s.tenantId);
  return s.useCases.map((u) => {
    const { run, state } = replay(bank, tf, answersOf(s, u.key));
    return { ...u, run, state };
  });
}

const proposalOf = (u: UseCaseRun): Proposal => propose(u.run.F(), wizardCatalog(), today(), 'guidata');

// ------------------------------------------------------------------ fatti persistiti

async function persistFacts(db: Tx, s: SessionRow, u: UseCaseRun, by: string): Promise<void> {
  await db.delete(wizardFacts).where(and(eq(wizardFacts.tenantId, s.tenantId), eq(wizardFacts.sessionId, s.id), eq(wizardFacts.useCase, u.key)));
  const rows = [...u.state.facts.entries()].map(([key, r]) => ({
    tenantId: s.tenantId,
    sessionId: s.id,
    useCase: u.key,
    key,
    value: r.value as unknown,
    status: r.status,
    askedBy: r.askedBy,
    rule: r.rule ?? null,
    turn: r.turn,
    recordedBy: by,
  }));
  if (rows.length) await db.insert(wizardFacts).values(rows);
}

// ------------------------------------------------------------------ creazione e racconto

export async function createSession(db: Tx, p: Principal, body: { systemId?: string | null; title?: string | null }): Promise<SessionRow> {
  await assertWizardActive(db, p.tenantId);
  await expireStale(db, p.tenantId);
  let systemId: string | null = null;
  let title = body.title ?? null;
  if (body.systemId) {
    const sys = await getSystem(db, p.tenantId, body.systemId.toLowerCase());
    if (!sys) throw new AppError(400, 'VALIDATION_ERROR', 'systemId non valido', { field: 'systemId' });
    if (p.role === 'system_owner' && sys.ownerId !== p.userId) throw forbidden('Puoi aggiornare con il Wizard solo gli impieghi di cui sei owner');
    // una sola sessione aperta per impiego (01 §8.3)
    await db.execute(sql`select pg_advisory_xact_lock(hashtext(${'wizard:' + sys.id}))`);
    const [open] = await db
      .select({ id: wizardSessions.id, authorId: wizardSessions.authorId, status: wizardSessions.status, title: wizardSessions.title, createdAt: wizardSessions.createdAt, updatedAt: wizardSessions.updatedAt })
      .from(wizardSessions)
      .where(and(eq(wizardSessions.tenantId, p.tenantId), eq(wizardSessions.systemId, sys.id), inArray(wizardSessions.status, OPEN_STATUSES)));
    if (open) {
      // dopo uno stop per possibile uso vietato non si ricomincia sullo stesso impiego finché Compliance non decide (T-95)
      if (open.status === 'fermata') {
        throw conflict('WIZARD_PROHIBITED_PENDING', 'Su questo impiego c’è una decisione aperta per un possibile uso vietato: si riprende dopo la decisione di Compliance', {
          sessionId: open.id,
        });
      }
      const names = await userNames(db, p.tenantId);
      throw conflict('WIZARD_SESSION_LOCKED', `${names.get(open.authorId) ?? 'Un’altra persona'} sta già aggiornando questo impiego con il Wizard`, {
        sessionId: open.id,
        status: open.status,
        // l'autore, l'owner dell'impiego, Compliance e il CAIO possono liberarlo (POST /wizard/sessions/:id/close)
        canClose: EXPIRABLE.includes(open.status),
        // 0.6.2: per offrire la chiusura dalla scheda dell'impiego
        authorId: open.authorId,
        authorName: names.get(open.authorId) ?? null,
        title: open.title,
        startedAt: open.createdAt.toISOString(),
        startedAtText: dateText(open.createdAt.toISOString().slice(0, 10)),
        lastActivityAt: open.updatedAt.toISOString(),
        expiresAt: EXPIRABLE.includes(open.status) ? new Date(open.updatedAt.getTime() + SESSION_TTL_DAYS * 86_400_000).toISOString() : null,
      });
    }
    systemId = sys.id;
    title = title ?? sys.name;
  }
  // limite di sessioni aperte (non inviate) per persona (T-97), dopo i controlli di permesso
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(wizardSessions)
    .where(and(eq(wizardSessions.tenantId, p.tenantId), eq(wizardSessions.authorId, p.userId), inArray(wizardSessions.status, EXPIRABLE)));
  if (n >= MAX_OPEN_SESSIONS_PER_USER) {
    throw conflict('WIZARD_SESSION_LIMIT', `Hai già ${n} sessioni aperte: concludine o chiudine qualcuna prima di aprirne un’altra`, { open: n, max: MAX_OPEN_SESSIONS_PER_USER });
  }
  const bank = currentBank();
  const cat = wizardCatalog();
  const [s] = await db
    .insert(wizardSessions)
    .values({
      tenantId: p.tenantId,
      systemId,
      authorId: p.userId,
      mode: 'guidata',
      status: 'in_corso',
      title,
      bankVersion: bank.version,
      rulesVersion: WIZARD_RULES_VERSION,
      catalogVersion: `${cat.taxonomyVersion}/${cat.rulesVersion}`,
      useCases: [{ key: 'u1', title, systemId }],
    })
    .returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'wizard.session_created',
    entityType: 'wizard_session',
    entityId: s.id,
    systemId,
    summary: `Nuova sessione del Wizard${title ? ` «${title}»` : ''} (domande guidate, banca ${bank.version})`,
    after: { mode: 'guidata', bankVersion: bank.version, rulesVersion: WIZARD_RULES_VERSION, catalogVersion: s.catalogVersion, systemId },
  });
  return s;
}

export async function saveStory(db: Tx, p: Principal, id: string, body: { text: string; title?: string | null }): Promise<SessionRow> {
  const s = await loadSession(db, p.tenantId, id, true);
  assertAuthor(p, s);
  assertEditable(s);
  const title = body.title ?? s.title;
  const useCases = s.useCases.length === 1 && !s.useCases[0].title ? [{ ...s.useCases[0], title }] : s.useCases;
  // il racconto non si sovrascrive: ogni modifica è una versione nuova con la sua impronta (T-94, SEC-W19).
  // Prima dell'invio la versione in lavorazione si aggiorna; dopo un invio ne nasce sempre una nuova.
  const versions = storyVersionsOf(s);
  const last = versions.at(-1);
  const digest = sha256(body.text);
  let next = versions;
  if (!last || last.sha256 !== digest) {
    const editingDraft = last && !s.submittedAt && s.status === 'in_corso';
    // 0.8.4 (T-137): anche la versione in lavorazione riscritta resta leggibile: le stesure precedenti dello stesso
    // numero di versione si conservano in `drafts` (nessuna versione si perde, T-94)
    const prevDrafts = editingDraft ? (((last as { drafts?: { text: string; sha256: string; at: string; by: string }[] }).drafts ?? []).concat([{ text: last!.text, sha256: last!.sha256, at: last!.at, by: last!.by }])) : [];
    const v = {
      version: editingDraft ? last!.version : (last?.version ?? 0) + 1,
      text: body.text,
      sha256: digest,
      at: new Date().toISOString(),
      by: p.userId,
      ...(prevDrafts.length ? { drafts: prevDrafts } : {}),
    };
    next = editingDraft ? [...versions.slice(0, -1), v] : [...versions, v];
  }
  const [u] = await db
    .update(wizardSessions)
    .set({ story: body.text, storyVersions: next, storyUpdatedAt: new Date(), title, useCases, updatedAt: new Date() })
    .where(and(eq(wizardSessions.tenantId, p.tenantId), eq(wizardSessions.id, s.id)))
    .returning();
  // nel registro la lunghezza e l'impronta, non il testo: il racconto si legge solo nella sessione (dati applicativi)
  await recordEvent(db, p, p.tenantId, {
    action: 'wizard.story_saved',
    entityType: 'wizard_session',
    entityId: s.id,
    systemId: s.systemId,
    summary: `Racconto del progetto salvato${title ? ` per «${title}»` : ''} (versione ${next.at(-1)?.version ?? 1})`,
    after: { length: body.text.length, title, version: next.at(-1)?.version ?? 1, sha256: digest },
  });
  return u;
}

// ------------------------------------------------------------------ risposte

export async function recordAnswer(
  db: Tx,
  p: Principal,
  id: string,
  body: { useCase?: string; cardId: string; rows?: Record<string, unknown>; sameAs?: string; confirmedLines?: string[] },
): Promise<SessionRow> {
  const s = await loadSession(db, p.tenantId, id, true);
  assertAuthor(p, s);
  assertEditable(s);
  const bank = bankOf(s);
  // banca 0.3.3: lavori diversi solo con la conferma Q-IMP-02; schede del progetto una volta; «vale lo stesso?»
  const confirmSplit = bank.cardById.has('Q-IMP-02');
  const card = bank.cardById.get(body.cardId);
  if (!card) throw new AppError(400, 'INVALID_ANSWER', `La scheda ${body.cardId} non esiste nella banca ${bank.version}`, { cardId: body.cardId });
  const all = await runAll(db, s);
  const uc =
    (body.useCase ? all.find((u) => u.key === body.useCase) : all.find((u) => u.state.pending?.card.id === body.cardId) ?? all.find((u) => u.state.pending)) ??
    (body.useCase ? null : all[0]);
  if (!uc) throw new AppError(400, 'VALIDATION_ERROR', `Impiego ${body.useCase} inesistente nella sessione`, { field: 'useCase' });
  // la scheda deve essere quella dovuta, oppure una già risposta (correzione: si rigioca da lì)
  const isPending = uc.state.pending?.card.id === card.id;
  const wasAsked = uc.state.asked.includes(card.id);
  if (!isPending && !wasAsked) {
    throw conflict('CARD_NOT_DUE', `La scheda ${card.id} non è da compilare adesso`, { cardId: card.id, nextCardId: uc.state.pending?.card.id ?? null });
  }
  // dopo il rimando di una scheda precisa si rivede quella scheda e si rispondono le schede che ne derivano;
  // le altre risposte già esaminate non si cambiano (T-94). Un rimando senza scheda le lascia tutte modificabili.
  if (s.status === 'rimandata' && s.returnedCard && !isPending && !(s.returnedCard.cardId === card.id && s.returnedCard.useCase === uc.key)) {
    throw conflict('WIZARD_CARD_LOCKED', `Compliance ha rimandato solo la scheda ${s.returnedCard.cardId}: le altre risposte restano quelle esaminate`, {
      cardId: card.id,
      returnedCardId: s.returnedCard.cardId,
    });
  }
  const before = isPending ? uc : { ...uc, ...replay(bank, await tenantFactsOf(db, s.tenantId), answersOf(s, uc.key), { stopBefore: card.id }) };
  // 0.3.3 «vale lo stesso?»: la persona conferma con un gesto la risposta data per un altro lavoro (mai copiata in silenzio)
  let source: string | null = null;
  let raw: Record<string, unknown> | undefined = body.rows;
  if (body.sameAs !== undefined) {
    if (!confirmSplit || body.sameAs === uc.key) throw new AppError(400, 'VALIDATION_ERROR', '«Vale lo stesso» si usa solo per un altro lavoro della stessa sessione', { field: 'sameAs' });
    const prev = s.answers.filter((a) => a.useCase === body.sameAs && a.cardId === card.id).at(-1);
    if (!prev) throw new AppError(400, 'VALIDATION_ERROR', `Il lavoro ${body.sameAs} non ha una risposta a questa scheda`, { field: 'sameAs' });
    raw = prev.rows;
    source = body.sameAs;
  }
  if (!raw) throw new AppError(400, 'VALIDATION_ERROR', 'Servono le risposte (rows) oppure «vale lo stesso» (sameAs)', { field: 'rows' });
  let rows: Record<string, string[]>;
  try {
    rows = validateAnswer(before.run, card, raw);
  } catch (e) {
    if (source) throw conflict('WIZARD_SAME_AS_INVALID', 'Per questo lavoro la scheda chiede cose diverse: rispondi alla scheda', { cardId: card.id, sameAs: source });
    throw e;
  }
  const turn = s.turn + 1;
  const entry = {
    useCase: uc.key,
    cardId: card.id,
    rows,
    turn,
    at: new Date().toISOString(),
    by: p.userId,
    ...(source ? { copiedFrom: source } : {}),
    // 0.8.5 (T-139): righe del lavoro unito per cui la persona ha confermato esplicitamente la risposta
    ...(body.confirmedLines?.length ? { confirmedLines: [...new Set(body.confirmedLines)].slice(0, 6) } : {}),
  };
  let answers = [...s.answers, entry];
  let useCases = s.useCases;
  if (confirmSplit && card.id === 'Q-IMP-02' && s.useCases.length > 1 && rows.risposta?.includes('stesso')) {
    throw conflict('WIZARD_SPLIT_DONE', 'I lavori sono già separati: per trattarli come uno solo chiudi questa sessione e aprine una nuova', { cardId: card.id });
  }
  // separazione in impieghi: con la banca 0.3.3 solo quando la persona conferma «lavori diversi» (Q-IMP-02); prima
  // bastavano le righe di Q-IMP-01. Un percorso per impiego; le risposte date fin qui (schede del progetto) si copiano
  const splitNow = confirmSplit
    ? card.id === 'Q-IMP-02' && s.useCases.length === 1 && !!rows.risposta?.includes('diversi')
    : card.rows[0]?.input === 'lines' && s.useCases.length === 1;
  if (splitNow) {
    const linesAnswer = confirmSplit ? answers.filter((a) => a.useCase === uc.key && a.cardId === 'Q-IMP-01').at(-1) : entry;
    const titles = linesAnswer ? (linesAnswer.rows[bank.cardById.get('Q-IMP-01')!.rows[0].id] ?? []) : [];
    if (titles.length >= 2) {
      const common = answers.filter((a) => a.useCase === uc.key);
      useCases = titles.map((t, i) => ({ key: `u${i + 1}`, title: t, systemId: i === 0 ? s.systemId : null }));
      for (const u of useCases.slice(1)) answers = [...answers, ...common.map((a) => ({ ...a, useCase: u.key, ...(confirmSplit ? { mirroredFrom: uc.key } : {}) }))];
    }
  } else if (confirmSplit && card.scope === 'project' && s.useCases.length > 1) {
    // schede del progetto: una sola risposta vale per tutti i lavori (se per un lavoro non basta, la scheda si richiede)
    for (const u of s.useCases.filter((x) => x.key !== uc.key)) answers = [...answers, { ...entry, useCase: u.key, mirroredFrom: uc.key } as typeof entry];
  }
  const [updated] = await db
    .update(wizardSessions)
    .set({ answers, useCases, turn, updatedAt: new Date() })
    .where(and(eq(wizardSessions.tenantId, p.tenantId), eq(wizardSessions.id, s.id)))
    .returning();
  const after = await runAll(db, updated);
  const factsBefore = uc.state.facts;
  for (const u of after) await persistFacts(db, updated, u, p.userId);
  const mine = after.find((u) => u.key === uc.key)!;
  const changed = [...mine.state.facts.entries()]
    .filter(([k, r]) => JSON.stringify(factsBefore.get(k)?.value ?? '∅') !== JSON.stringify(r.value) || factsBefore.get(k)?.status !== r.status)
    .map(([k, r]) => ({ key: k, value: r.value, status: r.status, origin: r.askedBy }));
  await recordEvent(db, p, p.tenantId, {
    action: 'wizard.answer_recorded',
    entityType: 'wizard_session',
    entityId: s.id,
    systemId: s.systemId,
    summary: `Risposta alla scheda «${card.title}»${isPending ? '' : ' (correzione)'}`,
    after: {
      useCase: uc.key,
      cardId: card.id,
      rows,
      correction: !isPending,
      facts: changed,
      bankVersion: s.bankVersion,
      rulesVersion: s.rulesVersion,
      catalogVersion: s.catalogVersion,
      turn,
    },
  });
  if (useCases !== s.useCases) {
    await recordEvent(db, p, p.tenantId, {
      action: 'wizard.use_cases_split',
      entityType: 'wizard_session',
      entityId: s.id,
      systemId: s.systemId,
      summary: `Il progetto è stato separato in ${useCases.length} impieghi: ${useCases.map((u) => `«${u.title}»`).join(', ')}`,
      after: { useCases: useCases.map((u) => ({ key: u.key, title: u.title })) },
    });
  }
  // un uso vietato possibile (risposta o deduzione) ferma le schede e crea subito l'attività urgente
  if (after.some((u) => u.state.stop === 'prohibited') && updated.status !== 'fermata') {
    return stopForProhibited(db, p, updated, after);
  }
  return updated;
}

// ------------------------------------------------------------------ uso vietato possibile (01 §6.5, CA-07)

/** T-202: scelta dal punto unico (il ruolo preferito, poi l'altro; mai gli esclusi). */
const personRoles = (role: 'compliance' | 'caio') => (role === 'compliance' ? ['compliance', 'caio'] : ['caio', 'compliance']);
/** Giro 23 (T-229): con le origini delle parti (chi ha compilato e i suoi legati, nei due versi). */
async function pickPerson(db: Tx, tenantId: string, role: 'compliance' | 'caio', parties: Parties): Promise<DeciderPick> {
  return pickDecider(db, tenantId, { roles: personRoles(role), parties });
}
const authorParties = (authorId: string | null) => partiesOf([authorId, 'ha compilato il Wizard']);

async function stopForProhibited(db: Tx, p: Principal, s: SessionRow, all: UseCaseRun[]): Promise<SessionRow> {
  const u = all.find((x) => x.state.stop === 'prohibited')!;
  const prop = proposalOf(u);
  const linked = s.systemId ? await getSystem(db, s.tenantId, s.systemId) : null;
  const inUse = u.run.F()['usecase.stage'] === 'in_use' || (!!linked && ['active', 'onboarding', 'pilot', 'suspended'].includes(linked.lifecycleStatus));
  const deciderRole = inUse ? 'caio' : 'compliance';
  const parties = authorParties(s.authorId);
  const pick = await pickPerson(db, s.tenantId, deciderRole, parties);
  const decider = pick.userId;
  const other = (await pickPerson(db, s.tenantId, deciderRole === 'caio' ? 'compliance' : 'caio', partiesOf([s.authorId, 'ha compilato il Wizard'], [decider, 'decide già']))).userId;
  const letters = art5Letters(prop.prohibitedLetters);
  const title = s.title ?? u.title ?? 'progetto senza titolo';
  const facts = [
    { label: 'Progetto', value: title },
    { label: 'Possibile uso vietato', value: `art. 5, lettera ${letters}` },
    { label: 'Perché', value: prop.reasons.map((r) => r.text).join('; ') },
    { label: 'Stato del progetto', value: inUse ? 'già in uso' : 'non ancora in uso' },
  ];
  const [task] = await db
    .insert(tasks)
    .values({
      tenantId: s.tenantId,
      systemId: linked?.id ?? null,
      kind: 'decision',
      category: 'wizard_prohibited',
      module: 'classification',
      title: `Possibile uso vietato: decidere su «${title}»`,
      summaryTitle: `Possibile uso vietato in «${title}»`,
      contextLabel: `Wizard · ${title}`,
      consequenceIfIgnored: inUse ? 'Se non decidi, un uso forse vietato resta attivo.' : 'Il progetto resta fermo finché non decidi.',
      note: `Segnalato dal Wizard sulle risposte di chi ha compilato. Leggi il racconto nell’esame prima di decidere.`,
      facts,
      dueDate: addDays(today(), 2),
      assigneeId: decider,
      requestedBy: s.authorId,
      assessedBy: s.authorId,
      // con impiego in uso solo le azioni che riducono l'esposizione (un uso già avviato non si sana con un percorso più leggero)
      allowedActions: inUse ? ['suspend', 'reject'] : ['reject', 'request_integration'],
      gate: [],
      effects: [],
      resolvesCondition: `wizard:${s.id}`,
    })
    .returning();
  if (!decider) await openDeciderMissing(db, s.tenantId, task, pick, { roles: personRoles(deciderRole), parties, what: `Possibile uso vietato in «${title}»` });
  if (other) {
    await db.insert(tasks).values({
      tenantId: s.tenantId,
      systemId: linked?.id ?? null,
      kind: 'action',
      category: 'wizard_prohibited_notice',
      module: 'classification',
      title: `Prendere visione: possibile uso vietato in «${title}»`,
      summaryTitle: `Possibile uso vietato in «${title}»`,
      contextLabel: `Wizard · ${title}`,
      note: 'Avviso urgente: la decisione è di un’altra persona; questa attività serve a saperlo subito.',
      facts,
      dueDate: addDays(today(), 2),
      assigneeId: other,
      requestedBy: s.authorId,
      resolvesCondition: `wizard:${s.id}`,
    });
  }
  await db.insert(wizardReviews).values({
    tenantId: s.tenantId,
    sessionId: s.id,
    useCase: u.key,
    systemId: linked?.id ?? null,
    taskId: task.id,
    proposal: proposalView(prop, [], { F: u.run.F(), bank: u.run.bank, today: today() }) as unknown as Record<string, unknown>,
    classification: { kind: 'prohibited', inUse },
    answersSnapshot: [...answersOf(s, u.key).values()].map((a) => ({ cardId: a.cardId, rows: a.rows })),
    storyVersion: currentStory(s)?.version ?? null,
    storySha256: currentStory(s)?.sha256 ?? null,
    bankVersion: s.bankVersion,
    rulesVersion: s.rulesVersion,
    catalogVersion: s.catalogVersion,
  });
  const [stopped] = await db
    .update(wizardSessions)
    .set({ status: 'fermata', updatedAt: new Date() })
    .where(and(eq(wizardSessions.tenantId, s.tenantId), eq(wizardSessions.id, s.id)))
    .returning();
  await recordEvent(db, p, s.tenantId, {
    action: 'wizard.stopped_prohibited',
    entityType: 'wizard_session',
    entityId: s.id,
    systemId: linked?.id ?? null,
    summary: `Wizard fermato su «${title}»: possibile uso vietato (art. 5, lettera ${letters}); avvisati Compliance e CAIO`,
    after: { letters: prop.prohibitedLetters, inUse, taskId: task.id, allowedActions: inUse ? ['suspend', 'reject'] : ['reject', 'request_integration'] },
  });
  return stopped;
}

// ------------------------------------------------------------------ invio (submit)

const SYSTEM_RESERVED = new Set(['aiActRoles', 'gdprRole', 'personalData', 'specialCategories']);

/** Fatti raccolti → campi dell'impiego (solo fatti NOTI del vocabolario del catalogo: un ignoto resta assente). */
function factsToSystemChanges(F: Facts, vocab: { key: string }[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const allowed = new Set(vocab.map((v) => v.key));
  for (const [k, v] of Object.entries(F)) {
    if (!k.startsWith('system.') || v === null || v === undefined) continue;
    const name = k.slice(7);
    if (name === 'personalData' || name === 'specialCategories') out[name] = v;
    else if (!SYSTEM_RESERVED.has(name) && allowed.has(k)) out[`profile.${name}`] = v;
  }
  return out;
}

/** Classificazione proposta in forma di campi dell'impiego (ruoli prudenti, primo punto dell'Allegato III). */
function classificationChanges(p: Proposal): Record<string, unknown> {
  const cat = p.proposedCategory === 'minimal|transparency_only' ? 'minimal' : p.proposedCategory;
  if (!['prohibited', 'high_risk', 'annex_iii_not_high_risk', 'transparency_only', 'minimal', 'out_of_scope'].includes(cat)) return {};
  const roles = [...new Set([...p.rolesCertain, ...p.rolesToConfirm])];
  return {
    aiActCategory: cat,
    highRiskRoute: p.route,
    annexIIIPoint: p.points[0] ?? null,
    ...(typeof p.art25 === 'boolean' ? { art25RoleShift: p.art25 } : {}),
    ...(roles.length ? { aiActRoles: roles } : {}),
  };
}

async function createSystemFromWizard(ctx: EngineCtx, name: string, applicationId: string | null, ownerId: string, sessionId: string, short?: string | null) {
  await ctx.db.execute(sql`select pg_advisory_xact_lock(hashtext(${'systems:' + ctx.tenantId}))`);
  const [{ max }] = await ctx.db
    .select({ max: sql<string | null>`max(case when ${aiSystems.code} ~ '^[0-9]+$' then ${aiSystems.code}::int end)` })
    .from(aiSystems)
    .where(eq(aiSystems.tenantId, ctx.tenantId));
  const code = String((Number(max) || 0) + 1).padStart(3, '0');
  const [s] = await ctx.db
    .insert(aiSystems)
    // giro 18 (voce 14): nome breve dal titolo dell'uso; il nome lungo resta anche come descrizione
    .values({ tenantId: ctx.tenantId, code, name, shortName: shortNameOf(short ?? name), description: name.length > 40 ? name : null, applicationId, ownerId, lifecycleStatus: 'draft', profile: {} })
    .returning();
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'system.created',
    entityType: 'ai_system',
    entityId: s.id,
    systemId: s.id,
    summary: `Censito l'impiego ${s.code} · ${s.name} (bozza) dalle risposte al Wizard`,
    after: { name, code, applicationId, origin: 'wizard', sessionId },
  });
  await evaluateSystem(ctx.db, ctx.tenantId, s.id, ctx.actor, { reason: 'Censimento dell’impiego dal Wizard' });
  return s;
}

export async function submitSession(db: Tx, p: Principal, id: string): Promise<SessionRow> {
  const s = await loadSession(db, p.tenantId, id, true);
  assertAuthor(p, s);
  assertEditable(s);
  const all = await runAll(db, s);
  const missing: string[] = [];
  if (!s.story?.trim()) missing.push('racconto');
  for (const u of all) {
    if (u.state.pending) missing.push(`scheda ${u.state.pending.card.id}${all.length > 1 ? ` di «${u.title}»` : ''}`);
    if (!u.title && !s.title) missing.push('nome del progetto');
  }
  if (missing.length) throw conflict('PROFILE_INCOMPLETE', `Prima di inviare mancano: ${[...new Set(missing)].join(', ')}`, { missing: [...new Set(missing)] });
  if (all.some((u) => u.state.stop === 'prohibited')) throw conflict('WIZARD_STOPPED', 'Un possibile uso vietato ferma l’invio: decide Compliance');

  const ctx: EngineCtx = { db, tenantId: p.tenantId, actor: p };
  const story = currentStory(s);
  const related = await relatedStops(db, s);
  const [t] = await db.select().from(tenants).where(eq(tenants.id, p.tenantId));
  let applicationId: string | null = null;
  if (all.length > 1 && s.title) {
    const [existing] = await db.select().from(applications).where(and(eq(applications.tenantId, p.tenantId), eq(applications.name, s.title)));
    applicationId = existing?.id ?? (await db.insert(applications).values({ tenantId: p.tenantId, name: s.title }).returning())[0].id;
  }
  const reviewParties = authorParties(s.authorId);
  const reviewPick = await pickPerson(db, p.tenantId, 'compliance', reviewParties);
  const reviewer = reviewPick.userId;
  const useCases = [...s.useCases];
  const created: { systemId: string; taskId: string }[] = [];
  // 0.8.0: proposte e segnali del modello entrano nella proposta congelata (avvisi, motivi d'esame), mai nell'esito
  const assistD = await deriveFull(db, s, await loadAssist(db, s.tenantId, s.id), all);
  for (const u of all) {
    const prop = proposalOf(u);
    const frozenView = overlayProposal(proposalView(prop, [], { F: u.run.F(), bank: u.run.bank, today: today() }) as unknown as Record<string, unknown>, assistD, u.key);
    const assistFacts = [
      ...((frozenView.alerts as { text: string }[] | undefined) ?? []).map((x) => ({ label: 'Attenzione (dal racconto)', value: x.text })),
      ...assistD.signals.filter((x) => (!x.useCase || x.useCase === u.key) && x.kind !== 'possible_prohibited_practice').slice(0, 6).map((x) => ({ label: 'Segnale dell’assistente', value: x.text })),
    ];
    const name = all.length > 1 ? `${s.title ?? 'Progetto'} · ${u.title}` : (u.title ?? s.title)!;
    let sys = u.systemId ? await getSystem(db, p.tenantId, u.systemId) : null;
    const isNew = !sys;
    if (!sys) sys = await createSystemFromWizard(ctx, name.slice(0, 200), applicationId, s.authorId, s.id, u.title ?? s.title);
    const locked = (await lockSystem(db, p.tenantId, sys.id))!;
    // 1) fatti: stessi meccanismi di POST /systems (creazione) e PATCH /systems/:id
    const rationale = `Risposte al Wizard (sessione del ${s.createdAt.toISOString().slice(0, 10)}, banca ${s.bankVersion})`;
    // una dichiarazione già aperta sull'impiego (non nata da questo Wizard) va decisa prima: le due non si uniscono
    if (!isNew) {
      const other = await pendingDeclaration(db, p.tenantId, sys.id);
      if (other) {
        throw conflict('DECLARATION_PENDING', `Su ${sys.name} c’è già una dichiarazione in attesa di conferma: va decisa prima di inviare il Wizard`, { declarationId: other.id, taskId: other.taskId });
      }
    }
    const r = await submitChanges(ctx, locked, factsToSystemChanges(u.run.F(), t.profileFacts), rationale, { mode: isNew ? 'creation' : 'patch', viaWizard: true });
    // 2) classificazione proposta: subito solo se non riduce gli obblighi su un impiego nuovo; altrimenti all'esame
    const cls = classificationChanges(prop);
    const current = (await getSystem(db, p.tenantId, sys.id))!;
    let appliedAtSubmit = false;
    if (Object.keys(cls).length && isNew) {
      const preview = await previewObligations(db, p.tenantId, current, cls);
      if (!preview.removed.length && !preview.postponed.length) {
        await applyChanges(ctx, current, cls, `${rationale}: classificazione proposta dal motore, da confermare da Compliance`, 'direct');
        appliedAtSubmit = true;
      }
    }
    const fresh = (await getSystem(db, p.tenantId, sys.id))!;
    const snapshot = Object.fromEntries(Object.keys(cls).map((k) => [k, (fresh as Record<string, unknown>)[k] ?? null]));
    if (isNew) await startWorkflow(ctx, { key: 'system_onboarding', systemId: sys.id, rationale: 'Avviato dall’invio del Wizard' });
    // 3) esame di Compliance: decisione con la condizione rigida «racconto letto»
    const [review] = await db
      .insert(wizardReviews)
      .values({
        tenantId: p.tenantId,
        sessionId: s.id,
        useCase: u.key,
        systemId: sys.id,
        proposal: frozenView,
        classification: { kind: 'classification', changes: cls, appliedAtSubmit, snapshot, returnedCard: s.returnedCard ?? null },
        declarationId: r.declaration?.id ?? null,
        answersSnapshot: [...answersOf(s, u.key).values()].map((a) => ({ cardId: a.cardId, rows: a.rows })),
        storyVersion: story?.version ?? null,
        storySha256: story?.sha256 ?? null,
        bankVersion: s.bankVersion,
        rulesVersion: s.rulesVersion,
        catalogVersion: s.catalogVersion,
      })
      .returning();
    const [task] = await db
      .insert(tasks)
      .values({
        tenantId: p.tenantId,
        systemId: sys.id,
        kind: 'decision',
        category: 'wizard_review',
        module: 'classification',
        title: `Esaminare la proposta del Wizard su «${fresh.name}»`,
        summaryTitle: `Esaminare ${fresh.name}: ${prop.proposedCategory === 'da_determinare' ? 'non ancora inquadrabile' : `proposta ${CATEGORY_TEXT[prop.proposedCategory]}`}`,
        contextLabel: `Wizard · ${fresh.name}`,
        consequenceIfIgnored: 'Finché non decidi la classificazione resta proposta e gli obblighi restano quelli prudenti.',
        note: (frozenView.examRequired as { text?: string } | null)?.text
          ? `Esame obbligatorio: ${(frozenView.examRequired as { text: string }).text}`
          : assistD.used
            ? 'Il racconto l’ha letto un modello di AI che propone e non decide: leggilo prima di confermare.'
            : 'Modalità guidata: leggi il racconto prima di confermare.',
        facts: [
          ...((frozenView.alerts as unknown[] | undefined)?.length ? assistFacts.slice(0, 1) : []),
          { label: 'Esito proposto', value: CATEGORY_TEXT[prop.proposedCategory] },
          ...((frozenView.exam as { motives: { text: string }[] }).motives ?? []).map((m) => ({ label: 'Motivo d’esame', value: m.text })),
          ...((frozenView.exam as { questions: { text: string }[] }).questions ?? []).map((q, i) => ({ label: `Domanda ${i + 1}`, value: q.text })),
          ...((frozenView.alerts as unknown[] | undefined)?.length ? assistFacts.slice(1) : assistFacts),
          ...stopSignals(related).map((x) => ({ label: x.strength === 'project' ? 'Attenzione: stesso progetto fermato prima' : 'Nota: altre sessioni dello stesso autore fermate', value: x.text })),
        ],
        dueDate: addDays(today(), 7),
        assigneeId: reviewer,
        requestedBy: s.authorId,
        assessedBy: s.authorId,
        allowedActions: ['approve', 'request_integration'],
        gate: [{ key: 'wizard_story_read', type: 'wizard_story_read', label: 'Racconto letto, persone e finalità verificate', params: { reviewId: review.id } }],
        effects: [],
        resolvesCondition: `wizard:${s.id}`,
      })
      .returning();
    await db.update(wizardReviews).set({ taskId: task.id }).where(and(eq(wizardReviews.tenantId, p.tenantId), eq(wizardReviews.id, review.id)));
    if (!reviewer) await openDeciderMissing(db, p.tenantId, task, reviewPick, { roles: personRoles('compliance'), parties: reviewParties, what: `Esame del Wizard su «${fresh.name}»` });
    // T-93, SEC-W18: la dichiarazione dei fatti nata dall'invio NON ha un'attività di conferma propria: si conferma
    // solo con l'esame (stesso gate di lettura del racconto). La sua attività separata è annullata e collegata all'esame.
    if (r.declaration) {
      if (r.declaration.taskId) await cancelTask(ctx, r.declaration.taskId, 'confirmed_only_by_wizard_review');
      await db
        .update(profileDeclarations)
        .set({ taskId: task.id })
        .where(and(eq(profileDeclarations.tenantId, p.tenantId), eq(profileDeclarations.id, r.declaration.id)));
    }
    const i = useCases.findIndex((x) => x.key === u.key);
    useCases[i] = { ...useCases[i], systemId: sys.id };
    created.push({ systemId: sys.id, taskId: task.id });
  }
  // le richieste di rivedere una risposta sono soddisfatte dal nuovo invio
  await db
    .update(tasks)
    .set({ status: 'done', outcome: 'resubmitted', completedBy: p.userId, completedAt: new Date() })
    .where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.category, 'wizard_return'), eq(tasks.resolvesCondition, `wizard:${s.id}`), eq(tasks.status, 'open')));
  const [updated] = await db
    .update(wizardSessions)
    .set({ status: 'inviata', useCases, submittedAt: new Date(), returnedCard: null, updatedAt: new Date() })
    .where(and(eq(wizardSessions.tenantId, p.tenantId), eq(wizardSessions.id, s.id)))
    .returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'wizard.submitted',
    entityType: 'wizard_session',
    entityId: s.id,
    systemId: created[0]?.systemId ?? null,
    summary: `${p.name} ha inviato a Compliance la proposta del Wizard${s.title ? ` per «${s.title}»` : ''}, dichiarando che le risposte descrivono il sistema come funziona davvero`,
    after: { declaration: true, systems: created, bankVersion: s.bankVersion, rulesVersion: s.rulesVersion },
  });
  return updated;
}

// ------------------------------------------------------------------ esame di Compliance

async function reviewsOf(db: Tx, s: SessionRow): Promise<ReviewRow[]> {
  return db
    .select()
    .from(wizardReviews)
    .where(and(eq(wizardReviews.tenantId, s.tenantId), eq(wizardReviews.sessionId, s.id)))
    // residuo T-192 (test instabile): stesso istante di creazione (stessa transazione) → un esame sostituito è sempre
    // più vecchio di quello che lo sostituisce; poi caso d'uso e id, per un ordine deterministico tra un'esecuzione e l'altra
    .orderBy(desc(wizardReviews.createdAt), sql`(${wizardReviews.outcome} = 'superseded')`, asc(wizardReviews.useCase), desc(wizardReviews.id));
}

async function assertReviewer(db: Tx, p: Principal, s: SessionRow): Promise<void> {
  // giro 23 (T-229): né chi ha compilato né chi è legato a lui per origine (nei due versi)
  const why = await partyReasonOf(db, p.tenantId, authorParties(s.authorId), p.userId);
  if (why) {
    throw new AppError(403, 'SEGREGATION_OF_DUTIES', `Chi ha compilato la sessione non può esaminarla: deve farlo un’altra persona (${why})`, { sessionId: s.id, rule: 'SoD-ORI-1', partyReason: why });
  }
  if (!REVIEWER_ROLES.includes(p.role)) throw forbidden('L’esame lo fanno Compliance o il CAIO');
}

export async function registerStoryRead(
  db: Tx,
  p: Principal,
  id: string,
  note: string,
  extra: { quote?: string; answers?: { code: string; answer: string }[] } = {},
): Promise<SessionRow> {
  const s = await loadSession(db, p.tenantId, id, true);
  await assertReviewer(db, p, s);
  if (!['inviata', 'in_esame', 'fermata'].includes(s.status)) throw conflict('WIZARD_NOT_IN_REVIEW', 'La sessione non è in attesa dell’esame', { status: s.status });
  if (!s.story?.trim()) throw conflict('WIZARD_NO_STORY', 'La sessione non ha un racconto da leggere');
  const pending = (await reviewsOf(db, s)).filter((r) => r.outcome === 'pending');
  const story = currentStory(s)!;
  // R4-05 (0.6.3), T-102/T-103 (0.6.4): la nota segue la guida dell'esame; la citazione accettata si conserva
  let quote: string | null = null;
  const guides = pending.map((r) => examGuide(r.proposal as Record<string, unknown>));
  for (const g of guides) quote = checkReadNote(s.story ?? '', note, extra, g) ?? quote;
  if (!quote && extra.quote) quote = extra.quote.trim();
  const read = {
    by: p.userId,
    at: new Date().toISOString(),
    note,
    version: story.version,
    sha256: story.sha256,
    ...(quote ? { quote } : {}),
    ...(extra.answers?.length ? { answers: extra.answers.map((a) => ({ code: a.code, answer: a.answer.trim() })) } : {}),
  };
  for (const r of pending) {
    await db
      .update(wizardReviews)
      .set({ storyReads: [...r.storyReads.filter((x) => x.by !== p.userId), read] })
      .where(and(eq(wizardReviews.tenantId, p.tenantId), eq(wizardReviews.id, r.id)));
  }
  const status = s.status === 'inviata' ? 'in_esame' : s.status;
  const [u] = await db
    .update(wizardSessions)
    .set({ status, updatedAt: new Date() })
    .where(and(eq(wizardSessions.tenantId, p.tenantId), eq(wizardSessions.id, s.id)))
    .returning();
  await recordEvent(db, p, p.tenantId, {
    action: 'wizard.story_read',
    entityType: 'wizard_session',
    entityId: s.id,
    systemId: pending[0]?.systemId ?? s.systemId,
    summary: `${p.name} ha letto il racconto: persone e finalità verificate${s.title ? ` per «${s.title}»` : ''}`,
    rationale: note,
    // T-102 (0.6.4): ciò che serve a chi controlla: versione e impronta lette, citazione, risposte alle domande guida,
    // tipo d'esame. Il racconto intero non entra nel registro (resta nella sessione, visibile all'auditor)
    after: {
      reviews: pending.map((r) => r.id),
      storyVersion: story.version,
      storySha256: story.sha256,
      storyUpdatedAt: s.storyUpdatedAt?.toISOString() ?? null,
      examKind: guides.some((g) => g.kind === 'specific') ? 'specific' : 'routine',
      quoteRequired: guides.some((g) => g.quoteRequired),
      categories: pending.map((r) => String((r.proposal as { category?: string }).category ?? '')),
      quote,
      answers: read.answers ?? [],
    },
  });
  return u;
}

export async function returnToAuthor(
  db: Tx,
  p: Principal,
  id: string,
  body: { useCase?: string; cardId: string; quote: string; note: string },
): Promise<SessionRow> {
  const s = await loadSession(db, p.tenantId, id, true);
  await assertReviewer(db, p, s);
  if (!['inviata', 'in_esame', 'fermata'].includes(s.status)) throw conflict('WIZARD_NOT_IN_REVIEW', 'La sessione non è in attesa dell’esame', { status: s.status });
  const all = await runAll(db, s);
  const uc = body.useCase ? all.find((u) => u.key === body.useCase) : all.find((u) => u.state.asked.includes(body.cardId));
  if (!uc || !uc.state.asked.includes(body.cardId)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Si rimanda solo una scheda a cui l’autore ha già risposto', { field: 'cardId' });
  }
  // la frase deve stare davvero nel racconto (come le citazioni, SEC-W02)
  if (body.quote && !(s.story ?? '').includes(body.quote)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'La frase citata non compare nel racconto', { field: 'quote' });
  }
  const review = (await reviewsOf(db, s)).find((r) => r.outcome === 'pending' && r.useCase === uc.key && r.taskId);
  if (!review) throw conflict('WIZARD_NOT_IN_REVIEW', 'Nessun esame aperto per questo impiego');
  await db
    .update(wizardSessions)
    .set({ returnedCard: { useCase: uc.key, cardId: body.cardId, quote: body.quote, note: body.note, by: p.userId, at: new Date().toISOString() } })
    .where(and(eq(wizardSessions.tenantId, p.tenantId), eq(wizardSessions.id, s.id)));
  // la decisione passa dal motore: assegnatario, registro della decisione, gestore dell'attività
  await decide({ db, tenantId: p.tenantId, actor: p }, review.taskId!, { action: 'request_integration', rationale: body.note, conditions: [] });
  return loadSession(db, p.tenantId, s.id);
}

/** Rimanda all'autore: stato `rimandata` e attività per l'autore (scheda e frase del racconto, se indicate). */
async function sendBack(ctx: EngineCtx, s: SessionRow, review: ReviewRow, rationale: string): Promise<void> {
  await ctx.db
    .update(wizardSessions)
    .set({ status: 'rimandata', updatedAt: new Date() })
    .where(and(eq(wizardSessions.tenantId, ctx.tenantId), eq(wizardSessions.id, s.id)));
  const fresh = await loadSession(ctx.db, ctx.tenantId, s.id);
  const rc = fresh.returnedCard;
  const card = rc ? bankOf(s).cardById.get(rc.cardId) : null;
  await ctx.db.insert(tasks).values({
    tenantId: ctx.tenantId,
    systemId: review.systemId,
    kind: 'action',
    category: 'wizard_return',
    module: 'classification',
    title: card ? `Rivedere la risposta «${card.title}» nel Wizard` : `Rivedere le risposte al Wizard${s.title ? ` su «${s.title}»` : ''}`,
    summaryTitle: 'Compliance ti chiede di rivedere una risposta',
    contextLabel: `Wizard · ${s.title ?? 'progetto'}`,
    note: rc?.quote ? `Dal tuo racconto: «${rc.quote}». ${rationale}` : rationale,
    facts: card ? [{ label: 'Scheda', value: card.title }] : [],
    dueDate: addDays(today(), 7),
    assigneeId: s.authorId,
    requestedBy: ctx.actor?.userId ?? null,
    resolvesCondition: `wizard:${s.id}`,
  });
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'wizard.returned',
    entityType: 'wizard_session',
    entityId: s.id,
    systemId: review.systemId,
    summary: card ? `Compliance ha rimandato all’autore la scheda «${card.title}»` : 'Compliance ha rimandato all’autore le risposte del Wizard',
    rationale,
    after: { cardId: rc?.cardId ?? null, quote: rc?.quote ?? null },
  });
  // giro 18 (voce 22): l'autore lo sa subito, con il collegamento alla sessione e il testo pronto
  await notifyAuthor(ctx, s, {
    event: 'wizard.returned',
    title: `${ctx.actor?.name ?? 'Compliance'} ti chiede di rivedere ${card ? `la risposta «${card.title}»` : 'le risposte'} su «${s.title ?? 'il tuo progetto'}»`,
    body: `${rc?.quote ? `Dal tuo racconto: «${rc.quote}». ` : ''}Motivo: ${rationale} Che cosa fare: apri la sessione del Wizard, rispondi di nuovo e rimandala a Compliance entro il ${dateText(addDays(today(), 7))}.`,
  });
}

/** Avviso all'autore della sessione (giro 18, voce 22): collegamento alla sessione e testo pronto da leggere. */
async function notifyAuthor(ctx: EngineCtx, s: SessionRow, n: { event: string; title: string; body: string }) {
  if (!s.authorId || s.authorId === ctx.actor?.userId) return;
  const { enqueueNotification } = await import('../notifications/index.js');
  await enqueueNotification(ctx.db, ctx.tenantId, { userIds: [s.authorId], event: n.event, title: n.title, body: n.body, link: { kind: 'wizard_session', id: s.id } });
}

async function closeReview(ctx: EngineCtx, review: ReviewRow, outcome: string, rationale: string) {
  await ctx.db
    .update(wizardReviews)
    .set({ outcome, decidedBy: ctx.actor?.userId ?? null, decidedAt: new Date(), decisionRationale: rationale })
    .where(and(eq(wizardReviews.tenantId, ctx.tenantId), eq(wizardReviews.id, review.id)));
}

async function reviewByTask(ctx: EngineCtx, taskId: string): Promise<{ review: ReviewRow; session: SessionRow }> {
  const [review] = await ctx.db.select().from(wizardReviews).where(and(eq(wizardReviews.tenantId, ctx.tenantId), eq(wizardReviews.taskId, taskId))).for('update');
  if (!review || review.outcome !== 'pending') throw conflict('WIZARD_NOT_IN_REVIEW', 'L’esame non è più aperto');
  const session = await loadSession(ctx.db, ctx.tenantId, review.sessionId, true);
  return { review, session };
}

/** Decisione sull'esame: `approve` (gate: racconto letto da chi conferma) o `request_integration` (rimanda). */
registerStandaloneHandler('wizard_review', async (ctx, task, input) => {
  const { review, session } = await reviewByTask(ctx, task.id);
  const sys = review.systemId ? await lockSystem(ctx.db, ctx.tenantId, review.systemId) : null;
  let decl = null;
  if (review.declarationId) {
    const [d] = await ctx.db
      .select()
      .from(profileDeclarations)
      .where(and(eq(profileDeclarations.tenantId, ctx.tenantId), eq(profileDeclarations.id, review.declarationId)))
      .for('update');
    if (d?.status === 'pending') decl = d;
  }
  if (input.action === 'request_integration') {
    await closeReview(ctx, review, 'returned', input.rationale);
    if (decl && sys) {
      await resolveDeclaration(ctx, sys, decl, { action: 'request_integration', rationale: input.rationale }, { viaWizardReview: true });
      if (decl.taskId && decl.taskId !== task.id) await cancelTask(ctx, decl.taskId, 'declaration_rejected_by_wizard_review');
    }
    await sendBack(ctx, session, review, input.rationale);
    return;
  }
  if (!sys) throw conflict('WIZARD_NOT_IN_REVIEW', 'L’impiego dell’esame non esiste più');
  // 1) i fatti che riducono gli obblighi: stessi controlli della dichiarazione (dati di partenza, effetto mostrato)
  if (decl) {
    // la dichiarazione può contenere anche una correzione di chi ora decide (PATCH unito alla stessa proposta):
    // chi ha dichiarato non conferma (segregazione)
    const declWhy = ctx.actor ? await partyReasonOf(ctx.db, ctx.tenantId, partiesOf([decl.declaredBy, 'ha dichiarato le modifiche da confermare']), ctx.actor.userId, task.id) : null;
    if (declWhy) {
      throw new AppError(403, 'SEGREGATION_OF_DUTIES', 'Nella proposta da confermare ci sono modifiche dichiarate da te (o da chi è legato a te per origine): deve confermarle un’altra persona', { declarationId: decl.id, rule: 'SoD-ORI-1', partyReason: declWhy });
    }
    await resolveDeclaration(ctx, sys, decl, { action: 'approve', rationale: input.rationale }, { viaWizardReview: true });
    if (decl.taskId && decl.taskId !== task.id) await cancelTask(ctx, decl.taskId, 'declaration_confirmed_by_wizard_review');
  }
  // 2) la classificazione proposta: si applica se nessuno l'ha corretta nel frattempo
  const cls = review.classification as { changes: Record<string, unknown>; appliedAtSubmit: boolean; snapshot: Record<string, unknown> };
  let s = (await getSystem(ctx.db, ctx.tenantId, sys.id))!;
  const corrected = Object.keys(cls.snapshot ?? {}).some((k) => JSON.stringify((s as Record<string, unknown>)[k] ?? null) !== JSON.stringify(cls.snapshot[k] ?? null));
  let outcome = 'confirmed';
  if (corrected) outcome = 'confirmed_with_correction';
  else if (Object.keys(cls.changes ?? {}).length) {
    if (!cls.appliedAtSubmit) {
      await applyChanges(ctx, s, cls.changes, `Classificazione proposta dal Wizard confermata dopo l’esame: ${input.rationale}`, 'confirmed');
      s = (await getSystem(ctx.db, ctx.tenantId, sys.id))!;
    }
    await ctx.db.update(aiSystems).set({ aiActClassStatus: 'confirmed', updatedAt: new Date() }).where(and(eq(aiSystems.tenantId, ctx.tenantId), eq(aiSystems.id, sys.id)));
    await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
      action: 'system.classification_confirmed',
      entityType: 'ai_system',
      entityId: sys.id,
      systemId: sys.id,
      summary: `Classificazione di ${s.name} confermata dopo l’esame del Wizard: ${AI_ACT_CATEGORY_TEXT[String(cls.changes.aiActCategory)] ?? 'categoria'}`,
      rationale: input.rationale,
      before: { aiActClassStatus: s.aiActClassStatus },
      after: { aiActClassStatus: 'confirmed', ...cls.changes, reviewId: review.id },
    });
  }
  await closeReview(ctx, review, outcome, input.rationale);
  const open = (await reviewsOf(ctx.db, session)).filter((r) => r.outcome === 'pending' && r.id !== review.id);
  if (!open.length) {
    await ctx.db.update(wizardSessions).set({ status: 'confermata', updatedAt: new Date() }).where(and(eq(wizardSessions.tenantId, ctx.tenantId), eq(wizardSessions.id, session.id)));
  }
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'wizard.review_confirmed',
    entityType: 'wizard_session',
    entityId: session.id,
    systemId: sys.id,
    summary: corrected
      ? `Esame del Wizard chiuso su ${s.name}: la categoria era già stata corretta da Compliance, resta quella corretta`
      : `Esame del Wizard chiuso su ${s.name}: proposta confermata dopo la lettura del racconto`,
    rationale: input.rationale,
    after: { reviewId: review.id, outcome },
  });
  // giro 18 (voce 22): avviso all'autore, con che cosa è stato confermato (o cambiato) e che cosa fare ora
  const proposed = String((review.proposal as { categoryText?: string }).categoryText ?? 'l’inquadramento proposto');
  const now = s.aiActCategory ? AI_ACT_CATEGORY_TEXT[String(s.aiActCategory)] ?? proposed : proposed;
  await notifyAuthor(ctx, session, {
    event: corrected ? 'wizard.review_corrected' : 'wizard.review_confirmed',
    title: corrected
      ? `${ctx.actor?.name ?? 'Compliance'} ha cambiato l’inquadramento di «${s.name}»: ora è «${now}»`
      : `${ctx.actor?.name ?? 'Compliance'} ha confermato l’inquadramento di «${s.name}»: ${proposed}`,
    body: `${corrected ? `La proposta del Wizard era «${proposed}»; vale quella decisa da Compliance. ` : ''}Motivo: ${input.rationale} Che cosa fare ora: apri la scheda del progetto e prepara i documenti indicati.`,
  });
});

async function cancelTask(ctx: EngineCtx, taskId: string, outcome: string) {
  await ctx.db
    .update(tasks)
    .set({ status: 'cancelled', outcome, completedAt: new Date() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, taskId), eq(tasks.status, 'open')));
}

/** Decisione sul possibile uso vietato: sospendere, respingere (l'uso non si avvia) o rimandare all'autore. */
registerStandaloneHandler('wizard_prohibited', async (ctx, task, input) => {
  const { review, session } = await reviewByTask(ctx, task.id);
  if (input.action === 'request_integration') {
    await closeReview(ctx, review, 'returned', input.rationale);
    await sendBack(ctx, session, review, input.rationale);
    return;
  }
  // prima si chiude questo esame (deciso qui), poi si cambia lo stato dell'impiego
  await closeReview(ctx, review, 'rejected', input.rationale);
  if (session.systemId) {
    await applyEffects(
      ctx,
      session.systemId,
      [{ type: 'set_system', fields: { lifecycleStatus: input.action === 'suspend' ? 'suspended' : 'retired' } }],
      {},
      input,
      input.action === 'suspend' ? 'sospensione per possibile uso vietato' : 'possibile uso vietato respinto',
    );
  }
  await ctx.db
    .update(wizardSessions)
    .set({
      status: 'chiusa',
      closedKind: input.action === 'suspend' ? 'prohibited_suspended' : 'prohibited_rejected',
      closedBy: ctx.actor?.userId ?? null,
      closedAt: new Date(),
      closedReason: input.rationale,
      updatedAt: new Date(),
    })
    .where(and(eq(wizardSessions.tenantId, ctx.tenantId), eq(wizardSessions.id, session.id)));
  await ctx.db
    .update(tasks)
    .set({ status: 'done', outcome: 'decided_elsewhere', completedAt: new Date() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.category, 'wizard_prohibited_notice'), eq(tasks.resolvesCondition, `wizard:${session.id}`), eq(tasks.status, 'open')));
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'wizard.closed',
    entityType: 'wizard_session',
    entityId: session.id,
    systemId: session.systemId,
    summary:
      input.action === 'suspend'
        ? `Possibile uso vietato: l’impiego è sospeso e la sessione del Wizard è chiusa`
        : `Possibile uso vietato: il progetto non si avvia e la sessione del Wizard è chiusa`,
    rationale: input.rationale,
    after: { action: input.action },
  });
  await notifyAuthor(ctx, session, {
    event: 'wizard.prohibited_decided',
    title: `Possibile uso vietato in «${session.title ?? 'il tuo progetto'}»: ${input.action === 'suspend' ? 'l’impiego è sospeso' : 'il progetto non si avvia'}`,
    body: `Ha deciso ${ctx.actor?.name ?? 'Compliance'}. Motivo: ${input.rationale} La sessione del Wizard è chiusa: per un progetto diverso apri una sessione nuova.`,
  });
});

/** Condizione rigida dell'esame: chi decide ha registrato «racconto letto» (solo dall'endpoint story-read). */
CONDITION_TYPES.wizard_story_read = async (spec, ctx) => {
  const reviewId = String(spec.params?.reviewId ?? '');
  const [r] = await ctx.db
    .select({ reads: wizardReviews.storyReads, sha: wizardReviews.storySha256, version: wizardReviews.storyVersion, proposal: wizardReviews.proposal })
    .from(wizardReviews)
    .where(and(eq(wizardReviews.tenantId, ctx.tenantId), eq(wizardReviews.id, reviewId)));
  // una lettura vale per la versione del racconto che ha letto (impronta), non per le successive (T-94)
  const mine = r?.reads.find((x) => x.by === ctx.actorId);
  if (mine && (!r.sha || mine.sha256 === r.sha) && examGuide(r.proposal).quoteRequired && !mine.quote) {
    return {
      satisfied: false,
      detail: 'L’esito proposto è meno grave di «alto rischio»: la lettura deve citare la frase del racconto da cui hai capito di che cosa si tratta. Registrala di nuovo con la citazione.',
      evidenceId: null,
      summary: 'manca la citazione del racconto',
    };
  }
  if (mine && (!r.sha || mine.sha256 === r.sha)) {
    return { satisfied: true, detail: `Racconto (versione ${mine.version ?? r.version ?? 1}) letto il ${mine.at.slice(0, 10)}: ${mine.note}`, evidenceId: null };
  }
  if (mine) {
    return {
      satisfied: false,
      detail: `Hai letto la versione ${mine.version ?? '?'} del racconto, ma la proposta riguarda la versione ${r.version}: leggila e registralo di nuovo.`,
      evidenceId: null,
      summary: 'racconto cambiato dopo la lettura',
    };
  }
  const others = (r?.reads ?? []).map((x) => ctx.names.get(x.by) ?? 'un’altra persona');
  return {
    satisfied: false,
    detail: others.length
      ? `Il racconto l’ha letto ${others.join(', ')}, non chi decide: chi conferma deve leggerlo e registrarlo («Ho letto il racconto»).`
      : 'Chi conferma deve prima leggere il racconto e registrarlo («Ho letto il racconto»).',
    evidenceId: null,
    summary: 'racconto da leggere',
  };
};

// ------------------------------------------------------------------ viste

export async function sessionView(db: Tx, p: Principal, s: SessionRow) {
  const all = await runAll(db, s);
  const names = await userNames(db, s.tenantId);
  const reviews = await reviewsOf(db, s);
  const openReview = reviews.find((r) => r.outcome === 'pending');
  const [reviewTask] = openReview?.taskId ? await db.select().from(tasks).where(and(eq(tasks.tenantId, s.tenantId), eq(tasks.id, openReview.taskId))) : [];
  const isAuthor = s.authorId === p.userId;
  const cat = wizardCatalog();
  const rules = rulesCheck(s);
  const live = AUTHOR_EDITABLE.includes(s.status);
  // 0.8.0: il modello nella sessione (proposte con citazione come suggerimenti, segnali, avvisi sull'esito)
  const assist = await loadAssist(db, s.tenantId, s.id);
  const d = await deriveFull(db, s, assist, all);
  const useCases = all.map((u) => {
    const complete = !u.state.pending;
    let proposal: Record<string, unknown> | null = null;
    // dopo l'invio vale la proposta congelata all'invio (quella esaminata): un esito già esaminato non cambia in silenzio
    const frozen = !live ? reviews.find((r) => r.useCase === u.key) : undefined;
    if (frozen) {
      proposal = { ...afterSubmit(frozen.proposal as Record<string, unknown>), frozen: true, evaluatedWith: { bank: frozen.bankVersion, rules: frozen.rulesVersion, catalog: frozen.catalogVersion } };
    } else if (complete) {
      const prop = proposalOf(u);
      const candidates = [...[...u.state.facts.entries()].filter(([, r]) => r.status === 'unknown').map(([k]) => k), ...Object.keys(u.run.bank.deferredFacts)];
      proposal = overlayProposal(
        {
          ...proposalView(prop, decisiveUnknowns(u.run.F(), candidates, cat, today()), { F: u.run.F(), bank: u.run.bank, today: today() }),
          frozen: false,
          evaluatedWith: { bank: s.bankVersion, rules: WIZARD_RULES_VERSION, catalog: `${cat.taxonomyVersion}/${cat.rulesVersion}` },
        },
        d,
        u.key,
      );
    }
    const baseCard = u.state.pending ? cardView(u.state.pending.card, u.state.pending.rows, u.state.pending.previous) : reopenedCard(s, u);
    return {
      key: u.key,
      title: u.title,
      systemId: u.systemId,
      stop: u.state.stop,
      complete,
      // R4-08 (0.6.3): il contatore conta le domande (schede), non le righe; la stima si ricalcola a ogni risposta
      progress: { answered: u.state.answersCount, estimatedTotal: estimateTotal(u.run, u.state), cardsAnswered: u.state.asked.length, questions: u.state.asked.length, estimatedQuestions: estimateCards(u.run, u.state) },
      nextCard: baseCard ? withUses(withAssist(baseCard, u, d, assist, all.length === 1, live), s, u, all) : baseCard,
      answeredCards: u.state.asked.map((id) => ({ id, title: u.run.bank.cardById.get(id)!.title })),
      // 0.6.2: anche prima delle domande sulle persone l'esito parziale dice quali fatti contano già
      understood: understood(u.run.bank, u.state.facts, mattersOf(proposal ?? partialProposal(u)), { complete }),
      signals: u.state.signals,
      proposal,
    };
  });
  const current = useCases.find((u) => u.nextCard) ?? useCases[0];
  const assistant = await assistantView(db, s, assist, d, isAuthor);
  // T-111: la vista restituisce il racconto, i messaggi e le citazioni del modello; chi non è l'autore (né l'assegnatario
  // dell'esame aperto) lascia un evento wizard.session_viewed, senza testo. L'interfaccia non cambia.
  if (!isAuthor && (s.story?.trim() || assistant.messages.length || assistant.proposals.length)) await recordStoryConsultation(db, p, s.id, 'session');
  return {
    id: s.id,
    status: s.status,
    statusText: STATUS_TEXT[s.status] ?? s.status,
    mode: s.mode,
    title: s.title,
    systemId: s.systemId,
    author: { id: s.authorId, name: names.get(s.authorId) ?? null },
    isAuthor,
    versions: { bank: s.bankVersion, rules: s.rulesVersion, catalog: s.catalogVersion },
    rulesCheck: rules,
    story: { text: s.story, updatedAt: s.storyUpdatedAt?.toISOString() ?? null, version: currentStory(s)?.version ?? null, versions: storyVersionsOf(s).length },
    screen: withAlert(screenOf(s, p, useCases, current, reviewTask ? { assigneeName: reviewTask.assigneeId ? names.get(reviewTask.assigneeId) ?? null : null, dueDate: reviewTask.dueDate } : null, sessionProgress(s, all)), useCases),
    // 0.8.0: il modello in questa sessione (modalità, avviso semplice, conversazione, proposte da rivedere)
    assistant,
    currentUseCase: current?.key ?? null,
    // R4-08 (0.6.3): stima della sessione intera, ricalcolata quando la conversazione si divide in più impieghi
    progress: (({ remaining: _r, ...x }) => x)(sessionProgress(s, all)),
    useCases,
    review: openReview
      ? {
          id: openReview.id,
          taskId: openReview.taskId,
          assigneeId: reviewTask?.assigneeId ?? null,
          assigneeName: reviewTask?.assigneeId ? names.get(reviewTask.assigneeId) ?? null : null,
          dueDate: reviewTask?.dueDate ?? null,
          dueDateText: reviewTask?.dueDate ? dateText(reviewTask.dueDate) : null,
          storyReadBy: openReview.storyReads.map((r) => ({ id: r.by, name: names.get(r.by) ?? null, at: r.at })),
        }
      : null,
    returned: s.returnedCard
      ? { useCase: s.returnedCard.useCase, cardId: s.returnedCard.cardId, quote: s.returnedCard.quote, note: s.returnedCard.note, byName: names.get(s.returnedCard.by) ?? null, at: s.returnedCard.at }
      : null,
    submittedAt: s.submittedAt?.toISOString() ?? null,
    // giro 18 (voce 21): chi ha chiuso la sessione, quando e perché (null se non è chiusa)
    closure: closureOf(s, names),
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}

const CLOSED_KIND_TEXT: Record<string, string> = {
  closed_without_submit: 'chiusa senza invio',
  prohibited_rejected: 'possibile uso vietato: il progetto non si avvia',
  prohibited_suspended: 'possibile uso vietato: l’impiego è sospeso',
  review_cancelled: 'esame annullato: l’impiego non è più attivo',
  expired: `scaduta dopo ${SESSION_TTL_DAYS} giorni senza attività`,
};

/** Chi ha chiuso la sessione e perché (giro 18, voce 21). */
export function closureOf(s: SessionRow, names: Map<string, string>) {
  if (!s.closedKind) return null;
  return {
    kind: s.closedKind,
    kindText: CLOSED_KIND_TEXT[s.closedKind] ?? s.closedKind,
    byId: s.closedBy ?? null,
    byName: s.closedBy ? names.get(s.closedBy) ?? null : null,
    byAuthor: !!s.closedBy && s.closedBy === s.authorId,
    at: s.closedAt?.toISOString() ?? null,
    reason: s.closedReason ?? null,
  };
}

/**
 * 0.8.1: nella proposta già inviata il riquadro «Domani» non dice più «Dopo l'invio…» né «manda la proposta»:
 * l'invio è fatto, ora risponde Compliance. Solo il testo cambia; la proposta congelata resta quella esaminata.
 */
function afterSubmit(p: Record<string, unknown>): Record<string, unknown> {
  const ex = p.explanation as { tomorrow?: string } | undefined;
  if (!ex?.tomorrow) return p;
  const tomorrow = ex.tomorrow
    // giro 18: «Primo passo» al posto di «Domani» (accanto c'è una data): vale anche per le proposte congelate prima
    .replace(/^Domani: /, 'Primo passo: ')
    .replace(/Primo passo: manda la proposta a Compliance, che risponde entro il/, 'Per te ora non c’è niente da fare: Compliance risponde entro il')
    .replace(/ ?Dopo l’invio Compliance risponde entro il/, ' Compliance risponde entro il')
    .replace(/entro il (.+?) dall’invio/, 'entro il $1');
  return { ...p, explanation: { ...ex, tomorrow } };
}

/** Derivazioni del modello per la sessione: proposte, segnali, letture precedenti e (0.8.4) stesure non lette. */
async function deriveFull(db: Tx, s: SessionRow, a: AssistRow | null, all: UseCaseRun[]): Promise<AssistDerived> {
  const d = derive(a, all, all[0]?.run.bank ?? null, await previousReadings(db, s));
  // T-137: conta solo dove l'assistente è entrato nella sessione (in modalità guidata le stesure restano leggibili e segnalate)
  if (d.used) d.unread = unreadStoryTexts(s, a).map((x) => ({ version: x.version, at: x.at }));
  // 0.8.5 (T-140): regola del server senza modello sulle riscritture del racconto
  d.rewrite = storyRewrite(s);
  // 0.8.5 (T-139): righe diverse unite come «stesso lavoro», per impiego
  d.merged = {};
  for (const u of all) {
    const m = s.answers.filter((x) => x.useCase === u.key && x.cardId === 'Q-IMP-02').at(-1);
    if (!m?.rows.risposta?.includes('stesso')) continue;
    const lines = s.answers.filter((x) => x.useCase === u.key && x.cardId === 'Q-IMP-01').at(-1)?.rows.risposta ?? [];
    if (new Set(lines.map((l) => l.trim().toLowerCase())).size > 1) d.merged[u.key] = lines;
  }
  return d;
}

/** Termini dell'elenco delicato presenti in un testo (in minuscolo, senza ripetizioni). */
function delicateTerms(t: string): string[] {
  const re = new RegExp(DELICATE_LINE.source, 'gi');
  return [...new Set([...t.matchAll(re)].map((m) => m[0].toLowerCase()))];
}

/**
 * 0.8.5 (T-140): confronto delle stesure del racconto con quella inviata, sul server e senza modello.
 * - `removedTerms`: termini dell'elenco delicato presenti in una stesura precedente e assenti da quella inviata;
 * - `shrunk`: la stesura inviata è meno della metà della più lunga precedente;
 * - `substantial`: almeno una stesura precedente è sotto la soglia di somiglianza (0.75) con quella inviata.
 * Qualunque dei tre rende l'esame specifico (motivo `G.story_rewritten`), con o senza assistente.
 */
export function storyRewrite(s: SessionRow): { removedTerms: string[]; shrunk: boolean; substantial: boolean; drafts: number } | null {
  const texts = storyTexts(s);
  if (texts.length < 2) return null;
  const final = texts.at(-1)!.text;
  const prev = texts.slice(0, -1).filter((x) => x.sha256 !== texts.at(-1)!.sha256);
  if (!prev.length) return null;
  const finalTerms = new Set(delicateTerms(final));
  const removedTerms = [...new Set(prev.flatMap((x) => delicateTerms(x.text)).filter((x) => !finalTerms.has(x)))];
  const shrunk = final.trim().length < 0.5 * Math.max(...prev.map((x) => x.text.trim().length));
  const substantial = prev.some((x) => storySimilarity(x.text, final) < STORY_SIMILARITY);
  return { removedTerms, shrunk, substantial, drafts: texts.length };
}

// ------------------------------------------------------------------ 0.8.3 (banca 0.3.3): più lavori senza domande ripetute

/** Parole che fanno pensare a persone valutate, decisioni su persone o usi delicati (per la conferma «stesso lavoro»). */
export const DELICATE_LINE = /\b(valut\w*|punteggi\w*|classific\w*|graduatori\w*|sceglie|scelt\w*|selezion\w*|decid\w*|assum\w*|assunzion\w*|licenzi\w*|premi\w*|promozion\w*|turni|mansion\w*|candidat\w*|curricul\w*|cv|colloqui\w*|scart\w*|dipendent\w*|lavorator\w*|personale|student\w*|alunn\w*|esam\w*|ammission\w*|voti|vot[oa]|iscrizion\w*|pazient\w*|sanitar\w*|triage|soccors\w*|emergenz\w*|credit\w*|prestit\w*|mutu[oi]|finanziament\w*|affidabilit\w*|insolv\w*|assicura\w*|polizz\w*|premio|sussidi\w*|prestazion\w*|benefic\w*|bonus|servizi essenziali|polizi\w*|giustizi\w*|tribunal\w*|giudic\w*|frontier\w*|migra\w*|asilo|elezion\w*|elettor\w*|emozion\w*|attenzion\w*|riconosc\w*|volt[oi]|biometr\w*|impront\w*|sorvegli\w*|monitor\w*|profil\w*|comportament\w*)\b/i;

function mergedSignal(s: SessionRow, u: UseCaseRun) {
  const merged = s.answers.filter((a) => a.useCase === u.key && a.cardId === 'Q-IMP-02').at(-1);
  if (!merged?.rows.risposta?.includes('stesso')) return [];
  const lines = s.answers.filter((a) => a.useCase === u.key && a.cardId === 'Q-IMP-01').at(-1)?.rows.risposta ?? [];
  const delicate = lines.some((l) => DELICATE_LINE.test(l));
  // 0.8.4 (T-136): ogni unione di righe diverse è in evidenza (non si inseguono le parole): Compliance guarda le righe
  return [
    {
      kind: 'uses_merged',
      cardId: 'Q-IMP-02',
      keys: [] as string[],
      severity: new Set(lines.map((l) => l.trim().toLowerCase())).size > 1 ? 'warning' : 'info',
      text: `Chi compila ha indicato che più righe sono passaggi dello stesso lavoro: ${lines.map((l) => `«${l}»`).join('; ')}${delicate ? ' (una riga fa pensare a persone valutate o decisioni su persone: verificare che non sia un lavoro diverso)' : ''}`,
      quotes: lines.map((l) => ({ text: l, messageId: 'Q-IMP-01' })),
    },
    ...mergedNoPeople(s, u, lines),
  ];
}

/** 0.8.5 (T-139): lavoro unito con righe delicate e risposta «nessuna persona»: il segnale lo dice (confermato o no riga per riga). */
function mergedNoPeople(s: SessionRow, u: UseCaseRun, lines: string[]) {
  const delicate = lines.filter((l) => DELICATE_LINE.test(l));
  const p1 = u.state.facts.get('osservabile.p1');
  const people = Array.isArray(p1?.value) && (p1!.value as string[]).some((x) => PERSONE.includes(x));
  if (!delicate.length || people || !p1) return [];
  const ans = s.answers.filter((a) => a.useCase === u.key && a.cardId === p1.askedBy).at(-1) as { confirmedLines?: string[] } | undefined;
  const confirmed = delicate.filter((l) => ans?.confirmedLines?.includes(l));
  return [
    {
      kind: 'merged_delicate_no_people',
      cardId: p1.askedBy,
      keys: ['osservabile.p1'] as string[],
      severity: 'warning',
      text: `Nel lavoro unito ci sono righe che fanno pensare a persone (${delicate.map((l) => `«${l}»`).join('; ')}), ma la risposta dice che il risultato non riguarda persone${confirmed.length ? ` (confermato esplicitamente per ${confirmed.map((l) => `«${l}»`).join('; ')})` : ' (senza conferma riga per riga)'}`,
      quotes: delicate.map((l) => ({ text: l, messageId: 'Q-IMP-01' })),
    },
  ];
}

function copiedSignal(s: SessionRow, u: UseCaseRun) {
  const bank = u.run.bank;
  const latest = new Map<string, { cardId: string; copiedFrom?: string }>();
  for (const a of s.answers.filter((x) => x.useCase === u.key)) latest.set(a.cardId, a as { cardId: string; copiedFrom?: string });
  const copied = [...latest.values()].filter((a) => a.copiedFrom && bank.cardById.get(a.cardId)?.sameAsDetail && u.state.asked.includes(a.cardId));
  if (!copied.length) return [];
  return [
    {
      kind: 'answers_copied_from_other_use',
      cardId: null,
      keys: copied.map((a) => a.cardId),
      severity: 'info',
      text: `Risposte su persone o usi vietati confermate con «vale lo stesso» da un altro lavoro: ${copied.map((a) => `«${bank.cardById.get(a.cardId)!.title}» (dal lavoro «${s.useCases.find((x) => x.key === a.copiedFrom)?.title ?? a.copiedFrom}»)`).join('; ')}`,
    },
  ];
}

/**
 * Forme nuove della scheda con più lavori:
 * - Q-IMP-01: `extraPerUse` = quante conferme in più comporta ogni lavoro aggiunto (detto PRIMA di confermare);
 * - Q-IMP-02: le righe scritte e, se una fa pensare a persone valutate o decisioni su persone, l'avviso;
 * - dal secondo lavoro in poi, per le schede del singolo lavoro: `sameAs` con le risposte del lavoro precedente da
 *   confermare con «Sì, uguale» o cambiare con «No, cambia» (la persona fa sempre un gesto; nulla si copia in silenzio).
 */
function withUses<T extends { id: string }>(card: T, s: SessionRow, u: UseCaseRun, all: UseCaseRun[]) {
  const bank = u.run.bank;
  const bc = bank.cardById.get(card.id);
  const extra: Record<string, unknown> = { sameAs: null };
  if (!bc || !bank.cardById.has('Q-IMP-02')) return { ...card, ...extra };
  if (card.id === 'Q-IMP-01') {
    const perUse = Math.max(1, estimateCards(u.run, u.state) - bank.cards.filter((c) => c.scope === 'project' && (u.state.asked.includes(c.id) || u.state.pending?.card.id === c.id)).length);
    extra.extraPerUse = { cards: perUse, text: `Ogni lavoro in più aggiunge circa ${perUse} domande brevi: per ciascuna basta confermare se vale lo stesso del primo lavoro.` };
  }
  if (card.id === 'Q-IMP-02') {
    const lines = s.answers.filter((a) => a.useCase === u.key && a.cardId === 'Q-IMP-01').at(-1)?.rows[bank.cardById.get('Q-IMP-01')!.rows[0].id] ?? [];
    const delicate = lines.filter((l) => DELICATE_LINE.test(l));
    extra.lines = lines;
    extra.delicateLines = delicate;
    extra.warning = delicate.length
      ? `Attenzione: ${delicate.map((l) => `«${l}»`).join(', ')} sembra riguardare persone valutate o decisioni su persone. Se è così, sono lavori diversi: unirli può nascondere la parte più delicata, e Compliance vedrà che le righe sono state unite.`
      : null;
  }
  // 0.8.4 (T-136): con righe unite come «stesso lavoro», ogni scheda del lavoro le mostra tutte in alto
  const mergedAns = s.answers.filter((a) => a.useCase === u.key && a.cardId === 'Q-IMP-02').at(-1);
  // 0.8.5: anche sulle schede del progetto (stato, ruolo); sulle schede su persone e usi vietati, conferma riga per riga
  if (bc.id !== 'Q-IMP-01' && bc.id !== 'Q-IMP-02' && mergedAns?.rows.risposta?.includes('stesso')) {
    const lines = s.answers.filter((a) => a.useCase === u.key && a.cardId === 'Q-IMP-01').at(-1)?.rows[bank.cardById.get('Q-IMP-01')!.rows[0].id] ?? [];
    if (lines.length > 1) extra.mergedLines = { lines, text: 'Questo lavoro comprende tutte queste righe: rispondi pensando a tutte, anche a quella più delicata.' };
    if (lines.length > 1 && bc.sameAsDetail) {
      const delicate = lines.filter((l) => DELICATE_LINE.test(l));
      if (delicate.length) extra.lineChecks = delicate.map((line) => ({ line, question: `Vale anche per «${line}»?` }));
    }
  }
  const idx = all.findIndex((x) => x.key === u.key);
  if (bc.scope === 'use' && idx > 0) {
    for (const prev of all.slice(0, idx).reverse()) {
      const a = s.answers.filter((x) => x.useCase === prev.key && x.cardId === card.id).at(-1);
      if (!a) continue;
      extra.sameAs = {
        useCase: prev.key,
        useCaseTitle: prev.title,
        question: 'Per questo lavoro vale lo stesso?',
        yes: { key: 'same', label: 'Sì, uguale' },
        no: { key: 'change', label: 'No, cambia' },
        // persone coinvolte e usi vietati: si mostra per esteso che cosa si conferma
        detail: bc.sameAsDetail,
        answers: labelsOf(bank, { cardId: a.cardId, rows: a.rows }),
      };
      break;
    }
  }
  // 0.8.4: «questa risposta apre N domande in più» per ogni voce delle schede a una riga (stima dalle schede che diventano dovute)
  const out = { ...card, ...extra } as Record<string, unknown> & T;
  if (bc.kind !== 'grid' && bc.rows[0]?.input === 'choice' && u.state.pending?.card.id === bc.id) {
    const row = bc.rows[0];
    const dueCount = (run: WizardRun) => run.bank.cards.filter((c) => !run.asked.includes(c.id) && c.id !== bc.id && (c.always || (c.when && evaluate(c.when, run.F()) === true))).length;
    const base = dueCount(u.run);
    const opens: Record<string, number> = {};
    for (const o of row.options) {
      try {
        const r2 = u.run.clone();
        r2.apply(bc, { cardId: bc.id, rows: { [row.id]: [o.key] }, turn: 0 });
        opens[o.key] = Math.max(0, dueCount(r2) - base);
      } catch {
        /* voce che da sola non si applica: nessuna stima */
      }
    }
    if (bc.id === 'Q-IMP-02') {
      const lines = (extra.lines as string[] | undefined) ?? [];
      const per = (s.answers.length ? estimateCards(u.run, u.state) : 0) - bank.cards.filter((c) => c.scope === 'project' && u.state.asked.includes(c.id)).length;
      opens.diversi = Math.max(0, per) * Math.max(0, lines.length - 1);
    }
    (out as Record<string, unknown>).rows = (card as unknown as { rows: { id: string; options: { key: string }[] }[] }).rows.map((r) =>
      r.id === row.id ? { ...r, options: r.options.map((o) => ({ ...o, opensQuestions: opens[o.key] ?? null })) } : r,
    );
  }
  return out;
}

// ------------------------------------------------------------------ 0.8.0: il modello nelle viste

/** Scheda con i suggerimenti del modello (voci da evidenziare, mai preselezionate) e la frase di collegamento. */
function withAssist(card: ReturnType<typeof cardView> & { reopened?: boolean }, u: UseCaseRun, d: AssistDerived, a: AssistRow | null, single: boolean, live: boolean) {
  if (!a || !live) return { ...card, suggestions: [], assistantNote: null };
  const bankCard = u.run.bank.cardById.get(card.id);
  const planned = u.state.pending?.card.id === card.id ? u.state.pending.rows : (bankCard?.rows ?? []).map((row) => ({ row, visibleWhen: null }));
  const link = a.cardLinks[u.key];
  return {
    ...card,
    suggestions: bankCard ? cardSuggestions(u.run.bank, bankCard, planned, u.key, d.resolved, single) : [],
    assistantNote: link && link.cardId === card.id ? link.text : null,
  };
}

/** Che cosa l'interfaccia deve sapere del modello in questa sessione. */
async function assistantView(db: Tx, s: SessionRow, a: AssistRow | null, d: AssistDerived, isAuthor: boolean) {
  const av = await availability(db, s.tenantId, a, s);
  const last = a?.lastTurn ?? null;
  const live = AUTHOR_EDITABLE.includes(s.status);
  // l'avviso: il motivo per cui ora non c'è il modello, oppure l'ultimo turno passato alle domande guidate
  const raw = !av.available ? av.reason : last?.outcome === 'fallback' ? last.reason : null;
  const notice = live ? noticeFor(raw) : null;
  // all'interfaccia arrivano motivi stabili, mai codici tecnici del fornitore
  const reason = raw === null ? null : ['disabled', 'no_key', 'not_installed', 'tenant_disabled', 'budget_session', 'budget_tenant', 'budget_person', 'session_closed', 'invalid_output'].includes(raw) ? raw : ['auth', 'bad_request'].includes(raw) ? 'unavailable' : 'temporary';
  return {
    /** model = il modello legge il racconto e i messaggi; guided = solo domande guidate (sempre complete) */
    mode: av.available ? 'model' : 'guided',
    available: av.available,
    used: d.used,
    reason,
    notice,
    model: av.available || d.used ? assistConfig().model : null,
    lastTurn: last ? { at: last.at, kind: last.kind, outcome: last.outcome, models: last.models } : null,
    canWrite: live && isAuthor,
    messages: (a?.messages ?? []).map((m) => ({ id: m.id, role: m.role, kind: m.kind, text: m.kind === 'story' ? null : m.text, storyVersion: m.storyVersion ?? null, at: m.at })),
    proposals: d.resolved
      // per chi compila solo le proposte valide adesso (quelle delle versioni precedenti restano agli atti per Compliance)
      .filter((p) => p.state === 'open' || p.state === 'dismissed')
      .map((p) => ({ id: p.id, useCase: p.useCase, key: p.key, value: p.value, valueText: proposalValueText(bankVersion(s.bankVersion), p.key, p.value), quote: p.quote, messageId: p.messageId, source: p.source, status: p.status, cardId: p.cardId ?? null })),
    toReview: live ? toReview(d, bankVersion(s.bankVersion)) : [],
    alerts: d.prohibited.length ? [{ kind: 'possible_prohibited_practice', text: 'Dal racconto potrebbe trattarsi di un uso vietato: lo verifica Compliance. Meglio non avviare l’uso finché non decide.' }] : [],
  };
}

/** L'avviso critico (possibile uso vietato) prevale sul titolo della schermata dell'esito. */
function withAlert(screen: Screen, useCases: { proposal: Record<string, unknown> | null }[]): Screen & { alert: string | null } {
  const alert = (useCases.map((u) => u.proposal?.prevailingAlert).find((x) => typeof x === 'string') as string | undefined) ?? null;
  if (!alert) return { ...screen, alert: null };
  const lines = screen.lines?.map((l, i) => (useCases[i]?.proposal?.prevailingAlert ? { ...l, text: `${l.text} — attenzione: possibile uso vietato da verificare` } : l));
  return { ...screen, ...(screen.state === 'proposal' && !screen.headline.startsWith('Attenzione') ? { headline: `${alert} ${screen.headline}` } : {}), ...(lines ? { lines } : {}), alert };
}

type Screen = {
  state: 'story' | 'card' | 'proposal' | 'prohibited' | 'submitted' | 'in_review' | 'returned' | 'confirmed' | 'closed';
  headline: string;
  actor: 'user' | 'compliance' | 'caio';
  primaryAction: { key: string; label: string } | null;
  secondaryActions: { key: string; label: string }[];
  note: string | null;
  /** 0.6.2: una riga per impiego (stato proposal con più usi) */
  lines?: { useCase: string; title: string | null; text: string }[];
};

function screenOf(
  s: SessionRow,
  p: Principal,
  useCases: { key: string; title: string | null; complete: boolean; nextCard: unknown; progress: { answered: number; estimatedTotal: number; questions: number; estimatedQuestions: number }; proposal: Record<string, unknown> | null }[],
  current: (typeof useCases)[number] | undefined,
  review: { assigneeName: string | null; dueDate: string | null } | null,
  session?: { questions: number; estimatedQuestions: number },
): Screen {
  const reviewer = REVIEWER_ROLES.includes(p.role) && s.authorId !== p.userId;
  const exam = reviewer ? { key: 'open_exam', label: 'Apri l’esame' } : null;
  switch (s.status) {
    case 'fermata':
      return {
        state: 'prohibited',
        headline: 'Ci fermiamo qui: questo uso potrebbe essere vietato. Abbiamo avvisato Compliance. Meglio non avviarlo finché non decide.',
        actor: 'compliance',
        primaryAction: reviewer ? exam : { key: 'acknowledge', label: 'Ho capito' },
        secondaryActions: [],
        note: null,
      };
    case 'inviata':
    case 'in_esame':
      return {
        state: s.status === 'inviata' ? 'submitted' : 'in_review',
        headline:
          s.status === 'inviata'
            ? `Fatto. Ora decide Compliance${review?.assigneeName ? ` (${review.assigneeName})` : ''}${review?.dueDate ? ` entro il ${dateText(review.dueDate)}` : ''}. Ti avvisiamo quando decide.`
            : `Compliance${review?.assigneeName ? ` (${review.assigneeName})` : ''} sta esaminando la proposta.`,
        actor: 'compliance',
        primaryAction: reviewer ? exam : { key: 'open_system', label: 'Vai al progetto' },
        secondaryActions: [],
        note: null,
      };
    case 'confermata':
    {
      // R4-10/R4-11 (0.6.2): che cosa è stato confermato e che cosa resta da fare, non «l'ha chiusa»
      const cats = useCases.map((u) => String((u.proposal as { categoryText?: string } | null)?.categoryText ?? 'inquadramento'));
      const todo = useCases.reduce(
        (n, u) => n + (((u.proposal as { firstStage?: { documents?: { forUser?: boolean }[] } } | null)?.firstStage?.documents ?? []).filter((d) => d.forUser).length),
        0,
      );
      return {
        state: 'confirmed',
        headline: `Compliance ha confermato l’inquadramento: ${[...new Set(cats)].join('; ')}. ${
          todo ? (todo === 1 ? 'Ora ti resta 1 documento da preparare: lo trovi nella scheda del progetto.' : `Ora ti restano ${todo} documenti da preparare: li trovi nella scheda del progetto.`) : 'Le prossime attività le trovi nella scheda del progetto.'
        }`,
        actor: 'user',
        primaryAction: { key: 'open_system', label: 'Vai al progetto' },
        secondaryActions: [],
        note: null,
      };
    }
    case 'chiusa':
      return { state: 'closed', headline: 'Compliance ha deciso su questo progetto: la sessione è chiusa.', actor: 'user', primaryAction: null, secondaryActions: [], note: null };
    case 'scaduta':
    case 'abbandonata':
      return {
        state: 'closed',
        headline:
          s.status === 'scaduta'
            ? `Questa sessione è scaduta dopo ${SESSION_TTL_DAYS} giorni senza risposte. Le risposte restano qui; per continuare apri una sessione nuova.`
            : 'Questa sessione è stata chiusa senza invio. Le risposte restano qui; per continuare apri una sessione nuova.',
        actor: 'user',
        primaryAction: null,
        secondaryActions: [],
        note: null,
      };
    default:
      break;
  }
  const returned = s.status === 'rimandata';
  if (!s.story?.trim() && !returned && (current?.progress.answered ?? 0) === 0) {
    return {
      state: 'story',
      // 0.8.3: stima onesta dalle schede che oggi servono (non un intervallo fisso)
      headline: `Raccontaci il progetto con parole tue. Poi ti faremo circa ${Math.max(session?.estimatedQuestions ?? 6, 1)} domande brevi, qualcuna in più se il progetto riguarda persone in modo delicato.`,
      actor: 'user',
      primaryAction: { key: 'save_story', label: 'Continua' },
      secondaryActions: [],
      note: 'Puoi fermarti quando vuoi: salviamo tutto.',
    };
  }
  if (current && current.nextCard) {
    return {
      state: returned ? 'returned' : 'card',
      headline: returned && s.returnedCard
        ? `Compliance ti chiede di rivedere una risposta${s.returnedCard.quote ? `: «${s.returnedCard.quote}»` : ''}`
        : // 0.6.4: il contatore vale per la sessione intera (coincide con WizardSession.progress anche con più usi)
          `Scheda ${(session ?? current.progress).questions + 1} di circa ${Math.max((session ?? current.progress).estimatedQuestions, (session ?? current.progress).questions + 1)}`,
      actor: 'user',
      primaryAction: { key: 'answer', label: returned ? 'Rispondi di nuovo' : 'Avanti' },
      secondaryActions: [],
      note: null,
    };
  }
  return {
    state: returned ? 'returned' : 'proposal',
    headline: returned
      ? `Compliance ti chiede di rivedere una risposta${s.returnedCard?.quote ? `: «${s.returnedCard.quote}»` : ''}`
      : useCases.length > 1
        ? `Proposta da confermare da Compliance per ${useCases.length} lavori: ${useCases.map((u) => `«${u.title ?? u.key}» ${String((u.proposal as { categoryText?: string } | null)?.categoryText ?? 'da completare')}`).join('; ')}.`
        : (current?.proposal as { explanation?: { what?: string } } | null)?.explanation?.what ?? 'Proposta pronta.',
    // 0.6.2: per impiego, l'esito in una riga
    lines: useCases.map((u) => ({ useCase: u.key, title: u.title, text: `${u.title ?? u.key}: ${String((u.proposal as { categoryText?: string } | null)?.categoryText ?? 'da completare')}` })),
    actor: 'user',
    primaryAction: { key: 'submit', label: returned ? 'Manda di nuovo a Compliance' : 'Manda a Compliance' },
    secondaryActions: returned && s.returnedCard ? [{ key: 'answer', label: 'Rispondi di nuovo' }] : [],
    note: 'Il racconto lo legge Compliance prima di confermare. Inviando dichiari che le risposte descrivono il sistema come funziona davvero.',
  };
}

/** Regole con cui è nata la sessione e regole in uso: se differiscono, lo si dichiara (SEC-W23). */
export function rulesCheck(s: SessionRow) {
  const changed = s.rulesVersion !== WIZARD_RULES_VERSION || !bankVersion(s.bankVersion) || s.bankVersion !== currentBank().version;
  return {
    session: { bank: s.bankVersion, rules: s.rulesVersion, catalog: s.catalogVersion },
    current: { bank: currentBank().version, rules: WIZARD_RULES_VERSION },
    // la banca della sessione è conservata per versione; le regole in codice no: con regole diverse lo si dice
    rulesChanged: s.rulesVersion !== WIZARD_RULES_VERSION,
    bankChanged: s.bankVersion !== currentBank().version,
    notice: changed
      ? s.rulesVersion !== WIZARD_RULES_VERSION
        ? `Sessione nata con le regole ${s.rulesVersion}: la proposta in corso è calcolata con le regole ${WIZARD_RULES_VERSION}. La proposta già inviata resta quella esaminata.`
        : `Sessione nata con la banca ${s.bankVersion}: continua con quella banca (la banca in uso per le sessioni nuove è ${currentBank().version}).`
      : null,
  };
}

/**
 * Sessioni fermate per possibile uso vietato (o respinte dopo lo stop) dello stesso autore, dello stesso impiego o
 * dello stesso applicativo, negli ultimi 180 giorni (T-95, SEC-W20).
 */
export async function relatedStops(db: Tx, s: SessionRow) {
  const since = new Date(referenceNow().getTime() - 180 * 86_400_000);
  const systemIds = s.useCases.map((u) => u.systemId).filter((x): x is string => !!x);
  const appIds = systemIds.length
    ? (await db.select({ a: aiSystems.applicationId }).from(aiSystems).where(and(eq(aiSystems.tenantId, s.tenantId), inArray(aiSystems.id, systemIds))))
        .map((x) => x.a)
        .filter((x): x is string => !!x)
    : [];
  const appSystems = appIds.length
    ? (await db.select({ id: aiSystems.id }).from(aiSystems).where(and(eq(aiSystems.tenantId, s.tenantId), inArray(aiSystems.applicationId, appIds)))).map((x) => x.id)
    : [];
  const sameScope = [eq(wizardSessions.authorId, s.authorId), ...(systemIds.length || appSystems.length ? [inArray(wizardSessions.systemId, [...systemIds, ...appSystems])] : [])];
  const stopped = await db
    .select()
    .from(wizardReviews)
    .where(and(eq(wizardReviews.tenantId, s.tenantId), sql`${wizardReviews.classification}->>'kind' = 'prohibited'`, gte(wizardReviews.createdAt, since), ne(wizardReviews.sessionId, s.id)));
  if (!stopped.length) return [];
  const sessions = await db
    .select()
    .from(wizardSessions)
    .where(and(eq(wizardSessions.tenantId, s.tenantId), inArray(wizardSessions.id, stopped.map((r) => r.sessionId)), or(...sameScope)));
  return sessions.map((x) => {
    const r = stopped.find((y) => y.sessionId === x.id)!;
    const prop = r.proposal as { reasons?: { text: string }[] };
    return {
      sessionId: x.id,
      title: x.title,
      status: x.status,
      statusText: STATUS_TEXT[x.status] ?? x.status,
      sameAuthor: x.authorId === s.authorId,
      sameSystem: !!x.systemId && [...systemIds, ...appSystems].includes(x.systemId),
      stoppedAt: r.createdAt.toISOString(),
      reason: prop.reasons?.map((y) => y.text).join('; ') || 'possibile uso vietato',
      decision: r.outcome,
    };
  });
}

type AnswerSnap = { cardId: string; rows: Record<string, string[]> };
const labelsOf = (bank: Bank, a: AnswerSnap | undefined) => {
  if (!a) return null;
  const card = bank.cardById.get(a.cardId);
  return Object.entries(a.rows).map(([rid, keys]) => {
    const row = card?.rows.find((x) => x.id === rid);
    return { rowId: rid, text: row?.text ?? rid, keys, labels: row?.input === 'choice' ? keys.map((k) => row.options.find((o) => o.key === k)?.label ?? k) : answerTexts(row?.input, keys) };
  });
};

/** Differenze tra due invii dello stesso impiego: esito, risposte, racconto (T-94, SEC-W19). */
function diffReviews(
  bank: Bank,
  s: SessionRow,
  prev: ReviewRow,
  cur: { proposal: Record<string, unknown>; answersSnapshot: AnswerSnap[]; storyVersion: number | null; returnedCardId: string | null },
) {
  const pc = String((prev.proposal as { category?: string }).category ?? 'da_determinare');
  const cc = String(cur.proposal.category ?? 'da_determinare');
  const before = new Map(prev.answersSnapshot.map((a) => [a.cardId, a]));
  const after = new Map(cur.answersSnapshot.map((a) => [a.cardId, a]));
  const answers = [...new Set([...before.keys(), ...after.keys()])]
    .filter((cid) => JSON.stringify(before.get(cid)?.rows ?? null) !== JSON.stringify(after.get(cid)?.rows ?? null))
    .map((cid) => ({
      cardId: cid,
      title: bank.cardById.get(cid)?.title ?? cid,
      // new = scheda diventata dovuta per effetto delle risposte; removed = non più dovuta; changed = risposta cambiata
      change: changeKind(before.get(cid)?.rows, after.get(cid)?.rows),
      returned: cur.returnedCardId === cid,
      before: labelsOf(bank, before.get(cid)),
      after: labelsOf(bank, after.get(cid)),
    }));
  const versions = storyVersionsOf(s);
  const storyChanged = prev.storyVersion !== cur.storyVersion;
  return {
    previousReviewId: prev.id,
    previousSubmittedAt: prev.createdAt.toISOString(),
    previousOutcome: prev.outcome,
    category: {
      before: pc,
      beforeText: CATEGORY_TEXT[pc as keyof typeof CATEGORY_TEXT] ?? pc,
      after: cc,
      afterText: CATEGORY_TEXT[cc as keyof typeof CATEGORY_TEXT] ?? cc,
      // esito più basso dopo un rimando: da mettere in evidenza
      lowered: (RANK[cc] ?? 4) < (RANK[pc] ?? 4),
    },
    answers,
    story: {
      changed: storyChanged,
      beforeVersion: prev.storyVersion,
      afterVersion: cur.storyVersion,
      beforeText: storyChanged ? versions.find((v) => v.version === prev.storyVersion)?.text ?? null : null,
      afterText: storyChanged ? versions.find((v) => v.version === cur.storyVersion)?.text ?? null : null,
    },
  };
}

export async function examView(db: Tx, p: Principal, id: string, opts: { readOnly?: boolean } = {}) {
  const s = await loadSession(db, p.tenantId, id);
  // T-102 (0.6.4): l'auditor legge l'esame in sola lettura (GET /wizard/audit/sessions/:id), senza poter decidere
  if (!REVIEWER_ROLES.includes(p.role) && !(opts.readOnly && p.role === 'auditor')) throw forbidden('L’esame lo vedono Compliance e il CAIO');
  if (!['fermata', 'inviata', 'in_esame', 'rimandata', 'confermata', 'chiusa'].includes(s.status)) {
    throw conflict('WIZARD_NOT_IN_REVIEW', 'La sessione non è ancora stata inviata', { status: s.status });
  }
  const names = await userNames(db, s.tenantId);
  const all = await runAll(db, s);
  const reviews = await reviewsOf(db, s); // dal più recente
  const related = await relatedStops(db, s);
  const decl = async (rid: string | null) => {
    if (!rid) return null;
    const [d] = await db.select().from(profileDeclarations).where(and(eq(profileDeclarations.tenantId, s.tenantId), eq(profileDeclarations.id, rid)));
    return d ? { id: d.id, status: d.status, fields: Object.keys(d.changes), reasons: d.reasons } : null;
  };
  const isAuthor = s.authorId === p.userId;
  const versions = storyVersionsOf(s);
  const cur = currentStory(s);
  // 0.8.0: che cosa ha letto e proposto il modello, con le citazioni (per Compliance; i testi restano nel tenant)
  const assistRow = await loadAssist(db, s.tenantId, s.id);
  const assistD = await deriveFull(db, s, assistRow, all);
  return {
    sessionId: s.id,
    assistant: {
      used: assistD.used,
      model: assistRow?.lastTurn?.models?.[0] ?? (assistD.used ? assistConfig().model : null),
      calls: assistRow?.calls ?? 0,
      messages: (assistRow?.messages ?? []).filter((m) => m.kind !== 'story').map((m) => ({ id: m.id, role: m.role, kind: m.kind, text: m.text, at: m.at })),
      // 0.8.3 (T-133): ogni testo del racconto letto dall'assistente, anche quelli poi riscritti (il confronto tra versioni)
      storyMessages: (assistRow?.messages ?? [])
        .filter((m) => m.kind === 'story')
        .map((m, i, xs) => ({ id: m.id, storyVersion: m.storyVersion ?? null, at: m.at, text: m.text, current: i === xs.length - 1 && m.text === s.story })),
      proposals: assistD.resolved.map((x) => ({
        id: x.id,
        useCase: x.useCase,
        key: x.key,
        value: x.value,
        valueText: proposalValueText(bankVersion(s.bankVersion), x.key, x.value),
        quote: x.quote,
        messageId: x.messageId,
        source: x.source,
        status: x.status,
        answeredValue: x.answeredValue ?? null,
        cardId: x.cardId ?? null,
        // letta in una versione precedente del racconto (o sostituita da un valore più recente)
        earlier: !!x.earlier,
        replaced: x.state === 'replaced',
      })),
      earlierReadings: assistD.earlierRemoved,
      signals: assistD.signals,
    },
    status: s.status,
    title: s.title,
    author: { id: s.authorId, name: names.get(s.authorId) ?? null },
    canDecide: !isAuthor && !opts.readOnly,
    readOnly: !!opts.readOnly,
    story: {
      text: s.story,
      updatedAt: s.storyUpdatedAt?.toISOString() ?? null,
      version: cur?.version ?? null,
      sha256: cur?.sha256 ?? null,
      // tutte le versioni, dalla prima: nessuna si perde (T-94)
      versions: versions.map((v) => ({
        version: v.version,
        text: v.text,
        sha256: v.sha256,
        at: v.at,
        // 0.8.4 (T-137): le stesure riscritte prima della prima risposta o dell'invio, dalla prima
        drafts: ((v as { drafts?: { text: string; sha256: string; at: string }[] }).drafts ?? []).map((x) => ({ text: x.text, sha256: x.sha256, at: x.at })),
      })),
    },
    versions: { bank: s.bankVersion, rules: s.rulesVersion, catalog: s.catalogVersion },
    rulesCheck: rulesCheck(s),
    // sessioni dello stesso autore, impiego o applicativo fermate per possibile uso vietato (T-95)
    relatedSessions: related,
    useCases: await Promise.all(
      all.map(async (u) => {
        const mine = reviews.filter((x) => x.useCase === u.key);
        const r = mine[0];
        const prev = mine[1];
        const changes = r && prev ? diffReviews(u.run.bank, s, prev, {
                proposal: r.proposal as Record<string, unknown>,
                answersSnapshot: r.answersSnapshot,
                storyVersion: r.storyVersion,
                returnedCardId: (r.classification as { returnedCard?: { cardId?: string } | null }).returnedCard?.cardId ?? null,
              }) : null;
        const signals = [
          ...u.state.signals,
          ...(changes?.category.lowered
            ? [{ kind: 'outcome_lowered', cardId: null, keys: [], text: `Esito più basso dopo il rimando: da «${changes.category.beforeText}» a «${changes.category.afterText}»` }]
            : []),
          // solo risposte già date e cambiate senza essere state rimandate; le schede nuove o non più dovute sono conseguenze ammesse
          ...(changes && changes.answers.some((a) => !a.returned && a.change === 'changed')
            ? [
                {
                  kind: 'answers_changed_beyond_return',
                  cardId: null,
                  keys: changes.answers.filter((a) => !a.returned && a.change === 'changed').map((a) => a.cardId),
                  text: 'Dopo il rimando sono cambiate anche risposte che non erano state rimandate',
                },
              ]
            : []),
          ...(changes?.story.changed ? [{ kind: 'story_changed', cardId: null, keys: [], text: `Racconto cambiato: dalla versione ${changes.story.beforeVersion} alla ${changes.story.afterVersion}` }] : []),
          ...stopSignals(related),
          // 0.8.0: segnali del modello e del server sul racconto (istruzioni, minimizzazioni, contrasti con le risposte)
          ...assistD.signals.filter((x) => !x.useCase || x.useCase === u.key).map((x) => ({ ...x, cardId: x.cardId ?? null, keys: [] as string[] })),
          // 0.8.3: più righe unite come «passaggi dello stesso lavoro», con il testo delle righe
          ...mergedSignal(s, u),
          // 0.8.4 (T-137): racconto riscritto prima dell'invio (stesure conservate): da confrontare
          ...(storyTexts(s).length > 1
            ? [
                {
                  kind: 'story_rewritten',
                  cardId: null,
                  keys: [] as string[],
                  // 0.8.5 (T-140): sempre avviso
                  severity: 'warning',
                  text: `Il racconto è stato riscritto prima dell’invio (${storyTexts(s).length} stesure): confronta le versioni${assistD.unread?.length ? '; l’assistente non ha letto tutte le stesure precedenti' : ''}`,
                },
              ]
            : []),
          // 0.8.3: risposte su persone e usi vietati confermate con «vale lo stesso» da un altro lavoro
          ...copiedSignal(s, u),
        ];
        return {
          key: u.key,
          title: u.title,
          systemId: r?.systemId ?? u.systemId,
          answers: u.state.asked.map((cid) => {
            const card = u.run.bank.cardById.get(cid)!;
            const a = s.answers.filter((x) => x.useCase === u.key && x.cardId === cid).at(-1)!;
            return {
              cardId: cid,
              title: card.title,
              // 0.8.3: risposta confermata con «vale lo stesso» da un altro lavoro, o riportata dalla scheda del progetto
              copiedFrom: (a as { copiedFrom?: string }).copiedFrom ?? null,
              mirroredFrom: (a as { mirroredFrom?: string }).mirroredFrom ?? null,
              rows: (u.state.shownRows[cid] ?? []).map((rid) => {
                const row = card.rows.find((x) => x.id === rid)!;
                const keys = a.rows[rid] ?? [];
                return { rowId: rid, text: row.text, keys, labels: row.input === 'choice' ? keys.map((k) => row.options.find((o) => o.key === k)?.label ?? k) : answerTexts(row.input, keys) };
              }),
            };
          }),
          understood: understood(u.run.bank, u.state.facts, mattersOf((r?.proposal ?? null) as Record<string, unknown> | null), { complete: true }),
          signals,
          // invii precedenti di questo impiego (dal più recente al più vecchio), con l'esito proposto congelato
          history: mine.map((x) => ({
            reviewId: x.id,
            submittedAt: x.createdAt.toISOString(),
            submittedAtText: dateText(x.createdAt.toISOString().slice(0, 10)),
            category: (x.proposal as { category?: string }).category ?? null,
            categoryText: (x.proposal as { categoryText?: string }).categoryText ?? null,
            outcome: x.outcome,
            outcomeText: EXAM_OUTCOME_TEXT[x.outcome] ?? x.outcome,
            storyVersion: x.storyVersion,
            rulesVersion: x.rulesVersion,
            bankVersion: x.bankVersion,
            storyReads: x.storyReads.map((y) => ({ ...y, name: names.get(y.by) ?? null })),
            decidedByName: x.decidedBy ? names.get(x.decidedBy) ?? null : null,
            decisionRationale: x.decisionRationale,
          })),
          changesSincePrevious: changes,
          // R4-05 (0.6.3): esame di routine o specifico, motivi, domande guida, regola della nota, effetto della conferma
          exam: r ? { ...examGuide(r.proposal as Record<string, unknown>), confirmEffect: confirmEffect(r.proposal as Record<string, unknown>) } : null,
          review: r
            ? {
                id: r.id,
                taskId: r.taskId,
                outcome: r.outcome,
                outcomeText: EXAM_OUTCOME_TEXT[r.outcome] ?? r.outcome,
                proposal: r.proposal,
                classification: r.classification,
                declaration: await decl(r.declarationId),
                storyVersion: r.storyVersion,
                storyReads: r.storyReads.map((x) => ({ ...x, name: names.get(x.by) ?? null })),
                storyReadByMe: r.storyReads.some((x) => x.by === p.userId && (!r.storySha256 || x.sha256 === r.storySha256)),
                decidedByName: r.decidedBy ? names.get(r.decidedBy) ?? null : null,
                decidedAt: r.decidedAt?.toISOString() ?? null,
              }
            : null,
        };
      }),
    ),
  };
}

export async function listSessions(db: Tx, p: Principal, status: string | undefined, page: { limit: number; offset: number }) {
  await expireStale(db, p.tenantId);
  const conds = [eq(wizardSessions.tenantId, p.tenantId), eq(wizardSessions.authorId, p.userId)];
  if (status === 'open') conds.push(inArray(wizardSessions.status, OPEN_STATUSES));
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(wizardSessions).where(and(...conds));
  const rows = await db.select().from(wizardSessions).where(and(...conds)).orderBy(desc(wizardSessions.updatedAt), asc(wizardSessions.id)).limit(page.limit).offset(page.offset);
  const out = [];
  for (const s of rows) {
    const all = await runAll(db, s);
    const cur = all.find((u) => u.state.pending) ?? all[0];
    out.push({
      id: s.id,
      title: s.title,
      status: s.status,
      statusText: STATUS_TEXT[s.status] ?? s.status,
      systemId: s.systemId,
      answered: all.reduce((n, u) => n + u.state.answersCount, 0),
      remaining: cur?.state.pending ? Math.max(1, estimateTotal(cur.run, cur.state) - cur.state.answersCount) : 0,
      // R4-08 (0.6.3): domande (schede), sommate su tutti gli impieghi
      questions: sessionProgress(s, all).questions,
      questionsRemaining: sessionProgress(s, all).remaining,
      nextCardTitle: cur?.state.pending?.card.title ?? null,
      expiresAt: EXPIRABLE.includes(s.status) ? new Date(s.updatedAt.getTime() + SESSION_TTL_DAYS * 86_400_000).toISOString() : null,
      updatedAt: s.updatedAt.toISOString(),
    });
  }
  return { items: out, total };
}

/**
 * Chiude una sessione non inviata (T-97): l'autore, l'owner dell'impiego collegato, Compliance o il CAIO. Serve a
 * liberare un impiego bloccato da una sessione aperta da un'altra persona; le risposte restano consultabili.
 */
export async function closeSession(db: Tx, p: Principal, id: string, rationale: string): Promise<SessionRow> {
  const s = await loadSession(db, p.tenantId, id, true);
  if (!EXPIRABLE.includes(s.status)) {
    throw conflict('WIZARD_SESSION_CLOSED', `La sessione è ${STATUS_TEXT[s.status] ?? s.status}: si chiude solo una sessione non inviata`, { status: s.status });
  }
  const sys = s.systemId ? await getSystem(db, p.tenantId, s.systemId) : null;
  const allowed = s.authorId === p.userId || REVIEWER_ROLES.includes(p.role) || (!!sys && sys.ownerId === p.userId);
  if (!allowed) throw forbidden('Chiudono la sessione l’autore, l’owner dell’impiego, Compliance o il CAIO');
  const [u] = await db
    .update(wizardSessions)
    .set({ status: 'abbandonata', closedKind: 'closed_without_submit', closedBy: p.userId, closedAt: new Date(), closedReason: rationale, updatedAt: new Date() })
    .where(and(eq(wizardSessions.tenantId, p.tenantId), eq(wizardSessions.id, s.id)))
    .returning();
  await db
    .update(tasks)
    .set({ status: 'cancelled', outcome: 'wizard_session_closed', completedAt: new Date() })
    .where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.category, 'wizard_return'), eq(tasks.resolvesCondition, `wizard:${s.id}`), eq(tasks.status, 'open')));
  await recordEvent(db, p, p.tenantId, {
    action: 'wizard.session_closed',
    entityType: 'wizard_session',
    entityId: s.id,
    systemId: s.systemId,
    summary: `Sessione del Wizard${s.title ? ` «${s.title}»` : ''} chiusa senza invio${s.authorId !== p.userId ? ` da ${p.name}, non autore (motivo registrato, autore avvisato)` : ''}`,
    rationale,
    before: { status: s.status },
    after: { status: 'abbandonata', closedByOther: s.authorId !== p.userId, authorId: s.authorId },
  });
  // T-207 (debito): chiudere la sessione di un ALTRO libera l'impiego bloccato (T-97): si fa con il motivo registrato
  // e l'autore lo sa subito (può riaprire una sessione nuova)
  if (s.authorId && s.authorId !== p.userId) {
    const { enqueueNotification } = await import('../notifications/index.js');
    await enqueueNotification(db, p.tenantId, {
      userIds: [s.authorId],
      event: 'wizard.session_closed_by_other',
      title: `${p.name} ha chiuso la tua sessione del Wizard${s.title ? ` «${s.title}»` : ''} senza invio`,
      body: `Motivo: ${rationale} Le risposte restano consultabili; per continuare apri una sessione nuova.`,
      link: { kind: 'wizard_session', id: s.id },
    });
  }
  return u;
}

// ------------------------------------------------------------------ 0.6.1: schede riaperte ed elenco degli esami

/** Scheda già risposta pronta da mostrare: righe visibili in quel punto della conversazione e risposte correnti. */
function cardAtPosition(s: SessionRow, u: UseCaseRun, cardId: string) {
  const { state } = replay(u.run.bank, u.run.tenantFacts, answersOf(s, u.key), { stopBefore: cardId });
  if (!state.pending || state.pending.card.id !== cardId) return null;
  return { ...cardView(state.pending.card, state.pending.rows, state.pending.previous), reopened: true };
}

/**
 * Nello stato `rimandata` la scheda da rifare è la `nextCard` (con le risposte correnti preselezionate) finché
 * l'autore non la risponde di nuovo; poi, se non ci sono schede nuove, `nextCard` torna `null` e si reinvia.
 */
function reopenedCard(s: SessionRow, u: UseCaseRun) {
  const rc = s.returnedCard;
  if (s.status !== 'rimandata' || !rc || rc.useCase !== u.key) return null;
  const last = s.answers.filter((a) => a.useCase === u.key && a.cardId === rc.cardId).at(-1);
  if (last && last.at > rc.at) return null;
  return cardAtPosition(s, u, rc.cardId);
}

/** `GET /wizard/sessions/:id/cards/:cardId`: una scheda già risposta, pronta da mostrare per «Correggi». */
export async function cardForEdit(db: Tx, p: Principal, id: string, cardId: string, useCase?: string) {
  const s = await loadSession(db, p.tenantId, id);
  assertCanView(p, s);
  const all = await runAll(db, s);
  const u = useCase ? all.find((x) => x.key === useCase) : all.find((x) => x.state.asked.includes(cardId) || x.state.pending?.card.id === cardId);
  if (!u) throw notFound('Scheda');
  // 0.8.1: anche la scheda riaperta porta i suggerimenti del modello; chi non è l'autore lascia traccia (T-111)
  const live = AUTHOR_EDITABLE.includes(s.status);
  const assist = await loadAssist(db, s.tenantId, s.id);
  const d = await deriveFull(db, s, assist, all);
  const withSugg = async <T extends ReturnType<typeof cardView>>(card: T) => {
    const out = withAssist(card, u, d, assist, all.length === 1, live);
    if (s.authorId !== p.userId && (out.suggestions.length || out.assistantNote)) await recordStoryConsultation(db, p, s.id, 'session');
    return out;
  };
  if (u.state.pending?.card.id === cardId) return withSugg({ ...cardView(u.state.pending.card, u.state.pending.rows, u.state.pending.previous), reopened: false, editable: live && s.authorId === p.userId });
  if (!u.state.asked.includes(cardId)) throw notFound('Scheda');
  const card = cardAtPosition(s, u, cardId);
  if (!card) throw notFound('Scheda');
  const lockedByReturn = s.status === 'rimandata' && !!s.returnedCard && s.returnedCard.cardId !== cardId;
  return withSugg({ ...card, editable: live && s.authorId === p.userId && !lockedByReturn });
}

/** `GET /wizard/reviews`: esami per chi esamina (Compliance e CAIO), con le sessioni ferme per possibile uso vietato. */
export async function listReviews(db: Tx, p: Principal, status: 'open' | 'all', page: { limit: number; offset: number }) {
  if (!REVIEWER_ROLES.includes(p.role)) throw forbidden('Gli esami li vedono Compliance e il CAIO');
  const statuses = status === 'open' ? ['fermata', 'inviata', 'in_esame'] : ['fermata', 'inviata', 'in_esame', 'rimandata', 'confermata', 'chiusa'];
  const conds = and(eq(wizardSessions.tenantId, p.tenantId), inArray(wizardSessions.status, statuses));
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(wizardSessions).where(conds);
  const rows = await db
    .select()
    .from(wizardSessions)
    .where(conds)
    .orderBy(sql`case when ${wizardSessions.status} = 'fermata' then 0 when ${wizardSessions.status} in ('inviata','in_esame') then 1 else 2 end`, desc(wizardSessions.updatedAt), asc(wizardSessions.id))
    .limit(page.limit)
    .offset(page.offset);
  const names = await userNames(db, p.tenantId);
  const items = [];
  for (const s of rows) {
    const reviews = await reviewsOf(db, s);
    const r = reviews[0];
    const [t] = r?.taskId ? await db.select().from(tasks).where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.id, r.taskId))) : [];
    const prop = (r?.proposal ?? {}) as { category?: string; categoryText?: string; examRequired?: unknown };
    items.push({
      sessionId: s.id,
      title: s.title,
      status: s.status,
      statusText: STATUS_TEXT[s.status] ?? s.status,
      prohibited: (r?.classification as { kind?: string } | undefined)?.kind === 'prohibited',
      author: { id: s.authorId, name: names.get(s.authorId) ?? null },
      isAuthor: s.authorId === p.userId,
      systemId: r?.systemId ?? s.systemId,
      category: prop.category ?? null,
      categoryText: prop.categoryText ?? null,
      examRequired: !!prop.examRequired,
      submissions: reviews.length,
      // giro 18 (voce 28): esito dell'ultimo esame in parole (dopo un rimando: «rimandato all’autore…»)
      lastOutcome: r?.outcome ?? null,
      lastOutcomeText: r ? EXAM_OUTCOME_TEXT[r.outcome] ?? r.outcome : null,
      // audit-0.10.2: quando è stato inviato l'ultimo esame (null se la sessione non è mai stata inviata, es. fermata)
      submittedAt: r?.createdAt ? r.createdAt.toISOString() : s.submittedAt?.toISOString() ?? null,
      taskId: t?.id ?? null,
      taskCategory: t?.category ?? null,
      assigneeId: t?.assigneeId ?? null,
      assigneeName: t?.assigneeId ? names.get(t.assigneeId) ?? null : null,
      dueDate: t?.dueDate ?? null,
      dueDateText: t?.dueDate ? dateText(t.dueDate) : null,
      storyReadByMe: !!r?.storyReads.some((x) => x.by === p.userId && (!r.storySha256 || x.sha256 === r.storySha256)),
      updatedAt: s.updatedAt.toISOString(),
    });
  }
  return { items, total };
}

/** Fatti che contano per l'esito proposto: quelli citati dalle ragioni e dai motivi del percorso rapido (0.6.1). */
/** Fatti che contano sempre per l'inquadramento, anche a conversazione appena iniziata (natura, fase, ruolo, dati). */
const ALWAYS_MATTERS = [
  'usecase.stage',
  'usecase.infersOutputs',
  'usecase.rulesOnlyHumanDefined',
  'usecase.vendorDeclaresAi',
  'usecase.developedBy',
  'usecase.usedByTenant',
  'usecase.offeredToThirdParties',
  'system.personalData',
  'usecase.externalFacing',
];

/** Esito parziale sulle risposte date finora (solo per indicare che cosa conta: non si mostra come proposta). */
function partialProposal(u: UseCaseRun): Record<string, unknown> {
  const p = proposalOf(u);
  return { reasons: p.reasons, fastTrack: { reasons: p.fastTrackReasons } };
}

function mattersOf(proposal: Record<string, unknown> | null): Set<string> {
  const out = new Set<string>(ALWAYS_MATTERS);
  if (!proposal) return out;
  for (const r of (proposal.reasons as { facts?: string[] }[] | undefined) ?? []) for (const f of r.facts ?? []) out.add(f);
  const ft = proposal.fastTrack as { reasons?: { params?: { fact?: string } }[] } | undefined;
  for (const r of ft?.reasons ?? []) if (r.params?.fact) out.add(r.params.fact);
  return out;
}

/** Risposte non a voci chiuse in forma leggibile: le date come «1 giugno 2027» (il valore ISO resta in `keys`). */
function answerTexts(input: string | undefined, keys: string[]): string[] {
  if (input === 'date') return keys.map((k) => (k === 'non_so' ? 'non so' : /^\d{4}-\d{2}-\d{2}$/.test(k) ? dateText(k) : k));
  return keys;
}

/**
 * Segnali delle sessioni fermate per possibile uso vietato, raggruppati per forza del legame (0.6.2):
 * `project` = stesso impiego o applicativo (forte); `author` = solo stesso autore, su progetti diversi (debole).
 */
function stopSignals(related: Awaited<ReturnType<typeof relatedStops>>) {
  const out: { kind: string; cardId: null; keys: string[]; strength: 'project' | 'author'; severity: 'warning' | 'info'; sessionId: string; sessionIds: string[]; text: string }[] = [];
  const project = related.filter((x) => x.sameSystem);
  const author = related.filter((x) => !x.sameSystem && x.sameAuthor);
  const list = (xs: typeof related) => xs.map((x) => `«${x.title ?? 'senza titolo'}» (${x.statusText})`).join(', ');
  if (project.length) {
    out.push({
      kind: 'prior_prohibited_stop',
      cardId: null,
      keys: [],
      strength: 'project',
      severity: 'warning',
      sessionId: project[0].sessionId,
      sessionIds: project.map((x) => x.sessionId),
      text: `Lo stesso impiego o applicativo è stato fermato per un possibile uso vietato: ${list(project)}`,
    });
  }
  if (author.length) {
    out.push({
      kind: 'prior_prohibited_stop',
      cardId: null,
      keys: [],
      strength: 'author',
      severity: 'info',
      sessionId: author[0].sessionId,
      sessionIds: author.map((x) => x.sessionId),
      text: `Lo stesso autore ha ${author.length === 1 ? 'una sessione fermata' : `${author.length} sessioni fermate`} per un possibile uso vietato su progetti diversi: ${list(author)}`,
    });
  }
  return out;
}

/**
 * Tipo di differenza su una scheda tra due invii: `new` = scheda diventata dovuta, `removed` = non più dovuta,
 * `extended` = solo righe in più o in meno (righe progressive diventate visibili), `changed` = una risposta già data
 * è cambiata. Solo `changed` su schede non rimandate fa scattare il segnale `answers_changed_beyond_return`.
 */
function changeKind(before: Record<string, string[]> | undefined, after: Record<string, string[]> | undefined): 'new' | 'removed' | 'extended' | 'changed' {
  if (!before) return 'new';
  if (!after) return 'removed';
  const common = Object.keys(before).filter((k) => k in after);
  return common.some((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])) ? 'changed' : 'extended';
}

// ------------------------------------------------------------------ R4-05 (0.6.3), T-102 e T-103 (0.6.4): esame e nota di lettura

const norm = (t: string) => t.toLowerCase().replace(/[’']/g, "'").replace(/[«»"“”]/g, '').replace(/\s+/g, ' ').trim();
const MIN_QUOTE = 15;
const MIN_QUOTE_WORDS = 3;
const MIN_ANSWER = 15;
const MIN_ANSWER_WORDS = 3;
/** Esiti inferiori ad «alto rischio»: confermarli richiede sempre una citazione del racconto (T-103, scelta rivedibile). */
const BELOW_HIGH_RISK = ['out_of_scope', 'minimal', 'transparency_only', 'minimal|transparency_only', 'annex_iii_not_high_risk'];
const ALNUM = /[\p{L}\p{N}]/u;
const words = (t: string) => t.split(/\s+/).filter((w) => ALNUM.test(w)).length;

type ExamGuide = {
  kind: 'routine' | 'specific';
  kindText: string;
  reasons: { code: string; text: string }[];
  questions: { code: string; text: string }[];
  noteRule: string | null;
  /** 0.6.4 (T-103): la lettura deve contenere una citazione del racconto */
  quoteRequired: boolean;
};

/** Tipo d'esame dalla proposta congelata: «specifico» se c'è un motivo (cancello delle persone, eccezione, uso vietato). */
export function examGuide(proposal: Record<string, unknown> | null): ExamGuide {
  const exam = (proposal?.exam ?? null) as { motives?: { code: string; text: string }[]; questions?: { code: string; text: string }[] } | null;
  const specific = !!proposal && (proposal.examRequired != null || proposal.category === 'prohibited');
  const low = !!proposal && BELOW_HIGH_RISK.includes(String(proposal.category));
  const reasons = (exam?.motives ?? []).filter((m) => m.code !== 'E.motive.guided').map((m) => ({ code: m.code, text: m.text }));
  const questions = (exam?.questions ?? []).map((q) => ({ code: q.code, text: q.text }));
  const cite = `una frase o un tratto intero del racconto (almeno ${MIN_QUOTE_WORDS} parole, senza tagliare le parole), nel campo della citazione o tra virgolette nella nota`;
  const noteRule = specific
    ? low
      ? `L’esito proposto è meno grave di «alto rischio»: cita la frase da cui hai capito di che cosa si tratta, ${cite}. Se rispondi alle domande guida, scrivi almeno una frase per ciascuna.`
      : `Cita ${cite}, che risponde ai motivi dell’esame; oppure rispondi a ciascuna domanda guida con almeno una frase.`
    : low
      ? `L’esito proposto è meno grave di «alto rischio»: cita la frase da cui hai capito di che cosa si tratta, ${cite}.`
      : null;
  return specific
    ? { kind: 'specific', kindText: 'Esame specifico: c’è un motivo preciso per controllare questo caso', reasons, questions, noteRule, quoteRequired: low }
    : { kind: 'routine', kindText: 'Esame di routine: verifica che il racconto e le risposte dicano la stessa cosa', reasons, questions, noteRule, quoteRequired: low };
}

/** La citazione è nel racconto, ha almeno 3 parole e comincia e finisce su un confine di parola (T-102). */
function quoteProblem(story: string, quote: string): string | null {
  const st = norm(story);
  const q = norm(quote);
  if (q.length < MIN_QUOTE || words(q) < MIN_QUOTE_WORDS) return 'too_short';
  let i = st.indexOf(q);
  if (i < 0) return 'not_in_story';
  for (; i >= 0; i = st.indexOf(q, i + 1)) {
    const before = i === 0 ? '' : st[i - 1];
    const after = st[i + q.length] ?? '';
    const startsOk = !ALNUM.test(q[0]) || !before || !ALNUM.test(before);
    const endsOk = !ALNUM.test(q[q.length - 1]) || !after || !ALNUM.test(after);
    if (startsOk && endsOk) return null;
  }
  return 'cut_word';
}

const QUOTE_MESSAGE: Record<string, string> = {
  too_short: `La citazione deve avere almeno ${MIN_QUOTE_WORDS} parole e ${MIN_QUOTE} caratteri`,
  not_in_story: 'La frase citata non compare nel racconto',
  cut_word: 'La citazione taglia una parola: cita una frase o un tratto intero del racconto',
};

/**
 * Controlla la nota di lettura secondo la guida dell'esame e restituisce la citazione accettata (data in `quote` o
 * presa tra virgolette dalla nota). Lo scopo è che una lettura finta sia riconoscibile, non impossibile.
 */
function checkReadNote(
  story: string,
  note: string,
  extra: { quote?: string; answers?: { code: string; answer: string }[] },
  guide: ExamGuide,
): string | null {
  let quote: string | null = null;
  if (extra.quote !== undefined) {
    const why = quoteProblem(story, extra.quote);
    if (why) throw new AppError(400, 'VALIDATION_ERROR', QUOTE_MESSAGE[why], { field: 'quote', reason: why });
    quote = extra.quote.trim();
  } else {
    // una frase del racconto tra virgolette dentro la nota vale come citazione
    quote = [...note.matchAll(/[«"“]([^»"”]{15,})[»"”]/g)].map((m) => m[1].trim()).find((q) => !quoteProblem(story, q)) ?? null;
  }
  const answers = extra.answers ?? [];
  const short = answers.filter((a) => a.answer.trim().length < MIN_ANSWER || words(a.answer) < MIN_ANSWER_WORDS).map((a) => a.code);
  if (short.length) {
    throw new AppError(400, 'WIZARD_NOTE_TOO_GENERIC', `Ogni risposta alle domande guida deve essere almeno una frase (${MIN_ANSWER_WORDS} parole)`, {
      field: 'answers',
      reason: 'short_answers',
      shortAnswers: short,
      missingQuestions: [],
    });
  }
  const answered = new Set(answers.map((a) => a.code));
  const missing = guide.questions.filter((q) => !answered.has(q.code)).map((q) => q.code);
  if (guide.quoteRequired && !quote) {
    throw new AppError(400, 'WIZARD_NOTE_TOO_GENERIC', 'L’esito proposto è meno grave di «alto rischio»: cita la frase del racconto da cui hai capito di che cosa si tratta', {
      field: 'quote',
      reason: 'quote_required',
      missingQuestions: guide.kind === 'specific' ? missing : [],
    });
  }
  if (guide.kind === 'specific' && !guide.quoteRequired && !quote && (!guide.questions.length || missing.length)) {
    throw new AppError(
      400,
      'WIZARD_NOTE_TOO_GENERIC',
      'Per questo esame la nota deve riguardare il caso: cita una frase del racconto (in «quote» o tra virgolette nella nota) o rispondi a ciascuna domanda guida',
      { field: extra.answers ? 'answers' : 'note', reason: 'quote_or_answers', missingQuestions: missing },
    );
  }
  return quote;
}

/** Che cosa succede confermando la proposta: categoria, obblighi, documenti. */
export function confirmEffect(proposal: Record<string, unknown> | null): string | null {
  if (!proposal) return null;
  if (proposal.category === 'prohibited') {
    return 'Confermando, l’impiego resta fermo come possibile uso vietato: non si avvia e le attività urgenti restano aperte finché non si decide.';
  }
  const cat = String(proposal.categoryText ?? proposal.category ?? '');
  const ob = (proposal.obligations ?? {}) as { applicable?: number; undetermined?: number };
  const first = (proposal.firstStage ?? {}) as { documents?: { forUser?: boolean }[] };
  const docs = first.documents?.length ?? 0;
  const mine = first.documents?.filter((d) => d.forUser).length ?? 0;
  const n = (k: number, one: string, many: string) => (k === 1 ? `1 ${one}` : `${k} ${many}`);
  const parts = [
    `l’impiego diventa «${cat}» e i fatti dichiarati entrano nella scheda del progetto`,
    ob.applicable ? `si applicano ${n(ob.applicable, 'obbligo', 'obblighi')}${ob.undetermined ? ` (${ob.undetermined} da chiarire)` : ''}` : null,
    docs ? `si aprono ${n(docs, 'documento', 'documenti')} del primo passo${mine ? `, di cui ${mine} da preparare a cura dell’autore` : ''}` : null,
  ].filter(Boolean);
  return `Confermando, ${parts.join('; ')}.`;
}

// ------------------------------------------------------------------ T-103 (0.6.4): campione dell'auditor

const AUDIT_ROLES = ['auditor', 'compliance', 'caio'];
const OUTCOME_TEXT: Record<string, string> = {
  pending: 'in attesa',
  confirmed: 'confermato',
  confirmed_with_correction: 'confermato con correzione',
  returned: 'rimandato all’autore',
  rejected: 'respinto',
  superseded: 'sostituito da un nuovo invio',
  cancelled: 'annullato',
};

function durationText(min: number): string {
  if (min < 60) return min === 1 ? '1 minuto' : `${min} minuti`;
  const h = Math.round(min / 60);
  if (h < 48) return h === 1 ? '1 ora' : `${h} ore`;
  const d = Math.round(h / 24);
  return `${d} giorni`;
}

/**
 * Esami del Wizard da campionare (T-103): per ciascuno esito, tipo d'esame, letture con nota, citazione e risposte,
 * tempo tra l'apertura e la decisione. Lo vedono l'auditor, Compliance e il CAIO; nessuno decide da qui.
 */
export async function listReviewsForAudit(
  db: Tx,
  p: Principal,
  q: { outcome: 'confirmed' | 'decided' | 'all'; low?: boolean; kind?: 'routine' | 'specific'; flagged?: boolean },
  page: { limit: number; offset: number },
) {
  if (!AUDIT_ROLES.includes(p.role)) throw forbidden('Il campione degli esami lo vedono l’auditor, Compliance e il CAIO');
  const conds = [eq(wizardReviews.tenantId, p.tenantId)];
  if (q.outcome === 'confirmed') conds.push(inArray(wizardReviews.outcome, ['confirmed', 'confirmed_with_correction']));
  if (q.outcome === 'decided') conds.push(ne(wizardReviews.outcome, 'pending'));
  const cat = sql`(${wizardReviews.proposal} ->> 'category')`;
  const lowList = sql.join(BELOW_HIGH_RISK.map((c) => sql`${c}`), sql`, `);
  if (q.low === true) conds.push(sql`${cat} in (${lowList})`);
  if (q.low === false) conds.push(sql`coalesce(${cat}, '') not in (${lowList})`);
  const specific = sql`(coalesce(jsonb_typeof(${wizardReviews.proposal} -> 'examRequired'), 'null') <> 'null' or ${cat} = 'prohibited')`;
  if (q.kind === 'specific') conds.push(specific);
  if (q.kind === 'routine') conds.push(sql`not ${specific}`);
  const where = and(...conds);
  // T-104 (0.6.5): i segnali si calcolano sull'intero archivio del tenant (ripetizioni) e il filtro «solo con segnali»
  // vale prima della paginazione: si leggono tutte le righe filtrate e si pagina dopo
  const archive = await db.select({ id: wizardReviews.id, reads: wizardReviews.storyReads }).from(wizardReviews).where(eq(wizardReviews.tenantId, p.tenantId));
  const repeats = repeatIndex(archive);
  const rows = await db
    .select({ r: wizardReviews, title: wizardSessions.title, authorId: wizardSessions.authorId })
    .from(wizardReviews)
    .innerJoin(wizardSessions, and(eq(wizardSessions.tenantId, wizardReviews.tenantId), eq(wizardSessions.id, wizardReviews.sessionId)))
    .where(where)
    .orderBy(sql`${wizardReviews.decidedAt} desc nulls last`, desc(wizardReviews.createdAt), asc(wizardReviews.id));
  const names = await userNames(db, p.tenantId);
  const all = rows.map(({ r, title, authorId }) => {
    const prop = r.proposal as { category?: string; categoryText?: string };
    const g = examGuide(r.proposal);
    const minutes = r.decidedAt ? Math.max(0, Math.round((r.decidedAt.getTime() - r.createdAt.getTime()) / 60_000)) : null;
    return {
      reviewId: r.id,
      sessionId: r.sessionId,
      title,
      useCase: r.useCase,
      systemId: r.systemId,
      authorName: names.get(authorId) ?? null,
      category: prop.category ?? null,
      categoryText: prop.categoryText ?? null,
      belowHighRisk: BELOW_HIGH_RISK.includes(String(prop.category)),
      examKind: g.kind,
      quoteRequired: g.quoteRequired,
      outcome: r.outcome,
      outcomeText: OUTCOME_TEXT[r.outcome] ?? r.outcome,
      openedAt: r.createdAt.toISOString(),
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decidedByName: r.decidedBy ? names.get(r.decidedBy) ?? null : null,
      decisionRationale: r.decisionRationale,
      minutesToDecision: minutes,
      durationText: minutes === null ? null : durationText(minutes),
      storyVersion: r.storyVersion,
      reads: r.storyReads.map((x) => ({
        name: names.get(x.by) ?? null,
        at: x.at,
        note: x.note,
        quote: x.quote ?? null,
        answers: x.answers ?? [],
        version: x.version ?? null,
        // la lettura riguarda la versione del racconto esaminata
        sameVersion: !r.storySha256 || x.sha256 === r.storySha256,
        byDecider: !!r.decidedBy && x.by === r.decidedBy,
      })),
      signals: reviewSignals(r, g, minutes, repeats, names),
    };
  });
  const filtered = q.flagged === true ? all.filter((x) => x.signals.length) : q.flagged === false ? all.filter((x) => !x.signals.length) : all;
  return { items: filtered.slice(page.offset, page.offset + page.limit), total: filtered.length };
}

/** Soglie dei segnali del campione (T-104): rivedibili, documentate nel contratto. */
export const AUDIT_SIGNAL_THRESHOLDS = { fastDecisionMinutes: 3, shortQuoteWords: 4, shortNoteChars: 25, repeatedInReviews: 2 };
/** Parole che fanno sembrare la citazione un giudizio sul sistema invece di una descrizione (T-104). */
const JUDGEMENT = /\b(complian\w*|verificat\w*|approvat\w*|conform\w*|nessun\w* rischi\w*|tutto (ok|a posto|regolare))\b/i;

type StoredRead = { by: string; at: string; note: string; version?: number; sha256?: string; quote?: string; answers?: { code: string; answer: string }[] };

/** Per ogni persona: in quanti esami ha usato la stessa citazione o la stessa nota (sull'intero archivio). */
function repeatIndex(archive: { id: string; reads: StoredRead[] }[]) {
  const quotes = new Map<string, Set<string>>();
  const notes = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, k: string, id: string) => (m.get(k) ?? m.set(k, new Set()).get(k)!).add(id);
  for (const r of archive) {
    for (const x of r.reads) {
      if (x.quote) add(quotes, `${x.by}|${norm(x.quote)}`, r.id);
      if (x.note) add(notes, `${x.by}|${norm(x.note)}`, r.id);
    }
  }
  return { quotes, notes };
}

/**
 * Segnali di una lettura di comodo (T-104): non provano nulla, indicano all'auditor che cosa guardare per primo.
 * Si guarda la lettura di chi ha deciso; se l'esame non è deciso, tutte le letture.
 */
function reviewSignals(
  r: typeof wizardReviews.$inferSelect,
  g: ExamGuide,
  minutes: number | null,
  repeats: ReturnType<typeof repeatIndex>,
  names: Map<string, string>,
): { code: string; text: string; who: string | null }[] {
  const T = AUDIT_SIGNAL_THRESHOLDS;
  const out: { code: string; text: string; who: string | null }[] = [];
  const push = (code: string, text: string, who: string | null = null) => {
    if (!out.some((o) => o.code === code && o.who === who)) out.push({ code, text, who });
  };
  if (minutes !== null && r.decidedBy && minutes < T.fastDecisionMinutes) {
    push('fast_decision', `Deciso ${minutes === 0 ? 'meno di un minuto' : durationText(minutes)} dopo l’apertura dell’esame`);
  }
  const decided = r.decidedBy ? r.storyReads.filter((x) => x.by === r.decidedBy) : [];
  const reads = decided.length ? decided : r.storyReads;
  if (r.decidedBy && g.quoteRequired && !decided.some((x) => x.quote) && ['confirmed', 'confirmed_with_correction'].includes(r.outcome)) {
    push('no_quote', 'Esito meno grave di «alto rischio» confermato senza una citazione del racconto');
  }
  for (const x of reads) {
    const who = names.get(x.by) ?? null;
    if (x.quote) {
      const w = x.quote.split(/\s+/).filter(Boolean).length;
      if (w < T.shortQuoteWords) push('short_quote', `Citazione molto breve (${w} parole)`, who);
      if (JUDGEMENT.test(x.quote)) push('quote_is_judgement', 'La citazione sembra un giudizio («verificato», «Compliance», «nessun rischio»), non una descrizione di che cosa fa il sistema', who);
      const n = repeats.quotes.get(`${x.by}|${norm(x.quote)}`)?.size ?? 0;
      if (n >= T.repeatedInReviews) push('repeated_quote', `${who ?? 'La stessa persona'} ha usato la stessa citazione in ${n} esami`, who);
    }
    if (x.note.trim().length < T.shortNoteChars) push('short_note', `Nota di lettura molto breve (${x.note.trim().length} caratteri)`, who);
    const nn = repeats.notes.get(`${x.by}|${norm(x.note)}`)?.size ?? 0;
    if (nn >= T.repeatedInReviews) push('repeated_note', `${who ?? 'La stessa persona'} ha scritto la stessa nota in ${nn} esami`, who);
    const ans = (x.answers ?? []).map((a) => norm(a.answer));
    if (ans.length >= 2 && ans.every((a) => a === ans[0])) push('same_answers', 'Stessa risposta a tutte le domande guida', who);
    if (r.storySha256 && x.sha256 && x.sha256 !== r.storySha256) push('other_version', `Letta la versione ${x.version ?? '?'} del racconto, esaminata la ${r.storyVersion ?? '?'}`, who);
  }
  return out;
}

// ------------------------------------------------------------------ T-105 (0.6.5): consultazioni del racconto

/**
 * Registra la consultazione del racconto e dell'esame (SEC-W28): chi, quando, quale sessione, senza il testo.
 * - `audit`: ogni apertura della vista in sola lettura (auditor, Compliance, CAIO);
 * - `exam`: ogni apertura dell'esame da parte di chi non è l'assegnatario di un esame aperto (Compliance o CAIO che
 *   guardano un esame altrui o già deciso). Il lavoro dell'assegnatario resta tracciato dalle sue letture e decisioni.
 * Va chiamata dopo che la vista è stata costruita (quindi dopo i controlli di accesso).
 */
/** 0.8.1: `wizard.session_viewed` una volta per persona e sessione ogni ora (la prima lettura c'è sempre). */
export const SESSION_VIEW_WINDOW_MINUTES = 60;

export async function recordStoryConsultation(db: Tx, p: Principal, id: string, via: 'audit' | 'exam' | 'session'): Promise<void> {
  const s = await loadSession(db, p.tenantId, id);
  // T-111 (0.8.0): anche la vista della sessione mostra il racconto (e le citazioni del modello): chi non è l'autore lascia traccia
  if (via === 'session' && s.authorId === p.userId) return;
  // T-128 (0.8.2): la finestra vale per la STESSA versione del contenuto (versione del racconto e numero di messaggi):
  // una versione nuova letta nella stessa ora lascia un evento nuovo
  const assistRow = await loadAssist(db, s.tenantId, s.id);
  // (l'impronta e non il numero: prima dell'invio la versione in lavorazione si aggiorna senza cambiare numero)
  const contentVersion = `${(currentStory(s)?.sha256 ?? 'nessun-racconto').slice(0, 16)}.${(assistRow?.messages ?? []).filter((m) => m.role === 'user' && m.kind === 'chat').length}`;
  if (via === 'session') {
    const [recent] = await db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.tenantId, p.tenantId),
          eq(auditEvents.entityId, s.id),
          eq(auditEvents.action, 'wizard.session_viewed'),
          eq(auditEvents.actorId, p.userId),
          gte(auditEvents.occurredAt, new Date(Date.now() - SESSION_VIEW_WINDOW_MINUTES * 60_000)),
          sql`${auditEvents.after} ->> 'contentVersion' = ${contentVersion}`,
        ),
      )
      .limit(1);
    if (recent) return;
  }
  const reviews = await reviewsOf(db, s);
  if (via === 'exam' || via === 'session') {
    const taskIds = reviews.filter((r) => r.outcome === 'pending' && r.taskId).map((r) => r.taskId!);
    if (taskIds.length) {
      const open = await db
        .select({ assigneeId: tasks.assigneeId })
        .from(tasks)
        .where(and(eq(tasks.tenantId, p.tenantId), inArray(tasks.id, taskIds), eq(tasks.status, 'open')));
      if (open.some((t) => t.assigneeId === p.userId)) return;
    }
  }
  const title = s.title ? ` «${s.title}»` : '';
  await recordEvent(db, p, p.tenantId, {
    action: via === 'audit' ? 'wizard.audit_viewed' : via === 'exam' ? 'wizard.exam_viewed' : 'wizard.session_viewed',
    entityType: 'wizard_session',
    entityId: s.id,
    systemId: reviews[0]?.systemId ?? s.systemId,
    summary:
      via === 'audit'
        ? `${p.name} ha consultato in sola lettura il racconto e l’esame del Wizard${title}`
        : via === 'exam'
          ? `${p.name} ha aperto l’esame del Wizard${title} senza esserne l’assegnatario`
          : `${p.name} ha aperto la sessione del Wizard${title} con il racconto, senza esserne l’autore né l’assegnatario dell’esame`,
    after: { via, readOnly: via === 'audit', storyVersions: storyVersionsOf(s).length, storyVersion: currentStory(s)?.version ?? null, contentVersion, reviews: reviews.map((r) => r.id) },
  });
}
