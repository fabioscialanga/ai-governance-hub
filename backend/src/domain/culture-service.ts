/**
 * Cultura e adesione (contratto cul-0.1.0, versione minima): scritture e letture del server.
 *
 * (a) «Racconta un'esperienza». L'autore resta nascosto a TUTTI (salvo «Mostra il mio nome»):
 *  - nessuna colonna con l'utente: `author_ref` è un'impronta HMAC per singola esperienza, con una chiave derivata dalla
 *    chiave del server (`configureCultureKey`), che il database non conosce. Chi legge il database non risale all'autore
 *    né collega due esperienze della stessa persona; il server riconosce l'autore solo ricalcolando l'impronta in memoria
 *    («Le mie esperienze», quota giornaliera, rinvio, ritiro, esclusione dal controllo);
 *  - solo il giorno, mai l'ora; nessun registro, attività, avviso o conteggio nasce all'invio: tutto nasce al RILASCIO del
 *    giorno dopo (`refreshCulture`), in ordine casuale, con il codice assegnato allora e la data a mezzanotte (come la
 *    segnalazione anonima di «Usi non autorizzati»);
 *  - chi controlla lo sceglie il punto unico (`policy.pickCultureChecker`) a caso tra gli ammessi, mai l'autore né chi
 *    deriva da lui (origini); non modifica il testo (SoD-CUL-3, anche nel database): pubblica o restituisce con una nota;
 *  - nessun avviso all'autore (lo stato lo vede in «Le mie esperienze»): un avviso o un'e-mail legherebbe la persona
 *    all'esperienza nella coda degli avvisi.
 * (b) Risultati AGGREGATI di un questionario esterno, dietro un interruttore spento (acceso solo con la conferma del DPO).
 *     Il file si controlla per intero prima di ogni scrittura e non si conserva (solo l'impronta SHA-256).
 *
 * Ogni cambio di stato scrive il registro con `recordEvent` (mai insert diretti), senza l'autore delle esperienze.
 */
import crypto from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { tasks } from '../db/schema.js';
import type { Principal } from '../auth/types.js';
import { recordEvent } from '../audit/audit.js';
import { AppError, conflict, notFound, validationError } from '../errors.js';
import { enqueueNotification } from '../notifications/index.js';
import { addDays, today } from '../util/dates.js';
import { addBusinessDays, now } from '../util/clock.js';
import { detectAllowedType } from '../storage/file-validation.js';
import { getKMin } from '../mvp3/common/settings.js';
import { assertCollectionCleared } from '../mvp3/common/collections.js';
import { hasQualifier, requireModule } from '../mvp3/common/access.js';
import { assertNoIdentifiers, orgUnits, tenantMode } from './shadow-service.js';
import { assertAllowed, decideCultureAct, pickCultureChecker, pickShadowAssignee, pickSurveyPublisher, withOrigins, type CultureAct } from './policy.js';
import {
  AUTHOR_REF_KEEP_DAYS,
  CHECK_DAYS,
  EXPERIENCES_PER_DAY,
  MODULE,
  OUTCOME_LABEL,
  QUESTIONS,
  QUESTION_SET_VERSION,
  SURVEY_MAX_BYTES,
  TEXT,
  WITHDRAWN_KEEP_DAYS,
  experienceNext,
  ibanField,
  inconsistentAreas,
  parseSurveyFile,
  pct,
  perceptionOf,
  periodLabel,
  periodOf,
  periodRange,
  revealingChanges,
  sumCounts,
  thresholdMessage,
  type Counts,
  type Outcome,
} from './culture-rules.js';

type Row = Record<string, unknown>;
const rows = async <T = Row>(db: Executor, q: ReturnType<typeof sql>) => (await db.execute(q)).rows as T[];
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const midnight = (day: string) => new Date(`${day}T00:00:00.000Z`);

/* ------------------------------------------------------------------------------------------ impronta dell'autore */

let AUTHOR_KEY: Buffer | null = null;
/** Chiave delle impronte d'autore, derivata dalla chiave del server (chiamata una volta all'avvio, in `app.ts`). */
export function configureCultureKey(serverKey: Buffer): void {
  AUTHOR_KEY = Buffer.from(crypto.hkdfSync('sha256', serverKey, Buffer.alloc(0), 'agh-culture-author-v1', 32));
}
export const cultureKeyConfigured = () => AUTHOR_KEY !== null;
function authorKey(): Buffer {
  if (!AUTHOR_KEY) throw new Error('Cultura e adesione: chiave delle impronte non configurata (configureCultureKey)');
  return AUTHOR_KEY;
}
/** Impronta dell'autore di UNA esperienza: diversa per ogni esperienza, non ricavabile senza la chiave del server. */
export const authorRefOf = (tenantId: string, userId: string, experienceId: string) =>
  crypto.createHmac('sha256', authorKey()).update(`${tenantId}|${userId}|${experienceId}`).digest('base64url');
const isAuthorOf = (tenantId: string, userId: string, e: { id: string; authorRef: string | null }) => {
  if (!e.authorRef) return false;
  const a = Buffer.from(authorRefOf(tenantId, userId, e.id));
  const b = Buffer.from(e.authorRef);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
/** Autore di un'esperienza, cercato SOLO in memoria tra le persone dell'organizzazione (mai salvato, mai restituito). */
async function authorIdOf(db: Executor, tenantId: string, e: { id: string; authorRef: string | null }): Promise<string | null> {
  if (!e.authorRef) return null;
  for (const u of await rows<{ id: string }>(db, sql`select id from users where tenant_id = ${tenantId}`)) if (isAuthorOf(tenantId, u.id, e)) return u.id;
  return null;
}
/** Attore del registro per invio e ritiro: l'autore, non mostrato (eccezione dichiarata, contratto §6.4). */
const HIDDEN_AUTHOR = { userId: null, name: 'Autore dell’esperienza (non mostrato)', role: null, tenantId: '', tenantName: '', authMethod: null } as unknown as Principal;

/* ------------------------------------------------------------------------------------------------- esperienze */

export type ExperienceRec = {
  id: string;
  tenantId: string;
  code: string | null;
  title: string;
  activity: string;
  whatWasDone: string;
  outcome: Outcome;
  advice: string;
  systemId: string | null;
  toolName: string | null;
  authorRef: string | null;
  authorVisible: boolean;
  authorName: string | null;
  writtenOnBehalf: boolean;
  status: 'submitted' | 'in_check' | 'returned' | 'published' | 'withdrawn';
  returnNote: string | null;
  checkedBy: string | null;
  submittedOn: string;
  publishedOn: string | null;
  withdrawnOn: string | null;
  withdrawalLogged: boolean;
  version: number;
};
function mapExp(r: Row): ExperienceRec {
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    code: str(r.code),
    title: String(r.title),
    activity: String(r.activity),
    whatWasDone: String(r.what_was_done),
    outcome: String(r.outcome) as Outcome,
    advice: String(r.advice),
    systemId: str(r.system_id),
    toolName: str(r.tool_name),
    authorRef: str(r.author_ref),
    authorVisible: !!r.author_visible,
    authorName: str(r.author_name),
    writtenOnBehalf: !!r.written_on_behalf,
    status: String(r.status) as ExperienceRec['status'],
    returnNote: str(r.return_note),
    checkedBy: str(r.checked_by),
    submittedOn: String(r.submitted_on),
    publishedOn: str(r.published_on),
    withdrawnOn: str(r.withdrawn_on),
    withdrawalLogged: !!r.withdrawal_logged,
    version: Number(r.version),
  };
}
export async function loadExperience(db: Executor, tenantId: string, id: string): Promise<ExperienceRec | null> {
  const r = (await rows(db, sql`select * from experiences where tenant_id = ${tenantId} and id = ${id}`))[0];
  return r ? mapExp(r) : null;
}
const stateChanged = () => conflict('EXPERIENCE_STATE_CHANGED', 'L’esperienza è cambiata mentre la guardavi: ricarica la pagina');
/** Scrittura atomica sulla versione letta (corsa tra due scritture → 409, nessuna scrittura). */
async function bumpExp(db: Executor, e: ExperienceRec, fields: Record<string, unknown>): Promise<ExperienceRec> {
  const sets = Object.entries(fields).map(([k, v]) => (v === null || v === undefined ? sql`${sql.identifier(k)} = null` : sql`${sql.identifier(k)} = ${v}`));
  const r = await rows(db, sql`update experiences set ${sql.join([...sets, sql`version = version + 1`], sql`, `)} where tenant_id = ${e.tenantId} and id = ${e.id} and version = ${e.version} returning *`);
  if (!r.length) throw stateChanged();
  return mapExp(r[0]);
}

