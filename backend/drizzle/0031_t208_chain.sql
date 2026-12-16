-- audit-0.10.2 (diciassettesima riprova).
-- 1) T-208: oggetti che il giro periodico non è riuscito a elaborare (uno per oggetto, con i giri consecutivi falliti).
-- 2) Registro degli eventi non alterabile: catena di impronte (sha256) su `audit_events` (una catena per organizzazione)
--    e su `security_events` (una per organizzazione più una per gli eventi senza organizzazione). Ogni riga porta
--    `chain_seq` (posizione nella catena), `prev_hash` (impronta della riga precedente) e `hash` =
--    sha256(prev_hash || '|' || riga canonica). Il trigger BEFORE INSERT serializza gli inserimenti della stessa catena
--    con un lock consultivo per catena (mai un lock di tabella). Limite dichiarato: chi controlla il database con i
--    privilegi del proprietario può riscrivere l'intera catena; per questo l'impronta di testa si porta fuori
--    (`npm run audit:head`, archivio esterno o marca temporale).

-- ---------------------------------------------------------------- 1. T-208
CREATE TABLE IF NOT EXISTS job_item_failures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  item_key text NOT NULL,
  job text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  category text,
  message text NOT NULL CHECK (length(message) <= 300),
  first_failed_at timestamptz NOT NULL,
  last_failed_at timestamptz NOT NULL,
  consecutive integer NOT NULL DEFAULT 1 CHECK (consecutive >= 1),
  last_event_on date,
  resolved_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS job_item_failures_open_uq ON job_item_failures (tenant_id, item_key) WHERE resolved_at IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS job_item_failures_tenant_idx ON job_item_failures (tenant_id, last_failed_at DESC);
--> statement-breakpoint
ALTER TABLE job_item_failures ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE job_item_failures FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON job_item_failures USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint

-- ---------------------------------------------------------------- 2. funzioni comuni della catena
CREATE OR REPLACE FUNCTION agh_us(t timestamptz) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT (extract(epoch FROM t) * 1000000)::bigint $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_chain_hash(prev text, canon text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(coalesce(prev, '') || '|' || canon, 'UTF8')), 'hex')
$$;
--> statement-breakpoint

