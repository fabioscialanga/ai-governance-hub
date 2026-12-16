-- Giro 37 (ricontrollo del giro 35, R35-2, Bassa). Verifica: docs/sicurezza/06-verifica-owasp.md §0.
-- Con le credenziali dell'applicazione (agh_app) si poteva cambiare `tenant_mail_settings` (host, porta, utente...)
-- senza cambiare `updated_at` / `updated_by`, cioè l'«impronta» con cui il giro d'invio riconosce la configurazione:
-- un collegamento d'accesso in coda partiva verso il server scelto da chi attacca, con l'origine attribuita ad altri e
-- nessuna voce nel registro. Ora il database:
-- (a) tiene un numero di versione `db_version` scritto SOLO da lui (sequenza propria, qualunque valore arrivi): cresce a
--     ogni cambio di stato, server, porta, sicurezza, utente, segreto, chiave, mittente, indirizzo per le risposte o
--     persona che l'ha scelto. L'impronta del giro d'invio (`mailStamp`) è questo numero. In più impone
--     `updated_at = clock_timestamp()` e `updated_by` = persona dichiarata dall'applicazione (`app.user_id`) SOLO se è un
--     amministratore degli accessi attivo dell'organizzazione, altrimenti nullo (e senza chi l'ha scelta la posta
--     dell'organizzazione non spedisce collegamenti d'accesso). Un salvataggio che non cambia niente di tutto questo
--     (per esempio l'esito della prova) lascia versione, istante e persona com'erano;
-- (b) scarta nella stessa transazione i collegamenti d'accesso ancora in coda per la posta dell'organizzazione;
-- (c) scrive nel registro `db.mail_settings_changed` (come `db.access_state_changed`), con `viaMailPoint` se
--     l'applicazione dichiara il punto unico (`app.mail_change`). La vista «Sicurezza degli accessi» lo nasconde solo se
--     nella stessa transazione c'è il `mail.settings_set` / `mail.settings_removed` COERENTE (stesso server, porta,
--     sicurezza, utente, mittente; uno a uno); altrimenti «da guardare».
-- CONVERSIONE DEI DATI: minima. Le righe esistenti di tenant_mail_settings ricevono un numero di versione (dalla
-- sequenza); nient'altro cambia. I collegamenti in coda con l'impronta di prima (istante in microsecondi) non coincidono
-- più con nessuna versione: il giro d'invio li scarta e vanno rigenerati. Il registro non si tocca.
-- Ordine: dopo 0067.

CREATE SEQUENCE IF NOT EXISTS tenant_mail_settings_version_seq START WITH 1000;
--> statement-breakpoint
REVOKE ALL ON SEQUENCE tenant_mail_settings_version_seq FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    REVOKE ALL ON SEQUENCE tenant_mail_settings_version_seq FROM agh_app;
  END IF;
