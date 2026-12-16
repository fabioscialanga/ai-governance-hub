-- Giro 28 (T-237): la riattivazione di chi governa o amministra è una proposta in due persone (tipo `enable`).
-- Nessuna conversione di dati: si allarga solo il vincolo sui tipi di proposta.
ALTER TABLE role_proposals DROP CONSTRAINT IF EXISTS role_proposals_kind_check;
--> statement-breakpoint
ALTER TABLE role_proposals ADD CONSTRAINT role_proposals_kind_check CHECK (kind IN ('create', 'role', 'admin', 'invite', 'mfa_reset', 'disable', 'enable'));
