-- giro 18 (voce 1): l'amministratore aggiunge persone nuove (POST /users) e ne cambia il ruolo (POST /users/:id/role).
-- L'utente applicativo può inserire persone e cambiare la colonna `role`, solo nel proprio tenant (RLS e trigger), e il
-- ruolo solo dal punto unico del cambio di ruolo, che lo dichiara con `app.role_change` nella transazione.
CREATE OR REPLACE FUNCTION agh_users_active_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'agh_app' AND (NEW.tenant_id IS DISTINCT FROM nullif(current_setting('app.tenant_id', true), '')::uuid
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id) THEN
    RAISE EXCEPTION 'una persona si attiva o disattiva solo nel proprio tenant' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF current_user = 'agh_app' AND NEW.role IS DISTINCT FROM OLD.role AND coalesce(current_setting('app.role_change', true), '') <> 'on' THEN
    RAISE EXCEPTION 'il ruolo di una persona si cambia solo dal punto unico del cambio di ruolo' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_users_insert_tenant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'agh_app' AND NEW.tenant_id IS DISTINCT FROM nullif(current_setting('app.tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'una persona si aggiunge solo nel proprio tenant' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS users_insert_tenant ON users;
--> statement-breakpoint
CREATE TRIGGER users_insert_tenant BEFORE INSERT ON users FOR EACH ROW EXECUTE FUNCTION agh_users_insert_tenant();
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT INSERT (tenant_id, name, email, role, job_title, active) ON users TO agh_app;
    GRANT UPDATE (role) ON users TO agh_app;
  END IF;
END $$;
