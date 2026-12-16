/**
 * Ricalcolo degli incarichi dopo la disattivazione di una persona (osservazione del revisore su /users/:id/disable,
 * T-191): una persona disattivata non approva, non decide e non esegue nulla.
 * - Sorveglianza umana: incarichi di revisione chiusi oggi (il punto mostra «manca un revisore attivo» e non conta come
 *   operante), attività del presidio riassegnate, approvatori ricalcolati.
 * - Verifiche indipendenti: piani, verifiche (passano a un altro auditor indipendente), rilievi, azioni dei rilievi.
 * - Tutti gli altri presìdi (registro, workflow, incidenti, fornitori, azioni, …): le attività aperte ancora intestate
 *   alla persona si SEGNALANO (fatto `assignee_inactive` sull'attività e avviso al CAIO); così pure le azioni, gli
 *   incidenti, i fornitori e gli impieghi di cui risponde. Una voce di registro riassume il seguito.
 * Un presidio spento alla disattivazione si ricalcola quando torna attivo (`recomputeAfterModuleActivation`), oltre che
 * ogni giorno nel giro delle scadenze. Alla RIATTIVAZIONE della persona (T-194) le attività ancora sue e segnalate
 * «manca chi può farlo» le tornano subito e le verifiche sospese riprendono (T-193); incarichi chiusi e attività già
 * riassegnate restano a chi li ha ora.
 */
import { sql } from 'drizzle-orm';
import type { Principal } from '../auth/types.js';
import type { Executor, Tx } from '../db/client.js';
import { recordEvent } from '../audit/audit.js';
import { runItem, type Isolator } from '../jobs/isolate.js';
import { enqueueNotification } from '../notifications/index.js';

export const INACTIVE_FACT = 'assignee_inactive';
export const MISSING_LABEL = 'Manca chi può farlo';
const GENERIC_NEED = 'riattivare la persona o affidare l’attività a un’altra persona ammessa';

/** Chi governa il seguito: i CAIO attivi; se non ce ne sono, il vertice. */
export async function governorsOf(db: Executor, tenantId: string): Promise<string[]> {
  const rows = (await db.execute(sql`select id, role from users where tenant_id = ${tenantId} and active and role in ('caio','board') order by name, id`)).rows as { id: string; role: string }[];
  const caio = rows.filter((r) => r.role === 'caio').map((r) => r.id);
  return caio.length ? caio : rows.map((r) => r.id);
}

/**
 * T-194 (sorv-0.3.1, audit-0.5.0): un'attività intestata a una persona disattivata che nessuno può prendere al suo posto
 * si dichiara apertamente «manca chi può farlo» (fatto `assignee_inactive` con che cosa serve) e chi governa
 * (CAIO, altrimenti il vertice) ne è avvisato. Mai due volte la stessa segnalazione. Ritorna true se è nuova.
 */
export async function markAssigneeMissing(db: Executor, tenantId: string, taskId: string, who: string, need: string, title?: string, why?: string): Promise<boolean> {
  const value = `${why ?? `${who} è disattivato`}. Serve: ${need}`.slice(0, 500);
  const r = await db.execute(sql`
    update tasks t set facts = coalesce(t.facts, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('label', ${MISSING_LABEL}::text, 'value', ${value}::text, 'raw', ${INACTIVE_FACT}::text))
    where t.tenant_id = ${tenantId} and t.id = ${taskId} and t.status = 'open'
      and not exists (select 1 from jsonb_array_elements(coalesce(t.facts, '[]'::jsonb)) f where f->>'raw' = ${INACTIVE_FACT}::text)
    returning t.id`);
  if (!r.rows.length) return false;
  const gov = await governorsOf(db, tenantId);
  if (gov.length) {
    await enqueueNotification(db, tenantId, {
      userIds: gov,
      event: 'task.assignee_missing',
      title: `Manca chi può farlo${title ? `: «${title}»` : ''}. ${value}`.slice(0, 300),
      link: { kind: 'task', id: taskId },
    });
  }
  return true;
}

/** Il fatto «manca chi può farlo» di un'attività, se c'è. */
export const missingOf = (facts: { label: string; value: string; raw?: string }[] | null | undefined) => (facts ?? []).find((f) => f.raw === INACTIVE_FACT) ?? null;

/**
 * T-194: alla riattivazione di una persona, le attività ancora intestate a lei e segnalate «manca chi può farlo» le
 * tornano subito (il fatto si toglie, la persona è avvisata). Le attività già riassegnate restano a chi le ha ora.
 */
