-- MVP 2, tappa 2: presidio Fornitori (docs/analisi/09-mvp2/03-fornitori.md).
-- Migrazione ADDITIVA: crea solo tabelle nuove e aggiunge una colonna facoltativa ad `applications`.
-- Nessun dato esistente viene modificato o cancellato. I fornitori NON si creano qui in automatico: la piattaforma li
-- propone dai valori di `applications.vendor_name` e `ai_systems.provider_name` (GET /vendors/suggestions) e una persona
-- li conferma (scelta prudente: il responsabile del rapporto e la criticità li decide una persona).
CREATE TABLE "vendors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"name" text NOT NULL,
	"legal_name" text,
	"vat_code" text,
	"country" text,
	"kind" text NOT NULL CHECK ("kind" IN ('model_provider','saas_vendor','integrator','cloud','other')),
	"criticality" text NOT NULL CHECK ("criticality" IN ('high','medium','low')),
	"criticality_proposed" text NOT NULL CHECK ("criticality_proposed" IN ('high','medium','low')),
	"criticality_rationale" text,
	"relationship_owner_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"status" text DEFAULT 'active' NOT NULL CHECK ("status" IN ('candidate','active','exiting','exited','rejected')),
	"note" text,
	"created_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "vendors_tenant_name_uq" ON "vendors" USING btree ("tenant_id", lower("name"));
--> statement-breakpoint
CREATE TABLE "vendor_system_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"system_id" uuid NOT NULL REFERENCES "public"."ai_systems"("id"),
	"vendor_id" uuid NOT NULL REFERENCES "public"."vendors"("id"),
	"role" text NOT NULL CHECK ("role" IN ('solution_provider','model_provider','hosting','integrator')),
	"solution_name" text NOT NULL,
	"solution_version" text NOT NULL,
	"valid_from" date NOT NULL,
	"valid_until" date,
	"rationale" text NOT NULL,
	"created_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_system_links_valid_uq" ON "vendor_system_links" USING btree ("tenant_id","system_id","vendor_id","role") WHERE "valid_until" IS NULL;
--> statement-breakpoint
CREATE INDEX "vendor_system_links_vendor_idx" ON "vendor_system_links" USING btree ("tenant_id","vendor_id");
--> statement-breakpoint
CREATE TABLE "vendor_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"vendor_id" uuid NOT NULL REFERENCES "public"."vendors"("id"),
	"purpose" text NOT NULL CHECK ("purpose" IN ('assessment','contract','dpa','sla','dispute','renewal','exit','event','other')),
	"owner_id" uuid,
	"kind" text NOT NULL CHECK ("kind" IN ('document','management_system_certification','vendor_report','own_measurement','test_report','contract','dpa','letter','other')),
	"provenance" text NOT NULL CHECK ("provenance" IN ('own','vendor','mixed','third_party')),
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
CREATE INDEX "vendor_documents_vendor_idx" ON "vendor_documents" USING btree ("tenant_id","vendor_id");
--> statement-breakpoint
CREATE TABLE "vendor_assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"vendor_id" uuid NOT NULL REFERENCES "public"."vendors"("id"),
	"system_id" uuid NOT NULL REFERENCES "public"."ai_systems"("id"),
	"solution_name" text NOT NULL,
	"solution_version" text NOT NULL,
	"phase" text NOT NULL CHECK ("phase" IN ('initial','new_use','periodic','renewal')),
	"affects_persons" boolean NOT NULL,
	"high_risk" boolean NOT NULL,
	"high_risk_in_force" boolean DEFAULT false NOT NULL,
	"personal_data" boolean NOT NULL,
	"produces_third_party_content" boolean DEFAULT false NOT NULL,
	"vendor_extra_eu" boolean DEFAULT false NOT NULL,
	"model_is_gpai" boolean DEFAULT false NOT NULL,
	"questionnaire_version" text NOT NULL,
	"dimension_results" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"own_test" jsonb,
	"verifiability_level" text CHECK ("verifiability_level" IN ('direct','third_party_by_vendor','third_party_by_us','questionnaire_and_own_tests','none')),
	"outcome" text CHECK ("outcome" IN ('fit','fit_with_conditions','fit_for_limited_uses','not_fit')),
	"allowed_uses" text,
	"assessor_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"decision_id" uuid,
	"decided_at" timestamp with time zone,
	"valid_until" date,
	"status" text DEFAULT 'draft' NOT NULL CHECK ("status" IN ('draft','in_review','decided','superseded')),
	"workflow_instance_id" uuid,
	"created_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_assessments_open_uq" ON "vendor_assessments" USING btree ("tenant_id","vendor_id","system_id") WHERE "status" IN ('draft','in_review');
