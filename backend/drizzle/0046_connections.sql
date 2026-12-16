-- Collegamenti con altri sistemi (contratto col-0.1.0, versione minima: avvisi IN USCITA verso un canale della chat
-- aziendale). NESSUNA CONVERSIONE DI DATI: solo tabelle nuove, vincoli, trigger, funzioni e permessi.
--
-- 1. `integration_connections`: un collegamento per canale. L'indirizzo del canale è un SEGRETO: sta solo cifrato
--    (AES-256-GCM, chiave della piattaforma fuori dal database) in `secret_ciphertext`/`secret_nonce`. agh_app NON ha il
--    permesso di leggere queste due colonne (permessi per colonna): le legge solo la funzione `agh_connection_secret`
--    (SECURITY DEFINER), che scrive nel registro l'evento `integration.secret_read` a ogni lettura. Scollegato → segreto
--    cancellato (vincolo). `changed_by_all` cresce soltanto (chi ha chiesto o modificato non approva, SoD-COL-1); il
--    trigger lo ricontrolla quando il collegamento diventa attivo per approvazione. Stato `revoked` definitivo.
-- 2. `outbound_deliveries`: registro degli invii con il testo ESATTO inviato (composto dal server da un modello fisso,
--    mai testo delle persone). Righe in sola aggiunta: agh_app aggiorna solo stato, tentativi, classe d'errore e tempi.
--    Nessun indirizzo, nessuna risposta del destinatario. Conservazione 90 giorni con `agh_outbound_deliveries_purge`.
-- agh_app: mai cancellazione su nessuna delle due tabelle.

