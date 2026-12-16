-- Relazione al vertice (presidio `board_reporting`). NESSUNA CONVERSIONE DI DATI: solo tabelle nuove, indici, vincoli,
-- funzioni di controllo e permessi. Le attività `board_report` già presenti restano come sono.
--
-- 1. `board_reports`: una relazione per seduta (unica per organizzazione e data della seduta). Stati: draft →
--    in_review → issued → approved (e in_review → draft quando il revisore la rimanda indietro). Chi prepara non rivede
--    e non approva (vincoli sulle colonne); dopo l'invio il contenuto non cambia più (funzione di controllo).
-- 2. `board_report_versions`: le versioni inviate al vertice, con l'istantanea e la sua impronta SHA-256. Sola aggiunta;
--    la scrive solo il revisore nominato nella relazione.
-- 3. `board_decision_requests`: le decisioni chieste al vertice. Il testo si cambia (o si toglie) solo finché la
--    relazione è in preparazione; l'esito (decisa/rinviata) solo dopo l'invio e prima dell'approvazione.
-- 4. `board_decision_outcomes`: gli esiti registrati, sola aggiunta; li firma solo chi è indicato come decisore nella
--    relazione, mai chi l'ha preparata.
-- agh_app: lettura, inserimento e aggiornamento; cancellazione solo sulle richieste (e solo in preparazione).

CREATE TABLE IF NOT EXISTS board_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  meeting_date date NOT NULL,
  planned_meeting boolean NOT NULL DEFAULT true,
  period_from date NOT NULL,
  period_to date NOT NULL,
  data_cutoff_at timestamptz NOT NULL DEFAULT now(),
  generation integer NOT NULL DEFAULT 1 CHECK (generation >= 1),
  rules_version text NOT NULL CHECK (length(rules_version) BETWEEN 1 AND 40),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'issued', 'approved')),
  prepared_by uuid NOT NULL REFERENCES users(id),
  reviewer_id uuid REFERENCES users(id),
  approver_id uuid REFERENCES users(id),
  sections jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (length(notes::text) <= 40000),
  key_messages jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (length(key_messages::text) <= 4000),
  returned_note text CHECK (returned_note IS NULL OR length(returned_note) <= 2000),
  returned_by uuid REFERENCES users(id),
  returned_at timestamptz,
  submitted_at timestamptz,
  issued_at timestamptz,
  version_number integer NOT NULL DEFAULT 0 CHECK (version_number >= 0),
  approved_at timestamptz,
  approved_by uuid REFERENCES users(id),
  approval_note text CHECK (approval_note IS NULL OR length(approval_note) <= 2000),
  prepare_task_id uuid REFERENCES tasks(id),
  review_task_id uuid REFERENCES tasks(id),
  meeting_task_id uuid REFERENCES tasks(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_from <= period_to),
  CHECK (period_to <= meeting_date),
  CHECK (reviewer_id IS NULL OR reviewer_id <> prepared_by),
  CHECK (approver_id IS NULL OR approver_id <> prepared_by),
  CHECK (approved_by IS NULL OR approved_by <> prepared_by),
  CHECK (returned_by IS NULL OR returned_by <> prepared_by),
  CHECK (status IN ('draft', 'in_review') OR (approver_id IS NOT NULL AND issued_at IS NOT NULL AND version_number >= 1)),
  CHECK (status <> 'approved' OR (approved_by IS NOT NULL AND approved_by = approver_id)),
  UNIQUE (tenant_id, meeting_date)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS board_reports_status_idx ON board_reports (tenant_id, status);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_board_report_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.prepared_by <> OLD.prepared_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'relazione al vertice: organizzazione, autore e data di creazione non si cambiano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'approved' THEN
    RAISE EXCEPTION 'relazione al vertice: approvata, non si cambia più' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'draft' AND NEW.status = 'in_review')
    OR (OLD.status = 'in_review' AND NEW.status IN ('draft', 'issued'))
    OR (OLD.status = 'issued' AND NEW.status = 'approved')
  ) THEN
    RAISE EXCEPTION 'relazione al vertice: passaggio di stato non ammesso (% → %)', OLD.status, NEW.status USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'issued' AND (
    NEW.meeting_date, NEW.period_from, NEW.period_to, NEW.data_cutoff_at, NEW.generation, NEW.sections, NEW.notes,
    NEW.key_messages, NEW.version_number, NEW.approver_id, NEW.reviewer_id, NEW.issued_at
  ) IS DISTINCT FROM (
    OLD.meeting_date, OLD.period_from, OLD.period_to, OLD.data_cutoff_at, OLD.generation, OLD.sections, OLD.notes,
    OLD.key_messages, OLD.version_number, OLD.approver_id, OLD.reviewer_id, OLD.issued_at
  ) THEN
    RAISE EXCEPTION 'relazione al vertice: inviata, il contenuto non si cambia più' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'in_review' AND NEW.status = 'in_review' AND (
    NEW.meeting_date, NEW.period_from, NEW.period_to, NEW.data_cutoff_at, NEW.sections, NEW.notes, NEW.key_messages
  ) IS DISTINCT FROM (
    OLD.meeting_date, OLD.period_from, OLD.period_to, OLD.data_cutoff_at, OLD.sections, OLD.notes, OLD.key_messages
  ) THEN
    RAISE EXCEPTION 'relazione al vertice: in revisione, il contenuto non si cambia' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER board_reports_guard BEFORE UPDATE ON board_reports FOR EACH ROW EXECUTE FUNCTION agh_board_report_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_board_report_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'relazione al vertice: non si cancella' USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER board_reports_no_delete BEFORE DELETE ON board_reports FOR EACH ROW EXECUTE FUNCTION agh_board_report_no_delete();
