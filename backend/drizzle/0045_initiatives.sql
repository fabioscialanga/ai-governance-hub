-- Iniziative e valore (contratto ini-0.1.0, docs/contratto-api-iniziative.md). NESSUNA CONVERSIONE DI DATI: solo tabelle
-- nuove, vincoli, trigger e permessi. Nessuna tabella esistente cambia. I dati dimostrativi li aggiunge a mano lo script
-- `npm run db:seed:initiatives` (src/seed/initiatives-demo.ts).
--
-- Regole tenute anche dal database (rete di sicurezza: le stesse le controlla prima il server, con errori spiegati):
-- - congelamento (V-01): dopo l'approvazione obiettivo, «senza AI», orizzonte, processo, impieghi collegati, costi
--   pianificati, motivi delle voci a zero e benefici (con il valore di partenza) non cambiano più; ogni tentativo è
--   respinto con il messaggio che inizia con «FROZEN_AFTER_APPROVAL»;
-- - costi, misure e decisioni in sola aggiunta (V-05): nessun UPDATE né DELETE, nemmeno per il proprietario;
-- - una riga di costo si rettifica una volta sola (indice unico su `corrects_id`);
-- - effetto attribuibile come colonna generata (V-04): non lo scrive nessuno;
-- - misure mai per persona (V-09): `aggregation` non ammette `person`;
-- - misura mai prima della data fissata (V-03);
-- - impostazioni solo in senso più severo (V-05): tariffa interna non più bassa, mesi minimi non meno, tolleranza non più alta.
-- agh_app: nessun DELETE, salvo gli impieghi collegati di una bozza (trigger: solo in bozza).

CREATE TABLE IF NOT EXISTS value_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id),
  internal_day_rate_eur numeric(10,2) NOT NULL DEFAULT 400 CHECK (internal_day_rate_eur > 0 AND internal_day_rate_eur <= 100000),
  horizon_years smallint NOT NULL DEFAULT 3 CHECK (horizon_years BETWEEN 1 AND 5),
  min_months_before_measure smallint NOT NULL DEFAULT 3 CHECK (min_months_before_measure BETWEEN 1 AND 36),
  benefit_tolerance_pct smallint NOT NULL DEFAULT 10 CHECK (benefit_tolerance_pct BETWEEN 0 AND 30),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_value_settings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id THEN
    RAISE EXCEPTION 'impostazioni del valore: l''organizzazione non cambia' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'impostazioni del valore: la versione cresce di uno a ogni scrittura' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.internal_day_rate_eur < OLD.internal_day_rate_eur OR NEW.min_months_before_measure < OLD.min_months_before_measure
     OR NEW.benefit_tolerance_pct > OLD.benefit_tolerance_pct THEN
    RAISE EXCEPTION 'VALUE_SETTINGS_LOOSENING: le impostazioni del valore cambiano solo in senso più severo' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER value_settings_guard BEFORE UPDATE ON value_settings FOR EACH ROW EXECUTE FUNCTION agh_value_settings_guard();
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS initiatives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code text NOT NULL CHECK (code ~ '^INI-[0-9]{4}-[0-9]{2,4}$'),
  title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 120),
  objective_text text NOT NULL CHECK (char_length(objective_text) BETWEEN 10 AND 500),
  process_name text NOT NULL CHECK (char_length(process_name) BETWEEN 2 AND 120),
  without_ai text CHECK (without_ai IS NULL OR char_length(without_ai) BETWEEN 10 AND 500),
  origin text NOT NULL CHECK (origin IN ('planned', 'wizard', 'shadow_ai', 'registry')),
  origin_ref uuid,
  horizon_years smallint NOT NULL CHECK (horizon_years BETWEEN 1 AND 5),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'awaiting_decision', 'approved', 'in_review', 'stopped', 'rejected')),
  defer_count smallint NOT NULL DEFAULT 0 CHECK (defer_count >= 0),
  package_hash text CHECK (package_hash IS NULL OR package_hash ~ '^[0-9a-f]{64}$'),
  package_frozen_at timestamptz,
  next_measure_on date,
  measure_cycle integer NOT NULL DEFAULT 0 CHECK (measure_cycle >= 0),
  proposed_by uuid NOT NULL REFERENCES users(id),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  CHECK ((origin = 'planned') = (origin_ref IS NULL)),
  CHECK ((package_hash IS NULL) = (package_frozen_at IS NULL)),
  CHECK (status NOT IN ('approved', 'in_review', 'stopped') OR package_hash IS NOT NULL),
  CHECK (status = 'draft' OR without_ai IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS initiatives_status_idx ON initiatives (tenant_id, status);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_initiative_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.code <> OLD.code OR NEW.proposed_by <> OLD.proposed_by OR NEW.origin <> OLD.origin
     OR NEW.origin_ref IS DISTINCT FROM OLD.origin_ref OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'iniziativa: organizzazione, codice, proponente e origine non cambiano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'iniziativa: la versione cresce di uno a ogni scrittura' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('stopped', 'rejected') THEN
    RAISE EXCEPTION 'iniziativa: chiusa (%), non cambia più', OLD.status USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'draft' AND NEW.status = 'awaiting_decision')
    OR (OLD.status = 'awaiting_decision' AND NEW.status IN ('draft', 'approved', 'rejected'))
    OR (OLD.status = 'approved' AND NEW.status = 'in_review')
    OR (OLD.status = 'in_review' AND NEW.status IN ('approved', 'stopped'))
  ) THEN
    RAISE EXCEPTION 'iniziativa: passaggio di stato non ammesso (% → %)', OLD.status, NEW.status USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.package_frozen_at IS NOT NULL AND (
    NEW.objective_text, NEW.without_ai, NEW.horizon_years, NEW.process_name, NEW.package_hash, NEW.package_frozen_at
  ) IS DISTINCT FROM (
    OLD.objective_text, OLD.without_ai, OLD.horizon_years, OLD.process_name, OLD.package_hash, OLD.package_frozen_at
  ) THEN
    RAISE EXCEPTION 'FROZEN_AFTER_APPROVAL: obiettivo, «senza AI», orizzonte e processo sono fissati all''approvazione' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status <> 'draft' AND (NEW.title, NEW.objective_text, NEW.without_ai, NEW.horizon_years, NEW.process_name)
     IS DISTINCT FROM (OLD.title, OLD.objective_text, OLD.without_ai, OLD.horizon_years, OLD.process_name) THEN
    RAISE EXCEPTION 'FROZEN_AFTER_APPROVAL: il caso si modifica solo in bozza' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER initiatives_guard BEFORE UPDATE ON initiatives FOR EACH ROW EXECUTE FUNCTION agh_initiative_guard();
