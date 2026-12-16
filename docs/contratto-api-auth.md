# Contratto API · Accesso (auth-0.1.24)

> **auth-0.1.24 (16 dicembre 2026, giro 34, contratto API 0.35.0).** Nessuna rotta nuova; cambiano due comportamenti.
>
> - **Collegamenti dalla posta dell'organizzazione, solo in modalità predefinita.** Con il governo rigoroso degli
>   accessi SPENTO, inviti e reimpostazioni partono anche dalla posta dell'organizzazione (se quella del server è
>   spenta): risposta `link: null`, `deliveredTo: "email"`. Consegna mai «pulita»: la password scelta così vale
>   `credentials_source: "email_unconfirmed"` e chi ha impostato la posta dell'organizzazione è origine delle
>   credenziali (rif. `tenant_mail`). Con il governo rigoroso ACCESO resta la regola della auth-0.1.23 qui sotto;
>   accenderlo scarta i collegamenti in coda per la posta dell'organizzazione. Codici d'attivazione: sempre e solo
>   posta del server.
> - **«Password dimenticata?» in autonomia.** `POST /auth/password/forgot` risponde sempre `204`, identico per
>   indirizzi esistenti e sconosciuti, con gli stessi limiti. Dopo la risposta, con la modalità predefinita e una
>   posta per i collegamenti, la persona (con password già scelta, senza consegne in sospeso) riceve un collegamento
>   di reimpostazione monouso valido al più 30 minuti; al più uno ogni 15 minuti (le altre richieste: sola conferma, il
>   collegamento già spedito resta valido). Il secondo fattore resta richiesto. Evento `auth.reset_link_self_service`.
>   Con il governo rigoroso, o senza posta: sola conferma, come prima.
> - Demo: l'account CAIO e amministratore è `franco.serra@alfa.example` (prima `fabio.scialanga@alfa.example`).

> **auth-0.1.23 (15 dicembre 2026, giro 33: posta in uscita dell'organizzazione, contratto API 0.34.0).** Nessuna rotta
> d'accesso cambia. Che cosa cambia attorno all'accesso:
>
> - `GET /auth/config` → `emailEnabled` resta quello della **posta del server**: prima dell'accesso l'organizzazione non
>   è nota e la risposta pubblica non deve rivelare nulla delle organizzazioni.
> - Collegamenti d'invito e di reimpostazione e codici di attivazione partono per e-mail **solo con la posta del server**
>   (`EMAIL_TRANSPORT`/`SMTP_*`), mai con la posta impostata da un'organizzazione nell'area amministrativa: il server di
>   posta dell'organizzazione lo sceglie chi amministra, che potrebbe leggerli. Senza posta del server tutto resta come
>   prima (collegamento restituito a chi lo genera, `deliveredTo: null`; con il governo rigoroso, codice a chi propone).
> - Con la posta dell'organizzazione partono invece gli avvisi (anche quelli di sicurezza sull'account) e la conferma di
>   «password dimenticata» (senza collegamento). `GET /me/notification-preferences` → `emailEnabled` vale per
>   l'organizzazione della persona.
> - L'amministratore degli accessi senza ruolo di governo (`access_admin`) può ora usare anche
>   `GET/PUT /me/notification-preferences`, `/wizard/assistant/key` e `/mail-settings` (contratto API 0.34.0).