-- àncore: chiusura di un segmento eliminato per conservazione (impronta dell'ultima riga eliminata); sola aggiunta
CREATE TABLE IF NOT EXISTS event_chain_anchors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_table text NOT NULL CHECK (chain_table IN ('audit_events', 'security_events')),
  chain_key text NOT NULL,
  through_seq bigint NOT NULL,
  through_hash text NOT NULL CHECK (through_hash ~ '^[0-9a-f]{64}$'),
  deleted_count integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS event_chain_anchors_idx ON event_chain_anchors (chain_table, chain_key, through_seq DESC);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_chain_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '%: catena delle impronte in sola aggiunta', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER event_chain_anchors_append_only BEFORE UPDATE OR DELETE ON event_chain_anchors FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
ALTER TABLE event_chain_anchors ENABLE ALWAYS TRIGGER event_chain_anchors_append_only;
--> statement-breakpoint

-- esiti delle verifiche (giro quotidiano e comando): sola aggiunta, per organizzazione
CREATE TABLE IF NOT EXISTS event_chain_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  chain_table text NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now(),
  ok boolean NOT NULL,
  rows_checked bigint NOT NULL,
  head_seq bigint,
  head_hash text,
  broken_at_seq bigint,
  detail text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS event_chain_checks_idx ON event_chain_checks (tenant_id, chain_table, checked_at DESC);
--> statement-breakpoint
CREATE TRIGGER event_chain_checks_append_only BEFORE UPDATE OR DELETE ON event_chain_checks FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
ALTER TABLE event_chain_checks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE event_chain_checks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON event_chain_checks USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint

-- ---------------------------------------------------------------- 3. audit_events
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS chain_seq bigint;
--> statement-breakpoint
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS prev_hash text;
--> statement-breakpoint
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS hash text;
--> statement-breakpoint
-- riga canonica: tutte le colonne del fatto, istanti in microsecondi (indipendenti dal fuso della sessione)
CREATE OR REPLACE FUNCTION audit_event_canon(r audit_events) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_array(r.chain_seq, r.seq, r.id, r.tenant_id, agh_us(r.occurred_at), agh_us(r.recorded_at), r.actor_id, r.actor_name,
    r.actor_role, r.auth_method, r.action, r.entity_type, r.entity_id, r.system_id, r.summary, r.rationale, r.before, r.after)::text
$$;
--> statement-breakpoint
-- retro-riempimento: ordine stabile di inserimento (seq) per organizzazione
ALTER TABLE audit_events DISABLE TRIGGER audit_events_no_update;
--> statement-breakpoint
DO $$
DECLARE
  a audit_events;
  cur uuid := NULL;
  prev text;
  n bigint;
BEGIN
  FOR a IN SELECT * FROM audit_events ORDER BY tenant_id, seq LOOP
    IF cur IS DISTINCT FROM a.tenant_id THEN
      cur := a.tenant_id;
      prev := NULL;
      n := 0;
    END IF;
    n := n + 1;
    a.chain_seq := n;
    a.prev_hash := prev;
    a.hash := agh_chain_hash(prev, audit_event_canon(a));
    UPDATE audit_events SET chain_seq = a.chain_seq, prev_hash = a.prev_hash, hash = a.hash WHERE seq = a.seq;
    prev := a.hash;
  END LOOP;
END
$$;
--> statement-breakpoint
ALTER TABLE audit_events ENABLE TRIGGER audit_events_no_update;
--> statement-breakpoint
ALTER TABLE audit_events ALTER COLUMN chain_seq SET NOT NULL;
--> statement-breakpoint
ALTER TABLE audit_events ALTER COLUMN hash SET NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS audit_events_chain_uq ON audit_events (tenant_id, chain_seq);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_events_chain() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  l_seq bigint;
  l_hash text;
BEGIN
  -- un lock consultivo per organizzazione: gli inserimenti della stessa catena si mettono in fila fino al commit
  PERFORM pg_advisory_xact_lock(hashtextextended('agh-chain:audit:' || NEW.tenant_id::text, 0));
  SELECT chain_seq, hash INTO l_seq, l_hash FROM audit_events WHERE tenant_id = NEW.tenant_id ORDER BY chain_seq DESC LIMIT 1;
  NEW.chain_seq := coalesce(l_seq, 0) + 1;
  NEW.prev_hash := l_hash;
  NEW.hash := agh_chain_hash(NEW.prev_hash, audit_event_canon(NEW));
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_events_chain BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_events_chain();
--> statement-breakpoint
-- anche con session_replication_role = replica: la catena e il divieto di modifica valgono sempre
ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_chain;
--> statement-breakpoint
ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_no_update;
--> statement-breakpoint
ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_no_delete;
--> statement-breakpoint
ALTER TABLE audit_events ENABLE ALWAYS TRIGGER audit_events_no_truncate;
--> statement-breakpoint

-- ---------------------------------------------------------------- 4. security_events
ALTER TABLE security_events ADD COLUMN IF NOT EXISTS chain_key text;
--> statement-breakpoint
ALTER TABLE security_events ADD COLUMN IF NOT EXISTS chain_seq bigint;
--> statement-breakpoint
ALTER TABLE security_events ADD COLUMN IF NOT EXISTS prev_hash text;
--> statement-breakpoint
ALTER TABLE security_events ADD COLUMN IF NOT EXISTS hash text;
--> statement-breakpoint
-- riga canonica: l'identità dell'evento aggregato (non il contatore né l'ultimo istante, che crescono per costruzione)
CREATE OR REPLACE FUNCTION security_event_canon(r security_events) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_array(r.chain_key, r.chain_seq, r.id, r.agg_key, agh_us(r.bucket_start), r.kind, r.tenant_id, r.user_id, r.source_ip, agh_us(r.first_at))::text
$$;
--> statement-breakpoint
DO $$
DECLARE
  s security_events;
  cur text := NULL;
  prev text;
  n bigint;
BEGIN
  FOR s IN SELECT * FROM security_events ORDER BY coalesce(tenant_id::text, '-'), first_at, id LOOP
    s.chain_key := coalesce(s.tenant_id::text, '-');
    IF cur IS DISTINCT FROM s.chain_key THEN
      cur := s.chain_key;
      prev := NULL;
      n := 0;
    END IF;
    n := n + 1;
    s.chain_seq := n;
    s.prev_hash := prev;
    s.hash := agh_chain_hash(prev, security_event_canon(s));
    UPDATE security_events SET chain_key = s.chain_key, chain_seq = s.chain_seq, prev_hash = s.prev_hash, hash = s.hash WHERE id = s.id;
    prev := s.hash;
  END LOOP;
END
$$;
--> statement-breakpoint
ALTER TABLE security_events ALTER COLUMN chain_key SET NOT NULL;
--> statement-breakpoint
ALTER TABLE security_events ALTER COLUMN chain_seq SET NOT NULL;
--> statement-breakpoint
ALTER TABLE security_events ALTER COLUMN hash SET NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS security_events_chain_uq ON security_events (chain_key, chain_seq);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION security_events_chain() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  l_seq bigint;
  l_hash text;
BEGIN
  NEW.chain_key := coalesce(NEW.tenant_id::text, '-');
  PERFORM pg_advisory_xact_lock(hashtextextended('agh-chain:security:' || NEW.chain_key, 0));
  SELECT chain_seq, hash INTO l_seq, l_hash FROM security_events WHERE chain_key = NEW.chain_key ORDER BY chain_seq DESC LIMIT 1;
  IF l_seq IS NULL THEN
    -- segmento chiuso per conservazione: si riparte dall'àncora
    SELECT through_seq, through_hash INTO l_seq, l_hash FROM event_chain_anchors
      WHERE chain_table = 'security_events' AND chain_key = NEW.chain_key ORDER BY through_seq DESC LIMIT 1;
  END IF;
  NEW.chain_seq := coalesce(l_seq, 0) + 1;
  NEW.prev_hash := l_hash;
  NEW.hash := agh_chain_hash(NEW.prev_hash, security_event_canon(NEW));
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER security_events_chain BEFORE INSERT ON security_events FOR EACH ROW EXECUTE FUNCTION security_events_chain();
--> statement-breakpoint
ALTER TABLE security_events ENABLE ALWAYS TRIGGER security_events_chain;
--> statement-breakpoint
-- aggiornamenti: solo i campi dell'aggregazione (contatore, ultimo istante, impronta dell'identificativo, user agent mancante)
CREATE OR REPLACE FUNCTION security_events_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF security_event_canon(NEW) IS DISTINCT FROM security_event_canon(OLD) OR NEW.hash IS DISTINCT FROM OLD.hash
       OR NEW.prev_hash IS DISTINCT FROM OLD.prev_hash OR NEW.count < OLD.count
       OR (OLD.user_agent IS NOT NULL AND NEW.user_agent IS DISTINCT FROM OLD.user_agent) THEN
      RAISE EXCEPTION 'security_events: si aggiornano solo contatore e ultimo istante (catena delle impronte)' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  -- DELETE: solo la chiusura di un segmento per conservazione, con l'àncora già registrata
  IF coalesce(current_setting('app.chain_segment_close', true), '') <> 'on' OR NOT EXISTS (
       SELECT 1 FROM event_chain_anchors a WHERE a.chain_table = 'security_events' AND a.chain_key = OLD.chain_key AND a.through_seq >= OLD.chain_seq) THEN
    RAISE EXCEPTION 'security_events: si eliminano solo segmenti chiusi con un''àncora (conservazione)' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER security_events_guard BEFORE UPDATE OR DELETE ON security_events FOR EACH ROW EXECUTE FUNCTION security_events_guard();
--> statement-breakpoint
ALTER TABLE security_events ENABLE ALWAYS TRIGGER security_events_guard;
--> statement-breakpoint
CREATE TRIGGER security_events_no_truncate BEFORE TRUNCATE ON security_events FOR EACH STATEMENT EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
ALTER TABLE security_events ENABLE ALWAYS TRIGGER security_events_no_truncate;
--> statement-breakpoint
-- conservazione come «chiusura di segmento»: per ogni catena si elimina il PREFISSO di righe più vecchie del limite,
-- dopo aver registrato l'àncora con l'impronta dell'ultima riga eliminata; mai meno di 30 giorni
CREATE OR REPLACE FUNCTION security_events_close_segment(p_cutoff timestamptz) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  k text;
  x bigint;
  h text;
  c integer;
  total integer := 0;
BEGIN
  IF p_cutoff > now() - interval '30 days' THEN
    RAISE EXCEPTION 'conservazione: non si eliminano eventi di sicurezza più recenti di 30 giorni' USING ERRCODE = 'insufficient_privilege';
  END IF;
  FOR k IN SELECT DISTINCT chain_key FROM security_events LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('agh-chain:security:' || k, 0));
    SELECT coalesce((SELECT min(chain_seq) - 1 FROM security_events WHERE chain_key = k AND last_at >= p_cutoff),
                    (SELECT max(chain_seq) FROM security_events WHERE chain_key = k)) INTO x;
    SELECT hash INTO h FROM security_events WHERE chain_key = k AND chain_seq = x;
    IF h IS NULL THEN CONTINUE; END IF;
    SELECT count(*) INTO c FROM security_events WHERE chain_key = k AND chain_seq <= x;
    IF c = 0 THEN CONTINUE; END IF;
    INSERT INTO event_chain_anchors (chain_table, chain_key, through_seq, through_hash, deleted_count) VALUES ('security_events', k, x, h, c);
    PERFORM set_config('app.chain_segment_close', 'on', true);
    DELETE FROM security_events WHERE chain_key = k AND chain_seq <= x;
    PERFORM set_config('app.chain_segment_close', '', true);
    total := total + c;
  END LOOP;
  RETURN total;
