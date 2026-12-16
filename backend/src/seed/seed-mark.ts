/**
 * Giro 38 — voce «dati dimostrativi caricati dal comando di seme».
 *
 * Il seme scrive come PROPRIETARIO dello schema persone con ruoli di governo e amministratori: il database registra quei
 * cambi (`db.role_or_admin_changed`, `db.access_state_changed`) e la vista «Sicurezza degli accessi» li mostrava come
 * «cambiati direttamente nel database». Questa voce, scritta nella STESSA transazione dal proprietario, li fa riconoscere
 * come dati dimostrativi (stesse garanzie del primo avvio, giro 36: chi scrive lo dice il database con
 * `db_session_user`; scritta con le credenziali dell'applicazione non copre niente ed è «da guardare»).
 * Il seme rifiuta NODE_ENV=production (`assertDevelopmentEnv`).
 */
export const SEED_LOADED_ACTION = 'seed.demo_loaded';

/** Testo SQL con parametri $1 (organizzazione) e $2 (che cosa): per `pg` e per `drizzle` (`sql.raw` non serve). */
export const SEED_LOADED_SQL = `insert into audit_events (tenant_id, actor_name, auth_method, action, entity_type, entity_id, summary, after)
  values ($1::uuid, 'Sistema', 'cli', '${SEED_LOADED_ACTION}', 'tenant', $1::uuid,
          'Dati dimostrativi caricati dal comando di seme (npm run db:seed): ' || $2::text, jsonb_build_object('what', $2::text))`;