--> statement-breakpoint
CREATE INDEX "vendor_assessments_vendor_idx" ON "vendor_assessments" USING btree ("tenant_id","vendor_id");
--> statement-breakpoint
CREATE TABLE "vendor_assessment_answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"assessment_id" uuid NOT NULL REFERENCES "public"."vendor_assessments"("id"),
	"question_key" text NOT NULL,
	"answer" text NOT NULL CHECK ("answer" IN ('yes','partial','no','not_applicable','no_answer')),
	"evidence_document_id" uuid REFERENCES "public"."vendor_documents"("id"),
	"reliability" text NOT NULL CHECK ("reliability" IN ('A','B','C','D')),
	"reliability_proposed" text NOT NULL CHECK ("reliability_proposed" IN ('A','B','C','D')),
	"reliability_rationale" text,
	"legally_due" boolean NOT NULL,
	"note" text,
	"answered_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"answered_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_assessment_answers_uq" ON "vendor_assessment_answers" USING btree ("assessment_id","question_key");
--> statement-breakpoint
CREATE TABLE "vendor_opinions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"subject_type" text NOT NULL CHECK ("subject_type" IN ('vendor_assessment','contract')),
	"subject_id" uuid NOT NULL,
	"role" text NOT NULL CHECK ("role" IN ('security','compliance','system_owner')),
	"is_dpo" boolean DEFAULT false NOT NULL,
	"system_id" uuid REFERENCES "public"."ai_systems"("id"),
	"outcome" text NOT NULL CHECK ("outcome" IN ('favourable','favourable_with_notes','unfavourable')),
	"text" text NOT NULL,
	"author_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "vendor_opinions_subject_idx" ON "vendor_opinions" USING btree ("tenant_id","subject_type","subject_id");
--> statement-breakpoint
CREATE TABLE "vendor_contracts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"vendor_id" uuid NOT NULL REFERENCES "public"."vendors"("id"),
	"title" text NOT NULL,
	"reference" text,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"notice_deadline" date,
	"auto_renew" boolean NOT NULL,
	"renewal_reference_date" date NOT NULL,
	"renewal_prep_start" date NOT NULL,
	"renewal_prep_due" date NOT NULL,
	"document_id" uuid REFERENCES "public"."vendor_documents"("id"),
	"status" text DEFAULT 'active' NOT NULL CHECK ("status" IN ('draft','active','renewed','terminated')),
	"renewal_workflow_id" uuid,
	"renewal_proposal" jsonb,
	"created_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "vendor_contracts_dates_ck" CHECK ("end_date" >= "start_date")
);
--> statement-breakpoint
CREATE INDEX "vendor_contracts_vendor_idx" ON "vendor_contracts" USING btree ("tenant_id","vendor_id");
--> statement-breakpoint
CREATE TABLE "vendor_contract_clauses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"contract_id" uuid NOT NULL REFERENCES "public"."vendor_contracts"("id"),
	"family" text NOT NULL CHECK ("family" IN ('change_notice','audit_rights','security_incident_notice','service_levels','exit','documentation_cooperation','liability_insurance')),
	"present" text NOT NULL CHECK ("present" IN ('yes','partial','no','unknown')),
	"numeric_terms" jsonb,
	"article_ref" text,
	"enforceable" boolean NOT NULL,
	"enforceable_proposed" boolean NOT NULL,
	"enforceable_rationale" text,
	"last_exercised_at" date,
	"note" text,
	"updated_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_contract_clauses_uq" ON "vendor_contract_clauses" USING btree ("contract_id","family");
--> statement-breakpoint
CREATE TABLE "vendor_dpas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"contract_id" uuid NOT NULL REFERENCES "public"."vendor_contracts"("id"),
	"signed_at" date NOT NULL,
	"document_id" uuid NOT NULL REFERENCES "public"."vendor_documents"("id"),
	"art28_items" jsonb NOT NULL,
	"no_training_on_our_data" text NOT NULL CHECK ("no_training_on_our_data" IN ('yes','no','unknown')),
	"breach_notice_hours" integer,
	"subprocessor_notice_days" integer,
	"objection_right" boolean,
	"transfers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_dpas_contract_uq" ON "vendor_dpas" USING btree ("contract_id");