export async function restoreFlaggedTasks(tx: Tx, tenantId: string, userId: string): Promise<number> {
  // T-206: una decisione del punto unico torna solo se la persona è ancora ammessa dalla regola iniziale (come
  // `decisionHandoffCheck`); altrimenti si risceglie con la stessa funzione, e senza nessuno resta «manca chi può farlo»
  const { admittedDecider, pickTaskDecider } = await import('./policy.js');
  const cats = await decisionCategories();
  const mine = (
    await tx.execute(sql`select ${DEC_COLS} from tasks t where t.tenant_id = ${tenantId} and t.status = 'open' and t.assignee_id = ${userId}
      and t.category = any(string_to_array(${cats.join(',')}::text, ','))
      and exists (select 1 from jsonb_array_elements(coalesce(t.facts, '[]'::jsonb)) f where f->>'raw' = ${INACTIVE_FACT}::text)`)
  ).rows as DecRow[];
  for (const t of mine) {
    const a = await admittedDecider(tx, tenantId, t, userId);
    if (a.ok) continue;
    const pick = await pickTaskDecider(tx, tenantId, t);
    const to = pick.userId && pick.userId !== userId ? pick.userId : null;
    await tx.execute(sql`update tasks set assignee_id = ${to} where tenant_id = ${tenantId} and id = ${t.id} and status = 'open'`);
    await recordEvent(tx, null, tenantId, {
      action: 'task.not_returned',
      entityType: 'task',
      entityId: t.id,
      systemId: t.systemId,
      summary: `«${t.title}»: alla riattivazione non torna a chi l’aveva (${a.why})${to ? ', passa a un’altra persona ammessa' : ', manca chi può decidere'}`.slice(0, 1000),
      rationale: null,
      before: { assigneeId: userId },
      after: { assigneeId: to, taskId: t.id },
    });
    if (to) {
      await tx.execute(sql`update tasks t set facts = coalesce((select jsonb_agg(f) from jsonb_array_elements(t.facts) f where f->>'raw' is distinct from ${INACTIVE_FACT}::text), '[]'::jsonb) where t.tenant_id = ${tenantId} and t.id = ${t.id}`);
      await enqueueNotification(tx, tenantId, {
        userIds: [to],
        event: 'task.assigned',
        title: `Hai una decisione: ${t.title}`.slice(0, 300),
        link: { kind: 'task', id: t.id },
        body: `Ti arriva perché chi la aveva è stato riattivato ma la regola iniziale non lo ammette più (${a.why}): la decisione passa a te.`,
      });
    }
  }
  const r = await tx.execute(sql`
    update tasks t set facts = coalesce((select jsonb_agg(f) from jsonb_array_elements(t.facts) f where f->>'raw' is distinct from ${INACTIVE_FACT}::text), '[]'::jsonb)
    where t.tenant_id = ${tenantId} and t.status = 'open' and t.assignee_id = ${userId}
      and exists (select 1 from jsonb_array_elements(coalesce(t.facts, '[]'::jsonb)) f where f->>'raw' = ${INACTIVE_FACT}::text)
    returning t.id, t.title`);
  const rows = r.rows as { id: string; title: string }[];
  if (rows.length) {
    await enqueueNotification(tx, tenantId, {
      userIds: [userId],
      event: 'task.assigned',
      title: rows.length === 1 ? `Sei di nuovo attivo: ti torna l’attività «${rows[0].title}»` : `Sei di nuovo attivo: ti tornano ${rows.length} attività`,
      link: rows.length === 1 ? { kind: 'task', id: rows[0].id } : null,
    });
  }
  return rows.length;
}

/* ------------------------------------------------ T-197/T-200: passaggi di mano e restituzione alla riattivazione */

export type HandoffTask = { id: string; module: string; category: string; assigneeId: string | null; subjectId: string | null; systemId: string | null; title: string };
/** Esito del controllo di un presidio: la persona è ancora ammessa? `apply` riporta anche i campi del dominio. */
export type HandoffCheck = { ok: boolean; why: string; apply?: () => Promise<void> };
type Checker = (tx: Tx, actor: Principal | null, tenantId: string, t: HandoffTask, userId: string) => Promise<HandoffCheck>;
/** Passaggio di un CAMPO di un oggetto (es. responsabile o verificatore di un'azione), non di un'attività. */
export type FieldHandoff = { objectType: string; objectId: string; field: string; module: string; fromUserId: string; toUserId: string };
type FieldChecker = (tx: Tx, actor: Principal | null, tenantId: string, h: FieldHandoff) => Promise<HandoffCheck & { label?: string }>;
const CHECKERS = new Map<string, Checker>();

const FIELD_CHECKERS = new Map<string, FieldChecker>();
/** Ogni presidio che riassegna le attività alla disattivazione registra come si ricontrolla chi può riaverle. */
export function registerHandoffCheck(module: string, fn: Checker) {
  CHECKERS.set(module, fn);
}
/** Come sopra, per i campi di un oggetto (chiave `tipo.campo`, es. `action.owner_id`). */
export function registerFieldHandoffCheck(key: string, fn: FieldChecker) {
  FIELD_CHECKERS.set(key, fn);
}

/**
 * Registra il passaggio di mano di un'attività aperta tolta a una persona DISATTIVATA (solo allora: gli altri
 * passaggi — nuovo capo della verifica, ricalcoli del giorno — non si restituiscono). `subjectRef`: l'oggetto PRECISO
 * dell'attività (la richiesta di prove, il rilievo, il coinvolgimento…), mai un contenitore come la verifica (T-200).
 */