--> statement-breakpoint
-- stato «in bozza e non congelata» di un'iniziativa (per i trigger delle tabelle collegate)
CREATE OR REPLACE FUNCTION agh_initiative_open_draft(t uuid, i uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM initiatives WHERE tenant_id = t AND id = i AND status = 'draft' AND package_frozen_at IS NULL);
$$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS initiative_systems (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  initiative_id uuid NOT NULL,
  system_id uuid NOT NULL REFERENCES ai_systems(id),
  PRIMARY KEY (tenant_id, initiative_id, system_id),
  FOREIGN KEY (tenant_id, initiative_id) REFERENCES initiatives(tenant_id, id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS initiative_systems_system_idx ON initiative_systems (tenant_id, system_id);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_initiative_systems_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'impieghi collegati: si aggiungono o si tolgono, non si cambiano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  IF NOT agh_initiative_open_draft(r.tenant_id, r.initiative_id) THEN
    RAISE EXCEPTION 'FROZEN_AFTER_APPROVAL: gli impieghi collegati cambiano solo in bozza' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' AND NOT EXISTS (
    SELECT 1 FROM ai_systems s WHERE s.id = NEW.system_id AND s.tenant_id = NEW.tenant_id AND s.lifecycle_status <> 'retired'
  ) THEN
    RAISE EXCEPTION 'impieghi collegati: impiego di un''altra organizzazione o ritirato' USING ERRCODE = 'check_violation';
  END IF;
  RETURN r;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER initiative_systems_guard BEFORE INSERT OR UPDATE OR DELETE ON initiative_systems FOR EACH ROW EXECUTE FUNCTION agh_initiative_systems_guard();
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS initiative_costs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  scope text NOT NULL CHECK (scope IN ('initiative', 'capacity')),
  initiative_id uuid,
  category text NOT NULL CHECK (category IN ('compute', 'licences_services', 'data', 'people_consulting', 'integration', 'operations', 'decommissioning', 'compliance')),
  nature text NOT NULL CHECK (nature IN ('one_off', 'recurring')),
  kind text NOT NULL CHECK (kind IN ('planned', 'actual')),
  period text NOT NULL CHECK (period ~ '^[0-9]{4}(-Q[1-4])?$'),
  amount_eur numeric(14,2) NOT NULL CHECK (amount_eur >= 0),
  internal_days numeric(7,2) CHECK (internal_days IS NULL OR internal_days > 0),
  rate_eur numeric(10,2) CHECK (rate_eur IS NULL OR rate_eur > 0),
  is_estimate boolean NOT NULL,
  after_retirement boolean NOT NULL DEFAULT false,
  source text NOT NULL CHECK (source IN ('estimate', 'contract', 'internal_time', 'exit_plan', 'import')),
  note text CHECK (note IS NULL OR char_length(note) <= 300),
  corrects_id uuid,
  rationale text CHECK (rationale IS NULL OR char_length(rationale) BETWEEN 10 AND 5000),
  entered_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, initiative_id) REFERENCES initiatives(tenant_id, id),
  FOREIGN KEY (tenant_id, corrects_id) REFERENCES initiative_costs(tenant_id, id),
  CHECK ((scope = 'initiative') = (initiative_id IS NOT NULL)),
  CHECK ((internal_days IS NULL) = (rate_eur IS NULL)),
  CHECK (internal_days IS NULL OR amount_eur = round(internal_days * rate_eur, 2)),
  CHECK ((corrects_id IS NULL) OR (rationale IS NOT NULL)),
  CHECK (corrects_id IS NULL OR corrects_id <> id)
);
--> statement-breakpoint
-- una riga si rettifica una sola volta (due rettifiche concorrenti: una sola passa)
CREATE UNIQUE INDEX IF NOT EXISTS initiative_costs_corrected_once ON initiative_costs (tenant_id, corrects_id) WHERE corrects_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS initiative_costs_initiative_idx ON initiative_costs (tenant_id, initiative_id);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_initiative_costs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o record;
BEGIN
  IF NEW.scope = 'initiative' AND NEW.kind = 'planned' AND NOT agh_initiative_open_draft(NEW.tenant_id, NEW.initiative_id) THEN
    RAISE EXCEPTION 'FROZEN_AFTER_APPROVAL: i costi pianificati si scrivono solo in bozza' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.corrects_id IS NOT NULL THEN
    SELECT scope, initiative_id, kind, category INTO o FROM initiative_costs WHERE tenant_id = NEW.tenant_id AND id = NEW.corrects_id;
    IF NOT FOUND OR o.scope <> NEW.scope OR o.initiative_id IS DISTINCT FROM NEW.initiative_id OR o.kind <> NEW.kind OR o.category <> NEW.category THEN
      RAISE EXCEPTION 'COST_CORRECTION_INVALID: la rettifica riguarda una riga della stessa iniziativa, voce e tipo' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER initiative_costs_guard BEFORE INSERT ON initiative_costs FOR EACH ROW EXECUTE FUNCTION agh_initiative_costs_guard();
