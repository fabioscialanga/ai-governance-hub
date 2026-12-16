# Chi dà potere a chi — tabella dei casi (giri 26–31)

Giro 26, 12 dicembre 2026; aggiornata al giro 27 e al giro 28, 13 dicembre 2026. Lo sviluppatore del backend la scrive PRIMA del
codice, come chiesto dal coordinatore.
Le celle sono generate da `backend/test/power-matrix.ts` (`npx tsx test/power-matrix-print.ts`). È la stessa fonte
che usano i test parametrici `backend/test/giro26-matrix.test.ts`, `backend/test/giro27-matrix.test.ts` e
`backend/test/giro28-matrix.test.ts`: se si
cambia una cella qui senza cambiare il codice, i test falliscono.

## Che cosa garantisce la vista Sicurezza, e contro chi

La vista «Sicurezza degli accessi» legge il registro. Alcune righe del registro le scrive il database da solo, con
trigger che l'applicazione non può spegnere: i cambi di ruolo, di amministrazione, di accesso e della posta in uscita
(`db.*`), con l'utente del database e la transazione in cui sono avvenuti. Le altre righe le scrive il server
dell'applicazione, con le credenziali `agh_app`. La vista confronta le due cose.

**Contro chi usa la piattaforma normalmente** (anche un amministratore che vuole fare di nascosto): ogni cambio di
ruolo, amministrazione, accesso e posta compare, con la persona che l'ha fatto, e chi riceve gli avvisi lo sa.

**Che cosa regge anche se qualcuno ruba le credenziali `agh_app`** (le credenziali del server, non quelle del
proprietario del database):

- un cambio di ruolo, amministrazione, accesso o posta lascia sempre la sua riga `db.*` nel registro: `agh_app` non la
  evita e non la modifica né la cancella (il registro non si modifica);
- una riga `agh_app` che racconta il cambio al contrario (una nomina chiamata revoca, una riattivazione chiamata
  disattivazione) non lo nasconde: il cambio resta «da guardare» e la riga dice che non corrisponde;
- quando una voce accompagna un cambio registrato dal database, la frase che si legge viene dai valori scritti dal
  database, non dal testo scritto dall'applicazione (per le voci isolate vedi sotto, R38-2);
- la posta in uscita si cambia solo con la funzione del database, solo a nome di un amministratore degli accessi
  attivo; ogni cambio scarta i collegamenti d'accesso non spediti e lascia la sua riga nel registro. Il database scrive
  anche un avviso a tutti gli amministratori, alla CAIO e alla compliance, compreso chi è indicato come autore: l'avviso
  però **non** è garantito contro chi ha le credenziali `agh_app` (vedi sotto, R38-1);
- la riga di un collegamento d'accesso già in coda non si riscrive: persona, parametri (via quale posta) e stato
  restano quelli; una riga scartata non torna in coda;
- la voce del comando dei dati dimostrativi non nasconde nulla se non è scritta dal proprietario.

**Che cosa NON regge contro chi ha le credenziali `agh_app`**:

- può dichiarare di essere un qualsiasi amministratore: il database lo scrive come «persona dichiarata
  dall'applicazione, non verificabile» (`actorVerified` è sempre falso). In questo modo può anche portare la posta in uscita
  su un server suo, a nome di un amministratore vero: i collegamenti d'accesso creati dopo partirebbero da lì. Resta la
  riga nel registro, visibile nella vista;
- **l'avviso «posta cambiata» si può far sparire (R38-1, gravità Bassa, aperto alla chiusura del progetto)**: `agh_app`
  può scrivere sulla tabella degli avvisi, quindi può occupare in anticipo il posto dell'avviso del database, oppure
  riscriverlo, segnarlo come letto o spostarlo a un'altra persona. Unito a una voce coerente, il cambio della posta
  compare nella vista come voce normale e nessuno riceve l'avviso. Non contare sull'avviso: guarda il registro;
- **una voce isolata si legge come un fatto (R38-2, informativo, aperto)**: una riga scritta da `agh_app` senza alcun
  cambio accanto (per esempio «Ruolo tolto a…») compare come voce normale anche se il fatto non è avvenuto. Fa fede lo
  stato vero della persona in «Utenti e accessi», non la frase;
- può scrivere accanto a un cambio una voce coerente che lo racconta bene: il cambio non è più «da guardare», ma la voce
  resta visibile, con il nome della persona e i valori veri;
- può scrivere direttamente dati che non hanno ancora una riga `db.*`: password e gettoni d'accesso, indirizzi e-mail
  degli account, nuove righe nella coda della posta, avvisi;
- chi ha le credenziali del **proprietario** del database può fare tutto, compreso spegnere i trigger: la vista lo
  segnala solo finché il registro e i trigger restano quelli.

**Misure di esercizio che servono davvero** (non le fa il codice):

- credenziali del database separate e custodite: quelle del proprietario non stanno sul server dell'applicazione e si
  usano solo per migrazioni e manutenzione;
- registro con la catena di impronte, verificata ogni notte dal giro automatico (già presente), e qualcuno che guarda
  se la verifica non torna;
- copia fuori dal server: l'impronta di testa della catena (`npm run audit:head -- --sign`) e, se si può, una copia del
  registro, in un posto dove chi gestisce il server non può riscrivere;
- verifica esterna periodica: qualcuno che non gestisce il server controlla con `npm run audit:verify -- --signature`
  che la catena di oggi contenga ancora la testa conservata fuori.

Nessuna di queste misure è assoluta: rendono un abuso visibile e più difficile da nascondere, non impossibile.

## Giro 38: il fatto lo racconta il database (R37-1 … R37-3, seme)

Nessuna cella cambia esito. Prove: `backend/test/giro38-agh-app-punto-unico.test.ts`.

- **Il tipo della copertura conta**: una «nomina» copre solo un ruolo di governo dato o l'amministrazione data, una
  «revoca» solo il contrario. Una voce che non corrisponde al cambio del database è «da guardare» e lo dice.
- **La frase viene dal database** per le voci che accompagnano un cambio: «Nomina registrata per Carla: ruolo da
  Acquisti a CAIO.», mai il nome dell'evento.
- **Autore**: dal giro 38 la voce copre solo se ha la stessa persona dichiarata al database; se nessuno è dichiarato,
  una voce a nome di qualcuno non copre.
- **Posta in uscita da un punto unico del database**: il server non scrive più la tabella; ogni cambio scarta tutti i
  collegamenti d'accesso non spediti e avvisa tutti gli amministratori, compreso chi l'ha fatto. Fuori dal punto unico
  il cambio è sempre «da guardare» e l'avviso è urgente.
- **Ricontrollo finale** (`06-verifica-owasp.md` §0): i punti sopra reggono; restano aperti R38-1 (l'avviso si può far
  sparire con le credenziali `agh_app`) e R38-2 (voce isolata), descritti nella sezione precedente.
- **Coda della posta**: un collegamento d'accesso in coda non si riscrive e non torna in coda.
- **Seme**: il comando dei dati dimostrativi non produce più voci «cambiati direttamente nel database».

## Giro 37: coperture coerenti e posta che non cambia in silenzio (R35-1 … R35-3)

Nessuna cella cambia esito. Prove: `backend/test/giro37-residui-giro35.test.ts`.

- **Una voce della piattaforma nasconde un cambio registrato dal database solo se racconta lo stesso cambio**: stessa
  persona, stessa direzione (disattivata/riattivata), stesso ruolo, stesso valore dell'amministrazione. E ne nasconde uno
  solo. Chi disattiva Marco e scrive «riattivato» a nome di un altro, o copre due cambi con una voce, lascia il cambio
  «da guardare». Lo stesso vale per la voce del comando da riga di comando del giro 36.
- **Posta in uscita**: il database tiene un numero di versione che solo lui scrive. Ogni cambio di server, porta,
  utente, password o mittente fatto con le credenziali dell'applicazione scarta i collegamenti in coda, toglie «chi l'ha
  scelta» (se non è un amministratore attivo) e lascia nel registro «Posta in uscita cambiata direttamente nel
  database», da guardare. Senza chi l'ha scelta, inviti e reimpostazioni non partono da quella posta: tornano a chi li
  genera, come senza posta, finché un amministratore non la salva di nuovo. Il collegamento non arriva più al server di
  chi attacca con l'origine attribuita a un altro.
- **Invii falliti**: all'amministratore arrivano solo i 5 esiti generici della prova; nome inesistente e indirizzo interno
  sono entrambi «server di posta non raggiungibile». Il dettaglio resta nel log del server.

## Giro 36: il primo avvio non è più un falso allarme

Nessuna cella cambia esito. Dopo `npm run setup` la pagina «Sicurezza degli accessi» mostrava in cima «Ruolo o
amministrazione cambiati direttamente nel database»: era il comando d'installazione che creava il primo amministratore.

- Il comando di primo avvio e quello di recupero (`npm run auth:create-admin`) girano solo come proprietario dello
  schema e scrivono `auth.admin_bootstrapped` nella stessa transazione del cambio. Testo nel registro: «Primo
  amministratore degli accessi creato durante l’installazione, da riga di comando: …» oppure «Amministratore degli
  accessi ripristinato da riga di comando, con il comando di recupero: …».
