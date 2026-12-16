-- Verifiche indipendenti (audit-0.5.0) e Sorveglianza umana (sorv-0.3.1): correzioni della nona riprova di sicurezza.
-- T-192: i coinvolgimenti dedotti contano solo per atti propri della persona (nessuna colonna nuova: regola del server);
--        la persona interessata contesta un coinvolgimento dedotto con un'osservazione registrata (una per coinvolgimento).
-- T-193: la verifica non si annulla per la disattivazione di chi conduce: si SOSPENDE («manca chi conduce») e riprende;
--        l'annullamento è solo una decisione esplicita, motivata e registrata (chi, perché).
-- Residuo: la versione di un punto decisionale avanza solo con l'approvazione (azzererebbe i contributori).

-- ---------------------------------------------------------------- T-193: verifica sospesa
ALTER TABLE "audit_engagements" DROP CONSTRAINT IF EXISTS "audit_engagements_status_check";
--> statement-breakpoint
ALTER TABLE "audit_engagements" ADD CONSTRAINT "audit_engagements_status_check" CHECK ("status" IN ('independence','criteria','fieldwork','reporting','follow_up','closed','cancelled','suspended'));
--> statement-breakpoint
ALTER TABLE "audit_engagements" ADD COLUMN "suspended_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "audit_engagements" ADD COLUMN "suspended_from" text;
--> statement-breakpoint
ALTER TABLE "audit_engagements" ADD COLUMN "suspension_reason" text;
--> statement-breakpoint
ALTER TABLE "audit_engagements" ADD COLUMN "cancelled_by" uuid REFERENCES "public"."users"("id");
--> statement-breakpoint
ALTER TABLE "audit_engagements" ADD COLUMN "cancellation_reason" text;
--> statement-breakpoint
ALTER TABLE "audit_engagements" ADD CONSTRAINT "audit_engagements_suspended_ck" CHECK ("status" <> 'suspended' OR ("suspended_from" IS NOT NULL AND "suspended_at" IS NOT NULL));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mvp2_audit_engagement_cancel_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- un annullamento non si disfa
  IF OLD.status = 'cancelled' AND NEW.status <> 'cancelled' THEN
    RAISE EXCEPTION 'una verifica annullata non si riapre: se ne avvia un''altra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- l'annullamento è una decisione esplicita, motivata e registrata (chi e perché); mai dopo il rapporto
  IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN
    IF NEW.cancelled_by IS NULL OR length(coalesce(NEW.cancellation_reason, '')) < 20 OR OLD.report_issued_at IS NOT NULL THEN
      RAISE EXCEPTION 'una verifica si annulla solo con la decisione motivata di una persona ammessa, prima del rapporto' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF OLD.status = 'cancelled' AND (NEW.cancelled_by IS DISTINCT FROM OLD.cancelled_by OR NEW.cancellation_reason IS DISTINCT FROM OLD.cancellation_reason) THEN
    RAISE EXCEPTION 'la decisione di annullamento non si riscrive' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS audit_engagements_cancel_guard ON audit_engagements;
--> statement-breakpoint
CREATE TRIGGER audit_engagements_cancel_guard BEFORE UPDATE ON audit_engagements FOR EACH ROW EXECUTE FUNCTION mvp2_audit_engagement_cancel_guard();
--> statement-breakpoint
-- ---------------------------------------------------------------- T-192: contestazione di un coinvolgimento dedotto
CREATE TABLE "audit_involvement_contests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"system_id" uuid NOT NULL REFERENCES "public"."ai_systems"("id"),
	"user_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"conflict_key" text NOT NULL CHECK (length("conflict_key") BETWEEN 3 AND 200),
	"conflict_label" text NOT NULL,
	"note" text NOT NULL CHECK (length("note") BETWEEN 5 AND 2000),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "audit_involvement_contests_uq" ON "audit_involvement_contests" USING btree ("tenant_id","user_id","system_id","conflict_key");
--> statement-breakpoint
CREATE TRIGGER audit_involvement_contests_append_only BEFORE UPDATE OR DELETE ON audit_involvement_contests FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
ALTER TABLE audit_involvement_contests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_involvement_contests FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_involvement_contests USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- ---------------------------------------------------------------- residuo: versione del punto decisionale
CREATE OR REPLACE FUNCTION mvp2_decision_point_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.system_id IS DISTINCT FROM OLD.system_id OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.proposer_id IS DISTINCT FROM OLD.proposer_id OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.version < OLD.version OR NEW.design_round < OLD.design_round THEN
    RAISE EXCEPTION 'codice, impiego, proponente, versione e turno di progettazione di un punto decisionale non si riscrivono' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- il giro avanza di uno, e solo con il rimando alla progettazione (dal passo di approvazione al passo di progettazione)
  IF NEW.design_round IS DISTINCT FROM OLD.design_round
     AND NOT coalesce(NEW.design_round = OLD.design_round + 1 AND OLD.step IS NOT DISTINCT FROM 'approval' AND NEW.step IS NOT DISTINCT FROM 'design', false) THEN
    RAISE EXCEPTION 'il giro di progettazione avanza solo con il rimando alla progettazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- la versione avanza solo con l'approvazione (passo di approvazione → approvato), e di una sola sull'ultima approvata:
  -- (confronti a prova di NULL: un passo vuoto non apre la porta) un +1 a mano azzererebbe i contributori della versione in preparazione (si contano per versione)
  IF NEW.version IS DISTINCT FROM OLD.version
     AND NOT coalesce(OLD.step IS NOT DISTINCT FROM 'approval' AND NEW.step IS NULL AND NEW.status IS NOT DISTINCT FROM 'approved'
              AND NEW.version = coalesce((SELECT max(v.version) FROM decision_point_versions v WHERE v.decision_point_id = NEW.id), 0) + 1, false) THEN
    RAISE EXCEPTION 'la versione di un punto decisionale avanza solo con l''approvazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT ON audit_involvement_contests TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON audit_involvement_contests FROM agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
