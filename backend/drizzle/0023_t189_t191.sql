-- Sorveglianza umana (sorv-0.3.0) e Verifiche indipendenti (audit-0.4.0): correzioni dell'ottava riprova di sicurezza.
-- T-190: il giro di progettazione avanza solo con la transizione legittima (rimando: approvazione → progettazione,
--        +1); i contributi restano in sola aggiunta (trigger della 0019). I giri servono solo alla storia.
-- T-189: coinvolgimenti registrati da un'altra persona nascono «proposti» e contano solo dopo la conferma di una
--        seconda persona; revoca a due persone (richiesta + conferma); osservazione della persona interessata.
-- Residui: `engagement_id` della riga di un piano approvato protetto; ricorrenze dei rilievi contate (escalation).

-- ---------------------------------------------------------------- T-190: giro di progettazione
CREATE OR REPLACE FUNCTION mvp2_decision_point_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.system_id IS DISTINCT FROM OLD.system_id OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.proposer_id IS DISTINCT FROM OLD.proposer_id OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.version < OLD.version OR NEW.design_round < OLD.design_round THEN
    RAISE EXCEPTION 'codice, impiego, proponente, versione e turno di progettazione di un punto decisionale non si riscrivono' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- il giro avanza di uno, e solo con il rimando alla progettazione (dal passo di approvazione al passo di progettazione)
  IF NEW.design_round IS DISTINCT FROM OLD.design_round
     AND NOT (NEW.design_round = OLD.design_round + 1 AND OLD.step = 'approval' AND NEW.step = 'design') THEN
    RAISE EXCEPTION 'il giro di progettazione avanza solo con il rimando alla progettazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- ---------------------------------------------------------------- T-189: coinvolgimenti a due persone
