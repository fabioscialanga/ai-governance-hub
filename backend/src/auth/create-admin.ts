/**
 * Primo amministratore degli accessi di un tenant.
 *
 *   npm run auth:create-admin -- --tenant <uuid|nome esatto> --email <e-mail> [--name "Nome Cognome"] [--role access_admin] [--reset-mfa]
 *
 * giro 24 (T-230): PRIMO AVVIO in un'organizzazione vera. Il ruolo predefinito di una persona nuova è
 * `access_admin` («amministratore degli accessi» SENZA ruolo di governo): crea e nomina le persone, ma non è mai parte
 * di una decisione di governo, quindi le origini che genera non tolgono a nessuno la possibilità di decidere. Se si
 * indica un ruolo di governo (es. --role caio), le persone che questo amministratore crea o nomina non potranno decidere
 * sulle sue richieste per 12 mesi, né lui sulle loro: il comando lo scrive in chiaro.
 *
 * È anche la via di RECUPERO quando l'unico amministratore di un tenant è chiuso fuori (password dimenticata, sessione
 * rubata che ha cambiato le cose, telefono perso con --reset-mfa): lo esegue chi gestisce il server (serve l'accesso al
 * database come proprietario), riattiva l'account, chiude le sue sessioni, revoca i dispositivi riconosciuti e stampa
 * un collegamento di reimpostazione. Le API non lo permettono a nessuno su sé stesso (T-158, T-165).
 *
 * Usa DATABASE_ADMIN_URL, che DEVE essere l'utente proprietario dello schema (o un superutente): T-172, con le
 * credenziali applicative (`agh_app`, quelle del server) il comando si rifiuta. Nel registro (`auth.admin_bootstrapped`)
 * annota se il secondo fattore è stato azzerato, l'utente del database, l'utente del sistema operativo e la macchina
 * da cui è stato eseguito. Annulla anche collegamenti e sfide aperte dell'utente. Se l'utente
 * con quell'e-mail esiste nel tenant lo promuove, altrimenti lo crea (serve --name). L'account non ha password: il
 * collegamento d'invito è stampato UNA SOLA VOLTA su questo terminale (mai nei log, solo l'hash nel database).
 * Funziona anche in produzione (è il modo previsto per il primo accesso); richiede AUTH_PUBLIC_BASE_URL corretto.
 */
import 'dotenv/config';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadConfig } from '../config.js';
import { randomToken, sha256hex } from './crypto.js';
import { normalizeEmail } from './service.js';
import { ADMIN_ORIGIN_WARNING } from '../domain/admin-warning.js';

const ROLES = ['access_admin', 'caio', 'system_owner', 'compliance', 'security', 'procurement', 'auditor', 'hr', 'board'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** Chi esegue il comando (T-172): utente del sistema operativo e nome della macchina, ripuliti e accorciati. */
function operatorInfo(): { osUser: string; host: string } {
  const clean = (v: string | undefined) => (v ?? '').replace(/[^\p{L}\p{N}._@\-]/gu, '').slice(0, 64) || 'sconosciuto';
  let user: string | undefined;
  try {
    user = os.userInfo().username;
  } catch {
    user = process.env.USERNAME ?? process.env.USER;
  }
  let host: string | undefined;
  try {
    host = os.hostname();
  } catch {
    host = undefined;
  }
  return { osUser: clean(user), host: clean(host) };
}

export type CreateAdminInput = { tenant: string; email: string; name?: string; role?: string; resetMfa?: boolean;
  /** giro 30 (R28-5): false = la persona NON diventa amministratore degli accessi (vertice creato dal primo avvio) */
  admin?: boolean;
  /** giro 36: «setup» = primo avvio di un'organizzazione appena creata; altrimenti comando di recupero (predefinito) */
  mode?: 'setup' | 'recovery' };
export type CreateAdminResult = { tenantId: string; userId: string; tenantName: string; userName: string; link: string; expiresAt: Date; purpose: 'invite' | 'reset'; role: string; originWarning: string | null };

/** Comando da riga di comando: una connessione e una transazione proprie. */
export async function createAdmin(adminUrl: string, o: CreateAdminInput): Promise<CreateAdminResult> {
  const pool = new pg.Pool({ connectionString: adminUrl, max: 1 });
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await createAdminWith(c, o);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
    await pool.end();
  }
}

