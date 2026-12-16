-- Migrazione 0056 — giro 26 (T-233). CONVERSIONE DI DATI DICHIARATA (nessuna colonna nuova).
--
-- Un collegamento spedito per e-mail a un indirizzo scelto da un'altra persona non prova che la persona controlli la
-- casella. Fino al giro 25 aprirlo segnava l'indirizzo come confermato e rendeva «pulite» le credenziali
-- (credentials_source = 'email'). Da ora:
-- 1. auth_tokens.delivery: 'email' diventa 'email_unconfirmed' (i collegamenti ancora aperti non danno credenziali pulite);
--    i nuovi valori sono 'email_confirmed' (indirizzo già confermato dalla persona), 'email_unconfirmed', 'handover'.
-- 2. auth_accounts.credentials_source: 'email' diventa 'email_unconfirmed' (non si sa se l'indirizzo fosse confermato
--    quando il collegamento è partito: si sceglie il caso prudente).
-- 3. auth_accounts.email_confirmed_at torna NULLO per chi non ha credenziali di consegna: le conferme registrate prima
--    potevano venire da sessioni nate da credenziali altrui (giro 24) o dall'apertura automatica (giro 25). La persona
--    lo conferma di nuovo dopo un collegamento consegnato di persona; l'unico effetto è che, fino ad allora, un
--    collegamento per e-mail fa origine verso chi ha scelto l'indirizzo.

UPDATE auth_tokens SET delivery = 'email_unconfirmed' WHERE delivery = 'email';
--> statement-breakpoint
UPDATE auth_accounts SET credentials_source = 'email_unconfirmed' WHERE credentials_source = 'email';
--> statement-breakpoint
UPDATE auth_accounts SET email_confirmed_at = NULL WHERE email_confirmed_at IS NOT NULL AND coalesce(credentials_source, '') <> 'handover';
