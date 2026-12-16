/**
 * Giro 23 (T-229): «manca una persona ammessa a decidere». Quando la scelta dal punto unico (`pickDecider`, parti in
 * causa CON le origini) non trova nessuno, la decisione resta in attesa senza assegnatario — mai un ripiego su una
 * persona esclusa — e nasce un'attività `decider_missing` per chi governa gli accessi (amministratore degli accessi non
 * parte in causa), altrimenti il vertice, altrimenti un CAIO non parte in causa, con il motivo in parole (chi è escluso e
 * perché). Completandola, dopo aver nominato o riattivato una persona ammessa, la decisione le viene affidata con la
 * stessa regola, escludendo chi l'ha completata con le sue origini e creature (giro 25, T-232); se ancora nessuno è
 * ammesso nasce un'attività «manca» nuova (prima del giro 25: 409 NO_ADMITTED_DECIDER).
 */
import { and, eq, sql } from 'drizzle-orm';
import { NOT_READY } from './account-ready.js';
import type { Executor } from '../db/client.js';
import { tasks } from '../db/schema.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { addDays, today } from '../util/dates.js';
import { markAssigneeMissing, governorsOf, INACTIVE_FACT } from './assignments.js';
import { registerCompletionHooks, segregationBase } from '../workflow/engine.js';
import { DECISION_RULES, UNASSIGNED_MISSING_ROLES, ensureOrigins, pickDecider, pickTaskDecider, unionWithOrigins, type DeciderPick, type Parties, type PartyInput } from './policy.js';

export const DECIDER_MISSING = 'decider_missing';
export const DECIDER_MISSING_LABEL = 'Manca una persona ammessa a decidere';
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;

/** giro 24 (T-230): che cosa fare quando nessuno fuori dalle parti può ricevere l'attività. */
export const NO_OWNER_TODO =
  'Che cosa fare: chi gestisce il server crea un amministratore degli accessi dedicato, senza ruolo di governo (comando di primo avvio auth:create-admin); questi nomina una persona senza legami con chi chiede; poi uno di voi completa questa attività e la decisione le arriva.';

type TaskRef = { id: string; title: string; category: string; systemId?: string | null };

/** Chi riceve l'attività «manca una persona ammessa»: amministratore degli accessi, vertice, CAIO; mai una parte. */
async function missingOwner(db: Executor, tenantId: string, parties: PartyInput): Promise<string | null> {
  const ex = await ensureOrigins(db, tenantId, parties);
  const cand = rows<{ id: string; admin: boolean; role: string }>(
    await db.execute(sql`
      select u.id, coalesce(a.is_admin and a.disabled_at is null, false) as admin, u.role from users u
      left join auth_accounts a on a.user_id = u.id
      where u.tenant_id = ${tenantId} and u.active and not coalesce(${NOT_READY}, false)
      order by (coalesce(a.is_admin and a.disabled_at is null, false)) desc, (u.role = 'board') desc, (u.role = 'caio') desc, u.name, u.id`),
  );
  const first = cand.find((c) => (c.admin || c.role === 'board' || c.role === 'caio') && !ex.has(c.id));
  return first?.id ?? null;
}

/**
 * Dopo aver creato una decisione con `pick.userId` nullo: fatto «manca chi può farlo» sulla decisione e attività per
 * chi governa gli accessi. Idempotente (una sola attività aperta per decisione).
 */
