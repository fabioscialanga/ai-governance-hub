-- MVP 3 · correzioni del decimo giro di sicurezza (T-113, T-114, T-115). Migrazione nuova: 0020 e 0021 restano invariate.

-- T-115: un qualificatore (DPO) nasce come PROPOSTA e vale solo con la conferma di una seconda persona, diversa da chi
-- propone e dalla persona designata; nessuno designa sé stesso.
ALTER TABLE mvp3_user_qualifiers ADD COLUMN status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'active', 'rejected', 'revoked'));
--> statement-breakpoint
ALTER TABLE mvp3_user_qualifiers ADD COLUMN task_id uuid REFERENCES tasks(id);
--> statement-breakpoint
ALTER TABLE mvp3_user_qualifiers ADD COLUMN confirmed_by uuid REFERENCES users(id);
--> statement-breakpoint
ALTER TABLE mvp3_user_qualifiers ADD COLUMN confirmed_at timestamptz;
--> statement-breakpoint
-- righe già presenti (database migrato senza azzeramento): revocate restano revocate, le altre tornano proposte da confermare
UPDATE mvp3_user_qualifiers SET status = CASE WHEN revoked_at IS NOT NULL THEN 'revoked' ELSE 'proposed' END;
--> statement-breakpoint
DROP INDEX mvp3_user_qualifiers_active_uq;
--> statement-breakpoint
CREATE UNIQUE INDEX mvp3_user_qualifiers_open_uq ON mvp3_user_qualifiers (tenant_id, user_id, qualifier) WHERE status IN ('proposed', 'active');
--> statement-breakpoint
ALTER TABLE mvp3_user_qualifiers ADD CONSTRAINT mvp3_uq_not_self CHECK (user_id <> granted_by);
--> statement-breakpoint
ALTER TABLE mvp3_user_qualifiers ADD CONSTRAINT mvp3_uq_confirmed CHECK (
  status NOT IN ('active') OR (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL AND confirmed_by <> granted_by AND confirmed_by <> user_id));
--> statement-breakpoint
ALTER TABLE mvp3_user_qualifiers ADD CONSTRAINT mvp3_uq_revoked CHECK ((status = 'revoked') = (revoked_at IS NOT NULL));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mvp3_user_qualifiers_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.qualifier IS DISTINCT FROM OLD.qualifier OR NEW.granted_by IS DISTINCT FROM OLD.granted_by THEN
    RAISE EXCEPTION 'designazione immutabile: se ne crea una nuova' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status IN ('rejected', 'revoked') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'designazione chiusa: non si riapre' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'active' AND NEW.status NOT IN ('active', 'revoked') THEN
    RAISE EXCEPTION 'una designazione attiva si può solo revocare' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER mvp3_user_qualifiers_guard BEFORE UPDATE ON mvp3_user_qualifiers FOR EACH ROW EXECUTE FUNCTION mvp3_user_qualifiers_guard();
--> statement-breakpoint
DROP TRIGGER mvp3_user_qualifiers_tenant ON mvp3_user_qualifiers;
--> statement-breakpoint
CREATE TRIGGER mvp3_user_qualifiers_tenant BEFORE INSERT OR UPDATE ON mvp3_user_qualifiers
  FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('user_id', 'granted_by', 'revoked_by', 'confirmed_by');
--> statement-breakpoint

-- T-113: possibile coincidenza tra una persona non collegata e un utente (stesso nome). Finché HR non decide, quell'utente
-- è trattato come la persona per la segregazione (non verifica, non registra, non concede).
ALTER TABLE persons ADD COLUMN possible_user_id uuid REFERENCES users(id);
--> statement-breakpoint
DROP TRIGGER persons_tenant ON persons;
--> statement-breakpoint
CREATE TRIGGER persons_tenant BEFORE INSERT OR UPDATE ON persons FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('user_id', 'created_by', 'possible_user_id');
--> statement-breakpoint
-- verificatore e registratore: mai la persona (collegata o possibile); per una persona NON collegata, chi l'ha inserita non
-- ne è il verificatore
CREATE OR REPLACE FUNCTION learning_assessments_assessor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM person_roles pr JOIN persons p ON p.id = pr.person_id AND p.tenant_id = pr.tenant_id
             WHERE pr.id = NEW.person_role_id AND pr.tenant_id = NEW.tenant_id
               AND (NEW.assessor_user_id IN (p.user_id, p.possible_user_id) OR NEW.recorded_by IN (p.user_id, p.possible_user_id)
                    OR (p.user_id IS NULL AND p.created_by = NEW.assessor_user_id))) THEN
    RAISE EXCEPTION 'chi verifica non può essere la persona verificata' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- T-114: una verifica attribuita a un altro verificatore vale solo dopo la sua conferma.
