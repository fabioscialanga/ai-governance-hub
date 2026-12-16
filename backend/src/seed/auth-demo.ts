/**
 * Account di accesso degli utenti demo (SOLO sviluppo/demo: `resetAndSeed` rifiuta NODE_ENV=production).
 * Stesse credenziali finte dei mock del frontend (`frontend/src/mocks/auth.ts`), così l'accesso vero si prova subito.
 *
 *   password di tutti: Accesso-Demo-2026 (pubblica: è anche nell'elenco delle password rifiutate per le nuove scelte)
 *   franco.serra@alfa.example  CAIO + amministratore degli accessi (al primo accesso attiva il secondo fattore: ruolo CAIO)
 *   anna.ricci@beta.example       CAIO + amministratrice di Beta (idem)
 *   laura.conti@alfa.example      secondo fattore attivo: segreto di sviluppo DEV_TOTP_SECRET; recupero K7QF-2M9X, P3LD-8WTR, Z5NB-4HCV
 *   marco.rinaldi@alfa.example    secondo fattore obbligatorio da attivare al primo accesso
 *   giulia.moretti@alfa.example   account disattivato
 *   paolo.greco@alfa.example      password provvisoria Provvisoria-2026 da cambiare al primo ingresso
 *   sara.vitale@alfa.example      invitata: /password/imposta/invito-valido
 *   davide.ruggiero@alfa.example  invito scaduto: /password/imposta/invito-scaduto
 *   /password/imposta/reimposta-valido: reimpostazione della password di Franco (valida 1 ora dal seed)
 */
import pg from 'pg';
import { assertDevelopmentEnv, loadConfig } from '../config.js';
import { encryptSecret, hashPassword, normalizeRecoveryCode, recoveryCodeHash, resolveMfaKey, sha256hex } from '../auth/crypto.js';
import { TENANT, USER } from './ids.js';
import { SEED_LOADED_SQL } from './seed-mark.js';

export const DEMO_PASSWORD = 'Accesso-Demo-2026';
export const DEMO_TEMP_PASSWORD = 'Provvisoria-2026';
/** Segreto TOTP di Laura Conti, solo per la demo (da inserire a mano in un'app di autenticazione). */
export const DEV_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
export const DEV_RECOVERY_CODES = ['K7QF-2M9X', 'P3LD-8WTR', 'Z5NB-4HCV'];
export const DEV_TOKENS = { inviteValid: 'invito-valido', inviteExpired: 'invito-scaduto', resetValid: 'reimposta-valido' };

let hashes: Promise<[string, string]> | null = null;

export async function seedAuthDemo(adminUrl: string): Promise<void> {
  assertDevelopmentEnv('Gli account demo (credenziali pubbliche)');
  const cfg = loadConfig();
  const key = resolveMfaKey(cfg);
  // due hash per processo (la demo li riusa tra gli utenti: dati finti, mai in produzione)
  hashes ??= Promise.all([hashPassword(DEMO_PASSWORD, cfg.auth.argon2), hashPassword(DEMO_TEMP_PASSWORD, cfg.auth.argon2)]);
  const [demoHash, tempHash] = await hashes;
  const pool = new pg.Pool({ connectionString: adminUrl, max: 1 });
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const users = (await c.query(`select id, tenant_id, email from users where tenant_id = any($1::uuid[])`, [[TENANT.alfa, TENANT.beta]])).rows;
    for (const tenant of [TENANT.alfa, TENANT.beta]) {
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tenant]);
      for (const u of users.filter((x) => x.tenant_id === tenant)) {
        const invited = u.id === USER.sara || u.id === USER.davide;
        const temp = u.id === USER.paolo;
        await c.query(
          `insert into auth_accounts (user_id, tenant_id, email_normalized, password_hash, password_changed_at, must_change_password, is_admin, disabled_at, mfa_required)
           values ($1, $2, lower(btrim($3)), $4, case when $4::text is null then null else now() end, $5, $6, $7, $8)
           on conflict (user_id) do nothing`,
          [
            u.id,
            tenant,
            u.email,
            invited ? null : temp ? tempHash : demoHash,
            temp,
            u.id === USER.fserra || u.id === USER.anna,
            u.id === USER.giulia ? new Date() : null,
            u.id === USER.marco,
          ],
        );
      }
      // giro 38: gli amministratori (e l'account già disattivato) li registra anche il database; questa voce, nella stessa
      // transazione, li fa riconoscere come dati dimostrativi (seed-mark.ts)
      await c.query(SEED_LOADED_SQL, [tenant, 'account di accesso di prova']);
    }
    await c.query(`select set_config('app.tenant_id', $1, true)`, [TENANT.alfa]);
    await c.query(`update auth_accounts set mfa_secret_enc = $2, mfa_enabled_at = now() where user_id = $1`, [
      USER.laura,
      encryptSecret(key, DEV_TOTP_SECRET, `totp:${USER.laura}`),
    ]);
    for (const code of DEV_RECOVERY_CODES) {
      await c.query(`insert into auth_recovery_codes (tenant_id, user_id, code_hash) values ($1, $2, $3) on conflict do nothing`, [
        TENANT.alfa,
        USER.laura,
        recoveryCodeHash(key, normalizeRecoveryCode(code)),
      ]);
    }
    const tok = (token: string, user: string, purpose: string, interval: string) =>
      c.query(
        `insert into auth_tokens (tenant_id, user_id, token_hash, purpose, expires_at) values ($1, $2, $3, $4, now() + $5::interval)
         on conflict (token_hash) do nothing`,
        [TENANT.alfa, user, sha256hex(token), purpose, interval],
      );
    await tok(DEV_TOKENS.inviteValid, USER.sara, 'invite', '72 hours');
    await tok(DEV_TOKENS.inviteExpired, USER.davide, 'invite', '-2 hours');
    await tok(DEV_TOKENS.resetValid, USER.fserra, 'reset', '1 hour');
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
    await pool.end();
  }
}
