-- Dodicesimo giro (audit-0.7.0, sorv-0.3.3, auth-0.1.8): T-199, T-200 e reti del database.
-- T-199: la natura del dovere non si legge più da testi modificabili. `actions.duty_kind` (operational | audit_finding |
--        early_verification) è fissata dal server alla creazione e immutabile; ogni assegnazione di un dovere lascia
--        un'istantanea in sola aggiunta (`duty_assignments`): la deduzione dei coinvolgimenti legge quella.
-- Rete del database: can_assign legge duty_kind (mai il titolo) e applica anche la regola della squadra (SoD-AUD-7)
--        alle scelte fatte da una persona (le assegnazioni automatiche del server portano il marcatore app.auto_assign);
--        la versione di un punto decisionale avanza solo con una riga di approvazione scritta da una funzione che
--        controlla chi approva; task_handoffs in sola aggiunta (solo chiusura); la risposta a un invito la dà solo
--        l'invitato (app.user_id) e chi toglie dalla squadra è chi agisce.
-- T-200: i passaggi di mano registrano anche i campi di un oggetto (responsabile/verificatore di un'azione dei rilievi).

-- ---------------------------------------------------------------- T-199: classificazione immutabile del dovere
ALTER TABLE "actions" ADD COLUMN "duty_kind" text DEFAULT 'operational' NOT NULL;
--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_duty_kind_check" CHECK ("duty_kind" IN ('operational','audit_finding','early_verification'));
--> statement-breakpoint
-- recupero una tantum dello storico (prima di questa migrazione la natura stava nell'origine e nel titolo del server)
UPDATE "actions" SET "duty_kind" = 'audit_finding' WHERE "origin_type" = 'audit_finding';
--> statement-breakpoint
UPDATE "actions" SET "duty_kind" = 'early_verification' WHERE "origin_type" = 'oversight' AND "kind" = 'detective' AND "title" LIKE 'Verifica anticipata%';
--> statement-breakpoint
ALTER TABLE "actions" ADD CONSTRAINT "actions_duty_kind_origin_ck" CHECK (("duty_kind" = 'audit_finding') = ("origin_type" = 'audit_finding') AND ("duty_kind" <> 'early_verification' OR "origin_type" = 'oversight'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mvp2_action_duty_kind_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.duty_kind IS DISTINCT FROM OLD.duty_kind OR NEW.origin_type IS DISTINCT FROM OLD.origin_type OR NEW.origin_id IS DISTINCT FROM OLD.origin_id OR NEW.system_id IS DISTINCT FROM OLD.system_id THEN
    RAISE EXCEPTION 'T-199: la natura del dovere di un''azione (duty_kind, origine) è fissata alla creazione e non cambia' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER actions_duty_kind_immutable BEFORE UPDATE ON actions FOR EACH ROW EXECUTE FUNCTION mvp2_action_duty_kind_immutable();
--> statement-breakpoint

-- T-199: anche la classificazione delle attività (categoria, condizione che risolvono, oggetto, impiego) la scrive il
-- server alla creazione e non si riscrive. Unica transizione ammessa: una condizione già aperta che diventa
-- «decision_condition» (motore dei flussi).
CREATE OR REPLACE FUNCTION mvp_task_classification_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.resolves_condition IS DISTINCT FROM OLD.resolves_condition
     OR NEW.subject_type IS DISTINCT FROM OLD.subject_type OR NEW.subject_id IS DISTINCT FROM OLD.subject_id
     OR NEW.system_id IS DISTINCT FROM OLD.system_id
     OR (NEW.category IS DISTINCT FROM OLD.category AND NEW.category IS DISTINCT FROM 'decision_condition') THEN
    RAISE EXCEPTION 'T-199: la classificazione di un''attività (categoria, condizione, oggetto, impiego) è fissata alla creazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tasks_classification_immutable BEFORE UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION mvp_task_classification_immutable();
--> statement-breakpoint

-- ---------------------------------------------------------------- T-199: istantanea dei doveri all'assegnazione
CREATE TABLE "duty_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"object_type" text NOT NULL,
	"object_id" uuid NOT NULL,
	"field" text NOT NULL,
	"user_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"duty" text NOT NULL,
	"duty_kind" text NOT NULL,
	"system_id" uuid,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"assigned_by" uuid REFERENCES "public"."users"("id"),
	"automatic" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX "duty_assignments_object_idx" ON "duty_assignments" USING btree ("tenant_id","object_id","user_id");
--> statement-breakpoint
CREATE TRIGGER duty_assignments_append_only BEFORE UPDATE OR DELETE ON duty_assignments FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
ALTER TABLE duty_assignments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE duty_assignments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON duty_assignments USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- scritta solo dal trigger (SECURITY DEFINER): l'applicazione la legge e basta
CREATE OR REPLACE FUNCTION mvp2_action_duty_snapshot() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  by_user uuid := nullif(current_setting('app.user_id', true), '')::uuid;
  auto boolean := coalesce(current_setting('app.auto_assign', true), '') = 'on';
BEGIN
  IF NEW.owner_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.owner_id IS DISTINCT FROM OLD.owner_id) THEN
    INSERT INTO duty_assignments (tenant_id, object_type, object_id, field, user_id, duty, duty_kind, system_id, assigned_by, automatic)
    VALUES (NEW.tenant_id, 'action', NEW.id, 'owner_id', NEW.owner_id, CASE WHEN NEW.duty_kind = 'early_verification' THEN 'audit' ELSE 'operational' END, NEW.duty_kind, NEW.system_id, by_user, auto);
  END IF;
  IF NEW.verifier_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.verifier_id IS DISTINCT FROM OLD.verifier_id) THEN
    INSERT INTO duty_assignments (tenant_id, object_type, object_id, field, user_id, duty, duty_kind, system_id, assigned_by, automatic)
    VALUES (NEW.tenant_id, 'action', NEW.id, 'verifier_id', NEW.verifier_id, 'verification', NEW.duty_kind, NEW.system_id, by_user, auto);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER actions_duty_snapshot AFTER INSERT OR UPDATE OF owner_id, verifier_id ON actions FOR EACH ROW EXECUTE FUNCTION mvp2_action_duty_snapshot();
--> statement-breakpoint
INSERT INTO duty_assignments (tenant_id, object_type, object_id, field, user_id, duty, duty_kind, system_id, assigned_at, automatic)
SELECT a.tenant_id, 'action', a.id, 'owner_id', a.owner_id, CASE WHEN a.duty_kind = 'early_verification' THEN 'audit' ELSE 'operational' END, a.duty_kind, a.system_id, a.created_at, false FROM actions a WHERE a.owner_id IS NOT NULL;
--> statement-breakpoint
INSERT INTO duty_assignments (tenant_id, object_type, object_id, field, user_id, duty, duty_kind, system_id, assigned_at, automatic)
SELECT a.tenant_id, 'action', a.id, 'verifier_id', a.verifier_id, 'verification', a.duty_kind, a.system_id, a.created_at, false FROM actions a WHERE a.verifier_id IS NOT NULL;
--> statement-breakpoint

-- ---------------------------------------------------------------- SoD-AUD-7 nel database
-- Replica `teamBlock` di policy.ts: chi conduce o è in squadra (invitato o che ha accettato, non escluso) di una
-- verifica aperta, sospesa o pianificata sull'impiego.
CREATE OR REPLACE FUNCTION audit_team_block(p_tenant uuid, p_user uuid, p_system uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_user IS NOT NULL AND p_system IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM audit_engagements e
      WHERE e.tenant_id = p_tenant AND e.system_id = p_system AND e.status NOT IN ('closed','cancelled')
        AND (e.lead_auditor_id = p_user
             OR EXISTS (SELECT 1 FROM audit_engagement_members m
                        WHERE m.tenant_id = e.tenant_id AND m.engagement_id = e.id AND m.user_id = p_user AND m.acceptance IN ('pending','accepted')
                          AND NOT EXISTS (SELECT 1 FROM audit_independence_assessments x
                                          WHERE x.tenant_id = e.tenant_id AND x.engagement_id = e.id AND x.user_id = p_user AND x.decision = 'excluded'))))
    OR EXISTS (
      SELECT 1 FROM audit_plan_items i JOIN audit_plans p ON p.tenant_id = i.tenant_id AND p.id = i.plan_id
      WHERE i.tenant_id = p_tenant AND i.system_id = p_system AND i.lead_auditor_id = p_user AND i.engagement_id IS NULL AND p.status <> 'closed'));
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mvp2_can_assign_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  col text := TG_ARGV[0];
  duty text := TG_ARGV[1];
  j jsonb := to_jsonb(NEW);
  who uuid := (j ->> col)::uuid;
  origin text := NULL;
  sys uuid := NULL;
BEGIN
  IF who IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(OLD) ->> col) IS NOT DISTINCT FROM (j ->> col) THEN RETURN NEW; END IF;
  -- T-199: la natura del dovere dalla classificazione immutabile, mai dal titolo
  IF TG_TABLE_NAME = 'actions' AND (j ->> 'duty_kind') IN ('audit_finding','early_verification') THEN
    origin := j ->> 'duty_kind';
  END IF;
  IF NOT can_assign(NEW.tenant_id, who, duty, origin) THEN
    RAISE EXCEPTION 'SoD-AUD-6: un auditor non riceve questo incarico (%.%, dovere %)', TG_TABLE_NAME, col, duty USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- SoD-AUD-7: solo per le scelte di una persona (le assegnazioni automatiche del server hanno il marcatore) e mai
  -- per il lavoro di verifica (verifica anticipata, verifica della chiusura di un rilievo)
  IF coalesce(current_setting('app.auto_assign', true), '') = 'on' OR origin = 'early_verification' OR (duty = 'verification' AND origin = 'audit_finding') THEN
    RETURN NEW;
  END IF;
  sys := CASE
    WHEN TG_TABLE_NAME = 'ai_systems' THEN (j ->> 'id')::uuid
    WHEN TG_TABLE_NAME = 'oversight_assignments' THEN (SELECT d.system_id FROM decision_points d WHERE d.tenant_id = NEW.tenant_id AND d.id = (j ->> 'decision_point_id')::uuid)
    WHEN j ? 'system_id' THEN (j ->> 'system_id')::uuid
    ELSE NULL END;
  IF sys IS NOT NULL AND audit_team_block(NEW.tenant_id, who, sys) THEN
    RAISE EXCEPTION 'SoD-AUD-7: chi conduce o è nella squadra di una verifica aperta o pianificata sull''impiego non riceve questo incarico (%.%)', TG_TABLE_NAME, col USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------- versione del punto: approvazione registrata
