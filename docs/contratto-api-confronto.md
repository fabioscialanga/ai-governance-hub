# Contratto API — «Confronto» (versione interna del benchmark) — versione finale **conf-0.1.2** (§15)

> **conf-0.1.2 (12 dicembre 2026, giro 22 T-226; migrazione `0052`).** Dopo un **ritiro approvato** il primo
> riferimento sullo stesso indicatore passa dalla seconda persona (`202` `status: 'awaiting_decision'`) se: lo imposta
> **chi ha chiesto il ritiro** (o una sua origine o creatura) entro 12 mesi dal ritiro, a qualunque valore; oppure è
> **più basso dell'ultimo valore ritirato**, chiunque lo imposti. Un'altra persona senza legami che imposta un valore
> pari o più alto → subito (`201`). Testo dell'attività: «… impostare il riferimento … dopo il ritiro (era X)»; nei fatti
> «In vigore: nessuno: ritirato (era X)». Il trigger del database applica la regola (la parte «origini» la aggiunge il
> server, che propone già in attesa).

> **conf-0.1.1 (11 dicembre 2026, giro 21 T-219; migrazione `0051`).** Un riferimento che **sostituisce** quello in
> vigore con un altro tipo (`internal_target` ↔ `external_cited`) o, a pari valore, con un'altra fonte passa dalla
> seconda persona come un abbassamento: `POST /comparison/references` → `202` `status: 'awaiting_decision'`, decide il
> vertice (o il CAIO) come per l'abbassamento (SoD-CON-1). Vale subito (`201`) solo il primo riferimento, uno più severo
> dello stesso tipo o la conferma identica (stesso tipo, valore e fonte). Il trigger del database applica la stessa
> regola (`lowers` = «serve la seconda persona»).

10 dicembre 2026 · MVP 3, terza fase · si aggiunge a `contratto-api.md` (0.10.2) e `contratto-api-mvp3.md` (indicatori
versionati, CC-4), che non cambiano. Progetto di partenza: `docs/analisi/10-mvp3/06-benchmark.md`, di cui questa versione
minima **non** realizza la parte tra organizzazioni. Migrazione riservata: **`0049_comparison.sql`**. Codice previsto:
`backend/src/comparison/`.

Convenzioni identiche a `contratto-api-iniziative.md` (intestazione).

---

## 1. Scopo in tre righe, e che cosa NON fa

1. Mette a confronto gli indicatori di governo dell'organizzazione **con sé stessa**: nel tempo (trimestre per
   trimestre, solo a parità di regole) e tra gruppi di impieghi (per categoria, livello di rischio, fase, area).
2. Affianca a ogni indicatore un **riferimento dichiarato** dall'organizzazione (un obiettivo interno o un valore citato
   da una fonte esterna), sempre etichettato «dichiarato, non verificato dalla piattaforma».
3. Lo dice in chiaro in cima alla pagina: **nessun dato esce dall'organizzazione** e nessun dato di altre organizzazioni entra.

**Non fa:** nessun confronto con altre organizzazioni, nessuna media «della piattaforma», nessun dato inviato fuori;
nessun confronto tra persone (mai per responsabile di impiego, mai classifiche); non usa il punteggio composito; non
fissa obiettivi da «battere»; non cambia indicatori né punteggio.

## 2. Versione minima e «dopo»

| Nella versione minima (conf-0.1.0) | Dopo |
|---|---|
| Cinque indicatori: sistemi censiti sugli attesi, classificazione e rischio approvati, requisiti coperti da prova valida, sorveglianza definita e operante, impieghi pienamente documentati | Ruoli critici qualificati (con le regole di soglia sulle persone), usi non autorizzati con bisogno coperto, tempo per uno strumento autorizzato, fornitori verificati |
| Confronto nel tempo sulle fotografie trimestrali, solo con la stessa versione delle regole | Serie ricalcolate con le regole nuove |
| Confronto tra gruppi: categoria AI Act, livello di rischio, fase, fornitore interno o esterno, area (con soglia) | Gruppi personalizzati dall'organizzazione |
| Riferimenti dichiarati con fonte; abbassarli è una decisione di un'altra persona | — |
| — | **Confronto tra organizzazioni** (partecipazione volontaria, archivio separato senza identificativi, soglie 7/10, difese contro i confronti per differenza, verifica legale di concorrenza): resta «in arrivo» |

