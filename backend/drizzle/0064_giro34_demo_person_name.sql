-- Migrazione 0064 (giro 34) — nome di fantasia per la persona dimostrativa CAIO dell'organizzazione «Alfa».
-- Stessa tecnica prudente della 0050: CONVERTE DATI, ma solo questi.
--
-- - La persona del seed con id fisso 20000000-0000-4000-8000-000000000001 nell'organizzazione dimostrativa «Alfa»
--   (id fisso 10000000-0000-4000-8000-000000000001), SOLO se ha ancora esattamente i valori del seed:
--   nome «Fabio Scialanga» → «Franco Serra»; indirizzo fabio.scialanga@alfa.example → franco.serra@alfa.example (anche
--   nell'account d'accesso), e solo se il nuovo indirizzo non è già di qualcun altro. Un'installazione vera ha id casuali
--   e non viene toccata; una persona dimostrativa rinominata a mano resta com'è.
-- - Testi generati dal server con il nome completo, nelle due organizzazioni dimostrative: titoli, note, fatti e contesto
--   delle attività; titolo e testo degli avvisi; spiegazione delle comunicazioni dovute. Solo la stringa esatta
--   «Fabio Scialanga» (mai il solo nome, che in un testo scritto da una persona potrebbe indicare qualcun altro).
--
-- NON TOCCA: `audit_events` e `security_events` (il registro immutabile resta com'è: le voci vecchie citano il nome
-- vecchio, la catena non cambia); tabelle in sola aggiunta (`account_origins`, `vendor_documents`,
-- `board_report_versions`); id e codici; nessun'altra persona.

DO $$
DECLARE
  t uuid;
  renamed boolean := false;
BEGIN
  FOR t IN SELECT id FROM tenants WHERE id IN ('10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002') LOOP
    -- FORCE ROW LEVEL SECURITY: ogni organizzazione nel suo contesto
    PERFORM set_config('app.tenant_id', t::text, true);
    IF t = '10000000-0000-4000-8000-000000000001' THEN
      UPDATE users SET name = 'Franco Serra'
       WHERE id = '20000000-0000-4000-8000-000000000001' AND tenant_id = t AND name = 'Fabio Scialanga';
      renamed := FOUND;
      IF NOT EXISTS (SELECT 1 FROM users WHERE lower(email) = 'franco.serra@alfa.example')
         AND NOT EXISTS (SELECT 1 FROM auth_accounts WHERE email_normalized = 'franco.serra@alfa.example') THEN
        BEGIN
          UPDATE users SET email = 'franco.serra@alfa.example'
           WHERE id = '20000000-0000-4000-8000-000000000001' AND tenant_id = t AND email = 'fabio.scialanga@alfa.example';
          UPDATE auth_accounts SET email_normalized = 'franco.serra@alfa.example'
           WHERE user_id = '20000000-0000-4000-8000-000000000001' AND tenant_id = t AND email_normalized = 'fabio.scialanga@alfa.example';
        EXCEPTION WHEN unique_violation THEN
          -- l'indirizzo nuovo è già in uso (anche in un'organizzazione non visibile qui): l'indirizzo resta quello vecchio
          RAISE NOTICE 'indirizzo dimostrativo nuovo già in uso: indirizzo non cambiato';
        END;
      END IF;
    END IF;
    -- testi generati dal server: solo se la persona dimostrativa porta ora il nome nuovo (seed riconosciuto)
    IF renamed OR EXISTS (SELECT 1 FROM users WHERE id = '20000000-0000-4000-8000-000000000001' AND name = 'Franco Serra') THEN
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
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;
