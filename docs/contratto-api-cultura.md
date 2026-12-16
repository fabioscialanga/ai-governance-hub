# Contratto API — «Cultura e adesione» — versione finale **cul-0.1.2** (bozza iniziale cul-0.1.0; server cul-0.1.1 in §15; §16)

10 dicembre 2026 · MVP 3, terza fase · si aggiunge a `contratto-api.md` (0.10.2) e `contratto-api-mvp3.md` (mvp3-0.4.1:
soglia minima di numerosità `kMin`, scheda di rilevazione sui lavoratori, qualificatore DPO), che non cambiano. Progetto
di partenza: `docs/analisi/10-mvp3/02-cultura-e-adesione.md` (qui ridotto alla versione minima). Migrazione riservata:
**`0047_culture.sql`**. Codice previsto: `backend/src/culture/`.

Convenzioni identiche a `contratto-api-iniziative.md` (intestazione). In più valgono le regole di `contratto-api-mvp3.md`
§1.1 sugli aggregati di persone: celle sotto `k` non mostrate, soppressione complementare, una sola variabile per volta,
mai ordinamenti per valore.

---

## 1. Scopo in tre righe, e che cosa NON fa

1. Raccoglie **esperienze d'uso** scritte da chi le ha vissute (riuscite e non riuscite) e, dopo un controllo dei dati
   fatto da un'altra persona, le pubblica **senza nome** perché altri imparino.
2. Mostra le **percezioni** delle persone sugli strumenti AI (utilità, fiducia, chiarezza delle regole, sostegno) a
   partire dai **soli risultati aggregati** di un questionario fatto con uno strumento esterno, area per area, mai sotto soglia.
3. Le due letture stanno affiancate, senza punteggio unico e senza classifiche.

**Non fa:** non somministra questionari e **non riceve mai risposte individuali** (nessuna risposta di una persona entra
nella piattaforma); non conta chi ha fatto i corsi (è il presidio «Persone e competenze»); non crea profili di persone né
di responsabili di area; non entra nel punteggio di governo; non permette domande libere o personalizzate; non incrocia
l'area con altre variabili (ruolo, età, anzianità).

## 2. Versione minima e «dopo»

| Nella versione minima (cul-0.1.0) | Dopo |
|---|---|
| Canale «Racconta un'esperienza»: cinque campi, controllo dei dati da un'altra persona, pubblicazione senza nome né area | Suggerimento automatico di come togliere dati riservati; esperienze collegate a un'area sopra soglia |
| Importazione dei **risultati aggregati** per area di un questionario esterno, con domande della libreria della piattaforma | Questionario somministrato dalla piattaforma (risposte cifrate, scollegate e distrutte dopo l'aggregazione, decisione D-M3-7) |
| Soglia `k` su ogni area del file; file rifiutato per intero se un'area è sotto soglia | Fusione automatica nell'area madre |
| Pubblicazione dei risultati a tutti da parte di una persona diversa da chi ha caricato | Calendario annuale approvato, rilevazione fuori calendario come decisione |
| Lettura affiancata: percezioni (0–100) e esperienze pubblicate, con il tasso di risposta | Partecipazione ai programmi volontari (terza componente), segnali per area, verifica delle leve culturali |
| — | Indice unico di adesione (rinviato finché non c'è una convenzione con fonte verificabile, D-M3-10) |

## 3. Presidio, attivazione, menu

- Chiave del presidio: **`culture`** (già usata dalla scheda `culture_survey`), etichetta «Cultura e adesione»,
  `governance: false`. Funzioni dichiarate: `features: ["experiences", "survey_import"]`. In **light** si può accendere
  solo `experiences` (le aree di una piccola organizzazione sono troppo piccole per restare anonime): `survey_import`
  spenta → le rotte `/culture/surveys*` rispondono 409 `MODULE_INACTIVE` `details: { module: 'culture', feature: 'survey_import' }`.
- Menu (sostituisce la voce «In arrivo» di oggi):
  - gruppo **«Per te»**: **«Esperienze d'uso»** → `/esperienze`, icona `bulb`, `module: 'culture'`, `feature: 'experiences'`, per tutti;
  - gruppo **«Organizzazione»**: **«Cultura e adesione»** → `/cultura`, icona `people`, `module: 'culture'`,
    `feature: 'survey_import'`, `roles: ['caio', 'hr', 'compliance', 'auditor', 'board']`.
- Il pulsante **«Racconta un'esperienza»** compare anche nella scheda di ogni impiego e in «Strumenti che puoi usare».

## 4. Ruoli: chi vede e chi fa

| Ruolo | Vede | Può fare |
|---|---|---|
| tutti (anche board) | esperienze pubblicate; sintesi dei risultati **pubblicati** del questionario | scrivere un'esperienza; ritirare la propria; leggere le proprie («Le mie esperienze») |
| hr | aggregati per area di tutti i periodi, coda dei controlli | **caricare** i risultati aggregati; controllare le esperienze (non le proprie) |
| compliance | aggregati, coda dei controlli | controllare le esperienze; pubblicare i risultati (se non ha caricato) |
| caio | aggregati, coda dei controlli | controllare le esperienze; **pubblicare** i risultati (se non ha caricato) |
| auditor | aggregati, storia dei controlli (senza autori) | nessuna scrittura |
| board | sintesi per componente e aree sopra soglia | nessuna scrittura |

**Nessun ruolo** vede chi ha scritto un'esperienza (salvo l'autore che sceglie «Mostra il mio nome»): né chi controlla,
né l'auditor, né il registro eventi (che porta un'impronta, §6.4).

