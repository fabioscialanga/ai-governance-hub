-- Cultura e adesione (contratto cul-0.1.0, versione minima). NESSUNA CONVERSIONE DI DATI: solo tabelle nuove, vincoli,
-- funzioni e permessi. I dati dimostrativi li semina a mano `npm run db:seed:culture` (src/seed/culture-demo.ts).
--
-- Anonimato di chi racconta un'esperienza (K-06): `experiences` NON ha una colonna con l'utente che l'ha scritta né
-- colonne di orario. Al posto di `author_user_id` (scostamento dal contratto, §6.2) c'è `author_ref`: impronta HMAC
-- calcolata dal server con una chiave che il database non conosce, diversa per OGNI esperienza (le esperienze della
-- stessa persona non si collegano tra loro). Solo il giorno (`submitted_on`, `published_on`, `withdrawn_on`). Il testo
-- si scrive all'invio e cambia solo quando l'autore rinvia un racconto restituito (SoD-CUL-3 anche qui: chi controlla
-- non lo modifica). `author_ref` può svuotarsi solo su un'esperienza pubblicata (conservazione: 24 mesi).
--
-- Questionario: solo risultati AGGREGATI per area (nessuna risposta individuale). Ogni riga ha almeno `k` risposte
-- (vincolo del database, K-01); il file caricato non si conserva (solo l'impronta SHA-256). Le aree sono quelle del
-- registro `shadow_org_units` (0042), condiviso con «Usi non autorizzati» (scostamento: nel contratto `org_units`).
-- L'importazione sta dietro un interruttore (`culture_settings.survey_import_enabled`), spento per impostazione
-- predefinita: si accende solo con la conferma del DPO, persona diversa da chi l'ha chiesta (vincolo del database).

CREATE TABLE IF NOT EXISTS experiences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code text CHECK (code IS NULL OR code ~ '^ESP-[0-9]{3,}$'),
  title text NOT NULL CHECK (char_length(btrim(title)) >= 5 AND char_length(title) <= 100),
  activity text NOT NULL CHECK (char_length(btrim(activity)) >= 10 AND char_length(activity) <= 600),
  what_was_done text NOT NULL CHECK (char_length(btrim(what_was_done)) >= 10 AND char_length(what_was_done) <= 1500),
  outcome text NOT NULL CHECK (outcome IN ('success', 'failure', 'workaround')),
  advice text NOT NULL CHECK (char_length(btrim(advice)) >= 10 AND char_length(advice) <= 600),
  system_id uuid REFERENCES ai_systems(id),
  tool_name text CHECK (tool_name IS NULL OR char_length(btrim(tool_name)) BETWEEN 2 AND 80),
  author_ref text CHECK (author_ref IS NULL OR author_ref ~ '^[A-Za-z0-9_-]{43}$'),
  author_visible boolean NOT NULL DEFAULT false,
  author_name text CHECK (author_name IS NULL OR char_length(author_name) BETWEEN 1 AND 200),
  written_on_behalf boolean NOT NULL DEFAULT false,
  no_confidential_declared boolean NOT NULL,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'in_check', 'returned', 'published', 'withdrawn')),
  return_note text CHECK (return_note IS NULL OR (char_length(btrim(return_note)) >= 10 AND char_length(return_note) <= 500)),
  checked_by uuid REFERENCES users(id),
  submitted_on date NOT NULL,
  published_on date,
  withdrawn_on date,
  withdrawal_logged boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code),
  CONSTRAINT experiences_confidential_declared CHECK (no_confidential_declared),
  CONSTRAINT experiences_tool_or_system CHECK (system_id IS NOT NULL OR tool_name IS NOT NULL),
  CONSTRAINT experiences_author_name_only_if_visible CHECK (author_visible = (author_name IS NOT NULL)),
  CONSTRAINT experiences_author_ref_kept CHECK (author_ref IS NOT NULL OR status = 'published'),
  CONSTRAINT experiences_code_after_release CHECK (code IS NOT NULL OR status IN ('submitted', 'withdrawn')),
  CONSTRAINT experiences_returned_has_note CHECK (status <> 'returned' OR return_note IS NOT NULL),
  CONSTRAINT experiences_published_has_day CHECK (status <> 'published' OR (published_on IS NOT NULL AND checked_by IS NOT NULL)),
  CONSTRAINT experiences_withdrawn_has_day CHECK ((status = 'withdrawn') = (withdrawn_on IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS experiences_status_idx ON experiences (tenant_id, status, published_on);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION experiences_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- pulizia: solo un'esperienza ritirata il cui ritiro è già nel registro
    IF OLD.status <> 'withdrawn' OR NOT OLD.withdrawal_logged THEN
      RAISE EXCEPTION 'esperienza: si cancella solo dopo il ritiro' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'esperienza: la versione deve crescere di uno a ogni scrittura' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.no_confidential_declared <> OLD.no_confidential_declared THEN
    RAISE EXCEPTION 'esperienza: i campi d''identità non cambiano' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.code IS NOT NULL AND NEW.code IS DISTINCT FROM OLD.code THEN
    RAISE EXCEPTION 'esperienza: il codice si assegna una volta sola' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.author_ref IS DISTINCT FROM OLD.author_ref AND NOT (NEW.author_ref IS NULL AND OLD.status = 'published' AND NEW.status = 'published') THEN
    RAISE EXCEPTION 'esperienza: l''impronta dell''autore non cambia (si svuota solo dopo la pubblicazione)' USING ERRCODE = 'check_violation';
  END IF;
  -- SoD-CUL-3: il racconto cambia solo quando l'autore rinvia un racconto restituito
  IF (NEW.title, NEW.activity, NEW.what_was_done, NEW.outcome, NEW.advice, NEW.system_id, NEW.tool_name, NEW.author_visible, NEW.author_name, NEW.written_on_behalf)
     IS DISTINCT FROM (OLD.title, OLD.activity, OLD.what_was_done, OLD.outcome, OLD.advice, OLD.system_id, OLD.tool_name, OLD.author_visible, OLD.author_name, OLD.written_on_behalf)
     AND NOT (OLD.status = 'returned' AND NEW.status = 'submitted') THEN
    RAISE EXCEPTION 'esperienza: il racconto lo cambia solo l''autore, dopo una restituzione (SoD-CUL-3)' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'submitted' AND NEW.status IN ('in_check', 'withdrawn'))
    OR (OLD.status = 'in_check' AND NEW.status IN ('published', 'returned', 'withdrawn'))
    OR (OLD.status = 'returned' AND NEW.status IN ('submitted', 'withdrawn'))
    OR (OLD.status = 'published' AND NEW.status = 'withdrawn')) THEN
    RAISE EXCEPTION 'esperienza: passaggio di stato non ammesso (% → %)', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.submitted_on <> OLD.submitted_on AND NOT (OLD.status = 'returned' AND NEW.status = 'submitted') THEN
    RAISE EXCEPTION 'esperienza: il giorno d''invio cambia solo al rinvio' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'withdrawn' AND (NEW.withdrawn_on <> OLD.withdrawn_on OR (OLD.withdrawal_logged AND NOT NEW.withdrawal_logged)) THEN
    RAISE EXCEPTION 'esperienza: il ritiro non si cambia' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER experiences_guard BEFORE UPDATE OR DELETE ON experiences FOR EACH ROW EXECUTE FUNCTION experiences_guard();
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS culture_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id),
  survey_import_enabled boolean NOT NULL DEFAULT false,
  pending boolean NOT NULL DEFAULT false,
  requested_by uuid REFERENCES users(id),
  requested_on date,
  request_rationale text CHECK (request_rationale IS NULL OR char_length(request_rationale) BETWEEN 10 AND 5000),
  request_task_id uuid,
  decided_by uuid REFERENCES users(id),
  decided_on date,
  decision text CHECK (decision IS NULL OR decision IN ('approved', 'rejected')),
  decision_rationale text CHECK (decision_rationale IS NULL OR char_length(decision_rationale) BETWEEN 10 AND 5000),
  disabled_by uuid REFERENCES users(id),
  disabled_on date,
  version integer NOT NULL DEFAULT 1,
  -- l'accensione la conferma una persona diversa da chi l'ha chiesta
  CONSTRAINT culture_settings_two_people CHECK (decided_by IS NULL OR requested_by IS NULL OR decided_by <> requested_by),
  CONSTRAINT culture_settings_enabled_needs_approval CHECK (NOT survey_import_enabled OR (decision = 'approved' AND decided_by IS NOT NULL AND requested_by IS NOT NULL)),
  CONSTRAINT culture_settings_pending_has_request CHECK (NOT pending OR (requested_by IS NOT NULL AND request_rationale IS NOT NULL))
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION culture_settings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'impostazioni: la versione deve crescere di uno a ogni scrittura' USING ERRCODE = 'check_violation';
  END IF;
  -- si accende solo con una decisione nuova (non si riusa una vecchia approvazione)
  IF NEW.survey_import_enabled AND NOT OLD.survey_import_enabled
     AND NOT (OLD.pending AND NOT NEW.pending AND NEW.decision = 'approved' AND NEW.decided_by IS NOT NULL
              AND NEW.requested_by = OLD.requested_by AND NEW.decided_by <> OLD.requested_by) THEN
    RAISE EXCEPTION 'impostazioni: l''importazione si accende solo con la conferma di una seconda persona' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER culture_settings_guard BEFORE UPDATE ON culture_settings FOR EACH ROW EXECUTE FUNCTION culture_settings_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION culture_settings_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.survey_import_enabled THEN
    RAISE EXCEPTION 'impostazioni: l''importazione nasce spenta' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER culture_settings_insert_guard BEFORE INSERT ON culture_settings FOR EACH ROW EXECUTE FUNCTION culture_settings_insert_guard();
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS culture_surveys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  period text NOT NULL CHECK (period ~ '^[0-9]{4}-S[12]$'),
  question_set_version text NOT NULL CHECK (question_set_version ~ '^domande-[0-9]+\.[0-9]+$'),
  -- scheda `culture_survey` attiva al caricamento (tabella di MVP 3, creata dopo le migrazioni di Drizzle: niente FK)
  collection_id uuid NOT NULL,
  file_sha256 text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'imported' CHECK (status IN ('imported', 'published', 'discarded', 'replaced')),
  replaces_id uuid REFERENCES culture_surveys(id),
  uploaded_by uuid NOT NULL REFERENCES users(id),
  published_by uuid REFERENCES users(id),
  discarded_by uuid REFERENCES users(id),
  discard_rationale text CHECK (discard_rationale IS NULL OR char_length(discard_rationale) BETWEEN 10 AND 5000),
  replace_rationale text CHECK (replace_rationale IS NULL OR char_length(replace_rationale) BETWEEN 10 AND 5000),
  k_at_import integer NOT NULL CHECK (k_at_import >= 5),
  invited_total integer NOT NULL CHECK (invited_total >= 0),
  respondents_total integer NOT NULL CHECK (respondents_total >= 0 AND respondents_total <= invited_total),
  imported_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  publish_task_id uuid,
  version integer NOT NULL DEFAULT 1,
  -- SoD-CUL-2: chi ha caricato non pubblica
  CONSTRAINT culture_surveys_publisher_not_uploader CHECK (published_by IS NULL OR published_by <> uploaded_by),
  CONSTRAINT culture_surveys_published_has_publisher CHECK (status NOT IN ('published', 'replaced') OR (published_by IS NOT NULL AND published_at IS NOT NULL)),
  CONSTRAINT culture_surveys_discarded_has_who CHECK ((status = 'discarded') = (discarded_by IS NOT NULL)),
  CONSTRAINT culture_surveys_replacement_rationale CHECK ((replaces_id IS NULL) = (replace_rationale IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS culture_surveys_one_published ON culture_surveys (tenant_id, period) WHERE status = 'published';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS culture_surveys_one_imported ON culture_surveys (tenant_id, period) WHERE status = 'imported';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION culture_surveys_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  first_uploader uuid;
BEGIN
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'questionario: la versione deve crescere di uno a ogni scrittura' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.period <> OLD.period OR NEW.question_set_version <> OLD.question_set_version
     OR NEW.file_sha256 <> OLD.file_sha256 OR NEW.uploaded_by <> OLD.uploaded_by OR NEW.k_at_import <> OLD.k_at_import
     OR NEW.invited_total <> OLD.invited_total OR NEW.respondents_total <> OLD.respondents_total
     OR NEW.replaces_id IS DISTINCT FROM OLD.replaces_id OR NEW.collection_id <> OLD.collection_id THEN
    RAISE EXCEPTION 'questionario: i dati caricati non cambiano' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'imported' AND NEW.status IN ('published', 'discarded'))
    OR (OLD.status = 'published' AND NEW.status = 'replaced')) THEN
    RAISE EXCEPTION 'questionario: passaggio di stato non ammesso (% → %)', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.published_by IS NOT NULL AND NEW.published_by IS DISTINCT FROM OLD.published_by THEN
    RAISE EXCEPTION 'questionario: chi ha pubblicato non cambia' USING ERRCODE = 'check_violation';
  END IF;
  -- SoD-CUL-4: la sostituzione la pubblica una persona diversa da chi ha caricato la prima versione
  IF NEW.status = 'published' AND OLD.status = 'imported' AND NEW.replaces_id IS NOT NULL THEN
    SELECT uploaded_by INTO first_uploader FROM culture_surveys WHERE id = NEW.replaces_id;
    IF first_uploader IS NOT NULL AND NEW.published_by = first_uploader THEN
      RAISE EXCEPTION 'questionario: la sostituzione la pubblica chi non ha caricato la prima versione (SoD-CUL-4)' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER culture_surveys_guard BEFORE UPDATE ON culture_surveys FOR EACH ROW EXECUTE FUNCTION culture_surveys_guard();
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS culture_survey_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  survey_id uuid NOT NULL REFERENCES culture_surveys(id),
  org_unit_id uuid NOT NULL REFERENCES shadow_org_units(id),
  invited integer NOT NULL,
  respondents integer NOT NULL,
  k_at_import integer NOT NULL,
  by_question jsonb NOT NULL CHECK (jsonb_typeof(by_question) = 'object'),
  UNIQUE (survey_id, org_unit_id),
  -- K-01: nessuna area sotto la soglia di anonimato, nemmeno scrivendo a mano
  CONSTRAINT culture_survey_results_above_k CHECK (k_at_import >= 5 AND respondents >= k_at_import AND respondents <= invited)
);
--> statement-breakpoint
CREATE TRIGGER culture_survey_results_append_only BEFORE UPDATE OR DELETE ON culture_survey_results FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
ALTER TABLE experiences ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE experiences FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON experiences USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE culture_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE culture_settings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON culture_settings USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE culture_surveys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE culture_surveys FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON culture_surveys USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE culture_survey_results ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE culture_survey_results FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON culture_survey_results USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON experiences TO agh_app;
    REVOKE TRUNCATE ON experiences FROM agh_app;
    GRANT SELECT, INSERT, UPDATE ON culture_settings, culture_surveys TO agh_app;
    REVOKE DELETE, TRUNCATE ON culture_settings, culture_surveys FROM agh_app;
    GRANT SELECT, INSERT ON culture_survey_results TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON culture_survey_results FROM agh_app;
  END IF;
END $$;
