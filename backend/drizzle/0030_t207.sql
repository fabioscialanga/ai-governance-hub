-- audit-0.10.1 (quindicesima riprova): la rinuncia alla penale che DECADE per mancanza di chi decide (T-205) si registra
-- come `lapsed`. Il vincolo originale (0012) ammetteva solo pending/approved/rejected: la decadenza col giro quotidiano
-- vero (`runDeadlineJob`) falliva sul vincolo e il giro di quel tenant si annullava. Trovato provando la decadenza
-- dopo 48 ore con il giro vero (prima era provata solo con il passo di decadenza isolato su altre categorie).
ALTER TABLE vendor_disputes DROP CONSTRAINT IF EXISTS vendor_disputes_penalty_waiver_status_check;
--> statement-breakpoint
ALTER TABLE vendor_disputes ADD CONSTRAINT vendor_disputes_penalty_waiver_status_check CHECK (penalty_waiver_status IN ('pending','approved','rejected','lapsed'));
