-- Presidio «Verifiche indipendenti» (audit-0.2.0, docs/contratto-api-verifiche.md).
-- Piano annuale con le sue righe (il perimetro non si restringe: niente DELETE), verifiche a sei passi, squadra e
-- dichiarazioni d'indipendenza in sola aggiunta (con l'auto-check congelato), criteri bloccati dopo la comunicazione,
-- esiti e documenti in sola aggiunta, richieste di prove, rilievi (1:1 con un'azione del registro all'emissione),
-- coinvolgimenti registrati che il resto del registro non contiene. Tutte le tabelle con RLS per tenant.

CREATE TABLE "audit_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"year" integer NOT NULL CHECK ("year" BETWEEN 2020 AND 2100),
	"status" text NOT NULL CHECK ("status" IN ('draft','proposed','approved','in_execution','closed')),
	"generated_at" timestamp with time zone NOT NULL,
	"generated_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"priority_policy_version" integer NOT NULL,
	"priority_weights" jsonb NOT NULL,
	"standard_days" jsonb NOT NULL,
	"internal_days" integer CHECK ("internal_days" IS NULL OR "internal_days" BETWEEN 0 AND 2000),
	"external_days" integer CHECK ("external_days" IS NULL OR "external_days" BETWEEN 0 AND 2000),
	"gap_decision" text CHECK ("gap_decision" IS NULL OR "gap_decision" IN ('full','partial','risk_assumed')),
	"approval_mode" text CHECK ("approval_mode" IS NULL OR "approval_mode" IN ('board','caio_reduced_independence')),
	"approved_by" uuid REFERENCES "public"."users"("id"),
	"approved_at" timestamp with time zone,
	"approval_rationale" text,
	"approval_conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"propose_task_id" uuid,
	"approval_task_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "audit_plans_tenant_year_uq" ON "audit_plans" USING btree ("tenant_id","year");
--> statement-breakpoint
CREATE TABLE "audit_plan_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"plan_id" uuid NOT NULL REFERENCES "public"."audit_plans"("id"),
	"system_id" uuid NOT NULL REFERENCES "public"."ai_systems"("id"),
	"klass" text NOT NULL CHECK ("klass" IN ('high','medium','low')),
	"days" integer NOT NULL CHECK ("days" BETWEEN 0 AND 365),
	"priority_score" integer NOT NULL,
	"reasons" jsonb NOT NULL,
	"computed_rank" integer NOT NULL CHECK ("computed_rank" >= 1),
	"adopted_rank" integer NOT NULL CHECK ("adopted_rank" >= 1),
	"override_rationale" text,
	"quarter" text CHECK ("quarter" IS NULL OR "quarter" IN ('q1','q2','q3','q4')),
	"verification_type" text NOT NULL CHECK ("verification_type" IN ('first_party','second_party','third_party')),
	"lead_auditor_id" uuid REFERENCES "public"."users"("id"),
	"lead_note" text,
	"needed" boolean NOT NULL,
	"needed_reason" text,
	"engagement_id" uuid
);
--> statement-breakpoint
CREATE UNIQUE INDEX "audit_plan_items_plan_system_uq" ON "audit_plan_items" USING btree ("plan_id","system_id");
--> statement-breakpoint
CREATE INDEX "audit_plan_items_tenant_idx" ON "audit_plan_items" USING btree ("tenant_id","plan_id");
--> statement-breakpoint
CREATE TABLE "audit_engagements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"code" text NOT NULL,
	"plan_id" uuid REFERENCES "public"."audit_plans"("id"),
	"plan_item_id" uuid REFERENCES "public"."audit_plan_items"("id"),
	"system_id" uuid NOT NULL REFERENCES "public"."ai_systems"("id"),
	"kind" text NOT NULL CHECK ("kind" IN ('standard','oversight_effectiveness')),
	"origin" text NOT NULL CHECK ("origin" IN ('plan','oversight_alarm','request','incident')),
	"origin_ref" uuid,
	"lead_auditor_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"verification_type" text NOT NULL CHECK ("verification_type" IN ('first_party','second_party','third_party')),
	"window_from" date NOT NULL,
	"window_to" date NOT NULL,
	"criteria_communicated_at" timestamp with time zone,
	"sample" jsonb,
	"effectiveness_judgement" text CHECK ("effectiveness_judgement" IS NULL OR "effectiveness_judgement" IN ('effective','effective_with_findings','not_effective')),
	"conclusions" text,
	"limitations" text,
	"report_issued_at" timestamp with time zone,
	"status" text NOT NULL CHECK ("status" IN ('independence','criteria','fieldwork','reporting','follow_up','closed')),
	"step_task_id" uuid,
	"closed_at" timestamp with time zone,
	"created_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "audit_engagements_window_ck" CHECK ("window_to" >= "window_from")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "audit_engagements_tenant_code_uq" ON "audit_engagements" USING btree ("tenant_id","code");