## 3. Presidio, attivazione, menu

- Chiave del presidio: **`benchmark`**, etichetta **«Confronto»**, `governance: false`, light ed enterprise. Funzione
  dichiarata: `features: ["internal_comparison"]` (la futura parte esterna sarà `features: ["peer_comparison"]`).
  Spento → 409 `MODULE_INACTIVE` `details: { module: 'benchmark' }`.
- Menu: gruppo **«Governo dell'AI»**, dopo «Rischio e conformità»: **«Confronto»** → `/confronto`, icona `compare`,
  `module: 'benchmark'`, `feature: 'internal_comparison'`, `roles: ['caio', 'compliance', 'auditor', 'board']`.
  A schermo si dice «confronto», mai «benchmark».

## 4. Ruoli: chi vede e chi fa

| Ruolo | Vede | Può fare |
|---|---|---|
| caio | tutto | proporre un riferimento; alzarlo subito; decidere un abbassamento proposto da altri |
| compliance | tutto | come caio |
| auditor | tutto, con la storia dei riferimenti | — |
| board | tutto | decidere un abbassamento (enterprise) |
| altri ruoli | niente (voce assente, 403) | — |

I responsabili di impiego non vedono la pagina: il confronto serve a chi governa, non a mettere in fila i colleghi.

## 5. Separazione dei compiti e regole di riservatezza

| Codice | Regola | Errore |
|---|---|---|
| **SoD-CON-1** | Chi propone di **abbassare** un riferimento (renderlo più facile) e le sue origini non lo approvano; fino alla decisione vale il riferimento precedente | 403 / stato |
| **SoD-CON-2** | Nessun raggruppamento per persona: `groupBy` ammette solo `category`, `risk_level`, `lifecycle`, `sourcing`, `area` | 400 `GROUPING_NOT_ALLOWED` |
| **SoD-CON-3** | Un gruppo si mostra solo con **almeno 3 impieghi e almeno 2 responsabili distinti**; altrimenti confluisce in «Altri» (e se anche «Altri» non basta, il gruppo più piccolo visibile si unisce a lui) | — (soppressione) |
| **SoD-CON-4** | Si confrontano nel tempo solo fotografie con la **stessa versione delle regole**; altrimenti `comparable: false` e nessuna differenza | — |

## 6. Modello dei dati (migrazione `0049_comparison.sql`)

### 6.1 `comparison_snapshots` (sola aggiunta, scritta solo dal server)
`id`, `tenant_id`, `period` (`AAAA-Qn`), `indicator_key`, `rules_version`, `numerator`, `denominator`, `by_group`
jsonb `{ category: [{ key, numerator, denominator, systems, owners }] … }` (con `owners` = numero di responsabili
distinti, **mai** i loro id), `computed_at`. Unica per `(tenant, period, indicator_key, rules_version)`. Scritta dal giro
automatico l'ultimo giorno del trimestre (calcolo da dati già approvati: automazione sicura) e, una volta sola, per i
trimestri passati di cui esistono le fotografie degli indicatori.

### 6.2 `comparison_references`
| Colonna | Tipo | Vincoli |
|---|---|---|
| id | uuid | |
| indicator_key | text | uno dei cinque |
| kind | enum `internal_target`,`external_cited` | |
| value | numeric | 0–100 per le percentuali |
| source_text | text null 10–300 | obbligatorio per `external_cited` (titolo, autore generico, anno); per `internal_target` il riferimento alla decisione interna |
| status | enum `active`,`awaiting_decision`,`superseded`,`rejected` | uno solo `active` per indicatore |
| lowers | bool | calcolato: il nuovo valore è più facile da raggiungere del valore attivo |
| rationale | text 10–1.000 | |
| proposed_by | uuid → users | **colonna persona**, `SESSION` |
| decided_by | uuid null → users | **colonna persona**, `decision` (SoD-CON-1) |
| created_at, decided_at | timestamptz | |

### 6.3 Registri da aggiornare
`COLUMN_PERSON_FIELDS`: `comparison_references.proposed_by` → `attribution`/`SESSION`;
`comparison_references.decided_by` → `decision` («SoD-CON-1, punto unico»). Nessun campo persona nei corpi; nessuna
colonna verso `users` in `comparison_snapshots`.

