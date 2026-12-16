-- MVP 2, tappa 2 — contratto 0.9.2: allegati alla segnalazione di un problema del fornitore.
-- Solo aggiuntiva: una colonna con default, nessun dato esistente modificato.
ALTER TABLE "vendor_events" ADD COLUMN IF NOT EXISTS "document_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;