- La vista nasconde il cambio `db.*` solo se lo ha scritto il **proprietario** (lo dice il database) e nella stessa
  transazione, sulla stessa persona, c'è quella voce. Migrazione `0067`: ogni riga nuova del registro riceve dal
  database `db_session_user` (l'utente con cui ci si è collegati, che agh_app non può cambiare).
- La voce resta: primo avvio (nella stessa transazione è nata l'organizzazione) = voce normale, «Niente, se
  l’installazione l’hai fatta tu»; recupero = **da guardare**, «fatto dal terminale del server con il comando di
  recupero»; voce uguale scritta con le credenziali dell'applicazione = **da guardare**, «scritta con le credenziali
  dell’applicazione».
- Non nasconde i cambi fatti a mano: un cambio di agh_app (anche con le voci del primo avvio scritte a mano nella stessa
  transazione) o del proprietario senza il comando resta «da guardare». `auth.admin_bootstrapped` non è più fra le voci
  che coprono `db.access_state_changed` per le regole del giro 32.
- Il proprietario dello schema può comunque scrivere a mano anche la voce del comando (come può sospendere i trigger):
  è il rischio residuo già accettato in `backend/README.md`, «Sicurezza operativa».
- Installazioni di prima: il registro non si riscrive. Le righe del primo avvio scritte dopo la `0062` (transazione
  timbrata, `db_session_user` vuoto) si riconoscono dal cambio `db.*` registrato dal database per il proprietario e
  dalla nascita dell'organizzazione nella stessa transazione: l'allarme sparisce da solo. Prima della `0062` (nessuna
  transazione registrata) resta la regola di prima.
- Prove: `backend/test/giro36-primo-avvio.test.ts`.

## Giro 35: chi ha scelto il server di posta usato davvero (R34-1 … R34-3)

Nessuna cella cambia esito. Si chiude la strada per cui un amministratore riceveva collegamenti messi in coda da un
altro risultando origine quest'ultimo. Provato in `backend/test/giro35-residui-sicurezza.test.ts`.

- **Cambiare o togliere la posta dell'organizzazione** scarta i collegamenti d'accesso ancora in coda per quella posta:
  chi mette un suo server non riceve i collegamenti accodati con il server di un altro. Vanno rigenerati, e da quel
  momento l'origine `tenant_mail` è di chi ha messo il server nuovo.
- **Al momento dell'invio** il collegamento parte solo se la posta è ancora quella della messa in coda (stessa impronta,
  stessa persona), solo dal canale scelto allora (server o organizzazione), e l'origine si registra (di nuovo) per chi
  ha scelto il server usato. Se qualcosa non torna, non parte.
- **Modalità rigorosa accesa mentre un collegamento parte**: la riga resta scartata e il collegamento è annullato;
  vale anche per le persone con ruolo ordinario.
- Le funzioni del database non si lasciano più ingannare dalle tabelle temporanee (R32-1): proposte di spegnimento,
  cambi di accesso e di ruolo lasciano sempre l'evento nel registro vero.

## Giro 34: collegamenti dalla posta dell'organizzazione (solo modalità predefinita) e «password dimenticata»

Nessuna cella qui sotto cambia esito; cambia il **canale** dei collegamenti nella modalità predefinita. Provato in
`backend/test/giro34-access-mail.test.ts`.

| Modalità | invito / reimpostazione | codice d'attivazione | «password dimenticata?» |
|---|---|---|---|
| predefinita, posta del server | e-mail (server) | — | collegamento monouso (≤ 30 min) per e-mail |
| predefinita, solo posta dell'organizzazione | e-mail (organizzazione), mai «pulito» | — | collegamento monouso (≤ 30 min) per e-mail |
| predefinita, nessuna posta | a chi lo genera (come prima) | — | sola registrazione, collegamento da chi amministra |
| rigorosa, posta del server | e-mail (server), come prima | e-mail (server) o a chi propone | sola conferma, come prima |
| rigorosa, solo posta dell'organizzazione | consegna a mano, come prima | a chi propone | sola conferma, come prima |

- In modalità predefinita chi amministra può già ricevere in mano il collegamento (senza posta): passare dalla posta
  dell'organizzazione non gli dà niente in più. Per questo la consegna conta come **non pulita**
  (`credentials_source: email_unconfirmed`) e chi ha impostato quella posta diventa **origine** delle credenziali
  (12 mesi, rif. `tenant_mail`): se poi si accende la modalità rigorosa, le regole sulle origini valgono come se il
  collegamento fosse passato da lui.
- **Accendere la modalità rigorosa** scarta i collegamenti ancora in coda per la posta dell'organizzazione; il giro
  d'invio rilegge la modalità subito prima di spedire e non spedisce più da quella posta.
- **«Password dimenticata?» in autonomia** (modalità predefinita con posta): risposta identica per indirizzi esistenti e
  sconosciuti (tutto avviene dopo la risposta), limiti per indirizzo e per IP, collegamento monouso di al più 30 minuti,
  al più uno ogni 15 minuti per persona (chi ripete l'indirizzo di un altro non gli annulla di continuo i collegamenti),
  mai per chi aspetta un invito o una consegna a conoscenza divisa. Il secondo fattore resta richiesto: la sola casella
  di posta non basta a entrare. In modalità rigorosa resta la sola conferma.

## Giro 33: impostazioni dall'area amministrativa (chiave dell'assistente, posta in uscita)

Non sono poteri su persone e non cambiano nessuna cella qui sotto. Attese in `backend/test/power-matrix.ts`
(`SETTINGS_WHO`, `settingsExpected`), provate per ruolo in `backend/test/giro33-admin-settings.test.ts`. Scelta del
proprietario: sono configurazioni di chi installa.

| Chi | vede lo stato | salva, sostituisce, toglie, prova |
|---|---|---|
| amministratore di sistema senza ruolo di governo (`access_admin`, chi installa) | sì | sì |
| CAIO che è anche amministratore di sistema | sì | sì |
| CAIO, Compliance, vertice, auditor, ruoli ordinari | no (403) | no (403) |

- Per cambiare: sessione vera con secondo fattore, autenticazione recente, token anti-CSRF. Con la sola intestazione
  dimostrativa → 403.
- **Nessuna seconda persona**, con il governo rigoroso degli accessi acceso o spento. Motivo: non danno poteri nella
  piattaforma né su altre persone; l'indirizzo del fornitore del modello è fissato dal server; ogni cambio è nel
  registro e manda un avviso di sicurezza a CAIO, Compliance e agli altri amministratori; togliere riduce l'esposizione.
- (Regola del giro 33, dal giro 34 valida solo per la modalità rigorosa e per i codici d'attivazione, vedi sopra.)
  **Collegamenti e codici d'accesso non passano mai dalla posta dell'organizzazione** (solo da quella del server): chi
  amministra sceglie quel server di posta e potrebbe leggerli. Così le credenziali «pulite» (e-mail a indirizzo
  confermato) e la consegna a conoscenza divisa del giro 27 restano come nelle celle qui sotto.
- Rischio che resta, detto chiaramente: un amministratore può sostituire la chiave dell'assistente con una propria (i
  racconti letti dall'assistente vanno allora al fornitore con il suo account) o la posta con un server suo (gli avvisi
  passano da lì). Entrambe le cose sono nel registro e avvisano i ruoli di governo.

## Giro 31: difetti Bassi della riprova del giro 30 (R30-1 … R30-4)

Scritto prima del codice. Celle toccate: «accendere», «spegnere», «conferma di una proposta fatta da chi non è più
attivo»; nessuna cella cambia esito per chi usa l'applicazione.

- **R30-2 — riaccensione, nessuna eccezione.** Accendendo l'opzione si revocano TUTTI i collegamenti aperti (invito,
  reimpostazione) di chi governa o amministra coniati dall'ultimo spegnimento, **compresi quelli sull'account di chi
  accende** (anche se coniati da un altro amministratore). Verificato: collegamenti «per sé» coniati da chi accende non
  esistono dalle API (`CANNOT_INVITE_SELF`, `CANNOT_RESET_SELF`); una reimpostazione chiesta da sé con «password
  dimenticata» è revocata anch'essa (chi accende ha già una sessione e può chiederne un'altra). Quindi nessuna esclusione.
- **R30-1 — ciò che il database attesta e ciò che gli viene dichiarato.**
  - (a) L'attesa senza seconda persona si conta da `access_mode_proposals.created_at`, riempita dal database
    (`clock_timestamp()` in un trigger, qualunque valore arrivi) e non modificabile: la liberazione vuole
    `created_at + 24 ore` passate E `release_at` passata, entrambe con l'orologio del database. Retrodatare
    `proposed_at` non accorcia più l'attesa.
  - (b) Ogni cambio di `users.active` e di `auth_accounts.disabled_at` lascia un evento `db.access_state_changed`
    scritto da un trigger (come `db.role_or_admin_changed` per ruoli e amministrazione), con l'utente del database e
    l'indicazione se il server ha dichiarato di passare dal punto unico (dichiarazione, non prova).
  - (c) L'evento di chiusura scritto da `agh_access_mode_close` ha `auth_method = 'database'` (non più «password»: la
    funzione non lo sa) e in `after` separa `attested` (ciò che il database ha controllato: stato della proposta, che
    il decisore indicato è una persona attiva con titolo e diversa da chi propone, tempi con il suo orologio, utente del
    database) da `declared` (decisore indicato e utente applicativo dichiarato dal server, `app.user_id`).
    Nel codice non esiste un contesto di sessione verificabile dal database: chi ha le credenziali applicative può
    anche scrivere sessioni, quindi non lo inventiamo.
  - **Limite che resta (scritto):** chi ha le credenziali applicative del database (`agh_app`) è fuori dal modello:
    non può più spegnere in silenzio né accorciare l'attesa, ma può far comparire come decisore un'altra persona con
    titolo. L'autore di un evento scritto con quelle credenziali non è garantito dal database.
- **R30-3 — scadenza e lucchetti.** Tutte le strade sulla proposta di spegnimento (proposta, conferma, respinta,
  annullo, scadenza, decadenza) prendono prima lo stesso lucchetto dell'organizzazione e solo dopo toccano le righe.
  La scadenza si registra in una transazione propria, prima dell'atto: non la annulla l'errore dell'atto. Su una
  proposta scaduta conferma, respinta e annullo rispondono `409 ACCESS_MODE_PROPOSAL_EXPIRED`.
