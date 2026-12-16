-- MVP 2: presidio «Sorveglianza umana» (contratto docs/contratto-api-sorveglianza.md, sorv-0.2.0; specifica
-- docs/analisi/09-mvp2/02-sorveglianza-umana.md). Migrazione ADDITIVA: crea solo tabelle nuove, nessun dato esistente
-- modificato o cancellato. Ogni tabella ha `tenant_id NOT NULL` ed è protetta da Row-Level Security.
-- Storia immutabile: versioni approvate, valutazioni delle quattro condizioni, dati mensili e documenti si possono solo
-- aggiungere; degli incarichi e delle basi per i tempi si può solo fissare la fine (validUntil, revokedAt).
-- Nei dati mensili non c'è alcuna colonna per persone che esaminano: solo numeri aggregati per punto e per mese.

-- Impostazioni del presidio per organizzazione: impieghi nel perimetro per una policy interna (D2) e soglie dei segnali
-- (null = valori proposti dalla piattaforma, «da tarare nel pilota, non soglie di legge»).
CREATE TABLE "oversight_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL REFERENCES "public"."tenants"("id"),
	"internal_policy_system_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"internal_policy_note" text,
	"time_attention_factor" double precision CHECK ("time_attention_factor" IS NULL OR ("time_attention_factor" >= 1 AND "time_attention_factor" <= 3)),
	"deviation_attention_share" double precision CHECK ("deviation_attention_share" IS NULL OR ("deviation_attention_share" > 0 AND "deviation_attention_share" <= 1)),
	"deviation_alarm_share" double precision CHECK ("deviation_alarm_share" IS NULL OR ("deviation_alarm_share" > 0 AND "deviation_alarm_share" <= 1)),
	"updated_by" uuid REFERENCES "public"."users"("id"),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oversight_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"title" text NOT NULL,
	"storage_key" text NOT NULL,
	"sha256" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"filename" text NOT NULL,
	"uploaded_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "oversight_documents_tenant_idx" ON "oversight_documents" USING btree ("tenant_id");
