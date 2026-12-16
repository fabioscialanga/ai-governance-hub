-- Verifiche indipendenti (audit-0.3.0) e sorveglianza (sorv-0.2.3): correzioni della settima tornata di sicurezza.
-- T-183: dichiarazione strutturata («altri legami: sì/no»), esito «da valutare», valutazione registrata di una persona
--        ammessa (sola aggiunta), coinvolgimenti registrabili e revocabili (mai cancellati), verifica annullata.
-- T-184: criteri di legge riconosciuti da una chiave stabile del server (`catalog_ref`), non rimovibili.
-- T-181: turno di progettazione del punto decisionale (rimando del custode → contributori ricalcolati da zero).
-- Osservazioni: decisioni del piano approvato protette; disattivazione dell'accesso anche su `users.active`.

-- ---------------------------------------------------------------- T-183: dichiarazioni e valutazioni
ALTER TABLE "audit_independence_declarations" ADD COLUMN "has_other_links" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
-- tabella in sola aggiunta: il trigger si sospende solo per il riallineamento qui sotto, nella stessa migrazione
ALTER TABLE "audit_independence_declarations" DISABLE TRIGGER audit_independence_declarations_append_only;
--> statement-breakpoint
-- le dichiarazioni esistenti: un testo diverso da «nessuno» vale come legame dichiarato
UPDATE "audit_independence_declarations" SET "has_other_links" = true
WHERE NOT ("other_links" ~* '^\s*(nessun[oa]?|no|none)\s*\.?\s*$');
--> statement-breakpoint
ALTER TABLE "audit_independence_declarations" DROP CONSTRAINT IF EXISTS "audit_independence_declarations_outcome_check";
--> statement-breakpoint
ALTER TABLE "audit_independence_declarations" ADD CONSTRAINT "audit_independence_declarations_outcome_check" CHECK ("outcome" IN ('independent','not_independent','to_assess'));
--> statement-breakpoint
-- le dichiarazioni esistenti con un legame dichiarato e senza conflitti trovati non restano «indipendenti» d'ufficio
UPDATE "audit_independence_declarations" SET "outcome" = 'to_assess' WHERE "has_other_links" AND "outcome" = 'independent';
--> statement-breakpoint
ALTER TABLE "audit_independence_declarations" ENABLE TRIGGER audit_independence_declarations_append_only;
--> statement-breakpoint
CREATE TABLE "audit_independence_assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"engagement_id" uuid NOT NULL REFERENCES "public"."audit_engagements"("id"),
	"declaration_id" uuid NOT NULL REFERENCES "public"."audit_independence_declarations"("id"),
	"user_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"decision" text NOT NULL CHECK ("decision" IN ('admitted','excluded')),
	"rationale" text NOT NULL,
	"safeguards" text,
	"assessed_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"assessed_by_role" text NOT NULL,
	"assessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_independence_assessments_not_self_ck" CHECK ("assessed_by" <> "user_id" OR "decision" = 'excluded'),
	CONSTRAINT "audit_independence_assessments_safeguards_ck" CHECK ("decision" = 'excluded' OR length(coalesce("safeguards", '')) >= 10)
);
--> statement-breakpoint
-- una sola valutazione per dichiarazione: la decisione non si riscrive
CREATE UNIQUE INDEX "audit_independence_assessments_uq" ON "audit_independence_assessments" USING btree ("declaration_id");
--> statement-breakpoint
CREATE TRIGGER audit_independence_assessments_append_only BEFORE UPDATE OR DELETE ON audit_independence_assessments FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
ALTER TABLE audit_independence_assessments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_independence_assessments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_independence_assessments USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- verifica annullata (chi conduce escluso per un legame dichiarato): non conta e libera la riga del piano
ALTER TABLE "audit_engagements" DROP CONSTRAINT IF EXISTS "audit_engagements_status_check";
--> statement-breakpoint
ALTER TABLE "audit_engagements" ADD CONSTRAINT "audit_engagements_status_check" CHECK ("status" IN ('independence','criteria','fieldwork','reporting','follow_up','closed','cancelled'));
--> statement-breakpoint
ALTER TABLE "audit_evidence_requests" DROP CONSTRAINT IF EXISTS "audit_evidence_requests_status_check";
--> statement-breakpoint
ALTER TABLE "audit_evidence_requests" ADD CONSTRAINT "audit_evidence_requests_status_check" CHECK ("status" IN ('open','answered','cancelled'));
--> statement-breakpoint
-- coinvolgimenti: si revocano (una volta, con la motivazione), non si cancellano né si riscrivono
ALTER TABLE "audit_involvements" ADD COLUMN "revoked_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "audit_involvements" ADD COLUMN "revoked_by" uuid REFERENCES "public"."users"("id");
--> statement-breakpoint
ALTER TABLE "audit_involvements" ADD COLUMN "revocation_reason" text;
--> statement-breakpoint
DROP TRIGGER IF EXISTS audit_involvements_append_only ON audit_involvements;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mvp2_audit_involvement_revoke_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'un coinvolgimento registrato non si cancella: si revoca' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.system_id IS DISTINCT FROM OLD.system_id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.label IS DISTINCT FROM OLD.label OR NEW.occurred_on IS DISTINCT FROM OLD.occurred_on
     OR NEW.recorded_by IS DISTINCT FROM OLD.recorded_by OR NEW.recorded_at IS DISTINCT FROM OLD.recorded_at
     OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_by IS NULL OR length(coalesce(NEW.revocation_reason, '')) < 20 THEN
    RAISE EXCEPTION 'di un coinvolgimento registrato si registra solo la revoca, una volta e motivata' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_involvements_revoke_only BEFORE UPDATE OR DELETE ON audit_involvements FOR EACH ROW EXECUTE FUNCTION mvp2_audit_involvement_revoke_only();
