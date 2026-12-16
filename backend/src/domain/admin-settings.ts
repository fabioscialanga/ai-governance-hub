/**
 * Giro 33 — regole comuni delle impostazioni dall'area amministrativa (chiave dell'assistente del Wizard, posta in
 * uscita dell'organizzazione). Scritte UNA volta qui e documentate in docs/contratto-api.md §0.34.0:
 *
 * - LEGGONO lo stato (mai i segreti) SOLO gli amministratori di sistema («Amministratore degli accessi»: chi ha
 *   installato con `npm run setup` e gli altri amministratori che nomina, con o senza ruolo di governo). Scelta del
 *   proprietario: sono configurazioni di chi installa. CAIO, Compliance, vertice e gli altri ruoli → 403 anche in
 *   lettura; a loro basta sapere se assistente e posta sono attivi (`GET /onboarding` → `assistant`, `mail`).
 * - CAMBIANO (salvare, sostituire, togliere, provare): solo l'amministratore degli accessi, con una SESSIONE vera
 *   (e-mail, password e secondo fattore, obbligatorio per chi amministra; la sola intestazione dimostrativa non basta) e
 *   un'autenticazione RECENTE (altrimenti 403 REAUTH_REQUIRED), con il token anti-CSRF come ogni richiesta con cookie.
 *   Il CAIO no: decide SE e QUANTO usare l'assistente (impostazioni e tetti del Wizard), non le credenziali tecniche.
 * - Nessuna seconda persona, con il governo rigoroso degli accessi acceso o spento: queste impostazioni non danno poteri
 *   nella piattaforma né su altre persone. In compenso: ogni cambio è nel registro (senza segreti), avvisa CAIO,
 *   Compliance e gli altri amministratori, ha un limite di frequenza per organizzazione; l'indirizzo del fornitore del
 *   modello è fissato dal server; i collegamenti e i codici d'accesso (inviti, reimpostazioni, codici di attivazione)
 *   NON passano mai dalla posta scelta dall'organizzazione, solo da quella del server (così chi amministra non può
 *   leggerli dal proprio server di posta e la «consegna a conoscenza divisa» resta intera).
 */
import type { FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import type { Principal } from '../auth/types.js';
import type { AuthService } from '../auth/service.js';
import { AppError, forbidden, unauthenticated } from '../errors.js';
import { enqueueNotification } from '../notifications/index.js';
import { isAdmin } from '../connections/service.js';
import { reauthRequired } from '../routes/auth.js';

const rows = <T>(r: unknown) => (r as { rows: T[] }).rows;

/** Può leggere lo stato? Solo gli amministratori di sistema. */
export async function assertSettingsReader(db: Tx, p: Principal, what: string): Promise<boolean> {
  const admin = await isAdmin(db, p.userId);
  if (!admin) throw forbidden(`${what}: la vede e la cambia solo l’amministratore di sistema (chi ha installato la piattaforma e gli amministratori che ha nominato)`);
  return admin;
}

/** Può cambiare? Amministratore degli accessi, sessione vera, autenticazione recente. */
export async function assertSettingsManager(db: Tx, p: Principal, req: FastifyRequest, auth: AuthService | undefined, what: string): Promise<void> {
  if (!(await isAdmin(db, p.userId))) throw forbidden(`${what}: la cambia l’amministratore degli accessi`);
  if (!req.authSession) {
    if (req.principal) throw new AppError(403, 'FORBIDDEN', `${what}: si cambia con un accesso con e-mail e password`, { reason: 'session_required' });
    throw unauthenticated();
  }
  if (auth && !auth.isRecentlyAuthenticated(req.authSession)) throw reauthRequired();
}

/** Limite di frequenza per organizzazione, contato sugli eventi del registro. */
export async function assertActionRate(db: Tx, tenantId: string, actions: string[], max: number, minutes: number, what: string): Promise<void> {
  const [{ n }] = rows<{ n: number }>(
    await db.execute(sql`select count(*)::int as n from audit_events where tenant_id = ${tenantId} and action in ${sql`(${sql.join(actions.map((a) => sql`${a}`), sql`, `)})`} and coalesce(recorded_at, occurred_at) > now() - make_interval(mins => ${minutes})`),
  );
  if (n >= max) throw new AppError(429, 'RATE_LIMITED', `${what}: al massimo ${max} ${minutes >= 60 ? 'all’ora' : `ogni ${minutes} minuti`} per organizzazione, riprova più tardi`, { max, windowMinutes: minutes });
}

/** Avviso ai ruoli di governo e agli altri amministratori. */
export async function notifySettingsChange(db: Tx, p: Principal, event: string, title: string, body: string): Promise<void> {
  const ids = rows<{ id: string }>(
    await db.execute(sql`
      select distinct u.id from users u left join auth_accounts a on a.user_id = u.id and a.disabled_at is null
      where u.tenant_id = ${p.tenantId} and u.active and u.id <> ${p.userId} and (u.role in ('caio', 'compliance') or coalesce(a.is_admin, false))`),
  ).map((x) => x.id);
  if (ids.length) await enqueueNotification(db, p.tenantId, { userIds: ids, event, title: title.slice(0, 300), body: body.slice(0, 1000), link: null });
}