--> statement-breakpoint
CREATE TABLE "vendor_dpa_subprocessors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"dpa_id" uuid NOT NULL REFERENCES "public"."vendor_dpas"("id"),
	"name" text NOT NULL,
	"service" text NOT NULL,
	"country" text NOT NULL,
	"notified_at" date,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE INDEX "vendor_dpa_subprocessors_idx" ON "vendor_dpa_subprocessors" USING btree ("dpa_id");
--> statement-breakpoint
CREATE TABLE "vendor_slas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"contract_id" uuid NOT NULL REFERENCES "public"."vendor_contracts"("id"),
	"system_id" uuid REFERENCES "public"."ai_systems"("id"),
	"family" text NOT NULL CHECK ("family" IN ('technical','outcome_quality','contractual_obligation')),
	"metric" text NOT NULL,
	"definition" text,
	"threshold" jsonb,
	"method" text,
	"source_type" text NOT NULL CHECK ("source_type" IN ('vendor_only','own','mixed')),
	"window" text CHECK ("window" IN ('day','week','month','quarter','event')),
	"exclusions" jsonb,
	"consequence" text,
	"contest_deadline_days" integer,
	"decadence_days" integer,
	"usable" boolean NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "vendor_slas_contract_idx" ON "vendor_slas" USING btree ("tenant_id","contract_id");
--> statement-breakpoint
CREATE TABLE "vendor_sla_measurements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"sla_id" uuid NOT NULL REFERENCES "public"."vendor_slas"("id"),
	"period" text NOT NULL,
	"vendor_value" numeric(14, 4),
	"own_value" numeric(14, 4),
	"measured_at" timestamp with time zone NOT NULL,
	"source_note" text NOT NULL,
	"exclusions_applied" jsonb,
	"breach" boolean NOT NULL,
	"breach_basis" text NOT NULL CHECK ("breach_basis" IN ('own','vendor_declared')),
	"deviation" numeric(14, 4),
	"reconciled" boolean NOT NULL,
	"contest_due_date" date,
	"dispute_id" uuid,
	"recorded_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_sla_measurements_uq" ON "vendor_sla_measurements" USING btree ("sla_id","period");
--> statement-breakpoint
CREATE TABLE "vendor_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"vendor_id" uuid NOT NULL REFERENCES "public"."vendors"("id"),
	"system_id" uuid REFERENCES "public"."ai_systems"("id"),
	"occurred_at" timestamp with time zone NOT NULL,
	"duration_minutes" integer,
	"what" text NOT NULL,
	"affected" text,
	"became_aware_at" timestamp with time zone NOT NULL,
	"sla_id" uuid REFERENCES "public"."vendor_slas"("id"),
	"clause_family" text,
	"personal_data_involved" text CHECK ("personal_data_involved" IN ('yes','no','unknown')),
	"change_without_notice" boolean NOT NULL,
	"promoted_incident_id" uuid,
	"relevant_change_workflow_id" uuid,
	"contest_due_date" date,
	"follow_up" text CHECK ("follow_up" IN ('dispute','reconciliation','none')),
	"follow_up_rationale" text,
	"reported_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "vendor_events_vendor_idx" ON "vendor_events" USING btree ("tenant_id","vendor_id");
--> statement-breakpoint
CREATE TABLE "vendor_disputes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"code" text NOT NULL,
	"vendor_id" uuid NOT NULL REFERENCES "public"."vendors"("id"),
	"contract_id" uuid NOT NULL REFERENCES "public"."vendor_contracts"("id"),
	"sla_measurement_id" uuid REFERENCES "public"."vendor_sla_measurements"("id"),
	"vendor_event_id" uuid REFERENCES "public"."vendor_events"("id"),
	"fact" text,
	"evidence_document_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"clause_ref" text,
	"effect" text,
	"requests" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"request_due_date" date,
	"penalty_amount" numeric(14, 2),
	"contest_deadline" date NOT NULL,
	"sent_at" timestamp with time zone,
	"sent_channel" text,
	"sent_late" boolean DEFAULT false NOT NULL,
	"vendor_reply_at" timestamp with time zone,
	"vendor_reply_summary" text,
	"vendor_reply_document_id" uuid REFERENCES "public"."vendor_documents"("id"),
	"penalty_decision" text CHECK ("penalty_decision" IN ('applied','waived','not_provided')),
	"penalty_rationale" text,
	"penalty_waiver_status" text CHECK ("penalty_waiver_status" IN ('pending','approved','rejected')),
	"penalty_waiver_task_id" uuid,
	"penalty_waiver_requested_by" uuid REFERENCES "public"."users"("id"),
	"penalty_decided_by" uuid REFERENCES "public"."users"("id"),
	"outcome_note" text,
	"status" text DEFAULT 'draft' NOT NULL CHECK ("status" IN ('draft','sent','replied','remedy_decided','closed','escalated')),
	"workflow_instance_id" uuid,
	"created_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "vendor_disputes_origin_ck" CHECK ("sla_measurement_id" IS NOT NULL OR "vendor_event_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_disputes_tenant_code_uq" ON "vendor_disputes" USING btree ("tenant_id","code");
