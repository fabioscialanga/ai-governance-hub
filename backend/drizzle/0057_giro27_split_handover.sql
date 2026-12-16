-- Migrazione 0057 — giro 27 (T-235 e atti mancanti della tabella 09). NESSUNA CONVERSIONE DI DATI: colonne e valori
-- ammessi nuovi, nessuna riga esistente riscritta.
--
-- 1. CONSEGNA A CONOSCENZA DIVISA. Il collegamento di consegna (auth_tokens.delivery = 'handover') va a chi conferma;
--    per usarlo serve anche un CODICE DI ATTIVAZIONE monouso che ha un'altra persona (chi ha proposto) oppure che
--    parte per e-mail all'indirizzo confermato dalla persona. Del codice si conserva solo l'impronta (HMAC con chiave
--    derivata), mai il testo.
--    - proposal_id: proposta che ha prodotto il collegamento;
--    - code_via: 'proposer' (lo legge chi ha proposto, una volta) | 'email' (spedito alla persona);
--    - code_holder_id: chi tiene il codice (solo con 'proposer');
--    - code_hash: impronta del codice (nulla finché chi lo tiene non lo legge);
--    - code_shown_at: quando è stato mostrato (una sola volta);
--    - code_failures: tentativi sbagliati (al quinto il collegamento si annulla).
--    I collegamenti già aperti (nessun code_via) restano validi come prima: si chiudono da soli alla scadenza.
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS proposal_id uuid;
--> statement-breakpoint
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS code_via text;
--> statement-breakpoint
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS code_holder_id uuid REFERENCES users(id);
--> statement-breakpoint
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS code_hash text;
--> statement-breakpoint
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS code_shown_at timestamptz;
--> statement-breakpoint
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS code_failures integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_code_check;
--> statement-breakpoint
ALTER TABLE auth_tokens ADD CONSTRAINT auth_tokens_code_check CHECK (
  (code_via IS NULL AND code_holder_id IS NULL AND code_hash IS NULL)
  OR (code_via = 'proposer' AND code_holder_id IS NOT NULL)
  OR (code_via = 'email' AND code_holder_id IS NULL)
);
--> statement-breakpoint
ALTER TABLE auth_tokens DROP CONSTRAINT IF EXISTS auth_tokens_code_hash_check;
--> statement-breakpoint
ALTER TABLE auth_tokens ADD CONSTRAINT auth_tokens_code_hash_check CHECK (code_hash IS NULL OR code_hash ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
-- 2. Il codice per e-mail passa dalla coda delle e-mail come i collegamenti (cifrato, cancellato all'invio).
ALTER TABLE email_outbox DROP CONSTRAINT IF EXISTS email_outbox_kind_check;
--> statement-breakpoint
ALTER TABLE email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind IN ('notification', 'digest', 'access_link', 'forgot_ack', 'activation_code'));
--> statement-breakpoint
ALTER TABLE email_outbox DROP CONSTRAINT IF EXISTS email_outbox_check;
--> statement-breakpoint
ALTER TABLE email_outbox ADD CONSTRAINT email_outbox_check CHECK (secret_enc IS NULL OR kind IN ('access_link', 'activation_code'));
--> statement-breakpoint
-- 3. DISATTIVAZIONE di chi governa o amministra: proposta e conferma di una seconda persona (stesso punto unico).
ALTER TABLE role_proposals DROP CONSTRAINT IF EXISTS role_proposals_kind_check;
--> statement-breakpoint
ALTER TABLE role_proposals ADD CONSTRAINT role_proposals_kind_check CHECK (kind IN ('create', 'role', 'admin', 'invite', 'mfa_reset', 'disable'));
