/**
 * T-205 (audit-0.10.0): «una decisione di riduzione in sospeso non blocca mai le azioni che proteggono».
 * Quando una proposta che riduce la tutela non ha nessuno ammesso a deciderla (nessun ruolo ordinario, nessun CAIO
 * non parte in causa, nessun membro del vertice libero), la proposta DECADE con esito «non approvata: manca chi può
 * decidere»: l'attività si annulla (esito `lapsed_no_decider`), resta in vigore ciò che valeva prima della proposta
 * (lo dice il presidio con il suo gestore registrato qui), si scrive un evento e si avvisano il CAIO e il vertice.
 * Termini in ore (incidenti, comunicazioni): decade subito, alla creazione. Termini in giorni (rinvii, riesami,
 * rinunce alla penale): decade al giro quotidiano dopo un termine breve (`LAPSE_GRACE_HOURS`), prima della scadenza.
 * Lo stesso vale per un'attività il cui destinatario è disattivato e che nessuno ammesso può prendere.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { tasks } from '../db/schema.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { now } from '../util/clock.js';
import type { EngineCtx, TaskRow } from '../workflow/engine.js';
import { runItem, type Isolator } from '../jobs/isolate.js';
import { assertAllowed, decideReductionReopen } from './policy.js';
import { REDUCTION_TEXTS } from './task-texts.js';

export const LAPSE_OUTCOME = 'lapsed_no_decider';
export const LAPSE_LABEL = 'non approvata: manca chi può decidere';
/** Termine breve prima della decadenza quando i termini sono in giorni. */
export const LAPSE_GRACE_HOURS = 48;

/** Che cosa fa il presidio quando la proposta decade: ritorna l'oggetto e che cosa resta in vigore (in parole semplici). */
type LapseFn = (ctx: EngineCtx, task: TaskRow) => Promise<{ entityType: string; entityId: string; meanwhile: string }>;
const LAPSES = new Map<string, { fn: LapseFn; hours: boolean }>();

/** Ogni presidio registra la decadenza delle sue proposte di riduzione; `hours`: termini in ore → decade subito. */
export function registerLapse(category: string, o: { hours: boolean }, fn: LapseFn) {
  LAPSES.set(category, { fn, hours: o.hours });
}
export const lapseRegistered = () => [...LAPSES.keys()];
export const lapsesImmediately = (category: string) => !!LAPSES.get(category)?.hours;

