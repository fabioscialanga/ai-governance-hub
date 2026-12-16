/**
 * Invio delle e-mail — coda d'uscita (tabella `email_outbox`, migrazione 0043).
 *
 * Le righe si scrivono nella STESSA transazione che crea l'avviso (aggancio `registerNotificationSender`) o il
 * collegamento d'accesso: se la transazione si annulla, non parte niente; se va a buon fine, l'e-mail partirà anche
 * dopo un riavvio. Il lavoro `worker.ts` le svuota fuori dalle transazioni delle richieste.
 *
 * Che cosa si spedisce:
 * - avvisi di SICUREZZA (`isSecurityEvent`): sempre, anche con la preferenza «niente»;
 * - avvisi urgenti: con le preferenze `urgent` (predefinita), `daily` e `all`;
 * - gli altri: subito con `all`; nel riepilogo giornaliero con `daily`; mai con `urgent` o `none`;
 * - collegamenti d'invito e di reimpostazione: alla sola persona interessata (token cifrato fino all'invio);
 * - conferma di «password dimenticata»: alla persona, senza collegamento, al più una all'ora.
 * Con l'invio spento non si scrive niente: la piattaforma funziona come prima.
 * Giro 33: «acceso» = posta del server OPPURE posta dell'organizzazione (tenant-mail.ts) per avvisi, riepiloghi e
 * conferma di «password dimenticata»; collegamenti e codici d'accesso SOLO con la posta del server (`emailEnabled`).
 * Giro 34: anche i collegamenti d'invito e di reimpostazione con la posta dell'organizzazione, ma SOLO con il governo
 * rigoroso degli accessi spento (`accessLinkRoute`); i codici d'attivazione restano sempre e solo del server. Un
 * collegamento spedito dalla posta dell'organizzazione non è mai «pulito» (chi ha scelto quel server di posta avrebbe
 * potuto leggerlo): consegna `email_unconfirmed` e origine per chi ha scelto il server di posta.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { Executor, Tx } from '../db/client.js';
import { registerNotificationSender, type NotificationRow } from '../notifications/index.js';
import { encryptSecret, sha256hex } from '../auth/crypto.js';
import { now as clockNow } from '../util/clock.js';
import type { EmailConfig } from './config.js';
import { EMAIL_PREFS, isSecurityEvent, type EmailPref } from './templates.js';
import { accessLinkRoute, mailChosenBy, mailStampNow, tenantMailOn } from './tenant-mail.js';

type Runtime = { cfg: EmailConfig; key: Buffer | null };
let runtime: Runtime | null = null;

/** Imposta la configurazione dell'invio per il processo (buildApp; il giro da riga di comando senza chiave). */
export function configureEmail(cfg: EmailConfig, key: Buffer | null): void {
  runtime = { cfg, key };
}
export const emailEnabled = (): boolean => !!runtime?.cfg.enabled;
export const emailRuntime = (): Runtime | null => runtime;

const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;
export const uuidList = (ids: string[]): SQL => sql`(${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`;
export const linkAad = (tenantId: string, userId: string) => `email-outbox:${tenantId}:${userId}`;

/* ------------------------------------------------------------------ preferenze */

export async function getEmailPref(db: Executor, tenantId: string, userId: string): Promise<EmailPref> {
  const [r] = rows<{ email: EmailPref }>(await db.execute(sql`select email from notification_preferences where tenant_id = ${tenantId} and user_id = ${userId}`));
  return r?.email ?? 'urgent';
}

export async function setEmailPref(db: Executor, tenantId: string, userId: string, pref: EmailPref): Promise<EmailPref> {
  if (!EMAIL_PREFS.includes(pref)) throw new Error('preferenza non valida');
  await db.execute(sql`
    insert into notification_preferences (tenant_id, user_id, email, updated_at) values (${tenantId}, ${userId}, ${pref}, ${clockNow()})
    on conflict (tenant_id, user_id) do update set email = excluded.email, updated_at = excluded.updated_at`);
  return pref;
}

