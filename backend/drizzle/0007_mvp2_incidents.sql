CREATE TABLE "action_postponements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"action_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"rationale" text NOT NULL,
	"requested_by" uuid NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"status" text NOT NULL,
	"task_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "action_proofs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"action_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"sha256" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"filename" text NOT NULL,
	"note" text,
	"uploaded_by" uuid NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"origin_type" text NOT NULL,
	"origin_id" uuid,
	"system_id" uuid,
	"title" text NOT NULL,
	"description" text,
	"kind" text NOT NULL,
	"addresses" text,
	"addresses_ref" text,
	"decision" text DEFAULT 'action' NOT NULL,
	"is_legal_breach" boolean DEFAULT false NOT NULL,
	"owner_id" uuid NOT NULL,
	"executor_party" text DEFAULT 'internal' NOT NULL,
	"due_date" date NOT NULL,
	"original_due_date" date NOT NULL,
	"closure_criterion" text NOT NULL,
	"expected_evidence" text NOT NULL,
	"verifier_id" uuid,
	"declared_done_at" timestamp with time zone,
	"declared_done_by" uuid,
	"done_note" text,
	"observation_days" integer DEFAULT 0 NOT NULL,
	"verified_at" timestamp with time zone,
	"verified_by" uuid,
	"verification_outcome" text,
	"verification_rationale" text,
	"risk_accepted_by" uuid,
	"risk_accepted_until" date,
	"risk_acceptance_rationale" text,
	"postponements" integer DEFAULT 0 NOT NULL,
	"recurrence_of_id" uuid,
	"replaced_by_id" uuid,
	"status" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deadline_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"dedupe_key" text NOT NULL,
	"rule" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"fired_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "incident_containments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"incident_id" uuid NOT NULL,
	"level" text NOT NULL,
	"description" text NOT NULL,
	"proportionality_rationale" text NOT NULL,
	"applied_at" timestamp with time zone NOT NULL,
	"decided_by" uuid NOT NULL,
	"urgent" boolean DEFAULT false NOT NULL,
	"ratified_by" uuid,
	"ratified_at" timestamp with time zone,
	"preservation_confirmed" boolean,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"lifted_at" timestamp with time zone,
	"lift_rationale" text,
	"lift_mode" text,
	"lifted_by" uuid,
	"system_status_before" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "incident_rca_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"incident_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"content" jsonb NOT NULL,
	"submitted_by" uuid NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "incident_rcas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"incident_id" uuid NOT NULL,
	"cause_text" text DEFAULT '' NOT NULL,
	"root_causes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"detection_text" text DEFAULT '' NOT NULL,
	"detection_gaps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"late_containment_cause" text,
	"vendor_involved" boolean DEFAULT false NOT NULL,
	"vendor_note" text,
	"author_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"submitted_at" timestamp with time zone,
	"validated_at" timestamp with time zone,
	"validated_by" uuid,
	"return_reason" text,
	"return_rationale" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "incident_severity_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"incident_id" uuid NOT NULL,
	"from_severity" text NOT NULL,
	"to_severity" text NOT NULL,
	"dims_before" jsonb NOT NULL,
	"dims_after" jsonb NOT NULL,
	"rationale" text NOT NULL,
	"requested_by" uuid NOT NULL,
	"authorised_by" uuid,
	"status" text NOT NULL,
	"task_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"system_id" uuid NOT NULL,
	"workflow_instance_id" uuid,
	"title" text NOT NULL,
	"what_happened" text NOT NULL,
	"family" text,
	"detected_by" text NOT NULL,
	"reporter_id" uuid NOT NULL,
	"first_effect_at" timestamp with time zone,
	"first_effect_estimated" boolean DEFAULT false NOT NULL,
	"detected_at" timestamp with time zone NOT NULL,
	"became_aware_at" timestamp with time zone NOT NULL,
	"reported_at" timestamp with time zone NOT NULL,
	"urgency_hint" text NOT NULL,
	"classifier_id" uuid,
	"incident_manager_id" uuid,
	"harm_level" integer,
	"extent" integer,
	"reversibility" integer,
	"severity" text,
	"severity_at_triage" text,
	"serious_incident_candidate" text,
	"personal_data_breach" text,
	"breach_high_risk" text,
	"art26_5_relevant" boolean DEFAULT false NOT NULL,
	"art26_5_in_force" boolean DEFAULT false NOT NULL,
	"art26_5_in_force_from" date,
	"art26_5_risk" text,
	"vendor_involved" boolean,
	"triage_rationale" text,
	"policy_version" integer DEFAULT 0 NOT NULL,
	"triaged_at" timestamp with time zone,
	"contained_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"triage_due_at" timestamp with time zone,
	"containment_due_at" timestamp with time zone,
	"closure_due_at" timestamp with time zone,
	"cause_known" boolean DEFAULT false NOT NULL,
	"escalation_level" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"not_incident_rationale" text,
	"not_incident_proposed_by" uuid,
	"not_incident_confirmed_by" uuid,
	"closure_overdue_reason" text,
	"closure_overdue_expected_date" date,
	"closure_overdue_at" timestamp with time zone,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_obligations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"system_id" uuid NOT NULL,
	"regime" text NOT NULL,
	"requirement_code" text,
	"applicability" text NOT NULL,
	"assessment" text NOT NULL,
	"clock_start_at" timestamp with time zone NOT NULL,
	"deadline_at" timestamp with time zone,
	"deadline_kind" text,
	"recipient_suggestion" text,
	"recipient" text,
	"owner_id" uuid,
	"submitted_at" timestamp with time zone,
	"reference" text,
	"channel" text,
	"facts_established" text,
	"facts_probable" text,
	"unknowns" text,
	"explanation" text NOT NULL,
	"not_required_rationale" text,
	"proposed_by" uuid,
	"approved_by" uuid,
	"pending_task_id" uuid,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"event" text NOT NULL,
	"title" text NOT NULL,
	"body" text,
	"urgent" boolean DEFAULT false NOT NULL,
	"link_kind" text,
	"link_id" uuid,
	"dedupe_key" text,
	"delivery_status" text DEFAULT 'in_app' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "tenant_counters" (
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"year" integer NOT NULL,
	"value" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"version" integer NOT NULL,
	"content" jsonb NOT NULL,
	"status" text NOT NULL,
	"rationale" text NOT NULL,
	"proposed_by" uuid NOT NULL,
	"proposed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"approval_rationale" text,
	"effective_from" timestamp with time zone,
	"is_loosening" boolean DEFAULT false NOT NULL,
	"loosenings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"task_id" uuid
);
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "escalation" jsonb;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "escalation_level" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "subject_type" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "subject_id" uuid;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "governance_mode" text DEFAULT 'light' NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_instances" ADD COLUMN "subject_type" text;--> statement-breakpoint
ALTER TABLE "workflow_instances" ADD COLUMN "subject_id" uuid;--> statement-breakpoint
ALTER TABLE "action_postponements" ADD CONSTRAINT "action_postponements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_postponements" ADD CONSTRAINT "action_postponements_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_postponements" ADD CONSTRAINT "action_postponements_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_postponements" ADD CONSTRAINT "action_postponements_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_proofs" ADD CONSTRAINT "action_proofs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_proofs" ADD CONSTRAINT "action_proofs_action_id_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."actions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_proofs" ADD CONSTRAINT "action_proofs_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_system_id_ai_systems_id_fk" FOREIGN KEY ("system_id") REFERENCES "public"."ai_systems"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_verifier_id_users_id_fk" FOREIGN KEY ("verifier_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_declared_done_by_users_id_fk" FOREIGN KEY ("declared_done_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_verified_by_users_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_risk_accepted_by_users_id_fk" FOREIGN KEY ("risk_accepted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deadline_events" ADD CONSTRAINT "deadline_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_containments" ADD CONSTRAINT "incident_containments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_containments" ADD CONSTRAINT "incident_containments_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_containments" ADD CONSTRAINT "incident_containments_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_containments" ADD CONSTRAINT "incident_containments_ratified_by_users_id_fk" FOREIGN KEY ("ratified_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_containments" ADD CONSTRAINT "incident_containments_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_containments" ADD CONSTRAINT "incident_containments_lifted_by_users_id_fk" FOREIGN KEY ("lifted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_rca_versions" ADD CONSTRAINT "incident_rca_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_rca_versions" ADD CONSTRAINT "incident_rca_versions_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_rca_versions" ADD CONSTRAINT "incident_rca_versions_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_rcas" ADD CONSTRAINT "incident_rcas_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_rcas" ADD CONSTRAINT "incident_rcas_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_rcas" ADD CONSTRAINT "incident_rcas_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_rcas" ADD CONSTRAINT "incident_rcas_validated_by_users_id_fk" FOREIGN KEY ("validated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_severity_revisions" ADD CONSTRAINT "incident_severity_revisions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_severity_revisions" ADD CONSTRAINT "incident_severity_revisions_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_severity_revisions" ADD CONSTRAINT "incident_severity_revisions_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_severity_revisions" ADD CONSTRAINT "incident_severity_revisions_authorised_by_users_id_fk" FOREIGN KEY ("authorised_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_system_id_ai_systems_id_fk" FOREIGN KEY ("system_id") REFERENCES "public"."ai_systems"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_reporter_id_users_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_classifier_id_users_id_fk" FOREIGN KEY ("classifier_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_incident_manager_id_users_id_fk" FOREIGN KEY ("incident_manager_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_not_incident_proposed_by_users_id_fk" FOREIGN KEY ("not_incident_proposed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_not_incident_confirmed_by_users_id_fk" FOREIGN KEY ("not_incident_confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_obligations" ADD CONSTRAINT "notification_obligations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_obligations" ADD CONSTRAINT "notification_obligations_system_id_ai_systems_id_fk" FOREIGN KEY ("system_id") REFERENCES "public"."ai_systems"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_obligations" ADD CONSTRAINT "notification_obligations_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_obligations" ADD CONSTRAINT "notification_obligations_proposed_by_users_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_obligations" ADD CONSTRAINT "notification_obligations_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_counters" ADD CONSTRAINT "tenant_counters_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_policies" ADD CONSTRAINT "tenant_policies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_policies" ADD CONSTRAINT "tenant_policies_proposed_by_users_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_policies" ADD CONSTRAINT "tenant_policies_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "action_postponements_idx" ON "action_postponements" USING btree ("action_id");--> statement-breakpoint
CREATE INDEX "action_proofs_idx" ON "action_proofs" USING btree ("action_id");--> statement-breakpoint
CREATE UNIQUE INDEX "actions_tenant_code_uq" ON "actions" USING btree ("tenant_id","code");--> statement-breakpoint
CREATE INDEX "actions_origin_idx" ON "actions" USING btree ("tenant_id","origin_type","origin_id");--> statement-breakpoint
CREATE INDEX "actions_owner_idx" ON "actions" USING btree ("tenant_id","owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "deadline_events_uq" ON "deadline_events" USING btree ("tenant_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "incident_containments_idx" ON "incident_containments" USING btree ("incident_id");--> statement-breakpoint
CREATE UNIQUE INDEX "incident_rca_versions_uq" ON "incident_rca_versions" USING btree ("incident_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "incident_rcas_incident_uq" ON "incident_rcas" USING btree ("incident_id");--> statement-breakpoint
CREATE INDEX "incident_severity_revisions_idx" ON "incident_severity_revisions" USING btree ("incident_id");--> statement-breakpoint
CREATE UNIQUE INDEX "incidents_tenant_code_uq" ON "incidents" USING btree ("tenant_id","code");--> statement-breakpoint
CREATE INDEX "incidents_tenant_idx" ON "incidents" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "incidents_system_idx" ON "incidents" USING btree ("system_id");--> statement-breakpoint
CREATE INDEX "notification_obligations_subject_idx" ON "notification_obligations" USING btree ("tenant_id","subject_type","subject_id");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_obligations_regime_uq" ON "notification_obligations" USING btree ("subject_type","subject_id","regime");--> statement-breakpoint
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("tenant_id","user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_dedupe_uq" ON "notifications" USING btree ("tenant_id","user_id","dedupe_key") WHERE dedupe_key is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_counters_uq" ON "tenant_counters" USING btree ("tenant_id","kind","year");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_policies_version_uq" ON "tenant_policies" USING btree ("tenant_id","kind","version");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_policies_active_uq" ON "tenant_policies" USING btree ("tenant_id","kind") WHERE status = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_policies_pending_uq" ON "tenant_policies" USING btree ("tenant_id","kind") WHERE status = 'pending';