-- MVP 2, tappa 1: permessi dell'utente applicativo e Row-Level Security sulle tabelle nuove.
-- Le regole di dominio restano nel server; il database è la seconda linea di difesa.

-- 1) Versioni dell'analisi delle cause e chiavi dell'orologio delle scadenze: solo inserimenti.
CREATE OR REPLACE FUNCTION mvp2_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% è in sola aggiunta: % non consentito', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER incident_rca_versions_no_update BEFORE UPDATE OR DELETE ON incident_rca_versions FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
CREATE TRIGGER deadline_events_no_update BEFORE UPDATE OR DELETE ON deadline_events FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint

-- 2) Codice dell'incidente e dell'azione, origine e criterio di chiusura dell'azione: immutabili.
CREATE OR REPLACE FUNCTION mvp2_action_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code OR NEW.closure_criterion IS DISTINCT FROM OLD.closure_criterion
     OR NEW.original_due_date IS DISTINCT FROM OLD.original_due_date OR NEW.origin_type IS DISTINCT FROM OLD.origin_type
     OR NEW.origin_id IS DISTINCT FROM OLD.origin_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'codice, origine, scadenza originale e criterio di chiusura di un''azione non si modificano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER actions_immutable BEFORE UPDATE ON actions FOR EACH ROW EXECUTE FUNCTION mvp2_action_immutable();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mvp2_incident_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.system_id IS DISTINCT FROM OLD.system_id
     OR NEW.reporter_id IS DISTINCT FROM OLD.reporter_id OR NEW.reported_at IS DISTINCT FROM OLD.reported_at
     OR (OLD.severity_at_triage IS NOT NULL AND NEW.severity_at_triage IS DISTINCT FROM OLD.severity_at_triage) THEN
    RAISE EXCEPTION 'codice, impiego, segnalante, istante della segnalazione e gravità al triage di un incidente non si modificano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER incidents_immutable BEFORE UPDATE ON incidents FOR EACH ROW EXECUTE FUNCTION mvp2_incident_immutable();
--> statement-breakpoint

-- 3) Permessi dell'utente applicativo: nessuna cancellazione su incidenti, azioni, comunicazioni e prove.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON
      tenant_counters, notifications, tenant_policies, incidents, incident_severity_revisions, incident_containments,
      incident_rcas, notification_obligations, actions, action_postponements
      TO agh_app;
    GRANT SELECT, INSERT ON incident_rca_versions, deadline_events, action_proofs TO agh_app;
    REVOKE DELETE, TRUNCATE ON
      tenant_counters, notifications, tenant_policies, incidents, incident_severity_revisions, incident_containments,
      incident_rcas, incident_rca_versions, notification_obligations, actions, action_postponements, action_proofs, deadline_events
      FROM agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
--> statement-breakpoint

-- 4) Row-Level Security: senza app.tenant_id impostato nessuna riga è visibile.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tenant_counters','notifications','deadline_events','tenant_policies','incidents','incident_severity_revisions',
    'incident_containments','incident_rcas','incident_rca_versions','notification_obligations','actions',
    'action_postponements','action_proofs'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;