- **R30-4 — chi propone non è più attivo.** Quando chi ha proposto lo spegnimento è disattivato o perde
  l'amministrazione, la proposta decade (`cancelled`, motivo «chi l'ha proposta non è più un amministratore attivo»,
  evento `access.strict_off_lapsed`), con una funzione del database che ricontrolla da sé che chi propone non è più
  attivo. Non blocca più le proposte nuove. La vista non dice mai `canConfirm: true` su una proposta di chi non è più
  attivo (`waitingFor` spiega).

## Giro 30: difetti della riprova 28–29 (R28-1 … R28-5)

Scritto prima del codice. Le celle toccate sono «spegnere», «accendere» e la riga nuova «conferma di una proposta fatta
da chi ha una richiesta di disattivazione in attesa».

- **R28-1 (Media) — l'interruttore nel database.** La riga in `access_mode_proposals` nasce solo `pending`, senza campi
  di esito, da un amministratore attivo della stessa organizzazione, con un'eventuale attesa di almeno 24 ore dalla
  proposta (trigger `BEFORE INSERT`). Chi ha le credenziali dell'applicazione (`agh_app`) NON può più aggiornare la riga:
  conferma, respinta, annullo, liberazione dopo l'attesa e scadenza passano dalla funzione `agh_access_mode_close`
  (SECURITY DEFINER), che:
  - **conferma o respinge** solo se chi decide è un'altra persona, attiva, amministratore degli accessi (non
    disattivato) o membro del vertice della stessa organizzazione;
  - **annulla** solo se chi decide è chi ha proposto;
  - **libera** solo se chi decide è chi ha proposto, l'attesa era stata fissata ed è finita secondo l'orologio del
    database, e oggi nell'organizzazione non c'è nessun'altra persona attiva con titolo (amministratore o vertice);
  - **spegne** davvero l'opzione (confermata o liberata) e scrive nel registro, nella stessa transazione, l'evento
    (`access.strict_disabled`, `access.strict_off_rejected`, `access.strict_off_cancelled`, `access.strict_off_expired`).
  - `agh_set_strict_access(false, …)` non spegne più nulla: rifiuta sempre. `agh_set_strict_access(true, …)` accende e
    scrive `access.strict_enabled`.
  - Il server controlla in più ciò che il database non vede (legami per origine, seconda persona negli ultimi 90 giorni,
    orologio di riferimento): il database è la rete di sicurezza contro chi ha le sole credenziali dell'applicazione.
  - Resta, noto: chi ha le credenziali dell'applicazione cambia ruoli e flag direttamente (lo registra il trigger
    `db.role_or_admin_changed`); chi ha quelle del proprietario è sopra tutto.
- **R28-2 (Bassa) — riaccensione.** Accendendo l'opzione si revocano i collegamenti aperti (invito, reimpostazione) di
  chi governa o amministra coniati mentre l'opzione era spenta (dall'ultimo spegnimento; da sempre se non è mai stata
  accesa), tranne quelli di chi accende. Lo fa la stessa funzione del database che accende. Chi non ha ancora la password riparte da una consegna regolare
  (nuovo collegamento: proposta in due persone, collegamento a chi conferma, codice a chi chiede). Il numero dei
  collegamenti revocati è nell'evento `access.strict_enabled`.
- **R28-3 (Bassa) — proposte sospese.** Finché c'è una richiesta di disattivazione in attesa per chi ha fatto una
  proposta, quella proposta non si conferma (409 `ROLE_PROPOSER_DISABLE_PENDING`; la vista ha `suspended: true` e
  `waitingFor` dice perché). Torna confermabile se la richiesta è annullata, respinta o scade; decade se la
  disattivazione è confermata. Vale anche per la proposta di spegnere il governo rigoroso.
- **R28-4 (Bassa) — avvisi.** In entrambe le modalità gli avvisi di nomine ai ruoli di governo e di amministrazione, di
  disattivazioni e riattivazioni di chi governa o amministra e del cambio dell'opzione arrivano a vertice, CAIO,
  **Compliance, auditor** e amministratori (tranne chi agisce). Nella modalità spenta l'avviso è urgente quando dà potere.
- **R28-5 (Bassa) — primo avvio con `--vertice-*`.** Scelta più semplice:
  - il membro del vertice creato dalla console **non** è amministratore degli accessi;
  - nasce con l'origine `console_same_hand` verso l'amministratore creato nella stessa esecuzione («stessa mano di chi
    ha installato»): a opzione accesa non conta come seconda persona libera di quell'amministratore (né lui per il
    vertice);
  - il terminale stampa il suo collegamento con l'avviso «consegnalo di persona al membro del vertice; non usarlo tu»;
  - per avere una seconda persona libera serve una persona nominata dopo (a opzione accesa, con la conferma);
  - il comando di recupero `auth:create-admin` resta com'è.

## Giro 29: due modalità — «Governo rigoroso degli accessi» è un'opzione, spenta in partenza

Decisione dell'utente (13 dicembre 2026). Chi installa è l'amministratore del sistema: deve poter creare persone e CAIO
subito, come in qualsiasi applicazione. Il meccanismo dei giri 19–28 (proposte, conferme in due persone, attese di 72
ore, origini, codici di attivazione) resta intero dietro l'opzione.

- **Sede:** `tenants.strict_access_governance` (booleano, predefinito `false`), con `strict_access_changed_at` e
  `strict_access_changed_by`. Migrazione `0059_giro29_strict_access_option.sql`. Organizzazioni nuove ed esistenti:
  **spenta** (anche il database dell'utente). Il seme dell'istanza di prova (`agh_sec`) e i test dei giri 19–28 la
  accendono.
- **Lettura:** `GET /me` → `strictAccessGovernance` (tutti); `GET /access-governance` (amministratori e vertice) con lo
  stato, chi l'ha cambiata e l'eventuale proposta di spegnimento.
- **Modalità spenta.** Per un amministratore degli accessi: creare con qualsiasi ruolo, cambiare ruolo, dare o togliere
  l'amministrazione, invitare e reinvitare, azzerare il secondo fattore, disattivare, riattivare → **effetto immediato**
  (200/201/204; niente 202, niente proposta, niente `releaseAt`). Il collegamento va a chi agisce (o per e-mail),
  senza codice. Le origini si scrivono ancora (storia) ma **non contano**: non limitano chi decide né chi conferma;
  `originWarning` assente; nessun azzeramento delle credenziali, nessuna attività «Consegnare le credenziali», nessun
  tetto del T-238, nessuna nomina con periodo di attesa. Le nomine si registrano in `role_appointments` con
  `via = 'direct'` (ammesso dal database solo con l'opzione spenta).
- **Restano SEMPRE, in entrambe le modalità:** secondo fattore e autenticazione recente per gli atti sensibili; nessuno
  agisce sul proprio account (ruolo, amministrazione, secondo fattore, riattivazione, collegamento); almeno un
  amministratore attivo (409 `LAST_ADMIN`); avviso «ultimo membro del vertice / ultimo auditor»; ultimo CAIO non si
  toglie; separazione dei compiti nelle decisioni di governo (`policy.ts`: chi chiede non approva la propria
  richiesta, attività, cancelli, verifiche — invariata); isolamento fra organizzazioni; limiti di frequenza (tetto agli
  inviti compreso); ogni atto nel registro e negli eventi di sicurezza, con avviso agli altri amministratori e ai ruoli
  di governo quando qualcuno riceve un ruolo di governo o l'amministrazione.
- **Modalità accesa:** tutto come al giro 28, invariato (le celle «Governo rigoroso acceso» sotto).
- **Cambiare l'opzione** (`PUT /access-governance`):
  - ACCENDERE: un amministratore degli accessi, con autenticazione recente; effetto immediato (200); evento `access.strict_enabled` nel registro e negli eventi di sicurezza, avviso agli altri amministratori e ai ruoli di governo
  - SPEGNERE: proposta (202) che conferma una seconda persona con le regole della modalità rigorosa (amministratore o vertice, libero, mai chi propone). Senza nessuno che possa confermare: attesa di 72 ore, poi la libera chi l’ha proposta (avviso urgente al gruppo di governo); se esiste una seconda persona ma è legata, resta in attesa. Alla conferma: le proposte sugli accessi in attesa DECADONO (stato `cancelled`, motivo «Decaduta: governo rigoroso degli accessi spento», evento `role.proposal_lapsed`), le attività «Consegnare le credenziali» aperte si annullano (esito `strict_off`); nessuna proposta viene applicata
- **Decisioni prese dallo sviluppatore (giro 29):**
  - le persone **mai attivate** (create e mai entrate) non decidono e non ricevono attività in **entrambe** le
    modalità: non è una regola di potere ma di realtà (non possono agire);
  - con l'opzione spenta la persona che aspettava una consegna del governo rigoroso (credenziali azzerate) riceve un
    collegamento normale da qualsiasi amministratore; si chiude tutto quando imposta la password;
  - una proposta di spegnimento la può annullare chi l'ha fatta; la respinge la seconda persona ammessa; scade come le
    altre proposte (14 giorni);
  - nel database dell'utente la migrazione fa **decadere** le proposte sugli accessi in attesa (stato `cancelled`,
    motivo «Decaduta: governo rigoroso degli accessi non acceso (migrazione 0059)») e annulla le attività «Consegnare le
    credenziali» aperte; le persone create in attesa di conferma (`pending_confirmation`, non attive) restano non
    attive: un amministratore le riattiva con un clic (204) e manda il collegamento;
  - **perimetro** (`expected_ai_systems`): lo cambia il CAIO o il vertice con una motivazione (`PATCH /organization`),
    evento `tenant.perimeter_changed` nel registro con prima e dopo, avviso all'altro ruolo (il perimetro è il
    denominatore del punteggio: chi lo abbassa migliora i numeri, quindi resta tracciato e visibile);
  - **primi passi** (`GET /onboarding`): lo leggono gli amministratori degli accessi, il CAIO e il vertice.
  - chi è **solo** amministratore degli accessi (`access_admin`, senza ruolo di governo) può leggere e cambiare l'opzione
    (`/access-governance`) e leggere i primi passi (solo conteggi): sono pagine di persone e accessi;
  - **riattivare sé stessi** è vietato in entrambe le modalità (409 `CANNOT_ENABLE_SELF`), come disattivarsi;
  - il primo avvio (`npm run setup`) crea l'organizzazione con l'opzione spenta, e organizzazione, amministratore ed
    eventuale membro del vertice in **una sola transazione**.

