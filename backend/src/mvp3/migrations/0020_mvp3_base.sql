-- MVP 3 · tappa 0 (base comune). Migrazione propria di MVP 3: applicata da src/mvp3/migrate.ts DOPO quelle di Drizzle
-- (le migrazioni 0006–0019 di drizzle/ sono di MVP 2). Tabelle: qualificatori degli utenti (DPO), impostazioni della soglia
-- di numerosità, scheda di rilevazione sui lavoratori (CC-2), fotografie degli indicatori versionati (CC-4), importazione
-- da file con quarantena. Ogni tabella: tenant_id NOT NULL, RLS FORCE, nessuna DELETE per l'utente applicativo.

-- Controllo generico: l'utente indicato nella colonna TG_ARGV[i] appartiene allo stesso tenant della riga.
-- `users` non ha RLS ed è leggibile da agh_app: il controllo vale anche per l'utente applicativo.
CREATE OR REPLACE FUNCTION mvp3_check_user_tenant() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  col text;
  uid uuid;
BEGIN
  FOREACH col IN ARRAY TG_ARGV LOOP
    EXECUTE format('SELECT ($1).%I::uuid', col) INTO uid USING NEW;
    IF uid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = uid AND u.tenant_id = NEW.tenant_id) THEN
      RAISE EXCEPTION 'utente di un altro tenant nella colonna %', col USING ERRCODE = 'foreign_key_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- Registro in sola aggiunta per le tabelle di MVP 3 che non si modificano (fotografie, verifiche).
CREATE OR REPLACE FUNCTION mvp3_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% è in sola aggiunta: % non consentito', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint

-- 1) Qualificatori degli utenti (DPO, responsabile proprietà industriale, legale): non sono ruoli, si aggiungono al ruolo.
CREATE TABLE mvp3_user_qualifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  qualifier text NOT NULL CHECK (qualifier IN ('is_dpo', 'is_ip_officer', 'is_legal_counsel')),
  rationale text NOT NULL,
  granted_by uuid NOT NULL REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_by uuid REFERENCES users(id),
  revoked_at timestamptz,
  CHECK ((revoked_by IS NULL) = (revoked_at IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX mvp3_user_qualifiers_active_uq ON mvp3_user_qualifiers (tenant_id, user_id, qualifier) WHERE revoked_at IS NULL;
--> statement-breakpoint
CREATE TRIGGER mvp3_user_qualifiers_tenant BEFORE INSERT OR UPDATE ON mvp3_user_qualifiers
  FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('user_id', 'granted_by', 'revoked_by');
--> statement-breakpoint

-- 2) Impostazioni di MVP 3 per tenant: soglia minima di numerosità (CC-3), default 5, solo verso l'alto.
CREATE TABLE mvp3_tenant_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id),
  k_min integer NOT NULL DEFAULT 5 CHECK (k_min >= 5 AND k_min <= 50),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mvp3_k_min_only_up() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.k_min < OLD.k_min THEN
    RAISE EXCEPTION 'la soglia di numerosità si può solo alzare (% → %)', OLD.k_min, NEW.k_min USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER mvp3_tenant_settings_k_up BEFORE UPDATE ON mvp3_tenant_settings FOR EACH ROW EXECUTE FUNCTION mvp3_k_min_only_up();
--> statement-breakpoint
CREATE TRIGGER mvp3_tenant_settings_tenant BEFORE INSERT OR UPDATE ON mvp3_tenant_settings
  FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('updated_by');
--> statement-breakpoint