export async function recordHandoff(db: Executor, tenantId: string, t: { id: string; module: string; category: string; assigneeId: string | null }, to: string, subjectRef?: string | null) {
  if (!t.assigneeId || t.assigneeId === to) return;
  await db.execute(sql`
    insert into task_handoffs (tenant_id, task_id, module, category, from_user_id, to_user_id, subject_ref)
    select ${tenantId}, ${t.id}, ${t.module}, ${t.category}, ${t.assigneeId}, ${to}, ${subjectRef ?? null}
    where exists (select 1 from users u where u.tenant_id = ${tenantId} and u.id = ${t.assigneeId} and not u.active)`);
}

/** T-200: passaggio di un campo di un oggetto (responsabile o verificatore di un'azione dei rilievi). */
export async function recordFieldHandoff(db: Executor, tenantId: string, h: FieldHandoff) {
  if (!h.fromUserId || h.fromUserId === h.toUserId) return;
  await db.execute(sql`
    insert into task_handoffs (tenant_id, task_id, module, category, from_user_id, to_user_id, subject_ref, object_type, field)
    select ${tenantId}, null, ${h.module}, ${`${h.objectType}.${h.field}`}, ${h.fromUserId}, ${h.toUserId}, ${h.objectId}, ${h.objectType}, ${h.field}
    where exists (select 1 from users u where u.tenant_id = ${tenantId} and u.id = ${h.fromUserId} and not u.active)`);
}

type HRow = {
  id: string; taskId: string | null; toUserId: string; subjectRef: string | null; objectType: string | null; field: string | null; createdAt: Date; module: string; category: string;
  status: string | null; assigneeId: string | null; subjectId: string | null; systemId: string | null; title: string | null; toName: string | null; toActive: boolean;
};

/**
 * T-197/T-200: alla riattivazione tornano alla persona, UNA PER UNA, le attività (e i campi) che le erano stati tolti
 * alla disattivazione, se: l'attività è ancora aperta e ancora del sostituto; il sostituto non ci ha lavorato — un suo
 * atto registrato su QUELLA attività o sul suo oggetto preciso (la singola richiesta di prove, il singolo rilievo),
 * mai su un contenitore come la verifica; la persona è ancora ammessa (punto unico e regole del presidio: chi nel
 * frattempo è entrato in conflitto non la riceve). Le attività decise o completate restano come sono. Nessun doppione:
 * si sposta l'attività esistente. Ogni passaggio si chiude «restituita» o «resta al sostituto» con il motivo. Se il
 * sostituto è a sua volta disattivato, l'attività torna comunque (se ammessa): il sostituto non può più farla.
 */
