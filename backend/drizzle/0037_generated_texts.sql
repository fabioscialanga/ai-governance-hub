-- Giro 19, T-211: il glossario si applica alla fonte. I testi GENERATI dal server e già salvati (titoli, contesti e note
-- delle attività, titoli degli avvisi) si correggono qui, solo dove il modello del server si riconosce con certezza:
-- un codice interno si toglie solo se è il codice di un oggetto del tenant (incidente, azione, verifica, punto
-- decisionale, contestazione) e sta in una posizione del modello. Il testo scritto dalle persone (tra «…» o tra
-- virgolette) resta com'è. Il registro (audit_events) NON si tocca: per la Storia c'è la frase di presentazione.

-- 1. Attività delle azioni: «AZ-…: titolo» → «titolo»; «Verificare l’efficacia di AZ-…: titolo» → «… dell’azione «titolo»»
UPDATE tasks t SET title = substr(t.title, length(a.code) + 3)
  FROM actions a WHERE a.tenant_id = t.tenant_id AND t.title LIKE a.code || ': %';
--> statement-breakpoint
UPDATE tasks t SET title = 'Verificare l’efficacia dell’azione «' || a.title || '»'
  FROM actions a WHERE a.tenant_id = t.tenant_id AND t.title = 'Verificare l’efficacia di ' || a.code || ': ' || a.title;
--> statement-breakpoint
UPDATE tasks t SET title = replace(t.title, 'azione ' || a.code, 'azione «' || a.title || '»')
  FROM actions a WHERE a.tenant_id = t.tenant_id AND t.title LIKE '%azione ' || a.code || '%';
--> statement-breakpoint
UPDATE tasks t SET title = replace(t.title, ' di ' || a.code, ' dell’azione «' || a.title || '»')
  FROM actions a WHERE a.tenant_id = t.tenant_id AND t.title LIKE '% di ' || a.code || '%';
--> statement-breakpoint
UPDATE tasks t SET context_label = 'Azione correttiva'
  FROM actions a WHERE a.tenant_id = t.tenant_id AND t.context_label = 'Azione ' || a.code;
--> statement-breakpoint

-- 2. Attività degli incidenti: il codice nel titolo → «titolo dell'incidente»; contesto «INC-… · impiego» → «Incidente · impiego»
UPDATE tasks t SET title = replace(replace(t.title, ' di ' || i.code || ':', ' dell’incidente «' || i.title || '»:'), i.code, 'l’incidente «' || i.title || '»')
  FROM incidents i WHERE i.tenant_id = t.tenant_id AND position(i.code IN t.title) > 0;
--> statement-breakpoint
UPDATE tasks t SET title = replace(replace(replace(t.title, ' per l’incidente', ' per l’incidente'), 'che l’incidente «', 'che «'), ' su l’incidente', ' sull’incidente')
  WHERE t.title LIKE '%l’incidente «%';
--> statement-breakpoint
UPDATE tasks t SET context_label = CASE WHEN t.context_label = i.code THEN 'Incidente' ELSE 'Incidente' || substr(t.context_label, length(i.code) + 1) END
  FROM incidents i WHERE i.tenant_id = t.tenant_id AND (t.context_label = i.code OR t.context_label LIKE i.code || ' · %');
--> statement-breakpoint

-- 3. Verifiche indipendenti: «VER-… · verifica ordinaria» → «Verifica ordinaria»; «la verifica VER-… su» → «la verifica su»
UPDATE tasks t SET note = upper(left(substr(t.note, length(e.code) + 4), 1)) || substr(t.note, length(e.code) + 5)
  FROM audit_engagements e WHERE e.tenant_id = t.tenant_id AND t.note LIKE e.code || ' · %';
--> statement-breakpoint
UPDATE tasks t SET title = replace(replace(t.title, 'verifica ' || e.code || ' ', 'verifica '), 'verifica ' || e.code, 'verifica indipendente')
  FROM audit_engagements e WHERE e.tenant_id = t.tenant_id AND position(e.code IN t.title) > 0;
--> statement-breakpoint

-- 4. Sorveglianza umana: «Sorveglianza umana · impiego · DP-…» → nome del punto decisionale
UPDATE tasks t SET context_label = substr(t.context_label, 1, length(t.context_label) - length(p.code)) || p.name
  FROM decision_points p WHERE p.tenant_id = t.tenant_id AND t.context_label LIKE 'Sorveglianza umana · % · ' || p.code;
--> statement-breakpoint

-- 5. Contestazioni ai fornitori: «Contestazione CODICE · fornitore» → «Contestazione · fornitore»; «(CODICE)» tolto
UPDATE tasks t SET context_label = 'Contestazione' || substr(t.context_label, length('Contestazione ' || d.code) + 1)
  FROM vendor_disputes d WHERE d.tenant_id = t.tenant_id AND t.context_label LIKE 'Contestazione ' || d.code || ' · %';
--> statement-breakpoint
UPDATE tasks t SET title = replace(t.title, ' (' || d.code || ')', '')
  FROM vendor_disputes d WHERE d.tenant_id = t.tenant_id AND position(' (' || d.code || ')' IN t.title) > 0;
