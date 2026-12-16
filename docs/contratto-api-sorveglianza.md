# Contratto API — presidio «Sorveglianza umana» (sorv-0.3.6)

> **sorv-0.3.6** (giro 23, T-229). Primo e secondo revisore devono essere persone diverse **e senza legami di origine**
> (chi ha creato, invitato o nominato l'altro, o il contrario, a catena, 12 mesi): altrimenti `400
> SAME_PERSON_DOUBLE_VALIDATION` con `details.rule: 'SoD-7'` e `details.partyReason`. Quando nessuno è ammesso, nemmeno nel
> vertice, resta la custodia di T-180/T-190 (il CAIO può **solo** rimandare alla progettazione: non è una decisione;
> approvare o respingere → 403) e **in più** nasce l'attività `decider_missing` per chi governa gli accessi (vedi
> `contratto-api.md` 0.25.0); appena c'è una persona ammessa l'approvazione passa a lei e l'attività «manca» si chiude
> da sola (outcome `decider_found`). La verifica anticipata non va a chi è parte del controllo
> (responsabile dell'impiego, progettisti, verificatori, revisori, titolare della sospensione) né ai loro legati.
> Condizioni del passo (`segregation_assess`, `segregation_approve`) valutate con la stessa regola.
>

> **sorv-0.3.4** (T-201: l'esito della verifica anticipata lo verifica solo chi governa, mai la parte verificata né Compliance o Security per ruolo; regole SoD-VER-1/2/3; registro delle modifiche S.13).
>
> **sorv-0.3.3** (T-199 la verifica anticipata si riconosce dalla natura del dovere `dutyKind`, mai dal titolo, e la modifica solo chi la conduce o chi governa; approvazione del punto registrata da una funzione del database che controlla chi approva; T-200 tornano anche identificazione e progettazione del controllo; vedi **S.13 · sorv-0.3.3**; migrazione `0026_t199_t200.sql`, test `backend/test/t199-t200.test.ts`). **sorv-0.3.2** (punto unico di decisione e rete `can_assign` del database; T-197 restituzione delle attività alla riattivazione; residuo: la versione avanza solo con un'approvazione registrata; vedi **S.13 · sorv-0.3.2**; migrazione `0025_policy_t196_t198.sql`, test `backend/test/t196-t198.test.ts`). **sorv-0.3.1** (T-192 chi verifica non riceve incarichi della sorveglianza; T-194 «manca chi può farlo»; T-195 approvazioni del vertice di riserva negli aggregati; residuo: la versione avanza solo con l'approvazione; vedi **S.13 · sorv-0.3.1**; migrazione `0024_t192_t195.sql`, test `backend/test/t192-t195.test.ts`). **sorv-0.3.0** (T-190 chi ha progettato non approva mai, in nessun giro; il vertice approvatore di riserva con il riepilogo `GET /decision-points/:id/approval-brief`; T-191 persone disattivate: «manca un revisore attivo»; vedi **S.13**, con l'elenco di ciò che cambia per il frontend; migrazione `0023_t189_t191.sql`, test `backend/test/t189-t191.test.ts`). **sorv-0.2.3** (T-181 uscita dal ciclo del custode, quote dei caricamenti in parallelo, persone disattivate: vedi **S.13**). **sorv-0.2.2** (T-180 approvazione senza persona ammessa, residui della verifica, elisione davanti alle date, collegamento con «Verifiche indipendenti»: vedi **S.13**). **sorv-0.2.1** (correzioni della verifica di sicurezza T-174…T-179 e osservazioni: vedi **S.13 Registro delle modifiche**). **sorv-0.2.0: realizzato nel backend** (`backend/src/oversight/`, `backend/src/routes/oversight.ts`, migrazione `0018_mvp2_oversight.sql`, test `backend/test/mvp2-oversight.test.ts`). Il mock del frontend (`frontend/src/mocks/oversight.ts`) resta il riferimento della forma; le differenze del backend sono elencate in **S.12 Scostamenti dal mock**. Le decisioni di S.11 sono state adottate come proposte. Specifica: `docs/analisi/09-mvp2/02-sorveglianza-umana.md`.
>
> Convenzioni identiche a `docs/contratto-api.md`: prefisso `/api/v1`; errori `{ error: { code, message, details } }`; date `YYYY-MM-DD`, istanti ISO 8601 UTC; periodi `YYYY-MM`; corpi a **schema chiuso** (campi non previsti → 400 `VALIDATION_ERROR` con `details.field`); permessi calcolati **sul server** e restituiti in `permissions` (assenti = «no»); un solo `nextStep.primaryAction` per vista; isolamento per tenant (oggetto di un altro tenant = 404, mai 403).

## S.1 Attivazione e convivenza con il resto

- Chiave del presidio: **`oversight`**. Compare in `GET /modules` e, se attivo, in `GET /me` → `activeModules`. **Attivazione con seconda approvazione** (sorv-0.2.1): `PATCH /modules/oversight {active:true}` risponde **202** con `pendingChange: { active: true, … }` e crea l'attività di decisione `module_change` per una seconda persona (Compliance, o un altro CAIO/board); `approve` accende il presidio, `request_integration` respinge, ripetere `PATCH` con lo stato corrente (`active:false`) ritira la richiesta. In `GET /modules` la voce porta il campo additivo `activationRequiresSecondApproval: true` (oltre a `requiresSecondApproval: true`, che riguarda lo spegnimento). Gli altri presidi non cambiano.
- Presidio spento: tutte le rotte di questo documento rispondono **409 `MODULE_INACTIVE`** `details: { module: 'oversight' }`, senza dati. Le attività già aperte restano in «Le mie attività» con `moduleActive: false` (regola esistente).
- Un backend che **non conosce** il presidio (oggi) non lo elenca in `GET /modules` né in `activeModules`: il frontend nasconde la voce di menu, non chiama nessuna rotta e, se si apre `/sorveglianza` a mano, dice «non ancora disponibile». Nessun requisito per il backend attuale.

## S.2 Chi vede e chi fa (deciso sul server)

| Ruolo | Panoramica `GET /oversight` | Scheda impiego `GET /systems/:id/oversight` | Dettaglio punto `GET /decision-points/:id` | Scritture |
|---|---|---|---|---|
| caio | tutto il tenant | sì | sì | crea punti, descrive/progetta, assegna, carica dati, registra la base dei tempi, approva (A/D sempre lui) |
| compliance | tutto | sì | sì | crea punti, descrive/progetta, **verifica le quattro condizioni**, carica dati, registra la base, approva B/C |
| security | tutto | sì | sì | verifica le quattro condizioni (se non c'è Compliance libera), carica dati |
| auditor | tutto (lettura) | sì | sì | nessuna; riceve la **verifica anticipata** |
| system_owner | solo i propri impieghi | solo i propri (altri → 404) | solo i propri (altri → 404) | crea punti, descrive/progetta, assegna, carica dati sui propri |
| board | quadro sintetico, `todo: []`, `canOpenPoints: false` | sì, senza link ai punti | **403** (sorv-0.3.0: il riepilogo `GET /decision-points/:id/approval-brief` solo quando gli spetta l'approvazione di riserva) | approva come **riserva** (sorv-0.3.0, T-190) quando nessun approvatore ordinario è ammesso; l'attività arriva in «Le mie attività» |
| hr | **403** | **403** | solo i punti dove è assegnato | registra la base dei tempi |
| procurement | **403** | **403** | **403** | nessuna |

Separazione dei compiti (controllata sul server, 403 `SEGREGATION_OF_DUTIES` con `details.rule`):
- **Contributori** (sorv-0.2.1, T-174): «chi ha progettato» = **chiunque** abbia salvato il progetto (`PUT …/design`) o chiuso il passo 2 nella versione in preparazione del punto; «chi ha verificato» = chiunque abbia salvato una verifica delle quattro condizioni in quella versione. Il server li registra in sola aggiunta: risalvare il progetto non toglie nessuno dall'elenco. `designerId` resta l'ultimo che ha salvato (solo informativo). Una nuova versione (dopo un'approvazione) riparte da zero.
- **SoD-OVS-1**: chi ha progettato il controllo (tutti i contributori al progetto) o è responsabile dell'impiego non verifica le quattro condizioni; il server non lo sceglie come verificatore e `canAssess` è falso.
- **SoD-OVS-2**: chi ha progettato, verificato (tutti, **in qualsiasi giro della versione in preparazione**, sorv-0.3.0) o è responsabile non approva. Ordine (sorv-0.3.0, T-190): approvatore ordinario ammesso (A/D: CAIO; B/C: Compliance, poi CAIO) → altrimenti il **vertice** come approvatore di riserva (esclusi i membri che hanno progettato o verificato) → altrimenti il CAIO **custode**, che può solo rimandare. Compliance non approva categorie A e D (403 `FORBIDDEN`).
- **SoD-7**: primo e secondo revisore devono essere persone diverse → **400 `SAME_PERSON_DOUBLE_VALIDATION`** `details: { rule: 'SoD-7', field: 'userId' }`. Un incarico chiuso non si riapre (sorv-0.2.1, T-175): vedi `PATCH /oversight-assignments/:id`.

## S.3 Vocabolario

| Campo | Valori |
|---|---|
| `category` | `A` critica per legge · `B` critica per criteri interni · `C` non critica · `D` da approfondire (trattata come A) |
| `categoryBasis` | `gdpr_art22` · `pending_legal_review` · `internal_criteria` · `none` |
| `effectType` | `legal_or_similar` · `significant` · `minor` |
| `reversibility` | 1–4 (stessa scala del triage incidenti) |
| `subjectMatter` | `employment` · `consumer_credit` · `other` |
| `controlModel` | `in_the_loop` · `sampling` · `mixed` (A e D: solo `in_the_loop`) |
| `status` | `draft` · `in_approval` · `approved` · `rejected` · `needs_review` · `retired` |
| `oversightRole` | `primary_reviewer` · `second_reviewer` · `escalation_authority` |
| `tier` | `all` · `threshold` · `sample` · `uncertainty` |
| condizioni | `competence` · `authority` · `time_and_load` · `traceability`; esito `satisfied` · `partial` · `not_satisfied` |
| segnali | `level`: `attention` · `alarm`; `key`: `review_time` · `deviations` · `auto_without_review` · `uncertain` |
| `requiredBecause` | `affects_persons` · `high_risk` · `internal_policy` · null (non serve) |
| `provenance` (indicatori, componente dello score) | `self_declared` · `independently_verified` |

Proposta di categoria (calcolata sul server, mai imposta): `automatedWithoutReview && effectType = legal_or_similar` → A (`gdpr_art22`); altrimenti `subjectMatter` lavoro o credito ai consumatori → D (`pending_legal_review`, «da verificare con un legale»); altrimenti effetti giuridici o rilevanti → B; altrimenti C.

## S.4 Viste di lettura

**`GET /oversight`** → `Overview`
```
{ asOf, period /* mese di riferimento */,
  todo: [{ kind /* categoria dell'attività | early_verification | create_point */, heading, sentence, systemId, systemName, pointId, pointName, taskId, actionId, dueDate }],
  systems: [{ systemId, systemName, ownerName, requiredBecause, requiredBecauseLabel, level: 'alarm'|'todo'|'attention'|'ok', sentence, operating, points: PointRow[], nextUpload: { period, dueDate } | null }],
  indicators: [{ code: 'I-SOR-1'..'I-SOR-4', label, numerator, denominator, value, note, provenance }],
  thresholds: { timeAttentionFactor, deviationAttentionShare, deviationAlarmShare, source, note },
  timeDataBasis: { registered, scope, registeredAt, registeredByName, workersInformedAt, documentTitle, purposeStatement },
  internalPolicy: InternalPolicy | null /* sorv-0.2.1: solo per caio, compliance, security, auditor */,
  permissions: { canOpenPoints, canRegisterTimeBasis, canEditInternalPolicy /* sorv-0.2.1 */ } }
```
`InternalPolicy` (sorv-0.2.1) = `{ systemIds: uuid[] /* elenco COMPLETO, anche impieghi già nel perimetro per legge */, systems: [{ id, code, name, requiredBecause }], note, updatedByName, updatedAt }`. La `PUT` sostituisce l'intero elenco: il frontend parte da `systemIds`, non dagli impieghi con `requiredBecause = internal_policy`.

**`GET /settings/oversight/internal-policy`** *(sorv-0.2.1)* → `{ internalPolicy: InternalPolicy, permissions: { canEditInternalPolicy } }`; caio, compliance, security, auditor (altri ruoli → 403 `FORBIDDEN`).
`todo` = attività aperte di chi guarda sul presidio (una riga per attività, frase del passo **di quella attività**), verifiche anticipate a lui affidate, impieghi propri senza punti. Ordine: per scadenza. `systems` ordinati per livello (allarme, da fare, attenzione, in regola).

`PointRow` = `{ id, code, name, category, categoryLabel, status, statusLabel, controlModel, operating, stepLabel, lastPeriod: { period, totalCritical, reviewed } | null, signals: [{ key, level, sentence }], canOpen }`.

**`GET /systems/:id/oversight`** → `{ systemId, systemName, required, requiredBecause, requiredBecauseLabel, indicator: { numerator, denominator, period, provenance, lastCheck } | null, points: PointRow[], timeDataBasis: { registered, registeredAt }, nextStep, permissions: { canCreatePoint, canOpenPoints } }`. Con `required: false` il frontend non mostra la sezione.

**`GET /decision-points/:id`** → `PointDetail` (sorv-0.3.0: con `reviewerWarnings` e `assignments[].userActive`; riepilogo per l'approvazione: `GET /decision-points/:id/approval-brief`, vedi S.13)
```
{ id, code, name, systemId, systemName, systemOwnerName,
  whereFormed, affects, effectType, reversibility, volumePerMonth, automatedWithoutReview, subjectMatter,
  category, categoryLabel, categoryBasis, categoryRationale, categoryProposal: { category, categoryLabel, basis, explanation },
  controlModel, controlModelLabel, recommendedModel, allowedModels: string[], tiers: Tiers | null, doubleValidation,
  suspensionHolderId, suspensionHolderName, technicalDisableAvailable: 'yes'|'no'|'unknown'|null,
  minReviewSeconds: { ordinary, aboveThreshold?, uncertain? } | null, minReviewSource, knownErrorRate /* 0..1 */, knownErrorSource,
  status, statusLabel, version, approvedByName, approvedAt, approvalConditions: string[],
  operating, operatingReason /* frase */,
  assignments: [{ id, userId, userName, oversightRole, oversightRoleLabel, tier, authority, validFrom, validUntil, qualificationRequired, active }],
  assessment: { version, assessedByName, assessedAt, conditions: [{ key, question, result, note, shiftMinutes?, targetPerShift? }], capacity, warnings: string[] } | null,
  periods: [{ period, totalCritical, reviewed, autoWithoutReview, deviations, deviationRate, medianReviewSeconds, uncertainCases, uncertainDeviations, estimatedMissedErrors, source, importedAt, version, signals }] /* ultimi 6, dal più recente */,
  nextUpload: { period, dueDate } | null,
  earlyVerification: { actionId, code, status, ownerName, dueDate } | null,
  actions: [{ id, code, title, status, statusLabel, ownerName, dueDate }],
  versions: [{ version, approvedAt, approvedByName }],
  workflow: { currentStep, steps: [{ n, key: 'identify'|'design'|'conditions'|'approval', label, state }] } | null,
  history: [{ occurredAt, actorName, action, summary, rationale }] /* dal più recente */,
  timeDataBasis: { registered, registeredAt, purposeStatement },
  candidates: [{ id, name, role }] /* solo se canEditDesign o canAssign; mai il board */,
  nextStep, permissions: { canEditIdentify, canEditDesign, canAssign, canAssess, canRecordMetrics, canRegisterTimeBasis } }
```
`Tiers` = `{ threshold?: { rule }, sample?: { frequency, size }, uncertainty?: { available: true, rule } | { available: false, note } }`.

`capacity` = `floor(shiftMinutes × 60 / minReviewSeconds.ordinary)`; se `targetPerShift > capacity` il server aggiunge un avviso in `warnings`.

### `nextStep` (come in Fornitori)
`{ heading, sentence, dueDate, primaryAction: { kind, label, pointId, systemId, taskId, actionId, period } | null }`. `kind`:
- `open_step` — il passo corrente tocca a chi guarda; il lavoro è nel modulo della pagina (il frontend non mostra un secondo pulsante);
- `open_decision` — l'approvazione, si apre in «Le mie attività» (`taskId`);
- `open_task` — l'allarme da valutare per chi può sospendere (`taskId`);
- `record_metrics` — dati del mese da caricare (`period`, `taskId`);
- `open_action` — verifica anticipata affidata a chi guarda (`actionId`);
- `open_point` — dalla scheda dell'impiego: vai al punto; `create_point` — impiego senza punti, chi guarda può indicarne.
Priorità per chi guarda: approvazione › verifica delle condizioni › progettazione › descrizione › allarme › dati. Senza azioni: stato in parole («In attesa di Laura Conti», «Controllo umano operante», «Non ancora operante: …»), senza pulsante.

**Passo di un altro, ma chi guarda può correggere** (sorv-0.2.1). CAIO e Compliance possono correggere descrizione e progetto anche quando l'attività del passo è del responsabile (`canEditIdentify` / `canEditDesign` veri): è voluto (S.2, «descrive/progetta»), ma **il passo lo chiude solo l'assegnatario**. In questo caso `nextStep` dice una cosa sola: `heading` «In attesa di <assegnatario>», `primaryAction: null`, e la `sentence` aggiunge «Puoi correggere la descrizione, ma chiude il passo <assegnatario>» (al passo 2: «Puoi correggere il progetto, ma chiude il passo <assegnatario>; chi salva il progetto non potrà verificarlo né approvarlo»). Regola per il frontend: «Tocca a te» solo se `nextStep.primaryAction` c'è; `canEdit*` dice solo se il modulo è modificabile.

## S.5 Scritture

| Rotta | Chi | Corpo | Risposta | Errori specifici |
|---|---|---|---|---|
| `POST /systems/:id/decision-points` | caio, compliance, responsabile | `{ name (3–200), whereFormed (10–2000), affects (2–200), effectType, reversibility, volumePerMonth?, automatedWithoutReview?, subjectMatter? }` | 201 `{ decisionPoint: PointDetail, categoryProposal, workflowId }`; apre il passo 1 e l'attività `oversight_identify` al responsabile | 409 `OVERSIGHT_NOT_REQUIRED` se l'impiego non è nel perimetro |
| `PATCH /decision-points/:id` | come sopra, solo al passo 1 | campi della descrizione + `category?`, `categoryRationale?` (≥10; **≥200** se meno prudente di una proposta A/D) | `PointDetail` | 400 con `C` ed effetti giuridici (`details.proposed`); 409 `POINT_LOCKED` fuori passo |
| `PUT /decision-points/:id/design` | come sopra, solo al passo 2 | `{ controlModel, tiers?, doubleValidation, suspensionHolderId?, technicalDisableAvailable?, minReviewSeconds?, minReviewSource?, knownErrorRate?, knownErrorSource? }` | `PointDetail`; chi salva diventa `designerId` ed entra tra i contributori al progetto (SoD-OVS-1/2) | **409 `CATEGORY_A_NOT_REDUCIBLE`** per A/D non `in_the_loop`; 409 `POINT_LOCKED` |
| `POST /decision-points/:id/assignments` | caio, responsabile (anche dopo l'approvazione) | `{ userId, oversightRole, tier, authority (3–500), validFrom, validUntil?, qualificationRequired }` | 201 `{ assignment }` | 400 `SAME_PERSON_DOUBLE_VALIDATION`; board non assegnabile; *(sorv-0.2.1)* 400 `VALIDATION_ERROR` `field: validUntil` se la fine è nel passato |
| `PATCH /oversight-assignments/:id` | come sopra | `{ validUntil }` (primo giorno senza incarico; ≥ `validFrom`; *(sorv-0.2.1)* ≥ oggi e ≤ la fine attuale) | `{ assignment }` | *(sorv-0.2.1, T-175)* **400 `ASSIGNMENT_CLOSED`** se l'incarico è già chiuso (fine ≤ oggi): non si riapre, se ne crea uno nuovo (che ripassa da SoD-7); **400 `ASSIGNMENT_END_NOT_EXTENDABLE`** se la nuova fine è dopo quella attuale; 400 `VALIDATION_ERROR` `field: validUntil` se nel passato o prima dell'inizio; SoD-7 ricontrollata se l'incarico resta attivo |
| `PUT /decision-points/:id/assessment` | compliance, security; solo al passo 3 | `{ competence, authority, timeAndLoad: {…, shiftMinutes?, targetPerShift?}, traceability }`, ognuno `{ result, note, evidenceDocumentId? }`; nota ≥50 (≥10 se `not_satisfied`) se manca il documento | `{ assessment, capacity, warnings }` | 403 SoD-OVS-1; 409 `POINT_LOCKED` |
| `POST /tasks/:id/complete` | assegnatario | `{}` | come oggi; chiude il passo e apre il successivo | 409 `GATE_NOT_SATISFIED` (`details.unmet[].key`: `described`, `category`, `model_consistent`, `tiers`, `holder`, `reviewers`, `assessed`); 409 `COMPLETE_FROM_OBJECT` per l'attività dei dati; 409 `DECISION_REQUIRED` per l'approvazione |
| `POST /tasks/:id/decision` (categoria `oversight_approval`) | approvatore assegnato | `approve` · `approve_with_conditions` (conditions ≥1) · `request_integration` (torna al passo 2) · `reject` | come oggi | gate: `no_unsatisfied`, `model_consistent`, `reviewers` vincolanti; `min_time`, `error_rate`, `no_partial` superabili solo con `approve_with_conditions`; 403 SoD-OVS-2 |
| `POST /decision-points/:id/metrics` | caio, compliance, security, responsabile; solo punti approvati | `{ period, totalCritical, reviewed, autoWithoutReview, deviations, medianReviewSeconds?: { ordinary, aboveThreshold?, uncertain? }, uncertainCases?, uncertainDeviations?, missingOrRepeatedReasons? }` | 201 `{ metrics, signals, actionsCreated: [{ id, code, kind: 'early_verification' }] }` | 400 per campo non previsto (mai identificativi di persone), `reviewed + autoWithoutReview ≠ totalCritical` (`field: totalCritical`), `deviations > reviewed`, mese non ancora chiuso, *(sorv-0.2.1, T-176)* mese troppo vecchio (`field: period`: più di 24 mesi chiusi indietro, o prima dell'entrata in esercizio dell'impiego `activationDate`, se registrata); **409 `TIME_DATA_BASIS_MISSING`** se arrivano tempi senza base; 409 `POINT_NOT_APPROVED` |
| `POST /oversight/metrics/import` | caio, compliance, security, system_owner | multipart `file` CSV (`,` o `;`, max 500 righe); colonne ammesse: `pointCode, period, totalCritical, reviewed, autoWithoutReview, deviations` (obbligatorie), `medianReviewSecondsOrdinary, uncertainCases, uncertainDeviations, missingOrRepeatedReasons` | `{ imported, rejected: [{ line, reason }] }` | **400** su qualunque colonna non ammessa (`details.columns`): si rifiuta tutto il file. *(sorv-0.2.1, T-177)* **Una sola riga per punto e mese** (codice senza distinzione di maiuscole): con righe ripetute **nessuna riga è importata**; risposta 200 `{ imported: 0, rejected }` con **tutte** le righe e il motivo («Punto e mese già presenti alla riga N…», «Non importata: il file contiene righe ripetute…»); stessi limiti di periodo del caricamento a mano |
| `POST /oversight/documents` | caio, compliance, hr, security, system_owner | multipart `file`, `title` | 201 `{ documentId, title, sha256 }` | regole file delle evidenze; *(sorv-0.2.1)* **429 `UPLOAD_QUOTA_EXCEEDED`** `details: { scope: 'user'|'tenant', maxFiles, maxBytes }`: al più 30 file e 200 MB per persona nelle ultime 24 ore, 5000 file e 5 GB per organizzazione |
| `PUT /settings/oversight/time-data-basis` | caio, compliance, hr | `{ scope: 'tenant'|'system', systemId?, documentId, workersInformedAt /* non futura */ }` | `{ basis }`; la base precedente dello stesso ambito è revocata, non cancellata | — |
| `PUT /settings/oversight/internal-policy` *(sorv-0.2.0)* | caio, compliance | `{ systemIds: uuid[] (max 500), note? (≤2000) }` — sostituisce l'elenco intero | `{ internalPolicy: InternalPolicy }` *(sorv-0.2.1: vista completa, campi in più rispetto a `{ systemIds, note }`)*; impieghi dell'organizzazione nel perimetro per policy interna (D2) | 400 `systemIds` se un impiego non è del tenant; *(sorv-0.2.1)* **403 `REAUTH_REQUIRED`** con una sessione vera non recente (come le azioni forti dell'amministrazione, `details.reauthenticate`); in modalità dimostrativa non si applica |

I dati caricati non si sovrascrivono: un nuovo invio dello stesso mese crea la **versione** successiva; la precedente resta leggibile.

## S.6 Segnali e operatività (calcolati solo sul server)

Sul mese caricato, con soglie del tenant (default: `timeAttentionFactor 1.2`, `deviationAttentionShare 0.5`, `deviationAlarmShare 0.2`, «da tarare nel pilota, non soglie di legge»):
- tempo mediano < minimo → **allarme**; < minimo × 1,2 → attenzione;
- tasso esiti cambiati < 20% dell'errore noto → **allarme**; < 50% → attenzione;
- categoria A/D con `autoWithoutReview > 0` → **allarme**;
- casi incerti cambiati non più degli ordinari → attenzione.

Un allarme crea, se non ce n'è già una aperta: (1) l'azione **«Verifica anticipata dell'effettività»** (origine `oversight`, scadenza +30 giorni, all'auditor non coinvolto, altrimenti al CAIO); (2) l'attività **`oversight_alarm`** a chi può sospendere (+3 giorni).

**«Definita e operante»** (per punto): approvato, revisori attivi, dati del mese di riferimento caricati (mese precedente dopo il giorno 10, altrimenti due mesi prima) e nessun allarme. L'impiego è operante se lo sono tutti i suoi punti (almeno uno).

Promemoria (job mensile): per ogni punto approvato senza dati dell'ultimo mese chiuso, attività `oversight_metrics` al responsabile, scadenza il **10** del mese dopo; si chiude da sola al caricamento.

## S.7 Campi additivi su rotte esistenti

- `GET /tasks`, `GET /tasks/:id`: `decisionPointId: uuid | null`; `module: 'oversight'`; categorie `oversight_identify`, `oversight_design`, `oversight_assessment`, `oversight_approval`, `oversight_alarm`, `oversight_metrics`. Le attività dei passi portano `workflow` di tipo `decision_point_setup` (4 passi).
- `GET /actions`, `GET /actions/:id`: `originType: 'oversight'`, `originId` = punto decisionale, `originLabel: 'da sorveglianza umana'`. Il registro azioni esistente è riusato tale e quale.
- `GET /notifications`: attività del presidio; `urgent: true` per `oversight_alarm`.
- `GET /dashboard`: `oversight: { required, operating, alarms } | null` (null a presidio spento, per hr e procurement); la componente `human_oversight` dello score porta `provenance: 'self_declared'` finché non c'è una verifica indipendente.

## S.8 Registro (audit) ed effetti sullo score

**Chi vede le voci** (sorv-0.2.1, T-178): nel registro dell'impiego (`GET /systems/:id/audit-trail`) e in quello dell'organizzazione (`GET /audit-trail`) le voci del presidio seguono S.2: le voci di un punto (`entityType: decision_point`) solo a chi vede il punto; le basi dei tempi (`time_data_basis`) a caio, compliance, security, auditor e al responsabile di quell'impiego; le altre voci `oversight.*` (documenti, policy, import) ai soli ruoli di lettura piena; completamento e decisione delle attività di un punto (`task.completed`, `decision.recorded`, con le motivazioni) solo a chi vede l'attività; le azioni nate dal presidio solo a chi vede l'azione. Le voci tolte non cambiano la paginazione (`nextBefore` resta l'ultima voce letta): una pagina può avere meno voci di `limit`.

Ogni scrittura scrive nella storia del punto e nel registro dell'impiego, con autore, istante e motivazione quando c'è:
`oversight.point_created`, `oversight.point_updated` (categoria scelta, con la proposta), `oversight.design_saved`, `oversight.assignment_added`, `oversight.assignment_ended`, `oversight.conditions_assessed` (conteggio degli esiti), `oversight.step_completed`, `oversight.point_approved` (con versione e motivazione), `oversight.returned_to_design`, `oversight.point_rejected`, `oversight.action_created`, `oversight.metrics_imported` (mese e versione), `oversight.early_verification_requested`, `oversight.alarm_reviewed`, `oversight.time_basis_registered`. Mai nomi o scelte dei singoli revisori nei dati mensili.

Score: la componente «Sorveglianza umana» conta gli impieghi nel perimetro con controllo **definito e operante** su quelli che lo richiedono; un impiego senza punti conta come scoperto. Va con una nuova versione delle regole (vedi decisione D10). Nel mock il punteggio non cambia: si aggiunge solo `provenance`.

## S.9 Errori nuovi

*(sorv-0.2.2)* `METRICS_VERSION_LIMIT` (409). *(sorv-0.2.1)* `ASSIGNMENT_CLOSED` (400) · `ASSIGNMENT_END_NOT_EXTENDABLE` (400) · `UPLOAD_QUOTA_EXCEEDED` (429) · `REAUTH_REQUIRED` (403, esistente, ora anche sulla policy interna). `OVERSIGHT_NOT_REQUIRED` (409) · `CATEGORY_A_NOT_REDUCIBLE` (409) · `SAME_PERSON_DOUBLE_VALIDATION` (400) · `TIME_DATA_BASIS_MISSING` (409) · `POINT_LOCKED` (409) · `POINT_NOT_APPROVED` (409) · `COMPLETE_FROM_OBJECT` (409, già usato da Fornitori) · `DECISION_REQUIRED` (409, già usato). Più gli esistenti `SEGREGATION_OF_DUTIES`, `GATE_NOT_SATISFIED`, `MODULE_INACTIVE`, `VALIDATION_ERROR`, `FORBIDDEN`, `NOT_FOUND`.

## S.10 Dati dimostrativi (Alfa; Beta ha il presidio spento)

- **Selezione CV** (Giulia): DP-011-01 «Esclusione automatica sotto soglia», categoria A, nel ciclo, revisore Davide (formazione richiesta), sospende Giulia, minimo 45 s, errore noto 4%. Approvato da Franco il 20/11 con condizioni; quattro condizioni verificate da Laura (competenza e tempo «in parte» → due azioni a Davide e Giulia). Dati del mese di riferimento: 310 su 310 esaminate, 1 esito cambiato, mediana 9 s → **due allarmi**, verifica anticipata a Elena entro il 30/12, attività di valutazione a Giulia, promemoria dei dati di novembre. DP-011-02 «Ordine delle candidature», proposta B, al passo 1 per Giulia.
- **Supporto Clienti** (Laura; nel perimetro per una policy interna): DP-012-01, categoria C, a campione, operante.
- **Scoring affidabilità clienti** (Rinaldi): nel perimetro, nessun punto indicato.
- Base per i tempi registrata da Laura il 2/10/2026. Beta: punto canarino `CANARY-BETA-91d2` che non deve mai comparire ad Alfa.

## S.11 Decisioni da confermare

Scelte prese per la bozza, le più semplici e prudenti. **In sorv-0.2.0 il backend le adotta tutte come proposte** (D2: policy come impostazione dell'organizzazione, rotta `PUT /settings/oversight/internal-policy`; D11: le azioni d'origine `oversight` appartengono al presidio Sorveglianza e sono visibili quando è attivo, senza dipendere dal presidio Incidenti); restano da confermare con il committente e, per D14, con un legale.

| # | Punto aperto | Scelta della bozza |
|---|---|---|
| D1 | Da dove nasce la proposta A/D | Due domande **sul punto** (`automatedWithoutReview`, `subjectMatter`), perché i fatti dell'impiego (es. «solo automatizzato») sono troppo grossolani: lo stesso impiego ha decisioni diverse. |
| D2 | Perimetro | Serve se l'impiego incide su persone o è ad alto rischio; in più impieghi segnati da una policy interna (`internal_policy`). Va deciso dove si registra quella policy (oggi fissa nel mock). |
| D3 | Frequenza dei dati | Sempre mensile nel prototipo. La regola «sotto 1000 decisioni al mese anche trimestrale» della specifica resta possibile, ma per A/D si propone sempre mensile. |
| D4 | A chi la verifica anticipata | All'**auditor** non assegnato al punto (indipendenza: spesso il CAIO ha approvato); se non c'è, al CAIO. |
| D5 | Secondo revisore uguale al primo | Sempre **400**, anche se assegnato in momenti diversi. |
| D6 | Mesi caricabili | Solo mesi **chiusi**; correzioni come nuova versione, mai sovrascrittura. |
| D7 | Assegnazioni dopo l'approvazione | Ammesse (turni, sostituzioni) senza nuova approvazione; finiscono con `validUntil` esclusivo. Se il punto resta senza revisori attivi non è più operante. |
| D8 | Board e HR | Board: quadro sintetico senza dettaglio dei punti. HR: nessuna panoramica, solo i punti dove è revisore, e registrazione della base dei tempi. |
| D9 | Azioni da «in parte» | Create solo per le condizioni «in parte», all'approvazione, con scadenza +60 giorni (competenza a HR se c'è, il resto al responsabile). I «No» bloccano l'approvazione. |
| D10 | Versione delle regole dello score | La specifica cita `score-1.2.0`, che è **già in uso**: si propone `score-1.3.0` per includere la componente. |
| D11 | Azioni senza presidio Incidenti | Le azioni del presidio usano il registro azioni esistente, che oggi vive con il presidio Incidenti: da decidere se il registro diventa sempre attivo. |
| D12 | Documento della base dei tempi | Nuova rotta `POST /oversight/documents` (le evidenze sono legate a un controllo; qui non c'è). |
| D13 | Notifica al CAIO sugli allarmi | Non prevista nel prototipo (lo vede nel riquadro della dashboard e nella panoramica); da decidere. |
| D14 | Testi delle norme | Le basi giuridiche (GDPR art. 22, norme italiane su lavoro e credito) sono indicate come **da verificare con un legale**; nessun testo normativo riportato. |

## S.12 Scostamenti dal mock (sorv-0.2.0)

Differenze del backend rispetto a `frontend/src/mocks/oversight.ts`; nessuna cambia la forma delle viste lette dal frontend, salvo i campi in più segnalati.

1. **Percorso a 4 passi senza istanza di workflow.** I passi sono attività autonome con gate (come i fornitori); `workflowId` nella risposta di creazione e `workflow.id` valgono l'**id del punto**. `GET /tasks/:id` costruisce `workflow` (tipo `decision_point_setup`) dal punto.
2. **Ordine di `allowedActions`** dell'approvazione: quello comune del motore (`approve`, `request_integration`, `approve_with_conditions`, `reject`), non quello del mock. Le etichette (`actionLabels`) sono quelle del mock.
3. **Condizione `tiers`**: compare come «non richiesta» quando il modello non è misto (il mock la omette).
4. **Condizione `assessed`** più severa: vale solo una verifica salvata **dopo** l'apertura del passo 3 e sulla versione corrente del punto. Dopo un «Rimanda alla progettazione» la verifica va rifatta (il mock accetta quella vecchia).
5. **Incarichi attivi**: si rispetta anche `validFrom` (un incarico che inizia domani non conta oggi); il mock guarda solo `validUntil`.
6. **Ordine dei controlli sulla verifica (passo 3)**: prima il ruolo (system_owner, hr… → 403 `FORBIDDEN`), poi SoD-OVS-1 (403 `SEGREGATION_OF_DUTIES`, `details.rule`), poi passo (409 `POINT_LOCKED`), poi corpo (400).
7. **Approvazione**: SoD-OVS-2 e il divieto per Compliance su A/D sono controllati prima del gate; la decisione non crea attività `condition`/`decision_condition` (le condizioni restano nel punto in `approvalConditions`; le condizioni superate restano in `waivedConditions` della risposta).
8. **Spiegazione della proposta D**: nessun riferimento ad articoli di legge, solo «da verificare con un legale» (il mock cita articoli).
9. **Policy interna (D2)**: impostazione dell'organizzazione (`oversight_settings`), con la nuova rotta `PUT /settings/oversight/internal-policy`.
10. **Base dei tempi**: una sola registrazione e una sola voce di registro per l'ambito (organizzazione o impiego); la storia di ciascun punto la mostra in lettura se registrata dopo la nascita del punto.
11. **Dati mensili**, controlli in più: `uncertainCases ≤ totalCritical`; `uncertainDeviations` solo con `uncertainCases`, e non oltre questi né oltre `deviations`; `missingOrRepeatedReasons ≤ reviewed`; valori interi ≥ 0. I periodi espongono anche `missingOrRepeatedReasons`. Il lavoro automatico calcola il giorno nel fuso Europe/Rome.
12. **CSV**: limite di 512 KB e 500 righe (oltre il limite generale degli upload la risposta è 413, come per le evidenze); colonne duplicate o mancanti → 400 `details.columns`; righe rifiutate con motivi generici (mai il contenuto della riga); punti di un altro tenant o di impieghi non propri → «Punto decisionale non trovato». Ogni import scrive `oversight.metrics_csv_imported` (conteggi) oltre a `oversight.metrics_imported` per riga.
13. **Promemoria** mensile: uno per punto e per mese (un promemoria vecchio ancora aperto non blocca quello del mese nuovo); si chiude da solo al caricamento di quel mese.
14. **Allarme**: nessuna notifica al CAIO (D13). *(sorv-0.2.2)* Con il presidio «Verifiche indipendenti» attivo `earlyVerification.engagementId` e `provenance`/`lastCheck` vengono dalle verifiche (S.13, sorv-0.2.2); a presidio spento restano `null` / `self_declared` come prima.
15. **Score**: `score-1.3.0` solo con il presidio attivo (componente da «definito e operante» + `provenance`); a presidio spento resta `score-1.2.0` invariato.
16. **Presidio spento**: tutte le rotte del presidio e il completamento delle sue attività rispondono 409 `MODULE_INACTIVE`, anche per le attività spostate al registro allo spegnimento; `GET /tasks` non le mostra.
17. **Dati dimostrativi**: codice del punto canarino di Beta `DP-002-01`; seed non distruttivo `npm run db:seed:oversight`.

## S.13 Registro delle modifiche

### sorv-0.3.5 (8 dicembre 2026) — testi pronti (audit-0.10.3)

- `nextStep.heading` con un verbo: `«Allarme: esame troppo rapido»` → `«Valuta l’allarme: esame troppo rapido»` quando
  c'è la tua valutazione da registrare, `«Segui l’allarme: esame troppo rapido»` / `«Segui l’allarme: <segnale>»`
  altrimenti; `«Allarme sulla sorveglianza»` → `«Valuta l’allarme sulla sorveglianza»`; `«Tocca a te verificare …»`,
  `«Tocca a te approvare …»` → con i due punti (`«Tocca a te: verificare …»`).
- Niente codici dei punti (DP-…) nei testi (`context`, titoli delle attività): il codice è in `code` o in `refCode`.
- Elenco = dettaglio: ogni punto che `GET /oversight` mostra si apre (`backend/test/list-detail.test.ts`).

**Cambi per il frontend** — *possibili rotture*: i confronti sui testi sopra. *Additivo*: `refCode`.

### sorv-0.3.4 (8 dicembre 2026) — T-201: chi verifica l'esito della verifica anticipata

1. **Solo chi governa.** L'esito della verifica anticipata (`dutyKind: 'early_verification'`) lo verifica, e vi si nomina come verificatore, solo chi governa: un CAIO attivo che non sia parte in causa, altrimenti un membro del vertice (che conta tra le decisioni di riserva). Mai la parte verificata: responsabile dell'impiego, responsabile dell'azione, chi ha progettato il punto o vi ha contribuito, chi tiene la sospensione, i revisori, chi ha verificato le quattro condizioni, chi ha fornito i dati dell'allarme. Compliance e Security non la verificano più (prima bastava il ruolo). Se c'è un nominato ammesso, verifica solo lui. Regole `SoD-VER-1/2/3`, dettagli in `docs/contratto-api-verifiche.md` V.21. Il database rifiuta lo stesso verificatore anche con un UPDATE diretto (trigger `actions_verifier_not_party`).
2. **Mai un vicolo cieco.** Se nessuno è ammesso, l'attività di verifica arriva senza assegnatario con `assigneeMissing` e la frase «Manca chi può farlo … Serve: …».

**Cambi per il frontend.** *Possibili rotture*: `POST /actions/:id/verify` sulla verifica anticipata da Compliance, Security o dal responsabile dell'impiego → **403 `SEGREGATION_OF_DUTIES`** (`SoD-VER-1` o `SoD-VER-2`; prima 200); nomina come verificatore di una di queste persone → 403 con `details.field: 'verifierId'`. Il pulsante «Verifica» va mostrato solo se `allowedActions` contiene `verify`. *Additivo*: `details.partyReason`, `details.deciders`.

### sorv-0.3.3 (8 dicembre 2026) — T-199, T-200 e residuo dell'approvazione

1. **Verifica anticipata (T-199).** L'azione nata dall'allarme ha `dutyKind: 'early_verification'` (scritto dal server, immutabile nel database); `originType` resta `oversight`. La vista del punto (`earlyVerification`), il controllo «c'è già una verifica anticipata aperta» (nessun doppione a un nuovo allarme) e la deduzione dei coinvolgimenti la riconoscono da lì, **non dal titolo**. Titolo, descrizione, responsabile e verificatore li modificano solo l'auditor che la conduce o chi governa (CAIO non parte verificata, altrimenti il vertice): il responsabile dell'impiego che prova a rinominarla riceve **403 `SEGREGATION_OF_DUTIES`** con `rule: 'SoD-AUD-10'` (`docs/contratto-api-verifiche.md` V.20). Il rinvio e il riesame li decide chi governa.
2. **Approvazione registrata (residuo).** Chiudere l'attività `oversight_approval` con `approve` o `approve_with_conditions` scrive, nella stessa transazione, una riga in sola aggiunta (`decision_point_approvals`) attraverso la funzione del database `record_point_approval`, che controlla da sola: l'attività è un'approvazione di quel punto, chiusa con quell'esito da chi la aveva in carico; chi approva è attivo, ha il ruolo ammesso (CAIO, Compliance o vertice; il vertice solo come approvatore di riserva), non ha progettato né verificato le condizioni di quella versione e non risponde dell'impiego. La `version` del punto avanza solo se esiste la riga per quella versione e quella persona. Nessun cambiamento nelle risposte delle rotte.
3. **Restituzione (T-200).** Oltre alla verifica delle condizioni, ai promemoria dei dati e all'allarme, tornano alla persona riattivata anche le attività di **identificazione** e **progettazione** del controllo umano, se risponde ancora dell'impiego e il sostituto non ci ha lavorato (atto su quell'attività o su quel punto). «Lavorata» si giudica per singola attività.

**Cambi per il frontend.** *Possibili rotture*: `PATCH /actions/:id` sulla verifica anticipata da chi non la conduce e non governa → 403 (prima 200); riconoscerla da `dutyKind`, non dal titolo. *Additivo*: `dutyKind` nelle azioni; più attività possono tornare alla riattivazione.

### sorv-0.3.2 (8 dicembre 2026) — punto unico, T-197 e residuo della versione

1. **Punto unico di decisione.** Le regole della sorveglianza su chi è escluso dall'esame delle quattro condizioni e dall'approvazione (SoD-OVS-1/2) e sul vertice come approvatore di riserva passano da `backend/src/domain/policy.ts`, come le assegnazioni (`userId` di `POST /decision-points/:id/assignments`, `suspensionHolderId` di `PUT /decision-points/:id/design`). Comportamento invariato. Il database aggiunge la rete `can_assign` su `oversight_assignments.user_id` e `decision_points.suspension_holder_id` (un auditor non vi può essere scritto, nemmeno con un UPDATE diretto).
2. **`AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE` spiegato.** `details` porta anche `membership: { addedById, addedByName, addedAt, acceptance } | null`, `lead`, `howToResolve`, `duty` (`docs/contratto-api-verifiche.md` V.19): chi ha messo la persona in squadra, quando, e come si scioglie il blocco.
3. **Restituzione alla riattivazione (T-197).** Un'attività del presidio tolta a chi è stato disattivato (verifica delle quattro condizioni, promemoria dei dati, allarme) torna alla persona riattivata se il sostituto non ci ha lavorato e la persona è ancora ammessa: per la verifica delle condizioni Compliance o Security non esclusi dalla segregazione del punto; per i dati il responsabile attuale dell'impiego; per l'allarme chi tiene oggi la sospensione. Le attività passate al CAIO per altri motivi restano a lui. Le approvazioni si ricalcolano come prima.
4. **Residuo: versione del punto.** La `version` avanza solo se, oltre al passaggio dal passo di approvazione ad «approvato», esiste un'**approvazione registrata**: un'attività `oversight_approval` di quel punto chiusa con `approve` o `approve_with_conditions` da chi risulta `approvedBy`, dopo l'ultima versione approvata, e `approvedBy` non è chi ha progettato. Due UPDATE a mano (prima il passo, poi la versione) sono rifiutati dal database.

**Cambi per il frontend.** Nessuna rottura di forma. *Possibili rotture*: nessuna nuova risposta di errore sulle rotte della sorveglianza (gli stessi 400/409 di sorv-0.3.1, con `details` più ricchi). *Additivo*: `details.membership`, `details.howToResolve`, `details.lead`, `details.duty` in `AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE`; un'attività può tornare a chi è riattivato (avviso `task.assigned`) e chi la teneva riceve `task.returned`.

### sorv-0.3.1 (8 dicembre 2026) — T-192, T-194, T-195 e residuo

1. **Chi verifica non riceve incarichi (T-192).** `POST /decision-points/:id/assignments` (`userId`) e `PUT /decision-points/:id/design` (`suspensionHolderId`, solo se cambia): un auditor → **400 `AUDITOR_NOT_ASSIGNABLE`** (`details: { field, userId, rule: 'SoD-AUD-6' }`); chi conduce o è nella squadra (non escluso) di una verifica aperta, sospesa o pianificata sull'impiego → **409 `AUDIT_TEAM_MEMBER_NOT_ASSIGNABLE`** (`details: { field, userId, engagementId, engagementCode, planned, rule: 'SoD-AUD-7' }`). Un incarico di revisore o la titolarità della sospensione **non** rendono più «coinvolta» una persona per le verifiche (contano solo i suoi atti: progettare, verificare le quattro condizioni, approvare, importare i dati; `docs/contratto-api-verifiche.md` V.18).
2. **«Manca chi può farlo» (T-194).** Un'attività della sorveglianza che, disattivata la persona, nessuno può prendere porta il fatto `{ label: 'Manca chi può farlo', value: '<nome> è disattivato. Serve: …', raw: 'assignee_inactive' }`; il `nextStep` del punto lo dice; alla riattivazione l'attività torna alla persona (`docs/contratto-api-auth.md`, auth-0.1.6).
3. **Approvazioni del vertice di riserva negli aggregati (T-195).** Nuova rotta **`GET /oversight/board-fallbacks`** (caio, compliance, security, auditor, board; altri 403) → `{ periodFrom, periodTo /* ultimi 12 mesi */, approvals /* tutte le approvazioni */, byBoard, caioDesigned, share /* caioDesigned/approvals, 0–1, null senza approvazioni */, sentence, cases: [{ versionId, decisionPointId, code, name, version, systemId, systemName, approvedAt, approvedByName, decisionAction, reason: 'caio_designed'|'caio_assessed'|'other', reasonLabel }] }`. Indicatore nuovo **`I-SOR-5`** in `GET /oversight` («Controlli approvati dal vertice perché il CAIO li ha progettati (12 mesi)»: `numerator` = `caioDesigned`, `denominator` = `approvals`, `value` in %). Riquadro `oversight` di `GET /dashboard`: campo nuovo `boardFallback: { caioDesigned, byBoard, approvals, share, periodFrom }`. Sono i dati del rapporto al vertice (non esiste una rotta di rapporto dedicata).
4. **Residuo: versione del punto.** La `version` di un punto decisionale cambia solo con l'approvazione (dal passo di approvazione ad «approvato», esattamente l'ultima versione approvata + 1): trigger del database. Lo stesso trigger rende a prova di valori vuoti anche il controllo del giro di progettazione (prima un punto senza passo corrente sfuggiva al controllo).

**Visibile al frontend.** *Possibili rotture*: i nuovi 400/409 sulle assegnazioni e sul titolare della sospensione; l'elenco `indicators` ha un quinto elemento (`I-SOR-5`); il riquadro `oversight` della dashboard ha un campo in più. *Additivo*: `GET /oversight/board-fallbacks`; fatto `assignee_inactive` con «Manca chi può farlo».

### sorv-0.3.0 (6 dicembre 2026) — T-190 e T-191

1. **Chi ha progettato non approva mai (T-190).** I contributori al progetto e chi ha verificato le quattro condizioni si contano su **tutti i giri** della versione in preparazione: il rimando alla progettazione non azzera più nessuno (`designerId` non si azzera; `designRound` resta come storia). Il giro avanza di uno **solo** con il rimando (dal passo di approvazione al passo di progettazione): lo controlla un trigger del database; i contributi restano in sola aggiunta. Sostituisce la regola del T-181 (sorv-0.2.3), che liberava il CAIO dopo un giro senza di lui.
2. **Il vertice approvatore di riserva.** Se nessun approvatore ordinario è ammesso, l'attività `oversight_approval` va al primo membro del vertice ammesso (non ha progettato né verificato), con un fatto `raw: 'board_fallback'` (`value`: «Il vertice, come approvatore di riserva: il CAIO (Nome) ha progettato questo controllo») e la nota «Approva il vertice perché …». `allowedActions` complete (approva, approva con condizioni, rimanda, non approvare). Voce `oversight.approver_board_fallback`. `nextStep` del punto: per il membro del vertice assegnatario `heading` «Tocca a te approvare il controllo umano, come vertice», `sentence` «Approva il vertice perché …», `primaryAction: { kind: 'open_decision', taskId }`; per gli altri `heading` «In attesa di Nome (vertice)», stessa frase, senza pulsante. Un membro del vertice che decide un'approvazione **non** di riserva → 403 `FORBIDDEN`.
3. **Riepilogo per decidere** — nuova rotta **`GET /decision-points/:id/approval-brief`**. Il vertice la apre solo quando è assegnatario dell'approvazione di riserva aperta del punto (altrimenti 403); gli altri ruoli come il dettaglio del punto. Risposta: `{ pointId, code, name, systemId, systemName, systemOwnerName, whereFormed, affects, effectType, reversibility, volumePerMonth, automatedWithoutReview, category, categoryLabel, categoryRationale, controlModel, controlModelLabel, tiers, doubleValidation, suspensionHolderName, technicalDisableAvailable, minReviewSeconds, minReviewSource, knownErrorRate, knownErrorSource, status, statusLabel, version, designRound /* giro corrente, da 1 */, reviewers: [{ userName, oversightRole, oversightRoleLabel }] /* incarichi attivi di persone attive */, assessment: Assessment | null /* come nel dettaglio, ma ogni condizione con evidenceDocumentId: null e hasEvidence */, contributors: { designers: [nome], assessors: [nome] }, approval: { taskId, assigneeName, dueDate, mode: 'ordinary'|'board'|'custodian', reason, sentence } | null, history: [{ occurredAt, actorName, action, summary }] /* solo voci oversight.*, senza motivazioni */ }`. Niente documenti, motivazioni o dati dell'impiego oltre a questi.
4. **Custode** (nessun membro del vertice ammesso): resta il CAIO con la sola azione «Rimanda alla progettazione» (`allowedActions: ['request_integration']`), **anche quando è responsabile dell'impiego** (anche A/D: il `nextStep` ora offre il pulsante, allineato a ciò che il server accetta). Testi nuovi: il rimando non libera chi ha progettato o verificato; serve una persona ammessa (un altro CAIO, Compliance per B/C, o un membro del vertice che non abbia toccato il controllo); appena c'è, l'approvazione passa a lei da sola.
5. **Persone disattivate (T-191).** Alla disattivazione (e ogni giorno; e alla riattivazione del presidio se era spento) gli incarichi di revisione della persona si **chiudono** (`validUntil` = oggi, o l'inizio se futuro; voce `oversight.assignment_ended` con `reason: 'user_disabled'`); le attività della sorveglianza che aveva passano al CAIO (descrizione, progettazione, dati, allarme) o a un nuovo verificatore (quattro condizioni); l'approvazione si ricalcola. Finché il ricalcolo non è passato un incarico di persona disattivata **non conta** (il punto non è operante). Campi nuovi: `PointDetail.reviewerWarnings: string[]` (es. «Manca un revisore attivo: il controllo non conta come operante finché non ne incarichi un altro.»); `assignments[].userActive: boolean`. La **riattivazione** della persona non restituisce nulla: incarichi chiusi e attività riassegnate restano dove sono.

**Visibile al frontend.** *Additivo*: rotta `GET /decision-points/:id/approval-brief`; fatto `raw: 'board_fallback'` nelle attività; `reviewerWarnings`, `assignments[].userActive`; il vertice riceve attività `oversight_approval` in `/tasks?filter=todo` (prima mai). *Cambia comportamento* (possibile rottura): l'approvazione che prima andava al CAIO custode o al CAIO dopo il rimando ora va al **vertice** quando un membro del vertice è ammesso; il rimando non libera più il CAIO (la nota «nuovo giro… potrai approvare» non esiste più); il custode responsabile dell'impiego A/D ora ha il pulsante di rimando. `GET /decision-points/:id` per il vertice resta 403.

### sorv-0.2.3 (5 dicembre 2026) — T-181 e osservazioni della revisione

Migrazione `0022_assurance_t183_t188.sql` (colonne `decision_points.design_round`, `oversight_contributions.design_round`).

1. **Uscita dal ciclo del custode (T-181).** Regola: il rimando alla progettazione deciso dal **custode** (attività con `raw: 'approver_missing'`) apre un **nuovo giro di progettazione** (`designRound` + 1) e azzera il progettista; per la separazione dei compiti (SoD-OVS-1/2) contano solo i contributi del giro corrente. Se progetto e verifica delle quattro condizioni li rifanno altre persone, all'arrivo in approvazione l'attività va alla persona ammessa — anche al CAIO che aveva progettato nel giro precedente — che può approvare. Se il CAIO contribuisce di nuovo resta escluso (lo dice la nota). Il rimando di un approvatore ammesso (non custode) **non** cambia giro. Se il custode è anche **responsabile dell'impiego** il rimando non basta: l'uscita è aggiungere un altro CAIO (o Compliance per B/C) o affidare l'impiego a un altro responsabile; in quel caso, per le categorie A/D, il `nextStep` non offre il pulsante di rimando. Il giro non torna mai indietro (trigger). Voce `oversight.returned_to_design` con `before/after.designRound`. Testi aggiornati: `note` dell'attività custodita e `nextStep.sentence` dicono l'uscita reale («Rimanda alla progettazione: si apre un nuovo giro e, se progetto e verifica li rifanno altre persone senza di te, l'approvazione tornerà a te e potrai approvare. Oppure aggiungi un altro CAIO.»).
2. **Quote dei caricamenti** (`POST /oversight/documents`): contate sotto un lock consultivo del tenant, così caricamenti in parallelo non superano il tetto (stesso schema di T-187 nelle Verifiche).
3. **Persone disattivate**: `POST /users/:id/disable` rende la persona non attiva e ricalcola subito gli approvatori (`recomputeApprovers`, già quotidiano dal T-180): un'approvazione assegnata a chi è stato disattivato passa a una persona ammessa o al custode.

Visibile al frontend: solo i testi (`note`, `nextStep.sentence`) e, per il custode che è anche responsabile di un punto A/D, `primaryAction: null`. Nessun campo nuovo nelle viste.

### sorv-0.2.2 (5 dicembre 2026) — T-180, residui della verifica, testi, collegamento con le verifiche

Cambiamenti visibili al frontend:

1. **Approvazione senza persona ammessa (T-180).** Se nessuno può approvare (SoD-OVS-2 esclude tutti i CAIO/board ammessi), l'attività `oversight_approval` **non resta senza assegnatario**: la custodisce il primo CAIO attivo. La vede tra le sue attività con `allowedActions: ['request_integration']` (solo «Rimanda alla progettazione»), `note` che inizia con «Manca chi approva», un fatto con `raw: 'approver_missing'`. Approvare o respingere → 403 `SEGREGATION_OF_DUTIES` `rule: 'SoD-OVS-2'`. `nextStep` del punto per il CAIO: `heading` «Manca chi approva questo controllo», frase che dice di aggiungere un altro CAIO o rimandare, `primaryAction: { kind: 'open_decision', taskId }`; per gli altri «Manca chi approva», senza pulsante. Voci di registro `oversight.approver_missing` e, quando arriva una persona ammessa, `oversight.approver_assigned`.
2. **Nuova rotta `POST /decision-points/:id/recompute-approver`** (solo CAIO; corpo `{}` chiuso) → `{ changed: boolean, decisionPoint }`; 409 `POINT_LOCKED` se il punto non è in approvazione. Lo stesso ricalcolo lo fa da solo il giro delle scadenze (idempotente): con un nuovo CAIO o un cambio di ruolo l'attività passa alla persona ammessa, stessa ID.
3. **Dati dello stesso mese**: al più **5 versioni** per punto e mese; la sesta → **409 `METRICS_VERSION_LIMIT`** (vale anche per le righe del CSV, che finiscono in `rejected` con il motivo).
4. **SoD-7 anche nel database** (migrazione `0020_oversight_t180.sql`): un trigger rifiuta lo stesso revisore come primo e secondo nello stesso punto e periodo, anche con scritture dirette. Le risposte della rotta non cambiano (400 `SAME_PERSON_DOUBLE_VALIDATION`).
5. **Elisione davanti alle date** in tutte le risposte (non solo questo presidio): «il 1 marzo» → «l’1 marzo», «dal 8» → «dall’8», «al 11» → «all’11». Il testo libero scritto dalle persone (motivazioni, descrizioni, nomi, conclusioni…) resta com'è stato scritto.
6. **`nextStep.dueDate`** è valorizzata ogni volta che la frase del prossimo passo cita una scadenza («entro il …»).
7. **Collegamento con «Verifiche indipendenti»** (solo con quel presidio attivo; campi additivi):
   - `earlyVerification.engagementId` è la verifica avviata dalla verifica anticipata; il `nextStep` della verifica anticipata diventa `primaryAction.kind: 'open_engagement'` con `engagementId` quando la verifica esiste; lo stesso nei `todo`;
   - nuovo campo del punto **`effectiveness: { checkedAt, outcome: 'effective'|'effective_with_findings'|'not_effective', engagementId } | null`**, scritto dal rapporto di una verifica di effettività; con `not_effective` un punto approvato passa a `needs_review`; voce di registro `oversight.effectiveness_verified` sul punto;
   - indicatore e componente `human_oversight` dello score: `provenance: 'independently_verified'` quando ogni punto non ritirato ha un esito positivo (efficace, anche con rilievi) negli ultimi 365 giorni; `lastCheck` = il controllo più recente. Altrimenti `self_declared` come prima.

Configurazione (non visibile al frontend): in produzione `AUTH_LOCK_MAX_SECONDS` e `AUTH_FAILURE_WINDOW_SECONDS` hanno un tetto di 24 ore; `sslmode=disable` verso un database non locale fa rifiutare l'avvio.

### sorv-0.2.1 (5 dicembre 2026) — correzioni della verifica di sicurezza

Cambiamenti visibili al frontend (tutti piccoli; nessun campo esistente cambia significato):

1. **Attivazione con seconda approvazione** (S.1): `PATCH /modules/oversight {active:true}` → **202** con `pendingChange.active: true` (prima 200 immediato); campo additivo `activationRequiresSecondApproval` in `GET /modules`; l'attività di conferma è la stessa `module_change` («Confermare l'attivazione del presidio …»). Nuova voce di registro `module.activation_requested`.
2. **Policy interna leggibile**: nuova `GET /settings/oversight/internal-policy`; blocco `internalPolicy` in `GET /oversight` (null per chi non può leggerla); `permissions.canEditInternalPolicy` in `GET /oversight`; la `PUT` risponde con la vista completa (campi in più). **403 `REAUTH_REQUIRED`** sulla `PUT` con sessione vera non recente.
3. **Incarichi** (T-175): `PATCH /oversight-assignments/:id` solo per chiudere o anticipare la fine: 400 `ASSIGNMENT_CLOSED`, 400 `ASSIGNMENT_END_NOT_EXTENDABLE`, 400 `VALIDATION_ERROR` (`field: validUntil`) per fine nel passato (anche in `POST …/assignments`). Il registro dice «Fine fissata dell'assegnazione …» quando la fine è futura.
4. **Dati mensili** (T-176): 400 `VALIDATION_ERROR` `field: period` per mesi oltre 24 mesi chiusi indietro o precedenti all'entrata in esercizio dell'impiego.
5. **CSV** (T-177): con righe ripetute per punto e mese, `imported: 0` e tutte le righe in `rejected` con il motivo (risposta 200 come prima).
6. **Documenti**: 429 `UPLOAD_QUOTA_EXCEEDED` oltre la quota.
7. **Separazione dei compiti** (T-174): contributori multipli; `permissions.canAssess` falso per chiunque abbia salvato il progetto della versione; l'approvazione può restare senza assegnatario se nessuno è ammesso.
8. **Registri** (T-178): meno voci per chi non vede il presidio; pagine con possibili «buchi».
9. **Prossimo passo** quando il passo è di un altro: solo «In attesa di …» con la frase che spiega che si può correggere (S.4).

Migrazione `0019_oversight_t174_t175.sql`: tabella `oversight_contributions` (sola aggiunta, RLS) con i progettisti già registrati e le verifiche esistenti; un incarico non si riapre né si allunga nemmeno dal database.