/** Fa decadere la proposta (idempotente: solo se l'attività è ancora aperta). Ritorna true se è decaduta ora. */
export async function lapseNoDecider(ctx: EngineCtx, task: TaskRow, why?: string | null): Promise<boolean> {
  const l = LAPSES.get(task.category);
  if (!l) return false;
  const rationale = `Non approvata: manca chi può decidere${why ? ` (${why})` : ''}`.slice(0, 2000);
  const [t] = await ctx.db
    .update(tasks)
    .set({ status: 'cancelled', outcome: LAPSE_OUTCOME, outcomeRationale: rationale, completedAt: now() })
    .where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, task.id), eq(tasks.status, 'open')))
    .returning();
  if (!t) return false;
  const r = await l.fn(ctx, t);
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'decision.lapsed_no_decider',
    entityType: r.entityType,
    entityId: r.entityId,
    systemId: t.systemId,
    summary: `«${t.title}»: ${LAPSE_LABEL}. ${r.meanwhile}`.slice(0, 1000),
    rationale,
    before: { taskId: t.id, status: 'open' },
    after: { taskId: t.id, category: t.category, outcome: LAPSE_OUTCOME, meanwhile: r.meanwhile },
  });
  // T-207: un solo avviso urgente per oggetto e categoria finché il problema resta aperto (decadenze consecutive):
  // le altre si accorpano nell'avviso esistente con un contatore
  const key = reductionKey(t);
  const streak = (
    await ctx.db.execute(sql`select id, outcome from tasks where tenant_id = ${ctx.tenantId} and category = ${t.category} and ${keySql(t)} order by created_at desc, id desc`)
  ).rows as { id: string; outcome: string | null }[];
  let start = t.id;
  let count = 0;
  for (const r of streak) {
    if (r.outcome !== LAPSE_OUTCOME) break;
    start = r.id;
    count++;
  }
  const dedupeKey = `lapse:${t.category}:${key}:${start}`;
  const title = `Decaduta per mancanza di chi decide: «${t.title}». ${r.meanwhile}`;
  const existing = (await ctx.db.execute(sql`select id from notifications where tenant_id = ${ctx.tenantId} and dedupe_key = ${dedupeKey} limit 1`)).rows;
  if (existing.length) {
    // audit-0.10.2: il contatore sale → l'avviso torna «non letto» (e in cima: nuova data), resta urgente
    await ctx.db.execute(
      sql`update notifications set title = ${`${title} (${count} volte)`.slice(0, 300)}, read_at = null, created_at = ${now()}, urgent = true where tenant_id = ${ctx.tenantId} and dedupe_key = ${dedupeKey}`,
    );
  } else {
    const gov = (await ctx.db.execute(sql`select id from users where tenant_id = ${ctx.tenantId} and active and role in ('caio','board') order by name, id`)).rows as { id: string }[];
    if (gov.length) {
      await enqueueNotification(ctx.db, ctx.tenantId, {
        userIds: gov.map((g) => g.id),
        event: 'decision.lapsed_no_decider',
        title: title.slice(0, 300),
        urgent: true,
        link: { kind: 'task', id: t.id },
        dedupeKey,
        // giro 18 (voce 11): testo pronto: che cosa vale ora e che cosa serve
        body: `La proposta «${t.title}» non è stata approvata perché nessuna persona ammessa poteva deciderla${why ? ` (${why})` : ''}. ${r.meanwhile} Perché si possa ripresentare serve una persona ammessa a decidere: controlla ruoli e persone attive.`,
      });
    }
  }
  return true;
}

/** Alla creazione: senza destinatario e con termini in ore la proposta decade subito. Ritorna true se è decaduta. */
export async function lapseIfNoDecider(ctx: EngineCtx, task: TaskRow, why?: string | null): Promise<boolean> {
  if (task.assigneeId || !lapsesImmediately(task.category)) return false;
  return lapseNoDecider(ctx, task, why);
}

/**
 * Giro quotidiano: decadono le proposte di riduzione aperte senza nessuno che possa deciderle (destinatario assente o
 * disattivato) da oltre il termine breve, o subito se i termini sono in ore. Ritorna quante sono decadute.
 */
export async function sweepLapses(db: Tx, tenantId: string, at: Date = now(), iso?: Isolator): Promise<number> {
  const cats = lapseRegistered();
  if (!cats.length) return 0;
  const rows = (
    await db.execute(sql`
      select t.id, t.category, t.title from tasks t left join users u on u.tenant_id = t.tenant_id and u.id = t.assignee_id
      where t.tenant_id = ${tenantId} and t.status = 'open' and t.kind = 'decision'
        and t.category = any(string_to_array(${cats.join(',')}::text, ','))
        and (t.assignee_id is null or not u.active)
      order by t.created_at, t.id`)
  ).rows as { id: string; category: string; title: string }[];
  let n = 0;
  const ctx: EngineCtx = { db, tenantId, actor: null };
  for (const r of rows) {
    // T-208: ogni proposta nel suo punto di salvataggio: un dato anomalo (es. l'oggetto non esiste più) non ferma le altre
    const done = await runItem(iso, { job: 'lapses.sweep', entityType: 'task', entityId: r.id, category: r.category, label: r.title }, async () => {
      const [t] = await db.select().from(tasks).where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, r.id)));
      if (!t) return false;
      const old = at.getTime() - t.createdAt.getTime() >= LAPSE_GRACE_HOURS * 3_600_000;
      const due = t.dueDate ? t.dueDate <= new Date(at.getTime() + 86_400_000).toISOString().slice(0, 10) : false;
      if (!lapsesImmediately(t.category) && !old && !due) return false;
      return lapseNoDecider(ctx, t, t.assigneeId ? 'chi doveva decidere è disattivato e nessun altro è ammesso' : 'nessuna persona ammessa');
    });
    if (done) n++;
  }
  return n;
}

