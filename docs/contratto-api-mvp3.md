# Contratto API — MVP 3 (tappa 0 «base comune» e fondamenta della tappa 1 «competenze e qualificazioni»)

Versione **mvp3-0.4.2** · 12 dicembre 2026 · si aggiunge a `contratto-api.md` 0.6.5 (che resta valido e non cambia).
Progetto: `docs/analisi/10-mvp3/` (00-piano, 01-competenze, 09-dipendenze, **10-identita-delle-persone**). Codice: `backend/src/mvp3/`.

## mvp3-0.4.2 (giro 23, T-229) — «manca una persona ammessa» al posto dei 409

Testimone, concessione, conferma dei qualificatori, seconda approvazione del collegamento, chiusura della persona,
risoluzione di un'identità contestata, riesame d'indipendenza e politica formativa: la persona che conferma o approva è
scelta escludendo le parti **con le origini** (chi è stato creato, invitato o nominato da una parte, o l'ha fatto, a
catena, 12 mesi). Se nessuno è ammesso la richiesta **nasce lo stesso**, senza assegnatario, con l'attività
`decider_missing` (vedi `contratto-api.md` 0.25.0): **non** si risponde più `409 NO_CONFIRMER` né `409 NO_APPROVER`
(politica formativa). L'indipendenza di una verifica (chi conduce, registra, conferma, concede) e la conferma del
testimone escludono anche chi è legato per origine alla persona verificata (`403 SEGREGATION_OF_DUTIES`, motivo in
parole). Gli elenchi di errori più sotto che citano `NO_CONFIRMER` / `NO_APPROVER` valgono fino a mvp3-0.4.1.

## mvp3-0.4.x — da leggere per primo: sequenza «identità → verifica → conferma → concessione»

Questa sezione **sostituisce** le regole sull'identità delle versioni 0.2.0–0.3.3 (in fondo restano come storia; dove
contrastano vale questa sezione). È aggiornata alla **0.4.1**: le novità della 0.4.1 sono segnate **[0.4.1]** e
descritte in dettaglio in fondo («Modifiche dopo la prima stesura», mvp3-0.4.1). Regola e diagramma:
`docs/analisi/10-mvp3/10-identita-delle-persone.md`.

**Passo per passo, per una riga della popolazione:**
1. **Chiarire l'identità** (HR) — `POST /people/persons/:id/link-user`:
   - `{ userId, rationale }` con nome dell'utente uguale o simile → **200** `{ personId, identity: "linked", mode: "immediate", noticeTaskId }`;
     l'utente riceve `person_link_confirmation` per contestarlo («Sì, sono io» / «No, non sono io»);
   - nome diverso → 409 `LINK_NAME_MISMATCH`; con `confirmMismatch: true` → **202** `{ personId, identity: "pending_link",
     mode: "proposal", proposalId, userTaskId, secondTaskId }`: conferma l'utente (e una seconda persona se c'è un utente
     dal nome simile); finché non conferma la riga è «collegamento in attesa»;
   - `{ userId: null, rationale }` → **200** `{ personId, identity: "declared" }` («non è un utente della piattaforma»).
   - Una sola volta: su una persona già collegata, dichiarata o chiusa → 409 `PERSON_ALREADY_LINKED` /
     `IDENTITY_ALREADY_CLEARED` / `PERSON_CLOSED`; su una persona contestata → 409 `CONTEST_PENDING` **[0.4.1]**;
     ricollegare l'utente che l'ha contestata → 409 `CONTESTED_BY_USER` **[0.4.1]**. Non ci sono più
     `annulledAssessments` né `declaredNotAUser`.
2. **Registrare la verifica** — `POST /people/person-roles/:id/assessments`. Prima del passo 1 → **409
   `IDENTITY_NOT_RESOLVED`** con `details: { identity: "unresolved" | "pending_link" | "contested", who: "hr" |
   "linked_user" | "second_person", next: "link_or_declare" | "confirm_link" | "resolve_contest" }` e un messaggio da
   mostrare così com'è. Persona chiusa → 409 `PERSON_CLOSED`.
   Risposta: `{ id, personRoleId, passed, methodAllowed, confirmation: "not_required" | "pending", confirmationKind:
   "assessor" | "witness" | null, confirmationTaskId, grantTaskId }`. Il valore `identity_check` non esiste più.
3. **Conferma** (se `confirmation: "pending"`):
   - verificatore (`assessor`, se ha registrato un altro): attività `assessment_confirmation`, etichette «Sì, l'ho
     condotta io» / «No, non l'ho condotta»;
   - testimone di HR/CAIO (`witness`, persona dichiarata non utente e chi conduce registra da sé): attività
     **`assessment_witness_confirmation`** **[0.4.1]**, etichette proprie «Confermo la verifica» / «Non la confermo».
   Un «no» annulla la verifica.
4. **Concessione**: `qualification_grant` come prima; il gate ha `assessment_independent` («Nessuno tra chi ha
   verificato, registrato, confermato e concede risulta essere la persona»), valutata adesso.
5. **Dopo**: a ogni lettura l'indipendenza si **calcola** (senza scrivere) **[0.4.1]**: una qualificazione che la perde
   appare subito `status: "under_review"`, `reviewTrigger: "independence_lost"` con il motivo preciso in
   `reviewReason`. Lo stato, l'evento `qualification.independence_lost` e l'attività `qualification_independence_review`
   a HR li scrive **una volta sola** l'orologio delle scadenze (o la chiusura del riesame). Chiudere quel riesame con
   `confirmed` → 409 `INDEPENDENCE_LOST` (servono `reassess` o `revoked`).

**Identità stabile — contestazione e chiusura [CAMBIA in 0.4.1].** Se l'utente collegato contesta (`reject` su
`person_link_confirmation` in modo «notice»), da subito: l'utente è staccato e non vede più nulla in
`/me/qualifications`, le qualificazioni sono `revoked`, le attività aperte annullate. **La persona però non si chiude**:
`identity: "contested"`, le righe restano aperte (`state: "identified"`, `endedOn: null`) e **contano nel
denominatore come scoperte** («identità contestata: da chiarire»), `nextStep: "resolve_contest"`. Decide una seconda
persona — HR non coinvolto, altrimenti CAIO o Compliance — con l'attività `person_contest_resolution`:
`approve` «Il ruolo non è più occupato: chiudi la persona» (persona chiusa, `closedReason: "identity_contested"`) oppure
`request_integration` «La persona c'è: va chiarita di nuovo» (torna `identity: "unresolved"`). Una contestazione con
nome coincidente arriva come **anomalia** nei fatti dell'attività; una contestazione ripetuta dello stesso utente è
segnalata. HR può chiedere la chiusura per identità sbagliata con `POST /people/persons/:id/close` `{ rationale }`:
senza qualificazioni vive → 200 `{ personId, closed: true }`; con qualificazioni vive → **202** `{ personId, closed:
false, taskId }`, decide una seconda persona (CAIO o Compliance) con `person_closure` («Chiudi la persona» / «Non
chiudere»). Errori: `PERSON_CLOSED`, `CLOSURE_PENDING`, `NO_CONFIRMER`, `CONTEST_PENDING`. Una persona chiusa non si
riapre né si ricollega: se ne inserisce una nuova. **Le persone chiuse si ritrovano** con `GET /people/persons/closed`
**[0.4.1]**.

**Elenco della popolazione — lo stato dice la verità.** PersonRole (tutti i livelli) ha:
- `identity`: `"linked" | "declared" | "pending_link" | "unresolved" | "contested" | "closed"` (`contested` **[0.4.1]**);
- `nextStep`: `"resolve_identity" | "resolve_contest" | "await_link_confirmation" | "record_assessment" |
  "await_confirmation" | "grant" | "close_review" | null` — **è il campo da usare per il pulsante della riga**
  («Chiarisci l'identità», «Contestazione: decide una seconda persona», «Registra la verifica», «In attesa di
  conferma», «Concedi», «Chiudi il riesame»);
- `qualification.reviewReason` **[0.4.1]** (livelli `individual` e `pseudonymous`): il motivo preciso del riesame in
  parole semplici (es. «chi ha condotto la verifica è ora l'owner dell'impiego»);
