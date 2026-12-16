-- Giro 36: il primo avvio non deve più comparire come «cambio fatto direttamente nel database».
-- Ogni riga NUOVA di audit_events riceve dal database anche l'utente del database che l'ha scritta: `db_session_user`
-- (session_user, cioè l'utente con cui ci si è collegati; non cambia dentro le funzioni SECURITY DEFINER e un utente
-- normale non lo può cambiare). La scrive lo stesso trigger BEFORE INSERT del giro 32, qualunque valore arrivi: chi
-- scrive con le credenziali dell'applicazione (agh_app) non può dichiararsi proprietario dello schema.
-- Serve alla vista «Sicurezza degli accessi» per riconoscere in modo sicuro l'evento `auth.admin_bootstrapped` scritto
-- dal comando di primo avvio o di recupero (che girano SOLO come proprietario dello schema): un evento uguale scritto da
-- agh_app non copre nessun cambio e non si presenta come installazione.
-- Non entra nella riga canonica della catena (audit_event_canon resta com'è): le impronte non cambiano.
-- CONVERSIONE DEI DATI: nessuna. Le righe già scritte restano con db_session_user nullo: il registro non si riscrive.
-- Ordine: dopo 0066.

ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS db_session_user text;
--> statement-breakpoint
-- search_path con pg_temp in fondo, come tutte le funzioni dopo la 0065
CREATE OR REPLACE FUNCTION agh_audit_tx_stamp() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  -- transazione e utente del database li scrive il database, qualunque valore arrivi
  NEW.db_txid := txid_current();
  NEW.db_tx_started_at := now();
  NEW.db_session_user := session_user;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_audit_tx_stamp() FROM PUBLIC;
