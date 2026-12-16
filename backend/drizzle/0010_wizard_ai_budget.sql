-- Contratto 0.8.1 (T-124): prenotazione atomica dei consumi del modello nel database (non nella memoria del processo).
-- Una riga per tenant e giorno: chiamate e costo prenotati (costo peggiore prima della chiamata, poi corretto con il
-- costo reale). Il blocco dei turni della stessa sessione è una scadenza sulla riga dell'assistente.
CREATE TABLE "wizard_ai_budget" (
	"tenant_id" uuid NOT NULL,
	"day" date NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"usd" numeric(12, 6) DEFAULT '0' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wizard_ai_budget_pk" PRIMARY KEY ("tenant_id", "day")
);
--> statement-breakpoint
ALTER TABLE "wizard_ai_budget" ADD CONSTRAINT "wizard_ai_budget_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wizard_assist" ADD COLUMN "turn_lock_until" timestamp with time zone;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON wizard_ai_budget TO agh_app;
  END IF;
END
$$;
--> statement-breakpoint
ALTER TABLE wizard_ai_budget ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE wizard_ai_budget FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON wizard_ai_budget USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
