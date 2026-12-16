-- audit-0.8.0 (T-201): rete del database su chi verifica il lavoro di verifica.
-- Per le azioni dei rilievi e per la verifica anticipata, chi è indicato come verificatore (verifier_id) o chi ha
-- verificato (verified_by) non è mai: il responsabile dell'azione, il responsabile dell'impiego; per la verifica
-- anticipata nemmeno chi ha progettato il punto, chi ne tiene la sospensione, i revisori, chi ha verificato le quattro
-- condizioni o chi ha fornito i dati. Le regole complete (anche per le altre azioni) restano nel punto unico del server.
CREATE OR REPLACE FUNCTION mvp2_action_verifier_not_party() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  who uuid;
  sys_owner uuid;
BEGIN
  IF NEW.duty_kind NOT IN ('audit_finding', 'early_verification') THEN
    RETURN NEW;
  END IF;
  SELECT owner_id INTO sys_owner FROM ai_systems WHERE tenant_id = NEW.tenant_id AND id = NEW.system_id;
  FOREACH who IN ARRAY ARRAY[
      CASE WHEN TG_OP = 'INSERT' OR NEW.verifier_id IS DISTINCT FROM OLD.verifier_id THEN NEW.verifier_id END,
      CASE WHEN TG_OP = 'INSERT' OR NEW.verified_by IS DISTINCT FROM OLD.verified_by THEN NEW.verified_by END] LOOP
    -- solo i valori nuovi o cambiati (una riga storica non si riscrive)
    CONTINUE WHEN who IS NULL;
    IF who = NEW.owner_id OR who IS NOT DISTINCT FROM sys_owner THEN
      RAISE EXCEPTION 'SoD-VER-1: chi verifica il lavoro di verifica non è il responsabile dell''azione né il responsabile dell''impiego' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.duty_kind = 'early_verification' AND NEW.origin_id IS NOT NULL AND (
         EXISTS (SELECT 1 FROM decision_points p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.origin_id AND (p.designer_id = who OR p.suspension_holder_id = who))
      OR EXISTS (SELECT 1 FROM oversight_assignments x WHERE x.tenant_id = NEW.tenant_id AND x.decision_point_id = NEW.origin_id AND x.user_id = who)
      OR EXISTS (SELECT 1 FROM oversight_contributions x WHERE x.tenant_id = NEW.tenant_id AND x.decision_point_id = NEW.origin_id AND x.user_id = who)
      OR EXISTS (SELECT 1 FROM oversight_assessments x WHERE x.tenant_id = NEW.tenant_id AND x.decision_point_id = NEW.origin_id AND x.assessed_by = who)
      OR EXISTS (SELECT 1 FROM oversight_metrics x WHERE x.tenant_id = NEW.tenant_id AND x.decision_point_id = NEW.origin_id AND x.imported_by = who)) THEN
      RAISE EXCEPTION 'SoD-VER-2: la verifica anticipata non la verifica chi ha progettato, rivisto, verificato o fornito i dati del controllo' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER actions_verifier_not_party BEFORE INSERT OR UPDATE OF verifier_id, verified_by ON actions FOR EACH ROW EXECUTE FUNCTION mvp2_action_verifier_not_party();