--> statement-breakpoint
CREATE INDEX "vendor_disputes_vendor_idx" ON "vendor_disputes" USING btree ("tenant_id","vendor_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_disputes_measurement_uq" ON "vendor_disputes" USING btree ("sla_measurement_id") WHERE "sla_measurement_id" IS NOT NULL AND "status" <> 'closed';
--> statement-breakpoint
CREATE TABLE "vendor_remediation_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"dispute_id" uuid NOT NULL REFERENCES "public"."vendor_disputes"("id"),
	"opened_at" timestamp with time zone NOT NULL,
	"final_due_date" date NOT NULL,
	"current_due_date" date NOT NULL,
	"max_extensions" integer NOT NULL CHECK ("max_extensions" >= 0 AND "max_extensions" <= 5),
	"escalation_on_exhaust" text NOT NULL CHECK ("escalation_on_exhaust" IN ('caio','board')),
	"extensions_used" integer DEFAULT 0 NOT NULL,
	"vendor_contact" text NOT NULL,
	"internal_referent_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"escalated_at" timestamp with time zone,
	"escalation_task_id" uuid,
	"closed_at" timestamp with time zone,
	"created_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_remediation_plans_dispute_uq" ON "vendor_remediation_plans" USING btree ("dispute_id");
--> statement-breakpoint
CREATE TABLE "vendor_plan_extensions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"plan_id" uuid NOT NULL REFERENCES "public"."vendor_remediation_plans"("id"),
	"action_id" uuid REFERENCES "public"."actions"("id"),
	"from_date" date NOT NULL,
	"new_due_date" date NOT NULL,
	"rationale" text NOT NULL,
	"granted_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendor_exit_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"vendor_id" uuid NOT NULL REFERENCES "public"."vendors"("id"),
	"exit_cost" integer NOT NULL CHECK ("exit_cost" BETWEEN 1 AND 4),
	"alternatives_factor" integer NOT NULL CHECK ("alternatives_factor" BETWEEN 1 AND 4),
	"portability" integer NOT NULL CHECK ("portability" BETWEEN 1 AND 4),
	"portability_declared" integer NOT NULL CHECK ("portability_declared" BETWEEN 1 AND 4),
	"integration_specificity" integer NOT NULL CHECK ("integration_specificity" BETWEEN 1 AND 4),
	"rationales" jsonb NOT NULL,
	"last_export_test_at" date,
	"alternatives" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"exit_cost_estimate" numeric(14, 2),
	"reviewed_at" date NOT NULL,
	"reviewed_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_exit_plans_vendor_uq" ON "vendor_exit_plans" USING btree ("vendor_id");
--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN IF NOT EXISTS "vendor_id" uuid REFERENCES "public"."vendors"("id");
--> statement-breakpoint

-- Regole difese anche nel database (seconda linea dopo il server).
-- 1) Documenti, pareri e proroghe: solo inserimenti (prove con impronta SHA-256, mai sovrascritte).
CREATE TRIGGER vendor_documents_no_update BEFORE UPDATE OR DELETE ON vendor_documents FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
CREATE TRIGGER vendor_opinions_no_update BEFORE UPDATE OR DELETE ON vendor_opinions FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
CREATE TRIGGER vendor_plan_extensions_no_update BEFORE UPDATE OR DELETE ON vendor_plan_extensions FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
-- 2) Piano di rientro: termine finale, proroghe massime e livello di escalation bloccati all'apertura (PLAN_TERMS_LOCKED).
CREATE OR REPLACE FUNCTION mvp2_vendor_plan_locked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.final_due_date IS DISTINCT FROM OLD.final_due_date OR NEW.max_extensions IS DISTINCT FROM OLD.max_extensions
     OR NEW.escalation_on_exhaust IS DISTINCT FROM OLD.escalation_on_exhaust OR NEW.dispute_id IS DISTINCT FROM OLD.dispute_id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.opened_at IS DISTINCT FROM OLD.opened_at
     OR NEW.extensions_used < OLD.extensions_used OR NEW.extensions_used > NEW.max_extensions THEN
    RAISE EXCEPTION 'termine finale, proroghe massime ed escalation del piano di rientro sono bloccati all''apertura' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER vendor_remediation_plans_locked BEFORE UPDATE ON vendor_remediation_plans FOR EACH ROW EXECUTE FUNCTION mvp2_vendor_plan_locked();