- `state` non resta più `in_assessment` dopo un rifiuto o un annullamento: torna `identified` se non c'è una conferma
  o una concessione in attesa.

**Visibilità delle attività nuove:** `person_closure`, `person_reinsert`, `qualification_independence_review`,
`person_contest_resolution` **[0.4.1]** come le attività di collegamento: chi deve decidere (o l'ha decisa), chi l'ha
chiesta e HR; `assessment_witness_confirmation` **[0.4.1]** come `assessment_confirmation`.

## Convenzioni (come il contratto 0.6.5)

- Base `/api/v1`, JSON camelCase, autenticazione con `X-Demo-User` (sviluppo). Il tenant viene SEMPRE dalla sessione.
- Errori `{ error: { code, message, details } }`. Campi non previsti nel corpo o nella query → **400** `VALIDATION_ERROR`.
  ID malformati e risorse di altri tenant → **404** identico a «inesistente».
- `rationale`: 10–5.000 caratteri dopo il trim.
- Presidio spento → **409 `MODULE_INACTIVE`** (stesso codice del contratto 0.6.5; il progetto MVP 3 lo chiama
  MODULE_NOT_ACTIVE: si usa quello già esistente). Le rotte `/people/*` richiedono il presidio `people`.
- I tentativi respinti per segregazione (403 `SEGREGATION_OF_DUTIES`) sono registrati nel registro eventi.
- Campo `visibility` (`individual` | `role_limited` | `pseudonymous` | `aggregate`) nelle risposte con dati di persone.
- Le persone compaiono con uno **pseudonimo** `P-XXXXXX`; il nome (`displayName`) solo con visibilità `individual`
  (HR, l'interessato per sé) e, per l'owner, solo per i **sorveglianti** dei propri impieghi.
- Mai ordinamenti per esito o punteggio sulle persone: l'ordine è fisso (classe di priorità, scadenza, pseudonimo).

## Errori nuovi

| HTTP | Codice | Quando |
|---|---|---|
| 409 | `WORKER_DATA_COLLECTION_MISSING` | raccolta di dati sui lavoratori senza scheda di rilevazione attiva per la finalità, o scheda che non prevede il campo raccolto. `details: { purpose, collectionId, missing: string[] }` — frasi pronte per l'interfaccia |
| 409 | `COLLECTION_INCOMPLETE` | firma di una scheda a cui manca qualcosa (informativa, esito Statuto art. 4). `details.missing[]` |
| 409 | `COLLECTION_NOT_DRAFT` / `COLLECTION_NOT_ACTIVE` | modifica o firma di una scheda non in bozza / sospensione di una scheda non attiva |
| 409 | `K_MIN_DECREASE_NOT_ALLOWED` | soglia di numerosità abbassata (`details.current`) |
| 409 | `QUALIFIER_EXISTS` / `QUALIFIER_REVOKED` | designazione già presente / già revocata |
| 422 | `FORBIDDEN_FIELDS` | file con colonne di dati vietati (retribuzione, codice fiscale, salute, valutazioni, …): nessuna scrittura. `details.columns[]` |
| 422 | `MISSING_COLUMNS` | colonne obbligatorie assenti. `details.columns[] = { key, label, aliases[] }` |
| 422 | `MALFORMED_FILE` | CSV non leggibile (virgolette non chiuse, troppe righe: massimo 5.000) |
| 415 | `UNSUPPORTED_FILE_TYPE` | file non CSV (XLSX non ancora: «Salva con nome → CSV») |
| 413 | `FILE_TOO_LARGE` | file oltre 2 MB |
| 409 | `IMPORT_ALREADY_RESOLVED` | lotto già confermato o scartato |
| 409 | `SNAPSHOT_EXISTS` | fotografia di un indicatore già presente per periodo e regole |
| 400 | `SELF_ASSESSMENT_NOT_ADMITTED` | autovalutazione come metodo di verifica o tra i metodi di un ruolo |
| 400/409 | `METHOD_NOT_ALLOWED_FOR_ROLE` | ruolo: metodo non ammesso per i sorveglianti (400); verifica: metodo non ammesso dal ruolo con esito superato (409; con esito non superato si registra come tentativo) |
| 409 | `CRITICALITY_COMPUTED` | togliere la criticità calcolata a un ruolo (direttamente o togliendo sorveglianza/decisioni/titolarità) |
| 409 | `VALIDITY_INCREASE_REQUIRES_POLICY` | allungare la validità di un ruolo fuori dalla politica formativa |
| 409 | `ROLE_PROFILE_EXISTS` | nome di ruolo già usato |
| 409 | `ALREADY_IN_POPULATION` | stessa persona, stesso ruolo, stesso impiego già attivi. `details.personRoleId` |
| 409 | `PERSON_EXISTS` | utente già collegato a una persona |
| 409 | `ROLE_ENDED` / `ALREADY_CONFIRMED` | riga terminata / già confermata |
| 409 | `NOT_UNDER_REVIEW` | chiusura di un riesame inesistente o già chiuso |
| 409 | `GATE_NOT_SATISFIED` | decisione di concessione con condizioni non soddisfatte. `details.unmet[] = { key, label, detail }` |
| 409 | `GRANT_REQUEST_CLOSED` | richiesta di concessione superata da una verifica più recente |
| 400 | `EVIDENCE_NEVER_ADMITTED` | politica che ammette la sola frequenza, un convegno o la certificazione di prodotto del fornitore |
| 409 | `POLICY_IN_REVIEW` / `NO_POLICY_DRAFT` / `NO_APPROVER` / `POLICY_STATE_CHANGED` | politica formativa |
| 409 | `DENOMINATOR_DECREASE_REQUIRES_DECISION` | ridurre il gruppo destinatario di una misura di alfabetizzazione |
| 405 | `METHOD_NOT_ALLOWED` | `POST /people/qualifications` (una qualificazione si concede solo con la decisione) |

---

## 1. Base comune (tappa 0)

### 1.1 Soglia minima di numerosità (CC-3)

- `GET /mvp3/settings` (tutti) → `{ kMin: 5, platformMinimum: 5, canRaise: boolean }`
- `PUT /mvp3/settings/k-min` (CAIO) `{ kMin: int, rationale }` → `{ kMin, previous }`. Solo verso l'alto (anche il
  database lo impedisce); abbassare → 409 `K_MIN_DECREASE_NOT_ALLOWED`. Evento `mvp3.k_min_raised`.

Regole applicate dal server a OGNI aggregato su persone (vista d'insieme, report, export futuri), con la stessa funzione:
celle con meno di `k` persone non mostrate (fuse nella cella madre se c'è una gerarchia); **soppressione complementare**
finché dal totale meno le celle visibili non si ricava un gruppo tra 1 e `k−1` persone; totale sotto `k` → nulla.
Una sola variabile per volta (nessun incrocio). Cella soppressa: `{ suppressed: true }` senza valori.
Testo per l'interfaccia: «Meno di 5 persone: il dato non si mostra per proteggere la riservatezza.»

### 1.2 Qualificatori degli utenti (DPO)

- `GET /mvp3/qualifiers` (CAIO, Compliance, HR, auditor) → `[{ id, userId, userName, qualifier, label, grantedAt }]`
- `POST /mvp3/qualifiers` (CAIO) `{ userId, qualifier: "is_dpo" | "is_ip_officer" | "is_legal_counsel", rationale }` → 201
- `POST /mvp3/qualifiers/:id/revoke` (CAIO) `{ rationale }` → `{ id, revoked: true }`

Seed: Laura Conti (Alfa) e Marta Gallo (Beta) sono DPO.

### 1.3 Scheda di rilevazione sui lavoratori (CC-2)

Nessuna raccolta di dati riferibili a lavoratori parte senza una scheda **attiva** per la sua finalità che preveda i
campi raccolti. La scheda non decide la base giuridica né l'esito sullo Statuto: li registra.

- `GET /worker-data-collections/purposes` → per finalità: `{ purpose, label, module, statuteArt4Sensitive, dataItems: [{ key, label }], legalWarnings: [{ text, isObligation: false }], destinationConstraints }`
- `GET /worker-data-collections/clearance?purpose=` → `{ purpose, cleared, collectionId, missing: string[] }` (per dire subito che cosa manca)
- `GET /worker-data-collections` · `GET /worker-data-collections/:id` (tutti i ruoli) → `WorkerDataCollection`
- `POST /worker-data-collections` (HR, Compliance, CAIO) → 201, in bozza:
  ```json
  { "purpose": "qualification_register", "title": "…", "description": "…",
    "dataItems": ["display_name", "employment_type", "role_profile", "system", "basis", "assessment_method", "assessment_date",
                  "assessment_outcome", "assessor", "evidence_kind", "qualification_validity", "training_participation"],
    "legalBasisNote": "testo del DPO", "noticeReference": "Informativa v1", "noticeGivenOn": "2026-11-15",
    "statuteArt4Assessment": "not_applicable | agreement_in_place | authorisation_in_place | pending | legal_review_required",
    "statuteArt4Note": null, "destinationAdditions": null, "retentionMonths": 36, "individualVisibility": ["hr", "subject"] }
  ```
  `purpose` ∈ `qualification_register`, `skill_assessment`, `observation_on_job`, `culture_survey`,
  `shadow_ai_technical_detection`, `hr_sync`, `benefit_measurement_on_staff`. `dataItems` dall'elenco chiuso della
  finalità (altrimenti 400 con `details.allowed`). `individualVisibility` ⊂ {`hr`,`subject`,`dpo`} e contiene sempre `subject`.
- `PATCH /worker-data-collections/:id` (solo bozza; stessi campi tranne `purpose`): se il contenuto cambia, **le firme già
  apposte sono annullate** (`signatures.hr = null`).
- `POST /worker-data-collections/:id/sign` `{ as: "hr" | "dpo" }`: come HR firma un utente con ruolo `hr`, come DPO
  l'utente designato `is_dpo`. **Due persone diverse** (la stessa persona per le due firme → 403 `SEGREGATION_OF_DUTIES`).
  Con la seconda firma la scheda diventa `active`, `reviewDueOn` = oggi + 12 mesi, e l'eventuale scheda attiva della
  stessa finalità passa a `superseded`. Per `observation_on_job`, `shadow_ai_technical_detection`, `hr_sync` con esito
  art. 4 `pending`/`legal_review_required` la firma è rifiutata (409 `COLLECTION_INCOMPLETE`).
- `POST /worker-data-collections/:id/suspend` (HR, Compliance, CAIO o DPO) `{ rationale }` → `suspended` (definitivo:
  per riprendere si crea una nuova scheda). Nessuna nuova raccolta; i dati raccolti restano secondo la conservazione.

`WorkerDataCollection`:
```json
{ "id": "…", "code": "SCH-001", "purpose": "qualification_register", "purposeLabel": "Registro delle qualificazioni", "module": "people",
  "title": "…", "description": "…", "dataItems": [{ "key": "display_name", "label": "Nome della persona" }],
  "legalBasisNote": "…", "noticeReference": "…", "noticeGivenOn": "2026-11-15", "statuteArt4Assessment": "not_applicable",
  "statuteArt4Note": null, "destinationConstraints": "I dati raccolti con questa scheda servono solo alla finalità indicata. Sono esclusi la valutazione delle prestazioni e qualunque uso disciplinare.",
  "destinationAdditions": null, "retentionMonths": 36, "individualVisibility": ["hr", "subject"],
  "status": "draft | active | suspended | expired | superseded",
  "signatures": { "hr": { "userId": "…", "name": "Davide Ruggiero", "at": "…", "current": true } | null, "dpo": null },
  "activatedAt": null, "reviewDueOn": null, "closedReason": null,
  "missing": ["Indica la data in cui è stata resa l’informativa.", "Manca la firma di HR.", "Manca la firma del DPO."],
  "legalWarnings": [{ "text": "Da verificare con un legale: …", "isObligation": false }], "createdAt": "…" }
```
`status: expired` è calcolato quando `reviewDueOn` è passato (revisione annuale). `legalWarnings` sono **avvisi**, mai obblighi.

Demo: in Alfa la scheda `SCH-001` è in bozza: `POST /people/person-roles` risponde 409 `WORKER_DATA_COLLECTION_MISSING`
con `missing` = «La scheda SCH-001 è in bozza.», «Indica la data in cui è stata resa l’informativa.», «Manca la firma di HR.», «Manca la firma del DPO.».

### 1.4 Indicatori versionati (CC-4)

- `GET /mvp3/indicators` (CAIO, Compliance, auditor, board, HR) → `[{ key, label, module, rulesVersion, numerator, denominator, perimeter, inScore: false }]`
- `GET /mvp3/indicators/:key/snapshots` → `{ key, items: [{ period, rulesVersion, numerator, denominator, moduleActive, perimeter, recalculated, computedAt }], explanation: { comparable, delta, effects: [{ kind: "rules" | "perimeter" | "data", points, text }], reasons[] } | null }`

Le fotografie si scrivono solo dal server (job, aggancio E10) e non si modificano (database in sola aggiunta). Se le
regole cambiano senza ricalcolo del periodo precedente, `comparable: false` e il confronto non si mostra. A presidio
spento il dato resta calcolato (`moduleActive: false`): spegnere non lo migliora.

### 1.5 Importazione da file

- `GET /imports/kinds` → tipi che il ruolo può importare: `[{ kind, label, module, purpose, mappingVersion, note, columns: [{ key, label, aliases[], required }] }]`
- `POST /imports` multipart: `kind` + `file` (CSV UTF-8, separatore `,` o `;`, max 2 MB, max 5.000 righe) → **201**
  `{ batchId, kind, counts: { rows, valid, quarantined, applied: 0, proposed }, discardedFields: string[], quarantine: [{ rowNo, reason }], countsAsQualification?: false }`
  - colonne vietate → 422 `FORBIDDEN_FIELDS` senza scritture; colonne non previste → scartate **prima** della scrittura ed elencate per nome;
  - righe non valide (valore fuori elenco, riferimento sconosciuto, cella simile a una formula, riga ripetuta) → quarantena con un motivo che non riporta i valori;
  - **niente è applicato al caricamento**: le righe valide sono proposte.
- `GET /imports` · `GET /imports/:id` (solo il ruolo del tipo, es. HR) → lotto con `rows: [{ rowNo, state, reason, values, targetId }]`, `visibility: "individual"`. Dopo 30 giorni i valori delle righe si cancellano.
- `POST /imports/:id/apply` `{ rationale }` → applica le righe valide (ognuna con le stesse regole delle rotte; un errore mette la riga in quarantena) → `{ batchId, state: "applied", counts, quarantine[] }`. Se il tipo può migliorare un indicatore, chi ha caricato non conferma (403).
- `POST /imports/:id/discard` `{ rationale }` → `discarded`, valori delle righe cancellati.

Tipi (presidio `people`, finalità `qualification_register`, ruolo HR):

| kind | Colonne (alias) | Note |
|---|---|---|
| `person_role` | `pseudonimo` · `nome` (display_name, nominativo) · `tipo_rapporto` (dipendente, somministrato, collaboratore, personale_fornitore) · `fornitore` · **`ruolo`** · **`base`** (attività, sorveglianza, decisione, titolarità, shadow_ai; «organigramma» → quarantena) · `codice_impiego` | persona nuova (nome + tipo) o esistente (pseudonimo); le righe entrano `pending_confirmation` |
| `training_participation` | **`pseudonimo`**, **`ruolo`**, `codice_impiego`, **`percorso`**, **`iscritto_il`** (AAAA-MM-GG o GG/MM/AAAA), **`frequentato`** (sì/no), `completato_il` | `countsAsQualification: false` |

---

## 2. Persone e competenze (tappa 1, fondamenta) — presidio `people`

### 2.1 Vista d'insieme

`GET /people/overview` (tutti tranne procurement) →
```json
{ "status": { "headline": "6 ruoli critici su 25 non hanno una qualificazione valida.", "actor": "hr",
              "nextAction": { "label": "Apri i ruoli scoperti", "href": "/persone/scoperti" } | null,
              "note": "Conta solo chi ha superato una verifica. Aver frequentato un corso non basta." },
  "criticalCoverage": { "suppressed": false, "numerator": 19, "denominator": 25, "perimeter": { "pendingConfirmation": 0 },
                        "rulesVersion": "qualified-roles-1.0.0", "inScore": false,
                        "plannedScore": { "rulesVersion": "score-2.0.0", "component": "qualified_roles", "weight": 0.1, "active": false },
                        "policyVersion": 0, "populationVersion": null },
  "byFamily": [{ "family": "use", "label": "Chi usa nei processi", "suppressed": false, "numerator": 9, "denominator": 11 },
               { "family": "build", "label": "Chi costruisce", "suppressed": true }],
  "expiringWithin60Days": 1, "underReview": 0, "uncoveredOver30Days": 2,
  "literacy": { "roleGroupsWithMeasure": 7, "roleGroups": 8 }, "k": 5, "visibility": "aggregate" }
```
Sotto soglia: `criticalCoverage = { suppressed: true, reason }` e al posto dei tre numeri `suppressed: true`.
Board: solo `{ criticalCoverage, literacy, k, visibility }`. **Lo score non cambia**: `inScore: false` finché la decisione
D-M3-3 non attiva `score-2.0.0`.

### 2.2 Ruoli

- `GET /people/role-profiles` (HR, CAIO, Compliance, owner, auditor, security) → `[RoleProfile]`
- `POST /people/role-profiles` (HR) `{ name, family: "build|operate|use|govern", isOversight, decidesOnPersons, ownsHighRisk, criticalByPolicy?, validityMonths? (default 24), allowedMethods? }` → 201
- `PATCH /people/role-profiles/:id` (HR) `{ name?, isOversight?, decidesOnPersons?, ownsHighRisk?, criticalByPolicy?, isCritical?, validityMonths?, allowedMethods?, status? }`

`RoleProfile` = `{ id, name, family, isOversight, decidesOnPersons, ownsHighRisk, criticalByPolicy, isCritical, criticalBasis, criticalityComputed, validityMonths, allowedMethods, status, inUse }`.
Metodi: `test`, `practical`, `observed_on_job`, `case_review` («Prova scritta», «Prova pratica su casi del sistema»,
«Osservazione durante il lavoro», «Discussione di un caso reale»). Per i sorveglianti solo `observed_on_job` e `practical` (D-M3-5).

### 2.3 Popolazione

- `GET /people/person-roles?state=&family=&priority=&systemId=&membership=&includeEnded=&limit=&cursor=` (HR, owner, auditor; altri 403)
  → `{ items: PersonRole[], nextCursor, total, visibility }`. Qualunque parametro di ordinamento → 400.
- `POST /people/person-roles` (HR, CAIO; owner solo `basis: "oversight"` sui propri impieghi)
  `{ personId | newPerson: { displayName, employmentType: "employee|agency_worker|contractor|vendor_staff", vendorName?, userId? }, roleProfileId, systemId?, basis: "activity|oversight|decision|ownership|shadow_ai_use", rationale }`
  → 201 `PersonRole` (con `workflowId: null`, `workflowPending: "qualification"`). La riga entra **subito** nel
  denominatore (`membership: "pending_confirmation"`); la classe di priorità è calcolata. Errori: base non ammessa →
  400; impiego in bozza o di altro tenant → 400; duplicato → 409; scheda → 409.
- `POST /people/person-roles/:id/confirm` (HR) `{ rationale }` → `{ id, membership: "confirmed" }`
- `POST /people/person-roles/:id/end` (HR) `{ reason: "role_change|left|system_retired", endedOn, rationale }`.
  `excluded_by_decision` → 400 (si deciderà con la versione approvata della popolazione, non ancora costruita).
- `POST /people/persons/:id/role-change` (HR) `{ rationale }` → `{ personId, underReview: n }`: le qualificazioni vive della persona vanno in riesame.

`PersonRole` (per livello):
| campo | individual (HR) | role_limited (owner, propri impieghi) | pseudonymous (auditor) |
|---|---|---|---|
| `id, pseudonym, roleProfileId, roleName, family, isCritical, systemId, systemName, priorityClass, state, endedOn, basis` | sì | sì | sì |
| `qualification` | `{ id, status, validFrom, validUntil, reviewTrigger }` | `{ status, validUntil }` | `{ id, status, validFrom, validUntil, reviewTrigger }` |
| `displayName` | sì | solo sorveglianti | no |
| `personId, employmentType, source, membership, startedOn, enteredPopulationOn` | sì | no | `membership` |

`state` ∈ `identified, gap_assessed, in_training, in_assessment, qualified, expiring, expired, under_review, uncovered_measure, ended`.

### 2.4 Verifiche e concessione

- `POST /people/person-roles/:id/assessments` (HR, Compliance, Security; owner per i propri impieghi)
  `{ method, assessedOn, score?, threshold?, passed, evidenceKind, assessorUserId, documentReference? }` → 201
  `{ id, personRoleId, passed, methodAllowed, grantTaskId }`.
  - `evidenceKind` ∈ `independent_certification`, `attestation_after_verification`, `internal_documented_test`, `attendance_only`, `conference_or_briefing`, `vendor_product_certification`;
  - `method = self_assessment` → 400; data futura → 400; `documentReference` obbligatorio per attestazione e test documentato → 400; esito incoerente con punteggio e soglia → 400;
  - verificatore (o chi registra) = la persona verificata → **403** `SEGREGATION_OF_DUTIES` («Chi viene verificato non può registrare la propria verifica. Chiedi a un'altra persona.»);
  - metodo non ammesso dal ruolo: con `passed: true` → 409; con `passed: false` → registrata come tentativo (`methodAllowed: false`).
  - Con una verifica superata nasce un'attività di **decisione** `qualification_grant` (modulo `people`) assegnata a un HR
    diverso da verificatore e persona (altrimenti al CAIO): compare in `GET /tasks` dell'assegnatario. Una verifica più
    recente annulla l'attività precedente.
- **Concessione**: `POST /tasks/:id/decision` (contratto 0.6.5) sull'attività `qualification_grant`, azioni `approve` | `request_integration`.
  - 403 `FORBIDDEN` se non sei l'assegnatario; 403 `SEGREGATION_OF_DUTIES` se sei chi ha verificato o la persona;
  - 409 `GATE_NOT_SATISFIED` con `unmet[].key` tra `assessment_passed`, `evidence_admitted` («Prova ammessa dalla politica formativa (non la sola frequenza)»), `role_still_held`, `validity_in_future`, `collection_cleared`. Nessuna condizione è condizionabile.
  - `approve` → qualificazione `valid` dal giorno della verifica per `validityMonths` del ruolo (massimo 12 mesi per i sorveglianti di impieghi ad alto rischio). Evento `qualification.granted`.
- `GET /people/person-roles/:id/grant-conditions` (HR) → `{ taskId, conditions: [{ key, label, satisfied, detail }], validUntil, policyVersion }` (anteprima per il dialogo «Concedi»).
- `POST /people/qualifications` → **405** sempre.
- `POST /people/person-roles/:id/participations` (HR) `{ learningPathLabel, enrolledOn, attended, completedOn? }` → 201 `{ id, personRoleId, countsAsQualification: false }`.

### 2.5 Qualificazioni e riesame

- `GET /people/qualifications?status=&expiringWithinDays=` (HR, owner, auditor) → `{ items: PersonRole[], visibility }` (righe con qualificazione).
- `POST /people/qualifications/:id/review` (HR) `{ outcome: "confirmed" | "reassess" | "revoked", rationale }` → `{ id, outcome }`.
  Solo per qualificazioni `under_review`; la persona stessa → 403. `reassess` lascia la qualificazione in riesame (non
  conta) finché una nuova verifica e una nuova concessione non la sostituiscono.
- Una qualificazione in riesame **non conta** da subito. Stati: `valid`, `expiring` (60 giorni prima, calcolato),
  `expired` (calcolato), `under_review`, `revoked`, `superseded`.

### 2.6 Politica formativa

- `GET /people/policy` → `{ inForce: { versionNo, source: "platform_default" | "tenant", effectiveFrom, params }, draft: { id, versionNo, status, params, isLoosening, looseningReasons[], taskId } | null }`
- `PUT /people/policy/draft` (HR) `params` = `{ admittedEvidence[], excludedEvidence[], decayEvents[], oversightHighRiskValidityMonths, uncoveredCriticalMeasure, uncoveredCriticalMeasureMaxDays, art4Statement: true }`
  → `{ id, versionNo, status, isLoosening, looseningReasons[], preview: { numeratorNow, numeratorWithDraft, denominator } }`.
  Ammesse ed escluse disgiunte e complete; `attendance_only`, `conference_or_briefing`, `vendor_product_certification` mai ammesse (400 `EVIDENCE_NEVER_ADMITTED`).
- `POST /people/policy/draft/submit` (HR) `{}` → `{ policyId, versionNo, taskId, status: "in_review" }`: attività di decisione
  `training_policy_approval` a un CAIO diverso da chi propone; decisione con `POST /tasks/:id/decision`. Approvata, vale
  dal primo giorno del mese successivo.

### 2.7 Alfabetizzazione (dato aggregato, nessun nome)

- `GET /people/literacy-measures` (tutti) → `[{ id, title, kind, targetRoleProfileIds, deliveredFrom, deliveredTo, reachedCount, targetCount, status }]`
- `POST /people/literacy-measures` (HR) `{ title, kind: "session|material|guide|coaching|e_learning", targetRoleProfileIds[], deliveredFrom, deliveredTo?, reachedCount, targetCount, status: "planned|delivered|cancelled" }` → 201
- `PATCH /people/literacy-measures/:id` (HR) `{ targetCount?, reachedCount?, status?, deliveredTo? }`; `targetCount` solo in aumento (409).

### 2.8 Le mie qualificazioni

`GET /me/qualifications` (qualunque utente; nessun parametro: un `personId` → 400; funziona anche a presidio spento) →
```json
{ "person": { "pseudonym": "P-4QK2TZ", "displayName": "…" } | null,
  "items": [{ "personRoleId": "…", "roleName": "…", "systemName": "…", "state": "qualified", "endedOn": null,
              "why": "Sei in questo elenco per: sorveglianza assegnata, dal 2026-10-03.",
              "qualification": { "status": "valid", "validFrom": "…", "validUntil": "…" } | null,
              "participations": [{ "learningPath": "…", "enrolledOn": "…", "completedOn": "…", "countsAsQualification": false }] }],
  "notice": { "code": "SCH-002", "title": "…", "noticeReference": "…", "noticeGivenOn": "…", "retentionMonths": 36, "destinationConstraints": "…" } | null,
  "statement": "Questi dati servono solo a dimostrare che chi lavora con i sistemi AI è preparato. Non sono usati per valutare il tuo lavoro.",
  "visibility": "individual" }
```
(Il testo di `statement` va validato dal DPO.)

---

## 3. Che cosa NON c'è ancora (aspetta le estensioni del motore di MVP 2)

| Funzione | Oggi | Arriverà con |
|---|---|---|
| Workflow `qualification` con passi (popolazione, divario, percorso, verifica, concessione), saltabili in light | concessione come decisione autonoma `qualification_grant` | E1, E8, E9, EXT-3, EXT-10, EXT-11 |
| Versioni della popolazione e loro approvazione; esclusioni motivate | tutte le righe contano; esclusione → 400 | E1 `population_version`, EXT-3 |
| Politica: allentamento al board (enterprise) | approvazione del CAIO, allentamento solo segnalato | E2 |
| Riesame automatico alla modifica rilevante / cambio modello / connettore HR | solo dichiarazione di HR (`role-change`) | eventi del motore, tappa 4 |
| Job giornalieri (scadenze persistite, ruolo scoperto > 30 giorni → decisione, revisione annuale della scheda) | stati calcolati alla lettura | E10 |
| Evidenza `EVT-LITERACY-RECORD` su CTL-LIT-01 | — | catena evidenze + generazione documento |
| `qualified_roles` nello score | calcolato, `inScore: false` | decisione D-M3-3 (`score-2.0.0`) |
| Importazione XLSX, mappature versionate approvate | solo CSV con mappatura fissa | tappa 4 |

---

## Modifiche dopo la prima stesura

### T-202 (tredicesima riprova di sicurezza): atti di MVP 3 nel punto unico

- Gli atti firma della scheda, sospensione, conferma di un'importazione, conferma di una riga della popolazione, chiarimento dell'identità e chiusura del riesame di una qualificazione passano dal punto unico (`backend/src/domain/policy.ts`, `decideMvp3Act`) con le regole di prima; le scelte di chi riceve le attività (HR, CAIO, seconda persona, chi conferma una designazione o la politica formativa) passano da `pickDecider`, con lo stesso ordine di prima.
- **Cambio**: `POST /people/person-roles/:id/confirm` sulla riga che riguarda **chi conferma** (persona collegata o con nome coincidente) → **403 `SEGREGATION_OF_DUTIES`**, `details.rule: 'SoD-RED-1'` (prima 200). La conferma la fa un'altra persona.

**Cambi per il frontend**: sul 403 della conferma mostrare `message`; nessun altro cambio di risposta.


### mvp3-0.2.0 · 1 dicembre 2026 (sera) — decimo giro di sicurezza (T-112, T-113, T-114, T-115, T-107)

**1. Soglia sulle persone distinte (T-112) [CAMBIA].** La soglia `k` si applica al numero di **persone distinte** dietro
ogni cella (una persona con cinque ruoli è un gruppo di 1), anche nella soppressione complementare e nelle fotografie
degli indicatori. In `GET /people/overview`:
- `criticalCoverage` aggiunge `persons` (persone distinte); `numerator`/`denominator` restano conteggi di **ruoli** (righe);
- `byFamily[]` visibili aggiungono `persons`; `denominator` resta il numero di ruoli della famiglia;
- **fasce per chi non è HR [NUOVO]:** un numeratore sotto `k` non si mostra come numero ma come fascia:
  `{ "numerator": null, "numeratorBand": "lt_k" }` («meno di k»). Con complemento: se una sola famiglia è in fascia e il
  totale è esatto, un'altra famiglia ha `{ "numerator": null, "numeratorBand": "hidden" }`. Se il numeratore totale è in
  fascia, al posto di `expiringWithin60Days`, `underReview`, `uncoveredOver30Days` arriva `suppressed: true` e la frase
  è «Meno di 5 ruoli critici su N hanno una qualificazione valida.» HR vede sempre i valori esatti.
  Testi suggeriti: `lt_k` → «meno di 5»; `hidden` → «non mostrato per riservatezza».
- `GET /mvp3/indicators/:key/snapshots`: ogni elemento ha `suppressed` (persone < k: niente `numerator`, `denominator`
  né `perimeter` oltre a `policyVersion`); per chi non è HR un numeratore sotto k arriva come `numerator: null,
  numeratorBand: "lt_k"`. La risposta aggiunge `k`. `explanation` è `null` se uno dei due periodi è nascosto o in fascia.
  `perimeter.persons` è il numero di persone distinte.

**2. Verifiche: chi è la persona (T-113) [CAMBIA].**
- `newPerson.userId` lo può indicare solo **HR** (altri ruoli → 403): il collegamento rende visibili i dati a quell'utente.
- Una persona non collegata con lo **stesso nome** di un utente attivo è una «possibile coincidenza»: quell'utente è
  trattato come la persona (non verifica, non registra, non concede, non chiude il riesame).
- Per una persona non collegata, chi l'ha inserita non ne è mai il verificatore e, se non è HR, non ne registra la verifica.
- Errore in tutti questi casi: 403 `SEGREGATION_OF_DUTIES` («Chi viene verificato non può registrare né condurre la propria verifica»).
- **[NUOVO]** `POST /people/persons/:id/link-user` (HR) `{ userId: uuid | null, rationale }` → `{ personId, linked }`:
  con `userId` collega la persona all'utente; con `null` dichiara che la coincidenza di nome non è quell'utente.
  HR non chiarisce una coincidenza che riguarda sé stesso (403). Errori: `PERSON_ALREADY_LINKED`, `NO_POSSIBLE_MATCH`, `PERSON_EXISTS` (409).

**3. Conferma del verificatore (T-114) [CAMBIA].** `POST /people/person-roles/:id/assessments` risponde
`{ id, personRoleId, passed, methodAllowed, confirmation: "not_required" | "pending", confirmationTaskId, grantTaskId }`.
- Se chi registra **è** il verificatore: `confirmation: "not_required"`, nasce subito l'attività di concessione (`grantTaskId`).
- Altrimenti: `confirmation: "pending"`, `grantTaskId: null` e nasce un'attività di decisione `assessment_confirmation`
  (modulo `people`) assegnata al verificatore, nelle sue «attività da fare». Azioni con `POST /tasks/:id/decision`:
  `approve` = «sì, l'ho condotta io» → nasce l'attività di concessione; `reject` = «non l'ho condotta» → la verifica è
  annullata (evento `learning_assessment.annulled`) e non conta più. Solo il verificatore indicato decide.
  Testi suggeriti: titolo «Hai condotto tu la verifica di P-XXXX (ruolo) del GG/MM?»; pulsanti «Sì, l'ho condotta io» / «No, non l'ho condotta».
- `grant-conditions` aggiunge la condizione `assessment_confirmed` («Verifica confermata da chi l'ha condotta»), che
  compare anche in `unmet[]` di `GATE_NOT_SATISFIED`.
- Errori nuovi: `CONFIRMATION_CLOSED` (409).

**4. Designazione del DPO con due persone (T-115) [CAMBIA].**
- `POST /mvp3/qualifiers` ora risponde **202** con una **proposta**:
  `{ id, userId, userName, qualifier, label, status: "proposed", taskId, confirmerId }`. Designare sé stessi → 403
  `SEGREGATION_OF_DUTIES` (registrato). La proposta vale solo dopo la conferma di una seconda persona (un membro del
  board, altrimenti un altro CAIO), diversa da chi propone e dalla persona designata: attività di decisione
  `qualifier_confirmation` (modulo `registry`), azioni `approve` | `reject` con `POST /tasks/:id/decision`.
  Nessun confermatore disponibile → 409 `NO_CONFIRMER`. Stato già deciso → 409 `QUALIFIER_STATE_CHANGED`.
- `GET /mvp3/qualifiers` elenca proposte e designazioni attive:
  `[{ id, userId, userName, qualifier, label, status: "proposed" | "active", proposedBy, confirmedBy, taskId, grantedAt, confirmedAt }]`.
  Solo `active` vale (es. per firmare come DPO).
- `POST /mvp3/qualifiers/:id/revoke` ritira anche una proposta (l'attività di conferma si annulla).

**5. Visibilità delle attività di MVP 3 (T-107).** La correzione di `GET /tasks/:id` è nel motore (altro agente); MVP 3
fornisce la regola: una `qualification_grant` la vedono solo assegnatario, chi l'ha chiesta, chi ha verificato e gli
utenti HR; una `assessment_confirmation` assegnatario, richiedente e HR; una `qualifier_confirmation` assegnatario,
proponente, CAIO e la persona designata; una `training_policy_approval` chi legge la politica formativa. Agli altri
l'attività risponde come inesistente (404), anche su POST /tasks/:id/decision (es. il verificatore che prova a decidere la concessione riceve 404, non 403). Il criterio è registrato nel motore con `registerTaskVisibility({ category })` per `qualification_grant` e `assessment_confirmation`; le altre due categorie non contengono dati di lavoratori e seguono la regola di MVP 1.

### mvp3-0.3.0 · 1 dicembre 2026 (notte) — undicesimo giro di sicurezza (T-117 / C-1, T-118, T-126) e richieste del frontend

**1. Coincidenza persona ↔ utente su tre livelli (T-117) [CAMBIA].**
- *Nomi:* il confronto ignora ordine, maiuscole, accenti, punteggiatura e spazi («MORETTI Giulia», «Moretti, Giulia» =
  «Giulia Moretti»). Oltre al nome uguale si considera il nome **simile** (due parole in comune; oppure un cognome in
  comune con iniziali compatibili, es. «G. Moretti»; oppure il solo cognome). Finché HR non chiarisce, gli utenti dal
  nome uguale o simile sono trattati come la persona: non verificano, non registrano, non concedono (403 `SEGREGATION_OF_DUTIES`).
- *Regola strutturale:* per una persona **non collegata** a un utente, il verificatore non è mai l'owner dell'impiego su
  cui la persona svolge il ruolo (403; vincolo anche nel database). La conferma del verificatore resta obbligatoria
  tranne quando il verificatore registra lui stesso la propria verifica.
- *Controllo di HR prima della concessione:* se la persona non è collegata e il nome è uguale o simile a quello di un
  utente attivo, l'attività di concessione lo dice in chiaro nei `facts` (`{ label: "Attenzione", value: "Il nome della
  persona è uguale o simile a quello di Giulia Moretti: collega la persona all’utente o dichiara che è un’altra persona
  prima di concedere" }`) e il gate ha la condizione nuova **`identity_clarified`** («Nessuna coincidenza da chiarire tra
  la persona e un utente»): `approve` → 409 `GATE_NOT_SATISFIED` finché HR non usa
  `POST /people/persons/:id/link-user` con `userId` (collega) o `null` (dichiara che sono persone diverse; evento
  `person.possible_match_cleared` con gli utenti esclusi). Il chiarimento vale anche per i nomi solo simili.

**2. Visibilità della proposta di designazione (T-118) [CAMBIA, corregge §5 della 0.2.0].** L'attività
`qualifier_confirmation` la vedono solo chi deve confermare, chi ha proposto, la persona designata, i CAIO e Compliance;
per gli altri (procurement, security, owner, auditor, HR, board non assegnato) `GET /tasks/:id` e la decisione rispondono 404.
Riepilogo della regola per categoria: `qualification_grant` e `assessment_confirmation` → assegnatario (o chi l'ha
decisa), HR e l'interessato; `qualifier_confirmation` → come sopra; `training_policy_approval` → regola di MVP 1.

**3. Conferma superata (T-126) [CAMBIA].** Quando si registra una verifica più recente, o la riga della popolazione
termina, le conferme ancora in attesa decadono (`superseded`, evento `learning_assessment.confirmation_superseded`) e la
loro attività passa a `cancelled` (`outcome: "superseded"`). Deciderla lo stesso → 409 (`TASK_CLOSED` dal motore; se
l'attività fosse ancora aperta, `CONFIRMATION_CLOSED` con il messaggio «Questa conferma non serve più: la verifica è
stata sostituita da una più recente o la persona non ha più il ruolo»).

**4. `GET /people/person-roles/:id/grant-conditions` [CAMBIA].** Risponde anche prima che esista la richiesta di
concessione, sull'ultima verifica valida: `{ taskId: string | null, confirmationTaskId: string | null, assessmentId,
conditions[], validUntil, policyVersion }`. Con la verifica in attesa di conferma `taskId` è `null`,
`confirmationTaskId` è l'attività del verificatore e `assessment_confirmed` compare con `satisfied: false`. Senza alcuna
verifica: `{ taskId: null, confirmationTaskId: null, assessmentId: null, conditions: [] }`.

**5. Etichette dei pulsanti [DA COMPLETARE nel motore].** `actionLabels` di `GET /tasks/:id` viene da una tabella interna
di `routes/tasks.ts` (non di MVP 3) e per ora è vuoto per le attività di MVP 3. Testi da usare (anche esportati in
`src/mvp3/task-visibility.ts` come `MVP3_ACTION_LABELS`):
`assessment_confirmation` → approve «Sì, l’ho condotta io», reject «No, non l’ho condotta»;
`qualification_grant` → approve «Concedi la qualificazione», request_integration «Serve una nuova verifica»;
`qualifier_confirmation` → approve «Conferma la designazione», reject «Respingi la designazione»;
`training_policy_approval` → approve «Approva la politica», request_integration «Rimanda a chi l’ha proposta».
### mvp3-0.3.1 · 1 dicembre 2026 (notte) — dodicesimo giro di sicurezza (T-127)

**1. Identità sempre attestata per le persone non collegate (T-127) [CAMBIA].** Il confronto dei nomi resta solo un aiuto:
la regola è strutturale.
- La condizione **`identity_clarified`** è ora richiesta **sempre** per una persona non collegata a un utente, anche
  se il nome non somiglia a nessuno: nuova etichetta «Identità della persona attestata da HR (collegata a un utente o
  dichiarata non utente)». `detail`: «La persona non è collegata a un utente: HR la collega all’utente oppure dichiara
  che non è un utente della piattaforma» (o, con nomi simili, l'elenco degli utenti).
- `POST /people/person-roles/:id/assessments`: `confirmation` può valere anche **`"identity_check"`** = la verifica è
  stata registrata da chi l'ha condotta, su una persona non collegata: nasce l'attività di concessione (`grantTaskId`),
  ma la concessione aspetta l'attestazione di HR. Valori: `not_required` (persona collegata o già attestata),
  `pending` (attende il verificatore), `identity_check`.
- `POST /people/persons/:id/link-user` con `userId: null` ora significa **«non è un utente della piattaforma»** e si può
  usare **sempre** su una persona non collegata (prima serviva un nome simile: l'errore `NO_POSSIBLE_MATCH` non esiste
  più). 403 se chi dichiara è tra gli utenti dal nome simile **oppure ha condotto una verifica di quella persona**; 409
  `IDENTITY_ALREADY_CLEARED` se già dichiarato. L'evento riporta chi ha dichiarato, gli utenti esclusi e chi ha condotto e
  registrato le verifiche.
- **Testi dei due pulsanti** del frontend: le forme non cambiano; suggeriamo «È l'utente…: collega» (con la scelta
  dell'utente) e **«Non è un utente della piattaforma»** al posto di «Sono persone diverse» (che ora vale anche quando
  non c'è un nome simile). Sotto, mostrare i fatti «Condotta da» e «Registrata da» dell'attività.

**2. Ciò che vede HR nella concessione [CAMBIA].** `facts` dell'attività `qualification_grant`, sempre:
`{ label: "Verifica", value: "del AAAA-MM-GG" }`, `{ label: "Condotta da", value: <nome> }`, `{ label: "Registrata da",
value: <nome> }`; se coincidono `{ label: "Nota", value: "La stessa persona ha condotto e registrato la verifica." }`;
per una persona non collegata e non attestata `{ label: "Identità", value: "La persona non è collegata a un utente: prima
di concedere dichiara se è un utente della piattaforma (collega) o no." }`; con nomi simili anche `{ label: "Attenzione", … }`.

**3. Nomi simili più tolleranti (aiuto all'avviso).** Una lettera di differenza per parola («Grecco»/«Greco»), diminutivi
e varianti con le prime quattro lettere uguali («Paolino»/«Paolo»), oltre a ordine, accenti, iniziali e solo cognome.

**4. Messaggi del 403 sulla verifica [CAMBIA, solo testi].** Stesso codice `SEGREGATION_OF_DUTIES`, frasi distinte:
«Non puoi condurre la verifica di una persona che hai inserito tu: la conduce un’altra persona.» (chi ha inserito la
persona e indica sé stesso); «Chi ha inserito la persona non ne conduce la verifica: indica un’altra persona come
verificatore.»; «L’owner dell’impiego non conduce la verifica di una persona non collegata a un utente: la conduce
un’altra persona.»; «Non puoi registrare la verifica di una persona che hai inserito tu: la registra HR o chi l’ha
condotta.»; resta «Chi viene verificato non può registrare né condurre la propria verifica…» per la persona stessa o un
utente dal nome uguale o simile.

**Dati di esempio.** Il seed di MVP 3 non contiene persone (solo ruoli, DPO e la scheda SCH-001 in bozza): nel percorso
dimostrativo, dopo la verifica, HR attesta l'identità («Non è un utente della piattaforma» oppure collega l'utente) e poi concede.
### mvp3-0.3.2 · 1 dicembre 2026 (notte) — tredicesimo giro di sicurezza (T-132, T-134)

**Che cosa cambia per il frontend, in breve:** (a) `link-user` con un utente dal nome diverso risponde 409 e serve un
secondo invio con `confirmMismatch: true`, che crea una **proposta** (202) da far confermare all'utente; (b) due nuove
attività di decisione: `person_link_confirmation` («Sì, sono io» / «No, non sono io») e `person_link_second_approval`;
(c) `confirmation: "pending"` può riguardare un **testimone** (seconda persona) invece del verificatore; (d) dopo
«non è un utente della piattaforma» il collegamento non si cambia più (409).

**1. Nessuno viene riabilitato (T-134) [CAMBIA].** Gli utenti dal nome uguale o simile a quello della persona, l'utente
collegato e la coincidenza registrata all'inserimento sono esclusi **per sempre**, per quella persona, come verificatori,
registratori, testimoni, concedenti e da chi chiude il riesame, qualunque cosa HR dichiari (403 `SEGREGATION_OF_DUTIES`).
- Dopo «non è un utente della piattaforma» (`link-user` con `userId: null`): `link-user` con un `userId` → 409
  `IDENTITY_ALREADY_CLEARED`. Nell'evento: `stillExcluded` (utenti esclusi), `assessors`, `recorders`.
- Dopo la dichiarazione, una verifica **condotta e registrata dalla stessa persona** risponde `confirmation: "pending"`
  con `confirmationTaskId`: un'attività `assessment_confirmation` assegnata a una **seconda persona** (HR o CAIO, mai chi
  ha condotto o registrato, mai un escluso). Titolo «Confermare la verifica di P-XXXX (ruolo) condotta e registrata da
  <nome>»; `facts`: «Condotta e registrata da», «Perché». Stesse azioni (approve/reject) e stesse etichette.
  Nessun testimone disponibile → 409 `NO_CONFIRMER`. Prima della dichiarazione resta `identity_check` (0.3.1).

**2. Collegamento persona ↔ utente (T-132) [CAMBIA].** `POST /people/persons/:id/link-user` `{ userId, rationale, confirmMismatch? }`:
- **Nome dell'utente uguale o simile** a quello della persona → collegamento immediato, **200**
  `{ personId, linked: true, mode: "immediate", noticeTaskId }`. L'utente collegato riceve un'attività
  `person_link_confirmation` («Sei stato collegato a «Nome»: se non sei tu, segnalalo»): `approve` «Sì, sono io»,
  `reject` «No, non sono io» → la persona si **scollega** e quell'utente resta escluso.
- **Nome diverso** → **409 `LINK_NAME_MISMATCH`** (`details.userName`). Con `confirmMismatch: true` → **202**
  `{ personId, linked: false, mode: "proposal", proposalId, userTaskId, secondTaskId }`:
  - `userTaskId`: attività `person_link_confirmation` all'utente scelto («Sei tu «Nome»?»);
  - `secondTaskId` (o `null`): se esiste un utente dal nome simile diverso da quello scelto, attività
    `person_link_second_approval` a una seconda persona (CAIO o Compliance, diversa da chi propone, dall'utente scelto e
    dagli esclusi), azioni «Conferma il collegamento» / «Respingi il collegamento»;
  - il collegamento diventa attivo solo quando tutte le conferme richieste ci sono; un «no» chiude la proposta e annulla
    l'altra attività. **Finché non è attivo** la persona resta non collegata: niente dati in `/me/qualifications`
    dell'utente, condizione `identity_clarified` non soddisfatta (nessuna concessione).
- 403: proporre di collegare **a sé stessi** una persona con nome diverso; collegare (o dichiarare) una persona di cui si
  è condotto una verifica; dichiarare se si è tra gli esclusi.
- 409: `PERSON_ALREADY_LINKED`, `PERSON_EXISTS` (utente già collegato a un'altra persona), `LINK_PENDING` (proposta già
  aperta per la persona o per l'utente), `IDENTITY_ALREADY_CLEARED`, `LINK_STATE_CHANGED`, `NO_CONFIRMER`.
- `newPerson.userId` alla creazione (solo HR) segue la stessa regola: nome diverso → 409 `LINK_NAME_MISMATCH` (creare
  senza utente e poi proporre il collegamento); nome corrispondente → collegata, con l'attività per contestarlo.
- Visibilità: `person_link_confirmation` e `person_link_second_approval` le vedono chi deve decidere, chi ha proposto e HR.

**3. Etichette (`MVP3_ACTION_LABELS`, da unire in `routes/tasks.ts`):** `person_link_confirmation` → «Sì, sono io» /
«No, non sono io»; `person_link_second_approval` → «Conferma il collegamento» / «Respingi il collegamento».

**4. Dati già presenti.** Query di sola lettura `docs/sicurezza/mvp3-qualificazioni-da-riesaminare.sql`: qualificazioni
vive concesse a persone non collegate, con verifica condotta e registrata dalla stessa persona o condotta dall'owner
dell'impiego, con i nomi da confrontare a vista.
### mvp3-0.3.3 · 1 dicembre 2026 (notte) — quattordicesimo giro di sicurezza (T-135)

**Che cosa cambia per il frontend, in breve:** (a) una verifica può risultare **annullata** dopo un cambio d'identità
(la sua attività di concessione o di conferma passa a `cancelled` con il motivo in `outcomeRationale`); (b) nuova
condizione del gate `assessment_independent`; (c) le risposte di `link-user` riportano `annulledAssessments`; (d) i
`facts` delle attività di concessione aperte cambiano quando cambia l'identità (rileggerli, non tenerli in cache);
(e) il fatto «Identità» è sempre presente.

**1. Invariante d'identità (T-135) [CAMBIA].** Una qualificazione non poggia mai su una verifica condotta, registrata,
testimoniata o confermata da chi risulta essere la persona: utente collegato, utente **proposto** per il collegamento,
coincidenza registrata, utenti dal nome uguale o simile; per una persona non collegata, nemmeno dall'owner dell'impiego.
- Si controlla **alla concessione** (nuova condizione `assessment_independent`, «La verifica non è stata condotta,
  registrata o confermata dalla persona stessa»; nel database per collegamento, coincidenza, proposte aperte, owner) e
  **a ogni cambio d'identità**: proposta di collegamento, collegamento immediato, conferma del collegamento,
  contestazione, dichiarazione «non è un utente».
- Al cambio d'identità le verifiche che violano l'invariante sono **annullate**: evento
  `learning_assessment.annulled_identity` («Verifica di P-XXXX annullata: chi l’ha condotta risulta essere la persona
  stessa (proposta di collegamento all’utente)»), la richiesta di concessione e le conferme aperte decadono (attività
  `cancelled`, `outcome: "assessment_annulled"`, `outcomeRationale: "Verifica annullata: …"`). Una verifica annullata
  non conta più: `grant-conditions` la ignora (si riparte da una nuova verifica).
- Chi ha condotto una verifica può essere proposto come utente della persona, ma la sua verifica cade subito.
- Chi conferma una verifica (verificatore o testimone) e risulta essere la persona → 403; verifica già annullata → 409
  `CONFIRMATION_CLOSED`.
- `POST /people/persons/:id/link-user`: tutte le risposte aggiungono `annulledAssessments` (numero di verifiche annullate).

**2. Fatti della concessione allo stato attuale [CAMBIA].** I `facts` delle attività `qualification_grant` aperte si
ricalcolano a ogni cambio d'identità. Il fatto `{ label: "Identità" }` è ora sempre presente, con uno di questi valori:
«Collegata all’utente <nome>.» · «Collegamento all’utente <nome> proposto, in attesa di conferma: non concedere prima.» ·
«Dichiarata non utente della piattaforma da <nome>.» · «La persona non è collegata a un utente: prima di concedere
dichiara se è un utente della piattaforma (collega) o no.»

**3. Omoglifi.** Il confronto dei nomi tratta le lettere cirilliche e greche che sembrano latine come le latine
(«Grеco» con la «е» cirillica = «Greco»).

### mvp3-0.4.1 · 2 dicembre 2026 — sedicesimo giro di sicurezza (T-141, T-142) e richieste del frontend

**T-141 — la contestazione non fa più uscire la riga dal denominatore.** «No, non sono io» stacca subito l'utente
(non vede più nulla, qualificazioni `revoked`, attività aperte annullate) ma la persona **resta**: `identity:
"contested"`, righe aperte e scoperte nel denominatore, `nextStep: "resolve_contest"`. Nessuna azione di una sola
persona interessata la fa uscire: HR non la chiude (409 `CONTEST_PENDING` su `/close` e su `/link-user`), nessuno
registra verifiche (409 `IDENTITY_NOT_RESOLVED`, `details.identity: "contested"`, `who: "second_person"`, `next:
"resolve_contest"`). Decide una seconda persona con l'attività **`person_contest_resolution`** (HR non coinvolto;
se HR ha collegato o è coinvolto, CAIO o Compliance; mai chi contesta né chi potrebbe essere la persona):
- `approve` — «Il ruolo non è più occupato: chiudi la persona» → persona chiusa, `closedReason: "identity_contested"`;
- `request_integration` — «La persona c'è: va chiarita di nuovo» → `identity: "unresolved"`, `nextStep:
  "resolve_identity"`.
Fatti dell'attività: «Anomalia» se il nome della persona coincide con quello di chi contesta; «Contestazione ripetuta»
se lo stesso utente aveva già contestato questa persona o una reinserita con lo stesso nome. L'utente che ha
contestato **non si ricollega** più a quella persona: 409 `CONTESTED_BY_USER` (il ciclo non si riapre). Eventi:
`person.link_contested` (con `anomalous`, `repeated`, `deciderId`), `person.contest_resolved`, `person.closed`.

**Termine per contestare: nessuno.** Aggancio `contest_window` (`people/linking.ts`, `CONTEST_WINDOW_DAYS = null`):
oggi l'utente può contestare in ogni momento; se il proprietario fissa un termine, oltre il termine la contestazione
diventerà una segnalazione a HR invece di staccare l'utente.

**T-142 — le letture non scrivono più.** L'indipendenza persa si **calcola** a ogni lettura (elenco, vista d'insieme,
`/me/qualifications`): la qualificazione risulta subito `under_review` / `independence_lost` con `reviewReason`, ma
nel database non cambia nulla. La scrittura (stato, evento `qualification.independence_lost`, attività
`qualification_independence_review`) la fa **un punto solo**, idempotente: l'orologio delle scadenze di MVP 2
(`src/jobs/deadlines.ts`, due righe `// MVP3` che chiamano `runMvp3Jobs`), e la chiusura di un riesame
(`POST /people/qualifications/:id/review`) la registra prima di decidere. Aggiornamento condizionato («solo se ancora
valida») e registro `qualification_review_openings` con vincolo unico (qualificazione, motivo): letture o giri
concorrenti producono **un** evento e **un'**attività. `confirmed` su una qualificazione che non è più indipendente →
409 `INDEPENDENCE_LOST` anche se il riesame era stato aperto per un altro motivo.

**Per il frontend — che cosa cambia:**
- `identity` può valere **`"contested"`**; `nextStep` può valere **`"resolve_contest"`** (pulsante non per HR: mostrare
  «Contestazione: decide una seconda persona»);
- attività nuove: **`person_contest_resolution`** (etichette sopra) e **`assessment_witness_confirmation`** per il
  testimone, con etichette proprie in `actionLabels`: «Confermo la verifica» / «Non la confermo» (la conferma del
  verificatore resta `assessment_confirmation`, «Sì, l'ho condotta io» / «No, non l'ho condotta»);
- `qualification.reviewReason` nella riga (livelli `individual`, `pseudonymous`) e in `/me/qualifications` (frase
  pronta: «La qualificazione è in riesame e per ora non conta: …»);
- **`GET /people/persons/closed`** (HR; auditor senza nome; altri 403) → `{ items: [{ personId, pseudonym, displayName
  (solo HR), closedReason: "identity_contested" | "identity_error", closedReasonText, closedOn, closedBy, roles: [{
  roleName, systemId, endedOn }], next }] }`, ordinate dalla chiusura più recente: è la sezione «Persone chiuse»;
- errori nuovi: 409 `CONTEST_PENDING`, 409 `CONTESTED_BY_USER`; `CONTEST_CLOSED` su una contestazione già decisa.

Migrazione nuova `0027_mvp3_contest_review.sql` (0020–0026 invariate).
