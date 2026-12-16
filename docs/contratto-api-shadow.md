# Contratto API — presidio «Usi non autorizzati» (Shadow AI) — versione finale **shadow-0.1.3** (bozza iniziale shadow-0.1.0; SH.13, SH.14)

> **shadow-0.1.3 (11 dicembre 2026, giro 21 T-224).** Nessun codice di seguito fisso nel repository: il seme genera i
> codici delle due segnalazioni dimostrative a ogni semina (stessa forma dei codici veri, 52 caratteri) e li stampa solo
> nel proprio output («codici per «Segui la tua segnalazione» …»). Nel database resta solo l'impronta.

> **Bozza del frontend** · 7 dicembre 2026 · MVP 3, tappa 2. Non ancora realizzata nel backend: il riferimento della
> forma è il mock `frontend/src/mocks/shadow.ts` (MSW). Specifica: `docs/analisi/10-mvp3/03-impieghi-non-autorizzati.md`
> (con `00-piano.md`, decisioni D-M3-*, adottate come raccomandate). Si aggiunge a `contratto-api.md` e a
> `contratto-api-mvp3.md` (scheda di rilevazione, qualificatori DPO, soglia di numerosità), che non cambiano.
>
> Convenzioni identiche agli altri contratti: prefisso `/api/v1`; errori `{ error: { code, message, details } }`; date
> `YYYY-MM-DD`, istanti ISO 8601 UTC; corpi a **schema chiuso** (campi non previsti → 400 `VALIDATION_ERROR` con
> `details.field`); `rationale` 10–5.000 caratteri; permessi calcolati **sul server** e restituiti in `permissions`
> (assenti = «no»); un solo `nextStep.primaryAction` per vista; isolamento per organizzazione (oggetto di un'altra = 404,
> mai 403, identico a «inesistente»).
>
> **shadow-0.1.1 (10/12/2026): realizzata nel backend** (migrazione `0042_shadow_ai.sql`, rotte `src/routes/shadow.ts`).
> Dove il server fa diversamente dalla bozza lo dice la sezione **SH.13 Cambi per il frontend**, in fondo.

## SH.0 Che cosa esiste già (letto il 7/12/2026, sola lettura)