--> statement-breakpoint

-- 6. Parole ritirate nei modelli del server (mai nel testo tra virgolette)
UPDATE tasks SET title = 'Revisionare la prova «' || substr(title, length('Revisionare l''evidenza "') + 1, length(title) - length('Revisionare l''evidenza "') - 1) || '»'
  WHERE title LIKE 'Revisionare l''evidenza "%"';
--> statement-breakpoint
UPDATE tasks SET context_label = 'Prova' || substr(context_label, length('Evidenza') + 1) WHERE context_label = 'Evidenza' OR context_label LIKE 'Evidenza · %';
--> statement-breakpoint
UPDATE tasks SET title = 'Rivedere la bozza della relazione al vertice' WHERE title = 'Rivedere la bozza del report al board';
--> statement-breakpoint
UPDATE tasks SET title = 'Preparare la relazione trimestrale al vertice' WHERE title = 'Preparare il report trimestrale al vertice';
--> statement-breakpoint
UPDATE tasks SET context_label = 'Vertice · Relazione trimestrale' WHERE context_label = 'Board · Report trimestrale';
--> statement-breakpoint
UPDATE tasks SET title = 'Collegare le prove ai controlli applicabili' WHERE title = 'Collegare le evidenze ai controlli applicabili';
--> statement-breakpoint

-- 7. Avvisi: stessi modelli (codice dell'oggetto del tenant in posizione di modello)
UPDATE notifications n SET title = replace(n.title, ' (' || i.code || ' · ', ' («' || i.title || '» · ')
  FROM incidents i WHERE i.tenant_id = n.tenant_id AND position(' (' || i.code || ' · ' IN n.title) > 0;
--> statement-breakpoint
UPDATE notifications n SET title = 'Incidente «' || i.title || '»: ' || substr(n.title, length(i.code) + 3)
  FROM incidents i WHERE i.tenant_id = n.tenant_id AND n.title LIKE i.code || ': %';
--> statement-breakpoint
UPDATE notifications n SET title = replace(n.title, i.code, '«' || i.title || '»')
  FROM incidents i WHERE i.tenant_id = n.tenant_id AND position(i.code IN n.title) > 0;
--> statement-breakpoint
UPDATE notifications n SET title = 'Azione «' || a.title || '»: ' || substr(n.title, length(a.code) + 3)
  FROM actions a WHERE a.tenant_id = n.tenant_id AND n.title LIKE a.code || ': %';
--> statement-breakpoint
UPDATE notifications n SET title = 'L’azione «' || a.title || '»' || substr(n.title, length(a.code) + 1)
  FROM actions a WHERE a.tenant_id = n.tenant_id AND n.title LIKE a.code || ' è stata%';
--> statement-breakpoint
UPDATE notifications n SET title = replace(n.title, 'azione ' || a.code, 'azione «' || a.title || '»')
  FROM actions a WHERE a.tenant_id = n.tenant_id AND position('azione ' || a.code IN n.title) > 0;
--> statement-breakpoint
UPDATE notifications n SET title = replace(replace(n.title, 'erifica ' || e.code || ' ', 'erifica '), 'erifica ' || e.code, 'erifica indipendente')
  FROM audit_engagements e WHERE e.tenant_id = n.tenant_id AND position(e.code IN n.title) > 0;
--> statement-breakpoint
UPDATE notifications n SET title = replace(replace(n.title, d.code || ': rinuncia', 'Rinuncia'), ' (' || d.code || ')', '')
  FROM vendor_disputes d WHERE d.tenant_id = n.tenant_id AND position(d.code IN n.title) > 0;
--> statement-breakpoint
UPDATE notifications SET title = replace(title, 'Revisionare l''evidenza "', 'Revisionare la prova "') WHERE title LIKE '%Revisionare l''evidenza "%';
--> statement-breakpoint
UPDATE notifications SET title = replace(title, 'report al board', 'relazione al vertice') WHERE title LIKE '%bozza del report al board%';
--> statement-breakpoint
UPDATE tasks t SET title = replace(t.title, 'Verifica ' || e.code || ' ', 'Verifica ')
  FROM audit_engagements e WHERE e.tenant_id = t.tenant_id AND position('Verifica ' || e.code || ' ' IN t.title) > 0;
--> statement-breakpoint
UPDATE notifications n SET title = replace(n.title, ': ' || a.code || ': ', ': ')
  FROM actions a WHERE a.tenant_id = n.tenant_id AND position(': ' || a.code || ': ' IN n.title) > 0;
--> statement-breakpoint
UPDATE notifications n SET title = replace(n.title, ' di ' || a.code, ' dell’azione «' || a.title || '»')
  FROM actions a WHERE a.tenant_id = n.tenant_id AND position(' di ' || a.code IN n.title) > 0;
--> statement-breakpoint
UPDATE notifications n SET title = replace(n.title, '(' || d.code || ' · ', '(Contestazione · ')
  FROM vendor_disputes d WHERE d.tenant_id = n.tenant_id AND position('(' || d.code || ' · ' IN n.title) > 0;
