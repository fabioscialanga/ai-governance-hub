-- Eseguito una sola volta alla creazione del volume.
-- agh_owner (superuser del container) possiede lo schema ed esegue migrazioni e seed.
-- agh_app è l'utente con cui gira il server: NON superuser, quindi soggetto a Row-Level Security,
-- e senza UPDATE/DELETE sul registro eventi (i GRANT sono nelle migrazioni).
-- Giro 38: la migrazione 0069 toglie ad agh_app anche INSERT/UPDATE su tenant_mail_settings (resta solo l'esito della
-- prova di invio); la posta dell'organizzazione si cambia solo con la funzione agh_mail_settings_write().
CREATE ROLE agh_app LOGIN PASSWORD 'agh_app_dev' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE DATABASE agh_test OWNER agh_owner;
GRANT CONNECT ON DATABASE agh TO agh_app;
GRANT CONNECT ON DATABASE agh_test TO agh_app;
-- giro 35 (R32-1): niente tabelle temporanee per il server (ombra delle tabelle vere). Lo toglie anche la migrazione 0065.
REVOKE TEMPORARY ON DATABASE agh FROM PUBLIC;
REVOKE TEMPORARY ON DATABASE agh_test FROM PUBLIC;
