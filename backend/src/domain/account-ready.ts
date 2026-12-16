/**
 * Giro 28 (T-236): un account «non pronto» non entra, non conferma, non decide e non riceve attività:
 * - credenziali azzerate in attesa della consegna (`credentials_handover_at`, giro 25);
 * - persona creata dall'applicazione (`account_origins.kind = 'create'`) che non ha MAI impostato la password
 *   (credenziali non ancora ritirate: «seggio mai attivato»).
 * Frammento SQL sull'alias `a` (auth_accounts); i punti che scelgono le persone lo usano tutti.
 */
import { sql } from 'drizzle-orm';

export const NOT_READY_TEXT =
  "(a.credentials_handover_at is not null or (a.password_hash is null and a.password_changed_at is null and exists (select 1 from account_origins o_nr where o_nr.user_id = a.user_id and o_nr.kind = 'create')))";
export const NOT_READY = sql.raw(NOT_READY_TEXT);
