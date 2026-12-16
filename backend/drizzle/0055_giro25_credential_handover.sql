-- Migrazione 0055 — giro 25 (T-232). NESSUNA CONVERSIONE DI DATI: tre colonne nuove, nessuna riga esistente riscritta.
--
-- 1. auth_accounts.credentials_handover_at: istante in cui, alla promozione a un ruolo di governo o ad amministratore, le
--    credenziali di una persona passate da qualcun altro (origine create/invite/credential_reset/link_delivered/
--    recovery_after_wait) sono state AZZERATE (password, secondo fattore, sessioni, collegamenti). Finché non è nullo la
--    persona non entra e non è scelta per decidere; si azzera quando imposta la password con il collegamento nuovo.
-- 2. auth_accounts.credentials_source: da quale collegamento viene la password attuale: 'email' (spedito all'indirizzo
--    della persona), 'handover' (collegamento nuovo dopo l'azzeramento), 'returned' (tornato a chi ha agito). Nullo per
--    gli account precedenti. L'indirizzo si conferma solo con 'email' o 'handover' (T-231, punto 4 del giro 25).
-- 3. auth_tokens.delivery: come è stato consegnato il collegamento ('email' | 'handover'; nullo = tornato a chi agisce).

ALTER TABLE auth_accounts ADD COLUMN IF NOT EXISTS credentials_handover_at timestamptz;
--> statement-breakpoint
ALTER TABLE auth_accounts ADD COLUMN IF NOT EXISTS credentials_source text;
--> statement-breakpoint
ALTER TABLE auth_tokens ADD COLUMN IF NOT EXISTS delivery text;