-- 3) Scheda di rilevazione sui lavoratori (CC-2). Senza una scheda attiva per la finalità nessuna raccolta parte.
CREATE TABLE worker_data_collections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('qualification_register', 'skill_assessment', 'observation_on_job', 'culture_survey',
    'shadow_ai_technical_detection', 'hr_sync', 'benefit_measurement_on_staff')),
  title text NOT NULL,
  description text NOT NULL,
  data_items jsonb NOT NULL CHECK (jsonb_typeof(data_items) = 'array' AND jsonb_array_length(data_items) > 0),
  legal_basis_note text NOT NULL,
  notice_reference text NOT NULL,
  notice_given_on date,
  statute_art4_assessment text NOT NULL CHECK (statute_art4_assessment IN ('not_applicable', 'agreement_in_place',
    'authorisation_in_place', 'pending', 'legal_review_required')),
  statute_art4_note text,
  destination_additions text,
  retention_months integer NOT NULL CHECK (retention_months BETWEEN 1 AND 120),
  individual_visibility jsonb NOT NULL CHECK (jsonb_typeof(individual_visibility) = 'array'),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'suspended', 'expired', 'superseded')),
  content_hash text NOT NULL,
  hr_signed_by uuid REFERENCES users(id),
  hr_signed_at timestamptz,
  hr_signed_hash text,
  dpo_signed_by uuid REFERENCES users(id),
  dpo_signed_at timestamptz,
  dpo_signed_hash text,
  activated_at timestamptz,
  review_due_on date,
  closed_at timestamptz,
  closed_by uuid REFERENCES users(id),
  closed_reason text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wdc_tenant_id_uq UNIQUE (tenant_id, id),
  CONSTRAINT wdc_code_uq UNIQUE (tenant_id, code),
  -- due firme di persone diverse
  CONSTRAINT wdc_signers_distinct CHECK (hr_signed_by IS NULL OR dpo_signed_by IS NULL OR hr_signed_by <> dpo_signed_by),
  -- attiva solo con due firme sul contenuto corrente, informativa resa e revisione annuale fissata
  CONSTRAINT wdc_active_requires_signatures CHECK (status = 'draft' OR (
    hr_signed_by IS NOT NULL AND dpo_signed_by IS NOT NULL AND hr_signed_hash = content_hash AND dpo_signed_hash = content_hash
    AND notice_given_on IS NOT NULL AND review_due_on IS NOT NULL AND activated_at IS NOT NULL)),
  -- finalità che possono configurare un controllo a distanza: mai attive con la verifica sullo Statuto art. 4 aperta
  CONSTRAINT wdc_statute_art4 CHECK (status = 'draft' OR NOT (
    purpose IN ('observation_on_job', 'shadow_ai_technical_detection', 'hr_sync')
    AND statute_art4_assessment IN ('pending', 'legal_review_required')))
);
--> statement-breakpoint
CREATE UNIQUE INDEX worker_data_collections_one_active_uq ON worker_data_collections (tenant_id, purpose) WHERE status = 'active';
--> statement-breakpoint
CREATE INDEX worker_data_collections_tenant_idx ON worker_data_collections (tenant_id);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION wdc_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- fuori dalla bozza il contenuto non cambia: si crea una nuova scheda
  IF OLD.status <> 'draft' AND (
      NEW.content_hash IS DISTINCT FROM OLD.content_hash OR NEW.purpose IS DISTINCT FROM OLD.purpose
      OR NEW.data_items IS DISTINCT FROM OLD.data_items OR NEW.retention_months IS DISTINCT FROM OLD.retention_months
      OR NEW.individual_visibility IS DISTINCT FROM OLD.individual_visibility
      OR NEW.statute_art4_assessment IS DISTINCT FROM OLD.statute_art4_assessment
      OR NEW.hr_signed_by IS DISTINCT FROM OLD.hr_signed_by OR NEW.dpo_signed_by IS DISTINCT FROM OLD.dpo_signed_by) THEN
    RAISE EXCEPTION 'scheda di rilevazione non in bozza: il contenuto e le firme non si modificano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- stati finali
  IF OLD.status IN ('suspended', 'expired', 'superseded') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'scheda di rilevazione chiusa (%): non si riapre', OLD.status USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'active' AND NEW.status = 'draft' THEN
    RAISE EXCEPTION 'una scheda attiva non torna in bozza' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER worker_data_collections_guard BEFORE UPDATE ON worker_data_collections FOR EACH ROW EXECUTE FUNCTION wdc_guard();
--> statement-breakpoint
CREATE TRIGGER worker_data_collections_tenant BEFORE INSERT OR UPDATE ON worker_data_collections
  FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('created_by', 'hr_signed_by', 'dpo_signed_by', 'closed_by');
