-- Riprova OWASP (T-165, T-167): riautenticazione recente per le azioni forti e revoca dei dispositivi riconosciuti.
-- Solo aggiuntiva: due colonne nuove (con valore predefinito o nulle) e un indice; nessun dato esistente modificato.
--
-- auth_accounts.device_epoch: «epoca» dei dispositivi riconosciuti dell'account, firmata nel cookie `agh_device`.
--   Aumenta a ogni cambio o reimpostazione della password, cambio dei fattori, azzeramento del secondo fattore,
--   disattivazione e «esci da tutti i dispositivi»: i cookie emessi prima smettono di valere (T-167).
-- auth_sessions.reauthenticated_at: ultima conferma dell'identità (password, e codice se il secondo fattore è attivo)
--   dentro la sessione. Con la data di creazione della sessione stabilisce se l'autenticazione è «recente» (T-165).

ALTER TABLE auth_accounts ADD COLUMN IF NOT EXISTS device_epoch integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS reauthenticated_at timestamptz;
--> statement-breakpoint
-- T-168: il tetto di righe nuove di security_events si conta nel database per finestra di 15 minuti
CREATE INDEX IF NOT EXISTS security_events_bucket_idx ON security_events (bucket_start);
--> statement-breakpoint
-- Contratto 0.9.4: istante di registrazione dell'evento del registro, distinto dalla data del fatto (`occurred_at`, che
-- può essere anteriore). Nullo per le righe già presenti (per loro la registrazione non è nota: vale occurred_at);
-- le righe nuove lo ricevono dal database. Nessuna riga esistente viene toccata (il registro resta append-only).
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS recorded_at timestamptz;
--> statement-breakpoint
ALTER TABLE audit_events ALTER COLUMN recorded_at SET DEFAULT now();