--> statement-breakpoint
CREATE UNIQUE INDEX "audit_engagements_origin_ref_uq" ON "audit_engagements" USING btree ("tenant_id","origin_ref") WHERE "origin_ref" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "audit_engagements_plan_item_uq" ON "audit_engagements" USING btree ("plan_item_id") WHERE "plan_item_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "audit_engagements_system_idx" ON "audit_engagements" USING btree ("tenant_id","system_id");
--> statement-breakpoint
CREATE TABLE "audit_engagement_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"engagement_id" uuid NOT NULL REFERENCES "public"."audit_engagements"("id"),
	"user_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"role" text NOT NULL CHECK ("role" IN ('lead','member')),
	"added_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"added_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "audit_engagement_members_uq" ON "audit_engagement_members" USING btree ("engagement_id","user_id");
--> statement-breakpoint
CREATE TABLE "audit_independence_declarations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"engagement_id" uuid NOT NULL REFERENCES "public"."audit_engagements"("id"),
	"user_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"other_links" text NOT NULL,
	"competence" text NOT NULL CHECK ("competence" IN ('adequate','to_integrate')),
	"competence_note" text,
	"data_access_title" text NOT NULL CHECK ("data_access_title" IN ('internal_designation','external_processor_appointment')),
	"data_access_reference" text NOT NULL,
	"data_access_dated_at" date NOT NULL,
	"auto_check" jsonb NOT NULL,
	"outcome" text NOT NULL CHECK ("outcome" IN ('independent','not_independent')),
	"declared_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "audit_independence_declarations_uq" ON "audit_independence_declarations" USING btree ("engagement_id","user_id");
--> statement-breakpoint
CREATE TABLE "audit_criteria" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"engagement_id" uuid NOT NULL REFERENCES "public"."audit_engagements"("id"),
	"key" text NOT NULL,
	"description" text NOT NULL,
	"expected_evidence" text NOT NULL,
	"mandatory" boolean DEFAULT false NOT NULL,
	"legal" boolean DEFAULT false NOT NULL,
	"position" integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "audit_criteria_uq" ON "audit_criteria" USING btree ("engagement_id","key");
--> statement-breakpoint
CREATE TABLE "audit_criterion_outcomes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"engagement_id" uuid NOT NULL REFERENCES "public"."audit_engagements"("id"),
	"criterion_key" text NOT NULL,
	"outcome" text NOT NULL CHECK ("outcome" IN ('met','not_met','not_assessable')),
	"evidence_document_ids" jsonb NOT NULL,
	"note" text NOT NULL,
	"assessed_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"assessed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "audit_criterion_outcomes_idx" ON "audit_criterion_outcomes" USING btree ("tenant_id","engagement_id","criterion_key","assessed_at");
--> statement-breakpoint
CREATE TABLE "audit_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"engagement_id" uuid NOT NULL REFERENCES "public"."audit_engagements"("id"),
	"title" text NOT NULL,
	"filename" text NOT NULL,
	"storage_key" text NOT NULL,
	"sha256" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"request_id" uuid,
	"uploaded_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "audit_documents_idx" ON "audit_documents" USING btree ("tenant_id","engagement_id");
--> statement-breakpoint
CREATE TABLE "audit_evidence_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"engagement_id" uuid NOT NULL REFERENCES "public"."audit_engagements"("id"),
	"title" text NOT NULL,
	"due_date" date NOT NULL,
	"note" text,
	"assignee_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"task_id" uuid,
	"status" text NOT NULL CHECK ("status" IN ('open','answered')),
	"created_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "audit_evidence_requests_idx" ON "audit_evidence_requests" USING btree ("tenant_id","engagement_id");
--> statement-breakpoint
CREATE TABLE "audit_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"engagement_id" uuid NOT NULL REFERENCES "public"."audit_engagements"("id"),
	"criterion_key" text NOT NULL,
	"title" text NOT NULL,
	"fact" text NOT NULL,
	"evidence_document_ids" jsonb NOT NULL,
	"grade" text NOT NULL CHECK ("grade" IN ('major_nc','nc','observation','improvement')),
	"proposed_closure_criterion" text NOT NULL,
	"is_legal_breach" boolean DEFAULT false NOT NULL,
	"recurrent" boolean DEFAULT false NOT NULL,
	"state" text NOT NULL CHECK ("state" IN ('draft','issued','withdrawn')),
	"decision_due_date" date,
	"decision_kind" text CHECK ("decision_kind" IS NULL OR "decision_kind" IN ('action','risk_acceptance','not_pertinent')),
	"decision_by" uuid REFERENCES "public"."users"("id"),
	"decision_at" timestamp with time zone,
	"decision_rationale" text,
	"decision_until" date,
	"pertinence" jsonb,
	"decision_task_id" uuid,
	"escalated_at" timestamp with time zone,
	"created_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"issued_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "audit_findings_idx" ON "audit_findings" USING btree ("tenant_id","engagement_id");