--> statement-breakpoint
-- 3) Misure: i valori e la violazione calcolata non si riscrivono (si può solo collegarle a una contestazione).
CREATE OR REPLACE FUNCTION mvp2_vendor_measurement_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.sla_id IS DISTINCT FROM OLD.sla_id OR NEW.period IS DISTINCT FROM OLD.period OR NEW.vendor_value IS DISTINCT FROM OLD.vendor_value
     OR NEW.own_value IS DISTINCT FROM OLD.own_value OR NEW.measured_at IS DISTINCT FROM OLD.measured_at OR NEW.breach IS DISTINCT FROM OLD.breach
     OR NEW.contest_due_date IS DISTINCT FROM OLD.contest_due_date OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'una misura registrata non si modifica' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER vendor_sla_measurements_immutable BEFORE UPDATE ON vendor_sla_measurements FOR EACH ROW EXECUTE FUNCTION mvp2_vendor_measurement_immutable();
--> statement-breakpoint
-- 4) Contestazione: termine, codice e invio registrato non si riscrivono.
CREATE OR REPLACE FUNCTION mvp2_vendor_dispute_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
     OR NEW.contest_deadline IS DISTINCT FROM OLD.contest_deadline
     OR (OLD.sent_at IS NOT NULL AND (NEW.sent_at IS DISTINCT FROM OLD.sent_at OR NEW.sent_late IS DISTINCT FROM OLD.sent_late OR NEW.sent_channel IS DISTINCT FROM OLD.sent_channel)) THEN
    RAISE EXCEPTION 'codice, termine di contestazione e invio registrato non si modificano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER vendor_disputes_immutable BEFORE UPDATE ON vendor_disputes FOR EACH ROW EXECUTE FUNCTION mvp2_vendor_dispute_immutable();
--> statement-breakpoint
-- 5) Prova su nostri casi: dopo il congelamento i criteri e l'istante del congelamento non cambiano.
CREATE OR REPLACE FUNCTION mvp2_vendor_criteria_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.own_test IS NOT NULL AND OLD.own_test->>'criteriaFrozenAt' IS NOT NULL
     AND (NEW.own_test IS NULL OR NEW.own_test->'criteria' IS DISTINCT FROM OLD.own_test->'criteria'
          OR NEW.own_test->>'criteriaFrozenAt' IS DISTINCT FROM OLD.own_test->>'criteriaFrozenAt') THEN
    RAISE EXCEPTION 'i criteri della prova sono già fissati' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER vendor_assessments_criteria_frozen BEFORE UPDATE ON vendor_assessments FOR EACH ROW EXECUTE FUNCTION mvp2_vendor_criteria_frozen();
--> statement-breakpoint

-- Permessi dell'utente applicativo: nessuna cancellazione.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON
      vendors, vendor_system_links, vendor_assessments, vendor_assessment_answers, vendor_contracts, vendor_contract_clauses,
      vendor_dpas, vendor_dpa_subprocessors, vendor_slas, vendor_sla_measurements, vendor_events, vendor_disputes,
      vendor_remediation_plans, vendor_exit_plans
      TO agh_app;
    GRANT SELECT, INSERT ON vendor_documents, vendor_opinions, vendor_plan_extensions TO agh_app;
    REVOKE DELETE, TRUNCATE ON
      vendors, vendor_system_links, vendor_assessments, vendor_assessment_answers, vendor_contracts, vendor_contract_clauses,
      vendor_dpas, vendor_dpa_subprocessors, vendor_slas, vendor_sla_measurements, vendor_events, vendor_disputes,
      vendor_remediation_plans, vendor_exit_plans, vendor_documents, vendor_opinions, vendor_plan_extensions
      FROM agh_app;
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
    'vendors','vendor_system_links','vendor_documents','vendor_assessments','vendor_assessment_answers','vendor_opinions',
    'vendor_contracts','vendor_contract_clauses','vendor_dpas','vendor_dpa_subprocessors','vendor_slas','vendor_sla_measurements',
    'vendor_events','vendor_disputes','vendor_remediation_plans','vendor_plan_extensions','vendor_exit_plans'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;