async function systemNameOf(db: Executor, tenantId: string, id: string | null): Promise<string | null> {
  if (!id) return null;
  return (await rows<{ name: string }>(db, sql`select name from ai_systems where tenant_id = ${tenantId} and id = ${id}`))[0]?.name ?? null;
}

export type ExperienceBody = {
  title: string;
  activity: string;
  whatWasDone: string;
  outcome: Outcome;
  advice: string;
  systemId?: string | null;
  toolName?: string | null;
  authorVisible: boolean;
  writtenOnBehalf: boolean;
  noConfidentialDeclared: true;
};
/** Controlli comuni a invio e rinvio: impiego del tenant, nessun identificativo di persona (anche IBAN). */
async function checkBody(db: Executor, p: Principal, b: ExperienceBody) {
  if (b.systemId && !(await systemNameOf(db, p.tenantId, b.systemId))) throw validationError('Scegli uno strumento dall’elenco', { field: 'systemId' });
  const fields = { title: b.title, activity: b.activity, whatWasDone: b.whatWasDone, advice: b.advice, toolName: b.toolName ?? null };
  await assertNoIdentifiers(db, p.tenantId, fields);
  const iban = ibanField(fields);
  if (iban) throw new AppError(400, 'PERSONAL_IDENTIFIER_NOT_ALLOWED', 'Hai scritto un indirizzo e-mail, un numero o il nome di una persona: toglilo, qui non servono.', { field: iban });
}

/**
 * Invio di un'esperienza. Non scrive registro, attività né avvisi: nascono al rilascio del giorno dopo. Quota: al massimo
 * `EXPERIENCES_PER_DAY` al giorno per persona, contate ricalcolando l'impronta sulle esperienze del giorno.
 */
export async function submitExperience(db: Executor, p: Principal, b: ExperienceBody) {
  await checkBody(db, p, b);
  const day = today();
  // un lucchetto per persona e giorno (chiave in memoria di PostgreSQL, non salvata): due invii insieme non superano la quota
  const lockKey = crypto.createHmac('sha256', authorKey()).update(`quota|${p.tenantId}|${p.userId}|${day}`).digest('hex');
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`);
  const todays = await rows<{ id: string; author_ref: string | null }>(db, sql`select id, author_ref from experiences where tenant_id = ${p.tenantId} and submitted_on = ${day}`);
  const mine = todays.filter((r) => isAuthorOf(p.tenantId, p.userId, { id: r.id, authorRef: r.author_ref })).length;
  if (mine >= EXPERIENCES_PER_DAY) {
    throw new AppError(429, 'EXPERIENCE_QUOTA_EXCEEDED', `Hai già inviato ${EXPERIENCES_PER_DAY} esperienze oggi: riprova domani.`, { limit: EXPERIENCES_PER_DAY });
  }
  const id = crypto.randomUUID();
  await db.execute(sql`insert into experiences (id, tenant_id, title, activity, what_was_done, outcome, advice, system_id, tool_name, author_ref, author_visible, author_name, written_on_behalf, no_confidential_declared, status, submitted_on)
    values (${id}, ${p.tenantId}, ${b.title}, ${b.activity}, ${b.whatWasDone}, ${b.outcome}, ${b.advice}, ${b.systemId ?? null}, ${b.toolName ?? null}, ${authorRefOf(p.tenantId, p.userId, id)},
            ${b.authorVisible}, ${b.authorVisible ? p.name : null}, ${b.writtenOnBehalf}, true, 'submitted', ${day})`);
  return {
    id,
    code: null,
    status: 'submitted' as const,
    submittedOn: day,
    whatHappensNext: experienceNext('submitted', { authorVisible: b.authorVisible }),
    message: 'Grazie. Chi controlla la vedrà da domani, in ordine casuale con le altre, così l’ora dell’invio non porta a te.',
  };
}

/** Un'esperienza dell'autore che chiede; per chiunque altro 404 (anche se esiste). */
async function ownExperience(db: Executor, p: Principal, id: string): Promise<ExperienceRec> {
  const e = await loadExperience(db, p.tenantId, id);
  if (!e || !isAuthorOf(p.tenantId, p.userId, e)) throw notFound('Esperienza');
  return e;
}

const STATUS_LABEL: Record<string, string> = { submitted: 'Inviata', in_check: 'In controllo', returned: 'Da correggere', published: 'Pubblicata', withdrawn: 'Ritirata' };
function myView(e: ExperienceRec, systemName: string | null) {
  return {
    id: e.id,
    code: e.code,
    title: e.title,
    activity: e.activity,
    whatWasDone: e.whatWasDone,
    outcome: e.outcome,
    outcomeLabel: OUTCOME_LABEL[e.outcome],
    advice: e.advice,
    systemId: e.systemId,
    systemName,
    toolName: e.toolName,
    authorVisible: e.authorVisible,
    writtenOnBehalf: e.writtenOnBehalf,
    // «in controllo» anche prima del rilascio: l'autore non vede quando chi controlla la riceve
    status: e.status === 'submitted' ? 'in_check' : e.status,
    statusLabel: STATUS_LABEL[e.status === 'submitted' ? 'in_check' : e.status],
    returnNote: e.status === 'returned' ? e.returnNote : null,
    submittedOn: e.submittedOn,
    publishedOn: e.publishedOn,
    canEdit: e.status === 'returned',
    canWithdraw: e.status !== 'withdrawn',
    version: e.version,
    whatHappensNext: experienceNext(e.status, { authorVisible: e.authorVisible, returnNote: e.returnNote }),
  };
}

/** «Le mie esperienze»: si riconoscono ricalcolando l'impronta (nessun indice per autore nel database). */
export async function myExperiences(db: Executor, p: Principal) {
  const all = (await rows(db, sql`select * from experiences where tenant_id = ${p.tenantId} and author_ref is not null`)).map(mapExp);
  const mine = all.filter((e) => isAuthorOf(p.tenantId, p.userId, e)).sort((a, b) => b.submittedOn.localeCompare(a.submittedOn) || a.title.localeCompare(b.title, 'it'));
  const out = [];
  for (const e of mine) out.push(myView(e, await systemNameOf(db, p.tenantId, e.systemId)));
  return { items: out, retentionNote: TEXT.retention };
}

/** Rinvio di un racconto restituito (solo l'autore, solo `returned`): torna «inviata» e si rilascia il giorno dopo. */
export async function resubmitExperience(db: Executor, p: Principal, id: string, b: ExperienceBody & { version: number }) {
  const e = await ownExperience(db, p, id);
  if (e.status !== 'returned' || e.version !== b.version) throw stateChanged();
  await checkBody(db, p, b);
  const next = await bumpExp(db, e, {
    title: b.title,
    activity: b.activity,
    what_was_done: b.whatWasDone,
    outcome: b.outcome,
    advice: b.advice,
    system_id: b.systemId ?? null,
    tool_name: b.toolName ?? null,
    author_visible: b.authorVisible,
    author_name: b.authorVisible ? p.name : null,
    written_on_behalf: b.writtenOnBehalf,
    status: 'submitted',
    submitted_on: today(),
    return_note: null,
  });
  return myView(next, await systemNameOf(db, p.tenantId, next.systemId));
}

/** Ritiro (solo l'autore): sparisce subito dall'elenco; il registro lo scrive il rilascio del giorno dopo. */
export async function withdrawExperience(db: Executor, p: Principal, id: string) {
  const e = await ownExperience(db, p, id);
  if (e.status === 'withdrawn') throw stateChanged();
  // mai rilasciata (nessun codice): nessuno l'ha vista, non c'è nulla da scrivere nel registro
  const next = await bumpExp(db, e, { status: 'withdrawn', withdrawn_on: today(), withdrawal_logged: e.code === null });
  return { id: next.id, status: next.status, whatHappensNext: experienceNext('withdrawn') };
}

/* -------------------------------------------------------------------------------------------------- rilascio */

const CHECK_CATEGORY = 'experience_check';
export const CULTURE_TASK_CATEGORIES = [CHECK_CATEGORY, 'culture_survey_publish', 'culture_survey_import_confirm'] as const;

async function nextExperienceCode(db: Executor, tenantId: string): Promise<string> {
  const r = (await rows<{ n: number | null }>(db, sql`select max(substring(code from 5)::int) as n from experiences where tenant_id = ${tenantId} and code is not null`))[0];
  return `ESP-${String((r?.n ?? 0) + 1).padStart(3, '0')}`;
}
function shuffled<T>(list: T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Attività di controllo di un'esperienza, a chi sceglie il punto unico (mai l'autore né chi deriva da lui). */
async function openCheckTask(db: Executor, tenantId: string, e: ExperienceRec, extraExcluded: string[] = []): Promise<{ taskId: string; assigneeId: string | null }> {
  const author = await authorIdOf(db, tenantId, e);
  const base = new Map<string, string>();
  if (author) base.set(author, 'ha scritto l’esperienza');
  for (const x of extraExcluded) if (!base.has(x)) base.set(x, 'è esclusa da questo controllo');
  const pick = await pickCultureChecker(db, tenantId, await withOrigins(db, tenantId, base));
  const day = today();
  const facts: { label: string; value: string; raw?: string }[] = [
    { label: 'Esperienza', value: `${e.code} · ${e.title}` },
    { label: 'Perché tocca a te', value: 'Una persona di HR, Compliance o un CAIO, scelta a caso tra chi non l’ha scritta, controlla che non ci siano dati personali o riservati.' },
  ];
  // mai il motivo dettagliato di chi è escluso: rivelerebbe l'autore
  if (!pick.userId) facts.push({ label: 'Manca chi può farlo', value: 'Serve una persona di HR, Compliance o un CAIO che non abbia scritto l’esperienza.', raw: 'culture_missing' });
  const [t] = await db
    .insert(tasks)
    .values({
      tenantId,
      kind: 'action',
      category: CHECK_CATEGORY,
      module: MODULE,
      title: 'Controlla un’esperienza',
      summaryTitle: `Controlla l’esperienza ${e.code}`,
      contextLabel: 'Esperienze d’uso',
      note: 'Verifica solo che non ci siano dati personali o riservati (nomi di clienti o colleghi, segreti aziendali). Non si respinge per merito e il testo non si modifica: pubblicala com’è o restituiscila all’autore con una nota.',
      facts,
      dueDate: addBusinessDays(midnight(day), CHECK_DAYS).toISOString().slice(0, 10),
      // integrazione: la scadenza del controllo entra nel giro delle scadenze (promemoria, ritardo, poi il CAIO)
      escalation: 'default',
      subjectType: 'experience',
      subjectId: e.id,
      assigneeId: pick.userId,
      requestedBy: null,
      allowedActions: [],
      // solo il giorno del rilascio: mai l'istante
      createdAt: midnight(day),
    })
    .returning({ id: tasks.id });
  return { taskId: t.id, assigneeId: pick.userId };
}
async function notifyCheckers(db: Executor, tenantId: string, byAssignee: Map<string, string[]>) {
  for (const [userId, ids] of byAssignee) {
    const n = ids.length;
    await enqueueNotification(db, tenantId, {
      userIds: [userId],
      event: 'experience.check_needed',
      title: n === 1 ? 'C’è 1 esperienza da controllare: verifica solo che non ci siano dati personali o riservati.' : `Ci sono ${n} esperienze da controllare: verifica solo che non ci siano dati personali o riservati.`,
      link: { kind: 'task', id: ids[0] },
    });
  }
}

/**
 * Lavoro in sospeso dell'organizzazione (sotto un lucchetto): rilascio delle esperienze inviate nei giorni precedenti
 * (in ordine casuale: codice, attività di controllo, voce di registro con la data a mezzanotte, un avviso riassuntivo
 * per controllore), registro dei ritiri dei giorni precedenti, pulizia (ritirate dopo 30 giorni, impronta dopo 24 mesi).
 * Lo fanno partire solo le letture e gli atti di chi gestisce (mai l'invio, il rinvio o il ritiro).
 */
export async function refreshCulture(db: Executor, tenantId: string): Promise<void> {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`culture:${tenantId}`}))`);
  const day = today();
  const pending = shuffled((await rows(db, sql`select * from experiences where tenant_id = ${tenantId} and status = 'submitted' and submitted_on < ${day}`)).map(mapExp));
  const byAssignee = new Map<string, string[]>();
  for (const e of pending) {
    const resubmitted = e.code !== null;
    const released = await bumpExp(db, e, { status: 'in_check', code: e.code ?? (await nextExperienceCode(db, tenantId)) });
    const { taskId, assigneeId } = await openCheckTask(db, tenantId, released);
    if (assigneeId) byAssignee.set(assigneeId, [...(byAssignee.get(assigneeId) ?? []), taskId]);
    await recordEvent(db, HIDDEN_AUTHOR, tenantId, {
      action: 'experience.submitted',
      entityType: 'experience',
      entityId: released.id,
      systemId: null,
      summary: resubmitted ? `Esperienza ${released.code} rinviata dopo la correzione` : `Esperienza ${released.code} inviata`,
      // giro 21 (§0.7): nessun riferimento all'autore nel registro (sola aggiunta, per sempre): l'impronta vive solo nella
      // riga dell'esperienza e si cancella dopo 24 mesi
      after: { resubmitted },
      occurredAt: midnight(e.submittedOn),
    });
  }
  await notifyCheckers(db, tenantId, byAssignee);
  // ritiri dei giorni precedenti: voce di registro (data a mezzanotte) e attività di controllo annullata
  const withdrawn = shuffled((await rows(db, sql`select * from experiences where tenant_id = ${tenantId} and status = 'withdrawn' and not withdrawal_logged and withdrawn_on < ${day}`)).map(mapExp));
  for (const e of withdrawn) {
    await db
      .update(tasks)
      .set({ status: 'cancelled', outcome: 'withdrawn', completedAt: midnight(day) })
      .where(and(eq(tasks.tenantId, tenantId), eq(tasks.subjectType, 'experience'), eq(tasks.subjectId, e.id), eq(tasks.status, 'open')));
    await bumpExp(db, e, { withdrawal_logged: true });
    await recordEvent(db, HIDDEN_AUTHOR, tenantId, {
      action: 'experience.withdrawn',
      entityType: 'experience',
      entityId: e.id,
      systemId: null,
      summary: `Esperienza ${e.code} ritirata da chi l’ha scritta`,
      occurredAt: midnight(e.withdrawnOn ?? day),
    });
  }
  // conservazione
  await db.execute(sql`delete from experiences where tenant_id = ${tenantId} and status = 'withdrawn' and withdrawal_logged and withdrawn_on < ${addDays(day, -WITHDRAWN_KEEP_DAYS)}`);
  await db.execute(sql`update experiences set author_ref = null, version = version + 1 where tenant_id = ${tenantId} and status = 'published' and author_ref is not null and published_on < ${addDays(day, -AUTHOR_REF_KEEP_DAYS)}`);
}

