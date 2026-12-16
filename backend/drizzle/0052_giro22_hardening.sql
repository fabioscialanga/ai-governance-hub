-- Migrazione 0052 — giro 22 (ventunesima riprova di sicurezza). NESSUNA CONVERSIONE DI DATI: due funzioni riscritte.
-- Nessuna riga esistente viene ricalcolata o riscritta.
--
-- 1. Confronto (T-226): dopo un ritiro approvato (in vigore la riga di ritiro, senza valore) il primo riferimento
--    nasce «in attesa» di una seconda persona se è più basso del valore ritirato o se lo propone chi ha chiesto il
--    ritiro entro 12 mesi. Il server allarga la seconda condizione alle origini e alle creature di chi ha chiesto il
--    ritiro (`withOrigins`) e in quel caso propone già «in attesa»: il trigger lo accetta (mai il contrario: ciò che
--    il database considera un abbassamento non vale mai subito).
-- 2. Nomine senza seconda persona (§0.2, residuo `agh_app`): l'attesa dura almeno 24 ore (minimo tecnico; il server usa
--    ROLE_WAITING_HOURS, predefinito 72, ora mai sotto 24). Prima bastava un secondo.
--
-- Limiti che restano, dichiarati in docs/sicurezza (§ giro 22): con le credenziali `agh_app` si scrivono ancora
-- origini «di oggi» tra due persone (effetto: più persone escluse, non meno) e fotografie del confronto con numeri
-- coerenti ma inventati (trimestre in corso l'ultimo giorno, trimestri passati mai scritti): il database non può
-- ricalcolare gli indicatori e l'orologio del server è spostabile (REFERENCE_DATE).

-- ---------------------------------------------------------------- 1. confronto dopo un ritiro
CREATE OR REPLACE FUNCTION agh_comparison_reference_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  prev comparison_references%ROWTYPE;
BEGIN
  IF NEW.status NOT IN ('active', 'awaiting_decision') OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.superseded_by IS NOT NULL OR NEW.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'riferimento del confronto: nasce attivo o in attesa, senza decisione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO prev FROM comparison_references WHERE tenant_id = NEW.tenant_id AND indicator_key = NEW.indicator_key AND status = 'active' FOR UPDATE;
  IF NEW.action = 'withdraw' AND (NOT FOUND OR prev.value IS NULL) THEN
    RAISE EXCEPTION 'riferimento del confronto: non c''è un riferimento da ritirare' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- giro 21 (T-219): serve la seconda persona se il valore scende, se cambia il tipo o se cambia la fonte a parità di valore
  NEW.lowers := FOUND AND (
    (prev.value IS NOT NULL AND (
      NEW.value IS NULL OR NEW.value < prev.value OR NEW.kind <> prev.kind
      OR (NEW.value = prev.value AND NEW.source_text IS DISTINCT FROM prev.source_text)))
    -- giro 22 (T-226): dopo un ritiro approvato, più basso del valore ritirato, o impostato da chi ha chiesto il ritiro
    -- entro 12 mesi (le origini e le creature le aggiunge il server, che allora lo propone «in attesa»)
    OR (prev.value IS NULL AND prev.base_value IS NOT NULL AND (
      NEW.value < prev.base_value OR (NEW.proposed_by = prev.proposed_by AND prev.decided_at > now() - interval '12 months')))
  )
  -- il server può chiedere la seconda persona anche dove il database da solo non la chiederebbe (mai il contrario)
  OR NEW.status = 'awaiting_decision';
  NEW.base_id := CASE WHEN FOUND THEN prev.id ELSE NULL END;
  NEW.base_value := CASE WHEN FOUND THEN prev.value ELSE NULL END;
  IF NEW.lowers AND NEW.status <> 'awaiting_decision' THEN
    RAISE EXCEPTION 'riferimento del confronto: abbassare o sostituire un riferimento lo decide un''altra persona (nasce in attesa)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'active' AND FOUND THEN
    UPDATE comparison_references SET status = 'superseded', superseded_by = NEW.id, ended_at = now() WHERE id = prev.id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------- 2. attesa minima delle nomine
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
  -- giro 21 (§0.7): modo e periodo d'attesa coerenti con ciò che la nomina fa
  IF p_via NOT IN ('two_person', 'waiting_period', 'revocation') THEN
    RAISE EXCEPTION 'nomina: modo non ammesso' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (p_via = 'revocation') = l_gains THEN
    RAISE EXCEPTION 'nomina: un aumento di ruolo o del flag di amministratore non si registra come revoca (né il contrario)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- giro 22 (§0.2): l'attesa dura almeno il minimo tecnico della regola (24 ore; il server usa ROLE_WAITING_HOURS,
  -- predefinito 72, mai sotto 24): niente nomine «in attesa» di un secondo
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
