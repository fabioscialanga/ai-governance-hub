-- Migrazione 0050 — pulizia per la pubblicazione: nomi di fantasia nei dati dimostrativi e riferimenti di catalogo con
-- parole nostre. CONVERTE DATI, ma solo questi:
--
-- A. Riferimenti del catalogo (tutte le organizzazioni): i tre testi di riferimento dei requisiti minimi della piattaforma
--    (`requirements.reference`, origine 'seed') citavano un manuale di terzi. Si sostituiscono le TRE stringhe esatte,
--    ovunque il server le abbia copiate: `requirements.reference`, `wizard_reviews.proposal`, `profile_declarations.reasons`,
--    `tasks.note`, `tasks.facts`. Più la frase generata dal server sulla portabilità (`vendor_exit_plans.rationales.portabilityForced`).
-- B. Nomi di aziende reali nei dati dimostrativi: SOLO nelle due organizzazioni dimostrative del seed (id fissi
--    10000000-0000-4000-8000-000000000001 «Alfa» e …002 «Beta»; un'installazione vera ha id casuali e non viene toccata).
--    - Valori inseriti dal seed: per corrispondenza ESATTA del valore. Colonne: fornitori, applicativi, impieghi,
--      prova del DPA, collegamenti fornitore-impiego, valutazioni, evento del fornitore, piano d'uscita, contesto dei
--      workflow, fonti delle proposte.
--    - Testi generati dal server a partire da quei nomi: sostituzione del nome dentro il testo. Colonne: titoli, note,
--      fatti e contesto delle attività; titoli degli avvisi; spiegazione delle comunicazioni dovute.
--
-- NON TOCCA: `audit_events` e `security_events` (il registro resta com'è: le voci vecchie citano i nomi vecchi);
-- `vendor_documents` (registro dei documenti in sola aggiunta: titoli e nomi dei file dimostrativi restano) e i file
-- archiviati (l'impronta non cambia); `board_report_versions` (sola aggiunta); nessun testo scritto da una persona fuori
-- dai valori esatti del seed.

CREATE OR REPLACE FUNCTION agh_tmp_demo_rename(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT regexp_replace(regexp_replace(regexp_replace(regexp_replace(
         replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(
           t,
           'DPA_Mistral_AI_v1.0_firmato.txt', 'DPA_Altavela_AI_v1.0_firmato.txt'),
           'Microsoft Ireland Operations Ltd', 'Cirrolux Europe Ltd'),
           'Microsoft (Azure OpenAI)', 'Cirrolux Cloud'),
           'Azure OpenAI Service', 'Cirrolux Modelli'),
           'Azure OpenAI', 'Cirrolux Modelli'),
           'Cloud UE (Azure)', 'Cloud UE (Cirrolux)'),
           'Mistral AI SAS', 'Altavela AI SAS'),
           'Mistral Large', 'Altavela Grande'),
           'Mistral Small', 'Altavela Piccolo'),
           'Mistral AI', 'Altavela AI'),
           'GPT (versione di novembre 2026)', 'Lumen (versione di novembre 2026)'),
         '\mMicrosoft\M', 'Cirrolux', 'g'),
         '\mMistral\M', 'Altavela', 'g'),
         '\mOpenAI\M', 'Lumenra', 'g'),
         '\mGPT\M', 'Lumen', 'g')
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION agh_tmp_catalog_ref(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT replace(replace(replace(replace(
           t,
           'Specifica §9, manuale CAIO cap. IV', 'Specifica §9, requisiti minimi della piattaforma'),
           'Specifica §9, manuale CAIO cap. III', 'Specifica §9, requisiti minimi della piattaforma'),
           'Specifica §2 (risk-based), manuale CAIO cap. IV', 'Specifica §2, approccio basato sul rischio'),
           'Senza una prova di esportazione la portabilità vale almeno 3 (cap. XIII.f).', 'Senza una prova di esportazione la portabilità vale almeno 3: finché l’uscita non è provata, si considera difficile.')
$$;
--> statement-breakpoint

-- Ogni organizzazione nel suo contesto (`app.tenant_id`): le tabelle hanno FORCE ROW LEVEL SECURITY, quindi senza il
-- contesto un proprietario che non è superutente non vedrebbe nessuna riga (e la migrazione non farebbe nulla in silenzio).
DO $$
DECLARE
  t uuid;
BEGIN
  FOR t IN SELECT id FROM tenants LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    -- A. riferimenti di catalogo e frasi generate dal server (tutte le organizzazioni)
    UPDATE requirements SET reference = agh_tmp_catalog_ref(reference)
     WHERE origin = 'seed' AND reference IN ('Specifica §9, manuale CAIO cap. IV', 'Specifica §9, manuale CAIO cap. III', 'Specifica §2 (risk-based), manuale CAIO cap. IV');
    UPDATE wizard_reviews SET proposal = agh_tmp_catalog_ref(proposal::text)::jsonb WHERE proposal::text LIKE '%manuale CAIO cap. I%';
    UPDATE profile_declarations SET reasons = agh_tmp_catalog_ref(reasons::text)::jsonb WHERE reasons::text LIKE '%manuale CAIO cap. I%';
    UPDATE tasks SET note = agh_tmp_catalog_ref(note) WHERE note LIKE '%manuale CAIO cap. I%';
    UPDATE tasks SET facts = agh_tmp_catalog_ref(facts::text)::jsonb WHERE facts::text LIKE '%manuale CAIO cap. I%';
    UPDATE vendor_exit_plans SET rationales = agh_tmp_catalog_ref(rationales::text)::jsonb WHERE rationales::text LIKE '%(cap. XIII.f).%';
    -- B. nomi di fantasia: solo le due organizzazioni dimostrative del seed
    IF t IN ('10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002') THEN
      UPDATE vendors SET name = agh_tmp_demo_rename(name)
       WHERE tenant_id = t AND name IN ('Mistral AI', 'Microsoft (Azure OpenAI)');
      UPDATE vendors SET legal_name = agh_tmp_demo_rename(legal_name)
       WHERE tenant_id = t AND legal_name IN ('Mistral AI SAS', 'Microsoft Ireland Operations Ltd');
      UPDATE applications SET name = agh_tmp_demo_rename(name), vendor_name = agh_tmp_demo_rename(vendor_name)
       WHERE id IN ('60000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000101')
         AND tenant_id = t;
      UPDATE ai_systems SET provider_name = agh_tmp_demo_rename(provider_name)
       WHERE tenant_id = t AND provider_name IN ('Mistral AI', 'OpenAI', 'Microsoft (Azure OpenAI)');
      UPDATE ai_systems SET model_name = agh_tmp_demo_rename(model_name)
       WHERE tenant_id = t AND model_name IN ('Mistral Large', 'Mistral Small', 'GPT');
      UPDATE ai_systems SET hosting = agh_tmp_demo_rename(hosting)
       WHERE tenant_id = t AND hosting = 'Cloud UE (Azure)';
      UPDATE evidence SET title = agh_tmp_demo_rename(title)
       WHERE tenant_id = t AND title = 'DPA Mistral AI v1.0 firmato';
      UPDATE evidence SET original_filename = agh_tmp_demo_rename(original_filename)
       WHERE tenant_id = t AND original_filename = 'DPA_Mistral_AI_v1.0_firmato.txt';
      UPDATE vendor_system_links SET solution_name = agh_tmp_demo_rename(solution_name), solution_version = agh_tmp_demo_rename(solution_version), rationale = agh_tmp_demo_rename(rationale)
       WHERE tenant_id = t
         AND solution_name IN ('Mistral Large', 'Mistral Small CANARY-BETA-91d2', 'Azure OpenAI Service');
      UPDATE vendor_assessments SET solution_name = agh_tmp_demo_rename(solution_name)
       WHERE tenant_id = t AND solution_name IN ('Mistral Large', 'Mistral Small CANARY-BETA-91d2', 'Azure OpenAI Service');
      UPDATE vendor_events SET what = agh_tmp_demo_rename(what)
       WHERE tenant_id = t
         AND what = 'Nuova versione del modello OpenAI in uso dal 10 novembre su Analisi Documenti, senza il preavviso di 30 giorni.';
      UPDATE vendor_exit_plans SET alternatives = agh_tmp_demo_rename(alternatives::text)::jsonb
       WHERE tenant_id = t
         AND alternatives::text LIKE '%Azure OpenAI (già in uso)%';
      UPDATE vendor_exit_plans SET rationales = agh_tmp_demo_rename(rationales::text)::jsonb
       WHERE tenant_id = t AND rationales::text LIKE '%Azure OpenAI è già in uso; un modello aperto ospitato è praticabile%';
      UPDATE workflow_instances SET context = agh_tmp_demo_rename(context::text)::jsonb
       WHERE tenant_id = t
         AND (context->>'changeSummary') IN ('Passaggio a una nuova versione del modello OpenAI il 10 novembre.', 'Passaggio a Mistral Small di nuova versione.');
      UPDATE proposals SET sources = agh_tmp_demo_rename(sources::text)::jsonb
       WHERE tenant_id = t AND sources::text LIKE '%"DPA Mistral AI v1.0"%';
      UPDATE tasks SET title = agh_tmp_demo_rename(title), summary_title = agh_tmp_demo_rename(summary_title), context_label = agh_tmp_demo_rename(context_label),
             consequence_if_ignored = agh_tmp_demo_rename(consequence_if_ignored), note = agh_tmp_demo_rename(note), facts = agh_tmp_demo_rename(facts::text)::jsonb
       WHERE tenant_id = t
         AND concat_ws('|', title, summary_title, context_label, consequence_if_ignored, note, facts::text) ~ '(Mistral|Microsoft|Azure|OpenAI|\mGPT\M)';
      UPDATE notifications SET title = agh_tmp_demo_rename(title)
       WHERE tenant_id = t AND title ~ '(Mistral|Microsoft|Azure|OpenAI|\mGPT\M)';
      UPDATE notification_obligations SET explanation = agh_tmp_demo_rename(explanation)
       WHERE tenant_id = t AND explanation ~ '(Mistral|Microsoft|Azure|OpenAI|\mGPT\M)';
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;
--> statement-breakpoint

DROP FUNCTION agh_tmp_demo_rename(text);
--> statement-breakpoint
DROP FUNCTION agh_tmp_catalog_ref(text);
