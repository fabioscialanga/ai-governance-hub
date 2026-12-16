-- Migrazione 0066 (giro 35, R34-4, Informativa, non di sicurezza) — completa la 0064 senza modificarla.
--
-- Il difetto della 0064: la condizione «la persona dimostrativa di Alfa porta il nome nuovo» si guardava DENTRO il ciclo
-- sulle due organizzazioni. Se il ciclo passava prima da «Beta», la persona di Alfa non era ancora rinominata e i testi di
-- Beta restavano con il nome di prima (es. «Beta: Fabio Scialanga»).
-- Qui la condizione si calcola UNA volta, prima del ciclo; poi si convertono i testi delle due organizzazioni.
--
-- Stessa prudenza della 0064 (CONVERTE DATI, ma solo questi):
-- - solo le due organizzazioni dimostrative (id fissi 10000000-0000-4000-8000-000000000001 e …0002) e solo se la persona
--   del seed (id fisso 20000000-0000-4000-8000-000000000001, in Alfa) porta il nome «Franco Serra» (seed riconosciuto e
--   già convertito dalla 0064). Un'installazione vera ha id casuali e non viene toccata;
-- - solo la stringa esatta «Fabio Scialanga» (mai il solo nome), solo nei testi generati dal server: attività (titoli,
--   note, fatti, contesto), avvisi (titolo e testo), spiegazione delle comunicazioni dovute;
-- - NON TOCCA `audit_events` e `security_events` (il registro immutabile resta com'è), le tabelle in sola aggiunta, id,
--   codici, nessun'altra persona. Ripetibile: una seconda esecuzione non trova più nulla da cambiare.
-- Il seed è già giusto (scrive «Franco Serra»): nessun cambio al seed.
-- Ordine: dopo 0065.

DO $$
DECLARE
  t uuid;
  seed_renamed boolean;
BEGIN
  -- una volta sola, nel contesto di Alfa (sicurezza per riga forzata)
  PERFORM set_config('app.tenant_id', '10000000-0000-4000-8000-000000000001', true);
  SELECT EXISTS (
    SELECT 1 FROM users
    WHERE id = '20000000-0000-4000-8000-000000000001' AND tenant_id = '10000000-0000-4000-8000-000000000001' AND name = 'Franco Serra'
  ) INTO seed_renamed;
  IF seed_renamed THEN
    FOR t IN SELECT id FROM tenants WHERE id IN ('10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002') ORDER BY id LOOP
      PERFORM set_config('app.tenant_id', t::text, true);
      UPDATE tasks SET title = replace(title, 'Fabio Scialanga', 'Franco Serra'),
             summary_title = replace(summary_title, 'Fabio Scialanga', 'Franco Serra'),
             context_label = replace(context_label, 'Fabio Scialanga', 'Franco Serra'),
             consequence_if_ignored = replace(consequence_if_ignored, 'Fabio Scialanga', 'Franco Serra'),
             note = replace(note, 'Fabio Scialanga', 'Franco Serra'),
             facts = replace(facts::text, 'Fabio Scialanga', 'Franco Serra')::jsonb
       WHERE tenant_id = t
         AND concat_ws('|', title, summary_title, context_label, consequence_if_ignored, note, facts::text) LIKE '%Fabio Scialanga%';
      UPDATE notifications SET title = replace(title, 'Fabio Scialanga', 'Franco Serra'), body = replace(body, 'Fabio Scialanga', 'Franco Serra')
       WHERE tenant_id = t AND concat_ws('|', title, body) LIKE '%Fabio Scialanga%';
      UPDATE notification_obligations SET explanation = replace(explanation, 'Fabio Scialanga', 'Franco Serra')
       WHERE tenant_id = t AND explanation LIKE '%Fabio Scialanga%';
    END LOOP;
  END IF;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;