CREATE TABLE "decision_point_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"decision_point_id" uuid NOT NULL REFERENCES "public"."decision_points"("id"),
	"task_id" uuid NOT NULL REFERENCES "public"."tasks"("id"),
	"version" integer NOT NULL,
	"approved_by" uuid NOT NULL REFERENCES "public"."users"("id"),
	"decision_action" text NOT NULL CHECK ("decision_action" IN ('approve','approve_with_conditions')),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "decision_point_approvals_task_uq" ON "decision_point_approvals" USING btree ("task_id");
--> statement-breakpoint
CREATE TRIGGER decision_point_approvals_append_only BEFORE UPDATE OR DELETE ON decision_point_approvals FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
ALTER TABLE decision_point_approvals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE decision_point_approvals FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON decision_point_approvals USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- L'unica porta per scrivere un'approvazione: controlla l'attività (di quel punto, chiusa con quell'esito da chi era
-- incaricato, nata prima di questa transazione) e la persona (attiva, ruolo ammesso, non progettista né responsabile
-- dell'impiego né contributore della versione; il vertice solo come approvatore di riserva).
CREATE OR REPLACE FUNCTION record_point_approval(p_tenant uuid, p_point uuid, p_task uuid, p_user uuid, p_action text, p_version int) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t record;
  p record;
  u record;
  owner uuid;
BEGIN
  IF p_tenant IS DISTINCT FROM nullif(current_setting('app.tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'approvazione fuori dal proprio tenant' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO t FROM tasks WHERE tenant_id = p_tenant AND id = p_task;
  IF NOT FOUND OR t.category <> 'oversight_approval' OR t.subject_id IS DISTINCT FROM p_point OR t.status <> 'done'
     OR t.outcome IS DISTINCT FROM p_action OR t.completed_by IS DISTINCT FROM p_user OR t.assignee_id IS DISTINCT FROM p_user
     OR p_action NOT IN ('approve','approve_with_conditions') OR t.created_at >= now() THEN
    RAISE EXCEPTION 'approvazione non registrabile: serve l''attività di approvazione di questo punto, chiusa da chi ne era incaricato' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO p FROM decision_points WHERE tenant_id = p_tenant AND id = p_point;
  SELECT s.owner_id INTO owner FROM ai_systems s WHERE s.tenant_id = p_tenant AND s.id = p.system_id;
  SELECT id, role::text AS role, active INTO u FROM users WHERE tenant_id = p_tenant AND id = p_user;
  IF NOT FOUND OR NOT u.active OR u.role NOT IN ('caio','compliance','board')
     OR p_user IS NOT DISTINCT FROM p.designer_id OR p_user IS NOT DISTINCT FROM owner
     OR EXISTS (SELECT 1 FROM oversight_contributions c WHERE c.tenant_id = p_tenant AND c.decision_point_id = p_point AND c.point_version = p_version AND c.user_id = p_user)
     OR (u.role = 'board' AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(t.facts, '[]'::jsonb)) f WHERE f ->> 'raw' = 'board_fallback'))
     OR p_version < p.version THEN
    RAISE EXCEPTION 'SoD-OVS-2: chi approva non è ammesso (ruolo, progettista, responsabile dell''impiego, contributore o vertice non di riserva)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO decision_point_approvals (tenant_id, decision_point_id, task_id, version, approved_by, decision_action)
  VALUES (p_tenant, p_point, p_task, p_version, p_user, p_action);
END;
$$;
--> statement-breakpoint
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
  -- la versione avanza solo con l'approvazione (passo di approvazione → approvato, l'ultima approvata + 1) e solo se
  -- c'è la riga di approvazione di quella versione, da quella persona, scritta da record_point_approval (audit-0.7.0)
  IF NEW.version IS DISTINCT FROM OLD.version THEN
    IF NOT coalesce(OLD.step IS NOT DISTINCT FROM 'approval' AND NEW.step IS NULL AND NEW.status IS NOT DISTINCT FROM 'approved'
              AND NEW.version = coalesce((SELECT max(v.version) FROM decision_point_versions v WHERE v.decision_point_id = NEW.id), 0) + 1, false) THEN
      RAISE EXCEPTION 'la versione di un punto decisionale avanza solo con l''approvazione' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM decision_point_approvals x WHERE x.tenant_id = NEW.tenant_id AND x.decision_point_id = NEW.id AND x.version = NEW.version AND x.approved_by = NEW.approved_by) THEN
      RAISE EXCEPTION 'la versione di un punto decisionale avanza solo con un''approvazione registrata da una persona ammessa' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------- task_handoffs: sola aggiunta, solo chiusura
