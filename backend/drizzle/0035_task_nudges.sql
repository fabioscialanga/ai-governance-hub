-- giro 18 (voce 9): sollecito di un'attività aperta. Ogni sollecito è una riga (solo aggiunte): chi sollecita, chi
-- riceve, quando, con un breve messaggio facoltativo. I limiti (uno al giorno per attività, uno al giorno per persona
-- e attività, tetto giornaliero per chi sollecita) li applica il servizio leggendo queste righe.
CREATE TABLE IF NOT EXISTS task_nudges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  task_id uuid NOT NULL REFERENCES tasks(id),
  from_user_id uuid NOT NULL REFERENCES users(id),
  to_user_id uuid NOT NULL REFERENCES users(id),
  message text CHECK (message IS NULL OR char_length(message) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_user_id <> to_user_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS task_nudges_task_idx ON task_nudges (tenant_id, task_id, created_at DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS task_nudges_from_idx ON task_nudges (tenant_id, from_user_id, created_at DESC);
--> statement-breakpoint
CREATE TRIGGER task_nudges_append_only BEFORE UPDATE OR DELETE ON task_nudges FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
ALTER TABLE task_nudges ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE task_nudges FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON task_nudges USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT ON task_nudges TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON task_nudges FROM agh_app;
  END IF;
END $$;
