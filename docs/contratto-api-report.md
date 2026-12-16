# Contratto API — presidio «Relazione al vertice» (versione finale **report-0.3.1**; realizzato nel backend, vedi R.13 e R.14)

> **report-0.3.1 (11 dicembre 2026, giro 21 T-221).** SoD-BRD-1 e SoD-BRD-2 valgono nei due versi delle origini: non
> rivede né decide chi prepara, chi lui ha creato, invitato o nominato (a catena) **e chi ha creato, invitato o nominato
> lui** (a catena, 12 mesi per anello). Messaggio per chi è origine di chi prepara: «Chi ha preparato la relazione deriva
> da te (l’hai creato, invitato o nominato tu, anche a catena): la rivede un’altra persona» (per la decisione: «…:
> decide e approva un’altra persona»). Revisore e decisore scelti dal server escludono già le stesse persone.

> **Bozza.** Oggi la servono solo i dati finti del frontend (MSW, `frontend/src/mocks/board.ts`). Il backend la realizzerà dopo: ciò che segue è la forma che il frontend si aspetta, più le scelte lasciate aperte dalla specifica (`docs/analisi/09-mvp2/05-report-al-board.md`), raccolte in fondo in «Decisioni da confermare» e «Che cosa servirà al backend».
>
> Convenzioni identiche a `docs/contratto-api.md`, `docs/contratto-api-sorveglianza.md` e `docs/contratto-api-verifiche.md`: prefisso `/api/v1`; errori `{ error: { code, message, details } }`; date `YYYY-MM-DD`, istanti ISO 8601 UTC; corpi a **schema chiuso** (campi non previsti → 400 `VALIDATION_ERROR` con `details.field`; campi calcolati dal server — `sections`, `numerator`, `denominator`, `value`, `version`, `status`, `dataCutoffAt`, `contentHash`, `preparedBy`, `outcome`, `deferrals` — → 400 con `details.serverOwned: true`); permessi calcolati **sul server** e restituiti in `permissions` (assenti = «no»); un solo `nextStep.primaryAction` per vista; isolamento per tenant (oggetto di un altro tenant = 404, mai 403). Il report aiuta il vertice a esercitare la supervisione: ogni riferimento normativo (art. 2381 c.c., D.Lgs. 231/2001, AI Act, NIS2, DORA) è orientativo e **da verificare con un legale**.

## R.1 Attivazione e convivenza con il resto

- Chiave del presidio: **`board_reporting`**, già nota al backend (`backend/src/domain/modules.ts`, etichetta «Report al board»). Compare in `GET /modules` e, se attivo, in `GET /me` → `activeModules`.
- **Segnale di disponibilità (nuovo, additivo).** Oggi il backend conosce la chiave ma non ha le rotte `/board/…`: la sola presenza del presidio non basta. La voce di `GET /modules` porta quindi un campo additivo **`features: string[]`**; il backend che serve questo contratto vi mette **`'board_reports'`**. Senza quella funzione il frontend nasconde la voce «Report al board», non chiama nessuna rotta `/board/…` e, se si apre `/board` a mano, dice «In arrivo: non è ancora disponibile su questa installazione» (decisione B2). Il campo vale per ogni presidio futuro nella stessa situazione.
- Presidio spento: tutte le rotte di questo documento rispondono **409 `MODULE_INACTIVE`** `details: { module: 'board_reporting' }`, senza dati. Il blocco `board` di `GET /dashboard` è `null`.
- Riuso: il **registro unico delle azioni** (`/actions`) per le azioni deliberate (nuova origine `board_resolution`); le attività (`/tasks`) per preparazione, revisione e seduta; i dati degli altri presidi (registro, indicatore, decisioni, incidenti, fornitori, sorveglianza, verifiche) letti dagli **stessi archivi**, mai ricopiati.

## R.2 Chi vede e chi fa (deciso sul server)

| Ruolo | Panoramica `GET /board/overview` | Report `GET /board/reports/:id` | Scritture |
|---|---|---|---|
| caio | tutti i report del tenant | tutti | prepara (crea, commenta, chiede decisioni, invia per la revisione); **rivede** i report preparati da altri; in un tenant **senza utente board** registra le decisioni e approva, ma mai un report preparato da sé |
| compliance | tutti | tutti | prepara; **rivede** i report preparati da altri |
| auditor | tutti (lettura) | tutti (lettura) | nessuna |
| board | solo report **inviati** o **approvati** | inviati o approvati; bozze e revisioni → **404** | registra l'esito di ogni richiesta (decisa o rinviata, con motivo e azioni) e **approva** |
| system_owner, security, procurement, hr | **403** | **403** | nessuna; vedono le azioni deliberate di cui sono responsabili nel registro azioni |

