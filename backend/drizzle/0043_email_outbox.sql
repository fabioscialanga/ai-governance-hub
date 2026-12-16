-- Invio delle e-mail (coda d'uscita). NESSUNA CONVERSIONE DI DATI: solo tabelle nuove, indici, permessi.
--
-- 1. `email_outbox`: coda d'uscita. Le righe nascono nella STESSA transazione che crea l'avviso (o il collegamento
--    d'accesso) e le svuota il lavoro d'invio (src/email/worker.ts) con ritentativi e isolamento degli errori. Nessun
--    testo scritto dalle persone: solo il tipo di evento, il tipo di collegamento e parametri scritti dal server; il
--    testo dell'e-mail si compone all'invio da modelli fissi. Il collegamento d'accesso (token) sta cifrato in
--    `secret_enc` solo finché l'e-mail non è partita o abbandonata (vincolo: a esito chiuso è sempre vuoto).
--    L'indirizzo non si copia qui: si legge all'invio dall'account della persona.
-- 2. `notification_preferences`: preferenza di invio per e-mail della persona (`urgent` predefinito; `daily`, `all`,
--    `none`). Gli avvisi di sicurezza partono sempre, qualunque sia la preferenza (regola nel codice).
-- agh_app: lettura, inserimento e aggiornamento; mai cancellazione.

CREATE TABLE IF NOT EXISTS email_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('notification', 'digest', 'access_link', 'forgot_ack')),
  notification_id uuid REFERENCES notifications(id),
  event text NOT NULL CHECK (length(event) BETWEEN 1 AND 100),
  urgent boolean NOT NULL DEFAULT false,
  security boolean NOT NULL DEFAULT false,
  link_kind text CHECK (link_kind IS NULL OR length(link_kind) <= 40),
  link_id uuid,
  params jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (length(params::text) <= 1000),
  secret_enc text,
  dedupe_key text CHECK (dedupe_key IS NULL OR length(dedupe_key) <= 200),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  CHECK (secret_enc IS NULL OR kind = 'access_link'),
  CHECK (status IN ('pending', 'sending') OR secret_enc IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS email_outbox_dedupe_uq ON email_outbox (tenant_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS email_outbox_due_idx ON email_outbox (tenant_id, next_attempt_at) WHERE status IN ('pending', 'sending');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS email_outbox_rate_idx ON email_outbox (tenant_id, user_id, sent_at) WHERE sent_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS email_outbox_notification_idx ON email_outbox (notification_id) WHERE notification_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE email_outbox ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE email_outbox FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON email_outbox USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS notification_preferences (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  email text NOT NULL DEFAULT 'urgent' CHECK (email IN ('urgent', 'daily', 'all', 'none')),
  last_digest_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);
--> statement-breakpoint
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE notification_preferences FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON notification_preferences USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    GRANT SELECT, INSERT, UPDATE ON email_outbox TO agh_app;
    REVOKE DELETE, TRUNCATE ON email_outbox FROM agh_app;
    GRANT SELECT, INSERT, UPDATE ON notification_preferences TO agh_app;
    REVOKE DELETE, TRUNCATE ON notification_preferences FROM agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