export async function returnHandoffs(tx: Tx, actor: Principal | null, tenantId: string, userId: string): Promise<{ returned: number; kept: number }> {
  const rows = (
    await tx.execute(sql`
      select h.id, h.task_id as "taskId", h.to_user_id as "toUserId", h.subject_ref as "subjectRef", h.object_type as "objectType", h.field,
             h.created_at as "createdAt", h.module, h.category,
             t.status, t.assignee_id as "assigneeId", t.subject_id as "subjectId", t.system_id as "systemId", t.title,
             tu.name as "toName", tu.active as "toActive"
      from task_handoffs h
      left join tasks t on t.tenant_id = h.tenant_id and t.id = h.task_id
      join users tu on tu.tenant_id = h.tenant_id and tu.id = h.to_user_id
      where h.tenant_id = ${tenantId} and h.from_user_id = ${userId} and h.status = 'open'
      order by h.created_at desc, h.id`)
  ).rows as HRow[];
  const seen = new Set<string>();
  const back: { id: string | null; title: string; to: string }[] = [];
  let kept = 0;
  const close = async (id: string, status: 'returned' | 'kept', note: string) => {
    await tx.execute(sql`update task_handoffs set status = ${status}, resolved_at = now(), resolution_note = ${note.slice(0, 500)} where tenant_id = ${tenantId} and id = ${id} and status = 'open'`);
  };
  const keep = async (h: HRow, note: string) => {
    await close(h.id, 'kept', note);
    kept++;
  };
  /** Un atto del sostituto, dopo il passaggio, su questa attività o sul suo oggetto preciso (mai sul contenitore). */
  const workedOn = async (h: { toUserId: string; createdAt: Date }, ids: string[]) =>
    (
      await tx.execute(sql`
        select 1 from audit_events ev
        where ev.tenant_id = ${tenantId} and ev.actor_id = ${h.toUserId} and ev.occurred_at > ${h.createdAt}
          and (ev.entity_id = any(string_to_array(${ids.join(',')}::text, ',')::uuid[])
               or ev.after->>'taskId' = any(string_to_array(${ids.join(',')}::text, ','))
               or ev.after->>'requestId' = any(string_to_array(${ids.join(',')}::text, ','))
               or ev.after->>'actionId' = any(string_to_array(${ids.join(',')}::text, ',')))
        limit 1`)
    ).rows.length > 0;
  for (const h of rows) {
    const key = h.taskId ?? `${h.objectType}:${h.subjectRef}:${h.field}`;
    if (seen.has(key)) {
      await keep(h, 'Passaggio superato da uno più recente dello stesso oggetto');
      continue;
    }
    seen.add(key);
    if (!h.taskId) {
      // campo di un oggetto (T-200: responsabile o verificatore di un'azione dei rilievi)
      const fh: FieldHandoff = { objectType: h.objectType!, objectId: h.subjectRef!, field: h.field!, module: h.module, fromUserId: userId, toUserId: h.toUserId };
      if (await workedOn(h, [fh.objectId])) {
        await keep(h, `${h.toName ?? 'Il sostituto'} ci ha già lavorato: resta a lui`);
        continue;
      }
      const chk = FIELD_CHECKERS.get(`${fh.objectType}.${fh.field}`);
      const res = chk ? await chk(tx, actor, tenantId, fh) : { ok: false, why: 'il presidio non prevede la restituzione' };
      if (!res.ok) {
        await keep(h, `Non torna: ${res.why}`);
        continue;
      }
      if (res.apply) await res.apply();
      await close(h.id, 'returned', `Torna a chi l’aveva: ${h.toName ?? 'il sostituto'} non ci aveva ancora lavorato`);
      back.push({ id: null, title: res.label ?? `${fh.objectType} ${fh.field}`, to: h.toUserId });
      continue;
    }
    if (h.status !== 'open') {
      await keep(h, `L’attività è già stata ${h.status === 'done' ? 'completata o decisa' : 'chiusa'}: resta com’è`);
      continue;
    }
    // T-200: il sostituto a sua volta disattivato — l'attività è passata di mano in mano (A → B → C): si segue la
    // catena dei passaggi aperti della stessa attività fino a chi la tiene ora
    const hops: { id: string; toUserId: string; createdAt: Date }[] = [{ id: h.id, toUserId: h.toUserId, createdAt: h.createdAt }];
    if (h.assigneeId !== h.toUserId) {
      let cur = h.toUserId;
      let since = h.createdAt;
      for (let i = 0; i < 10 && cur !== h.assigneeId; i++) {
        const [nx] = (
          await tx.execute(sql`select id, to_user_id as "toUserId", created_at as "createdAt" from task_handoffs
                               where tenant_id = ${tenantId} and task_id = ${h.taskId} and from_user_id = ${cur} and status = 'open' and created_at >= ${since}
                               order by created_at, id limit 1`)
        ).rows as { id: string; toUserId: string; createdAt: Date }[];
        if (!nx) break;
        hops.push(nx);
        cur = nx.toUserId;
        since = nx.createdAt;
      }
      if (cur !== h.assigneeId) {
        await keep(h, 'L’attività è già passata ad altri: resta a chi l’ha ora');
        continue;
      }
    }
    // T-200: solo l'attività e il suo oggetto preciso (subject_ref), mai il contenitore (es. la verifica)
    const ids = [h.taskId, h.subjectRef].filter((x): x is string => !!x);
    let worked: string | null = null;
    for (const hop of hops) if (await workedOn(hop, ids)) worked = hop.toUserId;
    if (worked) {
      await keep(h, `${worked === h.toUserId ? (h.toName ?? 'Il sostituto') : 'Chi l’ha ricevuta dopo'} ci ha già lavorato: l’attività resta a chi l’ha ora`);
      continue;
    }
    const t: HandoffTask = { id: h.taskId, module: h.module, category: h.category, assigneeId: h.assigneeId, subjectId: h.subjectId, systemId: h.systemId, title: h.title ?? '' };
    const chk = (await decisionCategories()).includes(h.category) ? decisionHandoffCheck : CHECKERS.get(h.module);
    const res: HandoffCheck = chk ? await chk(tx, actor, tenantId, t, userId) : { ok: false, why: 'Il presidio non prevede la restituzione' };
    if (!res.ok) {
      await keep(h, `Non torna: ${res.why}`);
      continue;
    }
    await tx.execute(sql`update tasks set assignee_id = ${userId} where tenant_id = ${tenantId} and id = ${h.taskId} and status = 'open'`);
    if (res.apply) await res.apply();
    await close(h.id, 'returned', `Torna a chi l’aveva: ${h.toName ?? 'il sostituto'} non ci aveva ancora lavorato`);
    for (const hop of hops.slice(1)) await close(hop.id, 'kept', 'L’attività è tornata alla prima persona, riattivata');
    back.push({ id: h.taskId, title: h.title ?? '', to: h.assigneeId ?? h.toUserId });
  }
  if (back.length) {
    const taskIds = back.map((b) => b.id).filter((x): x is string => !!x);
    await recordEvent(tx, actor, tenantId, {
      action: 'user.tasks_returned',
      entityType: 'user',
      entityId: userId,
      systemId: null,
      summary: `Riattivazione: ${back.length === 1 ? `torna «${back[0].title}»` : `tornano ${back.length} attività e incarichi`} a chi li aveva prima della disattivazione (i sostituti non ci avevano lavorato)`,
      rationale: null,
      before: null,
      after: { taskIds, fields: back.length - taskIds.length, kept },
    });
    await enqueueNotification(tx, tenantId, {
      userIds: [userId],
      event: 'task.assigned',
      title: back.length === 1 ? `Sei di nuovo attivo: ti torna «${back[0].title}»` : `Sei di nuovo attivo: ti tornano ${back.length} attività e incarichi`,
      link: back.length === 1 && back[0].id ? { kind: 'task', id: back[0].id } : null,
    });
    for (const to of new Set(back.map((b) => b.to))) {
      const mine = back.filter((b) => b.to === to);
      await enqueueNotification(tx, tenantId, {
        userIds: [to],
        event: 'task.returned',
        title: (mine.length === 1 ? `«${mine[0].title}» torna a chi l’aveva: non è più tuo` : `${mine.length} attività e incarichi tornano a chi li aveva: non sono più tuoi`).slice(0, 300),
        // audit-0.10.2: con una sola attività il collegamento porta al suo dettaglio (chi la riceveva ora la vede in sola lettura o 404)
        link: mine.length === 1 && mine[0].id ? { kind: 'task', id: mine[0].id } : null,
        // giro 18 (voce 11): testo pronto per chi la riceveva
        body:
          mine.length === 1
            ? 'La persona che l’aveva è stata riattivata e tu non ci avevi ancora lavorato: torna a lei. Non devi fare nulla.'
            : `Le persone che le avevano sono state riattivate e tu non ci avevi ancora lavorato: tornano a loro. Non devi fare nulla. Sono: ${mine.map((m) => `«${m.title}»`).join(', ')}.`,
      });
    }
  }
  return { returned: back.length, kept };
}

