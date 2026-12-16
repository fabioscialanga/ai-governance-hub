-- Giro 29: «Governo rigoroso degli accessi» diventa un'OPZIONE per organizzazione, spenta in partenza.
-- 1. tenants.strict_access_governance (predefinito false) + chi/quando l'ha cambiata. Organizzazioni esistenti: SPENTA.
--    agh_app non scrive `tenants`: cambia l'opzione solo con agh_set_strict_access (SECURITY DEFINER), che per
--    SPEGNERLA vuole una proposta di spegnimento confermata (o liberata dopo l'attesa) e non ancora applicata.
-- 2. access_mode_proposals: le proposte di spegnimento (conferma di una seconda persona con le regole rigorose).
-- 3. role_appointments.via ammette 'direct' (nomina con effetto immediato), che agh_record_appointment accetta SOLO se
--    l'organizzazione ha l'opzione spenta.
-- 4. Perimetro (`expected_ai_systems`): agh_set_expected_ai_systems (SECURITY DEFINER), solo per l'organizzazione corrente.
-- CONVERSIONE DEI DATI (tutte le organizzazioni partono spente):
--    - proposte sugli accessi in attesa (`role_proposals.status = 'pending'`) → `cancelled`, motivo «Decaduta: governo
--      rigoroso degli accessi non acceso (migrazione 0059)», con un evento `role.proposal_lapsed` nel registro;
--    - attività «Consegnare le credenziali» aperte → `cancelled`, esito `strict_off`;
--    - le persone create in attesa di conferma restano NON attive (un amministratore le riattiva con un clic); le
--      credenziali azzerate restano azzerate (un amministratore manda un collegamento normale).

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS strict_access_governance boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS strict_access_changed_at timestamptz;
--> statement-breakpoint
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS strict_access_changed_by uuid REFERENCES users(id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS access_mode_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  proposed_by uuid NOT NULL REFERENCES users(id),
  proposed_at timestamptz NOT NULL DEFAULT now(),
  rationale text,
  release_at timestamptz,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected', 'cancelled', 'expired', 'released')),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  decision_rationale text,
  CHECK (decided_by IS NULL OR decided_by <> proposed_by)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS access_mode_proposals_pending_uq ON access_mode_proposals (tenant_id) WHERE status = 'pending';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_access_mode_proposal_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'una proposta di spegnimento già decisa non cambia' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.proposed_by <> OLD.proposed_by OR NEW.proposed_at <> OLD.proposed_at
     OR NEW.release_at IS DISTINCT FROM OLD.release_at THEN
    RAISE EXCEPTION 'di una proposta di spegnimento cambia solo l''esito' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS access_mode_proposals_once ON access_mode_proposals;
--> statement-breakpoint
CREATE TRIGGER access_mode_proposals_once BEFORE UPDATE ON access_mode_proposals FOR EACH ROW EXECUTE FUNCTION agh_access_mode_proposal_once();
--> statement-breakpoint
DROP TRIGGER IF EXISTS access_mode_proposals_no_delete ON access_mode_proposals;
--> statement-breakpoint
CREATE TRIGGER access_mode_proposals_no_delete BEFORE DELETE ON access_mode_proposals FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
ALTER TABLE access_mode_proposals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE access_mode_proposals FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS tenant_isolation ON access_mode_proposals;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON access_mode_proposals USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE role_appointments DROP CONSTRAINT IF EXISTS role_appointments_via_check;
--> statement-breakpoint
ALTER TABLE role_appointments ADD CONSTRAINT role_appointments_via_check CHECK (via IN ('two_person', 'waiting_period', 'revocation', 'ordinary', 'direct'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_set_strict_access(p_on boolean, p_by uuid, p_proposal uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  l_cur boolean;
  l_changed timestamptz;
  l_ok boolean;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'opzione: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE tenant_id = l_tenant AND id = p_by) THEN
    RAISE EXCEPTION 'opzione: persona fuori dall''organizzazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT strict_access_governance, strict_access_changed_at INTO l_cur, l_changed FROM tenants WHERE id = l_tenant FOR UPDATE;
  IF l_cur = p_on THEN RETURN false; END IF;
  IF NOT p_on THEN
    -- spegnerla vuole una proposta confermata da una seconda persona (o liberata dopo l'attesa) e non ancora applicata
    SELECT (status IN ('confirmed', 'released') AND (l_changed IS NULL OR decided_at >= l_changed)) INTO l_ok
      FROM access_mode_proposals WHERE tenant_id = l_tenant AND id = p_proposal;
    IF NOT coalesce(l_ok, false) THEN
      RAISE EXCEPTION 'governo rigoroso: si spegne solo con una proposta confermata da una seconda persona' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  UPDATE tenants SET strict_access_governance = p_on, strict_access_changed_at = clock_timestamp(), strict_access_changed_by = p_by WHERE id = l_tenant;
  RETURN true;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_set_expected_ai_systems(p_value integer) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  l_before integer;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'perimetro: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF p_value IS NULL OR p_value < 1 OR p_value > 100000 THEN RAISE EXCEPTION 'perimetro: valore fuori dai limiti' USING ERRCODE = 'check_violation'; END IF;
  SELECT expected_ai_systems INTO l_before FROM tenants WHERE id = l_tenant FOR UPDATE;
  UPDATE tenants SET expected_ai_systems = p_value WHERE id = l_tenant;
  RETURN l_before;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_record_appointment(
  p_user uuid, p_role text, p_previous_role text, p_is_admin boolean, p_previous_admin boolean, p_appointed_by uuid[],
  p_at timestamptz, p_waiting_until timestamptz, p_via text, p_proposal uuid
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  l_id uuid;
  l_ok boolean;
  l_at timestamptz := coalesce(p_at, now());
  l_gains boolean := (coalesce(p_is_admin, false) AND NOT coalesce(p_previous_admin, false))
                     OR (p_role IN ('caio', 'board', 'compliance', 'auditor') AND p_role IS DISTINCT FROM p_previous_role);
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'nomina: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE tenant_id = l_tenant AND id = p_user) THEN
    RAISE EXCEPTION 'nomina: persona fuori dall''organizzazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_via NOT IN ('two_person', 'waiting_period', 'revocation', 'direct') THEN
    RAISE EXCEPTION 'nomina: modo non ammesso' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- giro 29: nomina con effetto immediato solo con il governo rigoroso degli accessi SPENTO
  IF p_via = 'direct' AND coalesce((SELECT strict_access_governance FROM tenants WHERE id = l_tenant), true) THEN
    RAISE EXCEPTION 'nomina immediata: il governo rigoroso degli accessi è acceso (serve una seconda persona)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (p_via = 'revocation') = l_gains THEN
    RAISE EXCEPTION 'nomina: un aumento di ruolo o del flag di amministratore non si registra come revoca (né il contrario)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_via = 'waiting_period' AND (p_waiting_until IS NULL OR p_waiting_until < l_at + interval '24 hours') THEN
    RAISE EXCEPTION 'nomina senza seconda persona: l''attesa dura almeno 24 ore' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_via <> 'waiting_period' AND p_waiting_until IS NOT NULL THEN
    RAISE EXCEPTION 'nomina: periodo d''attesa solo senza seconda persona' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_via <> 'revocation' AND cardinality(coalesce(p_appointed_by, '{}')) = 0 THEN
    RAISE EXCEPTION 'nomina: manca chi la propone' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF l_at < now() - interval '366 days' OR l_at > now() + interval '1 day' THEN
    RAISE EXCEPTION 'nomina: data fuori dalla finestra ammessa' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_via = 'two_person' THEN
    SELECT (status = 'confirmed' AND target_user_id = p_user AND proposed_by = ANY (p_appointed_by) AND decided_by = ANY (p_appointed_by))
      INTO l_ok FROM role_proposals WHERE tenant_id = l_tenant AND id = p_proposal;
    IF NOT coalesce(l_ok, false) THEN
      RAISE EXCEPTION 'nomina in due persone senza una proposta confermata dalle stesse persone' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  INSERT INTO role_appointments (tenant_id, user_id, role, previous_role, is_admin, previous_admin, appointed_by, appointed_at, waiting_until, via, proposal_id)
  VALUES (l_tenant, p_user, p_role, p_previous_role, p_is_admin, p_previous_admin, coalesce(p_appointed_by, '{}'), l_at, p_waiting_until, p_via, p_proposal)
  RETURNING id INTO l_id;
  RETURN l_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_set_strict_access(boolean, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_set_expected_ai_systems(integer) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT ON access_mode_proposals TO agh_app;
    GRANT UPDATE (status, decided_by, decided_at, decision_rationale) ON access_mode_proposals TO agh_app;
    REVOKE DELETE, TRUNCATE ON access_mode_proposals FROM agh_app;
    GRANT EXECUTE ON FUNCTION agh_set_strict_access(boolean, uuid, uuid) TO agh_app;
    GRANT EXECUTE ON FUNCTION agh_set_expected_ai_systems(integer) TO agh_app;
  END IF;
END $$;
--> statement-breakpoint
-- conversione: le proposte sugli accessi in attesa decadono (l'opzione parte spenta ovunque). Le tabelle hanno la
-- sicurezza per riga forzata: si lavora un'organizzazione alla volta con app.tenant_id.
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT id FROM tenants WHERE NOT strict_access_governance ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', t.id::text, true);
    INSERT INTO audit_events (tenant_id, actor_id, actor_name, actor_role, auth_method, action, entity_type, entity_id, summary, before, after)
    SELECT p.tenant_id, null, 'Sistema', null, 'cli', 'role.proposal_lapsed', 'user', p.target_user_id,
           'Proposta decaduta: governo rigoroso degli accessi non acceso (migrazione 0059); un amministratore agisce ora con effetto immediato',
           jsonb_build_object('proposalId', p.id, 'status', 'pending'), jsonb_build_object('proposalId', p.id, 'status', 'cancelled', 'kind', p.kind)
      FROM role_proposals p WHERE p.tenant_id = t.id AND p.status = 'pending' ORDER BY p.proposed_at;
    UPDATE role_proposals SET status = 'cancelled', decided_at = now(), decision_rationale = 'Decaduta: governo rigoroso degli accessi non acceso (migrazione 0059)'
     WHERE tenant_id = t.id AND status = 'pending';
    UPDATE tasks SET status = 'cancelled', outcome = 'strict_off', completed_at = now()
     WHERE tenant_id = t.id AND status = 'open' AND category = 'credentials_handover';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