CREATE TABLE IF NOT EXISTS integration_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code text NOT NULL CHECK (code ~ '^COL-[0-9]{2,4}$'),
  kind text NOT NULL DEFAULT 'chat_channel' CHECK (kind IN ('chat_channel')),
  provider text NOT NULL CHECK (provider IN ('teams', 'slack')),
  label text NOT NULL CHECK (char_length(label) BETWEEN 3 AND 60),
  destination_host text NOT NULL CHECK (char_length(destination_host) BETWEEN 3 AND 260),
  secret_ciphertext bytea,
  secret_nonce bytea,
  secret_fingerprint text CHECK (secret_fingerprint IS NULL OR secret_fingerprint ~ '^[0-9a-f]{4}$'),
  key_version smallint NOT NULL DEFAULT 1 CHECK (key_version >= 1),
  events text[] NOT NULL DEFAULT '{}' CHECK (events <@ ARRAY['decision_waiting', 'deadline_soon', 'overdue', 'incident_new']::text[]),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'awaiting_approval', 'active', 'paused', 'rejected', 'revoked')),
  last_change_by uuid REFERENCES users(id),
  changed_by_all uuid[] NOT NULL DEFAULT '{}',
  requested_by uuid NOT NULL REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  revoked_by uuid REFERENCES users(id),
  approval_task_id uuid REFERENCES tasks(id),
  last_test_ok_at timestamptz,
  last_changed_at timestamptz NOT NULL DEFAULT now(),
  last_sent_at timestamptz,
  consecutive_failures smallint NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  paused_reason text CHECK (paused_reason IS NULL OR paused_reason IN ('timeout', 'refused', 'http_4xx', 'http_5xx', 'redirect', 'address_not_allowed', 'dns_failed', 'secret_unavailable')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  revoked_at timestamptz,
  UNIQUE (tenant_id, code),
  CHECK (requested_by = ANY (changed_by_all)),
  -- scollegato: niente segreto; non scollegato: segreto presente
  CHECK ((status = 'revoked') = (secret_ciphertext IS NULL)),
  CHECK ((secret_ciphertext IS NULL) = (secret_nonce IS NULL)),
  CHECK (status <> 'revoked' OR (revoked_by IS NOT NULL AND revoked_at IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS integration_connections_tenant_idx ON integration_connections (tenant_id, status);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_integration_connections_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF OLD.status = 'revoked' THEN
    RAISE EXCEPTION 'collegamento scollegato: definitivo, non si modifica' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.code <> OLD.code OR NEW.kind <> OLD.kind
     OR NEW.provider <> OLD.provider OR NEW.requested_by <> OLD.requested_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'collegamento: identità non modificabile' USING ERRCODE = 'check_violation';
  END IF;
  -- chi ha chiesto o modificato resta escluso: l'elenco cresce soltanto
  IF NOT (NEW.changed_by_all @> OLD.changed_by_all) THEN
    RAISE EXCEPTION 'collegamento: l''elenco di chi ha chiesto o modificato cresce soltanto' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.version < OLD.version THEN
    RAISE EXCEPTION 'collegamento: versione all''indietro' USING ERRCODE = 'check_violation';
  END IF;
  -- attivazione per approvazione (non la ripresa dopo una pausa): chi approva non ha chiesto né modificato (SoD-COL-1)
  IF NEW.status = 'active' AND OLD.status = 'awaiting_approval' THEN
    IF NEW.approved_by IS NULL OR NEW.approved_by = ANY (NEW.changed_by_all) OR NEW.approved_by = NEW.requested_by THEN
      RAISE EXCEPTION 'collegamento: approva una persona diversa da chi ha chiesto o modificato' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'active' AND OLD.status NOT IN ('awaiting_approval', 'active', 'paused') THEN
    RAISE EXCEPTION 'collegamento: diventa attivo solo con l''approvazione' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS integration_connections_guard ON integration_connections;
--> statement-breakpoint
CREATE TRIGGER integration_connections_guard BEFORE UPDATE ON integration_connections FOR EACH ROW EXECUTE FUNCTION agh_integration_connections_guard();
--> statement-breakpoint
ALTER TABLE integration_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE integration_connections FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON integration_connections USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS outbound_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  connection_id uuid NOT NULL REFERENCES integration_connections(id),
  event_kind text NOT NULL CHECK (event_kind IN ('decision_waiting', 'deadline_soon', 'overdue', 'incident_new', 'test', 'overflow')),
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 400),
  link_path text CHECK (link_path IS NULL OR link_path IN ('/attivita', '/incidenti')),
  dedupe_key text CHECK (dedupe_key IS NULL OR char_length(dedupe_key) <= 200),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'cancelled')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  error_class text CHECK (error_class IS NULL OR error_class IN ('timeout', 'refused', 'http_4xx', 'http_5xx', 'redirect', 'address_not_allowed', 'dns_failed', 'secret_unavailable')),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS outbound_deliveries_dedupe_uq ON outbound_deliveries (connection_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS outbound_deliveries_due_idx ON outbound_deliveries (tenant_id, next_attempt_at) WHERE status IN ('queued', 'sending');
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS outbound_deliveries_conn_idx ON outbound_deliveries (connection_id, created_at);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_outbound_deliveries_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.connection_id <> OLD.connection_id OR NEW.event_kind <> OLD.event_kind
     OR NEW.text <> OLD.text OR NEW.link_path IS DISTINCT FROM OLD.link_path OR NEW.dedupe_key IS DISTINCT FROM OLD.dedupe_key
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'registro degli invii: si aggiorna solo lo stato' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status IN ('sent', 'failed', 'cancelled') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'registro degli invii: esito già chiuso' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS outbound_deliveries_guard ON outbound_deliveries;
--> statement-breakpoint
CREATE TRIGGER outbound_deliveries_guard BEFORE UPDATE ON outbound_deliveries FOR EACH ROW EXECUTE FUNCTION agh_outbound_deliveries_guard();
--> statement-breakpoint
ALTER TABLE outbound_deliveries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE outbound_deliveries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON outbound_deliveries USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- Lettura del segreto: solo da qui, solo del proprio tenant, solo di un collegamento non scollegato; ogni lettura nel
-- registro (evento tecnico `integration.secret_read`, mai il segreto). Motivo: «invio» o «prova».
CREATE OR REPLACE FUNCTION agh_connection_secret(p_id uuid, p_reason text)
RETURNS TABLE (ciphertext bytea, nonce bytea, key_version smallint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  l_actor uuid := nullif(current_setting('app.user_id', true), '')::uuid;
  l_actor_name text;
  l_code text;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'segreto: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF p_reason NOT IN ('invio', 'prova') THEN RAISE EXCEPTION 'segreto: motivo non ammesso' USING ERRCODE = 'insufficient_privilege'; END IF;
  SELECT c.code INTO l_code FROM integration_connections c
   WHERE c.tenant_id = l_tenant AND c.id = p_id AND c.status <> 'revoked' AND c.secret_ciphertext IS NOT NULL;
  IF l_code IS NULL THEN RETURN; END IF;
  IF l_actor IS NOT NULL THEN SELECT name INTO l_actor_name FROM users WHERE id = l_actor AND tenant_id = l_tenant; END IF;
  INSERT INTO audit_events (tenant_id, actor_id, actor_name, actor_role, auth_method, action, entity_type, entity_id, system_id, summary, rationale, before, after)
  VALUES (
    l_tenant, CASE WHEN l_actor_name IS NULL THEN NULL ELSE l_actor END, coalesce(l_actor_name, 'Sistema'), NULL, 'database',
    'integration.secret_read', 'integration_connection', p_id, NULL,
    'Indirizzo del canale letto in memoria per ' || CASE WHEN p_reason = 'prova' THEN 'il messaggio di prova' ELSE 'l''invio degli avvisi' END || ' (' || l_code || ')',
    NULL, NULL, jsonb_build_object('connectionId', p_id, 'reason', p_reason)
  );
  RETURN QUERY SELECT c.secret_ciphertext, c.secret_nonce, c.key_version FROM integration_connections c WHERE c.tenant_id = l_tenant AND c.id = p_id;
END;
$$;
--> statement-breakpoint
-- Conservazione del registro degli invii: 90 giorni (righe chiuse, del solo tenant della sessione). Soglia fissa qui.
CREATE OR REPLACE FUNCTION agh_outbound_deliveries_purge() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  l_tenant uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  l_n integer;
BEGIN
  IF l_tenant IS NULL THEN RAISE EXCEPTION 'conservazione: manca l''organizzazione' USING ERRCODE = 'insufficient_privilege'; END IF;
  DELETE FROM outbound_deliveries WHERE tenant_id = l_tenant AND status IN ('sent', 'failed', 'cancelled') AND created_at < now() - interval '90 days';
  GET DIAGNOSTICS l_n = ROW_COUNT;
  RETURN l_n;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_connection_secret(uuid, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agh_outbound_deliveries_purge() FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agh_app') THEN
    REVOKE ALL ON integration_connections FROM agh_app;
    -- tutte le colonne TRANNE secret_ciphertext e secret_nonce
    GRANT SELECT (id, tenant_id, code, kind, provider, label, destination_host, secret_fingerprint, key_version, events, status,
      last_change_by, changed_by_all, requested_by, approved_by, revoked_by, approval_task_id, last_test_ok_at, last_changed_at,
      last_sent_at, consecutive_failures, paused_reason, version, created_at, approved_at, revoked_at) ON integration_connections TO agh_app;
    GRANT INSERT, UPDATE ON integration_connections TO agh_app;
    REVOKE ALL ON outbound_deliveries FROM agh_app;
    GRANT SELECT, INSERT ON outbound_deliveries TO agh_app;
    GRANT UPDATE (status, attempts, error_class, next_attempt_at, lease_until, sent_at) ON outbound_deliveries TO agh_app;
    GRANT EXECUTE ON FUNCTION agh_connection_secret(uuid, text) TO agh_app;
    GRANT EXECUTE ON FUNCTION agh_outbound_deliveries_purge() TO agh_app;
  ELSE
    RAISE NOTICE 'ruolo agh_app assente: permessi applicativi non assegnati';
  END IF;
END
$$;
