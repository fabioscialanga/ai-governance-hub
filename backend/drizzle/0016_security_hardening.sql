-- Verifica OWASP (giro 19, T-162): eventi di sicurezza con indirizzo di origine e user agent, aggregati e a scadenza.
-- Solo aggiuntiva: nessuna tabella o colonna esistente viene modificata.
--
-- Perché una tabella a parte e non colonne in `audit_events`: il registro dell'organizzazione è append-only e non si
-- cancella mai, mentre l'indirizzo IP è un dato personale da conservare per un tempo limitato
-- (SECURITY_EVENTS_RETENTION_DAYS, predefinito 90 giorni). Qui finiscono anche gli eventi senza account o senza tenant
-- (tentativi su e-mail inesistenti — solo HMAC dell'e-mail —, rifiuti CSRF, collegamenti sconosciuti).
-- Una riga per (tipo, tenant, utente, indirizzo) ogni 15 minuti con un contatore: nessuna riga per singola richiesta.
-- Nessuna RLS (come `auth_throttle`): righe di più tenant e senza tenant, scritte solo dal server, nessuna API le legge.

CREATE TABLE IF NOT EXISTS security_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agg_key text NOT NULL CHECK (agg_key ~ '^[0-9a-f]{64}$'),
  bucket_start timestamptz NOT NULL,
  kind text NOT NULL CHECK (length(kind) BETWEEN 1 AND 64),
  tenant_id uuid,
  user_id uuid,
  subject_hash text CHECK (subject_hash IS NULL OR subject_hash ~ '^[0-9a-f]{64}$'),
  source_ip text CHECK (source_ip IS NULL OR length(source_ip) <= 64),
  user_agent text CHECK (user_agent IS NULL OR length(user_agent) <= 256),
  count integer NOT NULL DEFAULT 1 CHECK (count >= 1),
  first_at timestamptz NOT NULL DEFAULT now(),
  last_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS security_events_agg_uq ON security_events (agg_key, bucket_start);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS security_events_last_idx ON security_events (last_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS security_events_ip_idx ON security_events (source_ip, last_at);
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON security_events TO agh_app;
    REVOKE TRUNCATE ON security_events FROM agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