> **auth-0.1.22 (14 dicembre 2026, giro 31: difetti Bassi della riprova del giro 30, R30-1 … R30-4; migrazione `0061`,
> conversione minima).** Tabella: `docs/sicurezza/09-chi-da-potere-a-chi.md`, sezione «Giro 31».
>
> - **R30-2.** `PUT /access-governance` `{ strict: true }`: sono revocati TUTTI i collegamenti aperti di chi governa o
>   amministra coniati a opzione spenta, compresi quelli sull'account di chi accende (nessuna eccezione; collegamenti
>   «per sé» non esistono: `CANNOT_INVITE_SELF`/`CANNOT_RESET_SELF`). L'evento `access.strict_enabled` ha in `after`
>   anche `ownLinksRevoked`.
> - **R30-3.** Conferma, respinta e annullo di una proposta di spegnimento oltre i 14 giorni → `409
>   ACCESS_MODE_PROPOSAL_EXPIRED` (non più `CONFLICT` generico né stallo). La scadenza è registrata comunque, in una
>   transazione sua (evento `access.strict_off_expired`, una volta sola).
> - **R30-4.** La proposta di spegnimento di chi non è più un amministratore attivo decade: stato `cancelled`, motivo
>   scritto, evento nuovo `access.strict_off_lapsed`; non blocca più le nuove proposte. Campo nuovo `proposerGone` in
>   `pendingOff`: quando è `true`, `canConfirm` e `canRelease` sono `false`.
> - **R30-1.** L'attesa si conta anche dall'ora di nascita scritta dal database (`created_at`, non modificabile): una
>   proposta retrodatata non si libera prima di 24 ore reali. Eventi nuovi `db.access_state_changed` (ogni cambio di
>   persona attiva/non attiva o di accesso disattivato, anche fatto fuori dalla piattaforma; `after.viaAccessPoint`).
>   Gli eventi scritti dalle funzioni del database hanno `auth_method: "database"`; quello di chiusura separa in `after`
>   `attested` (controllato dal database) e `declared` (dichiarato dall'applicazione), con `actorVerified: false`.
>   Limite dichiarato: chi ha le credenziali applicative del database è fuori dal modello.

> **auth-0.1.21 (14 dicembre 2026, giro 30: difetti della riprova 28–29, R28-1 … R28-5; migrazione `0060`, senza
> conversione dei dati).** Tabella: `docs/sicurezza/09-chi-da-potere-a-chi.md`, sezione «Giro 30».
>
> - **R28-1, nessun cambio di forma nelle API.** Esito delle proposte di spegnimento, spegnimento ed eventi
>   (`access.strict_disabled`, `access.strict_off_rejected`, `access.strict_off_cancelled`, `access.strict_off_expired`)
>   li scrive il database (funzioni `agh_access_mode_close` / `agh_access_mode_expire`), anche se chi scrive ha le
>   credenziali dell'applicazione. L'attesa senza seconda persona si controlla anche con l'orologio del database: prima
>   della fine → `403 ROLE_RELEASE_NOT_YET`. Evento nuovo `access.handover_tasks_cancelled` quando lo spegnimento annulla
>   attività «Consegnare le credenziali».
> - **R28-2.** `PUT /access-governance` `{ strict: true }`: i collegamenti aperti (invito o reimpostazione) di chi governa
>   o amministra, coniati mentre l'opzione era spenta, sono **revocati** (tranne quelli di chi accende). Usarli dopo →
>   stesso errore di un collegamento revocato; la persona riceve una consegna regolare. L'evento
>   `access.strict_enabled` ha `after.linksRevoked`.
> - **R28-3.** Proposta fatta da chi ha una **richiesta di disattivazione in attesa**: `POST
>   /role-proposals/:id/confirm` e `POST /access-governance/proposals/:id/confirm` → **`409
>   ROLE_PROPOSER_DISABLE_PENDING`**. Nelle viste (`GET /role-proposals`, `GET /access-governance` → `pendingOff`) campo
>   nuovo **`suspended: boolean`**; se `true`: `canConfirm: false` e `waitingFor` spiega perché. Se la richiesta di
>   disattivazione è annullata o respinta la proposta torna confermabile; se è confermata, la proposta decade (come
>   prima).
> - **R28-4.** Avvisi anche a **Compliance e auditor** (oltre a vertice, CAIO, amministratori), in entrambe le modalità:
>   nomine a ruoli di governo e amministrazione (`role.appointed`, proposte), cambio dell'opzione
>   (`access.strict_enabled`, `access.strict_off_proposed`, `access.strict_disabled`), riattivazioni di chi governa
>   (`user.governance_reactivated`) e l'avviso nuovo **`user.governance_disabled`** (disattivazione di chi governa o
>   amministra; urgente quando la fa una persona sola).
> - **R28-5 (console).** `npm run setup -- --vertice-nome … --vertice-email …`: il membro del vertice creato dalla
>   console **non** è amministratore degli accessi e nasce con l'origine `console_same_hand` verso l'amministratore creato
>   nella stessa esecuzione (con l'opzione accesa non è seconda persona libera per lui, né lui per il vertice, 12 mesi).
>   Il terminale avverte: «consegnaglielo di persona e non usarlo tu». Tipo di origine nuovo nelle viste delle origini:
>   `console_same_hand` («è stato creato dalla console insieme a»).

> **auth-0.1.20 (13 dicembre 2026, giro 29: «governo rigoroso degli accessi» diventa un'OPZIONE per organizzazione,
> SPENTA in partenza; migrazione `0059`, con conversione — vedi in fondo a questo riquadro).** Tabella dei casi, con una
> riga per ciascuna modalità: `docs/sicurezza/09-chi-da-potere-a-chi.md`.
>
> - **Dove si legge l'opzione.** `GET /me` → campo nuovo `strictAccessGovernance: boolean`. `GET /access-governance`
>   (amministratori degli accessi e vertice) → `{ strictAccessGovernance, changedAt, changedByName, sentence,
>   pendingOff }`; `pendingOff` è `null` oppure la proposta di spegnimento in attesa (`{ id, kind: 'strict_off', status,
>   summary, rationale, proposedById, proposedByName, proposedAt, decidedById, decidedByName, decidedAt,
>   decisionRationale, confirmers: [{ id, name }], releaseAt, expiresAt, waitingFor, canConfirm, canCancel, canRelease }`).
> - **Come si cambia.** `PUT /access-governance` (amministratore, autenticazione recente), corpo `{ strict: boolean,
>   rationale?: string }`:
>   - `strict: true` → **200** `{ status: 'applied' | 'unchanged', ...stato }`; effetto immediato; evento
>     `access.strict_enabled`; avviso agli altri amministratori e ai ruoli di governo;
>   - `strict: false` → **202** `{ status: 'pending_confirmation', proposal, ...stato }` (oppure 200 `unchanged` se è già
>     spenta). Conferma una seconda persona con le regole rigorose (amministratore o vertice, mai chi propone, non legata
>     per origine): `POST /access-governance/proposals/{id}/confirm` (secondo fattore e autenticazione recente) →
>     200 `{ proposal, proposalsLapsed, handoverTasksCancelled, ...stato }`. Senza nessuno che possa confermare:
>     `proposal.releaseAt` (72 ore), poi la stessa rotta la usa chi l'ha proposta; prima → 403 `ROLE_RELEASE_NOT_YET`
>     con `details.releaseAt`. `POST …/reject` (seconda persona ammessa), `POST …/cancel` (chi l'ha proposta), corpo
>     `{ rationale? }` → `{ proposal }`. Errori: 409 `ACCESS_MODE_PROPOSAL_PENDING` (ce n'è già una), 409
>     `ACCESS_MODE_PROPOSAL_DECIDED`, 409 `ROLE_PROPOSER_GONE`. La proposta scade dopo 14 giorni.
>   - Allo spegnimento le proposte sugli accessi in attesa **decadono** (`status: 'cancelled'`, motivo «Decaduta: governo
>     rigoroso degli accessi spento», evento `role.proposal_lapsed`) e le attività «Consegnare le credenziali» aperte si
>     annullano (esito `strict_off`). Nessuna viene applicata: se serve ancora, l'amministratore la rifà subito.
> - **Opzione SPENTA (predefinita): cosa cambia nelle risposte.**
>   - `POST /users` con ruolo di governo → **201** come per un ruolo ordinario: `user.status: 'invited'` (persona attiva),
>     `proposal: null`, `link` a chi crea (o per e-mail), **nessun codice di attivazione**, `originWarning: null`.
>   - `POST /users/{id}/role` → **200** `{ status: 'applied', direct: true, userId, from, to, sessionsClosed,
>     mfaRequired, originWarning: null }`; restano 409 `LAST_OF_ROLE_WARNING` (senza `acknowledgeUncovered`) e il
>     divieto di togliere l'ultimo CAIO. Nessun azzeramento delle credenziali.
>   - `POST /users/{id}/admin` → **200** `{ status: 'applied', direct: true, userId, admin, originWarning: null }`;
>     409 `LAST_ADMIN` per l'ultimo amministratore attivo, 409 `ADMIN_UNCHANGED`.
>   - `POST /users/{id}/invite` → **200** con `link` (o `deliveredTo: 'email'`), anche per chi governa e per chi
>     aspettava una consegna: nessuna proposta, nessun codice.
>   - `POST /users/{id}/mfa/reset`, `/disable`, `/enable` → **204** per chiunque (niente 202, niente tetto
>     `DISABLE_REQUEST_LIMIT`). `/enable` riattiva anche chi era rimasto «in attesa di conferma» (persona creata la cui
>     proposta è decaduta). Nuovo **409 `CANNOT_ENABLE_SELF`** (in entrambe le modalità).
>   - `GET /users`: `originWarning` sempre `null`; le origini restano scritte come storia ma non limitano chi decide
>     né chi conferma.
>   - Registro: nomine con `via: 'direct'` (testo «con effetto immediato (governo rigoroso degli accessi spento)»);
>     avviso (urgente se dà potere) agli altri amministratori, al CAIO e al vertice.
>   - Restano sempre, in entrambe le modalità: secondo fattore e autenticazione recente per gli atti sensibili, nessuno
>     agisce sul proprio account, almeno un amministratore attivo, separazione dei compiti nelle decisioni di governo
>     (qualifiche come DPO comprese), isolamento fra organizzazioni, limiti di frequenza, registro ed eventi di sicurezza.
> - **Opzione ACCESA:** tutto come in auth-0.1.19 qui sotto.
> - **Persona solo «amministratore degli accessi»** (`access_admin`): può usare anche `/access-governance*` e
>   `GET /onboarding`.
> - **Migrazione `0059` (conversione).** Tutte le organizzazioni esistenti partono con l'opzione SPENTA. Le proposte
>   sugli accessi in attesa diventano `cancelled` (motivo «Decaduta: governo rigoroso degli accessi non acceso
>   (migrazione 0059)», evento `role.proposal_lapsed` con attore «Sistema»); le attività «Consegnare le credenziali»
>   aperte si annullano. Le persone create in attesa di conferma restano inattive: l'amministratore le riattiva con un
>   clic (`/enable`, 204). Chi vuole la doppia conferma la riaccende con `PUT /access-governance`.

> **auth-0.1.19 (13 dicembre 2026, giro 28 — oggi vale solo con il governo rigoroso degli accessi ACCESO: T-236, T-237, T-238, T-239; migrazione `0058`, nessuna conversione di dati —
> si allarga solo il vincolo sui tipi di proposta con `enable`).** Tabella dei casi: `docs/sicurezza/09-chi-da-potere-a-chi.md`.
>
> - **Codice di attivazione anche per creazione e nuovo collegamento di chi governa (T-236).**
>   - `POST /role-proposals/{id}/confirm` di una proposta `create` (persona nuova con ruolo di governo) o `invite`
>     (nuovo collegamento per chi governa o amministra, con o senza password) risponde come una promozione con
>     azzeramento: `link`, `expiresAt`, `purpose` (`invite` | `reset`), `deliveredTo: 'confirmer'` **e**
>     `credentialHandover` con `reset: false` e `activationCode: { required: true, via: 'proposer' | 'email', holderName, how }`.
>     Il collegamento da solo dà 400 `ACTIVATION_CODE_REQUIRED`.
>   - **Dove chi propone legge il codice:** come per le promozioni, `POST /role-proposals/{id}/activation-code` (corpo
>     `{}`, autenticazione recente) → `{ code, userId, userName, expiresAt, linkHolderName, sentence }`; una sola volta.
>     Il pulsante «Leggi il codice» compare quando `proposal.handover.status === 'waiting'`, `codeVia === 'proposer'`,
>     `!codeShown` e `codeHolderId` è l'utente. Avviso `auth.activation_code_ready` a chi propone.
>   - Se chi propone non è più attivo alla conferma: `deliveredTo: 'none'`, `link: null`, attività «Consegnare le credenziali».
>   - `proposal.credentials` per le proposte `create` e `invite`: `newLinkTo: 'confirmer'`, `codeTo: 'proposer' | 'email'`.
>   - Solo le proposte liberate dopo l'attesa (nessun'altra persona con titolo) danno il collegamento a chi le ha
>     fatte senza codice (`deliveredTo: 'proposer_after_wait'`, invariato).
>   - **Invio delle e-mail acceso e indirizzo confermato dalla persona** (e nessuna consegna in sospeso): il collegamento
>     intero parte solo per e-mail alla persona, come prima (`deliveredTo: 'email'`, `link: null`, nessun codice,
>     `proposal.credentials.newLinkTo: 'email'`, `codeTo: 'none'`; anche `POST /users/{id}/invite` risponde
>     `deliveredTo: 'email'`). Con l'indirizzo **non** confermato il collegamento non parte più per e-mail (sarebbe
>     tornato a chi l'ha scelto): collegamento a chi conferma e codice a chi propone.
>   - Origini: chi riceve il collegamento (rif. = id della proposta) e chi tiene il codice (rif. `handover:{id}:code`)
>     sono origine dell'account per le decisioni; solo la metà del collegamento conta anche per chi può confermare.
> - **Seggio mai attivato.** Una persona creata dall'applicazione che non ha mai impostato la password non decide e
>   non riceve attività. La sua disattivazione è immediata (204) anche per chi governa (nel registro `neverActivated: true`).
> - **Riattivazione in due persone (T-237).** `POST /users/{id}/enable` per chi governa o amministra → **202**
>   `{ status: 'pending_confirmation', proposal }` con `proposal.kind: 'enable'`; si conferma come le altre proposte
>   (`POST /role-proposals/{id}/confirm`). Chi non governa: 204 come prima. Senza nessun'altra persona con titolo,
>   `releaseAt` dopo 72 ore e la libera chi l'ha proposta.
> - **Tetto alle richieste di disattivazione (T-238).** `POST /users/{id}/disable` per chi governa o amministra:
>   - risposta 202 con il campo nuovo `sessionsAlreadySuspended: boolean`. Le sessioni (e i dispositivi riconosciuti)
>     si chiudono solo alla prima richiesta delle 24 ore per quella persona;
>   - oltre 5 richieste **non confermate** (annullate, respinte, decadute o in attesa) in 24 ore per la stessa persona, o 10
>     per chi chiede: **429 `DISABLE_REQUEST_LIMIT`** con
>     intestazione `Retry-After` (secondi) e `details: { scope: 'target' | 'proposer', limit, windowHours: 24, retryAfterSeconds }`.
>     Il testo dice che cosa fare (far confermare la richiesta in attesa).
> - **Attività «Consegnare le credenziali» (T-239).** `POST /tasks/{id}/complete` → **409 `COMPLETE_FROM_OBJECT`** con il
>   testo che spiega come chiedere il nuovo collegamento; nell'elenco delle attività non c'è il pulsante «completa».
>   L'attività si chiude da sola quando la persona imposta la password.
>   - `POST /users/{id}/invite` per chi aspetta la consegna, chiesto da un amministratore legato: 409
>     `HANDOVER_LINK_NOT_YOURS` **solo se** esiste un amministratore libero; `details.freeAdmins: [{ id, name }]` dice chi.
>     Se non esiste, la richiesta in due persone parte (200, `pending_confirmation`) e chi chiede terrà il codice.
> - **Proposta di chi è poi disattivato.** Alla disattivazione le sue proposte in attesa diventano `cancelled`
>   (evento `role.proposal_lapsed`). Una conferma arrivata comunque: **409 `ROLE_PROPOSER_GONE`**.

> **auth-0.1.18 (13 dicembre 2026, giro 27, T-235; migrazione `0057`, nessuna conversione di dati).**
> La tabella completa dei casi è in `docs/sicurezza/09-chi-da-potere-a-chi.md`.
>
> - **`proposal.credentials` (giro 27):** `newLinkTo` vale ora solo `'confirmer'` o `'none'` (il collegamento non va
>   più per e-mail); campo nuovo `codeTo: 'proposer' | 'email' | 'none'` dice dove andrà il codice di attivazione. Per le
>   proposte `kind: 'invite'` (nuovo collegamento a chi aspetta la consegna) vale `newLinkTo: 'confirmer'`. `sentence` lo dice in parole.
>
> - **Consegna a conoscenza divisa (T-235).** Quando una promozione azzera le credenziali, il collegamento nuovo da solo
>   **non apre l'account**: serve anche un **codice di attivazione** monouso (`XXXX-XXXX-XXXX`, circa 59 bit).
>   - **`POST /role-proposals/{id}/confirm`.** `credentialHandover` vale `null`, oppure:
>     `{ reset: true, deliveredTo: 'confirmer' | 'none', link (string|null), expiresAt (string|null), sessionsClosed,
>     heldBy: string[], activationCode: { required: true, via: 'proposer' | 'email', holderName: string|null, how: string } | null,
>     taskId?, why? }`.
>     - Il collegamento va **sempre a chi conferma**, anche con l'invio delle e-mail acceso: `deliveredTo: 'email'` non
>       esiste più per la consegna.
>     - Con `via: 'proposer'` il codice lo legge **chi ha proposto** (`holderName`). Con `via: 'email'` (indirizzo confermato
>       dalla persona e invio acceso) il codice parte per e-mail alla persona. Il codice **non compare mai** in questa
>       risposta.
>     - `deliveredTo: 'none'` con `link: null` e `activationCode: null` vuol dire che chi ha proposto non è più attivo:
>       non si consegna nulla e nasce l'attività `credentials_handover` (`taskId`, `why`).
>     - `how` è la frase pronta da mostrare a chi conferma.
>   - **Nuova rotta `POST /role-proposals/{id}/activation-code`** (corpo `{}`, sessione e autenticazione recente). La
>     chiama **chi ha proposto**, che legge così il codice **una sola volta**:
>     `200 { code, userId, userName, expiresAt, linkHolderName, sentence }`.
>     - `sentence` è la frase pronta («Dai questo codice di persona a … non a …»).
>     - `404 ACTIVATION_CODE_NOT_YOURS`: chi chiede non tiene il codice (vale anche per chi ha confermato).
>     - `409 ACTIVATION_CODE_ALREADY_SHOWN`: già letto. Per un codice nuovo serve una nuova consegna.
>     - `409 ACTIVATION_CODE_NOT_VALID`: collegamento usato, annullato o scaduto.
>     - Avviso a chi ha proposto: `event: 'auth.activation_code_ready'`, urgente, titolo «Credenziali di …: leggi il codice
>       di attivazione». Dice dove leggere il codice, senza il codice.
>   - **Dove trova il codice chi propone:** in `GET /role-proposals` ogni proposta ha `handover`, che vale `null` oppure
>     `{ status: 'waiting'|'used'|'locked'|'replaced'|'expired', linkHolderName, codeVia, codeHolderId, codeHolderName,
>     codeShown, codeFailures, expiresAt }`. Il pulsante «Leggi il codice» va mostrato quando
>     `handover.codeVia === 'proposer' && handover.codeHolderId === me && !handover.codeShown && handover.status === 'waiting'`.
>   - **`GET /auth/password/token/{token}`** ha in più `activationCode: { required: true, via, holderName } | null`.
>     Quando non è nullo, la pagina «Imposta la password» mostra il campo «Codice di attivazione» e dice da chi arriva:
>     «te lo dà {holderName}» oppure «è arrivato per e-mail».
>   - **`POST /auth/password/reset`** accetta in più `activationCode` (stringa, maiuscole/minuscole, spazi e trattini
>     indifferenti).
>     - `400 ACTIVATION_CODE_REQUIRED` (`details.via`): manca il codice.
>     - `400 ACTIVATION_CODE_INVALID` (`details.attemptsLeft`): codice sbagliato.
>     - `409 ACTIVATION_CODE_LOCKED`: al quinto errore il collegamento si annulla, con l'evento di sicurezza
>       `auth.activation_code_locked` e un avviso urgente ai ruoli di governo.
>     - Il collegamento non si consuma finché il codice non è giusto.
> - **`POST /users/{id}/invite` per chi aspetta il collegamento nuovo** (`credentialsHandoverPending`). Ora è **sempre una
>   proposta in due persone**: `200 { status: 'pending_confirmation', proposal (kind 'invite'), link: null,
>   deliveredTo: 'confirmer', activationCode: { via: 'proposer', holder: 'you' } }`. Alla conferma il collegamento va a
>   chi conferma e il codice a chi l'ha chiesta. `409 HANDOVER_LINK_NOT_YOURS` resta per chi è legato.
> - **Disattivazione di chi governa o amministra** (CAIO, vertice, Compliance, auditor, amministratori).
>   - `POST /users/{id}/disable` → **`202 { status: 'pending_confirmation', proposal (kind 'disable'), sessionsClosed }`**.
>     Le sessioni della persona si chiudono **subito** (emergenza); la disattivazione vale alla conferma di una seconda
>     persona (`POST /role-proposals/{id}/confirm`).
>   - Se nell'organizzazione non c'è nessun'altra persona con titolo: `proposal.releaseAt` (72 ore). La persona può
>     annullarla da «Il mio accesso» (`GET /me/credential-requests` ora elenca anche `kind: 'disable'`), e dopo l'attesa
>     la libera chi l'ha proposta.
>   - Le persone con ruolo ordinario si disattivano ancora subito (`204`).
>   - `changeText`: «disattivare l’accesso di {nome} ({ruolo})».
> - **Chi ha disattivato da sola l'ultima seconda persona** (dopo l'attesa, o prima del giro 27) non riapre più la
>   modalità «nessuna seconda persona»: le sue proposte restano in attesa anche dopo 90 giorni.
> - **Eventi nuovi del registro** in «Sicurezza»: `auth.activation_code_locked`, `auth.activation_code_shown`,
>   `auth.handover_not_delivered`, `auth.sessions_suspended`, `role.disable_confirmed`; tra gli accessi
>   `auth.activation_code_invalid`.
> - **Cambio dell'indirizzo e-mail:** nessuna rotta (non è cambiato nulla, lo si scrive per completezza).

> **auth-0.1.17 (12 dicembre 2026, giro 26, T-233 e T-234; migrazione `0056`, conversione di dati dichiarata).**
> Tabella completa dei casi: `docs/sicurezza/09-chi-da-potere-a-chi.md`.
>
> - **Proposte senza chi possa confermarle (T-234 a).** Se nell'organizzazione esistono altri amministratori attivi o
>   membri del vertice, ma sono tutti legati per origine a chi propone o alla persona, o aspettano il collegamento nuovo,
>   `POST /users/{id}/role`, `POST /users/{id}/admin`, `POST /users` (ruolo di governo) e le richieste sulle credenziali
>   rispondono **`202 pending_confirmation`** con `proposal.confirmers: []` e `proposal.waitingFor.reason` («… sono
>   seconde persone attive ma sono legate…»); avviso urgente ai ruoli di governo. **Mai più `200 applied` con
>   `noSecondPerson: true` in questo caso**: il periodo di attesa vale solo se non esiste nessun'altra seconda persona attiva.
> - **Legame di consegna (T-234 b).** Chi riceve il collegamento nuovo dopo un azzeramento diventa origine della persona
>   (`link_delivered`, riferimento `handover:<proposta>`): conta per le DECISIONI, **non** per chi può confermare le
>   nomine. Chi ha confermato una promozione può quindi confermare le proposte della persona promossa.
> - **E-mail a un indirizzo scelto da altri (T-233).** Aprire un collegamento spedito per e-mail **non conferma più
>   l'indirizzo**. Le credenziali sono «pulite» (nessun azzeramento alla promozione) solo se la password viene dal
>   collegamento di consegna o da un'e-mail a un indirizzo **già confermato dalla persona**. `POST /me/email/confirm` →
>   `409 EMAIL_NOT_CONFIRMABLE` da ogni sessione nata da credenziali che un altro conosce o poteva conoscere (collegamento
>   tornato, e-mail a un indirizzo non confermato): in pratica l'indirizzo si conferma dopo un collegamento di consegna.
>   La migrazione 0056 azzera le conferme già registrate (tranne per chi ha credenziali di consegna).
> - **`credentials.sentence`** dice sempre chi ha creato la persona («Creata da … il …» oppure «Creata da riga di comando
>   o dai dati iniziali») e chi ne ha scelto l'indirizzo («Indirizzo e-mail scelto da …, NON confermato dalla persona»).
> - **`POST /users/{id}/invite`** per una persona in attesa del collegamento nuovo: `409 HANDOVER_LINK_NOT_YOURS` anche
>   per chi è legato a una persona che ne ha avuto le credenziali (per esempio un'altra creatura di chi l'ha creata).


> **auth-0.1.16 (12 dicembre 2026, giro 25, T-232; migrazione `0055`, nessuna conversione di dati).**
>
> - **Credenziali nuove a chi riceve un potere di governo.** Quando diventa effettivo un ruolo di governo (CAIO, vertice,
>   Compliance, auditor) o l'amministrazione degli accessi, e le credenziali della persona sono passate da altre persone
>   (creazione o invito con il collegamento tornato a chi agisce, reimpostazione, collegamento consegnato, liberazione
>   dopo l'attesa; **qualunque età**: chi ha scelto una password la conosce ancora), nella stessa transazione si azzerano
>   password, secondo fattore, codici di recupero, dispositivi riconosciuti, sessioni (`revoked_reason:
>   'credentials_handover'`) e collegamenti in sospeso. Unica eccezione: password impostata con un collegamento spedito
>   per e-mail all'indirizzo della persona, o con il collegamento nuovo di un azzeramento precedente.
>   - `POST /role-proposals/{id}/confirm` → in più **`credentialHandover`**: `null`, oppure `{ reset: true, deliveredTo:
>     'confirmer' | 'email', link (stringa, solo con 'confirmer', una volta), expiresAt, sessionsClosed, heldBy: string[] }`.
>     Il collegamento va **a chi conferma** (lo consegna di persona; diventa origine `link_delivered`) oppure **per e-mail**
>     se l'indirizzo è confermato dalla persona e l'invio è acceso. **Mai a chi ha proposto.**
>   - `POST /users/{id}/role` e `POST /users/{id}/admin` applicati con il periodo di attesa (nessuna seconda persona) →
>     `credentialHandover: { reset, deliveredTo: 'none', taskId, … }` o `null`: nessun collegamento a nessuno; nasce
>     l'attività `credentials_handover` (vedi `contratto-api.md` 0.27.0).
>   - Lo stesso azzeramento alla **riattivazione** (`POST /users/{id}/enable`) di chi governa o amministra e alla conferma
>     di una **qualifica** (DPO, legale, proprietà industriale), senza collegamento a chi agisce.
>   - Fino al collegamento nuovo la persona non entra e non esercita il ruolo (nessuna decisione, nessuna conferma).
> - **Trasparenza per chi conferma**: ogni proposta (`GET /role-proposals`, e la risposta di creazione) ha
>   **`credentials`**: `{ createdByName, createdAt, linkReceivedBy: [{ name, kind, at }], emailConfirmed, resetOnConfirm,
>   newLinkTo: 'confirmer' | 'email' | 'none', sentence }`. `sentence` è la frase pronta («Creata da … il …. Hanno avuto
>   in mano le sue credenziali: …. L'indirizzo e-mail NON è confermato…. Alla conferma le sue credenziali saranno azzerate …
>   e il nuovo collegamento andrà a chi conferma, che lo consegna di persona: mai a chi propone.»): mostrarla sopra il
>   pulsante «Conferma». La stessa frase è nella notifica alle seconde persone.
> - **`GET /users`**: in ogni riga `credentialsHandoverPending` (booleano: credenziali azzerate, in attesa del collegamento
>   nuovo) e `credentialsHeldBy` (`string[] | null`, solo per chi governa o amministra: chi altro ha avuto in mano le sue
>   credenziali). Mostrare come avviso: «Le credenziali sono passate da: …».
> - **`POST /users/{id}/invite`** per una persona in attesa del collegamento nuovo, chiesto da chi è legato a lei o a chi
>   l'ha nominata → **`409 HANDOVER_LINK_NOT_YOURS`**.
> - **`POST /me/email/confirm`** → **`409 EMAIL_NOT_CONFIRMABLE`** (`details.credentialsSource`) se la password viene da un
>   collegamento consegnato a un'altra persona: l'indirizzo si conferma solo con un collegamento spedito a quell'indirizzo
>   (invio acceso) o con il collegamento nuovo dell'azzeramento. **Con l'invio delle e-mail spento** chi è entrato con un
>   collegamento tornato a chi l'ha creato resta «indirizzo non confermato».
> - Organizzazione con il solo amministratore degli accessi: il primo vertice creato da lui nasce in attesa ma il suo
>   collegamento **non si libera** a lui (resta in attesa di una seconda persona); percorso dichiarato in
>   `backend/README.md` (il primo vertice lo crea chi gestisce il server con il comando di primo avvio).


> **auth-0.1.15 (12 dicembre 2026, giro 24, T-230 e T-231; migrazione `0054`, nessuna conversione di dati).**
>
> - **Amministratore degli accessi senza ruolo di governo**: `role: 'access_admin'` (in `GET /me`, `GET /users`,
>   `POST /users`, `POST /users/{id}/role`). Usa solo le rotte di accesso, persone, nomine, credenziali, avvisi, eventi di
>   sicurezza e le attività affidate a lui; ogni altra rotta → `403 ACCESS_ADMIN_ONLY`. Il comando di primo avvio
>   `npm run auth:create-admin` lo crea per difetto (con `--role <ruolo>` resta possibile un altro ruolo, con avviso).
> - **`originWarning`** (stringa o `null`): in ogni riga di `GET /users` (valorizzato sulla riga di un amministratore degli
>   accessi che ha anche un ruolo diverso da `access_admin`) e nelle risposte di `POST /users`, `POST /users/{id}/role`,
>   `POST /users/{id}/admin` (riferito a chi agisce): «Le persone che crei o nomini non potranno decidere sulle tue
>   richieste per 12 mesi, e tu sulle loro: usa un amministratore degli accessi dedicato, senza ruolo di governo.»
>   Mostrarlo così com'è, vicino al pulsante «Aggiungi persona» e nella conferma della nomina.
> - **Indirizzo confermato dalla persona (T-231)**: `emailConfirmed` (booleano) in ogni riga di `GET /users` e in
>   `GET /me` (`null` con l'accesso dimostrativo). Nuova **`POST /me/email/confirm`** (corpo `{}`, solo con una sessione
>   vera, altrimenti `403`; anti-CSRF come sempre) → `200 { emailConfirmed: true, alreadyConfirmed }`, evento
>   `auth.email_confirmed`. Finché l'indirizzo non è confermato, un collegamento d'invito o di reimpostazione spedito **per
>   e-mail** conta come origine verso chi ha scelto l'indirizzo (chi ha creato la persona): per 12 mesi i due non decidono
>   l'uno sulle richieste dell'altro. **Cambi per il frontend:** al primo accesso, se `emailConfirmed === false`, chiedere
>   «Questo è il tuo indirizzo e-mail? …» con un pulsante «Sì, è il mio» (`POST /me/email/confirm`); in «Persone e accessi»
>   un segno «indirizzo non confermato». Il cambio di indirizzo da «Il mio accesso» (conferma sul nuovo, avviso sul
>   vecchio) **non c'è ancora**.
> - `GET /role-proposals` e `GET /me/credential-requests` non scrivono più: le proposte oltre i 14 giorni le chiude il giro
>   automatico; nel frattempo la prima le mostra con `status: 'expired'`, la seconda non le elenca.

> **auth-0.1.14 (12 dicembre 2026, giro 22; migrazione `0052`, nessuna conversione di dati).**
> - **Codice di recupero (T-227).** `POST /auth/reauthenticate` con un **codice di recupero** al posto del codice
>   dell'app rende recente l'autenticazione (azioni forti) ma **non** prova il secondo fattore della sessione: la
>   conferma delle nomine resta `403 MFA_REQUIRED_TO_CONFIRM` `details.reason: 'session_without_mfa'` finché la
>   persona non si riautentica con il codice dell'app. Il registro `auth.reauthenticated` riporta `method: 'totp' | 'recovery'`.
> - **Origini (T-228).** Diventa «origine» solo chi compie un atto che può dargli il controllo dell'account o del
>   ruolo: creazione con un ruolo, nomina o cambio di ruolo, collegamento di invito o reimpostazione che torna a chi lo
>   genera, cambio dell'e-mail di un altro. Non lo sono l'azzeramento del solo secondo fattore e l'invito o la
>   reimpostazione consegnati per e-mail (`deliveredTo: 'email'`); un azzeramento seguito entro 72 ore dallo stesso
>   autore da un atto dell'elenco conta. Dettagli e testo per le schermate in `contratto-api.md` 0.24.0.
> - **Nomine senza seconda persona.** L'attesa non scende mai sotto 24 ore (`ROLE_WAITING_HOURS` minimo 24).

> **auth-0.1.13 (11 dicembre 2026, giro 21; migrazione `0051`, nessuna conversione di dati).**
> - **Conferme in due persone con una sessione che ha provato il codice.** Non basta che l'account abbia il secondo
>   fattore: la SESSIONE deve averlo provato (accesso con il codice dell'app, attivazione del secondo fattore o
>   `POST /auth/reauthenticate` con password e codice). Altrimenti `403 MFA_REQUIRED_TO_CONFIRM` con
>   `details.reason: 'session_without_mfa'`, `details.how: 'POST /auth/reauthenticate con password e codice'`. Le
>   sessioni aperte prima della migrazione e gli accessi con un codice di recupero non valgono per confermare.
> - **Avvisi di sicurezza alla persona interessata.** Azzeramento del secondo fattore da parte di un amministratore
>   (`auth.mfa_reset`), cambio della password (`auth.password_changed`), reimpostazione con collegamento
>   (`auth.password_reset`): avviso urgente in piattaforma **sempre**; e-mail con l'invio acceso qualunque sia la
>   preferenza (anche «nessuna»), come gli altri eventi di sicurezza. Testi fissi, nessun collegamento d'accesso.
> - **Origini nei due versi** per le nomine e le conferme (vedi `contratto-api.md` 0.23.0).

> **auth-0.1.12 (10 dicembre 2026, invio delle e-mail; migrazione `0043`, nessuna conversione di dati).**
> L'invio è **spento** finché chi installa non configura SMTP (`backend/README.md`, «Invio delle e-mail»): con l'invio
> spento tutto resta come nella auth-0.1.11. Con l'invio acceso:
> - **`GET /auth/config`** ha in più **`emailEnabled: boolean`** (nessun altro dettaglio della configurazione).
> - **Collegamenti d'invito e di reimpostazione alla sola persona interessata.** `POST /users` (ruolo ordinario),
>   `POST /users/:id/invite` (ruolo ordinario) e `POST /role-proposals/:id/confirm` (persona nuova o nuovo
>   collegamento di un ruolo di governo, anche liberato dopo l'attesa) rispondono **`link: null`, `deliveredTo:
>   'email'`** (con `expiresAt` e `purpose` come prima): il collegamento parte per e-mail all'indirizzo d'accesso della
>   persona e **non si mostra a nessuno**, né a chi invita né a chi conferma. Proposta e conferma di una seconda persona,
>   attese, legami d'origine (anche `link_delivered` di chi conferma), limiti degli inviti, token monouso e scadenze
>   restano **identici**: cambia solo il canale. Nel registro: `auth.invite_issued` / `auth.reset_link_issued` con
>   `after.deliveredTo: 'email'`; dopo una conferma `auth.access_link_emailed` (al posto di
>   `auth.invite_shown_to_confirmer` / `auth.invite_released_after_wait`). Un collegamento usato, annullato o
>   sostituito prima dell'invio non parte.
> - **Preferenze**: **`GET /me/notification-preferences`** e **`PUT /me/notification-preferences`** `{ email: 'urgent' |
>   'daily' | 'all' | 'none' }` (corpo stretto, sempre le proprie) → `200 { email, emailEnabled, securityAlwaysSent:
>   true }`; predefinita `urgent`. `urgent`: avvisi urgenti; `daily`: urgenti subito, gli altri in un riepilogo al
>   giorno; `all`: tutti; `none`: nessuno. Gli avvisi di **sicurezza** (nomine e ruoli `role.*`, accessi `auth.*`,
>   `user.role_changed`, `user.governance_reactivated`, `user.last_of_role_disabled`, catena del registro) partono
>   **sempre**, anche con `none`.
> - **`GET /notifications`**: ogni avviso ha in più **`emailed: boolean`** (mandato anche per e-mail).
> - **`POST /auth/password/forgot`**: risposta identica (`204`) per indirizzi esistenti e no; se l'account esiste, dopo la
>   risposta una conferma per e-mail **senza collegamento** (al più una all'ora). Il collegamento lo genera chi
>   amministra, come prima (per chi governa con la seconda persona). Nessun collegamento di reimpostazione «fai da te».
> - **Testi delle e-mail**: solo «hai un avviso / un'attività su …» con una categoria generata dal server e il
>   collegamento alla pagina (indirizzo da `APP_BASE_URL`, mai dall'intestazione Host); mai titoli o testi delle
>   persone, racconti del Wizard o nomi di chi segnala; testo semplice, oggetto su una riga, riga «Perché ricevi questa
>   e-mail». Eventi `email.sent` / `email.failed` nel registro (mai collegamento né indirizzo).
>
> **Cambi per il frontend (auth-0.1.12):** leggere `emailEnabled` da `GET /auth/config`; con `deliveredTo: 'email'`
> non mostrare il campo del collegamento ma «Abbiamo mandato l'invito a {e-mail}. Vale fino al …» (anche dopo una
> conferma: «Mandato a {e-mail}»; chi conferma non vede più il collegamento); togliere le frasi «finché l'invio
> automatico delle e-mail non è attivo…» e «Per ora la piattaforma non manda e-mail» quando `emailEnabled`; «Password
> dimenticata»: «Se l'indirizzo è registrato riceverai un'e-mail di conferma; il collegamento te lo manda chi
> amministra gli accessi»; in «Il mio accesso» la scelta «Mandami per e-mail: solo le cose urgenti (predefinito) · un
> riepilogo al giorno · tutto · niente» (`GET/PUT /me/notification-preferences`), con accanto «gli avvisi di sicurezza
> arrivano sempre»; nella campanella «mandato anche per e-mail» quando `emailed`. Non c'è (ancora) un «Manda di nuovo»
> diverso dal nuovo collegamento (`POST /users/:id/invite`) né l'annullamento da e-mail.

> **auth-0.1.11 (9 dicembre 2026, giro 20, T-215…T-218; migrazione `0039`, nessuna conversione di dati).**
> Principio: chi ha messo le mani sulle credenziali o sul ruolo di un account ne è **origine** (12 mesi per anello, a
> catena); un account non conferma, non verifica e non decide mai dove una sua origine è parte in causa o proponente.
> - **Credenziali di chi governa in due persone (T-218).** Per una persona con ruolo di governo o amministratore:
>   `POST /users/:id/invite` → sempre `200 { status: 'pending_confirmation', proposal, link: null, deliveredTo:
>   'confirmer' }` (mai più il collegamento a chi lo chiede); **`POST /users/:id/mfa/reset`** → **`202 { status:
>   'pending_confirmation', proposal }`** (prima `204`), il secondo fattore si azzera alla conferma. Ruoli ordinari: come
>   prima (`200` con il collegamento a chi invita, `204` per l'azzeramento), ma chi lo fa diventa origine dell'account.
> - **Nessuna terza persona.** Se nessuno può confermare e nessuna seconda persona ammessa c'è stata negli ultimi 90
>   giorni (`SECOND_PERSON_LOOKBACK_DAYS`): la richiesta sulle credenziali resta ferma 72 ore (`proposal.releaseAt`),
>   con avviso urgente alla persona interessata (`role.credential_reset_requested`) e a vertice, CAIO e amministratori.
>   La persona interessata la annulla con un clic: **`POST /role-proposals/:id/cancel`** (nuovo, qualunque sessione vera
>   della persona interessata o di chi ha proposto) → `200 { proposal }` (`cancelled`, avviso urgente
>   `role.proposal_cancelled_by_target`). Le sue richieste in attesa: **`GET /me/credential-requests`** (nuovo) →
>   `{ items: [proposal + canCancel] }`. Dopo l'attesa chi ha proposto la libera con `POST /role-proposals/:id/confirm` →
>   `proposal.status: 'released'`, `deliveredTo: 'proposer_after_wait'`, e diventa origine dell'account; prima → `403
>   ROLE_RELEASE_NOT_YET` (`details.releaseAt`).
> - **`POST /users`** con un ruolo di governo e senza seconda persona: il ruolo vale con il periodo di attesa, ma
>   **`link: null`, `deliveredTo: 'confirmer'`**, `proposal` = richiesta di collegamento con l'attesa (non c'è più
>   `deliveredTo: 'proposer_no_second_person'`).
> - **T-217.** La modalità «nessuna seconda persona» (applicazione immediata con attesa) vale solo se negli ultimi 90
>   giorni non c'è stata una seconda persona ammessa (anche disattivata o uscita dal vertice o dal flag). Altrimenti, e
>   quando la persona interessata è essa stessa l'ultima che potrebbe confermare, la proposta **resta in attesa**:
>   `202` con `proposal.confirmers: []` e **`proposal.waitingFor: { reason, todo }`** (perché e che cosa fare).
> - **Chi conferma** (`confirmers`): mai legato per origine, in un verso o nell'altro, a chi propone o alla persona
>   interessata. Con **`ROLE_CONFIRM_REQUIRE_MFA`** (acceso **sempre**, in ogni ambiente) serve il secondo fattore attivo e
>   un'autenticazione recente: altrimenti `403 MFA_REQUIRED_TO_CONFIRM` con il messaggio che dice come attivarlo.
> - **Scadenza.** Una proposta non decisa scade dopo 14 giorni (`ROLE_PROPOSAL_EXPIRY_DAYS`): `status: 'expired'`,
>   evento `role.proposal_expired`, avviso a chi l'ha fatta; confermarla dopo → `409 ROLE_PROPOSAL_DECIDED`.
> - **Proposta** (`GET /role-proposals`, risposte): `kind` anche `'mfa_reset'`; `status` anche `'expired' |
>   'released'`; campi nuovi `releaseAt`, `releasedToId`, `expiresAt`, `waitingFor`, `decisionRationale`; negli elenchi
>   anche `canRelease`.
> - **Avvisi**: `role.proposal_rejected` porta nel corpo `«Motivo: …»`; nuovi `role.proposal_expired`,
>   `role.credential_reset_requested`, `role.proposal_cancelled_by_target`, `user.governance_reactivated`.
> - **Riattivazione** (`POST /users/:id/enable`): resta immediata (`204`) perché non consegna credenziali (tornano
>   password e secondo fattore della persona, i dispositivi riconosciuti restano revocati); per chi governa o
>   amministra avviso urgente alla persona e al gruppo di governo.
>
> **Cambi per il frontend (auth-0.1.11):** gestire `202` su `mfa/reset`; mostrare `waitingFor.reason`/`todo` e
> `releaseAt`/`expiresAt` sulle proposte; il pulsante «Annulla» per la persona interessata (`POST
> /role-proposals/:id/cancel`, elenco da `GET /me/credential-requests`); «Libera il collegamento» quando `canRelease`;
> il codice `MFA_REQUIRED_TO_CONFIRM`; nessun ramo per `deliveredTo: 'proposer_no_second_person'` (sostituito da
> `'confirmer'` o `'proposer_after_wait'`).

> **auth-0.1.10 (9 dicembre 2026, giro 19, T-210 / T-214: ruoli di governo in due persone; migrazione `0038`).**
> Ruoli di governo e di controllo: `caio`, `board`, `compliance`, `auditor`; in più il flag di amministratore degli
> accessi. Punto unico `backend/src/domain/role-governance.ts`.
> - **Due persone.** Creazione, nomina e revoca di un ruolo di governo, e ogni cambio del flag di amministratore, sono una
>   **proposta** di un amministratore che vale solo con la **conferma** di una seconda persona ammessa: un altro
>   amministratore degli accessi o un membro del vertice, attivo; mai chi propone, mai la persona interessata, mai chi è
>   nel periodo di attesa di una propria nomina (anche nel database: `CHECK` su `role_proposals`).
>   **Senza una seconda persona ammessa** il cambio vale subito con un **periodo di attesa** di 72 ore
>   (`ROLE_WAITING_HOURS`): in quel tempo la persona è parte in causa di ogni decisione del punto unico (non decide
>   riduzioni, non approva) e chi ha un ruolo di governo riceve un avviso urgente. `npm run create-admin` resta la via
>   del primo avvio.
> - **`POST /users`** con un ruolo di governo → `201 { user: { …, status: 'pending_confirmation' }, proposal, link: null,
>   expiresAt: null, purpose: 'invite', deliveredTo: 'confirmer', mfaRequired: true }`: la persona è creata **non
>   attiva** e **il collegamento non torna a chi invita**. Senza seconda persona → `201 { user, proposal: null, link,
>   expiresAt, deliveredTo: 'proposer_no_second_person', waitingUntil }`. Ruolo ordinario → come prima, con in più
>   `proposal: null, deliveredTo: 'inviter'`.
> - **`POST /users/:id/role`** `{ role, rationale, acknowledgeUncovered? }`: se il ruolo di partenza o di arrivo è di
>   governo → **`202 { status: 'pending_confirmation', proposal }`** (nulla cambia finché non si conferma); senza seconda
>   persona → `200 { status: 'applied', …, waitingUntil, noSecondPerson: true }`. Ruoli ordinari → `200` come prima, con
>   in più `status: 'applied'`.
> - **`POST /users/:id/admin`** (nuovo) `{ admin: boolean, rationale }` → `202 { status: 'pending_confirmation', proposal }`
>   o `200 { status: 'applied', userId, admin, waitingUntil, noSecondPerson: true }`. Autenticazione recente; mai sul
>   proprio account (`409 CANNOT_CHANGE_OWN_ROLE`); `409 USER_DISABLED`, `409 NO_ACCOUNT`, `409 ADMIN_UNCHANGED`, `409
>   LAST_ADMIN` (togliere l'unico amministratore).
> - **`POST /users/:id/invite`** per una persona con ruolo di governo o amministratore → `200 { status:
>   'pending_confirmation', proposal, link: null, deliveredTo: 'confirmer' }`; il collegamento lo vede chi conferma.
> - **`GET /role-proposals`** (nuovo; amministratori e vertice, sessione vera) → `200 { items: [{ id, kind: 'create' |
>   'role' | 'admin' | 'invite', status: 'pending' | 'confirmed' | 'rejected' | 'cancelled', userId, userName, fromRole,
>   toRole, adminTo, summary, rationale, proposedById, proposedByName, proposedAt, decidedById, decidedByName, decidedAt,
>   confirmers: [{ id, name }], canConfirm, canCancel }] }` (in attesa e decise negli ultimi 30 giorni).
> - **`POST /role-proposals/:id/confirm`** (nuovo) `{ rationale? }` → `200 { proposal, waitingUntil, roleChange }`; per
>   `create` e `invite` in più **`{ link, expiresAt, purpose, deliveredTo: 'confirmer' }`**: il collegamento si mostra
>   solo qui, a chi conferma (evento `auth.invite_shown_to_confirmer`). Autenticazione recente (`403
>   REAUTH_REQUIRED`). `403` se chi chiama è chi ha proposto, la persona interessata o non è ammesso; `409
>   ROLE_PROPOSAL_DECIDED`; `409 ROLE_PROPOSAL_STALE` (il ruolo è cambiato dopo la proposta).
> - **`POST /role-proposals/:id/reject`** (nuovo) `{ rationale? }` → `200 { proposal }`: dalla seconda persona →
>   `rejected` (avviso a chi ha proposto); da chi ha proposto → `cancelled`. Autenticazione recente.
> - **Ultimi** (regola 5): cambiare il ruolo dell'ultimo membro del vertice o dell'ultimo auditor attivo → `409
>   LAST_OF_ROLE_WARNING` con `details: { role, uncovered }` (che cosa resta scoperto); si procede ripetendo con
>   `acknowledgeUncovered: true`. La **disattivazione** (`POST /users/:id/disable`) è un atto di sicurezza e non si
>   blocca: l'avviso si mostra prima, da `GET /users` (`lastOfRole: { role }` sulla riga), e dopo l'atto restano la voce
>   `user.last_of_role_disabled` (con che cosa resta scoperto) e l'avviso urgente `user.last_of_role_disabled` a CAIO e
>   vertice. `acknowledgeUncovered` nel corpo della disattivazione è accettato e registrato, non richiesto.
> - **Tetto agli inviti** (regola 6): al più 10 inviti o proposte di persone nuove/collegamenti l'ora per amministratore
>   (`INVITE_LIMIT_PER_ADMIN_HOUR`) e 50 al giorno per organizzazione (`INVITE_LIMIT_PER_TENANT_DAY`) → `429
>   INVITE_RATE_LIMITED` con `details: { scope: 'admin' | 'tenant', limit, windowHours }`.
> - **Parte in causa ereditata** (regola 2): chi è stato nominato a un ruolo di governo da una persona (chi propone e chi
>   conferma) non decide sugli oggetti in cui quella persona è parte in causa, per 12 mesi (`ROLE_INHERIT_MONTHS`) e
>   sempre sulle decisioni già aperte alla nomina. Il motivo è leggibile nei rifiuti e nelle scelte del punto unico
>   («è stato nominato da X il …, che …»).
> - **Traccia** (regola 4): proposta, nomina, revoca e flag → evento di sicurezza (`auth.role_proposed`,
>   `auth.role_confirmed`, `auth.role_proposal_rejected`, `auth.role_proposal_cancelled`, `auth.admin_proposed`,
>   `auth.admin_changed`), voci di registro (`role.proposed`, `role.appointed`, `role.revoked`,
>   `role.proposal_rejected`, `role.proposal_cancelled`, `role.invite_confirmed`), avvisi `role.proposed` (urgente a
>   chi può confermare), `role.appointed` / `role.revoked` al vertice e ai CAIO. Ritorno alla situazione di prima entro
>   30 giorni → `role.ping_pong` (avviso urgente al vertice). Il database registra ogni cambio di `users.role` e di
>   `is_admin` (`db.role_or_admin_changed`, T-214; limite nel README del backend).
> - **`GET /users`**: `status` può valere `pending_confirmation`; campi nuovi `governance` (bool), `lastOfRole`, `pendingProposal`
>   (`{ id, kind, toRole, adminTo, proposedAt, proposedByName }` o `null`), `roleSince`, `waitingUntil` (solo se ancora
>   in corso).
> - Decisioni (`POST /tasks/:id/decision`): `deciderRoleNote` se chi decide ha il ruolo da meno di 30 giorni (evento
>   `task.decided_by_recent_appointee`); `409 ROLE_CHANGED` se il ruolo di chi decide è cambiato mentre la richiesta era
>   in corso. Dettaglio dell'attività: `assigneeRoleNote`.
>
> *Cambi per il frontend* — **possibili rotture**: `POST /users/:id/role` può rispondere `202` (senza i conteggi del
> cambio, che arrivano alla conferma in `roleChange`); `POST /users` e `POST /users/:id/invite` con un ruolo di governo
> non danno più il collegamento a chi invita (`link: null`); `409 LAST_OF_ROLE_WARNING` (solo sul cambio di ruolo) e `429 INVITE_RATE_LIMITED`
> sono nuovi; nuovo stato `pending_confirmation` nell'elenco delle persone. *Aggiunte*: rotte `GET /role-proposals`, `POST
> /role-proposals/:id/confirm|reject`, `POST /users/:id/admin`; campi `deliveredTo`, `proposal`, `waitingUntil`,
> `noSecondPerson`, `status: 'applied'`, `acknowledgeUncovered`; in `GET /users` `governance`, `lastOfRole`, `pendingProposal`,
> `roleSince`, `waitingUntil`.


> **auth-0.1.9 (9 dicembre 2026, giro 18 voce 1: persone nuove e cambio di ruolo; migrazione `0036`).**
> - **`POST /users`** `{ name (2–120), email, role, jobTitle? }` → `201 { user: { id, name, email, roles, jobTitle,
>   status: 'invited', mfaEnabled: false, lastLoginAt: null, resetRequestedAt: null }, link, expiresAt, purpose:
>   'invite', mfaRequired }`. Solo l'amministratore (`403 FORBIDDEN`), con autenticazione recente (`403
>   REAUTH_REQUIRED`). Crea la persona (attiva, nel tenant dell'amministratore) e il suo accesso senza password; il
>   collegamento vale `AUTH_INVITE_TTL_HOURS` ore (72 predefinite) e si usa una volta sola (`POST /auth/password/reset`).
>   `mfaRequired: true` se il ruolo è in `AUTH_MFA_REQUIRED_ROLES`: al primo accesso il secondo fattore si attiva.
>   Indirizzo già usato, in questa organizzazione o in un'altra → sempre `409 EMAIL_NOT_AVAILABLE` con lo stesso
>   messaggio: la risposta non rivela se l'indirizzo esiste altrove. Registro: `user.created`, `auth.invite_issued`;
>   evento di sicurezza `auth.user_invited`.
> - **`POST /users/:id/role`** `{ role, rationale }` → `200 { userId, from, to, sessionsClosed, mfaRequired,
>   decisionsReassigned, decisionsLapsed, tasksFlagged, teamsLeft, engagementsHandedOver, engagementsSuspended,
>   approversRecomputed }`. Solo l'amministratore, con autenticazione recente; mai il proprio ruolo (`409
>   CANNOT_CHANGE_OWN_ROLE`); stesso ruolo → `409 ROLE_UNCHANGED`; persona disattivata → `409 USER_DISABLED`; l'ultimo
>   CAIO attivo non si toglie (`409 LAST_CAIO`); chi diventa auditor non può essere responsabile di impieghi in uso
>   (`409 ROLE_CHANGE_BLOCKED`, `details.systems`). L'amministratore degli accessi è un flag dell'account: il cambio di
>   ruolo non lo toglie (l'ultimo amministratore resta tale). Passa dal punto unico `backend/src/domain/role-change.ts`:
>   - decisioni del punto unico intestate alla persona: se il nuovo ruolo non è più ammesso dai ruoli fissati alla nascita
>     (`decider_roles`, mai ricalcolati) si risceglie con `pickTaskDecider`; nessuno ammesso → la riduzione decade
>     (`decision.lapsed_no_decider`), le altre si segnalano «manca chi può farlo»; evento
>     `task.reassigned_after_role_change`, avviso `task.assigned` al nuovo decisore con il perché;
>   - altre attività di un percorso con ruoli ammessi al passo: se il nuovo ruolo non c'è, «manca chi può farlo»;
>   - da auditor a un ruolo operativo: esce dalle squadre delle verifiche aperte (`audit.team_member_removed`, motivo
>     «Cambio di ruolo: …») e le verifiche che conduceva passano a un altro auditor indipendente o si sospendono;
>   - da un ruolo operativo ad auditor: gli atti già compiuti contano come coinvolgimenti (dedotti dagli atti registrati);
>   - approvatori della sorveglianza ricalcolati; tutte le sessioni della persona chiuse (al rientro vale il nuovo ruolo,
>     con il secondo fattore se richiesto); evento `user.role_changed` (prima/dopo e conteggi), evento di sicurezza
>     `auth.role_changed`, avviso `user.role_changed` alla persona.
>   - Database: l'utente applicativo inserisce persone e cambia la sola colonna `role`, solo nel proprio tenant e solo dal
>     punto unico (`app.role_change` nella transazione; altrimenti il database rifiuta).
> - **Cambi per il frontend.** Solo aggiunte: le due rotte, gli eventi `user.created`, `user.role_changed`,
>   `task.reassigned_after_role_change`, l'avviso `user.role_changed`. `GET /users` invariato (le persone nuove compaiono
>   con `status: 'invited'`).

> **auth-0.1.8 (8 dicembre 2026, T-200; risposte di `disable`/`enable` invariate: 204).**
> - **Restituzione per singola attività.** «Il sostituto ci ha già lavorato» si giudica su **quell'attività** o sul suo
>   oggetto preciso (la singola richiesta di prove, il rilievo, il coinvolgimento, il punto decisionale), mai sul
>   contenitore (la verifica): 50 richieste di prove al sostituto, ne risponde una → le altre 49 tornano.
> - **Campi, non solo attività.** Tornano anche responsabile e verificatore di un'azione nata da un rilievo (passaggio di
>   un campo: `task_handoffs` con `task_id` nullo, `object_type`, `field`), e le attività di identificazione e
>   progettazione del controllo umano. Sempre se la persona è ancora ammessa (punto unico).
> - **Catene e doppie disattivazioni.** Se il sostituto è a sua volta disattivato (A → B → C), alla riattivazione di A
>   l'attività torna ad A; il passaggio intermedio si chiude. Disattivare due volte la stessa persona non crea un secondo
>   passaggio. Chi nel frattempo è entrato in squadra o in conflitto, o non risponde più dell'impiego, non la riceve:
>   il passaggio si chiude «resta al sostituto» con il motivo.
> - **Database.** I passaggi di mano sono in sola aggiunta: si chiudono soltanto (`open → returned|kept`, con data e
>   motivo); niente cancellazioni né riscritture. I ricalcoli automatici dopo una disattivazione si marcano nella
>   transazione (`app.auto_assign`), così il database distingue le assegnazioni del server da quelle fatte a mano.
> - **Cambi per il frontend.** Nessuna rottura: le risposte restano 204. *Additivo*: nella voce `user.tasks_returned`
>   `after` ha anche `fields` (quanti campi sono tornati); più attività tornano alla persona riattivata.

> **auth-0.1.7 (8 dicembre 2026, T-197; risposte di `disable`/`enable` invariate: 204).**
> - **Riattivazione** (`POST /users/:id/enable`): oltre alle attività segnalate «manca chi può farlo» (auth-0.1.6),
>   **tornano** alla persona le attività aperte che le erano state **tolte** alla disattivazione (Verifiche indipendenti e
>   Sorveglianza umana), a tre condizioni: l'attività è ancora aperta e ancora del sostituto; il sostituto non ci ha
>   lavorato (nessun suo atto registrato sull'attività o sul suo oggetto dopo il passaggio); la persona è ancora ammessa
>   (segregazione ricontrollata dal punto unico `backend/src/domain/policy.ts` e dalle regole del presidio). Le attività
>   decise o completate restano come sono; nessun doppione (si sposta l'attività esistente). Ogni passaggio è registrato
>   (tabella `task_handoffs`: aperto → `returned` o `kept`, con il motivo). Voce `user.tasks_returned`
>   (`after: { taskIds, kept }`); avvisi `task.assigned` alla persona e `task.returned` al sostituto. Nella voce
>   `auth.user_enabled`, `after.tasksRestored` conta anche le attività restituite.
> - **Cambi per il frontend.** Nessuna rottura: le risposte restano 204. *Additivo*: evento di registro
>   `user.tasks_returned`; avviso `task.returned` (l'attività passa di nuovo a chi l'aveva). Le attività restituite
>   compaiono in «Le mie attività» della persona riattivata e spariscono da quelle del sostituto.

> **auth-0.1.6 (8 dicembre 2026, T-193 e T-194; risposte di `disable`/`enable` invariate: 204).**
> - **Disattivazione** (`POST /users/:id/disable`): le attività aperte rimaste alla persona in **qualsiasi** categoria e
>   presidio (non solo quelle senza presidio) che nessuno può prendere al suo posto portano il fatto
>   `{ label: 'Manca chi può farlo', value: '<nome> è disattivato. Serve: <che cosa serve>', raw: 'assignee_inactive' }`
>   (una sola volta); chi governa (i CAIO attivi, altrimenti il vertice) riceve l'avviso `task.assignee_missing` e il
>   riepilogo `user.deactivation_followup`. In `GET /tasks` e `GET /tasks/:id` il campo nuovo
>   `assigneeMissing: { reason, need } | null`; i `nextStep` di punti decisionali, rilievi, fornitori e incidenti dicono
>   «Manca chi può farlo». Una verifica indipendente il cui verificatore è disattivato e senza altri auditor indipendenti
>   si **sospende** (non si annulla: `docs/contratto-api-verifiche.md` V.18).
> - **Conflitto di interessi dell'amministratore (T-193).** Se l'amministratore disattiva chi conduce o controlla (verifica
>   aperta, verifica della chiusura di un'azione, verifica anticipata, revisione delle decisioni) su impieghi di cui
>   l'amministratore risponde o è parte verificata, la disattivazione **non si blocca**, ma la voce `auth.user_disabled`
>   porta `after.conflictOfInterest: true`, si scrive la voce `user.deactivation_conflict_of_interest` (impieghi e
>   motivi) e il vertice è avvisato (evento omonimo; senza vertice, chi governa).
> - **Riattivazione** (`POST /users/:id/enable`): **cambia rispetto alla nota T-191** — le attività ancora intestate alla
>   persona e segnalate «manca chi può farlo» le **tornano** subito (il fatto si toglie, la persona riceve l'avviso);
>   le verifiche sospese di cui era verificatore riprendono; gli approvatori della sorveglianza si ricalcolano. Incarichi
>   di revisione chiusi e attività già riassegnate restano a chi li ha ora. Voce `auth.user_enabled` con
>   `after: { tasksRestored, changes }`.
>
> **Segnalazione del frontend (titoli).** `GET /tasks`, `GET /tasks/:id` e i titoli delle decisioni di `GET /dashboard`
> non mostrano mai un titolo composto con un segnaposto vuoto (es. «Decidere se  è adeguato per »): il motore non scrive
> più `summaryTitle` se manca un valore, e per le righe già scritte vale un titolo generico («Una decisione da prendere su
> un fornitore», «Un'attività da completare in una verifica indipendente», …).

> **Nota T-191 (6 dicembre 2026, nessun cambio di forma delle risposte).** `POST /users/:id/disable` (204, invariato)
> ricalcola subito gli incarichi della persona in **tutti i presìdi attivi**: Sorveglianza umana (incarichi di revisione
> chiusi oggi, attività riassegnate, approvatori ricalcolati), Verifiche indipendenti (piani, verifiche che passano a un
> altro auditor, rilievi, conferme dei coinvolgimenti); negli altri presìdi (registro, workflow, incidenti, fornitori,
> azioni) le attività aperte ancora intestate alla persona sono **segnalate** con un fatto `raw: 'assignee_inactive'`, e
> azioni, incidenti, fornitori e impieghi di cui risponde sono contati in una voce di registro `user.deactivation_followup`
> con avviso al CAIO. Un presidio spento alla disattivazione si ricalcola quando torna attivo (oltre che ogni giorno).
> `POST /users/:id/enable` **non restituisce nulla**: incarichi chiusi e attività riassegnate restano a chi li ha ora.
>
> **Nota T-179 (5 dicembre 2026, nessun cambio di API).** In produzione l'avvio rifiuta anche: `AUTH_MFA_REQUIRED_ROLES`
> senza `admin`, `caio` e `compliance` (vuoto o ridotto) o con ruoli sconosciuti; `AUTH_CHALLENGE_TTL_SECONDS` fuori da
> 60–900; `AUTH_INVITE_TTL_HOURS` fuori da 1–168; `AUTH_RESET_TTL_MINUTES` fuori da 5–1440; `AUTH_PUBLIC_BASE_URL`,
> `AUTH_TRUSTED_ORIGINS` e `CORS_ORIGINS` non validi, in http (salvo localhost), con «*»/«null» o (le origini) con un
> percorso; `RATE_LIMIT_MAX` fuori da 60–10000; `MAX_UPLOAD_BYTES` fuori da 1–100 MiB; `SECURITY_EVENTS_RETENTION_DAYS`
> fuori da 30–400; `SECURITY_EVENTS_MAX_NEW_PER_BUCKET` fuori da 100–100000; `LOG_LEVEL` diverso da fatal/error/warn/info;
> `REFERENCE_DATE` impostata; credenziali di sviluppo verso un database non locale; tetti del Wizard con il modello oltre
> i massimi. Ogni variabile letta dal codice è passata in rassegna in `CONFIG_REVIEW` (`backend/src/config.ts`) con il
> limite o la motivazione; un test (`backend/test/t179-config.test.ts`) fallisce se ne compare una non valutata.
>
> **Nota T-173 (5 dicembre 2026, nessun cambio di API).** In produzione l'avvio rifiuta ora anche:
> `AUTH_IP_SLOWDOWN_QUEUE` fuori da **16–1000** (prima 1–10000), `AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS` fuori da
> **5000–60000** (prima 1000–120000), `AUTH_IDLE_TIMEOUT_SECONDS` > 28800 (8 h), `AUTH_ABSOLUTE_TIMEOUT_SECONDS` > 86400
> (24 h), `AUTH_FORGOT_MAX_PER_WINDOW` fuori da 1–20, Argon2id con memoria fuori da 7168–1048576 KiB, passi fuori da
> 1–10, **memoria × passi < 35840** (combinazioni OWASP 47104×1, 19456×2, 12288×3, 9216×4, 7168×5) o parallelismo fuori
> da 1–16. I valori predefiniti restano validi; in sviluppo e nei test nessun vincolo nuovo. Codice:
> `backend/src/config.ts` (`PROD_LIMITS`, `protectionProblems`); test `backend/test/t173-config.test.ts`.

## auth-0.1.4 — terza riprova OWASP (difetti T-170…T-172)

Differenze rispetto alla 0.1.3. **Nessun campo, endpoint o codice d'errore nuovo**: il frontend allineato alla 0.1.3
non deve cambiare. Codice: `backend/src/auth/service.ts`, `backend/src/routes/auth.ts`, `backend/src/config.ts`,
`backend/src/auth/create-admin.ts`; test `backend/test/owasp-round21.test.ts`. Nessuna migrazione.

1. **Rotazioni della sessione senza prova d'identità** (T-170). «Recente» dipende solo da una verifica delle
   credenziali (accesso, `POST /auth/reauthenticate`, cambio dei fattori), mai dalla creazione di una sessione.
   - `POST /auth/logout-everywhere` (che non chiede credenziali, ma già richiede l'autenticazione recente → altrimenti
     `403 REAUTH_REQUIRED`, come nella 0.1.3): la sessione nuova **eredita** l'istante dell'ultima autenticazione e la
     **scadenza assoluta** della sessione corrente. Quindi `recentAuthUntil` ed `expiresAt` di `GET /auth/session` dopo la
     rotazione sono **uguali a prima** (non più «adesso + 5 minuti» e «adesso + 8 ore»); il `Max-Age` del cookie è la
     durata residua. Ripetere «esci da tutti i dispositivi» non allunga più né la finestra né la sessione.
   - `POST /auth/password/change` con il **secondo fattore attivo**: la sola password non è una prova completa
     (`reauthenticate` chiede anche il codice), quindi anche qui la sessione nuova eredita ultima autenticazione e
     scadenza assoluta. Senza secondo fattore la password è la prova completa: finestra e scadenza nuove, come prima.
   - Invariati: accesso (`login`, `mfa/verify`, `mfa/enable` con sfida), `mfa/enable` dalla sessione (password + codice
     del nuovo segreto), `mfa/disable` (password + codice): sono prove complete, finestra e scadenza nuove.
   - Per il frontend: dopo «esci da tutti i dispositivi» o un cambio password si rilegge già `GET /auth/session`; un
     `403 REAUTH_REQUIRED` successivo, se la finestra è scaduta, si gestisce come già previsto dalla 0.1.3.
2. **Configurazione** (T-171), solo all'avvio:
   - `TRUST_PROXY` valuta la **copertura complessiva** dell'elenco (reti unite, parole chiave escluse): al più
     l'equivalente di due reti /8 IPv4 e di due /32 IPv6. Gli indirizzi **IPv4 mappati in IPv6** (`::ffff:0:0/96`) valgono
     come IPv4: `::ffff:0:0/96`, `::ffff:0.0.0.0/96` o ogni rete mappata più ampia di /104, e ogni rete IPv6 che li
     contiene (per esempio `::/32`), sono rifiutati. Rifiutati anche gli indirizzi IPv6 malformati.
   - In produzione l'avvio è rifiutato anche con: `AUTH_IP_SLOWDOWN_QUEUE` fuori da 1–10000,
     `AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS` fuori da 1000–120000, `AUTH_IP_SLOWDOWN_CONCURRENCY` fuori da 1–256,
     `AUTH_SLOWDOWN_GLOBAL_MAX` fuori da 100–100000, `AUTH_LOCK_BASE_SECONDS` < 10, `AUTH_LOCK_MAX_SECONDS` < 60. I valori
     predefiniti rispettano tutti i minimi; in sviluppo e nei test restano liberi.
3. **Comando di recupero `auth:create-admin`** (T-172): si rifiuta se `DATABASE_ADMIN_URL` non è il **proprietario dello
   schema** (proprietario di `auth_accounts`) o un superutente: con le credenziali applicative (`agh_app`) esce con
   errore senza cambiare nulla. Annulla anche le sfide del secondo fattore aperte. L'evento `auth.admin_bootstrapped`
   registra in `after` anche `resetMfa` (vero/falso), `dbUser`, `osUser` e `host` (utente del sistema operativo e nome
   della macchina che hanno eseguito il comando), e il riepilogo dice «secondo fattore azzerato» quando è il caso.

Rischio residuo noto, **non** cambiato per non toccare il frontend: in `POST /auth/reauthenticate` con il secondo
fattore attivo, `INVALID_CODE` dice che la password era giusta (la finestra di conferma del frontend distingue i due
codici). È limitato a 5 tentativi per ciclo di blocco e serve comunque il codice.

## auth-0.1.3 — riprova OWASP (difetti T-165…T-169)

Differenze rispetto alla 0.1.2. **[forma]** = cambia ciò che il frontend manda o riceve. Codice: `backend/src/routes/auth.ts`,
`backend/src/routes/users-admin.ts`, `backend/src/auth/{slowdown,security-events,crypto}.ts`, migrazione
`backend/drizzle/0017_reauth_device_epoch.sql`, test `backend/test/owasp-round20.test.ts` e `auth.test.ts`.

1. **[forma] Autenticazione recente per le azioni forti dell'amministratore** (T-165). `POST /users/:id/invite`,
   `/disable`, `/enable` e `/mfa/reset` su un altro utente richiedono che la sessione sia stata autenticata negli ultimi
   `AUTH_REAUTH_WINDOW_SECONDS` (300 s): vale l'accesso appena fatto, oppure una conferma con il nuovo endpoint.
   Altrimenti → **`403 REAUTH_REQUIRED`** (codice nuovo, `details.reauthenticate = "/api/v1/auth/reauthenticate"`).
   Il frontend, ricevuto questo codice, chiede password (e codice, se il secondo fattore è attivo), chiama
   l'endpoint e ripete l'azione.
2. **[forma] `POST /auth/reauthenticate`** (sessione + `X-CSRF-Token`). Corpo `{ "password": "…", "code"?: "123456" }`.
   `code` (TOTP o codice di recupero) è obbligatorio se il secondo fattore è attivo: senza → `400 VALIDATION_ERROR` con
   `details.issues[0].path = "code"`. Password sbagliata → `400 INVALID_CURRENT_PASSWORD`; codice sbagliato → `400
   INVALID_CODE`; troppi errori → `429` (stesso contatore del cambio password). Successo → `200 { "recentAuthUntil":
   "<ISO>" }`. **Non** cambia la sessione né il token anti-CSRF (nessun `Set-Cookie`).
3. **[forma] `GET /auth/session`** ha il campo in più `recentAuthUntil` (ISO): fino a quando le azioni forti passano
   senza conferma. Utile per chiedere la conferma *prima* di mostrare il modulo, invece di aspettare il 403.
4. **[forma] `POST /users/:id/invite` sul proprio account → `409 CANNOT_INVITE_SELF`** (codice nuovo): la propria password
   si cambia da «Il mio accesso» (`/auth/password/change`, con quella attuale). Insieme a `CANNOT_RESET_SELF` e
   `CANNOT_DISABLE_SELF`, nessuna azione dell'amministratore vale su sé stesso.
5. **[forma] `POST /auth/logout-everywhere`** (sessione + token; autenticazione recente, altrimenti `403
   REAUTH_REQUIRED`): «esci da tutti i dispositivi». Chiude tutte le altre sessioni, revoca i cookie di dispositivo
   riconosciuto di ogni browser e risponde `200 { "sessionsClosed": n }` con una sessione nuova e un cookie di dispositivo
   nuovo per questo browser (il frontend rilegge `GET /auth/session`, come dopo le altre rotazioni).
6. **Cookie di dispositivo `agh_device` v2** (T-167): contiene la data di emissione firmata ed è legato a una «epoca»
   dell'account. Il server lo rifiuta oltre `AUTH_DEVICE_COOKIE_DAYS` e quando l'epoca cambia: cambio o reimpostazione
   della password, attivazione/disattivazione/azzeramento del secondo fattore, disattivazione dell'utente (anche dopo la
   riattivazione), «esci da tutti i dispositivi», recupero da riga di comando. Il browser che cambia password o fattore
   riceve subito un cookie nuovo. I cookie v1 emessi dalla 0.1.2 non valgono più (al prossimo accesso riuscito arriva il
   nuovo). Il frontend non lo tocca.
7. **Rallentamento per indirizzo con coda** (T-166): a posti pieni (`AUTH_IP_SLOWDOWN_CONCURRENCY`, ora 32 per
   indirizzo) la richiesta **attende in coda** (FIFO, al più `AUTH_IP_SLOWDOWN_QUEUE_WAIT_MS`, 15 s; il tempo in coda vale
   come ritardo) invece del `429` immediato. `429 TOO_MANY_ATTEMPTS` solo a coda piena (`AUTH_IP_SLOWDOWN_QUEUE`, 64) o
   oltre il tetto globale (`AUTH_SLOWDOWN_GLOBAL_MAX`, 2000). Per il frontend: un accesso può richiedere fino a qualche
   secondo in più; il messaggio «Accesso in corso…» va tenuto senza timeout brevi (≥ 30 s).
8. **Anti-CSRF**: con un cookie di sessione **valido** nel browser, anche `POST /auth/mfa/setup` e `/auth/mfa/enable` con
   `challengeId` richiedono `X-CSRF-Token` (prima la sfida li esentava sempre). Il primo accesso non è toccato: il login
   chiude l'eventuale sessione precedente, quindi in quel flusso non c'è una sessione valida.
9. **Eventi di sicurezza** (T-168): user agent ripulito da tutti i caratteri di controllo (anche C1), di formato
   invisibili e separatori di riga Unicode; tetto di righe nuove per finestra contato nel database sotto lock (atomico
   anche con richieste parallele, più istanze o dopo un riavvio).
10. **Configurazione** (T-169): `TRUST_PROXY` rifiuta reti più ampie di **/8 (IPv4) o /32 (IPv6)** (`0.0.0.0/0`, `::/0`
    compresi). In produzione l'avvio è rifiutato se le protezioni sono spente o svuotate: `AUTH_MAX_FAILURES` fuori da
    1–20, `AUTH_IP_MAX_FAILURES` fuori da 1–1000, `AUTH_IP_SLOWDOWN_BASE_MS` < 100, `AUTH_IP_SLOWDOWN_MAX_MS` < 1000,
    `AUTH_LOCK_BASE_SECONDS` < 1, finestra < 60 s, `AUTH_REAUTH_WINDOW_SECONDS` fuori da 30–3600 e simili. Nessun
    consenso per aggirarlo: in sviluppo e nei test i valori restano liberi (l'ambiente dei test alza il limite per IP).
11. **Recupero di un tenant con l'unico amministratore chiuso fuori**: dalle API nessuno può agire su sé stesso; chi
    gestisce il server esegue `npm run auth:create-admin -- --tenant <uuid|nome> --email <e-mail dell'amministratore>`
    (aggiungere `--reset-mfa` se ha perso il secondo fattore). Il comando riattiva l'account, chiude le sue sessioni,
    revoca i dispositivi riconosciuti e stampa una sola volta un collegamento di reimpostazione. Il comando richiede
    l'accesso al database come proprietario (`DATABASE_ADMIN_URL`) e resta registrato (`auth.admin_bootstrapped`).
    Consiglio organizzativo: almeno due amministratori per tenant (oggi lo si fa con lo stesso comando).

Codici nuovi in §7: `REAUTH_REQUIRED` (403), `CANNOT_INVITE_SELF` (409).

## auth-0.1.2 — correzioni di sicurezza (OWASP, difetti T-154…T-164)

Differenze rispetto alla 0.1.1. Le voci marcate **[forma]** cambiano ciò che il frontend manda o riceve; le altre
sono comportamento del server. Codice: `backend/src/routes/auth.ts`, `backend/src/auth/{throttle,slowdown,security-events}.ts`,
migrazione `backend/drizzle/0016_security_hardening.sql`, test `backend/test/owasp-round19.test.ts` e `auth.test.ts`.

1. **[forma] `POST /auth/mfa/enable` dalla sessione richiede la password attuale** (T-157). Corpo
   `{ "code": "123456", "currentPassword": "…" }`. Senza `currentPassword` → `400 VALIDATION_ERROR` con
   `details.issues[0].path = "currentPassword"`; sbagliata → `400 INVALID_CURRENT_PASSWORD` (stesso contatore e stesso
   `429` del cambio password). Con `challengeId` (primo accesso, la password è appena stata verificata) il campo non
   serve ed è ignorato. `POST /auth/mfa/setup` resta senza password: non cambia nulla finché `enable` non riesce.
2. **[forma] Attivazione e disattivazione del secondo fattore chiudono tutte le sessioni** dell'utente, comprese quelle
   su altri dispositivi (T-157); la risposta porta una sessione nuova (come già per la rotazione) e il frontend rilegge
   `GET /auth/session`. Le altre schede/dispositivi ricevono `401` e tornano all'accesso. L'audit `auth.mfa_enabled`
   / `auth.mfa_disabled` riporta `sessionsClosed` e `reauthenticated`. Una richiesta fallita non chiude nulla.
3. **[forma] `POST /users/:id/mfa/reset` sul proprio account → `409 CANNOT_RESET_SELF`** (codice nuovo, T-158): il
   proprio secondo fattore si toglie da «Il mio accesso» (password + codice) o lo azzera un altro amministratore.
   Sugli altri utenti chiude sempre le loro sessioni.
4. **[forma] `GET /users`**: ogni elemento ha in più `resetRequestedAt` (ISO o `null`): l'ultima richiesta di
   «password dimenticata» non ancora gestita.
5. **[forma] Cookie del dispositivo riconosciuto** (T-156): dopo un accesso completo (sessione aperta) la risposta
   imposta anche `agh_device` (`__Host-agh_device` + `Secure` in produzione; `HttpOnly`, `SameSite=Strict`,
   `Path=/`, durata `AUTH_DEVICE_COOKIE_DAYS`, 180 giorni; `0` = funzione spenta). Il frontend non lo legge e non lo
   manda a mano (lo fa il browser). Contiene un identificativo casuale firmato con HMAC e legato all'account: da quel
   browser il titolare **continua ad accedere anche mentre l'e-mail è bloccata da tentativi altrui**, con un contatore
   suo (5 errori → blocco del solo dispositivo, che allora vale come sconosciuto). Un cookie di un altro account,
   alterato o scaduto non dà nulla.
6. **Limiti per indirizzo IP: rallentamento, non blocco** (T-154). Oltre `AUTH_IP_MAX_FAILURES` errori nella finestra
   ogni tentativo da quell'IP (anche con la password giusta) attende `AUTH_IP_SLOWDOWN_BASE_MS` (1 s), raddoppiando ogni
   10 errori fino a `AUTH_IP_SLOWDOWN_MAX_MS` (8 s); al più `AUTH_IP_SLOWDOWN_CONCURRENCY` (2) tentativi rallentati
   in parallelo per IP, gli altri → **`429 TOO_MANY_ATTEMPTS`** con `retryAfterSeconds` (il frontend lo gestisce già).
   Il titolare legittimo dietro lo stesso NAT quindi entra, solo più lentamente; dai dispositivi riconosciuti nessun
   rallentamento. Il blocco per e-mail (5 errori) è invariato.
7. **Conteggio atomico dei tentativi** (T-155): ogni tentativo è prenotato nel database *prima* della verifica
   (password, codice TOTP, codice di recupero, collegamento). Con richieste parallele passano al più i tentativi
   consentiti; le eccedenti ricevono `429` senza che la password sia verificata. Codici e forme invariati.
8. **Collegamenti `/auth/password/token/*`**: un token valido non è mai respinto dal blocco per IP (lo provoca chi
   prova token a caso); i token sconosciuti contano verso il blocco come prima.
9. **Rotte pubbliche e `mustChangePassword`**: `GET /auth/config`, `GET /demo-users` e `GET /health` non rispondono
   più `403 PASSWORD_CHANGE_REQUIRED` con una sessione che deve cambiare password.
10. **JSON troppo annidato** (T-161): oltre 32 livelli → `400 VALIDATION_ERROR` («struttura troppo annidata»), mai `500`.
    Corpo oltre il limite di dimensione → `413` come prima.
11. **Intestazioni di sicurezza su tutte le risposte API** (T-164): in più `Content-Security-Policy: default-src 'none';
    frame-ancestors 'none'; base-uri 'none'; form-action 'none'`, `Permissions-Policy`, `Cross-Origin-Opener-Policy:
    same-origin`, `Cross-Origin-Resource-Policy: same-site`, `X-Permitted-Cross-Domain-Policies: none` e, quando i
    cookie sono `Secure`, `Strict-Transport-Security: max-age=31536000`. Le pagine del frontend hanno bisogno di una
    loro CSP (vedi `docs/sicurezza/05-stato-mvp2-mvp3.md`).
12. **Eventi di sicurezza** (T-162): tentativi falliti (anche su e-mail inesistenti), blocchi, rallentamenti, rifiuti
    anti-CSRF, accessi riusciti, azzeramenti e disattivazioni finiscono nella tabella `security_events` (fuori dal
    registro dell'organizzazione, che resta per tenant): tipo, IP (quello vero dietro proxy fidato), user agent
    ripulito e troncato a 200 caratteri, e-mail solo come HMAC. Aggregati per finestre di 15 minuti (un attacco con
    migliaia di tentativi = poche righe con un contatore), tetto di righe nuove per finestra
    (`SECURITY_EVENTS_MAX_NEW_PER_BUCKET`, 5000; oltre, una riga «oltre il limite»), conservazione
    `SECURITY_EVENTS_RETENTION_DAYS` (90 giorni). Nessuna API la espone (per ora la legge chi gestisce il server).
13. **IP del client dietro proxy** (T-154): `TRUST_PROXY` = elenco esplicito di indirizzi/CIDR dei proxy fidati
    (o `loopback`, `linklocal`, `uniquelocal`); `true`, `*` e numeri sono rifiutati. Vuoto = nessun proxy fidato.
14. **Configurazione fail-closed** (T-160): la modalità dimostrativa e i cookie senza `Secure` esistono solo con
    `NODE_ENV=development` o `test` dichiarato (maiuscole e spazi normalizzati); qualunque altro valore, **anche assente**,
    vale produzione: cookie `__Host-` + `Secure` (`AUTH_COOKIE_SECURE=false` rifiutato all'avvio), demo spenta
    (`AUTH_DEMO_MODE=true` fuori sviluppo richiede anche `AUTH_DEMO_MODE_CONSENT`, altrimenti l'avvio fallisce),
    chiave `AUTH_MFA_ENCRYPTION_KEY` obbligatoria. Gli script `npm run dev`, `start:dev`,
    `db:seed`, `db:reset` dichiarano da sé l'ambiente di sviluppo se manca.

## auth-0.1.1 — implementazione del backend (differenze e scelte rispetto alla 0.1.0)

Il backend implementa tutto il contratto 0.1.0, con le precisazioni [precisazione] confermate. Forme e codici non
cambiano, salvo le **aggiunte** e le **scelte di sicurezza** elencate qui (il frontend costruito sulla 0.1.0 funziona
senza modifiche). Codice: `backend/src/auth/`, `backend/src/routes/auth.ts`, `backend/src/routes/users-admin.ts`,
migrazione `backend/drizzle/0015_auth_access.sql`, test `backend/test/auth.test.ts`.

**Scelte di sicurezza (vincolanti per chi integra)**

1. **Password dimenticata senza invio di e-mail.** Finché non esiste l'invio delle e-mail, `POST /auth/password/forgot`
   risponde sempre `204` ma **non genera alcun collegamento** (non arriverebbe a nessuno e non deve finire nei log):
   registra l'evento `auth.password_reset_requested` nel registro dell'organizzazione (solo per account esistenti e
   attivi, dopo l'invio della risposta, così i tempi non rivelano nulla). L'amministratore vede la richiesta nel
   registro e genera il collegamento con **`POST /users/:id/invite`**: per un utente che ha già una password il
   collegamento ha scopo `reset` (validità `AUTH_RESET_TTL_MINUTES`, 60 min), altrimenti `invite` (72 h). La risposta
   dell'invito ha un campo in più, `purpose: "invite" | "reset"`.
2. **E-mail di accesso unica in tutta l'istanza** (non per tenant): il login riceve solo e-mail e password e deve trovare
   un solo account prima di conoscere il tenant. Un utente con un'e-mail già usata dall'account di accesso di un altro
   utente (anche di un altro tenant) non può ricevere un account: `POST /users/:id/invite` e `/disable` →
   **`409 EMAIL_IN_USE`** (codice nuovo). La tabella `users` resta unica per tenant come prima.
3. **`BREACHED` non è prodotto**: servirebbe un servizio esterno o un elenco di password rubate; il controllo è su un
   elenco locale di password comuni (`TOO_COMMON`), sull'e-mail e sul nome (`CONTAINS_EMAIL`), sulla lunghezza.
4. **Secondo fattore obbligatorio** per i ruoli `caio`, `compliance` e `admin` (configurabile con
   `AUTH_MFA_REQUIRED_ROLES`) e per gli account con l'obbligo individuale. Diversamente dai mock, quindi, Franco
   (CAIO e amministratore) e Anna Ricci ricevono `mfa_setup_required` al primo accesso.
5. **Rotazione della sessione** anche su `POST /auth/mfa/enable` (da «Il mio accesso») e `POST /auth/mfa/disable`, oltre
   che su login, verifica del secondo fattore e cambio password: la risposta porta un nuovo cookie e il vecchio non vale
   più. Il token anti-CSRF è legato alla sessione e cambia con essa: dopo queste chiamate il frontend rilegge
   `GET /auth/session` (come già fa).
6. **Anti-CSRF anche su `Origin`/`Sec-Fetch-Site`**: sulle richieste che modificano con il cookie e su tutte le `POST
   /auth/*`, un `Sec-Fetch-Site` diverso da `same-origin`/`none` o un `Origin` diverso dalla stessa origine, da
   `CORS_ORIGINS` e da `AUTH_TRUSTED_ORIGINS` → `403 CSRF_INVALID`. `POST /auth/logout` con una sessione richiede il
   token (non è tra le esenzioni del §1).
7. **Amministrazione solo con sessione vera**: con `X-Demo-User` (anche in modalità dimostrativa) `/users*` → `403
   FORBIDDEN`. L'azzeramento del secondo fattore chiude anche le sessioni dell'utente (salvo che sia l'amministratore stesso).
8. **Modalità dimostrativa spenta**: l'header `X-Demo-User` è rifiutato con `401` su **ogni** rotta `/api/v1`, anche
   pubblica e anche insieme a una sessione valida.
9. **`POST /auth/mfa/disable`** con il secondo fattore non attivo → **`409 MFA_NOT_ENABLED`** (codice nuovo). Accetta
   un codice TOTP oppure un codice di recupero.
10. **Limiti**: login bloccato dopo 5 errori sulla stessa e-mail (anche inesistente) — il quinto errore risponde già
    `429` — per 60 s, poi 120, 240… fino a 15 minuti (mai permanente; il livello si azzera dopo 24 ore o al primo
    accesso riuscito); per indirizzo IP dopo 50 errori. Stesso schema per il secondo fattore (per utente, oltre ai 5
    errori per sfida), per il cambio password e la disattivazione del secondo fattore, per i collegamenti sconosciuti
    (per IP) e per `forgot` (5 richieste per e-mail, 20 per IP nella finestra di 15 minuti). L'IP è quello della
    connessione (`trustProxy` spento): dietro un proxy va configurato.
11. **Segreto in attesa** (`mfa/setup`) valido 30 minuti; poi `enable` risponde `409 MFA_SETUP_MISSING`.
12. **`GET /auth/config`**: `passwordPolicy` riporta anche `maxLength` (128 per impostazione predefinita).
13. I **codici di recupero** usano un alfabeto senza caratteri ambigui (niente 0/O, 1/I/L), forma `XXXX-XXXX`.
14. Le risposte di `/auth/*` e `/users*` hanno `Cache-Control: no-store` (come tutte le API) e `Pragma: no-cache`;
    nei log il percorso `/auth/password/token/<token>` compare come `/auth/password/token/[omesso]`.

**Riepilogo tecnico** (dettagli nel codice): Argon2id `m=19456 KiB, t=2, p=1` (nativo di Node ≥ 24.7, formato PHC,
ricalcolo automatico se cambiano i parametri) con hash fittizio per e-mail inesistenti; sessioni lato server con token
casuale da 256 bit nel cookie `agh_session` (`__Host-agh_session` + `Secure` in produzione), `HttpOnly`,
`SameSite=Lax`, `Path=/`, nel database solo SHA-256 del token; inattività 30 min, durata massima 8 h; TOTP RFC 6238
con segreto cifrato AES-256-GCM (chiave `AUTH_MFA_ENCRYPTION_KEY`), riuso impedito; codici di recupero come HMAC con
chiave derivata; collegamenti e sfide casuali, solo hash, monouso, a scadenza. Isolamento: RLS FORCE su ogni tabella
`auth_*` con tenant; prima di conoscere il tenant la lettura è ammessa solo per la riga la cui chiave (hash del segreto o
e-mail normalizzata) coincide con `app.auth_lookup` — nessuna funzione `SECURITY DEFINER`, nessun `BYPASSRLS`.

**Credenziali della demo** (solo sviluppo, dal seed): come i mock del §8, con queste differenze: Franco e Anna attivano
il secondo fattore al primo accesso; il secondo fattore di Laura usa il segreto di sviluppo
`JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP` (da inserire in un'app di autenticazione: il codice fisso `123456` dei mock non
esiste), con i codici di recupero `K7QF-2M9X`, `P3LD-8WTR`, `Z5NB-4HCV`.

---

Bozza per il backend dell'accesso vero: login con e-mail e password, secondo fattore (TOTP), primo ingresso,
password dimenticata, inviti, uscita, amministrazione degli accessi. Il frontend è già costruito su questo
contratto (mock MSW in `frontend/src/mocks/auth.ts`); il contratto principale resta `docs/contratto-api.md`.

Stato: **bozza 0.1.0**, scritta dal lato schermo. I punti marcati **[precisazione]** non c'erano nella prima
stesura e sono serviti per costruire le schermate: vanno confermati o corretti da chi fa il backend.

---

## 1. Principi

- Base: `/api/v1`. Corpi JSON, errori nella forma già in uso: `{ "error": { "code", "message", "details" } }`.
- **Sessione in cookie `httpOnly`** gestito dal server (`Secure`, `SameSite=Lax` o `Strict`, `Path=/`).
  Il frontend non vede né salva token: niente `localStorage`/`sessionStorage` per credenziali o sessione.
- Le richieste del frontend sono same-origin (`credentials: 'same-origin'`): il frontend è servito sotto lo
  stesso sito delle API (in sviluppo Vite fa da proxy verso `127.0.0.1:3000`). Nessun CORS da aprire.
- **Anti-CSRF**: `GET /auth/session` restituisce `csrfToken`. Il frontend lo tiene solo in memoria e lo
  rimanda nell'header `X-CSRF-Token` su **ogni** richiesta che modifica (`POST`, `PUT`, `PATCH`, `DELETE`)
  fatta con la sessione. Token mancante o diverso → `403 CSRF_INVALID`.
  Sono esenti le chiamate senza sessione: `POST /auth/login`, `/auth/mfa/verify`, `/auth/mfa/setup` ed
  `/auth/mfa/enable` con `challengeId`, `/auth/password/forgot`, `/auth/password/reset`.
- **Messaggi non rivelatori**: login, password dimenticata e verifica dei collegamenti non dicono mai se
  un indirizzo e-mail esiste.
- Le password non compaiono mai in log, audit, messaggi d'errore o `details`.
- Il tenant si ricava dall'utente della sessione, mai dal client (come oggi con `X-Demo-User`).

### 1.1 Compatibilità con il backend di oggi

Il frontend chiama per prima cosa `GET /auth/config`:

| Risposta | Comportamento del frontend |
|---|---|
| `200` con il corpo del §2 | accesso vero (con o senza modalità dimostrativa) |
| `404` (backend di oggi) | **esattamente il comportamento attuale**: utente demo, header `X-Demo-User`, selettore nella barra laterale, nessuna pagina di accesso |
| errore di rete, `5xx`, corpo non valido **[precisazione]** | come `404` (non si può verificare l'accesso: si resta come prima; le API proteggono comunque i dati) |

Il backend dell'accesso quindi può arrivare in qualunque momento: finché `/auth/config` dà 404 non cambia nulla.

### 1.2 Modalità dimostrativa

Con `demoMode: true` il backend accetta **anche** l'header `X-Demo-User` (come oggi) e risponde a
`GET /demo-users`. Il frontend mostra gli utenti demo dichiarandoli «Modalità dimostrativa» (riquadro
distinto nella pagina di accesso, etichetta nella barra laterale). Se c'è una sessione vera vince la
sessione: il frontend in quel caso non manda `X-Demo-User`.
Con `demoMode: false` il backend **deve** rifiutare `X-Demo-User` (401) e `GET /demo-users` (404).
In produzione `demoMode` deve essere `false`.

---

## 2. Configurazione

### `GET /auth/config` (pubblico)

```json
{ "demoMode": false, "passwordPolicy": { "minLength": 12 }, "mfa": { "available": true } }
```

- `passwordPolicy.minLength`: il frontend lo usa per spiegare le regole e per il controllo lato schermo
  (il server ricontrolla sempre). Se manca, il frontend usa 12.
- `mfa.available`: se `false` il frontend non propone di attivare il secondo fattore.

---

## 3. Sessione

### `GET /auth/session`

`200`:

```json
{
  "user": { "id": "uuid", "name": "Franco Serra", "email": "franco@ente.example", "roles": ["caio", "admin"], "tenantId": "uuid", "tenantName": "Alfa S.p.A." },
  "csrfToken": "opaco",
  "expiresAt": "2026-12-04T20:00:00Z",
  "idleTimeoutSeconds": 1800,
  "mfa": { "enabled": true, "required": true },
  "mustChangePassword": false
}
```

`401 UNAUTHENTICATED` se non c'è sessione valida.

- `roles` **[precisazione]**: i ruoli di governo di oggi (`caio`, `compliance`, …) più `admin` per
  l'amministratore degli accessi del tenant. Il frontend continua a usare `GET /me` per il ruolo di governo
  (menu, permessi) e usa `roles` solo per «Il mio accesso» e per la voce «Utenti e accessi» (`admin`).
- `GET /me` con la sessione vera risponde come oggi, con `authMethod: "password"` **[precisazione]**.
- `expiresAt`: fine assoluta della sessione (non si allunga). `idleTimeoutSeconds`: inattività massima.
  Dalla auth-0.1.4 non si allunga nemmeno ruotando la sessione senza credenziali complete («esci da tutti i
  dispositivi», cambio password con il secondo fattore attivo): la sessione nuova eredita `expiresAt` e
  `recentAuthUntil` della precedente.
- **Attività e inattività [precisazione]**: ogni richiesta autenticata fatta dall'utente azzera il
  conto dell'inattività, **compresa `GET /auth/session`** (è ciò che fa «Resta collegato»).
  Le richieste automatiche del frontend portano l'header `X-Activity: background` (oggi: il controllo
  periodico delle notifiche ogni 60 s) e **non** devono azzerare l'inattività, altrimenti la sessione non
  scadrebbe mai con la pagina aperta.
- `mustChangePassword: true` (password provvisoria): il frontend porta subito a «Scegli la tua password».
  Consigliato: finché è vero, il server accetta solo `/auth/*` e risponde `403 PASSWORD_CHANGE_REQUIRED`
  alle altre API **[precisazione]**.
- Rinnovo dell'identificativo di sessione a ogni accesso riuscito e a ogni cambio di password o di
  secondo fattore (contro la fixation).

### Scadenza lato schermo

Il frontend avvisa 2 minuti prima della scadenza per inattività («Sei ancora qui?» con «Resta collegato»)
e 5 minuti prima della fine assoluta. Allo scadere chiama `POST /auth/logout` (può rispondere 401: va
bene) e porta a `/accedi?next=…`.

### 401 su qualunque chiamata

Con l'accesso vero attivo, ogni `401` con codice `UNAUTHENTICATED` (o senza corpo) su una chiamata che
non sia `/auth/*` riporta alla pagina di accesso conservando la destinazione in `?next=`.
Il frontend accetta in `next` **solo percorsi interni**: deve cominciare con `/`, non con `//` né `/\`,
senza caratteri di controllo né `\`; le pagine di accesso stesse non valgono come destinazione.
Tutto il resto porta a `/` (niente open redirect).

---

## 4. Accesso

### `POST /auth/login`

Corpo: `{ "email": "…", "password": "…" }` (l'e-mail va confrontata senza maiuscole/spazi).

| Esito | Risposta |
|---|---|
| credenziali giuste, nessun secondo fattore | `200 { "status": "ok" }` + cookie di sessione |
| secondo fattore attivo | `200 { "status": "mfa_required", "challengeId": "…" }` (nessuna sessione ancora) |
| secondo fattore obbligatorio ma non attivo | `200 { "status": "mfa_setup_required", "challengeId": "…" }` |
| e-mail sconosciuta **o** password sbagliata **o** account senza password (invitato) | `401 INVALID_CREDENTIALS`, **stesso messaggio e stessi tempi** |
| troppi tentativi | `429 TOO_MANY_ATTEMPTS`, `details.retryAfterSeconds` (e header `Retry-After`) |
| account disattivato | `423 ACCOUNT_DISABLED` — **solo dopo** aver verificato la password giusta **[precisazione]** |
| corpo non valido | `400 VALIDATION_ERROR` |

- Blocco: dopo **5** tentativi sbagliati sulla stessa e-mail (anche inesistente) il server blocca per un
  tempo crescente (es. 60 s, poi di più) e conta anche per IP. Il frontend mostra un conto alla rovescia
  da `retryAfterSeconds` e tiene spento il pulsante.
- `challengeId`: opaco, monouso, scade dopo 5 minuti, legato all'utente; non apre una sessione.

### `POST /auth/mfa/verify`

Corpo: `{ "challengeId": "…", "code": "123456" }` — `code` è il TOTP a 6 cifre **oppure** un codice di
recupero (il frontend lo manda in maiuscolo; il server ignori spazi e trattini nel confronto).

- `200 { "status": "ok" }` + cookie di sessione. Un codice di recupero usato non vale più.
- `401 INVALID_CODE` (codice sbagliato o già usato).
- `429 TOO_MANY_ATTEMPTS` con `retryAfterSeconds` (dopo 5 codici sbagliati sulla stessa sfida).
- `410 CHALLENGE_EXPIRED` **[precisazione]**: sfida sconosciuta o scaduta → il frontend torna a e-mail e password.
- TOTP: RFC 6238, SHA-1, 6 cifre, 30 s, tolleranza ±1 intervallo, un codice non si riusa nella sua finestra.

### `POST /auth/mfa/setup`

Corpo: `{ "challengeId": "…" }` (attivazione obbligata durante l'accesso) oppure `{}` con la sessione
(attivazione da «Il mio accesso»).

`200 { "secret": "BASE32…", "otpauthUri": "otpauth://totp/AI%20Governance%20Hub:email?secret=…&issuer=AI%20Governance%20Hub&algorithm=SHA1&digits=6&period=30" }`

- Il segreto resta «in attesa» finché non è confermato da `enable`; una nuova chiamata lo sostituisce.
- Il frontend disegna il codice QR **in locale** dall'`otpauthUri` (nessun servizio esterno) e mostra anche
  la chiave da copiare. Accetta solo URI che cominciano con `otpauth://totp/`.
- Errori: `410 CHALLENGE_EXPIRED`; `401 UNAUTHENTICATED` (senza sfida e senza sessione);
  `409 MFA_ALREADY_ENABLED` **[precisazione]**.

### `POST /auth/mfa/enable`

Corpo: `{ "challengeId"?: "…", "code": "123456", "currentPassword"?: "…" }` — `currentPassword` obbligatoria senza
`challengeId` (da «Il mio accesso», auth-0.1.2); l'attivazione chiude tutte le altre sessioni dell'utente.

`200 { "recoveryCodes": ["K7QF-2M9X", …] }` — 10 codici, **mostrati una sola volta** (il server ne
conserva solo l'hash). Con `challengeId` l'attivazione **completa anche l'accesso**: il server apre la
sessione nella stessa risposta **[precisazione]**; il frontend la rilegge dopo che l'utente ha confermato
«Li ho salvati».

Errori: `401 INVALID_CODE`, `410 CHALLENGE_EXPIRED`, `409 MFA_SETUP_MISSING` (manca `setup`) **[precisazione]**.

### `POST /auth/mfa/disable` (sessione)

Corpo: `{ "password": "…", "code": "123456" }` → `204` (nuova sessione; tutte le altre sessioni dell'utente sono chiuse, auth-0.1.2).

Errori **[precisazione]**: `400 INVALID_CURRENT_PASSWORD`, `400 INVALID_CODE` (non 401: un 401 vorrebbe
dire «sessione scaduta» e riporterebbe all'accesso), `403 MFA_REQUIRED` se per il ruolo è obbligatorio.

### `POST /auth/logout`

`204`; cancella il cookie e invalida la sessione lato server. Idempotente (senza sessione: `204` o `401`,
il frontend esce comunque).

---

## 5. Password

### `POST /auth/password/forgot` (pubblico)

Corpo: `{ "email": "…" }` → **sempre `204`** (anche se l'indirizzo non esiste). Se esiste ed è attivo, il
server manda un collegamento `/password/imposta/:token` (scopo `reset`). `400` solo se il corpo non è
un'e-mail; `429` con `retryAfterSeconds` contro gli abusi. Il frontend mostra sempre: «Se l'indirizzo è
registrato, riceverai a breve un'e-mail con le istruzioni».

### `GET /auth/password/token/:token` (pubblico)

`200 { "purpose": "invite" | "reset", "email": "…", "expiresAt": "…" }`

- `410 TOKEN_EXPIRED`, con `details.purpose` **[precisazione]** (serve a dire che cosa fare: chiedere un
  nuovo invito all'amministratore oppure un nuovo collegamento di reimpostazione).
- `404 NOT_FOUND` per token sconosciuto o già usato.
- Token: casuale ≥ 128 bit, conservato come hash, monouso. Validità consigliata: invito 72 ore, reimpostazione 1 ora.
- La pagina `/password/imposta/:token` del frontend ha il token nel percorso: il server non lo deve
  registrare nei log di accesso; la pagina non carica risorse esterne (Referrer-Policy già impostata).

### `POST /auth/password/reset` (pubblico)

Corpo: `{ "token": "…", "newPassword": "…" }` → `204`. Imposta la password, attiva un account invitato,
azzera `mustChangePassword`, consuma il token e **chiude tutte le sessioni aperte** dell'utente.
Non apre una sessione: il frontend porta all'accesso con l'e-mail già scritta.

Errori: `400 WEAK_PASSWORD` con `details.reasons[]`, `410 TOKEN_EXPIRED`, `404 NOT_FOUND`.

Codici di `reasons` che il frontend traduce **[precisazione]**: `TOO_SHORT`, `TOO_LONG`, `TOO_COMMON`,
`CONTAINS_EMAIL` (contiene e-mail o nome), `BREACHED` (in elenchi di password rubate),
`SAME_AS_CURRENT`. Codici sconosciuti → messaggio generico.

### `POST /auth/password/change` (sessione)

Corpo: `{ "currentPassword": "…", "newPassword": "…" }` → `204`; azzera `mustChangePassword`,
rinnova la sessione corrente e chiude le altre.

Errori **[precisazione]**: `400 INVALID_CURRENT_PASSWORD` (non 401, vedi sopra), `400 WEAK_PASSWORD`
(anche con `SAME_AS_CURRENT`), `429`.

---

## 6. Amministrazione degli accessi (ruolo `admin` del tenant, sessione vera)

Tutte le chiamate valgono solo per utenti dello stesso tenant (altrimenti `404`); senza ruolo `admin` → `403 FORBIDDEN`.
Ogni azione finisce nell'audit dell'organizzazione (chi, su chi, quando; mai password o token).
Dalla auth-0.1.3 `invite`, `disable`, `enable` e `mfa/reset` richiedono un'autenticazione recente (altrimenti `403
REAUTH_REQUIRED`, si conferma con `POST /auth/reauthenticate`) e nessuna vale sul proprio account.

### `GET /users` **[precisazione: nuovo, serve all'elenco]**

`200` → array di
`{ "id", "name", "email", "roles": [], "status": "active" | "invited" | "disabled", "mfaEnabled": bool, "lastLoginAt": "…" | null, "resetRequestedAt": "…" | null }` (`resetRequestedAt` dalla auth-0.1.2).

### `POST /users/:id/invite`

`200 { "link": "https://…/password/imposta/<token>", "expiresAt": "…" }`.
Finché non c'è l'invio delle e-mail, il collegamento lo vede l'amministratore e lo consegna a mano (la
pagina lo mostra in un campo da copiare, con la scadenza). Un nuovo invito annulla i precedenti.
`409 USER_DISABLED` se l'utente è disattivato **[precisazione]**. Il frontend propone l'invito solo per
gli utenti `invited`; chi ha già una password e la dimentica usa «Password dimenticata?».

### `POST /users/:id/disable` · `POST /users/:id/enable`

`204`. La disattivazione chiude subito le sessioni dell'utente e annulla i suoi inviti.
`409 CANNOT_DISABLE_SELF` per il proprio account **[precisazione]**.

**[auth-0.1.5, 5 dicembre 2026, nessun cambio di forma]** La disattivazione segna anche l'utente come non attivo
(`users.active = false`) e, nella stessa transazione, ricalcola gli incarichi: chi è disattivato smette di essere
approvatore della sorveglianza (`recomputeApprovers`) e assegnatario o responsabile nelle verifiche indipendenti
(compiti, azioni dei rilievi, verificatori; un incarico di verifica il cui capo è disattivato prima del rapporto viene
annullato). Le riassegnazioni compaiono nel registro (`assignee_recomputed` / `assignee_missing`). La riattivazione
rimette `active = true` ma non restituisce gli incarichi già passati ad altri.

### `POST /users/:id/mfa/reset`

`204`. Toglie segreto e codici di recupero; se per il ruolo il secondo fattore è obbligatorio, al prossimo
accesso il login risponde `mfa_setup_required`. Chiude le sessioni dell'utente. Sul proprio account →
`409 CANNOT_RESET_SELF` (auth-0.1.2).

---

## 7. Riepilogo dei codici d'errore

| Codice | Stato | Dove |
|---|---|---|
| `UNAUTHENTICATED` | 401 | qualunque chiamata senza sessione valida (il frontend torna a `/accedi`) |
| `CSRF_INVALID` | 403 | richiesta che modifica senza `X-CSRF-Token` valido |
| `INVALID_CREDENTIALS` | 401 | login |
| `TOO_MANY_ATTEMPTS` | 429 | login, verify, forgot, change (`details.retryAfterSeconds`) |
| `ACCOUNT_DISABLED` | 423 | login (dopo la password giusta) |
| `INVALID_CODE` | 401 / 400 | verify, enable (401); disable (400) |
| `CHALLENGE_EXPIRED` | 410 | verify, setup, enable |
| `MFA_REQUIRED` | 403 | disable |
| `MFA_ALREADY_ENABLED`, `MFA_SETUP_MISSING` | 409 | setup, enable |
| `TOKEN_EXPIRED` | 410 | token, reset (`details.purpose`) |
| `WEAK_PASSWORD` | 400 | reset, change (`details.reasons[]`) |
| `INVALID_CURRENT_PASSWORD` | 400 | change, disable |
| `PASSWORD_CHANGE_REQUIRED` | 403 | altre API con `mustChangePassword` |
| `USER_DISABLED`, `CANNOT_DISABLE_SELF`, `CANNOT_RESET_SELF`, `CANNOT_INVITE_SELF` | 409 | amministrazione |
| `REAUTH_REQUIRED` | 403 | azioni forti dell'amministratore e `logout-everywhere` senza autenticazione recente (auth-0.1.3) |
| `VALIDATION_ERROR` | 400 | enable senza `currentPassword`; JSON oltre 32 livelli |

---

## 8. Mock del frontend

`frontend/src/mocks/auth.ts` implementa tutto il contratto sui dati finti. Con `npm run dev:mock`
`demoMode` è `true` (la demo con gli utenti demo resta com'era); per provare l'accesso vero:
«Accedi con il tuo account» in fondo alla barra laterale, oppure `/accedi`. Con `VITE_MOCK_DEMO=false`
(variabile d'ambiente all'avvio del dev server) si prova l'accesso senza modalità dimostrativa.

Password di tutti gli account finti: `Accesso-Demo-2026`. Codice TOTP valido nei mock: `123456`.

| Account | Caso |
|---|---|
| `franco.serra@alfa.example` | CAIO e amministratore degli accessi: entra subito |
| `laura.conti@alfa.example` | secondo fattore attivo (codice `123456` o recupero `K7QF-2M9X`, `P3LD-8WTR`, `Z5NB-4HCV`) |
| `marco.rinaldi@alfa.example` | secondo fattore obbligatorio da attivare al primo accesso |
| `giulia.moretti@alfa.example` | account disattivato |
| `paolo.greco@alfa.example` | password provvisoria `Provvisoria-2026`: al primo ingresso va cambiata |
| `sara.vitale@alfa.example` | invitata: `/password/imposta/invito-valido` |
| `davide.ruggiero@alfa.example` | invito scaduto: `/password/imposta/invito-scaduto` |
| — | `/password/imposta/reimposta-valido`: reimpostazione della password di Franco |

Gli altri utenti demo hanno un account attivo con la stessa password (`nome.cognome@alfa.example` o
`@beta.example`; Anna Ricci è amministratrice di Beta). Dopo 5 tentativi sbagliati sulla stessa e-mail
l'accesso si blocca per 60 secondi. La sessione dei mock vive in memoria: ricaricare la pagina la chiude
(come succede ai dati finti).
