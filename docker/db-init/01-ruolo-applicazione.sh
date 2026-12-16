#!/bin/sh
# Installazione con Docker (docker-compose.yml nella radice): eseguito UNA volta, quando il volume del database è
# nuovo. Crea l'utente con cui gira il server, `agh_app`: non superutente, quindi soggetto alla sicurezza per riga
# (RLS), senza modifiche al registro (i permessi sulle tabelle li danno le migrazioni). La password arriva dal file
# .env (AGH_DB_APP_PASSWORD, generata da scripts/setup-env.mjs) e passa a psql come variabile, mai dentro il testo SQL.
# Giro 38: la migrazione 0069 toglie ad agh_app la scrittura diretta della posta dell'organizzazione
# (tenant_mail_settings); la si cambia solo con la funzione del database agh_mail_settings_write().
# Lo script può essere letto con «.» dall'entrypoint dell'immagine postgres: niente «set -u» né variabili globali.
if [ -z "${AGH_DB_APP_PASSWORD:-}" ]; then
  echo "AGH_DB_APP_PASSWORD mancante: esegui prima «node scripts/setup-env.mjs»" >&2
  exit 1
fi
psql -v ON_ERROR_STOP=1 -v app_pw="$AGH_DB_APP_PASSWORD" -v db="$POSTGRES_DB" --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'EOSQL'
CREATE ROLE agh_app LOGIN PASSWORD :'app_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT CONNECT ON DATABASE :"db" TO agh_app;
-- giro 35 (R32-1): niente tabelle temporanee per il server (potrebbero fare da «ombra» alle tabelle vere). Lo toglie
-- anche la migrazione 0065, per le installazioni già esistenti.
REVOKE TEMPORARY ON DATABASE :"db" FROM PUBLIC;
REVOKE TEMPORARY ON DATABASE :"db" FROM agh_app;
EOSQL
