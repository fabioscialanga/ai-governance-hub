-- Migrazione 0053 — giro 23 (T-229). NESSUNA CONVERSIONE DI DATI: due colonne nuove, nessuna riga esistente riscritta.
--
-- 1. tasks.decision_parties (jsonb, facoltativa): le PARTI IN CAUSA di una decisione rimasta senza persona ammessa
--    («manca una persona ammessa a decidere»), come coppie [id, motivo], PRIMA dell'espansione per origine. Servono a
--    rifare la scelta con la stessa regola quando chi governa gli accessi completa l'attività `decider_missing`: la
--    scelta riapplica le origini (nei due versi, 12 mesi) al momento della nuova scelta.
-- 2. role_appointments.recorded_at: istante reale del database in cui la nomina è stata registrata (predefinito now(),
--    scritto solo da agh_record_appointment, che non lo riceve dal chiamante). Le righe precedenti restano senza valore.
--    Non cambia la regola: è un controllo a posteriori. Una nomina «retrodatata» con le credenziali agh_app ha
--    appointed_at lontano da recorded_at; in produzione (REFERENCE_DATE vietata, orologio del server = orologio reale)
--    lo scarto si vede con una query sul registro. Il database NON può rifiutarla da solo: l'orologio del server è
--    spostabile in demo e test (REFERENCE_DATE) e il database non sa di quanto. Limite dichiarato in docs/sicurezza.

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS decision_parties jsonb;
--> statement-breakpoint
ALTER TABLE role_appointments ADD COLUMN IF NOT EXISTS recorded_at timestamptz;
--> statement-breakpoint
ALTER TABLE role_appointments ALTER COLUMN recorded_at SET DEFAULT now();
