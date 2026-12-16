-- Giro 19, T-210: i ruoli di governo e di controllo (CAIO, vertice, Compliance, auditor) e il flag di amministratore si
-- danno e si tolgono in DUE persone: proposta di un amministratore, conferma di una seconda persona ammessa (un altro
-- amministratore o un membro del vertice; mai chi propone, mai la persona interessata). Senza una seconda persona la
-- nomina vale con un periodo di attesa. Ogni nomina resta in `role_appointments`: da lì la parte in causa ereditata
-- («nominato da X il …») e l'annotazione «ha questo ruolo dal …».
-- T-214: un trigger del database scrive nel registro (catena) ogni cambio di `users.role` e di `auth_accounts.is_admin`,
-- qualunque sia la via (applicazione, riga di comando, console del database).

CREATE TABLE IF NOT EXISTS role_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('create', 'role', 'admin', 'invite')),
  target_user_id uuid NOT NULL REFERENCES users(id),
  from_role text,
  to_role text,
  admin_to boolean,
  rationale text,
  uncovered_ack boolean NOT NULL DEFAULT false,
  proposed_by uuid NOT NULL REFERENCES users(id),
  proposed_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected', 'cancelled')),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  decision_rationale text,
  CHECK (proposed_by <> target_user_id),
  CHECK (decided_by IS NULL OR (decided_by <> proposed_by AND decided_by <> target_user_id))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS role_proposals_pending_uq ON role_proposals (tenant_id, target_user_id) WHERE status = 'pending';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS role_appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL,
  previous_role text,
  is_admin boolean,
  previous_admin boolean,
  appointed_by uuid[] NOT NULL DEFAULT '{}',
  appointed_at timestamptz NOT NULL DEFAULT now(),
  waiting_until timestamptz,
  via text NOT NULL CHECK (via IN ('two_person', 'waiting_period', 'revocation', 'ordinary')),
  proposal_id uuid REFERENCES role_proposals(id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS role_appointments_user_idx ON role_appointments (tenant_id, user_id, appointed_at DESC);
--> statement-breakpoint
CREATE TRIGGER role_appointments_append_only BEFORE UPDATE OR DELETE ON role_appointments FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
-- una proposta si decide una volta sola: da `pending` a un esito, poi non cambia più
CREATE OR REPLACE FUNCTION agh_role_proposal_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'una proposta di ruolo già decisa non cambia' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.kind <> OLD.kind OR NEW.target_user_id <> OLD.target_user_id
     OR NEW.to_role IS DISTINCT FROM OLD.to_role OR NEW.admin_to IS DISTINCT FROM OLD.admin_to OR NEW.proposed_by <> OLD.proposed_by
     OR NEW.proposed_at <> OLD.proposed_at THEN
    RAISE EXCEPTION 'di una proposta di ruolo cambia solo l''esito' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER role_proposals_once BEFORE UPDATE ON role_proposals FOR EACH ROW EXECUTE FUNCTION agh_role_proposal_once();
--> statement-breakpoint
CREATE TRIGGER role_proposals_no_delete BEFORE DELETE ON role_proposals FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
ALTER TABLE role_proposals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE role_proposals FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON role_proposals USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE role_appointments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE role_appointments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON role_appointments USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT ON role_proposals TO agh_app;
    GRANT UPDATE (status, decided_by, decided_at, decision_rationale) ON role_proposals TO agh_app;
    REVOKE DELETE, TRUNCATE ON role_proposals FROM agh_app;
    GRANT SELECT, INSERT ON role_appointments TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON role_appointments FROM agh_app;
    -- il flag di amministratore si cambia anche dall'applicazione (proposta confermata da una seconda persona)
    GRANT UPDATE (is_admin) ON auth_accounts TO agh_app;
  END IF;
END $$;
--> statement-breakpoint

-- ---------------------------------------------------------------- T-214: ogni cambio di ruolo o di flag nel registro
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
BEGIN
  IF TG_TABLE_NAME = 'users' THEN
    IF NEW.role IS NOT DISTINCT FROM OLD.role THEN RETURN NEW; END IF;
    l_tenant := NEW.tenant_id; l_user := NEW.id; l_name := NEW.name;
    l_what := 'ruolo da ' || OLD.role::text || ' a ' || NEW.role::text;
    l_before := jsonb_build_object('role', OLD.role::text);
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
    l_tenant, l_actor, coalesce(l_actor_name, 'Database (' || current_user || ')'), NULL, 'database',
    'db.role_or_admin_changed', 'user', l_user, NULL,
    'Cambio registrato dal database per ' || l_name || ': ' || l_what || ' (utente del database: ' || current_user ||
      CASE WHEN coalesce(current_setting('app.role_change', true), '') = 'on' THEN ', dal punto unico del cambio di ruolo' ELSE ', fuori dal punto unico' END || ')',
    NULL, l_before, l_after || jsonb_build_object('dbUser', current_user, 'viaRoleChange', coalesce(current_setting('app.role_change', true), '') = 'on')
  );
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS users_role_logged ON users;
--> statement-breakpoint
CREATE TRIGGER users_role_logged AFTER UPDATE OF role ON users FOR EACH ROW EXECUTE FUNCTION agh_role_change_logged();
--> statement-breakpoint
DROP TRIGGER IF EXISTS auth_accounts_admin_logged ON auth_accounts;
--> statement-breakpoint
CREATE TRIGGER auth_accounts_admin_logged AFTER INSERT OR UPDATE OF is_admin ON auth_accounts FOR EACH ROW EXECUTE FUNCTION agh_role_change_logged();
--> statement-breakpoint
-- anche con session_replication_role = replica: il cambio non resta mai senza evento
ALTER TABLE users ENABLE ALWAYS TRIGGER users_role_logged;
--> statement-breakpoint
ALTER TABLE auth_accounts ENABLE ALWAYS TRIGGER auth_accounts_admin_logged;
--> statement-breakpoint
-- il flag di amministratore dall'applicazione solo con la conferma di una seconda persona (punto unico)
CREATE OR REPLACE FUNCTION agh_admin_flag_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'agh_app' AND NEW.is_admin IS DISTINCT FROM OLD.is_admin AND coalesce(current_setting('app.role_change', true), '') <> 'on' THEN
    RAISE EXCEPTION 'il flag di amministratore si cambia solo dal punto unico del cambio di ruolo' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS auth_accounts_admin_guard ON auth_accounts;