CREATE TABLE learning_assessment_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  assessment_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
  task_id uuid REFERENCES tasks(id),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  rationale text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, assessment_id) REFERENCES learning_assessments (tenant_id, id),
  CONSTRAINT lac_assessment_uq UNIQUE (assessment_id),
  CHECK (status = 'pending' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL))
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION lac_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE assessor uuid;
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'conferma già decisa' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT la.assessor_user_id INTO assessor FROM learning_assessments la WHERE la.id = NEW.assessment_id AND la.tenant_id = NEW.tenant_id;
  IF NEW.status <> 'pending' AND NEW.decided_by IS DISTINCT FROM assessor THEN
    RAISE EXCEPTION 'conferma solo il verificatore indicato' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER lac_guard BEFORE UPDATE ON learning_assessment_confirmations FOR EACH ROW EXECUTE FUNCTION lac_guard();
--> statement-breakpoint
CREATE TRIGGER lac_tenant BEFORE INSERT OR UPDATE ON learning_assessment_confirmations FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('decided_by');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION qualifications_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a record;
  d record;
  pu record;
BEGIN
  SELECT la.id, la.assessor_user_id, la.recorded_by, la.passed, la.method_allowed, la.person_role_id INTO a
    FROM learning_assessments la WHERE la.id = NEW.assessment_id AND la.tenant_id = NEW.tenant_id;
  IF a IS NULL OR a.person_role_id <> NEW.person_role_id OR NOT a.passed OR NOT a.method_allowed THEN
    RAISE EXCEPTION 'qualificazione senza una verifica superata con un metodo ammesso' USING ERRCODE = 'check_violation';
  END IF;
  IF a.recorded_by <> a.assessor_user_id AND NOT EXISTS (
       SELECT 1 FROM learning_assessment_confirmations c WHERE c.assessment_id = a.id AND c.tenant_id = NEW.tenant_id AND c.status = 'confirmed') THEN
    RAISE EXCEPTION 'verifica non confermata dal verificatore indicato' USING ERRCODE = 'check_violation';
  END IF;
  SELECT p.user_id, p.possible_user_id INTO pu FROM person_roles pr JOIN persons p ON p.id = pr.person_id AND p.tenant_id = pr.tenant_id
    WHERE pr.id = NEW.person_role_id AND pr.tenant_id = NEW.tenant_id;
  IF NEW.granted_by = a.assessor_user_id OR NEW.granted_by = a.recorded_by
     OR NEW.granted_by IS NOT DISTINCT FROM pu.user_id OR NEW.granted_by IS NOT DISTINCT FROM pu.possible_user_id THEN
    RAISE EXCEPTION 'chi concede non può essere chi ha verificato o registrato la verifica né la persona' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT dc.action, dc.decided_by, t.category INTO d FROM decisions dc JOIN tasks t ON t.id = dc.task_id AND t.tenant_id = dc.tenant_id
    WHERE dc.id = NEW.decision_id AND dc.tenant_id = NEW.tenant_id;
  IF d IS NULL OR d.action <> 'approve' OR d.decided_by <> NEW.granted_by OR d.category <> 'qualification_grant' THEN
    RAISE EXCEPTION 'una qualificazione nasce solo dalla decisione di concessione' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON learning_assessment_confirmations TO agh_app;
    REVOKE DELETE, TRUNCATE ON learning_assessment_confirmations FROM agh_app;
  END IF;
END
$$;
--> statement-breakpoint
ALTER TABLE learning_assessment_confirmations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE learning_assessment_confirmations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON learning_assessment_confirmations
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
