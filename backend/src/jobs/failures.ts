/**
 * T-208: registro degli oggetti che un giro periodico non è riuscito a elaborare (tabella `job_item_failures`,
 * migrazione 0031). Una riga aperta per oggetto con il contatore dei giri consecutivi falliti; si chiude da sola al
 * primo giro in cui l'oggetto non fallisce più. Evento `job.item_failed` la prima volta, quando il problema diventa
 * persistente (3 giri consecutivi) e poi al più una volta al giorno; avviso a chi amministra la piattaforma (account con
 * `is_admin`) e al CAIO, uno al giorno e urgente se un oggetto fallisce da più giri.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { romeDay } from '../util/clock.js';
import type { ItemFailure } from './isolate.js';

/** Giri consecutivi falliti oltre i quali l'avviso diventa urgente. */
export const PERSISTENT_AFTER = 3;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const keyOf = (f: ItemFailure) => `${f.job}|${f.entityType}|${f.entityId ?? ''}`.replace(/,/g, ';');
const ENTITY_LABEL: Record<string, string> = {
  task: 'attività',
  incident: 'incidente',
  notification_obligation: 'comunicazione',
  action: 'azione',
  contract: 'contratto',
  vendor_dispute: 'contestazione',
  tenant: 'organizzazione',
  email: 'e-mail',
};

/** Il lavoro del giro, in parole (titolo dell'avviso e riepilogo). */
export const JOB_LABEL: Record<string, string> = {
  'deadlines.tasks': 'solleciti e scadenze delle attività',
  'deadlines.incidents': 'termini degli incidenti',
  'deadlines.obligations': 'termini delle comunicazioni dovute',
  'vendors.deadlines': 'scadenze dei fornitori',
  'vendors.renewal_start': 'avvio del rinnovo di un contratto',
  'oversight.monthly': 'controlli mensili della sorveglianza umana',
  'assurance.deadlines': 'scadenze delle verifiche indipendenti',
  'assignments.recompute': 'riassegnazioni dopo una disattivazione',
  'assignments.oversight': 'riassegnazioni della sorveglianza umana',
  'assignments.assurance': 'riassegnazioni delle verifiche indipendenti',
  'assignments.reassign': 'riassegnazione di una decisione',
  'lapses.sweep': 'decadenza delle proposte senza chi decide',
  'chain.verify': 'verifica della catena del registro',
  'mvp3.independence': 'controllo dell’indipendenza delle persone',
  'email.send': 'invio delle e-mail',
  'connections.send': 'invio degli avvisi verso la chat aziendale',
  'role_proposals.expire': 'scadenza delle proposte di ruolo e di credenziali',
  'comparison.snapshots': 'fotografie trimestrali del confronto',
  'initiatives.refresh': 'misure dei benefici delle iniziative arrivate a scadenza',
  'culture.refresh': 'rilascio delle esperienze d’uso e conservazione',
  'shadow_ai.refresh': 'rilascio delle segnalazioni di usi non autorizzati',
};
export const jobLabel = (job: string) => JOB_LABEL[job] ?? (job.startsWith('deadlines.') ? 'effetto programmato di una scadenza' : 'lavoro del giro automatico');
/** Che cosa non è stato elaborato, in parole: «decadenza delle proposte senza chi decide (attività «…»)». */
export const failureText = (f: Pick<ItemFailure, 'job' | 'entityType' | 'label'>) =>
  f.label ? `${jobLabel(f.job)}: ${ENTITY_LABEL[f.entityType] ?? 'oggetto'} «${f.label.slice(0, 80)}»` : jobLabel(f.job);

/** Chi amministra la piattaforma nel tenant (account con `is_admin`) e il CAIO, solo persone attive. */
export async function platformWatchers(tx: Tx, tenantId: string): Promise<string[]> {
  const rows = (
    await tx.execute(sql`
      select u.id from users u where u.tenant_id = ${tenantId} and u.active and (u.role = 'caio'
        or exists (select 1 from auth_accounts a where a.user_id = u.id and a.is_admin and a.disabled_at is null))
      order by u.name, u.id`)
  ).rows as { id: string }[];
  return rows.map((r) => r.id);
}

/**
 * Giri con un registro degli esiti proprio (invio delle e-mail, src/email/worker.ts): chiudono da sé i propri errori
 * (`closeMissing: false`); il giro delle scadenze non li chiude.
 */