/**
 * T-193 (auth): un amministratore che disattiva chi conduce o controlla (verifiche aperte, verifica delle azioni,
 * verifica anticipata, revisione delle decisioni) su impieghi di cui l'amministratore stesso risponde o è parte
 * verificata è in conflitto di interessi. Non si blocca: l'evento si marca e il vertice è avvisato.
 */
export async function deactivationConflicts(db: Executor, tenantId: string, adminId: string, targetId: string): Promise<{ systemId: string; code: string; name: string; why: string[] }[]> {
  const rows = (
    await db.execute(sql`
      with mine as (
        select s.id from ai_systems s where s.tenant_id = ${tenantId} and s.owner_id = ${adminId}
        union
        select e.system_id from audit_engagements e
          join audit_findings f on f.tenant_id = e.tenant_id and f.engagement_id = e.id
          join actions a on a.tenant_id = f.tenant_id and a.id = f.id
          where e.tenant_id = ${tenantId} and e.status not in ('closed','cancelled') and a.owner_id = ${adminId}
            and a.status in ('awaiting_decision','open','declared_done','under_review')
        union
        select e.system_id from audit_engagements e
          join audit_evidence_requests r on r.tenant_id = e.tenant_id and r.engagement_id = e.id
          where e.tenant_id = ${tenantId} and e.status not in ('closed','cancelled') and r.status = 'open' and r.assignee_id = ${adminId}
      ),
      ctl as (
        select e.system_id, 'conduce o è nella squadra della verifica ' || e.code as why from audit_engagements e
          where e.tenant_id = ${tenantId} and e.status not in ('closed','cancelled')
            and (e.lead_auditor_id = ${targetId} or exists (select 1 from audit_engagement_members m where m.tenant_id = e.tenant_id and m.engagement_id = e.id and m.user_id = ${targetId}))
        union all
        select a.system_id, 'verifica la chiusura dell’azione ' || a.code from actions a
          where a.tenant_id = ${tenantId} and a.verifier_id = ${targetId} and a.system_id is not null and a.status in ('open','declared_done','under_review')
        union all
        select a.system_id, 'conduce la verifica anticipata ' || a.code from actions a
          where a.tenant_id = ${tenantId} and a.owner_id = ${targetId} and a.system_id is not null and a.duty_kind = 'early_verification' and a.status in ('open','declared_done')
        union all
        select p.system_id, 'esamina le decisioni «' || p.name || '»' from oversight_assignments o join decision_points p on p.tenant_id = o.tenant_id and p.id = o.decision_point_id
          where o.tenant_id = ${tenantId} and o.user_id = ${targetId} and (o.valid_until is null or o.valid_until > current_date)
      )
      select s.id as "systemId", s.code, s.name, array_agg(distinct ctl.why order by ctl.why) as why
      from ctl join mine on mine.id = ctl.system_id join ai_systems s on s.id = ctl.system_id and s.tenant_id = ${tenantId}
      group by s.id, s.code, s.name order by s.code`)
  ).rows as { systemId: string; code: string; name: string; why: string[] }[];
  return rows;
}

type Summary = { tasks: number; actions: number; incidents: number; vendors: number; systems: number };