END;
$$;
--> statement-breakpoint
-- ---------------------------------------------------------------- 5. riaperture motivate del tetto delle riduzioni
CREATE TABLE IF NOT EXISTS reduction_reopenings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  category text NOT NULL,
  reduction_key text NOT NULL,
  task_id uuid NOT NULL,
  reopened_by uuid NOT NULL REFERENCES users(id),
  rationale text NOT NULL CHECK (length(rationale) >= 20),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS reduction_reopenings_key_idx ON reduction_reopenings (tenant_id, category, reduction_key, created_at DESC);
--> statement-breakpoint
CREATE TRIGGER reduction_reopenings_append_only BEFORE UPDATE OR DELETE ON reduction_reopenings FOR EACH ROW EXECUTE FUNCTION agh_chain_append_only();
--> statement-breakpoint
ALTER TABLE reduction_reopenings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE reduction_reopenings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON reduction_reopenings USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT ON reduction_reopenings TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON reduction_reopenings FROM agh_app;
    GRANT SELECT, INSERT, UPDATE ON job_item_failures TO agh_app;
    REVOKE DELETE, TRUNCATE ON job_item_failures FROM agh_app;
    GRANT SELECT ON event_chain_anchors TO agh_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON event_chain_anchors FROM agh_app;
    GRANT SELECT, INSERT ON event_chain_checks TO agh_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON event_chain_checks FROM agh_app;
    REVOKE DELETE ON security_events FROM agh_app;
    GRANT EXECUTE ON FUNCTION security_events_close_segment(timestamptz) TO agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