/* --------------------------------------------------------------------------------------------------- controllo */

const CHECKER_ROLES = new Set(['hr', 'compliance', 'caio']);
async function openCheckTaskOf(db: Executor, tenantId: string, experienceId: string) {
  const [t] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.tenantId, tenantId), eq(tasks.category, CHECK_CATEGORY), eq(tasks.subjectId, experienceId), eq(tasks.status, 'open')))
    .limit(1);
  return t ?? null;
}

/** Coda dei controlli di chi guarda (solo le esperienze assegnate a lui), in ordine di codice (assegnato a caso). */
export async function experienceChecks(db: Executor, p: Principal) {
  if (!CHECKER_ROLES.has(p.role)) throw new AppError(403, 'FORBIDDEN', 'Le esperienze le controllano HR, Compliance e il CAIO');
  const list = await rows(
    db,
    sql`select e.*, t.id as task_id, t.due_date as task_due, s.name as system_name from experiences e
        join tasks t on t.tenant_id = e.tenant_id and t.subject_id = e.id and t.category = ${CHECK_CATEGORY} and t.status = 'open' and t.assignee_id = ${p.userId}
        left join ai_systems s on s.tenant_id = e.tenant_id and s.id = e.system_id
        where e.tenant_id = ${p.tenantId} and e.status = 'in_check' order by e.code`,
  );
  return {
    items: list.map((r) => {
      const e = mapExp(r);
      return {
        id: e.id,
        code: e.code,
        title: e.title,
        activity: e.activity,
        whatWasDone: e.whatWasDone,
        outcome: e.outcome,
        outcomeLabel: OUTCOME_LABEL[e.outcome],
        advice: e.advice,
        systemId: e.systemId,
        systemName: str(r.system_name),
        toolName: e.toolName,
        submittedOn: e.submittedOn,
        writtenOnBehalf: e.writtenOnBehalf,
        authorShown: false,
        taskId: String(r.task_id),
        dueOn: str(r.task_due),
      };
    }),
    guidance: 'Verifica solo che non ci siano dati personali o riservati. Non si respinge per merito e il testo non si modifica.',
  };
}

