-- MVP 3 — giro 35 (R32-1), compagna della migrazione 0065 di Drizzle (drizzle/0065_giro35_search_path_temp.sql).
-- Le migrazioni di MVP 3 si applicano SEMPRE dopo quelle di Drizzle: le funzioni PL/pgSQL create da 0020–0027 (controlli e
-- trigger di MVP 3) su un'installazione nuova nascono DOPO la 0065 e non ne ricevono la correzione. Qui la stessa regola:
-- `search_path = public, pg_temp` (schema esplicito, `pg_temp` per ultimo) per ogni funzione SECURITY DEFINER e ogni
-- funzione PL/pgSQL dello schema `public` (non di un'estensione). Ripetibile; nessun dato toccato.

DO $$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig, pg_get_userbyid(p.proowner) AS owner
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind IN ('f', 'p')
      AND (p.prosecdef OR p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql'))
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  LOOP
    IF pg_has_role(current_user, f.owner, 'USAGE') OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
      EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', f.sig);
    ELSE
      RAISE WARNING 'funzione % non modificata: appartiene a %', f.sig, f.owner;
    END IF;
  END LOOP;
END
$$;
