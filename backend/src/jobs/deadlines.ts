/**
 * E10 — Orologio delle scadenze. Gira tenant per tenant, ciascuno nella sua transazione con `app.tenant_id` impostato
 * (RLS, SEC-41) e un lock consultivo per tenant (due processi non lavorano lo stesso tenant insieme). È idempotente:
 * ogni effetto ha una chiave salvata in `deadline_events` nella stessa transazione dell'effetto; rieseguirlo non
 * duplica nulla. Scrive solo eventi, notifiche in app, livelli di escalation e attività: non decide mai al posto
 * delle persone (un incidente non si chiude d'ufficio).
 */
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { withTenant } from '../db/client.js';
import { tasks, tenants } from '../db/schema.js';
import { actions, deadlineEvents, incidentContainments, incidents, notificationObligations } from '../db/schema-mvp2.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification, usersWithRoles } from '../notifications/index.js';
import { addBusinessDays, HOUR, itTime, now as clockNow, romeDay } from '../util/clock.js';
import { incidentPolicyVersion, type Severity } from '../incidents/policy.js';
import { REGIME_LABELS } from '../incidents/obligations.js';
import { syncActionTasks } from '../actions/service.js';
import { resolveUserRefs, getInstance } from '../workflow/engine.js';
import type { EscalationRule } from '../workflow/definition-schema.js';
import { runMvp3Jobs } from '../mvp3/jobs.js'; // MVP3
import { Isolator, runItem } from './isolate.js';

export type Fire = (key: string, rule: string, entityType: string, entityId: string, fn: () => Promise<void>) => Promise<boolean>;

/**
 * T-208: ogni effetto gira nel suo punto di salvataggio, chiave d'idempotenza compresa: se fallisce si annulla anche la
 * chiave (al giro dopo si riprova), l'errore si registra e il giro prosegue.
 */
function firer(tx: Tx, tenantId: string, counter: { n: number }, iso: Isolator): Fire {
  return async (key, rule, entityType, entityId, fn) =>
    (await iso.item({ job: `deadlines.${rule}`, entityType, entityId }, async () => {
      const ins = await tx.insert(deadlineEvents).values({ tenantId, dedupeKey: key, rule, entityType, entityId }).onConflictDoNothing().returning({ id: deadlineEvents.id });
      if (ins.length === 0) return false;
      await fn();
      counter.n++;
      return true;
    })) ?? false;
}

/** Fine del giorno di scadenza (fuso di Roma, approssimato alle 23:00 UTC) quando il termine è solo una data. */
const endOfDay = (day: string) => new Date(`${day}T22:59:00Z`);

async function processTenant(tx: Tx, tenantId: string, at: Date): Promise<number> {
  if (__deadlineTestHooks.failTenant === tenantId) throw new Error('errore simulato sul tenant');
  const iso = new Isolator(tx);
  const counter = { n: 0 };
  // MVP3: indipendenza persa → riesame (idempotente)
  counter.n += (await iso.item({ job: 'mvp3.independence', entityType: 'tenant', entityId: tenantId }, () => runMvp3Jobs(tx, tenantId))) ?? 0;
  const fire = firer(tx, tenantId, counter, iso);
  const ctx = { db: tx, tenantId, actor: null };
  const caio = await usersWithRoles(tx, tenantId, ['caio']);
  const t = at.getTime();
  await processSections(tx, tenantId, at, t, iso, fire, ctx, caio, counter);
  // T-208: gli oggetti saltati si registrano e si segnalano (anche nessuno: chiude quelli tornati a posto)
  const { recordFailures } = await import('./failures.js');
  await recordFailures(tx, tenantId, at, iso.failures);
  return counter.n;
}