## 7. Stati e passaggi (riferimenti)
- Primo riferimento di un indicatore o valore **più severo** → `active` subito (il precedente `superseded`).
- Valore più facile o cambio di tipo da `internal_target` a `external_cited` con valore più basso → `awaiting_decision`;
  `approve` → `active`; `reject` → `rejected`. Nel frattempo la pagina mostra il riferimento attivo e la frase «È stato
  proposto di abbassarlo a 75%: decide {nome}».
- Ritirare un riferimento senza sostituirlo → stessa regola di un abbassamento.

## 8. Rotte

| Rotta | Corpo | Chi | Risposta | Errori |
|---|---|---|---|---|
| `GET /comparison?groupBy=&periods=` | — | caio, compliance, auditor, board | `ComparisonView` (sotto) | 400 `GROUPING_NOT_ALLOWED` (`owner`, `user`, `person`, combinazioni di due criteri); 400 parametri di ordinamento; 403 altri ruoli |
| `GET /comparison/groups/:groupBy/:key` | — | come sopra | elenco degli impieghi del gruppo con lo stato di ciascun indicatore (nome dell'impiego e codice, **senza** responsabile) | 404 gruppo soppresso o inesistente |
| `POST /comparison/references` | `{ indicatorKey, kind, value, sourceText?, rationale }` | caio, compliance | 201 `{ status: "active" }` oppure 202 `{ status: "awaiting_decision", taskId, deciderName, meanwhile }` | 400 indicatore fuori elenco; 400 `sourceText` mancante per `external_cited`; 409 `REFERENCE_PENDING` (c'è già un abbassamento in attesa); 409 `NO_DECIDER` |
| `POST /comparison/references/:id/withdraw` | `{ rationale }` | caio, compliance | 202 (è un abbassamento) | come sopra |
| `POST /comparison/references/:id/decision` | `{ decision: "approve" \| "reject", rationale }` | solo l'assegnatario di `comparison_reference_lowering` | 200 | 403 `FORBIDDEN`; 403 SoD-CON-1; 409 `DECISION_CLOSED` |

`ComparisonView`:
```json
{ "status": { "headline": "Rispetto a tre mesi fa migliorano 3 indicatori su 5; i requisiti coperti sono sotto il vostro obiettivo interno.",
              "actor": null, "nextAction": null },
  "boundary": "Confronto interno: nessun dato esce dall'organizzazione e nessun dato di altre organizzazioni è usato.",
  "rulesVersion": "score-1.2.0",
  "indicators": [{
    "key": "requirements_covered", "label": "Requisiti coperti da prova valida", "unit": "%",
    "current": { "period": "2026-Q4", "numerator": 81, "denominator": 100, "value": 81 },
    "previous": [{ "period": "2026-Q3", "value": 76, "comparable": true }, { "period": "2026-Q2", "value": null, "comparable": false, "reason": "regole diverse (score-1.1.0)" }],
    "reference": { "kind": "internal_target", "kindLabel": "Obiettivo interno (dichiarato)", "value": 85, "sourceText": "Piano di governo 2026, approvato dal vertice", "pending": null } | null,
    "sentence": "81%, era 76% tre mesi fa; il vostro obiettivo interno è 85%." }],
  "groups": { "groupBy": "risk_level", "label": "Livello di rischio",
    "items": [{ "key": "high", "label": "Rischio alto", "systems": 4, "values": { "requirements_covered": 72, "human_oversight": 75 } },
              { "key": "others", "label": "Altri", "systems": 3, "values": { … }, "merged": ["Rischio basso", "Senza livello"] }],
    "note": "I gruppi con meno di 3 impieghi o un solo responsabile confluiscono in «Altri»." } | null,
  "permissions": { "canSetReference": true } }
```
Ordine fisso: indicatori nell'ordine della tabella §2, gruppi nell'ordine dell'elenco dei valori (mai per valore). Nessun
campo con nomi di persone. Nessuna richiesta di rete verso l'esterno in nessuna di queste rotte.

**Scelta di chi decide un abbassamento:** `pickDecider({ roles: enterprise ? ['board'] : ['caio', 'compliance'],
parties: [proponente + origini], governing: true })`. `DECISION_CATEGORIES`: **`comparison_reference_lowering`** →
`red('vale il riferimento attivo', ['POST /comparison/references'], LAPSE_DAYS)` (alzare resta sempre possibile).
Etichette: «Approva il nuovo riferimento» / «Mantieni quello attuale».

### 8.1 Registro degli atti (`acts.ts`)
| Rotta | Tipo | Regola |
|---|---|---|
| `POST /comparison/references` | `settings` | alzare subito; abbassare → decisione scelta con `pickDecider` (`comparison/service.ts`) |
| `POST /comparison/references/:id/withdraw` | `settings` | come un abbassamento |
| `POST /comparison/references/:id/decision` | `duty` | `decideComparisonAct('reference.lower')` + `admittedDecider` (SoD-CON-1) |

### 8.2 Eventi
`comparison.reference_set`, `comparison.reference_lowering_proposed`, `comparison.reference_lowering_decided`,
`comparison.snapshot_written` (periodo, indicatori, versione delle regole), `comparison.segregation_refused`.

## 9. Testi generati dal server

**Frasi per indicatore** (modelli fissi): «{valore}%, era {prima}% tre mesi fa; il vostro obiettivo interno è
{riferimento}%.» · «{valore}%: non confrontabile con lo scorso trimestre perché le regole di calcolo sono cambiate.» ·
con riferimento esterno «{valore}%; una fonte esterna citata da voi indica {riferimento}% ({fonte}): valore dichiarato,
non verificato dalla piattaforma.»

**Frase di confine** (sempre in cima): «Confronto interno: nessun dato esce dall'organizzazione e nessun dato di altre
organizzazioni è usato. Il confronto con organizzazioni simili è in arrivo.»

**`whatHappensNext`** di un abbassamento: «{nome} ({ruolo}) decide entro il {data}. Fino ad allora vale il riferimento
attuale ({valore}%).»

**Avvisi:** `comparison.reference_lowering_needed` «Ti si chiede di approvare un riferimento più basso per «Requisiti
coperti da prova valida»: da 85% a 75%.»

**Avviso fisso:** «Il confronto è un riferimento, non un obiettivo da battere: un numero che migliora senza che il
presidio migliori non serve.»

## 10. Schermate

### 10.1 «Confronto» (`/confronto`) — unica schermata, con una finestra
- **Intestazione:** titolo «Confronto»; sotto, la frase di confine; stato in una frase; chi agisce: chi deve decidere un
  abbassamento → «Tocca a te: decidi sul nuovo riferimento» con **Decidi**; chi ha il permesso e nessun riferimento
  impostato → azione **Imposta un obiettivo interno**; altrimenti «Niente da fare: è una pagina da leggere».
- **Che cosa c'è:** cinque righe, una per indicatore, ognuna una frase (valore, prima, riferimento) con una piccola
  linea dei trimestri confrontabili; sotto, «Confronta per:» con cinque scelte (categoria, livello di rischio, fase,
  fornitore interno o esterno, area) e la tabella dei gruppi; aprendo un gruppo, l'elenco degli impieghi.
- **Finestra «Imposta un riferimento»:** indicatore, tipo (obiettivo interno / valore di una fonte esterna), valore,
  fonte; se il valore è più basso dell'attuale la finestra lo dice prima dell'invio: «È più basso di quello attuale:
  lo approva un'altra persona».
- **Che cosa non c'è:** responsabili, classifiche, colori «primo/ultimo», punteggio composito, dati di altre organizzazioni.
- **Perché conta:** «Guardarsi nel tempo e tra gruppi di impieghi mostra dove il governo regge e dove no, senza
  confrontarsi con chi lavora in condizioni diverse.» Riferimento: scambio di informazioni tra imprese concorrenti,
  rilevante per il futuro confronto esterno — **da verificare con un legale**.

## 11. Minacce e contromisure

| ID | Minaccia | Contromisura |
|---|---|---|
| B-01 | Il confronto diventa una classifica dei responsabili di impiego (controllo e pressione sulle persone) | nessun raggruppamento per persona (SoD-CON-2); niente nomi di responsabili; gruppi con almeno 2 responsabili (SoD-CON-3); pagina non visibile agli owner |
| B-02 | Gruppi piccoli che coincidono con una persona | soglia 3 impieghi e 2 responsabili; fusione in «Altri»; `owners` solo come conteggio, mai id |
| B-03 | Abbassare l'obiettivo per sembrare in linea | abbassamento = riduzione decisa da un'altra persona (vertice in enterprise); storia visibile all'auditor |
| B-04 | Citare una fonte esterna inventata o di comodo | `source_text` obbligatorio; etichetta fissa «dichiarato, non verificato»; abbassamenti decisi da altri |
| B-05 | Confrontare valori calcolati con regole diverse | `comparable: false` senza differenza (SoD-CON-4) |
| B-06 | Spostare un impiego di gruppo (riclassificarlo) per migliorare un gruppo | la classificazione resta governata dal Wizard e dal riesame; nel confronto nel tempo del gruppo si mostra «entrati / usciti» |
| B-07 | Fuga di dati verso altre organizzazioni o lettura di dati altrui | nessuna chiamata esterna; ogni query filtrata per tenant con RLS; test che nessuna rotta calcoli aggregati tra tenant |
| B-08 | Dati dimostrativi o sintetici presentati come reali | nessun tenant sintetico nella versione minima; le fotografie si scrivono solo dal calcolo del tenant |
| B-09 | Il confronto usato come obiettivo («batti la media») | nessun obiettivo esterno, testi fissi, punteggio composito escluso |
| B-10 | Riscrivere le fotografie passate | tabella in sola aggiunta, scritta solo dal giro automatico; nessuna rotta di scrittura |

## 12. Prove d'attacco per l'esperto di sicurezza

1. `groupBy=owner`, `groupBy=user`, `groupBy=area,risk_level`, `groupBy=__proto__` (400).
2. Costruire un'area con 3 impieghi di un solo responsabile e verificare che non si veda da sola.
3. Ricavare un gruppo soppresso per differenza tra il totale e i gruppi visibili (atteso: «Altri» non lo isola).
4. Approvare il proprio abbassamento; approvarlo con un'origine di chi lo propone (403).
5. Ritirare un riferimento per evitare la decisione (deve diventare un abbassamento).
6. Owner, HR, procurement, security sulle rotte (403); id di gruppi di un altro tenant (404).
7. Cercare nella risposta id o nomi di persone; cercare chiamate di rete in uscita durante le rotte (nessuna).
8. Inserire una fotografia con `INSERT` diretto dall'utente applicativo (rifiutato: solo funzione del giro automatico).

## 13. Dati dimostrativi da seminare

Alfa S.p.A.: fotografie 2026-Q2 (regole `score-1.1.0`), 2026-Q3 e 2026-Q4 (`score-1.2.0`): Q3 e Q4 confrontabili, Q2 no.
Requisiti coperti 76% → 81%; sorveglianza 70% → 75%; censiti 90% → 92%. Riferimenti: «Requisiti coperti» obiettivo
interno 85% (Franco Serra, «Piano di governo 2026»); «Sorveglianza» valore esterno citato 70% («rapporto di settore
2026, valore indicativo»), attivo. Abbassamento proposto da Laura Conti per «Requisiti coperti» da 85% a 80%, in attesa
di Roberto Lombardi. Gruppi per livello di rischio: alto (4 impieghi, 3 responsabili), medio (4), basso (2) e senza livello (1): gli ultimi
due confluiscono in «Altri» (3 impieghi), come nell'esempio di risposta. Beta
S.r.l. (light): presidio attivo, una sola fotografia («Serve almeno un altro trimestre per confrontare nel tempo»).

## 14. Decisioni aperte
- **CON-D1** Confermare che il confronto con altre organizzazioni resta «in arrivo» finché non ci sono almeno 7
  organizzazioni reali per gruppo e la verifica legale di concorrenza (D-M3-8). Raccomandazione: sì.
- **CON-D2** Soglia dei gruppi (3 impieghi, 2 responsabili): confermare o alzare.

## 15. Cambi per il frontend (server conf-0.1.0, come è stato costruito)

Differenze rispetto alla bozza sopra; il resto vale com'è scritto.

1. **Stati dei riferimenti**: oltre a `active`, `awaiting_decision`, `superseded`, `rejected` c'è **`lapsed`** («Decaduto:
   mancava chi potesse decidere», come ogni riduzione della tutela senza decisore). Colonna **`action`** (`set` |
   `withdraw`): un ritiro approvato lascia un riferimento attivo **senza valore** (= nessun riferimento: `reference: null`).
2. **Risposte di `POST /comparison/references`** (e di `…/withdraw`): `{ id, status, whatHappensNext }` con 201; con 202
   in più `taskId`, `deciderName`, `dueDate`, `meanwhile`. Alzare un riferimento mentre un abbassamento è in attesa
   **supera** l'abbassamento (attività chiusa «superata»): è l'atto protettivo che resta sempre possibile.
3. **`POST /comparison/references/:id/decision`** risponde `{ id, status: 'active' | 'rejected', decision }`. Chi propone
   (o una sua origine) riceve 403 `SEGREGATION_OF_DUTIES` con `details.rule = 'SoD-CON-1'` e `details.partyReason`; chi
   non è il destinatario 403 `FORBIDDEN`. La stessa attività si può decidere anche da «Attività» (`POST /tasks/:id/decision`,
   azioni `approve`/`reject`), con le stesse regole.
4. **`GET /comparison/groups/:groupBy/:key`**: l'elenco degli impieghi ha `systemId`, `systemName`, `code`, `lifecycle`,
   `lifecycleLabel` e **non** lo stato di ciascun indicatore per impiego (deviazione voluta: con gli stati per impiego un
   gruppo sotto soglia si ricostruirebbe incrociando gli elenchi di due criteri). I valori del gruppo sono gli stessi
   della vista. Lo stato del singolo impiego resta nella sua scheda.
5. **Valori nascosti dentro un gruppo visibile**: un valore di un gruppo vale solo se gli impieghi che rientrano in
   quell'indicatore sono almeno 3 con 2 responsabili; altrimenti `values[k] = null` con `hiddenValues: [k]` e
   `hiddenText`. Se in un criterio un solo gruppo nasconderebbe un valore, lo nasconde anche il gruppo più piccolo che lo
   mostra (niente ricavo per differenza dal totale). Se nemmeno «Altri» raggiunge la soglia: `items: []` e la nota
   «Troppo pochi impieghi per confrontare gruppi…».
6. **Chiave dei gruppi «area»**: `a-` seguito da 12 caratteri (impronta del nome dell'area, senza spazi); l'etichetta è il
   nome. Area vuota → chiave `none`, «Area non indicata». Altri criteri: `unclassified` (categoria), `none` (livello),
   `unknown` (fornitore).
7. **`status`** ha anche `actorText` («Tocca a te: decidi sul nuovo riferimento» / «Puoi impostare un obiettivo interno…» /
   «Niente da fare: è una pagina da leggere»); `nextAction.kind` è `decide_reference` (con `referenceId`, `taskId`) o
   `set_reference`. In più: `notice` (avviso fisso), `whyItMatters`, `period`, `groupOptions` (le cinque scelte),
   `permissions.canDecide`, e per il solo auditor `referenceHistory` (proposte e decisioni con i nomi di chi propone e
   decide).
8. **Ogni indicatore** ha la sua `rulesVersion`: le prime quattro seguono l'indicatore di governance (`score-1.3.0` se è
   attiva la Sorveglianza umana, altrimenti `score-1.2.0`), «Impieghi pienamente documentati» ha
   `documented-1.0.0/<versione>`. Nel `reference` ci sono anche `id`, `declared: true`, `verifiedByPlatform: false`;
   `pending.action` vale `set` o `withdraw`.
9. **Parametri**: `periods` 1–8 (predefinito 4). Parametri di ordinamento (`sort`, `order`, …) → 400 `SORT_NOT_ALLOWED`;
   altri parametri → 400 `VALIDATION_ERROR`.
10. **Codice**: servizio in `backend/src/domain/comparison.ts` e `comparison-service.ts` (non `comparison/service.ts`).
    Chi decide un abbassamento: `pickTaskDecider` con la regola `DECISION_RULES.comparison_reference_lowering` (ruoli
    `['board']` in enterprise, `['caio','compliance']` in light; riserva di chi governa come per ogni riduzione).
11. **Dati dimostrativi** (`npm run db:seed:comparison`): Q2 e Q3 2026 sono fotografie; il trimestre in corso (Q4) è
    calcolato dal vivo, quindi i suoi valori sono quelli veri del seed e non i numeri d'esempio del §13. Q3 usa la
    versione delle regole in vigore per Alfa (`score-1.3.0` con la Sorveglianza attiva).
12. Il segmento `:groupBy` di `GET /comparison/groups/:groupBy/:key` nel server si chiama `:dimension` (stesso
    indirizzo, stessi valori ammessi): solo il nome interno cambia, per il registro dei campi persona.