/** Controllo: pubblica com'è o restituisce con una nota (SoD-CUL-1 e SoD-CUL-3). */
export async function checkExperience(db: Executor, p: Principal, id: string, b: { decision: 'publish' | 'return'; note?: string | null }) {
  const e = await loadExperience(db, p.tenantId, id);
  if (!e) throw notFound('Esperienza');
  const task = await openCheckTaskOf(db, p.tenantId, e.id);
  const act: CultureAct = { act: 'experience.check', task: task ? { id: task.id, assigneeId: task.assigneeId } : null, isAuthor: isAuthorOf(p.tenantId, p.userId, e), authorId: null };
  // l'autore si cerca in memoria solo per l'assegnatario (origini); non esce mai da qui
  if (task && task.assigneeId === p.userId && !act.isAuthor) act.authorId = await authorIdOf(db, p.tenantId, e);
  const d = await decideCultureAct(db, p.tenantId, p, act);
  if (!d.allowed) {
    const err = new AppError(d.status ?? 403, d.code ?? 'FORBIDDEN', d.reason, d.details);
    // assegnatario legato all'autore per origine: registro senza attore né oggetto, e l'attività passa a un'altra persona
    if (d.rule === 'SoD-CUL-1' && !act.isAuthor && task) {
      const taskId = task.id;
      const actorId = p.userId;
      err.afterRollback = async (tx: Executor) => {
        await recordEvent(tx, null, p.tenantId, { action: 'culture.segregation_refused', entityType: 'experience', entityId: null, systemId: null, summary: 'Un controllo di un’esperienza è stato rifiutato per separazione dei compiti (SoD-CUL-1): l’attività passa a un’altra persona', occurredAt: midnight(today()) });
        const fresh = await loadExperience(tx, p.tenantId, id);
        if (!fresh || fresh.status !== 'in_check') return;
        await tx.update(tasks).set({ status: 'cancelled', outcome: 'reassigned', completedAt: midnight(today()) }).where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.id, taskId), eq(tasks.status, 'open')));
        const r = await openCheckTask(tx, p.tenantId, fresh, [actorId]);
        if (r.assigneeId) await notifyCheckers(tx, p.tenantId, new Map([[r.assigneeId, [r.taskId]]]));
      };
    }
    throw err;
  }
  if (e.status !== 'in_check') throw stateChanged();
  const publish = b.decision === 'publish';
  const next = await bumpExp(db, e, publish ? { status: 'published', published_on: today(), checked_by: p.userId, return_note: null } : { status: 'returned', return_note: b.note, checked_by: p.userId });
  await db
    .update(tasks)
    .set({ status: 'done', outcome: publish ? 'published' : 'returned', completedBy: p.userId, completedAt: now() })
    .where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.id, task!.id), eq(tasks.status, 'open')));
  await recordEvent(db, p, p.tenantId, {
    action: publish ? 'experience.published' : 'experience.returned',
    entityType: 'experience',
    entityId: e.id,
    systemId: null,
    summary: publish ? `Esperienza ${e.code} pubblicata dopo il controllo` : `Esperienza ${e.code} restituita all’autore per una correzione`,
    rationale: publish ? null : (b.note ?? null),
    before: { status: e.status },
    after: { status: next.status },
  });
  return {
    id: next.id,
    code: next.code,
    status: next.status,
    whatHappensNext: publish
      ? 'È pubblicata: la vedono tutti nella pagina «Esperienze d’uso».'
      : 'È tornata all’autore con la tua nota. Se la corregge e la rinvia, la ricontrolla una persona scelta a caso.',
  };
}

/* ---------------------------------------------------------------------------------------- elenco pubblicato */

const PAGE = 20;
export type ListQuery = { systemId?: string; outcome?: Outcome; cursor?: string };
function experienceView(r: Row) {
  const e = mapExp(r);
  return {
    id: e.id,
    code: e.code,
    title: e.title,
    activity: e.activity,
    whatWasDone: e.whatWasDone,
    outcome: e.outcome,
    outcomeLabel: OUTCOME_LABEL[e.outcome],
    advice: e.advice,
    systemId: e.systemId,
    systemName: str(r.system_name),
    toolName: e.toolName,
    publishedOn: e.publishedOn,
    authorName: e.authorVisible ? e.authorName : null,
    countsInIndicator: !e.writtenOnBehalf,
  };
}

async function periodCounts(db: Executor, tenantId: string, period: string) {
  const { from, to } = periodRange(period);
  const r = (
    await rows<{ published: number; failures: number; counting: number }>(
      db,
      sql`select count(*)::int as published, count(*) filter (where outcome = 'failure')::int as failures, count(*) filter (where not written_on_behalf)::int as counting
          from experiences where tenant_id = ${tenantId} and status = 'published' and published_on between ${from} and ${to}`,
    )
  )[0];
  // solo quelle già rilasciate: un conteggio che cresce all'invio direbbe quando qualcuno ha scritto
  const awaiting = (await rows<{ n: number }>(db, sql`select count(*)::int as n from experiences where tenant_id = ${tenantId} and status = 'in_check'`))[0].n;
  return { publishedInPeriod: r.published, failures: r.failures, countingInPeriod: r.counting, awaitingCheck: awaiting };
}

/** Elenco delle esperienze pubblicate (per tutti), con la sintesi dei risultati pubblicati del questionario. */
export async function listExperiences(db: Executor, p: Principal, q: ListQuery) {
  const offset = q.cursor ? Number.parseInt(q.cursor, 10) : 0;
  if (!Number.isInteger(offset) || offset < 0 || offset > 100_000 || (q.cursor && String(offset) !== q.cursor)) throw validationError('Cursore non valido', { field: 'cursor' });
  const list = await rows(
    db,
    sql`select e.*, s.name as system_name from experiences e left join ai_systems s on s.tenant_id = e.tenant_id and s.id = e.system_id
        where e.tenant_id = ${p.tenantId} and e.status = 'published'
        ${q.systemId ? sql`and e.system_id = ${q.systemId}` : sql``} ${q.outcome ? sql`and e.outcome = ${q.outcome}` : sql``}
        order by e.published_on desc, e.code desc limit ${PAGE + 1} offset ${offset}`,
  );
  const period = periodOf(today());
  const counts = await periodCounts(db, p.tenantId, period);
  const checksForMe = CHECKER_ROLES.has(p.role)
    ? (await rows<{ n: number }>(db, sql`select count(*)::int as n from tasks t join experiences e on e.id = t.subject_id and e.tenant_id = t.tenant_id where t.tenant_id = ${p.tenantId} and t.category = ${CHECK_CATEGORY} and t.status = 'open' and t.assignee_id = ${p.userId} and e.status = 'in_check'`))[0].n
    : 0;
  return {
    items: list.slice(0, PAGE).map(experienceView),
    nextCursor: list.length > PAGE ? String(offset + PAGE) : null,
    resultsSummary: await resultsSummary(db, p.tenantId),
    summary: {
      headline:
        counts.publishedInPeriod === 0
          ? 'Nessuna esperienza pubblicata in questo semestre: racconta tu la prima.'
          : `${counts.publishedInPeriod} ${counts.publishedInPeriod === 1 ? 'esperienza pubblicata' : 'esperienze pubblicate'} in questo semestre, ${counts.failures} ${counts.failures === 1 ? 'andata male' : 'andate male'}: servono anche quelle.`,
      publishedInPeriod: counts.publishedInPeriod,
      failuresInPeriod: counts.failures,
      checksForMe,
      nextAction: checksForMe > 0 ? { label: `Controlla le esperienze (${checksForMe})`, href: '/esperienze#controlli' } : { label: 'Racconta un’esperienza', href: '/esperienze#racconta' },
    },
    texts: { formWarning: TEXT.formWarning, showNameNote: TEXT.showNameNote, why: TEXT.whyExperiences, resultsNote: TEXT.resultsNote },
  };
}

/* ----------------------------------------------------------------------------------------------- questionario */