--> statement-breakpoint
CREATE TABLE "decision_points" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"system_id" uuid NOT NULL REFERENCES "public"."ai_systems"("id"),
	"code" text NOT NULL,
	"name" text NOT NULL,
	"where_formed" text NOT NULL,
	"affects" text NOT NULL,
	"effect_type" text NOT NULL CHECK ("effect_type" IN ('legal_or_similar','significant','minor')),
	"reversibility" integer NOT NULL CHECK ("reversibility" BETWEEN 1 AND 4),
	"volume_per_month" integer CHECK ("volume_per_month" IS NULL OR "volume_per_month" >= 0),
	"automated_without_review" boolean DEFAULT false NOT NULL,
	"subject_matter" text DEFAULT 'other' NOT NULL CHECK ("subject_matter" IN ('employment','consumer_credit','other')),
	"category" text CHECK ("category" IN ('A','B','C','D')),
	"category_basis" text CHECK ("category_basis" IN ('gdpr_art22','pending_legal_review','internal_criteria','none')),
	"category_rationale" text,
	"control_model" text CHECK ("control_model" IN ('in_the_loop','sampling','mixed')),
	"tiers" jsonb,
	"double_validation" boolean DEFAULT false NOT NULL,
	"suspension_holder_id" uuid REFERENCES "public"."users"("id"),
	"technical_disable_available" text CHECK ("technical_disable_available" IN ('yes','no','unknown')),
	"min_review_seconds" jsonb,
	"min_review_source" text,
	"known_error_rate" double precision CHECK ("known_error_rate" IS NULL OR ("known_error_rate" >= 0 AND "known_error_rate" <= 1)),
	"known_error_source" text,
	"status" text DEFAULT 'draft' NOT NULL CHECK ("status" IN ('draft','in_approval','approved','rejected','needs_review','retired')),
	"step" text CHECK ("step" IN ('identify','design','conditions','approval')),
	"version" integer DEFAULT 1 NOT NULL,
	"proposer_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"designer_id" uuid REFERENCES "public"."users"("id"),
	"approved_by" uuid REFERENCES "public"."users"("id"),
	"approved_at" timestamp with time zone,
	"approval_conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"needs_review_since" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	-- A e D: solo esame di ogni caso prima dell'effetto (seconda linea dopo il server)
	CONSTRAINT "decision_points_strict_model_ck" CHECK ("category" IS NULL OR "category" IN ('B','C') OR "control_model" IS NULL OR "control_model" = 'in_the_loop'),
	-- C vietata con effetti giuridici o analoghi
	CONSTRAINT "decision_points_c_legal_ck" CHECK (NOT ("category" = 'C' AND "effect_type" = 'legal_or_similar'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "decision_points_tenant_code_uq" ON "decision_points" USING btree ("tenant_id","code");
--> statement-breakpoint
CREATE INDEX "decision_points_system_idx" ON "decision_points" USING btree ("tenant_id","system_id");
--> statement-breakpoint
CREATE TABLE "decision_point_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"decision_point_id" uuid NOT NULL REFERENCES "public"."decision_points"("id"),
	"version" integer NOT NULL,
	"approved_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"approved_at" timestamp with time zone NOT NULL,
	"decision_action" text NOT NULL,
	"snapshot" jsonb NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "decision_point_versions_uq" ON "decision_point_versions" USING btree ("decision_point_id","version");
--> statement-breakpoint
CREATE TABLE "oversight_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"decision_point_id" uuid NOT NULL REFERENCES "public"."decision_points"("id"),
	"user_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"oversight_role" text NOT NULL CHECK ("oversight_role" IN ('primary_reviewer','second_reviewer','escalation_authority')),
	"tier" text NOT NULL CHECK ("tier" IN ('all','threshold','sample','uncertainty')),
	"authority" text NOT NULL,
	"valid_from" date NOT NULL,
	"valid_until" date,
	"qualification_required" boolean NOT NULL,
	"created_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oversight_assignments_dates_ck" CHECK ("valid_until" IS NULL OR "valid_until" >= "valid_from")
);
--> statement-breakpoint
CREATE INDEX "oversight_assignments_point_idx" ON "oversight_assignments" USING btree ("tenant_id","decision_point_id");
--> statement-breakpoint
CREATE TABLE "oversight_assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"decision_point_id" uuid NOT NULL REFERENCES "public"."decision_points"("id"),
	"point_version" integer NOT NULL,
	"conditions" jsonb NOT NULL,
	"assessed_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"assessed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "oversight_assessments_point_idx" ON "oversight_assessments" USING btree ("tenant_id","decision_point_id","assessed_at");
--> statement-breakpoint
CREATE TABLE "oversight_metrics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"decision_point_id" uuid NOT NULL REFERENCES "public"."decision_points"("id"),
	"period" text NOT NULL CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	"version" integer NOT NULL CHECK ("version" >= 1),
	"total_critical" integer NOT NULL CHECK ("total_critical" >= 0),
	"reviewed" integer NOT NULL CHECK ("reviewed" >= 0),
	"auto_without_review" integer NOT NULL CHECK ("auto_without_review" >= 0),
	"deviations" integer NOT NULL CHECK ("deviations" >= 0),
	"median_review_seconds" jsonb,
	"uncertain_cases" integer CHECK ("uncertain_cases" IS NULL OR "uncertain_cases" >= 0),
	"uncertain_deviations" integer CHECK ("uncertain_deviations" IS NULL OR "uncertain_deviations" >= 0),
	"missing_or_repeated_reasons" integer CHECK ("missing_or_repeated_reasons" IS NULL OR "missing_or_repeated_reasons" >= 0),
	"source" text NOT NULL CHECK ("source" IN ('manual','csv')),
	"imported_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oversight_metrics_sum_ck" CHECK ("reviewed" + "auto_without_review" = "total_critical"),
	CONSTRAINT "oversight_metrics_deviations_ck" CHECK ("deviations" <= "reviewed")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "oversight_metrics_version_uq" ON "oversight_metrics" USING btree ("decision_point_id","period","version");
--> statement-breakpoint
CREATE TABLE "oversight_time_bases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"scope" text NOT NULL CHECK ("scope" IN ('tenant','system')),
	"system_id" uuid REFERENCES "public"."ai_systems"("id"),
	"document_id" uuid NOT NULL REFERENCES "public"."oversight_documents"("id"),
	"workers_informed_at" date NOT NULL,
	"registered_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "oversight_time_bases_scope_ck" CHECK (("scope" = 'tenant' AND "system_id" IS NULL) OR ("scope" = 'system' AND "system_id" IS NOT NULL))
);
--> statement-breakpoint
-- una sola base attiva per ambito (organizzazione, o singolo impiego)
CREATE UNIQUE INDEX "oversight_time_bases_active_uq" ON "oversight_time_bases" USING btree ("tenant_id","scope",coalesce("system_id",'00000000-0000-0000-0000-000000000000'::uuid)) WHERE "revoked_at" IS NULL;
--> statement-breakpoint

