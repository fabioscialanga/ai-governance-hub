-- MVP 3 · tappa 1 (competenze e qualificazioni), fondamenta del modello dati. Doc 10-mvp3/01 §2.
-- Regole imposte anche dal database (seconda linea dopo il servizio): pseudonimo immutabile, criticità calcolata,
-- autovalutazione mai ammessa come verifica, verificatore ≠ persona, chi concede ≠ verificatore ≠ persona,
-- qualificazione solo con una decisione registrata, validità mai prolungata, verifiche in sola aggiunta.

-- Il sistema (impiego) indicato appartiene al tenant della riga. ai_systems ha RLS: con l'utente applicativo un impiego di
-- un altro tenant non è visibile e il controllo fallisce.
CREATE OR REPLACE FUNCTION mvp3_check_system_tenant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.system_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM ai_systems s WHERE s.id = NEW.system_id AND s.tenant_id = NEW.tenant_id AND s.lifecycle_status <> 'draft') THEN
    RAISE EXCEPTION 'impiego inesistente, di un altro tenant o in bozza' USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- 1) Persona: solo i campi indispensabili. Lo pseudonimo è l'unico identificativo fuori dalla visibilità individuale.
CREATE TABLE persons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  pseudonym_code text NOT NULL CHECK (pseudonym_code ~ '^P-[0-9A-Z]{6}$'),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  user_id uuid REFERENCES users(id),
  employment_type text NOT NULL CHECK (employment_type IN ('employee', 'agency_worker', 'contractor', 'vendor_staff')),
  vendor_name text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'left')),
  left_on date,
  source text NOT NULL CHECK (source IN ('manual', 'csv_import', 'hr_import')),
  collection_id uuid NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT persons_tenant_id_uq UNIQUE (tenant_id, id),
  CONSTRAINT persons_pseudonym_uq UNIQUE (tenant_id, pseudonym_code),
  FOREIGN KEY (tenant_id, collection_id) REFERENCES worker_data_collections (tenant_id, id),
  CHECK (employment_type <> 'vendor_staff' OR vendor_name IS NOT NULL),
  CHECK ((status = 'left') = (left_on IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX persons_user_uq ON persons (tenant_id, user_id) WHERE user_id IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION persons_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.pseudonym_code IS DISTINCT FROM OLD.pseudonym_code THEN
    RAISE EXCEPTION 'lo pseudonimo di una persona è immutabile' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER persons_guard BEFORE UPDATE ON persons FOR EACH ROW EXECUTE FUNCTION persons_guard();
--> statement-breakpoint
CREATE TRIGGER persons_tenant BEFORE INSERT OR UPDATE ON persons FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('user_id', 'created_by');
--> statement-breakpoint

-- 2) Ruolo rispetto ai sistemi AI. La criticità calcolata non si toglie (CRITICALITY_COMPUTED).
CREATE TABLE role_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  family text NOT NULL CHECK (family IN ('build', 'operate', 'use', 'govern')),
  is_oversight boolean NOT NULL,
  decides_on_persons boolean NOT NULL,
  owns_high_risk boolean NOT NULL,
  critical_by_policy boolean NOT NULL DEFAULT false,
  is_critical boolean NOT NULL,
  critical_basis text CHECK (critical_basis IN ('oversight_on_persons', 'decides_on_persons', 'owner_high_risk', 'tenant_policy')),
  validity_months integer NOT NULL CHECK (validity_months BETWEEN 1 AND 36),
  allowed_methods jsonb NOT NULL CHECK (jsonb_typeof(allowed_methods) = 'array' AND jsonb_array_length(allowed_methods) > 0
    AND NOT (allowed_methods ? 'self_assessment')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT role_profiles_tenant_id_uq UNIQUE (tenant_id, id),
  CONSTRAINT role_profiles_name_uq UNIQUE (tenant_id, name),
  CHECK (is_critical = (is_oversight OR decides_on_persons OR owns_high_risk OR critical_by_policy)),
  CHECK (is_critical = (critical_basis IS NOT NULL))
);
--> statement-breakpoint
CREATE TRIGGER role_profiles_tenant BEFORE INSERT OR UPDATE ON role_profiles FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('created_by');
--> statement-breakpoint

-- 3) Persona × ruolo (× impiego): unità della popolazione rilevante. Base sempre un'attività, mai l'organigramma.
CREATE TABLE person_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  person_id uuid NOT NULL,
  role_profile_id uuid NOT NULL,
  system_id uuid REFERENCES ai_systems(id),
  basis text NOT NULL CHECK (basis IN ('activity', 'oversight', 'decision', 'ownership', 'shadow_ai_use')),
  source text NOT NULL CHECK (source IN ('oversight_assignment', 'system_owner', 'system_users', 'shadow_ai_case', 'hr_import', 'csv_import', 'manual')),
  source_ref uuid,
  priority_class integer NOT NULL CHECK (priority_class BETWEEN 1 AND 4),
  started_on date NOT NULL,
  ended_on date,
  end_reason text CHECK (end_reason IN ('role_change', 'left', 'system_retired', 'excluded_by_decision')),
  end_rationale text,
  state text NOT NULL DEFAULT 'identified' CHECK (state IN ('identified', 'gap_assessed', 'in_training', 'in_assessment', 'qualified',
    'expiring', 'expired', 'under_review', 'uncovered_measure', 'ended')),
  membership text NOT NULL DEFAULT 'pending_confirmation' CHECK (membership IN ('confirmed', 'pending_confirmation', 'excluded')),
  entered_population_on date NOT NULL,
  rationale text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT person_roles_tenant_id_uq UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES persons (tenant_id, id),
  FOREIGN KEY (tenant_id, role_profile_id) REFERENCES role_profiles (tenant_id, id),
  CHECK ((ended_on IS NULL) = (end_reason IS NULL)),
  CHECK (ended_on IS NULL OR (end_rationale IS NOT NULL AND ended_on >= started_on)),
  -- l'esclusione per decisione passa da una versione approvata della popolazione (non ancora costruita: aggancio E1/EXT-3)
  CHECK (end_reason IS DISTINCT FROM 'excluded_by_decision'),
  CHECK (membership <> 'excluded')
);
--> statement-breakpoint
CREATE UNIQUE INDEX person_roles_active_uq ON person_roles (tenant_id, person_id, role_profile_id, coalesce(system_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE ended_on IS NULL;
--> statement-breakpoint
CREATE INDEX person_roles_tenant_idx ON person_roles (tenant_id);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION person_roles_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.person_id IS DISTINCT FROM OLD.person_id OR NEW.role_profile_id IS DISTINCT FROM OLD.role_profile_id
     OR NEW.system_id IS DISTINCT FROM OLD.system_id OR NEW.entered_population_on IS DISTINCT FROM OLD.entered_population_on
     OR NEW.started_on IS DISTINCT FROM OLD.started_on THEN
    RAISE EXCEPTION 'persona, ruolo, impiego e date d''ingresso di una riga della popolazione sono immutabili' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.ended_on IS NOT NULL AND (NEW.ended_on IS DISTINCT FROM OLD.ended_on OR NEW.state IS DISTINCT FROM OLD.state) THEN
    RAISE EXCEPTION 'una riga terminata non si riapre' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER person_roles_guard BEFORE UPDATE ON person_roles FOR EACH ROW EXECUTE FUNCTION person_roles_guard();
--> statement-breakpoint
CREATE TRIGGER person_roles_system BEFORE INSERT ON person_roles FOR EACH ROW EXECUTE FUNCTION mvp3_check_system_tenant();
--> statement-breakpoint
CREATE TRIGGER person_roles_tenant BEFORE INSERT OR UPDATE ON person_roles FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('created_by');
--> statement-breakpoint

-- 4) Politica formativa come parametri versionati.
CREATE TABLE training_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  version_no integer NOT NULL CHECK (version_no >= 1),
  params jsonb NOT NULL,
  is_loosening boolean NOT NULL,
  loosening_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'approved', 'superseded')),
  proposed_by uuid NOT NULL REFERENCES users(id),
  submitted_at timestamptz,
  task_id uuid REFERENCES tasks(id),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  effective_from date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT training_policies_version_uq UNIQUE (tenant_id, version_no),
  CHECK (approved_by IS NULL OR approved_by <> proposed_by),
  CHECK (status NOT IN ('approved', 'superseded') OR (approved_by IS NOT NULL AND effective_from IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX training_policies_one_open_uq ON training_policies (tenant_id) WHERE status IN ('draft', 'in_review');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION training_policies_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('approved', 'superseded') AND (NEW.params IS DISTINCT FROM OLD.params OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
     OR NEW.approved_by IS DISTINCT FROM OLD.approved_by) THEN
    RAISE EXCEPTION 'una politica approvata non si modifica: si crea una nuova versione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'in_review' AND NEW.params IS DISTINCT FROM OLD.params THEN
    RAISE EXCEPTION 'una politica in approvazione non si modifica' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER training_policies_guard BEFORE UPDATE ON training_policies FOR EACH ROW EXECUTE FUNCTION training_policies_guard();
--> statement-breakpoint
CREATE TRIGGER training_policies_tenant BEFORE INSERT OR UPDATE ON training_policies FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('proposed_by', 'approved_by');
--> statement-breakpoint

-- 5) Verifiche dell'apprendimento: in sola aggiunta; l'autovalutazione non è mai una verifica.
CREATE TABLE learning_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  person_role_id uuid NOT NULL,
  method text NOT NULL CHECK (method IN ('test', 'practical', 'observed_on_job', 'case_review')),
  method_allowed boolean NOT NULL,
  assessed_on date NOT NULL,
  score numeric,
  threshold numeric,
  passed boolean NOT NULL,
  assessor_user_id uuid NOT NULL REFERENCES users(id),
  evidence_kind text NOT NULL CHECK (evidence_kind IN ('independent_certification', 'attestation_after_verification', 'internal_documented_test',
    'attendance_only', 'conference_or_briefing', 'vendor_product_certification')),
  document_reference text,
  collection_id uuid NOT NULL,
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT learning_assessments_tenant_id_uq UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, person_role_id) REFERENCES person_roles (tenant_id, id),
  FOREIGN KEY (tenant_id, collection_id) REFERENCES worker_data_collections (tenant_id, id),
  -- una prova documentale senza documento non vale (Q8)
  CHECK (evidence_kind NOT IN ('attestation_after_verification', 'internal_documented_test') OR document_reference IS NOT NULL),
  -- con soglia e punteggio l'esito non si sceglie (Q3)
  CHECK (threshold IS NULL OR score IS NULL OR passed = (score >= threshold)),
  -- un metodo non ammesso dal ruolo si registra solo come tentativo non superato
  CHECK (method_allowed OR NOT passed)
);
--> statement-breakpoint
CREATE INDEX learning_assessments_pr_idx ON learning_assessments (tenant_id, person_role_id, recorded_at);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION learning_assessments_assessor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM person_roles pr JOIN persons p ON p.id = pr.person_id AND p.tenant_id = pr.tenant_id
             WHERE pr.id = NEW.person_role_id AND pr.tenant_id = NEW.tenant_id AND p.user_id = NEW.assessor_user_id) THEN
    RAISE EXCEPTION 'chi verifica non può essere la persona verificata' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER learning_assessments_assessor BEFORE INSERT ON learning_assessments FOR EACH ROW EXECUTE FUNCTION learning_assessments_assessor();
