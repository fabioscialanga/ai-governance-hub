/**
 * Collegamenti con altri sistemi — coda d'uscita verso la chat (tabella `outbound_deliveries`, migrazione 0046).
 *
 * Le righe si scrivono nella STESSA transazione che crea l'avviso interno (aggancio `registerNotificationSender`, come
 * le e-mail): se la transazione si annulla non parte niente; se va a buon fine l'avviso partirà anche dopo un riavvio.
 * Il lavoro `worker.ts` le svuota fuori dalle transazioni delle richieste.
 *
 * Quali avvisi escono (contratto §8, elenco chiuso) — una riga per ogni collegamento ATTIVO che li ha scelti, solo con
 * il presidio «Collegamenti» attivo e il presidio dell'attività attivo:
 * - `decision_waiting`: nuova attività di decisione (`task.assigned` su un'attività `decision`);
 * - `incident_new`: nuova attività di classificazione di un incidente (`task.assigned`, categoria `incident_triage`);
 * - `deadline_soon`: promemoria «tra 3 giorni lavorativi» (`task.reminder` delle attività con la regola predefinita);
 * - `overdue`: scadenza passata (`task.overdue`, `obligation.overdue`).
 * NON escono MAI: gli avvisi di sicurezza sugli accessi e sui ruoli (`isSecurityEvent`), tutto ciò che riguarda gli usi
 * non autorizzati (segnalazioni anche anonime, presidio `shadow_ai`) e le persone (presidio `people`, categorie di ruoli,
 * accessi, qualificazioni, valutazioni), le approvazioni dei collegamenti stessi. Il testo è composto qui da un modello
 * fisso (texts.ts): niente titoli, nomi o racconti dell'avviso interno.
 */
import { sql } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { registerNotificationSender, type NotificationRow } from '../notifications/index.js';
import { isSecurityEvent } from '../email/templates.js';
import { activeModules } from '../domain/modules.js';
import { now as clockNow } from '../util/clock.js';
import { outboundRuntime } from './config.js';
import { chatText, type ChatEventKind } from './texts.js';

const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;

/** Presidi i cui avvisi non escono mai verso la chat. */
export const NEVER_OUT_MODULES = new Set(['shadow_ai', 'people']);
/** Categorie di attività che non escono mai (persone, ruoli, accessi, qualificazioni, i collegamenti stessi). */
export const NEVER_OUT_CATEGORY = /^(role|auth|user|person|qualif|assessment|learning|training|integration|shadow)/;

type Candidate = { kind: ChatEventKind; module: string; dueDate: string | null; dedupeKey: string };

async function candidatesOf(db: Executor, tenantId: string, ns: NotificationRow[]): Promise<Candidate[]> {
  const taskIds = [...new Set(ns.filter((n) => n.linkKind === 'task' && n.linkId).map((n) => n.linkId as string))];
  const tasks = new Map<string, { kind: string; category: string; module: string; due_date: string | null; escalation: unknown; status: string }>();
  if (taskIds.length) {
    for (const t of rows<{ id: string; kind: string; category: string; module: string; due_date: string | null; escalation: unknown; status: string }>(
      await db.execute(sql`select id, kind, category, module, due_date::text as due_date, escalation, status from tasks where tenant_id = ${tenantId} and id in (${sql.join(taskIds.map((i) => sql`${i}::uuid`), sql`, `)})`),
    )) tasks.set(t.id, t);
  }
  const out: Candidate[] = [];
  for (const n of ns) {
    if (isSecurityEvent(n.event)) continue;
    if (n.event === 'obligation.overdue' && n.linkKind === 'incident' && n.linkId) {
      out.push({ kind: 'overdue', module: 'incidents', dueDate: null, dedupeKey: `overdue:incident:${n.linkId}` });
      continue;
    }
    if (n.linkKind !== 'task' || !n.linkId) continue;
    const t = tasks.get(n.linkId);
    if (!t || NEVER_OUT_MODULES.has(t.module) || NEVER_OUT_CATEGORY.test(t.category)) continue;
    let kind: ChatEventKind | null = null;
    if (n.event === 'task.assigned' && t.status === 'open') kind = t.category === 'incident_triage' ? 'incident_new' : t.kind === 'decision' ? 'decision_waiting' : null;
    else if (n.event === 'task.reminder' && t.escalation === 'default') kind = 'deadline_soon';
    else if (n.event === 'task.overdue') kind = 'overdue';
    if (kind) out.push({ kind, module: t.module, dueDate: t.due_date, dedupeKey: `${kind}:task:${n.linkId}` });
  }
  return out;
}

async function queueChatAlerts(db: Executor, list: NotificationRow[]): Promise<void> {
  const rt = outboundRuntime();
  if (!rt?.cfg.enabled || list.length === 0) return;
  const byTenant = new Map<string, NotificationRow[]>();
  for (const n of list) byTenant.set(n.tenantId, [...(byTenant.get(n.tenantId) ?? []), n]);
  for (const [tenantId, ns] of byTenant) {
    const conns = rows<{ id: string; events: string[] }>(await db.execute(sql`select id, events from integration_connections where tenant_id = ${tenantId} and status = 'active'`));
    if (!conns.length) continue;
    const active = await activeModules(db, tenantId);
    if (!active.has('integrations')) continue;
    const cands = (await candidatesOf(db, tenantId, ns)).filter((c) => active.has(c.module));
    if (!cands.length) continue;
    const at = clockNow();
    const seen = new Set<string>();
    for (const c of cands) {
      if (seen.has(c.dedupeKey)) continue;
      seen.add(c.dedupeKey);
      const { text, linkPath } = chatText(c.kind, { module: c.module, dueDate: c.dueDate, appBaseUrl: rt.cfg.appBaseUrl });
      for (const conn of conns) {
        if (!conn.events.includes(c.kind)) continue;
        await db.execute(sql`
          insert into outbound_deliveries (tenant_id, connection_id, event_kind, text, link_path, dedupe_key, status, next_attempt_at, created_at)
          values (${tenantId}, ${conn.id}, ${c.kind}, ${text}, ${linkPath}, ${c.dedupeKey}, 'queued', ${at}, ${at})
          on conflict do nothing`);
      }
    }
  }
}

// un solo aggancio per processo; con l'uscita spenta non fa niente
registerNotificationSender(queueChatAlerts);