export type SurveyRec = {
  id: string;
  tenantId: string;
  period: string;
  questionSetVersion: string;
  status: 'imported' | 'published' | 'discarded' | 'replaced';
  replacesId: string | null;
  uploadedBy: string;
  publishedBy: string | null;
  kAtImport: number;
  invitedTotal: number;
  respondentsTotal: number;
  publishTaskId: string | null;
  version: number;
};
function mapSurvey(r: Row): SurveyRec {
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    period: String(r.period),
    questionSetVersion: String(r.question_set_version),
    status: String(r.status) as SurveyRec['status'],
    replacesId: str(r.replaces_id),
    uploadedBy: String(r.uploaded_by),
    publishedBy: str(r.published_by),
    kAtImport: Number(r.k_at_import),
    invitedTotal: Number(r.invited_total),
    respondentsTotal: Number(r.respondents_total),
    publishTaskId: str(r.publish_task_id),
    version: Number(r.version),
  };
}
async function loadSurvey(db: Executor, tenantId: string, id: string): Promise<SurveyRec | null> {
  const r = (await rows(db, sql`select * from culture_surveys where tenant_id = ${tenantId} and id = ${id}`))[0];
  return r ? mapSurvey(r) : null;
}
const surveyChanged = () => conflict('SURVEY_STATE_CHANGED', 'I risultati sono cambiati mentre li guardavi: ricarica la pagina');
async function bumpSurvey(db: Executor, s: SurveyRec, fields: Record<string, unknown>): Promise<SurveyRec> {
  const sets = Object.entries(fields).map(([k, v]) => (v === null || v === undefined ? sql`${sql.identifier(k)} = null` : v instanceof Date ? sql`${sql.identifier(k)} = ${v.toISOString()}::timestamptz` : sql`${sql.identifier(k)} = ${v}`));
  const r = await rows(db, sql`update culture_surveys set ${sql.join([...sets, sql`version = version + 1`], sql`, `)} where tenant_id = ${s.tenantId} and id = ${s.id} and version = ${s.version} returning *`);
  if (!r.length) throw surveyChanged();
  return mapSurvey(r[0]);
}
type ResultRow = { org_unit_id: string; area: string; invited: number; respondents: number; by_question: Counts };
async function surveyResults(db: Executor, tenantId: string, surveyId: string): Promise<ResultRow[]> {
  return rows<ResultRow>(
    db,
    sql`select r.org_unit_id, u.name as area, r.invited, r.respondents, r.by_question from culture_survey_results r join shadow_org_units u on u.id = r.org_unit_id and u.tenant_id = r.tenant_id
        where r.tenant_id = ${tenantId} and r.survey_id = ${surveyId} order by u.name`,
  );
}

/** Sintesi pubblica (pagina «Esperienze d'uso»): solo l'ultimo questionario PUBBLICATO, solo totali. */
async function resultsSummary(db: Executor, tenantId: string) {
  const s = (await rows(db, sql`select * from culture_surveys where tenant_id = ${tenantId} and status = 'published' order by period desc limit 1`)).map(mapSurvey)[0];
  if (!s) return null;
  const res = await surveyResults(db, tenantId, s.id);
  return {
    period: s.period,
    periodLabel: periodLabel(s.period),
    perceptions: perceptionOf(sumCounts(res.map((r) => r.by_question))),
    responseRate: { respondents: s.respondentsTotal, invited: s.invitedTotal, pct: pct(s.respondentsTotal, s.invitedTotal) },
    scaleNote: '0 = per nulla, 100 = del tutto',
    note: TEXT.resultsNote,
  };
}

/* ---- interruttore dell'importazione (spento per impostazione predefinita) */

export type SettingsRec = {
  enabled: boolean;
  pending: boolean;
  requestedBy: string | null;
  requestedOn: string | null;
  requestRationale: string | null;
  requestTaskId: string | null;
  decidedBy: string | null;
  decidedOn: string | null;
  decision: string | null;
  disabledOn: string | null;
  version: number;
};
async function settingsOf(db: Executor, tenantId: string): Promise<SettingsRec> {
  let r = (await rows(db, sql`select * from culture_settings where tenant_id = ${tenantId}`))[0];
  if (!r) {
    await db.execute(sql`insert into culture_settings (tenant_id) values (${tenantId}) on conflict do nothing`);
    r = (await rows(db, sql`select * from culture_settings where tenant_id = ${tenantId}`))[0];
  }
  return {
    enabled: !!r.survey_import_enabled,
    pending: !!r.pending,
    requestedBy: str(r.requested_by),
    requestedOn: str(r.requested_on),
    requestRationale: str(r.request_rationale),
    requestTaskId: str(r.request_task_id),
    decidedBy: str(r.decided_by),
    decidedOn: str(r.decided_on),
    decision: str(r.decision),
    disabledOn: str(r.disabled_on),
    version: Number(r.version),
  };
}
async function bumpSettings(db: Executor, tenantId: string, s: SettingsRec, fields: Record<string, unknown>) {
  const sets = Object.entries(fields).map(([k, v]) => (v === null || v === undefined ? sql`${sql.identifier(k)} = null` : sql`${sql.identifier(k)} = ${v}`));
  const r = await rows(db, sql`update culture_settings set ${sql.join([...sets, sql`version = version + 1`], sql`, `)} where tenant_id = ${tenantId} and version = ${s.version} returning tenant_id`);
  if (!r.length) throw conflict('SETTINGS_CHANGED', 'Le impostazioni sono cambiate mentre le guardavi: ricarica la pagina');
}
/** Funzione «risultati del questionario» accesa? Presidio attivo e interruttore acceso, altrimenti 409 MODULE_INACTIVE. */
export async function surveyImportEnabled(db: Executor, tenantId: string): Promise<boolean> {
  return (await settingsOf(db, tenantId)).enabled;
}
export async function requireSurveyFeature(db: Executor, tenantId: string): Promise<void> {
  await requireModule(db, tenantId, MODULE);
  if (!(await surveyImportEnabled(db, tenantId))) {
    throw conflict('MODULE_INACTIVE', 'Il caricamento dei risultati del questionario non è acceso: si accende dopo la validazione del DPO.', { module: MODULE, feature: 'survey_import' });
  }
}

const userName = async (db: Executor, tenantId: string, id: string | null) =>
  id ? ((await rows<{ name: string }>(db, sql`select name from users where tenant_id = ${tenantId} and id = ${id}`))[0]?.name ?? null) : null;

export async function cultureSettingsView(db: Executor, p: Principal) {
  const isDpo = await hasQualifier(db, p.tenantId, p.userId, 'is_dpo');
  assertAllowed(await decideCultureAct(db, p.tenantId, p, { act: 'settings.read', isDpo }));
  const s = await settingsOf(db, p.tenantId);
  const mode = (await tenantMode(db, p.tenantId)).governanceMode;
  return {
    features: { experiences: true, surveyImport: s.enabled },
    mode,
    surveyImport: {
      enabled: s.enabled,
      pending: s.pending ? { requestedByName: await userName(db, p.tenantId, s.requestedBy), requestedOn: s.requestedOn, rationale: s.requestRationale, taskId: s.requestTaskId } : null,
      lastDecision: s.decision ? { decision: s.decision, decidedOn: s.decidedOn, decidedByName: await userName(db, p.tenantId, s.decidedBy) } : null,
      disabledOn: s.disabledOn,
      canRequest: !s.enabled && !s.pending && mode !== 'light' && (p.role === 'caio' || p.role === 'hr'),
      canConfirm: s.pending && isDpo && s.requestedBy !== p.userId,
      canDisable: s.enabled && (['caio', 'hr', 'compliance'].includes(p.role) || isDpo),
      statusText: s.enabled
        ? 'Il caricamento dei risultati aggregati del questionario è acceso.'
        : s.pending
          ? 'La richiesta di accendere il caricamento dei risultati aspetta la conferma del DPO.'
          : mode === 'light'
            ? 'In modalità semplificata le aree sono troppo piccole per restare anonime: il caricamento dei risultati non si può accendere.'
            : 'Il caricamento dei risultati del questionario è spento: si accende dopo la validazione del DPO.',
    },
  };
}