--> statement-breakpoint
-- ---------------------------------------------------------------- T-184: chiave stabile dei criteri
ALTER TABLE "audit_criteria" ADD COLUMN "catalog_ref" text;
--> statement-breakpoint
-- criteri esistenti dell'effettività della sorveglianza: la chiave del catalogo è la chiave del criterio
UPDATE "audit_criteria" c SET "catalog_ref" = c."key"
FROM "audit_engagements" e
WHERE e."id" = c."engagement_id" AND e."kind" = 'oversight_effectiveness' AND c."key" ~ '^OV-[0-9]+$' AND e."criteria_communicated_at" IS NULL;
--> statement-breakpoint
-- ---------------------------------------------------------------- osservazione: piano approvato protetto
CREATE OR REPLACE FUNCTION mvp2_audit_plan_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.year IS DISTINCT FROM OLD.year OR NEW.generated_by IS DISTINCT FROM OLD.generated_by
     OR NEW.generated_at IS DISTINCT FROM OLD.generated_at OR NEW.priority_policy_version IS DISTINCT FROM OLD.priority_policy_version
     OR NEW.priority_weights IS DISTINCT FROM OLD.priority_weights OR NEW.standard_days IS DISTINCT FROM OLD.standard_days THEN
    RAISE EXCEPTION 'anno, pesi e generazione di un piano delle verifiche non si riscrivono' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status IN ('approved','in_execution','closed') AND (
       NEW.status NOT IN ('approved','in_execution','closed')
       OR NEW.gap_decision IS DISTINCT FROM OLD.gap_decision OR NEW.approval_mode IS DISTINCT FROM OLD.approval_mode
       OR NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
       OR NEW.approval_rationale IS DISTINCT FROM OLD.approval_rationale OR NEW.approval_conditions IS DISTINCT FROM OLD.approval_conditions
       OR NEW.internal_days IS DISTINCT FROM OLD.internal_days OR NEW.external_days IS DISTINCT FROM OLD.external_days) THEN
    RAISE EXCEPTION 'le decisioni di un piano approvato non si riscrivono' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_plans_immutable BEFORE UPDATE ON audit_plans FOR EACH ROW EXECUTE FUNCTION mvp2_audit_plan_immutable();