/* ---------------------------------------------------------------- T-207: niente proposte ripetute senza limite */

/** Categorie in cui la riduzione la PROPONE una persona (le ratifiche e conferme nascono da un atto che protegge). */
export const PROPOSED_REDUCTIONS = ['severity_downgrade', 'obligation_exclusion', 'incident_not_incident', 'penalty_waiver', 'action_postponement', 'action_review', 'comparison_reference_lowering'] as const;
/** Tetto: proposte non approvate della stessa riduzione sullo stesso oggetto nella finestra (poi 409 e segnale al vertice). */
export const REPEAT_CAP = 3;
export const REPEAT_WINDOW_DAYS = 30;

type KeyLike = { category: string; subjectId: string | null; resolvesCondition: string | null };
/** Lo stesso oggetto: la comunicazione, la misura, la rinuncia, l'azione; per gravità e rinvio l'oggetto è il soggetto. */
export const reductionKey = (t: KeyLike) => (t.category === 'severity_downgrade' || t.category === 'action_postponement' ? `subject:${t.subjectId}` : t.resolvesCondition ?? `subject:${t.subjectId}`);
const keySql = (t: KeyLike) =>
  t.category === 'severity_downgrade' || t.category === 'action_postponement' || !t.resolvesCondition ? sql`subject_id = ${t.subjectId}` : sql`resolves_condition = ${t.resolvesCondition}`;

/**
 * T-207, prima di creare una proposta di riduzione:
 * (a) se la stessa riduzione sullo stesso oggetto è già decaduta per mancanza di chi decide e nessuno è ancora ammesso
 *     → 409 NO_DECIDER («non c'è nessuno che possa deciderla: …»), senza nuove decadenze né avvisi;
 * (b) oltre `REPEAT_CAP` proposte non approvate (respinte, decadute, superate) in `REPEAT_WINDOW_DAYS` giorni → 409
 *     REDUCTION_REPEAT_LIMIT, con un evento che segnala l'insistenza al vertice (un avviso al giorno per oggetto).
 */
export async function assertCanPropose(ctx: EngineCtx, like: KeyLike & { title?: string }, pick: { userId: string | null; why: string | null; need: string | null }): Promise<void> {
  const { conflict } = await import('../errors.js');
  if (!pick.userId) {
    const prev = (await ctx.db.execute(sql`select id from tasks where tenant_id = ${ctx.tenantId} and category = ${like.category} and ${keySql(like)} and outcome = ${LAPSE_OUTCOME} limit 1`)).rows as { id: string }[];
    if (prev.length) {
      throw conflict('NO_DECIDER', `Non c’è nessuno che possa deciderla: ${pick.why ?? 'nessuna persona ammessa'}. La stessa proposta è già decaduta per questo motivo; si potrà ripresentare quando ci sarà ${pick.need ?? 'una persona ammessa'}. Nel frattempo vale ciò che c’era prima.`, {
        category: like.category,
        lapsedTaskId: prev[0].id,
        need: pick.need,
        // giro 18 (voce 12): che cosa vale e che cosa resta possibile, dal server
        meanwhile: REDUCTION_TEXTS[like.category]?.meanwhile ?? null,
        protect: REDUCTION_TEXTS[like.category]?.protect ?? null,
      });
    }
  }
  // audit-0.10.2: si contano solo le proposte dopo l'ultima riapertura motivata di chi governa (fatto nuovo)
  const key = reductionKey(like);
  const closed = (
    await ctx.db.execute(sql`select t.id, t.created_at as "createdAt" from tasks t where t.tenant_id = ${ctx.tenantId} and t.category = ${like.category} and ${keySql(like)}
      and t.status <> 'open' and coalesce(t.outcome, '') not in ('approve', 'approved') and t.created_at >= now() - make_interval(days => ${REPEAT_WINDOW_DAYS})
      and t.created_at > coalesce((select max(r.created_at) from reduction_reopenings r where r.tenant_id = t.tenant_id and r.category = ${like.category} and r.reduction_key = ${key}), '-infinity'::timestamptz)
      order by t.created_at desc, t.id desc`)
  ).rows as { id: string; createdAt: Date | string }[];
  const n = closed.length;
  if (n < REPEAT_CAP) return;
  // giro 18 (voce 24): si potrà riproporre quando la terza proposta più recente esce dalla finestra
  const reopensAt = new Date(new Date(closed[REPEAT_CAP - 1].createdAt).getTime() + REPEAT_WINDOW_DAYS * 86_400_000);
  const reopensText = reopensAt.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', year: 'numeric' });
  const err = conflict('REDUCTION_REPEAT_LIMIT', `Questa riduzione è già stata proposta ${n} volte negli ultimi ${REPEAT_WINDOW_DAYS} giorni senza essere approvata: non si ripropone ancora. Si potrà riproporre dal ${reopensText}. Vale ciò che c’era prima; il vertice è informato. Con un fatto nuovo chi governa (non chi propone) può riaprire prima la possibilità di proporla.`, {
    category: like.category,
    count: n,
    windowDays: REPEAT_WINDOW_DAYS,
    lastTaskId: closed[0].id,
    reopensAt: reopensAt.toISOString(),
    reopensAtText: reopensText,
    meanwhile: REDUCTION_TEXTS[like.category]?.meanwhile ?? null,
    protect: REDUCTION_TEXTS[like.category]?.protect ?? null,
  });
  // la richiesta si annulla: il segnale al vertice si scrive dopo, in una transazione nuova (`deps.tx`)
  err.afterRollback = (db) => signalInsistence({ ...ctx, db }, like.category, key, n);
  throw err;
}