async function processSections(tx: Tx, tenantId: string, at: Date, t: number, iso: Isolator, fire: Fire, ctx: { db: Tx; tenantId: string; actor: null }, caio: string[], counter: { n: number }): Promise<void> {
  // ------------------------------------------------ A. attività con regola di sollecito/escalation
  const open = await tx.select().from(tasks).where(and(eq(tasks.tenantId, tenantId), eq(tasks.status, 'open'), isNotNull(tasks.escalation)));
  for (const task of open) await iso.item({ job: 'deadlines.tasks', entityType: 'task', entityId: task.id, category: task.category, label: task.title }, async () => {
    const due = task.dueAt ?? (task.dueDate ? endOfDay(task.dueDate) : null);
    if (!due) return;
    const assignee = task.assigneeId ? [task.assigneeId] : [];
    const extraRoles =
      task.category === 'incident_triage' ? await usersWithRoles(tx, tenantId, ['security', 'compliance']) : task.category === 'incident_containment' ? caio : [];
    const notify = async (userIds: string[], title: string, urgent: boolean, event: string): Promise<void> => {
      await enqueueNotification(tx, tenantId, { userIds, event, title, urgent, link: { kind: 'task', id: task.id } });
    };
    const raise = async (level: number) => {
      if (task.escalationLevel >= level) return;
      await tx.update(tasks).set({ escalationLevel: level }).where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, task.id)));
      task.escalationLevel = level;
      await recordEvent(tx, null, tenantId, { action: 'task.escalated', entityType: 'task', entityId: task.id, systemId: task.systemId, summary: `Escalation di livello ${level}: «${task.title}» è in ritardo`, after: { level } });
    };
    const rules: { key: string; when: number; run: () => Promise<void> }[] = [];
    if (task.escalation === 'hourly') {
      const start = task.createdAt.getTime();
      const span = Math.max(due.getTime() - start, 1);
      for (const f of [0.5, 0.8]) {
        rules.push({
          key: `f${f * 100}`,
          when: start + span * f,
          run: () => notify([...assignee, ...extraRoles], `Scade ${itTime(due, at)}: ${task.title}`, true, 'task.reminder'),
        });
      }
      rules.push({
        key: 'due',
        when: due.getTime(),
        run: async () => {
          await recordEvent(tx, null, tenantId, { action: 'task.overdue', entityType: 'task', entityId: task.id, systemId: task.systemId, summary: `Termine superato: «${task.title}»`, after: { dueAt: due.toISOString() } });
          await notify([...assignee, ...caio], `In ritardo: ${task.title}`, true, 'task.overdue');
          await raise(1);
        },
      });
    } else if (task.escalation === 'default') {
      rules.push({ key: 'before3', when: addBusinessDays(due, -3).getTime(), run: () => notify(assignee, `Tra 3 giorni lavorativi scade: ${task.title}`, false, 'task.reminder') });
      rules.push({
        key: 'due',
        when: due.getTime(),
        run: async () => {
          await recordEvent(tx, null, tenantId, { action: 'task.overdue', entityType: 'task', entityId: task.id, systemId: task.systemId, summary: `Termine superato: «${task.title}»`, after: { dueDate: task.dueDate } });
          await notify(assignee, `In ritardo: ${task.title}`, false, 'task.overdue');
        },
      });
      rules.push({ key: 'after5', when: addBusinessDays(due, 5).getTime(), run: async () => { await notify(caio, `Escalation: «${task.title}» è in ritardo di 5 giorni lavorativi`, true, 'task.escalated'); await raise(1); } });
      rules.push({
        key: 'after15',
        when: addBusinessDays(due, 15).getTime(),
        run: async () => {
          await notify([...caio, ...(await usersWithRoles(tx, tenantId, ['board']))], `Escalation di livello 2: «${task.title}» è in ritardo di 15 giorni lavorativi`, true, 'task.escalated');
          await raise(2);
        },
      });
    } else if (Array.isArray(task.escalation)) {
      const inst = task.workflowInstanceId ? await getInstance(tx, tenantId, task.workflowInstanceId) : null;
      const start = task.createdAt.getTime();
      (task.escalation as EscalationRule[]).forEach((r, i) => {
        const a = r.at as Record<string, any>;
        const off = (o: { hours?: number; days?: number; businessDays?: number }, sign: number) =>
          o.businessDays ? addBusinessDays(due, sign * o.businessDays).getTime() : due.getTime() + sign * ((o.hours ?? 0) * HOUR + (o.days ?? 0) * 24 * HOUR);
        const when = a.beforeDue ? off(a.beforeDue, -1) : a.fractionOfDue ? start + (due.getTime() - start) * a.fractionOfDue : a.atDue ? due.getTime() : off(a.afterDue, 1);
        rules.push({
          key: `rule${i}`,
          when,
          run: async () => {
            const refs = r.notify.filter((x) => x !== 'assignee');
            const to = [...(r.notify.includes('assignee') ? assignee : []), ...(await resolveUserRefs(tx, tenantId, inst, refs))];
            await notify(to, `Promemoria: ${task.title}`, r.urgent, 'task.reminder');
            if (r.raiseLevel) await raise(r.raiseLevel);
          },
        });
      });
    }
    for (const r of rules) {
      if (t >= r.when) await fire(`task:${task.id}:rule:${r.key}`, String(r.key), 'task', task.id, r.run);
    }
  });

  // ------------------------------------------------ B. incidenti: innalzamenti, termini di contenimento e chiusura
  const incs = await tx.select().from(incidents).where(and(eq(incidents.tenantId, tenantId), sql`${incidents.status} not in ('closed', 'not_an_incident')`));
  for (const inc of incs) await iso.item({ job: 'deadlines.incidents', entityType: 'incident', entityId: inc.id, category: 'incident' }, async () => {
    const sev = (inc.severityAtTriage ?? inc.severity) as Severity | null;
    if (!sev) return;
    const policy = await incidentPolicyVersion(tx, tenantId, inc.policyVersion);
    const link = { kind: 'incident' as const, id: inc.id };
    if (inc.closureDueAt) {
      const half = inc.detectedAt.getTime() + (inc.closureDueAt.getTime() - inc.detectedAt.getTime()) / 2;
      if (t >= half && !inc.causeKnown && policy.autoEscalationAtHalfClosure[sev]) {
        await fire(`incident:${inc.id}:half_closure`, 'half_closure', 'incident', inc.id, async () => {
          const [cur] = await tx.select({ lvl: incidents.escalationLevel }).from(incidents).where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, inc.id)));
          const lvl = Math.min(3, (cur?.lvl ?? 0) + 1);
          await tx.update(incidents).set({ escalationLevel: lvl }).where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, inc.id)));
          const to = lvl >= 2 ? [...caio, ...(await usersWithRoles(tx, tenantId, ['board']))] : caio;
          await enqueueNotification(tx, tenantId, { userIds: to, event: 'incident.auto_escalated', title: `Incidente «${inc.title}»: a metà del termine di chiusura la causa non è ancora nota`, urgent: true, link });
          await recordEvent(tx, null, tenantId, {
            action: 'incident.auto_escalated',
            entityType: 'incident',
            entityId: inc.id,
            systemId: inc.systemId,
            summary: `${inc.code}: innalzamento automatico al livello ${lvl} (metà del termine di chiusura senza causa nota)`,
            before: { escalationLevel: cur?.lvl ?? 0 },
            after: { escalationLevel: lvl },
          });
        });
      }
      if (t > inc.closureDueAt.getTime()) {
        await fire(`incident:${inc.id}:closure_overdue`, 'closure_overdue', 'incident', inc.id, async () => {
          await recordEvent(tx, null, tenantId, { action: 'incident.closure_overdue', entityType: 'incident', entityId: inc.id, systemId: inc.systemId, summary: `${inc.code}: termine di chiusura superato (l’incidente non si chiude d’ufficio)`, after: { closureDueAt: inc.closureDueAt!.toISOString() } });
          if (inc.incidentManagerId) {
            const [task] = await tx
              .insert(tasks)
              .values({
                tenantId,
                systemId: inc.systemId,
                kind: 'action',
                category: 'incident_closure_overdue',
                module: 'incidents',
                title: `Indicare il motivo del ritardo e la nuova data prevista per chiudere l’incidente «${inc.title}»`,
                contextLabel: 'Incidente',
                dueDate: romeDay(new Date(t + 3 * 24 * HOUR)),
                escalation: 'default',
                assigneeId: inc.incidentManagerId,
                resolvesCondition: `incident:${inc.id}`,
                subjectType: 'incident',
                subjectId: inc.id,
              })
              .returning();
            await enqueueNotification(tx, tenantId, { userIds: [inc.incidentManagerId], event: 'task.assigned', title: `Incidente «${inc.title}»: termine di chiusura superato, indica motivo e nuova data`, urgent: true, link: { kind: 'task', id: task.id } });
          }
        });
      }
    }
    if ((sev === 's1' || sev === 's2') && inc.containmentDueAt && !inc.containedAt && t > inc.containmentDueAt.getTime()) {
      await fire(`incident:${inc.id}:containment_overdue`, 'containment_overdue', 'incident', inc.id, async () => {
        await tx.update(incidents).set({ escalationLevel: sql`greatest(${incidents.escalationLevel}, 1)` }).where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, inc.id)));
        await enqueueNotification(tx, tenantId, { userIds: caio, event: 'incident.escalated', title: `Incidente «${inc.title}»: contenimento ${sev.toUpperCase()} oltre il termine`, urgent: true, link });
        await recordEvent(tx, null, tenantId, { action: 'incident.containment_overdue', entityType: 'incident', entityId: inc.id, systemId: inc.systemId, summary: `${inc.code}: contenimento oltre il termine, escalation al CAIO`, after: { containmentDueAt: inc.containmentDueAt!.toISOString() } });
      });
    }
  });

  // ------------------------------------------------ C. comunicazioni dovute: 50%, 80%, termine
  const obls = await tx
    .select()
    .from(notificationObligations)
    .where(and(eq(notificationObligations.tenantId, tenantId), inArray(notificationObligations.status, ['due', 'to_assess']), isNotNull(notificationObligations.deadlineAt)));
  if (obls.length) {
    const compliance = await usersWithRoles(tx, tenantId, ['compliance']);
    for (const o of obls) await iso.item({ job: 'deadlines.obligations', entityType: 'notification_obligation', entityId: o.id, category: o.regime }, async () => {
      const start = o.clockStartAt.getTime();
      const end = o.deadlineAt!.getTime();
      const [found] = await tx.select({ code: incidents.code, title: incidents.title }).from(incidents).where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, o.subjectId)));
      // MVP 2, tappa 2: comunicazioni nate da un problema del fornitore (oggetto `vendor_event`)
      const inc = found ?? (o.subjectType === 'vendor_event' ? { code: 'Problema del fornitore' } : undefined);
      const to = [...(o.ownerId ? [o.ownerId] : []), ...caio, ...compliance];
      for (const f of [0.5, 0.8]) {
        if (t >= start + (end - start) * f) {
          await fire(`obligation:${o.id}:f${f * 100}`, `f${f * 100}`, 'notification_obligation', o.id, async () => {
            await enqueueNotification(tx, tenantId, { userIds: to, event: 'obligation.deadline_warning', title: `${inc ? `Incidente «${inc.title}»` : 'Incidente'}: ${REGIME_LABELS[o.regime]} entro ${itTime(o.deadlineAt!, at)}`, urgent: true, link: { kind: 'incident', id: o.subjectId } });
            await recordEvent(tx, null, tenantId, { action: 'obligation.deadline_warning', entityType: 'notification_obligation', entityId: o.id, systemId: o.systemId, summary: `${inc ? `Incidente «${inc.title}»` : 'Incidente'}: trascorso il ${f * 100}% del termine per ${REGIME_LABELS[o.regime]}`, after: { deadlineAt: o.deadlineAt!.toISOString() } });
          });
        }
      }
      if (t > end) {
        await fire(`obligation:${o.id}:overdue`, 'overdue', 'notification_obligation', o.id, async () => {
          await enqueueNotification(tx, tenantId, { userIds: to, event: 'obligation.overdue', title: `${inc ? `Incidente «${inc.title}»` : 'Incidente'}: termine superato per ${REGIME_LABELS[o.regime]}`, urgent: true, link: { kind: 'incident', id: o.subjectId } });
          await recordEvent(tx, null, tenantId, { action: 'obligation.overdue', entityType: 'notification_obligation', entityId: o.id, systemId: o.systemId, summary: `${inc ? `Incidente «${inc.title}»` : 'Incidente'}: termine superato per ${REGIME_LABELS[o.regime]}`, after: { deadlineAt: o.deadlineAt!.toISOString(), deadlineKind: o.deadlineKind } });
        });
      }
    });
  }

  // ------------------------------------------------ D. misure urgenti non ratificate entro 24 ore
  const urgent = await tx
    .select()
    .from(incidentContainments)
    .where(and(eq(incidentContainments.tenantId, tenantId), eq(incidentContainments.urgent, true), isNull(incidentContainments.ratifiedBy), isNull(incidentContainments.liftedAt)));
  for (const c of urgent) {
    if (t < c.appliedAt.getTime() + 24 * HOUR) continue;
    // isolato da `fire`
    await fire(`containment:${c.id}:ratification_overdue`, 'ratification_overdue', 'incident', c.incidentId, async () => {
      const [inc] = await tx.select().from(incidents).where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, c.incidentId)));
      await tx.update(incidents).set({ escalationLevel: sql`greatest(${incidents.escalationLevel}, 1)` }).where(and(eq(incidents.tenantId, tenantId), eq(incidents.id, c.incidentId)));
      await enqueueNotification(tx, tenantId, { userIds: caio, event: 'incident.escalated', title: `${inc ? `Incidente «${inc.title}»` : 'Incidente'}: misura urgente non ratificata entro 24 ore`, urgent: true, link: { kind: 'incident', id: c.incidentId } });
      await recordEvent(tx, null, tenantId, { action: 'incident.ratification_overdue', entityType: 'incident', entityId: c.incidentId, systemId: inc?.systemId ?? null, summary: `${inc ? `Incidente «${inc.title}»` : 'Incidente'}: misura urgente senza ratifica del CAIO dopo 24 ore`, after: { containmentId: c.id } });
    });
  }

  // ------------------------------------------------ E. accettazioni del rischio scadute: l'azione torna da fare
  const accepted = await tx.select().from(actions).where(and(eq(actions.tenantId, tenantId), eq(actions.status, 'risk_accepted')));
  const today = romeDay(at);
  for (const a of accepted) {
    // i rilievi delle verifiche indipendenti tornano «da decidere», non «da fare» (job H)
    if (a.originType === 'audit_finding') continue;
    if (!a.riskAcceptedUntil || a.riskAcceptedUntil >= today) continue;
    await fire(`action:${a.id}:risk_expired:${a.riskAcceptedUntil}`, 'risk_expired', 'action', a.id, async () => {
      const [u] = await tx.update(actions).set({ status: 'open', updatedAt: at, rowVersion: a.rowVersion + 1 }).where(and(eq(actions.tenantId, tenantId), eq(actions.id, a.id))).returning();
      await recordEvent(tx, null, tenantId, { action: 'action.risk_acceptance_expired', entityType: 'action', entityId: a.id, systemId: a.systemId, summary: `${a.code}: accettazione del rischio scaduta il ${a.riskAcceptedUntil}, l’azione torna da fare`, before: { status: 'risk_accepted' }, after: { status: 'open' } });
      await syncActionTasks(ctx, u);
    });
  }

  // ------------------------------------------------ F. MVP 2, tappa 2: fornitori (solo con il presidio attivo)
  // T-208: ogni sezione è a sua volta isolata (gli effetti al suo interno lo sono già, uno per uno, con `fire`)
  const section = async (job: string, fn: () => Promise<number>) => {
    counter.n += (await iso.item({ job, entityType: 'tenant', entityId: tenantId }, async () => {
      if (__deadlineTestHooks.failSection === job) throw new Error('errore simulato nella sezione');
      return fn();
    })) ?? 0;
  };
  await section('vendors.deadlines', () => runVendorDeadlines(tx, tenantId, at, fire, iso));

  // ------------------------------------------------ G. MVP 2, Sorveglianza umana: promemoria mensile dei dati
  await section('oversight.monthly', () => runOversightDeadlines(tx, tenantId, at, fire));

  // ------------------------------------------------ H. MVP 2, Verifiche indipendenti: escalation e accettazioni scadute
  {
    const { activeModules } = await import('../domain/modules.js');
    if ((await activeModules(tx, tenantId)).has('assurance')) {
      const { runAssuranceDeadlines } = await import('../assurance/jobs.js');
      await section('assurance.deadlines', () => runAssuranceDeadlines(tx, tenantId, at, fire));
    }
    // T-191: persone disattivate — nessun incarico resta a chi non può più agire, in tutti i presìdi (idempotente)
    const { recomputeAssignmentsAfterDisable } = await import('../domain/assignments.js');
    await section('assignments.recompute', () => recomputeAssignmentsAfterDisable(tx, null, { tenantId, reason: 'daily', iso }));
    // T-205: proposte di riduzione senza nessuno che possa deciderle → decadono (i presìdi registrano che cosa resta)
    await Promise.all([import('../incidents/service.js'), import('../incidents/obligation-service.js'), import('../actions/service.js'), import('../vendors/disputes.js'), import('../domain/comparison-service.js')]);
    const { sweepLapses } = await import('../domain/lapse.js');
    // T-208: ogni proposta nel suo punto di salvataggio (un dato anomalo non ferma le altre decadenze)
    await section('lapses.sweep', () => sweepLapses(tx, tenantId, at, iso));
    // giro 20 (debito): proposte di ruolo e di credenziali non decise da 14 giorni → scadute (evento e avviso)
    const { expireProposals } = await import('../domain/role-governance.js');
    await section('role_proposals.expire', () => expireProposals(tx, tenantId));
    // giro 24 (voce 4): sperimentazioni scadute → sospese con la decisione del CAIO. Prima giravano dentro le letture
    // (GET /dashboard, /systems, /systems/:id, /tasks); una lettura non scrive. Resta anche alla creazione (POST /systems)
    const { expirePilots } = await import('../domain/jobs.js');
    await section('registry.pilots_expire', () => expirePilots(tx, tenantId));
    // conf-0.1.0: fotografie trimestrali del confronto (solo a presidio attivo; idempotente)
    const { runComparisonSnapshots } = await import('../domain/comparison.js');
    await section('comparison.snapshots', () => runComparisonSnapshots(tx, tenantId, at));
    // integrazione (0045/0047/0042): il lavoro in sospeso dei presìdi nuovi gira anche ogni giorno, non solo alla prima
    // lettura di chi gestisce (idempotente: ogni funzione ha il suo lucchetto e le sue chiavi). Ogni sezione è isolata.
    const mods = await activeModules(tx, tenantId);
    if (mods.has('value')) {
      const { refreshInitiatives } = await import('../domain/initiatives-service.js');
      await section('initiatives.refresh', () => refreshInitiatives(tx, tenantId));
    }
    if (mods.has('culture')) {
      // rilascio delle esperienze del giorno prima (nascono le attività di controllo con la loro scadenza) e conservazione
      const { refreshCulture } = await import('../domain/culture-service.js');
      await section('culture.refresh', async () => (await refreshCulture(tx, tenantId), 0));
    }
    if (mods.has('shadow_ai')) {
      // rilascio delle segnalazioni del giorno prima e fine dell'osservazione
      const { refreshTenant } = await import('../domain/shadow-service.js');
      await section('shadow_ai.refresh', async () => (await refreshTenant(tx, tenantId), 0));
    }
  }
  // audit-0.10.2 / giro 19: la verifica quotidiana della catena NON gira qui: si esegue dopo il commit del giro del
  // tenant, a segmenti di sola lettura, senza lock sul registro (`dailyChainVerification`, in `runDeadlineJob`)
}

