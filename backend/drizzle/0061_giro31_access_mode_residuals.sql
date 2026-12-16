-- Giro 31 (riprova del giro 30, difetti Bassi). Tabella dei casi: docs/sicurezza/09-chi-da-potere-a-chi.md, «Giro 31».
-- 1. R30-2: alla riaccensione si revocano TUTTI i collegamenti aperti di chi governa o amministra coniati a opzione
--    spenta, compresi quelli sull'account di chi accende (nessuna eccezione).
-- 2. R30-1:
--    (a) access_mode_proposals.created_at: la riempie il database (clock_timestamp() nel trigger di inserimento,
--        qualunque valore arrivi) e non cambia più; la liberazione dopo l'attesa vuole created_at + 24 ore passate e
--        release_at passata, con l'orologio del database (retrodatare proposed_at non serve più);
--    (b) trigger agh_access_state_logged: ogni cambio di users.active e auth_accounts.disabled_at lascia l'evento
--        `db.access_state_changed` (utente del database, autore dichiarato, passaggio dichiarato dal punto unico);
--    (c) l'evento di chiusura di agh_access_mode_close ha auth_method 'database' e separa in `after` ciò che il
--        database ha controllato (`attested`) da ciò che gli è stato dichiarato (`declared`).
-- 3. R30-3: tutte le funzioni sulla proposta di spegnimento prendono PRIMA il lucchetto dell'organizzazione
--    (pg_advisory_xact_lock(hashtext('access_mode:' || tenant))), lo stesso che prende il server: stesso ordine ovunque.
-- 4. R30-4: agh_access_mode_lapse_gone(): le proposte in attesa di chi non è più un amministratore attivo decadono
--    (`cancelled`, motivo scritto, evento `access.strict_off_lapsed`); la funzione ricontrolla da sé chi propone.
-- CONVERSIONE DEI DATI: minima. Le proposte esistenti ricevono created_at = proposed_at (unico valore disponibile).
-- Nessun'altra riga cambia. Ordine: dopo 0058, 0059 e 0060.