ALTER TABLE "task_handoffs" ALTER COLUMN "task_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "task_handoffs" ADD COLUMN "object_type" text;
--> statement-breakpoint
ALTER TABLE "task_handoffs" ADD COLUMN "field" text;
--> statement-breakpoint
ALTER TABLE "task_handoffs" ADD CONSTRAINT "task_handoffs_target_ck" CHECK ("task_id" IS NOT NULL OR ("object_type" IS NOT NULL AND "field" IS NOT NULL AND "subject_ref" IS NOT NULL));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mvp2_task_handoff_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'task_handoffs è in sola aggiunta' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status <> 'open' OR NEW.status NOT IN ('returned','kept')
     OR NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.task_id IS DISTINCT FROM OLD.task_id
     OR NEW.module IS DISTINCT FROM OLD.module OR NEW.category IS DISTINCT FROM OLD.category OR NEW.from_user_id IS DISTINCT FROM OLD.from_user_id
     OR NEW.to_user_id IS DISTINCT FROM OLD.to_user_id OR NEW.subject_ref IS DISTINCT FROM OLD.subject_ref OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.object_type IS DISTINCT FROM OLD.object_type OR NEW.field IS DISTINCT FROM OLD.field
     OR NEW.resolved_at IS NULL OR length(coalesce(NEW.resolution_note, '')) = 0 THEN
    RAISE EXCEPTION 'task_handoffs: un passaggio si chiude una volta sola (restituito o trattenuto, con il motivo) e non si riscrive' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER task_handoffs_guard BEFORE UPDATE OR DELETE ON task_handoffs FOR EACH ROW EXECUTE FUNCTION mvp2_task_handoff_guard();
