-- audit-0.9.0 (T-202): la rete del database su chi verifica il lavoro di verifica (0027) ricontrolla anche quando
-- cambia il RESPONSABILE DELL'AZIONE (o l'impiego a cui si riferisce) dopo la nomina del verificatore: prima il
-- verificatore era controllato solo quando cambiava verifier_id / verified_by, quindi «nomina prima, poi rendilo
-- responsabile» passava (solo con le credenziali dell'applicazione, agh_app). Si ricontrolla il verificatore ANCORA DA
-- FARE (verified_by vuoto): una verifica già registrata è storia e non si riscrive.
-- Resta fuori (rischio residuo documentato nel README): il cambio del responsabile dell'IMPIEGO (ai_systems.owner_id)
-- dopo la nomina; il server lo ricontrolla al momento della verifica (punto unico, SoD-VER-1).
CREATE OR REPLACE FUNCTION mvp2_action_verifier_not_party() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  who uuid;
  sys_owner uuid;
  owner_changed boolean;
BEGIN
  IF NEW.duty_kind NOT IN ('audit_finding', 'early_verification') THEN
    RETURN NEW;
  END IF;
  owner_changed := TG_OP = 'UPDATE' AND (NEW.owner_id IS DISTINCT FROM OLD.owner_id OR NEW.system_id IS DISTINCT FROM OLD.system_id OR NEW.duty_kind IS DISTINCT FROM OLD.duty_kind);
  SELECT owner_id INTO sys_owner FROM ai_systems WHERE tenant_id = NEW.tenant_id AND id = NEW.system_id;
  FOREACH who IN ARRAY ARRAY[
      CASE WHEN TG_OP = 'INSERT' OR NEW.verifier_id IS DISTINCT FROM OLD.verifier_id OR (owner_changed AND NEW.verified_by IS NULL) THEN NEW.verifier_id END,
      CASE WHEN TG_OP = 'INSERT' OR NEW.verified_by IS DISTINCT FROM OLD.verified_by THEN NEW.verified_by END] LOOP
    -- i valori nuovi o cambiati, e il verificatore ancora da fare quando cambia il responsabile (una riga storica non si riscrive)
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
DROP TRIGGER IF EXISTS actions_verifier_not_party ON actions;
--> statement-breakpoint
CREATE TRIGGER actions_verifier_not_party BEFORE INSERT OR UPDATE OF verifier_id, verified_by, owner_id, system_id, duty_kind ON actions FOR EACH ROW EXECUTE FUNCTION mvp2_action_verifier_not_party();
