-- MVP 3 · correzioni del quattordicesimo giro (T-135): invariante d'identità controllato alla concessione e a ogni cambio
-- d'identità, anche nel database. Migrazione nuova: 0020–0024 restano invariate.

-- Verifiche annullate (le verifiche sono in sola aggiunta: l'annullamento è un fatto a parte, anch'esso in sola aggiunta)
CREATE TABLE learning_assessment_annulments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  assessment_id uuid NOT NULL,
  reason text NOT NULL,
  annulled_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, assessment_id) REFERENCES learning_assessments (tenant_id, id),
  CONSTRAINT laa_assessment_uq UNIQUE (assessment_id)
);
--> statement-breakpoint
CREATE TRIGGER laa_no_update BEFORE UPDATE OR DELETE ON learning_assessment_annulments FOR EACH ROW EXECUTE FUNCTION mvp3_append_only();
--> statement-breakpoint
CREATE TRIGGER laa_tenant BEFORE INSERT ON learning_assessment_annulments FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('annulled_by');
--> statement-breakpoint

-- Invariante nel database (seconda linea; i nomi simili li controlla il server): nessuna qualificazione su una verifica
-- annullata, o condotta / registrata / confermata dalla persona stessa (utente collegato, coincidenza registrata, utente
-- con una proposta di collegamento aperta), o — per una persona non collegata — condotta dall'owner dell'impiego.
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
  IF EXISTS (SELECT 1 FROM learning_assessment_annulments x WHERE x.assessment_id = a.id AND x.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'verifica annullata' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM learning_assessment_confirmations c WHERE c.assessment_id = a.id AND c.tenant_id = NEW.tenant_id AND c.status <> 'confirmed')
     OR (a.recorded_by <> a.assessor_user_id AND NOT EXISTS (
       SELECT 1 FROM learning_assessment_confirmations c WHERE c.assessment_id = a.id AND c.tenant_id = NEW.tenant_id AND c.status = 'confirmed')) THEN
    RAISE EXCEPTION 'verifica non confermata' USING ERRCODE = 'check_violation';
  END IF;
  SELECT p.id AS person_id, p.user_id, p.possible_user_id, p.identity_cleared_at, s.owner_id INTO pu
    FROM person_roles pr JOIN persons p ON p.id = pr.person_id AND p.tenant_id = pr.tenant_id
    LEFT JOIN ai_systems s ON s.id = pr.system_id AND s.tenant_id = pr.tenant_id
    WHERE pr.id = NEW.person_role_id AND pr.tenant_id = NEW.tenant_id;
  IF pu.user_id IS NULL AND pu.identity_cleared_at IS NULL THEN
    RAISE EXCEPTION 'identità della persona non attestata' USING ERRCODE = 'check_violation';
  END IF;
  -- identità della persona: collegato, coincidenza, proposte aperte
  IF EXISTS (
    SELECT 1 FROM (
      SELECT pu.user_id AS uid UNION SELECT pu.possible_user_id
      UNION SELECT lp.user_id FROM person_link_proposals lp WHERE lp.person_id = pu.person_id AND lp.tenant_id = NEW.tenant_id AND lp.status = 'pending'
    ) ids
    WHERE ids.uid IS NOT NULL AND (ids.uid IN (a.assessor_user_id, a.recorded_by, NEW.granted_by)
      OR ids.uid IN (SELECT c.decided_by FROM learning_assessment_confirmations c WHERE c.assessment_id = a.id AND c.tenant_id = NEW.tenant_id AND c.decided_by IS NOT NULL))
  ) THEN
    RAISE EXCEPTION 'la verifica o la concessione è della persona stessa' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF pu.user_id IS NULL AND pu.owner_id IS NOT NULL AND pu.owner_id = a.assessor_user_id THEN
    RAISE EXCEPTION 'verifica condotta dall''owner dell''impiego su una persona non collegata' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.granted_by = a.assessor_user_id OR NEW.granted_by = a.recorded_by THEN
    RAISE EXCEPTION 'chi concede non può essere chi ha verificato o registrato la verifica' USING ERRCODE = 'insufficient_privilege';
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
    GRANT SELECT, INSERT ON learning_assessment_annulments TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON learning_assessment_annulments FROM agh_app;
  END IF;
END
$$;
--> statement-breakpoint
ALTER TABLE learning_assessment_annulments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE learning_assessment_annulments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON learning_assessment_annulments
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
