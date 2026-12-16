-- Migrazione 0065 (giro 35, R32-1, Media). Verifica: docs/sicurezza/06-verifica-owasp.md §0 e §0.AE.
--
-- Il difetto: PostgreSQL cerca le tabelle temporanee della sessione (`pg_temp`) PRIMA di tutto, anche dentro una funzione
-- con `SET search_path = public`, se `pg_temp` non è scritto in fondo. Con le credenziali `agh_app` bastava creare una
-- tabella temporanea `audit_events` (o `access_mode_proposals`, `users`…) e i controlli e gli eventi scritti dalle
-- funzioni e dai trigger del database finivano lì e sparivano.
--
-- Due difese, tutte e due (una non basta all'altra):
-- 1. TUTTE le funzioni SECURITY DEFINER dello schema `public`, e tutte le funzioni PL/pgSQL (i trigger e i controlli che
--    leggono o scrivono tabelle per nome), ricevono `search_path = public, pg_temp`: schema esplicito, `pg_temp` per
--    ultimo. Ciclo generale su `pg_proc`, non un elenco: vale anche per le funzioni che oggi non conosciamo. Le funzioni
--    di un'estensione restano come sono. Una prova (`test/giro35-*.test.ts`) fallisce se in futuro nasce una funzione
--    SECURITY DEFINER senza `pg_temp` in fondo.
-- 2. Il diritto TEMPORARY sul database si toglie a PUBLIC e ad `agh_app`: il server non usa tabelle temporanee (le
--    usano solo due test interni, con il proprietario dello schema, che lo conserva). Questo copre anche le funzioni SQL
--    semplici (non SECURITY DEFINER) e ogni nome senza schema che un domani sfuggisse al punto 1.
--    Serve il proprietario del database (o un superutente): con un altro utente PostgreSQL dà solo un avviso e il
--    diritto resta; per questo il punto 1 c'è comunque. Le nuove installazioni con Docker lo tolgono anche nello script
--    iniziale (docker/db-init, backend/docker/initdb).
--
-- CONVERSIONE DEI DATI: nessuna. Si applica a un database già alla 0064, con dati. Ripetibile.
-- Ordine: dopo 0064.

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
--> statement-breakpoint
DO $$
BEGIN
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM agh_app', current_database());
  END IF;
END
$$;
