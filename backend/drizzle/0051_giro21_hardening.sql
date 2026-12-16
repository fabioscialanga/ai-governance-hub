-- Migrazione 0051 — giro 21 (ventesima riprova di sicurezza). NESSUNA CONVERSIONE DI DATI: una colonna nuova con valore
-- nullo, una colonna nuova con valore predefinito costante, funzioni e trigger riscritti. Nessuna riga esistente viene
-- ricalcolata o riscritta; i trigger «sola aggiunta» non scattano.
--
-- 1. `auth_sessions.mfa_at` (residuo della parte A): istante in cui QUESTA sessione ha provato il secondo fattore
--    (codice dell'app all'accesso, all'attivazione o in una riautenticazione). Per confermare le nomine serve non nullo:
--    non basta che l'account abbia il secondo fattore. Le sessioni già aperte restano con NULL: chi deve confermare
--    conferma la propria identità con password e codice (POST /auth/reauthenticate) e poi conferma.
-- 2. Confronto (T-219): un riferimento che SOSTITUISCE quello in vigore con un altro tipo (obiettivo interno ↔ fonte
--    esterna) o con un'altra fonte a parità di valore richiede, come un abbassamento, la decisione di una seconda
--    persona: nasce «in attesa». Vale subito solo il primo riferimento, uno più severo dello stesso tipo o la conferma
--    identica (stesso tipo, valore e fonte). La colonna `lowers` ora significa «serve la seconda persona».
-- 3. Iniziative (T-220): `initiative_benefits.edited_by` (chi ha modificato il beneficio dopo la dichiarazione; cresce
--    soltanto). Chi l'ha modificato non rileva il valore di partenza; il valore di partenza già rilevato non si
--    sovrascrive (si azzera solo cambiando che cosa si misura, e poi lo rileva di nuovo un'altra persona).
-- 4. Funzioni del database chiamabili da agh_app (§0.7): `agh_record_appointment` rifiuta le combinazioni incoerenti
--    (un aumento di potere registrato come «revoca», un periodo d'attesa senza scadenza, il modo `ordinary` non più
--    usato) e le date fuori da una finestra di un anno; `agh_record_origin` le date fuori dalla stessa finestra;
--    `agh_comparison_snapshot_write` le riprese dalle fotografie mensili del trimestre in corso e i conteggi di gruppo
--    negativi o incoerenti. Limite dichiarato: la data esatta non si può legare all'orologio del database perché il
--    server usa di proposito un orologio spostabile (REFERENCE_DATE, dimostrazioni e prove).

-- ---------------------------------------------------------------- 1. secondo fattore della sessione
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS mfa_at timestamptz;
--> statement-breakpoint

-- ---------------------------------------------------------------- 2. confronto: sostituzione = seconda persona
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
  NEW.lowers := FOUND AND prev.value IS NOT NULL AND (
    NEW.value IS NULL OR NEW.value < prev.value OR NEW.kind <> prev.kind
    OR (NEW.value = prev.value AND NEW.source_text IS DISTINCT FROM prev.source_text)
  );
  NEW.base_id := CASE WHEN FOUND THEN prev.id ELSE NULL END;
  NEW.base_value := CASE WHEN FOUND THEN prev.value ELSE NULL END;
  IF NEW.lowers AND NEW.status <> 'awaiting_decision' THEN
    RAISE EXCEPTION 'riferimento del confronto: abbassare o sostituire un riferimento lo decide un''altra persona (nasce in attesa)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT NEW.lowers AND NEW.status <> 'active' THEN
    RAISE EXCEPTION 'riferimento del confronto: un riferimento più severo dello stesso tipo vale subito' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'active' AND FOUND THEN
    UPDATE comparison_references SET status = 'superseded', superseded_by = NEW.id, ended_at = now() WHERE id = prev.id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------- 3. iniziative: chi modifica il beneficio non lo misura
ALTER TABLE initiative_benefits ADD COLUMN IF NOT EXISTS edited_by uuid[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_initiative_benefits_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id, NEW.initiative_id, NEW.declared_by, NEW.created_at) IS DISTINCT FROM (OLD.tenant_id, OLD.initiative_id, OLD.declared_by, OLD.created_at) THEN
    RAISE EXCEPTION 'beneficio: iniziativa e chi l''ha dichiarato non cambiano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT agh_initiative_open_draft(NEW.tenant_id, NEW.initiative_id) THEN
    RAISE EXCEPTION 'FROZEN_AFTER_APPROVAL: obiettivo, valore di partenza e metodo dei benefici sono fissati' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' AND (SELECT count(*) FROM initiative_benefits WHERE tenant_id = NEW.tenant_id AND initiative_id = NEW.initiative_id) >= 3 THEN
    RAISE EXCEPTION 'BENEFIT_LIMIT: al massimo tre benefici per iniziativa' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' AND cardinality(NEW.edited_by) > 0 THEN
    RAISE EXCEPTION 'beneficio: nasce senza modifiche' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    -- giro 21 (T-220): l'elenco di chi ha modificato cresce soltanto
    IF NOT (NEW.edited_by @> OLD.edited_by) THEN
      RAISE EXCEPTION 'beneficio: l''elenco di chi l''ha modificato cresce soltanto' USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- il valore di partenza rilevato non si sovrascrive: si azzera solo (cambiando che cosa si misura)
    IF OLD.baseline_value IS NOT NULL AND NEW.baseline_value IS NOT NULL
       AND (NEW.baseline_value, NEW.baseline_period, NEW.baseline_source, NEW.baseline_recorded_by, NEW.baseline_recorded_at)
           IS DISTINCT FROM (OLD.baseline_value, OLD.baseline_period, OLD.baseline_source, OLD.baseline_recorded_by, OLD.baseline_recorded_at) THEN
      RAISE EXCEPTION 'BASELINE_ALREADY_RECORDED: il valore di partenza è già rilevato e non si sovrascrive' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  -- chi ha modificato il beneficio non ne rileva il valore di partenza (SoD-INI-2)
  IF NEW.baseline_recorded_by IS NOT NULL AND NEW.baseline_recorded_by = ANY (NEW.edited_by)
     AND (TG_OP = 'INSERT' OR NEW.baseline_recorded_by IS DISTINCT FROM OLD.baseline_recorded_by) THEN
    RAISE EXCEPTION 'beneficio: chi l''ha modificato non ne rileva il valore di partenza' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------- 4. funzioni chiamabili da agh_app
CREATE OR REPLACE FUNCTION agh_record_origin(p_user uuid, p_origin uuid, p_kind text, p_ref text, p_at timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  l_at timestamptz := coalesce(p_at, now());
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'origine: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF p_user = p_origin THEN RETURN; END IF;
  IF p_kind NOT IN ('create', 'invite', 'credential_reset', 'mfa_reset', 'appointment', 'admin_grant', 'link_delivered', 'recovery_after_wait') THEN
    RAISE EXCEPTION 'origine: tipo non ammesso' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- giro 21 (§0.7): niente date fuori da un anno indietro o un giorno avanti (un anello retrodatato scadrebbe prima)
  IF l_at < now() - interval '366 days' OR l_at > now() + interval '1 day' THEN
    RAISE EXCEPTION 'origine: data fuori dalla finestra ammessa' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (SELECT count(*) FROM users WHERE tenant_id = l_tenant AND id IN (p_user, p_origin)) <> 2 THEN
    RAISE EXCEPTION 'origine: persone fuori dall''organizzazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO account_origins (tenant_id, user_id, origin_user_id, kind, ref, created_at)
  VALUES (l_tenant, p_user, p_origin, p_kind, left(p_ref, 200), l_at);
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
  -- giro 21 (§0.7): modo e periodo d'attesa coerenti con ciò che la nomina fa
  IF p_via NOT IN ('two_person', 'waiting_period', 'revocation') THEN
    RAISE EXCEPTION 'nomina: modo non ammesso' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (p_via = 'revocation') = l_gains THEN
    RAISE EXCEPTION 'nomina: un aumento di ruolo o del flag di amministratore non si registra come revoca (né il contrario)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_via = 'waiting_period' AND (p_waiting_until IS NULL OR p_waiting_until <= l_at) THEN
    RAISE EXCEPTION 'nomina senza seconda persona: serve la fine del periodo d''attesa' USING ERRCODE = 'insufficient_privilege';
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
CREATE OR REPLACE FUNCTION agh_comparison_snapshot_write(
  p_period text, p_indicator text, p_rules text, p_numerator integer, p_denominator integer, p_by_group jsonb, p_source text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  l_now date := (now() AT TIME ZONE 'Europe/Rome')::date;
  l_current text := to_char(l_now, 'YYYY') || '-Q' || to_char(l_now, 'Q');
  l_dim text;
  l_list jsonb;
  l_item jsonb;
  l_id uuid;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'fotografia del confronto: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF p_period IS NULL OR p_period !~ '^[0-9]{4}-Q[1-4]$' OR p_period > l_current THEN
    RAISE EXCEPTION 'fotografia del confronto: periodo non valido o futuro' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_source NOT IN ('quarter_end', 'governance_snapshot') THEN
    RAISE EXCEPTION 'fotografia del confronto: origine non valida' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- giro 21 (§0.7): la ripresa dalle fotografie mensili vale solo per i trimestri chiusi
  IF p_source = 'governance_snapshot' AND p_period >= l_current THEN
    RAISE EXCEPTION 'fotografia del confronto: la ripresa vale solo per i trimestri passati' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_numerator IS NULL OR p_denominator IS NULL OR p_numerator < 0 OR p_denominator < 0 OR p_numerator > p_denominator THEN
    RAISE EXCEPTION 'fotografia del confronto: numeri non coerenti' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_by_group IS NULL OR jsonb_typeof(p_by_group) <> 'object' THEN
    RAISE EXCEPTION 'fotografia del confronto: gruppi non validi' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- solo i cinque criteri ammessi, solo conteggi: nessun identificativo di persona può entrare nei gruppi
  FOR l_dim, l_list IN SELECT key, value FROM jsonb_each(p_by_group) LOOP
    IF l_dim NOT IN ('category', 'risk_level', 'lifecycle', 'sourcing', 'area') OR jsonb_typeof(l_list) <> 'array' THEN
      RAISE EXCEPTION 'fotografia del confronto: criterio di raggruppamento non ammesso' USING ERRCODE = 'insufficient_privilege';
    END IF;
    FOR l_item IN SELECT value FROM jsonb_array_elements(l_list) LOOP
      IF jsonb_typeof(l_item) <> 'object'
         OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(l_item) k) <> ARRAY['denominator', 'key', 'numerator', 'owners', 'systems']
         OR jsonb_typeof(l_item->'key') <> 'string' OR (l_item->>'key') !~ '^[a-z0-9_-]{1,40}$'
         OR jsonb_typeof(l_item->'numerator') <> 'number' OR jsonb_typeof(l_item->'denominator') <> 'number'
         OR jsonb_typeof(l_item->'systems') <> 'number' OR jsonb_typeof(l_item->'owners') <> 'number' THEN
        RAISE EXCEPTION 'fotografia del confronto: forma del gruppo non ammessa (solo conteggi)' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF (l_item->>'numerator')::numeric < 0 OR (l_item->>'denominator')::numeric < 0 OR (l_item->>'systems')::numeric < 0 OR (l_item->>'owners')::numeric < 0
         OR (l_item->>'owners')::numeric > (l_item->>'systems')::numeric THEN
        RAISE EXCEPTION 'fotografia del confronto: conteggi di gruppo non coerenti' USING ERRCODE = 'insufficient_privilege';
      END IF;
    END LOOP;
  END LOOP;
  INSERT INTO comparison_snapshots (tenant_id, period, indicator_key, rules_version, numerator, denominator, by_group, source)
  VALUES (l_tenant, p_period, p_indicator, p_rules, p_numerator, p_denominator, p_by_group, p_source)
  ON CONFLICT ON CONSTRAINT comparison_snapshots_uq DO NOTHING
  RETURNING id INTO l_id;
  RETURN l_id IS NOT NULL;
END;
$$;