--> statement-breakpoint
CREATE TABLE "audit_involvements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"system_id" uuid NOT NULL REFERENCES "public"."ai_systems"("id"),
	"user_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"kind" text NOT NULL CHECK ("kind" IN ('system_owner','oversight_designer_or_assessor','approver','oversight_reviewer','action_owner','risk_assessor','classification_proposer_or_assessor')),
	"label" text NOT NULL,
	"occurred_on" date NOT NULL,
	"recorded_by" uuid REFERENCES "public"."users"("id"),
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "audit_involvements_idx" ON "audit_involvements" USING btree ("tenant_id","system_id","user_id");
--> statement-breakpoint
-- Sorveglianza umana: esito della verifica indipendente sul punto (V.7)
ALTER TABLE "decision_points" ADD COLUMN "effectiveness_checked_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "decision_points" ADD COLUMN "effectiveness_outcome" text CHECK ("effectiveness_outcome" IS NULL OR "effectiveness_outcome" IN ('effective','effective_with_findings','not_effective'));
--> statement-breakpoint
ALTER TABLE "decision_points" ADD COLUMN "effectiveness_engagement_id" uuid;
--> statement-breakpoint
-- Sola aggiunta: squadra, dichiarazioni (auto-check congelato), esiti, documenti, coinvolgimenti
CREATE TRIGGER audit_engagement_members_append_only BEFORE UPDATE OR DELETE ON audit_engagement_members FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
CREATE TRIGGER audit_independence_declarations_append_only BEFORE UPDATE OR DELETE ON audit_independence_declarations FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
CREATE TRIGGER audit_criterion_outcomes_append_only BEFORE UPDATE OR DELETE ON audit_criterion_outcomes FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
CREATE TRIGGER audit_documents_append_only BEFORE UPDATE OR DELETE ON audit_documents FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
CREATE TRIGGER audit_involvements_append_only BEFORE UPDATE OR DELETE ON audit_involvements FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
-- Criteri: dopo la comunicazione non si aggiungono, non si tolgono e non si riscrivono
CREATE OR REPLACE FUNCTION mvp2_audit_criteria_locked() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  eid uuid;
  communicated timestamptz;
BEGIN
  eid := CASE WHEN TG_OP = 'DELETE' THEN OLD.engagement_id ELSE NEW.engagement_id END;
  SELECT criteria_communicated_at INTO communicated FROM audit_engagements WHERE id = eid;
  IF communicated IS NOT NULL THEN
    RAISE EXCEPTION 'i criteri di una verifica non cambiano dopo la comunicazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_criteria_locked BEFORE INSERT OR UPDATE OR DELETE ON audit_criteria FOR EACH ROW EXECUTE FUNCTION mvp2_audit_criteria_locked();
--> statement-breakpoint
-- Verifica: codice, impiego, tipo, origine e rapporto emesso non si riscrivono; la comunicazione dei criteri non si annulla
CREATE OR REPLACE FUNCTION mvp2_audit_engagement_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.code IS DISTINCT FROM OLD.code OR NEW.system_id IS DISTINCT FROM OLD.system_id
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.origin IS DISTINCT FROM OLD.origin OR NEW.origin_ref IS DISTINCT FROM OLD.origin_ref
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (OLD.criteria_communicated_at IS NOT NULL AND NEW.criteria_communicated_at IS DISTINCT FROM OLD.criteria_communicated_at)
     OR (OLD.report_issued_at IS NOT NULL AND (NEW.report_issued_at IS DISTINCT FROM OLD.report_issued_at OR NEW.conclusions IS DISTINCT FROM OLD.conclusions
         OR NEW.limitations IS DISTINCT FROM OLD.limitations OR NEW.effectiveness_judgement IS DISTINCT FROM OLD.effectiveness_judgement)) THEN
    RAISE EXCEPTION 'codice, impiego, origine, criteri comunicati e rapporto emesso di una verifica non si riscrivono' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_engagements_immutable BEFORE UPDATE ON audit_engagements FOR EACH ROW EXECUTE FUNCTION mvp2_audit_engagement_immutable();
