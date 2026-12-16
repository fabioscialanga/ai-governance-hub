-- MVP 3 · correzioni del tredicesimo giro (T-132, T-134). Migrazione nuova: 0020–0023 restano invariate.

-- T-134: una verifica condotta e registrata dalla stessa persona su una persona non collegata, dopo la dichiarazione di HR,
-- vale solo con la conferma di una SECONDA persona (testimone), diversa dal verificatore.
ALTER TABLE learning_assessment_confirmations ADD COLUMN kind text NOT NULL DEFAULT 'assessor' CHECK (kind IN ('assessor', 'witness'));
--> statement-breakpoint
ALTER TABLE learning_assessment_confirmations ADD COLUMN confirmer_user_id uuid REFERENCES users(id);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION lac_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE assessor uuid;
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'conferma già decisa' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT la.assessor_user_id INTO assessor FROM learning_assessments la WHERE la.id = NEW.assessment_id AND la.tenant_id = NEW.tenant_id;
  IF NEW.status IN ('confirmed', 'rejected') AND NEW.decided_by IS DISTINCT FROM coalesce(NEW.confirmer_user_id, assessor) THEN
    RAISE EXCEPTION 'conferma solo la persona indicata' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION lac_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a record;
BEGIN
  SELECT la.assessor_user_id, la.recorded_by INTO a FROM learning_assessments la WHERE la.id = NEW.assessment_id AND la.tenant_id = NEW.tenant_id;
  IF NEW.kind = 'witness' AND (NEW.confirmer_user_id IS NULL OR NEW.confirmer_user_id = a.assessor_user_id OR NEW.confirmer_user_id = a.recorded_by) THEN
    RAISE EXCEPTION 'il testimone è una persona diversa da chi ha condotto e registrato la verifica' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER lac_insert_guard BEFORE INSERT ON learning_assessment_confirmations FOR EACH ROW EXECUTE FUNCTION lac_insert_guard();
--> statement-breakpoint
DROP TRIGGER lac_tenant ON learning_assessment_confirmations;
--> statement-breakpoint
CREATE TRIGGER lac_tenant BEFORE INSERT OR UPDATE ON learning_assessment_confirmations FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('decided_by', 'confirmer_user_id');
--> statement-breakpoint

-- T-132: collegamento persona ↔ utente. Con nome non corrispondente è una PROPOSTA che conferma l'utente scelto (e, se c'è
-- un utente dal nome simile diverso da quello scelto, anche una seconda persona); con nome corrispondente è immediato ma
-- l'utente riceve un'attività per contestarlo.
CREATE TABLE person_link_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  person_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  proposed_by uuid NOT NULL REFERENCES users(id),
  mode text NOT NULL CHECK (mode IN ('proposal', 'notice')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected', 'cancelled')),
  rationale text NOT NULL,
  user_task_id uuid REFERENCES tasks(id),
  user_decided_at timestamptz,
  user_decision text CHECK (user_decision IN ('confirmed', 'rejected')),
  second_required boolean NOT NULL DEFAULT false,
  second_task_id uuid REFERENCES tasks(id),
  second_decided_by uuid REFERENCES users(id),
  second_decided_at timestamptz,
  second_decision text CHECK (second_decision IN ('confirmed', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id),
  CHECK (mode <> 'proposal' OR user_id <> proposed_by),
  CHECK (second_decided_by IS NULL OR (second_decided_by <> proposed_by AND second_decided_by <> user_id))
);
--> statement-breakpoint
CREATE UNIQUE INDEX person_link_proposals_open_uq ON person_link_proposals (tenant_id, person_id) WHERE status = 'pending' AND mode = 'proposal';
--> statement-breakpoint
CREATE UNIQUE INDEX person_link_proposals_user_open_uq ON person_link_proposals (tenant_id, user_id) WHERE status = 'pending' AND mode = 'proposal';
--> statement-breakpoint
CREATE TRIGGER person_link_proposals_tenant BEFORE INSERT OR UPDATE ON person_link_proposals
  FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('user_id', 'proposed_by', 'second_decided_by');
--> statement-breakpoint

-- Qualificazione (seconda linea nel database): per una persona non collegata serve l'attestazione dell'identità; ogni
-- conferma registrata per la verifica deve essere confermata.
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
  IF EXISTS (SELECT 1 FROM learning_assessment_confirmations c WHERE c.assessment_id = a.id AND c.tenant_id = NEW.tenant_id AND c.status <> 'confirmed')
     OR (a.recorded_by <> a.assessor_user_id AND NOT EXISTS (
       SELECT 1 FROM learning_assessment_confirmations c WHERE c.assessment_id = a.id AND c.tenant_id = NEW.tenant_id AND c.status = 'confirmed')) THEN
    RAISE EXCEPTION 'verifica non confermata' USING ERRCODE = 'check_violation';
  END IF;
  SELECT p.user_id, p.possible_user_id, p.identity_cleared_at INTO pu FROM person_roles pr JOIN persons p ON p.id = pr.person_id AND p.tenant_id = pr.tenant_id
    WHERE pr.id = NEW.person_role_id AND pr.tenant_id = NEW.tenant_id;
  IF pu.user_id IS NULL AND pu.identity_cleared_at IS NULL THEN
    RAISE EXCEPTION 'identità della persona non attestata' USING ERRCODE = 'check_violation';
  END IF;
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
    GRANT SELECT, INSERT, UPDATE ON person_link_proposals TO agh_app;
    REVOKE DELETE, TRUNCATE ON person_link_proposals FROM agh_app;
  END IF;
END
$$;
--> statement-breakpoint
ALTER TABLE person_link_proposals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE person_link_proposals FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON person_link_proposals
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
