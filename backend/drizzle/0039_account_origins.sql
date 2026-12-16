-- Giro 20 (T-215…T-218 e debito). NESSUNA CONVERSIONE DI DATI: solo strutture nuove, colonne con valore predefinito,
-- vincoli allargati, permessi e funzioni. Le origini delle persone già esistenti NON sono ricostruite: per loro valgono
-- solo le nomine già registrate in `role_appointments` (0038), lette come origine di chi le ha proposte.
--
-- 1. ORIGINI DEGLI ACCOUNT (`account_origins`): chi ha messo le mani sulle credenziali o sul ruolo di un account
--    (creazione, invito, reimpostazione, azzeramento del secondo fattore, nomina, flag di amministratore, collegamento
--    consegnato, recupero dopo l'attesa). Sola aggiunta; agh_app la LEGGE soltanto e scrive solo con la funzione
--    `agh_record_origin` (che controlla organizzazione e persone). Aggiungere un'origine aggiunge solo esclusioni.
-- 2. `role_appointments`: agh_app non la scrive più a mano; solo con `agh_record_appointment`, che per una nomina «in
--    due persone» esige una proposta confermata con le stesse persone.
-- 3. `role_proposals`: tipo `mfa_reset`; esiti `expired` (scadenza dopo 14 giorni) e `released` (collegamento
--    liberato dopo l'attesa senza seconda persona); `release_at`, `released_to`.
-- 4. T-214, residui: evento anche all'INSERIMENTO di una persona con ruolo di governo; autore del database da
--    `session_user` accanto a quello dichiarato dall'applicazione (`app.user_id`, non verificato).
-- 5. `event_chain_progress`: agh_app non la scrive più; il punto di ripresa avanza solo con
--    `agh_chain_progress_advance`, che RIVERIFICA nel database il tratto dichiarato. `event_chain_checks.verified_from`:
--    una verifica ripresa a metà non è registrata come completa.

CREATE TABLE IF NOT EXISTS account_origins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  origin_user_id uuid NOT NULL REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('create', 'invite', 'credential_reset', 'mfa_reset', 'appointment', 'admin_grant', 'link_delivered', 'recovery_after_wait')),
  ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  db_user text NOT NULL DEFAULT session_user,
  CHECK (user_id <> origin_user_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS account_origins_origin_idx ON account_origins (tenant_id, origin_user_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS account_origins_user_idx ON account_origins (tenant_id, user_id);
--> statement-breakpoint
CREATE TRIGGER account_origins_append_only BEFORE UPDATE OR DELETE ON account_origins FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
ALTER TABLE account_origins ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE account_origins FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON account_origins USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_record_origin(p_user uuid, p_origin uuid, p_kind text, p_ref text, p_at timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'origine: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF p_user = p_origin THEN RETURN; END IF;
  IF (SELECT count(*) FROM users WHERE tenant_id = l_tenant AND id IN (p_user, p_origin)) <> 2 THEN
    RAISE EXCEPTION 'origine: persone fuori dall''organizzazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO account_origins (tenant_id, user_id, origin_user_id, kind, ref, created_at)
  VALUES (l_tenant, p_user, p_origin, p_kind, left(p_ref, 200), coalesce(p_at, now()));
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_record_appointment(
  p_user uuid, p_role text, p_previous_role text, p_is_admin boolean, p_previous_admin boolean, p_appointed_by uuid[],
  p_at timestamptz, p_waiting_until timestamptz, p_via text, p_proposal uuid
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  l_id uuid;
  l_ok boolean;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'nomina: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE tenant_id = l_tenant AND id = p_user) THEN
    RAISE EXCEPTION 'nomina: persona fuori dall''organizzazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_via = 'two_person' THEN
    SELECT (status = 'confirmed' AND target_user_id = p_user AND proposed_by = ANY (p_appointed_by) AND decided_by = ANY (p_appointed_by))
      INTO l_ok FROM role_proposals WHERE tenant_id = l_tenant AND id = p_proposal;
    IF NOT coalesce(l_ok, false) THEN
      RAISE EXCEPTION 'nomina in due persone senza una proposta confermata dalle stesse persone' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  INSERT INTO role_appointments (tenant_id, user_id, role, previous_role, is_admin, previous_admin, appointed_by, appointed_at, waiting_until, via, proposal_id)
  VALUES (l_tenant, p_user, p_role, p_previous_role, p_is_admin, p_previous_admin, coalesce(p_appointed_by, '{}'), coalesce(p_at, now()), p_waiting_until, p_via, p_proposal)
  RETURNING id INTO l_id;
  RETURN l_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_record_origin(uuid, uuid, text, text, timestamptz) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_record_appointment(uuid, text, text, boolean, boolean, uuid[], timestamptz, timestamptz, text, uuid) FROM PUBLIC;
--> statement-breakpoint

-- ---------------------------------------------------------------- proposte: tipi ed esiti nuovi
ALTER TABLE role_proposals DROP CONSTRAINT IF EXISTS role_proposals_kind_check;
--> statement-breakpoint
ALTER TABLE role_proposals ADD CONSTRAINT role_proposals_kind_check CHECK (kind IN ('create', 'role', 'admin', 'invite', 'mfa_reset'));
--> statement-breakpoint
ALTER TABLE role_proposals DROP CONSTRAINT IF EXISTS role_proposals_status_check;
--> statement-breakpoint
ALTER TABLE role_proposals ADD CONSTRAINT role_proposals_status_check CHECK (status IN ('pending', 'confirmed', 'rejected', 'cancelled', 'expired', 'released'));
--> statement-breakpoint
ALTER TABLE role_proposals ADD COLUMN IF NOT EXISTS release_at timestamptz;
--> statement-breakpoint
ALTER TABLE role_proposals ADD COLUMN IF NOT EXISTS released_to uuid REFERENCES users(id);
--> statement-breakpoint
-- liberato solo a chi ha proposto e solo se la proposta aveva un'attesa (l'ora la controlla l'applicazione)
ALTER TABLE role_proposals ADD CONSTRAINT role_proposals_release_check CHECK (status <> 'released' OR (release_at IS NOT NULL AND released_to = proposed_by));
--> statement-breakpoint

-- ---------------------------------------------------------------- T-214, residui
CREATE OR REPLACE FUNCTION agh_role_change_logged() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid;
  l_user uuid;
  l_name text;
  l_actor uuid := nullif(current_setting('app.user_id', true), '')::uuid;
  l_actor_name text;
  l_what text;
  l_before jsonb;
  l_after jsonb;
  l_db_user text := session_user;
BEGIN
  IF TG_TABLE_NAME = 'users' THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.role::text NOT IN ('caio', 'board', 'compliance', 'auditor') THEN RETURN NEW; END IF;
      l_what := 'nuova persona con ruolo ' || NEW.role::text;
      l_before := jsonb_build_object('role', NULL);
    ELSE
      IF NEW.role IS NOT DISTINCT FROM OLD.role THEN RETURN NEW; END IF;
      l_what := 'ruolo da ' || OLD.role::text || ' a ' || NEW.role::text;
      l_before := jsonb_build_object('role', OLD.role::text);
    END IF;
    l_tenant := NEW.tenant_id; l_user := NEW.id; l_name := NEW.name;
    l_after := jsonb_build_object('role', NEW.role::text);
  ELSE
    IF TG_OP = 'UPDATE' AND NEW.is_admin IS NOT DISTINCT FROM OLD.is_admin THEN RETURN NEW; END IF;
    IF TG_OP = 'INSERT' AND NOT NEW.is_admin THEN RETURN NEW; END IF;
    SELECT u.tenant_id, u.id, u.name INTO l_tenant, l_user, l_name FROM users u WHERE u.id = NEW.user_id;
    IF l_tenant IS NULL THEN RETURN NEW; END IF;
    l_what := CASE WHEN NEW.is_admin THEN 'amministratore degli accessi: concesso' ELSE 'amministratore degli accessi: tolto' END;
    l_before := jsonb_build_object('isAdmin', CASE WHEN TG_OP = 'INSERT' THEN false ELSE OLD.is_admin END);
    l_after := jsonb_build_object('isAdmin', NEW.is_admin);
  END IF;
  IF l_actor IS NOT NULL THEN SELECT name INTO l_actor_name FROM users WHERE id = l_actor; END IF;
  INSERT INTO audit_events (tenant_id, actor_id, actor_name, actor_role, auth_method, action, entity_type, entity_id, system_id, summary, rationale, before, after)
  VALUES (
    l_tenant, l_actor, coalesce(l_actor_name, 'Database (' || l_db_user || ')'), NULL, 'database',
    'db.role_or_admin_changed', 'user', l_user, NULL,
    'Cambio registrato dal database per ' || l_name || ': ' || l_what || ' (utente del database: ' || l_db_user ||
      CASE WHEN l_actor IS NOT NULL THEN '; autore dichiarato dall''applicazione, non verificato' ELSE '' END ||
      CASE WHEN coalesce(current_setting('app.role_change', true), '') = 'on' THEN ', dal punto unico del cambio di ruolo' ELSE ', fuori dal punto unico' END || ')',
    NULL, l_before, l_after || jsonb_build_object('dbUser', l_db_user, 'dbSessionUser', session_user, 'dbCurrentUser', current_user,
      'declaredActorId', l_actor, 'actorVerified', false, 'viaRoleChange', coalesce(current_setting('app.role_change', true), '') = 'on')
  );
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS users_role_logged_insert ON users;
--> statement-breakpoint
CREATE TRIGGER users_role_logged_insert AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION agh_role_change_logged();
--> statement-breakpoint
ALTER TABLE users ENABLE ALWAYS TRIGGER users_role_logged_insert;
--> statement-breakpoint

-- ---------------------------------------------------------------- catena: punto di ripresa protetto
ALTER TABLE event_chain_checks ADD COLUMN IF NOT EXISTS verified_from bigint NOT NULL DEFAULT 1;
--> statement-breakpoint
-- il tratto [p_from, p_to] della catena dell'organizzazione è integro (impronte, anelli, posizione; legame con la riga
-- precedente o con l'àncora di conservazione)
CREATE OR REPLACE FUNCTION agh_chain_range_ok(p_table text, p_key text, p_from bigint, p_to bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_cond text;
  l_canon text;
  l_bad bigint;
  l_lo bigint;
  l_first_prev text;
  l_expected text;
BEGIN
  IF p_table = 'audit_events' THEN l_cond := 'tenant_id = $1::uuid'; l_canon := 'audit_event_canon(a)';
  ELSIF p_table = 'security_events' THEN l_cond := 'chain_key = $1'; l_canon := 'security_event_canon(a)';
  ELSE RAISE EXCEPTION 'catena sconosciuta' USING ERRCODE = 'insufficient_privilege'; END IF;
  EXECUTE format($q$
    with r as (
      select chain_seq, prev_hash, hash, agh_chain_hash(prev_hash, %s) as calc,
             lag(hash) over (order by chain_seq) as lh, lag(chain_seq) over (order by chain_seq) as ls
      from %I a where %s and chain_seq between $2 and $3)
    select count(*) filter (where calc is distinct from hash or (ls is not null and (chain_seq <> ls + 1 or prev_hash is distinct from lh))), min(chain_seq)
    from r $q$, l_canon, p_table, l_cond)
  INTO l_bad, l_lo USING p_key, p_from, p_to;
  IF l_lo IS NULL THEN RETURN true; END IF;
  IF l_bad > 0 THEN RETURN false; END IF;
  EXECUTE format('select prev_hash from %I a where %s and chain_seq = $2', p_table, l_cond) INTO l_first_prev USING p_key, l_lo;
  IF l_lo > 1 THEN
    EXECUTE format('select hash from %I a where %s and chain_seq = $2', p_table, l_cond) INTO l_expected USING p_key, l_lo - 1;
    IF l_expected IS NULL THEN
      SELECT through_hash INTO l_expected FROM event_chain_anchors WHERE chain_table = p_table AND chain_key = p_key AND through_seq = l_lo - 1 ORDER BY created_at DESC LIMIT 1;
    END IF;
    IF l_expected IS NULL THEN RETURN false; END IF;
  END IF;
  RETURN l_first_prev IS NOT DISTINCT FROM l_expected;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_chain_progress_begin(p_table text, p_resume boolean) RETURNS TABLE (from_seq bigint, to_seq bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  l_hi bigint;
  l_p event_chain_progress%ROWTYPE;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'catena: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF p_table = 'audit_events' THEN SELECT max(chain_seq) INTO l_hi FROM audit_events WHERE tenant_id = l_tenant;
  ELSIF p_table = 'security_events' THEN SELECT max(chain_seq) INTO l_hi FROM security_events WHERE chain_key = l_tenant::text;
  ELSE RAISE EXCEPTION 'catena sconosciuta' USING ERRCODE = 'insufficient_privilege'; END IF;
  SELECT * INTO l_p FROM event_chain_progress WHERE tenant_id = l_tenant AND chain_table = p_table;
  IF p_resume AND l_p.tenant_id IS NOT NULL AND l_p.finished_at IS NULL AND l_p.through_seq < l_p.run_head_seq THEN
    from_seq := l_p.through_seq + 1; to_seq := l_p.run_head_seq;
    UPDATE event_chain_progress SET updated_at = now() WHERE tenant_id = l_tenant AND chain_table = p_table;
  ELSE
    from_seq := 1; to_seq := coalesce(l_hi, 0);
    INSERT INTO event_chain_progress (tenant_id, chain_table, run_head_seq, through_seq, started_at, updated_at, finished_at)
    VALUES (l_tenant, p_table, to_seq, 0, now(), now(), NULL)
    ON CONFLICT (tenant_id, chain_table) DO UPDATE SET run_head_seq = excluded.run_head_seq, through_seq = 0, started_at = now(), updated_at = now(), finished_at = NULL;
  END IF;
  RETURN NEXT;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_chain_progress_advance(p_table text, p_through bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  l_p event_chain_progress%ROWTYPE;
BEGIN
  SELECT * INTO l_p FROM event_chain_progress WHERE tenant_id = l_tenant AND chain_table = p_table FOR UPDATE;
  IF l_p.tenant_id IS NULL OR l_p.finished_at IS NOT NULL THEN RAISE EXCEPTION 'catena: nessuna verifica in corso' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF p_through <= l_p.through_seq OR p_through > l_p.run_head_seq THEN RAISE EXCEPTION 'catena: punto di ripresa non valido' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NOT agh_chain_range_ok(p_table, l_tenant::text, l_p.through_seq + 1, p_through) THEN
    RAISE EXCEPTION 'catena: il tratto dichiarato non è integro' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE event_chain_progress SET through_seq = p_through, updated_at = now() WHERE tenant_id = l_tenant AND chain_table = p_table;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_chain_progress_finish(p_table text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE event_chain_progress SET finished_at = now(), updated_at = now()
  WHERE tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid AND chain_table = p_table;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_chain_range_ok(text, text, bigint, bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_chain_progress_begin(text, boolean) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_chain_progress_advance(text, bigint) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_chain_progress_finish(text) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT ON account_origins TO agh_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON account_origins FROM agh_app;
    GRANT EXECUTE ON FUNCTION agh_record_origin(uuid, uuid, text, text, timestamptz) TO agh_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON role_appointments FROM agh_app;
    GRANT EXECUTE ON FUNCTION agh_record_appointment(uuid, text, text, boolean, boolean, uuid[], timestamptz, timestamptz, text, uuid) TO agh_app;
    GRANT UPDATE (released_to) ON role_proposals TO agh_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON event_chain_progress FROM agh_app;
    GRANT EXECUTE ON FUNCTION agh_chain_progress_begin(text, boolean) TO agh_app;
    GRANT EXECUTE ON FUNCTION agh_chain_progress_advance(text, bigint) TO agh_app;
    GRANT EXECUTE ON FUNCTION agh_chain_progress_finish(text) TO agh_app;
  END IF;
END $$;
