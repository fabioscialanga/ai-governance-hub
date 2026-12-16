-- Contratto 0.8.2: tetto giornaliero per persona (T-129) e interruttore automatico nel database (vale per tutte le
-- copie del server).
CREATE TABLE "wizard_ai_budget_user" (
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"usd" numeric(12, 6) DEFAULT '0' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wizard_ai_budget_user_pk" PRIMARY KEY ("tenant_id", "user_id", "day")
);
--> statement-breakpoint
CREATE TABLE "wizard_ai_circuit" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"open_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wizard_ai_budget_user" ADD CONSTRAINT "wizard_ai_budget_user_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_ai_circuit" ADD CONSTRAINT "wizard_ai_circuit_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_ai_settings" ADD COLUMN "max_usd_person_day" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "wizard_ai_settings" ADD COLUMN "max_calls_person_day" integer;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON wizard_ai_budget_user, wizard_ai_circuit TO agh_app;
  END IF;
END
$$;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['wizard_ai_budget_user','wizard_ai_circuit'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;
