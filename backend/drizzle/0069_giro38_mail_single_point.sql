-- Giro 38 (ricontrollo dei giri 36 e 37: R37-1, R37-2, R37-3). Verifica: docs/sicurezza/06-verifica-owasp.md §0.
-- Causa comune dei difetti degli ultimi giri: la vista «Sicurezza degli accessi» e il giro d'invio si fidavano di dati
-- che le credenziali dell'applicazione (agh_app) possono scrivere (voci del registro, `params` della coda, la persona
-- dichiarata in `app.user_id`). Qui il database smette di accettarli dove può:
-- 1. POSTA IN USCITA: un punto unico nel database. `agh_mail_settings_write` (SECURITY DEFINER, del proprietario) è
--    l'UNICO modo per agh_app di cambiare server, porta, sicurezza, utente, password, mittente o risposte: agh_app perde
--    INSERT e UPDATE sulla tabella (resta l'UPDATE delle tre colonne dell'esito della prova). La funzione controlla che
--    chi cambia sia un amministratore degli accessi attivo dell'organizzazione e che la password salvata non vada verso
--    un altro server o utente («tienila» solo con stesso server, porta e utente).
--    Il trigger della 0068 diventa a diritti di chi chiama (SECURITY INVOKER): riconosce il punto unico perché in quel
--    caso chi esegue la scrittura è il proprietario (`current_user`, dentro la funzione) mentre chi si è collegato è un
--    altro utente (`session_user`), e la funzione è nella pila delle chiamate. agh_app non può produrre questo segnale:
--    non può scrivere la tabella né creare funzioni. Una scrittura diretta (solo il proprietario può ancora farla) è
--    SEMPRE «fuori dal punto unico»: niente «chi l'ha scelta», voce del registro «da guardare» e avviso urgente agli
--    amministratori, qualunque cosa sia dichiarata.
--    A ogni cambio: (a) scarta TUTTI i collegamenti e codici d'accesso non ancora spediti dell'organizzazione, qualunque
--    sia il canale (`params.via`), e annulla i collegamenti per e-mail non ancora usati di quelle persone; (b) scrive
--    `db.mail_settings_changed` con autore «Database (<utente>)» e la persona solo come DICHIARATA (`declaredActorId`,
--    `actorIsAdmin`; `actorVerified` è sempre false: il database non può garantire chi c'è dietro le credenziali
--    dell'applicazione, R37-3); (c) mette l'avviso «posta in uscita cambiata» agli amministratori, alla CAIO e a
--    Compliance, COMPRESA la persona a nome della quale è stato fatto il cambio (così se ne accorge anche quando non è
--    stata lei). Lo mette il database, non l'applicazione.
-- 2. CODA DEI COLLEGAMENTI: trigger `email_outbox_access_guard`. Su una riga di collegamento o di codice d'accesso, chi
--    non è il proprietario non cambia più organizzazione, persona, tipo, parametri (canale, impronta, chi ha scelto la
--    posta), istante di creazione né il segreto (solo cancellarlo), e non riporta in coda una riga già scartata,
--    spedita o abbandonata. Sono le tre scritture dell'attacco R37-2; il giro d'invio non ne ha bisogno.
-- 3. `agh_release_marks`: istante in cui questa migrazione è stata applicata (lo scrive solo il proprietario). La vista
--    applica da lì la regola più stretta sull'autore della copertura (R35-1, caso residuo): stessa persona dichiarata,
--    oppure nessuna da entrambe le parti. Prima di questo istante la piattaforma non dichiarava la persona nei cambi di
--    ruolo: le righe vecchie seguono la regola di prima.
-- CONVERSIONE DEI DATI: nessuna. La posta salvata resta com'è (stessa versione, stessa persona, stessa password): non va
-- riconfigurata. I collegamenti già in coda restano validi e partono come prima. Il registro non si tocca.
-- Ordine: dopo 0068.

CREATE TABLE IF NOT EXISTS agh_release_marks (
  name text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
INSERT INTO agh_release_marks (name) VALUES ('giro38') ON CONFLICT (name) DO NOTHING;
--> statement-breakpoint
REVOKE ALL ON agh_release_marks FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_mail_settings_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  l_raw text := nullif(current_setting('app.user_id', true), '');
  l_actor uuid;
  l_actor_name text;
  l_admin boolean := false;
  l_ctx text;
  l_point boolean := false;
  l_by uuid;
  l_dropped integer := 0;
  l_users uuid[];
  l_before jsonb;
  l_after jsonb;
  l_what text;
  l_title text;
  l_body text;
BEGIN
  -- punto unico: dentro la funzione del proprietario (chi esegue ≠ chi si è collegato) e la funzione nella pila
  IF current_user <> session_user THEN
    GET DIAGNOSTICS l_ctx = PG_CONTEXT;
    l_point := l_ctx ~ '(^|\n)PL/pgSQL function agh_mail_settings_write\(';
  END IF;
  -- persona dichiarata dall'applicazione: amministratore degli accessi attivo di questa organizzazione?
  IF l_raw ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    l_actor := l_raw::uuid;
    SELECT u.name, (u.active AND a.is_admin AND a.disabled_at IS NULL) INTO l_actor_name, l_admin
      FROM users u JOIN auth_accounts a ON a.user_id = u.id
      WHERE u.id = l_actor AND u.tenant_id = NEW.tenant_id;
    l_admin := coalesce(l_admin, false);
  END IF;
  -- «chi l'ha scelta» solo dal punto unico; fuori, mai (qualunque valore arrivi in updated_by)
  l_by := CASE WHEN l_point AND l_admin THEN l_actor ELSE NULL END;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.enabled, NEW.host, NEW.port, NEW.security, NEW.username, NEW.from_address, NEW.reply_to, NEW.secret_ciphertext, NEW.secret_nonce, NEW.key_version, NEW.updated_by)
       IS NOT DISTINCT FROM
       (OLD.enabled, OLD.host, OLD.port, OLD.security, OLD.username, OLD.from_address, OLD.reply_to, OLD.secret_ciphertext, OLD.secret_nonce, OLD.key_version, OLD.updated_by)
       AND (NOT l_point OR l_by IS NOT DISTINCT FROM OLD.updated_by) THEN
      -- niente che decida dove e da chi partono i messaggi (per esempio l'esito della prova)
      NEW.db_version := OLD.db_version;
      NEW.updated_at := OLD.updated_at;
      RETURN NEW;
    END IF;
  END IF;
  NEW.updated_by := l_by;
  NEW.updated_at := clock_timestamp();
  NEW.db_version := nextval('tenant_mail_settings_version_seq');
  -- (a) TUTTI i collegamenti e codici d'accesso non ancora spediti dell'organizzazione, qualunque canale
  WITH d AS (
    UPDATE email_outbox SET status = 'skipped', secret_enc = NULL, lease_until = NULL,
           last_error = 'posta dell’organizzazione cambiata dopo la messa in coda: il collegamento va rigenerato'
     WHERE tenant_id = NEW.tenant_id AND kind IN ('access_link', 'activation_code') AND status IN ('pending', 'sending')
     RETURNING user_id)
  SELECT count(*)::integer, array_agg(DISTINCT user_id) INTO l_dropped, l_users FROM d;
  IF l_dropped > 0 THEN
    -- il collegamento non spedito non vale più: si rigenera (chi rimettesse in coda il vecchio segreto spedirebbe niente)
    UPDATE auth_tokens SET revoked_at = now()
     WHERE tenant_id = NEW.tenant_id AND user_id = ANY (l_users) AND used_at IS NULL AND revoked_at IS NULL
       AND delivery IN ('email_unconfirmed', 'email_confirmed');
  END IF;
  PERFORM set_config('agh.mail_links_dropped', l_dropped::text, true);
  -- (b) la voce nel registro (mai la password né sue parti: solo se c'è). Autore: il database; la persona solo dichiarata
  IF TG_OP = 'UPDATE' THEN
    l_before := jsonb_build_object('enabled', OLD.enabled, 'host', OLD.host, 'port', OLD.port, 'security', OLD.security, 'username', OLD.username,
      'from', OLD.from_address, 'replyTo', OLD.reply_to, 'passwordSet', OLD.secret_ciphertext IS NOT NULL, 'chosenBy', OLD.updated_by, 'version', OLD.db_version);
  ELSE
    l_before := jsonb_build_object('enabled', NULL);
  END IF;
  l_after := jsonb_build_object('enabled', NEW.enabled, 'host', NEW.host, 'port', NEW.port, 'security', NEW.security, 'username', NEW.username,
    'from', NEW.from_address, 'replyTo', NEW.reply_to, 'passwordSet', NEW.secret_ciphertext IS NOT NULL, 'chosenBy', NEW.updated_by, 'version', NEW.db_version,
    'accessLinksDropped', l_dropped, 'dbUser', session_user, 'declaredActorId', l_actor, 'actorIsAdmin', l_admin, 'actorVerified', false,
    'viaMailFunction', l_point, 'viaMailPoint', l_point);
  l_what := CASE WHEN NEW.enabled THEN 'server ' || coalesce(NEW.host, '?') || ':' || coalesce(NEW.port::text, '?') || ', mittente ' || coalesce(NEW.from_address, '?')
                 ELSE 'posta dell’organizzazione spenta' END;
  INSERT INTO audit_events (tenant_id, actor_id, actor_name, actor_role, auth_method, action, entity_type, entity_id, system_id, summary, rationale, before, after)
  VALUES (
    NEW.tenant_id, NULL, 'Database (' || session_user || ')', NULL, 'database',
    'db.mail_settings_changed', 'tenant', NEW.tenant_id, NULL,
    left('Cambio registrato dal database per la posta in uscita dell’organizzazione: ' || l_what ||
      '; collegamenti d’accesso in coda scartati: ' || l_dropped || ' (utente del database: ' || session_user ||
      CASE WHEN l_actor IS NOT NULL THEN '; persona dichiarata dall''applicazione, non verificabile dal database: ' || coalesce(l_actor_name, '?') ||
        CASE WHEN l_admin THEN '' ELSE ', non amministratore degli accessi attivo' END ELSE '' END ||
      CASE WHEN l_point THEN ', dal punto unico del database' ELSE ', fuori dal punto unico' END || ')', 1000),
    NULL, l_before, l_after
  );
  -- (c) l'avviso lo mette il database: amministratori degli accessi, CAIO e Compliance attivi, compresa la persona
  -- a nome della quale è stato fatto il cambio
  IF l_point THEN
    l_title := CASE WHEN NEW.enabled THEN 'Posta in uscita dell’organizzazione cambiata' ELSE 'Posta in uscita dell’organizzazione tolta' END;
    l_body := CASE WHEN NEW.enabled
      THEN 'Cambiata a nome di ' || coalesce(l_actor_name, 'una persona') || ': gli avvisi per e-mail partono dal server ' || NEW.host || ' con mittente ' || NEW.from_address ||
           '. Con il governo rigoroso degli accessi spento da lì partono anche gli inviti e i collegamenti per una nuova password. Se non l’hai fatto tu e non te lo aspettavi, avvisa subito chi amministra gli accessi e chi gestisce il server.'
      ELSE 'Tolta a nome di ' || coalesce(l_actor_name, 'una persona') || '. Gli avvisi per e-mail usano la posta del server, se c’è; altrimenti restano solo nella piattaforma. Se non te lo aspettavi, avvisa chi amministra gli accessi.' END;
  ELSE
    l_title := 'Posta in uscita cambiata direttamente nel database';
    l_body := 'Il server di posta dell’organizzazione (o il mittente) è stato cambiato da chi ha accesso diretto al database, senza passare da «Posta in uscita». I collegamenti d’accesso in coda sono stati scartati e, finché un amministratore non la salva di nuovo, da quella posta non partono inviti né collegamenti per una nuova password. Apri «Sicurezza degli accessi» e chiedi a chi gestisce il server chi l’ha fatto.';
  END IF;
  INSERT INTO notifications (tenant_id, user_id, event, title, body, urgent, dedupe_key)
  SELECT NEW.tenant_id, u.id, 'mail.settings_changed', left(l_title, 300), left(l_body, 1000), NOT l_point, 'mail-change:' || NEW.db_version::text
    FROM users u LEFT JOIN auth_accounts a ON a.user_id = u.id AND a.disabled_at IS NULL
   WHERE u.tenant_id = NEW.tenant_id AND u.active AND (u.role::text IN ('caio', 'compliance') OR coalesce(a.is_admin, false))
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_mail_settings_guard() FROM PUBLIC;
--> statement-breakpoint
-- Il punto unico. Organizzazione = quella della sessione (`app.tenant_id`); persona = `app.user_id`, che deve essere un
-- amministratore degli accessi attivo dell'organizzazione. p_secret: 'keep' (tieni la password salvata: solo con stesso
-- server, porta e utente), 'set' (nuova, già cifrata dall'applicazione), 'none' (nessuna). Con p_enabled = false toglie
-- la posta (se non c'è, non fa niente e non restituisce righe).
CREATE OR REPLACE FUNCTION agh_mail_settings_write(
  p_enabled boolean, p_host text, p_port integer, p_security text, p_username text, p_from text, p_reply_to text,
  p_secret text, p_ciphertext bytea, p_nonce bytea, p_key_version smallint
) RETURNS TABLE (version bigint, links_dropped integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  l_raw text := nullif(current_setting('app.user_id', true), '');
  l_actor uuid;
  l_admin boolean;
  l_cur tenant_mail_settings%ROWTYPE;
  l_found boolean;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'posta: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF l_raw IS NULL OR l_raw !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    RAISE EXCEPTION 'posta: manca la persona che la cambia' USING ERRCODE = 'insufficient_privilege';
  END IF;
  l_actor := l_raw::uuid;
  SELECT (u.active AND a.is_admin AND a.disabled_at IS NULL) INTO l_admin
    FROM users u JOIN auth_accounts a ON a.user_id = u.id WHERE u.id = l_actor AND u.tenant_id = l_tenant;
  IF NOT coalesce(l_admin, false) THEN
    RAISE EXCEPTION 'posta: la cambia solo un amministratore degli accessi attivo dell''organizzazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_secret IS NULL OR p_secret NOT IN ('keep', 'set', 'none') THEN
    RAISE EXCEPTION 'posta: modo della password non valido' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('agh-mail-settings:' || l_tenant::text));
  PERFORM set_config('agh.mail_links_dropped', '0', true);
  SELECT * INTO l_cur FROM tenant_mail_settings m WHERE m.tenant_id = l_tenant FOR UPDATE;
  l_found := FOUND;
  IF p_enabled THEN
    -- la password salvata da qualcuno non si manda verso un altro server, porta o utente
    IF p_secret = 'keep' AND l_found AND l_cur.secret_ciphertext IS NOT NULL
       AND (NOT l_cur.enabled OR l_cur.host IS DISTINCT FROM p_host OR l_cur.port IS DISTINCT FROM p_port OR l_cur.username IS DISTINCT FROM p_username) THEN
      RAISE EXCEPTION 'posta: la password salvata vale solo per lo stesso server, porta e utente' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF p_secret = 'set' AND (p_ciphertext IS NULL OR p_nonce IS NULL OR p_key_version IS NULL) THEN
      RAISE EXCEPTION 'posta: password nuova senza cifrato' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF l_found THEN
      UPDATE tenant_mail_settings m SET enabled = true, host = p_host, port = p_port, security = p_security, username = p_username,
             from_address = p_from, reply_to = p_reply_to, last_test_at = NULL, last_test_ok = NULL, last_test_error = NULL,
             secret_ciphertext = CASE p_secret WHEN 'keep' THEN m.secret_ciphertext WHEN 'set' THEN p_ciphertext ELSE NULL END,
             secret_nonce = CASE p_secret WHEN 'keep' THEN m.secret_nonce WHEN 'set' THEN p_nonce ELSE NULL END,
             key_version = CASE WHEN p_secret = 'set' THEN p_key_version ELSE m.key_version END
       WHERE m.tenant_id = l_tenant;
    ELSE
      INSERT INTO tenant_mail_settings (tenant_id, enabled, host, port, security, username, from_address, reply_to, secret_ciphertext, secret_nonce, key_version)
      VALUES (l_tenant, true, p_host, p_port, p_security, p_username, p_from, p_reply_to,
              CASE WHEN p_secret = 'set' THEN p_ciphertext END, CASE WHEN p_secret = 'set' THEN p_nonce END,
              coalesce(CASE WHEN p_secret = 'set' THEN p_key_version END, 1::smallint));
    END IF;
  ELSE
    IF NOT l_found OR NOT l_cur.enabled THEN RETURN; END IF;
    UPDATE tenant_mail_settings m SET enabled = false, host = NULL, port = NULL, security = NULL, username = NULL, from_address = NULL, reply_to = NULL,
           secret_ciphertext = NULL, secret_nonce = NULL, last_test_at = NULL, last_test_ok = NULL, last_test_error = NULL
     WHERE m.tenant_id = l_tenant;
  END IF;
  SELECT m.db_version INTO version FROM tenant_mail_settings m WHERE m.tenant_id = l_tenant;
  links_dropped := coalesce(nullif(current_setting('agh.mail_links_dropped', true), '')::integer, 0);
  RETURN NEXT;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_mail_settings_write(boolean, text, integer, text, text, text, text, text, bytea, bytea, smallint) FROM PUBLIC;
--> statement-breakpoint
-- Coda: le righe dei collegamenti e dei codici d'accesso non si riscrivono (R37-2). Il proprietario resta libero (può
-- comunque sospendere i trigger): serve alle conversioni e alle prove.
CREATE OR REPLACE FUNCTION agh_outbox_access_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.kind NOT IN ('access_link', 'activation_code') AND NEW.kind NOT IN ('access_link', 'activation_code') THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname = session_user
               AND (r.rolsuper OR r.oid = (SELECT c.relowner FROM pg_class c WHERE c.oid = to_regclass('public.email_outbox')))) THEN
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.user_id, NEW.kind, NEW.event, NEW.params, NEW.created_at, NEW.urgent, NEW.security, NEW.notification_id, NEW.link_kind, NEW.link_id, NEW.dedupe_key)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.user_id, OLD.kind, OLD.event, OLD.params, OLD.created_at, OLD.urgent, OLD.security, OLD.notification_id, OLD.link_kind, OLD.link_id, OLD.dedupe_key) THEN
    RAISE EXCEPTION 'coda delle e-mail: un collegamento o codice d’accesso non si riscrive (destinatario, canale, impronta e parametri restano quelli della messa in coda)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.secret_enc IS NOT NULL AND NEW.secret_enc IS DISTINCT FROM OLD.secret_enc THEN
    RAISE EXCEPTION 'coda delle e-mail: il segreto di un collegamento si può solo cancellare' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status IN ('skipped', 'sent', 'failed') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'coda delle e-mail: un collegamento scartato, spedito o abbandonato non torna in coda' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_outbox_access_guard() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS email_outbox_access_guard ON email_outbox;
--> statement-breakpoint
CREATE TRIGGER email_outbox_access_guard BEFORE UPDATE ON email_outbox FOR EACH ROW EXECUTE FUNCTION agh_outbox_access_guard();
--> statement-breakpoint
-- anche con session_replication_role = replica (che agh_app comunque non può impostare)
ALTER TABLE email_outbox ENABLE ALWAYS TRIGGER email_outbox_access_guard;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    -- posta: niente più INSERT né UPDATE diretti (solo il punto unico); resta l'esito della prova
    REVOKE INSERT, UPDATE ON tenant_mail_settings FROM agh_app;
    GRANT UPDATE (last_test_at, last_test_ok, last_test_error) ON tenant_mail_settings TO agh_app;
    GRANT EXECUTE ON FUNCTION agh_mail_settings_write(boolean, text, integer, text, text, text, text, text, bytea, bytea, smallint) TO agh_app;
    GRANT SELECT ON agh_release_marks TO agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
