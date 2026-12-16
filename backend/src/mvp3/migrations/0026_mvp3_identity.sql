-- MVP 3 · impostazione nuova dell'identità delle persone (quindicesimo giro, T-138). Vedi docs/analisi/10-mvp3/10-identita-delle-persone.md.
--  1. identità prima di tutto: nessuna verifica di una persona con identità non chiarita (anche nel database);
--  2. indipendenza calcolata sullo stato attuale (servizio); una qualificazione che la perde passa «in riesame»;
--  3. identità stabile: chiarita una volta, non cambia; se è sbagliata o contestata, la persona si CHIUDE e se ne crea una nuova.
-- Le migrazioni 0020–0025 restano invariate (la tabella delle verifiche annullate resta, non più usata).

-- motivi di fine riga e di chiusura della persona
ALTER TABLE person_roles DROP CONSTRAINT person_roles_end_reason_check;
--> statement-breakpoint
ALTER TABLE person_roles ADD CONSTRAINT person_roles_end_reason_check
  CHECK (end_reason IN ('role_change', 'left', 'system_retired', 'excluded_by_decision', 'identity_closed'));
--> statement-breakpoint
ALTER TABLE persons ADD COLUMN closed_reason text CHECK (closed_reason IN ('identity_contested', 'identity_error'));
--> statement-breakpoint
ALTER TABLE persons ADD COLUMN closed_by uuid REFERENCES users(id);
--> statement-breakpoint

-- riesame per perdita d'indipendenza (calcolata alla lettura)
ALTER TABLE qualifications DROP CONSTRAINT qualifications_review_trigger_check;
--> statement-breakpoint
ALTER TABLE qualifications ADD CONSTRAINT qualifications_review_trigger_check
  CHECK (review_trigger IN ('role_change', 'relevant_change_of_system', 'model_change', 'catalog_version_touching_role', 'oversight_found_ineffective', 'independence_lost'));
--> statement-breakpoint

-- identità stabile: una volta collegata a un utente o dichiarata non utente, non cambia (tranne la chiusura della persona,
-- che toglie il collegamento e lascia l'utente tra gli esclusi)
CREATE OR REPLACE FUNCTION persons_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.pseudonym_code IS DISTINCT FROM OLD.pseudonym_code THEN
    RAISE EXCEPTION 'lo pseudonimo di una persona è immutabile' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'left' AND OLD.closed_reason IS NOT NULL AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'una persona chiusa non si riapre: se ne inserisce una nuova' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.user_id IS NOT NULL AND NEW.user_id IS DISTINCT FROM OLD.user_id AND NEW.closed_reason IS NULL THEN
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
  FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('user_id', 'created_by', 'possible_user_id', 'identity_cleared_by', 'closed_by');
--> statement-breakpoint

-- identità prima di tutto (nel database): nessuna verifica di una persona chiusa, non collegata e non dichiarata, o con una
-- proposta di collegamento aperta; e i vincoli d'indipendenza esprimibili (collegato, coincidenza, chi ha inserito una
-- persona non collegata, owner dell'impiego per una persona non collegata)
CREATE OR REPLACE FUNCTION learning_assessments_assessor() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record;
BEGIN
  SELECT pe.id, pe.user_id, pe.possible_user_id, pe.identity_cleared_at, pe.created_by, pe.status, pe.closed_reason, s.owner_id INTO p
    FROM person_roles pr JOIN persons pe ON pe.id = pr.person_id AND pe.tenant_id = pr.tenant_id
    LEFT JOIN ai_systems s ON s.id = pr.system_id AND s.tenant_id = pr.tenant_id
    WHERE pr.id = NEW.person_role_id AND pr.tenant_id = NEW.tenant_id;
  IF p.closed_reason IS NOT NULL OR (p.user_id IS NULL AND p.identity_cleared_at IS NULL)
     OR EXISTS (SELECT 1 FROM person_link_proposals lp WHERE lp.person_id = p.id AND lp.tenant_id = NEW.tenant_id AND lp.status = 'pending' AND lp.mode = 'proposal') THEN
    RAISE EXCEPTION 'identità della persona non chiarita: nessuna verifica' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.assessor_user_id IN (p.user_id, p.possible_user_id) OR NEW.recorded_by IN (p.user_id, p.possible_user_id)
     OR (p.user_id IS NULL AND (p.created_by = NEW.assessor_user_id OR p.owner_id = NEW.assessor_user_id)) THEN
    RAISE EXCEPTION 'chi verifica non può essere la persona verificata' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