export async function openDeciderMissing(db: Executor, tenantId: string, task: TaskRef, pick: DeciderPick, o: { roles: readonly string[]; parties: PartyInput; what: string }): Promise<string | null> {
  if (pick.userId) return null;
  const [open] = rows<{ id: string }>(await db.execute(sql`select id from tasks where tenant_id = ${tenantId} and status = 'open' and resolves_condition = ${`decider:${task.id}`}`));
  if (open) return open.id;
  await db.execute(sql`update tasks set decider_roles = ${`{${o.roles.join(',')}}`}::text[] where tenant_id = ${tenantId} and id = ${task.id} and decider_roles is null`);
  // le parti in causa (prima delle origini): la nuova scelta riapplica la stessa regola, origini comprese
  const stored = JSON.stringify([...o.parties.entries()].slice(0, 200));
  await db.execute(sql`update tasks set decision_parties = ${stored}::jsonb where tenant_id = ${tenantId} and id = ${task.id}`);
  const why = pick.why ?? 'nessuna persona ammessa';
  const need = pick.need ?? `una persona con ruolo ${o.roles.join(' o ')} senza legami con chi chiede`;
  await markAssigneeMissing(db, tenantId, task.id, '', need, task.title, `Nessuna persona ammessa a decidere: ${why}`);
  const owner = await missingOwner(db, tenantId, o.parties);
  // giro 24 (T-230): nessun amministratore, vertice o CAIO fuori dalle parti (tipico: il primo amministratore ha creato
  // tutti e ha anche un ruolo di governo) → l'attività non resta muta: arriva a tutti i ruoli di governo come avviso urgente
  const todo = owner ? null : NO_OWNER_TODO;
  const [t] = await db
    .insert(tasks)
    .values({
      tenantId,
      systemId: task.systemId ?? null,
      kind: 'action',
      category: DECIDER_MISSING,
      module: 'registry',
      title: `${DECIDER_MISSING_LABEL}: «${task.title}»`.slice(0, 300),
      summaryTitle: `${DECIDER_MISSING_LABEL}`,
      contextLabel: o.what,
      consequenceIfIgnored: 'Finché nessuna persona ammessa decide, la richiesta resta in attesa e non ha effetto.',
      note: `Oggi nessuno può decidere «${o.what}». Escluse: ${why}. Serve ${need}. ${todo ?? 'Nomina o riattiva una persona ammessa (mai una legata a chi chiede: chi è stato creato, invitato o nominato da chi chiede, o chi l\'ha fatto), poi completa questa attività: la decisione le arriva.'}`.slice(0, 2000),
      facts: [
        { label: 'Decisione in attesa', value: task.title },
        { label: 'Chi è escluso e perché', value: why.slice(0, 500) },
        { label: 'Che cosa serve', value: need.slice(0, 500) },
        ...(todo ? [{ label: 'Che cosa fare', value: todo }] : []),
      ],
      dueDate: addDays(today(), 7),
      assigneeId: owner,
      allowedActions: [],
      gate: [],
      effects: [],
      resolvesCondition: `decider:${task.id}`,
    })
    .returning({ id: tasks.id });
  await recordEvent(db, null, tenantId, {
    action: 'decision.decider_missing',
    entityType: 'task',
    entityId: task.id,
    systemId: task.systemId ?? null,
    summary: `${DECIDER_MISSING_LABEL} per «${task.title}»: la richiesta resta in attesa`.slice(0, 500),
    after: { taskId: task.id, missingTaskId: t.id, need },
  });
  if (owner) {
    await enqueueNotification(db, tenantId, { userIds: [owner], event: 'task.decider_missing', title: `${DECIDER_MISSING_LABEL}: «${task.title}»`.slice(0, 300), link: { kind: 'task', id: t.id } });
    return t.id;
  }
  const gov = rows<{ id: string }>(
    await db.execute(sql`select id from users where tenant_id = ${tenantId} and active and role::text = any(string_to_array(${UNASSIGNED_MISSING_ROLES.join(',')}::text, ',')) order by id`),
  ).map((r) => r.id);
  const to = gov.length ? gov : await governorsOf(db, tenantId);
  await enqueueNotification(db, tenantId, {
    userIds: to,
    event: 'task.decider_missing',
    urgent: true,
    title: `Urgente — ${DECIDER_MISSING_LABEL}: «${task.title}»`.slice(0, 300),
    body: `Nessuno può decidere «${o.what}» e nessun amministratore degli accessi, membro del vertice o CAIO è libero da legami con chi chiede. Escluse: ${why}. ${NO_OWNER_TODO}`.slice(0, 2000),
    link: { kind: 'task', id: t.id },
  });
  return t.id;
}

/** Parti salvate alla nascita della mancanza, unite a quelle del motore (chi ha chiesto, chi ha istruito). */
async function storedParties(db: Executor, tenantId: string, t: typeof tasks.$inferSelect): Promise<Parties> {
  const m: Parties = new Map((t.decisionParties ?? []).filter((x) => Array.isArray(x) && typeof x[0] === 'string').map(([id, why]) => [id, String(why ?? 'parte in causa')]));
  for (const [id, why] of await segregationBase(db, tenantId, null, null, t)) if (!m.has(id)) m.set(id, why);
  return m;
}

/** La decisione ha di nuovo una persona ammessa (scelta dal presidio): l'attività «manca» aperta si chiude da sola. */
export async function closeDeciderMissing(db: Executor, tenantId: string, taskId: string): Promise<void> {
  await db.execute(sql`update tasks set status = 'cancelled', outcome = 'decider_found', completed_at = now() where tenant_id = ${tenantId} and status = 'open' and category = ${DECIDER_MISSING} and resolves_condition = ${`decider:${taskId}`}`);
  await db.execute(sql`update tasks t set facts = coalesce((select jsonb_agg(f) from jsonb_array_elements(t.facts) f where f->>'raw' is distinct from ${INACTIVE_FACT}::text), '[]'::jsonb) where t.tenant_id = ${tenantId} and t.id = ${taskId} and t.assignee_id is not null`);
}

/** Categorie con una scelta propria (stessa regola del presidio): la nuova scelta la rifà il presidio. */
type RepickFn = (ctx: { db: Executor; tenantId: string; actor: unknown }, task: typeof tasks.$inferSelect) => Promise<void>;
const REPICK = new Map<string, RepickFn>();
export function registerRepick(category: string, fn: RepickFn) {
  REPICK.set(category, fn);
}

/** giro 25 (T-232, punto 3): chi completa «manca una persona ammessa» è PARTE della nuova scelta (con origini e creature). */
function completerOf(actor: unknown): Map<string, string> {
  const id = (actor as { userId?: string } | null)?.userId;
  return id ? new Map([[id, 'ha completato «manca una persona ammessa a decidere» (non orienta la scelta verso persone legate a sé)']]) : new Map();
}