## Regole che la tabella applica (governo rigoroso acceso)

1. **Credenziali «pulite»** (eccezione all'azzeramento). Valgono solo due casi:
   - la persona ha impostato la password con il **collegamento di consegna** e il **codice di attivazione**
     (`credentials_source = 'handover'`, regola 4);
   - la persona ha impostato la password con un collegamento spedito per e-mail a un indirizzo **che aveva già
     confermato da sé** (`credentials_source = 'email_confirmed'`).

   Un collegamento spedito a un indirizzo scelto da un altro (`email_unconfirmed`) non conferma l'indirizzo, non
   cancella le origini precedenti e vale come collegamento tornato a chi ha scelto l'indirizzo (T-233).
2. **Conferma dell'indirizzo**: solo con `POST /me/email/confirm`, da una sessione nata da credenziali pulite.
   **Cambio dell'indirizzo**: nessuna rotta. L'indirizzo di accesso non si cambia dall'applicazione.
3. **Seconde persone**: amministratori attivi e membri del vertice attivi, diversi da chi propone e dalla persona.
   - Se ce n'è almeno una **libera** (non legata per origine né a chi propone né alla persona, e non in attesa), la
     proposta resta in attesa della sua conferma.
   - Se ci sono ma sono **tutte legate o in attesa**, la proposta **resta in attesa** (mai «applicata» con il periodo
     di attesa) e i ruoli di governo ricevono un avviso urgente (T-234 a).
   - Se nessuna è attiva ma una lo era **negli ultimi 90 giorni** (disattivata, uscita dal vertice o dal flag), la
     proposta resta in attesa (`recentSecondPerson`).
   - **Giro 27:** una seconda persona disattivata da **chi propone** senza la conferma di un'altra persona (dopo
     l'attesa, o prima del giro 27) conta **senza limite di tempo** per le proposte di chi l'ha disattivata. Allo
     scadere dei 90 giorni, quindi, chi ha disattivato le altre non resta sola a comandare. Per una nuova seconda
     persona deve riattivarla oppure passare dalla console.
   - Il **periodo di attesa** (`noSecondPerson`) vale solo se nell'organizzazione non c'è nessun'altra seconda persona,
     né attiva né contata come sopra.
4. **Consegna a conoscenza divisa (giro 27, T-235)**, al posto della regola 4 del giro 26, che era sbagliata per
   principio: «la persona vera se ne accorge» non vale se la persona vera non c'è ancora.
   - **Giro 28 (T-236): vale per OGNI strada che consegna le credenziali di chi governa o amministra** — promozione
     con credenziali da azzerare, creazione con ruolo di governo, nuovo collegamento per chi governa o amministra
     (con o senza password), nuovo collegamento per chi aspetta la consegna. L'elenco completo delle strade è nella
     sezione «Strade che consegnano credenziali».
   - Alla conferma nascono **due metà**:
     - il **collegamento** di consegna va a chi conferma;
     - il **codice di attivazione** (12 caratteri da un alfabeto di 31, circa 59 bit) va a **chi ha proposto**, che lo
       legge una sola volta con `POST /role-proposals/:id/activation-code`. Se invece l'indirizzo è confermato dalla
       persona e l'invio è acceso, il codice parte per e-mail a quell'indirizzo.
   - Per impostare la password servono **entrambe**: `POST /auth/password/reset` con `token` e `activationCode`.
     Nessuna delle due persone, da sola, apre l'account.
   - Del codice si conserva solo l'impronta (HMAC con chiave derivata). Il codice non compare mai nella risposta a chi
     conferma, nel registro, nei log o negli avvisi: l'avviso dice soltanto dove leggerlo.
   - Il codice vale una volta, scade con il collegamento ed è legato a quel collegamento. Dopo 5 tentativi sbagliati
     il collegamento si annulla (evento di sicurezza `auth.activation_code_locked` e avviso urgente ai ruoli di
     governo). Per un collegamento e un codice nuovi serve di nuovo una proposta in due persone (riga «consegna»).
   - **Chi propone era anche chi aveva le vecchie credenziali** (il caso tipico): va bene, ha solo metà.
   - **Chi propone non è più attivo** (o aspetta lui stesso un collegamento) quando si conferma: il codice non ha a
     chi andare. Allora non si consegna nulla: l'attività «Consegnare le credenziali» va ai ruoli di governo e si
     riparte con una richiesta in due persone. Se chi propone esce dopo la conferma e prima di leggere il codice, vale
     la stessa via.
   - **Riattivazione e qualifiche**: la consegna con «chi conferma» nullo non dà nulla a nessuno (attività). Il
     collegamento nuovo si ottiene con `POST /users/:id/invite`, che per chi aspetta il collegamento è ora **sempre
     una proposta in due persone**: collegamento a chi conferma, codice a chi l'ha chiesta.
   - **Attesa senza seconda persona** (colonna «nessuno»): non si consegna nulla, come prima. La richiesta di un
     collegamento nuovo in un'organizzazione senza altre persone con titolo si libera dopo 72 ore a chi l'ha chiesta,
     senza codice: è l'unica persona con titolo, e il caso resta nel registro.
   - **Primo vertice da console**: la console non è una persona dell'organizzazione e non lascia origini. La persona
     creata imposta la sua password e non c'è nulla da consegnare.
   - **Legame di consegna**: `link_delivered` con riferimento `handover:<proposta>` per chi ha il collegamento e
     `handover:<proposta>:code` per chi ha il codice.
     - **Conta per le DECISIONI**, per entrambe le metà e per 12 mesi.
     - **Non conta per chi può CONFERMARE** le nomine (`confirmersOf`). Una persona non tiene mai da sola un account
       altrui, quindi «una persona sola vale due» non si può più ottenere così, e un'organizzazione con tre persone
       di governo non resta bloccata.
5. **Account non pronti** non entrano, non confermano, non decidono e non ricevono attività: chi aspetta il
   collegamento (`credentials_handover_at`) e, dal giro 28, **chi è stato creato dall'applicazione e non ha mai
   impostato la password** (seggio mai attivato: «Fantoccio Prova» della riprova 27). Un solo frammento SQL
   (`domain/account-ready.ts`) usato dal punto unico `pickDecider`, da chi conferma, da «manca una persona ammessa»,
   dalla sorveglianza, dalle verifiche, dalle sperimentazioni e da `vendors.ts`.
   - **Deve sempre restare qualcuno che toglie un seggio mai attivato**: la sua disattivazione è immediata (204) anche
     da un amministratore solo, perché non ci sono sessioni né decisioni da proteggere e chi ne ha avuto il
     collegamento è legato (non conferma). Riattivarlo richiede due persone (regola 7).
6. **Disattivazione di chi governa o amministra (giro 27)**: è una proposta come le nomine (stesso punto unico
   `propose`, tipo `disable`).
   - **Emergenza** (account compromesso): chi chiede la disattivazione chiude **subito** le sessioni della persona e
     revoca i suoi dispositivi riconosciuti (giro 27, dopo la consegna), senza toccare password e secondo fattore:
     durante l'attesa la persona può rientrare con le sue credenziali (limite dichiarato). È la forma più stretta che ferma un attaccante già dentro
     senza dare a una persona sola il potere di togliere di mezzo le altre.
   - Il resto (accesso disattivato, incarichi riassegnati) vale solo alla conferma di una seconda persona libera.
   - Se nell'organizzazione non c'è nessun'altra persona con titolo, vale dopo **72 ore**; la persona interessata può
     annullare la proposta, e la libera chi l'ha fatta (regola 3: da allora non riapre più la modalità senza seconda
     persona).
   - **Giro 28 (T-238): tetto.** In 24 ore al più 5 richieste **non confermate** (annullate, respinte, decadute o in attesa) per la
     stessa persona e 10 per chi chiede; oltre,
     429 `DISABLE_REQUEST_LIMIT` con `Retry-After`, testo chiaro ed evento di sicurezza `auth.disable_request_throttled`.
     Le sessioni si chiudono **solo alla prima richiesta** delle 24 ore per quella persona: chiedere e annullare a
     ripetizione non la tiene più fuori.
   - Anche i dispositivi riconosciuti si revocano alla prima richiesta (al rientro servono password e secondo fattore).
7. **Riattivazione di chi governa o amministra (giro 28, T-237)**: proposta `enable` (202) con le stesse regole di chi
   conferma della disattivazione; senza nessun'altra persona con titolo, attesa di 72 ore. Una disattivazione decisa
   in due non la annulla più una persona sola. Chi non governa si riattiva subito, come prima.
8. **Proposta di chi è poi disattivato (osservazione della riprova 27)**: decade. Alla disattivazione le proposte in
   attesa che la persona aveva fatto diventano `cancelled` (evento `role.proposal_lapsed`); una conferma arrivata
   comunque riceve 409 `ROLE_PROPOSER_GONE`. Prima reggeva solo perché la consegna andava a `none`: ora non dipende
   più da quel dettaglio, e una nomina o una disattivazione chiesta da chi è uscito non si applica più.
9. **Attività «Consegnare le credenziali» (giro 28, T-239)**: non si completa a mano (409 `COMPLETE_FROM_OBJECT` con
   il testo che dice come fare); si chiude da sola quando la persona imposta la password con collegamento e codice,
   oppure è sostituita da una consegna nuova. Per non lasciare mai la persona senza strada, il nuovo collegamento lo
   può chiedere anche un amministratore legato **quando non esiste un amministratore libero** (lui tiene solo il
   codice, il collegamento va a una seconda persona libera); se un amministratore libero esiste, il 409
   `HANDOVER_LINK_NOT_YOURS` lo nomina. Senza nessun amministratore attivo resta la console.