/** Va spedito subito? (Il riepilogo giornaliero raccoglie gli altri con `daily`.) */
export function sendsNow(pref: EmailPref, urgent: boolean, security: boolean): boolean {
  if (security) return true;
  if (pref === 'all') return true;
  if (pref === 'none') return false;
  return urgent; // urgent, daily
}

/* ------------------------------------------------------------------ avvisi */

async function queueNotifications(db: Executor, list: NotificationRow[]): Promise<void> {
  if (list.length === 0) return;
  const at = clockNow();
  const byTenant = new Map<string, NotificationRow[]>();
  for (const n of list) byTenant.set(n.tenantId, [...(byTenant.get(n.tenantId) ?? []), n]);
  for (const [tenantId, ns] of byTenant) {
    // giro 33: posta del server oppure posta dell'organizzazione (area amministrativa)
    if (!runtime?.cfg.enabled && !(await tenantMailOn(db, tenantId))) continue;
    const users = [...new Set(ns.map((n) => n.userId))];
    const prefs = new Map(
      rows<{ user_id: string; email: EmailPref }>(await db.execute(sql`select user_id, email from notification_preferences where tenant_id = ${tenantId} and user_id in ${uuidList(users)}`)).map((r) => [r.user_id, r.email]),
    );
    const queued: string[] = [];
    for (const n of ns) {
      const security = isSecurityEvent(n.event);
      if (!sendsNow(prefs.get(n.userId) ?? 'urgent', n.urgent, security)) continue;
      await db.execute(sql`
        insert into email_outbox (tenant_id, user_id, kind, notification_id, event, urgent, security, link_kind, link_id, next_attempt_at, created_at)
        values (${tenantId}, ${n.userId}, 'notification', ${n.id}, ${n.event.slice(0, 100)}, ${n.urgent}, ${security}, ${n.linkKind ?? null}, ${n.linkId ?? null}, ${at}, ${at})`);
      queued.push(n.id);
    }
    if (queued.length) await db.execute(sql`update notifications set delivery_status = 'queued' where tenant_id = ${tenantId} and id in ${uuidList(queued)}`);
  }
}

// un solo aggancio per processo; con l'invio spento non fa niente
registerNotificationSender(queueNotifications);

/* ------------------------------------------------------------------ collegamenti d'accesso */

export type AccessLinkInput = { tenantId: string; userId: string; token: string; purpose: 'invite' | 'reset'; expiresAt: Date; selfService?: boolean };

/**
 * Accoda il collegamento d'invito o di reimpostazione per la SOLA persona interessata. Il token è cifrato (AES-GCM,
 * legato a organizzazione e persona) e si cancella dalla coda appena l'e-mail parte o viene abbandonata.
 */
export async function enqueueAccessLink(tx: Tx, a: AccessLinkInput, via: 'server' | 'organization' = 'server'): Promise<void> {
  const rt = runtime;
  if (!rt || (via === 'server' && !rt.cfg.enabled)) throw new Error('invio delle e-mail spento');
  if (!rt.key) throw new Error('chiave dei segreti assente: il collegamento non si può accodare');
  const at = clockNow();
  // giro 35 (R34-1): per la posta dell'organizzazione si scrive QUALE configurazione c'era (impronta) e chi l'aveva
  // scelta: il giro d'invio spedisce solo se è ancora quella, e registra l'origine per chi ha scelto il server usato
  let mail: { by: string | null; stamp: string } | null = null;
  if (via === 'organization') {
    mail = await mailStampNow(tx, a.tenantId);
    if (!mail) throw new Error('posta dell’organizzazione spenta: il collegamento non si può accodare');
  }
  // un collegamento nuovo annulla quelli precedenti (issueToken): anche le e-mail non ancora partite
  await tx.execute(sql`
    update email_outbox set status = 'skipped', secret_enc = null, lease_until = null, last_error = 'sostituito da un collegamento più recente'
    where tenant_id = ${a.tenantId} and user_id = ${a.userId} and kind = 'access_link' and status = 'pending'`);
  await tx.execute(sql`
    insert into email_outbox (tenant_id, user_id, kind, event, urgent, security, params, secret_enc, next_attempt_at, created_at)
    values (${a.tenantId}, ${a.userId}, 'access_link', ${a.purpose === 'invite' ? 'auth.invite_link' : 'auth.reset_link'}, true, true,
      ${JSON.stringify({ purpose: a.purpose, expiresAt: a.expiresAt.toISOString(), via, ...(a.selfService ? { selfService: true } : {}), ...(mail ? { mailBy: mail.by, mailStamp: mail.stamp } : {}) })}::jsonb, ${encryptSecret(rt.key, a.token, linkAad(a.tenantId, a.userId))}, ${at}, ${at})`);
  // giro 26 (T-233): spedito all'indirizzo della persona. Pulito solo se l'indirizzo l'ha confermato lei; altrimenti
  // (indirizzo scelto da un altro) vale come collegamento tornato a chi l'ha scelto e non conferma nulla.
  // giro 34: dalla posta dell'organizzazione mai pulito (il server di posta lo sceglie un amministratore)
  await tx.execute(sql`update auth_tokens t set delivery = case when a.email_confirmed_at is not null and ${via} = 'server' then 'email_confirmed' else 'email_unconfirmed' end
    from auth_accounts a where a.user_id = t.user_id and t.user_id = ${a.userId} and t.token_hash = ${sha256hex(a.token)}`);
}