Separazione dei compiti (controllata sul server):
- **SoD-BRD-1**: chi prepara non rivede (403 **`SEGREGATION_OF_DUTIES`**, `details.rule: 'SoD-BRD-1'`). Il revisore lo sceglie il server all'invio: il CAIO se ha preparato Compliance, Compliance se ha preparato il CAIO; nessuno disponibile → 409 **`NO_REVIEWER`**.
- **SoD-BRD-2**: chi prepara non registra le decisioni della seduta e non approva (403 `SEGREGATION_OF_DUTIES`, `rule: 'SoD-BRD-2'`). Chi decide in seduta: l'utente `board` del tenant; se non c'è, il CAIO se non ha preparato lui (modalità ridotta); nessuno → 409 **`NO_APPROVER`**.
- **SoD-4** (registro azioni): nell'azione deliberata chi verifica la chiusura è diverso dal responsabile (400 su `actions[i].verifierId`).
- Modificano la bozza solo **chi la prepara** (403 per gli altri) e solo in stato `draft` (altrimenti 409 **`REPORT_LOCKED`**).

## R.3 Vocabolario

| Campo | Valori (etichetta) |
|---|---|
| `status` del report | `draft` «In preparazione» · `in_review` «In revisione» · `issued` «Inviato al board» · `approved` «Approvato dal board» |
| `status` della richiesta | `open` «Da decidere» · `decided` «Decisa» · `deferred` «Rinviata» |
| `nature` (commenti, contesti, risorse, messaggi chiave) | `fact` «Fatto» · `estimate` «Stima» · `third_party` «Dichiarato da terzi» · `opinion` «Opinione» |
| `sections[].key` | `previous_actions` (1) · `portfolio` (2) · `score` (3) · `decisions` (4) · `incidents` (5) · `vendors` (6) · `oversight` (7) · `assurance` (8) · `obligations` (9) · `benefits` (10) |
| `source.type` di una richiesta proposta | `vendor_renewal` (contratto in rinnovo) · `audit_plan_gap` (piano delle verifiche non approvato, divario) |
| `nextStep.primaryAction.kind` | `create_report` · `open_report` · `open_review` · `decide` · `approve` · `open_action` |

Ogni riga numerica di una sezione è un **`ReportItem`**: `{ key, text, numerator?, denominator?, value?, unit?, nature: 'fact', natureLabel, source, asOf, headline?, href? }`. `source` dice da quale archivio viene («Registro degli impieghi», «Registro degli incidenti», «Indicatore di governance (regole score-1.2.0)», …), `asOf` la data dei dati; `headline` (se presente) è l'etichetta della cifra nella pagina di sintesi. Una percentuale non si dà mai senza la sua base: si mandano numeratore e denominatore.

Ogni sezione: `{ key, n, title, module, moduleActive, inactiveText, empty, items, authorNote }`. **Presidio spento** → `moduleActive: false`, `items: []`, `inactiveText: 'Presidio non attivo: nessun dato gestito in piattaforma.'`: il frontend scrive «non attivo», **mai zero**. `module: null` = sezione che non dipende da un presidio (`moduleActive: null`). La sezione 10 (benefici) ha sempre `inactiveText: 'Non ancora misurato…'`.

## R.4 Viste di lettura

### `GET /board/overview`

```
{ asOf, nextStep, todo: Todo[], nextMeeting: { date, planned, prepareBy, reviewBy, reportId, reportStatusLabel } | null,
  reports: ReportRow[], openRequests: [{ id, reportId, question, decideBy }],
  lateActions: [{ id, code, title, ownerName, dueDate, originalDueDate, postponements, overdue }],
  cadence: { frequency, frequencyLabel, plannedMeetings: date[] }, indicators: Indicator[], permissions: { canCreate } }
```

- `todo` = «Da fare per te»: le attività del presidio assegnate a chi guarda (preparazione, revisione, seduta) e le **azioni deliberate** di cui è responsabile; `waiting: true` per ciò che aspetta altri. Ordine: prima ciò che tocca a chi guarda, poi per scadenza.
- `reports`: per il board solo `issued`/`approved`. `ReportRow = { id, title, meetingDate, periodFrom, periodTo, status, statusLabel, preparedByName, requests: { total, open }, issuedAt, approvedAt, version, canOpen }`.
- `nextMeeting`: la prossima seduta della **cadenza approvata** (oggi trimestrale), con le scadenze di preparazione (−10 giorni) e revisione (−4).
- `indicators`: **I-BRD-1** sedute dell'anno con decisioni registrate / sedute previste dalla cadenza (il denominatore sono le previste, non le convocate); **I-BRD-2** azioni deliberate chiuse con verifica entro la **scadenza originale** / azioni con scadenza originale passata (più il numero con tre o più rinvii); **I-BRD-3** richieste decise entro il termine / richieste con termine passato.

