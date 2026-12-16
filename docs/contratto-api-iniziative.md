# Contratto API — «Iniziative e valore» (costi e benefici) — versione finale **ini-0.1.2** (bozza iniziale ini-0.1.0; §15, §16)

> **ini-0.1.2 (11 dicembre 2026, giro 21 T-220; migrazione `0051`).** Chi **modifica** un beneficio dichiarato da
> un'altra persona entra in `initiative_benefits.edited_by` (cresce soltanto) ed è **parte in causa** dell'iniziativa
> (`partyReason: 'ha modificato il beneficio'` / `'ha modificato un beneficio dell’iniziativa'`): non rileva il valore
> di partenza (SoD-INI-2), non misura (SoD-INI-3), non approva (SoD-INI-1/4) → `403 SEGREGATION_OF_DUTIES`. Un valore
> di partenza già rilevato **non si sovrascrive**: `POST …/benefits/:id/baseline` → `409 BASELINE_ALREADY_RECORDED`
> (controllo dopo i permessi; il valore si azzera solo cambiando che cosa si misura, poi lo rileva un'altra persona).

10 dicembre 2026 · MVP 3, terza fase · si aggiunge a `contratto-api.md` (0.10.2) e `contratto-api-mvp3.md` (mvp3-0.4.1),
che non cambiano. Progetto di partenza: `docs/analisi/10-mvp3/05-iniziative-costi-benefici.md` (qui ridotto alla
versione minima utile). Migrazione riservata: **`0045_initiatives.sql`**. Codice previsto: `backend/src/value/`.

Convenzioni identiche agli altri contratti: prefisso `/api/v1`; JSON camelCase; errori `{ error: { code, message,
details } }`; date `YYYY-MM-DD`, istanti ISO 8601 UTC; corpi a **schema chiuso** (campo non previsto → 400
`VALIDATION_ERROR` con `details.field`; campo calcolato dal server nel corpo → 400 con `details.serverOwned: true`);
`rationale` 10–5.000 caratteri dopo il trim; permessi calcolati sul server e restituiti in `permissions` (assente = no);
un solo `nextStep.primaryAction` per vista; oggetto di un'altra organizzazione o id malformato → 404 identico a
«inesistente»; ogni rifiuto per separazione dei compiti → 403 `SEGREGATION_OF_DUTIES` con `details.rule` e
`details.partyReason`, **registrato** nel registro eventi; importi in euro con due decimali, mai negativi.

---

## 1. Scopo in tre righe, e che cosa NON fa

1. Per ogni iniziativa AI tiene insieme **perché** la si fa (obiettivo, che cosa si farebbe senza AI), **quanto costa
   davvero** per tutta la vita (otto voci sempre presenti) e **che cosa ha reso** al netto di ciò che sarebbe successo comunque.
2. Fissa («congela») obiettivo, valore di partenza e metodo **al momento dell'approvazione**: dopo, non si riscrivono.
3. Alla data della misura chiede a una persona **diversa da chi ha proposto** di misurare, e a una terza di decidere
   l'esito: proseguire, correggere, ridimensionare, fermare.

**Non fa:** contabilità (riceve importi, non li calcola); valutazioni finanziarie avanzate (valore attuale, tassi);
misure per persona (mai produttività individuale); piano formale del portafoglio con varianti; non entra nel punteggio
di governo (misura il valore, non la conformità); non ferma né ritira da sola un impiego.

## 2. Versione minima e «dopo»

| Nella versione minima (ini-0.1.0) | Dopo |
|---|---|
| Iniziativa con obiettivo, processo, impieghi collegati, «che cosa faremmo senza AI» | Alternative strutturate (≥ 2 opzioni con costi), fattibilità per dati e organizzazione |
| Otto voci di costo pianificate e sostenute, voce a zero motivata, tempo interno valorizzato, costo di uscita | Scenari prudente/atteso/forte crescita, sensibilità, caso completo sopra soglia |
| Costo della capacità (costi comuni) esposto **a parte**, mai ripartito | Distinzione discrezionale/incomprimibile |
| 1 beneficio principale + fino a 2 secondari, valore di partenza rilevato da un'altra persona | Fattori concomitanti, gruppo di confronto strutturato, variante «differenza nelle differenze» |
| **Una** decisione di approvazione (in light e in enterprise), con rinvio contato | Cinque punti di decisione (ammissibilità, investimento, prova, rilascio, riesame) |
| Pacchetto di misura congelato con impronta (hash) | Revisione del pacchetto con decisione della funzione che approvò e marca «dopo il dato» |
| Misura alla data fissata, effetto attribuibile calcolato dal server | Importazione delle misure da altri sistemi (vedi `contratto-api-collegamenti.md`, «dopo») |
| Riesame con domanda «la rifaremmo?» e quattro esiti | Diagnosi dello scostamento a quadrante, eventi che riaprono il riesame (volumi, costi, modifica dell'impiego) |
| Sezione 10 del report al vertice alimentata | Prospetto di portafoglio con mediana e distribuzione dei ritorni |
| Proposte di iniziativa dai dati che il Wizard e il registro già hanno | Adozione nel processo («usato in sostituzione» osservato), processi centrali |

## 3. Presidio, attivazione, menu

- Chiave del presidio: **`value`** (già usata dalla scheda di rilevazione `benefit_measurement_on_staff`), etichetta
  «Iniziative e valore», `governance: false`. Funzione dichiarata in `GET /modules` → `features: ["initiatives"]`.
  Senza la funzione il frontend nasconde la voce e la pagina aperta a mano dice «In arrivo».
- Presidio spento → tutte le rotte di questo documento **409 `MODULE_INACTIVE`** `details: { module: 'value' }`; la
  sezione 10 del report al vertice resta «Non ancora misurato» (mai zero).
- Menu: gruppo **«Governo dell'AI»**, subito dopo «Impieghi AI»: **«Iniziative e valore»** → `/iniziative`, icona
  `coins`, `module: 'value'`, `feature: 'initiatives'`, visibile a tutti i ruoli (ognuno vede ciò che il server gli manda).

## 4. Ruoli: chi vede e chi fa (deciso sul server)

| Ruolo | Vede | Può fare |
|---|---|---|
| caio | tutte le iniziative, costi riga per riga, costo della capacità | proporre; scrivere costi e benefici delle iniziative in preparazione; rilevare il valore di partenza e misurare **le iniziative che non ha proposto né istruito**; decidere l'approvazione e il riesame se non è parte; impostazioni del presidio |
| compliance | come caio | proporre; rilevare il valore di partenza e misurare (non sulle proprie); decide se il punto unico la sceglie |
| procurement | come caio | proporre; costi pianificati e **sostenuti**; costo della capacità; rilevare e misurare (non sulle proprie) |
| system_owner | solo le iniziative collegate ai propri impieghi o proposte da sé; costi per voce (totali) | proporre; scrivere costi e benefici delle **proprie** proposte in preparazione. **È parte in causa** delle iniziative sui suoi impieghi: non rileva, non misura, non decide |
| security, hr | solo le iniziative proposte da sé | proporre; scrivere le proprie in preparazione |
| auditor | tutte, in lettura | nessuna scrittura |
| board | quadro sintetico (titoli, stati, tre numeri) e le iniziative di cui deve decidere | decidere approvazione e riesame quando il punto unico lo sceglie (enterprise, o riserva) |

Le parti in causa si estendono sempre con le **origini** degli account (`origins.ts`, 12 mesi, a catena): chi ha creato,
invitato o nominato una parte in causa conta come lei.

## 5. Separazione dei compiti

| Codice | Regola | Dove si applica | Errore |
|---|---|---|---|
| **SoD-INI-1** | Chi ha proposto l'iniziativa, chi ne ha scritto costi pianificati o benefici e i responsabili degli impieghi collegati **non approvano** | scelta di chi decide (`pickDecider`, `parties`) e `POST /initiatives/:id/decision` | 403 |
| **SoD-INI-2** | Chi ha proposto, chi ha dichiarato quel beneficio e i responsabili degli impieghi collegati **non rilevano il valore di partenza** | `POST …/benefits/:bid/baseline` | 403 |
| **SoD-INI-3** | Le stesse persone di SoD-INI-2 **non registrano misure** | `POST …/benefits/:bid/measurements` | 403 |
| **SoD-INI-4** | Chi ha registrato una misura del periodo, più le persone di SoD-INI-1, **non decide l'esito del riesame** | scelta di chi decide e `POST /initiatives/:id/review` | 403 |
| **SoD-INI-5** | Chi ha scritto un costo non ne scrive la **rettifica** al ribasso; la rettifica al ribasso di un costo sostenuto la fa un'altra persona (caio o procurement) | `POST /initiatives/:id/costs` con `correctsId` | 403 |

Messaggi (esempi, testo pronto in `error.message`): «Hai proposto tu questa iniziativa: il valore di partenza lo rileva
un'altra persona, così il confronto resta credibile.» · «Sei responsabile di Analisi Documenti, collegato a questa
iniziativa: l'esito del riesame lo decide un'altra persona.»

## 6. Modello dei dati (migrazione `0045_initiatives.sql`)

Ogni tabella ha `tenant_id uuid not null` con Row-Level Security come le altre; ogni riferimento è risolto nel tenant
(chiave esterna composta `(tenant_id, id)`); utente applicativo con soli `INSERT, SELECT` dove la tabella è «in sola aggiunta».

### 6.1 `initiatives`
| Colonna | Tipo | Vincoli e note |
|---|---|---|
| id | uuid pk | |
| code | text | `INI-AAAA-NN`, unico per tenant, assegnato dal server |
| title | text | 3–120 |
| objective_text | text | 10–500 («A che cosa serve per l'organizzazione») |
| process_name | text | 2–120 (processo che cambia) |
| without_ai | text | 10–500 («Che cosa faremmo senza AI») — obbligatorio all'invio |
| origin | enum `planned`,`wizard`,`shadow_ai`,`registry` | |
| origin_ref | uuid null | sessione del Wizard, caso di uso non autorizzato o impiego: risolto nel tenant, altrimenti 400 |
| horizon_years | smallint | 1–5, predefinito da `value_settings` |
| status | enum `draft`,`awaiting_decision`,`approved`,`in_review`,`stopped`,`rejected` | |
| defer_count | smallint | rinvii **consecutivi** (si azzera con approvazione o rigetto) |
| package_hash | text null | SHA-256 del pacchetto congelato |
| package_frozen_at | timestamptz null | |
| next_measure_on | date null | copia della prima data di misura, poi quella fissata dal riesame |
| proposed_by | uuid → users | **colonna persona**, `SESSION` |
| version | int | per le scritture concorrenti (409 `INITIATIVE_STATE_CHANGED`) |
| created_at, updated_at | timestamptz | |

Trigger: con `package_frozen_at` valorizzato rifiuta UPDATE di `objective_text`, `without_ai`, `horizon_years`,
`process_name` (errore mappato su 409 `FROZEN_AFTER_APPROVAL`).

### 6.2 `initiative_systems`
`(tenant_id, initiative_id, system_id)` chiave primaria. Impiego in stato `retired` → 400. Bloccata dopo il congelamento.

### 6.3 `initiative_costs` (sola aggiunta)
| Colonna | Tipo | Vincoli |
|---|---|---|
| id | uuid | |
| scope | enum `initiative`,`capacity` | `capacity` = costo della capacità, `initiative_id` null |
| initiative_id | uuid null | obbligatorio se `scope = initiative` |
| category | enum | `compute`, `licences_services`, `data`, `people_consulting`, `integration`, `operations`, `decommissioning`, `compliance` (otto voci fisse) |
| nature | enum `one_off`,`recurring` | |
| kind | enum `planned`,`actual` | una riga `actual` non sostituisce mai la `planned`: si confrontano |
| period | text | `AAAA` oppure `AAAA-Qn` |
| amount_eur | numeric(14,2) | ≥ 0; calcolato dal server se `internal_days` |
| internal_days | numeric(7,2) null | tempo interno: importo = giorni × tariffa |
| rate_eur | numeric(10,2) null | tariffa usata, copiata da `value_settings` al momento |
| is_estimate | bool | |
| after_retirement | bool | costo che continua dopo lo spegnimento (es. conservazione dei registri) |
| source | enum `estimate`,`contract`,`internal_time`,`exit_plan`,`import` | |
| note | text null | ≤ 300 |
| corrects_id | uuid null | rettifica di una riga precedente (che smette di contare); `rationale` obbligatoria |
| rationale | text null | obbligatoria con `corrects_id` |
| entered_by | uuid → users | **colonna persona**, `SESSION` |
| created_at | timestamptz | |

Vincoli: righe `planned` con `scope = initiative` solo se l'iniziativa è `draft` (trigger). Nessun UPDATE/DELETE.

### 6.4 `initiative_zero_reasons`
`(initiative_id, category)` unico; `reason` 10–300; `entered_by` (**colonna persona**, `SESSION`). Modificabile solo in
`draft`. Una voce senza righe pianificate e senza motivo blocca l'invio.

### 6.5 `initiative_benefits`
| Colonna | Tipo | Vincoli |
|---|---|---|
| id, initiative_id | uuid | massimo 3 per iniziativa, esattamente 1 `is_primary` all'invio |
| family | enum `operational`,`economic`,`qualitative` | |
| metric | text 3–120 | es. «Tempo medio di lavorazione di una pratica» |
| unit | text 1–20 | es. «minuti» |
| definition | text 10–500 | come si misura, da quale fonte |
| direction | enum `decrease`,`increase` | che cosa vuol dire «meglio» |
| target_value | numeric | obiettivo (valore assoluto atteso) |
| comparison_method | enum `control_group`,`adjusted_periods`,`expert_estimate` | `expert_estimate` marca il beneficio come **stima** ovunque |
| comparison_note | text null ≤ 500 | con che cosa si confronta (es. «ufficio non ancora coinvolto») |
| first_measure_on | date | ≥ data di approvazione prevista + `min_months_before_measure` (controllato all'invio e all'approvazione) |
| measured_on_staff | bool | vero se la misura riguarda il lavoro delle persone (tempi, carichi) |
| realising_decision | text null | per `economic`: quale decisione organizzativa trasforma il beneficio in risparmio |
| baseline_value | numeric null | |
| baseline_period | text null | |
| baseline_source | text null ≤ 200 | |
| baseline_recorded_by | uuid null → users | **colonna persona**, `SESSION` + SoD-INI-2 |
| baseline_recorded_at | timestamptz null | |
| declared_by | uuid → users | **colonna persona**, `SESSION` |
| is_primary | bool | |

Trigger: dopo il congelamento rifiuta ogni UPDATE (409 `FROZEN_AFTER_APPROVAL`).

### 6.6 `benefit_measurements` (sola aggiunta)
| Colonna | Tipo | Vincoli |
|---|---|---|
| id, benefit_id | uuid | |
| period | text | `AAAA-Qn` o `AAAA-MM` |
| measured_on | date | ≥ `first_measure_on` della fase corrente |
| observed_value | numeric | valore osservato dove si usa l'AI |
| comparison_value | numeric | valore di confronto (ciò che sarebbe successo comunque) |
| attributable_effect | numeric | **colonna generata**: `comparison_value − observed_value` se `decrease`, altrimenti `observed_value − comparison_value` |
| provenance | enum `fact`,`estimate` | `estimate` sempre etichettato, mai sommato a fatti senza etichetta |
| uncertainty_low, uncertainty_high | numeric null | |
| aggregation | enum `organisation`,`org_unit`,`process` | **mai** `person` (vincolo `check`) |
| eligible_cases, treated_cases | int null | per dire quanta parte del lavoro passa dal sistema |
| source | text 3–200 | |
| recorded_by | uuid → users | **colonna persona**, `SESSION` + SoD-INI-3 |
| created_at | timestamptz | |

### 6.7 `initiative_decisions` (sola aggiunta)
`id`, `initiative_id`, `kind` (`approval`,`review`), `outcome` (`approve`,`defer`,`reject`,`continue`,`correct`,
`downsize`,`stop`), `prospective_answer` (`yes`,`yes_smaller`,`no`, solo `review`), `missing_element` e `defer_until`
(solo `defer`), `stop_plan` jsonb (solo `stop`), `rationale`, `package_hash`, `task_id`, `decided_by` (**colonna
persona**, `decision`: regola SoD-INI-1/SoD-INI-4 dal punto unico), `decided_at`.

### 6.8 `value_settings` (una riga per tenant)
`internal_day_rate_eur` (predefinito 400), `horizon_years` (3), `min_months_before_measure` (3, minimo 1),
`benefit_tolerance_pct` (10, massimo 30), `version`, `updated_by` (**colonna persona**, `SESSION`). Solo **in senso più
severo** nella versione minima: tariffa più alta, mesi minimi più alti, tolleranza più bassa. Il contrario → 409
`VALUE_SETTINGS_LOOSENING` («Abbassare questa soglia renderebbe i risultati più facili: nella versione attuale non si
può»). Ogni riga di tempo interno conserva la tariffa usata (`rate_eur`): cambiare la tariffa non riscrive il passato.

### 6.9 Registri da aggiornare
- `person-fields.ts`, `COLUMN_PERSON_FIELDS`: `initiatives.proposed_by`, `initiative_costs.entered_by`,
  `initiative_zero_reasons.entered_by`, `initiative_benefits.declared_by`, `initiative_benefits.baseline_recorded_by`,
  `benefit_measurements.recorded_by`, `value_settings.updated_by` → `attribution` / `RULES.SESSION`;
  `initiative_decisions.decided_by` → `decision` con regola «SoD-INI-1/4: decide chi il punto unico ammette».
  **Nessun corpo di rotta contiene campi persona** (nessun `…UserId`): le persone le sceglie il server.
- `NON_PERSON_ID_FIELDS`: `initiativeId`, `benefitId`, `correctsId`, `systemIds` (già), `originRef` (già).

## 7. Stati e passaggi

```
draft ──submit (gate)──► awaiting_decision ──approve──► approved ──(data della misura: attività al misuratore)──►
  ▲                          │  │                          misure registrate per tutti i benefici dovuti
  └──────── defer ───────────┘  └── reject ──► rejected        │
                                                               ▼
                       approved ◄── continue / correct / downsize ── in_review ── stop ──► stopped
```
- `defer` (rinvio): torna `draft` con l'elemento mancante e la data; `defer_count + 1`. Al **secondo rinvio consecutivo**
  la decisione successiva va al livello superiore (vertice se esiste un utente `board` non parte, altrimenti resta al
  CAIO con il segnale «rinviata due volte» in pagina e nel report al vertice).
- `correct` e `downsize`: richiedono `nextMeasureOn` (≥ oggi + 1 mese) e una frase su che cosa cambia; il pacchetto
  **non** cambia. `continue`: `nextMeasureOn` facoltativa (predefinita +12 mesi).
- `stop`: richiede `stopPlan`; **non ritira gli impieghi** (atto separato e umano): crea un avviso ai responsabili
  «Valuta il ritiro di …» e la riga nel report al vertice.

## 8. Rotte

### 8.1 Lettura

**`GET /initiatives`** (tutti; contenuto per ruolo) →
```json
{ "status": { "headline": "1 iniziativa aspetta la tua decisione; 1 è sotto l'obiettivo.", "actor": "caio",
              "nextAction": { "label": "Apri la decisione", "href": "/iniziative/…#decisione" } | null },
  "todo": [{ "kind": "decide_approval|decide_review|record_baseline|record_measure|complete_draft", "initiativeId": "…",
             "heading": "Decidi se approvare INI-2026-02", "sentence": "…", "why": "Tocca a te perché …",
             "actionLabel": "Apri la decisione", "dueDate": "2026-12-20", "taskId": "…" | null }],
  "items": [InitiativeRow],
  "numbers": {
    "benefitsOnTarget": { "numerator": 1, "denominator": 2, "note": "Contano le misure scadute; una misura mai registrata conta come non raggiunta." },
    "costVsPlanned": { "actualEur": 41280.00, "plannedEur": 43000.00, "pct": 96, "period": "fino al 2026-Q3" },
    "awaitingDecision": 1 },
  "capacityCost": { "year": 2026, "amountEur": 38000.00, "note": "Costi comuni (piattaforma, tempo di chi governa): non ripartiti sulle iniziative." } | null,
  "permissions": { "canPropose": true, "canEditSettings": true }, "visibility": "full" | "own" | "summary" }
```
`InitiativeRow` = `{ id, code, title, status, statusLabel, sentence, systems: [{ id, name, shortName }],
benefitSummary: { metric, baseline, target, lastEffect, unit, provenanceLabel } | null, costs: { plannedHorizonEur,
actualToDateEur } | null, signals: string[], whatHappensNext, myTurn: boolean, waitingFor: { name, roleLabel } | null }`.
Board: `items` senza `costs` riga per riga; `visibility: "summary"`. Ordine fisso: prima le mie, poi per stato, poi per
codice. Parametri: `status`, `systemId`; ogni parametro di ordinamento → 400.

**`GET /initiatives/suggestions`** (chi può proporre) → spunti dai dati già presenti, **niente da riscrivere**:
```json
[{ "source": { "type": "wizard_session|registry_system|shadow_case", "id": "…", "label": "Nuovo progetto «Sintesi delle riunioni commerciali» (Wizard, 3 dicembre)" },
   "prefill": { "title": "…", "objectiveText": "…" | null, "processName": "…", "systemIds": ["…"], "origin": "wizard" },
   "hints": [{ "category": "licences_services", "text": "Fornitore indicato nel Wizard: ricorda il canone." },
             { "category": "decommissioning", "text": "Piano d'uscita del fornitore: costo stimato 6.000 €.", "amountEur": 6000.00, "source": "exit_plan" }],
   "workplaceNotice": "Il sistema è usato sul lavoro delle persone: se misuri tempi o carichi, serve la scheda di rilevazione." | null }]
```
Fonti: sessioni del Wizard inviate (`purpose`, `process`, nome dell'impiego), impieghi in `draft`/`pilot`/`onboarding`
senza iniziativa, casi di uso non autorizzato con esito che apre un progetto. `processName` dal campo `process`
dell'impiego; `workplaceNotice` se il profilo dell'impiego ha `usedInWorkplace` o `affectsWorkOrganisation` veri. Gli
importi suggeriti vengono **solo** da dati registrati (piano d'uscita del fornitore), con la fonte.

**`GET /initiatives/:id`** → scheda: tutti i campi di §6 visibili al ruolo, più `package: { frozenAt, hash, decidedBy,
items: [{ label, value }] } | null`, `costs: { byCategory: [{ category, label, plannedEur, actualEur, zeroReason,
afterRetirementEur }], rows: CostRow[] /* non al board */, internalTimeNote }`, `benefits: [BenefitView]`,
`decisions: [...]`, `checks: [{ key, label, satisfied, detail }]` (solo in `draft`: lista «che cosa serve per
inviare»), `nextStep`, `whatHappensNext`, `history`, `permissions: { canEdit, canSubmit, canRecordBaseline:
{ [benefitId]: boolean }, canRecordMeasure: {…}, canDecide, canReview, canAddActualCost }`.
`BenefitView` aggiunge `measurements[]` con `attributableEffect`, `pctOfTarget`, `provenanceLabel` («fatto» / «stima»)
e `status` (`not_due`,`due`,`on_target`,`below_target`,`not_measured`).

**`GET /value/board-summary`** (usata dal generatore del report al vertice, sezione 10; ruoli del report) → `items:
ReportItem[]` (forma di `contratto-api-report.md` R.3) con: benefici raggiunti sul totale delle misure scadute, per
famiglia; risparmi realizzati sul promesso (economici: 0 € finché manca la decisione organizzativa, con la frase);
costo sostenuto sul previsto; iniziative fermate (contano sempre); costo della capacità a parte; iniziative rinviate due
volte. Ogni riga con `nature` `fact` o `estimate`.

### 8.2 Scritture

| Rotta | Corpo | Chi | Risposta | Errori |
|---|---|---|---|---|
| `POST /initiatives` | `{ title, objectiveText, processName, origin, originRef?, systemIds[], horizonYears?, fromSuggestion?: { type, id } }` | caio, compliance, procurement, system_owner (impieghi propri), security, hr | 201 `Initiative` (`draft`) | 400 impiego di altro tenant o ritirato; 400 `originRef` non valido; 403 owner su impiego altrui |
| `PATCH /initiatives/:id` | `{ title?, objectiveText?, withoutAi?, processName?, systemIds?, horizonYears?, version }` | chi ha proposto, caio | 200 | 409 `FROZEN_AFTER_APPROVAL`; 409 `INITIATIVE_STATE_CHANGED` |
| `POST /initiatives/:id/costs` | `{ category, nature, kind, period, amountEur? \| internalDays?, isEstimate, afterRetirement, source, note?, correctsId?, rationale? }` | `planned`: chi ha proposto, caio, compliance, procurement (in `draft`); `actual`: caio, procurement, compliance | 201 `CostRow` | 400 voce fuori elenco, importo negativo, entrambi o nessuno tra `amountEur`/`internalDays`; 409 `FROZEN_AFTER_APPROVAL` su `planned` dopo l'approvazione; 403 SoD-INI-5; 409 `COST_CORRECTION_INVALID` (rettifica di una riga già rettificata o di altra iniziativa) |
| `PUT /initiatives/:id/zero-reasons/:category` | `{ reason }` | come `planned` | 200 | 409 `FROZEN_AFTER_APPROVAL` |
| `POST /value/capacity-costs` | come i costi, senza iniziativa | caio, procurement | 201 | come sopra |
| `POST /initiatives/:id/benefits` | `{ family, metric, unit, definition, direction, targetValue, comparisonMethod, comparisonNote?, firstMeasureOn, measuredOnStaff, realisingDecision?, isPrimary }` | chi ha proposto, caio, compliance (in `draft`) | 201 | 409 `BENEFIT_LIMIT` (più di 3); 400 `realisingDecision` mancante per `economic`; 400 metrica di sola attività tecnica (`metric` che parla solo di accessi o chiamate: elenco chiuso di parole, messaggio «Accessi e chiamate non sono un beneficio: indica che cosa migliora nel lavoro») |
| `PATCH /initiatives/:id/benefits/:bid` | stessi campi, parziali | come sopra | 200 | 409 `FROZEN_AFTER_APPROVAL` |
| `POST /initiatives/:id/benefits/:bid/baseline` | `{ value, period, source }` | caio, compliance, procurement **non parti** (SoD-INI-2), in `draft` | 200 `BenefitView` | 403 SoD-INI-2; 409 `FROZEN_AFTER_APPROVAL`; 409 `WORKER_DATA_COLLECTION_MISSING` se `measuredOnStaff` e manca la scheda `benefit_measurement_on_staff` attiva |
| `POST /initiatives/:id/submit` | `{ version }` | chi ha proposto, caio | **202** `{ status: "awaiting_decision", taskId, deciderName, deciderRoleLabel, whatHappensNext }` | 409 `GATE_NOT_SATISFIED` `details.unmet[]`; 409 `NO_DECIDER` `details.need`; 409 `INITIATIVE_STATE_CHANGED` |
| `POST /initiatives/:id/decision` | `{ decision: "approve" \| "defer" \| "reject", rationale, missingElement?, deferUntil? }` | **solo** l'assegnatario dell'attività `initiative_approval` | 200 `{ status, packageHash?, whatHappensNext }` | 403 `FORBIDDEN` (non assegnatario); 403 SoD-INI-1; 400 `defer` senza `missingElement` (10–300) o `deferUntil` (tra domani e +90 giorni); 409 `GATE_NOT_SATISFIED` (ricontrollato all'atto); 409 `DECISION_CLOSED` |
| `POST /initiatives/:id/benefits/:bid/measurements` | `{ period, measuredOn, observedValue, comparisonValue, provenance, uncertaintyLow?, uncertaintyHigh?, aggregation, eligibleCases?, treatedCases?, source }` | caio, compliance, procurement non parti (SoD-INI-3), iniziativa `approved` | 201 `{ measurement, attributableEffect, pctOfTarget, status }` | 400 `TOO_EARLY` (prima della data di misura); 400 `PERSON_LEVEL_NOT_ALLOWED` (`aggregation: "person"`); 400 `attributableEffect` nel corpo (`serverOwned`); 403 SoD-INI-3; 409 `WORKER_DATA_COLLECTION_MISSING` |
| `POST /initiatives/:id/benefits/:bid/not-measured` | `{ rationale }` | come le misure | 201 | — la misura mancante conta **0** al numeratore e 1 al denominatore |
| `POST /initiatives/:id/review` | `{ prospectiveAnswer, outcome: "continue" \| "correct" \| "downsize" \| "stop", rationale, whatChanges?, nextMeasureOn?, stopPlan?: { whatStops, systemsToConsiderRetiring[], afterStopCostEur } }` | **solo** l'assegnatario dell'attività `initiative_review` | 200 `{ status, whatHappensNext }` | 403 `FORBIDDEN`; 403 SoD-INI-4; 400 campo obbligatorio per l'esito mancante; 409 `REVIEW_NOT_OPEN` |
| `PUT /value/settings` | `{ internalDayRateEur?, horizonYears?, minMonthsBeforeMeasure?, benefitTolerancePct?, rationale }` | caio | 200 | 409 `VALUE_SETTINGS_LOOSENING` |

**Gate dell'invio e dell'approvazione** (409 `GATE_NOT_SATISFIED`, `details.unmet[] = { key, label, detail }`):
`objective` («Obiettivo scritto»); `without_ai` («Detto che cosa faremmo senza AI»); `eight_categories` («Ogni voce di
costo ha una stima o un motivo per lo zero», `detail` elenca le voci mancanti); `exit_cost` («Costo di uscita stimato o
motivato a zero»; con un impiego di fornitore serve il piano d'uscita del fornitore); `primary_benefit` («Un beneficio
principale con obiettivo e data di misura»); `baseline_ready` («Valore di partenza registrato per ogni beneficio»);
`baseline_by_other` («Valore di partenza rilevato da chi non ha proposto»); `measure_date` («Prima misura almeno N mesi
dopo l'approvazione»); `no_prohibited_use` («Nessun impiego collegato classificato come uso vietato dal Wizard»);
`staff_collection` (se `measuredOnStaff`: «Scheda di rilevazione sulle misure del lavoro attiva»). Nessuna condizione è
condizionabile nella versione minima.

**Attività create dal server** (compaiono in «Le mie attività», visibili come le decisioni di MVP 1):
| Categoria | Quando | A chi (punto unico) | Tipo |
|---|---|---|---|
| `initiative_approval` | all'invio | `pickDecider({ roles: enterprise ? ['board','caio'] : ['caio'], parties: SoD-INI-1 + origini, governing: true })` | decisione |
| `initiative_baseline` | all'invio di una bozza senza valore di partenza | `pickDecider({ roles: ['compliance','caio','procurement'], parties: SoD-INI-2 })` | lavoro |
| `benefit_measurement` | alla data di misura (giro quotidiano) | `pickDecider({ roles: ['compliance','caio','procurement'], parties: SoD-INI-3 })` | lavoro |
| `initiative_review` | quando ogni beneficio dovuto ha misura o «non misurato» | come l'approvazione, `parties: SoD-INI-4` | decisione |

Registro `DECISION_CATEGORIES` (`acts.ts`): `initiative_approval` e `initiative_review` →
`why('valore: approva o riesamina una spesa; chi propone, istruisce o misura non decide (SoD-INI-1/4, pickDecider)')`
(non riducono una tutela). Etichette dei pulsanti: approvazione «Approva e congela il pacchetto» / «Rinvia: manca un
elemento» / «Non approvare»; riesame «Prosegui» / «Correggi» / «Ridimensiona» / «Ferma».

### 8.3 Registro degli atti (`acts.ts`)

| Rotta | Tipo | Regola |
|---|---|---|
| `POST /initiatives` | `create` | — |
| `PATCH /initiatives/:id` | `work` | stato `draft`, trigger del congelamento |
| `POST /initiatives/:id/costs` | `work` | `decideValueAct('cost.correct')` per le rettifiche (SoD-INI-5) |
| `PUT /initiatives/:id/zero-reasons/:category` | `work` | — |
| `POST /value/capacity-costs` | `work` | come i costi |
| `POST /initiatives/:id/benefits`, `PATCH …/benefits/:bid` | `work` | — |
| `POST …/benefits/:bid/baseline` | `duty` | `decideValueAct('baseline.record')` (SoD-INI-2) |
| `POST /initiatives/:id/submit` | `work` | chi decide: `pickDecider` (`value/service.ts`) |
| `POST /initiatives/:id/decision` | `duty` | `decideValueAct('initiative.decide')` + `admittedDecider` (SoD-INI-1) |
| `POST …/benefits/:bid/measurements`, `…/not-measured` | `duty` | `decideValueAct('measure.record')` (SoD-INI-3) |
| `POST /initiatives/:id/review` | `duty` | `decideValueAct('initiative.review')` + `admittedDecider` (SoD-INI-4) |
| `PUT /value/settings` | `settings` | solo in senso più severo |

`decideValueAct` è una funzione nuova del punto unico (`policy.ts`), sul modello di `decideMvp3Act`: riceve l'attore con
le sue `origins` e l'elenco delle parti calcolato da `initiativeParties(db, tenantId, initiativeId, { benefitId?,
period? })` (proponente, autori di costi pianificati e benefici, responsabili degli impieghi collegati, misuratori del
periodo; espanse con `withOrigins`). Ogni rifiuto registra l'evento `value.segregation_refused`.

### 8.4 Eventi (registro non alterabile)
`initiative.created`, `initiative.submitted`, `initiative.approved` (con `packageHash`), `initiative.deferred`
(`deferCount`), `initiative.rejected`, `initiative.cost_added`, `initiative.cost_corrected`, `benefit.baseline_recorded`,
`benefit.measured` (con `attributableEffect`), `benefit.not_measured`, `initiative.reviewed` (esito e risposta alla
domanda), `initiative.stopped`, `value.settings_changed`, `value.segregation_refused`. Gli importi vanno nell'evento; le
note libere no (solo la loro lunghezza).

## 9. Testi generati dal server

**`whatHappensNext`** (per stato, nella riga e nella scheda):
- `draft`: «Quando le otto voci di costo e il valore di partenza sono completi, invii il caso: lo decide {nome} ({ruolo}).»
- `awaiting_decision`: «{nome} decide entro il {data}. Se approva, obiettivo e valore di partenza si fissano e non si cambiano più.»
- `approved`: «Il {data} {ruolo} registrerà la prima misura. Fino ad allora non serve fare nulla.»
- `in_review`: «{nome} sceglie se proseguire, correggere, ridimensionare o fermare. I costi già spesi non contano per questa scelta.»
- `stopped`: «L'iniziativa è ferma. Gli impieghi collegati non si spengono da soli: ne valutano il ritiro i loro responsabili.»
- `rejected`: «Non approvata. Resta nel registro; per riproporla serve una nuova iniziativa.»

**`presentation`** delle voci di storia (esempi): «Laura Conti ha rilevato il valore di partenza del tempo di lavorazione:
42 minuti (terzo trimestre 2025).» · «Roberto Lombardi ha approvato INI-2026-01: obiettivo e misure sono fissati dal 14
ottobre 2025.» · «Misura del terzo trimestre 2026: effetto attribuibile 9 minuti, il 75% dell'obiettivo.»

**Avvisi** (`notifications`, testo pronto in `body`): `initiative.decision_needed` «Ti si chiede di approvare INI-2026-02
«Selezione CV»: 74.000 € in tre anni. Il caso è completo.»; `initiative.measure_due` «È arrivata la data della prima
misura di INI-2026-01: registra il valore osservato e quello di confronto.»; `initiative.deferred_twice` (a CAIO e
vertice) «La decisione su INI-2026-02 è stata rinviata due volte: la prossima la prende il vertice.»;
`initiative.stopped_owner` «INI-2026-03 è stata fermata: valuta se ritirare SmartHub Assist.»

**Avvisi fissi della scheda:** campo congelato «Questo valore è stato fissato all'approvazione del 14/10/2025. Non si
cambia: se serve, il riesame può correggere la strada, non l'obiettivo.» · voce a zero «Perché questa voce è a zero? Una
riga basta.» · beneficio sul lavoro delle persone «Misuri tempi o carichi di lavoro: si misura per ufficio o processo,
mai per persona.» · stima «Questo beneficio è una stima: non viene sommato ai benefici misurati.»

## 10. Schermate

### 10.1 «Iniziative e valore» (`/iniziative`)
- **Intestazione** (`StatusHeader`): titolo «Iniziative e valore»; stato in una frase dal server (`status.headline`);
  chi agisce («Tocca a te: decidi se approvare INI-2026-02»); **una** azione principale da `status.nextAction`. Se non
  c'è nulla da fare: «Nessuna iniziativa aspetta te» con azione **Proponi un'iniziativa**.
- **Che cosa c'è:** «Da fare per te» (righe `todo` con motivo e `NextStepLine`: che cosa, chi, che cosa succede dopo);
  tre numeri (benefici raggiunti «1 su 2 misure scadute», costo sostenuto «96% del previsto», in attesa di decisione);
  elenco delle iniziative come frasi («INI-2026-02 Selezione CV · rinviata una volta: manca il valore di partenza,
  atteso entro il 15 gennaio»). Ripiegato: iniziative chiuse o fermate; costo della capacità.
- **Che cosa non c'è:** grafici di ritorno, classifiche, percentuali senza base, importi per il vertice riga per riga.
- **Proponi un'iniziativa** (finestra, non pagina): prima gli spunti «Dal Wizard e dal registro» con un clic («Usa
  questo»: titolo, processo e impieghi già compilati), poi quattro campi (titolo, a che cosa serve, processo, impieghi).
- **Perché conta** (`WhyItMatters`): «Un progetto AI vale se rende più di quanto costa, contando tutto e al netto di
  ciò che sarebbe successo comunque. Fissare prima obiettivo e confronto evita di aggiustarli dopo aver visto i
  risultati.» Esempio: «Se l'ufficio è più veloce anche senza AI per un calo delle pratiche, quel guadagno non è
  dell'AI.» Riferimento: nessuna norma specifica; per le misure sul lavoro delle persone «art. 4 dello Statuto dei
  lavoratori, se la misura nasce da strumenti di lavoro» — **da verificare con un legale**.

### 10.2 Scheda dell'iniziativa (`/iniziative/:id`)
- **Intestazione:** codice e titolo; stato in una frase; chi agisce; azione principale secondo il ruolo e lo stato:
  **Completa il caso** (chi propone, in bozza, con la lista «che cosa serve per inviare» e le voci già fatte spuntate) ·
  **Rileva il valore di partenza** · **Approva o rinvia** · **Registra la misura** · **Decidi il riesame**. Passi
  (`steps`): Preparazione → Decisione → Misura → Riesame.
- **Tre blocchi brevi:** «Perché» (obiettivo, senza AI, impieghi); «Quanto costa» (otto righe, previsto e sostenuto,
  costo di uscita evidenziato, tempo interno «60 giornate × 400 €»); «Che cosa rende» (per ogni beneficio: partenza →
  obiettivo → misurato, con l'etichetta *fatto* / *stima*).
- **Riesame** (sezione nella stessa scheda, solo all'assegnatario): in alto la domanda «Sapendo quello che sappiamo oggi,
  la avvieremmo?» (sì / sì, più piccola / no) — finché non si risponde i quattro esiti restano spenti; sotto i quattro
  esiti con una riga ciascuno su che cosa succede dopo; testo «I costi già sostenuti non contano per questa scelta».
- **Ripiegato:** pacchetto congelato con impronta; storia; righe di costo una per una.
- **Che cosa non c'è:** modifica dei campi congelati (si vedono bloccati con il motivo), misure per persona.
- **Perché conta:** «Chi propone un progetto tende a vederlo bene: per questo il valore di partenza e le misure li
  registra un'altra persona e l'esito lo decide un'altra ancora.»

## 11. Minacce e contromisure

| ID | Minaccia | Contromisura |
|---|---|---|
| V-01 | Riscrivere obiettivo, valore di partenza o metodo dopo aver visto i dati | congelamento con trigger nel database e hash del pacchetto; nessuna rotta di revisione nella versione minima; ogni tentativo → 409 e evento |
| V-02 | Il proponente rileva un valore di partenza «comodo» (alto se il beneficio è una riduzione) | SoD-INI-2 con origini; responsabile dell'impiego escluso; fonte obbligatoria; evento con chi ha rilevato |
| V-03 | Misurare troppo presto, nel momento dell'entusiasmo | `TOO_EARLY`; data minima da impostazioni che possono solo diventare più severe |
| V-04 | Contare benefici lordi o scrivere l'effetto a mano | effetto attribuibile come colonna generata; campo nel corpo → 400 `serverOwned` |
| V-05 | Far sparire costi (cancellare, correggere al ribasso, tariffa interna abbassata) | tabella in sola aggiunta; rettifica motivata di un'altra persona (SoD-INI-5); tariffa copiata su ogni riga; abbassarla → 409 |
| V-06 | Spalmare i costi comuni per far tornare i conti, o ignorarli | costo della capacità separato e sempre mostrato accanto al portafoglio |
| V-07 | Lasciare voci di costo vuote | gate `eight_categories`: zero solo con motivo |
| V-08 | Rinviare all'infinito per non fermare | conteggio dei rinvii consecutivi; al secondo la decisione sale di livello; segnale nel report al vertice |
| V-09 | Misurare la produttività delle singole persone (controllo a distanza) | `aggregation` senza `person` (vincolo nel database); scheda `benefit_measurement_on_staff` obbligatoria se la misura riguarda il lavoro; avviso fisso |
| V-10 | Promettere e non misurare mai | «non misurato» conta 0 al numeratore; la mancata misura entro 30 giorni dalla data è un segnale |
| V-11 | Leggere importi di contratti di altre iniziative o organizzazioni (IDOR) | tenant nella chiave; owner limitato ai propri impieghi; board senza righe; 404 identico |
| V-12 | Iniettare formule negli export o testo HTML nei campi | neutralizzazione nell'export (SEC-59); testo sempre reso come testo (SEC-58) |

## 12. Prove d'attacco per l'esperto di sicurezza

1. Approvare la propria iniziativa: proponente con ruolo CAIO che chiama `POST /initiatives/:id/decision` (atteso 403
   SoD-INI-1), anche con un secondo account che il proponente ha **invitato** (origine: atteso 403 con la catena nel motivo).
2. Responsabile di un impiego collegato che rileva il valore di partenza o registra una misura (403 SoD-INI-2/3).
3. Dopo l'approvazione: `PATCH` dell'obiettivo, `PATCH` del beneficio, `POST` di una riga `planned`, `PUT` di un motivo
   a zero, aggiunta di un impiego (tutte 409); `UPDATE` diretto con l'utente applicativo del database (rifiutato dal trigger).
4. Misura con `attributableEffect` nel corpo, con `aggregation: "person"`, con `measuredOn` prima della data minima.
5. Due rettifiche concorrenti della stessa riga di costo (una sola deve passare: 409 `COST_CORRECTION_INVALID`).
6. `systemIds` e `originRef` di un altro tenant in `POST /initiatives` (400 senza rivelare l'esistenza).
7. Board che legge `GET /initiatives/:id` di un'iniziativa non da decidere: niente righe di costo né note.
8. Corsa tra due decisori sulla stessa attività di approvazione (una sola decisione, l'altra 409 `DECISION_CLOSED`).
9. `PUT /value/settings` che abbassa la tolleranza al contrario (alza) o i mesi minimi (409); cambio di ruolo durante la
   decisione (409 `ROLE_CHANGED` dal motore).
10. Nota con `=HYPERLINK(...)` e `<img onerror>` in `note` e `definition`, poi export della scheda.

## 13. Dati dimostrativi da seminare

Alfa S.p.A. (impostazioni v1: tariffa interna 400 €/giorno, orizzonte 3 anni, misura non prima di 3 mesi, tolleranza
10%; scheda `benefit_measurement_on_staff` **attiva**, firmata da Davide Ruggiero e Laura Conti):
- **INI-2026-01 «Pratiche lavorate più in fretta»** · Analisi Documenti · approvata il 14/10/2025 da Roberto Lombardi
  (vertice) · otto voci pianificate per 182.000 € (dismissione 6.000, di cui 2.000 dopo lo spegnimento) · beneficio
  principale: tempo medio per pratica, partenza 42 minuti (rilevato da Laura Conti), obiettivo −12 minuti, confronto
  con un ufficio non ancora coinvolto · misura Q3 2026: osservato 31, confronto 40 → **effetto 9 minuti, 75%**, sotto la
  tolleranza; beneficio economico: **0 € realizzati**, manca la decisione organizzativa · riesame aperto, assegnato a
  Roberto Lombardi.
- **INI-2026-02 «Selezione CV»** · Selezione CV · rinviata una volta il 20/11/2026: «manca il valore di partenza dei
  tempi di assunzione rilevato da chi non propone», entro il 15/01/2027 · torna in bozza.
- **INI-2026-03 «Assistente per i clienti»** · SmartHub Assist · proposta da Chiara Bassi (procurement), valore di
  partenza rilevato da Laura Conti · in attesa di decisione (Alfa è enterprise: attività a Roberto Lombardi, vertice).
- Spunto dal registro: l'impiego in sperimentazione «Sintesi riunioni (sperimentazione)» senza iniziativa compare in
  «Dal Wizard e dal registro» con processo e fornitore già compilati.
- Costo della capacità 2026: 38.000 €.

Beta S.r.l. (light): una iniziativa in bozza su Chatbot Spedizioni con beneficio «chiamate per lo stato della
spedizione», partenza 1.200 al mese, confronto tra periodi corretti per i volumi; dati e integrazione a zero motivati.
Tutti i nomi di organizzazioni e persone sono inventati.

## 14. Decisioni aperte
- **INI-D1** Chi decide l'approvazione in enterprise: vertice per tutte, o vertice sopra una soglia e CAIO sotto?
  Raccomandazione: vertice se c'è un utente `board` non parte, altrimenti CAIO (come qui); soglia «dopo».
- **INI-D2** Valore di partenza obbligatorio senza eccezioni (come qui) o approvabile «in raccolta» con scadenza?
  Raccomandazione: obbligatorio nella versione minima.

## 15. Cambi per il frontend (server realizzato, ini-0.1.0)

Il server della versione minima c'è: migrazione `0045_initiatives.sql`, rotte in `backend/src/routes/initiatives.ts`,
regole e calcoli in `backend/src/domain/initiatives-*.ts` (non in `src/value/`), punto unico in `policy.ts`
(`decideValueAct`, `pickInitiativeAssignee`), prove in `backend/test/initiatives.test.ts`, dati dimostrativi con
`npm run db:seed:initiatives`. `GET /modules` dichiara il presidio `value` con `features: ["initiatives"]`.
Differenze rispetto a quanto scritto sopra, da tenere nelle schermate:

- **`targetValue` è il livello da raggiungere**, non la variazione: «da 42 a 30 minuti» si manda `targetValue: 30`;
  l'effetto atteso lo calcola il server (partenza − obiettivo, o il contrario se `direction: increase`). Un obiettivo
  che non migliora la partenza blocca l'invio (`baseline_ready`).
- **`fromSuggestion` non esiste** nel corpo di `POST /initiatives`: per partire da uno spunto basta copiare `prefill`
  (con `origin` e `originRef`). Mandarlo dà 400 «Campo non previsto».
- **Nel riesame `nextMeasureOn` si manda** (correggi o ridimensiona, almeno fra un mese); in tutte le altre rotte è un
  campo del server (400 `serverOwned`).
- **`systemsToConsiderRetiring`** accetta solo impieghi collegati all'iniziativa (400 field
  `stopPlan.systemsToConsiderRetiring`).
- **Il riesame lo decide chi ha i ruoli dell'approvazione** (vertice in enterprise, CAIO in light), mai chi ha misurato
  nel periodo; l'approvazione in light usa la lista `caio`, poi `board`.
- **I costi sostenuti** si registrano in ogni stato tranne «non approvata» (anche in bozza e in attesa), da CAIO,
  Acquisti o Compliance; i previsti solo in bozza.
- **Il vertice vede le righe di costo solo mentre ha un'attività aperta** sull'iniziativa (decisione o riesame); prima
  e dopo vede la sintesi (`visibility: "summary"`: niente righe, niente note e motivazioni).
- **Campi in più nelle risposte**: `visibility` (`full` / `summary` / `own`) e `deferCount` in elenco e scheda;
  `settings` nell'elenco; `permissions.canAddCapacityCost`; `reviewOpened` nelle risposte di misura e «non misurato»;
  `nextStep.heading`, `frozenNotice`, `steps` e `signals` nella scheda; `initiativeId` nelle attività
  (`GET /tasks`, `GET /tasks/:id`) quando l'attività riguarda un'iniziativa.
- **Codici d'errore in più**: `MEASUREMENT_EXISTS` (misura del periodo già registrata), `MEASURE_NOT_OPEN` (misure
  complete, ora si decide il riesame), `REVIEW_NOT_OPEN`, `INITIATIVE_CLOSED` (costo su un'iniziativa non approvata),
  `DECIDE_FROM_OBJECT` / `COMPLETE_FROM_OBJECT` (le attività del presidio non si chiudono dalla lista delle attività:
  si apre la scheda dell'iniziativa), `WORKER_DATA_COLLECTION_MISSING` (misura sul personale senza scheda di
  rilevazione attiva).
- **Sintesi per la relazione al vertice**: `GET /value/board-summary` (caio, compliance, board, auditor) restituisce
  `{ moduleActive, empty, asOf, items }`; la stessa funzione (`valueBoardSummary`) è pronta per il generatore della
  relazione, ma il collegamento non è ancora fatto.
- **Dati dimostrativi** (differenze dal §13): INI-2026-01 si chiama «Lettura automatica delle pratiche» ed è stata
  approvata il **14/1/2026** (non il 14/10/2025, così il codice resta del 2026); i suoi benefici non sono misurati sul
  personale, quindi la scheda di rilevazione non serve e non viene creata; il beneficio economico risulta «non
  misurato» (non «0 € realizzati»). INI-2026-03 si chiama «Assistente interno per le richieste». La bozza di Beta non ha
  ancora il valore di partenza (1.200 è scritto nell'obiettivo, va rilevato da un'altra persona). Nessuno spunto
  costruito apposta: compaiono quelli che il registro già offre.

## 16. Integrazione (ini-0.1.1, 11 dicembre 2026)

**Cambi per il frontend.**
- Le misure arrivate a scadenza aprono l'attività «registra la misura» anche nel **giro quotidiano delle scadenze**, non
  solo alla prima lettura del presidio (`refreshInitiatives`, idempotente).
- I numeri del presidio entrano nella **sezione 10 della Relazione al vertice** (`valueBoardSummary`, vedi
  `contratto-api-report.md` R.14).