/**
 * Evento e avviso per l'insistenza: al vertice, o al CAIO se l'organizzazione non ha un vertice attivo. Un solo
 * evento e un solo avviso al giorno per oggetto e categoria, anche senza nessuno da avvisare.
 */
export async function signalInsistence(ctx: EngineCtx, category: string, key: string, n: number, via: 'propose' | 'reopen' = 'propose'): Promise<void> {
  const day = now().toISOString().slice(0, 10);
  const already = (
    await ctx.db.execute(sql`select 1 from audit_events where tenant_id = ${ctx.tenantId} and action = 'decision.reduction_insistence'
      and after->>'category' = ${category} and after->>'key' = ${key} and after->>'day' = ${day} and coalesce(after->>'via', 'propose') = ${via} limit 1`)
  ).rows.length;
  if (already) return;
  const board = (await ctx.db.execute(sql`select id from users where tenant_id = ${ctx.tenantId} and active and role = 'board' order by name, id`)).rows as { id: string }[];
  const to = board.length ? board : ((await ctx.db.execute(sql`select id from users where tenant_id = ${ctx.tenantId} and active and role = 'caio' order by name, id`)).rows as { id: string }[]);
  if (to.length) {
    await enqueueNotification(ctx.db, ctx.tenantId, { userIds: to.map((b) => b.id), event: 'decision.reduction_insistence', title: via === 'reopen' ? `Richieste ripetute di riaprire una riduzione della tutela già riaperta negli ultimi ${REPEAT_WINDOW_DAYS} giorni` : `Proposte ripetute di ridurre la tutela sullo stesso oggetto (${n} non approvate in ${REPEAT_WINDOW_DAYS} giorni)`, urgent: false, dedupeKey: `insist:${via === 'reopen' ? 'reopen:' : ''}${category}:${key}:${day}` });
  }
  await recordEvent(ctx.db, ctx.actor, ctx.tenantId, {
    action: 'decision.reduction_insistence',
    entityType: 'tenant',
    entityId: ctx.tenantId,
    systemId: null,
    summary: `${via === 'reopen' ? 'Riapertura ripetuta' : 'Proposta di riduzione ripetuta'} (${category}) sullo stesso oggetto: ${n} non approvate in ${REPEAT_WINDOW_DAYS} giorni, la nuova proposta è respinta (${board.length ? 'avvisato il vertice' : to.length ? 'nessun vertice: avvisato il CAIO' : 'nessuno da avvisare'})`,
    after: { category, key, count: n, day, via },
  });
}