## 5. Separazione dei compiti

| Codice | Regola | Errore |
|---|---|---|
| **SoD-CUL-1** | Chi ha scritto un'esperienza (e le sue origini) **non la controlla né la pubblica** | 403 (al controllore non si dice chi è l'autore: «Non puoi controllare questa esperienza.») |
| **SoD-CUL-2** | Chi ha caricato i risultati del questionario (e le sue origini) **non li pubblica** | 403 |
| **SoD-CUL-3** | Chi controlla non **modifica** il testo: pubblica com'è o lo restituisce all'autore con una nota (il racconto resta di chi l'ha vissuto) | 400 se il corpo contiene testo dell'esperienza |
| **SoD-CUL-4** | La sostituzione di risultati **già pubblicati** la fa una persona diversa da chi ha caricato la prima versione e da chi carica la nuova | 403 |

## 6. Modello dei dati (migrazione `0047_culture.sql`)

### 6.1 Registro delle aree (`org_units`) — condiviso
Tabella prevista dal presidio «Usi non autorizzati» (`contratto-api-shadow.md`: aree con responsabile). **Chi arriva
primo la crea**, con questa forma: `id`, `tenant_id`, `name` (2–80, unico), `parent_id` null, `head_user_id` null
(campo persona del presidio Usi non autorizzati, `operational`, assegnato con `assignField`), `active`. Qui si usa solo
`name` e `parent_id`: le aree dei file devono esistere nel registro.

### 6.2 `experiences`
| Colonna | Tipo | Vincoli e note |
|---|---|---|
| id | uuid | |
| code | text | `ESP-NNN` per tenant |
| title | text 5–100 | |
| activity | text 10–600 | «Che cosa dovevi fare?» |
| what_was_done | text 10–1.500 | «Che cosa hai fatto con lo strumento?» |
| outcome | enum `success`,`failure`,`workaround` | «bene» / «male» / «ho trovato un modo» |
| advice | text 10–600 | «Che cosa consiglieresti?» |
| system_id | uuid null | impiego o strumento autorizzato (risolto nel tenant) |
| tool_name | text null ≤ 80 | se non è nel registro |
| author_user_id | uuid → users | **colonna persona**, `SESSION`; letta solo per «Le mie esperienze», SoD-CUL-1 e avvisi all'autore |
| author_ref | text | HMAC dell'autore con un segreto del tenant: per il registro e per contare le esperienze per autore senza rivelarlo |
| author_visible | bool | predefinito `false` |
| written_on_behalf | bool | vero se scritta per conto di altri: si pubblica ma **non conta** |
| no_confidential_declared | bool | deve essere `true` |
| status | enum `submitted`,`in_check`,`returned`,`published`,`withdrawn` | |
| return_note | text null 10–500 | motivo della restituzione (solo riservatezza o legge) |
| checked_by | uuid null → users | **colonna persona**, `decision` (SoD-CUL-1 dal punto unico) |
| submitted_on, published_on | date | **solo la data**, mai l'ora |
| version | int | |

Conservazione: un'esperienza ritirata si cancella (riga e testo) dopo 30 giorni; `author_user_id` diventa `null` 24 mesi
dopo la pubblicazione (l'esperienza resta, l'autore non può più ritirarla: detto nel modulo).

### 6.3 `culture_surveys` e `culture_survey_results`
- `culture_surveys`: `id`, `period` (`AAAA-S1`/`AAAA-S2`, unico per tenant tra le non scartate), `question_set_version`
  (es. `domande-1.0`), `collection_id` (scheda `culture_survey` attiva al caricamento), `file_sha256`, `status`
  (`imported`,`published`,`discarded`,`replaced`), `replaces_id` null, `uploaded_by` (**colonna persona**, `SESSION`),
  `published_by` (**colonna persona**, `decision`, SoD-CUL-2), `imported_at`, `published_at`, `invited_total`,
  `respondents_total`.
- `culture_survey_results` (sola aggiunta): `survey_id`, `org_unit_id`, `invited`, `respondents`, `by_question` jsonb
  `{ "PER-01": { "n": [3, 8, 20, 25, 8], "na": 2 } … }`. Nessuna riga sotto `k`: il vincolo `check (respondents >= k_at_import)` lo impedisce anche nel database.
- **Il file caricato non si conserva**: si tengono solo gli aggregati validati e l'impronta del file.

### 6.4 Registro eventi e campi persona
- Eventi: `experience.submitted` (`authorRef`, non l'utente), `experience.returned`, `experience.published`,
  `experience.withdrawn`, `culture.survey_imported` (aree e conteggi), `culture.survey_rejected_threshold` (solo i nomi
  delle aree sotto soglia, non i valori), `culture.survey_published`, `culture.survey_replaced`,
  `culture.segregation_refused`. L'attore degli eventi di invio e ritiro è registrato come «autore dell'esperienza
  (non mostrato)»: è l'unica eccezione dichiarata alla regola «attore dall'identità», motivata dalla protezione di chi
  scrive; il server conserva il legame solo in `experiences.author_user_id`.
- `COLUMN_PERSON_FIELDS`: `experiences.author_user_id`, `culture_surveys.uploaded_by` → `attribution`/`SESSION`;
  `experiences.checked_by`, `culture_surveys.published_by` → `decision` con le regole SoD-CUL-1/2.
- Nessun campo persona nei corpi delle rotte.

## 7. Libreria delle domande (scritta dalla piattaforma, versione `domande-1.0`)

Otto domande, scala a cinque valori («Per nulla · Poco · Abbastanza · Molto · Del tutto») più «Non mi riguarda».
Riguardano **gli strumenti e le regole**, mai persone, capi o opinioni personali:
`PER-01` Gli strumenti AI autorizzati mi aiutano nel lavoro · `PER-02` So quali strumenti AI posso usare · `PER-03` So
che cosa non devo inserire negli strumenti AI · `PER-04` Mi fido dei risultati quanto basta, e li controllo · `PER-05` Se
uno strumento sbaglia, so a chi dirlo · `PER-06` Quando mi serve uno strumento nuovo, so come chiederlo · `PER-07` Ho
avuto il supporto che mi serviva per usarli · `PER-08` Le regole sull'AI mi sembrano ragionevoli.
`GET /culture/question-library` restituisce testi e codici, e un **modello di file** da usare nello strumento esterno.

## 8. Rotte

### 8.1 Esperienze

| Rotta | Corpo | Chi | Risposta | Errori |
|---|---|---|---|---|
| `GET /experiences?systemId=&outcome=&cursor=` | — | tutti | `{ items: [ExperienceView], nextCursor, resultsSummary }` solo pubblicate, ordine per data di pubblicazione | 400 ordinamenti |
| `POST /experiences` | `{ title, activity, whatWasDone, outcome, advice, systemId?, toolName?, authorVisible, writtenOnBehalf, noConfidentialDeclared }` | tutti | 201 `{ id, code, status: "submitted", whatHappensNext }` | 400 `PERSONAL_IDENTIFIER_NOT_ALLOWED` `details.field` (indirizzi e-mail, numeri di telefono, codici fiscali, IBAN, nomi di utenti dell'organizzazione); 400 `noConfidentialDeclared` non vero; 429 `EXPERIENCE_QUOTA_EXCEEDED` (oltre 3 al giorno) |
| `GET /me/experiences` | — | l'autore | `{ items: [MyExperience] }` con stato, nota di restituzione | — |
| `PUT /experiences/:id` | come `POST`, `version` | l'autore, solo `returned` | 200 → `submitted` | 404 per chiunque altro; 409 stato |
| `POST /experiences/:id/withdraw` | `{}` | l'autore | 200 `withdrawn` | 404 per chiunque altro |
| `GET /culture/experience-checks` | — | hr, compliance, caio | `{ items: [{ id, code, title, activity, whatWasDone, outcome, advice, systemName, submittedOn, authorShown: false, taskId }] }` (esperienze assegnate a chi guarda) | 403 altri ruoli |
| `POST /experiences/:id/check` | `{ decision: "publish" \| "return", note? }` | solo l'assegnatario dell'attività `experience_check` | 200 `{ status, whatHappensNext }` | 403 SoD-CUL-1; 400 `note` mancante con `return`; 400 SoD-CUL-3 (testo nel corpo); 409 `EXPERIENCE_STATE_CHANGED` |

`ExperienceView` = `{ id, code, title, activity, whatWasDone, outcome, outcomeLabel, advice, systemName | toolName,
publishedOn, authorName: string | null /* solo con authorVisible */, countsInIndicator: boolean }`. **Mai** area,
ora, ruolo o reparto dell'autore.

**Attività di controllo.** Le esperienze inviate non generano subito un'attività: un giro al giorno (alle 17) assegna le
esperienze del giorno, in ordine casuale, con `pickDecider({ roles: ['hr', 'compliance', 'caio'], parties: [autore +
origini] })`: chi controlla non può risalire all'autore dall'ora di arrivo. Termine 5 giorni lavorativi; scaduto → al
CAIO non parte. Categoria nuova in `DECISION_CATEGORIES`: `experience_check` → `why('cultura: pubblica un racconto
dopo il controllo dei dati; chi scrive non controlla (SoD-CUL-1); non si respinge per merito')`. Etichette: «Pubblica» /
«Restituisci all'autore».

### 8.2 Questionario (solo aggregati)

| Rotta | Corpo | Chi | Risposta | Errori |
|---|---|---|---|---|
| `GET /culture/overview?period=` | — | caio, hr, compliance, auditor, board | `CultureOverview` (sotto) | 403 altri ruoli |
| `GET /culture/question-library` | — | tutti | `{ version, questions: [{ code, text }], fileTemplate: { columns[] } }` | — |
| `POST /culture/surveys/import` | multipart: `period`, `questionSetVersion`, `file` (CSV UTF-8, max 200 KB, max 200 righe) | hr | 201 `{ surveyId, status: "imported", areas: [{ name, invited, respondents }], totals, preview, whatHappensNext }` | 409 `WORKER_DATA_COLLECTION_MISSING` (scheda `culture_survey` non attiva); 422 **`BELOW_ANONYMITY_THRESHOLD`** `details.areas[]` (nomi delle aree con meno di `k` risposte: **nessun dato salvato**); 422 `FORBIDDEN_FIELDS` (colonne come nome, e-mail, matricola, età, sesso, ruolo, anzianità, data o ora di risposta); 422 `MISSING_COLUMNS`; 422 `UNKNOWN_AREA` `details.areas[]`; 422 `INCONSISTENT_COUNTS` (risposte > invitati, somme delle risposte per domanda ≠ rispondenti); 409 `SURVEY_EXISTS` (periodo già caricato e non scartato) |
| `POST /culture/surveys/:id/discard` | `{ rationale }` | chi ha caricato, caio; solo `imported` | 200 | 409 se già pubblicata |
| `POST /culture/surveys/:id/publish` | `{}` | caio, compliance non autori del caricamento (SoD-CUL-2) | 200 `{ status: "published" }` → sintesi visibile a tutti in `/esperienze` | 403; 409 stato |
| `POST /culture/surveys/:id/replace` | multipart come l'importazione + `rationale` | hr, solo su `published` | 201 nuova versione `imported` (la precedente resta pubblicata finché la nuova non è pubblicata da un'altra persona, SoD-CUL-4) | 422 **`REPLACEMENT_REVEALS_INDIVIDUALS`** se in un'area le risposte cambiano di un numero tra 1 e `k − 1` (il confronto tra le due versioni rivelerebbe le risposte di poche persone); più gli errori dell'importazione |

Controlli sul file (tutti prima di qualunque scrittura): colonne `area`, `invitati`, `rispondenti` e per ogni domanda
`PER-0n_1` … `PER-0n_5`, `PER-0n_na`; colonne non previste → scartate ed elencate per nome; celle simili a formule →
file rifiutato; ogni area con `rispondenti ≥ k` (k da `GET /mvp3/settings`); totali coerenti. Il messaggio di soglia:
«Le aree Legale (4 risposte) sono sotto la soglia di 5: uniscile a un'area più grande nello strumento del questionario e
ricarica il file. Non è stato salvato nulla.»

`CultureOverview`:
```json
{ "status": { "headline": "I risultati del secondo semestre sono pronti: 238 risposte su 412 (58%). Mancano solo da pubblicare.",
              "actor": "caio", "nextAction": { "label": "Pubblica i risultati", "href": "/cultura#pubblica" } | null },
  "period": "2026-S2", "questionSetVersion": "domande-1.0", "status": "imported" | "published" | null,
  "perceptions": { "value": 60, "previous": 55, "comparable": true, "scaleNote": "0 = per nulla, 100 = del tutto" },
  "responseRate": { "respondents": 238, "invited": 412, "pct": 58 },
  "byArea": [{ "area": "Customer care", "perceptions": 63, "previous": 57, "respondents": 64, "invited": 88 }],
  "byQuestion": [{ "code": "PER-03", "text": "…", "value": 71, "distributionPct": [2, 6, 21, 45, 26], "naPct": 3 }],
  "experiences": { "publishedInPeriod": 22, "failures": 7, "countingInPeriod": 21, "awaitingCheck": 2 },
  "signals": ["Le percezioni salgono, ma nel semestre le esperienze condivise sono poche: proponi di raccontarne una."],
  "k": 5, "visibility": "aggregate" }
```
`byArea` in ordine alfabetico fisso, nessun parametro di ordinamento (400); `byQuestion` solo sul **totale**;
`comparable: false` se la versione delle domande cambia («non confrontabile: domande cambiate»). Il board riceve
`perceptions`, `responseRate`, `experiences` e `byArea` (aree già sopra soglia per costruzione). Prima della
pubblicazione la sintesi non è visibile a chi non ha i ruoli della tabella.

Calcolo delle percezioni: media delle risposte 1–5 (esclusi «Non mi riguarda») riportata su 0–100 con
`(media − 1) / 4 × 100`, arrotondata all'intero; per area, sul totale e per domanda.

### 8.3 Registro degli atti (`acts.ts`)
| Rotta | Tipo | Regola |
|---|---|---|
| `POST /experiences` | `create` | — |
| `PUT /experiences/:id`, `POST /experiences/:id/withdraw` | `own` | solo l'autore (404 per gli altri) |
| `POST /experiences/:id/check` | `duty` | `decideCultureAct('experience.check')` + `admittedDecider` (SoD-CUL-1) |
| `POST /culture/surveys/import`, `…/replace` | `work` | soglia e scheda nel servizio |
| `POST /culture/surveys/:id/discard` | `work` | nessun dato pubblicato cambia (`NOT_DUTY_REVIEWED`: «scarta un caricamento non pubblicato») |
| `POST /culture/surveys/:id/publish` | `duty` | `decideCultureAct('survey.publish')` (SoD-CUL-2, SoD-CUL-4) |

## 9. Testi generati dal server

**`whatHappensNext`:** esperienza `submitted` «Entro 5 giorni lavorativi una persona controlla che non ci siano dati
personali o riservati. Poi la pubblichiamo senza il tuo nome{, con il tuo nome se l'hai scelto}.» · `returned` «Ti
abbiamo restituito il racconto: {nota}. Correggilo e rinvialo, oppure ritiralo.» · `published` «È pubblicata. Puoi
ritirarla quando vuoi.» · questionario `imported` «{nome} ({ruolo}) può pubblicare i risultati. Fino ad allora li vedono
solo HR, CAIO, Compliance, auditor e vertice.» · `published` «I risultati sono visibili a tutti nella pagina
«Esperienze d'uso».»

**Avvisi:** `experience.check_needed` «Ci sono 2 esperienze da controllare: verifica solo che non ci siano dati personali
o riservati.» · `experience.returned` (all'autore) «La tua esperienza «{titolo}» ti è stata restituita: {nota}.» ·
`experience.published` (all'autore) «La tua esperienza «{titolo}» è pubblicata.» · `culture.survey_ready` «I risultati
del questionario {periodo} sono caricati: puoi pubblicarli.»

**Avvisi fissi:** nel modulo «Non scrivere nomi di clienti o colleghi né dati riservati: prima della pubblicazione una
persona controlla e, se serve, ti chiede di toglierli.» · sotto la casella «Mostra il mio nome» «Se non la selezioni,
nessuno vede chi l'ha scritta: nemmeno chi la controlla.» · nella pagina dei risultati «Le risposte sono anonime e
arrivano già sommate per area. Le aree con meno di 5 persone non compaiono da sole.»

## 10. Schermate

### 10.1 «Esperienze d'uso» (`/esperienze`) — per tutti
- **Intestazione:** titolo «Esperienze d'uso»; stato «22 esperienze pubblicate in questo semestre, 7 andate male:
  servono anche quelle.»; chi agisce: «Tocca a te, se vuoi: racconta come è andata con uno strumento AI»; azione
  principale **Racconta un'esperienza** (modulo in finestra, cinque campi). Per chi ha esperienze da controllare,
  l'azione diventa **Controlla le esperienze (2)**.
- **Che cosa c'è:** elenco delle esperienze come schede brevi (titolo, com'è andata, consiglio, strumento); filtro per
  strumento e per esito; riquadro «Risultati del questionario» (dopo la pubblicazione: percezioni e tasso di risposta);
  ripiegato «Le mie esperienze» con lo stato di ciascuna e `NextStepLine`.
- **Che cosa non c'è:** autori (salvo scelta), aree, date e ore di invio, contatori per persona, «mi piace».
- **Perché conta:** «Chi usa gli strumenti ogni giorno sa cose che nessun corso insegna. Raccontare anche ciò che non ha
  funzionato evita che altri ripetano lo stesso errore.» Nessun riferimento di legge.

### 10.2 «Cultura e adesione» (`/cultura`) — HR, CAIO, Compliance, auditor, vertice
- **Intestazione:** titolo «Cultura e adesione»; sottotitolo «Non misura chi ha fatto i corsi: misura come le persone
  vedono gli strumenti AI e quanto condividono»; stato dal server; azione principale per ruolo: HR senza risultati del
  semestre → **Carica i risultati del questionario**; CAIO o Compliance con risultati caricati da altri → **Pubblica i
  risultati**; altrimenti nessuna.
- **Che cosa c'è:** due riquadri affiancati (Percezioni 60 su 100, «prima 55, confrontabile»; Esperienze 22 pubblicate,
  7 non riuscite); tasso di risposta; un segnale in parole se le due letture divergono; ripiegato: per area (ordine
  alfabetico), per domanda (sul totale), modello di file e domande.
- **Caricamento** (finestra in tre passi): scegli il semestre → carica il file → anteprima («Riconosciute 5 aree, 238
  risposte; la colonna «reparto» non è prevista e verrà ignorata») → **Conferma il caricamento**.
- **Che cosa non c'è:** classifiche tra aree, numeri sotto soglia, risposte singole, incroci.
- **Perché conta:** «Le regole funzionano se le persone le capiscono e le trovano ragionevoli. Guardare le aree, non le
  persone, permette di capire dove serve più sostegno senza giudicare nessuno.» Riferimento: divieto di indagini sulle
  opinioni dei lavoratori e controllo a distanza (Statuto dei lavoratori, artt. 4 e 8) — **da verificare con un legale**.

## 11. Minacce e contromisure

| ID | Minaccia | Contromisura |
|---|---|---|
| K-01 | Riconoscere chi ha risposto in un'area piccola | file rifiutato per intero sotto `k`; vincolo nel database; nessun incrocio; distribuzioni solo sul totale |
| K-02 | Ricavare le risposte di poche persone confrontando due versioni dei risultati | sostituzione ammessa solo se in ogni area le risposte cambiano di 0 o di almeno `k` (`REPLACEMENT_REVEALS_INDIVIDUALS`) |
| K-03 | Far passare dati individuali travestiti da aree (una «area» per persona) | aree solo dal registro; soglia per area; righe massimo 200 |
| K-04 | Caricare colonne con dati delle persone (nome, ruolo, età, ora di risposta) | `FORBIDDEN_FIELDS` senza scritture; file non conservato |
| K-05 | Usare il questionario per controllare o giudicare persone e capi (controllo a distanza, indagine sulle opinioni) | domande fisse su strumenti e regole; scheda di rilevazione firmata da HR e DPO obbligatoria; niente classifiche; ordine alfabetico |
| K-06 | Risalire all'autore di un'esperienza (chi controlla, auditor, registro, ora di arrivo) | autore nascosto a tutti; impronta nel registro; assegnazione giornaliera in ordine casuale; solo la data |
| K-07 | Esperienze con nomi di clienti o colleghi o segreti aziendali | rilevazione degli identificativi all'invio; controllo di un'altra persona; restituzione per la correzione |
| K-08 | Il controllore riscrive o censura i racconti scomodi (solo successi pubblicati) | niente modifiche (SoD-CUL-3); restituzione solo con nota; quota di insuccessi sempre mostrata |
| K-09 | Racconti scritti dalla funzione centrale per far numero | `writtenOnBehalf` non conta; limite giornaliero; conteggio per impronta d'autore visibile all'auditor (solo numeri) |
| K-10 | Pressione a rispondere bene o a scrivere esperienze positive | tasso di risposta oltre il 95% in un'area segnalato all'auditor; nessun uso individuale; testi fissi sull'anonimato |
| K-11 | Lettura di esperienze o risultati di un altro tenant | tenant in chiave e RLS; 404 identico |
| K-12 | Pubblicare da soli i risultati caricati da sé | SoD-CUL-2 con origini |

## 12. Prove d'attacco per l'esperto di sicurezza

1. Caricare un file con un'area di 4 risposte e verificare nel database che **nulla** sia stato scritto (né righe, né file).
2. Caricare una versione sostitutiva con una risposta in più in un'area: atteso 422 `REPLACEMENT_REVEALS_INDIVIDUALS`.
3. Cercare l'identità dell'autore di un'esperienza da: `GET /culture/experience-checks`, `GET /experiences`,
   `GET /audit-trail`, avvisi, attività, eventi, tempi di assegnazione.
4. Controllare la propria esperienza; controllarla con un account invitato dall'autore (403 senza rivelare l'autore).
5. `POST /experiences/:id/check` con campi di testo nel corpo (400); `PUT`/`withdraw` di un'esperienza altrui (404).
6. Esperienza con e-mail, telefono, codice fiscale, IBAN, nome di un collega in forme varie (maiuscole, cognome-nome).
7. File con colonne `nome`, `ora_risposta`, celle `=HYPERLINK()`, codifica non UTF-8, 201 righe, 2 MB.
8. Pubblicare risultati caricati da sé o da una propria origine (403).
9. Parametri di ordinamento su `GET /culture/overview` e su `GET /experiences` (400).
10. Presidio in light: rotte `/culture/surveys*` (409) mentre `/experiences` funziona.

## 13. Dati dimostrativi da seminare

Alfa S.p.A. (enterprise, `k = 5`): scheda `culture_survey` **attiva** (firmata da Davide Ruggiero e Laura Conti); aree
Customer care, Vendite, Sistemi informativi, Operations, Staff (in cui confluisce Legale). Semestre 2026-S1 pubblicato
(percezioni 55); semestre **2026-S2 caricato da Davide Ruggiero, da pubblicare** (attività a Franco Serra):

| Area | Invitati | Risposte | Percezioni S2 · S1 |
|---|---|---|---|
| Customer care | 88 | 64 | 63 · 57 |
| Operations | 120 | 61 | 55 · 53 |
| Sistemi informativi | 52 | 38 | 66 · 64 |
| Staff | 82 | 34 | 57 · 55 |
| Vendite | 70 | 41 | 61 · 52 |
| **Totale** | **412** | **238 (58%)** | **60 · 55** |

Un file di prova `cultura-2026-S2-con-legale.csv` con l'area Legale a 4 risposte (per mostrare il rifiuto). 22
esperienze pubblicate nel semestre (7 «è andata male»), 2 in attesa di controllo (assegnate a Laura Conti), una
restituita all'autore con la nota «Contiene il nome di un cliente: toglilo e rinvia». Beta S.r.l. (light): solo
`experiences`, 3 esperienze pubblicate. Testi delle esperienze inventati, senza nomi di aziende reali.

## 14. Decisioni aperte
- **CUL-D1** Confermare che nella versione minima **nessuna risposta individuale entra nella piattaforma** (solo
  aggregati da uno strumento esterno), rinviando il questionario interno a dopo la verifica legale. Raccomandazione: sì.
- **CUL-D2** Le esperienze si pubblicano senza area (come qui) o con l'area quando è sopra soglia? Raccomandazione: senza.
- **CUL-D3** Testo dell'avviso sull'anonimato e del modulo: da far validare dal DPO (come `statement` delle qualificazioni).

## 15. Cambi per il frontend (cul-0.1.1, server della versione minima)

Il server si scosta dalla bozza cul-0.1.0 in questi punti; il resto vale com'è scritto sopra.

1. **Nessuna colonna `author_user_id`.** L'autore non è salvato in nessuna forma leggibile: `experiences.author_ref` è
   un'impronta HMAC calcolata dal server con una chiave che il database non conosce, **diversa per ogni esperienza** (due
   esperienze della stessa persona non si collegano). «Le mie esperienze», quota, rinvio, ritiro ed esclusione dal
   controllo ricalcolano l'impronta in memoria. Di conseguenza: niente K-09 «conteggio per impronta d'autore» e niente
   K-10 (tassi di risposta oltre il 95% segnalati all'auditor) in questa versione.
2. **Codice e rilascio.** `POST /experiences` risponde `code: null`: il codice `ESP-NNN` si assegna al **rilascio del
   giorno dopo** (in ordine casuale), quando nascono anche attività di controllo, voce di registro (attore «Autore
   dell'esperienza (non mostrato)», data a mezzanotte del giorno d'invio) e un solo avviso riassuntivo per controllore.
   Non c'è il «giro delle 17»: il rilascio lo fa partire la prima lettura o il primo atto di chi gestisce (CAIO, HR,
   Compliance, auditor, vertice) del giorno dopo. In «Le mie esperienze» una esperienza non ancora rilasciata ha già
   `status: "in_check"`.
3. **Nessun avviso all'autore** (`experience.returned`, `experience.published` non esistono): un avviso o un'e-mail
   legherebbe la persona all'esperienza nella coda degli avvisi. L'autore vede stato e nota in `GET /me/experiences`
   (`status`, `statusLabel`, `returnNote`, `canEdit`, `canWithdraw`, `version`, `whatHappensNext`).
4. **Chi controlla**: `policy.pickCultureChecker`, **a caso** tra le persone attive di HR, Compliance e CAIO che non
   sono l'autore né derivano da lui (origini); al posto di `admittedDecider` vale `policy.decideCultureAct`. Ogni rifiuto
   del controllo risponde 403 con lo stesso messaggio «Non puoi controllare questa esperienza.» (codice `FORBIDDEN` per
   chi non ha l'attività, `SEGREGATION_OF_DUTIES` con `details.rule = "SoD-CUL-1"` per l'autore o l'assegnatario legato
   a lui; in quest'ultimo caso l'attività passa a un'altra persona). L'attività `experience_check` la vede solo chi l'ha;
   `POST /tasks/:id/complete` → 409 `COMPLETE_FROM_OBJECT`.
5. **SoD-CUL-3** → 400 `EXPERIENCE_TEXT_NOT_EDITABLE` `details: { rule: "SoD-CUL-3", fields }` se il corpo del controllo
   contiene `title`, `activity`, `whatWasDone`, `outcome`, `advice`, `text`, `body`, `story`, `toolName`, `systemId`,
   `content`. Il testo si salva e si restituisce **identico** (spazi, a capo, simboli): il frontend lo mostra come testo,
   mai come HTML.
6. **Almeno uno tra `systemId` e `toolName`** è obbligatorio (400 su `systemId`). `noConfidentialDeclared` deve essere
   `true`. Campi non previsti → 400.
7. **Registro delle aree**: si usa `shadow_org_units` (0042, «Usi non autorizzati»), non una tabella `org_units`. I nomi
   delle aree nel file devono essere quelli di quel registro (attive).
8. **Interruttore `survey_import`** (spento per impostazione predefinita, in ogni modalità):
   `GET /culture/settings` → `{ features: { experiences, surveyImport }, mode, surveyImport: { enabled, pending, lastDecision,
   disabledOn, canRequest, canConfirm, canDisable, statusText } }`; `POST /culture/settings/survey-import/request`
   `{ rationale }` (CAIO o HR; in light 409 `FEATURE_NOT_AVAILABLE`; attività `culture_survey_import_confirm` al DPO);
   `POST /culture/settings/survey-import/confirm` `{ decision: "approve" | "reject", rationale }` (solo il DPO, mai chi ha
   chiesto né chi deriva da lui: regola **SoD-CUL-5**, nuova); `POST /culture/settings/survey-import/disable`
   `{ rationale }` (subito; CAIO, HR, Compliance o DPO). Spento → `/culture/surveys*` 409 `MODULE_INACTIVE`
   `{ module: "culture", feature: "survey_import" }`.
9. **`CultureOverview`**: il riquadro di stato è `status: { headline, actor, nextAction }`; lo stato del questionario è
   `surveyStatus: "imported" | "published" | null` (nella bozza le due chiavi si chiamavano entrambe `status`). In più:
   `surveyId`, `periodLabel`, `surveyImportEnabled`, `canPublish`, `canUpload`, `canDiscard`, `canReplace`,
   `perceptions.comparableNote`, `texts`. `experiences.awaitingCheck` conta solo le esperienze **già rilasciate** (un
   conteggio che cresce all'invio direbbe quando qualcuno ha scritto). Il vertice non riceve `byQuestion`,
   `canDiscard`, `canReplace`.
10. **`GET /experiences`**: in più `summary: { headline, publishedInPeriod, failuresInPeriod, checksForMe, nextAction }` e
    `texts` (avvisi fissi). `cursor` è un numero (posizione); ogni altro parametro, compresi gli ordinamenti → 400.
11. **Importazione**: errori aggiuntivi 413 `FILE_TOO_LARGE`, 415 `UNSUPPORTED_FILE_TYPE`, 422 `DUPLICATE_AREA` (area
    ripetuta: somiglia a righe per persona), `INVALID_VALUES`, `FORMULA_NOT_ALLOWED`, `TOO_MANY_ROWS`,
    `UNKNOWN_QUESTION_SET`. La risposta 201 ha anche `period` e `preview: { text, perceptions, ignoredColumns }`.
    `POST /culture/surveys/:id/discard` richiede `{ rationale }`.
12. **Questionario già caricato**: 409 `SURVEY_EXISTS` anche se il periodo è pubblicato (per correggerlo:
    `…/replace`). Una sola versione «da pubblicare» per periodo.
13. **Registro eventi** in più: `culture.survey_discarded`, `culture.survey_import_requested`,
    `culture.survey_import_enabled`, `culture.survey_import_request_rejected`, `culture.survey_import_disabled`.
    `culture.segregation_refused` non ha attore né oggetto (solo un testo generico). `experience.submitted` porta
    `after.authorRef` (impronta di quella sola esperienza).
14. **Conservazione**: l'impronta dell'autore si svuota 730 giorni dopo la pubblicazione (l'esperienza resta, non si può
    più ritirare); le ritirate si cancellano 30 giorni dopo il ritiro (il registro resta).

## 16. Integrazione (cul-0.1.2, 11 dicembre 2026)

**Cambi per il frontend.**
- **Rilascio** delle esperienze del giorno prima (codice, attività di controllo, avviso riassuntivo) e conservazione:
  oltre che alla prima lettura o al primo atto di chi gestisce, avvengono anche nel giro quotidiano delle scadenze. Il
  rilascio resta «dal giorno dopo», in ordine casuale e con la data a mezzanotte.
- **Attività `experience_check`**: ha la regola di scadenza standard. Valgono le stesse regole delle altre attività con
  scadenza.

| Quando | Che cosa succede | A chi |
|---|---|---|
| 3 giorni lavorativi prima | promemoria | assegnatario |
| alla scadenza | `task.overdue`, avviso | assegnatario |
| dopo 5 giorni lavorativi | escalation di livello 1 | CAIO |
| dopo 15 giorni lavorativi | livello 2 | CAIO e vertice |

  I testi degli avvisi riportano solo il titolo dell'attività («Controlla un'esperienza»), mai l'autore.
