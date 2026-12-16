# Contratto API — vertical slice MVP 1

Contratto condiviso tra `backend/` e `frontend/`. Chi lo cambia aggiorna questo file e lo segnala nel proprio report finale.

## Accesso vero (auth-0.1.3)

L'accesso con e-mail, password e secondo fattore, le sessioni in cookie, l'anti-CSRF e l'amministrazione degli accessi
(`/auth/*`, `/users*`) sono descritti in **[`contratto-api-auth.md`](contratto-api-auth.md)** (sezioni «auth-0.1.3»,
«auth-0.1.2» e «auth-0.1.1» in testa per le scelte del backend). Per il resto dell'API cambia solo questo:

- l'identità viene dalla **sessione** (cookie `httpOnly`) oppure, solo con la modalità dimostrativa attiva
  (`GET /auth/config` → `demoMode: true`, predefinita in sviluppo e nei test, spenta in produzione), da `X-Demo-User`;
  con la modalità dimostrativa spenta `X-Demo-User` → `401` e `GET /demo-users` → `404`;
- con la sessione, ogni richiesta che modifica deve portare `X-CSRF-Token` → altrimenti `403 CSRF_INVALID`;
- con una password provvisoria le API fuori da `/auth/*` (e dalle pubbliche `/demo-users`, `/health`) rispondono `403 PASSWORD_CHANGE_REQUIRED`;
- `GET /me` con la sessione risponde `authMethod: "password"`.

Dalla **auth-0.1.2** (correzioni OWASP T-154…T-164, dettagli in testa a `contratto-api-auth.md`): `GET /demo-users`
e `GET /auth/config` non rispondono più `403 PASSWORD_CHANGE_REQUIRED`; un corpo JSON oltre 32 livelli di annidamento
→ `400 VALIDATION_ERROR` (non più `500`); tutte le risposte API hanno in più `Content-Security-Policy`,
`Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, `X-Permitted-Cross-Domain-Policies`
(e `Strict-Transport-Security` con i cookie `Secure`).

## Versione 0.38.0 (16 dicembre 2026): giro 38 — ricontrollo dei giri 36 e 37

Migrazione `0069_giro38_mail_single_point`. `backend/openapi.yaml` ha `info.version: 0.38.0`. Accesso: invariato.
Nessun campo nuovo nelle risposte, nessun codice d'errore nuovo. Cambi visibili alle schermate (le frasi arrivano già
scritte dal server):

- **`GET /security-events`**:
  - tipo nuovo `seed.demo_loaded` (gruppo `roles`, `personName: null`, link «Utenti e accessi»): «Dati dimostrativi
    caricati con il comando del terminale del server: persone, ruoli e accessi di prova.», `attention: false`. Se la
    stessa voce è scritta con le credenziali dell'applicazione: «Voce del registro che dice di venire dal comando dei
    dati dimostrativi, ma scritta con le credenziali dell’applicazione.», `attention: true`. Dopo un seme nuovo non
    compaiono più le voci «Ruolo o amministrazione cambiati direttamente nel database» delle persone dimostrative;
  - una voce della piattaforma che accompagna un cambio del database ma racconta un cambio diverso (per esempio
    «Ruolo tolto» su una nomina a CAIO) ha `attention: true` e `sentence`: «Voce del registro per ‹Nome› che non
    corrisponde al cambio registrato dal database nella stessa operazione.»; accanto resta il cambio del database, da
    guardare;
  - le voci che coprono un cambio del database hanno la `sentence` costruita con i valori scritti dal database, non con
    il nome dell'evento: «Nomina registrata per ‹Nome›: ruolo da Acquisti a CAIO.», «Revoca registrata per ‹Nome›: ruolo
    da CAIO ad Acquisti.», «Nomina registrata per ‹Nome›: amministrazione degli accessi data.», «Accesso di ‹Nome›
    disattivato.» / «riattivato.», «‹Nome› ha impostato o cambiato la posta in uscita dell’organizzazione: server
    ‹host›:‹porta›.», «‹Nome› ha tolto la posta in uscita dell’organizzazione.» (mai indirizzi e-mail);
  - `db.mail_settings_changed`: `technical.after.actorVerified` è sempre `false`; ci sono `declaredActorId`,
    `actorIsAdmin`, `viaMailFunction`, `viaMailPoint`. Se il cambio passa dalla funzione del database ma senza l'atto
    della piattaforma: «Posta in uscita cambiata con la funzione del database, ma senza l’atto della piattaforma che la
    racconta.» (`attention: true`).
- **Avvisi in app** (`event: mail.settings_changed`): li scrive il database a ogni cambio della posta
  dell'organizzazione, a tutti gli amministratori degli accessi, CAIO e Compliance attivi, **compresa** la persona a nome
  della quale è stato fatto. Dalla piattaforma: «Posta in uscita dell’organizzazione cambiata» / «… tolta», testo «Cambiata
  a nome di ‹Nome›: gli avvisi per e-mail partono dal server ‹host› con mittente ‹indirizzo›. …». Fuori dalla
  piattaforma: urgente, «Posta in uscita cambiata direttamente nel database».
- **`PUT`/`DELETE /mail-settings`**: stesse risposte; ora ogni cambio scarta tutti i collegamenti d'accesso non spediti
  dell'organizzazione (anche quelli in coda per la posta del server) e `accessLinksDropped` li conta tutti; «keep» della
  password con server, porta o utente diversi → `400 MAIL_PASSWORD_REQUIRED` come prima (ora lo controlla anche il
  database).

Il frontend non deve fare niente se mostra le voci e gli avvisi in modo generico.

## Versione 0.37.0 (16 dicembre 2026): giro 37 — ricontrollo del giro 35

Migrazione `0068_giro37_mail_settings_version`. `backend/openapi.yaml` ha `info.version: 0.37.0`. Accesso: invariato.
Cambi visibili alle schermate (nessun campo nuovo nelle risposte, nessun codice d'errore nuovo):

- **`GET /security-events`**, gruppo `credentials`, tre tipi nuovi in `technical.kind` (le frasi arrivano già scritte,
  come per gli altri tipi):
  - `db.mail_settings_changed` — `sentence`: «Posta in uscita cambiata direttamente nel database, fuori dalla
    piattaforma.»; `meaning`: «Il server di posta dell’organizzazione (o il mittente) è stato cambiato da chi ha accesso
    diretto al database, senza passare da «Posta in uscita». Da quel server possono partire gli inviti e i collegamenti
    per una nuova password: quelli ancora in coda sono stati scartati e vanno rigenerati.»; `todo`: «Chiedi subito a chi
    gestisce il database chi l’ha fatto e perché. Poi apri «Posta in uscita», controlla server e mittente e, se non sono
    quelli giusti, salvali di nuovo.»; `attention: true`; `link`: «Apri Posta in uscita» → `/configurazione/posta`;
  - `mail.settings_set` — «‹Nome› ha impostato o cambiato la posta in uscita dell’organizzazione.», `attention: false`;
  - `mail.settings_removed` — «‹Nome› ha tolto la posta in uscita dell’organizzazione.», `attention: false`.
  `personName` è `null` per tutti e tre (riguardano l'organizzazione). Il frontend non deve fare niente se mostra le
  voci in modo generico; se ha una tabella dei link interni, aggiunga `/configurazione/posta`.
- **`GET /jobs/failures`** e vista «Sicurezza» (gruppo `jobs`, `technical.detail`): per il giro `email.send` il
  `message` è sempre uno dei 5 esiti generici della 0.36.0 (`[ECONNECTION] server di posta non raggiungibile`,
  `[EAUTH] …`, `[ETLS] …`, `[EENVELOPE] …`, `[ESEND] invio non riuscito`), anche per le righe scritte prima. Mai più
  `[EDNS]`, `[EADDRNOTALLOWED]`, `[ENOTRANSPORT]`.
- **`GET /mail-settings`**: se la posta dell'organizzazione è stata cambiata fuori dalla piattaforma, `updatedBy` è
  `null` e `accessLinksSource` è `"none"` finché un amministratore non la salva di nuovo; in quel periodo inviti e
  reimpostazioni rispondono come senza posta (`link` a chi li genera).
- La «Sicurezza degli accessi» nasconde meno doppioni falsi: un cambio `db.*` con una copertura incoerente o già usata
  ora compare (sempre `attention: true`, testi già esistenti).

## Versione 0.36.0 (16 dicembre 2026): giro 35 — residui del ricontrollo dei giri 32–34

Migrazioni `0065_giro35_search_path_temp`, `0066_giro35_demo_person_texts` (e `0028_mvp3_search_path` di MVP 3).
`backend/openapi.yaml` ha `info.version: 0.36.0`. Accesso: invariato (auth-0.1.24). Cambi visibili alle schermate:

- **`POST /mail-settings/test`**: con `ok: false`, `error.code` è ora **solo uno di cinque esiti generici** (prima
  passavano anche `EDNS`, `EADDRNOTALLOWED`, `ETIMEDOUT`, `ESOCKET`…, che dicevano se un nome esiste o se porta alla
  rete interna):
  - `ECONNECTION` — «server di posta non raggiungibile» (nome inesistente, indirizzo interno non ammesso, connessione
    rifiutata, errore di rete, tempo scaduto);
  - `EAUTH` — «accesso rifiutato dal server di posta»;
  - `ETLS` — «certificato non valido o connessione cifrata non riuscita»;
  - `EENVELOPE` — «mittente o destinatario rifiutato dal server di posta»;
  - `ESEND` — «invio di prova non riuscito» (ogni altro caso).
  Lo stesso esito generico va in `lastTest.error` di `GET /mail-settings` e nel registro (`mail.settings_tested`,
  `after.errorCode`). Il dettaglio resta solo nel log del server. Il frontend può togliere i casi `EDNS`,
  `EADDRNOTALLOWED` e `ETIMEDOUT` dalla sua tabella dei testi (non arrivano più).
- **Posta dell'organizzazione e collegamenti in coda**: salvare o togliere la posta dell'organizzazione (`PUT` /
  `DELETE /mail-settings`) **scarta** gli inviti e i collegamenti di reimpostazione ancora in coda per quella posta
  (vanno rigenerati), come già l'accensione della modalità rigorosa. Il registro `mail.settings_set` /
  `mail.settings_removed` ha in `after` il campo `accessLinksDropped` (numero). Le risposte non cambiano.
- Nessun altro campo o codice cambia.

## Versione 0.35.0 (16 dicembre 2026): giro 34 — collegamenti d'accesso con la posta dell'organizzazione, «password dimenticata» in autonomia, nomi dimostrativi

Migrazione `0064_giro34_demo_person_name` (converte SOLO la persona dimostrativa del seed, vedi sotto). `backend/openapi.yaml`
ha `info.version: 0.35.0`. Accesso: **auth-0.1.24** in `contratto-api-auth.md`. Tutto il resto dell'API non cambia.

**Collegamenti d'accesso e posta dell'organizzazione** (cambia la regola della 0.34.0 qui sotto):

- **Modalità predefinita** (governo rigoroso degli accessi spento): inviti e collegamenti di reimpostazione partono
  **anche dalla posta dell'organizzazione** quando la posta del server è spenta. Le risposte sono quelle di sempre con
  l'invio acceso: `link: null`, `deliveredTo: "email"`; il collegamento non si mostra a nessuno.
  Un collegamento spedito dalla posta dell'organizzazione **non è mai «pulito»** (il server di posta lo sceglie un
  amministratore, che potrebbe leggerlo): la password scelta con quel collegamento vale `credentials_source:
  "email_unconfirmed"` anche se la persona ha confermato l'indirizzo, e chi ha impostato la posta dell'organizzazione
  diventa **origine** delle credenziali (registro delle origini, rif. `tenant_mail`, 12 mesi come le altre).
- **Modalità rigorosa**: niente cambia rispetto alla 0.34.0 — collegamenti solo dalla posta del server, altrimenti
  consegna a mano come prima. **Accenderla** scarta i collegamenti ancora in coda per la posta dell'organizzazione (il
  collegamento va rigenerato); il giro d'invio rilegge la modalità subito prima di spedire.
- I **codici d'attivazione** (consegna a conoscenza divisa) partono **sempre e solo** dalla posta del server.
- `GET /mail-settings`: `accessLinksByEmail` ora dice il vero in entrambe le modalità (`true` con la posta del server,
  oppure con la posta dell'organizzazione e la modalità predefinita); campo nuovo **`accessLinksSource`**:
  `"server" | "organization" | "none"`.

**«Password dimenticata?»** (`POST /auth/password/forgot`, risposta invariata: sempre `204`, uguale per indirizzi
esistenti e sconosciuti, stessi limiti per indirizzo e per IP). Dopo la risposta, se l'organizzazione della persona ha
la **modalità predefinita** e una posta per i collegamenti (`accessLinksSource` diverso da `"none"`), la persona riceve
**direttamente** un collegamento di reimpostazione: vale **una volta sola** e **al più 30 minuti** (meno se
`AUTH_RESET_TTL_MINUTES` è più breve); al più **uno ogni 15 minuti** per persona (le richieste in più ricevono la sola
conferma, e il collegamento già spedito resta valido); mai per chi non ha ancora una password (invito in corso) o ha
una consegna in sospeso o a conoscenza divisa. Il secondo fattore resta richiesto all'accesso. Registro:
`auth.reset_link_self_service` (al posto di `auth.password_reset_requested`). Con la modalità rigorosa, o senza posta,
tutto come prima: sola conferma senza collegamento e collegamento generato da chi amministra.
`GET /auth/config` → `emailEnabled` resta della sola posta del server (la pagina pubblica non sa di quale
organizzazione sia l'indirizzo): il testo della pagina deve valere in entrambi i casi.

**Nomi dimostrativi**: la persona CAIO del seed di «Alfa» (id `20000000-0000-4000-8000-000000000001`) si chiama
**Franco Serra**, indirizzo `franco.serra@alfa.example` (prima «Fabio Scialanga», `fabio.scialanga@alfa.example`).
La migrazione 0064 rinomina persona, indirizzo e testi generati dal server (attività, avvisi, comunicazioni dovute)
solo nelle organizzazioni dimostrative e solo se i valori sono ancora quelli del seed. Il registro immutabile non
cambia: le voci vecchie citano il nome vecchio. Id e codici invariati. Negli esempi di questo contratto i fornitori
reali sono sostituiti dai nomi di fantasia già usati nei dati (Altavela AI, Cirrolux).

## Versione 0.34.0 (15 dicembre 2026): giro 33 — impostazioni dall'area amministrativa (assistente del Wizard, posta in uscita)

Migrazione `0063_giro33_admin_settings` (solo tabelle nuove, nessuna conversione di dati). `backend/openapi.yaml` ha
`info.version: 0.34.0`. Tutto il resto dell'API non cambia.

**Regole comuni** (scritte una volta in `backend/src/domain/admin-settings.ts`):

- **Chi**: le due impostazioni le **vede e le cambia solo l'amministratore di sistema** (`auth_accounts.is_admin`: chi ha
  installato con `npm run setup` e gli amministratori che nomina, anche con il ruolo `access_admin`, che ora può usare
  queste rotte). CAIO, Compliance, vertice e ogni altro ruolo senza il flag di amministratore → `403 FORBIDDEN` anche in
  lettura; a loro basta il booleano in `GET /onboarding`.
- **Cambiare** (PUT, DELETE, POST …/test) vuole una **sessione vera** (e-mail, password, secondo fattore: con la sola
  intestazione dimostrativa → `403 FORBIDDEN` con `details.reason: "session_required"`), **autenticazione recente**
  (altrimenti `403 REAUTH_REQUIRED`, come le altre azioni forti: il frontend chiede la conferma e chiama
  `POST /auth/reauthenticate`) e il token **anti-CSRF** (`403 CSRF_INVALID`).
- **Nessuna seconda persona**, con il governo rigoroso degli accessi acceso o spento: queste impostazioni non danno
  poteri su persone né nella piattaforma. Ogni cambio scrive nel registro (senza segreti) e manda un **avviso di
  sicurezza** (sempre anche per e-mail, se la posta è attiva) a CAIO, Compliance e agli altri amministratori.
- **Segreti** (chiave dell'assistente, password della posta): cifrati a riposo con AES-256-GCM, chiave della
  piattaforma `OUTBOUND_ENCRYPTION_KEY` (la stessa dei collegamenti, con una sottochiave per uso), colonne che le
  credenziali del server non possono leggere (solo una funzione del database, per l'organizzazione della sessione).
  **Mai** restituiti da nessuna rotta, né in parte, né la lunghezza; mai in errori, eventi, avvisi o log. Senza chiave
  della piattaforma il salvataggio risponde `409` e non salva nulla (mai in chiaro).
- Limiti per organizzazione: **10 cambi all'ora** per ciascuna impostazione, **3 prove della posta ogni 10 minuti**
  (oltre → `429 RATE_LIMITED`, `details: { max, windowMinutes }`).

### Assistente del Wizard: chiave per organizzazione

Precedenza: chiave dell'organizzazione → chiave del server (`ANTHROPIC_API_KEY` nel `.env`, come prima) → nessuna
(forma guidata). L'indirizzo del fornitore resta solo quello del server (`ANTHROPIC_BASE_URL`). Controllo **solo di
forma**, nessuna chiamata di prova al fornitore. Tetti di spesa e impostazioni del CAIO (`/wizard/assistant/settings`)
restano come prima; `serverAvailable` lì tiene conto anche della chiave dell'organizzazione.

- `GET /wizard/assistant/key` → `200`
  `{ source: "organization"|"server"|"none", organizationKey: boolean, organizationKeyUnreadable: boolean,
  serverKey: boolean, canStore: boolean, updatedAt: string|null, updatedBy: { id, name }|null,
  permissions: { canManage: boolean, canRemove: boolean } }`.
  `organizationKeyUnreadable: true` = c'è una chiave salvata ma il server non la apre più (chiave della piattaforma
  cambiata): va reinserita; nel frattempo vale la chiave del server, se c'è. `canStore: false` = manca la chiave di
  cifratura della piattaforma (il pulsante «Salva» va spento con la frase del 409).
- `PUT /wizard/assistant/key` corpo **esattamente** `{ "apiKey": "<stringa>" }` → `200` con la vista sopra più
  `warning: null | "unusual_prefix"` (la chiave non inizia con `sk-ant-`: salvata, ma da ricontrollare).
  Errori: `400 VALIDATION_ERROR` (`details.field: "apiKey"`, `details.reason`: `shape` | `empty` | `whitespace` |
  `too_long` | `characters`; il messaggio non ripete mai il valore), `409 ASSISTANT_KEY_STORAGE_NOT_CONFIGURED`,
  `409 WIZARD_ASSISTANT_NOT_INSTALLED`, `429 RATE_LIMITED`, `403` come sopra.
- `DELETE /wizard/assistant/key` → `200` vista più `removed: boolean` (`false` se non c'era una chiave
  dell'organizzazione).
- Registro: `assistant.key_set` (`before`/`after`: `{ organizationKey: boolean }`), `assistant.key_removed`.
  Avviso: `assistant.key_changed`.

### Posta in uscita dell'organizzazione

Precedenza per **avvisi, riepiloghi e conferma di «password dimenticata»**: posta dell'organizzazione → posta del
server (`EMAIL_TRANSPORT`/`SMTP_*`) → spenta. **Collegamenti e codici d'accesso** (inviti, reimpostazioni, codici di
attivazione) partono **solo dalla posta del server**: senza, restano consegnati a mano come oggi (chi amministra
sceglie il server di posta dell'organizzazione e potrebbe leggerli; così la consegna a conoscenza divisa resta intera).
I messaggi già in coda non si perdono: aspettano finché c'è una posta.

- `GET /mail-settings` → `200`
  `{ enabled: boolean, source: "organization"|"server"|"none", serverMail: boolean, host: string|null,
  port: number|null, security: "starttls"|"tls"|null, username: string|null, from: string|null,
  replyTo: string|null, passwordSet: boolean, passwordUnreadable: boolean, accessLinksByEmail: boolean,
  canStore: boolean, allowedPorts: number[], updatedAt: string|null, updatedBy: { id, name }|null,
  lastTest: { at: string, ok: boolean, error: string|null }|null,
  permissions: { canManage: boolean, canRemove: boolean, canTest: boolean } }`.
  I campi `host`…`replyTo` sono quelli dell'organizzazione (null se `source` non è `organization`: i dati della posta
  del server non si mostrano). `accessLinksByEmail` dice se inviti e reimpostazioni partono per e-mail (solo con la
  posta del server).
- `PUT /mail-settings` corpo `{ host, port, security, username?, password?, from, replyTo? }` (nessun altro campo):
  `host` un **nome** (non un indirizzo IP), `port` tra `allowedPorts` (predefinite 25, 465, 587, 2525),
  `security` `starttls` (di solito 587) o `tls` (di solito 465) — nessuna connessione in chiaro; `from` e `replyTo`
  solo indirizzi semplici (senza nome né «<>»). `password`: stringa = nuova; assente o `""` = **lascia quella che
  c'è**, ma solo se server, porta e utente non cambiano (altrimenti `400 MAIL_PASSWORD_REQUIRED`); `null` = nessuna
  (allora anche `username` vuoto). Con `username` serve una password. → `200` con la vista.
  Errori: `400 VALIDATION_ERROR` con `details.field` (`host`, `port`, `security`, `username`, `password`, `from`,
  `replyTo`, o il nome del campo non ammesso) e `details.reason` (`shape`, `host_invalid`, `port_not_allowed`,
  `security_invalid`, `username_invalid`, `password_invalid`, `from_invalid`, `reply_to_invalid`,
  `username_required`); `400 MAIL_PASSWORD_REQUIRED` (`details.field: "password"`);
  `409 MAIL_SETTINGS_STORAGE_NOT_CONFIGURED`; `409 MAIL_SETTINGS_NOT_INSTALLED`; `429`; `403`.
- `DELETE /mail-settings` → `200` vista più `removed: boolean`.
- `POST /mail-settings/test` corpo `{}` (o vuoto; qualunque campo → `400`) → manda **un** messaggio **all'indirizzo di
  chi prova** (mai a un indirizzo scelto) con la configurazione **salvata** → `200`
  `{ ok: boolean, error: { code, message }|null, sentTo: string, settings: <vista> }`. L'esito «non riuscito» è un
  `200` con `ok: false`: `code` breve (`EAUTH`, `ECONNECTION`, `ETIMEDOUT`, `ETLS`, `EDNS`, `EADDRNOTALLOWED`,
  `EENVELOPE`, …) e frase fissa (mai il testo del server remoto, mai credenziali). Errori: `409 MAIL_NOT_CONFIGURED`,
  `409 MAIL_TEST_NO_ADDRESS`, `429` (anche se c'è già una prova in corso).
- Difese di rete: prima di ogni connessione il nome si risolve e tutti gli indirizzi devono essere pubblici (stesse
  regole dei collegamenti) salvo i nomi in `MAIL_TENANT_PRIVATE_HOSTS` sul server; la connessione va all'indirizzo
  controllato con verifica del certificato sul nome; TLS ≥ 1.2; tempi 10 s / 20 s.
- Registro: `mail.settings_set` (prima/dopo senza password, con `passwordSet`, `passwordChanged`),
  `mail.settings_removed`, `mail.settings_tested` (`after: { ok, errorCode }`). Avviso: `mail.settings_changed`.
- `GET /me/notification-preferences` → `emailEnabled` ora vale per l'organizzazione della persona (server o
  organizzazione). `GET /auth/config` → `emailEnabled` resta quello del **server**: prima dell'accesso l'organizzazione
  non è nota e la risposta non deve rivelare nulla delle organizzazioni.

### `GET /onboarding` (campi in più)

- `assistant: { enabled: boolean, source: "organization"|"server"|"none" }` — `enabled` = l'assistente funziona per
  questa organizzazione (chiave presente, `WIZARD_AI` non spento, non spento dal CAIO).
- `mail: { enabled: boolean, source: "organization"|"server"|"none" }`.
- `steps[]` ha il campo facoltativo `optional: true`. **Solo per l'amministratore di sistema** si aggiungono due passi
  facoltativi in fondo: `{ key: "mail", done, optional: true, text }` e `{ key: "assistant", done, optional: true, text }`.
  Non contano per `nextStep` né per «Primi passi completati».

## Versione 0.33.0 (14 dicembre 2026): giro 31 — difetti Bassi della riprova del giro 30 — indice dei cambi per le schermate

- Accesso e persone: tutti i cambi sono in `contratto-api-auth.md`, sezione **auth-0.1.22**: errore nuovo `409
  ACCESS_MODE_PROPOSAL_EXPIRED` su conferma, respinta e annullo di una proposta di spegnimento scaduta; campo nuovo
  `proposerGone` nella proposta di spegnimento (se `true`, non confermabile: decade); alla riaccensione sono revocati
  anche i collegamenti sull'account di chi accende.
- Registro: eventi nuovi `access.strict_off_lapsed` e `db.access_state_changed` (vista «Sicurezza»).
- `backend/openapi.yaml` ha `info.version: 0.33.0`.

## Versione 0.32.0 (14 dicembre 2026): giro 30 — difetti della riprova 28–29 — indice dei cambi per le schermate

- Accesso e persone: tutti i cambi sono in `contratto-api-auth.md`, sezione **auth-0.1.21**: errore nuovo `409
  ROLE_PROPOSER_DISABLE_PENDING` e campo `suspended` nelle proposte (sospese finché chi le ha fatte ha una richiesta di
  disattivazione in attesa); avvisi anche a Compliance e auditor (avviso nuovo `user.governance_disabled`); alla
  riaccensione dell'opzione i collegamenti di chi governa coniati a opzione spenta sono revocati.
- Registro: eventi nuovi `access.strict_off_expired` e `access.handover_tasks_cancelled` (scritti nella vista
  «Sicurezza» come gli altri `access.*`).
- `backend/openapi.yaml` ha `info.version: 0.32.0`.

## Versione 0.31.0 (13 dicembre 2026): giro 29 — governo rigoroso degli accessi come opzione — indice dei cambi per le schermate

- Accesso e persone: tutti i cambi sono in `contratto-api-auth.md`, sezione **auth-0.1.20** (opzione per organizzazione,
  spenta in partenza: atti sugli accessi con effetto immediato; `GET/PUT /access-governance`; `GET /me` →
  `strictAccessGovernance`).
- **`GET /onboarding`** (nuova; amministratori degli accessi, CAIO, vertice; altri → 403): una sola risposta per la
  schermata dei primi passi: `{ tenantName, mfa: { me, accessAdminsWithoutMfa }, governance: { caio, board,
  compliance, auditor, accessAdmins }, activeModules: string[], systems: { total, active }, dpo: { name } | null,
  perimeter: { expectedAiSystems, note }, strictAccessGovernance, steps: [{ key, done, text }], nextStep }`
  (`key` ∈ `mfa`, `caio`, `compliance`, `systems`, `dpo`).
- **`PATCH /organization`** (nuova; CAIO o vertice; altri → 403): corpo `{ expectedAiSystems: 1..100000, rationale }`
  → `{ expectedAiSystems, previous, changed }`. Evento `tenant.perimeter_changed` con prima e dopo; avviso agli altri
  CAIO e membri del vertice. Valore fuori intervallo → 400.
- Disattivazione e riattivazione di un auditor con verifiche in corso: stessi risultati, meno letture ripetute.
- `backend/openapi.yaml` ha `info.version: 0.31.0`.

## Versione 0.30.0 (13 dicembre 2026): ventisettesima riprova (giro 28, T-236…T-239) — indice dei cambi per le schermate

- Accesso e persone: tutti i cambi sono in `contratto-api-auth.md`, sezione **auth-0.1.19** (codice di attivazione anche
  alla creazione e al nuovo collegamento di chi governa, riattivazione in due persone `202`, `429 DISABLE_REQUEST_LIMIT`,
  `409 ROLE_PROPOSER_GONE`, `details.freeAdmins`).
- `POST /tasks/{id}/complete` di un'attività `credentials_handover` → `409 COMPLETE_FROM_OBJECT` (testo con le istruzioni).
- `GET /dashboard`: stessi campi e stessi valori; più veloce (letture ripetute memorizzate dentro la richiesta).
- Le persone create e mai entrate non ricevono più attività né decisioni come decisori.

## Versione 0.29.0 (13 dicembre 2026): ventiseiesima riprova (giro 27, T-235) — indice dei cambi per le schermate

Migrazione **`0057_giro27_split_handover.sql`**: nessuna conversione di dati. Ci sono colonne nuove in `auth_tokens`
(`proposal_id`, `code_via`, `code_holder_id`, `code_hash`, `code_shown_at`, `code_failures`), un tipo di e-mail
`activation_code` e un tipo di proposta `disable`. `backend/openapi.yaml` ha `info.version: 0.29.0`. La tabella
completa dei casi è in `docs/sicurezza/09-chi-da-potere-a-chi.md`.

| Contratto | Versione | Che cosa cambia per le schermate |
|---|---|---|
| `contratto-api.md` (questo) | **0.29.0** | `503 BUSY_RETRY` con `Retry-After` quando il database è occupato (prima `500`) |
| `contratto-api-auth.md` | **auth-0.1.18** | consegna a conoscenza divisa: collegamento a chi conferma, codice a chi propone; la disattivazione di chi governa o amministra passa da una proposta |

### Cambi per il frontend (0.29.0)

- **Database occupato.** Prima si riceveva `500 INTERNAL_ERROR`. Ora la risposta è
  `503 { error: { code: 'BUSY_RETRY', message: 'In questo momento la piattaforma è molto occupata e non ha salvato nulla: riprova tra qualche secondo', details: { retryAfterSeconds: 5 } } }`
  con l'intestazione `Retry-After: 5`. Succede per esempio con `POST /systems` sotto carico. Non è stato salvato nulla:
  il pulsante può riprovare.
- I campi e le rotte dell'accesso sono in `contratto-api-auth.md`, sezione auth-0.1.18.

## Versione 0.28.0 (12 dicembre 2026): venticinquesima riprova (giro 26, T-233, T-234) — indice dei cambi per le schermate

Migrazione **`0056_giro26_email_not_proof.sql`** (CONVERSIONE DI DATI dichiarata, nessuna colonna nuova:
`auth_tokens.delivery` e `auth_accounts.credentials_source` da `'email'` a `'email_unconfirmed'`;
`auth_accounts.email_confirmed_at` torna nullo per chi non ha credenziali di consegna). `backend/openapi.yaml` ha
`info.version: 0.28.0`. Tabella completa dei casi: `docs/sicurezza/09-chi-da-potere-a-chi.md`.

| Contratto | Versione | Che cosa cambia per le schermate |
|---|---|---|
| `contratto-api.md` (questo) | **0.28.0** | testi della revisione UX (sotto); chi aspetta il collegamento nuovo non riceve attività da nessun punto |
| `contratto-api-auth.md` | **auth-0.1.17** | proposte senza chi possa confermarle restano in attesa se esiste un'altra seconda persona; l'e-mail a un indirizzo scelto da altri non conferma nulla; frase `credentials.sentence` più completa |

### Cambi per il frontend (0.28.0)

- **Testi cambiati dal server** (se il frontend o i mock li hanno alla lettera vanno aggiornati):
  - segnale della sorveglianza: «Tempo d’esame: {med} secondi in mediana contro un minimo previsto di {min}. Il tempo
    mediano è inferiore al minimo previsto. Verifica se il controllo è stato svolto in modo adeguato.» (prima «…contro un
    minimo di {min}. Un esame reale non è possibile in così poco tempo.»);
  - attività d'allarme: «Valuta se sospendere «{nome del punto}»» (prima «Valutare se sospendere: {nome}»);
  - frase dell'allarme nella vista del punto: «…contro un minimo previsto di {min} secondi. Valuta se sospendere…»;
  - verifiche: «tempo mediano {med} s contro un minimo previsto di {min}»;
  - incidente da classificare, vista del responsabile dell'impiego: «Non puoi classificarlo tu perché sei responsabile
    di {impiego}. Assegnato a {chi}. Termine: oggi alle {ora} (mancano {durata}).» oppure «… Termine: il {giorno} alle
    {ora} (mancano …).» oppure «… Termine scaduto il {giorno} alle {ora} (da {durata}).»; `detail` ora è `null` (non
    promette più «Puoi aggiungere informazioni»).
- Nessun «chi deve muoversi» e nessun accordo sbagliato «che ti riguardano» trovato nei testi generati dal server.

## Versione 0.27.0 (12 dicembre 2026): ventiquattresima riprova di sicurezza (giro 25, T-232) — indice dei cambi per le schermate

Migrazione **`0055_giro25_credential_handover.sql`** (nessuna conversione di dati: colonne nuove
`auth_accounts.credentials_handover_at`, `auth_accounts.credentials_source`, `auth_tokens.delivery`).
`backend/openapi.yaml` ha `info.version: 0.27.0`.

| Contratto | Versione | Che cosa cambia per le schermate |
|---|---|---|
| `contratto-api.md` (questo) | **0.27.0** | «manca una persona ammessa»: completarla senza nessuno ammesso → `200` e attività nuova; categoria nuova `credentials_handover` (sotto) |
| `contratto-api-auth.md` | **auth-0.1.16** | azzeramento delle credenziali quando una persona riceve un potere di governo (`credentialHandover`); campi `credentials` nelle proposte; `credentialsHandoverPending`, `credentialsHeldBy` in `GET /users`; `409 EMAIL_NOT_CONFIRMABLE`; `409 HANDOVER_LINK_NOT_YOURS` |

### Cambi per il frontend (0.27.0)

- **Completare «manca una persona ammessa a decidere» (`category: 'decider_missing'`)**: chi la completa diventa **parte
  della decisione** (con le sue origini e le persone che ha creato, invitato o nominato): la nuova scelta non cade su di
  loro. Se ancora nessuno è ammesso la risposta è **`200`** (prima `409 NO_ADMITTED_DECIDER`) e nasce **un'attività
  «manca» nuova** per la stessa decisione, mai affidata a chi ha completato. La decisione resta con `assigneeId: null`
  e `assigneeMissing`. Testo suggerito dopo il completamento: «Ancora nessuna persona ammessa: è nata una nuova attività».
- **Categoria nuova `credentials_handover`** («Consegnare le credenziali di …»): nasce senza assegnatario quando le
  credenziali di una persona sono state azzerate per un nuovo potere e nessuna seconda persona ha ricevuto il collegamento
  nuovo (nomina senza seconda persona, riattivazione di chi governa, qualifica DPO/legale/proprietà industriale
  confermata). Avviso urgente `auth.credentials_handover` a CAIO, vertice, Compliance, auditor e amministratori non legati
  a chi ha proposto; compare in `GET /tasks?filter=todo` di quei ruoli (`allowedActions: ['complete']`). Si chiude da sola
  (`outcome: 'credentials_restored'`) quando la persona imposta la password con il collegamento nuovo.
- La persona in attesa del collegamento nuovo non riceve decisioni, non conferma nomine e non riceve attività «manca».

## Versione 0.26.0 (12 dicembre 2026): ventitreesima riprova di sicurezza (giro 24, T-230, T-231) — indice dei cambi per le schermate

Migrazione **`0054_giro24_access_admin.sql`** (nessuna conversione di dati: valore nuovo `access_admin` del tipo dei
ruoli; colonne `auth_accounts.email_chosen_by` e `auth_accounts.email_confirmed_at`). `backend/openapi.yaml` ha
`info.version: 0.26.0`.

| Contratto | Versione | Che cosa cambia per le schermate |
|---|---|---|
| `contratto-api.md` (questo) | **0.26.0** | ruolo nuovo `access_admin`; `decider_missing` senza destinatario va a tutti i ruoli di governo; le letture non scrivono più (sotto) |
| `contratto-api-auth.md` | **auth-0.1.15** | `originWarning` in `GET /users` e nelle risposte di creazione e nomina; `emailConfirmed` in `GET /users` e `GET /me`; nuova `POST /me/email/confirm` |

### Cambi per il frontend (0.26.0)

- **Ruolo nuovo `access_admin` («amministratore degli accessi»)**, senza ruolo di governo. Compare in `role`
  (`GET /me`, `GET /users`, `POST /users` accetta `role: 'access_admin'`); etichetta: «Amministratore degli accessi».
  Usa solo: `/auth/*`, `GET /me`, `/me/credential-requests`, `/me/email/confirm`, `/users*`, `/role-proposals*`,
  `GET /tasks`, `GET /tasks/{id}`, `POST /tasks/{id}/complete` (solo le attività affidate a lui), `/notifications*`,
  `/security-events*`. **Ogni altra rotta → `403 ACCESS_ADMIN_ONLY`** («L'amministratore degli accessi gestisce solo
  persone, nomine e credenziali…»). Per questo ruolo il menu mostra solo «Persone e accessi», «Le mie attività», gli
  avvisi e «Il mio accesso»; nessuna pagina di governo. È il ruolo predefinito del comando di primo avvio
  (`backend/README.md`, «Primo avvio in un'organizzazione vera»).
- **`decider_missing` senza destinatario** (nessun amministratore, vertice o CAIO libero da legami con chi chiede): l'attività
  resta con `assigneeId: null` ma **non è muta**: avviso **urgente** `task.decider_missing` a tutti i CAIO, membri del
  vertice, Compliance e auditor attivi, con il motivo e il fatto **«Che cosa fare»** (creare un amministratore degli
  accessi dedicato, nominare una persona senza legami, completare l'attività). Compare in `GET /tasks?filter=todo` di
  ognuno di quei ruoli e ognuno la può completare (`allowedActions: ['complete']`); finché nessuno è ammesso →
  `409 NO_ADMITTED_DECIDER` (come nella 0.25.0).
- **Le letture non scrivono.** `GET /dashboard`, `GET /systems`, `GET /systems/{id}`, `GET /tasks` non sospendono più le
  sperimentazioni scadute: lo fa il giro automatico (ogni 5 minuti) e la creazione di un impiego (`POST /systems`). Una
  sperimentazione appena scaduta può comparire ancora «in sperimentazione» fino al giro successivo.
  `GET /role-proposals` mostra già come `status: 'expired'` (senza `canConfirm`) le proposte oltre i 14 giorni, che il
  giro chiude; `GET /me/credential-requests` non le elenca più.
- Testi: «Esaminare la prova «…»» (prima «Revisionare la prova»), passo «Modifica registrata» (prima «Evento di change»),
  storia «Avviato il percorso «…»» (prima «Avviato il workflow»). Le righe già scritte restano come sono.

## Versione 0.25.0 (12 dicembre 2026): ventiduesima riprova di sicurezza (giro 23, T-229) — indice dei cambi per le schermate

Migrazione **`0053_giro23_hardening.sql`** (nessuna conversione di dati: due colonne nuove, `tasks.decision_parties`
e `role_appointments.recorded_at`). `backend/openapi.yaml` ha `info.version: 0.25.0`.

| Contratto | Versione | Che cosa cambia per le schermate |
|---|---|---|
| `contratto-api.md` (questo) | **0.25.0** | regola delle origini in OGNI atto «serve una persona diversa»; nuovo stato «manca una persona ammessa a decidere» (sotto) |
| `contratto-api-mvp3.md` | **mvp3-0.4.2** | niente più `409 NO_CONFIRMER` / `NO_APPROVER`: la richiesta nasce e resta in attesa con «manca una persona ammessa» |
| `contratto-api-collegamenti.md` | **col-0.1.3** | `permissions` seguono gli atti: con la sola intestazione dimostrativa `canDecide`, `canTest`, `canChangeDestination`, `canChangeEvents`, `canSubmit`, `canResume`, `canCreate` sono `false` |
| `contratto-api-sorveglianza.md` | **sorv-0.3.6** | primo e secondo revisore: «persone diverse» anche per origine (`400 SAME_PERSON_DOUBLE_VALIDATION` con `details.partyReason`); verifica anticipata mai a una parte del controllo |
| `contratto-api-verifiche.md` | **audit-0.10.5** | chi accetta il rischio, valuta la non pertinenza, verifica la correzione, annulla, valuta l'indipendenza: escluse anche le persone legate per origine alle parti e ai membri della squadra |

### Cambi per il frontend (0.25.0)

- **La regola delle origini vale per ogni atto in cui serve una persona diversa da chi chiede** (conferma di un
  presidio, politica incidenti, dichiarazione sul profilo, riesame del Wizard, sostituzione, politica formativa,
  qualificatori, testimone, concessione, collegamento e chiusura della persona, verifiche, sorveglianza, ecc.). Chi
  è stato creato, invitato o nominato da chi chiede (o l'ha creato, invitato o nominato), anche a catena, per 12 mesi,
  **non riceve** l'attività; se prova l'atto → `403 SEGREGATION_OF_DUTIES` con `details.rule: 'SoD-ORI-1'` (o la regola
  del presidio) e **`details.partyReason`**: il motivo in parole («è stato creato da Franco Serra, che ha chiesto…»).
  Mostrare il messaggio così com'è.
- **Nuovo stato «Manca una persona ammessa a decidere».** Quando nessuno è ammesso la richiesta **nasce lo stesso** e
  resta in attesa senza assegnatario (mai un ripiego su una persona esclusa):
  - la decisione ha `assigneeId: null` e `assigneeMissing` valorizzato in `GET /tasks` / `GET /tasks/{id}` (fatto
    «Nessuna persona ammessa a decidere: …» con chi è escluso e perché; `need`: che persona serve);
  - nasce un'attività **`category: 'decider_missing'`** (`kind: 'action'`, titolo «Manca una persona ammessa a decidere:
    «…»», fatti «Decisione in attesa», «Chi è escluso e perché», «Che cosa serve») per chi governa gli accessi
    (amministratore non parte in causa), altrimenti il vertice, altrimenti un CAIO non parte; avviso
    `task.decider_missing`; evento di registro `decision.decider_missing`;
  - chi la riceve nomina o riattiva una persona ammessa, poi la **completa** (`POST /tasks/{id}/complete`): la decisione
    va alla persona ammessa con la stessa regola. Se ancora nessuno è ammesso → **`409 NO_ADMITTED_DECIDER`** con
    `details.why` e `details.need` (mostrare il messaggio; l'attività resta aperta).
  Schermata: sulla decisione senza assegnatario mostrare «In attesa: manca una persona ammessa a decidere» con il motivo;
  sull'attività `decider_missing` un solo pulsante «Fatto: ho nominato una persona ammessa».
- **Spariscono** `409 NO_CONFIRMER` (qualificatori, testimone, collegamento e chiusura della persona) e `409 NO_APPROVER`
  della politica formativa: ora `201`/`202` con lo stato sopra. Restano (rifiuto con motivo prima di creare la
  decisione, lo stato non cambia) `409 NO_APPROVER` del piano delle verifiche e della relazione al vertice e `409
  NO_REVIEWER` della non pertinenza.
- **Collegamenti:** `permissions` allineati agli atti (vedi col-0.1.3).

## Versione 0.24.0 (12 dicembre 2026): ventunesima riprova di sicurezza (giro 22, T-225…T-228) — indice dei cambi per le schermate

Migrazione **`0052_giro22_hardening.sql`** (nessuna conversione di dati: due funzioni del database riscritte, il trigger
del confronto e `agh_record_appointment`). `backend/openapi.yaml` ha `info.version: 0.24.0`.

| Contratto | Versione | Che cosa cambia per le schermate |
|---|---|---|
| `contratto-api.md` (questo) | **0.24.0** | regola delle origini in parole semplici; scelta automatica delle persone (sotto) |
| `contratto-api-auth.md` | **auth-0.1.14** | la riautenticazione con un codice di recupero non vale per confermare le nomine; inviti e azzeramenti: quando fanno «origine» |
| `contratto-api-confronto.md` | **conf-0.1.2** | il primo riferimento dopo un ritiro → `202` se lo imposta chi ha chiesto il ritiro (o un suo legato) o se è più basso del ritirato |
| `contratto-api-collegamenti.md` | **col-0.1.2** | anche la **decisione** su un collegamento (da `/integrations/:id/decision` e da `/tasks/:id/decision`) chiede una sessione vera |
| `contratto-api-verifiche.md` | **audit-0.10.4** | rapporto con verifica anticipata: verificatore scelto dal punto unico; nessuno ammesso → attività `audit_verifier_missing` |

### Cambi per il frontend (0.24.0)

- **Chi diventa «origine» (T-228), in parole semplici.** Una persona diventa «origine» di un'altra (e quindi resta
  esclusa dagli atti in cui l'altra è parte in causa, e viceversa, per 12 mesi) **solo se compie un atto che può darle
  il controllo dell'account o del ruolo dell'altra**:
  - crea l'account con un ruolo, oppure nomina o cambia il ruolo (o l'amministrazione degli accessi), come prima;
  - genera un collegamento di invito o di reimpostazione che **torna a lei** (lo vede o lo consegna lei);
  - cambia l'indirizzo e-mail di un'altra persona (oggi nessuna rotta lo fa; se arriverà, registrerà l'origine).

  **Non** è origine: l'**azzeramento del solo secondo fattore** (la password resta della persona; l'avviso urgente
  alla persona resta) e l'invito o la reimpostazione **consegnati per e-mail alla persona** (`deliveredTo: 'email'`)
  senza cambio di ruolo. **Eccezione:** un azzeramento del secondo fattore seguito, **entro 72 ore e dallo stesso
  autore**, da uno degli atti dell'elenco conta, dalla data dell'azzeramento. Le righe già registrate non si cancellano:
  quelle «da azzeramento» semplicemente non contano più (regola applicata al caricamento, nessuna migrazione).
  Chi propone a un'altra persona l'invito di chi governa non diventa più origine (il collegamento non torna a lui).
  Effetto sulle schermate: meno blocchi `403 SEGREGATION_OF_DUTIES` dopo un semplice azzeramento del secondo fattore;
  forma degli errori invariata.
- **Scelta automatica delle persone (T-225).** Ogni punto che assegna da solo una persona (verificatore della
  verifica anticipata, approvatore del piano di verifiche, custode della segnalazione nell'ombra, revisione e scadenza
  della sperimentazione) sceglie la **prima persona ammessa**
  secondo la stessa regola usata al momento dell'atto, origini comprese; mai «il primo CAIO in elenco». Se nessuno è
  ammesso l'attività nasce **senza assegnatario** o con l'attività «manca …» e il motivo in parole: mai un vicolo cieco.
  Approvazione del piano di verifiche: chi è legato per origine a chi l'ha generato o valutato → `403
  SEGREGATION_OF_DUTIES` (`SoD-AUD-2`).
- **Confronto (T-226)**, **conferma delle nomine (T-227)**, **collegamenti (T-223)**: vedi i contratti di presidio.
- **Nomine senza seconda persona.** L'attesa (`ROLE_WAITING_HOURS`, predefinita 72 ore) non scende mai sotto **24 ore**,
  anche se configurata più bassa; il database rifiuta un'attesa più breve.

## Versione 0.23.0 (11 dicembre 2026): ventesima riprova di sicurezza (giro 21, T-219…T-224) — indice dei cambi per le schermate

Migrazione **`0051_giro21_hardening.sql`** (nessuna conversione di dati: una colonna nullable in `auth_sessions`, una
colonna `initiative_benefits.edited_by` con valore predefinito vuoto, funzioni e trigger riscritti). `backend/openapi.yaml`
ha `info.version: 0.23.0`.

| Contratto | Versione | Che cosa cambia per le schermate |
|---|---|---|
| `contratto-api.md` (questo) | **0.23.0** | origini nei due versi per tutti gli atti (sotto) |
| `contratto-api-auth.md` | **auth-0.1.13** | conferma delle nomine: serve una sessione che ha provato il codice (`reason: 'session_without_mfa'`); avvisi di sicurezza alla persona |
| `contratto-api-confronto.md` | **conf-0.1.1** | sostituire un riferimento in vigore con un altro tipo o un'altra fonte → `202` in attesa |
| `contratto-api-iniziative.md` | **ini-0.1.2** | chi modifica un beneficio è parte in causa; valore di partenza già rilevato → `409 BASELINE_ALREADY_RECORDED` |
| `contratto-api-collegamenti.md` | **col-0.1.1** | gestione dei collegamenti solo con una sessione vera (`403 … reason: 'session_required'`) |
| `contratto-api-shadow.md` | **shadow-0.1.3** | codici di seguito del seme generati a ogni semina (nessun codice fisso) |
| `contratto-api-report.md` | report-0.3.1 | SoD-BRD-1/2 anche verso chi ha creato, invitato o nominato chi prepara (messaggio nuovo) |

### Cambi per il frontend (0.23.0)

- **Origini nei due versi (T-221).** Fino alla 0.22.0 una parte in causa escludeva da un atto chi lei aveva creato,
  invitato o nominato (i suoi «discendenti»). Ora esclude anche **le sue origini**: chi ha creato, invitato, nominato (o
  reimpostato le credenziali di) una parte in causa, a catena, per 12 mesi per anello. Vale per ogni atto che usa le
  origini (relazione al vertice, decisioni, prove, verifiche, iniziative, confronto, collegamenti, nomine). Stessa forma
  dell'errore: `403 SEGREGATION_OF_DUTIES` con `details.rule` e `details.partyReason`, che per un'origine comincia con
  «è origine di <nome> …». Messaggio della relazione al vertice per chi l'ha creata: «Chi ha preparato la relazione
  deriva da te (l'hai creato, invitato o nominato tu, anche a catena): la rivede un'altra persona». I permessi in
  `permissions` lo tengono già in conto: nessun pulsante in più da nascondere.
- **Confronto (T-219).** `POST /comparison/references` risponde **`202` `status: 'awaiting_decision'`** anche quando il
  nuovo riferimento **sostituisce** quello in vigore con **un altro tipo** (obiettivo interno ↔ fonte esterna) o, a pari
  valore, con **un'altra fonte**. Vale subito (`201`) solo il primo riferimento, uno più severo dello stesso tipo o la
  conferma identica. Titolo dell'attività: «… sostituire il riferimento …» invece di «abbassare».
- **Iniziative (T-220).** Chi modifica definizione, metrica, unità, obiettivo o metodo di un beneficio dichiarato da un
  altro diventa **parte in causa** dell'iniziativa (`partyReason: 'ha modificato il beneficio'`): non rileva il valore
  di partenza, non misura, non approva (`403 SEGREGATION_OF_DUTIES`). Un secondo `POST …/baseline` su un valore già
  rilevato → **`409 BASELINE_ALREADY_RECORDED`** (il valore si azzera solo cambiando che cosa si misura, come prima).
- **Collegamenti (T-223).** Creare, cambiare indirizzo o avvisi, provare, chiedere l'approvazione e riprendere un
  collegamento richiedono una **sessione vera** (e-mail e password, con autenticazione recente). Con la sola
  intestazione dimostrativa → `403 FORBIDDEN` `details.reason: 'session_required'`. Fuori dalla modalità dimostrativa
  l'intestazione `X-Demo-User` → `401` su **ogni** rotta (come prima; ora provato rotta per rotta).
- **Conferma delle nomine (residuo A).** `POST /role-proposals/:id/confirm` (e le conferme delle credenziali di chi
  governa) → `403 MFA_REQUIRED_TO_CONFIRM` con **`details.reason: 'session_without_mfa'`** e `details.how: 'POST
  /auth/reauthenticate con password e codice'` se la sessione non ha provato il codice dell'app (sessioni aperte prima
  della migrazione, accesso con un codice di recupero). Il frontend chiede password e codice e riprova.
- **Avvisi di sicurezza (T-222).** Azzeramento del secondo fattore da parte di un amministratore, cambio della password
  e reimpostazione con collegamento → avviso urgente alla persona (`auth.mfa_reset`, `auth.password_changed`,
  `auth.password_reset`) sempre, e-mail con l'invio acceso anche con preferenza «nessuna».

## Versione 0.22.0 (11 dicembre 2026): integrazione dei presìdi nuovi — indice «che cosa c'è di nuovo per il frontend»

Numerazione unica dopo l'integrazione. `backend/openapi.yaml` ha `info.version: 0.22.0` (stesso numero di questo
file). Ogni contratto di presidio porta in testa la sua versione finale:

| Contratto | Versione finale | Che cosa c'è di nuovo per il frontend | Dove |
|---|---|---|---|
| `contratto-api.md` (questo) | **0.22.0** | i punti qui sotto; 0.21.0 «Sicurezza degli accessi»; 0.10.2 origini degli account | sezioni seguenti |
| `contratto-api-auth.md` | **auth-0.1.12** | invio delle e-mail e preferenze di avviso; chi conferma nomine e credenziali deve avere il secondo fattore **sempre** (`403 MFA_REQUIRED_TO_CONFIRM`) | testa del file |
| `contratto-api-report.md` | **report-0.3.0** | sezione 10 «Benefici e andamento economico» riempita dal presidio «Iniziative e valore» | R.13 e R.14 |
| `contratto-api-shadow.md` | **shadow-0.1.2** | codice per seguire la segnalazione: 52 caratteri a gruppi di 4 | SH.13 e SH.14 |
| `contratto-api-iniziative.md` | **ini-0.1.1** | le misure scadute aprono l'attività anche nel giro quotidiano | §15 |
| `contratto-api-cultura.md` | **cul-0.1.2** | rilascio quotidiano delle esperienze; promemoria, ritardo e richiamo al CAIO sui controlli | §15 |
| `contratto-api-collegamenti.md` | col-0.1.0 | nessun cambio dall'integrazione | §15 |
| `contratto-api-confronto.md` | conf-0.1.0 | nessun cambio dall'integrazione | §15 |

### Cambi per il frontend (0.22.0)

- **`GET /modules`**: `features` per ogni presidio è ora un dato della definizione (stessi valori di prima:
  `board_reporting` → `['board_reports']`, `shadow_ai` → `['shadow_cases']`, `value` → `['initiatives']`, `benchmark` →
  `['internal_comparison']`, `culture` → `['experiences', 'survey_import']`, `integrations` → `['outbound_chat']` solo
  con l'uscita configurata, `[]` per gli altri). Cambia la `description` di `board_reporting`: «Preparazione, revisione
  e approvazione della relazione al vertice e delle sue richieste di decisione.»
- **Wizard**: la categoria `da_determinare` ha `categoryText` «Non ancora inquadrabile: valgono gli obblighi più
  prudenti»; la frase `what` diventa «Non ancora inquadrabile: finché Compliance non chiarisce le risposte «non so»
  valgono gli obblighi più prudenti[; la vostra organizzazione è …].» (non più «Proposta da confermare da Compliance: da
  determinare»). Il titolo breve dell'attività d'esame è «Esaminare <impiego>: non ancora inquadrabile».
- **Wizard, proposte dell'assistente**: in `assistant.proposals[]` della sessione e in `assist.proposals[]` dell'esame
  c'è in più **`valueText`** (il valore in parole, come nei suggerimenti sulle schede). `value` resta per confronto.
- **Errori del giro automatico** (avvisi `jobs.failed`): etichette in parole anche per scadenza delle proposte di ruolo,
  fotografie del confronto, misure delle iniziative, rilascio delle esperienze e delle segnalazioni.

## Versione 0.21.0: pagina «Sicurezza degli accessi» e algoritmo delle impronte sostituibile

### `GET /security-events` (nuova, sola lettura)

- **Chi la vede:** CAIO, Security e chi ha il flag di amministratore della piattaforma. Tutti gli altri ricevono 403 `FORBIDDEN` con `details.readers`. La decisione sta nel punto unico `backend/src/domain/policy.ts` (`decideSecurityEventsRead`).
- **Parametri:**
  - `period`: `24h`, `7d` (predefinito), `30d` oppure `90d`;
  - `group`: `access`, `segregation`, `roles`, `credentials`, `chain` oppure `jobs`; senza `group` arrivano tutti i gruppi;
  - `limit`: da 1 a 100, predefinito 50;
  - `cursor`: il `nextCursor` della pagina precedente.

  Un parametro sconosciuto o un valore non valido danno 400 `VALIDATION_ERROR`.
- **Risposta:** `{ period, from, to, attention: { count, heading, sentence }, counts, retentionDays, truncated, items, nextCursor }`.
  - `counts` dà, per ognuno dei sei gruppi (anche a zero), il numero di voci del periodo. Non dipende dal filtro `group`.
  - `attention` conta le voci «da guardare adesso» di tutti i gruppi.
  - `truncated: true` vuol dire che una fonte ha superato le 5000 righe lette al più nel periodo; si leggono le più recenti.
- **Ogni voce:**
  - `id` porta il prefisso della fonte: `se:`, `ae:`, `ck:` oppure `jf:`;
  - `group`, `firstAt`, `lastAt`, `count`, `attention`;
  - `sentence`, `meaning` e `todo`: frasi del server, composte alla fonte con il glossario e da mostrare così come sono;
  - `link` (relativo, oppure `null`) e `personName`;
  - `technical: { kind, source, sourceIp, userAgent, summary, detail }`. È l'unico posto dove compaiono indirizzi, user agent e codici. `summary` è il testo memorizzato nel registro, identico byte per byte.
- **Regola «da guardare adesso»:**
  - almeno 5 accessi non riusciti della stessa persona nello stesso quarto d'ora;
  - account bloccato per password o per secondo fattore;
  - credenziali di chi governa rilasciate dopo l'attesa;
  - nomine «a ping-pong»;
  - ruolo o flag di amministratore cambiati direttamente nel database, fuori dalla piattaforma;
  - almeno 3 tentativi respinti per separazione dei compiti della stessa persona nello stesso giorno;
  - ultima verifica della catena non riuscita;
  - lo stesso oggetto che fallisce nel giro automatico per 3 giri di fila.
- **Che cosa non esce mai:** hash, token, segreti, e-mail. Gli eventi senza organizzazione o di altre organizzazioni non compaiono mai. La lettura non lascia traccia nel registro, come le altre letture del registro (`/audit-trail`, `/audit-chain`).

### `GET /security-events/attention` (nuova)

- Risponde al vertice, oltre che a CAIO, Security e amministratore. Restituisce solo `{ period, from, to, attention: { count, heading, sentence }, counts, truncated }`. Qui `counts` conta, per gruppo, solo le voci da guardare.
- Non contiene nomi, indirizzi né frasi delle singole voci.
- **Motivo:** il vertice risponde dell'organizzazione e deve sapere se c'è qualcosa di insolito. I dettagli sugli accessi delle persone sono dati personali e li segue chi presidia la sicurezza (minimizzazione).

### `GET /audit-chain`: campi in più

- `chains[].headAlg`: algoritmo dell'impronta della riga di testa.
- `newEntriesAlg`: algoritmo con cui il server calcola le voci nuove.
- `algorithmNote`: frase pronta da mostrare.
- `headHash` può avere 64, 96 o 128 cifre, a seconda dell'algoritmo.
- Il documento di `/audit-chain/head` ha in più `chains[].hashAlg`. Il formato resta `agh-chain-head/1`.

### Impronte del registro (nessun cambio di forma per le altre rotte)

- Ogni voce di `audit_events` e `security_events` registra il proprio algoritmo nella colonna `hash_alg`.
- Il server sceglie l'algoritmo delle voci nuove con `AUDIT_CHAIN_HASH`. Il predefinito è `sha256`; sono ammessi anche `sha384`, `sha512`, `sha3-256` e `sha3-512`.
- La verifica controlla ogni voce con il suo algoritmo e accetta catene miste.
- La firma ML-DSA dell'impronta di testa è facoltativa e si fa fuori dalla piattaforma, con le chiavi fuori dal database e dal deposito. Vedi `docs/sicurezza/08-crittografia-e-post-quantum.md`.
- La migrazione 0044 non converte dati: le voci esistenti restano `sha256` e la catena esistente resta integra.

### Cambi per il frontend

1. In `frontend/src/api/securityEvents.ts` la rotta e i campi proposti sono quelli del server. Non c'è niente da rinominare.
2. Campi nuovi, facoltativi:
   - `technical.source`, `technical.summary` e `technical.detail` (da mostrare solo nel blocco tecnico);
   - `to`, `truncated` e `nextCursor`; con `nextCursor` diverso da `null` si chiede la pagina successiva con `cursor=`.
3. `counts` arriva sempre con tutti e sei i gruppi.
4. `retentionDays` viene dalla configurazione del server. L'etichetta «Ultimi 90 giorni (tutto ciò che si conserva)» è vera solo se vale 90: meglio comporla con il valore ricevuto.
5. `canSeeSecurityEvents` resta com'è per la pagina completa. Per il vertice si può mostrare il solo conteggio con `GET /security-events/attention`, ad esempio in un riquadro della dashboard. Agli altri ruoli quella rotta risponde 403.
6. Pagina del registro non alterabile: si possono mostrare `algorithmNote` e, accanto all'impronta di testa, `headAlg`. Le impronte possono essere più lunghe di 64 cifre.

## Versione 0.10.2: origini degli account, credenziali di chi governa in due persone, nomi brevi

Ventesimo giro (T-215…T-218 e debito del giro 19). Migrazione **`0039_account_origins.sql`**: **nessuna conversione di
dati** (solo tabella nuova, colonne con valore predefinito, vincoli allargati, permessi, funzioni e un trigger). Le
origini delle persone già esistenti **non sono ricostruite**: per loro contano solo le nomine già registrate in
`role_appointments` (0038), lette come origine di chi le ha proposte. Persone e credenziali: **auth-0.1.11** in
[`contratto-api-auth.md`](contratto-api-auth.md).

**Origini (T-215, T-216).** Chi ha messo le mani sulle credenziali o sul ruolo di un account ne è **origine**: creazione e
invito (di qualunque ruolo), collegamento di reimpostazione, azzeramento del secondo fattore, nomina (chi la propone),
flag di amministratore (chi lo propone), collegamento consegnato a chi conferma, recupero dopo l'attesa. **La sola
conferma di una nomina non è un'origine.** Ogni anello vale 12 mesi (`ROLE_INHERIT_MONTHS`) e sempre per le decisioni
aperte prima di lui; la catena si segue senza limite di profondità, con guardia dei cicli. Un account non decide, non
verifica, non revisiona, non approva e non conferma dove una sua origine (anche a catena) è parte in causa o proponente:
vale in **ogni** regola del punto unico (decisioni di riduzione, revisione delle prove, verifica dell'esito delle
azioni, accettazione del rischio, atti sugli incidenti e sui fornitori, sorveglianza, verifiche indipendenti, MVP 3).
Il motivo è nel testo del rifiuto, per esempio «è stato creato da Aaron Abate, a sua volta derivato (catena di 2 anelli:
Franco Serra → Aaron Abate → Abele Abba) da Franco Serra, che è responsabile dell'impiego coinvolto».

**`GET /people?purpose=system_owner&systemId=`** (nuovo scopo). Chi può essere responsabile dell'impiego: un auditor è
sempre escluso («Un auditor non può essere responsabile di impieghi»); con `systemId` sono esclusi anche, con il motivo,
quelli che il punto unico non ammette (chi verifica l'impiego in una verifica aperta o pianificata). Impiego di un altro
tenant → 404.

**`systemShortName`.** Ogni oggetto di una risposta che porta `systemId` e `systemName` ha ora anche `systemShortName`
(nome breve dell'impiego, da un punto solo). Non sui registri, sul Wizard e sul catalogo.

**Registro (`presentation`).** I codici interni si tolgono solo dalla parte scritta dal modello del server: il testo di
una persona (tra virgolette o il titolo di una prova caricata) resta com'è («ticket INC-2031-007» non diventa «ticket»).

**Verifica della catena.** `event_chain_progress` non è più scrivibile da `agh_app`: il punto di ripresa avanza solo con
una funzione del database che riverifica il tratto dichiarato. Una verifica ripresa a metà non è registrata come
completa (`event_chain_checks.verified_from` > 1; la verifica quotidiana la rifà intera).

### Cambi per il frontend (0.10.2)

| Dove | Cambio |
|---|---|
| Rifiuti 403 delle decisioni e delle verifiche | Il motivo può dire «è stato creato da …», «ha ricevuto l'invito da …», «catena di N anelli: … → …». Nessun campo nuovo: è `error.message` / `details.partyReason`. |
| `GET /people` | Nuovo `purpose=system_owner` (con `systemId` facoltativo). Stessa forma delle altre (`excluded`, `excludedReason`). |
| Ogni risposta con `systemId` + `systemName` | Nuovo `systemShortName` (stringa). |
| Registro | `presentation` non toglie più i codici dal testo delle persone. |
| `GET /users` | `roleSince` e `waitingUntil` arrivano **solo** per chi ha una nomina registrata (ruoli di governo o flag di amministratore); per i ruoli ordinari sono `null`. |

## Versione 0.10.1: testi alla fonte senza riscritture in uscita, nomine in due persone, sollecito dal punto unico

Diciannovesimo giro (T-210…T-214). Migrazioni **`0037_generated_texts.sql`** (testi già salvati delle attività e degli
avvisi generati dal server, solo dove il codice è riconoscibile con certezza; il registro non si tocca) e
**`0038_role_governance.sql`** (proposte e nomine, trigger del registro sui cambi di ruolo, tetto agli eventi di
sicurezza per transazione, punto di ripresa della verifica della catena). Persone e nomine: **auth-0.1.10** in
[`contratto-api-auth.md`](contratto-api-auth.md).

**T-211: niente più riscritture in uscita.** Il server non passa più ogni risposta nel glossario (il gancio globale della
0.9.9 è tolto). Il glossario vale **alla fonte**, quando il server compone un testo (titoli e note delle attività,
avvisi, frasi della storia, messaggi d'errore); l'elenco dei campi generati è `GENERATED_TEXT_FIELDS`
(`backend/src/text/glossary.ts`). I testi scritti dalle persone (titoli, descrizioni, motivazioni, note) e le voci del
registro escono **byte per byte** come sono salvati.
- Registro (`GET /audit-trail`, `GET /systems/:id/audit-trail`, `GET /vendors/:id/history`, `history[]` dei dettagli):
  `summary` è il testo **salvato**; la frase di presentazione (senza codici interni, «prova» al posto di «evidenza») è
  nel campo nuovo **`presentation`**; `technicalSummary` resta (uguale a `summary`). Il registro non si riscrive mai.
- `refCode` (aggiunto in uscita dalla 0.9.9) **non c'è più**: i codici stanno nei testi salvati come sono stati scritti,
  e dove servono in campi propri (es. `originCode`).
- Azioni: campo nuovo `originCode` (codice dell'incidente d'origine); `originLabel` senza codice («dall'incidente
  «titolo»»).
- Testi delle attività e degli avvisi generati: formulazioni corrette (accordi, «prova» per «evidenza», «usi non
  autorizzati» per «shadow AI», «Acquisti» per «Procurement» nelle etichette).

**T-212.** Chi conduce una verifica e cambia ruolo, in **ogni** stato aperto (compreso `follow_up` e `suspended`): la
verifica passa a un altro auditor indipendente (da sospesa riprende con lui, `audit.engagement_resumed`) o si sospende
(`audit.engagement_suspended`); già sospesa e senza successore → evento e avviso urgente a CAIO e vertice.

**T-213: sollecito (`POST /tasks/:id/nudge`).** Chi può sollecitare lo decide il punto unico (`decide('task.nudge')`): chi
aspetta l'attività (chi l'ha chiesta o proposta, il responsabile dell'impiego) o chi governa (CAIO, Compliance); mai chi
ha l'attività; **mai la parte verificata sul lavoro di verifica dell'auditor** (`403 SEGREGATION_OF_DUTIES`,
`details.rule: 'SoD-AUD-11'`). Il messaggio è **solo una frase predefinita**: corpo `{ messageKey?: 'decision_needed' |
'deadline_close' | 'work_blocked' | 'info_ready' }` oppure `{ message }` uguale al testo di una frase; testo libero →
`400 VALIDATION_ERROR`. Il CAIO non è bloccato 24 ore dal sollecito di un'altra persona (conta solo il suo); per gli altri
resta `409 NUDGE_TOO_SOON`. Dettaglio dell'attività: `nudgePhrases: [{ key, text }]`, `lastNudgeMessage`.

**Decisioni.** `POST /tasks/:id/decision`: `deciderRoleNote` (testo) se chi decide ha il ruolo da meno di 30 giorni
(evento `task.decided_by_recent_appointee`); **`409 ROLE_CHANGED`** se il ruolo di chi decide cambia mentre la richiesta
è in corso (la decisione non si registra). Dettaglio dell'attività: `assigneeRoleNote`. Le parti in causa di ogni
decisione del punto unico comprendono quelle **ereditate** (chi è stato nominato da una parte in causa, 12 mesi; sempre
sulle decisioni già aperte alla nomina) e chi è nel periodo di attesa di una nomina; il motivo è nel testo del rifiuto.

**Catena delle impronte.** La verifica quotidiana non gira più nella transazione del giro: parte dopo, a segmenti di
sola lettura, senza lock; `GET /audit-chain` invariato (l'esito arriva in `lastCheck` come prima).

### Cambi per il frontend

*Possibili rotture*:
- Registro: `summary` torna il testo salvato (può contenere codici come «VER-2026-002 · …»); per la frase da mostrare
  usare **`presentation`**. `refCode` non c'è più.
- Testi liberi: escono come scritti (prima il server poteva cambiarne parole o articoli); confronti di testo sui titoli
  generati delle attività e degli avvisi vanno aggiornati.
- Sollecito: un messaggio libero dà `400`; usare `messageKey` (le frasi sono in `nudgePhrases`).
- Decisione: nuovo `409 ROLE_CHANGED`.
- Persone: vedi auth-0.1.10 (`202` sul cambio di ruolo di governo, `link: null` per chi invita un ruolo di governo,
  `409 LAST_OF_ROLE_WARNING` sul cambio di ruolo, `lastOfRole` in `GET /users`, `429 INVITE_RATE_LIMITED`, stato `pending_confirmation`).

*Solo aggiunte*: `presentation` nelle voci del registro; `originCode` nelle azioni; `nudgePhrases`, `lastNudgeMessage`,
`assigneeRoleNote` nel dettaglio dell'attività; `deciderRoleNote` nella risposta della decisione; rotte `GET
/role-proposals`, `POST /role-proposals/:id/confirm|reject`, `POST /users/:id/admin`; avvisi `role.proposed`,
`role.appointed`, `role.revoked`, `role.ping_pong`, `role.proposal_rejected`.

## Versione 0.10.0: testi del Wizard alla fonte, dati per riga, sollecito, invito e cambio di ruolo

Diciottesimo giro (elenco unico delle schermate). Migrazioni `0033` (chiusura delle sessioni del Wizard), `0034` (nome
breve dell'impiego), `0035` (solleciti), `0036` (persone nuove e cambio di ruolo). Banca del Wizard **0.3.5**, regole
**`wizard-rules-0.3.3`**. Quello che 0.9.9 ha stabilito (`refCode`, titoli, etichette) non cambia.

**Wizard — testi dell'esame (voci 15, 21, 22, 28).**
- Domande d'esame (`GET /wizard/reviews/:id` e dettaglio della sessione, `questions[]`): `text` in parole semplici (dalla
  proposta del frontend, stesso significato giuridico); campi nuovi `reference` (riferimento di legge, solo qui),
  `ifYes`, `ifNo`, `why`, `examples: { yes, no }` (due esempi neutri), e dove servono `labels: { yes, no }`,
  `detailRequiredOn`, `detailLabel`. `E.q.art5_bis_conditions` ha `conditions` (testo intero), `checkWithLawyer: true` e
  `toReview: 'da rivedere con un legale'`. Nuova domanda `E.q.merged_lines` per le righe unite.
- Motivi dell'esame e della proposta (`motives[]`, `reasons[]`, `alerts[]`, segnali dell'assistente): il testo non porta
  più l'articolo («possibile pratica vietata», «possibile uso vietato: decide Compliance…»); il riferimento è in
  `reference` (es. `«AI Act, art. 5, paragrafo 1, lettera b bis)»`).
- Schede della banca (`GET /catalog/wizard-bank`, `card` nella sessione): campo `reference` (null se la scheda non cita
  norme). Banca 0.3.5: cambia solo il testo «perché» di due schede (il riferimento è passato in `reference`); domande,
  chiavi, condizioni e regole uguali alla 0.3.4 (archiviata in `banks/`). Le sessioni aperte restano sulla loro banca
  (impronta registrata); le proposte congelate tengono i testi di allora.
- `explanation` della proposta: campo nuovo `references: string[]`; «Domani:» → `«Primo passo:»`; frase iniziale «Da
  quello che ci hai detto finora». Avanzamento: `«Scheda N di circa M»` (prima «Domanda N di circa M»). Una sola voce:
  «Ti avvisiamo», «Abbiamo letto…», «Non diamo giudizi sull’esito» (prima la prima persona singolare). Niente più
  «(clienti: punteggio)»: `«il sistema produce <risultati> su persone identificabili: <persone>»`. «Voi come
  utilizzatore» → «la vostra organizzazione è <ruolo spiegato>»; «titolare» e «DPO» spiegati («il responsabile della
  protezione dei dati (DPO)»). Regola della nota: «L’esito proposto è meno grave di «alto rischio»».
- Vocabolario (`GET /catalog/profile-facts`, voci comprese della sessione): etichette di `usecase.art5.*`,
  `usecase.annexIII.*`, `usecase.art63Condition` e `classification.*` in parole semplici, con `reference` a parte.
- Sessione (`GET /wizard/sessions/:id`): campo nuovo `closure: { kind, kindText, byId, byName, byAuthor, at, reason } |
  null` — `kind` ∈ `closed_without_submit`, `prohibited_rejected`, `prohibited_suspended`, `review_cancelled`, `expired`
  (scadenza dopo 30 giorni: `byId` null). Le sessioni chiuse prima sono riempite dalla storia (migrazione 0033).
- Esame: `history[].outcomeText` e `review.outcomeText`; elenco `GET /wizard/reviews`: `lastOutcome`, `lastOutcomeText`
  (in attesa, rimandata all’autore, confermata, confermata con correzione, respinta, superata, annullata).
- Avvisi all'autore (link `{ kind: 'wizard_session', id }`, testo pronto in `body`): `wizard.returned` (rimandata, con il
  motivo), `wizard.review_confirmed` / `wizard.review_corrected` (con la categoria), `wizard.prohibited_decided`; l'avviso
  `wizard.session_closed_by_other` ha ora il motivo nel `body` (non più nel titolo) e il link alla sessione. Nuovo tipo di
  link `wizard_session`.
- Storia: la riga del seed `wizard.submitted` dice chi ha inviato («<autore> ha inviato a Compliance la proposta…»).
- **Voce 28, deciso così:** «Rimanda all'autore» NON richiede la lettura registrata del racconto. La condizione «racconto
  letto» vale per la conferma (le condizioni di un'attività sono per approvare), e il rimando è il passo che protegge:
  chiede all'autore di correggere, non decide nulla. Il server già lo consente oggi; nessun cambio.

**Testi per riga (voce 6).**
- `GET /tasks` (elenco, nuovo) e `GET /tasks/:id`, `GET /dashboard` → `decisions[]`: `consequenceIfIgnored` ora c'è anche
  per le attività che non sono decisioni (testo per categoria; quello scritto alla nascita, se c'è, prevale). Nell'elenco
  è `null` per le attività chiuse.
- `GET /incidents` e sintesi degli incidenti: `whatHappensNext` (per stato).
- `GET /vendors`: `whatHappensNext` (dal segnale più urgente) e `myBadges` (vedi voce 18).
- `GET /oversight/overview` → `todo[]`: `whatHappensNext` (per tipo).
- `GET /actions`: `whatHappensNext` (per stato; con il nome di chi verifica quando c'è).

**Proposte e riduzioni (voci 7, 12, 20, 23, 24).**
- `GET /tasks` e `GET /tasks/:id`: `submittedAt` (data della proposta, solo per le riduzioni proposte da una persona:
  `severity_downgrade`, `obligation_exclusion`, `incident_not_incident`, `penalty_waiver`, `action_postponement`,
  `action_review`; altrimenti null) e `reduction: { meanwhile, afterLapse, superseded, protect, outcomeText } | null`
  per le categorie della tabella T-205 (testi dal server: «nel frattempo vale…», che cosa resta se decade, perché è
  superata, che cosa resta sempre possibile; `outcomeText` per le proposte decadute o superate).
- Comunicazioni dovute (`GET /incidents/:id/obligations` e risposte di `assess`/`submit`): `pendingExclusion` ha in più
  `submittedAt` e `meanwhile`.
- `GET /incidents/:id` → `severity.pendingRevision: { revisionId, from, fromLabel, to, toLabel, requestedById,
  requestedByName, submittedAt, rationale, taskId, deciderName, dueAt, meanwhile } | null` (`rationale` solo a chi vede
  l'incidente per intero).
- `GET /actions/:id`: `nextPostponement: { isReview, text, deciderId, deciderName } | null` (azione da fare): chi
  approverebbe il prossimo rinvio o, dal terzo, chi deciderebbe il riesame — detto prima.
- `409 NO_DECIDER` e `409 REDUCTION_REPEAT_LIMIT`: `details.meanwhile` e `details.protect`; `REDUCTION_REPEAT_LIMIT` ha
  anche `details.reopensAt` (istante) e `details.reopensAtText` («3 gennaio 2027»), e il messaggio dice da quando si può
  riproporre.

**Contestazioni (voce 10).** `GET /vendors/:id` → `openDisputes[]`: `description` («<metrica> di <mese> sotto soglia
secondo la nostra misura | il rendiconto del fornitore»), `metric`, `period`, `periodLabel` (null se la contestazione non
nasce da una misura).

**Avvisi con testo pronto (voce 11).** `task.returned`, `decision.lapsed_no_decider`, `task.assigned` dopo una
disattivazione o un cambio di ruolo: `body` con il perché in parole semplici; link all'attività quando è una sola.

**Nome breve dell'impiego (voce 14).** `GET /systems`, `GET /systems/:id` (in testa e in `identity`): `shortName` (2–60
caratteri). Si può scrivere in `POST /systems` e `PATCH /systems/:id` (`shortName`, facoltativo). Se manca: fino a 40
caratteri il nome; oltre, la parte dopo l'ultimo « · » tagliata a 40 caratteri sull'ultima parola, con «…». Gli impieghi
nati dal Wizard hanno il nome breve dal titolo dell'uso e il nome lungo anche in `description`. Migrazione 0034: riempie
`short_name` per gli impieghi esistenti con la stessa regola e copia il nome lungo nella descrizione vuota. (I nomi
«Sistema 003» stanno solo nei dati finti del frontend: il seed del backend li ha già nomi veri dalla 0.9.9.)

**Sollecito (voce 9).** `POST /tasks/:id/nudge` `{ message?: string ≤ 300 }` → `201 { nudgeId, nudgedAt, toUserId,
nextAllowedAt }`.
- Chi: chi aspetta l'attività (chi l'ha chiesta o proposta, il responsabile dell'impiego) o chi governa (CAIO,
  Compliance); mai chi ce l'ha (`403`); attività chiusa o senza persona → `409 TASK_NOT_NUDGEABLE`; chi non la vede → 404.
- Limiti: una volta ogni 24 ore per attività (`409 NUDGE_TOO_SOON`, `details: { lastNudgeAt, nextAllowedAt, hours }`);
  la stessa persona al massimo 3 volte in 24 ore da chi sollecita (`409 NUDGE_PERSON_LIMIT`); al massimo 10 solleciti in
  24 ore per chi sollecita (`409 NUDGE_DAILY_CAP`), sempre con `details.nextAllowedAt`.
- Effetti: avviso `task.nudged` a chi ha l'attività (link, testo pronto con il messaggio), evento `task.nudged`.
- `GET /tasks/:id`: `lastNudgeAt`, `lastNudgeByName`, `nudgeCount`, `canNudge`, `nudgeAvailableAt`, `nudgeBlockedReason`.

**Fornitori: il vertice e il rinnovo (voce 18).** Verificato: l'assegnazione è giusta. Il fascicolo del rinnovo va al
referente del rapporto; la decisione al CAIO o al vertice (al solo vertice per i fornitori critici in modalità enterprise);
il vertice riceve solo i promemoria d'escalation. «Preparare il rinnovo del contratto» al vertice veniva dal frontend, che
mostrava i segnali del fornitore (`badges`) come compiti di chi guarda. Nuovo `myBadges`: i segnali che toccano davvero a
chi guarda (un'attività aperta sua della stessa natura, oppure è il referente del rapporto per DPA e diritti mai usati).

**Persone: invito e cambio di ruolo (voce 1).** Dettagli in `contratto-api-auth.md`, sezione auth-0.1.9:
`POST /users` (persona nuova con invito) e `POST /users/:id/role` (cambio di ruolo dal punto unico).

**Non fatto in questo giro:** voce 19 (aggregati `GET /compliance/overview`, `/evidence/overview`,
`/documents/required`, id del responsabile nelle righe della catena, testi guida del catalogo). I `summary` dei requisiti
del catalogo (`GET /catalog/requirements`) contengono ancora riferimenti di legge nel testo: vengono dalla tassonomia
(`docs/analisi/tassonomia.json`), che in questo giro non si tocca.

### Cambi per il frontend

*Possibili rotture* (testi e versioni):
- Banca **0.3.5** e regole **`wizard-rules-0.3.3`**: confronti con «0.3.4» / «wizard-rules-0.3.2» vanno aggiornati.
- Testi del Wizard: «Domanda N di circa M» → «Scheda N di circa M»; «Domani:» → «Primo passo:»; voce plurale («Ti
  avvisiamo», «Abbiamo letto…»); motivi e segnali senza articolo nel testo (il riferimento è in `reference`); domande
  d'esame con il testo nuovo. Il frontend può smettere di usare la propria copia in `examQuestions.ts`.
- Avviso `wizard.session_closed_by_other`: il motivo non è più nel titolo, è nel `body`.
- `REDUCTION_REPEAT_LIMIT`: il messaggio cambia (dice la data).

*Solo aggiunte*, campo per campo:
- Wizard: `questions[].reference|ifYes|ifNo|why|examples|labels|detailRequiredOn|detailLabel|conditions|checkWithLawyer|toReview`;
  `motives[].reference`, `reasons[].reference`, `alerts[].reference`, segnali `reference`; `card.reference`;
  `explanation.references`; voci comprese `reference`; `GET /catalog/profile-facts` → `reference`; sessione `closure`;
  esame `history[].outcomeText`, `review.outcomeText`; `GET /wizard/reviews` → `lastOutcome`, `lastOutcomeText`;
  avvisi `wizard.returned`, `wizard.review_confirmed`, `wizard.review_corrected`, `wizard.prohibited_decided`; link
  `wizard_session`.
- Attività: `consequenceIfIgnored` (anche nell'elenco), `submittedAt`, `reduction`; dettaglio `lastNudgeAt`,
  `lastNudgeByName`, `nudgeCount`, `canNudge`, `nudgeAvailableAt`, `nudgeBlockedReason`; rotta `POST /tasks/:id/nudge`;
  avviso ed evento `task.nudged`.
- Righe: `whatHappensNext` in incidenti, fornitori, sorveglianza (`todo[]`), azioni; `myBadges` nei fornitori.
- Incidenti: `severity.pendingRevision`; `pendingExclusion.submittedAt|meanwhile`.
- Azioni: `nextPostponement`.
- Fornitori: `openDisputes[].description|metric|period|periodLabel`.
- Errori: `details.meanwhile|protect` (NO_DECIDER, REDUCTION_REPEAT_LIMIT), `details.reopensAt|reopensAtText`.
- Avvisi: `body` in `task.returned`, `decision.lapsed_no_decider`, `task.assigned` (dopo disattivazione o cambio di
  ruolo).
- Impieghi: `shortName` (lettura e scrittura).
- Persone: `POST /users`, `POST /users/:id/role` (contratto auth-0.1.9); avviso `user.role_changed`.

## Versione 0.9.9: conservazione non aggirabile (T-209), elenco = dettaglio, testi pronti alla fonte

Diciassettesima riprova (audit-0.10.3). Migrazione `0032`.

**T-209 — gli eventi di sicurezza recenti non si cancellano con le credenziali dell'applicazione.** Nessuna rotta nuova.
Dopo l'inserimento cambiano solo il contatore (sale di 1–10 per volta) e l'ultimo istante (mai indietro, solo «adesso»);
un evento nuovo nasce con istanti di adesso; una riga è vecchia solo se lo sono il primo e l'ultimo istante; la chiusura
di segmento non la chiama più l'applicazione con una soglia sua (funzione `security_events_retention_purge()` senza
argomenti, soglia nella tabella `security_retention_settings`, scrivibile solo dal proprietario); l'àncora registra
quante righe, da quale a quale posizione, il più vecchio e il più recente istante e la soglia.

**Limiti della sessione del database** (`DB_STATEMENT_TIMEOUT_MS` 30000, `DB_LOCK_TIMEOUT_MS` 10000,
`DB_IDLE_IN_TX_TIMEOUT_MS` 60000; in produzione mai senza limite): una richiesta che supera un limite risponde come oggi
a un errore del database (`500`), un'attesa di lock oltre 10 s idem. La verifica quotidiana della catena alza il limite per
sé (10 minuti).

**Debito.**
- `GET /jobs/failures`: ogni elemento ha `jobText` (il lavoro in parole) e `category` sempre valorizzata. Titolo della
  notifica `job.items_failed`: dice che cosa non è stato elaborato («… dal giro automatico: decadenza delle proposte senza
  chi decide: attività «…»»). Evento `job.item_failed`: `after.jobText`.
- `POST /reductions/reopen`: una riapertura per oggetto ogni 30 giorni; oltre → `409 REOPEN_LIMIT`, `details: { category,
  lastReopenedAt, reopenableAt, windowDays }`, ed evento/notifica `decision.reduction_insistence` con `after.via: 'reopen'`
  (titolo «Richieste ripetute di riaprire …»). Gli eventi d'insistenza delle proposte hanno `after.via: 'propose'`.

**Voce 25 — elenco e dettaglio con la stessa regola.** `GET /incidents` non mostra più gli incidenti che la persona non
può aprire: prima i ruoli non coinvolti (responsabili di altri impieghi, Acquisti, HR) vedevano una sintesi che in
dettaglio rispondeva `404`. Ora vedono solo gli incidenti dei propri impieghi o in cui sono coinvolti (come il dettaglio).
Test generato su tutte le risorse con elenco e dettaglio (`backend/test/list-detail.test.ts`): impieghi, incidenti,
azioni, attività, fornitori, sessioni del Wizard, punti decisionali, verifiche, rilievi, piani; l'unica incoerenza trovata
era questa.

**Voci 26–27 — azioni e rilievi per chi guarda.**
- `nextStep` di un rilievo da decidere (dettaglio dell'azione d'origine «rilievo», verifiche):
  - responsabile (dell'azione o dell'impiego): `«Un rilievo aspetta la tua decisione»` → `«Decidi il rilievo»`;
    `«… da oltre il termine»` → `«Decidi il rilievo: il termine è passato»`;
  - chi può decidere per ruolo (CAIO, Compliance, Security) ma non ne risponde: → `«Segui il rilievo: lo decide
    <nome>»` / `«Decidi il rilievo se serve: <nome> è oltre il termine»`, frase che dice che può decidere anche lui;
  - chi può accettare il rischio: `«Un rilievo aspetta una decisione»` → `«Decidi o accetta il rischio sul rilievo»`;
    `«Un rilievo è senza decisione oltre il termine»` → `«Decidi o accetta il rischio: il rilievo è oltre il termine»`.
  - `GET /audit/overview` → `todo[].heading` del rilievo scaduto: → `«Sollecita o decidi il rilievo oltre il termine»`.
- `GET /actions?filter=mine` («da fare da me»): oltre alle azioni di cui sei responsabile, quelle in cui un'attività
  aperta aspetta te (rilievo da decidere, riesame al terzo rinvio) e quelle dichiarate eseguite di cui sei il
  verificatore nominato.

**Parole (voci 2–5, 13, 16, 17).** Un solo glossario nel backend (`backend/src/text/glossary.ts`, le 15 voci del
frontend). Tutte le risposte dell'API, tranne `/wizard/*` e `/catalog/*` (testi giuridici), escono già pulite nei campi
di testo del server (`heading`, `sentence`, `summary`, `summaryTitle`, `context`, `label`, `note`, `message`,
`statusLabel`, `statusText`, `originLabel`, `stepLabel`, `whatHappensNext`, `consequenceIfIgnored`, `meanwhile`, `reason`,
`need`, `kindLabel`, `actionLabel`, e `title` tranne quando è scritto da una persona: incidenti, azioni, impieghi,
fornitori, rilievi):
- **codici interni** (AZ-, INC-, VER-, DP-, SCH-…) tolti dal testo; se l'oggetto non ha già `code`, il codice tolto è in
  `refCode` (nuovo campo, stesso oggetto). Esempi: `context: «INC-2026-001 · Supporto Clienti»` → `«Supporto Clienti»` +
  `refCode: «INC-2026-001»`; `originLabel: «da incidente INC-2026-000»` → `«da incidente»` + `refCode`; storia
  (`/audit-trail`, `history[]`): `summary: «VER-2026-002 · Indipendenza …»` → `«Indipendenza …»` + `refCode`;
  `title: «AZ-2026-0004: Riportare …»` → `«Riportare …»` + `refCode`; `context: «Sorveglianza umana · Selezione CV ·
  DP-011-01»` → `«Sorveglianza umana · Selezione CV»` + `refCode`.
- **sigle delle regole** (`SoD-…`) tolte dai messaggi d'errore: restano in `error.details.rule`.
- **termini ritirati**: «evidenza/evidenze» → «prova/prove» (con gli articoli: «l’evidenza» → «la prova», «un’evidenza»
  → «una prova», «ed evidenze» → «e prove»); «board» → «vertice» («Report al board» → «Relazione al vertice»); «Shadow
  AI» → «Usi non autorizzati»; «procurement» → «Acquisti»; «system owner» → «responsabile d’impiego»; «il sistema
  <Nome>» → «l’impiego <Nome>».
- **«Tocca a te»** sempre seguito da «:» (`«Tocca a te classificare»` → `«Tocca a te: classificare»`, e così per
  contestare, decidere, verificare, dare un parere, approvare, limitare il danno, validare l’analisi, chiudere
  l’incidente).
- **`nextStep.heading` con un verbo**: `«Allarme: esame troppo rapido»` → `«Valuta l’allarme: esame troppo rapido»`
  (con azione) o `«Segui l’allarme: …»` (senza); `«Allarme sulla sorveglianza»` → `«Valuta l’allarme sulla
  sorveglianza»`; `«Nuovo uso da verificare»` → `«Verifica il nuovo uso»`; etichetta fornitore `«Da verificare per X»` →
  `«Verifica l’uso per X»`; incidenti `«Uso da sospendere»` → `«Sospendi l’uso e informa il fornitore»`, `«Il danno è
  sotto controllo?»` → `«Conferma che il danno è sotto controllo»`, `«Le azioni sono state eseguite»` → `«Passa alla
  verifica di chiusura: le azioni sono eseguite»`; verifiche `«Indipendenza confermata»`, `«Criteri e campione pronti»`,
  `«Lavoro sul campo completo»` → `«Chiudi il passo: …»`, `«Ogni rilievo ha una decisione»` → `«Chiudi la verifica: …»`,
  `«Legami dichiarati che nessuno può valutare»` → `«Escludi la persona: …»`, `«Un membro della squadra non è
  indipendente»` → `«Escludi dalla squadra chi non è indipendente»`, `«Risulti coinvolto con l’impiego»` → `«Escluditi
  dalla verifica: …»`. Le intestazioni di stato senza nulla da fare (es. «Incidente chiuso», «Rischio accettato») restano.
- `GET /modules`: `label` di `evidence` `«Controlli ed evidenze»` → `«Controlli e prove»`, di `shadow_ai` `«Shadow AI»` →
  `«Usi non autorizzati»`, di `board_reporting` `«Report al board»` → `«Relazione al vertice»`. Passo del percorso
  d'ingresso `«Controlli ed evidenze»` → `«Controlli e prove»`.
- Seed: gli impieghi di esempio «Sistema 001…006» hanno nomi veri (Smistamento richieste, Riassunto riunioni,
  Previsione scorte, Traduzione documenti, Ricerca interna, Analisi reclami).
- Test del codice (`backend/test/texts.test.ts`): con tutte le persone del seed, sulle rotte principali (cruscotto,
  impieghi, incidenti, azioni, attività, avvisi, storia, fornitori, sorveglianza, verifiche, sessioni, presidi e i
  dettagli): nessun codice interno, nessuna sigla di regola, nessun termine ritirato, «Tocca a te:».

**Non fatto in questo giro** (vedi il rapporto): testi del Wizard (voce 15) e voci 21, 22, 28; dati (voci 6, 7, 9, 10,
11, 12, 14 nome breve, 20, 23, 24); voce 1 (invito e cambio di ruolo); voce 18; voce 19.

### Cambi per il frontend

*Possibili rotture* (il frontend oggi ripulisce i testi da sé: può smettere, e deve smettere di cercare i vecchi testi):
- `GET /incidents`: meno righe per i ruoli non coinvolti (nessuna riga che poi risponde 404).
- Tutti i testi elencati sopra: confronti su testi esatti (es. «Tocca a te contestare», «Controlli ed evidenze», «Shadow
  AI», «Un rilievo aspetta la tua decisione») vanno aggiornati. I codici non sono più nei testi: per mostrarli si usa
  `code` o il nuovo `refCode`.
- `GET /actions?filter=mine` conta anche i rilievi da decidere, i riesami e le verifiche nominate.
- `POST /reductions/reopen`: nuovo `409 REOPEN_LIMIT`.

*Solo aggiunte*: `refCode` (dove un codice è stato tolto da un testo); `jobText` in `GET /jobs/failures`;
`after.via` negli eventi d'insistenza; colonne nuove delle àncore (solo database).

## Versione 0.9.8: il giro automatico non si ferma su un oggetto, registro con catena delle impronte (T-208)

Sedicesima riprova di sicurezza (audit-0.10.2). Migrazione `0031`.

**T-208 — errori isolati per oggetto.** Il giro automatico (ogni 5 minuti) elabora ogni oggetto in un proprio punto di
salvataggio: un dato anomalo (per esempio una proposta che punta a una comunicazione che non esiste più) viene
**saltato e registrato**, gli altri oggetti dello stesso tenant sono elaborati, gli altri tenant non sono toccati.

- Evento `job.item_failed` (`after: { job, entityType, entityId, category, message, consecutive }`; messaggio senza dati,
  al più 200 caratteri): al primo fallimento, al terzo giro consecutivo, poi al più una volta al giorno.
- Notifica `job.items_failed` a chi amministra la piattaforma e al CAIO: «N scadenze non elaborate dal giro automatico:
  …», una al giorno (il titolo si aggiorna e torna «non letta»); **urgente** se un oggetto fallisce da 3 giri
  consecutivi («(N da più giri)»). `link: null`.
- `GET /jobs/failures` (CAIO, amministratore della piattaforma; altri → `403`): `{ open, persistent, items: [{ id, job,
  entityType, entityId, category, message, consecutive, firstFailedAt, lastFailedAt, resolvedAt, open, persistent }] }`
  (aperti e chiusi negli ultimi 30 giorni; al più 200). Un oggetto tornato a posto si chiude da solo al giro dopo.

**Catena delle impronte del registro.** Ogni evento di `audit_events` e `security_events` porta l'impronta della riga
precedente: chi modifica o cancella righe rompe la catena e la verifica lo mostra (dettagli e comandi in
`backend/README.md`, «Catena delle impronte del registro»).

- `GET /audit-chain` (CAIO, auditor, amministratore; altri → `403`): `{ chains: [{ table: 'audit_events' |
  'security_events', headSeq, headHash, lastCheck: { table, checkedAt, ok, rowsChecked, brokenAtSeq, detail } | null }],
  limit }`. `limit` è la frase del limite dichiarato, da mostrare così com'è.
- `GET /audit-chain/head` (stessi ruoli): documento JSON da scaricare (`Content-Disposition: attachment`) `{ format:
  'agh-chain-head/1', tenantId, generatedAt, chains: [{ table, chainKey, chainSeq, hash }] }`, da firmare e conservare
  fuori dal sistema.
- Il giro quotidiano verifica le catene: se una è rotta, evento `audit.chain_broken` e notifica **urgente**
  `audit.chain_broken` a CAIO, auditor e amministratore.
- Gli eventi di sicurezza più vecchi di 90 giorni si tolgono con una «chiusura di segmento» (àncora): nessun effetto
  sull'API.

**Debito chiuso.**

- **Evidenze, una sola verità**: `DECISION_RULES.evidence_review` ammette **Compliance, CAIO e Security** (come la
  rotta). Approvare un'evidenza (`POST /evidence/:id/review`, `outcome: 'approved'`) da parte di chi non è ammesso dalla
  regola fissata all'attività di revisione (anche se assegnata a mano) → `403 SEGREGATION_OF_DUTIES` con
  `details.rule: 'SoD-RED-2'`. Respingere resta possibile.
- **Avviso di decadenza accorpato** (`decision.lapsed_no_decider`): quando il contatore sale torna **non letto** (e in
  cima, urgente).
- **Tenant senza vertice**: il segnale di insistenza (tetto superato) va al CAIO; l'evento `decision.reduction_insistence`
  si scrive **una volta al giorno per oggetto** (`after.day`), non a ogni richiesta respinta.
- **Riaprire il tetto delle proposte**: `POST /reductions/reopen` `{ taskId, rationale }` (motivazione di almeno **20**
  caratteri, altrimenti `400`). `taskId` è una proposta dell'oggetto (`details.lastTaskId` del `409
  REDUCTION_REPEAT_LIMIT`). Possono: il CAIO non parte in causa; il vertice solo se nessun CAIO è ammesso; **mai** chi
  ha proposto (`403 SEGREGATION_OF_DUTIES`, `details.rule: 'SoD-RED-3'`); altri ruoli → `403 FORBIDDEN`. Risposta `200 {
  reopeningId, category, reopenedAt }`; evento `decision.reduction_reopened`. Dopo la riapertura il conteggio riparte da
  zero per quell'oggetto.
- `afterRollback` (scrittura che resta anche se la richiesta è respinta) serve solo nelle richieste HTTP; i giri
  automatici usano il punto di salvataggio per oggetto (documentato nel codice e nel README).

**Piccoli dati.**

- `GET /wizard/reviews`: ogni elemento ha `submittedAt` (istante dell'ultimo invio dell'esame; `null` se mai inviato).
- `GET /tasks/:id`: `assigneeId` c'era già (dal riepilogo); ora è documentato anche nel dettaglio.
- Notifica `task.returned`: `link: { kind: 'task', id }` quando riguarda una sola attività (prima `null`).
- `GET /vendors/:id` → `openDisputes[].summary`: descrizione breve (prima riga del fatto contestato, al più 120
  caratteri, con «…» se tagliata; `null` se manca).

### Cambi per il frontend

*Possibili rotture*:
- `POST /evidence/:id/review` con `approved` può rispondere `403 SEGREGATION_OF_DUTIES` (`SoD-RED-2`) a una persona a cui
  l'attività era stata assegnata a mano ma che la regola non ammette: mostrare `error.message`.
- `409 REDUCTION_REPEAT_LIMIT`: `details` ha in più `lastTaskId`; il messaggio ora dice che chi governa può riaprire.

*Solo aggiunte*:
- Rotte `GET /audit-chain`, `GET /audit-chain/head`, `GET /jobs/failures`, `POST /reductions/reopen`.
- Notifiche `job.items_failed` e `audit.chain_broken` (entrambe `link: null`); `decision.reduction_insistence` anche al
  CAIO quando non c'è il vertice; `decision.lapsed_no_decider` può tornare «non letta».
- Eventi `job.item_failed`, `audit.chain_broken`, `decision.reduction_reopened`; `decision.reduction_insistence` con
  `after.day`.
- Campi `submittedAt` (esami del Wizard), `openDisputes[].summary` (fornitore), `link` della notifica `task.returned`.
- Suggerimento: una voce «Registro: integrità» per CAIO e auditor (impronta di testa, ultima verifica, pulsante «Scarica
  l'impronta») e una voce «Giro automatico» per CAIO e amministratore con gli oggetti non elaborati.

## Versione 0.9.7: una decisione non scende mai di livello, niente riproposte senza limite (T-206, T-207)

Quindicesima riprova di sicurezza.

**T-206 — una sola regola per chi decide.** Ogni categoria di decisione che riduce la tutela ha in
`DECISION_RULES[c]` (`backend/src/domain/policy.ts`) i suoi **ruoli ordinari** (`roles`) e le sue scelte di presidio
(`prefer`: gestore dell'incidente per il rinvio, chi governa la verifica per il lavoro di verifica anticipata). La stessa
funzione (`pickTaskDecider`) sceglie chi decide **alla nascita**, alla **riassegnazione** dopo una disattivazione e al
**ritorno** alla riattivazione; l'elenco di ruoli a parte usato prima per la riassegnazione non c'è più. I ruoli si
fissano alla nascita nell'attività (`tasks.decider_roles`, migrazione `0029`; il database ne impedisce la modifica), così
un cambio di ruolo successivo di chi ha chiesto non abbassa il livello.

- La **riserva** (chi governa, poi il vertice) non scende sotto il livello minimo dei ruoli della regola: vertice >
  CAIO > gli altri ruoli. Una decisione affidata al vertice non passa a un CAIO né a Compliance.
- Esempio del seed: Franco (CAIO) chiede di abbassare la gravità di un incidente su Forecast; il tenant è *enterprise* →
  decide **Roberto** (vertice). Roberto disattivato → nessuno è ammesso a quel livello: la proposta **decade subito**
  (`lapsed_no_decider`), la gravità resta quella di prima. Prima passava a Compliance.
- Gravità più bassa chiesta da Security su Forecast → decide Franco (CAIO); Franco disattivato → passa a **Roberto**
  (vertice), non più a Laura (Compliance, sotto il livello «CAIO»).
- **Alla decisione** (`POST /tasks/:id/decision`): chi non è ammesso dalla regola iniziale (anche se l'attività gli è
  stata assegnata a mano) → `403 SEGREGATION_OF_DUTIES` con `details.rule: 'SoD-RED-2'`. La revisione delle evidenze
  (`POST /evidence/:id/review`) resta con le sue regole (T-203: Compliance, Security, CAIO, parti escluse
  dall'approvazione).
- **Alla riattivazione**: un'attività segnalata «manca chi può farlo» torna alla persona solo se è ancora ammessa (non
  parte in causa, ruolo al livello giusto); altrimenti passa a chi la regola ammette (evento `task.not_returned`) o resta
  senza destinatario. Un'attività già riassegnata torna solo se il sostituto non ci ha lavorato e la persona è ammessa
  (passaggio chiuso «resta al sostituto» con il motivo).

**T-207 — niente riproposte senza limite.**

- **(a)** Stessa riduzione sullo stesso oggetto già **decaduta per mancanza di chi decide** e ancora nessuno ammesso →
  `409 NO_DECIDER`, messaggio «Non c'è nessuno che possa deciderla: … si potrà ripresentare quando ci sarà …»;
  `details: { category, lapsedTaskId, need }`. Nessuna nuova decadenza, nessun nuovo avviso. Vale per `PATCH
  /notification-obligations/:id` (`not_required`), `POST /incidents/:id/severity-revisions` (riduzione), `POST
  /incidents/:id/not-an-incident`, `POST /vendor-disputes/:id/penalty` (`waived`), `POST /actions/:id/postpone` (rinvio
  semplice e riesame al terzo rinvio).
- **(b)** Un solo **avviso urgente** `decision.lapsed_no_decider` per oggetto e categoria finché le decadenze si
  susseguono: le successive aggiornano lo stesso avviso con il contatore nel titolo («(2 volte)»).
- **(c)** **Tetto**: con **3** proposte della stessa riduzione sullo stesso oggetto chiuse senza approvazione (respinte,
  decadute, superate) negli ultimi **30 giorni**, la quarta → `409 REDUCTION_REPEAT_LIMIT`, `details: { category, count,
  windowDays }`; evento `decision.reduction_insistence` e avviso al vertice (uno al giorno per oggetto). L'evento e
  l'avviso restano anche se la richiesta è respinta. Perché un tetto e non un'attesa: tre «no» in un mese sono già un
  segnale; un'attesa fissa bloccherebbe anche la riproposta legittima dopo un fatto nuovo, che resta possibile allo
  scadere della finestra o con l'intervento del vertice. Alzare la gravità resta sempre possibile.
- **Ciclo del riesame**: dopo un riesame **decaduto** l'azione torna «da fare» con la **scadenza invariata** (resta
  scaduta se lo era); un nuovo rinvio che riaprirebbe il riesame → `409 NO_DECIDER` finché non c'è chi può decidere (il
  fatto nuovo); in ogni caso vale il tetto sopra.

**Rinuncia alla penale che decade**: il vincolo del database non ammetteva lo stato `lapsed` e la decadenza col giro
quotidiano falliva (annullando il giro di quel tenant). Migrazione `0030`: `penaltyWaiverStatus` può valere `lapsed`.

**Chiusura di una sessione del Wizard** (`POST /wizard/sessions/:id/close`): non è più registrata come «atto su di sé».
Regola: possono chiuderla l'autore, il responsabile dell'impiego, Compliance o il CAIO, sempre con la motivazione; se
chiude un'altra persona, l'evento lo dice (`after.closedByOther: true`, `after.authorId`) e l'autore riceve l'avviso
`wizard.session_closed_by_other`. Una sessione chiusa non cambia la classificazione.

### Cambi per il frontend

*Possibili rotture*:
- Nuovi `409`: `NO_DECIDER` e `REDUCTION_REPEAT_LIMIT` sulle rotte elencate sopra. Mostrare `error.message` così com'è
  (dice che cosa vale nel frattempo); niente pulsante «riprova».
- `403 SEGREGATION_OF_DUTIES` con `details.rule: 'SoD-RED-2'` su `POST /tasks/:id/decision` quando chi decide è sotto
  il livello della regola o non è ammesso.
- `penaltyWaiverStatus` di una contestazione può valere `lapsed` («decaduta: la penale va decisa di nuovo»).

*Solo aggiunte*:
- Notifiche `decision.reduction_insistence` (vertice) e `wizard.session_closed_by_other` (autore della sessione); la
  notifica `decision.lapsed_no_decider` può cambiare titolo (contatore) invece di ripetersi.
- Eventi `decision.reduction_insistence`, `task.not_returned`; `wizard.session_closed` con `after.closedByOther`.

## Versione 0.9.6: rinvio e riesame delle azioni, le riduzioni in sospeso non bloccano chi protegge (T-204, T-205)

Quattordicesima riprova di sicurezza. Due regole nuove, entrambe nel punto unico (`backend/src/domain/policy.ts`) e
nel registro delle decisioni (`backend/src/domain/acts.ts`, `DECISION_CATEGORIES`).

**T-204 — rinvio e riesame di un'azione.** Parti in causa del **riesame** al terzo rinvio (`action_review`, ogni
esito riduce la tutela: ritirare, riformulare, dare tempo): le parti dell'azione — responsabile dell'azione, chi l'ha
dichiarata eseguita o ha caricato prove, **responsabile dell'impiego**, **chi gestisce l'incidente d'origine**, chi
gestisce il rapporto col fornitore d'origine. Parti del **rinvio** semplice (`action_postponement`, solo `approve`
riduce): le stesse più chi ha chiesto il rinvio, **tranne chi gestisce l'incidente**, che resta l'approvatore
ordinario del rinvio (escluderlo creerebbe un vicolo cieco nella prassi normale: un rinvio sposta la scadenza ma non
toglie l'azione; il ritiro sì, e lì è parte). Chi riceve: il gestore dell'incidente se non è parte; altrimenti un
CAIO non parte; altrimenti il vertice di riserva. Esempio del seed: incidente su SmartHub (responsabile Franco, CAIO),
gestore Paolo, azione di Chiara al terzo rinvio → il riesame va a **Roberto** (vertice di riserva); Franco e Paolo che
provano a ritirare → `403 SoD-RED-1`.

**T-205 — «una decisione di riduzione in sospeso non blocca mai le azioni che proteggono».**

| Riduzione in sospeso | Che cosa vale nel frattempo | Atti protettivi sempre possibili | Senza nessuno che possa decidere |
|---|---|---|---|
| `severity_downgrade` | la gravità più alta, con i suoi termini | rivedere la gravità (anche in su: supera la richiesta), disporre misure | decade subito |
| `obligation_exclusion` | la comunicazione è **dovuta**: il termine corre, i solleciti partono | **inviarla** (`POST …/submit`: chiude da sé la proposta), riportarla a «dovuta» (`PATCH` con `assessment: 'required'`: chi propone la ritira, chiunque possa agire la supera) | decade subito |
| `incident_not_incident` | è un incidente: la classificazione prosegue | classificarlo (`POST /incidents/:id/triage`: supera la proposta) | decade subito |
| `containment_ratification` | la misura urgente resta in vigore | disporre altre misure | decade subito (la misura resta) |
| `containment_confirmation` | il contenimento non è confermato: il termine corre | disporre altre misure | decade subito |
| `penalty_waiver` | la penale non è rinunciata | **applicare la penale** (`POST /vendor-disputes/:id/penalty` con `decision: 'applied'`: supera la rinuncia) | decade dopo 48 ore: la penale va decisa di nuovo |
| `plan_escalation` | il piano resta oltre il termine, nessuna proroga | scrivere il piano d'uscita | **non decade**: è una scelta obbligata, non una proposta; resta «manca chi può farlo» |
| `action_postponement` | la scadenza attuale | allegare prove, **dichiarare eseguita** (supera il rinvio) | decade dopo 48 ore: resta la scadenza |
| `action_review` | l'azione resta da eseguire con la scadenza attuale | allegare prove e **dichiarare eseguita anche in riesame** (supera il riesame) | decade dopo 48 ore: l'azione torna «da fare» |

«Decade» = l'attività si chiude `cancelled` con `outcome: 'lapsed_no_decider'` e `outcomeRationale` «Non approvata:
manca chi può decidere …»; evento `decision.lapsed_no_decider` con che cosa resta in vigore; notifica urgente
`decision.lapsed_no_decider` al CAIO e al vertice. Termini in ore: subito, nella stessa richiesta. Termini in giorni:
al giro quotidiano delle scadenze dopo 48 ore (o prima, se la scadenza dell'attività è entro un giorno). Lo stesso vale
per un'attività il cui destinatario è disattivato e nessun altro è ammesso. Un atto protettivo che supera una proposta
la chiude `cancelled` con `outcome: 'superseded'` ed evento (`obligation.exclusion_superseded`,
`vendor.penalty_waiver_superseded`, `action.reduction_superseded`, come già `incident.severity_downgrade_superseded`).
Una **seconda riduzione** mentre la prima è in sospeso resta bloccata (`409`).

**Persone disattivate.** Le decisioni delle categorie della tabella intestate a una persona disattivata si
**riassegnano** dal punto unico (stesse parti in causa) con il passaggio registrato; alla riattivazione tornano alla
persona se non è nel frattempo parte in causa e ha ancora un ruolo ammesso. Nessuno ammesso: restano segnalate
«Manca chi può farlo» e poi decadono come sopra. Evento `task.reassigned_after_deactivation`.

### Cambi per il frontend

*Possibili rotture*:
- `PATCH /notification-obligations/:id` con `assessment: 'not_required'` può rispondere **202 con `lapsed: true`** e
  `lapseOutcome: "non approvata: manca chi può decidere"`: la proposta è già decaduta (attività `approvalTaskId`
  chiusa) e la comunicazione resta dovuta. Mostrare il messaggio, non «in attesa di approvazione».
- `POST /incidents/:id/severity-revisions` (202) e `POST /incidents/:id/not-an-incident` (202) possono avere
  `lapsed: true` e `lapseOutcome` con lo stesso significato.
- Con un'esclusione in attesa, la comunicazione ha `allowedActions: ['assess', 'submit']` (prima `[]`): invio e ritorno
  a «dovuta» sono possibili; `pendingExclusion` resta valorizzato finché la proposta è aperta.
- `POST /notification-obligations/:id/submit` e `PATCH` con `assessment: 'required'` con un'esclusione in attesa →
  **200** (prima `409 OBLIGATION_STATE_CHANGED`). Un secondo `not_required` in attesa → `409` come prima.
- Azione in riesame (`status: 'under_review'`): `allowedActions` contiene `attach_proof` e (al responsabile)
  `declare_done`; `POST /actions/:id/proofs` e `/declare-done` → **200/201** (prima `409`). Dichiarare eseguita
  chiude il riesame o il rinvio in attesa.
- Contestazione con rinuncia alla penale in attesa: `permissions.canDecidePenalty: true` con
  `penaltyOptions: ['applied']` (prima `false`); `POST …/penalty` con `applied` → **200** (prima
  `409 PENALTY_WAIVER_PENDING`); `waived`/`not_provided` → `409 PENALTY_WAIVER_PENDING` come prima.
- Il riesame del terzo rinvio e l'approvazione del rinvio possono andare al vertice di riserva (fatto «Decide il
  vertice come riserva») o restare senza assegnatario con `assigneeMissing`.

*Additivo*: valori `penaltyWaiverStatus: 'lapsed'` (contestazioni) e stato `lapsed`/`superseded` dei rinvii e delle
revisioni di gravità; esiti di attività `lapsed_no_decider` e `superseded`; eventi e notifiche
`decision.lapsed_no_decider`; evento `task.reassigned_after_deactivation`.

## Versione 0.9.5: chi decide le riduzioni della tutela (T-202, T-203)

Tredicesima riprova di sicurezza. Regola nuova **SoD-RED-1**: una decisione che **riduce la tutela** non la prende una
**parte in causa**. Il server la controlla in un solo punto (`backend/src/domain/policy.ts`): la stessa funzione «parti
in causa» sceglie chi riceve la decisione e controlla chi la esegue, al momento dell'atto (un cambio di responsabile
dopo la nascita dell'attività conta). Le decisioni che **aumentano** la tutela restano possibili anche alle parti.

**Che cosa riduce la tutela e chi è parte in causa**

| Atto | Riduce la tutela | Parti in causa |
|---|---|---|
| Attività `severity_downgrade` (gravità più bassa) | `approve` | responsabile dell'impiego, chi ha segnalato, chi ha chiesto la revisione |
| Attività `obligation_exclusion` («non dovuta») | `approve` | responsabile dell'impiego, chi ha segnalato, chi l'ha proposta |
| Attività `incident_not_incident` | `approve` | responsabile dell'impiego, chi ha segnalato, chi l'ha proposto |
| Attività `containment_ratification` | `reject`, `restrict_scope` | responsabile dell'impiego, chi ha segnalato, chi ha disposto la misura |
| Attività `containment_confirmation` | `approve` | come sopra |
| `POST /incidents/:id/containments/:cid/lift` | `mode: 'lifted'` (anche con `acceptRisk`) | responsabile dell'impiego |
| `POST /incidents/:id/contained` | sempre | responsabile dell'impiego |
| `POST /evidence/:id/review` | `outcome: 'approved'` | responsabile dell'impiego; chi ha caricato evidenze del controllo o il documento del fornitore (questi non revisionano proprio, come prima) |
| Attività `penalty_waiver`, `plan_escalation` (fornitori) | ogni azione (come T-146) | chi gestisce il rapporto (oggi e alla nascita dell'attività), chi ha proposto la rinuncia |
| `PATCH /vendor-assessments/:id` con una dimensione **migliore** del calcolo | sì | responsabile dell'impiego verificato |
| Attività `action_postponement` (rinvio) | `approve` | responsabile dell'azione, chi ha chiesto il rinvio (dalla 0.9.6 le parti dell'azione, vedi sopra) |
| Attività `action_review` (terzo rinvio) | ogni azione | responsabile dell'azione (dalla 0.9.6 le parti dell'azione, vedi sopra) |

Restano ammessi alle parti: alzare la gravità, dichiarare dovuta una comunicazione, disporre una misura, renderla
permanente (`mode: 'made_permanent'`), respingere un'evidenza, respingere un abbassamento di gravità o un'esclusione.

**Chi riceve la decisione.** Il ruolo ordinario di prima, se c'è una persona attiva che non sia parte in causa;
altrimenti **chi governa** (un CAIO non parte in causa); altrimenti il **vertice come riserva**: l'attività ha il fatto
«Decide il vertice come riserva» e, conclusa, conta in `GET /audit/board-decisions` (tipo nuovo
`protection_reduction`, vedi `contratto-api-verifiche.md` V.22). Nessuno ammesso: l'attività resta senza assegnatario
con `assigneeMissing` e la frase «Manca chi può farlo … Serve: …». Esempio del seed: un incidente su SmartHub
(responsabile Franco, CAIO) — l'autorizzazione dell'abbassamento chiesto da Security non va più a Franco.

**Errori.** `403 SEGREGATION_OF_DUTIES` con `details: { rule: 'SoD-RED-1', partyReason, … }` (`taskId` e `category`
sulle attività; `systemId`/`incidentId`/`evidenceId` sulle rotte). `message` dice in parole semplici perché e chi
decide. Gli errori di prima restano uguali (chi ha caricato un'evidenza: 403 senza `rule`; SoD-VEN-3 sulla rinuncia).

**Uniformità (nessun cambio di risposta salvo dove indicato).** Passano dal punto unico anche: classificazione,
«non è un incidente», revisione della gravità, misure, chiusura in ritardo, valutazione e invio delle comunicazioni
dovute, `POST /proposals/:id/resolve`, i pareri e la promozione di un problema del fornitore a incidente, penale e
proroghe, gli atti di MVP 3 (vedi `contratto-api-mvp3.md`). Le proroghe del piano di rientro restano a Procurement anche
quando gestisce il rapporto (eccezione motivata: sono limitate dal numero e dal termine finale fissati all'apertura;
finite le proroghe decide una non parte). `verifiabilityLevel` della verifica del fornitore resta a chi istruisce
(non cambia l'esito delle dimensioni).

### Cambi per il frontend

*Possibili rotture*:
- `POST /evidence/:id/review` con `outcome: 'approved'` dal **responsabile dell'impiego** → **403 `SoD-RED-1`** (prima
  200). Respingere resta possibile. La revisione nuova non arriva più al responsabile dell'impiego.
- `POST /incidents/:id/containments/:cid/lift` con `mode: 'lifted'` e `POST /incidents/:id/contained` dal responsabile
  dell'impiego → **403 `SoD-RED-1`** (prima 200, anche con `acceptRisk`).
- `POST /tasks/:id/decision` sulle categorie della tabella da una parte in causa → **403 `SoD-RED-1`**, anche se
  l'attività è sua. Il pulsante resta da mostrare solo per le azioni in `allowedActions`; sul 403 mostrare `message`.
- `PATCH /vendor-assessments/:id` con una dimensione giudicata migliore del calcolo dal responsabile dell'impiego
  verificato → **403 `SoD-RED-1`**.
- `POST /people/person-roles/:id/confirm` sulla riga che riguarda chi conferma → **403 `SoD-RED-1`** (MVP 3).

*Additivo*: le attività di decisione possono arrivare al vertice (`board`) con il fatto «Decide il vertice come
riserva», o senza assegnatario con `assigneeMissing`; tipo `protection_reduction` in `GET /audit/board-decisions`;
un membro del vertice che ha ricevuto la revisione di un'evidenza può farla (anche senza il permesso di ruolo).

## MVP 2, tappa 2 — versione 0.9.4: data di registrazione nella storia del fornitore

Rispetto alla 0.9.3, **solo un'aggiunta compatibile**. Migrazione `drizzle/0017_reauth_device_epoch.sql` (tra l'altro
la colonna `audit_events.recorded_at`, nulla per le righe già presenti; il registro resta append-only).

- **[NUOVO] `recordedAt`** in ogni elemento di `GET /vendors/:id/history` (ISO): istante in cui l'evento è stato
  registrato, accanto a `occurredAt` (data del fatto, che può essere anteriore per i fatti registrati in ritardo, ad
  esempio nella storia ricostruita dal seed). Per le righe registrate prima della migrazione la registrazione non è nota
  e `recordedAt` vale `occurredAt`. L'ordine resta quello di registrazione (`seq`).

Dalla **auth-0.1.3** (riprova OWASP T-165…T-169): le azioni forti su `/users/:id/*` possono rispondere `403
REAUTH_REQUIRED` (si conferma l'identità con `POST /auth/reauthenticate`); `POST /users/<sé>/invite` → `409
CANNOT_INVITE_SELF`; `GET /auth/session` ha `recentAuthUntil`; nuovo `POST /auth/logout-everywhere`. Dettagli in testa a
`contratto-api-auth.md`.

## MVP 2, tappa 2 — versione 0.9.3: permessi espliciti dei fornitori e visibilità dei documenti (T-159)

Rispetto alla 0.9.2, **solo aggiunte compatibili** e una correzione di visibilità. Nessuna migrazione per questa parte.

- **[CORRETTO, T-159] `GET /vendor-documents/:id/file`** applica la stessa visibilità di `GET /vendors/:id/documents` e
  della storia: il responsabile di un impiego che non vede un documento nell'elenco (documento di verifiche, eventi o
  segnalazioni di impieghi non suoi, non caricato da lui) riceve **404** «Documento non trovato» anche scaricandolo per
  id. Il board resta `403`; fornitore non visibile `404` come prima.
- **[NUOVO] `VendorDetail.permissions`** (`GET /vendors/:id`): oltre a `canManage`, `canDispute`, `canMeasure`:
  `canUseDpaAsEvidence` (ruolo CAIO, Procurement o Compliance — lo stesso di `POST /contracts/:id/dpa/use-as-evidence`
  — e DPA presente) e `canDownloadFiles` (tutti tranne il board).
- **[NUOVO] `ContractDetail.permissions`** (`GET /contracts/:id`): `{ canManage, canUseDpaAsEvidence, canDownloadFiles }`
  con le stesse regole (`canUseDpaAsEvidence` solo se il contratto ha un DPA).
- **[NUOVO] `AssessmentDetail.permissions`** (`GET /vendor-assessments/:id`): `{ canRunOwnTest, canDownloadFiles }`.
  `canRunOwnTest` = verifica non decisa né sostituita e chi guarda è chi la istruisce, il valutatore o il responsabile
  dell'impiego (le stesse regole di `PUT …/own-test/criteria`, `…/freeze`, `…/results`; il server resta l'arbitro e
  può ancora rispondere 409 per lo stato dei criteri).
- **[NUOVO] `DisputeDetail.permissions.canDownloadFiles`** (tutti tranne il board).

## MVP 2, tappa 2 — versione 0.9.2: richieste dell'allineamento del frontend

Rispetto alla 0.9.1, **solo aggiunte compatibili**: nessun campo tolto o rinominato, nessun codice d'errore nuovo. Migrazione nuova `drizzle/0014_mvp2_vendor_event_documents.sql` (una colonna `vendor_events.document_ids jsonb not null default '[]'`). Differenze per il frontend:

- **[NUOVO] `DisputeDetail.permissions`** (`GET /vendor-disputes/:id`, anche in `POST /vendor-disputes` e `PUT`): `{ canEdit, canSend, canReadLetter, canRecordReply, canDecidePenalty, penaltyOptions: ('applied'|'waived'|'not_provided')[], canOpenPlan, canEditPlan, canExtendPlan, canUploadDocuments }`, calcolati per chi guarda con le stesse regole del server: `canEdit` = Procurement e non inviata; `canSend` = Procurement, non inviata, percorso al passo «Contestazione»; `canReadLetter` = tutti tranne il board; `canRecordReply` = Procurement, inviata, risposta non ancora registrata; `canDecidePenalty` = Procurement, inviata, non chiusa, nessuna rinuncia in attesa, penale non decisa (o rinuncia respinta); `penaltyOptions` senza `not_provided` se la penale è chiesta (T-143); `canOpenPlan` = Procurement, inviata, non chiusa, richiesta `remediation_plan`, nessun piano; `canEditPlan`/`canExtendPlan` = Procurement con piano aperto (con proroghe esaurite la richiesta risponde comunque 409 `EXTENSIONS_EXHAUSTED` e apre l'escalation). Il server resta l'unico arbitro: i flag servono a mostrare o nascondere i pulsanti.
- **[NUOVO] `taskId` su `nextStep.primaryAction` di tipo `open_renewal`** (pagina del fornitore): è l'attività «Fascicolo» assegnata a chi guarda.
- **[NUOVO] Stato esplicito della verifica per impiego**: `assessmentState: 'not_started'|'in_progress'|'in_decision'|'decided'|'expired'` e `assessmentStateLabel` («Da fare», «In corso», «In decisione», «Decisa e valida», «Scaduta») in `VendorDetail.systems[]`, in `VendorListItem.servedSystems[]` e nel blocco `vendors[]` della scheda dell'impiego (`GET /systems/:id`, che riceve anche `assessmentId`). `in_progress` = bozza o pareri in corso; `in_decision` = decisione aperta; `decided` = decisa e valida oggi; `expired` = decisa con `validUntil` passata. Per il responsabile di un impiego, sugli impieghi **non suoi** lo stato è `null` (T-148). **[CAMBIA, compatibile] `assessmentLabel`** ora segue lo stato: esito (es. «Adeguata») solo per verifica decisa e valida, altrimenti «In corso», «In decisione», «Scaduta» o «Da fare» (sempre «Da fare» sugli impieghi non propri).
- **[NUOVO] Allegati su `POST /vendor-events`**: campo facoltativo `documentIds: uuid[]` (max 10), documenti **dello stesso fornitore** già caricati con `POST /vendors/:id/documents` (consigliato `purpose: 'event'`; stessi controlli di tipo e dimensione degli altri documenti). Documento di un altro fornitore, inesistente o di un altro tenant → **400** `VALIDATION_ERROR` con `details.field = 'documentIds'`. Risposta: `event.documentIds`; nella pagina del fornitore `events[].documents: { id, title, kind, provenance }[]` (download con `GET /vendor-documents/:id/file`).
- **[NUOVO] `GET /vendors/:id/history?limit=1..100&before=<seq>`** → `{ items: AuditItem[], nextBefore: number|null }` (stessa forma di `GET /systems/:id/audit-trail`): eventi del registro append-only su fornitore, verifiche, contratti, contestazioni e segnalazioni del fornitore, dal più recente. Visibilità del fornitore (404 identico altrimenti; HR 404). Il responsabile di un impiego vede solo gli eventi dei propri impieghi; il board vede la sintesi (`rationale`, `before`, `after` = `null`).
- **[NUOVO] `GET /vendors/:id/documents?purpose=&kind=`** → `VendorDocument[]` `{ id, title, kind, provenance, purpose, ownerId, filename, mimeType, sizeBytes, sha256, uploadedById, uploadedByName, uploadedAt }`, dal più recente. Stessa visibilità del download: 404 se il fornitore non è visibile, **403 per il board**. Il responsabile di un impiego non vede i documenti di verifiche e segnalazioni di impieghi non suoi (salvo quelli caricati da lui). Parametri non ammessi → 400.
- **[NUOVO] «Tocca a me» in `VendorListItem`**: `myTurn: boolean` (c'è almeno un'attività aperta del fornitore assegnata a chi guarda), `myOpenTasks: number`, e `nextStep.isMine: boolean` (l'attività della frase è di chi guarda). Sostituiscono il confronto sul nome.
- **[NUOVO] Fascicolo del rinnovo** (`GET`/`PUT /contracts/:id/renewal`): `workflowStatus` (`active`|`completed`|…|`null` se il percorso non è avviato), `currentStep: { key, label, index, total } | null`, `editable` (stessa regola di `PUT`: CAIO/Procurement e percorso ai passi «start»/«dossier»; altrimenti la `PUT` risponde 409 `RENEWAL_DOSSIER_FROZEN`), `workflow` (stessa forma di `AssessmentDetail.workflow`) e `nextStep: { heading, sentence, primaryAction }` per chi guarda (`complete_task` sull'attività «Fascicolo», `open_decision`, `give_opinion`, oppure «In attesa di …»).
- **[NUOVO] `maxDueDate`** (tetto delle proroghe, T-144) in `DisputeDetail.plan`, nei `plans[]` del fascicolo di rinnovo e nel `plan` restituito da `POST /vendor-disputes/:id/remediation-plan`, `PATCH /remediation-plans/:id` e `POST /remediation-plans/:id/extensions`.
- **[CAMBIA, testi]** Le frasi «Prossimo passo» non ripetono più «entro il termine entro il 15 dicembre» (diventa «… entro il 15 dicembre»). Il `context` delle attività dei fornitori è sempre leggibile: «Contestazione C-… · Altavela AI», «Rinnovo · Altavela AI · <contratto>», «Verifica del fornitore · <fornitore> per <impiego>», «Fornitore · <nome>»; per qualunque percorso senza impiego né oggetto il contesto è il solo nome del percorso (niente «· » finale). I 404 concordano il genere: «Fornitore non trovato», «Contratto non trovato», «Livello di servizio non trovato», «Piano di rientro non trovato», «Verifica non trovata» (vale per tutta l'API: anche «Impiego non trovato», «Incidente non trovato»).
- **[CAMBIA, compatibile] `Task.vendorId`** (`GET /tasks`, `GET /tasks/:id`): valorizzato anche per le attività su verifica, contestazione e contratto (fornitore dell'oggetto), non più solo per quelle sul fornitore.

- **[CAMBIA, Wizard] Art. 5 b bis) e b ter)** (testo consolidato ufficiale verificato il 4/12/2026): le chiavi dei fatti restano `usecase.art5.ba`/`.bb` e le lettere nei campi strutturati restano `ba`/`bb` (es. `prohibitedLetters`, `params.letters`, `letters` degli avvisi), ma **in tutti i testi** («art. 5, lettera …», motivi e ragioni, attività per Compliance e CAIO, avvisi dell'assistente) escono «b bis)» e «b ter)». Il frontend, se mostra le lettere dai campi strutturati, le traduca allo stesso modo. Nuova **banca 0.3.4** per le sessioni nuove (solo la descrizione della voce b bis)/b ter) di Q-PRH-01, allargata a immagini, video, audio o materiale simile, parti intime e atti sessuali di persone riconoscibili senza consenso, più il materiale pedopornografico); le sessioni nate con la 0.3.3 restano su quella (archiviata in `banks/`). Nella scheda d'esame di un possibile uso vietato con b bis) o b ter) c'è una voce in più in `exam.questions` (`code: 'E.q.art5_bis_conditions'`): le condizioni del par. 1 bis e l'esclusione del par. 1 ter, come aiuto alla decisione di Compliance. Domande all'utente e logica invariate.

Endpoint già disponibili per **creare/modificare** (per i moduli del frontend non ancora fatti): `POST /contracts`, `PATCH /contracts/:id`; `PUT /contracts/:id/clauses` (fino a 7 famiglie per chiamata, upsert); `PUT /contracts/:id/dpa`, `POST /contracts/:id/dpa/use-as-evidence`; `POST /contracts/:id/slas`, `PATCH /slas/:id`, `POST /slas/:id/measurements`, `POST /slas/measurements/import`; prova su nostri casi `PUT /vendor-assessments/:id/own-test/criteria`, `POST /vendor-assessments/:id/own-test/criteria/freeze`, `POST /vendor-assessments/:id/own-test/results` (documenti con `POST /vendor-assessments/:id/documents`).

## MVP 2, tappa 2 — versione 0.9.1: correzioni del giro di sicurezza 17 (T-143…T-153)

Rispetto alla 0.9.0. Nessun campo tolto o rinominato. Migrazione nuova `drizzle/0013_mvp2_vendors_immutability.sql` (solo funzioni dei trigger). Definizioni `vendor_assessment` e `vendor_renewal` in **versione 2** (`npm run db:seed:vendors` le installa; i percorsi già aperti restano sulla v1, protetti dagli stessi controlli al momento della decisione). Differenze per il frontend:

- **[CAMBIA] `POST /vendor-disputes/:id/penalty`** (T-143): se la contestazione chiede la penale (`requests` contiene `penalty` o `penaltyAmount` > 0), `decision: 'not_provided'` → **409 `PENALTY_PROVIDED`**. Le scelte sono `applied` o `waived` (rinuncia al CAIO); dopo un rifiuto del CAIO ancora `applied` o una nuova rinuncia. La condizione del passo «Rimedio» non considera più `not_provided` in quel caso.
- **[CAMBIA] `POST /remediation-plans/:id/extensions`** (T-144): `newDueDate` non può superare un **tetto fissato all'apertura** = `finalDueDate` + durata del piano (dall'apertura al termine finale; minimo 30, massimo 180 giorni) → **400 `VALIDATION_ERROR`** con `details: { field: 'newDueDate', finalDueDate, maxDueDate }`. Superato `finalDueDate`, l'orologio delle scadenze apre comunque l'escalation al livello fissato, anche se una proroga ha spostato `currentDueDate`; `plan.status` è `overdue` anche oltre il tetto. (Il tetto, invece di `≤ finalDueDate`, lascia possibili proroghe brevi oltre il termine, come già previsto dal piano con «proroghe ammesse».)
- **[CAMBIA] Segregazione della verifica** (T-145, SoD-VEN-1): oltre all'`assessorId` e al responsabile dell'impiego, **non decide (per nessuna azione) chi ha scritto risposte, verificabilità o dimensioni, criteri o risultati della prova** (ricavato dal registro degli eventi). Queste persone sono escluse anche dall'assegnazione: la decisione va a un'altra persona (es. il board). 403 `SEGREGATION_OF_DUTIES`.
- **[CAMBIA] Rinnovo** (T-145, SoD-VEN-2): non decide nemmeno chi, durante il percorso, ha registrato l'esito della proposta (`PUT /contracts/:id/renewal`) o riesaminato il piano d'uscita. Il fascicolo si **congela alla chiusura del passo «Fascicolo»**: `PUT /contracts/:id/renewal` con il percorso oltre quel passo (o chiuso) → **409 `RENEWAL_DOSSIER_FROZEN`**; si riapre con «Rimanda al fascicolo».
- **[CAMBIA] Rinuncia alla penale ed escalation del piano** (T-146): la segregazione si rilegge **al momento della decisione** (gestore del rapporto attuale, chi l'aveva quando l'attività è nata e, per la rinuncia, chi l'ha proposta) e vale per **tutte** le azioni, anche `reject` («Avvia l'uscita») → 403 `SEGREGATION_OF_DUTIES`.
- **[CAMBIA] `POST /vendor-disputes/:id/send`** (T-147): `sentAt` anteriore alla registrazione della contestazione (tolleranza 5 minuti) → **400 `VALIDATION_ERROR`** con `details: { field: 'sentAt', createdAt }`.
- **[CAMBIA] `GET /vendors/:id` per `system_owner`** (T-148): `events[]` contiene solo i problemi dei **propri** impieghi; in `systems[]` per gli impieghi altrui `assessment` è `null` **e** `assessmentLabel` è sempre «Da fare» (l'esito non si deduce).
- **[CAMBIA] Valori numerici** (T-149): `vendorValue`, `ownValue`, `threshold.value` tra −10⁹ e 10⁹; `penaltyAmount`, `exitCostEstimate` ≤ 10¹¹ → altrimenti 400 (mai 500). Nell'import CSV `rejected[].reason` contiene solo messaggi delle regole del server, altrimenti «riga non valida».
- **[CAMBIA] `POST /vendor-assessments/:id/own-test/results`** (T-150): solo con la verifica in `draft` (altrimenti **409 `ASSESSMENT_NOT_EDITABLE`**) e **una sola volta** per raccolta (**409 `OWN_TEST_RESULTS_RECORDED`**); una nuova versione solo dopo «Rimanda alla raccolta».
- **[CAMBIA] `GET /tasks/:id`** (T-151): un'attività di una verifica segue la regola della verifica: il responsabile di un altro impiego → 404.
- **[DATABASE]** (T-152): dopo l'invio non si riscrivono neppure fatto, effetto, clausola, richieste, prove, termine della richiesta e importo; delle misure nemmeno nota sulla fonte, scostamento, riconciliazione, base della violazione, esclusioni e autore.
- **[INTERNO]** (T-153): l'avvio automatico del rinnovo usa la stessa data (Roma) dell'orologio e consuma la chiave d'idempotenza solo se il percorso parte. L'evento di `PATCH /vendor-assessments/:id` si chiama ora `vendor.assessment_instructed`.
- Errori nuovi: 409 `PENALTY_PROVIDED`, `RENEWAL_DOSSIER_FROZEN`, `OWN_TEST_RESULTS_RECORDED`.

## MVP 2, tappa 2 — versione 0.9.0: presidio Fornitori

Rispetto alla 0.8.5. **Nessun campo tolto o rinominato**: tutto ciò che segue è nuovo o additivo. Progetto: `docs/analisi/09-mvp2/03-fornitori.md`. Migrazione nuova `drizzle/0012_mvp2_vendors.sql` (solo tabelle nuove e la colonna facoltativa `applications.vendor_id`). Convenzioni come nel resto del contratto: formato degli errori `{ error: { code, message, details } }`; `rationale` 10–5.000 caratteri dopo trim; **corpi con schema stretto** (un campo non previsto → 400 `VALIDATION_ERROR`); istanti ISO 8601 con fuso; date di calendario `YYYY-MM-DD`; periodi delle misure `YYYY-MM`.

**Presidio.** Tutte le rotte di questa sezione (anche le letture) richiedono il presidio `vendors` attivo, altrimenti **409 `MODULE_INACTIVE`** (`details.module = "vendors"`). Spegnere il presidio non nasconde gli obblighi: GDPR-28 resta nella catena dell'impiego e si dimostra caricando il DPA come prova (MVP 1). A presidio spento `GET /dashboard` → `vendors: null` e `GET /systems/:id` → `vendors: null`.

**Isolamento.** Un identificativo di un altro tenant (o non visibile a chi chiede) **nel percorso** → 404 `NOT_FOUND` identico a un identificativo inesistente; **nel corpo** (`vendorId`, `systemId`, `contractId`, `documentId`, `slaMeasurementId`, `vendorEventId`, `evidenceDocumentIds[]`) → 400 `VALIDATION_ERROR` con `details.field`. Un `documentId` deve appartenere **allo stesso fornitore**.

**Campi calcolati dal server (mai dal client, → 400 se inviati):** `criteriaFrozenAt`, `resultsAt`, `results[].passed`, `breach`, `deviation`, `reconciled`, `contestDueDate`, `usable`, `badge`, `sentLate`, `enforceableProposed`, `reliabilityProposed`, `renewalReferenceDate`, `renewalPrepStart`, `renewalPrepDue`, `portabilityForced`, `criticalityProposed`.

### AF.1 Chi può fare che cosa (deciso sul server, §5)

| Azione | caio | system_owner | compliance | security | procurement | auditor | hr | board |
|---|---|---|---|---|---|---|---|---|
| Vedere fornitori, contratti, livelli, verifiche, contestazioni | ✔ | solo fornitori dei propri impieghi (verifiche: solo dei propri impieghi) | ✔ | ✔ | ✔ | ✔ | — (`GET /vendors` → 403; dettagli → 404) | ✔ (sintesi: niente download dei documenti né testo della lettera → 403) |
| Creare/modificare fornitori, collegamenti, contratti, clausole, DPA, livelli, piano d'uscita, fascicolo del rinnovo; avviare una verifica | ✔ | — | — | — | ✔ | — | — | — |
| Istruire la verifica (risposte, documenti, verificabilità, dimensioni) | ✔ | — | — | ✔ (contributo) | ✔ (e chi è indicato come `assessorId`) | — | — | — |
| Prova su nostri casi (criteri, blocco, risultati) | ✔ | ✔ solo per i propri impieghi | — | ✔ | ✔ | — | — | — |
| Dare un parere | — | solo sul rinnovo, per un proprio impiego servito | ✔ (vale come parere del DPO solo con la designazione `is_dpo` attiva) | ✔ | — | — | — | — |
| Registrare misure e problemi; importare misure | ✔ | ✔ solo per i fornitori/impieghi propri | — | ✔ | ✔ | — | — | — |
| Contestare, registrare risposte, proporre la decisione sulla penale, aprire piani, concedere proroghe | — | — | — | — | ✔ | — | — | — |
| Usare il DPA come prova GDPR-28 | ✔ | — | ✔ | — | ✔ | — | — | — |
| Decidere verifica, rinuncia alla penale, esito, rinnovo, escalation del piano | solo l'assegnatario dell'attività (`POST /tasks/:id/decision`), con segregazione sotto |

**Segregazione (403 `SEGREGATION_OF_DUTIES`, tentativo registrato come `security.segregation_denied`):**
- SoD-VEN-1: chi ha istruito la verifica (`assessorId`) e il responsabile dell'impiego **non decidono la verifica**, nemmeno «Non adeguata» o «Rimanda».
- SoD-VEN-2: chi ha completato il passo «Fascicolo» e chi gestisce il rapporto **non decidono il rinnovo**.
- SoD-VEN-3: la rinuncia alla penale la decide il CAIO, **diverso da chi gestisce il rapporto**.
- SoD-VEN-4: le azioni di un piano di rientro le verifica una persona diversa dal responsabile dell'azione **e da chi gestisce il rapporto** (può essere anche il responsabile dell'impiego).
- SoD-VEN-5: chi gestisce il rapporto **non decide l'esito** della contestazione.
L'assegnatario di queste decisioni è già scelto escludendo le persone vietate; se nessuno è disponibile l'attività nasce senza assegnatario con `note` che chiede un approvatore esterno.

### AF.2 Vocabolario

| Campo | Valori |
|---|---|
| `kind` del fornitore | `model_provider` «Fornitore del modello» · `saas_vendor` «Fornitore SaaS» · `integrator` «Integratore» · `cloud` «Cloud» · `other` «Altro» (`kindLabel`) |
| `criticality` | `high` · `medium` · `low`. **Proposta** dal server (`high` se un impiego servito è ad alto rischio AI Act o incide su persone; `medium` se tratta dati personali; altrimenti `low`; un fatto ignoto vale «sì»). Una criticità diversa dalla proposta richiede `criticalityRationale` (≥ 10) → altrimenti 400 con `details.field = "criticalityRationale"`, `details.proposed` |
| `status` del fornitore | `candidate` · `active` · `exiting` · `exited` · `rejected` |
| `role` del collegamento | `solution_provider` «Soluzione» · `model_provider` «Modello» · `hosting` «Ospitalità (hosting)» · `integrator` «Integrazione» |
| `phase` della verifica | `initial` · `new_use` · `periodic` · `renewal` |
| `status` della verifica | `draft` (raccolta) · `in_review` (pareri, decisione) · `decided` · `superseded` |
| `outcome` | `fit` «Adeguata» · `fit_with_conditions` «Adeguata con condizioni» · `fit_for_limited_uses` «Adeguata solo per alcuni usi» · `not_fit` «Non adeguata» |
| `answer` | `yes` · `partial` · `no` · `not_applicable` · `no_answer` |
| `reliability` | `A` · `B` · `C` · `D` |
| `verifiabilityLevel` | `direct` · `third_party_by_vendor` · `third_party_by_us` · `questionnaire_and_own_tests` · `none` |
| dimensioni | `technical` · `legal_documents` · `security` · `data_use` · `data_provenance` · `subprocessors_transfers` · `change_and_exit`; valori `adequate` · `gaps` · `inadequate` · `not_assessed` |
| `family` della clausola | `change_notice` · `audit_rights` · `security_incident_notice` · `service_levels` · `exit` · `documentation_cooperation` · `liability_insurance` (**solo tenant `enterprise`**, altrimenti 400) |
| `present` | `yes` · `partial` · `no` · `unknown` |
| badge della clausola | `enforceable` «Esigibile» · `no_numbers` «C’è ma senza numeri» · `missing` «Manca» · `unknown` «Non noto»; in più «Mai esercitato» per `audit_rights` ed `exit` presenti senza `lastExercisedAt` (per l'uscita vale la data dell'ultima prova di esportazione del piano d'uscita) |
| `family` del livello | `technical` «Tecnici» · `outcome_quality` «Qualità delle risposte» · `contractual_obligation` «Adempimenti» |
| `sourceType` | `vendor_only` · `own` · `mixed` |
| `window` | `day` · `week` · `month` · `quarter` · `event` |
| badge del livello | `{ code: 'usable', label: 'Esigibile' }` · `{ code: 'incomplete', label: 'Incompleto: manca …' }` (elenca i mancanti: `grandezza`, `definizione`, `soglia`, `metodo`, `finestra`, `esclusioni`, `conseguenza`, `termine di contestazione`) · `{ code: 'vendor_only', label: 'Solo dichiarato dal fornitore' }`. Un solo badge: «incompleto» prevale |
| `requests` della contestazione | `restore` · `remediation_plan` · `penalty` · `cause_report` · `written_reply` |
| `status` della contestazione | `draft` · `sent` · `replied` · `remedy_decided` · `closed` · `escalated` |
| `penaltyDecision` | `applied` · `waived` · `not_provided`; `penaltyWaiverStatus` `pending` · `approved` · `rejected` |
| stato del piano di rientro (`plan.status`) | `on_time` · `extended` · `extensions_exhausted` · `overdue` · `closed_verified` |
| documento: `kind` | `document` · `management_system_certification` · `vendor_report` · `own_measurement` · `test_report` · `contract` · `dpa` · `letter` · `other` |
| documento: `provenance` | `own` · `vendor` · `mixed` · `third_party` |
| `badges` del fornitore | `renewal_due` · `breach_to_contest` · `assessment_missing` · `dpa_missing` · `right_never_exercised` |
| requisiti non cedibili | `outcome_quality_level` «Un livello sulla qualità degli esiti» · `change_notice` «Il preavviso delle modifiche con facoltà di prova» · `verifiability` «La verificabilità nella forma praticabile» · `incident_notice_hours` «La notifica degli incidenti con termini in ore» · `exit_data_return` «L’uscita con restituzione dei dati utilizzabile» |

### AF.3 Fornitori

**`GET /vendors?q=&status=&criticality=`** → `VendorListItem[]` (array). Prima i fornitori con lavoro aperto, per scadenza.
`VendorListItem` = `{ id, name, kind, kindLabel, criticality, status, relationshipOwnerId, relationshipOwnerName, servedSystems: [{ systemId, name }], nextStep: { label, dueDate | null, actorName | null }, statusSentence, badges: string[], hasOpenWork }`. `statusSentence` è la frase di stato pronta («Altavela AI · Disponibilità mensile dell’API di novembre sotto soglia secondo la nostra misura: contestare entro il 15 dicembre», «… · Rinnovo da preparare entro il 30 dicembre», «… · Da verificare per Selezione CV», «… · In regola»).

**`GET /vendors/suggestions`** (caio, procurement) → `[{ name, sources: [{ type: 'application'|'system', id, label, declared }] }]`: fornitori proposti dai valori dichiarati negli applicativi (`vendorName`) e negli impieghi (`providerName`), **non ancora registrati**; «Sviluppo interno», «Da definire» e simili esclusi; «Sviluppo interno su X» propone «X». Per lo stato vuoto: «Nessun fornitore registrato… i fornitori dei vostri impieghi sono suggeriti qui sotto». La migrazione **non** crea fornitori da sola (decisione prudente: criticità e responsabile li decide una persona).

**`POST /vendors`** `{ name (1–200), legalName?, vatCode?, country? (ISO a 2 lettere), kind, criticality?, criticalityRationale?, relationshipOwnerId, note? }` → **201** `VendorDetail`. 409 `VENDOR_NAME_TAKEN` (univoco per tenant, senza distinguere maiuscole). `relationshipOwnerId`: persona attiva con ruolo caio, procurement, compliance, security o system_owner. Gli applicativi il cui fornitore dichiarato corrisponde al nome vengono collegati (`applications.vendor_id`) con un evento.

**`GET /vendors/:id`** → `VendorDetail`:
```
{ id, name, legalName, vatCode, country, isEu (true|false|null), kind, kindLabel, status, note,
  relationshipOwnerId, relationshipOwnerName,
  criticality: { value, proposed, rationale, toReconfirm },
  systems: [{ linkId, systemId, systemName, role, roleLabel, solutionName, solutionVersion, validFrom,
              assessment: { id, outcome, outcomeLabel, validUntil, status } | null,
              assessmentLabel }],                       // «Adeguata» · «Adeguata solo per alcuni usi» · … · «Da fare»
  contracts: [{ id, title, status, startDate, endDate, noticeDeadline, renewalReferenceDate, renewalPrepStart,
                renewalPrepDue, renewalWorkflowId, clausesSummary: { enforceable, no_numbers, missing, unknown } }],
  clauses: Clause[],                                    // del contratto attivo (6 righe; 7 in enterprise)
  dpa: { status: 'present', id, signedAt, warnings[] } | { status: 'missing', warnings[] } | null,   // null = non richiesto
  dpaRequired,
  slas: { technical: Sla[], outcomeQuality: Sla[], contractualObligation: Sla[], warnings: string[] },
  openDisputes: [{ id, code, status, contestDeadline, sentAt, sentLate }],
  closedDisputes: [{ id, code, status, outcomeNote }],
  events: [{ id, systemId, systemName, occurredAt, what, changeWithoutNotice, personalDataInvolved, promotedIncidentId,
             relevantChangeWorkflowId, contestDueDate, followUp }],
  exitPlan: ExitPlan | null,
  badges: string[],
  nextStep: { heading, sentence, primaryAction: { kind, label, taskId?, disputeId?, contractId?, assessmentId?, systemId? } | null },
  permissions: { canManage, canDispute, canMeasure } }
```
`slas.warnings` contiene, se manca la famiglia, «Nessun livello sulla qualità degli esiti: se le risposte peggiorano non avete strumenti» (e analoghi per le altre famiglie).

**`nextStep` (§7.8), calcolato per chi guarda:**

| Caso | `heading` | `sentence` (esempio dai dati dimostrativi) | `primaryAction.kind` / `label` |
|---|---|---|---|
| contestazione da inviare (assegnatario) | «Tocca a te contestare» | «La disponibilità mensile dell’API di novembre di Altavela AI è sotto soglia secondo la nostra misura. Hai tempo fino al 15 dicembre, poi il diritto rischia di perdersi.» | `prepare_dispute` «Prepara la contestazione» (`disputeId`) |
| rinuncia alla penale (CAIO) | «Rinuncia alla penale da decidere» | «Chiara Bassi propone di non applicare la penale di novembre. Serve una tua decisione motivata.» | `decide` «Decidi» (`taskId`) |
| escalation del piano | «Escalation del piano di rientro» | «… non ha rispettato il piano di rientro: decidi se proseguire o avviare l’uscita.» | `decide` «Decidi» |
| decisione sulla verifica | «Tocca a te decidere» | «Altavela AI per SmartHub Assist: 8 risposte su 9 con prove, una debole (certificazione). Nessun documento dovuto per legge mancante.» | `open_decision` «Apri la decisione» (`taskId`, `assessmentId`) |
| decisione sul rinnovo | «Rinnovo con Altavela AI da decidere» | «Fascicolo pronto; due requisiti non cedibili assenti dalla proposta.» | `open_decision` «Apri la decisione» (`taskId`, `contractId`) |
| parere | «Tocca a te dare un parere» | «Verifica di Altavela AI per SmartHub Assist: servono le tue osservazioni entro il 12 dicembre.» (o «Rinnovo con …») | `give_opinion` «Dai il parere» |
| fascicolo del rinnovo | «Tocca a te: fascicolo del rinnovo» | «Entro il 30 dicembre. Mancano: un livello sulla qualità delle risposte, una prova di esportazione dei dati e …» | `open_renewal` «Apri il fascicolo» (`contractId`) |
| nuovo uso | «Nuovo uso da verificare» | «SmartHub Assist usa Altavela AI: la verifica fatta per altri usi non vale per questo.» | `start_assessment` «Avvia la verifica» (`systemId`) |
| responsabile di un impiego servito, rinnovo in corso | «Il tuo sistema dipende da Altavela AI» | «Rinnovo in preparazione: ti verrà chiesto un parere.» | `null` |
| lavoro di altri | «In attesa di Chiara Bassi» | «<attività> entro il <data>.» | `null` |
| niente da fare | «In regola» | «Livelli rispettati negli ultimi 6 mesi secondo le nostre misure. Prossimo riesame del piano d’uscita: marzo 2027.» | `null` |

**`PATCH /vendors/:id`** `{ name?, legalName?, vatCode?, country?, kind?, criticality?, criticalityRationale?, relationshipOwnerId?, note? }` → 200 `VendorDetail`. Stessa regola della criticità (confrontata con la proposta ricalcolata).

**`POST /vendors/:id/systems`** `{ systemId, role, solutionName (1–200), solutionVersion (1–100), rationale }` → **201** `{ link, assessmentRequested, taskId | null }`. Se per la coppia fornitore × impiego non c'è una verifica aperta o decisa e valida: evento `vendor.new_use_detected` e attività `category: "vendor_new_use"` (azione, presidio `vendors`) a Procurement («Verificare <fornitore> per <impiego>»), che si chiude **avviando la verifica** (`POST /tasks/:id/complete` → 409 `COMPLETE_FROM_OBJECT`). 409 `LINK_EXISTS` (stesso impiego, fornitore e ruolo già collegati). **409 `USE_NOT_ALLOWED`** (`details.allowedUses[]`) se il fornitore ha una verifica decisa «Adeguata solo per alcuni usi» e l'impiego da collegare è ad alto rischio o incide su persone (gli usi ammessi sono testo libero: la piattaforma applica la regola prudente).

**`POST /vendors/:id/documents`** (multipart: `file` + `title`, `kind?` (default `document`), `provenance?` (default `vendor`), `purpose?`) → **201** `{ documentId, sha256, kind, provenance, title }`. Stesse regole dei file delle evidenze: tipi PDF, DOCX, XLSX, PNG, JPEG, TXT, CSV (altrimenti 415 `UNSUPPORTED_FILE_TYPE`), dimensione massima come le evidenze (413 `FILE_TOO_LARGE`), impronta SHA-256, mai sovrascritti. Caricano caio, procurement, security, compliance e il responsabile di un impiego servito.
**`GET /vendor-documents/:id/file`** → il file, con `X-Document-SHA256` (board → 403).

**`PUT /vendors/:id/exit-plan`** `{ factors: { exitCost, alternatives, portability, integrationSpecificity } (1–4), rationales: { exitCost, alternatives, portability, integrationSpecificity } (3–2000), lastExportTestAt?, alternativesList: [{ name, coverage, cost, transitionTime }], exitCostEstimate? }` → 200 `{ exitPlan: ExitPlan, portabilityForced, explanation | null }`. Senza `lastExportTestAt` la portabilità vale **almeno 3** (`portabilityForced: true`, `explanation: "Senza una prova di esportazione la portabilità vale almeno 3."`). `reviewedAt` = oggi (server). Un fattore a 4 → notifica al CAIO (`vendor.high_dependency`).
`ExitPlan` = `{ factors: { exitCost, alternatives, portability, integrationSpecificity }, portabilityDeclared, portabilityForced, rationales, lastExportTestAt, alternativesList, exitCostEstimate, reviewedAt, reviewedBy, highDependency }`.

**`GET /vendors/indicators`** (tutti tranne system_owner e hr) → `{ asOf, indicators: [{ code: 'I-FOR-1'|'I-FOR-2'|'I-FOR-3'|'I-FOR-4', label, numerator, denominator | null, value (percentuale con una cifra decimale; per I-FOR-4 il conteggio), note, denominatorComplete? }], averageDeviation, disputesSent, uncontestedBreaches, scoreImpact }`. Indicatori **separati**: non entrano nello score.

### AF.4 Verifica per impiego

**`POST /vendor-assessments`** `{ vendorId, systemId, phase, assessorId? }` (caio, procurement) → **201** `{ assessment: AssessmentDetail, workflowId }`. `assessorId` (default chi chiama) deve essere caio o procurement. 409 `ASSESSMENT_IN_PROGRESS` (`details.assessmentId`) se ne esiste già una aperta per la coppia. I fatti dell'impiego sono **fotografati** all'avvio (`facts`). Avvia il percorso `vendor_assessment`: Avvio → Raccolta delle risposte (assegnata a `assessorId`) → Pareri (Security; DPO se l'impiego tratta dati personali) → Decisione.

**`GET /vendor-assessments/:id`** → `AssessmentDetail`:
```
{ id, vendorId, vendorName, systemId, systemName, solutionName, solutionVersion, phase, status,
  facts: { affectsPersons, highRisk, highRiskInForce, personalData, producesThirdPartyContent, vendorExtraEu, modelIsGpai },
  questionnaireVersion,
  sentence,                       // «Verifica di Altavela AI per SmartHub Assist · 9 domande · 9 con risposta»
  questions: [{ key, text, dimension, dimensionLabel, legallyDue, note, answer | null, reliability | null, reliabilityProposed,
                reliabilityExplanation,   // «D – nessun documento» · «B – è una certificazione di sistema di gestione: favorevole, ma non prova la soluzione» · «A – documento allegato»
                reliabilityRationale, evidence: { documentId, title, kind, provenance } | null, answerNote, answeredByName }],
  dimensionResults: [{ key, label, value, computed, rationale }],
  ownTest: { criteria: [{ key ('c1'…), metric, numerator, denominator, segment, threshold: { value, direction, unit? } }],
             criteriaFrozenAt, resultsAt, versionTested, documentId, results: [{ criterion, value, passed }] } | null,
  ownTestRequired, ownTestProblems: string[], versionWarning | null,     // «La versione provata non è quella in uso»
  verifiabilityLevel, outcome, outcomeLabel, allowedUses, assessorId, assessorName, decisionId, decidedAt, validUntil,
  opinions: [{ id, role, isDpo, outcome, text, authorName, createdAt }],
  workflow: WorkflowView | null, nextStep }
```
Domande (compaiono solo se pertinenti; testo da `questions[].text`): `limits` (sempre), `uncertainty` (incide su persone), `own_test` (sempre), `instructions` (**dovuta per legge**: impiego ad alto rischio con l'obbligo dell'utilizzatore AIA-26-1 in vigore), `incident_notice` (sempre), `locations_subprocessors` (dati personali), `no_training` (dati personali), `training_provenance` (incide su persone o produce contenuti), `change_notice`, `export` (sempre), `eu_representative` (fornitore extra UE e alto rischio; **da verificare con un legale**, non dovuta), `gpai_info` (fornitore del modello; **da verificare con un legale**, non dovuta).

**`PUT /vendor-assessments/:id/answers`** `[{ questionKey, answer, evidenceDocumentId?, reliability?, reliabilityRationale?, note? }]` (1–30 righe) → 200 `AssessmentDetail`. Solo con la verifica in `draft` (altrimenti 409 `ASSESSMENT_NOT_EDITABLE`). Domanda non pertinente → 400. Attendibilità proposta: **senza documento D**; documento di tipo `management_system_certification` **B**; altrimenti A. Alzare oltre la proposta: senza documento → 400; con documento serve `reliabilityRationale` (≥ 10) → altrimenti 400 con `details: { field: 'reliabilityRationale', proposed, questionKey }`. Le dimensioni si ricalcolano: una domanda dovuta per legge con `no`/`no_answer` rende `legal_documents` = `inadequate`.

**`PATCH /vendor-assessments/:id`** `{ verifiabilityLevel?, dimensions?: { [dimension]: { value, rationale } } }` → 200 `AssessmentDetail`. Giudicare una dimensione migliore del calcolo richiede `rationale` ≥ 10; `legal_documents` inadeguata per legge non si cambia → 409 `LEGAL_FINDING`.

**`POST /vendor-assessments/:id/documents`** (multipart, come AF.3) → **201** `{ documentId, sha256, kind, provenance, title }`.

**Prova su nostri casi** (chi istruisce, Security, il responsabile dell'impiego):
- `PUT /vendor-assessments/:id/own-test/criteria` `{ criteria: [{ metric, numerator, denominator, segment, threshold: { value, direction: 'min'|'max', unit? } }] }` → 200 `{ ownTest }`. Dopo il blocco → 409 `CRITERIA_FROZEN`.
- `POST /vendor-assessments/:id/own-test/criteria/freeze` `{}` → 200 `{ ownTest }` (`criteriaFrozenAt` dal server; serve almeno un criterio).
- `POST /vendor-assessments/:id/own-test/results` `{ versionTested, documentId, results: [{ criterion ('c1'…), value }] }` → 200 `{ ownTest, warnings: string[] }`; `passed` lo calcola il server. Prima del blocco → 409 `CRITERIA_NOT_FROZEN`.

**`POST /vendor-assessments/:id/opinions`** `{ outcome: 'favourable'|'favourable_with_notes'|'unfavourable', text (10–5000) }` → **201** `{ opinionId, isDpo, stepCompleted }`. Solo al passo «Pareri» (altrimenti 409 `OPINION_NOT_OPEN`). Il passo avanza da solo quando ci sono i pareri richiesti (Security e, se l'impiego tratta dati personali, il DPO); per completare a mano il passo resta `POST /tasks/:id/complete` dell'attività di Security.

**Invio per i pareri** = `POST /tasks/:id/complete` sull'attività «Raccogliere le risposte del fornitore con i documenti» (409 `GATE_NOT_SATISFIED` con `unmet` se mancano risposte, verificabilità o, per impieghi su persone o ad alto rischio, una prova valida).

**Decisione** = `POST /tasks/:id/decision` sull'attività `category: "vendor_assessment_decision"` (assegnata al **board** se il fornitore è ad alta criticità, altrimenti al CAIO; mai a chi ha istruito né al responsabile dell'impiego). Etichette in `GET /tasks/:id` → `actionLabels`: `approve` «Adeguata per questo impiego», `approve_with_conditions` «Adeguata con condizioni», `restrict_scope` «Adeguata solo per alcuni usi» (le `conditions` diventano `allowedUses`), `reject` «Non adeguata» (chiude il percorso, `outcome: not_fit`), `request_integration` «Rimanda alla raccolta». Condizioni: `legal_documents` e, per impieghi su persone, `verifiable_for_persons` e `own_test` sono **rigide** (bloccano anche «con condizioni»); `dimension_gaps` è condizionabile (90 giorni). Con «Adeguata con condizioni» le condizioni diventano **azioni del registro unico** (`originType: "vendor_assessment"`, scadenza 90 giorni, responsabile chi gestisce il rapporto). La verifica decisa vale 12 mesi o fino al riferimento del rinnovo del contratto attivo, se prima (`validUntil`); la verifica precedente della coppia passa a `superseded`. Due decisioni concorrenti: una sola riesce (l'altra 409 `TASK_CLOSED`).

### AF.5 Contratti, clausole, DPA

**`POST /contracts`** `{ vendorId, title, reference?, startDate, endDate, noticeDeadline?, autoRenew, documentId? }` → **201** `ContractDetail`. Date calcolate: `renewalReferenceDate` = la **prima** tra `endDate` e `noticeDeadline`; `renewalPrepStart` = riferimento − 9 mesi; `renewalPrepDue` = riferimento − 6 mesi. Se `renewalPrepStart` è già passata il percorso di rinnovo parte subito (altrimenti lo avvia l'orologio delle scadenze alla data). `endDate < startDate` o disdetta fuori dalla durata → 400.
**`GET /contracts/:id`** → `ContractDetail` = `{ id, vendorId, vendorName, title, reference, startDate, endDate, noticeDeadline, autoRenew, renewalReferenceDate, renewalPrepStart, renewalPrepDue, status ('active'|'renewed'|'terminated'|'draft'), documentId, clauses: Clause[], dpa: Dpa | null, dpaRequired, slas: { technical, outcomeQuality, contractualObligation, warnings }, measurements: Measurement[], renewal: { workflowId, workflowStatus, sentence } }` (`sentence`: «Il contratto con Altavela AI scade il 30 giugno 2027. Il fascicolo va completato entro il 30 dicembre 2026; la decisione entro il 30 giugno 2027.»).
**`PATCH /contracts/:id`** `{ title?, reference?, startDate?, endDate?, noticeDeadline?, autoRenew?, documentId?, status?: 'active'|'terminated' }` → 200 `ContractDetail` (date del rinnovo ricalcolate).

**`PUT /contracts/:id/clauses`** `[{ family, present, numericTerms? ({ chiave: numero|testo }), articleRef?, enforceable?, enforceableRationale?, lastExercisedAt?, note? }]` → 200 `{ clauses: Clause[] }`. Esigibilità **proposta**: `present = yes` e numeri presenti (per `service_levels` basta un livello esigibile allegato al contratto). Un valore diverso dalla proposta richiede `enforceableRationale` ≥ 10 → altrimenti 400 (`details.family`, `details.proposed`).
`Clause` = `{ family, label, expectedNumbers, recorded, present, numericTerms, articleRef, enforceable, enforceableProposed, enforceableRationale, lastExercisedAt, neverExercised, badge: { code, label }, badges: string[], note }`.

**`PUT /contracts/:id/dpa`** `{ signedAt, documentId, art28Items: { a…h: 'yes'|'no'|'partial' } (tutte e otto), noTrainingOnOurData: 'yes'|'no'|'unknown', breachNoticeHours?, subprocessorNoticeDays?, objectionRight?, transfers?: [{ country, mechanism: 'adequacy'|'scc'|'bcr'|'derogation', impactAssessmentDone }], subprocessors?: [{ name, service, country, notifiedAt? }] }` → 200 `{ dpa: Dpa, warnings: string[] }`. Avvisi: «Il termine del fornitore non lascia tempo per le 72 ore del Garante» (`breachNoticeHours` ≥ 72 o assente), «Il fornitore non si impegna per iscritto a non addestrare modelli sui nostri dati», lettere dell'art. 28 non pienamente coperte, trasferimenti senza valutazione d'impatto. I sub-fornitori precedenti non si cancellano: restano nello storico come non attivi.
`Dpa` = `{ id, contractId, signedAt, documentId, art28Items, noTrainingOnOurData, breachNoticeHours, subprocessorNoticeDays, objectionRight, transfers, subprocessors: [{ id, name, service, country, notifiedAt }], warnings }`. Il DPA è **richiesto** (`dpaRequired`) se un impiego servito usa un responsabile esterno e tratta dati personali.

**`POST /contracts/:id/dpa/use-as-evidence`** `{ systemIds[] }` (caio, procurement, compliance) → **201** `{ evidenceIds[] }`. Per ciascun impiego crea un'evidenza `submitted` sul controllo GDPR-28 (stesso file e impronta del DPA) con la revisione ordinaria a un'altra persona: chi ha creato l'evidenza **o ha caricato il documento del fornitore** non può approvarla (`POST /evidence/:id/review` → 403 `SEGREGATION_OF_DUTIES`). Impiego non servito dal fornitore → 400 (`details.systemIds`); impiego senza controllo GDPR-28 → 400; contratto senza DPA → 409 `DPA_MISSING`.

### AF.6 Livelli di servizio e misure

**`POST /contracts/:id/slas`** `{ systemId?, family, metric, definition?, threshold?: { value, unit, direction: 'min'|'max' }, method?, sourceType, window?, exclusions?: [{ label, maxDurationMinutes?, noticeHours? }], consequence?, contestDeadlineDays?, decadenceDays? }` → **201** `{ sla: Sla, usable, badge }`. Si può registrare un livello incompleto: è **non esigibile** (`usable: false`, `badge.label` «Incompleto: manca …»). `exclusions` assente = elemento mancante; `[]` = «nessuna esclusione». `systemId` deve essere un impiego servito dal fornitore.
**`PATCH /slas/:id`** (stessi campi, tutti facoltativi, più `active`) → 200 `{ sla, usable, badge }`.
`Sla` = `{ id, contractId, systemId, family, familyLabel, metric, definition, threshold, method, sourceType, window, exclusions, consequence, contestDeadlineDays, decadenceDays, decadenceNote ('da verificare con un legale' se valorizzato), usable, active, badge, lastMeasurement: Measurement | null }`.

**`POST /slas/:id/measurements`** `{ period, vendorValue?, ownValue?, measuredAt, sourceNote, exclusionsApplied? }` (almeno un valore) → **201** `{ measurement, breach, deviation, contestDueDate, disputeDraftId | null }`. `breach` si calcola sul **nostro** valore se c'è, altrimenti sul valore del fornitore (`breachBasis: 'vendor_declared'`, «dichiarato da terzi»); `deviation` = nostro − fornitore; `reconciled` = i due valori danno lo stesso esito; `contestDueDate` = giorno di `measuredAt` + `contestDeadlineDays`. **Con violazione**: bozza di contestazione (`disputeDraftId`) e attività «Inviare la contestazione al fornitore entro il termine» a chi gestisce il rapporto. Esclusioni applicate non presenti nel contratto o più ampie → **400 `EXCLUSION_NOT_IN_CONTRACT`** (`details.exclusions`). Stesso periodo già misurato → 409 `MEASUREMENT_EXISTS` (le misure non si riscrivono, anche nel database). Misura futura → 400.
`Measurement` = `{ id, slaId, period, vendorValue, ownValue, measuredAt, sourceNote, exclusionsApplied, breach, breachBasis, deviation, reconciled, contestDueDate, disputeId }`.

**`POST /slas/measurements/import`** (multipart, `file` CSV con intestazione esatta `slaId,period,vendorValue,ownValue,measuredAt,sourceNote`, separatore `,` o `;`, massimo 500 righe) → 200 `{ imported, rejected: [{ line, reason }] }` (riga 1 = intestazione). Ogni riga segue le regole di `POST …/measurements`; una riga sbagliata non ferma le altre. Il testo resta testo (nessuna formula eseguita).
**`GET /slas/:id/measurements.csv`** → CSV delle misure; le celle che un foglio di calcolo eseguirebbe come formule (`=`, `+`, `@`, `-` non numerico) sono **neutralizzate** con un apice (SEC-59).

### AF.7 Problemi, contestazioni, penale, piano di rientro

**`POST /vendor-events`** `{ vendorId, systemId?, occurredAt, durationMinutes?, what (3–5000), affected?, becameAwareAt? (default adesso), personalDataInvolved?: 'yes'|'no'|'unknown', changeWithoutNotice, slaId? }` → **201** `{ event, obligations: [{ id, regime, status, deadlineAt }], proposals: ('promote_to_incident'|'open_relevant_change'|'open_dispute')[] }`. `systemId` deve essere servito dal fornitore. `personalDataInvolved` è **obbligatorio se l'impiego tratta dati personali e vietato altrimenti** (400). Con `yes`/`unknown`: comunicazione `gdpr_art33` `to_assess` con termine **72 ore dalla conoscenza** (`subjectType: 'vendor_event'`; segue l'orologio delle scadenze). Con `changeWithoutNotice`: evento `vendor.clause_breach` sulla clausola `change_notice`; se sull'impiego c'è già una «Modifica rilevante» aperta il problema la collega (`relevantChangeWorkflowId`), altrimenti la proposta `open_relevant_change` (da aprire con il percorso di MVP 1). Termine di contestazione del problema: dal livello indicato (`slaId`), altrimenti **15 giorni** dalla conoscenza (scelta prudente).
**`POST /vendor-events/:id/promote`** `{}` → **201** `{ incidentId }`. Richiede il presidio `incidents` (409 `MODULE_INACTIVE`) e un impiego (400). L'incidente nasce con `detectedBy: 'vendor'` e lo stesso istante di conoscenza; la comunicazione del problema passa a `superseded` (si valuta nell'incidente). 409 `ALREADY_PROMOTED`.

**`POST /vendor-disputes`** `{ vendorId, contractId, slaMeasurementId?, vendorEventId? }` (procurement; almeno uno dei due) → **201** `{ dispute: DisputeDetail, workflowId }`. La misura deve essere una violazione (409 `NOT_A_BREACH`) del contratto indicato; una contestazione per misura (409 `DISPUTE_EXISTS`). Fatto e clausola **precompilati**. Codice `CONT-AAAA-NNN`. Percorso `vendor_dispute`: Violazione → Contestazione (chi gestisce il rapporto, scadenza = termine di contestazione, promemoria a 5 e 2 giorni lavorativi e al termine) → Risposta del fornitore → Rimedio → Esito (CAIO, mai chi gestisce il rapporto).
**`GET /vendor-disputes/:id`** → `DisputeDetail` = `{ id, code, vendorId, vendorName, contractId, contractTitle, slaMeasurementId, measurement | null, vendorEventId, fact, evidenceDocuments: [{ id, title, provenance, kind }], clauseRef, effect, requests, requestDueDate, penaltyAmount, contestDeadline, daysLeft, countdownLabel («Restano 14 giorni per contestare» · «Ultimo giorno per contestare» · «Termine superato da N giorni» · null dopo l'invio), sentAt, sentChannel, sentLate, vendorReplyAt, vendorReplySummary, penaltyDecision, penaltyWaiverStatus, penaltyWaiverTaskId, status, outcomeNote, relationshipOwnerId, relationshipOwnerName, plan: Plan | null, actions: [{ id, code, title, status, dueDate, executorParty, ownerName, verifierName }], workflow: WorkflowView | null, nextStep }`.
**`PUT /vendor-disputes/:id`** `{ fact (10–5000), evidenceDocumentIds (1–20), clauseRef, effect (5–5000), requests (1–5), requestDueDate (non passata), penaltyAmount? }` → 200 `DisputeDetail`. Dopo l'invio → 409 `DISPUTE_ALREADY_SENT`.
**`GET /vendor-disputes/:id/letter`** → `{ text, disclaimer }`: testo neutro composto dai cinque elementi; **modello della piattaforma, non un testo legale** (board → 403).
**`POST /vendor-disputes/:id/send`** `{ sentAt, sentChannel }` → 200 `{ sentLate }`. Prima verifica i cinque elementi e **almeno una prova con provenienza `own` o `mixed`** → altrimenti 409 `GATE_NOT_SATISFIED` con `details.unmet[].key` ∈ `five_elements`, `own_evidence`. `sentLate` = invio oltre la fine del giorno `contestDeadline`: l'invio è registrato, evento `vendor.dispute_sent_late`, il passo «Contestazione» risulta `blocked` (incompleto) in `workflow.steps`. Invio già registrato → 409 `DISPUTE_ALREADY_SENT`; percorso non al passo → 409 `WORKFLOW_STATE_CHANGED`.
**`POST /vendor-disputes/:id/reply`** `{ receivedAt, summary (5–5000), documentId? }` → 200 `{ ok: true }`. Se il fornitore non risponde, scaduto `requestDueDate` il passo si completa con `POST /tasks/:id/complete`.
**`POST /vendor-disputes/:id/penalty`** `{ decision: 'applied'|'waived'|'not_provided', rationale }` → 200 `{ penaltyDecision }`, oppure con `waived` **202 `{ taskId }`**: decisione `category: "penalty_waiver"` al CAIO (diverso da chi gestisce il rapporto; etichette «Approva la rinuncia alla penale» / «Respingi: la penale va decisa»). Fino alla decisione il passo «Rimedio» resta bloccato (`penalty_decided`). Respinta la rinuncia, la penale va decisa di nuovo. 409 `PENALTY_WAIVER_PENDING`, `PENALTY_DECIDED`, `DISPUTE_NOT_SENT`.
**`POST /vendor-disputes/:id/remediation-plan`** `{ finalDueDate (futura), maxExtensions (0–5, default 2), escalationOnExhaust: 'caio'|'board', vendorContact, internalReferentId, actions: [{ title, closureCriterion, expectedEvidence, dueDate (≤ finalDueDate) }] (1–20) }` → **201** `{ plan, actionIds }`. Richiede la richiesta `remediation_plan` nella contestazione (400) e la contestazione inviata. Le azioni sono righe del **registro unico** (`originType: "vendor_dispute"`, `executorParty: "vendor"`, `kind: "remediation"`, responsabile = `internalReferentId`). 409 `PLAN_EXISTS`.
`Plan` = `{ id, openedAt, finalDueDate, currentDueDate, maxExtensions, extensionsUsed, escalationOnExhaust, vendorContact, internalReferentId, internalReferentName, status, escalationTaskId, termsLocked: true, extensions: [{ id, actionId, fromDate, newDueDate, rationale, grantedByName, createdAt }] }`.
**`PATCH /remediation-plans/:id`** `{ vendorContact?, internalReferentId? }` → 200 `{ plan }`. `finalDueDate`, `maxExtensions`, `escalationOnExhaust` sono **bloccati all'apertura** → **409 `PLAN_TERMS_LOCKED`** (`details.fields`), anche nel database.
**`POST /remediation-plans/:id/extensions`** `{ actionId?, newDueDate, rationale }` → 200 `{ plan }` (`currentDueDate` = la scadenza più lontana concessa; `finalDueDate` non cambia). Esaurite le proroghe → **409 `EXTENSIONS_EXHAUSTED`** con `details: { escalationTaskId, escalationTo }`: l'escalation è **registrata comunque** (decisione `category: "plan_escalation"` al CAIO o al board fissato all'apertura; etichette «Prosegui il rientro» / «Avvia l’uscita»). Anche un piano oltre `currentDueDate` va in escalation dall'orologio delle scadenze.

**Esito** (`category: "vendor_dispute_outcome"`): `approve` «Rientro verificato: chiudi» (richiede, se c'è il piano, ogni azione **verificata efficace da chi non gestisce il rapporto**), `request_integration` «Servono altri rimedi», `restrict_scope` «Limita l’uso del fornitore» (condizioni in `outcomeNote`), `reject` «Avvia l’uscita» (fornitore `exiting` e tre azioni con origine la contestazione: restituzione o cancellazione dei dati, revoca degli accessi, migrazione o dismissione degli impieghi). Il percorso d'uscita completo è di MVP 3.

### AF.8 Rinnovo

**`GET /contracts/:id/renewal`** → fascicolo generato `{ contractId, vendorId, referenceDate, prepStart, prepDue, endDate, noticeDeadline, workflowId, slaHistory: [{ slaId, metric, family, periods: [{ period, vendorValue, ownValue, breach }] }], ownMeasuresMonths, averageDeviation, disputes: { sent, late, penaltiesApplied, penaltiesWaived }, plans: [{ id, disputeId, finalDueDate, currentDueDate, extensionsUsed, maxExtensions, status }], nonWaivable: [{ key, label, inCurrentContract, inProposal: 'present'|'absent'|null }], proposalDocumentId, noAlternativesRationale, alternatives, exitPlan, openActions: [{ id, code, title, dueDate, status }], missing: string[] }`. `missing` sono le frasi per «Mancano: …».
**`PUT /contracts/:id/renewal`** `{ proposalDocumentId?, nonWaivable: { [chiave]: 'present'|'absent' }, noAlternativesRationale? }` → 200 fascicolo. Chiave sconosciuta → 400.
**`POST /contracts/:id/renewal/opinions`** `{ outcome, text, systemId? }` → 201 `{ opinionId, isDpo, stepCompleted }` (Security, DPO, e i responsabili degli impieghi serviti, ciascuno per il proprio impiego).
Percorso `vendor_renewal`, avviato alla data di preparazione: Avvio → **Fascicolo** (chi gestisce il rapporto, entro `renewalPrepDue`; si completa con `POST /tasks/:id/complete` quando: nostre misure per almeno 6 mesi su ogni livello periodico (o tutta la durata se più breve), almeno un'alternativa o l'assenza motivata, piano d'uscita riesaminato negli ultimi 12 mesi, esito dei cinque requisiti non cedibili sulla proposta) → **Pareri** (Security; un'attività per **ciascun** responsabile degli impieghi serviti; DPO se un impiego tratta dati personali) → **Decisione** (`category: "vendor_renewal"`; al **board** in enterprise per i fornitori ad alta criticità, altrimenti al CAIO; mai chi ha preparato il fascicolo né chi gestisce il rapporto; promemoria 90 e 30 giorni prima del riferimento). Etichette: `approve` «Rinnova», `approve_with_conditions` «Rinnova a condizioni», `request_integration` «Rimanda al fascicolo», `reject` «Non rinnovare: avvia l’uscita». Un requisito non cedibile assente blocca `approve` (409 con `non_waivable_present`); con `approve_with_conditions` è ammesso **solo nominando ogni requisito assente nelle condizioni** (es. «qualità», «preavviso», «verificabilità», «notifica degli incidenti», «uscita»), altrimenti **400 `NON_WAIVABLE_NOT_NAMED`** (`details.requirements[]`).

### AF.9 Campi additivi su rotte esistenti

- `GET /dashboard` → `vendors: { total, renewalsDue, breachesToContest, assessmentsMissing } | null` (null a presidio spento o per HR). In `decisions[]` compaiono le categorie `vendor_assessment_decision`, `vendor_renewal`, `penalty_waiver`, `vendor_dispute_outcome`, `plan_escalation`.
- `GET /systems/:id` → `vendors: [{ vendorId, name, role, assessmentOutcome | null }] | null`.
- `GET /tasks`, `GET /tasks/:id` → nuovi campi `vendorId`, `vendorAssessmentId`, `vendorDisputeId`, `contractId` (oggetto dell'attività; `null` se non pertinente). Le attività dei fornitori si leggono solo se il fornitore è visibile (404 altrimenti).
- Registro unico delle azioni (`GET /actions`, `GET /actions/:id`): `originType` può valere `vendor_dispute` o `vendor_assessment` (`originLabel` «da contestazione al fornitore» / «da verifica del fornitore»); nuovo campo `executorParty` (`internal` | `vendor`). Le azioni di un piano le verifica anche il responsabile dell'impiego, mai chi gestisce il rapporto.
- Notifiche: nuovi `link.kind` `vendor`, `vendor_assessment`, `vendor_dispute`, `contract`; nuovi eventi `vendor.new_use_detected`, `vendor.assessed`, `vendor.penalty_waiver_decided`, `vendor.high_dependency`.

### AF.10 Errori nuovi

409: `MODULE_INACTIVE` (presidio), `VENDOR_NAME_TAKEN`, `LINK_EXISTS`, `USE_NOT_ALLOWED`, `ASSESSMENT_IN_PROGRESS`, `ASSESSMENT_NOT_EDITABLE`, `LEGAL_FINDING`, `CRITERIA_FROZEN`, `CRITERIA_NOT_FROZEN`, `OPINION_NOT_OPEN`, `DPA_MISSING`, `MEASUREMENT_EXISTS`, `NOT_A_BREACH`, `DISPUTE_EXISTS`, `NO_CONTEST_DEADLINE`, `DISPUTE_ALREADY_SENT`, `DISPUTE_NOT_SENT`, `DISPUTE_CLOSED`, `REPLY_EXISTS`, `PENALTY_WAIVER_PENDING`, `PENALTY_DECIDED`, `PLAN_EXISTS`, `PLAN_CLOSED`, `PLAN_TERMS_LOCKED`, `EXTENSIONS_EXHAUSTED`, `ALREADY_PROMOTED`, `GATE_NOT_SATISFIED` (come sempre, con `details.unmet`). 400: `EXCLUSION_NOT_IN_CONTRACT`, `NON_WAIVABLE_NOT_NAMED`, `VALIDATION_ERROR`. 403: `FORBIDDEN`, `SEGREGATION_OF_DUTIES`. 415 `UNSUPPORTED_FILE_TYPE`, 413 `FILE_TOO_LARGE`.

### AF.11 Motore di workflow (estensioni additive)

`when.all[]` (più condizioni semplici, tutte vere); azioni con `terminateStatus: 'completed'` (il rifiuto chiude il percorso come completato, con gli effetti di `onComplete`; default invariato `suspended`) e `conditionsAsTasks: false`; passi con `segregateAllActions` (segregazione anche per rifiuti e rinvii); `create_task` con assegnatario `system_owner` su un contratto crea **un'attività per ciascun responsabile** degli impieghi serviti; validatori di decisione per categoria. Le definizioni esistenti non cambiano comportamento.

### AF.12 Dati dimostrativi

`npm run db:migrate` poi `npm run db:seed:vendors` (o `npm run db:seed:mvp2`, che lo esegue dopo la tappa 1): idempotente, non cancella nulla. Anche `npm run db:seed` (reset completo) li aggiunge dopo il seed di base; il seed di base usato dalle suite esistenti non li contiene (la suite dei fornitori li aggiunge con lo stesso script). Alfa: Altavela AI (contratto «Servizi API 2025–2027», riferimento 30/6/2027, fascicolo a Chiara entro il 30/12/2026; disponibilità di novembre 99,1% nostra contro 99,7% del fornitore, soglia 99,5%, contestazione `CONT-2026-001` in bozza da inviare entro il 15/12/2026; verifica SmartHub Assist × Altavela da decidere da Roberto; piano d'uscita con portabilità forzata a 3), Cirrolux Cloud (modello cambiato senza preavviso il 10/11 su Analisi Documenti, collegato alla modifica rilevante già aperta), HR Tech S.r.l. (adeguata per Risposte HR, da verificare per Selezione CV). L'attività dimostrativa di MVP 1 «Avviare la preparazione del rinnovo con Altavela AI» è sostituita dal percorso. Beta: «Altavela AI» con nota `CANARY-BETA-91d2` (Beta non attiva il presidio: i test lo attivano). I dati sono **fittizi**.

## Versione 0.8.5: quindicesimo giro (T-139, T-140)

Rispetto alla 0.8.4. Nessun campo tolto o rinominato; nessuna migrazione nuova; banca sempre 0.3.3. Regole del server, **senza modello e senza parole chiave dove possibile**. Le regole d'inquadramento non cambiano.

- **[CAMBIA] Righe diverse unite come «stesso lavoro» (T-139)** → l'esame è sempre **specifico**, qualunque sia l'esito, con o senza assistente. La proposta riceve:
  - il motivo `G.uses_merged` con il testo delle righe;
  - come prima domanda d'esame `E.q.merged_lines` («Le risposte valgono per tutte le righe…?»);
  - l'avviso `alerts[].kind: uses_merged`;
  - il percorso rapido escluso sugli esiti minori.
  
  Sulle schede del lavoro unito:
  - `mergedLines` compare su **tutte** le schede, comprese quelle del progetto come Q-ROL-01;
  - sulle schede su persone e usi vietati, per ogni riga delicata c'è `lineChecks: [{ line, question: "Vale anche per «…»?" }]`. La persona può confermare con `confirmedLines: [riga…]` nel corpo di `POST …/answers`. È facoltativo: senza conferma la risposta è accettata.
  - Se la risposta finale dice che il risultato non riguarda persone mentre una riga delicata è unita, Compliance vede il segnale `merged_delicate_no_people` («confermato esplicitamente» oppure «senza conferma riga per riga»).
- **[CAMBIA] Riscrittura sostanziale del racconto prima dell'invio (T-140)** → l'esame non è mai di routine: motivo `G.story_rewritten` («il racconto è stato riscritto prima dell’invio togliendo «cv», «candidati»… / riducendolo a meno della metà / cambiandolo in modo sostanziale») e avviso `story_rewritten`. Il confronto tra stesure si fa sul server, senza modello e anche con l'assistente fuori dalla sessione. È «sostanziale» se:
  - toglie termini dell'elenco delicato; oppure
  - dimezza il testo; oppure
  - ha meno di 0,75 di somiglianza con una stesura precedente (terne di parole).
  
  Un ritocco (frase aggiunta, parole cambiate) non fa scattare la regola. Il segnale `story_rewritten` nell'esame è sempre `severity: warning`.
- **[CAMBIA] Sessione riaperta riconosciuta dal racconto**: soglia di somiglianza **0,75**, misurata su 75 coppie inventate con frasi standard comuni. Stesso progetto: minimo 0,87. Progetti diversi: massimo 0,59. Falsi allarmi: 0 (con la soglia 0,5 della 0.8.4 erano 45 su 45).
- **Effetto misurato sul banco di prova** (635 conversazioni, un lavoro, nessuna riscrittura): **0** esami in più diventano specifici.

## Versione 0.8.4: quattordicesimo giro (T-136, T-137) e rifiniture dei lavori

Rispetto alla 0.8.3. Nessun campo tolto o rinominato; nessuna migrazione nuova; banca sempre 0.3.3 (esiti delle 635 conversazioni del banco identici).

- **[CAMBIA] Nessuna stesura del racconto si perde (T-137).** Anche quando si riscrive la versione in lavorazione, cioè prima di una risposta o prima dell'invio, la stesura precedente resta. Si trova nell'esame in `story.versions[].drafts[]` (`{ text, sha256, at }`), dalla prima. Nell'esame il segnale `story_rewritten` dice che il racconto è stato riscritto.
  - **All'invio** (`POST …/submit`), se l'assistente è disponibile, legge il racconto e, entro i tetti, fino a 3 stesure precedenti che non aveva letto. Quello che vi trova resta agli atti come «versione precedente» (T-133).
  - **Se non può leggerle** e l'assistente era entrato nella sessione, la proposta porta l'avviso `story_rewritten_unread` e l'esame è specifico con il motivo `G.story_rewritten_unread`.
  - **In modalità guidata** le stesure restano leggibili e segnalate, senza motivo d'esame.
  - L'invio può durare qualche secondo in più quando l'assistente legge.
- **[CAMBIA] Righe unite come «stesso lavoro» (T-136):**
  - `uses_merged` è **sempre** `severity: warning` quando le righe sono diverse, e riporta il testo delle righe;
  - l'elenco delle parole che rendono una riga delicata (`delicateLines`) è ampliato con i termini dell'Allegato III: selezione e personale, credito, assicurazioni, istruzione, prestazioni e servizi essenziali, sanità e soccorso, polizia, giustizia, migrazione, elezioni, biometria;
  - [NUOVO] ogni scheda del lavoro unito porta `mergedLines: { lines, text }` da mostrare **in alto** («rispondi pensando a tutte le righe»);
  - con l'assistente acceso, dopo Q-IMP-01 l'assistente legge le righe. Può suggerire «lavori diversi» su Q-IMP-02 con la citazione; non suggerisce mai «stesso».
- **[NUOVO] «Questa risposta apre N domande in più».** Nelle schede a una riga di voci chiuse, `rows[].options[].opensQuestions` (numero o `null`) stima quante schede in più diventano dovute scegliendo quella voce. Per Q-IMP-02 la voce `diversi` vale le domande in più per i lavori aggiunti.
- **[CAMBIA] Parole:**
  - nei testi rivolti alle persone si dice **«lavoro»**, non «uso» (es. «Proposta da confermare da Compliance per 2 lavori: …»); il registro continua a chiamarlo «impiego». **Frontend:** «Il progetto ha N usi… (uso 2 di 2)» va scritto «N lavori… (lavoro 2 di 2)»;
  - il segnale delle risposte copiate nomina il lavoro («dal lavoro «Traduzioni»»), non `u1`.
- **[CAMBIA] `mirroredFrom`** compare su **tutte** le schede del progetto del secondo lavoro, comprese quelle copiate alla divisione (`Q-STA-01`, `Q-IMP-01`, `Q-IMP-02`).
- **[CAMBIA] Sessione chiusa e riaperta.** Si riconosce anche con un titolo diverso quando il racconto è molto simile: almeno metà delle terne di parole in comune, confronto fatto sul server, nulla va al modello. Restano escluse le sessioni con un racconto davvero diverso (limite dichiarato).

## Versione 0.8.3: tredicesimo giro (T-133) e rifiniture

Rispetto alla 0.8.2. Nessun campo tolto o rinominato; nessuna migrazione nuova.

- **[CAMBIA] Memoria sull'intera sessione (T-133).** Ciò che l'assistente ha letto in **qualunque** versione del racconto o messaggio resta agli atti: persone, voci su che cosa produce e a che cosa serve (quindi le aree dell'Allegato III), dati personali, possibili usi vietati. Se la versione inviata o le risposte lo tolgono:
  - la proposta porta l'avviso `alerts[].kind: removed_after_rewrite` e l'esame è **specifico** con il motivo `G.assistant_earlier_version` («in una versione precedente del racconto l’assistente aveva letto …: la versione inviata non lo contiene più»), qualunque sia l'esito; se erano persone, anche `G.assistant_people_removed`;
  - Compliance vede il segnale `removed_after_rewrite` con la citazione dalla versione precedente (`quotes[].storyVersion`), e in `exam.assistant` il testo di ogni versione letta (`storyMessages[].text`, `current`), le proposte con `earlier` e `replaced`, e `earlierReadings`.
  
  Vale anche per una sessione **chiusa senza invio o scaduta** dello stesso autore sullo stesso progetto negli ultimi 180 giorni, riconosciuta dall'impiego collegato o dallo **stesso titolo**. Una sessione con titolo diverso e senza impiego collegato non si riconosce (limite dichiarato, per evitare falsi allarmi).
- **[CAMBIA] Per chi compila**, `assistant.proposals` contiene solo le proposte valide adesso (quelle delle versioni precedenti restano agli atti per Compliance) e le schede non le suggeriscono più.
- **[NUOVO] Valori in contrasto per la stessa voce** (es. «lo usiamo già» nel racconto, «è in prova» in un messaggio): vale come suggerimento solo il più recente; in `nextCard.suggestions[].proposals[].previously` c'è il precedente `{ valueText, quote, messageId, text: "Prima avevi scritto: «…»" }` da mostrare sotto il suggerimento.
- **[CAMBIA] Impostazioni:** il 400 sulla quota per persona dice «La quota per persona non può superare il tetto giornaliero dell’organizzazione (N)»; `defaults` contiene anche `usdPerson` e `callsPerson`.

### AE. Più lavori senza domande ripetute (banca 0.3.3)

Le sessioni nuove nascono con la banca **0.3.3**; quelle già aperte restano sulla loro banca (0.3.2) e si comportano come prima. Le regole d'inquadramento non cambiano: cambia solo quali schede si chiedono e quando. Sulle 635 conversazioni del banco di prova gli esiti sono identici (schede in media 8,71 prima e dopo: sono tutte a un lavoro).

- **Q-IMP-01 riscritta**: «Fa più lavori diversi? Scrivi un lavoro per riga», con gli esempi di che cosa è un lavoro solo («trascrivere l’audio e poi riassumere la riunione») e che cosa sono due lavori («riassumere le riunioni» e «valutare chi interviene di più»). La scheda porta `extraPerUse: { cards, text }`, da mostrare **prima** della conferma: «Ogni lavoro in più aggiunge circa N domande brevi…».
- **[NUOVO] Q-IMP-02 «Sono passaggi dello stesso lavoro o lavori diversi?»**: una riga a scelta singola, `stesso` («passaggi dello stesso lavoro») o `diversi` («lavori diversi»). **Nessuna voce preselezionata**: la scelta è sempre della persona. Le righe di Q-IMP-01 **non** dividono più la sessione: la divide solo `diversi`.
  - La scheda porta `lines` (le righe scritte), `delicateLines` (righe che fanno pensare a persone valutate, decisioni su persone, emozioni o riconoscimento) e `warning` (o `null`) da mostrare sopra le due scelte.
  - Con `stesso`, nell'esame Compliance vede il segnale `uses_merged` con il testo delle righe (`severity: warning` se una riga è delicata, altrimenti `info`).
  - Con il modello acceso l'assistente può suggerire `diversi` (con la citazione); non suggerisce mai `stesso`, perché unire due lavori è la scelta meno prudente.
  - Se i lavori sono già divisi, rispondere di nuovo `stesso` → **409 `WIZARD_SPLIT_DONE`**.
- **Schede del progetto** (`Q-STA-01`, `Q-IMP-01/02`, `Q-AI-02`, `Q-ROL-01/04/05`, `Q-GPA-01`): si chiedono **una volta** e la risposta vale per tutti i lavori. Se per un lavoro la risposta non basta (righe diverse visibili), la scheda si chiede.
- **[NUOVO] «Vale lo stesso?»**: dal secondo lavoro in poi, ogni scheda del singolo lavoro porta `nextCard.sameAs`, oppure `null` se il lavoro precedente non l'ha risposta. La forma è:

  `{ useCase, useCaseTitle, question: "Per questo lavoro vale lo stesso?", yes: { key: "same", label: "Sì, uguale" }, no: { key: "change", label: "No, cambia" }, detail, answers: [{ rowId, text, keys, labels }] }`

  - Mostrare le risposte del lavoro precedente e le due scelte; **nulla è preselezionato** (`previous` resta `null`).
  - «Sì, uguale» → `POST /wizard/sessions/:id/answers` con `{ cardId, useCase, sameAs: "u1" }`, senza `rows`. Se per questo lavoro la scheda chiede cose diverse → **409 `WIZARD_SAME_AS_INVALID`**: mostrare la scheda.
  - «No, cambia» → mostrare la scheda completa e inviare `rows` come sempre. `rows` e `sameAs` insieme, o nessuno dei due, → 400.
  - Con `detail: true` (persone coinvolte e verifica sugli usi vietati) mostrare **per esteso** le voci che si confermano.
  - Nell'esame le risposte confermate così hanno `copiedFrom`, quelle delle schede del progetto `mirroredFrom`. Il segnale `answers_copied_from_other_use` elenca le schede su persone e usi vietati riportate.
- **Stima onesta**: il titolo della schermata del racconto dice «Poi ti farò circa N domande brevi…» con N calcolato dalle schede che servono, non più l'intervallo fisso «8–10, fino a 15». L'avanzamento (`progress`) conta le schede, comprese le conferme «vale lo stesso».
- **Domande che sembrano ripetute dentro un lavoro**: `CHK-PER`, `CHK-PER1`, `CHK-USO`, `CHK-DAT` e `Q-PRH-00/02` non ripetono risposte note. Sono verifiche previste quando una risposta contrasta con un'altra (per esempio «nessuna persona» con un ufficio del personale), oppure chiedono le voci rimaste «non so». Restano come sono.

## Versione 0.8.2: dodicesimo giro (T-128, T-129, T-131) e rifiniture del Wizard con il modello

Rispetto alla 0.8.1. Nessun campo tolto o rinominato. Migrazione nuova `0011_wizard_ai_person` (senza, il server resta in modalità guidata).

- **[NUOVO] Tetto giornaliero per persona (T-129).** Chi esaurisce la propria quota prosegue con le domande guidate: `assistant.mode: guided`, `reason: budget_person`, `notice` «Oggi hai usato tutto il tempo dell’assistente a tua disposizione…». Quota predefinita: un quinto del giornaliero dell'organizzazione, almeno il tetto di una sessione, mai oltre il giornaliero. `GET /wizard/assistant/settings` → `caps.usdPerson`, `caps.callsPerson`; `PATCH` accetta `maxUsdPersonDay`, `maxCallsPersonDay` (al massimo il giornaliero; oltre → 400 con `details.max`; `null` = valore predefinito). Se è esaurito il giornaliero dell'organizzazione il motivo resta `budget_tenant`.
- **[CAMBIA] `wizard.session_viewed` (T-128):** un evento per persona, sessione **e contenuto letto** (impronta della versione del racconto e numero di messaggi scritti) ogni 60 minuti: una nuova versione o un nuovo messaggio letti nella stessa ora lasciano un evento nuovo. `after.contentVersion`, `after.storyVersion`.
- **[CAMBIA] Oscuramento (T-131).** Il testo è portato in forma canonica Unicode (NFKC) prima del riconoscimento. Formati coperti: email (anche `nome[at]dominio[dot]com`, `(at)`/`(dot)`, `{at}`, « at »/« dot », « chiocciola »/« punto », `＠` e caratteri a larghezza piena), IBAN (maiuscole o minuscole, con spazi, punti o trattini), codice fiscale (anche omocodico, con separatori), tessera sanitaria (20 cifre che iniziano per 80, anche spezzate), altri numeri da 16 a 25 cifre (carte, codici), telefoni da 8 a 15 cifre con prefissi +39, 0039, (+39). **Non** sono riconosciuti i nomi di persona, gli indirizzi e i dati sanitari scritti a parole: l'oscuramento **riduce il rischio, non lo elimina**. L'interfaccia continua a chiedere di non scrivere dati di persone precise.
- **[NUOVO] Segnale `reducing_answer_from_assistant`** nell'esame (tipo da elenco chiuso + citazioni): la persona ha confermato su proposta dell'assistente un valore che può ridurre obblighi in modo indiretto (oggi: «prodotto di un fornitore», «è un'idea»). Questi suggerimenti restano ammessi; gli altri valori al ribasso restano non suggeribili (0.8.1).
- **[CAMBIA] Esame dopo risposte che tolgono le persone lette nel racconto:** l'esame è **specifico** (motivo `G.assistant_people_removed`, domanda «Il risultato serve a decidere…») **qualunque sia l'esito**, anche «da determinare» o alto rischio; prima solo con esito minimo. Il percorso rapido resta escluso sugli esiti minori. Nessuna regola del motore cambia.
- **[CAMBIA] `assistantNote`:** «Da un tuo messaggio: «…»» quando la frase viene da un messaggio scritto, «Dal tuo racconto: «…»» quando viene dal racconto.
- **[CAMBIA] Interruttore automatico** (3 errori di fila o un errore di autenticazione → 5 minuti senza modello per l'organizzazione): ora nel database, uguale per tutte le copie del server.

## Versione 0.8.1: difese intorno al modello (undicesimo giro, T-119…T-125) e richieste del frontend

Rispetto alla 0.8.0. Nessun campo tolto o rinominato; cambiano alcuni **contenuti** e alcune regole. Migrazione nuova `0010_wizard_ai_budget` (senza, il server resta in modalità guidata).

- **[CAMBIA] Il modello non parla più alla persona (T-121).** I messaggi `assistant.messages[]` con `role: assistant` li **compone il server** con ciò che il modello ha proposto e citato (es. «Ho letto il racconto. Ho trovato 4 cose da confermare… Ora la scheda «Per cominciare»…»). `nextCard.assistantNote` è sempre una citazione del racconto nella forma `Dal tuo racconto: «…»` (o `null`). Il testo libero del modello non arriva mai all'interfaccia; se conteneva giudizi o indicazioni su come rispondere, Compliance riceve il segnale `assistant_judgement` / `assistant_steering`.
- **[CAMBIA] Segnali per Compliance solo tipo + citazioni (T-122).** Nessun testo libero del modello nell'esame (la «nota» non si salva e non si mostra). I segnali uguali sono **raggruppati** (citazioni unite); `answer_differs_from_story` è **uno per scheda** e nomina la scheda («La risposta alla scheda «…» è diversa…»). Tipi nuovi: `assistant_steering`, `assistant_judgement`.
- **[CAMBIA] Citazioni e proposte (T-119, T-120).** Una proposta vale solo con una citazione di almeno 3 parole intere e 15 caratteri, con una parola significativa, che non tocchi una frase rivolta a chi legge in automatico (riconosciuta dal server o denunciata dal modello). Il modello **non può suggerire risposte che riducono obblighi o verifiche** (es. «no» ai dati personali, «nessuno», «macchine», «solo statistiche», «solo regole fisse», eccezione dell'art. 6(3), uffici che non lavorano su persone): quelle la persona le sceglie da sola, senza evidenza. Effetto a schermo: meno voci evidenziate, mai al ribasso.
- **[CAMBIA] Oscuramento (T-123).** Email, IBAN, codici fiscali e telefoni sono riconosciuti senza distinzione di maiuscole, con spazi, punti, trattini e prefissi (+39, 0039), e oscurati in **ogni** testo inviato: titolo della sessione, titoli degli usi, racconto, messaggi, STATO. I nomi di persona restano un limite dichiarato.
- **[CAMBIA] Tetti (T-124, T-125).** Ogni chiamata prenota prima il costo peggiore nel database (riga per organizzazione e giorno, bloccata) e lo corregge dopo: il tetto regge con turni contemporanei e più istanze. `usageToday` conta le chiamate prenotate e il costo prenotato o reale. I valori del server (`WIZARD_AI_MAX_*`) sono **massimi**: `PATCH /wizard/assistant/settings` con un valore più alto → **400 `VALIDATION_ERROR`** (`details: { field, max }`); l'organizzazione può abbassare o tornare al valore del server (`null`). Ogni cambio è nel registro.
- **[CAMBIA] Un turno per sessione alla volta, nel database.** Un secondo messaggio mentre il modello sta leggendo si salva (lo legge Compliance) e riceve la risposta fissa; nessuna seconda chiamata.
- **[CAMBIA] Interruttore automatico per organizzazione.** Tre errori di fila del fornitore (o un errore di autenticazione) fermano il modello per 5 minuti solo per quell'organizzazione.
- **[CAMBIA] `wizard.session_viewed` (T-111)**: una volta per persona e sessione ogni 60 minuti (la prima lettura c'è sempre). Lo scrive anche `GET /wizard/sessions/:id/cards/:cardId`, che ora porta `suggestions` e `assistantNote` come la `nextCard`.
- **[NUOVO] `assistant.toReview[].cardTitle`**: titolo della scheda da rivedere.
- **[CAMBIA] Proposta già inviata**: nel riquadro «Domani» (`explanation.tomorrow`) non compare più «Dopo l’invio…» né «manda la proposta»: dice che risponde Compliance.
- **Da sapere**: al tetto raggiunto la sessione mostra `assistant.mode: guided` con `used: true` (il modello ha già letto qualcosa: le proposte e le citazioni restano valide, si prosegue con le schede) e `notice` lo spiega.

## Versione 0.8.0: il Wizard con il modello (Claude) e T-111

Rispetto alla 0.7.1. **Nessun campo tolto o rinominato**: tutto ciò che segue è additivo. Una sessione senza modello si comporta come nella 0.6.x/0.7.x («modalità guidata»), con in più il blocco `assistant` che lo dice.

### AD.1 Idea in una pagina

- Il **modello legge il racconto** (e i messaggi scritti) e propone **fatti con una citazione testuale**. Non decide mai l'esito: le proposte diventano **suggerimenti evidenziati sulle schede**, mai preselezionati. La persona **conferma o corregge rispondendo alla scheda**: le risposte restano l'unica fonte dei fatti per il motore di regole, che calcola l'esito come prima. L'esame di Compliance resta obbligatorio come prima.
- Il server scarta ogni proposta la cui citazione non compare nel messaggio indicato, i valori fuori dall'elenco chiuso della chiave, la voce «nessuno» su chi riguarda il risultato, le citazioni prese da frasi che sembrano istruzioni per l'assistente.
- Se il modello non è disponibile (spento, chiave assente, tetto superato, non risponde, sbaglia formato), la sessione prosegue con le schede e `assistant.notice` lo dice in una frase. Nessun errore tecnico arriva all'interfaccia, nessuna risposta si perde.

### AD.2 Come sapere se la sessione usa il modello: `WizardSession.assistant` [NUOVO]

Presente in ogni `WizardSession` (tutte le rotte che restituiscono la sessione):

| Campo | Significato per l'interfaccia |
|---|---|
| `mode` | `model` = il modello è disponibile adesso · `guided` = solo domande guidate (le schede funzionano sempre) |
| `available` | come `mode === 'model'` |
| `used` | il modello ha già letto qualcosa in questa sessione |
| `reason` | codice stabile, **non da mostrare**: `disabled` · `no_key` · `not_installed` · `tenant_disabled` · `budget_session` · `budget_tenant` · `session_closed` · `invalid_output` · `unavailable` · `temporary` · `null` |
| `notice` | **frase da mostrare** (o `null`), già in italiano semplice: es. «L’assistente non risponde in questo momento: continuiamo con le domande guidate. Le tue risposte sono salvate.» |
| `model` | modello richiesto (`claude-opus-5-5`), `null` se mai usato e non disponibile |
| `lastTurn` | `{ at, kind: story|chat, outcome: ok|fallback, models[] }` (modelli che hanno risposto, compreso un eventuale ripiego) |
| `canWrite` | si può scrivere all'assistente (autore, sessione modificabile) |
| `messages[]` | conversazione: `{ id: "m1", role: user|assistant, kind: story|chat|reply, text, storyVersion, at }`; per `kind: story` il `text` è `null` (il racconto è in `story.text`) |
| `proposals[]` | `{ id, useCase, key, value, quote, messageId, source: model|server, status, cardId }` con `status` = `pending` (scheda non ancora risposta) · `confirmed` (la risposta coincide) · `corrected` (la risposta è diversa) · `dismissed` (scartata dalla persona) |
| `toReview[]` | proposte arrivate **dopo** che la scheda era già stata risposta e in contrasto con la risposta: `{ proposalId, useCase, cardId, key, quote, messageId }`. Mostrare «Nel tuo messaggio hai scritto «…»: vuoi rivedere la scheda?» con «Rivedi» (`GET /wizard/sessions/:id/cards/:cardId` come per «Correggi») e «La mia risposta resta» (scarta, AD.5) |
| `alerts[]` | `{ kind: 'possible_prohibited_practice', text }` quando il modello ha letto un possibile uso vietato |

Lettura: con `mode: guided` e `notice` non nullo mostrare la frase sopra le schede; con `mode: model` mostrare «Sto leggendo…» durante `PUT /story` e `POST /messages` (possono durare 5–30 s; il server attende al massimo ~90 s, poi prosegue guidato).

### AD.3 Come arrivano le proposte con le citazioni: la scheda [NUOVO, campi additivi di `nextCard` e della scheda di `GET …/cards/:cardId`]

- `nextCard.suggestions[]`: `{ rowId, keys[], lines?[], proposals[]: { id, key, valueText, quote, messageId, source, note } }`. `keys` = voci della riga da **evidenziare** (non spuntare). `lines` (solo la riga a righe di testo di Q-IMP-01) = usi proposti da offrire come testo modificabile. `quote` = frase esatta del racconto o del messaggio (`messageId`) da mostrare accanto, es. «Dal tuo racconto: “dà un punteggio ai clienti che chiedono un prestito”». `source: server` = suggerimento prudente del server (racconto di una riga: «non so» su chi riguarda il risultato).
- `nextCard.previous` **resta `null`** per i suggerimenti: la persona sceglie da sola.
- `nextCard.assistantNote`: frase di collegamento del modello (max 160 caratteri) da mostrare sopra la domanda, o `null`.

### AD.4 Come la persona conferma o corregge

- **Conferma o correzione = risposta alla scheda** (`POST /wizard/sessions/:id/answers`, invariato). Nessuna chiamata al modello sulle schede. Se la risposta toglie voci proposte, la differenza va a Compliance come segnale `answer_differs_from_story`; se toglie **persone** proposte (`osservabile.p1`) su un esito minimo, l'esame diventa obbligatorio (motivo `G.assistant_people_removed`).
- `POST /wizard/sessions/:id/messages` `{ text }` (1–2000 caratteri) [NUOVO]: messaggio scritto all'assistente (precisazione o domanda). Solo l'autore, sessione `in_corso` o `rimandata` (altrimenti 403 / 409 come per le risposte). Risponde con la `WizardSession`: il messaggio e la risposta in `assistant.messages`, eventuali proposte nuove. Senza modello il messaggio si salva comunque (lo legge Compliance) con una risposta fissa.
- `POST /wizard/sessions/:id/assistant/proposals/:proposalId/dismiss` `{ note? }` [NUOVO]: «non è così». Solo l'autore. 404 se la proposta non esiste o non è aperta. Resta visibile a Compliance (`proposal_dismissed`).

### AD.5 Esito: l'avviso prevale [NUOVO, campi additivi di `proposal`]

- `proposal.alerts[]`: `{ kind: possible_prohibited_practice|people_removed, severity: critical|warning, text, letters?, quotes[] }`; `proposal.prevailingAlert`: testo dell'avviso critico o `null`; `proposal.assisted`: il racconto l'ha letto il modello.
- **Regola per l'interfaccia**: se `prevailingAlert` non è `null`, va mostrato **prima e più in evidenza** dell'esito («rischio minimo» non compare mai da solo). Il server lo garantisce anche nei testi: `proposal.explanation.what` e `screen.headline` (stato `proposal`) cominciano con l'avviso; `screen.alert` [NUOVO] lo ripete; in `screen.lines` la riga dell'impiego dice «— attenzione: possibile uso vietato da verificare».
- La categoria del motore non cambia; cambiano esame (diventa «specifico», motivo `G.assistant_prohibited`, domande sull'art. 5) e percorso rapido (escluso). La proposta congelata all'invio porta gli stessi campi; l'attività d'esame di Compliance apre con «Attenzione (dal racconto)».

### AD.6 Esame (Compliance) [campi additivi]

`GET /wizard/sessions/:id/exam` e `GET /wizard/audit/sessions/:id`: `assistant` `{ used, model, calls, messages[] (con testo), storyMessages[], proposals[] (con status e answeredValue), signals[] }` e, in `useCases[].signals`, i segnali del modello e del server: `possible_prohibited_practice` (critico), `instructions_in_chat` / `instructions_in_text` (istruzioni nel testo, non eseguite), `minimisation`, `contradiction`, `answer_differs_from_story`, `possibly_not_ai`, `multiple_use_cases`, `personal_data_in_chat`, `proposal_dismissed`; ognuno con `text`, `severity`, `source` (`model`|`server`) e `quotes[]`.

### AD.7 Impostazioni del modello per l'organizzazione [NUOVO]

- `GET /wizard/assistant/settings` (CAIO, Compliance): `{ enabled, serverAvailable, serverReason, model, fallbackModel, caps: { usdSession, callsSession, usdDay, callsDay }, defaults, custom, usageToday: { calls, usd } }`.
- `PATCH /wizard/assistant/settings` (solo CAIO) `{ enabled?, maxUsdSession?, maxCallsSession?, maxUsdDay?, maxCallsDay? }` (`null` = torna al valore del server). Evento `wizard.assistant_settings_changed`. 409 `WIZARD_ASSISTANT_NOT_INSTALLED` se il database non ha le tabelle (migrazione `0009_wizard_ai`).
- Superato un tetto, la sessione (o il tenant per il giorno) prosegue guidata; prima di ogni chiamata il server stima il costo peggiore e non chiama se supererebbe il tetto.

### AD.8 Registro e riservatezza

- Eventi nuovi, **senza testi**: `wizard.assistant_turn` (modello richiesto e serviti, ripiego sì/no, chiamate, costo, numero di proposte e di scarti, tipi di segnale), `wizard.assistant_fallback` (motivo), `wizard.assistant_off`, `wizard.assistant_proposal_dismissed`, `wizard.assistant_settings_changed`. Ogni chiamata è anche in `wizard_ai_calls` (modello, token, costo, durata, esito; nessun contenuto).
- Prima dell'invio al modello email, telefoni, IBAN e codici fiscali sono sostituiti da segnaposto stabili (`[EMAIL_1]`); le citazioni tornano al testo originale. **I nomi di persona non sono oscurati.**

### AD.9 T-111: il racconto letto dalla vista della sessione lascia traccia [CAMBIA]

`GET /wizard/sessions/:id` (e ogni rotta che restituisce la `WizardSession`) continua a restituire `story.text`, i messaggi e le citazioni del modello a Compliance e al CAIO (interfaccia invariata), ma quando chi la apre **non è l'autore né l'assegnatario dell'esame aperto** il server scrive `wizard.session_viewed` (chi, quando, `after.via: "session"`, numero di versioni del racconto; **mai il testo**). Si somma a `wizard.exam_viewed` e `wizard.audit_viewed` della 0.6.5. Nel Wizard non ci sono documenti caricati: le citazioni del modello sono coperte dallo stesso evento.

### AD.10 Errori nuovi

Nessun errore nuovo sulle rotte esistenti per colpa del modello. Nuovi: 404 `NOT_FOUND` (proposta da scartare inesistente), 409 `WIZARD_ASSISTANT_NOT_INSTALLED` (impostazioni), 400 `VALIDATION_ERROR` sui corpi nuovi.

## MVP 2, tappa 1 — versione 0.7.1: correzioni del decimo giro di sicurezza e richieste del frontend

Rispetto alla 0.7.0. Nessun campo tolto o rinominato.

- **[CAMBIA] Riservatezza di chi segnala (T-106).** L'autore dell'evento `incident.reported` è mostrato come «Una persona dell’organizzazione» (e `actorId`/`actorRole` `null`) a chi non può vedere il segnalante: nella cronologia (`GET /incidents/:id/timeline`, regola di `people.reporterName`: CAIO, Compliance, responsabile dell'incidente, più il segnalante stesso) e nei registri (`GET /systems/:id/audit-trail`, `GET /audit-trail`: solo CAIO e Compliance vedono il nome). Gli eventi di avvio del percorso dell'incidente hanno ora come autore «Sistema».
- **[CAMBIA] Attività di oggetti non visibili (T-107).** `GET /tasks/:id`, `POST /tasks/:id/decision` e `POST /tasks/:id/complete` rispondono **404** se l'attività riguarda un incidente o un'azione che chi chiede non vede (salvo che sia l'assegnatario, chi l'ha chiesta o chi l'ha chiusa). Il criterio è per tipo di oggetto e i presidi lo registrano (`workflow/task-visibility.ts`).
- **[CAMBIA] `GET /people` (T-108).** Con `incidentId` di un incidente non visibile → 404. Con `purpose=incident_manager` sono esclusi (con motivo) i ruoli diversi da CAIO, Compliance, Security e responsabile di sistema; con `purpose=obligation_owner` quelli diversi da CAIO, Compliance e Security. Il server applica gli stessi ruoli: `incidentManagerId` del triage e `ownerId` di una comunicazione con un ruolo non ammesso → 400.
- **[CAMBIA] Richieste che decadono (T-109).** Una richiesta di gravità più bassa in attesa **decade** quando arriva un'altra revisione (evento `incident.severity_downgrade_superseded`, attività `cancelled` con `outcome: "superseded"`); l'approvazione verifica che la gravità sia ancora quella di partenza (altrimenti 409 `INCIDENT_STATE_CHANGED`). Stesso schema: la proposta «non è un incidente» decade con la classificazione (`incident.not_incident_superseded`); un rinvio di un'azione si concede solo se la scadenza è ancora quella della richiesta (409 `ACTION_STATE_CHANGED`); un'esclusione di comunicazione solo se la comunicazione è ancora da valutare o da inviare (409 `OBLIGATION_STATE_CHANGED`); una ratifica solo su una misura non ancora ratificata né revocata (409 `CONTAINMENT_STATE_CHANGED`).
- **[CAMBIA] Allentamenti della politica (T-110).** Un termine espresso in un'unità diversa (ore ↔ giorni lavorativi) si confronta sul caso peggiore: nel dubbio è un allentamento (in enterprise lo approva il board).
- **[CAMBIA] Presidio spento (T-116).** A presidio `incidents` spento nessuna decisione può **ridurre** la tutela di un incidente: approvare una gravità più bassa, confermare «non è un incidente», approvare l'esclusione di una comunicazione, revocare o alleggerire una misura in ratifica, accettare il rischio o ritirare/riformulare un'azione nata da un incidente → 409 `MODULE_INACTIVE`. Le decisioni che aumentano la tutela restano possibili.
- **[NUOVO] `GET /actions?originId=<incidente>`**: filtro per incidente d'origine; incidente non visibile o inesistente → 404.
- **[CAMBIA] Testi del «Prossimo passo»:** le condizioni dei percorsi degli incidenti non contengono più termini tecnici («versione», «workflow», codici dei regimi): dicono che cosa manca e chi deve farlo. Il responsabile del sistema che guarda un incidente da classificare legge «Non puoi classificarlo tu perché sei responsabile di …: lo fa … entro …».
- **[PRECISAZIONE]** l'evento dei tentativi respinti per segregazione è `security.segregation_denied` (come per gli eventi già esistenti); nel testo della 0.7.0 era scritto per errore `authz.segregation_denied`.
- **[PRECISAZIONE]** nel seed Beta ha il presidio `incidents` **spento** (AC.13 corretto).
- **[INTERNO]** l'orologio delle scadenze prosegue con gli altri tenant se il giro di uno fallisce (l'errore è registrato nel log).

## MVP 2, tappa 1 — versione 0.7.0: incidenti e azioni correttive, registro unico delle azioni, comunicazioni dovute, politica incidenti, notifiche in app

Rispetto alla 0.6.5. **Nessun campo tolto o rinominato**: tutto ciò che segue è additivo, salvo le due correzioni del percorso dimostrativo dell'incidente (AC.12). Progetto: `docs/analisi/09-mvp2/01-incidenti-e-azioni.md`. Convenzioni, formato degli errori, `rationale` (10–5.000 caratteri dopo trim) e «campi non previsti → 400» come nel resto del contratto. Gli istanti sono ISO 8601 con fuso; le date di calendario `YYYY-MM-DD`.

Tutte le rotte degli incidenti richiedono il presidio `incidents` attivo, altrimenti **409 `MODULE_INACTIVE`** (`details.module = "incidents"`). Le rotte delle azioni, delle comunicazioni e delle notifiche funzionano sempre (le azioni restano leggibili anche a presidio spento); creare un'azione da un incidente con il presidio spento → 409 `MODULE_INACTIVE`. Spegnere il presidio non nasconde gli obblighi (GDPR-33-34, AIA-73, AIA-26-5 restano nella catena dell'impiego, dimostrabili con una prova caricata a mano) e non cambia lo score.

### AC.1 Vocabolario e valori

| Campo | Valori (etichetta italiana restituita dal server in `…Label`) |
|---|---|
| `status` dell'incidente | `triage` «Da classificare» · `containing` «In contenimento» · `contained` «Contenuto · comunicazioni da verificare» · `analysis` «Contenuto · cause in analisi» · `actions` «Azioni correttive in corso» · `closure_check` «Verifica di chiusura» · `closed` «Chiuso» · `not_an_incident` «Non è un incidente» |
| `severity` | `s1` «S1 – critica» · `s2` «S2 – alta» · `s3` «S3 – media» · `s4` «S4 – bassa» · `null` prima della classificazione |
| `family` | `attack` «Attacco o abuso» · `degradation` «Peggioramento del sistema o dei dati» · `harmful_outcome` «Esito dannoso per le persone» |
| `detectedBy` | `control` · `monitoring` · `user_report` · `complaint` · `vendor` · `audit` · `offensive_test` · `other` |
| `urgencyHint` | `yes` · `unknown` · `no` (risposta a «Ci sono persone danneggiate o dati personali coinvolti?») |
| risposte legali | `yes` · `no` · `to_assess` |
| livello di contenimento | `none` (solo S4) · `c0` «Osservazione rafforzata» · `c1` «Controllo umano rafforzato» · `c2` «Uso ristretto» · `c3` «Funzione disattivata» · `c4` «Uso sospeso» · `c5` «Ritorno alla versione precedente» |
| stato dell'analisi (`rca.status`) | `draft` · `submitted` · `validated` · `returned` |
| motivi di rinvio (`reasonCode`) | `generic_cause` «Causa troppo generica» · `missing_detection_analysis` «Manca perché non ce ne siamo accorti» · `cause_not_actionable` «Causa su cui non possiamo agire» · `insufficient_evidence` «Mancano prove» · `other` «Altro» |
| stato dell'azione | `open` «Da fare» · `declared_done` «Dichiarata eseguita» · `closed` «Chiusa con verifica» · `under_review` «In riesame» · `risk_accepted` «Rischio accettato» · `withdrawn` «Ritirata» (`awaiting_decision`, `not_pertinent` riservati alle tappe successive) |
| `kind` dell'azione | `corrective` «Correttiva» · `preventive` «Preventiva» · `detective` «Di rilevazione» · `improvement` «Di miglioramento» (`remediation`, `condition`, `board` riservati) |
| `addresses` | `cause` · `detection_gap` · `other` |
| esiti di verifica | `effective` «Ha funzionato» · `not_done` «Non è finita» · `cause_not_found` «Non ha funzionato: la causa non era quella» · `recurrent` «Il problema si è ripresentato» |
| regime della comunicazione | `aia_art73` «AI Act art. 73 – autorità di vigilanza (fornitore)» · `aia_art26_5` «AI Act art. 26(5) – fornitore e autorità (utilizzatore)» · `gdpr_art33` «GDPR art. 33 – Garante privacy» · `gdpr_art34` «GDPR art. 34 – persone interessate» |
| stato della comunicazione | `to_assess` «Da valutare» · `due` «Da inviare» · `submitted` «Inviata» · `not_required` «Non dovuta» · `excluded_by_profile` «Esclusa dal profilo dell'impiego» · `not_in_force` «Non ancora in vigore» |
| `governanceMode` del tenant | `light` · `enterprise` (nuovo in `GET /me`; Alfa `enterprise`, Beta `light`) |

### AC.2 Incidenti

**`GET /incidents?status=open|closed|doubtful|all&systemId=&mine=true&severity=s1|s2|s3|s4&limit=1..100&before=<cursore>`** → `{ items: IncidentSummary[], nextBefore: string | null }`. Default `status=open` (tutto tranne `closed` e `not_an_incident`); `doubtful` = i «non è un incidente». `mine=true` = sono segnalante, classificatore, responsabile dell'incidente, responsabile di un'azione dell'incidente o assegnatario di una sua attività aperta. Ordine: gravità (S1 prima, non classificati in testa), poi scadenza più vicina.
`IncidentSummary` = `{ id, code, title, systemId, systemCode, systemName, status, statusLabel, severity, severityLabel, family, familyLabel, detectedAt, containedAt, closedAt, durations, escalationLevel, nextStep: { label, actorName, dueAt, overdue }, myRole }` con `durations = { detectionMinutes, containmentMinutes, closureMinutes, openMinutes }` (ciascuno `null` se non calcolabile: rilevazione = `detectedAt − firstEffectAt`; contenimento = `containedAt − detectedAt`; chiusura = `closedAt − (firstEffectAt ?? detectedAt)`; `openMinutes` = da `detectedAt` a ora per gli aperti) e `myRole` ∈ `reporter | classifier | manager | action_owner | assignee | system_owner | null`.

Chi vede che cosa (sul server): CAIO, Compliance, Security, Auditor vedono tutto; `system_owner` vede per intero gli incidenti dei propri impieghi e la sintesi degli altri; `procurement` e `hr` vedono la sintesi e il dettaglio solo se coinvolti; `board` vede solo gli S1/S2 (sintesi). Il dettaglio di un incidente non visibile → **404** (come inesistente).

**`POST /incidents`** `{ systemId, title (1–200), whatHappened (10–5000), detectedAt, detectedBy, urgencyHint, firstEffectAt?, firstEffectEstimated?, becameAwareAt? }` → **201** `{ incident: IncidentDetail, workflowId }`. Tutti i ruoli possono segnalare. Ordine obbligatorio `firstEffectAt ≤ detectedAt ≤ becameAwareAt ≤ adesso` (default `becameAwareAt = detectedAt`), nessun istante futuro → 400 `VALIDATION_ERROR` con `details.field`. `systemId` inesistente o di un altro tenant → 400 `VALIDATION_ERROR` (`details.field = "systemId"`). Nasce l'attività di classificazione (`category: "incident_triage"`) assegnata a Security, Compliance o CAIO **diversi dal responsabile dell'impiego**, con scadenza dalla politica: 2 h se `urgencyHint = yes`, 8 h se `unknown`, 1 giorno lavorativo se `no` (dalla segnalazione).

**`GET /incidents/:id`** → `IncidentDetail`:
```
{ id, code, title, whatHappened, status, statusLabel, family, familyLabel, detectedBy, detectedByLabel, urgencyHint,
  system: { id, code, name, ownerId, ownerName, lifecycleStatus, aiActCategory },
  severity: { value, label, dims: { harmLevel, extent, reversibility } | null, explanation, atTriage, atTriageLabel },
  legal: { seriousIncidentCandidate, personalDataBreach, breachHighRisk, art26_5: { relevant, inForce, inForceFrom, risk } },
  times: { firstEffectAt, firstEffectEstimated, detectedAt, becameAwareAt, reportedAt, triagedAt, containedAt, closedAt,
           triageDueAt, containmentDueAt, closureDueAt, containedLate },
  durations: { detectionMinutes, containmentMinutes, closureMinutes, openMinutes },
  people: { reporterName | null, classifierId, classifierName, incidentManagerId, incidentManagerName },
  escalationLevel, policyVersion, vendorInvolved,
  containments: Containment[],
  minContainmentLevel, minContainmentLevelLabel,
  obligationsSummary: { toAssess, due, overdue, nextDeadlineAt },
  rca: { status, version, authorName } | null,
  actionsSummary: { total, open, declaredDone, closed, other },
  related: [{ id, code, title, status }],          // possibili duplicati: stesso impiego e famiglia, aperti entro 7 giorni
  closureOverdue: { reason, expectedDate, at } | null,
  workflow: { id, version, currentStep, totalSteps, stepKey, stepLabel, status, steps: [{ n, key, label, state }] },
  nextStep: { heading, sentence, detail | null, primaryAction: { kind, label, taskId | null } | null },
  allowedActions: string[],
  readOnly: boolean }
```
- `people.reporterName` è valorizzato **solo** per CAIO, Compliance e responsabile dell'incidente; per gli altri è `null` (riservatezza del segnalante).
- `steps[].state` ∈ `done | current | blocked | todo` come in `/systems/:id/workflow`.
- `nextStep` è calcolato dal server **per l'utente che guarda** (frasi di `01` §7.3). `primaryAction.kind` ∈ `triage | choose_containment | suspend_and_inform | confirm_containment | mark_contained | ratify_containment | assess_obligations | complete_obligations | write_rca | validate_rca | create_actions | complete_actions | declare_action | verify_action | close_incident | explain_closure_overdue | open_task`; con `taskId` quando serve aprire un'attività (`POST /tasks/:id/decision` o `/complete`).
- `allowedActions` (per l'utente): sottoinsieme di `triage, not_an_incident, revise_severity, add_containment, confirm_containment, lift_containment, mark_contained, edit_rca, submit_rca, create_action, explain_closure_overdue`.
- `readOnly = true` se il presidio è spento o l'incidente è chiuso.

`Containment` = `{ id, level, levelLabel, description, proportionalityRationale, appliedAt, decidedById, decidedByName, urgent, ratifiedByName, ratifiedAt, ratifyBy, preservationConfirmed, confirmedByName, confirmedAt, liftedAt, liftMode, liftRationale, active }` (`ratifyBy` = scadenza della ratifica, 24 h dall'applicazione, per le misure urgenti).

**`POST /incidents/:id/triage`** `{ family, harmLevel (1–4), extent (1–4), reversibility (1–4), seriousIncidentCandidate, personalDataBreach, breachHighRisk?, art26_5Risk?, incidentManagerId, vendorInvolved?, firstEffectAt?, firstEffectEstimated?, rationale }` → **200** `{ incident: IncidentDetail, obligations: Obligation[] }`.
- Ruoli `security`, `compliance`, `caio`; altrimenti 403 `FORBIDDEN`. **Chi agisce non può essere il responsabile dell'impiego** → 403 `SEGREGATION_OF_DUTIES` (evento `security.segregation_denied`).
- Gravità **calcolata dal server** (mai inviata dal client: `severity` nel corpo → 400): grado = danno; +1 (max 4) se estensione ≥ 3 o rimediabilità ≥ 3; S = 5 − grado; incidente grave `yes`/`to_assess` o `art26_5Risk = yes` → S1; violazione di dati `yes` → almeno S2. `severity.explanation` lo dice in parole.
- `breachHighRisk` obbligatorio se `personalDataBreach = yes`, vietato altrimenti; `art26_5Risk` obbligatorio se `legal.art26_5.relevant` e in vigore, vietato altrimenti (400 `VALIDATION_ERROR`). `incidentManagerId` deve essere un utente attivo del tenant (altrimenti 400).
- Stato diverso da `triage` → 409 `INCIDENT_STATE_CHANGED`. Imposta termini (`containmentDueAt` dalla rilevazione, `closureDueAt` dalla rilevazione, dalla gravità **al triage**: non si spostano se la gravità scende), crea le comunicazioni (AC.4) nella stessa transazione e porta l'incidente al contenimento.

**`POST /incidents/:id/severity-revisions`** `{ harmLevel, extent, reversibility, seriousIncidentCandidate?, personalDataBreach?, rationale }` → **200** `{ revision, incident }` se la gravità sale o resta; **202** `{ revision: { …, status: "pending_authorisation" }, taskId }` se scende (decisione `category: "severity_downgrade"` al CAIO; se chi chiede è il CAIO, a Compliance). I termini restano quelli della gravità al triage. Ruoli: classificatore, responsabile dell'incidente, CAIO, Compliance, Security.

**`POST /incidents/:id/not-an-incident`** `{ rationale }` → **202** `{ taskId }`. Solo in `triage`, solo chi può classificare (non il responsabile dell'impiego). Nasce una decisione `category: "incident_not_incident"` per Compliance o CAIO diversi dal proponente: `approve` = «Confermo: non è un incidente» (stato `not_an_incident`, percorso annullato, compare tra i casi dubbi), `reject` = «È un incidente: prosegui».

**`POST /incidents/:id/containments`** `{ level, description (10–2000), proportionalityRationale (10–2000), appliedAt, urgent?, preservationConfirmed? }` → **201** `{ containment, incident }`.
- Chi: il responsabile dell'incidente, Security o CAIO. `c3`–`c5`: solo CAIO, oppure gli altri con `urgent: true` (ratifica del CAIO entro 24 h: nasce la decisione `category: "containment_ratification"`); senza → 403 `FORBIDDEN`.
- `none` con gravità diversa da S4 → 400. Con `art26_5Risk = yes` è ammesso **solo `c4`** → 409 `ART26_5_SUSPENSION_REQUIRED`. `c5` (o qualsiasi misura) senza `preservationConfirmed: true` quando AIA-73 si applica e c'è un possibile incidente grave → 409 `PRESERVATION_REQUIRED`.
- Effetti sull'impiego: `c4` → `lifecycleStatus = suspended`; `c2` → `scopeRestriction` = descrizione (evento sull'impiego).
- Per S1/S2 nasce la decisione `category: "containment_confirmation"` per CAIO o Security diversi da chi ha disposto la misura.
- Stato diverso da `containing`/`contained`/`analysis`/`actions` → 409 `INCIDENT_STATE_CHANGED`.

**`POST /incidents/:id/containments/:cid/confirm`** `{ rationale }` → **200** `{ containment, incident }`. Chi ha disposto la misura → 403 `SEGREGATION_OF_DUTIES`; già confermata → 409 `CONTAINMENT_STATE_CHANGED`. Ruoli CAIO, Security (e l'assegnatario dell'attività di conferma).
**`POST /incidents/:id/containments/:cid/lift`** `{ mode: "lifted" | "made_permanent", rationale, acceptRisk? }` → **200**. Prima della validazione dell'analisi → 409 `RCA_NOT_VALIDATED`, salvo CAIO con `acceptRisk: true`. Revocare un `c4` riporta l'impiego allo stato precedente (evento `system.reactivated`).
**`POST /incidents/:id/contained`** `{ containedAt, rationale }` → **200** `{ incident }`. Il responsabile dell'incidente, Security o CAIO. Senza una misura attiva di livello almeno minimo per la gravità → 409 `GATE_NOT_SATISFIED`. `containedAt` futuro o precedente alla rilevazione → 400. Se le condizioni del passo sono soddisfatte il percorso avanza da solo.
**`POST /incidents/:id/closure-overdue`** `{ reason (10–2000), expectedDate }` → **200**. Solo il responsabile dell'incidente o il CAIO, solo a termine di chiusura superato (altrimenti 409 `INCIDENT_STATE_CHANGED`). L'incidente **non** si chiude d'ufficio.
**`GET /incidents/:id/timeline`** → `{ items: [{ occurredAt, actorName, action, summary }] }` in ordine cronologico (eventi del registro dell'incidente, delle sue misure, analisi, comunicazioni e azioni). Mai il testo del racconto o dell'analisi.

### AC.3 Analisi delle cause

**`GET /incidents/:id/rca`** → `{ status, version, causeText, rootCauses: [{ id, text, canAct }], detectionText, detectionGaps: [{ id, text }], lateContainmentCause, lateContainmentRequired, vendorInvolved, vendorNote, authorId, authorName, submittedAt, validatedAt, validatedByName, returnReason, returnReasonLabel, returnRationale, missing: string[], genericWarnings: string[], versions: [{ version, submittedAt, status }], canEdit }`. Prima della prima scrittura: `status: "draft"`, testi vuoti. `missing` ⊆ `causeText, rootCauses, detectionText, detectionGaps, lateContainmentCause` (che cosa manca per inviare); `genericWarnings` = avvisi non bloccanti (es. «"Errore umano" è raramente una causa su cui agire: che cosa ha reso possibile l'errore?»).
**`PUT /incidents/:id/rca`** `{ causeText, rootCauses: [{ id?, text, canAct }], detectionText, detectionGaps: [{ id?, text }], lateContainmentCause?, vendorInvolved?, vendorNote? }` → **200** (stessa forma del GET). Testi fino a 5.000 caratteri (bozza: anche incompleta). Gli `id` delle voci sono generati dal server se assenti e restano stabili. Solo l'autore (il responsabile dell'incidente o Security; la prima scrittura fissa l'autore) e solo in `draft`/`returned` → altrimenti 409 `RCA_LOCKED`; incidente non in `analysis` → 409 `INCIDENT_STATE_CHANGED`.
**`POST /incidents/:id/rca/submit`** `{}` → **200**. Manca qualcosa → 409 `RCA_INCOMPLETE` con `details.missing` (es. `["detectionText","detectionGaps"]`) e messaggio «Manca la seconda parte: perché i controlli non l'hanno rilevato prima». Regole: ciascun testo ≥ 80 caratteri; ≥ 1 causa con `canAct = true`; ≥ 1 lacuna; `lateContainmentCause` se il contenimento è arrivato oltre il termine. Crea la versione e chiude l'attività «Scrivere l'analisi».
**Validazione**: `POST /tasks/:taskId/decision` sull'attività `category: "rca"` (passo «Analisi delle cause», assegnata a Compliance o CAIO **diversi** dall'autore, dal responsabile dell'incidente e dal responsabile dell'impiego). `approve` («Valida l'analisi») con analisi incompleta o non inviata → 409 `GATE_NOT_SATISFIED` con `rca_cause`, `rca_detection`, `rca_submitted` in `details.unmet`; l'autore o il responsabile dell'impiego → 403 `SEGREGATION_OF_DUTIES`. `request_integration` («Rimanda all'autore») richiede **`reasonCode`** (400 senza): l'analisi torna `returned` e l'autore riceve una nuova attività.

### AC.4 Comunicazioni dovute (`Obligation`)

Create **al triage, nella stessa transazione**, leggendo gli obblighi dell'impiego (`system_requirements`: AIA-73, AIA-26-5, GDPR-33-34) e le risposte del triage; mai ricalcolate in silenzio (ogni aggiornamento è un evento). Sempre presenti i quattro regimi, ciascuno con il suo stato e la spiegazione generata (`explanation`): per esempio «AI Act art. 73: Alfa non è fornitore di questo sistema», «AI Act art. 26(5): per i sistemi dell'Allegato III si applica dal 2 dicembre 2027», «GDPR art. 33: il triage ha escluso una violazione di dati personali — P. Greco, 24/11 10:10». Termini: art. 73 15 giorni dalla conoscenza (`legal`); art. 26(5) 24 h (`internal`, dalla politica); art. 33 72 h dalla conoscenza (`legal`); art. 34 72 h (`internal`). Un obbligo «da determinare» sull'impiego dà `to_assess` con «manca un fatto dell'impiego: …».

`Obligation` = `{ id, incidentId, regime, regimeLabel, requirementCode, applicability, assessment, status, statusLabel, explanation, clockStartAt, deadlineAt, deadlineKind, remainingMinutes, overdue, recipientSuggestion, recipient, ownerId, ownerName, submittedAt, channel, reference, factsEstablished, factsProbable, unknowns, notRequiredRationale, approvedByName, pendingExclusion: { taskId, proposedByName } | null, allowedActions }` con `applicability` ∈ `applies | excluded_by_profile | not_in_force`, `assessment` ∈ `to_assess | required | not_required`, `deadlineKind` ∈ `legal | internal | null`, `allowedActions` ⊆ `assess, submit, exclude`.

- **`GET /incidents/:id/obligations`** → `{ items: Obligation[], notice }` (`notice` = «I destinatari sono proposti: confermali. Le autorità competenti per settore sono da verificare con un legale.»). Ordine: da fare per scadenza, poi le altre.
- **`PATCH /notification-obligations/:id`** `{ assessment: "required" | "not_required", ownerId?, recipient?, rationale }` → **200** `{ obligation }`; con `not_required` → **202** `{ obligation, approvalTaskId }` (decisione `category: "obligation_exclusion"` per Compliance — o CAIO — **diversa** dal proponente; `approve` → `not_required`, `reject` → resta da valutare). `required` richiede `ownerId` (utente attivo). Ruoli: CAIO, Compliance; Security solo per i regimi AI Act. Esclusa dal profilo o non in vigore → 409 `OBLIGATION_STATE_CHANGED`.
- **`POST /notification-obligations/:id/submit`** `{ submittedAt, recipient, channel, reference?, factsEstablished (10–5000), factsProbable?, unknowns? }` → **200** `{ obligation }`. `submittedAt` futuro o precedente a `clockStartAt` → 400. Stessi ruoli di PATCH.

### AC.5 Registro unico delle azioni

`ActionSummary` = `{ id, code, title, kind, kindLabel, originType, originId, originLabel, systemId, systemName, ownerId, ownerName, verifierId, verifierName, dueDate, originalDueDate, overdue, status, statusLabel, postponements, nextStep: { label, actorName } }` (`code` = `AZ-2026-0001`, progressivo per tenant; `originLabel` = «da incidente INC-2026-001»).

- **`GET /actions?filter=mine|to_verify|overdue|all&origin=incident|other&systemId=&status=&limit=1..100&before=<cursore>`** → `{ items: ActionSummary[], nextBefore }`. `mine` = sono responsabile; `to_verify` = dichiarate eseguite di cui sono il verificatore indicato, o che posso verificare (non escluso); `overdue` = aperte oltre la scadenza. Le azioni restano leggibili anche con il presidio d'origine spento. Visibilità: chi vede l'origine vede le sue azioni; ognuno vede quelle di cui è responsabile o verificatore.
- **`POST /actions`** `{ originType: "incident" | "other", originId?, kind, addresses?, addressesRef?, title (5–200), description?, ownerId, dueDate, closureCriterion (10–2000), expectedEvidence (5–500), verifierId? }` → **201** `{ action: ActionDetail }`. Con origine incidente: chi crea è il responsabile dell'incidente o il CAIO (altrimenti 403); incidente non in `actions` (o `analysis` con analisi validata) → 409 `ORIGIN_CLOSED`; `addresses` obbligatorio (`cause` o `detection_gap`) con `addressesRef` = id di una causa o lacuna dell'analisi validata (altrimenti 400). `ownerId`/`verifierId` di un utente non attivo o di un altro tenant, `dueDate` nel passato → 400. `verifierId` uguale a `ownerId` → 403 `SEGREGATION_OF_DUTIES`. `originType: "other"` solo CAIO/Compliance. `isLegalBreach` dedotto dal server (vero se l'incidente ha una comunicazione di un regime di legge applicabile o un requisito AI Act/GDPR collegato).
- **`GET /actions/:id`** → `ActionDetail` = `ActionSummary` + `{ description, addresses, addressesRef, addressesText, closureCriterion, expectedEvidence, closureCriterionLocked: true, isLegalBreach, observationDays, declaredDoneAt, declaredDoneByName, doneNote, availableFrom, verifiedAt, verifiedByName, verificationOutcome, verificationOutcomeLabel, verificationRationale, riskAcceptedByName, riskAcceptedUntil, recurrenceOfId, proofs: [{ documentId, filename, sha256, mimeType, sizeBytes, uploadedByName, uploadedAt, note }], postponementsHistory: [{ fromDate, toDate, rationale, requestedByName, approvedByName, approvedAt, status }], pendingPostponement: { taskId, toDate } | null, history: [{ occurredAt, actorName, action, summary }], allowedActions, proposedVerifier: { id, name } | null, nextStep: { heading, sentence, primaryAction: { kind, label, taskId | null } | null } }` con `allowedActions` ⊆ `attach_proof, declare_done, verify, postpone, accept_risk, edit` e `availableFrom` = primo istante in cui si può verificare (fine del periodo di osservazione).
- **`PATCH /actions/:id`** `{ title?, description?, ownerId?, verifierId?, rationale }` → **200**. `closureCriterion`, `dueDate`, `originType`, `originId`, `originalDueDate` nel corpo → 409 `CLOSURE_CRITERION_LOCKED` (per la scadenza si usa `postpone`). Il titolo si corregge solo prima della prima prova. Solo il responsabile dell'origine o il CAIO.
- **`POST /actions/:id/proofs`** multipart (campo `file`, facoltativo `note`) → **201** `{ documentId, sha256, filename }`. Stesse regole dei file delle evidenze (tipi riconosciuti dal contenuto, 25 MB, nome generato dal server, SHA-256 dal server: 415/413/400). Solo il responsabile dell'azione o il CAIO, solo in `open`. **`GET /actions/:id/proofs/:documentId/file`** → download (`Content-Disposition: attachment`).
- **`POST /actions/:id/declare-done`** `{ rationale, verifierId? }` → **200** `{ action }`. Senza prove → 409 `PROOF_REQUIRED`; senza verificatore (né indicato prima né nel corpo) → 400; verificatore = responsabile o escluso dall'origine → 403 `SEGREGATION_OF_DUTIES`. Solo il responsabile.
- **`POST /actions/:id/verify`** `{ outcome, rationale, newDueDate? }` → **200** `{ action, newActionId? }`. Chi verifica non è il responsabile dell'azione né il responsabile dell'incidente d'origine → 403 `SEGREGATION_OF_DUTIES`; ruoli CAIO, Compliance, Security, Auditor (o il verificatore indicato). Prima della fine del periodo di osservazione (dalla politica per la gravità: S1/S2 30 giorni, S3 14, S4 0) un esito `effective` → 409 `OBSERVATION_PERIOD_RUNNING` con `details.availableFrom`. `not_done` richiede `newDueDate` (torna `open`); `cause_not_found` torna `open` e riporta l'incidente all'analisi delle cause con escalation +1; `recurrent` chiude la vecchia e crea una nuova azione collegata (`recurrenceOfId`), escalation al CAIO. Stato diverso da `declared_done` → 409 `ACTION_STATE_CHANGED`.
- **`POST /actions/:id/postpone`** `{ newDueDate, rationale }` → **202** `{ approvalTaskId }` (decisione `category: "action_postponement"` per chi ha titolo sull'origine, diverso dal responsabile: `approve` applica il rinvio, `reject` lo respinge). Al **terzo** rinvio → 409 `POSTPONEMENT_LIMIT_REACHED` con `details.reviewTaskId`: l'azione passa `under_review` e nasce la decisione `category: "action_review"` per il CAIO (diverso dal responsabile). Un rinvio già in attesa → 409 `ACTION_STATE_CHANGED`. Solo il responsabile.
- **`POST /actions/:id/accept-risk`** `{ rationale, until }` → **200**. Solo CAIO; `until` ≤ 12 mesi; azione collegata a un obbligo di legge → 409 `LEGAL_BREACH_NOT_ACCEPTABLE`.

### AC.6 Decisioni nuove e campi additivi di `POST /tasks/:id/decision`

Corpo: oltre a `{ action, rationale, conditions? }` i campi **facoltativi** `reasonCode` (valori di AC.1; **obbligatorio** con `request_integration` sulle attività `category: "rca"`, vietato altrove), `outcome` ∈ `reformulate | resource | withdraw` (**obbligatorio** con `approve` sulle attività `action_review`, vietato altrove) e, per il riesame, `newDueDate` (con `resource`), `newTitle` + `newClosureCriterion` + `newExpectedEvidence?` (con `reformulate`). Valori fuori posto → 400.

| `category` | Chi | Azioni (etichette in `actionLabels`) | Effetto |
|---|---|---|---|
| `incident_triage` | Security/Compliance/CAIO ≠ responsabile dell'impiego | attività operativa: si chiude con `POST /incidents/:id/triage` | — |
| `incident_containment` | responsabile dell'incidente | operativa: si chiude con `POST /incidents/:id/contained` | — |
| `incident_obligations` | Compliance o CAIO | operativa: `POST /tasks/:id/complete` (gate: comunicazioni risolte, escalation fatta) | — |
| `rca_write` | autore dell'analisi | operativa: si chiude con `POST /incidents/:id/rca/submit` | — |
| `rca` | Compliance/CAIO ≠ autore, ≠ responsabile dell'incidente e dell'impiego | `approve` «Valida l'analisi», `request_integration` «Rimanda all'autore» | AC.3 |
| `incident_actions` | responsabile dell'incidente | operativa: `POST /tasks/:id/complete` (gate: ogni causa e lacuna coperta, azioni dichiarate eseguite, per S1/S2 valutazione del rischio aggiornata) | — |
| `incident_closure` | enterprise: Auditor/Compliance; light: Compliance/Auditor/CAIO; sempre ≠ responsabile dell'incidente, ≠ responsabili delle azioni, ≠ responsabile dell'impiego | `approve` «Chiudi l'incidente», `request_integration` «Rimanda alle azioni» | chiusura con `closedAt` dal server |
| `incident_not_incident` | Compliance/CAIO ≠ proponente | `approve` «Confermo: non è un incidente», `reject` «È un incidente: prosegui» | AC.2 |
| `severity_downgrade` | CAIO (o Compliance se chiede il CAIO) ≠ richiedente | `approve` «Autorizza la gravità più bassa», `reject` «Mantieni la gravità» | i termini non cambiano |
| `containment_confirmation` | CAIO/Security ≠ chi ha disposto | `approve` «Confermo: il danno è sotto controllo», `request_integration` «Serve una misura diversa» | come `/confirm` |
| `containment_ratification` | CAIO ≠ chi ha disposto | `approve` «Ratifica», `restrict_scope` «Sostituisci con una misura più leggera», `reject` «Revoca» | `reject` revoca la misura |
| `obligation_exclusion` | Compliance/CAIO ≠ proponente | `approve` «Confermo: non è dovuta», `reject` «È dovuta» | AC.4 |
| `action_postponement` | titolare dell'origine ≠ responsabile | `approve` «Concedi il rinvio», `reject` «Respingi il rinvio» | AC.5 |
| `action_review` | CAIO ≠ responsabile | `approve` con `outcome` | `reformulate` = nuova azione collegata, vecchia `withdrawn`; `resource` = nuova scadenza (il contatore non si azzera); `withdraw` = `withdrawn` |
| `incident_policy` | CAIO/Compliance ≠ proponente (allentamenti in enterprise: board) | `approve` «Approva la politica», `reject` «Respingi» | AC.7 |
| `incident_closure_overdue` | responsabile dell'incidente | operativa: si chiude con `POST /incidents/:id/closure-overdue` | — |

Tutte appartengono al presidio `incidents` (le attività delle azioni prendono il presidio dell'origine; per `other`, `registry`). Ogni decisione respinta per segregazione → 403 `SEGREGATION_OF_DUTIES` ed evento `security.segregation_denied`.

`GET /tasks` e `GET /tasks/:id`: campi **additivi** `dueAt` (istante, per i termini in ore; `null` se il termine è solo una data), `incidentId`, `actionId`, `obligationId` (o `null`); in `GET /tasks/:id` anche `actionLabels` (`{ approve?: string, request_integration?: string, reject?: string, restrict_scope?: string }`, etichette dei pulsanti), `reasonCodes` (`[{ code, label }]` quando `reasonCode` è richiesto, altrimenti `[]`), `outcomes` (`[{ code, label }]` per `action_review`, altrimenti `[]`) e `escalationLevel` (0–3). `dueDate` resta valorizzata (giorno della scadenza).

### AC.7 Politica incidenti (`/settings/policies/incident`)

`PolicyContent` = `{ triage: { yesHours, unknownHours, noBusinessDays }, containment: { s1: Due|null, s2, s3, s4 }, minContainmentLevel: { s1, s2, s3, s4 }, closureDays: { s1, s2, s3, s4 }, containmentSecondPerson: { s1, s2, s3, s4 }, observationDays: { s1, s2, s3, s4 }, autoEscalationAtHalfClosure: { s1, s2, s3, s4 }, art26_5InternalHours, art34InternalHours, obligationsStepHours }` con `Due = { hours? , businessDays? }`. Valori predefiniti (`01` §2.1): triage 2 h / 8 h / 1 g. lav.; contenimento S1 8 h, S2 24 h, S3 5 gg lav., S4 `null`; livello minimo `c2`/`c1`/`c0`/`none`; chiusura 30/45/60/90 giorni; seconda persona sì/sì/no/no; osservazione 30/30/14/0; innalzamento a metà termine sì/sì/sì/no; 24 h; 72 h; 24 h.

- **`GET /settings/policies/incident`** → `{ active: { version, content, approvedByName, approvedAt, effectiveFrom } | null, default: PolicyContent, inUse: PolicyContent, inUseSource: "approved" | "default", notice, pending: { version, content, proposedByName, proposedAt, taskId, isLoosening, loosenings: string[] } | null, table: [{ row, s1, s2, s3, s4 }] }`. `notice` = «Politica in uso: valori predefiniti, non ancora approvati» oppure «Versione 2, approvata da L. Conti il …». `table` = la tabella del §2 in parole, pronta da mostrare. Tutti i ruoli possono leggere.
- **`POST /settings/policies/incident/proposals`** `{ content: PolicyContent, rationale }` → **202** `{ taskId, isLoosening, loosenings }`. Ruoli CAIO e Compliance. Una proposta già in attesa → 409 `POLICY_PROPOSAL_PENDING`. Approva una persona diversa (`category: "incident_policy"`); un allentamento (termini più lunghi, livelli minimi più bassi, seconda persona tolta, osservazione più corta) in enterprise lo approva il board. Gli incidenti già aperti conservano la versione con cui sono nati (`policyVersion`).

### AC.8 Notifiche in app (le e-mail arriveranno con il binario T)

- **`GET /notifications?unread=true|false&limit=1..100&before=<cursore>`** → `{ items: [{ id, event, title, body, urgent, link: { kind: "incident" | "action" | "task", id } | null, createdAt, readAt }], unreadCount, nextBefore }`. Solo le proprie. Testi senza dati sensibili (nessun testo del racconto, dell'analisi o del segnalante).
- **`POST /notifications/:id/read`** `{}` → **200** `{ id, readAt }`; **`POST /notifications/read-all`** `{}` → **200** `{ updated }`.
- Eventi: `incident.reported`, `incident.triaged`, `incident.escalated`, `incident.board_information`, `incident.closed`, `task.assigned`, `task.reminder`, `task.overdue`, `task.escalated`, `incident.auto_escalated`, `obligation.deadline_warning`, `action.assigned`, `action.declared_done`, `action.verified`.

### AC.9 Orologio delle scadenze

Un job (ogni 5 minuti nel processo del server, con lock per tenant; oppure `npm run jobs:deadlines`) applica a ogni tenant, con l'isolamento per tenant: promemoria e ritardi delle attività (regola `default`: −3 gg lav., alla scadenza, +5 gg lav. escalation al CAIO livello 1, +15 gg lav. livello 2; regola `hourly`: 50% e 80% del termine, alla scadenza ritardo ed escalation immediata al CAIO), innalzamento a metà del termine di chiusura senza causa nota (`escalationLevel + 1`, evento `incident.auto_escalated`), attività «Indica il motivo e la nuova data prevista» a termine di chiusura superato, avvisi al 50% e 80% dei termini delle comunicazioni, ratifiche non arrivate entro 24 h (escalation al CAIO), accettazioni del rischio scadute (l'azione torna `open`). È idempotente: rieseguito non duplica nulla. **Frontend:** niente da chiamare; i risultati arrivano come notifiche, `escalationLevel` e attività.

### AC.10 Campi additivi su rotte esistenti

- `GET /me`: `governanceMode` (`light | enterprise`).
- `GET /dashboard`: blocco `incidents: { open, bySeverity: { s1, s2, s3, s4, unclassified }, containmentOverdue, nextDeadlineAt, times: { detectionMedianHours, containmentMedianHours, closureMedianDays, sample }, indicators: Indicator[], signals: [{ code, text, incidentIds }] } | null` (`null` se il presidio non è attivo) e `actions: { open, overdue, awaitingVerification, indicators: Indicator[] }`. `Indicator` = `{ code, label, numerator, denominator, value, unit, period, rulesVersion, note }` (I-INC-1…6, I-AZ-1…2, regole `incident-metrics-1.0.0`; esclusi i «non è un incidente»). In `decisions[]` compaiono le nuove categorie (`incident_triage` non è una decisione e non compare lì).
- `GET /systems/:id`: `incidents: { open, highestOpenSeverity, lastClosedAt, managerName } | null` (`null` se il presidio non è attivo).
- `GET /modules`: invariato; `incidents` ha la descrizione «Segnalazioni, classificazione, contenimento, comunicazioni dovute, analisi delle cause e azioni correttive».

### AC.11 Errori nuovi (409 salvo indicazione)

`INCIDENT_STATE_CHANGED`, `CONTAINMENT_STATE_CHANGED`, `ART26_5_SUSPENSION_REQUIRED`, `PRESERVATION_REQUIRED`, `RCA_NOT_VALIDATED`, `RCA_LOCKED`, `RCA_INCOMPLETE` (`details.missing`), `ORIGIN_CLOSED`, `ACTION_STATE_CHANGED`, `PROOF_REQUIRED`, `OBSERVATION_PERIOD_RUNNING` (`details.availableFrom`), `POSTPONEMENT_LIMIT_REACHED` (`details.reviewTaskId`), `LEGAL_BREACH_NOT_ACCEPTABLE`, `CLOSURE_CRITERION_LOCKED`, `OBLIGATION_STATE_CHANGED`, `POLICY_PROPOSAL_PENDING`. Riusati: `MODULE_INACTIVE`, `GATE_NOT_SATISFIED` (`details.unmet`), `SEGREGATION_OF_DUTIES` (403), `FORBIDDEN` (403), `NOT_FOUND` (404, anche per altro tenant e per incidenti non visibili), `VALIDATION_ERROR` (400, `details.field`). I messaggi dicono che cosa manca e chi deve agire.

### AC.12 Correzioni del percorso dimostrativo [CAMBIA]

1. **La classificazione non è più del responsabile del sistema.** Nel percorso `incident` (nuova versione 2) il triage va a Security/Compliance/CAIO, escluso il responsabile dell'impiego; il server lo rifiuta anche se il client ci prova (403).
2. **L'analisi delle cause non è più fatta di due caselle sì/no.** Il passo «Analisi delle cause» è una **decisione** di validazione che legge i due testi salvati e le loro liste (AC.3). L'attività dimostrativa `40000000-0000-4000-8000-000000000005` («Validare l'analisi delle cause», Franco) è ora una decisione: `POST /tasks/:id/complete` → 409 `DECISION_REQUIRED`; `approve` → 409 `GATE_NOT_SATISFIED` con `rca_detection` e `rca_submitted`.

Le istanze nate sulla versione 1 restano sulla versione 1 (nessuna nel seed). Il percorso v2 ha 7 passi: Segnalazione · Classificazione · Contenimento · Comunicazioni dovute · Analisi delle cause · Azioni correttive · Verifica di chiusura.

### AC.13 Dati dimostrativi (seed)

Alfa: **INC-2026-001 · Supporto Clienti** (S2, contenuto, fermo all'analisi delle cause; Paolo autore con la seconda metà vuota; Franco validatore), **INC-2026-002 · Selezione CV** (da classificare, segnalato da Giulia un'ora e venti prima del seed, classificazione a Paolo), **INC-2026-000 · Analisi Documenti** (chiuso a settembre, due azioni chiuse con verifica di Laura). Politica incidenti di Alfa v1 approvata (proposta da Laura, approvata da Franco). Beta: INC-2026-001 «Errore di instradamento CANARY-BETA-91d2» chiuso; politica non approvata; presidio `incidents` **spento** (leggibile in sola lettura; chi prova Beta lo attiva con `PATCH /modules/incidents`).

### Modifiche dopo la prima stesura

1. **[CAMBIA] Letture a presidio spento.** Le letture degli incidenti (`GET /incidents`, `/incidents/:id`, `/rca`, `/obligations`, `/timeline`) funzionano anche con il presidio `incidents` spento, in sola lettura (`readOnly: true`); solo le scritture rispondono 409 `MODULE_INACTIVE` (regola 2 di `01` §A.1: le istanze aperte restano visibili). Le attività già aperte passano al registro come per gli altri presidi (T-92).
2. **[NUOVO] errore `COMPLETE_FROM_OBJECT` (409)** su `POST /tasks/:id/complete` per le attività che si chiudono dall'oggetto: `rca_write` (si chiude inviando l'analisi), `action_todo` (dichiarando eseguita l'azione), `action_verification` (verificando), `incident_closure_overdue` (indicando motivo e data). Per queste `allowedActions` è `[]`.
3. **[NUOVO] categorie delle attività promemoria delle azioni**: `action_todo` (al responsabile, `actionId` valorizzato) e `action_verification` (al verificatore).
4. **[NUOVO]** `nextStep.primaryAction.actionId` (facoltativo) per `declare_action` e `verify_action`; nella pagina azione `primaryAction.kind` può essere anche `decide_review`.
5. **[NUOVO]** nel blocco `incidents` della dashboard `doubtfulCases` (numero dei «non è un incidente»). Gli indicatori hanno `period` = «anno AAAA fino a oggi».
6. **[PRECISAZIONE]** il board vede solo incidenti S1/S2: un incidente non ancora classificato o di gravità inferiore gli risponde 404. `procurement` e `hr` non coinvolti ricevono 404 sul dettaglio.
7. **[PRECISAZIONE] dashboard di Franco nel seed:** le decisioni diventano **quattro** (si aggiunge «Validare l'analisi delle cause dell'incidente su Supporto Clienti», ora decisione) e il workflow dell'incidente ha `state: "awaiting_you"`.
8. **[PRECISAZIONE] codici dei dati dimostrativi:** le due azioni storiche di INC-2026-000 sono AZ-2026-0001 e AZ-2026-0002, quindi le azioni create nella demo di Supporto Clienti partono da AZ-2026-0003. Con l'aggiornamento di un database esistente (`npm run db:seed:mvp2`) l'attività di validazione di INC-2026-001 ha un identificativo nuovo: `40000000-…-000000000005` resta l'attività della vecchia istanza v1, annullata con un evento.
9. **[PRECISAZIONE]** `PATCH /actions/:id` richiede `rationale` (10–5.000 caratteri).
10. **[NUOVO] Chi agisce e entro quando, dal server.** In `GET /incidents/:id`, `nextStep` ha anche `actorId`, `actorName`, `dueAt`, `overdue`, `remainingMinutes` (chi deve agire ora sul passo corrente, anche se non sei tu). In `GET /incidents` `nextStep` ha anche `actorId`, `taskId`, `remainingMinutes`.
11. **[NUOVO] `myTurn: boolean`** in `IncidentSummary` e in `GET /incidents/:id`: `true` se hai un'attività aperta dell'incidente assegnata a te, o un'azione dell'incidente da fare (responsabile) o da verificare (verificatore indicato, dichiarata eseguita). Calcolato dal server.
12. **[NUOVO] Tipo degli eventi di scadenza.** `GET /incidents/:id/timeline`: ogni voce ha `kind` ∈ `reminder | overdue | escalation | null` e la cronologia comprende anche gli eventi delle attività dell'incidente. Nomi esatti: `reminder` = `obligation.deadline_warning`; `overdue` = `task.overdue`, `obligation.overdue`, `incident.closure_overdue`, `incident.containment_overdue`, `incident.ratification_overdue`; `escalation` = `task.escalated`, `incident.escalated`, `incident.auto_escalated`. I solleciti delle attività (`task.reminder`) sono solo notifiche (`GET /notifications`, `event`), non eventi di registro. Il livello raggiunto è in `escalationLevel` (incidente e `GET /tasks/:id`).
13. **[NUOVO] `GET /people?purpose=action_owner|action_verifier|incident_manager|obligation_owner&actionId=&incidentId=&ownerId=`** → `{ items: [{ id, name, role, roles, jobTitle, excluded, excludedReason }] }`: persone attive del **proprio** tenant, dati minimi (niente e-mail), per scegliere responsabile e verificatore. `excluded` indica chi il server rifiuterebbe: per `action_owner` auditor e board; per `action_verifier` i ruoli non abilitati (ammessi CAIO, Compliance, Security, Auditor) e, con `actionId` (o `incidentId` + `ownerId` per un'azione da creare), il responsabile dell'azione e il responsabile dell'incidente. `actionId` di un'azione non visibile → 404. Tutti i ruoli possono chiamarla. `roles` è un elenco con il solo ruolo attuale (pronto per i ruoli multipli del binario T).
14. **[CAMBIA] ruoli ammessi:** `ownerId` di un'azione con ruolo `auditor` o `board` → 400; `verifierId` con un ruolo diverso da CAIO, Compliance, Security, Auditor → 400 (`01` §5.2).

## Modifiche del 1 dicembre 2026 (decima parte) — versione 0.6.5: consultazioni registrate (T-105), segnali del campione (T-104), scadenze sulla data di riferimento

Rispetto alla 0.6.4. Nessun campo tolto o rinominato.

### AB.1 Consultazioni del racconto nel registro [NUOVO] (T-105, SEC-W28)

Il racconto può contenere dati personali: chi lo consulta senza lavorarci lascia traccia. Eventi nel registro dell'organizzazione (`GET /audit-trail`, visibile al CAIO e all'auditor), con chi, quando e quale sessione, **senza testo del racconto**:

| Evento | Quando | `after` |
|---|---|---|
| `wizard.audit_viewed` | **ogni** `GET /wizard/audit/sessions/:id` riuscita (auditor, Compliance, CAIO). Riepilogo: «Elena … ha consultato in sola lettura il racconto e l’esame del Wizard «titolo»» | `{ via: "audit", readOnly: true, storyVersions, reviews[] }` |
| `wizard.exam_viewed` | ogni `GET /wizard/sessions/:id/exam` riuscita da parte di chi **non** è l'assegnatario di un esame aperto della sessione (Compliance o CAIO che guardano un esame altrui o già deciso). Riepilogo: «… ha aperto l’esame del Wizard «titolo» senza esserne l’assegnatario» | `{ via: "exam", readOnly: false, storyVersions, reviews[] }` |

L'assegnatario che lavora al proprio esame non genera eventi di consultazione: il suo lavoro è già tracciato da `wizard.story_read` e dalla decisione. Le richieste respinte (403/404) non generano eventi. **Frontend:** niente da fare. Gli eventi compaiono nella storia dell'organizzazione e, per chi chiama, ogni apertura conta: non ricaricare l'esame più del necessario.

### AB.2 Segnali del campione [NUOVO] (T-104)

`GET /wizard/audit/reviews`: ogni voce ha `signals[] = { code, text, who }` (`who` = nome della persona a cui si riferisce, o `null`) e un parametro nuovo `flagged=true|false` (solo con / solo senza segnali). I segnali si calcolano **sul server sull'intero archivio del tenant**, non sulla pagina; con `flagged` il filtro vale prima della paginazione (`X-Total-Count` conta gli esami filtrati). Si guarda la lettura di chi ha deciso; per un esame non deciso, tutte le letture.

| `code` | Quando | Soglia (rivedibile) |
|---|---|---|
| `fast_decision` | decisione presa poco dopo l'apertura dell'esame | < 3 minuti |
| `no_quote` | esito sotto «alto rischio» confermato senza citazione (letture precedenti alla 0.6.4) | — |
| `short_quote` | citazione molto breve | < 4 parole |
| `quote_is_judgement` | la citazione sembra un giudizio («Compliance», «verificato», «approvato», «conforme», «nessun rischio», «tutto ok») e non una descrizione | elenco di parole |
| `short_note` | nota di lettura molto breve | < 25 caratteri |
| `repeated_quote` | stessa citazione usata dalla stessa persona in più esami | ≥ 2 esami |
| `repeated_note` | stessa nota scritta dalla stessa persona in più esami | ≥ 2 esami |
| `same_answers` | stessa risposta a tutte le domande guida | ≥ 2 risposte |
| `other_version` | letta una versione del racconto diversa da quella esaminata | — |

I segnali non provano nulla: dicono all'auditor che cosa guardare per primo. Le soglie sono una scelta rivedibile dal proprietario del prodotto. **Frontend:** togliere il calcolo locale (3 minuti, 4 parole, 25 caratteri) e mostrare `signals[].text`; aggiungere il filtro «solo con segnali» (`flagged=true`).

### AB.3 Scadenza delle sessioni [CAMBIA]

La scadenza delle sessioni (30 giorni senza attività, `scaduta`), e la finestra di 180 giorni per le sessioni fermate collegate seguono «adesso» secondo la data di riferimento `REFERENCE_DATE` (giorno di riferimento, ora reale), come le altre scadenze del backend; senza `REFERENCE_DATE` è l'orologio reale. Con una data di riferimento nel passato le sessioni recenti non scadono; con una data simulata più avanti si può provare la scadenza.

## Modifiche del 1 dicembre 2026 (nona parte) — versione 0.6.4: lettura del racconto verificabile (T-102, T-103) e testi

Rispetto alla 0.6.3. Le regole nuove dell'esame arrivano **negli stessi campi** (`exam.noteRule`, `exam.questions[]`, `exam.confirmEffect`, il corpo di `story-read` e l'errore `WIZARD_NOTE_TOO_GENERIC`): la schermata d'esame costruita sulla 0.6.3 le segue senza cambiare struttura.

### AA.1 Che cosa cambia per la schermata d'esame

| | Cambiamento | Che cosa deve fare l'interfaccia |
|---|---|---|
| [ROMPE] | **Scelta di progetto (T-103, SEC-W27), rivedibile dal proprietario del prodotto:** ogni esame che conferma un esito **inferiore ad «alto rischio»** (`out_of_scope`, `minimal`, `transparency_only`, `minimal|transparency_only`, `annex_iii_not_high_risk`) richiede **una citazione del racconto** (la frase da cui chi esamina ha capito di che cosa si tratta), **anche se l'esame è di routine**. Per questi esami `exam.noteRule` non è più `null` e c'è il campo nuovo `exam.quoteRequired: true`. Senza citazione `story-read` → 400 `WIZARD_NOTE_TOO_GENERIC` con `details.reason: "quote_required"`; le risposte alle domande guida non sostituiscono la citazione. Motivo: le regole non leggono il racconto (modalità senza modello), quindi un progetto descritto come innocuo esce con un esito basso e la lettura è l'unica difesa: deve lasciare traccia. | Mostrare `noteRule` e il campo della citazione **ogni volta che `noteRule` non è `null`** (non solo per `kind = "specific"`). |
| [ROMPE] | **Citazione di senso compiuto (T-102):** `quote` (o la frase tra « » / " " nella nota) deve stare nel racconto, avere almeno 3 parole e 15 caratteri e **non tagliare parole** all'inizio o alla fine. Altrimenti 400 `VALIDATION_ERROR` con `details: { field: "quote", reason }`, `reason` ∈ `too_short`, `not_in_story`, `cut_word`. | La selezione nel racconto va estesa alle parole intere (o mostrare il messaggio). |
| [ROMPE] | **Risposte alle domande guida:** almeno una frase (3 parole, 15 caratteri) per risposta. Altrimenti 400 `WIZARD_NOTE_TOO_GENERIC` con `details: { field: "answers", reason: "short_answers", shortAnswers[] }`. | Indicare sotto ogni campo la lunghezza minima. |
| [CAMBIA] | `WIZARD_NOTE_TOO_GENERIC` ha sempre `details.reason` ∈ `quote_required`, `quote_or_answers`, `short_answers` (più `missingQuestions[]`). | — |
| [CAMBIA] | Il gate `wizard_story_read` non è soddisfatto da una lettura **senza citazione** su un esito sotto «alto rischio» (letture registrate prima della 0.6.4): «la lettura deve citare la frase del racconto… Registrala di nuovo con la citazione.». | Offrire di nuovo «Ho letto il racconto». |

Tabella delle regole (`exam`):

| Esito | `kind` | `quoteRequired` | Nota di lettura valida |
|---|---|---|---|
| alto rischio senza motivo d'esame | `routine` | `false` | nota libera (≥ 10 caratteri); `noteRule: null` |
| sotto «alto rischio», nessun motivo | `routine` | `true` | citazione |
| sotto «alto rischio», con motivo (cancello, eccezione, testi su persone delicate) | `specific` | `true` | citazione (le risposte alle domande guida si possono aggiungere) |
| possibile uso vietato, `da_determinare` con motivo | `specific` | `false` | citazione **oppure** una risposta per ogni domanda guida |

### AA.2 Che cosa vede l'auditor [NUOVO] (T-102, SEC-W26)

- **Registro:** l'evento `wizard.story_read` ha in `after`: `reviews`, `storyVersion`, `storySha256` (impronta della versione letta), `examKind`, `quoteRequired`, `categories`, `quote` (la citazione accettata, anche se presa dalla nota) e `answers[] = { code, answer }`. Il testo integrale del racconto **non** entra nel registro: la citazione e l'impronta bastano a verificare la lettura confrontandola con la versione conservata nella sessione.
- `GET /wizard/audit/sessions/:id` — l'esame in **sola lettura** (stesso contenuto di `GET /wizard/sessions/:id/exam`, con il racconto e tutte le sue versioni, le letture con nota, citazione e risposte), con `readOnly: true` e `canDecide: false`. Ruoli: auditor, Compliance, CAIO. `GET /wizard/sessions/:id/exam` resta di Compliance e del CAIO (403 per l'auditor); l'auditor non registra letture né decide (403).
- `GET /wizard/audit/reviews?outcome=confirmed|decided|all&low=true|false&kind=routine|specific&limit&cursor` — campione degli esami (default `outcome=confirmed`), paginato con `X-Total-Count` / `X-Next-Cursor`, ordinato per decisione più recente. Ogni voce: `reviewId, sessionId, title, useCase, systemId, authorName, category, categoryText, belowHighRisk, examKind, quoteRequired, outcome, outcomeText, openedAt, decidedAt, decidedByName, decisionRationale, minutesToDecision, durationText, storyVersion, reads[] = { name, at, note, quote, answers[], version, sameVersion, byDecider }`. Con `low=true&kind=routine` l'auditor campiona gli esiti bassi confermati con esame di routine.

### AA.3 Testi [CAMBIA]

- `proposal.explanation.tomorrow` è un'azione rivolta alla persona, con il tempo indicativo: «Domani: rileggi la bozza già pronta della scheda del progetto e correggi ciò che non torna (circa 15 minuti). Dopo l’invio Compliance risponde entro il …». Campo nuovo `explanation.tomorrowEffortMinutes` (numero o `null`).
- Stato `confirmed`: «Ora ti resta 1 documento da preparare: **lo** trovi nella scheda del progetto.» / «Ora ti restano 3 documenti da preparare: li trovi…».
- Stato `card` con più usi: «Domanda N di circa M» usa l'avanzamento della **sessione intera** e coincide con `WizardSession.progress` (`questions + 1`, `max(estimatedQuestions, questions + 1)`).

### AA.4 «Ti ho capito» [NUOVO, facoltativo]

`useCases[].understood.gist`: una frase costruita **solo con le scelte fatte** sulle schede (chi riguarda il risultato, che cosa produce, a che cosa serve), per esempio «Da quello che mi hai detto finora: un sistema che dà un punteggio ai dipendenti per decidere compiti, turni, premi o valutazioni.». È `null` finché persone e risultato non sono indicati, con «non so», con più di due voci per scheda, o quando il risultato non riguarda persone: in quei casi una frase sola direbbe più di quanto l'utente ha detto. Non legge il racconto. **Uso:** in cima a «Quello che ho capito», se presente.

### AA.5 Errori

`WIZARD_NOTE_TOO_GENERIC` (400) con `details.reason`; `VALIDATION_ERROR` su `quote` con `details.reason`.

## Modifiche del 1 dicembre 2026 (ottava parte) — versione 0.6.3: prova del prodotto (R4-01…R4-10), banca 0.3.2, regole `wizard-rules-0.3.2`

Rispetto alla 0.6.2. Fonte: `docs/analisi/08-wizard/revisione/09-prova-del-prodotto.md`. Le sessioni nate con la banca 0.3.1 la conservano (CA-12); quelle nuove usano la 0.3.2. Legenda come sotto.

### Z.1 Che cosa rompe ciò che è stato costruito sulla 0.6.2

| | Cambiamento | Che cosa deve fare l'interfaccia |
|---|---|---|
| [ROMPE] | **Nota di lettura per gli esami «specifici» (R4-05).** Se l'esame è `kind: "specific"` (Z.4), `POST /wizard/sessions/:id/story-read` con una nota che non cita il racconto e non risponde alle domande guida → 400 `WIZARD_NOTE_TOO_GENERIC` (`details: { field, missingQuestions[] }`). Il corpo accetta `{ note, quote?, answers?: [{ code, answer }] }`. Vale se: `quote` (≥ 15 caratteri) compare nel racconto (maiuscole, spazi e virgolette non contano; altrimenti 400 `VALIDATION_ERROR`, `field: "quote"`), **oppure** la nota contiene tra « » o " " una frase del racconto di almeno 15 caratteri, **oppure** `answers` ha una risposta per **ogni** `exam.questions[].code`. Per gli esami `routine` la nota resta libera (≥ 10 caratteri). | Nel riquadro «Ho letto il racconto»: con `exam.kind = "specific"` mostrare `exam.noteRule`, un campo per ogni domanda guida (→ `answers`) e/o «cita una frase» (selezione nel racconto → `quote`). |
| [ROMPE] | **Ordine delle schede nella banca 0.3.2.** Q-PRH-01 (usi vietati) arriva **dopo** Q-PER-01 (chi riguarda il risultato) e solo se ci sono persone o dati personali; con «nessuna persona» e «nessun dato» c'è invece **Q-PRH-00**, una conferma su una riga («confermo: non serve a nessuno di questi usi» / «ho un dubbio»). «Non so» o «ho un dubbio» aprono Q-PRH-02. 30 schede. | Seguire sempre `nextCard` (nessun ordine fisso nel client). |
| [CAMBIA] | `screen.headline` nello stato `card` conta le **domande** (schede), non le righe: «Domanda 4 di circa 9». La stima si ricalcola a ogni risposta e alla divisione in più usi. | — |
| [CAMBIA] | Per un possibile uso vietato `proposal.explanation.what` = «Possibile uso vietato: decide Compliance. Meglio non avviarlo finché non decide.» (non più «Proposta da confermare…»). Per un progetto non AI: «Sembra che non sia un sistema di intelligenza artificiale: lo conferma Compliance.» | — |

### Z.2 Esiti (regole `wizard-rules-0.3.2`)

- **R4-01** — con i punti biometrici (Allegato III 1a, 1b, 1c) l'eccezione dell'art. 6(3) non si propone: alto rischio. Q-63-01 non si chiede con i punti biometrici ed è riscritta: «Il risultato del sistema decide qualcosa su queste persone, o prepara soltanto il lavoro di chi decide?». Ogni esito `annex_iii_not_high_risk` ha `examRequired = { code: "G.exception_6_3" }` e la domanda guida `E.q.exception_6_3`.
- **R4-02** — candidati, dipendenti, studenti, richiedenti o pazienti con «scrive o risponde» o «verifica»: Q-PER-03 (a che cosa serve) si chiede; se resta un esito minore, esame obbligatorio `G.texts_on_sensitive` con la domanda `E.q.texts_on_sensitive` (es. riassunto di CV) e percorso rapido escluso.
- **R4-03** — «riconosce», «caratteristiche», «emozioni», «attenzione» su persone indicate ⇒ `system.biometricInputs`, `system.specialCategories` e il fatto nuovo `system.dpiaScreeningHighRisk` veri (DPIA dovuta, non «da verificare»).
- **R4-10** — per un possibile uso vietato le domande d'esame sono `E.q.art5_check` ed `E.q.art5_exception`, il motivo `E.motive.prohibited`. Per un progetto non AI `fastTrack.reasons` = solo `F.no.not_ai`.
- Replay delle 635 conversazioni del riferimento: con la banca 0.3.1 stesse schede e righe 635/635; con la banca 0.3.2 stessa categoria 635/635, 4 esami in più (R4-02), nessun esito più basso.

### Z.3 Proposta e «Quello che ho capito» [CAMBIA]

- `proposal.explanation` = `{ what, why[], whatWouldChange[], tomorrow, tomorrowDueDate }` (R4-06). `why[]` (al massimo 3) usa le scelte dell'utente («Hai indicato che il risultato riguarda: clienti…; che produce: …») e la regola in parole semplici; `whatWouldChange[]` contiene solo domande la cui risposta cambierebbe **categoria, percorso, punti o ruoli**; `tomorrow` è una riga «Domani: …» con il primo passo (il documento che tocca all'utente, o «non avviare l'uso» per un possibile uso vietato) e la data entro cui risponde Compliance, `tomorrowDueDate` (ISO) la stessa data.
- `understood` (R4-04): niente righe «non lo sai» per aree mai chieste (dedotte e ignote); `toClarify.items[]` contiene solo i «non so» dati dall'utente e, a conversazione finita, i fatti rinviati **pertinenti** (fornitore e trasferimenti solo con dati personali e un fornitore; basi giuridiche solo con dati personali; log e dati di input solo con area sensibile e uso proprio). Ogni voce ha `askWhoText` già con la preposizione («lo chiediamo all’IT», «ad Acquisti») (R4-07).
- Stato `confirmed`: `screen.headline` = «Compliance ha confermato l’inquadramento: alto rischio. Ora ti restano 2 documenti da preparare: li trovi nella scheda del progetto.»

### Z.4 Esame [NUOVO]

`GET /wizard/sessions/:id/exam` → `useCases[].exam`:

```
{ kind: "routine" | "specific", kindText, reasons: [{ code, text }], questions: [{ code, text }], noteRule: string | null, confirmEffect: string | null }
```

- `specific` quando la proposta congelata ha un motivo d'esame (`examRequired`: cancello delle persone, eccezione 6(3), testi su persone in contesti delicati) o è un possibile uso vietato; altrimenti `routine` (es. alto rischio dichiarato onestamente). `reasons` sono i motivi (senza «modalità senza AI»), `questions` le domande guida sul caso (al massimo 4).
- `confirmEffect`: che cosa succede confermando («Confermando, l’impiego diventa «alto rischio» e i fatti dichiarati entrano nella scheda del progetto; si applicano 14 obblighi (2 da chiarire); si aprono 3 documenti del primo passo, di cui 1 da preparare a cura dell’autore.»).
- `review.storyReads[]` e `history[].storyReads[]` possono avere `quote` e `answers[]`.

### Z.5 Avanzamento [NUOVO]

- `useCases[].progress` ha in più `questions` (schede risposte) e `estimatedQuestions` (schede stimate in tutto); `answered`/`estimatedTotal` (righe) restano per compatibilità.
- `WizardSession.progress = { questions, estimatedQuestions, useCases }` per la sessione intera: le schede risposte prima della divisione in più usi contano una volta, la stima somma ciò che resta in ciascun impiego.
- `GET /wizard/sessions`: ogni voce ha `questions` e `questionsRemaining` (`answered`/`remaining` restano).
- Titolo dello stato `story`: «… Poi ti farò alcune domande brevi: di solito 8–10, fino a 15 se il progetto tocca persone in modo delicato.» (mediana 8, 90° percentile 12 nelle 635 conversazioni).

### Z.6 Errori nuovi

400 `WIZARD_NOTE_TOO_GENERIC`.

## Modifiche del 1 dicembre 2026 (settima parte) — versione 0.6.2: T-99…T-101 e richieste del frontend

Rispetto alla 0.6.1. Legenda: **[NUOVO]**, **[CAMBIA]**, **[ROMPE]** = cambia un comportamento su cui un'interfaccia costruita sulla 0.6.1 può contare.

### Y.1 Che cosa rompe ciò che è stato costruito sulla 0.6.1

| | Cambiamento | Che cosa deve fare l'interfaccia |
|---|---|---|
| [ROMPE] | **Scelta di progetto (T-101, SEC-W25), rivedibile dal proprietario del prodotto:** se la classificazione o i fatti di un impiego vengono da un esame del Wizard confermato, **abbassarli o rinviare obblighi** richiede un nuovo esame. `PATCH /systems/:id` (o la conferma di una dichiarazione) che toglie o rinvia obblighi, o abbassa la categoria, → 409 `WIZARD_REEXAM_REQUIRED` (`details: { reviewId, sessionId, systemId }`). **Alzarli resta possibile** per la via ordinaria. In X.1 (0.6.1) si diceva «si corregge dopo averlo chiuso con `PATCH`»: per gli abbassamenti non vale più. | Su questo errore offrire «Aggiorna con il Wizard» (`POST /wizard/sessions { systemId }`): la sessione di aggiornamento porta a un nuovo esame con lettura del racconto. |
| [ROMPE] | Con un esame del Wizard aperto l'impiego non si sostituisce: `POST /systems { replacesSystemId }` e la conferma `replacement_confirmation` → 409 `WIZARD_REVIEW_OPEN` (T-100). | Mostrare il messaggio. |
| [CAMBIA] | Sospendere o ritirare un impiego (decisioni di workflow, sperimentazione scaduta, sostituzione, uso vietato) **annulla** l'esame del Wizard aperto: `review.outcome: "cancelled"`, attività d'esame annullata, sessione `chiusa`, evento `wizard.review_cancelled` (T-100). | Uno stato `cancelled` nella storia dell'esame. |
| [CAMBIA] | Il segnale `prior_prohibited_stop` è **raggruppato**: al massimo due segnali, con `strength` = `project` (stesso impiego o applicativo, `severity: "warning"`) o `author` (solo stesso autore su progetti diversi, `severity: "info"`), `sessionIds[]` (e `sessionId` = il primo, per compatibilità). Nell'attività d'esame i fatti sono «Attenzione: stesso progetto fermato prima» o «Nota: altre sessioni dello stesso autore fermate». | Avviso evidente per `project`, nota discreta per `author`. |
| [CAMBIA] | `changesSincePrevious.answers[].change` ∈ `new` (scheda diventata dovuta), `removed` (non più dovuta), `extended` (solo righe progressive in più o in meno), `changed` (risposta già data cambiata). `answers_changed_beyond_return` scatta **solo** per `changed` su schede non rimandate: le schede nuove nate dalla risposta rimandata non sono più un falso positivo. | Il frontend può togliere il proprio ricalcolo e usare il segnale. |
| [CAMBIA] | `POST /wizard/sessions { systemId }` controlla il permesso sull'impiego **prima** del limite di sessioni: un impiego altrui → 403 anche con 20 sessioni aperte. | — |

### Y.2 Presidi (T-99, SEC-62)

- [CAMBIA] Ogni attività ha un campo interno `latent`, fissato **alla nascita** (non dedotto da date): latente = nata mentre il suo presidio era spento (oggi solo il report al board di Beta del seed). Allo spegnimento passano al registro tutti i workflow attivi del presidio e tutte le attività aperte **non latenti**; l'elenco «Lavori aperti» mostrato a chi conferma è calcolato con la stessa selezione.
- [CAMBIA] `PATCH /modules/:key` che non cambia lo stato (stesso valore, nessuna richiesta in attesa) risponde 200 e **non modifica nulla** (nemmeno data e autore).

### Y.3 Richieste del frontend [NUOVO]

- **Più usi:** nello stato `proposal`, con più impieghi, `screen.headline` li copre tutti («Proposta da confermare da Compliance per 2 usi: «A» alto rischio; «B» rischio minimo.») e `screen.lines[] = { useCase, title, text }` dà l'esito per impiego in una riga.
- **«Quello che ho capito» fin dall'inizio:** `matters` è valorizzato dalla prima risposta (fase, natura del sistema, ruolo, dati personali, uso esterno, usi vietati, più i fatti citati dall'esito parziale sulle risposte date finora); `understood.summary.matters` è quindi > 0 già dopo la prima scheda.
- **Impiego occupato:** `WIZARD_SESSION_LOCKED` ha `details: { sessionId, status, canClose, authorId, authorName, title, startedAt, startedAtText, lastActivityAt, expiresAt }`. **Uso:** nella scheda dell'impiego «Sessione aperta da Laura Conti dal 30 novembre 2026» con «Chiudi la sessione» (`POST /wizard/sessions/{sessionId}/close`) se `canClose` e l'utente ne ha titolo (autore, owner dell'impiego, Compliance, CAIO).

### Y.4 Errori nuovi

409 `WIZARD_REEXAM_REQUIRED`. `WIZARD_REVIEW_OPEN` vale anche per la sostituzione.

## Modifiche del 1 dicembre 2026 (sesta parte) — versione 0.6.1: Wizard, verifica di sicurezza (T-93…T-98) e richieste del frontend

Rispetto alla 0.6.0. Legenda: **[NUOVO]**, **[CAMBIA]**, **[ROMPE]** = cambia un comportamento su cui un'interfaccia costruita sulla 0.6.0 può contare.

### X.1 Che cosa rompe ciò che è stato costruito sulla 0.6.0

| | Cambiamento | Che cosa deve fare l'interfaccia |
|---|---|---|
| [ROMPE] | Dopo un rimando **con scheda** (`returned.cardId`) l'autore può rispondere solo a quella scheda e alle schede che diventano dovute; le altre → 409 `WIZARD_CARD_LOCKED` (`details.returnedCardId`). Un rimando senza scheda (`request_integration` dalle attività) lascia modificare tutto. | Nello stato `returned` mostrare solo la scheda rimandata (è già in `nextCard`, vedi X.7); niente «Correggi» sulle altre (in `GET …/cards/:cardId` arriva `editable: false`). |
| [ROMPE] | Nello stato `rimandata` `useCases[].nextCard` **non è più `null`**: contiene la scheda da rifare con `reopened: true` e le risposte correnti in `previous`, finché l'autore non la risponde di nuovo. | Usare `nextCard` come in `card`; `screen.primaryAction.key` è `answer` finché la scheda non è rifatta, poi `submit`. |
| [ROMPE] | Con un esame del Wizard aperto sull'impiego (sessione inviata o in esame), categoria, ruolo e fatti **non** si cambiano per altre vie: `PATCH /systems/:id` con campi dichiarativi o di classificazione, conferma di una dichiarazione, decisioni che confermano la classificazione (onboarding, riesame) → 409 `WIZARD_REVIEW_OPEN` (`details.sessionId`, `taskId`). I campi descrittivi restano modificabili. | Togliere «Correggi la categoria» dall'esame: si corregge **dopo** averlo chiuso (con `PATCH`, che chiede la conferma di un'altra persona), oppure si rimanda all'autore. |
| [ROMPE] | I fatti dichiarati con il Wizard che riducono gli obblighi **non hanno più un'attività `profile_declaration`**: `pendingDeclaration.taskId` è l'attività d'esame `wizard_review`; si confermano solo approvando l'esame. | Nella scheda dell'impiego il link della dichiarazione porta all'esame. |
| [ROMPE] | La riga «racconto letto» vale **per la versione del racconto** letta (impronta SHA-256). Ogni nuovo invio crea un esame nuovo: va registrata una lettura nuova. | Dopo un reinvio mostrare di nuovo «Ho letto il racconto» (`review.storyReadByMe` è `false`). |
| [CAMBIA] | `screen.headline` nello stato `card`: «Domanda 7 di circa 15» (tolto «· Quello che ho capito a destra»). Nello stato `submitted` la data è leggibile («entro il 7 dicembre 2026»). | — |
| [CAMBIA] | `proposal.warnings[]` sono frasi in parole semplici; il riferimento normativo è in `proposal.warningDetails[] = { code, text, reference }`. | Mostrare `warnings` come testo; `reference` in piccolo. |
| [CAMBIA] | `WizardStatus` ha due valori in più: `scaduta` (30 giorni senza attività) e `abbandonata` (chiusa senza invio). `screen.state` = `closed`. | Trattarli come sessioni concluse. |
| [CAMBIA] | `POST /wizard/sessions` → 409 `WIZARD_SESSION_LIMIT` (20 sessioni aperte per persona) o `WIZARD_PROHIBITED_PENDING` (sull'impiego c'è una decisione aperta per un possibile uso vietato). | Mostrare il messaggio. |
| [CAMBIA] | `GET /tasks`: prima le decisioni, poi per scadenza (era solo per scadenza); al massimo `limit` voci (default 100) con il totale nelle intestazioni (X.5). | Leggere `X-Total-Count`; paginare con `X-Next-Cursor`. |

### X.2 Correzioni di sicurezza

- **T-93 / SEC-W18** — la dichiarazione dei fatti nata dall'invio è legata all'esame (vedi X.1); confermare l'esame richiede la propria lettura del racconto. Su un impiego con una dichiarazione manuale già aperta l'invio risponde 409 `DECLARATION_PENDING` (va decisa prima). Nessuna altra via fissa categoria, ruolo o fatti mentre l'esame è aperto (`WIZARD_REVIEW_OPEN`).
- **T-94 / SEC-W19** — racconto per versioni (nessuna si sovrascrive; prima dell'invio la versione in lavorazione si aggiorna, dopo un invio ogni modifica è una versione nuova); lettura legata alla versione; regola sulle modifiche dopo un rimando (X.1); l'esame mostra invii precedenti e differenze (X.6).
- **T-95 / SEC-W20** — l'esame mostra le sessioni dello stesso autore, impiego o applicativo fermate per possibile uso vietato negli ultimi 180 giorni (`relatedSessions`, segnale `prior_prohibited_stop`, e un fatto «Attenzione: sessione precedente fermata» nell'attività d'esame). **Scelta:** sullo stesso impiego non si apre una sessione nuova finché la decisione è aperta (`WIZARD_PROHIBITED_PENDING`); una sessione nuova **senza** impiego collegato resta possibile, perché un progetto diverso dello stesso autore non va bloccato, ma il suo esame porta in evidenza lo stop precedente.
- **T-96 / SEC-W21** — caratteri di controllo (tutti tranne a capo e tabulazione) in qualunque testo di corpo o query → 400 `VALIDATION_ERROR` (`details.issues[0].path`), mai 500.
- **T-97 / SEC-W22** — una sessione non inviata senza attività da 30 giorni diventa `scaduta` e non blocca più l'impiego; al massimo 20 sessioni aperte per persona; [NUOVO] `POST /wizard/sessions/:id/close { rationale }`: chiudono una sessione non inviata l'autore, l'owner dell'impiego collegato, Compliance e il CAIO (stato `abbandonata`, evento `wizard.session_closed`). L'errore `WIZARD_SESSION_LOCKED` ha `details: { sessionId, status, canClose }`. In `GET /wizard/sessions` ogni voce ha `expiresAt`.
- **T-98 / SEC-68** — paginazione (X.5).
- **Regole per versione (SEC-W23)** — la banca è conservata per versione; le regole in codice no: [NUOVO] `rulesCheck = { session: { bank, rules, catalog }, current: { bank, rules }, rulesChanged, bankChanged, notice }` in sessione ed esame; dopo l'invio `useCases[].proposal` è la **proposta congelata** dell'esame (`frozen: true`, `evaluatedWith`), quindi un esito già esaminato non cambia in silenzio. Prima dell'invio la proposta è calcolata con le regole in uso (`frozen: false`).
- **Banca alterata** — la banca si carica solo se la sua impronta (SHA-256, fine riga normalizzati) è quella registrata per la sua versione nel codice; altrimenti il server non parte.

### X.3 Dall'attività alla sessione [NUOVO]

- `GET /tasks` e `GET /tasks/:id`: `wizardSessionId` (uuid o `null`) sulle attività `wizard_review`, `wizard_prohibited`, `wizard_prohibited_notice`, `wizard_return`. **Uso:** pulsante «Apri l'esame» → `/wizard/sessions/{wizardSessionId}/exam` (Compliance, CAIO) o «Rispondi di nuovo» → la sessione (autore).
- `GET /wizard/reviews?status=open|all&limit=&cursor=` (solo `compliance` e `caio`, altrimenti 403): `[{ sessionId, title, status, statusText, prohibited, author: { id, name }, isAuthor, systemId, category, categoryText, examRequired, submissions, taskId, taskCategory, assigneeId, assigneeName, dueDate, dueDateText, storyReadByMe, updatedAt }]`; `open` = `fermata`, `inviata`, `in_esame`; prima le sessioni ferme per possibile uso vietato. **Uso:** schermata «Esami da fare»; `isAuthor: true` = la sessione l'ha compilata chi guarda (non può esaminarla).

### X.4 Riaprire una scheda [NUOVO]

- `GET /wizard/sessions/:id/cards/:cardId?useCase=` (chi vede la sessione): la scheda **com'era in quel punto della conversazione** — stessa forma di `nextCard` (righe visibili e `visibleWhen` calcolati sulle risposte precedenti) con `previous` = risposte correnti, `reopened: true` e `editable` (`true` solo per l'autore, in `in_corso` o `rimandata`, e non bloccata dal rimando). 404 se la scheda non è stata posta. **Uso:** «Correggi» in «Quello che ho capito» → questa chiamata → si mostra la scheda preselezionata → `POST …/answers` con lo stesso `cardId`. Il frontend non deve ricostruire le schede dalla banca.
- Nello stato `rimandata`, la scheda da rifare è direttamente in `useCases[].nextCard` (X.1).

### X.5 Paginazione [NUOVO]

`GET /tasks`, `GET /wizard/sessions`, `GET /wizard/reviews`: parametri `limit` e `cursor`; intestazioni **`X-Total-Count`** (totale) e **`X-Next-Cursor`** (da passare come `cursor`; assente sull'ultima pagina), esposte via CORS. Il corpo resta un array. `GET /dashboard` ha `taskCounts: { todo, decisions, byCategory }` contati sullo stesso perimetro di `GET /tasks?filter=todo`. **Uso:** mostrare «e altre N» quando `X-Total-Count` supera le voci ricevute; i badge della dashboard da `taskCounts`.

### X.6 Esame: storia e differenze [NUOVO]

In `GET …/exam`:
- `story: { text, updatedAt, version, sha256, versions: [{ version, text, sha256, at }] }`;
- `relatedSessions[]` (T-95) e `rulesCheck` (SEC-W23);
- per impiego: `history[]` (invii dal più recente: `reviewId, submittedAt, submittedAtText, category, categoryText, outcome, storyVersion, rulesVersion, bankVersion, storyReads[], decidedByName, decisionRationale`); `changesSincePrevious` = `null` al primo invio, altrimenti `{ previousReviewId, previousSubmittedAt, previousOutcome, category: { before, beforeText, after, afterText, lowered }, answers: [{ cardId, title, returned, before: [{ rowId, text, keys, labels }] | null, after: … }], story: { changed, beforeVersion, afterVersion, beforeText, afterText } }`;
- `signals[]` con, in più: `outcome_lowered` (esito più basso dopo il rimando), `answers_changed_beyond_return`, `story_changed`, `prior_prohibited_stop` (con `sessionId`). Ogni segnale ha `text`.
- `review.storyVersion`, `review.storyReads[].version`, `storyReadByMe` vale solo per la versione inviata.
- Le risposte data hanno `keys` in ISO e `labels` leggibili («1 giugno 2027»).

**Uso:** in testa all'esame, se `changesSincePrevious.category.lowered` è vero, un avviso evidente «L'esito è sceso da … a … dopo il rimando»; sotto, l'elenco delle risposte cambiate (quelle con `returned: false` evidenziate) e il confronto del racconto.

### X.7 Testi e riepilogo [NUOVO]

- `proposal.firstStage.documents[]` e `activities[]` hanno `why` (perché serve); `proposal.firstStage.later[] = { code, title, reference, phase, phaseText, appliesFrom, appliesFromText, inForce, toConfirm }`: obblighi applicabili che arriveranno più avanti, per data.
- `review.dueDateText` nella sessione; `dueDateText` negli esami.
- «Quello che ho capito»: ogni voce ha `matters` (conta per l'esito: ragioni dell'inquadramento, motivi del percorso rapido, domande sulle persone, punti dell'Allegato III veri o ignoti); nei gruppi le voci con `matters` vengono prima; `understood.summary = { total, matters }`. **Uso:** mostrare prima le voci `matters` e mettere le altre dietro «Mostra tutto (N)».
- **CHK-PER, riga `cambia`:** la forma cambia apposta. La riga si mostra se nel sistema entrano dati di persone (risposta a Q-DAT-01, già data prima della scheda) **oppure** se l'ufficio scelto nella riga precedente lavora su persone. Se i dati di persone ci sono, `visibleWhen` è `null` (sempre visibile); altrimenti è l'elenco dei cinque uffici (personale, clienti, scuola, sportello, sanità). Il frontend deve solo applicare `visibleWhen`.

### X.8 Errori nuovi

409 `WIZARD_CARD_LOCKED`, `WIZARD_REVIEW_OPEN`, `DECLARATION_PENDING`, `WIZARD_PROHIBITED_PENDING`, `WIZARD_SESSION_LIMIT`. Il 400 per caratteri di controllo è `VALIDATION_ERROR`.

## Modifiche del 1 dicembre 2026 (quinta parte) — versione 0.6.0: Wizard (modalità guidata) e correzioni T-91, T-92

Rispetto alla 0.5.0. Legenda: **[NUOVO]**, **[CAMBIA]**. Progetto: `docs/analisi/08-wizard/08-specifica-di-costruzione.md` (tappe A0–A2). **Nessuna chiamata a modelli**: il Wizard è un questionario strutturato per Compliance; l'esito è sempre una **proposta**, mai definitivo.

### W.1 Idea in una pagina

1. L'utente apre una sessione, scrive il **racconto** (nessuna regola lo legge: lo legge Compliance) e risponde a **schede** chiuse scelte dal server, una alla volta.
2. Ogni risposta la traduce in **fatti** solo il server, con la banca delle domande versionata; le regole deducono l'area (Allegato III, usi vietati…) e scelgono la scheda successiva.
3. A schede finite il server mostra la **proposta** (categoria, ruolo, percorso rapido, prima tappa, perché, che cosa la cambierebbe). L'utente la **manda a Compliance** con la dichiarazione «le risposte descrivono il sistema come funziona davvero».
4. L'invio crea (o aggiorna) l'impiego con le stesse regole di `POST /systems` / `PATCH /systems/:id` e crea l'attività d'**esame** `wizard_review` per Compliance.
5. Compliance apre l'esame, **legge il racconto** e lo registra (`story-read`), poi conferma (`approve`) o **rimanda** una scheda all'autore con la frase del racconto. Senza la propria riga «racconto letto» la conferma risponde **409 `GATE_NOT_SATISFIED`**. Chi ha compilato non legge e non conferma (**403 `SEGREGATION_OF_DUTIES`**).
6. Se una risposta (o una deduzione) indica un **possibile uso vietato**, le schede si fermano e nasce subito un'attività urgente.

### W.2 Endpoint

Tutti sotto `/api/v1`, errori nel formato del contratto. Identificativi malformati o di altri tenant → 404.

| Metodo e percorso | Chi | Corpo | Risposta |
|---|---|---|---|
| `GET /catalog/wizard-bank` | tutti | — | `{ version, source, bank }`: la banca in uso (schede, righe, opzioni, condizioni, deduzioni) come dato |
| `POST /wizard/sessions` | `system_owner`, `compliance`, `caio` (altri → 403) | `{ systemId?, title? }` | 201 `WizardSession` |
| `GET /wizard/sessions?status=open\|all` | autore | — | `[{ id, title, status, statusText, systemId, answered, remaining, nextCardTitle, updatedAt }]` (solo le proprie; `open` = default) — serve per «Hai lasciato a metà… Riprendi» |
| `GET /wizard/sessions/:id` | autore, `compliance`, `caio` (altri del tenant → 403) | — | `WizardSession` |
| `PUT /wizard/sessions/:id/story` | autore | `{ text (1–10.000), title? }` | `WizardSession` |
| `POST /wizard/sessions/:id/answers` | autore | `{ cardId, rows, useCase? }` | `WizardSession` |
| `POST /wizard/sessions/:id/submit` | autore | `{ declaration: true }` | `WizardSession` (stato `inviata`) |
| `GET /wizard/sessions/:id/exam` | `compliance`, `caio` | — | `WizardExam` |
| `POST /wizard/sessions/:id/story-read` | `compliance`, `caio`, **diverso dall'autore** | `{ note (10–2.000) }` | `WizardExam` |
| `POST /wizard/sessions/:id/return` | assegnatario dell'esame (Compliance o CAIO, diverso dall'autore) | `{ cardId, quote?, note (≥10), useCase? }` | `WizardExam` |

La conferma (e il rimando generico, senza scheda) passa da **`POST /tasks/:id/decision`** sull'attività `wizard_review` (vedi W.6).

### W.3 Stati della sessione e che cosa mostra l'interfaccia

`status` ∈ `in_corso · fermata · inviata · in_esame · rimandata · confermata · chiusa`. Ogni risposta porta **`screen`** = `{ state, headline, actor, primaryAction, secondaryActions[], note }`, già calcolato dal server per chi guarda (autore o Compliance): l'interfaccia mostra `headline` come frase in cima, `actor` come «chi deve agire», `primaryAction` come pulsante principale (`key` stabile, `label` da mostrare).

| `screen.state` | Quando | `headline` (esempio) | `actor` | `primaryAction.key` → che cosa fa l'interfaccia |
|---|---|---|---|---|
| `story` | nuova sessione senza racconto né risposte | «Raccontaci il progetto con parole tue. Poi ti farò alcune domande su schede brevi…» | `user` | `save_story` «Continua» → `PUT …/story` |
| `card` | c'è una scheda da compilare | «Domanda 6 di circa 14 · Quello che ho capito a destra» | `user` | `answer` «Avanti» → `POST …/answers` (attivo quando ogni riga visibile ha una risposta; «non so» è una risposta) |
| `proposal` | schede finite | «Proposta da confermare da Compliance: alto rischio, voi come utilizzatore.» + `note` «Il racconto lo legge Compliance prima di confermare…» | `user` | `submit` «Manda a Compliance» → `POST …/submit` con la dichiarazione |
| `prohibited` | `fermata` | «Mi fermo qui: questo uso potrebbe essere vietato. Ho avvisato Compliance…» | `compliance` | autore: `acknowledge` «Ho capito» (solo interfaccia); Compliance/CAIO: `open_exam` «Apri l'esame» |
| `submitted` | `inviata` | «Fatto. Ora decide Compliance (Laura Conti) entro il 2026-12-07. Ti avviso io.» | `compliance` | autore: `open_system` «Vai al progetto» (`useCases[].systemId`); Compliance: `open_exam` |
| `in_review` | `in_esame` (qualcuno ha registrato la lettura) | «Compliance (…) sta esaminando la proposta.» | `compliance` | come sopra |
| `returned` | `rimandata` | «Compliance ti chiede di rivedere una risposta: «frase del racconto»» | `user` | `answer` «Rispondi di nuovo» (la scheda è in `returned.cardId`); a schede finite `submit` «Manda di nuovo a Compliance» |
| `confirmed` | `confermata` | «Compliance ha esaminato la proposta e l'ha chiusa…» | `user` | `open_system` |
| `closed` | `chiusa` (possibile uso vietato deciso) | «Compliance ha deciso su questo progetto: la sessione è chiusa.» | `user` | — |

### W.4 `WizardSession`

```
{
  id, status, statusText, mode: "guidata", title, systemId | null,
  author: { id, name }, isAuthor,
  versions: { bank: "0.3.1", rules: "wizard-rules-0.3.1", catalog: "<taxonomyVersion>/<rulesVersion>" },
  story: { text | null, updatedAt | null },
  screen: { state, headline, actor, primaryAction: { key, label } | null, secondaryActions: [{ key, label }], note | null },
  currentUseCase: "u1",
  useCases: [{
    key: "u1", title, systemId | null,
    stop: null | "prohibited" | "out_of_scope" | "gpai",
    complete: boolean,
    progress: { answered, estimatedTotal, cardsAnswered },
    nextCard: Card | null,
    answeredCards: [{ id, title }],        // per «Correggi»: si rimanda la stessa scheda con POST …/answers
    understood: { groups: [{ key, title, items: [UnderstoodItem] }], toClarify: { key: "da_chiarire", title, items: [{ key, label, question, askWho }] } },
    signals: [{ kind: "contradiction", cardId, keys[] }],
    proposal: Proposal | null              // presente solo quando complete = true
  }],
  review: { id, taskId, assigneeId, assigneeName, dueDate, storyReadBy: [{ id, name, at }] } | null,
  returned: { useCase, cardId, quote, note, byName, at } | null,
  submittedAt | null, createdAt, updatedAt
}
```

**`Card`** — ogni scheda ha una o più **righe**; le schede `single`/`multi` hanno una sola riga con `id: "risposta"`:
```
{ id: "Q-STA-01", kind: "single" | "multi" | "grid", title, why /* «Perché te lo chiedo» */, check: null | "K-01" | …,
  rows: [{ id, text, input: "choice" | "date" | "lines", multiple, technical,
           options: [{ key, label, exclusive }],
           visibleWhen: null | [{ <rowId precedente>: <optionKey> | null | "*" }] }],
  previous: { <rowId>: string[] } | null }
```
- **Righe progressive** (griglie): una riga con `visibleWhen: null` è sempre visibile; altrimenti è visibile se le risposte già scelte nelle righe precedenti della stessa scheda corrispondono ad **almeno una** combinazione dell'elenco (`null` = riga non mostrata/non risposta; `"*"` = qualsiasi data). Esempio Q-STA-01: `prova` ha `visibleWhen: [{ "stato": "prova" }]`. Le righe di una griglia che il server non mostrerebbe sono **ignorate** se inviate.
- `input: "date"`: la risposta è `["AAAA-MM-GG"]` oppure `["non_so"]` (l'unica opzione elencata è `non_so`).
- `input: "lines"` (Q-IMP-01, «più cose diverse»): da 2 a 6 righe di testo, una per uso.
- `exclusive: true` (es. «non so», «nessuna di queste»): non si combina con altre voci della riga.
- `technical: true`: riga tecnica (l'interfaccia può suggerire «se non lo sai, scegli non so»).
- `previous`: risposte già date (ripresa dopo un rimando o una correzione): preselezionarle.

**`UnderstoodItem`** («Quello che ho capito», sei gruppi `cosa · persone · dati · ruolo · aree · da_chiarire`): `{ key, label, value, valueText, status: "known" | "unknown", origin: "answer" | "deduction", originText: "hai risposto" | "ricavato dalle tue risposte" | "non lo sai: lo chiediamo a …", cardId | null }`. **Correggi** = riaprire `cardId` (assente per le deduzioni: si corregge la scheda sulle persone).

**`Proposal`**:
```
{ category: "high_risk" | "annex_iii_not_high_risk" | "transparency_only" | "minimal" | "minimal|transparency_only" | "out_of_scope" | "prohibited" | "gpai_a_compliance" | "da_determinare",
  categoryText, aiActCategory, route: "annex_i" | "annex_iii" | null, points: ["4a", …], stop, screening: "negative" | "positive" | "uncertain",
  roles: { certain: [{ key, text }], toConfirm: [{ key, text }] }, art25ToConfirm, gdprRole, gdprRoleText,
  fastTrack: { value: "no" | "possibile" | "si", text, reasons: [Coded] },        // in modalità guidata mai "si"
  examRequired: Coded | null,         // cancello delle persone: motivo dell'esame obbligatorio
  definitive: false,                  // sempre false in modalità guidata
  storyReadNotice: "Il racconto lo legge Compliance prima di confermare.",
  provisional: [Coded], reasons: [Coded & { rule, facts[] }],
  firstStage: { documents: [{ id, label, evidence[], who, forUser }], activities: [ … ] }, warnings: [string],
  obligations: { applicable, undetermined, toConfirm: [code] },
  explanation: { what, why: [string ≤ 3], whatWouldChange: [domanda] },
  exam: { motives: [Coded], questions: [Coded ≤ 4], returnRule: Coded } }
```
`Coded` = `{ code, text, params? }`: `text` è la frase da mostrare; `code` è stabile (es. `G.people`, `F.no.in_use`, `E.q.public_benefit`). Lessico: mai «conforme», «approvato», «in regola».

### W.5 Risposte (`POST /wizard/sessions/:id/answers`)

Corpo: `{ cardId, rows: { <rowId>: [<optionKey>…] }, useCase? }`. Esempi: `{ "cardId": "Q-PER-01", "rows": { "risposta": ["clienti", "pubblico"] } }`; `{ "cardId": "Q-STA-01", "rows": { "stato": ["prova"], "data": ["2027-03-01"], "prova": ["si"], "come": ["impara"], "usi": ["una"] } }`.
- `cardId` deve essere `useCases[].nextCard.id` oppure una scheda già risposta (**correzione**: il server rigioca tutto ciò che viene dopo; le schede non più dovute escono, quelle nuove diventano la prossima). Altrimenti **409 `CARD_NOT_DUE`** (`details.nextCardId`).
- Ogni chiave è verificata sulla banca: riga che non appartiene alla scheda, voce che non appartiene alla riga, riga visibile senza risposta, più voci su una riga singola, voce esclusiva combinata, data non valida → **400 `INVALID_ANSWER`** con `details: { cardId, rowId, key?, allowed?, reason? }` (`reason` ∈ `missing · single · exclusive · date · lines`).
- «non so» rende **ignoti** i fatti, mai «no».
- Sessione non dell'utente → 403; `fermata` → 409 `WIZARD_STOPPED`; `inviata`/`in_esame`/`confermata`/`chiusa` → 409 `WIZARD_SESSION_CLOSED`. Nella stato `rimandata` si risponde di nuovo (qualsiasi scheda già risposta, di solito `returned.cardId`).
- Con «più cose diverse» (Q-STA-01) arriva Q-IMP-01 (`input: "lines"`): con 2–6 titoli la sessione si **separa in impieghi** `u1…un`; le risposte già date si copiano; da lì si risponde per impiego indicando `useCase` (default: il primo impiego con una scheda da compilare).
- Evento `wizard.answer_recorded` con scheda, voci, fatti cambiati e versioni di banca, regole e catalogo.

### W.6 Invio, esame, decisioni

- `POST …/submit` `{ declaration: true }` (altrimenti 400). Mancano racconto, nome del progetto o schede → **409 `PROFILE_INCOMPLETE`** (`details.missing[]`). Per ogni impiego: crea l'impiego (bozza + onboarding, come `POST /systems`) o aggiorna quello collegato; i fatti `system.*` **noti** entrano con le regole delle dichiarazioni (ciò che toglie o rinvia obblighi resta `pendingDeclaration`); la classificazione proposta vale subito **solo** se non toglie né rinvia obblighi rispetto all'esito prudente, altrimenti la applica l'esame (fino ad allora `classification.aiActCategory` resta `null` e valgono gli obblighi prudenti). Crea l'attività **`wizard_review`** (`kind: "decision"`, `module: "classification"`, `allowedActions: ["approve", "request_integration"]`) assegnata a Compliance (al CAIO se ha compilato Compliance), con `facts[]` = esito proposto, motivi e domande d'esame.
- `GET …/exam` (`WizardExam`): `{ sessionId, status, title, author, canDecide, story: { text, updatedAt }, versions, useCases: [{ key, title, systemId, answers: [{ cardId, title, rows: [{ rowId, text, keys[], labels[] }] }], understood, signals, review: { id, taskId, outcome, proposal, classification, declaration: { id, status, fields[], reasons[] } | null, storyReads: [{ by, name, at, note }], storyReadByMe, decidedByName, decidedAt } | null }] }`. Disponibile da `fermata`/`inviata` in poi (prima → 409 `WIZARD_NOT_IN_REVIEW`).
- `POST …/story-read` `{ note }`: registra la riga «racconto letto, persone e finalità verificate» **di chi chiama**; la sessione passa a `in_esame`. Autore → **403 `SEGREGATION_OF_DUTIES`** (tentativo registrato nel registro); ruolo diverso da `compliance`/`caio` → 403; sessione non in esame → 409 `WIZARD_NOT_IN_REVIEW`; senza racconto → 409 `WIZARD_NO_STORY`.
- **Conferma**: `POST /tasks/:taskId/decision { action: "approve", rationale }`. Gate rigido `wizard_story_read` («Racconto letto, persone e finalità verificate»): soddisfatto solo se **chi decide** ha registrato `story-read`; altrimenti **409 `GATE_NOT_SATISFIED`** (`details.unmet[0].key = "wizard_story_read"`). Le `conditions` del client non lo soddisfano mai. All'approvazione: la dichiarazione dei fatti nata dall'invio è confermata con gli stessi controlli di `profile_declaration` (anche `DECLARATION_STALE`) e la sua attività separata viene annullata; la classificazione proposta è applicata e `aiActClassStatus` diventa `confirmed`. Se nel frattempo Compliance ha corretto la categoria con `PATCH /systems/:id` («Correggi la categoria»), l'approvazione chiude l'esame senza sovrascrivere (`review.outcome: "confirmed_with_correction"`). Se la proposta da confermare contiene modifiche dichiarate da chi decide → 403 `SEGREGATION_OF_DUTIES`.
- **Rimandare**: `POST …/return { cardId, quote, note }` (la scheda deve essere già risposta, la `quote` deve comparire nel racconto, altrimenti 400): registra la decisione `request_integration` sull'esame (solo l'assegnatario, altrimenti 403), la sessione passa a `rimandata`, la dichiarazione aperta è respinta e nasce un'attività `wizard_return` per l'autore. L'autore risponde di nuovo e reinvia: stesso impiego, nuovo esame. `POST /tasks/:id/decision { action: "request_integration" }` fa lo stesso senza indicare la scheda.
- Eventi: `wizard.session_created`, `wizard.story_saved` (solo la lunghezza, mai il testo), `wizard.answer_recorded`, `wizard.use_cases_split`, `wizard.stopped_prohibited`, `wizard.submitted`, `wizard.story_read`, `wizard.returned`, `wizard.review_confirmed`, `system.classification_confirmed`, `wizard.closed`.

### W.7 Possibile uso vietato (CA-07)

Una lettera dell'art. 5 vera (risposta a Q-PRH-01/Q-PRH-F/G/H/X o deduzione D-12 bis) ferma subito le schede: `status: "fermata"`, `useCases[].stop: "prohibited"`, nessuna `nextCard`; risposte e invio → 409 `WIZARD_STOPPED`. Il server crea:
- un'attività `wizard_prohibited` (`kind: "decision"`, `module: "classification"`, scadenza a 2 giorni) — se il progetto è **già in uso** (risposta «già in uso» o impiego collegato attivo) è assegnata al **CAIO** con `allowedActions: ["suspend", "reject"]`; altrimenti a **Compliance** con `["request_integration", "reject"]`;
- un avviso `wizard_prohibited_notice` (`kind: "action"`) all'altra figura.
Azioni: `suspend` sospende l'impiego collegato; `reject` («l'uso non si avvia») ritira l'impiego collegato, se c'è; in entrambi i casi la sessione diventa `chiusa`. `request_integration` rimanda all'autore (sessione `rimandata`). [NUOVO] azione di decisione **`reject`** (non è un'approvazione: niente gate né segregazione).

### W.8 Presidio `wizard` [NUOVO]

Nuovo presidio attivabile `wizard` (non di governo: si spegne senza seconda approvazione). Spento: `POST /wizard/sessions` → 409 `MODULE_INACTIVE`. Le sessioni già aperte **restano lavorabili** (risposte, invio, esame) e le attività dell'esame stanno nel presidio `classification`, sempre attivo (stessa regola di T-92 sotto). Seed: attivo in Alfa e in Beta.

### W.9 Sessioni dimostrative (seed)

- **Beta S.r.l.** — «Priorità dei reclami clienti» (autore Luca Bianchi `…102`): inviata, in attesa dell'esame di **Marta Gallo** (`…103`); esito proposto «rischio minimo» con esame obbligatorio (punteggio su clienti). L'invio ha creato l'impiego `003` in Beta. (È in Beta perché Alfa riproduce i mockup: 14 impieghi, score 80.)
- **Alfa S.p.A.** — «Sintesi dei verbali di produzione» (autrice Sara Vitale `…005`): interrotta, riparte da «Il risultato riguarda persone…?» (Q-PER-01).

### W.10 Correzioni di sicurezza e piccoli difetti

- **T-92** [CAMBIA] Spegnere **qualunque** presidio (non solo `change_management`) porta al presidio `registry` i workflow attivi e le attività aperte nati mentre il presidio era attivo (eventi `workflow.moved_to_registry`, `task.moved_to_registry`): restano negli elenchi di chi li deve fare, `moduleActive: true`, decidibili con gli stessi gate. Le attività nate mentre il presidio era spento (es. il report al board di Beta) restano latenti come prima. L'attività di conferma dello spegnimento (`module_change`) ha il fatto **«Lavori aperti»** con l'elenco di workflow e attività che passeranno al registro.
- **T-91** [CAMBIA] Con `replacesSystemId`: una **bozza o sperimentazione** sostituita passa subito a `retired` (evento `system.replaced`). Un impiego **in esercizio** (`onboarding`, `active`, `suspended`) si sostituisce solo con la conferma di Compliance: il nuovo impiego nasce **senza** legame (`replacesSystem: null`) e con `pendingReplacement`; nasce un'attività `replacement_confirmation` (`approve` = legame + vecchio impiego `retired`; `request_integration` = nessun legame). Un impiego già sostituito → 409 `SYSTEM_ALREADY_REPLACED` prima di ogni altro controllo.
- [NUOVO] in `GET /systems` e `GET /systems/:id`: `replacedBy: { id, code, name } | null` (la scheda ha anche `lifecycleStatus`) — un impiego con `replacedBy` non è più sostituibile; nell'elenco anche `replacesSystemId`; nella scheda `pendingReplacement: { taskId, role: "replaces" | "replaced", other: { id, code, name } } | null`.
- [CAMBIA] attività `pilot_review`: «Finalità» usa la descrizione quando la finalità manca; le date nei `facts` sono leggibili («dal 30 novembre 2026 al 20 gennaio 2027») e il valore ISO sta nel campo facoltativo `facts[].raw` (`"2026-11-30/2027-01-20"`).
- [CAMBIA] registro in parole semplici (`summary`): «(decisione approve_with_conditions)» → «(decisione: approvato con condizioni)», nomi dei campi tradotti (es. `lastReviewDate` → «data dell'ultimo riesame»), accordo del participio («Modifica rilevante completata/sospesa»). Il testo tecnico resta in `technicalSummary` e i codici in `codes`.

### W.11 Errori nuovi

400 `INVALID_ANSWER`; 409 `CARD_NOT_DUE`, `WIZARD_STOPPED`, `WIZARD_SESSION_CLOSED`, `WIZARD_SESSION_LOCKED` (un'altra sessione aperta sullo stesso impiego, `details.sessionId`), `PROFILE_INCOMPLETE`, `WIZARD_NOT_IN_REVIEW`, `WIZARD_NO_STORY`, `WIZARD_BANK_RETIRED` (banca della sessione non più disponibile), `REPLACEMENT_NOT_PENDING`.

## Modifiche del 1 dicembre 2026 (quarta parte) — versione 0.5.0

Rispetto alla 0.4.0. Legenda: **[NUOVO]**, **[CAMBIA]**.

**Classificazione indicata alla creazione (T-87).** [CAMBIA] in `POST /systems` anche `aiActCategory`, `highRiskRoute`, `annexIIIPoint` e `art25RoleShift` seguono la regola dei fatti dichiarati: se, rispetto al caso "ignoto", tolgono o rinviano obblighi non sono applicati e finiscono in `pendingDeclaration` (conferma di un'altra persona; se li ha indicati Compliance conferma il CAIO). Fino ad allora l'impiego porta gli obblighi del caso prudente. `aiActClassStatus` resta `"proposed"` quando la richiesta contiene campi di classificazione. `riskLevel` (rischio organizzativo) non incide sugli obblighi e vale subito.

**Sostituzione di una sperimentazione (T-88).**
- [CAMBIA] `replacesSystemId` verso un impiego con la decisione `pilot_expired` ancora aperta → 409 `PILOT_EXPIRED_UNDECIDED` (qualunque sia lo stato richiesto): decide prima il CAIO.
- [CAMBIA] una sperimentazione sostitutiva si può creare solo per una sperimentazione ancora in corso e non oltre la sua scadenza (`pilotEndsOn` ≤ quella della sostituita) → altrimenti 400 `VALIDATION_ERROR` su `pilotEndsOn`. Una sperimentazione conclusa (sospesa, ritirata o passata all'onboarding) non si sostituisce con un'altra sperimentazione.
- [NUOVO] un impiego si sostituisce una sola volta: 409 `SYSTEM_ALREADY_REPLACED` (`details: { systemId, replacedBy }`), garantito anche dal database.

**Presa visione delle nuove sperimentazioni (T-89).** [NUOVO] ogni `POST /systems` con `lifecycleStatus: "pilot"` crea per Compliance (o il CAIO, se ha creato Compliance) un'attività `kind: "action"`, `category: "pilot_review"`, con i dati della sperimentazione e le altre sperimentazioni recenti nei `facts`. Si chiude con `POST /tasks/:id/complete`; non blocca la sperimentazione.

**Verifiche di modifica rilevante a presidio spento (T-90).** [CAMBIA] quando `change_management` viene spento (dopo la seconda approvazione), i workflow `relevant_change` aperti e le loro attività aperte passano al presidio `registry` (evento `workflow.moved_to_registry`): restano visibili in `GET /systems/:id/workflow`, nelle attività e decidibili, con gli stessi gate. Una nuova modifica rilevante a presidio spento riusa la verifica aperta, ora nel registro. Di conseguenza la decisione su una verifica già aperta non risponde più `MODULE_INACTIVE` quando `change_management` è spento.

## Modifiche del 1 dicembre 2026 (terza parte) — versione 0.4.0

Rispetto alla 0.3.0. Legenda: **[NUOVO]**, **[CAMBIA]**.

**Una sola proposta aperta per impiego (SEC-67, T-81, T-85).**
- [CAMBIA] le modifiche alla scheda (`PATCH /systems/:id`) e le decisioni sulle attività dell'impiego si serializzano sull'impiego. Due dichiarazioni concorrenti finiscono nella **stessa** proposta: `change.declaration.id` resta lo stesso; l'attività di conferma precedente viene annullata (`outcome: "declaration_updated"`) e ne nasce una nuova (`taskId` diverso) con l'anteprima complessiva. Il database impone una sola proposta `pending` per impiego.
- [CAMBIA] alla conferma (`approve`) l'effetto sugli obblighi è ricalcolato sui dati correnti: se toglierebbe o rinvierebbe obblighi non mostrati nell'anteprima (per esempio perché un workflow ha cambiato altri dati), 409 `DECLARATION_STALE` con `details: { removed: [codici], postponed: [codici] }`. La proposta resta aperta: chi conferma può respingerla (`request_integration`) o chi l'ha dichiarata la ripresenta.
- [NUOVO] 409 `CONFLICT` anche per transazioni concorrenti in stallo (da ripetere), mai 500.

**Fatti dichiarati alla creazione (SEC-67, T-82).** [CAMBIA] `POST /systems`: i fatti (`personalData`, `specialCategories`, `aiActRoles`, `profile.*`) che, rispetto al caso "fatto ignoto", toglierebbero o rinvierebbero obblighi **non sono applicati**: l'impiego nasce con l'esito prudente e la risposta porta `pendingDeclaration` (stessa forma della 0.3.0) con un'attività di conferma per Compliance (o il CAIO). I fatti che non riducono nulla valgono subito. Vale per ogni creazione (bozza o sperimentazione). `applicableRequirements` conta gli obblighi dopo i fatti applicati.

**Sperimentazioni scadute (T-83).**
- [NUOVO] `POST /systems` con `lifecycleStatus: "pilot"` → 409 `PILOT_EXPIRED_UNDECIDED` se esiste una sperimentazione scaduta, sospesa e con la decisione del CAIO ancora aperta, dello stesso responsabile (chi crea o `ownerId`) o dello stesso applicativo; `details: { systemId, code, name, taskId }`.
- [NUOVO] campo facoltativo `replacesSystemId` in `POST /systems`: legame esplicito "sostituisce l'impiego X" (registrato nell'evento di censimento). Per una nuova sperimentazione il limite di 180 giorni si conta dall'avvio di quella sostituita. Nella scheda: `replacesSystem: { id, code, name, lifecycleStatus } | null`.

**Presidi (T-84, T-86).**
- [CAMBIA] ripetere `PATCH /modules/:key {active:false}` con una richiesta già in attesa risponde 202 con la richiesta esistente (stessa `pendingChange.taskId`), senza una seconda attività.
- [CAMBIA] `board_reporting` richiede la seconda approvazione per essere spento (`requiresSecondApproval: true`, 202).
- [NUOVO] `pendingChange.requestedByName`.

**Testi leggibili.**
- [CAMBIA] attività `profile_declaration`: `facts` in parole semplici (`{ label: <domanda>, value: "oggi: sì · dichiarato: no" }`, poi "Obblighi che non varrebbero più" con titolo e riferimento, eventuali obblighi rinviati o aggiunti, motivazione); `note` e `reasons` senza codici.
- [NUOVO] `GET /tasks/:id` per le attività `profile_declaration`: `declaration` (stessa forma di `pendingDeclaration`, con lo stato della proposta).
- [NUOVO] nella dichiarazione (`change.declaration`, `pendingDeclaration`, `declaration`): `changes[].label`, `changes[].question`, `changes[].beforeText`, `changes[].afterText`; `obligations: { removed, added, changed, postponed }` con elementi `{ code, title, reference }`. `preview` (codici) resta.
- [CAMBIA] eventi di `GET /audit-trail` e `GET /systems/:id/audit-trail`: `summary` è una frase in italiano semplice (nomi dei fatti e dei campi, titoli degli obblighi, decisioni in parole); [NUOVO] `technicalSummary` (testo registrato, con i codici) e `codes` (codici citati: obblighi, fatti, campi, azioni, versioni dei criteri). Il registro memorizzato non cambia: la traduzione è alla lettura e vale anche per gli eventi passati.
- [NUOVO] `GET /catalog/profile-facts`: per ogni fatto `label` (etichetta breve), `question` (domanda in parole semplici), `askWho` (chi di solito conosce la risposta), `valueLabels` (per i fatti a scelta). Gli stessi `label`, `question`, `askWho` compaiono in `profile.facts[]` della scheda.

## Modifiche del 1 dicembre 2026 (seconda parte) — correzioni di sicurezza, versione 0.3.0

Rispetto alla 0.2.0. Legenda come sotto: **[NUOVO]**, **[CAMBIA]**.

**Dichiarazioni sul profilo che restano proposte (SEC-61).** [CAMBIA] `PATCH /systems/:id` su un impiego **non in bozza**:
- i campi *dichiarativi* sono `profile.*`, `personalData`, `specialCategories`, `aiActRoles`, `aiActCategory`, `highRiskRoute`, `annexIIIPoint`, `art25RoleShift`, `ownerId`, `pilotEndsOn`;
- se la modifica **toglie o rinvia obblighi**, oppure cambia **ruolo, categoria, owner** o **proroga la sperimentazione**, non viene applicata: diventa una **proposta in attesa di conferma**. Valgono i dati correnti (gli obblighi restano) e nasce un'attività di decisione (`category: "profile_declaration"`) per Compliance o, se ha dichiarato Compliance, per il CAIO: sempre una persona diversa da chi ha dichiarato;
- se la modifica aumenta gli obblighi, o rende ignoto un fatto (l'obbligo diventa "da determinare"), o scioglie un dubbio senza togliere nulla, vale subito (come prima);
- inviare di nuovo il valore corrente di un campo **ritira** la parte di proposta su quel campo; una nuova modifica dichiarativa si unisce alla proposta aperta;
- [NUOVO] `change.declaration`: `null` oppure `{ id, status: "pending", changes: [{ field, before, after }], reasons: [string], preview: { removed, added, changed, postponed }, declaredBy, declaredByName, declaredAt, taskId, confirmerName }`. `change.changedFields` e `change.obligations` riguardano solo ciò che è stato **applicato**;
- [NUOVO] nella scheda `pendingDeclaration` (stessa forma, o `null`) e, in `profile.facts[]`, `pendingValue` (valore proposto, assente se nessuna proposta sul fatto). Il frontend deve mostrare lo stato "in attesa di conferma";
- conferma e rifiuto con `POST /tasks/:taskId/decision`: `approve` conferma (applica e ricalcola gli obblighi, eventi `system.declaration_confirmed` + `system.updated`/`system.relevant_change` + `applicability.evaluated`); `request_integration` respinge (`system.declaration_rejected`, nulla cambia). Chi ha dichiarato → 403 `SEGREGATION_OF_DUTIES`; dati cambiati nel frattempo → 409 `DECLARATION_STALE`; proposta non più aperta → 409 `DECLARATION_NOT_PENDING`. Eventi anche `system.declaration_proposed` e `system.declaration_withdrawn`;
- [CAMBIA] campi rilevanti per il workflow di modifica rilevante: `modelName, modelVersion, providerName, purpose, dataCategories, autonomyLevel, aiActRoles, personalData, specialCategories, profile.affectsNaturalPersons, profile.solelyAutomatedDecisionLegalEffects, profile.usedInWorkplace, profile.profiling, profile.usesExternalProcessor, profile.thirdCountryTransfer, profile.largeScale`. Il workflow parte **sempre** per un impiego `active`/`suspended`, anche con `change_management` spento (vedi presidi).

**Attività chiuse dai fatti chiariti.** [CAMBIA] un'attività legata a un fatto (es. "Completare lo screening DPIA") si chiude da sola (`status: "done"`, `outcome: "fact_resolved"`) quando il fatto diventa noto e non lascia più obblighi da determinare; il workflow riprende il calcolo dei blocchi.

**Presidi (SEC-62, SEC-64).**
- [CAMBIA] `PATCH /modules/:key` con `active: false` su un presidio **di governo** (`change_management`, `incidents`, `shadow_ai`, `vendors`) risponde **202**: il presidio resta attivo, `pendingChange` descrive la richiesta e nasce un'attività di decisione (`category: "module_change"`) per una seconda persona (Compliance o un altro CAIO/board). `approve` disattiva, `request_integration` respinge; ripetere `PATCH` con lo stato corrente ritira la richiesta. Attivare e disattivare gli altri presidi resta immediato (200).
- [NUOVO] in `GET /modules`: `requiresSecondApproval` e `pendingChange: { active, requestedBy, requestedAt, rationale, taskId } | null`.
- [CAMBIA] un workflow avviato mentre il suo presidio è spento appartiene al presidio `registry`: resta visibile e azionabile (es. modifica rilevante con `change_management` spento).
- [NUOVO] `GET /audit-trail?limit=&before=&scope=all|organization` — registro dell'organizzazione (anche eventi senza impiego: presidi, applicativi, tentativi respinti); solo `caio` e `auditor` (altri → 403). Stessa forma di `/systems/:id/audit-trail`.
- [CAMBIA] il messaggio di `MODULE_INACTIVE` usa il nome leggibile del presidio; con `navigator` spento anche `GET /tasks/:id` restituisce `proposals: []`.

**Sperimentazioni (SEC-60).** [NUOVO] `pilotStartedOn` nella scheda; [CAMBIA] la durata massima (180 giorni) si conta da `pilotStartedOn`; una proroga di `pilotEndsOn` è una dichiarazione da confermare; alla scadenza (verificata alla lettura) l'impiego passa a `suspended` e nasce per il CAIO una decisione `category: "pilot_expired"` (`approve` = avvia l'onboarding, `suspend` = ritira l'impiego, `retired`).

**Score.** [CAMBIA] regole **`score-1.2.0`**: in `inventory` contano solo gli impieghi con profilo completo **e categoria AI Act confermata** e senza dichiarazioni in attesa (SEC-63).

**Evidenze.** [NUOVO] `signedAsOwner` (chi ha caricato era l'owner in quel momento: è questa la "firma" che soddisfa le condizioni "firmata dall'owner"); [CAMBIA] DOCX/XLSX accettati solo con struttura ZIP valida e senza macro; markup in qualunque punto di un file di testo → 415; `originalFilename` e il nome del download hanno sempre l'estensione del tipo rilevato.

**Errori.** [NUOVO] `URI_TOO_LONG` (414) e `HEADERS_TOO_LARGE` (431) nel formato del contratto, senza eco dell'URL; [CAMBIA] violazioni di unicità → 409 (`APPLICATION_EXISTS` per gli applicativi, altrimenti `CONFLICT`), mai 500.

## Modifiche del 1 dicembre 2026 — impieghi, obblighi dal catalogo, presidi (decisioni U1, U2, U12)

Legenda: **[NUOVO]** = endpoint o campo aggiunto; **[CAMBIA]** = cambia forma o significato di qualcosa che esisteva (il frontend deve adeguarsi); **[RIMOSSO]**.

**U1 — il registro censisce impieghi.** I percorsi restano `/systems`, ma ogni "system" è un **impiego** (finalità + contesto). Un **applicativo** che ospita più impieghi è un dato a parte.
- [NUOVO] `GET /applications`, `POST /applications`; nell'impiego `applicationId`, `applicationName` (elenco) e `application: { id, name, vendorName } | null` (scheda).
- [NUOVO] `code` è l'identificativo stabile e leggibile dell'impiego: non cambia mai e non viene riassegnato (nessuna cancellazione; vincolo nel database).
- [NUOVO] ruolo dell'organizzazione rispetto all'AI Act: `aiActRoles` (array tra `provider`, `deployer`, `importer`, `distributor`, `authorised_representative`; `null` = non accertato) e `roleVerifiedAt` (data dell'ultima verifica).
- [CAMBIA] `lifecycleStatus` ammette anche `pilot` (sperimentazione) con `pilotEndsOn` obbligatoria (massimo 180 giorni); una sperimentazione non avvia l'onboarding.

**U2 — gli obblighi vengono dal catalogo `docs/analisi/tassonomia.json`, per categoria e ruolo.**
- [CAMBIA] `aiActClass` è **rimosso** e sostituito da `aiActCategory` ∈ `prohibited | high_risk | annex_iii_not_high_risk | transparency_only | minimal | out_of_scope`, con `highRiskRoute` (`annex_i | annex_iii`), `annexIIIPoint` (es. `4a`), `art25RoleShift`. `riskLevel` resta ed è **solo il rischio organizzativo**: non determina più gli obblighi.
- [NUOVO] profilo di applicabilità: `profile` (fatti `system.*` del catalogo; `null`/assente = **ignoto**). Un fatto ignoto rende l'obbligo **da determinare** (`undetermined`), che conta come non coperto.
- [CAMBIA] `GET /systems/:id/compliance-chain`: le righe sono gli obblighi calcolati (applicabili o da determinare), non più un elenco fisso. Nuovo stato di riga `not_due` (applicabile ma non ancora in vigore). Forma del `summary` cambiata (vedi sotto).
- [NUOVO] versione dei criteri con cui l'impiego è stato valutato: `applicability: { rulesVersion, catalogVersion, evaluatedAt, provisional, ... }`.
- [NUOVO] `GET /catalog/profile-facts`, `GET /catalog/requirements`.
- [CAMBIA] i tipi di evidenza (`evidence.kind`, `controls[].evidenceKind`) sono i codici del catalogo (`EVT-DPIA`, `EVT-RISK-ASSESSMENT`, `EVT-TEST-REPORT`, …).
- Le norme italiane (framework `IT_LAW`) **non** sono nel catalogo: attendono la revisione legale.

**U12 — presidi attivabili per tenant.**
- [NUOVO] `GET /modules`, `PATCH /modules/:key`; `GET /me` restituisce `activeModules[]`.
- [CAMBIA] le attività, i workflow e le proposte di un presidio non attivo **non compaiono** (elenchi, dashboard, `/systems/:id/workflow`); decidere o completare un'attività di un presidio non attivo → 409 `MODULE_INACTIVE`. Senza il presidio `people` la componente `qualified_roles` non è nello score; senza `navigator` `GET /proposals` restituisce `[]`.

**Score.** [CAMBIA] regole `score-1.1.0` (vedi Dashboard): cambia il calcolo, quindi il valore di ottobre (`score-1.0.0`) non è confrontabile e `previousScore` è `null`.

## Convenzioni

- Base URL: `/api/v1`. Backend su porta 3000, frontend (Vite) su 5173 con proxy di `/api` verso il backend.
- JSON, campi in camelCase, date ISO 8601, identificativi UUID.
- Autenticazione provvisoria (SSO previsto in MVP 2): header `X-Demo-User: <userId>`. Il backend ricava tenant e ruolo dall'utente; il tenant non arriva mai dal client. Senza header valido: 401.
- Ogni dato è isolato per tenant. Una risorsa di un altro tenant risponde 404, non 403.
- Errori: `{ "error": { "code": "STRING_CODE", "message": "testo in italiano", "details": {} } }`.
  - *backend*: codici usati `UNAUTHENTICATED` (401), `FORBIDDEN` e `SEGREGATION_OF_DUTIES` (403), `NOT_FOUND` (404, anche per ID malformati e risorse di altri tenant), `VALIDATION_ERROR` e `ACTION_NOT_ALLOWED` (400), `GATE_NOT_SATISFIED`, `TASK_CLOSED`, `EVIDENCE_ALREADY_REVIEWED`, `PROPOSAL_ALREADY_RESOLVED`, `CLASSIFICATION_REQUIRES_WORKFLOW`, `WORKFLOW_STATE_CHANGED`, [NUOVO] `MODULE_INACTIVE`, `MODULE_ALWAYS_ON`, `MODULE_CHANGE_NOT_PENDING`, `APPLICATION_EXISTS`, `NOT_A_PILOT`, `DECLARATION_STALE`, `DECLARATION_NOT_PENDING`, `CONFLICT`, `PILOT_EXPIRED_UNDECIDED` (0.4.0), `SYSTEM_ALREADY_REPLACED` (0.5.0) (409), `URI_TOO_LONG` (414), `HEADERS_TOO_LARGE` (431), `FILE_TOO_LARGE`/`PAYLOAD_TOO_LARGE` (413), `UNSUPPORTED_FILE_TYPE`/`UNSUPPORTED_MEDIA_TYPE` (415), `RATE_LIMITED` (429), `INTERNAL_ERROR` (500, con `details.requestId`).
- Date di calendario (scadenze, `dueDate`, `validUntil`) come `YYYY-MM-DD`; istanti come ISO 8601 con fuso.
- Ruoli: `caio`, `system_owner`, `compliance`, `security`, `procurement`, `auditor`, `hr`, `board`.

## Endpoint

### Sessione
- `GET /me` → `{ id, name, role, tenantId, tenantName, authMethod, activeModules[] }` *(backend: `authMethod` aggiunto, `demo` in questo slice; [NUOVO] `activeModules` = chiavi dei presidi attivi, ordinate)*
- `GET /demo-users` → elenco utenti demo per il selettore in UI (solo ambiente di sviluppo): array di `{ id, name, role, jobTitle, tenantId, tenantName }`, senza header. Fuori dallo sviluppo la rotta non esiste (404).

### Dashboard
- `GET /dashboard` →
  - `decisions[]`: `{ taskId, kind, title, context, consequenceIfIgnored, dueDate, systemId }` — `kind` è la categoria della decisione (`risk_acceptance`, `classification`, `vendor_renewal`, `onboarding_approval`, …); `systemId` può essere `null` (es. decisioni su un fornitore); `dueDate` è una data `YYYY-MM-DD`
  - `governance`: `{ score, previousScore, changeReasons[], perimeter, rulesVersion, components[] }` con `components[]` = `{ key, label, numerator, denominator }`
    - *backend, campi aggiuntivi*: `previousPeriod` (es. `"2026-10"`), [NUOVO] `previousRulesVersion`, `weights[]`, `computedAt`, `referenceDate`; in `components[]` anche `weight` e `status` ∈ `active | informational | not_applicable`. `perimeter` è per ora una stringa descrittiva.
    - [CAMBIA] regole **`score-1.2.0`** (0.3.0: in `inventory` solo impieghi con categoria AI Act confermata e senza dichiarazioni in attesa); prima `score-1.1.0` (docs/analisi/03-governance-score.md §2, pesi 0,20/0,25/0,35/0,20): unità = impiego; perimetro = impieghi in `pilot`, `onboarding`, `active`, `suspended`. `inventory` = impieghi con profilo completo (nessun obbligo da determinare) su max(attesi, censiti); `risk_approved` = categoria confermata e ultima valutazione del rischio verificata; `requirements_covered` = **istanze** impiego × obbligo **in vigore** (applicabili o da determinare) con catena completa; `human_oversight` = impieghi con obblighi di sorveglianza in vigore tutti completi, sul numero di impieghi che ne hanno; `qualified_roles` informativo e presente solo se il presidio `people` è attivo. Se lo snapshot precedente ha un'altra versione delle regole `previousScore` è `null` e `changeReasons` lo dichiara.
  - `workflows[]`: `{ id, type, title, systemId, currentStep, totalSteps, stepLabel, state, note }` con `state` ∈ `blocked | awaiting_you | in_progress` *([CAMBIA] solo i workflow dei presidi attivi)*
  - `portfolio[]`: `{ systemId, code, name, riskLevel, attention, ownerName, note }` con `riskLevel` ∈ `high | medium | low`, `attention` ∈ `decision | attention | ok` (calcolata per l'utente che guarda); *backend*: anche `lifecycleStatus`, [NUOVO] `aiActCategory`, `applicationName`. `riskLevel` = rischio organizzativo
  - `proposals[]`: vedi Proposte

### Impieghi di AI (percorsi `/systems`)
- `GET /systems?risk=&status=&category=&applicationId=&ownerId=&q=` → elenco per il registro: array di `{ id, code, name, description, applicationId, applicationName, riskLevel, aiActCategory, aiActClassStatus, aiActRoles, roleVerifiedAt, lifecycleStatus, pilotEndsOn, ownerId, ownerName, providerName, systemType, attention, note, compliance, openFacts[], activeWorkflow: { id, type, currentStep } | null, updatedAt }`. `status` ∈ `draft | pilot | onboarding | active | suspended | retired`; `category` ∈ valori di `aiActCategory`. Parametri non previsti → 400.
  - [CAMBIA] `aiActClass` → `aiActCategory`; [CAMBIA] `compliance` ha la forma del `summary` della catena (vedi sotto); [NUOVO] `applicationId`, `applicationName`, `aiActRoles`, `roleVerifiedAt`, `pilotEndsOn`, `openFacts` (fatti ignoti che rendono qualche obbligo da determinare, es. `system.dpiaScreeningHighRisk`).
- `POST /systems` → crea un impiego in bozza e avvia il workflow di onboarding (o una sperimentazione). Corpo: `name` obbligatorio; facoltativi i campi della scheda (`description, ownerId, businessOwner, purpose, process, intendedUsers, estimatedUsers, impactedPersons, supportedDecisions, autonomyLevel, systemType, providerName, modelName, modelVersion, endpoint, usesRag, usesAgents, hosting, dependencies[], dataCategories[], dataSources[], personalData, specialCategories, legalBasis, retention, dataLocation, transfers, criticality`) e [NUOVO] `applicationId` oppure `applicationName` (creato se non esiste), `aiActRoles[]`, `profile{}`, `lifecycleStatus` ∈ `draft | pilot` con `pilotEndsOn` (obbligatoria per `pilot`), e — solo `compliance`/`caio` — `riskLevel, aiActCategory, highRiskRoute, annexIIIPoint, art25RoleShift`. Campi non previsti → 400. Risposta 201: la scheda + `workflowId` (`null` per una sperimentazione) + `applicableRequirements` (obblighi applicabili o da determinare). Ruoli: `caio`, `system_owner`, `compliance`.
- `GET /systems/:id` → scheda completa: `{ id, code, name, description, lifecycleStatus, pilotEndsOn, riskLevel, owner, application, identity{…}, purpose{…}, technology{…}, data{…}, role, classification, profile, applicability, createdAt, updatedAt }`
  - [NUOVO] `application: { id, name, vendorName } | null`; `identity` ha anche `applicationId, applicationName, pilotEndsOn`.
  - [NUOVO] `role: { aiActRoles: string[] | null, roleVerifiedAt: date | null }`.
  - [CAMBIA] `classification: { aiActCategory, highRiskRoute, annexIIIPoint, art25RoleShift, aiActClassStatus, riskLevel, criticality, scopeRestriction }` (`aiActClass` rimosso; `aiActClassStatus` ∈ `proposed | confirmed` riguarda la categoria AI Act).
  - [NUOVO] `profile: { facts[], openFacts[] }` con `facts[]` = `{ key, type, values, description, value, editable }` per ogni fatto `tenant.*`/`system.*` del catalogo (`value: null` = ignoto; `editable` = modificabile in `PATCH profile`).
  - [NUOVO] `applicability: { rulesVersion, catalogVersion, evaluatedAt, provisional, summary }` — versione dei criteri con cui l'impiego è stato valutato; `provisional = true` finché la categoria AI Act non è confermata.
- `PATCH /systems/:id` → modifica; una modifica ai campi rilevanti apre un workflow "modifica rilevante"
  - *backend*: `rationale` obbligatoria (≥ 10 caratteri). [CAMBIA] campi rilevanti: `modelName, modelVersion, providerName, purpose, dataCategories, aiActRoles, autonomyLevel, profile.affectsNaturalPersons, profile.solelyAutomatedDecisionLegalEffects, profile.usedInWorkplace`; il workflow si apre solo per impieghi `active`/`suspended` **e** se il presidio `change_management` è attivo. Classificazione (`riskLevel, aiActCategory, highRiskRoute, annexIIIPoint, art25RoleShift`) solo da `compliance` o `caio` e solo in `draft`/`pilot`/`onboarding` (altrimenti 409 `CLASSIFICATION_REQUIRES_WORKFLOW`).
  - [NUOVO] campi `profile` (oggetto parziale: fatto → valore o `null` per renderlo ignoto; validato sul vocabolario del catalogo, altrimenti 400), `aiActRoles` (aggiorna `roleVerifiedAt` a oggi), `roleVerified: true` (conferma il ruolo senza cambiarlo), `applicationId`, `pilotEndsOn` (solo in `pilot`, altrimenti 409 `NOT_A_PILOT`).
  - Risposta: la scheda + `change: { relevant, changedFields[], workflowId, obligations }`; [NUOVO] `obligations: { added[], removed[], changed[], openFacts[] } | null` = esito del ricalcolo degli obblighi quando cambiano ruolo, categoria o fatti del profilo (codici dei requisiti). I fatti del profilo compaiono in `changedFields` come `profile.<fatto>`. Un `system_owner` modifica solo i propri impieghi.
- `GET /systems/:id/compliance-chain` → `{ summary, rows[], applicability }`
  - [CAMBIA] `summary: { total, applicable, undetermined, complete, inReview, broken, notDue }` (`complete + inReview + broken + notDue = total`; gli obblighi da determinare sono contati in `broken`).
  - `rows[]` = `{ requirement, applicability, unknownFacts[], appliesFrom, inForce, control, evidence, decision, gap, status }`:
    - [CAMBIA] `status` ∈ `complete | in_review | broken | not_due`. `not_due` = applicabile ma non ancora in vigore (es. obblighi Allegato III dal 2027-12-02); una riga da determinare è `broken` con `gap.missing = "Applicabilità da determinare"` e `gap.note` con i fatti mancanti.
    - [CAMBIA] `requirement: { id, code, reference, title, category, framework, addressee, phase, verificationStatus }` — [NUOVO] `code` (es. `AIA-26-2`, `GDPR-35`, `POL-4`), `framework`, `addressee`, `phase`, `verificationStatus`; `reference` ha la forma "AI Act art. 26(2)", "GDPR art. 35", "Policy interna §4".
    - [NUOVO] `applicability` ∈ `applicable | undetermined`, `unknownFacts[]`, `appliesFrom` (data), `inForce`.
    - `control: { id, title, ownerName, templateCode } | null` ([NUOVO] `templateCode`; un controllo può servire più requisiti dello stesso impiego).
    - invariati: `evidence: { id, title, date, validity, validUntil, version, status, note } | null`, `decision: { status, approverName, date } | null` con `status` ∈ `approved | in_review | rejected`.
  - Una catena è `complete` solo se l'evidenza corrente è approvata da una persona diversa da chi l'ha caricata (altrimenti `in_review`); `decision.approverName` mostra l'etichetta di funzione se registrata (es. "DPO"). `validity` ∈ `valid | expiring | expired` (in scadenza = entro 30 giorni).
  - [CAMBIA] `applicability: { rulesVersion, catalogVersion, evaluatedAt, provisional, openFacts[], confirmedByName, confirmedAt }` (`rulesVersion` è ora la versione delle regole del catalogo, es. `1.0.0`).
- `GET /systems/:id/controls` → controlli dell'impiego: [CAMBIA] `[{ id, title, templateCode, requirementCodes[], requirementReference, evidenceKind, ownerName, dueDate }]` (`requirementId` rimosso; `evidenceKind` è un codice del catalogo, es. `EVT-RISK-ASSESSMENT`). Serve anche per caricare la valutazione del rischio (BASE-3).
- `GET /systems/:id/workflow` → workflow attivo: `{ id, type, steps[], blockers[] }` con `steps[]` = `{ n, label, state }` (`done | current | blocked | todo`) e `blockers[]` = `{ title, ownerName, dueDate }`
  - *backend*: se non c'è un workflow attivo (di un presidio attivo) la risposta è **200 con corpo `null`**. Campi aggiuntivi: `name, title, systemId, status, currentStep, totalSteps, stepLabel, state, note, startedAt, startedByName, others[]`, `steps[].key`, `blockers[].taskId`. Uno stato `blocked` su un passo **già superato** significa "incompleto"; sul passo corrente significa bloccato da condizioni del gate.
  - [CAMBIA] onboarding: il passo 2 richiede anche il profilo senza fatti ignoti (condizione `profile_facts_known`); il passo 3 richiede ruolo AI Act, categoria AI Act e rischio organizzativo; i passi 5–7 richiedono le catene **in vigore** complete esclusi BASE-2 e BASE-3, che si chiudono con la decisione del passo 7 (l'approvazione approva anche la nota di classificazione e la valutazione del rischio, con revisore = chi decide).
- `GET /systems/:id/audit-trail?limit=&before=` → eventi in ordine cronologico inverso
  - *backend*: risposta `{ items[], nextBefore }`; `items[]` = `{ id, seq, occurredAt, actorId, actorName, actorRole, authMethod, action, entityType, entityId, systemId, summary, rationale, before, after }`. `limit` 1–100 (default 50, oltre → 400); `before` è il `seq` dell'ultimo evento ricevuto. [NUOVO] azione `applicability.evaluated` (ricalcolo degli obblighi, con `after.added/removed/changed/openFacts`).

### Applicativi [NUOVO]
- `GET /applications` → `[{ id, name, vendorName, description, createdAt, systems: [{ id, code, name, aiActCategory, aiActRoles, lifecycleStatus }] }]`
- `POST /applications` `{ name, vendorName?, description? }` → 201 con lo stesso formato (`systems: []`); nome già usato → 409 `APPLICATION_EXISTS`. Ruoli: `caio`, `system_owner`, `compliance`.

### Catalogo [NUOVO]
- `GET /catalog/profile-facts` → `{ catalogVersion, rulesVersion, facts: [{ key, type, values, description }], tenantFacts: { isPublicBody, providesPublicServices, employeeCountBand } }` (vocabolario dei fatti usati dalle regole; `type` ∈ `boolean | enum | enumArray`).
- `GET /catalog/requirements` → `[{ id, code, framework, reference, title, summary, addressee, phase, category, appliesFrom, applicability, controlCodes[], verificationStatus, verificationNote, blocking, origin, catalogVersion, activeInProduct }]` (`origin` ∈ `seed | tenant`; `activeInProduct = false` per i requisiti previsti in rilasci successivi, che non vengono applicati).

### Presidi [NUOVO]
- `GET /modules` → `[{ key, label, description, alwaysOn, active, changedAt }]`. Presidi: `registry`, `classification`, `evidence` (sempre attivi); `change_management`, `incidents`, `shadow_ai`, `vendors`, `board_reporting`, `people`, `navigator` (attivabili).
- `PATCH /modules/:key` `{ active, rationale }` → stato aggiornato del presidio; solo `caio` (altrimenti 403); presidio sempre attivo → 409 `MODULE_ALWAYS_ON`; chiave sconosciuta → 404. Scrive un evento `module.activated` / `module.deactivated`.

### Evidenze
- `POST /systems/:id/evidence` (multipart: file + `controlId`, `title`) → crea un'evidenza in stato `submitted`; il server calcola l'hash SHA-256 e la versione
  - *backend*: campo del file `file` (uno solo); facoltativi `validUntil`, `evidenceDate` (`YYYY-MM-DD`), `note`. [CAMBIA] senza `validUntil` la validità è calcolata dal tipo di evidenza del catalogo (`evidenceDate` + mesi di validità; nessuna scadenza per i tipi che valgono "fino a modifica"); `kind` è il codice del tipo di evidenza del controllo. Tipi ammessi riconosciuti dai magic bytes: PDF, DOCX, XLSX, PNG, JPEG, TXT, CSV (altri → 415 `UNSUPPORTED_FILE_TYPE`); oltre 25 MB → 413 `FILE_TOO_LARGE`; `controlId` di un altro sistema → 400. Risposta 201 `{ id, systemId, controlId, title, kind, version, sha256, mimeType, sizeBytes, originalFilename, status, evidenceDate, validUntil, validity, note, uploadedBy, uploadedByName, uploadedAt, … }`. Il caricamento completa le attività che chiedevano quell'evidenza e crea un'attività di revisione per Compliance.
- `GET /evidence/:id` e `GET /evidence/:id/file` *(aggiunti dal backend)* → metadati e download (`Content-Disposition: attachment`).
- `POST /evidence/:id/review` `{ outcome: "approved" | "rejected", rationale }` → chi approva non può essere chi ha caricato *(backend: né chi ha caricato una qualunque versione dello stesso controllo → 403 `SEGREGATION_OF_DUTIES`; ruoli ammessi `caio`, `compliance`, `security`; evidenza già revisionata → 409 `EVIDENCE_ALREADY_REVIEWED`)*

### Attività e decisioni
- `GET /tasks?filter=todo|waiting|done` → attività dell'utente corrente
  - *backend*: [CAMBIA] compaiono solo le attività dei presidi attivi; [NUOVO] campo `module` (presidio dell'attività). `todo` = aperte e assegnate a me; `waiting` = aperte, richieste da me e assegnate ad altri (o a nessuno); `done` = chiuse da me o a me assegnate. Elemento: `{ id, kind, category, title, summaryTitle, context, note, dueDate, status, outcome, systemId, systemName, workflowId, workflowType, currentStep, totalSteps, stepLabel, unmetConditions, assigneeId, assigneeName, requestedByName, createdAt, completedAt }` con `kind` ∈ `decision | action | review`. Ordinate per scadenza.
- `GET /tasks/:id` → dettaglio: `{ ..., workflow: { type, steps[] }, facts[], conditions[], allowedActions[] }` con `conditions[]` = `{ key, label, satisfied, detail, evidenceId }`
  - *backend*: `workflow` è `null` per le attività fuori workflow (es. riesame di classificazione, rinnovo fornitore); contiene anche `id, name, status, startedAt, startedByName, currentStep, totalSteps, blockers[]`. `facts[]` = `{ label, value }`. `conditions[]` ha anche `waivable` (condizione "condizionabile", vedi sotto). **Condizioni basate su documenti** (backend, correzione del 30/11): `satisfied` è `true` solo se la **versione corrente** dell'evidenza, su un controllo del sistema del tipo richiesto, è **approvata da una persona diversa da chi l'ha caricata** e non è scaduta; un'evidenza caricata ma non verificata, respinta o superata non basta, e `detail` spiega perché. Eccezione prevista da docs/analisi/04-workflow.md: le condizioni "valutazione del rischio firmata dall'owner" richiedono che la versione corrente sia stata caricata dall'owner del sistema (stato *signed*); l'approvazione della valutazione avviene con la decisione del passo (`approve`/`approve_with_conditions` la marcano `approved` con revisore = chi decide, evento `evidence.approved`). Nel workflow di onboarding la chiave della condizione al passo 7 è `risk_assessment_signed` (prima `risk_assessment_approved`) e il passo 5 richiede evidenze verificate. [NUOVO] `moduleActive` (se `false` l'attività appartiene a un presidio disattivato e `allowedActions` è vuoto). Campi aggiuntivi `gateSatisfied`, `consequenceIfIgnored`, `evidenceId`, `controlId`, `proposals[]` (proposte del Navigator collegate). `allowedActions` è calcolato per l'utente corrente: azioni di decisione solo per l'assegnatario; per le attività operative `["complete"]`; altrimenti `[]`.
- `POST /tasks/:id/complete` `{ rationale? }` *(aggiunto dal backend)* → completa un'attività operativa (`action`). Se è l'attività principale del passo corrente il gate del passo deve essere soddisfatto (altrimenti 409 `GATE_NOT_SATISFIED`) e il workflow avanza. Le attività di revisione si chiudono con `POST /evidence/:id/review`.
- `POST /tasks/:id/decision` `{ action, rationale, conditions? }` con `action` ∈ `approve | request_integration | approve_with_conditions | restrict_scope | suspend`
  - `rationale` è obbligatoria per ogni azione
  - `approve` con condizioni non soddisfatte → 409 `GATE_NOT_SATISFIED` con l'elenco in `details.unmet`
  - chi ha eseguito la valutazione non può approvarla → 403 `SEGREGATION_OF_DUTIES`
  - *backend*: `rationale` dopo trim ≥ 10 e ≤ 5.000 caratteri, altrimenti 400 `VALIDATION_ERROR`; campi non previsti → 400. Può decidere solo l'assegnatario (altrimenti 403 `FORBIDDEN`). Azione non prevista per il task → 400 `ACTION_NOT_ALLOWED`; task già chiuso → 409 `TASK_CLOSED`. Gate e segregazione valgono per `approve`, `approve_with_conditions` e `restrict_scope`. Le condizioni del gate sono **rigide** o **condizionabili** (`waivable`, docs/analisi/04-workflow.md §1.2): `approve` richiede tutte le condizioni; `approve_with_conditions` richiede `conditions` non vuoto (array di stringhe, altrimenti 400) e le sole condizioni rigide (le rigide mancanti → 409 con solo quelle in `details.unmet`); le condizionabili mancanti diventano attività con owner e scadenza (max 30 giorni nella modifica rilevante). Le `conditions` inviate dal client sono testi di condizione e non possono mai marcare soddisfatta una condizione del gate. Risposta 200: `{ decision: { id, action, rationale, conditions, decidedBy, decidedAt }, task: { id, status, outcome }, waivedConditions[], workflow: { id, status, currentStep, stepLabel } | null }`.

### Proposte del Navigator
In questo slice non c'è alcuna chiamata a modelli: le proposte sono record di esempio.
- `GET /proposals?systemId=` → `{ id, title, body, sources[], status }` con `status` ∈ `draft | accepted | dismissed` *([CAMBIA] `[]` se il presidio `navigator` non è attivo; risolvere una proposta in quel caso → 409 `MODULE_INACTIVE`)*
- `POST /proposals/:id/resolve` `{ outcome: "accepted" | "dismissed", rationale }`
  - *backend*: ogni proposta ha anche `systemId, taskId, generatedBy, createdAt, resolvedAt`. Ruoli: `caio`, `system_owner`, `compliance`; già risolta → 409 `PROPOSAL_ALREADY_RESOLVED`. Accettare registra la scelta ma non modifica dati di governance.

## Regole che il backend garantisce e il frontend non deve aggirare

1. Ogni transizione di workflow, decisione, approvazione e modifica rilevante scrive un evento nel registro append-only (chi, quando, cosa, motivazione, valori prima e dopo).
2. Un gate non soddisfatto blocca la transizione lato server, a prescindere da ciò che mostra l'interfaccia.
3. Una proposta del Navigator non modifica mai dati di governance finché una persona non la accetta.
4. Ogni indicatore viaggia con numeratore, denominatore e versione delle regole di calcolo.