/**
 * Giro 27 (T-235): accoda il CODICE di attivazione per la sola persona interessata (indirizzo confermato da lei), cifrato
 * fino all'invio come i collegamenti. Il collegamento, l'altra metà, lo consegna di persona chi ha confermato.
 */
export async function enqueueActivationCode(tx: Tx, a: { tenantId: string; userId: string; code: string; tokenId: string; expiresAt: Date }): Promise<void> {
  const rt = runtime;
  if (!rt?.cfg.enabled) throw new Error('invio delle e-mail spento');
  if (!rt.key) throw new Error('chiave dei segreti assente: il codice non si può accodare');
  const at = clockNow();
  await tx.execute(sql`
    update email_outbox set status = 'skipped', secret_enc = null, lease_until = null, last_error = 'sostituito da un codice più recente'
    where tenant_id = ${a.tenantId} and user_id = ${a.userId} and kind = 'activation_code' and status = 'pending'`);
  await tx.execute(sql`
    insert into email_outbox (tenant_id, user_id, kind, event, urgent, security, params, secret_enc, next_attempt_at, created_at)
    values (${a.tenantId}, ${a.userId}, 'activation_code', 'auth.activation_code', true, true,
      ${JSON.stringify({ tokenId: a.tokenId, expiresAt: a.expiresAt.toISOString() })}::jsonb, ${encryptSecret(rt.key, a.code, `activation-code:${a.tenantId}:${a.userId}`)}, ${at}, ${at})`);
}

/**
 * Punto d'aggancio per chi genera un collegamento (amministrazione degli accessi): con l'invio acceso il collegamento
 * va per e-mail alla persona interessata e NON si restituisce a nessuno (`link: null`, `deliveredTo: 'email'`); con
 * l'invio spento resta tutto come prima (`deliveredTo: null`: chi chiama tiene il proprio valore).
 */
export async function deliverAccessLink(tx: Tx, a: AccessLinkInput & { link: string }): Promise<{ link: string | null; deliveredTo: 'email' | null; via: 'server' | 'organization' | null }> {
  const via = await accessLinkRoute(tx, a.tenantId);
  if (!via) return { link: a.link, deliveredTo: null, via: null };
  await enqueueAccessLink(tx, a, via);
  await originForUnconfirmedEmail(tx, a.userId, a.purpose);
  // giro 34: chi ha scelto il server di posta dell'organizzazione avrebbe potuto leggere il collegamento → origine
  if (via === 'organization') {
    const by = await mailChosenBy(tx, a.tenantId);
    if (by && by !== a.userId) {
      await tx.execute(sql`select agh_record_origin(${a.userId}::uuid, ${by}::uuid, ${a.purpose === 'invite' ? 'invite' : 'credential_reset'}, 'tenant_mail', ${clockNow().toISOString()}::timestamptz)`);
    }
  }
  return { link: null, deliveredTo: 'email', via };
}