--> statement-breakpoint
ALTER TABLE board_reports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE board_reports FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON board_reports USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS board_report_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  report_id uuid NOT NULL REFERENCES board_reports(id),
  number integer NOT NULL CHECK (number >= 1),
  issued_at timestamptz NOT NULL DEFAULT now(),
  issued_by uuid NOT NULL REFERENCES users(id),
  data_cutoff_at timestamptz NOT NULL,
  snapshot jsonb NOT NULL,
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  UNIQUE (report_id, number)
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_board_version_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r board_reports%ROWTYPE;
BEGIN
  SELECT * INTO r FROM board_reports WHERE id = NEW.report_id;
  IF NOT FOUND OR r.tenant_id <> NEW.tenant_id THEN
    RAISE EXCEPTION 'versione della relazione: relazione assente' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF r.reviewer_id IS NULL OR NEW.issued_by <> r.reviewer_id OR NEW.issued_by = r.prepared_by THEN
    RAISE EXCEPTION 'versione della relazione: la invia solo il revisore indicato, mai chi l''ha preparata' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER board_report_versions_check BEFORE INSERT ON board_report_versions FOR EACH ROW EXECUTE FUNCTION agh_board_version_check();
--> statement-breakpoint
CREATE TRIGGER board_report_versions_append_only BEFORE UPDATE OR DELETE ON board_report_versions FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
ALTER TABLE board_report_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE board_report_versions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON board_report_versions USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS board_decision_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  report_id uuid NOT NULL REFERENCES board_reports(id),
  question text NOT NULL CHECK (length(question) BETWEEN 1 AND 300),
  context text NOT NULL DEFAULT '' CHECK (length(context) <= 2000),
  context_nature text CHECK (context_nature IS NULL OR context_nature IN ('fact', 'estimate', 'third_party', 'opinion')),
  alternatives jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(alternatives) = 'array' AND length(alternatives::text) <= 8000),
  recommendation jsonb CHECK (recommendation IS NULL OR length(recommendation::text) <= 2000),
  resources text NOT NULL DEFAULT '' CHECK (length(resources) <= 1000),
  resources_nature text CHECK (resources_nature IS NULL OR resources_nature IN ('fact', 'estimate', 'third_party', 'opinion')),
  consequence_if_not_decided text NOT NULL DEFAULT '' CHECK (length(consequence_if_not_decided) <= 1000),
  decide_by date,
  links jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(links) = 'array' AND length(links::text) <= 4000),
  source_type text CHECK (source_type IS NULL OR source_type IN ('vendor_renewal', 'audit_plan_gap')),
  source_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'decided', 'deferred')),
  deferrals integer NOT NULL DEFAULT 0 CHECK (deferrals BETWEEN 0 AND 3),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((source_type IS NULL) = (source_id IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS board_decision_requests_source_uq ON board_decision_requests (report_id, source_type, source_id) WHERE source_type IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS board_decision_requests_report_idx ON board_decision_requests (tenant_id, report_id);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_board_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  l_status text;
  l_report uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.report_id ELSE NEW.report_id END;
BEGIN
  SELECT status INTO l_status FROM board_reports WHERE id = l_report;
  IF TG_OP = 'INSERT' THEN
    IF l_status IS DISTINCT FROM 'draft' OR NEW.status <> 'open' OR NEW.deferrals <> 0 THEN
      RAISE EXCEPTION 'richiesta al vertice: si aggiunge solo a una relazione in preparazione' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF l_status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'richiesta al vertice: si toglie solo da una relazione in preparazione' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.report_id <> OLD.report_id OR NEW.created_by <> OLD.created_by
     OR (NEW.source_type, NEW.source_id) IS DISTINCT FROM (OLD.source_type, OLD.source_id) THEN
    RAISE EXCEPTION 'richiesta al vertice: relazione, autore e origine non si cambiano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.question, NEW.context, NEW.context_nature, NEW.alternatives, NEW.recommendation, NEW.resources,
      NEW.resources_nature, NEW.consequence_if_not_decided, NEW.decide_by, NEW.links)
     IS DISTINCT FROM (OLD.question, OLD.context, OLD.context_nature, OLD.alternatives, OLD.recommendation, OLD.resources,
      OLD.resources_nature, OLD.consequence_if_not_decided, OLD.decide_by, OLD.links)
     AND l_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'richiesta al vertice: il testo si cambia solo in preparazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.status, NEW.deferrals) IS DISTINCT FROM (OLD.status, OLD.deferrals) THEN
    IF l_status IS DISTINCT FROM 'issued' OR OLD.status = 'decided' OR NEW.status = 'open' OR NEW.deferrals < OLD.deferrals THEN
      RAISE EXCEPTION 'richiesta al vertice: esito non ammesso in questo stato' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER board_decision_requests_guard BEFORE INSERT OR UPDATE OR DELETE ON board_decision_requests FOR EACH ROW EXECUTE FUNCTION agh_board_request_guard();
--> statement-breakpoint
ALTER TABLE board_decision_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE board_decision_requests FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON board_decision_requests USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS board_decision_outcomes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  request_id uuid NOT NULL REFERENCES board_decision_requests(id),
  report_id uuid NOT NULL REFERENCES board_reports(id),
  outcome text NOT NULL CHECK (outcome IN ('decided', 'deferred')),
  chosen_alternative text CHECK (chosen_alternative IS NULL OR length(chosen_alternative) <= 10),
  rationale text NOT NULL CHECK (length(rationale) BETWEEN 10 AND 2000),
  decided_by uuid NOT NULL REFERENCES users(id),
  decided_at timestamptz NOT NULL DEFAULT now(),
  action_ids uuid[] NOT NULL DEFAULT '{}'::uuid[]
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS board_decision_outcomes_request_idx ON board_decision_outcomes (tenant_id, request_id);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_board_outcome_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r board_reports%ROWTYPE;
BEGIN
  SELECT * INTO r FROM board_reports WHERE id = NEW.report_id;
  IF NOT FOUND OR r.tenant_id <> NEW.tenant_id
     OR NOT EXISTS (SELECT 1 FROM board_decision_requests q WHERE q.id = NEW.request_id AND q.report_id = NEW.report_id) THEN
    RAISE EXCEPTION 'esito al vertice: relazione o richiesta assente' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF r.status <> 'issued' OR r.approver_id IS NULL OR NEW.decided_by <> r.approver_id OR NEW.decided_by = r.prepared_by THEN
    RAISE EXCEPTION 'esito al vertice: lo registra solo chi decide per il vertice, a relazione inviata' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER board_decision_outcomes_check BEFORE INSERT ON board_decision_outcomes FOR EACH ROW EXECUTE FUNCTION agh_board_outcome_check();
--> statement-breakpoint
CREATE TRIGGER board_decision_outcomes_append_only BEFORE UPDATE OR DELETE ON board_decision_outcomes FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
ALTER TABLE board_decision_outcomes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE board_decision_outcomes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON board_decision_outcomes USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON board_reports TO agh_app;
    REVOKE DELETE, TRUNCATE ON board_reports FROM agh_app;
    GRANT SELECT, INSERT ON board_report_versions TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON board_report_versions FROM agh_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON board_decision_requests TO agh_app;
    REVOKE TRUNCATE ON board_decision_requests FROM agh_app;
    GRANT SELECT, INSERT ON board_decision_outcomes TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON board_decision_outcomes FROM agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
