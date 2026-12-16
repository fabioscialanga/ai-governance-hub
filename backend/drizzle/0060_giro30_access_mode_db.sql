-- Giro 30 (riprova 28–29). Tabella dei casi: docs/sicurezza/09-chi-da-potere-a-chi.md, sezione «Giro 30».
-- 1. R28-1 (Media): l'interruttore «governo rigoroso degli accessi» regge anche nel database.
--    - access_mode_proposals: una riga NASCE solo `pending`, senza campi di esito, da un amministratore attivo della
--      stessa organizzazione, con l'attesa (se c'è) di almeno 24 ore (trigger BEFORE INSERT);
--    - agh_app NON aggiorna più la riga: conferma, respinta, annullo, liberazione e scadenza passano da
--      agh_access_mode_close / agh_access_mode_expire (SECURITY DEFINER), che controllano chi decide, spengono davvero
--      l'opzione e scrivono l'evento nel registro nella stessa transazione;
--    - agh_set_strict_access(false, …) rifiuta sempre; agh_set_strict_access(true, …) accende e scrive l'evento.
-- 2. R28-2 (Bassa): alla riaccensione si revocano i collegamenti aperti (invito, reimpostazione) di chi governa o
--    amministra, tranne quelli di chi accende; il numero è nell'evento `access.strict_enabled`.
-- 3. R28-5 (Bassa): nuovo tipo di origine `console_same_hand` (membro del vertice creato dalla console nella stessa
--    esecuzione del primo amministratore).
-- CONVERSIONE DEI DATI: nessuna. Le proposte di spegnimento già decise restano come sono; una proposta `pending`
-- esistente resta valida e si decide con le funzioni nuove.