--> statement-breakpoint

-- 4) Fotografie degli indicatori versionati (CC-4): in sola aggiunta; un ricalcolo con altre regole è una riga nuova.
CREATE TABLE indicator_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  indicator_key text NOT NULL,
  rules_version text NOT NULL,
  period text NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}(-[0-9]{2})?$'),
  module text NOT NULL,
  module_active boolean NOT NULL,
  perimeter jsonb NOT NULL,
  numerator integer NOT NULL CHECK (numerator >= 0),
  denominator integer NOT NULL CHECK (denominator >= 0),
  inputs_hash text NOT NULL,
  recalculated boolean NOT NULL DEFAULT false,
  computed_at timestamptz NOT NULL DEFAULT now(),
  CHECK (numerator <= denominator),
  CONSTRAINT indicator_snapshots_uq UNIQUE (tenant_id, indicator_key, period, rules_version)
);
--> statement-breakpoint
CREATE TRIGGER indicator_snapshots_no_update BEFORE UPDATE OR DELETE ON indicator_snapshots FOR EACH ROW EXECUTE FUNCTION mvp3_append_only();
--> statement-breakpoint
CREATE TRIGGER indicator_snapshots_no_truncate BEFORE TRUNCATE ON indicator_snapshots FOR EACH STATEMENT EXECUTE FUNCTION mvp3_append_only();
--> statement-breakpoint

-- 5) Importazione da file: lotto e righe in staging (payload ridotto ai soli campi ammessi), quarantena con motivo.
CREATE TABLE import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind IN ('person_role', 'training_participation')),
  module text NOT NULL,
  mapping_version text NOT NULL,
  filename text NOT NULL,
  sha256 text NOT NULL,
  size_bytes integer NOT NULL,
  collection_id uuid,
  counts jsonb NOT NULL,
  discarded_columns jsonb NOT NULL DEFAULT '[]'::jsonb,
  state text NOT NULL DEFAULT 'staged' CHECK (state IN ('staged', 'applied', 'discarded')),
  uploaded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_by uuid REFERENCES users(id),
  resolved_at timestamptz,
  resolution_rationale text,
  CONSTRAINT import_batches_tenant_id_uq UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, collection_id) REFERENCES worker_data_collections (tenant_id, id),
  CHECK (state = 'staged' OR (resolved_by IS NOT NULL AND resolved_at IS NOT NULL AND resolution_rationale IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX import_batches_tenant_idx ON import_batches (tenant_id);
--> statement-breakpoint
CREATE TRIGGER import_batches_tenant BEFORE INSERT OR UPDATE ON import_batches
  FOR EACH ROW EXECUTE FUNCTION mvp3_check_user_tenant('uploaded_by', 'resolved_by');
--> statement-breakpoint
CREATE TABLE import_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  batch_id uuid NOT NULL,
  row_no integer NOT NULL,
  payload jsonb,
  state text NOT NULL CHECK (state IN ('valid', 'quarantined', 'applied', 'discarded')),
  reason text,
  target_id uuid,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES import_batches (tenant_id, id),
  CONSTRAINT import_rows_uq UNIQUE (batch_id, row_no),
  CHECK (state <> 'quarantined' OR reason IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX import_rows_batch_idx ON import_rows (tenant_id, batch_id);
--> statement-breakpoint

-- Permessi dell'utente applicativo (nessuna DELETE) e Row-Level Security, come 0001_security.sql.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON mvp3_user_qualifiers, mvp3_tenant_settings, worker_data_collections, import_batches, import_rows TO agh_app;
    GRANT SELECT, INSERT ON indicator_snapshots TO agh_app;
    REVOKE DELETE, TRUNCATE ON mvp3_user_qualifiers, mvp3_tenant_settings, worker_data_collections, import_batches, import_rows, indicator_snapshots FROM agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mvp3_user_qualifiers', 'mvp3_tenant_settings', 'worker_data_collections', 'indicator_snapshots', 'import_batches', 'import_rows'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;
