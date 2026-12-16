-- MVP 2, tappa 2 — contratto 0.9.1 (T-152): seconda linea del database più completa. Migrazione ADDITIVA: sostituisce
-- solo le due funzioni dei trigger creati dalla 0012 (stessi nomi, stessi trigger), nessun dato toccato.
-- Contestazione: dopo l'invio non si riscrivono più nemmeno i cinque elementi, il termine della richiesta e l'importo.
CREATE OR REPLACE FUNCTION mvp2_vendor_dispute_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
     OR NEW.contract_id IS DISTINCT FROM OLD.contract_id OR NEW.contest_deadline IS DISTINCT FROM OLD.contest_deadline
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (OLD.sent_at IS NOT NULL AND (
          NEW.sent_at IS DISTINCT FROM OLD.sent_at OR NEW.sent_late IS DISTINCT FROM OLD.sent_late OR NEW.sent_channel IS DISTINCT FROM OLD.sent_channel
          OR NEW.fact IS DISTINCT FROM OLD.fact OR NEW.effect IS DISTINCT FROM OLD.effect OR NEW.clause_ref IS DISTINCT FROM OLD.clause_ref
          OR NEW.requests IS DISTINCT FROM OLD.requests OR NEW.evidence_document_ids IS DISTINCT FROM OLD.evidence_document_ids
          OR NEW.request_due_date IS DISTINCT FROM OLD.request_due_date OR NEW.penalty_amount IS DISTINCT FROM OLD.penalty_amount)) THEN
    RAISE EXCEPTION 'codice, termine di contestazione, invio registrato e testo inviato non si modificano' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Misure: oltre ai valori, anche nota sulla fonte, scostamento, riconciliazione, base della violazione, esclusioni e autore.
CREATE OR REPLACE FUNCTION mvp2_vendor_measurement_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.sla_id IS DISTINCT FROM OLD.sla_id OR NEW.period IS DISTINCT FROM OLD.period OR NEW.vendor_value IS DISTINCT FROM OLD.vendor_value
     OR NEW.own_value IS DISTINCT FROM OLD.own_value OR NEW.measured_at IS DISTINCT FROM OLD.measured_at OR NEW.breach IS DISTINCT FROM OLD.breach
     OR NEW.contest_due_date IS DISTINCT FROM OLD.contest_due_date OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.source_note IS DISTINCT FROM OLD.source_note OR NEW.deviation IS DISTINCT FROM OLD.deviation OR NEW.reconciled IS DISTINCT FROM OLD.reconciled
     OR NEW.breach_basis IS DISTINCT FROM OLD.breach_basis OR NEW.exclusions_applied IS DISTINCT FROM OLD.exclusions_applied
     OR NEW.recorded_by IS DISTINCT FROM OLD.recorded_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'una misura registrata non si modifica' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
