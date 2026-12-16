-- Migrazione 0044 — agilità crittografica della catena delle impronte e indici della pagina «Sicurezza degli accessi».
-- NESSUNA CONVERSIONE DI DATI: nessuna riga esistente viene ricalcolata, riscritta o toccata dai trigger.
--
-- 1. `audit_events.hash_alg` e `security_events.hash_alg`: con quale algoritmo è calcolata l'impronta della riga.
--    Colonna con valore predefinito costante 'sha256' (PostgreSQL ≥ 11: nessuna riscrittura della tabella e nessun
--    UPDATE, quindi i trigger «sola aggiunta» non scattano). Le righe già scritte risultano 'sha256', che è proprio
--    l'algoritmo con cui la 0031 le ha calcolate: la catena esistente resta INTEGRA così com'è.
-- 2. Le righe NUOVE usano l'algoritmo della sessione (`app.chain_hash`, impostato dal server da AUDIT_CHAIN_HASH;
--    senza, sha256). Ammessi: sha256, sha384, sha512, sha3-256, sha3-512 (gli sha3 con l'estensione pgcrypto).
--    Un valore fuori elenco fa fallire l'inserimento: mai un ripiego silenzioso.
-- 3. La verifica nel database (`agh_chain_range_ok`, usata da `agh_chain_progress_advance`) ricalcola ogni riga con il
--    SUO algoritmo: catene «miste» (prima sha256, poi sha512) si verificano senza ricalcolare le righe vecchie. Il corpo
--    è quello della 0039 con la sola chiamata dell'impronta cambiata.
-- 4. `event_chain_anchors.through_hash`: ammette impronte di 64, 96 o 128 cifre (sha384/sha512).
-- 5. Indici in sola lettura per `GET /security-events` (eventi di sicurezza per organizzazione e tempo; voci del
--    registro per organizzazione, tipo e tempo). Nota: la creazione dell'indice su `audit_events` blocca le scritture
--    sul registro per la sua durata (secondi su tabelle piccole): applicarla in una finestra tranquilla.

-- ---------------------------------------------------------------- 0. estensione per sha3 (facoltativa)
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pgcrypto;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pgcrypto non installabile (%): sha3-256 e sha3-512 non saranno disponibili per la catena', SQLERRM;
END
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------- 1. funzioni comuni
-- algoritmo delle righe nuove: dalla sessione, validato
CREATE OR REPLACE FUNCTION agh_chain_alg_now() RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  v text := lower(btrim(coalesce(current_setting('app.chain_hash', true), '')));
BEGIN
  IF v = '' THEN RETURN 'sha256'; END IF;
  IF v NOT IN ('sha256', 'sha384', 'sha512', 'sha3-256', 'sha3-512') THEN
    RAISE EXCEPTION 'catena delle impronte: algoritmo non ammesso (%)', left(v, 20) USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN v;
END;
$$;
--> statement-breakpoint
-- impronta con l'algoritmo indicato; con 'sha256' è identica a agh_chain_hash (0031). Algoritmo sconosciuto → NULL
-- (la verifica la vede come impronta che non corrisponde)
CREATE OR REPLACE FUNCTION agh_chain_hash_alg(p_alg text, prev text, canon text) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  m bytea := convert_to(coalesce(prev, '') || '|' || canon, 'UTF8');
BEGIN
  CASE p_alg
    WHEN 'sha256' THEN RETURN encode(sha256(m), 'hex');
    WHEN 'sha384' THEN RETURN encode(sha384(m), 'hex');
    WHEN 'sha512' THEN RETURN encode(sha512(m), 'hex');
    WHEN 'sha3-256', 'sha3-512' THEN RETURN encode(digest(m, p_alg), 'hex');
    ELSE RETURN NULL;
  END CASE;
END;
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------- 2. colonne (valore predefinito, nessun ricalcolo)
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS hash_alg text NOT NULL DEFAULT 'sha256'
  CONSTRAINT audit_events_hash_alg_chk CHECK (hash_alg IN ('sha256', 'sha384', 'sha512', 'sha3-256', 'sha3-512'));
--> statement-breakpoint
ALTER TABLE security_events ADD COLUMN IF NOT EXISTS hash_alg text NOT NULL DEFAULT 'sha256'
  CONSTRAINT security_events_hash_alg_chk CHECK (hash_alg IN ('sha256', 'sha384', 'sha512', 'sha3-256', 'sha3-512'));
--> statement-breakpoint

-- ---------------------------------------------------------------- 3. trigger: stesso corpo della 0031, algoritmo della sessione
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
  NEW.hash_alg := agh_chain_alg_now();
  NEW.hash := agh_chain_hash_alg(NEW.hash_alg, NEW.prev_hash, audit_event_canon(NEW));
  RETURN NEW;
END;
$$;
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
  NEW.hash_alg := agh_chain_alg_now();
  NEW.hash := agh_chain_hash_alg(NEW.hash_alg, NEW.prev_hash, security_event_canon(NEW));
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- i trigger restano quelli della 0031 (ENABLE ALWAYS): cambia solo il corpo delle funzioni

-- ---------------------------------------------------------------- 4. verifica nel database: ogni riga con il suo algoritmo
CREATE OR REPLACE FUNCTION agh_chain_range_ok(p_table text, p_key text, p_from bigint, p_to bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_cond text;
  l_canon text;
  l_bad bigint;
  l_lo bigint;
  l_first_prev text;
  l_expected text;
BEGIN
  IF p_table = 'audit_events' THEN l_cond := 'tenant_id = $1::uuid'; l_canon := 'audit_event_canon(a)';
  ELSIF p_table = 'security_events' THEN l_cond := 'chain_key = $1'; l_canon := 'security_event_canon(a)';
  ELSE RAISE EXCEPTION 'catena sconosciuta' USING ERRCODE = 'insufficient_privilege'; END IF;
  EXECUTE format($q$
    with r as (
      select chain_seq, prev_hash, hash, agh_chain_hash_alg(hash_alg, prev_hash, %s) as calc,
             lag(hash) over (order by chain_seq) as lh, lag(chain_seq) over (order by chain_seq) as ls
      from %I a where %s and chain_seq between $2 and $3)
    select count(*) filter (where calc is distinct from hash or (ls is not null and (chain_seq <> ls + 1 or prev_hash is distinct from lh))), min(chain_seq)
    from r $q$, l_canon, p_table, l_cond)
  INTO l_bad, l_lo USING p_key, p_from, p_to;
  IF l_lo IS NULL THEN RETURN true; END IF;
  IF l_bad > 0 THEN RETURN false; END IF;
  EXECUTE format('select prev_hash from %I a where %s and chain_seq = $2', p_table, l_cond) INTO l_first_prev USING p_key, l_lo;
  IF l_lo > 1 THEN
    EXECUTE format('select hash from %I a where %s and chain_seq = $2', p_table, l_cond) INTO l_expected USING p_key, l_lo - 1;
    IF l_expected IS NULL THEN
      SELECT through_hash INTO l_expected FROM event_chain_anchors WHERE chain_table = p_table AND chain_key = p_key AND through_seq = l_lo - 1 ORDER BY created_at DESC LIMIT 1;
    END IF;
    IF l_expected IS NULL THEN RETURN false; END IF;
  END IF;
  RETURN l_first_prev IS NOT DISTINCT FROM l_expected;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_chain_range_ok(text, text, bigint, bigint) FROM PUBLIC;
--> statement-breakpoint

-- ---------------------------------------------------------------- 5. àncore con impronte più lunghe
ALTER TABLE event_chain_anchors DROP CONSTRAINT IF EXISTS event_chain_anchors_through_hash_check;
--> statement-breakpoint
ALTER TABLE event_chain_anchors ADD CONSTRAINT event_chain_anchors_through_hash_check CHECK (through_hash ~ '^([0-9a-f]{64}|[0-9a-f]{96}|[0-9a-f]{128})$');
--> statement-breakpoint

-- ---------------------------------------------------------------- 6. indici della pagina «Sicurezza degli accessi»
CREATE INDEX IF NOT EXISTS security_events_tenant_last_idx ON security_events (tenant_id, last_at DESC) WHERE tenant_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS audit_events_tenant_action_time_idx ON audit_events (tenant_id, action, occurred_at DESC);