### `GET /board/reports/:id`

```
{ id, title, meetingDate, plannedMeeting, periodFrom, periodTo, dataCutoffAt, generation, rulesVersion,
  status, statusLabel, preparedById, preparedByName, reviewerName, approverName,
  sections: Section[], keyMessages: [{ text, nature, natureLabel }], requests: Request[],
  proposals: [{ sourceType, sourceId, label, sentence }],     // solo a chi prepara, in bozza
  checks: [{ key, label, satisfied, detail }],                // solo in bozza: requests, natures, cutoff
  workflow: { currentStep, steps: [{ n, key, label, state }] },   // Preparazione, Revisione, Seduta del board, Approvato
  version: { number, issuedAt, issuedByName, contentHash, dataCutoffAt } | null,
  returned: { note, byName, at } | null, reviewNote, approval: { byName, at, note } | null,
  history: [{ occurredAt, actorName, action, summary, rationale }],
  candidates: { owners: Person[], verifiers: Person[] } | null,   // solo a chi decide in seduta
  nextStep, permissions: { canEdit, canSubmit, canReview, canDecide, canApprove, canPrint } }
```

`Request = { id, reportId, question, context, contextNature, contextNatureLabel, alternatives: [{ key: 'A'…'D', label, cost, risksAccepted, consequences }], recommendation: { alternativeKey, rationale, label } | null, resources, resourcesNature, resourcesNatureLabel, consequenceIfNotDecided, decideBy, links: [{ label, href }], source: { type, id, label } | null, status, statusLabel, deferrals, outcome: { outcome, chosenAlternative, chosenLabel, rationale, byName, at, actions: [{ id, code, title, ownerName, dueDate }] } | null, missing: string[], permissions: { canEdit, canDecide, canDefer } }`. `links[].href` sono solo pagine della piattaforma (iniziano con `/`).

### `nextStep` (come negli altri presidi)

`{ heading, sentence, dueDate, primaryAction: { kind, label, reportId, requestId, taskId, actionId } | null }`. Esempi: a chi prepara «Report del 22 dicembre da completare» (`open_report`); al revisore «Tocca a te rivedere la bozza del report al board» (`open_review`); al board con richieste aperte «2 decisioni ti attendono» (`decide`), poi «Tutte le richieste hanno un esito» (`approve`); a tutti gli altri chi deve agire, senza azione.

## R.5 Scritture

| Rotta | Corpo | Chi | Effetto |
|---|---|---|---|
| `POST /board/reports` | `{ meetingDate, periodFrom, periodTo, plannedMeeting? }` | caio, compliance | 201 `{ report }`: bozza **generata dai registri** con `dataCutoffAt` = adesso; attività `board_report` a chi prepara. Seduta già coperta → 409 **`REPORT_EXISTS`** (`details.reportId`). |
| `PATCH /board/reports/:id` | `{ meetingDate?, periodFrom?, periodTo?, plannedMeeting? }` | chi prepara, in bozza | cambia date e **rigenera** le sezioni |
| `POST /board/reports/:id/regenerate` | `{}` | chi prepara, in bozza | nuova fotografia dei dati (`generation` +1); la storia lo registra |
| `PUT /board/reports/:id/notes` | `{ authorNotes: [{ sectionKey, text, nature }], keyMessages: [{ text, nature }] }` | chi prepara, in bozza | sostituisce commenti e messaggi chiave (max **5**, 10–400 caratteri); un commento senza `nature` → 400 `authorNotes[i].nature` |
| `POST /board/reports/:id/requests` | `{ question, context, contextNature, alternatives[2..4], recommendation: { alternativeKey, rationale }, resources, resourcesNature, consequenceIfNotDecided, decideBy, links? }` | chi prepara, in bozza | 201 `{ request, report }`; `decideBy` non prima della seduta |
| `POST /board/requests/from-source` | `{ reportId, sourceType, sourceId }` | chi prepara, in bozza | 201: richiesta **precompilata** dal presidio d'origine; risorse da completare; doppione → 409 **`REQUEST_EXISTS`** |
| `PATCH /board/requests/:id` | come sopra, parziale | chi prepara, in bozza | `{ request, report }` |
| `DELETE /board/requests/:id` | — | chi prepara, in bozza | 204 |
| `POST /board/reports/:id/submit` | `{}` | chi prepara | gate (sotto) → `in_review`; chiude `board_report`, apre **`board_report_review`** al revisore |
| `POST /board/reports/:id/review` | `{ decision: 'issue' \| 'return', rationale? }` | il revisore | `return` (motivo ≥ 10) → torna `draft` con `returned`, nuova `board_report` a chi prepara. `issue` → **versione emessa**: `version.number` +1, `issuedAt`, `contentHash` SHA-256 della fotografia (sezioni, commenti, messaggi, richieste), `status: 'issued'`; apre **`board_meeting`** a chi decide |
| `POST /board/requests/:id/outcome` | `{ outcome: 'decided' \| 'deferred', chosenAlternative?, rationale, actions?: [{ title, ownerId, verifierId, dueDate, closureCriterion, expectedEvidence? }] }` | chi decide in seduta, report `issued` | `decided`: crea fino a 3 **azioni** nel registro unico con `originType: 'board_resolution'`, `originId` = report. `deferred`: `deferrals` +1; al **terzo** rinvio → 409 **`DEFERRAL_LIMIT_REACHED`** (serve un riesame). Richiesta già decisa → 409 `REQUEST_DECIDED` |
| `POST /board/reports/:id/approve` | `{ note? }` | chi decide in seduta | gate: ogni richiesta ha un esito → `approved`; chiude `board_meeting` |