ALTER TABLE "audit_involvements" ADD COLUMN "status" text NOT NULL DEFAULT 'confirmed';
--> statement-breakpoint
ALTER TABLE "audit_involvements" ADD CONSTRAINT "audit_involvements_status_check" CHECK ("status" IN ('proposed','confirmed','rejected'));
--> statement-breakpoint
ALTER TABLE "audit_involvements" ADD COLUMN "self_declared" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "audit_involvements" ADD COLUMN "decided_by" uuid REFERENCES "public"."users"("id");
--> statement-breakpoint
ALTER TABLE "audit_involvements" ADD COLUMN "decided_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "audit_involvements" ADD COLUMN "decision_reason" text;
--> statement-breakpoint
ALTER TABLE "audit_involvements" ADD COLUMN "subject_note" text;
--> statement-breakpoint
ALTER TABLE "audit_involvements" ADD COLUMN "subject_note_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "audit_involvements" ADD COLUMN "revocation_requested_by" uuid REFERENCES "public"."users"("id");
--> statement-breakpoint
ALTER TABLE "audit_involvements" ADD COLUMN "revocation_requested_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "audit_involvements" ADD COLUMN "revocation_request_reason" text;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mvp2_audit_involvement_revoke_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'un coinvolgimento registrato non si cancella: si revoca' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- l'applicazione registra «confermato» solo la dichiarazione della persona su se stessa; il resto nasce «proposto»
    IF current_user = 'agh_app' AND NEW.status <> 'proposed' AND NOT (NEW.status = 'confirmed' AND NEW.self_declared AND NEW.recorded_by = NEW.user_id) THEN
      RAISE EXCEPTION 'un coinvolgimento registrato da un''altra persona nasce proposto' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.self_declared AND NEW.recorded_by IS DISTINCT FROM NEW.user_id THEN
      RAISE EXCEPTION 'si dichiara da sé solo un coinvolgimento proprio' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.decided_by IS NOT NULL OR NEW.revoked_at IS NOT NULL OR NEW.revocation_requested_by IS NOT NULL OR NEW.subject_note IS NOT NULL THEN
      RAISE EXCEPTION 'un coinvolgimento nuovo non porta decisioni, revoche né osservazioni' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- dati del coinvolgimento: immutabili
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.system_id IS DISTINCT FROM OLD.system_id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.label IS DISTINCT FROM OLD.label OR NEW.occurred_on IS DISTINCT FROM OLD.occurred_on
     OR NEW.recorded_by IS DISTINCT FROM OLD.recorded_by OR NEW.recorded_at IS DISTINCT FROM OLD.recorded_at OR NEW.self_declared IS DISTINCT FROM OLD.self_declared THEN
    RAISE EXCEPTION 'i dati di un coinvolgimento registrato non si riscrivono' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- conferma o rifiuto della proposta: una volta, motivati, da una persona diversa da chi propone e da chi è interessato
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
     OR NEW.decision_reason IS DISTINCT FROM OLD.decision_reason THEN
    IF OLD.status <> 'proposed' OR NEW.status NOT IN ('confirmed','rejected') OR NEW.decided_by IS NULL OR NEW.decided_at IS NULL
       OR length(coalesce(NEW.decision_reason, '')) < 10 OR NEW.decided_by = OLD.recorded_by OR NEW.decided_by = OLD.user_id THEN
      RAISE EXCEPTION 'una proposta di coinvolgimento si conferma o si respinge una volta, motivata, da una seconda persona' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  -- osservazione della persona interessata: una volta
  IF NEW.subject_note IS DISTINCT FROM OLD.subject_note OR NEW.subject_note_at IS DISTINCT FROM OLD.subject_note_at THEN
    IF OLD.subject_note IS NOT NULL OR NEW.subject_note IS NULL OR NEW.subject_note_at IS NULL THEN
      RAISE EXCEPTION 'l''osservazione sul coinvolgimento si registra una volta' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  -- richiesta di revoca: si apre (coinvolgimento confermato, non revocato, non da chi è interessato) o, respinta, torna vuota
  IF NEW.revocation_requested_by IS DISTINCT FROM OLD.revocation_requested_by OR NEW.revocation_requested_at IS DISTINCT FROM OLD.revocation_requested_at
     OR NEW.revocation_request_reason IS DISTINCT FROM OLD.revocation_request_reason THEN
    IF OLD.revocation_requested_by IS NULL THEN
      IF NEW.revocation_requested_by IS NULL OR NEW.revocation_requested_at IS NULL OR length(coalesce(NEW.revocation_request_reason, '')) < 20
         OR OLD.status <> 'confirmed' OR OLD.revoked_at IS NOT NULL OR NEW.revocation_requested_by = OLD.user_id THEN
        RAISE EXCEPTION 'la revoca di un coinvolgimento confermato si chiede una volta, motivata, mai da chi è interessato' USING ERRCODE = 'insufficient_privilege';
      END IF;
    ELSIF NEW.revocation_requested_by IS NOT NULL OR NEW.revocation_requested_at IS NOT NULL OR NEW.revocation_request_reason IS NOT NULL OR NEW.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'una richiesta di revoca si conferma (revoca) o si respinge' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  -- revoca: una volta, motivata, confermando la richiesta di un'altra persona (due persone)
  IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at OR NEW.revoked_by IS DISTINCT FROM OLD.revoked_by OR NEW.revocation_reason IS DISTINCT FROM OLD.revocation_reason THEN
    IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR NEW.revoked_by IS NULL OR length(coalesce(NEW.revocation_reason, '')) < 10
       OR OLD.revocation_requested_by IS NULL OR NEW.revocation_requested_by IS DISTINCT FROM OLD.revocation_requested_by
       OR NEW.revoked_by = OLD.revocation_requested_by OR NEW.revoked_by = OLD.user_id THEN
      RAISE EXCEPTION 'di un coinvolgimento registrato si registra solo la revoca, una volta, motivata, confermata da una seconda persona' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS audit_involvements_revoke_only ON audit_involvements;
