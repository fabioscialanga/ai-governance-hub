# Contratto API — «Collegamenti con altri sistemi» (connettori e automazioni) — versione finale **col-0.1.3** (§15)

> **col-0.1.3 (12 dicembre 2026, giro 23).** I permessi seguono gli atti: con la sola intestazione dimostrativa
> (`X-Demo-User`, nessuna sessione) `permissions.canDecide`, `canTest`, `canChangeDestination`, `canChangeEvents`,
> `canSubmit`, `canResume` e `canCreate` sono `false` (gli atti risponderebbero `403 … reason: 'session_required'`).
> `canRevoke` resta com'era (scollegare è protettivo). Forma della risposta invariata.
>
> **col-0.1.2 (12 dicembre 2026, giro 22, residuo di T-223).** Anche la **decisione** su un collegamento richiede una
> sessione vera, da ogni rotta: `POST /integrations/:id/decision` e `POST /tasks/:id/decision` sull'attività
> `integration_approval`. Con la sola intestazione dimostrativa → `403 FORBIDDEN` `details.reason: 'session_required'`
> (prima della regola SoD-COL-1). Con la sessione valgono le regole di sempre (SoD-COL-1, solo l'assegnatario).

> **col-0.1.1 (11 dicembre 2026, giro 21 T-223).** Creare (`POST /integrations`), cambiare indirizzo
> (`PUT …/destination`) o avvisi (`PUT …/events`), provare (`POST …/test`), chiedere l'approvazione (`POST …/submit`) e
> riprendere (`POST …/resume`) richiedono una **sessione vera** (e-mail e password) con autenticazione recente: con la
> sola intestazione dimostrativa → `403 FORBIDDEN` `details.reason: 'session_required'`; senza autenticazione `401`.
> Decisione e revoca restano come prima (la decisione passa anche da `/tasks/:id/decision`).

10 dicembre 2026 · MVP 3, terza fase · si aggiunge a `contratto-api.md` (0.10.2), `contratto-api-auth.md` e
`contratto-api-mvp3.md`, che non cambiano. Progetto di partenza: `docs/analisi/10-mvp3/07-connettori-e-automazioni.md`
(qui ridotto alla versione minima). Migrazione riservata: **`0046_integrations.sql`**. Codice previsto:
`backend/src/integrations/`.

Convenzioni identiche a `contratto-api-iniziative.md` (§ intestazione): prefisso `/api/v1`, errori `{ error: { code,
message, details } }`, schema chiuso, `rationale` 10–5.000, permessi in `permissions`, 404 identico per altri tenant,
403 `SEGREGATION_OF_DUTIES` con `details.rule` registrato.

---

## 1. Scopo in tre righe, e che cosa NON fa

1. Manda **avvisi brevi** nella chat aziendale dell'organizzazione (un canale di Teams o di Slack) quando c'è una
   decisione da prendere o una scadenza vicina, così le decisioni non restano ferme.
2. L'indirizzo segreto del canale lo custodisce la piattaforma: **non si rilegge mai**, si può solo sostituire o cancellare.
3. Un collegamento parte solo dopo l'approvazione di una persona diversa da chi l'ha chiesto, e si stacca con un clic.

**Non fa:** non riceve nulla da sistemi esterni (nessun indirizzo pubblico in ingresso); non legge le chat; non scrive
dati nella piattaforma; non manda nomi di persone, titoli, motivazioni, contenuti di documenti; non chiude, approva o
decide niente da solo; non si collega a sistemi HR, di ticketing, contabili o documentali.

### Perché «solo in uscita» e non «solo importazione di file»
L'importazione di file **esiste già** (base comune, `POST /imports`, `contratto-api-mvp3.md` §1.5): le altre funzioni
della terza fase la usano aggiungendo i propri tipi (costi, aggregati di questionario, volumi). Il passo minimo che manca
davvero è l'uscita verso la chat: poco codice, molto utile, nessun dato che entra. Ricevere da sistemi esterni
(firma dei messaggi, sincronizzazioni, proposte da confermare) è il passo successivo e sta in «dopo».

## 2. Versione minima e «dopo»

| Nella versione minima (col-0.1.0) | Dopo |
|---|---|
| Collegamento in uscita verso un canale della chat aziendale (due tipi: `teams`, `slack`) | Messaggi diretti alle singole persone; altri canali (posta, SMS) |
| Quattro avvisi a elenco chiuso, testo fisso scritto dal server | Avvisi configurabili per presidio, riepilogo giornaliero |
| Indirizzo segreto cifrato, mai restituito, sostituibile solo con nuova approvazione | Rotazione programmata, archivio dei segreti esterno alla base dati |
| Richiesta → messaggio di prova → approvazione di un'altra persona → attivo | Revisione di sicurezza come passo separato, revisione del DPO per i collegamenti con dati di persone |
| Pausa automatica dopo 3 invii falliti; «Scollega» immediato | Riautorizzazione guidata |
| Registro degli invii (90 giorni) con il testo esatto inviato | Indicatori «collegamenti funzionanti», «freschezza dei dati» |
| — | **In ingresso**: indirizzo firmato (HMAC con marca temporale e numero usa-e-getta), sistema HR, directory degli utenti, ticketing, contabilità, archivio documentale; mappatura dei campi a elenco chiuso; coda di proposte da confermare; regola «automatico solo ciò che non può migliorare un indicatore» |

## 3. Presidio, attivazione, menu

- Chiave del presidio: **`integrations`** (già usata dalla scheda `hr_sync`), etichetta «Collegamenti con altri
  sistemi», `governance: false`. Funzione dichiarata: `features: ["outbound_chat"]`.
- Presidio spento → 409 `MODULE_INACTIVE` `details: { module: 'integrations' }`; spegnere ferma subito gli invii (come
  «Scollega» per tutti, ma i segreti restano finché non si scollega).
- Menu: gruppo **«Organizzazione»**, voce **«Collegamenti con altri sistemi»** → `/collegamenti`, icona `plug`,
  `module: 'integrations'`, `feature: 'outbound_chat'`, `roles: ['caio', 'security']`, `orAdmin: true`.
  Nel testo a schermo non si usa «connettore», «webhook» né «integrazione»: si dice «collegamento» e «indirizzo del canale».

## 4. Ruoli: chi vede e chi fa

| Chi | Vede | Può fare |
|---|---|---|
| Amministratore degli accessi (flag `admin`, autenticazione recente) | tutti i collegamenti, registro degli invii | chiedere un collegamento, scegliere gli avvisi, inviare la prova, sostituire l'indirizzo, scollegare, riprendere dopo una pausa |
| security | come sopra | **approvare** (se non ha chiesto né modificato), scollegare |
| caio | come sopra | approvare (se non ha chiesto né modificato), scollegare |
| compliance, board | solo l'elenco (tipo, stato, avvisi) | approvare **solo** come riserva in light, quando nessun security o CAIO è ammesso |
| altri ruoli | niente (403 sulla pagina, voce di menu assente) | — |

## 5. Separazione dei compiti

| Codice | Regola | Errore |
|---|---|---|
| **SoD-COL-1** | Chi ha chiesto il collegamento, chi ne ha cambiato l'indirizzo o gli avvisi e le loro origini (`origins.ts`) **non lo approvano** | 403 |
| **SoD-COL-2** | Ogni cambio di indirizzo o **aggiunta** di un avviso riporta il collegamento in attesa di approvazione (toglierne uno no: riduce ciò che esce) | — (stato) |
| **SoD-COL-3** | Nessun avviso può contenere testo scritto da persone o dati di persone: il testo lo compone solo il server da un modello fisso | 400 se il corpo prova a passarne |
| **SoD-COL-4** | Scollegare è sempre possibile a chi è ammesso, senza seconda persona (riduce l'esposizione) | — |

## 6. Modello dei dati (migrazione `0046_integrations.sql`)

### 6.1 `integration_connections`
| Colonna | Tipo | Vincoli e note |
|---|---|---|
| id | uuid pk | |
| code | text | `COL-NN` per tenant |
| kind | enum `chat_channel` | unico valore nella versione minima |
| provider | enum `teams`, `slack` | decide l'elenco degli host ammessi |
| label | text 3–60 | nome scelto dall'organizzazione («Canale governo AI») |
| destination_host | text | solo l'host, per mostrarlo (es. «…webhook.office.com»); calcolato dal server |
| secret_ciphertext | bytea null | indirizzo completo cifrato (AES-256-GCM), `null` dopo lo scollegamento |
| secret_nonce | bytea null | |
| secret_fingerprint | text null | ultime 4 cifre dell'impronta SHA-256 dell'indirizzo: per riconoscerlo senza vederlo |
| key_version | smallint | versione della chiave di cifratura della piattaforma |
| events | text[] | sottoinsieme di `decision_waiting`, `deadline_soon`, `overdue`, `incident_new` |
| status | enum `draft`,`awaiting_approval`,`active`,`paused`,`rejected`,`revoked` | |
| last_change_by | uuid → users | **colonna persona**, `SESSION` (chi ha cambiato indirizzo o avvisi per ultimo) |
| changed_by_all | uuid[] | **colonna persona**, `SESSION`, in sola aggiunta: tutti quelli che hanno chiesto o modificato dall'ultima approvazione (SoD-COL-1) |
| requested_by | uuid → users | **colonna persona**, `SESSION` |
| approved_by | uuid null → users | **colonna persona**, `decision` (SoD-COL-1 dal punto unico) |
| revoked_by | uuid null → users | **colonna persona**, `SESSION` |
| last_test_ok_at | timestamptz null | ultima prova riuscita **dopo** l'ultimo cambio |
| consecutive_failures | smallint | 3 → `paused` |
| version | int | 409 `CONNECTION_STATE_CHANGED` |
| created_at, approved_at, revoked_at | timestamptz | |

Vincoli: massimo **5** collegamenti non revocati per tenant (409 `CONNECTION_LIMIT`). Il ruolo `agh_app` non ha `SELECT`
su `secret_ciphertext` fuori dalla funzione di invio: la colonna si legge solo con la funzione del database
`agh_connection_secret(tenant_id, id)` (`SECURITY DEFINER`, registra la lettura nell'evento tecnico dell'invio).

### 6.2 `outbound_deliveries` (sola aggiunta per le righe, aggiornamento solo dello stato dal processo di invio)
`id`, `connection_id`, `event_kind`, `text` (testo esatto inviato, ≤ 400 caratteri, composto dal server), `link_path`
(sempre una pagina della piattaforma: `/attivita` o `/incidenti`), `status` (`queued`,`sent`,`failed`,`cancelled`),
`attempts` (max 3), `error_class` (`timeout`,`refused`,`http_4xx`,`http_5xx`,`redirect`,`address_not_allowed`,
`dns_failed`), `created_at`, `sent_at`. Conservazione 90 giorni (giro automatico). Nessun indirizzo, nessuna risposta
del destinatario salvata.

### 6.3 Configurazione della piattaforma (non del tenant)
`OUTBOUND_ALLOWED_HOSTS`: per ogni `provider` l'elenco degli host ammessi (corrispondenza esatta o sottodominio con
confine di etichetta), fissato da chi installa la piattaforma; il tenant **non** lo cambia. La chiave di cifratura sta
nella configurazione segreta del server (variabile d'ambiente o archivio dei segreti), mai nella base dati, mai nei log.
In modalità dimostrativa e nei test l'invio è **simulato**: il testo va solo in `outbound_deliveries` con
`status: "sent"` e nessuna connessione di rete.

### 6.4 Registri da aggiornare
- `COLUMN_PERSON_FIELDS`: `integration_connections.requested_by`, `.last_change_by`, `.changed_by_all`,
  `.revoked_by` → `attribution` / `RULES.SESSION`; `.approved_by` → `decision` («SoD-COL-1, punto unico»).
- Nessun campo persona nei corpi delle rotte.

## 7. Stati e passaggi

```
draft ──(prova riuscita)──► submit ──► awaiting_approval ──approve──► active ──3 invii falliti──► paused ──resume──► active
                                             │  reject ──► rejected            │ cambio indirizzo o nuovo avviso
                                             ▼                                 ▼
                                      (modifiche → draft)               awaiting_approval (gli invii si fermano)
 qualunque stato ──revoke──► revoked (segreto cancellato, coda annullata; definitivo: per ricollegare se ne crea uno nuovo)
```

## 8. Rotte

| Rotta | Corpo | Chi | Risposta | Errori |
|---|---|---|---|---|
| `GET /integrations` | — | admin, caio, security (compliance e board: forma ridotta) | `{ status: { headline, actor, nextAction }, items: [ConnectionRow], allowedProviders: [{ provider, label, hostsHint }], permissions: { canCreate } }` | 403 altri ruoli |
| `GET /integrations/:id` | — | come sopra | `Connection` (senza segreto) + `deliveries` (ultime 50) | 404 |
| `POST /integrations` | `{ provider, label, destinationUrl, events[] }` | admin (autenticazione recente) | 201 `Connection` (`draft`) | 400 `DESTINATION_NOT_ALLOWED` (`details.reason`: `not_https`, `host_not_allowed`, `ip_literal`, `userinfo`, `port`, `too_long`); 400 evento fuori elenco; 409 `CONNECTION_LIMIT` |
| `PUT /integrations/:id/destination` | `{ destinationUrl, version }` | admin | 200 → torna `draft`, `last_test_ok_at = null` | come sopra; 409 `CONNECTION_REVOKED` |
| `PUT /integrations/:id/events` | `{ events[], version }` | admin | 200; con un avviso in più → `draft` (SoD-COL-2) | 400; 409 |
| `GET /integrations/:id/destination` | — | nessuno | **405 `METHOD_NOT_ALLOWED`** sempre | — |
| `POST /integrations/:id/test` | `{}` | admin | 200 `{ delivered: boolean, errorClass, text }` | 429 `TEST_RATE_LIMITED` (3 all'ora); 409 `CONNECTION_REVOKED` |
| `POST /integrations/:id/submit` | `{ version }` | admin | 202 `{ status: "awaiting_approval", taskId, deciderName, whatHappensNext }` | 409 `GATE_NOT_SATISFIED` (`test_delivered` «Messaggio di prova arrivato dopo l'ultimo cambio», `events_listed` «Almeno un avviso scelto»); 409 `NO_DECIDER` |
| `POST /integrations/:id/decision` | `{ decision: "approve" \| "reject", rationale }` | solo l'assegnatario dell'attività `integration_approval` | 200 `{ status, whatHappensNext }` | 403 `FORBIDDEN`; 403 SoD-COL-1; 409 `GATE_NOT_SATISFIED` (ricontrollato); 409 `DECISION_CLOSED` |
| `POST /integrations/:id/resume` | `{ rationale }` | admin, caio | 200 → `active` (con una prova riuscita fatta dal server prima) | 409 se non `paused`; 409 `GATE_NOT_SATISFIED` se la prova fallisce |
| `POST /integrations/:id/revoke` | `{ rationale }` | admin, caio, security | 200 `{ status: "revoked", cancelledDeliveries }` | 409 `CONNECTION_REVOKED` |

`ConnectionRow` = `{ id, code, label, provider, providerLabel, destinationHint: "…webhook.office.com · …a91f", events:
[{ key, label }], status, statusLabel, sentence, lastSentAt, failures, whatHappensNext, myTurn, permissions }`.
Il campo `destinationUrl` **non compare mai** in una risposta, in un evento, in un messaggio d'errore o nei log (anche
in caso di errore di validazione: `details` dice il motivo, non ripete l'indirizzo).

**Scelta di chi approva:** `pickDecider({ roles: ['security', 'caio'], parties: changed_by_all + origini })`; in light,
se nessuno è ammesso, `['compliance', 'board']`; altrimenti 409 `NO_DECIDER` con `details.need`. Categoria di decisione
nuova `integration_approval` in `DECISION_CATEGORIES`: `why('collegamenti: approva l'uscita di avvisi senza dati di
persone; chi chiede o modifica non approva (SoD-COL-1)')`. Etichette: «Approva il collegamento» / «Non approvare».

**Il processo di invio** (giro automatico, ogni minuto, con il tenant esplicito in ogni passo):
1. Gli eventi del motore (nuova attività di decisione, scadenza a 3 giorni lavorativi, scadenza superata, nuovo incidente
   da classificare) creano una riga `queued` per ogni collegamento `active` che li ha scelti. Massimo 30 avvisi all'ora
   per collegamento: oltre, un solo avviso «Ci sono altre N novità: aprile nella piattaforma».
2. Invio: indirizzo decifrato in memoria solo per la durata della richiesta; **solo HTTPS**, porta 443, nessun
   reindirizzamento seguito (un 3xx è un errore `redirect`); risoluzione del nome a ogni invio e rifiuto se **anche uno**
   degli indirizzi è privato, di loopback, link-local, riservato, CGNAT, multicast o IPv6 locale/mappato; connessione
   all'indirizzo risolto (niente seconda risoluzione: difesa dal cambio di DNS) con verifica del certificato sul nome;
   tempo massimo 5 s per la connessione e 10 s in tutto; risposta letta al massimo per 4 KB e scartata.
3. Tre fallimenti consecutivi → `paused`, avviso all'amministratore e al CAIO; le righe in coda da più di 24 ore → `cancelled`.

### 8.1 Registro degli atti (`acts.ts`)
| Rotta | Tipo | Regola |
|---|---|---|
| `POST /integrations` | `admin` | flag amministratore, autenticazione recente |
| `PUT /integrations/:id/destination`, `PUT /integrations/:id/events` | `admin` | SoD-COL-2 nel servizio |
| `POST /integrations/:id/test` | `admin` | limite di frequenza |
| `POST /integrations/:id/submit` | `admin` | chi decide: `pickDecider` (`integrations/service.ts`) |
| `POST /integrations/:id/decision` | `duty` | `decideIntegrationAct('connection.approve')` + `admittedDecider` (SoD-COL-1) |
| `POST /integrations/:id/resume` | `admin` | riprende senza cambiare indirizzo né avvisi |
| `POST /integrations/:id/revoke` | `duty` | `decideIntegrationAct('connection.revoke')`: riduce l'esposizione, ammesso a ogni ruolo previsto (SoD-COL-4) |

`NOT_DUTY_REVIEWED`: `POST /integrations/:id/resume` «riprende un collegamento già approvato dopo una pausa tecnica;
indirizzo e avvisi non cambiano, una prova riuscita è condizione».

### 8.2 Eventi
`integration.requested`, `integration.destination_replaced` (solo l'impronta nuova), `integration.events_changed`,
`integration.test_sent` (esito), `integration.submitted`, `integration.approved`, `integration.rejected`,
`integration.paused` (classe d'errore), `integration.resumed`, `integration.revoked` (con motivazione),
`integration.secret_read` (evento tecnico per ogni decifratura: collegamento, ora, motivo «invio» o «prova»),
`integration.segregation_refused`.

## 9. Testi generati dal server

**Testo degli avvisi in uscita (unico modello, nessun campo libero):**
- `decision_waiting`: «AI Governance Hub — C'è una decisione da prendere ({presidio}). Scadenza: {data}. Apri le tue attività: {link}»
- `deadline_soon`: «AI Governance Hub — Una scadenza arriva tra 3 giorni lavorativi ({presidio}). Apri: {link}»
- `overdue`: «AI Governance Hub — Una scadenza è passata ({presidio}). Apri: {link}»
- `incident_new`: «AI Governance Hub — È stato segnalato un incidente da classificare. Apri: {link}»
- prova: «AI Governance Hub — Messaggio di prova: il collegamento con questo canale funziona.»
`{presidio}` è l'etichetta del presidio («Incidenti», «Fornitori»…); `{link}` l'indirizzo pubblico della piattaforma più
`/attivita` o `/incidenti`. Mai nomi di persone, nomi di impieghi, titoli, motivazioni.

**`whatHappensNext`:** `draft` «Invia il messaggio di prova: quando arriva nel canale, chiedi l'approvazione.» ·
`awaiting_approval` «{nome} ({ruolo}) decide entro il {data}. Finché non approva non parte nessun avviso.» · `active`
«Gli avvisi scelti partono da soli. Puoi scollegare in qualunque momento.» · `paused` «Tre invii non sono riusciti
({motivo}): controlla l'indirizzo del canale e riprendi.» · `revoked` «Scollegato: l'indirizzo è stato cancellato. Per
ricollegare serve un nuovo collegamento.»

**Avvisi interni:** `integration.decision_needed` «Ti si chiede di approvare il collegamento «Canale governo AI» verso un
canale della chat aziendale. Usciranno solo 2 tipi di avviso, senza nomi.» · `integration.paused` «Il collegamento
«Canale governo AI» è in pausa: tre invii non sono riusciti.»

**Conferma di «Scollega»:** «Scollegando, la piattaforma smette subito di inviare e cancella l'indirizzo del canale.
Gli avvisi già inviati restano nel canale.»

## 10. Schermate

### 10.1 «Collegamenti con altri sistemi» (`/collegamenti`) — unica schermata, con una finestra
- **Intestazione:** titolo «Collegamenti con altri sistemi»; stato in una frase («1 collegamento attivo · 1 aspetta la
  tua approvazione»); chi agisce; **un'azione principale**: approvatore → **Decidi il collegamento**; amministratore con
  collegamento in pausa → **Controlla il collegamento**; amministratore senza collegamenti → **Collega un canale della
  chat**; altrimenti nessuna.
- **Che cosa c'è:** una riga per collegamento come frase («Canale governo AI · chat aziendale · attivo · ultimo avviso
  oggi alle 9:12»), con `NextStepLine` sulla riga che aspetta qualcuno; pulsante **Scollega** su ogni riga attiva.
  Ripiegato: «Che cosa è stato inviato» (registro con il testo esatto).
- **Finestra «Collega un canale»**, tre passi nella stessa finestra: (1) dove: tipo di chat e indirizzo del canale, con
  la frase «L'indirizzo è segreto: dopo il salvataggio non si potrà più leggere, solo sostituire»; (2) che cosa: quattro
  caselle con **l'anteprima esatta** del messaggio sotto ciascuna; (3) **Invia una prova** → «È arrivato nel canale?» →
  **Chiedi l'approvazione**.
- **Che cosa non c'è:** l'indirizzo in chiaro, la scelta del testo, collegamenti in ingresso.
- **Perché conta:** «Gli avvisi nella chat accorciano i tempi delle decisioni. Escono solo frasi fisse, senza nomi né
  contenuti, perché il canale è di un fornitore esterno e lo leggono molte persone.» Riferimento: trasferimento di dati
  verso fornitori di servizi (anche fuori dall'Unione europea) e contenuto minimo dei messaggi — **da verificare con un legale**.

## 11. Minacce e contromisure

| ID | Minaccia | Contromisura |
|---|---|---|
| C-01 | Richieste verso indirizzi interni (metadati del cloud, servizi locali): falsificazione delle richieste dal server | solo HTTPS e porta 443; host da elenco della piattaforma; niente IP scritti come numeri (anche in forme decimali, ottali, IPv6); ogni indirizzo risolto controllato; connessione all'IP verificato |
| C-02 | Cambio del DNS tra controllo e connessione | una sola risoluzione per invio e connessione a quell'IP con verifica del certificato sul nome |
| C-03 | Reindirizzamento verso un indirizzo interno | nessun reindirizzamento seguito (3xx = errore) |
| C-04 | Lettura dell'indirizzo segreto (rotta, risposta, log, export, evento, messaggio d'errore) | cifratura con chiave fuori dalla base dati; colonna non leggibile dall'utente applicativo; 405 sulla lettura; solo impronta di 4 cifre a schermo; test che cercano l'indirizzo di prova in log ed eventi |
| C-05 | Un amministratore malintenzionato invia gli avvisi a un canale proprio di un'altra organizzazione (host ammesso) | approvazione di un'altra persona (SoD-COL-1) con origini; nuova approvazione a ogni cambio; contenuto senza dati: il danno è limitato a «c'è una decisione nel presidio X» |
| C-06 | Fuga di informazioni nel testo (nomi, titoli di incidenti) | modello unico del server, nessun campo libero (SoD-COL-3); test sul contenuto di ogni tipo di avviso |
| C-07 | Inondazione del canale o uso della piattaforma come amplificatore | massimo 30 avvisi l'ora per collegamento, 5 collegamenti per tenant, 3 prove l'ora |
| C-08 | Scollegamento che non ferma gli invii già in coda | revoca nella stessa transazione: segreto a `null`, righe `queued` → `cancelled`; il processo rilegge lo stato prima di ogni invio |
| C-09 | Collegamento o invio di un altro tenant | tenant nella chiave e in RLS; processo di invio con tenant esplicito (SEC-41); 404 identico |
| C-10 | Una risposta del destinatario malevola (corpi enormi, lenti) blocca il processo | tempi massimi, lettura limitata a 4 KB, risposta scartata |
| C-11 | Una pausa o un errore di invio cambia indicatori o stati | gli invii non scrivono nulla fuori da `outbound_deliveries` e dallo stato del collegamento |
| C-12 | Chiave di cifratura compromessa o persa | `key_version` per la rotazione; procedura di ricifratura documentata; senza chiave i collegamenti vanno in pausa, non inviano in chiaro |

## 12. Prove d'attacco per l'esperto di sicurezza

1. `destinationUrl` con: `http://`, `https://169.254.169.254/`, `https://[::ffff:127.0.0.1]/`, `https://2130706433/`,
   `https://host-ammesso@attaccante.example/`, `https://host-ammesso.attaccante.example/`, porta 8443, nome che risolve a
   `10.0.0.5`, nome che cambia risoluzione tra due richieste, server che risponde 302 verso `http://localhost`.
2. Cercare l'indirizzo segreto in: `GET /integrations/:id`, errori di validazione, `GET /audit-trail`, eventi tecnici,
   log del server, export, risposta della prova.
3. Approvare il proprio collegamento; approvarlo con un account invitato o nominato da chi l'ha chiesto (403 con catena).
4. Dopo l'approvazione, cambiare l'indirizzo o aggiungere un avviso e verificare che non parta nulla prima della nuova approvazione.
5. Inserire un titolo di incidente con nome di persona e verificare che non compaia nel testo inviato.
6. Scollegare mentre ci sono 100 avvisi in coda: nessuno deve partire dopo la risposta 200.
7. Usare l'id di un collegamento di un altro tenant su tutte le rotte (404 identico, tempi simili).
8. Ruoli non ammessi (owner, hr, auditor) su ogni rotta; amministratore senza autenticazione recente.
9. Superare i limiti (31 avvisi in un'ora, 4 prove in un'ora, 6 collegamenti).

## 13. Dati dimostrativi da seminare

Alfa S.p.A.: presidio `integrations` attivo; **COL-01 «Canale governo AI»** (`teams`), attivo, avvisi
`decision_waiting` e `overdue`, chiesto da Franco Serra (con il flag di amministratore degli accessi nel seed),
approvato da Paolo Greco (security); nel registro tre invii simulati della settimana. **COL-02 «Canale acquisti»**
(`slack`) in `awaiting_approval`, chiesto da Franco Serra, attività di approvazione a Paolo Greco. Se nel seed il
flag di amministratore è su un altro utente, si usa quello: conta che chi chiede e chi approva siano persone diverse. Gli indirizzi seminati puntano a un host fittizio (`.invalid`) e l'invio in demo è simulato. Beta S.r.l.:
presidio spento. Nomi inventati.

## 14. Decisioni aperte
- **COL-D1** Quali chat usano i clienti pilota (decisione D-M3-12 già aperta): decide i due `provider` e gli host ammessi.
- **COL-D2** Il nome del presidio di un'altra persona nel testo («Incidenti») è accettabile o si vuole un testo ancora più
  neutro («Hai una novità nella piattaforma»)? Raccomandazione: tenere l'etichetta del presidio.
- **COL-D3** Chi può chiedere un collegamento: solo l'amministratore degli accessi (come qui) o anche il CAIO?

## 15. Cambi per il frontend (server col-0.1.0 come realizzato)

Il server segue questo contratto con questi scostamenti. Lo schema esatto delle risposte è in `backend/openapi.yaml`
(tag «Collegamenti»).

1. **File.** Migrazione `backend/drizzle/0046_connections.sql` (non `0046_integrations.sql`); codice in
   `backend/src/connections/` e `backend/src/routes/connections.ts`. Nessuna conversione di dati.
2. **Ogni modifica riporta a «Da provare» (`draft`)**, non direttamente in `awaiting_approval`: dopo un nuovo indirizzo
   serve una prova nuova, poi «Chiedi l'approvazione». Un avviso in più fa lo stesso (la prova precedente resta valida
   se l'indirizzo non è cambiato). Anche un collegamento `rejected` torna `draft` dopo una modifica. Togliere un avviso
   non chiede approvazione: annulla solo quelli in coda di quel tipo.
3. **Campi in più nelle risposte:** `version` (da rimandare in `PUT …/destination`, `PUT …/events`, `POST …/submit`;
   versione vecchia → `409 CONNECTION_STATE_CHANGED`), `lastTestOkAt`, `lastSentAt`, `pausedReason` (frase fissa),
   `approvalTaskId`, `myTurn`, `permissions` per riga (`canTest`, `canChangeDestination`, `canChangeEvents`,
   `canSubmit`, `canDecide`, `canResume`, `canRevoke`), `sentence`, `providerLabel`; `events` è un elenco di
   `{key, label}`. `GET /integrations` restituisce anche `configured`, `moduleActive`, `eventOptions` (con l'anteprima
   del testo), `texts` (frasi fisse della schermata) e `status.nextAction`. `GET /integrations/{id}` ha `deliveries`
   (ultime 50). Compliance e board ricevono la forma ridotta (senza `destinationHint` né `deliveries`).
4. **Le letture restano ammesse a presidio spento** (con `moduleActive: false`) e lo scollegamento pure; le altre azioni
   rispondono `409 MODULE_INACTIVE`. Uscita non configurata sulla piattaforma: `409 OUTBOUND_NOT_CONFIGURED` per creare,
   cambiare indirizzo e provare.
5. **Errori in più:** `400 DESTINATION_NOT_ALLOWED` con `details.reason` (`not_https`, `userinfo`, `port`, `ip_literal`,
   `host_not_allowed`, `too_long`, `malformed`) e `details.field`; `409 CONNECTION_LIMIT`, `409 CONNECTION_REVOKED`,
   `429 TEST_RATE_LIMITED`, `405 METHOD_NOT_ALLOWED` su `GET …/destination`. Classe d'errore in più:
   `secret_unavailable` (indirizzo non leggibile, per esempio dopo un cambio di chiave: il collegamento va in pausa).
6. **Database:** `destination_host` conserva il dominio già mascherato («…webhook.office.com»), non l'host intero. La
   funzione di lettura è `agh_connection_secret(id, motivo)` (il tenant viene da `app.tenant_id`), con motivo `invio` o
   `prova`. In `outbound_deliveries` ci sono anche i tipi `test` e `overflow` e lo stato `sending`.
7. **Approvazione decidibile anche da `POST /tasks/{id}/decision`** (attività `integration_approval`): stesso controllo
   SoD-COL-1 del percorso dedicato.
8. **Rotazione della chiave:** alzando `OUTBOUND_KEY_VERSION` i collegamenti cifrati con la chiave precedente vanno in
   pausa; si sostituisce l'indirizzo e si chiede una nuova approvazione. Non c'è una ricifratura automatica.
9. **Scollegamento:** un invio già partito quando arriva lo scollegamento può terminare (al più 10 secondi); tutti gli
   altri in coda si annullano e non partono.
10. **Dati dimostrativi (§13)**: si seminano a parte con `npm run db:seed:connections` (idempotente). Gli indirizzi sono
    percorsi inventati su un host dell'elenco ammesso (così passano gli stessi controlli del server), cifrati con la
    chiave del server; lo script non invia nulla e i tre invii di COL-01 sono righe già «inviate» in modo simulato.
    Senza lo script il presidio resta spento in entrambi i tenant e si accende da «Presidi».

## 16. Integrazione (11 dicembre 2026)

Nessun cambio per il frontend: la versione resta col-0.1.0.
- Il giro d'invio parte dentro il server solo con l'uscita configurata.
- Ogni errore resta isolato, sia per organizzazione sia per giro.
- COL-01 e COL-02 del §13 si seminano con lo script separato `npm run db:seed:connections` (vedi §15, punto 10).