--> statement-breakpoint
CREATE TRIGGER initiative_costs_append_only BEFORE UPDATE OR DELETE ON initiative_costs FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS initiative_zero_reasons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  initiative_id uuid NOT NULL,
  category text NOT NULL CHECK (category IN ('compute', 'licences_services', 'data', 'people_consulting', 'integration', 'operations', 'decommissioning', 'compliance')),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 10 AND 300),
  entered_by uuid NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, initiative_id, category),
  FOREIGN KEY (tenant_id, initiative_id) REFERENCES initiatives(tenant_id, id)
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_initiative_zero_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id, NEW.initiative_id, NEW.category) IS DISTINCT FROM (OLD.tenant_id, OLD.initiative_id, OLD.category) THEN
    RAISE EXCEPTION 'voce a zero: iniziativa e voce non cambiano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT agh_initiative_open_draft(NEW.tenant_id, NEW.initiative_id) THEN
    RAISE EXCEPTION 'FROZEN_AFTER_APPROVAL: i motivi delle voci a zero si scrivono solo in bozza' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER initiative_zero_reasons_guard BEFORE INSERT OR UPDATE ON initiative_zero_reasons FOR EACH ROW EXECUTE FUNCTION agh_initiative_zero_guard();
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS initiative_benefits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  initiative_id uuid NOT NULL,
  family text NOT NULL CHECK (family IN ('operational', 'economic', 'qualitative')),
  metric text NOT NULL CHECK (char_length(metric) BETWEEN 3 AND 120),
  unit text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 20),
  definition text NOT NULL CHECK (char_length(definition) BETWEEN 10 AND 500),
  direction text NOT NULL CHECK (direction IN ('decrease', 'increase')),
  target_value numeric(18,4) NOT NULL,
  comparison_method text NOT NULL CHECK (comparison_method IN ('control_group', 'adjusted_periods', 'expert_estimate')),
  comparison_note text CHECK (comparison_note IS NULL OR char_length(comparison_note) <= 500),
  first_measure_on date NOT NULL,
  measured_on_staff boolean NOT NULL DEFAULT false,
  realising_decision text CHECK (realising_decision IS NULL OR char_length(realising_decision) BETWEEN 10 AND 500),
  baseline_value numeric(18,4),
  baseline_period text CHECK (baseline_period IS NULL OR char_length(baseline_period) BETWEEN 4 AND 40),
  baseline_source text CHECK (baseline_source IS NULL OR char_length(baseline_source) BETWEEN 3 AND 200),
  baseline_recorded_by uuid REFERENCES users(id),
  baseline_recorded_at timestamptz,
  declared_by uuid NOT NULL REFERENCES users(id),
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, initiative_id) REFERENCES initiatives(tenant_id, id),
  CHECK (family <> 'economic' OR realising_decision IS NOT NULL),
  -- valore di partenza: tutto o niente, mai da chi ha dichiarato il beneficio (SoD-INI-2)
  CHECK ((baseline_value IS NULL) = (baseline_recorded_by IS NULL)),
  CHECK ((baseline_value IS NULL) OR (baseline_period IS NOT NULL AND baseline_source IS NOT NULL AND baseline_recorded_at IS NOT NULL)),
  CHECK (baseline_recorded_by IS NULL OR baseline_recorded_by <> declared_by)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS initiative_benefits_one_primary ON initiative_benefits (tenant_id, initiative_id) WHERE is_primary;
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
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER initiative_benefits_guard BEFORE INSERT OR UPDATE ON initiative_benefits FOR EACH ROW EXECUTE FUNCTION agh_initiative_benefits_guard();
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS benefit_measurements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  benefit_id uuid NOT NULL,
  cycle integer NOT NULL CHECK (cycle >= 1),
  not_measured boolean NOT NULL DEFAULT false,
  period text CHECK (period IS NULL OR period ~ '^[0-9]{4}-(Q[1-4]|0[1-9]|1[0-2])$'),
  measured_on date NOT NULL,
  direction text NOT NULL CHECK (direction IN ('decrease', 'increase')),
  observed_value numeric(18,4),
  comparison_value numeric(18,4),
  attributable_effect numeric(18,4) GENERATED ALWAYS AS (
    CASE WHEN direction = 'decrease' THEN comparison_value - observed_value ELSE observed_value - comparison_value END
  ) STORED,
  provenance text CHECK (provenance IS NULL OR provenance IN ('fact', 'estimate')),
  uncertainty_low numeric(18,4),
  uncertainty_high numeric(18,4),
  aggregation text CHECK (aggregation IS NULL OR aggregation IN ('organisation', 'org_unit', 'process')),
  eligible_cases integer CHECK (eligible_cases IS NULL OR eligible_cases >= 0),
  treated_cases integer CHECK (treated_cases IS NULL OR treated_cases >= 0),
  source text CHECK (source IS NULL OR char_length(source) BETWEEN 3 AND 200),
  rationale text CHECK (rationale IS NULL OR char_length(rationale) BETWEEN 10 AND 5000),
  recorded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, benefit_id, cycle),
  FOREIGN KEY (tenant_id, benefit_id) REFERENCES initiative_benefits(tenant_id, id),
  CHECK (
    (not_measured AND observed_value IS NULL AND comparison_value IS NULL AND rationale IS NOT NULL AND aggregation IS NULL AND provenance IS NULL)
    OR (NOT not_measured AND observed_value IS NOT NULL AND comparison_value IS NOT NULL AND period IS NOT NULL AND provenance IS NOT NULL AND aggregation IS NOT NULL AND source IS NOT NULL)
  ),
  CHECK (treated_cases IS NULL OR eligible_cases IS NULL OR treated_cases <= eligible_cases),
  CHECK (uncertainty_low IS NULL OR uncertainty_high IS NULL OR uncertainty_low <= uncertainty_high)
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_benefit_measurements_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b record;
BEGIN
  SELECT x.direction, x.first_measure_on, x.declared_by, i.status INTO b
  FROM initiative_benefits x JOIN initiatives i ON i.tenant_id = x.tenant_id AND i.id = x.initiative_id
  WHERE x.tenant_id = NEW.tenant_id AND x.id = NEW.benefit_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'misura: beneficio inesistente' USING ERRCODE = 'check_violation';
  END IF;
  IF b.status <> 'approved' THEN
    RAISE EXCEPTION 'misura: si registra solo su un''iniziativa approvata' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.direction <> b.direction THEN
    RAISE EXCEPTION 'misura: la direzione è quella del beneficio' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.measured_on < b.first_measure_on THEN
    RAISE EXCEPTION 'TOO_EARLY: misura prima della data fissata' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.recorded_by = b.declared_by THEN
    RAISE EXCEPTION 'misura: chi ha dichiarato il beneficio non lo misura' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER benefit_measurements_guard BEFORE INSERT ON benefit_measurements FOR EACH ROW EXECUTE FUNCTION agh_benefit_measurements_guard();