--> statement-breakpoint
CREATE TRIGGER audit_involvements_revoke_only BEFORE INSERT OR UPDATE OR DELETE ON audit_involvements FOR EACH ROW EXECUTE FUNCTION mvp2_audit_involvement_revoke_only();
--> statement-breakpoint
-- ---------------------------------------------------------------- residuo: verifica collegata alla riga di un piano approvato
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
  -- la verifica di una riga di un piano approvato: si collega (riga libera, verifica nata da questa riga e non annullata)
  -- o si scollega (solo se la verifica collegata è annullata); mai riscritta né azzerata a piacere
  IF st IN ('approved','in_execution','closed') AND NEW.engagement_id IS DISTINCT FROM OLD.engagement_id THEN
    IF NEW.engagement_id IS NOT NULL THEN
      IF OLD.engagement_id IS NOT NULL OR NOT EXISTS (
           SELECT 1 FROM audit_engagements e WHERE e.id = NEW.engagement_id AND e.tenant_id = NEW.tenant_id AND e.plan_item_id = NEW.id AND e.status <> 'cancelled') THEN
        RAISE EXCEPTION 'alla riga di un piano approvato si collega solo una verifica nata da quella riga' USING ERRCODE = 'insufficient_privilege';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM audit_engagements e WHERE e.id = OLD.engagement_id AND e.tenant_id = NEW.tenant_id AND e.status = 'cancelled') THEN
      RAISE EXCEPTION 'la verifica della riga di un piano approvato si scollega solo se è annullata' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- ---------------------------------------------------------------- T-183 (seguito): escludere chi non ha dichiarato
-- un membro in conflitto nel registro si esclude anche prima della sua dichiarazione (solo esclusione, una volta)
ALTER TABLE "audit_independence_assessments" ALTER COLUMN "declaration_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "audit_independence_assessments" ADD CONSTRAINT "audit_independence_assessments_undeclared_ck" CHECK ("declaration_id" IS NOT NULL OR "decision" = 'excluded');
--> statement-breakpoint
CREATE UNIQUE INDEX "audit_independence_assessments_undeclared_uq" ON "audit_independence_assessments" USING btree ("engagement_id","user_id") WHERE "declaration_id" IS NULL;
--> statement-breakpoint
-- T-189: una verifica annullata non occupa la verifica anticipata (che torna «da fare» e si può riavviare)
DROP INDEX IF EXISTS "audit_engagements_origin_ref_uq";
--> statement-breakpoint
CREATE UNIQUE INDEX "audit_engagements_origin_ref_uq" ON "audit_engagements" USING btree ("tenant_id","origin_ref") WHERE "origin_ref" IS NOT NULL AND "status" <> 'cancelled';
--> statement-breakpoint
-- ---------------------------------------------------------------- residuo: ricorrenze dei rilievi
ALTER TABLE "audit_findings" ADD COLUMN "recurrence_count" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "audit_findings" ADD COLUMN "recurrence_escalated_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "audit_findings" SET "recurrence_count" = 1 WHERE "recurrent" AND "recurrence_count" = 0;
--> statement-breakpoint
-- il conteggio delle ricorrenze cresce di uno alla volta e non torna indietro; l'escalation si registra una volta
CREATE OR REPLACE FUNCTION audit_finding_recurrence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.recurrence_count IS DISTINCT FROM OLD.recurrence_count AND NEW.recurrence_count <> OLD.recurrence_count + 1 THEN
    RAISE EXCEPTION 'le ricorrenze di un rilievo crescono di una alla volta e non si azzerano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.recurrence_escalated_at IS NOT NULL AND NEW.recurrence_escalated_at IS DISTINCT FROM OLD.recurrence_escalated_at THEN
    RAISE EXCEPTION 'l''escalation delle ricorrenze di un rilievo non si riscrive' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS audit_findings_recurrence_guard ON audit_findings;
--> statement-breakpoint
CREATE TRIGGER audit_findings_recurrence_guard BEFORE UPDATE ON audit_findings FOR EACH ROW EXECUTE FUNCTION audit_finding_recurrence_guard();
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT UPDATE (status, decided_by, decided_at, decision_reason, subject_note, subject_note_at, revocation_requested_by, revocation_requested_at, revocation_request_reason) ON audit_involvements TO agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