/** Segnala (non riassegna) ciò che resta intestato a persone disattivate nei presìdi attivi. */
type DecRow = { id: string; module: string | null; category: string; kind: string; assigneeId: string | null; subjectType: string | null; subjectId: string | null; resolvesCondition: string | null; assessedBy: string | null; requestedBy: string | null; systemId: string | null; evidenceId: string | null; deciderRoles: string[] | null; title: string };
const DEC_COLS = sql`t.id, t.module, t.category, t.kind::text as kind, t.assignee_id as "assigneeId", t.subject_type as "subjectType", t.subject_id as "subjectId",
  t.resolves_condition as "resolvesCondition", t.assessed_by as "assessedBy", t.requested_by as "requestedBy", t.system_id as "systemId",
  t.evidence_id as "evidenceId", t.decider_roles as "deciderRoles", t.title`;

/** Le categorie del punto unico (`DECISION_RULES`): nessun elenco parallelo qui. */
async function decisionCategories(): Promise<string[]> {
  return Object.keys((await import('./policy.js')).DECISION_RULES);
}

/** Carica i presìdi che registrano le decadenze (senza cicli all'avvio). */
async function loadLapseHandlers() {
  await Promise.all([import('../incidents/service.js'), import('../incidents/obligation-service.js'), import('../actions/service.js'), import('../vendors/disputes.js')]);
}

/**
 * T-205/T-206: attività di decisione delle categorie del punto unico ancora intestate a una persona disattivata: si
 * riassegnano con la STESSA funzione della scelta iniziale (`pickTaskDecider`: stesse parti in causa, stessi ruoli
 * fissati alla nascita, mai sotto quel livello), con il passaggio registrato. Nessuno ammesso → restano segnalate
 * («manca chi può farlo») e, con termini in ore, la proposta decade subito; le altre decadono al giro quotidiano.
 */
async function reassignDecisionTasks(tx: Tx, actor: Principal | null, tenantId: string, mods: Set<string>, iso?: Isolator): Promise<number> {
  const { pickTaskDecider } = await import('./policy.js');
  const cats = await decisionCategories();
  const live = [...mods];
  const rows = (
    await tx.execute(sql`
      select ${DEC_COLS}, u.name as "fromName"
      from tasks t join users u on u.tenant_id = t.tenant_id and u.id = t.assignee_id
      where t.tenant_id = ${tenantId} and t.status = 'open' and t.kind in ('decision','review') and not u.active
        and t.category = any(string_to_array(${cats.join(',')}::text, ','))
        and (t.module is null or t.module = any(string_to_array(${live.join(',')}::text, ',')))
      order by t.created_at, t.id`)
  ).rows as (DecRow & { fromName: string })[];
  let n = 0;
  // T-208: ogni attività nel suo punto di salvataggio (nel giro quotidiano)
  for (const t of rows) if (await runItem(iso, { job: 'assignments.reassign', entityType: 'task', entityId: t.id, category: t.category, label: (t as { title?: string }).title ?? null }, async () => {
    const pick = await pickTaskDecider(tx, tenantId, t);
    const to = pick.userId;
    if (!to) {
      await loadLapseHandlers();
      const { lapseIfNoDecider } = await import('./lapse.js');
      const [full] = await tx.select().from((await import('../db/schema.js')).tasks).where(sql`id = ${t.id}`);
      // con termini in ore la proposta decade subito (vale ciò che c'era prima); le altre restano segnalate
      return !!(full && (await lapseIfNoDecider({ db: tx, tenantId, actor }, { ...full, assigneeId: null }, `${t.fromName} è disattivato e nessun altro è ammesso dalla regola iniziale: ${pick.why ?? ''}`)));
    }
    if (to === t.assigneeId) return false;
    // oggetto preciso: l'id dopo «categoria:» nella condizione risolta (revisione, misura, rinvio…), altrimenti il soggetto
    const ref = /:([0-9a-f-]{36})$/i.exec(t.resolvesCondition ?? '')?.[1] ?? t.subjectId;
    await recordHandoff(tx, tenantId, { id: t.id, module: t.module ?? 'decisions', category: t.category, assigneeId: t.assigneeId }, to, ref);
    await tx.execute(sql`update tasks set assignee_id = ${to} where tenant_id = ${tenantId} and id = ${t.id} and status = 'open'`);
    await recordEvent(tx, actor, tenantId, {
      action: 'task.reassigned_after_deactivation',
      entityType: 'task',
      entityId: t.id,
      systemId: t.systemId,
      summary: `«${t.title}»: ${t.fromName} è disattivato, la decisione passa a un’altra persona ammessa dalla stessa regola (torna alla riattivazione se ancora ammessa)`.slice(0, 1000),
      rationale: null,
      before: { assigneeId: t.assigneeId },
      after: { assigneeId: to, taskId: t.id, roles: pick.roles ?? null, mode: pick.mode },
    });
    await enqueueNotification(tx, tenantId, {
      userIds: [to],
      event: 'task.assigned',
      title: `Hai una decisione: ${t.title}`.slice(0, 300),
      link: { kind: 'task', id: t.id },
      // giro 18 (voce 11): perché arriva a te, in parole semplici
      body: `Ti arriva perché ${t.fromName} è stato disattivato: la decisione passa a te secondo la stessa regola con cui era stata assegnata. Se ${t.fromName} viene riattivato e tu non ci hai ancora lavorato, torna a lui.`,
    });
    return true;
  })) n++;
  return n;
}

