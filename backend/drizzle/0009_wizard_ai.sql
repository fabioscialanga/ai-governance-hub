-- Wizard con il modello (contratto 0.8.0): stato dell'assistente per sessione, registro tecnico delle chiamate
-- (senza contenuti) e impostazioni del tenant (acceso/spento, tetti). Tutto per tenant, con RLS come le altre tabelle.
CREATE TABLE "wizard_assist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"reason" text,
	"history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"messages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"proposals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"signals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"card_links" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_turn" jsonb,
	"analyzed_story_sha256" text,
	"calls" integer DEFAULT 0 NOT NULL,
	"usd" numeric(12, 6) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wizard_ai_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"session_id" uuid,
	"user_id" uuid,
	"purpose" text NOT NULL,
	"model_requested" text NOT NULL,
	"model_served" text,
	"outcome" text NOT NULL,
	"stop_reason" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"usd" numeric(12, 6) DEFAULT '0' NOT NULL,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"provider_request_id" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wizard_ai_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"max_usd_session" numeric(10, 2),
	"max_calls_session" integer,
	"max_usd_day" numeric(10, 2),
	"max_calls_day" integer,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wizard_assist" ADD CONSTRAINT "wizard_assist_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_assist" ADD CONSTRAINT "wizard_assist_session_id_wizard_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."wizard_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_ai_calls" ADD CONSTRAINT "wizard_ai_calls_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_ai_settings" ADD CONSTRAINT "wizard_ai_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "wizard_assist_session_uq" ON "wizard_assist" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "wizard_assist_tenant_idx" ON "wizard_assist" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "wizard_ai_calls_tenant_at_idx" ON "wizard_ai_calls" USING btree ("tenant_id","at");--> statement-breakpoint
CREATE INDEX "wizard_ai_calls_session_idx" ON "wizard_ai_calls" USING btree ("session_id");--> statement-breakpoint
-- Permessi: il registro delle chiamate è in sola aggiunta (nessun UPDATE/DELETE per l'utente applicativo)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON wizard_assist, wizard_ai_settings TO agh_app;
    GRANT SELECT, INSERT ON wizard_ai_calls TO agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['wizard_assist','wizard_ai_calls','wizard_ai_settings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t);
  END LOOP;
END
$$;