--> statement-breakpoint
CREATE TRIGGER learning_assessments_tenant BEFORE INSERT ON learning_assessments FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('assessor_user_id', 'recorded_by');
--> statement-breakpoint
CREATE TRIGGER learning_assessments_no_update BEFORE UPDATE OR DELETE ON learning_assessments FOR EACH ROW EXECUTE FUNCTION mvp3_append_only();
--> statement-breakpoint

-- 6) Richieste di concessione: legano la verifica superata all'attività di decisione (passo `grant`, oggi decisione autonoma).
CREATE TABLE qualification_grant_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  person_role_id uuid NOT NULL,
  assessment_id uuid NOT NULL,
  task_id uuid NOT NULL REFERENCES tasks(id),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'granted', 'returned', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  FOREIGN KEY (tenant_id, person_role_id) REFERENCES person_roles (tenant_id, id),
  FOREIGN KEY (tenant_id, assessment_id) REFERENCES learning_assessments (tenant_id, id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX qualification_grant_requests_open_uq ON qualification_grant_requests (tenant_id, person_role_id) WHERE status = 'open';
--> statement-breakpoint
CREATE UNIQUE INDEX qualification_grant_requests_task_uq ON qualification_grant_requests (task_id);
--> statement-breakpoint

-- 7) Qualificazione: nasce solo da una decisione `approve` di chi l'ha concessa, su un'attività di concessione.
CREATE TABLE qualifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  person_role_id uuid NOT NULL,
  assessment_id uuid NOT NULL,
  policy_version integer NOT NULL CHECK (policy_version >= 0),
  valid_from date NOT NULL,
  valid_until date NOT NULL,
  status text NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'expiring', 'expired', 'under_review', 'revoked', 'superseded')),
  review_trigger text CHECK (review_trigger IN ('role_change', 'relevant_change_of_system', 'model_change', 'catalog_version_touching_role', 'oversight_found_ineffective')),
  review_opened_at timestamptz,
  review_closed_at timestamptz,
  review_outcome text CHECK (review_outcome IN ('confirmed', 'reassess', 'revoked')),
  review_closed_by uuid REFERENCES users(id),
  granted_by uuid NOT NULL REFERENCES users(id),
  decision_id uuid NOT NULL REFERENCES decisions(id),
  revoked_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT qualifications_tenant_id_uq UNIQUE (tenant_id, id),
  CONSTRAINT qualifications_assessment_uq UNIQUE (assessment_id),
  CONSTRAINT qualifications_decision_uq UNIQUE (decision_id),
  FOREIGN KEY (tenant_id, person_role_id) REFERENCES person_roles (tenant_id, id),
  FOREIGN KEY (tenant_id, assessment_id) REFERENCES learning_assessments (tenant_id, id),
  CHECK (valid_until > valid_from),
  CHECK (status <> 'under_review' OR (review_trigger IS NOT NULL AND review_opened_at IS NOT NULL)),
  CHECK (status <> 'revoked' OR revoked_reason IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX qualifications_live_uq ON qualifications (tenant_id, person_role_id) WHERE status IN ('valid', 'expiring', 'under_review');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION qualifications_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a record;
  d record;
  person_user uuid;
BEGIN
  SELECT la.assessor_user_id, la.recorded_by, la.passed, la.method_allowed, la.person_role_id INTO a
    FROM learning_assessments la WHERE la.id = NEW.assessment_id AND la.tenant_id = NEW.tenant_id;
  IF a IS NULL OR a.person_role_id <> NEW.person_role_id OR NOT a.passed OR NOT a.method_allowed THEN
    RAISE EXCEPTION 'qualificazione senza una verifica superata con un metodo ammesso' USING ERRCODE = 'check_violation';
  END IF;
  SELECT p.user_id INTO person_user FROM person_roles pr JOIN persons p ON p.id = pr.person_id AND p.tenant_id = pr.tenant_id
    WHERE pr.id = NEW.person_role_id AND pr.tenant_id = NEW.tenant_id;
  IF NEW.granted_by = a.assessor_user_id OR NEW.granted_by = a.recorded_by OR NEW.granted_by IS NOT DISTINCT FROM person_user THEN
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
CREATE TRIGGER qualifications_insert_guard BEFORE INSERT ON qualifications FOR EACH ROW EXECUTE FUNCTION qualifications_insert_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION qualifications_update_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.person_role_id IS DISTINCT FROM OLD.person_role_id OR NEW.assessment_id IS DISTINCT FROM OLD.assessment_id
     OR NEW.granted_by IS DISTINCT FROM OLD.granted_by OR NEW.decision_id IS DISTINCT FROM OLD.decision_id
     OR NEW.valid_from IS DISTINCT FROM OLD.valid_from OR NEW.policy_version IS DISTINCT FROM OLD.policy_version THEN
    RAISE EXCEPTION 'i dati della concessione sono immutabili' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.valid_until > OLD.valid_until THEN
    RAISE EXCEPTION 'la validità di una qualificazione non si proroga: si rinnova con una nuova verifica' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status IN ('expired', 'revoked', 'superseded') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'una qualificazione scaduta, revocata o sostituita non torna valida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER qualifications_update_guard BEFORE UPDATE ON qualifications FOR EACH ROW EXECUTE FUNCTION qualifications_update_guard();
--> statement-breakpoint
CREATE TRIGGER qualifications_tenant BEFORE INSERT OR UPDATE ON qualifications FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('granted_by', 'review_closed_by');
--> statement-breakpoint

-- 8) Partecipazione a un percorso: non abilita mai una qualificazione.
CREATE TABLE training_participations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  person_role_id uuid NOT NULL,
  learning_path_label text NOT NULL,
  enrolled_on date NOT NULL,
  attended boolean NOT NULL,
  completed_on date,
  source text NOT NULL CHECK (source IN ('manual', 'lms_import', 'csv_import')),
  import_batch_id uuid,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, person_role_id) REFERENCES person_roles (tenant_id, id),
  FOREIGN KEY (tenant_id, import_batch_id) REFERENCES import_batches (tenant_id, id),
  CHECK (completed_on IS NULL OR completed_on >= enrolled_on)
);
--> statement-breakpoint
CREATE TRIGGER training_participations_tenant BEFORE INSERT OR UPDATE ON training_participations FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('created_by');
--> statement-breakpoint

