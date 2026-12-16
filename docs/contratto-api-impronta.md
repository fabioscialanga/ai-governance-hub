# Contratto API — «Impronta ambientale» — bozza **imp-0.1.0**

10 dicembre 2026 · MVP 3, terza fase · si aggiunge a `contratto-api.md` (0.10.2), che non cambia. Progetto di partenza:
`docs/analisi/10-mvp3/04-impronta-ambientale.md` (qui ridotto alla versione minima). Migrazione riservata:
**`0048_environment.sql`**. Codice previsto: `backend/src/environment/`.

Convenzioni identiche a `contratto-api-iniziative.md` (intestazione). Regola in più, valida per ogni risposta di questo
documento: **ogni numero di emissioni o di energia è una stima** e arriva sempre con `isEstimate: true`, il metodo
(`methodVersion`) e l'intervallo (`low`, `high`); non esiste un campo che lo presenti come misura.

---

## 1. Scopo in tre righe, e che cosa NON fa

1. Stima quanto pesano sull'ambiente gli impieghi AI **in esercizio**, partendo da quanti usi ne fanno (volumi) e da
   fattori dichiarati dall'organizzazione con la loro fonte, data e incertezza.
2. Mostra sempre **quattro numeri insieme** rispetto al periodo di partenza: efficienza per 1.000 elaborazioni, volumi,
   emissioni totali e quanto della variazione dipende dalla crescita.
3. Dice che cosa manca: gli impieghi senza dato restano visibili e rendono il totale «sottostimato».

**Non fa:** non misura consumi (nessun contatore, nessuna telemetria); non precarica fattori come se fossero veri; non
gestisce compensazioni né dichiarazioni ambientali pubbliche; non entra nel punteggio di governo; non tratta dati di
persone (i volumi sono per impiego e trimestre, mai per utente); non stima l'hardware né l'addestramento dei modelli dei fornitori.

## 2. Versione minima e «dopo»

| Nella versione minima (imp-0.1.0) | Dopo |
|---|---|
| Metodo unico dell'organizzazione: fattore di emissione e «profili di consumo» (kWh per 1.000 elaborazioni) con fonte, data, incertezza | Perimetro per componenti (costruzione, esercizio, infrastruttura), quote dell'infrastruttura condivisa |
| Approvazione del metodo da una persona diversa; modifica che abbassa la serie = decisione di livello superiore | Ricalcolo con scelta tra serie ricalcolata e serie interrotta |
| Volumi per impiego e trimestre (a mano o con file), correzioni motivate | Volumi dai collegamenti con altri sistemi |
| Quattro numeri, completezza, intervallo di incertezza | Leve di riduzione con effetto stimato, obiettivi, report annuale |
| Periodo di partenza fissato con il primo metodo approvato | Spostamento del periodo di partenza con decisione |
| — | Compensazioni (sempre a parte), dato ambientale chiesto ai fornitori, controllo delle dichiarazioni ambientali a due firme, stima per il caso d'investimento delle iniziative |

## 3. Presidio, attivazione, menu

- Chiave del presidio: **`environment`**, etichetta «Impronta ambientale», `governance: false`, facoltativo anche in
  light. Funzione dichiarata: `features: ["footprint_estimate"]`. Spento → 409 `MODULE_INACTIVE` `details: { module: 'environment' }`.
- Menu: gruppo **«Organizzazione»**, voce **«Impronta ambientale»** → `/ambiente`, icona `leaf`,
  `module: 'environment'`, `feature: 'footprint_estimate'`, `roles: ['caio', 'compliance', 'system_owner',
  'procurement', 'auditor', 'board']`.

## 4. Ruoli: chi vede e chi fa

| Ruolo | Vede | Può fare |
|---|---|---|
| caio | tutto | proporre o approvare il metodo (mai entrambi); inserire volumi; approvare correzioni |
| compliance | tutto | come caio |
| system_owner | quadro generale e i propri impieghi riga per riga | inserire e correggere i volumi **dei propri impieghi** (trimestre aperto); scegliere il profilo di consumo dei propri impieghi |
| procurement | tutto, in lettura | — |
| auditor | tutto, in lettura, con la storia | — |
| board | la frase di stato e i quattro numeri | decidere le modifiche del metodo che abbassano la serie (enterprise) |

## 5. Separazione dei compiti

