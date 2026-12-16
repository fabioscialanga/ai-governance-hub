-- Giro 33: impostazioni dall'area amministrativa, per organizzazione (contratto 0.34.0):
--   1. chiave dell'assistente del Wizard (`wizard_ai_tenant_keys`);
--   2. posta in uscita dell'organizzazione (`tenant_mail_settings`), in fondo al file.
-- NESSUNA CONVERSIONE DI DATI: solo tabelle nuove, vincoli, funzioni e permessi. Ordine: dopo 0062.
--
-- `wizard_ai_tenant_keys`: al più una riga per organizzazione. La chiave del fornitore del modello è un SEGRETO: sta solo
-- cifrata (AES-256-GCM, chiave della piattaforma fuori dal database: la stessa dei collegamenti, OUTBOUND_ENCRYPTION_KEY,
-- da cui il server deriva una sottochiave propria) in `secret_ciphertext`/`secret_nonce`. agh_app NON ha il permesso di
-- leggere queste due colonne (permessi per colonna, come per i collegamenti): le legge solo la funzione
-- `agh_assistant_key_secret` (SECURITY DEFINER), solo per l'organizzazione della sessione, per la chiamata al modello.
-- Togliere la chiave = cifrato cancellato (la riga resta per dire chi l'ha tolta e quando). agh_app: mai DELETE.

CREATE TABLE IF NOT EXISTS wizard_ai_tenant_keys (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id),
  secret_ciphertext bytea,
  secret_nonce bytea,
  key_version smallint NOT NULL DEFAULT 1 CHECK (key_version >= 1),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((secret_ciphertext IS NULL) = (secret_nonce IS NULL)),
  CHECK (secret_ciphertext IS NULL OR octet_length(secret_ciphertext) BETWEEN 17 AND 1040),
  CHECK (secret_nonce IS NULL OR octet_length(secret_nonce) = 12)
);
--> statement-breakpoint
ALTER TABLE wizard_ai_tenant_keys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE wizard_ai_tenant_keys FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON wizard_ai_tenant_keys;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON wizard_ai_tenant_keys USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- Lettura del cifrato: solo da qui e solo dell'organizzazione della sessione (mai un'altra, mai senza organizzazione).
CREATE OR REPLACE FUNCTION agh_assistant_key_secret()
RETURNS TABLE (ciphertext bytea, nonce bytea, key_version smallint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'chiave dell''assistente: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN QUERY SELECT k.secret_ciphertext, k.secret_nonce, k.key_version FROM wizard_ai_tenant_keys k
    WHERE k.tenant_id = l_tenant AND k.secret_ciphertext IS NOT NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_assistant_key_secret() FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    REVOKE ALL ON wizard_ai_tenant_keys FROM agh_app;
    -- tutte le colonne TRANNE secret_ciphertext e secret_nonce
    GRANT SELECT (tenant_id, key_version, updated_by, updated_at) ON wizard_ai_tenant_keys TO agh_app;
    GRANT INSERT, UPDATE ON wizard_ai_tenant_keys TO agh_app;
    GRANT EXECUTE ON FUNCTION agh_assistant_key_secret() TO agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
--> statement-breakpoint
-- 2. Posta in uscita dell'organizzazione. La password del server di posta è un SEGRETO: solo cifrata, come la chiave
-- dell'assistente (stessa chiave della piattaforma, sottochiave propria), colonne non leggibili da agh_app, lettura solo
-- con `agh_mail_secret()`. Togliere = riga spenta e svuotata (resta chi e quando). Host, porta e sicurezza li controlla
-- il server prima di ogni connessione (indirizzi pubblici, porte ammesse, TLS obbligatorio con certificato verificato).
CREATE TABLE IF NOT EXISTS tenant_mail_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id),
  enabled boolean NOT NULL DEFAULT false,
  host text CHECK (host IS NULL OR host ~ '^[a-z0-9.-]{1,253}$'),
  port integer CHECK (port IS NULL OR port BETWEEN 1 AND 65535),
  security text CHECK (security IS NULL OR security IN ('starttls', 'tls')),
  username text CHECK (username IS NULL OR char_length(username) BETWEEN 1 AND 254),
  from_address text CHECK (from_address IS NULL OR char_length(from_address) BETWEEN 3 AND 254),
  reply_to text CHECK (reply_to IS NULL OR char_length(reply_to) BETWEEN 3 AND 254),
  secret_ciphertext bytea,
  secret_nonce bytea,
  key_version smallint NOT NULL DEFAULT 1 CHECK (key_version >= 1),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_test_at timestamptz,
  last_test_ok boolean,
  last_test_error text CHECK (last_test_error IS NULL OR char_length(last_test_error) <= 200),
  CHECK ((secret_ciphertext IS NULL) = (secret_nonce IS NULL)),
  CHECK (secret_ciphertext IS NULL OR octet_length(secret_ciphertext) BETWEEN 17 AND 1040),
  CHECK (secret_nonce IS NULL OR octet_length(secret_nonce) = 12),
  CHECK (NOT enabled OR (host IS NOT NULL AND port IS NOT NULL AND security IS NOT NULL AND from_address IS NOT NULL)),
  CHECK (enabled OR secret_ciphertext IS NULL)
);
--> statement-breakpoint
ALTER TABLE tenant_mail_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenant_mail_settings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON tenant_mail_settings;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON tenant_mail_settings USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_mail_secret()
RETURNS TABLE (ciphertext bytea, nonce bytea, key_version smallint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'posta: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN QUERY SELECT m.secret_ciphertext, m.secret_nonce, m.key_version FROM tenant_mail_settings m
    WHERE m.tenant_id = l_tenant AND m.enabled AND m.secret_ciphertext IS NOT NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_mail_secret() FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    REVOKE ALL ON tenant_mail_settings FROM agh_app;
    GRANT SELECT (tenant_id, enabled, host, port, security, username, from_address, reply_to, key_version, updated_by, updated_at,
      last_test_at, last_test_ok, last_test_error) ON tenant_mail_settings TO agh_app;
    GRANT INSERT, UPDATE ON tenant_mail_settings TO agh_app;
    GRANT EXECUTE ON FUNCTION agh_mail_secret() TO agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