/**
 * Fornitori: avvio automatico del rinnovo alla data di preparazione (o subito, se il presidio è stato attivato dopo) e
 * piani di rientro oltre il termine (escalation al livello fissato all'apertura). Idempotente come il resto del giro.
 */
async function runVendorDeadlines(tx: Tx, tenantId: string, at: Date, fire: Fire, iso?: Isolator): Promise<number> {
  const { activeModules } = await import('../domain/modules.js');
  if (!(await activeModules(tx, tenantId)).has('vendors')) return 0;
  const { contractsToStart, maybeStartRenewal } = await import('../vendors/renewal.js');
  const { escalatePlan } = await import('../vendors/disputes.js');
  const { vendorDisputes, vendorRemediationPlans, vendors } = await import('../db/schema-vendors.js');
  const ctx = { db: tx, tenantId, actor: null };
  const today = romeDay(at);
  let n = 0;
  for (const c of await contractsToStart(tx, tenantId)) {
    if (c.renewalPrepStart > today) continue;
    // T-153: stessa data (Roma) del controllo; la chiave si registra solo se il percorso è partito davvero
    const started = (await runItem(iso, { job: 'vendors.renewal_start', entityType: 'contract', entityId: c.id }, () => maybeStartRenewal(ctx, c, today))) ?? false;
    if (started && (await fire(`contract:${c.id}:renewal_start`, 'renewal_start', 'contract', c.id, async () => undefined))) n++;
  }
  const plans = await tx.select().from(vendorRemediationPlans).where(and(eq(vendorRemediationPlans.tenantId, tenantId), isNull(vendorRemediationPlans.closedAt), isNull(vendorRemediationPlans.escalatedAt)));
  for (const pl of plans) {
    // T-144: escalation oltre il termine finale bloccato all'apertura, anche se una proroga ha spostato la scadenza corrente
    const limit = pl.finalDueDate < pl.currentDueDate ? pl.finalDueDate : pl.currentDueDate;
    if (limit >= today) continue;
    if (
      await fire(`plan:${pl.id}:overdue:${limit}`, 'plan_overdue', 'vendor_dispute', pl.disputeId, async () => {
        const [d] = await tx.select().from(vendorDisputes).where(and(eq(vendorDisputes.tenantId, tenantId), eq(vendorDisputes.id, pl.disputeId)));
        const [v] = d ? await tx.select().from(vendors).where(and(eq(vendors.tenantId, tenantId), eq(vendors.id, d.vendorId))) : [];
        if (d && v && !['closed', 'escalated'].includes(d.status)) await escalatePlan(ctx, pl, d, v, `piano di rientro oltre il termine del ${limit}`);
      })
    )
      n++;
  }
  return n;
}