Gate di `submit` e di `review: issue` (409 **`GATE_NOT_SATISFIED`**, `details.unmet: [{ key, label, detail }]`): `requests` — almeno una richiesta, ognuna completa (domanda, ≥ 2 alternative, raccomandazione su un'alternativa esistente, risorse, conseguenze del rinvio, termine non prima della seduta); `natures` — ogni commento e messaggio ha la natura; `cutoff` — data di chiusura dei dati fissata. Gate di `approve`: `all_requests_outcome`.

**Immutabilità.** Dopo l'emissione nessuna rotta di modifica accetta il report (409 **`REPORT_LOCKED`**): sezioni, commenti, messaggi e richieste restano quelli dell'impronta. Cambiano solo gli **esiti** delle richieste e l'approvazione, registrati con autore e istante. Una correzione dopo l'emissione richiede una nuova versione (decisione B7).

## R.6 Composizione delle sezioni (calcolata solo sul server)

| # | Sezione | Fonte (stesso archivio del presidio) | Presidio |
|---|---|---|---|
| 1 | Che fine hanno fatto le decisioni precedenti | registro azioni, `originType: 'board_resolution'`: stato, responsabile, verifica, **scadenza originale**, rinvii | — |
| 2 | Impieghi dell'AI e livelli di rischio | registro degli impieghi: in esercizio o sperimentazione / censiti; rischio alto-medio-basso; alto rischio AI Act | `registry` |
| 3 | Stato della governance e tendenza | indicatore di governance (punteggio, regole, componenti); se le regole sono cambiate la tendenza è «non confrontabile» | — |
| 4 | Decisioni di governo prese e in attesa | attività di decisione della piattaforma (aperte, oltre il termine, prese nel periodo) | — |
| 5 | Incidenti e azioni correttive | registro incidenti e azioni (aperti per gravità, del periodo, contenimenti in ritardo, azioni chiuse con verifica) | `incidents` |
| 6 | Fornitori | registro fornitori (seguiti, valutazioni da decidere, rinnovi, inadempimenti) | `vendors` |
| 7 | Sorveglianza umana | punti decisionali (controllo operante / richiesto, allarmi), dati **dichiarati** | `oversight` |
| 8 | Verifiche indipendenti e divario del piano | piano dell'anno: verificati / perimetro, necessari, possibili, **scoperti**; rilievi | `assurance` |
| 9 | Adempimenti verso autorità e persone | comunicazioni dovute degli incidenti: inviate, escluse con motivo, aperte | `incidents` |
| 10 | Benefici e andamento economico | non ancora misurato | — |

La specifica raggruppa 2–9 in sei schede; la bozza le tiene separate per leggibilità (decisione B1). La generazione ripete il calcolo con le regole correnti (`rulesVersion: 'report-rules-1.0.0'`).

## R.7 Campi additivi su rotte esistenti

- `GET /modules`: **`features: string[]`** su ogni voce (vuoto se assente); `board_reporting` → `['board_reports']` (R.1).
- `GET /tasks`, `GET /tasks/:id`: **`boardReportId`** (uuid | null); `module: 'board_reporting'`; categorie `board_report` (preparare), `board_report_review` (rivedere), `board_meeting` (decisioni della seduta). Si chiudono **dalla pagina del report**: `POST /tasks/:id/complete` → 409 `COMPLETE_FROM_OBJECT`; `allowedActions: []`. L'attività del seed «Rivedere la bozza del report al board» (`40000000-…-0006`) diventa la `board_report_review` del report di dicembre.
- `GET /actions`, `GET /actions/:id`: `originType: 'board_resolution'`, `originId` = report (o seduta precedente al presidio), `originLabel: 'da decisione del board'`, verificatore obbligatorio.
- `GET /dashboard`: `board: { nextMeeting: { date, reportStatusLabel } | null, openRequests, lateActions, myTurn, heading, sentence, reportId } | null` (null a presidio spento e per i ruoli che non leggono i report).

## R.8 Registro (audit)

Storia del report, con autore, istante e motivazione: `board_report.created`, `board_report.period_changed`, `board_report.regenerated`, `board_report.notes_saved`, `board_request.added`, `board_request.updated`, `board_request.withdrawn`, `board_report.submitted`, `board_report.returned`, `board_report.issued` (numero di versione, impronta), `board_request.decided`, `board_request.deferred`, `board_report.approved`. Le azioni deliberate portano nella loro storia «Azione deliberata dal board».

## R.9 Errori nuovi

`REPORT_EXISTS` (409) · `REPORT_LOCKED` (409) · `REPORT_STATE_CHANGED` (409) · `REQUEST_EXISTS` (409) · `REQUEST_DECIDED` (409) · `DEFERRAL_LIMIT_REACHED` (409) · `NO_REVIEWER` (409) · `NO_APPROVER` (409). Più gli esistenti `SEGREGATION_OF_DUTIES`, `GATE_NOT_SATISFIED`, `COMPLETE_FROM_OBJECT`, `MODULE_INACTIVE`, `VALIDATION_ERROR`, `FORBIDDEN`, `NOT_FOUND`.

## R.10 Dati dimostrativi (Alfa; Beta ha il presidio spento)

Tutti inventati.
- **Seduta del 21/9/2026** (prima del presidio): due azioni deliberate nel registro unico. «Pubblicare la policy di uso dell'AI v2.0» (Franco Serra, verifica Laura Conti): chiusa con verifica il 20/10. «Completare il censimento degli strumenti AI in uso nelle funzioni di staff» (Laura Conti, verifica Franco Serra): scadenza originale 30/11, **un rinvio** al 31/1/2027.
- **Report per la seduta del 22/12/2026** (periodo 1/10–31/12), preparato da Laura Conti, **in revisione da Franco Serra** (è l'attività del seed, entro il 18/12). Tre messaggi chiave (due fatti, una stima). Due richieste: **Selezione CV** — confermare l'alto rischio e decidere l'uso fino agli adempimenti (A mantenere, **B sospendere l'esclusione automatica sotto soglia** raccomandata, C dismettere; «circa 25 giornate interne», stima); **rinnovo Altavela AI** (contratto in scadenza il 30/6/2027, disponibilità misurata 99,1% contro 99,7% promesso, dichiarata dal fornitore 99,6%; A raccomandata; decidere entro il 31/3/2027).
- Cadenza trimestrale: 23/3, 22/6, 21/9, 22/12/2026, poi 22/3/2027. Decide in seduta Roberto Lombardi (board).
- Beta: report con la richiesta **`CANARY-BETA-91d2 — rinnovo`**, che non deve mai comparire ad Alfa.

## R.11 Decisioni da confermare

Scelte prese per la bozza, le più semplici e prudenti; da confermare prima del backend.

| # | Punto aperto | Scelta della bozza |
|---|---|---|
| B1 | Sezioni | Dieci sezioni separate invece delle sei schede della specifica (§2.3): ogni presidio ha la sua, e un presidio spento si riconosce subito («non attivo»). |
| B2 | Segnale di disponibilità | Campo additivo **`features`** in `GET /modules`, perché il backend conosce già `board_reporting` ma non le rotte. In alternativa: una versione di contratto in `GET /me`. |
| B3 | Nomi degli stati | `draft → in_review → issued → approved`. La specifica parla di preparazione, revisione, seduta e verbale: «Inviato al board» = versione emessa. |
| B4 | Presa visione e approvazione | Un solo gesto del board, **«Approva il report»**, dopo che ogni richiesta ha un esito. Non c'è una «presa visione» separata: se serve (es. per l'auditor o per un consigliere senza deleghe) va aggiunta come evento. |
| B5 | Chi decide in seduta | L'**utente board** del tenant; se manca, il CAIO in modalità ridotta, mai su un report preparato da sé. Più consiglieri: oggi il primo utente `board`; serve stabilire se decide il presidente o se si registra una delibera collegiale. |
| B6 | Accesso dei responsabili degli impieghi | Nessuno (403): vedono solo le azioni di cui sono responsabili nel registro azioni. |
| B7 | Correzioni dopo l'invio | Nessuna: il board non può rimandare un report emesso. Una correzione richiede un nuovo report o una nuova versione (da modellare: oggi `version.number` è sempre 1). |
| B8 | Terzo rinvio | Bloccato con `DEFERRAL_LIMIT_REACHED`; il riesame della richiesta (chi lo fa, con quale esito) non è modellato. |
| B9 | Richieste proposte dalla piattaforma | Solo due fonti (rinnovo fornitore in preparazione; piano delle verifiche non approvato). Mancano: rischi accettati in scadenza, incidenti gravi, divario dell'indicatore. Le risorse restano vuote: le indica chi prepara. |
| B10 | Cadenza | Fissa nel prototipo (trimestrale, sei date); va resa configurabile e approvata dal board, con storia. |
| B11 | Generazioni | `regenerate` sostituisce la fotografia della bozza; la storia ne registra il numero ma non conserva le precedenti. Da decidere se conservarle. |
| B12 | Approvazione e verbale | L'esito delle richieste e la nota d'approvazione **non sono il verbale** della seduta: il verbale resta fuori dalla piattaforma (va verificato con un legale se e come collegarlo). |
| B13 | Benefici (sezione 10) | Sempre «Non ancora misurato»: costi e benefici arrivano con un presidio successivo. |
| B14 | Stampa | Stampa del browser con un foglio di stile dedicato (sintesi in prima pagina, dettaglio aperto da pagina 2); nessun PDF generato dal server. |

