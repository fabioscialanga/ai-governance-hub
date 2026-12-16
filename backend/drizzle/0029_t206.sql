-- audit-0.10.1 (T-206): i ruoli ordinari di chi decide una riduzione della tutela si fissano alla NASCITA dell'attività
-- con l'unica regola del punto unico (`DECISION_RULES[c].roles` in backend/src/domain/policy.ts). La riassegnazione dopo
-- una disattivazione e il ritorno alla riattivazione rileggono questi ruoli: una decisione non scende mai sotto il
-- livello a cui era stata affidata (es. la gravità più bassa chiesta dal CAIO resta al vertice). Il database impedisce
-- di cambiarli dopo la nascita (anche con le credenziali dell'applicazione).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS decider_roles text[];
--> statement-breakpoint

CREATE OR REPLACE FUNCTION tasks_decider_roles_frozen() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF OLD.decider_roles IS NOT NULL AND NEW.decider_roles IS DISTINCT FROM OLD.decider_roles THEN
    RAISE EXCEPTION 'T-206: i ruoli di chi decide si fissano alla nascita dell''attività e non si cambiano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS tasks_decider_roles_frozen ON tasks;
--> statement-breakpoint
CREATE TRIGGER tasks_decider_roles_frozen BEFORE UPDATE OF decider_roles ON tasks FOR EACH ROW EXECUTE FUNCTION tasks_decider_roles_frozen();
