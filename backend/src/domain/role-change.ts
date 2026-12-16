/**
 * giro 18 (voce 1): CAMBIO DI RUOLO di una persona — punto unico.
 *
 * Regole (le controlla `changeRole`, la rotta aggiunge amministratore, autenticazione recente e chiusura delle sessioni):
 * - nessuno cambia il proprio ruolo (409 CANNOT_CHANGE_OWN_ROLE, nella rotta);
 * - l'ultimo CAIO attivo non si toglie (409 LAST_CAIO); l'amministratore degli accessi è un flag dell'account e il
 *   cambio di ruolo non lo tocca (l'ultimo amministratore resta tale);
 * - chi diventa auditor non può restare responsabile di impieghi in uso (SoD-AUD-6): prima si affidano ad altri
 *   (409 ROLE_CHANGE_BLOCKED, con l'elenco).
 * Effetti, come alla disattivazione ma per il solo ruolo:
 * - DECISIONI del punto unico intestate alla persona: se con il nuovo ruolo non è più ammessa (stessi ruoli fissati alla
 *   nascita dell'attività, `decider_roles`, mai ricalcolati) si risceglie con la stessa funzione (`pickTaskDecider`);
 *   nessuno ammesso → la proposta di riduzione decade (`lapseNoDecider`), le altre si segnalano «manca chi può farlo»;
 * - ALTRE ATTIVITÀ di un percorso con ruoli ammessi al passo: se il nuovo ruolo non c'è, si segnalano «manca chi può
 *   farlo» (chi governa è avvisato), come per una persona disattivata;
 * - da AUDITOR a un ruolo operativo: esce dalle squadre delle verifiche aperte (riga «tolto», con il motivo) e, se le
 *   conduceva, la verifica passa a un altro auditor indipendente o si sospende (stesse regole della disattivazione);
 * - da un ruolo operativo ad AUDITOR: gli atti già compiuti contano come coinvolgimenti (sono dedotti dagli atti
 *   registrati, `involvementsOf`, qualunque fosse il ruolo): non verificherà ciò su cui ha lavorato negli ultimi 24 mesi;
 * - approvatori della sorveglianza ricalcolati; evento `user.role_changed` con il riepilogo; la persona è avvisata.
 */
import { sql } from 'drizzle-orm';
import type { Principal } from '../auth/types.js';
import type { Tx } from '../db/client.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { AppError } from '../errors.js';
import { markAssigneeMissing, markAutomatic } from './assignments.js';

export const ROLES = ['caio', 'system_owner', 'compliance', 'security', 'procurement', 'auditor', 'hr', 'board', 'access_admin'] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_TEXT: Record<string, string> = {
  caio: 'CAIO',
  system_owner: 'responsabile d’impiego',
  compliance: 'Compliance',
  security: 'Security',
  procurement: 'Acquisti',
  auditor: 'Auditor',
  hr: 'HR',
  board: 'vertice',
  // giro 24 (T-230): gestisce solo persone, nomine e credenziali; nessun ruolo di governo
  access_admin: 'amministratore degli accessi',
};

type Target = { id: string; name: string; role: string; active: boolean };
type Row = Record<string, unknown>;
const rowsOf = <T = Row>(r: unknown) => (r as { rows: T[] }).rows;

export type RoleChangeResult = { decisionsReassigned: number; decisionsLapsed: number; tasksFlagged: number; teamsLeft: number; engagementsHandedOver: number; engagementsSuspended: number; approversRecomputed: number };

