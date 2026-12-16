-- Migrazione 0054 — giro 24 (T-230, T-231). NESSUNA CONVERSIONE DI DATI: un valore nuovo del tipo dei ruoli e due
-- colonne nuove sugli account di accesso; nessuna riga esistente riscritta.
--
-- 1. user_role += 'access_admin' (T-230): «amministratore degli accessi» SENZA ruolo di governo. Gestisce solo persone,
--    nomine e credenziali (il server rifiuta ogni altra rotta con 403 ACCESS_ADMIN_ONLY); non può essere parte di una
--    decisione di governo, quindi le origini che genera (creazione, invito, nomina) non tolgono a nessuno la possibilità
--    di decidere. È il ruolo predefinito del comando di primo avvio `auth:create-admin`.
--    Nota: il valore nuovo non si usa in questa migrazione (PostgreSQL non lo ammette nella stessa transazione).
-- 2. auth_accounts.email_chosen_by (T-231): chi ha scelto l'indirizzo e-mail dell'account (chi l'ha creato con
--    POST /users). Nullo per gli account precedenti e per quelli creati da riga di comando: per i precedenti vale l'origine
--    «create» già registrata.
-- 3. auth_accounts.email_confirmed_at (T-231): quando la persona ha confermato che l'indirizzo è il suo
--    (POST /me/email/confirm). Finché è nullo, un collegamento d'invito o di reimpostazione spedito «per e-mail» a quel
--    indirizzo conta come collegamento che torna a chi l'ha scelto: origine (`invite` o `credential_reset`, rif.
--    `email_unconfirmed`), come quando il collegamento è mostrato a chi agisce.

ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'access_admin';
--> statement-breakpoint
ALTER TABLE auth_accounts ADD COLUMN IF NOT EXISTS email_chosen_by uuid REFERENCES users(id);
--> statement-breakpoint
ALTER TABLE auth_accounts ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
