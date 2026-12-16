/**
 * Dati dimostrativi di «Collegamenti con altri sistemi» (contratto col-0.1.0, §13) su un database GIÀ POPOLATO, senza
 * azzerarlo (`npm run db:seed:connections`). Prima: `npm run db:migrate` (migrazione 0046). Idempotente: se Alfa ha già
 * collegamenti non aggiunge nulla. Non cancella nulla.
 *
 * Alfa (enterprise): presidio `integrations` attivo (se mai impostato); COL-01 «Canale governo AI» (teams) attivo, avvisi
 * «decisione da prendere» e «scadenza passata», chiesto da Franco Serra (amministratore degli accessi nel seed),
 * approvato da Paolo Greco (Security), tre invii simulati nella settimana; COL-02 «Canale acquisti» (slack) in attesa di
 * approvazione, con l'attività di decisione a Paolo Greco. Beta: presidio registrato come spento.
 *
 * Gli indirizzi sono FINTI (percorsi inventati su un host dell'elenco ammesso, così passano gli stessi controlli del
 * server) e nessun invio parte da qui: il registro degli invii riceve solo righe già «inviate» in modo simulato.
 * Con l'uscita spenta (`OUTBOUND_TRANSPORT=off`) il server non legge né usa questi indirizzi. L'indirizzo si cifra con
 * la stessa chiave del server (`OUTBOUND_ENCRYPTION_KEY`, oppure in sviluppo quella derivata dalla chiave dell'accesso):
 * con un'altra chiave il collegamento resta visibile ma un invio lo metterebbe in pausa («indirizzo illeggibile»).
 * Usa DATABASE_ADMIN_URL (RLS per tenant con `app.tenant_id`).
 */
import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../db/schema.js';
import type { Db, Executor } from '../db/client.js';
import { assertDevelopmentEnv, loadConfig } from '../config.js';
import { resolveMfaKey } from '../auth/crypto.js';
import { recordEvent } from '../audit/audit.js';
import { enqueueNotification } from '../notifications/index.js';
import { addDays, setReferenceDate, today } from '../util/dates.js';
import { connectionAad, sealDestination } from '../connections/crypto.js';
import { validateDestination } from '../connections/destination.js';
import { EVENT_LABEL, PROVIDER_LABEL, TEST_TEXT, chatText, type ChatEventKind } from '../connections/texts.js';
import { TENANT, USER, fid } from './ids.js';

export const CONNECTION_IDS = { col01: fid('9', 9701), col02: fid('9', 9702), col01Task: fid('9', 9710), col02Task: fid('9', 9711) };

/** Indirizzi FINTI: percorsi inventati, mai contattati da questo script. */
const DEMO_DESTINATION = {
  col01: 'https://alfa-esempio.webhook.office.com/webhookb2/00000000-0000-4000-8000-000000000001/IncomingWebhook/esempio0001',
  col02: 'https://hooks.slack.com/services/T00ESEMPIO/B00ESEMPIO/esempio0002',
};