## R.12 Che cosa servirà al backend

1. **Modello dati**: `board_reports` (seduta, prevista o straordinaria, periodo, `data_cutoff_at`, generazione, stato, chi prepara/rivede/decide, nota di ritorno, approvazione), `board_report_versions` (numero, istante, chi emette, **fotografia JSON** e impronta SHA-256, immutabili), `board_report_notes` e `board_report_key_messages` (con natura), `board_decision_requests` (alternative, raccomandazione, risorse con natura, termine, fonte, stato, rinvii) e `board_decision_outcomes` (esito, alternativa, motivo, autore, istante, azioni create). Una tabella o configurazione della **cadenza** approvata.
2. **Servizio di composizione** che legge i registri degli altri presidi con le loro regole (le stesse funzioni dei rispettivi `dashboard`/`overview`), dichiara per ogni numero fonte e data, e rispetta i presidi spenti («non attivo»). Versione delle regole del report (`report-rules-1.0.0`).
3. **Registro azioni**: `originType: 'board_resolution'` con verificatore obbligatorio e diverso dal responsabile; le azioni tornano nella sezione 1 del report successivo con la scadenza **originale** e i rinvii.
4. **Attività** `board_report`, `board_report_review`, `board_meeting` (modulo `board_reporting`, chiusura dall'oggetto), più job di promemoria sulle scadenze di preparazione (−10 giorni) e revisione (−4).
5. **Permessi e separazione dei compiti** come in R.2 (404 per altri tenant e per il board sulle bozze, 403 per ruolo), corpi a schema chiuso, campi del server rifiutati.
6. **`features`** in `GET /modules` e `boardReportId` in `GET /tasks`; il blocco `board` di `GET /dashboard`.
7. Attivazione di `board_reporting` (oggi già nota) e `MODULE_INACTIVE` su tutte le rotte a presidio spento.

## R.13 Realizzazione nel backend (report-0.2.0)

Il backend serve ora questo contratto (rotte in `backend/src/routes/board-report.ts`, servizio in `backend/src/domain/board-report.ts`, regole di chi fa che cosa in `backend/src/domain/policy.ts` → `decideBoardReportAct`, `pickBoardReviewer`, `pickBoardApprover`; migrazione `backend/drizzle/0041_board_report.sql`, senza conversione di dati; dati dimostrativi con `npm run db:seed:board`). Nei testi del server si scrive sempre «Relazione al vertice» e «vertice», mai «report al board».

Scelte del backend sui punti aperti:
- **B5** chi decide in seduta: lo sceglie il server **all'invio al vertice** (`review: issue`) e resta quello (`approverName`): il primo utente `board` attivo; se non c'è, un CAIO che non ha preparato la relazione; mai chi l'ha preparata **né una sua origine** (chi l'ha creato, invitato o nominato, regola del giro 20). Se quella persona viene disattivata dopo l'invio la relazione non passa ad altri (da decidere).
- **SoD-BRD-1** il revisore lo sceglie il server all'invio in revisione (`reviewerName`), con le stesse esclusioni per origine. Prima dell'invio `reviewerName` e `approverName` sono una **previsione**.
- **B10** cadenza fissa nel codice (trimestrale; 23/3, 22/6, 21/9, 22/12/2026, poi 22/3, 21/6, 20/9, 20/12/2027). **B11** la fotografia precedente non si conserva. **B7** una sola versione per relazione.
- **B8** due rinvii ammessi; il terzo → 409 `DEFERRAL_LIMIT_REACHED`. Una richiesta rinviata resta nella stessa relazione e si può ancora decidere finché la relazione non è approvata; l'approvazione accetta richieste decise **o rinviate**.
- Commenti e messaggi chiave stanno nella relazione (non in tabelle separate); un commento per sezione.
- L'attività del seed «board_report» (`40000000-…-0006`) **non diventa** la `board_report_review` di dicembre: la sua categoria non si può cambiare (regola del database). Quando si crea una relazione, le attività `board_report` senza relazione vengono chiuse (`outcome: 'superseded_by_report'`) e ne nasce una nuova legata alla relazione.