export const SELF_CLOSING_JOBS = 'email.%';
/** Avvisi verso la chat (src/connections/worker.ts): stesso principio delle e-mail. */
export const SELF_CLOSING_CHAT_JOBS = 'connections.%';

export async function recordFailures(tx: Tx, tenantId: string, at: Date, failures: ItemFailure[], opts: { closeMissing?: boolean } = {}): Promise<{ open: number; persistent: number }> {
  const day = romeDay(at);
  // lo stesso oggetto può fallire più volte nello stesso giro (più effetti): una riga sola
  const uniq = new Map<string, ItemFailure>();
  for (const f of failures) if (!uniq.has(keyOf(f))) uniq.set(keyOf(f), f);
  const keys = [...uniq.keys()];
  // chiusura degli oggetti che in questo giro non hanno fallito
  if (opts.closeMissing !== false) {
    await tx.execute(sql`
    update job_item_failures set resolved_at = ${at} where tenant_id = ${tenantId} and resolved_at is null and job not like ${SELF_CLOSING_JOBS} and job not like ${SELF_CLOSING_CHAT_JOBS}
      and not (item_key = any(string_to_array(${keys.map((k) => k.replace(/,/g, ';')).join(',')}::text, ',')))`);
  }
  let persistent = 0;
  for (const [key, f] of uniq) {
    const [row] = (
      await tx.execute(sql`
        insert into job_item_failures (tenant_id, item_key, job, entity_type, entity_id, category, message, first_failed_at, last_failed_at, consecutive)
        values (${tenantId}, ${key}, ${f.job}, ${f.entityType}, ${f.entityId}, ${f.category ?? null}, ${f.message}, ${at}, ${at}, 1)
        on conflict (tenant_id, item_key) where resolved_at is null
        do update set consecutive = job_item_failures.consecutive + 1, last_failed_at = excluded.last_failed_at, message = excluded.message
        returning id, consecutive, last_event_on::text as "lastEventOn"`)
    ).rows as { id: string; consecutive: number; lastEventOn: string | null }[];
    if (row.consecutive >= PERSISTENT_AFTER) persistent++;
    const firstOrPersistent = row.consecutive === 1 || row.consecutive === PERSISTENT_AFTER;
    if (firstOrPersistent || row.lastEventOn !== day) {
      await recordEvent(tx, null, tenantId, {
        action: 'job.item_failed',
        entityType: f.entityType,
        entityId: f.entityId && UUID.test(f.entityId) ? f.entityId : null,
        systemId: null,
        summary: `Non elaborato dal giro automatico, saltato — ${failureText(f)} (${row.consecutive} ${row.consecutive === 1 ? 'giro' : 'giri consecutivi'}): ${f.message}`.slice(0, 1000),
        after: { job: f.job, jobText: jobLabel(f.job), entityType: f.entityType, entityId: f.entityId, category: f.category ?? null, message: f.message, consecutive: row.consecutive },
      });
      await tx.execute(sql`update job_item_failures set last_event_on = ${day}::date where id = ${row.id}`);
    }
  }
  if (uniq.size) {
    const to = await platformWatchers(tx, tenantId);
    const sample = [...uniq.values()].slice(0, 3).map(failureText).join('; ');
    const title = `${uniq.size} ${uniq.size === 1 ? 'scadenza non elaborata' : 'scadenze non elaborate'} dal giro automatico: ${sample}${uniq.size > 3 ? '…' : ''}${persistent ? ` (${persistent} da più giri)` : ''}`.slice(0, 300);
    const urgent = persistent > 0;
    const dedupeKey = `jobfail:${urgent ? 'urgent' : 'normal'}:${day}`;
    if (to.length) {
      const sent = await enqueueNotification(tx, tenantId, { userIds: to, event: 'job.items_failed', title, urgent, link: null, dedupeKey });
      // già avvisati oggi: il titolo si aggiorna con il numero di oggi e l'avviso torna «non letto» se cambia
      if (!sent.length) {
        await tx.execute(sql`update notifications set title = ${title}, read_at = null where tenant_id = ${tenantId} and dedupe_key = ${dedupeKey} and title is distinct from ${title}`);
      }
    }
  }
  return { open: uniq.size, persistent };
}
