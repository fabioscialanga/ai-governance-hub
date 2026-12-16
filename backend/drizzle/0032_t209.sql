-- audit-0.10.3 (diciassettesima riprova) — T-209: la conservazione degli eventi di sicurezza non si può usare per
-- cancellare gli eventi recenti.
-- Prima: con le credenziali agh_app si poteva retrodatare `last_at` (il guardiano non lo controllava) e poi chiamare
-- `security_events_close_segment(now() - 31 giorni)`: sparivano gli eventi di oggi, con àncore che sembravano normali.
-- Ora:
--  1) dopo l'inserimento cambiano solo `count` (sale di 1..10 per volta) e `last_at` (non scende, e solo vicino a ora);
--     ogni altro campo (anche user agent e impronta dell'identificativo) resta com'era;
--  2) all'inserimento `first_at` e `last_at` devono essere vicini a ora (non si inseriscono righe «vecchie»);
--  3) una riga è vecchia solo se lo sono sia `first_at` sia `last_at`;
--  4) la chiusura non è più eseguibile da agh_app: il giro orario chiama `security_events_retention_purge()` senza
--     argomenti, con la soglia letta da `security_retention_settings` (scrivibile solo dal proprietario, 30–400 giorni);
--  5) l'àncora dice quante righe, da quale a quale posizione e di quale intervallo di tempo, e con quale soglia.

CREATE OR REPLACE FUNCTION security_events_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  margin constant interval := interval '5 minutes';
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'count' - 'last_at') IS DISTINCT FROM (to_jsonb(OLD) - 'count' - 'last_at') THEN
      RAISE EXCEPTION 'security_events: si aggiornano solo contatore e ultimo istante (catena delle impronte)' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.count < OLD.count OR NEW.count > OLD.count + 10 THEN
      RAISE EXCEPTION 'security_events: il contatore sale soltanto, di poco per volta' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.last_at IS DISTINCT FROM OLD.last_at
       AND (NEW.last_at < OLD.last_at OR NEW.last_at < now() - margin OR NEW.last_at > now() + margin) THEN
      RAISE EXCEPTION 'security_events: l''ultimo istante non torna indietro e vale solo «adesso»' USING ERRCODE = 'insufficient_privilege';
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
-- inserimento: niente righe «già vecchie» (istanti vicini a ora, contatore 1)
CREATE OR REPLACE FUNCTION security_events_fresh() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  margin constant interval := interval '5 minutes';
BEGIN
  IF NEW.first_at < now() - margin OR NEW.first_at > now() + margin OR NEW.last_at < now() - margin OR NEW.last_at > now() + margin
     OR NEW.last_at < NEW.first_at OR NEW.count <> 1 THEN
    RAISE EXCEPTION 'security_events: un evento nuovo ha istanti di adesso e contatore 1' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER security_events_fresh BEFORE INSERT ON security_events FOR EACH ROW EXECUTE FUNCTION security_events_fresh();
--> statement-breakpoint
ALTER TABLE security_events ENABLE ALWAYS TRIGGER security_events_fresh;
--> statement-breakpoint
-- àncore più parlanti (le righe già scritte restano con i campi nuovi vuoti)
ALTER TABLE event_chain_anchors ADD COLUMN IF NOT EXISTS from_seq bigint;
--> statement-breakpoint
ALTER TABLE event_chain_anchors ADD COLUMN IF NOT EXISTS oldest_at timestamptz;
--> statement-breakpoint
ALTER TABLE event_chain_anchors ADD COLUMN IF NOT EXISTS newest_at timestamptz;
--> statement-breakpoint
ALTER TABLE event_chain_anchors ADD COLUMN IF NOT EXISTS cutoff timestamptz;
--> statement-breakpoint
-- soglia di conservazione: una riga, scrivibile solo dal proprietario
CREATE TABLE IF NOT EXISTS security_retention_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  retention_days integer NOT NULL DEFAULT 90 CHECK (retention_days BETWEEN 30 AND 400),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
INSERT INTO security_retention_settings (id, retention_days) VALUES (true, 90) ON CONFLICT (id) DO NOTHING;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION security_events_close_segment(p_cutoff timestamptz) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  k text;
  x bigint;
  h text;
  c integer;
  lo bigint;
  oldest timestamptz;
  newest timestamptz;
  total integer := 0;
BEGIN
  IF p_cutoff > now() - interval '30 days' THEN
    RAISE EXCEPTION 'conservazione: non si eliminano eventi di sicurezza più recenti di 30 giorni' USING ERRCODE = 'insufficient_privilege';
  END IF;
  FOR k IN SELECT DISTINCT chain_key FROM security_events LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('agh-chain:security:' || k, 0));
    -- prefisso della catena fatto solo di righe vecchie: sia il primo sia l'ultimo istante prima della soglia
    SELECT coalesce((SELECT min(chain_seq) - 1 FROM security_events WHERE chain_key = k AND (last_at >= p_cutoff OR first_at >= p_cutoff)),
                    (SELECT max(chain_seq) FROM security_events WHERE chain_key = k)) INTO x;
    SELECT hash INTO h FROM security_events WHERE chain_key = k AND chain_seq = x;
    IF h IS NULL THEN CONTINUE; END IF;
    SELECT count(*), min(chain_seq), min(first_at), max(last_at) INTO c, lo, oldest, newest FROM security_events WHERE chain_key = k AND chain_seq <= x;
    IF c = 0 THEN CONTINUE; END IF;
    INSERT INTO event_chain_anchors (chain_table, chain_key, through_seq, through_hash, deleted_count, from_seq, oldest_at, newest_at, cutoff)
      VALUES ('security_events', k, x, h, c, lo, oldest, newest, p_cutoff);
    PERFORM set_config('app.chain_segment_close', 'on', true);
    DELETE FROM security_events WHERE chain_key = k AND chain_seq <= x;
    PERFORM set_config('app.chain_segment_close', '', true);
    total := total + c;
  END LOOP;
  RETURN total;
END;
$$;
--> statement-breakpoint
-- l'unica porta per l'applicazione: nessun argomento, soglia dal database
CREATE OR REPLACE FUNCTION security_events_retention_purge() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d integer;
BEGIN
  SELECT retention_days INTO d FROM security_retention_settings WHERE id;
  RETURN security_events_close_segment(now() - make_interval(days => greatest(coalesce(d, 90), 30)));
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION security_events_close_segment(timestamptz) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION security_events_retention_purge() FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    REVOKE EXECUTE ON FUNCTION security_events_close_segment(timestamptz) FROM agh_app;
    GRANT EXECUTE ON FUNCTION security_events_retention_purge() TO agh_app;
    GRANT SELECT ON security_retention_settings TO agh_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON security_retention_settings FROM agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