const MODULE = 'integrations';
const PERSON = (id: string, name: string, role: string) => ({ userId: id, name, role, tenantId: TENANT.alfa, tenantName: 'Alfa S.p.A.', authMethod: 'demo' }) as never;
const FSERRA = PERSON(USER.fserra, 'Franco Serra', 'caio');
const PAOLO = PERSON(USER.paolo, 'Paolo Greco', 'security');
const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00Z`);

const asTenant = async <T>(db: Db, tenantId: string, fn: (tx: Executor) => Promise<T>) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    return fn(tx);
  });

/** Chiave degli indirizzi come la calcola il server (connections/config.ts, `configureOutbound`). */
function outboundKey(): { key: Buffer; keyVersion: number; allowed: ReturnType<typeof loadConfig>['outbound']['allowedHosts']; appBaseUrl: string } {
  const cfg = loadConfig();
  const key = cfg.outbound.key ?? Buffer.from(crypto.hkdfSync('sha256', resolveMfaKey(cfg), Buffer.alloc(0), Buffer.from('agh-outbound-chat-v1'), 32));
  return { key, keyVersion: cfg.outbound.keyVersion, allowed: cfg.outbound.allowedHosts, appBaseUrl: cfg.outbound.appBaseUrl };
}

async function setModule(tx: Executor, tenantId: string, active: boolean, changedAt: Date, label: string, log: string[]): Promise<void> {
  const [m] = rows<{ active: boolean }>(await tx.execute(sql`select active from tenant_modules where tenant_id = ${tenantId} and module = ${MODULE}`));
  if (m) {
    log.push(`${label}: presidio «Collegamenti con altri sistemi» già ${m.active ? 'attivo' : 'spento'} (lasciato com’è)`);
    return;
  }
  await tx.execute(sql`insert into tenant_modules (tenant_id, module, active, changed_at) values (${tenantId}, ${MODULE}, ${active}, ${changedAt})`);
  log.push(`${label}: presidio «Collegamenti con altri sistemi» ${active ? 'attivato' : 'registrato come spento'}`);
}

const textArray = (xs: string[]) => sql`array[${sql.join(xs.map((x) => sql`${x}`), sql`, `)}]::text[]`;

export async function seedConnectionsDemo(db: Db): Promise<string[]> {
  const log: string[] = [];
  const k = outboundKey();
  const day = today();
  const d = (n: number) => addDays(day, -n);

  await asTenant(db, TENANT.beta, (tx) => setModule(tx, TENANT.beta, false, at(d(20), '09:00'), 'Beta', log));

  await asTenant(db, TENANT.alfa, async (tx) => {
    await setModule(tx, TENANT.alfa, true, at(d(20), '09:00'), 'Alfa', log);
    const [{ n }] = rows<{ n: number }>(await tx.execute(sql`select count(*)::int as n from integration_connections where tenant_id = ${TENANT.alfa}`));
    if (n > 0) {
      log.push(`Alfa: ${n} collegamenti già presenti, nessun collegamento aggiunto`);
      return;
    }
    const [admin] = rows<{ ok: boolean }>(await tx.execute(sql`select is_admin as ok from auth_accounts where user_id = ${USER.fserra}`));
    if (!admin?.ok) log.push('Attenzione: Franco Serra non ha il flag di amministratore degli accessi (seed degli account non lanciato?)');

    const insert = async (o: { id: string; code: string; provider: 'teams' | 'slack'; label: string; url: string; events: ChatEventKind[]; created: Date; tested: Date }) => {
      const dest = validateDestination(o.url, o.provider, k.allowed);
      const sealed = sealDestination(k.key, dest.url, connectionAad(k.keyVersion, TENANT.alfa, o.id));
      await tx.execute(sql`
        insert into integration_connections (id, tenant_id, code, kind, provider, label, destination_host, secret_ciphertext, secret_nonce, secret_fingerprint, key_version,
          events, status, last_change_by, changed_by_all, requested_by, last_test_ok_at, last_changed_at, created_at)
        values (${o.id}, ${TENANT.alfa}, ${o.code}, 'chat_channel', ${o.provider}, ${o.label}, ${dest.hostHint}, ${sealed.ciphertext}, ${sealed.nonce}, ${dest.fingerprint}, ${k.keyVersion},
          ${textArray(o.events)}, 'draft', ${USER.fserra}, array[${USER.fserra}::uuid], ${USER.fserra}, ${o.tested}, ${o.tested}, ${o.created})`);
      await tx.execute(sql`
        insert into outbound_deliveries (tenant_id, connection_id, event_kind, text, link_path, status, attempts, next_attempt_at, created_at, sent_at)
        values (${TENANT.alfa}, ${o.id}, 'test', ${TEST_TEXT}, null, 'sent', 1, ${o.tested}, ${o.tested}, ${o.tested})`);
      await recordEvent(tx, FSERRA, TENANT.alfa, {
        action: 'integration.requested',
        entityType: 'integration_connection',
        entityId: o.id,
        summary: `Collegamento ${o.code} «${o.label}» chiesto verso un canale della chat aziendale (${PROVIDER_LABEL[o.provider]}, ${dest.hostHint})`,
        after: { code: o.code, provider: o.provider, destinationHint: dest.hostHint, fingerprint: dest.fingerprint, events: o.events, status: 'draft', demo: true },
      });
      await recordEvent(tx, FSERRA, TENANT.alfa, {
        action: 'integration.test_sent',
        entityType: 'integration_connection',
        entityId: o.id,
        summary: `Collegamento ${o.code}: messaggio di prova arrivato (invio simulato dei dati dimostrativi)`,
        after: { delivered: true, errorClass: null, purpose: 'test', simulated: true },
      });
      return dest;
    };

    /** Invio all'approvazione come `submitConnection`: attività di decisione a Paolo Greco (Security). */
    const submit = async (o: { id: string; taskId: string; code: string; label: string; provider: 'teams' | 'slack'; events: ChatEventKind[]; hostHint: string; fingerprint: string; when: Date; due: string }) => {
      await tx.execute(sql`
        insert into tasks (id, tenant_id, kind, category, module, title, summary_title, context_label, consequence_if_ignored, facts, assignee_id, requested_by, assessed_by,
          decider_roles, due_date, allowed_actions, subject_type, subject_id, created_at)
        values (${o.taskId}, ${TENANT.alfa}, 'decision', 'integration_approval', ${MODULE},
          ${`Approvare il collegamento «${o.label}» verso un canale della chat aziendale`}, ${`Approvare il collegamento ${o.code} verso la chat aziendale`},
          'Collegamenti con altri sistemi', 'Finché non decidi, dal collegamento non parte nessun avviso.',
          ${JSON.stringify([
            { label: 'Avvisi che usciranno (frasi fisse, senza nomi)', value: o.events.map((e) => EVENT_LABEL[e]).join('; ') },
            { label: 'Destinazione', value: `${PROVIDER_LABEL[o.provider]} · ${o.hostHint} · …${o.fingerprint}` },
          ])}::jsonb,
          ${USER.paolo}, ${USER.fserra}, ${USER.fserra}, array['security', 'caio']::text[], ${o.due}, '["approve","reject"]'::jsonb,
          'integration_connection', ${o.id}, ${o.when})`);
      await tx.execute(sql`
        update integration_connections set status = 'awaiting_approval', approval_task_id = ${o.taskId}, version = version + 1, last_changed_at = ${o.when}
        where tenant_id = ${TENANT.alfa} and id = ${o.id}`);
      await recordEvent(tx, FSERRA, TENANT.alfa, {
        action: 'integration.submitted',
        entityType: 'integration_connection',
        entityId: o.id,
        summary: `Collegamento ${o.code} inviato per l’approvazione a Paolo Greco`,
        after: { status: 'awaiting_approval', taskId: o.taskId, deciderId: USER.paolo, roles: ['security', 'caio'] },
      });
    };

    // COL-01: attivo, approvato da Paolo Greco (Security) dalla sua attività, tre invii simulati nella settimana
    const col01Events: ChatEventKind[] = ['decision_waiting', 'overdue'];
    const dest1 = await insert({ id: CONNECTION_IDS.col01, code: 'COL-01', provider: 'teams', label: 'Canale governo AI', url: DEMO_DESTINATION.col01, events: col01Events, created: at(d(12), '09:10'), tested: at(d(12), '09:14') });
    await submit({ id: CONNECTION_IDS.col01, taskId: CONNECTION_IDS.col01Task, code: 'COL-01', label: 'Canale governo AI', provider: 'teams', events: col01Events, hostHint: dest1.hostHint, fingerprint: dest1.fingerprint, when: at(d(12), '09:20'), due: addDays(day, -7) });
    const approvedAt = at(d(11), '10:05');
    const rationale = 'Avvisi a frase fissa, senza nomi né contenuti: il canale è quello del gruppo di governo AI.';
    await tx.execute(sql`
      update tasks set status = 'done', outcome = 'approve', outcome_rationale = ${rationale}, completed_by = ${USER.paolo}, completed_at = ${approvedAt}
      where tenant_id = ${TENANT.alfa} and id = ${CONNECTION_IDS.col01Task}`);
    await tx.execute(sql`
      update integration_connections set status = 'active', approved_by = ${USER.paolo}, approved_at = ${approvedAt}, version = version + 1, last_changed_at = ${approvedAt}
      where tenant_id = ${TENANT.alfa} and id = ${CONNECTION_IDS.col01}`);
    await recordEvent(tx, PAOLO, TENANT.alfa, {
      action: 'integration.approved',
      entityType: 'integration_connection',
      entityId: CONNECTION_IDS.col01,
      summary: 'Collegamento COL-01 approvato: gli avvisi scelti partono verso il canale',
      rationale,
      after: { status: 'active', taskId: CONNECTION_IDS.col01Task, events: col01Events },
    });
    const sends: { kind: ChatEventKind; module: string; due: string | null; when: Date }[] = [
      { kind: 'decision_waiting', module: 'oversight', due: addDays(day, 4), when: at(d(5), '08:30') },
      { kind: 'overdue', module: 'vendors', due: null, when: at(d(3), '07:00') },
      { kind: 'decision_waiting', module: 'vendors', due: addDays(day, 6), when: at(d(1), '14:20') },
    ];
    for (const s of sends) {
      const t = chatText(s.kind, { module: s.module, dueDate: s.due, appBaseUrl: k.appBaseUrl });
      await tx.execute(sql`
        insert into outbound_deliveries (tenant_id, connection_id, event_kind, text, link_path, status, attempts, next_attempt_at, created_at, sent_at)
        values (${TENANT.alfa}, ${CONNECTION_IDS.col01}, ${s.kind}, ${t.text}, ${t.linkPath}, 'sent', 1, ${s.when}, ${s.when}, ${s.when})`);
    }
    await tx.execute(sql`update integration_connections set last_sent_at = ${sends[sends.length - 1].when} where tenant_id = ${TENANT.alfa} and id = ${CONNECTION_IDS.col01}`);
    log.push('Alfa: COL-01 «Canale governo AI» (Microsoft Teams) attivo, approvato da Paolo Greco, 3 invii simulati');

    // COL-02: in attesa di approvazione, attività di decisione a Paolo Greco
    const col02Events: ChatEventKind[] = ['decision_waiting', 'deadline_soon'];
    const dest2 = await insert({ id: CONNECTION_IDS.col02, code: 'COL-02', provider: 'slack', label: 'Canale acquisti', url: DEMO_DESTINATION.col02, events: col02Events, created: at(d(2), '11:00'), tested: at(d(2), '11:03') });
    await submit({ id: CONNECTION_IDS.col02, taskId: CONNECTION_IDS.col02Task, code: 'COL-02', label: 'Canale acquisti', provider: 'slack', events: col02Events, hostHint: dest2.hostHint, fingerprint: dest2.fingerprint, when: at(d(2), '11:06'), due: addDays(day, 3) });
    await enqueueNotification(tx, TENANT.alfa, {
      userIds: [USER.paolo],
      event: 'integration.decision_needed',
      title: `Ti si chiede di approvare il collegamento «Canale acquisti» verso un canale della chat aziendale. Usciranno solo ${col02Events.length} tipi di avviso, senza nomi.`,
      urgent: false,
      link: { kind: 'task', id: CONNECTION_IDS.col02Task },
    });
    log.push('Alfa: COL-02 «Canale acquisti» (Slack) in attesa di approvazione, attività a Paolo Greco');
  });
  return log;
}

export async function upgradeConnections(adminUrl: string): Promise<string[]> {
  assertDevelopmentEnv('Lo script dimostrativo');
  const pool = new pg.Pool({ connectionString: adminUrl, max: 2 });
  pg.types.setTypeParser(1082, (v: string) => v);
  const db = drizzle(pool, { schema }) as unknown as Db;
  try {
    const all = rows<{ id: string }>(await db.execute(sql`select id from tenants`));
    if (!all.some((t) => t.id === TENANT.alfa) || !all.some((t) => t.id === TENANT.beta)) {
      return ['Organizzazioni dimostrative Alfa/Beta assenti: nessun dato dimostrativo aggiunto'];
    }
    return await seedConnectionsDemo(db);
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('seed', 'connections-demo.ts'));
if (isMain) {
  if (process.env.REFERENCE_DATE?.trim()) setReferenceDate(process.env.REFERENCE_DATE.trim());
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) {
    console.error('DATABASE_ADMIN_URL non impostata');
    process.exit(1);
  }
  upgradeConnections(url)
    .then((l) => console.log(l.join('\n')))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