--> statement-breakpoint
CREATE TRIGGER auth_accounts_admin_guard BEFORE UPDATE OF is_admin ON auth_accounts FOR EACH ROW EXECUTE FUNCTION agh_admin_flag_guard();
--> statement-breakpoint

-- ---------------------------------------------------------------- giro 19: contatore degli eventi di sicurezza, limite per transazione
-- Il guardiano (0032) limita ogni aggiornamento a +10; qui anche la SOMMA degli aumenti in una stessa transazione
-- (`SECURITY_EVENTS_MAX_BUMP_PER_TX`, 20): con le credenziali di agh_app non si gonfia un contatore con molti UPDATE
-- nella stessa transazione. Il conto per transazione sta in una tabella che agh_app non può leggere né scrivere.
CREATE UNLOGGED TABLE IF NOT EXISTS security_event_tx_bumps (
  tx bigint PRIMARY KEY,
  n integer NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
REVOKE ALL ON security_event_tx_bumps FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION security_events_tx_limit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_total integer;
  l_max constant integer := 20;
BEGIN
  IF NEW.count <= OLD.count THEN RETURN NEW; END IF;
  INSERT INTO security_event_tx_bumps (tx, n) VALUES (txid_current(), NEW.count - OLD.count)
  ON CONFLICT (tx) DO UPDATE SET n = security_event_tx_bumps.n + excluded.n
  RETURNING n INTO l_total;
  IF l_total > l_max THEN
    RAISE EXCEPTION 'security_events: in una transazione i contatori salgono al più di % in tutto', l_max USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- pulizia leggera delle transazioni concluse da più di un'ora
  IF txid_current() % 97 = 0 THEN DELETE FROM security_event_tx_bumps WHERE at < now() - interval '1 hour'; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS security_events_tx_limit ON security_events;
--> statement-breakpoint
CREATE TRIGGER security_events_tx_limit BEFORE UPDATE OF count ON security_events FOR EACH ROW EXECUTE FUNCTION security_events_tx_limit();
--> statement-breakpoint
ALTER TABLE security_events ENABLE ALWAYS TRIGGER security_events_tx_limit;
--> statement-breakpoint

-- ---------------------------------------------------------------- giro 19: verifica della catena senza lock di scrittura
-- La verifica legge fino a una testa fissata all'avvio (`run_head_seq`), a segmenti, ognuno in una sua transazione di
-- sola lettura; dopo ogni segmento integro salva il punto di ripresa (`through_seq`). Nessun lock sul registro: le
-- scritture dell'applicazione non aspettano mai la verifica.
CREATE TABLE IF NOT EXISTS event_chain_progress (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  chain_table text NOT NULL CHECK (chain_table IN ('audit_events', 'security_events')),
  run_head_seq bigint NOT NULL,
  through_seq bigint NOT NULL DEFAULT 0,
  started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  PRIMARY KEY (tenant_id, chain_table)
);
--> statement-breakpoint
ALTER TABLE event_chain_progress ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE event_chain_progress FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON event_chain_progress USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON event_chain_progress TO agh_app;
    REVOKE DELETE, TRUNCATE ON event_chain_progress FROM agh_app;
  END IF;
END $$;