--> statement-breakpoint
-- righe del piano: dopo l'approvazione ordine adottato, trimestre, tipo e verificatore non cambiano; la verifica si
-- collega (o si scollega, se annullata) soltanto; righe nuove solo nel piano in preparazione
CREATE OR REPLACE FUNCTION mvp2_audit_plan_item_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  st text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT status INTO st FROM audit_plans WHERE id = NEW.plan_id;
    IF st IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'le righe si aggiungono solo a un piano in preparazione' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.plan_id IS DISTINCT FROM OLD.plan_id OR NEW.system_id IS DISTINCT FROM OLD.system_id
     OR NEW.computed_rank IS DISTINCT FROM OLD.computed_rank OR NEW.priority_score IS DISTINCT FROM OLD.priority_score OR NEW.reasons IS DISTINCT FROM OLD.reasons
     OR NEW.klass IS DISTINCT FROM OLD.klass OR NEW.needed IS DISTINCT FROM OLD.needed THEN
    RAISE EXCEPTION 'impiego, priorità calcolata e necessità di una riga del piano non si riscrivono' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT status INTO st FROM audit_plans WHERE id = NEW.plan_id;
  IF st IN ('approved','in_execution','closed') AND (
       NEW.adopted_rank IS DISTINCT FROM OLD.adopted_rank OR NEW.override_rationale IS DISTINCT FROM OLD.override_rationale
       OR NEW.quarter IS DISTINCT FROM OLD.quarter OR NEW.verification_type IS DISTINCT FROM OLD.verification_type
       OR NEW.lead_auditor_id IS DISTINCT FROM OLD.lead_auditor_id OR NEW.lead_note IS DISTINCT FROM OLD.lead_note OR NEW.days IS DISTINCT FROM OLD.days) THEN
    RAISE EXCEPTION 'le righe di un piano approvato non si riscrivono' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS audit_plan_items_immutable ON audit_plan_items;
--> statement-breakpoint
CREATE TRIGGER audit_plan_items_immutable BEFORE INSERT OR UPDATE ON audit_plan_items FOR EACH ROW EXECUTE FUNCTION mvp2_audit_plan_item_immutable();
--> statement-breakpoint
-- ---------------------------------------------------------------- T-181: turno di progettazione
ALTER TABLE "decision_points" ADD COLUMN "design_round" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "oversight_contributions" ADD COLUMN "design_round" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mvp2_decision_point_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.system_id IS DISTINCT FROM OLD.system_id OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.proposer_id IS DISTINCT FROM OLD.proposer_id OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.version < OLD.version OR NEW.design_round < OLD.design_round THEN
    RAISE EXCEPTION 'codice, impiego, proponente, versione e turno di progettazione di un punto decisionale non si riscrivono' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- ---------------------------------------------------------------- osservazione: disattivazione dell'accesso
-- l'amministratore disattiva l'accesso e la persona: un disattivato non resta approvatore né assegnatario.
-- L'utente applicativo cambia solo la colonna `active`, e solo nel proprio tenant.
CREATE OR REPLACE FUNCTION agh_users_active_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'agh_app' AND (NEW.tenant_id IS DISTINCT FROM nullif(current_setting('app.tenant_id', true), '')::uuid
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id) THEN
    RAISE EXCEPTION 'una persona si attiva o disattiva solo nel proprio tenant' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS users_active_only ON users;
--> statement-breakpoint
CREATE TRIGGER users_active_only BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION agh_users_active_only();
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT ON audit_independence_assessments TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON audit_independence_assessments FROM agh_app;
    GRANT UPDATE (revoked_at, revoked_by, revocation_reason) ON audit_involvements TO agh_app;
    GRANT UPDATE (active) ON users TO agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