/** Parti grezze della decisione (prima delle origini): regola del punto unico o parti salvate alla nascita della mancanza. */
async function rawParties(db: Executor, tenantId: string, t: typeof tasks.$inferSelect): Promise<Parties> {
  const rule = DECISION_RULES[t.category];
  if (!rule) return storedParties(db, tenantId, t);
  const p = await rule.parties(db, tenantId, t as any);
  return new Map(p as Map<string, string>);
}

/** Nuova scelta per una decisione rimasta senza persona ammessa (stessa regola della nascita, più chi completa). */
export async function repickDecider(db: Executor, tenantId: string, taskId: string, actor: unknown = null): Promise<DeciderPick & { assigned: boolean }> {
  const [t] = await db.select().from(tasks).where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, taskId)));
  if (!t || t.status !== 'open') return { userId: null, mode: 'none', boardFallback: false, need: null, why: 'la decisione è già chiusa', assigned: false };
  if (t.assigneeId) return { userId: t.assigneeId, mode: 'ordinary', boardFallback: false, need: null, why: null, assigned: false };
  const extra = completerOf(actor);
  const own = REPICK.get(t.category);
  if (own) {
    await own({ db, tenantId, actor }, t);
    const [after] = await db.select({ assigneeId: tasks.assigneeId, facts: tasks.facts }).from(tasks).where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, t.id)));
    // ammessa davvero: assegnata e senza i segni «manca» (es. la custodia della sorveglianza, che può solo rimandare)
    const stillMissing = (after?.facts ?? []).some((f: { raw?: string }) => f.raw === 'approver_missing' || f.raw === INACTIVE_FACT);
    // la scelta del presidio non deve cadere su chi completa o su persone legate a lui
    const side = extra.size ? await ensureOrigins(db, tenantId, extra) : new Map();
    if (after?.assigneeId && side.has(after.assigneeId)) {
      await db.update(tasks).set({ assigneeId: null }).where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, t.id)));
      return { userId: null, mode: 'none', boardFallback: false, need: null, why: `la persona scelta dal presidio è legata a chi ha completato l’attività (${side.get(after.assigneeId)})`, assigned: false };
    }
    if (after?.assigneeId && !stillMissing) return { userId: after.assigneeId, mode: 'ordinary', boardFallback: false, need: null, why: null, assigned: true };
    return { userId: null, mode: 'none', boardFallback: false, need: null, why: 'nessuna persona ammessa (stessa regola del presidio)', assigned: false };
  }
  const pick = DECISION_RULES[t.category]
    ? await pickTaskDecider(db, tenantId, { ...(t as any), extraParties: extra })
    : await pickDecider(db, tenantId, { roles: t.deciderRoles ?? ['caio'], parties: await unionWithOrigins(db, tenantId, await storedParties(db, tenantId, t), extra, t.id), taskId: t.id });
  if (!pick.userId) return { ...pick, assigned: false };
  const facts = (t.facts ?? []).filter((f: { raw?: string }) => f.raw !== INACTIVE_FACT);
  await db.update(tasks).set({ assigneeId: pick.userId, facts }).where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, t.id)));
  await enqueueNotification(db, tenantId, { userIds: [pick.userId], event: 'task.assigned', title: `Nuova decisione: ${t.title}`.slice(0, 300), link: { kind: 'task', id: t.id } });
  return { ...pick, assigned: true };
}

/**
 * Completamento dell'attività «manca una persona ammessa» (dopo la chiusura): la decisione va a una persona ammessa,
 * scelta con la stessa regola ESCLUDENDO chi ha completato, le sue origini e le sue creature. Se ancora nessuno è
 * ammesso (giro 25): nessun errore, nasce un'attività «manca» nuova, che non torna a chi ha completato né a chi è legato a
 * lui (chi ha completato resta parte della decisione).
 */
export async function resolveDeciderMissing(db: Executor, tenantId: string, missing: { resolvesCondition: string | null }, actor: unknown = null): Promise<void> {
  const id = missing.resolvesCondition?.startsWith('decider:') ? missing.resolvesCondition.slice(8) : null;
  if (!id) return;
  const r = await repickDecider(db, tenantId, id, actor);
  if (r.userId || r.why === 'la decisione è già chiusa') return;
  const [t] = await db.select().from(tasks).where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, id)));
  if (!t) return;
  const parties = await rawParties(db, tenantId, t);
  for (const [k, v] of completerOf(actor)) if (!parties.has(k)) parties.set(k, v);
  await openDeciderMissing(db, tenantId, { id: t.id, title: t.title, category: t.category, systemId: t.systemId }, { ...r, userId: null }, {
    roles: t.deciderRoles?.length ? t.deciderRoles : r.roles?.length ? r.roles : ['caio'],
    parties,
    what: t.title,
  });
}

registerCompletionHooks(DECIDER_MISSING, { after: (ctx, task) => resolveDeciderMissing(ctx.db, ctx.tenantId, task, ctx.actor) });
