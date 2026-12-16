-- MVP 3 · correzioni dell'undicesimo giro (T-117, T-126). Migrazione nuova: 0020–0022 restano invariate.

-- T-117: HR dichiara che una persona non collegata NON coincide con alcun utente dal nome simile (evento nel registro).
ALTER TABLE persons ADD COLUMN identity_cleared_by uuid REFERENCES users(id);
--> statement-breakpoint
ALTER TABLE persons ADD COLUMN identity_cleared_at timestamptz;
--> statement-breakpoint
ALTER TABLE persons ADD CONSTRAINT persons_identity_cleared_ck CHECK ((identity_cleared_by IS NULL) = (identity_cleared_at IS NULL));
--> statement-breakpoint
DROP TRIGGER persons_tenant ON persons;
--> statement-breakpoint
CREATE TRIGGER persons_tenant BEFORE INSERT OR UPDATE ON persons
  FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('user_id', 'created_by', 'possible_user_id', 'identity_cleared_by');
--> statement-breakpoint

-- T-117 (regola strutturale, anche nel database): per una persona NON collegata, il verificatore non è l'owner
-- dell'impiego su cui svolge il ruolo
CREATE OR REPLACE FUNCTION learning_assessments_assessor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM person_roles pr JOIN persons p ON p.id = pr.person_id AND p.tenant_id = pr.tenant_id
             LEFT JOIN ai_systems s ON s.id = pr.system_id AND s.tenant_id = pr.tenant_id
             WHERE pr.id = NEW.person_role_id AND pr.tenant_id = NEW.tenant_id
               AND (NEW.assessor_user_id IN (p.user_id, p.possible_user_id) OR NEW.recorded_by IN (p.user_id, p.possible_user_id)
                    OR (p.user_id IS NULL AND p.created_by = NEW.assessor_user_id)
                    OR (p.user_id IS NULL AND s.owner_id = NEW.assessor_user_id))) THEN
    RAISE EXCEPTION 'chi verifica non può essere la persona verificata' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- T-126: una conferma decade (superseded) quando la verifica è sostituita o la riga termina
ALTER TABLE learning_assessment_confirmations DROP CONSTRAINT IF EXISTS learning_assessment_confirmations_status_check;
--> statement-breakpoint
ALTER TABLE learning_assessment_confirmations DROP CONSTRAINT IF EXISTS learning_assessment_confirmations_check;
--> statement-breakpoint
ALTER TABLE learning_assessment_confirmations ADD CONSTRAINT lac_status_ck CHECK (status IN ('pending', 'confirmed', 'rejected', 'superseded'));
--> statement-breakpoint
ALTER TABLE learning_assessment_confirmations ADD CONSTRAINT lac_decided_ck CHECK (status IN ('pending', 'superseded') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION lac_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE assessor uuid;
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'conferma già decisa' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT la.assessor_user_id INTO assessor FROM learning_assessments la WHERE la.id = NEW.assessment_id AND la.tenant_id = NEW.tenant_id;
  IF NEW.status IN ('confirmed', 'rejected') AND NEW.decided_by IS DISTINCT FROM assessor THEN
    RAISE EXCEPTION 'conferma solo il verificatore indicato' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
