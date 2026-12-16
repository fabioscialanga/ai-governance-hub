-- Confronto interno (presidio `benchmark`, contratto conf-0.1.0). NESSUNA CONVERSIONE DI DATI: solo tabelle nuove,
-- indici, vincoli, funzioni di controllo e permessi. Le fotografie dei trimestri passati NON si ricostruiscono qui: le
-- scrive il giro automatico (una volta sola, dalle fotografie dell'indicatore di governance già presenti).
--
-- 1. `comparison_snapshots`: fotografie trimestrali degli indicatori (sola aggiunta). agh_app NON le scrive a mano: solo
--    con la funzione `agh_comparison_snapshot_write` (SECURITY DEFINER), che controlla periodo, indicatore, numeri e la
--    forma dei gruppi (solo conteggi: `owners` è un numero, mai un identificativo di persona).
-- 2. `comparison_references`: riferimenti dichiarati dall'organizzazione. Il database ripete le regole essenziali:
--    `lowers` lo calcola il trigger (non il cliente né il server); un abbassamento nasce solo «in attesa» e diventa attivo
--    solo con la decisione di una persona diversa da chi l'ha proposto (SoD-CON-1); uno solo attivo e uno solo in attesa
--    per indicatore; il riferimento attivo si sostituisce solo dal trigger stesso (mai con un UPDATE diretto); niente
--    cancellazioni.
-- Limite dichiarato: con le credenziali di agh_app si può chiamare la funzione delle fotografie con numeri scelti a mano
-- (come per le altre funzioni SECURITY DEFINER); le fotografie restano in sola aggiunta e la riga scritta non si cambia.

CREATE TABLE IF NOT EXISTS comparison_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  period text NOT NULL CHECK (period ~ '^[0-9]{4}-Q[1-4]$'),
  indicator_key text NOT NULL CHECK (indicator_key IN ('inventory', 'risk_approved', 'requirements_covered', 'human_oversight', 'fully_documented')),
  rules_version text NOT NULL CHECK (length(rules_version) BETWEEN 1 AND 60),
  numerator integer NOT NULL CHECK (numerator >= 0),
  denominator integer NOT NULL CHECK (denominator >= 0),
  by_group jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(by_group) = 'object' AND length(by_group::text) <= 60000),
  source text NOT NULL DEFAULT 'quarter_end' CHECK (source IN ('quarter_end', 'governance_snapshot')),
  computed_at timestamptz NOT NULL DEFAULT now(),
  CHECK (numerator <= denominator),
  CONSTRAINT comparison_snapshots_uq UNIQUE (tenant_id, period, indicator_key, rules_version)
);
--> statement-breakpoint
CREATE TRIGGER comparison_snapshots_append_only BEFORE UPDATE OR DELETE ON comparison_snapshots FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
ALTER TABLE comparison_snapshots ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE comparison_snapshots FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON comparison_snapshots USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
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
    END LOOP;
  END LOOP;
  INSERT INTO comparison_snapshots (tenant_id, period, indicator_key, rules_version, numerator, denominator, by_group, source)
  VALUES (l_tenant, p_period, p_indicator, p_rules, p_numerator, p_denominator, p_by_group, p_source)
  ON CONFLICT ON CONSTRAINT comparison_snapshots_uq DO NOTHING
  RETURNING id INTO l_id;
  RETURN l_id IS NOT NULL;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_comparison_snapshot_write(text, text, text, integer, integer, jsonb, text) FROM PUBLIC;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS comparison_references (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  indicator_key text NOT NULL CHECK (indicator_key IN ('inventory', 'risk_approved', 'requirements_covered', 'human_oversight', 'fully_documented')),
  action text NOT NULL DEFAULT 'set' CHECK (action IN ('set', 'withdraw')),
  kind text NOT NULL CHECK (kind IN ('internal_target', 'external_cited')),
  value numeric(5, 2) CHECK (value IS NULL OR (value >= 0 AND value <= 100)),
  source_text text CHECK (source_text IS NULL OR length(source_text) BETWEEN 10 AND 300),
  status text NOT NULL CHECK (status IN ('active', 'awaiting_decision', 'superseded', 'rejected', 'lapsed')),
  lowers boolean NOT NULL DEFAULT false,
  base_id uuid,
  base_value numeric(5, 2),
  rationale text NOT NULL CHECK (length(rationale) BETWEEN 10 AND 1000),
  proposed_by uuid NOT NULL REFERENCES users(id),
  decided_by uuid REFERENCES users(id),
  decision_rationale text CHECK (decision_rationale IS NULL OR length(decision_rationale) BETWEEN 10 AND 2000),
  task_id uuid REFERENCES tasks(id),
  superseded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  ended_at timestamptz,
  CHECK ((action = 'withdraw') = (value IS NULL)),
  CHECK (kind <> 'external_cited' OR action = 'withdraw' OR source_text IS NOT NULL),
  CHECK (decided_by IS NULL OR decided_by <> proposed_by)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS comparison_references_active_uq ON comparison_references (tenant_id, indicator_key) WHERE status = 'active';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS comparison_references_pending_uq ON comparison_references (tenant_id, indicator_key) WHERE status = 'awaiting_decision';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS comparison_references_history_idx ON comparison_references (tenant_id, indicator_key, created_at);
--> statement-breakpoint
-- Nascita: `lowers` e il valore di partenza li calcola il database dal riferimento attivo; un abbassamento nasce solo in
-- attesa; un riferimento più severo (o il primo) nasce attivo e sostituisce da sé quello attivo.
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
  NEW.lowers := FOUND AND prev.value IS NOT NULL AND (NEW.value IS NULL OR NEW.value < prev.value);
  NEW.base_id := CASE WHEN FOUND THEN prev.id ELSE NULL END;
  NEW.base_value := CASE WHEN FOUND THEN prev.value ELSE NULL END;
  IF NEW.lowers AND NEW.status <> 'awaiting_decision' THEN
    RAISE EXCEPTION 'riferimento del confronto: un abbassamento lo decide un''altra persona (nasce in attesa)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT NEW.lowers AND NEW.status <> 'active' THEN
    RAISE EXCEPTION 'riferimento del confronto: un riferimento più severo vale subito' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'active' AND FOUND THEN
    UPDATE comparison_references SET status = 'superseded', superseded_by = NEW.id, ended_at = now() WHERE id = prev.id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER comparison_references_insert BEFORE INSERT ON comparison_references FOR EACH ROW EXECUTE FUNCTION agh_comparison_reference_insert();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_comparison_reference_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cur comparison_references%ROWTYPE;
BEGIN
  IF (NEW.tenant_id, NEW.indicator_key, NEW.action, NEW.kind, NEW.value, NEW.source_text, NEW.lowers, NEW.base_id, NEW.base_value, NEW.rationale, NEW.proposed_by, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.indicator_key, OLD.action, OLD.kind, OLD.value, OLD.source_text, OLD.lowers, OLD.base_id, OLD.base_value, OLD.rationale, OLD.proposed_by, OLD.created_at) THEN
    RAISE EXCEPTION 'riferimento del confronto: il contenuto non si cambia' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = OLD.status THEN
    IF (NEW.decided_by, NEW.decided_at, NEW.superseded_by, NEW.ended_at, NEW.decision_rationale) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.superseded_by, OLD.ended_at, OLD.decision_rationale)
       OR (NEW.task_id IS DISTINCT FROM OLD.task_id AND (OLD.task_id IS NOT NULL OR OLD.status <> 'awaiting_decision')) THEN
      RAISE EXCEPTION 'riferimento del confronto: decisione e date non si cambiano' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'active' AND NEW.status = 'superseded' THEN
    -- solo dal trigger del database (sostituzione), mai con un UPDATE diretto: niente «ritiro» senza decisione
    IF pg_trigger_depth() < 2 OR NEW.superseded_by IS NULL THEN
      RAISE EXCEPTION 'riferimento del confronto: il riferimento attivo si sostituisce solo con uno nuovo (ritirarlo è un abbassamento)' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'awaiting_decision' THEN
    RAISE EXCEPTION 'riferimento del confronto: passaggio di stato non ammesso (% → %)', OLD.status, NEW.status USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status = 'active' THEN
    IF NEW.decided_by IS NULL OR NEW.decided_by = NEW.proposed_by OR NEW.decided_at IS NULL THEN
      RAISE EXCEPTION 'riferimento del confronto: l''abbassamento lo approva una persona diversa da chi lo propone' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO cur FROM comparison_references WHERE tenant_id = NEW.tenant_id AND indicator_key = NEW.indicator_key AND status = 'active' FOR UPDATE;
    IF (CASE WHEN FOUND THEN cur.id ELSE NULL END) IS DISTINCT FROM NEW.base_id THEN
      RAISE EXCEPTION 'riferimento del confronto: il riferimento attivo è cambiato nel frattempo' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF FOUND THEN
      UPDATE comparison_references SET status = 'superseded', superseded_by = NEW.id, ended_at = now() WHERE id = cur.id;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = 'rejected' THEN
    IF NEW.decided_by IS NULL OR NEW.decided_by = NEW.proposed_by OR NEW.decided_at IS NULL THEN
      RAISE EXCEPTION 'riferimento del confronto: la decisione la prende una persona diversa da chi propone' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status IN ('lapsed', 'superseded') THEN
    IF NEW.decided_by IS NOT NULL THEN
      RAISE EXCEPTION 'riferimento del confronto: decaduto o superato senza decisione' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'riferimento del confronto: passaggio di stato non ammesso (% → %)', OLD.status, NEW.status USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER comparison_references_guard BEFORE UPDATE ON comparison_references FOR EACH ROW EXECUTE FUNCTION agh_comparison_reference_guard();
--> statement-breakpoint
CREATE TRIGGER comparison_references_no_delete BEFORE DELETE ON comparison_references FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
ALTER TABLE comparison_references ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE comparison_references FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON comparison_references USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT ON comparison_snapshots TO agh_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON comparison_snapshots FROM agh_app;
    GRANT EXECUTE ON FUNCTION agh_comparison_snapshot_write(text, text, text, integer, integer, jsonb, text) TO agh_app;
    GRANT SELECT, INSERT, UPDATE ON comparison_references TO agh_app;
    REVOKE DELETE, TRUNCATE ON comparison_references FROM agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