/**
 * Sorveglianza umana (S.6): per ogni punto approvato senza i dati dell'ultimo mese chiuso, attività al responsabile
 * dell'impiego con scadenza il 10 del mese dopo. Chiave per punto e mese: rieseguire non duplica. Solo a presidio attivo.
 */
async function runOversightDeadlines(tx: Tx, tenantId: string, at: Date, fire: Fire): Promise<number> {
  const { activeModules } = await import('../domain/modules.js');
  if (!(await activeModules(tx, tenantId)).has('oversight')) return 0;
  const { runOversightMonthly, recomputeApprovers } = await import('../oversight/service.js');
  const n = await runOversightMonthly({ db: tx, tenantId, actor: null }, romeDay(at), fire);
  // T-180: approvazioni senza approvatore ammesso → passano a una persona ammessa appena c'è (idempotente)
  return n + (await recomputeApprovers({ db: tx, tenantId, actor: null }));
}

/** Un giro dell'orologio su tutti i tenant (o su uno). Restituisce il numero di effetti applicati. */
export async function runDeadlineJob(
  db: Db,
  opts: { at?: Date; tenantId?: string; onError?: (tenantId: string, e: unknown) => void } = {},
): Promise<{ tenants: number; effects: number; failed: string[] }> {
  const at = opts.at ?? clockNow();
  const list = opts.tenantId ? [{ id: opts.tenantId }] : await db.select({ id: tenants.id }).from(tenants);
  let effects = 0;
  const failed: string[] = [];
  for (const tn of list) {
    // un errore su un tenant annulla solo la SUA transazione: il giro prosegue con i successivi
    try {
      effects += await withTenant(db, tn.id, async (tx) => {
        const [{ ok }] = (await tx.execute(sql`select pg_try_advisory_xact_lock(hashtext(${'agh-deadlines:' + tn.id})) as ok`)).rows as { ok: boolean }[];
        if (!ok) return 0; // un altro processo sta lavorando questo tenant
        return processTenant(tx, tn.id, at);
      });
    } catch (e) {
      failed.push(tn.id);
      opts.onError?.(tn.id, e);
    }
    // giro 19: verifica quotidiana della catena, fuori dalla transazione del giro (nessun lock sul registro)
    try {
      const { dailyChainVerification } = await import('../audit/chain.js');
      if (await dailyChainVerification(db, tn.id, at)) effects += 1;
    } catch (e) {
      opts.onError?.(tn.id, e);
    }
  }
  return { tenants: list.length, effects, failed };
}

/** Solo per i test: fa fallire il giro di un tenant (verifica che gli altri proseguano). */
export const __deadlineTestHooks: { failTenant: string | null; failSection: string | null } = { failTenant: null, failSection: null };

/** Avvia il giro ogni 5 minuti nel processo del server. Restituisce la funzione per fermarlo. */
export function startDeadlineClock(db: Db, log: { info: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void }, everyMs = 5 * 60_000): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await runDeadlineJob(db, { onError: (tenantId, e) => log.error({ tenantId, err: { message: (e as Error).message } }, 'orologio delle scadenze: giro non riuscito per un tenant') });
      if (r.effects) log.info({ effects: r.effects }, 'orologio delle scadenze: effetti applicati');
    } catch (e) {
      log.error({ err: { message: (e as Error).message } }, 'orologio delle scadenze: giro non riuscito');
    } finally {
      running = false;
    }
  };
  const first = setTimeout(tick, 30_000);
  const timer = setInterval(tick, everyMs);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
