-- MVP 3 · sedicesimo giro (T-141, T-142). Migrazione nuova: 0020–0026 restano invariate.

-- T-141: la contestazione stacca subito l'utente, ma la persona NON si chiude: resta «contestata» (le sue righe restano
-- nel denominatore, scoperte) finché una seconda persona non decide.
ALTER TABLE persons ADD COLUMN contested_by uuid REFERENCES users(id);
--> statement-breakpoint
ALTER TABLE persons ADD COLUMN contested_at timestamptz;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION persons_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.pseudonym_code IS DISTINCT FROM OLD.pseudonym_code THEN
    RAISE EXCEPTION 'lo pseudonimo di una persona è immutabile' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'left' AND OLD.closed_reason IS NOT NULL AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'una persona chiusa non si riapre: se ne inserisce una nuova' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- il collegamento si toglie solo con la chiusura o con la contestazione dell'utente collegato
  IF OLD.user_id IS NOT NULL AND NEW.user_id IS DISTINCT FROM OLD.user_id
     AND NEW.closed_reason IS NULL AND NOT (NEW.user_id IS NULL AND NEW.contested_at IS NOT NULL AND NEW.contested_by = OLD.user_id) THEN
    RAISE EXCEPTION 'il collegamento a un utente non cambia: si chiude la persona' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.identity_cleared_at IS NOT NULL AND (NEW.identity_cleared_at IS DISTINCT FROM OLD.identity_cleared_at OR NEW.user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'la dichiarazione «non è un utente» non cambia: si chiude la persona' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER persons_tenant ON persons;
--> statement-breakpoint
CREATE TRIGGER persons_tenant BEFORE INSERT OR UPDATE ON persons
  FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('user_id', 'created_by', 'possible_user_id', 'identity_cleared_by', 'closed_by', 'contested_by');
--> statement-breakpoint

-- T-142: il passaggio «in riesame» per indipendenza persa si registra una volta sola per qualificazione e motivo
CREATE TABLE qualification_review_openings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  qualification_id uuid NOT NULL,
  review_trigger text NOT NULL,
  reason text NOT NULL,
  task_id uuid REFERENCES tasks(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, qualification_id) REFERENCES qualifications (tenant_id, id),
  CONSTRAINT qro_uq UNIQUE (qualification_id, review_trigger)
);
--> statement-breakpoint
CREATE TRIGGER qro_no_delete BEFORE DELETE ON qualification_review_openings FOR EACH ROW EXECUTE FUNCTION mvp3_append_only();
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON qualification_review_openings TO agh_app;
    REVOKE DELETE, TRUNCATE ON qualification_review_openings FROM agh_app;
  END IF;
END
$$;
--> statement-breakpoint
ALTER TABLE qualification_review_openings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE qualification_review_openings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON qualification_review_openings
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