| Dove | Che cosa | Che cosa ne fa questa bozza |
|---|---|---|
| `backend/src/domain/modules.ts` | presidio `shadow_ai` («Shadow AI»), spegnibile, con seconda approvazione allo spegnimento | **stessa chiave**; si aggiunge la funzione dichiarata `shadow_cases` (vedi SH.1) e la seconda approvazione anche all'attivazione |
| `backend/src/workflow/definitions.ts` | workflow `shadow_ai` v1, `subject: 'none'`, 6 passi **senza gate**, analisi del bisogno a **HR** | sostituito dal caso a passi con gate (SH.4); niente più istanza unica per più casi |
| `backend/src/seed/seed.ts` | in Alfa presidio attivo; istanza «Shadow AI · 3 casi rilevati» (Paolo Greco, 26/11), passo 4 «Analisi del bisogno», attività «Analizzare il bisogno non coperto» a Davide Ruggiero (HR), scadenza 10/12 | migrazione in **tre casi** SA-2026-001…003 (SH.10); l'analisi del bisogno passa al responsabile dell'area |
| `GET /dashboard` → `workflows[]` | riga «Shadow AI · 3 casi rilevati», passo 4 di 6 | con la funzione `shadow_cases` dichiarata la riga v1 **non** compare più (i casi hanno il loro riquadro, SH.7) |
| `backend/src/mvp3/common/collections.ts` | finalità `shadow_ai_technical_detection` della scheda di rilevazione (area, strumento o dominio, conteggio aggregato; sensibile per l'art. 4 dello Statuto) | requisito della verifica della fonte e dell'importazione tecnica (SH.5) |
| `backend/src/mvp3/people` | base `shadow_ai_use` della popolazione rilevante («Uso non autorizzato emerso») | collegamento con Competenze (SH.8) |
| qualificatore `is_dpo` (mvp3 §1.2) | Laura Conti (Alfa), Marta Gallo (Beta) | destinatario dell'attività «dati personali» entro 4 ore |

Non esistono ancora: aree organizzative con responsabile, qualificatore `is_ip_officer`, catalogo «strumenti che puoi
usare», segnalazione anonima, rotte `/shadow-ai/*`.

## SH.1 Attivazione e convivenza

- Chiave del presidio: **`shadow_ai`** (esistente). Il server che realizza questo contratto aggiunge in `GET /modules`
  `features: ["shadow_cases"]` al presidio. **Un backend che conosce `shadow_ai` ma non dichiara `shadow_cases` (oggi)**:
  il frontend nasconde «Usi non autorizzati», «Strumenti che puoi usare» e «Segnala un uso», non chiama nessuna rotta di
  questo documento e, aperta a mano, la pagina dice «In arrivo». La riga v1 in `GET /dashboard` resta letta com'è.
- **Attivazione con seconda approvazione** (come `oversight`): `PATCH /modules/shadow_ai {active:true}` → **202** con
  `pendingChange`, attività `module_change` a una seconda persona; in `GET /modules` il campo
  `activationRequiresSecondApproval: true`. Lo spegnimento resta con seconda approvazione (già oggi).
- Presidio spento: tutte le rotte di questo documento → **409 `MODULE_INACTIVE`** `details: { module: 'shadow_ai' }`,
  anche `GET /authorised-tools` e la lettura dell'esito con il codice. Le attività aperte non compaiono in `GET /tasks`
  (regola esistente). Spegnere non cancella casi e non migliora nessun indicatore.

## SH.2 Chi vede e chi fa (deciso sul server)

| Ruolo | Panoramica `GET /shadow-ai` | Caso `GET /shadow-ai/cases/:id` | Scritture |
|---|---|---|---|
| tutti (anche board) | — | — | **segnalare** (anche anonimo) e **raccontare un bisogno**; leggere l'esito con il codice; leggere «Strumenti che puoi usare» |
| caio | tutti i casi | sì | decide il blocco tecnico e l'esito; risponde ai bisogni raccontati; analizza il bisogno al posto di un responsabile mancante o disattivato |
| compliance | tutti | sì | valuta rischio e tutele, contiene, chiude dopo l'osservazione; se è DPO: piano «dati personali» e seconda firma della fonte |
| security | tutti | sì | valuta rischio e tutele, contiene; carica la rilevazione tecnica **aggregata** |
| auditor | tutti (lettura) | sì | chiude dopo l'osservazione |
| hr | tutti (lettura; «consultata» sul bisogno) | sì | prima firma della verifica della fonte; attività «chi va formato» dopo l'esito |
| system_owner | solo i casi delle **aree di cui è responsabile** | solo quelli (altri → 404) | descrive il bisogno della sua area; collega l'impiego regolarizzato |
| procurement | solo i casi nati da **sue** segnalazioni nominative (spese) | solo quelli | segnala dalle spese (`expense_claim`) |
| board | **quadro sintetico**: due numeri e i casi ad alto rischio aperti, `cases: []` | **403** | decide come **riserva** quando nessun CAIO è ammesso (vedi SoD) |

### Separazione dei compiti (403 `SEGREGATION_OF_DUTIES`, `details.rule`; il tentativo è registrato)

Regole costruite sui difetti trovati negli altri presidi:

- **Contributori, mai «l'ultimo che scrive»** (come T-174/T-190). Per ogni passo il server tiene un elenco in sola
  aggiunta di **chiunque** abbia salvato quel passo (bozza o chiusura) e di chi ha deciso. Risalvare non toglie nessuno.
  - **SoD-SH-1**: chi compare tra i contributori della valutazione del rischio non decide l'esito né il blocco.
  - **SoD-SH-2**: le due firme della verifica della fonte sono di persone distinte (una HR, una DPO attiva); chi ha
    caricato la rilevazione tecnica non firma.
  - **SoD-SH-3**: chi chiude non compare tra i contributori di rischio, contenimento, bisogno né tra chi ha deciso.
  - **SoD-SH-4**: chi propone il blocco tecnico non lo decide.
- **Parti in causa** (SoD-SH-5). È parte in causa il **responsabile dell'area confermata** del caso (registro delle aree,
  mantenuto dall'organizzazione). Una parte in causa **descrive il bisogno** (è il suo compito) ma non valuta il rischio,
  non contiene, non decide blocco né esito, non chiude. Il segnalante non è mai indicato (nessun campo per nomi).
- **Nessuna esclusione attivabile da un terzo.** L'area scelta da chi segnala è una **proposta**: diventa «confermata»
  nella valutazione del rischio (chi valuta la conferma o la corregge, con motivazione). Prima della conferma il
  responsabile dell'area proposta è escluso solo dal confermarla. Un'esclusione **non lascia mai un passo senza
  persona**: tocca al prossimo ammesso, poi alla **riserva visibile** (CAIO per i passi operativi; **vertice** per
  blocco ed esito), con il motivo scritto nell'attività e nella pagina del caso («Decide il vertice perché il CAIO è
  responsabile dell'area segnalata»). Se non c'è nemmeno la riserva, l'attività va al CAIO **custode** che può solo
  rimandare il caso al passo precedente (nessuna attività senza uscita). L'area confermata non cambia più dopo la
  chiusura del passo di rischio (409 `STEP_CLOSED`).
- **Persona disattivata.** Le attività aperte del caso passano subito al prossimo ammesso (o alla riserva), con il fatto
  «Riassegnata: la persona precedente non è più attiva»; il responsabile dell'area disattivato è sostituito dal CAIO
  per l'analisi del bisogno, con la stessa frase. La riattivazione non restituisce nulla.

## SH.3 Vocabolario

| Campo | Valori (etichetta per l'interfaccia) |
|---|---|
| `kind` della segnalazione | `use` («si usa uno strumento non autorizzato») · `need` («mi servirebbe uno strumento che non c'è») |
| `channel` | `self_report` (nominativa) · `anonymous_form` (anonima) · `expense_claim` (dalle spese) · `technical_detection` (rilevazione tecnica aggregata) |
| `whatWasEntered` / `dataInvolved` | `customer_personal_data` dati di clienti · `employee_data` dati di colleghi · `special_categories` dati sanitari o particolari · `confidential_business` informazioni riservate · `source_code` codice sorgente · `research_results` risultati di ricerca o progetti · `public_info_only` solo informazioni pubbliche · `dont_know` non so |
| `outputsUsedFor` | `internal_drafts` bozze interne · `sent_to_customers` inviate a clienti · `decisions_on_persons` decisioni su persone · `published` pubblicate · `dont_know` |
| `usersEstimateBand` | `one` · `2_5` · `6_20` · `over_20` · `dont_know` |
| `specificRisk` | `high` · `medium` · `low` |
| `protectionPlanes` | `personalData` · `tradeSecret` · `patentability`, ognuno `no` · `yes` · `unclear` |
| `containmentMeasure` | `usage_guidance` indicazioni d'uso · `data_restriction` divieto di inserire certi dati · `specific_use_block` stop a un uso preciso · `technical_tool_block` blocco tecnico dello strumento |
| `blockCondition` | `risk_not_tolerable` · `alternative_available` |
| `outcome` | `regularised` autorizzare lo strumento · `regularised_with_conditions` autorizzare con regole · `trial` sperimentare fino a una data · `authorised_alternative` indicare uno strumento già autorizzato · `discontinued` vietare (dicendo come si copre il bisogno) · `suspended` sospendere (alto rischio con rischio in atto) · `accepted_low_risk` accettare: rischio basso |
| `step` | `source_check` · `risk` · `containment` · `block_decision` · `need` · `resolution` · `regularisation` · `monitoring` · `closure` · `closed` |

Pertinenza dei piani di tutela (calcolata): `personalData` se tra i dati ci sono dati di clienti, di colleghi o
particolari; `tradeSecret` se informazioni riservate o codice; `patentability` se risultati di ricerca o codice.
Un piano non pertinente non si valorizza (400 `VALIDATION_ERROR` `field: protectionPlanes.<piano>`).

## SH.4 Il caso a passi (gate verificati sul server)

| # | Passo | Chi (ordine degli ammessi → riserva) | Gate (409 `GATE_NOT_SATISFIED`, `details.unmet[] = { key, label, detail }`) |
|---|---|---|---|
| 0 | Segnalazione ricevuta | automatico | strumento, area proposta, stima degli utenti |
| 1 | Verifica della fonte (solo `technical_detection`) | HR (prima firma) e DPO attivo (seconda) → CAIO custode | `collection_active` scheda `shadow_ai_technical_detection` attiva (altrimenti **il caso resta fermo**: `details.missing[]` come `WORKER_DATA_COLLECTION_MISSING`); `two_signatures` HR + DPO distinti |
| 2 | Valutazione del rischio e delle tutele | Compliance, poi Security (non parti in causa) → CAIO | `area_confirmed`; `data_known` nessun «non so» in dati, esiti, fornitore, rischio; `no_margin` le due verifiche «pratica vietata» e «alto rischio con rischio in atto» valorizzate; `planes_set` ogni piano pertinente valorizzato |
| 3 | Contenimento | Security, poi Compliance (non parti) → CAIO | `measure_set`; per `technical_tool_block`: `block_condition` (condizione indicata: `risk_not_tolerable` con motivazione ≥ 50 caratteri **oppure** `alternative_available` con uno strumento del catalogo) |
| 3b | Decisione sul blocco (solo se proposto) | CAIO non parte, non proponente, non valutatore → vertice (riserva) → CAIO custode | stessa condizione; `reject` torna al contenimento |
| 4 | Analisi del bisogno | **responsabile dell'area confermata** (non HR; HR consultata) → CAIO se manca o è disattivato | `need_described`: attività (≥ 20 caratteri), frequenza, beneficio atteso |
| 5 | Esito | CAIO non parte e non tra i valutatori del rischio → vertice (riserva) → CAIO custode (solo «rimanda al bisogno») | `need_described`; `outcome_consistent` (sotto); `segregation` |
| 6 | Avvio della regolarizzazione (solo `regularised*` e `trial`) | responsabile dell'area → CAIO | `system_linked`: impiego del registro collegato (nato dal Wizard «Nuovo progetto») |
| 7 | Osservazione | 60 giorni; in light saltata per i casi a rischio basso | — |
| 8 | Chiusura | Compliance, poi auditor (SoD-SH-3) → CAIO non coinvolto → vertice | `monitoring_over`; `no_recurrence` nessuna nuova segnalazione stesso strumento × area dopo l'esito |

**Coerenza dell'esito** (`outcome_consistent`, verificata sul server; `GET` restituisce `outcomes[]` con `allowed` e
`reason` già calcolati):
- pratica vietata = `yes` → solo `discontinued`; alto rischio con rischio in atto = `yes` → solo `suspended` o `discontinued`;
- `accepted_low_risk` solo con rischio basso e dati = solo informazioni pubbliche;
- `authorised_alternative` richiede `alternativeSystemId` di una scheda **pubblicata** del catalogo;
- `trial` richiede `trialEndsOn` tra domani e 6 mesi e le regole d'uso (`conditions[]` ≥ 1);
- `regularised_with_conditions` richiede `conditions[]` ≥ 1; `discontinued` richiede `needCoveredHow` (≥ 20 caratteri);
- con un piano di tutela ancora da valutare (attività al DPO o alla proprietà industriale aperta) l'esito non si decide
  (`planes_assessed`).

**Tre piani di tutela.** Alla chiusura del passo 2, per ogni piano `yes` o `unclear` nasce un'attività con **scadenza a
4 ore** (`dueAt`): `personalData` → DPO attivo (qualificatore `is_dpo`) «Valutare se c'è una violazione di dati
personali»; `tradeSecret`/`patentability` → funzione proprietà industriale (qualificatore `is_ip_officer`, D-M3-14),
un'attività sola per i due piani. Senza persona qualificata attiva l'attività va al CAIO con il motivo scritto
(«Manca il DPO designato: valuta il CAIO finché non ne designate uno»). L'esito si registra nella pagina del caso:
`POST /shadow-ai/cases/:id/planes/:plane` (SH.5). Esiti: `personalData` → `no_breach` · `breach_not_notifiable` ·
`breach_notifiable` (quest'ultimo apre la comunicazione obbligatoria del motore di MVP 2 quando ci sarà; oggi resta
una nota «da comunicare entro 72 ore: verificare con un legale»); `tradeSecret`/`patentability` → `no_exposure` ·
`exposure_contained` · `exposure_serious`.

**Transizioni atomiche.** Ogni scrittura su un caso porta `version` (letta con il caso): se nel frattempo il caso è
cambiato → **409 `CASE_STATE_CHANGED`** («Il caso è cambiato mentre lo guardavi: ricarica»), nessuna scrittura. Il
passo avanza nella stessa transazione della scrittura che chiude il gate; scritture su un passo chiuso → **409
`STEP_CLOSED`**.

## SH.5 Rotte

### Segnalare (tutti gli utenti autenticati)

| Rotta | Corpo | Risposta | Errori |
|---|---|---|---|
| `GET /shadow-ai/org-units` | — | `[{ id, name }]` (mai il responsabile) | — |
| `POST /shadow-ai/reports` | `{ kind: 'use'\|'need', anonymous: boolean, toolName (2–120; facoltativo per need), orgUnitId, whatWasEntered[] (per use), outputsUsedFor[] (per use), usersEstimateBand (per use), needHint? (≤ 500; obbligatorio per need, ≥ 10) }`; `channel` **non** si manda: lo decide il server (`anonymous_form`, `self_report`, o `expense_claim` se chi segnala è procurement e lo chiede con `fromExpenses: true`) | **201** `{ followUpCode, kind, message, receivedOn }` | 400 `PERSONAL_IDENTIFIER_NOT_ALLOWED` `details.field` (e-mail, telefono, codice fiscale, matricola, **nome di una persona dell'organizzazione**); **429 `REPORT_QUOTA_EXCEEDED`** oltre 5 segnalazioni al giorno per persona |
| `GET /shadow-ai/reports/status/:code` | — | `{ kind, status: 'received'\|'in_progress'\|'resolved', statusLabel, outcomeText, receivedOn }` (frase per chi ha segnalato, nessun dettaglio interno) | 404 identico per codici inesistenti e di altre organizzazioni; **429 `LOOKUP_QUOTA_EXCEEDED`** dopo 20 codici errati in un'ora |
| `POST /shadow-ai/reports/technical` (security) | `{ toolName, toolUrlDomain?, period: 'YYYY-MM', countsByOrgUnit: [{ orgUnitId, distinctUsersBand }] }` | 201 `{ caseIds[] }` (un caso per area, fermo alla verifica della fonte) | 400 con campi nominativi (`userId`, `email`, `ip`, `name`…); **409 `WORKER_DATA_COLLECTION_MISSING`** senza scheda attiva (nessun dato salvato) |

**Anonimato vero** (regole per il server, D-M3-15 «autenticata non collegata»):
1. con `anonymous: true` non si salva **nessun** identificativo di chi segnala: né nella segnalazione, né nel caso, né
   nelle attività (`requestedBy`/`requestedByName` = null), né nel registro (`actorId: null`, `actorName: "Segnalazione
   anonima"`), né nei log applicativi della rotta (si registrano solo esito e latenza);
2. **niente orari precisi**: segnalazione, nascita del caso, voci di registro e attività nate dalla segnalazione portano
   solo il **giorno** (`receivedOn`, `createdAt` a mezzanotte UTC); l'ordine nel registro non permette di risalire
   all'ora;
3. la quota (5 al giorno) usa un contatore **in memoria** su HMAC(utente, sale del giorno), mai salvato;
4. il codice per seguire l'esito è casuale (≥ 128 bit), mostrato una volta, conservato solo come impronta;
5. se l'organizzazione ha meno di 5 utenti attivi, la segnalazione anonima avvisa che l'anonimato è debole
   (`details.weakAnonymity: true` nella risposta 201, frase nella pagina);
6. una segnalazione nominativa non mostra mai l'autore a chi gestisce il caso («segnalazioni collegate, senza autore»).

### Casi

| Rotta | Chi | Corpo | Risposta | Errori |
|---|---|---|---|---|
| `GET /shadow-ai` | tutti tranne nessuno (il board in forma sintetica) | — | `Overview` (SH.6) | 409 `MODULE_INACTIVE` |
| `GET /shadow-ai/cases/:id` | SH.2 | — | `CaseDetail` | 403 board; 404 altri |
| `POST /shadow-ai/cases/:id/source-check` | HR, DPO attivo | `{ outcome: 'cleared'\|'not_cleared', rationale, version }` | `CaseDetail` | 403 SoD-SH-2; 409 `GATE_NOT_SATISFIED` (`collection_active`); `not_cleared`: i conteggi tecnici si scartano e il contenimento ammette solo misure d'uso |
| `PUT /shadow-ai/cases/:id/risk` | SH.4 passo 2 | `{ orgUnitId, dataInvolved[], outputsUsedFor[], vendorLocation: 'eu'\|'non_eu'\|'unknown', specificRisk, noMarginChecks: { prohibitedPractice, highRiskWithRiskInUse } ('no'\|'yes'\|'unclear'), protectionPlanes: {…}, areaRationale?, complete: boolean, version }` | `CaseDetail` | 400 piano non pertinente; 400 `areaRationale` mancante se l'area cambia; 409 gate con `complete: true` |
| `PUT /shadow-ai/cases/:id/containment` | passo 3 | `{ measure, note (10–1000), blockCondition?, blockRationale?, alternativeSystemId?, complete, version }` | `CaseDetail` | **409 `BLOCK_NOT_ALLOWED`** blocco senza condizione o dopo una fonte non verificata (`details.reason`, frase pronta) |
| `POST /shadow-ai/cases/:id/block-decision` | assegnatario del passo 3b | `{ decision: 'approve'\|'reject', rationale, version }` | `CaseDetail` | 403 SoD-SH-1/4/5 |
| `POST /shadow-ai/cases/:id/planes/:plane` | assegnatario dell'attività del piano | `{ outcome, rationale, version }` | `CaseDetail` | 403 se non assegnatario; 409 piano già valutato |
| `PUT /shadow-ai/cases/:id/need` | passo 4 | `{ activity, frequency, expectedBenefit, hrConsulted?, complete, version }` | `CaseDetail` | 400 testi con identificativi |
| `POST /shadow-ai/cases/:id/resolution` | passo 5 | `{ action: 'decide'\|'return_to_need', outcome?, rationale, conditions?, alternativeSystemId?, trialEndsOn?, needCoveredHow?, version }` | `CaseDetail` | 403 SoD; 409 `GATE_NOT_SATISFIED` (`outcome_consistent`, `planes_assessed`) |
| `POST /shadow-ai/cases/:id/regularisation` | passo 6 | `{ systemId, version }` | `CaseDetail` | 400 impiego di altra organizzazione |
| `POST /shadow-ai/cases/:id/close` | passo 8 | `{ rationale, version }` | `CaseDetail` | 403 SoD-SH-3; 409 gate |
| `POST /shadow-ai/needs/:id/answer` | CAIO | `{ answer: 'project_started'\|'alternative'\|'not_now', systemId?, rationale }` | `{ id, status }` | 409 già risposto |

Le attività del presidio (`GET /tasks`, categorie `shadow_ai_source`, `shadow_ai_risk`, `shadow_ai_containment`,
`shadow_ai_block`, `shadow_ai_plane_personal_data`, `shadow_ai_plane_ip`, `shadow_ai_need`, `shadow_ai_resolution`,
`shadow_ai_regularisation`, `shadow_ai_closure`, `shadow_ai_need_request`, `shadow_ai_population`) portano
`shadowCaseId` (o `shadowNeedId`) e si chiudono **dalla pagina del caso**: `POST /tasks/:id/complete` e
`/decision` → 409 `COMPLETE_FROM_OBJECT` (stesso codice di Fornitori e Verifiche), tranne `shadow_ai_population`
(completamento con motivazione).

### Catalogo

- `GET /authorised-tools` (tutti) → `{ items: [{ systemId, name, allowedUses, allowedData: [{ key, label }], cautions,
  howToAccess, recommendedFor: [{ orgUnitName, insteadOf }] }], officialRoute: { medianDays, declaredDays, requests },
  canStartProject }`. Solo impieghi **in esercizio** con scheda approvata (proposta dall'owner, approvata da Compliance
  diversa dal proponente: rotte `PATCH /systems/:id/catalog-entry` e `POST …/approve` della specifica, **non ancora nel
  mock**). `canStartProject` = chi guarda può aprire il Wizard; altrimenti il pulsante è «Racconta che cosa ti serve».

## SH.6 Viste

`Overview` (`GET /shadow-ai`):
```
{ notice: "Qui non si registrano nomi di persone.",
  nextStep: NextStep,
  todo: [{ kind /* categoria */, heading /* che cosa fare */, why /* perché tocca a te */, sentence, actionLabel,
           caseId, caseCode, needId, taskId, dueDate, dueAt, reserve: boolean }],
  cases: [CaseRow] /* aperti; vuoto per il board */, closedCases: [CaseRow],
  needs: [{ id, orgUnitName, needHint, receivedOn, status }] /* bisogni raccontati, solo CAIO */,
  boardSummary: { highRiskOpen: [{ toolName, orgUnitName | null /* null sotto soglia */ }] } | null /* solo board */,
  indicators: { covered: { numerator, denominator, since, note }, officialRoute: { medianDays, declaredDays, requests, note } },
  reportsByChannel: [{ channel, label, count | null, band: 'lt_k' | null }] /* conteggi sotto 5 → «meno di 5» */,
  k: 5, permissions: { canSeeCases, canAnswerNeeds } }
```
`CaseRow` = `{ id, code, toolName, orgUnitName, detectedOn, channelLabel, specificRisk, riskLabel, step, stepLabel,
sentence /* «Assistente di scrittura gratuito · Customer care · rischio alto · contenuto · in attesa dell'analisi del
bisogno di Sara Vitale» */, waitingFor: { name, roleLabel } | null, myTurn, outcomeLabel }`.

`NextStep` (overview e caso) = `{ heading, sentence, why, meanwhile, dueDate, dueAt, waitingFor: { name, roleLabel } |
null, primaryAction: { kind: 'open_case'|'open_step'|'answer_need'|'open_task', label, caseId, step, taskId, needId } |
null }`. Regola per il frontend: «Tocca a te» solo se `primaryAction` c'è; `why` dice perché tocca a chi guarda;
`meanwhile` dice che cosa può fare intanto (anche «Niente: …»). Senza azioni: stato in parole.

`CaseDetail`: `{ id, code, version, toolName, toolUrlDomain, orgUnit: { id, name, confirmed }, detectedOn, channelLabel,
usersLabel, step, stepLabel, closed, summary: { what, risk, need }, steps: [{ key, label, state:
'done'|'current'|'todo'|'skipped', who, doneOn }], sourceCheck | null, risk, planes[], containment, need, resolution,
regularisation, monitoring, reports: [{ channelLabel, receivedOn, needHint, usersLabel }] /* mai l'autore */,
outcomes: [{ value, label, help, allowed, reason }], options: { orgUnits, catalog, systems }, history: [{ occurredOn,
actorName, summary, rationale }], nextStep, permissions: { canAssessRisk, canContain, canDecideBlock, canAssessPlane:
string[], canSignSource: 'hr'|'dpo'|null, canDescribeNeed, canDecide, canLinkSystem, canClose } }`.

## SH.7 Campi additivi su rotte esistenti

- `GET /dashboard`: blocco `shadowAi: { openCases, highRiskOpen, myTurn, heading, sentence, caseId, covered: {
  numerator, denominator } } | null` (null a presidio spento o senza `shadow_cases`). Con il blocco presente la riga v1
  di `workflows[]` non c'è più.
- `GET /tasks`, `GET /tasks/:id`: `shadowCaseId`, `shadowNeedId`; `module: 'shadow_ai'`.

## SH.8 Collegamenti

- **Wizard**: esito `regularised*`/`trial` → passo 6 con il pulsante «Nuovo progetto» (Wizard) per il responsabile
  dell'area; il caso si collega all'impiego nato (`origin = shadow_ai_regularisation` quando il registro lo saprà). Dal
  catalogo e dai bisogni raccontati: «Nuovo progetto».
- **Competenze**: a ogni esito che lascia in uso uno strumento (autorizzato, alternativo, sperimentazione), con il
  presidio `people` attivo, attività a HR «Indicare chi va formato in {area}»: le persone che usavano lo strumento entrano
  nella popolazione rilevante con la base `shadow_ai_use`. La piattaforma non conosce i loro nomi: li indica HR.
- **Censimento**: ogni caso aperto conta tra gli «usi emersi» dal giorno della rilevazione (denominatore di `inventory`,
  quando lo score lo leggerà: non in questa bozza).

## SH.9 Registro ed errori

Voci nella **storia del caso**, con la stessa visibilità del caso e la sola data (giorno). Le voci del caso **non** vanno
nel registro dell'organizzazione: lì l'ordine progressivo e l'ora di scrittura permetterebbero di accostare una
segnalazione anonima a chi era collegato in quel momento. Nel registro dell'organizzazione vanno solo l'attivazione e lo
spegnimento del presidio e le modifiche al catalogo, senza riferimenti a segnalazioni. Elenco: `shadow_ai.report_received` (attore «Segnalazione anonima» senza
id, solo giorno), `shadow_ai.case_opened`, `shadow_ai.source_signed`, `shadow_ai.risk_saved`, `shadow_ai.area_changed`,
`shadow_ai.plane_task_created`, `shadow_ai.plane_assessed`, `shadow_ai.containment_saved`, `shadow_ai.block_refused`,
`shadow_ai.block_decided`, `shadow_ai.need_described`, `shadow_ai.resolved`, `shadow_ai.returned_to_need`,
`shadow_ai.reserve_assigned` (motivo della riserva), `shadow_ai.reassigned` (persona disattivata),
`shadow_ai.regularisation_linked`, `shadow_ai.reopened`, `shadow_ai.closed`, `shadow_ai.segregation_refused`.

Errori nuovi: `PERSONAL_IDENTIFIER_NOT_ALLOWED` (400) · `REPORT_QUOTA_EXCEEDED` (429) · `LOOKUP_QUOTA_EXCEEDED` (429) ·
`BLOCK_NOT_ALLOWED` (409) · `CASE_STATE_CHANGED` (409) · `STEP_CLOSED` (409) · `NEED_ALREADY_ANSWERED` (409). Esistenti:
`MODULE_INACTIVE`, `SEGREGATION_OF_DUTIES`, `GATE_NOT_SATISFIED`, `WORKER_DATA_COLLECTION_MISSING`,
`COMPLETE_FROM_OBJECT`, `VALIDATION_ERROR`, `FORBIDDEN`, `NOT_FOUND`.

Limiti: 5 segnalazioni al giorno per persona; 20 codici errati all'ora per persona; testi ≤ 500 (indizio del bisogno),
≤ 1.000 (note), ≤ 120 (nome dello strumento); al più 200 casi aperti per organizzazione dalla rilevazione tecnica al
mese (oltre → 429 `REPORT_QUOTA_EXCEEDED`).

## SH.10 Dati dimostrativi (mock)

Alfa (enterprise, presidio attivo). Aree: Customer care (Sara Vitale), Vendite (Marco Rinaldi), Sistemi informativi
(Paolo Greco), Risorse umane (Davide Ruggiero), Amministrazione e acquisti (Chiara Bassi), Legale e compliance (Laura
Conti), Direzione (Franco Serra).
- **SA-2026-001** «Assistente di scrittura in versione gratuita» · Customer care · segnalazione anonima (24/11) · dati
  di clienti · rischio alto · contenuto con «divieto di inserire dati dei clienti» · **analisi del bisogno a Sara
  Vitale** entro il 10/12 (HR consultata) · piano dati personali valutato dal DPO (nessuna violazione notificabile).
- **SA-2026-002** «Estensione di trascrizione delle riunioni» · Vendite · dalle spese (20/11) · informazioni riservate ·
  rischio medio · **autorizzato con regole** il 28/11 (niente riunioni con clienti fino all'accordo sul trattamento dei
  dati) → impiego «Sintesi riunioni (sperimentazione)» · in osservazione fino al 27/1/2027.
- **SA-2026-003** «Assistente di programmazione personale» · Sistemi informativi · rilevazione tecnica (26/11) · 6–20
  utenti · **fermo alla verifica della fonte**: la scheda di rilevazione per le rilevazioni tecniche non è attiva
  (caso migrato dalla versione precedente; i conteggi non sono conservati).
- Catalogo: Supporto Clienti, Analisi Documenti. Tempo della via ufficiale: 19 giorni (4 richieste), dichiarato 10.
Beta (light, presidio **spento**): un caso chiuso «CANARY-BETA-SA» a basso rischio (traduttore online per testi
pubblici, `accepted_low_risk`), che non deve mai comparire ad Alfa.

Nomi di strumenti solo generici: nessun marchio reale.

## SH.11 Decisioni da confermare

| # | Punto aperto | Scelta della bozza |
|---|---|---|
| D-SH-1 | Esiti del CAIO | I sette della specifica **più** `trial` («sperimentare fino a una data», ≤ 6 mesi, con regole), chiesto dal piano («sperimentazione con scadenza»). |
| D-SH-2 | Importazione tecnica senza scheda attiva | **Rifiutata** (409, nessun dato salvato), come la specifica. Il caso migrato SA-2026-003 resta fermo finché la scheda non è attiva. |
| D-SH-3 | Un solo canale anonimo con gli incidenti (D-M3-15) | Rotta propria del presidio; l'unificazione con «Segnala un problema» quando il backend avrà il canale comune. |
| D-SH-4 | Aree organizzative | Registro delle aree con responsabile (non esiste nel backend): nella bozza lo legge solo il server. |
| D-SH-5 | Riserva per esito e blocco | **Vertice** (primo membro del board ammesso), visibile nel caso e nell'attività. |
| D-SH-6 | Funzione proprietà industriale assente | Attività al CAIO con il motivo; si propone di designare `is_ip_officer` (D-M3-14). |
| D-SH-7 | Anonimato in organizzazioni piccole | Sotto 5 utenti attivi la pagina avvisa che l'anonimato è debole; non si blocca. |
| D-SH-8 | Chiusura in light | Casi a rischio basso: niente osservazione né chiusura separata (si chiude all'esito). In enterprise sempre 60 giorni. |
| D-SH-9 | Domande sulla legittimità delle fonti tecniche, whistleblowing, violazione dei dati, segreto commerciale | **Da verificare con un legale** (specifica §11): la piattaforma non presenta il canale come whistleblowing. |

## SH.12 Che cosa servirà al backend

1. Tabelle `shadow_ai_report` (senza `reporter_user_id` per gli anonimi), `shadow_ai_case` (con `version`),
   `shadow_ai_contribution` (sola aggiunta: passo, utente, giorno), `org_unit` con responsabile, `shadow_ai_need_request`;
   RLS per tenant.
2. Migrazione dell'istanza v1 «3 casi rilevati» nei tre casi (SH.10) e chiusura dell'attività di Davide con
   `outcome: superseded`; l'analisi del bisogno di SA-2026-001 a Sara Vitale.
3. Rotte SH.5 con le regole di SH.2 (contributori in sola aggiunta, parti in causa dall'area confermata, riserva
   visibile, custode con sola uscita «rimanda»), `version` per le transizioni atomiche, gate di SH.4.
4. Anonimato: esclusione della rotta dal logging per utente (eccezione dichiarata a SEC-32), giorno al posto
   dell'istante, contatore HMAC in memoria, codici ≥ 128 bit salvati come impronta, 404 identico tra organizzazioni.
5. Controllo degli identificativi nei testi (e-mail, telefono, codice fiscale, matricola, nomi degli utenti del tenant).
6. Attività a 4 ore con `dueAt` (EXT-13), qualificatore `is_ip_officer`, riassegnazione alla disattivazione di una
   persona (come T-191), `COMPLETE_FROM_OBJECT` per le categorie del presidio.
7. Catalogo: campi dell'impiego `catalog_visible`, `allowed_uses`, `allowed_data`, `cautions`, `how_to_access` con
   proposta e approvazione segregata; `GET /authorised-tools`.
8. `features: ["shadow_cases"]` in `GET /modules`; `activationRequiresSecondApproval` per `shadow_ai`; blocco
   `shadowAi` della dashboard e rimozione della riga v1.
9. Indicatori `shadow_covered` (conta solo i casi chiusi senza ricadute), `official_route_days` (calcolato), soglia
   k = 5 su ogni conteggio esposto.

## SH.13 Cambi per il frontend (shadow-0.1.1, backend realizzato)

Nomi esatti come li restituisce il server. Tutto il resto segue la bozza.

**Segnalare**
1. `POST /shadow-ai/reports` → 201 `{ followUpCode, kind, receivedOn, message, weakAnonymity, details: { weakAnonymity } }`.
   La segnalazione **non è visibile subito**: chi gestisce la vede **dal giorno dopo** (così l'ora dell'invio non porta a
   chi scrive). Il testo di `message` lo dice già («…la vedrà da domani…»): mostrarlo così com'è.
2. `weakAnonymity` (meno di 5 utenti attivi) è sia al primo livello sia in `details`; anche `GET /shadow-ai` ha
   `weakAnonymity` al primo livello. Si avvisa, non si blocca.
3. Per **tutte** le segnalazioni si salva solo il giorno (`receivedOn`), mai l'ora. Le segnalazioni con nome non
   salvano l'autore, tranne `expense_claim` (nota spese): è l'unico canale con autore, garantito da un vincolo del
   database.
4. `GET /shadow-ai/reports/status/{code}`: codice sbagliato → 404 identico a «inesistente» (con limite di tentativi
   all'ora → 429 `LOOKUP_QUOTA_EXCEEDED`); troppe segnalazioni nello stesso giorno → 429 `REPORT_QUOTA_EXCEEDED`.

**Casi e viste**
5. Righe dei casi (`GET /shadow-ai`): campi in più `afterThis`, `myTurnHeading`, `why`, `actionLabel`,
   `waitingSentence` (frasi pronte, null quando non servono).
6. `GET /shadow-ai/cases/{id}`: `permissions.canSignSource` vale `'hr' | 'dpo' | 'custodian' | null` (custode = CAIO
   quando HR o DPO mancano o sono parti in causa).
7. `needs[]`: `status` `'open' | 'answered'` e `answerLabel` (null finché è aperta).
8. `reportsByChannel` conta **solo** le segnalazioni già rilasciate (dal giorno dopo), con soglia k = 5.
9. Il vertice (board) e chi ha un'attività sul caso lo vedono **finché l'attività è aperta**.
10. Rotta del piano: `POST /shadow-ai/cases/{id}/planes/{plane}` con `plane` ∈ `personalData`, `tradeSecret`,
    `patentability`.
11. Un solo esito `not_cleared` nella verifica della fonte (HR o DPO) chiude il passo: la rilevazione non si usa.
12. Indicatore `officialRoute.declaredDays`: sempre `null` (nessun tempo dichiarato ancora configurabile).

**Attività**
13. Le attività del presidio sono di tipo `action` con `allowedActions: []`: `POST /tasks/{id}/decision` → **400
    `ACTION_NOT_ALLOWED`** (non 409); `POST /tasks/{id}/complete` → 409 `COMPLETE_FROM_OBJECT`. Si chiudono facendo il
    lavoro nella pagina del caso. `GET /tasks` porta `shadowCaseId` e `shadowNeedId`.

**Catalogo**
14. Approvare una scheda già approvata → 409 `ALREADY_APPROVED`; chi l'ha proposta non può approvarla → 403
    `SEGREGATION_OF_DUTIES` con `details.rule: 'SoD-SH-6'`.

**Dashboard e moduli**
15. `GET /dashboard` ha il blocco `shadowAi` (null se il presidio è spento). La riga v1 «Usi non autorizzati · 3 casi
    rilevati» **non** è filtrata dal server: sparisce perché il seed annulla quell'istanza.
16. `GET /modules`: `shadow_ai` ha `features: ["shadow_cases"]` e `activationRequiresSecondApproval: true`
    (riattivarlo ora chiede una seconda approvazione → 202).

**Registro (diverso da SH.9)**
17. Nel registro degli eventi entrano gli atti di chi gestisce e, al rilascio, l'apertura del caso `case_opened` con
    **autore vuoto** e ora **mezzanotte** del giorno di ricezione. La ricezione della segnalazione non è registrata.
    La storia del caso mostra solo il giorno per gli eventi nati dal rilascio.

**Dati dimostrativi**
18. `npm run db:seed:shadow` (dopo `npm run db:migrate`). SA-2026-002 è in osservazione fino al 27/01/2027 **senza**
    sistema di regolarizzazione collegato. Codici di prova: generati a ogni semina e stampati nell'output del seme (shadow-0.1.3).

## SH.14 Integrazione (shadow-0.1.2, 11 dicembre 2026)

**Cambi per il frontend.**
- **Codice per seguire la segnalazione** (`followUpCode`): ora 52 caratteri dell'alfabeto senza simboli ambigui (260 bit,
  prima 26 caratteri = 130 bit), **a gruppi di 4** separati da trattini: 64 caratteri in tutto. Il campo di ricerca deve
  accettare almeno 64 caratteri; il server ignora trattini e spazi.
- I codici più corti già consegnati restano validi, (i codici dimostrativi fissi non esistono più dalla shadow-0.1.3).
- **Rilascio** delle segnalazioni del giorno prima e fine dell'osservazione: oltre che alla prima lettura di chi
  gestisce, avvengono anche nel giro quotidiano delle scadenze.