/** T-205/T-206: alla riattivazione una decisione torna solo se la persona è ammessa dalla stessa regola della scelta iniziale. */
async function decisionHandoffCheck(tx: Tx, _actor: Principal | null, tenantId: string, t: HandoffTask, userId: string): Promise<HandoffCheck> {
  const { admittedDecider } = await import('./policy.js');
  const [row] = (await tx.execute(sql`select ${DEC_COLS} from tasks t where t.tenant_id = ${tenantId} and t.id = ${t.id}`)).rows as DecRow[];
  if (!row) return { ok: false, why: 'attività non trovata' };
  const a = await admittedDecider(tx, tenantId, row, userId);
  return a.ok ? { ok: true, why: 'ancora ammessa dalla regola iniziale' } : { ok: false, why: `nel frattempo ${a.why}` };
}

async function flagLeftovers(tx: Tx, tenantId: string, mods: Set<string>): Promise<Summary> {
  const live = [...mods];
  // attività aperte ancora intestate a persone disattivate (solo dei presìdi attivi; quelle senza presidio sempre):
  // T-194, «manca chi può farlo» con che cosa serve (i presìdi che sanno ricalcolare hanno già scritto il loro fatto)
  const flagged = await tx.execute(sql`
    update tasks t set facts = coalesce(t.facts, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'label', ${MISSING_LABEL}::text, 'value', u.name || ' è disattivato. Serve: ' || ${GENERIC_NEED}::text, 'raw', ${INACTIVE_FACT}::text))
    from users u
    where t.tenant_id = ${tenantId} and t.status = 'open' and u.id = t.assignee_id and u.tenant_id = t.tenant_id and not u.active
      and (t.module is null or t.module = any(string_to_array(${live.join(',')}::text, ',')))
      and not exists (select 1 from jsonb_array_elements(coalesce(t.facts, '[]'::jsonb)) f where f->>'raw' = ${INACTIVE_FACT}::text)
    returning t.id`);
  const count = async (q: ReturnType<typeof sql>) => Number(((await tx.execute(q)).rows[0] as { n: number | string }).n);
  const actions = await count(sql`
    select count(*)::int as n from actions a join users u on u.tenant_id = a.tenant_id and (u.id = a.owner_id or u.id = a.verifier_id)
    where a.tenant_id = ${tenantId} and not u.active and a.status in ('open','declared_done','awaiting_decision','under_review')`);
  const incidents = mods.has('incidents')
    ? await count(sql`
        select count(*)::int as n from incidents i join users u on u.tenant_id = i.tenant_id and u.id = i.incident_manager_id
        where i.tenant_id = ${tenantId} and not u.active and i.status not in ('closed','not_an_incident')`)
    : 0;
  const vendors = mods.has('vendors')
    ? await count(sql`
        select count(*)::int as n from vendors v join users u on u.tenant_id = v.tenant_id and u.id = v.relationship_owner_id
        where v.tenant_id = ${tenantId} and not u.active and v.status in ('candidate','active','exiting')`)
    : 0;
  const systems = await count(sql`
    select count(*)::int as n from ai_systems s join users u on u.tenant_id = s.tenant_id and u.id = s.owner_id
    where s.tenant_id = ${tenantId} and not u.active and s.lifecycle_status <> 'retired'`);
  return { tasks: flagged.rows.length, actions, incidents, vendors, systems };
}

/**
 * Il ricalcolo. `only`: limita ai presìdi indicati (riattivazione di un presidio). Ritorna il numero di cambi
 * (riassegnazioni, incarichi chiusi, attività segnalate).
 */
/**
 * audit-0.7.0: le assegnazioni AUTOMATICHE del server (ricalcoli dopo disattivazione, riattivazione, presidio riacceso)
 * portano il marcatore `app.auto_assign`, che la rete del database (SoD-AUD-7) riconosce. Le scelte fatte da una persona
 * passano sempre dalla regola della squadra.
 */
export async function markAutomatic(tx: Executor) {
  await tx.execute(sql`select set_config('app.auto_assign', 'on', true)`);
}