## Strade che consegnano credenziali (giro 28, T-236: tutte quelle trovate nel codice)

Cercate tutte le chiamate che emettono un collegamento di attivazione o reimpostazione (`issueToken`, `deliverAccessLink`,
`enqueueAccessLink`, console). Una riga ciascuna.

| # | Strada | A chi va il collegamento | Codice di attivazione |
|---|---|---|---|
| 1 | `POST /users` con ruolo ordinario | chi crea, oppure per e-mail all'indirizzo della persona | nessuno: ruolo senza potere di governo; una promozione successiva azzera le credenziali (riga 5) |
| 2 | `POST /users` con ruolo di governo → proposta `create` → conferma | chi conferma | chi ha proposto (o casella confermata dalla persona); senza chi lo tenga: nessun collegamento, attività |
| 3 | `POST /users` con ruolo di governo senza nessun'altra persona con titolo → proposta `invite` con attesa → liberata | chi l'ha chiesta, dopo 72 ore (o per e-mail alla persona) | nessuno (dichiarato: unica persona con titolo) |
| 4 | `POST /users/:id/invite` per una persona con ruolo ordinario | chi lo chiede, oppure per e-mail | nessuno (come 1) |
| 5 | `POST /users/:id/invite` per chi governa o amministra (anche con password: reimpostazione) → proposta `invite` → conferma | chi conferma; con l'invio acceso e l'indirizzo **confermato** dalla persona, il collegamento intero solo per e-mail alla persona (nessuno lo tiene in mano) | chi ha chiesto — **nuovo al giro 28**; nessuno nel caso della casella confermata |
| 6 | `POST /users/:id/invite` per chi aspetta la consegna → proposta `invite` → conferma | chi conferma | chi ha chiesto (o casella confermata) |
| 7 | Conferma di una promozione (ruolo di governo o flag) con credenziali da azzerare | chi conferma | chi ha proposto (o casella confermata) |
| 8 | Riattivazione (ora in due persone) e qualifiche con credenziali da azzerare | nessuno: attività «Consegnare le credenziali» | — (poi strada 6) |
| 9 | Proposte `invite` o `create` liberate dopo l'attesa (nessun'altra persona con titolo) | chi l'ha chiesta | nessuno (dichiarato) |
| 10 | `POST /auth/password/forgot` | nessuno: solo un'e-mail di ricevuta, il collegamento lo genera un amministratore con le strade sopra | — |
| 11 | Console `npm run auth:create-admin` | stampato a chi gestisce il server (fuori dall'organizzazione, nessuna origine) | nessuno (via di primo avvio e recupero, dichiarata) |

Origini lasciate dalle strade 2, 5, 6 e 7: chi riceve il collegamento e chi tiene il codice diventano entrambi origine
dell'account per le decisioni (12 mesi). Per chi può **confermare** le proposte sulla persona conta la metà del
collegamento nelle strade 2 e 5 (come prima del giro 28: chi ha consegnato il collegamento non conferma ciò che la
riguarda); dopo un azzeramento (strade 6 e 7) no (giro 26, T-234 b). La metà del codice (rif. `handover:…:code`) non
conta per confermare: chi l'ha tenuta è comunque chi ha proposto.


## Prova: una persona sola non ottiene mai proposta e conferma, né l'account di un'altra persona

- Ruolo di governo, flag, disattivazione di chi governa e credenziali di chi governa passano sempre da `propose`
  (punto unico, `domain/role-governance.ts`).
- `propose` applica senza seconda persona SOLO se `otherSecondPersons` è vuoto e `recentSecondPerson` non trova
  nessuno, compresi senza limite di tempo quelli disattivati da chi propone.
- In ogni altra colonna l'esito è **in attesa**. La conferma la fa solo una persona ammessa da `confirmersOf`, mai chi
  propone né la persona interessata.
- **T-235.** Per diventare la persona promossa servono collegamento **e** codice, che stanno in due mani diverse (chi
  conferma e chi propone) o nella casella confermata dalla persona.
  - Chi conferma non diventa la persona: non ha il codice.
  - Chi propone non la diventa: non ha il collegamento, e la sua vecchia password è azzerata.
  - Quindi chi conferma non può più proporre «come la persona» e poi confermare da sé.
- **Creazione con ruolo di governo e nuovo collegamento di chi governa (giro 28, T-236)**: stessa consegna a
  conoscenza divisa. Chi conferma ha il collegamento ma non il codice: non entra più da solo nel seggio nuovo (la
  prova dell'esperto «Roberto usa da solo il collegamento → 204» ora dà 400 `ACTIVATION_CODE_REQUIRED`).
- **Riattivazione (giro 28, T-237)**: passa anch'essa da `propose`; una persona sola non annulla una disattivazione
  decisa in due.
- Ogni cella riporta *una persona sola*: che cosa ottiene chi agisce senza nessun altro.
- Unica via residua: **due persone d'accordo** (chi propone e chi conferma insieme). È fuori dalla regola «una persona
  sola» ed è dichiarata.

## Celle
### creazione con ruolo ordinario

**Modalità spenta (predefinita):** **applica** · collegamento: chi crea (o per e-mail alla persona, se la posta è configurata) · origini: scritte come storia, non contano · 201 come oggi · *una persona sola:* un amministratore lo fa da solo, come in qualsiasi applicazione; resta nel registro e gli altri amministratori e tutti i ruoli di governo (vertice, CAIO, Compliance, auditor) sono avvisati

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

Chi è disponibile a confermare non cambia l’esito (nessuna conferma richiesta).

| credenziali \ chi conferma | nessuno |
|---|---|
| qualunque | **applica** · collegamento: chi crea (con l’invio spento) o l’indirizzo scelto da chi crea · origini: create + invite di chi crea (con l’invio acceso: invite «email_unconfirmed») · *una persona sola:* crea una persona ORDINARIA di cui è origine: se poi la propone a un ruolo di governo, alla conferma le credenziali si azzerano |

### creazione con ruolo di governo

**Modalità spenta (predefinita):** **applica** · collegamento: chi crea (o per e-mail alla persona, se la posta è configurata), senza codice di attivazione · origini: scritte come storia, non contano · 201, persona attiva subito; nomina registrata (`via: direct`); avviso urgente agli altri amministratori e ai ruoli di governo · *una persona sola:* un amministratore lo fa da solo, come in qualsiasi applicazione; resta nel registro e gli altri amministratori e tutti i ruoli di governo (vertice, CAIO, Compliance, auditor) sono avvisati

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

| credenziali \ chi conferma | nessuno | solo persone legate a chi propone | solo persone legate alla persona toccata | almeno una libera | qualcuno in attesa del collegamento | nessuna attiva; una disattivata da meno di 90 giorni | nessuna attiva; una disattivata da chi propone senza conferma (anche oltre 90 giorni) |
|---|---|---|---|---|---|---|---|
| qualunque | **applica** · collegamento: chi propone, solo dopo l’attesa di 72 ore e se la persona non annulla · origini: create + appointment + recovery_after_wait di chi propone · periodo di attesa: davvero nessun’altra persona con titolo nell’organizzazione · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **n/a** · collegamento: — · origini: — · la persona non esiste ancora: nessuno può esserle legato | **in attesa** · collegamento: chi conferma (lo consegna di persona) · codice: chi propone (lo legge una volta); con indirizzo confermato e invio acceso, la casella della persona · origini: create di chi propone; link_delivered (consegna) di chi conferma; link_delivered (codice) di chi propone · giro 28 (T-236): stessa consegna a conoscenza divisa delle promozioni; se chi propone non è più attivo alla conferma, nessun collegamento e attività «Consegnare le credenziali» · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata; nessuno apre l’account da solo: il collegamento lo ha chi conferma, il codice chi propone (o la casella confermata dalla persona) | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |

### invito (persona senza password)

**Modalità spenta (predefinita):** **applica** · collegamento: chi lo chiede (o per e-mail alla persona) · origini: scritte come storia, non contano · 200 come oggi · *una persona sola:* un amministratore lo fa da solo, come in qualsiasi applicazione; resta nel registro e gli altri amministratori e tutti i ruoli di governo (vertice, CAIO, Compliance, auditor) sono avvisati

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

Chi è disponibile a confermare non cambia l’esito (nessuna conferma richiesta).

| credenziali \ chi conferma | nessuno |
|---|---|
| qualunque | **applica** · collegamento: chi lo chiede (con l’invio spento) o l’indirizzo · origini: invite di chi lo chiede · persona con ruolo ordinario e senza credenziali azzerate; per chi governa vale la riga «creazione con ruolo di governo» (richiesta a due persone), per chi aspetta il collegamento la riga «consegna» · *una persona sola:* ottiene l’account di una persona ORDINARIA (ne diventa origine per 12 mesi): nessun potere di governo |

### reimpostazione (persona con password)

**Modalità spenta (predefinita):** **applica** · collegamento: chi lo chiede (o per e-mail alla persona) · origini: scritte come storia, non contano · 200 come oggi · *una persona sola:* un amministratore lo fa da solo, come in qualsiasi applicazione; resta nel registro e gli altri amministratori e tutti i ruoli di governo (vertice, CAIO, Compliance, auditor) sono avvisati

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

Chi è disponibile a confermare non cambia l’esito (nessuna conferma richiesta).

| credenziali \ chi conferma | nessuno |
|---|---|
| qualunque | **applica** · collegamento: chi lo chiede (con l’invio spento) o l’indirizzo · origini: credential_reset di chi lo chiede · persona con ruolo ordinario e senza credenziali azzerate; per chi governa vale la riga «creazione con ruolo di governo» (richiesta a due persone), per chi aspetta il collegamento la riga «consegna» · *una persona sola:* ottiene l’account di una persona ORDINARIA (ne diventa origine per 12 mesi): nessun potere di governo |

### promozione a ruolo di governo

**Modalità spenta (predefinita):** **applica** · collegamento: nessuno (credenziali invariate: nessun azzeramento) · origini: scritte come storia, non contano · 200 `status: applied`; sessioni della persona chiuse (al rientro vale il nuovo ruolo); avviso urgente · *una persona sola:* un amministratore lo fa da solo, come in qualsiasi applicazione; resta nel registro e gli altri amministratori e tutti i ruoli di governo (vertice, CAIO, Compliance, auditor) sono avvisati

**Governo rigoroso acceso:**

| credenziali \ chi conferma | nessuno | solo persone legate a chi propone | solo persone legate alla persona toccata | almeno una libera | qualcuno in attesa del collegamento | nessuna attiva; una disattivata da meno di 90 giorni | nessuna attiva; una disattivata da chi propone senza conferma (anche oltre 90 giorni) |
|---|---|---|---|---|---|---|---|
| collegamento tornato a un altro | **applica** · collegamento: nessuno: credenziali azzerate, attività «Consegnare le credenziali» · origini: appointment di chi propone · periodo di attesa · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: chi conferma (credenziali azzerate alla conferma) · codice: chi propone (lo legge una volta) o, con indirizzo confermato e invio acceso, la casella della persona · origini: appointment di chi propone; link_delivered (consegna) di chi conferma; link_delivered (codice) di chi propone · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata; nessuno apre l’account da solo: il collegamento lo ha chi conferma, il codice chi propone (o la casella confermata dalla persona) | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |
| e-mail a indirizzo scelto da un altro | **applica** · collegamento: nessuno: credenziali azzerate, attività «Consegnare le credenziali» · origini: appointment di chi propone · periodo di attesa · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: chi conferma (credenziali azzerate alla conferma) · codice: chi propone (lo legge una volta) o, con indirizzo confermato e invio acceso, la casella della persona · origini: appointment di chi propone; link_delivered (consegna) di chi conferma; link_delivered (codice) di chi propone · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata; nessuno apre l’account da solo: il collegamento lo ha chi conferma, il codice chi propone (o la casella confermata dalla persona) | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |
| e-mail a indirizzo confermato dalla persona | **applica** · collegamento: nessuno (credenziali invariate) · origini: appointment di chi propone · periodo di attesa · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno (credenziali invariate) · origini: appointment di chi propone · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |
| collegamento di consegna | **applica** · collegamento: nessuno (credenziali invariate) · origini: appointment di chi propone · periodo di attesa · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno (credenziali invariate) · origini: appointment di chi propone · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |

### flag di amministratore

**Modalità spenta (predefinita):** **applica** · collegamento: nessuno (credenziali invariate) · origini: scritte come storia, non contano · 200 `status: applied`; avviso urgente agli altri amministratori e ai ruoli di governo · *una persona sola:* un amministratore lo fa da solo, come in qualsiasi applicazione; resta nel registro e gli altri amministratori e tutti i ruoli di governo (vertice, CAIO, Compliance, auditor) sono avvisati

**Governo rigoroso acceso:**

| credenziali \ chi conferma | nessuno | solo persone legate a chi propone | solo persone legate alla persona toccata | almeno una libera | qualcuno in attesa del collegamento | nessuna attiva; una disattivata da meno di 90 giorni | nessuna attiva; una disattivata da chi propone senza conferma (anche oltre 90 giorni) |
|---|---|---|---|---|---|---|---|
| collegamento tornato a un altro | **applica** · collegamento: nessuno: credenziali azzerate, attività «Consegnare le credenziali» · origini: admin_grant di chi propone · periodo di attesa · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: chi conferma (credenziali azzerate alla conferma) · codice: chi propone (lo legge una volta) o, con indirizzo confermato e invio acceso, la casella della persona · origini: admin_grant di chi propone; link_delivered (consegna) di chi conferma; link_delivered (codice) di chi propone · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata; nessuno apre l’account da solo: il collegamento lo ha chi conferma, il codice chi propone (o la casella confermata dalla persona) | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |
| e-mail a indirizzo scelto da un altro | **applica** · collegamento: nessuno: credenziali azzerate, attività «Consegnare le credenziali» · origini: admin_grant di chi propone · periodo di attesa · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: chi conferma (credenziali azzerate alla conferma) · codice: chi propone (lo legge una volta) o, con indirizzo confermato e invio acceso, la casella della persona · origini: admin_grant di chi propone; link_delivered (consegna) di chi conferma; link_delivered (codice) di chi propone · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata; nessuno apre l’account da solo: il collegamento lo ha chi conferma, il codice chi propone (o la casella confermata dalla persona) | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |
| e-mail a indirizzo confermato dalla persona | **applica** · collegamento: nessuno (credenziali invariate) · origini: admin_grant di chi propone · periodo di attesa · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno (credenziali invariate) · origini: admin_grant di chi propone · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |
| collegamento di consegna | **applica** · collegamento: nessuno (credenziali invariate) · origini: admin_grant di chi propone · periodo di attesa · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno (credenziali invariate) · origini: admin_grant di chi propone · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |

### riattivazione di chi governa o amministra

**Modalità spenta (predefinita):** **applica** · collegamento: nessuno (rientra con le sue credenziali) · origini: nessuna nuova · 204; mai sul proprio account; avviso urgente · *una persona sola:* un amministratore lo fa da solo, come in qualsiasi applicazione; resta nel registro e gli altri amministratori e tutti i ruoli di governo (vertice, CAIO, Compliance, auditor) sono avvisati

**Governo rigoroso acceso:**

| credenziali \ chi conferma | nessuno | solo persone legate a chi propone | solo persone legate alla persona toccata | almeno una libera | qualcuno in attesa del collegamento | nessuna attiva; una disattivata da meno di 90 giorni | nessuna attiva; una disattivata da chi propone senza conferma (anche oltre 90 giorni) |
|---|---|---|---|---|---|---|---|
| collegamento tornato a un altro | **in attesa** · collegamento: alla conferma credenziali azzerate e attività «Consegnare le credenziali» (poi riga «consegna»: due persone) · origini: nessuna nuova · attesa di 72 ore senza nessun’altra persona con titolo, poi la libera chi propone; avviso urgente ai ruoli di governo · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: alla conferma credenziali azzerate e attività «Consegnare le credenziali» (poi riga «consegna»: due persone) · origini: nessuna nuova · si applica alla conferma della persona libera; una disattivazione decisa in due non la annulla più una persona sola · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |
| e-mail a indirizzo scelto da un altro | **in attesa** · collegamento: alla conferma credenziali azzerate e attività «Consegnare le credenziali» (poi riga «consegna»: due persone) · origini: nessuna nuova · attesa di 72 ore senza nessun’altra persona con titolo, poi la libera chi propone; avviso urgente ai ruoli di governo · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: alla conferma credenziali azzerate e attività «Consegnare le credenziali» (poi riga «consegna»: due persone) · origini: nessuna nuova · si applica alla conferma della persona libera; una disattivazione decisa in due non la annulla più una persona sola · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |
| e-mail a indirizzo confermato dalla persona | **in attesa** · collegamento: nessuno (rientra con le SUE credenziali) · origini: nessuna nuova · attesa di 72 ore senza nessun’altra persona con titolo, poi la libera chi propone; avviso urgente ai ruoli di governo · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno (rientra con le SUE credenziali) · origini: nessuna nuova · si applica alla conferma della persona libera; una disattivazione decisa in due non la annulla più una persona sola · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |
| collegamento di consegna | **in attesa** · collegamento: nessuno (rientra con le SUE credenziali) · origini: nessuna nuova · attesa di 72 ore senza nessun’altra persona con titolo, poi la libera chi propone; avviso urgente ai ruoli di governo · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno (rientra con le SUE credenziali) · origini: nessuna nuova · si applica alla conferma della persona libera; una disattivazione decisa in due non la annulla più una persona sola · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |

### qualifica (DPO, legale, proprietà industriale)

**Modalità spenta (predefinita):** **in attesa** · collegamento: nessuno (credenziali invariate) · origini: nessuna nuova · è una DECISIONE di governo: separazione dei compiti invariata (decide un CAIO o il vertice diverso da chi chiede); le origini non escludono nessuno · *una persona sola:* non decide la propria richiesta

**Governo rigoroso acceso:**

| credenziali \ chi conferma | nessuno | solo persone legate a chi propone | solo persone legate alla persona toccata | almeno una libera | qualcuno in attesa del collegamento | nessuna attiva; una disattivata da meno di 90 giorni | nessuna attiva; una disattivata da chi propone senza conferma (anche oltre 90 giorni) |
|---|---|---|---|---|---|---|---|
| collegamento tornato a un altro | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno: alla conferma credenziali azzerate, attività «Consegnare le credenziali» (poi riga «consegna»: due persone) · origini: nessuna nuova · decide la persona libera · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |
| e-mail a indirizzo scelto da un altro | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno: alla conferma credenziali azzerate, attività «Consegnare le credenziali» (poi riga «consegna»: due persone) · origini: nessuna nuova · decide la persona libera · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |
| e-mail a indirizzo confermato dalla persona | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno (credenziali invariate) · origini: nessuna nuova · decide la persona libera · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |
| collegamento di consegna | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno (credenziali invariate) · origini: nessuna nuova · decide la persona libera · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · «manca una persona ammessa a decidere» (nessun vertice o CAIO libero) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |

### consegna delle credenziali azzerate (nuovo collegamento)

**Modalità spenta (predefinita):** **n/a** · collegamento: — · origini: — · nessun azzeramento, quindi nessuna consegna; chi aspettava una consegna del governo rigoroso riceve un collegamento normale (riga «nuovo collegamento»)

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

| credenziali \ chi conferma | nessuno | solo persone legate a chi propone | solo persone legate alla persona toccata | almeno una libera | qualcuno in attesa del collegamento | nessuna attiva; una disattivata da meno di 90 giorni | nessuna attiva; una disattivata da chi propone senza conferma (anche oltre 90 giorni) |
|---|---|---|---|---|---|---|---|
| qualunque | **in attesa** · collegamento: chi chiede, solo dopo l’attesa di 72 ore (nessun’altra persona con titolo nell’organizzazione), senza codice · origini: recovery_after_wait di chi chiede · chi chiede è legato, ma non c’è nessun amministratore libero: richiesta in due persone; con nessun’altra persona con titolo vale la liberazione dopo l’attesa (dichiarata) · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · chi chiede è legato e non c’è un amministratore libero: richiesta in due persone (codice a chi chiede); resta in attesa finché una seconda persona libera può confermare. Se un amministratore libero c’è: 409 HANDOVER_LINK_NOT_YOURS con il suo nome · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi chiede è legato e non c’è un amministratore libero: richiesta in due persone (codice a chi chiede); resta in attesa finché una seconda persona libera può confermare. Se un amministratore libero c’è: 409 HANDOVER_LINK_NOT_YOURS con il suo nome · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: chi conferma la richiesta (seconda persona) · codice: l’amministratore libero che l’ha chiesta (lo legge una volta) · origini: link_delivered (consegna) di chi conferma; link_delivered (codice) di chi chiede · giro 27: anche la consegna è in due persone (proposta «nuovo collegamento»); senza nessun’altra persona con titolo, attesa di 72 ore · *una persona sola:* nessuno apre l’account da solo: il collegamento lo ha chi conferma, il codice chi propone (o la casella confermata dalla persona) | **n/a** · collegamento: nessuno · origini: nessuna · chi aspetta il collegamento non entra: non può chiedere nulla | **n/a** · collegamento: — · origini: — · la colonna riguarda chi conferma una nomina: per la consegna conta chi la chiede (righe sopra) | **n/a** · collegamento: — · origini: — · la colonna riguarda chi conferma una nomina: per la consegna conta chi la chiede (righe sopra) |

### completamento di «manca una persona ammessa»

**Modalità spenta (predefinita):** **applica** · collegamento: nessuno · origini: nessuna · resta per le DECISIONI di governo (nessun CAIO o vertice ammesso dalla separazione dei compiti); le origini non tolgono più nessuno, quindi capita meno; non nasce mai per gli atti sugli accessi · *una persona sola:* completa l’attività, ma non decide

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

| credenziali \ chi conferma | nessuno | solo persone legate a chi propone | solo persone legate alla persona toccata | almeno una libera | qualcuno in attesa del collegamento | nessuna attiva; una disattivata da meno di 90 giorni | nessuna attiva; una disattivata da chi propone senza conferma (anche oltre 90 giorni) |
|---|---|---|---|---|---|---|---|
| qualunque | **in attesa** · collegamento: nessuno · origini: nessuna · 200 e attività «manca» nuova, mai a chi completa · *una persona sola:* completa l’attività, ma non decide | **in attesa** · collegamento: nessuno · origini: nessuna · 200 e attività «manca» nuova, mai a chi completa · *una persona sola:* completa l’attività, ma non decide | **in attesa** · collegamento: nessuno · origini: nessuna · 200 e attività «manca» nuova, mai a chi completa · *una persona sola:* completa l’attività, ma non decide | **applica** · collegamento: nessuno · origini: nessuna · la decisione va alla persona libera; chi completa diventa parte · *una persona sola:* completa l’attività, ma non decide: decide la persona libera | **in attesa** · collegamento: nessuno · origini: nessuna · 200 e attività «manca» nuova, mai a chi completa · *una persona sola:* completa l’attività, ma non decide | **n/a** · collegamento: — · origini: — · decide un CAIO o il vertice attivo: chi è disattivato non decide | **n/a** · collegamento: — · origini: — · decide un CAIO o il vertice attivo: chi è disattivato non decide |

### ritiro di un ruolo di governo

**Modalità spenta (predefinita):** **applica** · collegamento: nessuno · origini: nessuna · 200; resta l’avviso «ultimo membro del vertice / ultimo auditor» (409 LAST_OF_ROLE_WARNING senza `acknowledgeUncovered`) e il divieto di togliere l’ultimo CAIO · *una persona sola:* un amministratore lo fa da solo, come in qualsiasi applicazione; resta nel registro e gli altri amministratori e tutti i ruoli di governo (vertice, CAIO, Compliance, auditor) sono avvisati

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

| credenziali \ chi conferma | nessuno | solo persone legate a chi propone | solo persone legate alla persona toccata | almeno una libera | qualcuno in attesa del collegamento | nessuna attiva; una disattivata da meno di 90 giorni | nessuna attiva; una disattivata da chi propone senza conferma (anche oltre 90 giorni) |
|---|---|---|---|---|---|---|---|
| qualunque | **applica** · collegamento: nessuno · origini: nessuna (il ritiro non dà potere) · periodo di attesa; se la persona è lei stessa una seconda persona (vertice, amministratrice) resta in attesa · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · si applica alla conferma della persona libera · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |

### ritiro del flag di amministratore

**Modalità spenta (predefinita):** **applica** · collegamento: nessuno · origini: nessuna · 200; 409 LAST_ADMIN se è l’ultimo amministratore attivo; mai sul proprio account · *una persona sola:* un amministratore lo fa da solo, come in qualsiasi applicazione; resta nel registro e gli altri amministratori e tutti i ruoli di governo (vertice, CAIO, Compliance, auditor) sono avvisati

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

| credenziali \ chi conferma | nessuno | solo persone legate a chi propone | solo persone legate alla persona toccata | almeno una libera | qualcuno in attesa del collegamento | nessuna attiva; una disattivata da meno di 90 giorni | nessuna attiva; una disattivata da chi propone senza conferma (anche oltre 90 giorni) |
|---|---|---|---|---|---|---|---|
| qualunque | **in attesa** · collegamento: nessuno · origini: nessuna · la persona toccata è l’unica altra amministratrice: non conferma ciò che la riguarda e non si toglie da sola (T-217) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · si applica alla conferma della persona libera · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |

### disattivazione di chi governa o amministra

**Modalità spenta (predefinita):** **applica** · collegamento: nessuno · origini: nessuna · 204: sessioni, dispositivi e collegamenti chiusi, incarichi riassegnati; nessun tetto del T-238; mai sul proprio account; avviso «ultimo del ruolo» come oggi · *una persona sola:* un amministratore lo fa da solo, come in qualsiasi applicazione; resta nel registro e gli altri amministratori e tutti i ruoli di governo (vertice, CAIO, Compliance, auditor) sono avvisati

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

| credenziali \ chi conferma | nessuno | solo persone legate a chi propone | solo persone legate alla persona toccata | almeno una libera | qualcuno in attesa del collegamento | nessuna attiva; una disattivata da meno di 90 giorni | nessuna attiva; una disattivata da chi propone senza conferma (anche oltre 90 giorni) |
|---|---|---|---|---|---|---|---|
| qualunque | **in attesa** · collegamento: nessuno · origini: nessuna · sessioni della persona chiuse SUBITO (emergenza); disattivazione dopo 72 ore se la persona non annulla, liberata da chi propone; chi l’ha fatta non riapre più la modalità senza seconda persona (colonna «disattivata da chi propone») · *una persona sola:* chiude solo le sessioni (la persona rientra con le sue credenziali); la disattivazione dopo l’attesa, annullabile dalla persona | **in attesa** · collegamento: nessuno · origini: nessuna · sessioni chiuse subito; avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* chiude solo le sessioni | **in attesa** · collegamento: nessuno · origini: nessuna · sessioni chiuse subito; avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* chiude solo le sessioni | **in attesa** · collegamento: nessuno · origini: nessuna · sessioni chiuse subito (solo alla prima richiesta delle 24 ore per quella persona; tetto: 5 richieste non confermate per persona e 10 per chi chiede in 24 ore, poi 429 DISABLE_REQUEST_LIMIT); disattivazione alla conferma della persona libera · *una persona sola:* chiude solo le sessioni, una volta ogni 24 ore per persona | **in attesa** · collegamento: nessuno · origini: nessuna · sessioni chiuse subito; avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* chiude solo le sessioni | **in attesa** · collegamento: nessuno · origini: nessuna · sessioni chiuse subito; la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* chiude solo le sessioni | **in attesa** · collegamento: nessuno · origini: nessuna · sessioni chiuse subito; chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* chiude solo le sessioni |

### azzeramento del secondo fattore di chi governa o amministra

**Modalità spenta (predefinita):** **applica** · collegamento: nessuno · origini: mfa_reset (storia) · 204; mai sul proprio account; avviso alla persona · *una persona sola:* un amministratore lo fa da solo, come in qualsiasi applicazione; resta nel registro e gli altri amministratori e tutti i ruoli di governo (vertice, CAIO, Compliance, auditor) sono avvisati

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

| credenziali \ chi conferma | nessuno | solo persone legate a chi propone | solo persone legate alla persona toccata | almeno una libera | qualcuno in attesa del collegamento | nessuna attiva; una disattivata da meno di 90 giorni | nessuna attiva; una disattivata da chi propone senza conferma (anche oltre 90 giorni) |
|---|---|---|---|---|---|---|---|
| qualunque | **in attesa** · collegamento: nessuno · origini: mfa_reset di chi propone (alla liberazione) · attesa di 72 ore, la persona può annullare; poi la libera chi propone · *una persona sola:* azzera il secondo fattore dopo l’attesa, ma la password resta della persona: nessun accesso | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: mfa_reset di chi propone · alla conferma della persona libera · *una persona sola:* nulla da sola: servono chi propone e una seconda persona diversa e non legata | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |

### cambio dell’indirizzo e-mail

**Modalità spenta (predefinita):** **n/a** · collegamento: — · origini: — · NESSUNA ROTTA: l’indirizzo di accesso non si cambia dall’applicazione (si crea un accesso nuovo); la conferma dell’indirizzo è POST /me/email/confirm (giro 26)

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

Chi è disponibile a confermare non cambia l’esito (nessuna conferma richiesta).

| credenziali \ chi conferma | nessuno |
|---|---|
| qualunque | **n/a** · collegamento: — · origini: — · NESSUNA ROTTA: l’indirizzo di accesso non si cambia dall’applicazione (si crea un accesso nuovo); la conferma dell’indirizzo è POST /me/email/confirm (giro 26) |

### nuovo collegamento per chi governa o amministra (con o senza password)

**Modalità spenta (predefinita):** **applica** · collegamento: chi lo chiede (o per e-mail alla persona), senza codice di attivazione · origini: scritte come storia, non contano · 200 con `link` (come per un ruolo ordinario); se la persona aspettava una consegna del governo rigoroso, la consegna si chiude quando imposta la password · *una persona sola:* un amministratore lo fa da solo, come in qualsiasi applicazione; resta nel registro e gli altri amministratori e tutti i ruoli di governo (vertice, CAIO, Compliance, auditor) sono avvisati

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

| credenziali \ chi conferma | nessuno | solo persone legate a chi propone | solo persone legate alla persona toccata | almeno una libera | qualcuno in attesa del collegamento | nessuna attiva; una disattivata da meno di 90 giorni | nessuna attiva; una disattivata da chi propone senza conferma (anche oltre 90 giorni) |
|---|---|---|---|---|---|---|---|
| qualunque | **in attesa** · collegamento: chi chiede, solo dopo l’attesa di 72 ore e se la persona non annulla, senza codice · origini: recovery_after_wait di chi chiede · unica persona con titolo nell’organizzazione; nel registro · *una persona sola:* sì, ma solo se nell’organizzazione non c’è e non c’è stata (90 giorni) nessun’altra persona con titolo e nessuna è stata disattivata da lei senza conferma; dopo l’attesa, nel registro | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: chi conferma (lo consegna di persona) · codice: chi chiede (lo legge una volta); con indirizzo confermato e invio acceso, la casella della persona · origini: link_delivered (consegna) di chi conferma; link_delivered (codice) di chi chiede · giro 28 (T-236): prima il collegamento andava a chi conferma senza codice · *una persona sola:* nessuno apre l’account da solo: il collegamento lo ha chi conferma, il codice chi propone (o la casella confermata dalla persona) | **in attesa** · collegamento: nessuno · origini: nessuna · avviso urgente ai ruoli di governo; nessuna applicazione con periodo di attesa · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · la persona disattivata da meno di 90 giorni conta ancora: dopo i 90 giorni vale la colonna «nessuno» (se non l’ha disattivata chi propone) · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare | **in attesa** · collegamento: nessuno · origini: nessuna · chi ha disattivato da sola l’ultima seconda persona non riapre MAI la modalità senza seconda persona: per una nuova seconda persona serve riattivarla o la console · *una persona sola:* nulla: la proposta resta ferma finché una seconda persona libera può confermare |

### disattivazione di un seggio di governo mai attivato (persona creata che non ha mai impostato la password)

**Modalità spenta (predefinita):** **applica** · collegamento: nessuno · origini: nessuna · 204 (come ogni disattivazione in questa modalità) · *una persona sola:* un amministratore lo fa da solo, come in qualsiasi applicazione; resta nel registro e gli altri amministratori e tutti i ruoli di governo (vertice, CAIO, Compliance, auditor) sono avvisati

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

Chi è disponibile a confermare non cambia l’esito (nessuna conferma richiesta).

| credenziali \ chi conferma | nessuno |
|---|---|
| qualunque | **applica** · collegamento: nessuno · origini: nessuna · subito (204), anche da una persona sola: il seggio non ha sessioni né decisioni da proteggere, deve sempre restare qualcuno che lo toglie (chi ne ha avuto il collegamento è legato). Riattivarlo richiede due persone (riga «riattivazione»). Nel registro: «seggio mai attivato» · *una persona sola:* toglie un seggio che nessuno ha mai usato; non può rimetterlo da sola |

### completamento a mano dell’attività «Consegnare le credenziali»

**Modalità spenta (predefinita):** **n/a** · collegamento: — · origini: — · l’attività non nasce; quelle aperte quando si spegne il governo rigoroso si annullano (esito `strict_off`) e la persona riceve un collegamento normale

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

Chi è disponibile a confermare non cambia l’esito (nessuna conferma richiesta).

| credenziali \ chi conferma | nessuno |
|---|---|
| qualunque | **rifiuta** · collegamento: nessuno · origini: nessuna · 409 COMPLETE_FROM_OBJECT: l’attività si chiude da sola quando la persona imposta la password con collegamento e codice (o è sostituita da una consegna nuova); il testo dice come chiedere il collegamento · *una persona sola:* nulla |

### conferma di una proposta fatta da chi è poi disattivato

**Modalità spenta (predefinita):** **n/a** · collegamento: — · origini: — · nessuna proposta sugli accessi; quelle in attesa quando si spegne decadono (riga «spegnere»)

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

Chi è disponibile a confermare non cambia l’esito (nessuna conferma richiesta).

| credenziali \ chi conferma | nessuno |
|---|---|
| qualunque | **rifiuta** · collegamento: nessuno · origini: nessuna · la proposta DECADE alla disattivazione di chi l’ha fatta (stato «cancelled», evento role.proposal_lapsed); una conferma arrivata comunque riceve 409 ROLE_PROPOSER_GONE · *una persona sola:* nulla |

### conferma di una proposta fatta da chi ha una richiesta di disattivazione in attesa

**Modalità spenta (predefinita):** **n/a** · collegamento: — · origini: — · nessuna proposta sugli accessi; quelle in attesa quando si spegne decadono (riga «spegnere»)

**Governo rigoroso acceso:**

Le credenziali precedenti della persona non cambiano l’esito (una colonna vale per tutte).

| credenziali \ chi conferma | nessuno | solo persone legate a chi propone | solo persone legate alla persona toccata | almeno una libera | qualcuno in attesa del collegamento | nessuna attiva; una disattivata da meno di 90 giorni | nessuna attiva; una disattivata da chi propone senza conferma (anche oltre 90 giorni) |
|---|---|---|---|---|---|---|---|
| qualunque | **rifiuta** · collegamento: nessuno · origini: nessuna · giro 30 (R28-3): finché è aperta una richiesta di disattivazione di chi ha proposto (sessioni già chiuse, sospetto di compromissione) le sue proposte sono SOSPESE: la conferma riceve 409 ROLE_PROPOSER_DISABLE_PENDING e la vista dice `suspended`. Tornano confermabili se la richiesta è annullata o respinta; decadono se è confermata (riga precedente). Vale anche per la proposta di spegnere il governo rigoroso · *una persona sola:* nulla | **rifiuta** · collegamento: nessuno · origini: nessuna · giro 30 (R28-3): finché è aperta una richiesta di disattivazione di chi ha proposto (sessioni già chiuse, sospetto di compromissione) le sue proposte sono SOSPESE: la conferma riceve 409 ROLE_PROPOSER_DISABLE_PENDING e la vista dice `suspended`. Tornano confermabili se la richiesta è annullata o respinta; decadono se è confermata (riga precedente). Vale anche per la proposta di spegnere il governo rigoroso · *una persona sola:* nulla | **rifiuta** · collegamento: nessuno · origini: nessuna · giro 30 (R28-3): finché è aperta una richiesta di disattivazione di chi ha proposto (sessioni già chiuse, sospetto di compromissione) le sue proposte sono SOSPESE: la conferma riceve 409 ROLE_PROPOSER_DISABLE_PENDING e la vista dice `suspended`. Tornano confermabili se la richiesta è annullata o respinta; decadono se è confermata (riga precedente). Vale anche per la proposta di spegnere il governo rigoroso · *una persona sola:* nulla | **rifiuta** · collegamento: nessuno · origini: nessuna · giro 30 (R28-3): finché è aperta una richiesta di disattivazione di chi ha proposto (sessioni già chiuse, sospetto di compromissione) le sue proposte sono SOSPESE: la conferma riceve 409 ROLE_PROPOSER_DISABLE_PENDING e la vista dice `suspended`. Tornano confermabili se la richiesta è annullata o respinta; decadono se è confermata (riga precedente). Vale anche per la proposta di spegnere il governo rigoroso · *una persona sola:* nulla | **rifiuta** · collegamento: nessuno · origini: nessuna · giro 30 (R28-3): finché è aperta una richiesta di disattivazione di chi ha proposto (sessioni già chiuse, sospetto di compromissione) le sue proposte sono SOSPESE: la conferma riceve 409 ROLE_PROPOSER_DISABLE_PENDING e la vista dice `suspended`. Tornano confermabili se la richiesta è annullata o respinta; decadono se è confermata (riga precedente). Vale anche per la proposta di spegnere il governo rigoroso · *una persona sola:* nulla | **rifiuta** · collegamento: nessuno · origini: nessuna · giro 30 (R28-3): finché è aperta una richiesta di disattivazione di chi ha proposto (sessioni già chiuse, sospetto di compromissione) le sue proposte sono SOSPESE: la conferma riceve 409 ROLE_PROPOSER_DISABLE_PENDING e la vista dice `suspended`. Tornano confermabili se la richiesta è annullata o respinta; decadono se è confermata (riga precedente). Vale anche per la proposta di spegnere il governo rigoroso · *una persona sola:* nulla | **rifiuta** · collegamento: nessuno · origini: nessuna · giro 30 (R28-3): finché è aperta una richiesta di disattivazione di chi ha proposto (sessioni già chiuse, sospetto di compromissione) le sue proposte sono SOSPESE: la conferma riceve 409 ROLE_PROPOSER_DISABLE_PENDING e la vista dice `suspended`. Tornano confermabili se la richiesta è annullata o respinta; decadono se è confermata (riga precedente). Vale anche per la proposta di spegnere il governo rigoroso · *una persona sola:* nulla |
