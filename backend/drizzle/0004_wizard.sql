CREATE TABLE "wizard_facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"use_case" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb,
	"status" text NOT NULL,
	"asked_by" text NOT NULL,
	"rule" text,
	"turn" integer NOT NULL,
	"recorded_by" uuid,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wizard_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"use_case" text NOT NULL,
	"system_id" uuid,
	"task_id" uuid,
	"proposal" jsonb NOT NULL,
	"classification" jsonb NOT NULL,
	"declaration_id" uuid,
	"bank_version" text NOT NULL,
	"rules_version" text NOT NULL,
	"catalog_version" text NOT NULL,
	"story_reads" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"outcome" text DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_rationale" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wizard_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"system_id" uuid,
	"author_id" uuid NOT NULL,
	"mode" text DEFAULT 'guidata' NOT NULL,
	"status" text DEFAULT 'in_corso' NOT NULL,
	"title" text,
	"story" text,
	"story_updated_at" timestamp with time zone,
	"bank_version" text NOT NULL,
	"rules_version" text NOT NULL,
	"catalog_version" text NOT NULL,
	"use_cases" jsonb NOT NULL,
	"answers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"turn" integer DEFAULT 0 NOT NULL,
	"returned_card" jsonb,
	"submitted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wizard_facts" ADD CONSTRAINT "wizard_facts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_facts" ADD CONSTRAINT "wizard_facts_session_id_wizard_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."wizard_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_facts" ADD CONSTRAINT "wizard_facts_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_reviews" ADD CONSTRAINT "wizard_reviews_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_reviews" ADD CONSTRAINT "wizard_reviews_session_id_wizard_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."wizard_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_reviews" ADD CONSTRAINT "wizard_reviews_system_id_ai_systems_id_fk" FOREIGN KEY ("system_id") REFERENCES "public"."ai_systems"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_reviews" ADD CONSTRAINT "wizard_reviews_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_reviews" ADD CONSTRAINT "wizard_reviews_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_sessions" ADD CONSTRAINT "wizard_sessions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_sessions" ADD CONSTRAINT "wizard_sessions_system_id_ai_systems_id_fk" FOREIGN KEY ("system_id") REFERENCES "public"."ai_systems"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_sessions" ADD CONSTRAINT "wizard_sessions_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "wizard_facts_uq" ON "wizard_facts" USING btree ("session_id","use_case","key");--> statement-breakpoint
CREATE INDEX "wizard_facts_tenant_idx" ON "wizard_facts" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "wizard_reviews_session_idx" ON "wizard_reviews" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "wizard_reviews_tenant_idx" ON "wizard_reviews" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "wizard_sessions_tenant_idx" ON "wizard_sessions" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "wizard_sessions_author_idx" ON "wizard_sessions" USING btree ("tenant_id","author_id");--> statement-breakpoint
-- Permessi dell'utente applicativo e Row-Level Security sulle tabelle del Wizard (come 0001_security.sql).
-- Nessuna DELETE: le sessioni, i fatti e gli esami si conservano (i fatti si riscrivono come fotografia della sessione).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON wizard_sessions, wizard_reviews TO agh_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON wizard_facts TO agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['wizard_sessions','wizard_facts','wizard_reviews'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;