### Cambi per il frontend (nomi esatti)

Forme delle risposte:
- `POST /board/reports` → **201** `{ report }`. `PATCH /board/reports/:id`, `POST …/regenerate`, `PUT …/notes`, `POST …/submit`, `POST …/review`, `POST …/approve` → **200** con la relazione intera (stessa forma di `GET /board/reports/:id`).
- `POST /board/reports/:id/requests`, `POST /board/requests/from-source` → **201** `{ request, report }`; `PATCH /board/requests/:id`, `POST /board/requests/:id/outcome` → **200** `{ request, report }`; `DELETE /board/requests/:id` → **204** senza corpo.

Campi nuovi o precisati:
- `nextStep` (panoramica e relazione): in più **`tone`** (`'action' | 'waiting' | 'done'`) e **`whatHappensNext`** (string | null); `primaryAction` ha sempre `{ kind, label, reportId, requestId, taskId, actionId }`.
- `todo[]`: in più **`actorLine`** («Tocca a te» oppure «Aspetta <nome>»); `todo[].action` come `primaryAction`. `kind` vale `board_report`, `board_report_review`, `board_meeting` o `board_action` (azione decisa di cui sei responsabile).
- `nextMeeting`: in più **`suggestedPeriodFrom`** e **`suggestedPeriodTo`** (dal giorno dopo la seduta prevista precedente alla vigilia della seduta).
- `requests[].permissions`: in più **`deferralsLeft`** (number) e **`deferBlockedReason`** (string | null).
- `requests[].source.label`: testo generico («Rinnovo di un contratto con un fornitore», «Piano delle verifiche indipendenti»).
- `sections[].items[].headline`: **booleano** (`true` sulla cifra da mettere in sintesi), non un'etichetta; l'etichetta è il titolo della sezione.
- `sections[].moduleActive`: `null` per le sezioni che non dipendono da un presidio (1, 3, 4, 10).
- `reviewNote`: sempre `null` in questa versione (il motivo dell'invio, se scritto, è nella storia come `rationale` di `board_report.issued`).
- `history[]`: dal registro delle attività, **dal più recente**; `summary` già leggibile; le voci delle richieste stanno nella storia della relazione.
- `candidates.verifiers`: **CAIO, Compliance e Security** attivi (non l'auditor: per le regole del registro azioni un auditor verifica solo le azioni nate da un rilievo → 400 `AUDITOR_NOT_ASSIGNABLE`). `candidates.owners`: persone attive tranne vertice e auditor.
- `GET /modules`: **`features`** su ogni voce (`[]` se nessuna; `board_reporting` → `['board_reports']`).
- `GET /tasks`, `GET /tasks/:id`: **`boardReportId`**; categorie `board_report`, `board_report_review`, `board_meeting` (tutte `kind: 'action'`, `module: 'board_reporting'`, `allowedActions: []`, `POST /tasks/:id/complete` → 409 `COMPLETE_FROM_OBJECT`).
- `GET /actions`, `GET /actions/:id`: `originType: 'board_resolution'`, `originId` = relazione, **`originLabel: 'da decisione del vertice'`**, **`boardReportId`**; `kind: 'board'` («Del vertice»). Se un collegamento della richiesta punta a `/sistemi/<uuid>` l'azione porta quell'impiego (`systemId`).
- `GET /dashboard`: **`board`** `{ nextMeeting: { date, reportStatusLabel } | null, openRequests, lateActions, myTurn, heading, sentence, reportId }` oppure `null`.

Errori e precedenze:
- Ogni rotta `/board/…` a presidio spento → 409 `MODULE_INACTIVE` (`details.module: 'board_reporting'`) prima di tutto; ruolo che non legge → 403 `FORBIDDEN` con **`details.readers: ['caio','compliance','auditor','board']`**.
- Modifiche della bozza (PATCH, regenerate, notes, requests, from-source, submit): ruolo che non prepara (auditor, vertice) **403**, poi stato non `draft` **409 `REPORT_LOCKED`** (`details.status`), poi non autore **403** (`details.preparedByName`).
- Revisione, esito, approvazione: prima lo **stato** (409 **`REPORT_STATE_CHANGED`**, `details.status`), poi **chi**: chi ha preparato (o una sua origine) → 403 `SEGREGATION_OF_DUTIES` con `details.rule` `'SoD-BRD-1'` (revisione) o `'SoD-BRD-2'` (esito, approvazione), `details.partyReason`; altra persona non indicata → 403 `FORBIDDEN` con **`details.reviewerName`** o **`details.approverName`**. `details.deciders` non c'è.
- `POST /board/requests/:id/outcome`: richiesta già decisa → 409 `REQUEST_DECIDED`; terzo rinvio → 409 `DEFERRAL_LIMIT_REACHED` con **`details.deferrals`**; alternativa inesistente → 400 `chosenAlternative`; rinvio con alternativa o azioni → 400; azioni: 400 su **`actions[i].<campo>`** (titolo 5–200, scadenza da oggi, criterio ≥ 10, responsabile non vertice né auditor, verificatore uguale al responsabile → `details.rule: 'SoD-4'`); gli errori delle regole del registro azioni tornano con `details.field` = `actions[i].ownerId` / `actions[i].verifierId` (o `actions[i]` per i 403).
- `POST /board/requests/from-source`: oggetto d'origine assente o di un'altra organizzazione → **404**; presidio d'origine spento → 409 `MODULE_INACTIVE` (`details.module: 'vendors' | 'assurance'`); doppione → 409 `REQUEST_EXISTS` con `details.requestId`.
- `PUT …/notes`: sezione inesistente o ripetuta → 400 `authorNotes[i].sectionKey` con **`details.sectionKey`**.
- `POST /board/reports` e `PATCH`: `meetingDate` da oggi in poi (400 `meetingDate`); fine del periodo non prima dell'inizio e **non dopo la seduta** (400 `periodTo`).
- Corpi chiusi: campo non previsto → 400 con `details.field` (nome del campo); campo del server → 400 con `details.field` e **`details.serverOwned: true`**. Fanno eccezione `outcome` nel corpo di `POST /board/requests/:id/outcome` (è la scelta).
- Limiti dei testi: domanda 10–300, contesto 10–2000, alternative 2–4 (etichetta 3–200, costo ≤ 200, rischi ≤ 300, conseguenze 3–600), raccomandazione: motivo 10–1000, risorse 2–1000, conseguenze del rinvio 10–1000, collegamenti ≤ 5 (solo `/…`), motivo dell'esito 10–2000, nota d'approvazione ≤ 2000, commento 3–2000, messaggio chiave 10–400.
- `PATCH /board/requests/:id` con nuove `alternatives` senza `recommendation`: la raccomandazione **segue la sua alternativa** (stessa etichetta, nuova lettera) oppure diventa `null` se l'alternativa non c'è più.

Indicatori: **I-BRD-1** numeratore = relazioni **approvate** delle sedute previste dell'anno; denominatore = sedute previste dell'anno. **I-BRD-2** e **I-BRD-3** come in R.4 (I-BRD-3 conta l'esito «decisa» entro `decideBy`).

## R.14 Integrazione (report-0.3.0, 11 dicembre 2026)

**Cambi per il frontend.** La sezione 10 «Benefici e andamento economico» (`key: 'benefits'`) non è più vuota: la
riempie il presidio «Iniziative e valore» (`value`).
- `module: 'value'` (prima `null`) e `moduleActive: true | false` (prima `null`).
- Presidio spento: `moduleActive: false`, `items: []`, `inactiveText: «Non ancora misurato: il presidio «Iniziative e
  valore» non è attivo.»`. Mai zero.
- Presidio attivo senza misure scadute: `empty: «Non ancora misurato: nessuna misura dei benefici è ancora arrivata a
  scadenza.»`.
- Righe con chiavi `benefits_on_target`, `benefits_on_target_<famiglia>`, `benefits_estimated`, `savings_realised`,
  `cost_vs_planned`, `initiatives_stopped`, `deferred_twice`, `capacity_cost`.
  - `headline` resta booleano (`true` su «Benefici raggiunti» e «Costo sostenuto»).
  - `nature` può valere anche **`'estimate'`** (`natureLabel` «Stima»): sono i benefici stimati da esperti, che non si
    sommano a quelli misurati.
  - `href` può valere `/iniziative`.
- La fotografia si prende all'invio come le altre sezioni: le relazioni già inviate non cambiano.