/** Controlli prima del cambio (senza scrivere nulla). */
export async function assertRoleChangeAllowed(tx: Tx, tenantId: string, u: Target, to: Role): Promise<void> {
  if (u.role === to) throw new AppError(409, 'ROLE_UNCHANGED', `${u.name} ha già il ruolo ${ROLE_TEXT[to]}`);
  if (!u.active) throw new AppError(409, 'USER_DISABLED', 'Riattiva la persona prima di cambiarle il ruolo');
  if (u.role === 'caio') {
    const others = rowsOf<{ n: number }>(await tx.execute(sql`select count(*)::int as n from users where tenant_id = ${tenantId} and active and role = 'caio' and id <> ${u.id}`))[0].n;
    if (!others) throw new AppError(409, 'LAST_CAIO', `${u.name} è l’unico CAIO attivo: prima nomina un altro CAIO, poi cambia il ruolo`);
  }
  if (to === 'auditor') {
    const owned = rowsOf<{ code: string; name: string }>(
      await tx.execute(sql`select code, name from ai_systems where tenant_id = ${tenantId} and owner_id = ${u.id} and lifecycle_status <> 'retired' order by code`),
    );
    if (owned.length) {
      throw new AppError(409, 'ROLE_CHANGE_BLOCKED', `Un auditor non può essere responsabile di impieghi (SoD-AUD-6): prima affida ad altri ${owned.map((s) => s.name).join(', ')}`, {
        systems: owned.map((s) => ({ code: s.code, name: s.name })),
      });
    }
  }
}

