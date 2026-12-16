-- Accesso vero (contratto docs/contratto-api-auth.md, auth-0.1.1): account con password, sessioni lato server,
-- sfide del secondo fattore, collegamenti di invito/reimpostazione, codici di recupero, contatori dei tentativi.
-- Solo aggiuntiva: nessuna tabella o colonna esistente viene modificata.
--
-- Isolamento (RLS FORCE su ogni tabella con tenant_id). Il problema: la ricerca per e-mail (login) e per hash del token
-- (cookie di sessione, sfida, collegamento) avviene PRIMA di conoscere il tenant. Invece di una funzione SECURITY DEFINER,
-- la politica di LETTURA ammette, oltre alle righe del tenant impostato in `app.tenant_id`, la sola riga la cui chiave
-- coincide con `app.auth_lookup` (hash SHA-256 del segreto, oppure l'e-mail normalizzata per il login). Un errore di
-- filtro nel codice non può quindi esporre righe di altri tenant: senza conoscere il segreto (e quindi il suo hash) la
-- riga non è visibile. Scritture (INSERT/UPDATE/DELETE) ammesse solo nel tenant impostato.
-- Nelle tabelle: solo hash (token, sfide, codici di recupero) e segreti TOTP cifrati (AES-256-GCM, chiave fuori dal DB).

-- Controllo: l'utente della riga appartiene al tenant della riga (`users` non ha RLS ed è leggibile da agh_app).
CREATE OR REPLACE FUNCTION auth_check_user_tenant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users u WHERE u.id = NEW.user_id AND u.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'utente di un altro tenant' USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS auth_accounts (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  -- e-mail di accesso: minuscola e senza spazi; UNICA IN TUTTA L'ISTANZA (il login non conosce il tenant)
  email_normalized text NOT NULL CHECK (email_normalized = lower(btrim(email_normalized)) AND length(email_normalized) BETWEEN 3 AND 254),
  password_hash text,
  password_changed_at timestamptz,
  must_change_password boolean NOT NULL DEFAULT false,
  is_admin boolean NOT NULL DEFAULT false,
  disabled_at timestamptz,
  mfa_required boolean NOT NULL DEFAULT false,
  mfa_secret_enc text,
  mfa_pending_enc text,
  mfa_pending_at timestamptz,
  mfa_enabled_at timestamptz,
  mfa_last_step bigint,
  reset_requested_at timestamptz,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS auth_accounts_email_uq ON auth_accounts (email_normalized);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS auth_accounts_tenant_idx ON auth_accounts (tenant_id);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS auth_sessions_token_uq ON auth_sessions (token_hash);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON auth_sessions (tenant_id, user_id) WHERE revoked_at IS NULL;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS auth_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  id_hash text NOT NULL CHECK (id_hash ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK (kind IN ('mfa_verify', 'mfa_setup')),
  failures integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS auth_challenges_id_uq ON auth_challenges (id_hash);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS auth_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  purpose text NOT NULL CHECK (purpose IN ('invite', 'reset')),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS auth_tokens_hash_uq ON auth_tokens (token_hash);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS auth_tokens_user_idx ON auth_tokens (tenant_id, user_id) WHERE used_at IS NULL AND revoked_at IS NULL;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS auth_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  code_hash text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS auth_recovery_codes_uq ON auth_recovery_codes (user_id, code_hash);
--> statement-breakpoint

-- Contatori dei tentativi (login per e-mail e per IP, secondo fattore, collegamenti, password dimenticata).
-- Non sono dati di un tenant: la chiave è un hash (mai e-mail o IP in chiaro). Nessuna RLS (nessun tenant_id).
CREATE TABLE IF NOT EXISTS auth_throttle (
  key_hash text PRIMARY KEY CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  failures integer NOT NULL DEFAULT 0,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  lock_level integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  last_failure_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE TRIGGER auth_accounts_user_tenant BEFORE INSERT OR UPDATE ON auth_accounts FOR EACH ROW EXECUTE FUNCTION auth_check_user_tenant();
--> statement-breakpoint
CREATE TRIGGER auth_sessions_user_tenant BEFORE INSERT OR UPDATE ON auth_sessions FOR EACH ROW EXECUTE FUNCTION auth_check_user_tenant();
--> statement-breakpoint
CREATE TRIGGER auth_challenges_user_tenant BEFORE INSERT OR UPDATE ON auth_challenges FOR EACH ROW EXECUTE FUNCTION auth_check_user_tenant();
--> statement-breakpoint
CREATE TRIGGER auth_tokens_user_tenant BEFORE INSERT OR UPDATE ON auth_tokens FOR EACH ROW EXECUTE FUNCTION auth_check_user_tenant();
--> statement-breakpoint
CREATE TRIGGER auth_recovery_codes_user_tenant BEFORE INSERT OR UPDATE ON auth_recovery_codes FOR EACH ROW EXECUTE FUNCTION auth_check_user_tenant();
--> statement-breakpoint

-- RLS: lettura del tenant impostato oppure della sola riga con la chiave di ricerca; scritture solo nel tenant.
DO $$
DECLARE
  t text;
  k text;
BEGIN
  FOR t, k IN SELECT * FROM (VALUES
    ('auth_accounts', 'email_normalized'),
    ('auth_sessions', 'token_hash'),
    ('auth_challenges', 'id_hash'),
    ('auth_tokens', 'token_hash'),
    ('auth_recovery_codes', NULL)
  ) AS v(t, k) LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF k IS NULL THEN
      EXECUTE format(
        'CREATE POLICY auth_select ON %I FOR SELECT USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    ELSE
      EXECUTE format(
        'CREATE POLICY auth_select ON %I FOR SELECT USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid OR %I = nullif(current_setting(''app.auth_lookup'', true), ''''))',
        t, k);
    END IF;
    EXECUTE format(
      'CREATE POLICY auth_insert ON %I FOR INSERT WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    EXECUTE format(
      'CREATE POLICY auth_update ON %I FOR UPDATE USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
    EXECUTE format(
      'CREATE POLICY auth_delete ON %I FOR DELETE USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
  END LOOP;
END
$$;
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON auth_accounts TO agh_app;
    REVOKE DELETE, TRUNCATE ON auth_accounts FROM agh_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON auth_sessions, auth_challenges, auth_tokens, auth_recovery_codes, auth_throttle TO agh_app;
    REVOKE TRUNCATE ON auth_sessions, auth_challenges, auth_tokens, auth_recovery_codes, auth_throttle FROM agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