-- Storia immutabile (seconda linea dopo il server).
-- 1) Solo inserimenti: versioni approvate, valutazioni, dati mensili (le correzioni sono versioni nuove), documenti.
CREATE TRIGGER decision_point_versions_no_update BEFORE UPDATE OR DELETE ON decision_point_versions FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
CREATE TRIGGER oversight_assessments_no_update BEFORE UPDATE OR DELETE ON oversight_assessments FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
CREATE TRIGGER oversight_metrics_no_update BEFORE UPDATE OR DELETE ON oversight_metrics FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
CREATE TRIGGER oversight_documents_no_update BEFORE UPDATE OR DELETE ON oversight_documents FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
-- 2) Incarichi: si fissa solo la fine (validUntil), il resto non cambia.
CREATE OR REPLACE FUNCTION mvp2_oversight_assignment_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.decision_point_id IS DISTINCT FROM OLD.decision_point_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.oversight_role IS DISTINCT FROM OLD.oversight_role
     OR NEW.tier IS DISTINCT FROM OLD.tier OR NEW.authority IS DISTINCT FROM OLD.authority
     OR NEW.valid_from IS DISTINCT FROM OLD.valid_from OR NEW.qualification_required IS DISTINCT FROM OLD.qualification_required
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'di un incarico di sorveglianza si può cambiare solo la fine' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER oversight_assignments_immutable BEFORE UPDATE ON oversight_assignments FOR EACH ROW EXECUTE FUNCTION mvp2_oversight_assignment_immutable();
--> statement-breakpoint
-- 3) Base per i tempi: si revoca (una volta), non si riscrive.
CREATE OR REPLACE FUNCTION mvp2_oversight_basis_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.scope IS DISTINCT FROM OLD.scope OR NEW.system_id IS DISTINCT FROM OLD.system_id
     OR NEW.document_id IS DISTINCT FROM OLD.document_id OR NEW.workers_informed_at IS DISTINCT FROM OLD.workers_informed_at
     OR NEW.registered_by IS DISTINCT FROM OLD.registered_by OR NEW.registered_at IS DISTINCT FROM OLD.registered_at
     OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
    RAISE EXCEPTION 'una base per i dati sui tempi si revoca, non si modifica' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER oversight_time_bases_immutable BEFORE UPDATE ON oversight_time_bases FOR EACH ROW EXECUTE FUNCTION mvp2_oversight_basis_immutable();
--> statement-breakpoint
-- 4) Punto decisionale: codice, impiego, proponente e data di creazione non cambiano.
CREATE OR REPLACE FUNCTION mvp2_decision_point_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.system_id IS DISTINCT FROM OLD.system_id OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.proposer_id IS DISTINCT FROM OLD.proposer_id OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.version < OLD.version THEN
    RAISE EXCEPTION 'codice, impiego, proponente e versione di un punto decisionale non si riscrivono' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER decision_points_immutable BEFORE UPDATE ON decision_points FOR EACH ROW EXECUTE FUNCTION mvp2_decision_point_immutable();
--> statement-breakpoint

-- Permessi dell'utente applicativo: nessuna cancellazione; storia solo in inserimento.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON oversight_settings, decision_points, oversight_assignments, oversight_time_bases TO agh_app;
    GRANT SELECT, INSERT ON oversight_documents, decision_point_versions, oversight_assessments, oversight_metrics TO agh_app;
    REVOKE DELETE, TRUNCATE ON
      oversight_settings, decision_points, oversight_assignments, oversight_time_bases,
      oversight_documents, decision_point_versions, oversight_assessments, oversight_metrics
      FROM agh_app;
    REVOKE UPDATE ON oversight_documents, decision_point_versions, oversight_assessments, oversight_metrics FROM agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
--> statement-breakpoint

-- Row-Level Security: senza app.tenant_id impostato nessuna riga è visibile.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'oversight_settings','oversight_documents','decision_points','decision_point_versions','oversight_assignments',
    'oversight_assessments','oversight_metrics','oversight_time_bases'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;