--> statement-breakpoint
-- Rilievo emesso: fatto, prove, criterio, grado e criterio di chiusura proposto non si riscrivono; non torna bozza
CREATE OR REPLACE FUNCTION mvp2_audit_finding_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.engagement_id IS DISTINCT FROM OLD.engagement_id OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'un rilievo non cambia verifica né autore' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.state <> 'draft' AND (NEW.state = 'draft' OR NEW.criterion_key IS DISTINCT FROM OLD.criterion_key OR NEW.title IS DISTINCT FROM OLD.title
     OR NEW.fact IS DISTINCT FROM OLD.fact OR NEW.evidence_document_ids IS DISTINCT FROM OLD.evidence_document_ids OR NEW.grade IS DISTINCT FROM OLD.grade
     OR NEW.proposed_closure_criterion IS DISTINCT FROM OLD.proposed_closure_criterion OR NEW.is_legal_breach IS DISTINCT FROM OLD.is_legal_breach) THEN
    RAISE EXCEPTION 'un rilievo emesso non si riscrive: si decide' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_findings_immutable BEFORE UPDATE ON audit_findings FOR EACH ROW EXECUTE FUNCTION mvp2_audit_finding_immutable();
--> statement-breakpoint
-- Righe del piano: sistema, rango calcolato, punteggio e motivi (calcolati con i pesi fissati) non si riscrivono
CREATE OR REPLACE FUNCTION mvp2_audit_plan_item_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.plan_id IS DISTINCT FROM OLD.plan_id OR NEW.system_id IS DISTINCT FROM OLD.system_id
     OR NEW.computed_rank IS DISTINCT FROM OLD.computed_rank OR NEW.priority_score IS DISTINCT FROM OLD.priority_score OR NEW.reasons IS DISTINCT FROM OLD.reasons
     OR NEW.klass IS DISTINCT FROM OLD.klass OR NEW.needed IS DISTINCT FROM OLD.needed THEN
    RAISE EXCEPTION 'impiego, priorità calcolata e necessità di una riga del piano non si riscrivono' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_plan_items_immutable BEFORE UPDATE ON audit_plan_items FOR EACH ROW EXECUTE FUNCTION mvp2_audit_plan_item_immutable();
--> statement-breakpoint
-- Registro azioni: un rilievo nasce «da decidere» con una scadenza provvisoria (il termine della decisione); la
-- scadenza originale si fissa UNA volta, alla decisione (passaggio awaiting_decision → open). Il resto non cambia.
CREATE OR REPLACE FUNCTION mvp2_action_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code OR NEW.closure_criterion IS DISTINCT FROM OLD.closure_criterion
     OR NEW.origin_type IS DISTINCT FROM OLD.origin_type
     OR NEW.origin_id IS DISTINCT FROM OLD.origin_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR (NEW.original_due_date IS DISTINCT FROM OLD.original_due_date
         AND NOT (OLD.origin_type = 'audit_finding' AND OLD.status = 'awaiting_decision' AND NEW.status = 'open')) THEN
    RAISE EXCEPTION 'codice, origine, scadenza originale e criterio di chiusura di un''azione non si modificano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON audit_plans, audit_plan_items, audit_engagements, audit_evidence_requests, audit_findings TO agh_app;
    REVOKE DELETE, TRUNCATE ON audit_plans, audit_plan_items, audit_engagements, audit_evidence_requests, audit_findings FROM agh_app;
    GRANT SELECT, INSERT ON audit_engagement_members, audit_independence_declarations, audit_criterion_outcomes, audit_documents, audit_involvements TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON audit_engagement_members, audit_independence_declarations, audit_criterion_outcomes, audit_documents, audit_involvements FROM agh_app;
    -- i criteri si sostituiscono in blocco finché non sono comunicati (poi il trigger li blocca)
    GRANT SELECT, INSERT, UPDATE, DELETE ON audit_criteria TO agh_app;
    REVOKE TRUNCATE ON audit_criteria FROM agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
--> statement-breakpoint
ALTER TABLE audit_plans ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_plans FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_plans USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE audit_plan_items ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_plan_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_plan_items USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE audit_engagements ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_engagements FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_engagements USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE audit_engagement_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_engagement_members FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_engagement_members USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE audit_independence_declarations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_independence_declarations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_independence_declarations USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE audit_criteria ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_criteria FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_criteria USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE audit_criterion_outcomes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_criterion_outcomes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_criterion_outcomes USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE audit_documents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_documents FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_documents USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE audit_evidence_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_evidence_requests FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_evidence_requests USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE audit_findings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_findings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_findings USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE audit_involvements ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_involvements FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_involvements USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
