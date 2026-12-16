-- Usi non autorizzati (contratto shadow-0.1.0). NESSUNA CONVERSIONE DI DATI: solo tabelle nuove, vincoli, permessi e
-- funzioni. L'istanza v1 «3 casi rilevati» e l'attività di esempio NON si convertono qui: le sostituisce lo script
-- dimostrativo `npm run seed:shadow` (src/seed/shadow-demo.ts), che si lancia a mano.
--
-- Anonimato (SH.5): le segnalazioni NON hanno colonne di orario (solo `received_on`, il giorno) e NON hanno una colonna
-- per chi segnala, salvo il canale «dalle spese» (`expense_claim`, segnalazione nominativa di Procurement): il vincolo
-- `shadow_ai_reports_reporter_only_expenses` lo impone nel database. Il codice per seguire l'esito è solo un'impronta.
-- agh_app può cambiare di una segnalazione solo `released`, `case_id`, `need_id` (permessi per colonna).
--
-- Casi: `version` cresce di 1 a ogni scrittura (trigger) e i campi d'identità non cambiano; contributi e storia del
-- caso sono in sola aggiunta. Registro delle aree (`shadow_org_units`): agh_app lo legge soltanto.

CREATE TABLE IF NOT EXISTS shadow_org_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  responsible_id uuid REFERENCES users(id),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS shadow_ai_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  tool_name text NOT NULL CHECK (char_length(tool_name) BETWEEN 2 AND 120),
  tool_key text NOT NULL,
  tool_url_domain text CHECK (tool_url_domain IS NULL OR char_length(tool_url_domain) <= 120),
  reported_org_unit_id uuid NOT NULL REFERENCES shadow_org_units(id),
  org_unit_id uuid NOT NULL REFERENCES shadow_org_units(id),
  org_unit_confirmed boolean NOT NULL DEFAULT false,
  channel text NOT NULL CHECK (channel IN ('self_report', 'anonymous_form', 'expense_claim', 'technical_detection')),
  users_band text NOT NULL DEFAULT 'dont_know' CHECK (users_band IN ('one', '2_5', '6_20', 'over_20', 'dont_know')),
  step text NOT NULL CHECK (step IN ('source_check', 'risk', 'containment', 'block_decision', 'need', 'resolution', 'regularisation', 'monitoring', 'closure', 'closed')),
  detected_on date NOT NULL,
  created_on date NOT NULL,
  migrated boolean NOT NULL DEFAULT false,
  technical_period text,
  source_status text CHECK (source_status IN ('waiting', 'cleared', 'not_cleared')),
  source jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_uploaded_by uuid REFERENCES users(id),
  source_hr_signed_by uuid REFERENCES users(id),
  source_dpo_signed_by uuid REFERENCES users(id),
  risk jsonb,
  containment jsonb,
  block_proposed_by uuid REFERENCES users(id),
  block_decided_by uuid REFERENCES users(id),
  need jsonb,
  need_described_by uuid REFERENCES users(id),
  resolution jsonb,
  resolution_decided_by uuid REFERENCES users(id),
  regularisation_system_id uuid REFERENCES ai_systems(id),
  monitoring_until date,
  recurrences integer NOT NULL DEFAULT 0,
  closed_on date,
  closed_by uuid REFERENCES users(id),
  UNIQUE (tenant_id, code)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS shadow_ai_cases_tool_idx ON shadow_ai_cases (tenant_id, tool_key, org_unit_id);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION shadow_ai_case_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'caso: la versione deve crescere di uno a ogni scrittura' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.code <> OLD.code OR NEW.channel <> OLD.channel OR NEW.created_on <> OLD.created_on
     OR NEW.reported_org_unit_id <> OLD.reported_org_unit_id OR NEW.tool_key <> OLD.tool_key THEN
    RAISE EXCEPTION 'caso: i campi d''identità non cambiano' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER shadow_ai_cases_guard BEFORE UPDATE ON shadow_ai_cases FOR EACH ROW EXECUTE FUNCTION shadow_ai_case_guard();
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS shadow_ai_need_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  org_unit_id uuid NOT NULL REFERENCES shadow_org_units(id),
  need_hint text NOT NULL CHECK (char_length(need_hint) <= 500),
  received_on date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'project_started', 'alternative', 'not_now')),
  answer_rationale text,
  answer_system_id uuid REFERENCES ai_systems(id),
  answered_by uuid REFERENCES users(id),
  answered_on date
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS shadow_ai_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('use', 'need')),
  channel text NOT NULL CHECK (channel IN ('self_report', 'anonymous_form', 'expense_claim')),
  reporter_id uuid REFERENCES users(id),
  tool_name text CHECK (tool_name IS NULL OR char_length(tool_name) BETWEEN 2 AND 120),
  tool_key text,
  tool_url_domain text CHECK (tool_url_domain IS NULL OR char_length(tool_url_domain) <= 120),
  org_unit_id uuid NOT NULL REFERENCES shadow_org_units(id),
  data_entered text[] NOT NULL DEFAULT '{}',
  outputs_used_for text[] NOT NULL DEFAULT '{}',
  users_band text NOT NULL DEFAULT 'dont_know',
  need_hint text CHECK (need_hint IS NULL OR char_length(need_hint) <= 500),
  code_hash text NOT NULL UNIQUE,
  received_on date NOT NULL,
  released boolean NOT NULL DEFAULT false,
  case_id uuid REFERENCES shadow_ai_cases(id),
  need_id uuid REFERENCES shadow_ai_need_requests(id),
  CONSTRAINT shadow_ai_reports_reporter_only_expenses CHECK ((channel = 'expense_claim') = (reporter_id IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS shadow_ai_reports_pending_idx ON shadow_ai_reports (tenant_id, released, received_on);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS shadow_ai_planes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  case_id uuid NOT NULL REFERENCES shadow_ai_cases(id),
  slot text NOT NULL CHECK (slot IN ('personal_data', 'ip')),
  planes text[] NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'assessed')),
  task_id uuid REFERENCES tasks(id),
  reserve_reason text,
  outcome text,
  rationale text,
  assessed_by uuid REFERENCES users(id),
  assessed_on date,
  UNIQUE (case_id, slot)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS shadow_ai_contributions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  case_id uuid NOT NULL REFERENCES shadow_ai_cases(id),
  step text NOT NULL CHECK (step IN ('source_check', 'risk', 'containment', 'block_decision', 'need', 'resolution', 'regularisation', 'closure')),
  user_id uuid NOT NULL REFERENCES users(id),
  on_day date NOT NULL,
  UNIQUE (case_id, step, user_id)
);
--> statement-breakpoint
CREATE TRIGGER shadow_ai_contributions_append_only BEFORE UPDATE OR DELETE ON shadow_ai_contributions FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS shadow_ai_case_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  case_id uuid NOT NULL REFERENCES shadow_ai_cases(id),
  occurred_on date NOT NULL,
  at_day_start boolean NOT NULL DEFAULT false,
  actor_id uuid REFERENCES users(id),
  actor_name text NOT NULL,
  action text NOT NULL,
  summary text NOT NULL,
  rationale text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS shadow_ai_case_events_case_idx ON shadow_ai_case_events (tenant_id, case_id);
