-- MVP 3 · qualificazioni da riesaminare prima di un pilota con dati reali (T-113, T-117, T-127, T-132, T-134).
-- Sola lettura: nessuna modifica ai dati. Eseguire con l'utente proprietario (agh_owner) sul database di esercizio, oppure con
-- agh_app impostando prima `select set_config('app.tenant_id', '<tenant>', false);` (RLS).
--
-- Elenca le qualificazioni ancora vive (valida, in scadenza, in riesame) concesse:
--   a) a una persona NON collegata a un utente della piattaforma, oppure
--   b) con una verifica condotta e registrata dalla stessa persona, oppure
--   c) con una verifica condotta dall'owner dell'impiego su cui la persona svolge il ruolo.
-- Per ogni riga mostra i nomi di persona, verificatore, registratore e concedente: chi riesamina confronta a vista i nomi
-- (il controllo automatico dei nomi simili è nel server ed è solo un aiuto). Le righe con `nomi_simili = true` hanno
-- verificatore, registratore o concedente con un nome che condivide almeno una parola con quello della persona.

WITH q AS (
  SELECT q.tenant_id, q.id AS qualification_id, q.status, q.valid_from, q.valid_until, q.granted_by, q.created_at AS concessa_il,
         pr.id AS person_role_id, pr.system_id, p.pseudonym_code, p.display_name, p.user_id AS utente_collegato,
         p.identity_cleared_by, p.identity_cleared_at,
         la.assessor_user_id, la.recorded_by, la.assessed_on, la.method, la.evidence_kind,
         c.status AS conferma, c.kind AS tipo_conferma
  FROM qualifications q
  JOIN person_roles pr ON pr.id = q.person_role_id AND pr.tenant_id = q.tenant_id
  JOIN persons p ON p.id = pr.person_id AND p.tenant_id = pr.tenant_id
  JOIN learning_assessments la ON la.id = q.assessment_id AND la.tenant_id = q.tenant_id
  LEFT JOIN learning_assessment_confirmations c ON c.assessment_id = la.id AND c.tenant_id = la.tenant_id
  WHERE q.status IN ('valid', 'expiring', 'under_review')
)
SELECT t.name AS organizzazione,
       q.pseudonym_code AS pseudonimo,
       q.display_name AS persona,
       s.name AS impiego,
       q.status, q.valid_until,
       (q.utente_collegato IS NULL) AS persona_non_collegata,
       (q.assessor_user_id = q.recorded_by) AS condotta_e_registrata_dalla_stessa_persona,
       (s.owner_id IS NOT NULL AND s.owner_id = q.assessor_user_id) AS verificatore_owner_impiego,
       ua.name AS verificatore, ur.name AS registratore, ug.name AS concedente,
       uc.name AS identita_dichiarata_da, q.identity_cleared_at AS identita_dichiarata_il,
       q.conferma, q.tipo_conferma,
       EXISTS (
         SELECT 1
         FROM regexp_split_to_table(lower(q.display_name), '[^[:alnum:]]+') w
         WHERE length(w) >= 3
           AND (lower(ua.name) LIKE '%' || w || '%' OR lower(ur.name) LIKE '%' || w || '%' OR lower(ug.name) LIKE '%' || w || '%')
       ) AS nomi_simili,
       q.concessa_il
FROM q
JOIN tenants t ON t.id = q.tenant_id
LEFT JOIN ai_systems s ON s.id = q.system_id AND s.tenant_id = q.tenant_id
JOIN users ua ON ua.id = q.assessor_user_id
JOIN users ur ON ur.id = q.recorded_by
JOIN users ug ON ug.id = q.granted_by
LEFT JOIN users uc ON uc.id = q.identity_cleared_by
WHERE q.utente_collegato IS NULL
   OR q.assessor_user_id = q.recorded_by
   OR (s.owner_id IS NOT NULL AND s.owner_id = q.assessor_user_id)
ORDER BY t.name, nomi_simili DESC, condotta_e_registrata_dalla_stessa_persona DESC, q.concessa_il;