/**
 * audit-0.10.2: via d'uscita motivata dal tetto. Chi governa — un CAIO non parte in causa della riduzione, altrimenti il
 * vertice — riapre la possibilità di proporla per un FATTO NUOVO, con motivazione (≥ 20 caratteri) ed evento; mai chi
 * l'ha proposta. Le proposte precedenti non contano più per il tetto. La regola di chi può farlo è nel punto unico
 * (`decideReductionReopen`, policy.ts).
 */
export async function reopenReduction(ctx: EngineCtx & { actor: { userId: string; role: string; tenantId: string } }, taskId: string, rationale: string) {
  const { conflict, notFound } = await import('../errors.js');
  const [t] = await ctx.db.select().from(tasks).where(and(eq(tasks.tenantId, ctx.tenantId), eq(tasks.id, taskId)));
  if (!t) throw notFound('Attività');
  if (!(PROPOSED_REDUCTIONS as readonly string[]).includes(t.category)) throw conflict('NOT_A_REDUCTION', 'L’attività non è una proposta di riduzione della tutela');
  const key = reductionKey(t);
  const proposers = (
    await ctx.db.execute(sql`select distinct u from (select requested_by as u from tasks where tenant_id = ${ctx.tenantId} and category = ${t.category} and ${keySql(t)}
      union select assessed_by from tasks where tenant_id = ${ctx.tenantId} and category = ${t.category} and ${keySql(t)}) x where u is not null`)
  ).rows.map((r) => (r as { u: string }).u);
  assertAllowed(await decideReductionReopen(ctx.db, ctx.tenantId, t, ctx.actor, proposers));
  // audit-0.10.3: una riapertura per oggetto nella finestra; oltre → 409 e segnale d'insistenza (resta anche se respinta)
  const [prev] = (
    await ctx.db.execute(sql`select created_at as "at" from reduction_reopenings where tenant_id = ${ctx.tenantId} and category = ${t.category}
      and reduction_key = ${key} and created_at > now() - make_interval(days => ${REPEAT_WINDOW_DAYS}) order by created_at desc limit 1`)
  ).rows as { at: Date }[];
  if (prev) {
    const last = new Date(prev.at);
    const again = new Date(last.getTime() + REPEAT_WINDOW_DAYS * 86_400_000);
    const err = conflict(
      'REOPEN_LIMIT',
      `La possibilità di riproporre questa riduzione è già stata riaperta il ${last.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' })}: si può riaprire di nuovo dal ${again.toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' })}.`,
      { category: t.category, lastReopenedAt: last.toISOString(), reopenableAt: again.toISOString(), windowDays: REPEAT_WINDOW_DAYS },
    );
    err.afterRollback = (db) => signalInsistence({ ...ctx, db }, t.category, key, REPEAT_CAP, 'reopen');
    throw err;
  }
  const [r] = (
    await ctx.db.execute(sql`insert into reduction_reopenings (tenant_id, category, reduction_key, task_id, reopened_by, rationale)
      values (${ctx.tenantId}, ${t.category}, ${key}, ${t.id}, ${ctx.actor.userId}, ${rationale}) returning id, created_at as "createdAt"`)
  ).rows as { id: string; createdAt: Date }[];
  await recordEvent(ctx.db, ctx.actor as never, ctx.tenantId, {
    action: 'decision.reduction_reopened',
    entityType: 'task',
    entityId: t.id,
    systemId: t.systemId,
    summary: `Riaperta la possibilità di proporre «${t.category}» sullo stesso oggetto per un fatto nuovo (il tetto riparte da zero)`,
    rationale,
    after: { category: t.category, key, reopeningId: r.id },
  });
  return { reopeningId: r.id, category: t.category, reopenedAt: new Date(r.createdAt).toISOString() };
}