ALTER TABLE access_mode_proposals ADD COLUMN IF NOT EXISTS created_at timestamptz;
--> statement-breakpoint
ALTER TABLE access_mode_proposals DISABLE TRIGGER access_mode_proposals_once;
--> statement-breakpoint
UPDATE access_mode_proposals SET created_at = proposed_at WHERE created_at IS NULL;
--> statement-breakpoint
ALTER TABLE access_mode_proposals ENABLE TRIGGER access_mode_proposals_once;
--> statement-breakpoint
ALTER TABLE access_mode_proposals ALTER COLUMN created_at SET DEFAULT clock_timestamp();
--> statement-breakpoint
ALTER TABLE access_mode_proposals ALTER COLUMN created_at SET NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_access_mode_proposal_insert() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- R30-1 (a): l'ora di nascita la scrive il database, qualunque valore arrivi
  NEW.created_at := clock_timestamp();
  IF NEW.status IS DISTINCT FROM 'pending' OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.decision_rationale IS NOT NULL THEN
    RAISE EXCEPTION 'proposta di spegnimento: nasce solo in attesa, senza esito' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM users u JOIN auth_accounts a ON a.user_id = u.id
     WHERE u.id = NEW.proposed_by AND u.tenant_id = NEW.tenant_id AND u.active AND a.is_admin AND a.disabled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'proposta di spegnimento: la fa un amministratore degli accessi attivo dell''organizzazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.proposed_at < now() - interval '366 days' OR NEW.proposed_at > now() + interval '1 day' THEN
    RAISE EXCEPTION 'proposta di spegnimento: data fuori dalla finestra ammessa' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.release_at IS NOT NULL AND NEW.release_at < NEW.proposed_at + interval '24 hours' THEN
    RAISE EXCEPTION 'proposta di spegnimento: l''attesa senza seconda persona dura almeno 24 ore' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_access_mode_proposal_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'una proposta di spegnimento già decisa non cambia' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.proposed_by <> OLD.proposed_by OR NEW.proposed_at <> OLD.proposed_at
     OR NEW.release_at IS DISTINCT FROM OLD.release_at OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'di una proposta di spegnimento cambia solo l''esito' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF coalesce(current_setting('app.access_mode_close', true), '') <> OLD.id::text THEN
    RAISE EXCEPTION 'proposta di spegnimento: l''esito si scrive solo con agh_access_mode_close' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_access_mode_close(p_id uuid, p_by uuid, p_status text, p_rationale text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  l_app_user text := nullif(current_setting('app.user_id', true), '');
  p access_mode_proposals%ROWTYPE;
  l_name text;
  l_role text;
  l_active boolean;
  l_title boolean;
  l_proposer text;
  l_action text;
  l_summary text;
  l_now timestamptz;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'proposta di spegnimento: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  -- R30-3: prima il lucchetto dell'organizzazione (lo stesso del server), poi la riga
  PERFORM pg_advisory_xact_lock(hashtext('access_mode:' || l_tenant::text));
  SELECT * INTO p FROM access_mode_proposals WHERE tenant_id = l_tenant AND id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'proposta di spegnimento inesistente in questa organizzazione' USING ERRCODE = 'no_data_found'; END IF;
  IF p.status <> 'pending' THEN RAISE EXCEPTION 'proposta di spegnimento già decisa' USING ERRCODE = 'insufficient_privilege'; END IF;
  l_now := clock_timestamp();
  SELECT u.name, u.role::text, (u.active AND coalesce(a.disabled_at IS NULL, true)),
         (u.role::text = 'board' OR coalesce(a.is_admin AND a.disabled_at IS NULL, false))
    INTO l_name, l_role, l_active, l_title
    FROM users u LEFT JOIN auth_accounts a ON a.user_id = u.id WHERE u.tenant_id = l_tenant AND u.id = p_by;
  IF NOT FOUND OR NOT l_active THEN
    RAISE EXCEPTION 'proposta di spegnimento: decide una persona attiva dell''organizzazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT name INTO l_proposer FROM users WHERE id = p.proposed_by;
  IF p_status IN ('confirmed', 'rejected') THEN
    IF p_by = p.proposed_by OR NOT l_title THEN
      RAISE EXCEPTION 'proposta di spegnimento: conferma o respinge un''altra persona, amministratore degli accessi o membro del vertice' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF p_status = 'cancelled' THEN
    IF p_by <> p.proposed_by THEN
      RAISE EXCEPTION 'proposta di spegnimento: la annulla solo chi l''ha fatta' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF p_status = 'released' THEN
    IF p_by <> p.proposed_by OR p.release_at IS NULL THEN
      RAISE EXCEPTION 'proposta di spegnimento: la libera solo chi l''ha fatta, e solo se era stata fissata un''attesa' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- R30-1 (a): i tempi con l'orologio del database, dall'ora di nascita scritta dal database
    IF p.release_at > l_now OR p.created_at + interval '24 hours' > l_now THEN
      RAISE EXCEPTION 'proposta di spegnimento: l''attesa non è ancora finita' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF EXISTS (
      SELECT 1 FROM users u LEFT JOIN auth_accounts a ON a.user_id = u.id
       WHERE u.tenant_id = l_tenant AND u.active AND u.id <> p.proposed_by AND coalesce(a.disabled_at IS NULL, true)
         AND (u.role::text = 'board' OR coalesce(a.is_admin, false))
    ) THEN
      RAISE EXCEPTION 'proposta di spegnimento: c''è un''altra persona con titolo, che deve confermare' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    RAISE EXCEPTION 'proposta di spegnimento: esito non ammesso' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_status IN ('confirmed', 'released') AND NOT EXISTS (
    SELECT 1 FROM users u JOIN auth_accounts a ON a.user_id = u.id
     WHERE u.id = p.proposed_by AND u.tenant_id = l_tenant AND u.active AND a.is_admin AND a.disabled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'proposta di spegnimento: chi l''ha fatta non è più un amministratore attivo' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM set_config('app.access_mode_close', p.id::text, true);
  UPDATE access_mode_proposals
     SET status = p_status, decided_by = CASE WHEN p_status IN ('confirmed', 'rejected') THEN p_by END,
         decided_at = l_now, decision_rationale = p_rationale
   WHERE id = p.id;
  PERFORM set_config('app.access_mode_close', '', true);
  IF p_status IN ('confirmed', 'released') THEN
    UPDATE tenants SET strict_access_governance = false, strict_access_changed_at = l_now, strict_access_changed_by = p_by
     WHERE id = l_tenant AND strict_access_governance;
    IF NOT FOUND THEN RAISE EXCEPTION 'governo rigoroso degli accessi già spento' USING ERRCODE = 'insufficient_privilege'; END IF;
    l_action := 'access.strict_disabled';
    l_summary := 'Governo rigoroso degli accessi SPENTO: proposto da ' || coalesce(l_proposer, 'una persona')
      || CASE WHEN p_status = 'confirmed' THEN ', confermato da ' || l_name || ' (decisore indicato dall''applicazione)' ELSE ', applicato dopo l''attesa senza seconda persona' END
      || '. Le proposte sugli accessi in attesa decadono';
  ELSIF p_status = 'rejected' THEN
    l_action := 'access.strict_off_rejected';
    l_summary := 'Respinta da ' || l_name || ' (decisore indicato dall''applicazione): la proposta di ' || coalesce(l_proposer, 'una persona') || ' di spegnere il governo rigoroso degli accessi';
  ELSE
    l_action := 'access.strict_off_cancelled';
    l_summary := 'Annullata da chi l''aveva fatta (' || l_name || '): la proposta di spegnere il governo rigoroso degli accessi';
  END IF;
  -- R30-1 (c): auth_method 'database' (la funzione non sa come si è autenticato chi decide); in `after` ciò che il
  -- database ha controllato e ciò che gli è stato dichiarato
  INSERT INTO audit_events (tenant_id, actor_id, actor_name, actor_role, auth_method, action, entity_type, entity_id, summary, rationale, before, after)
  VALUES (l_tenant, p_by, l_name, l_role, 'database', l_action, 'tenant', l_tenant, left(l_summary, 1000), p_rationale,
          jsonb_build_object('proposalId', p.id, 'status', 'pending', 'strictAccessGovernance', true),
          jsonb_build_object('proposalId', p.id, 'status', p_status, 'strictAccessGovernance', p_status NOT IN ('confirmed', 'released'),
                             'via', CASE p_status WHEN 'confirmed' THEN 'two_person' WHEN 'released' THEN 'after_wait' ELSE NULL END,
                             'writtenBy', 'agh_access_mode_close',
                             'attested', jsonb_build_object(
                               'proposalWasPending', true,
                               'deciderActiveWithTitle', p_status IN ('confirmed', 'rejected'),
                               'deciderDifferentFromProposer', p_status IN ('confirmed', 'rejected'),
                               'proposerActiveAdmin', p_status IN ('confirmed', 'released'),
                               'createdAt', p.created_at, 'decidedAt', l_now,
                               'waitCheckedByDatabaseClock', p_status = 'released',
                               'dbUser', session_user),
                             'declared', jsonb_build_object('deciderId', p_by, 'appUserId', l_app_user, 'proposedAt', p.proposed_at, 'releaseAt', p.release_at),
                             'actorVerified', false));
  RETURN p_status;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_access_mode_expire(p_limit timestamptz) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  r record;
  l_n integer := 0;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'proposta di spegnimento: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('access_mode:' || l_tenant::text));
  FOR r IN SELECT id FROM access_mode_proposals WHERE tenant_id = l_tenant AND status = 'pending' AND proposed_at < p_limit FOR UPDATE LOOP
    PERFORM set_config('app.access_mode_close', r.id::text, true);
    UPDATE access_mode_proposals SET status = 'expired', decided_at = clock_timestamp(), decision_rationale = 'Scaduta senza decisione' WHERE id = r.id;
    INSERT INTO audit_events (tenant_id, actor_id, actor_name, actor_role, auth_method, action, entity_type, entity_id, summary, before, after)
    VALUES (l_tenant, null, 'Sistema', null, 'system', 'access.strict_off_expired', 'tenant', l_tenant,
            'Scaduta senza decisione: la proposta di spegnere il governo rigoroso degli accessi',
            jsonb_build_object('proposalId', r.id, 'status', 'pending'), jsonb_build_object('proposalId', r.id, 'status', 'expired', 'writtenBy', 'agh_access_mode_expire'));
    l_n := l_n + 1;
  END LOOP;
  PERFORM set_config('app.access_mode_close', '', true);
  RETURN l_n;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_access_mode_lapse_gone() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  r record;
  l_n integer := 0;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'proposta di spegnimento: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('access_mode:' || l_tenant::text));
  -- R30-4: decade solo la proposta di chi NON è più un amministratore attivo (lo controlla il database)
  FOR r IN SELECT p.id, u.name FROM access_mode_proposals p JOIN users u ON u.id = p.proposed_by LEFT JOIN auth_accounts a ON a.user_id = u.id
            WHERE p.tenant_id = l_tenant AND p.status = 'pending'
              AND NOT (u.active AND coalesce(a.is_admin, false) AND a.disabled_at IS NULL)
            FOR UPDATE OF p LOOP
    PERFORM set_config('app.access_mode_close', r.id::text, true);
    UPDATE access_mode_proposals SET status = 'cancelled', decided_at = clock_timestamp(),
           decision_rationale = 'Decaduta: chi l''ha proposta non è più un amministratore attivo' WHERE id = r.id;
    INSERT INTO audit_events (tenant_id, actor_id, actor_name, actor_role, auth_method, action, entity_type, entity_id, summary, before, after)
    VALUES (l_tenant, null, 'Sistema', null, 'database', 'access.strict_off_lapsed', 'tenant', l_tenant,
            left('Decaduta perché ' || r.name || ' non è più un amministratore attivo: la proposta di spegnere il governo rigoroso degli accessi', 1000),
            jsonb_build_object('proposalId', r.id, 'status', 'pending'),
            jsonb_build_object('proposalId', r.id, 'status', 'cancelled', 'reason', 'proposer_gone', 'writtenBy', 'agh_access_mode_lapse_gone'));
    l_n := l_n + 1;
  END LOOP;
  PERFORM set_config('app.access_mode_close', '', true);
  RETURN l_n;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_set_strict_access(p_on boolean, p_by uuid, p_proposal uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  l_cur boolean;
  l_off_since timestamptz;
  l_name text;
  l_role text;
  l_revoked integer;
  l_own integer;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'opzione: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NOT p_on THEN
    RAISE EXCEPTION 'governo rigoroso: si spegne solo con agh_access_mode_close (proposta confermata da una seconda persona)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT u.name, u.role::text INTO l_name, l_role FROM users u JOIN auth_accounts a ON a.user_id = u.id
   WHERE u.tenant_id = l_tenant AND u.id = p_by AND u.active AND a.is_admin AND a.disabled_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'opzione: la accende un amministratore degli accessi attivo dell''organizzazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('access_mode:' || l_tenant::text));
  SELECT strict_access_governance, strict_access_changed_at INTO l_cur, l_off_since FROM tenants WHERE id = l_tenant FOR UPDATE;
  IF l_cur THEN RETURN false; END IF;
  UPDATE tenants SET strict_access_governance = true, strict_access_changed_at = clock_timestamp(), strict_access_changed_by = p_by WHERE id = l_tenant;
  -- R30-2: TUTTI i collegamenti aperti di chi governa o amministra coniati a opzione spenta, compresi quelli
  -- sull'account di chi accende (nessuna eccezione)
  WITH gone AS (
    UPDATE auth_tokens t SET revoked_at = now()
      FROM users u LEFT JOIN auth_accounts a ON a.user_id = u.id
     WHERE t.tenant_id = l_tenant AND u.id = t.user_id AND u.tenant_id = l_tenant
       AND t.used_at IS NULL AND t.revoked_at IS NULL AND t.purpose IN ('invite', 'reset')
       AND t.created_at >= coalesce(l_off_since, '-infinity'::timestamptz)
       AND (u.role::text IN ('caio', 'board', 'compliance', 'auditor') OR coalesce(a.is_admin, false))
    RETURNING t.user_id
  )
  SELECT count(*), count(*) FILTER (WHERE user_id = p_by) INTO l_revoked, l_own FROM gone;
  INSERT INTO audit_events (tenant_id, actor_id, actor_name, actor_role, auth_method, action, entity_type, entity_id, summary, before, after)
  VALUES (l_tenant, p_by, l_name, l_role, 'database', 'access.strict_enabled', 'tenant', l_tenant,
          left('Governo rigoroso degli accessi ACCESO da ' || l_name || ': da ora nomine, amministrazione, credenziali, disattivazioni e riattivazioni di chi governa vogliono la conferma di una seconda persona'
               || CASE WHEN l_revoked > 0 THEN '; collegamenti aperti di chi governa o amministra revocati: ' || l_revoked
                    || CASE WHEN l_own > 0 THEN ' (di cui ' || l_own || ' sull''account di chi accende)' ELSE '' END || ' (riparte una consegna regolare)' ELSE '' END, 1000),
          jsonb_build_object('strictAccessGovernance', false),
          jsonb_build_object('strictAccessGovernance', true, 'linksRevoked', l_revoked, 'ownLinksRevoked', l_own, 'writtenBy', 'agh_set_strict_access'));
  RETURN true;
END;
$$;
--> statement-breakpoint
-- R30-1 (b): cambi di users.active e auth_accounts.disabled_at sempre nel registro (come db.role_or_admin_changed)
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
    IF NEW.active IS NOT DISTINCT FROM OLD.active THEN RETURN NEW; END IF;
    l_tenant := NEW.tenant_id; l_user := NEW.id; l_name := NEW.name;
    l_what := CASE WHEN NEW.active THEN 'persona attiva' ELSE 'persona non attiva' END;
    l_before := jsonb_build_object('active', OLD.active);
    l_after := jsonb_build_object('active', NEW.active);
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
DROP TRIGGER IF EXISTS users_access_state_logged ON users;
--> statement-breakpoint
CREATE TRIGGER users_access_state_logged AFTER UPDATE OF active ON users FOR EACH ROW EXECUTE FUNCTION agh_access_state_logged();
--> statement-breakpoint
DROP TRIGGER IF EXISTS auth_accounts_access_state_logged ON auth_accounts;
--> statement-breakpoint
CREATE TRIGGER auth_accounts_access_state_logged AFTER UPDATE OF disabled_at ON auth_accounts FOR EACH ROW EXECUTE FUNCTION agh_access_state_logged();
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_access_mode_lapse_gone() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_access_state_logged() FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT EXECUTE ON FUNCTION agh_access_mode_lapse_gone() TO agh_app;
    REVOKE UPDATE (created_at) ON access_mode_proposals FROM agh_app;
  END IF;
END $$;
