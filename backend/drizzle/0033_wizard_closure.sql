-- audit-0.11.0 (giro 18, voce 21) — una sessione del Wizard chiusa porta chi l'ha chiusa, quando e perché.
-- Prima il motivo si leggeva solo dal titolo dell'avviso all'autore (tagliato a 300 caratteri).
-- `closed_kind`: closed_without_submit (chiusa senza invio dall'autore o da un'altra persona) · prohibited_rejected ·
-- prohibited_suspended (decisione sul possibile uso vietato) · review_cancelled (impiego uscito dallo stato attivo) ·
-- expired (scaduta senza attività: nessuna persona).
-- Le sessioni già chiuse si completano dal registro (stesso evento che le ha chiuse).

ALTER TABLE wizard_sessions ADD COLUMN IF NOT EXISTS closed_by uuid REFERENCES users(id);
--> statement-breakpoint
ALTER TABLE wizard_sessions ADD COLUMN IF NOT EXISTS closed_at timestamptz;
--> statement-breakpoint
ALTER TABLE wizard_sessions ADD COLUMN IF NOT EXISTS closed_reason text;
--> statement-breakpoint
ALTER TABLE wizard_sessions ADD COLUMN IF NOT EXISTS closed_kind text;
--> statement-breakpoint
ALTER TABLE wizard_sessions ADD CONSTRAINT wizard_sessions_closed_kind_chk
  CHECK (closed_kind IS NULL OR closed_kind IN ('closed_without_submit', 'prohibited_rejected', 'prohibited_suspended', 'review_cancelled', 'expired'));
--> statement-breakpoint
UPDATE wizard_sessions s
   SET closed_by = e.actor_id, closed_at = e.occurred_at, closed_reason = e.rationale,
       closed_kind = CASE e.action
         WHEN 'wizard.session_closed' THEN 'closed_without_submit'
         WHEN 'wizard.session_expired' THEN 'expired'
         WHEN 'wizard.review_cancelled' THEN 'review_cancelled'
         WHEN 'wizard.closed' THEN CASE WHEN e.after ->> 'action' = 'suspend' THEN 'prohibited_suspended' ELSE 'prohibited_rejected' END
       END
  FROM (
    SELECT DISTINCT ON (entity_id) entity_id, tenant_id, actor_id, occurred_at, rationale, action, after
      FROM audit_events
     WHERE entity_type = 'wizard_session'
       AND action IN ('wizard.session_closed', 'wizard.session_expired', 'wizard.review_cancelled', 'wizard.closed')
     ORDER BY entity_id, seq DESC
  ) e
 WHERE s.id = e.entity_id AND s.tenant_id = e.tenant_id
   AND s.status IN ('abbandonata', 'scaduta', 'chiusa') AND s.closed_kind IS NULL;
