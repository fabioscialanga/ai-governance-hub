-- Sorveglianza umana, correzioni della verifica di sicurezza (sorv-0.2.2).
-- Residuo T-180 (SoD-7): primo e secondo revisore dello stesso punto sono sempre due persone diverse. Il server lo
-- controlla prima di scrivere; qui la seconda linea nel database, per chi inserisce direttamente un incarico.
-- Conflitto: un incarico dell'altro ruolo di revisore, per la stessa persona e lo stesso punto, che resta attivo dopo
-- l'inizio del nuovo (o dopo oggi, se il nuovo è già iniziato). Le fini già passate non contano.

CREATE OR REPLACE FUNCTION mvp2_oversight_assignment_sod7() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  other_role text;
BEGIN
  IF NEW.oversight_role = 'primary_reviewer' THEN
    other_role := 'second_reviewer';
  ELSIF NEW.oversight_role = 'second_reviewer' THEN
    other_role := 'primary_reviewer';
  ELSE
    RETURN NEW;
  END IF;
  IF NEW.valid_until IS NOT NULL AND NEW.valid_until <= current_date THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1 FROM oversight_assignments o
    WHERE o.tenant_id = NEW.tenant_id AND o.decision_point_id = NEW.decision_point_id AND o.user_id = NEW.user_id
      AND o.oversight_role = other_role AND o.id IS DISTINCT FROM NEW.id
      AND (o.valid_until IS NULL OR o.valid_until > GREATEST(NEW.valid_from, current_date))
  ) THEN
    RAISE EXCEPTION 'SoD-7: primo e secondo revisore devono essere due persone diverse' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER oversight_assignments_sod7 BEFORE INSERT ON oversight_assignments FOR EACH ROW EXECUTE FUNCTION mvp2_oversight_assignment_sod7();
