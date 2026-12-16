/**
 * Notifiche in app (MVP 2). Le e-mail arriveranno con il binario T: il punto d'aggancio è `registerNotificationSender`,
 * chiamato con le notifiche appena scritte (nella stessa transazione: chi invia deve solo accodare). I testi non
 * contengono dati sensibili: niente racconto dell'incidente, analisi o nome del segnalante (SEC-32).
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client.js';
import { users } from '../db/schema.js';
import { notifications } from '../db/schema-mvp2.js';
import { fixedClock } from '../util/clock.js';
import { elideDateArticles } from '../util/dates.js';

export type NotificationInput = {
  userIds: string[];
  event: string;
  title: string;
  body?: string | null;
  urgent?: boolean;
  /** MVP 2, tappa 2: anche `vendor`, `vendor_assessment`, `vendor_dispute`, `contract` (pagine del presidio Fornitori) */
  /** giro 18: anche `wizard_session` (avvisi all'autore sull'esame del Wizard) */
  link?: { kind: 'incident' | 'action' | 'task' | 'vendor' | 'vendor_assessment' | 'vendor_dispute' | 'contract' | 'wizard_session'; id: string } | null;
  /** chiave di idempotenza per utente (es. dall'orologio delle scadenze) */
  dedupeKey?: string | null;
};

export type NotificationRow = typeof notifications.$inferSelect;
type Sender = (db: Executor, rows: NotificationRow[]) => Promise<void>;
const SENDERS: Sender[] = [];

/** Aggancio per l'invio esterno (e-mail): riceve le notifiche nuove; deve solo accodare, non spedire nella transazione. */
export function registerNotificationSender(fn: Sender): void {
  SENDERS.push(fn);
}

export async function enqueueNotification(db: Executor, tenantId: string, n: NotificationInput): Promise<NotificationRow[]> {
  const ids = [...new Set(n.userIds.filter(Boolean))];
  if (ids.length === 0) return [];
  // solo utenti attivi dello stesso tenant
  const valid = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.tenantId, tenantId), eq(users.active, true), inArray(users.id, ids)));
  if (valid.length === 0) return [];
  const at = fixedClock();
  const rows = await db
    .insert(notifications)
    .values(
      valid.map((u) => ({
        tenantId,
        userId: u.id,
        event: n.event,
        // T-211: testo generato, pronto alla fonte (elisione davanti alle date); in uscita esce com'è memorizzato
        title: elideDateArticles(n.title).slice(0, 300),
        body: n.body ? elideDateArticles(n.body).slice(0, 1000) : null,
        urgent: n.urgent ?? false,
        linkKind: n.link?.kind ?? null,
        linkId: n.link?.id ?? null,
        dedupeKey: n.dedupeKey ?? null,
        ...(at ? { createdAt: at } : {}),
      })),
    )
    .onConflictDoNothing()
    .returning();
  for (const s of SENDERS) await s(db, rows);
  return rows;
}

/**
 * Giro 38: avvisi scritti dal DATABASE (es. «posta in uscita cambiata», migrazione 0069): qui passano agli stessi
 * agganci d'invio degli altri (e-mail secondo le preferenze; quelli di sicurezza sempre).
 */
export async function deliverNotificationRows(db: Executor, rows: NotificationRow[]): Promise<void> {
  if (rows.length === 0) return;
  for (const s of SENDERS) await s(db, rows);
}

export async function usersWithRoles(db: Executor, tenantId: string, roles: string[]): Promise<string[]> {
  if (roles.length === 0) return [];
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.tenantId, tenantId), eq(users.active, true), inArray(users.role, roles as any)));
  return rows.map((r) => r.id);
}
