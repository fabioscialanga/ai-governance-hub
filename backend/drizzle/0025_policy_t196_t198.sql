-- Rimedio strutturale della decima riprova di sicurezza (audit-0.6.0, sorv-0.3.2, auth-0.1.7).
-- Rete di sicurezza del database per il punto unico di decisione (`src/domain/policy.ts`):
-- * `can_assign(tenant, persona, dovere, origine)`: un auditor non riceve doveri operativi né decisionali sugli impieghi e
--   verifica solo le azioni nate da un rilievo (o conduce la verifica anticipata della sorveglianza) — SoD-AUD-6.
--   Applicata da trigger su ogni colonna che assegna un dovere (solo all'inserimento o quando la colonna cambia).
-- * T-198: invito alla squadra della verifica (accetta / rifiuta / tolto con motivazione), sole transizioni ammesse.
-- * T-197: passaggi di mano delle attività tolte a chi è disattivato (restituzione alla riattivazione).
-- * Residui: la versione del punto decisionale avanza solo con un'approvazione registrata; l'annullamento di una
--   verifica lo decide solo una persona ammessa (CAIO non in conflitto, altrimenti il vertice).

-- ---------------------------------------------------------------- can_assign
CREATE OR REPLACE FUNCTION can_assign(p_tenant uuid, p_user uuid, p_duty text, p_origin text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT p_user IS NULL
      OR p_duty NOT IN ('operational', 'verification', 'decision')
      OR NOT EXISTS (SELECT 1 FROM users u WHERE u.tenant_id = p_tenant AND u.id = p_user AND u.role = 'auditor')
      OR p_origin IS NOT DISTINCT FROM 'early_verification'
      OR (p_duty = 'verification' AND p_origin IS NOT DISTINCT FROM 'audit_finding');
$$;
--> statement-breakpoint
-- TG_ARGV[0] = colonna, TG_ARGV[1] = dovere. Per le azioni l'origine si legge dalla riga stessa.
CREATE OR REPLACE FUNCTION mvp2_can_assign_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  col text := TG_ARGV[0];
  duty text := TG_ARGV[1];
  who uuid := (to_jsonb(NEW) ->> col)::uuid;
  origin text := NULL;
BEGIN
  IF who IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(OLD) ->> col) IS NOT DISTINCT FROM (to_jsonb(NEW) ->> col) THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'actions' THEN
    origin := CASE
      WHEN (to_jsonb(NEW) ->> 'origin_type') = 'audit_finding' THEN 'audit_finding'
      WHEN (to_jsonb(NEW) ->> 'origin_type') = 'oversight' AND (to_jsonb(NEW) ->> 'title') LIKE 'Verifica anticipata%' THEN 'early_verification'
      ELSE NULL END;
  END IF;
  IF NOT can_assign(NEW.tenant_id, who, duty, origin) THEN
    RAISE EXCEPTION 'SoD-AUD-6: un auditor non riceve questo incarico (%.%, dovere %)', TG_TABLE_NAME, col, duty USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER actions_owner_can_assign BEFORE INSERT OR UPDATE OF owner_id ON actions FOR EACH ROW EXECUTE FUNCTION mvp2_can_assign_guard('owner_id', 'operational');
--> statement-breakpoint
CREATE TRIGGER actions_verifier_can_assign BEFORE INSERT OR UPDATE OF verifier_id ON actions FOR EACH ROW EXECUTE FUNCTION mvp2_can_assign_guard('verifier_id', 'verification');
--> statement-breakpoint
CREATE TRIGGER ai_systems_owner_can_assign BEFORE INSERT OR UPDATE OF owner_id ON ai_systems FOR EACH ROW EXECUTE FUNCTION mvp2_can_assign_guard('owner_id', 'operational');
--> statement-breakpoint
CREATE TRIGGER oversight_assignments_can_assign BEFORE INSERT OR UPDATE OF user_id ON oversight_assignments FOR EACH ROW EXECUTE FUNCTION mvp2_can_assign_guard('user_id', 'operational');
--> statement-breakpoint
CREATE TRIGGER decision_points_holder_can_assign BEFORE INSERT OR UPDATE OF suspension_holder_id ON decision_points FOR EACH ROW EXECUTE FUNCTION mvp2_can_assign_guard('suspension_holder_id', 'operational');
--> statement-breakpoint
CREATE TRIGGER incidents_manager_can_assign BEFORE INSERT OR UPDATE OF incident_manager_id ON incidents FOR EACH ROW EXECUTE FUNCTION mvp2_can_assign_guard('incident_manager_id', 'operational');
--> statement-breakpoint
CREATE TRIGGER notification_obligations_owner_can_assign BEFORE INSERT OR UPDATE OF owner_id ON notification_obligations FOR EACH ROW EXECUTE FUNCTION mvp2_can_assign_guard('owner_id', 'operational');
--> statement-breakpoint
CREATE TRIGGER vendors_owner_can_assign BEFORE INSERT OR UPDATE OF relationship_owner_id ON vendors FOR EACH ROW EXECUTE FUNCTION mvp2_can_assign_guard('relationship_owner_id', 'operational');
--> statement-breakpoint
CREATE TRIGGER vendor_plans_referent_can_assign BEFORE INSERT OR UPDATE OF internal_referent_id ON vendor_remediation_plans FOR EACH ROW EXECUTE FUNCTION mvp2_can_assign_guard('internal_referent_id', 'operational');
--> statement-breakpoint
CREATE TRIGGER vendor_assessments_assessor_can_assign BEFORE INSERT OR UPDATE OF assessor_id ON vendor_assessments FOR EACH ROW EXECUTE FUNCTION mvp2_can_assign_guard('assessor_id', 'operational');
--> statement-breakpoint
CREATE TRIGGER audit_evidence_requests_assignee_can_assign BEFORE INSERT OR UPDATE OF assignee_id ON audit_evidence_requests FOR EACH ROW EXECUTE FUNCTION mvp2_can_assign_guard('assignee_id', 'operational');
--> statement-breakpoint

-- ---------------------------------------------------------------- chi può annullare una verifica (e togliere dalla squadra)
-- Replica `engagementCancellersOf` (SoD-AUD-8/9): un CAIO attivo non parte verificata dell'impiego, mai stato in squadra,
-- che non conduce; se nessun CAIO è ammesso, un membro del vertice nelle stesse condizioni.
CREATE OR REPLACE FUNCTION audit_can_cancel(p_tenant uuid, p_eng uuid, p_user uuid) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE
  e record;
  parties uuid[];
  owner_ok uuid;
  open_or_planned boolean;
  admitted_caio boolean;
  r record;
BEGIN
  IF p_user IS NULL THEN RETURN false; END IF;
  SELECT * INTO e FROM audit_engagements WHERE tenant_id = p_tenant AND id = p_eng;
  IF NOT FOUND THEN RETURN false; END IF;
  -- parti verificate: responsabile; chi decide sui rilievi (se c'è una verifica aperta o pianificata); responsabili delle
  -- azioni aperte nate dai rilievi; chi deve rispondere a richieste di prove aperte
  SELECT array_remove(array_agg(DISTINCT x), NULL) INTO parties FROM (
    SELECT s.owner_id AS x FROM ai_systems s WHERE s.tenant_id = p_tenant AND s.id = e.system_id
    UNION ALL
    SELECT a.owner_id FROM audit_engagements g
      JOIN audit_findings f ON f.tenant_id = g.tenant_id AND f.engagement_id = g.id
      JOIN actions a ON a.tenant_id = f.tenant_id AND a.id = f.id
      WHERE g.tenant_id = p_tenant AND g.system_id = e.system_id AND g.status NOT IN ('closed', 'cancelled')
        AND a.status IN ('awaiting_decision', 'open', 'declared_done', 'under_review')
    UNION ALL
    SELECT q.assignee_id FROM audit_engagements g
      JOIN audit_evidence_requests q ON q.tenant_id = g.tenant_id AND q.engagement_id = g.id
      WHERE g.tenant_id = p_tenant AND g.system_id = e.system_id AND g.status NOT IN ('closed', 'cancelled') AND q.status = 'open'
  ) t;
  open_or_planned := EXISTS (SELECT 1 FROM audit_engagements g WHERE g.tenant_id = p_tenant AND g.system_id = e.system_id AND g.status NOT IN ('closed', 'cancelled'))
    OR EXISTS (SELECT 1 FROM audit_plan_items i JOIN audit_plans p ON p.tenant_id = i.tenant_id AND p.id = i.plan_id
               WHERE i.tenant_id = p_tenant AND i.system_id = e.system_id AND i.engagement_id IS NULL AND p.status <> 'closed');
  IF open_or_planned THEN
    SELECT u.id INTO owner_ok FROM ai_systems s JOIN users u ON u.tenant_id = s.tenant_id AND u.id = s.owner_id
      WHERE s.tenant_id = p_tenant AND s.id = e.system_id AND u.active AND u.role NOT IN ('auditor', 'board');
    IF owner_ok IS NULL THEN
      SELECT u.id INTO owner_ok FROM users u WHERE u.tenant_id = p_tenant AND u.active AND u.role = 'caio' ORDER BY u.name, u.id LIMIT 1;
    END IF;
    IF owner_ok IS NOT NULL THEN parties := parties || owner_ok; END IF;
  END IF;
  -- governa: i CAIO ammessi; se nessuno, il vertice ammesso
  admitted_caio := EXISTS (
    SELECT 1 FROM users u WHERE u.tenant_id = p_tenant AND u.active AND u.role = 'caio'
      AND NOT (u.id = ANY (coalesce(parties, '{}'))) AND u.id <> e.lead_auditor_id
      AND NOT EXISTS (SELECT 1 FROM audit_engagement_members m WHERE m.tenant_id = p_tenant AND m.engagement_id = e.id AND m.user_id = u.id));
  SELECT u.id, u.role, u.active INTO r FROM users u WHERE u.tenant_id = p_tenant AND u.id = p_user;
  IF NOT FOUND OR NOT r.active THEN RETURN false; END IF;
  IF r.role::text <> (CASE WHEN admitted_caio THEN 'caio' ELSE 'board' END) THEN RETURN false; END IF;
  IF p_user = ANY (coalesce(parties, '{}')) OR p_user = e.lead_auditor_id THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM audit_engagement_members m WHERE m.tenant_id = p_tenant AND m.engagement_id = e.id AND m.user_id = p_user) THEN RETURN false; END IF;
  RETURN true;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mvp2_audit_engagement_cancel_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- un annullamento non si disfa
  IF OLD.status = 'cancelled' AND NEW.status <> 'cancelled' THEN
    RAISE EXCEPTION 'una verifica annullata non si riapre: se ne avvia un''altra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- l'annullamento è una decisione esplicita, motivata e registrata (chi e perché); mai dopo il rapporto;
  -- audit-0.6.0: e chi annulla deve essere ammesso (non basta che il campo sia pieno)
  IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN
    IF NEW.cancelled_by IS NULL OR length(coalesce(NEW.cancellation_reason, '')) < 20 OR OLD.report_issued_at IS NOT NULL THEN
      RAISE EXCEPTION 'una verifica si annulla solo con la decisione motivata di una persona ammessa, prima del rapporto' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT audit_can_cancel(NEW.tenant_id, NEW.id, NEW.cancelled_by) THEN
      RAISE EXCEPTION 'SoD-AUD-8: chi annulla la verifica non è ammesso (CAIO non in conflitto, altrimenti il vertice)' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF OLD.status = 'cancelled' AND (NEW.cancelled_by IS DISTINCT FROM OLD.cancelled_by OR NEW.cancellation_reason IS DISTINCT FROM OLD.cancellation_reason) THEN
    RAISE EXCEPTION 'la decisione di annullamento non si riscrive' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------- T-198: invito alla squadra
ALTER TABLE "audit_engagement_members" ADD COLUMN "acceptance" text DEFAULT 'accepted' NOT NULL;
--> statement-breakpoint
ALTER TABLE "audit_engagement_members" ADD CONSTRAINT "audit_engagement_members_acceptance_check" CHECK ("acceptance" IN ('pending','accepted','declined','removed'));
--> statement-breakpoint
ALTER TABLE "audit_engagement_members" ADD COLUMN "responded_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "audit_engagement_members" ADD COLUMN "response_note" text;
--> statement-breakpoint
ALTER TABLE "audit_engagement_members" ADD COLUMN "removed_by" uuid REFERENCES "public"."users"("id");
--> statement-breakpoint
ALTER TABLE "audit_engagement_members" ADD COLUMN "removed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "audit_engagement_members" ADD COLUMN "removal_reason" text;
--> statement-breakpoint
ALTER TABLE "audit_engagement_members" ADD CONSTRAINT "audit_engagement_members_removed_ck" CHECK ("acceptance" <> 'removed' OR ("removed_by" IS NOT NULL AND "removed_at" IS NOT NULL AND length(coalesce("removal_reason", '')) >= 20));
--> statement-breakpoint
-- la riga resta (storia): si cambiano solo la risposta all'invito e la rimozione, con le sole transizioni ammesse
CREATE OR REPLACE FUNCTION mvp2_audit_member_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'audit_engagement_members: la squadra resta nella storia, non si cancella' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.engagement_id IS DISTINCT FROM OLD.engagement_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.role IS DISTINCT FROM OLD.role OR NEW.added_by IS DISTINCT FROM OLD.added_by
     OR NEW.added_at IS DISTINCT FROM OLD.added_at THEN
    RAISE EXCEPTION 'audit_engagement_members: chi è in squadra, con quale ruolo, chi l''ha aggiunto e quando non si riscrivono' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.acceptance IS DISTINCT FROM OLD.acceptance
     AND NOT ((OLD.acceptance = 'pending' AND NEW.acceptance IN ('accepted', 'declined', 'removed')) OR (OLD.acceptance = 'accepted' AND NEW.acceptance = 'removed')) THEN
    RAISE EXCEPTION 'audit_engagement_members: transizione dell''invito non ammessa (% → %)', OLD.acceptance, NEW.acceptance USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.acceptance IN ('declined', 'removed') AND (NEW.removed_by IS DISTINCT FROM OLD.removed_by OR NEW.removal_reason IS DISTINCT FROM OLD.removal_reason
     OR NEW.removed_at IS DISTINCT FROM OLD.removed_at OR NEW.response_note IS DISTINCT FROM OLD.response_note OR NEW.responded_at IS DISTINCT FROM OLD.responded_at) THEN
    RAISE EXCEPTION 'audit_engagement_members: una risposta o una rimozione non si riscrive' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- SoD-AUD-9: toglie dalla squadra solo chi è ammesso (le stesse persone che possono annullare)
  IF NEW.acceptance = 'removed' AND OLD.acceptance <> 'removed' AND NOT audit_can_cancel(NEW.tenant_id, NEW.engagement_id, NEW.removed_by) THEN
    RAISE EXCEPTION 'SoD-AUD-9: chi toglie dalla squadra non è ammesso (CAIO non in conflitto, altrimenti il vertice)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS audit_engagement_members_append_only ON audit_engagement_members;
--> statement-breakpoint
CREATE TRIGGER audit_engagement_members_guard BEFORE UPDATE OR DELETE ON audit_engagement_members FOR EACH ROW EXECUTE FUNCTION mvp2_audit_member_guard();
--> statement-breakpoint

-- ---------------------------------------------------------------- T-197: passaggi di mano
CREATE TABLE "task_handoffs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"task_id" uuid NOT NULL REFERENCES "public"."tasks"("id"),
	"module" text NOT NULL,
	"category" text NOT NULL,
	"from_user_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"to_user_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"subject_ref" uuid,
	"reason" text DEFAULT 'deactivation' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL CHECK ("status" IN ('open','returned','kept')),
	"resolved_at" timestamp with time zone,
	"resolution_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CHECK ("from_user_id" <> "to_user_id")
);
--> statement-breakpoint
CREATE INDEX "task_handoffs_from_idx" ON "task_handoffs" USING btree ("tenant_id","from_user_id","status");
--> statement-breakpoint
ALTER TABLE task_handoffs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE task_handoffs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON task_handoffs USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint

-- ---------------------------------------------------------------- residuo: versione del punto decisionale
CREATE OR REPLACE FUNCTION mvp2_decision_point_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.system_id IS DISTINCT FROM OLD.system_id OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.proposer_id IS DISTINCT FROM OLD.proposer_id OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.version < OLD.version OR NEW.design_round < OLD.design_round THEN
    RAISE EXCEPTION 'codice, impiego, proponente, versione e turno di progettazione di un punto decisionale non si riscrivono' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.design_round IS DISTINCT FROM OLD.design_round
     AND NOT coalesce(NEW.design_round = OLD.design_round + 1 AND OLD.step IS NOT DISTINCT FROM 'approval' AND NEW.step IS NOT DISTINCT FROM 'design', false) THEN
    RAISE EXCEPTION 'il giro di progettazione avanza solo con il rimando alla progettazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- la versione avanza solo con l'approvazione (passo di approvazione → approvato), di una sola sull'ultima approvata, e
  -- (audit-0.6.0) solo se c'è un'approvazione registrata: un'attività di approvazione di questo punto chiusa con
  -- «approva» (o «approva con condizioni») da chi risulta approvatore, dopo l'ultima versione approvata, e mai da chi
  -- ha progettato. Due UPDATE a mano (prima il passo, poi la versione) non bastano più.
  IF NEW.version IS DISTINCT FROM OLD.version THEN
    IF NOT coalesce(OLD.step IS NOT DISTINCT FROM 'approval' AND NEW.step IS NULL AND NEW.status IS NOT DISTINCT FROM 'approved'
              AND NEW.version = coalesce((SELECT max(v.version) FROM decision_point_versions v WHERE v.decision_point_id = NEW.id), 0) + 1, false) THEN
      RAISE EXCEPTION 'la versione di un punto decisionale avanza solo con l''approvazione' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.approved_by IS NULL OR NEW.approved_by IS NOT DISTINCT FROM NEW.designer_id
       OR NOT EXISTS (
         SELECT 1 FROM tasks t
         WHERE t.tenant_id = NEW.tenant_id AND t.subject_id = NEW.id AND t.category = 'oversight_approval' AND t.status = 'done'
           AND t.outcome IN ('approve', 'approve_with_conditions') AND t.completed_by = NEW.approved_by
           AND t.completed_at > coalesce((SELECT max(v.approved_at) FROM decision_point_versions v WHERE v.decision_point_id = NEW.id), '-infinity'::timestamptz)) THEN
      RAISE EXCEPTION 'la versione di un punto decisionale avanza solo con un''approvazione registrata da una persona ammessa' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON task_handoffs TO agh_app;
    REVOKE DELETE, TRUNCATE ON task_handoffs FROM agh_app;
    GRANT UPDATE (acceptance, responded_at, response_note, removed_by, removed_at, removal_reason) ON audit_engagement_members TO agh_app;
    GRANT EXECUTE ON FUNCTION can_assign(uuid, uuid, text, text) TO agh_app;
    GRANT EXECUTE ON FUNCTION audit_can_cancel(uuid, uuid, uuid) TO agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