--> statement-breakpoint

-- ---------------------------------------------------------------- invito: risponde solo l'invitato
ALTER TABLE "audit_engagement_members" ADD COLUMN "responded_by" uuid REFERENCES "public"."users"("id");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mvp2_audit_member_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  me uuid := nullif(current_setting('app.user_id', true), '')::uuid;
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
     OR NEW.removed_at IS DISTINCT FROM OLD.removed_at OR NEW.response_note IS DISTINCT FROM OLD.response_note OR NEW.responded_at IS DISTINCT FROM OLD.responded_at
     OR NEW.responded_by IS DISTINCT FROM OLD.responded_by) THEN
    RAISE EXCEPTION 'audit_engagement_members: una risposta o una rimozione non si riscrive' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.acceptance = 'removed' AND OLD.acceptance <> 'removed' THEN
    -- SoD-AUD-9: toglie dalla squadra solo chi è ammesso (le stesse persone che possono annullare), e chi agisce è lui
    IF NOT audit_can_cancel(NEW.tenant_id, NEW.engagement_id, NEW.removed_by) THEN
      RAISE EXCEPTION 'SoD-AUD-9: chi toglie dalla squadra non è ammesso (CAIO non in conflitto, altrimenti il vertice)' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF me IS DISTINCT FROM NEW.removed_by THEN
      RAISE EXCEPTION 'SoD-AUD-9: la rimozione la registra chi la decide (removed_by = chi agisce)' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF OLD.acceptance = 'pending' AND NEW.acceptance IN ('accepted', 'declined') THEN
    -- T-198: accetta o rifiuta solo l'invitato
    IF me IS DISTINCT FROM NEW.user_id THEN
      RAISE EXCEPTION 'T-198: all''invito risponde solo la persona invitata' USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.responded_by := me;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT ON duty_assignments TO agh_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON duty_assignments FROM agh_app;
    GRANT SELECT ON decision_point_approvals TO agh_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON decision_point_approvals FROM agh_app;
    GRANT EXECUTE ON FUNCTION record_point_approval(uuid, uuid, uuid, uuid, text, int) TO agh_app;
    GRANT EXECUTE ON FUNCTION audit_team_block(uuid, uuid, uuid) TO agh_app;
    REVOKE DELETE, TRUNCATE ON task_handoffs FROM agh_app;
    GRANT UPDATE (responded_by) ON audit_engagement_members TO agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