/**
 * Giro 29: lo stesso lavoro dentro una transazione GIÀ APERTA da chi chiama (il primo avvio crea organizzazione e
 * amministratore in una sola transazione). Non apre né chiude transazioni: se qualcosa va storto chi chiama annulla tutto.
 */
export async function createAdminWith(c: pg.ClientBase, o: CreateAdminInput): Promise<CreateAdminResult> {
  const cfg = loadConfig();
  const email = normalizeEmail(o.email);
  if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 254) throw new Error('E-mail non valida');
  const role = o.role ?? 'access_admin';
  if (!ROLES.includes(role)) throw new Error(`Ruolo non valido: ${role}`);
  const operator = operatorInfo();
  const asAdmin = o.admin !== false;
  const setupMode = o.mode === 'setup';
  {
    // T-172: solo il proprietario dello schema (o un superutente), mai le credenziali applicative del server
    const who = (
      await c.query(
        `select current_user as db_user, pg_get_userbyid(cl.relowner) as owner, r.rolsuper as superuser
         from pg_class cl join pg_roles r on r.rolname = current_user
         where cl.oid = to_regclass('auth_accounts')`,
      )
    ).rows[0] as { db_user: string; owner: string; superuser: boolean } | undefined;
    if (!who) throw new Error('Tabella auth_accounts non trovata: applicare prima le migrazioni');
    if (who.db_user !== who.owner && !who.superuser) {
      throw new Error(
        `Credenziali del database non ammesse: serve il proprietario dello schema (${who.owner}), non l'utente «${who.db_user}». Impostare DATABASE_ADMIN_URL con le credenziali del proprietario`,
      );
    }
    const t = (
      await c.query(UUID.test(o.tenant) ? 'select id, name from tenants where id = $1' : 'select id, name from tenants where name = $1', [o.tenant])
    ).rows;
    if (t.length !== 1) throw new Error(`Tenant non trovato (o nome ambiguo): ${o.tenant}`);
    const tenant = t[0];
    await c.query(`select set_config('app.tenant_id', $1, true)`, [tenant.id]);
    let user = (await c.query('select id, name from users where tenant_id = $1 and lower(btrim(email)) = $2', [tenant.id, email])).rows[0];
    if (!user) {
      if (!o.name?.trim()) throw new Error('Utente inesistente nel tenant: indica --name per crearlo');
      user = (
        await c.query('insert into users (tenant_id, name, email, role) values ($1, $2, $3, $4) returning id, name', [tenant.id, o.name.trim(), email, role])
      ).rows[0];
    }
    await c.query(`select set_config('app.auth_lookup', $1, true)`, [email]);
    // giro 31 (R30-1 b): una riattivazione da console resta nel registro come cambio dal punto unico (db.access_state_changed)
    await c.query(`select set_config('app.access_change', 'on', true)`);
    const clash = (await c.query('select user_id from auth_accounts where email_normalized = $1 and user_id <> $2', [email, user.id])).rows[0];
    if (clash) throw new Error('E-mail già usata da un altro account di accesso');
    await c.query(
      `insert into auth_accounts (user_id, tenant_id, email_normalized, is_admin) values ($1, $2, $3, $4)
       on conflict (user_id) do update set is_admin = auth_accounts.is_admin or $4, disabled_at = null, updated_at = now()`,
      [user.id, tenant.id, email, asAdmin],
    );
    // Recupero di un tenant il cui amministratore è chiuso fuori (T-165): con --reset-mfa si azzera anche il secondo
    // fattore (telefono perso). In ogni caso le sessioni aperte si chiudono e i dispositivi riconosciuti sono revocati:
    // chi avesse in mano una sessione dell'amministratore la perde.
    if (o.resetMfa) {
      await c.query(
        `update auth_accounts set mfa_secret_enc = null, mfa_pending_enc = null, mfa_pending_at = null, mfa_enabled_at = null,
           mfa_last_step = null, updated_at = now() where user_id = $1`,
        [user.id],
      );
      await c.query('delete from auth_recovery_codes where user_id = $1', [user.id]);
    }
    await c.query('update auth_accounts set device_epoch = device_epoch + 1 where user_id = $1', [user.id]);
    await c.query(`update auth_sessions set revoked_at = now(), revoked_reason = 'admin_bootstrap' where user_id = $1 and revoked_at is null`, [user.id]);
    const hasPassword = (await c.query('select password_hash is not null as p from auth_accounts where user_id = $1', [user.id])).rows[0].p;
    const purpose = hasPassword ? 'reset' : 'invite';
    await c.query('update auth_tokens set revoked_at = now() where user_id = $1 and used_at is null and revoked_at is null', [user.id]);
    // T-172: anche le sfide aperte (secondo fattore in corso) non valgono più
    await c.query('update auth_challenges set consumed_at = now() where user_id = $1 and consumed_at is null', [user.id]);
    const token = randomToken(32);
    const ttl = purpose === 'invite' ? cfg.auth.inviteTtlHours * 3600 : cfg.auth.resetTtlMinutes * 60;
    const exp = (
      await c.query(
        `insert into auth_tokens (tenant_id, user_id, token_hash, purpose, expires_at) values ($1, $2, $3, $4, now() + make_interval(secs => $5))
         returning expires_at`,
        [tenant.id, user.id, sha256hex(token), purpose, ttl],
      )
    ).rows[0].expires_at as Date;
    await c.query(
      `insert into audit_events (tenant_id, actor_id, actor_name, actor_role, auth_method, action, entity_type, entity_id, summary, after)
       values ($1, null, 'Sistema', null, 'cli', 'auth.admin_bootstrapped', 'user', $2, $3, $4)`,
      [
        tenant.id,
        user.id,
        // giro 36: testo onesto. Il primo avvio non è un «cambio diretto nel database»; il recupero lo dice per nome.
        `${
          setupMode
            ? asAdmin
              ? 'Primo amministratore degli accessi creato durante l’installazione, da riga di comando'
              : 'Persona creata durante l’installazione, da riga di comando (senza amministrazione degli accessi)'
            : asAdmin
              ? 'Amministratore degli accessi ripristinato da riga di comando, con il comando di recupero'
              : 'Persona impostata da riga di comando, con il comando di recupero (senza amministrazione degli accessi)'
        }: ${user.name}${o.resetMfa ? ' (secondo fattore azzerato)' : ''}; eseguito da ${operator.osUser}@${operator.host}`,
        JSON.stringify({ purpose, expiresAt: exp, resetMfa: !!o.resetMfa, accessAdmin: asAdmin, firstSetup: setupMode, dbUser: who.db_user, osUser: operator.osUser, host: operator.host }),
      ],
    );
    const userRole = (await c.query('select role::text as role from users where id = $1', [user.id])).rows[0].role as string;
    // l'avviso sulle origini vale solo se l'organizzazione ha acceso il governo rigoroso degli accessi (giro 29)
    const strict = !!(await c.query('select strict_access_governance as s from tenants where id = $1', [tenant.id])).rows[0]?.s;
    return { tenantId: tenant.id as string, userId: user.id as string, tenantName: tenant.name as string, userName: user.name as string, link: `${cfg.auth.publicBaseUrl}/password/imposta/${token}`, expiresAt: exp, purpose, role: userRole, originWarning: userRole === 'access_admin' || !strict ? null : ADMIN_ORIGIN_WARNING };
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const url = process.env.DATABASE_ADMIN_URL;
  const tenant = arg('tenant');
  const email = arg('email');
  if (!url || !tenant || !email) {
    console.error('Uso: npm run auth:create-admin -- --tenant <uuid|nome> --email <e-mail> [--name "Nome Cognome"] [--role access_admin]  (serve DATABASE_ADMIN_URL)');
    process.exit(1);
  }
  createAdmin(url, { tenant, email, name: arg('name'), role: arg('role'), resetMfa: process.argv.includes('--reset-mfa') })
    .then((r) => {
      // unica uscita del collegamento: questo terminale (non un file di log)
      process.stdout.write(
        `Amministratore degli accessi: ${r.userName} (${r.tenantName}).\n` +
          `Collegamento ${r.purpose === 'invite' ? "d'invito" : 'di reimpostazione'} (mostrato una sola volta, scade ${new Date(r.expiresAt).toISOString()}):\n${r.link}\n` +
          (r.originWarning ? `Attenzione: ${r.originWarning}\n` : ''),
      );
    })
    .catch((e) => {
      console.error(`Errore: ${(e as Error).message}`);
      process.exit(1);
    });
}
