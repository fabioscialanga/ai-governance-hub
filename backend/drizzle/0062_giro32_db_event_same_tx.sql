-- Giro 32 (riprova del giro 31, R31-1, Bassa). Verifica: docs/sicurezza/06-verifica-owasp.md §0.
-- 1. Ogni riga nuova di audit_events riceve dal database la transazione in cui è nata: `db_txid` (txid_current()) e
--    `db_tx_started_at` (now(), l'inizio della transazione). Le scrive un trigger BEFORE INSERT, qualunque valore arrivi:
--    chi scrive (anche con le credenziali agh_app) non le sceglie. Non entrano nella riga canonica della catena
--    (audit_event_canon resta com'è): le impronte già scritte e quelle nuove non cambiano.
--    La vista «Sicurezza degli accessi» nasconde un evento `db.access_state_changed` / `db.role_or_admin_changed`
--    dichiarato dal punto unico solo se nella STESSA transazione (stessi db_txid e db_tx_started_at, stessa persona) c'è
--    l'evento della piattaforma corrispondente; altrimenti lo mostra «da guardare». La sola variabile di sessione
--    (`app.access_change` / `app.role_change`) non basta più a nasconderlo.
-- 2. agh_access_state_logged: anche l'INSERIMENTO di un account già disattivato (auth_accounts.disabled_at non nullo)
--    fatto con le credenziali applicative (agh_app) scrive `db.access_state_changed`. La piattaforma non crea mai account
--    disattivati; il proprietario dello schema (seed dimostrativo, comando del primo amministratore) resta escluso, come
--    già può sospendere i trigger. Un `users` inserito non attivo non è un cambio (nessun accesso perso): non si registra.
-- CONVERSIONE DEI DATI: nessuna. Le righe già scritte restano con db_txid nullo (la transazione non è più ricostruibile):
-- per loro la vista applica la regola di prima (nascoste se dichiarate dal punto unico, mostrate «da guardare» se no).
-- Ordine: dopo 0061.

ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS db_txid bigint;
--> statement-breakpoint
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS db_tx_started_at timestamptz;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_audit_tx_stamp() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  -- la transazione la scrive il database, qualunque valore arrivi
  NEW.db_txid := txid_current();
  NEW.db_tx_started_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS audit_events_tx_stamp ON audit_events;
--> statement-breakpoint
CREATE TRIGGER audit_events_tx_stamp BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION agh_audit_tx_stamp();
--> statement-breakpoint
-- anche con session_replication_role = replica, come la catena
ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_tx_stamp;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS audit_events_tenant_tx_idx ON audit_events (tenant_id, db_txid) WHERE db_txid IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_access_state_logged() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid;
  l_user uuid;
  l_name text;
  l_actor uuid := nullif(current_setting('app.user_id', true), '')::uuid;
  l_actor_name text;
  l_what text;
  l_before jsonb;
  l_after jsonb;
  l_point boolean := coalesce(current_setting('app.access_change', true), '') = 'on';
BEGIN
  IF TG_TABLE_NAME = 'users' THEN
    IF TG_OP <> 'UPDATE' THEN RETURN NEW; END IF;
    IF NEW.active IS NOT DISTINCT FROM OLD.active THEN RETURN NEW; END IF;
    l_tenant := NEW.tenant_id; l_user := NEW.id; l_name := NEW.name;
    l_what := CASE WHEN NEW.active THEN 'persona attiva' ELSE 'persona non attiva' END;
    l_before := jsonb_build_object('active', OLD.active);
    l_after := jsonb_build_object('active', NEW.active);
  ELSIF TG_OP = 'INSERT' THEN
    -- giro 32: account creato già disattivato con le credenziali applicative (la piattaforma non lo fa mai)
    IF NEW.disabled_at IS NULL OR session_user <> 'agh_app' THEN RETURN NEW; END IF;
    SELECT u.tenant_id, u.id, u.name INTO l_tenant, l_user, l_name FROM users u WHERE u.id = NEW.user_id;
    IF l_tenant IS NULL THEN RETURN NEW; END IF;
    l_what := 'account di accesso creato già disattivato';
    l_before := jsonb_build_object('disabled', NULL);
    l_after := jsonb_build_object('disabled', true, 'accountCreated', true);
  ELSE
    IF (NEW.disabled_at IS NULL) = (OLD.disabled_at IS NULL) THEN RETURN NEW; END IF;
    SELECT u.tenant_id, u.id, u.name INTO l_tenant, l_user, l_name FROM users u WHERE u.id = NEW.user_id;
    IF l_tenant IS NULL THEN RETURN NEW; END IF;
    l_what := CASE WHEN NEW.disabled_at IS NULL THEN 'accesso riattivato' ELSE 'accesso disattivato' END;
    l_before := jsonb_build_object('disabled', OLD.disabled_at IS NOT NULL);
    l_after := jsonb_build_object('disabled', NEW.disabled_at IS NOT NULL);
  END IF;
  IF l_actor IS NOT NULL THEN SELECT name INTO l_actor_name FROM users WHERE id = l_actor; END IF;
  INSERT INTO audit_events (tenant_id, actor_id, actor_name, actor_role, auth_method, action, entity_type, entity_id, system_id, summary, rationale, before, after)
  VALUES (
    l_tenant, l_actor, coalesce(l_actor_name, 'Database (' || session_user || ')'), NULL, 'database',
    'db.access_state_changed', 'user', l_user, NULL,
    left('Cambio registrato dal database per ' || l_name || ': ' || l_what || ' (utente del database: ' || session_user ||
      CASE WHEN l_actor IS NOT NULL THEN '; autore dichiarato dall''applicazione, non verificato' ELSE '' END ||
      CASE WHEN l_point THEN ', dichiarato dal punto unico di disattivazione e riattivazione' ELSE ', fuori dal punto unico' END || ')', 1000),
    NULL, l_before, l_after || jsonb_build_object('dbUser', session_user, 'declaredActorId', l_actor, 'actorVerified', false, 'viaAccessPoint', l_point)
  );
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS auth_accounts_access_state_inserted ON auth_accounts;
--> statement-breakpoint
CREATE TRIGGER auth_accounts_access_state_inserted AFTER INSERT ON auth_accounts FOR EACH ROW WHEN (NEW.disabled_at IS NOT NULL) EXECUTE FUNCTION agh_access_state_logged();
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_access_state_logged() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_audit_tx_stamp() FROM PUBLIC;