--> statement-breakpoint
CREATE TRIGGER benefit_measurements_append_only BEFORE UPDATE OR DELETE ON benefit_measurements FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS initiative_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  initiative_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('approval', 'review')),
  outcome text NOT NULL CHECK (outcome IN ('approve', 'defer', 'reject', 'continue', 'correct', 'downsize', 'stop')),
  prospective_answer text CHECK (prospective_answer IS NULL OR prospective_answer IN ('yes', 'yes_smaller', 'no')),
  missing_element text CHECK (missing_element IS NULL OR char_length(missing_element) BETWEEN 10 AND 300),
  defer_until date,
  what_changes text CHECK (what_changes IS NULL OR char_length(what_changes) BETWEEN 10 AND 1000),
  next_measure_on date,
  stop_plan jsonb,
  rationale text NOT NULL CHECK (char_length(rationale) BETWEEN 10 AND 5000),
  package_hash text CHECK (package_hash IS NULL OR package_hash ~ '^[0-9a-f]{64}$'),
  cycle integer NOT NULL DEFAULT 0,
  task_id uuid REFERENCES tasks(id),
  decided_by uuid NOT NULL REFERENCES users(id),
  decided_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, initiative_id) REFERENCES initiatives(tenant_id, id),
  CHECK ((kind = 'approval' AND outcome IN ('approve', 'defer', 'reject')) OR (kind = 'review' AND outcome IN ('continue', 'correct', 'downsize', 'stop'))),
  CHECK ((kind = 'review') = (prospective_answer IS NOT NULL)),
  CHECK ((outcome = 'defer') = (missing_element IS NOT NULL AND defer_until IS NOT NULL)),
  CHECK ((outcome = 'stop') = (stop_plan IS NOT NULL)),
  CHECK (outcome <> 'approve' OR package_hash IS NOT NULL),
  CHECK (outcome NOT IN ('correct', 'downsize') OR (what_changes IS NOT NULL AND next_measure_on IS NOT NULL))
);
--> statement-breakpoint
-- una sola decisione per attività (corsa tra due decisori: una sola passa)
CREATE UNIQUE INDEX IF NOT EXISTS initiative_decisions_task_once ON initiative_decisions (task_id) WHERE task_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS initiative_decisions_initiative_idx ON initiative_decisions (tenant_id, initiative_id);
--> statement-breakpoint
CREATE TRIGGER initiative_decisions_append_only BEFORE UPDATE OR DELETE ON initiative_decisions FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
ALTER TABLE value_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE value_settings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON value_settings USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE initiatives ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE initiatives FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON initiatives USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE initiative_systems ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE initiative_systems FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON initiative_systems USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE initiative_costs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE initiative_costs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON initiative_costs USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE initiative_zero_reasons ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE initiative_zero_reasons FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON initiative_zero_reasons USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE initiative_benefits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE initiative_benefits FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON initiative_benefits USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE benefit_measurements ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE benefit_measurements FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON benefit_measurements USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE initiative_decisions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE initiative_decisions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON initiative_decisions USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON value_settings, initiatives, initiative_zero_reasons, initiative_benefits TO agh_app;
    REVOKE DELETE, TRUNCATE ON value_settings, initiatives, initiative_zero_reasons, initiative_benefits FROM agh_app;
    GRANT SELECT, INSERT, DELETE ON initiative_systems TO agh_app;
    REVOKE UPDATE, TRUNCATE ON initiative_systems FROM agh_app;
    GRANT SELECT, INSERT ON initiative_costs, benefit_measurements, initiative_decisions TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON initiative_costs, benefit_measurements, initiative_decisions FROM agh_app;
    GRANT EXECUTE ON FUNCTION agh_initiative_open_draft(uuid, uuid) TO agh_app;
  END IF;
END $$;
