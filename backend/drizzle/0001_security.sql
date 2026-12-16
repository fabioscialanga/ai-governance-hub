-- Sicurezza a livello di database: registro append-only, identificativo stabile degli impieghi,
-- permessi dell'utente applicativo, Row-Level Security.

-- 1) Registro append-only: qualunque UPDATE, DELETE o TRUNCATE su audit_events è rifiutato,
--    anche per il proprietario dello schema.
CREATE OR REPLACE FUNCTION audit_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events è append-only: % non consentito', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_events_no_update BEFORE UPDATE ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_events_append_only();
--> statement-breakpoint
CREATE TRIGGER audit_events_no_delete BEFORE DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_events_append_only();
--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events FOR EACH STATEMENT EXECUTE FUNCTION audit_events_append_only();
--> statement-breakpoint

-- 2) Identificativo dell'impiego stabile: il codice non cambia mai e una riga non si cancella
--    (così il codice non può essere riassegnato, nemmeno dopo il ritiro).
CREATE OR REPLACE FUNCTION ai_systems_code_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'un impiego non si cancella: va ritirato (codice %)', OLD.code USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.code IS DISTINCT FROM OLD.code THEN
    RAISE EXCEPTION 'il codice dell''impiego è immutabile (% → %)', OLD.code, NEW.code USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER ai_systems_code_no_update BEFORE UPDATE ON ai_systems FOR EACH ROW EXECUTE FUNCTION ai_systems_code_immutable();
--> statement-breakpoint
CREATE TRIGGER ai_systems_no_delete BEFORE DELETE ON ai_systems FOR EACH ROW EXECUTE FUNCTION ai_systems_code_immutable();
--> statement-breakpoint

-- 3) Permessi dell'utente applicativo (creato da docker/initdb/01-roles.sql).
--    Sul registro eventi solo INSERT e SELECT; tenants e users in sola lettura; nessuna DELETE sugli impieghi.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT USAGE ON SCHEMA public TO agh_app;
    GRANT SELECT ON tenants, users TO agh_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON
      profile_declarations, tenant_modules, applications, requirements, control_templates, evidence_types, system_requirements, controls,
      evidence, workflow_definitions, workflow_instances, tasks, decisions, proposals, role_qualifications, governance_snapshots
      TO agh_app;
    GRANT SELECT, INSERT, UPDATE ON ai_systems TO agh_app;
    REVOKE DELETE, TRUNCATE ON ai_systems FROM agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON audit_events FROM agh_app;
    GRANT SELECT, INSERT ON audit_events TO agh_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
--> statement-breakpoint

-- 4) Row-Level Security sulle tabelle di dominio (seconda linea di difesa oltre al filtro nei repository).
--    Il server esegue ogni richiesta in una transazione con set_config('app.tenant_id', <tenant>, true).
--    Senza app.tenant_id impostato nessuna riga è visibile.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'profile_declarations','tenant_modules','applications','requirements','control_templates','evidence_types',
    'ai_systems','system_requirements','controls','evidence','workflow_definitions',
    'workflow_instances','tasks','decisions','audit_events','proposals','role_qualifications','governance_snapshots'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;