CREATE OR REPLACE FUNCTION agh_access_mode_proposal_insert() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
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
DROP TRIGGER IF EXISTS access_mode_proposals_insert ON access_mode_proposals;
--> statement-breakpoint
CREATE TRIGGER access_mode_proposals_insert BEFORE INSERT ON access_mode_proposals FOR EACH ROW EXECUTE FUNCTION agh_access_mode_proposal_insert();
--> statement-breakpoint
-- l'esito si scrive solo da dentro agh_access_mode_close / agh_access_mode_expire (che segnano la riga in app.access_mode_close)
CREATE OR REPLACE FUNCTION agh_access_mode_proposal_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'una proposta di spegnimento già decisa non cambia' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.proposed_by <> OLD.proposed_by OR NEW.proposed_at <> OLD.proposed_at
     OR NEW.release_at IS DISTINCT FROM OLD.release_at THEN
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
  p access_mode_proposals%ROWTYPE;
  l_name text;
  l_role text;
  l_active boolean;
  l_title boolean;
  l_proposer text;
  l_action text;
  l_summary text;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'proposta di spegnimento: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  SELECT * INTO p FROM access_mode_proposals WHERE tenant_id = l_tenant AND id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'proposta di spegnimento inesistente in questa organizzazione' USING ERRCODE = 'no_data_found'; END IF;
  IF p.status <> 'pending' THEN RAISE EXCEPTION 'proposta di spegnimento già decisa' USING ERRCODE = 'insufficient_privilege'; END IF;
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
    -- i tempi li controlla il database con il suo orologio (non quello dell'applicazione)
    IF p.release_at > clock_timestamp() THEN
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
         decided_at = clock_timestamp(), decision_rationale = p_rationale
   WHERE id = p.id;
  PERFORM set_config('app.access_mode_close', '', true);
  IF p_status IN ('confirmed', 'released') THEN
    UPDATE tenants SET strict_access_governance = false, strict_access_changed_at = clock_timestamp(), strict_access_changed_by = p_by
     WHERE id = l_tenant AND strict_access_governance;
    IF NOT FOUND THEN RAISE EXCEPTION 'governo rigoroso degli accessi già spento' USING ERRCODE = 'insufficient_privilege'; END IF;
    l_action := 'access.strict_disabled';
    l_summary := 'Governo rigoroso degli accessi SPENTO: proposto da ' || coalesce(l_proposer, 'una persona')
      || CASE WHEN p_status = 'confirmed' THEN ', confermato da ' || l_name ELSE ', applicato dopo l''attesa senza seconda persona' END
      || '. Le proposte sugli accessi in attesa decadono';
  ELSIF p_status = 'rejected' THEN
    l_action := 'access.strict_off_rejected';
    l_summary := 'Respinta da ' || l_name || ': la proposta di ' || coalesce(l_proposer, 'una persona') || ' di spegnere il governo rigoroso degli accessi';
  ELSE
    l_action := 'access.strict_off_cancelled';
    l_summary := 'Annullata da chi l''aveva fatta (' || l_name || '): la proposta di spegnere il governo rigoroso degli accessi';
  END IF;
  INSERT INTO audit_events (tenant_id, actor_id, actor_name, actor_role, auth_method, action, entity_type, entity_id, summary, rationale, before, after)
  VALUES (l_tenant, p_by, l_name, l_role, 'password', l_action, 'tenant', l_tenant, left(l_summary, 1000), p_rationale,
          jsonb_build_object('proposalId', p.id, 'status', 'pending', 'strictAccessGovernance', true),
          jsonb_build_object('proposalId', p.id, 'status', p_status, 'strictAccessGovernance', p_status NOT IN ('confirmed', 'released'),
                             'via', CASE p_status WHEN 'confirmed' THEN 'two_person' WHEN 'released' THEN 'after_wait' ELSE NULL END,
                             'writtenBy', 'agh_access_mode_close'));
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
CREATE OR REPLACE FUNCTION agh_set_strict_access(p_on boolean, p_by uuid, p_proposal uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  l_cur boolean;
  l_off_since timestamptz;
  l_name text;
  l_role text;
  l_revoked integer;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'opzione: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NOT p_on THEN
    -- giro 30 (R28-1): lo spegnimento lo fa solo agh_access_mode_close (proposta confermata o liberata, con l'evento)
    RAISE EXCEPTION 'governo rigoroso: si spegne solo con agh_access_mode_close (proposta confermata da una seconda persona)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT u.name, u.role::text INTO l_name, l_role FROM users u JOIN auth_accounts a ON a.user_id = u.id
   WHERE u.tenant_id = l_tenant AND u.id = p_by AND u.active AND a.is_admin AND a.disabled_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'opzione: la accende un amministratore degli accessi attivo dell''organizzazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- strict_access_changed_at di un'organizzazione spenta = quando è stata spenta (null: spenta da sempre)
  SELECT strict_access_governance, strict_access_changed_at INTO l_cur, l_off_since FROM tenants WHERE id = l_tenant FOR UPDATE;
  IF l_cur THEN RETURN false; END IF;
  UPDATE tenants SET strict_access_governance = true, strict_access_changed_at = clock_timestamp(), strict_access_changed_by = p_by WHERE id = l_tenant;
  -- R28-2: i collegamenti aperti di chi governa o amministra, coniati a opzione spenta, non valgono più
  UPDATE auth_tokens t SET revoked_at = now()
    FROM users u LEFT JOIN auth_accounts a ON a.user_id = u.id
   WHERE t.tenant_id = l_tenant AND u.id = t.user_id AND u.tenant_id = l_tenant AND t.user_id <> p_by
     AND t.used_at IS NULL AND t.revoked_at IS NULL AND t.purpose IN ('invite', 'reset')
     AND t.created_at >= coalesce(l_off_since, '-infinity'::timestamptz)
     AND (u.role::text IN ('caio', 'board', 'compliance', 'auditor') OR coalesce(a.is_admin, false));
  GET DIAGNOSTICS l_revoked = ROW_COUNT;
  INSERT INTO audit_events (tenant_id, actor_id, actor_name, actor_role, auth_method, action, entity_type, entity_id, summary, before, after)
  VALUES (l_tenant, p_by, l_name, l_role, 'password', 'access.strict_enabled', 'tenant', l_tenant,
          left('Governo rigoroso degli accessi ACCESO da ' || l_name || ': da ora nomine, amministrazione, credenziali, disattivazioni e riattivazioni di chi governa vogliono la conferma di una seconda persona'
               || CASE WHEN l_revoked > 0 THEN '; collegamenti aperti di chi governa o amministra revocati: ' || l_revoked || ' (riparte una consegna regolare)' ELSE '' END, 1000),
          jsonb_build_object('strictAccessGovernance', false),
          jsonb_build_object('strictAccessGovernance', true, 'linksRevoked', l_revoked, 'writtenBy', 'agh_set_strict_access'));
  RETURN true;
END;
$$;
--> statement-breakpoint
ALTER TABLE account_origins DROP CONSTRAINT IF EXISTS account_origins_kind_check;
--> statement-breakpoint
ALTER TABLE account_origins ADD CONSTRAINT account_origins_kind_check CHECK (kind IN ('create', 'invite', 'credential_reset', 'mfa_reset', 'appointment', 'admin_grant', 'link_delivered', 'recovery_after_wait', 'console_same_hand'));
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_access_mode_close(uuid, uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_access_mode_expire(timestamptz) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_access_mode_proposal_insert() FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    REVOKE UPDATE ON access_mode_proposals FROM agh_app;
    GRANT EXECUTE ON FUNCTION agh_access_mode_close(uuid, uuid, text, text) TO agh_app;
    GRANT EXECUTE ON FUNCTION agh_access_mode_expire(timestamptz) TO agh_app;
  END IF;
END $$;