-- 9) Misure di alfabetizzazione: dato aggregato, nessun nome. Il gruppo destinatario non si riduce.
CREATE TABLE literacy_measures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('session', 'material', 'guide', 'coaching', 'e_learning')),
  target_role_profile_ids jsonb NOT NULL CHECK (jsonb_typeof(target_role_profile_ids) = 'array' AND jsonb_array_length(target_role_profile_ids) > 0),
  delivered_from date NOT NULL,
  delivered_to date,
  reached_count integer NOT NULL CHECK (reached_count >= 0),
  target_count integer NOT NULL CHECK (target_count >= 0),
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'delivered', 'cancelled')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (delivered_to IS NULL OR delivered_to >= delivered_from)
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION literacy_measures_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.target_count < OLD.target_count THEN
    RAISE EXCEPTION 'il gruppo destinatario di una misura non si riduce' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER literacy_measures_guard BEFORE UPDATE ON literacy_measures FOR EACH ROW EXECUTE FUNCTION literacy_measures_guard();
--> statement-breakpoint
CREATE TRIGGER literacy_measures_tenant BEFORE INSERT OR UPDATE ON literacy_measures FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('created_by');
--> statement-breakpoint

-- Permessi (nessuna DELETE; verifiche in sola aggiunta) e Row-Level Security.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON persons, role_profiles, person_roles, training_policies, qualification_grant_requests, qualifications,
      training_participations, literacy_measures TO agh_app;
    GRANT SELECT, INSERT ON learning_assessments TO agh_app;
    REVOKE DELETE, TRUNCATE ON persons, role_profiles, person_roles, training_policies, qualification_grant_requests, qualifications,
      training_participations, literacy_measures, learning_assessments FROM agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['persons', 'role_profiles', 'person_roles', 'training_policies', 'learning_assessments', 'qualification_grant_requests',
    'qualifications', 'training_participations', 'literacy_measures'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;