--> statement-breakpoint
CREATE TRIGGER shadow_ai_case_events_append_only BEFORE UPDATE OR DELETE ON shadow_ai_case_events FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS shadow_ai_catalog_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  system_id uuid NOT NULL REFERENCES ai_systems(id),
  allowed_uses text NOT NULL CHECK (char_length(allowed_uses) BETWEEN 10 AND 1000),
  allowed_data text[] NOT NULL DEFAULT '{}',
  cautions text NOT NULL DEFAULT '' CHECK (char_length(cautions) <= 1000),
  how_to_access text NOT NULL DEFAULT '' CHECK (char_length(how_to_access) <= 1000),
  recommended_for jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved')),
  proposed_by uuid NOT NULL REFERENCES users(id),
  proposed_on date NOT NULL,
  approved_by uuid REFERENCES users(id),
  approved_on date,
  CONSTRAINT shadow_ai_catalog_two_people CHECK (approved_by IS NULL OR approved_by <> proposed_by),
  UNIQUE (tenant_id, system_id)
);
--> statement-breakpoint
ALTER TABLE shadow_org_units ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shadow_org_units FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON shadow_org_units USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE shadow_ai_cases ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shadow_ai_cases FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON shadow_ai_cases USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE shadow_ai_need_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shadow_ai_need_requests FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON shadow_ai_need_requests USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE shadow_ai_reports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shadow_ai_reports FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON shadow_ai_reports USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE shadow_ai_planes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shadow_ai_planes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON shadow_ai_planes USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE shadow_ai_contributions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shadow_ai_contributions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON shadow_ai_contributions USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE shadow_ai_case_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shadow_ai_case_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON shadow_ai_case_events USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE shadow_ai_catalog_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE shadow_ai_catalog_entries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON shadow_ai_catalog_entries USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT ON shadow_org_units TO agh_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON shadow_org_units FROM agh_app;
    GRANT SELECT, INSERT, UPDATE ON shadow_ai_cases, shadow_ai_need_requests, shadow_ai_planes, shadow_ai_catalog_entries TO agh_app;
    REVOKE DELETE, TRUNCATE ON shadow_ai_cases, shadow_ai_need_requests, shadow_ai_planes, shadow_ai_catalog_entries FROM agh_app;
    GRANT SELECT, INSERT ON shadow_ai_reports TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON shadow_ai_reports FROM agh_app;
    GRANT UPDATE (released, case_id, need_id) ON shadow_ai_reports TO agh_app;
    GRANT SELECT, INSERT ON shadow_ai_contributions, shadow_ai_case_events TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON shadow_ai_contributions, shadow_ai_case_events FROM agh_app;
  END IF;
END $$;