export async function requestSurveyImport(db: Executor, p: Principal, b: { rationale: string }) {
  await requireModule(db, p.tenantId, MODULE);
  assertAllowed(await decideCultureAct(db, p.tenantId, p, { act: 'survey_import.request' }));
  if ((await tenantMode(db, p.tenantId)).governanceMode === 'light') {
    throw conflict('FEATURE_NOT_AVAILABLE', 'In modalità semplificata le aree sono troppo piccole per restare anonime: il caricamento dei risultati non si può accendere.', { module: MODULE, feature: 'survey_import', mode: 'light' });
  }
  const s = await settingsOf(db, p.tenantId);
  if (s.enabled) throw conflict('ALREADY_ENABLED', 'Il caricamento dei risultati è già acceso');
  if (s.pending) throw conflict('REQUEST_PENDING', 'C’è già una richiesta in attesa della conferma del DPO');
  const pick = await pickShadowAssignee(db, p.tenantId, { qualifier: 'is_dpo', parties: new Map([[p.userId, 'ha chiesto di accendere il caricamento']]), reserve: [], verb: 'Conferma', custodian: false });
  const facts: { label: string; value: string; raw?: string }[] = [
    { label: 'Che cosa', value: 'Accendere il caricamento dei risultati aggregati del questionario su cultura e adesione' },
    { label: 'Perché tocca a te', value: 'Sei il DPO designato: il caricamento si accende solo dopo la tua validazione.' },
  ];
  if (!pick.userId) facts.push({ label: 'Manca chi può farlo', value: 'Serve un DPO designato diverso da chi ha chiesto.', raw: 'culture_missing' });
  const [t] = await db
    .insert(tasks)
    .values({
      tenantId: p.tenantId,
      kind: 'action',
      category: 'culture_survey_import_confirm',
      module: MODULE,
      title: 'Valida il caricamento dei risultati del questionario',
      summaryTitle: 'Valida il caricamento dei risultati del questionario',
      contextLabel: 'Cultura e adesione',
      note: `Motivo della richiesta: ${b.rationale}. Verifica che la scheda di rilevazione sia adeguata e che si carichino solo risultati sommati per area. Conferma o rifiuta dalla pagina «Cultura e adesione».`.slice(0, 2000),
      facts,
      dueDate: addDays(today(), 10),
      subjectType: 'culture_settings',
      subjectId: null,
      assigneeId: pick.userId,
      requestedBy: p.userId,
      allowedActions: [],
    })
    .returning({ id: tasks.id });
  await bumpSettings(db, p.tenantId, s, { pending: true, requested_by: p.userId, requested_on: today(), request_rationale: b.rationale, request_task_id: t.id, decided_by: null, decided_on: null, decision: null, decision_rationale: null });
  if (pick.userId) await enqueueNotification(db, p.tenantId, { userIds: [pick.userId], event: 'culture.survey_import_requested', title: 'Ti chiedono di validare il caricamento dei risultati del questionario', link: { kind: 'task', id: t.id } });
  await recordEvent(db, p, p.tenantId, { action: 'culture.survey_import_requested', entityType: 'culture_settings', entityId: null, systemId: null, summary: 'Chiesto di accendere il caricamento dei risultati del questionario (serve la validazione del DPO)', rationale: b.rationale });
  return cultureSettingsView(db, p);
}

export async function confirmSurveyImport(db: Executor, p: Principal, b: { decision: 'approve' | 'reject'; rationale: string }) {
  await requireModule(db, p.tenantId, MODULE);
  const s = await settingsOf(db, p.tenantId);
  const isDpo = await hasQualifier(db, p.tenantId, p.userId, 'is_dpo');
  if (!s.pending || !s.requestedBy) {
    assertAllowed(await decideCultureAct(db, p.tenantId, p, { act: 'settings.read', isDpo }));
    throw conflict('NO_PENDING_REQUEST', 'Non c’è una richiesta da validare');
  }
  assertAllowed(await decideCultureAct(db, p.tenantId, p, { act: 'survey_import.confirm', requestedBy: s.requestedBy, isDpo }));
  const approve = b.decision === 'approve';
  await bumpSettings(db, p.tenantId, s, { pending: false, decided_by: p.userId, decided_on: today(), decision: approve ? 'approved' : 'rejected', decision_rationale: b.rationale, survey_import_enabled: approve, disabled_by: null, disabled_on: null });
  if (s.requestTaskId) {
    await db.update(tasks).set({ status: 'done', outcome: approve ? 'approved' : 'rejected', completedBy: p.userId, completedAt: now() }).where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.id, s.requestTaskId), eq(tasks.status, 'open')));
  }
  await recordEvent(db, p, p.tenantId, {
    action: approve ? 'culture.survey_import_enabled' : 'culture.survey_import_request_rejected',
    entityType: 'culture_settings',
    entityId: null,
    systemId: null,
    summary: approve ? 'Il DPO ha validato: il caricamento dei risultati aggregati del questionario è acceso' : 'Il DPO non ha validato: il caricamento dei risultati resta spento',
    rationale: b.rationale,
    before: { surveyImportEnabled: false },
    after: { surveyImportEnabled: approve },
  });
  return cultureSettingsView(db, p);
}

export async function disableSurveyImport(db: Executor, p: Principal, b: { rationale: string }) {
  await requireModule(db, p.tenantId, MODULE);
  const isDpo = await hasQualifier(db, p.tenantId, p.userId, 'is_dpo');
  assertAllowed(await decideCultureAct(db, p.tenantId, p, { act: 'survey_import.disable', isDpo }));
  const s = await settingsOf(db, p.tenantId);
  if (!s.enabled) throw conflict('ALREADY_DISABLED', 'Il caricamento dei risultati è già spento');
  await bumpSettings(db, p.tenantId, s, { survey_import_enabled: false, disabled_by: p.userId, disabled_on: today() });
  await recordEvent(db, p, p.tenantId, { action: 'culture.survey_import_disabled', entityType: 'culture_settings', entityId: null, systemId: null, summary: 'Spento il caricamento dei risultati del questionario (vale subito)', rationale: b.rationale, before: { surveyImportEnabled: true }, after: { surveyImportEnabled: false } });
  return cultureSettingsView(db, p);
}

/* ---- importazione e sostituzione */

export type ImportInput = { period: string; questionSetVersion: string; file: { buffer: Buffer; filename: string }; replace?: { id: string; rationale: string } };

/**
 * Importa (o sostituisce) i risultati AGGREGATI di un semestre. Ogni controllo avviene prima di qualunque scrittura; con
 * un'area sotto soglia il file è rifiutato per intero e resta solo la voce di registro con i nomi delle aree (scritta
 * dopo l'annullamento della transazione).
 */
