-- Sorveglianza umana, correzioni della verifica di sicurezza (sorv-0.2.1).
-- T-174: contributori del controllo di ogni punto (progettisti e verificatori), in sola aggiunta: la separazione dei
--        compiti esclude tutti quelli della versione in preparazione, non solo l'ultimo che ha salvato.
-- T-175: un incarico di sorveglianza si può solo chiudere o anticiparne la fine (mai riaprire né allungare): seconda
--        linea dopo il server, che rifiuta anche le date di fine nel passato.

CREATE TABLE "oversight_contributions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "public"."tenants"("id"),
	"decision_point_id" uuid NOT NULL REFERENCES "public"."decision_points"("id"),
	"point_version" integer NOT NULL CHECK ("point_version" >= 1),
	"user_id" uuid NOT NULL REFERENCES "public"."users"("id"),
	"kind" text NOT NULL CHECK ("kind" IN ('design','assessment')),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "oversight_contributions_point_idx" ON "oversight_contributions" USING btree ("tenant_id","decision_point_id","point_version");
--> statement-breakpoint
CREATE TRIGGER oversight_contributions_no_update BEFORE UPDATE OR DELETE ON oversight_contributions FOR EACH ROW EXECUTE FUNCTION mvp2_append_only();
--> statement-breakpoint
-- Progettisti già registrati prima di questa migrazione (designer_id del punto): diventano contributori della
-- versione in preparazione, così che nessuna regola perda chi ha già progettato.
INSERT INTO "oversight_contributions" ("tenant_id","decision_point_id","point_version","user_id","kind","created_at")
SELECT p."tenant_id", p."id",
       CASE WHEN p."status" = 'approved' THEN p."version" ELSE COALESCE(GREATEST(p."version", (SELECT max(v."version") + 1 FROM "decision_point_versions" v WHERE v."decision_point_id" = p."id")), p."version") END,
       p."designer_id", 'design', p."updated_at"
FROM "decision_points" p WHERE p."designer_id" IS NOT NULL;
--> statement-breakpoint
INSERT INTO "oversight_contributions" ("tenant_id","decision_point_id","point_version","user_id","kind","created_at")
SELECT a."tenant_id", a."decision_point_id", a."point_version", a."assessed_by", 'assessment', a."assessed_at"
FROM "oversight_assessments" a;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mvp2_oversight_assignment_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.decision_point_id IS DISTINCT FROM OLD.decision_point_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.oversight_role IS DISTINCT FROM OLD.oversight_role
     OR NEW.tier IS DISTINCT FROM OLD.tier OR NEW.authority IS DISTINCT FROM OLD.authority
     OR NEW.valid_from IS DISTINCT FROM OLD.valid_from OR NEW.qualification_required IS DISTINCT FROM OLD.qualification_required
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'di un incarico di sorveglianza si può cambiare solo la fine' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- T-175: la fine si fissa o si anticipa, mai si toglie né si sposta in avanti (riaprire = incarico nuovo)
  IF OLD.valid_until IS NOT NULL AND (NEW.valid_until IS NULL OR NEW.valid_until > OLD.valid_until) THEN
    RAISE EXCEPTION 'un incarico di sorveglianza non si riapre né si allunga: se ne crea uno nuovo' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT ON oversight_contributions TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON oversight_contributions FROM agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
--> statement-breakpoint
ALTER TABLE oversight_contributions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE oversight_contributions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON oversight_contributions USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