export async function changeRole(tx: Tx, actor: Principal, u: Target, to: Role, rationale: string): Promise<RoleChangeResult> {
  const tenantId = actor.tenantId;
  await assertRoleChangeAllowed(tx, tenantId, u, to);
  const from = u.role;
  await markAutomatic(tx);
  // giro 38 (R35-1, caso residuo): il cambio registrato dal database porta la persona che lo fa (`app.user_id`), la stessa
  // della voce della piattaforma; quella di prima si rimette subito dopo
  await tx.execute(sql`select set_config('agh.prev_user_id', coalesce(current_setting('app.user_id', true), ''), true), set_config('app.role_change', 'on', true), set_config('app.user_id', ${actor.userId}, true)`);
  await tx.execute(sql`update users set role = ${to}::user_role where tenant_id = ${tenantId} and id = ${u.id}`);
  await tx.execute(sql`select set_config('app.role_change', '', true), set_config('app.user_id', current_setting('agh.prev_user_id', true), true)`);
  const r: RoleChangeResult = { decisionsReassigned: 0, decisionsLapsed: 0, tasksFlagged: 0, teamsLeft: 0, engagementsHandedOver: 0, engagementsSuspended: 0, approversRecomputed: 0 };
  const why = `${u.name} è passato dal ruolo ${ROLE_TEXT[from] ?? from} al ruolo ${ROLE_TEXT[to]}`;

  // 1) decisioni del punto unico
  const policy = await import('./policy.js');
  const cats = Object.keys(policy.DECISION_RULES);
  const decs = rowsOf<Row & { id: string; title: string; category: string; systemId: string | null }>(
    await tx.execute(sql`
      select t.id, t.module, t.category, t.kind::text as kind, t.assignee_id as "assigneeId", t.subject_type as "subjectType", t.subject_id as "subjectId",
        t.resolves_condition as "resolvesCondition", t.assessed_by as "assessedBy", t.requested_by as "requestedBy", t.system_id as "systemId",
        t.evidence_id as "evidenceId", t.decider_roles as "deciderRoles", t.title
      from tasks t where t.tenant_id = ${tenantId} and t.status = 'open' and t.assignee_id = ${u.id}
        and t.category = any(string_to_array(${cats.join(',')}::text, ','))
      order by t.created_at, t.id`),
  );
  const handled = new Set<string>();
  for (const t of decs) {
    handled.add(t.id);
    const a = await policy.admittedDecider(tx, tenantId, t as never, u.id);
    if (a.ok) continue;
    const pick = await policy.pickTaskDecider(tx, tenantId, t as never);
    const next = pick.userId && pick.userId !== u.id ? pick.userId : null;
    if (next) {
      await tx.execute(sql`update tasks set assignee_id = ${next} where tenant_id = ${tenantId} and id = ${t.id} and status = 'open'`);
      await recordEvent(tx, actor, tenantId, {
        action: 'task.reassigned_after_role_change',
        entityType: 'task',
        entityId: t.id,
        systemId: t.systemId,
        summary: `«${t.title}»: ${why}; la decisione passa a un’altra persona ammessa dalla stessa regola`.slice(0, 1000),
        rationale: null,
        before: { assigneeId: u.id },
        after: { assigneeId: next, taskId: t.id, mode: pick.mode },
      });
      await enqueueNotification(tx, tenantId, {
        userIds: [next],
        event: 'task.assigned',
        title: `Hai una decisione: ${t.title}`.slice(0, 300),
        link: { kind: 'task', id: t.id },
        body: `Ti arriva perché ${u.name} ha cambiato ruolo e la regola con cui era stata assegnata non lo ammette più: la decisione passa a te.`,
      });
      r.decisionsReassigned++;
      continue;
    }
    const { lapseNoDecider } = await import('./lapse.js');
    await Promise.all([import('../incidents/service.js'), import('../incidents/obligation-service.js'), import('../actions/service.js'), import('../vendors/disputes.js')]);
    const { tasks } = await import('../db/schema.js');
    const [row] = await tx.select().from(tasks).where(sql`${tasks.tenantId} = ${tenantId} and ${tasks.id} = ${t.id}`);
    if (row && (await lapseNoDecider({ db: tx, tenantId, actor }, row, `${why} e nessun altro è ammesso dalla regola iniziale: ${pick.why ?? ''}`))) r.decisionsLapsed++;
    else if (await markAssigneeMissing(tx, tenantId, t.id, u.name, pick.need ?? 'una persona ammessa dalla regola iniziale', t.title, why)) r.tasksFlagged++;
  }

  // 2) altre attività aperte di un percorso: ruoli ammessi al passo
  const others = rowsOf<{ id: string; title: string; instanceId: string; stepKey: string | null }>(
    await tx.execute(sql`
      select t.id, t.title, t.workflow_instance_id as "instanceId", t.step_key as "stepKey" from tasks t
      where t.tenant_id = ${tenantId} and t.status = 'open' and t.assignee_id = ${u.id} and t.workflow_instance_id is not null`),
  ).filter((t) => !handled.has(t.id));
  if (others.length) {
    const { getInstance, loadDefinitionById } = await import('../workflow/engine.js');
    for (const t of others) {
      const inst = await getInstance(tx, tenantId, t.instanceId).catch(() => null);
      if (!inst) continue;
      const def = await loadDefinitionById(tx, tenantId, inst.definitionId);
      const step = def.steps.find((s) => s.key === t.stepKey) ?? def.steps[inst.currentStepIndex];
      const allowed = (step as { allowedRoles?: string[] } | undefined)?.allowedRoles;
      if (!allowed?.length || allowed.includes(to)) continue;
      if (await markAssigneeMissing(tx, tenantId, t.id, u.name, `una persona con ruolo ${allowed.map((x) => ROLE_TEXT[x] ?? x).join(' o ')}`, t.title, why)) r.tasksFlagged++;
    }
  }

  // 3) da auditor a un ruolo operativo: esce dalle squadre (regole della rimozione) e passa ad altri ciò che conduceva
  if (from === 'auditor' && to !== 'auditor') {
    const { loadWorld, teamIds, memberOf } = await import('../assurance/model.js');
    const au = await import('../assurance/service.js');
    const actx = { db: tx, tenantId, actor };
    let w = await loadWorld(tx, tenantId);
    for (const e of w.engagements.filter((x) => !['closed', 'cancelled'].includes(x.status))) {
      const m = memberOf(w, e, u.id);
      if (m && teamIds(w, e).includes(u.id)) {
        await tx.execute(sql`update audit_engagement_members set acceptance = 'removed', removed_by = ${actor.userId}, removed_at = now(), removal_reason = ${`Cambio di ruolo: ${why}`.slice(0, 500)} where tenant_id = ${tenantId} and id = ${m.id}`);
        for (const t of w.openTasks.filter((x) => x.resolvesCondition === `audit_team_invitation:${e.id}:${u.id}`)) await au.closeTask(actx, t.id, 'removed', 'cancelled');
        await au.engagementEvent(actx, e, 'audit.team_member_removed', `${u.name} esce dalla squadra: ${why}`, { rationale, after: { userId: u.id, removedBy: actor.userId, reason: 'role_change' } });
        r.teamsLeft++;
      }
      // T-212: in OGNI stato aperto (anche dopo il rapporto, in `follow_up`, e da sospesa): la verifica passa a un altro
      // auditor indipendente o si sospende, con l'avviso; mai resta condotta da chi non è più auditor
      if (e.leadAuditorId === u.id) {
        await au.lockEngagementRow(tx, tenantId, e.id);
        w = await loadWorld(tx, tenantId);
        const cur = w.engagements.find((x) => x.id === e.id) ?? e;
        const next = au.successorLead(w, cur, u.id);
        if (next && cur.status === 'suspended') {
          // sospesa: riprende dal passo in cui era, con il successore (stessa via della ripresa ordinaria)
          await au.resumeEngagement(actx, cur, next.id, `${why}: la conduce un altro auditor indipendente`);
          r.engagementsHandedOver++;
        } else if (next) {
          await au.handOverLead(actx, cur, next.id, `${why}: non può più condurre una verifica`);
          r.engagementsHandedOver++;
        } else if (cur.status !== 'suspended') {
          await au.suspendEngagement(actx, cur, `${why} e non c’è un altro auditor indipendente attivo`);
          r.engagementsSuspended++;
        } else {
          await au.engagementEvent(actx, cur, 'audit.engagement_suspended', `La verifica resta sospesa: ${why} e non c’è un altro auditor indipendente attivo`, { after: { leadLeft: u.id } });
          const heads = rowsOf<{ id: string }>(await tx.execute(sql`select id from users where tenant_id = ${tenantId} and active and role in ('caio', 'board') and id <> ${u.id}`)).map((x) => x.id);
          if (heads.length) await enqueueNotification(tx, tenantId, { userIds: heads, event: 'audit.engagement_suspended', title: `Una verifica sospesa resta senza chi la conduce: ${why}`.slice(0, 300), urgent: true, link: null });
          r.engagementsSuspended++;
        }
      }
      w = await loadWorld(tx, tenantId);
    }
  }

  // 4) approvatori della sorveglianza (dipendono dal ruolo)
  const { activeModules } = await import('./modules.js');
  if ((await activeModules(tx, tenantId)).has('oversight')) {
    const { recomputeApprovers } = await import('../oversight/service.js');
    r.approversRecomputed = await recomputeApprovers({ db: tx, tenantId, actor });
  }

  await recordEvent(tx, actor, tenantId, {
    action: 'user.role_changed',
    entityType: 'user',
    entityId: u.id,
    systemId: null,
    summary: `${why}. Decisioni passate ad altri: ${r.decisionsReassigned}; decadute: ${r.decisionsLapsed}; attività segnalate: ${r.tasksFlagged}${r.teamsLeft ? `; squadre lasciate: ${r.teamsLeft}` : ''}${r.engagementsHandedOver + r.engagementsSuspended ? `; verifiche passate: ${r.engagementsHandedOver}, sospese: ${r.engagementsSuspended}` : ''}`.slice(0, 1000),
    rationale,
    before: { role: from },
    after: { role: to, ...r },
  });
  await enqueueNotification(tx, tenantId, {
    userIds: [u.id],
    event: 'user.role_changed',
    title: `Il tuo ruolo è cambiato: ora sei ${ROLE_TEXT[to]}`,
    body: `Prima eri ${ROLE_TEXT[from] ?? from}. Le decisioni che il nuovo ruolo non ti permette di prendere sono passate ad altri. Rientra con la tua password: se il nuovo ruolo lo richiede, ti chiederemo di attivare il secondo fattore.`,
    link: null,
  });
  return r;
}