export async function importSurvey(db: Executor, p: Principal, input: ImportInput) {
  await requireSurveyFeature(db, p.tenantId);
  assertAllowed(await decideCultureAct(db, p.tenantId, p, { act: input.replace ? 'survey.replace' : 'survey.import' }));
  const collection = await assertCollectionCleared(db, p.tenantId, 'culture_survey', ['org_unit', 'survey_answers_aggregated']);
  if (!/^\d{4}-S[12]$/.test(input.period)) throw validationError('Scegli il semestre (es. 2026-S2)', { field: 'period' });
  if (input.questionSetVersion !== QUESTION_SET_VERSION) {
    throw new AppError(422, 'UNKNOWN_QUESTION_SET', `Le domande del file devono essere quelle della versione ${QUESTION_SET_VERSION}`, { field: 'questionSetVersion', expected: QUESTION_SET_VERSION });
  }
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`culture-survey:${p.tenantId}:${input.period}`}))`);
  const existing = (await rows(db, sql`select * from culture_surveys where tenant_id = ${p.tenantId} and period = ${input.period} and status in ('imported', 'published')`)).map(mapSurvey);
  let old: SurveyRec | null = null;
  if (input.replace) {
    old = await loadSurvey(db, p.tenantId, input.replace.id);
    if (!old) throw notFound('Risultati');
    if (old.status !== 'published' || old.period !== input.period) throw conflict('SURVEY_STATE_CHANGED', 'Si sostituiscono solo risultati già pubblicati, dello stesso semestre', { status: old.status });
    if (existing.some((s) => s.status === 'imported')) throw conflict('SURVEY_EXISTS', 'C’è già una versione caricata da pubblicare per questo semestre: pubblicala o scartala prima', { period: input.period });
  } else if (existing.length) {
    throw conflict('SURVEY_EXISTS', `I risultati del ${periodLabel(input.period)} sono già caricati: per correggerli usa «Sostituisci» dopo la pubblicazione, o scarta il caricamento`, { period: input.period });
  }
  // file: dimensione, tipo (testo UTF-8, nessun markup), contenuto
  const buf = input.file.buffer;
  if (buf.length > SURVEY_MAX_BYTES) throw new AppError(413, 'FILE_TOO_LARGE', `Il file è troppo grande: al massimo ${SURVEY_MAX_BYTES / 1024} KB. Non è stato salvato nulla.`, { maxBytes: SURVEY_MAX_BYTES });
  const type = detectAllowedType(buf, input.file.filename || 'risultati.csv');
  if (!type || (type.label !== 'CSV' && type.label !== 'TXT')) throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'Il file deve essere un CSV in UTF-8 (usa il modello). Non è stato salvato nulla.');
  const parsed = parseSurveyFile(buf);
  const units = (await orgUnits(db, p.tenantId)).filter((u) => u.active);
  const unitOf = new Map(units.map((u) => [u.name.toLocaleLowerCase('it'), u]));
  const unknown = parsed.areas.filter((a) => !unitOf.has(a.area.toLocaleLowerCase('it'))).map((a) => a.area);
  if (unknown.length) {
    throw new AppError(422, 'UNKNOWN_AREA', `Queste aree non sono nel registro delle aree: ${unknown.join(', ')}. Usa i nomi del registro. Non è stato salvato nulla.`, { areas: unknown });
  }
  const k = await getKMin(db, p.tenantId);
  const below = parsed.areas.filter((a) => a.respondents < k);
  if (below.length) {
    const names = below.map((a) => unitOf.get(a.area.toLocaleLowerCase('it'))!.name);
    const err = new AppError(422, 'BELOW_ANONYMITY_THRESHOLD', thresholdMessage(below, k), { areas: names, k });
    // nessun dato salvato: resta solo la voce di registro, con i NOMI delle aree (mai i valori)
    err.afterRollback = async (tx: Executor, principal: Principal) => {
      await recordEvent(tx, principal, p.tenantId, { action: 'culture.survey_rejected_threshold', entityType: 'culture_survey', entityId: null, systemId: null, summary: `Risultati del ${periodLabel(input.period)} non caricati: aree sotto la soglia di ${k} (${names.join(', ')})` });
    };
    throw err;
  }
  const bad = inconsistentAreas(parsed.areas);
  if (bad.length) {
    throw new AppError(422, 'INCONSISTENT_COUNTS', `I conteggi non tornano: ${bad.map((b) => `${b.area} (${b.reason})`).join('; ')}. Non è stato salvato nulla.`, { areas: bad.map((b) => b.area), problems: bad });
  }
  const areas = parsed.areas.map((a) => ({ ...a, unit: unitOf.get(a.area.toLocaleLowerCase('it'))! }));
  if (old) {
    const before = (await surveyResults(db, p.tenantId, old.id)).map((r) => ({ area: r.area, respondents: r.respondents }));
    const revealing = revealingChanges(before, areas.map((a) => ({ area: a.unit.name, respondents: a.respondents })), k);
    if (revealing.length) {
      throw new AppError(
        422,
        'REPLACEMENT_REVEALS_INDIVIDUALS',
        `In ${revealing.join(', ')} le risposte cambiano di meno di ${k}: confrontando le due versioni si vedrebbero le risposte di poche persone. Non è stato salvato nulla.`,
        { areas: revealing, k },
      );
    }
  }
  // scritture: testata, aggregati (vincolo della soglia anche nel database), attività e avviso a chi pubblica
  const invited = areas.reduce((s, a) => s + a.invited, 0);
  const respondents = areas.reduce((s, a) => s + a.respondents, 0);
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const s = mapSurvey(
    (
      await rows(
        db,
        sql`insert into culture_surveys (tenant_id, period, question_set_version, collection_id, file_sha256, status, replaces_id, uploaded_by, k_at_import, invited_total, respondents_total, replace_rationale)
            values (${p.tenantId}, ${input.period}, ${input.questionSetVersion}, ${collection.id}, ${sha}, 'imported', ${old?.id ?? null}, ${p.userId}, ${k}, ${invited}, ${respondents}, ${input.replace?.rationale ?? null}) returning *`,
      )
    )[0],
  );
  for (const a of areas) {
    await db.execute(sql`insert into culture_survey_results (tenant_id, survey_id, org_unit_id, invited, respondents, k_at_import, by_question)
      values (${p.tenantId}, ${s.id}, ${a.unit.id}, ${a.invited}, ${a.respondents}, ${k}, ${JSON.stringify(a.byQuestion)}::jsonb)`);
  }
  const pick = await pickSurveyPublisher(db, p.tenantId, { uploadedBy: p.userId, firstUploadedBy: old?.uploadedBy ?? null });
  const facts: { label: string; value: string; raw?: string }[] = [
    { label: 'Risultati', value: `${periodLabel(input.period)} · ${respondents} risposte su ${invited}` },
    { label: 'Perché tocca a te', value: 'Chi ha caricato i risultati non li pubblica: li pubblica il CAIO o Compliance (SoD-CUL-2).' },
  ];
  if (!pick.userId) facts.push({ label: 'Manca chi può farlo', value: `Serve: ${pick.need ?? 'un CAIO o una persona di Compliance diversa da chi ha caricato'}`, raw: 'culture_missing' });
  const [t] = await db
    .insert(tasks)
    .values({
      tenantId: p.tenantId,
      kind: 'action',
      category: 'culture_survey_publish',
      module: MODULE,
      title: 'Pubblica i risultati del questionario',
      summaryTitle: `Pubblica i risultati del ${periodLabel(input.period)}`,
      contextLabel: 'Cultura e adesione',
      note: 'I risultati sono già sommati per area e sopra la soglia di anonimato. Guardali e pubblicali dalla pagina «Cultura e adesione»: da allora la sintesi la vedono tutti.',
      facts,
      dueDate: addDays(today(), 10),
      subjectType: 'culture_survey',
      subjectId: s.id,
      assigneeId: pick.userId,
      requestedBy: p.userId,
      allowedActions: [],
    })
    .returning({ id: tasks.id });
  await bumpSurvey(db, s, { publish_task_id: t.id });
  if (pick.userId) {
    await enqueueNotification(db, p.tenantId, { userIds: [pick.userId], event: 'culture.survey_ready', title: `I risultati del questionario ${input.period} sono caricati: puoi pubblicarli.`, link: { kind: 'task', id: t.id } });
  }
  await recordEvent(db, p, p.tenantId, {
    action: 'culture.survey_imported',
    entityType: 'culture_survey',
    entityId: s.id,
    systemId: null,
    summary: `${old ? 'Nuova versione dei risultati' : 'Risultati'} del ${periodLabel(input.period)} caricati: ${areas.length} aree, ${respondents} risposte su ${invited}`,
    rationale: input.replace?.rationale ?? null,
    after: { period: input.period, k, areas: areas.map((a) => ({ name: a.unit.name, invited: a.invited, respondents: a.respondents })), fileSha256: sha },
  });
  const publisher = pick.userId ? (await rows<{ name: string; role: string }>(db, sql`select name, role from users where id = ${pick.userId}`))[0] : null;
  return {
    surveyId: s.id,
    status: 'imported' as const,
    period: input.period,
    areas: areas.map((a) => ({ name: a.unit.name, invited: a.invited, respondents: a.respondents })).sort((a, b) => a.name.localeCompare(b.name, 'it')),
    totals: { invited, respondents, pct: pct(respondents, invited) },
    preview: {
      text: `Riconosciute ${areas.length} aree, ${respondents} risposte${parsed.ignoredColumns.length ? `; ${parsed.ignoredColumns.length === 1 ? 'la colonna' : 'le colonne'} ${parsed.ignoredColumns.map((c) => `«${c}»`).join(', ')} non ${parsed.ignoredColumns.length === 1 ? 'è prevista ed è stata ignorata' : 'sono previste e sono state ignorate'}` : ''}.`,
      perceptions: perceptionOf(sumCounts(areas.map((a) => a.byQuestion))),
      ignoredColumns: parsed.ignoredColumns,
    },
    whatHappensNext: publisher
      ? `${publisher.name} (${ROLE_NAME[publisher.role] ?? publisher.role}) può pubblicare i risultati. Fino ad allora li vedono solo HR, CAIO, Compliance, auditor e vertice.`
      : 'Manca una persona che possa pubblicarli (un CAIO o Compliance diversi da chi ha caricato). Fino ad allora li vedono solo HR, CAIO, Compliance, auditor e vertice.',
  };
}
const ROLE_NAME: Record<string, string> = { caio: 'CAIO', compliance: 'Compliance', hr: 'HR', board: 'vertice', auditor: 'auditor' };

export async function publishSurvey(db: Executor, p: Principal, id: string) {
  await requireSurveyFeature(db, p.tenantId);
  const s = await loadSurvey(db, p.tenantId, id);
  if (!s) throw notFound('Risultati');
  const first = s.replacesId ? await loadSurvey(db, p.tenantId, s.replacesId) : null;
  assertAllowed(await decideCultureAct(db, p.tenantId, p, { act: 'survey.publish', uploadedBy: s.uploadedBy, firstUploadedBy: first?.uploadedBy ?? null }));
  if (s.status !== 'imported') throw surveyChanged();
  if (first) {
    if (first.status !== 'published') throw surveyChanged();
    await bumpSurvey(db, first, { status: 'replaced' });
  }
  await bumpSurvey(db, s, { status: 'published', published_by: p.userId, published_at: now() });
  await db
    .update(tasks)
    .set({ status: 'done', outcome: 'published', completedBy: p.userId, completedAt: now() })
    .where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.category, 'culture_survey_publish'), eq(tasks.subjectId, s.id), eq(tasks.status, 'open')));
  if (first) {
    await recordEvent(db, p, p.tenantId, { action: 'culture.survey_replaced', entityType: 'culture_survey', entityId: first.id, systemId: null, summary: `Risultati del ${periodLabel(s.period)} sostituiti da una nuova versione` });
  }
  await recordEvent(db, p, p.tenantId, { action: 'culture.survey_published', entityType: 'culture_survey', entityId: s.id, systemId: null, summary: `Risultati del ${periodLabel(s.period)} pubblicati: la sintesi la vedono tutti`, before: { status: 'imported' }, after: { status: 'published' } });
  return { surveyId: s.id, status: 'published' as const, whatHappensNext: 'I risultati sono visibili a tutti nella pagina «Esperienze d’uso».' };
}

export async function discardSurvey(db: Executor, p: Principal, id: string, b: { rationale: string }) {
  await requireSurveyFeature(db, p.tenantId);
  const s = await loadSurvey(db, p.tenantId, id);
  if (!s) throw notFound('Risultati');
  assertAllowed(await decideCultureAct(db, p.tenantId, p, { act: 'survey.discard', uploadedBy: s.uploadedBy }));
  if (s.status !== 'imported') throw conflict('SURVEY_STATE_CHANGED', s.status === 'published' ? 'I risultati sono già pubblicati: si possono solo sostituire' : 'Questo caricamento non è più da pubblicare', { status: s.status });
  await bumpSurvey(db, s, { status: 'discarded', discarded_by: p.userId, discard_rationale: b.rationale });
  await db
    .update(tasks)
    .set({ status: 'cancelled', outcome: 'discarded', completedBy: p.userId, completedAt: now() })
    .where(and(eq(tasks.tenantId, p.tenantId), eq(tasks.category, 'culture_survey_publish'), eq(tasks.subjectId, s.id), eq(tasks.status, 'open')));
  await recordEvent(db, p, p.tenantId, { action: 'culture.survey_discarded', entityType: 'culture_survey', entityId: s.id, systemId: null, summary: `Caricamento dei risultati del ${periodLabel(s.period)} scartato prima della pubblicazione`, rationale: b.rationale });
  return { surveyId: s.id, status: 'discarded' as const };
}

/* ---- quadro d'insieme */

export async function cultureOverview(db: Executor, p: Principal, q: { period?: string }) {
  await requireModule(db, p.tenantId, MODULE);
  assertAllowed(await decideCultureAct(db, p.tenantId, p, { act: 'overview.read' }));
  const k = await getKMin(db, p.tenantId);
  const enabled = await surveyImportEnabled(db, p.tenantId);
  const surveys = (await rows(db, sql`select * from culture_surveys where tenant_id = ${p.tenantId} and status in ('imported', 'published') order by period desc, status`)).map(mapSurvey);
  // per periodo: la versione da pubblicare (se c'è) prevale per chi gestisce; altrimenti quella pubblicata
  const surveyOfPeriod = (period: string) => surveys.find((s) => s.period === period && s.status === 'imported') ?? surveys.find((s) => s.period === period && s.status === 'published') ?? null;
  const cur = q.period ? surveyOfPeriod(q.period) : surveys[0] ? surveyOfPeriod(surveys[0].period) : null;
  const period = q.period ?? cur?.period ?? periodOf(today());
  const prev = cur ? (surveys.filter((s) => s.status === 'published' && s.period < cur.period)[0] ?? null) : null;
  const res = cur ? await surveyResults(db, p.tenantId, cur.id) : [];
  const prevRes = prev ? await surveyResults(db, p.tenantId, prev.id) : [];
  const total = sumCounts(res.map((r) => r.by_question));
  const prevTotal = sumCounts(prevRes.map((r) => r.by_question));
  const comparable = !!(cur && prev && cur.questionSetVersion === prev.questionSetVersion);
  const perceptions = cur ? perceptionOf(total) : null;
  const previous = prev ? perceptionOf(prevTotal) : null;
  const exp = await periodCounts(db, p.tenantId, period);
  const first = cur?.replacesId ? await loadSurvey(db, p.tenantId, cur.replacesId) : null;
  const canPublish =
    !!cur && cur.status === 'imported' && enabled && (await decideCultureAct(db, p.tenantId, p, { act: 'survey.publish', uploadedBy: cur.uploadedBy, firstUploadedBy: first?.uploadedBy ?? null })).allowed;
  const canUpload = enabled && p.role === 'hr' && !cur;
  const label = periodLabel(period);
  const rate = cur ? `${cur.respondentsTotal} risposte su ${cur.invitedTotal} (${pct(cur.respondentsTotal, cur.invitedTotal)}%)` : '';
  const headline = !enabled && !cur
    ? 'Il caricamento dei risultati del questionario è spento: si accende dopo la validazione del DPO.'
    : !cur
      ? `Nessun risultato del questionario per il ${label}.`
      : cur.status === 'imported'
        ? `I risultati del ${label} sono pronti: ${rate}. Mancano solo da pubblicare.`
        : `I risultati del ${label} sono pubblicati: ${rate}.`;
  const signals: string[] = [];
  if (perceptions !== null && previous !== null && comparable && perceptions > previous && exp.publishedInPeriod < 5) {
    signals.push('Le percezioni salgono, ma nel semestre le esperienze condivise sono poche: proponi di raccontarne una.');
  }
  if (perceptions !== null && previous !== null && comparable && perceptions < previous) signals.push('Le percezioni scendono rispetto al semestre precedente: guarda le domande con il valore più basso.');
  if (exp.publishedInPeriod >= 5 && exp.failures === 0) signals.push('Nessuna esperienza «andata male» nel semestre: ricorda che servono anche quelle.');
  const prevArea = new Map(prevRes.map((r) => [r.org_unit_id, perceptionOf(r.by_question)]));
  const out: Record<string, unknown> = {
    status: {
      headline,
      actor: cur?.status === 'imported' ? 'caio' : canUpload ? 'hr' : null,
      nextAction: canPublish ? { label: 'Pubblica i risultati', href: '/cultura#pubblica' } : canUpload ? { label: 'Carica i risultati del questionario', href: '/cultura#carica' } : null,
    },
    period,
    periodLabel: label,
    surveyId: cur?.id ?? null,
    surveyStatus: cur?.status ?? null,
    questionSetVersion: cur?.questionSetVersion ?? null,
    surveyImportEnabled: enabled,
    canPublish,
    canUpload,
    canDiscard: !!cur && cur.status === 'imported' && (cur.uploadedBy === p.userId || p.role === 'caio'),
    canReplace: !!cur && cur.status === 'published' && enabled && p.role === 'hr',
    perceptions: cur ? { value: perceptions, previous, comparable, comparableNote: prev && !comparable ? 'non confrontabile: domande cambiate' : null, scaleNote: '0 = per nulla, 100 = del tutto' } : null,
    responseRate: cur ? { respondents: cur.respondentsTotal, invited: cur.invitedTotal, pct: pct(cur.respondentsTotal, cur.invitedTotal) } : null,
    // ordine alfabetico fisso (nessuna classifica); solo aree sopra soglia per costruzione
    byArea: res.map((r) => ({ area: r.area, perceptions: perceptionOf(r.by_question), previous: comparable ? (prevArea.get(r.org_unit_id) ?? null) : null, respondents: r.respondents, invited: r.invited })),
    byQuestion: QUESTIONS.map((qq) => {
      const c = total[qq.code];
      const answered = c.n.reduce((s, x) => s + x, 0);
      return { code: qq.code, text: qq.text, value: perceptionOf(total, [qq.code]), distributionPct: c.n.map((x) => pct(x, answered)), naPct: pct(c.na, answered + c.na) };
    }),
    experiences: exp,
    signals,
    k,
    visibility: 'aggregate',
    texts: { why: TEXT.whyCulture, resultsNote: TEXT.resultsNote },
  };
  if (!cur) out.byQuestion = [];
  if (p.role === 'board') {
    delete out.byQuestion;
    delete out.canDiscard;
    delete out.canReplace;
  }
  return out;
}

export function questionLibrary() {
  return {
    version: QUESTION_SET_VERSION,
    scale: ['Per nulla', 'Poco', 'Abbastanza', 'Molto', 'Del tutto'],
    naLabel: 'Non mi riguarda',
    questions: QUESTIONS,
    fileTemplate: {
      columns: ['area', 'invitati', 'rispondenti', ...QUESTIONS.flatMap((q) => [1, 2, 3, 4, 5].map((n) => `${q.code}_${n}`).concat(`${q.code}_na`))],
      notes: [
        'Una riga per area, con le risposte già sommate: mai una riga per persona.',
        'Le aree devono avere gli stessi nomi del registro delle aree.',
        'Le aree con meno risposte della soglia di anonimato fanno rifiutare il file: uniscile a un’area più grande.',
        'Nessuna colonna con dati delle persone (nome, e-mail, ruolo, età, data o ora di risposta).',
      ],
    },
  };
}