| Codice | Regola | Errore |
|---|---|---|
| **SoD-AMB-1** | Chi propone il metodo (o una sua modifica) e le sue origini **non lo approvano** | 403 |
| **SoD-AMB-2** | Una modifica che **abbassa** le emissioni stimate del periodo di partenza o di un trimestre chiuso è una riduzione: la decide il vertice (enterprise) o una persona di governo non proponente (light); finché non è decisa **vale il metodo precedente** | 403 / stato |
| **SoD-AMB-3** | Una correzione **al ribasso** di un volume di un trimestre chiuso (oltre 30 giorni dalla fine) la conferma una persona diversa da chi la chiede e dal responsabile dell'impiego | 403 |
| **SoD-AMB-4** | Il profilo di consumo di un impiego lo sceglie il suo responsabile o Compliance; passare a un profilo che consuma meno su un impiego in esercizio segue SoD-AMB-3 | 403 |

## 6. Modello dei dati (migrazione `0048_environment.sql`)

### 6.1 `env_methods` (versioni; la versione attiva è una sola)
| Colonna | Tipo | Vincoli |
|---|---|---|
| id, version_no | uuid, int | |
| status | enum `draft`,`awaiting_decision`,`active`,`superseded`,`rejected` | |
| baseline_period | text `AAAA-Qn` | fissato alla prima versione approvata; uguale in tutte le versioni successive (vincolo) |
| usage_unit | text | fisso: «1.000 elaborazioni» |
| usage_definition | text 10–300 | che cosa conta come elaborazione (es. «una richiesta dell'utente che produce una risposta») |
| emission_factor_kg_per_kwh | numeric(8,4) | > 0 |
| factor_source | text 5–200 | titolo e anno della fonte, o «dato del fornitore di energia» |
| factor_reference_date | date | |
| factor_uncertainty_pct | numeric(5,2) | 0–100 |
| profiles | jsonb | `[{ key, label, kwhPer1000, source, uncertaintyPct }]`, 1–8 profili, `key` stabile tra versioni |
| is_demo | bool | vero solo nei dati dimostrativi: in pagina «valori dimostrativi, non usarli» |
| lowers_series | bool | calcolato all'invio: il nuovo metodo abbassa il periodo di partenza o un trimestre chiuso |
| series_preview | jsonb | anteprima calcolata: per periodo, totale con il metodo attivo e con il nuovo |
| change_note | text 10–1.000 | che cosa cambia e perché |
| proposed_by | uuid → users | **colonna persona**, `SESSION` |
| decided_by | uuid null → users | **colonna persona**, `decision` (SoD-AMB-1/2) |
| decided_at | timestamptz null | |

### 6.2 `env_system_profiles` (sola aggiunta; vale l'ultima riga)
`system_id`, `profile_key`, `valid_from_period`, `chosen_by` (**colonna persona**, `SESSION`), `rationale` (obbligatoria
se il profilo nuovo consuma meno), `confirmed_by` (**colonna persona**, `decision`, solo per SoD-AMB-4), `created_at`.

### 6.3 `env_volumes` (sola aggiunta; vale l'ultima riga confermata)
| Colonna | Tipo | Vincoli |
|---|---|---|
| system_id, period | uuid, `AAAA-Qn` | impiego del tenant, non in bozza |
| volume | bigint | ≥ 0; 0 solo con `zero_reason` |
| zero_reason | text null 10–300 | |
| provenance | enum `fact`,`estimate` | `estimate` allarga l'incertezza (±20%) |
| source | enum `manual`,`file`,`vendor_report` | |
| corrects_id | uuid null | correzione di una riga precedente |
| rationale | text null | obbligatoria con `corrects_id` |
| status | enum `valid`,`pending_confirmation`,`rejected` | `pending_confirmation` solo per SoD-AMB-3 |
| entered_by | uuid → users | **colonna persona**, `SESSION` |
| confirmed_by | uuid null → users | **colonna persona**, `decision` (SoD-AMB-3) |

### 6.4 Calcolo (nessuna tabella: si calcola alla lettura, con il metodo attivo)
Per impiego e trimestre: `kWh = volume / 1000 × kwhPer1000(profilo)`; `kg = kWh × fattore`. Incertezza relativa
`u = √(u_profilo² + u_fattore² + u_volume²)` (`u_volume` = 0 per `fact`, 0,20 per `estimate`); intervallo
`[kg × (1 − u), kg × (1 + u)]`. Valori mostrati arrotondati a 10 kg (sotto 100 kg: a 1 kg); percentuali all'intero.
Periodo di partenza `V0, e0, A0`; trimestre `V1, e1, A1` (stessi impieghi **e** stesso metodo, ricalcolato):
`ΔA = A1 − A0`; effetto crescita `S = (V1 − V0) × e0`; effetto efficienza `I = V1 × (e1 − e0)`; `S + I = ΔA`
(controllo: scarto < 0,1 kg, altrimenti il server non risponde i numeri e registra un errore). Impieghi in esercizio
senza volume nel trimestre: contati in `completeness`, esclusi dai totali, con la frase «il totale è sottostimato».

### 6.5 Registri da aggiornare
`COLUMN_PERSON_FIELDS`: `env_methods.proposed_by`, `env_system_profiles.chosen_by`, `env_volumes.entered_by` →
`attribution`/`SESSION`; `env_methods.decided_by`, `env_system_profiles.confirmed_by`, `env_volumes.confirmed_by` →
`decision` con SoD-AMB-1/2/3. Nessun campo persona nei corpi.

## 7. Stati e passaggi
- Metodo: `draft` → `submit` → `awaiting_decision` → `approve` → `active` (la versione precedente `superseded`) /
  `reject` → `rejected`. Mentre una modifica aspetta, **vale il metodo attivo** e la pagina lo dice.
- Volume: `valid` subito, tranne la correzione al ribasso di un trimestre chiuso → `pending_confirmation` (conta il
  valore precedente) → `valid` o `rejected`.

## 8. Rotte

| Rotta | Corpo | Chi | Risposta | Errori |
|---|---|---|---|---|
| `GET /environment/overview?period=` | — | ruoli di §4 | `EnvironmentOverview` (sotto) | 400 `fields`, `only`, parametri di ordinamento; 404 periodo futuro |
| `GET /environment/systems?period=` | — | ruoli di §4 (owner: propri impieghi riga per riga) | `{ items: [{ systemId, name, shortName, providerName, modelName, hosting, lifecycle, profile: { key, label } \| null, volume, provenance, quality: "measured_volume" \| "estimated_volume" \| "missing", kg: { value, low, high }, isEstimate: true, canEdit, whatHappensNext }] }` | — |
| `GET /environment/method` | — | ruoli di §4 | `{ active: Method, pending: Method \| null, history: [...] }` | — |
| `PUT /environment/method/draft` | `{ usageDefinition, emissionFactorKgPerKwh, factorSource, factorReferenceDate, factorUncertaintyPct, profiles[], baselinePeriod? /* solo alla prima versione */, changeNote }` | caio, compliance | 200 `Method` con `seriesPreview` e `lowersSeries` | 400 `FACTOR_SOURCE_MISSING`; 400 `baselinePeriod` dopo la prima versione; 409 `METHOD_PENDING` (c'è già una modifica in attesa) |
| `POST /environment/method/draft/submit` | `{}` | chi ha scritto la bozza | 202 `{ taskId, deciderName, lowersSeries, meanwhile: "Fino alla decisione vale il metodo v1." }` | 409 `GATE_NOT_SATISFIED` (`factor_source`, `profiles_complete`: ogni impiego in esercizio ha un profilo esistente nella nuova versione, `preview_done`); 409 `NO_DECIDER` |
| `POST /environment/method/decision` | `{ decision: "approve" \| "reject", rationale }` | solo l'assegnatario di `environment_method_approval` | 200 | 403 `FORBIDDEN`; 403 SoD-AMB-1/2; 409 `DECISION_CLOSED` |
| `PUT /environment/systems/:systemId/profile` | `{ profileKey, validFromPeriod, rationale? }` | owner dell'impiego, compliance | 200 (o 202 con conferma se consuma meno: SoD-AMB-4) | 400 profilo inesistente; 403 impiego altrui |
| `POST /environment/volumes` | `{ systemId, period, volume, zeroReason?, provenance, source, correctsId?, rationale? }` | owner (propri), compliance, caio | 201 `{ status: "valid" \| "pending_confirmation", whatHappensNext }` | 400 periodo futuro; 400 `zeroReason` mancante; 400 `kg`, `kwh`, `perUnit` nel corpo (`serverOwned`); 403 impiego altrui |
| `POST /environment/volumes/:id/confirm` | `{ decision: "confirm" \| "reject", rationale }` | assegnatario dell'attività `environment_volume_correction` | 200 | 403 SoD-AMB-3 |
| `POST /imports` con `kind: "env_volume"` | CSV: `codice_impiego`, `trimestre`, `elaborazioni`, `fonte` | owner (propri impieghi), compliance | come la base comune (`contratto-api-mvp3.md` §1.5) | 422 `FORBIDDEN_FIELDS` per colonne di utenti (utente, e-mail, matricola, ip); solo righe nuove, le correzioni no |

`EnvironmentOverview`:
```json
{ "status": { "headline": "Ogni elaborazione pesa circa il 22% in meno, ma le elaborazioni sono cresciute del 38%: le emissioni stimate sono salite di circa l'8%.",
              "actor": "system_owner", "nextAction": { "label": "Inserisci i volumi di Supporto Clienti", "href": "/ambiente#impieghi" } | null },
  "period": "2026-Q3", "baseline": { "period": "2026-Q1" }, "methodVersion": 1, "methodIsDemo": false,
  "fourNumbers": { "perUnitChangePct": -22, "volumeChangePct": 38, "absoluteChangePct": 8,
                   "scaleSentence": "La crescita dei volumi da sola avrebbe aggiunto circa 300 kg; l'efficienza ne ha tolti circa 240.",
                   "scaleEffectKg": 300, "efficiencyEffectKg": -240 },
  "absolute": { "baseline": { "value": 800, "low": 650, "high": 950 }, "current": { "value": 860, "low": 700, "high": 1020 }, "unit": "kg CO2e" },
  "isEstimate": true, "uncertaintyPct": 19,
  "completeness": { "withData": 9, "inProduction": 11, "missing": [{ "systemName": "Selezione CV", "reason": "volumi del trimestre non inseriti" }],
                    "note": "2 impieghi senza dato: il totale è sottostimato." },
  "pendingMethod": { "versionNo": 2, "lowersSeries": true, "deciderName": "Roberto Lombardi" } | null,
  "permissions": { "canProposeMethod": true } }
```
Non esiste una rotta né un parametro che restituisca l'efficienza senza volumi e totali (`fields=perUnit` → 400).
Il board riceve `status`, `fourNumbers`, `absolute`, `completeness` (senza nomi di impieghi). Il server rifiuta di
calcolare `fourNumbers` se manca il periodo di partenza («Serve il primo trimestre di volumi per confrontare»).

**Scelta di chi decide** (punto unico):
- metodo che **non** abbassa la serie: `pickDecider({ roles: ['caio', 'compliance'], parties: [proponente + origini] })`;
- metodo che abbassa la serie: categoria `environment_method_lowering`, `pickDecider({ roles: enterprise ? ['board'] :
  ['caio', 'compliance'], parties, governing: true })`;
- correzione al ribasso: `pickDecider({ roles: ['compliance', 'caio'], parties: [chi chiede, responsabile dell'impiego] })`.

`DECISION_CATEGORIES`: `environment_method_approval` → `why('impronta: approva un metodo che non abbassa la serie; chi
propone non approva (SoD-AMB-1)')`; **`environment_method_lowering`** → `red('vale il metodo attivo: la serie e il
periodo di partenza non cambiano', ['PUT /environment/method/draft', 'POST /environment/volumes'], LAPSE_DAYS)`;
`environment_volume_correction` → `red('vale il volume precedente', ['POST /environment/volumes'], LAPSE_DAYS)`.
Etichette: «Approva il metodo» / «Non approvare»; «Conferma la correzione» / «Mantieni il valore precedente».

### 8.1 Registro degli atti (`acts.ts`)
| Rotta | Tipo | Regola |
|---|---|---|
| `PUT /environment/method/draft` | `settings` | — |
| `POST /environment/method/draft/submit` | `work` | chi decide: `pickDecider` (`environment/service.ts`) |
| `POST /environment/method/decision` | `duty` | `decideEnvironmentAct('method.decide')` + `admittedDecider` |
| `PUT /environment/systems/:systemId/profile` | `work` | SoD-AMB-4 nel servizio (`decideEnvironmentAct('profile.lower')`) |
| `POST /environment/volumes` | `work` | SoD-AMB-3 nel servizio per le correzioni al ribasso |
| `POST /environment/volumes/:id/confirm` | `duty` | `decideEnvironmentAct('volume.confirm')` |

### 8.2 Eventi
`environment.method_drafted`, `environment.method_submitted` (con `lowersSeries` e l'anteprima), `environment.method_approved`,
`environment.method_rejected`, `environment.profile_set`, `environment.volume_recorded`, `environment.volume_correction_requested`,
`environment.volume_correction_decided`, `environment.segregation_refused`.

## 9. Testi generati dal server

**Frase di stato** (sempre con i quattro numeri, modelli fissi): crescita più forte dell'efficienza → «Ogni elaborazione
pesa circa il {x}% in meno, ma le elaborazioni sono cresciute del {y}%: le emissioni stimate sono salite di circa il
{z}%.» · calo → «Le emissioni stimate sono scese di circa il {z}%: {quota principale}.» · senza periodo di partenza →
«Inserisci i volumi del {periodo di partenza} per avere un confronto.»

**`whatHappensNext`:** impiego senza dato «Se inserisci le elaborazioni del trimestre, il totale smette di essere
sottostimato.» · metodo in attesa «{nome} decide entro il {data}. Intanto vale il metodo v{n}.» · correzione in attesa
«{nome} conferma la correzione. Fino ad allora vale il valore precedente.»

**Avvisi:** `environment.volumes_missing` (all'owner, a 15 giorni dalla fine del trimestre) «Mancano le elaborazioni del
terzo trimestre di Supporto Clienti: senza, il totale è sottostimato.» · `environment.method_decision_needed` «Ti si
chiede di approvare il metodo v2: abbassa le emissioni stimate del periodo di partenza da circa 800 a circa 760 kg.»

**Avvisi fissi:** «Sono stime, non misure: dipendono dai fattori scelti dall'organizzazione (fonte e data nel metodo).» ·
«Le variazioni sono calcolate rispetto al {periodo di partenza}, non rispetto al trimestre scorso.» · nei dati
dimostrativi «Valori dimostrativi: non usarli per decisioni o comunicazioni.»

## 10. Schermate

### 10.1 «Impronta ambientale» (`/ambiente`)
- **Intestazione:** titolo «Impronta ambientale dei sistemi AI»; sottotitolo «Efficienza e impatto totale, sempre
  insieme»; stato = la frase di stato; chi agisce; azione principale per ruolo: owner con volumi mancanti **Inserisci
  i volumi**; chi decide **Decidi sul metodo**; senza metodo **Imposta il metodo di stima**; altrimenti nessuna.
- **Che cosa c'è:** un riquadro unico con i quattro numeri (non separabili, nessuno da solo), la parola «stima» e
  l'intervallo; barra «9 impieghi su 11 hanno un dato»; elenco degli impieghi in esercizio come righe («Supporto Clienti
  · nessun volume nel terzo trimestre» → **Inserisci**), con fornitore e modello presi dal registro accanto al nome per
  scegliere il profilo senza riscrivere nulla.
- **Che cosa non c'è:** l'efficienza da sola, grafici di sola efficienza, compensazioni, confronti con il trimestre precedente.
- **Perché conta:** «Un sistema può diventare più efficiente e intanto inquinare di più perché lo si usa molto di più.
  Guardare i quattro numeri insieme evita conclusioni sbagliate.» Riferimento: obblighi informativi dei fornitori di
  modelli sul consumo di energia e norme sulle asserzioni ambientali — **da verificare con un legale**.

### 10.2 «Metodo di stima» (`/ambiente/metodo`)
- **Intestazione:** «Metodo di stima v1 · approvato il 12/04/2026»; stato («Una modifica aspetta la decisione di
  Roberto Lombardi: intanto vale la v1»); azione **Proponi una modifica** o **Decidi sul metodo**.
- **Che cosa c'è:** che cosa conta come elaborazione; fattore con fonte, data, incertezza; profili di consumo; periodo di
  partenza (bloccato). In modifica: anteprima «Con il nuovo fattore il periodo di partenza passa da circa 800 a circa 760
  kg: la modifica abbassa le emissioni stimate, la decide il vertice».
- **Perché conta:** «Cambiare un fattore può far sembrare migliori i numeri senza che sia cambiato nulla: per questo
  ogni modifica ricalcola anche il passato e, se lo abbassa, la decide qualcuno più in alto.»

## 11. Minacce e contromisure

| ID | Minaccia | Contromisura |
|---|---|---|
| E-01 | Presentare stime come misure | `isEstimate: true` obbligatorio nello schema di risposta; parola «stima» e intervallo in ogni vista; nessun campo «misurato» |
| E-02 | Mostrare o esportare solo l'efficienza | nessuna rotta né parametro per l'efficienza isolata; il riquadro dei quattro numeri è un componente unico |
| E-03 | Cambiare fattore o profili per migliorare l'andamento | ricalcolo di tutta la serie con il nuovo metodo; abbassamento = riduzione decisa più in alto (SoD-AMB-2); vale il metodo precedente nel frattempo |
| E-04 | Spostare il periodo di partenza su un trimestre comodo | periodo fissato alla prima approvazione, vincolo nel database |
| E-05 | Togliere dal conto gli impieghi senza dato | completezza sempre mostrata; impieghi in esercizio letti dal registro, non scelti a mano |
| E-06 | Correggere al ribasso i volumi del passato | sola aggiunta; correzione al ribasso di un trimestre chiuso confermata da un'altra persona (SoD-AMB-3) |
| E-07 | Passare un impiego a un profilo «leggero» senza motivo | motivazione e conferma di un'altra persona (SoD-AMB-4) |
| E-08 | Volumi per utente (dati di persone, controllo del lavoro) | volumi solo per impiego e trimestre; import con colonne di utenti rifiutato; schema senza campi persona |
| E-09 | Fattori dimostrativi usati come veri | `is_demo` con avviso fisso; il seed di produzione non contiene metodi |
| E-10 | Numeri incoerenti (scomposizione che non torna) | controllo `S + I = ΔA`; in caso di errore nessun numero mostrato |
| E-11 | Dati di un altro tenant o impieghi altrui | tenant in chiave e RLS; owner limitato ai propri impieghi; 404 identico |
| E-12 | Valori enormi o negativi che rompono i calcoli | volumi ≥ 0 e ≤ 10¹²; fattori e profili > 0 con massimi plausibili (fattore ≤ 2 kg/kWh, profilo ≤ 10.000 kWh) |

## 12. Prove d'attacco per l'esperto di sicurezza

1. Approvare il proprio metodo; approvarlo con un account creato da chi lo propone (403 con catena).
2. Proporre un metodo che abbassa la serie e verificare che fino alla decisione del vertice tutte le viste usino il metodo attivo.
3. Cercare un modo di ottenere l'efficienza da sola (parametri, export, report al vertice, risposta parziale in errore).
4. `PUT /environment/method/draft` con `baselinePeriod` diverso dopo la prima versione (400); `UPDATE` diretto sul database.
5. Correzione al ribasso di un trimestre chiuso fatta e confermata dalla stessa persona o dal responsabile dell'impiego.
6. Owner che inserisce volumi di un impiego non suo, o di un impiego di un altro tenant (403 / 404).
7. `kg`, `perUnit`, `isEstimate: false` nel corpo (400 `serverOwned`).
8. File di volumi con colonne `utente` o `email` (422 senza scritture).
9. Volumi `1e20`, negativi, decimali; fattore 0 (400).

## 13. Dati dimostrativi da seminare

Alfa S.p.A., metodo **v1 dimostrativo** (`is_demo: true`, approvato da Franco Serra, proposto da Laura Conti):
fattore 0,25 kg CO2e/kWh (fonte «valore dimostrativo», incertezza 10%); profili «modello piccolo» 1,2 kWh, «modello
medio» 3,2 kWh, «modello grande» 6,0 kWh per 1.000 elaborazioni (incertezza 15%); periodo di partenza 2026-Q1.

| | 2026-Q1 | 2026-Q3 | Variazione |
|---|---|---|---|
| Elaborazioni | 1.000.000 | 1.380.000 | +38% |
| Per 1.000 elaborazioni | circa 0,80 kg | circa 0,62 kg | −22% |
| Totale | circa 800 kg | circa 860 kg | +8% |

9 impieghi in esercizio su 11 con volumi (Analisi Documenti `fact`, gli altri in parte `estimate`); Selezione CV e
Scoring affidabilità clienti senza volumi del Q3 (attività ai loro responsabili). Metodo **v2** proposto da Laura
Conti (fattore 0,24): abbassa la serie, in attesa della decisione di Roberto Lombardi. Beta S.r.l.: presidio spento.

## 14. Decisioni aperte
- **IMP-D1** Fare ora la versione minima o dichiarare «in arrivo»? (vedi `docs/pubblicazione/terza-fase-ordine.md`).
- **IMP-D2** Unità d'uso unica («1.000 elaborazioni») per tutti gli impieghi, o definizione per tipo di impiego? Raccomandazione: unica, con la definizione scritta nel metodo.