/**
 * Giro 34: i collegamenti ancora in coda per la posta dell'organizzazione non partono più (governo rigoroso acceso).
 * Giro 35: anche quando la posta dell'organizzazione cambia o viene tolta (R34-1). Con `revokeInFlight` (accensione della
 * modalità rigorosa, R34-3) i collegamenti che il giro d'invio sta spedendo proprio ora (`sending`) si ANNULLANO: anche
 * se l'e-mail esce, il collegamento non vale più. Il giro d'invio non riscrive mai `sent` su una riga `skipped`.
 */
export async function dropOrganizationAccessLinks(tx: Executor, tenantId: string, why: string, o: { revokeInFlight?: boolean } = {}): Promise<number> {
  const r = rows<{ id: string; user_id: string; was: string }>(
    await tx.execute(sql`
      update email_outbox o set status = 'skipped', secret_enc = null, lease_until = null, last_error = ${why}
      from (select id, status as was from email_outbox
            where tenant_id = ${tenantId} and kind = 'access_link' and status in ('pending', 'sending') and params->>'via' = 'organization' for update) s
      where o.id = s.id returning o.id, o.user_id, s.was`),
  );
  const inFlight = [...new Set(r.filter((x) => x.was === 'sending').map((x) => x.user_id))];
  if (o.revokeInFlight && inFlight.length) {
    await tx.execute(sql`
      update auth_tokens set revoked_at = now()
      where tenant_id = ${tenantId} and user_id in ${uuidList(inFlight)} and used_at is null and revoked_at is null and delivery = 'email_unconfirmed'`);
  }
  return r.length;
}

/**
 * giro 24 (T-231): l'indirizzo lo sceglie chi crea l'account. Finché la persona non conferma che è il suo
 * (`email_confirmed_at`, POST /me/email/confirm), un collegamento spedito «per e-mail» a quell'indirizzo conta come
 * collegamento che torna a chi l'ha scelto: origine (`invite` o `credential_reset`, rif. `email_unconfirmed`), con i
 * 12 mesi che ripartono da oggi. Chi l'ha scelto: `email_chosen_by` oppure, per gli account precedenti, chi ha creato
 * la persona (origine «create»). Nessuno (account da riga di comando) → nessuna origine.
 */
export async function originForUnconfirmedEmail(tx: Executor, userId: string, purpose: 'invite' | 'reset'): Promise<string | null> {
  const r = (
    await tx.execute(sql`
      select coalesce(a.email_chosen_by, (select o.origin_user_id from account_origins o where o.user_id = a.user_id and o.kind = 'create' order by o.created_at limit 1)) as chooser
      from auth_accounts a where a.user_id = ${userId} and a.email_confirmed_at is null`)
  ).rows as { chooser: string | null }[];
  const chooser = r[0]?.chooser ?? null;
  if (!chooser || chooser === userId) return null;
  await tx.execute(sql`select agh_record_origin(${userId}::uuid, ${chooser}::uuid, ${purpose === 'invite' ? 'invite' : 'credential_reset'}, 'email_unconfirmed', ${clockNow().toISOString()}::timestamptz)`);
  return chooser;
}

/* ------------------------------------------------------------------ password dimenticata */

/**
 * Conferma alla persona che la richiesta è arrivata (nessun collegamento: lo genera chi amministra, con le regole di
 * sempre). Chiamata DOPO la risposta, solo per account esistenti e attivi: tempi e risposta non cambiano. Al più una
 * all'ora per persona (chiave di idempotenza), oltre ai limiti di «password dimenticata».
 */
export async function enqueueForgotAck(tx: Tx, tenantId: string, userId: string): Promise<void> {
  if (!runtime?.cfg.enabled && !(await tenantMailOn(tx, tenantId))) return;
  const at = clockNow();
  await tx.execute(sql`
    insert into email_outbox (tenant_id, user_id, kind, event, urgent, security, dedupe_key, next_attempt_at, created_at)
    values (${tenantId}, ${userId}, 'forgot_ack', 'auth.password_reset_requested', true, true, ${`forgot:${at.toISOString().slice(0, 13)}`}, ${at}, ${at})
    on conflict do nothing`);
}