export async function recomputeAssignmentsAfterDisable(tx: Tx, actor: Principal | null, o: { only?: string[]; tenantId?: string; reason?: string; iso?: Isolator } = {}): Promise<number> {
  const tenantId = o.tenantId ?? actor!.tenantId;
  await markAutomatic(tx);
  const { activeModules } = await import('./modules.js');
  const active = await activeModules(tx, tenantId);
  const mods = o.only ? new Set(o.only.filter((m) => active.has(m))) : active;
  const inactive = Number(((await tx.execute(sql`select count(*)::int as n from users where tenant_id = ${tenantId} and not active`)).rows[0] as { n: number }).n);
  if (!inactive) return 0;
  let n = 0;
  // T-208: nel giro quotidiano ogni ricalcolo di presidio è isolato (un errore non ferma gli altri)
  const part = async (job: string, fn: () => Promise<number>) => (await runItem(o.iso, { job, entityType: 'tenant', entityId: tenantId }, fn)) ?? 0;
  if (mods.has('oversight')) {
    const { recomputeOversightAfterDisable } = await import('../oversight/service.js');
    n += await part('assignments.oversight', () => recomputeOversightAfterDisable({ db: tx, tenantId, actor }));
  }
  if (mods.has('assurance')) {
    const { recomputeAssuranceAssignees } = await import('../assurance/service.js');
    n += await part('assignments.assurance', () => recomputeAssuranceAssignees({ db: tx, tenantId, actor }));
  }
  // T-205: le decisioni che riducono la tutela intestate a persone disattivate si riassegnano dal punto unico (con il
  // passaggio registrato: tornano alla riattivazione se la persona è ancora ammessa); nessuno ammesso → restano segnalate
  n += await reassignDecisionTasks(tx, actor, tenantId, o.only ? mods : active, o.iso);
  const s = await flagLeftovers(tx, tenantId, o.only ? mods : active);
  n += s.tasks;
  const total = s.tasks + s.actions + s.incidents + s.vendors + s.systems;
  // nel giro quotidiano si scrive solo se c'è qualcosa di nuovo da segnalare (niente voci ripetute ogni giorno)
  if (total && (s.tasks || o.reason !== 'daily')) {
    const parts = [
      s.tasks ? `${s.tasks} attività segnalate` : '',
      s.actions ? `${s.actions} azioni con responsabile o verificatore disattivato` : '',
      s.incidents ? `${s.incidents} incidenti con gestore disattivato` : '',
      s.vendors ? `${s.vendors} fornitori con referente disattivato` : '',
      s.systems ? `${s.systems} impieghi con responsabile disattivato` : '',
    ].filter(Boolean);
    await recordEvent(tx, actor, tenantId, {
      action: 'user.deactivation_followup',
      entityType: 'tenant',
      entityId: tenantId,
      systemId: null,
      summary: `Seguito delle persone disattivate${o.reason ? ` (${o.reason})` : ''}: ${parts.join('; ')}. Vanno affidati a un’altra persona.`,
      rationale: null,
      before: null,
      after: { ...s, modules: [...(o.only ? mods : active)] },
    });
    {
      // T-194: al CAIO; se non c'è, al vertice
      const gov = await governorsOf(tx, tenantId);
      if (gov.length) {
        await enqueueNotification(tx, tenantId, {
          userIds: gov,
          event: 'user.deactivation_followup',
          title: `Persone disattivate: ${parts.join('; ')}. Affidali a un’altra persona.`.slice(0, 300),
          link: null,
        });
      }
    }
  }
  return n;
}

/**
 * T-193/T-194: alla riattivazione di una persona — le attività ancora sue e segnalate le tornano (il fatto si toglie);
 * T-197: tornano anche le attività che le erano state tolte e su cui il sostituto non ha lavorato (`returnHandoffs`);
 * le approvazioni della sorveglianza si ricalcolano (può tornare un approvatore ammesso); le verifiche sospese
 * riprendono se ora c'è chi le conduce. Ritorna le attività restituite e gli altri cambi.
 */
export async function recomputeAfterReactivation(tx: Tx, actor: Principal | null, userId: string): Promise<{ tasks: number; changes: number }> {
  const tenantId = actor!.tenantId;
  await markAutomatic(tx);
  const tasks0 = await restoreFlaggedTasks(tx, tenantId, userId);
  const { activeModules } = await import('./modules.js');
  const active = await activeModules(tx, tenantId);
  // T-197: i presìdi registrano come ricontrollare chi può riavere un'attività (caricati qui, senza cicli all'avvio)
  if (active.has('oversight')) await import('../oversight/service.js');
  if (active.has('assurance')) await import('../assurance/service.js');
  const h = await returnHandoffs(tx, actor, tenantId, userId);
  const tasks = tasks0 + h.returned;
  let changes = 0;
  if (active.has('oversight')) {
    const { recomputeApprovers } = await import('../oversight/service.js');
    changes += await recomputeApprovers({ db: tx, tenantId, actor });
  }
  if (active.has('assurance')) {
    const { recomputeAssuranceAssignees } = await import('../assurance/service.js');
    changes += await recomputeAssuranceAssignees({ db: tx, tenantId, actor });
  }
  return { tasks, changes };
}

/** T-191: alla riattivazione di un presidio si rifà il ricalcolo per le persone disattivate mentre era spento. */
export async function recomputeAfterModuleActivation(tx: Tx, actor: Principal | null, tenantId: string, moduleKey: string): Promise<number> {
  return recomputeAssignmentsAfterDisable(tx, actor, { only: [moduleKey], tenantId, reason: `presidio «${moduleKey}» riattivato` });
}