END
$$;
--> statement-breakpoint
-- il valore predefinito volatile dà un numero a ogni riga esistente (anche con la sicurezza per righe forzata); poi il
-- predefinito torna 0 e il numero lo dà solo il trigger
ALTER TABLE tenant_mail_settings ADD COLUMN IF NOT EXISTS db_version bigint NOT NULL DEFAULT nextval('tenant_mail_settings_version_seq');
--> statement-breakpoint
ALTER TABLE tenant_mail_settings ALTER COLUMN db_version SET DEFAULT 0;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_mail_settings_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  l_raw text := nullif(current_setting('app.user_id', true), '');
  l_actor uuid;
  l_actor_name text;
  l_admin boolean := false;
  l_point boolean := coalesce(current_setting('app.mail_change', true), '') = 'on';
  l_dropped integer := 0;
  l_before jsonb;
  l_after jsonb;
  l_what text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.enabled, NEW.host, NEW.port, NEW.security, NEW.username, NEW.from_address, NEW.reply_to, NEW.secret_ciphertext, NEW.secret_nonce, NEW.key_version, NEW.updated_by)
       IS NOT DISTINCT FROM
       (OLD.enabled, OLD.host, OLD.port, OLD.security, OLD.username, OLD.from_address, OLD.reply_to, OLD.secret_ciphertext, OLD.secret_nonce, OLD.key_version, OLD.updated_by) THEN
      -- niente che decida dove e da chi partono i messaggi: versione, istante e persona restano quelli
      NEW.db_version := OLD.db_version;
      NEW.updated_at := OLD.updated_at;
      RETURN NEW;
    END IF;
  END IF;
  -- chi l'ha scelta: la persona dichiarata dall'applicazione, solo se è un amministratore degli accessi attivo di questa
  -- organizzazione (mai un valore qualunque scritto in updated_by)
  IF l_raw ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    l_actor := l_raw::uuid;
    SELECT u.name, (u.active AND a.is_admin AND a.disabled_at IS NULL) INTO l_actor_name, l_admin
      FROM users u JOIN auth_accounts a ON a.user_id = u.id
      WHERE u.id = l_actor AND u.tenant_id = NEW.tenant_id;
    l_admin := coalesce(l_admin, false);
  END IF;
  NEW.updated_by := CASE WHEN l_admin THEN l_actor ELSE NULL END;
  NEW.updated_at := clock_timestamp();
  NEW.db_version := nextval('tenant_mail_settings_version_seq');
  -- (b) i collegamenti d'accesso ancora in coda per la posta dell'organizzazione erano per la configurazione di prima
  UPDATE email_outbox SET status = 'skipped', secret_enc = NULL, lease_until = NULL,
         last_error = 'posta dell’organizzazione cambiata dopo la messa in coda: il collegamento va rigenerato'
   WHERE tenant_id = NEW.tenant_id AND kind = 'access_link' AND status IN ('pending', 'sending') AND params->>'via' = 'organization';
  GET DIAGNOSTICS l_dropped = ROW_COUNT;
  -- (c) la voce nel registro (mai la password né sue parti: solo se c'è)
  IF TG_OP = 'UPDATE' THEN
    l_before := jsonb_build_object('enabled', OLD.enabled, 'host', OLD.host, 'port', OLD.port, 'security', OLD.security, 'username', OLD.username,
      'from', OLD.from_address, 'replyTo', OLD.reply_to, 'passwordSet', OLD.secret_ciphertext IS NOT NULL, 'chosenBy', OLD.updated_by, 'version', OLD.db_version);
  ELSE
    l_before := jsonb_build_object('enabled', NULL);
  END IF;
  l_after := jsonb_build_object('enabled', NEW.enabled, 'host', NEW.host, 'port', NEW.port, 'security', NEW.security, 'username', NEW.username,
    'from', NEW.from_address, 'replyTo', NEW.reply_to, 'passwordSet', NEW.secret_ciphertext IS NOT NULL, 'chosenBy', NEW.updated_by, 'version', NEW.db_version,
    'accessLinksDropped', l_dropped, 'dbUser', session_user, 'declaredActorId', l_actor, 'actorVerified', l_admin, 'viaMailPoint', l_point);
  l_what := CASE WHEN NEW.enabled THEN 'server ' || coalesce(NEW.host, '?') || ':' || coalesce(NEW.port::text, '?') || ', mittente ' || coalesce(NEW.from_address, '?')
                 ELSE 'posta dell’organizzazione spenta' END;
  INSERT INTO audit_events (tenant_id, actor_id, actor_name, actor_role, auth_method, action, entity_type, entity_id, system_id, summary, rationale, before, after)
  VALUES (
    NEW.tenant_id, CASE WHEN l_admin THEN l_actor ELSE NULL END, coalesce(CASE WHEN l_admin THEN l_actor_name END, 'Database (' || session_user || ')'), NULL, 'database',
    'db.mail_settings_changed', 'tenant', NEW.tenant_id, NULL,
    left('Cambio registrato dal database per la posta in uscita dell’organizzazione: ' || l_what ||
      '; collegamenti d’accesso in coda scartati: ' || l_dropped || ' (utente del database: ' || session_user ||
      CASE WHEN l_actor IS NOT NULL THEN '; autore dichiarato dall''applicazione' || CASE WHEN l_admin THEN '' ELSE ', non amministratore degli accessi attivo' END ELSE '' END ||
      CASE WHEN l_point THEN ', dichiarato dal punto unico della posta in uscita' ELSE ', fuori dal punto unico' END || ')', 1000),
    NULL, l_before, l_after
  );
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_mail_settings_guard() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS tenant_mail_settings_guard ON tenant_mail_settings;
--> statement-breakpoint
CREATE TRIGGER tenant_mail_settings_guard BEFORE INSERT OR UPDATE ON tenant_mail_settings FOR EACH ROW EXECUTE FUNCTION agh_mail_settings_guard();
--> statement-breakpoint
-- anche con session_replication_role = replica, come gli altri trigger del registro
ALTER TABLE tenant_mail_settings ENABLE ALWAYS TRIGGER tenant_mail_settings_guard;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT (db_version) ON tenant_mail_settings TO agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
